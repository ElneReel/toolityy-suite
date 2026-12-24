//! Small helpers shared by the window and mouse tools.

use super::engine::OWN_INPUT;
use super::overlay::{color, rect, Overlay};
use super::screen;
use serde_json::Value;
use std::sync::mpsc::Sender;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use windows::core::{BOOL, PWSTR};
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Direct2D::Common::D2D1_COLOR_F;
use windows::Win32::Graphics::Dwm::*;
use windows::Win32::Security::*;
use windows::Win32::System::Threading::*;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::Shell::{SHQueryUserNotificationState, QUNS_RUNNING_D3D_FULL_SCREEN};
use windows::Win32::UI::WindowsAndMessaging::*;

// ---- options ----

pub fn flag(o: &Value, k: &str, def: bool) -> bool {
    o.get(k).and_then(Value::as_bool).unwrap_or(def)
}

/// A number kept inside its limits.
pub fn num(o: &Value, k: &str, def: f64, min: f64, max: f64) -> f64 {
    o.get(k).and_then(|v| v.as_f64().or_else(|| v.as_str()?.trim().parse().ok())).filter(|n| n.is_finite()).unwrap_or(def).clamp(min, max)
}

pub fn text<'a>(o: &'a Value, k: &str, def: &'a str) -> &'a str {
    o.get(k).and_then(Value::as_str).unwrap_or(def)
}

/// "#RRGGBB" or "#AARRGGBB".
pub fn parse_color(s: &str) -> Option<D2D1_COLOR_F> {
    let h = s.trim().strip_prefix('#')?;
    let v = u32::from_str_radix(h, 16).ok()?;
    let a = match h.len() { 6 => 255, 8 => v >> 24, _ => return None };
    let f = |n: u32| (n & 255) as f32 / 255.0;
    Some(color(f(v >> 16), f(v >> 8), f(v), a as f32 / 255.0))
}

pub fn color_opt(o: &Value, k: &str, def: &str) -> D2D1_COLOR_F {
    parse_color(text(o, k, def)).or_else(|| parse_color(def)).unwrap_or(color(0.0, 0.0, 0.0, 1.0))
}

pub fn alpha(c: D2D1_COLOR_F, by: f32) -> D2D1_COLOR_F {
    D2D1_COLOR_F { a: (c.a * by).clamp(0.0, 1.0), ..c }
}

/// One application or title per line, in upper case.
pub fn names(o: &Value, k: &str) -> Vec<String> {
    text(o, k, "").lines().map(|l| l.trim().to_uppercase()).filter(|l| !l.is_empty()).collect()
}

/// The name of the program file (or a part that reaches it), or a part of the window title.
pub fn name_matches(path: &str, title: &str, list: &[String]) -> bool {
    let (path, title) = (path.to_uppercase(), title.to_uppercase());
    let file = path.rfind('\\').map(|i| i + 1).unwrap_or(0);
    list.iter().any(|n| path.rfind(n.as_str()).map(|p| p <= file && p + n.len() >= file.max(1)).unwrap_or(false) || title.contains(n.as_str()))
}

// ---- windows ----

pub fn title(h: HWND) -> String {
    let mut b = [0u16; 512];
    let n = unsafe { GetWindowTextW(h, &mut b) };
    String::from_utf16_lossy(&b[..n.max(0) as usize])
}

pub fn class(h: HWND) -> String {
    let mut b = [0u16; 256];
    let n = unsafe { GetClassNameW(h, &mut b) };
    String::from_utf16_lossy(&b[..n.max(0) as usize])
}

pub fn window_pid(h: HWND) -> u32 {
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(h, Some(&mut pid)) };
    pid
}

/// Process of the application, also for Store apps, whose frame belongs to another program.
pub fn app_pid(h: HWND) -> u32 {
    unsafe extern "system" fn each(c: HWND, out: LPARAM) -> BOOL {
        let out = &mut *(out.0 as *mut (u32, u32));
        let pid = window_pid(c);
        if pid != out.0 && class(c) == "Windows.UI.Core.CoreWindow" {
            out.1 = pid;
            return false.into();
        }
        true.into()
    }
    let pid = window_pid(h);
    if class(h) != "ApplicationFrameWindow" {
        return pid;
    }
    let mut out = (pid, pid);
    unsafe { let _ = EnumChildWindows(Some(h), Some(each), LPARAM(&mut out as *mut _ as isize)); }
    out.1
}

struct Handle(HANDLE);
impl Drop for Handle {
    fn drop(&mut self) {
        unsafe { let _ = CloseHandle(self.0); }
    }
}

pub fn process_path(pid: u32) -> String {
    unsafe {
        let Ok(p) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).map(Handle) else { return String::new() };
        let mut b = vec![0u16; 32_768];
        let mut n = b.len() as u32;
        match QueryFullProcessImageNameW(p.0, PROCESS_NAME_WIN32, PWSTR(b.as_mut_ptr()), &mut n) {
            Ok(()) => String::from_utf16_lossy(&b[..n as usize]),
            Err(_) => String::new(),
        }
    }
}

pub fn app_path(h: HWND) -> String {
    process_path(app_pid(h))
}

pub fn excluded(h: HWND, list: &[String]) -> bool {
    !list.is_empty() && name_matches(&app_path(h), &title(h), list)
}

fn integrity(pid: u32) -> Option<u32> {
    unsafe {
        let p = Handle(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?);
        let mut t = HANDLE::default();
        OpenProcessToken(p.0, TOKEN_QUERY, &mut t).ok()?;
        let t = Handle(t);
        let mut b = [0u64; 16];
        let mut n = 0;
        GetTokenInformation(t.0, TokenIntegrityLevel, Some(b.as_mut_ptr() as *mut _), std::mem::size_of_val(&b) as u32, &mut n).ok()?;
        let sid = (*(b.as_ptr() as *const TOKEN_MANDATORY_LABEL)).Label.Sid;
        let last = (*GetSidSubAuthorityCount(sid)).checked_sub(1)?;
        Some(*GetSidSubAuthority(sid, last as u32))
    }
}

/// True when Windows forbids us to move this window: it runs with higher rights.
pub fn protected(h: HWND) -> bool {
    static MINE: OnceLock<u32> = OnceLock::new();
    let mine = *MINE.get_or_init(|| integrity(std::process::id()).unwrap_or(0x2000));
    integrity(window_pid(h)).map(|t| t > mine).unwrap_or(true)
}

pub const PROTECTED: &str = "Cette fenêtre tourne en administrateur : Windows interdit d’y toucher.";

pub fn window_rect(h: HWND) -> Option<RECT> {
    let mut r = RECT::default();
    unsafe { GetWindowRect(h, &mut r) }.ok().map(|_| r)
}

/// What the eye sees, without the invisible borders.
pub fn frame_rect(h: HWND) -> Option<RECT> {
    let mut r = RECT::default();
    unsafe { DwmGetWindowAttribute(h, DWMWA_EXTENDED_FRAME_BOUNDS, &mut r as *mut _ as *mut _, 16) }.ok().map(|_| r).filter(|r| r.right > r.left).or_else(|| window_rect(h))
}

/// Hidden by Windows: other desktop, sleeping Store app.
pub fn cloaked(h: HWND) -> bool {
    let mut c = 0u32;
    unsafe { DwmGetWindowAttribute(h, DWMWA_CLOAKED, &mut c as *mut _ as *mut _, 4) }.is_ok() && c != 0
}

pub fn style(h: HWND) -> (WINDOW_STYLE, WINDOW_EX_STYLE) {
    unsafe { (WINDOW_STYLE(GetWindowLongPtrW(h, GWL_STYLE) as u32), WINDOW_EX_STYLE(GetWindowLongPtrW(h, GWL_EXSTYLE) as u32)) }
}

pub fn is_maximized(h: HWND) -> bool {
    unsafe { IsZoomed(h) }.as_bool()
}

/// Every top window, the front one first.
pub fn top_windows() -> Vec<HWND> {
    unsafe extern "system" fn each(h: HWND, out: LPARAM) -> BOOL {
        (*(out.0 as *mut Vec<HWND>)).push(h);
        true.into()
    }
    let mut out: Vec<HWND> = Vec::new();
    unsafe { let _ = EnumWindows(Some(each), LPARAM(&mut out as *mut _ as isize)); }
    out
}

/// A real application window on this desktop, not a menu, a tooltip or a part of Windows.
pub fn is_app_window(h: HWND) -> bool {
    let (s, ex) = style(h);
    let popup = s.contains(WS_POPUP) && !(s.contains(WS_CAPTION) || s.contains(WS_MINIMIZEBOX) || s.contains(WS_MAXIMIZEBOX));
    unsafe { IsWindowVisible(h) }.as_bool()
        && !ex.contains(WS_EX_TOOLWINDOW)
        && unsafe { GetAncestor(h, GA_ROOT) } == h
        && !popup
        && !cloaked(h)
        && !is_system_window(h)
}

pub fn is_system_window(h: HWND) -> bool {
    const CLASSES: &[&str] = &[
        "Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd", "SysListView32", "NotifyIconOverflowWindow", "TopLevelWindowForOverflowXamlIsland",
        "tooltips_class32", "#32768", "MultitaskingViewFrame", "XamlExplorerHostIslandWindow", "Windows.UI.Composition.DesktopWindowContentBridge",
        "Shell_InputSwitchTopLevelWindow", "ControlCenterWindow", "WindowsDashboard", "MsoSplash", "Windows.UI.Core.CoreWindow", "ToolitySuiteOverlay",
    ];
    let c = class(h);
    CLASSES.contains(&c.as_str())
}

/// Brings a window to the front.
pub fn activate(h: HWND) {
    unsafe {
        if IsIconic(h).as_bool() {
            let _ = ShowWindowAsync(h, SW_RESTORE);
        }
        // Windows gives the front only to the program that got the last input.
        let input = INPUT { r#type: INPUT_MOUSE, Anonymous: INPUT_0 { mi: MOUSEINPUT { dwExtraInfo: OWN_INPUT, ..Default::default() } } };
        SendInput(&[input], std::mem::size_of::<INPUT>() as i32);
        if !SetForegroundWindow(h).as_bool() {
            let _ = BringWindowToTop(h);
        }
    }
}

/// A full screen game is running.
pub fn game_mode() -> bool {
    unsafe { SHQueryUserNotificationState() }.map(|s| s == QUNS_RUNNING_D3D_FULL_SCREEN).unwrap_or(false)
}

pub fn accent() -> D2D1_COLOR_F {
    winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER)
        .open_subkey("Software\\Microsoft\\Windows\\DWM")
        .and_then(|k| k.get_value::<u32, _>("AccentColor"))
        .map(|v| color((v & 255) as f32 / 255.0, (v >> 8 & 255) as f32 / 255.0, (v >> 16 & 255) as f32 / 255.0, 1.0))
        .unwrap_or(color(0.0, 0.47, 0.84, 1.0))
}

// ---- placing windows, away from the engine thread ----

#[derive(Debug, Clone, Copy)]
pub struct Place {
    pub hwnd: isize,
    /// Wanted visible frame, in screen pixels.
    pub to: (i32, i32, i32, i32),
}

/// Window rectangle that makes the visible frame fill `to`. `win` and `frame` are measured now.
pub fn adjust(to: (i32, i32, i32, i32), win: RECT, frame: RECT, resizable: bool) -> (i32, i32, i32, i32) {
    let l = to.0 - (frame.left - win.left);
    let t = to.1 - (frame.top - win.top);
    if !resizable {
        return (l, t, l + win.right - win.left, t + win.bottom - win.top);
    }
    (l, t, to.2 + (win.right - frame.right), to.3 + (win.bottom - frame.bottom))
}

/// Moves one window now. False when Windows refuses. Can wait for a slow window: not for the engine thread.
pub fn place_now(p: Place) -> bool {
    let h = HWND(p.hwnd as *mut _);
    unsafe {
        if IsIconic(h).as_bool() || IsZoomed(h).as_bool() {
            let _ = ShowWindow(h, SW_SHOWNOACTIVATE);
            // Some applications need a moment to leave the full size.
            for _ in 0..10 {
                if !IsZoomed(h).as_bool() && !IsIconic(h).as_bool() { break; }
                std::thread::sleep(Duration::from_millis(30));
            }
        }
        let resizable = style(h).0.contains(WS_THICKFRAME);
        // Twice: a window that changes screen can resize itself for the new scale.
        for _ in 0..2 {
            let (Some(w), Some(f)) = (window_rect(h), frame_rect(h)) else { return false };
            let (l, t, r, b) = adjust(p.to, w, f, resizable);
            if (l, t, r, b) == (w.left, w.top, w.right, w.bottom) {
                return true;
            }
            if SetWindowPos(h, None, l, t, r - l, b - t, SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER).is_err() {
                return false;
            }
        }
        true
    }
}

/// Moves windows one after the other on a worker thread, and says when Windows refuses.
pub fn place(list: Vec<Place>) {
    static WORK: OnceLock<Mutex<Sender<Vec<Place>>>> = OnceLock::new();
    let tx = WORK.get_or_init(|| {
        let (tx, rx) = std::sync::mpsc::channel::<Vec<Place>>();
        std::thread::spawn(move || {
            dpi_aware();
            for list in rx {
                let refused = list.into_iter().filter(|p| !place_now(*p) && unsafe { IsWindow(Some(HWND(p.hwnd as *mut _))) }.as_bool()).count();
                if refused > 0 {
                    toast(PROTECTED);
                }
            }
        });
        Mutex::new(tx)
    });
    let _ = tx.lock().unwrap_or_else(|e| e.into_inner()).send(list);
}

pub fn dpi_aware() {
    use windows::Win32::UI::HiDpi::*;
    unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
}

// ---- mouse ----

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Button { Left, Right, Middle }

/// (button, down) of a hook message.
pub fn button_of(msg: u32) -> Option<(Button, bool)> {
    Some(match msg {
        WM_LBUTTONDOWN => (Button::Left, true),
        WM_LBUTTONUP => (Button::Left, false),
        WM_RBUTTONDOWN => (Button::Right, true),
        WM_RBUTTONUP => (Button::Right, false),
        WM_MBUTTONDOWN => (Button::Middle, true),
        WM_MBUTTONUP => (Button::Middle, false),
        _ => return None,
    })
}

/// SendInput and GetAsyncKeyState speak about the physical button: swapped buttons are put back.
pub fn physical(b: Button, swapped: bool) -> Button {
    match (b, swapped) {
        (Button::Left, true) => Button::Right,
        (Button::Right, true) => Button::Left,
        _ => b,
    }
}

fn swapped() -> bool {
    unsafe { GetSystemMetrics(SM_SWAPBUTTON) != 0 }
}

pub fn send_button(b: Button, down: bool) {
    let f = match (physical(b, swapped()), down) {
        (Button::Left, true) => MOUSEEVENTF_LEFTDOWN,
        (Button::Left, false) => MOUSEEVENTF_LEFTUP,
        (Button::Right, true) => MOUSEEVENTF_RIGHTDOWN,
        (Button::Right, false) => MOUSEEVENTF_RIGHTUP,
        (Button::Middle, true) => MOUSEEVENTF_MIDDLEDOWN,
        (Button::Middle, false) => MOUSEEVENTF_MIDDLEUP,
    };
    let i = INPUT { r#type: INPUT_MOUSE, Anonymous: INPUT_0 { mi: MOUSEINPUT { dwFlags: f, dwExtraInfo: OWN_INPUT, ..Default::default() } } };
    unsafe { SendInput(&[i], std::mem::size_of::<INPUT>() as i32); }
}

pub fn button_down(b: Button) -> bool {
    down(match physical(b, swapped()) { Button::Left => VK_LBUTTON, Button::Right => VK_RBUTTON, Button::Middle => VK_MBUTTON }.0)
}

pub fn down(vk: u16) -> bool {
    unsafe { GetAsyncKeyState(vk as i32) as u16 & 0x8000 != 0 }
}

pub fn cursor() -> POINT {
    let mut p = POINT::default();
    unsafe { let _ = GetCursorPos(&mut p); }
    p
}

/// x, y, width, height of all screens together.
pub fn virtual_screen() -> (i32, i32, i32, i32) {
    unsafe { (GetSystemMetrics(SM_XVIRTUALSCREEN), GetSystemMetrics(SM_YVIRTUALSCREEN), GetSystemMetrics(SM_CXVIRTUALSCREEN), GetSystemMetrics(SM_CYVIRTUALSCREEN)) }
}

// ---- windows of our own threads ----

/// Handles the waiting messages of this thread. False when it has to stop.
pub fn pump() -> bool {
    let mut m = MSG::default();
    unsafe {
        while PeekMessageW(&mut m, None, 0, 0, PM_REMOVE).as_bool() {
            if m.message == WM_QUIT { return false; }
            let _ = TranslateMessage(&m);
            DispatchMessageW(&m);
        }
    }
    true
}

/// Short message at the bottom of the screen, without taking the focus.
pub fn toast(msg: &str) {
    static LAST: Mutex<Option<(Instant, String)>> = Mutex::new(None);
    {
        let mut l = LAST.lock().unwrap_or_else(|e| e.into_inner());
        if l.as_ref().map(|(t, m)| m == msg && t.elapsed() < Duration::from_secs(4)).unwrap_or(false) {
            return;
        }
        *l = Some((Instant::now(), msg.to_string()));
    }
    let msg = msg.to_string();
    std::thread::spawn(move || {
        dpi_aware();
        let p = cursor();
        let Some(m) = screen::monitor_at(p.x, p.y) else { return };
        let Ok(o) = toast_overlay(&msg, &m) else { return };
        o.show(true);
        let end = Instant::now() + Duration::from_millis(2600);
        while Instant::now() < end && pump() {
            std::thread::sleep(Duration::from_millis(30));
        }
    });
}

fn toast_overlay(msg: &str, m: &screen::Monitor) -> windows::core::Result<Overlay> {
    let k = m.scale as f32;
    let mut o = Overlay::new(m.x, m.y, 10, 10, false)?;
    let mut size = (0.0, 0.0);
    o.draw(|c| { size = c.measure(msg, 15.0 * k, false)?; Ok(()) })?;
    let (w, h) = ((size.0 + 40.0 * k).min(m.w as f32), size.1 + 24.0 * k);
    o.place(m.x + (m.w - w as i32) / 2, m.work.3 - h as i32 - (40.0 * k) as i32, w as i32, h as i32)?;
    o.draw(|c| {
        c.fill(rect(0.0, 0.0, w, h), 10.0 * k, color(0.12, 0.13, 0.16, 0.96))?;
        c.label(msg, rect(0.0, 0.0, w, h), 15.0 * k, false, true, color(1.0, 1.0, 1.0, 1.0))
    })?;
    Ok(o)
}

/// easeOutCubic, close to the curve used by PowerToys.
pub fn ease(t: f32) -> f32 {
    1.0 - (1.0 - t.clamp(0.0, 1.0)).powi(3)
}

/// Runs a test on a desktop of its own, that is never shown.
#[cfg(test)]
pub fn private_desktop(f: impl FnOnce() + Send + 'static) {
    use windows::Win32::System::StationsAndDesktops::*;
    std::thread::spawn(move || unsafe {
        dpi_aware();
        let name = windows::core::HSTRING::from(format!("ToolityyTest{:?}", std::thread::current().id()).replace(|c: char| !c.is_alphanumeric(), ""));
        let d = CreateDesktopW(&name, None, None, DESKTOP_CONTROL_FLAGS(0), 0x1000_0000, None).unwrap();
        SetThreadDesktop(d).unwrap();
        let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(f));
        let _ = CloseDesktop(d);
        if let Err(e) = r { std::panic::resume_unwind(e); }
    }).join().unwrap_or_else(|e| std::panic::resume_unwind(e));
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn options_are_checked() {
        let o = json!({ "a": 500, "b": "12", "c": "x", "d": true, "l": " Notepad.exe \n\nvlc" });
        assert_eq!(num(&o, "a", 1.0, 0.0, 100.0), 100.0);
        assert_eq!(num(&o, "b", 1.0, 0.0, 100.0), 12.0);
        assert_eq!(num(&o, "c", 1.0, 0.0, 100.0), 1.0);
        assert!(flag(&o, "d", false) && flag(&o, "z", true));
        assert_eq!(names(&o, "l"), ["NOTEPAD.EXE", "VLC"]);
    }

    #[test]
    fn colors() {
        let c = parse_color("#80FF0000").unwrap();
        assert!((c.a - 128.0 / 255.0).abs() < 0.001 && c.r == 1.0 && c.g == 0.0);
        assert_eq!(parse_color("#0000ff").unwrap().a, 1.0);
        for bad in ["", "red", "#12", "#zzzzzz"] { assert!(parse_color(bad).is_none()); }
    }

    #[test]
    fn excluded_names_look_at_the_file_not_the_folders() {
        let l = |s: &str| vec![s.to_uppercase()];
        let p = "C:\\Program Files\\Editor\\note.exe";
        assert!(name_matches(p, "", &l("note.exe")));
        assert!(name_matches(p, "", &l("note")));
        assert!(!name_matches(p, "", &l("Program")));
        assert!(name_matches(p, "Mon document", &l("document")));
        assert!(!name_matches("", "", &l("note")));
    }

    #[test]
    fn invisible_borders_are_added() {
        let r = |l, t, r, b| RECT { left: l, top: t, right: r, bottom: b };
        assert_eq!(adjust((-1000, 0, 0, 500), r(10, 10, 310, 210), r(17, 10, 303, 203), true), (-1007, 0, 7, 507));
        assert_eq!(adjust((0, 0, 900, 900), r(10, 10, 310, 210), r(17, 10, 303, 203), false), (-7, 0, 293, 200));
    }

    #[test]
    fn own_process_is_reachable_and_not_protected() {
        assert!(integrity(std::process::id()).unwrap() >= 0x1000);
        assert!(process_path(std::process::id()).to_lowercase().ends_with(".exe"));
        assert_eq!(process_path(0), "");
    }

    #[test]
    fn swapped_buttons() {
        assert_eq!(physical(Button::Left, true), Button::Right);
        assert_eq!(physical(Button::Middle, true), Button::Middle);
        assert_eq!(physical(Button::Left, false), Button::Left);
    }

    #[test]
    fn toast_is_drawn_but_not_shown() {
        let m = screen::Monitor { name: String::new(), x: -800, y: 0, w: 800, h: 600, work: (-800, 0, 0, 560), scale: 1.5, primary: false };
        let o = toast_overlay("Bonjour", &m).unwrap();
        assert!(o.size().0 > 60 && o.pixels().iter().any(|b| *b > 200));
        assert!(!unsafe { IsWindowVisible(o.hwnd) }.as_bool());
    }
}
