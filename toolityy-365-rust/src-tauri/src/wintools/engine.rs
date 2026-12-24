//! The one thread that owns global shortcuts, keyboard/mouse hooks and the tools.
//!
//! Rules for tools: every callback returns at once (Windows drops slow hooks and the whole
//! PC feels it). Anything that waits or shows a modal screen runs on its own thread.

use super::hotkey::Hotkey;
use super::{config, effective_hotkey, tools};
use serde_json::Value;
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use std::sync::{Mutex, OnceLock};
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::*;
use windows::Win32::System::DataExchange::COPYDATASTRUCT;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::{CreateMutexW, WaitForSingleObject, INFINITE};
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::*;

const CLASS: PCWSTR = w!("ToolityySuiteWinTools");
const WM_TASK: u32 = WM_APP + 1;
const COPY_ID: usize = 0x5453; // "TS"
const MENU_PREFIX: &str = "menu\n";
/// Marks the keys and clicks we send ourselves, so that our hooks ignore them.
pub const OWN_INPUT: usize = 0x544F_4F4C;

#[derive(Debug, Clone, Copy)]
pub struct KeyEvent {
    pub vk: u16,
    pub scan: u32,
    pub extended: bool,
    pub down: bool,
    /// Sent by a program, not by the keyboard.
    pub injected: bool,
    pub time: u32,
}

#[derive(Debug, Clone, Copy)]
pub struct MouseEvent {
    /// WM_MOUSEMOVE, WM_LBUTTONDOWN, WM_MOUSEWHEEL…
    pub msg: u32,
    pub pt: POINT,
    pub data: i16,
    pub injected: bool,
    pub time: u32,
}

/// A tool living on the engine thread. It exists only while it is switched on.
pub trait Tool {
    fn on_hotkey(&mut self, _action: &str) {}
    fn wants_keyboard(&self) -> bool { false }
    fn wants_mouse(&self) -> bool { false }
    /// True swallows the key.
    fn on_key(&mut self, _e: &KeyEvent) -> bool { false }
    /// True swallows the event. Never swallow a "down" without its "up".
    fn on_mouse(&mut self, _e: &MouseEvent) -> bool { false }
    /// Milliseconds between two `on_timer`, 0 for none. Read again after each event.
    fn timer_ms(&self) -> u32 { 0 }
    fn on_timer(&mut self) {}
    /// New options without a restart of the tool; false recreates it.
    fn on_opts(&mut self, _opts: &Value) -> bool { false }
}

type Task = Box<dyn FnOnce(&mut Engine) + Send>;

pub struct Engine {
    hwnd: HWND,
    pub active: HashMap<&'static str, Box<dyn Tool>>,
    opts: HashMap<&'static str, Value>,
    hotkeys: HashMap<i32, (&'static str, &'static str)>,
    next_hotkey: i32,
    kb_hook: Option<HHOOK>,
    mouse_hook: Option<HHOOK>,
    timers: HashMap<usize, (&'static str, u32)>,
}

thread_local!(static ENGINE: RefCell<Option<Engine>> = const { RefCell::new(None) });
static HWND_: AtomicIsize = AtomicIsize::new(0);
static OWNER: AtomicBool = AtomicBool::new(false);
static TASKS: Mutex<Vec<Task>> = Mutex::new(Vec::new());
static TAKEN: Mutex<Option<HashSet<String>>> = Mutex::new(None);
static APP: OnceLock<tauri::AppHandle> = OnceLock::new();

pub fn app() -> Option<&'static tauri::AppHandle> {
    APP.get()
}

pub fn is_owner() -> bool {
    OWNER.load(Ordering::SeqCst)
}

pub fn taken_hotkeys() -> HashSet<String> {
    TAKEN.lock().unwrap_or_else(|e| e.into_inner()).clone().unwrap_or_default()
}

pub fn powertoys_running() -> bool {
    let mut sys = sysinfo::System::new();
    sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
    sys.processes().values().any(|p| p.name().eq_ignore_ascii_case("PowerToys.exe"))
}

/// Runs something on the engine thread.
pub fn post(task: Task) -> bool {
    let h = HWND_.load(Ordering::SeqCst);
    if h == 0 {
        return false;
    }
    TASKS.lock().unwrap_or_else(|e| e.into_inner()).push(task);
    unsafe { PostMessageW(Some(HWND(h as *mut _)), WM_TASK, WPARAM(0), LPARAM(0)).is_ok() }
}

/// Runs something on the engine thread and waits for the answer.
pub fn call<R: Send + 'static>(f: impl FnOnce(&mut Engine) -> R + Send + 'static) -> Option<R> {
    let (tx, rx) = std::sync::mpsc::channel();
    post(Box::new(move |e| { let _ = tx.send(f(e)); })).then(|| rx.recv_timeout(std::time::Duration::from_secs(5)).ok()).flatten()
}

pub fn reload() {
    let _ = call(|e| e.apply());
}

pub fn run_action(id: &str, action: &str) -> Result<(), String> {
    let (id, action) = (id.to_string(), action.to_string());
    call(move |e| {
        let info = tools::INFOS.iter().find(|i| i.id == id).ok_or("Outil inconnu.")?;
        if !info.hotkeys.iter().any(|(a, _)| *a == action) {
            return Err("Action inconnue.".to_string());
        }
        match e.active.get_mut(info.id) {
            Some(t) => { t.on_hotkey(&action); e.sync(); Ok(()) }
            None => Err("Activez d’abord cet outil.".into()),
        }
    }).unwrap_or_else(|| Err("Les outils Windows sont déjà gérés par une autre fenêtre de Toolityy Suite.".into()))
}

impl Engine {
    /// Makes the running tools match the settings.
    fn apply(&mut self) {
        let cfg = config();
        for id in self.hotkeys.keys().copied().collect::<Vec<_>>() {
            unsafe { let _ = UnregisterHotKey(Some(self.hwnd), id); }
        }
        self.hotkeys.clear();
        let mut taken = HashSet::new();
        for info in tools::INFOS {
            let c = cfg.tools.get(info.id);
            if !c.map(|c| c.enabled).unwrap_or(false) {
                self.active.remove(info.id);
                self.opts.remove(info.id);
                continue;
            }
            let opts = c.map(|c| c.opts.clone()).unwrap_or(Value::Null);
            let same = self.active.contains_key(info.id) && self.opts.get(info.id) == Some(&opts);
            if !same {
                let kept = self.active.get_mut(info.id).map(|t| guard(|| t.on_opts(&opts)).unwrap_or(false)).unwrap_or(false);
                if !kept {
                    self.active.remove(info.id); // dropped before the new one starts
                    if let Some(t) = guard(|| tools::create(info.id, &opts)).flatten() {
                        self.active.insert(info.id, t);
                    }
                }
                self.opts.insert(info.id, opts);
            }
            if !self.active.contains_key(info.id) {
                continue;
            }
            for (action, _) in info.hotkeys {
                let Some(h) = Hotkey::parse(&effective_hotkey(info, c, action)) else { continue };
                let mut m = MOD_NOREPEAT;
                for (on, f) in [(h.win, MOD_WIN), (h.ctrl, MOD_CONTROL), (h.alt, MOD_ALT), (h.shift, MOD_SHIFT)] {
                    if on { m |= f; }
                }
                self.next_hotkey = if self.next_hotkey >= 0xBFFF { 1 } else { self.next_hotkey + 1 };
                if unsafe { RegisterHotKey(Some(self.hwnd), self.next_hotkey, m, h.vk as u32) }.is_ok() {
                    self.hotkeys.insert(self.next_hotkey, (info.id, action));
                } else {
                    taken.insert(format!("{}/{}", info.id, action));
                }
            }
        }
        *TAKEN.lock().unwrap_or_else(|e| e.into_inner()) = Some(taken);
        self.sync();
    }

    /// Hooks and timers exist only while a tool asks for them.
    pub fn sync(&mut self) {
        let (kb, ms) = (self.active.values().any(|t| t.wants_keyboard()), self.active.values().any(|t| t.wants_mouse()));
        unsafe {
            let module = GetModuleHandleW(None).ok().map(|m| HINSTANCE(m.0));
            if kb && self.kb_hook.is_none() {
                self.kb_hook = SetWindowsHookExW(WH_KEYBOARD_LL, Some(kb_proc), module, 0).ok();
            } else if !kb {
                if let Some(h) = self.kb_hook.take() { let _ = UnhookWindowsHookEx(h); }
            }
            if ms && self.mouse_hook.is_none() {
                self.mouse_hook = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_proc), module, 0).ok();
            } else if !ms {
                if let Some(h) = self.mouse_hook.take() { let _ = UnhookWindowsHookEx(h); }
            }
            for (i, info) in tools::INFOS.iter().enumerate() {
                let (key, want) = (i + 1, self.active.get(info.id).map(|t| t.timer_ms()).unwrap_or(0));
                let now = self.timers.get(&key).map(|t| t.1).unwrap_or(0);
                if want != now {
                    if want == 0 {
                        let _ = KillTimer(Some(self.hwnd), key);
                        self.timers.remove(&key);
                    } else {
                        SetTimer(Some(self.hwnd), key, want, None);
                        self.timers.insert(key, (info.id, want));
                    }
                }
            }
        }
    }
}

/// A tool that fails must not take the keyboard down with it.
fn guard<R>(f: impl FnOnce() -> R) -> Option<R> {
    catch_unwind(AssertUnwindSafe(f)).ok()
}

/// None while the engine is already busy (a tool pumped messages): the event is let through.
fn with_engine<R>(f: impl FnOnce(&mut Engine) -> R) -> Option<R> {
    guard(|| ENGINE.with(|c| c.try_borrow_mut().ok().and_then(|mut e| e.as_mut().map(f)))).flatten()
}

unsafe extern "system" fn kb_proc(code: i32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        let k = &*(lp.0 as *const KBDLLHOOKSTRUCT);
        if k.dwExtraInfo != OWN_INPUT {
            let ev = KeyEvent {
                vk: k.vkCode as u16,
                scan: k.scanCode,
                extended: k.flags.contains(LLKHF_EXTENDED),
                down: matches!(wp.0 as u32, WM_KEYDOWN | WM_SYSKEYDOWN),
                injected: k.flags.contains(LLKHF_INJECTED),
                time: k.time,
            };
            if with_engine(|e| dispatch(e, |t| t.wants_keyboard() && t.on_key(&ev))).unwrap_or(false) {
                return LRESULT(1);
            }
        }
    }
    CallNextHookEx(None, code, wp, lp)
}

unsafe extern "system" fn mouse_proc(code: i32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        let m = &*(lp.0 as *const MSLLHOOKSTRUCT);
        if m.dwExtraInfo != OWN_INPUT {
            let ev = MouseEvent { msg: wp.0 as u32, pt: m.pt, data: (m.mouseData >> 16) as i16, injected: m.flags & LLMHF_INJECTED != 0, time: m.time };
            if with_engine(|e| dispatch(e, |t| t.wants_mouse() && t.on_mouse(&ev))).unwrap_or(false) {
                return LRESULT(1);
            }
        }
    }
    CallNextHookEx(None, code, wp, lp)
}

/// Every tool sees the event, in the order of INFOS, until one swallows it.
fn dispatch(e: &mut Engine, mut f: impl FnMut(&mut Box<dyn Tool>) -> bool) -> bool {
    let before: Vec<u32> = tools::INFOS.iter().map(|i| e.active.get(i.id).map(|t| t.timer_ms()).unwrap_or(0)).collect();
    let eaten = tools::INFOS.iter().any(|i| e.active.get_mut(i.id).map(&mut f).unwrap_or(false));
    let after = tools::INFOS.iter().map(|i| e.active.get(i.id).map(|t| t.timer_ms()).unwrap_or(0));
    if before.into_iter().ne(after) {
        e.sync();
    }
    eaten
}

unsafe extern "system" fn wnd_proc(h: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    match msg {
        WM_HOTKEY => {
            with_engine(|e| {
                if let Some((id, action)) = e.hotkeys.get(&(wp.0 as i32)).copied() {
                    if let Some(t) = e.active.get_mut(id) { t.on_hotkey(action); }
                    e.sync();
                }
            });
            LRESULT(0)
        }
        WM_TIMER => {
            with_engine(|e| {
                if let Some((id, _)) = e.timers.get(&wp.0).copied() {
                    if let Some(t) = e.active.get_mut(id) { t.on_timer(); }
                    e.sync();
                }
            });
            LRESULT(0)
        }
        WM_TASK => {
            let list = std::mem::take(&mut *TASKS.lock().unwrap_or_else(|e| e.into_inner()));
            for t in list {
                with_engine(t);
            }
            LRESULT(0)
        }
        WM_COPYDATA => {
            let c = &*(lp.0 as *const COPYDATASTRUCT);
            if c.dwData != COPY_ID || c.cbData > 65_534 {
                return LRESULT(0);
            }
            let text = if c.cbData == 0 { String::new() } else { String::from_utf16_lossy(std::slice::from_raw_parts(c.lpData as *const u16, c.cbData as usize / 2)) };
            LRESULT(guard(|| match text.strip_prefix(MENU_PREFIX) {
                Some(t) => {
                    let p: Vec<&str> = t.splitn(3, '\n').collect();
                    app().map(|a| p.len() == 3 && { super::menu_file(a, p[0], p[1], p[2]); true }).unwrap_or(false)
                }
                None => take_over(&text),
            }).unwrap_or(false) as isize)
        }
        _ => DefWindowProcW(h, msg, wp, lp),
    }
}

/// A second start of the program: when our window is hidden, show it instead.
fn take_over(file: &str) -> bool {
    use tauri::{Emitter, Manager};
    let Some(app) = app() else { return false };
    let Some(w) = app.get_webview_window("main") else { return false };
    // Asking the window from here would wait for the main thread: use the native call.
    if w.hwnd().map(|h| unsafe { IsWindowVisible(HWND(h.0)) }.as_bool()).unwrap_or(true) {
        return false;
    }
    super::show_main(app);
    if !file.is_empty() {
        let _ = app.emit_to("main", "wt-open-file", file.to_string());
    }
    true
}

/// True when a hidden copy of the program took this start: the new process can stop.
pub fn hand_over(file: Option<&str>) -> bool {
    let Ok(h) = (unsafe { FindWindowExW(Some(HWND_MESSAGE), None, CLASS, PCWSTR::null()) }) else { return false };
    let text: Vec<u16> = file.unwrap_or("").encode_utf16().collect();
    let c = COPYDATASTRUCT { dwData: COPY_ID, cbData: (text.len() * 2) as u32, lpData: text.as_ptr() as *mut _ };
    let mut answer = 0usize;
    let ok = unsafe {
        let mut pid = 0;
        GetWindowThreadProcessId(h, Some(&mut pid));
        let _ = AllowSetForegroundWindow(pid);
        SendMessageTimeoutW(h, WM_COPYDATA, WPARAM(0), LPARAM(&c as *const _ as isize), SMTO_ABORTIFHUNG, 3000, Some(&mut answer))
    };
    ok.0 != 0 && answer == 1
}

/// Gives a file of the right-click menu to the running program. False: this copy has to do the job.
pub fn hand_over_menu(tool: &str, verb: &str, file: &str) -> bool {
    let text = format!("{MENU_PREFIX}{tool}\n{verb}\n{file}");
    // Windows starts one copy per file: only one of them becomes the program, the others wait for it.
    let first = unsafe {
        let m = CreateMutexW(None, false, w!("Local\\ToolityySuiteMenuStart"));
        let mine = GetLastError() != ERROR_ALREADY_EXISTS;
        std::mem::forget(m); // kept until the process ends
        mine
    };
    for _ in 0..if first { 1 } else { 150 } {
        if hand_over(Some(&text)) {
            return true;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    false
}

/// Starts the engine. A second copy of the program waits for its turn.
pub fn start(app: tauri::AppHandle) {
    if APP.set(app).is_err() {
        return;
    }
    let _ = std::thread::Builder::new().name("wintools".into()).spawn(|| unsafe {
        use windows::Win32::UI::HiDpi::{SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};
        SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let Ok(mutex) = CreateMutexW(None, false, w!("Local\\ToolityySuiteWinTools")) else { return };
        let _ = WaitForSingleObject(mutex, INFINITE);
        let Some(hwnd) = message_window() else { return };
        ENGINE.with(|c| *c.borrow_mut() = Some(Engine { hwnd, active: HashMap::new(), opts: HashMap::new(), hotkeys: HashMap::new(), next_hotkey: 0, kb_hook: None, mouse_hook: None, timers: HashMap::new() }));
        HWND_.store(hwnd.0 as isize, Ordering::SeqCst);
        OWNER.store(true, Ordering::SeqCst);
        with_engine(|e| e.apply());
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    });
}

unsafe fn message_window() -> Option<HWND> {
    let module = GetModuleHandleW(None).ok()?;
    let class = WNDCLASSW { lpfnWndProc: Some(wnd_proc), hInstance: module.into(), lpszClassName: CLASS, ..Default::default() };
    RegisterClassW(&class);
    CreateWindowExW(WINDOW_EX_STYLE(0), CLASS, w!(""), WINDOW_STYLE(0), 0, 0, 0, 0, Some(HWND_MESSAGE), None, Some(module.into()), None).ok()
}

/// Undoes what the tools changed in Windows (hidden cursor, blocked sleep…).
pub fn shutdown() {
    let _ = call(|e| {
        e.active.clear();
        e.sync();
    });
}

/// Sends keys marked as ours: (virtual key, down).
pub fn send_keys(keys: &[(u16, bool)]) {
    let list: Vec<INPUT> = keys.iter().map(|(vk, down)| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(*vk), wScan: 0, dwFlags: if *down { KEYBD_EVENT_FLAGS(0) } else { KEYEVENTF_KEYUP }, time: 0, dwExtraInfo: OWN_INPUT } },
    }).collect();
    unsafe { SendInput(&list, std::mem::size_of::<INPUT>() as i32); }
}

/// Types text in the active window, whatever the keyboard layout.
pub fn send_text(text: &str) {
    let list: Vec<INPUT> = text.encode_utf16().flat_map(|u| [KEYEVENTF_UNICODE, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP].map(|f| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(0), wScan: u, dwFlags: f, time: 0, dwExtraInfo: OWN_INPUT } },
    })).collect();
    unsafe { SendInput(&list, std::mem::size_of::<INPUT>() as i32); }
}
