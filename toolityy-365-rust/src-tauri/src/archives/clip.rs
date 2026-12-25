//! Copy and paste of files shared with the Explorer of Windows, and its "Open with" window.

use super::*;

/// The block of memory that Windows expects: a small header, then the paths.
fn block(files: &[String]) -> Vec<u8> {
    let mut b = vec![0u8; 20];
    b[0] = 20; // where the paths start
    b[16] = 1; // paths in UTF-16
    for f in files {
        b.extend(f.encode_utf16().chain([0]).flat_map(u16::to_le_bytes));
    }
    b.extend([0, 0]);
    b
}

/// The paths of such a block.
fn paths(b: &[u8]) -> Vec<String> {
    let start = b.get(..4).map(|x| u32::from_le_bytes([x[0], x[1], x[2], x[3]]) as usize).unwrap_or(0);
    let Some(text) = b.get(start..).filter(|_| start >= 20) else { return Vec::new() };
    let text = if b[16] != 0 { String::from_utf16_lossy(&text.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect::<Vec<_>>()) } else { text.iter().map(|c| *c as char).collect() };
    text.split('\0').take_while(|p| !p.is_empty()).map(String::from).collect()
}

/// Files of the clipboard; `seq` changes each time any program copies something.
#[derive(Debug, Default, Serialize)]
pub struct Clip {
    pub files: Vec<String>,
    pub cut: bool,
    pub seq: u32,
}

#[cfg(windows)]
mod system {
    use super::*;
    use windows::core::w;
    use windows::Win32::Foundation::{GlobalFree, HANDLE, HGLOBAL, HWND};
    use windows::Win32::System::DataExchange::*;
    use windows::Win32::System::Memory::*;

    const HDROP: u32 = 15;

    struct Open;
    impl Open {
        fn new(owner: HWND) -> Result<Open, String> {
            // Another program may hold it for a moment.
            for _ in 0..10 {
                if unsafe { OpenClipboard(Some(owner)) }.is_ok() {
                    return Ok(Open);
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            Err("Le presse-papiers est utilisé par un autre programme.".into())
        }
    }
    impl Drop for Open {
        fn drop(&mut self) {
            let _ = unsafe { CloseClipboard() };
        }
    }

    fn get(format: u32) -> Option<Vec<u8>> {
        unsafe {
            let h = HGLOBAL(GetClipboardData(format).ok()?.0);
            let (size, p) = (GlobalSize(h), GlobalLock(h) as *const u8);
            if p.is_null() {
                return None;
            }
            let v = std::slice::from_raw_parts(p, size).to_vec();
            let _ = GlobalUnlock(h);
            Some(v)
        }
    }

    fn put(format: u32, data: &[u8]) -> Result<(), String> {
        unsafe {
            let h = GlobalAlloc(GMEM_MOVEABLE, data.len()).map_err(|e| e.to_string())?;
            let p = GlobalLock(h) as *mut u8;
            if p.is_null() {
                let _ = GlobalFree(Some(h));
                return Err("mémoire insuffisante".into());
            }
            std::ptr::copy_nonoverlapping(data.as_ptr(), p, data.len());
            let _ = GlobalUnlock(h);
            // Windows owns the memory once it is accepted.
            SetClipboardData(format, Some(HANDLE(h.0))).map(|_| ()).map_err(|e| {
                let _ = GlobalFree(Some(h));
                e.to_string()
            })
        }
    }

    fn effect() -> u32 {
        unsafe { RegisterClipboardFormatW(w!("Preferred DropEffect")) }
    }

    pub fn write(owner: isize, files: &[String], cut: bool) -> Result<u32, String> {
        let _open = Open::new(HWND(owner as _))?;
        unsafe { EmptyClipboard() }.map_err(|e| e.to_string())?;
        if !files.is_empty() {
            put(HDROP, &block(files))?;
            put(effect(), &if cut { 2u32 } else { 5 }.to_le_bytes())?;
        }
        Ok(unsafe { GetClipboardSequenceNumber() })
    }

    pub fn read(owner: isize) -> Result<Clip, String> {
        let seq = unsafe { GetClipboardSequenceNumber() };
        if unsafe { IsClipboardFormatAvailable(HDROP) }.is_err() {
            return Ok(Clip { seq, ..Default::default() });
        }
        let _open = Open::new(HWND(owner as _))?;
        let cut = get(effect()).and_then(|b| b.first().copied()).is_some_and(|e| e & 3 == 2);
        Ok(Clip { files: get(HDROP).map(|b| paths(&b)).unwrap_or_default(), cut, seq })
    }

    pub fn open_with(path: &Path) -> Result<(), String> {
        use windows::core::PCWSTR;
        use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};
        use windows::Win32::UI::Shell::{SHOpenWithDialog, OAIF_EXEC, OPENASINFO};
        use std::os::windows::ffi::OsStrExt;
        let w: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
        // The window of Windows wants a thread of its own.
        let r = std::thread::spawn(move || unsafe {
            let com = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
            let r = SHOpenWithDialog(None, &OPENASINFO { pcszFile: PCWSTR(w.as_ptr()), pcszClass: PCWSTR::null(), oaifInFlags: OAIF_EXEC });
            if com {
                CoUninitialize();
            }
            r
        }).join();
        match r {
            // Closed without a choice.
            Ok(Err(e)) if e.code().0 as u32 == 0x8007_04C7 => Ok(()),
            Ok(r) => r.map_err(|e| format!("Windows n’a pas pu ouvrir ce fichier ({}).", e.message())),
            Err(_) => Err("Windows n’a pas pu ouvrir ce fichier.".into()),
        }
    }
}

#[cfg(windows)]
fn owner(window: &tauri::WebviewWindow) -> Result<isize, String> {
    Ok(window.hwnd().map_err(|e| e.to_string())?.0 as isize)
}

const ONLY_WINDOWS: &str = "Disponible sous Windows seulement.";

/// Puts files in the clipboard, for this program and for the others. Gives its number.
#[tauri::command]
pub fn exp_clip_write(window: tauri::WebviewWindow, files: Vec<String>, cut: bool) -> Result<u32, String> {
    #[cfg(windows)]
    return system::write(owner(&window)?, &files, cut);
    #[cfg(not(windows))]
    {
        let _ = (window, files, cut);
        Err(ONLY_WINDOWS.into())
    }
}

#[tauri::command]
pub fn exp_clip_read(window: tauri::WebviewWindow) -> Result<Clip, String> {
    #[cfg(windows)]
    return system::read(owner(&window)?);
    #[cfg(not(windows))]
    {
        let _ = window;
        Err(ONLY_WINDOWS.into())
    }
}

/// Lets the user choose the program.
#[tauri::command]
pub async fn exp_open_with(path: String) -> Result<(), String> {
    blocking(move || {
        if !Path::new(&path).is_file() {
            return Err(format!("{path} : introuvable"));
        }
        #[cfg(windows)]
        return system::open_with(Path::new(&path));
        #[cfg(not(windows))]
        Err(ONLY_WINDOWS.into())
    }).await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Only the block: the clipboard of this PC is not touched.
    #[test]
    fn paths_come_back() {
        let files = ["C:\\Été\\a b.txt".to_string(), "\\\\srv\\x".into()];
        let b = block(&files);
        assert_eq!((b[0], b[16], b.len() % 2), (20, 1, 0));
        assert!(b.ends_with(&[0, 0, 0, 0]));
        assert_eq!(paths(&b), files);
        // The memory given by Windows can be longer.
        assert_eq!(paths(&[b, vec![0; 9]].concat()), files);
        assert!(paths(&[1, 2]).is_empty() && paths(&[0; 30]).is_empty());
        assert!(ONLY_WINDOWS.contains("Windows"));
    }
}
