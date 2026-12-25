//! HEIC / HEIF photos (iPhone). The container is read here; the HEVC pixels are decoded by the system
//! (Windows codec, macOS ImageIO) or, failing that, by the FFmpeg already used for videos.
//! No HEVC decoder is shipped in this program.

use crate::photo_engine::{parse_exif_from_tiff_bytes, PhotoExifSummary};
use image::{DynamicImage, RgbImage};
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::{Condvar, Mutex};

const MAX_FILE: u64 = 300 * 1024 * 1024;
const MAX_SIDE: u32 = 16_384;
const MAX_PIXELS: u64 = 120_000_000;

/// The window recognises this sentence ("décodeur HEIC") to offer the free component.
const NO_DECODER: &str = "aucun décodeur HEIC sur cet ordinateur. Installez le moteur vidéo gratuit proposé par Toolityy, \
ou « HEIF Image Extensions » et « HEVC Video Extensions » du Microsoft Store. Pour les prochaines photos, l’iPhone peut aussi \
enregistrer en JPEG : Réglages > Appareil photo > Formats > Le plus compatible.";

pub fn is_heic_ext(ext: &str) -> bool {
    ext.eq_ignore_ascii_case("heic") || ext.eq_ignore_ascii_case("heif")
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Turn {
    /// Quarter turns, counter-clockwise.
    Rotate(u8),
    FlipV,
    FlipH,
    Crop { x: u32, y: u32, w: u32, h: u32 },
}

struct Prop {
    kind: [u8; 4],
    /// Place of the content in the file.
    at: usize,
    data: Vec<u8>,
}

struct Item {
    kind: [u8; 4],
    extents: Vec<(usize, usize)>,
    in_idat: bool,
}

struct Heif<'a> {
    file: &'a [u8],
    primary: u32,
    items: HashMap<u32, Item>,
    props: Vec<Prop>,
    links: HashMap<u32, Vec<usize>>,
    refs: Vec<([u8; 4], u32, Vec<u32>)>,
    idat: &'a [u8],
}

struct Rd<'a>(&'a [u8]);

impl<'a> Rd<'a> {
    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        if n > self.0.len() {
            return None;
        }
        let (a, b) = self.0.split_at(n);
        self.0 = b;
        Some(a)
    }
    fn int(&mut self, n: usize) -> Option<u64> {
        Some(self.take(n)?.iter().fold(0, |v, b| (v << 8) | *b as u64))
    }
    fn u8(&mut self) -> Option<u8> {
        self.int(1).map(|v| v as u8)
    }
    fn u16(&mut self) -> Option<u32> {
        self.int(2).map(|v| v as u32)
    }
    fn u32(&mut self) -> Option<u32> {
        self.int(4).map(|v| v as u32)
    }
}

/// Boxes of a buffer: type and content.
fn boxes(b: &[u8]) -> Vec<([u8; 4], &[u8])> {
    let mut out = Vec::new();
    let mut p = 0usize;
    while p + 8 <= b.len() && out.len() < 100_000 {
        let mut size = u32::from_be_bytes([b[p], b[p + 1], b[p + 2], b[p + 3]]) as u64;
        let kind = [b[p + 4], b[p + 5], b[p + 6], b[p + 7]];
        let mut head = 8usize;
        if size == 1 {
            let Some(s) = b.get(p + 8..p + 16) else { break };
            size = u64::from_be_bytes(s.try_into().unwrap());
            head = 16;
        } else if size == 0 {
            size = (b.len() - p) as u64;
        }
        if size < head as u64 || size > (b.len() - p) as u64 {
            break;
        }
        out.push((kind, &b[p + head..p + size as usize]));
        p += size as usize;
    }
    out
}

fn offset_in(file: &[u8], part: &[u8]) -> usize {
    part.as_ptr() as usize - file.as_ptr() as usize
}

impl<'a> Heif<'a> {
    fn parse(file: &'a [u8]) -> Option<Self> {
        let top = boxes(file);
        if top.first()?.0 != *b"ftyp" {
            return None;
        }
        let meta = top.iter().find(|b| b.0 == *b"meta")?.1.get(4..)?;
        let mut h = Heif { file, primary: 0, items: HashMap::new(), props: Vec::new(), links: HashMap::new(), refs: Vec::new(), idat: &[] };
        let parts = boxes(meta);
        for (kind, b) in &parts {
            match kind {
                b"pitm" => {
                    let mut r = Rd(b);
                    let v = r.u32()? >> 24;
                    h.primary = if v == 0 { r.u16()? } else { r.u32()? };
                }
                b"idat" => h.idat = b,
                b"iinf" => {
                    let mut r = Rd(b);
                    let v = r.u32()? >> 24;
                    r.take(if v == 0 { 2 } else { 4 })?;
                    for (k, e) in boxes(r.0) {
                        let mut r = Rd(e);
                        let v = r.u32()? >> 24;
                        if k != *b"infe" || v < 2 {
                            continue;
                        }
                        let id = if v == 2 { r.u16()? } else { r.u32()? };
                        r.u16()?;
                        let kind = r.take(4)?.try_into().ok()?;
                        h.items.insert(id, Item { kind, extents: Vec::new(), in_idat: false });
                    }
                }
                b"iref" => {
                    let mut r = Rd(b);
                    let wide = r.u32()? >> 24 != 0;
                    for (k, e) in boxes(r.0) {
                        let mut r = Rd(e);
                        let mut id = || if wide { r.u32() } else { r.u16() };
                        let from = id()?;
                        let mut r2 = Rd(&e[if wide { 4 } else { 2 }..]);
                        let n = r2.u16()?;
                        let to = (0..n).map(|_| if wide { r2.u32() } else { r2.u16() }).collect::<Option<Vec<_>>>()?;
                        h.refs.push((k, from, to));
                    }
                }
                b"iprp" => {
                    for (k, e) in boxes(b) {
                        if k == *b"ipco" {
                            h.props = boxes(e).into_iter().map(|(kind, d)| Prop { kind, at: offset_in(file, d), data: d.to_vec() }).collect();
                        } else if k == *b"ipma" {
                            let mut r = Rd(e);
                            let vf = r.u32()?;
                            let n = r.u32()?;
                            for _ in 0..n.min(100_000) {
                                let id = if vf >> 24 == 0 { r.u16()? } else { r.u32()? };
                                let c = r.u8()?;
                                let list = h.links.entry(id).or_default();
                                for _ in 0..c {
                                    let i = if vf & 1 == 1 { r.u16()? & 0x7fff } else { r.u8()? as u32 & 0x7f };
                                    if i > 0 {
                                        list.push(i as usize - 1);
                                    }
                                }
                            }
                        }
                    }
                }
                _ => {}
            }
        }
        let iloc = parts.iter().find(|b| b.0 == *b"iloc")?.1;
        let mut r = Rd(iloc);
        let v = r.u32()? >> 24;
        let sizes = r.u16()?;
        let (os, ls, bs, is) = ((sizes >> 12) as usize, (sizes >> 8 & 15) as usize, (sizes >> 4 & 15) as usize, if v == 0 { 0 } else { (sizes & 15) as usize });
        if [os, ls, bs, is].iter().any(|n| *n > 8) {
            return None;
        }
        let n = if v < 2 { r.u16()? } else { r.u32()? };
        for _ in 0..n.min(100_000) {
            let id = if v < 2 { r.u16()? } else { r.u32()? };
            let method = if v == 0 { 0 } else { r.u16()? & 15 };
            r.u16()?;
            let base = r.int(bs)?;
            let count = r.u16()?;
            let mut extents = Vec::new();
            for _ in 0..count {
                r.take(is)?;
                let off = base.checked_add(r.int(os)?)?;
                extents.push((usize::try_from(off).ok()?, usize::try_from(r.int(ls)?).ok()?));
            }
            if let Some(it) = h.items.get_mut(&id) {
                // Method 2 (data of another item) is not used by cameras.
                if method < 2 {
                    it.extents = extents;
                    it.in_idat = method == 1;
                }
            }
        }
        h.items.contains_key(&h.primary).then_some(h)
    }

    fn data(&self, id: u32) -> Option<Vec<u8>> {
        let it = self.items.get(&id)?;
        let src = if it.in_idat { self.idat } else { self.file };
        let mut out = Vec::new();
        for &(at, len) in &it.extents {
            let part = src.get(at..)?;
            out.extend_from_slice(if len == 0 { part } else { part.get(..len)? });
            if out.len() as u64 > MAX_FILE {
                return None;
            }
        }
        (!out.is_empty()).then_some(out)
    }

    fn props_of(&self, id: u32) -> impl Iterator<Item = &Prop> {
        self.links.get(&id).into_iter().flatten().filter_map(|i| self.props.get(*i))
    }

    fn prop(&self, id: u32, kind: &[u8; 4]) -> Option<&Prop> {
        self.props_of(id).find(|p| p.kind == *kind)
    }

    /// Size before rotation.
    fn stored_size(&self, id: u32) -> Option<(u32, u32)> {
        let mut r = Rd(self.prop(id, b"ispe")?.data.get(4..)?);
        let (w, h) = (r.u32()?, r.u32()?);
        (w > 0 && h > 0 && w <= MAX_SIDE && h <= MAX_SIDE && w as u64 * h as u64 <= MAX_PIXELS).then_some((w, h))
    }

    /// Crop, rotation and mirror, in the order in which they apply.
    fn turns(&self, id: u32) -> Vec<Turn> {
        let Some((mut w, mut h)) = self.stored_size(id) else { return Vec::new() };
        let mut out = Vec::new();
        for p in self.props_of(id) {
            let first = p.data.first().copied().unwrap_or(0);
            match &p.kind {
                b"irot" if first & 3 != 0 => {
                    out.push(Turn::Rotate(first & 3));
                    if first & 1 == 1 {
                        std::mem::swap(&mut w, &mut h);
                    }
                }
                b"imir" => out.push(if first & 1 == 0 { Turn::FlipV } else { Turn::FlipH }),
                b"clap" if p.data.len() >= 32 => {
                    let n = |i: usize| i32::from_be_bytes(p.data[i * 4..i * 4 + 4].try_into().unwrap()) as f64;
                    if [1, 3, 5, 7].iter().any(|i| n(*i) == 0.0) {
                        continue;
                    }
                    let (cw, ch, dx, dy) = (n(0) / n(1), n(2) / n(3), n(4) / n(5), n(6) / n(7));
                    let x = (w as f64 - 1.0) / 2.0 + dx - (cw - 1.0) / 2.0;
                    let y = (h as f64 - 1.0) / 2.0 + dy - (ch - 1.0) / 2.0;
                    if cw >= 1.0 && ch >= 1.0 && x > -0.6 && y > -0.6 && x + cw <= w as f64 + 0.6 && y + ch <= h as f64 + 0.6 {
                        let (x, y) = (x.max(0.0).round() as u32, y.max(0.0).round() as u32);
                        let (cw, ch) = ((cw.round() as u32).min(w - x), (ch.round() as u32).min(h - y));
                        out.push(Turn::Crop { x, y, w: cw, h: ch });
                        (w, h) = (cw, ch);
                    }
                }
                _ => {}
            }
        }
        out
    }

    fn shown_size(&self, id: u32) -> Option<(u32, u32)> {
        let (mut w, mut h) = self.stored_size(id)?;
        for t in self.turns(id) {
            match t {
                Turn::Rotate(n) if n & 1 == 1 => std::mem::swap(&mut w, &mut h),
                Turn::Crop { w: cw, h: ch, .. } => (w, h) = (cw, ch),
                _ => {}
            }
        }
        Some((w, h))
    }

    fn exif(&self) -> Option<Vec<u8>> {
        let id = *self.items.iter().find(|(_, i)| i.kind == *b"Exif")?.0;
        let d = self.data(id)?;
        let skip = u32::from_be_bytes(d.get(..4)?.try_into().ok()?) as usize;
        d.get(4usize.checked_add(skip)?..).map(|t| t.to_vec())
    }

    /// One coded picture as an HEVC stream with start codes.
    fn hevc(&self, id: u32) -> Option<Vec<u8>> {
        if self.items.get(&id)?.kind != *b"hvc1" {
            return None;
        }
        let conf = &self.prop(id, b"hvcC")?.data;
        let len_size = (conf.get(21)? & 3) as usize + 1;
        let mut out = Vec::new();
        let mut r = Rd(conf.get(22..)?);
        for _ in 0..r.u8()? {
            r.u8()?;
            for _ in 0..r.u16()? {
                let n = r.u16()? as usize;
                out.extend_from_slice(&[0, 0, 0, 1]);
                out.extend_from_slice(r.take(n)?);
            }
        }
        let data = self.data(id)?;
        let mut r = Rd(&data);
        while !r.0.is_empty() {
            let n = r.int(len_size)? as usize;
            out.extend_from_slice(&[0, 0, 0, 1]);
            out.extend_from_slice(r.take(n)?);
        }
        Some(out)
    }

    /// Colour description: the ICC profile, or the three nclx codes with the full range flag.
    fn colour(&self, id: u32) -> (Option<Vec<u8>>, Option<(u32, u32, u32, bool)>) {
        let (mut icc, mut nclx) = (None, None);
        for p in self.props_of(id).filter(|p| p.kind == *b"colr") {
            match p.data.get(..4) {
                Some(b"prof") | Some(b"rICC") => icc = Some(p.data[4..].to_vec()),
                Some(b"nclx") if p.data.len() >= 11 => {
                    let mut r = Rd(&p.data[4..]);
                    nclx = (|| Some((r.u16()?, r.u16()?, r.u16()?, r.u8()? >> 7 == 1)))();
                }
                _ => {}
            }
        }
        (icc, nclx)
    }
}

fn read(path: &Path) -> Result<Vec<u8>, String> {
    let len = fs::metadata(path).map_err(|e| format!("Lecture impossible : {}", e))?.len();
    if len > MAX_FILE {
        return Err("photo HEIC trop volumineuse.".into());
    }
    fs::read(path).map_err(|e| format!("Lecture impossible : {}", e))
}

/// Size as shown and shooting details, without decoding the pixels.
pub fn info(path: &Path) -> Option<(u32, u32, PhotoExifSummary)> {
    let b = read(path).ok()?;
    let h = Heif::parse(&b)?;
    let (w, ht) = h.shown_size(h.primary)?;
    let mut exif = h.exif().map(|t| parse_exif_from_tiff_bytes(&t)).unwrap_or_default();
    // The rotation is a property of the container; the EXIF one must be ignored.
    exif.orientation = 1;
    Some((w, ht, exif))
}

fn apply(mut img: DynamicImage, turns: &[Turn]) -> DynamicImage {
    for t in turns {
        img = match *t {
            Turn::Rotate(1) => img.rotate270(),
            Turn::Rotate(2) => img.rotate180(),
            Turn::Rotate(_) => img.rotate90(),
            Turn::FlipV => img.flipv(),
            Turn::FlipH => img.fliph(),
            Turn::Crop { x, y, w, h } => img.crop_imm(x, y, w, h),
        };
    }
    img
}

/// Converts pixels described by an ICC profile to sRGB, in place. An unusable profile changes nothing.
pub fn to_srgb(img: &mut RgbImage, icc: &[u8]) {
    if let Ok(p) = moxcms::ColorProfile::new_from_slice(icc) {
        profile_to_srgb(img, &p);
    }
}

fn profile_to_srgb(img: &mut RgbImage, from: &moxcms::ColorProfile) {
    let to = moxcms::ColorProfile::new_srgb();
    let Ok(t) = from.create_transform_8bit(moxcms::Layout::Rgb, &to, moxcms::Layout::Rgb, moxcms::TransformOptions::default()) else { return };
    let row = img.width().max(1) as usize * 3;
    // Not in parallel: a thread waiting here could start another photo and wait for its own slot.
    img.chunks_mut(row * 64).for_each(|c| {
        let src = c.to_vec();
        if t.transform(&src, c).is_err() {
            c.copy_from_slice(&src);
        }
    });
}

/// A 12 megapixel photo needs about 100 MB while it is decoded: not more than three at once.
static SLOTS: (Mutex<u32>, Condvar) = (Mutex::new(3), Condvar::new());
struct Slot;
impl Slot {
    fn wait() -> Slot {
        let mut n = SLOTS.0.lock().unwrap_or_else(|e| e.into_inner());
        while *n == 0 {
            n = SLOTS.1.wait(n).unwrap_or_else(|e| e.into_inner());
        }
        *n -= 1;
        Slot
    }
}
impl Drop for Slot {
    fn drop(&mut self) {
        *SLOTS.0.lock().unwrap_or_else(|e| e.into_inner()) += 1;
        SLOTS.1.notify_one();
    }
}

/// The photo upright and in sRGB.
pub fn decode(path: &Path) -> Result<DynamicImage, String> {
    decode_sized(path, 0)
}

/// `at_least`: a stored preview this large is good enough. 0: full size.
pub fn decode_sized(path: &Path, at_least: u32) -> Result<DynamicImage, String> {
    decode_bytes(read(path)?, at_least)
}

pub fn decode_bytes(bytes: Vec<u8>, at_least: u32) -> Result<DynamicImage, String> {
    // Some phones and messengers give a JPEG the name .heic.
    if bytes.get(4..8) != Some(b"ftyp") {
        return image::load_from_memory(&bytes).map_err(|_| "ce fichier n’est pas une photo HEIC lisible.".to_string());
    }
    let h = Heif::parse(&bytes).ok_or("photo HEIC endommagée ou d’un type inconnu.")?;
    let _slot = Slot::wait();
    let ffmpeg = crate::media_server::find_ffmpeg();
    if let (true, Some(ff)) = (at_least > 0, &ffmpeg) {
        let preview = h.refs.iter().find(|r| r.0 == *b"thmb" && r.2.contains(&h.primary)).map(|r| r.1);
        if let Some(id) = preview.filter(|id| h.stored_size(*id).is_some_and(|(w, ht)| w.max(ht) >= at_least)) {
            // The preview does not always repeat the rotation of the photo.
            let turns = if h.turns(id).is_empty() { h.turns(h.primary) } else { h.turns(id) };
            let no_crop: Vec<Turn> = turns.into_iter().filter(|t| !matches!(t, Turn::Crop { .. })).collect();
            if let Ok(img) = with_ffmpeg(&h, id, ff) {
                return Ok(apply(img, &no_crop));
            }
        }
    }
    if let Some(img) = with_system(&h, &bytes) {
        return Ok(img);
    }
    let ff = ffmpeg.ok_or(NO_DECODER)?;
    with_ffmpeg(&h, h.primary, &ff).map(|img| apply(img, &h.turns(h.primary)))
}

/// Same file with every rotation property set to zero. Codecs do not agree on who must turn the photo:
/// once it says "no rotation", there is a single answer and we turn it ourselves.
#[cfg(any(windows, target_os = "macos"))]
fn unrotated(h: &Heif, bytes: &[u8]) -> Vec<u8> {
    let mut out = bytes.to_vec();
    for p in h.props.iter().filter(|p| p.kind == *b"irot" && !p.data.is_empty()) {
        out[p.at] &= !3;
    }
    out
}

#[cfg(windows)]
fn with_system(h: &Heif, bytes: &[u8]) -> Option<DynamicImage> {
    use windows::Graphics::Imaging::*;
    use windows::Storage::Streams::{DataWriter, InMemoryRandomAccessStream};
    let turns = h.turns(h.primary);
    let mirrored = turns.iter().any(|t| matches!(t, Turn::FlipV | Turn::FlipH));
    let plain = unrotated(h, bytes);
    let run = |b: &[u8], orient: bool| -> windows::core::Result<Option<DynamicImage>> {
        let s = InMemoryRandomAccessStream::new()?;
        let w = DataWriter::CreateDataWriter(&s.GetOutputStreamAt(0)?)?;
        w.WriteBytes(b)?;
        w.StoreAsync()?.join()?;
        w.DetachStream()?;
        let d = BitmapDecoder::CreateAsync(&s)?.join()?;
        let (w, h, mode) = if orient {
            (d.OrientedPixelWidth()?, d.OrientedPixelHeight()?, ExifOrientationMode::RespectExifOrientation)
        } else {
            (d.PixelWidth()?, d.PixelHeight()?, ExifOrientationMode::IgnoreExifOrientation)
        };
        let px = d
            .GetPixelDataTransformedAsync(BitmapPixelFormat::Rgba8, BitmapAlphaMode::Straight, &BitmapTransform::new()?, mode, ColorManagementMode::ColorManageToSRgb)?
            .join()?
            .DetachPixelData()?;
        Ok(image::RgbaImage::from_raw(w, h, px.to_vec()).map(DynamicImage::ImageRgba8))
    };
    if mirrored {
        return run(bytes, true).ok().flatten();
    }
    let img = run(&plain, false).ok().flatten()?;
    // A codec that already cropped must not crop twice.
    let cropped = Some((img.width(), img.height())) != h.stored_size(h.primary);
    let left: Vec<Turn> = turns.into_iter().filter(|t| !(cropped && matches!(t, Turn::Crop { .. }))).collect();
    Some(apply(img, &left))
}

#[cfg(target_os = "macos")]
fn with_system(h: &Heif, bytes: &[u8]) -> Option<DynamicImage> {
    let turns = h.turns(h.primary);
    if turns.iter().any(|t| matches!(t, Turn::FlipV | Turn::FlipH)) {
        return None;
    }
    let base = std::env::temp_dir().join(format!("toolityy-heic-{:016x}", rand::random::<u64>()));
    let (src, dst) = (base.with_extension("heic"), base.with_extension("png"));
    fs::write(&src, unrotated(h, bytes)).ok()?;
    let ok = Command::new("/usr/bin/sips")
        .args(["-s", "format", "png", "--matchTo", "/System/Library/ColorSync/Profiles/sRGB Profile.icc"])
        .arg(&src)
        .arg("--out")
        .arg(&dst)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success());
    let img = if ok { image::open(&dst).ok() } else { None };
    let _ = fs::remove_file(&src);
    let _ = fs::remove_file(&dst);
    let img = img?;
    let cropped = Some((img.width(), img.height())) != h.stored_size(h.primary);
    let left: Vec<Turn> = turns.into_iter().filter(|t| !(cropped && matches!(t, Turn::Crop { .. }))).collect();
    Some(apply(DynamicImage::ImageRgb8(img.to_rgb8()), &left))
}

#[cfg(not(any(windows, target_os = "macos")))]
fn with_system(_: &Heif, _: &[u8]) -> Option<DynamicImage> {
    None
}

/// Pixels of an item, before rotation. FFmpeg does not know tiled HEIC files, so it only gets the tiles,
/// as a plain HEVC stream, and they are assembled here.
fn with_ffmpeg(h: &Heif, id: u32, ffmpeg: &str) -> Result<DynamicImage, String> {
    const BAD: &str = "photo HEIC endommagée ou d’un type inconnu.";
    let (w, ht) = h.stored_size(id).ok_or(BAD)?;
    let kind = h.items.get(&id).ok_or(BAD)?.kind;
    let (tiles, cols, rows) = match &kind {
        b"hvc1" => (vec![id], 1, 1),
        b"grid" => {
            let d = h.data(id).ok_or(BAD)?;
            let (rows, cols) = (*d.get(2).ok_or(BAD)? as u32 + 1, *d.get(3).ok_or(BAD)? as u32 + 1);
            let t = h.refs.iter().find(|r| r.0 == *b"dimg" && r.1 == id).map(|r| r.2.clone()).unwrap_or_default();
            if t.len() != (rows * cols) as usize {
                return Err(BAD.into());
            }
            (t, cols, rows)
        }
        _ => return Err("ce fichier HEIF ne contient pas de photo HEVC : ce type n’est pas pris en charge.".into()),
    };
    let (tw, th) = h.stored_size(tiles[0]).ok_or(BAD)?;
    if (tw * cols) < w || (th * rows) < ht || tw as u64 * th as u64 * tiles.len() as u64 > MAX_PIXELS * 2 {
        return Err(BAD.into());
    }
    let mut stream = Vec::new();
    for t in &tiles {
        stream.extend(h.hevc(*t).ok_or(BAD)?);
    }
    let (icc, nclx) = match h.colour(id) {
        (None, None) => h.colour(tiles[0]),
        c => c,
    };
    let mut scale = "scale=flags=bicubic+accurate_rnd+full_chroma_int".to_string();
    if let Some((_, _, m, full)) = nclx {
        let m = match m {
            1 => "bt709",
            5 | 6 => "smpte170m",
            9 | 10 => "bt2020",
            _ => "",
        };
        if !m.is_empty() {
            scale += &format!(":in_color_matrix={}", m);
        }
        scale += if full { ":in_range=full" } else { ":in_range=limited" };
    }
    let frame = (tw * th * 3) as usize;
    let want = frame * tiles.len();
    let mut last = String::new();
    // The option that keeps every picture has changed name between FFmpeg versions.
    for sync in [["-fps_mode", "passthrough"], ["-vsync", "0"]] {
        let mut cmd = Command::new(ffmpeg);
        cmd.args(["-v", "error", "-nostdin", "-f", "hevc", "-i", "pipe:0"])
            .args(sync)
            .args(["-vf", &scale, "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        let mut child = cmd.spawn().map_err(|e| format!("décodage HEIC impossible : {}", e))?;
        let mut stdin = child.stdin.take().ok_or(BAD)?;
        let data = stream.clone();
        let feed = std::thread::spawn(move || {
            let _ = stdin.write_all(&data);
        });
        let mut px = Vec::with_capacity(want);
        let _ = child.stdout.take().ok_or(BAD)?.take(want as u64 + 1).read_to_end(&mut px);
        let _ = child.kill();
        let _ = child.wait();
        let _ = feed.join();
        if px.len() != want {
            last = format!("décodage HEIC incomplet ({} sur {} octets).", px.len(), want);
            continue;
        }
        let mut img = if tiles.len() == 1 && (tw, th) == (w, ht) {
            RgbImage::from_raw(w, ht, px).ok_or(BAD)?
        } else {
            let mut out = RgbImage::new(w, ht);
            let row = (w * 3) as usize;
            for (i, t) in px.chunks_exact(frame).enumerate() {
                let (x0, y0) = (i as u32 % cols * tw, i as u32 / cols * th);
                if x0 >= w {
                    continue;
                }
                let n = ((w - x0).min(tw) * 3) as usize;
                for y in 0..th.min(ht.saturating_sub(y0)) {
                    let (d, s) = ((y0 + y) as usize * row + x0 as usize * 3, (y * tw * 3) as usize);
                    out.as_flat_samples_mut().samples[d..d + n].copy_from_slice(&t[s..s + n]);
                }
            }
            out
        };
        match (icc, nclx) {
            (Some(p), _) => to_srgb(&mut img, &p),
            (None, Some((12, _, _, _))) => profile_to_srgb(&mut img, &moxcms::ColorProfile::new_display_p3()),
            _ => {}
        }
        return Ok(DynamicImage::ImageRgb8(img));
    }
    Err(last)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bx(kind: &[u8; 4], parts: &[&[u8]]) -> Vec<u8> {
        let body = parts.concat();
        [&(body.len() as u32 + 8).to_be_bytes()[..], kind, &body].concat()
    }

    /// Cuts an Annex B stream at its start codes.
    fn nals(b: &[u8]) -> Vec<Vec<u8>> {
        let mut cuts: Vec<(usize, usize)> = Vec::new();
        let mut i = 0;
        while i + 3 <= b.len() {
            if b[i..i + 3] == [0, 0, 1] {
                cuts.push((if i > 0 && b[i - 1] == 0 { i - 1 } else { i }, i + 3));
                i += 3;
            } else {
                i += 1;
            }
        }
        (0..cuts.len()).map(|k| b[cuts[k].1..cuts.get(k + 1).map_or(b.len(), |c| c.0)].to_vec()).collect()
    }

    /// A tiled HEIC like those of an iPhone: 2 x 2 tiles of 64 pixels, 100 x 90 shown, turned by `irot`.
    fn sample(ff: &str, irot: u8) -> Option<(RgbImage, Vec<u8>)> {
        let src = RgbImage::from_fn(100, 90, |x, y| image::Rgb([(x * 2) as u8, (y * 2) as u8, if x < 50 && y < 45 { 220 } else { 40 }]));
        let mut tiles = Vec::new();
        for i in 0..4u32 {
            let t = RgbImage::from_fn(64, 64, |x, y| *src.get_pixel((i % 2 * 64 + x).min(99), (i / 2 * 64 + y).min(89)));
            let mut c = Command::new(ff)
                .args(["-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "64x64", "-i", "pipe:0", "-c:v", "libx265", "-x265-params", "log-level=none:crf=4", "-pix_fmt", "yuv420p", "-f", "hevc", "pipe:1"])
                .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
            c.stdin.take()?.write_all(&t).ok()?;
            let o = c.wait_with_output().ok()?;
            if o.stdout.is_empty() {
                return None;
            }
            tiles.push(nals(&o.stdout));
        }
        let kind = |n: &[u8]| n[0] >> 1 & 63;
        let sets: Vec<&Vec<u8>> = tiles[0].iter().filter(|n| (32..=34).contains(&kind(n))).collect();
        let mut hvcc = vec![0u8; 21];
        hvcc.extend([3, sets.len() as u8]);
        for s in &sets {
            hvcc.push(kind(s));
            hvcc.extend([0, 1]);
            hvcc.extend((s.len() as u16).to_be_bytes());
            hvcc.extend_from_slice(s);
        }
        let coded: Vec<Vec<u8>> = tiles.iter().map(|t| t.iter().filter(|n| kind(n) < 32).flat_map(|n| [&(n.len() as u32).to_be_bytes()[..], n].concat()).collect()).collect();
        let infe = |id: u8, k: &[u8; 4]| bx(b"infe", &[&[2, 0, 0, 0, 0, id, 0, 0], k, &[0]]);
        let ispe = |w: u32, h: u32| bx(b"ispe", &[&[0; 4], &w.to_be_bytes(), &h.to_be_bytes()]);
        let build = |start: u32| {
            let mut iloc = vec![1, 0, 0, 0, 0x44, 0, 0, 5];
            let mut at = start;
            for (i, c) in coded.iter().enumerate() {
                iloc.extend([0, i as u8 + 1, 0, 0, 0, 0, 0, 1]);
                iloc.extend(at.to_be_bytes());
                iloc.extend((c.len() as u32).to_be_bytes());
                at += c.len() as u32;
            }
            iloc.extend([0, 5, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 8]);
            let ipma: Vec<u8> = [&[0u8, 0, 0, 0, 0, 0, 0, 5][..], &[0, 1, 2, 1, 2], &[0, 2, 2, 1, 2], &[0, 3, 2, 1, 2], &[0, 4, 2, 1, 2], &[0, 5, 2, 3, 4]].concat();
            let meta = bx(b"meta", &[
                &[0; 4],
                &bx(b"pitm", &[&[0, 0, 0, 0, 0, 5]]),
                &bx(b"iinf", &[&[0, 0, 0, 0, 0, 5], &infe(1, b"hvc1"), &infe(2, b"hvc1"), &infe(3, b"hvc1"), &infe(4, b"hvc1"), &infe(5, b"grid")]),
                &bx(b"iref", &[&[0; 4], &bx(b"dimg", &[&[0, 5, 0, 4, 0, 1, 0, 2, 0, 3, 0, 4]])]),
                &bx(b"iprp", &[&bx(b"ipco", &[&bx(b"hvcC", &[&hvcc]), &ispe(64, 64), &ispe(100, 90), &bx(b"irot", &[&[irot]])]), &bx(b"ipma", &[&ipma])]),
                &bx(b"idat", &[&[0, 0, 1, 1, 0, 100, 0, 90]]),
                &bx(b"iloc", &[&iloc]),
            ]);
            [bx(b"ftyp", &[b"heic", &[0; 4], b"mif1heic"]), meta].concat()
        };
        let head = build(0).len() as u32 + 8;
        Some((src, [build(head), bx(b"mdat", &[&coded.concat()])].concat()))
    }

    #[test]
    fn tiles_are_assembled_and_turned() {
        // Needs an FFmpeg able to create HEVC: skipped elsewhere.
        let Some((src, file)) = crate::media_server::find_ffmpeg().and_then(|ff| sample(&ff, 3)) else {
            eprintln!("skipped: no FFmpeg with an HEVC encoder");
            return;
        };
        let p = std::env::temp_dir().join(format!("toolityy-{}.heic", rand::random::<u32>()));
        fs::write(&p, &file).unwrap();
        let (w, h, _) = info(&p).unwrap();
        assert_eq!((w, h), (90, 100));
        let img = decode(&p).unwrap().to_rgb8();
        let _ = fs::remove_file(&p);
        // irot 3 = a quarter turn clockwise.
        let want = image::imageops::rotate90(&src);
        assert_eq!(img.dimensions(), want.dimensions());
        let err = img.iter().zip(want.iter()).map(|(a, b)| (*a as f64 - *b as f64).abs()).sum::<f64>() / img.len() as f64;
        assert!(err < 6.0, "mean error {err}");
    }

    #[test]
    fn damaged_files_are_refused() {
        assert!(Heif::parse(b"\0\0\0\x18ftypheic\0\0\0\0mif1heic").is_none());
        for n in 0..64 {
            let mut b = bx(b"ftyp", &[b"heic", &[0; 4]]);
            b.extend(bx(b"meta", &[&[0; 4], &bx(b"iloc", &[&vec![0xff; n]]), &bx(b"iinf", &[&vec![0xff; n]]), &bx(b"iref", &[&vec![1; n]]), &bx(b"iprp", &[&bx(b"ipma", &[&vec![0xff; n]])])]));
            assert!(Heif::parse(&b).is_none());
        }
    }
}
