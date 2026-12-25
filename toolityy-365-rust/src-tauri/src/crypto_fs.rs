use crate::store;
use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use flate2::read::GzDecoder;
use md5::Md5;
use native_tls::TlsConnector;
use rand::RngCore;
use rayon::prelude::*;
use scrypt::{scrypt, Params as ScryptParams};
use serde::{Deserialize, Serialize};
use sha1::Sha1;
use sha2::{Digest, Sha256, Sha512};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::process::Command;
use std::time::Duration;
use sysinfo::{Disks, Pid, System};
use walkdir::WalkDir;

const MAGIC: &[u8; 4] = b"T365";

/// Shortest password accepted for a new protected file.
pub const MIN_FILE_PASSWORD: usize = 8;
const CHUNK: usize = 1 << 20;
const TAG: usize = 16;
/// Version 2 header: magic, version, log2(N) of scrypt, salt, nonce prefix.
const HEADER_V2: usize = 4 + 1 + 1 + 16 + 7;

fn derive_key(password: &str, salt: &[u8], log_n: u8) -> Result<[u8; 32], String> {
    let params = ScryptParams::new(log_n, 8, 1, 32).map_err(|e| e.to_string())?;
    let mut key = [0u8; 32];
    scrypt(password.as_bytes(), salt, &params, &mut key).map_err(|e| e.to_string())?;
    Ok(key)
}

fn read_full(r: &mut impl Read, buf: &mut [u8]) -> std::io::Result<usize> {
    let mut n = 0;
    while n < buf.len() {
        match r.read(&mut buf[n..]) {
            Ok(0) => break,
            Ok(k) => n += k,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }
    Ok(n)
}

/// Chunk number and "last chunk" mark are part of the nonce, so chunks cannot
/// be reordered and a cut file is refused.
fn chunk_nonce(prefix: &[u8], index: u32, last: bool) -> [u8; 12] {
    let mut n = [0u8; 12];
    n[..7].copy_from_slice(prefix);
    n[7..11].copy_from_slice(&index.to_be_bytes());
    n[11] = last as u8;
    n
}

pub fn encrypt_stream(r: &mut impl Read, w: &mut impl Write, password: &str) -> Result<(), String> {
    if password.chars().count() < MIN_FILE_PASSWORD {
        return Err(format!("Mot de passe trop court (minimum {} caractères).", MIN_FILE_PASSWORD));
    }
    let mut header = Vec::with_capacity(HEADER_V2);
    header.extend_from_slice(MAGIC);
    header.extend_from_slice(&[2u8, 15]);
    let mut random = [0u8; 23];
    rand::thread_rng().fill_bytes(&mut random);
    header.extend_from_slice(&random);
    let key = derive_key(password, &header[6..22], header[5])?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
    let write_err = |e: std::io::Error| format!("Écriture impossible : {}", e);
    let read_err = |e: std::io::Error| format!("Lecture impossible : {}", e);
    w.write_all(&header).map_err(write_err)?;

    let (mut cur, mut next) = (vec![0u8; CHUNK], vec![0u8; CHUNK]);
    let mut n = read_full(r, &mut cur).map_err(read_err)?;
    let mut index = 0u32;
    loop {
        let m = read_full(r, &mut next).map_err(read_err)?;
        let nonce = chunk_nonce(&header[22..29], index, m == 0);
        let ct = cipher
            .encrypt(Nonce::from_slice(&nonce), Payload { msg: &cur[..n], aad: &header })
            .map_err(|_| "Échec de la protection du fichier.".to_string())?;
        w.write_all(&ct).map_err(write_err)?;
        if m == 0 {
            return w.flush().map_err(write_err);
        }
        std::mem::swap(&mut cur, &mut next);
        n = m;
        index = index.checked_add(1).ok_or("Fichier trop volumineux.")?;
    }
}

const BAD_FILE: &str = "Fichier protégé invalide ou endommagé.";
const BAD_PASSWORD: &str = "Mot de passe incorrect ou fichier modifié.";

pub fn decrypt_stream(r: &mut impl Read, w: &mut impl Write, password: &str) -> Result<u64, String> {
    let write_err = |e: std::io::Error| format!("Écriture impossible : {}", e);
    let read_err = |e: std::io::Error| format!("Lecture impossible : {}", e);
    let mut head = [0u8; 5];
    if read_full(r, &mut head).map_err(read_err)? < 5 || &head[..4] != MAGIC {
        return Err(BAD_FILE.into());
    }
    if head[4] == 1 {
        // Files protected up to 1.0.34: a single block held in memory.
        let mut data = Vec::new();
        r.read_to_end(&mut data).map_err(read_err)?;
        if data.len() < 28 + TAG {
            return Err(BAD_FILE.into());
        }
        let key = derive_key(password, &data[..16], 14)?;
        let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
        let plain = cipher
            .decrypt(Nonce::from_slice(&data[16..28]), &data[28..])
            .map_err(|_| BAD_PASSWORD.to_string())?;
        w.write_all(&plain).map_err(write_err)?;
        w.flush().map_err(write_err)?;
        return Ok(plain.len() as u64);
    }
    if head[4] != 2 {
        return Err("Ce fichier a été protégé par une version plus récente de Toolityy.".into());
    }
    let mut header = head.to_vec();
    header.resize(HEADER_V2, 0);
    if read_full(r, &mut header[5..]).map_err(read_err)? < HEADER_V2 - 5 || !(10..=20).contains(&header[5]) {
        return Err(BAD_FILE.into());
    }
    let key = derive_key(password, &header[6..22], header[5])?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
    let (mut cur, mut next) = (vec![0u8; CHUNK + TAG], vec![0u8; CHUNK + TAG]);
    let mut n = read_full(r, &mut cur).map_err(read_err)?;
    let (mut index, mut total) = (0u32, 0u64);
    loop {
        let m = read_full(r, &mut next).map_err(read_err)?;
        let nonce = chunk_nonce(&header[22..29], index, m == 0);
        let plain = cipher
            .decrypt(Nonce::from_slice(&nonce), Payload { msg: &cur[..n], aad: &header })
            .map_err(|_| if index == 0 { BAD_PASSWORD } else { BAD_FILE }.to_string())?;
        w.write_all(&plain).map_err(write_err)?;
        total += plain.len() as u64;
        if m == 0 {
            w.flush().map_err(write_err)?;
            return Ok(total);
        }
        std::mem::swap(&mut cur, &mut next);
        n = m;
        index = index.checked_add(1).ok_or(BAD_FILE)?;
    }
}

/// Writes next to `output` and puts the file in place only once `fill` has
/// succeeded: a failure never leaves half a file nor destroys an existing one.
fn write_then_rename<T>(output: &Path, fill: impl FnOnce(&mut File, &Path) -> Result<T, String>) -> Result<T, String> {
    let name = output.file_name().ok_or("Nom de fichier invalide.")?.to_string_lossy().to_string();
    let tmp = output.with_file_name(format!("{}.{:08x}.part", name, rand::random::<u32>()));
    let res = (|| {
        let mut f = File::create(&tmp).map_err(|e| format!("Création impossible : {}", e))?;
        let out = fill(&mut f, &tmp)?;
        f.sync_all().map_err(|e| format!("Écriture impossible : {}", e))?;
        drop(f);
        fs::rename(&tmp, output).map_err(|e| format!("Écriture impossible : {}", e))?;
        Ok(out)
    })();
    if res.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    res
}

fn refuse_same_file(a: &str, b: &str) -> Result<(), String> {
    match (fs::canonicalize(a), fs::canonicalize(b)) {
        (Ok(x), Ok(y)) if x == y => Err("Choisissez un autre nom que celui du fichier d’origine.".into()),
        _ => Ok(()),
    }
}

pub fn encrypt_disk_file(input_path: &str, output_path: &str, password: &str) -> Result<u64, String> {
    refuse_same_file(input_path, output_path)?;
    let mut input = File::open(input_path).map_err(|e| format!("Lecture impossible : {}", e))?;
    write_then_rename(Path::new(output_path), |out, tmp| {
        encrypt_stream(&mut input, out, password)?;
        // The user may delete the original next: prove that the copy opens.
        let mut check = File::open(tmp).map_err(|e| e.to_string())?;
        decrypt_stream(&mut check, &mut std::io::sink(), password)
            .map_err(|e| format!("Vérification du fichier protégé impossible : {}", e))?;
        Ok(())
    })?;
    Ok(fs::metadata(output_path).map(|m| m.len()).unwrap_or(0))
}

pub fn decrypt_disk_file(input_path: &str, output_path: &str, password: &str) -> Result<u64, String> {
    refuse_same_file(input_path, output_path)?;
    let mut input = File::open(input_path).map_err(|e| format!("Lecture impossible : {}", e))?;
    write_then_rename(Path::new(output_path), |out, _| decrypt_stream(&mut input, out, password))
}

// =========================================================================
// PROTECTED LOCATIONS
// =========================================================================
/// Lower-case path components without drive or `\\?\` prefix.
fn path_parts(p: &Path) -> Vec<String> {
    p.components()
        .filter_map(|c| match c {
            std::path::Component::Normal(s) => Some(s.to_string_lossy().to_lowercase()),
            _ => None,
        })
        .collect()
}

/// Folders of the operating system and of installed programs, on any drive.
pub fn is_system_path(p: &Path) -> bool {
    let parts = path_parts(p);
    let Some(first) = parts.first() else { return false };
    if cfg!(target_os = "windows") {
        matches!(
            first.as_str(),
            "windows" | "windows.old" | "program files" | "program files (x86)" | "programdata" | "recovery"
                | "boot" | "efi" | "$recycle.bin" | "system volume information"
        )
    } else {
        matches!(
            first.as_str(),
            "usr" | "bin" | "sbin" | "etc" | "lib" | "lib64" | "boot" | "proc" | "sys" | "dev" | "system" | "library" | "applications"
        )
    }
}

/// Places where identical files are normal and needed (programs, caches, repositories).
fn duplicates_are_normal(p: &Path) -> bool {
    is_system_path(p)
        || path_parts(p).iter().any(|s| matches!(s.as_str(), "appdata" | ".git" | ".svn" | "node_modules" | "$recycle.bin"))
}

/// File kept online only: reading it would download it.
fn is_cloud_only(meta: &fs::Metadata) -> bool {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::fs::MetadataExt;
        // OFFLINE | RECALL_ON_OPEN | RECALL_ON_DATA_ACCESS
        meta.file_attributes() & (0x1000 | 0x40000 | 0x400000) != 0
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = meta;
        false
    }
}

#[derive(Debug, Serialize)]
pub struct HashResult {
    pub path: String,
    pub name: String,
    pub size: u64,
    pub hashes: HashMap<String, String>,
}

pub fn hash_disk_file(file_path: &str) -> Result<HashResult, String> {
    let meta = fs::metadata(file_path).map_err(|e| e.to_string())?;
    let mut file = File::open(file_path).map_err(|e| e.to_string())?;
    let mut h_md5 = Md5::new();
    let mut h_sha1 = Sha1::new();
    let mut h_sha256 = Sha256::new();
    let mut h_sha512 = Sha512::new();

    let mut buf = [0u8; 65536];
    loop {
        let n = file.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 { break; }
        h_md5.update(&buf[..n]);
        h_sha1.update(&buf[..n]);
        h_sha256.update(&buf[..n]);
        h_sha512.update(&buf[..n]);
    }

    let mut hashes = HashMap::new();
    hashes.insert("md5".into(), hex::encode(h_md5.finalize()));
    hashes.insert("sha1".into(), hex::encode(h_sha1.finalize()));
    hashes.insert("sha256".into(), hex::encode(h_sha256.finalize()));
    hashes.insert("sha512".into(), hex::encode(h_sha512.finalize()));

    Ok(HashResult {
        path: file_path.into(),
        name: Path::new(file_path).file_name().and_then(|s| s.to_str()).unwrap_or("").into(),
        size: meta.len(),
        hashes,
    })
}

fn quick_sha256(p: &Path) -> Option<String> {
    let mut f = File::open(p).ok()?;
    let mut h = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = f.read(&mut buf).ok()?;
        if n == 0 { break; }
        h.update(&buf[..n]);
    }
    Some(hex::encode(h.finalize()))
}

/// Span hashed at each end of a file by the partial (sampling) hash below.
const PARTIAL_SPAN: u64 = 64 * 1024;

/// Sampling hash used as a cheap pre-filter for duplicate detection: hashes
/// only the first and last PARTIAL_SPAN bytes (plus the file size). Files of
/// at most 2 * PARTIAL_SPAN are hashed in full, so for them this value is a
/// complete content hash. Reading ~128 KB instead of whole multi-GB files
/// makes the duplicate scan orders of magnitude faster on media folders.
fn partial_sha256(p: &Path, size: u64) -> Option<String> {
    let mut f = File::open(p).ok()?;
    let mut h = Sha256::new();
    h.update(size.to_le_bytes());
    let mut buf = [0u8; 65536];
    if size <= PARTIAL_SPAN * 2 {
        loop {
            let n = f.read(&mut buf).ok()?;
            if n == 0 { break; }
            h.update(&buf[..n]);
        }
    } else {
        let mut left = PARTIAL_SPAN as usize;
        while left > 0 {
            let want = left.min(buf.len());
            let n = f.read(&mut buf[..want]).ok()?;
            if n == 0 { break; }
            h.update(&buf[..n]);
            left -= n;
        }
        f.seek(SeekFrom::Start(size - PARTIAL_SPAN)).ok()?;
        let mut left = PARTIAL_SPAN as usize;
        while left > 0 {
            let want = left.min(buf.len());
            let n = f.read(&mut buf[..want]).ok()?;
            if n == 0 { break; }
            h.update(&buf[..n]);
            left -= n;
        }
    }
    Some(hex::encode(h.finalize()))
}

#[derive(Debug, Clone, Serialize)]
pub struct DupFileItem {
    pub path: String,
    pub name: String,
    pub size: u64,
}

#[derive(Debug, Serialize)]
pub struct DupGroup {
    pub hash: String,
    pub size: u64,
    pub files: Vec<DupFileItem>,
}

#[derive(Debug, Serialize)]
pub struct DupScanResult {
    #[serde(rename = "folderPath")]
    pub folder_path: String,
    #[serde(rename = "scannedFiles")]
    pub scanned_files: usize,
    #[serde(rename = "totalBytes")]
    pub total_bytes: u64,
    #[serde(rename = "reclaimableBytes")]
    pub reclaimable_bytes: u64,
    pub groups: Vec<DupGroup>,
    #[serde(rename = "elapsedMs")]
    pub elapsed_ms: u128,
    /// The file limit was reached: the result is partial.
    pub truncated: bool,
    #[serde(rename = "skippedFolders")]
    pub skipped_folders: usize,
    #[serde(rename = "cloudOnlyFiles")]
    pub cloud_only_files: usize,
}

const DUP_MAX_FILES: usize = 500_000;

pub fn scan_duplicates_rayon(folder_path: &str, recursive: bool) -> Result<DupScanResult, String> {
    if !Path::new(folder_path).is_dir() {
        return Err("Le dossier sélectionné n’existe pas.".into());
    }
    if duplicates_are_normal(Path::new(folder_path)) {
        return Err("Dans les dossiers de Windows et des programmes, les fichiers identiques sont normaux : les supprimer casserait des logiciels.".into());
    }
    scan_duplicates_limited(folder_path, recursive, DUP_MAX_FILES)
}

fn scan_duplicates_limited(folder_path: &str, recursive: bool, max_files: usize) -> Result<DupScanResult, String> {
    let (mut truncated, mut skipped_folders, mut cloud_only_files) = (false, 0usize, 0usize);
    let t0 = std::time::Instant::now();
    let mut by_size: HashMap<u64, Vec<DupFileItem>> = HashMap::new();
    let mut scanned_files = 0usize;
    let mut total_bytes = 0u64;

    let walker = if recursive { WalkDir::new(folder_path) } else { WalkDir::new(folder_path).max_depth(1) };
    let walker = walker.into_iter().filter_entry(|e| {
        let skip = e.depth() > 0 && e.file_type().is_dir() && duplicates_are_normal(e.path());
        skipped_folders += skip as usize;
        !skip
    });
    for entry in walker.filter_map(|e| e.ok()) {
        if !entry.file_type().is_file() { continue; }
        if scanned_files >= max_files {
            truncated = true;
            break;
        }
        let p = entry.path();
        if let Ok(meta) = entry.metadata() {
            let sz = meta.len();
            if is_cloud_only(&meta) {
                cloud_only_files += 1;
                continue;
            }
            scanned_files += 1;
            total_bytes += sz;
            if sz == 0 { continue; }
            by_size.entry(sz).or_default().push(DupFileItem {
                path: p.to_string_lossy().to_string(),
                name: entry.file_name().to_string_lossy().to_string(),
                size: sz,
            });
        }
    }

    let candidates: Vec<DupFileItem> = by_size.into_values().filter(|v| v.len() >= 2).flatten().collect();
    // Stage 2: cheap sampling hash (~128 KB read per file) eliminates almost
    // all remaining false candidates without reading whole files.
    let sampled: Vec<(String, DupFileItem)> = candidates
        .into_par_iter()
        .filter_map(|item| Some((partial_sha256(Path::new(&item.path), item.size)?, item)))
        .collect();
    let mut by_partial: HashMap<(u64, String), Vec<DupFileItem>> = HashMap::new();
    for (ph, item) in sampled {
        by_partial.entry((item.size, ph)).or_default().push(item);
    }
    // Stage 3: full SHA-256 only for files still colliding after sampling.
    // Small files were already hashed in full by the sampling stage, so
    // their sampling hash is reused directly as the final hash.
    let mut hashed: Vec<(String, DupFileItem)> = Vec::new();
    let mut need_full: Vec<DupFileItem> = Vec::new();
    for ((size, ph), files) in by_partial {
        if files.len() < 2 { continue; }
        if size <= PARTIAL_SPAN * 2 {
            hashed.extend(files.into_iter().map(|item| (ph.clone(), item)));
        } else {
            need_full.extend(files);
        }
    }
    hashed.extend(
        need_full
            .into_par_iter()
            .filter_map(|item| Some((quick_sha256(Path::new(&item.path))?, item)))
            .collect::<Vec<_>>(),
    );

    let mut by_hash: HashMap<String, Vec<DupFileItem>> = HashMap::new();
    for (h, item) in hashed {
        by_hash.entry(h).or_default().push(item);
    }

    let mut groups = Vec::new();
    let mut reclaimable_bytes = 0u64;
    for (hash, mut files) in by_hash {
        if files.len() < 2 { continue; }
        // Sort deterministically so index 0 ([Original]) is the cleanest original
        // (avoids "- Copie", "- Copy", "(1)" suffixes and prefers shorter name/path).
        files.sort_by(|a, b| {
            fn copy_penalty(item: &DupFileItem) -> (u8, usize, usize, usize) {
                let low = item.name.to_lowercase();
                let stem = low.rsplit_once('.').map(|(s, _)| s).unwrap_or(&low);
                let has_copy_word = stem.contains(" - copie")
                    || stem.contains(" - copy")
                    || stem.ends_with(" copie")
                    || stem.ends_with(" copy");
                let paren_copies = stem.matches(" (").count();
                (u8::from(has_copy_word), paren_copies, item.name.len(), item.path.len())
            }
            copy_penalty(a).cmp(&copy_penalty(b)).then_with(|| a.path.cmp(&b.path))
        });
        let sz = files[0].size;
        reclaimable_bytes += sz * (files.len() as u64 - 1);
        groups.push(DupGroup { hash: hash.chars().take(16).collect(), size: sz, files });
    }
    groups.sort_by(|a, b| (b.size * (b.files.len() as u64 - 1)).cmp(&(a.size * (a.files.len() as u64 - 1))));

    Ok(DupScanResult {
        folder_path: folder_path.into(),
        scanned_files,
        total_bytes,
        reclaimable_bytes,
        groups,
        elapsed_ms: t0.elapsed().as_millis(),
        truncated,
        skipped_folders,
        cloud_only_files,
    })
}

#[derive(Debug, Deserialize)]
pub struct DupCleanGroup {
    pub keep: String,
    pub remove: Vec<String>,
}

#[derive(Debug, Default, Serialize)]
pub struct TrashReport {
    pub trashed: Vec<String>,
    /// Copies on a disk without a recycle bin: nothing was done to them.
    pub no_bin: Vec<String>,
    pub errors: Vec<TrashError>,
}

#[derive(Debug, Serialize)]
pub struct TrashError {
    pub path: String,
    pub error: String,
}

pub enum Trashed {
    Done,
    NoBin,
}

/// Sends a file to the recycle bin, never erases it. Only `permanent`, accepted
/// by the user, erases it for good. Not to be called from an async function.
pub fn trash_or_refuse(path: &str, permanent: bool) -> Result<Trashed, String> {
    let r = tauri::async_runtime::block_on(crate::archives::exp_delete(vec![path.to_string()], permanent))?;
    if let Some(e) = r["errors"].as_array().and_then(|l| l.first()).and_then(|e| e.as_str()) {
        return Err(e.strip_prefix(path).map(|t| t.trim_start_matches(" : ")).unwrap_or(e).to_string());
    }
    Ok(if r["noBin"].as_array().is_some_and(|l| !l.is_empty()) { Trashed::NoBin } else { Trashed::Done })
}

/// Sends copies to the Recycle Bin after checking again that the kept file is
/// still there and still the same: the scan may be hours old.
pub fn trash_duplicates(groups: Vec<DupCleanGroup>, permanent: bool) -> TrashReport {
    let mut report = TrashReport::default();
    for g in groups {
        let keep = Path::new(&g.keep);
        let keep_id = fs::metadata(keep).ok().and_then(|m| Some((m.len(), partial_sha256(keep, m.len())?)));
        for path in g.remove {
            let p = Path::new(&path);
            let same_file = fs::canonicalize(p).ok() == fs::canonicalize(keep).ok();
            let id = fs::metadata(p).ok().and_then(|m| Some((m.len(), partial_sha256(p, m.len())?)));
            let res = if keep_id.is_none() {
                Err("L’original à garder est introuvable : copie conservée.".to_string())
            } else if same_file || id != keep_id {
                Err("Le fichier a changé depuis l’analyse : copie conservée.".to_string())
            } else {
                trash_or_refuse(&path, permanent)
            };
            match res {
                Ok(Trashed::Done) => report.trashed.push(path),
                Ok(Trashed::NoBin) => report.no_bin.push(path),
                Err(error) => report.errors.push(TrashError { path, error }),
            }
        }
    }
    report
}

#[derive(Debug, Serialize)]
pub struct FolderFileEntry {
    pub path: String,
    pub name: String,
    pub ext: String,
    pub size: u64,
}

/// Hidden and system files (desktop.ini, .git...) must keep their name.
fn is_hidden(ent: &fs::DirEntry) -> bool {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::fs::MetadataExt;
        // HIDDEN | SYSTEM
        if ent.metadata().is_ok_and(|m| m.file_attributes() & 0x6 != 0) {
            return true;
        }
    }
    ent.file_name().to_string_lossy().starts_with('.')
}

pub fn list_folder_for_rename(folder_path: &str, ext_filter: &str) -> Result<Vec<FolderFileEntry>, String> {
    let wanted: Vec<String> = ext_filter
        .split(',')
        .map(|s| s.trim().trim_start_matches('.').to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    let mut out = Vec::new();
    for ent in fs::read_dir(folder_path).map_err(|e| e.to_string())?.flatten() {
        let p = ent.path();
        if !p.is_file() || is_hidden(&ent) { continue; }
        let name = ent.file_name().to_string_lossy().to_string();
        let ext = p.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
        if !wanted.is_empty() && !wanted.contains(&ext) { continue; }
        let size = ent.metadata().map(|m| m.len()).unwrap_or(0);
        out.push(FolderFileEntry { path: p.to_string_lossy().to_string(), name, ext, size });
    }
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(out)
}

#[derive(Debug, Deserialize)]
pub struct RenameOp {
    pub from: String,
    pub to: String,
}

#[derive(Debug, Serialize)]
pub struct RenameResult {
    pub ok: bool,
    pub skipped: bool,
    pub error: Option<String>,
}

fn check_new_name(from: &Path, to: &Path) -> Result<(), String> {
    let name = to.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    if from.parent() != to.parent() || name.is_empty() {
        return Err("Le nouveau nom contient un caractère interdit (\\ ou /)".into());
    }
    if name.chars().any(|c| (c as u32) < 32 || "<>:\"|?*".contains(c)) {
        return Err("Le nouveau nom contient un caractère interdit (< > : \" | ? *)".into());
    }
    if name.ends_with('.') || name.ends_with(' ') || name.starts_with(' ') {
        return Err("Le nouveau nom commence ou finit par un espace ou un point".into());
    }
    let stem = name.split('.').next().unwrap_or("").trim_end().to_ascii_uppercase();
    let numbered = (stem.starts_with("COM") || stem.starts_with("LPT")) && stem.len() == 4 && stem.ends_with(|c: char| c.is_ascii_digit());
    if numbered || matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL") {
        return Err("Ce nom est réservé par Windows".into());
    }
    Ok(())
}

/// Two passes through temporary names, so that names can be exchanged or
/// shifted (1→2, 2→3). A file that cannot get its new name gets its old one back.
pub fn execute_batch_rename(ops: Vec<RenameOp>) -> Vec<RenameResult> {
    let fail = |e: String| RenameResult { ok: false, skipped: false, error: Some(e) };
    let mut targets: HashMap<String, usize> = HashMap::new();
    for op in &ops {
        *targets.entry(op.to.to_lowercase()).or_default() += 1;
    }
    let sources: std::collections::HashSet<String> =
        ops.iter().filter(|o| o.from != o.to).map(|o| o.from.to_lowercase()).collect();
    let mut results: Vec<Option<RenameResult>> = Vec::with_capacity(ops.len());
    let mut moved: Vec<(usize, PathBuf)> = Vec::new();
    for (i, op) in ops.iter().enumerate() {
        let (from, to) = (Path::new(&op.from), Path::new(&op.to));
        if op.from == op.to {
            results.push(Some(RenameResult { ok: true, skipped: true, error: None }));
            continue;
        }
        let checked = check_new_name(from, to).and_then(|_| {
            if targets[&op.to.to_lowercase()] > 1 {
                Err("Plusieurs fichiers auraient le même nom".into())
            } else if to.exists() && !sources.contains(&op.to.to_lowercase()) {
                Err("Un fichier porte déjà ce nom".into())
            } else {
                let tmp = from.with_file_name(format!(".toolityy-{:016x}.tmp", rand::random::<u64>()));
                fs::rename(from, &tmp).map_err(|e| e.to_string())?;
                Ok(tmp)
            }
        });
        match checked {
            Ok(tmp) => {
                moved.push((i, tmp));
                results.push(None);
            }
            Err(e) => results.push(Some(fail(e))),
        }
    }
    let mut undo = Vec::new();
    for (i, tmp) in moved {
        let to = Path::new(&ops[i].to);
        let res = if to.exists() { Err("Un fichier porte déjà ce nom".to_string()) } else { fs::rename(&tmp, to).map_err(|e| e.to_string()) };
        match res {
            Ok(()) => results[i] = Some(RenameResult { ok: true, skipped: false, error: None }),
            Err(e) => undo.push((i, tmp, e)),
        }
    }
    for (i, tmp, e) in undo {
        let from = Path::new(&ops[i].from);
        let back = !from.exists() && fs::rename(&tmp, from).is_ok();
        results[i] = Some(fail(if back { e } else { format!("{} — le fichier s’appelle maintenant {}", e, tmp.display()) }));
    }
    results.into_iter().map(|r| r.unwrap_or_else(|| fail("Non traité".into()))).collect()
}

#[derive(Debug, Serialize)]
pub struct SiblingImagesResult {
    pub dir: String,
    pub files: Vec<FolderFileEntry>,
    pub index: isize,
}

pub fn list_sibling_images(file_path: &str) -> SiblingImagesResult {
    list_siblings_by_exts(file_path, &["png", "jpg", "jpeg", "webp", "gif", "bmp", "svg", "ico", "avif", "heic", "heif", "tif", "tiff", "tga", "cr2", "cr3", "nef", "arw", "dng", "raf", "orf", "rw2", "pef", "srw"])
}

#[derive(Debug, Serialize)]
pub struct SiblingMediaResult {
    pub dir: String,
    pub files: Vec<FolderFileEntry>,
    pub index: isize,
    pub subtitles: Vec<FolderFileEntry>,
}

pub fn list_sibling_media(file_path: &str) -> SiblingMediaResult {
    let media = list_siblings_by_exts(
        file_path,
        &["mp4", "mkv", "webm", "avi", "mov", "m4v", "wmv", "ogv", "flv", "ts", "m2ts", "mpg", "mpeg", "vob", "3gp", "mp3", "wav", "flac", "ogg", "m4a", "aac", "opus", "wma"],
    );
    let subs = list_siblings_by_exts(file_path, &["srt", "vtt"]);
    SiblingMediaResult {
        dir: media.dir,
        files: media.files,
        index: media.index,
        subtitles: subs.files,
    }
}

fn list_siblings_by_exts(file_path: &str, exts: &[&str]) -> SiblingImagesResult {
    let p = Path::new(file_path);
    let Some(dir) = p.parent() else {
        return SiblingImagesResult { dir: String::new(), files: vec![], index: -1 };
    };
    let target_name = p.file_name().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    let mut files = Vec::new();
    if let Ok(rd) = fs::read_dir(dir) {
        for ent in rd.flatten() {
            let ep = ent.path();
            if !ep.is_file() { continue; }
            let ext = ep.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
            if !exts.contains(&ext.as_str()) { continue; }
            files.push(FolderFileEntry {
                path: ep.to_string_lossy().to_string(),
                name: ent.file_name().to_string_lossy().to_string(),
                ext,
                size: ent.metadata().map(|m| m.len()).unwrap_or(0),
            });
        }
    }
    files.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    let index = files
        .iter()
        .position(|f| f.name.to_ascii_lowercase() == target_name)
        .map(|i| i as isize)
        .unwrap_or(-1);
    SiblingImagesResult { dir: dir.to_string_lossy().to_string(), files, index }
}

pub fn read_text_file_smart(file_path: &str) -> Result<String, String> {
    let bytes = fs::read(file_path).map_err(|e| e.to_string())?;
    match String::from_utf8(bytes) {
        Ok(s) => Ok(s.trim_start_matches('\u{feff}').to_string()),
        Err(e) => {
            // Fallback Latin1 / Windows-1252 for French .srt/.csv files.
            // into_bytes() recovers the buffer instead of cloning it upfront.
            let decoded: String = e.into_bytes().into_iter().map(|b| b as char).collect();
            Ok(decoded)
        }
    }
}

// =========================================================================
// FULL TASK MANAGER & HARDWARE MONITOR (CPU, PER-CORE, GPU, RAM, DISKS, KILL!)
// =========================================================================
#[derive(Debug, Serialize)]
pub struct DiskDto {
    pub name: String,
    pub mount: String,
    #[serde(rename = "totalBytes")]
    pub total_bytes: u64,
    #[serde(rename = "availBytes")]
    pub avail_bytes: u64,
    #[serde(rename = "usedPct")]
    pub used_pct: u64,
}

#[derive(Debug, Serialize)]
pub struct GpuDto {
    pub name: String,
    #[serde(rename = "usagePct")]
    pub usage_pct: Option<f32>,
    #[serde(rename = "vramUsedMb")]
    pub vram_used_mb: Option<u64>,
    #[serde(rename = "vramTotalMb")]
    pub vram_total_mb: Option<u64>,
    #[serde(rename = "tempC")]
    pub temp_c: Option<f32>,
}

#[derive(Debug, Serialize)]
pub struct ProcessDto {
    pub pid: u32,
    pub name: String,
    pub cpu: f32,
    #[serde(rename = "memoryBytes")]
    pub memory_bytes: u64,
    pub status: String,
    /// Ending it would stop or restart Windows.
    pub critical: bool,
}

fn is_critical_process(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "system" | "registry" | "secure system" | "memory compression" | "memcompression" | "smss.exe" | "csrss.exe"
            | "wininit.exe" | "winlogon.exe" | "services.exe" | "lsass.exe" | "lsaiso.exe" | "svchost.exe" | "dwm.exe"
            | "fontdrvhost.exe" | "systemd" | "init" | "launchd" | "kernel_task" | "windowserver"
    )
}

#[derive(Debug, Serialize)]
pub struct TaskManagerSnapshot {
    pub hostname: String,
    pub username: String,
    pub platform: String,
    #[serde(rename = "cpuModel")]
    pub cpu_model: String,
    #[serde(rename = "cpuCores")]
    pub cpu_cores: usize,
    #[serde(rename = "cpuUsagePct")]
    pub cpu_usage_pct: f32,
    #[serde(rename = "cpuPerCore")]
    pub cpu_per_core: Vec<f32>,
    #[serde(rename = "cpuFreqMhz")]
    pub cpu_freq_mhz: u64,
    #[serde(rename = "totalMem")]
    pub total_mem: u64,
    #[serde(rename = "usedMem")]
    pub used_mem: u64,
    #[serde(rename = "memPct")]
    pub mem_pct: u64,
    #[serde(rename = "uptimeSec")]
    pub uptime_sec: u64,
    pub gpus: Vec<GpuDto>,
    pub disks: Vec<DiskDto>,
    pub processes: Vec<ProcessDto>,
    #[serde(rename = "processCount")]
    pub process_count: usize,
}

#[cfg(target_os = "windows")]
pub fn detect_gpus() -> Vec<GpuDto> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;

    // 1. Try nvidia-smi for exact NVIDIA load, VRAM & temperature
    if let Ok(out) = Command::new("nvidia-smi")
        .args(["--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu", "--format=csv,noheader,nounits"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    {
        if out.status.success() {
            let txt = String::from_utf8_lossy(&out.stdout);
            let mut gpus = Vec::new();
            for line in txt.lines() {
                let cols: Vec<&str> = line.split(',').map(|s| s.trim()).collect();
                if cols.len() >= 5 {
                    gpus.push(GpuDto {
                        name: cols[0].to_string(),
                        usage_pct: cols[1].parse::<f32>().ok(),
                        vram_used_mb: cols[2].parse::<u64>().ok(),
                        vram_total_mb: cols[3].parse::<u64>().ok(),
                        temp_c: cols[4].parse::<f32>().ok(),
                    });
                }
            }
            if !gpus.is_empty() {
                return gpus;
            }
        }
    }

    // 2. Universal Windows fallback (Intel / AMD / NVIDIA) via PowerShell WMI + GPU Engine counter
    let ps = r#"$v = Get-CimInstance Win32_VideoController | Select-Object Name, AdapterRAM; $u = $null; try { $c = (Get-Counter '\GPU Engine(*engtype_3D)\Utilization Percentage' -ErrorAction Stop).CounterSamples | Measure-Object CookedValue -Sum; $u = [math]::Round([math]::Min(100, $c.Sum), 1) } catch {}; foreach ($g in $v) { "$($g.Name)|$($g.AdapterRAM)|$u" }"#;
    if let Ok(out) = Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", ps])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    {
        if out.status.success() {
            let txt = String::from_utf8_lossy(&out.stdout);
            let mut gpus = Vec::new();
            for line in txt.lines() {
                let parts: Vec<&str> = line.split('|').collect();
                if !parts.is_empty() && !parts[0].trim().is_empty() {
                    let vram_mb = parts.get(1).and_then(|s| s.trim().parse::<u64>().ok()).map(|b| b / (1024 * 1024));
                    let usage = parts.get(2).and_then(|s| s.trim().replace(',', ".").parse::<f32>().ok());
                    gpus.push(GpuDto {
                        name: parts[0].trim().to_string(),
                        usage_pct: usage,
                        vram_used_mb: None,
                        // Windows cannot count above 4 GB here.
                        vram_total_mb: vram_mb.filter(|&x| x > 0 && x < 4095),
                        temp_c: None,
                    });
                }
            }
            // The counter is for the whole computer, not for one card among several.
            if gpus.len() > 1 {
                gpus.iter_mut().for_each(|g| g.usage_pct = None);
            }
            return gpus;
        }
    }
    vec![]
}

#[cfg(not(target_os = "windows"))]
pub fn detect_gpus() -> Vec<GpuDto> {
    vec![]
}

pub fn get_task_manager_snapshot(include_gpu: bool) -> TaskManagerSnapshot {
    let mut sys = System::new_all();
    sys.refresh_cpu_usage();
    std::thread::sleep(Duration::from_millis(220));
    sys.refresh_cpu_usage();
    sys.refresh_memory();
    sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);

    let total_mem = sys.total_memory();
    let used_mem = sys.used_memory();
    let mem_pct = if total_mem > 0 { (used_mem * 100) / total_mem } else { 0 };
    let safe_pct = |v: f32| -> f32 {
        if v.is_finite() { ((v * 10.0).round() / 10.0).clamp(0.0, 100.0) } else { 0.0 }
    };
    let cpu_model = sys.cpus().first().map(|c| c.brand().trim().to_string()).unwrap_or_else(|| "Processeur".into());
    let cpu_freq_mhz = sys.cpus().first().map(|c| c.frequency()).unwrap_or(0);
    let cpu_per_core: Vec<f32> = sys.cpus().iter().map(|c| safe_pct(c.cpu_usage())).collect();
    let cpu_usage_pct = safe_pct(sys.global_cpu_usage());
    let cpu_cores = sys.cpus().len().max(1);

    let disks_info = Disks::new_with_refreshed_list();
    let mut disks = Vec::new();
    for d in disks_info.list() {
        let total = d.total_space();
        let avail = d.available_space();
        if total == 0 { continue; }
        let used_pct = ((total.saturating_sub(avail)) * 100) / total;
        disks.push(DiskDto {
            name: d.name().to_string_lossy().to_string(),
            mount: d.mount_point().to_string_lossy().to_string(),
            total_bytes: total,
            avail_bytes: avail,
            used_pct,
        });
    }

    let mut procs: Vec<ProcessDto> = sys
        .processes()
        .iter()
        .filter_map(|(pid, p)| {
            let raw_cpu = p.cpu_usage() / cpu_cores as f32;
            let cpu = if raw_cpu.is_finite() { ((raw_cpu * 10.0).round() / 10.0).max(0.0) } else { 0.0 };
            #[cfg_attr(not(target_os = "linux"), allow(unused_mut))]
            let mut mem = p.memory();
            #[cfg(target_os = "linux")]
            if mem == 0 {
                if let Ok(status_txt) = std::fs::read_to_string(format!("/proc/{}/status", pid.as_u32())) {
                    for line in status_txt.lines() {
                        if let Some(rest) = line.strip_prefix("VmRSS:") {
                            if let Some(kb_str) = rest.split_whitespace().next() {
                                if let Ok(kb) = kb_str.parse::<u64>() {
                                    mem = kb * 1024;
                                }
                            }
                            break;
                        }
                    }
                }
            }
            if mem == 0 && cpu == 0.0 {
                return None;
            }
            Some(ProcessDto {
                critical: is_critical_process(&p.name().to_string_lossy()),
                pid: pid.as_u32(),
                name: p.name().to_string_lossy().to_string(),
                cpu,
                memory_bytes: mem,
                status: format!("{:?}", p.status()),
            })
        })
        .collect();
    let process_count = procs.len();
    procs.sort_by(|a, b| b.memory_bytes.cmp(&a.memory_bytes));
    procs.truncate(1000);

    TaskManagerSnapshot {
        hostname: System::host_name().unwrap_or_else(|| "Mon ordinateur".into()),
        username: std::env::var("USERNAME").or_else(|_| std::env::var("USER")).unwrap_or_else(|_| "Utilisateur".into()),
        platform: format!("{} {}", System::name().unwrap_or_default(), System::os_version().unwrap_or_default()),
        cpu_model,
        cpu_cores,
        cpu_usage_pct,
        cpu_per_core,
        cpu_freq_mhz,
        total_mem,
        used_mem,
        mem_pct,
        uptime_sec: System::uptime(),
        gpus: if include_gpu { detect_gpus() } else { vec![] },
        disks,
        processes: procs,
        process_count,
    }
}

pub fn kill_process_by_pid(pid_num: u32, expected_name: &str) -> Result<bool, String> {
    if pid_num == std::process::id() {
        return Err("Impossible d’arrêter Toolityy Suite depuis lui-même.".into());
    }
    let mut sys = System::new();
    sys.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[Pid::from_u32(pid_num)]), true);
    let Some(proc_ref) = sys.process(Pid::from_u32(pid_num)) else {
        return Err("Ce programme est déjà fermé ou introuvable.".into());
    };
    let name = proc_ref.name().to_string_lossy().to_string();
    if is_critical_process(&name) {
        return Err("Ce processus fait fonctionner Windows : l’arrêter ferait planter l’ordinateur.".into());
    }
    // Windows reuses process numbers: never end another program by mistake.
    if name != expected_name {
        return Err("Ce programme est déjà fermé.".into());
    }
    if proc_ref.kill() {
        Ok(true)
    } else {
        Err("Droits insuffisants pour fermer ce processus système.".into())
    }
}

// =========================================================================
// AUTOMATIC ONLINE SUBTITLE SEARCH & DOWNLOADER (OpenSubtitles Public REST)
// =========================================================================
#[derive(Debug, Serialize)]
pub struct SubtitleSearchHit {
    pub title: String,
    pub language: String,
    #[serde(rename = "fileName")]
    pub file_name: String,
    pub rating: String,
    #[serde(rename = "downloadUrl")]
    pub download_url: String,
}

fn compute_opensubtitles_hash(file_path: &str) -> Option<(String, u64)> {
    let mut f = File::open(file_path).ok()?;
    let size = f.metadata().ok()?.len();
    if size < 131072 { return None; }
    let mut hash: u64 = size;
    let mut buf = [0u8; 65536];
    f.read_exact(&mut buf).ok()?;
    for chunk in buf.chunks_exact(8) {
        hash = hash.wrapping_add(u64::from_le_bytes(chunk.try_into().ok()?));
    }
    f.seek(SeekFrom::End(-65536)).ok()?;
    f.read_exact(&mut buf).ok()?;
    for chunk in buf.chunks_exact(8) {
        hash = hash.wrapping_add(u64::from_le_bytes(chunk.try_into().ok()?));
    }
    Some((format!("{:016x}", hash), size))
}

fn url_encode_simple(s: &str) -> String {
    let mut out = String::new();
    for b in s.as_bytes() {
        if b.is_ascii_alphanumeric() || *b == b'-' || *b == b'_' || *b == b'.' {
            out.push(*b as char);
        } else if *b == b' ' {
            out.push_str("%20");
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

fn https_get_simple(host: &str, path: &str, extra_headers: &str) -> Result<Vec<u8>, String> {
    let tcp = TcpStream::connect((host, 443)).map_err(|e| format!("Réseau indisponible : {}", e))?;
    let _ = tcp.set_read_timeout(Some(Duration::from_secs(12)));
    let _ = tcp.set_write_timeout(Some(Duration::from_secs(12)));
    let connector = TlsConnector::new().map_err(|e| e.to_string())?;
    let mut tls = connector.connect(host, tcp).map_err(|e| e.to_string())?;
    let req = format!(
        "GET {} HTTP/1.1\r\nHost: {}\r\nUser-Agent: TemporaryUserAgent\r\n{}Connection: close\r\n\r\n",
        path, host, extra_headers
    );
    tls.write_all(req.as_bytes()).map_err(|e| e.to_string())?;
    tls.flush().map_err(|e| e.to_string())?;
    let mut raw = Vec::new();
    tls.read_to_end(&mut raw).map_err(|e| e.to_string())?;
    let split = raw.windows(4).position(|w| w == b"\r\n\r\n").ok_or("Réponse serveur invalide")?;
    let hdr = String::from_utf8_lossy(&raw[..split]);
    if !hdr.lines().next().unwrap_or("").contains("200") {
        return Err(format!("Réponse serveur : {}", hdr.lines().next().unwrap_or("erreur")));
    }
    let body = &raw[split + 4..];
    if hdr.to_ascii_lowercase().contains("transfer-encoding: chunked") {
        let mut out = Vec::new();
        let mut i = 0;
        while i < body.len() {
            let Some(c) = body[i..].windows(2).position(|w| w == b"\r\n") else { break; };
            let hex_s = String::from_utf8_lossy(&body[i..i + c]);
            let Ok(len) = usize::from_str_radix(hex_s.split(';').next().unwrap_or("").trim(), 16) else { break; };
            i += c + 2;
            if len == 0 || i + len > body.len() { break; }
            out.extend_from_slice(&body[i..i + len]);
            i += len + 2;
        }
        return Ok(out);
    }
    Ok(body.to_vec())
}

pub fn search_subtitles_online(query: &str, lang3: &str, video_path: Option<String>) -> Result<Vec<SubtitleSearchHit>, String> {
    let lang = if lang3.trim().is_empty() { "fre" } else { lang3.trim() };
    let mut paths_to_try: Vec<String> = Vec::new();

    if let Some(vp) = video_path.as_deref() {
        if let Some((hash, size)) = compute_opensubtitles_hash(vp) {
            paths_to_try.push(format!("/search/moviebytesize-{}/moviehash-{}/sublanguageid-{}", size, hash, lang));
        }
    }
    let cleaned_q = query.trim();
    if !cleaned_q.is_empty() {
        paths_to_try.push(format!("/search/query-{}/sublanguageid-{}", url_encode_simple(cleaned_q), lang));
    }

    let mut results = Vec::new();
    for p in paths_to_try {
        if let Ok(bytes) = https_get_simple("rest.opensubtitles.org", &p, "X-User-Agent: TemporaryUserAgent\r\n") {
            if let Ok(arr) = serde_json::from_slice::<Vec<serde_json::Value>>(&bytes) {
                for item in arr.into_iter().take(15) {
                    let dl = item.get("SubDownloadLink").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    if dl.is_empty() { continue; }
                    results.push(SubtitleSearchHit {
                        title: item.get("MovieName").and_then(|v| v.as_str()).unwrap_or(cleaned_q).to_string(),
                        language: item.get("LanguageName").and_then(|v| v.as_str()).unwrap_or(lang).to_string(),
                        file_name: item.get("SubFileName").and_then(|v| v.as_str()).unwrap_or("sous-titres.srt").to_string(),
                        rating: item.get("SubRating").and_then(|v| v.as_str()).unwrap_or("—").to_string(),
                        download_url: dl,
                    });
                }
            }
        }
        if !results.is_empty() { break; }
    }
    Ok(results)
}

#[derive(Debug, Serialize)]
pub struct DownloadedSubResult {
    #[serde(rename = "savedPath")]
    pub saved_path: String,
    pub content: String,
}

pub fn download_subtitle_file(download_url: &str, video_path: Option<String>, lang: &str) -> Result<DownloadedSubResult, String> {
    let rest = download_url
        .strip_prefix("https://")
        .or_else(|| download_url.strip_prefix("http://"))
        .ok_or("Lien de sous-titre invalide.")?;
    let (host, path) = rest.split_once('/').ok_or("Lien invalide.")?;
    let raw = https_get_simple(host, &format!("/{}", path), "")?;

    // OpenSubtitles .gz decompression if gzipped (magic 0x1F 0x8B)
    let plain_bytes = if raw.len() >= 2 && raw[0] == 0x1f && raw[1] == 0x8b {
        let mut gz = GzDecoder::new(&raw[..]);
        let mut out = Vec::new();
        gz.read_to_end(&mut out).map_err(|e| format!("Décompression sous-titre impossible : {}", e))?;
        out
    } else {
        raw
    };

    let content = match String::from_utf8(plain_bytes.clone()) {
        Ok(s) => s.trim_start_matches('\u{feff}').to_string(),
        Err(_) => plain_bytes.iter().map(|&b| b as char).collect(),
    };

    let saved_path = if let Some(vp) = video_path {
        let p = Path::new(&vp);
        let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("video");
        let dir = p.parent().unwrap_or_else(|| Path::new("."));
        let target = dir.join(format!("{}.{}.srt", stem, lang));
        let _ = fs::write(&target, content.as_bytes());
        target.to_string_lossy().to_string()
    } else {
        let target = store::get_appdata_root().join("documents").join(format!("sous-titres-{}.srt", lang));
        let _ = fs::write(&target, content.as_bytes());
        target.to_string_lossy().to_string()
    };

    Ok(DownloadedSubResult { saved_path, content })
}

pub fn fetch_soutien_models_json() -> Result<String, String> {
    let hosts = [
        ("soutiencitoyen.fr", "/api/toolityy-models.json"),
        ("soutiengratuit.pages.dev", "/api/toolityy-models.json"),
    ];
    let mut last_err = String::from("Impossible de joindre SoutienCitoyen.fr");
    for (host, path) in hosts {
        match https_get_simple(host, path, "Accept-Encoding: identity\r\nAccept: application/json\r\n") {
            Ok(bytes) => {
                let text = String::from_utf8(bytes)
                    .map_err(|e| format!("Encodage JSON invalide : {}", e))?
                    .trim_start_matches('\u{feff}')
                    .to_string();
                let val: serde_json::Value = serde_json::from_str(&text)
                    .map_err(|e| format!("Catalogue SoutienCitoyen invalide : {}", e))?;
                let count = val.get("models").and_then(|m| m.as_array()).map(|a| a.len()).unwrap_or(0);
                if count > 0 {
                    let cache_dir = store::get_appdata_root().join("cache");
                    let _ = fs::create_dir_all(&cache_dir);
                    let _ = fs::write(cache_dir.join("soutien-models.json"), text.as_bytes());
                    return Ok(text);
                }
                last_err = "Aucun modèle reçu depuis SoutienCitoyen.fr".into();
            }
            Err(e) => {
                last_err = format!("{} ({})", e, host);
            }
        }
    }
    Err(last_err)
}

pub fn load_cached_soutien_models() -> Option<String> {
    let p = store::get_appdata_root().join("cache").join("soutien-models.json");
    fs::read_to_string(p).ok().filter(|s| !s.trim().is_empty())
}

// Legacy lightweight monitor for Home summary card
#[derive(Debug, Serialize)]
pub struct SystemMonitorDto {
    pub hostname: String,
    pub username: String,
    pub platform: String,
    #[serde(rename = "cpuModel")]
    pub cpu_model: String,
    #[serde(rename = "cpuCores")]
    pub cpu_cores: usize,
    #[serde(rename = "totalMem")]
    pub total_mem: u64,
    #[serde(rename = "usedMem")]
    pub used_mem: u64,
    #[serde(rename = "memPct")]
    pub mem_pct: u64,
    #[serde(rename = "uptimeSec")]
    pub uptime_sec: u64,
    #[serde(rename = "appDataBytes")]
    pub appdata_bytes: u64,
    #[serde(rename = "appDataFiles")]
    pub appdata_files: usize,
}

pub fn get_system_monitor() -> SystemMonitorDto {
    let mut sys = System::new_all();
    sys.refresh_memory();
    let total_mem = sys.total_memory();
    let used_mem = sys.used_memory();
    let mem_pct = if total_mem > 0 { (used_mem * 100) / total_mem } else { 0 };
    let cpu_model = sys.cpus().first().map(|c| c.brand().trim().to_string()).unwrap_or_else(|| "Processeur".into());
    SystemMonitorDto {
        hostname: System::host_name().unwrap_or_else(|| "Mon ordinateur".into()),
        username: std::env::var("USERNAME").or_else(|_| std::env::var("USER")).unwrap_or_else(|_| "Utilisateur".into()),
        platform: format!("{} {}", System::name().unwrap_or_default(), System::os_version().unwrap_or_default()),
        cpu_model,
        cpu_cores: sys.cpus().len(),
        total_mem,
        used_mem,
        mem_pct,
        uptime_sec: System::uptime(),
        appdata_bytes: 0,
        appdata_files: 0,
    }
}

pub fn copy_to_clipboard(text: &str) -> Result<bool, String> {
    let mut cb = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    cb.set_text(text.to_string()).map_err(|e| e.to_string())?;
    Ok(true)
}

/// Seconds before a password copied from the vault leaves the clipboard.
pub const SECRET_CLEAR_SECS: u64 = 30;
/// Copy number and SHA-256 of the last password copied from the vault.
static LAST_SECRET: Mutex<Option<(u64, [u8; 32])>> = Mutex::new(None);

fn last_secret() -> Option<(u64, [u8; 32])> {
    *LAST_SECRET.lock().unwrap_or_else(|e| e.into_inner())
}

fn is_last_secret(text: &str) -> bool {
    last_secret().is_some_and(|(_, h)| h[..] == Sha256::digest(text.as_bytes())[..])
}

/// Copies a password, asks Windows to keep it out of its history and cloud
/// clipboard, then removes it after a delay.
pub fn copy_secret_to_clipboard(text: &str) -> Result<u64, String> {
    if text.is_empty() {
        return Err("Cette fiche n’a pas de mot de passe.".into());
    }
    let id = last_secret().map_or(0, |(n, _)| n) + 1;
    *LAST_SECRET.lock().unwrap_or_else(|e| e.into_inner()) = Some((id, Sha256::digest(text.as_bytes()).into()));
    let mut cb = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    {
        use arboard::SetExtWindows;
        cb.set().exclude_from_monitoring().text(text.to_string()).map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "windows"))]
    cb.set_text(text.to_string()).map_err(|e| e.to_string())?;
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(SECRET_CLEAR_SECS));
        if last_secret().is_some_and(|(n, _)| n == id) {
            clear_secret_from_clipboard();
        }
    });
    Ok(SECRET_CLEAR_SECS)
}

/// Empties the clipboard only if it still holds the password copied last.
pub fn clear_secret_from_clipboard() {
    if last_secret().is_none() {
        return;
    }
    // Another program may hold the clipboard for an instant.
    for _ in 0..5 {
        if let Ok(mut cb) = arboard::Clipboard::new() {
            match cb.get_text() {
                Ok(t) if is_last_secret(&t) => {
                    if cb.clear().is_ok() {
                        return;
                    }
                }
                Ok(_) | Err(arboard::Error::ContentNotAvailable) => return,
                Err(_) => {}
            }
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// Password managers mark what they copy with these formats.
#[cfg(target_os = "windows")]
fn clipboard_is_private() -> bool {
    #[link(name = "user32")]
    extern "system" {
        fn RegisterClipboardFormatW(name: *const u16) -> u32;
        fn IsClipboardFormatAvailable(format: u32) -> i32;
    }
    let format = |n: &str| {
        let wide: Vec<u16> = n.encode_utf16().chain(Some(0)).collect();
        unsafe { Some(RegisterClipboardFormatW(wide.as_ptr())).filter(|f| *f != 0 && IsClipboardFormatAvailable(*f) != 0) }
    };
    if ["ExcludeClipboardContentFromMonitorProcessing", "Clipboard Viewer Ignore"].iter().any(|n| format(n).is_some()) {
        return true;
    }
    // A number: 0 keeps the content out of the Windows history.
    format("CanIncludeInClipboardHistory").is_some_and(|f| !clipboard_number(f).is_some_and(|n| n != 0))
}

#[cfg(target_os = "windows")]
fn clipboard_number(format: u32) -> Option<u32> {
    use windows::Win32::Foundation::HGLOBAL;
    use windows::Win32::System::DataExchange::{CloseClipboard, GetClipboardData, OpenClipboard};
    use windows::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};
    // Another program may hold the clipboard for an instant.
    if !(0..5).any(|i| {
        std::thread::sleep(Duration::from_millis(i * 20));
        unsafe { OpenClipboard(None).is_ok() }
    }) {
        return None;
    }
    unsafe {
        let n = GetClipboardData(format).ok().and_then(|h| {
            let g = HGLOBAL(h.0);
            let p = GlobalLock(g);
            if p.is_null() {
                return None;
            }
            let n = (GlobalSize(g) >= 4).then(|| p.cast::<u32>().read_unaligned());
            let _ = GlobalUnlock(g);
            n
        });
        let _ = CloseClipboard();
        n
    }
}

/// Text for the copy history: empty when it is a password.
pub fn read_from_clipboard() -> String {
    #[cfg(target_os = "windows")]
    if clipboard_is_private() {
        return String::new();
    }
    arboard::Clipboard::new()
        .ok()
        .and_then(|mut c| c.get_text().ok())
        .filter(|t| !is_last_secret(t))
        .unwrap_or_default()
}

// =========================================================================
// DISK SPACE RADAR + 3-PASS CRYPTOGRAPHIC FILE SHREDDER
// =========================================================================
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskSubfolderEntry {
    pub name: String,
    pub path: String,
    pub bytes: u64,
    pub pct: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskCategoryEntry {
    pub category: String,
    pub bytes: u64,
    pub pct: f64,
    pub count: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskLargestFile {
    pub name: String,
    pub path: String,
    pub ext: String,
    pub bytes: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskSpaceReport {
    pub folder_path: String,
    pub total_bytes: u64,
    pub file_count: usize,
    pub dir_count: usize,
    pub elapsed_ms: u128,
    pub top_subfolders: Vec<DiskSubfolderEntry>,
    pub by_category: Vec<DiskCategoryEntry>,
    pub largest_files: Vec<DiskLargestFile>,
    /// Files and folders that could not be read: the total is a minimum.
    pub unreadable: usize,
}

static SPACE_FILES: AtomicU64 = AtomicU64::new(0);
static SPACE_BYTES: AtomicU64 = AtomicU64::new(0);
static SPACE_CANCEL: AtomicBool = AtomicBool::new(false);
pub const SPACE_CANCELLED: &str = "ANALYSE_ANNULEE";

/// Files and bytes counted so far by the running analysis.
pub fn space_progress() -> (u64, u64) {
    (SPACE_FILES.load(Ordering::Relaxed), SPACE_BYTES.load(Ordering::Relaxed))
}

pub fn space_cancel() {
    SPACE_CANCEL.store(true, Ordering::Relaxed);
}

fn classify_ext_category(ext: &str) -> &'static str {
    match ext {
        "mp4" | "mkv" | "avi" | "mov" | "webm" | "wmv" | "m4v" | "flv" | "ts" => "Vidéos",
        "jpg" | "jpeg" | "png" | "webp" | "gif" | "heic" | "bmp" | "svg" | "raw" | "avif" => "Photos & Images",
        "pdf" | "docx" | "doc" | "xlsx" | "xls" | "pptx" | "ppt" | "txt" | "md" | "csv" | "rtf" | "odt" => "Documents & PDF",
        "mp3" | "wav" | "flac" | "ogg" | "m4a" | "aac" | "opus" | "wma" => "Audio & Musique",
        "zip" | "rar" | "7z" | "tar" | "gz" | "iso" | "t365enc" => "Archives & Coffres",
        "exe" | "msi" | "dll" | "dmg" | "deb" | "appimage" => "Programmes",
        _ => "Autres fichiers",
    }
}

pub fn analyze_disk_space(folder_path: &str) -> Result<DiskSpaceReport, String> {
    let root = Path::new(folder_path);
    if !root.is_dir() {
        return Err("Le dossier sélectionné n’existe pas.".into());
    }
    let started = std::time::Instant::now();
    let mut total_bytes: u64 = 0;
    let mut file_count: usize = 0;
    let mut dir_count: usize = 0;
    let mut sub_sizes: HashMap<String, (String, u64)> = HashMap::new();
    let mut cat_sizes: HashMap<&'static str, (u64, usize)> = HashMap::new();
    let mut largest: Vec<DiskLargestFile> = Vec::with_capacity(64);

    let mut unreadable = 0usize;
    SPACE_FILES.store(0, Ordering::Relaxed);
    SPACE_BYTES.store(0, Ordering::Relaxed);
    SPACE_CANCEL.store(false, Ordering::Relaxed);
    for entry in WalkDir::new(root) {
        if SPACE_CANCEL.load(Ordering::Relaxed) {
            return Err(SPACE_CANCELLED.into());
        }
        let Ok(entry) = entry else {
            unreadable += 1;
            continue;
        };
        let p = entry.path();
        if entry.file_type().is_dir() {
            if p != root {
                dir_count += 1;
            }
            continue;
        }
        if !entry.file_type().is_file() {
            continue;
        }
        let sz = entry.metadata().map(|m| m.len()).unwrap_or(0);
        total_bytes = total_bytes.saturating_add(sz);
        file_count += 1;
        SPACE_FILES.fetch_add(1, Ordering::Relaxed);
        SPACE_BYTES.fetch_add(sz, Ordering::Relaxed);

        let ext = p
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let cat = classify_ext_category(&ext);
        let ce = cat_sizes.entry(cat).or_insert((0, 0));
        ce.0 = ce.0.saturating_add(sz);
        ce.1 += 1;

        if let Ok(rel) = p.strip_prefix(root) {
            if let Some(std::path::Component::Normal(first)) = rel.components().next() {
                let first_str = first.to_string_lossy().to_string();
                let first_path = root.join(first);
                let bucket_name = if entry.depth() > 1 {
                    first_str.clone()
                } else {
                    "(Fichiers à la racine)".to_string()
                };
                let bucket_path = if entry.depth() > 1 {
                    first_path.to_string_lossy().to_string()
                } else {
                    root.to_string_lossy().to_string()
                };
                let se = sub_sizes.entry(bucket_name).or_insert((bucket_path, 0));
                se.1 = se.1.saturating_add(sz);
            }
        }

        let name = p
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("fichier")
            .to_string();
        if largest.len() < 30 {
            largest.push(DiskLargestFile {
                name,
                path: p.to_string_lossy().to_string(),
                ext,
                bytes: sz,
            });
            largest.sort_by(|a, b| b.bytes.cmp(&a.bytes));
        } else if sz > largest[29].bytes {
            largest[29] = DiskLargestFile {
                name,
                path: p.to_string_lossy().to_string(),
                ext,
                bytes: sz,
            };
            largest.sort_by(|a, b| b.bytes.cmp(&a.bytes));
        }
    }

    let denom = total_bytes.max(1) as f64;
    let mut top_subfolders: Vec<DiskSubfolderEntry> = sub_sizes
        .into_iter()
        .map(|(name, (path, bytes))| DiskSubfolderEntry {
            name,
            path,
            bytes,
            pct: ((bytes as f64) * 100.0) / denom,
        })
        .collect();
    top_subfolders.sort_by(|a, b| b.bytes.cmp(&a.bytes));
    top_subfolders.truncate(15);

    let mut by_category: Vec<DiskCategoryEntry> = cat_sizes
        .into_iter()
        .map(|(cat, (bytes, count))| DiskCategoryEntry {
            category: cat.to_string(),
            bytes,
            pct: ((bytes as f64) * 100.0) / denom,
            count,
        })
        .collect();
    by_category.sort_by(|a, b| b.bytes.cmp(&a.bytes));

    Ok(DiskSpaceReport {
        folder_path: folder_path.to_string(),
        total_bytes,
        file_count,
        dir_count,
        elapsed_ms: started.elapsed().as_millis(),
        top_subfolders,
        by_category,
        largest_files: largest,
        unreadable,
    })
}

fn refuse_system_path(p: &Path) -> Result<(), String> {
    let real = fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    if is_system_path(&real) || is_system_path(p) {
        return Err("Par sécurité, les dossiers système ne peuvent pas être broyés.".into());
    }
    Ok(())
}

#[derive(Debug, Default, Serialize)]
pub struct ShredReport {
    pub files: usize,
    pub errors: Vec<TrashError>,
}

/// Refuses system folders, drive roots and any folder that holds the user's
/// personal folders. Only looks: it never changes anything.
fn refuse_important_folder(p: &Path) -> Result<(), String> {
    refuse_system_path(p)?;
    let real = fs::canonicalize(p).map_err(|e| e.to_string())?;
    let personal = [
        dirs::home_dir(), dirs::document_dir(), dirs::desktop_dir(), dirs::download_dir(),
        dirs::picture_dir(), dirs::video_dir(), dirs::audio_dir(), dirs::config_dir(), dirs::data_local_dir(),
    ];
    let holds_personal = personal.iter().flatten().filter_map(|d| fs::canonicalize(d).ok()).any(|d| d.starts_with(&real));
    if real.parent().is_none() || holds_personal {
        return Err("Ce dossier est trop important pour être broyé en entier : choisissez un sous-dossier.".into());
    }
    Ok(())
}

/// Shreds every file of a folder, then the folder. Links are removed without
/// touching what they point to.
pub fn shred_folder_secure(folder: &str) -> Result<ShredReport, String> {
    let p = Path::new(folder);
    let meta = fs::symlink_metadata(p).map_err(|_| "Dossier introuvable.".to_string())?;
    if !meta.is_dir() {
        return Err("Ce n’est pas un dossier.".into());
    }
    refuse_important_folder(p)?;
    let mut report = ShredReport::default();
    for entry in WalkDir::new(p).contents_first(true) {
        let (path, res) = match entry {
            Err(e) => (e.path().map(|x| x.display().to_string()).unwrap_or_default(), Err(e.to_string())),
            Ok(e) => {
                let path = e.path().to_string_lossy().to_string();
                let res = if e.file_type().is_file() {
                    shred_file_secure(&path).map(|_| report.files += 1)
                } else if e.file_type().is_dir() {
                    fs::remove_dir(e.path()).map_err(|x| x.to_string())
                } else {
                    fs::remove_file(e.path()).or_else(|_| fs::remove_dir(e.path())).map_err(|x| x.to_string())
                };
                (path, res)
            }
        };
        if let Err(error) = res {
            report.errors.push(TrashError { path, error });
        }
    }
    Ok(report)
}

pub fn shred_file_secure(file_path: &str) -> Result<bool, String> {
    let p = Path::new(file_path);
    let meta = fs::symlink_metadata(p).map_err(|_| "Fichier introuvable.".to_string())?;
    if !meta.is_file() {
        return Err("Seuls les vrais fichiers peuvent être broyés (pas les raccourcis de dossier ni les liens).".into());
    }
    refuse_system_path(p)?;

    let len = meta.len();
    {
        let mut f = fs::OpenOptions::new()
            .write(true)
            .open(p)
            .map_err(|e| format!("Ouverture en écriture refusée : {}", e))?;
        let mut buf = vec![0u8; 64 * 1024];
        for pass in 0..3u8 {
            f.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
            let mut rem = len;
            while rem > 0 {
                let chunk = rem.min(buf.len() as u64) as usize;
                match pass {
                    0 => buf[..chunk].fill(0x00),
                    1 => buf[..chunk].fill(0xFF),
                    _ => rand::thread_rng().fill_bytes(&mut buf[..chunk]),
                }
                f.write_all(&buf[..chunk]).map_err(|e| e.to_string())?;
                rem -= chunk as u64;
            }
            f.sync_all().map_err(|e| e.to_string())?;
        }
        f.set_len(0).map_err(|e| e.to_string())?;
        let _ = f.sync_all();
    }

    let mut rand_tag = [0u8; 6];
    rand::thread_rng().fill_bytes(&mut rand_tag);
    let tmp_name = format!(".shred_{}.tmp", hex::encode(rand_tag));
    let parent = p.parent().unwrap_or_else(|| Path::new("."));
    let tmp_path = parent.join(tmp_name);
    if fs::rename(p, &tmp_path).is_ok() {
        fs::remove_file(&tmp_path).map_err(|e| e.to_string())?;
    } else {
        fs::remove_file(p).map_err(|e| e.to_string())?;
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("toolityy_tools_{}_{}", name, std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }
    fn st(p: &Path) -> String {
        p.to_string_lossy().to_string()
    }

    #[test]
    fn protected_file_round_trip_and_damage() {
        let d = tmp("enc");
        let (src, enc, out) = (d.join("a.bin"), d.join("a.t365enc"), d.join("b.bin"));
        for len in [0, 5, CHUNK, CHUNK + 1, 2 * CHUNK] {
            let data: Vec<u8> = (0..len).map(|i| (i * 7 % 251) as u8).collect();
            fs::write(&src, &data).unwrap();
            encrypt_disk_file(&st(&src), &st(&enc), "motdepasse").unwrap();
            assert_eq!(decrypt_disk_file(&st(&enc), &st(&out), "motdepasse").unwrap(), len as u64);
            assert_eq!(fs::read(&out).unwrap(), data, "{len}");
        }
        // The two-chunk file: wrong password, cut at a chunk boundary, one byte changed.
        fs::write(&out, b"keep").unwrap();
        assert!(decrypt_disk_file(&st(&enc), &st(&out), "autre passe").is_err());
        let full = fs::read(&enc).unwrap();
        fs::write(&enc, &full[..HEADER_V2 + CHUNK + TAG]).unwrap();
        assert!(decrypt_disk_file(&st(&enc), &st(&out), "motdepasse").is_err());
        let mut bad = full.clone();
        *bad.last_mut().unwrap() ^= 1;
        fs::write(&enc, &bad).unwrap();
        assert!(decrypt_disk_file(&st(&enc), &st(&out), "motdepasse").is_err());
        assert_eq!(fs::read(&out).unwrap(), b"keep", "a failure must not touch the existing file");
        assert!(encrypt_disk_file(&st(&src), &st(&src), "motdepasse").is_err());
        assert!(encrypt_disk_file(&st(&src), &st(&enc), "court").is_err());
        assert_eq!(fs::read_dir(&d).unwrap().count(), 3, "no temporary file left");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn files_protected_by_older_versions_still_open() {
        let (salt, iv) = ([3u8; 16], [9u8; 12]);
        let key = derive_key("abcd", &salt, 14).unwrap();
        let ct = Aes256Gcm::new_from_slice(&key).unwrap().encrypt(Nonce::from_slice(&iv), &b"ancien"[..]).unwrap();
        let file = [&MAGIC[..], &[1u8], &salt, &iv, &ct].concat();
        let mut out = Vec::new();
        decrypt_stream(&mut &file[..], &mut out, "abcd").unwrap();
        assert_eq!(out, b"ancien");
    }

    #[test]
    fn duplicates_skip_programs_and_report_the_limit() {
        let d = tmp("dups");
        // The temporary folder lives in AppData, hence the direct call.
        for f in ["a.txt", "b.txt", "node_modules/c.txt"] {
            let p = d.join(f);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, b"same").unwrap();
        }
        assert!(duplicates_are_normal(Path::new(r"C:\Users\x\AppData\Local")) || !cfg!(windows));
        if !duplicates_are_normal(&d) {
            let r = scan_duplicates_limited(&st(&d), true, 100).unwrap();
            assert_eq!((r.scanned_files, r.groups[0].files.len(), r.skipped_folders, r.truncated), (2, 2, 1, false));
        }
        let r = scan_duplicates_limited(&st(&d), false, 1).unwrap();
        assert!(r.truncated);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn a_copy_is_kept_when_the_original_is_gone_or_different() {
        let d = tmp("trash");
        let (a, b) = (d.join("a"), d.join("b"));
        fs::write(&b, b"copy").unwrap();
        let run = || trash_duplicates(vec![DupCleanGroup { keep: st(&a), remove: vec![st(&b)] }], false);
        assert_eq!(run().errors.len(), 1);
        fs::write(&a, b"diff").unwrap();
        assert_eq!(run().errors.len(), 1);
        let same = trash_duplicates(vec![DupCleanGroup { keep: st(&b), remove: vec![st(&b)] }], false);
        assert_eq!(same.errors.len(), 1);
        assert!(b.exists());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn rename_exchanges_names_and_reports_each_failure() {
        let d = tmp("ren");
        for n in ["1", "2", "3", "4", "5", "6"] {
            fs::write(d.join(n), n).unwrap();
        }
        let op = |a: &str, b: &str| RenameOp { from: st(&d.join(a)), to: format!("{}{}{}", d.display(), std::path::MAIN_SEPARATOR, b) };
        let r = execute_batch_rename(vec![op("1", "2"), op("2", "1"), op("3", "6"), op("4", "x"), op("5", "x")]);
        assert_eq!(r.iter().map(|x| x.ok).collect::<Vec<_>>(), [true, true, false, false, false]);
        assert_eq!(fs::read(d.join("1")).unwrap(), b"2");
        assert_eq!(fs::read(d.join("6")).unwrap(), b"6");
        for bad in ["a?b", "con.txt", "fin.", "../x"] {
            assert!(!execute_batch_rename(vec![op("3", bad)])[0].ok, "{bad}");
        }
        // 1 cannot take the name of 6, which itself fails: both keep their name.
        let r = execute_batch_rename(vec![op("1", "6"), op("6", "a|b")]);
        assert!(!r[0].ok && !r[1].ok);
        assert_eq!(fs::read(d.join("1")).unwrap(), b"2");
        assert_eq!(fs::read_dir(&d).unwrap().count(), 6);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn folder_shredder_refuses_important_places() {
        if cfg!(windows) {
            assert!(is_system_path(Path::new(r"C:\Windows\x")) && is_system_path(Path::new(r"\\?\D:\Program Files")));
            assert!(!is_system_path(Path::new(r"D:\Photos\Windows\x")));
        }
        // Checks the guard alone: the shredder itself only ever runs on a folder made here.
        let home = dirs::home_dir().unwrap();
        assert!(refuse_important_folder(&home).is_err());
        assert!(refuse_important_folder(home.parent().unwrap()).is_err());
        let d = tmp("shred");
        fs::create_dir_all(d.join("x/y")).unwrap();
        fs::write(d.join("x/y/s.txt"), b"secret").unwrap();
        let r = shred_folder_secure(&st(&d.join("x"))).unwrap();
        assert_eq!((r.files, r.errors.len()), (1, 0));
        assert!(!d.join("x").exists());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn vital_processes_are_recognised() {
        assert!(is_critical_process("lsass.exe") && is_critical_process("CSRSS.EXE"));
        assert!(!is_critical_process("notepad.exe"));
    }


    #[test]
    fn test_shred_and_disk_space_radar() {
        let dir = std::env::temp_dir().join(format!(
            "toolityy_cfs_test_{}",
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(1)
        ));
        let sub = dir.join("photos");
        fs::create_dir_all(&sub).unwrap();
        let f1 = sub.join("vacances.jpg");
        let f2 = dir.join("secret.txt");
        fs::write(&f1, vec![42u8; 2048]).unwrap();
        fs::write(&f2, b"donnees confidentielles 123456").unwrap();

        let rep = analyze_disk_space(dir.to_str().unwrap()).unwrap();
        assert_eq!(rep.file_count, 2);
        assert_eq!(rep.total_bytes, 2048 + 30);
        assert!(!rep.largest_files.is_empty());
        assert_eq!(rep.largest_files[0].name, "vacances.jpg");

        let shredded = shred_file_secure(f2.to_str().unwrap()).unwrap();
        assert!(shredded);
        assert!(!f2.exists());

        let _ = fs::remove_dir_all(&dir);
    }
}
