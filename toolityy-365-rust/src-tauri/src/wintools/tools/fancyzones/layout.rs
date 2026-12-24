//! Zones: shapes, choices and saved data. No Windows call here. After PowerToys FancyZonesLib (MIT).

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// left, top, right, bottom
pub type R = (i32, i32, i32, i32);
/// The same in 1/10000 of the screen.
pub type U = [i32; 4];
pub const FULL: i32 = 10_000;
pub const TEMPLATES: [&str; 6] = ["none", "columns", "rows", "grid", "priority", "focus"];
const MAX_ZONES: usize = 40;

/// A layout drawn by the user.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Layout {
    pub id: String,
    pub name: String,
    /// Zones placed freely, that may overlap; otherwise they cover the screen like tiles.
    pub free: bool,
    pub zones: Vec<U>,
    pub spacing: i32,
    /// Distance at which two neighbour zones light together.
    pub radius: i32,
    /// 0 to 9: Win+Ctrl+Alt+digit.
    pub key: Option<u8>,
}

impl Default for Layout {
    fn default() -> Self {
        Layout { id: String::new(), name: String::new(), free: false, zones: vec![], spacing: 16, radius: 20, key: None }
    }
}

/// What a screen uses: a template, or a layout of the user by its id.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Applied { pub layout: String, pub count: i32, pub spacing: i32, pub radius: i32 }

impl Default for Applied {
    fn default() -> Self {
        Applied { layout: "priority".into(), count: 3, spacing: 16, radius: 20 }
    }
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Last { pub layout: String, pub zones: Vec<usize> }

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Data {
    pub layouts: Vec<Layout>,
    /// By screen.
    pub applied: BTreeMap<String, Applied>,
    /// By application, then by screen.
    pub history: BTreeMap<String, BTreeMap<String, Last>>,
}

/// Rows and columns in 1/10000, and the zone of each cell.
fn cells(rows: &[i32], cols: &[i32], map: &[&[usize]]) -> Vec<U> {
    let ends = |v: &[i32]| v.iter().scan(0, |t, n| { let a = *t; *t += n; Some((a, *t)) }).collect::<Vec<_>>();
    let (r, c) = (ends(rows), ends(cols));
    let mut out = vec![[FULL, FULL, 0, 0]; map.iter().flat_map(|l| l.iter()).max().map(|m| m + 1).unwrap_or(0)];
    for (i, line) in map.iter().enumerate() {
        for (j, z) in line.iter().enumerate() {
            let o = &mut out[*z];
            *o = [o[0].min(c[j].0), o[1].min(r[i].0), o[2].max(c[j].1), o[3].max(r[i].1)];
        }
    }
    out
}

fn equal(n: i32) -> Vec<i32> {
    (0..n).map(|i| FULL * (i + 1) / n - FULL * i / n).collect()
}

fn grid(n: i32) -> Vec<U> {
    let mut rows = 1;
    while n / rows >= rows { rows += 1; }
    rows -= 1;
    let cols = n / rows + (n % rows != 0) as i32;
    let map: Vec<Vec<usize>> = (0..rows).map(|r| (0..cols).map(|c| (r * cols + c).min(n - 1) as usize).collect()).collect();
    cells(&equal(rows), &equal(cols), &map.iter().map(|l| l.as_slice()).collect::<Vec<_>>())
}

fn priority(n: i32) -> Vec<U> {
    const R2: [i32; 2] = [5000, 5000];
    const R3: [i32; 3] = [3333, 3334, 3333];
    const C3: [i32; 3] = [2500, 5000, 2500];
    const C4: [i32; 4] = [2500; 4];
    match n {
        1 => cells(&[FULL], &[FULL], &[&[0]]),
        2 => cells(&[FULL], &[6667, 3333], &[&[0, 1]]),
        3 => cells(&[FULL], &C3, &[&[0, 1, 2]]),
        4 => cells(&R2, &C3, &[&[0, 1, 2], &[0, 1, 3]]),
        5 => cells(&R2, &C3, &[&[0, 1, 2], &[3, 1, 4]]),
        6 => cells(&R3, &C3, &[&[0, 1, 2], &[0, 1, 3], &[4, 1, 5]]),
        7 => cells(&R3, &C3, &[&[0, 1, 2], &[3, 1, 4], &[5, 1, 6]]),
        8 => cells(&R3, &C4, &[&[0, 1, 2, 3], &[4, 1, 2, 5], &[6, 1, 2, 7]]),
        9 => cells(&R3, &C4, &[&[0, 1, 2, 3], &[4, 1, 2, 5], &[6, 1, 7, 8]]),
        10 => cells(&R3, &C4, &[&[0, 1, 2, 3], &[4, 1, 5, 6], &[7, 1, 8, 9]]),
        11 => cells(&R3, &C4, &[&[0, 1, 2, 3], &[4, 1, 5, 6], &[7, 8, 9, 10]]),
        _ => grid(n),
    }
}

/// Zones of a template. `size` is only used by "focus", whose steps are in pixels.
pub fn template(kind: &str, n: i32, size: (i32, i32)) -> Vec<U> {
    let n = n.clamp(1, MAX_ZONES as i32);
    match kind {
        "columns" => equal(n).iter().scan(0, |t, w| { let a = *t; *t += w; Some([a, 0, *t, FULL]) }).collect(),
        "rows" => equal(n).iter().scan(0, |t, h| { let a = *t; *t += h; Some([0, a, FULL, *t]) }).collect(),
        "grid" => grid(n),
        "priority" => priority(n),
        "focus" => (0..n).map(|i| {
            let (x, y) = ((100 + 50 * i) * FULL / size.0.max(1), (100 + 50 * i) * FULL / size.1.max(1));
            // The last steps stay inside the screen.
            let (x, y) = (x.min(FULL * 6 / 10), y.min(FULL * 6 / 10));
            [x, y, x + FULL * 4 / 10, y + FULL * 4 / 10]
        }).collect(),
        _ => vec![],
    }
}

/// Real rectangles inside a work area.
pub fn place(units: &[U], free: bool, spacing: i32, area: R) -> Vec<R> {
    let (w, h) = ((area.2 - area.0) as i64, (area.3 - area.1) as i64);
    let at = |u: i32, size: i64| ((u as i64 * size + FULL as i64 / 2) / FULL as i64) as i32;
    units.iter().map(|z| {
        let mut r = (area.0 + at(z[0], w), area.1 + at(z[1], h), area.0 + at(z[2], w), area.1 + at(z[3], h));
        if !free {
            let gap = |outer: bool| if outer { spacing } else { spacing / 2 };
            let (l, t, rr, b) = (r.0 + gap(z[0] == 0), r.1 + gap(z[1] == 0), r.2 - gap(z[2] == FULL), r.3 - gap(z[3] == FULL));
            // Too much space for this zone: keep it whole rather than lose it.
            if rr - l >= 20 { (r.0, r.2) = (l, rr); }
            if b - t >= 20 { (r.1, r.3) = (t, b); }
        }
        r
    }).collect()
}

/// Columns or rows of exactly the same size, the space included.
pub fn bars(n: i32, spacing: i32, area: R, columns: bool) -> Vec<R> {
    let n = n.clamp(1, MAX_ZONES as i32);
    let size = if columns { area.2 - area.0 } else { area.3 - area.1 };
    let s = spacing.min((size - 20 * n) / (n + 1)).max(0);
    let room = size - s * (n + 1);
    let mut at = s;
    (0..n).map(|i| {
        let end = at + (i + 1) * room / n - i * room / n;
        let r = if columns { (area.0 + at, area.1 + spacing, area.0 + end, area.3 - spacing) } else { (area.0 + spacing, area.1 + at, area.2 - spacing, area.1 + end) };
        at = end + s;
        r
    }).collect()
}

/// Checks what the editor sends.
pub fn check(l: &mut Layout) -> Result<(), String> {
    l.name = l.name.trim().chars().take(60).collect();
    if l.name.is_empty() { return Err("Donnez un nom à cette disposition.".into()); }
    if l.zones.is_empty() { return Err("Il faut au moins une zone.".into()); }
    if l.zones.len() > MAX_ZONES { return Err(format!("{MAX_ZONES} zones au maximum.")); }
    if l.key.map(|k| k > 9).unwrap_or(false) { return Err("Chiffre inconnu.".into()); }
    l.spacing = l.spacing.clamp(0, 200);
    l.radius = l.radius.clamp(0, 200);
    if l.zones.iter().any(|z| z.iter().any(|v| !(0..=FULL).contains(v)) || z[2] - z[0] < 100 || z[3] - z[1] < 100) {
        return Err("Une zone est trop petite ou sort de l’écran.".into());
    }
    if !l.free {
        let area: i64 = l.zones.iter().map(|z| (z[2] - z[0]) as i64 * (z[3] - z[1]) as i64).sum();
        let cross = |a: &U, b: &U| a[0].max(b[0]) < a[2].min(b[2]) && a[1].max(b[1]) < a[3].min(b[3]);
        let overlap = l.zones.iter().enumerate().any(|(i, a)| l.zones[i + 1..].iter().any(|b| cross(a, b)));
        if overlap || area != FULL as i64 * FULL as i64 { return Err("Les zones doivent couvrir tout l’écran sans se chevaucher.".into()); }
    }
    Ok(())
}

impl Data {
    pub fn applied_to(&self, monitor: &str) -> Applied {
        self.applied.get(monitor).filter(|a| TEMPLATES.contains(&a.layout.as_str()) || self.layouts.iter().any(|l| l.id == a.layout)).cloned().unwrap_or_default()
    }

    /// Zones, distance of sensitivity, name.
    pub fn zones_for(&self, a: &Applied, area: R) -> (Vec<R>, i32, String) {
        match self.layouts.iter().find(|l| l.id == a.layout) {
            Some(l) => (place(&l.zones, l.free, l.spacing, area), l.radius, l.name.clone()),
            None => {
                let u = template(&a.layout, a.count, (area.2 - area.0, area.3 - area.1));
                let name = match a.layout.as_str() { "columns" => "Colonnes", "rows" => "Lignes", "grid" => "Grille", "priority" => "Zone principale", "focus" => "Cascade", _ => "Aucune zone" };
                let zones = match a.layout.as_str() {
                    k @ ("columns" | "rows") => bars(a.count, a.spacing, area, k == "columns"),
                    k => place(&u, k == "focus", a.spacing, area),
                };
                (zones, a.radius, name.into())
            }
        }
    }

    /// The user's layout that comes next, those with a digit first. None below two.
    pub fn next_layout(&self, now: &str, back: bool) -> Option<String> {
        let mut keyed: Vec<&Layout> = self.layouts.iter().filter(|l| l.key.is_some()).collect();
        keyed.sort_by_key(|l| l.key);
        let ids: Vec<&Layout> = if keyed.len() >= 2 { keyed } else { self.layouts.iter().collect() };
        let n = ids.len();
        if n < 2 { return None; }
        let i = match ids.iter().position(|l| l.id == now) {
            Some(i) => (i + if back { n - 1 } else { 1 }) % n,
            None => if back { n - 1 } else { 0 },
        };
        Some(ids[i].id.clone())
    }

    /// Remembers the zones of an application; empty zones forget them.
    pub fn remember(&mut self, app: &str, monitor: &str, layout: &str, zones: &[usize]) {
        if app.is_empty() { return; }
        let m = self.history.entry(app.to_uppercase()).or_default();
        if zones.is_empty() { m.remove(monitor); } else { m.insert(monitor.into(), Last { layout: layout.into(), zones: zones.to_vec() }); }
        self.history.retain(|_, m| !m.is_empty());
        while self.history.len() > 500 { self.history.pop_first(); }
    }

    pub fn last(&self, app: &str, monitor: &str, layout: &str) -> Option<Vec<usize>> {
        self.history.get(&app.to_uppercase())?.get(monitor).filter(|l| l.layout == layout).map(|l| l.zones.clone())
    }
}

// ---- which zones ----

fn area(r: &R) -> i64 { (r.2 - r.0) as i64 * (r.3 - r.1) as i64 }
fn center(r: &R) -> (i64, i64) { ((r.0 + r.2) as i64 / 2, (r.1 + r.3) as i64 / 2) }

/// Zones lit by the pointer. `rule` for zones that overlap: 0 smallest, 1 biggest, 2 by position, 3 closest centre.
pub fn at_point(z: &[R], p: (i32, i32), radius: i32, rule: u8) -> Vec<usize> {
    let near: Vec<usize> = (0..z.len()).filter(|i| { let r = z[*i]; r.0 - radius <= p.0 && p.0 <= r.2 + radius && r.1 - radius <= p.1 && p.1 <= r.3 + radius }).collect();
    let inside = z.iter().any(|r| r.0 <= p.0 && p.0 < r.2 && r.1 <= p.1 && p.1 < r.3);
    if near.is_empty() || (near.len() == 1 && !inside) { return vec![]; }
    let cross = |a: &R, b: &R| a.1.max(b.1) + radius < a.3.min(b.3) && a.0.max(b.0) + radius < a.2.min(b.2);
    if !near.iter().enumerate().any(|(k, i)| near[k + 1..].iter().any(|j| cross(&z[*i], &z[*j]))) { return near; }
    let dist = |a: (i64, i64), b: (i64, i64)| (a.0 - b.0).pow(2) + (a.1 - b.1).pow(2);
    let here = (p.0 as i64, p.1 as i64);
    let best = |better: &dyn Fn(&R, &R) -> bool| near.iter().copied().reduce(|a, b| if better(&z[b], &z[a]) { b } else { a }).into_iter().collect::<Vec<_>>();
    match rule {
        1 => best(&|a, b| area(a) > area(b)),
        2 => {
            // The common part is cut in as many slices as there are zones.
            let e = radius / 2;
            let o = near.iter().map(|i| z[*i]).reduce(|a, b| (a.0.max(b.0), a.1.max(b.1), a.2.min(b.2), a.3.min(b.3))).unwrap_or_default();
            let (w, h) = ((o.2 - o.0 + e * 2).max(1), (o.3 - o.1 + e * 2).max(1));
            let k = if h > w { (p.1 - o.1 + e) as i64 * near.len() as i64 / h as i64 } else { (p.0 - o.0 + e) as i64 * near.len() as i64 / w as i64 };
            vec![near[k.clamp(0, near.len() as i64 - 1) as usize]]
        }
        3 => best(&|a, b| if dist(center(a), center(b)) > 75 { dist(center(a), here) < dist(center(b), here) } else { area(a) < area(b) }),
        _ => best(&|a, b| area(a) < area(b)),
    }
}

/// The rectangle around several zones.
pub fn bounds(z: &[R], set: &[usize]) -> Option<R> {
    set.iter().filter_map(|i| z.get(*i)).copied().reduce(|a, b| (a.0.min(b.0), a.1.min(b.1), a.2.max(b.2), a.3.max(b.3)))
}

/// Every zone between two choices.
pub fn range(z: &[R], from: &[usize], to: &[usize]) -> Vec<usize> {
    let all: Vec<usize> = from.iter().chain(to).copied().collect();
    let Some(b) = bounds(z, &all) else { return vec![] };
    (0..z.len()).filter(|i| { let r = z[*i]; b.0 <= r.0 && b.1 <= r.1 && r.2 <= b.2 && r.3 <= b.3 }).collect()
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Dir { Left, Right, Up, Down }

/// The best zone in this direction, an ellipse in front of the window deciding between them.
pub fn next_by_position(d: Dir, win: R, z: &[R]) -> Option<usize> {
    let mid = |r: &R| (0.5 * r.0 as f64 + 0.5 * r.2 as f64, 0.5 * r.1 as f64 + 0.5 * r.3 as f64);
    let v = match d { Dir::Left => (-1.0, 0.0), Dir::Right => (1.0, 0.0), Dir::Up => (0.0, -1.0), Dir::Down => (0.0, 1.0) };
    let w = mid(&win);
    let mut best = (f64::MAX, None);
    for (i, r) in z.iter().enumerate() {
        let c = mid(r);
        // A tiny shift separates zones with the same centre.
        let to = (c.0 + 0.001 * (i + 1) as f64 - w.0, c.1 - w.1);
        let along = v.0 * to.0 + v.1 * to.1;
        if along <= 0.0 { continue; }
        let tan = (to.0.hypot(to.1).powi(2) - along * along).max(0.0).sqrt() / along;
        if tan > 10.0 { continue; }
        let dist = along * (1.0 + 4.0 * tan * tan) / 4.0;
        if dist < best.0 { best = (dist, Some(i)); }
    }
    best.1
}

/// The window seen from the other side of the area, to go around.
pub fn from_other_side(d: Dir, w: R, area: R) -> R {
    let (dx, dy) = match d {
        Dir::Left => (area.2 - w.0, 0), // just outside, on the right
        Dir::Right => (area.0 - w.2, 0),
        Dir::Up => (0, area.3 - w.1),
        Dir::Down => (0, area.1 - w.3),
    };
    (w.0 + dx, w.1 + dy, w.2 + dx, w.3 + dy)
}

/// Reading order of the screens: a screen above or on the left goes first.
pub fn order(m: &[R]) -> Vec<usize> {
    let before = |i: usize, j: usize| i != j && m[i].1 < m[j].3 && m[i].0 < m[j].2;
    let mut left: Vec<usize> = (0..m.len()).collect();
    let mut out = vec![];
    while !left.is_empty() {
        let open: Vec<usize> = left.iter().copied().filter(|j| !left.iter().any(|i| before(*i, *j))).collect();
        let from = if open.is_empty() { &left } else { &open };
        let n = *from.iter().min_by_key(|i| (m[**i].1, m[**i].0)).unwrap_or(&left[0]);
        left.retain(|i| *i != n);
        out.push(n);
    }
    out
}

/// The same place on another screen.
pub fn map_rect(r: R, from: R, to: R) -> R {
    let x = |v: i32| to.0 + ((v - from.0) as i64 * (to.2 - to.0) as i64 / (from.2 - from.0).max(1) as i64) as i32;
    let y = |v: i32| to.1 + ((v - from.1) as i64 * (to.3 - to.1) as i64 / (from.3 - from.1).max(1) as i64) as i32;
    (x(r.0), y(r.1), x(r.2), y(r.3))
}

#[cfg(test)]
mod tests {
    use super::*;

    const HD: R = (0, 0, 1920, 1040);

    #[test]
    fn templates_cover_the_screen() {
        for kind in ["columns", "rows", "grid", "priority"] {
            for n in 1..=40 {
                let mut l = Layout { name: "x".into(), zones: template(kind, n, (1920, 1040)), ..Default::default() };
                assert_eq!(l.zones.len(), n as usize, "{kind} {n}");
                assert_eq!(check(&mut l), Ok(()), "{kind} {n}");
            }
        }
        assert_eq!(template("priority", 5, (0, 0))[1], [2500, 0, 7500, FULL]);
        assert_eq!(template("priority", 6, (0, 0))[0], [0, 0, 2500, 6667]);
        assert_eq!(template("none", 3, (1920, 1040)), Vec::<U>::new());
        let f = template("focus", 12, (1920, 1040));
        assert!(f.len() == 12 && f.iter().all(|z| z[2] <= FULL && z[3] <= FULL));
    }

    #[test]
    fn spacing_is_whole_outside_and_shared_inside() {
        let z = place(&template("columns", 2, (0, 0)), false, 16, (-1920, 40, 0, 1080));
        assert_eq!(z, [(-1904, 56, -968, 1064), (-952, 56, -16, 1064)]);
        assert!(place(&template("rows", 40, (0, 0)), false, 200, HD).iter().all(|r| r.3 > r.1 && r.2 > r.0));
        assert_eq!(place(&[[1000, 1000, 5000, 5000]], true, 16, HD), [(192, 104, 960, 520)]);
    }

    #[test]
    fn columns_have_the_same_width() {
        assert_eq!(bars(3, 16, (0, 0, 1000, 500), true), [(16, 16, 328, 484), (344, 16, 656, 484), (672, 16, 984, 484)]);
        let r = bars(40, 200, (-100, 0, 1820, 1040), false);
        assert!(r.len() == 40 && r.iter().all(|z| z.3 > z.1) && r[39].3 <= 1040);
    }

    #[test]
    fn damaged_layouts_are_refused() {
        let l = |zones: Vec<U>, free| Layout { name: "x".into(), zones, free, ..Default::default() };
        let half = [0, 0, 5000, FULL];
        assert!(check(&mut l(vec![half], false)).is_err());
        assert!(check(&mut l(vec![half, half], false)).is_err());
        assert!(check(&mut l(vec![half, half], true)).is_ok());
        assert!(check(&mut l(vec![half, [5000, 0, FULL, FULL]], false)).is_ok());
        assert!(check(&mut l(vec![[0, 0, 20_000, FULL]], true)).is_err());
        assert!(check(&mut l(vec![[500, 0, 500, FULL]], true)).is_err());
        assert!(check(&mut Layout { name: "  ".into(), zones: vec![half], free: true, ..Default::default() }).is_err());
    }

    #[test]
    fn the_pointer_lights_one_or_two_zones() {
        let z = place(&template("columns", 3, (0, 0)), false, 0, (0, 0, 900, 600));
        assert_eq!(at_point(&z, (100, 100), 20, 0), [0]);
        assert_eq!(at_point(&z, (310, 100), 20, 0), [0, 1]);
        assert_eq!(at_point(&z, (-10, 100), 20, 0), Vec::<usize>::new());
        assert_eq!(range(&z, &[0], &[2]), [0, 1, 2]);
        assert_eq!(bounds(&z, &[0, 1]), Some((0, 0, 600, 600)));
        assert_eq!(bounds(&z, &[9]), None);
    }

    #[test]
    fn rules_for_zones_that_overlap() {
        let z = [(0, 0, 1000, 1000), (100, 100, 400, 400)];
        assert_eq!(at_point(&z, (200, 200), 20, 0), [1]);
        assert_eq!(at_point(&z, (200, 200), 20, 1), [0]);
        assert_eq!(at_point(&z, (240, 240), 20, 3), [1]);
        assert_eq!(at_point(&z, (390, 390), 20, 3), [0]);
        assert_eq!(at_point(&z, (120, 200), 20, 2), [0]);
        assert_eq!(at_point(&z, (380, 200), 20, 2), [1]);
    }

    #[test]
    fn arrows_find_the_neighbour() {
        let z = place(&template("priority", 5, (0, 0)), false, 0, HD);
        assert_eq!(next_by_position(Dir::Right, z[0], &z[1..]), Some(0)); // the zone in use is never offered
        assert_eq!(next_by_position(Dir::Down, z[0], &z), Some(3));
        assert_eq!(next_by_position(Dir::Left, z[0], &z), None);
        assert_eq!(next_by_position(Dir::Left, from_other_side(Dir::Left, z[0], HD), &z), Some(2));
        assert_eq!(next_by_position(Dir::Up, z[3], &z), Some(0));
    }

    #[test]
    fn screens_in_reading_order() {
        // Main, one on its left and lower, one above.
        assert_eq!(order(&[(0, 0, 1920, 1080), (-1280, 300, 0, 1324), (0, -1080, 1920, 0)]), [2, 1, 0]);
        assert_eq!(order(&[(1920, 0, 3840, 1080), (0, 0, 1920, 1080)]), [1, 0]);
        assert_eq!(map_rect((0, 0, 960, 520), HD, (1920, 0, 2920, 500)), (1920, 0, 2420, 250));
    }

    #[test]
    fn layouts_follow_each_other() {
        let l = |id: &str, key| Layout { id: id.into(), key, ..Default::default() };
        let mut d = Data { layouts: vec![l("a", None), l("b", Some(5)), l("c", Some(1))], ..Default::default() };
        assert_eq!(d.next_layout("c", false).as_deref(), Some("b"));
        assert_eq!(d.next_layout("c", true).as_deref(), Some("b"));
        assert_eq!(d.next_layout("priority", false).as_deref(), Some("c"));
        d.layouts[1].key = None;
        assert_eq!(d.next_layout("c", false).as_deref(), Some("a"));
        d.layouts.truncate(1);
        assert_eq!(d.next_layout("a", false), None);
    }

    #[test]
    fn applications_and_screens_are_remembered() {
        let mut d = Data::default();
        d.remember("C:\\a.exe", "S1", "grid", &[1, 2]);
        assert_eq!(d.last("c:\\A.EXE", "S1", "grid"), Some(vec![1, 2]));
        assert_eq!(d.last("c:\\A.EXE", "S1", "rows"), None);
        d.remember("C:\\a.exe", "S1", "grid", &[]);
        assert!(d.history.is_empty());
        d.applied.insert("S1".into(), Applied { layout: "deleted".into(), ..Default::default() });
        assert_eq!(d.applied_to("S1").layout, "priority");
        let back: Data = serde_json::from_value(serde_json::to_value(&d).unwrap()).unwrap();
        assert_eq!(back, d);
    }
}
