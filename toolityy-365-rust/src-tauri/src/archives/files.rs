//! The folder side of the explorer: list, search, copy, move, delete, open, preview.

use super::undo::Step;
use super::*;

// ---------------------------------------------------------------------------
// System helpers
// ---------------------------------------------------------------------------

/// Path for the Windows API, without the 260 character limit.
#[cfg(windows)]
pub fn wide(p: &Path) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    let s: Vec<u16> = std::path::absolute(p).unwrap_or_else(|_| p.into()).as_os_str().encode_wide().collect();
    let text = String::from_utf16_lossy(&s[..s.len().min(4)]);
    let (prefix, skip) = if text.starts_with("\\\\?\\") || text.starts_with("\\\\.\\") { ("", 0) } else if text.starts_with("\\\\") { ("\\\\?\\UNC", 1) } else { ("\\\\?\\", 0) };
    prefix.encode_utf16().chain(s.into_iter().skip(skip)).chain([0]).collect()
}

#[cfg(windows)]
pub fn win_error(e: windows::core::Error) -> io::Error {
    io::Error::from_raw_os_error(e.code().0 & 0xFFFF)
}

/// "Downloaded from the Internet" note that Windows keeps beside a file.
pub fn motw(path: &Path) -> Option<Vec<u8>> {
    if !cfg!(windows) {
        return None;
    }
    let mut v = Vec::new();
    std::fs::File::open(stream(path)).ok()?.take(64 * 1024).read_to_end(&mut v).ok()?;
    (!v.is_empty()).then_some(v)
}

/// Fails quietly on disks that cannot keep it (FAT, network).
pub fn set_motw(path: &Path, data: &[u8]) {
    let _ = std::fs::write(stream(path), data);
}

fn stream(path: &Path) -> PathBuf {
    let mut s = path.as_os_str().to_owned();
    s.push(":Zone.Identifier");
    s.into()
}

pub fn set_mtime(path: &Path, mtime: Option<i64>) {
    if let (Some(t), Ok(f)) = (mtime.and_then(system_time), std::fs::OpenOptions::new().write(true).open(path)) {
        let _ = f.set_modified(t);
    }
}

pub fn set_dir_mtime(path: &Path, mtime: Option<i64>) {
    let Some(t) = mtime.and_then(system_time) else { return };
    let mut o = std::fs::OpenOptions::new();
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        o.access_mode(0x100).custom_flags(0x0200_0000); // FILE_WRITE_ATTRIBUTES, FILE_FLAG_BACKUP_SEMANTICS
    }
    #[cfg(not(windows))]
    o.read(true);
    if let Ok(f) = o.open(path) {
        let _ = f.set_modified(t);
    }
}

pub fn free_space(dir: &Path) -> Option<u64> {
    #[cfg(windows)]
    {
        let (w, mut free) = (wide(dir), 0u64);
        unsafe { windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(windows::core::PCWSTR(w.as_ptr()), Some(&mut free), None, None) }.ok()?;
        Some(free)
    }
    #[cfg(not(windows))]
    {
        let dir = dir.canonicalize().ok()?;
        let disks = sysinfo::Disks::new_with_refreshed_list();
        disks.list().iter().filter(|d| dir.starts_with(d.mount_point())).max_by_key(|d| d.mount_point().as_os_str().len()).map(|d| d.available_space())
    }
}

pub fn size_text(n: u64) -> String {
    let (mut v, mut u) = (n as f64, 0);
    while v >= 1024.0 && u < 4 {
        v /= 1024.0;
        u += 1;
    }
    let text = if u == 0 || v >= 100.0 { format!("{v:.0}") } else { format!("{v:.1}") };
    format!("{} {}", text.replace('.', ","), ["octets", "Ko", "Mo", "Go", "To"][u])
}

// ---------------------------------------------------------------------------
// Browsing
// ---------------------------------------------------------------------------

#[cfg(windows)]
fn attributes(m: &std::fs::Metadata) -> u32 {
    use std::os::windows::fs::MetadataExt;
    m.file_attributes()
}

fn is_hidden(_name: &str, _m: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    return attributes(_m) & 6 != 0;
    #[cfg(not(windows))]
    _name.starts_with('.')
}

/// Only on the Internet: reading it would download it.
fn is_online(_m: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    return attributes(_m) & (0x1000 | 0x40000 | 0x40_0000) != 0; // OFFLINE, RECALL_ON_OPEN, RECALL_ON_DATA_ACCESS
    #[cfg(not(windows))]
    false
}

fn row(path: &Path, m: &std::fs::Metadata) -> Value {
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| path.to_string_lossy().to_string());
    let link = m.is_symlink();
    // A link to a folder opens like a folder.
    let target = if link { path.metadata().ok() } else { None };
    let t = target.as_ref().unwrap_or(m);
    json!({ "name": name, "path": path.to_string_lossy(), "dir": t.is_dir(), "size": if t.is_dir() { 0 } else { t.len() }, "mtime": ms(t.modified()), "hidden": is_hidden(&name, m), "link": link, "online": is_online(m) })
}

pub fn places() -> Value {
    let user = [("Bureau", dirs::desktop_dir()), ("Documents", dirs::document_dir()), ("Téléchargements", dirs::download_dir()), ("Images", dirs::picture_dir()), ("Musique", dirs::audio_dir()), ("Vidéos", dirs::video_dir()), ("Dossier personnel", dirs::home_dir())];
    let mut out: Vec<Value> = user.into_iter().filter_map(|(n, p)| p.filter(|p| p.is_dir()).map(|p| json!({ "name": n, "path": p.to_string_lossy() }))).collect();
    let mut seen = std::collections::HashSet::new();
    for d in sysinfo::Disks::new_with_refreshed_list().list() {
        let p = d.mount_point().to_string_lossy().to_string();
        let shown = cfg!(windows) || p == "/" || ["/Volumes/", "/media/", "/mnt/", "/run/media/"].iter().any(|m| p.starts_with(m));
        if !shown || !seen.insert(p.clone()) {
            continue;
        }
        let label = d.name().to_string_lossy().to_string();
        let name = if cfg!(windows) { let letter = p.trim_end_matches('\\'); if label.is_empty() { format!("Disque ({letter})") } else { format!("{label} ({letter})") } } else { p.rsplit('/').find(|s| !s.is_empty()).unwrap_or("Disque").to_string() };
        out.push(json!({ "name": name, "path": p, "drive": true, "removable": d.is_removable(), "total": d.total_space(), "free": d.available_space() }));
    }
    json!(out)
}

pub fn list(path: &str) -> Result<Value, String> {
    let dir = PathBuf::from(path);
    if !dir.is_absolute() {
        return Err("Adresse incomplète.".into());
    }
    let mut rows = Vec::new();
    for e in std::fs::read_dir(&dir).map_err(|e| format!("{path} : {}", io_text(&e)))?.flatten() {
        if let Ok(m) = e.metadata() {
            rows.push(row(&e.path(), &m));
        }
    }
    Ok(json!({ "path": dir.to_string_lossy(), "parent": dir.parent().map(|p| p.to_string_lossy()), "entries": rows }))
}

/// Folder, file, or a place inside an archive ("C:\a.zip\dossier").
pub fn resolve(input: &str) -> Result<Value, String> {
    let text = input.trim().trim_matches('"').trim();
    let mut path = PathBuf::from(text);
    if let Some(rest) = text.strip_prefix('~') {
        path = dirs::home_dir().unwrap_or_default().join(rest.trim_start_matches(['/', '\\']));
    } else if cfg!(windows) && text.len() == 2 && text.ends_with(':') {
        path = PathBuf::from(format!("{text}\\"));
    }
    if !path.is_absolute() {
        return Err("Tapez une adresse complète, par exemple C:\\Users.".into());
    }
    for p in path.ancestors() {
        let Ok(m) = p.metadata() else { continue };
        let inner = path.strip_prefix(p).unwrap_or(Path::new("")).to_string_lossy().replace('\\', "/");
        return if m.is_file() {
            Ok(json!({ "kind": "file", "path": p.to_string_lossy(), "inner": inner }))
        } else if inner.is_empty() {
            Ok(json!({ "kind": "dir", "path": p.to_string_lossy(), "inner": "" }))
        } else {
            Err(format!("{} : introuvable", path.display()))
        };
    }
    Err(format!("{} : introuvable", path.display()))
}

/// Lower case without accents, for the search.
fn plain(s: &str) -> String {
    s.to_lowercase().chars().filter(|c| !('\u{300}'..='\u{36F}').contains(c)).map(|c| match c {
        'à' | 'â' | 'ä' | 'á' | 'ã' | 'å' => 'a',
        'é' | 'è' | 'ê' | 'ë' => 'e',
        'î' | 'ï' | 'í' | 'ì' => 'i',
        'ô' | 'ö' | 'ó' | 'ò' | 'õ' => 'o',
        'ù' | 'û' | 'ü' | 'ú' => 'u',
        'ç' => 'c',
        'ñ' => 'n',
        c => c,
    }).collect()
}

/// Narrows a search. Folders are left out as soon as one of these is given.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Filter {
    /// Endings, without the dot.
    exts: Vec<String>,
    min: Option<u64>,
    max: Option<u64>,
    /// Milliseconds since 1970.
    after: Option<i64>,
}

impl Filter {
    fn is_empty(&self) -> bool {
        self.exts.is_empty() && self.min.is_none() && self.max.is_none() && self.after.is_none()
    }

    fn accepts(&self, path: &Path, m: &std::fs::Metadata) -> bool {
        let ext = || path.extension().unwrap_or_default().to_string_lossy().to_lowercase();
        self.is_empty()
            || m.is_file()
                && (self.exts.is_empty() || self.exts.contains(&ext()))
                && self.min.is_none_or(|n| m.len() >= n)
                && self.max.is_none_or(|n| m.len() <= n)
                && self.after.is_none_or(|t| ms(m.modified()).is_some_and(|x| x >= t))
    }
}

pub fn search(path: &str, query: &str, hidden: bool, filter: &Filter, ctx: &Arc<Ctx>) -> Res<Value> {
    const MAX: usize = 2000;
    let words: Vec<String> = plain(query).split_whitespace().map(String::from).collect();
    if words.is_empty() && filter.is_empty() {
        return msg("Tapez un mot à chercher.");
    }
    let mut rows = Vec::new();
    let walk = walkdir::WalkDir::new(path).min_depth(1).follow_links(false).into_iter().filter_entry(|e| hidden || !e.metadata().map(|m| is_hidden(&e.file_name().to_string_lossy(), &m)).unwrap_or(false));
    for e in walk.flatten() {
        ctx.check()?;
        ctx.step(&e.path().to_string_lossy(), 0);
        let name = plain(&e.file_name().to_string_lossy());
        if words.iter().all(|w| name.contains(w.as_str())) {
            if let Ok(m) = e.path().symlink_metadata() {
                if filter.accepts(e.path(), &m) {
                    rows.push(row(e.path(), &m));
                }
            }
            if rows.len() >= MAX {
                return Ok(json!({ "entries": rows, "more": true }));
            }
        }
    }
    Ok(json!({ "entries": rows, "more": false }))
}

pub fn properties(paths: &[String], ctx: &Arc<Ctx>) -> Res<Value> {
    let (mut size, mut files, mut folders, mut denied) = (0u64, 0u64, 0u64, 0u64);
    for p in paths {
        for e in walkdir::WalkDir::new(p).follow_links(false) {
            ctx.check()?;
            match e.map_err(|_| ()).and_then(|e| e.metadata().map_err(|_| ()).map(|m| (e.depth(), m))) {
                Ok((d, m)) if m.is_dir() => folders += (d > 0 || paths.len() > 1) as u64,
                Ok((_, m)) => {
                    files += 1;
                    size += m.len();
                }
                Err(()) => denied += 1,
            }
            ctx.step("", 0);
        }
    }
    let mut out = json!({ "size": size, "files": files, "folders": folders, "denied": denied });
    if let [one] = paths {
        let p = Path::new(one);
        let m = p.symlink_metadata().map_err(|e| format!("{one} : {}", io_text(&e)))?;
        let mut r = row(p, &m);
        r["created"] = json!(ms(m.created()));
        r["readOnly"] = json!(m.permissions().readonly());
        r["target"] = json!(std::fs::read_link(p).ok().map(|t| t.to_string_lossy().to_string()));
        r["fromInternet"] = json!(motw(p).is_some());
        out["item"] = r;
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------

/// A name typed by the user.
fn check_name(name: &str) -> Result<&str, String> {
    let n = name.trim();
    if n.is_empty() {
        return Err("Donnez un nom.".into());
    }
    if n.encode_utf16().count() > 255 {
        return Err("Ce nom est trop long.".into());
    }
    if safe_name(n, cfg!(windows)) != n {
        return Err(format!("« {n} » n’est pas accepté comme nom. Évitez \\ / : * ? \" < > | et un point à la fin."));
    }
    Ok(n)
}

pub fn mkdir(path: &str, name: &str) -> Result<String, String> {
    let p = Path::new(path).join(check_name(name)?);
    std::fs::create_dir(&p).map_err(|e| format!("« {} » : {}", name.trim(), io_text(&e)))?;
    undo::remember("nouveau dossier", vec![Step::Dir(p.clone())], 0);
    Ok(p.to_string_lossy().to_string())
}

pub fn rename(path: &str, name: &str) -> Result<String, String> {
    let (old, name) = (Path::new(path), check_name(name)?);
    let new = old.parent().ok_or("Impossible de renommer un disque.")?.join(name);
    let before = old.file_name().unwrap_or_default().to_string_lossy().to_string();
    if before == name {
        return Ok(path.into());
    }
    if before.to_lowercase() == name.to_lowercase() {
        // Only the capitals change: the same file on Windows and macOS.
        std::fs::rename(old, &new)
    } else {
        publish(old, &new, false)
    }.map_err(|e| format!("« {name} » : {}", io_text(&e)))?;
    undo::remember("nouveau nom", vec![Step::Moved { from: old.into(), to: new.clone() }], 0);
    Ok(new.to_string_lossy().to_string())
}

/// USB keys and network disks have no recycle bin.
fn has_bin(_path: &Path) -> bool {
    #[cfg(windows)]
    {
        use windows::Win32::Storage::FileSystem::{GetDriveTypeW, GetVolumePathNameW};
        use windows::Win32::System::WindowsProgramming::DRIVE_FIXED;
        let (w, mut root) = (wide(_path), [0u16; 1024]);
        return unsafe { GetVolumePathNameW(windows::core::PCWSTR(w.as_ptr()), &mut root).is_ok() && GetDriveTypeW(windows::core::PCWSTR(root.as_ptr())) == DRIVE_FIXED };
    }
    #[cfg(not(windows))]
    true
}

/// Never a whole disk, nor a folder that holds the system or the user's own folder. Only looks at the path.
fn may_delete(path: &Path) -> bool {
    use std::path::Component::*;
    let low = |p: &Path| p.to_string_lossy().trim_start_matches("\\\\?\\").to_lowercase();
    let keep = [dirs::home_dir(), std::env::var_os("SystemRoot").map(PathBuf::from), Some(PathBuf::from("/usr/bin"))];
    path.is_absolute()
        && path.parent().is_some()
        && !path.components().any(|c| matches!(c, ParentDir | CurDir))
        && !keep.iter().flatten().any(|k| Path::new(&low(k)).starts_with(low(path)))
}

/// `{ deleted, noBin: [paths], errors }`. Nothing is erased for good unless `permanent`.
pub fn delete(paths: &[String], permanent: bool) -> Result<Value, String> {
    let (mut deleted, mut no_bin, mut errors) = (0, Vec::new(), Vec::new());
    for p in paths {
        let path = Path::new(p);
        if !may_delete(path) {
            errors.push(format!("{p} : refusé"));
            continue;
        }
        if permanent {
            let r = path.symlink_metadata().and_then(|m| if m.is_dir() { std::fs::remove_dir_all(path) } else { std::fs::remove_file(path).or_else(|e| if m.is_symlink() { std::fs::remove_dir(path) } else { Err(e) }) });
            match r {
                Ok(()) => deleted += 1,
                Err(e) => errors.push(format!("{p} : {}", io_text(&e))),
            }
        } else if !has_bin(path) {
            no_bin.push(p.clone());
        } else {
            match trash::delete(path) {
                Ok(()) => deleted += 1,
                Err(e) if refused_by_bin(&e) => no_bin.push(p.clone()),
                Err(e) => errors.push(format!("{p} : {}", trash_text(&e))),
            }
        }
    }
    Ok(json!({ "deleted": deleted, "noBin": no_bin, "errors": errors }))
}

/// Only the recycle bin: refuses where there is none.
pub fn to_bin(path: &Path) -> Result<(), String> {
    if !may_delete(path) {
        return Err("refusé".into());
    }
    if !has_bin(path) {
        return Err("ce disque n’a pas de corbeille, supprimez-le vous-même".into());
    }
    trash::delete(path).map_err(|e| trash_text(&e))
}

/// Moves without ever replacing, also to another disk. A folder of another disk was moved file by file.
pub fn move_back(from: &Path, to: &Path, ctx: &Ctx) -> io::Result<()> {
    match publish(from, to, false) {
        Err(e) if e.kind() == io::ErrorKind::CrossesDevices && from.is_file() => {
            let part = part_name(to.parent().unwrap_or(Path::new("")));
            copy_file(from, &part, ctx).and_then(|_| publish(&part, to, false)).inspect_err(|_| {
                let _ = std::fs::remove_file(&part);
            })?;
            std::fs::remove_file(from)
        }
        r => r,
    }
}

/// The bin is off, full, or the item is too big for it.
fn refused_by_bin(_e: &trash::Error) -> bool {
    #[cfg(windows)]
    if let trash::Error::Os { code, .. } = _e {
        use windows::Win32::UI::Shell::*;
        return [COPYENGINE_E_RECYCLE_FORCE_NUKE, COPYENGINE_E_RECYCLE_SIZE_TOO_BIG, COPYENGINE_E_RECYCLE_PATH_TOO_LONG, COPYENGINE_E_RECYCLE_BIN_NOT_FOUND, COPYENGINE_E_RECYCLE_UNKNOWN_ERROR].iter().any(|c| c.0 == *code);
    }
    false
}

fn trash_text(e: &trash::Error) -> String {
    #[cfg(windows)]
    if let trash::Error::Os { code, .. } = e {
        use windows::Win32::UI::Shell::*;
        if [COPYENGINE_E_SHARING_VIOLATION_SRC, COPYENGINE_E_SHARING_VIOLATION_DEST].iter().any(|c| c.0 == *code) {
            return "utilisé par un autre programme".into();
        }
        if [COPYENGINE_E_ACCESS_DENIED_SRC, COPYENGINE_E_REQUIRES_ELEVATION].iter().any(|c| c.0 == *code) {
            return "accès refusé".into();
        }
    }
    e.to_string()
}

struct Mover<'a> {
    cut: bool,
    ctx: &'a Arc<Ctx>,
    conflicts: Conflicts,
    report: Report,
    /// To take everything back.
    steps: Vec<Step>,
    replaced: u64,
}

/// Copies or moves into a folder. Nothing is erased from the source before its copy is complete.
pub fn transfer(files: &[String], dest: &str, cut: bool, ctx: &Arc<Ctx>) -> Res<Report> {
    let (r, steps, replaced) = transfer_steps(files, dest, cut, ctx)?;
    undo::remember(if cut { "déplacement" } else { "copie" }, steps, replaced);
    r
}

/// Also says what was done, even when it was stopped on the way.
pub fn transfer_steps(files: &[String], dest: &str, cut: bool, ctx: &Arc<Ctx>) -> Res<(Res<Report>, Vec<Step>, u64)> {
    let dest = PathBuf::from(dest);
    if !dest.is_absolute() || !dest.is_dir() {
        return msg("Ce dossier n’existe pas.");
    }
    let real = dest.canonicalize().map_err(|e| io_text(&e))?;
    let mut total = 0u64;
    for f in files {
        for e in walkdir::WalkDir::new(f).into_iter().flatten() {
            ctx.check()?;
            total += e.metadata().ok().filter(|m| m.is_file()).map(|m| m.len()).unwrap_or(0);
        }
    }
    ctx.set_total(total);
    let mut m = Mover { cut, ctx, conflicts: Conflicts::default(), report: Report { dest: dest.to_string_lossy().to_string(), ..Default::default() }, steps: Vec::new(), replaced: 0 };
    let r = m.all(files, &dest, &real);
    Ok((r.map(|_| m.report), m.steps, m.replaced))
}

impl Mover<'_> {
    fn all(&mut self, files: &[String], dest: &Path, real: &Path) -> Res<()> {
        for f in files {
            let from = Path::new(f);
            let Some(name) = from.file_name() else {
                self.report.error(format!("{f} : un disque entier ne peut pas être copié ainsi"));
                continue;
            };
            let real_from = from.parent().and_then(|p| p.canonicalize().ok()).map(|p| p.join(name));
            let is_dir = from.symlink_metadata().map(|x| x.is_dir()).unwrap_or(false);
            if is_dir && real_from.as_ref().map(|p| real.starts_with(p)).unwrap_or(false) {
                self.report.error(format!("{f} : un dossier ne peut pas aller dans lui-même"));
                continue;
            }
            let to = dest.join(name);
            // Pasting in the same folder: a copy gets a new name, a move changes nothing.
            if real_from == Some(real.join(name)) {
                if self.cut { self.report.skipped += 1 } else { self.item(from, &free_name(&to))?; }
                continue;
            }
            self.item(from, &to)?;
        }
        Ok(())
    }

    fn error(&mut self, p: &Path, e: &io::Error) {
        self.report.error(format!("{} : {}", p.display(), io_text(e)));
    }

    fn item(&mut self, from: &Path, to: &Path) -> Res<()> {
        self.ctx.check()?;
        let meta = match from.symlink_metadata() {
            Ok(m) => m,
            Err(e) => return Ok(self.error(from, &e)),
        };
        let dir = meta.is_dir();
        let (to, replace, merge) = match self.conflicts.resolve(to, dir, (!dir).then_some(meta.len()), ms(meta.modified()), self.ctx)? {
            Target::Write(p, r) => (p, r, false),
            Target::Merge => (to.to_path_buf(), false, true),
            Target::Skip => {
                self.report.skipped += 1;
                return Ok(());
            }
        };
        // Same disk: moving is instant.
        if self.cut && !merge {
            match publish(from, &to, replace) {
                Ok(()) => {
                    self.report.done += 1;
                    if replace { self.replaced += 1 } else { self.steps.push(Step::Moved { from: from.into(), to }) }
                    return Ok(());
                }
                Err(e) if e.kind() == io::ErrorKind::CrossesDevices => {}
                Err(e) => return Ok(self.error(from, &e)),
            }
        }
        if meta.is_symlink() {
            self.report.error(format!("{} : raccourci (lien) non copié", from.display()));
            return Ok(());
        }
        if !dir {
            return self.file(from, &to, replace);
        }
        if merge && to.symlink_metadata().map(|m| m.is_symlink()).unwrap_or(true) {
            self.report.error(format!("{} : raccourci de dossier, refusé", to.display()));
            return Ok(());
        }
        if !merge {
            if let Err(e) = std::fs::create_dir(&to) {
                return Ok(self.error(&to, &e));
            }
            self.steps.push(Step::Dir(to.clone()));
        }
        let list = match std::fs::read_dir(from) {
            Ok(l) => l,
            Err(e) => return Ok(self.error(from, &e)),
        };
        for e in list.flatten() {
            self.item(&e.path(), &to.join(e.file_name()))?;
        }
        if !merge {
            set_dir_mtime(&to, ms(meta.modified()));
        }
        if self.cut {
            // Stays if something inside could not be moved.
            let _ = std::fs::remove_dir(from);
        }
        Ok(())
    }

    fn file(&mut self, from: &Path, to: &Path, replace: bool) -> Res<()> {
        let part = part_name(to.parent().unwrap_or(Path::new("")));
        let r = copy_file(from, &part, self.ctx).and_then(|_| publish(&part, to, replace));
        if let Err(e) = r {
            let _ = std::fs::remove_file(&part);
            self.ctx.check()?;
            if e.kind() == io::ErrorKind::StorageFull {
                return msg("Le disque est plein.");
            }
            return Ok(self.error(from, &e));
        }
        let mut moved = self.cut;
        if self.cut {
            if let Err(e) = std::fs::remove_file(from) {
                moved = false;
                self.report.error(format!("{} : copié, mais l’original n’a pas pu être retiré ({})", from.display(), io_text(&e)));
            }
        }
        self.report.done += 1;
        if replace { self.replaced += 1 } else if moved { self.steps.push(Step::Moved { from: from.into(), to: to.into() }) } else { self.steps.extend(Step::file(to)) }
        Ok(())
    }
}

/// Windows copies the file with all its extra data (origin, attributes).
#[cfg(windows)]
fn copy_file(from: &Path, to: &Path, ctx: &Ctx) -> io::Result<()> {
    use std::ffi::c_void;
    use windows::core::{BOOL, PCWSTR};
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Storage::FileSystem::*;
    struct State<'a>(&'a Ctx, String, i64);
    unsafe extern "system" fn progress(_: i64, done: i64, _: i64, _: i64, _: u32, _: LPPROGRESS_ROUTINE_CALLBACK_REASON, _: HANDLE, _: HANDLE, data: *const c_void) -> COPYPROGRESSROUTINE_PROGRESS {
        // Called on this very thread, while CopyFileExW runs.
        let s = &mut *(data as *mut State);
        s.0.step(&s.1, (done - s.2).max(0) as u64);
        s.2 = done;
        if s.0.cancelled() { PROGRESS_CANCEL } else { PROGRESS_CONTINUE }
    }
    let mut state = State(ctx, from.file_name().unwrap_or_default().to_string_lossy().to_string(), 0);
    let (a, b) = (wide(from), wide(to));
    let mut stop = BOOL(0);
    unsafe { CopyFileExW(PCWSTR(a.as_ptr()), PCWSTR(b.as_ptr()), Some(progress), Some(&mut state as *mut State as *const c_void), Some(&mut stop), COPY_FILE_FAIL_IF_EXISTS) }.map_err(win_error)
}

#[cfg(not(windows))]
fn copy_file(from: &Path, to: &Path, ctx: &Ctx) -> io::Result<()> {
    use std::io::Write;
    let mut a = std::fs::File::open(from)?;
    let mut b = std::fs::File::create_new(to)?;
    let name = from.file_name().unwrap_or_default().to_string_lossy().to_string();
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        if ctx.cancelled() {
            return Err(io::Error::other(CANCELLED));
        }
        let n = a.read(&mut buf)?;
        if n == 0 {
            break;
        }
        b.write_all(&buf[..n])?;
        ctx.step(&name, n as u64);
    }
    let m = a.metadata()?;
    b.set_permissions(m.permissions())?;
    b.set_modified(m.modified()?)
}

// ---------------------------------------------------------------------------
// Opening
// ---------------------------------------------------------------------------

/// Private folder for the files opened from an archive.
fn temp_root() -> PathBuf {
    dirs::cache_dir().unwrap_or_else(std::env::temp_dir).join("ToolityySuite").join("archives")
}

/// Folders used only to look inside a nested archive, erased when the program stops.
static NESTED: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

pub fn cleanup() {
    for d in std::mem::take(&mut *NESTED.lock().unwrap_or_else(|e| e.into_inner())) {
        let _ = std::fs::remove_dir_all(d);
    }
}

/// Files opened in another program may still be useful: they are erased after a week.
fn sweep(root: &Path) {
    let week = Duration::from_secs(7 * 24 * 3600);
    for e in std::fs::read_dir(root).into_iter().flatten().flatten() {
        let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).map(|a| a > week).unwrap_or(false);
        if old {
            let _ = std::fs::remove_dir_all(e.path());
        }
    }
}

pub fn open_entry(archive: &str, entry: &str, password: Option<String>, nested: bool, ctx: &Arc<Ctx>) -> Res<String> {
    let root = temp_root();
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| sweep(&root));
    let dir = root.join(format!("{:016x}", rand::random::<u64>()));
    std::fs::create_dir_all(&dir).map_err(|e| format!("{} : {}", dir.display(), io_text(&e)))?;
    if nested {
        NESTED.lock().unwrap_or_else(|e| e.into_inner()).push(dir.clone());
    }
    let base = entry.rsplit_once('/').map(|x| x.0.to_string()).unwrap_or_default();
    let req = ExtractReq { archive: archive.into(), dest: dir.to_string_lossy().to_string(), password, select: vec![entry.into()], base, own_folder: false };
    let r = extract::extract(&req, ctx).and_then(|r| match r.errors.first() {
        Some(e) => msg(e.clone()),
        None => std::fs::read_dir(&dir).ok().and_then(|mut l| l.next()?.ok()).map(|e| e.path()).ok_or(Fail::Msg("Ce fichier ne peut pas être ouvert.".into())),
    });
    match r {
        Ok(p) => {
            if !nested {
                // Changes would be lost with the temporary file: the other program has to save elsewhere.
                if let Ok(m) = p.metadata() {
                    let mut rights = m.permissions();
                    rights.set_readonly(true);
                    let _ = std::fs::set_permissions(&p, rights);
                }
            }
            Ok(p.to_string_lossy().to_string())
        }
        Err(e) => {
            let _ = std::fs::remove_dir_all(&dir);
            Err(e)
        }
    }
}

/// Files that start something when they are opened.
fn is_program(path: &Path) -> bool {
    const LIST: &[&str] = &["exe", "com", "scr", "pif", "cpl", "msi", "msp", "mst", "msix", "msixbundle", "appx", "appxbundle", "appinstaller", "bat", "cmd", "ps1", "psm1", "vbs", "vbe", "js", "jse", "wsf", "wsh", "hta",
        "lnk", "url", "reg", "inf", "jar", "chm", "msc", "application", "gadget", "settingcontent-ms", "library-ms", "search-ms", "scf", "sct", "dll", "xll", "docm", "xlsm", "xlam", "pptm", "iso", "img", "vhd", "vhdx", "rdp", "py", "pyw",
        "sh", "bash", "command", "app", "pkg", "dmg", "run", "deb", "rpm", "appimage", "desktop"];
    let ext = path.extension().unwrap_or_default().to_string_lossy().to_ascii_lowercase();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if path.metadata().map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0).unwrap_or(false) {
            return true;
        }
    }
    LIST.contains(&ext.as_str())
}

pub fn open(path: &str, confirmed: bool) -> Result<(), String> {
    let p = Path::new(path);
    if !p.is_absolute() || !p.exists() {
        return Err(format!("{path} : introuvable"));
    }
    if !confirmed && is_program(p) && p.starts_with(temp_root()) {
        return Err("CONFIRM".into());
    }
    tauri_plugin_opener::open_path(p, None::<&str>).map_err(|e| format!("Aucun programme n’a pu ouvrir ce fichier ({e})."))
}

pub fn preview(archive: Option<&str>, path: &str, password: Option<String>, ctx: &Arc<Ctx>) -> Res<Value> {
    const TEXT: u64 = 200 * 1024;
    const IMAGE: u64 = 25 << 20;
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    let mime = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" | "jfif" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "svg" => "image/svg+xml",
        "avif" => "image/avif",
        _ => "",
    };
    let max = if mime.is_empty() { TEXT } else { IMAGE } + 1;
    let data = match archive {
        Some(a) => extract::read_entry(Path::new(a), path, password, max, ctx)?,
        None => {
            let mut v = Vec::new();
            std::fs::File::open(path).and_then(|f| f.take(max).read_to_end(&mut v)).map_err(|e| format!("{path} : {}", io_text(&e)))?;
            v
        }
    };
    let cut = data.len() as u64 == max;
    if !mime.is_empty() {
        use base64::Engine;
        return Ok(if cut { json!({ "kind": "none" }) } else { json!({ "kind": "image", "mime": mime, "data": base64::engine::general_purpose::STANDARD.encode(&data) }) });
    }
    Ok(match text(&data[..data.len().min(TEXT as usize)], cut) {
        Some(t) => json!({ "kind": "text", "text": t, "cut": cut }),
        None => json!({ "kind": "none" }),
    })
}

/// The text of a file, or None when it is not a text.
fn text(b: &[u8], cut: bool) -> Option<String> {
    let units = |f: fn([u8; 2]) -> u16| String::from_utf16_lossy(&b[2..].chunks_exact(2).map(|c| f([c[0], c[1]])).collect::<Vec<_>>());
    if b.starts_with(&[0xFF, 0xFE]) {
        return Some(units(u16::from_le_bytes));
    }
    if b.starts_with(&[0xFE, 0xFF]) {
        return Some(units(u16::from_be_bytes));
    }
    if b.iter().any(|c| *c < 9 || (14..32).contains(c) && *c != 27) {
        return None;
    }
    let b = b.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(b);
    match std::str::from_utf8(b) {
        Ok(s) => Some(s.into()),
        // Cut in the middle of a letter.
        Err(e) if cut && b.len() - e.valid_up_to() < 4 => Some(String::from_utf8_lossy(&b[..e.valid_up_to()]).to_string()),
        Err(_) => Some(b.iter().map(|c| *c as char).collect()),
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::*;
    use super::*;

    fn s(p: &Path) -> String {
        p.to_string_lossy().to_string()
    }

    #[test]
    fn list_resolve_search_and_properties() {
        let t = Tmp::new();
        let a = t.write("d/Été à la mer.txt", b"12345");
        t.write("d/sous/x.txt", b"1");
        let l = list(&s(&t.0.join("d"))).unwrap();
        assert_eq!(l["entries"].as_array().unwrap().len(), 2);
        assert!(list("relatif").is_err() && list(&s(&t.0.join("absent"))).is_err());
        assert_eq!(resolve(&format!("\"{}\"", t.0.display())).unwrap()["kind"], "dir");
        let r = resolve(&s(&a.join("dans").join("b.txt"))).unwrap();
        assert_eq!((r["kind"].as_str(), r["inner"].as_str()), (Some("file"), Some("dans/b.txt")));
        assert!(resolve(&s(&t.0.join("absent"))).is_err() && resolve("abc").is_err());
        let r = search(&s(&t.0), "MER ete", false, &Filter::default(), &ctx(vec![])).unwrap();
        assert_eq!(r["entries"][0]["name"], "Été à la mer.txt");
        let found = |f: Value| search(&s(&t.0), "", false, &serde_json::from_value(f).unwrap(), &ctx(vec![])).map(|r| r["entries"].as_array().unwrap().len());
        assert_eq!((found(json!({ "min": 2 })), found(json!({ "exts": ["txt"] })), found(json!({ "exts": ["png"] }))), (Ok(1), Ok(2), Ok(0)));
        assert_eq!((found(json!({ "after": 1 })), found(json!({ "after": 9e15 as i64 })), found(json!({})).is_err()), (Ok(2), Ok(0), true));
        let r = properties(&[s(&t.0.join("d"))], &ctx(vec![])).unwrap();
        assert_eq!((r["size"].as_u64(), r["files"].as_u64(), r["folders"].as_u64()), (Some(6), Some(2), Some(1)));
        assert!(places().as_array().unwrap().iter().any(|p| p["drive"] == true));
    }

    #[test]
    fn names_and_renames() {
        let t = Tmp::new();
        let (a, _b) = (t.write("a.txt", b"a"), t.write("b.txt", b"b"));
        assert!(mkdir(&s(&t.0), "nouveau").is_ok() && mkdir(&s(&t.0), "nouveau").is_err());
        assert!(mkdir(&s(&t.0), " ").is_err() && mkdir(&s(&t.0), "../x").is_err() && mkdir(&s(&t.0), "..").is_err());
        assert!(rename(&s(&a), "b.txt").is_err());
        assert_eq!(std::fs::read(t.0.join("b.txt")).unwrap(), b"b");
        let a = rename(&s(&a), "A.txt").unwrap();
        assert!(rename(&a, "c.txt").unwrap().ends_with("c.txt"));
        if cfg!(windows) {
            assert!(mkdir(&s(&t.0), "NUL").is_err() && mkdir(&s(&t.0), "a:b").is_err() && mkdir(&s(&t.0), "fin.").is_err());
        }
    }

    #[test]
    fn copy_and_move() {
        let t = Tmp::new();
        t.write("a/x.txt", b"x");
        t.write("a/s/y.txt", b"y");
        t.write("b/a/x.txt", b"old");
        std::fs::create_dir_all(t.0.join("c")).unwrap();
        let (a, b, c) = (s(&t.0.join("a")), s(&t.0.join("b")), s(&t.0.join("c")));
        // Copy, then paste again in the same place.
        let r = transfer(&[a.clone()], &c, false, &ctx(vec![])).unwrap();
        assert_eq!((r.done, r.errors.len()), (2, 0));
        transfer(&[s(&t.0.join("c/a"))], &c, false, &ctx(vec![])).unwrap();
        assert!(t.0.join("c/a (2)/s/y.txt").exists());
        // Merge: the folder is asked, then the file inside.
        let (x, log) = asked(vec![json!({ "choice": "replace" }), json!({ "choice": "skip" })]);
        let r = transfer(&[a.clone()], &b, true, &x).unwrap();
        assert_eq!((r.skipped, log.lock().unwrap().len()), (1, 2));
        assert_eq!(std::fs::read(t.0.join("b/a/x.txt")).unwrap(), b"old");
        // What was skipped is still at its first place.
        assert!(t.0.join("a/x.txt").exists() && !t.0.join("a/s").exists() && t.0.join("b/a/s/y.txt").exists());
        assert_eq!(transfer(&[b.clone()], &s(&t.0.join("b/a")), false, &ctx(vec![])).unwrap().errors.len(), 1);
        let r = transfer(&[s(&t.0.join("a/x.txt"))], &c, true, &ctx(vec![])).unwrap();
        assert!(r.done == 1 && !t.0.join("a/x.txt").exists());
    }

    /// Checked without calling the real deletion: a mistake here must not cost a disk.
    #[test]
    fn disks_and_system_folders_are_never_deleted() {
        let home = dirs::home_dir().unwrap();
        let mut no = vec![home.clone(), home.parent().unwrap().to_path_buf(), home.join("x").join(".."), PathBuf::from("relatif"), PathBuf::new()];
        no.extend(if cfg!(windows) { ["C:\\", "c:\\windows", "\\\\?\\C:\\", "C:\\x\\.."] } else { ["/", "/usr", "/usr/bin", "/x/.."] }.map(PathBuf::from));
        for p in no {
            assert!(!may_delete(&p), "{}", p.display());
        }
        assert!(may_delete(&home.join("x.txt")));
    }

    #[test]
    fn delete_for_good_only_what_was_asked() {
        let t = Tmp::new();
        t.write("a/x.txt", b"x");
        let b = t.write("b.txt", b"x");
        assert!(may_delete(&t.0.join("a")));
        let r = delete(&[s(&t.0.join("a")), s(&t.0.join("absent"))], true).unwrap();
        assert_eq!((r["deleted"].as_u64(), r["errors"].as_array().unwrap().len()), (Some(1), 1));
        assert!(b.exists() && !t.0.join("a").exists());
    }

    #[test]
    fn previews_and_programs() {
        let t = Tmp::new();
        let p = |n: &str, d: &[u8]| preview(None, &s(&t.write(n, d)), None, &ctx(vec![])).unwrap();
        assert_eq!(p("a.txt", "é".as_bytes())["text"], "é");
        assert_eq!(p("b.txt", b"\xe9")["text"], "é");
        assert_eq!(p("c.txt", b"\xff\xfea\0")["text"], "a");
        assert_eq!(p("d.bin", b"\0\x01")["kind"], "none");
        assert_eq!(p("e.png", b"abc")["mime"], "image/png");
        let long = "é".repeat(150_000);
        let r = p("f.txt", long.as_bytes());
        assert!(r["cut"] == true && r["text"].as_str().unwrap().chars().all(|c| c == 'é'));
        assert!(is_program(Path::new("x.EXE")) && is_program(Path::new("x.lnk")) && !is_program(Path::new("x.pdf")));
        assert_eq!(size_text(1536), "1,5 Ko");
    }

    #[cfg(windows)]
    #[test]
    fn long_paths_for_windows() {
        let w = |s: &str| String::from_utf16_lossy(&wide(Path::new(s))).trim_end_matches('\0').to_string();
        assert_eq!(w("C:\\a\\b"), "\\\\?\\C:\\a\\b");
        assert_eq!(w("\\\\srv\\part\\b"), "\\\\?\\UNC\\srv\\part\\b");
        assert_eq!(w("\\\\?\\C:\\a"), "\\\\?\\C:\\a");
    }
}
