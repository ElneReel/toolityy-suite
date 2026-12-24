//! Keeps the PC awake: always, for a time, until a date, or while a program runs.
//!
//! The request belongs to the engine thread, which made it: it is cancelled there on drop.

use super::super::engine::Tool;
use serde_json::{json, Value};
use std::sync::Mutex;
use windows::Win32::Foundation::*;
use windows::Win32::System::Power::{SetThreadExecutionState, ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED, EXECUTION_STATE};
use windows::Win32::System::Threading::*;

#[derive(Debug, Clone, PartialEq)]
enum Mode {
    Always,
    /// Ends at this time (milliseconds since 1970).
    Until(i64),
    /// Ends with this process; the start time guards against a reused number.
    Process { pid: u32, start: u64 },
}

#[derive(Debug, Clone, PartialEq)]
struct Plan {
    mode: Mode,
    /// Length of a timed run, for the shortcut that starts it again.
    minutes: Option<i64>,
    display: bool,
    display_off_locked: bool,
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn plan(o: &Value) -> Plan {
    let n = |k: &str| o[k].as_i64();
    let minutes = n("minutes").unwrap_or(60).clamp(1, 60 * 24 * 30);
    let mode = match o["mode"].as_str() {
        Some("timed") => Mode::Until(n("startedAt").unwrap_or(0).saturating_add(minutes * 60_000)),
        Some("until") => Mode::Until(n("until").unwrap_or(0)),
        Some("process") => Mode::Process {
            pid: n("pid").and_then(|p| u32::try_from(p).ok()).unwrap_or(0),
            start: o["pidStart"].as_str().and_then(|s| s.parse().ok()).unwrap_or(0),
        },
        _ => Mode::Always,
    };
    Plan {
        minutes: (o["mode"] == "timed").then_some(minutes),
        mode,
        display: o["display"].as_bool().unwrap_or(false),
        display_off_locked: o["displayOffLocked"].as_bool().unwrap_or(true),
    }
}

fn flags(display: bool, off_when_locked: bool, locked: bool) -> EXECUTION_STATE {
    let mut f = ES_CONTINUOUS | ES_SYSTEM_REQUIRED;
    if display && !(locked && off_when_locked) {
        f |= ES_DISPLAY_REQUIRED;
    }
    f
}

/// What the page shows: { on, until, process }.
static STATUS: Mutex<Value> = Mutex::new(Value::Null);

struct Awake {
    plan: Plan,
    on: bool,
    process: Option<HANDLE>,
}

impl Awake {
    fn new(plan: Plan) -> Awake {
        let mut a = Awake { plan, on: false, process: None };
        a.start();
        a
    }

    fn start(&mut self) {
        self.stop();
        self.on = match self.plan.mode {
            Mode::Always => true,
            Mode::Until(t) => t > now_ms(),
            Mode::Process { pid, start } => {
                self.process = open_process(pid, start);
                self.process.is_some()
            }
        };
        self.apply();
    }

    fn stop(&mut self) {
        self.on = false;
        if let Some(h) = self.process.take() {
            unsafe { let _ = CloseHandle(h); }
        }
        self.apply();
    }

    fn apply(&self) {
        let locked = self.on && self.plan.display && self.plan.display_off_locked && session_locked();
        unsafe { SetThreadExecutionState(if self.on { flags(self.plan.display, self.plan.display_off_locked, locked) } else { ES_CONTINUOUS }) };
        let until = match (self.on, &self.plan.mode) { (true, Mode::Until(t)) => Some(*t), _ => None };
        let v = json!({ "on": self.on, "until": until, "process": self.process.is_some() });
        let mut s = STATUS.lock().unwrap_or_else(|e| e.into_inner());
        if *s != v {
            *s = v;
            tooltip(self.on);
        }
    }

    fn finished(&self) -> bool {
        match self.plan.mode {
            Mode::Always => false,
            Mode::Until(t) => now_ms() >= t,
            Mode::Process { .. } => self.process.map(|h| unsafe { WaitForSingleObject(h, 0) } != WAIT_TIMEOUT).unwrap_or(true),
        }
    }
}

impl Tool for Awake {
    fn on_hotkey(&mut self, _action: &str) {
        if self.on {
            return self.stop();
        }
        // A timed run starts again from now; a date that has passed cannot.
        if let Some(m) = self.plan.minutes {
            self.plan.mode = Mode::Until(now_ms() + m * 60_000);
        }
        self.start();
    }
    fn timer_ms(&self) -> u32 {
        if self.on { 5000 } else { 0 }
    }
    fn on_timer(&mut self) {
        // Applied again each time: the lock state may have changed.
        if self.finished() { self.stop() } else { self.apply() }
    }
}

impl Drop for Awake {
    fn drop(&mut self) {
        self.stop();
    }
}

/// The icon near the clock says that the PC is kept awake.
/// Left out of the tests: the menu code of the icon needs a window library their program cannot load.
#[cfg(test)]
fn tooltip(_on: bool) {}

#[cfg(not(test))]
fn tooltip(on: bool) {
    let Some(app) = super::super::engine::app() else { return };
    // This call waits for the main thread: never from the engine thread.
    std::thread::spawn(move || {
        if let Some(t) = app.tray_by_id("toolityy") {
            let _ = t.set_tooltip(Some(if on { "Toolityy Suite — PC gardé éveillé" } else { "Toolityy Suite" }));
        }
    });
}

fn creation_time(h: HANDLE) -> u64 {
    let mut t = [FILETIME::default(); 4];
    let [a, b, c, d] = &mut t;
    unsafe { GetProcessTimes(h, a, b, c, d) }.map(|_| ((t[0].dwHighDateTime as u64) << 32) | t[0].dwLowDateTime as u64).unwrap_or(0)
}

fn open_process(pid: u32, start: u64) -> Option<HANDLE> {
    if pid == 0 {
        return None;
    }
    let h = unsafe { OpenProcess(PROCESS_SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok()?;
    if start != 0 && creation_time(h) != start {
        unsafe { let _ = CloseHandle(h); }
        return None;
    }
    Some(h)
}

fn session_locked() -> bool {
    use windows::Win32::System::RemoteDesktop::*;
    unsafe {
        let (mut p, mut n) = (windows::core::PWSTR::null(), 0u32);
        if WTSQuerySessionInformationW(Some(WTS_CURRENT_SERVER_HANDLE), WTS_CURRENT_SESSION, WTSSessionInfoEx, &mut p, &mut n).is_err() || p.is_null() {
            return false;
        }
        let i = &*(p.0 as *const WTSINFOEXW);
        // 0 means locked (WTS_SESSIONSTATE_LOCK), 1 unlocked.
        let locked = n as usize >= std::mem::size_of::<WTSINFOEXW>() && i.Level == 1 && i.Data.WTSInfoExLevel1.SessionFlags == 0;
        WTSFreeMemory(p.0 as *mut _);
        locked
    }
}

/// Programs that have a window, to choose the one to follow.
fn programs() -> Vec<Value> {
    use windows::Win32::UI::WindowsAndMessaging::*;
    unsafe extern "system" fn each(h: HWND, l: LPARAM) -> windows::core::BOOL {
        let list = &mut *(l.0 as *mut Vec<(u32, String)>);
        let mut buf = [0u16; 200];
        if IsWindowVisible(h).as_bool() {
            let n = GetWindowTextW(h, &mut buf) as usize;
            let mut pid = 0;
            GetWindowThreadProcessId(h, Some(&mut pid));
            if n > 0 && pid != 0 && pid != std::process::id() && !list.iter().any(|(p, _)| *p == pid) {
                list.push((pid, String::from_utf16_lossy(&buf[..n])));
            }
        }
        true.into()
    }
    let mut list: Vec<(u32, String)> = Vec::new();
    unsafe { let _ = EnumWindows(Some(each), LPARAM(&mut list as *mut _ as isize)); }
    let mut sys = sysinfo::System::new();
    sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
    let mut out: Vec<Value> = list.into_iter().filter_map(|(pid, title)| {
        let h = open_process(pid, 0)?;
        let start = creation_time(h);
        unsafe { let _ = CloseHandle(h); }
        let name = sys.process(sysinfo::Pid::from_u32(pid))?.name().to_string_lossy().to_string();
        Some(json!({ "pid": pid, "start": start.to_string(), "name": name, "title": title }))
    }).collect();
    out.sort_by_key(|v| v["name"].as_str().unwrap_or("").to_lowercase());
    out
}

pub fn create(opts: &Value) -> Option<Box<dyn Tool>> {
    Some(Box::new(Awake::new(plan(opts))))
}

pub fn call(_app: &tauri::AppHandle, method: &str, _args: Value) -> Result<Value, String> {
    match method {
        "status" => Ok(STATUS.lock().unwrap_or_else(|e| e.into_inner()).clone()),
        "programs" => Ok(programs().into()),
        _ => Err("Action inconnue.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn options_become_a_plan() {
        assert_eq!(plan(&Value::Null).mode, Mode::Always);
        assert_eq!(plan(&json!({ "mode": "timed", "minutes": 2, "startedAt": 1000 })).mode, Mode::Until(121_000));
        assert_eq!(plan(&json!({ "mode": "until", "until": 5 })).mode, Mode::Until(5));
        assert_eq!(plan(&json!({ "mode": "process", "pid": -4 })).mode, Mode::Process { pid: 0, start: 0 });
        assert_eq!(plan(&json!({ "mode": "timed", "minutes": 0 })).minutes, Some(1));
    }

    #[test]
    fn the_screen_may_turn_off_when_locked() {
        let d = ES_DISPLAY_REQUIRED;
        assert!(flags(true, true, false).contains(d));
        assert!(!flags(true, true, true).contains(d));
        assert!(flags(true, false, true).contains(d));
        assert!(!flags(false, false, false).contains(d));
    }

    #[test]
    fn it_ends_with_the_date_or_the_program_and_starts_again() {
        let past = plan(&json!({ "mode": "until", "until": 5 }));
        assert!(!Awake::new(past).on);
        // An old timed run does not start by itself, the shortcut starts a new one.
        let mut a = Awake::new(plan(&json!({ "mode": "timed", "minutes": 1, "startedAt": 5 })));
        assert!(!a.on && a.timer_ms() == 0);
        a.on_hotkey("toggle");
        assert!(a.on && a.timer_ms() > 0 && !a.finished());
        a.on_hotkey("toggle");
        assert!(!a.on);

        let mut c = std::process::Command::new(crate::elevated::system_tool("ping.exe")).args(["-n", "30", "127.0.0.1"]).stdout(std::process::Stdio::null()).spawn().unwrap();
        assert!(open_process(c.id(), 12345).is_none());
        let mut a = Awake::new(plan(&json!({ "mode": "process", "pid": c.id() })));
        a.on_timer();
        assert!(a.on);
        c.kill().unwrap();
        c.wait().unwrap();
        a.on_timer();
        assert!(!a.on);
    }
}
