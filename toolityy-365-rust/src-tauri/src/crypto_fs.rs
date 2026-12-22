use crate::store;
use aes_gcm::aead::{Aead, KeyInit};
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
use std::path::Path;
use std::process::Command;
use std::time::Duration;
use sysinfo::{Disks, Pid, System};
use walkdir::WalkDir;

const MAGIC: &[u8; 4] = b"T365";

fn derive_key(password: &str, salt: &[u8; 16]) -> Result<[u8; 32], String> {
    let params = ScryptParams::new(14, 8, 1, 32).map_err(|e| e.to_string())?;
    let mut key = [0u8; 32];
    scrypt(password.as_bytes(), salt, &params, &mut key).map_err(|e| e.to_string())?;
    Ok(key)
}

pub fn encrypt_disk_file(input_path: &str, output_path: &str, password: &str) -> Result<u64, String> {
    if password.len() < 4 {
        return Err("Mot de passe trop court (minimum 4 caractères).".into());
    }
    let plain = fs::read(input_path).map_err(|e| format!("Lecture impossible : {}", e))?;
    let mut salt = [0u8; 16];
    let mut iv = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut salt);
    rand::thread_rng().fill_bytes(&mut iv);

    let key = derive_key(password, &salt)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(&iv), plain.as_slice())
        .map_err(|_| "Échec de la protection du fichier.".to_string())?;

    let mut out = File::create(output_path).map_err(|e| format!("Création impossible : {}", e))?;
    out.write_all(MAGIC).map_err(|e| e.to_string())?;
    out.write_all(&[1u8]).map_err(|e| e.to_string())?;
    out.write_all(&salt).map_err(|e| e.to_string())?;
    out.write_all(&iv).map_err(|e| e.to_string())?;
    out.write_all(&ciphertext).map_err(|e| e.to_string())?;
    out.flush().map_err(|e| e.to_string())?;
    Ok(fs::metadata(output_path).map(|m| m.len()).unwrap_or(0))
}

pub fn decrypt_disk_file(input_path: &str, output_path: &str, password: &str) -> Result<u64, String> {
    let data = fs::read(input_path).map_err(|e| format!("Lecture impossible : {}", e))?;
    if data.len() < 49 || &data[0..4] != MAGIC {
        return Err("Fichier protégé invalide ou endommagé.".into());
    }
    let mut salt = [0u8; 16];
    salt.copy_from_slice(&data[5..21]);
    let iv = &data[21..33];
    let ciphertext = &data[33..];

    let key = derive_key(password, &salt)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
    let plain = cipher
        .decrypt(Nonce::from_slice(iv), ciphertext)
        .map_err(|_| "Mot de passe incorrect ou fichier modifié.".to_string())?;

    fs::write(output_path, &plain).map_err(|e| format!("Écriture impossible : {}", e))?;
    Ok(plain.len() as u64)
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
}

pub fn scan_duplicates_rayon(folder_path: &str, recursive: bool) -> DupScanResult {
    let t0 = std::time::Instant::now();
    let mut by_size: HashMap<u64, Vec<DupFileItem>> = HashMap::new();
    let mut scanned_files = 0usize;
    let mut total_bytes = 0u64;

    let walker = if recursive { WalkDir::new(folder_path) } else { WalkDir::new(folder_path).max_depth(1) };
    for entry in walker.into_iter().filter_map(|e| e.ok()) {
        if scanned_files >= 15_000 { break; }
        if !entry.file_type().is_file() { continue; }
        let p = entry.path();
        if let Ok(meta) = entry.metadata() {
            let sz = meta.len();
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

    DupScanResult {
        folder_path: folder_path.into(),
        scanned_files,
        total_bytes,
        reclaimable_bytes,
        groups,
        elapsed_ms: t0.elapsed().as_millis(),
    }
}

#[derive(Debug, Serialize)]
pub struct FolderFileEntry {
    pub path: String,
    pub name: String,
    pub ext: String,
    pub size: u64,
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
        if !p.is_file() { continue; }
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

pub fn execute_batch_rename(ops: Vec<RenameOp>) -> Vec<RenameResult> {
    ops.into_iter()
        .map(|op| {
            if op.from == op.to {
                return RenameResult { ok: true, skipped: true, error: None };
            }
            if Path::new(&op.to).exists() && !op.from.eq_ignore_ascii_case(&op.to) {
                return RenameResult { ok: false, skipped: false, error: Some("Un fichier porte déjà ce nom".into()) };
            }
            match fs::rename(&op.from, &op.to) {
                Ok(_) => RenameResult { ok: true, skipped: false, error: None },
                Err(e) => RenameResult { ok: false, skipped: false, error: Some(e.to_string()) },
            }
        })
        .collect()
}

#[derive(Debug, Serialize)]
pub struct SiblingImagesResult {
    pub dir: String,
    pub files: Vec<FolderFileEntry>,
    pub index: isize,
}

pub fn list_sibling_images(file_path: &str) -> SiblingImagesResult {
    list_siblings_by_exts(file_path, &["png", "jpg", "jpeg", "webp", "gif", "bmp", "svg", "ico", "avif"])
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
        &["mp4", "mkv", "webm", "avi", "mov", "m4v", "wmv", "ogv", "mp3", "wav", "flac", "ogg", "m4a", "aac", "opus"],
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
fn detect_gpus() -> Vec<GpuDto> {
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
                        vram_total_mb: vram_mb.filter(|&x| x > 0),
                        temp_c: None,
                    });
                }
            }
            if !gpus.is_empty() {
                return gpus;
            }
        }
    }
    vec![]
}

#[cfg(not(target_os = "windows"))]
fn detect_gpus() -> Vec<GpuDto> {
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
    procs.truncate(120);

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

pub fn kill_process_by_pid(pid_num: u32) -> Result<bool, String> {
    if pid_num == std::process::id() {
        return Err("Impossible d’arrêter Toolityy Suite depuis lui-même.".into());
    }
    let mut sys = System::new();
    sys.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[Pid::from_u32(pid_num)]), true);
    let Some(proc_ref) = sys.process(Pid::from_u32(pid_num)) else {
        return Err("Ce programme est déjà fermé ou introuvable.".into());
    };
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

pub fn read_from_clipboard() -> String {
    arboard::Clipboard::new()
        .ok()
        .and_then(|mut c| c.get_text().ok())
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

    for entry in WalkDir::new(root).into_iter().filter_map(|e| e.ok()) {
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
                let bucket_name = if first_path.is_dir() {
                    first_str.clone()
                } else {
                    "(Fichiers à la racine)".to_string()
                };
                let bucket_path = if first_path.is_dir() {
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
    })
}

pub fn shred_file_secure(file_path: &str) -> Result<bool, String> {
    let p = Path::new(file_path);
    let meta = fs::metadata(p).map_err(|_| "Fichier introuvable.".to_string())?;
    if !meta.is_file() {
        return Err("Seuls les fichiers individuels peuvent être broyés.".into());
    }
    let low = file_path.to_ascii_lowercase().replace('/', "\\");
    if low.contains("\\windows\\")
        || low.contains("\\program files")
        || low.starts_with("/usr/")
        || low.starts_with("/bin/")
        || low.starts_with("/etc/")
        || low.starts_with("/system/")
    {
        return Err("Par sécurité, les dossiers système ne peuvent pas être broyés.".into());
    }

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
                let chunk = (rem as usize).min(buf.len());
                match pass {
                    0 => buf[..chunk].fill(0x00),
                    1 => buf[..chunk].fill(0xFF),
                    _ => rand::thread_rng().fill_bytes(&mut buf[..chunk]),
                }
                f.write_all(&buf[..chunk]).map_err(|e| e.to_string())?;
                rem -= chunk as u64;
            }
            let _ = f.sync_all();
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
