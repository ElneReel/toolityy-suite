//! Quick Accent: hold a letter, press Space or an arrow, choose the accent, let go.
//!
//! `chars.txt` is the character table of PowerToys (MIT licence, Copyright Microsoft Corporation):
//! "@LANGUAGE -" (or "*" for symbols), then "key-code character character…".

use super::super::engine::{self, KeyEvent, Tool};
use super::super::overlay::{color, rect, Overlay};
use super::super::screen;
use super::keyboard::{foreground_app, modifiers_down, remap};
use crate::store;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use windows::Win32::Foundation::POINT;
use windows::Win32::UI::Input::KeyboardAndMouse::GetKeyState;
use windows::Win32::UI::Shell::{SHQueryUserNotificationState, QUNS_RUNNING_D3D_FULL_SCREEN};
use windows::Win32::UI::WindowsAndMessaging::{GetCursorPos, GetForegroundWindow};

const TABLE: &str = include_str!("chars.txt");
const USE_KEY: &str = "quickaccent-use";
const SPACE: u16 = 0x20;
const LEFT: u16 = 0x25;
const RIGHT: u16 = 0x27;

#[derive(Debug, Clone, Copy, PartialEq)]
enum Mode { Arrows, Space, Both, Hold }

#[derive(Debug, Clone)]
struct Opts {
    langs: Vec<String>,
    mode: Mode,
    /// Milliseconds before the bar shows, and under which nothing is typed.
    delay: u64,
    hold: u64,
    position: String,
    from_left: bool,
    by_use: bool,
    names: bool,
    games: bool,
    excluded: Vec<String>,
}

fn read_opts(v: &Value) -> Opts {
    let known = languages();
    let langs = v["langs"].as_array().map(|l| l.iter().filter_map(|x| x.as_str().map(String::from)).filter(|x| known.iter().any(|k| k.0 == x)).collect()).unwrap_or_else(|| vec!["FR".to_string()]);
    Opts {
        langs,
        mode: match v["mode"].as_str() { Some("arrows") => Mode::Arrows, Some("space") => Mode::Space, Some("hold") => Mode::Hold, _ => Mode::Both },
        delay: v["delay"].as_u64().unwrap_or(300).clamp(50, 5000),
        hold: v["hold"].as_u64().unwrap_or(500).clamp(100, 5000),
        position: v["position"].as_str().unwrap_or("top").into(),
        from_left: v["fromLeft"].as_bool().unwrap_or(false),
        by_use: v["byUse"].as_bool().unwrap_or(false),
        names: v["names"].as_bool().unwrap_or(false),
        games: v["games"].as_bool().unwrap_or(false),
        excluded: v["excluded"].as_str().unwrap_or("").lines().map(|l| l.trim().to_lowercase()).filter(|l| !l.is_empty()).collect(),
    }
}

/// (code, symbols and not a language), in display order.
fn languages() -> Vec<(&'static str, bool)> {
    TABLE.lines().filter_map(|l| l.strip_prefix('@')).filter_map(|l| l.split_once(' ')).map(|(c, g)| (c, g == "*")).collect()
}

/// Characters of each key for these languages, without doubles.
fn table(langs: &[String]) -> HashMap<u16, Vec<String>> {
    let mut out: HashMap<u16, Vec<String>> = HashMap::new();
    let mut on = false;
    for l in TABLE.lines() {
        if let Some(h) = l.strip_prefix('@') {
            on = langs.iter().any(|x| h.split(' ').next() == Some(x));
        } else if on {
            let mut p = l.split(' ');
            let Some(k) = p.next().and_then(|k| u16::from_str_radix(k, 16).ok()) else { continue };
            let list = out.entry(k).or_default();
            for c in p.map(String::from) {
                if !list.contains(&c) { list.push(c); }
            }
        }
    }
    out
}

fn upper(s: &str) -> Option<String> {
    Some(match s {
        "ß" => "ẞ".into(), "ǰ" => "J\u{30c}".into(), "ı" => "İ".into(), "ᵛ" => "ⱽ".into(), "ⁿ" => "ᴺ".into(), "ϑ" => return None,
        _ => s.chars().map(|c| {
            let mut u = c.to_uppercase();
            match (u.len(), c) {
                (1, _) => u.next().unwrap_or(c),
                // Greek letters with a subscript iota keep it.
                (_, '\u{1F80}'..='\u{1FA7}') => char::from_u32(c as u32 + 8).unwrap_or(c),
                (_, 'ᾳ' | 'ῃ' | 'ῳ') => char::from_u32(c as u32 + 9).unwrap_or(c),
                _ => c,
            }
        }).collect(),
    })
}

type Usage = HashMap<String, (u32, i64)>;

fn ranked(list: &[String], capital: bool, usage: Option<&Usage>) -> Vec<String> {
    let mut l: Vec<String> = Vec::new();
    for c in list {
        let c = if capital { match upper(c) { Some(c) => c, None => continue } } else { c.clone() };
        if !l.contains(&c) { l.push(c); }
    }
    if let Some(u) = usage {
        l.sort_by_key(|c| std::cmp::Reverse(u.get(c).copied().unwrap_or_default()));
    }
    l
}

#[derive(Debug, PartialEq, Clone)]
enum Do { Insert(String), Press(u16) }

/// The gesture itself, without Windows: keys and times in, what to type out.
struct Picker {
    o: Opts,
    sets: HashMap<u16, Vec<String>>,
    letter: u16,
    since: u64,
    /// The bar exists (shown once the delay is over).
    open: bool,
    show_at: u64,
    trigger: u16,
    cancelled: bool,
    chars: Vec<String>,
    index: Option<usize>,
    shift_at_start: bool,
    eaten: HashSet<u16>,
}

struct Now<'a> { ms: u64, shift: bool, caps: bool, blocked: &'a dyn Fn() -> bool, usage: Option<&'a Usage> }

impl Picker {
    fn new(o: Opts) -> Picker {
        Picker { sets: table(&o.langs), o, letter: 0, since: 0, open: false, show_at: 0, trigger: 0, cancelled: false, chars: vec![], index: None, shift_at_start: false, eaten: HashSet::new() }
    }

    fn close(&mut self) {
        (self.letter, self.open, self.cancelled, self.index, self.trigger) = (0, false, false, None, 0);
        self.chars.clear();
    }

    fn key(&mut self, vk: u16, down: bool, now: &Now, out: &mut Vec<Do>) -> bool {
        if !down {
            if vk == self.letter { self.up(now.ms, out); }
            return self.eaten.remove(&vk);
        }
        let hold = self.o.mode == Mode::Hold;
        if self.sets.contains_key(&vk) || self.open && (0x30..=0x5A).contains(&vk) {
            if self.open {
                if vk == self.letter { return true; }
                if hold { self.cancelled = true; }
                return false;
            }
            let repeat = vk == self.letter;
            (self.letter, self.since) = (vk, if hold && repeat { self.since } else { now.ms });
            if hold && !repeat && !(now.blocked)() { self.begin(0, self.o.hold, now); }
            return false;
        }
        if self.letter == 0 || !matches!(vk, SPACE | LEFT | RIGHT) {
            return false;
        }
        if vk == SPACE && self.o.mode == Mode::Arrows || vk != SPACE && self.o.mode == Mode::Space {
            return false;
        }
        if !self.open {
            if hold || (now.blocked)() { return false; }
            self.begin(vk, self.o.delay, now);
        }
        if hold && now.ms < self.show_at {
            self.cancelled = true;
        }
        if self.cancelled {
            return false;
        }
        self.next(vk, now.shift && !self.shift_at_start);
        self.eaten.insert(vk);
        true
    }

    fn begin(&mut self, trigger: u16, delay: u64, now: &Now) {
        self.chars = ranked(&self.sets[&self.letter], now.shift || now.caps, now.usage);
        (self.open, self.trigger, self.show_at, self.index, self.cancelled, self.shift_at_start) = (true, trigger, now.ms + delay, None, false, now.shift);
    }

    fn next(&mut self, vk: u16, back: bool) {
        let n = self.chars.len();
        if n == 0 { return; }
        self.index = Some(match (self.index, vk) {
            (None, SPACE) => if back { n - 1 } else { 0 },
            (None, _) if self.o.from_left => 0,
            (None, LEFT) => (n / 2).saturating_sub(1),
            (None, _) => (n / 2).min(n - 1),
            (Some(i), k) => if k == LEFT || k == SPACE && back { (i + n - 1) % n } else { (i + 1) % n },
        });
    }

    fn up(&mut self, ms: u64, out: &mut Vec<Do>) {
        if self.open && !self.cancelled {
            let least = if self.o.mode == Mode::Hold { self.o.hold } else { self.o.delay };
            if ms.saturating_sub(self.since) < least {
                // Too short to be meant: give back the key that was taken.
                if self.trigger != 0 { out.push(Do::Press(self.trigger)); }
            } else if let Some(i) = self.index {
                out.push(Do::Insert(self.chars[i].clone()));
            }
        }
        self.close();
    }

    fn visible(&self, ms: u64) -> bool {
        self.open && !self.cancelled && ms >= self.show_at
    }
}

struct Accents {
    p: Picker,
    usage: Usage,
    bar: Option<Overlay>,
    drawn: Option<Option<usize>>,
    window: isize,
}

pub fn create(opts: &Value) -> Option<Box<dyn Tool>> {
    let o = read_opts(opts);
    let usage = if o.by_use { serde_json::from_value(store::read_json_value(USE_KEY, json!({}))).unwrap_or_default() } else { Usage::new() };
    Some(Box::new(Accents { p: Picker::new(o), usage, bar: None, drawn: None, window: 0 }))
}

fn ms() -> u64 {
    unsafe { windows::Win32::System::SystemInformation::GetTickCount64() }
}

fn foreground() -> isize {
    unsafe { GetForegroundWindow() }.0 as isize
}

impl Tool for Accents {
    fn wants_keyboard(&self) -> bool { true }

    fn on_key(&mut self, e: &KeyEvent) -> bool {
        let p = &mut self.p;
        // Most keys are not for us: decide at once.
        if p.letter == 0 && !p.sets.contains_key(&e.vk) && p.eaten.is_empty() {
            return false;
        }
        let mods = modifiers_down();
        let excluded = p.o.excluded.clone();
        let games = p.o.games;
        let blocked = move || {
            if mods & !(remap::LSHIFT | remap::RSHIFT) != 0 { return true; }
            if !games && unsafe { SHQueryUserNotificationState() }.map(|s| s == QUNS_RUNNING_D3D_FULL_SCREEN).unwrap_or(false) { return true; }
            if excluded.is_empty() { return false; }
            let app = foreground_app();
            excluded.iter().any(|x| app.contains(x.as_str()))
        };
        let now = Now { ms: ms(), shift: mods & (remap::LSHIFT | remap::RSHIFT) != 0, caps: unsafe { GetKeyState(0x14) } & 1 != 0, blocked: &blocked, usage: p.o.by_use.then_some(&self.usage) };
        let (was, mut out) = (p.open, Vec::new());
        let eaten = p.key(e.vk, e.down, &now, &mut out);
        if p.open && !was { self.window = foreground(); }
        for d in out {
            match d {
                Do::Insert(t) => {
                    engine::send_keys(&[(0x08, true), (0x08, false)]);
                    engine::send_text(&t);
                    if self.p.o.by_use { self.count(t); }
                }
                Do::Press(SPACE) => engine::send_text(" "),
                Do::Press(k) => super::keyboard::press(k),
            }
        }
        self.refresh();
        eaten
    }

    fn timer_ms(&self) -> u32 { if self.p.open || self.bar.is_some() { 30 } else { 0 } }

    fn on_timer(&mut self) {
        if self.p.open && self.window != foreground() { self.p.close(); }
        self.refresh();
    }
}

impl Accents {
    fn count(&mut self, c: String) {
        let e = self.usage.entry(c).or_default();
        *e = (e.0.saturating_add(1), chrono::Utc::now().timestamp());
        let v = serde_json::to_value(&self.usage).unwrap_or_default();
        std::thread::spawn(move || { let _ = store::write_json_value(USE_KEY, &v); });
    }

    fn refresh(&mut self) {
        if !self.p.visible(ms()) {
            (self.bar, self.drawn) = (None, None);
        } else if self.drawn != Some(self.p.index) {
            self.drawn = Some(self.p.index);
            if self.bar.is_none() { self.bar = Overlay::new(0, 0, 10, 10, false).ok(); }
            let mut at = POINT::default();
            unsafe { let _ = GetCursorPos(&mut at); }
            let m = window_monitor(self.window).unwrap_or((at.x, at.y));
            if let (Some(b), Some(m)) = (&mut self.bar, screen::monitor_at(m.0, m.1)) {
                if draw(b, &self.p, &m, dark()).is_ok() { b.show(true); }
            }
        }
    }
}

/// Middle of the window being typed in.
fn window_monitor(h: isize) -> Option<(i32, i32)> {
    let mut r = windows::Win32::Foundation::RECT::default();
    unsafe { windows::Win32::UI::WindowsAndMessaging::GetWindowRect(windows::Win32::Foundation::HWND(h as *mut _), &mut r) }.ok()?;
    Some(((r.left + r.right) / 2, (r.top + r.bottom) / 2))
}

pub fn dark() -> bool {
    winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER).open_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize")
        .and_then(|k| k.get_value::<u32, _>("AppsUseLightTheme")).map(|v| v == 0).unwrap_or(false)
}

/// Top left corner of the bar.
fn place(pos: &str, m: &screen::Monitor, w: i32, h: i32) -> (i32, i32) {
    let gap = (24.0 * m.scale) as i32;
    let (l, t, r, b) = m.work;
    let x = if pos.ends_with("left") { l + gap } else if pos.ends_with("right") { r - w - gap } else { l + (r - l - w) / 2 };
    let y = if pos.starts_with("top") { t + gap } else if pos.starts_with("bottom") { b - h - gap } else { t + (b - t - h) / 2 };
    (x, y)
}

fn draw(b: &mut Overlay, p: &Picker, m: &screen::Monitor, dark: bool) -> windows::core::Result<()> {
    let k = m.scale as f32;
    let (cell, pad, high) = (48.0 * k, 6.0 * k, 48.0 * k);
    let mut widths = Vec::new();
    b.draw(|c| { for t in &p.chars { widths.push((c.measure(t, 20.0 * k, false)?.0 + 18.0 * k).max(cell)); } Ok(()) })?;
    // Too many for the screen: keep the chosen one in the middle.
    let most = (m.work.2 - m.work.0) as f32 - 150.0 * k;
    let i = p.index.unwrap_or(0);
    let (mut from, mut to, mut sum) = (i, i + 1, widths[i]);
    loop {
        let (l, r) = (from > 0, to < widths.len());
        let left = l && (!r || i - from <= to - 1 - i);
        if !l && !r { break; }
        let w = if left { widths[from - 1] } else { widths[to] };
        if sum + w > most { break; }
        sum += w;
        if left { from -= 1 } else { to += 1 }
    }
    let info = p.o.names.then(|| describe(p.index.map(|i| p.chars[i].as_str()).unwrap_or("")));
    let mut w = sum + 2.0 * pad;
    if info.is_some() { w = w.max(420.0 * k).min(most); }
    let h = high + 2.0 * pad + if info.is_some() { 30.0 * k } else { 0.0 };
    let (x, y) = place(&p.o.position, m, w as i32, h as i32);
    b.place(x, y, w.ceil() as i32, h.ceil() as i32)?;
    let (back, line, text) = if dark { (color(0.13, 0.13, 0.15, 0.98), color(0.35, 0.35, 0.38, 1.0), color(1.0, 1.0, 1.0, 1.0)) } else { (color(0.98, 0.98, 0.98, 0.98), color(0.75, 0.75, 0.78, 1.0), color(0.09, 0.09, 0.11, 1.0)) };
    b.draw(|c| {
        c.fill(rect(0.0, 0.0, w, h), 10.0 * k, back)?;
        c.frame(rect(0.5, 0.5, w - 1.0, h - 1.0), 10.0 * k, 1.0, line)?;
        let mut x = (w - sum) / 2.0;
        for j in from..to {
            let on = p.index == Some(j);
            if on { c.fill(rect(x + 2.0 * k, pad, widths[j] - 4.0 * k, high), 7.0 * k, color(0.15, 0.39, 0.92, 1.0))?; }
            c.label(&p.chars[j], rect(x, pad, widths[j], high), 20.0 * k, false, true, if on { color(1.0, 1.0, 1.0, 1.0) } else { text })?;
            x += widths[j];
        }
        if let Some(t) = &info { c.label(t, rect(pad, high + pad, w - 2.0 * pad, 30.0 * k), 12.0 * k, false, true, text)?; }
        Ok(())
    })
}

/// "U+00E9 LATIN SMALL LETTER E WITH ACUTE", from the Unicode library of Windows.
fn describe(s: &str) -> String {
    use windows::core::{s, w};
    use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryExW, LOAD_LIBRARY_SEARCH_SYSTEM32};
    type Name = unsafe extern "C" fn(i32, i32, *mut u8, i32, *mut i32) -> i32;
    static FN: std::sync::OnceLock<Option<Name>> = std::sync::OnceLock::new();
    let f = FN.get_or_init(|| unsafe {
        let lib = LoadLibraryExW(w!("icu.dll"), None, LOAD_LIBRARY_SEARCH_SYSTEM32).or_else(|_| LoadLibraryExW(w!("icuuc.dll"), None, LOAD_LIBRARY_SEARCH_SYSTEM32)).ok()?;
        GetProcAddress(lib, s!("u_charName")).map(|p| std::mem::transmute::<_, Name>(p))
    });
    s.chars().map(|c| {
        let mut buf = [0u8; 128];
        let mut err = 0;
        let n = f.map(|f| unsafe { f(c as i32, 0, buf.as_mut_ptr(), 128, &mut err) }).filter(|n| err <= 0 && (0..128).contains(n)).unwrap_or(0) as usize;
        format!("U+{:04X} {}", c as u32, String::from_utf8_lossy(&buf[..n])).trim().to_string()
    }).collect::<Vec<_>>().join(", ")
}

pub fn call(_app: &tauri::AppHandle, method: &str, args: Value) -> Result<Value, String> {
    match method {
        "languages" => Ok(json!(languages().iter().map(|(c, s)| json!({ "id": c, "symbols": s })).collect::<Vec<_>>())),
        // What the chosen languages give, for the settings page.
        "preview" => {
            let t = table(&read_opts(&args).langs);
            let mut keys: Vec<_> = t.into_iter().filter(|(k, _)| (0x41..=0x5A).contains(k)).collect();
            keys.sort();
            Ok(json!(keys.into_iter().map(|(k, l)| json!([char::from(k as u8).to_string(), l])).collect::<Vec<_>>()))
        }
        "forget" => store::write_json_value(USE_KEY, &json!({})).map(|_| Value::Null),
        _ => Err("Action inconnue.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn picker(v: Value) -> Picker { Picker::new(read_opts(&v)) }

    /// (key, down, time)
    fn play(p: &mut Picker, shift: bool, keys: &[(u16, bool, u64)]) -> (Vec<Do>, Vec<bool>) {
        let (mut out, mut eaten) = (vec![], vec![]);
        for (k, d, t) in keys {
            eaten.push(p.key(*k, *d, &Now { ms: *t, shift, caps: false, blocked: &|| false, usage: None }, &mut out));
        }
        (out, eaten)
    }
    const E: u16 = 0x45;

    #[test]
    fn table_is_complete() {
        assert_eq!(languages().len(), 47);
        assert_eq!(table(&["FR".into()])[&E], ["é", "è", "ê", "ë", "€"]);
        let all: Vec<String> = languages().iter().map(|l| l.0.into()).collect();
        let t = table(&all);
        assert_eq!(t.len(), 44);
        assert!(t.values().all(|l| l.iter().all(|c| !c.is_empty()) && l.iter().collect::<HashSet<_>>().len() == l.len()));
        assert_eq!(read_opts(&json!({})).langs, ["FR"]);
        assert_eq!(read_opts(&json!({ "langs": ["FR", "XX"] })).langs, ["FR"]);
    }

    #[test]
    fn choose_with_space() {
        let mut p = picker(json!({}));
        let (out, eaten) = play(&mut p, false, &[(E, true, 0), (SPACE, true, 100), (SPACE, false, 150), (E, true, 200), (SPACE, true, 400), (E, false, 600), (SPACE, false, 610)]);
        assert_eq!(out, [Do::Insert("è".into())]);
        assert_eq!(eaten, [false, true, true, true, true, false, true]);
        assert!(!p.open);
    }

    #[test]
    fn fast_typing_is_left_alone() {
        let mut p = picker(json!({}));
        assert_eq!(play(&mut p, false, &[(E, true, 0), (SPACE, true, 100), (E, false, 150), (SPACE, false, 160)]).0, [Do::Press(SPACE)]);
        assert_eq!(play(&mut p, false, &[(E, true, 1000), (E, false, 1050), (SPACE, true, 1060), (SPACE, false, 1100)]), (vec![], vec![false; 4]));
        assert_eq!(play(&mut p, false, &[(E, true, 2000), (LEFT, true, 2010), (E, false, 2020)]).0, [Do::Press(LEFT)]);
    }

    #[test]
    fn arrows_start_in_the_middle_and_wrap() {
        let mut p = picker(json!({ "mode": "arrows" }));
        assert_eq!(play(&mut p, false, &[(E, true, 0), (LEFT, true, 10), (E, false, 900)]).0, [Do::Insert("è".into())]);
        assert_eq!(play(&mut p, false, &[(E, true, 0), (RIGHT, true, 10), (RIGHT, true, 20), (RIGHT, true, 30), (RIGHT, true, 40), (E, false, 900)]).0, [Do::Insert("é".into())]);
        assert_eq!(play(&mut p, false, &[(E, true, 0), (SPACE, true, 10), (E, false, 900)]).0, []);
        let mut p = picker(json!({ "mode": "arrows", "fromLeft": true }));
        assert_eq!(play(&mut p, false, &[(E, true, 0), (RIGHT, true, 10), (E, false, 900)]).0, [Do::Insert("é".into())]);
    }

    #[test]
    fn capitals() {
        let mut p = picker(json!({}));
        assert_eq!(play(&mut p, true, &[(E, true, 0), (SPACE, true, 10), (E, false, 900)]).0, [Do::Insert("É".into())]);
        assert_eq!(["œ", "ß", "ᾳ", "ᾀ", "°c"].map(|c| upper(c).unwrap()), ["Œ", "ẞ", "ᾼ", "ᾈ", "°C"]);
    }

    #[test]
    fn hold_mode() {
        let mut p = picker(json!({ "mode": "hold" }));
        assert_eq!(play(&mut p, false, &[(E, true, 0), (E, true, 400), (E, true, 550), (RIGHT, true, 600), (E, false, 700)]).0, [Do::Insert("ê".into())]);
        // Space before the bar is an ordinary space.
        let (out, eaten) = play(&mut p, false, &[(E, true, 0), (SPACE, true, 100), (E, false, 900)]);
        assert_eq!((out, eaten[1]), (vec![], false));
        // Another letter cancels.
        assert_eq!(play(&mut p, false, &[(E, true, 0), (0x42, true, 600), (E, false, 900)]).0, []);
        assert!(!p.open && p.letter == 0);
    }

    #[test]
    fn most_used_first() {
        let l = table(&["FR".into()])[&E].clone();
        let u = Usage::from([("ê".into(), (3, 1)), ("€".into(), (3, 9)), ("ë".into(), (1, 5))]);
        assert_eq!(ranked(&l, false, Some(&u)), ["€", "ê", "ë", "é", "è"]);
    }

    #[test]
    fn bar_fits_every_screen() {
        let mut b = Overlay::new(0, 0, 10, 10, false).unwrap();
        let all: Vec<&str> = languages().iter().map(|l| l.0).collect();
        for (langs, scale, w) in [(vec!["FR"], 1.0, 1920), (all, 1.5, 1280)] {
            let mut p = picker(json!({ "langs": langs, "names": true }));
            play(&mut p, false, &[(0x41, true, 0), (SPACE, true, 10)]);
            let m = screen::Monitor { name: String::new(), x: -w, y: -100, w, h: 800, work: (-w, -100, 0, 660), scale, primary: false };
            for i in [0, p.chars.len() / 2, p.chars.len() - 1] {
                p.index = Some(i);
                draw(&mut b, &p, &m, true).unwrap();
                assert!(b.size().0 <= w - 150 && b.pixels().chunks(4).any(|c| c[0] > 200 && c[2] < 80));
            }
            let (s, pos) = (b.size(), place("bottom-right", &m, b.size().0, b.size().1));
            assert!(pos.0 > -w && pos.0 + s.0 < 0 && pos.1 + s.1 < 660);
        }
    }

    #[test]
    fn names_of_characters() {
        let d = describe("é");
        assert!(d.starts_with("U+00E9") && d.contains("ACUTE"), "{d}");
    }
}