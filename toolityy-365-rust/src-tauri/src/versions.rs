//! Previous versions of the documents saved by the suite. Before a document is
//! overwritten, its current content is copied in the application folder.
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

const EXTENSIONS: [&str; 16] = [
    "docx", "docm", "xlsx", "xlsm", "pptx", "pptm", "pdf", "html", "htm", "md", "txt", "csv", "rtf", "json", "odt", "ods",
];
const MAX_PER_FILE: usize = 20;
const MAX_FILE: u64 = 200 * 1024 * 1024;
const MAX_TOTAL: u64 = 2 * 1024 * 1024 * 1024;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Version {
    pub id: String,
    pub path: String,
    pub name: String,
    pub saved_at: u64,
    pub size: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionList {
    pub enabled: bool,
    pub total: u64,
    pub versions: Vec<Version>,
}

fn root() -> PathBuf {
    crate::store::get_appdata_root().join("versions")
}

fn folder(root: &Path, path: &Path) -> PathBuf {
    let full = std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf());
    let mut key = full.to_string_lossy().to_string();
    if cfg!(windows) {
        key = key.replace('/', "\\").to_lowercase();
    }
    let hash = Sha256::digest(key.as_bytes());
    root.join(hash.iter().take(12).map(|b| format!("{b:02x}")).collect::<String>())
}

/// Copies the current content of a document about to be overwritten. Never
/// prevents the save: a failure here is only written in the log.
pub fn keep_before_write(path: &Path, new: &[u8]) {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    if !EXTENSIONS.contains(&ext.as_str()) || !path.is_file() {
        return;
    }
    let app = crate::store::get_appdata_root();
    if path.starts_with(&app) || app.join("versions").join("off").exists() {
        return;
    }
    if let Err(e) = keep_in(&app.join("versions"), path, &ext, new) {
        eprintln!("Version précédente non gardée : {e}");
    }
}

fn keep_in(root: &Path, path: &Path, ext: &str, new: &[u8]) -> std::io::Result<()> {
    let meta = fs::metadata(path)?;
    if meta.len() == 0 || meta.len() > MAX_FILE {
        return Ok(());
    }
    let old = fs::read(path)?;
    if old == new {
        return Ok(());
    }
    let dir = folder(root, path);
    fs::create_dir_all(&dir)?;
    let full = std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf());
    fs::write(dir.join("path"), full.to_string_lossy().as_bytes())?;
    let mut when = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    while dir.join(format!("{when}.{ext}")).exists() {
        when += 1;
    }
    let part = dir.join("part");
    fs::write(&part, &old)?;
    fs::rename(&part, dir.join(format!("{when}.{ext}")))?;
    for v in read_folder(&dir).into_iter().skip(MAX_PER_FILE) {
        let _ = fs::remove_file(root.join(&v.id));
    }
    // The oldest versions of all documents go first when the folder is too big.
    let mut all = list_in(root);
    let mut total: u64 = all.iter().map(|v| v.size).sum();
    while total > MAX_TOTAL && all.len() > 1 {
        let v = all.pop().unwrap();
        total -= v.size;
        let _ = fs::remove_file(root.join(&v.id));
    }
    Ok(())
}

/// Versions of one document, the newest first.
fn read_folder(dir: &Path) -> Vec<Version> {
    let Ok(path) = fs::read_to_string(dir.join("path")) else { return Vec::new() };
    let name = Path::new(&path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let group = dir.file_name().unwrap_or_default().to_string_lossy().to_string();
    let mut out: Vec<Version> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let file = e.file_name().to_string_lossy().to_string();
            let saved_at = file.split_once('.')?.0.parse().ok()?;
            let size = e.metadata().ok()?.len();
            Some(Version { id: format!("{group}/{file}"), path: path.clone(), name: name.clone(), saved_at, size })
        })
        .collect();
    out.sort_by(|a, b| b.saved_at.cmp(&a.saved_at));
    out
}

fn list_in(root: &Path) -> Vec<Version> {
    let mut out: Vec<Version> =
        fs::read_dir(root).into_iter().flatten().flatten().filter(|e| e.path().is_dir()).flat_map(|e| read_folder(&e.path())).collect();
    out.sort_by(|a, b| b.saved_at.cmp(&a.saved_at));
    out
}

/// The interface sends an id back: it must stay inside the folder.
fn file_of(root: &Path, id: &str) -> Result<PathBuf, String> {
    let ok = id.split_once('/').is_some_and(|(dir, file)| {
        dir.len() == 24
            && dir.chars().all(|c| c.is_ascii_hexdigit())
            && file.split_once('.').is_some_and(|(n, e)| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()) && EXTENSIONS.contains(&e))
    });
    let p = root.join(id);
    if ok && p.is_file() { Ok(p) } else { Err("Cette version n’existe plus.".into()) }
}

/// Forgets the versions of a file, or of a whole folder, that the user shreds.
pub fn forget(path: &Path) {
    forget_in(&root(), path);
}

fn forget_in(root: &Path, path: &Path) {
    let full = std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf());
    let norm = |p: &Path| if cfg!(windows) { PathBuf::from(p.to_string_lossy().replace('/', "\\").to_lowercase()) } else { p.to_path_buf() };
    let target = norm(&full);
    for e in fs::read_dir(root).into_iter().flatten().flatten() {
        let Ok(p) = fs::read_to_string(e.path().join("path")) else { continue };
        if norm(Path::new(&p)).starts_with(&target) {
            for f in fs::read_dir(e.path()).into_iter().flatten().flatten() {
                // Overwritten first, as the shredder does for the file itself.
                if let Ok(m) = f.metadata() {
                    if m.len() <= MAX_FILE {
                        let _ = fs::write(f.path(), vec![0u8; m.len() as usize]);
                    }
                }
            }
            let _ = fs::remove_dir_all(e.path());
        }
    }
}

#[tauri::command]
pub async fn versions_list() -> Result<VersionList, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let versions = list_in(&root());
        VersionList { enabled: !root().join("off").exists(), total: versions.iter().map(|v| v.size).sum(), versions }
    })
    .await
    .map_err(|e| e.to_string())
}

/// Puts a version back in place (the present content becomes a version too),
/// or writes it in `dest`.
#[tauri::command]
pub async fn versions_restore(id: String, dest: Option<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let file = file_of(&root(), &id)?;
        let bytes = fs::read(&file).map_err(|e| format!("Version illisible : {e}"))?;
        let target = match dest {
            Some(d) => PathBuf::from(d),
            None => PathBuf::from(fs::read_to_string(file.with_file_name("path")).map_err(|e| e.to_string())?),
        };
        if !target.parent().is_some_and(|p| p.is_dir()) {
            return Err("Le dossier d’origine n’existe plus : enregistrez plutôt une copie.".into());
        }
        crate::store::write_atomic(&target, &bytes)?;
        Ok(target.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn versions_set_enabled(enabled: bool) -> Result<(), String> {
    let off = root().join("off");
    if enabled {
        if off.exists() { fs::remove_file(off).map_err(|e| e.to_string())?; }
        return Ok(());
    }
    fs::create_dir_all(root()).and_then(|_| fs::write(off, b"")).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn versions_clear() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(|| {
        for e in fs::read_dir(root()).into_iter().flatten().flatten().filter(|e| e.path().is_dir()) {
            fs::remove_dir_all(e.path()).map_err(|e| e.to_string())?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_are_kept_limited_and_forgotten() {
        let d = std::env::temp_dir().join(format!("t365-versions-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        let (root, doc) = (d.join("versions"), d.join("docs").join("a.docx"));
        fs::create_dir_all(doc.parent().unwrap()).unwrap();
        for i in 0..25 {
            fs::write(&doc, format!("v{i}")).unwrap();
            keep_in(&root, &doc, "docx", format!("v{}", i + 1).as_bytes()).unwrap();
        }
        let all = list_in(&root);
        assert_eq!(all.len(), MAX_PER_FILE);
        assert_eq!(all[0].name, "a.docx");
        assert_eq!(fs::read(file_of(&root, &all[0].id).unwrap()).unwrap(), b"v24");
        // Saving the same content again keeps nothing.
        keep_in(&root, &doc, "docx", b"v24").unwrap();
        assert_eq!(list_in(&root)[0].id, all[0].id);
        assert!(file_of(&root, "../../secret.docx").is_err());
        assert!(file_of(&root, &format!("{}/../path", "a".repeat(24))).is_err());
        forget_in(&root, doc.parent().unwrap());
        assert!(list_in(&root).is_empty());
        fs::remove_dir_all(&d).unwrap();
    }
}
