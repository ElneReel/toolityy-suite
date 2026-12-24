//! Screen ruler: draw a box, or let the ruler find the edges around the pointer.
//! Edge detection and units come from PowerToys MeasureToolCore.

use super::super::engine::Tool;
use super::super::overlay::{color, rect, Canvas};
use super::super::screen::{self, Shot};
use super::super::session::{self, Drag, Scene, Screen, Slot};
use serde_json::Value;
use std::sync::Mutex;
use windows::core::{w, HSTRING};
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Direct2D::Common::{D2D1_COLOR_F, D2D_RECT_F};
use windows::Win32::Graphics::Gdi::{CreateDCW, DeleteDC, GetDeviceCaps, HORZSIZE};
use windows::Win32::UI::Input::KeyboardAndMouse::{ReleaseCapture, SetCapture};
use windows::Win32::UI::WindowsAndMessaging::*;

const ID: &str = "ruler";
const TOLERANCE_STEP: i32 = 15;
static SLOT: Slot = Mutex::new(None);

struct Ruler;

pub fn create(_: &Value) -> Option<Box<dyn Tool>> {
    Some(Box::new(Ruler))
}

impl Tool for Ruler {
    fn on_hotkey(&mut self, _: &str) {
        session::toggle(&SLOT, run);
    }
    fn on_opts(&mut self, _: &Value) -> bool {
        true // read again at each use
    }
}

impl Drop for Ruler {
    fn drop(&mut self) {
        session::stop(&SLOT);
    }
}

pub fn call(_app: &tauri::AppHandle, _method: &str, _args: Value) -> Result<Value, String> {
    Err("Action inconnue.".into())
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Mode {
    Bounds,
    Cross,
    Horizontal,
    Vertical,
}

const MODES: [(Mode, &str, &str); 4] = [(Mode::Bounds, "bounds", "Zone"), (Mode::Cross, "cross", "Croix"), (Mode::Horizontal, "horizontal", "Largeur"), (Mode::Vertical, "vertical", "Hauteur")];

#[derive(Debug, Clone, Copy, PartialEq)]
enum Unit {
    Px,
    Dip,
    Mm,
    Cm,
    Inch,
}

impl Unit {
    fn of(v: &Value) -> Unit {
        match v.as_str() { Some("dip") => Unit::Dip, Some("mm") => Unit::Mm, Some("cm") => Unit::Cm, Some("in") => Unit::Inch, _ => Unit::Px }
    }

    fn name(self) -> &'static str {
        match self { Unit::Px => "px", Unit::Dip => "dip", Unit::Mm => "mm", Unit::Cm => "cm", Unit::Inch => "po" }
    }

    /// `mm`: millimetres per pixel, when the screen gives its real size.
    fn convert(self, px: f64, scale: f64, mm: Option<f64>) -> f64 {
        let mm = mm.unwrap_or(25.4 / 96.0);
        match self { Unit::Px => px, Unit::Dip => px / scale, Unit::Mm => px * mm, Unit::Cm => px * mm / 10.0, Unit::Inch => px * mm / 25.4 }
    }
}

/// Four significant digits, French decimal comma.
fn number(v: f64) -> String {
    let digits = (3 - v.abs().max(1e-9).log10().floor() as i32).clamp(0, 6);
    let s = format!("{:.*}", digits as usize, v);
    let s = if s.contains('.') { s.trim_end_matches('0').trim_end_matches('.') } else { &s };
    s.replace('.', ",")
}

/// First and last pixels, included.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Measure {
    screen: usize,
    l: i32,
    t: i32,
    r: i32,
    b: i32,
    /// Where it was taken.
    at: (i32, i32),
}

/// Pixels that look the same as the one under the pointer, in the four directions.
fn edges(s: &Shot, at: (i32, i32), tolerance: i32, per_channel: bool) -> (i32, i32, i32, i32) {
    let (x, y) = (at.0.clamp(1, (s.w - 2).max(1)).min(s.w - 1), at.1.clamp(1, (s.h - 2).max(1)).min(s.h - 1));
    let px = |x: i32, y: i32| &s.bgra[((y * s.w + x) * 4) as usize..][..3];
    let start = px(x, y);
    let close = |x: i32, y: i32| {
        let d = px(x, y).iter().zip(start).map(|(a, b)| (*a as i32 - *b as i32).abs());
        if per_channel { d.max().unwrap_or(0) <= tolerance } else { d.sum::<i32>() <= tolerance }
    };
    let go = |dx: i32, dy: i32| {
        let (mut cx, mut cy) = (x, y);
        while cx + dx >= 0 && cx + dx < s.w && cy + dy >= 0 && cy + dy < s.h && close(cx + dx, cy + dy) {
            cx += dx;
            cy += dy;
        }
        if dx != 0 { cx } else { cy }
    };
    (go(-1, 0), go(0, -1), go(1, 0), go(0, 1))
}

/// Millimetres per pixel of a screen.
fn physical(name: &str, w: i32) -> Option<f64> {
    unsafe {
        let dc = CreateDCW(w!("DISPLAY"), &HSTRING::from(name), None, None);
        if dc.is_invalid() {
            return None;
        }
        let mm = GetDeviceCaps(Some(dc), HORZSIZE);
        let _ = DeleteDC(dc);
        (mm > 0 && w > 0).then(|| mm as f64 / w as f64)
    }
}

fn run() -> Result<(), String> {
    let o = super::super::opts(ID);
    let mut screens = Screen::grab(true)?;
    let live = o["live"].as_bool().unwrap_or(false) && screens.iter().all(|s| unsafe { SetWindowDisplayAffinity(s.win.hwnd, WDA_EXCLUDEFROMCAPTURE) }.is_ok());
    if live {
        screens.iter_mut().for_each(|s| s.shot.bgra.shrink_to_fit());
    }
    let (x, y) = session::cursor();
    let at = screens.iter().position(|s| s.contains(x, y)).unwrap_or(0);
    let want = o["mode"].as_str().unwrap_or("bounds");
    let mm = screens.iter().map(|s| physical(&s.mon.name, s.mon.w)).collect();
    let scene = Gauge {
        bars: vec![Vec::new(); screens.len()],
        pos: (x - screens[at].mon.x, y - screens[at].mon.y),
        at,
        mode: MODES.iter().find(|m| m.1 == want).map(|m| m.0).unwrap_or(Mode::Bounds),
        unit: Unit::of(&o["unit"]),
        tolerance: o["tolerance"].as_i64().unwrap_or(30).clamp(0, 255) as i32,
        per_channel: o["perChannel"].as_bool().unwrap_or(false),
        feet: o["feet"].as_bool().unwrap_or(true),
        tint: session::tint(session::hex(o["color"].as_str().unwrap_or("")).unwrap_or((255, 69, 0)), 1.0),
        live,
        mm,
        kept: Vec::new(),
        drag: None,
        copied: None,
        screens,
    };
    let Some(end) = session::play(scene) else { return Ok(()) };
    if let Some(t) = end.copied {
        session::toast(&format!("Mesure copiée : {}", t.replace("\r\n", " ; ")));
    }
    Ok(())
}

struct Gauge {
    screens: Vec<Screen>,
    bars: Vec<Vec<D2D_RECT_F>>,
    at: usize,
    pos: (i32, i32),
    mode: Mode,
    unit: Unit,
    tolerance: i32,
    per_channel: bool,
    feet: bool,
    tint: D2D1_COLOR_F,
    /// The screen keeps moving behind the ruler.
    live: bool,
    mm: Vec<Option<f64>>,
    kept: Vec<Measure>,
    drag: Option<Drag>,
    copied: Option<String>,
}

impl Gauge {
    fn on_bar(&self) -> Option<usize> {
        session::hit(self.bars.get(self.at)?, self.pos)
    }

    /// The measure being taken.
    fn current(&self) -> Option<Measure> {
        let s = self.screens.get(self.at)?;
        let (x, y) = self.pos;
        if self.mode == Mode::Bounds {
            let d = self.drag?;
            let (a, b) = ((d.from.0.min(x), d.from.1.min(y)), (d.from.0.max(x), d.from.1.max(y)));
            let (w, h) = (s.mon.w - 1, s.mon.h - 1);
            return Some(Measure { screen: self.at, l: a.0.clamp(0, w), t: a.1.clamp(0, h), r: b.0.clamp(0, w), b: b.1.clamp(0, h), at: self.pos });
        }
        if self.on_bar().is_some() {
            return None;
        }
        let (l, t, r, b) = edges(&s.shot, self.pos, self.tolerance, self.per_channel);
        Some(Measure { screen: self.at, l, t, r, b, at: self.pos })
    }

    fn sizes(&self, m: &Measure, unit: Unit) -> String {
        let (scale, mm) = (self.screens[m.screen].mon.scale, self.mm[m.screen]);
        let f = |px: i32| number(unit.convert(px as f64, scale, mm));
        match self.mode {
            Mode::Horizontal => f(m.r - m.l + 1),
            Mode::Vertical => f(m.b - m.t + 1),
            _ => format!("{} × {}", f(m.r - m.l + 1), f(m.b - m.t + 1)),
        }
    }

    fn copy(&mut self) {
        let lines: Vec<String> = self.kept.iter().map(|m| {
            let s = self.sizes(m, self.unit);
            if self.unit == Unit::Px { s } else { format!("{s} {}", self.unit.name()) }
        }).collect();
        if lines.is_empty() {
            return;
        }
        let text = lines.join("\r\n");
        match session::copy_text(&text) {
            Ok(()) => self.copied = Some(text),
            Err(e) => session::toast(&e),
        }
    }

    fn paint(&self, c: &Canvas, m: &Measure, k: f32) -> windows::core::Result<()> {
        let s = &self.screens[m.screen].mon;
        let (l, t, r, b) = (m.l as f32, m.t as f32, m.r as f32 + 1.0, m.b as f32 + 1.0);
        let (x, y) = (m.at.0 as f32, m.at.1 as f32);
        let foot = 2.0;
        // One-pixel lines are filled boxes: always sharp.
        let bar = |l: f32, t: f32, w: f32, h: f32| c.fill(rect(l, t, w, h), 0.0, self.tint);
        if self.mode == Mode::Bounds {
            bar(l, t, r - l, 1.0)?;
            bar(l, b - 1.0, r - l, 1.0)?;
            bar(l, t, 1.0, b - t)?;
            bar(r - 1.0, t, 1.0, b - t)?;
        }
        if matches!(self.mode, Mode::Cross | Mode::Horizontal) {
            bar(l, y, r - l, 1.0)?;
            if self.feet {
                bar(l, y - foot, 1.0, foot * 2.0 + 1.0)?;
                bar(r - 1.0, y - foot, 1.0, foot * 2.0 + 1.0)?;
            }
        }
        if matches!(self.mode, Mode::Cross | Mode::Vertical) {
            bar(x, t, 1.0, b - t)?;
            if self.feet {
                bar(x - foot, t, foot * 2.0 + 1.0, 1.0)?;
                bar(x - foot, b - 1.0, foot * 2.0 + 1.0, 1.0)?;
            }
        }
        let first = format!("{} px", self.sizes(m, Unit::Px));
        let second = (self.unit != Unit::Px).then(|| format!("{} {}", self.sizes(m, self.unit), self.unit.name()));
        let (mut w, h) = c.measure(&first, 14.0 * k, true)?;
        if let Some(t) = &second {
            w = w.max(c.measure(t, 13.0 * k, false)?.0);
        }
        let (bw, bh) = (w + 20.0 * k, h * if second.is_some() { 2.0 } else { 1.0 } + 10.0 * k);
        let (bx, by) = session::beside(m.at, (bw, bh), (s.w, s.h), 12.0 * k);
        c.fill(rect(bx, by, bw, bh), 4.0 * k, color(0.09, 0.09, 0.11, 0.95))?;
        c.frame(rect(bx + 0.5, by + 0.5, bw - 1.0, bh - 1.0), 4.0 * k, 1.0, color(1.0, 1.0, 1.0, 0.25))?;
        c.label(&first, rect(bx, by + 5.0 * k, bw, h), 14.0 * k, true, true, color(1.0, 1.0, 1.0, 1.0))?;
        if let Some(t) = &second {
            c.label(t, rect(bx, by + 5.0 * k + h, bw, h), 13.0 * k, false, true, color(0.8, 0.8, 0.84, 1.0))?;
        }
        Ok(())
    }
}

impl Scene for Gauge {
    fn screens(&self) -> &[Screen] {
        &self.screens
    }

    fn take_screens(&mut self) -> Vec<Screen> {
        std::mem::take(&mut self.screens)
    }

    fn tick(&self) -> u32 {
        if self.live { 100 } else { 0 }
    }

    fn draw(&mut self, i: usize) {
        let s = &self.screens[i];
        let k = s.mon.scale as f32;
        let note = format!("Tolérance {} (molette)", self.tolerance);
        let mut items: Vec<(&str, bool)> = MODES.iter().map(|m| (m.2, m.0 == self.mode)).collect();
        items.push(("Fermer", false));
        if self.mode != Mode::Bounds {
            items.push((&note, false));
        }
        let now = self.current().filter(|_| i == self.at);
        let mut hits = Vec::new();
        let mut body = |c: &Canvas| {
            for m in self.kept.iter().chain(&now).filter(|m| m.screen == i) {
                self.paint(c, m, k)?;
            }
            if self.drag.is_none() {
                hits = session::bar(c, &s.mon, &items)?;
            }
            Ok(())
        };
        if self.live {
            // Almost transparent, yet it receives the clicks.
            let _ = s.win.draw(|c| {
                c.fill(rect(0.0, 0.0, s.mon.w as f32, s.mon.h as f32), 0.0, color(0.0, 0.0, 0.0, 0.008))?;
                body(c)
            });
        } else {
            s.draw(body);
        }
        self.bars[i] = hits;
    }

    fn on(&mut self, i: usize, msg: u32, wp: WPARAM, lp: LPARAM) -> Option<LRESULT> {
        let shift = wp.0 & 4 != 0; // MK_SHIFT
        match msg {
            WM_MOUSEMOVE => {
                let p = session::mouse(lp);
                if (i, p) != (self.at, self.pos) {
                    let old = std::mem::replace(&mut self.at, i);
                    self.pos = p;
                    if old != i {
                        self.draw(old);
                    }
                    self.draw(i);
                }
            }
            WM_LBUTTONDOWN => {
                (self.at, self.pos) = (i, session::mouse(lp));
                if let Some(b) = self.on_bar() {
                    match b {
                        0..=3 => {
                            self.mode = MODES[b].0;
                            self.kept.clear();
                        }
                        4 => session::quit(),
                        _ => {}
                    }
                    (0..self.screens.len()).for_each(|n| self.draw(n));
                } else if self.mode == Mode::Bounds {
                    if !shift {
                        self.kept.clear();
                    }
                    unsafe { SetCapture(self.screens[i].win.hwnd); }
                    self.drag = Some(Drag::new(self.pos));
                    (0..self.screens.len()).for_each(|n| self.draw(n));
                }
            }
            WM_LBUTTONUP => {
                self.pos = session::mouse(lp);
                if self.mode == Mode::Bounds {
                    let m = self.current()?;
                    self.drag = None;
                    unsafe { let _ = ReleaseCapture(); }
                    if m.r > m.l || m.b > m.t {
                        self.kept.push(m);
                        self.copy();
                    }
                    self.draw(self.at);
                } else if let Some(m) = self.current() {
                    self.kept.push(m);
                    self.copy();
                    if shift { self.draw(self.at) } else { session::quit() }
                }
            }
            WM_RBUTTONUP => {
                if self.drag.take().is_some() {
                    unsafe { let _ = ReleaseCapture(); }
                } else if self.kept.is_empty() {
                    return None;
                } else {
                    self.kept.clear();
                }
                (0..self.screens.len()).for_each(|n| self.draw(n));
            }
            WM_MOUSEWHEEL if self.mode != Mode::Bounds => {
                self.tolerance = (self.tolerance + session::wheel(wp).signum() * TOLERANCE_STEP).clamp(0, 255);
                self.draw(self.at);
            }
            WM_KEYDOWN if (b'1' as usize..=b'4' as usize).contains(&wp.0) => {
                self.mode = MODES[wp.0 - b'1' as usize].0;
                self.kept.clear();
                (0..self.screens.len()).for_each(|n| self.draw(n));
            }
            WM_TIMER if self.live => {
                let m = &self.screens[self.at].mon;
                if let Ok(shot) = screen::capture(m.x, m.y, m.w, m.h) {
                    self.screens[self.at].renew(shot);
                    self.draw(self.at);
                }
            }
            WM_SETCURSOR => return session::set_cursor(Some(if self.on_bar().is_some() { IDC_ARROW } else { IDC_CROSS })),
            _ => return None,
        }
        Some(LRESULT(0))
    }
}

#[cfg(test)]
mod tests {
    use super::super::super::session::tests::*;
    use super::*;

    fn boxed() -> Shot {
        let mut s = blank(100, 80);
        // A slightly grey card from (20,10) to (69,49), on white.
        for y in 10..50 {
            for x in 20..70 {
                s.bgra[(y * 100 + x) * 4..][..3].copy_from_slice(&[230, 230, 230]);
            }
        }
        s
    }

    #[test]
    fn finds_the_edges_around_the_pointer() {
        let s = boxed();
        assert_eq!(edges(&s, (30, 20), 30, false), (20, 10, 69, 49));
        assert_eq!(edges(&s, (30, 20), 30, true), (0, 0, 99, 79)); // 25 per channel is within 30
        assert_eq!(edges(&s, (30, 20), 80, false), (0, 0, 99, 79));
        assert_eq!(edges(&s, (0, 0), 30, false), (0, 0, 99, 79));
        assert_eq!(edges(&s, (500, -3), 30, false).2, 99);
    }

    #[test]
    fn units() {
        assert_eq!(number(Unit::Dip.convert(150.0, 1.5, None)), "100");
        assert_eq!(number(Unit::Inch.convert(96.0, 1.0, None)), "1");
        assert_eq!(number(Unit::Cm.convert(96.0, 2.0, None)), "2,54");
        assert_eq!(number(Unit::Mm.convert(10.0, 1.0, Some(0.25))), "2,5");
        assert_eq!((number(1234.56), number(0.0), number(3.14159)), ("1235".into(), "0".into(), "3,142".into()));
    }

    fn gauge(mode: Mode) -> Gauge {
        let s = Screen::new(monitor(100, 80), boxed()).unwrap();
        Gauge { screens: vec![s], bars: vec![Vec::new()], at: 0, pos: (30, 20), mode, unit: Unit::Cm, tolerance: 30, per_channel: false, feet: true, tint: color(1.0, 0.0, 0.0, 1.0), live: false, mm: vec![None], kept: vec![], drag: None, copied: None }
    }

    #[test]
    fn measures_a_box_and_a_cross() {
        let out = hidden_desktop(|| {
            let mut g = gauge(Mode::Bounds);
            g.drag = Some(Drag::new((59, 60)));
            let m = g.current().unwrap();
            let bounds = (g.sizes(&m, Unit::Px), m.at);
            let mut g = gauge(Mode::Cross);
            g.bars[0].clear();
            let m = g.current().unwrap();
            let cross = g.sizes(&m, Unit::Px);
            g.mode = Mode::Vertical;
            let tall = g.sizes(&m, Unit::Px);
            g.draw(0);
            let p = g.screens[0].win.pixels();
            (bounds, cross, tall, p[(12 * 100 + 30) * 4..][..4].to_vec())
        });
        assert_eq!(out.0, ("30 × 41".into(), (30, 20)));
        assert_eq!((out.1.as_str(), out.2.as_str()), ("50 × 40", "40"));
        assert_eq!(out.3, [0, 0, 255, 255], "the vertical line is red");
    }

    #[test]
    fn right_click_first_clears_then_closes() {
        hidden_desktop(|| {
            let mut g = gauge(Mode::Bounds);
            g.kept.push(Measure { screen: 0, l: 0, t: 0, r: 5, b: 5, at: (0, 0) });
            assert!(g.on(0, WM_RBUTTONUP, WPARAM(0), LPARAM(0)).is_some() && g.kept.is_empty());
            assert!(g.on(0, WM_RBUTTONUP, WPARAM(0), LPARAM(0)).is_none());
        });
    }
}
