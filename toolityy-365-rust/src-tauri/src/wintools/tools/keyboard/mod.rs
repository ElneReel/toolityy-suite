//! Keyboard Manager: keys and shortcuts replaced by others, by text, by a program or by nothing.

pub mod remap;
pub mod run;

use super::super::engine::{self, KeyEvent, MouseEvent, Tool, OWN_INPUT};
use super::super::overlay::{color, rect, Overlay};
use super::super::screen;
use remap::{parse, Ev, Key, Out, Remapper, Rule, Target, NUMPAD};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};
use windows::core::{BOOL, PWSTR};
use windows::Win32::Foundation::*;
use windows::Win32::System::StationsAndDesktops::{CloseDesktop, OpenInputDesktop, DESKTOP_READOBJECTS};
use windows::Win32::System::Threading::*;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::*;

const EMERGENCY: Duration = Duration::from_secs(2);
/// Asked by mouseshare when the keyboard goes to another PC.
pub const RESET: &str = "#reset";
static PAUSED: AtomicBool = AtomicBool::new(false);
/// Until when the settings page reads keys itself (milliseconds since the start of Windows).
static RECORDING: AtomicU64 = AtomicU64::new(0);

struct Keyboard {
    map: Remapper,
    runs: Vec<run::Run>,
    /// Ctrl, Alt and Escape as pressed on the keyboard, whatever they are remapped to.
    ctrl: bool,
    alt: bool,
    esc_since: Option<Instant>,
    /// Another desktop (lock, consent prompt) may have taken a key release.
    away: bool,
}

pub fn create(opts: &Value) -> Option<Box<dyn Tool>> {
    PAUSED.store(false, Ordering::SeqCst);
    let (map, runs) = load(opts);
    Some(Box::new(Keyboard { map, runs, ctrl: false, alt: false, esc_since: None, away: false }))
}

impl Tool for Keyboard {
    fn on_hotkey(&mut self, action: &str) {
        if action == RESET {
            let out = self.map.reset();
            self.send(&out);
            return;
        }
        self.pause(!PAUSED.load(Ordering::SeqCst));
    }

    fn wants_keyboard(&self) -> bool { true }

    fn wants_mouse(&self) -> bool { self.map.has_alone() }

    fn on_key(&mut self, e: &KeyEvent) -> bool {
        let fake = e.vk == 0xA2 && e.scan & 0x200 != 0;
        if !e.injected && !fake {
            match e.vk {
                0xA2 | 0xA3 => self.ctrl = e.down,
                0xA4 | 0xA5 => self.alt = e.down,
                _ => {}
            }
            if e.vk == 0x1B {
                self.esc_since = (e.down && self.ctrl && self.alt).then(|| self.esc_since.unwrap_or_else(Instant::now));
            } else if !(self.ctrl && self.alt) {
                self.esc_since = None;
            }
        }
        if PAUSED.load(Ordering::SeqCst) || (RECORDING.load(Ordering::SeqCst) > tick() && self.map.idle()) {
            return false;
        }
        self.map.sync(modifiers_down());
        let app = if self.map.needs_app() { foreground_app() } else { String::new() };
        let mut out = Vec::new();
        let ev = Ev { key: key_of(e.vk, e.extended), scan: if e.scan == 0 { 0x1_0000 | e.vk as u32 } else { e.scan }, extended: e.extended, down: e.down, fake };
        let eaten = self.map.on_key(&ev, &app, &mut out);
        if !out.is_empty() && !self.send(&out) && eaten {
            // Windows refused everything: the user keeps a working key.
            self.map.reset();
            return false;
        }
        eaten
    }

    fn on_mouse(&mut self, e: &MouseEvent) -> bool {
        if matches!(e.msg, WM_LBUTTONDOWN | WM_RBUTTONDOWN | WM_MBUTTONDOWN | WM_XBUTTONDOWN | WM_MOUSEWHEEL | WM_MOUSEHWHEEL) && !PAUSED.load(Ordering::SeqCst) {
            let mut out = Vec::new();
            self.map.promote("", &mut out);
            self.send(&out);
        }
        false
    }

    fn timer_ms(&self) -> u32 {
        if self.esc_since.is_some() { 100 } else if !self.map.idle() { 400 } else { 0 }
    }

    fn on_timer(&mut self) {
        if self.esc_since.map(|t| t.elapsed() >= EMERGENCY).unwrap_or(false) {
            self.esc_since = None;
            if !PAUSED.load(Ordering::SeqCst) { self.pause(true); }
        }
        if !self.map.idle() {
            let here = on_user_desktop();
            if here && self.away {
                let out = self.map.reset();
                self.send(&out);
                (self.ctrl, self.alt) = (false, false);
            }
            self.away = !here;
        }
    }

    fn on_opts(&mut self, opts: &Value) -> bool {
        let out = self.map.reset();
        self.send(&out);
        (self.map, self.runs) = load(opts);
        true
    }
}

impl Drop for Keyboard {
    fn drop(&mut self) {
        let out = self.map.reset();
        self.send(&out);
        PAUSED.store(false, Ordering::SeqCst);
    }
}

impl Keyboard {
    fn pause(&mut self, on: bool) {
        let out = self.map.reset();
        self.send(&out);
        PAUSED.store(on, Ordering::SeqCst);
        flash(if on { "Touches personnalisées : en pause" } else { "Touches personnalisées : actives" });
        if let Some(app) = engine::app() {
            use tauri::Emitter;
            let _ = app.emit("wt-keyboard", json!({ "paused": on }));
        }
    }

    fn send(&self, out: &[Out]) -> bool {
        let list = inputs(out);
        for o in out {
            if let Out::Run(i) = o {
                if let Some(r) = self.runs.get(*i).cloned() {
                    std::thread::spawn(move || r.start());
                }
            }
        }
        list.is_empty() || unsafe { SendInput(&list, std::mem::size_of::<INPUT>() as i32) } > 0
    }
}

/// Shows a short message for two seconds, on a thread of its own.
pub fn flash(text: &str) {
    let text = text.to_string();
    std::thread::spawn(move || unsafe {
        use windows::Win32::UI::HiDpi::{SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};
        SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let Some(o) = notice(&text) else { return };
        let end = Instant::now() + Duration::from_millis(2200);
        let mut m = MSG::default();
        while Instant::now() < end {
            while PeekMessageW(&mut m, None, 0, 0, PM_REMOVE).as_bool() { DispatchMessageW(&m); }
            std::thread::sleep(Duration::from_millis(30));
        }
        drop(o);
    });
}

/// Message near the bottom of the screen in use, for as long as it is kept.
pub fn notice(text: &str) -> Option<Overlay> {
    let mut p = POINT::default();
    unsafe { let _ = GetCursorPos(&mut p); }
    let m = screen::monitor_at(p.x, p.y)?;
    let k = m.scale as f32;
    let mut o = Overlay::new(m.x, m.y, 10, 10, false).ok()?;
    let mut size = (0.0, 0.0);
    o.draw(|c| { size = c.measure(text, 16.0 * k, true)?; Ok(()) }).ok()?;
    let (w, h) = (size.0 + 44.0 * k, 46.0 * k);
    o.place(m.x + (m.w - w as i32) / 2, m.work.3 - h as i32 - (40.0 * k) as i32, w as i32, h as i32).ok()?;
    o.draw(|c| {
        c.fill(rect(0.0, 0.0, w, h), 12.0 * k, color(0.09, 0.09, 0.11, 0.95))?;
        c.label(text, rect(0.0, 0.0, w, h), 16.0 * k, true, true, color(1.0, 1.0, 1.0, 1.0))
    }).ok()?;
    o.show(true);
    Some(o)
}

fn tick() -> u64 {
    unsafe { windows::Win32::System::SystemInformation::GetTickCount64() }
}

/// False while Windows shows the lock screen or a consent prompt.
pub fn on_user_desktop() -> bool {
    unsafe {
        match OpenInputDesktop(Default::default(), false, DESKTOP_READOBJECTS) {
            Ok(d) => {
                let mut name = [0u16; 64];
                let mut n = 0;
                let ok = windows::Win32::System::StationsAndDesktops::GetUserObjectInformationW(HANDLE(d.0), windows::Win32::System::StationsAndDesktops::UOI_NAME, Some(name.as_mut_ptr() as *mut _), 128, Some(&mut n)).is_ok();
                let _ = CloseDesktop(d);
                ok && String::from_utf16_lossy(&name).starts_with("Default")
            }
            Err(_) => false,
        }
    }
}

pub fn is_down(vk: u16) -> bool {
    unsafe { GetAsyncKeyState(vk as i32) < 0 }
}

pub fn modifiers_down() -> u16 {
    remap::MODS[1..].iter().filter(|m| is_down(m.1)).map(|m| m.0).sum()
}

const NAV: [u16; 10] = [0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2D, 0x2E];

fn key_of(vk: u16, extended: bool) -> Key {
    let pad = if vk == 0x0D { extended } else { NAV.contains(&vk) && !extended };
    vk | if pad { NUMPAD } else { 0 }
}

fn extended(k: Key) -> bool {
    match k {
        k if k & NUMPAD != 0 => k & 0xFF == 0x0D,
        0xA3 | 0xA5 | 0x5B | 0x5C | 0x5D | 0x6F | 0x90 | 0x2C | 0xA6..=0xB7 => true,
        k => NAV.contains(&k),
    }
}

fn key_input(k: Key, down: bool) -> INPUT {
    let vk = k & 0xFF;
    let mut f = if down { KEYBD_EVENT_FLAGS(0) } else { KEYEVENTF_KEYUP };
    if extended(k) { f |= KEYEVENTF_EXTENDEDKEY; }
    let scan = unsafe { MapVirtualKeyW(vk as u32, MAPVK_VK_TO_VSC) } as u16;
    INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(vk), wScan: scan, dwFlags: f, time: 0, dwExtraInfo: OWN_INPUT } } }
}

/// One press of a key, marked as ours.
pub fn press(k: Key) {
    unsafe { SendInput(&[key_input(k, true), key_input(k, false)], std::mem::size_of::<INPUT>() as i32); }
}

fn inputs(out: &[Out]) -> Vec<INPUT> {
    let mut list = Vec::new();
    for o in out {
        match o {
            Out::Key(k, d) => list.push(key_input(*k, *d)),
            Out::Text(t) => for c in t.replace("\r\n", "\n").encode_utf16() {
                // Applications expect the Enter key, not a "new line" character.
                if c == 10 {
                    list.extend([key_input(0x0D, true), key_input(0x0D, false)]);
                    continue;
                }
                for f in [KEYEVENTF_UNICODE, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP] {
                    list.push(INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(0), wScan: c, dwFlags: f, time: 0, dwExtraInfo: OWN_INPUT } } });
                }
            },
            Out::Run(_) => {}
        }
    }
    list
}

/// Program file of a process, in lower case ("notepad.exe").
pub fn process_name(pid: u32) -> String {
    process_path(pid).map(|p| p.rsplit('\\').next().unwrap_or_default().to_lowercase()).unwrap_or_default()
}

pub fn process_path(pid: u32) -> Option<String> {
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 1024];
        let mut n = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut n).is_ok();
        let _ = CloseHandle(h);
        ok.then(|| String::from_utf16_lossy(&buf[..n as usize]))
    }
}

/// Process behind a window; Store applications live in the frame of another one.
pub fn window_pid(h: HWND) -> u32 {
    struct Find { frame: u32, app: u32 }
    unsafe extern "system" fn child(h: HWND, p: LPARAM) -> BOOL {
        let f = &mut *(p.0 as *mut Find);
        let mut pid = 0;
        GetWindowThreadProcessId(h, Some(&mut pid));
        if pid != 0 && pid != f.frame { f.app = pid; }
        BOOL::from(f.app == 0)
    }
    unsafe {
        let mut pid = 0;
        GetWindowThreadProcessId(h, Some(&mut pid));
        if process_name(pid) == "applicationframehost.exe" {
            let mut f = Find { frame: pid, app: 0 };
            let _ = EnumChildWindows(Some(h), Some(child), LPARAM(&mut f as *mut _ as isize));
            if f.app != 0 { return f.app; }
        }
        pid
    }
}

/// Program of the window in use, in lower case. Remembered until the window changes.
pub fn foreground_app() -> String {
    thread_local!(static LAST: std::cell::RefCell<(isize, String)> = const { std::cell::RefCell::new((0, String::new())) });
    let h = unsafe { GetForegroundWindow() };
    LAST.with(|l| {
        let mut l = l.borrow_mut();
        if l.0 != h.0 as isize {
            *l = (h.0 as isize, if h.is_invalid() { String::new() } else { process_name(window_pid(h)) });
        }
        l.1.clone()
    })
}

/// One line of the settings, or why it cannot be used.
fn read_rule(v: &Value, runs: &mut Vec<run::Run>) -> Result<Rule, String> {
    let s = |v: &Value, k: &str| v[k].as_str().unwrap_or("").trim().to_string();
    let from = parse(&s(&v["from"], "keys"), &s(&v["from"], "then")).ok_or("Choisissez la touche ou le raccourci à remplacer.")?;
    if from.key == 0x4C && from.want == parse("Win+L", "").unwrap().want || from.key == 0x2E && from.want[0] != remap::Side::No && from.want[2] != remap::Side::No {
        return Err("Windows garde ce raccourci pour lui : il ne peut pas être remplacé.".into());
    }
    let alone = v["alone"].as_bool().unwrap_or(false);
    let t = &v["to"];
    let to = match t["kind"].as_str().unwrap_or("") {
        "off" => Target::Off,
        "keys" => {
            let c = parse(&s(t, "keys"), "").ok_or("Choisissez la touche ou le raccourci à envoyer.")?;
            if c == from && !alone { return Err("La touche se remplacerait par elle-même.".into()); }
            Target::Keys(c)
        }
        "text" => {
            let x = t["text"].as_str().unwrap_or("").to_string();
            if x.is_empty() || x.chars().count() > 5000 { return Err("Écrivez le texte à taper (5000 caractères au plus).".into()); }
            Target::Text(x)
        }
        "run" => { runs.push(run::Run::read(t)?); Target::Run(runs.len() - 1) }
        "url" => { runs.push(run::Run::address(&s(t, "url"))?); Target::Run(runs.len() - 1) }
        _ => return Err("Choisissez ce que la touche doit faire.".into()),
    };
    if alone && !from.single() {
        return Err("« Touche tapée seule » ne marche qu’avec une seule touche.".into());
    }
    Ok(Rule { from, to, app: s(v, "app").to_lowercase(), alone, exact: v["exact"].as_bool().unwrap_or(false) })
}

fn load(opts: &Value) -> (Remapper, Vec<run::Run>) {
    let mut runs = Vec::new();
    let rules = opts["rules"].as_array().map(|l| l.iter().filter(|r| r["on"].as_bool().unwrap_or(true)).filter_map(|r| read_rule(r, &mut runs).ok()).collect()).unwrap_or_default();
    (Remapper::new(rules), runs)
}

/// The error of each line, null when it is fine.
fn check(rules: &[Value]) -> Vec<Value> {
    let mut seen: Vec<(remap::Combo, String)> = Vec::new();
    rules.iter().map(|r| match read_rule(r, &mut Vec::new()) {
        Err(e) => json!(e),
        Ok(x) => {
            let key = (x.from, x.app);
            let twice = r["on"].as_bool().unwrap_or(true) && seen.contains(&key);
            if r["on"].as_bool().unwrap_or(true) { seen.push(key); }
            if twice { json!("Cette touche est déjà remplacée plus haut.") } else { Value::Null }
        }
    }).collect()
}

/// Programs with a window, for the "only in this application" list.
fn running_apps() -> Vec<String> {
    unsafe extern "system" fn each(h: HWND, p: LPARAM) -> BOOL {
        if IsWindowVisible(h).as_bool() && GetWindowTextLengthW(h) > 0 {
            (*(p.0 as *mut Vec<u32>)).push(window_pid(h));
        }
        true.into()
    }
    let mut pids: Vec<u32> = Vec::new();
    unsafe { let _ = EnumWindows(Some(each), LPARAM(&mut pids as *mut _ as isize)); }
    let mut names: Vec<String> = pids.into_iter().map(process_name).filter(|n| !n.is_empty()).collect();
    names.sort();
    names.dedup();
    names
}

pub fn call(_app: &tauri::AppHandle, method: &str, args: Value) -> Result<Value, String> {
    match method {
        "status" => Ok(json!({ "paused": PAUSED.load(Ordering::SeqCst) })),
        "record" => {
            let on = args["on"].as_bool().unwrap_or(false);
            RECORDING.store(if on { tick() + 30_000 } else { 0 }, Ordering::SeqCst);
            Ok(Value::Null)
        }
        "check" => {
            let l = args["rules"].as_array().filter(|l| l.len() <= 500).ok_or("Liste non valable.")?;
            Ok(json!(check(l)))
        }
        "apps" => Ok(json!(running_apps())),
        _ => Err("Action inconnue.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_are_checked() {
        let ok = json!({ "from": { "keys": "CapsLock" }, "to": { "kind": "keys", "keys": "LCtrl" } });
        let bad = [
            json!({}), json!({ "from": { "keys": "A" }, "to": { "kind": "keys", "keys": "A" } }), json!({ "from": { "keys": "Win+L" }, "to": { "kind": "off" } }),
            json!({ "from": { "keys": "Ctrl+Alt+Delete" }, "to": { "kind": "off" } }), json!({ "from": { "keys": "F1" }, "to": { "kind": "url", "url": "javascript:alert(1)" } }),
            json!({ "from": { "keys": "Ctrl+B" }, "alone": true, "to": { "kind": "off" } }), json!({ "from": { "keys": "F1" }, "to": { "kind": "run", "path": "" } }),
        ];
        let mut l = vec![ok.clone(), ok.clone()];
        l.extend(bad);
        let r = check(&l);
        assert!(r[0].is_null() && r[1..].iter().all(|x| x.is_string()), "{r:?}");
        let (m, runs) = load(&json!({ "rules": l }));
        assert!(!m.needs_app() && runs.is_empty());
    }

    #[test]
    fn keys_keep_their_side_and_their_place() {
        assert_eq!((key_of(0x25, true), key_of(0x25, false), key_of(0x0D, false), key_of(0x0D, true)), (0x25, 0x25 | NUMPAD, 0x0D, 0x0D | NUMPAD));
        assert!(extended(0x25) && !extended(0x25 | NUMPAD) && extended(0x0D | NUMPAD) && !extended(0x0D) && extended(0xA5) && !extended(0xA4));
        let l = inputs(&[Out::Key(0xA5, true), Out::Text("é\n".into()), Out::Run(0)]);
        assert_eq!(l.len(), 5);
        assert!(l.iter().all(|i| unsafe { i.Anonymous.ki.dwExtraInfo } == OWN_INPUT));
    }

    #[test]
    fn finds_programs() {
        let me = process_name(std::process::id());
        assert!(me.ends_with(".exe"), "{me}");
        assert!(running_apps().windows(2).all(|w| w[0] < w[1]));
    }
}