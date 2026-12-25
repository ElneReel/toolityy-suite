//! Best-effort recovery of deleted files. The source volume is only ever read.
//!
//! Two methods:
//! - quick: walks the NTFS file table for deleted entries (keeps names);
//! - deep: looks for known file signatures in the raw volume (no names, and
//!   only works for files stored in one piece).

use crate::elevated::Reporter;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

const MAX_ITEMS: usize = 20_000;
const MIB: usize = 1024 * 1024;

pub trait Source {
    fn read_at(&mut self, off: u64, buf: &mut [u8]) -> io::Result<()>;
}

/// Raw volumes only accept reads aligned on sectors.
struct RawVolume {
    file: File,
    scratch: Vec<u8>,
}

impl Source for RawVolume {
    fn read_at(&mut self, off: u64, buf: &mut [u8]) -> io::Result<()> {
        use std::io::{Read, Seek, SeekFrom};
        const A: u64 = 4096;
        let start = off / A * A;
        let end = (off + buf.len() as u64).div_ceil(A) * A;
        self.scratch.resize((end - start) as usize, 0);
        self.file.seek(SeekFrom::Start(start))?;
        let mut got = 0;
        while got < self.scratch.len() {
            let n = self.file.read(&mut self.scratch[got..])?;
            if n == 0 {
                break;
            }
            got += n;
        }
        let skip = (off - start) as usize;
        if got < skip + buf.len() {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        buf.copy_from_slice(&self.scratch[skip..skip + buf.len()]);
        Ok(())
    }
}

fn open_volume(letter: char) -> Result<RawVolume, String> {
    let file = File::open(format!("\\\\.\\{}:", letter))
        .map_err(|e| format!("Lecture du disque {}: impossible : {}", letter, e))?;
    Ok(RawVolume { file, scratch: Vec::new() })
}

pub fn drive_letter(s: &str) -> Result<char, String> {
    let mut c = s.chars();
    match (c.next(), c.next(), c.next()) {
        (Some(l), Some(':'), None | Some('\\') | Some('/')) if l.is_ascii_alphabetic() => Ok(l.to_ascii_uppercase()),
        _ => Err("Choisissez un disque avec une lettre (par exemple E:).".into()),
    }
}

/// Drive letter of a folder once links and `subst` drives are resolved.
pub fn real_drive_letter(dir: &Path) -> Result<char, String> {
    let real = fs::canonicalize(dir).map_err(|e| format!("Dossier de destination inaccessible : {}", e))?;
    let txt = real.to_string_lossy();
    drive_letter(txt.strip_prefix("\\\\?\\").unwrap_or(&txt))
}

// ------------------------------------------------------------------ NTFS

fn le(b: &[u8], off: usize, n: usize) -> Option<u64> {
    let s = b.get(off..off.checked_add(n)?)?;
    Some(s.iter().rev().fold(0u64, |a, &x| (a << 8) | x as u64))
}

#[derive(Debug, Clone, PartialEq)]
struct Run {
    /// None for a sparse range.
    lcn: Option<u64>,
    len: u64,
}

fn parse_runs(mut b: &[u8]) -> Option<Vec<Run>> {
    let mut out = Vec::new();
    let mut lcn = 0i64;
    loop {
        let head = *b.first()?;
        if head == 0 {
            return Some(out);
        }
        let (nl, no) = ((head & 15) as usize, (head >> 4) as usize);
        if nl == 0 || nl > 8 || no > 8 {
            return None;
        }
        let len = le(b, 1, nl)?;
        if len == 0 || len > 1 << 40 {
            return None;
        }
        if no == 0 {
            out.push(Run { lcn: None, len });
        } else {
            let raw = le(b, 1 + nl, no)?;
            let shift = 64 - 8 * no as u32;
            lcn = lcn.checked_add(((raw << shift) as i64) >> shift)?;
            out.push(Run { lcn: Some(u64::try_from(lcn).ok()?), len });
        }
        b = b.get(1 + nl + no..)?;
    }
}

#[derive(Debug, Clone)]
enum Data {
    Resident(Vec<u8>),
    Runs { runs: Vec<Run>, size: u64, valid: u64 },
    /// Compressed, encrypted or split over several records.
    Unsupported(u64),
}

#[derive(Debug, Clone)]
struct Record {
    in_use: bool,
    is_dir: bool,
    seq: u16,
    is_base: bool,
    name: String,
    parent: u64,
    parent_seq: u16,
    changed: u64,
    data: Option<Data>,
}

/// Restores the two bytes NTFS replaces at the end of each 512-byte block, and
/// checks them: a mismatch means a torn or foreign record.
fn apply_fixup(r: &mut [u8]) -> Option<()> {
    if r.get(..4)? != b"FILE" {
        return None;
    }
    let (off, count) = (le(r, 4, 2)? as usize, le(r, 6, 2)? as usize);
    if count < 2 || (count - 1) * 512 > r.len() {
        return None;
    }
    let usn = [*r.get(off)?, *r.get(off + 1)?];
    for i in 1..count {
        let fix = [*r.get(off + 2 * i)?, *r.get(off + 2 * i + 1)?];
        let tail = r.get_mut(i * 512 - 2..i * 512)?;
        if tail != usn {
            return None;
        }
        tail.copy_from_slice(&fix);
    }
    Some(())
}

fn parse_record(r: &mut [u8]) -> Option<Record> {
    apply_fixup(r)?;
    let flags = le(r, 0x16, 2)?;
    let mut rec = Record {
        in_use: flags & 1 != 0,
        is_dir: flags & 2 != 0,
        seq: le(r, 0x10, 2)? as u16,
        is_base: le(r, 0x20, 8)? == 0,
        name: String::new(),
        parent: 0,
        parent_seq: 0,
        changed: 0,
        data: None,
    };
    let mut off = le(r, 0x14, 2)? as usize;
    let mut best_ns = u8::MAX;
    let mut split = false;
    while let Some(kind) = le(r, off, 4) {
        if kind == 0xFFFF_FFFF {
            break;
        }
        let len = le(r, off + 4, 4)? as usize;
        if len < 24 || off + len > r.len() {
            break;
        }
        let a = &r[off..off + len];
        let resident = a[8] == 0;
        let content = || {
            let (n, o) = (le(a, 0x10, 4)? as usize, le(a, 0x14, 2)? as usize);
            a.get(o..o.checked_add(n)?)
        };
        match kind {
            0x10 if resident => rec.changed = content().and_then(|c| le(c, 0x10, 8)).unwrap_or(0),
            0x20 => split = true,
            0x30 if resident => {
                if let Some(c) = content() {
                    let n = *c.get(0x40)? as usize;
                    // Prefer the long name over the 8.3 one (namespace 2).
                    let rank = if *c.get(0x41)? == 2 { 1 } else { 0 };
                    if rank < best_ns {
                        let units: Vec<u16> =
                            c.get(0x42..0x42 + 2 * n)?.chunks(2).map(|x| u16::from_le_bytes([x[0], x[1]])).collect();
                        rec.name = String::from_utf16_lossy(&units);
                        let parent = le(c, 0, 8)?;
                        rec.parent = parent & 0xFFFF_FFFF_FFFF;
                        rec.parent_seq = (parent >> 48) as u16;
                        best_ns = rank;
                    }
                }
            }
            // Unnamed stream only: named ones are metadata such as Zone.Identifier.
            0x80 if a[9] == 0 => {
                rec.data = Some(if resident {
                    Data::Resident(content()?.to_vec())
                } else {
                    let size = le(a, 0x30, 8)?;
                    let odd = le(a, 0x0C, 2)? & 0x40FF != 0 || le(a, 0x10, 8)? != 0;
                    match a.get(le(a, 0x20, 2)? as usize..).and_then(parse_runs) {
                        Some(runs) if !odd => Data::Runs { runs, size, valid: le(a, 0x38, 8)? },
                        _ => Data::Unsupported(size),
                    }
                });
            }
            _ => {}
        }
        off += len;
    }
    if split {
        if let Some(Data::Runs { runs, size, .. }) = &rec.data {
            let covered: u64 = runs.iter().map(|x| x.len).sum();
            // 512 bytes is the smallest possible cluster.
            if covered.saturating_mul(512) < *size {
                rec.data = Some(Data::Unsupported(*size));
            }
        }
    }
    Some(rec)
}

struct Ntfs<S: Source> {
    src: S,
    cluster: u64,
    record: usize,
    clusters: u64,
    mft: Vec<Run>,
    mft_size: u64,
    /// The file table itself is split over several records we do not follow.
    mft_partial: bool,
    bitmap: Vec<u8>,
}

impl<S: Source> Ntfs<S> {
    fn open(mut src: S) -> Result<Self, String> {
        let bad = || "Ce disque n’est pas au format NTFS : utilisez l’analyse approfondie.".to_string();
        let mut boot = [0u8; 512];
        src.read_at(0, &mut boot).map_err(|e| format!("Lecture impossible : {}", e))?;
        if &boot[3..11] != b"NTFS    " {
            return Err(bad());
        }
        let sector = le(&boot, 0x0B, 2).unwrap_or(0);
        let spc = match boot[0x0D] {
            x if x > 0x80 => 1u64 << (256 - x as u32).min(31),
            x => x as u64,
        };
        let cluster = sector * spc;
        let raw = boot[0x40] as i8;
        let record = if raw < 0 { 1u64 << (-(raw as i32)).min(20) } else { raw as u64 * cluster };
        if !matches!(sector, 512 | 1024 | 2048 | 4096)
            || !cluster.is_power_of_two()
            || !(1024..=65536).contains(&record)
            || record % 512 != 0
        {
            return Err(bad());
        }
        let clusters = le(&boot, 0x28, 8).unwrap_or(0) / spc;
        let mft_off = le(&boot, 0x30, 8).unwrap_or(0).checked_mul(cluster).ok_or_else(bad)?;
        let mut first = vec![0u8; record as usize];
        src.read_at(mft_off, &mut first).map_err(|e| format!("Lecture impossible : {}", e))?;
        let Some(Record { data: Some(Data::Runs { runs, size, .. }), .. }) = parse_record(&mut first) else {
            return Err("La table des fichiers est endommagée : utilisez l’analyse approfondie.".into());
        };
        let covered = runs.iter().map(|r| r.len).sum::<u64>() * cluster;
        let mut fs = Ntfs {
            src,
            cluster,
            record: record as usize,
            clusters,
            mft: runs,
            mft_size: size.min(covered),
            mft_partial: covered < size,
            bitmap: Vec::new(),
        };
        if let Some(Record { data: Some(d), .. }) = fs.read_record(6) {
            let mut out = Vec::new();
            if fs.copy_data(&d, &mut out, &mut || Ok(())).is_ok() {
                fs.bitmap = out;
            }
        }
        Ok(fs)
    }

    /// Reads part of a file from its cluster ranges; sparse ranges give zeros.
    fn read_runs(&mut self, runs: &[Run], mut off: u64, mut buf: &mut [u8]) -> io::Result<()> {
        for r in runs {
            let bytes = r.len * self.cluster;
            if off >= bytes {
                off -= bytes;
                continue;
            }
            let n = ((bytes - off) as usize).min(buf.len());
            let (head, rest) = buf.split_at_mut(n);
            match r.lcn {
                Some(l) => self.src.read_at(l * self.cluster + off, head)?,
                None => head.fill(0),
            }
            buf = rest;
            off = 0;
            if buf.is_empty() {
                return Ok(());
            }
        }
        Err(io::ErrorKind::UnexpectedEof.into())
    }

    fn read_record(&mut self, n: u64) -> Option<Record> {
        let off = n.checked_mul(self.record as u64)?;
        if off + self.record as u64 > self.mft_size {
            return None;
        }
        let mut b = vec![0u8; self.record];
        let runs = self.mft.clone();
        self.read_runs(&runs, off, &mut b).ok()?;
        parse_record(&mut b)
    }

    fn copy_data(
        &mut self,
        d: &Data,
        out: &mut impl Write,
        tick: &mut dyn FnMut() -> Result<(), String>,
    ) -> Result<u64, String> {
        match d {
            Data::Resident(b) => {
                out.write_all(b).map_err(|e| e.to_string())?;
                Ok(b.len() as u64)
            }
            Data::Runs { runs, size, valid } => {
                let mut off = 0;
                let mut buf = vec![0u8; MIB];
                while off < *size {
                    tick()?;
                    let n = ((*size - off) as usize).min(MIB);
                    self.read_runs(runs, off, &mut buf[..n]).map_err(|e| format!("Lecture impossible : {}", e))?;
                    if off + n as u64 > *valid {
                        buf[valid.saturating_sub(off) as usize..n].fill(0);
                    }
                    out.write_all(&buf[..n]).map_err(|e| e.to_string())?;
                    off += n as u64;
                }
                Ok(*size)
            }
            Data::Unsupported(_) => Err("Fichier compressé, chiffré ou trop morcelé : non pris en charge.".into()),
        }
    }

    fn cluster_used(&self, c: u64) -> bool {
        self.bitmap.get((c / 8) as usize).map(|b| b >> (c % 8) & 1 == 1).unwrap_or(false)
    }

    /// "good": nothing was written over it since, as far as the disk says.
    fn condition(&self, d: &Data) -> &'static str {
        let Data::Runs { runs, .. } = d else {
            return if matches!(d, Data::Resident(_)) { "good" } else { "unsupported" };
        };
        if self.bitmap.is_empty() {
            return "unknown";
        }
        let (mut used, mut total) = (0u64, 0u64);
        for r in runs {
            let Some(l) = r.lcn else { continue };
            if l + r.len > self.clusters {
                return "lost";
            }
            total += r.len;
            used += (l..l + r.len).filter(|&c| self.cluster_used(c)).count() as u64;
        }
        match used {
            0 => "good",
            u if u < total => "partial",
            _ => "lost",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FoundFile {
    /// "mft" (file table) or "raw" (signature).
    pub kind: String,
    pub name: String,
    #[serde(default)]
    pub folder: String,
    pub size: u64,
    /// Record number, or byte offset on the volume.
    pub pos: u64,
    #[serde(default)]
    pub seq: u16,
    #[serde(default)]
    pub condition: String,
    /// Unix time of the last change of the entry, usually the deletion.
    #[serde(default)]
    pub changed: i64,
}

fn ext_of(name: &str) -> String {
    name.rsplit_once('.').map(|x| x.1.to_ascii_lowercase()).unwrap_or_default()
}

fn matches_type(name: &str, filter: &str) -> bool {
    let e = ext_of(name);
    let e = e.as_str();
    match filter {
        "photos" => matches!(e, "jpg" | "jpeg" | "png" | "heic" | "gif" | "webp" | "bmp" | "tif" | "tiff" | "raw" | "cr2" | "cr3" | "nef" | "arw" | "dng" | "psd" | "svg"),
        "videos" => matches!(e, "mp4" | "mov" | "mkv" | "avi" | "webm" | "m4v" | "wmv" | "mts" | "3gp"),
        "audio" => matches!(e, "mp3" | "wav" | "flac" | "m4a" | "aac" | "ogg" | "opus" | "wma" | "aif" | "aiff" | "flp" | "als"),
        "docs" => matches!(e, "pdf" | "docx" | "doc" | "xlsx" | "xls" | "pptx" | "ppt" | "odt" | "ods" | "txt" | "md" | "csv" | "rtf" | "zip" | "7z" | "rar"),
        _ => true,
    }
}

fn unix_time(filetime: u64) -> i64 {
    (filetime / 10_000_000) as i64 - 11_644_473_600
}

struct ScanOutcome {
    items: Vec<FoundFile>,
    total: usize,
    partial_table: bool,
}

fn scan_mft<S: Source>(
    fs: &mut Ntfs<S>,
    filter: &str,
    tick: &mut dyn FnMut(f64, usize) -> Result<(), String>,
) -> Result<ScanOutcome, String> {
    let mut dirs: HashMap<u64, (String, u64, u16, u16, bool)> = HashMap::new();
    let mut found: Vec<(Record, u64)> = Vec::new();
    let per = (MIB / fs.record).max(1);
    let total = fs.mft_size / fs.record as u64;
    let mut buf = vec![0u8; per * fs.record];
    let runs = fs.mft.clone();
    let mut n = 0u64;
    while n < total {
        tick(n as f64 * 100.0 / total as f64, found.len())?;
        let count = (total - n).min(per as u64) as usize;
        let bytes = count * fs.record;
        // An unreadable block must not stop the scan of the rest.
        if fs.read_runs(&runs, n * fs.record as u64, &mut buf[..bytes]).is_ok() {
            for (i, chunk) in buf[..bytes].chunks_mut(fs.record).enumerate() {
                let Some(rec) = parse_record(chunk) else { continue };
                if !rec.is_base || rec.name.is_empty() {
                    continue;
                }
                let num = n + i as u64;
                if rec.is_dir {
                    dirs.insert(num, (rec.name, rec.parent, rec.parent_seq, rec.seq, rec.in_use));
                } else if !rec.in_use && rec.data.is_some() && matches_type(&rec.name, filter) {
                    found.push((rec, num));
                }
            }
        }
        n += count as u64;
    }

    let folder_of = |mut id: u64, mut seq: u16| {
        let mut parts = Vec::new();
        for _ in 0..64 {
            if id == 5 {
                break;
            }
            match dirs.get(&id) {
                // Deleting a folder increments its sequence number.
                Some((name, up, up_seq, s, used)) if *s == seq || (!used && *s == seq.wrapping_add(1)) => {
                    parts.push(name.clone());
                    id = *up;
                    seq = *up_seq;
                }
                _ => {
                    parts.push("(dossier disparu)".into());
                    break;
                }
            }
        }
        parts.reverse();
        parts.join("\\")
    };

    let mut items: Vec<FoundFile> = found
        .into_iter()
        .filter_map(|(r, num)| {
            let d = r.data.as_ref()?;
            let size = match d {
                Data::Resident(b) => b.len() as u64,
                Data::Runs { size, .. } | Data::Unsupported(size) => *size,
            };
            (size > 0).then(|| FoundFile {
                kind: "mft".into(),
                folder: folder_of(r.parent, r.parent_seq),
                size,
                pos: num,
                seq: r.seq,
                condition: fs.condition(d).into(),
                changed: unix_time(r.changed),
                name: r.name.clone(),
            })
        })
        .collect();
    let total = items.len();
    items.sort_by_key(|x| std::cmp::Reverse(x.changed));
    items.truncate(MAX_ITEMS);
    Ok(ScanOutcome { items, total, partial_table: fs.mft_partial })
}

// ------------------------------------------------------------ signatures

/// Buffered random access used to measure a file found by its signature.
struct Peek<'a, S: Source> {
    src: &'a mut S,
    end: u64,
    at: u64,
    buf: Vec<u8>,
}

impl<'a, S: Source> Peek<'a, S> {
    fn new(src: &'a mut S, end: u64) -> Self {
        Peek { src, end, at: 0, buf: Vec::new() }
    }

    fn get(&mut self, off: u64, n: usize) -> Option<&[u8]> {
        if off.checked_add(n as u64)? > self.end {
            return None;
        }
        if off < self.at || off + n as u64 > self.at + self.buf.len() as u64 {
            let len = ((self.end - off) as usize).min(n.max(256 * 1024));
            self.buf.resize(len, 0);
            self.at = off;
            if self.src.read_at(off, &mut self.buf).is_err() {
                self.buf.clear();
                return None;
            }
        }
        let i = (off - self.at) as usize;
        self.buf.get(i..i + n)
    }

    /// Position of `pat` in `from..to`.
    fn find(&mut self, pat: &[u8], from: u64, to: u64) -> Option<u64> {
        let to = to.min(self.end);
        let mut off = from;
        while off + pat.len() as u64 <= to {
            let n = ((to - off) as usize).min(128 * 1024);
            if let Some(i) = self.get(off, n)?.windows(pat.len()).position(|w| w == pat) {
                return Some(off + i as u64);
            }
            off += (n - pat.len() + 1) as u64;
        }
        None
    }
}

fn be(b: &[u8]) -> u64 {
    b.iter().fold(0, |a, &x| (a << 8) | x as u64)
}

fn jpeg_len<S: Source>(p: &mut Peek<S>, start: u64) -> Option<u64> {
    let limit = start + 80 * MIB as u64;
    let mut off = start + 2;
    while off < limit {
        let h = p.get(off, 4)?;
        if h[0] != 0xFF {
            return None;
        }
        let (marker, len) = (h[1], be(&h[2..4]));
        match marker {
            0xD9 => return Some(off + 2 - start),
            0xFF => {
                off += 1;
                continue;
            }
            0xC0..=0xCF | 0xDA..=0xDF | 0xE0..=0xEF | 0xFE => {}
            _ => return None,
        }
        off += 2 + len;
        if marker == 0xDA {
            // Image data: skip to the next real marker.
            loop {
                off = p.find(&[0xFF], off, limit)?;
                match p.get(off, 2)?[1] {
                    0x00 | 0xD0..=0xD7 => off += 2,
                    0xFF => off += 1,
                    _ => break,
                }
            }
        }
    }
    None
}

fn png_len<S: Source>(p: &mut Peek<S>, start: u64) -> Option<u64> {
    let mut off = start + 8;
    while off < start + 200 * MIB as u64 {
        let h = p.get(off, 8)?;
        let (len, kind) = (be(&h[..4]), [h[4], h[5], h[6], h[7]]);
        if len > 0x7FFF_FFFF || !kind.iter().all(u8::is_ascii_alphabetic) {
            return None;
        }
        off += 12 + len;
        if &kind == b"IEND" {
            return Some(off - start);
        }
    }
    None
}

fn pdf_len<S: Source>(p: &mut Peek<S>, start: u64) -> Option<u64> {
    // Updated PDFs contain several end marks: keep the last close one.
    let mut end = p.find(b"%%EOF", start, start + 256 * MIB as u64)? + 5;
    while let Some(next) = p.find(b"%%EOF", end, end + 2 * MIB as u64) {
        if p.find(b"%PDF-", end, next).is_some() {
            break;
        }
        end = next + 5;
    }
    Some(end - start)
}

fn zip_len<S: Source>(p: &mut Peek<S>, start: u64) -> Option<(u64, &'static str)> {
    let end = p.find(b"PK\x05\x06", start, start + 512 * MIB as u64)?;
    let h = p.get(end, 22)?;
    let (dir_size, dir_off, comment) = (le(h, 12, 4)?, le(h, 16, 4)?, le(h, 20, 2)?);
    // The index position proves the end belongs to this archive.
    if start + dir_off + dir_size != end {
        return None;
    }
    let index = p.get(start + dir_off, (dir_size as usize).min(64 * 1024))?;
    let has = |pat: &[u8]| index.windows(pat.len()).any(|w| w == pat);
    let ext = if has(b"word/") {
        "docx"
    } else if has(b"xl/") {
        "xlsx"
    } else if has(b"ppt/") {
        "pptx"
    } else {
        "zip"
    };
    Some((end + 22 + comment - start, ext))
}

fn mp4_len<S: Source>(p: &mut Peek<S>, start: u64) -> Option<(u64, &'static str)> {
    let brand = p.get(start, 12)?[8..12].to_vec();
    let mut off = start;
    let (mut moov, mut mdat) = (false, false);
    while let Some(h) = p.get(off, 16) {
        let kind = [h[4], h[5], h[6], h[7]];
        let len = match be(&h[..4]) {
            1 => be(&h[8..16]),
            x => x,
        };
        let known = matches!(&kind, b"ftyp" | b"moov" | b"mdat" | b"free" | b"skip" | b"wide" | b"udta" | b"uuid" | b"meta" | b"moof" | b"mfra" | b"sidx" | b"pnot");
        if !known || len < 8 || (off > start && &kind == b"ftyp") || off.checked_add(len)? > p.end {
            break;
        }
        moov |= &kind == b"moov" || &kind == b"meta";
        mdat |= &kind == b"mdat";
        off += len;
    }
    let ext = match &brand[..] {
        b"qt  " => "mov",
        b"heic" | b"heix" | b"mif1" => "heic",
        b"M4A " => "m4a",
        _ => "mp4",
    };
    (moov && mdat).then_some((off - start, ext))
}

fn identify<S: Source>(head: &[u8], p: &mut Peek<S>, at: u64) -> Option<(u64, &'static str)> {
    if head.starts_with(&[0xFF, 0xD8, 0xFF]) {
        jpeg_len(p, at).map(|n| (n, "jpg"))
    } else if head.starts_with(b"\x89PNG\r\n\x1a\n") {
        png_len(p, at).map(|n| (n, "png"))
    } else if head.starts_with(b"%PDF-") {
        pdf_len(p, at).map(|n| (n, "pdf"))
    } else if head.starts_with(b"PK\x03\x04") {
        zip_len(p, at)
    } else if head.get(4..8) == Some(b"ftyp") {
        mp4_len(p, at)
    } else {
        None
    }
}

fn scan_signatures<S: Source>(
    src: &mut S,
    size: u64,
    filter: &str,
    skip: &dyn Fn(u64) -> bool,
    tick: &mut dyn FnMut(f64, usize) -> Result<(), String>,
) -> Result<ScanOutcome, String> {
    let mut items: Vec<FoundFile> = Vec::new();
    let mut total = 0;
    let mut buf = vec![0u8; 4 * MIB];
    let mut off = 0u64;
    let mut resume = 0u64;
    while off < size {
        tick(off as f64 * 100.0 / size as f64, total)?;
        let n = ((size - off) as usize).min(buf.len());
        if resume < off + n as u64 && src.read_at(off, &mut buf[..n]).is_ok() {
            for i in (0..n).step_by(512) {
                let at = off + i as u64;
                let head = &buf[i..n.min(i + 16)];
                if at < resume || skip(at) {
                    continue;
                }
                let Some((len, ext)) = identify(head, &mut Peek::new(src, size), at) else { continue };
                let name = format!("recupere_{:06}.{}", total + 1, ext);
                if !matches_type(&name, filter) {
                    continue;
                }
                resume = at + len;
                total += 1;
                if items.len() < MAX_ITEMS {
                    items.push(FoundFile {
                        kind: "raw".into(),
                        name,
                        folder: String::new(),
                        size: len,
                        pos: at,
                        seq: 0,
                        condition: "unknown".into(),
                        changed: 0,
                    });
                }
            }
        }
        off += n as u64;
    }
    Ok(ScanOutcome { items, total, partial_table: false })
}

// ------------------------------------------------------------------ jobs

#[derive(Deserialize)]
struct ScanPayload {
    volume: String,
    deep: bool,
    filter: String,
}

pub fn job_scan(payload: serde_json::Value, rep: &Reporter) -> Result<serde_json::Value, String> {
    let p: ScanPayload = serde_json::from_value(payload).map_err(|e| e.to_string())?;
    let letter = drive_letter(&p.volume)?;
    let mut tick = |pct: f64, n: usize| {
        rep.set(pct, format!("{} fichier(s) trouvé(s)…", n));
        rep.check()
    };
    let ntfs = Ntfs::open(open_volume(letter)?);
    let out = if !p.deep {
        scan_mft(&mut ntfs?, &p.filter, &mut tick)?
    } else if let Ok(fs) = ntfs {
        // Only free space matters: the rest belongs to existing files.
        let (size, cluster) = (fs.clusters * fs.cluster, fs.cluster);
        let bitmap = fs.bitmap;
        let used = move |at: u64| {
            let c = at / cluster;
            bitmap.get((c / 8) as usize).map(|b| b >> (c % 8) & 1 == 1).unwrap_or(false)
        };
        let mut src = fs.src;
        scan_signatures(&mut src, size, &p.filter, &used, &mut tick)?
    } else {
        let disks = sysinfo::Disks::new_with_refreshed_list();
        let size = disks
            .list()
            .iter()
            .find(|d| drive_letter(&d.mount_point().to_string_lossy()) == Ok(letter))
            .map(|d| d.total_space())
            .ok_or("Taille du disque inconnue.")?;
        scan_signatures(&mut open_volume(letter)?, size, &p.filter, &|_| false, &mut tick)?
    };
    Ok(serde_json::json!({
        "volume": format!("{}:", letter),
        "items": out.items,
        "total": out.total,
        "partialTable": out.partial_table,
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecoverPayload {
    volume: String,
    #[serde(default)]
    dest: String,
    items: Vec<FoundFile>,
    #[serde(default)]
    keep_folders: bool,
    /// Shows the content instead of copying it.
    #[serde(default)]
    preview: bool,
}

/// Creates the former folder of a file under `dest`.
fn old_folder(dest: &Path, folder: &str) -> Result<PathBuf, String> {
    let mut dir = dest.to_path_buf();
    for part in folder.split('\\').filter(|p| !p.is_empty()).take(40) {
        dir.push(safe_name(part));
        // A link could lead to the disk being recovered.
        match fs::symlink_metadata(&dir) {
            Ok(m) if m.is_dir() && !m.is_symlink() => {}
            Ok(_) => return Err(format!("« {} » existe déjà et n’est pas un dossier.", dir.display())),
            Err(_) => fs::create_dir(&dir).map_err(|e| e.to_string())?,
        }
    }
    Ok(dir)
}

/// Keeps only the start of what is written.
struct Head {
    data: Vec<u8>,
    max: usize,
}

impl Write for Head {
    fn write(&mut self, b: &[u8]) -> io::Result<usize> {
        let n = b.len().min(self.max - self.data.len());
        self.data.extend_from_slice(&b[..n]);
        Ok(n)
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

const MAX_PREVIEWS: usize = 12;
const TEXT_HEAD: usize = 6000;

fn text_of(b: &[u8]) -> Option<String> {
    if let Some(rest) = b.strip_prefix(&[0xFF, 0xFE]) {
        let units: Vec<u16> = rest.chunks_exact(2).map(|x| u16::from_le_bytes([x[0], x[1]])).collect();
        return Some(String::from_utf16_lossy(&units));
    }
    if b.is_empty() || b.iter().any(|&c| c < 32 && !matches!(c, b'\t' | b'\n' | b'\r' | 12 | 27)) {
        return None;
    }
    // Older Windows files are not UTF-8.
    Some(match std::str::from_utf8(b) {
        Ok(s) => s.into(),
        Err(e) if e.error_len().is_none() => String::from_utf8_lossy(&b[..e.valid_up_to()]).into(),
        Err(_) => b.iter().map(|&c| c as char).collect(),
    })
}

fn small_image(b: &[u8]) -> Option<String> {
    use base64::Engine;
    let mut r = image::ImageReader::new(io::Cursor::new(b)).with_guessed_format().ok()?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(20_000);
    limits.max_image_height = Some(20_000);
    limits.max_alloc = Some(400 * MIB as u64);
    r.limits(limits);
    let img = r.decode().ok()?.thumbnail(420, 420).to_rgb8();
    let mut out = Vec::new();
    img.write_to(&mut io::Cursor::new(&mut out), image::ImageFormat::Jpeg).ok()?;
    Some(format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(out)))
}

fn preview_one<S: Source>(
    fs: &mut Option<Ntfs<S>>,
    raw: &mut S,
    item: &FoundFile,
    tick: &mut dyn FnMut() -> Result<(), String>,
) -> Result<serde_json::Value, String> {
    let mut read = |max: usize| -> Result<Vec<u8>, String> {
        let mut h = Head { data: Vec::new(), max };
        match recover_one(fs, raw, item, &mut h, tick) {
            // Full: the rest is not wanted.
            Err(e) if h.data.len() < max => Err(e),
            _ => Ok(h.data),
        }
    };
    let head = read(TEXT_HEAD)?;
    if image::guess_format(&head).is_ok() {
        if item.size > 60 * MIB as u64 {
            return Err("Image trop grande pour un aperçu.".into());
        }
        let img = small_image(&read(item.size as usize)?).ok_or("Image illisible : elle est sans doute abîmée.")?;
        return Ok(serde_json::json!({ "name": item.name, "image": img }));
    }
    let text = text_of(&head).ok_or("Pas d’aperçu pour ce fichier.")?;
    Ok(serde_json::json!({ "name": item.name, "text": text }))
}

fn job_preview(p: &RecoverPayload, letter: char, rep: &Reporter) -> Result<serde_json::Value, String> {
    // The answer goes through a small file of the app.
    if real_drive_letter(&crate::store::get_appdata_root())? == letter {
        return Err("Pas d’aperçu pour le disque de Windows : l’afficher y écrirait des données. Récupérez les fichiers sur un autre disque pour les regarder.".into());
    }
    let mut raw = open_volume(letter)?;
    let mut fs = if p.items.iter().any(|i| i.kind == "mft") { Some(Ntfs::open(open_volume(letter)?)?) } else { None };
    let mut out = Vec::new();
    for (i, item) in p.items.iter().take(MAX_PREVIEWS).enumerate() {
        rep.check()?;
        rep.set(i as f64 * 100.0 / p.items.len().min(MAX_PREVIEWS) as f64, format!("Aperçu de {}", item.name));
        match preview_one(&mut fs, &mut raw, item, &mut || rep.check()) {
            Ok(v) => out.push(v),
            Err(_) if rep.cancelled() => return Err(crate::elevated::CANCELLED.into()),
            Err(e) => out.push(serde_json::json!({ "name": item.name, "error": e })),
        }
    }
    Ok(serde_json::json!({ "previews": out }))
}

/// Names come from a damaged disk: never let them choose the folder.
fn safe_name(raw: &str) -> String {
    let s: String = raw
        .chars()
        .map(|c| if c.is_control() || "\\/:*?\"<>|".contains(c) { '_' } else { c })
        .take(150)
        .collect();
    let s = s.trim().trim_end_matches('.').to_string();
    let stem = s.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")));
    if s.is_empty() || reserved {
        format!("fichier_{}", s)
    } else {
        s
    }
}

fn create_unique(dir: &Path, name: &str) -> Result<(File, PathBuf), String> {
    let name = safe_name(name);
    let (stem, ext) = match name.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() => (s.to_string(), format!(".{}", e)),
        _ => (name.clone(), String::new()),
    };
    for n in 0..10_000 {
        let p = dir.join(if n == 0 { name.clone() } else { format!("{} ({}){}", stem, n, ext) });
        match OpenOptions::new().write(true).create_new(true).open(&p) {
            Ok(f) => return Ok((f, p)),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e.to_string()),
        }
    }
    Err("Trop de fichiers portent ce nom.".into())
}

fn recover_one<S: Source>(
    fs: &mut Option<Ntfs<S>>,
    raw: &mut S,
    item: &FoundFile,
    out: &mut impl Write,
    tick: &mut dyn FnMut() -> Result<(), String>,
) -> Result<u64, String> {
    if item.kind == "mft" {
        let fs = fs.as_mut().ok_or("Disque NTFS illisible.")?;
        let rec = fs.read_record(item.pos).ok_or("Entrée disparue depuis l’analyse.")?;
        if rec.in_use || rec.seq != item.seq || rec.name != item.name {
            return Err("L’emplacement a été réutilisé depuis l’analyse.".into());
        }
        let data = rec.data.ok_or("Contenu introuvable.")?;
        return fs.copy_data(&data, out, tick);
    }
    let mut buf = vec![0u8; MIB];
    let mut done = 0;
    while done < item.size {
        tick()?;
        let n = ((item.size - done) as usize).min(MIB);
        raw.read_at(item.pos + done, &mut buf[..n]).map_err(|e| format!("Lecture impossible : {}", e))?;
        out.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        done += n as u64;
    }
    Ok(done)
}

pub fn job_recover(payload: serde_json::Value, rep: &Reporter) -> Result<serde_json::Value, String> {
    let p: RecoverPayload = serde_json::from_value(payload).map_err(|e| e.to_string())?;
    let letter = drive_letter(&p.volume)?;
    if p.preview {
        return job_preview(&p, letter, rep);
    }
    let dest = PathBuf::from(&p.dest);
    // Writing on the scanned disk would destroy what is being recovered.
    if real_drive_letter(&dest)? == letter {
        return Err("Choisissez un dossier sur un autre disque que celui à récupérer.".into());
    }
    let mut raw = open_volume(letter)?;
    let mut fs = if p.items.iter().any(|i| i.kind == "mft") { Some(Ntfs::open(open_volume(letter)?)?) } else { None };
    let total = p.items.len();
    let (mut ok, mut bytes) = (0usize, 0u64);
    let mut failed: Vec<serde_json::Value> = Vec::new();
    let mut seen = HashSet::new();
    for (i, item) in p.items.iter().enumerate() {
        rep.check()?;
        rep.set(i as f64 * 100.0 / total.max(1) as f64, format!("{} / {} : {}", i + 1, total, item.name));
        if !seen.insert((item.kind.clone(), item.pos)) {
            continue;
        }
        let dir = if p.keep_folders {
            match old_folder(&dest, &item.folder) {
                Ok(d) => d,
                Err(e) => {
                    failed.push(serde_json::json!({ "name": item.name, "error": e }));
                    continue;
                }
            }
        } else {
            dest.clone()
        };
        let (mut out, path) = create_unique(&dir, &item.name)?;
        let res = recover_one(&mut fs, &mut raw, item, &mut out, &mut || rep.check())
            .and_then(|n| out.sync_all().map(|_| n).map_err(|e| e.to_string()));
        drop(out);
        match res {
            Ok(n) => {
                ok += 1;
                bytes += n;
            }
            Err(e) => {
                let _ = fs::remove_file(&path);
                if rep.cancelled() {
                    return Err(crate::elevated::CANCELLED.into());
                }
                failed.push(serde_json::json!({ "name": item.name, "error": e }));
            }
        }
    }
    Ok(serde_json::json!({ "recovered": ok, "bytes": bytes, "failed": failed, "dest": p.dest }))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Mem(Vec<u8>);
    impl Source for Mem {
        fn read_at(&mut self, off: u64, buf: &mut [u8]) -> io::Result<()> {
            let s = self.0.get(off as usize..off as usize + buf.len()).ok_or(io::ErrorKind::UnexpectedEof)?;
            buf.copy_from_slice(s);
            Ok(())
        }
    }

    const CL: usize = 4096;

    fn put(b: &mut [u8], off: usize, v: &[u8]) {
        b[off..off + v.len()].copy_from_slice(v);
    }

    fn resident(kind: u32, content: &[u8]) -> Vec<u8> {
        let len = (24 + content.len()).div_ceil(8) * 8;
        let mut a = vec![0u8; len];
        put(&mut a, 0, &kind.to_le_bytes());
        put(&mut a, 4, &(len as u32).to_le_bytes());
        put(&mut a, 0x10, &(content.len() as u32).to_le_bytes());
        put(&mut a, 0x14, &24u16.to_le_bytes());
        put(&mut a, 24, content);
        a
    }

    fn non_resident(runs: &[u8], size: u64) -> Vec<u8> {
        let len = (0x40 + runs.len()).div_ceil(8) * 8;
        let mut a = vec![0u8; len];
        put(&mut a, 0, &0x80u32.to_le_bytes());
        put(&mut a, 4, &(len as u32).to_le_bytes());
        a[8] = 1;
        put(&mut a, 0x20, &0x40u16.to_le_bytes());
        put(&mut a, 0x30, &size.to_le_bytes());
        put(&mut a, 0x38, &size.to_le_bytes());
        put(&mut a, 0x40, runs);
        a
    }

    fn file_name(name: &str, parent: u64, parent_seq: u16) -> Vec<u8> {
        let mut c = vec![0u8; 0x42];
        put(&mut c, 0, &(parent | (parent_seq as u64) << 48).to_le_bytes());
        c[0x40] = name.encode_utf16().count() as u8;
        c[0x41] = 1;
        c.extend(name.encode_utf16().flat_map(|u| u.to_le_bytes()));
        resident(0x30, &c)
    }

    fn record(flags: u16, seq: u16, attrs: &[Vec<u8>]) -> Vec<u8> {
        let mut r = vec![0u8; 1024];
        put(&mut r, 0, b"FILE");
        put(&mut r, 4, &0x30u16.to_le_bytes());
        put(&mut r, 6, &3u16.to_le_bytes());
        put(&mut r, 0x10, &seq.to_le_bytes());
        put(&mut r, 0x14, &0x38u16.to_le_bytes());
        put(&mut r, 0x16, &flags.to_le_bytes());
        let mut off = 0x38;
        for a in attrs {
            put(&mut r, off, a);
            off += a.len();
        }
        put(&mut r, off, &0xFFFF_FFFFu32.to_le_bytes());
        for i in 1..=2 {
            let tail = [r[i * 512 - 2], r[i * 512 - 1]];
            put(&mut r, 0x30 + 2 * i, &tail);
            put(&mut r, i * 512 - 2, &[0xAB, 0xCD]);
        }
        put(&mut r, 0x30, &[0xAB, 0xCD]);
        r
    }

    /// 64-cluster volume: file table in clusters 4-7, bitmap in 8, file data
    /// split over clusters 20 and 30.
    fn volume() -> Vec<u8> {
        let mut v = vec![0u8; 64 * CL];
        put(&mut v, 3, b"NTFS    ");
        put(&mut v, 0x0B, &512u16.to_le_bytes());
        v[0x0D] = 8;
        put(&mut v, 0x28, &(64u64 * 8).to_le_bytes());
        put(&mut v, 0x30, &4u64.to_le_bytes());
        v[0x40] = 0xF6;
        let recs = [
            (0, record(1, 1, &[file_name("$MFT", 5, 5), non_resident(&[0x11, 4, 4, 0], 16 * 1024)])),
            (6, record(1, 6, &[file_name("$Bitmap", 5, 5), non_resident(&[0x11, 1, 8, 0], 8)])),
            (9, record(2, 4, &[file_name("Vacances", 5, 5)])),
            (10, record(0, 7, &[file_name("photo été.jpg", 9, 3), non_resident(&[0x11, 1, 20, 0x11, 1, 10, 0], 5000)])),
            (11, record(0, 2, &[file_name("note.txt", 5, 5), resident(0x80, b"bonjour")])),
            (12, record(1, 2, &[file_name("existe.txt", 5, 5), resident(0x80, b"x")])),
            (13, record(0, 2, &[file_name("perdu.jpg", 5, 5), non_resident(&[0x11, 1, 40, 0], 10)])),
        ];
        for (n, r) in recs {
            put(&mut v, 4 * CL + n * 1024, &r);
        }
        v[8 * CL + 5] = 1; // cluster 40 is used again
        v[20 * CL..21 * CL].fill(b'A');
        v[30 * CL..31 * CL].fill(b'B');
        v
    }

    #[test]
    fn deleted_ntfs_files_are_listed_and_rebuilt() {
        let mut fs = Ntfs::open(Mem(volume())).unwrap();
        let out = scan_mft(&mut fs, "all", &mut |_, _| Ok(())).unwrap();
        let get = |n: &str| out.items.iter().find(|x| x.name == n);
        assert_eq!(out.total, 3);
        assert!(get("existe.txt").is_none());
        let photo = get("photo été.jpg").unwrap().clone();
        assert_eq!((photo.folder.as_str(), photo.size, photo.condition.as_str()), ("Vacances", 5000, "good"));
        assert_eq!(get("perdu.jpg").unwrap().condition, "lost");

        let d = std::env::temp_dir().join(format!("toolityy_rec_{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        let mut fs = Some(fs);
        for item in [&photo, get("note.txt").unwrap()] {
            let (mut f, _) = create_unique(&d, &item.name).unwrap();
            recover_one(&mut fs, &mut Mem(volume()), item, &mut f, &mut || Ok(())).unwrap();
        }
        let got = fs::read(d.join("photo été.jpg")).unwrap();
        assert_eq!(got.len(), 5000);
        assert!(got[..4096].iter().all(|&b| b == b'A') && got[4096..].iter().all(|&b| b == b'B'));
        assert_eq!(fs::read(d.join("note.txt")).unwrap(), b"bonjour");
        let note = preview_one(&mut fs, &mut Mem(volume()), get("note.txt").unwrap(), &mut || Ok(())).unwrap();
        assert_eq!(note["text"], "bonjour");
        // 5000 letters under the name of a photo.
        assert!(preview_one(&mut fs, &mut Mem(volume()), &photo, &mut || Ok(())).unwrap()["text"].is_string());
        let inside = old_folder(&d, "..\\Vacances\\a:b").unwrap();
        assert!(inside == d.join("fichier_").join("Vacances").join("a_b") && inside.is_dir());
        assert!(old_folder(&d, "note.txt").is_err());
        // Same record, other sequence number: the slot was reused.
        let stale = FoundFile { seq: 99, ..photo };
        let (mut f, _) = create_unique(&d, "x").unwrap();
        assert!(recover_one(&mut fs, &mut Mem(volume()), &stale, &mut f, &mut || Ok(())).is_err());
        drop(f);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn corrupted_volumes_never_panic() {
        let good = volume();
        for i in 0..4000usize {
            let mut v = good.clone();
            // Deterministic damage over the boot sector and the file table.
            for k in 0..3usize {
                let h = (i * 7919 + k * 104_729).wrapping_mul(2_654_435_761);
                let at = if h % 4 == 0 { h / 4 % 512 } else { 4 * CL + h / 4 % (16 * 1024) };
                v[at] = (h >> 13) as u8;
            }
            if let Ok(mut fs) = Ntfs::open(Mem(v)) {
                fs.mft_size = fs.mft_size.min(1 << 20);
                let _ = scan_mft(&mut fs, "all", &mut |_, _| Ok(()));
            }
        }
    }

    #[test]
    fn run_lists() {
        assert_eq!(
            parse_runs(&[0x11, 2, 10, 0x01, 3, 0x11, 1, 0xFB, 0]).unwrap(),
            vec![Run { lcn: Some(10), len: 2 }, Run { lcn: None, len: 3 }, Run { lcn: Some(5), len: 1 }]
        );
        assert!(parse_runs(&[0x11, 2]).is_none());
        assert!(parse_runs(&[0x11, 1, 0x80, 0]).is_none(), "negative position");
    }

    #[test]
    fn signatures_give_exact_lengths() {
        let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
        for (k, d) in [(b"IHDR", &[1u8; 13][..]), (b"IDAT", &[7u8; 900][..]), (b"IEND", &[][..])] {
            png.extend((d.len() as u32).to_be_bytes());
            png.extend(k);
            png.extend(d);
            png.extend([0; 4]);
        }
        // The thumbnail in the header has its own end mark.
        let mut jpg = vec![0xFF, 0xD8, 0xFF, 0xE1, 0, 8, 0xFF, 0xD8, 0xFF, 0xD9, 0, 0];
        jpg.extend([0xFF, 0xDA, 0, 2, 1, 2, 0xFF, 0x00, 3, 0xFF, 0xD0, 4, 0xFF, 0xD9]);
        let pdf = b"%PDF-1.7 aaa %%EOF bbb %%EOF".to_vec();
        let mut mp4 = Vec::new();
        for (k, n) in [(b"ftyp", 16u32), (b"mdat", 600), (b"moov", 100)] {
            mp4.extend(n.to_be_bytes());
            mp4.extend(k);
            mp4.extend(vec![b'x'; n as usize - 8]);
        }
        let mut zip = Vec::new();
        {
            let mut w = zip::ZipWriter::new(io::Cursor::new(&mut zip));
            w.start_file("word/document.xml", zip::write::SimpleFileOptions::default()).unwrap();
            w.write_all(b"<w/>").unwrap();
            w.finish().unwrap();
        }
        let files = [(&png, "png"), (&jpg, "jpg"), (&pdf, "pdf"), (&mp4, "mp4"), (&zip, "docx")];
        let mut disk = vec![0u8; 512 * 200];
        for (i, (f, _)) in files.iter().enumerate() {
            put(&mut disk, 512 * (3 + i * 20), f);
        }
        let size = disk.len() as u64;
        let out = scan_signatures(&mut Mem(disk), size, "all", &|_| false, &mut |_, _| Ok(())).unwrap();
        assert_eq!(out.total, files.len());
        for (item, (f, ext)) in out.items.iter().zip(files) {
            assert_eq!((item.size, ext_of(&item.name).as_str()), (f.len() as u64, ext));
        }
    }

    #[test]
    fn previews_show_images_and_text_only() {
        let mut png = Vec::new();
        image::RgbImage::new(900, 300).write_to(&mut io::Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
        assert!(small_image(&png).unwrap().starts_with("data:image/jpeg;base64,"));
        assert!(small_image(&png[..60]).is_none());
        assert_eq!(text_of("été".as_bytes()).unwrap(), "été");
        assert_eq!(text_of(&[b'\xE9', b't', b'\xE9']).unwrap(), "été");
        assert!(text_of(&[0, 1, 2]).is_none());
    }

    #[test]
    fn names_from_the_disk_are_harmless() {
        assert_eq!(safe_name("..\\..\\Windows\\a.exe"), ".._.._Windows_a.exe");
        assert_eq!(safe_name("NUL.txt"), "fichier_NUL.txt");
        assert_eq!(safe_name("  "), "fichier_");
        assert_eq!(drive_letter("e:\\"), Ok('E'));
        assert!(drive_letter("\\\\serveur\\partage").is_err());
        assert!(drive_letter("E:x").is_err());
    }
}
