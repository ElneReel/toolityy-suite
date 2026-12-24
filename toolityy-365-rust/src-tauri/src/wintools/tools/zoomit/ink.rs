//! What can be drawn over the screen. Everything is kept in screen pixels before the zoom,
//! so that a drawing stays sharp at any zoom.

use super::super::super::overlay::color;
use super::super::super::screen::Shot;
use super::super::super::session;
use windows::core::{w, Interface, Result, HSTRING};
use windows::Win32::Graphics::Direct2D::Common::*;
use windows::Win32::Graphics::Direct2D::*;
use windows::Win32::Graphics::DirectWrite::*;
use windows_numerics::{Matrix3x2, Vector2};

pub type P = (f32, f32);

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Shape {
    Free,
    Line,
    Rect,
    Ellipse,
    Arrow,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Ink {
    Full((u8, u8, u8)),
    /// See-through marker.
    Light((u8, u8, u8)),
    /// Hides what is under it; true for the stronger one.
    Blur(bool),
}

#[derive(Debug, Clone, PartialEq)]
pub struct Stroke {
    pub shape: Shape,
    pub ink: Ink,
    pub width: f32,
    /// Two points, except for a free line.
    pub pts: Vec<P>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Text {
    pub at: P,
    pub text: String,
    pub size: f32,
    pub color: (u8, u8, u8),
    /// The text grows to the left.
    pub right: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Item {
    Stroke(Stroke),
    Text(Text),
    /// White (true) or black sheet over the screen.
    Sheet(bool),
}

impl Stroke {
    pub fn add(&mut self, p: P) {
        if self.shape == Shape::Free {
            if self.pts.last() != Some(&p) {
                self.pts.push(p);
            }
        } else {
            self.pts.truncate(1);
            self.pts.push(p);
        }
    }

    /// Two corners of the arrow head, and where the line stops.
    pub fn head(&self) -> Option<(P, P, P)> {
        let (a, b) = (*self.pts.first()?, *self.pts.last()?);
        let (dx, dy) = (b.0 - a.0, b.1 - a.1);
        let len = dx.hypot(dy);
        if len < 1.0 {
            return None;
        }
        let long = (self.width * 5.0).max(12.0).min(len);
        let half = long * 0.45;
        let (ux, uy) = (dx / len, dy / len);
        let base = (b.0 - ux * long, b.1 - uy * long);
        Some(((base.0 - uy * half, base.1 + ux * half), (base.0 + uy * half, base.1 - ux * half), base))
    }
}

/// Small pictures of the screen, stretched to blur it: normal and strong.
pub struct Blurs(pub [Option<Shot>; 2]);

const BLUR: [u32; 2] = [10, 24];

impl Blurs {
    pub fn ready(&mut self, strong: bool, s: &Shot) {
        let i = strong as usize;
        if self.0[i].is_none() {
            let img = image::RgbaImage::from_raw(s.w as u32, s.h as u32, s.bgra.clone()).expect("complete picture");
            let (w, h) = ((s.w as u32).div_ceil(BLUR[i]).max(1), (s.h as u32).div_ceil(BLUR[i]).max(1));
            let small = image::imageops::thumbnail(&img, w, h);
            self.0[i] = Some(Shot { w: w as i32, h: h as i32, bgra: small.into_raw() });
        }
    }
}

/// What painting needs besides the items.
pub struct Scene<'a> {
    pub rt: &'a ID2D1RenderTarget,
    pub text: &'a IDWriteFactory,
    pub picture: &'a ID2D1Bitmap,
    pub size: (f32, f32),
    pub blurs: &'a Blurs,
    pub smooth: bool,
}

fn v(p: P) -> Vector2 {
    Vector2 { X: p.0, Y: p.1 }
}

pub fn text_format(f: &IDWriteFactory, size: f32) -> Result<IDWriteTextFormat> {
    unsafe {
        let t = f.CreateTextFormat(w!("Segoe UI"), None, DWRITE_FONT_WEIGHT_SEMI_BOLD, DWRITE_FONT_STYLE_NORMAL, DWRITE_FONT_STRETCH_NORMAL, size, w!("fr-FR"))?;
        t.SetWordWrapping(DWRITE_WORD_WRAPPING_NO_WRAP)?;
        Ok(t)
    }
}

impl Scene<'_> {
    /// The screen and the drawings. `level` and `off`: zoom and first visible pixel.
    pub fn all(&self, items: &[Item], level: f32, off: P) -> Result<()> {
        unsafe {
            self.view(level, off);
            let from = items.iter().rposition(|i| matches!(i, Item::Sheet(_)));
            let full = D2D_RECT_F { left: 0.0, top: 0.0, right: self.size.0, bottom: self.size.1 };
            match from.map(|i| &items[i]) {
                Some(Item::Sheet(white)) => {
                    let c = if *white { 1.0 } else { 0.0 };
                    self.rt.FillRectangle(&full, &self.brush(color(c, c, c, 1.0))?);
                }
                _ => {
                    let mode = if self.smooth && level > 1.0 { D2D1_BITMAP_INTERPOLATION_MODE_LINEAR } else { D2D1_BITMAP_INTERPOLATION_MODE_NEAREST_NEIGHBOR };
                    self.rt.DrawBitmap(self.picture, Some(&full), 1.0, mode, None);
                }
            }
            for i in &items[from.map(|i| i + 1).unwrap_or(0)..] {
                match i {
                    Item::Stroke(s) => self.stroke(s)?,
                    Item::Text(t) => self.write(t, false)?,
                    Item::Sheet(_) => {}
                }
            }
        }
        Ok(())
    }

    pub fn view(&self, level: f32, off: P) {
        unsafe { self.rt.SetTransform(&Matrix3x2 { M11: level, M12: 0.0, M21: 0.0, M22: level, M31: -off.0 * level, M32: -off.1 * level }) }
    }

    fn brush(&self, c: D2D1_COLOR_F) -> Result<ID2D1Brush> {
        unsafe { self.rt.CreateSolidColorBrush(&c, None)?.cast() }
    }

    fn ink(&self, i: Ink) -> Result<ID2D1Brush> {
        match i {
            Ink::Full(c) => self.brush(session::tint(c, 1.0)),
            Ink::Light(c) => self.brush(session::tint(c, 0.5)),
            Ink::Blur(strong) => {
                let Some(s) = &self.blurs.0[strong as usize] else { return self.brush(color(0.5, 0.5, 0.5, 1.0)) };
                let p = D2D1_BITMAP_PROPERTIES { pixelFormat: unsafe { self.picture.GetPixelFormat() }, dpiX: 96.0, dpiY: 96.0 };
                let (kx, ky) = (self.size.0 / s.w as f32, self.size.1 / s.h as f32);
                unsafe {
                    let b = self.rt.CreateBitmap(D2D_SIZE_U { width: s.w as u32, height: s.h as u32 }, Some(s.bgra.as_ptr() as *const _), s.w as u32 * 4, &p)?;
                    let look = D2D1_BITMAP_BRUSH_PROPERTIES { extendModeX: D2D1_EXTEND_MODE_CLAMP, extendModeY: D2D1_EXTEND_MODE_CLAMP, interpolationMode: D2D1_BITMAP_INTERPOLATION_MODE_LINEAR };
                    let place = D2D1_BRUSH_PROPERTIES { opacity: 1.0, transform: Matrix3x2 { M11: kx, M12: 0.0, M21: 0.0, M22: ky, M31: 0.0, M32: 0.0 } };
                    self.rt.CreateBitmapBrush(&b, Some(&look), Some(&place))?.cast()
                }
            }
        }
    }

    pub fn stroke(&self, s: &Stroke) -> Result<()> {
        let (Some(a), Some(b)) = (s.pts.first().copied(), s.pts.last().copied()) else { return Ok(()) };
        let ink = self.ink(s.ink)?;
        unsafe {
            let f = self.rt.GetFactory()?;
            let round = f.CreateStrokeStyle(&D2D1_STROKE_STYLE_PROPERTIES { startCap: D2D1_CAP_STYLE_ROUND, endCap: D2D1_CAP_STYLE_ROUND, dashCap: D2D1_CAP_STYLE_ROUND, lineJoin: D2D1_LINE_JOIN_ROUND, miterLimit: 10.0, dashStyle: D2D1_DASH_STYLE_SOLID, dashOffset: 0.0 }, None)?;
            let r = D2D_RECT_F { left: a.0.min(b.0), top: a.1.min(b.1), right: a.0.max(b.0), bottom: a.1.max(b.1) };
            // The marker and the blur fill a box: it is what one wants to highlight or hide.
            let solid = !matches!(s.ink, Ink::Full(_));
            let lines = |pts: &[P], closed: bool| -> Result<ID2D1PathGeometry> {
                let g = f.CreatePathGeometry()?;
                let sink = g.Open()?;
                sink.BeginFigure(v(pts[0]), if closed { D2D1_FIGURE_BEGIN_FILLED } else { D2D1_FIGURE_BEGIN_HOLLOW });
                sink.AddLines(&pts[1..].iter().map(|p| v(*p)).collect::<Vec<_>>());
                sink.EndFigure(if closed { D2D1_FIGURE_END_CLOSED } else { D2D1_FIGURE_END_OPEN });
                sink.Close()?;
                Ok(g)
            };
            match s.shape {
                Shape::Free if s.pts.len() < 2 => self.rt.FillEllipse(&D2D1_ELLIPSE { point: v(a), radiusX: s.width / 2.0, radiusY: s.width / 2.0 }, &ink),
                // One geometry: a see-through line does not get darker where it crosses itself.
                Shape::Free => self.rt.DrawGeometry(&lines(&s.pts, false)?, &ink, s.width, &round),
                Shape::Line => self.rt.DrawLine(v(a), v(b), &ink, s.width, &round),
                Shape::Rect if solid => self.rt.FillRectangle(&r, &ink),
                Shape::Rect => self.rt.DrawRectangle(&r, &ink, s.width, &round),
                Shape::Ellipse => {
                    let e = D2D1_ELLIPSE { point: v(((a.0 + b.0) / 2.0, (a.1 + b.1) / 2.0)), radiusX: (r.right - r.left) / 2.0, radiusY: (r.bottom - r.top) / 2.0 };
                    if solid { self.rt.FillEllipse(&e, &ink) } else { self.rt.DrawEllipse(&e, &ink, s.width, &round) }
                }
                Shape::Arrow => {
                    let Some((h1, h2, base)) = s.head() else { return Ok(()) };
                    self.rt.DrawLine(v(a), v(base), &ink, s.width, None);
                    self.rt.FillGeometry(&lines(&[h1, b, h2], true)?, &ink, None);
                }
            }
        }
        Ok(())
    }

    /// `caret`: the text is being typed.
    pub fn write(&self, t: &Text, caret: bool) -> Result<()> {
        let ink = self.brush(session::tint(t.color, 1.0))?;
        let format = text_format(self.text, t.size)?;
        let mut y = t.at.1;
        for line in t.text.split('\n') {
            unsafe {
                let l = self.text.CreateTextLayout(&HSTRING::from(line), &format, 100_000.0, 10_000.0)?;
                let mut m = DWRITE_TEXT_METRICS::default();
                l.GetMetrics(&mut m)?;
                let x = if t.right { t.at.0 - m.widthIncludingTrailingWhitespace } else { t.at.0 };
                self.rt.DrawTextLayout(v((x, y)), &l, &ink, D2D1_DRAW_TEXT_OPTIONS_ENABLE_COLOR_FONT);
                if caret && y + m.height * 1.5 > t.at.1 + m.height * t.text.split('\n').count() as f32 {
                    let end = if t.right { t.at.0 } else { x + m.widthIncludingTrailingWhitespace };
                    self.rt.FillRectangle(&D2D_RECT_F { left: end + 1.0, top: y + m.height * 0.1, right: end + 1.0 + t.size / 14.0, bottom: y + m.height * 0.9 }, &ink);
                }
                y += m.height;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stroke(shape: Shape) -> Stroke {
        Stroke { shape, ink: Ink::Full((255, 0, 0)), width: 4.0, pts: vec![(0.0, 0.0)] }
    }

    #[test]
    fn a_shape_has_two_points_and_a_free_line_all_of_them() {
        let (mut l, mut f) = (stroke(Shape::Line), stroke(Shape::Free));
        for p in [(1.0, 1.0), (1.0, 1.0), (2.0, 0.0)] {
            l.add(p);
            f.add(p);
        }
        assert_eq!(l.pts, [(0.0, 0.0), (2.0, 0.0)]);
        assert_eq!(f.pts.len(), 3);
    }

    #[test]
    fn arrow_head_points_to_the_end() {
        let mut a = stroke(Shape::Arrow);
        assert!(a.head().is_none());
        a.add((100.0, 0.0));
        let (h1, h2, base) = a.head().unwrap();
        assert_eq!((base, h1.0, h2.0), ((80.0, 0.0), 80.0, 80.0));
        assert_eq!((h1.1, h2.1), (9.0, -9.0));
    }

    #[test]
    fn blur_hides_details() {
        let mut s = super::super::super::super::session::tests::blank(100, 50);
        for i in (0..100 * 50).step_by(2) {
            s.bgra[i * 4..i * 4 + 3].fill(0);
        }
        let mut b = Blurs([None, None]);
        b.ready(false, &s);
        let small = b.0[0].as_ref().unwrap();
        assert_eq!((small.w, small.h), (10, 5));
        assert!(small.bgra.chunks(4).all(|p| (100..=155).contains(&p[0])));
    }
}
