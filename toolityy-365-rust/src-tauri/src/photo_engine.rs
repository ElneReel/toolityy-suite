use crate::store;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{ColorType, DynamicImage, GenericImageView, ImageFormat, Limits, RgbaImage};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use sysinfo::Disks;
use walkdir::WalkDir;

const VISUAL_EXTS: &[&str] = &[
    "jpg", "jpeg", "png", "webp", "bmp", "gif", "tif", "tiff", "ico", "tga", "avif", "svg",
    "toolityy-img",
];
const RAW_EXTS: &[&str] = &["cr2", "cr3", "nef", "arw", "dng", "raf", "orf", "rw2", "pef", "srw"];
const RUST_DECODE_EXTS: &[&str] = &["jpg", "jpeg", "png", "bmp", "tif", "tiff", "ico", "tga"];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhotoExplorerRoot {
    pub id: String,
    pub label: String,
    pub kind: String, // "user" | "drive" | "cloud"
    pub path: String,
    pub total_bytes: u64,
    pub avail_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhotoBreadcrumb {
    pub name: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhotoFolderItem {
    pub name: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PhotoExifSummary {
    pub camera: String,
    pub date_taken: String,
    pub iso: String,
    pub f_number: String,
    pub shutter: String,
    pub focal_length: String,
    pub orientation: u16,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhotoFileEntry {
    pub path: String,
    pub name: String,
    pub ext: String,
    pub size: u64,
    pub modified_ts: i64,
    pub modified_label: String,
    pub width: u32,
    pub height: u32,
    pub is_raw: bool,
    pub is_project: bool,
    pub exif: PhotoExifSummary,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhotoDirListing {
    pub dir: String,
    pub parent_dir: Option<String>,
    pub breadcrumbs: Vec<PhotoBreadcrumb>,
    pub folders: Vec<PhotoFolderItem>,
    pub photos: Vec<PhotoFileEntry>,
    pub raw_count: usize,
    pub truncated: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PhotoBatchJob {
    pub src_path: String,
    pub dest_path: String,
    pub format: String, // "jpg" | "png" | "bmp" | "tiff" | "ico" | "tga"
    pub quality: Option<u8>,
    pub max_edge: Option<u32>,
    pub exact_width: Option<u32>,
    pub exact_height: Option<u32>,
    pub scale_pct: Option<u32>,
    pub overwrite: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhotoBatchItemResult {
    pub src_path: String,
    pub dest_path: String,
    pub ok: bool,
    pub size_before: u64,
    pub size_after: u64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhotoBatchReport {
    pub total: usize,
    pub succeeded: usize,
    pub failed: usize,
    pub bytes_before: u64,
    pub bytes_after: u64,
    pub results: Vec<PhotoBatchItemResult>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhotoEncodeResult {
    pub path: String,
    pub size: u64,
}

pub fn list_explorer_roots() -> Vec<PhotoExplorerRoot> {
    let mut out = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    let mut push_unique = |id: &str, label: &str, kind: &str, p: Option<PathBuf>, total: u64, avail: u64| {
        if let Some(pb) = p {
            if pb.is_dir() {
                let ps = pb.to_string_lossy().to_string();
                let key = ps.to_ascii_lowercase();
                if seen.insert(key) {
                    out.push(PhotoExplorerRoot {
                        id: id.into(),
                        label: label.into(),
                        kind: kind.into(),
                        path: ps,
                        total_bytes: total,
                        avail_bytes: avail,
                    });
                }
            }
        }
    };

    push_unique("pictures", "Images", "user", dirs::picture_dir(), 0, 0);
    push_unique("desktop", "Bureau", "user", dirs::desktop_dir(), 0, 0);
    push_unique("downloads", "Téléchargements", "user", dirs::download_dir(), 0, 0);
    push_unique("documents", "Documents", "user", dirs::document_dir(), 0, 0);

    if let Some(home) = dirs::home_dir() {
        let od = std::env::var("OneDrive").ok().map(PathBuf::from).filter(|p| p.is_dir()).or_else(|| {
            let p = home.join("OneDrive");
            if p.is_dir() { Some(p) } else { None }
        });
        push_unique("onedrive", "OneDrive", "cloud", od, 0, 0);
        for (id, name, candidate) in [
            ("gdrive", "Google Drive", home.join("Google Drive")),
            ("dropbox", "Dropbox", home.join("Dropbox")),
            ("icloud", "iCloud Drive", home.join("iCloudDrive")),
        ] {
            push_unique(id, name, "cloud", Some(candidate), 0, 0);
        }
    }

    let disks = Disks::new_with_refreshed_list();
    for (idx, d) in disks.list().iter().enumerate() {
        let mp = d.mount_point().to_path_buf();
        let mp_str = mp.to_string_lossy().to_string();
        if mp_str.is_empty() {
            continue;
        }
        let vol_name = d.name().to_string_lossy().trim().to_string();
        let clean_mp = mp_str.trim_end_matches(['\\', '/']);
        let label = if vol_name.is_empty() {
            format!("Disque ({})", clean_mp)
        } else {
            format!("{} ({})", vol_name, clean_mp)
        };
        push_unique(
            &format!("drive_{}", idx),
            &label,
            "drive",
            Some(mp),
            d.total_space(),
            d.available_space(),
        );
    }

    out
}

fn is_hidden_or_system_name(name: &str) -> bool {
    if name.starts_with('.') || name.starts_with('$') {
        return true;
    }
    matches!(
        name.to_ascii_lowercase().as_str(),
        "desktop.ini" | "thumbs.db" | "system volume information" | "recovery" | "pagefile.sys" | "hiberfil.sys"
    )
}

fn build_breadcrumbs(dir: &Path) -> Vec<PhotoBreadcrumb> {
    let mut crumbs = Vec::new();
    let mut acc = PathBuf::new();
    for comp in dir.components() {
        acc.push(comp);
        let raw = comp.as_os_str().to_string_lossy().to_string();
        let name = if raw == "\\" || raw == "/" {
            if crumbs.is_empty() {
                "/".to_string()
            } else {
                continue;
            }
        } else {
            raw.trim_end_matches('\\').to_string()
        };
        crumbs.push(PhotoBreadcrumb {
            name,
            path: acc.to_string_lossy().to_string(),
        });
    }
    crumbs
}

fn is_blocked_system_path(p: &Path) -> bool {
    let s = p.to_string_lossy().replace('/', "\\").to_ascii_lowercase();
    if s.contains('\0') {
        return true;
    }
    let blocked = [
        ":\\windows\\", ":\\program files", ":\\programdata", "\\system32\\", "\\syswow64\\",
    ];
    if blocked.iter().any(|b| s.contains(b)) {
        return true;
    }
    let unix_prefixes = ["/etc/", "/usr/", "/bin/", "/sbin/", "/system/", "/var/root/"];
    unix_prefixes.iter().any(|u| s.starts_with(u))
}

fn safe_decode_limits() -> Limits {
    let mut lim = Limits::default();
    lim.max_image_width = Some(16_384);
    lim.max_image_height = Some(16_384);
    lim.max_alloc = Some(512 * 1024 * 1024);
    lim
}

pub fn list_photo_dir(dir_path: &str, recursive: bool, max_items: Option<usize>) -> Result<PhotoDirListing, String> {
    if dir_path.contains('\0') {
        return Err("Chemin invalide.".into());
    }
    let target = if dir_path.trim().is_empty() {
        dirs::picture_dir()
            .or_else(dirs::home_dir)
            .unwrap_or_else(|| PathBuf::from("."))
    } else {
        PathBuf::from(dir_path)
    };

    if !target.is_dir() {
        return Err(format!("Dossier introuvable : {}", target.display()));
    }

    let mut folders = Vec::new();
    let mut photo_paths: Vec<PathBuf> = Vec::new();
    let limit = max_items.unwrap_or(1500).clamp(10, 5000);
    let mut truncated = false;

    if let Ok(rd) = fs::read_dir(&target) {
        for ent in rd.flatten() {
            let name = ent.file_name().to_string_lossy().to_string();
            if is_hidden_or_system_name(&name) {
                continue;
            }
            let p = ent.path();
            if p.is_dir() {
                folders.push(PhotoFolderItem {
                    name,
                    path: p.to_string_lossy().to_string(),
                });
            } else if !recursive && is_supported_photo_path(&p) {
                if photo_paths.len() < limit {
                    photo_paths.push(p);
                } else {
                    truncated = true;
                }
            }
        }
    }

    if recursive {
        for ent in WalkDir::new(&target)
            .max_depth(6)
            .follow_links(false)
            .into_iter()
            .filter_entry(|e| {
                let n = e.file_name().to_string_lossy();
                e.depth() == 0 || !is_hidden_or_system_name(&n)
            })
            .flatten()
        {
            let p = ent.path();
            if p.is_file() && is_supported_photo_path(p) {
                if photo_paths.len() < limit {
                    photo_paths.push(p.to_path_buf());
                } else {
                    truncated = true;
                    break;
                }
            }
        }
    }

    folders.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));

    let mut photos: Vec<PhotoFileEntry> = photo_paths
        .par_iter()
        .filter_map(|p| inspect_photo_entry(p))
        .collect();
    photos.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));

    let raw_count = photos.iter().filter(|p| p.is_raw).count();
    let parent_dir = target
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .filter(|s| !s.is_empty());
    let breadcrumbs = build_breadcrumbs(&target);

    Ok(PhotoDirListing {
        dir: target.to_string_lossy().to_string(),
        parent_dir,
        breadcrumbs,
        folders,
        photos,
        raw_count,
        truncated,
    })
}

fn is_supported_photo_path(p: &Path) -> bool {
    let ext = p
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    VISUAL_EXTS.contains(&ext.as_str()) || RAW_EXTS.contains(&ext.as_str())
}

fn inspect_photo_entry(p: &Path) -> Option<PhotoFileEntry> {
    let meta = fs::metadata(p).ok()?;
    let size = meta.len();
    let modified_dt = meta.modified().ok();
    let modified_ts = modified_dt
        .and_then(|st| st.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let modified_label = modified_dt
        .map(|st| {
            let dt: chrono::DateTime<chrono::Local> = st.into();
            dt.format("%d/%m/%Y %H:%M").to_string()
        })
        .unwrap_or_default();

    let name = p.file_name()?.to_string_lossy().to_string();
    let ext = p
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let is_raw = RAW_EXTS.contains(&ext.as_str());
    let is_project = ext == "toolityy-img";

    let mut width = 0;
    let mut height = 0;
    let mut exif = PhotoExifSummary::default();

    if !is_raw && !is_project {
        let (w, h) = read_image_dimensions_fast(p, &ext);
        width = w;
        height = h;
        if ext == "jpg" || ext == "jpeg" {
            exif = read_jpeg_exif_summary(p);
        }
    } else if is_project {
        if let Ok(mut f) = File::open(p) {
            let mut head = [0u8; 512];
            if let Ok(n) = f.read(&mut head) {
                let s = String::from_utf8_lossy(&head[..n]);
                if let Some(wv) = extract_json_u32(&s, "\"width\"") {
                    width = wv;
                }
                if let Some(hv) = extract_json_u32(&s, "\"height\"") {
                    height = hv;
                }
            }
        }
    }

    Some(PhotoFileEntry {
        path: p.to_string_lossy().to_string(),
        name,
        ext,
        size,
        modified_ts,
        modified_label,
        width,
        height,
        is_raw,
        is_project,
        exif,
    })
}

fn extract_json_u32(src: &str, key: &str) -> Option<u32> {
    let idx = src.find(key)?;
    let rest = &src[idx + key.len()..];
    let colon = rest.find(':')?;
    let digits: String = rest[colon + 1..]
        .trim_start()
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect();
    digits.parse().ok()
}

pub fn read_image_dimensions_fast(path: &Path, ext: &str) -> (u32, u32) {
    if ext == "webp" {
        if let Some(dims) = sniff_webp_dimensions(path) {
            return dims;
        }
    }
    if ext == "gif" {
        if let Some(dims) = sniff_gif_dimensions(path) {
            return dims;
        }
    }
    image::image_dimensions(path).unwrap_or((0, 0))
}

fn sniff_gif_dimensions(path: &Path) -> Option<(u32, u32)> {
    let mut f = File::open(path).ok()?;
    let mut b = [0u8; 10];
    f.read_exact(&mut b).ok()?;
    if &b[0..3] != b"GIF" {
        return None;
    }
    Some((
        u16::from_le_bytes([b[6], b[7]]) as u32,
        u16::from_le_bytes([b[8], b[9]]) as u32,
    ))
}

fn sniff_webp_dimensions(path: &Path) -> Option<(u32, u32)> {
    let mut f = File::open(path).ok()?;
    let mut b = [0u8; 30];
    let n = f.read(&mut b).ok()?;
    if n < 30 || &b[0..4] != b"RIFF" || &b[8..12] != b"WEBP" {
        return None;
    }
    match &b[12..16] {
        b"VP8X" => {
            let w = 1 + (u32::from_le_bytes([b[24], b[25], b[26], 0]));
            let h = 1 + (u32::from_le_bytes([b[27], b[28], b[29], 0]));
            Some((w, h))
        }
        b"VP8L" => {
            let bits = u32::from_le_bytes([b[21], b[22], b[23], b[24]]);
            Some(((bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1))
        }
        b"VP8 " => {
            if b[23] == 0x9d && b[24] == 0x01 && b[25] == 0x2a {
                let w = (u16::from_le_bytes([b[26], b[27]]) & 0x3FFF) as u32;
                let h = (u16::from_le_bytes([b[28], b[29]]) & 0x3FFF) as u32;
                Some((w, h))
            } else {
                None
            }
        }
        _ => None,
    }
}

pub fn parse_exif_from_tiff_bytes(tiff: &[u8]) -> PhotoExifSummary {
    let mut out = PhotoExifSummary {
        orientation: 1,
        ..Default::default()
    };
    if tiff.len() < 8 {
        return out;
    }
    let le = match &tiff[0..2] {
        b"II" => true,
        b"MM" => false,
        _ => return out,
    };
    let u16_at = |off: usize| -> Option<u16> {
        let s = tiff.get(off..off + 2)?;
        Some(if le {
            u16::from_le_bytes([s[0], s[1]])
        } else {
            u16::from_be_bytes([s[0], s[1]])
        })
    };
    let u32_at = |off: usize| -> Option<u32> {
        let s = tiff.get(off..off + 4)?;
        Some(if le {
            u32::from_le_bytes([s[0], s[1], s[2], s[3]])
        } else {
            u32::from_be_bytes([s[0], s[1], s[2], s[3]])
        })
    };
    let read_ascii = |val_off: usize, count: u32, raw_4: &[u8]| -> String {
        let bytes = if count <= 4 {
            &raw_4[..count as usize]
        } else {
            match tiff.get(val_off..val_off.saturating_add(count as usize)) {
                Some(b) => b,
                None => return String::new(),
            }
        };
        String::from_utf8_lossy(bytes)
            .trim_end_matches('\0')
            .trim()
            .to_string()
    };
    let read_rational = |val_off: usize| -> Option<(u32, u32)> {
        let num = u32_at(val_off)?;
        let den = u32_at(val_off + 4)?;
        if den == 0 {
            None
        } else {
            Some((num, den))
        }
    };

    let ifd0_off = match u32_at(4) {
        Some(o) => o as usize,
        None => return out,
    };

    let mut make = String::new();
    let mut model = String::new();
    let mut exif_ifd_off: Option<usize> = None;

    let parse_ifd = |start: usize, cb: &mut dyn FnMut(u16, u16, u32, &[u8], usize)| {
        let Some(cnt) = u16_at(start) else { return; };
        for i in 0..cnt.min(128) as usize {
            let e = start + 2 + i * 12;
            let Some(tag) = u16_at(e) else { break; };
            let Some(typ) = u16_at(e + 2) else { break; };
            let Some(count) = u32_at(e + 4) else { break; };
            let Some(raw_4) = tiff.get(e + 8..e + 12) else { break; };
            let val_off = u32_at(e + 8).unwrap_or(0) as usize;
            cb(tag, typ, count, raw_4, val_off);
        }
    };

    parse_ifd(ifd0_off, &mut |tag, typ, count, raw_4, val_off| {
        match tag {
            0x010F if typ == 2 => make = read_ascii(val_off, count, raw_4),
            0x0110 if typ == 2 => model = read_ascii(val_off, count, raw_4),
            0x0112 => {
                if count >= 1 {
                    out.orientation = if le {
                        u16::from_le_bytes([raw_4[0], raw_4[1]])
                    } else {
                        u16::from_be_bytes([raw_4[0], raw_4[1]])
                    };
                }
            }
            0x0132 if typ == 2 && out.date_taken.is_empty() => {
                out.date_taken = read_ascii(val_off, count, raw_4);
            }
            0x8769 => exif_ifd_off = Some(val_off),
            _ => {}
        }
    });

    if let Some(sub_off) = exif_ifd_off {
        parse_ifd(sub_off, &mut |tag, typ, count, raw_4, val_off| {
            match tag {
                0x9003 if typ == 2 => {
                    let s = read_ascii(val_off, count, raw_4);
                    if !s.is_empty() {
                        out.date_taken = s;
                    }
                }
                0x8827 => {
                    let iso = if le {
                        u16::from_le_bytes([raw_4[0], raw_4[1]])
                    } else {
                        u16::from_be_bytes([raw_4[0], raw_4[1]])
                    };
                    if iso > 0 {
                        out.iso = format!("ISO {}", iso);
                    }
                }
                0x829D if typ == 5 => {
                    if let Some((n, d)) = read_rational(val_off) {
                        let f = (n as f64) / (d as f64);
                        out.f_number = if (f - f.round()).abs() < 0.05 {
                            format!("f/{:.0}", f)
                        } else {
                            format!("f/{:.1}", f)
                        };
                    }
                }
                0x829A if typ == 5 => {
                    if let Some((n, d)) = read_rational(val_off) {
                        if n >= d {
                            out.shutter = format!("{:.1} s", (n as f64) / (d as f64));
                        } else if n > 0 {
                            let denom = ((d as f64) / (n as f64)).round() as u32;
                            out.shutter = format!("1/{} s", denom.max(1));
                        }
                    }
                }
                0x920A if typ == 5 => {
                    if let Some((n, d)) = read_rational(val_off) {
                        out.focal_length = format!("{} mm", ((n as f64) / (d as f64)).round() as u32);
                    }
                }
                _ => {}
            }
        });
    }

    if !model.is_empty() {
        if !make.is_empty() && !model.to_ascii_lowercase().starts_with(&make.to_ascii_lowercase()) {
            out.camera = format!("{} {}", make, model);
        } else {
            out.camera = model;
        }
    } else if !make.is_empty() {
        out.camera = make;
    }
    out
}

pub fn read_jpeg_exif_summary(path: &Path) -> PhotoExifSummary {
    let Ok(mut f) = File::open(path) else {
        return PhotoExifSummary::default();
    };
    let mut soi = [0u8; 2];
    if f.read_exact(&mut soi).is_err() || soi != [0xFF, 0xD8] {
        return PhotoExifSummary::default();
    }
    for _ in 0..24 {
        let mut hdr = [0u8; 4];
        if f.read_exact(&mut hdr).is_err() {
            break;
        }
        if hdr[0] != 0xFF {
            break;
        }
        let marker = hdr[1];
        if marker == 0xDA || marker == 0xD9 {
            break;
        }
        let seg_len = u16::from_be_bytes([hdr[2], hdr[3]]) as usize;
        if seg_len < 2 {
            break;
        }
        let payload_len = seg_len - 2;
        if marker == 0xE1 && payload_len <= 131_072 {
            let mut buf = vec![0u8; payload_len];
            if f.read_exact(&mut buf).is_err() {
                break;
            }
            if buf.starts_with(b"Exif\0\0") && buf.len() > 14 {
                return parse_exif_from_tiff_bytes(&buf[6..]);
            }
        } else if f.seek(SeekFrom::Current(payload_len as i64)).is_err() {
            break;
        }
    }
    PhotoExifSummary::default()
}

fn apply_exif_orientation(img: DynamicImage, orientation: u16) -> DynamicImage {
    match orientation {
        2 => img.fliph(),
        3 => img.rotate180(),
        4 => img.flipv(),
        5 => img.rotate90().fliph(),
        6 => img.rotate90(),
        7 => img.rotate270().fliph(),
        8 => img.rotate270(),
        _ => img,
    }
}

fn thumb_cache_dir() -> PathBuf {
    let dir = store::get_appdata_root().join("photo-thumbs");
    let _ = fs::create_dir_all(&dir);
    dir
}

fn mime_for_ext(ext: &str) -> &'static str {
    match ext {
        "png" => "image/png",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        "tif" | "tiff" => "image/tiff",
        _ => "image/jpeg",
    }
}

pub fn get_thumbnails_batch(paths: Vec<String>, max_size: u32) -> HashMap<String, String> {
    let size_px = max_size.clamp(64, 640);
    let cache_root = thumb_cache_dir();

    paths
        .par_iter()
        .take(64)
        .filter_map(|p_str| {
            let p = Path::new(p_str);
            let meta = fs::metadata(p).ok()?;
            let len = meta.len();
            let mtime = meta
                .modified()
                .ok()
                .and_then(|st| st.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let ext = p
                .extension()
                .and_then(|s| s.to_str())
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_default();

            if !RUST_DECODE_EXTS.contains(&ext.as_str()) {
                if VISUAL_EXTS.contains(&ext.as_str()) && ext != "toolityy-img" && len <= 6 * 1024 * 1024 {
                    let bytes = fs::read(p).ok()?;
                    return Some((
                        p_str.clone(),
                        format!("data:{};base64,{}", mime_for_ext(&ext), B64.encode(&bytes)),
                    ));
                }
                return None;
            }

            let mut hasher = Sha256::new();
            hasher.update(p_str.as_bytes());
            hasher.update(len.to_le_bytes());
            hasher.update(mtime.to_le_bytes());
            hasher.update(size_px.to_le_bytes());
            let key = hex::encode(hasher.finalize());
            let jpg_cache = cache_root.join(format!("{}.jpg", key));
            let png_cache = cache_root.join(format!("{}.png", key));

            if jpg_cache.is_file() {
                if let Ok(bytes) = fs::read(&jpg_cache) {
                    return Some((
                        p_str.clone(),
                        format!("data:image/jpeg;base64,{}", B64.encode(&bytes)),
                    ));
                }
            } else if png_cache.is_file() {
                if let Ok(bytes) = fs::read(&png_cache) {
                    return Some((
                        p_str.clone(),
                        format!("data:image/png;base64,{}", B64.encode(&bytes)),
                    ));
                }
            }

            let file = File::open(p).ok()?;
            let mut reader = image::ImageReader::new(BufReader::new(file))
                .with_guessed_format()
                .ok()?;
            reader.limits(safe_decode_limits());
            let mut img = reader.decode().ok()?;

            if ext == "jpg" || ext == "jpeg" {
                let ori = read_jpeg_exif_summary(p).orientation;
                if ori > 1 {
                    img = apply_exif_orientation(img, ori);
                }
            }

            let thumb = img.resize(size_px, size_px, FilterType::Triangle);
            let has_alpha = matches!(
                thumb.color(),
                ColorType::Rgba8 | ColorType::La8 | ColorType::Rgba16 | ColorType::La16 | ColorType::Rgba32F
            );

            let mut buf = Vec::new();
            if has_alpha && ext == "png" {
                let rgba = thumb.to_rgba8();
                let mut cur = std::io::Cursor::new(&mut buf);
                DynamicImage::ImageRgba8(rgba)
                    .write_to(&mut cur, ImageFormat::Png)
                    .ok()?;
                let _ = fs::write(&png_cache, &buf);
                return Some((
                    p_str.clone(),
                    format!("data:image/png;base64,{}", B64.encode(&buf)),
                ));
            }

            let rgb = thumb.to_rgb8();
            let mut enc = JpegEncoder::new_with_quality(&mut buf, 82);
            enc.encode_image(&rgb).ok()?;
            let _ = fs::write(&jpg_cache, &buf);
            Some((
                p_str.clone(),
                format!("data:image/jpeg;base64,{}", B64.encode(&buf)),
            ))
        })
        .collect()
}

fn parse_target_format(fmt: &str) -> Result<ImageFormat, String> {
    match fmt.to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" | "image/jpeg" => Ok(ImageFormat::Jpeg),
        "png" | "image/png" => Ok(ImageFormat::Png),
        "bmp" | "image/bmp" => Ok(ImageFormat::Bmp),
        "tif" | "tiff" | "image/tiff" => Ok(ImageFormat::Tiff),
        "ico" | "image/x-icon" => Ok(ImageFormat::Ico),
        "tga" | "image/x-tga" => Ok(ImageFormat::Tga),
        other => Err(format!("Format natif non supporté par le moteur Rust : {}", other)),
    }
}

fn unique_dest_path(path: &Path, overwrite: bool) -> PathBuf {
    if overwrite || !path.exists() {
        return path.to_path_buf();
    }
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("photo");
    let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("");
    for i in 1..1000 {
        let candidate = if ext.is_empty() {
            parent.join(format!("{}_{}", stem, i))
        } else {
            parent.join(format!("{}_{}.{}", stem, i, ext))
        };
        if !candidate.exists() {
            return candidate;
        }
    }
    path.to_path_buf()
}

/// JPEG and BMP have no transparency: show it on white, as on paper.
fn flatten_on_white(img: DynamicImage) -> image::RgbImage {
    if !img.color().has_alpha() {
        return img.to_rgb8();
    }
    let rgba = img.to_rgba8();
    image::RgbImage::from_fn(rgba.width(), rgba.height(), |x, y| {
        let [r, g, b, a] = rgba.get_pixel(x, y).0;
        let on_white = |v: u8| ((v as u32 * a as u32 + 255 * (255 - a as u32) + 127) / 255) as u8;
        image::Rgb([on_white(r), on_white(g), on_white(b)])
    })
}

fn write_dynamic_image(img: DynamicImage, dest: &Path, fmt: ImageFormat, quality: u8) -> Result<u64, String> {
    if is_blocked_system_path(dest) {
        return Err("Écriture bloquée dans un dossier système protégé.".into());
    }
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    // Encoded in memory first: a failure or a full disk must not destroy the
    // file being replaced.
    let mut writer = std::io::Cursor::new(Vec::new());

    match fmt {
        ImageFormat::Jpeg => {
            let rgb = flatten_on_white(img);
            let mut enc = JpegEncoder::new_with_quality(&mut writer, quality.clamp(30, 100));
            enc.encode_image(&rgb).map_err(|e| e.to_string())?;
        }
        ImageFormat::Ico => {
            let ico_img = if img.width() > 256 || img.height() > 256 {
                img.resize(256, 256, FilterType::Lanczos3)
            } else {
                img
            };
            ico_img.write_to(&mut writer, ImageFormat::Ico).map_err(|e| e.to_string())?;
        }
        ImageFormat::Bmp => {
            DynamicImage::ImageRgb8(flatten_on_white(img))
                .write_to(&mut writer, ImageFormat::Bmp)
                .map_err(|e| e.to_string())?;
        }
        other => {
            img.write_to(&mut writer, other).map_err(|e| e.to_string())?;
        }
    }
    crate::store::write_atomic(dest, writer.get_ref())?;
    Ok(fs::metadata(dest).map(|m| m.len()).unwrap_or(0))
}

pub fn encode_rgba_to_file(
    rgba_bytes: Vec<u8>,
    width: u32,
    height: u32,
    output_path: &str,
    format: &str,
    quality: u8,
) -> Result<PhotoEncodeResult, String> {
    let fmt = parse_target_format(format)?;
    let img_buf = RgbaImage::from_raw(width, height, rgba_bytes)
        .ok_or_else(|| "Tampon RGBA invalide pour l'encodage.".to_string())?;
    let dest = PathBuf::from(output_path);
    let size = write_dynamic_image(DynamicImage::ImageRgba8(img_buf), &dest, fmt, quality)?;
    Ok(PhotoEncodeResult {
        path: dest.to_string_lossy().to_string(),
        size,
    })
}

pub fn batch_convert_photos(jobs: Vec<PhotoBatchJob>) -> PhotoBatchReport {
    let results: Vec<PhotoBatchItemResult> = jobs
        .par_iter()
        .map(|job| {
            let src = Path::new(&job.src_path);
            let size_before = fs::metadata(src).map(|m| m.len()).unwrap_or(0);
            let fmt = match parse_target_format(&job.format) {
                Ok(f) => f,
                Err(e) => {
                    return PhotoBatchItemResult {
                        src_path: job.src_path.clone(),
                        dest_path: job.dest_path.clone(),
                        ok: false,
                        size_before,
                        size_after: 0,
                        error: Some(e),
                    };
                }
            };

            let file = match File::open(src) {
                Ok(f) => f,
                Err(e) => {
                    return PhotoBatchItemResult {
                        src_path: job.src_path.clone(),
                        dest_path: job.dest_path.clone(),
                        ok: false,
                        size_before,
                        size_after: 0,
                        error: Some(format!("Lecture impossible : {}", e)),
                    };
                }
            };

            let reader = match image::ImageReader::new(BufReader::new(file)).with_guessed_format() {
                Ok(mut r) => {
                    r.limits(safe_decode_limits());
                    r
                }
                Err(e) => {
                    return PhotoBatchItemResult {
                        src_path: job.src_path.clone(),
                        dest_path: job.dest_path.clone(),
                        ok: false,
                        size_before,
                        size_after: 0,
                        error: Some(format!("Format illisible : {}", e)),
                    };
                }
            };

            let mut img = match reader.decode() {
                Ok(im) => im,
                Err(e) => {
                    return PhotoBatchItemResult {
                        src_path: job.src_path.clone(),
                        dest_path: job.dest_path.clone(),
                        ok: false,
                        size_before,
                        size_after: 0,
                        error: Some(format!("Décodage impossible : {}", e)),
                    };
                }
            };

            let ext = src
                .extension()
                .and_then(|s| s.to_str())
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_default();
            if ext == "jpg" || ext == "jpeg" {
                let ori = read_jpeg_exif_summary(src).orientation;
                if ori > 1 {
                    img = apply_exif_orientation(img, ori);
                }
            }

            if let (Some(ew), Some(eh)) = (job.exact_width, job.exact_height) {
                if ew > 0 && eh > 0 {
                    img = img.resize_exact(ew, eh, FilterType::Lanczos3);
                }
            } else if let Some(pct) = job.scale_pct {
                if pct > 0 && pct != 100 {
                    let (w, h) = img.dimensions();
                    let nw = ((w as u64 * pct as u64) / 100).max(16) as u32;
                    let nh = ((h as u64 * pct as u64) / 100).max(16) as u32;
                    img = img.resize_exact(nw, nh, FilterType::Lanczos3);
                }
            } else if let Some(me) = job.max_edge {
                let (w, h) = img.dimensions();
                if me > 0 && (w > me || h > me) {
                    img = img.resize(me, me, FilterType::Lanczos3);
                }
            }

            let dest = unique_dest_path(Path::new(&job.dest_path), job.overwrite.unwrap_or(false));
            match write_dynamic_image(img, &dest, fmt, job.quality.unwrap_or(92)) {
                Ok(size_after) => PhotoBatchItemResult {
                    src_path: job.src_path.clone(),
                    dest_path: dest.to_string_lossy().to_string(),
                    ok: true,
                    size_before,
                    size_after,
                    error: None,
                },
                Err(e) => PhotoBatchItemResult {
                    src_path: job.src_path.clone(),
                    dest_path: dest.to_string_lossy().to_string(),
                    ok: false,
                    size_before,
                    size_after: 0,
                    error: Some(e),
                },
            }
        })
        .collect();

    let total = results.len();
    let succeeded = results.iter().filter(|r| r.ok).count();
    let failed = total - succeeded;
    let bytes_before = results.iter().filter(|r| r.ok).map(|r| r.size_before).sum();
    let bytes_after = results.iter().filter(|r| r.ok).map(|r| r.size_after).sum();

    PhotoBatchReport {
        total,
        succeeded,
        failed,
        bytes_before,
        bytes_after,
        results,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transparency_becomes_white_and_the_old_file_is_replaced() {
        let img = RgbaImage::from_fn(2, 1, |x, _| image::Rgba([10, 20, 30, if x == 0 { 0 } else { 255 }]));
        let flat = flatten_on_white(DynamicImage::ImageRgba8(img.clone()));
        assert_eq!((flat.get_pixel(0, 0).0, flat.get_pixel(1, 0).0), ([255; 3], [10, 20, 30]));
        let d = std::env::temp_dir().join(format!("toolityy_photo_{}", std::process::id()));
        fs::create_dir_all(&d).unwrap();
        let out = d.join("a.png");
        fs::write(&out, b"old").unwrap();
        assert!(write_dynamic_image(DynamicImage::ImageRgba8(img), &out, ImageFormat::Png, 90).unwrap() > 20);
        assert_eq!(image::open(&out).unwrap().width(), 2);
        assert_eq!(fs::read_dir(&d).unwrap().count(), 1);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn exif_parser_extracts_make_model_iso_and_orientation() {
        // Minimal little-endian TIFF structure with Make, Model, Orientation (6), ExifIFD pointer, ISO 400
        let mut tiff = Vec::new();
        tiff.extend_from_slice(b"II");
        tiff.extend_from_slice(&42u16.to_le_bytes());
        tiff.extend_from_slice(&8u32.to_le_bytes()); // IFD0 offset = 8

        // IFD0: 4 entries -> size = 2 + 4*12 + 4 = 54 (ends at 8+54 = 62)
        tiff.extend_from_slice(&4u16.to_le_bytes());
        // Entry 1: Make (0x010F), ASCII (2), count 5 ("Sony\0"), offset 62
        tiff.extend_from_slice(&0x010Fu16.to_le_bytes());
        tiff.extend_from_slice(&2u16.to_le_bytes());
        tiff.extend_from_slice(&5u32.to_le_bytes());
        tiff.extend_from_slice(&62u32.to_le_bytes());
        // Entry 2: Model (0x0110), ASCII (2), count 4 ("A7M4" inline!)
        tiff.extend_from_slice(&0x0110u16.to_le_bytes());
        tiff.extend_from_slice(&2u16.to_le_bytes());
        tiff.extend_from_slice(&4u32.to_le_bytes());
        tiff.extend_from_slice(b"A7M4");
        // Entry 3: Orientation (0x0112), SHORT (3), count 1, value 6
        tiff.extend_from_slice(&0x0112u16.to_le_bytes());
        tiff.extend_from_slice(&3u16.to_le_bytes());
        tiff.extend_from_slice(&1u32.to_le_bytes());
        tiff.extend_from_slice(&6u16.to_le_bytes());
        tiff.extend_from_slice(&0u16.to_le_bytes());
        // Entry 4: ExifIFD pointer (0x8769), LONG (4), count 1, offset 68
        tiff.extend_from_slice(&0x8769u16.to_le_bytes());
        tiff.extend_from_slice(&4u16.to_le_bytes());
        tiff.extend_from_slice(&1u32.to_le_bytes());
        tiff.extend_from_slice(&68u32.to_le_bytes());
        // Next IFD = 0
        tiff.extend_from_slice(&0u32.to_le_bytes());
        // Offset 62..68: "Sony\0\0"
        tiff.extend_from_slice(b"Sony\0\0");
        // Offset 68: ExifIFD (1 entry -> ISO 400)
        tiff.extend_from_slice(&1u16.to_le_bytes());
        tiff.extend_from_slice(&0x8827u16.to_le_bytes());
        tiff.extend_from_slice(&3u16.to_le_bytes());
        tiff.extend_from_slice(&1u32.to_le_bytes());
        tiff.extend_from_slice(&400u16.to_le_bytes());
        tiff.extend_from_slice(&0u16.to_le_bytes());
        tiff.extend_from_slice(&0u32.to_le_bytes());

        let parsed = parse_exif_from_tiff_bytes(&tiff);
        assert_eq!(parsed.camera, "Sony A7M4");
        assert_eq!(parsed.orientation, 6);
        assert_eq!(parsed.iso, "ISO 400");
    }

    #[test]
    fn batch_convert_and_rgba_encode_work_across_formats() {
        let tmp = std::env::temp_dir().join(format!("t365_photo_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();

        // Write a tiny 8x8 RGBA test image as PNG via encode_rgba_to_file
        let rgba = vec![180u8; 8 * 8 * 4];
        let png_path = tmp.join("sample.png");
        let res = encode_rgba_to_file(
            rgba,
            8,
            8,
            &png_path.to_string_lossy(),
            "png",
            92,
        )
        .unwrap();
        assert!(res.size > 0);

        // Batch convert PNG -> JPG, BMP, TIFF, ICO
        let jobs = vec![
            PhotoBatchJob {
                src_path: png_path.to_string_lossy().to_string(),
                dest_path: tmp.join("out.jpg").to_string_lossy().to_string(),
                format: "jpg".into(),
                quality: Some(85),
                max_edge: None,
                exact_width: None,
                exact_height: None,
                scale_pct: None,
                overwrite: Some(true),
            },
            PhotoBatchJob {
                src_path: png_path.to_string_lossy().to_string(),
                dest_path: tmp.join("out.tiff").to_string_lossy().to_string(),
                format: "tiff".into(),
                quality: None,
                max_edge: Some(4),
                exact_width: None,
                exact_height: None,
                scale_pct: None,
                overwrite: Some(true),
            },
            PhotoBatchJob {
                src_path: png_path.to_string_lossy().to_string(),
                dest_path: tmp.join("out.bmp").to_string_lossy().to_string(),
                format: "bmp".into(),
                quality: None,
                max_edge: None,
                exact_width: None,
                exact_height: None,
                scale_pct: None,
                overwrite: Some(true),
            },
        ];

        let report = batch_convert_photos(jobs);
        assert_eq!(report.total, 3);
        assert_eq!(report.succeeded, 3);
        assert_eq!(report.failed, 0);
        assert_eq!(read_image_dimensions_fast(&tmp.join("out.tiff"), "tiff"), (4, 4));

        // Directory listing + thumbnail generation
        let listing = list_photo_dir(&tmp.to_string_lossy(), false, None).unwrap();
        assert_eq!(listing.photos.len(), 4);
        let thumbs = get_thumbnails_batch(vec![png_path.to_string_lossy().to_string()], 128);
        assert!(thumbs.get(&png_path.to_string_lossy().to_string()).unwrap().starts_with("data:image/png;base64,"));

        let _ = fs::remove_dir_all(&tmp);
    }
}
