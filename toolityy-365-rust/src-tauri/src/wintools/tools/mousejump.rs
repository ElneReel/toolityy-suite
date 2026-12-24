//! A small picture of all the screens: a click in it sends the pointer there.
//! After PowerToys MouseJump (MIT).

use super::super::engine::Tool;
use super::super::overlay::{color, rect, Overlay};
use super::super::screen::{self, Monitor, Shot};
use super::super::win;
use serde_json::Value;
use std::cell::RefCell;
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::time::{Duration, Instant};
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Direct2D::Common::D2D1_COLOR_F;
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::UI::WindowsAndMessaging::*;

#[derive(Clone)]
struct Style { max: (f32, f32), border: f32, pad: f32, bezel: f32, margin: f32, back: D2D1_COLOR_F, line: D2D1_COLOR_F, frame: D2D1_COLOR_F }

/// left, top, right, bottom
type R = (f32, f32, f32, f32);

struct Layout { size: (i32, i32), screens: Vec<R> }

/// Everything keeps its place and its shape, inside the wanted size and the current screen.
fn layout(all: &[Monitor], s: &Style, room: (f32, f32)) -> Layout {
    let l = all.iter().map(|m| m.x).min().unwrap_or(0) as f32;
    let t = all.iter().map(|m| m.y).min().unwrap_or(0) as f32;
    let r = all.iter().map(|m| m.x + m.w).max().unwrap_or(1) as f32;
    let b = all.iter().map(|m| m.y + m.h).max().unwrap_or(1) as f32;
    let around = (s.border + s.pad) * 2.0;
    let k = ((s.max.0.min(room.0) - around) / (r - l)).min((s.max.1.min(room.1) - around) / (b - t)).max(0.01);
    let o = s.border + s.pad;
    Layout {
        size: (((r - l) * k + around).round() as i32, ((b - t) * k + around).round() as i32),
        screens: all.iter().map(|m| (o + (m.x as f32 - l) * k, o + (m.y as f32 - t) * k, o + ((m.x + m.w) as f32 - l) * k, o + ((m.y + m.h) as f32 - t) * k)).collect(),
    }
}

/// The picture of the screen, without its space and frame.
fn inner(r: R, s: &Style) -> R {
    let e = (s.margin + s.bezel).min((r.2 - r.0) / 4.0).min((r.3 - r.1) / 4.0);
    (r.0 + e, r.1 + e, r.2 - e, r.3 - e)
}

/// The real place behind a click.
fn target(all: &[Monitor], lay: &Layout, s: &Style, x: f32, y: f32) -> Option<(i32, i32)> {
    let i = lay.screens.iter().position(|r| x >= r.0 && x < r.2 && y >= r.1 && y < r.3)?;
    let (m, r) = (&all[i], inner(lay.screens[i], s));
    let along = |p: f32, a: f32, b: f32, n: i32| (((p - a) / (b - a) * n as f32) as i32).clamp(1, n - 2);
    Some((m.x + along(x, r.0, r.2, m.w), m.y + along(y, r.1, r.3, m.h)))
}

/// Centred on the pointer, but whole on its screen.
fn position(p: POINT, m: &Monitor, size: (i32, i32)) -> (i32, i32) {
    ((p.x - size.0 / 2).clamp(m.x, (m.x + m.w - size.0).max(m.x)), (p.y - size.1 / 2).clamp(m.y, (m.y + m.h - size.1).max(m.y)))
}

/// Screen reached with the keyboard: 1 to 9, P, arrows, Home, End.
fn by_key(all: &[Monitor], now: usize, vk: u16) -> Option<usize> {
    let n = all.len();
    let i = match vk {
        0x31..=0x39 => vk as usize - 0x31,
        0x61..=0x69 => vk as usize - 0x61,
        0x50 => all.iter().position(|m| m.primary)?,
        0x25 => (now + n - 1) % n,
        0x27 => (now + 1) % n,
        0x24 => 0,
        0x23 => n - 1,
        _ => return None,
    };
    (i < n).then_some(i)
}

/// A reduced copy of a screen, made by Windows: much lighter than a full one.
fn small_shot(m: &Monitor, w: i32, h: i32) -> Option<Shot> {
    unsafe {
        let dc = GetDC(None);
        let mem = CreateCompatibleDC(Some(dc));
        let mut info = BITMAPINFO::default();
        info.bmiHeader = BITMAPINFOHEADER { biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32, biWidth: w, biHeight: -h, biPlanes: 1, biBitCount: 32, biCompression: BI_RGB.0, ..Default::default() };
        let mut bits = std::ptr::null_mut();
        let shot = CreateDIBSection(Some(mem), &info, DIB_RGB_COLORS, &mut bits, None, 0).ok().and_then(|bmp| {
            let old = SelectObject(mem, bmp.into());
            SetStretchBltMode(mem, HALFTONE);
            let ok = StretchBlt(mem, 0, 0, w, h, Some(dc), m.x, m.y, m.w, m.h, SRCCOPY | CAPTUREBLT).as_bool();
            let _ = GdiFlush();
            let mut bgra = std::slice::from_raw_parts(bits as *const u8, (w * h * 4) as usize).to_vec();
            bgra.iter_mut().skip(3).step_by(4).for_each(|a| *a = 255);
            SelectObject(mem, old);
            let _ = DeleteObject(bmp.into());
            ok.then_some(Shot { w, h, bgra })
        });
        let _ = DeleteDC(mem);
        ReleaseDC(None, dc);
        shot
    }
}

fn paint(o: &Overlay, lay: &Layout, s: &Style, shots: &[Option<Shot>], now: usize) -> windows::core::Result<()> {
    let (w, h) = (lay.size.0 as f32, lay.size.1 as f32);
    o.draw(|c| {
        c.fill(rect(0.0, 0.0, w, h), 0.0, s.line)?;
        c.fill(rect(s.border, s.border, w - s.border * 2.0, h - s.border * 2.0), 0.0, s.back)?;
        for (i, r) in lay.screens.iter().enumerate() {
            let e = s.margin;
            c.fill(rect(r.0 + e, r.1 + e, r.2 - r.0 - e * 2.0, r.3 - r.1 - e * 2.0), 2.0, if i == now { s.line } else { s.frame })?;
            let n = inner(*r, s);
            let to = rect(n.0, n.1, n.2 - n.0, n.3 - n.1);
            match &shots[i] {
                Some(p) => c.image(p, to, true)?,
                None => c.fill(to, 0.0, color(0.1, 0.3, 0.6, 1.0))?,
            }
            if lay.screens.len() > 1 {
                c.fill(rect(n.0 + 6.0, n.1 + 6.0, 26.0, 26.0), 13.0, color(0.0, 0.0, 0.0, 0.65))?;
                c.label(&(i + 1).to_string(), rect(n.0 + 6.0, n.1 + 6.0, 26.0, 26.0), 14.0, true, true, color(1.0, 1.0, 1.0, 1.0))?;
            }
        }
        Ok(())
    })
}

static OPEN: AtomicBool = AtomicBool::new(false);
static CLOSE: AtomicBool = AtomicBool::new(false);

/// The whole little window, on its own thread.
fn run(style: Style) -> Option<()> {
    let p = win::cursor();
    let all = screen::monitors();
    let now = all.iter().position(|m| p.x >= m.x && p.x < m.x + m.w && p.y >= m.y && p.y < m.y + m.h).unwrap_or(0);
    let here = all.get(now)?.clone();
    let k = here.scale as f32;
    let s = Style { max: (style.max.0 * k, style.max.1 * k), border: style.border * k, pad: style.pad * k, bezel: style.bezel * k, margin: style.margin * k, ..style };
    let lay = layout(&all, &s, (here.w as f32, here.h as f32));
    let shots: Vec<_> = all.iter().zip(&lay.screens).map(|(m, r)| { let n = inner(*r, &s); small_shot(m, ((n.2 - n.0) as i32).max(1), ((n.3 - n.1) as i32).max(1)) }).collect();
    let (x, y) = position(p, &here, lay.size);
    let o = Overlay::new(x, y, lay.size.0, lay.size.1, true).ok()?;
    paint(&o, &lay, &s, &shots, now).ok()?;
    drop(shots);
    // Some(None) closes, Some(place) jumps.
    let answer: Rc<RefCell<Option<Option<(i32, i32)>>>> = Default::default();
    let (a, monitors) = (answer.clone(), all.clone());
    o.on_message(move |_, m, wp, lp| {
        let set = |v| { *a.borrow_mut() = Some(v); Some(LRESULT(0)) };
        match m {
            WM_LBUTTONUP => set(target(&monitors, &lay, &s, (lp.0 & 0xFFFF) as i16 as f32, (lp.0 >> 16 & 0xFFFF) as i16 as f32)),
            WM_RBUTTONUP => set(None),
            WM_ACTIVATE if wp.0 & 0xFFFF == 0 => set(None),
            WM_KEYDOWN if wp.0 == 0x1B => set(None),
            WM_KEYDOWN => by_key(&monitors, now, wp.0 as u16).and_then(|i| { let m = &monitors[i]; set(Some((m.x + m.w / 2, m.y + m.h / 2))) }),
            _ => None,
        }
    });
    o.focus();
    let start = Instant::now();
    while win::pump() && !CLOSE.load(SeqCst) && answer.borrow().is_none() && start.elapsed() < Duration::from_secs(300) {
        std::thread::sleep(Duration::from_millis(8));
    }
    drop(o);
    let to = answer.borrow().flatten();
    if let Some((x, y)) = to {
        // Twice: with mixed scales the first call can stop at the border of the screen.
        unsafe { let _ = SetCursorPos(x, y); let _ = SetCursorPos(x, y); }
    }
    Some(())
}

struct MouseJump(Style);

impl Tool for MouseJump {
    fn on_hotkey(&mut self, _a: &str) {
        if OPEN.swap(true, SeqCst) {
            CLOSE.store(true, SeqCst);
            return;
        }
        CLOSE.store(false, SeqCst);
        let s = self.0.clone();
        std::thread::spawn(move || {
            win::dpi_aware();
            let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| run(s)));
            OPEN.store(false, SeqCst);
        });
    }
}

impl Drop for MouseJump {
    fn drop(&mut self) { CLOSE.store(true, SeqCst) }
}

fn read(o: &Value) -> Style {
    Style {
        max: (win::num(o, "width", 1600.0, 160.0, 10_000.0) as f32, win::num(o, "height", 1200.0, 120.0, 10_000.0) as f32),
        border: win::num(o, "borderSize", 6.0, 0.0, 100.0) as f32,
        pad: win::num(o, "padding", 4.0, 0.0, 100.0) as f32,
        bezel: win::num(o, "bezel", 6.0, 0.0, 100.0) as f32,
        margin: win::num(o, "margin", 2.0, 0.0, 100.0) as f32,
        back: win::color_opt(o, "back", "#0D57D2"),
        line: win::color_opt(o, "border", "#0078D7"),
        frame: win::color_opt(o, "frame", "#222222"),
    }
}

pub fn create(o: &Value) -> Option<Box<dyn Tool>> {
    Some(Box::new(MouseJump(read(o))))
}

pub fn call(_app: &tauri::AppHandle, _method: &str, _args: Value) -> Result<Value, String> {
    Err("Demande inconnue.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn mon(x: i32, y: i32, w: i32, h: i32) -> Monitor {
        Monitor { name: String::new(), x, y, w, h, work: (x, y, x + w, y + h), scale: 1.0, primary: x == 0 }
    }

    #[test]
    fn the_picture_keeps_shape_and_fits() {
        let all = [mon(0, 0, 1920, 1080), mon(-1080, -400, 1080, 1920)];
        let s = read(&json!({}));
        let l = layout(&all, &s, (1920.0, 1080.0));
        assert!(l.size.0 <= 1600 && l.size.1 <= 1080);
        let (a, b) = (l.screens[0], l.screens[1]);
        assert!(((a.2 - a.0) / (a.3 - a.1) - 16.0 / 9.0).abs() < 0.01 && (b.2 - a.0).abs() < 0.01);
    }

    #[test]
    fn a_click_reaches_the_real_place() {
        let all = [mon(0, 0, 1920, 1080), mon(-1920, 0, 1920, 1080)];
        let s = read(&json!({}));
        let l = layout(&all, &s, (1920.0, 1080.0));
        for (i, m) in all.iter().enumerate() {
            let r = inner(l.screens[i], &s);
            let (x, y) = target(&all, &l, &s, (r.0 + r.2) / 2.0, (r.1 + r.3) / 2.0).unwrap();
            assert!((x - m.x - 960).abs() <= 1 && (y - 540).abs() <= 1);
            // On the frame: the closest place inside the screen.
            assert_eq!(target(&all, &l, &s, l.screens[i].0, l.screens[i].1), Some((m.x + 1, m.y + 1)));
        }
        assert_eq!(target(&all, &l, &s, 0.0, 0.0), None);
    }

    #[test]
    fn it_stays_on_the_screen() {
        let m = mon(-1920, 0, 1920, 1080);
        assert_eq!(position(POINT { x: -1900, y: 1070 }, &m, (800, 400)), (-1920, 680));
        assert_eq!(position(POINT { x: -960, y: 540 }, &m, (800, 400)), (-1360, 340));
    }

    #[test]
    fn keyboard() {
        let all = [mon(0, 0, 10, 10), mon(10, 0, 10, 10), mon(20, 0, 10, 10)];
        assert_eq!([0x31, 0x63, 0x50, 0x25, 0x27, 0x23, 0x39, 0x41].map(|k| by_key(&all, 0, k)), [Some(0), Some(2), Some(0), Some(2), Some(1), Some(2), None, None]);
    }

    #[test]
    fn it_is_drawn() {
        let all = [mon(0, 0, 1920, 1080), mon(1920, 0, 1920, 1080)];
        let s = read(&json!({ "width": 400 }));
        let l = layout(&all, &s, (1920.0, 1080.0));
        let o = Overlay::new(0, 0, l.size.0, l.size.1, true).unwrap();
        paint(&o, &l, &s, &[Some(Shot { w: 1, h: 1, bgra: vec![0, 255, 0, 255] }), None], 0).unwrap();
        let (p, r) = (o.pixels(), inner(l.screens[0], &s));
        let i = ((((r.1 + r.3) / 2.0) as i32 * l.size.0 + ((r.0 + r.2) / 2.0) as i32) * 4) as usize;
        assert_eq!(p[i..i + 4], [0, 255, 0, 255]);
    }
}
