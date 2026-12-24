//! The pointer that leaves one side of the screens comes back on the other.
//! After PowerToys CursorWrap (MIT).

use super::super::engine::{MouseEvent, Tool};
use super::super::{screen, win};
use serde_json::Value;
use std::time::Instant;
use windows::Win32::Foundation::POINT;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::*;

/// left, top, right, bottom
type R = (i32, i32, i32, i32);
/// Screens this close count as touching.
const NEAR: i32 = 50;
/// No new jump until the pointer has left the place where it landed.
const LANDING: i64 = 50;

#[derive(Clone, Copy, PartialEq, Debug)]
enum Side { Left, Right, Top, Bottom }
use Side::*;

/// Along the edge, what it covers.
fn span(r: &R, s: Side) -> (i32, i32) {
    if matches!(s, Left | Right) { (r.1, r.3) } else { (r.0, r.2) }
}

/// No other screen is there: the pointer really is at the end.
fn is_outer(all: &[R], i: usize, s: Side) -> bool {
    let m = &all[i];
    !all.iter().enumerate().any(|(k, o)| {
        if k == i { return false; }
        let gap = match s { Left => m.0 - o.2, Right => o.0 - m.2, Top => m.1 - o.3, Bottom => o.1 - m.3 };
        let (a, b) = (span(m, s), span(o, s));
        gap.abs() <= NEAR && a.1.min(b.1) - a.0.max(b.0) > NEAR
    })
}

fn at_edge(m: &R, s: Side, p: POINT) -> bool {
    match s { Left => p.x <= m.0 + 1, Right => p.x >= m.2 - 2, Top => p.y <= m.1 + 1, Bottom => p.y >= m.3 - 2 }
}

/// Where the pointer comes back, or None. `mode`: 0 both ways, 1 up/down, 2 left/right.
fn wrap(all: &[R], p: POINT, dir: (i32, i32), mode: u8) -> Option<POINT> {
    // The hook reports positions slightly outside of the screens.
    let i = all.iter().enumerate().min_by_key(|(_, m)| {
        let dx = (m.0 - p.x).max(p.x - (m.2 - 1)).max(0) as i64;
        let dy = (m.1 - p.y).max(p.y - (m.3 - 1)).max(0) as i64;
        dx * dx + dy * dy
    })?.0;
    let mut sides = if dir.0.abs() >= dir.1.abs() { [Left, Right, Top, Bottom] } else { [Top, Bottom, Left, Right] };
    // In a corner, the side the pointer is pushing goes first.
    sides.sort_by_key(|s| match s { Left => dir.0 >= 0, Right => dir.0 <= 0, Top => dir.1 >= 0, Bottom => dir.1 <= 0 });
    let s = *sides.iter().find(|s| {
        let ok = match mode { 1 => matches!(s, Top | Bottom), 2 => matches!(s, Left | Right), _ => true };
        // Leaving the edge is not pushing it.
        let away = match s { Left => dir.0 > 0, Right => dir.0 < 0, Top => dir.1 > 0, Bottom => dir.1 < 0 };
        ok && !away && at_edge(&all[i], **s, p) && is_outer(all, i, **s)
    })?;
    let to = match s { Left => Right, Right => Left, Top => Bottom, Bottom => Top };
    let along = if matches!(s, Left | Right) { p.y } else { p.x };
    let end = |m: &R| match to { Left => -m.0, Right => m.2, Top => -m.1, Bottom => m.3 };
    let outer: Vec<&R> = (0..all.len()).filter(|k| is_outer(all, *k, to)).map(|k| &all[k]).collect();
    // The farthest screen facing the pointer, else the nearest one along the edge.
    let m = outer.iter().filter(|m| { let (a, b) = span(m, to); along >= a && along < b }).max_by_key(|m| end(m))
        .or_else(|| outer.iter().min_by_key(|m| { let (a, b) = span(m, to); (a - along).max(along - (b - 1)) }))
        .copied()?;
    let (a, b) = span(m, to);
    let along = along.clamp(a + 1, b - 2);
    // Two pixels inside, so that the landing place is not an edge.
    Some(match to {
        Left => POINT { x: m.0 + 2, y: along },
        Right => POINT { x: m.2 - 3, y: along },
        Top => POINT { x: along, y: m.1 + 2 },
        Bottom => POINT { x: along, y: m.3 - 3 },
    })
}

struct CursorWrap {
    paused: bool,
    in_drag: bool,
    mode: u8,
    /// 0 always, 1 with Ctrl, 2 with Shift.
    when: u8,
    single: bool,
    game: bool,
    all: Vec<R>,
    seen: Option<((i32, i32, i32, i32, i32), Instant)>,
    last: Option<POINT>,
    landed: Option<POINT>,
}

impl CursorWrap {
    /// Five numbers read at each move tell cheaply when the screens changed.
    fn screens(&mut self) {
        let v = win::virtual_screen();
        let sign = (v.0, v.1, v.2, v.3, unsafe { GetSystemMetrics(SM_CMONITORS) });
        if self.seen.map(|(s, t)| s != sign || t.elapsed().as_secs() >= 10).unwrap_or(true) {
            self.all = screen::monitors().iter().map(|m| (m.x, m.y, m.x + m.w, m.y + m.h)).collect();
            self.seen = Some((sign, Instant::now()));
        }
    }
}

impl Tool for CursorWrap {
    fn on_hotkey(&mut self, _a: &str) {
        self.paused = !self.paused;
        win::toast(if self.paused { "Bord à bord suspendu" } else { "Bord à bord actif" });
    }

    fn wants_mouse(&self) -> bool { !self.paused }

    fn on_mouse(&mut self, e: &MouseEvent) -> bool {
        if e.msg != WM_MOUSEMOVE {
            return false;
        }
        let dir = self.last.map(|l| (e.pt.x - l.x, e.pt.y - l.y)).unwrap_or((0, 0));
        self.last = Some(e.pt);
        if let Some(l) = self.landed {
            let (dx, dy) = ((e.pt.x - l.x) as i64, (e.pt.y - l.y) as i64);
            if dx * dx + dy * dy <= LANDING * LANDING {
                return false;
            }
            self.landed = None;
        }
        if dir == (0, 0) {
            return false;
        }
        self.screens();
        if self.single && self.all.len() < 2 {
            return false;
        }
        let Some(to) = wrap(&self.all, e.pt, dir, self.mode) else { return false };
        if (!self.in_drag && win::down(VK_LBUTTON.0))
            || (self.when == 1 && !win::down(VK_CONTROL.0))
            || (self.when == 2 && !win::down(VK_SHIFT.0))
            || (self.game && win::game_mode())
        {
            return false;
        }
        if unsafe { SetCursorPos(to.x, to.y) }.is_err() {
            return false;
        }
        (self.last, self.landed) = (Some(to), Some(to));
        true
    }
}

pub fn create(o: &Value) -> Option<Box<dyn Tool>> {
    Some(Box::new(CursorWrap {
        paused: false,
        in_drag: win::flag(o, "inDrag", false),
        mode: win::num(o, "mode", 0.0, 0.0, 2.0) as u8,
        when: win::num(o, "when", 0.0, 0.0, 2.0) as u8,
        single: win::flag(o, "notSingle", false),
        game: win::flag(o, "notInGames", false),
        all: vec![],
        seen: None,
        last: None,
        landed: None,
    }))
}

pub fn call(_app: &tauri::AppHandle, _method: &str, _args: Value) -> Result<Value, String> {
    Err("Demande inconnue.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    const ONE: &[R] = &[(0, 0, 1920, 1080)];
    /// A small screen on the left, lower than the main one.
    const TWO: &[R] = &[(0, 0, 1920, 1080), (-1280, 300, 0, 1324)];
    fn go(all: &[R], x: i32, y: i32, dir: (i32, i32), mode: u8) -> Option<(i32, i32)> {
        wrap(all, POINT { x, y }, dir, mode).map(|p| (p.x, p.y))
    }

    #[test]
    fn one_screen_wraps_all_around() {
        assert_eq!(go(ONE, -2, 500, (-5, 0), 0), Some((1917, 500)));
        assert_eq!(go(ONE, 1919, 500, (5, 0), 0), Some((2, 500)));
        assert_eq!(go(ONE, 700, 0, (0, -3), 0), Some((700, 1077)));
        assert_eq!(go(ONE, 700, 1079, (0, 3), 0), Some((700, 2)));
        assert_eq!(go(ONE, 700, 500, (5, 5), 0), None);
    }

    #[test]
    fn modes_and_direction() {
        assert_eq!(go(ONE, 0, 500, (-5, 0), 1), None);
        assert_eq!(go(ONE, 700, 0, (0, -5), 2), None);
        assert_eq!(go(ONE, 0, 500, (5, 0), 0), None); // leaving the edge
        assert_eq!(go(ONE, 0, 0, (-9, -1), 0), Some((1917, 1)));
        assert_eq!(go(ONE, 0, 0, (-1, -9), 0), Some((1, 1077)));
    }

    #[test]
    fn the_shared_edge_of_two_screens_stays_open() {
        assert_eq!(go(TWO, 0, 600, (-5, 0), 0), None);
        assert_eq!(go(TWO, 1919, 600, (5, 0), 0), Some((-1278, 600)));
        // Nothing faces this height on the left: the nearest place is used.
        assert_eq!(go(TWO, 1919, 100, (5, 0), 0), Some((-1278, 301)));
        assert_eq!(go(TWO, -1280, 1200, (-5, 0), 0), Some((1917, 1078)));
    }

    #[test]
    fn no_screen_no_jump() {
        assert_eq!(go(&[], 0, 0, (-1, 0), 0), None);
    }
}
