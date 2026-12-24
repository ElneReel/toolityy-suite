//! Starts a program or opens an address, also used by the launcher.

use super::{process_path, window_pid};
use serde_json::Value;
use windows::core::{w, BOOL, HSTRING, PCWSTR};
use windows::Win32::Foundation::*;
use windows::Win32::System::Threading::*;
use windows::Win32::UI::Shell::*;
use windows::Win32::UI::WindowsAndMessaging::*;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Again { Show, Start, Nothing, Close, Kill }

#[derive(Debug, Clone, PartialEq)]
pub struct Run {
    pub path: String,
    pub args: String,
    pub dir: String,
    pub admin: bool,
    /// normal, hidden, minimized, maximized
    pub window: SHOW_WINDOW_CMD,
    pub again: Again,
}

/// Addresses we accept to open: no script, no unknown protocol without a letter.
pub fn is_address(u: &str) -> bool {
    let Some((scheme, rest)) = u.split_once(':') else { return false };
    let s = scheme.to_ascii_lowercase();
    s.len() > 1 && s.starts_with(|c: char| c.is_ascii_alphabetic()) && s.chars().all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c))
        && !rest.is_empty() && (!matches!(s.as_str(), "http" | "https") || rest.strip_prefix("//").map(|h| h.starts_with(|c: char| c.is_alphanumeric() || c == '[')).unwrap_or(false)) && !matches!(s.as_str(), "javascript" | "vbscript" | "data") && !u.chars().any(|c| c.is_control() || c == '"')
}

impl Run {
    pub fn file(path: &str) -> Run {
        Run { path: path.into(), args: String::new(), dir: String::new(), admin: false, window: SW_SHOWNORMAL, again: Again::Start }
    }

    pub fn address(u: &str) -> Result<Run, String> {
        let u = if u.contains(':') { u.to_string() } else { format!("https://{u}") };
        if !is_address(&u) || u.len() > 4000 || u.contains(' ') {
            return Err("Cette adresse n’est pas valable.".into());
        }
        Ok(Run::file(&u))
    }

    pub fn read(v: &Value) -> Result<Run, String> {
        let s = |k: &str| v[k].as_str().unwrap_or("").trim().to_string();
        let path = s("path").trim_matches('"').to_string();
        if path.is_empty() || path.contains(['\0', '"', '\n']) {
            return Err("Choisissez le programme à ouvrir.".into());
        }
        Ok(Run {
            path, args: s("args"), dir: s("dir"), admin: v["admin"].as_bool().unwrap_or(false),
            window: match s("window").as_str() { "hidden" => SW_HIDE, "min" => SW_SHOWMINNOACTIVE, "max" => SW_SHOWMAXIMIZED, _ => SW_SHOWNORMAL },
            again: match s("again").as_str() { "start" => Again::Start, "nothing" => Again::Nothing, "close" => Again::Close, "kill" => Again::Kill, _ => Again::Show },
        })
    }

    /// Follows what was asked when the program is already open.
    pub fn start(&self) {
        let full = expand(&self.path);
        if self.again != Again::Start {
            let wins = windows_of(&full);
            if let Some((h, pid)) = wins.first().copied() {
                match self.again {
                    Again::Show => bring(HWND(h as *mut _)),
                    Again::Close => for (h, _) in wins { unsafe { let _ = PostMessageW(Some(HWND(h as *mut _)), WM_CLOSE, WPARAM(0), LPARAM(0)); } },
                    Again::Kill => unsafe {
                        if let Ok(p) = OpenProcess(PROCESS_TERMINATE, false, pid) {
                            let _ = TerminateProcess(p, 1);
                            let _ = CloseHandle(p);
                        }
                    },
                    _ => {}
                }
                return;
            }
        }
        let _ = self.open();
    }

    pub fn open(&self) -> Result<(), String> {
        let path = expand(&self.path);
        let dir = match expand(&self.dir) {
            d if !d.is_empty() => d,
            _ => std::path::Path::new(&path).parent().filter(|p| p.is_absolute()).map(|p| p.display().to_string()).unwrap_or_default(),
        };
        let (file, args, dir) = (HSTRING::from(&path), HSTRING::from(expand(&self.args)), HSTRING::from(dir));
        unsafe {
            let com = windows::Win32::System::Com::CoInitializeEx(None, windows::Win32::System::Com::COINIT_APARTMENTTHREADED);
            let mut i = SHELLEXECUTEINFOW {
                cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
                fMask: SEE_MASK_FLAG_NO_UI | SEE_MASK_NOASYNC,
                lpVerb: if self.admin { w!("runas") } else { PCWSTR::null() },
                lpFile: PCWSTR(file.as_ptr()),
                lpParameters: PCWSTR(args.as_ptr()),
                lpDirectory: if dir.is_empty() { PCWSTR::null() } else { PCWSTR(dir.as_ptr()) },
                nShow: self.window.0,
                ..Default::default()
            };
            let r = ShellExecuteExW(&mut i);
            if com.is_ok() { windows::Win32::System::Com::CoUninitialize(); }
            r.map_err(|e| match WIN32_ERROR::from_error(&e) {
                Some(ERROR_CANCELLED) => "Vous avez refusé l’autorisation.".into(),
                Some(ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND) => format!("Introuvable : {}", self.path),
                _ => format!("Impossible d’ouvrir : {}", e.message()),
            })
        }
    }
}

/// Replaces %VARIABLES%.
pub fn expand(s: &str) -> String {
    use windows::Win32::System::Environment::ExpandEnvironmentStringsW;
    if !s.contains('%') {
        return s.to_string();
    }
    let h = HSTRING::from(s);
    unsafe {
        let mut buf = vec![0u16; ExpandEnvironmentStringsW(&h, None) as usize + 1];
        let n = ExpandEnvironmentStringsW(&h, Some(&mut buf)) as usize;
        if n == 0 || n > buf.len() { s.to_string() } else { String::from_utf16_lossy(&buf[..n - 1]) }
    }
}

/// Visible windows of a program, front one first.
fn windows_of(path: &str) -> Vec<(isize, u32)> {
    unsafe extern "system" fn each(h: HWND, p: LPARAM) -> BOOL {
        if IsWindowVisible(h).as_bool() && GetWindowTextLengthW(h) > 0 { (*(p.0 as *mut Vec<isize>)).push(h.0 as isize); }
        true.into()
    }
    let want = path.rsplit(['\\', '/']).next().unwrap_or(path).to_lowercase();
    let want = if want.ends_with(".lnk") { link_target(path).map(|t| t.rsplit('\\').next().unwrap_or("").to_lowercase()).unwrap_or(want) } else if want.contains('.') { want } else { want + ".exe" };
    let mut all: Vec<isize> = Vec::new();
    unsafe { let _ = EnumWindows(Some(each), LPARAM(&mut all as *mut _ as isize)); }
    all.into_iter().map(|h| (h, window_pid(HWND(h as *mut _)))).filter(|(_, pid)| process_path(*pid).map(|p| p.to_lowercase().ends_with(&format!("\\{want}"))).unwrap_or(false)).collect()
}

/// Program behind a shortcut file.
pub fn link_target(path: &str) -> Option<String> {
    use windows::core::Interface;
    use windows::Win32::System::Com::*;
    unsafe {
        let com = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let r = (|| {
            let l: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
            l.cast::<IPersistFile>().ok()?.Load(&HSTRING::from(path), STGM_READ).ok()?;
            let mut buf = [0u16; 1024];
            l.GetPath(&mut buf, std::ptr::null_mut(), SLGP_RAWPATH.0 as u32).ok()?;
            let n = buf.iter().position(|c| *c == 0)?;
            (n > 0).then(|| expand(&String::from_utf16_lossy(&buf[..n])))
        })();
        if com.is_ok() { CoUninitialize(); }
        r
    }
}

/// Shows a window in front of the others.
pub fn bring(h: HWND) {
    unsafe {
        if IsIconic(h).as_bool() {
            let _ = ShowWindowAsync(h, SW_RESTORE);
        }
        if !SetForegroundWindow(h).as_bool() {
            // Windows only lets the program that got the last key do it: borrow that right.
            super::super::super::engine::send_keys(&[(0xFF, true), (0xFF, false)]);
            let _ = SetForegroundWindow(h);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses() {
        assert_eq!(Run::address("toolityy.com").unwrap().path, "https://toolityy.com");
        for u in ["mailto:a@b.c", "ms-settings:display", "https://a.b/c?d=e"] { assert!(Run::address(u).is_ok(), "{u}"); }
        for u in ["", "javascript:alert(1)", "data:text/html,x", "c:\\x", "http://a b", "https://a\"b"] { assert!(Run::address(u).is_err(), "{u}"); }
    }

    #[test]
    fn programs() {
        assert!(expand("%SystemRoot%\\x").to_lowercase().ends_with("windows\\x"));
        assert_eq!(expand("100 % sûr"), "100 % sûr");
        let r = Run::read(&serde_json::json!({ "path": "\"C:\\a b.exe\"", "window": "max" })).unwrap();
        assert_eq!((r.path.as_str(), r.window, r.again), ("C:\\a b.exe", SW_SHOWMAXIMIZED, Again::Show));
        assert!(Run::file("Z:\\nexiste\\pas.exe").open().is_err());
    }
}