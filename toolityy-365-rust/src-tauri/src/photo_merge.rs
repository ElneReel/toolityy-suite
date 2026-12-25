//! HDR and panorama: several photos become one new file. The photos themselves are never written to.

use crate::photo_align::*;
use crate::{heic, photo_engine};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use image::imageops::{self, FilterType};
use image::{DynamicImage, ImageDecoder, RgbImage};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

/// Size on which the photos are compared.
const WORK: f64 = 1200.0;
const CANCELLED: &str = "Assemblage annulé.";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeRequest {
    pub job: String,
    /// "hdr" or "panorama"
    pub kind: String,
    pub paths: Vec<String>,
    /// Empty: next to the first photo.
    pub out_dir: String,
    /// "jpg" or "png"
    pub format: String,
    pub deghost: bool,
    pub auto_crop: bool,
}

#[derive(Clone, Serialize)]
pub struct MergeProgress {
    pub pct: u32,
    pub text: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeResult {
    pub path: String,
    pub width: u32,
    pub height: u32,
    pub size: u64,
    pub notes: Vec<String>,
    /// Small JPEG as a data address.
    pub preview: String,
}

struct Ctx<'a> {
    stop: &'a AtomicBool,
    tell: &'a (dyn Fn(u32, &str) + Sync),
}
impl Ctx<'_> {
    fn step(&self, pct: u32, text: &str) -> Result<(), String> {
        if self.stop.load(Ordering::Relaxed) {
            return Err(CANCELLED.into());
        }
        (self.tell)(pct, text);
        Ok(())
    }
}

/// The merge under way: its name and its stop signal. One at a time, for memory.
static CURRENT: Mutex<Option<String>> = Mutex::new(None);
static STOP: AtomicBool = AtomicBool::new(false);

pub fn cancel(job: &str) {
    if CURRENT.lock().unwrap_or_else(|e| e.into_inner()).as_deref() == Some(job) {
        STOP.store(true, Ordering::Relaxed);
    }
}

struct Running;
impl Drop for Running {
    fn drop(&mut self) {
        *CURRENT.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

pub fn run(req: MergeRequest, tell: &(dyn Fn(u32, &str) + Sync)) -> Result<MergeResult, String> {
    let _running = {
        let mut c = CURRENT.lock().unwrap_or_else(|e| e.into_inner());
        if c.is_some() {
            return Err("Un assemblage est déjà en cours.".into());
        }
        *c = Some(req.job.clone());
        STOP.store(false, Ordering::Relaxed);
        Running
    };
    let ctx = Ctx { stop: &STOP, tell };
    let pano = req.kind == "panorama";
    let paths: Vec<PathBuf> = req.paths.iter().map(PathBuf::from).collect();
    let (img, notes) = if pano { panorama(&paths, req.auto_crop, &ctx)? } else { hdr(&paths, req.deghost, &ctx)? };
    ctx.step(94, "Enregistrement…")?;
    let first = &paths[0];
    let dir = if req.out_dir.trim().is_empty() { first.parent().map(Path::to_path_buf).unwrap_or_default() } else { PathBuf::from(&req.out_dir) };
    let stem = first.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "photo".into());
    let ext = if req.format == "png" { "png" } else { "jpg" };
    let dest = (1..10_000)
        .map(|i| dir.join(format!("{}_{}{}.{}", stem, if pano { "panorama" } else { "HDR" }, if i == 1 { String::new() } else { format!("_{}", i) }, ext)))
        .find(|p| !p.exists())
        .ok_or("Aucun nom de fichier libre dans ce dossier.")?;
    let small = imageops::thumbnail(&img, (1000.0 * (img.width() as f64 / img.height().max(img.width()) as f64)).max(1.0) as u32, (1000.0 * (img.height() as f64 / img.height().max(img.width()) as f64)).max(1.0) as u32);
    let mut jpg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpg, 82).encode_image(&small).map_err(|e| e.to_string())?;
    let (width, height) = img.dimensions();
    let fmt = if ext == "png" { image::ImageFormat::Png } else { image::ImageFormat::Jpeg };
    let size = photo_engine::write_dynamic_image(DynamicImage::ImageRgb8(img), &dest, fmt, 94)?;
    Ok(MergeResult { path: dest.to_string_lossy().to_string(), width, height, size, notes, preview: format!("data:image/jpeg;base64,{}", B64.encode(jpg)) })
}

fn name(p: &Path) -> String {
    p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()
}

/// Upright photo in sRGB.
pub fn load(p: &Path) -> Result<RgbImage, String> {
    let bad = |e: String| format!("{} : {}", name(p), e);
    let ext = p.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    if heic::is_heic_ext(&ext) {
        return Ok(heic::decode(p).map_err(bad)?.to_rgb8());
    }
    let mut r = image::ImageReader::open(p).and_then(|r| r.with_guessed_format()).map_err(|e| bad(e.to_string()))?;
    r.limits(photo_engine::safe_decode_limits());
    let mut d = r.into_decoder().map_err(|_| bad("format non pris en charge pour un assemblage (JPEG, PNG, TIFF, BMP ou HEIC).".into()))?;
    let icc = d.icc_profile().ok().flatten();
    let turn = d.orientation().unwrap_or(image::metadata::Orientation::NoTransforms);
    let mut img = DynamicImage::from_decoder(d).map_err(|e| bad(format!("photo illisible ({})", e)))?;
    img.apply_orientation(turn);
    let mut rgb = img.to_rgb8();
    if let Some(p) = icc {
        heic::to_srgb(&mut rgb, &p);
    }
    if rgb.width() < 64 || rgb.height() < 64 {
        return Err(bad("photo trop petite.".into()));
    }
    Ok(rgb)
}

fn resized(img: RgbImage, w: u32, h: u32) -> RgbImage {
    if img.dimensions() == (w, h) { img } else { imageops::resize(&img, w.max(1), h.max(1), FilterType::CatmullRom) }
}

/// Smooth sampling (Catmull-Rom), repeated beyond the edges.
fn sample(img: &RgbImage, x: f64, y: f64) -> [f32; 3] {
    let (w, h) = (img.width() as isize, img.height() as isize);
    let (x, y) = (x.clamp(0.0, (w - 1) as f64), y.clamp(0.0, (h - 1) as f64));
    let (x0, y0) = (x.floor(), y.floor());
    let k = |t: f32| [((-0.5 * t + 1.0) * t - 0.5) * t, (1.5 * t - 2.5) * t * t + 1.0, ((-1.5 * t + 2.0) * t + 0.5) * t, (0.5 * t - 0.5) * t * t];
    let (kx, ky) = (k((x - x0) as f32), k((y - y0) as f32));
    let s = img.as_raw();
    let mut out = [0f32; 3];
    for (j, wy) in ky.iter().enumerate() {
        let r = (y0 as isize + j as isize - 1).clamp(0, h - 1) * w;
        for (i, wx) in kx.iter().enumerate() {
            let p = ((r + (x0 as isize + i as isize - 1).clamp(0, w - 1)) * 3) as usize;
            let f = wx * wy;
            out[0] += f * s[p] as f32;
            out[1] += f * s[p + 1] as f32;
            out[2] += f * s[p + 2] as f32;
        }
    }
    out
}

// ---------------------------------------------------------------------------
// Blending by bands: large shapes blend over a wide area, details over a narrow one.

fn down(p: &Plane) -> Plane {
    let (w, h) = (p.w.div_ceil(2), p.h.div_ceil(2));
    let k = [0.0625f32, 0.25, 0.375, 0.25, 0.0625];
    let c = |v: isize, n: usize| v.clamp(0, n as isize - 1) as usize;
    let t = Plane::from_fn(w, p.h, |x, y| (0..5).map(|i| k[i] * p.d[y * p.w + c(2 * x as isize + i as isize - 2, p.w)]).sum());
    Plane::from_fn(w, h, |x, y| (0..5).map(|i| k[i] * t.d[c(2 * y as isize + i as isize - 2, p.h) * w + x]).sum())
}

fn up(p: &Plane, w: usize, h: usize) -> Plane {
    let at = |x: usize, n: usize, get: &dyn Fn(usize) -> f32| {
        let i = x / 2;
        if x % 2 == 0 {
            0.125 * get(i.max(1) - 1) + 0.75 * get(i) + 0.125 * get((i + 1).min(n - 1))
        } else {
            0.5 * (get(i) + get((i + 1).min(n - 1)))
        }
    };
    let t = Plane::from_fn(w, p.h, |x, y| at(x, p.w, &|i| p.d[y * p.w + i]));
    Plane::from_fn(w, h, |x, y| at(y, p.h, &|i| t.d[i * w + x]))
}

/// Place of a photo in the result; `x`, `y`, `w`, `h` are multiples of 2^levels.
#[derive(Clone, Copy)]
struct Area {
    x: usize,
    y: usize,
    w: usize,
    h: usize,
}

/// `value(photo, channel)` and `weight(photo)` give planes the size of the photo's area.
fn blend(
    w: usize,
    h: usize,
    levels: usize,
    areas: &[Area],
    value: &(dyn Fn(usize, usize) -> Plane + Sync),
    weight: &(dyn Fn(usize) -> Plane + Sync),
    ctx: &Ctx,
    from: u32,
) -> Result<RgbImage, String> {
    let mut out = RgbImage::new(w as u32, h as u32);
    for c in 0..3 {
        let sizes: Vec<(usize, usize)> = (0..=levels).map(|l| (w >> l, h >> l)).collect();
        let mut sum: Vec<Plane> = sizes.iter().map(|s| Plane::new(s.0, s.1)).collect();
        let mut total: Vec<Plane> = sizes.iter().map(|s| Plane::new(s.0, s.1)).collect();
        for (i, a) in areas.iter().enumerate() {
            ctx.step(from + ((c * areas.len() + i) as u32 * (92 - from)) / (3 * areas.len()) as u32, "Fusion des photos…")?;
            let (mut g, mut m) = (value(i, c), weight(i));
            for l in 0..=levels {
                let (small, lap) = if l < levels {
                    let s = down(&g);
                    let u = up(&s, g.w, g.h);
                    let mut lap = g;
                    lap.d.par_iter_mut().zip(&u.d).for_each(|(v, u)| *v -= u);
                    (s, lap)
                } else {
                    (Plane::new(1, 1), g)
                };
                let (x, y, pw) = (a.x >> l, a.y >> l, lap.w);
                let add = |acc: &mut Plane, f: &(dyn Fn(usize) -> f32 + Sync)| {
                    let row = acc.w;
                    acc.d[y * row..].par_chunks_mut(row).take(lap.h).enumerate().for_each(|(j, r)| {
                        r[x..x + pw].iter_mut().enumerate().for_each(|(i, v)| *v += f(j * pw + i))
                    });
                };
                add(&mut sum[l], &|k| lap.d[k] * m.d[k]);
                add(&mut total[l], &|k| m.d[k]);
                g = small;
                if l < levels {
                    m = down(&m);
                }
            }
        }
        let mut acc: Option<Plane> = None;
        for l in (0..=levels).rev() {
            let mut p = std::mem::replace(&mut sum[l], Plane::new(0, 0));
            p.d.par_iter_mut().zip(&total[l].d).for_each(|(v, t)| *v /= t + 1e-6);
            if let Some(b) = &acc {
                let u = up(b, p.w, p.h);
                p.d.par_iter_mut().zip(&u.d).for_each(|(v, u)| *v += u);
            }
            acc = Some(p);
        }
        let p = acc.unwrap();
        out.par_chunks_mut(w * 3).enumerate().for_each(|(y, r)| (0..w).for_each(|x| r[x * 3 + c] = p.d[y * w + x].round().clamp(0.0, 255.0) as u8));
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// HDR

/// Share of pixels brighter than the typical one, compared between two photos: does not depend on exposure.
fn same_picture(a: &Plane, b: &Plane) -> f64 {
    let bits = |p: &Plane| {
        let s = p.shrink((p.w.max(p.h) as f64 / 160.0).max(1.0));
        let mut v = s.d.clone();
        v.sort_by(f32::total_cmp);
        (s, v[v.len() / 2])
    };
    let ((a, ma), (b, mb)) = (bits(a), bits(b));
    if (a.w, a.h) != (b.w, b.h) {
        return 0.0;
    }
    let used: Vec<bool> = a.d.iter().zip(&b.d).filter(|(x, y)| (*x - ma).abs() > 3.0 && (*y - mb).abs() > 3.0).map(|(x, y)| (*x > ma) == (*y > mb)).collect();
    if used.len() < a.d.len() / 5 { 0.0 } else { used.iter().filter(|v| **v).count() as f64 / used.len() as f64 }
}

/// 1 where a photo agrees with the reference, 0 where something moved.
fn agreement(reference: &Plane, other: &Plane, valid: &(dyn Fn(usize, usize) -> bool + Sync)) -> Plane {
    let (a, b) = (reference.blur(1.2), other.blur(1.2));
    let (w, h) = (a.w, a.h);
    let (mut ha, mut hb, mut n) = ([0f64; 256], [0f64; 256], 0.0);
    for y in 0..h {
        for x in 0..w {
            if valid(x, y) {
                ha[a.d[y * w + x].clamp(0.0, 255.0) as usize] += 1.0;
                hb[b.d[y * w + x].clamp(0.0, 255.0) as usize] += 1.0;
                n += 1.0;
            }
        }
    }
    if n < 100.0 {
        return Plane::from_fn(w, h, |_, _| 0.0);
    }
    // Brightness expected in the other photo for each brightness of the reference.
    let mut low = [0f32; 256];
    let mut high = [255f32; 256];
    let (mut ca, mut cb, mut j) = (0.0, 0.0, 0usize);
    for i in 0..256 {
        while j < 255 && cb + hb[j] < ca + 1e-9 {
            cb += hb[j];
            j += 1;
        }
        low[i] = j as f32;
        ca += ha[i];
        let (mut k, mut ck) = (j, cb);
        while k < 255 && ck + hb[k] < ca - 1e-9 {
            ck += hb[k];
            k += 1;
        }
        high[i] = k as f32;
    }
    let raw = Plane::from_fn(w, h, |x, y| {
        if !valid(x, y) {
            return 0.0;
        }
        let v = a.d[y * w + x];
        let lo = if v < 9.0 { 0.0 } else { low[(v - 9.0) as usize] };
        // Where the reference is burnt out, anything brighter is expected.
        let hi = if v > 245.0 { 255.0 } else { high[(v + 9.0) as usize] };
        let o = b.d[y * w + x];
        let d = (lo - o).max(o - hi).max(0.0);
        (-(d / 14.0).powi(2)).exp()
    });
    // Something that moved is discarded with its outline.
    let wide = Plane::from_fn(w, h, |x, y| {
        let mut m = 1f32;
        for v in y.max(2) - 2..=(y + 2).min(h - 1) {
            for u in x.max(2) - 2..=(x + 2).min(w - 1) {
                m = m.min(raw.d[v * w + u]);
            }
        }
        m
    });
    wide.blur(2.0)
}

fn hdr(paths: &[PathBuf], deghost: bool, ctx: &Ctx) -> Result<(RgbImage, Vec<String>), String> {
    let n = paths.len();
    if !(2..=9).contains(&n) {
        return Err("Choisissez de 2 à 9 photos de la même scène, prises avec des expositions différentes.".into());
    }
    let mut notes = Vec::new();
    // Memory: each photo is kept with its weights until the end.
    let budget = (90e6 / n as f64).min(20e6);
    let mut photos: Vec<RgbImage> = Vec::new();
    let (mut w, mut h) = (0, 0);
    for (i, p) in paths.iter().enumerate() {
        ctx.step((i * 20 / n) as u32, &format!("Lecture de {}…", name(p)))?;
        let img = load(p)?;
        if i == 0 {
            let k = (budget / (img.width() as f64 * img.height() as f64)).sqrt().min(1.0);
            (w, h) = ((img.width() as f64 * k) as u32, (img.height() as f64 * k) as u32);
            if k < 1.0 {
                notes.push(format!("Photos réduites à {} × {} px pour limiter la mémoire utilisée.", w, h));
            }
        }
        let (a, b) = (img.width() as f64 / img.height() as f64, w as f64 / h as f64);
        if (a / b - 1.0).abs() > 0.02 {
            return Err(format!("{} n’a pas les mêmes proportions que la première photo : ces photos ne viennent pas d’une même série.", name(p)));
        }
        photos.push(resized(img, w, h));
    }
    let gray: Vec<Plane> = photos.iter().map(Plane::luma).collect();
    let share = |p: &Plane, f: &dyn Fn(f32) -> bool| p.d.iter().step_by(7).filter(|v| f(**v)).count() as f64 / (p.d.len() / 7).max(1) as f64;
    let reference = (0..n).max_by(|a, b| share(&gray[*a], &|v| (25.0..230.0).contains(&v)).total_cmp(&share(&gray[*b], &|v| (25.0..230.0).contains(&v)))).unwrap();
    let mean: Vec<f64> = gray.iter().map(|g| g.d.iter().step_by(7).map(|v| *v as f64).sum::<f64>() / (g.d.len() / 7).max(1) as f64).collect();
    if mean.iter().all(|m| (m - mean[0]).abs() < 5.0) {
        notes.push("Ces photos ont presque la même exposition : le résultat gagne peu de détails dans les ombres et les hautes lumières.".into());
    }

    ctx.step(22, "Alignement des photos…")?;
    let f = (w.max(h) as f64 / WORK).max(1.0);
    let work: Vec<Plane> = gray.iter().map(|g| g.shrink(f)).collect();
    let feats: Vec<Vec<Feature>> = work.iter().map(features).collect();
    // Half size at most for the precise comparison: enough for a third of a pixel.
    let f2 = (w.max(h) as f64 / 2600.0).max(1.0);
    let fine: Vec<Plane> = gray.iter().map(|g| g.shrink(f2)).collect();
    let spots: Vec<P2> = feats[reference].iter().step_by((feats[reference].len() / 500).max(1)).map(|s| s.p.map(|v| v * f / f2)).collect();
    let rescale = |m: &M3, k: f64| -> M3 { [m[0], m[1], m[2] * k, m[3], m[4], m[5] * k, m[6] / k, m[7] / k, m[8]] };
    let mut warps = Vec::new();
    for i in 0..n {
        ctx.step(24 + (i * 12 / n) as u32, "Alignement des photos…")?;
        if i == reference {
            warps.push(ID);
            continue;
        }
        let m = matches(&feats[reference], &feats[i]);
        let found = ransac(&m, 3.0).filter(|(_, ok)| ok.len() >= 20.max(m.len() / 5)).map(|r| r.0);
        let start = match found {
            Some(h) => rescale(&h, f / f2),
            // Very different exposures share few details, but a tripod needs no alignment.
            None if same_picture(&work[reference], &work[i]) > 0.86 => ID,
            None => return Err(format!("{} ne semble pas montrer la même scène que {} : impossible de les aligner.", name(&paths[i]), name(&paths[reference]))),
        };
        warps.push(rescale(&refine(&start, &fine[reference], &fine[i], &spots), f2));
    }
    drop((work, fine));

    let (wu, hu) = (w as usize, h as usize);
    let (cx, cy) = ((w as f64 - 1.0) / 2.0, (h as f64 - 1.0) / 2.0);
    let place = |i: usize, x: usize, y: usize| { let p = map(&warps[i], [x as f64 - cx, y as f64 - cy]); [p[0] + cx, p[1] + cy] };
    let inside = |p: P2| p[0] >= -0.5 && p[1] >= -0.5 && p[0] <= w as f64 - 0.5 && p[1] <= h as f64 - 0.5;
    drop(gray);
    for i in 0..n {
        if warps[i] == ID {
            continue;
        }
        ctx.step(37 + (i * 8 / n) as u32, "Alignement des photos…")?;
        let mut out = RgbImage::new(w, h);
        out.par_chunks_mut(wu * 3).enumerate().for_each(|(y, r)| {
            for x in 0..wu {
                let p = place(i, x, y);
                let v = sample(&photos[i], p[0], p[1]);
                r[x * 3..x * 3 + 3].copy_from_slice(&v.map(|v| v.round().clamp(0.0, 255.0) as u8));
            }
        });
        photos[i] = out;
    }

    ctx.step(46, "Choix des meilleures zones…")?;
    let small = (w.max(h) as f64 / 900.0).max(1.0);
    let ref_small = Plane::luma(&photos[reference]).shrink(small);
    let mut moved = 0.0f64;
    let mut weights: Vec<Plane> = Vec::new();
    for i in 0..n {
        ctx.step(46 + (i * 10 / n) as u32, "Choix des meilleures zones…")?;
        let g = Plane::luma(&photos[i]);
        let still = (deghost && i != reference).then(|| {
            let a = agreement(&ref_small, &g.shrink(small), &|x, y| inside(place(i, (x as f64 * small) as usize, (y as f64 * small) as usize)));
            moved = moved.max(share(&a, &|v| v < 0.3));
            a
        });
        let px = photos[i].as_raw();
        weights.push(Plane::from_fn(wu, hu, |x, y| {
            if i != reference && !inside(place(i, x, y)) {
                return 0.0;
            }
            let k = (y * wu + x) * 3;
            let c: [f32; 3] = std::array::from_fn(|c| px[k + c] as f32 / 255.0);
            let m = (c[0] + c[1] + c[2]) / 3.0;
            let sat = (c.iter().map(|v| (v - m).powi(2)).sum::<f32>() / 3.0).sqrt();
            let well: f32 = c.iter().map(|v| (-(v - 0.5).powi(2) / 0.08).exp()).product();
            let at = |x: usize, y: usize| g.d[y * wu + x];
            let lap = (at(x.max(1) - 1, y) + at((x + 1).min(wu - 1), y) + at(x, y.max(1) - 1) + at(x, (y + 1).min(hu - 1)) - 4.0 * at(x, y)).abs() / 255.0;
            let v = (lap + 0.01) * (sat + 0.02) * (well + 0.001);
            v * still.as_ref().map_or(1.0, |s| s.at((x as f64 + 0.5) / small - 0.5, (y as f64 + 0.5) / small - 0.5).powi(3)) + if i == reference { 1e-7 } else { 0.0 }
        }));
    }
    let total = Plane::from_fn(wu, hu, |x, y| weights.iter().map(|p| p.d[y * wu + x]).sum::<f32>().max(1e-12));
    let weights: Vec<Vec<u16>> = weights.into_iter().map(|p| p.d.par_iter().zip(&total.d).map(|(v, t)| (v / t * 65535.0) as u16).collect()).collect();
    drop(total);
    if moved > 0.004 {
        notes.push("Des éléments ont bougé entre les photos : à ces endroits, une seule photo est utilisée.".into());
    }

    let levels = ((wu.min(hu) as f64).log2() as usize).saturating_sub(2).clamp(1, 8);
    let step = 1usize << levels;
    let (bw, bh) = (wu.div_ceil(step) * step, hu.div_ceil(step) * step);
    let areas = vec![Area { x: 0, y: 0, w: bw, h: bh }; n];
    let value = |i: usize, c: usize| Plane::from_fn(bw, bh, |x, y| photos[i].as_raw()[(y.min(hu - 1) * wu + x.min(wu - 1)) * 3 + c] as f32);
    let weight = |i: usize| Plane::from_fn(bw, bh, |x, y| weights[i][y.min(hu - 1) * wu + x.min(wu - 1)] as f32 / 65535.0);
    let img = blend(bw, bh, levels, &areas, &value, &weight, ctx, 57)?;
    Ok((imageops::crop_imm(&img, 0, 0, w, h).to_image(), notes))
}

// ---------------------------------------------------------------------------
// Panorama

/// Groups joined by the best links; returns the links kept, and the group of each photo.
fn tree(n: usize, links: &[Link]) -> (Vec<usize>, Vec<usize>) {
    let mut group: Vec<usize> = (0..n).collect();
    let mut order: Vec<usize> = (0..links.len()).collect();
    order.sort_by_key(|i| std::cmp::Reverse(links[*i].pairs.len()));
    let mut kept = Vec::new();
    for i in order {
        let (a, b) = (group[links[i].a], group[links[i].b]);
        if a != b {
            group.iter_mut().filter(|g| **g == b).for_each(|g| *g = a);
            kept.push(i);
        }
    }
    (kept, group)
}

/// Photos in the order in which they can be placed from `start`: (photo, neighbour already placed, link).
fn walk(start: usize, kept: &[usize], links: &[Link]) -> Vec<(usize, usize, usize)> {
    let mut out: Vec<(usize, usize, usize)> = vec![(start, start, usize::MAX)];
    let mut i = 0;
    while i < out.len() {
        let me = out[i].0;
        for &k in kept {
            let l = &links[k];
            let other = if l.a == me { l.b } else if l.b == me { l.a } else { continue };
            if !out.iter().any(|o| o.0 == other) {
                out.push((other, me, k));
            }
        }
        i += 1;
    }
    out
}

fn wrap(a: f64) -> f64 {
    a - (a / std::f64::consts::TAU).round() * std::f64::consts::TAU
}

/// Turns the world so that the horizon is straight, from the way the photos are held.
fn level(cams: &mut [Cam], reference: usize) {
    let rows = |c: &Cam, r: usize| [c[r * 3], c[r * 3 + 1], c[r * 3 + 2]];
    let cross = |a: [f64; 3], b: [f64; 3]| [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    let dot = |a: [f64; 3], b: [f64; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    let unit = |a: [f64; 3]| { let n = dot(a, a).sqrt().max(1e-12); a.map(|v| v / n) };
    // All "right" directions lie in the horizontal plane: "down" is perpendicular to them.
    let mut s = [0.0; 9];
    for c in cams.iter() {
        let x = rows(c, 0);
        (0..9).for_each(|i| s[i] += x[i / 3] * x[i % 3]);
    }
    let spread = cams.iter().map(|c| dot(rows(c, 0), rows(&cams[reference], 0)).clamp(-1.0, 1.0).acos()).fold(0.0, f64::max);
    let mut down = rows(&cams[reference], 1);
    if spread > 0.14 {
        // Smallest direction of `s`: the inverse makes it the largest.
        let m: M3 = std::array::from_fn(|i| s[i] + if i % 4 == 0 { 1e-6 } else { 0.0 });
        if let Some(inv) = invert(&m) {
            let mut v = down;
            (0..60).for_each(|_| v = unit(vec3(&inv, v)));
            if dot(v, down) < 0.0 { v = v.map(|c| -c) }
            // A tilt that large would be a wrong guess, not a tilted camera.
            if dot(v, down) > 0.8 { down = v }
        }
    }
    let front = cams.iter().map(|c| rows(c, 2)).fold([0.0; 3], |a, b| [a[0] + b[0], a[1] + b[1], a[2] + b[2]]);
    let front = if dot(front, front) < 0.05 { rows(&cams[reference], 2) } else { front };
    let k = dot(front, down);
    let z = unit([front[0] - k * down[0], front[1] - k * down[1], front[2] - k * down[2]]);
    let x = cross(down, z);
    let t = [x[0], down[0], z[0], x[1], down[1], z[1], x[2], down[2], z[2]];
    for c in cams.iter_mut() {
        *c = cam(&mul(&mat(c), &t), c[9]);
    }
}

/// Where each photo goes in the result.
struct Layout {
    model: Model,
    cams: Vec<Cam>,
    /// Vertical panorama: the two axes are exchanged.
    upright: bool,
    /// Result pixels per unit (radian or working pixel).
    scale: f64,
    left: f64,
    top: f64,
    w: usize,
    h: usize,
}

impl Layout {
    /// From the result to a photo, in working pixels from its centre.
    fn back(&self, i: usize, x: f64, y: f64) -> Option<P2> {
        let (u, v) = (x / self.scale + self.left, y / self.scale + self.top);
        match self.model {
            Model::Flat => {
                let m = invert(&mat(&self.cams[i]))?;
                let p = vec3(&m, [u, v, 1.0]);
                (p[2] > 1e-9).then(|| [p[0] / p[2], p[1] / p[2]])
            }
            Model::Turning => {
                let (u, v) = if self.upright { (v, u) } else { (u, v) };
                let p = vec3(&mat(&self.cams[i]), [u.sin(), v, u.cos()]);
                if p[2] < 0.05 {
                    return None;
                }
                let q = [p[0] / p[2] * self.cams[i][9], p[1] / p[2] * self.cams[i][9]];
                Some(if self.upright { [q[1], q[0]] } else { q })
            }
        }
    }
}

fn arrange(cams: Vec<Cam>, model: Model, upright: bool, sizes: &[P2], order: &[(usize, usize, usize)], full: f64) -> Option<(Layout, Vec<[f64; 4]>)> {
    let mut boxes = vec![[f64::MAX, f64::MAX, f64::MIN, f64::MIN]; cams.len()];
    let mut yaws = vec![0.0; cams.len()];
    for &(i, from, _) in order {
        let own = vec3(&transpose(&mat(&cams[i])), [0.0, 0.0, 1.0]);
        yaws[i] = if model == Model::Flat { 0.0 } else { yaws[from] + wrap(own[0].atan2(own[2]) - yaws[from]) };
        let [w, h] = sizes[i].map(|v| v / 2.0);
        for k in 0..=40 {
            let t = k as f64 / 20.0 - 1.0;
            for p in [[t * w, -h], [t * w, h], [-w, t * h], [w, t * h]] {
                let q = match model {
                    Model::Flat => {
                        let v = vec3(&mat(&cams[i]), [p[0], p[1], 1.0]);
                        if v[2] < 0.12 {
                            return None;
                        }
                        [v[0] / v[2], v[1] / v[2]]
                    }
                    Model::Turning => {
                        let p = if upright { [p[1], p[0]] } else { p };
                        let r = vec3(&transpose(&mat(&cams[i])), [p[0], p[1], cams[i][9]]);
                        let q = [yaws[i] + wrap(r[0].atan2(r[2]) - yaws[i]), (r[1] / r[0].hypot(r[2]).max(1e-9)).clamp(-4.0, 4.0)];
                        if upright { [q[1], q[0]] } else { q }
                    }
                };
                let b = &mut boxes[i];
                *b = [b[0].min(q[0]), b[1].min(q[1]), b[2].max(q[0]), b[3].max(q[1])];
            }
        }
    }
    let all = boxes.iter().fold([f64::MAX, f64::MAX, f64::MIN, f64::MIN], |a, b| [a[0].min(b[0]), a[1].min(b[1]), a[2].max(b[2]), a[3].max(b[3])]);
    let (w, h) = (all[2] - all[0], all[3] - all[1]);
    if !(w > 0.0 && h > 0.0 && w.is_finite() && h.is_finite()) {
        return None;
    }
    let mut f: Vec<f64> = cams.iter().map(|c| c[9]).collect();
    f.sort_by(f64::total_cmp);
    let unit = if model == Model::Flat { full } else { full * f[f.len() / 2] };
    // At most 36 megapixels and 30 000 pixels wide.
    let scale = unit.min((36e6 / (w * h)).sqrt()).min(30_000.0 / w.max(h));
    Some((Layout { model, cams, upright, scale, left: all[0], top: all[1], w: (w * scale).ceil() as usize + 1, h: (h * scale).ceil() as usize + 1 }, boxes))
}

/// Largest rectangle without an empty corner.
fn largest_full(w: usize, h: usize, full: &dyn Fn(usize, usize) -> bool) -> [usize; 4] {
    let mut heights = vec![0usize; w + 1];
    let (mut best, mut area) = ([0, 0, w, h], 0);
    for y in 0..h {
        for (x, v) in heights.iter_mut().enumerate().take(w) {
            *v = if full(x, y) { *v + 1 } else { 0 };
        }
        let mut stack: Vec<(usize, usize)> = Vec::new();
        for x in 0..=w {
            let mut from = x;
            while let Some(&(s, v)) = stack.last() {
                if v < heights[x] {
                    break;
                }
                if v * (x - s) > area {
                    area = v * (x - s);
                    best = [s, y + 1 - v, x - s, v];
                }
                from = s;
                stack.pop();
            }
            stack.push((from, heights[x]));
        }
    }
    best
}

fn panorama(paths: &[PathBuf], auto_crop: bool, ctx: &Ctx) -> Result<(RgbImage, Vec<String>), String> {
    let n = paths.len();
    if !(2..=12).contains(&n) {
        return Err("Choisissez de 2 à 12 photos qui se recouvrent en partie.".into());
    }
    let mut notes = Vec::new();
    // Only small copies stay in memory; each photo is read again when it is placed.
    let mut small: Vec<RgbImage> = Vec::new();
    let mut ratio: Vec<f64> = Vec::new();
    for (i, p) in paths.iter().enumerate() {
        ctx.step((i * 22 / n) as u32, &format!("Lecture de {}…", name(p)))?;
        let img = load(p)?;
        let k = (WORK / img.width().max(img.height()) as f64).min(1.0);
        ratio.push(1.0 / k);
        let (w, h) = ((img.width() as f64 * k).round() as u32, (img.height() as f64 * k).round() as u32);
        small.push(if k < 0.5 { imageops::resize(&img, w, h, FilterType::Triangle) } else { resized(img, w, h) });
    }
    ctx.step(23, "Recherche des zones communes…")?;
    let gray: Vec<Plane> = small.iter().map(Plane::luma).collect();
    let feats: Vec<Vec<Feature>> = gray.iter().map(features).collect();
    let all: Vec<(usize, usize)> = (0..n).flat_map(|a| (a + 1..n).map(move |b| (a, b))).collect();
    let mut links: Vec<Link> = Vec::new();
    for (k, &(a, b)) in all.iter().enumerate() {
        ctx.step(24 + (k * 14 / all.len()) as u32, "Recherche des zones communes…")?;
        let m = matches(&feats[a], &feats[b]);
        if let Some((h, pairs)) = ransac(&m, 3.0).filter(|(_, p)| p.len() >= 18.max(6 + m.len() * 22 / 100)) {
            let spots: Vec<P2> = pairs.iter().step_by((pairs.len() / 250).max(1)).map(|p| p.0).collect();
            let h = refine(&h, &gray[a], &gray[b], &spots);
            // The corners moved onto the precise homography, unless they disagree with it (depth).
            let pairs = pairs.into_iter().map(|(p, q)| { let m = map(&h, p); (p, if (m[0] - q[0]).hypot(m[1] - q[1]) < 1.5 { m } else { q }) }).collect();
            links.push(Link { a, b, h, pairs });
        }
    }
    let (kept, group) = tree(n, &links);
    if kept.len() + 1 < n {
        let largest = (0..n).max_by_key(|g| group.iter().filter(|x| *x == g).count()).unwrap();
        let alone: Vec<String> = (0..n).filter(|i| group[*i] != largest).map(|i| name(&paths[i])).collect();
        return Err(if kept.is_empty() {
            "Ces photos n’ont pas assez de zones communes pour être assemblées. Il faut qu’elles se recouvrent d’environ un tiers, prises du même endroit.".into()
        } else {
            format!("Pas assez de zones communes entre {} et les autres photos. Retirez-les de la sélection, ou ajoutez une photo intermédiaire (recouvrement d’environ un tiers).", alone.join(", "))
        });
    }

    ctx.step(39, "Mise en place des photos…")?;
    let reference = (0..n).min_by_key(|s| { let o = walk(*s, &kept, &links); let mut d = vec![0; n]; o.iter().skip(1).for_each(|(i, f, _)| d[*i] = d[*f] + 1); d.into_iter().max().unwrap_or(0) }).unwrap();
    let order = walk(reference, &kept, &links);
    // Homography from the neighbour already placed to the new photo.
    let step = |from: usize, k: usize| { let l = &links[k]; if l.a == from { Some(l.h) } else { invert(&l.h) } };
    let sizes: Vec<P2> = small.iter().map(|s| [s.width() as f64, s.height() as f64]).collect();
    let same = sizes.iter().all(|s| s[0].max(s[1]) == sizes[0][0].max(sizes[0][1]));

    let mut guesses: Vec<f64> = [0.6, 0.85, 1.3, 2.5, 6.0].iter().map(|k| k * WORK).collect();
    let mut own: Vec<f64> = links.iter().filter_map(|l| focal(&l.h)).filter(|f| (0.3 * WORK..20.0 * WORK).contains(f)).collect();
    own.sort_by(f64::total_cmp);
    guesses.extend(own.get(own.len() / 2));
    let turning = guesses
        .par_iter()
        .filter_map(|&f| {
            let k = [f, 0., 0., 0., f, 0., 0., 0., 1.];
            let ki = invert(&k)?;
            let mut cams = vec![cam(&ID, f); n];
            for &(i, from, l) in order.iter().skip(1) {
                let r = rotation(&mul(&mul(&ki, &step(from, l)?), &k))?;
                cams[i] = cam(&mul(&r, &mat(&cams[from])), f);
            }
            let e = adjust(Model::Turning, &mut cams, &links, reference, if same { WORK } else { 60.0 });
            cams.iter().all(|c| (0.2 * WORK..200.0 * WORK).contains(&c[9])).then_some((e, cams))
        })
        .min_by(|a, b| a.0.total_cmp(&b.0));
    let flat = (|| {
        let mut cams = vec![cam(&ID, 1.0); n];
        for &(i, from, l) in order.iter().skip(1) {
            let g = mul(&mat(&cams[from]), &invert(&step(from, l)?)?);
            cams[i] = cam(&g.map(|v| v / g[8]), 1.0);
        }
        let e = adjust(Model::Flat, &mut cams, &links, reference, 0.0);
        Some((e, cams))
    })();
    let mut full: Vec<f64> = ratio.clone();
    full.sort_by(f64::total_cmp);
    let full = full[n / 2];
    let flat = flat.and_then(|(e, c)| {
        let a = arrange(c, Model::Flat, false, &sizes, &order, full)?;
        let area: f64 = sizes.iter().map(|s| s[0] * s[1]).sum();
        let used = a.0.w as f64 * a.0.h as f64 / a.0.scale.powi(2);
        (used < area * 3.0).then_some((e, a))
    });
    let turning = turning.and_then(|(e, mut c)| {
        let axis = |c: &Cam| { let v = vec3(&transpose(&mat(c)), [0.0, 0.0, 1.0]); [v[0].atan2(v[2]), v[1].asin()] };
        let range = |k: usize, c: &[Cam]| c.iter().map(|c| axis(c)[k]).fold(f64::MIN, f64::max) - c.iter().map(|c| axis(c)[k]).fold(f64::MAX, f64::min);
        let upright = range(1, &c) > range(0, &c) * 1.3 && range(1, &c) > 0.1;
        if upright {
            const SWAP: M3 = [0., 1., 0., 1., 0., 0., 0., 0., 1.];
            c.iter_mut().for_each(|c| *c = cam(&mul(&mul(&SWAP, &mat(c)), &SWAP), c[9]));
        }
        level(&mut c, reference);
        Some((e, arrange(c, Model::Turning, upright, &sizes, &order, full)?))
    });
    let (err, (layout, boxes)) = match (turning, flat) {
        (Some(t), Some(f)) => if t.0 <= f.0 * 1.3 + 0.35 { t } else { f },
        (Some(t), None) => t,
        (None, Some(f)) => f,
        (None, None) => return Err("Ces photos ont été prises d’endroits trop différents pour former un panorama. Restez sur place et tournez seulement l’appareil.".into()),
    };
    if err > 7.0 {
        return Err("Les photos se recouvrent mais ne se raccordent pas : elles ont sans doute été prises d’endroits différents. Restez sur place et tournez seulement l’appareil.".into());
    }
    if err > 2.5 {
        notes.push("Les raccords sont approximatifs : vérifiez les objets proches et les personnes.".into());
    }

    // Exposure: one gain per photo and per colour, from the matched places.
    ctx.step(45, "Égalisation de la lumière…")?;
    let soft: Vec<[Plane; 3]> = small.iter().map(|s| { let (w, h) = (s.width() as usize, s.height() as usize); std::array::from_fn(|c| Plane::from_fn(w, h, |x, y| s.as_raw()[(y * w + x) * 3 + c] as f32).blur(3.0)) }).collect();
    let mut gains = vec![[1f32; 3]; n];
    for c in 0..3 {
        let (mut a, mut b) = (vec![0.0; n * n], vec![0.0; n]);
        for l in &links {
            let at = |i: usize, p: P2| soft[i][c].at(p[0] + (sizes[i][0] - 1.0) / 2.0, p[1] + (sizes[i][1] - 1.0) / 2.0) as f64;
            let mut r: Vec<f64> = l.pairs.iter().map(|(p, q)| (at(l.a, *p), at(l.b, *q))).filter(|(x, y)| (12.0..240.0).contains(x) && (12.0..240.0).contains(y)).map(|(x, y)| (y / x).ln()).collect();
            if r.len() < 6 {
                continue;
            }
            r.sort_by(f64::total_cmp);
            let (d, w) = (r[r.len() / 2], (r.len() as f64).sqrt());
            for (i, j, s) in [(l.a, l.b, 1.0), (l.b, l.a, -1.0)] {
                a[i * n + i] += w;
                a[i * n + j] -= w;
                b[i] += w * s * d;
            }
        }
        (0..n).for_each(|i| a[i * n + i] += 0.05);
        if let Some(g) = solve(a, b) {
            (0..n).for_each(|i| gains[i][c] = g[i].clamp(-0.9, 0.9).exp() as f32);
        }
    }
    drop((soft, small, gray));

    const LEVELS: usize = 5;
    const STEP: usize = 1 << LEVELS;
    let (bw, bh) = (layout.w.div_ceil(STEP) * STEP, layout.h.div_ceil(STEP) * STEP);
    let areas: Vec<Area> = boxes
        .iter()
        .map(|b| {
            let at = |v: f64, o: f64, max: usize| (((v - o) * layout.scale).max(0.0) as usize).min(max);
            let (x0, y0) = (at(b[0], layout.left, bw - STEP) / STEP * STEP, at(b[1], layout.top, bh - STEP) / STEP * STEP);
            let (x1, y1) = ((at(b[2], layout.left, bw - 1) + 2).div_ceil(STEP) * STEP, (at(b[3], layout.top, bh - 1) + 2).div_ceil(STEP) * STEP);
            Area { x: x0, y: y0, w: x1.min(bw) - x0, h: y1.min(bh) - y0 }
        })
        .collect();
    // Memory needed by the placed photos: three bytes per pixel, some pixels being covered several times.
    if areas.iter().map(|a| a.w * a.h).sum::<usize>() > 400_000_000 {
        return Err("Ces photos se recouvrent trop pour la mémoire disponible : gardez-en une sur deux.".into());
    }
    let mut placed: Vec<RgbImage> = Vec::new();
    // For each pixel of the result, the photo whose centre is nearest.
    let mut owner = vec![255u8; bw * bh];
    let mut best = vec![0u16; bw * bh];
    for i in 0..n {
        ctx.step(47 + (i * 20 / n) as u32, &format!("Placement de {}…", name(&paths[i])))?;
        let mut img = load(&paths[i])?;
        let shown = if layout.model == Model::Flat { layout.scale } else { layout.scale / layout.cams[i][9] };
        // Reduced first when the result is smaller than the photo, to avoid jagged details.
        if shown / ratio[i] < 0.8 {
            let k = shown / ratio[i];
            let (w, h) = ((img.width() as f64 * k) as u32, (img.height() as f64 * k) as u32);
            img = resized(img, w, h);
        }
        let (iw, ih) = (img.width() as f64, img.height() as f64);
        let (kx, ky) = (iw / sizes[i][0], ih / sizes[i][1]);
        let a = areas[i];
        let mut out = RgbImage::new(a.w as u32, a.h as u32);
        let gain = gains[i];
        out.par_chunks_mut(a.w * 3)
            .zip(owner[a.y * bw..].par_chunks_mut(bw))
            .zip(best[a.y * bw..].par_chunks_mut(bw))
            .enumerate()
            .for_each(|(y, ((r, own), bst))| {
                for x in 0..a.w {
                    let (ox, oy) = (a.x + x, a.y + y);
                    let Some(p) = layout.back(i, ox as f64, oy as f64) else { continue };
                    let (u, v) = (p[0] * kx + (iw - 1.0) / 2.0, p[1] * ky + (ih - 1.0) / 2.0);
                    let s = sample(&img, u, v);
                    (0..3).for_each(|c| r[x * 3 + c] = (s[c] * gain[c]).round().clamp(0.0, 255.0) as u8);
                    if u >= 0.0 && v >= 0.0 && u <= iw - 1.0 && v <= ih - 1.0 && ox < layout.w && oy < layout.h {
                        let near = |t: f64, n: f64| (t + 0.5).min(n - t - 0.5) / (n / 2.0);
                        let d = 1 + (near(u, iw) * near(v, ih) * 65_000.0).clamp(0.0, 65_000.0) as u16;
                        if d > bst[ox] {
                            bst[ox] = d;
                            own[ox] = i as u8;
                        }
                    }
                }
            });
        placed.push(out);
    }
    drop(best);
    let value = |i: usize, c: usize| Plane::from_fn(areas[i].w, areas[i].h, |x, y| placed[i].as_raw()[(y * areas[i].w + x) * 3 + c] as f32);
    let weight = |i: usize| Plane::from_fn(areas[i].w, areas[i].h, |x, y| (owner[(areas[i].y + y) * bw + areas[i].x + x] == i as u8) as u8 as f32);
    let mut img = blend(bw, bh, LEVELS, &areas, &value, &weight, ctx, 68)?;
    img.par_chunks_mut(3).zip(&owner).for_each(|(p, o)| if *o == 255 { p.fill(0) });

    let mut crop = [0, 0, layout.w, layout.h];
    if auto_crop {
        let k = (layout.w.max(layout.h) / 900).max(1);
        let (gw, gh) = (layout.w / k, layout.h / k);
        let r = largest_full(gw, gh, &|x, y| (y * k..(y + 1) * k).all(|v| owner[v * bw + x * k..v * bw + (x + 1) * k].iter().all(|o| *o != 255)));
        if r[2] * k >= 32 && r[3] * k >= 32 {
            crop = r.map(|v| v * k);
        }
    }
    let out = imageops::crop_imm(&img, crop[0] as u32, crop[1] as u32, crop[2] as u32, crop[3] as u32).to_image();
    let native = if layout.model == Model::Flat { full } else { full * layout.cams[reference][9] };
    if layout.scale < native * 0.98 {
        notes.push(format!("Panorama réduit à {} % de la définition des photos pour limiter la mémoire utilisée.", (layout.scale / native * 100.0) as u32));
    }
    Ok((out, notes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    /// A picture with details everywhere: smooth noise and blocks.
    fn scene(w: u32, h: u32) -> RgbImage {
        let mut r = Rng(42);
        let noise: Vec<f32> = (0..64 * 64).map(|_| r.below(256) as f32).collect();
        let n = Plane { w: 64, h: 64, d: noise };
        let blocks: Vec<[u32; 7]> = (0..(w * h / 2500)).map(|_| [r.below(w as usize) as u32, r.below(h as usize) as u32, 8 + r.below(50) as u32, 8 + r.below(50) as u32, 30 + r.below(190) as u32, 30 + r.below(190) as u32, 30 + r.below(190) as u32]).collect();
        let mut img = RgbImage::from_fn(w, h, |x, y| {
            let v = n.at(x as f64 / 23.0 % 63.0, y as f64 / 23.0 % 63.0);
            image::Rgb([(50.0 + v * 0.5) as u8, (60.0 + v * 0.4) as u8, (90.0 + v * 0.3) as u8])
        });
        for b in blocks {
            for y in b[1]..(b[1] + b[3]).min(h) {
                for x in b[0]..(b[0] + b[2]).min(w) {
                    img.put_pixel(x, y, image::Rgb([b[4] as u8, b[5] as u8, b[6] as u8]));
                }
            }
        }
        imageops::blur(&img, 0.8)
    }
    fn view(src: &RgbImage, w: u32, h: u32, gain: f32, f: impl Fn(f64, f64) -> P2 + Sync) -> RgbImage {
        RgbImage::from_fn(w, h, |x, y| { let p = f(x as f64, y as f64); image::Rgb(sample(src, p[0], p[1]).map(|v| (v * gain).round().clamp(0.0, 255.0) as u8)) })
    }
    struct Dir(PathBuf);
    impl Dir {
        fn new() -> Self { let d = std::env::temp_dir().join(format!("toolityy-merge-{:x}", rand::random::<u64>())); fs::create_dir_all(&d).unwrap(); Dir(d) }
        fn put(&self, n: &str, i: &RgbImage) -> PathBuf { let p = self.0.join(n); i.save(&p).unwrap(); p }
    }
    impl Drop for Dir { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); } }
    static GO: AtomicBool = AtomicBool::new(false);
    fn error(a: &RgbImage, b: &RgbImage, margin: u32) -> f64 {
        assert_eq!(a.dimensions(), b.dimensions());
        let (mut s, mut n) = (0.0, 0.0);
        for y in margin..a.height() - margin { for x in margin..a.width() - margin { for c in 0..3 { s += (a.get_pixel(x, y)[c] as f64 - b.get_pixel(x, y)[c] as f64).abs(); n += 1.0; } } }
        s / n
    }

    #[test]
    fn hand_held_exposures_are_aligned_and_a_passer_by_does_not_ghost() {
        let src = scene(760, 560);
        let mid = view(&src, 600, 420, 1.0, |x, y| [x + 80.0, y + 70.0]);
        let (s, c) = 0.02f64.sin_cos();
        let moved = |dx: f64, dy: f64| move |x: f64, y: f64| [c * x - s * y + 80.0 + dx, s * x + c * y + 70.0 + dy];
        let mut dark = view(&src, 600, 420, 0.45, moved(11.3, -7.6));
        for y in 150..230 { for x in 200..260 { dark.put_pixel(x, y, image::Rgb([110, 5, 5])); } }
        let light = view(&src, 600, 420, 1.7, |x, y| [x + 74.4, y + 79.2]);
        let d = Dir::new();
        let paths = [d.put("a.png", &dark), d.put("b.png", &mid), d.put("c.png", &light)];
        let before = fs::read(&paths[1]).unwrap();
        let (out, notes) = hdr(&paths, true, &Ctx { stop: &GO, tell: &|_, _| {} }).unwrap();
        // Same shapes as the middle photo: compare after removing local brightness.
        let (a, b) = (Plane::luma(&out), Plane::luma(&mid));
        let (ga, gb) = (a.blur(6.0), b.blur(6.0));
        let (mut xy, mut xx, mut yy) = (0f64, 0f64, 0f64);
        for i in 0..a.d.len() { let (p, q) = ((a.d[i] - ga.d[i]) as f64, (b.d[i] - gb.d[i]) as f64); xy += p * q; xx += p * p; yy += q * q; }
        assert!(xy / (xx * yy).sqrt() > 0.97, "{}", xy / (xx * yy).sqrt());
        // The red shape exists in one photo only: nothing of it must remain.
        let red = |i: &RgbImage| (170..210).flat_map(|y| (215..245).map(move |x| (x, y))).map(|(x, y)| i.get_pixel(x, y)[0] as f64 - i.get_pixel(x, y)[1] as f64).sum::<f64>() / 1200.0;
        assert!((red(&out) - red(&mid)).abs() < 12.0, "{} {}", red(&out), red(&mid));
        assert!(!notes.is_empty());
        assert_eq!(before, fs::read(&paths[1]).unwrap());
    }

    #[test]
    fn overlapping_crops_give_back_the_picture() {
        let src = scene(1300, 520);
        let cut = |x: u32, y: u32, g: f32| view(&src, 520, 440, g, move |a, b| [a + x as f64, b + y as f64]);
        let d = Dir::new();
        // Any order, and one photo darker.
        let paths = [d.put("3.png", &cut(740, 36, 1.0)), d.put("1.png", &cut(20, 30, 1.0)), d.put("2.png", &cut(380, 44, 0.8))];
        let (out, _) = panorama(&paths, true, &Ctx { stop: &GO, tell: &|_, _| {} }).unwrap();
        assert!(out.width() > 1150 && out.height() > 380, "{:?}", out.dimensions());
        // Found again in the original.
        let (a, b) = (Plane::luma(&out), Plane::luma(&src));
        let (h, _) = ransac(&matches(&features(&a), &features(&b)), 3.0).unwrap();
        let (cx, cy) = ((a.w as f64 - 1.0) / 2.0, (a.h as f64 - 1.0) / 2.0);
        let same = view(&src, out.width(), out.height(), 1.0, |x, y| { let p = map(&h, [x - cx, y - cy]); [p[0] + 649.5, p[1] + 259.5] });
        // The overall brightness is free: compare with it removed.
        let mean = |i: &RgbImage| i.iter().map(|v| *v as f64).sum::<f64>() / i.len() as f64;
        let k = (mean(&same) / mean(&out)) as f32;
        let out = RgbImage::from_fn(out.width(), out.height(), |x, y| image::Rgb(out.get_pixel(x, y).0.map(|v| (v as f32 * k).round().min(255.0) as u8)));
        assert!(error(&out, &same, 12) < 7.0, "{}", error(&out, &same, 12));
    }

    #[test]
    fn views_of_a_turning_camera_are_joined() {
        // The scene is on a cylinder; three views 25 degrees apart.
        let src = scene(1800, 700);
        let f = 620.0;
        let shot = |yaw: f64| view(&src, 600, 480, 1.0, move |x, y| { let (x, y) = (x - 299.5, y - 239.5); [900.0 + 600.0 * (yaw + (x / f).atan()), 350.0 + 600.0 * y / x.hypot(f)] });
        let d = Dir::new();
        let paths = [d.put("a.png", &shot(-0.44)), d.put("b.png", &shot(0.0)), d.put("c.png", &shot(0.44))];
        let (out, _) = panorama(&paths, true, &Ctx { stop: &GO, tell: &|_, _| {} }).unwrap();
        // 1.79 radians wide for a focal length of 620.
        assert!((out.width() as f64 / (1.79 * f) - 1.0).abs() < 0.08, "{:?}", out.dimensions());
        let (a, b) = (Plane::luma(&out), Plane::luma(&src));
        let (h, _) = ransac(&matches(&features(&a), &features(&b)), 3.0).unwrap();
        let (cx, cy) = ((a.w as f64 - 1.0) / 2.0, (a.h as f64 - 1.0) / 2.0);
        let same = view(&src, out.width(), out.height(), 1.0, |x, y| { let p = map(&h, [x - cx, y - cy]); [p[0] + 899.5, p[1] + 349.5] });
        assert!(error(&out, &same, 12) < 9.0, "{}", error(&out, &same, 12));
    }

    #[test]
    fn photos_without_overlap_are_refused_and_a_merge_can_be_stopped() {
        let src = scene(1300, 520);
        let cut = |x: u32| view(&src, 400, 400, 1.0, move |a, b| [a + x as f64, b + 40.0]);
        let d = Dir::new();
        let paths = [d.put("un.png", &cut(0)), d.put("deux.png", &cut(200)), d.put("loin.png", &cut(880))];
        let ctx = Ctx { stop: &GO, tell: &|_, _| {} };
        assert!(panorama(&paths, true, &ctx).unwrap_err().contains("loin.png"));
        assert!(panorama(&[paths[0].clone(), paths[2].clone()], true, &ctx).unwrap_err().contains("zones communes"));
        assert!(hdr(&[paths[0].clone(), paths[2].clone()], true, &ctx).unwrap_err().contains("même scène"));
        assert_eq!(panorama(&paths, true, &Ctx { stop: &AtomicBool::new(true), tell: &|_, _| {} }).unwrap_err(), CANCELLED);
    }

    #[test]
    fn results_are_new_files() {
        let src = scene(500, 300);
        let d = Dir::new();
        let a = d.put("a.png", &src);
        let b = d.put("b.png", &view(&src, 500, 300, 0.6, |x, y| [x, y]));
        let req = || MergeRequest { job: "t".into(), kind: "hdr".into(), paths: vec![a.to_string_lossy().into(), b.to_string_lossy().into()], out_dir: String::new(), format: "jpg".into(), deghost: false, auto_crop: true };
        let (one, two) = (run(req(), &|_, _| {}).unwrap(), run(req(), &|_, _| {}).unwrap());
        assert!(one.path.ends_with("a_HDR.jpg") && two.path.ends_with("a_HDR_2.jpg"));
        assert_eq!((one.width, one.height), (500, 300));
    }
}
