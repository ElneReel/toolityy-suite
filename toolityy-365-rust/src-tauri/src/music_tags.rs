//! Title, artist, album, cover and lyrics written inside music files
//! (ID3v2, ID3v1, FLAC, Ogg/Opus, M4A), and .lrc files placed beside them.

use base64::Engine;
use serde::Serialize;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

const MAX_TAG: u64 = 32 * 1024 * 1024;

#[derive(Default, Clone, Debug, Serialize, PartialEq)]
pub struct SyncedLine {
    pub t: f64,
    pub text: String,
}

#[derive(Default, Clone, Debug)]
struct Tags {
    title: String,
    artist: String,
    album: String,
    track: u32,
    lyrics: String,
    synced: Vec<SyncedLine>,
    cover: Option<(String, Vec<u8>)>,
}

// ==================== TEXT ====================

fn cp1252(b: &[u8]) -> String {
    const HIGH: [char; 32] = [
        '€', '\u{81}', '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', '\u{8d}', 'Ž', '\u{8f}', '\u{90}', '‘', '’', '“', '”', '•', '–', '—', '˜', '™', 'š', '›', 'œ', '\u{9d}', 'ž', 'Ÿ',
    ];
    b.iter().map(|&c| if (0x80..0xa0).contains(&c) { HIGH[(c - 0x80) as usize] } else { c as char }).collect()
}

fn utf16(b: &[u8], big: bool) -> String {
    let units: Vec<u16> = b.chunks_exact(2).map(|c| if big { u16::from_be_bytes([c[0], c[1]]) } else { u16::from_le_bytes([c[0], c[1]]) }).collect();
    String::from_utf16_lossy(&units)
}

/// Text file of unknown encoding: UTF-8, UTF-16 with its mark, else Windows.
fn decode_file(b: &[u8]) -> String {
    match b {
        [0xff, 0xfe, r @ ..] => utf16(r, false),
        [0xfe, 0xff, r @ ..] => utf16(r, true),
        [0xef, 0xbb, 0xbf, r @ ..] => String::from_utf8_lossy(r).to_string(),
        _ => String::from_utf8(b.to_vec()).unwrap_or_else(|_| cp1252(b)),
    }
}

fn id3_text(enc: u8, b: &[u8]) -> String {
    match enc {
        1 => match b {
            [0xfe, 0xff, r @ ..] => utf16(r, true),
            [0xff, 0xfe, r @ ..] => utf16(r, false),
            _ => utf16(b, false),
        },
        2 => utf16(b, true),
        3 => String::from_utf8_lossy(b).to_string(),
        _ => cp1252(b),
    }
}

/// Splits at the end mark of a text: (text, rest).
fn id3_cut(enc: u8, b: &[u8]) -> (&[u8], &[u8]) {
    if enc == 1 || enc == 2 {
        match b.chunks_exact(2).position(|c| c == [0, 0]) {
            Some(i) => (&b[..i * 2], &b[i * 2 + 2..]),
            None => (b, &[]),
        }
    } else {
        match b.iter().position(|&c| c == 0) {
            Some(i) => (&b[..i], &b[i + 1..]),
            None => (b, &[]),
        }
    }
}

fn values(s: &str) -> String {
    s.split('\0').map(str::trim).filter(|v| !v.is_empty()).collect::<Vec<_>>().join(", ")
}

fn number(s: &str) -> u32 {
    s.trim().split('/').next().and_then(|n| n.trim().parse().ok()).unwrap_or(0)
}

fn set(slot: &mut String, v: String) {
    if slot.is_empty() {
        *slot = v;
    }
}

// ==================== ID3 ====================

fn be32(b: &[u8]) -> usize {
    b.iter().take(4).fold(0, |a, &c| a << 8 | c as usize)
}
fn syncsafe(b: &[u8]) -> usize {
    b.iter().take(4).fold(0, |a, &c| a << 7 | (c & 0x7f) as usize)
}
fn undo_unsync(b: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        out.push(b[i]);
        i += if b[i] == 0xff && b.get(i + 1) == Some(&0) { 2 } else { 1 };
    }
    out
}

fn read_id3(tag: &[u8], t: &mut Tags) {
    if tag.len() < 10 || &tag[..3] != b"ID3" {
        return;
    }
    let (ver, flags) = (tag[3], tag[5]);
    let body = &tag[10..tag.len().min(10 + syncsafe(&tag[6..10]))];
    let body = if flags & 0x80 != 0 && ver < 4 { undo_unsync(body) } else { body.to_vec() };
    let mut i = 0;
    if flags & 0x40 != 0 && ver >= 3 && body.len() > 4 {
        i = if ver == 3 { 4 + be32(&body) } else { syncsafe(&body) };
    }
    let head = if ver == 2 { 6 } else { 10 };
    while i + head <= body.len() && body[i] != 0 {
        let h = &body[i..i + head];
        let (id, size) = match ver {
            2 => (&h[..3], be32(&[0, h[3], h[4], h[5]])),
            3 => (&h[..4], be32(&h[4..8])),
            _ => (&h[..4], syncsafe(&h[4..8])),
        };
        let start = i + head;
        let Some(raw) = body.get(start..start.saturating_add(size)) else { break };
        i = start + size;
        let ff = if ver == 2 { 0 } else { h[9] };
        // Packed or encrypted frames are left out.
        if (ver == 3 && ff & 0xc0 != 0) || (ver == 4 && ff & 0x0c != 0) {
            continue;
        }
        let raw = if ver == 4 && ff & 0x01 != 0 { raw.get(4..).unwrap_or(&[]) } else { raw };
        let data = if ver == 4 && (ff & 0x02 != 0 || flags & 0x80 != 0) { undo_unsync(raw) } else { raw.to_vec() };
        if data.len() < 2 {
            continue;
        }
        let (enc, d) = (data[0], &data[1..]);
        match id {
            b"TIT2" | b"TT2" => set(&mut t.title, values(&id3_text(enc, d))),
            b"TPE1" | b"TP1" => set(&mut t.artist, values(&id3_text(enc, d))),
            b"TALB" | b"TAL" => set(&mut t.album, values(&id3_text(enc, d))),
            b"TRCK" | b"TRK" => t.track = number(&id3_text(enc, d)),
            b"USLT" | b"ULT" if d.len() > 3 => {
                let (_, text) = id3_cut(enc, &d[3..]);
                set(&mut t.lyrics, id3_text(enc, text).trim_end_matches('\0').to_string());
            }
            b"TXXX" | b"TXX" => {
                let (name, text) = id3_cut(enc, d);
                if id3_text(enc, name).to_lowercase().contains("lyrics") {
                    set(&mut t.lyrics, id3_text(enc, text).trim_end_matches('\0').to_string());
                }
            }
            // Times in milliseconds only; those counted in frames are rare and not exact.
            b"SYLT" | b"SLT" if d.len() > 5 && d[3] == 2 && t.synced.is_empty() => {
                t.synced = read_sylt(enc, id3_cut(enc, &d[5..]).1);
            }
            b"APIC" => {
                let (mime, r) = id3_cut(0, d);
                if r.len() > 1 {
                    let front = r[0] == 3;
                    let (_, pic) = id3_cut(enc, &r[1..]);
                    if t.cover.is_none() || front {
                        t.cover = Some((cp1252(mime), pic.to_vec()));
                    }
                }
            }
            b"PIC" if d.len() > 5 => {
                let mime = if &d[..3] == b"PNG" { "image/png" } else { "image/jpeg" };
                let (_, pic) = id3_cut(enc, &d[4..]);
                t.cover.get_or_insert((mime.into(), pic.to_vec()));
            }
            _ => {}
        }
    }
}

/// Lines, or syllables where a line break starts each new line.
fn read_sylt(enc: u8, mut b: &[u8]) -> Vec<SyncedLine> {
    let mut parts: Vec<SyncedLine> = Vec::new();
    while !b.is_empty() {
        let (text, r) = id3_cut(enc, b);
        if r.len() < 4 {
            break;
        }
        parts.push(SyncedLine { t: be32(r) as f64 / 1000.0, text: id3_text(enc, text).replace('\r', "") });
        b = &r[4..];
    }
    if parts.iter().filter(|p| p.text.contains('\n')).count() < 2 {
        return parts.into_iter().map(|p| SyncedLine { text: p.text.trim().into(), ..p }).collect();
    }
    let mut lines: Vec<SyncedLine> = Vec::new();
    let mut fresh = true;
    for p in parts {
        let starts = p.text.starts_with('\n');
        let text = p.text.trim_matches('\n').replace('\n', " ");
        if fresh || starts || lines.is_empty() {
            lines.push(SyncedLine { t: p.t, text });
        } else if let Some(l) = lines.last_mut() {
            l.text.push_str(&text);
        }
        fresh = p.text.len() > 1 && p.text.ends_with('\n');
    }
    lines.iter_mut().for_each(|l| l.text = l.text.trim().to_string());
    lines
}

// ==================== VORBIS COMMENTS (FLAC, OGG, OPUS) ====================

fn le32(b: &[u8], i: usize) -> Option<usize> {
    Some(u32::from_le_bytes(b.get(i..i + 4)?.try_into().ok()?) as usize)
}

fn read_comments(b: &[u8], t: &mut Tags) -> Option<()> {
    let mut i = 4 + le32(b, 0)?;
    let n = le32(b, i)?;
    i += 4;
    for _ in 0..n.min(10_000) {
        let len = le32(b, i)?;
        let c = String::from_utf8_lossy(b.get(i + 4..(i + 4).checked_add(len)?)?).to_string();
        i += 4 + len;
        let Some((k, v)) = c.split_once('=') else { continue };
        match k.to_ascii_uppercase().as_str() {
            "TITLE" => set(&mut t.title, v.trim().into()),
            "ARTIST" => {
                if t.artist.is_empty() { t.artist = v.trim().into() } else { t.artist = format!("{}, {}", t.artist, v.trim()) }
            }
            "ALBUM" => set(&mut t.album, v.trim().into()),
            "TRACKNUMBER" => t.track = number(v),
            "SYNCEDLYRICS" => t.lyrics = v.into(),
            "LYRICS" | "UNSYNCEDLYRICS" | "UNSYNCED LYRICS" => set(&mut t.lyrics, v.into()),
            "METADATA_BLOCK_PICTURE" => {
                if let Ok(p) = base64::engine::general_purpose::STANDARD.decode(v.trim()) {
                    read_picture(&p, t);
                }
            }
            _ => {}
        }
    }
    Some(())
}

fn read_picture(b: &[u8], t: &mut Tags) -> Option<()> {
    let front = be32(b.get(..4)?) == 3;
    let mut i = 4;
    let mut next = |skip: usize| -> Option<&[u8]> {
        let len = be32(b.get(i..i + 4)?);
        let v = b.get(i + 4..(i + 4).checked_add(len)?)?;
        i += 4 + len + skip;
        Some(v)
    };
    let mime = cp1252(next(0)?);
    next(16)?;
    let pic = next(0)?;
    if t.cover.is_none() || front {
        t.cover = Some((mime, pic.to_vec()));
    }
    Some(())
}

fn take(f: &mut impl Read, n: u64) -> Option<Vec<u8>> {
    if n > MAX_TAG {
        return None;
    }
    let mut b = vec![0; n as usize];
    f.read_exact(&mut b).ok()?;
    Some(b)
}

fn read_flac(f: &mut (impl Read + Seek), t: &mut Tags) -> Option<()> {
    loop {
        let h = take(f, 4)?;
        let len = be32(&[0, h[1], h[2], h[3]]) as u64;
        match h[0] & 0x7f {
            4 => drop(read_comments(&take(f, len)?, t)),
            6 => drop(read_picture(&take(f, len)?, t)),
            _ => drop(f.seek(SeekFrom::Current(len as i64)).ok()?),
        }
        if h[0] & 0x80 != 0 {
            return Some(());
        }
    }
}

/// The comments are the second packet of the first stream, spread over several pages.
fn read_ogg(f: &mut (impl Read + Seek), t: &mut Tags) -> Option<()> {
    let mut serial = None;
    let mut packet: Vec<u8> = Vec::new();
    let mut done = 0;
    loop {
        let h = take(f, 27)?;
        if &h[..4] != b"OggS" {
            return None;
        }
        let lens = take(f, u64::from(h[26]))?;
        let body = take(f, lens.iter().map(|&l| u64::from(l)).sum())?;
        if *serial.get_or_insert(h[14..18].to_vec()) != h[14..18] {
            continue;
        }
        let mut i = 0;
        for l in lens {
            packet.extend_from_slice(&body[i..i + l as usize]);
            i += l as usize;
            if packet.len() as u64 > MAX_TAG {
                return None;
            }
            if l < 255 {
                done += 1;
                if done == 2 {
                    let skip = if packet.starts_with(b"\x03vorbis") { 7 } else if packet.starts_with(b"OpusTags") { 8 } else { 4 };
                    return read_comments(packet.get(skip..)?, t);
                }
                packet.clear();
            }
        }
    }
}

// ==================== M4A ====================

/// Finds a box between two positions: (start of content, end).
fn find_box(f: &mut (impl Read + Seek), mut at: u64, end: u64, name: &[u8; 4]) -> Option<(u64, u64)> {
    while at + 8 <= end {
        f.seek(SeekFrom::Start(at)).ok()?;
        let h = take(f, 8)?;
        let (mut size, mut head) = (be32(&h) as u64, 8);
        if size == 1 {
            size = u64::from_be_bytes(take(f, 8)?.try_into().ok()?);
            head = 16;
        } else if size == 0 {
            size = end - at;
        }
        if size < head {
            return None;
        }
        if &h[4..8] == name {
            return Some((at + head, (at + size).min(end)));
        }
        at = at.checked_add(size)?;
    }
    None
}

fn read_m4a(f: &mut (impl Read + Seek), len: u64, t: &mut Tags) -> Option<()> {
    let moov = find_box(f, 0, len, b"moov")?;
    let udta = find_box(f, moov.0, moov.1, b"udta")?;
    let meta = find_box(f, udta.0, udta.1, b"meta")?;
    let ilst = find_box(f, meta.0 + 4, meta.1, b"ilst").or_else(|| find_box(f, meta.0, meta.1, b"ilst"))?;
    f.seek(SeekFrom::Start(ilst.0)).ok()?;
    let b = take(f, ilst.1 - ilst.0)?;
    let mut i = 0;
    while i + 8 <= b.len() {
        let size = be32(&b[i..]);
        let Some(item) = b.get(i + 8..i + size.max(8)) else { break };
        let id = &b[i + 4..i + 8];
        i += size.max(8);
        if item.len() < 16 || &item[4..8] != b"data" {
            continue;
        }
        let v = &item[16..be32(item).clamp(16, item.len())];
        let text = || String::from_utf8_lossy(v).trim().to_string();
        match id {
            b"\xa9nam" => set(&mut t.title, text()),
            b"\xa9ART" => set(&mut t.artist, text()),
            b"\xa9alb" => set(&mut t.album, text()),
            b"\xa9lyr" => set(&mut t.lyrics, text()),
            b"trkn" if v.len() >= 4 => t.track = u32::from(v[2]) << 8 | u32::from(v[3]),
            b"covr" => drop(t.cover.get_or_insert((if v.starts_with(b"\x89PNG") { "image/png" } else { "image/jpeg" }.into(), v.to_vec()))),
            _ => {}
        }
    }
    Some(())
}

// ==================== ALL FORMATS ====================

fn read_tags(path: &str) -> Tags {
    let mut t = Tags::default();
    if let Ok(mut f) = File::open(path) {
        let len = f.metadata().map(|m| m.len()).unwrap_or(0);
        read_any(&mut f, len, &mut t);
    }
    if t.cover.as_ref().is_some_and(|c| c.1.is_empty() || c.1.len() > 12 * 1024 * 1024) {
        t.cover = None;
    }
    t
}

fn read_any(f: &mut (impl Read + Seek), len: u64, t: &mut Tags) -> Option<()> {
    let mut h = take(f, 12)?;
    let mut base = 0;
    if &h[..3] == b"ID3" {
        let size = 10 + syncsafe(&h[6..10]) as u64;
        f.seek(SeekFrom::Start(0)).ok()?;
        read_id3(&take(f, size.min(len))?, t);
        // A FLAC file may carry an ID3 tag in front.
        f.seek(SeekFrom::Start(size)).ok()?;
        base = size;
        h = take(f, 12)?;
    }
    if &h[..4] == b"fLaC" {
        f.seek(SeekFrom::Start(base + 4)).ok()?;
        return read_flac(f, t);
    }
    f.seek(SeekFrom::Start(0)).ok()?;
    if &h[..4] == b"OggS" {
        return read_ogg(f, t);
    }
    if &h[4..8] == b"ftyp" {
        return read_m4a(f, len, t);
    }
    if &h[..4] == b"RIFF" || &h[..4] == b"FORM" {
        let little = &h[..4] == b"RIFF";
        let mut at = 12;
        while at + 8 <= len {
            f.seek(SeekFrom::Start(at)).ok()?;
            let c = take(f, 8)?;
            let size = if little { le32(&c, 4)? } else { be32(&c[4..]) } as u64;
            if c[..4].eq_ignore_ascii_case(b"id3 ") {
                read_id3(&take(f, size.min(len - at - 8))?, t);
                return Some(());
            }
            at += 8 + size + (size & 1);
        }
        return None;
    }
    if t.title.is_empty() && len > 128 {
        f.seek(SeekFrom::Start(len - 128)).ok()?;
        let b = take(f, 128)?;
        if &b[..3] == b"TAG" {
            let field = |r: std::ops::Range<usize>| cp1252(b[r].split(|&c| c == 0).next().unwrap_or(&[])).trim().to_string();
            set(&mut t.title, field(3..33));
            set(&mut t.artist, field(33..63));
            set(&mut t.album, field(63..93));
            if b[125] == 0 && t.track == 0 {
                t.track = u32::from(b[126]);
            }
        }
    }
    Some(())
}

// ==================== COMMANDS ====================

#[derive(Serialize)]
pub struct TrackTags {
    path: String,
    title: String,
    artist: String,
    album: String,
    track: u32,
}

/// Tags of a whole list. Files without tags come back empty.
#[tauri::command]
pub async fn music_read_tags(paths: Vec<String>) -> Result<Vec<TrackTags>, String> {
    use rayon::prelude::*;
    tauri::async_runtime::spawn_blocking(move || {
        paths
            .into_par_iter()
            .take(5000)
            .map(|path| {
                let t = read_tags(&path);
                TrackTags { path, title: t.title, artist: t.artist, album: t.album, track: t.track }
            })
            .collect()
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn music_cover(path: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (_, b) = read_tags(&path).cover?;
        // The kind is read from the picture itself: tags often lie.
        let mime = match b.as_slice() {
            [0x89, b'P', b'N', b'G', ..] => "image/png",
            [0xff, 0xd8, ..] => "image/jpeg",
            [b'G', b'I', b'F', ..] => "image/gif",
            [b'R', b'I', b'F', b'F', ..] => "image/webp",
            _ => return None,
        };
        Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(&b)))
    })
    .await
    .map_err(|e| e.to_string())
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Lyrics {
    /// Content of the .lrc beside the song, or empty.
    lrc: String,
    lrc_path: String,
    /// Lyrics written in the file, possibly in .lrc form.
    text: String,
    synced: Vec<SyncedLine>,
}

fn read_lyrics_file(p: &Path) -> Result<String, String> {
    let ext = p.extension().unwrap_or_default().to_string_lossy().to_ascii_lowercase();
    if ext != "lrc" && ext != "txt" {
        return Err("choisissez un fichier .lrc ou .txt.".into());
    }
    if fs::metadata(p).map_err(|e| e.to_string())?.len() > 2 * 1024 * 1024 {
        return Err("ce fichier est trop gros pour des paroles.".into());
    }
    fs::read(p).map(|b| decode_file(&b)).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn music_lyrics(path: String) -> Result<Lyrics, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let t = read_tags(&path);
        let mut l = Lyrics { text: t.lyrics, synced: t.synced, ..Default::default() };
        let song = Path::new(&path);
        for ext in ["lrc", "LRC", "Lrc"] {
            let p = song.with_extension(ext);
            if let Ok(s) = read_lyrics_file(&p) {
                l.lrc = s;
                l.lrc_path = p.to_string_lossy().to_string();
                break;
            }
        }
        l
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn music_read_lyrics_file(path: String) -> Result<String, String> {
    read_lyrics_file(Path::new(&path))
}

/// Every song of a folder and of the folders inside it, in order.
#[tauri::command]
pub async fn music_scan_folder(folder: String, exts: Vec<String>) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        walkdir::WalkDir::new(&folder)
            .max_depth(12)
            .sort_by_file_name()
            .into_iter()
            .filter_map(Result::ok)
            .filter(|e| e.file_type().is_file() && e.path().extension().is_some_and(|x| exts.iter().any(|w| x.eq_ignore_ascii_case(w))))
            .take(20_000)
            .map(|e| e.path().to_string_lossy().to_string())
            .collect()
    })
    .await
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn any(b: Vec<u8>) -> Tags {
        let mut t = Tags::default();
        let n = b.len() as u64;
        read_any(&mut Cursor::new(b), n, &mut t);
        t
    }
    fn id3(ver: u8, frames: &[(&str, Vec<u8>)]) -> Vec<u8> {
        let mut b = Vec::new();
        for (id, d) in frames {
            b.extend_from_slice(id.as_bytes());
            let n = d.len();
            match ver {
                2 => b.extend([(n >> 16) as u8, (n >> 8) as u8, n as u8]),
                3 => b.extend([(n >> 24) as u8, (n >> 16) as u8, (n >> 8) as u8, n as u8, 0, 0]),
                _ => b.extend([(n >> 21) as u8 & 127, (n >> 14) as u8 & 127, (n >> 7) as u8 & 127, n as u8 & 127, 0, 0]),
            }
            b.extend(d);
        }
        b.extend([0; 20]);
        let n = b.len();
        let mut t = vec![b'I', b'D', b'3', ver, 0, 0, 0, 0, (n >> 7) as u8 & 127, n as u8 & 127];
        t.extend(b);
        t.extend([0xff, 0xfb, 0x90, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        t
    }
    fn u16le(s: &str) -> Vec<u8> {
        [0xff, 0xfe].into_iter().chain(s.encode_utf16().flat_map(u16::to_le_bytes)).collect()
    }

    #[test]
    fn reads_id3_of_every_version() {
        let mut lyr = vec![1, b'f', b'r', b'a'];
        lyr.extend(u16le(""));
        lyr.extend([0, 0]);
        lyr.extend(u16le("Été\nligne 2"));
        let long = [vec![3], "é".repeat(100).into_bytes()].concat();
        for ver in [3, 4] {
            let t = any(id3(ver, &[("TIT2", long.clone()), ("TPE1", b"\0Beyonc\xe9".to_vec()), ("TRCK", b"\x003/12".to_vec()), ("USLT", lyr.clone())]));
            assert_eq!((t.title.chars().count(), t.artist.as_str(), t.track, t.lyrics.as_str()), (100, "Beyoncé", 3, "Été\nligne 2"));
        }
        assert_eq!(any(id3(2, &[("TT2", b"\0Vieux".to_vec())])).title, "Vieux");
    }

    #[test]
    fn reads_synced_lines_and_syllables() {
        let entry = |s: &str, ms: u32| [s.as_bytes(), &[0], &ms.to_be_bytes()].concat();
        let head = [&[3u8][..], b"eng", &[2, 1, 0]].concat();
        let t = any(id3(3, &[("SYLT", [head.clone(), entry("Un", 1000), entry("Deux", 2500)].concat())]));
        assert_eq!(t.synced, [SyncedLine { t: 1.0, text: "Un".into() }, SyncedLine { t: 2.5, text: "Deux".into() }]);
        let t = any(id3(4, &[("SYLT", [head, entry("Bon", 0), entry("jour", 300), entry("\nle ", 900), entry("monde", 1200), entry("\nfin", 2000)].concat())]));
        assert_eq!(t.synced.iter().map(|l| l.text.as_str()).collect::<Vec<_>>(), ["Bonjour", "le monde", "fin"]);
    }

    fn comments(list: &[&str]) -> Vec<u8> {
        let mut b = vec![1, 0, 0, 0, b'x'];
        b.extend((list.len() as u32).to_le_bytes());
        for c in list {
            b.extend((c.len() as u32).to_le_bytes());
            b.extend(c.as_bytes());
        }
        b
    }

    #[test]
    fn reads_flac_ogg_and_m4a() {
        let c = comments(&["title=Chanson", "ARTIST=A", "ARTIST=B", "LYRICS=[00:01.00]Oui"]);
        let mut flac = b"fLaC".to_vec();
        flac.extend([0, 0, 0, 2, 9, 9, 0x84, 0, 0, c.len() as u8]);
        flac.extend(&c);
        let t = any(flac);
        assert_eq!((t.title.as_str(), t.artist.as_str(), t.lyrics.as_str()), ("Chanson", "A, B", "[00:01.00]Oui"));

        // Comment packet longer than a page.
        let text = format!("LYRICS={}", "la ".repeat(200));
        let packet = [b"OpusTags".to_vec(), comments(&["TITLE=Opus", &text])].concat();
        let page = |lens: &[u8], body: &[u8]| [b"OggS".to_vec(), vec![0; 10], vec![7, 0, 0, 0], vec![0; 8], vec![lens.len() as u8], lens.to_vec(), body.to_vec()].concat();
        let rest = packet.len() - 510;
        let ogg = [page(&[8], b"OpusHead"), page(&[255, 255], &packet[..510]), page(&[rest as u8], &packet[510..])].concat();
        let t = any(ogg);
        assert_eq!((t.title.as_str(), t.lyrics.len()), ("Opus", 600));

        let atom = |n: &[u8], d: Vec<u8>| [((d.len() + 8) as u32).to_be_bytes().to_vec(), n.to_vec(), d].concat();
        let data = |d: &[u8]| atom(b"data", [vec![0, 0, 0, 1, 0, 0, 0, 0], d.to_vec()].concat());
        let ilst = atom(b"ilst", [atom(b"\xa9nam", data("Été".as_bytes())), atom(b"trkn", data(&[0, 0, 0, 5, 0, 9])), atom(b"\xa9lyr", data(b"mots"))].concat());
        let m4a = [atom(b"ftyp", b"M4A \0\0\0\0".to_vec()), atom(b"moov", atom(b"udta", atom(b"meta", [vec![0; 4], ilst].concat())))].concat();
        let t = any(m4a);
        assert_eq!((t.title.as_str(), t.track, t.lyrics.as_str()), ("Été", 5, "mots"));
    }

    #[test]
    fn broken_files_and_encodings_do_not_stop_it() {
        for b in [vec![], b"ID3\x03\0\0\x7f\x7f\x7f\x7f".to_vec(), b"fLaC\x04\xff\xff\xff".to_vec(), b"OggS".to_vec(), vec![0xff; 40], b"\0\0\0\x08ftyp\0\0\0\x01moov\0".to_vec()] {
            any(b);
        }
        assert_eq!(decode_file(b"d\xe9j\xe0 \x85"), "déjà …");
        assert_eq!(decode_file(&u16le("été")), "été");
        assert_eq!(decode_file("\u{feff}été".as_bytes()), "été");
        assert!(read_lyrics_file(Path::new("C:/x/secret.json")).is_err());
    }
}
