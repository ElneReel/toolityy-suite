//! Folders synchronised with OneDrive and the like. The snapshot cannot read their
//! online-only files, and one of them stops the whole capture: these folders are
//! left out of the image, and the files really present on this PC are copied
//! beside it. An online-only file is never read, so nothing is downloaded.

use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs::{self, File, Metadata, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LeftOut {
    pub path: String,
    pub reason: String,
    pub size: u64,
}

fn left(path: &Path, reason: impl Into<String>, size: u64) -> LeftOut {
    LeftOut { path: path.to_string_lossy().into(), reason: reason.into(), size }
}

pub struct Local {
    pub path: PathBuf,
    /// Place under the root of the disk.
    pub rel: PathBuf,
    pub size: u64,
}

#[derive(Default)]
pub struct Scan {
    pub files: Vec<Local>,
    pub bytes: u64,
    pub left: Vec<LeftOut>,
}

/// The content is only on the Internet: reading it would download it.
#[cfg(windows)]
pub fn online_only(m: &Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    // OFFLINE | RECALL_ON_OPEN | RECALL_ON_DATA_ACCESS
    m.file_attributes() & (0x1000 | 0x4_0000 | 0x40_0000) != 0
}
#[cfg(not(windows))]
pub fn online_only(_: &Metadata) -> bool {
    false
}

/// Folders that Windows itself knows as synchronised.
#[cfg(windows)]
fn registered() -> Vec<String> {
    use winreg::{enums::HKEY_LOCAL_MACHINE, RegKey};
    let Ok(k) = RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey("SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\SyncRootManager") else { return Vec::new() };
    let mut out = Vec::new();
    for id in k.enum_keys().flatten() {
        if let Ok(u) = k.open_subkey(format!("{id}\\UserSyncRoots")) {
            out.extend(u.enum_values().flatten().filter_map(|(n, _)| u.get_value::<String, _>(&n).ok()));
        }
    }
    out
}
#[cfg(not(windows))]
fn registered() -> Vec<String> {
    Vec::new()
}

/// Synchronised folders of the disk `root`, relative to it.
pub fn roots(root: &Path) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for user in super::real_subdirs(&root.join("Users")) {
        // Not `real_subdirs`: Windows may show a synchronised folder as a link.
        for d in fs::read_dir(root.join("Users").join(&user)).into_iter().flatten().flatten() {
            let name = d.file_name().to_string_lossy().to_string();
            if (name == "OneDrive" || name.starts_with("OneDrive - ")) && d.path().is_dir() {
                out.push(format!("Users\\{user}\\{name}"));
            }
        }
    }
    let base = root.to_string_lossy().trim_end_matches(['\\', '/']).to_lowercase() + "\\";
    for p in registered() {
        let p = p.trim_end_matches('\\');
        if !p.to_lowercase().starts_with(&base) || !Path::new(p).is_dir() {
            continue;
        }
        let Some(rel) = p.get(base.len()..) else { continue };
        // Never the disk, "Users" or a whole session.
        let parts: Vec<String> = rel.split('\\').map(str::to_lowercase).collect();
        if rel.is_empty() || parts[0] == "windows" || (parts[0] == "users" && parts.len() < 3) {
            continue;
        }
        out.push(rel.into());
    }
    out.sort_by_key(|s| s.to_lowercase());
    let mut kept: Vec<String> = Vec::new();
    for r in out {
        let low = r.to_lowercase();
        if !kept.iter().any(|k| low == k.to_lowercase() || low.starts_with(&(k.to_lowercase() + "\\"))) {
            kept.push(r);
        }
    }
    kept
}

/// Lists what can be copied without the Internet, and what cannot.
pub fn scan(root: &Path, rel: &str, out: &mut Scan) {
    let rel: PathBuf = rel.split('\\').collect();
    folder(&root.join(&rel), &rel, out);
}

fn folder(dir: &Path, rel: &Path, out: &mut Scan) {
    let list = match fs::symlink_metadata(dir) {
        Ok(m) if online_only(&m) => return out.left.push(left(dir, "dossier en ligne seulement", 0)),
        _ => fs::read_dir(dir),
    };
    let Ok(list) = list else { return out.left.push(left(dir, "accès refusé", 0)) };
    for e in list.flatten() {
        let (p, r) = (e.path(), rel.join(e.file_name()));
        match fs::symlink_metadata(&p) {
            Err(_) => out.left.push(left(&p, "accès refusé", 0)),
            Ok(m) if m.is_symlink() => out.left.push(left(&p, "raccourci vers un autre endroit", 0)),
            Ok(m) if m.is_dir() => folder(&p, &r, out),
            Ok(m) if online_only(&m) => out.left.push(left(&p, "en ligne seulement", m.len())),
            Ok(m) => {
                out.bytes += m.len();
                out.files.push(Local { path: p, rel: r, size: m.len() });
            }
        }
    }
}

fn open(p: &Path) -> io::Result<File> {
    let mut o = OpenOptions::new();
    o.read(true);
    #[cfg(windows)]
    std::os::windows::fs::OpenOptionsExt::custom_flags(&mut o, 0x0010_0000); // FILE_FLAG_OPEN_NO_RECALL
    o.open(p)
}

fn sum(p: &Path) -> io::Result<[u8; 32]> {
    let (mut f, mut h, mut b) = (File::open(p)?, Sha256::new(), vec![0u8; 1 << 20]);
    loop {
        match f.read(&mut b)? {
            0 => return Ok(h.finalize().into()),
            n => h.update(&b[..n]),
        }
    }
}

enum Stop {
    /// Only this file is concerned.
    File(String),
    All(String),
}

impl From<io::Error> for Stop {
    fn from(e: io::Error) -> Stop {
        if e.kind() == io::ErrorKind::StorageFull { Stop::All("Le disque de destination est plein.".into()) } else { Stop::File(e.to_string()) }
    }
}

type Tick<'a> = &'a mut dyn FnMut(u64, &Path) -> Result<(), String>;

fn copy_one(f: &Local, to: &Path, done: &mut u64, buf: &mut [u8], tick: Tick) -> Result<(), Stop> {
    fs::create_dir_all(to.parent().unwrap_or(to))?;
    let mut a = open(&f.path)?;
    let m = a.metadata()?;
    if online_only(&m) {
        return Err(Stop::File("passé en ligne seulement pendant la copie".into()));
    }
    let mut b = OpenOptions::new().write(true).create_new(true).open(to)?;
    let mut h = Sha256::new();
    loop {
        tick(*done, &f.path).map_err(Stop::All)?;
        let n = a.read(buf)?;
        if n == 0 {
            break;
        }
        b.write_all(&buf[..n])?;
        h.update(&buf[..n]);
        *done += n as u64;
    }
    if let Ok(t) = m.modified() {
        let _ = b.set_modified(t);
    }
    b.sync_all()?;
    drop(b);
    let want: [u8; 32] = h.finalize().into();
    if sum(to)? == want { Ok(()) } else { Err(Stop::File("la copie relue est différente".into())) }
}

/// Copies the files under `dest`, then reads each copy again. Returns those that failed.
pub fn copy(files: &[Local], dest: &Path, tick: Tick) -> Result<Vec<LeftOut>, String> {
    let (mut failed, mut done, mut buf) = (Vec::new(), 0u64, vec![0u8; 1 << 20]);
    for f in files {
        let to = dest.join(&f.rel);
        match copy_one(f, &to, &mut done, &mut buf, tick) {
            Ok(()) => {}
            Err(Stop::File(reason)) => {
                let _ = fs::remove_file(&to);
                failed.push(left(&f.path, reason, f.size));
            }
            Err(Stop::All(e)) => return Err(e),
        }
    }
    Ok(failed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_files_are_copied_and_the_others_are_named() {
        let t = std::env::temp_dir().join(format!("toolityy_cloud_{:08x}", rand::random::<u32>()));
        let root = t.join("disque");
        let desk = root.join("Users").join("Zoé").join("OneDrive - École").join("Bureau");
        fs::create_dir_all(&desk).unwrap();
        fs::write(desk.join("devoir.txt"), b"bonjour").unwrap();
        fs::write(desk.join("en ligne.txt"), b"12345").unwrap();
        // Same mark as a file that stayed on the Internet.
        #[cfg(windows)]
        assert!(std::process::Command::new("attrib").arg("+O").arg(desk.join("en ligne.txt")).status().unwrap().success());
        assert_eq!(roots(&root), ["Users\\Zoé\\OneDrive - École"]);
        let mut s = Scan::default();
        scan(&root, &roots(&root)[0], &mut s);
        #[cfg(windows)]
        {
            assert_eq!((s.files.len(), s.bytes, s.left.len()), (1, 7, 1));
            assert!(s.left[0].path.ends_with("en ligne.txt") && s.left[0].reason == "en ligne seulement" && s.left[0].size == 5);
        }
        let out = t.join("copie");
        s.files.push(Local { path: desk.join("absent"), rel: "absent".into(), size: 1 });
        let failed = copy(&s.files, &out, &mut |_, _| Ok(())).unwrap();
        assert_eq!(failed.len(), 1);
        assert_eq!(fs::read(out.join("Users/Zoé/OneDrive - École/Bureau/devoir.txt")).unwrap(), b"bonjour");
        assert!(copy(&s.files, &t.join("autre"), &mut |_, _| Err("stop".into())).is_err());
        let _ = fs::remove_dir_all(&t);
    }
}
