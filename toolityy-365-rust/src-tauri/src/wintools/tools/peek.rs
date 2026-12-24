//! Quick look at the file selected in the Explorer or on the desktop.
//!
//! The shortcut asks the active window which items it shows; the panel then asks for one item
//! at a time, by its position in that list. Nothing is ever written, except on "delete".

use super::super::engine::{self, KeyEvent, Tool};
use super::super::open_panel;
use super::hosts::ansi_to_text;
use crate::elevated;
use base64::Engine as _;
use serde_json::{json, Value};
use std::fs;
use std::io::{Cursor, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Instant;
use windows::core::{w, Interface, HSTRING, PCWSTR};
use windows::Win32::Foundation::{HWND, SIZE};
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::Storage::FileSystem::{GetDiskFreeSpaceExW, GetVolumeInformationW};
use windows::Win32::System::Com::*;
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::UI::Shell::*;
use windows::Win32::UI::WindowsAndMessaging::*;

/// Around the selected item; a folder may hold many more.
const MAX_ITEMS: i32 = 4000;
const MAX_TEXT: u64 = 2 << 20;
const MAX_FILE: u64 = 150 << 20;
const LABEL: &str = "wt_peek";

#[derive(Default)]
struct State {
    files: Vec<PathBuf>,
    index: usize,
}

static STATE: Mutex<State> = Mutex::new(State { files: Vec::new(), index: 0 });
/// Changes with each item shown: a long folder count stops.
static TURN: AtomicU64 = AtomicU64::new(0);

// ---------------------------------------------------------------------------
// What is selected?
// ---------------------------------------------------------------------------

fn class_of(h: HWND) -> String {
    let mut b = [0u16; 96];
    let n = unsafe { GetClassNameW(h, &mut b) };
    String::from_utf16_lossy(&b[..n.max(0) as usize])
}

fn is_desktop(class: &str) -> bool {
    class == "Progman" || class == "WorkerW"
}

fn is_explorer(class: &str) -> bool {
    class == "CabinetWClass" || class == "ExploreWClass"
}

/// Renaming a file or using the search box: the keys are for them.
fn typing(h: HWND) -> bool {
    let mut g = GUITHREADINFO { cbSize: std::mem::size_of::<GUITHREADINFO>() as u32, ..Default::default() };
    if unsafe { GetGUIThreadInfo(0, &mut g) }.is_err() || g.hwndActive != h || g.hwndFocus.is_invalid() {
        return false;
    }
    let c = class_of(g.hwndFocus).to_lowercase();
    c.contains("edit") || c.contains("input") || g.flags.contains(GUI_CARETBLINKING)
}

fn browser(d: &windows::core::IUnknown) -> windows::core::Result<IShellBrowser> {
    unsafe { d.cast::<IServiceProvider>()?.QueryService(&SID_STopLevelBrowser) }
}

fn view(h: HWND, desktop: bool) -> windows::core::Result<IFolderView> {
    unsafe {
        let all: IShellWindows = CoCreateInstance(&ShellWindows, None, CLSCTX_ALL)?;
        if desktop {
            let (none, mut hwnd) = (VARIANT::default(), 0);
            let d = all.FindWindowSW(&none, &none, SWC_DESKTOP, &mut hwnd, SWFO_NEEDDISPATCH)?;
            return browser(&d.cast()?)?.QueryActiveShellView()?.cast();
        }
        // Windows 11 has tabs: one entry each, the visible one comes first among the children.
        let mut tab = FindWindowExW(Some(h), None, w!("ShellTabWindowClass"), PCWSTR::null()).unwrap_or_default();
        if tab.is_invalid() {
            tab = FindWindowExW(Some(h), None, w!("TabWindowClass"), PCWSTR::null()).unwrap_or_default();
        }
        for i in 0..all.Count()? {
            let Ok(d) = all.Item(&VARIANT::from(i)) else { continue };
            let Ok(app) = d.cast::<IWebBrowserApp>() else { continue };
            if app.HWND().map(|x| x.0 as isize != h.0 as isize).unwrap_or(true) {
                continue;
            }
            let Ok(b) = d.cast().and_then(|u| browser(&u)) else { continue };
            if tab.is_invalid() || b.GetWindow().map(|w| w == tab).unwrap_or(true) {
                return b.QueryActiveShellView()?.cast();
            }
        }
        Err(windows::core::Error::from_hresult(windows::core::HRESULT(0x8000_4005u32 as i32)))
    }
}

unsafe fn path_of(i: &IShellItem) -> Option<PathBuf> {
    let p = i.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
    let s = p.to_string().ok();
    CoTaskMemFree(Some(p.0 as _));
    s.filter(|s| !s.is_empty()).map(PathBuf::from)
}

/// One selected item: all its neighbours, in the order of the window. Several: only these.
fn selection(v: &IFolderView) -> windows::core::Result<State> {
    let list = |flags: _SVGIO, around: Option<&PathBuf>| -> windows::core::Result<Vec<PathBuf>> {
        unsafe {
            let a: IShellItemArray = v.Items(flags)?;
            let n = a.GetCount()? as i32;
            let mut first = 0;
            if n > MAX_ITEMS && around.is_some() {
                let mut at = 0;
                if let Ok(f) = v.GetFocusedItem() { at = f; }
                first = (at - MAX_ITEMS / 2).clamp(0, n - MAX_ITEMS);
            }
            Ok((first..n.min(first + MAX_ITEMS)).filter_map(|i| path_of(&a.GetItemAt(i as u32).ok()?)).collect())
        }
    };
    let chosen = list(SVGIO_SELECTION, None)?;
    if chosen.len() != 1 {
        return Ok(State { files: chosen, index: 0 });
    }
    let mut files = list(_SVGIO(SVGIO_ALLVIEW.0 | SVGIO_FLAG_VIEWORDER.0), Some(&chosen[0])).unwrap_or_default();
    let index = files.iter().position(|f| *f == chosen[0]).unwrap_or_else(|| { files = chosen; 0 });
    Ok(State { files, index })
}

fn show(app: &'static tauri::AppHandle, h: HWND, on_top: bool) {
    use tauri::{Emitter, Manager};
    if let Some(w) = app.get_webview_window(LABEL) {
        // The shortcut also closes the preview.
        if w.hwnd().map(|x| x.0 == h.0).unwrap_or(false) {
            let _ = w.destroy();
            return;
        }
    }
    let class = class_of(h);
    if !(is_desktop(&class) || is_explorer(&class)) || typing(h) {
        return;
    }
    let found = unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let r = view(h, is_desktop(&class)).and_then(|v| selection(&v));
        CoUninitialize();
        r
    };
    let Ok(s) = found else { return };
    if s.files.is_empty() {
        return;
    }
    *STATE.lock().unwrap_or_else(|e| e.into_inner()) = s;
    if open_panel(app, "peek", "Aperçu", (960.0, 680.0), false).is_ok() {
        if let Some(w) = app.get_webview_window(LABEL) {
            let _ = w.set_always_on_top(on_top);
        }
        let _ = app.emit_to(LABEL, "wt-peek", ());
    }
}

struct Peek {
    space: bool,
    on_top: bool,
    /// Last letter typed in a list: the space may belong to a file name.
    letter: Option<Instant>,
    /// The release of a space we kept.
    held: bool,
}

const VK_SPACE: u16 = 0x20;

impl Peek {
    fn start(&self) {
        let (h, on_top) = (unsafe { GetForegroundWindow() }.0 as isize, self.on_top);
        if let Some(app) = engine::app() {
            std::thread::spawn(move || show(app, HWND(h as _), on_top));
        }
    }
}

fn read_opts(o: &Value) -> (bool, bool) {
    (o["space"].as_bool().unwrap_or(false), o["alwaysOnTop"].as_bool().unwrap_or(false))
}

fn modifier_down() -> bool {
    use windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
    [0x10, 0x11, 0x12, 0x5b, 0x5c].iter().any(|k| unsafe { GetAsyncKeyState(*k) } < 0)
}

impl Tool for Peek {
    fn on_hotkey(&mut self, _action: &str) {
        self.start();
    }
    fn wants_keyboard(&self) -> bool {
        self.space
    }
    fn on_key(&mut self, e: &KeyEvent) -> bool {
        if e.vk as u16 != VK_SPACE {
            if e.down && ((0x30..=0x5a).contains(&e.vk) || (0xba..=0xe2).contains(&e.vk)) {
                self.letter = Some(Instant::now());
            }
            return false;
        }
        if !e.down {
            return std::mem::take(&mut self.held);
        }
        if self.held {
            return true;
        }
        let h = unsafe { GetForegroundWindow() };
        let class = class_of(h);
        if e.injected || modifier_down() || !(is_explorer(&class) || is_desktop(&class)) || typing(h) || self.letter.map(|t| t.elapsed().as_millis() < 1000).unwrap_or(false) {
            return false;
        }
        // Buttons and folders on the left also use the space bar.
        let mut g = GUITHREADINFO { cbSize: std::mem::size_of::<GUITHREADINFO>() as u32, ..Default::default() };
        let focus = unsafe { GetGUIThreadInfo(0, &mut g) }.map(|_| class_of(g.hwndFocus)).unwrap_or_default();
        if focus != "DirectUIHWND" && focus != "SysListView32" {
            return false;
        }
        self.held = true;
        self.start();
        true
    }
    fn on_opts(&mut self, o: &Value) -> bool {
        let n = read_opts(o);
        let same = n.0 == self.space;
        self.on_top = n.1;
        same
    }
}

pub fn create(o: &Value) -> Option<Box<dyn Tool>> {
    let (space, on_top) = read_opts(o);
    Some(Box::new(Peek { space, on_top, letter: None, held: false }))
}

// ---------------------------------------------------------------------------
// Content
// ---------------------------------------------------------------------------

fn data_url(mime: &str, b: &[u8]) -> String {
    format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(b))
}

fn png(i: &image::DynamicImage) -> Option<String> {
    let mut b = Cursor::new(Vec::new());
    let i = if i.width().max(i.height()) > 4096 { i.thumbnail(4096, 4096) } else { i.clone() };
    image::DynamicImage::ImageRgba8(i.to_rgba8()).write_to(&mut b, image::ImageFormat::Png).ok()?;
    Some(data_url("image/png", b.get_ref()))
}

/// The page shows these by itself.
const WEB_IMAGES: &[&str] = &["jpg", "jpeg", "jpe", "jfif", "png", "apng", "gif", "webp", "bmp", "dib", "ico", "avif", "svg"];
/// Read by us or by Windows, then sent as PNG.
const OTHER_IMAGES: &[&str] = &["tif", "tiff", "tga", "qoi", "heic", "heif", "jxr", "wdp", "cur", "dds", "jxl", "cr2", "cr3", "nef", "arw", "dng", "orf", "raf", "rw2", "pef", "srw", "raw"];
const VIDEOS: &[&str] = &["mp4", "m4v", "mov", "webm", "mkv", "avi", "wmv", "3gp", "3g2", "mts", "m2ts", "asf", "ogv", "mpg", "mpeg"];
const SOUNDS: &[&str] = &["mp3", "wav", "ogg", "oga", "opus", "flac", "m4a", "aac", "wma", "ac3", "amr"];
const ZIPS: &[&str] = &["zip", "nupkg", "jar", "cbz", "apk", "xpi", "vsix"];

fn windows_image(p: &Path) -> Option<image::DynamicImage> {
    use windows::Graphics::Imaging::*;
    use windows::Storage::Streams::{DataWriter, InMemoryRandomAccessStream};
    let b = fs::read(p).ok()?;
    let r = || -> windows::core::Result<Option<image::DynamicImage>> {
        let s = InMemoryRandomAccessStream::new()?;
        let w = DataWriter::CreateDataWriter(&s.GetOutputStreamAt(0)?)?;
        w.WriteBytes(&b)?;
        w.StoreAsync()?.join()?;
        w.DetachStream()?;
        let d = BitmapDecoder::CreateAsync(&s)?.join()?;
        let (w, h) = (d.OrientedPixelWidth()?, d.OrientedPixelHeight()?);
        let px = d.GetPixelDataTransformedAsync(BitmapPixelFormat::Rgba8, BitmapAlphaMode::Straight, &BitmapTransform::new()?, ExifOrientationMode::RespectExifOrientation, ColorManagementMode::ColorManageToSRgb)?.join()?.DetachPixelData()?;
        Ok(image::RgbaImage::from_raw(w, h, px.to_vec()).map(image::DynamicImage::ImageRgba8))
    };
    r().ok().flatten()
}

/// The picture the Explorer would show for this file.
fn thumbnail(p: &Path, size: i32) -> Option<image::DynamicImage> {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let f: IShellItemImageFactory = SHCreateItemFromParsingName(&HSTRING::from(p.as_os_str()), None).ok()?;
        let bmp = f.GetImage(SIZE { cx: size, cy: size }, SIIGBF_RESIZETOFIT).ok()?;
        let mut info = BITMAP::default();
        GetObjectW(bmp.into(), std::mem::size_of::<BITMAP>() as i32, Some(&mut info as *mut _ as _));
        let (w, h) = (info.bmWidth, info.bmHeight.abs());
        let mut px = vec![0u8; (w * h * 4) as usize];
        let mut bi = BITMAPINFO { bmiHeader: BITMAPINFOHEADER { biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32, biWidth: w, biHeight: -h, biPlanes: 1, biBitCount: 32, ..Default::default() }, ..Default::default() };
        let dc = GetDC(None);
        let lines = GetDIBits(dc, bmp, 0, h as u32, Some(px.as_mut_ptr() as _), &mut bi, DIB_RGB_COLORS);
        ReleaseDC(None, dc);
        let _ = DeleteObject(bmp.into());
        if lines == 0 { return None; }
        let opaque = px.chunks_exact(4).all(|c| c[3] == 0);
        for c in px.chunks_exact_mut(4) {
            c.swap(0, 2);
            if opaque { c[3] = 255; } else if c[3] > 0 && c[3] < 255 {
                // Windows gives colours already multiplied by their transparency.
                for i in 0..3 { c[i] = (c[i] as u32 * 255 / c[3] as u32).min(255) as u8; }
            }
        }
        image::RgbaImage::from_raw(w as u32, h as u32, px).map(image::DynamicImage::ImageRgba8)
    }
}

/// None when the file is not text.
fn text_of(b: &[u8], cut: bool) -> Option<String> {
    let wide = |b: &[u8], le: bool| String::from_utf16_lossy(&b.chunks_exact(2).map(|c| if le { u16::from_le_bytes([c[0], c[1]]) } else { u16::from_be_bytes([c[0], c[1]]) }).collect::<Vec<_>>());
    if let Some(r) = b.strip_prefix(b"\xff\xfe") { return Some(wide(r, true)); }
    if let Some(r) = b.strip_prefix(b"\xfe\xff") { return Some(wide(r, false)); }
    let b = b.strip_prefix(b"\xef\xbb\xbf").unwrap_or(b);
    if b.iter().take(8192).any(|c| *c == 0) { return None; }
    match std::str::from_utf8(b) {
        Ok(s) => Some(s.into()),
        // Cut in the middle of a letter.
        Err(e) if cut && e.error_len().is_none() => Some(String::from_utf8_lossy(&b[..e.valid_up_to()]).into()),
        Err(_) => {
            // Many control characters: not a text of an old Windows program.
            let odd = b.iter().take(8192).filter(|c| **c < 32 && !matches!(c, 9 | 10 | 12 | 13 | 27)).count();
            (odd * 100 <= b.len().min(8192)).then(|| ansi_to_text(b))
        }
    }
}

fn read_start(p: &Path, max: u64) -> std::io::Result<(Vec<u8>, bool)> {
    let f = fs::File::open(p)?;
    let len = f.metadata()?.len();
    let mut b = Vec::new();
    f.take(max).read_to_end(&mut b)?;
    Ok((b, len > max))
}

/// (path, size, folder) for each entry, at most 5000.
type Entries = Vec<(String, u64, bool)>;

fn zip_list(p: &Path) -> Option<(Entries, usize)> {
    let mut z = zip::ZipArchive::new(std::io::BufReader::new(fs::File::open(p).ok()?)).ok()?;
    let n = z.len();
    Some(((0..n.min(5000)).filter_map(|i| z.by_index_raw(i).ok().map(|f| (f.name().replace('\\', "/"), f.size(), f.is_dir()))).collect(), n))
}

fn tar_list(mut r: impl Read) -> Option<(Entries, usize)> {
    let (mut out, mut h, mut long, mut read) = (Vec::new(), [0u8; 512], None::<String>, 0u64);
    let text = |b: &[u8]| String::from_utf8_lossy(&b[..b.iter().position(|c| *c == 0).unwrap_or(b.len())]).to_string();
    while out.len() < 5000 && r.read_exact(&mut h).is_ok() && h[0] != 0 {
        let sum: u32 = h.iter().enumerate().map(|(i, b)| if (148..156).contains(&i) { 32 } else { *b as u32 }).sum();
        let oct = |b: &[u8]| u64::from_str_radix(text(b).trim(), 8).ok();
        if oct(&h[148..156]) != Some(sum as u64) { break; }
        let size = oct(&h[124..136])?;
        let padded = size.div_ceil(512) * 512;
        read += padded;
        // Listing must stay quick: at most 1 GB is unpacked.
        if read > 1 << 30 { break; }
        if h[156] == b'L' && size < 65536 {
            let mut b = vec![0; padded as usize];
            r.read_exact(&mut b).ok()?;
            long = Some(text(&b));
            continue;
        }
        if !matches!(h[156], b'x' | b'g' | b'K') {
            let prefix = if &h[257..262] == b"ustar" { text(&h[345..500]) } else { String::new() };
            let name = long.take().unwrap_or_else(|| if prefix.is_empty() { text(&h[..100]) } else { format!("{prefix}/{}", text(&h[..100])) });
            out.push((name, size, h[156] == b'5'));
        }
        std::io::copy(&mut (&mut r).take(padded), &mut std::io::sink()).ok()?;
    }
    let n = out.len();
    (n > 0).then_some((out, n))
}

/// Largest picture kept by the slicer in the comments of the file.
fn gcode_picture(t: &str) -> Option<image::DynamicImage> {
    let (mut best, mut now): (Option<(usize, String)>, Option<String>) = (None, None);
    for l in t.lines() {
        let Some(c) = l.trim().strip_prefix(';').map(str::trim) else { continue };
        if c.starts_with("thumbnail") && c.contains(" begin") {
            now = Some(String::new());
        } else if c.starts_with("thumbnail") && c.contains(" end") {
            if let Some(d) = now.take() {
                if best.as_ref().map(|b| d.len() > b.0).unwrap_or(true) { best = Some((d.len(), d)); }
            }
        } else if let Some(d) = &mut now {
            d.push_str(c);
        }
    }
    let b = base64::engine::general_purpose::STANDARD.decode(best?.1).ok()?;
    image::load_from_memory(&b).ok()
}

type V3 = [f32; 3];

fn stl_triangles(b: &[u8]) -> Option<Vec<[V3; 3]>> {
    let n = b.get(80..84).map(|x| u32::from_le_bytes([x[0], x[1], x[2], x[3]]) as usize).unwrap_or(0);
    if n > 0 && b.len() == 84 + n * 50 {
        let f = |i: usize| f32::from_le_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]]);
        return Some((0..n).map(|t| std::array::from_fn(|v| std::array::from_fn(|c| f(84 + t * 50 + 12 + v * 12 + c * 4)))).collect());
    }
    let t = std::str::from_utf8(b).ok().filter(|t| t.trim_start().starts_with("solid"))?;
    let v: Vec<V3> = t.lines().filter_map(|l| {
        let mut p = l.trim().strip_prefix("vertex")?.split_whitespace().map(|x| x.parse().ok());
        Some([p.next()??, p.next()??, p.next()??])
    }).collect();
    Some(v.chunks_exact(3).map(|c| [c[0], c[1], c[2]]).collect())
}

/// Small drawing of a 3D object, seen from above and from one corner.
fn draw_stl(tri: &[[V3; 3]], size: usize) -> Option<image::DynamicImage> {
    let turn = |p: V3| {
        let (s, c) = (45f32.to_radians().sin(), 45f32.to_radians().cos());
        let (x, y) = (p[0] * c - p[1] * s, p[0] * s + p[1] * c);
        let (st, ct) = (30f32.to_radians().sin(), 30f32.to_radians().cos());
        // Right, up, towards the viewer.
        [x, p[2] * ct + y * st, p[2] * st - y * ct]
    };
    let t: Vec<[V3; 3]> = tri.iter().map(|t| t.map(turn)).filter(|t| t.iter().flatten().all(|v| v.is_finite())).collect();
    let (mut lo, mut hi) = ([f32::MAX; 2], [f32::MIN; 2]);
    for p in t.iter().flatten() {
        for i in 0..2 { lo[i] = lo[i].min(p[i]); hi[i] = hi[i].max(p[i]); }
    }
    let span = (hi[0] - lo[0]).max(hi[1] - lo[1]);
    if t.is_empty() || !span.is_finite() || span <= 0.0 { return None; }
    let (k, half) = (size as f32 * 0.9 / span, size as f32 / 2.0);
    let mid = [(lo[0] + hi[0]) / 2.0, (lo[1] + hi[1]) / 2.0];
    let mut depth = vec![f32::MIN; size * size];
    let mut img = image::RgbaImage::new(size as u32, size as u32);
    for tr in &t {
        let p = tr.map(|v| [(v[0] - mid[0]) * k + half, half - (v[1] - mid[1]) * k, v[2]]);
        let (u, v): (V3, V3) = (std::array::from_fn(|i| tr[1][i] - tr[0][i]), std::array::from_fn(|i| tr[2][i] - tr[0][i]));
        let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        let len = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
        if len == 0.0 { continue; }
        let light = ((n[0] * 0.3 + n[1] * 0.6 + n[2] * 0.74) / len).abs() * 0.75 + 0.25;
        let area = (p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) - (p[2][0] - p[0][0]) * (p[1][1] - p[0][1]);
        if area == 0.0 { continue; }
        let range = |i: usize| { let l = p.iter().map(|q| q[i]); (l.clone().fold(f32::MAX, f32::min).max(0.0) as usize, (l.fold(f32::MIN, f32::max).ceil() as usize).min(size - 1)) };
        let ((x0, x1), (y0, y1)) = (range(0), range(1));
        for y in y0..=y1 {
            for x in x0..=x1 {
                let (fx, fy) = (x as f32 + 0.5, y as f32 + 0.5);
                let e = |a: V3, b: V3| ((b[0] - a[0]) * (fy - a[1]) - (b[1] - a[1]) * (fx - a[0])) / area;
                let (a, b, c) = (e(p[1], p[2]), e(p[2], p[0]), e(p[0], p[1]));
                if a < 0.0 || b < 0.0 || c < 0.0 { continue; }
                let z = a * p[0][2] + b * p[1][2] + c * p[2][2];
                if z > depth[y * size + x] {
                    depth[y * size + x] = z;
                    img.put_pixel(x as u32, y as u32, image::Rgba([(90.0 * light) as u8, (150.0 * light) as u8, (240.0 * light) as u8, 255]));
                }
            }
        }
    }
    Some(image::DynamicImage::ImageRgba8(img))
}

fn type_name(p: &Path) -> String {
    let mut i = SHFILEINFOW::default();
    unsafe { SHGetFileInfoW(&HSTRING::from(p.as_os_str()), Default::default(), Some(&mut i), std::mem::size_of::<SHFILEINFOW>() as u32, SHGFI_TYPENAME) };
    String::from_utf16_lossy(&i.szTypeName).trim_end_matches('\0').to_string()
}

fn drive(p: &Path) -> Value {
    let (mut free, mut total) = (0u64, 0u64);
    let (mut name, mut system) = ([0u16; 261], [0u16; 261]);
    let h = HSTRING::from(p.as_os_str());
    unsafe {
        let _ = GetDiskFreeSpaceExW(&h, Some(&mut free), Some(&mut total), None);
        let _ = GetVolumeInformationW(&h, Some(&mut name), None, None, None, Some(&mut system));
    }
    let s = |b: &[u16]| String::from_utf16_lossy(b).trim_end_matches('\0').to_string();
    json!({ "kind": "drive", "label": s(&name), "system": s(&system), "free": free, "total": total })
}

/// What the page has to show. `src` is a picture, `asset` asks for the file itself.
fn content(p: &Path, len: u64) -> Value {
    let ext = p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    let ext = ext.as_str();
    let picture = |i: Option<image::DynamicImage>| i.and_then(|i| png(&i)).map(|s| json!({ "kind": "image", "src": s }));
    let special = if WEB_IMAGES.contains(&ext) {
        Some(json!({ "kind": "image", "asset": true }))
    } else if OTHER_IMAGES.contains(&ext) && len < MAX_FILE {
        picture(image::ImageReader::open(p).ok().and_then(|r| r.decode().ok()).or_else(|| windows_image(p)))
    } else if VIDEOS.contains(&ext) {
        Some(json!({ "kind": "video", "asset": true }))
    } else if SOUNDS.contains(&ext) {
        Some(json!({ "kind": "audio", "asset": true }))
    } else if ext == "pdf" && len < MAX_FILE {
        fs::read(p).ok().filter(|b| b.windows(5).take(1024).any(|w| w == b"%PDF-")).map(|b| json!({ "kind": "pdf", "data": base64::engine::general_purpose::STANDARD.encode(b) }))
    } else if ZIPS.contains(&ext) {
        zip_list(p).map(|(l, n)| json!({ "kind": "archive", "entries": l, "count": n }))
    } else if ext == "tar" || ext == "tgz" || p.to_string_lossy().to_lowercase().ends_with(".tar.gz") {
        fs::File::open(p).ok().and_then(|f| { let f = std::io::BufReader::new(f); if ext == "tar" { tar_list(f) } else { tar_list(flate2::read::GzDecoder::new(f)) } }).map(|(l, n)| json!({ "kind": "archive", "entries": l, "count": n }))
    } else if ext == "stl" && len < MAX_FILE {
        picture(fs::read(p).ok().and_then(|b| draw_stl(&stl_triangles(&b)?, 720)))
    } else if ext == "gcode" || ext == "gco" {
        read_start(p, 8 << 20).ok().and_then(|(b, _)| picture(gcode_picture(&String::from_utf8_lossy(&b))))
    } else {
        None
    };
    if let Some(v) = special {
        return v;
    }
    if let Some((t, cut)) = read_start(p, MAX_TEXT).ok().and_then(|(b, cut)| Some((text_of(&b, cut)?, cut))) {
        let kind = match ext { "md" | "markdown" | "mdown" => "markdown", "htm" | "html" => "html", _ => "text" };
        return json!({ "kind": kind, "text": t, "cut": cut, "ext": ext });
    }
    json!({ "kind": "info", "src": thumbnail(p, 512).and_then(|i| png(&i)) })
}

fn describe(p: &Path) -> Result<Value, String> {
    let m = fs::metadata(p).map_err(|_| "Ce fichier n’est plus là, ou Windows en refuse la lecture.")?;
    let ms = |t: std::io::Result<std::time::SystemTime>| t.ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64);
    let mut v = if m.is_dir() {
        if p.parent().is_none() { drive(p) } else { json!({ "kind": "folder" }) }
    } else {
        content(p, m.len())
    };
    v["name"] = json!(p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| p.display().to_string()));
    v["path"] = json!(p);
    v["size"] = json!(m.len());
    v["type"] = json!(type_name(p));
    v["modified"] = json!(ms(m.modified()));
    v["created"] = json!(ms(m.created()));
    Ok(v)
}

/// Counts a folder until another item is shown.
fn count(p: &Path, turn: u64) -> Option<(u64, u64, u64)> {
    let (mut files, mut folders, mut size) = (0, 0, 0);
    for e in walkdir::WalkDir::new(p).min_depth(1).into_iter().flatten() {
        if TURN.load(Ordering::SeqCst) != turn { return None; }
        if e.file_type().is_dir() { folders += 1; } else { files += 1; size += e.metadata().map(|m| m.len()).unwrap_or(0); }
    }
    Some((files, folders, size))
}

pub fn call(app: &tauri::AppHandle, method: &str, args: Value) -> Result<Value, String> {
    use tauri::Manager;
    let lock = || STATE.lock().unwrap_or_else(|e| e.into_inner());
    let item = || -> Result<PathBuf, String> { lock().files.get(args["index"].as_u64().unwrap_or(u64::MAX) as usize).cloned().ok_or("Aucun élément.".to_string()) };
    match method {
        "state" => { let s = lock(); Ok(json!({ "files": s.files, "index": s.index })) }
        // From the settings page: files chosen in a dialog.
        "choose" => {
            let files: Vec<PathBuf> = serde_json::from_value(args["paths"].clone()).map_err(|_| "Demande invalide.")?;
            if files.is_empty() || files.iter().any(|p| !p.is_absolute()) { return Err("Demande invalide.".into()); }
            *lock() = State { files, index: 0 };
            open_panel(app, "peek", "Aperçu", (960.0, 680.0), false)?;
            let _ = tauri::Emitter::emit_to(app, LABEL, "wt-peek", ());
            Ok(Value::Null)
        }
        "read" => {
            TURN.fetch_add(1, Ordering::SeqCst);
            let p = item()?;
            let mut v = describe(&p)?;
            if v["asset"] == true {
                app.asset_protocol_scope().allow_file(&p).map_err(|e| e.to_string())?;
            }
            v["turn"] = json!(TURN.load(Ordering::SeqCst));
            if let Some(w) = app.get_webview_window(LABEL) {
                let _ = w.set_title(&format!("{} — Aperçu", v["name"].as_str().unwrap_or("")));
            }
            Ok(v)
        }
        "count" => Ok(json!(count(&item()?, args["turn"].as_u64().unwrap_or(0)))),
        "thumbnail" => Ok(json!(thumbnail(&item()?, 512).and_then(|i| png(&i)))),
        "open" => elevated::shell_execute(&item()?.to_string_lossy(), "", false).map(|_| Value::Null),
        "delete" => {
            let p = item()?;
            if p.parent().is_none() { return Err("Un disque ne peut pas être supprimé.".into()); }
            trash::delete(&p).map_err(|_| "Windows n’a pas pu mettre cet élément à la corbeille.")?;
            lock().files.retain(|f| *f != p);
            Ok(Value::Null)
        }
        _ => Err("Action inconnue.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp() -> PathBuf {
        static N: AtomicU64 = AtomicU64::new(0);
        let d = std::env::temp_dir().join(format!("toolityy_peek_{}_{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn text_is_recognised() {
        assert_eq!(text_of("é".as_bytes(), false).as_deref(), Some("é"));
        assert_eq!(text_of(b"\xff\xfea\0", false).as_deref(), Some("a"));
        assert_eq!(text_of(b"ab\xc3", true).as_deref(), Some("ab"));
        assert!(text_of(b"MZ\0\0", false).is_none());
        assert!(text_of(b"caf\xe9 au lait", false).unwrap().starts_with("caf"));
        assert!(text_of(b"\x01\x02\x03\xff\xfe\x05", false).is_none());
    }

    #[test]
    fn each_kind_of_file() {
        let d = temp();
        let kind = |n: &str, b: &[u8]| { let p = d.join(n); fs::write(&p, b).unwrap(); describe(&p).unwrap() };
        assert_eq!(kind("a.rs", b"fn a() {}")["kind"], "text");
        assert_eq!(kind("a.md", b"# T")["kind"], "markdown");
        assert_eq!(kind("a.HTML", b"<p>")["kind"], "html");
        assert_eq!(kind("a.png", b"")["asset"], true);
        assert_eq!(kind("a.pdf", b"%PDF-1.4 x")["kind"], "pdf");
        // Not a PDF in spite of its name: shown as text.
        assert_eq!(kind("b.pdf", b"hello")["kind"], "text");
        assert_eq!(kind("a.bin", b"\0\x01\x02")["kind"], "info");
        let v = kind("sans extension", b"texte");
        assert_eq!((&v["kind"], &v["size"], &v["name"]), (&json!("text"), &json!(5), &json!("sans extension")));
        let mut q = Cursor::new(Vec::new());
        image::RgbaImage::from_pixel(3, 2, image::Rgba([1, 2, 3, 255])).write_to(&mut q, image::ImageFormat::Qoi).unwrap();
        assert!(kind("a.qoi", q.get_ref())["src"].as_str().unwrap().starts_with("data:image/png;base64,"));
        let b64 = base64::engine::general_purpose::STANDARD.encode(q.get_ref());
        assert_eq!(kind("a.gcode", format!("; thumbnail_QOI begin 3x2 9\n; {}\n; {}\n; thumbnail end\nG28\n", &b64[..8], &b64[8..]).as_bytes())["kind"], "image");
        assert_eq!(kind("b.gcode", b"G28\n")["kind"], "text");
        assert_eq!(describe(&d).unwrap()["kind"], "folder");
        assert_eq!(describe(Path::new("C:\\")).unwrap()["kind"], "drive");
        assert!(describe(&d.join("none")).is_err());
        fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn archives_are_listed() {
        use std::io::Write;
        let d = temp();
        let p = d.join("a.zip");
        let mut z = zip::ZipWriter::new(fs::File::create(&p).unwrap());
        z.add_directory("sub/", zip::write::SimpleFileOptions::default()).unwrap();
        z.start_file("sub/é.txt", zip::write::SimpleFileOptions::default()).unwrap();
        z.write_all(b"hello").unwrap();
        z.finish().unwrap();
        assert_eq!(describe(&p).unwrap()["entries"], json!([["sub/", 0, true], ["sub/é.txt", 5, false]]));

        let entry = |name: &str, body: &[u8], kind: u8| {
            let mut h = [0u8; 512];
            h[..name.len()].copy_from_slice(name.as_bytes());
            h[124..135].copy_from_slice(format!("{:011o}", body.len()).as_bytes());
            h[156] = kind;
            h[148..156].fill(b' ');
            let s: u32 = h.iter().map(|b| *b as u32).sum();
            h[148..155].copy_from_slice(format!("{s:06o}\0").as_bytes());
            let mut v = h.to_vec();
            v.extend(body);
            v.resize(v.len().div_ceil(512) * 512, 0);
            v
        };
        let t = [entry("d/", b"", b'5'), entry("d/a.txt", b"abc", b'0'), entry("b", &[1; 600], b'0'), vec![0; 1024]].concat();
        let want = vec![("d/".to_string(), 0, true), ("d/a.txt".into(), 3, false), ("b".into(), 600, false)];
        assert_eq!(tar_list(&t[..]).unwrap().0, want);
        let mut g = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        g.write_all(&t).unwrap();
        let p = d.join("a.tar.gz");
        fs::write(&p, g.finish().unwrap()).unwrap();
        assert_eq!(describe(&p).unwrap()["count"], 3);
        assert!(tar_list(&b"not a tar"[..]).is_none());
        fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn stl_is_drawn() {
        let t = "solid x\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 10 0 0\nvertex 0 10 5\nendloop\nendfacet\nendsolid";
        let tri = stl_triangles(t.as_bytes()).unwrap();
        assert_eq!(tri, [[[0.0, 0.0, 0.0], [10.0, 0.0, 0.0], [0.0, 10.0, 5.0]]]);
        let mut b = vec![0u8; 80];
        b.extend(1u32.to_le_bytes());
        b.extend([0; 12]);
        tri[0].iter().flatten().for_each(|v| b.extend(v.to_le_bytes()));
        b.extend([0; 2]);
        assert_eq!(stl_triangles(&b).unwrap(), tri);
        let i = draw_stl(&tri, 100).unwrap().to_rgba8();
        let n = i.pixels().filter(|p| p[3] == 255).count();
        assert!(n > 500 && n < 9000, "{n}");
        assert!(draw_stl(&[], 100).is_none() && stl_triangles(b"x").is_none());
    }

    #[test]
    fn folders_and_pictures_of_windows() {
        let d = temp();
        fs::create_dir(d.join("s")).unwrap();
        fs::write(d.join("s\\a"), "123").unwrap();
        let t = TURN.load(Ordering::SeqCst);
        assert_eq!(count(&d, t), Some((1, 1, 3)));
        assert_eq!(count(&d, t + 1), None);
        assert!(thumbnail(&d, 64).is_some());
        let mut b = Cursor::new(Vec::new());
        image::RgbaImage::from_pixel(8, 4, image::Rgba([200, 10, 10, 255])).write_to(&mut b, image::ImageFormat::Png).unwrap();
        fs::write(d.join("a.heic"), b.get_ref()).unwrap();
        let i = windows_image(&d.join("a.heic")).unwrap().to_rgba8();
        assert_eq!((i.dimensions(), i.get_pixel(1, 1).0), ((8, 4), [200, 10, 10, 255]));
        assert!(!type_name(&d.join("s\\a")).is_empty());
        fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn windows_that_count() {
        assert!(is_desktop("Progman") && is_desktop("WorkerW") && is_explorer("CabinetWClass") && !is_explorer("Notepad"));
        assert_eq!(read_opts(&json!({ "space": true })), (true, false));
    }
}
