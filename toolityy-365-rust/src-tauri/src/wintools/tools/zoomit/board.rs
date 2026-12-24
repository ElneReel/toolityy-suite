//! The frozen screen: zoom, then draw and type on it. Keys follow ZoomIt.

use super::super::super::overlay::{color, rect, Canvas};
use super::super::super::screen::Shot;
use super::super::super::session::{self, Drag, Screen};
use super::ink::{Blurs, Ink, Item, Scene as Paint, Shape, Stroke, Text, P};
use serde_json::Value;
use std::path::{Path, PathBuf};
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Direct2D::Common::D2D_RECT_F;
use windows::Win32::Graphics::Direct2D::*;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::*;

pub const LEVELS: [f32; 6] = [1.25, 1.5, 1.75, 2.0, 3.0, 4.0];
const MAX_LEVEL: f32 = 32.0;
/// Key, name, colour.
const COLORS: [(u8, (u8, u8, u8)); 8] = [
    (b'R', (255, 0, 0)), (b'G', (0, 255, 0)), (b'B', (0, 0, 255)), (b'Y', (255, 255, 0)),
    (b'O', (255, 128, 0)), (b'P', (255, 128, 255)), (b'W', (255, 255, 255)), (b'K', (0, 0, 0)),
];

pub fn color_of(key: u8) -> Option<(u8, u8, u8)> {
    COLORS.iter().find(|c| c.0 == key).map(|c| c.1)
}

/// The pixel under the pointer never moves while zooming.
pub fn offset(p: P, level: f32) -> P {
    let k = 1.0 - 1.0 / level.max(1.0);
    (p.0 * k, p.1 * k)
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Mode {
    Zoom,
    Draw,
    Type,
    /// Choosing a part to copy (false) or save (true).
    Crop(bool),
}

const BAR: [&str; 13] = ["Libre", "Ligne", "Cadre", "Ellipse", "Flèche", "Texte", "Surligneur", "Flou", "Annuler", "Effacer", "Copier", "Enregistrer", "Fermer"];
const SHAPES: [Shape; 5] = [Shape::Free, Shape::Line, Shape::Rect, Shape::Ellipse, Shape::Arrow];

pub struct Board {
    screens: Vec<Screen>,
    mode: Mode,
    /// Where cropping goes back.
    before: Mode,
    /// Opened for drawing only: leaving the drawing closes everything.
    draw_only: bool,
    level: f32,
    /// Zoom being reached step by step.
    goal: f32,
    animate: bool,
    closing: bool,
    smooth: bool,
    pos: (i32, i32),
    /// First visible pixel; fixed while drawing.
    off: P,
    items: Vec<Item>,
    now: Option<Stroke>,
    typing: Option<Text>,
    half: Option<u16>,
    crop: Option<Drag>,
    shape: Shape,
    ink: Ink,
    pen: (u8, u8, u8),
    /// On the screen, whatever the zoom.
    width: f32,
    font: f32,
    blurs: Blurs,
    bar: bool,
    hits: Vec<D2D_RECT_F>,
    /// The finished drawings, painted once: (number of the change, picture).
    layer: Option<(u64, ID2D1BitmapRenderTarget)>,
    change: u64,
    dir: PathBuf,
}

impl Board {
    pub fn new(screen: Screen, o: &Value, draw: bool, level: Option<f32>) -> Board {
        let (x, y) = session::cursor();
        let start = level.unwrap_or(if draw { 1.0 } else { LEVELS[o["level"].as_u64().unwrap_or(3).min(5) as usize] });
        let animate = o["animate"].as_bool().unwrap_or(true) && level.is_none();
        let pen = session::hex(o["color"].as_str().unwrap_or("")).unwrap_or((255, 0, 0));
        let pos = (x - screen.mon.x, y - screen.mon.y);
        let scale = o["fontScale"].as_f64().unwrap_or(10.0).clamp(5.0, 60.0) as f32;
        let now = if animate && !draw { 1.0 } else { start };
        Board {
            font: (screen.mon.h as f32 / scale).max(12.0),
            width: o["width"].as_f64().unwrap_or(5.0).clamp(2.0, 40.0) as f32,
            screens: vec![screen],
            mode: if draw { Mode::Draw } else { Mode::Zoom },
            before: Mode::Zoom,
            draw_only: draw && level.is_none(),
            level: now,
            goal: start,
            animate,
            closing: false,
            smooth: o["smooth"].as_bool().unwrap_or(true),
            pos,
            off: offset((pos.0 as f32, pos.1 as f32), now),
            items: Vec::new(),
            now: None,
            typing: None,
            half: None,
            crop: None,
            shape: Shape::Free,
            ink: Ink::Full(pen),
            pen,
            blurs: Blurs([None, None]),
            bar: o["bar"].as_bool().unwrap_or(true),
            hits: Vec::new(),
            layer: None,
            change: 0,
            dir: pictures(),
        }
    }

    fn source(&self, p: (i32, i32)) -> P {
        (self.off.0 + p.0 as f32 / self.level, self.off.1 + p.1 as f32 / self.level)
    }

    fn follow(&mut self) {
        self.off = offset((self.pos.0 as f32, self.pos.1 as f32), self.level);
        self.change += 1;
    }

    fn put(&mut self, i: Item) {
        self.items.push(i);
        self.change += 1;
    }

    fn start_drawing(&mut self) {
        // The animation may still be running: finish it.
        if self.goal != self.level {
            self.level = self.goal;
            self.follow();
        }
        self.mode = Mode::Draw;
    }

    fn end_typing(&mut self) {
        if let Some(t) = self.typing.take().filter(|t| !t.text.trim().is_empty()) {
            self.put(Item::Text(t));
        }
        self.mode = Mode::Draw;
    }

    fn start_typing(&mut self, right: bool) {
        self.start_drawing();
        self.mode = Mode::Type;
        let size = self.font / self.level;
        let p = self.source(self.pos);
        self.typing = Some(Text { at: (p.0, p.1 - size * 0.66), text: String::new(), size, color: self.pen, right });
        self.half = None;
    }

    /// One step back: typing, drawing, zoom, closed.
    fn back(&mut self) {
        match self.mode {
            Mode::Crop(_) => {
                self.crop = None;
                self.mode = self.before;
            }
            Mode::Type => self.end_typing(),
            Mode::Draw if !self.draw_only => {
                self.now = None;
                self.mode = Mode::Zoom;
                self.follow();
            }
            _ => self.leave(),
        }
    }

    fn leave(&mut self) {
        if self.animate && self.level > 1.0 && !self.closing && self.mode == Mode::Zoom {
            self.closing = true;
            self.goal = 1.0;
        } else {
            session::quit();
        }
    }

    fn set_color(&mut self, c: (u8, u8, u8), light: bool) {
        self.pen = c;
        self.ink = if light { Ink::Light(c) } else { Ink::Full(c) };
        if let Some(t) = &mut self.typing {
            t.color = c;
        }
    }

    fn set_blur(&mut self, strong: bool) {
        self.blurs.ready(strong, &self.screens[0].shot);
        self.ink = Ink::Blur(strong);
    }

    fn undo(&mut self) {
        self.items.pop();
        self.change += 1;
    }

    fn press(&mut self, b: usize) {
        if self.mode == Mode::Type {
            self.end_typing();
        }
        match b {
            0..=4 => {
                self.shape = SHAPES[b];
                self.start_drawing();
            }
            5 => {
                // Typed where the screen is empty of buttons.
                self.pos = (self.screens[0].mon.w / 3, self.screens[0].mon.h / 3);
                self.start_typing(false);
            }
            6 => self.set_color(self.pen, !matches!(self.ink, Ink::Light(_))),
            7 => if matches!(self.ink, Ink::Blur(_)) { self.set_color(self.pen, false) } else { self.set_blur(false) },
            8 => self.undo(),
            9 => self.erase(),
            10 => self.export(None, false),
            11 => self.export(None, true),
            12 => session::quit(),
            n => if let Some(c) = COLORS.get(n - 13) { self.set_color(c.1, matches!(self.ink, Ink::Light(_))) },
        }
    }

    fn erase(&mut self) {
        self.items.clear();
        self.change += 1;
    }

    /// Copies or saves what is shown, without the buttons.
    fn export(&mut self, part: Option<(i32, i32, i32, i32)>, save: bool) {
        let (w, h) = (self.screens[0].mon.w, self.screens[0].mon.h);
        self.paint(false);
        let all = Shot { w, h, bgra: self.screens[0].win.pixels() };
        self.paint(true);
        let Some(s) = part.map(|(x, y, w, h)| session::crop(&all, x, y, w, h)).unwrap_or(Some(all)) else { return };
        let done = if save {
            save_png(&s, &self.dir).map(|p| format!("Image enregistrée : {}", p.display()))
        } else {
            let mut rgba = s.bgra.clone();
            rgba.chunks_exact_mut(4).for_each(|p| p.swap(0, 2));
            session::clipboard(|c| c.set_image(arboard::ImageData { width: s.w as usize, height: s.h as usize, bytes: (&rgba).into() })).map(|_| "Image copiée.".to_string())
        };
        session::toast(&done.unwrap_or_else(|e| e));
    }

    fn paint(&mut self, chrome: bool) {
        let s = &self.screens[0];
        let size = (s.mon.w as f32, s.mon.h as f32);
        let still = matches!(self.mode, Mode::Draw | Mode::Type | Mode::Crop(_));
        let (mut hits, mut layer) = (Vec::new(), self.layer.take());
        let r = s.win.draw(|c| {
            let picture = s.picture(c)?;
            let scene = |rt: &ID2D1RenderTarget, f: &dyn Fn(&Paint) -> windows::core::Result<()>| f(&Paint { rt, text: c.text, picture, size, blurs: &self.blurs, smooth: self.smooth });
            if still {
                // The finished drawings are painted once, then reused at each mouse move.
                if layer.as_ref().map(|l| l.0) != Some(self.change) {
                    let rt = match layer.take() {
                        Some(l) => l.1,
                        None => unsafe { c.target.CreateCompatibleRenderTarget(None, None, None, D2D1_COMPATIBLE_RENDER_TARGET_OPTIONS_NONE)? },
                    };
                    unsafe { rt.BeginDraw() };
                    let done = scene(&rt, &|p| p.all(&self.items, self.level, self.off));
                    unsafe { rt.EndDraw(None, None)? };
                    done?;
                    layer = Some((self.change, rt));
                }
                if let Some((_, rt)) = &layer {
                    let full = rect(0.0, 0.0, size.0, size.1);
                    unsafe { c.target.DrawBitmap(&rt.GetBitmap()?, Some(&full), 1.0, D2D1_BITMAP_INTERPOLATION_MODE_NEAREST_NEIGHBOR, None) };
                }
            } else {
                scene(c.target, &|p| p.all(&self.items, self.level, self.off))?;
            }
            let live = scene(c.target, &|p| {
                p.view(self.level, self.off);
                if let Some(s) = &self.now { p.stroke(s)?; }
                if let Some(t) = &self.typing { p.write(t, chrome)?; }
                Ok(())
            });
            scene(c.target, &|p| { p.view(1.0, (0.0, 0.0)); Ok(()) })?;
            live?;
            if chrome {
                hits = self.chrome(c, s)?;
            }
            Ok(())
        });
        self.layer = layer;
        if chrome {
            self.hits = hits;
        }
        if r.is_err() {
            session::quit();
        }
    }

    /// Buttons, colours and pen.
    fn chrome(&self, c: &Canvas, s: &Screen) -> windows::core::Result<Vec<D2D_RECT_F>> {
        let k = s.mon.scale as f32;
        if let Mode::Crop(_) = self.mode {
            return session::veil(c, s.mon.w, s.mon.h, self.crop.map(|d| d.area(s.mon.w, s.mon.h)), color(0.23, 0.51, 0.96, 1.0)).map(|_| Vec::new());
        }
        if self.mode == Mode::Zoom {
            return Ok(Vec::new());
        }
        let mut hits = Vec::new();
        if self.bar && self.now.is_none() {
            let items: Vec<(&str, bool)> = BAR.iter().enumerate().map(|(i, n)| (*n, match i {
                0..=4 => self.mode == Mode::Draw && self.shape == SHAPES[i],
                5 => self.mode == Mode::Type,
                6 => matches!(self.ink, Ink::Light(_)),
                7 => matches!(self.ink, Ink::Blur(_)),
                _ => false,
            })).collect();
            hits = session::bar(c, &s.mon, &items)?;
            let (side, gap) = (22.0 * k, 6.0 * k);
            let total = COLORS.len() as f32 * (side + gap) + gap;
            let (mut x, y) = ((s.mon.w as f32 - total) / 2.0, hits[0].bottom + 12.0 * k);
            c.fill(rect(x, y, total, side + gap * 2.0), 8.0 * k, color(0.09, 0.09, 0.11, 0.97))?;
            for (_, rgb) in COLORS {
                x += gap;
                let r = rect(x, y + gap, side, side);
                c.fill(r, 5.0 * k, session::tint(rgb, 1.0))?;
                let on = rgb == self.pen;
                c.frame(r, 5.0 * k, if on { 3.0 * k } else { 1.0 }, color(1.0, 1.0, 1.0, if on { 1.0 } else { 0.4 }))?;
                hits.push(r);
                x += side;
            }
        }
        if self.mode == Mode::Draw && session::hit(&hits, self.pos).is_none() {
            let (x, y) = (self.pos.0 as f32, self.pos.1 as f32);
            let tint = match self.ink { Ink::Full(c) => session::tint(c, 1.0), Ink::Light(c) => session::tint(c, 0.5), Ink::Blur(_) => color(0.5, 0.5, 0.5, 0.7) };
            let r = (self.width / 2.0).max(2.0);
            c.circle(x, y, r, tint)?;
            c.frame(rect(x - r - 1.0, y - r - 1.0, r * 2.0 + 2.0, r * 2.0 + 2.0), r + 1.0, 1.0, color(1.0, 1.0, 1.0, 0.7))?;
        }
        Ok(hits)
    }

    fn wheel(&mut self, n: i32, ctrl: bool) {
        match self.mode {
            Mode::Zoom => {
                self.goal = zoomed(self.goal, n);
                self.closing = false;
                if !self.animate {
                    self.level = self.goal;
                    self.follow();
                }
            }
            Mode::Type => {
                if let Some(t) = &mut self.typing {
                    self.font = (self.font * 1.1f32.powi(n)).clamp(12.0, 400.0);
                    t.size = self.font / self.level;
                }
            }
            Mode::Draw if ctrl => self.width = (self.width + n as f32).clamp(2.0, 40.0),
            _ => {}
        }
    }

    fn key(&mut self, k: VIRTUAL_KEY, ctrl: bool, shift: bool) -> bool {
        match k {
            VK_ESCAPE if matches!(self.mode, Mode::Type | Mode::Crop(_)) => self.back(),
            VK_ESCAPE => self.leave(),
            VK_UP | VK_DOWN => self.wheel(if k == VK_UP { 1 } else { -1 }, ctrl),
            _ if self.mode == Mode::Type => match k {
                VK_RETURN => if let Some(t) = &mut self.typing { t.text.push('\n') },
                VK_BACK => if let Some(t) = &mut self.typing { t.text.pop(); },
                _ => return false,
            },
            VK_SPACE => {
                let m = &self.screens[0].mon;
                unsafe { let _ = SetCursorPos(m.x + m.w / 2, m.y + m.h / 2); }
            }
            _ => match k.0 as u8 {
                c @ (b'W' | b'K') if ctrl => {
                    self.start_drawing();
                    self.put(Item::Sheet(c == b'W'));
                }
                b'Z' if ctrl => self.undo(),
                b @ (b'C' | b'S') if ctrl => {
                    let save = b == b'S';
                    if shift {
                        if !matches!(self.mode, Mode::Crop(_)) {
                            self.before = self.mode;
                        }
                        self.mode = Mode::Crop(save);
                        self.crop = None;
                    } else {
                        self.export(None, save);
                    }
                }
                _ if ctrl => return false,
                b'X' => self.set_blur(shift),
                b'E' => self.erase(),
                b'H' => self.bar = !self.bar,
                c => match color_of(c) {
                    Some(rgb) => self.set_color(rgb, shift),
                    None => return false,
                },
            },
        }
        true
    }

    fn typed(&mut self, u: u16) {
        let Some(t) = &mut self.typing else { return };
        let units: Vec<u16> = self.half.take().into_iter().chain([u]).collect();
        if (0xD800..0xDC00).contains(&u) {
            self.half = Some(u);
            return;
        }
        t.text.extend(char::decode_utf16(units).filter_map(Result::ok).filter(|c| !c.is_control()));
    }
}

/// One notch is a tenth more or less.
pub fn zoomed(level: f32, notches: i32) -> f32 {
    let l = level * 1.1f32.powi(notches);
    if l < 1.05 { 1.0 } else { l.min(MAX_LEVEL) }
}

fn held(k: VIRTUAL_KEY) -> bool {
    unsafe { GetKeyState(k.0 as i32) < 0 }
}

impl session::Scene for Board {
    fn screens(&self) -> &[Screen] {
        &self.screens
    }

    fn take_screens(&mut self) -> Vec<Screen> {
        self.layer = None; // made by the window that goes away
        std::mem::take(&mut self.screens)
    }

    fn tick(&self) -> u32 {
        if self.animate { 15 } else { 0 }
    }

    fn draw(&mut self, _: usize) {
        self.paint(true);
    }

    fn on(&mut self, _: usize, msg: u32, wp: WPARAM, lp: LPARAM) -> Option<LRESULT> {
        match msg {
            WM_TIMER => {
                if self.level == self.goal {
                    if self.closing {
                        session::quit();
                    }
                    return Some(LRESULT(0));
                }
                let step = if self.goal > self.level { 1.1 } else { 1.0 / 1.1 };
                let next = self.level * step;
                self.level = if (next - self.goal) * (self.level - self.goal) <= 0.0 { self.goal } else { next };
                self.follow();
            }
            WM_MOUSEMOVE => {
                let p = session::mouse(lp);
                if p == self.pos {
                    return Some(LRESULT(0));
                }
                self.pos = p;
                match self.mode {
                    Mode::Zoom => self.follow(),
                    Mode::Draw => {
                        let at = self.source(p);
                        if let Some(s) = &mut self.now {
                            s.add(at);
                        }
                    }
                    Mode::Crop(_) => if let Some(d) = &mut self.crop { d.drag(p, wp.0 & 4 != 0) },
                    Mode::Type => return Some(LRESULT(0)),
                }
            }
            WM_LBUTTONDOWN => {
                self.pos = session::mouse(lp);
                if let Some(b) = session::hit(&self.hits, self.pos) {
                    self.press(b);
                } else {
                    unsafe { SetCapture(self.screens[0].win.hwnd); }
                    match self.mode {
                        Mode::Zoom => self.start_drawing(),
                        Mode::Type => self.end_typing(),
                        Mode::Crop(_) => self.crop = Some(Drag::new(self.pos)),
                        Mode::Draw => {
                            let shape = match (wp.0 & 4 != 0, wp.0 & 8 != 0) { // Shift, Ctrl
                                (true, true) => Shape::Arrow,
                                (true, false) => Shape::Line,
                                (false, true) => Shape::Rect,
                                _ if held(VK_TAB) => Shape::Ellipse,
                                _ => self.shape,
                            };
                            self.now = Some(Stroke { shape, ink: self.ink, width: self.width / self.level, pts: vec![self.source(self.pos)] });
                        }
                    }
                }
            }
            WM_LBUTTONUP => {
                unsafe { let _ = ReleaseCapture(); }
                if let Some(s) = self.now.take().filter(|s| s.shape == Shape::Free || s.pts.len() > 1) {
                    self.put(Item::Stroke(s));
                }
                if let (Mode::Crop(save), Some(d)) = (self.mode, self.crop.take()) {
                    let m = &self.screens[0].mon;
                    let a = d.area(m.w, m.h);
                    self.mode = self.before;
                    if a.2 > 2 && a.3 > 2 {
                        self.export(Some(a), save);
                    }
                }
            }
            WM_RBUTTONUP => self.back(),
            WM_MOUSEWHEEL => self.wheel(session::wheel(wp), wp.0 & 8 != 0 || held(VK_CONTROL)),
            WM_KEYDOWN => {
                if !self.key(VIRTUAL_KEY(wp.0 as u16), held(VK_CONTROL), held(VK_SHIFT)) {
                    return Some(LRESULT(0));
                }
            }
            // On release: the letter itself must not be typed.
            WM_KEYUP if wp.0 == b'T' as usize && matches!(self.mode, Mode::Zoom | Mode::Draw) && !held(VK_CONTROL) => self.start_typing(held(VK_SHIFT)),
            WM_CHAR if self.mode == Mode::Type => self.typed(wp.0 as u16),
            WM_SETCURSOR => {
                let on_bar = session::hit(&self.hits, self.pos).is_some();
                return session::set_cursor(match self.mode {
                    _ if on_bar => Some(IDC_ARROW),
                    Mode::Zoom => Some(IDC_ARROW),
                    Mode::Draw => None,
                    Mode::Type => Some(IDC_IBEAM),
                    Mode::Crop(_) => Some(IDC_CROSS),
                });
            }
            _ => return None,
        }
        self.paint(true);
        Some(LRESULT(0))
    }
}

fn pictures() -> PathBuf {
    dirs::picture_dir().or_else(dirs::home_dir).unwrap_or_else(std::env::temp_dir).join("Toolityy")
}

/// Never replaces a file.
fn save_png(s: &Shot, dir: &Path) -> Result<PathBuf, String> {
    use std::io::Write;
    let fail = |e: std::io::Error| format!("L’image n’a pas été enregistrée : {e}");
    let rgb: Vec<u8> = s.bgra.chunks_exact(4).flat_map(|p| [p[2], p[1], p[0]]).collect();
    let mut png = std::io::Cursor::new(Vec::new());
    image::write_buffer_with_format(&mut png, &rgb, s.w as u32, s.h as u32, image::ExtendedColorType::Rgb8, image::ImageFormat::Png).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(dir).map_err(fail)?;
    let name = format!("Zoom {}", chrono::Local::now().format("%Y-%m-%d %H-%M-%S"));
    for i in 1..100 {
        let p = dir.join(if i == 1 { format!("{name}.png") } else { format!("{name} ({i}).png") });
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&p) {
            Ok(mut f) => return f.write_all(png.get_ref()).map(|_| p).map_err(fail),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(fail(e)),
        }
    }
    Err("L’image n’a pas été enregistrée.".into())
}

#[cfg(test)]
mod tests {
    use super::super::super::super::session::tests::*;
    use super::super::super::super::session::Scene;
    use super::*;
    use serde_json::json;

    fn board(draw: bool) -> Board {
        let s = Screen::new(monitor(900, 400), blank(900, 400)).unwrap();
        let mut b = Board::new(s, &json!({ "animate": false, "bar": false }), draw, None);
        b.pos = (0, 0);
        b.follow();
        b
    }

    fn mouse(b: &mut Board, m: u32, keys: usize, x: isize, y: isize) {
        b.on(0, m, WPARAM(keys), LPARAM(y << 16 | x));
    }

    fn pixel(b: &Board, x: usize, y: usize) -> [u8; 3] {
        let p = b.screens[0].win.pixels();
        let i = (y * 900 + x) * 4;
        [p[i + 2], p[i + 1], p[i]]
    }

    #[test]
    fn the_pointer_stays_on_the_same_pixel() {
        for (p, l) in [((0.0, 0.0), 2.0), ((300.0, 50.0), 4.0), ((899.0, 399.0), 1.25)] {
            let o = offset(p, l);
            assert!(((p.0 - o.0) * l - p.0).abs() < 0.01 && ((p.1 - o.1) * l - p.1).abs() < 0.01);
            assert!(o.0 >= 0.0 && o.0 + 900.0 / l <= 900.1);
        }
        assert_eq!((zoomed(1.0, -5), zoomed(31.0, 9)), (1.0, 32.0));
        assert!((zoomed(2.0, 1) - 2.2).abs() < 0.001);
    }

    #[test]
    fn draws_undoes_and_goes_back_step_by_step() {
        hidden_desktop(|| {
            let mut b = board(false);
            assert_eq!((b.level, b.mode), (2.0, Mode::Zoom));
            mouse(&mut b, WM_LBUTTONDOWN, 0, 0, 0); // first click: drawing
            mouse(&mut b, WM_LBUTTONUP, 0, 0, 0);
            assert_eq!((b.mode, b.items.len()), (Mode::Draw, 0));
            // A line with Shift, straight across.
            mouse(&mut b, WM_LBUTTONDOWN, 4, 100, 200);
            mouse(&mut b, WM_MOUSEMOVE, 4, 300, 200);
            assert_eq!(pixel(&b, 200, 200), [255, 0, 0]);
            mouse(&mut b, WM_LBUTTONUP, 4, 300, 200);
            let Item::Stroke(s) = &b.items[0] else { panic!() };
            assert_eq!((s.shape, s.width, s.pts.clone()), (Shape::Line, 2.5, vec![(50.0, 100.0), (150.0, 100.0)]));
            assert_eq!(pixel(&b, 200, 200), [255, 0, 0]);
            b.undo();
            b.paint(true);
            assert_eq!(pixel(&b, 200, 200), [255, 255, 255]);
            // A black sheet, then right click back to the zoom, then Escape.
            assert!(b.key(VIRTUAL_KEY(b'K' as u16), true, false));
            b.paint(true);
            assert_eq!(pixel(&b, 500, 300), [0, 0, 0]);
            mouse(&mut b, WM_RBUTTONUP, 0, 0, 0);
            assert_eq!(b.mode, Mode::Zoom);
        });
    }

    #[test]
    fn types_text_and_keeps_letters_out_of_the_colours() {
        hidden_desktop(|| {
            let mut b = board(true);
            b.pos = (100, 200);
            b.start_typing(false);
            assert!(!b.key(VIRTUAL_KEY(b'G' as u16), false, false));
            for u in "Aé😀\u{8}".encode_utf16() {
                b.on(0, WM_CHAR, WPARAM(u as usize), LPARAM(0));
            }
            assert_eq!(b.typing.as_ref().unwrap().text, "Aé😀");
            b.key(VK_BACK, false, false);
            b.key(VK_RETURN, false, false);
            b.typed(b'z' as u16);
            b.key(VK_ESCAPE, false, false);
            assert_eq!(b.mode, Mode::Draw);
            assert!(matches!(&b.items[0], Item::Text(t) if t.text == "Aé\nz" && t.color == (255, 0, 0)));
            b.paint(true);
            assert!(b.screens[0].win.pixels().chunks(4).any(|p| p[2] > 200 && p[0] < 40));
        });
    }

    #[test]
    fn marker_is_see_through_and_blur_covers() {
        hidden_desktop(|| {
            let mut b = board(true);
            b.key(VIRTUAL_KEY(b'Y' as u16), false, true);
            mouse(&mut b, WM_LBUTTONDOWN, 8, 100, 100);
            mouse(&mut b, WM_MOUSEMOVE, 8, 300, 300);
            mouse(&mut b, WM_LBUTTONUP, 8, 300, 300);
            let p = pixel(&b, 200, 200);
            assert!(p[0] == 255 && (120..=135).contains(&p[2]), "{p:?}");
            b.key(VIRTUAL_KEY(b'X' as u16), false, true);
            assert_eq!(b.ink, Ink::Blur(true));
            mouse(&mut b, WM_LBUTTONDOWN, 0, 500, 100);
            mouse(&mut b, WM_LBUTTONUP, 0, 500, 100);
            mouse(&mut b, WM_MOUSEMOVE, 0, 20, 20); // the pen no longer covers it
            assert_eq!(pixel(&b, 500, 100), [255, 255, 255]);
        });
    }

    #[test]
    fn saving_never_replaces_a_picture() {
        let dir = std::env::temp_dir().join(format!("toolityy-zoom-{}", std::process::id()));
        let mut s = blank(3, 2);
        s.bgra[..3].copy_from_slice(&[1, 2, 3]);
        let (a, b) = (save_png(&s, &dir).unwrap(), save_png(&s, &dir).unwrap());
        assert_ne!(a, b);
        let img = image::open(&a).unwrap().to_rgb8();
        assert_eq!((img.dimensions(), img.get_pixel(0, 0).0), ((3, 2), [3, 2, 1]));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_buttons_work() {
        hidden_desktop(|| {
            let s = Screen::new(monitor(1400, 500), blank(1400, 500)).unwrap();
            let mut b = Board::new(s, &json!({ "animate": false }), true, None);
            b.paint(true);
            assert_eq!(b.hits.len(), BAR.len() + COLORS.len());
            let at = |r: D2D_RECT_F| ((r.left + 3.0) as isize, (r.top + 3.0) as isize);
            let (arrow, blue, light) = (at(b.hits[4]), at(b.hits[15]), at(b.hits[6]));
            for p in [arrow, light, blue] {
                mouse(&mut b, WM_LBUTTONDOWN, 0, p.0, p.1);
                mouse(&mut b, WM_LBUTTONUP, 0, p.0, p.1);
            }
            assert_eq!((b.shape, b.ink, b.items.len()), (Shape::Arrow, Ink::Light((0, 0, 255)), 0));
        });
    }
}
