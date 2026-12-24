//! One full-screen moment (pick a colour, measure, draw…) on its own thread, so that the
//! engine and its hooks stay free. Nothing here may stay stuck on the screen: Escape, right click,
//! a lost focus, a screen change or a switched-off tool always end it.

use super::overlay::{color, rect, Canvas, Overlay};
use super::screen::{self, Monitor, Shot};
use std::cell::{OnceCell, RefCell};
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Direct2D::Common::*;
use windows::Win32::Graphics::Direct2D::*;
use windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM;
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_ESCAPE};
use windows::Win32::UI::WindowsAndMessaging::*;

pub struct Session {
    stop: Arc<AtomicBool>,
    done: Arc<AtomicBool>,
    thread: Arc<AtomicU32>,
}

thread_local!(static STOP: RefCell<Option<Arc<AtomicBool>>> = const { RefCell::new(None) });

impl Session {
    /// An error of `run` is shown to the user.
    pub fn start(run: impl FnOnce() -> Result<(), String> + Send + 'static) -> Session {
        let s = Session { stop: Arc::default(), done: Arc::default(), thread: Arc::default() };
        let (stop, done, thread) = (s.stop.clone(), s.done.clone(), s.thread.clone());
        let started = std::thread::Builder::new().name("wt-screen".into()).spawn(move || {
            unsafe {
                use windows::Win32::UI::HiDpi::{SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};
                SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
                thread.store(GetCurrentThreadId(), Ordering::SeqCst);
            }
            STOP.with(|c| *c.borrow_mut() = Some(stop));
            let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(run));
            done.store(true, Ordering::SeqCst);
            if let Ok(Err(e)) = r {
                toast(&e);
            }
        });
        if started.is_err() {
            s.done.store(true, Ordering::SeqCst);
        }
        s
    }

    pub fn running(&self) -> bool {
        !self.done.load(Ordering::SeqCst)
    }

    pub fn stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
        let t = self.thread.load(Ordering::SeqCst);
        if t != 0 && self.running() {
            unsafe { let _ = PostThreadMessageW(t, WM_NULL, WPARAM(0), LPARAM(0)); }
        }
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.stop();
    }
}

/// The running moment of one tool.
pub type Slot = Mutex<Option<Session>>;

/// Starts it, or ends the one that is already on screen (same shortcut twice).
pub fn toggle(slot: &Slot, run: impl FnOnce() -> Result<(), String> + Send + 'static) {
    let mut s = slot.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(old) = s.take().filter(|o| o.running()) {
        old.stop();
        return;
    }
    *s = Some(Session::start(run));
}

pub fn stop(slot: &Slot) {
    slot.lock().unwrap_or_else(|e| e.into_inner()).take();
}

fn stopping() -> bool {
    STOP.with(|c| c.borrow().as_ref().map(|s| s.load(Ordering::SeqCst)).unwrap_or(false))
}

/// Ends the message loop of this thread.
pub fn quit() {
    unsafe { PostQuitMessage(0) }
}

/// Message loop of a session. `escape`: also watch Escape while another program has the keyboard.
pub fn pump(escape: bool) {
    unsafe {
        let timer = SetTimer(None, 0, 60, None);
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
            if stopping() {
                break;
            }
            if msg.hwnd.is_invalid() && msg.message == WM_TIMER && msg.wParam.0 == timer {
                let elsewhere = GetWindowThreadProcessId(GetForegroundWindow(), None) != GetCurrentThreadId();
                if escape && elsewhere && GetAsyncKeyState(VK_ESCAPE.0 as i32) < 0 {
                    break;
                }
                continue;
            }
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        let _ = KillTimer(None, timer);
    }
}

pub fn cursor() -> (i32, i32) {
    let mut p = POINT::default();
    unsafe { let _ = GetCursorPos(&mut p); }
    (p.x, p.y)
}

/// Mouse position of a message, from the top left of its window.
pub fn mouse(lp: LPARAM) -> (i32, i32) {
    ((lp.0 & 0xFFFF) as i16 as i32, ((lp.0 >> 16) & 0xFFFF) as i16 as i32)
}

/// Wheel notches: positive away from the user.
pub fn wheel(wp: WPARAM) -> i32 {
    let d = ((wp.0 >> 16) & 0xFFFF) as i16 as i32;
    if d.abs() < 120 { d.signum() } else { d / 120 }
}

pub fn set_cursor(id: Option<windows::core::PCWSTR>) -> Option<LRESULT> {
    unsafe { SetCursor(id.and_then(|i| LoadCursorW(None, i).ok())); }
    Some(LRESULT(1))
}

/// One screen covered by its own picture.
pub struct Screen {
    pub mon: Monitor,
    pub shot: Shot,
    pub win: Overlay,
    bitmap: OnceCell<ID2D1Bitmap>,
}

pub fn bitmap(c: &Canvas, s: &Shot) -> windows::core::Result<ID2D1Bitmap> {
    let p = D2D1_BITMAP_PROPERTIES { pixelFormat: D2D1_PIXEL_FORMAT { format: DXGI_FORMAT_B8G8R8A8_UNORM, alphaMode: D2D1_ALPHA_MODE_PREMULTIPLIED }, dpiX: 96.0, dpiY: 96.0 };
    unsafe { c.target.CreateBitmap(D2D_SIZE_U { width: s.w as u32, height: s.h as u32 }, Some(s.bgra.as_ptr() as *const _), s.w as u32 * 4, &p) }
}

impl Screen {
    pub fn new(mon: Monitor, shot: Shot) -> Result<Screen, String> {
        let win = Overlay::new(mon.x, mon.y, mon.w, mon.h, true).map_err(|e| e.message())?;
        Ok(Screen { mon, shot, win, bitmap: OnceCell::new() })
    }

    /// Every screen, or only the one under the pointer. All pictures are taken before any window appears.
    pub fn grab(all: bool) -> Result<Vec<Screen>, String> {
        let (x, y) = cursor();
        let mons = if all { screen::monitors() } else { screen::monitor_at(x, y).into_iter().collect() };
        if mons.is_empty() {
            return Err("Aucun écran trouvé.".into());
        }
        let shots = mons.into_iter().map(|m| screen::capture(m.x, m.y, m.w, m.h).map(|s| (m, s))).collect::<Result<Vec<_>, _>>()?;
        shots.into_iter().map(|(m, s)| Screen::new(m, s)).collect()
    }

    pub fn picture(&self, c: &Canvas) -> windows::core::Result<&ID2D1Bitmap> {
        if self.bitmap.get().is_none() {
            let _ = self.bitmap.set(bitmap(c, &self.shot)?);
        }
        Ok(self.bitmap.get().expect("just set"))
    }

    /// Replaces the picture (live measuring).
    pub fn renew(&mut self, shot: Shot) {
        self.shot = shot;
        self.bitmap = OnceCell::new();
    }

    /// The frozen screen, then `f` above it.
    pub fn draw(&self, f: impl FnOnce(&Canvas) -> windows::core::Result<()>) {
        let r = self.win.draw(|c| {
            let all = rect(0.0, 0.0, self.mon.w as f32, self.mon.h as f32);
            unsafe { c.target.DrawBitmap(self.picture(c)?, Some(&all), 1.0, D2D1_BITMAP_INTERPOLATION_MODE_NEAREST_NEIGHBOR, None) };
            f(c)
        });
        if r.is_err() {
            quit(); // the graphics driver restarted: better no overlay than a frozen one
        }
    }

    pub fn contains(&self, x: i32, y: i32) -> bool {
        let m = &self.mon;
        x >= m.x && x < m.x + m.w && y >= m.y && y < m.y + m.h
    }
}

/// What happens on the covered screens.
pub trait Scene: 'static {
    fn screens(&self) -> &[Screen];
    /// Gives the windows back when the moment ends.
    fn take_screens(&mut self) -> Vec<Screen>;
    fn draw(&mut self, i: usize);
    /// A message of screen `i`. None: usual behaviour (Escape and right click end the moment).
    fn on(&mut self, i: usize, msg: u32, wp: WPARAM, lp: LPARAM) -> Option<LRESULT>;
    /// Milliseconds between two WM_TIMER on the first screen.
    fn tick(&self) -> u32 { 0 }
    /// Stays when another window comes in front.
    fn stays(&self) -> bool { false }
}

/// Shows the scene until it ends, then gives it back.
pub fn play<S: Scene>(scene: S) -> Option<S> {
    let (cx, cy) = cursor();
    let (tick, stays) = (scene.tick(), scene.stays());
    let wins: Vec<HWND> = scene.screens().iter().map(|s| s.win.hwnd).collect();
    let first = scene.screens().iter().position(|s| s.contains(cx, cy)).unwrap_or(0);
    let st = Rc::new(RefCell::new(scene));
    for i in 0..wins.len() {
        let me = st.clone();
        st.borrow().screens()[i].win.on_message(move |_, msg, wp, lp| {
            let mut s = me.try_borrow_mut().ok()?;
            if let Some(r) = s.on(i, msg, wp, lp) {
                return Some(r);
            }
            match msg {
                WM_KEYDOWN if wp.0 == VK_ESCAPE.0 as usize => quit(),
                WM_RBUTTONUP | WM_DISPLAYCHANGE | WM_CLOSE => quit(),
                WM_ACTIVATEAPP if wp.0 == 0 && !stays => quit(),
                _ => return None,
            }
            Some(LRESULT(0))
        });
    }
    for i in 0..wins.len() {
        st.borrow_mut().draw(i);
    }
    let shown: Vec<(HWND, bool)> = wins.iter().enumerate().map(|(i, w)| (*w, i == first)).collect();
    for (w, main) in shown {
        unsafe {
            let _ = ShowWindow(w, SW_SHOWNOACTIVATE);
            if main {
                let _ = SetForegroundWindow(w);
            }
        }
    }
    unsafe {
        if tick > 0 {
            SetTimer(wins.first().copied(), 1, tick, None);
        }
    }
    pump(!stays);
    let gone = st.borrow_mut().take_screens();
    drop(gone); // also forgets the handlers, which hold the scene
    Rc::try_unwrap(st).ok().map(|c| c.into_inner())
}

/// A rectangle being drawn with the mouse. Shift moves it as a whole.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Drag {
    pub from: (i32, i32),
    pub to: (i32, i32),
}

impl Drag {
    pub fn new(p: (i32, i32)) -> Drag {
        Drag { from: p, to: p }
    }

    pub fn drag(&mut self, p: (i32, i32), whole: bool) {
        if whole {
            self.from.0 += p.0 - self.to.0;
            self.from.1 += p.1 - self.to.1;
        }
        self.to = p;
    }

    /// x, y, width, height, inside a picture of this size.
    pub fn area(&self, w: i32, h: i32) -> (i32, i32, i32, i32) {
        let l = self.from.0.min(self.to.0).clamp(0, w);
        let t = self.from.1.min(self.to.1).clamp(0, h);
        let r = self.from.0.max(self.to.0).clamp(0, w);
        let b = self.from.1.max(self.to.1).clamp(0, h);
        (l, t, r - l, b - t)
    }
}

pub fn crop(s: &Shot, x: i32, y: i32, w: i32, h: i32) -> Option<Shot> {
    if x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > s.w || y + h > s.h {
        return None;
    }
    let mut bgra = Vec::with_capacity((w * h * 4) as usize);
    for line in y..y + h {
        let i = ((line * s.w + x) * 4) as usize;
        bgra.extend_from_slice(&s.bgra[i..i + (w * 4) as usize]);
    }
    Some(Shot { w, h, bgra })
}

/// Darkens everything but the selection, and frames it.
pub fn veil(c: &Canvas, w: i32, h: i32, sel: Option<(i32, i32, i32, i32)>, accent: D2D1_COLOR_F) -> windows::core::Result<()> {
    let dark = color(0.0, 0.0, 0.0, 0.4);
    let (w, h) = (w as f32, h as f32);
    let Some((x, y, sw, sh)) = sel.filter(|s| s.2 > 0 && s.3 > 0).map(|s| (s.0 as f32, s.1 as f32, s.2 as f32, s.3 as f32)) else {
        return c.fill(rect(0.0, 0.0, w, h), 0.0, dark);
    };
    for r in [rect(0.0, 0.0, w, y), rect(0.0, y + sh, w, h - y - sh), rect(0.0, y, x, sh), rect(x + sw, y, w - x - sw, sh)] {
        c.fill(r, 0.0, dark)?;
    }
    c.frame(rect(x - 1.0, y - 1.0, sw + 2.0, sh + 2.0), 0.0, 2.0, accent)
}

/// A row of buttons at the top of a screen: (label, active). Gives their places.
pub fn bar(c: &Canvas, m: &Monitor, items: &[(&str, bool)]) -> windows::core::Result<Vec<D2D_RECT_F>> {
    let k = m.scale as f32;
    let (size, pad, high) = (13.5 * k, 13.0 * k, 32.0 * k);
    let wide = items.iter().map(|i| Ok(c.measure(i.0, size, false)?.0 + pad * 2.0)).collect::<windows::core::Result<Vec<f32>>>()?;
    let total: f32 = wide.iter().sum::<f32>() + 4.0 * k * (items.len() as f32 + 1.0);
    let (mut x, y) = ((m.w as f32 - total) / 2.0, (m.work.1 - m.y) as f32 + 14.0 * k);
    c.fill(rect(x, y, total, high + 8.0 * k), 9.0 * k, color(0.09, 0.09, 0.11, 0.97))?;
    c.frame(rect(x, y, total, high + 8.0 * k), 9.0 * k, 1.0, color(1.0, 1.0, 1.0, 0.2))?;
    let mut out = Vec::new();
    for ((label, on), w) in items.iter().zip(wide) {
        x += 4.0 * k;
        let r = rect(x, y + 4.0 * k, w, high);
        if *on {
            c.fill(r, 6.0 * k, color(0.15, 0.39, 0.92, 1.0))?;
        }
        c.label(label, r, size, false, true, color(1.0, 1.0, 1.0, 1.0))?;
        out.push(r);
        x += w;
    }
    Ok(out)
}

pub fn hit(places: &[D2D_RECT_F], p: (i32, i32)) -> Option<usize> {
    let (x, y) = (p.0 as f32, p.1 as f32);
    places.iter().position(|r| x >= r.left && x < r.right && y >= r.top && y < r.bottom)
}

/// Top left of a label: near the pointer, always inside the screen.
pub fn beside(pos: (i32, i32), size: (f32, f32), screen: (i32, i32), gap: f32) -> (f32, f32) {
    let (x, y) = (pos.0 as f32, pos.1 as f32);
    let left = if x + gap + size.0 > screen.0 as f32 { x - gap - size.0 } else { x + gap };
    let top = if y + gap + size.1 > screen.1 as f32 { y - gap - size.1 } else { y + gap };
    (left.max(0.0), top.max(0.0))
}

/// "#RRGGBB" to a colour.
pub fn hex(text: &str) -> Option<(u8, u8, u8)> {
    let t = text.trim().trim_start_matches('#');
    if t.len() != 6 || !t.is_ascii() {
        return None;
    }
    let v = u32::from_str_radix(t, 16).ok()?;
    Some(((v >> 16) as u8, (v >> 8) as u8, v as u8))
}

pub fn tint((r, g, b): (u8, u8, u8), a: f32) -> D2D1_COLOR_F {
    color(r as f32 / 255.0, g as f32 / 255.0, b as f32 / 255.0, a)
}

/// The clipboard can be busy for a moment in another program.
pub fn clipboard<T>(mut f: impl FnMut(&mut arboard::Clipboard) -> Result<T, arboard::Error>) -> Result<T, String> {
    let mut last = String::new();
    for i in 0..6 {
        if i > 0 {
            std::thread::sleep(std::time::Duration::from_millis(60));
        }
        match arboard::Clipboard::new().and_then(|mut c| f(&mut c)) {
            Ok(v) => return Ok(v),
            Err(e) => last = e.to_string(),
        }
    }
    Err(format!("Le presse-papiers est occupé par un autre programme. ({last})"))
}

pub fn copy_text(text: &str) -> Result<(), String> {
    clipboard(|c| c.set_text(text.to_string()))
}

/// A short message at the bottom of the screen in use, gone by itself.
pub fn toast(text: &str) {
    let text = text.to_string();
    let _ = std::thread::Builder::new().name("wt-toast".into()).spawn(move || unsafe {
        use windows::Win32::UI::HiDpi::{SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};
        SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let (x, y) = cursor();
        let Some(m) = screen::monitor_at(x, y) else { return };
        let k = m.scale as f32;
        let wide = (520.0 * k).min(m.w as f32 - 40.0);
        let Ok(mut o) = Overlay::new(m.x, m.y, 8, 8, false) else { return };
        let mut size = (0.0f32, 0.0f32);
        let _ = o.draw(|c| { size = c.measure(&text, 15.0 * k, false)?; Ok(()) });
        let lines = (size.0 / (wide - 32.0 * k)).ceil().max(1.0);
        let (w, h) = ((size.0 + 34.0 * k).min(wide), (size.1 * lines * 1.05 + 20.0 * k));
        let (left, top) = (m.work.0 + (m.work.2 - m.work.0 - w as i32) / 2, m.work.3 - h as i32 - (28.0 * k) as i32);
        if o.place(left, top, w as i32, h as i32).is_err() {
            return;
        }
        let drawn = o.draw(|c| {
            c.fill(rect(0.0, 0.0, w, h), 9.0 * k, color(0.09, 0.09, 0.11, 0.96))?;
            c.label(&text, rect(12.0 * k, 6.0 * k, w - 24.0 * k, h - 12.0 * k), 15.0 * k, false, true, color(1.0, 1.0, 1.0, 1.0))
        });
        if drawn.is_err() {
            return;
        }
        o.show(true);
        let end = SetTimer(None, 0, 2200 + 25 * text.chars().count().min(160) as u32, None);
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
            if msg.hwnd.is_invalid() && msg.message == WM_TIMER && msg.wParam.0 == end {
                break;
            }
            DispatchMessageW(&msg);
        }
    });
}

/// Opens a tool window without making the caller wait for the main thread.
pub fn panel(id: &'static str, title: &'static str, size: (f64, f64), popup: bool) {
    if let Some(app) = super::engine::app() {
        std::thread::spawn(move || {
            if let Err(e) = super::open_panel(app, id, title, size, popup) {
                toast(&format!("La fenêtre ne s’est pas ouverte : {e}"));
            }
        });
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// Runs on a private desktop that is never shown.
    pub fn hidden_desktop<R: Send + 'static>(f: impl FnOnce() -> R + Send + 'static) -> R {
        std::thread::spawn(move || unsafe {
            use windows::Win32::System::StationsAndDesktops::*;
            let name: Vec<u16> = format!("ToolityyTest{}{}", std::process::id(), GetCurrentThreadId()).encode_utf16().chain([0]).collect();
            let d = CreateDesktopW(windows::core::PCWSTR(name.as_ptr()), None, None, DESKTOP_CONTROL_FLAGS(0), 0x1FF, None).unwrap();
            SetThreadDesktop(d).unwrap();
            f()
        }).join().unwrap()
    }

    pub fn blank(w: i32, h: i32) -> Shot {
        Shot { w, h, bgra: [255u8, 255, 255, 255].repeat((w * h) as usize) }
    }

    pub fn monitor(w: i32, h: i32) -> Monitor {
        Monitor { name: "T".into(), x: -100, y: 0, w, h, work: (-100, 0, w - 100, h), scale: 1.0, primary: true }
    }

    #[test]
    fn a_selection_works_in_every_direction_and_moves_as_a_whole() {
        let mut d = Drag::new((50, 40));
        d.drag((10, 90), false);
        assert_eq!(d.area(100, 80), (10, 40, 40, 40));
        d.drag((15, 85), true);
        assert_eq!((d.from, d.to), ((55, 35), (15, 85)));
    }

    #[test]
    fn crops_and_reads_colours() {
        let mut s = blank(4, 3);
        s.bgra[(4 + 2) * 4] = 7;
        let c = crop(&s, 2, 1, 2, 2).unwrap();
        assert_eq!((c.w, c.h, c.bgra.len(), c.bgra[0]), (2, 2, 16, 7));
        assert!(crop(&s, 3, 0, 2, 1).is_none() && crop(&s, 0, 0, 0, 1).is_none());
        assert_eq!(hex("#FF4500"), Some((255, 69, 0)));
        assert!(hex("#FFF").is_none() && hex("zzzzzz").is_none() && hex("éééa").is_none());
    }

    #[test]
    fn label_stays_on_the_screen() {
        assert_eq!(beside((10, 10), (100.0, 40.0), (800, 600), 18.0), (28.0, 28.0));
        assert_eq!(beside((790, 595), (100.0, 40.0), (800, 600), 18.0), (672.0, 537.0));
        assert_eq!(beside((40, 5), (100.0, 40.0), (100, 30), 18.0), (0.0, 0.0));
    }

    #[test]
    fn reads_the_wheel() {
        let w = |d: i16| wheel(WPARAM(((d as u16 as usize) << 16) | 8));
        assert_eq!((w(120), w(-240), w(30), w(-30), w(0)), (1, -2, 1, -1, 0));
    }

    struct Dummy(Vec<Screen>, u32);
    impl Scene for Dummy {
        fn screens(&self) -> &[Screen] { &self.0 }
        fn take_screens(&mut self) -> Vec<Screen> { std::mem::take(&mut self.0) }
        fn draw(&mut self, i: usize) { self.0[i].draw(|_| Ok(())); self.1 += 1; }
        fn on(&mut self, _: usize, _: u32, _: WPARAM, _: LPARAM) -> Option<LRESULT> { None }
    }

    /// Escape, right click and a switched-off tool each end the moment, and the windows are gone.
    #[test]
    fn every_way_out_works() {
        for (m, w) in [(WM_KEYDOWN, VK_ESCAPE.0 as usize), (WM_RBUTTONUP, 0), (WM_DISPLAYCHANGE, 0), (WM_ACTIVATEAPP, 0)] {
            let (drawn, alive) = hidden_desktop(move || {
                let s = Screen::new(monitor(60, 40), blank(60, 40)).unwrap();
                let h = s.win.hwnd;
                unsafe { PostMessageW(Some(h), m, WPARAM(w), LPARAM(0)).unwrap() };
                let back = play(Dummy(vec![s], 0)).expect("the scene comes back");
                (back.1, unsafe { IsWindow(Some(h)) }.as_bool())
            });
            assert_eq!((drawn, alive), (1, false), "message {m}");
        }
        let gone = hidden_desktop(|| {
            STOP.with(|c| *c.borrow_mut() = Some(Arc::new(AtomicBool::new(true))));
            play(Dummy(vec![Screen::new(monitor(30, 30), blank(30, 30)).unwrap()], 0)).is_some()
        });
        assert!(gone);
    }
}
