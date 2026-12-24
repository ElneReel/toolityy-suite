//! Which programs use a file or a folder?
//!
//! Three sources: the open files of every process we may look into, the programs and libraries
//! they loaded, and the Restart Manager (it also sees services). Ported from FileLocksmith.

use super::super::engine::Tool;
use super::super::shellmenu::{MenuTool, Verb};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::ffi::c_void;
use std::path::Path;
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::Mutex;
use std::time::Duration;
use windows::core::{BOOL, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::*;
use windows::Win32::Storage::FileSystem::*;
use windows::Win32::System::ProcessStatus::{K32EnumProcessModules, K32GetModuleFileNameExW};
use windows::Win32::System::RestartManager::*;
use windows::Win32::System::Threading::*;

const VERBS: &[Verb] = &[Verb { tool: "locksmith", verb: "find", label: "Qui bloque cet élément ?", on: &["*", "Directory", "Drive"] }];
/// More files than this from one program are only counted.
const MAX_FILES: usize = 100;
const STALL: Duration = Duration::from_millis(500);

#[link(name = "ntdll")]
extern "system" {
    fn NtQuerySystemInformation(class: u32, info: *mut c_void, len: u32, ret: *mut u32) -> i32;
    fn NtQueryObject(h: *mut c_void, class: u32, info: *mut c_void, len: u32, ret: *mut u32) -> i32;
}

const STATUS_INFO_LENGTH_MISMATCH: i32 = 0xC000_0004u32 as i32;
const SYSTEM_EXTENDED_HANDLES: u32 = 64;
const OBJECT_NAME: u32 = 1;

#[repr(C)]
#[derive(Clone, Copy)]
struct HandleEntry {
    object: usize,
    pid: usize,
    handle: usize,
    access: u32,
    trace: u16,
    kind: u16,
    attributes: u32,
    reserved: u32,
}

fn all_handles() -> Vec<HandleEntry> {
    let mut words = 1usize << 18;
    // The list may grow between two calls; 1 GB is far beyond any real PC.
    while words <= 1 << 27 {
        let mut buf = vec![0usize; words];
        let mut n = 0;
        let r = unsafe { NtQuerySystemInformation(SYSTEM_EXTENDED_HANDLES, buf.as_mut_ptr() as _, (words * 8) as u32, &mut n) };
        if r == STATUS_INFO_LENGTH_MISMATCH {
            words *= 2;
            continue;
        }
        if r < 0 {
            return Vec::new();
        }
        let count = buf[0].min((words * 8 - 16) / std::mem::size_of::<HandleEntry>());
        return unsafe { std::slice::from_raw_parts(buf.as_ptr().add(2) as *const HandleEntry, count) }.to_vec();
    }
    Vec::new()
}

/// Kernel name of an open file: `\Device\HarddiskVolume3\folder\file`.
fn kernel_name(h: usize) -> Option<String> {
    let handle = HANDLE(h as *mut c_void);
    if unsafe { GetFileType(handle) } != FILE_TYPE_DISK {
        return None;
    }
    let mut buf = vec![0usize; 8 * 1024];
    let mut n = 0;
    if unsafe { NtQueryObject(handle.0, OBJECT_NAME, buf.as_mut_ptr() as _, (buf.len() * 8) as u32, &mut n) } < 0 {
        return None;
    }
    // UNICODE_STRING: length in bytes, then the address of the text (inside our buffer).
    let len = (buf[0] & 0xFFFF) / 2;
    let text = buf[1] as *const u16;
    if text.is_null() || len == 0 {
        return None;
    }
    Some(String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(text, len) }))
}

/// Asks for names on another thread: with some files Windows never answers. A stuck
/// thread is left alone with its handle, and a new one takes over.
struct NameWorker {
    ask: Option<(Sender<usize>, Receiver<Option<String>>)>,
}

impl NameWorker {
    fn name(&mut self, h: HANDLE) -> Option<String> {
        let (tx, rx) = self.ask.get_or_insert_with(|| {
            let (tx, work) = channel::<usize>();
            let (done, rx) = channel();
            std::thread::spawn(move || {
                for h in work {
                    let n = kernel_name(h);
                    unsafe { let _ = CloseHandle(HANDLE(h as *mut c_void)); }
                    if done.send(n).is_err() {
                        break;
                    }
                }
            });
            (tx, rx)
        });
        let _ = tx.send(h.0 as usize);
        match rx.recv_timeout(STALL) {
            Ok(n) => n,
            Err(_) => {
                self.ask = None;
                None
            }
        }
    }
}

fn open_to_read(path: &str) -> Option<HANDLE> {
    unsafe {
        CreateFileW(&HSTRING::from(path), 0, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, None, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, None).ok()
    }
}

/// What the user asked about: (compared text in lower case, shown path, folder?).
struct Target {
    key: String,
    shown: String,
    dir: bool,
}

/// The shown path of `name` when it is one of the targets or inside one of them.
fn matching(targets: &[Target], name: &str) -> Option<String> {
    let low = name.to_lowercase();
    targets.iter().find_map(|t| {
        if low == t.key {
            return Some(t.shown.clone());
        }
        let base = t.key.trim_end_matches('\\');
        let inside = t.dir && low.len() > base.len() && low.starts_with(base) && low.as_bytes()[base.len()] == b'\\';
        // `rest` is taken from the original text: lower case may change the length.
        inside.then(|| {
            let rest: String = name.chars().skip(base.chars().count()).collect();
            format!("{}{}", t.shown.trim_end_matches('\\'), rest)
        })
    })
}

fn scan_handles(targets: &[Target], found: &mut BTreeMap<u32, BTreeSet<String>>) {
    let me = std::process::id() as usize;
    // One of our own files tells which number means "file" in the list.
    let Some(own) = std::env::current_exe().ok().and_then(|e| open_to_read(&e.to_string_lossy())) else { return };
    let list = all_handles();
    let kind = list.iter().find(|h| h.pid == me && h.handle == own.0 as usize).map(|h| h.kind);
    unsafe { let _ = CloseHandle(own); }
    let Some(kind) = kind else { return };

    let mut procs: HashMap<usize, Option<HANDLE>> = HashMap::new();
    let mut worker = NameWorker { ask: None };
    for h in list.iter().filter(|h| h.kind == kind) {
        let p = *procs.entry(h.pid).or_insert_with(|| unsafe { OpenProcess(PROCESS_DUP_HANDLE, false, h.pid as u32) }.ok());
        let Some(p) = p else { continue };
        let mut copy = HANDLE::default();
        if unsafe { DuplicateHandle(p, HANDLE(h.handle as *mut c_void), GetCurrentProcess(), &mut copy, 0, false, DUPLICATE_SAME_ACCESS) }.is_err() {
            continue;
        }
        if let Some(path) = worker.name(copy).and_then(|n| matching(targets, &n)) {
            found.entry(h.pid as u32).or_default().insert(path);
        }
    }
    for p in procs.into_values().flatten() {
        unsafe { let _ = CloseHandle(p); }
    }
}

/// Programs and libraries loaded by each process. `targets` holds normal paths.
fn scan_modules(targets: &[Target], pids: &[u32], found: &mut BTreeMap<u32, BTreeSet<String>>) {
    for &pid in pids {
        let Ok(p) = (unsafe { OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, false, pid) }) else { continue };
        let mut mods = vec![HMODULE::default(); 512];
        let mut need = 0u32;
        let size = |m: &Vec<HMODULE>| (m.len() * std::mem::size_of::<HMODULE>()) as u32;
        let mut ok = unsafe { K32EnumProcessModules(p, mods.as_mut_ptr(), size(&mods), &mut need) }.as_bool();
        if ok && need > size(&mods) {
            mods.resize(need as usize / std::mem::size_of::<HMODULE>(), HMODULE::default());
            ok = unsafe { K32EnumProcessModules(p, mods.as_mut_ptr(), size(&mods), &mut need) }.as_bool();
        }
        if ok {
            mods.truncate(need as usize / std::mem::size_of::<HMODULE>());
            let mut buf = vec![0u16; 4096];
            for m in mods {
                let n = unsafe { K32GetModuleFileNameExW(Some(p), Some(m), &mut buf) } as usize;
                if let Some(path) = matching(targets, &String::from_utf16_lossy(&buf[..n])) {
                    found.entry(pid).or_default().insert(path);
                }
            }
        }
        unsafe { let _ = CloseHandle(p); }
    }
}

/// Processes the Restart Manager knows for these files (not folders).
fn restart_manager(files: &[&str]) -> Vec<RM_PROCESS_INFO> {
    if files.is_empty() {
        return Vec::new();
    }
    unsafe {
        let (mut s, mut key) = (0u32, [0u16; CCH_RM_SESSION_KEY as usize + 1]);
        if RmStartSession(&mut s, None, PWSTR(key.as_mut_ptr())) != ERROR_SUCCESS {
            return Vec::new();
        }
        let names: Vec<HSTRING> = files.iter().map(|f| HSTRING::from(*f)).collect();
        let ptrs: Vec<PCWSTR> = names.iter().map(|n| PCWSTR(n.as_ptr())).collect();
        let mut out = Vec::new();
        if RmRegisterResources(s, Some(&ptrs), None, None) == ERROR_SUCCESS {
            let mut room = 16u32;
            for _ in 0..5 {
                let (mut need, mut n, mut why) = (0u32, room, 0u32);
                let mut list = vec![RM_PROCESS_INFO::default(); room as usize];
                let r = RmGetList(s, &mut need, &mut n, Some(list.as_mut_ptr()), &mut why);
                if r == ERROR_MORE_DATA {
                    room = need + 8;
                    continue;
                }
                if r == ERROR_SUCCESS {
                    list.truncate(n as usize);
                    out = list;
                }
                break;
            }
        }
        let _ = RmEndSession(s);
        out
    }
}

fn start_time(pid: u32) -> Option<u64> {
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut t = [FILETIME::default(); 4];
        let [a, b, c, d] = &mut t;
        let r = GetProcessTimes(h, a, b, c, d);
        let _ = CloseHandle(h);
        r.ok()?;
        Some(((t[0].dwHighDateTime as u64) << 32) | t[0].dwLowDateTime as u64)
    }
}

/// Ending one of these stops Windows itself.
fn is_critical(pid: u32) -> bool {
    if pid <= 4 {
        return true;
    }
    unsafe {
        let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return false };
        let mut c = BOOL(0);
        let ok = IsProcessCritical(h, &mut c).is_ok();
        let _ = CloseHandle(h);
        ok && c.as_bool()
    }
}

/// The (pid, start time) shown to the user: only these can be ended.
static SHOWN: Mutex<Vec<(u32, u64)>> = Mutex::new(Vec::new());

pub fn find(paths: &[String]) -> Result<Value, String> {
    let (mut kernel, mut normal) = (Vec::new(), Vec::new());
    for p in paths {
        let dir = Path::new(p).is_dir();
        if !dir && !Path::new(p).exists() {
            return Err(format!("Introuvable : {p}"));
        }
        normal.push(Target { key: p.to_lowercase(), shown: p.clone(), dir });
        if let Some(h) = open_to_read(p) {
            if let Some(k) = kernel_name(h.0 as usize) {
                kernel.push(Target { key: k.to_lowercase(), shown: p.clone(), dir });
            }
            unsafe { let _ = CloseHandle(h); }
        }
    }
    let mut sys = sysinfo::System::new();
    let what = sysinfo::ProcessRefreshKind::nothing().with_exe(sysinfo::UpdateKind::Always).with_user(sysinfo::UpdateKind::Always);
    sys.refresh_processes_specifics(sysinfo::ProcessesToUpdate::All, true, what);
    let users = sysinfo::Users::new_with_refreshed_list();
    let pids: Vec<u32> = sys.processes().keys().map(|p| p.as_u32()).collect();

    let mut found: BTreeMap<u32, BTreeSet<String>> = BTreeMap::new();
    scan_handles(&kernel, &mut found);
    scan_modules(&normal, &pids, &mut found);
    let mut titles: HashMap<u32, (String, bool)> = HashMap::new();
    for t in normal.iter().filter(|t| !t.dir) {
        for i in restart_manager(&[&t.shown]) {
            let pid = i.Process.dwProcessId;
            found.entry(pid).or_default().insert(t.shown.clone());
            let name = String::from_utf16_lossy(&i.strAppName).trim_end_matches('\0').to_string();
            titles.insert(pid, (name, i.ApplicationType == RmService));
        }
    }

    let me = std::process::id();
    let mut shown = Vec::new();
    let list: Vec<Value> = found.into_iter().map(|(pid, files)| {
        let p = sys.process(sysinfo::Pid::from_u32(pid));
        let started = start_time(pid);
        if let Some(t) = started {
            shown.push((pid, t));
        }
        let (title, service) = titles.remove(&pid).unwrap_or_default();
        json!({
            "pid": pid,
            "name": p.map(|p| p.name().to_string_lossy().to_string()).unwrap_or_else(|| title.clone()),
            "title": title,
            "service": service,
            "path": p.and_then(|p| p.exe()).map(|e| e.to_string_lossy().to_string()),
            "user": p.and_then(|p| p.user_id()).and_then(|u| users.get_user_by_id(u)).map(|u| u.name().to_string()),
            "count": files.len(),
            "files": files.into_iter().take(MAX_FILES).collect::<Vec<_>>(),
            "canEnd": started.is_some() && pid != me && !is_critical(pid),
            "self": pid == me,
        })
    }).collect();
    *SHOWN.lock().unwrap_or_else(|e| e.into_inner()) = shown;
    Ok(list.into())
}

fn end(pid: u32) -> Result<(), String> {
    let known = SHOWN.lock().unwrap_or_else(|e| e.into_inner()).iter().find(|(p, _)| *p == pid).copied();
    let (_, started) = known.ok_or("Ce programme n’est plus dans la liste. Cherchez à nouveau.")?;
    if start_time(pid) != Some(started) {
        return Err("Ce programme s’est déjà arrêté.".into());
    }
    if pid == std::process::id() || is_critical(pid) {
        return Err("Ce programme est nécessaire à Windows : il ne peut pas être arrêté.".into());
    }
    unsafe {
        let h = OpenProcess(PROCESS_TERMINATE | PROCESS_SYNCHRONIZE, false, pid).map_err(|_| "Windows refuse : ce programme demande les droits administrateur.".to_string())?;
        let r = TerminateProcess(h, 1);
        if r.is_ok() {
            WaitForSingleObject(h, 5000);
        }
        let _ = CloseHandle(h);
        r.map_err(|e| format!("Arrêt impossible : {}", e.message()))
    }
}

pub fn create(_opts: &Value) -> Option<Box<dyn Tool>> {
    MenuTool::create("locksmith", VERBS)
}

pub fn call(_app: &tauri::AppHandle, method: &str, args: Value) -> Result<Value, String> {
    match method {
        "find" => {
            let paths: Vec<String> = serde_json::from_value(args["paths"].clone()).map_err(|_| "Choix de fichiers invalide.")?;
            if paths.is_empty() || paths.len() > 1000 {
                return Err("Choisissez entre 1 et 1000 éléments.".into());
            }
            find(&paths)
        }
        "end" => end(args["pid"].as_u64().and_then(|p| u32::try_from(p).ok()).ok_or("Programme invalide.")?).map(|_| Value::Null),
        _ => Err("Action inconnue.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(key: &str, shown: &str, dir: bool) -> Target {
        Target { key: key.into(), shown: shown.into(), dir }
    }

    #[test]
    fn a_folder_covers_what_it_contains_only() {
        let l = [t("\\device\\v3\\été", "C:\\Été", true), t("c:\\", "C:\\", true), t("\\device\\v3\\a.txt", "C:\\a.txt", false)];
        assert_eq!(matching(&l, "\\Device\\V3\\Été\\Sous\\b.txt").unwrap(), "C:\\Été\\Sous\\b.txt");
        assert_eq!(matching(&l, "\\Device\\V3\\Étés\\b.txt"), None);
        assert_eq!(matching(&l, "\\Device\\V3\\A.TXT").unwrap(), "C:\\a.txt");
        assert_eq!(matching(&l, "\\Device\\V3\\a.txt\\x"), None);
        assert_eq!(matching(&l, "C:\\Windows\\x.dll").unwrap(), "C:\\Windows\\x.dll");
    }

    #[test]
    fn finds_an_open_file_and_ends_only_what_was_shown() {
        let d = std::env::temp_dir().join(format!("toolityy_lock_{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let f = d.join("ouvert.txt");
        let _open = std::fs::File::create(&f).unwrap();
        // This child works in the folder: it holds it open.
        let mut child = std::process::Command::new(crate::elevated::system_tool("ping.exe")).args(["-n", "40", "127.0.0.1"]).current_dir(&d).stdout(std::process::Stdio::null()).spawn().unwrap();
        std::thread::sleep(Duration::from_millis(300));

        let r = find(&[f.to_string_lossy().to_string()]).unwrap();
        let mine = r.as_array().unwrap().iter().find(|p| p["pid"] == std::process::id()).expect("our own file");
        assert_eq!(mine["canEnd"], false);
        assert!(end(child.id()).is_err(), "never shown for this file");

        let r = find(&[d.to_string_lossy().to_string()]).unwrap();
        let p = r.as_array().unwrap().iter().find(|p| p["pid"] == child.id()).expect("the folder of the child");
        assert_eq!(p["canEnd"], true);
        assert!(p["name"].as_str().unwrap().eq_ignore_ascii_case("ping.exe"));
        assert!(end(std::process::id()).is_err());
        assert!(end(4).is_err());
        end(child.id()).unwrap();
        assert!(!child.wait().unwrap().success());
        drop(_open);
        let _ = std::fs::remove_dir_all(&d);
    }
}
