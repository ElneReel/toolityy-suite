//! Changes the size of images from the right-click menu.
//!
//! Decoding, scaling and encoding are done by Windows itself (the same component as Photos).
//! JPEG information (camera, colours, comments) is copied byte for byte from the original.

use super::super::engine::Tool;
use super::super::shellmenu::{MenuTool, Verb};
use super::powerrename::split_name;
use serde::Deserialize;
use serde_json::{json, Value};
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;
use tauri::Emitter;
use windows::core::{GUID, HSTRING};
use windows::Foundation::{PropertyType, PropertyValue};
use windows::Graphics::Imaging::*;
use windows::Storage::Streams::{DataReader, DataWriter, InMemoryRandomAccessStream};
use windows::Win32::Storage::FileSystem::{ReplaceFileW, REPLACE_FILE_FLAGS};
use windows_collections::IIterable;

const EXTENSIONS: &[&str] = &[".bmp", ".dib", ".gif", ".jfif", ".jpe", ".jpeg", ".jpg", ".jxr", ".png", ".rle", ".tif", ".tiff", ".wdp", ".webp", ".heic"];
const VERBS: &[Verb] = &[Verb { tool: "imageresizer", verb: "resize", label: "Redimensionner les images…", on: EXTENSIONS }];
/// 4 bytes per point in memory.
const MAX_POINTS: u64 = 400_000_000;

#[derive(Debug, Clone, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Size {
    name: String,
    /// "fit", "fill" or "stretch".
    fit: String,
    /// 0: follows the other side.
    width: f64,
    height: f64,
    /// "px", "cm", "in" or "%".
    unit: String,
}

impl Default for Size {
    fn default() -> Self {
        Size { name: String::new(), fit: "fit".into(), width: 0.0, height: 0.0, unit: "px".into() }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Opts {
    shrink_only: bool,
    ignore_orientation: bool,
    remove_metadata: bool,
    replace: bool,
    keep_date: bool,
    quality: u32,
    file_name: String,
    /// Format written when the original cannot be: "jpg", "png", "bmp", "tiff", "gif" or "jxr".
    fallback: String,
    /// "", "on" or "off".
    png_interlace: String,
    /// "", or the number of the Windows encoder (1 none, 2 CCITT3, 3 CCITT4, 4 LZW, 5 RLE, 6 ZIP).
    tiff: String,
}

impl Default for Opts {
    fn default() -> Self {
        Opts { shrink_only: false, ignore_orientation: true, remove_metadata: false, replace: false, keep_date: false, quality: 90, file_name: "%1 (%2)".into(), fallback: "jpg".into(), png_interlace: String::new(), tiff: String::new() }
    }
}

// ---------------------------------------------------------------------------
// Size
// ---------------------------------------------------------------------------

#[derive(Debug, PartialEq, Clone, Copy)]
struct Plan {
    /// Size after scaling, before the cut.
    scaled: (u32, u32),
    /// Left, top, width, height.
    crop: Option<(u32, u32, u32, u32)>,
    untouched: bool,
}

impl Plan {
    fn out(&self) -> (u32, u32) {
        self.crop.map(|c| (c.2, c.3)).unwrap_or(self.scaled)
    }
}

fn plan(s: &Size, o: &Opts, w: u32, h: u32, dpi: (f64, f64)) -> Result<Plan, String> {
    let (ow, oh) = (w as f64, h as f64);
    let pixels = |v: f64, orig: f64, dpi: f64| {
        if v == 0.0 || !v.is_finite() {
            return if s.fit == "fit" { f64::INFINITY } else { orig };
        }
        match s.unit.as_str() { "in" => v * dpi, "cm" => v * dpi / 2.54, "%" => v / 100.0 * orig, _ => v }
    };
    // In percent, one number is enough unless the image is stretched.
    let hv = if s.fit != "stretch" && s.unit == "%" { s.width } else { s.height };
    let (mut tw, mut th) = (pixels(s.width, ow, dpi.0), pixels(hv, oh, dpi.1));
    let auto = s.width == 0.0 || s.height == 0.0;
    if o.ignore_orientation && !auto && s.unit != "%" && ((w > h && th > tw) || (h > w && tw > th)) {
        std::mem::swap(&mut tw, &mut th);
    }
    let (mut sx, mut sy) = (tw / ow, th / oh);
    match s.fit.as_str() {
        "fit" => { sx = sx.min(sy); sy = sx; }
        "fill" => { sx = sx.max(sy); sy = sx; }
        _ => {}
    }
    let same = Plan { scaled: (w, h), crop: None, untouched: true };
    if o.shrink_only && s.unit != "%" {
        if sx > 1.0 || sy > 1.0 {
            return Ok(same);
        }
        if sx == 1.0 && sy == 1.0 && !(s.fit == "fill" && (ow > tw || oh > th)) {
            return Ok(same);
        }
    }
    let whole = |v: f64| if v.is_finite() && (0.0..=i32::MAX as f64).contains(&v) { Ok(v.round_ties_even().max(1.0) as u32) } else { Err("Indiquez une largeur ou une hauteur valable.".to_string()) };
    let scaled = (whole(ow * sx)?, whole(oh * sy)?);
    let mut crop = None;
    if s.fit == "fill" {
        let t = (whole(tw)?, whole(th)?);
        if scaled.0 > t.0 || scaled.1 > t.1 {
            let t = (t.0.min(scaled.0), t.1.min(scaled.1));
            crop = Some(((scaled.0 - t.0) / 2, (scaled.1 - t.1) / 2, t.0, t.1));
        }
    }
    if scaled.0 as u64 * scaled.1 as u64 > MAX_POINTS {
        return Err("L’image demandée est trop grande.".into());
    }
    Ok(Plan { scaled, crop, untouched: false })
}

// ---------------------------------------------------------------------------
// File names
// ---------------------------------------------------------------------------

/// %1 name, %2 size name, %3 %4 chosen size, %5 %6 real size. A `\` makes a folder.
fn file_name(pattern: &str, name: &str, s: &Size, out: (u32, u32)) -> String {
    let size = s.name.replace(['\\', '/'], "_");
    let values = [name.to_string(), size, s.width.to_string(), s.height.to_string(), out.0.to_string(), out.1.to_string()];
    let mut r = String::new();
    let mut it = pattern.chars().peekable();
    while let Some(c) = it.next() {
        match (c, it.peek().and_then(|d| d.to_digit(10))) {
            ('%', Some(d @ 1..=6)) => { r.push_str(&values[d as usize - 1]); it.next(); }
            _ => r.push(c),
        }
    }
    r.chars().map(|c| if ":*?\"<>|".contains(c) || c.is_control() { '_' } else if c == '/' { '\\' } else { c }).collect()
}

/// Path without extension, always inside `dir`.
fn target(dir: &Path, name: &str) -> PathBuf {
    let mut p = dir.to_path_buf();
    for c in Path::new(name).components() {
        if let Component::Normal(n) = c {
            let n = n.to_string_lossy();
            let n = n.trim_end_matches(['.', ' ']);
            let up = n.to_ascii_uppercase();
            let reserved = ["CON", "PRN", "AUX", "NUL"].contains(&up.as_str()) || (up.len() == 4 && (up.starts_with("COM") || up.starts_with("LPT")) && up.ends_with(|c: char| ('1'..='9').contains(&c)));
            if !n.is_empty() {
                p.push(if reserved { format!("{n}_") } else { n.into() });
            }
        }
    }
    if p == dir { p.push("image"); }
    p
}

/// Writes a new file, never over another one.
fn write_new(base: &Path, ext: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    if let Some(d) = base.parent() {
        fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    for n in 0.. {
        let mut p = base.as_os_str().to_owned();
        p.push(if n == 0 { ext.to_string() } else { format!(" ({n}){ext}") });
        let p = PathBuf::from(p);
        match fs::OpenOptions::new().write(true).create_new(true).open(&p) {
            Ok(mut f) => {
                return match f.write_all(bytes).and_then(|_| f.sync_all()) {
                    Ok(()) => Ok(p),
                    Err(e) => { drop(f); let _ = fs::remove_file(&p); Err(format!("Écriture impossible : {e}")) }
                };
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists && n < 100_000 => {}
            Err(e) => return Err(format!("Écriture impossible : {e}")),
        }
    }
    unreachable!()
}

// ---------------------------------------------------------------------------
// JPEG segments
// ---------------------------------------------------------------------------

/// Header segments (marker, start, end) and where the image itself starts.
fn segments(j: &[u8]) -> Option<(Vec<(u8, usize, usize)>, usize)> {
    if !j.starts_with(&[0xff, 0xd8]) {
        return None;
    }
    let (mut i, mut l) = (2, Vec::new());
    loop {
        while *j.get(i)? == 0xff && *j.get(i + 1)? == 0xff { i += 1; }
        if j[i] != 0xff { return None; }
        let m = *j.get(i + 1)?;
        if m == 0xda { return Some((l, i)); }
        let end = i + 2 + u16::from_be_bytes([*j.get(i + 2)?, *j.get(i + 3)?]) as usize;
        if end > j.len() { return None; }
        l.push((m, i, end));
        i = end;
    }
}

fn is_icc(s: &[u8]) -> bool {
    s[4..].starts_with(b"ICC_PROFILE\0")
}

/// Colour kind of the embedded profile: "RGB ", "CMYK", "GRAY"…
fn icc_kind(j: &[u8]) -> Option<&[u8]> {
    let (l, _) = segments(j)?;
    l.iter().map(|(m, a, b)| (*m, &j[*a..*b])).find(|(m, s)| *m == 0xe2 && is_icc(s)).and_then(|(_, s)| s.get(18 + 16..18 + 20))
}

/// EXIF segment that only says how the image must be turned.
fn orientation_segment(v: u8) -> Vec<u8> {
    let mut s = vec![0xff, 0xe1, 0, 34];
    s.extend(b"Exif\0\0MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0");
    s.extend([v, 0, 0, 0, 0, 0, 0]);
    s
}

fn orientation(file: &[u8]) -> u8 {
    exif::Reader::new().read_from_container(&mut std::io::Cursor::new(file)).ok()
        .and_then(|e| e.get_field(exif::Tag::Orientation, exif::In::PRIMARY)?.value.get_uint(0)).filter(|v| (2..=8).contains(v)).unwrap_or(1) as u8
}

/// The image size is also written inside the camera information: corrects it there.
fn fix_exif_size(s: &mut [u8], (w, h): (u32, u32)) -> Option<()> {
    let t = s.get_mut(4..)?.strip_prefix_mut_exif()?;
    let le = t.starts_with(b"II");
    let u16_ = |t: &[u8], i: usize| t.get(i..i + 2).map(|b| if le { u16::from_le_bytes([b[0], b[1]]) } else { u16::from_be_bytes([b[0], b[1]]) });
    let u32_ = |t: &[u8], i: usize| t.get(i..i + 4).map(|b| { let b = [b[0], b[1], b[2], b[3]]; if le { u32::from_le_bytes(b) } else { u32::from_be_bytes(b) } });
    let entry = |t: &[u8], ifd: usize, tag: u16| (0..u16_(t, ifd)? as usize).map(|i| ifd + 2 + i * 12).find(|e| u16_(t, *e) == Some(tag));
    let ifd0 = u32_(t, 4)? as usize;
    let sub = u32_(t, entry(t, ifd0, 0x8769)? + 8)? as usize;
    for (tag, v) in [(0xa002, w), (0xa003, h)] {
        let Some(e) = entry(t, sub, tag) else { continue };
        let bytes: Vec<u8> = match u16_(t, e + 2)? {
            3 => { let v = v.min(65535) as u16; if le { v.to_le_bytes().to_vec() } else { v.to_be_bytes().to_vec() } }
            4 => if le { v.to_le_bytes().to_vec() } else { v.to_be_bytes().to_vec() },
            _ => continue,
        };
        t.get_mut(e + 8..e + 8 + bytes.len())?.copy_from_slice(&bytes);
    }
    Some(())
}

trait StripExif {
    fn strip_prefix_mut_exif(&mut self) -> Option<&mut [u8]>;
}
impl StripExif for [u8] {
    fn strip_prefix_mut_exif(&mut self) -> Option<&mut [u8]> {
        if self.starts_with(b"Exif\0\0") { Some(&mut self[6..]) } else { None }
    }
}

/// `new` with the information of `old`, or only what is needed to show it properly.
fn with_information(new: &[u8], old: &[u8], remove: bool, keep_icc: bool, size: (u32, u32)) -> Vec<u8> {
    let (Some((nl, _)), Some((ol, _))) = (segments(new), segments(old)) else { return new.to_vec() };
    let mut out = vec![0xff, 0xd8];
    let app0 = |out: &mut Vec<u8>| nl.iter().filter(|s| s.0 == 0xe0).for_each(|s| out.extend(&new[s.1..s.2]));
    app0(&mut out);
    if remove {
        let o = orientation(old);
        if o > 1 { out.extend(orientation_segment(o)); }
    }
    for (m, a, b) in &ol {
        let s = &old[*a..*b];
        if (*m == 0xe2 && is_icc(s) && keep_icc) || (!remove && matches!(m, 0xe1 | 0xed | 0xfe)) {
            let from = out.len();
            out.extend(s);
            if *m == 0xe1 { let _ = fix_exif_size(&mut out[from..], size); }
        }
    }
    // The rest of the new file, without its own information.
    let mut i = 2;
    for (m, a, b) in &nl {
        if matches!(m, 0xe0..=0xe2 | 0xed | 0xfe) {
            out.extend(&new[i..*a]);
            i = *b;
        }
    }
    out.extend(&new[i..]);
    out
}

// ---------------------------------------------------------------------------
// Encoding
// ---------------------------------------------------------------------------

type Win<T> = windows::core::Result<T>;

fn stream_of(b: &[u8]) -> Win<InMemoryRandomAccessStream> {
    let s = InMemoryRandomAccessStream::new()?;
    let w = DataWriter::CreateDataWriter(&s.GetOutputStreamAt(0)?)?;
    w.WriteBytes(b)?;
    w.StoreAsync()?.join()?;
    w.DetachStream()?;
    Ok(s)
}

fn bytes_of(s: &InMemoryRandomAccessStream) -> Win<Vec<u8>> {
    let n = s.Size()? as u32;
    let r = DataReader::CreateDataReader(&s.GetInputStreamAt(0)?)?;
    r.LoadAsync(n)?.join()?;
    let mut b = vec![0; n as usize];
    r.ReadBytes(&mut b)?;
    Ok(b)
}

/// (encoder, extensions; the first one is used for new files).
fn formats() -> Win<Vec<(GUID, GUID, &'static str, &'static [&'static str])>> {
    Ok(vec![
        (BitmapDecoder::JpegDecoderId()?, BitmapEncoder::JpegEncoderId()?, "jpg", &[".jpg", ".jpeg", ".jpe", ".jfif"]),
        (BitmapDecoder::PngDecoderId()?, BitmapEncoder::PngEncoderId()?, "png", &[".png"]),
        (BitmapDecoder::BmpDecoderId()?, BitmapEncoder::BmpEncoderId()?, "bmp", &[".bmp", ".dib", ".rle"]),
        (BitmapDecoder::TiffDecoderId()?, BitmapEncoder::TiffEncoderId()?, "tiff", &[".tiff", ".tif"]),
        (BitmapDecoder::GifDecoderId()?, BitmapEncoder::GifEncoderId()?, "gif", &[".gif"]),
        (BitmapDecoder::JpegXRDecoderId()?, BitmapEncoder::JpegXREncoderId()?, "jxr", &[".jxr", ".wdp"]),
    ])
}

fn typed(v: windows::core::IInspectable, t: PropertyType) -> Win<BitmapTypedValue> {
    BitmapTypedValue::Create(&v, t)
}

fn encoder_options(kind: &str, o: &Opts) -> Win<Option<BitmapPropertySet>> {
    let s = BitmapPropertySet::new()?;
    match kind {
        "jpg" => s.Insert(&HSTRING::from("ImageQuality"), &typed(PropertyValue::CreateSingle(o.quality.clamp(1, 100) as f32 / 100.0)?, PropertyType::Single)?)?,
        "png" if o.png_interlace == "on" || o.png_interlace == "off" => s.Insert(&HSTRING::from("InterlaceOption"), &typed(PropertyValue::CreateBoolean(o.png_interlace == "on")?, PropertyType::Boolean)?)?,
        "tiff" => match o.tiff.parse::<u8>() {
            Ok(n @ 1..=6) => s.Insert(&HSTRING::from("TiffCompressionMethod"), &typed(PropertyValue::CreateUInt8(n)?, PropertyType::UInt8)?)?,
            _ => return Ok(None),
        },
        _ => return Ok(None),
    };
    Ok(Some(s))
}

fn names(l: &[&str]) -> IIterable<HSTRING> {
    IIterable::from(l.iter().map(|s| HSTRING::from(*s)).collect::<Vec<_>>())
}

const KNOWN: &[&str] = &["System.Author", "System.Title", "System.Photo.DateTaken", "System.Photo.CameraModel", "System.Photo.CameraManufacturer", "System.Photo.Orientation", "System.Comment"];

/// Best effort: some formats refuse some values.
fn copy_properties(from: &BitmapPropertiesView, to: &BitmapEncoder, kind: &str, remove: bool, native: bool) -> Win<()> {
    let to = to.BitmapProperties()?;
    let put = |k: &HSTRING, v: &BitmapTypedValue| -> Win<()> {
        let s = BitmapPropertySet::new()?;
        s.Insert(k, v)?;
        to.SetPropertiesAsync(&s)?.join()
    };
    if native && !remove {
        if let Ok(blocks) = from.GetPropertiesAsync(&names(&[])).and_then(|a| a.join()) {
            // Repeated blocks carry their number: "/[2]tEXt".
            let mut l: Vec<(u32, HSTRING, BitmapTypedValue)> = Vec::new();
            for b in &blocks {
                let k = b.Key()?;
                let n = k.to_string().trim_start_matches('/').strip_prefix('[').and_then(|r| r.split(']').next()?.parse().ok()).unwrap_or(0);
                l.push((n, k, b.Value()?));
            }
            l.sort_by_key(|x| x.0);
            for (_, k, v) in l {
                let name = k.to_string().trim_start_matches('/').rsplit(']').next().unwrap_or("").to_lowercase();
                let keep = match kind {
                    "tiff" => name == "ifd",
                    // The colours were converted: the old profile would be wrong.
                    "png" => ["text", "ztxt", "itxt", "xmp", "exif", "time", "phys"].contains(&name.as_str()),
                    _ => false,
                };
                if keep { let _ = put(&k, &v); }
            }
        }
    }
    for p in if remove { &["System.Photo.Orientation"][..] } else { KNOWN } {
        if let Ok(m) = from.GetPropertiesAsync(&names(&[p])).and_then(|a| a.join()) {
            if let Ok(v) = m.Lookup(&HSTRING::from(*p)) { let _ = put(&HSTRING::from(*p), &v); }
        }
    }
    Ok(())
}

fn transform(p: &Plan, t: &BitmapTransform) -> Win<()> {
    t.SetScaledWidth(p.scaled.0)?;
    t.SetScaledHeight(p.scaled.1)?;
    t.SetInterpolationMode(BitmapInterpolationMode::Fant)?;
    if let Some((x, y, w, h)) = p.crop {
        t.SetBounds(BitmapBounds { X: x, Y: y, Width: w, Height: h })?;
    }
    Ok(())
}

struct Done {
    bytes: Vec<u8>,
    ext: Vec<&'static str>,
    out: (u32, u32),
}

fn say(e: windows::core::Error) -> String {
    match e.code().0 as u32 {
        0x88982F50 | 0x88982F07 => "ce n’est pas une image que Windows sait lire".into(),
        0x88982F60..=0x88982F63 => "l’image est abîmée".into(),
        0x8007000E => "mémoire insuffisante".into(),
        _ => { let m = e.message(); if m.is_empty() { format!("erreur {:#x}", e.code().0) } else { m.trim().to_string() } }
    }
}

fn resize(src: &[u8], s: &Size, o: &Opts) -> Result<Done, String> {
    let input = stream_of(src).map_err(say)?;
    let dec = BitmapDecoder::CreateAsync(&input).and_then(|a| a.join()).map_err(say)?;
    let id = dec.DecoderInformation().and_then(|i| i.CodecId()).map_err(say)?;
    let all = formats().map_err(say)?;
    let own = all.iter().find(|f| f.0 == id);
    let (_, enc_id, kind, ext) = *own.or_else(|| all.iter().find(|f| f.2 == o.fallback)).unwrap_or(&all[0]);
    let frames = dec.FrameCount().map_err(say)?;
    if kind == "gif" && frames > 1 {
        return Err("les images GIF animées ne sont pas prises en charge".into());
    }
    let dims = |f: (u32, u32), dpi: (f64, f64)| plan(s, o, f.0, f.1, dpi);
    let first = dims((dec.PixelWidth().map_err(say)?, dec.PixelHeight().map_err(say)?), (dec.DpiX().unwrap_or(96.0), dec.DpiY().unwrap_or(96.0)))?;
    let done = |bytes: Vec<u8>| Done { bytes, ext: ext.to_vec(), out: first.out() };
    let options = encoder_options(kind, o).map_err(say)?;
    // Nothing to scale: the image itself is not written again, so it loses nothing.
    if first.untouched && own.is_some() && (kind == "jpg" || (!o.remove_metadata && options.is_none() && frames == 1)) {
        return Ok(done(if o.remove_metadata { with_information(src, src, true, true, first.out()) } else { src.to_vec() }));
    }
    // PNG and JPEG XR: Windows scales the image and keeps everything else.
    if own.is_some() && matches!(kind, "png" | "jxr") && !o.remove_metadata && options.is_none() {
        let r = (|| -> Win<Vec<u8>> {
            let out = InMemoryRandomAccessStream::new()?;
            let e = BitmapEncoder::CreateForTranscodingAsync(&out, &dec)?.join()?;
            transform(&first, &e.BitmapTransform()?)?;
            e.FlushAsync()?.join()?;
            bytes_of(&out)
        })();
        if let Ok(b) = r { return Ok(done(b)); }
    }
    // A JPEG keeps its own colour profile when it still describes the pixels.
    let keep_icc = kind == "jpg" && own.is_some() && matches!(icc_kind(src), Some(b"RGB "));
    let write = || -> Result<Vec<u8>, String> {
        let out = InMemoryRandomAccessStream::new().map_err(say)?;
        let e = match &options { Some(p) => BitmapEncoder::CreateWithEncodingOptionsAsync(enc_id, &out, p), None => BitmapEncoder::CreateAsync(enc_id, &out) }.and_then(|a| a.join()).map_err(say)?;
        // Other formats have one image, or images of other sizes for the same drawing (icons).
        for i in 0..if kind == "tiff" { frames } else { 1 } {
            let f = dec.GetFrameAsync(i).and_then(|a| a.join()).map_err(say)?;
            let p = if i == 0 { first } else { dims((f.PixelWidth().map_err(say)?, f.PixelHeight().map_err(say)?), (f.DpiX().unwrap_or(96.0), f.DpiY().unwrap_or(96.0)))? };
            (|| -> Win<()> {
                if i > 0 {
                    match &options { Some(p) => e.GoToNextFrameWithEncodingOptionsAsync(p)?, None => e.GoToNextFrameAsync()? }.join()?;
                }
                let t = BitmapTransform::new()?;
                transform(&p, &t)?;
                let deep = matches!(kind, "png" | "tiff") && matches!(f.BitmapPixelFormat()?, BitmapPixelFormat::Rgba16 | BitmapPixelFormat::Gray16);
                let format = if deep { BitmapPixelFormat::Rgba16 } else { BitmapPixelFormat::Bgra8 };
                let alpha = if deep { f.BitmapAlphaMode()? } else { BitmapAlphaMode::Premultiplied };
                let colour = if keep_icc { ColorManagementMode::DoNotColorManage } else { ColorManagementMode::ColorManageToSRgb };
                let read = |c| f.GetPixelDataTransformedAsync(format, alpha, &t, ExifOrientationMode::IgnoreExifOrientation, c)?.join()?.DetachPixelData();
                // A damaged profile must not prevent the resize.
                let data = read(colour).or_else(|_| read(ColorManagementMode::DoNotColorManage))?;
                let mut px = data.to_vec();
                if kind == "jpg" || kind == "bmp" {
                    // No transparency there: white shows through.
                    for c in px.chunks_exact_mut(4) {
                        let back = 255 - c[3];
                        for v in &mut c[..3] { *v = v.saturating_add(back); }
                        c[3] = 255;
                    }
                }
                let (w, h) = p.out();
                e.SetPixelData(format, alpha, w, h, f.DpiX()?, f.DpiY()?, &px)?;
                if kind != "jpg" || own.is_none() {
                    if let Ok(v) = f.BitmapProperties() { let _ = copy_properties(&v, &e, kind, o.remove_metadata, own.is_some()); }
                }
                Ok(())
            })().map_err(say)?;
        }
        e.FlushAsync().and_then(|a| a.join()).map_err(say)?;
        bytes_of(&out).map_err(say)
    };
    let b = write()?;
    Ok(done(if kind == "jpg" && own.is_some() { with_information(&b, src, o.remove_metadata, keep_icc, first.out()) } else { b }))
}

/// Resizes one file. Returns the file written.
fn one(file: &Path, s: &Size, o: &Opts) -> Result<PathBuf, String> {
    let meta = fs::metadata(file).map_err(|e| e.to_string())?;
    let src = fs::read(file).map_err(|e| e.to_string())?;
    let r = resize(&src, s, o)?;
    let name = file.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let (stem, ext) = split_name(&name);
    let dir = file.parent().ok_or("dossier introuvable")?;
    let keeps = r.ext.iter().any(|e| e.eq_ignore_ascii_case(ext));
    let new_ext = if keeps { ext } else { r.ext[0] };
    let date = |p: &Path| {
        if o.keep_date {
            if let (Ok(t), Ok(f)) = (meta.modified(), fs::OpenOptions::new().write(true).open(p)) { let _ = f.set_modified(t); }
        }
    };
    if !o.replace {
        let base = target(dir, &file_name(if o.file_name.trim().is_empty() { "%1 (%2)" } else { &o.file_name }, stem, s, r.out));
        let p = write_new(&base, new_ext, &r.bytes)?;
        date(&p);
        return Ok(p);
    }
    let recycle = |p: &Path| trash::delete(p).map_err(|_| format!("l’original n’a pas pu aller à la corbeille : il reste dans {}", p.display()));
    if !keeps {
        // The format changes, so does the extension.
        let p = write_new(&dir.join(stem), new_ext, &r.bytes)?;
        date(&p);
        return recycle(file).map(|_| p);
    }
    let temp = write_new(&dir.join(format!("{stem}.nouveau")), ext, &r.bytes)?;
    // Reserves a free name for the original.
    let backup = write_new(&dir.join(format!("{stem}.bak")), ext, &[]).inspect_err(|_| { let _ = fs::remove_file(&temp); })?;
    let w = |p: &Path| HSTRING::from(p.as_os_str());
    let ok = unsafe { ReplaceFileW(&w(file), &w(&temp), &w(&backup), REPLACE_FILE_FLAGS(2), None, None) };
    if let Err(e) = ok {
        // Nothing was replaced; the two files we made go away.
        let _ = fs::remove_file(&temp);
        if fs::metadata(&backup).map(|m| m.len() == 0).unwrap_or(false) { let _ = fs::remove_file(&backup); }
        return Err(e.message().trim().to_string());
    }
    date(file);
    recycle(&backup).map(|_| file.to_path_buf())
}

static STOP: AtomicBool = AtomicBool::new(false);

fn many(files: &[PathBuf], s: &Size, o: &Opts, progress: &(dyn Fn(usize) + Sync)) -> (usize, Vec<Value>) {
    let (next, finished, errors) = (AtomicUsize::new(0), AtomicUsize::new(0), Mutex::new(Vec::new()));
    let good = AtomicUsize::new(0);
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1).min(4).min(files.len().max(1));
    std::thread::scope(|sc| {
        for _ in 0..threads {
            sc.spawn(|| while !STOP.load(Ordering::SeqCst) {
                let Some(f) = files.get(next.fetch_add(1, Ordering::SeqCst)) else { break };
                match one(f, s, o) {
                    Ok(_) => { good.fetch_add(1, Ordering::SeqCst); }
                    Err(e) => errors.lock().unwrap().push(json!({ "file": f, "error": e })),
                }
                progress(finished.fetch_add(1, Ordering::SeqCst) + 1);
            });
        }
    });
    (good.into_inner(), errors.into_inner().unwrap())
}

pub fn create(_opts: &Value) -> Option<Box<dyn Tool>> {
    MenuTool::create("imageresizer", VERBS)
}

pub fn call(app: &tauri::AppHandle, method: &str, args: Value) -> Result<Value, String> {
    let read = || -> Result<(Vec<PathBuf>, Size, Opts), String> {
        let bad = |_| "Demande invalide.".to_string();
        let f: Vec<PathBuf> = serde_json::from_value(args["files"].clone()).map_err(bad)?;
        let s: Size = serde_json::from_value(args["size"].clone()).map_err(bad)?;
        let ok = ["fit", "fill", "stretch"].contains(&s.fit.as_str()) && ["px", "cm", "in", "%"].contains(&s.unit.as_str()) && [s.width, s.height].iter().all(|v| (0.0..=1e6).contains(v));
        if !ok || f.is_empty() || f.iter().any(|p| !p.is_absolute()) { return Err("Demande invalide.".into()); }
        Ok((f, s, serde_json::from_value(args["opts"].clone()).map_err(bad)?))
    };
    match method {
        "stop" => { STOP.store(true, Ordering::SeqCst); Ok(Value::Null) }
        "preview" => {
            let (f, s, o) = read()?;
            let b = fs::read(&f[0]).map_err(|e| e.to_string())?;
            let d = stream_of(&b).and_then(|s| BitmapDecoder::CreateAsync(&s)?.join()).map_err(say)?;
            let (w, h) = (d.PixelWidth().map_err(say)?, d.PixelHeight().map_err(say)?);
            Ok(json!({ "from": [w, h], "to": plan(&s, &o, w, h, (d.DpiX().unwrap_or(96.0), d.DpiY().unwrap_or(96.0)))?.out() }))
        }
        "resize" => {
            static BUSY: Mutex<()> = Mutex::new(());
            let _one = BUSY.try_lock().map_err(|_| "Des images sont déjà en cours de traitement.")?;
            let (f, s, o) = read()?;
            STOP.store(false, Ordering::SeqCst);
            let (done, errors) = many(&f, &s, &o, &|n| { let _ = app.emit("wt-imageresizer", json!({ "done": n, "total": f.len() })); });
            Ok(json!({ "done": done, "errors": errors, "stopped": STOP.load(Ordering::SeqCst) }))
        }
        _ => Err("Action inconnue.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn size(fit: &str, w: f64, h: f64, unit: &str) -> Size {
        Size { name: "Petite".into(), fit: fit.into(), width: w, height: h, unit: unit.into() }
    }
    fn out(s: &Size, o: &Opts, w: u32, h: u32) -> (u32, u32) {
        plan(s, o, w, h, (96.0, 96.0)).unwrap().out()
    }

    #[test]
    fn sizes_follow_powertoys() {
        let d = Opts::default();
        assert_eq!(out(&size("fit", 854.0, 480.0, "px"), &d, 4000, 3000), (640, 480));
        // Turned for a portrait photo, unless asked otherwise.
        assert_eq!(out(&size("fit", 854.0, 480.0, "px"), &d, 3000, 4000), (480, 640));
        assert_eq!(out(&size("fit", 854.0, 480.0, "px"), &Opts { ignore_orientation: false, ..d.clone() }, 3000, 4000), (360, 480));
        assert_eq!(out(&size("fit", 100.0, 0.0, "px"), &d, 200, 50), (100, 25));
        assert_eq!(out(&size("stretch", 100.0, 0.0, "px"), &d, 200, 50), (100, 50));
        let p = plan(&size("fill", 100.0, 100.0, "px"), &d, 400, 200, (96.0, 96.0)).unwrap();
        assert_eq!((p.scaled, p.crop), ((200, 100), Some((50, 0, 100, 100))));
        assert_eq!(out(&size("fit", 50.0, 10.0, "%"), &d, 400, 200), (200, 100));
        assert_eq!(out(&size("stretch", 50.0, 10.0, "%"), &d, 400, 200), (200, 20));
        assert_eq!(out(&size("fit", 2.54, 2.0, "cm"), &d, 400, 200), (96, 48));
        assert_eq!(out(&size("fit", 1.0, 1.0, "px"), &d, 1000, 1), (1, 1));
        let shrink = Opts { shrink_only: true, ..d.clone() };
        assert!(plan(&size("fit", 854.0, 480.0, "px"), &shrink, 100, 50, (96.0, 96.0)).unwrap().untouched);
        assert_eq!(out(&size("fit", 200.0, 0.0, "%"), &shrink, 100, 50), (200, 100));
        assert!(!plan(&size("fill", 100.0, 50.0, "px"), &shrink, 100, 80, (96.0, 96.0)).unwrap().untouched);
        assert!(plan(&size("fit", 0.0, 0.0, "px"), &d, 100, 50, (96.0, 96.0)).is_err());
        assert!(plan(&size("fit", 100000.0, 100000.0, "px"), &d, 100, 100, (96.0, 96.0)).is_err());
    }

    #[test]
    fn names_stay_in_the_folder() {
        let s = Size { name: "a/b:c".into(), ..size("fit", 854.0, 480.5, "px") };
        assert_eq!(file_name("%2\\%1_%3x%4_%5x%6%7%", "photo", &s, (640, 480)), "a_b_c\\photo_854x480.5_640x480%7%");
        let d = Path::new("C:\\p");
        assert_eq!(target(d, "x\\y"), Path::new("C:\\p\\x\\y"));
        assert_eq!(target(d, "..\\..\\y"), Path::new("C:\\p\\y"));
        assert_eq!(target(d, "\\\\srv\\share\\y"), Path::new("C:\\p\\y"));
        assert_eq!(target(d, "con"), Path::new("C:\\p\\con_"));
        assert_eq!(target(d, ".."), Path::new("C:\\p\\image"));
    }

    fn picture(w: u32, h: u32, f: image::ImageFormat) -> Vec<u8> {
        let mut b = std::io::Cursor::new(Vec::new());
        let i = image::RgbImage::from_fn(w, h, |x, _| if x < w / 2 { image::Rgb([220, 30, 30]) } else { image::Rgb([30, 30, 220]) });
        image::DynamicImage::ImageRgb8(i).write_to(&mut b, f).unwrap();
        b.into_inner()
    }

    /// Adds camera information, a comment and a false colour profile to a JPEG.
    fn with_extras(j: &[u8]) -> Vec<u8> {
        let mut tiff = b"II*\0\x08\0\0\0\x02\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0\x69\x87\x04\0\x01\0\0\0\x26\0\0\0\0\0\0\0".to_vec();
        tiff.extend(b"\x02\0\x02\xa0\x04\0\x01\0\0\0\x90\x01\0\0\x03\xa0\x03\0\x01\0\0\0\xc8\0\0\0\0\0\0\0");
        let seg = |m: u8, b: &[u8]| [&[0xff, m][..], &((b.len() + 2) as u16).to_be_bytes(), b].concat();
        [&j[..2], &seg(0xe1, &[b"Exif\0\0", &tiff[..]].concat()), &seg(0xfe, b"bonjour"), &j[2..]].concat()
    }

    #[test]
    fn jpeg_keeps_or_loses_its_information() {
        let src = with_extras(&picture(400, 200, image::ImageFormat::Jpeg));
        assert_eq!(orientation(&src), 6);
        let has = |b: &[u8], w: &[u8]| b.windows(w.len()).any(|x| x == w);
        let r = resize(&src, &size("fit", 100.0, 100.0, "px"), &Opts::default()).unwrap();
        let i = image::load_from_memory(&r.bytes).unwrap().to_rgb8();
        assert_eq!((i.dimensions(), r.out, r.ext[0]), ((100, 50), (100, 50), ".jpg"));
        assert!(i.get_pixel(10, 25)[0] > 180 && i.get_pixel(90, 25)[2] > 180);
        assert!(has(&r.bytes, b"bonjour") && orientation(&r.bytes) == 6);
        let e = exif::Reader::new().read_from_container(&mut std::io::Cursor::new(&r.bytes)).unwrap();
        let v = |t| e.get_field(t, exif::In::PRIMARY).unwrap().value.get_uint(0);
        assert_eq!((v(exif::Tag::PixelXDimension), v(exif::Tag::PixelYDimension)), (Some(100), Some(50)));

        let o = Opts { remove_metadata: true, ..Default::default() };
        let r = resize(&src, &size("fit", 100.0, 100.0, "px"), &o).unwrap();
        // The photo is still shown the right way up.
        assert!(!has(&r.bytes, b"bonjour") && orientation(&r.bytes) == 6);
        assert!(image::load_from_memory(&r.bytes).is_ok());

        // Too small already: the image data is the same, byte for byte.
        let o = Opts { remove_metadata: true, shrink_only: true, ..Default::default() };
        let r = resize(&src, &size("fit", 900.0, 900.0, "px"), &o).unwrap();
        let data = |b: &[u8]| { let (_, i) = segments(b).unwrap(); b[i..].to_vec() };
        assert!(data(&r.bytes) == data(&src) && !has(&r.bytes, b"bonjour"));

        let small = |q| resize(&src, &size("fit", 300.0, 0.0, "px"), &Opts { quality: q, ..Default::default() }).unwrap().bytes.len();
        assert!(small(10) < small(100));
        assert!(segments(b"\xff\xd8\xff").is_none() && segments(b"\xff\xd8\xff\xe0\xff\xff").is_none());
    }

    #[test]
    fn other_formats() {
        use image::ImageFormat::*;
        for (f, ext) in [(Png, ".png"), (Bmp, ".bmp"), (Tiff, ".tiff")] {
            for o in [Opts::default(), Opts { remove_metadata: true, png_interlace: "on".into(), tiff: "4".into(), ..Default::default() }] {
                let r = resize(&picture(400, 200, f), &size("fill", 100.0, 100.0, "px"), &o).unwrap();
                let i = image::load_from_memory(&r.bytes).unwrap().to_rgb8();
                assert_eq!((i.dimensions(), r.ext[0]), ((100, 100), ext));
                assert!(i.get_pixel(10, 50)[0] > 180 && i.get_pixel(90, 50)[2] > 180, "{f:?}");
            }
        }
        // Transparent PNG stays transparent; a format Windows cannot write becomes a JPEG.
        let mut b = std::io::Cursor::new(Vec::new());
        image::RgbaImage::from_pixel(64, 64, image::Rgba([255, 0, 0, 0])).write_to(&mut b, Png).unwrap();
        let r = resize(b.get_ref(), &size("fit", 32.0, 32.0, "px"), &Opts::default()).unwrap();
        assert_eq!(image::load_from_memory(&r.bytes).unwrap().to_rgba8().get_pixel(5, 5)[3], 0);
        let mut b = std::io::Cursor::new(Vec::new());
        image::RgbaImage::from_pixel(64, 64, image::Rgba([0, 0, 0, 0])).write_to(&mut b, Ico).unwrap();
        let r = resize(b.get_ref(), &size("fit", 32.0, 32.0, "px"), &Opts::default()).unwrap();
        assert_eq!(r.ext[0], ".jpg");
        assert!(image::load_from_memory(&r.bytes).unwrap().to_rgb8().get_pixel(5, 5)[0] > 240);
        assert!(resize(b"not an image", &size("fit", 1.0, 1.0, "px"), &Opts::default()).is_err());
    }

    #[test]
    fn files_are_written_next_to_the_original() {
        let d = std::env::temp_dir().join(format!("toolityy_resize_{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        let f = d.join("a.JPG");
        fs::write(&f, picture(400, 200, image::ImageFormat::Jpeg)).unwrap();
        let old = std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000_000);
        fs::OpenOptions::new().write(true).open(&f).unwrap().set_modified(old).unwrap();
        fs::write(d.join("b.png"), "broken").unwrap();
        let before = fs::read(&f).unwrap();
        let s = size("fit", 100.0, 100.0, "px");
        let o = Opts { keep_date: true, ..Default::default() };
        let n = AtomicUsize::new(0);
        let (done, errors) = many(&[f.clone(), d.join("b.png"), f.clone()], &s, &o, &|_| { n.fetch_add(1, Ordering::SeqCst); });
        assert_eq!((done, errors.len(), n.into_inner()), (2, 1, 3));
        assert!(d.join("a (Petite).JPG").exists() && d.join("a (Petite) (1).JPG").exists());
        assert_eq!((fs::read(&f).unwrap() == before, fs::metadata(d.join("a (Petite).JPG")).unwrap().modified().unwrap()), (true, old));
        assert_eq!(fs::read_dir(&d).unwrap().count(), 4);
        fs::remove_dir_all(&d).unwrap();
    }
}
