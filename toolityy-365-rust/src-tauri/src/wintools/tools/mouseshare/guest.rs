//! Screen edges, and the PC that is being controlled. No Windows call here: tests use a false screen.

use super::msg::Msg;
use std::collections::BTreeMap;
use std::time::{Duration, Instant};

/// x, y, width, height.
pub type Screen = (i32, i32, i32, i32);
pub const LEFT: u8 = 1;
pub const RIGHT: u8 = 2;
pub const TOP: u8 = 3;
pub const BOTTOM: u8 = 4;

pub fn opposite(side: u8) -> u8 {
    match side { LEFT => RIGHT, RIGHT => LEFT, TOP => BOTTOM, BOTTOM => TOP, _ => 0 }
}

fn inside(s: &Screen, x: i32, y: i32) -> bool {
    x >= s.0 && y >= s.1 && x < s.0 + s.2 && y < s.1 + s.3
}

/// The place along a side, and the two ends of a screen that way.
fn along(side: u8, x: i32, y: i32) -> i32 { if side <= RIGHT { y } else { x } }
fn span(side: u8, s: &Screen) -> (i32, i32) { if side <= RIGHT { (s.1, s.1 + s.3 - 1) } else { (s.0, s.0 + s.2 - 1) } }
/// How far out the edge of a screen is.
fn reach(side: u8, s: &Screen) -> i32 { match side { LEFT => -s.0, RIGHT => s.0 + s.2 - 1, TOP => -s.1, _ => s.1 + s.3 - 1 } }

fn ends(l: &[Screen], side: u8) -> (i32, i32) {
    (l.iter().map(|s| span(side, s).0).min().unwrap_or(0), l.iter().map(|s| span(side, s).1).max().unwrap_or(1))
}

/// Side by which the pointer leaves the screens, when no screen is further that way.
pub fn crossed(l: &[Screen], from: (i32, i32), (x, y): (i32, i32)) -> Option<u8> {
    if l.iter().any(|s| inside(s, x, y)) { return None; }
    let s = l.iter().find(|s| inside(s, from.0, from.1))?;
    [LEFT, RIGHT, TOP, BOTTOM].into_iter().find(|side| {
        let out = match *side { LEFT => -x, RIGHT => x, TOP => -y, _ => y };
        // Measured where the pointer was: a fast diagonal move must not jump over a screen.
        let (a, b) = span(*side, s);
        let at = along(*side, x, y).clamp(a, b);
        out > reach(*side, s) && l.iter().filter(|o| { let (a, b) = span(*side, o); (a..=b).contains(&at) }).all(|o| out > reach(*side, o))
    })
}

/// 0 to 65535 along the side.
pub fn part(l: &[Screen], side: u8, x: i32, y: i32) -> u16 {
    let (a, b) = ends(l, side);
    ((along(side, x, y).clamp(a, b) - a) as i64 * 65_535 / (b - a).max(1) as i64) as u16
}

/// Where the pointer appears when it comes in by a side.
pub fn entry(l: &[Screen], side: u8, pos: u16) -> (i32, i32) {
    let (a, b) = ends(l, side);
    let at = a + ((b - a) as i64 * pos as i64 / 65_535) as i32;
    let far = |s: &&Screen| { let (c, d) = span(side, s); if at < c { c - at } else if at > d { at - d } else { 0 } };
    let Some(s) = l.iter().min_by_key(|s| (far(s), -reach(side, s))) else { return (0, 0) };
    let (c, d) = span(side, s);
    let at = at.clamp(c, d);
    match side { LEFT => (s.0 + 2, at), RIGHT => (s.0 + s.2 - 3, at), TOP => (at, s.1 + 2), _ => (at, s.1 + s.3 - 3) }
}

/// Close to a corner of a screen.
pub fn in_corner(l: &[Screen], x: i32, y: i32, near: i32) -> bool {
    l.iter().any(|s| {
        let (dx, dy) = ((x - s.0).abs().min((x - s.0 - s.2 + 1).abs()), (y - s.1).abs().min((y - s.1 - s.3 + 1).abs()));
        dx <= near && dy <= near
    })
}

/// Stays on the screen it was on.
fn hold(l: &[Screen], from: (i32, i32), to: (i32, i32)) -> (i32, i32) {
    if l.iter().any(|s| inside(s, to.0, to.1)) { return to; }
    let s = l.iter().find(|s| inside(s, from.0, from.1)).or(l.first());
    s.map(|s| (to.0.clamp(s.0, s.0 + s.2 - 1), to.1.clamp(s.1, s.1 + s.3 - 1))).unwrap_or(to)
}

/// What Windows does for us.
pub trait Hands: Send {
    fn screens(&self) -> Vec<Screen>;
    fn cursor(&self) -> (i32, i32);
    fn point(&mut self, x: i32, y: i32);
    fn button(&mut self, b: u8, down: bool);
    fn wheel(&mut self, across: bool, delta: i16);
    fn key(&mut self, vk: u8, scan: u16, ext: bool, down: bool);
}

/// This PC while another one drives it.
pub struct Guest<H: Hands> {
    pub hands: H,
    /// Link that drives, and the side it came from.
    by: Option<(u64, u8)>,
    screens: Vec<Screen>,
    at: (i32, i32),
    moved: Instant,
    keys: BTreeMap<u8, (u16, bool)>,
    buttons: [bool; 5],
}

impl<H: Hands> Guest<H> {
    pub fn new(hands: H) -> Self {
        Guest { hands, by: None, screens: vec![], at: (0, 0), moved: Instant::now(), keys: BTreeMap::new(), buttons: [false; 5] }
    }

    pub fn driver(&self) -> Option<u64> { self.by.map(|b| b.0) }

    /// Some is the answer to send.
    pub fn handle(&mut self, link: u64, allowed: bool, m: &Msg) -> Option<Msg> {
        if let Msg::Enter { side, pos } = m {
            // One at a time: the first keeps its place.
            if !allowed || self.by.map(|b| b.0 != link).unwrap_or(false) { return Some(Msg::No); }
            self.release();
            self.screens = self.hands.screens();
            self.by = Some((link, *side));
            self.at = entry(&self.screens, *side, *pos);
            self.moved = Instant::now();
            self.hands.point(self.at.0, self.at.1);
            return None;
        }
        let (by, side) = self.by?;
        if by != link { return None; }
        match m {
            Msg::Move { dx, dy } => {
                // Someone may also use the mouse of this PC, or its screens may change.
                if self.moved.elapsed() > Duration::from_millis(300) { self.at = self.hands.cursor(); self.screens = self.hands.screens(); }
                self.moved = Instant::now();
                let to = (self.at.0 + *dx as i32, self.at.1 + *dy as i32);
                if crossed(&self.screens, self.at, to) == Some(side) && !self.buttons.contains(&true) {
                    let pos = part(&self.screens, side, to.0, to.1);
                    self.leave();
                    return Some(Msg::Leave { pos });
                }
                self.at = hold(&self.screens, self.at, to);
                self.hands.point(self.at.0, self.at.1);
            }
            Msg::Button { b, down } => {
                let b = *b as usize;
                if b < 5 && self.buttons[b] != *down { self.buttons[b] = *down; self.hands.button(b as u8, *down); }
            }
            Msg::Wheel { across, delta } => self.hands.wheel(*across, *delta),
            Msg::Key { vk, scan, ext, down } => {
                if *down { self.keys.insert(*vk, (*scan, *ext)); } else if self.keys.remove(vk).is_none() { return None; }
                self.hands.key(*vk, *scan, *ext, *down);
            }
            Msg::Release => self.leave(),
            _ => {}
        }
        None
    }

    /// The link closed, or the tool stops.
    pub fn gone(&mut self, link: Option<u64>) -> bool {
        let mine = self.by.map(|b| link.map(|l| l == b.0).unwrap_or(true)).unwrap_or(false);
        if mine { self.leave(); }
        mine
    }

    fn leave(&mut self) {
        self.release();
        self.by = None;
    }

    fn release(&mut self) {
        let keys = std::mem::take(&mut self.keys);
        if keys.keys().any(|k| matches!(k, 0x5B | 0x5C | 0xA4 | 0xA5)) {
            // Otherwise letting go of Win or Alt would open a menu.
            self.hands.key(0xFF, 0, false, true);
            self.hands.key(0xFF, 0, false, false);
        }
        for (vk, (scan, ext)) in keys { self.hands.key(vk, scan, ext, false); }
        for b in 0..5 { if std::mem::take(&mut self.buttons[b]) { self.hands.button(b as u8, false); } }
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    pub struct Paper(pub Arc<Mutex<Vec<String>>>, pub Vec<Screen>);
    impl Hands for Paper {
        fn screens(&self) -> Vec<Screen> { self.1.clone() }
        fn cursor(&self) -> (i32, i32) { (500, 500) }
        fn point(&mut self, x: i32, y: i32) { self.0.lock().unwrap().push(format!("{x},{y}")); }
        fn button(&mut self, b: u8, d: bool) { self.0.lock().unwrap().push(format!("b{b}{}", if d { "+" } else { "-" })); }
        fn wheel(&mut self, _: bool, d: i16) { self.0.lock().unwrap().push(format!("w{d}")); }
        fn key(&mut self, vk: u8, _: u16, _: bool, d: bool) { self.0.lock().unwrap().push(format!("k{vk}{}", if d { "+" } else { "-" })); }
    }

    /// A big screen, and a smaller one on its right, higher up with negative places.
    const TWO: [Screen; 2] = [(0, 0, 1920, 1080), (1920, -200, 1000, 800)];

    #[test]
    fn edges() {
        let c = |fx, fy, x, y| crossed(&TWO, (fx, fy), (x, y));
        assert_eq!(c(1919, 100, 1920, 100), None); // the other screen
        assert_eq!(c(2919, 100, 2920, 100), Some(RIGHT));
        assert_eq!(c(1919, 900, 1920, 900), Some(RIGHT)); // under the small screen, nothing further
        assert_eq!(c(0, 500, -1, 500), Some(LEFT));
        assert_eq!((c(100, 0, 100, -1), c(2500, -200, 2500, -201), c(100, 1079, 100, 1080), c(2500, 599, 2500, 600)), (Some(TOP), Some(TOP), Some(BOTTOM), Some(BOTTOM)));
        assert_eq!(c(1919, 0, 1925, -201), Some(TOP)); // the other screen is on the right
        assert_eq!(crossed(&[], (0, 0), (5, 5)), None);
        // Between two screens with a hole, the pointer is not out.
        assert_eq!(crossed(&[(0, 0, 100, 100), (300, 0, 100, 100)], (99, 50), (150, 50)), None);
    }

    #[test]
    fn comes_in_at_the_same_height() {
        assert_eq!((entry(&TWO, LEFT, 0), entry(&TWO, LEFT, 65535)), ((1922, -200), (2, 1079))); // above the big screen, the small one is the edge
        assert_eq!(entry(&TWO, RIGHT, 0), (2917, -200));
        assert_eq!(entry(&TWO, RIGHT, 65535), (1917, 1079));
        for side in [LEFT, RIGHT, TOP, BOTTOM] {
            for p in [0u16, 1, 9000, 32768, 65535] {
                let (x, y) = entry(&TWO, side, p);
                assert!(TWO.iter().any(|s| inside(s, x, y)), "{side} {p}");
            }
            assert_eq!(opposite(opposite(side)), side);
        }
        let p = part(&[(0, 0, 100, 1000)], LEFT, -1, 500);
        assert!((entry(&[(0, 0, 50, 2000)], RIGHT, p).1 - 1001).abs() < 3);
        assert!(in_corner(&TWO, 0, 10, 20) && !in_corner(&TWO, 0, 500, 20));
    }

    #[test]
    fn driven_from_enter_to_leave() {
        let log = Arc::new(Mutex::new(vec![]));
        let mut g = Guest::new(Paper(log.clone(), vec![(0, 0, 1000, 1000)]));
        let take = || log.lock().unwrap().drain(..).collect::<Vec<_>>().join(" ");
        let key = |vk, down| Msg::Key { vk, scan: 1, ext: false, down };
        assert_eq!(g.handle(1, true, &key(65, true)), None);
        assert_eq!(g.handle(1, true, &Msg::Move { dx: 5, dy: 5 }), None);
        assert_eq!(take(), "", "nothing before the mouse comes in");
        assert_eq!(g.handle(1, false, &Msg::Enter { side: LEFT, pos: 0 }), Some(Msg::No));
        assert_eq!(g.handle(1, true, &Msg::Enter { side: LEFT, pos: 32768 }), None);
        assert_eq!(g.handle(2, true, &Msg::Enter { side: LEFT, pos: 0 }), Some(Msg::No), "one driver at a time");
        g.handle(2, true, &key(66, true));
        g.handle(1, true, &Msg::Move { dx: 10, dy: -5 });
        g.handle(1, true, &Msg::Move { dx: 5000, dy: 0 });
        g.handle(1, true, &key(65, true)); g.handle(1, true, &key(65, false)); g.handle(1, true, &key(65, false));
        g.handle(1, true, &Msg::Button { b: 0, down: true });
        assert_eq!(take(), "2,499 12,494 999,494 k65+ k65- b0+");
        assert_eq!(g.handle(1, true, &Msg::Move { dx: -5000, dy: 0 }), None, "not while a button is held");
        g.handle(1, true, &Msg::Button { b: 0, down: false });
        g.handle(1, true, &key(0x5B, true));
        assert!(matches!(g.handle(1, true, &Msg::Move { dx: -20, dy: 0 }), Some(Msg::Leave { pos }) if (32_000..33_000).contains(&pos)));
        assert_eq!(take(), "0,494 b0- k91+ k255+ k255- k91-");
        assert_eq!(g.driver(), None);
    }

    #[test]
    fn everything_is_released_when_the_link_breaks() {
        let log = Arc::new(Mutex::new(vec![]));
        let mut g = Guest::new(Paper(log.clone(), vec![(0, 0, 100, 100)]));
        g.handle(7, true, &Msg::Enter { side: TOP, pos: 0 });
        g.handle(7, true, &Msg::Key { vk: 0xA2, scan: 29, ext: false, down: true });
        g.handle(7, true, &Msg::Button { b: 1, down: true });
        log.lock().unwrap().clear();
        assert!(!g.gone(Some(8)) && g.gone(Some(7)) && !g.gone(None));
        assert_eq!(log.lock().unwrap().join(" "), "k162- b1-");
    }
}
