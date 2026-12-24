//! File explorer and archives: browse folders, open archives like folders, extract, create, test.
//!
//! `read` lists and decodes the formats, `extract` writes safely to the disk, `create` makes ZIP and 7z,
//! `files` handles folders. A long job (`Ctx`) reports its progress to the window that started it,
//! can be cancelled, and can ask a question (password, existing file, unusual size).

mod create;
mod extract;
mod files;
mod iso;
mod read;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

pub use files::cleanup;

// ---------------------------------------------------------------------------
// Shared types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
pub enum Fail {
    /// A password is needed; `true` when the one given does not work.
    Password(bool),
    Cancelled,
    Msg(String),
}

pub const CANCELLED: &str = "ANNULE";

impl From<Fail> for String {
    fn from(f: Fail) -> String {
        match f {
            Fail::Password(false) => "Un mot de passe est nécessaire.".into(),
            Fail::Password(true) => "Mot de passe incorrect.".into(),
            Fail::Cancelled => CANCELLED.into(),
            Fail::Msg(m) => m,
        }
    }
}

impl From<String> for Fail {
    fn from(m: String) -> Fail {
        Fail::Msg(m)
    }
}

pub type Res<T> = Result<T, Fail>;

pub fn msg<T>(m: impl Into<String>) -> Res<T> {
    Err(Fail::Msg(m.into()))
}

/// Disk errors in plain French.
pub fn io_text(e: &io::Error) -> String {
    match e.raw_os_error() {
        Some(32 | 33) if cfg!(windows) => return "utilisé par un autre programme".into(),
        Some(112) if cfg!(windows) => return "le disque est plein".into(),
        _ => {}
    }
    match e.kind() {
        io::ErrorKind::PermissionDenied => "accès refusé".into(),
        io::ErrorKind::NotFound => "introuvable".into(),
        io::ErrorKind::StorageFull => "le disque est plein".into(),
        io::ErrorKind::AlreadyExists => "existe déjà".into(),
        io::ErrorKind::ReadOnlyFilesystem => "disque en lecture seule".into(),
        io::ErrorKind::InvalidFilename => "nom non accepté".into(),
        _ => e.to_string(),
    }
}

/// One file or folder of an archive. Its index is its place in `Listing::entries`.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    /// Cleaned path with `/`, never absolute, never with `..`.
    pub path: String,
    pub dir: bool,
    pub size: u64,
    /// The archive does not say the size.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub unknown: bool,
    pub packed: Option<u64>,
    /// Milliseconds since 1970.
    pub mtime: Option<i64>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub encrypted: bool,
    /// Never extracted: its name leads outside the folder, or it is not a file.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub refused: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link: Option<Link>,
    #[serde(skip)]
    pub mode: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Link {
    /// Shortcut to another path; an empty target means that the content is the target.
    Soft(String),
    /// Same content as another entry of the archive.
    Hard(String),
}

impl Entry {
    /// `raw` is the name written in the archive.
    pub fn new(raw: &str, dir: bool) -> Entry {
        let (path, refused) = clean_path(raw);
        Entry { path, dir: dir || raw.ends_with(['/', '\\']), refused, ..Default::default() }
    }
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listing {
    pub format: String,
    pub entries: Vec<Entry>,
    /// The archive is damaged, only a part could be read.
    pub warning: Option<String>,
    pub archive_size: u64,
}

/// More entries than this is an attack or a mistake.
pub const MAX_ENTRIES: usize = 1_000_000;

/// (path that stays inside the folder, true when the original wanted to go elsewhere).
pub fn clean_path(raw: &str) -> (String, bool) {
    let mut refused = false;
    let mut out: Vec<String> = Vec::new();
    for (i, part) in raw.split(['/', '\\']).enumerate() {
        match part {
            "" | "." => {}
            ".." => {
                refused = true;
                out.push("__".into());
            }
            p => {
                let b = p.as_bytes();
                if i == 0 && b.len() >= 2 && b[1] == b':' && b[0].is_ascii_alphabetic() {
                    refused = true;
                }
                out.push(p.replace('\0', "_"));
            }
        }
    }
    (out.join("/"), refused)
}

/// A name that this system accepts. Windows refuses some characters, some words (CON, NUL…),
/// and drops the dots and spaces at the end.
pub fn safe_name(name: &str, windows: bool) -> String {
    let mut s: String = name.chars().map(|c| match c {
        '/' | '\\' | '\0' => '_',
        '<' | '>' | ':' | '"' | '|' | '?' | '*' if windows => '_',
        c if windows && (c as u32) < 32 => '_',
        c => c,
    }).collect();
    if windows {
        let kept = s.trim_end_matches(['.', ' ']).len();
        s = format!("{}{}", &s[..kept], "_".repeat(s.len() - kept));
        if is_reserved(&s) {
            s.insert(0, '_');
        }
    }
    if s.is_empty() || s == "." || s == ".." { "_".into() } else { s }
}

fn is_reserved(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or("").trim_end().to_uppercase();
    if ["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$", "CLOCK$"].contains(&stem.as_str()) {
        return true;
    }
    let mut c = stem.chars();
    let word: String = c.by_ref().take(3).collect();
    let rest: String = c.collect();
    (word == "COM" || word == "LPT") && matches!(rest.as_str(), "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³")
}

/// "photo (2).jpg", the first name that is free.
pub fn free_name(path: &Path) -> PathBuf {
    let dir = path.parent().unwrap_or(Path::new(""));
    let name = path.file_name().unwrap_or_default().to_string_lossy().to_string();
    let (stem, ext) = split_ext(&name);
    (2..).map(|n| dir.join(format!("{stem} ({n}){ext}"))).find(|p| p.symlink_metadata().is_err()).unwrap_or_else(|| path.into())
}

/// ("archive", ".tar.gz").
pub fn split_ext(name: &str) -> (&str, &str) {
    let low = name.to_ascii_lowercase();
    for e in [".tar.gz", ".tar.bz2", ".tar.xz", ".tar.zst", ".tar.lzma", ".tar.lz"] {
        if low.ends_with(e) && low.len() > e.len() {
            return name.split_at(name.len() - e.len());
        }
    }
    match name.rfind('.') {
        Some(i) if i > 0 => name.split_at(i),
        _ => (name, ""),
    }
}

pub fn ms(t: io::Result<std::time::SystemTime>) -> Option<i64> {
    match t.ok()?.duration_since(std::time::UNIX_EPOCH) {
        Ok(d) => i64::try_from(d.as_millis()).ok(),
        Err(e) => i64::try_from(e.duration().as_millis()).ok().map(|v| -v),
    }
}

pub fn system_time(ms: i64) -> Option<std::time::SystemTime> {
    let d = Duration::from_millis(ms.unsigned_abs());
    if ms < 0 { std::time::UNIX_EPOCH.checked_sub(d) } else { std::time::UNIX_EPOCH.checked_add(d) }
}

/// Date without a time zone (ZIP, CAB): the clock of this PC.
pub fn local_ms(y: i32, mo: u32, d: u32, h: u32, mi: u32, s: u32) -> Option<i64> {
    use chrono::TimeZone;
    let t = chrono::NaiveDate::from_ymd_opt(y, mo, d)?.and_hms_opt(h, mi, s.min(59))?;
    chrono::Local.from_local_datetime(&t).earliest().map(|t| t.timestamp_millis())
}

/// Date of the DOS age, in two 16-bit numbers.
pub fn dos_ms(date: u16, time: u16) -> Option<i64> {
    let (d, t) = (date as u32, time as u32);
    local_ms(1980 + (d >> 9) as i32, (d >> 5) & 15, d & 31, t >> 11, (t >> 5) & 63, (t & 31) * 2)
}

// ---------------------------------------------------------------------------
// Jobs
// ---------------------------------------------------------------------------

type Emit = Box<dyn Fn(Value) + Send + Sync>;
type Alive = Box<dyn Fn() -> bool + Send + Sync>;

/// A running job, seen by the code that does the work.
pub struct Ctx {
    cancel: AtomicBool,
    done: AtomicU64,
    total: AtomicU64,
    /// Bytes read from the archive, used when the final size is not known.
    read: AtomicU64,
    read_total: AtomicU64,
    last: Mutex<Option<Instant>>,
    emit: Emit,
    /// False once the window that asked for the job is gone.
    alive: Alive,
    answers: Mutex<Receiver<Value>>,
}

impl Ctx {
    pub fn new(emit: Emit, alive: Alive) -> (Arc<Ctx>, Sender<Value>) {
        let (tx, rx) = channel();
        let zero = || AtomicU64::new(0);
        (Arc::new(Ctx { cancel: AtomicBool::new(false), done: zero(), total: zero(), read: zero(), read_total: zero(), last: Mutex::new(None), emit, alive, answers: Mutex::new(rx) }), tx)
    }

    pub fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed)
    }

    pub fn check(&self) -> Res<()> {
        if self.cancelled() { Err(Fail::Cancelled) } else { Ok(()) }
    }

    pub fn set_total(&self, total: u64) {
        self.total.store(total, Ordering::Relaxed);
        self.done.store(0, Ordering::Relaxed);
    }

    pub fn set_read_total(&self, total: u64) {
        self.read.store(0, Ordering::Relaxed);
        self.read_total.store(total, Ordering::Relaxed);
    }

    /// Adds `n` bytes done and tells the window, ten times per second at most.
    pub fn step(&self, name: &str, n: u64) {
        self.done.fetch_add(n, Ordering::Relaxed);
        self.tell(name);
    }

    fn tell(&self, name: &str) {
        {
            let mut last = self.last.lock().unwrap_or_else(|e| e.into_inner());
            if last.map(|t| t.elapsed() < Duration::from_millis(100)).unwrap_or(false) {
                return;
            }
            *last = Some(Instant::now());
        }
        if !(self.alive)() {
            self.cancel.store(true, Ordering::Relaxed);
        }
        let get = |a: &AtomicU64| a.load(Ordering::Relaxed);
        let (done, total) = if get(&self.total) > 0 { (get(&self.done), get(&self.total)) } else { (get(&self.read), get(&self.read_total)) };
        (self.emit)(json!({ "type": "progress", "name": name, "done": done.min(total), "total": total }));
    }

    /// Asks the user and waits. Null, or a closed window, cancels the job.
    pub fn ask(&self, question: Value) -> Res<Value> {
        let rx = self.answers.lock().unwrap_or_else(|e| e.into_inner());
        while rx.try_recv().is_ok() {}
        (self.emit)(json!({ "type": "ask", "ask": question }));
        loop {
            self.check()?;
            match rx.recv_timeout(Duration::from_millis(200)) {
                Ok(Value::Null) | Err(RecvTimeoutError::Disconnected) => self.cancel.store(true, Ordering::Relaxed),
                Ok(v) => return Ok(v),
                Err(RecvTimeoutError::Timeout) if !(self.alive)() => self.cancel.store(true, Ordering::Relaxed),
                Err(RecvTimeoutError::Timeout) => {}
            }
        }
    }

    pub fn ask_password(&self, archive: &Path, wrong: bool) -> Res<String> {
        let name = archive.file_name().unwrap_or_default().to_string_lossy().to_string();
        self.ask(json!({ "kind": "password", "archive": name, "wrong": wrong }))?.as_str().map(String::from).ok_or(Fail::Cancelled)
    }
}

/// The archive file itself: counts what is read and stops when the job is cancelled.
pub struct Source {
    file: std::fs::File,
    ctx: Arc<Ctx>,
}

impl Source {
    pub fn open(path: &Path, ctx: &Arc<Ctx>) -> Res<Source> {
        let file = std::fs::File::open(path).map_err(|e| format!("{} : {}", path.display(), io_text(&e)))?;
        Ok(Source { file, ctx: ctx.clone() })
    }
}

impl Read for Source {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.ctx.cancelled() {
            // Not `Interrupted`: that one means "try again".
            return Err(io::Error::other(CANCELLED));
        }
        let n = self.file.read(buf)?;
        self.ctx.read.fetch_add(n as u64, Ordering::Relaxed);
        self.ctx.tell("");
        Ok(n)
    }
}

impl io::Seek for Source {
    fn seek(&mut self, pos: io::SeekFrom) -> io::Result<u64> {
        self.file.seek(pos)
    }
}

// ---------------------------------------------------------------------------
// Files that are already there
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Choice {
    Replace,
    Both,
    Skip,
}

/// Remembers "do the same for all".
#[derive(Default)]
pub struct Conflicts {
    files: Option<Choice>,
    dirs: Option<Choice>,
}

#[derive(Debug, PartialEq)]
pub enum Target {
    /// Write here; `true` when a file must be replaced.
    Write(PathBuf, bool),
    /// The folder is already there and receives the content.
    Merge,
    Skip,
}

impl Conflicts {
    /// Decides where an item goes, asking if something is in the way.
    pub fn resolve(&mut self, path: &Path, dir: bool, size: Option<u64>, mtime: Option<i64>, ctx: &Ctx) -> Res<Target> {
        let Ok(old) = path.symlink_metadata() else { return Ok(Target::Write(path.into(), false)) };
        // A file never replaces a folder, nor the opposite.
        let same_kind = old.is_dir() == dir;
        let known = if dir { self.dirs } else { self.files };
        let choice = match known {
            Some(c) if same_kind || c != Choice::Replace => c,
            _ => {
                let a = ctx.ask(json!({
                    "kind": "conflict", "path": path.to_string_lossy(), "name": path.file_name().unwrap_or_default().to_string_lossy(),
                    "dir": dir, "canReplace": same_kind, "oldSize": old.len(), "oldTime": ms(old.modified()), "newSize": size, "newTime": mtime,
                }))?;
                let c: Choice = serde_json::from_value(a["choice"].clone()).map_err(|_| Fail::Cancelled)?;
                if a["all"] == true {
                    *(if dir { &mut self.dirs } else { &mut self.files }) = Some(c);
                }
                c
            }
        };
        Ok(match choice {
            Choice::Both => Target::Write(free_name(path), false),
            Choice::Replace if same_kind && dir => Target::Merge,
            Choice::Replace if same_kind => Target::Write(path.into(), true),
            _ => Target::Skip,
        })
    }
}

/// Hidden name next to the final one: the file appears under its real name only when it is complete.
pub fn part_name(dir: &Path) -> PathBuf {
    dir.join(format!(".toolityy-{:016x}.part", rand::random::<u64>()))
}

/// Gives the finished file its name. Without `replace`, nothing can be overwritten.
pub fn publish(part: &Path, path: &Path, replace: bool) -> io::Result<()> {
    if !replace {
        #[cfg(windows)]
        {
            use windows::core::PCWSTR;
            use windows::Win32::Storage::FileSystem::{MoveFileExW, MOVE_FILE_FLAGS};
            let (a, b) = (files::wide(part), files::wide(path));
            return unsafe { MoveFileExW(PCWSTR(a.as_ptr()), PCWSTR(b.as_ptr()), MOVE_FILE_FLAGS(0)) }.map_err(files::win_error);
        }
        #[cfg(not(windows))]
        if path.symlink_metadata().is_ok() {
            return Err(io::ErrorKind::AlreadyExists.into());
        }
    }
    std::fs::rename(part, path)
}

/// Result of a job, for the page.
#[derive(Debug, Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    /// Folder or file produced.
    pub dest: String,
    pub done: u64,
    pub skipped: u64,
    pub errors: Vec<String>,
    /// Errors after the first hundred.
    pub more_errors: u64,
}

impl Report {
    pub fn error(&mut self, text: String) {
        if self.errors.len() < 100 { self.errors.push(text) } else { self.more_errors += 1 }
    }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

struct Job {
    ctx: Arc<Ctx>,
    answer: Sender<Value>,
}

static JOBS: OnceLock<Mutex<HashMap<String, Job>>> = OnceLock::new();

fn jobs() -> std::sync::MutexGuard<'static, HashMap<String, Job>> {
    JOBS.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}

/// Runs `work` away from the interface under the name `id`, chosen by the page so that it can listen first.
async fn run<T: Send + 'static>(window: tauri::WebviewWindow, id: String, work: impl FnOnce(&Arc<Ctx>) -> Res<T> + Send + 'static) -> Result<T, String> {
    use tauri::{Emitter, Manager};
    let (app, label) = (window.app_handle().clone(), window.label().to_string());
    let (app2, label2, id2) = (app.clone(), label.clone(), id.clone());
    let (ctx, answer) = Ctx::new(
        Box::new(move |mut v| {
            v["id"] = json!(id2);
            let _ = app2.emit_to(label2.as_str(), "arc-job", v);
        }),
        Box::new(move || app.get_webview_window(&label).is_some()),
    );
    {
        let mut all = jobs();
        if all.contains_key(&id) {
            return Err("Cette opération est déjà en cours.".into());
        }
        all.insert(id.clone(), Job { ctx: ctx.clone(), answer });
    }
    let r = tauri::async_runtime::spawn_blocking(move || {
        let r = work(&ctx);
        // An error caused by the cancellation is a cancellation.
        if r.is_err() && ctx.cancelled() { Err(Fail::Cancelled) } else { r }
    }).await;
    jobs().remove(&id);
    match r {
        Ok(r) => r.map_err(String::from),
        Err(_) => Err("Ce fichier a provoqué une erreur interne. Il est sans doute abîmé.".into()),
    }
}

/// Calls `f` with the password, asking for it as long as it is missing or wrong.
pub fn with_password<T>(archive: &Path, password: &mut Option<String>, ctx: &Arc<Ctx>, mut f: impl FnMut(Option<&str>) -> Res<T>) -> Res<T> {
    loop {
        match f(password.as_deref()) {
            Err(Fail::Password(wrong)) => *password = Some(ctx.ask_password(archive, wrong)?),
            r => return r,
        }
    }
}

#[tauri::command]
pub fn arc_cancel(id: String) {
    if let Some(j) = jobs().get(&id) {
        j.ctx.cancel.store(true, Ordering::Relaxed);
    }
}

#[tauri::command]
pub fn arc_answer(id: String, answer: Value) {
    if let Some(j) = jobs().get(&id) {
        let _ = j.answer.send(answer);
    }
}

#[derive(Serialize)]
pub struct Opened {
    listing: Listing,
    /// The one that worked, to avoid asking again.
    password: Option<String>,
}

#[tauri::command]
pub async fn arc_list(window: tauri::WebviewWindow, id: String, path: String, password: Option<String>) -> Result<Opened, String> {
    run(window, id, move |ctx| {
        let (path, mut password) = (PathBuf::from(path), password);
        let listing = with_password(&path, &mut password, ctx, |p| read::list(&path, p, ctx))?;
        Ok(Opened { listing, password })
    }).await
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ExtractReq {
    pub archive: String,
    pub dest: String,
    pub password: Option<String>,
    /// Paths inside the archive; empty means everything.
    pub select: Vec<String>,
    /// Folder of the archive that becomes the root of the extraction.
    pub base: String,
    /// "Extract here" with several items at the top: put them in one new folder.
    pub own_folder: bool,
}

#[tauri::command]
pub async fn arc_extract(window: tauri::WebviewWindow, id: String, req: ExtractReq) -> Result<Report, String> {
    run(window, id, move |ctx| extract::extract(&req, ctx)).await
}

#[tauri::command]
pub async fn arc_test(window: tauri::WebviewWindow, id: String, path: String, password: Option<String>) -> Result<Report, String> {
    run(window, id, move |ctx| extract::test(Path::new(&path), password, ctx)).await
}

#[tauri::command]
pub async fn arc_create(window: tauri::WebviewWindow, id: String, req: create::CreateReq) -> Result<Report, String> {
    run(window, id, move |ctx| create::create(&req, ctx)).await
}

/// Puts one file of the archive in a private temporary folder. `nested`: only to look inside it.
#[tauri::command]
pub async fn arc_open_entry(window: tauri::WebviewWindow, id: String, archive: String, entry: String, password: Option<String>, nested: bool) -> Result<String, String> {
    run(window, id, move |ctx| files::open_entry(&archive, &entry, password, nested, ctx)).await
}

/// Text or picture for the side view, from an archive or from a folder.
#[tauri::command]
pub async fn arc_preview(window: tauri::WebviewWindow, id: String, archive: Option<String>, path: String, password: Option<String>) -> Result<Value, String> {
    run(window, id, move |ctx| files::preview(archive.as_deref(), &path, password, ctx)).await
}

#[tauri::command]
pub async fn exp_transfer(window: tauri::WebviewWindow, id: String, files: Vec<String>, dest: String, cut: bool) -> Result<Report, String> {
    run(window, id, move |ctx| files::transfer(&files, &dest, cut, ctx)).await
}

#[tauri::command]
pub async fn exp_properties(window: tauri::WebviewWindow, id: String, paths: Vec<String>) -> Result<Value, String> {
    run(window, id, move |ctx| files::properties(&paths, ctx)).await
}

#[tauri::command]
pub async fn exp_search(window: tauri::WebviewWindow, id: String, path: String, query: String, hidden: bool) -> Result<Value, String> {
    run(window, id, move |ctx| files::search(&path, &query, hidden, ctx)).await
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn exp_places() -> Result<Value, String> {
    blocking(|| Ok(files::places())).await
}

#[tauri::command]
pub async fn exp_list(path: String) -> Result<Value, String> {
    blocking(move || files::list(&path)).await
}

/// What an address typed by the user points to.
#[tauri::command]
pub async fn exp_resolve(path: String) -> Result<Value, String> {
    blocking(move || files::resolve(&path)).await
}

#[tauri::command]
pub async fn exp_mkdir(path: String, name: String) -> Result<String, String> {
    blocking(move || files::mkdir(&path, &name)).await
}

#[tauri::command]
pub async fn exp_rename(path: String, name: String) -> Result<String, String> {
    blocking(move || files::rename(&path, &name)).await
}

/// `permanent` is only used after the user accepted it, on a disk without a recycle bin.
#[tauri::command]
pub async fn exp_delete(paths: Vec<String>, permanent: bool) -> Result<Value, String> {
    blocking(move || files::delete(&paths, permanent)).await
}

/// Opens with the default program. "CONFIRM" when a program comes out of an archive and was not accepted yet.
#[tauri::command]
pub async fn exp_open(path: String, confirmed: bool) -> Result<(), String> {
    blocking(move || files::open(&path, confirmed)).await
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// A job without a window: gives the answers one by one.
    pub fn ctx(answers: Vec<Value>) -> Arc<Ctx> {
        asked(answers).0
    }

    pub type Log = Arc<Mutex<Vec<Value>>>;

    /// Same, and keeps the questions.
    pub fn asked(answers: Vec<Value>) -> (Arc<Ctx>, Log) {
        let log: Log = Default::default();
        let tx: Arc<OnceLock<Sender<Value>>> = Default::default();
        let (l, t, a) = (log.clone(), tx.clone(), Mutex::new(answers.into_iter()));
        let (ctx, sender) = Ctx::new(
            Box::new(move |v| {
                if v["type"] == "ask" {
                    l.lock().unwrap().push(v["ask"].clone());
                    let _ = t.get().unwrap().send(a.lock().unwrap().next().unwrap_or(Value::Null));
                }
            }),
            Box::new(|| true),
        );
        let _ = tx.set(sender);
        (ctx, log)
    }

    /// A folder deleted at the end of the test.
    pub struct Tmp(pub PathBuf);
    impl Tmp {
        pub fn new() -> Tmp {
            let p = std::env::temp_dir().join(format!("toolityy-arc-{:016x}", rand::random::<u64>()));
            std::fs::create_dir_all(&p).unwrap();
            Tmp(p)
        }
        pub fn write(&self, name: &str, data: &[u8]) -> PathBuf {
            let p = self.0.join(name);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, data).unwrap();
            p
        }
    }
    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn paths_never_leave_the_folder() {
        assert_eq!(clean_path("a/b.txt"), ("a/b.txt".into(), false));
        assert_eq!(clean_path("./a//b\\c"), ("a/b/c".into(), false));
        assert_eq!(clean_path("/etc/x"), ("etc/x".into(), false));
        assert_eq!(clean_path("\\\\srv\\share\\x"), ("srv/share/x".into(), false));
        assert!(clean_path("../../x").1 && clean_path("a/../../x").1 && clean_path("a\\..\\x").1);
        assert!(clean_path("C:\\Windows\\x").1 && clean_path("c:x").1);
        assert!(!clean_path("../x").0.contains(".."));
        assert_eq!(clean_path("./"), (String::new(), false));
    }

    #[test]
    fn names_windows_refuses() {
        for (a, b) in [("CON", "_CON"), ("nul.txt", "_nul.txt"), ("com1", "_com1"), ("LPT9.a.b", "_LPT9.a.b"), ("COM¹", "_COM¹"), ("aux .txt", "_aux .txt"),
            ("a:b", "a_b"), ("a?.txt", "a_.txt"), ("fin. .", "fin___"), ("con10", "con10"), ("console", "console"), ("été.txt", "été.txt"), ("a\u{1}", "a_"), ("..", "__")] {
            assert_eq!(safe_name(a, true), b, "{a}");
        }
        assert_eq!(safe_name("a:b?", false), "a:b?");
        assert_eq!(safe_name("..", false), "_");
    }

    #[test]
    fn extensions_and_free_names() {
        assert_eq!(split_ext("a.tar.gz"), ("a", ".tar.gz"));
        assert_eq!(split_ext("a.b.zip"), ("a.b", ".zip"));
        assert_eq!(split_ext(".bashrc"), (".bashrc", ""));
        let t = Tmp::new();
        let p = t.write("a.txt", b"");
        t.write("a (2).txt", b"");
        assert_eq!(free_name(&p).file_name().unwrap(), "a (3).txt");
    }

    #[test]
    fn publish_never_overwrites_by_surprise() {
        let t = Tmp::new();
        let (a, b) = (t.write("new", b"new"), t.write("old", b"old"));
        assert_eq!(publish(&a, &b, false).unwrap_err().kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(std::fs::read(&b).unwrap(), b"old");
        publish(&a, &b, true).unwrap();
        assert_eq!(std::fs::read(&b).unwrap(), b"new");
    }

    #[test]
    fn questions_can_be_cancelled() {
        let c = ctx(vec![json!("x")]);
        assert_eq!(c.ask(json!({})), Ok(json!("x")));
        assert_eq!(c.ask(json!({})), Err(Fail::Cancelled));
        assert!(c.cancelled());
    }

    #[test]
    fn conflicts_remember_the_answer_and_keep_kinds_apart() {
        let t = Tmp::new();
        let (f, d) = (t.write("a.txt", b"1"), t.0.join("d"));
        std::fs::create_dir(&d).unwrap();
        let (c, log) = asked(vec![json!({ "choice": "replace", "all": true }), json!({ "choice": "both" })]);
        let mut k = Conflicts::default();
        assert_eq!(k.resolve(&f, false, None, None, &c), Ok(Target::Write(f.clone(), true)));
        assert_eq!(k.resolve(&f, false, None, None, &c), Ok(Target::Write(f.clone(), true)));
        assert_eq!(log.lock().unwrap().len(), 1);
        // A file against a folder: "replace all" does not apply.
        assert_eq!(k.resolve(&d, false, None, None, &c), Ok(Target::Write(t.0.join("d (2)"), false)));
        assert_eq!(log.lock().unwrap()[1]["canReplace"], false);
        assert_eq!(k.resolve(&t.0.join("new"), false, None, None, &c), Ok(Target::Write(t.0.join("new"), false)));
    }
}
