//! The clipboard, read and written format by format.

use std::path::{Path, PathBuf};
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::*;
use windows::Win32::System::DataExchange::*;
use windows::Win32::System::Memory::*;
use windows::Win32::UI::Shell::{DragQueryFileW, DROPFILES, HDROP};
use windows::Win32::UI::WindowsAndMessaging::*;

const TEXT: u32 = 13;
const DIB: u32 = 8;
const DIBV5: u32 = 17;
const HDROP_: u32 = 15;
/// Handles to drawings, not memory: they cannot be copied as bytes.
const NOT_MEMORY: [u32; 9] = [2, 3, 9, 14, 0x80, 0x82, 0x83, 0x8E, 0x81];
const MOST: usize = 200 << 20;

/// Open clipboard, closed when dropped. Its window makes us the owner of what we put there.
pub struct Clip(HWND);

impl Clip {
    pub fn open() -> Result<Clip, String> {
        unsafe {
            let h = CreateWindowExW(WINDOW_EX_STYLE(0), w!("STATIC"), w!(""), WINDOW_STYLE(0), 0, 0, 0, 0, Some(HWND_MESSAGE), None, None, None).map_err(|e| e.message())?;
            for _ in 0..15 {
                if OpenClipboard(Some(h)).is_ok() { return Ok(Clip(h)); }
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            let _ = DestroyWindow(h);
            Err("Le presse-papiers est occupé par un autre logiciel. Réessayez.".into())
        }
    }

    fn bytes(&self, format: u32) -> Option<Vec<u8>> {
        unsafe {
            let h = GetClipboardData(format).ok()?;
            let g = HGLOBAL(h.0);
            let n = GlobalSize(g);
            if n == 0 || n > MOST { return None; }
            let p = GlobalLock(g);
            if p.is_null() { return None; }
            let v = std::slice::from_raw_parts(p as *const u8, n).to_vec();
            let _ = GlobalUnlock(g);
            Some(v)
        }
    }

    fn set(&self, format: u32, data: &[u8]) -> Result<(), String> {
        unsafe {
            let g = GlobalAlloc(GMEM_MOVEABLE, data.len().max(1)).map_err(|e| e.message())?;
            let p = GlobalLock(g);
            if p.is_null() { return Err("Mémoire insuffisante.".into()); }
            std::ptr::copy_nonoverlapping(data.as_ptr(), p as *mut u8, data.len());
            let _ = GlobalUnlock(g);
            SetClipboardData(format, Some(HANDLE(g.0))).map(|_| ()).map_err(|e| { let _ = GlobalFree(Some(g)); format!("Copie impossible : {}", e.message()) })
        }
    }

    pub fn empty(&self) -> Result<(), String> {
        unsafe { EmptyClipboard().map_err(|e| e.message()) }
    }

    pub fn text(&self) -> Option<String> {
        let b = self.bytes(TEXT)?;
        let w: Vec<u16> = b.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).take_while(|c| *c != 0).collect();
        Some(String::from_utf16_lossy(&w)).filter(|t| !t.is_empty())
    }

    pub fn html(&self) -> Option<String> {
        let b = self.bytes(html_format())?;
        let end = b.iter().position(|c| *c == 0).unwrap_or(b.len());
        let s = String::from_utf8_lossy(&b[..end]).into_owned();
        Some(super::convert::fragment(&s).to_string()).filter(|s| !s.trim().is_empty())
    }

    pub fn files(&self) -> Vec<PathBuf> {
        unsafe {
            let Ok(h) = GetClipboardData(HDROP_) else { return vec![] };
            let d = HDROP(h.0);
            (0..DragQueryFileW(d, u32::MAX, None).min(10_000)).filter_map(|i| {
                let mut b = vec![0u16; DragQueryFileW(d, i, None) as usize + 1];
                let n = DragQueryFileW(d, i, Some(&mut b)) as usize;
                (n > 0).then(|| PathBuf::from(String::from_utf16_lossy(&b[..n])))
            }).collect()
        }
    }

    pub fn image(&self) -> Option<image::DynamicImage> {
        if let Some(i) = self.bytes(png_format()).and_then(|b| image::load_from_memory_with_format(&b, image::ImageFormat::Png).ok()) {
            return Some(i);
        }
        self.bytes(DIB).or_else(|| self.bytes(DIBV5)).and_then(|b| dib(&b))
    }

    pub fn has(f: u32) -> bool {
        unsafe { IsClipboardFormatAvailable(f).is_ok() }
    }

    pub fn set_text(&self, t: &str) -> Result<(), String> {
        // Windows programs expect both characters at the end of a line.
        let t = t.replace("\r\n", "\n").replace('\n', "\r\n");
        self.empty()?;
        self.set(TEXT, &t.encode_utf16().chain([0]).flat_map(u16::to_le_bytes).collect::<Vec<u8>>())
    }

    pub fn set_files(&self, files: &[PathBuf]) -> Result<(), String> {
        let head = DROPFILES { pFiles: std::mem::size_of::<DROPFILES>() as u32, fWide: true.into(), ..Default::default() };
        let mut b = unsafe { std::slice::from_raw_parts(&head as *const _ as *const u8, std::mem::size_of::<DROPFILES>()) }.to_vec();
        for f in files {
            use std::os::windows::ffi::OsStrExt;
            b.extend(f.as_os_str().encode_wide().chain([0]).flat_map(u16::to_le_bytes));
        }
        b.extend([0, 0]);
        self.empty()?;
        self.set(HDROP_, &b)
    }

    /// Asks Windows not to keep this content in its own history.
    pub fn keep_private(&self) {
        for n in [w!("CanIncludeInClipboardHistory"), w!("CanUploadToCloudClipboard")] {
            let _ = self.set(format_id(n), &0u32.to_le_bytes());
        }
    }

    /// Everything that can be put back later.
    pub fn save(&self) -> Vec<(u32, Vec<u8>)> {
        let (mut all, mut f, mut total) = (vec![], 0, 0);
        loop {
            f = unsafe { EnumClipboardFormats(f) };
            if f == 0 { return all; }
            if NOT_MEMORY.contains(&f) || (0x200..=0x3FF).contains(&f) { continue; }
            if let Some(b) = self.bytes(f) {
                total += b.len();
                if total > MOST { return vec![]; }
                all.push((f, b));
            }
        }
    }

    pub fn restore(&self, all: &[(u32, Vec<u8>)]) -> Result<(), String> {
        self.empty()?;
        all.iter().try_for_each(|(f, b)| self.set(*f, b))
    }
}

impl Drop for Clip {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseClipboard();
            let _ = DestroyWindow(self.0);
        }
    }
}

fn format_id(n: PCWSTR) -> u32 {
    unsafe { RegisterClipboardFormatW(n) }
}

pub fn html_format() -> u32 { format_id(w!("HTML Format")) }
pub fn png_format() -> u32 { format_id(w!("PNG")) }

pub fn has_text() -> bool { Clip::has(TEXT) }
pub fn has_html() -> bool { Clip::has(html_format()) }
pub fn has_image() -> bool { Clip::has(DIB) || Clip::has(DIBV5) || Clip::has(png_format()) }

/// A password manager asked not to spread this content.
pub fn is_secret() -> bool {
    if Clip::has(format_id(w!("ExcludeClipboardContentFromMonitorProcessing"))) || Clip::has(format_id(w!("Clipboard Viewer Ignore"))) {
        return true;
    }
    let f = format_id(w!("CanIncludeInClipboardHistory"));
    Clip::has(f) && Clip::open().ok().and_then(|c| c.bytes(f)).map(|b| b.iter().take(4).all(|x| *x == 0)).unwrap_or(false)
}

pub fn sequence() -> u32 {
    unsafe { GetClipboardSequenceNumber() }
}

/// A bitmap without its file header.
fn dib(b: &[u8]) -> Option<image::DynamicImage> {
    let u = |i: usize| b.get(i..i + 4).map(|x| u32::from_le_bytes(x.try_into().unwrap()));
    let (head, bits, comp, used) = (u(0)?, u16::from_le_bytes(b.get(14..16)?.try_into().ok()?), u(16)?, u(32)?);
    let masks = if head == 40 && comp == 3 { 12 } else { 0 };
    let colors = if bits <= 8 { if used == 0 { 1u32 << bits } else { used.min(256) } } else { 0 };
    let mut f = b"BM".to_vec();
    f.extend((b.len() as u32 + 14).to_le_bytes());
    f.extend([0; 4]);
    f.extend((14u32.checked_add(head)?.checked_add(masks + colors * 4)?).to_le_bytes());
    f.extend(b);
    image::load_from_memory_with_format(&f, image::ImageFormat::Bmp).ok()
}

/// Folder of the files we create, without those of the days before.
pub fn work_dir(name: &str) -> Result<PathBuf, String> {
    let root = std::env::temp_dir().join("Toolityy Suite").join(name);
    clean(&root, std::time::Duration::from_secs(24 * 3600));
    let dir = root.join(format!("{:x}", rand::random::<u64>()));
    std::fs::create_dir_all(&dir).map_err(|e| format!("Dossier temporaire impossible à créer : {e}"))?;
    Ok(dir)
}

fn clean(root: &Path, age: std::time::Duration) {
    for e in std::fs::read_dir(root).into_iter().flatten().flatten() {
        let old = e.metadata().ok().filter(|m| m.is_dir()).and_then(|m| m.modified().ok()).and_then(|t| t.elapsed().ok()).map(|a| a > age).unwrap_or(false);
        if old { let _ = std::fs::remove_dir_all(e.path()); }
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    #[test]
    fn bitmaps_without_header() {
        let mut b = vec![];
        for x in [40u32, 2, 1] { b.extend(x.to_le_bytes()); }
        b.extend([1, 0, 32, 0]);
        b.extend([0u8; 24]);
        b.extend([10, 20, 30, 0, 255, 0, 0, 0]);
        let i = dib(&b).unwrap().to_rgba8();
        assert_eq!((i.get_pixel(0, 0).0, i.get_pixel(1, 0).0), ([30, 20, 10, 255], [0, 0, 255, 255]));
        for n in 0..b.len() { dib(&b[..n]); }
    }

    /// Runs `name` again in a child process that has a window station, so a clipboard, of its own.
    /// True inside this child. The user's clipboard is never touched.
    pub fn in_private_station(name: &str) -> bool {
        use windows::Win32::System::StationsAndDesktops::*;
        if std::env::var("TOOLITYY_TEST_STATION").as_deref() != Ok(name) {
            let out = std::process::Command::new(std::env::current_exe().unwrap()).args([name, "--exact", "--nocapture", "--test-threads=1"]).env("TOOLITYY_TEST_STATION", name).output().unwrap();
            let t = String::from_utf8_lossy(&out.stdout);
            assert!(out.status.success() && t.contains("1 passed"), "{t}\n{}", String::from_utf8_lossy(&out.stderr));
            return false;
        }
        unsafe {
            let s = CreateWindowStationW(PCWSTR::null(), 0, 0x037F, None).unwrap();
            SetProcessWindowStation(s).unwrap();
            let d = CreateDesktopW(w!("test"), None, None, DESKTOP_CONTROL_FLAGS(0), 0x01FF, None).unwrap();
            SetThreadDesktop(d).unwrap();
            let mut name = [0u16; 128];
            GetUserObjectInformationW(HANDLE(GetProcessWindowStation().unwrap().0), UOI_NAME, Some(name.as_mut_ptr() as *mut _), 256, None).unwrap();
            assert!(!String::from_utf16_lossy(&name).starts_with("WinSta0"));
        }
        true
    }

    #[test]
    fn write_read_and_restore() {
        if !in_private_station("wintools::tools::advancedpaste::clip::tests::write_read_and_restore") { return; }
        let c = Clip::open().unwrap();
        c.set_text("été\nœuf").unwrap();
        c.set(html_format(), b"Version:0.9\r\n<b>x</b>").unwrap();
        assert_eq!((c.text().unwrap().as_str(), c.html().unwrap().as_str()), ("été\r\nœuf", "<b>x</b>"));
        let kept = c.save();
        c.set_files(&["C:\\a é.txt".into(), "C:\\b".into()]).unwrap();
        assert_eq!(c.files(), [PathBuf::from("C:\\a é.txt"), PathBuf::from("C:\\b")]);
        assert!(c.text().is_none() && !has_text());
        c.restore(&kept).unwrap();
        assert_eq!((c.text().unwrap().as_str(), c.html().unwrap().as_str(), c.files().len()), ("été\r\nœuf", "<b>x</b>", 0));
        drop(c);
        assert!(!is_secret());
        Clip::open().unwrap().keep_private();
        assert!(is_secret());
    }
}