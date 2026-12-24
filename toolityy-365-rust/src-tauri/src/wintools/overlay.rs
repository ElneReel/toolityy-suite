//! Transparent windows drawn over everything, with Direct2D.
//!
//! An Overlay belongs to the thread that created it, which must pump messages.

use std::collections::HashMap;
use std::cell::RefCell;
use windows::core::{w, Interface, Result, HSTRING, PCWSTR};
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Direct2D::Common::*;
use windows::Win32::Graphics::Direct2D::*;
use windows::Win32::Graphics::DirectWrite::*;
use windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM;
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::*;

const CLASS: PCWSTR = w!("ToolityySuiteOverlay");

/// Answer Some to handle a message.
pub type Handler = Box<dyn FnMut(HWND, u32, WPARAM, LPARAM) -> Option<LRESULT>>;
thread_local!(static HANDLERS: RefCell<HashMap<isize, Handler>> = RefCell::new(HashMap::new()));

unsafe extern "system" fn proc_(h: HWND, m: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    let key = h.0 as isize;
    // Taken out while it runs: a handler may create or destroy overlays.
    let taken = HANDLERS.try_with(|c| c.borrow_mut().remove(&key)).ok().flatten();
    if let Some(mut f) = taken {
        let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| f(h, m, wp, lp))).unwrap_or(None);
        if m != WM_NCDESTROY && IsWindow(Some(h)).as_bool() {
            HANDLERS.with(|c| { c.borrow_mut().entry(key).or_insert(f); });
        }
        if let Some(r) = r {
            return r;
        }
    }
    DefWindowProcW(h, m, wp, lp)
}

pub struct Overlay {
    pub hwnd: HWND,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    dc: HDC,
    bmp: HBITMAP,
    old: HGDIOBJ,
    target: ID2D1DCRenderTarget,
    text: IDWriteFactory,
}

/// Red, green, blue, opacity: 0 to 1.
pub fn color(r: f32, g: f32, b: f32, a: f32) -> D2D1_COLOR_F {
    D2D1_COLOR_F { r, g, b, a }
}

pub fn rect(l: f32, t: f32, w: f32, h: f32) -> D2D_RECT_F {
    D2D_RECT_F { left: l, top: t, right: l + w, bottom: t + h }
}

impl Overlay {
    /// `interactive` false lets clicks through and never takes the focus. Starts hidden.
    pub fn new(x: i32, y: i32, w: i32, h: i32, interactive: bool) -> Result<Overlay> {
        unsafe {
            let module = GetModuleHandleW(None)?;
            let class = WNDCLASSW { lpfnWndProc: Some(proc_), hInstance: module.into(), lpszClassName: CLASS, hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(), ..Default::default() };
            RegisterClassW(&class);
            let mut ex = WS_EX_LAYERED | WS_EX_TOPMOST | WS_EX_TOOLWINDOW;
            if !interactive {
                ex |= WS_EX_TRANSPARENT | WS_EX_NOACTIVATE;
            }
            let hwnd = CreateWindowExW(ex, CLASS, w!(""), WS_POPUP, x, y, w.max(1), h.max(1), None, None, Some(module.into()), None)?;
            let built = (|| {
                let factory: ID2D1Factory = D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, None)?;
                let target = factory.CreateDCRenderTarget(&D2D1_RENDER_TARGET_PROPERTIES {
                    r#type: D2D1_RENDER_TARGET_TYPE_DEFAULT,
                    pixelFormat: D2D1_PIXEL_FORMAT { format: DXGI_FORMAT_B8G8R8A8_UNORM, alphaMode: D2D1_ALPHA_MODE_PREMULTIPLIED },
                    dpiX: 96.0,
                    dpiY: 96.0,
                    ..Default::default()
                })?;
                target.SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE);
                let text: IDWriteFactory = DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED)?;
                let dc = CreateCompatibleDC(None);
                let bmp = match surface(dc, w.max(1), h.max(1)) {
                    Ok(b) => b,
                    Err(e) => { let _ = DeleteDC(dc); return Err(e); }
                };
                let old = SelectObject(dc, bmp.into());
                Ok(Overlay { hwnd, x, y, w: w.max(1), h: h.max(1), dc, bmp, old, target, text })
            })();
            if built.is_err() {
                let _ = DestroyWindow(hwnd);
            }
            built
        }
    }

    /// Mouse and keyboard messages of this window.
    pub fn on_message(&self, f: impl FnMut(HWND, u32, WPARAM, LPARAM) -> Option<LRESULT> + 'static) {
        HANDLERS.with(|c| { c.borrow_mut().insert(self.hwnd.0 as isize, Box::new(f)); });
    }

    pub fn size(&self) -> (i32, i32) {
        (self.w, self.h)
    }

    /// New place, and size when it differs. Draw again afterwards.
    pub fn place(&mut self, x: i32, y: i32, w: i32, h: i32) -> Result<()> {
        let (w, h) = (w.max(1), h.max(1));
        (self.x, self.y) = (x, y);
        unsafe {
            if (w, h) != (self.w, self.h) {
                let bmp = surface(self.dc, w, h)?;
                SelectObject(self.dc, bmp.into());
                let _ = DeleteObject(self.bmp.into());
                (self.bmp, self.w, self.h) = (bmp, w, h);
            }
            SetWindowPos(self.hwnd, Some(HWND_TOPMOST), x, y, w, h, SWP_NOACTIVATE)
        }
    }

    /// Clears, draws and shows the result. Coordinates start at the top left, in pixels.
    pub fn draw(&self, f: impl FnOnce(&Canvas) -> Result<()>) -> Result<()> {
        unsafe {
            let all = RECT { left: 0, top: 0, right: self.w, bottom: self.h };
            self.target.BindDC(self.dc, &all)?;
            self.target.BeginDraw();
            self.target.Clear(Some(&color(0.0, 0.0, 0.0, 0.0)));
            let drawn = f(&Canvas { target: &self.target, text: &self.text });
            self.target.EndDraw(None, None)?;
            drawn?;
            let blend = BLENDFUNCTION { BlendOp: AC_SRC_OVER as u8, BlendFlags: 0, SourceConstantAlpha: 255, AlphaFormat: AC_SRC_ALPHA as u8 };
            let (pos, size, from) = (POINT { x: self.x, y: self.y }, SIZE { cx: self.w, cy: self.h }, POINT::default());
            UpdateLayeredWindow(self.hwnd, None, Some(&pos), Some(&size), Some(self.dc), Some(&from), COLORREF(0), Some(&blend), ULW_ALPHA)
        }
    }

    pub fn show(&self, on: bool) {
        unsafe { let _ = ShowWindow(self.hwnd, if on { SW_SHOWNOACTIVATE } else { SW_HIDE }); }
    }

    /// Gives the keyboard to an interactive overlay.
    pub fn focus(&self) {
        unsafe {
            let _ = ShowWindow(self.hwnd, SW_SHOW);
            let _ = SetForegroundWindow(self.hwnd);
        }
    }

    /// Hides this window from screenshots, including ours.
    pub fn hide_from_capture(&self) {
        unsafe { let _ = SetWindowDisplayAffinity(self.hwnd, WDA_EXCLUDEFROMCAPTURE); }
    }

    /// What was drawn last (premultiplied BGRA), for tests.
    pub fn pixels(&self) -> Vec<u8> {
        let mut out = vec![0u8; (self.w * self.h * 4) as usize];
        let mut info = BITMAPINFO::default();
        info.bmiHeader = header(self.w, self.h);
        unsafe {
            let _ = GdiFlush();
            SelectObject(self.dc, self.old);
            GetDIBits(self.dc, self.bmp, 0, self.h as u32, Some(out.as_mut_ptr() as *mut _), &mut info, DIB_RGB_COLORS);
            SelectObject(self.dc, self.bmp.into());
        }
        out
    }
}

impl Drop for Overlay {
    fn drop(&mut self) {
        unsafe {
            let _ = DestroyWindow(self.hwnd);
            let _ = HANDLERS.try_with(|c| c.borrow_mut().remove(&(self.hwnd.0 as isize)));
            SelectObject(self.dc, self.old);
            let _ = DeleteObject(self.bmp.into());
            let _ = DeleteDC(self.dc);
        }
    }
}

fn header(w: i32, h: i32) -> BITMAPINFOHEADER {
    BITMAPINFOHEADER { biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32, biWidth: w, biHeight: -h, biPlanes: 1, biBitCount: 32, biCompression: BI_RGB.0, ..Default::default() }
}

unsafe fn surface(dc: HDC, w: i32, h: i32) -> Result<HBITMAP> {
    let mut info = BITMAPINFO::default();
    info.bmiHeader = header(w, h);
    let mut bits = std::ptr::null_mut();
    CreateDIBSection(Some(dc), &info, DIB_RGB_COLORS, &mut bits, None, 0)
}

/// Drawing helpers; `target` gives everything Direct2D can do.
pub struct Canvas<'a> {
    pub target: &'a ID2D1DCRenderTarget,
    pub text: &'a IDWriteFactory,
}

impl Canvas<'_> {
    pub fn brush(&self, c: D2D1_COLOR_F) -> Result<ID2D1Brush> {
        unsafe { self.target.CreateSolidColorBrush(&c, None)?.cast() }
    }

    pub fn fill(&self, r: D2D_RECT_F, radius: f32, c: D2D1_COLOR_F) -> Result<()> {
        let b = self.brush(c)?;
        unsafe { self.target.FillRoundedRectangle(&D2D1_ROUNDED_RECT { rect: r, radiusX: radius, radiusY: radius }, &b) };
        Ok(())
    }

    pub fn frame(&self, r: D2D_RECT_F, radius: f32, width: f32, c: D2D1_COLOR_F) -> Result<()> {
        let b = self.brush(c)?;
        unsafe { self.target.DrawRoundedRectangle(&D2D1_ROUNDED_RECT { rect: r, radiusX: radius, radiusY: radius }, &b, width, None) };
        Ok(())
    }

    pub fn line(&self, x1: f32, y1: f32, x2: f32, y2: f32, width: f32, c: D2D1_COLOR_F) -> Result<()> {
        let b = self.brush(c)?;
        unsafe { self.target.DrawLine(windows_numerics::Vector2 { X: x1, Y: y1 }, windows_numerics::Vector2 { X: x2, Y: y2 }, &b, width, None) };
        Ok(())
    }

    pub fn circle(&self, x: f32, y: f32, radius: f32, c: D2D1_COLOR_F) -> Result<()> {
        let b = self.brush(c)?;
        unsafe { self.target.FillEllipse(&D2D1_ELLIPSE { point: windows_numerics::Vector2 { X: x, Y: y }, radiusX: radius, radiusY: radius }, &b) };
        Ok(())
    }

    fn format(&self, size: f32, bold: bool, centered: bool) -> Result<IDWriteTextFormat> {
        unsafe {
            let f = self.text.CreateTextFormat(w!("Segoe UI"), None, if bold { DWRITE_FONT_WEIGHT_SEMI_BOLD } else { DWRITE_FONT_WEIGHT_NORMAL }, DWRITE_FONT_STYLE_NORMAL, DWRITE_FONT_STRETCH_NORMAL, size, w!("fr-FR"))?;
            if centered {
                f.SetTextAlignment(DWRITE_TEXT_ALIGNMENT_CENTER)?;
                f.SetParagraphAlignment(DWRITE_PARAGRAPH_ALIGNMENT_CENTER)?;
            }
            Ok(f)
        }
    }

    pub fn label(&self, s: &str, r: D2D_RECT_F, size: f32, bold: bool, centered: bool, c: D2D1_COLOR_F) -> Result<()> {
        let (b, f) = (self.brush(c)?, self.format(size, bold, centered)?);
        unsafe { self.target.DrawText(&HSTRING::from(s), &f, &r, &b, D2D1_DRAW_TEXT_OPTIONS_ENABLE_COLOR_FONT, DWRITE_MEASURING_MODE_NATURAL) };
        Ok(())
    }

    /// Width and height of a text on one line.
    pub fn measure(&self, s: &str, size: f32, bold: bool) -> Result<(f32, f32)> {
        let f = self.format(size, bold, false)?;
        unsafe {
            let l = self.text.CreateTextLayout(&HSTRING::from(s), &f, 10_000.0, 1_000.0)?;
            let mut m = DWRITE_TEXT_METRICS::default();
            l.GetMetrics(&mut m)?;
            Ok((m.widthIncludingTrailingWhitespace, m.height))
        }
    }

    /// Draws a screenshot, stretched to the rectangle.
    pub fn image(&self, s: &super::screen::Shot, to: D2D_RECT_F, smooth: bool) -> Result<()> {
        unsafe {
            let p = D2D1_BITMAP_PROPERTIES { pixelFormat: D2D1_PIXEL_FORMAT { format: DXGI_FORMAT_B8G8R8A8_UNORM, alphaMode: D2D1_ALPHA_MODE_PREMULTIPLIED }, dpiX: 96.0, dpiY: 96.0 };
            let b = self.target.CreateBitmap(D2D_SIZE_U { width: s.w as u32, height: s.h as u32 }, Some(s.bgra.as_ptr() as *const _), s.w as u32 * 4, &p)?;
            self.target.DrawBitmap(&b, Some(&to), 1.0, if smooth { D2D1_BITMAP_INTERPOLATION_MODE_LINEAR } else { D2D1_BITMAP_INTERPOLATION_MODE_NEAREST_NEIGHBOR }, None);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Never shown: only the drawing surface is checked.
    #[test]
    fn draws_and_resizes() {
        let mut o = Overlay::new(0, 0, 40, 20, false).unwrap();
        o.draw(|c| c.fill(rect(0.0, 0.0, 10.0, 20.0), 0.0, color(1.0, 0.0, 0.0, 1.0))).unwrap();
        let p = o.pixels();
        let at = |p: &[u8], w: usize, x: usize, y: usize| p[(y * w + x) * 4..][..4].to_vec();
        assert_eq!(at(&p, 40, 5, 10), [0, 0, 255, 255]);
        assert_eq!(at(&p, 40, 30, 10), [0, 0, 0, 0]);
        o.place(0, 0, 60, 30).unwrap();
        assert_eq!(o.size(), (60, 30));
        o.draw(|c| {
            assert!(c.measure("Toolityy", 20.0, true)?.0 > 40.0);
            c.label("Toolityy", rect(0.0, 0.0, 60.0, 30.0), 12.0, true, true, color(1.0, 1.0, 1.0, 1.0))
        }).unwrap();
        assert!(o.pixels().iter().any(|b| *b > 100));
        assert!(!unsafe { IsWindowVisible(o.hwnd) }.as_bool());
    }
}
