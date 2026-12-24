//! Shows the clicks. After PowerToys MouseHighlighter (MIT).

use super::super::engine::{self, MouseEvent, Tool};
use super::super::overlay::{color, Canvas, Overlay};
use super::super::win::{self, alpha, ease, Button};
use super::super::screen;
use super::findmouse::{Look, Spot};
use serde_json::Value;
use std::time::Instant;
use windows::Win32::Foundation::POINT;
use windows::Win32::Graphics::Direct2D::Common::D2D1_COLOR_F;
use windows::Win32::Graphics::Direct2D::D2D1_ELLIPSE;
use windows::Win32::UI::WindowsAndMessaging::WM_MOUSEMOVE;

/// Shorter than this is a simple click: one wave, no ring that waits.
const HOLD_MS: f32 = 180.0;
const FRAME_MS: u32 = 15;

#[derive(Clone, Copy, PartialEq, Debug)]
enum Mode { Ripple, Circle, Spotlight }

#[derive(Clone)]
struct Opts {
    mode: Mode,
    left: D2D1_COLOR_F,
    right: D2D1_COLOR_F,
    always: D2D1_COLOR_F,
    radius: f32,
    delay: f32,
    fade: f32,
    size: f32,
    strength: f32,
    time: f32,
    trail: bool,
    cross: bool,
    mask: D2D1_COLOR_F,
}

/// What is drawn at a moment: radius, thickness (0 = filled), colour.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Disc { r: f32, line: f32, c: D2D1_COLOR_F }

fn ring_alpha(o: &Opts) -> f32 { 0.18 + o.strength * 0.78 }
fn ring_line(o: &Opts) -> f32 { (o.size * (0.035 + o.strength * 0.045)).max(2.25) }

/// Glow and ring while the button stays down.
fn held(o: &Opts, c: D2D1_COLOR_F, ms: f32) -> Vec<Disc> {
    let a = (ms / 120.0).clamp(0.0, 1.0);
    vec![
        Disc { r: o.size * 0.65, line: 0.0, c: alpha(c, 0.30 * o.strength * a) },
        Disc { r: o.size * 0.55, line: ring_line(o), c: alpha(c, ring_alpha(o) * a) },
    ]
}

/// The wave: from the click when it was short, from the ring when it was held. None when it is over.
fn wave(o: &Opts, c: D2D1_COLOR_F, ms: f32, was_held: bool) -> Option<Vec<Disc>> {
    let t = ms / o.time;
    if t >= 1.0 { return None; }
    let k = ease(t);
    let (g, r) = if was_held { (0.65, 0.55) } else { (0.30, 0.20) };
    Some(vec![
        Disc { r: o.size * (g + (1.40 - g) * k), line: 0.0, c: alpha(c, 0.30 * o.strength * (1.0 - k)) },
        Disc { r: o.size * (r + (1.05 - r) * k), line: ring_line(o), c: alpha(c, ring_alpha(o) * (1.0 - k)) },
    ])
}

/// Classic circle: a held button shrinks it, then it waits and fades.
fn circle(o: &Opts, c: D2D1_COLOR_F, down_ms: f32, up_ms: Option<f32>) -> Option<Vec<Disc>> {
    let r = o.radius * (1.0 - 0.30 * ((down_ms.min(down_ms) - 150.0) / 180.0).clamp(0.0, 1.0));
    let a = match up_ms { None => 1.0, Some(u) => 1.0 - ((u - o.delay) / o.fade.max(1.0)).max(0.0) };
    (a > 0.0).then(|| vec![Disc { r, line: 0.0, c: alpha(c, a) }])
}

struct Fx { b: Button, at: POINT, start: Instant, up: Option<Instant>, win: Overlay, scale: f32 }

struct Highlighter { o: Opts, on: bool, fx: Vec<Fx>, spare: Vec<Overlay>, always: Option<(Overlay, f32)>, spot: Option<Spot>, moving: bool, pt: POINT }

impl Highlighter {
    fn color(&self, b: Button) -> D2D1_COLOR_F { if b == Button::Right { self.o.right } else { self.o.left } }

    /// Half side of the little window around a click.
    fn half(&self, scale: f32) -> i32 {
        ((if self.o.mode == Mode::Ripple { self.o.size * 1.45 } else { self.o.radius }) * scale) as i32 + 4
    }

    fn switch(&mut self, on: bool) {
        self.on = on;
        self.fx.clear();
        self.spare.clear();
        (self.always, self.spot) = (None, None);
        if !on { return; }
        if self.o.mode == Mode::Spotlight {
            self.spot = Some(Spot::start(Look { back: self.o.mask, light: color(0.0, 0.0, 0.0, 0.0), radius: self.o.radius, fade_ms: 200.0, zoom: 1.0, rest: None }));
        } else if self.o.always.a > 0.0 {
            self.pt = win::cursor();
            self.follow();
        }
    }

    /// The coloured disc that stays under the pointer.
    fn follow(&mut self) {
        self.moving = false;
        if self.always.is_none() && (!self.on || self.o.always.a <= 0.0 || self.o.mode == Mode::Spotlight) { return; }
        let scale = screen::monitor_at(self.pt.x, self.pt.y).map(|m| m.scale as f32).unwrap_or(1.0);
        let r = self.o.radius * scale;
        let half = r as i32 + 2;
        let (x, y) = (self.pt.x - half, self.pt.y - half);
        let c = self.o.always;
        let draw = |o: &Overlay| o.draw(|k| k.circle(half as f32, half as f32, r, c));
        match &mut self.always {
            Some((o, s)) => {
                let _ = o.place(x, y, half * 2, half * 2);
                if *s != scale { *s = scale; let _ = draw(o); }
            }
            None => if let Ok(o) = Overlay::new(x, y, half * 2, half * 2, false) {
                let _ = draw(&o);
                o.show(true);
                self.always = Some((o, scale));
            },
        }
    }

    fn press(&mut self, b: Button, at: POINT) {
        self.fx.retain(|f| f.b != b || f.up.is_some());
        if self.color(b).a <= 0.0 { return; }
        let scale = screen::monitor_at(at.x, at.y).map(|m| m.scale as f32).unwrap_or(1.0);
        let half = self.half(scale);
        let o = match self.spare.pop() {
            Some(mut o) => { let _ = o.place(at.x - half, at.y - half, half * 2, half * 2); o }
            None => match Overlay::new(at.x - half, at.y - half, half * 2, half * 2, false) { Ok(o) => o, Err(_) => return },
        };
        self.fx.push(Fx { b, at, start: Instant::now(), up: None, win: o, scale });
        if self.fx.len() > 12 { self.fx.remove(0); }
    }

    /// Draws one step of every click, and drops the finished ones.
    fn step(&mut self) {
        let o = self.o.clone();
        let colors = [self.o.left, self.o.right];
        let half: Vec<i32> = self.fx.iter().map(|f| self.half(f.scale)).collect();
        let mut keep = Vec::new();
        for (mut f, half) in std::mem::take(&mut self.fx).into_iter().zip(half) {
            // An "up" that never reached us (secure screen): do not leave a ring on the screen.
            if f.up.is_none() && !win::button_down(f.b) { f.up = Some(Instant::now()); }
            let c = colors[(f.b == Button::Right) as usize];
            let ms = |t: Instant| t.elapsed().as_secs_f32() * 1000.0;
            let press = f.up.map(|u| (u - f.start).as_secs_f32() * 1000.0).unwrap_or(ms(f.start));
            let was_held = press >= HOLD_MS;
            let discs = match (o.mode, f.up) {
                (Mode::Circle, up) => circle(&o, c, press, up.map(ms)),
                (_, None) if was_held => Some(held(&o, c, press - HOLD_MS)),
                (_, None) => Some(vec![]),
                (_, Some(u)) => wave(&o, c, ms(u), was_held),
            };
            let Some(discs) = discs else { self.spare.push(f.win); continue };
            if f.up.is_none() && o.trail {
                f.at = win::cursor();
                let _ = f.win.place(f.at.x - half, f.at.y - half, half * 2, half * 2);
            }
            let cross = (o.mode == Mode::Ripple && o.cross && f.b == Button::Right && f.up.is_some()).then(|| win::ease(ms(f.up.unwrap()) / o.time));
            let k = f.scale;
            let drawn = f.win.draw(|cv| paint(cv, half as f32, k, &discs, cross.map(|t| (t, &o, c))));
            if drawn.is_ok() {
                f.win.show(true);
                keep.push(f);
            }
        }
        self.fx = keep;
        self.spare.truncate(4);
        for s in &self.spare { s.show(false); }
    }
}

fn paint(cv: &Canvas, mid: f32, k: f32, discs: &[Disc], cross: Option<(f32, &Opts, D2D1_COLOR_F)>) -> windows::core::Result<()> {
    for d in discs {
        if d.line == 0.0 {
            cv.circle(mid, mid, d.r * k, d.c)?;
        } else {
            let e = D2D1_ELLIPSE { point: windows_numerics::Vector2 { X: mid, Y: mid }, radiusX: d.r * k, radiusY: d.r * k };
            unsafe { cv.target.DrawEllipse(&e, &cv.brush(d.c)?, d.line * k, None) };
        }
    }
    if let Some((t, o, c)) = cross {
        let span = o.size * k * 0.85 * (0.55 + (1.05 - 0.55) * t);
        let (w, c) = ((o.size * (0.025 + o.strength * 0.03)).max(1.25) * k, alpha(c, ring_alpha(o) * (1.0 - t)));
        for (x, y) in [(1.0, 0.0), (-1.0, 0.0), (0.0, 1.0), (0.0, -1.0f32)] {
            cv.line(mid + x * span * 0.30, mid + y * span * 0.30, mid + x * span, mid + y * span, w, c)?;
        }
    }
    Ok(())
}

impl Tool for Highlighter {
    fn on_hotkey(&mut self, a: &str) {
        if a == "_move" { self.follow() } else { self.switch(!self.on) }
    }

    fn wants_mouse(&self) -> bool { self.on }

    fn on_mouse(&mut self, e: &MouseEvent) -> bool {
        if e.msg == WM_MOUSEMOVE {
            if self.always.is_some() && !self.moving {
                // Moved from the engine loop: many positions become one.
                self.moving = engine::post(Box::new(|e| if let Some(t) = e.active.get_mut("highlighter") { t.on_hotkey("_move") }));
            }
            self.pt = e.pt;
            return false;
        }
        let Some((b, down)) = win::button_of(e.msg).filter(|(b, _)| *b != Button::Middle) else { return false };
        if let Some(s) = &self.spot {
            s.press(down);
        } else if down {
            self.press(b, e.pt);
        } else if let Some(f) = self.fx.iter_mut().find(|f| f.b == b && f.up.is_none()) {
            f.up = Some(Instant::now());
        }
        false
    }

    fn timer_ms(&self) -> u32 { if self.fx.is_empty() { 0 } else { FRAME_MS } }
    fn on_timer(&mut self) { self.step() }
}

fn read(o: &Value) -> Opts {
    let with = |k: &str, def: &str, ok: &str, od: f64| alpha(win::color_opt(o, k, def), win::num(o, ok, od, 0.0, 100.0) as f32 / 100.0);
    Opts {
        mode: match win::text(o, "mode", "ripple") { "circle" => Mode::Circle, "spotlight" => Mode::Spotlight, _ => Mode::Ripple },
        left: with("left", "#BFFF00", "leftOpacity", 65.0),
        right: with("right", "#00BFFF", "rightOpacity", 65.0),
        always: with("always", "#FF0000", "alwaysOpacity", 0.0),
        radius: win::num(o, "radius", 20.0, 5.0, 500.0) as f32,
        delay: win::num(o, "delay", 400.0, 0.0, 10_000.0) as f32,
        fade: win::num(o, "fade", 400.0, 0.0, 10_000.0) as f32,
        size: win::num(o, "size", 60.0, 10.0, 400.0) as f32,
        strength: win::num(o, "strength", 70.0, 15.0, 135.0) as f32 / 100.0,
        time: win::num(o, "time", 480.0, 60.0, 2000.0) as f32,
        trail: win::flag(o, "trail", true),
        cross: win::flag(o, "cross", true),
        mask: with("mask", "#000000", "maskOpacity", 50.0),
    }
}

pub fn create(o: &Value) -> Option<Box<dyn Tool>> {
    let mut h = Highlighter { o: read(o), on: false, fx: vec![], spare: vec![], always: None, spot: None, moving: false, pt: win::cursor() };
    h.switch(win::flag(o, "atStart", true));
    Some(Box::new(h))
}

pub fn call(_app: &tauri::AppHandle, _method: &str, _args: Value) -> Result<Value, String> {
    Err("Demande inconnue.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const RED: D2D1_COLOR_F = D2D1_COLOR_F { r: 1.0, g: 0.0, b: 0.0, a: 1.0 };

    #[test]
    fn a_wave_grows_fades_and_ends() {
        let o = read(&json!({}));
        let (a, b) = (wave(&o, RED, 0.0, false).unwrap(), wave(&o, RED, 300.0, false).unwrap());
        assert_eq!(a[1].r, 12.0);
        assert!(b[1].r > a[1].r && b[1].c.a < a[1].c.a);
        assert_eq!(wave(&o, RED, 0.0, true).unwrap()[1].r, held(&o, RED, 500.0)[1].r); // no jump when the ring is let go
        assert!(wave(&o, RED, 480.0, false).is_none());
        // Everything fits in the little window.
        assert!(wave(&o, RED, 479.0, false).unwrap().iter().all(|d| d.r + d.line / 2.0 <= o.size * 1.45));
    }

    #[test]
    fn the_circle_shrinks_then_fades() {
        let o = read(&json!({ "mode": "circle", "radius": 100 }));
        assert_eq!(circle(&o, RED, 100.0, None).unwrap()[0].r, 100.0);
        assert!((circle(&o, RED, 900.0, None).unwrap()[0].r - 70.0).abs() < 0.01);
        assert_eq!(circle(&o, RED, 0.0, Some(300.0)).unwrap()[0].c.a, 1.0);
        assert!((circle(&o, RED, 0.0, Some(600.0)).unwrap()[0].c.a - 0.5).abs() < 0.01);
        assert!(circle(&o, RED, 0.0, Some(800.0)).is_none());
    }

    #[test]
    fn it_is_drawn() {
        let o = read(&json!({ "leftOpacity": 100 }));
        let w = Overlay::new(0, 0, 180, 180, false).unwrap();
        w.draw(|c| paint(c, 90.0, 1.0, &held(&o, RED, 500.0), Some((0.0, &o, RED)))).unwrap();
        let p = w.pixels();
        let a = |x: usize, y: usize| p[(y * 180 + x) * 4 + 3];
        assert!(a(90 + 33, 90) > 150 && a(90 + 36, 90) > 10 && a(2, 2) == 0);
    }
}
