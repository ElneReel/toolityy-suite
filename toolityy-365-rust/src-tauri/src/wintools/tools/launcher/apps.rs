//! Applications of the Start menu (classic and Store), open windows and icons.

use super::super::keyboard::{process_name, window_pid};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use windows::core::{BOOL, GUID, HSTRING, PWSTR};
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::System::Com::*;
use windows::Win32::UI::Shell::*;
use windows::Win32::UI::WindowsAndMessaging::*;

#[derive(Debug, Clone)]
pub struct App {
    pub name: String,
    /// Name in the "Applications" folder of Windows.
    pub id: String,
    /// Program file, empty for Store applications.
    pub path: String,
}

/// COM on this thread, for as long as it lives.
pub struct Com(bool);

impl Com {
    pub fn new() -> Com { Com(unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) }.is_ok()) }
}

impl Drop for Com {
    fn drop(&mut self) { if self.0 { unsafe { CoUninitialize(); } } }
}

unsafe fn take(p: PWSTR) -> String {
    let s = p.to_string().unwrap_or_default();
    CoTaskMemFree(Some(p.0 as *const _));
    s
}

fn read_all() -> windows::core::Result<Vec<App>> {
    /// System.Link.TargetParsingPath
    const TARGET: PROPERTYKEY = PROPERTYKEY { fmtid: GUID::from_u128(0xB9B4B3FC_2B51_4A42_B5D8_324146AFCF25), pid: 2 };
    let _com = Com::new();
    unsafe {
        let folder: IShellItem = SHGetKnownFolderItem(&FOLDERID_AppsFolder, KF_FLAG_DEFAULT, None)?;
        let list: IEnumShellItems = folder.BindToHandler(None, &BHID_EnumItems)?;
        let mut out = Vec::new();
        loop {
            let mut one = [None];
            let mut n = 0;
            if list.Next(&mut one, Some(&mut n)).is_err() || n == 0 { break; }
            let Some(i) = one[0].take() else { break };
            let (Ok(name), Ok(id)) = (i.GetDisplayName(SIGDN_NORMALDISPLAY), i.GetDisplayName(SIGDN_PARENTRELATIVEPARSING)) else { continue };
            let (name, id) = (take(name), take(id));
            use windows::core::Interface;
            let path = i.cast::<IShellItem2>().and_then(|i| i.GetString(&TARGET)).map(|p| take(p)).unwrap_or_default();
            if !name.is_empty() && !id.is_empty() { out.push(App { name, id, path }); }
        }
        Ok(out)
    }
}

type Cache = Option<(Instant, Arc<Vec<App>>)>;
static APPS: Mutex<Cache> = Mutex::new(None);

/// Applications known now; a list older than a minute is read again in the background.
pub fn all() -> Arc<Vec<App>> {
    static READING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    use std::sync::atomic::Ordering::SeqCst;
    let now = APPS.lock().unwrap_or_else(|e| e.into_inner()).clone();
    match now {
        Some((t, l)) => {
            if t.elapsed() > Duration::from_secs(60) && !READING.swap(true, SeqCst) {
                std::thread::spawn(|| { refresh(); READING.store(false, SeqCst); });
            }
            l
        }
        None => refresh(),
    }
}

fn refresh() -> Arc<Vec<App>> {
    let l = Arc::new(read_all().unwrap_or_default());
    *APPS.lock().unwrap_or_else(|e| e.into_inner()) = Some((Instant::now(), l.clone()));
    l
}

pub struct Win { pub hwnd: isize, pub title: String, pub app: String }

/// Windows that Alt+Tab would show, front one first.
pub fn windows() -> Vec<Win> {
    unsafe extern "system" fn each(h: HWND, p: LPARAM) -> BOOL {
        let ex = WINDOW_EX_STYLE(GetWindowLongW(h, GWL_EXSTYLE) as u32);
        let mut cloaked = 0u32;
        let _ = DwmGetWindowAttribute(h, DWMWA_CLOAKED, &mut cloaked as *mut _ as *mut _, 4);
        let owned = GetWindow(h, GW_OWNER).map(|o| !o.is_invalid()).unwrap_or(false);
        // 2: on another virtual desktop, still reachable.
        if IsWindowVisible(h).as_bool() && matches!(cloaked, 0 | 2) && (ex.contains(WS_EX_APPWINDOW) || !ex.contains(WS_EX_TOOLWINDOW) && !owned) {
            let mut t = [0u16; 300];
            let n = GetWindowTextW(h, &mut t) as usize;
            if n > 0 { (*(p.0 as *mut Vec<(isize, String)>)).push((h.0 as isize, String::from_utf16_lossy(&t[..n]))); }
        }
        true.into()
    }
    let mut l: Vec<(isize, String)> = Vec::new();
    unsafe { let _ = EnumWindows(Some(each), LPARAM(&mut l as *mut _ as isize)); }
    let me = std::process::id();
    l.into_iter().filter_map(|(hwnd, title)| {
        let pid = window_pid(HWND(hwnd as *mut _));
        let popup = pid == me && super::panel::is_ours(hwnd);
        (!popup).then(|| Win { hwnd, title, app: process_name(pid) })
    }).filter(|w| w.app != "progman" && w.title != "Program Manager").collect()
}

/// PNG of the icon of an application (`shell:AppsFolder\…`) or a file, as a data address.
pub fn icon(name: &str) -> Option<String> {
    static KNOWN: Mutex<Option<HashMap<String, Option<String>>>> = Mutex::new(None);
    if let Some(i) = KNOWN.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_default().get(name) { return i.clone(); }
    let i = read_icon(name).ok().map(|b| { use base64::Engine; format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(b)) });
    let mut k = KNOWN.lock().unwrap_or_else(|e| e.into_inner());
    let k = k.get_or_insert_default();
    if k.len() > 1500 { k.clear(); }
    k.insert(name.into(), i.clone());
    i
}

fn read_icon(name: &str) -> Result<Vec<u8>, String> {
    const N: i32 = 48;
    let _com = Com::new();
    unsafe {
        let f: IShellItemImageFactory = SHCreateItemFromParsingName(&HSTRING::from(name), None).map_err(|e| e.message())?;
        let bmp = f.GetImage(SIZE { cx: N, cy: N }, SIIGBF_ICONONLY | SIIGBF_RESIZETOFIT).map_err(|e| e.message())?;
        let mut d = BITMAP::default();
        GetObjectW(bmp.into(), std::mem::size_of::<BITMAP>() as i32, Some(&mut d as *mut _ as *mut _));
        let (w, h) = (d.bmWidth.clamp(1, 512), d.bmHeight.clamp(1, 512));
        let mut info = BITMAPINFO::default();
        info.bmiHeader = BITMAPINFOHEADER { biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32, biWidth: w, biHeight: -h, biPlanes: 1, biBitCount: 32, biCompression: BI_RGB.0, ..Default::default() };
        let mut px = vec![0u8; (w * h * 4) as usize];
        let dc = GetDC(None);
        let n = GetDIBits(dc, bmp, 0, h as u32, Some(px.as_mut_ptr() as *mut _), &mut info, DIB_RGB_COLORS);
        ReleaseDC(None, dc);
        let _ = DeleteObject(bmp.into());
        if n == 0 { return Err("Icône illisible.".into()); }
        let opaque = px.chunks(4).all(|p| p[3] == 0); // old icons have no transparency
        for p in px.chunks_mut(4) {
            p.swap(0, 2);
            match p[3] {
                _ if opaque => p[3] = 255,
                0 => {}
                a => for c in &mut p[..3] { *c = (*c as u32 * 255 / a as u32).min(255) as u8; },
            }
        }
        let mut out = std::io::Cursor::new(Vec::new());
        image::RgbaImage::from_raw(w as u32, h as u32, px).ok_or("Icône illisible.")?.write_to(&mut out, image::ImageFormat::Png).map_err(|e| e.to_string())?;
        Ok(out.into_inner())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_start_menu() {
        let l = all();
        assert!(l.len() > 3 && l.iter().all(|a| !a.name.is_empty() && !a.id.is_empty()), "{}", l.len());
        assert!(l.iter().any(|a| a.path.to_lowercase().ends_with(".exe")));
        let i = l.iter().take(5).filter_map(|a| icon(&format!("shell:AppsFolder\\{}", a.id))).count();
        assert!(i > 0);
        assert!(icon("Z:\\absent\\x.y").is_none());
    }

    #[test]
    fn windows_have_a_title() {
        assert!(windows().iter().all(|w| !w.title.is_empty() && w.hwnd != 0));
    }
}