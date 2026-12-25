//! Finds how photos of the same scene fit together: corners, matching, homographies and cameras.
//! Coordinates are in pixels from the centre of each picture.

use image::RgbImage;
use rayon::prelude::*;

pub type M3 = [f64; 9];
pub type P2 = [f64; 2];

pub const ID: M3 = [1., 0., 0., 0., 1., 0., 0., 0., 1.];

pub fn mul(a: &M3, b: &M3) -> M3 {
    std::array::from_fn(|i| (0..3).map(|k| a[i / 3 * 3 + k] * b[k * 3 + i % 3]).sum())
}
pub fn transpose(m: &M3) -> M3 {
    std::array::from_fn(|i| m[i % 3 * 3 + i / 3])
}
pub fn det(m: &M3) -> f64 {
    m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6])
}
pub fn invert(m: &M3) -> Option<M3> {
    let d = det(m);
    if !d.is_finite() || d.abs() < 1e-14 {
        return None;
    }
    let c = |a: usize, b: usize, e: usize, f: usize| (m[a] * m[b] - m[e] * m[f]) / d;
    Some([c(4, 8, 5, 7), c(2, 7, 1, 8), c(1, 5, 2, 4), c(5, 6, 3, 8), c(0, 8, 2, 6), c(2, 3, 0, 5), c(3, 7, 4, 6), c(1, 6, 0, 7), c(0, 4, 1, 3)])
}
pub fn vec3(m: &M3, v: [f64; 3]) -> [f64; 3] {
    std::array::from_fn(|i| m[i * 3] * v[0] + m[i * 3 + 1] * v[1] + m[i * 3 + 2] * v[2])
}
pub fn map(m: &M3, p: P2) -> P2 {
    let v = vec3(m, [p[0], p[1], 1.0]);
    [v[0] / v[2], v[1] / v[2]]
}

/// Gauss elimination; `a` is n x n followed by nothing, `b` the right hand side.
pub fn solve(mut a: Vec<f64>, mut b: Vec<f64>) -> Option<Vec<f64>> {
    let n = b.len();
    for c in 0..n {
        let p = (c..n).max_by(|x, y| a[x * n + c].abs().total_cmp(&a[y * n + c].abs()))?;
        if !(a[p * n + c].abs() > 1e-13) {
            return None;
        }
        if p != c {
            for k in 0..n {
                a.swap(p * n + k, c * n + k);
            }
            b.swap(p, c);
        }
        for r in c + 1..n {
            let f = a[r * n + c] / a[c * n + c];
            if f != 0.0 {
                for k in c..n {
                    a[r * n + k] -= f * a[c * n + k];
                }
                b[r] -= f * b[c];
            }
        }
    }
    for r in (0..n).rev() {
        let s: f64 = (r + 1..n).map(|k| a[r * n + k] * b[k]).sum();
        b[r] = (b[r] - s) / a[r * n + r];
    }
    b.iter().all(|v| v.is_finite()).then_some(b)
}

/// One channel picture.
#[derive(Clone)]
pub struct Plane {
    pub w: usize,
    pub h: usize,
    pub d: Vec<f32>,
}

impl Plane {
    pub fn new(w: usize, h: usize) -> Self {
        Plane { w, h, d: vec![0.0; w * h] }
    }
    pub fn from_fn(w: usize, h: usize, f: impl Fn(usize, usize) -> f32 + Sync) -> Self {
        let mut p = Plane::new(w, h);
        p.d.par_chunks_mut(w.max(1)).enumerate().for_each(|(y, r)| r.iter_mut().enumerate().for_each(|(x, v)| *v = f(x, y)));
        p
    }
    pub fn luma(img: &RgbImage) -> Self {
        let (w, h) = (img.width() as usize, img.height() as usize);
        let s = img.as_raw();
        Plane::from_fn(w, h, |x, y| {
            let i = (y * w + x) * 3;
            0.299 * s[i] as f32 + 0.587 * s[i + 1] as f32 + 0.114 * s[i + 2] as f32
        })
    }
    /// Bilinear, repeated beyond the edges.
    pub fn at(&self, x: f64, y: f64) -> f32 {
        let (x, y) = (x.clamp(0.0, (self.w - 1) as f64), y.clamp(0.0, (self.h - 1) as f64));
        let (x0, y0) = (x as usize, y as usize);
        let (x1, y1) = ((x0 + 1).min(self.w - 1), (y0 + 1).min(self.h - 1));
        let (fx, fy) = ((x - x0 as f64) as f32, (y - y0 as f64) as f32);
        let r = |y: usize| self.d[y * self.w + x0] * (1.0 - fx) + self.d[y * self.w + x1] * fx;
        r(y0) * (1.0 - fy) + r(y1) * fy
    }
    pub fn blur(&self, sigma: f32) -> Plane {
        let r = (sigma * 2.5).ceil() as isize;
        let k: Vec<f32> = (-r..=r).map(|i| (-(i * i) as f32 / (2.0 * sigma * sigma)).exp()).collect();
        let s: f32 = k.iter().sum();
        let (w, h) = (self.w, self.h);
        let t = Plane::from_fn(w, h, |x, y| k.iter().enumerate().map(|(i, k)| k * self.d[y * w + (x as isize + i as isize - r).clamp(0, w as isize - 1) as usize]).sum::<f32>() / s);
        Plane::from_fn(w, h, |x, y| k.iter().enumerate().map(|(i, k)| k * t.d[(y as isize + i as isize - r).clamp(0, h as isize - 1) as usize * w + x]).sum::<f32>() / s)
    }
    /// Smaller copy (factor >= 1).
    pub fn shrink(&self, f: f64) -> Plane {
        let src = if f > 1.05 { self.blur(0.45 * f as f32) } else { self.clone() };
        let (w, h) = (((self.w as f64 / f) as usize).max(1), ((self.h as f64 / f) as usize).max(1));
        Plane::from_fn(w, h, |x, y| src.at((x as f64 + 0.5) * f - 0.5, (y as f64 + 0.5) * f - 0.5))
    }
}

pub struct Rng(pub u64);
impl Rng {
    pub fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    pub fn below(&mut self, n: usize) -> usize {
        ((self.next() >> 11) as usize) % n
    }
}

pub struct Feature {
    pub p: P2,
    bits: [u64; 4],
}

const EDGE: usize = 22;

/// Corners spread over the picture, each with a description that ignores brightness and rotation.
pub fn features(img: &Plane) -> Vec<Feature> {
    let mut rng = Rng(0x9E37_79B9_7F4A_7C15);
    let mut spot = || {
        let g = |r: &mut Rng| ((0..4).map(|_| r.below(1000) as f64 / 1000.0).sum::<f64>() - 2.0) * 11.0;
        [g(&mut rng).clamp(-13.0, 13.0), g(&mut rng).clamp(-13.0, 13.0)]
    };
    let pairs: Vec<(P2, P2)> = (0..256).map(|_| (spot(), spot())).collect();
    let (cx, cy) = ((img.w as f64 - 1.0) / 2.0, (img.h as f64 - 1.0) / 2.0);
    let mut out = Vec::new();
    for level in 0..5 {
        let f = 1.32f64.powi(level);
        let g = img.shrink(f);
        if g.w < EDGE * 2 + 16 || g.h < EDGE * 2 + 16 {
            break;
        }
        let g = g.blur(1.0);
        let (w, h) = (g.w, g.h);
        let grad = |x: usize, y: usize| {
            let (x0, x1, y0, y1) = (x.max(1) - 1, (x + 1).min(w - 1), y.max(1) - 1, (y + 1).min(h - 1));
            (g.d[y * w + x1] - g.d[y * w + x0], g.d[y1 * w + x] - g.d[y0 * w + x])
        };
        let xx = Plane::from_fn(w, h, |x, y| grad(x, y).0.powi(2)).blur(1.5);
        let yy = Plane::from_fn(w, h, |x, y| grad(x, y).1.powi(2)).blur(1.5);
        let xy = Plane::from_fn(w, h, |x, y| { let (a, b) = grad(x, y); a * b }).blur(1.5);
        // Smallest eigenvalue: strong in two directions.
        let score = Plane::from_fn(w, h, |x, y| {
            let i = y * w + x;
            let (a, b, c) = (xx.d[i], yy.d[i], xy.d[i]);
            (a + b) / 2.0 - ((a - b) * (a - b) / 4.0 + c * c).sqrt()
        });
        let smooth = g.blur(2.0);
        let cell = (w.max(h) / 24).max(16);
        let per_cell = [7, 5, 4, 3, 2][level as usize];
        let (nx, ny) = ((w - 2 * EDGE).div_ceil(cell), (h - 2 * EDGE).div_ceil(cell));
        let found: Vec<Feature> = (0..nx * ny)
            .into_par_iter()
            .flat_map_iter(|c| {
                let (x0, y0) = (EDGE + c % nx * cell, EDGE + c / nx * cell);
                let mut top: Vec<(f32, usize, usize)> = Vec::new();
                for y in y0..(y0 + cell).min(h - EDGE) {
                    for x in x0..(x0 + cell).min(w - EDGE) {
                        let s = score.d[y * w + x];
                        if s > 0.4 && (y - 2..=y + 2).all(|v| (x - 2..=x + 2).all(|u| score.d[v * w + u] <= s)) {
                            top.push((s, x, y));
                        }
                    }
                }
                top.sort_by(|a, b| b.0.total_cmp(&a.0));
                top.truncate(per_cell);
                top.into_iter()
                    .map(|(_, x, y)| {
                        let (mut mx, mut my) = (0.0f64, 0.0f64);
                        for v in -14isize..=14 {
                            for u in -14isize..=14 {
                                if u * u + v * v <= 196 {
                                    let l = smooth.d[(y as isize + v) as usize * w + (x as isize + u) as usize] as f64;
                                    mx += l * u as f64;
                                    my += l * v as f64;
                                }
                            }
                        }
                        let n = mx.hypot(my).max(1e-9);
                        let (c, s) = (mx / n, my / n);
                        let read = |p: P2| smooth.at(x as f64 + c * p[0] - s * p[1], y as f64 + s * p[0] + c * p[1]);
                        let mut bits = [0u64; 4];
                        for (i, (a, b)) in pairs.iter().enumerate() {
                            if read(*a) < read(*b) {
                                bits[i / 64] |= 1 << (i % 64);
                            }
                        }
                        Feature { p: [(x as f64 + 0.5) * f - 0.5 - cx, (y as f64 + 0.5) * f - 0.5 - cy], bits }
                    })
                    .collect::<Vec<_>>()
            })
            .collect();
        out.extend(found);
    }
    out
}

pub type Pair = (P2, P2);

pub fn matches(a: &[Feature], b: &[Feature]) -> Vec<Pair> {
    let best = |from: &[Feature], to: &[Feature]| -> Vec<Option<usize>> {
        from.par_iter()
            .map(|f| {
                let (mut d1, mut d2, mut at) = (999u32, 999u32, 0);
                for (i, t) in to.iter().enumerate() {
                    let d: u32 = f.bits.iter().zip(&t.bits).map(|(x, y)| (x ^ y).count_ones()).sum();
                    // The same corner seen at a neighbouring scale is not a rival.
                    let twin = (to[at].p[0] - t.p[0]).abs() + (to[at].p[1] - t.p[1]).abs() < 6.0;
                    if d < d1 {
                        if !twin {
                            d2 = d1;
                        }
                        (d1, at) = (d, i);
                    } else if d < d2 && !twin {
                        d2 = d;
                    }
                }
                (d1 < 70 && (d1 as f64) < 0.82 * d2 as f64).then_some(at)
            })
            .collect()
    };
    let (ab, ba) = (best(a, b), best(b, a));
    let mut out: Vec<Pair> = Vec::new();
    for (i, j) in ab.iter().enumerate().filter_map(|(i, j)| j.map(|j| (i, j))) {
        let back = ba[j].map(|k| (a[k].p[0] - a[i].p[0]).abs() + (a[k].p[1] - a[i].p[1]).abs() < 6.0);
        if back == Some(true) {
            out.push((a[i].p, b[j].p));
        }
    }
    out
}

const NORM: f64 = 400.0;

/// Least squares homography from the first points to the second ones.
pub fn fit(pairs: &[Pair]) -> Option<M3> {
    if pairs.len() < 4 {
        return None;
    }
    let (mut a, mut b) = (vec![0.0; 64], vec![0.0; 8]);
    for (p, q) in pairs {
        let (x, y, u, v) = (p[0] / NORM, p[1] / NORM, q[0] / NORM, q[1] / NORM);
        for (row, t) in [([x, y, 1., 0., 0., 0., -u * x, -u * y], u), ([0., 0., 0., x, y, 1., -v * x, -v * y], v)] {
            for i in 0..8 {
                b[i] += row[i] * t;
                for j in 0..8 {
                    a[i * 8 + j] += row[i] * row[j];
                }
            }
        }
    }
    let h = solve(a, b)?;
    Some([h[0], h[1], h[2] * NORM, h[3], h[4], h[5] * NORM, h[6] / NORM, h[7] / NORM, 1.0])
}

fn error(h: &M3, (p, q): &Pair) -> f64 {
    let m = map(h, *p);
    (m[0] - q[0]).hypot(m[1] - q[1])
}

/// A photo can turn, slide and tilt, not fold or shrink ten times.
fn plausible(h: &M3) -> bool {
    [[0.0, 0.0], [-NORM, -NORM], [NORM, -NORM], [NORM, NORM], [-NORM, NORM]].iter().all(|p| {
        let w = h[6] * p[0] + h[7] * p[1] + h[8];
        let a = (h[0] * h[4] - h[1] * h[3]) / h[8].powi(2);
        w / h[8] > 0.15 && (0.1..10.0).contains(&a)
    })
}

/// Homography shared by most pairs, with the pairs that follow it.
pub fn ransac(pairs: &[Pair], tol: f64) -> Option<(M3, Vec<Pair>)> {
    if pairs.len() < 8 {
        return None;
    }
    let mut rng = Rng(0x1234_5678_9ABC_DEF1);
    let mut best: (usize, M3) = (0, ID);
    let (mut tries, mut limit) = (0usize, 4000usize);
    while tries < limit {
        tries += 1;
        let mut pick = [0usize; 4];
        for i in 0..4 {
            pick[i] = rng.below(pairs.len());
        }
        if (0..4).any(|i| (0..i).any(|j| pick[i] == pick[j])) {
            continue;
        }
        let Some(h) = fit(&pick.map(|i| pairs[i])).filter(plausible) else { continue };
        let n = pairs.iter().filter(|p| error(&h, p) < tol).count();
        if n > best.0 {
            best = (n, h);
            let good = (n as f64 / pairs.len() as f64).powi(4).clamp(1e-6, 0.999_999);
            limit = limit.min(((0.001f64.ln() / (1.0 - good).ln()) as usize).max(60));
        }
    }
    let mut h = best.1;
    let mut inliers = Vec::new();
    for _ in 0..4 {
        inliers = pairs.iter().filter(|p| error(&h, p) < tol).copied().collect::<Vec<_>>();
        h = fit(&inliers)?;
    }
    plausible(&h).then_some((h, inliers))
}

/// Makes a homography precise by comparing small patches. `spots`: places in `a` worth comparing.
pub fn refine(h: &M3, a: &Plane, b: &Plane, spots: &[P2]) -> M3 {
    const R: isize = 7;
    const S: isize = 3;
    let ca = [(a.w as f64 - 1.0) / 2.0, (a.h as f64 - 1.0) / 2.0];
    let cb = [(b.w as f64 - 1.0) / 2.0, (b.h as f64 - 1.0) / 2.0];
    let side = (2 * (R + S) + 1) as usize;
    let mut h = *h;
    for _ in 0..2 {
        let found: Vec<Pair> = spots
            .par_iter()
            .filter_map(|p| {
                let near = |v: f64, n: usize| v > 12.0 && v < n as f64 - 13.0;
                let q = map(&h, *p);
                if !near(p[0] + ca[0], a.w) || !near(p[1] + ca[1], a.h) || !near(q[0] + cb[0], b.w) || !near(q[1] + cb[1], b.h) {
                    return None;
                }
                let mut pa = Vec::with_capacity(225);
                for y in -R..=R {
                    for x in -R..=R {
                        pa.push(a.at(p[0] + ca[0] + x as f64, p[1] + ca[1] + y as f64) as f64);
                    }
                }
                let mut pb = Vec::with_capacity(side * side);
                for y in -R - S..=R + S {
                    for x in -R - S..=R + S {
                        let q = map(&h, [p[0] + x as f64, p[1] + y as f64]);
                        pb.push(b.at(q[0] + cb[0], q[1] + cb[1]) as f64);
                    }
                }
                let n = pa.len() as f64;
                let ma = pa.iter().sum::<f64>() / n;
                let va: f64 = pa.iter().map(|v| (v - ma).powi(2)).sum();
                if va < n * 6.0 {
                    return None;
                }
                let ncc = |dx: isize, dy: isize| {
                    let at = |x: isize, y: isize| pb[(y + R + S + dy) as usize * side + (x + R + S + dx) as usize];
                    let (mut m, mut s, mut c, mut k) = (0.0, 0.0, 0.0, 0);
                    for y in -R..=R {
                        for x in -R..=R {
                            let v = at(x, y);
                            m += v;
                            s += v * v;
                            c += v * (pa[k] - ma);
                            k += 1;
                        }
                    }
                    let vb = s - m * m / n;
                    if vb < n * 2.0 { -1.0 } else { c / (va * vb).sqrt() }
                };
                let (mut best, mut at) = (-1.0, (0, 0));
                for dy in -S..=S {
                    for dx in -S..=S {
                        let v = ncc(dx, dy);
                        if v > best {
                            (best, at) = (v, (dx, dy));
                        }
                    }
                }
                if best < 0.85 || at.0.abs() == S || at.1.abs() == S {
                    return None;
                }
                let peak = |l: f64, r: f64| { let d = l + r - 2.0 * best; if d < -1e-9 { ((l - r) / (2.0 * d)).clamp(-0.5, 0.5) } else { 0.0 } };
                let dx = at.0 as f64 + peak(ncc(at.0 - 1, at.1), ncc(at.0 + 1, at.1));
                let dy = at.1 as f64 + peak(ncc(at.0, at.1 - 1), ncc(at.0, at.1 + 1));
                Some((*p, map(&h, [p[0] + dx, p[1] + dy])))
            })
            .collect();
        if found.len() < 16 {
            return h;
        }
        let mut kept = found;
        for _ in 0..4 {
            let Some(new) = fit(&kept).filter(plausible) else { return h };
            let mut e: Vec<f64> = kept.iter().map(|p| error(&new, p)).collect();
            e.sort_by(f64::total_cmp);
            let lim = (e[e.len() / 2] * 3.0).max(0.2);
            let next: Vec<Pair> = kept.iter().filter(|p| error(&new, p) <= lim).copied().collect();
            if next.len() < 16 {
                return h;
            }
            h = new;
            kept = next;
        }
    }
    h
}

/// A camera: 3 x 3 matrix (rotation world -> camera, or picture -> plane) then the focal length.
pub type Cam = [f64; 10];

pub fn mat(c: &Cam) -> M3 {
    std::array::from_fn(|i| c[i])
}
pub fn cam(m: &M3, f: f64) -> Cam {
    std::array::from_fn(|i| if i < 9 { m[i] } else { f })
}

fn turn(v: [f64; 3]) -> M3 {
    let a = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    if a < 1e-14 {
        return ID;
    }
    let [x, y, z] = v.map(|c| c / a);
    let (s, c) = a.sin_cos();
    let t = 1.0 - c;
    [t * x * x + c, t * x * y - s * z, t * x * z + s * y, t * x * y + s * z, t * y * y + c, t * y * z - s * x, t * x * z - s * y, t * y * z + s * x, t * z * z + c]
}

/// Nearest rotation.
pub fn rotation(m: &M3) -> Option<M3> {
    let d = det(m);
    if d <= 0.0 {
        return None;
    }
    let mut r = m.map(|v| v / d.cbrt());
    for _ in 0..25 {
        let i = transpose(&invert(&r)?);
        r = std::array::from_fn(|k| (r[k] + i[k]) / 2.0);
    }
    Some(r)
}

pub struct Link {
    pub a: usize,
    pub b: usize,
    pub h: M3,
    pub pairs: Vec<Pair>,
}

/// Focal length that explains a homography between two views turned around the same point.
pub fn focal(h: &M3) -> Option<f64> {
    let pick = |v1: f64, v2: f64, d1: f64, d2: f64| {
        let (a, b) = if v1 < v2 { (v2, v1) } else { (v1, v2) };
        if a > 0.0 && b > 0.0 { Some(if d1.abs() > d2.abs() { v1 } else { v2 }.sqrt()) } else if a > 0.0 { Some(a.sqrt()) } else { None }
    };
    let (d1, d2) = (h[6] * h[7], (h[7] - h[6]) * (h[7] + h[6]));
    let f1 = pick(-(h[0] * h[1] + h[3] * h[4]) / d1, (h[0] * h[0] + h[3] * h[3] - h[1] * h[1] - h[4] * h[4]) / d2, d1, d2)?;
    let (d1, d2) = (h[0] * h[3] + h[1] * h[4], h[0] * h[0] + h[1] * h[1] - h[3] * h[3] - h[4] * h[4]);
    let f0 = pick(-h[2] * h[5] / d1, (h[5] * h[5] - h[2] * h[2]) / d2, d1, d2)?;
    Some((f0 * f1).sqrt()).filter(|f| f.is_finite())
}

#[derive(Clone, Copy, PartialEq)]
pub enum Model {
    Turning,
    Flat,
}

fn residual(model: Model, a: &Cam, b: &Cam, (p, q): &Pair) -> P2 {
    let m = match model {
        Model::Turning => {
            let ray = vec3(&transpose(&mat(a)), [p[0], p[1], a[9]]);
            let v = vec3(&mat(b), ray);
            if v[2] <= 1e-6 { return [1e4, 1e4] }
            [v[0] / v[2] * b[9], v[1] / v[2] * b[9]]
        }
        Model::Flat => {
            let Some(i) = invert(&mat(b)) else { return [1e4, 1e4] };
            map(&i, map(&mat(a), *p))
        }
    };
    [m[0] - q[0], m[1] - q[1]]
}

fn nudge(model: Model, c: &Cam, k: usize, d: f64) -> Cam {
    match model {
        Model::Turning if k < 3 => cam(&mul(&turn(std::array::from_fn(|i| if i == k { d } else { 0.0 })), &mat(c)), c[9]),
        Model::Turning => { let mut n = *c; n[9] *= d.exp(); n }
        // Every unknown is given the same order of magnitude.
        Model::Flat => { let mut n = *c; n[k] += d * [1.0, 1.0, NORM, 1.0, 1.0, NORM, 1.0 / NORM, 1.0 / NORM][k]; n }
    }
}

fn robust(e: f64) -> f64 {
    if e < 2.0 { 1.0 } else { 2.0 / e }
}

/// Adjusts all the cameras together. Returns the typical error in pixels.
pub fn adjust(model: Model, cams: &mut [Cam], links: &[Link], fixed: usize, same_focal: f64) -> f64 {
    let k = if model == Model::Turning { 4 } else { 8 };
    let n = cams.len() * k;
    let used: Vec<(usize, usize, Pair)> = links.iter().flat_map(|l| l.pairs.iter().step_by((l.pairs.len() / 90).max(1)).map(|p| (l.a, l.b, *p))).collect();
    let cost = |c: &[Cam]| -> f64 {
        let mean = c.iter().map(|c| c[9].max(1e-9).ln()).sum::<f64>() / c.len() as f64;
        let prior: f64 = if model == Model::Turning { c.iter().map(|c| (same_focal * (c[9].max(1e-9).ln() - mean)).powi(2)).sum() } else { 0.0 };
        prior + used.iter().map(|(a, b, p)| { let r = residual(model, &c[*a], &c[*b], p); let e = r[0].hypot(r[1]); if e < 2.0 { e * e } else { 4.0 * e - 4.0 } }).sum::<f64>()
    };
    let mut lambda = 1e-3;
    let mut now = cost(cams);
    for _ in 0..60 {
        let (mut a, mut b) = (vec![0.0; n * n], vec![0.0; n]);
        for (i, j, p) in &used {
            let r = residual(model, &cams[*i], &cams[*j], p);
            let w = robust(r[0].hypot(r[1]));
            let mut jac = Vec::with_capacity(2 * k);
            for (c, first) in [(*i, true), (*j, false)] {
                for q in 0..k {
                    let m = nudge(model, &cams[c], q, 1e-6);
                    let s = if first { residual(model, &m, &cams[*j], p) } else { residual(model, &cams[*i], &m, p) };
                    jac.push((c * k + q, [(s[0] - r[0]) / 1e-6, (s[1] - r[1]) / 1e-6]));
                }
            }
            for (u, ju) in &jac {
                b[*u] -= w * (ju[0] * r[0] + ju[1] * r[1]);
                for (v, jv) in &jac {
                    a[u * n + v] += w * (ju[0] * jv[0] + ju[1] * jv[1]);
                }
            }
        }
        if model == Model::Turning {
            let mean = cams.iter().map(|c| c[9].ln()).sum::<f64>() / cams.len() as f64;
            for (i, c) in cams.iter().enumerate() {
                let u = i * k + 3;
                a[u * n + u] += same_focal * same_focal;
                // The mean moves too: without this, a change shared by all the cameras would be held back.
                for j in 0..cams.len() {
                    a[u * n + j * k + 3] -= same_focal * same_focal / cams.len() as f64;
                }
                b[u] -= same_focal * same_focal * (c[9].ln() - mean);
            }
        }
        for q in 0..if model == Model::Turning { 3 } else { 8 } {
            let u = fixed * k + q;
            a[u * n + u] += 1e15;
        }
        let mut better = false;
        for _ in 0..8 {
            let mut m = a.clone();
            for u in 0..n {
                m[u * n + u] += lambda * a[u * n + u] + 1e-9;
            }
            if let Some(x) = solve(m, b.clone()) {
                let next: Vec<Cam> = cams.iter().enumerate().map(|(i, c)| (0..k).fold(*c, |c, q| nudge(model, &c, q, x[i * k + q]))).collect();
                let c = cost(&next);
                if c.is_finite() && c < now {
                    better = (now - c) > now * 1e-6;
                    cams.copy_from_slice(&next);
                    now = c;
                    lambda = (lambda / 5.0).max(1e-9);
                    break;
                }
            }
            lambda *= 6.0;
        }
        if !better {
            break;
        }
    }
    let mut e: Vec<f64> = used.iter().map(|(a, b, p)| { let r = residual(model, &cams[*a], &cams[*b], p); r[0].hypot(r[1]) }).collect();
    e.sort_by(f64::total_cmp);
    e.get(e.len() * 7 / 10).copied().unwrap_or(f64::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_known_homography_is_found_despite_wrong_matches() {
        let h: M3 = [0.96, -0.08, 130.0, 0.07, 1.02, -40.0, 1.2e-4, -6e-5, 1.0];
        let mut r = Rng(7);
        let mut spot = || [r.below(1000) as f64 - 500.0, r.below(700) as f64 - 350.0];
        let mut pairs: Vec<Pair> = (0..120).map(|_| { let p = spot(); (p, map(&h, p)) }).collect();
        pairs.extend((0..80).map(|_| (spot(), spot())));
        let (got, inliers) = ransac(&pairs, 2.0).unwrap();
        assert!(inliers.len() >= 120);
        for p in [[-500.0, -350.0], [500.0, 350.0], [0.0, 0.0]] {
            let (a, b) = (map(&got, p), map(&h, p));
            assert!((a[0] - b[0]).hypot(a[1] - b[1]) < 0.3, "{a:?} {b:?}");
        }
    }

    #[test]
    fn cameras_turning_on_the_spot_are_recovered() {
        let f = 900.0;
        let yaw = |a: f64| turn([0.02, a, 0.01]);
        let truth: Vec<Cam> = [-0.5, 0.0, 0.5].iter().map(|a| cam(&yaw(*a), f)).collect();
        let k = |f: f64| [f, 0., 0., 0., f, 0., 0., 0., 1.];
        let links: Vec<Link> = [(0, 1), (1, 2)].iter().map(|&(a, b)| {
            let h = mul(&mul(&k(f), &mul(&mat(&truth[b]), &transpose(&mat(&truth[a])))), &invert(&k(f)).unwrap());
            let pairs = (0..200).map(|i| [i as f64 * 5.0 - 500.0, (i * 37 % 600) as f64 - 300.0]).map(|p| (p, map(&h, p))).filter(|(_, q)| q[0].abs() < 600.0).collect();
            Link { a, b, h, pairs }
        }).collect();
        let g = focal(&links[0].h).unwrap();
        assert!((g / f - 1.0).abs() < 0.05, "{g}");
        let mut cams: Vec<Cam> = truth.iter().map(|c| nudge(Model::Turning, &nudge(Model::Turning, c, 1, 0.03), 3, 0.2)).collect();
        let e = adjust(Model::Turning, &mut cams, &links, 1, 1000.0);
        assert!(e < 0.05, "{e}");
        assert!((cams[0][9] / f - 1.0).abs() < 0.01);
    }
}
