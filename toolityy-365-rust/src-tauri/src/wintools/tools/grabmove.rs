//! With a key held, the mouse moves or resizes a window from any point of it.
//! After PowerToys GrabAndMove (MIT). The key itself is never swallowed, so it cannot stay stuck.

use super::super::engine::{self, MouseEvent, Tool};
use super::super::overlay::{color, rect, Overlay};
use super::super::win::{self, Button};
use super::super::screen;
use super::alwaysontop::Border;
use serde_json::Value;
use windows::Win32::Foundation::*;
use windows::Win32::UI::WindowsAndMessaging::*;

const MIN: (i32, i32) = (150, 50);

/// Which sides follow the mouse: -1 left or top, 1 right or bottom, 0 none.
type Grip = (i32, i32);

/// The closest of the 4 corners and 4 sides.
fn grip(p: POINT, r: RECT) -> Grip {
    let (cx, cy) = ((r.left + r.right) / 2, (r.top + r.bottom) / 2);
    let mut best = (i64::MAX, (1, 1));
    for (gx, x) in [(-1, r.left), (0, cx), (1, r.right)] {
        for (gy, y) in [(-1, r.top), (0, cy), (1, r.bottom)] {
            let d = (p.x - x) as i64 * (p.x - x) as i64 + (p.y - y) as i64 * (p.y - y) as i64;
            if (gx, gy) != (0, 0) && d < best.0 { best = (d, (gx, gy)); }
        }
    }
    best.1
}

fn resized(r: RECT, g: Grip, dx: i32, dy: i32) -> RECT {
    let mut n = r;
    match g.0 { -1 => n.left = (r.left + dx).min(r.right - MIN.0), 1 => n.right = (r.right + dx).max(r.left + MIN.0), _ => {} }
    match g.1 { -1 => n.top = (r.top + dy).min(r.bottom - MIN.1), 1 => n.bottom = (r.bottom + dy).max(r.top + MIN.1), _ => {} }
    n
}

/// A full size window goes back to its normal size under the pointer, held at the same relative point.
fn from_maximized(p: POINT, big: RECT, size: (i32, i32)) -> RECT {
    let part = |v: i32, a: i32, b: i32| (v - a) as f64 / (b - a).max(1) as f64;
    let l = p.x - (part(p.x, big.left, big.right) * size.0 as f64) as i32;
    let t = p.y - (part(p.y, big.top, big.bottom) * size.1 as f64) as i32;
    RECT { left: l, top: t, right: l + size.0, bottom: t + size.1 }
}

#[derive(Clone, Copy)]
struct Drag {
    b: Button,
    h: HWND,
    /// Where the button went down.
    from: POINT,
    now: POINT,
    /// None until the mouse has really moved.
    start: Option<(RECT, Grip)>,
    placed: RECT,
}

struct GrabMove {
    keys: &'static [u16],
    others: &'static [u16],
    resize: bool,
    game: bool,
    show: bool,
    exclude: Vec<String>,
    exclude_front: Vec<String>,
    drag: Option<Drag>,
    border: Option<Border>,
    label: Option<Overlay>,
}

const ALT: &[u16] = &[0xA4];
const WIN: &[u16] = &[0x5B, 0x5C];
/// AltGr is Ctrl + right Alt: neither may start a move.
const NOT_WITH_ALT: &[u16] = &[0x10, 0x11, 0xA5, 0x5B, 0x5C];
const NOT_WITH_WIN: &[u16] = &[0x10, 0x11, 0x12];

/// Keys such as Alt open a menu when they are let go alone: an unused key in between prevents it.
fn mask_key() {
    engine::send_keys(&[(0xFF, true), (0xFF, false)]);
}

impl GrabMove {
    fn target(&self, p: POINT) -> Option<HWND> {
        let h = unsafe { GetAncestor(WindowFromPoint(p), GA_ROOT) };
        if h.is_invalid() || !win::is_app_window(h) || win::window_pid(h) == 0 { return None; }
        if (self.game && win::game_mode()) || win::excluded(h, &self.exclude) { return None; }
        if !self.exclude_front.is_empty() && win::excluded(unsafe { GetForegroundWindow() }, &self.exclude_front) { return None; }
        if win::protected(h) {
            win::toast(win::PROTECTED);
            return None;
        }
        Some(h)
    }

    fn begin(&mut self, d: &mut Drag) -> bool {
        let Some(mut r) = win::window_rect(d.h) else { return false };
        mask_key();
        unsafe {
            if win::is_maximized(d.h) {
                let mut w = WINDOWPLACEMENT { length: std::mem::size_of::<WINDOWPLACEMENT>() as u32, ..Default::default() };
                if GetWindowPlacement(d.h, &mut w).is_err() { return false; }
                let n = w.rcNormalPosition;
                let _ = ShowWindowAsync(d.h, SW_SHOWNOACTIVATE);
                r = if d.b == Button::Left { from_maximized(d.from, r, (n.right - n.left, n.bottom - n.top)) } else { r };
            }
            let _ = SetForegroundWindow(d.h);
        }
        d.start = Some((r, grip(d.from, r)));
        d.placed = RECT::default();
        true
    }

    /// One step: the window goes where the mouse asks.
    fn step(&mut self) {
        let Some(mut d) = self.drag else { return };
        if !unsafe { IsWindow(Some(d.h)) }.as_bool() { return self.end(); }
        let (dx, dy) = (d.now.x - d.from.x, d.now.y - d.from.y);
        if d.start.is_none() {
            let (sx, sy) = unsafe { (GetSystemMetrics(SM_CXDRAG), GetSystemMetrics(SM_CYDRAG)) };
            if dx.abs() < sx && dy.abs() < sy { return; }
            if !self.begin(&mut d) { return; }
        }
        let Some((r, g)) = d.start else { return };
        let mut flags = SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS | SWP_NOOWNERZORDER;
        let n = if d.b == Button::Left {
            flags |= SWP_NOSIZE;
            RECT { left: r.left + dx, top: r.top + dy, right: r.right + dx, bottom: r.bottom + dy }
        } else {
            resized(r, g, dx, dy)
        };
        if n != d.placed {
            unsafe { let _ = SetWindowPos(d.h, None, n.left, n.top, n.right - n.left, n.bottom - n.top, flags); }
            d.placed = n;
        }
        self.drag = Some(d);
        self.draw(d.h);
    }

    fn draw(&mut self, h: HWND) {
        let Some(r) = win::frame_rect(h) else { return };
        let k = screen::monitor_at((r.left + r.right) / 2, (r.top + r.bottom) / 2).map(|m| m.scale as f32).unwrap_or(1.0);
        if self.border.is_none() { self.border = Border::new().ok(); }
        if let Some(b) = &mut self.border { b.around(r, (4.0 * k) as i32, 0, color(1.0, 0.725, 0.0, 1.0), None); }
        if !self.show { return; }
        let (w, t) = ((190.0 * k) as i32, (54.0 * k) as i32);
        let (x, y) = ((r.left + r.right - w) / 2, (r.top + r.bottom - t) / 2);
        if self.label.is_none() { self.label = Overlay::new(x, y, w, t, false).ok(); }
        if let Some(l) = &mut self.label {
            let _ = l.place(x, y, w, t);
            let text = format!("X {}   Y {}\n{} × {}", r.left, r.top, r.right - r.left, r.bottom - r.top);
            let _ = l.draw(|c| {
                c.fill(rect(0.0, 0.0, w as f32, t as f32), 8.0 * k, color(0.1, 0.1, 0.12, 0.9))?;
                c.label(&text, rect(0.0, 0.0, w as f32, t as f32), 15.0 * k, true, true, color(1.0, 1.0, 1.0, 1.0))
            });
            l.show(true);
        }
    }

    fn end(&mut self) {
        (self.drag, self.border, self.label) = (None, None, None);
    }
}

impl Tool for GrabMove {
    fn wants_mouse(&self) -> bool { true }

    fn on_mouse(&mut self, e: &MouseEvent) -> bool {
        if let Some(d) = &mut self.drag { d.now = e.pt; }
        let Some((b, down)) = win::button_of(e.msg) else { return false };
        if down {
            // The end of the last move never reached us (secure screen).
            if self.drag.map(|d| d.b == b).unwrap_or(false) { self.end(); }
            let wanted = b == Button::Left || (b == Button::Right && self.resize);
            if self.drag.is_some() || !wanted || !self.keys.iter().any(|k| win::down(*k)) || self.others.iter().any(|k| win::down(*k)) { return false; }
            let Some(h) = self.target(e.pt) else { return false };
            if b == Button::Right && !win::style(h).0.contains(WS_THICKFRAME) { return false; }
            self.drag = Some(Drag { b, h, from: e.pt, now: e.pt, start: None, placed: RECT::default() });
            return true;
        }
        let Some(d) = self.drag.filter(|d| d.b == b) else { return false };
        // Finished from the engine loop: moving a window is too long for a hook.
        engine::post(Box::new(move |e| {
            if let Some(t) = e.active.get_mut("grabmove") { t.on_hotkey("_end"); }
            e.sync();
            if d.start.is_none() {
                // It was a simple click: give it back.
                win::send_button(b, true);
                win::send_button(b, false);
            }
        }));
        true
    }

    fn on_hotkey(&mut self, _a: &str) {
        if self.drag.map(|d| d.start.is_some()).unwrap_or(false) { self.step(); }
        self.end();
    }

    fn timer_ms(&self) -> u32 { if self.drag.is_some() { 10 } else { 0 } }
    fn on_timer(&mut self) { self.step() }
}

pub fn create(o: &Value) -> Option<Box<dyn Tool>> {
    let alt = win::text(o, "key", "alt") != "win";
    Some(Box::new(GrabMove {
        keys: if alt { ALT } else { WIN },
        others: if alt { NOT_WITH_ALT } else { NOT_WITH_WIN },
        resize: win::flag(o, "resize", true),
        game: win::flag(o, "notInGames", true),
        show: win::flag(o, "showSize", false),
        exclude: win::names(o, "exclude"),
        exclude_front: win::names(o, "excludeFront"),
        drag: None,
        border: None,
        label: None,
    }))
}

pub fn call(_app: &tauri::AppHandle, _method: &str, _args: Value) -> Result<Value, String> {
    Err("Demande inconnue.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    const R: RECT = RECT { left: -400, top: 100, right: 0, bottom: 400 };
    fn t(r: RECT) -> (i32, i32, i32, i32) { (r.left, r.top, r.right, r.bottom) }

    #[test]
    fn the_nearest_side_or_corner_is_held() {
        let g = |x, y| grip(POINT { x, y }, R);
        assert_eq!([g(-390, 110), g(-200, 110), g(-5, 390), g(-5, 250), g(-390, 250), g(-200, 395)], [(-1, -1), (0, -1), (1, 1), (1, 0), (-1, 0), (0, 1)]);
    }

    #[test]
    fn resizing_keeps_a_minimum() {
        assert_eq!(t(resized(R, (1, 1), 10, -20)), (-400, 100, 10, 380));
        assert_eq!(t(resized(R, (-1, 0), 9999, 50)), (-150, 100, 0, 400));
        assert_eq!(t(resized(R, (0, 1), 0, -9999)), (-400, 100, 0, 150));
    }

    #[test]
    fn a_full_size_window_stays_under_the_pointer() {
        let big = RECT { left: 0, top: 0, right: 2000, bottom: 1000 };
        assert_eq!(t(from_maximized(POINT { x: 1000, y: 100 }, big, (800, 600))), (600, 40, 1400, 640));
    }
}
