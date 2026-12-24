//! Screens and screenshots, in real pixels.

use windows::Win32::Foundation::{LPARAM, RECT};
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Monitor {
    /// "\\.\DISPLAY1"
    pub name: String,
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    /// Without the taskbar: left, top, right, bottom.
    pub work: (i32, i32, i32, i32),
    /// 1.0 = 100 %.
    pub scale: f64,
    pub primary: bool,
}

/// Main screen first.
pub fn monitors() -> Vec<Monitor> {
    unsafe extern "system" fn each(m: HMONITOR, _: HDC, _: *mut RECT, out: LPARAM) -> windows::core::BOOL {
        let out = &mut *(out.0 as *mut Vec<Monitor>);
        let mut i = MONITORINFOEXW::default();
        i.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
        if GetMonitorInfoW(m, &mut i as *mut _ as *mut MONITORINFO).as_bool() {
            let (r, k) = (i.monitorInfo.rcMonitor, i.monitorInfo.rcWork);
            let (mut dx, mut dy) = (96, 96);
            let _ = GetDpiForMonitor(m, MDT_EFFECTIVE_DPI, &mut dx, &mut dy);
            let end = i.szDevice.iter().position(|c| *c == 0).unwrap_or(i.szDevice.len());
            out.push(Monitor {
                name: String::from_utf16_lossy(&i.szDevice[..end]),
                x: r.left, y: r.top, w: r.right - r.left, h: r.bottom - r.top,
                work: (k.left, k.top, k.right, k.bottom),
                scale: dx as f64 / 96.0,
                primary: i.monitorInfo.dwFlags & 1 != 0,
            });
        }
        true.into()
    }
    let mut out: Vec<Monitor> = Vec::new();
    unsafe { let _ = EnumDisplayMonitors(None, None, Some(each), LPARAM(&mut out as *mut _ as isize)); }
    out.sort_by_key(|m| !m.primary);
    out
}

pub fn monitor_at(x: i32, y: i32) -> Option<Monitor> {
    let all = monitors();
    all.iter().find(|m| x >= m.x && x < m.x + m.w && y >= m.y && y < m.y + m.h).or(all.first()).cloned()
}

pub struct Shot {
    pub w: i32,
    pub h: i32,
    /// Blue, green, red, 255; first line on top.
    pub bgra: Vec<u8>,
}

impl Shot {
    pub fn rgb(&self, x: i32, y: i32) -> Option<(u8, u8, u8)> {
        if x < 0 || y < 0 || x >= self.w || y >= self.h {
            return None;
        }
        let i = ((y * self.w + x) * 4) as usize;
        Some((self.bgra[i + 2], self.bgra[i + 1], self.bgra[i]))
    }
}

/// Copies a part of the screen.
pub fn capture(x: i32, y: i32, w: i32, h: i32) -> Result<Shot, String> {
    if w <= 0 || h <= 0 || w > 32_000 || h > 32_000 {
        return Err("Zone d’écran vide ou trop grande.".into());
    }
    unsafe {
        let screen = GetDC(None);
        let mem = CreateCompatibleDC(Some(screen));
        let bmp = CreateCompatibleBitmap(screen, w, h);
        let old = SelectObject(mem, bmp.into());
        let copied = BitBlt(mem, 0, 0, w, h, Some(screen), x, y, SRCCOPY | CAPTUREBLT);
        SelectObject(mem, old);
        let mut info = BITMAPINFO::default();
        info.bmiHeader = BITMAPINFOHEADER { biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32, biWidth: w, biHeight: -h, biPlanes: 1, biBitCount: 32, biCompression: BI_RGB.0, ..Default::default() };
        let mut bgra = vec![0u8; (w * h * 4) as usize];
        let lines = GetDIBits(mem, bmp, 0, h as u32, Some(bgra.as_mut_ptr() as *mut _), &mut info, DIB_RGB_COLORS);
        let _ = DeleteObject(bmp.into());
        let _ = DeleteDC(mem);
        ReleaseDC(None, screen);
        if copied.is_err() || lines != h {
            return Err("La copie de l’écran a échoué.".into());
        }
        bgra.iter_mut().skip(3).step_by(4).for_each(|a| *a = 255);
        Ok(Shot { w, h, bgra })
    }
}
