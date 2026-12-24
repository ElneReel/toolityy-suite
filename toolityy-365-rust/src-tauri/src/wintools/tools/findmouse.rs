//! Darkens the screens and lights the pointer. After PowerToys FindMyMouse (MIT).

use super::super::engine::{KeyEvent, MouseEvent, Tool};
use super::super::overlay::{Canvas, Overlay};
use super::super::{screen, win};
use serde_json::Value;
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::Arc;
use std::time::{Duration, Instant};
use windows::core::Interface;
use windows::Win32::Foundation::POINT;
use windows::Win32::Graphics::Direct2D::Common::*;
use windows::Win32::Graphics::Direct2D::*;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::*;

// ---- the light, on its own thread: full screens are too slow to draw for a hook ----

#[derive(Clone, Copy)]
pub struct Look {
    pub back: D2D1_COLOR_F,
    pub light: D2D1_COLOR_F,
    pub radius: f32,
    pub fade_ms: f32,
    /// The light starts this many times bigger.
    pub zoom: f32,
    /// Stops alone when the pointer has moved, then rested this long.
    pub rest: Option<Duration>,
}

pub struct Spot { stop: Arc<AtomicBool>, done: Arc<AtomicBool>, pressed: Arc<AtomicBool> }

impl Spot {
    pub fn start(look: Look) -> Spot {
        let s = Spot { stop: Default::default(), done: Default::default(), pressed: Default::default() };
        let (stop, done, pressed) = (s.stop.clone(), s.done.clone(), s.pressed.clone());
        std::thread::spawn(move || {
            win::dpi_aware();
            let _ = run(look, &stop, &pressed);
            done.store(true, SeqCst);
        });
        s
    }
    pub fn done(&self) -> bool { self.done.load(SeqCst) }
    pub fn stop(&self) { self.stop.store(true, SeqCst) }
    /// A held button makes the light a little smaller.
    pub fn press(&self, on: bool) { self.pressed.store(on, SeqCst) }
}

impl Drop for Spot {
    fn drop(&mut self) { self.stop() }
}

/// Everything in `back`, except a round light.
pub fn draw_light(c: &Canvas, w: f32, h: f32, at: (f32, f32), r: f32, back: D2D1_COLOR_F, light: D2D1_COLOR_F) -> windows::core::Result<()> {
    unsafe {
        let f = c.target.GetFactory()?;
        let ring = D2D1_ELLIPSE { point: windows_numerics::Vector2 { X: at.0, Y: at.1 }, radiusX: r, radiusY: r };
        let all = f.CreateRectangleGeometry(&D2D_RECT_F { left: 0.0, top: 0.0, right: w, bottom: h })?;
        let hole = f.CreateEllipseGeometry(&ring)?;
        let mask = f.CreateGeometryGroup(D2D1_FILL_MODE_ALTERNATE, &[Some(all.cast::<ID2D1Geometry>()?), Some(hole.cast::<ID2D1Geometry>()?)])?;
        c.target.FillGeometry(&mask, &c.brush(back)?, None);
        c.target.FillEllipse(&ring, &c.brush(light)?);
    }
    Ok(())
}

fn run(k: Look, stop: &AtomicBool, pressed: &AtomicBool) -> windows::core::Result<()> {
    let list: Vec<(screen::Monitor, Overlay)> = screen::monitors().into_iter().map(|m| {
        // One pixel short: Windows changes the look of the taskbar under a window as big as the screen.
        Overlay::new(m.x, m.y, m.w, m.h - 1, false).map(|o| (m, o))
    }).collect::<windows::core::Result<_>>()?;
    let start = Instant::now();
    let (mut at, mut moved) = (win::cursor(), None::<Instant>);
    let (mut opacity, mut shrink, mut last) = (0.0f32, 1.0f32, start);
    let mut drawn: Vec<Option<(i32, i32, i32, i32)>> = vec![None; list.len()];
    let mut shown = false;
    while win::pump() {
        let p = win::cursor();
        if p != at {
            (at, moved) = (p, Some(Instant::now()));
        }
        if k.rest.zip(moved).map(|(r, t)| t.elapsed() >= r).unwrap_or(false) {
            stop.store(true, SeqCst);
        }
        let dt = last.elapsed().as_secs_f32() * 1000.0;
        last = Instant::now();
        let ending = stop.load(SeqCst);
        opacity = (opacity + if ending { -dt } else { dt } / k.fade_ms.max(1.0)).clamp(0.0, 1.0);
        if ending && opacity == 0.0 {
            break;
        }
        shrink = if pressed.load(SeqCst) { (shrink - dt / 120.0 * 0.15).max(0.85) } else { (shrink + dt / 200.0 * 0.15).min(1.0) };
        let grow = if k.zoom > 1.0 { 1.0 + (k.zoom - 1.0) * (1.0 - win::ease(start.elapsed().as_secs_f32() * 1000.0 / k.fade_ms.max(1.0))) } else { 1.0 };
        for ((m, o), old) in list.iter().zip(&mut drawn) {
            let r = k.radius * m.scale as f32 * grow * shrink;
            let (x, y) = (at.x - m.x, at.y - m.y);
            // A screen the light does not touch is drawn once.
            let far = x as f32 + r < 0.0 || y as f32 + r < 0.0 || x as f32 - r > m.w as f32 || y as f32 - r > m.h as f32;
            let key = if far { (i32::MIN, 0, 0, (opacity * 255.0) as i32) } else { (x, y, (r * 4.0) as i32, (opacity * 255.0) as i32) };
            if *old != Some(key) {
                *old = Some(key);
                o.draw(|c| draw_light(c, m.w as f32, m.h as f32, (x as f32, y as f32), r, win::alpha(k.back, opacity), win::alpha(k.light, opacity)))?;
            }
        }
        if !shown {
            list.iter().for_each(|(_, o)| o.show(true));
            shown = true;
        }
        std::thread::sleep(Duration::from_millis(8));
    }
    Ok(())
}

// ---- how it starts ----

#[derive(Clone, Copy, PartialEq, Debug)]
enum How { LeftCtrl, RightCtrl, Shake, Shortcut }

#[derive(Clone, Copy, PartialEq, Debug)]
enum Taps { Idle, Down(u32, i32, i32), Up(u32, i32, i32) }

impl Taps {
    /// Two presses of Ctrl alone, neither too fast nor too slow, with a still mouse. True starts the light.
    fn key(&mut self, ctrl: bool, down: bool, t: u32, p: POINT, double: u32) -> bool {
        if !ctrl {
            *self = Taps::Idle;
            return false;
        }
        match (*self, down) {
            (Taps::Idle, true) => *self = Taps::Down(t, p.x, p.y),
            (Taps::Down(a, x, y), false) => *self = Taps::Up(a, x, y),
            (Taps::Up(a, x, y), true) => {
                let gap = t.wrapping_sub(a);
                if gap >= 100.min(double / 5) && gap <= double && (x, y) == (p.x, p.y) {
                    *self = Taps::Idle;
                    return true;
                }
                *self = Taps::Down(t, p.x, p.y);
            }
            _ => {}
        }
        false
    }
}

/// The way travelled is much longer than the area it stays in.
#[derive(Default)]
struct Shake { last: Option<(i32, i32)>, moves: Vec<(i32, i32, u32)> }

impl Shake {
    fn moved(&mut self, p: POINT, t: u32, min: f64, window: u32, factor: f64) -> bool {
        let Some((x, y)) = self.last.replace((p.x, p.y)) else { return false };
        let (dx, dy) = (p.x - x, p.y - y);
        if (dx, dy) == (0, 0) {
            return false;
        }
        if let Some(m) = self.moves.last_mut().filter(|m| m.0.signum() == dx.signum() && m.1.signum() == dy.signum()) {
            m.0 += dx;
            m.1 += dy;
            return false;
        }
        self.moves.push((dx, dy, t));
        self.moves.retain(|m| t.wrapping_sub(m.2) <= window);
        let (mut len, mut x, mut y) = (0.0, 0i64, 0i64);
        let mut b = (0i64, 0i64, 0i64, 0i64);
        for m in &self.moves {
            x += m.0 as i64;
            y += m.1 as i64;
            len += (m.0 as f64).hypot(m.1 as f64);
            b = (b.0.min(x), b.1.min(y), b.2.max(x), b.3.max(y));
        }
        let diagonal = ((b.2 - b.0) as f64).hypot((b.3 - b.1) as f64);
        let yes = len >= min && diagonal > 0.0 && len / diagonal > factor / 100.0;
        if yes {
            self.moves.clear();
        }
        yes
    }
}

struct FindMouse {
    how: How,
    with_win: bool,
    game: bool,
    look: Look,
    shake: (f64, u32, f64),
    exclude: Vec<String>,
    taps: Taps,
    moves: Shake,
    spot: Option<Spot>,
}

impl FindMouse {
    fn start(&mut self) {
        if (self.game && win::game_mode()) || win::excluded(unsafe { GetForegroundWindow() }, &self.exclude) {
            return;
        }
        self.spot = Some(Spot::start(self.look));
    }

    fn active(&self) -> bool {
        self.spot.as_ref().map(|s| !s.done()).unwrap_or(false)
    }
}

impl Tool for FindMouse {
    fn on_hotkey(&mut self, _a: &str) {
        if self.active() { self.spot = None } else { self.start() }
    }

    fn wants_keyboard(&self) -> bool { matches!(self.how, How::LeftCtrl | How::RightCtrl) || self.spot.is_some() }
    fn wants_mouse(&self) -> bool { self.how == How::Shake || self.spot.is_some() }

    fn on_key(&mut self, e: &KeyEvent) -> bool {
        if self.spot.is_some() {
            if e.down { self.spot = None; }
            self.taps = Taps::Idle;
            return false;
        }
        let key = match self.how { How::LeftCtrl => VK_LCONTROL, How::RightCtrl => VK_RCONTROL, _ => return false }.0;
        // A click between the two presses is Ctrl + click, not a call for help.
        let clicked = unsafe { [VK_LBUTTON, VK_RBUTTON].map(|b| GetAsyncKeyState(b.0 as i32)) }.iter().any(|s| *s != 0);
        if e.vk == key && e.down && clicked {
            self.taps = Taps::Idle;
        }
        if self.taps.key(e.vk == key, e.down, e.time, win::cursor(), unsafe { GetDoubleClickTime() })
            && (!self.with_win || win::down(VK_LWIN.0) || win::down(VK_RWIN.0))
        {
            self.start();
        }
        false
    }

    fn on_mouse(&mut self, e: &MouseEvent) -> bool {
        if self.spot.is_some() {
            if e.msg != WM_MOUSEMOVE { self.spot = None; }
        } else if self.how == How::Shake && e.msg == WM_MOUSEMOVE {
            let (min, window, factor) = self.shake;
            // Not while dragging: drawing and selecting look like shaking.
            if self.moves.moved(e.pt, e.time, min, window, factor) && !win::down(VK_LBUTTON.0) {
                self.start();
            }
        }
        false
    }

    fn timer_ms(&self) -> u32 { if self.spot.is_some() { 100 } else { 0 } }

    fn on_timer(&mut self) {
        if !self.active() { self.spot = None; }
    }
}

pub fn create(o: &Value) -> Option<Box<dyn Tool>> {
    Some(Box::new(FindMouse {
        how: match win::text(o, "how", "left") { "right" => How::RightCtrl, "shake" => How::Shake, "shortcut" => How::Shortcut, _ => How::LeftCtrl },
        with_win: win::flag(o, "withWin", false),
        game: win::flag(o, "notInGames", true),
        look: Look {
            back: win::alpha(win::color_opt(o, "back", "#000000"), win::num(o, "backOpacity", 50.0, 0.0, 100.0) as f32 / 100.0),
            light: win::alpha(win::color_opt(o, "light", "#FFFFFF"), win::num(o, "lightOpacity", 50.0, 0.0, 100.0) as f32 / 100.0),
            radius: win::num(o, "radius", 100.0, 5.0, 1000.0) as f32,
            fade_ms: win::num(o, "fade", 500.0, 0.0, 5000.0) as f32,
            zoom: win::num(o, "zoom", 9.0, 1.0, 40.0) as f32,
            rest: Some(Duration::from_secs(1)),
        },
        shake: (win::num(o, "shakeDistance", 1000.0, 100.0, 20_000.0), win::num(o, "shakeTime", 1000.0, 100.0, 10_000.0) as u32, win::num(o, "shakeFactor", 400.0, 110.0, 5000.0)),
        exclude: win::names(o, "exclude"),
        taps: Taps::Idle,
        moves: Shake::default(),
        spot: None,
    }))
}

pub fn call(_app: &tauri::AppHandle, _method: &str, _args: Value) -> Result<Value, String> {
    Err("Demande inconnue.".into())
}

#[cfg(test)]
mod tests {
    use super::super::super::overlay::color;
    use super::*;

    const P: POINT = POINT { x: 5, y: 5 };

    #[test]
    fn two_presses_of_ctrl() {
        let tap = |keys: &[(bool, bool, u32, i32)]| {
            let mut t = Taps::Idle;
            keys.iter().map(|(c, d, at, x)| t.key(*c, *d, *at, POINT { x: *x, y: 5 }, 500)).any(|y| y)
        };
        assert!(tap(&[(true, true, 0, 5), (true, true, 30, 5), (true, false, 80, 5), (true, true, 200, 5)]));
        assert!(!tap(&[(true, true, 0, 5), (true, false, 20, 5), (true, true, 60, 5)])); // too fast
        assert!(!tap(&[(true, true, 0, 5), (true, false, 80, 5), (true, true, 700, 5)])); // too slow
        assert!(!tap(&[(true, true, 0, 5), (true, false, 80, 5), (true, true, 200, 9)])); // the mouse moved
        assert!(!tap(&[(true, true, 0, 5), (false, true, 40, 5), (true, false, 80, 5), (true, true, 200, 5)])); // Ctrl+C
        // A slow second press can be the first of a new pair.
        assert!(tap(&[(true, true, 0, 5), (true, false, 80, 5), (true, true, 700, 5), (true, false, 750, 5), (true, true, 900, 5)]));
        let _ = P;
    }

    #[test]
    fn shaking_is_not_a_long_move() {
        let run = |step: &dyn Fn(i32) -> i32| {
            let mut s = Shake::default();
            (0..60).any(|i| s.moved(POINT { x: step(i), y: 0 }, i as u32 * 10, 1000.0, 1000, 400.0))
        };
        assert!(run(&|i| if i % 4 < 2 { (i % 4) * 100 } else { (4 - i % 4) * 100 }));
        assert!(!run(&|i| i * 60));
        assert!(!run(&|i| if i % 2 == 0 { 0 } else { 5 })); // trembling
    }

    #[test]
    fn the_light_leaves_a_hole() {
        let o = Overlay::new(0, 0, 100, 60, false).unwrap();
        o.draw(|c| draw_light(c, 100.0, 60.0, (30.0, 30.0), 10.0, color(0.0, 0.0, 0.0, 0.5), color(1.0, 1.0, 1.0, 0.0))).unwrap();
        let p = o.pixels();
        assert_eq!(p[(30 * 100 + 30) * 4 + 3], 0);
        assert!((p[(30 * 100 + 80) * 4 + 3] as i32 - 128).abs() <= 1);
    }
}
