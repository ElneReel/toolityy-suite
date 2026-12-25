//! Automatic backup of folders, in plain files readable without Toolityy.
//!
//! On the destination, one folder per backup:
//!   Dernière copie\<dossier>\…            the files as they were at the last backup
//!   Anciennes versions\<date>\<dossier>\… what the backup of that date replaced or removed
//!   .toolityy\                            the list of added files, only needed to browse by date
//!
//! Rules: the sources are only ever read. A copy is written under a temporary
//! name, read again, then renamed. What it replaces is moved, not erased. Old
//! dates are only erased after a backup that went to its end.

use crate::store;
use chrono::{DateTime, Datelike, Local, TimeZone};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const CURRENT: &str = "Dernière copie";
const OLD: &str = "Anciennes versions";
const META: &str = ".toolityy";
const TMP: &str = ".~toolityy-";
const MAX_ISSUES: usize = 200;
const HOUR: i64 = 3_600_000;
const README: &str = "Sauvegarde faite par Toolityy Suite\r\n\r\nCes fichiers sont normaux : ouvrez-les ou copiez-les sans Toolityy.\r\n\r\n« Dernière copie » : vos dossiers tels qu’à la dernière sauvegarde.\r\n« Anciennes versions » : un dossier par date, avec les fichiers que la sauvegarde de cette date a remplacés ou retirés.\r\n« .toolityy » : sert à Toolityy pour retrouver l’état d’une date. Ne le modifiez pas.\r\n";

// ------------------------------------------------------------------ settings

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Plan {
    pub id: String,
    pub name: String,
    pub sources: Vec<String>,
    pub dest: String,
    /// "hourly", "daily", "weekly" or "plug".
    pub freq: String,
    /// "HH:MM" for daily and weekly.
    pub time: String,
    /// 0 = Monday.
    pub weekday: u32,
    /// Number of dates kept.
    pub keep: usize,
    pub enabled: bool,
    /// Our folder in the destination, chosen at the first backup.
    pub folder: Option<String>,
    pub last: Last,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Last {
    /// Milliseconds since 1970; 0 = never.
    pub run: i64,
    pub success: i64,
    pub retry_at: i64,
    pub message: String,
    pub issues: Vec<Issue>,
    pub issue_count: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Issue {
    pub path: String,
    pub error: String,
}

const KEY: &str = "folder_backup";

fn config_lock() -> MutexGuard<'static, ()> {
    static LOCK: Mutex<()> = Mutex::new(());
    LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

fn load_plans() -> Vec<Plan> {
    serde_json::from_value(store::read_json_value(KEY, json!([]))).unwrap_or_default()
}

fn update_plans<T>(f: impl FnOnce(&mut Vec<Plan>) -> Result<T, String>) -> Result<T, String> {
    let _guard = config_lock();
    let mut plans = load_plans();
    let r = f(&mut plans)?;
    store::write_json_value(KEY, &serde_json::to_value(&plans).map_err(|e| e.to_string())?)?;
    Ok(r)
}

fn update_plan(id: &str, f: impl FnOnce(&mut Plan)) {
    let r = update_plans(|l| {
        if let Some(p) = l.iter_mut().find(|p| p.id == id) {
            f(p);
        }
        Ok(())
    });
    if let Err(e) = r {
        eprintln!("Réglages de sauvegarde non enregistrés : {e}");
    }
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

// --------------------------------------------------------------------- paths

/// Absolute path without the 260 character limit of Windows.
fn long(p: &Path) -> PathBuf {
    let full = std::path::absolute(p).unwrap_or_else(|_| p.to_path_buf());
    if !cfg!(windows) {
        return full;
    }
    let s = full.to_string_lossy();
    if s.starts_with(r"\\?\") || s.starts_with(r"\\.\") {
        full.clone()
    } else if let Some(rest) = s.strip_prefix(r"\\") {
        PathBuf::from(format!(r"\\?\UNC\{rest}"))
    } else {
        PathBuf::from(format!(r"\\?\{s}"))
    }
}

fn shown(p: &Path) -> String {
    let s = p.to_string_lossy();
    match s.strip_prefix(r"\\?\UNC\") {
        Some(rest) => format!(r"\\{rest}"),
        None => s.strip_prefix(r"\\?\").unwrap_or(&s).to_string(),
    }
}

/// `rel` always uses "/".
fn at(base: &Path, rel: &str) -> PathBuf {
    let mut p = base.to_path_buf();
    p.extend(rel.split('/').filter(|c| !c.is_empty()));
    p
}

/// Two names that differ by their capitals are the same file on Windows.
fn key(rel: &str) -> String {
    if cfg!(windows) { rel.to_lowercase() } else { rel.to_string() }
}

/// Real place of a path, links resolved as far as it exists.
fn real(p: &Path) -> PathBuf {
    let full = std::path::absolute(p).unwrap_or_else(|_| p.to_path_buf());
    let (mut head, mut tail) = (full.clone(), Vec::new());
    let r = loop {
        if let Ok(c) = head.canonicalize() {
            break tail.iter().rev().fold(c, |a: PathBuf, n| a.join(n));
        }
        match (head.file_name().map(|n| n.to_owned()), head.parent().map(Path::to_path_buf)) {
            (Some(n), Some(up)) => {
                tail.push(n);
                head = up;
            }
            _ => break full,
        }
    };
    PathBuf::from(key(&shown(&r)))
}

fn check_plan(p: &Plan) -> Result<(), String> {
    if p.name.trim().is_empty() {
        return Err("Donnez un nom à cette sauvegarde.".into());
    }
    if p.sources.is_empty() {
        return Err("Choisissez au moins un dossier à sauvegarder.".into());
    }
    if p.dest.is_empty() || !Path::new(&p.dest).is_absolute() {
        return Err("Choisissez où mettre la sauvegarde.".into());
    }
    if !["hourly", "daily", "weekly", "plug"].contains(&p.freq.as_str()) || clock(&p.time).is_none() || p.weekday > 6 {
        return Err("Fréquence non valable.".into());
    }
    let dest = real(Path::new(&p.dest));
    let sources: Vec<PathBuf> = p.sources.iter().map(|s| real(Path::new(s))).collect();
    for (i, s) in sources.iter().enumerate() {
        if dest.starts_with(s) {
            return Err(format!("La sauvegarde ne peut pas être rangée dans un dossier qu’elle copie : {}", p.sources[i]));
        }
        if s.starts_with(&dest) {
            return Err(format!("Ce dossier est déjà dans la destination : {}. Choisissez une destination séparée.", p.sources[i]));
        }
        if let Some(j) = sources.iter().enumerate().position(|(j, o)| j != i && s.starts_with(o)) {
            return Err(format!("{} est déjà compris dans {}.", p.sources[i], p.sources[j]));
        }
    }
    Ok(())
}

// ------------------------------------------------------------------ folders

struct Item {
    rel: String,
    size: u64,
    mtime: SystemTime,
}

#[derive(Default)]
struct Walk {
    files: BTreeMap<String, Item>,
    /// Folders and files that could not be read: their copies must be kept.
    kept: Vec<String>,
    issues: Vec<Issue>,
    links: usize,
    leftovers: Vec<PathBuf>,
}

impl Walk {
    fn is_kept(&self, k: &str) -> bool {
        self.kept.iter().any(|p| p.is_empty() || k.strip_prefix(p.as_str()).is_some_and(|r| r.is_empty() || r.starts_with('/')))
    }
}

/// Kept online only: reading it would download it.
fn online_only(_m: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        return _m.file_attributes() & (0x1000 | 0x40000 | 0x400000) != 0;
    }
    #[cfg(not(windows))]
    false
}

/// Every file below `base`. Links and junctions are never followed.
fn walk(base: &Path, source: bool, cancel: &AtomicBool) -> Walk {
    let mut w = Walk::default();
    let mut stack = vec![(base.to_path_buf(), String::new())];
    let is_drive = base.parent().is_none();
    while let Some((dir, rel)) = stack.pop() {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        let entries = match fs::read_dir(&dir) {
            Ok(r) => r,
            Err(e) => {
                w.issues.push(Issue { path: shown(&dir), error: format!("dossier illisible, {}", io_text(&e)) });
                w.kept.push(key(&rel));
                continue;
            }
        };
        for e in entries {
            let Ok(e) = e else {
                w.issues.push(Issue { path: shown(&dir), error: "dossier lu en partie seulement".into() });
                w.kept.push(key(&rel));
                break;
            };
            let Some(name) = e.file_name().to_str().map(str::to_string) else {
                w.issues.push(Issue { path: shown(&e.path()), error: "nom de fichier non valable".into() });
                continue;
            };
            let sub = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
            let m = match e.metadata() {
                Ok(m) => m,
                Err(err) => {
                    w.issues.push(Issue { path: shown(&e.path()), error: io_text(&err) });
                    w.kept.push(key(&sub));
                    continue;
                }
            };
            if m.file_type().is_symlink() {
                w.links += 1;
            } else if m.is_dir() {
                let system = is_drive && rel.is_empty() && ["$recycle.bin", "system volume information"].contains(&name.to_lowercase().as_str());
                // A backup of ours inside a source would grow for ever.
                if !(source && (system || e.path().join(META).join("plan.json").exists())) {
                    stack.push((e.path(), sub));
                }
            } else if m.is_file() {
                if name.starts_with(TMP) {
                    w.leftovers.push(e.path());
                } else if source && is_drive && rel.is_empty() && ["pagefile.sys", "hiberfil.sys", "swapfile.sys"].contains(&name.to_lowercase().as_str()) {
                } else if source && online_only(&m) {
                    w.issues.push(Issue { path: shown(&e.path()), error: "présent seulement en ligne (OneDrive…), non copié".into() });
                    w.kept.push(key(&sub));
                } else {
                    w.files.insert(key(&sub), Item { rel: sub, size: m.len(), mtime: m.modified().unwrap_or(UNIX_EPOCH) });
                }
            }
        }
    }
    w
}

fn io_text(e: &io::Error) -> String {
    match (e.raw_os_error(), e.kind()) {
        (Some(32 | 33), _) if cfg!(windows) => "ouvert dans un autre programme".into(),
        (_, io::ErrorKind::PermissionDenied) => "accès refusé".into(),
        (_, io::ErrorKind::NotFound) => "introuvable".into(),
        _ => e.to_string(),
    }
}

fn is_full(e: &io::Error) -> bool {
    matches!(e.kind(), io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded) || (cfg!(windows) && matches!(e.raw_os_error(), Some(39 | 112)))
}

/// `copy` may be on a disk that rounds dates: 2 s on FAT, 10 ms on exFAT.
fn same_time(source: SystemTime, copy: SystemTime) -> bool {
    let ns = |t: SystemTime| t.duration_since(UNIX_EPOCH).map(|d| d.as_nanos() as i128).unwrap_or(0);
    let (a, b) = (ns(source), ns(copy));
    a == b || [10_000_000i128, 2_000_000_000].iter().any(|step| b % step == 0 && (a - b).abs() <= *step)
}

// ------------------------------------------------------------------- copying

pub struct Ctx<'a> {
    cancel: &'a AtomicBool,
    free: &'a dyn Fn(&Path) -> Option<u64>,
    /// (files done, bytes just copied, current file)
    step: &'a dyn Fn(usize, u64, &str),
}

#[derive(Debug, PartialEq)]
enum Stop {
    Cancelled,
    Full,
    Gone,
    Other(String),
}

enum CopyError {
    /// Only this file is concerned.
    File(String),
    Stop(Stop),
}

fn hash_file(p: &Path, cancel: &AtomicBool) -> io::Result<[u8; 32]> {
    let (mut f, mut h, mut buf) = (File::open(p)?, Sha256::new(), vec![0u8; 1 << 20]);
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(io::ErrorKind::Interrupted.into());
        }
        match f.read(&mut buf) {
            Ok(0) => return Ok(h.finalize().into()),
            Ok(n) => h.update(&buf[..n]),
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }
}

/// Copies `src` to a temporary file beside `dst`, reads it again and returns it.
/// `root` tells a disconnected disk from a problem with one file.
fn copy_verified(src: &Path, dst: &Path, root: &Path, ctx: &Ctx) -> Result<PathBuf, CopyError> {
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let dir = dst.parent().unwrap_or(root);
    let write_error = |e: io::Error, size: u64| {
        if !root.is_dir() {
            CopyError::Stop(Stop::Gone)
        } else if is_full(&e) {
            // FAT32 also says "full" for a file over 4 GB.
            match (ctx.free)(root) {
                Some(f) if f > size + (64 << 20) => CopyError::File("trop gros pour ce disque (4 Go au plus par fichier en FAT32)".into()),
                _ => CopyError::Stop(Stop::Full),
            }
        } else {
            CopyError::File(format!("copie impossible, {}", io_text(&e)))
        }
    };
    let tmp = dir.join(format!("{TMP}{}-{}.tmp", std::process::id(), SEQ.fetch_add(1, Ordering::Relaxed)));
    let attempt = || -> Result<bool, CopyError> {
        let read_error = |e: io::Error| CopyError::File(io_text(&e));
        let mut from = File::open(src).map_err(read_error)?;
        let before = from.metadata().map_err(read_error)?;
        let size = before.len();
        if (ctx.free)(root).is_some_and(|f| f < size + (4 << 20)) {
            return Err(if root.is_dir() { CopyError::Stop(Stop::Full) } else { CopyError::Stop(Stop::Gone) });
        }
        // Never makes the folder of a disk that has gone.
        if !root.is_dir() {
            return Err(CopyError::Stop(Stop::Gone));
        }
        fs::create_dir_all(dir).map_err(|e| write_error(e, size))?;
        let mut to = File::create(&tmp).map_err(|e| write_error(e, size))?;
        let (mut h, mut buf) = (Sha256::new(), vec![0u8; 1 << 20]);
        loop {
            if ctx.cancel.load(Ordering::Relaxed) {
                return Err(CopyError::Stop(Stop::Cancelled));
            }
            let n = match from.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => n,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) => return Err(read_error(e)),
            };
            h.update(&buf[..n]);
            to.write_all(&buf[..n]).map_err(|e| write_error(e, size))?;
            (ctx.step)(0, n as u64, "");
        }
        let after = from.metadata().map_err(read_error)?;
        if after.len() != size || after.modified().ok() != before.modified().ok() {
            return Ok(false);
        }
        if let Ok(t) = before.modified() {
            to.set_modified(t).map_err(|e| write_error(e, size))?;
        }
        to.sync_all().map_err(|e| write_error(e, size))?;
        drop(to);
        match hash_file(&tmp, ctx.cancel) {
            Ok(x) if x[..] == h.finalize()[..] => Ok(true),
            Ok(_) => Err(CopyError::File("la copie relue est différente : le disque de sauvegarde est peut-être abîmé".into())),
            Err(_) if ctx.cancel.load(Ordering::Relaxed) => Err(CopyError::Stop(Stop::Cancelled)),
            Err(e) => Err(write_error(e, size)),
        }
    };
    let r = match attempt() {
        Ok(false) => attempt(),
        r => r,
    };
    match r {
        Ok(true) => Ok(tmp),
        Ok(false) => {
            let _ = fs::remove_file(&tmp);
            Err(CopyError::File("en cours de modification, sera copié la prochaine fois".into()))
        }
        Err(e) => {
            let _ = fs::remove_file(&tmp);
            Err(e)
        }
    }
}

/// Not store::write_atomic: that one also feeds the version history of documents.
fn write_small(p: &Path, bytes: &[u8]) -> io::Result<()> {
    let tmp = p.with_extension("tmp");
    let mut f = File::create(&tmp)?;
    f.write_all(bytes)?;
    f.sync_all()?;
    drop(f);
    fs::rename(&tmp, p)
}

// -------------------------------------------------------------------- dates

/// A backup that changed something.
struct Run {
    seq: u64,
    stamp: String,
    at: i64,
    done: bool,
    added: Vec<String>,
}

fn runs_dir(root: &Path) -> PathBuf {
    root.join(META).join("dates")
}

/// Oldest first. A line cut by a power failure is ignored.
fn read_runs(root: &Path) -> Vec<Run> {
    let mut out: Vec<Run> = fs::read_dir(runs_dir(root))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let stamp = e.file_name().to_str()?.strip_suffix(".jsonl")?.to_string();
            let txt = String::from_utf8_lossy(&fs::read(e.path()).ok()?).into_owned();
            let mut lines = txt.lines().filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok());
            let head = lines.next()?;
            let mut run = Run { seq: head["seq"].as_u64()?, stamp, at: head["at"].as_i64()?, done: false, added: Vec::new() };
            for l in lines {
                if let Some(a) = l["+"].as_str() {
                    run.added.push(a.to_string());
                } else if l["done"] == true {
                    run.done = true;
                }
            }
            Some(run)
        })
        .collect();
    out.sort_by_key(|r| r.seq);
    out
}

/// Written before each change, so that a cut leaves nothing unexplained.
struct Journal<'a> {
    root: &'a Path,
    now: DateTime<Local>,
    open: Option<(File, String)>,
}

impl Journal<'_> {
    fn stamp(&mut self) -> io::Result<String> {
        if let Some((_, s)) = &self.open {
            return Ok(s.clone());
        }
        let dir = runs_dir(self.root);
        fs::create_dir_all(&dir)?;
        let seq = read_runs(self.root).last().map_or(1, |r| r.seq + 1);
        let base = self.now.format("%Y-%m-%d %Hh%M").to_string();
        let stamp = (1..)
            .map(|n| if n == 1 { base.clone() } else { format!("{base} ({n})") })
            .find(|s| !dir.join(format!("{s}.jsonl")).exists() && !self.root.join(OLD).join(s).exists())
            .unwrap_or(base);
        let mut f = fs::OpenOptions::new().create_new(true).append(true).open(dir.join(format!("{stamp}.jsonl")))?;
        writeln!(f, "{}", json!({ "seq": seq, "at": self.now.timestamp_millis() }))?;
        f.sync_all()?;
        self.open = Some((f, stamp.clone()));
        Ok(stamp)
    }

    fn line(&mut self, v: serde_json::Value) -> io::Result<()> {
        self.stamp()?;
        match &mut self.open {
            Some((f, _)) => f.write_all(format!("{v}\n").as_bytes()),
            None => Ok(()),
        }
    }

    /// Moves the present copy of a file to the folder of this date.
    fn set_aside(&mut self, rel: &str) -> io::Result<PathBuf> {
        let stamp = self.stamp()?;
        let to = at(&self.root.join(OLD).join(stamp), rel);
        if let Some(d) = to.parent() {
            fs::create_dir_all(d)?;
        }
        fs::rename(at(&self.root.join(CURRENT), rel), &to)?;
        Ok(to)
    }
}

/// Keeps the last `keep` dates. The files set aside by the oldest one kept only
/// served the dates before it.
fn prune(root: &Path, keep: usize) {
    let runs = read_runs(root);
    let first = runs.len().saturating_sub(keep.max(2));
    if first == 0 {
        return;
    }
    for (i, r) in runs.iter().enumerate().take(first + 1) {
        let old = root.join(OLD).join(&r.stamp);
        if old.exists() && fs::remove_dir_all(&old).is_err() {
            return;
        }
        if i < first {
            let _ = fs::remove_file(runs_dir(root).join(format!("{}.jsonl", r.stamp)));
        }
    }
}

// -------------------------------------------------------------------- backup

#[derive(Default, Debug)]
struct Report {
    copied: usize,
    bytes: u64,
    removed: usize,
    links: usize,
    issues: Vec<Issue>,
    issue_count: usize,
    stop: Option<Stop>,
}

impl Report {
    fn issue(&mut self, path: String, error: String) {
        self.issue_count += 1;
        if self.issues.len() < MAX_ISSUES {
            self.issues.push(Issue { path, error });
        }
    }
}

/// Folder name of each source in the backup, always the same afterwards.
fn labels(root: &Path, sources: &[String]) -> Result<Vec<String>, String> {
    let file = root.join(META).join("dossiers.json");
    let mut map: BTreeMap<String, String> = fs::read(&file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    let (mut out, known) = (Vec::new(), map.len());
    for s in sources {
        let k = key(&shown(&long(Path::new(s))));
        if !map.contains_key(&k) {
            let base = match Path::new(s).file_name() {
                Some(n) => n.to_string_lossy().to_string(),
                None => format!("Disque {}", s.chars().filter(|c| c.is_alphanumeric()).collect::<String>()),
            };
            let taken: HashSet<String> = map.values().map(|v| v.to_lowercase()).collect();
            let name = (1..)
                .map(|n| if n == 1 { base.clone() } else { format!("{base} ({n})") })
                .find(|n| !taken.contains(&n.to_lowercase()) && !root.join(CURRENT).join(n).exists())
                .unwrap_or(base);
            map.insert(k.clone(), name);
        }
        out.push(map[&k].clone());
    }
    if map.len() != known {
        let txt = serde_json::to_vec_pretty(&map).map_err(|e| e.to_string())?;
        write_small(&file, &txt).map_err(|e| format!("Écriture impossible dans la sauvegarde : {}", io_text(&e)))?;
    }
    Ok(out)
}

fn backup(sources: &[String], root: &Path, keep: usize, now: DateTime<Local>, ctx: &Ctx, total: &dyn Fn(usize, u64)) -> Report {
    let mut r = Report::default();
    r.stop = backup_into(sources, root, now, ctx, total, &mut r).err();
    if r.stop.is_none() {
        prune(root, keep);
    }
    r
}

fn backup_into(sources: &[String], root: &Path, now: DateTime<Local>, ctx: &Ctx, total: &dyn Fn(usize, u64), r: &mut Report) -> Result<(), Stop> {
    let current = root.join(CURRENT);
    let dest_error = |e: io::Error| if !root.is_dir() { Stop::Gone } else if is_full(&e) { Stop::Full } else { Stop::Other(format!("Écriture impossible dans la sauvegarde : {}", io_text(&e))) };
    let labels = labels(root, sources).map_err(|e| if root.is_dir() { Stop::Other(e) } else { Stop::Gone })?;
    let check = || match ctx.cancel.load(Ordering::Relaxed) {
        true => Err(Stop::Cancelled),
        false if !root.is_dir() => Err(Stop::Gone),
        false => Ok(()),
    };

    // What to do is decided before anything is touched.
    let (mut gone, mut todo) = (Vec::new(), Vec::new());
    for (source, label) in sources.iter().zip(&labels) {
        (ctx.step)(0, 0, source);
        let from = long(Path::new(source));
        if !from.is_dir() {
            r.issue(source.clone(), "dossier introuvable, sa copie précédente est gardée".into());
            continue;
        }
        let mut have = walk(&from, true, ctx.cancel);
        let mirror = walk(&current.join(label), false, ctx.cancel);
        check()?;
        for p in &mirror.leftovers {
            let _ = fs::remove_file(p);
        }
        r.links += have.links;
        for i in std::mem::take(&mut have.issues) {
            r.issue(i.path, i.error);
        }
        if have.files.is_empty() && have.kept.is_empty() && !mirror.files.is_empty() {
            r.issue(source.clone(), "ce dossier est devenu vide, sa copie précédente est gardée".into());
            continue;
        }
        for (k, i) in &mirror.files {
            if !have.files.contains_key(k) && !have.is_kept(k) {
                gone.push(format!("{label}/{}", i.rel));
            }
        }
        for (k, i) in have.files {
            let copy = mirror.files.get(&k);
            if copy.is_some_and(|c| c.size == i.size && same_time(i.mtime, c.mtime)) {
                continue;
            }
            todo.push((at(&from, &i.rel), format!("{label}/{}", copy.map_or(&i.rel, |c| &c.rel)), i));
        }
    }

    total(todo.len(), todo.iter().map(|t| t.2.size).sum());

    let mut journal = Journal { root, now, open: None };
    for rel in gone {
        check()?;
        journal.stamp().map_err(&dest_error)?;
        match journal.set_aside(&rel) {
            Ok(_) => {
                r.removed += 1;
                // Empty folders would hide a file that now has their name.
                let mut up = rel.as_str();
                while let Some((dir, _)) = up.rsplit_once('/') {
                    if !dir.contains('/') || fs::remove_dir(at(&current, dir)).is_err() {
                        break;
                    }
                    up = dir;
                }
            }
            Err(_) if !root.is_dir() => return Err(Stop::Gone),
            Err(e) => r.issue(shown(&at(&current, &rel)), io_text(&e)),
        }
    }
    for (src, rel, item) in todo {
        check()?;
        (ctx.step)(1, 0, &shown(&src));
        let dst = at(&current, &rel);
        // Only the date changed: no new version.
        if fs::metadata(&dst).is_ok_and(|m| m.is_file() && m.len() == item.size) {
            if let (Ok(a), Ok(b)) = (hash_file(&src, ctx.cancel), hash_file(&dst, ctx.cancel)) {
                if a == b {
                    if let Ok(f) = fs::OpenOptions::new().write(true).open(&dst) {
                        let _ = f.set_modified(item.mtime);
                    }
                    continue;
                }
            }
            check()?;
        }
        let tmp = match copy_verified(&src, &dst, root, ctx) {
            Ok(t) => t,
            Err(CopyError::File(e)) => {
                r.issue(shown(&src), e);
                continue;
            }
            Err(CopyError::Stop(s)) => return Err(s),
        };
        let publish = (|| {
            journal.line(json!({ "+": rel }))?;
            let aside = if dst.symlink_metadata().is_ok() { Some(journal.set_aside(&rel)?) } else { None };
            fs::rename(&tmp, &dst).inspect_err(|_| {
                if let Some(a) = &aside {
                    let _ = fs::rename(a, &dst);
                }
            })
        })();
        if let Err(e) = publish {
            let _ = fs::remove_file(&tmp);
            match dest_error(e) {
                Stop::Other(e) => r.issue(shown(&src), e),
                s => return Err(s),
            }
            continue;
        }
        r.copied += 1;
        r.bytes += item.size;
    }
    if journal.open.is_some() {
        journal.line(json!({ "done": true })).map_err(&dest_error)?;
        if let Some((f, _)) = &journal.open {
            f.sync_all().map_err(&dest_error)?;
        }
    }
    Ok(())
}


// ------------------------------------------------------------------ browsing

pub struct Kept {
    rel: String,
    base: Arc<PathBuf>,
    size: u64,
    mtime: SystemTime,
}

type Tree = BTreeMap<String, Kept>;

/// Every file as it was after the backup `seq`.
fn tree_at(root: &Path, seq: u64) -> Result<Tree, String> {
    let never = AtomicBool::new(false);
    let mut tree = Tree::new();
    let put = |tree: &mut Tree, base: PathBuf| {
        let base = Arc::new(base);
        for (k, i) in walk(&base, false, &never).files {
            tree.insert(k, Kept { rel: i.rel, base: base.clone(), size: i.size, mtime: i.mtime });
        }
    };
    let runs = read_runs(root);
    if !runs.iter().any(|r| r.seq == seq) {
        return Err("Cette date n’est plus dans la sauvegarde.".into());
    }
    put(&mut tree, root.join(CURRENT));
    for r in runs.iter().rev().take_while(|r| r.seq > seq) {
        for a in &r.added {
            tree.remove(&key(a));
        }
        let old = root.join(OLD).join(&r.stamp);
        if old.is_dir() {
            put(&mut tree, old);
        }
    }
    Ok(tree)
}

static TREE: Mutex<Option<(PathBuf, u64, Arc<Tree>)>> = Mutex::new(None);

fn cached_tree(root: &Path, seq: u64) -> Result<Arc<Tree>, String> {
    let mut c = TREE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((r, s, t)) = &*c {
        if r == root && *s == seq {
            return Ok(t.clone());
        }
    }
    let t = Arc::new(tree_at(root, seq)?);
    *c = Some((root.to_path_buf(), seq, t.clone()));
    Ok(t)
}

fn forget_tree() {
    *TREE.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    name: String,
    rel: String,
    dir: bool,
    size: u64,
    /// Files inside, for a folder.
    files: usize,
    modified: u64,
}

#[derive(Serialize)]
pub struct Listing {
    entries: Vec<Entry>,
    total: usize,
}

fn millis(t: SystemTime) -> u64 {
    t.duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn browse(tree: &Tree, dir: &str, query: &str) -> Listing {
    let query = query.trim().to_lowercase();
    let file = |i: &Kept, name: &str| Entry { name: name.into(), rel: i.rel.clone(), dir: false, size: i.size, files: 0, modified: millis(i.mtime) };
    let mut entries: Vec<Entry> = if query.is_empty() {
        let prefix = if dir.is_empty() { String::new() } else { format!("{}/", key(dir)) };
        let (mut dirs, mut files) = (BTreeMap::<String, Entry>::new(), Vec::new());
        for (k, i) in tree.range(prefix.clone()..).take_while(|(k, _)| k.starts_with(&prefix)) {
            let depth = prefix.matches('/').count();
            let parts: Vec<&str> = i.rel.split('/').collect();
            if parts.len() == depth + 1 {
                files.push(file(i, parts[depth]));
            } else {
                let name = k[prefix.len()..].split('/').next().unwrap_or("").to_string();
                let d = dirs.entry(name).or_insert_with(|| Entry { name: parts[depth].into(), rel: parts[..=depth].join("/"), dir: true, size: 0, files: 0, modified: 0 });
                d.size += i.size;
                d.files += 1;
            }
        }
        dirs.into_values().chain(files).collect()
    } else {
        tree.values().filter(|i| i.rel.rsplit('/').next().unwrap_or("").to_lowercase().contains(&query)).map(|i| file(i, &i.rel)).collect()
    };
    let total = entries.len();
    entries.truncate(1000);
    Listing { entries, total }
}

// ------------------------------------------------------------------- restore

#[derive(Default, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Restored {
    /// Files already there, when nothing was done and a choice is needed.
    conflicts: usize,
    examples: Vec<String>,
    restored: usize,
    skipped: usize,
    issues: Vec<Issue>,
    message: String,
}

/// `mode`: "ask" (does nothing when a file is already there), "replace", "both" or "skip".
fn restore(root: &Path, tree: &Tree, items: &[String], dest: &Path, mode: &str, ctx: &Ctx, total: &dyn Fn(usize, u64)) -> Result<Restored, String> {
    if !dest.is_absolute() || !dest.is_dir() {
        return Err("Ce dossier n’existe pas.".into());
    }
    if real(dest).starts_with(real(root)) {
        return Err("Choisissez un dossier en dehors de la sauvegarde.".into());
    }
    let dest = long(dest);
    let mut chosen: BTreeMap<String, (&Kept, PathBuf)> = BTreeMap::new();
    for it in items {
        let (k, up) = (key(it), it.rsplit_once('/').map_or(0, |(d, _)| d.len() + 1));
        let inside = format!("{k}/");
        let below = tree.range(inside.clone()..).take_while(|(x, _)| x.starts_with(&inside));
        for (x, kept) in tree.get_key_value(&k).into_iter().chain(below) {
            // Same number of characters before the chosen name, whatever the capitals.
            let rel: Vec<&str> = kept.rel.split('/').skip(it[..up].matches('/').count()).collect();
            chosen.insert(x.clone(), (kept, at(&dest, &rel.join("/"))));
        }
    }
    let there: Vec<&PathBuf> = chosen.values().map(|(_, to)| to).filter(|to| to.symlink_metadata().is_ok()).collect();
    if mode == "ask" && !there.is_empty() {
        return Ok(Restored { conflicts: there.len(), examples: there.iter().take(5).map(|p| shown(p)).collect(), ..Default::default() });
    }
    total(chosen.len(), chosen.values().map(|(k, _)| k.size).sum());
    let mut r = Restored::default();
    for (kept, to) in chosen.into_values() {
        if ctx.cancel.load(Ordering::Relaxed) {
            r.message = "Restauration annulée : les fichiers déjà copiés sont restés en place.".into();
            break;
        }
        (ctx.step)(1, 0, &kept.rel);
        if mode == "skip" && to.symlink_metadata().is_ok() {
            r.skipped += 1;
            continue;
        }
        let issue = |error: String| Issue { path: shown(&to), error };
        let tmp = match copy_verified(&at(&kept.base, &kept.rel), &to, &dest, ctx) {
            Ok(t) => t,
            Err(CopyError::File(e)) => {
                r.issues.push(issue(e));
                continue;
            }
            Err(CopyError::Stop(s)) => {
                r.message = match s {
                    Stop::Cancelled => "Restauration annulée : les fichiers déjà copiés sont restés en place.".into(),
                    Stop::Full => "Disque plein : la restauration s’est arrêtée.".into(),
                    Stop::Gone => "Le disque de destination n’est plus accessible.".into(),
                    Stop::Other(e) => e,
                };
                break;
            }
        };
        let mut target = to.clone();
        // Also covers a file that appeared since the question was asked.
        if mode != "replace" && target.symlink_metadata().is_ok() {
            let (stem, ext) = (to.file_stem().unwrap_or_default().to_string_lossy().to_string(), to.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default());
            target = (1..).map(|n| to.with_file_name(format!("{stem} (sauvegarde{}){ext}", if n == 1 { String::new() } else { format!(" {n}") }))).find(|p| p.symlink_metadata().is_err()).unwrap_or(target);
        }
        match fs::rename(&tmp, &target) {
            Ok(()) => r.restored += 1,
            Err(e) => {
                let _ = fs::remove_file(&tmp);
                r.issues.push(issue(io_text(&e)));
            }
        }
    }
    Ok(r)
}

// ------------------------------------------------------------- where and when

enum Place {
    /// Folder of the backup, or of the destination when nothing was saved yet.
    Ready(PathBuf),
    Missing,
    /// The path exists but our folder is not there: another disk has its letter.
    WrongDisk,
}

fn belongs(root: &Path, id: &str) -> bool {
    fs::read(root.join(META).join("plan.json")).ok().and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok()).is_some_and(|v| v["id"] == id)
}

fn place(p: &Plan) -> Place {
    let dest = long(Path::new(&p.dest));
    let Some(folder) = &p.folder else {
        return if dest.is_dir() { Place::Ready(dest) } else { Place::Missing };
    };
    let root = dest.join(folder);
    if belongs(&root, &p.id) {
        return Place::Ready(root);
    }
    // The disk may have come back under another letter.
    let bytes = p.dest.as_bytes();
    if cfg!(windows) && bytes.len() > 2 && bytes[1] == b':' {
        for d in sysinfo::Disks::new_with_refreshed_list().list() {
            let other = d.mount_point().join(p.dest[2..].trim_start_matches(['\\', '/'])).join(folder);
            if belongs(&long(&other), &p.id) {
                return Place::Ready(long(&other));
            }
        }
    }
    if dest.is_dir() { Place::WrongDisk } else { Place::Missing }
}

fn clock(t: &str) -> Option<(u32, u32)> {
    let (h, m) = t.split_once(':')?;
    Some((h.parse().ok().filter(|h| *h < 24)?, m.parse().ok().filter(|m| *m < 60)?))
}

/// A backup is due. A time missed while the program was closed is caught up.
fn is_due(p: &Plan, now: DateTime<Local>, just_plugged: bool) -> bool {
    let ms = now.timestamp_millis();
    if !p.enabled || p.last.retry_at > ms && p.last.retry_at - ms <= HOUR {
        return false;
    }
    // A date in the future comes from a clock that was wrong.
    let last = if p.last.run > ms { 0 } else { p.last.run };
    if p.last.retry_at > 0 {
        return true;
    }
    match p.freq.as_str() {
        "hourly" => ms - last >= HOUR,
        "plug" => just_plugged && ms - last > HOUR / 6,
        f => {
            let Some((h, m)) = clock(&p.time) else { return false };
            (0..8)
                .map(|back| now.date_naive() - chrono::Duration::days(back))
                .filter(|d| f == "daily" || d.weekday().num_days_from_monday() == p.weekday)
                .filter_map(|d| Local.from_local_datetime(&d.and_hms_opt(h, m, 0)?).earliest())
                .find(|t| *t <= now)
                .is_some_and(|t| last < t.timestamp_millis())
        }
    }
}

// ----------------------------------------------------------------------- jobs

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    plan: String,
    /// "backup" or "restore".
    kind: String,
    done: usize,
    total: usize,
    bytes: u64,
    total_bytes: u64,
    /// The files are still being compared.
    scanning: bool,
    file: String,
}

static JOB: Mutex<Option<Job>> = Mutex::new(None);
static CANCEL: AtomicBool = AtomicBool::new(false);
/// "ready", "missing", "wrong" and whether a backup waits for the disk.
static SEEN: Mutex<Option<HashMap<String, (&'static str, bool)>>> = Mutex::new(None);

fn job() -> MutexGuard<'static, Option<Job>> {
    JOB.lock().unwrap_or_else(|e| e.into_inner())
}

/// Only one job at a time; freed even if it fails badly.
struct Busy;
impl Busy {
    fn take(plan: &str, kind: &str) -> Result<Busy, String> {
        let mut j = job();
        if j.is_some() {
            return Err("Une sauvegarde ou une restauration est déjà en cours.".into());
        }
        CANCEL.store(false, Ordering::Relaxed);
        *j = Some(Job { plan: plan.into(), kind: kind.into(), done: 0, total: 0, bytes: 0, total_bytes: 0, scanning: true, file: String::new() });
        Ok(Busy)
    }
}
impl Drop for Busy {
    fn drop(&mut self) {
        *job() = None;
        forget_tree();
    }
}

fn step(files: usize, bytes: u64, file: &str) {
    if let Some(j) = &mut *job() {
        j.done += files;
        j.bytes += bytes;
        if !file.is_empty() {
            j.file = file.into();
        }
    }
}

fn set_total(files: usize, bytes: u64) {
    if let Some(j) = &mut *job() {
        (j.total, j.total_bytes, j.scanning) = (files, bytes, false);
    }
}

fn free(p: &Path) -> Option<u64> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        let w: Vec<u16> = p.as_os_str().encode_wide().chain([0]).collect();
        let mut free = 0u64;
        unsafe { windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(windows::core::PCWSTR(w.as_ptr()), Some(&mut free), None, None) }.ok()?;
        Some(free)
    }
    #[cfg(not(windows))]
    {
        let _ = p;
        None
    }
}

fn live_ctx() -> Ctx<'static> {
    Ctx { cancel: &CANCEL, free: &free, step: &step }
}

/// Another copy of the program must not write in the same backup.
fn lock_root(root: &Path) -> Result<File, String> {
    let mut o = fs::OpenOptions::new();
    o.write(true).create(true).truncate(false);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        o.share_mode(0);
    }
    o.open(root.join(META).join("en-cours")).map_err(|e| match e.raw_os_error() {
        Some(32) if cfg!(windows) => "Une autre copie de Toolityy écrit déjà dans cette sauvegarde.".into(),
        _ => format!("Écriture impossible dans la sauvegarde : {}", io_text(&e)),
    })
}

fn safe_name(s: &str) -> String {
    let n: String = s.chars().map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { ' ' } else { c }).take(60).collect();
    n.trim().trim_end_matches('.').to_string()
}

/// First backup: creates our folder, never using one that already exists.
fn create_root(p: &Plan, dest: &Path) -> Result<(PathBuf, String), String> {
    let base = format!("Sauvegarde Toolityy - {}", safe_name(&p.name));
    let name = (1..).map(|n| if n == 1 { base.clone() } else { format!("{base} ({n})") }).find(|n| dest.join(n).symlink_metadata().is_err()).unwrap_or(base);
    let root = dest.join(&name);
    let make = || -> io::Result<()> {
        fs::create_dir_all(root.join(META))?;
        fs::create_dir_all(root.join(CURRENT))?;
        fs::write(root.join("LISEZMOI.txt"), README)?;
        write_small(&root.join(META).join("plan.json"), json!({ "id": p.id, "name": p.name }).to_string().as_bytes())
    };
    make().map_err(|e| format!("Écriture impossible dans la destination : {}", io_text(&e)))?;
    Ok((root, name))
}

fn run_plan(p: &Plan) -> Result<Report, String> {
    check_plan(p)?;
    let root = match place(p) {
        Place::Missing => return Err("Destination introuvable : branchez le disque de sauvegarde ou connectez-vous au réseau.".into()),
        Place::WrongDisk => return Err("Votre sauvegarde n’est pas sur ce disque.".into()),
        Place::Ready(dest) if p.folder.is_none() => {
            let (root, name) = create_root(p, &dest)?;
            update_plan(&p.id, |x| x.folder = Some(name));
            root
        }
        Place::Ready(root) => root,
    };
    let _lock = lock_root(&root)?;
    Ok(backup(&p.sources, &root, p.keep, Local::now(), &live_ctx(), &set_total))
}

fn size_text(n: u64) -> String {
    let (mut v, mut u) = (n as f64, 0);
    while v >= 1024.0 && u < 4 {
        v /= 1024.0;
        u += 1;
    }
    format!("{} {}", if u == 0 { format!("{v:.0}") } else { format!("{v:.1}").replace('.', ",") }, ["o", "Ko", "Mo", "Go", "To"][u])
}

fn record(id: &str, started: i64, r: Result<Report, String>) {
    update_plan(id, |p| {
        let l = &mut p.last;
        match r {
            Ok(r) => {
                let mut m = match &r.stop {
                    None if r.copied + r.removed == 0 => "Rien n’a changé depuis la dernière fois.".to_string(),
                    None => format!("{} fichier(s) copié(s), {}{}.", r.copied, size_text(r.bytes), if r.removed > 0 { format!(", {} fichier(s) supprimé(s) de vos dossiers rangé(s) dans « {OLD} »", r.removed) } else { String::new() }),
                    Some(Stop::Cancelled) => "Sauvegarde annulée : ce qui était déjà copié est gardé.".into(),
                    Some(Stop::Full) => "Disque de sauvegarde plein : arrêt sans rien effacer des sauvegardes précédentes. Libérez de la place ou gardez moins de dates.".into(),
                    Some(Stop::Gone) => "Le disque de sauvegarde a été débranché : la copie reprendra quand il reviendra.".into(),
                    Some(Stop::Other(e)) => e.clone(),
                };
                if r.issue_count > 0 {
                    m += &format!(" {} élément(s) non copié(s).", r.issue_count);
                }
                if r.links > 0 {
                    m += &format!(" {} lien(s) ignoré(s).", r.links);
                }
                l.retry_at = if matches!(r.stop, None | Some(Stop::Cancelled)) { 0 } else { now_ms() + HOUR };
                if l.retry_at == 0 {
                    l.run = started;
                }
                if r.stop.is_none() && r.issue_count == 0 {
                    l.success = now_ms();
                }
                (l.message, l.issues, l.issue_count) = (m, r.issues, r.issue_count);
            }
            Err(e) => (l.message, l.issues, l.issue_count, l.retry_at) = (e, Vec::new(), 0, now_ms() + HOUR),
        }
    });
}

fn start_backup(p: Plan) -> Result<(), String> {
    let busy = Busy::take(&p.id, "backup")?;
    std::thread::spawn(move || {
        let _busy = busy;
        let started = now_ms();
        let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| run_plan(&p))).unwrap_or_else(|_| Err("Erreur inattendue pendant la sauvegarde.".into()));
        record(&p.id, started, r);
    });
    Ok(())
}

fn tick(plugged: &mut HashMap<String, bool>) {
    let plans = { let _g = config_lock(); load_plans() };
    let mut seen = HashMap::new();
    for p in &plans {
        let state = match place(p) {
            Place::Ready(_) => "ready",
            Place::Missing => "missing",
            Place::WrongDisk => "wrong",
        };
        let ready = state == "ready";
        let before = plugged.insert(p.id.clone(), ready).unwrap_or(false);
        let mut due = is_due(p, Local::now(), ready && !before);
        // A disk that comes back ends the wait after a disconnection.
        if ready && !before && p.enabled && p.last.retry_at > 0 {
            due = true;
        }
        seen.insert(p.id.clone(), (state, due && !ready));
        if due && ready && start_backup(p.clone()).is_err() && p.freq == "plug" {
            // Busy with another one: this plug-in must not be forgotten.
            plugged.insert(p.id.clone(), false);
        }
    }
    *SEEN.lock().unwrap_or_else(|e| e.into_inner()) = Some(seen);
}

/// Watches the clock and the disks for as long as the program runs.
pub fn start() {
    std::thread::spawn(|| {
        let mut plugged = HashMap::new();
        std::thread::sleep(Duration::from_secs(20));
        loop {
            let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| tick(&mut plugged)));
            std::thread::sleep(Duration::from_secs(15));
        }
    });
}

/// At least one automatic backup is switched on: the program is useful without its window.
#[allow(dead_code)]
pub fn has_active_plan() -> bool {
    let _g = config_lock();
    load_plans().iter().any(|p| p.enabled)
}

// ------------------------------------------------------------------- commands

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

fn find(id: &str) -> Result<Plan, String> {
    let _g = config_lock();
    load_plans().into_iter().find(|p| p.id == id).ok_or_else(|| "Cette sauvegarde n’existe plus.".into())
}

#[derive(Serialize)]
pub struct State {
    plans: Vec<serde_json::Value>,
    job: Option<Job>,
}

#[tauri::command]
pub async fn backup_state() -> Result<State, String> {
    blocking(|| {
        let plans = { let _g = config_lock(); load_plans() };
        let seen = SEEN.lock().unwrap_or_else(|e| e.into_inner()).clone().unwrap_or_default();
        let plans = plans
            .iter()
            .map(|p| {
                let mut v = serde_json::to_value(p).map_err(|e| e.to_string())?;
                let (place, waiting) = seen.get(&p.id).copied().unwrap_or(("unknown", false));
                v["place"] = json!(place);
                v["waiting"] = json!(waiting);
                Ok(v)
            })
            .collect::<Result<_, String>>()?;
        Ok(State { plans, job: job().clone() })
    })
    .await
}

/// Adds or changes a backup. What was already saved is never touched.
#[tauri::command]
pub async fn backup_save_plan(plan: Plan) -> Result<String, String> {
    blocking(move || {
        let mut p = plan;
        p.name = p.name.trim().to_string();
        p.keep = p.keep.clamp(2, 365);
        check_plan(&p)?;
        if let Some(s) = p.sources.iter().find(|s| !Path::new(s).is_dir()) {
            return Err(format!("Dossier introuvable : {s}"));
        }
        update_plans(|l| {
            match l.iter_mut().find(|x| x.id == p.id && !p.id.is_empty()) {
                Some(x) => {
                    // These belong to the engine, not to the form.
                    let moved = key(&x.dest) != key(&p.dest);
                    (p.folder, p.last) = if moved { (None, Last::default()) } else { (x.folder.clone(), x.last.clone()) };
                    *x = p.clone();
                }
                None => {
                    p.id = format!("bk_{:016x}", rand::random::<u64>());
                    (p.folder, p.last) = (None, Last::default());
                    l.push(p.clone());
                }
            }
            Ok(p.id.clone())
        })
    })
    .await
}

/// Forgets the settings only: the copies stay on the disk.
#[tauri::command]
pub async fn backup_delete_plan(id: String) -> Result<(), String> {
    blocking(move || {
        if job().as_ref().is_some_and(|j| j.plan == id) {
            return Err("Arrêtez d’abord la sauvegarde en cours.".into());
        }
        update_plans(|l| {
            l.retain(|p| p.id != id);
            Ok(())
        })
    })
    .await
}

/// `fresh`: starts again from nothing on the disk now in place.
#[tauri::command]
pub async fn backup_run(id: String, fresh: bool) -> Result<(), String> {
    blocking(move || {
        if fresh {
            update_plan(&id, |p| p.folder = None);
        }
        start_backup(find(&id)?)
    })
    .await
}

#[tauri::command]
pub fn backup_cancel() {
    CANCEL.store(true, Ordering::Relaxed);
}

#[derive(Serialize)]
pub struct Point {
    seq: u64,
    at: i64,
    /// False when the backup was cut before its end.
    done: bool,
    added: usize,
}

#[derive(Serialize)]
pub struct Points {
    root: String,
    points: Vec<Point>,
}

/// Dates of a backup, from its settings or from a folder chosen on the disk.
#[tauri::command]
pub async fn backup_points(id: Option<String>, folder: Option<String>) -> Result<Points, String> {
    blocking(move || {
        let root = match (id, folder) {
            (Some(id), _) => match find(&id)? {
                p if p.folder.is_none() => return Ok(Points { root: String::new(), points: Vec::new() }),
                p => match place(&p) {
                    Place::Ready(r) => r,
                    _ => return Err("Disque de sauvegarde introuvable : branchez-le puis recommencez.".into()),
                },
            },
            (None, Some(f)) => {
                let f = long(Path::new(&f));
                let is_ours = |p: &Path| p.join(META).join("plan.json").is_file();
                if is_ours(&f) {
                    f
                } else {
                    let mut inside: Vec<PathBuf> = fs::read_dir(&f).map_err(|e| io_text(&e))?.flatten().map(|e| e.path()).filter(|p| is_ours(p)).collect();
                    match inside.len() {
                        1 => inside.remove(0),
                        0 => return Err("Ce dossier n’est pas une sauvegarde Toolityy.".into()),
                        _ => return Err("Il y a plusieurs sauvegardes ici : choisissez l’un des dossiers « Sauvegarde Toolityy ».".into()),
                    }
                }
            }
            _ => return Err("Choisissez une sauvegarde.".into()),
        };
        let points = read_runs(&root).iter().rev().map(|r| Point { seq: r.seq, at: r.at, done: r.done, added: r.added.len() }).collect();
        Ok(Points { root: root.to_string_lossy().to_string(), points })
    })
    .await
}

#[tauri::command]
pub async fn backup_browse(root: String, seq: u64, dir: String, query: String) -> Result<Listing, String> {
    blocking(move || {
        if job().as_ref().is_some_and(|j| j.kind == "backup") {
            return Err("Une sauvegarde est en cours : attendez sa fin pour parcourir les dates.".into());
        }
        Ok(browse(&*cached_tree(Path::new(&root), seq)?, &dir, &query))
    })
    .await
}

#[tauri::command]
pub async fn backup_restore(root: String, seq: u64, items: Vec<String>, dest: String, mode: String) -> Result<Restored, String> {
    blocking(move || {
        let _busy = Busy::take("", "restore")?;
        let root = Path::new(&root);
        let tree = cached_tree(root, seq)?;
        restore(root, &tree, &items, Path::new(&dest), &mode, &live_ctx(), &set_total)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    static NEVER: AtomicBool = AtomicBool::new(false);
    const NO_STEP: &dyn Fn(usize, u64, &str) = &|_, _, _| {};
    const NO_TOTAL: &dyn Fn(usize, u64) = &|_, _| {};

    struct Place3 {
        dir: PathBuf,
        src: PathBuf,
        root: PathBuf,
    }
    impl Place3 {
        fn new(name: &str) -> Place3 {
            let dir = std::env::temp_dir().join(format!("toolityy_backup_{name}_{}", std::process::id()));
            let _ = fs::remove_dir_all(long(&dir));
            let (src, root) = (dir.join("Mes Documents"), long(&dir.join("disque").join("S")));
            fs::create_dir_all(&src).unwrap();
            fs::create_dir_all(root.join(META)).unwrap();
            Place3 { dir, src, root }
        }
        fn put(&self, rel: &str, text: &str) {
            let p = at(&long(&self.src), rel);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, text).unwrap();
        }
        fn run(&self, keep: usize) -> Report {
            self.run_with(keep, &Ctx { cancel: &NEVER, free: &|_| None, step: NO_STEP })
        }
        fn run_with(&self, keep: usize, ctx: &Ctx) -> Report {
            backup(&[self.src.to_string_lossy().to_string()], &self.root, keep, Local::now(), ctx, NO_TOTAL)
        }
        fn mirror(&self, rel: &str) -> Option<String> {
            fs::read_to_string(at(&self.root.join(CURRENT).join("Mes Documents"), rel)).ok()
        }
        fn state(&self, seq: u64) -> Vec<(String, String)> {
            tree_at(&self.root, seq).unwrap().values().map(|k| (k.rel.trim_start_matches("Mes Documents/").to_string(), fs::read_to_string(at(&k.base, &k.rel)).unwrap())).collect()
        }
    }
    impl Drop for Place3 {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(long(&self.dir));
        }
    }
    fn pairs(l: &[(&str, &str)]) -> Vec<(String, String)> {
        l.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect()
    }

    #[test]
    fn copies_what_changed_and_finds_every_date_again() {
        let t = Place3::new("dates");
        t.put("a.txt", "un");
        t.put("sous/b.txt", "bé");
        t.put("sous/x", "fichier");
        let deep = format!("{}/fin.txt", vec!["un-dossier-au-nom-assez-long"; 12].join("/"));
        t.put(&deep, "loin");
        let r = t.run(10);
        assert_eq!((r.copied, r.issue_count, &r.stop), (4, 0, &None));
        assert_eq!((t.run(10).copied, read_runs(&t.root).len()), (0, 1), "nothing changed: no new date");

        t.put("a.txt", "deux!");
        t.put("neuf.txt", "neuf");
        fs::remove_file(t.src.join("sous").join("x")).unwrap();
        t.put("sous/x/y.txt", "un dossier a pris ce nom");
        let r = t.run(10);
        assert_eq!((r.copied, r.removed, r.issue_count), (3, 1, 0), "{:?}", r.issues);
        fs::remove_file(t.src.join("neuf.txt")).unwrap();
        fs::remove_dir_all(t.src.join("sous").join("x")).unwrap();
        t.put("sous/x", "fichier 3");
        assert_eq!(t.run(10).issue_count, 0);

        let d = deep.as_str();
        assert_eq!(t.state(1), pairs(&[("a.txt", "un"), ("sous/b.txt", "bé"), ("sous/x", "fichier"), (d, "loin")]));
        assert_eq!(t.state(2), pairs(&[("a.txt", "deux!"), ("neuf.txt", "neuf"), ("sous/b.txt", "bé"), ("sous/x/y.txt", "un dossier a pris ce nom"), (d, "loin")]));
        assert_eq!(t.state(3), pairs(&[("a.txt", "deux!"), ("sous/b.txt", "bé"), ("sous/x", "fichier 3"), (d, "loin")]));
        // The sources were only read.
        assert_eq!(fs::read_to_string(t.src.join("a.txt")).unwrap(), "deux!");

        // Only the date of the file changed: no copy, no new version.
        File::options().write(true).open(t.src.join("a.txt")).unwrap().set_modified(UNIX_EPOCH + Duration::from_secs(1_000_001)).unwrap();
        assert_eq!((t.run(10).copied, read_runs(&t.root).len()), (0, 3));

        // Old dates go after a complete backup, the others stay exact.
        t.put("a.txt", "quatre");
        t.run(2);
        assert_eq!(read_runs(&t.root).iter().map(|r| r.seq).collect::<Vec<_>>(), [3, 4]);
        assert_eq!(t.state(3)[0].1, "deux!");
        assert_eq!(fs::read_dir(t.root.join(OLD)).unwrap().count(), 1);
        assert!(tree_at(&t.root, 1).is_err());
    }

    #[test]
    fn a_full_disk_a_cancel_or_a_cut_never_lose_the_last_copy() {
        let t = Place3::new("full");
        t.put("a.txt", "bon");
        t.run(2);
        for i in 2..4 {
            t.put("a.txt", &format!("bon {i}"));
            t.run(2);
        }
        let before = fs::read_dir(t.root.join(OLD)).unwrap().count();
        t.put("a.txt", "nouveau texte");
        let r = t.run_with(2, &Ctx { cancel: &NEVER, free: &|_| Some(10), step: NO_STEP });
        assert_eq!((r.stop, r.copied), (Some(Stop::Full), 0));
        assert_eq!(t.mirror("a.txt").unwrap(), "bon 3");
        assert_eq!(fs::read_dir(t.root.join(OLD)).unwrap().count(), before);

        let cancel = AtomicBool::new(false);
        let stop = |n: usize, _: u64, _: &str| if n > 0 { cancel.store(true, Ordering::Relaxed) };
        let r = t.run_with(2, &Ctx { cancel: &cancel, free: &|_| None, step: &stop });
        assert_eq!(r.stop, Some(Stop::Cancelled));
        assert_eq!(t.mirror("a.txt").unwrap(), "bon 3");

        // Power cut: a temporary file, a cut line, a file set aside but not replaced.
        let cur = t.root.join(CURRENT).join("Mes Documents");
        fs::write(cur.join(format!("{TMP}1-1.tmp")), "moitié").unwrap();
        let cut = t.root.join(OLD).join("2020-01-01 00h00").join("Mes Documents");
        fs::create_dir_all(&cut).unwrap();
        fs::rename(cur.join("a.txt"), cut.join("a.txt")).unwrap();
        fs::write(runs_dir(&t.root).join("2020-01-01 00h00.jsonl"), "{\"seq\":4,\"at\":1}\n{\"+\":\"Mes Documents/a.txt\"}\n{\"+\":\"Mes").unwrap();
        assert_eq!(t.state(3), pairs(&[("a.txt", "bon 3")]));
        let r = t.run(10);
        assert_eq!((r.stop, t.mirror("a.txt").unwrap().as_str()), (None, "nouveau texte"));
        assert_eq!(t.state(3), pairs(&[("a.txt", "bon 3")]));
        assert_eq!(fs::read_dir(&cur).unwrap().count(), 1, "temporary file removed");

        // A disk pulled out during the copy.
        t.put("b.txt", "bé");
        let pull = |n: usize, _: u64, _: &str| if n > 0 { fs::rename(&t.root, t.dir.join("parti")).unwrap() };
        let r = t.run_with(10, &Ctx { cancel: &NEVER, free: &|p| p.is_dir().then_some(u64::MAX / 2), step: &pull });
        assert_eq!(r.stop, Some(Stop::Gone));
    }

    #[test]
    fn missing_empty_or_unreadable_sources_keep_their_copy() {
        let t = Place3::new("sources");
        t.put("a.txt", "un");
        t.run(5);
        fs::remove_file(t.src.join("a.txt")).unwrap();
        assert_eq!((t.run(5).issue_count, t.mirror("a.txt").as_deref()), (1, Some("un")));
        fs::remove_dir(&t.src).unwrap();
        assert_eq!((t.run(5).issue_count, t.mirror("a.txt").as_deref()), (1, Some("un")));
        let w = Walk { kept: vec!["sous".into()], ..Default::default() };
        assert!(w.is_kept("sous/a") && w.is_kept("sous") && !w.is_kept("sousmarin"));
    }

    #[cfg(windows)]
    #[test]
    fn locked_files_are_reported_and_junctions_not_followed() {
        use std::os::windows::fs::OpenOptionsExt;
        let t = Place3::new("lock");
        t.put("ouvert.txt", "v1");
        t.put("autre.txt", "ok");
        t.run(5);
        let elsewhere = t.dir.join("ailleurs");
        fs::create_dir_all(&elsewhere).unwrap();
        fs::write(elsewhere.join("secret.txt"), "x").unwrap();
        let ok = std::process::Command::new("cmd").arg("/c").arg("mklink").arg("/J").arg(t.src.join("lien")).arg(&elsewhere).output().unwrap().status.success();
        assert!(ok);
        t.put("ouvert.txt", "version 2");
        let held = fs::OpenOptions::new().read(true).share_mode(0).open(t.src.join("ouvert.txt")).unwrap();
        t.put("autre.txt", "changé");
        let r = t.run(5);
        assert_eq!((r.copied, r.issue_count, r.links), (1, 1, 1));
        assert_eq!(r.issues[0].error, "ouvert dans un autre programme");
        assert_eq!((t.mirror("ouvert.txt").as_deref(), t.mirror("lien/secret.txt")), (Some("v1"), None));
        drop(held);
        assert_eq!(t.run(5).copied, 1);
        // Reached through the junction, the destination is still inside the source.
        let p = Plan { name: "n".into(), sources: vec![elsewhere.to_string_lossy().into()], dest: t.src.join("lien").join("neuf").to_string_lossy().into(), freq: "daily".into(), time: "12:00".into(), ..Default::default() };
        assert!(check_plan(&p).is_err());
        fs::remove_dir(t.src.join("lien")).unwrap();
    }

    #[test]
    fn destination_and_sources_must_be_apart() {
        let t = Place3::new("nested");
        let s = |p: &Path| p.to_string_lossy().to_string();
        let plan = |sources: Vec<String>, dest: String| Plan { name: "n".into(), sources, dest, freq: "daily".into(), time: "12:00".into(), ..Default::default() };
        assert!(check_plan(&plan(vec![s(&t.src)], s(&t.src.join("sauvegarde")))).is_err());
        assert!(check_plan(&plan(vec![s(&t.src)], s(&t.src))).is_err());
        assert!(check_plan(&plan(vec![s(&t.src)], s(&t.dir))).is_err());
        assert!(check_plan(&plan(vec![s(&t.src), s(&t.src.join("sous"))], s(&t.dir.join("d")))).is_err());
        assert!(check_plan(&plan(vec![s(&t.src)], s(&t.dir.join("Mes Documents 2")))).is_ok());
    }

    #[test]
    fn restores_a_choice_and_asks_before_replacing() {
        let t = Place3::new("restore");
        t.put("a.txt", "un");
        t.put("sous/b.txt", "bé");
        t.run(5);
        t.put("sous/b.txt", "changé");
        t.run(5);
        let tree = tree_at(&t.root, 1).unwrap();
        let l = browse(&tree, "Mes Documents", "");
        assert_eq!(l.entries.iter().map(|e| (e.name.as_str(), e.dir)).collect::<Vec<_>>(), [("sous", true), ("a.txt", false)]);
        assert_eq!(browse(&tree, "", "B.T").entries[0].rel, "Mes Documents/sous/b.txt");
        let out = t.dir.join("retour");
        fs::create_dir_all(&out).unwrap();
        let ctx = Ctx { cancel: &NEVER, free: &|_| None, step: NO_STEP };
        let go = |mode: &str| restore(&t.root, &tree, &["Mes Documents/sous".into()], &out, mode, &ctx, NO_TOTAL).unwrap();
        assert_eq!(go("ask").restored, 1);
        let file = out.join("sous").join("b.txt");
        assert_eq!(fs::read_to_string(&file).unwrap(), "bé");
        fs::write(&file, "à moi").unwrap();
        let r = go("ask");
        assert_eq!((r.conflicts, r.restored, fs::read_to_string(&file).unwrap().as_str()), (1, 0, "à moi"));
        assert_eq!(go("skip").skipped, 1);
        go("both");
        assert_eq!((fs::read_to_string(&file).unwrap().as_str(), fs::read_to_string(out.join("sous").join("b (sauvegarde).txt")).unwrap().as_str()), ("à moi", "bé"));
        go("replace");
        assert_eq!(fs::read_to_string(&file).unwrap(), "bé");
        assert!(restore(&t.root, &tree, &[], &t.root, "ask", &ctx, NO_TOTAL).is_err());
    }

    #[test]
    fn schedule_catches_up_and_waits_after_a_failure() {
        let at = |d: u32, h: u32| Local.with_ymd_and_hms(2026, 6, d, h, 0, 0).unwrap();
        let mut p = Plan { enabled: true, freq: "daily".into(), time: "20:00".into(), ..Default::default() };
        p.last.run = at(10, 21).timestamp_millis();
        assert!(!is_due(&p, at(11, 19), false) && is_due(&p, at(11, 20), false) && is_due(&p, at(13, 8), false));
        p.last.retry_at = at(11, 21).timestamp_millis();
        assert!(!is_due(&p, at(11, 20), false) && is_due(&p, at(11, 21), false));
        p.last.retry_at = 0;
        // 8 June 2026 is a Monday.
        (p.freq, p.weekday) = ("weekly".into(), 0);
        assert!(!is_due(&p, at(14, 23), false) && is_due(&p, at(15, 20), false));
        p.freq = "plug".into();
        assert!(!is_due(&p, at(11, 20), false) && is_due(&p, at(11, 20), true));
        p.freq = "hourly".into();
        assert!(is_due(&p, at(10, 22), false) && !is_due(&p, at(10, 21), false));
        p.enabled = false;
        assert!(!is_due(&p, at(12, 22), true));
    }

    #[test]
    fn rounded_dates_are_the_same_date() {
        let t = |ms: u64| UNIX_EPOCH + Duration::from_millis(ms);
        assert!(same_time(t(5_123), t(6_000)) && same_time(t(5_123), t(5_123)) && same_time(t(5_128), t(5_130)));
        assert!(!same_time(t(5_123), t(8_000)) && !same_time(t(5_123), t(5_623 + 1)));
    }
}
