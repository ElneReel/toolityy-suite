//! Proof of identity with the password of the Windows account, in the system's
//! own dialog, for computers without Windows Hello.

pub enum Check {
    Confirmed,
    Refused,
    /// The account has no password: Windows cannot tell the owner from anyone else.
    NoPassword,
}

#[cfg(not(windows))]
pub fn check_account(_reason: &str) -> Check {
    Check::NoPassword
}

#[cfg(windows)]
pub fn check_account(reason: &str) -> Check {
    win::check(reason)
}

#[cfg(windows)]
mod win {
    use super::Check;
    use std::ffi::c_void;
    use std::ptr::{null, null_mut};
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{CloseHandle, GetLastError, HANDLE};
    use windows::Win32::Security::{EqualSid, GetTokenInformation, LogonUserW, TokenUser, LOGON32_LOGON, LOGON32_PROVIDER, TOKEN_QUERY, TOKEN_USER};
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    use zeroize::Zeroize;

    #[repr(C)]
    struct CredUiInfo {
        size: u32,
        parent: *mut c_void,
        message: *const u16,
        caption: *const u16,
        banner: *mut c_void,
    }

    #[link(name = "credui")]
    extern "system" {
        fn CredUIPromptForWindowsCredentialsW(
            info: *const CredUiInfo, error: u32, package: *mut u32, input: *const c_void, input_size: u32,
            output: *mut *mut c_void, output_size: *mut u32, save: *mut i32, flags: u32,
        ) -> u32;
        fn CredUnPackAuthenticationBufferW(
            flags: u32, buffer: *const c_void, size: u32, user: *mut u16, user_len: *mut u32,
            domain: *mut u16, domain_len: *mut u32, password: *mut u16, password_len: *mut u32,
        ) -> i32;
    }
    #[link(name = "ole32")]
    extern "system" {
        fn CoTaskMemFree(p: *mut c_void);
    }

    const CURRENT_USER_ONLY: u32 = 0x200;
    const WRONG_PASSWORD: u32 = 1326;
    const ACCOUNT_RESTRICTION: u32 = 1327;

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain([0]).collect()
    }

    struct Token(HANDLE);
    impl Drop for Token {
        fn drop(&mut self) {
            unsafe { let _ = CloseHandle(self.0); }
        }
    }

    /// Err holds the Windows error code.
    fn logon(user: &[u16], domain: Option<&[u16]>, password: &[u16]) -> Result<Token, u32> {
        let mut last = 0;
        // Interactive, then network: some accounts only allow one of them.
        for kind in [2u32, 3] {
            let mut h = HANDLE::default();
            let r = unsafe {
                LogonUserW(PCWSTR(user.as_ptr()), domain.map_or(PCWSTR::null(), |d| PCWSTR(d.as_ptr())), PCWSTR(password.as_ptr()), LOGON32_LOGON(kind), LOGON32_PROVIDER(0), &mut h)
            };
            if r.is_ok() {
                return Ok(Token(h));
            }
            last = unsafe { GetLastError().0 };
            // Trying again would count as a second wrong password.
            if last == WRONG_PASSWORD {
                break;
            }
        }
        Err(last)
    }

    fn user_of(t: HANDLE) -> Option<Vec<u64>> {
        let mut size = 0;
        unsafe {
            let _ = GetTokenInformation(t, TokenUser, None, 0, &mut size);
            // u64 keeps the structure aligned.
            let mut buf = vec![0u64; (size as usize).div_ceil(8)];
            GetTokenInformation(t, TokenUser, Some(buf.as_mut_ptr().cast()), size, &mut size).ok()?;
            Some(buf)
        }
    }

    /// The password of another account of the computer proves nothing.
    fn is_current_user(t: &Token) -> bool {
        let mut h = HANDLE::default();
        if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut h) }.is_err() {
            return false;
        }
        let me = Token(h);
        let (Some(a), Some(b)) = (user_of(t.0), user_of(me.0)) else { return false };
        unsafe { EqualSid((*a.as_ptr().cast::<TOKEN_USER>()).User.Sid, (*b.as_ptr().cast::<TOKEN_USER>()).User.Sid).is_ok() }
    }

    fn has_no_password() -> bool {
        let user = wide(&std::env::var("USERNAME").unwrap_or_default());
        !matches!(logon(&user, Some(&wide(".")), &[0]), Err(e) if e != ACCOUNT_RESTRICTION)
    }

    pub fn check(reason: &str) -> Check {
        if has_no_password() {
            return Check::NoPassword;
        }
        let (message, caption) = (wide(reason), wide("Toolityy Suite"));
        let mut error = 0;
        for _ in 0..3 {
            let info = CredUiInfo {
                size: std::mem::size_of::<CredUiInfo>() as u32,
                parent: unsafe { windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow() }.0,
                message: message.as_ptr(),
                caption: caption.as_ptr(),
                banner: null_mut(),
            };
            let (mut package, mut out, mut size) = (0u32, null_mut::<c_void>(), 0u32);
            let r = unsafe { CredUIPromptForWindowsCredentialsW(&info, error, &mut package, null(), 0, &mut out, &mut size, null_mut(), CURRENT_USER_ONLY) };
            if r != 0 || out.is_null() {
                return Check::Refused;
            }
            let (mut user, mut domain, mut pass) = ([0u16; 514], [0u16; 514], [0u16; 514]);
            let (mut ul, mut dl, mut pl) = (514u32, 514u32, 514u32);
            let ok = unsafe {
                let ok = CredUnPackAuthenticationBufferW(1, out, size, user.as_mut_ptr(), &mut ul, domain.as_mut_ptr(), &mut dl, pass.as_mut_ptr(), &mut pl);
                std::slice::from_raw_parts_mut(out.cast::<u8>(), size as usize).zeroize();
                CoTaskMemFree(out);
                ok != 0
            };
            let mut done = false;
            if ok {
                let text = |b: &[u16]| String::from_utf16_lossy(&b[..b.iter().position(|c| *c == 0).unwrap_or(b.len())]);
                let (full, dom) = (text(&user), text(&domain));
                let (dom, name) = match full.split_once('\\') {
                    Some((d, n)) => (Some(d.to_string()), n.to_string()),
                    None if !dom.is_empty() => (Some(dom), full),
                    None if full.contains('@') => (None, full),
                    None => (Some(".".into()), full),
                };
                match logon(&wide(&name), dom.map(|d| wide(&d)).as_deref(), &pass) {
                    Ok(t) => done = is_current_user(&t),
                    Err(e) => error = e,
                }
            }
            pass.zeroize();
            if done {
                return Check::Confirmed;
            }
            if error == 0 {
                error = WRONG_PASSWORD;
            }
        }
        Check::Refused
    }
}
