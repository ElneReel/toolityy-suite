//! Two lines through the pointer, and a pointer that glides alone and clicks with one key.
//! After PowerToys MousePointerCrosshairs and its gliding cursor (MIT).

use super::super::engine::{self, KeyEvent, MouseEvent, Tool};
use super::super::overlay::{rect, Overlay};
use super::super::screen::{self, Monitor};
use super::super::win::{self, alpha, Button};
use serde_json::Value;
use std::time::Instant;
use windows::Win32::Foundation::POINT;
use windows::Win32::Graphics::Direct2D::Common::{D2D1_COLOR_F, D2D_RECT_F};
use windows::Win32::UI::Input::KeyboardAndMouse::{VK_ESCAPE, VK_LBUTTON};
use windows::Win32::UI::WindowsAndMessaging::*;

struct Opts {
    color: D2D1_COLOR_F,
    border: D2D1_COLOR_F,
    gap: f32,
    thick: f32,
    edge: f32,
    /// 0 both, 1 up and down only, 2 left and right only.
    lines: u8,
    /// 0 = to the end of the screen.
    length: f32,
    auto_hide: bool,
    /// Pixels in 200 ms.
    fast: f32,
    slow: f32,
}

/// Pieces of one line along its axis: `mid` is the pointer, `total` the size of the screen.
fn pieces(mid: f32, total: f32, gap: f32, length: f32) -> Vec<(f32, f32)> {
    let far = if length > 0.0 { gap + length } else { f32::MAX };
    [((mid - far).max(0.0), mid - gap), (mid + gap, (mid + far).min(total))].into_iter().filter(|(a, b)| b > a).collect()
}

/// Position of the window across the line: an odd thickness is centred on the pixel of the pointer.
fn across(at: i32, full: i32) -> i32 { at - full / 2 }

// ---- gliding ----

#[derive(Debug, Clone, Copy, PartialEq)]
enum Glide { Off, FastX, SlowX, FastY, SlowY }

impl Glide {
    /// Each press goes one step further; the last one clicks.
    fn next(self) -> (Glide, bool) {
        match self {
            Glide::Off => (Glide::FastX, false),
            Glide::FastX => (Glide::SlowX, false),
            Glide::SlowX => (Glide::FastY, false),
            Glide::FastY => (Glide::SlowY, false),
            Glide::SlowY => (Glide::Off, true),
        }
    }
}

struct Crosshairs {
    o: Opts,
    on: bool,
    /// Lines shown for the glide only.
    glide: Glide,
    along: f32,
    last: Instant,
    bars: Option<[Overlay; 2]>,
    moving: bool,
    pointer_hidden: bool,
}

impl Crosshairs {
    fn visible(&self) -> bool { self.on || self.glide != Glide::Off }

    fn refresh(&mut self) {
        self.moving = false;
        if !self.visible() || (self.pointer_hidden && self.glide == Glide::Off) {
            self.bars = None;
            return;
        }
        let p = win::cursor();
        let Some(m) = screen::monitor_at(p.x, p.y) else { return };
        if self.bars.is_none() {
            self.bars = (|| Ok::<_, windows::core::Error>([Overlay::new(m.x, m.y, 1, 1, false)?, Overlay::new(m.x, m.y, 1, 1, false)?]))().ok();
        }
        let o = &self.o;
        if let Some(b) = &mut self.bars {
            for (i, bar) in b.iter_mut().enumerate() {
                let on = o.lines == 0 || (o.lines == 1) == (i == 1);
                if on { let _ = draw_bar(bar, o, &m, p, i == 1); }
                bar.show(on);
            }
        }
    }

    fn set_glide(&mut self, g: Glide) {
        let p = win::cursor();
        let m = screen::monitor_at(p.x, p.y);
        self.last = Instant::now();
        if let Some(m) = m {
            match g {
                Glide::FastX => { self.along = 0.0; unsafe { let _ = SetCursorPos(m.x, p.y); } }
                Glide::FastY => { self.along = 0.0; unsafe { let _ = SetCursorPos(p.x, m.y); } }
                Glide::SlowX => self.along = (p.x - m.x) as f32,
                Glide::SlowY => self.along = (p.y - m.y) as f32,
                Glide::Off => {}
            }
        }
        self.glide = g;
        self.refresh();
    }

    fn glide_step(&mut self) {
        let p = win::cursor();
        let Some(m) = screen::monitor_at(p.x, p.y) else { return };
        let ms = self.last.elapsed().as_secs_f32().min(0.1) * 1000.0;
        self.last = Instant::now();
        let fast = matches!(self.glide, Glide::FastX | Glide::FastY);
        let x = matches!(self.glide, Glide::FastX | Glide::SlowX);
        let end = (if x { m.w } else { m.h }) as f32;
        self.along = advance(self.along, ms, if fast { self.o.fast } else { self.o.slow } * m.scale as f32, end);
        let at = self.along as i32;
        unsafe { let _ = if x { SetCursorPos(m.x + at, p.y) } else { SetCursorPos(p.x, m.y + at) }; }
        self.refresh();
    }
}

/// Goes on, and starts again from the other side at the end of the screen.
fn advance(at: f32, ms: f32, per_200: f32, end: f32) -> f32 {
    let n = at + ms / 200.0 * per_200;
    if n >= end { 0.0 } else { n }
}

fn draw_bar(bar: &mut Overlay, o: &Opts, m: &Monitor, p: POINT, vertical: bool) -> windows::core::Result<()> {
    let k = m.scale as f32;
    let (thick, edge) = ((o.thick * k).round().max(1.0), (o.edge * k).round());
    let full = (thick + edge * 2.0) as i32;
    let (mid, total) = if vertical { (p.y - m.y, m.h) } else { (p.x - m.x, m.w) };
    if vertical {
        bar.place(across(p.x, full), m.y, full, m.h)?;
    } else {
        bar.place(m.x, across(p.y, full), m.w, full)?;
    }
    let list = pieces(mid as f32 + 0.5, total as f32, o.gap * k, o.length * k);
    let turn = |r: D2D_RECT_F| if vertical { D2D_RECT_F { left: r.top, top: r.left, right: r.bottom, bottom: r.right } } else { r };
    bar.draw(|c| {
        for (a, b) in &list {
            if edge > 0.0 {
                // Four sides, so that a see-through line does not show its border underneath.
                for r in [rect(*a, 0.0, b - a, edge), rect(*a, edge + thick, b - a, edge), rect(*a, edge, edge, thick), rect(b - edge, edge, edge, thick)] {
                    c.fill(turn(r), 0.0, o.border)?;
                }
            }
            c.fill(turn(rect(a + edge, edge, (b - a - edge * 2.0).max(0.0), thick)), 0.0, o.color)?;
        }
        Ok(())
    })
}

/// Windows says the pointer is hidden (video, typing).
fn pointer_hidden() -> bool {
    let mut i = CURSORINFO { cbSize: std::mem::size_of::<CURSORINFO>() as u32, ..Default::default() };
    unsafe { GetCursorInfo(&mut i) }.is_ok() && i.flags == CURSORINFO_FLAGS(0)
}

impl Tool for Crosshairs {
    fn on_hotkey(&mut self, a: &str) {
        match a {
            "_move" => self.refresh(),
            "_stop" => self.set_glide(Glide::Off),
            "glide" => {
                let (g, click) = self.glide.next();
                self.set_glide(g);
                if click {
                    win::send_button(Button::Left, true);
                    win::send_button(Button::Left, false);
                }
            }
            _ => { self.on = !self.on; self.refresh(); }
        }
    }

    fn wants_mouse(&self) -> bool { self.visible() }
    fn wants_keyboard(&self) -> bool { self.glide != Glide::Off }

    fn on_mouse(&mut self, e: &MouseEvent) -> bool {
        // A real click during the glide takes the mouse back.
        let act = match e.msg { WM_LBUTTONDOWN if self.glide != Glide::Off => "_stop", WM_MOUSEMOVE if !self.moving => "_move", _ => return false };
        self.moving = engine::post(Box::new(move |e| { if let Some(t) = e.active.get_mut("crosshairs") { t.on_hotkey(act); } e.sync(); }));
        false
    }

    fn on_key(&mut self, e: &KeyEvent) -> bool {
        if e.vk != VK_ESCAPE.0 { return false; }
        if e.down { self.set_glide(Glide::Off); }
        true
    }

    fn timer_ms(&self) -> u32 {
        if self.glide != Glide::Off { 10 } else if self.on && self.o.auto_hide { 1000 } else { 0 }
    }

    fn on_timer(&mut self) {
        if self.glide != Glide::Off {
            if !win::down(VK_LBUTTON.0) { self.glide_step(); }
            return;
        }
        let h = pointer_hidden();
        if h != self.pointer_hidden {
            self.pointer_hidden = h;
            self.refresh();
        }
    }
}

pub fn create(o: &Value) -> Option<Box<dyn Tool>> {
    let opacity = win::num(o, "opacity", 75.0, 1.0, 100.0) as f32 / 100.0;
    let mut c = Crosshairs {
        o: Opts {
            color: alpha(win::color_opt(o, "color", "#FF0000"), opacity),
            border: alpha(win::color_opt(o, "border", "#FFFFFF"), opacity),
            gap: win::num(o, "radius", 20.0, 0.0, 500.0) as f32,
            thick: win::num(o, "thickness", 5.0, 1.0, 50.0) as f32,
            edge: win::num(o, "borderSize", 1.0, 0.0, 50.0) as f32,
            lines: win::num(o, "lines", 0.0, 0.0, 2.0) as u8,
            length: if win::flag(o, "fixed", false) { win::num(o, "length", 100.0, 1.0, 10_000.0) as f32 } else { 0.0 },
            auto_hide: win::flag(o, "autoHide", false),
            fast: win::num(o, "fast", 25.0, 5.0, 60.0) as f32,
            slow: win::num(o, "slow", 5.0, 5.0, 60.0) as f32,
        },
        on: win::flag(o, "atStart", true),
        glide: Glide::Off,
        along: 0.0,
        last: Instant::now(),
        bars: None,
        moving: false,
        pointer_hidden: false,
    };
    c.refresh();
    Some(Box::new(c))
}

pub fn call(_app: &tauri::AppHandle, _method: &str, _args: Value) -> Result<Value, String> {
    Err("Demande inconnue.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_stop_at_the_screen_and_around_the_pointer() {
        assert_eq!(pieces(100.0, 1000.0, 20.0, 0.0), [(0.0, 80.0), (120.0, 1000.0)]);
        assert_eq!(pieces(100.0, 1000.0, 20.0, 50.0), [(30.0, 80.0), (120.0, 170.0)]);
        assert_eq!(pieces(10.0, 1000.0, 20.0, 0.0), [(30.0, 1000.0)]);
        assert_eq!(across(100, 5), 98);
        assert_eq!(across(-100, 4), -102);
    }

    #[test]
    fn gliding() {
        let mut g = Glide::Off;
        let clicks: Vec<bool> = (0..5).map(|_| { let (n, c) = g.next(); g = n; c }).collect();
        assert_eq!(clicks, [false, false, false, false, true]);
        assert_eq!(g, Glide::Off);
        assert_eq!(advance(0.0, 100.0, 60.0, 1000.0), 30.0);
        assert_eq!(advance(990.0, 100.0, 60.0, 1000.0), 0.0);
    }

    #[test]
    fn a_bar_is_drawn_with_its_border_and_its_gap() {
        let o = Opts { color: D2D1_COLOR_F { r: 1.0, g: 0.0, b: 0.0, a: 1.0 }, border: D2D1_COLOR_F { r: 1.0, g: 1.0, b: 1.0, a: 1.0 }, gap: 10.0, thick: 3.0, edge: 1.0, lines: 0, length: 0.0, auto_hide: false, fast: 1.0, slow: 1.0 };
        let m = Monitor { name: String::new(), x: -200, y: -50, w: 200, h: 100, work: (0, 0, 0, 0), scale: 1.0, primary: false };
        let mut b = Overlay::new(0, 0, 1, 1, false).unwrap();
        draw_bar(&mut b, &o, &m, POINT { x: -100, y: 0 }, false).unwrap();
        assert_eq!(b.size(), (200, 5));
        let p = b.pixels();
        let at = |x: usize, y: usize| p[(y * 200 + x) * 4..][..4].to_vec();
        assert_eq!(at(50, 0), [255, 255, 255, 255]);
        assert_eq!(at(50, 2), [0, 0, 255, 255]);
        assert_eq!(at(100, 2), [0, 0, 0, 0]);
        draw_bar(&mut b, &o, &m, POINT { x: -100, y: 0 }, true).unwrap();
        assert_eq!(b.size(), (5, 100));
    }
}
