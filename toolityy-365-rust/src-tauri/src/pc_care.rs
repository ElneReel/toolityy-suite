//! PC cleaning: junk files, start-up programs, uninstallers, registry leftovers
//! and free-space wiping.
//!
//! Rules for everything that deletes: links and junctions are never followed,
//! only the folders listed in `categories` are touched, and a file in use is
//! skipped rather than forced.

use crate::elevated::Reporter;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

#[cfg(target_os = "windows")]
pub fn is_reparse(m: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    m.file_attributes() & 0x400 != 0
}

#[cfg(not(target_os = "windows"))]
pub fn is_reparse(m: &fs::Metadata) -> bool {
    m.file_type().is_symlink()
}

#[derive(Clone)]
enum What {
    /// Everything below the folder; the folder itself stays.
    Tree,
    /// Files directly in the folder whose lower-case name passes the test.
    Files(fn(&str) -> bool),
    /// This single file.
    File,
}

#[derive(Clone)]
struct Target {
    path: PathBuf,
    what: What,
}

#[derive(Clone)]
struct Category {
    id: String,
    group: &'static str,
    label: String,
    hint: &'static str,
    admin: bool,
    selected: bool,
    min_age: Duration,
    /// Program that must be closed first, as (name, process).
    closed: Option<(&'static str, &'static str)>,
    targets: Vec<Target>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryDto {
    id: String,
    group: String,
    label: String,
    hint: String,
    admin: bool,
    selected: bool,
    blocked_by: Option<String>,
    bytes: u64,
    files: u64,
    /// False when the folder can only be read by an administrator.
    known: bool,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanReport {
    pub bytes: u64,
    pub files: u64,
    pub skipped: u64,
    #[serde(default)]
    pub notes: Vec<String>,
}

const DAY: Duration = Duration::from_secs(24 * 3600);

fn tree(path: PathBuf) -> Target {
    Target { path, what: What::Tree }
}

fn subdirs(dir: &Path) -> Vec<PathBuf> {
    fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| fs::symlink_metadata(p).map(|m| m.is_dir() && !is_reparse(&m)).unwrap_or(false))
        .collect()
}

struct Browser {
    id: &'static str,
    name: &'static str,
    process: &'static str,
    /// Holds the profiles (settings, cookies, history).
    data: PathBuf,
    /// Holds the caches; differs from `data` for Opera only.
    cache: PathBuf,
}

fn chromium_browsers(local: &Path, roaming: &Path) -> Vec<Browser> {
    let same = |id, name, process, rel: &str| Browser { id, name, process, data: local.join(rel), cache: local.join(rel) };
    vec![
        same("chrome", "Google Chrome", "chrome.exe", "Google\\Chrome\\User Data"),
        same("edge", "Microsoft Edge", "msedge.exe", "Microsoft\\Edge\\User Data"),
        same("brave", "Brave", "brave.exe", "BraveSoftware\\Brave-Browser\\User Data"),
        same("vivaldi", "Vivaldi", "vivaldi.exe", "Vivaldi\\User Data"),
        Browser {
            id: "opera",
            name: "Opera",
            process: "opera.exe",
            data: roaming.join("Opera Software\\Opera Stable"),
            cache: local.join("Opera Software\\Opera Stable"),
        },
    ]
}

/// Profile folders: "Default", "Profile 1"… or the folder itself (Opera).
fn profiles(root: &Path) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = subdirs(root)
        .into_iter()
        .filter(|p| {
            let n = p.file_name().and_then(|s| s.to_str()).unwrap_or("");
            n == "Default" || n == "Guest Profile" || n.starts_with("Profile ")
        })
        .collect();
    v.push(root.to_path_buf());
    v
}

fn browser_categories(local: &Path, roaming: &Path) -> Vec<Category> {
    let mut out = Vec::new();
    let mut add = |b: (&'static str, &'static str, &'static str), kind: &str, label: String, hint, selected, targets| {
        out.push(Category {
            id: format!("{}:{}", kind, b.0),
            group: "Navigateurs",
            label,
            hint,
            admin: false,
            selected,
            min_age: Duration::ZERO,
            closed: Some((b.1, b.2)),
            targets,
        })
    };
    const H_CACHE: &str = "Copies de pages web. Recréées automatiquement.";
    const H_COOKIES: &str = "Vous serez déconnecté de tous les sites.";
    const H_HISTORY: &str = "Efface la liste des pages visitées. Favoris et mots de passe conservés.";

    for b in chromium_browsers(local, roaming) {
        if !b.data.is_dir() && !b.cache.is_dir() {
            continue;
        }
        let who = (b.id, b.name, b.process);
        let mut cache = Vec::new();
        for p in profiles(&b.cache) {
            for d in ["Cache", "Code Cache", "GPUCache", "DawnCache", "DawnGraphiteCache", "DawnWebGPUCache", "ShaderCache", "GrShaderCache", "GraphiteDawnCache"] {
                cache.push(tree(p.join(d)));
            }
        }
        add(who, "cache", format!("{} : cache", b.name), H_CACHE, true, cache);
        let files = |names: &[&str]| -> Vec<Target> {
            profiles(&b.data)
                .iter()
                .flat_map(|p| names.iter().map(|n| Target { path: p.join(n), what: What::File }).collect::<Vec<_>>())
                .collect()
        };
        add(
            who,
            "cookies",
            format!("{} : cookies", b.name),
            H_COOKIES,
            false,
            files(&["Network\\Cookies", "Network\\Cookies-journal", "Cookies", "Cookies-journal"]),
        );
        add(who, "history", format!("{} : historique", b.name), H_HISTORY, false, files(&["History", "History-journal", "Visited Links"]));
    }

    // Firefox keeps bookmarks and history in the same file: history is left alone.
    let ff = "Mozilla\\Firefox\\Profiles";
    let who = ("firefox", "Firefox", "firefox.exe");
    if local.join(ff).is_dir() {
        let t = subdirs(&local.join(ff)).iter().flat_map(|p| ["cache2", "startupCache", "thumbnails"].map(|d| tree(p.join(d)))).collect();
        add(who, "cache", "Firefox : cache".into(), H_CACHE, true, t);
    }
    if roaming.join(ff).is_dir() {
        let t = subdirs(&roaming.join(ff))
            .iter()
            .flat_map(|p| ["cookies.sqlite", "cookies.sqlite-wal", "cookies.sqlite-shm"].map(|f| Target { path: p.join(f), what: What::File }))
            .collect();
        add(who, "cookies", "Firefox : cookies".into(), H_COOKIES, false, t);
    }
    out
}

fn categories(local: &Path, roaming: &Path, windows: &Path, program_data: &Path) -> Vec<Category> {
    let cat = |id: &str, group, label: &str, hint, selected, admin, min_age, targets| Category {
        id: id.into(),
        group,
        label: label.into(),
        hint,
        admin,
        selected,
        min_age,
        closed: None,
        targets,
    };
    let explorer = local.join("Microsoft\\Windows\\Explorer");
    let mut v = vec![
        cat("temp", "Windows", "Fichiers temporaires", "Plus vieux que 24 heures.", true, false, DAY, vec![tree(local.join("Temp"))]),
        cat(
            "crash",
            "Windows",
            "Rapports d’erreurs des programmes",
            "Utiles seulement pour diagnostiquer un plantage.",
            true,
            false,
            Duration::ZERO,
            vec![
                tree(local.join("CrashDumps")),
                tree(local.join("Microsoft\\Windows\\WER\\ReportQueue")),
                tree(local.join("Microsoft\\Windows\\WER\\ReportArchive")),
            ],
        ),
        cat(
            "thumbs",
            "Windows",
            "Miniatures de l’Explorateur",
            "Recréées à l’ouverture des dossiers.",
            true,
            false,
            Duration::ZERO,
            vec![Target { path: explorer, what: What::Files(|n| n.starts_with("thumbcache_") && n.ends_with(".db")) }],
        ),
        cat(
            "shaders",
            "Windows",
            "Cache graphique (DirectX, NVIDIA)",
            "Recréé par les jeux ; premier lancement plus lent.",
            false,
            false,
            Duration::ZERO,
            vec![tree(local.join("D3DSCache")), tree(local.join("NVIDIA\\DXCache")), tree(local.join("NVIDIA\\GLCache"))],
        ),
        cat(
            "recent",
            "Vie privée",
            "Liste des fichiers récents",
            "Supprime les raccourcis, pas les fichiers.",
            false,
            false,
            Duration::ZERO,
            vec![Target { path: roaming.join("Microsoft\\Windows\\Recent"), what: What::Files(|n| n.ends_with(".lnk")) }],
        ),
    ];
    v.extend(browser_categories(local, roaming));
    v.push(cat("wintemp", "Système (administrateur)", "Temporaires de Windows", "Plus vieux que 24 heures.", true, true, DAY, vec![tree(windows.join("Temp"))]));
    v.push(cat(
        "updates",
        "Système (administrateur)",
        "Mises à jour déjà téléchargées",
        "Plus vieilles que 10 jours. Windows les retélécharge au besoin.",
        false,
        true,
        DAY * 10,
        vec![tree(windows.join("SoftwareDistribution\\Download"))],
    ));
    v.push(cat(
        "dumps",
        "Système (administrateur)",
        "Rapports de plantage de Windows",
        "Utiles seulement pour diagnostiquer un écran bleu.",
        true,
        true,
        Duration::ZERO,
        vec![
            tree(windows.join("Minidump")),
            tree(program_data.join("Microsoft\\Windows\\WER\\ReportQueue")),
            tree(program_data.join("Microsoft\\Windows\\WER\\ReportArchive")),
            Target { path: windows.join("MEMORY.DMP"), what: What::File },
        ],
    ));
    v
}

fn windows_dir() -> PathBuf {
    crate::elevated::system_dir().parent().map(Path::to_path_buf).unwrap_or_default()
}

fn current_categories() -> Result<Vec<Category>, String> {
    if !cfg!(target_os = "windows") {
        return Err("Le nettoyage est disponible sur Windows uniquement.".into());
    }
    let local = dirs::data_local_dir().ok_or("Profil introuvable")?;
    let roaming = dirs::data_dir().ok_or("Profil introuvable")?;
    let win = windows_dir();
    let pd = win.parent().map(|r| r.join("ProgramData")).unwrap_or_default();
    Ok(categories(&local, &roaming, &win, &pd))
}

/// Both dates count: an unpacked archive keeps the old dates of its files.
fn old_enough(m: &fs::Metadata, min: Duration) -> bool {
    if min.is_zero() {
        return true;
    }
    let age = |t: std::io::Result<SystemTime>| t.ok().and_then(|t| SystemTime::now().duration_since(t).ok()).unwrap_or(Duration::ZERO);
    let modified = age(m.modified());
    modified >= min && m.created().map(|c| age(Ok(c)) >= min).unwrap_or(true)
}

/// Keeps a folder from being swapped for a junction while it is being emptied.
#[cfg(target_os = "windows")]
fn hold_dir(p: &Path) -> Option<fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    // List access; no FILE_SHARE_DELETE; open the link itself, not its target.
    let f = fs::OpenOptions::new().access_mode(0x1).share_mode(0x3).custom_flags(0x0220_0000).open(p).ok()?;
    let m = f.metadata().ok()?;
    (m.is_dir() && !is_reparse(&m)).then_some(f)
}

#[cfg(not(target_os = "windows"))]
fn hold_dir(p: &Path) -> Option<fs::File> {
    let m = fs::symlink_metadata(p).ok()?;
    if m.is_dir() && !is_reparse(&m) {
        fs::File::open(p).ok()
    } else {
        None
    }
}

struct Walk<'a> {
    delete: bool,
    min_age: Duration,
    rep: Option<&'a Reporter>,
    out: CleanReport,
}

impl Walk<'_> {
    fn file(&mut self, p: &Path, m: &fs::Metadata) {
        if is_reparse(m) || !m.is_file() || !old_enough(m, self.min_age) {
            return;
        }
        if self.delete && fs::remove_file(p).is_err() {
            self.out.skipped += 1;
            return;
        }
        self.out.bytes += m.len();
        self.out.files += 1;
    }

    fn dir(&mut self, dir: &Path, depth: usize) -> Result<(), String> {
        if let Some(r) = self.rep {
            r.check()?;
        }
        let Some(_held) = hold_dir(dir) else { return Ok(()) };
        if depth > 64 {
            return Ok(());
        }
        let Ok(rd) = fs::read_dir(dir) else { return Ok(()) };
        for e in rd.flatten() {
            let p = e.path();
            let Ok(m) = fs::symlink_metadata(&p) else { continue };
            if is_reparse(&m) {
                continue;
            }
            if m.is_dir() {
                self.dir(&p, depth + 1)?;
                if self.delete && old_enough(&m, self.min_age) {
                    // Fails on purpose when something is left inside.
                    let _ = fs::remove_dir(&p);
                }
            } else {
                self.file(&p, &m);
            }
        }
        Ok(())
    }

    fn target(&mut self, t: &Target) -> Result<(), String> {
        match &t.what {
            What::Tree => self.dir(&t.path, 0),
            What::File => {
                if let Ok(m) = fs::symlink_metadata(&t.path) {
                    self.file(&t.path, &m);
                }
                Ok(())
            }
            What::Files(accept) => {
                let Some(_held) = hold_dir(&t.path) else { return Ok(()) };
                for e in fs::read_dir(&t.path).into_iter().flatten().flatten() {
                    if accept(&e.file_name().to_string_lossy().to_lowercase()) {
                        if let Ok(m) = fs::symlink_metadata(e.path()) {
                            self.file(&e.path(), &m);
                        }
                    }
                }
                Ok(())
            }
        }
    }
}

fn walk(c: &Category, delete: bool, rep: Option<&Reporter>) -> Result<CleanReport, String> {
    let mut w = Walk { delete, min_age: c.min_age, rep, out: CleanReport::default() };
    for t in &c.targets {
        w.target(t)?;
    }
    Ok(w.out)
}

fn running_processes() -> Vec<String> {
    let mut sys = sysinfo::System::new();
    sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
    sys.processes().values().map(|p| p.name().to_string_lossy().to_lowercase()).collect()
}

fn blocked_by(c: &Category, running: &[String]) -> Option<String> {
    c.closed.filter(|(_, exe)| running.iter().any(|r| r == exe)).map(|(name, _)| name.to_string())
}

pub fn analyze() -> Result<Vec<CategoryDto>, String> {
    use rayon::prelude::*;
    let running = running_processes();
    let mut list: Vec<CategoryDto> = current_categories()?
        .par_iter()
        .map(|c| {
            let r = walk(c, false, None).unwrap_or_default();
            let known = !c.admin || c.targets.iter().all(|t| !t.path.is_dir() || fs::read_dir(&t.path).is_ok());
            CategoryDto {
                id: c.id.clone(),
                group: c.group.into(),
                label: c.label.clone(),
                hint: c.hint.into(),
                admin: c.admin,
                selected: c.selected,
                blocked_by: blocked_by(c, &running),
                bytes: r.bytes,
                files: r.files,
                known,
            }
        })
        .collect();
    let (bytes, files) = recycle_bin_size();
    list.insert(
        0,
        CategoryDto {
            id: "recycle".into(),
            group: "Windows".into(),
            label: "Corbeille".into(),
            hint: "Vide la Corbeille de tous les disques, définitivement.".into(),
            admin: false,
            selected: false,
            blocked_by: None,
            bytes,
            files,
            known: true,
        },
    );
    list.retain(|c| c.files > 0 || !c.known);
    Ok(list)
}

fn clean_ids(ids: &[String], admin: bool, rep: Option<&Reporter>) -> Result<CleanReport, String> {
    let running = running_processes();
    let mut total = CleanReport::default();
    for c in current_categories()?.iter().filter(|c| c.admin == admin && ids.contains(&c.id)) {
        if let Some(b) = blocked_by(c, &running) {
            total.notes.push(format!("{} ignoré : fermez d’abord {}.", c.label, b));
            continue;
        }
        if let Some(r) = rep {
            r.set(-1.0, format!("{}…", c.label));
        }
        let r = walk(c, true, rep)?;
        total.bytes += r.bytes;
        total.files += r.files;
        total.skipped += r.skipped;
    }
    Ok(total)
}

/// Cleans what the current user may delete. Administrator categories go
/// through the "clean" job.
pub fn clean(ids: &[String]) -> Result<CleanReport, String> {
    let mut r = clean_ids(ids, false, None)?;
    if ids.iter().any(|i| i == "recycle") {
        let (bytes, files) = recycle_bin_size();
        if files > 0 {
            match empty_recycle_bin() {
                Ok(()) => {
                    r.bytes += bytes;
                    r.files += files;
                }
                Err(e) => r.notes.push(e),
            }
        }
    }
    Ok(r)
}

pub fn job_clean(payload: serde_json::Value, rep: &Reporter) -> Result<serde_json::Value, String> {
    let ids: Vec<String> = serde_json::from_value(payload["ids"].clone()).map_err(|e| e.to_string())?;
    serde_json::to_value(clean_ids(&ids, true, Some(rep))?).map_err(|e| e.to_string())
}

#[cfg(target_os = "windows")]
#[repr(C)]
struct ShQueryRbInfo {
    size: u32,
    bytes: i64,
    items: i64,
}

#[cfg(target_os = "windows")]
#[link(name = "shell32")]
extern "system" {
    fn SHQueryRecycleBinW(root: *const u16, info: *mut ShQueryRbInfo) -> i32;
    fn SHEmptyRecycleBinW(hwnd: *mut std::ffi::c_void, root: *const u16, flags: u32) -> i32;
}

#[cfg(target_os = "windows")]
fn recycle_bin_size() -> (u64, u64) {
    let mut i = ShQueryRbInfo { size: std::mem::size_of::<ShQueryRbInfo>() as u32, bytes: 0, items: 0 };
    if unsafe { SHQueryRecycleBinW(std::ptr::null(), &mut i) } != 0 {
        return (0, 0);
    }
    (i.bytes.max(0) as u64, i.items.max(0) as u64)
}

#[cfg(target_os = "windows")]
fn empty_recycle_bin() -> Result<(), String> {
    // No confirmation, progress or sound: the interface already asked.
    match unsafe { SHEmptyRecycleBinW(std::ptr::null_mut(), std::ptr::null(), 7) } {
        0 => Ok(()),
        e => Err(format!("La Corbeille n’a pas pu être vidée (code {:#x}).", e)),
    }
}

#[cfg(not(target_os = "windows"))]
fn recycle_bin_size() -> (u64, u64) {
    (0, 0)
}

#[cfg(not(target_os = "windows"))]
fn empty_recycle_bin() -> Result<(), String> {
    Err("Disponible sur Windows uniquement.".into())
}

// ------------------------------------------------------- free-space wiping

#[derive(Deserialize)]
struct WipePayload {
    volume: String,
}

pub fn job_wipe(payload: serde_json::Value, rep: &Reporter) -> Result<serde_json::Value, String> {
    let p: WipePayload = serde_json::from_value(payload).map_err(|e| e.to_string())?;
    let letter = crate::file_recovery::drive_letter(&p.volume)?;
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let mut child = std::process::Command::new(crate::elevated::system_tool("cipher.exe"))
            .arg(format!("/w:{}:\\", letter))
            .creation_flags(0x0800_0000)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        rep.set(-1.0, format!("Effacement de l’espace libre de {}: (3 passages, plusieurs heures possibles)…", letter));
        let status = loop {
            if let Some(s) = child.try_wait().map_err(|e| e.to_string())? {
                break s;
            }
            if rep.cancelled() {
                let _ = child.kill();
                let _ = child.wait();
                // Folder where cipher writes its filler; without this the disk stays full.
                let filler = PathBuf::from(format!("{}:\\EFSTMPWP", letter));
                let _ = Walk { delete: true, min_age: Duration::ZERO, rep: None, out: CleanReport::default() }.dir(&filler, 0);
                let _ = fs::remove_dir(&filler);
                return Err(crate::elevated::CANCELLED.into());
            }
            std::thread::sleep(Duration::from_millis(700));
        };
        if !status.success() {
            return Err("Windows n’a pas pu effacer l’espace libre.".into());
        }
        Ok(serde_json::json!({ "ok": true }))
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (letter, rep);
        Err("Disponible sur Windows uniquement.".into())
    }
}

// ------------------------------------------- start-up, programs, registry

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupItem {
    /// "user-run" | "machine-run" | "machine-run32" | "user-folder" | "machine-folder"
    pub source: String,
    pub name: String,
    pub command: String,
    pub enabled: bool,
    pub admin: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledProgram {
    /// "<hive>|<registry key name>"
    id: String,
    name: String,
    version: String,
    publisher: String,
    size: u64,
    install_date: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RegistryIssue {
    /// "run" | "apppath" | "uninstall" | "muicache"
    pub kind: String,
    pub key: String,
    /// Empty when the whole key is concerned.
    pub value: String,
    pub missing: String,
}

/// Program part of a command line, and its arguments.
fn split_command(cmd: &str, exists: &dyn Fn(&str) -> bool) -> (String, String) {
    let cmd = cmd.trim();
    if let Some(rest) = cmd.strip_prefix('"') {
        if let Some((exe, args)) = rest.split_once('"') {
            return (exe.into(), args.trim().into());
        }
    }
    // Unquoted paths may contain spaces: take the shortest one that exists.
    let low = cmd.to_ascii_lowercase();
    let mut first = None;
    for (i, _) in low.match_indices(".exe") {
        let end = i + 4;
        if !matches!(cmd.as_bytes().get(end), None | Some(b' ') | Some(b',')) {
            continue;
        }
        let part = (cmd[..end].to_string(), cmd[end..].trim().to_string());
        if exists(&part.0) {
            return part;
        }
        first.get_or_insert(part);
    }
    first.unwrap_or_else(|| match cmd.split_once(' ') {
        Some((a, b)) => (a.into(), b.trim().into()),
        None => (cmd.into(), String::new()),
    })
}

/// True only when the program is certainly gone: a full path, on a fixed disk
/// that is present. An unplugged drive or a network path proves nothing.
fn surely_missing(path: &str, fixed_drives: &[char]) -> bool {
    let p = path.trim();
    let b = p.as_bytes();
    if b.len() < 4 || !b[0].is_ascii_alphabetic() || &b[1..3] != b":\\" || p.contains('%') {
        return false;
    }
    fixed_drives.contains(&(b[0].to_ascii_uppercase() as char))
        && matches!(fs::symlink_metadata(p), Err(e) if e.kind() == std::io::ErrorKind::NotFound)
}

/// StartupApproved data: an odd first byte means disabled.
fn approved_bytes(enabled: bool, filetime: u64) -> Vec<u8> {
    let mut v = vec![if enabled { 2 } else { 3 }, 0, 0, 0];
    v.extend(if enabled { 0u64 } else { filetime }.to_le_bytes());
    v
}

#[cfg(target_os = "windows")]
mod reg {
    use super::*;
    use winreg::enums::*;
    use winreg::{RegKey, RegValue};

    const RUN: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
    const RUN32: &str = "Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run";
    const APPROVED: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved";
    const UNINSTALL: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall";
    const UNINSTALL32: &str = "Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall";
    const APP_PATHS: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\App Paths";
    const MUICACHE: &str = "Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\Shell\\MuiCache";

    fn hkcu() -> RegKey {
        RegKey::predef(HKEY_CURRENT_USER)
    }
    fn hklm() -> RegKey {
        RegKey::predef(HKEY_LOCAL_MACHINE)
    }

    /// (hive, StartupApproved sub-key, needs administrator)
    fn approved_place(source: &str) -> Option<(RegKey, &'static str, bool)> {
        Some(match source {
            "user-run" => (hkcu(), "Run", false),
            "user-folder" => (hkcu(), "StartupFolder", false),
            "machine-run" => (hklm(), "Run", true),
            "machine-run32" => (hklm(), "Run32", true),
            "machine-folder" => (hklm(), "StartupFolder", true),
            _ => return None,
        })
    }

    fn is_enabled(source: &str, name: &str) -> bool {
        let Some((hive, sub, _)) = approved_place(source) else { return true };
        hive.open_subkey(format!("{}\\{}", APPROVED, sub))
            .and_then(|k| k.get_raw_value(name))
            .map(|v| v.bytes.first().map(|b| b & 1 == 0).unwrap_or(true))
            .unwrap_or(true)
    }

    fn folder(source: &str) -> Option<PathBuf> {
        let tail = "Microsoft\\Windows\\Start Menu\\Programs\\Startup";
        match source {
            "user-folder" => dirs::data_dir().map(|d| d.join(tail)),
            "machine-folder" => windows_dir().parent().map(|r| r.join("ProgramData").join(tail)),
            _ => None,
        }
    }

    fn text_values(k: &RegKey) -> Vec<(String, String)> {
        k.enum_values()
            .flatten()
            .filter_map(|(n, _)| k.get_value::<String, _>(&n).ok().map(|v| (n, v)))
            .collect()
    }

    pub fn startup_list() -> Vec<StartupItem> {
        let mut out = Vec::new();
        for (source, hive, path) in [("user-run", hkcu(), RUN), ("machine-run", hklm(), RUN), ("machine-run32", hklm(), RUN32)] {
            let Ok(k) = hive.open_subkey(path) else { continue };
            for (name, command) in text_values(&k).into_iter().filter(|x| !x.0.is_empty()) {
                out.push(StartupItem { enabled: is_enabled(source, &name), admin: source != "user-run", source: source.into(), name, command });
            }
        }
        for source in ["user-folder", "machine-folder"] {
            for e in folder(source).and_then(|d| fs::read_dir(d).ok()).into_iter().flatten().flatten() {
                let name = e.file_name().to_string_lossy().to_string();
                if !name.eq_ignore_ascii_case("desktop.ini") {
                    out.push(StartupItem {
                        enabled: is_enabled(source, &name),
                        admin: source == "machine-folder",
                        source: source.into(),
                        name,
                        command: e.path().to_string_lossy().to_string(),
                    });
                }
            }
        }
        out.sort_by_key(|i| i.name.to_lowercase());
        out
    }

    /// Same switch as the Task Manager: nothing is removed.
    pub fn startup_set(source: &str, name: &str, enabled: bool, as_admin: bool) -> Result<(), String> {
        let (hive, sub, admin) = approved_place(source).ok_or("Élément inconnu.")?;
        if admin != as_admin || !startup_list().iter().any(|i| i.source == source && i.name == name) {
            return Err("Élément de démarrage introuvable.".into());
        }
        let now = (chrono::Utc::now().timestamp() + 11_644_473_600) as u64 * 10_000_000;
        let (k, _) = hive.create_subkey(format!("{}\\{}", APPROVED, sub)).map_err(|e| e.to_string())?;
        k.set_raw_value(name, &RegValue { bytes: approved_bytes(enabled, now).into(), vtype: REG_BINARY }).map_err(|e| e.to_string())
    }

    fn uninstall_places() -> [(&'static str, RegKey, &'static str); 3] {
        [("user", hkcu(), UNINSTALL), ("machine", hklm(), UNINSTALL), ("machine32", hklm(), UNINSTALL32)]
    }

    pub fn programs() -> Vec<InstalledProgram> {
        let mut out: Vec<InstalledProgram> = Vec::new();
        for (hive, root, path) in uninstall_places() {
            let Ok(k) = root.open_subkey(path) else { continue };
            for id in k.enum_keys().flatten() {
                let Ok(e) = k.open_subkey(&id) else { continue };
                let s = |n: &str| e.get_value::<String, _>(n).unwrap_or_default().trim().to_string();
                let hidden = e.get_value::<u32, _>("SystemComponent").unwrap_or(0) == 1 || !s("ParentKeyName").is_empty();
                if hidden || s("DisplayName").is_empty() || s("UninstallString").is_empty() {
                    continue;
                }
                out.push(InstalledProgram {
                    id: format!("{}|{}", hive, id),
                    name: s("DisplayName"),
                    version: s("DisplayVersion"),
                    publisher: s("Publisher"),
                    size: e.get_value::<u32, _>("EstimatedSize").unwrap_or(0) as u64 * 1024,
                    install_date: s("InstallDate"),
                });
            }
        }
        out.sort_by_key(|p| p.name.to_lowercase());
        out
    }

    pub fn uninstall(id: &str) -> Result<(), String> {
        let (hive, key) = id.split_once('|').ok_or("Programme inconnu.")?;
        if key.contains('\\') {
            return Err("Programme inconnu.".into());
        }
        let (_, root, path) = uninstall_places().into_iter().find(|p| p.0 == hive).ok_or("Programme inconnu.")?;
        let cmd: String = root
            .open_subkey(format!("{}\\{}", path, key))
            .and_then(|k| k.get_value("UninstallString"))
            .map_err(|_| "Ce programme n’est plus dans la liste de Windows.".to_string())?;
        let (exe, args) = split_command(&cmd, &|p| Path::new(p).is_file());
        if exe.to_ascii_lowercase().trim_end_matches(".exe").ends_with("msiexec") {
            // Many products register "/I", which repairs instead of removing.
            let args = if key.starts_with('{') && key.ends_with('}') { format!("/X{}", key) } else { args };
            return crate::elevated::shell_execute(&crate::elevated::system_tool("msiexec.exe").to_string_lossy(), &args, false);
        }
        crate::elevated::shell_execute(&exe, &args, false)
    }

    fn fixed_drives() -> Vec<char> {
        sysinfo::Disks::new_with_refreshed_list()
            .list()
            .iter()
            .filter(|d| !d.is_removable())
            .filter_map(|d| crate::file_recovery::drive_letter(&d.mount_point().to_string_lossy()).ok())
            .collect()
    }

    /// Current user only: these keys are never needed by Windows itself.
    pub fn issues() -> Vec<RegistryIssue> {
        let drives = fixed_drives();
        let exe_of = |cmd: &str| split_command(cmd, &|p| Path::new(p).is_file()).0;
        let mut out = Vec::new();
        let mut add = |kind: &str, key: String, value: String, missing: String| {
            if surely_missing(&missing, &drives) {
                out.push(RegistryIssue { kind: kind.into(), key, value, missing });
            }
        };
        if let Ok(k) = hkcu().open_subkey(RUN) {
            for (n, v) in text_values(&k).into_iter().filter(|x| !x.0.is_empty()) {
                add("run", RUN.into(), n, exe_of(&v));
            }
        }
        if let Ok(k) = hkcu().open_subkey(APP_PATHS) {
            for id in k.enum_keys().flatten() {
                if let Ok(v) = k.open_subkey(&id).and_then(|s| s.get_value::<String, _>("")) {
                    add("apppath", format!("{}\\{}", APP_PATHS, id), String::new(), v.trim_matches('"').into());
                }
            }
        }
        if let Ok(k) = hkcu().open_subkey(UNINSTALL) {
            for id in k.enum_keys().flatten() {
                let Ok(s) = k.open_subkey(&id) else { continue };
                let Ok(cmd) = s.get_value::<String, _>("UninstallString") else { continue };
                // If the program folder still exists, keep its entry.
                let dir: String = s.get_value("InstallLocation").unwrap_or_default();
                if dir.trim_matches('"').is_empty() || surely_missing(dir.trim_matches('"'), &drives) {
                    add("uninstall", format!("{}\\{}", UNINSTALL, id), String::new(), exe_of(&cmd));
                }
            }
        }
        if let Ok(k) = hkcu().open_subkey(MUICACHE) {
            for (n, _) in k.enum_values().flatten() {
                for suffix in [".FriendlyAppName", ".ApplicationCompany"] {
                    if let Some(p) = n.strip_suffix(suffix) {
                        add("muicache", MUICACHE.into(), n.clone(), p.into());
                    }
                }
            }
        }
        out
    }

    pub fn fix(wanted: &[RegistryIssue]) -> Result<(usize, String), String> {
        use std::os::windows::process::CommandExt;
        // Checked again now; also guarantees that only listed keys are touched.
        let todo: Vec<RegistryIssue> = issues().into_iter().filter(|i| wanted.contains(i)).collect();
        if todo.is_empty() {
            return Ok((0, String::new()));
        }
        let dir = crate::store::get_appdata_root()
            .join("registry_backups")
            .join(chrono::Local::now().format("%Y-%m-%d_%Hh%M%S").to_string());
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let mut keys: Vec<&str> = todo.iter().map(|i| i.key.as_str()).collect();
        keys.sort_unstable();
        keys.dedup();
        for (n, key) in keys.iter().enumerate() {
            let file = dir.join(format!("{:03}.reg", n + 1));
            let ok = std::process::Command::new(crate::elevated::system_tool("reg.exe"))
                .args(["export", &format!("HKCU\\{}", key), &file.to_string_lossy(), "/y"])
                .creation_flags(0x0800_0000)
                .output()
                .map(|o| o.status.success())
                .unwrap_or(false);
            if !ok || fs::metadata(&file).map(|m| m.len() == 0).unwrap_or(true) {
                return Err("La sauvegarde du registre a échoué : rien n’a été supprimé.".into());
            }
        }
        let mut done = 0;
        for i in &todo {
            let r = if i.value.is_empty() {
                hkcu().delete_subkey_all(&i.key)
            } else {
                hkcu().open_subkey_with_flags(&i.key, KEY_SET_VALUE).and_then(|k| k.delete_value(&i.value))
            };
            done += r.is_ok() as usize;
        }
        Ok((done, dir.to_string_lossy().to_string()))
    }
}

#[cfg(target_os = "windows")]
pub use reg::{fix as registry_fix, issues as registry_issues, programs, startup_list, startup_set, uninstall};

#[cfg(not(target_os = "windows"))]
mod other {
    use super::*;
    const NO: &str = "Disponible sur Windows uniquement.";
    pub fn startup_list() -> Vec<StartupItem> {
        Vec::new()
    }
    pub fn startup_set(_: &str, _: &str, _: bool, _: bool) -> Result<(), String> {
        let _ = (approved_bytes(true, 0), split_command("", &|_| false), surely_missing("", &[]));
        Err(NO.into())
    }
    pub fn programs() -> Vec<InstalledProgram> {
        Vec::new()
    }
    pub fn uninstall(_: &str) -> Result<(), String> {
        Err(NO.into())
    }
    pub fn registry_issues() -> Vec<RegistryIssue> {
        Vec::new()
    }
    pub fn registry_fix(_: &[RegistryIssue]) -> Result<(usize, String), String> {
        Err(NO.into())
    }
}
#[cfg(not(target_os = "windows"))]
pub use other::*;

pub fn job_startup(payload: serde_json::Value) -> Result<serde_json::Value, String> {
    let i: StartupItem = serde_json::from_value(payload).map_err(|e| e.to_string())?;
    startup_set(&i.source, &i.name, i.enabled, true)?;
    Ok(serde_json::json!({ "ok": true }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sandbox(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("toolityy_care_{}_{}", name, std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn put(p: PathBuf) -> PathBuf {
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(&p, b"12345").unwrap();
        p
    }

    fn cat(min_age: Duration, targets: Vec<Target>) -> Category {
        Category { id: "t".into(), group: "", label: String::new(), hint: "", admin: false, selected: true, min_age, closed: None, targets }
    }

    #[test]
    fn analysis_deletes_nothing_and_cleaning_keeps_the_folder() {
        let d = sandbox("tree");
        let f = put(d.join("Temp/a/b.tmp"));
        put(d.join("Temp/c.tmp"));
        let c = cat(Duration::ZERO, vec![tree(d.join("Temp"))]);
        let r = walk(&c, false, None).unwrap();
        assert_eq!((r.files, r.bytes), (2, 10));
        assert!(f.exists());
        assert_eq!(walk(&c, true, None).unwrap().files, 2);
        assert!(d.join("Temp").is_dir());
        assert_eq!(fs::read_dir(d.join("Temp")).unwrap().count(), 0);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn recent_files_are_kept() {
        let d = sandbox("age");
        let f = put(d.join("Temp/new.tmp"));
        // Old modification date but just created, as after unpacking an archive.
        let g = put(d.join("Temp/unpacked.txt"));
        fs::OpenOptions::new().write(true).open(&g).unwrap().set_modified(SystemTime::now() - DAY * 30).unwrap();
        walk(&cat(DAY, vec![tree(d.join("Temp"))]), true, None).unwrap();
        assert!(f.exists());
        #[cfg(target_os = "windows")]
        assert!(g.exists());
        let _ = fs::remove_dir_all(&d);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn junctions_are_never_followed() {
        let d = sandbox("junction");
        let precious = put(d.join("Precious/photo.jpg"));
        fs::create_dir_all(d.join("Temp")).unwrap();
        let mk = |link: PathBuf| {
            let ok = std::process::Command::new("cmd")
                .args(["/c", "mklink", "/J"])
                .arg(&link)
                .arg(d.join("Precious"))
                .output()
                .unwrap()
                .status
                .success();
            assert!(ok);
            link
        };
        let inside = mk(d.join("Temp").join("link"));
        let root = mk(d.join("RootLink"));
        let r = walk(&cat(Duration::ZERO, vec![tree(d.join("Temp")), tree(root.clone())]), true, None).unwrap();
        assert_eq!(r.files, 0);
        assert!(precious.exists());
        fs::remove_dir(inside).unwrap();
        fs::remove_dir(root).unwrap();
        let _ = fs::remove_dir_all(&d);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn browser_cleaning_never_reaches_passwords_or_bookmarks() {
        let d = sandbox("browser");
        let (l, r) = (d.join("Local"), d.join("Roaming"));
        let chrome = l.join("Google\\Chrome\\User Data");
        let keep = [
            put(chrome.join("Default\\Login Data")),
            put(chrome.join("Default\\Bookmarks")),
            put(chrome.join("Profile 1\\Preferences")),
            put(chrome.join("Local State")),
            put(r.join("Mozilla\\Firefox\\Profiles\\x\\places.sqlite")),
            put(r.join("Mozilla\\Firefox\\Profiles\\x\\logins.json")),
            put(r.join("Mozilla\\Firefox\\Profiles\\x\\key4.db")),
        ];
        let gone = [
            put(chrome.join("Default\\Cache\\Cache_Data\\f_01")),
            put(chrome.join("Profile 1\\Code Cache\\js\\x")),
            put(chrome.join("Default\\Network\\Cookies")),
            put(chrome.join("Default\\History")),
            put(r.join("Mozilla\\Firefox\\Profiles\\x\\cookies.sqlite")),
        ];
        fs::create_dir_all(l.join("Mozilla\\Firefox\\Profiles\\x")).unwrap();
        for c in browser_categories(&l, &r) {
            walk(&c, true, None).unwrap();
        }
        for f in &keep {
            assert!(f.exists(), "{}", f.display());
        }
        for f in &gone {
            assert!(!f.exists(), "{}", f.display());
        }
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn sensitive_categories_are_opt_in() {
        let d = sandbox("optin");
        fs::create_dir_all(d.join("Google\\Chrome\\User Data")).unwrap();
        for c in categories(&d, &d, &d, &d) {
            if c.id.starts_with("cookies") || c.id.starts_with("history") || c.id == "recent" {
                assert!(!c.selected, "{}", c.id);
            }
        }
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn command_lines() {
        let no = |_: &str| false;
        let t = |a: &str, b: &str| (a.to_string(), b.to_string());
        assert_eq!(split_command("\"C:\\A b\\u.exe\" /S", &no), t("C:\\A b\\u.exe", "/S"));
        assert_eq!(split_command("MsiExec.exe /I{AB}", &no), t("MsiExec.exe", "/I{AB}"));
        let there = |p: &str| p == "C:\\My.exe dir\\u.exe";
        assert_eq!(split_command("C:\\My.exe dir\\u.exe -q", &there), t("C:\\My.exe dir\\u.exe", "-q"));
    }

    #[test]
    fn missing_programs_need_certainty() {
        let gone = "C:\\toolityy_absent_1234\\x.exe";
        #[cfg(target_os = "windows")]
        assert!(surely_missing(gone, &['C']));
        assert!(!surely_missing(gone, &['D']), "unplugged drive");
        for p in ["\\\\srv\\x.exe", "%ProgramFiles%\\x.exe", "rundll32.exe", ""] {
            assert!(!surely_missing(p, &['C']), "{p}");
        }
    }

    #[test]
    fn startup_switch_format() {
        assert_eq!(approved_bytes(true, 5), [2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        assert_eq!(approved_bytes(false, 5), [3, 0, 0, 0, 5, 0, 0, 0, 0, 0, 0, 0]);
    }

    /// Reads this computer, changes nothing.
    #[cfg(target_os = "windows")]
    #[test]
    fn real_machine_can_be_listed() {
        assert!(!programs().is_empty());
        let _ = (startup_list(), registry_issues());
        assert!(startup_set("user-run", "toolityy_absent_1234", false, false).is_err());
        assert!(uninstall("user|..\\x").is_err());
    }

    /// Measures this computer without deleting: cargo test -- --ignored --nocapture
    #[cfg(target_os = "windows")]
    #[test]
    #[ignore]
    fn real_machine_analysis() {
        for c in analyze().unwrap() {
            println!("{:<16} {:>8} files {:>7} MB known={} blocked={:?}", c.id, c.files, c.bytes >> 20, c.known, c.blocked_by);
        }
        for i in registry_issues() {
            println!("{:<10} {}", i.kind, i.missing);
        }
        println!("startup {} programs {} registry {}", startup_list().len(), programs().len(), registry_issues().len());
        println!("{:?}", crate::system_image::preflight().unwrap());
    }
}