//! Groups of applications that open again, each in its place. After PowerToys Workspaces (MIT).

use super::super::engine::{self, Tool};
use super::super::win::{self, Place};
use super::super::{open_panel, screen, shellmenu};
use super::fancyzones::monitor_key;
use crate::store;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use windows::core::{w, Interface, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::*;
use windows::Win32::Storage::Packaging::Appx::GetApplicationUserModelId;
use windows::Win32::System::Com::*;
use windows::Win32::System::Threading::*;
use windows::Win32::UI::Shell::PropertiesSystem::{IPropertyStore, SHGetPropertyStoreForWindow};
use windows::Win32::UI::Shell::*;
use windows::Win32::UI::WindowsAndMessaging::*;

const ID: &str = "workspaces";
const KEY: &str = "wintools_workspaces";
type R = (i32, i32, i32, i32);

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct App {
    pub name: String,
    pub path: String,
    pub args: String,
    /// Windows name of the application; `by_id`: it starts from it (Store or web application).
    pub aumid: String,
    pub by_id: bool,
    pub title: String,
    pub monitor: String,
    /// Work area and scale of its screen when it was captured.
    pub work: R,
    pub scale: f64,
    /// Visible frame.
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    pub minimized: bool,
    pub maximized: bool,
    pub admin: bool,
    pub skip: bool,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Space {
    pub id: String,
    pub name: String,
    pub created: i64,
    pub launched: i64,
    pub move_existing: bool,
    pub apps: Vec<App>,
}

static FILE: Mutex<()> = Mutex::new(());

fn load() -> Vec<Space> {
    serde_json::from_value(store::read_json_value(KEY, json!([]))).unwrap_or_default()
}

fn change<T>(f: impl FnOnce(&mut Vec<Space>) -> Result<T, String>) -> Result<T, String> {
    let _turn = FILE.lock().unwrap_or_else(|e| e.into_inner());
    let mut all = load();
    let r = f(&mut all)?;
    store::write_json_value(KEY, &serde_json::to_value(&all).map_err(|e| e.to_string())?)?;
    Ok(r)
}

// ---- capture ----

fn wide(b: &[u16]) -> String {
    String::from_utf16_lossy(&b[..b.iter().position(|c| *c == 0).unwrap_or(b.len())])
}

fn package_id(pid: u32) -> String {
    unsafe {
        let Ok(p) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return String::new() };
        let mut b = [0u16; 512];
        let mut n = b.len() as u32;
        let ok = GetApplicationUserModelId(p, &mut n, Some(PWSTR(b.as_mut_ptr()))) == ERROR_SUCCESS;
        let _ = CloseHandle(p);
        if ok { wide(&b) } else { String::new() }
    }
}

/// Name given by the window itself: web applications of a browser have one each.
fn window_id(h: HWND) -> String {
    const PKEY: PROPERTYKEY = PROPERTYKEY { fmtid: windows::core::GUID::from_u128(0x9F4C2855_9F79_4B39_A8D0_E1D42DE1D5F3), pid: 5 };
    unsafe { SHGetPropertyStoreForWindow::<IPropertyStore>(h).and_then(|s| s.GetValue(&PKEY)) }.map(|v| v.to_string()).unwrap_or_default()
}

/// (name, starts from it)
fn identity(h: HWND, path: &str) -> (String, bool) {
    let id = package_id(win::app_pid(h));
    if !id.is_empty() { return (id, true); }
    let id = window_id(h);
    // Web applications: "Chrome._crx_…", "MSEdge…-_crx_…", or an application id of Edge.
    let web = !id.is_empty() && is_browser(path) && (id.contains("_crx_") || id.contains('!'));
    let listed = web && unsafe { SHCreateItemFromParsingName::<_, _, IShellItem>(&HSTRING::from(format!("shell:AppsFolder\\{id}")), None) }.is_ok();
    (id, listed)
}

fn is_browser(path: &str) -> bool {
    let f = path.rsplit('\\').next().unwrap_or("").to_lowercase();
    ["chrome.exe", "msedge.exe", "brave.exe", "vivaldi.exe", "opera.exe", "chromium.exe", "firefox.exe"].contains(&f.as_str())
}

fn quote(a: &str) -> String {
    if !a.is_empty() && !a.contains([' ', '\t', '"']) { return a.to_string(); }
    // Rules of CommandLineToArgvW: backslashes count only before a quote.
    let (mut out, mut slashes) = (String::from("\""), 0);
    for c in a.chars() {
        if c == '\\' { slashes += 1; continue; }
        out.push_str(&"\\".repeat(if c == '"' { slashes * 2 + 1 } else { slashes }));
        slashes = 0;
        out.push(c);
    }
    out + &"\\".repeat(slashes * 2) + "\""
}

/// Arguments worth keeping: those that programs add for themselves are dropped.
fn clean_args(path: &str, args: &[String]) -> String {
    let mut inside = false;
    let keep = args.iter().filter(|a| {
        if *a == "--flag-switches-begin" { inside = true; }
        let own = inside || (is_browser(path) && ["--no-startup-window", "--win-session-start", "--restore-last-session", "--restart", "--type="].iter().any(|p| a.starts_with(p)));
        if *a == "--flag-switches-end" { inside = false; }
        !own && !a.eq_ignore_ascii_case("-embedding") && !a.starts_with("-ServerName:")
    });
    keep.map(|a| quote(a)).collect::<Vec<_>>().join(" ")
}

fn frame(h: HWND) -> Option<R> {
    win::frame_rect(h).map(|r| (r.left, r.top, r.right, r.bottom))
}

/// Place of the window once it is neither minimised nor full size.
fn normal_place(h: HWND) -> Option<R> {
    unsafe {
        if !IsIconic(h).as_bool() && !IsZoomed(h).as_bool() { return frame(h); }
        let mut p = WINDOWPLACEMENT { length: std::mem::size_of::<WINDOWPLACEMENT>() as u32, ..Default::default() };
        GetWindowPlacement(h, &mut p).ok()?;
        let r = p.rcNormalPosition;
        // Windows gives it without the taskbar.
        let m = screen::monitor_at((r.left + r.right) / 2, (r.top + r.bottom) / 2)?;
        let (dx, dy) = (m.work.0 - m.x, m.work.1 - m.y);
        Some((r.left + dx, r.top + dy, r.right + dx, r.bottom + dy))
    }
}

/// Windows an application opened for the user.
fn is_work_window(h: HWND) -> bool {
    win::is_app_window(h) && win::style(h).0.contains(WS_THICKFRAME) && !win::title(h).is_empty()
        && (unsafe { IsIconic(h) }.as_bool() || win::frame_rect(h).map(|r| r.right > r.left && r.bottom > r.top).unwrap_or(false))
}

fn app_name(path: &str) -> String {
    Path::new(path).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default()
}

fn describe(h: HWND, sys: &sysinfo::System) -> Option<App> {
    let path = win::app_path(h);
    if path.is_empty() { return None; }
    let p = normal_place(h)?;
    let m = screen::monitor_at((p.0 + p.2) / 2, (p.1 + p.3) / 2)?;
    let (aumid, by_id) = identity(h, &path);
    let args: Vec<String> = sys.process(sysinfo::Pid::from_u32(win::app_pid(h))).map(|p| p.cmd().iter().skip(1).map(|a| a.to_string_lossy().to_string()).collect()).unwrap_or_default();
    Some(App {
        name: app_name(&path), args: if by_id { String::new() } else { clean_args(&path, &args) }, aumid, by_id, title: win::title(h),
        monitor: monitor_key(&m.name), work: m.work, scale: m.scale, x: p.0, y: p.1, w: p.2 - p.0, h: p.3 - p.1,
        minimized: unsafe { IsIconic(h) }.as_bool(), maximized: win::is_maximized(h), admin: win::protected(h), skip: false, path,
    })
}

fn capture() -> Vec<App> {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
    let list: Vec<HWND> = win::top_windows().into_iter().filter(|h| win::window_pid(*h) != std::process::id() && is_work_window(*h)).collect();
    let pids: Vec<sysinfo::Pid> = list.iter().map(|h| sysinfo::Pid::from_u32(win::app_pid(*h))).collect();
    let mut sys = System::new();
    sys.refresh_processes_specifics(ProcessesToUpdate::Some(&pids), true, ProcessRefreshKind::nothing().with_cmd(UpdateKind::Always));
    // Back to front, so that the front window is opened last.
    list.into_iter().rev().filter_map(|h| describe(h, &sys)).collect()
}

// ---- opening again ----

#[derive(Debug, Clone, PartialEq, Serialize)]
struct Step { name: String, state: &'static str, note: String }

/// Applications being opened: the zones leave their windows alone.
static OPENING: Mutex<Vec<App>> = Mutex::new(Vec::new());
static STEPS: Mutex<Vec<Step>> = Mutex::new(Vec::new());
static BUSY: AtomicBool = AtomicBool::new(false);
static STOP: AtomicBool = AtomicBool::new(false);

pub fn placed(h: HWND) -> bool {
    let list = OPENING.lock().unwrap_or_else(|e| e.into_inner());
    if list.is_empty() { return false; }
    let me = seen(h);
    list.iter().any(|a| same(a, &me))
}

/// What is needed to recognise the application of a window.
fn seen(h: HWND) -> App {
    let path = win::app_path(h);
    let (aumid, by_id) = identity(h, &path);
    App { path, aumid, by_id, ..Default::default() }
}

fn same(a: &App, b: &App) -> bool {
    if a.by_id || b.by_id { return !a.aumid.is_empty() && a.aumid.eq_ignore_ascii_case(&b.aumid); }
    let file = |p: &str| p.rsplit('\\').next().unwrap_or("").to_lowercase();
    // An update can change the folder (…\app-1.2\…): the file name and the application name stay.
    a.path.eq_ignore_ascii_case(&b.path) || (file(&a.path) == file(&b.path) && !a.aumid.is_empty() && a.aumid == b.aumid)
}

/// The program, also after an update that changed the name of its folder.
fn find_program(path: &str) -> Option<PathBuf> {
    let p = Path::new(path);
    if p.is_file() { return Some(p.into()); }
    let (file, folder) = (p.file_name()?, p.parent()?);
    std::fs::read_dir(folder.parent()?).ok()?.flatten().map(|d| d.path().join(file)).filter(|f| f.is_file())
        .filter(|f| {
            // Only folders that differ by their version.
            let base = |x: Option<&Path>| x.and_then(|x| x.file_name()).map(|n| n.to_string_lossy().trim_end_matches(|c: char| c.is_ascii_digit() || c == '.').to_lowercase());
            base(f.parent()) == base(Some(folder))
        })
        .max_by_key(|f| f.metadata().and_then(|m| m.modified()).ok())
}

/// Where the window goes now: same place on its screen, or on the main one when it is gone.
fn target(a: &App, mons: &[(String, R, f64, bool)]) -> Option<R> {
    let m = mons.iter().find(|m| m.0 == a.monitor).or_else(|| mons.iter().find(|m| m.3)).or_else(|| mons.first())?;
    if m.0 == a.monitor && m.1 == a.work && m.2 == a.scale { return Some((a.x, a.y, a.x + a.w, a.y + a.h)); }
    let k = if a.scale > 0.0 { m.2 / a.scale } else { 1.0 };
    let s = |v: i32| (v as f64 * k).round() as i32;
    let (ww, wh) = (m.1 .2 - m.1 .0, m.1 .3 - m.1 .1);
    let (w, h) = (s(a.w).min(ww), s(a.h).min(wh));
    let x = (m.1 .0 + s(a.x - a.work.0)).clamp(m.1 .0, m.1 .2 - w);
    let y = (m.1 .1 + s(a.y - a.work.1)).clamp(m.1 .1, m.1 .3 - h);
    Some((x, y, x + w, y + h))
}

/// Closest window: same state first, then the smallest move.
fn distance(a: &App, r: R, minimized: bool) -> i64 {
    let d = |p: i32, q: i32| (p as i64 - q as i64).abs();
    d(a.x, r.0) + d(a.y, r.1) + d(a.w, r.2 - r.0) + d(a.h, r.3 - r.1) + if minimized != a.minimized { 10_000 } else { 0 }
}

fn start(a: &App) -> Result<(), String> {
    unsafe {
        if a.by_id {
            if !a.args.is_empty() && a.aumid.contains('!') {
                if let Ok(m) = CoCreateInstance::<_, IApplicationActivationManager>(&ApplicationActivationManager, None, CLSCTX_ALL) {
                    if m.ActivateApplication(&HSTRING::from(&a.aumid), &HSTRING::from(&a.args), AO_NONE).is_ok() { return Ok(()); }
                }
            }
            let r = ShellExecuteW(None, w!("open"), &HSTRING::from(format!("shell:AppsFolder\\{}", a.aumid)), None, None, SW_SHOWNORMAL);
            return if r.0 as isize > 32 { Ok(()) } else { Err("Application introuvable.".into()) };
        }
        let p = find_program(&a.path).ok_or("Programme introuvable.")?;
        let dir = p.parent().map(|d| HSTRING::from(d.as_os_str())).unwrap_or_default();
        let r = ShellExecuteW(None, if a.admin { w!("runas") } else { w!("open") }, &HSTRING::from(p.as_os_str()), &HSTRING::from(&a.args), &dir, SW_SHOWNORMAL);
        match r.0 as isize {
            33.. => Ok(()),
            5 if a.admin => Err("Autorisation refusée.".into()),
            _ => Err("Windows n’a pas pu ouvrir ce programme.".into()),
        }
    }
}

/// Puts a window in its place. False when Windows refuses.
fn settle(a: &App, h: HWND, mons: &[(String, R, f64, bool)]) -> bool {
    if win::protected(h) { return false; }
    let ok = target(a, mons).map(|to| win::place_now(Place { hwnd: h.0 as isize, to })).unwrap_or(false);
    unsafe {
        if a.maximized { let _ = ShowWindowAsync(h, SW_MAXIMIZE); }
        if a.minimized { let _ = ShowWindowAsync(h, SW_MINIMIZE); }
    }
    ok
}

fn step(i: usize, state: &'static str, note: &str) {
    if let Some(s) = STEPS.lock().unwrap_or_else(|e| e.into_inner()).get_mut(i) { (s.state, s.note) = (state, note.into()); }
}

/// Without a new window for this time, the others are not waited for.
const PATIENCE: Duration = Duration::from_secs(20);

fn run(space: &Space) {
    win::dpi_aware();
    let com = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_ok();
    let apps: Vec<App> = space.apps.iter().filter(|a| !a.skip).cloned().collect();
    let mons: Vec<_> = screen::monitors().iter().map(|m| (monitor_key(&m.name), m.work, m.scale, m.primary)).collect();
    let windows = || win::top_windows().into_iter().filter(|h| win::window_pid(*h) != std::process::id() && is_work_window(*h)).collect::<Vec<_>>();
    let before = windows();
    let mut used: HashSet<isize> = HashSet::new();
    let mut todo: Vec<usize> = (0..apps.len()).collect();
    let done = |i: usize, h: HWND| {
        if settle(&apps[i], h, &mons) { step(i, "ok", "") } else { step(i, "warn", if win::protected(h) { "Ouverte, mais Windows interdit de déplacer un programme administrateur." } else { "Ouverte, mais elle n’a pas pu être déplacée." }) }
    };
    // The closest window that is already open.
    let reuse = |i: usize, used: &mut HashSet<isize>| {
        let h = before.iter().copied().filter(|h| !used.contains(&(h.0 as isize)) && unsafe { IsWindow(Some(*h)) }.as_bool() && same(&apps[i], &seen(*h)))
            .min_by_key(|h| distance(&apps[i], normal_place(*h).unwrap_or_default(), unsafe { IsIconic(*h) }.as_bool()))?;
        used.insert(h.0 as isize);
        Some(h)
    };
    if space.move_existing {
        todo.retain(|i| match reuse(*i, &mut used) { Some(h) => { done(*i, h); false } None => true });
    }
    let old: HashSet<isize> = before.iter().map(|h| h.0 as isize).collect();
    let mut waiting: Vec<(usize, Instant)> = vec![];
    let mut again: Vec<(usize, isize, Instant)> = vec![];
    let mut last = Instant::now();
    while !(todo.is_empty() && waiting.is_empty() && again.is_empty()) {
        if STOP.load(Ordering::SeqCst) { break; }
        // Two windows of the same program open one after the other: each one gets its own arguments.
        while let Some(k) = todo.iter().position(|i| !waiting.iter().any(|(j, t)| same(&apps[*i], &apps[*j]) && t.elapsed() < Duration::from_secs(8))) {
            let i = todo.remove(k);
            step(i, "wait", "");
            match start(&apps[i]) {
                Ok(()) => waiting.push((i, Instant::now())),
                Err(e) => step(i, "error", &e),
            }
            last = Instant::now();
        }
        std::thread::sleep(Duration::from_millis(120));
        if !waiting.is_empty() {
            for h in windows() {
                if old.contains(&(h.0 as isize)) || used.contains(&(h.0 as isize)) { continue; }
                let me = seen(h);
                if let Some(k) = waiting.iter().position(|(i, _)| same(&apps[*i], &me)) {
                    let i = waiting.remove(k).0;
                    used.insert(h.0 as isize);
                    done(i, h);
                    // Some applications put themselves back where they were just after opening.
                    again.push((i, h.0 as isize, Instant::now() + Duration::from_millis(900)));
                    last = Instant::now();
                }
            }
        }
        again.retain(|(i, h, t)| {
            if Instant::now() < *t { return true; }
            let h = HWND(*h as *mut _);
            let a = &apps[*i];
            let good = if a.minimized { unsafe { IsIconic(h) }.as_bool() } else if a.maximized { win::is_maximized(h) } else { frame(h) == target(a, &mons) };
            if !good && !win::protected(h) && unsafe { IsWindow(Some(h)) }.as_bool() { settle(a, h, &mons); }
            false
        });
        if !waiting.is_empty() && last.elapsed() > PATIENCE {
            for (i, _) in waiting.drain(..) {
                // Programs that keep a single window only came back to the front.
                match reuse(i, &mut used) { Some(h) => done(i, h), None => step(i, "error", "Aucune fenêtre ne s’est ouverte.") }
            }
        }
    }
    for (i, _) in &waiting { step(*i, "warn", "Arrêté avant de la placer."); }
    for i in &todo { step(*i, "warn", "Non ouverte."); }
    if com { unsafe { CoUninitialize() } }
}

fn launch(id: &str) -> Result<Value, String> {
    let space = load().into_iter().find(|s| s.id == id).ok_or("Cet espace n’existe plus.")?;
    if BUSY.swap(true, Ordering::SeqCst) { return Err("Un espace est déjà en train de s’ouvrir.".into()); }
    STOP.store(false, Ordering::SeqCst);
    let apps: Vec<App> = space.apps.iter().filter(|a| !a.skip).cloned().collect();
    *STEPS.lock().unwrap_or_else(|e| e.into_inner()) = apps.iter().map(|a| Step { name: a.name.clone(), state: "wait", note: String::new() }).collect();
    *OPENING.lock().unwrap_or_else(|e| e.into_inner()) = apps;
    let id = space.id.clone();
    let r = std::thread::spawn(move || run(&space)).join();
    OPENING.lock().unwrap_or_else(|e| e.into_inner()).clear();
    BUSY.store(false, Ordering::SeqCst);
    r.map_err(|_| "L’ouverture s’est arrêtée sur une erreur.".to_string())?;
    let _ = change(|all| { if let Some(s) = all.iter_mut().find(|s| s.id == id) { s.launched = chrono::Utc::now().timestamp(); } Ok(()) });
    Ok(json!(*STEPS.lock().unwrap_or_else(|e| e.into_inner())))
}

// ---- shortcut on the desktop ----

fn shortcut(folder: &Path, s: &Space) -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let name: String = s.name.chars().map(|c| if "\\/:*?\"<>|".contains(c) || c.is_control() { '-' } else { c }).collect();
    let base = name.trim().trim_end_matches('.');
    let file = (1..).map(|n| folder.join(if n == 1 { format!("{base}.lnk") } else { format!("{base} ({n}).lnk") })).find(|p| !p.exists()).ok_or("Nom impossible.")?;
    let out = file.clone();
    let args = format!("{} {ID} launch {}", shellmenu::VERB_FLAG, s.id);
    std::thread::spawn(move || unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let write = || -> windows::core::Result<()> {
            let l: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
            l.SetPath(&HSTRING::from(exe.as_os_str()))?;
            l.SetArguments(&HSTRING::from(args))?;
            l.SetIconLocation(&HSTRING::from(exe.as_os_str()), 0)?;
            l.cast::<IPersistFile>()?.Save(PCWSTR(HSTRING::from(file.as_os_str()).as_ptr()), true)
        };
        let r = write().map_err(|e| format!("Raccourci non créé : {}", e.message()));
        CoUninitialize();
        r
    }).join().map_err(|_| "Raccourci non créé.".to_string())??;
    Ok(out)
}

// ---- page ----

/// Checks what the editor sends.
fn check(s: &mut Space) -> Result<(), String> {
    s.name = s.name.trim().chars().take(80).collect();
    if s.name.is_empty() { return Err("Donnez un nom à cet espace.".into()); }
    if s.apps.is_empty() { return Err("Il faut au moins une application.".into()); }
    if s.apps.len() > 60 { return Err("60 applications au maximum.".into()); }
    for a in &mut s.apps {
        let exe = Path::new(&a.path);
        if !exe.is_absolute() || !exe.extension().map(|e| e.eq_ignore_ascii_case("exe")).unwrap_or(false) || (a.by_id && a.aumid.is_empty()) || a.aumid.contains(['\\', '/']) {
            return Err(format!("Programme non reconnu : {}", a.name));
        }
        if a.args.len() > 8000 || a.args.contains('\0') { return Err(format!("Paramètres trop longs : {}", a.name)); }
        a.name = a.name.trim().chars().take(100).collect();
        if a.name.is_empty() { a.name = app_name(&a.path); }
        (a.x, a.y) = (a.x.clamp(-100_000, 100_000), a.y.clamp(-100_000, 100_000));
        (a.w, a.h) = (a.w.clamp(50, 100_000), a.h.clamp(30, 100_000));
        if !(0.5..=8.0).contains(&a.scale) { a.scale = 1.0; }
        if a.minimized { a.maximized = false; }
    }
    Ok(())
}

fn state() -> Value {
    let mons: Vec<Value> = screen::monitors().iter().map(|m| json!({ "key": monitor_key(&m.name), "x": m.x, "y": m.y, "w": m.w, "h": m.h })).collect();
    json!({ "spaces": load(), "monitors": mons, "busy": BUSY.load(Ordering::SeqCst) })
}

pub fn call(app: &tauri::AppHandle, method: &str, args: Value) -> Result<Value, String> {
    let id = win::text(&args, "id", "").to_string();
    match method {
        "state" => Ok(state()),
        "open" => open_panel(app, ID, "Espaces de travail", (960.0, 720.0), false).map(|_| Value::Null),
        "capture" => std::thread::spawn(|| {
            win::dpi_aware();
            json!(capture())
        }).join().map_err(|_| "Les fenêtres n’ont pas pu être lues.".into()),
        "save" => {
            let mut s: Space = serde_json::from_value(args.get("space").cloned().unwrap_or_default()).map_err(|_| "Demande incomplète.".to_string())?;
            check(&mut s)?;
            change(|all| {
                match all.iter_mut().find(|x| !s.id.is_empty() && x.id == s.id) {
                    Some(x) => { (s.created, s.launched) = (x.created, x.launched); *x = s; }
                    None => {
                        if all.len() >= 100 { return Err("100 espaces au maximum.".into()); }
                        (s.id, s.created, s.launched) = (format!("w{:x}", chrono::Utc::now().timestamp_micros()), chrono::Utc::now().timestamp(), 0);
                        all.push(s);
                    }
                }
                Ok(())
            })?;
            Ok(state())
        }
        "delete" => { change(|all| { all.retain(|s| s.id != id); Ok(()) })?; Ok(state()) }
        "launch" => launch(&id),
        "status" => Ok(json!(*STEPS.lock().unwrap_or_else(|e| e.into_inner()))),
        "stop" => { STOP.store(true, Ordering::SeqCst); Ok(Value::Null) }
        "shortcut" => {
            let s = load().into_iter().find(|s| s.id == id).ok_or("Cet espace n’existe plus.")?;
            let p = shortcut(&dirs::desktop_dir().ok_or("Bureau introuvable.")?, &s)?;
            Ok(json!(p.file_stem().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()))
        }
        _ => Err("Demande inconnue.".into()),
    }
}

struct Workspaces;

impl Tool for Workspaces {
    fn on_hotkey(&mut self, _: &str) {
        if let Some(app) = engine::app() {
            std::thread::spawn(move || { if let Err(e) = open_panel(app, ID, "Espaces de travail", (960.0, 720.0), false) { win::toast(&e); } });
        }
    }
}

pub fn create(_: &Value) -> Option<Box<dyn Tool>> {
    Some(Box::new(Workspaces))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app() -> App {
        App { name: "Note".into(), path: "C:\\Outils\\app-1.2\\note.exe".into(), monitor: "S1".into(), work: (0, 0, 1920, 1040), scale: 1.0, x: 100, y: 100, w: 800, h: 600, ..Default::default() }
    }

    fn folder(name: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("toolityy-ws-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).unwrap();
        p
    }

    #[test]
    fn arguments_survive_and_noise_is_dropped() {
        let v = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(clean_args("C:\\x.exe", &v(&["C:\\Mes docs\\a.txt", "-n"])), "\"C:\\Mes docs\\a.txt\" -n");
        assert_eq!(clean_args("C:\\chrome.exe", &v(&["--profile-directory=Profile 1", "--flag-switches-begin", "--x", "--flag-switches-end", "--restart"])), "\"--profile-directory=Profile 1\"");
        assert_eq!(clean_args("C:\\x.exe", &v(&["-Embedding", "--restart"])), "--restart");
        assert_eq!(quote("a\\ b\\"), "\"a\\ b\\\\\"");
        assert_eq!(quote("a\\\"b"), "\"a\\\\\\\"b\"");
        assert_eq!(quote(""), "\"\"");
    }

    #[test]
    fn windows_go_back_or_to_the_main_screen() {
        let two = [("S0".to_string(), (0, 0, 1280, 680), 1.0, true), ("S1".to_string(), (0, 0, 1920, 1040), 1.0, false)];
        assert_eq!(target(&app(), &two), Some((100, 100, 900, 700)));
        assert_eq!(target(&app(), &two[..1]), Some((100, 80, 900, 680)));
        // The same screen, now at 150 %.
        assert_eq!(target(&app(), &[("S1".to_string(), (0, 0, 1920, 1040), 1.5, true)]), Some((150, 140, 1350, 1040)));
        assert_eq!(target(&app(), &[("S2".to_string(), (-1920, 0, 0, 1040), 1.0, true)]), Some((-1820, 100, -1020, 700)));
        assert_eq!(target(&app(), &[]), None);
    }

    #[test]
    fn applications_are_recognised() {
        let a = app();
        assert!(same(&a, &App { path: "c:\\outils\\APP-1.2\\note.exe".into(), ..Default::default() }));
        let new = App { path: "C:\\Outils\\app-1.3\\note.exe".into(), aumid: "com.note".into(), ..Default::default() };
        assert!(!same(&a, &new));
        assert!(same(&App { aumid: "com.note".into(), ..app() }, &new));
        // A web application is not its browser.
        let web = App { path: "C:\\chrome.exe".into(), aumid: "Chrome._crx_x".into(), by_id: true, ..Default::default() };
        assert!(!same(&web, &App { path: "C:\\chrome.exe".into(), aumid: "Chrome".into(), ..Default::default() }) && same(&web, &web));
        assert!(distance(&a, (100, 100, 900, 700), false) == 0 && distance(&a, (100, 100, 900, 700), true) == 10_000);
    }

    #[test]
    fn an_update_that_moves_the_program_is_followed() {
        let d = folder("maj");
        for v in ["app-1.10", "other"] { std::fs::create_dir_all(d.join(v)).unwrap(); std::fs::write(d.join(v).join("note.exe"), "x").unwrap(); }
        assert_eq!(find_program(&d.join("app-1.2\\note.exe").to_string_lossy()), Some(d.join("app-1.10\\note.exe")));
        assert_eq!(find_program(&d.join("lib-1\\note.exe").to_string_lossy()), None);
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn damaged_spaces_are_refused() {
        let s = |a: App| Space { name: "x".into(), apps: vec![a], ..Default::default() };
        assert!(check(&mut s(app())).is_ok());
        assert!(check(&mut Space { name: " ".into(), ..s(app()) }).is_err());
        assert!(check(&mut Space { name: "x".into(), ..Default::default() }).is_err());
        for path in ["note.exe", "C:\\a.bat", ""] { assert!(check(&mut s(App { path: path.into(), ..app() })).is_err(), "{path}"); }
        assert!(check(&mut s(App { by_id: true, ..app() })).is_err());
        assert!(check(&mut s(App { by_id: true, aumid: "..\\x".into(), ..app() })).is_err());
        let mut x = s(App { w: -5, scale: 0.0, minimized: true, maximized: true, name: String::new(), ..app() });
        check(&mut x).unwrap();
        assert!(x.apps[0].w == 50 && x.apps[0].scale == 1.0 && !x.apps[0].maximized && x.apps[0].name == "note");
        let back: Space = serde_json::from_value(serde_json::to_value(&x).unwrap()).unwrap();
        assert_eq!(back, x);
    }

    #[test]
    fn the_shortcut_opens_the_space() {
        let d = folder("lnk");
        let s = Space { id: "w1a".into(), name: "Travail : matin".into(), ..Default::default() };
        let p = shortcut(&d, &s).unwrap();
        assert_eq!(p, d.join("Travail - matin.lnk"));
        assert_eq!(shortcut(&d, &s).unwrap(), d.join("Travail - matin (2).lnk"));
        let (raw, want) = (std::fs::read(&p).unwrap(), "--wt workspaces launch w1a".encode_utf16().flat_map(|c| c.to_le_bytes()).collect::<Vec<u8>>());
        assert!(raw.windows(want.len()).any(|w| w == want));
        let args: Vec<String> = ["x.exe", "--wt", "workspaces", "launch", "w1a"].map(String::from).to_vec();
        assert_eq!(shellmenu::from_args(&args), Some(("workspaces".into(), "launch".into(), "w1a".into())));
        std::fs::remove_dir_all(d).unwrap();
    }

    /// A real window on a desktop that is never shown: described, then put back.
    #[test]
    fn a_window_is_described_and_put_back() {
        win::private_desktop(|| {
            let h = unsafe { CreateWindowExW(WINDOW_EX_STYLE(0), w!("STATIC"), w!("essai espace"), WS_OVERLAPPEDWINDOW | WS_VISIBLE, 40, 40, 400, 300, None, None, None, None) }.unwrap();
            assert!(is_work_window(h));
            let a = describe(h, &sysinfo::System::new()).unwrap();
            assert!(a.path.to_lowercase().ends_with(".exe") && a.title == "essai espace" && !a.maximized && !a.minimized && !a.admin);
            let mons: Vec<_> = screen::monitors().iter().map(|m| (monitor_key(&m.name), m.work, m.scale, m.primary)).collect();
            let at = frame(h);
            assert_eq!(Some((a.x, a.y, a.x + a.w, a.y + a.h)), at);
            unsafe { SetWindowPos(h, None, 200, 200, 500, 500, SWP_NOZORDER) }.unwrap();
            assert!(settle(&a, h, &mons));
            assert_eq!(frame(h), at);
            unsafe { let _ = ShowWindow(h, SW_MINIMIZE); }
            assert!(describe(h, &sysinfo::System::new()).unwrap().minimized);
            unsafe { DestroyWindow(h) }.unwrap();
        });
    }
}
