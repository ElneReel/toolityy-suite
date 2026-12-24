//! Keeps a part of a window in view: live copy made by Windows, or a fixed picture.
//! The other program's window is never touched.

use super::super::engine::Tool;
use super::super::overlay::color;
use super::super::screen::{self, Shot};
use super::super::session::{self, Drag, Scene, Screen, Slot};
use serde_json::Value;
use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::Mutex;
use windows::core::{w, HSTRING, PCWSTR};
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Dwm::*;
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::HiDpi::{AdjustWindowRectExForDpi, GetDpiForWindow};
use windows::Win32::UI::Input::KeyboardAndMouse::{SetCapture, VK_ESCAPE};
use windows::Win32::UI::WindowsAndMessaging::*;

const CLASS: PCWSTR = w!("ToolitySuiteCrop");
static SLOT: Slot = Mutex::new(None);
/// Crop windows on screen, each on its own thread.
static OPEN: Mutex<Vec<isize>> = Mutex::new(Vec::new());

struct Crop {
    opts: Value,
}

pub fn create(opts: &Value) -> Option<Box<dyn Tool>> {
    Some(Box::new(Crop { opts: opts.clone() }))
}

pub fn call(_app: &tauri::AppHandle, method: &str, _args: Value) -> Result<Value, String> {
    match method {
        "closeAll" => {
            close_all();
            Ok(Value::Null)
        }
        _ => Err("Action inconnue.".into()),
    }
}

fn close_all() {
    for h in OPEN.lock().unwrap_or_else(|e| e.into_inner()).iter() {
        unsafe { let _ = PostMessageW(Some(HWND(*h as *mut _)), WM_CLOSE, WPARAM(0), LPARAM(0)); }
    }
}

impl Tool for Crop {
    fn on_hotkey(&mut self, action: &str) {
        let source = unsafe { GetForegroundWindow() };
        let (live, top) = (action == "thumbnail", self.opts["onTop"].as_bool().unwrap_or(true));
        let source = source.0 as isize;
        session::toggle(&SLOT, move || choose(HWND(source as *mut _), live, top));
    }
    fn on_opts(&mut self, opts: &Value) -> bool {
        self.opts = opts.clone();
        true
    }
}

impl Drop for Crop {
    fn drop(&mut self) {
        session::stop(&SLOT);
        close_all();
    }
}

type Area = (i32, i32, i32, i32);

/// Common part of two x, y, width, height areas.
fn meet(a: Area, b: Area) -> Option<Area> {
    let (l, t) = (a.0.max(b.0), a.1.max(b.1));
    let (r, d) = ((a.0 + a.2).min(b.0 + b.2), (a.1 + a.3).min(b.1 + b.3));
    (r > l && d > t).then_some((l, t, r - l, d - t))
}

/// Picture as large as possible in the middle of the window, same shape.
fn fit(pic: (i32, i32), win: (i32, i32)) -> RECT {
    let k = (win.0 as f64 / pic.0.max(1) as f64).min(win.1 as f64 / pic.1.max(1) as f64);
    let (w, h) = ((pic.0 as f64 * k).round() as i32, (pic.1 as f64 * k).round() as i32);
    let (l, t) = ((win.0 - w) / 2, (win.1 - h) / 2);
    RECT { left: l, top: t, right: l + w, bottom: t + h }
}

/// Selected part inside the source window. Old programs are drawn small then enlarged by Windows: `drawn` tells their real size.
fn inside(sel: Area, win: RECT, drawn: (i32, i32)) -> RECT {
    let (w, h) = ((win.right - win.left).max(1), (win.bottom - win.top).max(1));
    let k = |real: i32, seen: i32| {
        let k = real as f64 / seen as f64;
        if (k - 1.0).abs() > 0.1 && real > 0 { k } else { 1.0 }
    };
    let (kx, ky) = (k(drawn.0, w), k(drawn.1, h));
    let x = |v: i32| ((v - win.left) as f64 * kx).round() as i32;
    let y = |v: i32| ((v - win.top) as f64 * ky).round() as i32;
    RECT { left: x(sel.0), top: y(sel.1), right: x(sel.0 + sel.2), bottom: y(sel.1 + sel.3) }
}

/// Where the crop window appears: near the selection, whole on the screen.
fn place(sel: Area, frame: (i32, i32), work: (i32, i32, i32, i32)) -> Area {
    let (w, h) = (frame.0.min(work.2 - work.0), frame.1.min(work.3 - work.1));
    ((sel.0 + 32).min(work.2 - w).max(work.0), (sel.1 + 32).min(work.3 - h).max(work.1), w, h)
}

fn text_of(f: impl FnOnce(&mut [u16]) -> i32) -> String {
    let mut b = [0u16; 256];
    let n = f(&mut b).clamp(0, 256) as usize;
    String::from_utf16_lossy(&b[..n])
}

/// Visible frame of a normal window, without its invisible borders.
fn bounds(source: HWND) -> Option<Area> {
    unsafe {
        if !IsWindow(Some(source)).as_bool() || IsIconic(source).as_bool() {
            return None;
        }
        let class = text_of(|b| GetClassNameW(source, b));
        if ["Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd", "ToolitySuiteCrop"].contains(&class.as_str()) {
            return None;
        }
        let mut r = RECT::default();
        if DwmGetWindowAttribute(source, DWMWA_EXTENDED_FRAME_BOUNDS, &mut r as *mut _ as *mut _, std::mem::size_of::<RECT>() as u32).is_err() {
            GetWindowRect(source, &mut r).ok()?;
        }
        (r.right > r.left && r.bottom > r.top).then_some((r.left, r.top, r.right - r.left, r.bottom - r.top))
    }
}

fn choose(source: HWND, live: bool, top: bool) -> Result<(), String> {
    let area = bounds(source).ok_or("Cliquez d’abord dans la fenêtre à recadrer, puis refaites le raccourci.")?;
    let name = text_of(|b| unsafe { GetWindowTextW(source, b) });
    let mut screens = Screen::grab(true)?;
    screens.retain(|s| meet(area, (s.mon.x, s.mon.y, s.mon.w, s.mon.h)).is_some());
    if screens.is_empty() {
        return Err("Cette fenêtre est en dehors de l’écran.".into());
    }
    let Some(c) = session::play(Cut { screens, area, at: 0, drag: None, chosen: None, picture: None }) else { return Ok(()) };
    let Some(sel) = c.chosen else { return Ok(()) };
    let what = if live { What::Live { source: source.0 as isize, sel } } else { What::Fixed(c.picture.ok_or("La copie de l’écran a échoué.")?) };
    let title = format!("{} — {}", if live { "Vignette" } else { "Image fixe" }, if name.is_empty() { "fenêtre" } else { &name });
    std::thread::Builder::new().name("wt-crop".into()).spawn(move || {
        unsafe {
            use windows::Win32::UI::HiDpi::{SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};
            SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        }
        match open(what, sel, &title, top) {
            Ok(h) => {
                unsafe { let _ = ShowWindow(h, SW_SHOW); }
                let mut msg = MSG::default();
                while unsafe { GetMessageW(&mut msg, None, 0, 0) }.0 > 0 {
                    unsafe { DispatchMessageW(&msg); }
                }
            }
            Err(e) => session::toast(&format!("La vignette n’a pas pu être créée : {e}")),
        }
    }).map(|_| ()).map_err(|e| e.to_string())
}

/// Choosing the part, inside the window only.
struct Cut {
    screens: Vec<Screen>,
    area: Area,
    at: usize,
    drag: Option<Drag>,
    /// On the desktop, in pixels.
    chosen: Option<Area>,
    picture: Option<Shot>,
}

impl Cut {
    /// Selection on screen `i`, from its top left.
    fn part(&self, i: usize) -> Option<Area> {
        let m = &self.screens[i].mon;
        let win = meet((self.area.0 - m.x, self.area.1 - m.y, self.area.2, self.area.3), (0, 0, m.w, m.h))?;
        match self.drag {
            Some(d) if i == self.at => meet(d.area(m.w, m.h), win),
            Some(_) => None,
            None => Some(win),
        }
    }
}

impl Scene for Cut {
    fn screens(&self) -> &[Screen] {
        &self.screens
    }

    fn take_screens(&mut self) -> Vec<Screen> {
        std::mem::take(&mut self.screens)
    }

    fn draw(&mut self, i: usize) {
        let (s, sel) = (&self.screens[i], self.part(i));
        s.draw(|c| session::veil(c, s.mon.w, s.mon.h, sel, color(0.23, 0.51, 0.96, 1.0)));
    }

    fn on(&mut self, i: usize, msg: u32, wp: WPARAM, lp: LPARAM) -> Option<LRESULT> {
        match msg {
            WM_LBUTTONDOWN => {
                unsafe { SetCapture(self.screens[i].win.hwnd); }
                self.at = i;
                self.drag = Some(Drag::new(session::mouse(lp)));
                (0..self.screens.len()).for_each(|n| self.draw(n));
            }
            WM_MOUSEMOVE => {
                if let Some(d) = self.drag.as_mut().filter(|_| i == self.at) {
                    d.drag(session::mouse(lp), wp.0 & 4 != 0);
                    self.draw(i);
                }
            }
            WM_LBUTTONUP => {
                let part = self.part(self.at).filter(|p| self.drag.is_some() && p.2 >= 8 && p.3 >= 8);
                match part {
                    Some(p) => {
                        let s = &self.screens[self.at];
                        self.picture = session::crop(&s.shot, p.0, p.1, p.2, p.3);
                        self.chosen = Some((p.0 + s.mon.x, p.1 + s.mon.y, p.2, p.3));
                        session::quit();
                    }
                    // A simple click: start again.
                    None => {
                        self.drag = None;
                        (0..self.screens.len()).for_each(|n| self.draw(n));
                    }
                }
            }
            WM_SETCURSOR => return session::set_cursor(Some(IDC_CROSS)),
            _ => return None,
        }
        Some(LRESULT(0))
    }
}

enum What {
    Live { source: isize, sel: Area },
    Fixed(Shot),
}

enum Inside {
    Live { source: HWND, thumb: isize, from: RECT },
    Fixed(Shot),
}

thread_local!(static INSIDE: RefCell<HashMap<isize, Inside>> = RefCell::new(HashMap::new()));

fn open(what: What, sel: Area, title: &str, top: bool) -> windows::core::Result<HWND> {
    unsafe {
        let module = GetModuleHandleW(None)?;
        let class = WNDCLASSW { lpfnWndProc: Some(crop_proc), hInstance: module.into(), lpszClassName: CLASS, hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(), hbrBackground: HBRUSH(GetStockObject(BLACK_BRUSH).0), ..Default::default() };
        RegisterClassW(&class);
        let ex = if top { WS_EX_TOPMOST } else { WINDOW_EX_STYLE(0) };
        let h = CreateWindowExW(ex, CLASS, &HSTRING::from(title), WS_OVERLAPPEDWINDOW, sel.0, sel.1, sel.2, sel.3, None, None, Some(module.into()), None)?;
        let inside = match what {
            What::Fixed(s) => Inside::Fixed(s),
            What::Live { source, sel } => {
                let source = HWND(source as *mut _);
                let live = DwmRegisterThumbnail(h, source).and_then(|thumb| {
                    let mut win = RECT::default();
                    GetWindowRect(source, &mut win)?;
                    let real = DwmQueryThumbnailSourceSize(thumb).unwrap_or_default();
                    Ok(Inside::Live { source, thumb, from: inside(sel, win, (real.cx, real.cy)) })
                });
                match live {
                    Ok(l) => l,
                    Err(e) => {
                        let _ = DestroyWindow(h);
                        return Err(e);
                    }
                }
            }
        };
        SetTimer(Some(h), 1, 500, None);
        INSIDE.with(|c| c.borrow_mut().insert(h.0 as isize, inside));
        OPEN.lock().unwrap_or_else(|e| e.into_inner()).push(h.0 as isize);
        let dark = windows::core::BOOL::from(!super::lightswitch::apps_light());
        let _ = DwmSetWindowAttribute(h, DWMWA_USE_IMMERSIVE_DARK_MODE, &dark as *const _ as *const _, 4);
        // The picture keeps its size: the frame is added around it.
        let mut r = RECT { left: 0, top: 0, right: sel.2, bottom: sel.3 };
        let _ = AdjustWindowRectExForDpi(&mut r, WS_OVERLAPPEDWINDOW, false, ex, GetDpiForWindow(h));
        let work = screen::monitor_at(sel.0, sel.1).map(|m| m.work).unwrap_or((0, 0, 1280, 720));
        let (x, y, w, hi) = place(sel, (r.right - r.left, r.bottom - r.top), work);
        SetWindowPos(h, None, x, y, w, hi, SWP_NOZORDER | SWP_NOACTIVATE)?;
        refresh(h);
        Ok(h)
    }
}

fn client(h: HWND) -> (i32, i32) {
    let mut r = RECT::default();
    unsafe { let _ = GetClientRect(h, &mut r); }
    (r.right, r.bottom)
}

/// After a change of size.
fn refresh(h: HWND) {
    INSIDE.with(|c| match c.borrow().get(&(h.0 as isize)) {
        Some(Inside::Live { thumb, from, .. }) => unsafe {
            let p = DWM_THUMBNAIL_PROPERTIES {
                dwFlags: DWM_TNP_VISIBLE | DWM_TNP_RECTDESTINATION | DWM_TNP_RECTSOURCE | DWM_TNP_SOURCECLIENTAREAONLY | DWM_TNP_OPACITY,
                rcDestination: fit((from.right - from.left, from.bottom - from.top), client(h)),
                rcSource: *from,
                opacity: 255,
                fVisible: true.into(),
                fSourceClientAreaOnly: false.into(),
            };
            let _ = DwmUpdateThumbnailProperties(*thumb, &p);
        },
        Some(Inside::Fixed(_)) => unsafe { let _ = InvalidateRect(Some(h), None, true); },
        None => {}
    })
}

fn paint(h: HWND) {
    unsafe {
        let mut ps = PAINTSTRUCT::default();
        let dc = BeginPaint(h, &mut ps);
        INSIDE.with(|c| {
            if let Some(Inside::Fixed(s)) = c.borrow().get(&(h.0 as isize)) {
                let r = fit((s.w, s.h), client(h));
                let mut info = BITMAPINFO::default();
                info.bmiHeader = BITMAPINFOHEADER { biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32, biWidth: s.w, biHeight: -s.h, biPlanes: 1, biBitCount: 32, biCompression: BI_RGB.0, ..Default::default() };
                SetStretchBltMode(dc, HALFTONE);
                let _ = SetBrushOrgEx(dc, 0, 0, None);
                StretchDIBits(dc, r.left, r.top, r.right - r.left, r.bottom - r.top, 0, 0, s.w, s.h, Some(s.bgra.as_ptr() as *const _), &info, DIB_RGB_COLORS, SRCCOPY);
            }
        });
        let _ = EndPaint(h, &ps);
    }
}

unsafe extern "system" fn crop_proc(h: HWND, m: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    let key = h.0 as isize;
    match m {
        WM_SIZE => refresh(h),
        WM_PAINT => paint(h),
        WM_DPICHANGED => {
            let r = &*(lp.0 as *const RECT);
            let _ = SetWindowPos(h, None, r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_NOZORDER | SWP_NOACTIVATE);
        }
        WM_TIMER => {
            // The source was closed: nothing left to show.
            let gone = INSIDE.with(|c| matches!(c.borrow().get(&key), Some(Inside::Live { source, .. }) if !IsWindow(Some(*source)).as_bool()));
            if gone {
                let _ = DestroyWindow(h);
            }
        }
        WM_KEYDOWN if wp.0 == VK_ESCAPE.0 as usize => { let _ = DestroyWindow(h); }
        WM_RBUTTONUP => { let _ = DestroyWindow(h); }
        WM_DESTROY => {
            OPEN.lock().unwrap_or_else(|e| e.into_inner()).retain(|o| *o != key);
            if let Some(Inside::Live { thumb, .. }) = INSIDE.with(|c| c.borrow_mut().remove(&key)) {
                let _ = DwmUnregisterThumbnail(thumb);
            }
            PostQuitMessage(0);
        }
        _ => return DefWindowProcW(h, m, wp, lp),
    }
    LRESULT(0)
}

#[cfg(test)]
mod tests {
    use super::super::super::session::tests::*;
    use super::*;

    #[test]
    fn picture_keeps_its_shape_in_the_middle() {
        assert_eq!(fit((100, 50), (400, 400)), RECT { left: 0, top: 100, right: 400, bottom: 300 });
        assert_eq!(fit((100, 50), (100, 50)), RECT { left: 0, top: 0, right: 100, bottom: 50 });
        assert_eq!(fit((0, 0), (0, 0)), RECT::default());
    }

    #[test]
    fn selection_is_found_again_in_the_window() {
        let win = RECT { left: -1000, top: 50, right: -200, bottom: 650 };
        assert_eq!(inside((-900, 100, 200, 60), win, (786, 593)), RECT { left: 100, top: 50, right: 300, bottom: 110 });
        // Drawn at half size by an old program.
        assert_eq!(inside((-900, 100, 200, 60), win, (400, 300)), RECT { left: 50, top: 25, right: 150, bottom: 55 });
    }

    #[test]
    fn new_window_is_whole_on_the_screen() {
        assert_eq!(place((100, 100, 50, 50), (300, 200), (0, 0, 1920, 1040)), (132, 132, 300, 200));
        assert_eq!(place((1800, 1000, 50, 50), (300, 200), (0, 0, 1920, 1040)), (1620, 840, 300, 200));
        assert_eq!(place((-1900, 0, 50, 50), (5000, 200), (-1920, 0, 0, 1040)), (-1920, 32, 1920, 200));
    }

    #[test]
    fn selection_stays_inside_the_source() {
        hidden_desktop(|| {
            // The screen starts at x = -100.
            let s = Screen::new(monitor(400, 300), blank(400, 300)).unwrap();
            let mut c = Cut { screens: vec![s], area: (0, 50, 100, 100), at: 0, drag: None, chosen: None, picture: None };
            assert_eq!(c.part(0), Some((100, 50, 100, 100)));
            let at = |x: isize, y: isize| LPARAM(y << 16 | x);
            c.on(0, WM_LBUTTONDOWN, WPARAM(0), at(10, 10));
            c.on(0, WM_LBUTTONUP, WPARAM(0), at(10, 10));
            assert!(c.chosen.is_none() && c.drag.is_none());
            c.on(0, WM_LBUTTONDOWN, WPARAM(0), at(150, 100));
            c.on(0, WM_MOUSEMOVE, WPARAM(0), at(390, 290));
            c.on(0, WM_LBUTTONUP, WPARAM(0), at(390, 290));
            assert_eq!(c.chosen, Some((50, 100, 50, 50)));
            assert_eq!(c.picture.as_ref().map(|p| (p.w, p.h)), Some((50, 50)));
        });
    }

    /// The fixed picture is really painted, and each way out removes the window.
    #[test]
    fn crop_window_paints_and_closes() {
        for (m, w) in [(WM_KEYDOWN, VK_ESCAPE.0 as usize), (WM_RBUTTONUP, 0), (WM_CLOSE, 0)] {
            hidden_desktop(move || unsafe {
                let mut s = blank(300, 200);
                s.bgra.chunks_mut(4).for_each(|p| p.copy_from_slice(&[0, 0, 255, 255]));
                let h = open(What::Fixed(s), (0, 0, 300, 200), "essai", false).unwrap();
                assert!(OPEN.lock().unwrap().contains(&(h.0 as isize)));
                assert_eq!(client(h), (300, 200));
                SendMessageW(h, m, Some(WPARAM(w)), Some(LPARAM(0)));
                assert!(!IsWindow(Some(h)).as_bool() && !OPEN.lock().unwrap().contains(&(h.0 as isize)));
            });
        }
    }
}
