//! Zones that windows snap to. After PowerToys FancyZones (MIT).
//!
//! No hook on window events: a drag is recognised from the mouse (button down, and Windows says
//! that the window is being moved). The zones are drawn by their own thread.

mod layout;

use super::super::engine::{self, Engine, KeyEvent, MouseEvent, Tool};
use super::super::overlay::{color, rect, Overlay};
use super::super::win::{self, Place};
use super::super::{open_panel, screen};
use super::alwaysontop::{is_windows_11, read_before, restore_opacity, set_opacity, Before};
use crate::store;
use layout::*;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use windows::core::PCWSTR;
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Direct2D::Common::D2D1_COLOR_F;
use windows::Win32::Graphics::Dwm::*;
use windows::Win32::Graphics::Gdi::{EnumDisplayDevicesW, DISPLAY_DEVICEW};
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::*;

const ID: &str = "fancyzones";
const KEY: &str = "wintools_fancyzones";
/// Key of the single area when zones cover all the screens together.
const ALL: &str = "all";

// ---- saved data ----

static DATA: Mutex<Option<Data>> = Mutex::new(None);

fn with_data<T>(f: impl FnOnce(&mut Data) -> T) -> T {
    let mut d = DATA.lock().unwrap_or_else(|e| e.into_inner());
    f(d.get_or_insert_with(|| serde_json::from_value(store::read_json_value(KEY, json!({}))).unwrap_or_default()))
}

fn save() -> Result<(), String> {
    static ONE: Mutex<()> = Mutex::new(());
    let _turn = ONE.lock().unwrap_or_else(|e| e.into_inner());
    let v = with_data(|d| serde_json::to_value(d)).map_err(|e| e.to_string())?;
    store::write_json_value(KEY, &v)
}

fn save_later() {
    std::thread::spawn(|| { let _ = save(); });
}

// ---- screens ----

#[derive(Debug, Clone)]
struct Area { key: String, scale: f64, screen: R, work: R, zones: Vec<R>, radius: i32, layout: String, name: String }

/// The same name after a restart, even when the screens are plugged in another order.
pub fn monitor_key(name: &str) -> String {
    let mut d = DISPLAY_DEVICEW { cb: std::mem::size_of::<DISPLAY_DEVICEW>() as u32, ..Default::default() };
    let w: Vec<u16> = name.encode_utf16().chain([0]).collect();
    let ok = unsafe { EnumDisplayDevicesW(PCWSTR(w.as_ptr()), 0, &mut d, 1) }.as_bool(); // 1: interface name
    let id = String::from_utf16_lossy(&d.DeviceID).trim_end_matches('\0').to_string();
    if ok && !id.is_empty() { id } else { name.to_string() }
}

fn areas(span: bool) -> Vec<Area> {
    let mons = screen::monitors();
    let make = |key: String, scale: f64, screen: R, work: R| with_data(|d| {
        let a = d.applied_to(&key);
        let (zones, radius, name) = d.zones_for(&a, work);
        Area { key, scale, screen, work, zones, radius, layout: a.layout, name }
    });
    if span && mons.len() > 1 {
        let join = |f: &dyn Fn(&screen::Monitor) -> R| mons.iter().map(f).reduce(|a, b| (a.0.min(b.0), a.1.min(b.1), a.2.max(b.2), a.3.max(b.3))).unwrap_or_default();
        return vec![make(ALL.into(), mons[0].scale, join(&|m| (m.x, m.y, m.x + m.w, m.y + m.h)), join(&|m| m.work))];
    }
    let list: Vec<R> = mons.iter().map(|m| m.work).collect();
    order(&list).into_iter().map(|i| { let m = &mons[i]; make(monitor_key(&m.name), m.scale, (m.x, m.y, m.x + m.w, m.y + m.h), m.work) }).collect()
}

fn area_at(list: &[Area], p: (i32, i32)) -> Option<usize> {
    list.iter().position(|a| p.0 >= a.screen.0 && p.0 < a.screen.2 && p.1 >= a.screen.1 && p.1 < a.screen.3)
}

// ---- drawing, on its own thread ----

#[derive(Clone)]
struct Look { on: D2D1_COLOR_F, off: D2D1_COLOR_F, border: D2D1_COLOR_F, text: D2D1_COLOR_F, numbers: bool }

#[derive(Clone)]
struct View { area: Area, lit: Vec<usize>, label: bool, zones: bool, behind: isize }

fn paint(o: &Overlay, v: &View, k: &Look) -> windows::core::Result<()> {
    let (x0, y0, s) = (v.area.screen.0, v.area.screen.1, v.area.scale as f32);
    o.draw(|c| {
        // The lit zones go last, above those they overlap.
        let mut list: Vec<usize> = if v.zones { (0..v.area.zones.len()).collect() } else { vec![] };
        list.sort_by_key(|i| v.lit.contains(i));
        for i in list {
            let z = v.area.zones[i];
            let r = rect((z.0 - x0) as f32, (z.1 - y0) as f32, (z.2 - z.0) as f32, (z.3 - z.1) as f32);
            let radius = if is_windows_11() { 8.0 * s } else { 0.0 };
            c.fill(r, radius, if v.lit.contains(&i) { k.on } else { k.off })?;
            c.frame(rect(r.left + s, r.top + s, r.right - r.left - 2.0 * s, r.bottom - r.top - 2.0 * s), radius, 2.0 * s, k.border)?;
            if k.numbers { c.label(&(i + 1).to_string(), r, 60.0 * s, true, true, k.text)?; }
        }
        if v.label {
            let (w, h) = c.measure(&v.area.name, 36.0 * s, true)?;
            let (w, h) = (w + 48.0 * s, h + 24.0 * s);
            let r = rect((v.area.work.0 - x0) as f32 + ((v.area.work.2 - v.area.work.0) as f32 - w) / 2.0, (v.area.work.1 - y0) as f32 + 40.0 * s, w, h);
            c.fill(r, 8.0 * s, color(0.15, 0.15, 0.15, 0.95))?;
            c.label(&v.area.name, r, 36.0 * s, true, true, color(1.0, 1.0, 1.0, 1.0))?;
        }
        Ok(())
    })
}

/// Shows zones until it is dropped.
struct Painter(Sender<Vec<View>>);

impl Painter {
    fn new(look: Look) -> Painter {
        let (tx, rx) = channel::<Vec<View>>();
        std::thread::spawn(move || {
            win::dpi_aware();
            let mut open: HashMap<String, Overlay> = HashMap::new();
            loop {
                match rx.recv_timeout(Duration::from_millis(20)) {
                    Ok(mut views) => {
                        while let Ok(v) = rx.try_recv() { views = v; }
                        open.retain(|k, _| views.iter().any(|v| v.area.key == *k));
                        for v in &views {
                            let s = v.area.screen;
                            let new = !open.contains_key(&v.area.key);
                            if new {
                                let Ok(o) = Overlay::new(s.0, s.1, s.2 - s.0, s.3 - s.1 - 1, false) else { continue };
                                open.insert(v.area.key.clone(), o);
                            }
                            let o = &open[&v.area.key];
                            let _ = paint(o, v, &look);
                            if new {
                                if v.behind != 0 {
                                    unsafe { let _ = SetWindowPos(o.hwnd, Some(HWND(v.behind as *mut _)), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE); }
                                }
                                o.show(true);
                            }
                        }
                    }
                    Err(RecvTimeoutError::Timeout) => {}
                    Err(RecvTimeoutError::Disconnected) => break,
                }
                if !win::pump() { break; }
            }
        });
        Painter(tx)
    }
}

// ---- the tool ----

struct Opts {
    shift: bool,
    mouse_switch: bool,
    middle_many: bool,
    wheel: bool,
    arrows: bool,
    across: bool,
    by_position: bool,
    rule: u8,
    follow_screen: bool,
    follow_layout: bool,
    last_zone: bool,
    active_monitor: bool,
    restore: bool,
    quick: bool,
    flash: bool,
    label: bool,
    all_monitors: bool,
    span: bool,
    clear: bool,
    popups: bool,
    children: bool,
    square: bool,
    look: Look,
    exclude: Vec<String>,
}

struct Drag {
    h: HWND,
    snapping: bool,
    lit: Vec<usize>,
    /// First zones of a choice of several.
    first: Vec<usize>,
    area: usize,
    /// Right (or middle) button pressed during the move: it plays the role of Shift.
    other: bool,
    many: bool,
    before: Option<Before>,
    /// Button let go: waiting for the window to stop moving.
    ending: Option<Instant>,
}

struct Snapped { key: String, zones: Vec<usize> }

struct FancyZones {
    o: Opts,
    areas: Vec<Area>,
    down: bool,
    checked: Instant,
    pending: bool,
    drag: Option<Drag>,
    /// Button whose press was kept from the applications: its release is too, even after the move.
    swallow: Option<win::Button>,
    painter: Option<Painter>,
    flash_end: Option<Instant>,
    snapped: HashMap<isize, Snapped>,
    /// Size before the first zone, without the scale of the screen.
    sizes: HashMap<isize, (i32, i32)>,
    /// Windows whose corners were made square.
    squared: HashSet<isize>,
    /// Last zone reached while extending with the keyboard.
    extend: Option<(isize, Vec<usize>, usize)>,
    known: HashSet<isize>,
    keys: Vec<u8>,
    screens: (i32, i32, i32, i32, i32),
    polled: Instant,
}

fn key_of(h: HWND) -> isize { h.0 as isize }
fn tuple(r: RECT) -> R { (r.left, r.top, r.right, r.bottom) }
fn screens_sign() -> (i32, i32, i32, i32, i32) {
    let v = win::virtual_screen();
    (v.0, v.1, v.2, v.3, unsafe { GetSystemMetrics(SM_CMONITORS) })
}

/// Windows is moving or resizing this window right now.
fn in_move() -> Option<HWND> {
    let mut g = GUITHREADINFO { cbSize: std::mem::size_of::<GUITHREADINFO>() as u32, ..Default::default() };
    unsafe { GetGUIThreadInfo(0, &mut g) }.ok()?;
    (g.flags.contains(GUI_INMOVESIZE) && !g.hwndMoveSize.is_invalid()).then_some(g.hwndMoveSize)
}

/// The pointer has the shape of a resize.
fn sizing() -> bool {
    let mut i = CURSORINFO { cbSize: std::mem::size_of::<CURSORINFO>() as u32, ..Default::default() };
    unsafe { GetCursorInfo(&mut i).is_ok() && [IDC_SIZENS, IDC_SIZEWE, IDC_SIZENESW, IDC_SIZENWSE].iter().any(|c| LoadCursorW(None, *c).map(|c| c == i.hCursor).unwrap_or(false)) }
}

fn set_corner(h: HWND, square: bool) {
    let v = if square { DWMWCP_DONOTROUND } else { DWMWCP_DEFAULT };
    unsafe { let _ = DwmSetWindowAttribute(h, DWMWA_WINDOW_CORNER_PREFERENCE, &v as *const _ as *const _, 4); }
}

/// Runs an inner action from the engine loop, never inside a hook.
fn later(action: &'static str) -> bool {
    engine::post(Box::new(move |e: &mut Engine| {
        if let Some(t) = e.active.get_mut(ID) { t.on_hotkey(action); }
        e.sync();
    }))
}

impl FancyZones {
    fn can_snap(&self, h: HWND) -> bool {
        let (s, ex) = win::style(h);
        let popup = s.contains(WS_POPUP);
        let title = s.contains(WS_CAPTION) || s.contains(WS_MINIMIZEBOX) || s.contains(WS_MAXIMIZEBOX);
        let owned = unsafe { GetWindow(h, GW_OWNER) }.ok().filter(|o| !o.is_invalid() && unsafe { IsWindowVisible(*o) }.as_bool())
            .and_then(win::window_rect).map(|r| r.right > r.left && r.bottom > r.top).unwrap_or(false);
        !h.is_invalid()
            && unsafe { IsWindowVisible(h).as_bool() && !IsIconic(h).as_bool() && GetAncestor(h, GA_ROOT) == h }
            && !ex.contains(WS_EX_TOOLWINDOW)
            && (!popup || self.o.popups || (s.contains(WS_THICKFRAME) && title))
            && (!owned || self.o.children)
            && !win::cloaked(h)
            && !win::is_system_window(h)
            && !win::app_path(h).to_uppercase().contains("\\SYSTEMAPPS\\")
            && !win::excluded(h, &self.o.exclude)
    }

    fn refresh_areas(&mut self) {
        self.areas = areas(self.o.span);
        self.screens = screens_sign();
        self.keys = with_data(|d| d.layouts.iter().filter_map(|l| l.key).collect());
    }

    fn area_of(&self, h: HWND) -> Option<usize> {
        let r = win::frame_rect(h)?;
        area_at(&self.areas, ((r.left + r.right) / 2, (r.top + r.bottom) / 2))
            // The middle can be outside of every screen: take the one that shows most of the window.
            .or_else(|| (0..self.areas.len()).max_by_key(|i| { let s = self.areas[*i].screen; (s.2.min(r.right) - s.0.max(r.left)).max(0) as i64 * (s.3.min(r.bottom) - s.1.max(r.top)).max(0) as i64 }))
    }

    /// Zones of a window: those we gave it, or the one it fills exactly (after a restart).
    fn zones_of(&self, h: HWND, area: usize) -> Vec<usize> {
        let a = &self.areas[area];
        if let Some(s) = self.snapped.get(&key_of(h)) {
            return if s.key == a.key && s.zones.iter().all(|z| *z < a.zones.len()) { s.zones.clone() } else { vec![] };
        }
        let Some(r) = win::frame_rect(h).map(tuple) else { return vec![] };
        a.zones.iter().position(|z| [z.0 - r.0, z.1 - r.1, z.2 - r.2, z.3 - r.3].iter().all(|d| d.abs() <= 2)).into_iter().collect()
    }

    fn snap(&mut self, h: HWND, area: usize, zones: &[usize]) -> bool {
        let Some(a) = self.areas.get(area) else { return false };
        let Some(to) = bounds(&a.zones, zones) else { return false };
        if win::protected(h) {
            win::toast(win::PROTECTED);
            return false;
        }
        if let (false, Some(r)) = (self.sizes.contains_key(&key_of(h)), win::window_rect(h)) {
            self.sizes.insert(key_of(h), (((r.right - r.left) as f64 / a.scale) as i32, ((r.bottom - r.top) as f64 / a.scale) as i32));
        }
        if self.o.square && is_windows_11() {
            set_corner(h, true);
            self.squared.insert(key_of(h));
        }
        self.snapped.insert(key_of(h), Snapped { key: a.key.clone(), zones: zones.to_vec() });
        let (path, key, layout) = (win::app_path(h), a.key.clone(), a.layout.clone());
        with_data(|d| d.remember(&path, &key, &layout, zones));
        save_later();
        win::place(vec![Place { hwnd: key_of(h), to }]);
        true
    }

    fn unsnap(&mut self, h: HWND) {
        if let Some(s) = self.snapped.remove(&key_of(h)) {
            let path = win::app_path(h);
            with_data(|d| d.remember(&path, &s.key, "", &[]));
            save_later();
        }
    }

    // ---- moving with the mouse ----

    /// The button is down and the mouse moves: is a window being moved?
    fn check(&mut self) {
        self.pending = false;
        if !self.down || self.drag.is_some() { return; }
        let Some(h) = in_move() else { return };
        self.down = false; // one look per press
        if sizing() || !self.can_snap(h) { return; }
        if win::protected(h) { return win::toast(win::PROTECTED); }
        self.refresh_areas();
        let p = win::cursor();
        self.drag = Some(Drag { h, snapping: false, lit: vec![], first: vec![], area: area_at(&self.areas, (p.x, p.y)).unwrap_or(0), other: false, many: false, before: None, ending: None });
        self.unsnap(h);
        self.moved();
    }

    fn views(&self, d: &Drag) -> Vec<View> {
        self.areas.iter().enumerate().filter(|(i, a)| (*i == d.area || self.o.all_monitors) && !a.zones.is_empty())
            .map(|(i, a)| View { area: a.clone(), lit: if i == d.area { d.lit.clone() } else { vec![] }, label: false, zones: true, behind: key_of(d.h) }).collect()
    }

    /// Follows the pointer and the keys during a move.
    fn moved(&mut self) {
        self.pending = false;
        let Some(mut d) = self.drag.take() else { return };
        if !unsafe { IsWindow(Some(d.h)) }.as_bool() || (d.ending.is_none() && in_move() != Some(d.h)) {
            return self.finish(d, false); // Escape, or a closed window
        }
        if d.ending.is_some() { self.drag = Some(d); return; }
        let on = (win::down(VK_SHIFT.0) != d.other) == self.o.shift;
        let many = win::down(VK_CONTROL.0) || d.many;
        let p = win::cursor();
        let mut changed = on != d.snapping;
        if changed {
            d.snapping = on;
            (d.lit, d.first) = (vec![], vec![]);
            self.set_clear(&mut d, on);
        }
        if !on {
            if changed { self.painter = None; }
            self.drag = Some(d);
            return;
        }
        if let Some(i) = area_at(&self.areas, (p.x, p.y)) {
            if i != d.area { (d.area, d.lit, d.first, changed) = (i, vec![], vec![], true); }
            let a = &self.areas[i];
            let mut lit = at_point(&a.zones, (p.x, p.y), a.radius, self.o.rule);
            if many {
                if d.first.is_empty() { d.first = lit.clone() } else { lit = range(&a.zones, &d.first, &lit) }
            } else {
                d.first = vec![];
            }
            if lit != d.lit { (d.lit, changed) = (lit, true); }
        }
        if changed {
            self.flash_end = None;
            let v = self.views(&d);
            let look = self.o.look.clone();
            let _ = self.painter.get_or_insert_with(|| Painter::new(look)).0.send(v);
        }
        self.drag = Some(d);
    }

    /// The moved window becomes half transparent, when asked.
    fn set_clear(&self, d: &mut Drag, on: bool) {
        if on && self.o.clear && d.before.is_none() {
            if let Some(b) = read_before(d.h) {
                if set_opacity(d.h, 50, b) { d.before = Some(b); }
            }
        } else if !on {
            if let Some(b) = d.before.take() { restore_opacity(d.h, b); }
        }
    }

    fn finish(&mut self, mut d: Drag, drop_here: bool) {
        self.painter = None;
        self.set_clear(&mut d, false);
        if !drop_here || !unsafe { IsWindow(Some(d.h)) }.as_bool() { return; }
        // Sent to the full size by Windows (top of the screen), or joined to another window (browser tab).
        if win::is_maximized(d.h) || !unsafe { IsWindowVisible(d.h) }.as_bool() { return; }
        if d.snapping {
            if !d.lit.is_empty() { self.snap(d.h, d.area, &d.lit); }
            return;
        }
        if self.squared.remove(&key_of(d.h)) { set_corner(d.h, false); }
        if let Some((w, h)) = self.sizes.remove(&key_of(d.h)).filter(|_| self.o.restore) {
            if let (Some(r), Some(a)) = (win::frame_rect(d.h), self.areas.get(d.area)) {
                let to = (r.left, r.top, r.left + (w as f64 * a.scale) as i32, r.top + (h as f64 * a.scale) as i32);
                win::place(vec![Place { hwnd: key_of(d.h), to }]);
            }
        }
    }

    // ---- keyboard ----

    fn arrow(&mut self, dir: Dir, extend: bool) {
        let h = unsafe { GetForegroundWindow() };
        if !self.can_snap(h) { return; }
        self.refresh_areas();
        let Some(i) = self.area_of(h) else { return };
        let Some(r) = win::frame_rect(h).map(tuple) else { return };
        if extend && self.o.by_position { return self.grow(h, i, dir, r); }
        self.extend = None;
        let have = self.zones_of(h, i);
        let to = if self.o.by_position { self.by_position(i, &have, dir, r) } else { self.by_number(i, &have, dir == Dir::Left) };
        match to {
            Some((k, z)) => { self.snap(h, k, &[z]); }
            None => if let Some((w, t)) = self.sizes.remove(&key_of(h)).filter(|_| self.o.restore) {
                let s = self.areas[i].scale;
                win::place(vec![Place { hwnd: key_of(h), to: (r.0, r.1, r.0 + (w as f64 * s) as i32, r.1 + (t as f64 * s) as i32) }]);
            },
        }
    }

    fn by_number(&self, i: usize, have: &[usize], left: bool) -> Option<(usize, usize)> {
        let n = self.areas[i].zones.len();
        let enter = |k: usize| self.areas[k].zones.len().checked_sub(1).map(|last| (k, if left { last } else { 0 }));
        match have.first() {
            None => enter(i),
            Some(z) if left && *z > 0 => Some((i, z - 1)),
            Some(z) if !left && z + 1 < n => Some((i, z + 1)),
            _ if self.o.across && self.areas.len() > 1 => {
                let m = self.areas.len();
                (1..=m).find_map(|s| enter(if left { (i + m - s) % m } else { (i + s) % m }))
            }
            _ => enter(i),
        }
    }

    fn by_position(&self, i: usize, have: &[usize], dir: Dir, r: R) -> Option<(usize, usize)> {
        let free: Vec<usize> = (0..self.areas[i].zones.len()).filter(|z| !have.contains(z)).collect();
        let pick = |list: Vec<(usize, usize)>, from: R| {
            let rects: Vec<R> = list.iter().map(|(k, z)| self.areas[*k].zones[*z]).collect();
            next_by_position(dir, from, &rects).map(|n| list[n])
        };
        if let Some(x) = pick(free.iter().map(|z| (i, *z)).collect(), r) { return Some(x); }
        let every = |k: usize| (0..self.areas[k].zones.len()).map(move |z| (k, z));
        if self.o.across && self.areas.len() > 1 {
            if let Some(x) = pick((0..self.areas.len()).filter(|k| *k != i).flat_map(every).collect(), r) { return Some(x); }
            let all = self.areas.iter().map(|a| a.work).reduce(|a, b| (a.0.min(b.0), a.1.min(b.1), a.2.max(b.2), a.3.max(b.3)))?;
            return pick((0..self.areas.len()).flat_map(every).collect(), from_other_side(dir, r, all));
        }
        pick(every(i).collect(), from_other_side(dir, r, self.areas[i].work))
    }

    /// Win+Ctrl+Alt+arrow: one more zone.
    fn grow(&mut self, h: HWND, i: usize, dir: Dir, r: R) {
        let have = self.zones_of(h, i);
        let z = self.areas[i].zones.clone();
        let old = self.extend.take().filter(|e| e.0 == key_of(h) && e.2 < z.len());
        let (from, skip) = match &old { Some(e) => (z[e.2], vec![e.2]), None => (r, have.clone()) };
        let free: Vec<usize> = (0..z.len()).filter(|k| !skip.contains(k)).collect();
        let rects: Vec<R> = free.iter().map(|k| z[*k]).collect();
        let Some(to) = next_by_position(dir, from, &rects).map(|n| free[n]) else { self.extend = old; return };
        let first = old.map(|e| e.1).unwrap_or(if have.is_empty() { vec![to] } else { have });
        let set = range(&z, &first, &[to]);
        if self.snap(h, i, &set) { self.extend = Some((key_of(h), first, to)); }
    }

    /// Goes through the windows that share the same zones.
    fn tab(&mut self, back: bool) {
        self.refresh_areas();
        let h = unsafe { GetForegroundWindow() };
        let Some(i) = self.area_of(h) else { return };
        let mine = self.zones_of(h, i);
        if mine.is_empty() { return win::toast("Cette fenêtre n’est pas dans une zone."); }
        let mut list: Vec<HWND> = win::top_windows().into_iter().filter(|w| *w == h || (win::is_app_window(*w) && !unsafe { IsIconic(*w) }.as_bool() && self.area_of(*w) == Some(i) && self.zones_of(*w, i) == mine)).collect();
        list.sort_by_key(|w| key_of(*w)); // an order that does not follow the front window
        if let Some(n) = list.iter().position(|w| *w == h).filter(|_| list.len() > 1) {
            win::activate(list[(n + if back { list.len() - 1 } else { 1 }) % list.len()]);
        }
    }

    // ---- layouts ----

    fn use_layout(&mut self, area: usize, id: String) {
        let Some(a) = self.areas.get(area).cloned() else { return };
        with_data(|d| { let mut x = d.applied_to(&a.key); x.layout = id; d.applied.insert(a.key.clone(), x); });
        save_later();
        self.layouts_changed();
        if self.drag.as_ref().map(|d| d.snapping).unwrap_or(false) {
            if let Some(d) = &mut self.drag { (d.lit, d.first) = (vec![usize::MAX], vec![]); } // drawn again
            return self.moved();
        }
        if !self.o.flash && !self.o.label { return; }
        let v = self.areas.iter().filter(|x| x.key == a.key).map(|x| View { area: x.clone(), lit: vec![], label: self.o.label, zones: self.o.flash, behind: 0 }).collect();
        let _ = self.painter.insert(Painter::new(self.o.look.clone())).0.send(v);
        self.flash_end = Some(Instant::now() + Duration::from_millis(1500));
    }

    fn cycle(&mut self, back: bool) {
        self.refresh_areas();
        let p = win::cursor();
        let Some(i) = area_at(&self.areas, (p.x, p.y)) else { return };
        match with_data(|d| d.next_layout(&self.areas[i].layout, back)) {
            Some(id) => self.use_layout(i, id),
            None => win::toast("Créez au moins deux dispositions pour passer de l’une à l’autre."),
        }
    }

    fn quick(&mut self, key: u8) {
        self.refresh_areas();
        let p = win::cursor();
        if let (Some(i), Some(id)) = (area_at(&self.areas, (p.x, p.y)), with_data(|d| d.layouts.iter().find(|l| l.key == Some(key)).map(|l| l.id.clone()))) {
            self.use_layout(i, id);
        }
    }

    fn layouts_changed(&mut self) {
        let old: HashMap<String, String> = self.areas.iter().map(|a| (a.key.clone(), a.layout.clone())).collect();
        self.refresh_areas();
        if self.o.follow_layout {
            self.put_back();
        } else {
            // The zones of another layout have nothing to do with these windows.
            let areas = &self.areas;
            self.snapped.retain(|_, s| areas.iter().any(|a| a.key == s.key && old.get(&a.key) == Some(&a.layout)));
        }
    }

    /// Every window goes back into its zones.
    fn put_back(&mut self) {
        self.snapped.retain(|h, _| unsafe { IsWindow(Some(HWND(*h as *mut _))) }.as_bool());
        let list: Vec<Place> = self.snapped.iter().filter_map(|(h, s)| {
            let a = self.areas.iter().find(|a| a.key == s.key)?;
            if unsafe { IsIconic(HWND(*h as *mut _)) }.as_bool() || win::is_maximized(HWND(*h as *mut _)) { return None; }
            Some(Place { hwnd: *h, to: bounds(&a.zones, &s.zones.iter().copied().filter(|z| *z < a.zones.len()).collect::<Vec<_>>())? })
        }).collect();
        if !list.is_empty() { win::place(list); }
    }

    /// All the windows go to the next screen, at the same place.
    fn rotate(&mut self) {
        self.refresh_areas();
        let mons: Vec<R> = { let m = screen::monitors(); let w: Vec<R> = m.iter().map(|m| m.work).collect(); order(&w).into_iter().map(|i| w[i]).collect() };
        if mons.len() < 2 { return win::toast("Il faut au moins deux écrans."); }
        let mut list = vec![];
        for h in win::top_windows() {
            if !self.can_snap(h) || win::is_maximized(h) || win::protected(h) { continue; }
            let Some(r) = win::frame_rect(h).map(tuple) else { continue };
            let (x, y) = ((r.0 + r.2) / 2, (r.1 + r.3) / 2);
            let Some(i) = mons.iter().position(|m| x >= m.0 && x < m.2 && y >= m.1 && y < m.3) else { continue };
            self.unsnap(h);
            list.push(Place { hwnd: key_of(h), to: map_rect(r, mons[i], mons[(i + 1) % mons.len()]) });
        }
        win::place(list);
    }

    // ---- new windows ----

    /// New windows go to the last zone of their application, or to the screen in use.
    fn new_windows(&mut self) {
        let now: Vec<HWND> = win::top_windows().into_iter().filter(|h| win::is_app_window(*h)).collect();
        let fresh: Vec<HWND> = now.iter().copied().filter(|h| !self.known.contains(&key_of(*h))).collect();
        self.known.retain(|h| unsafe { IsWindow(Some(HWND(*h as *mut _))) }.as_bool());
        if fresh.is_empty() { return; }
        self.refresh_areas();
        for h in fresh {
            self.known.insert(key_of(h));
            if !self.can_snap(h) || win::protected(h) || super::workspaces::placed(h) { continue; }
            let p = win::cursor();
            let active = area_at(&self.areas, (p.x, p.y)).unwrap_or(0);
            if self.o.last_zone {
                let path = win::app_path(h);
                // The screen in use first, then the others.
                let order: Vec<usize> = [active].into_iter().chain((0..self.areas.len()).filter(|i| *i != active)).collect();
                let hit = order.into_iter().filter(|i| *i < self.areas.len()).find_map(|i| {
                    let a = &self.areas[i];
                    with_data(|d| d.last(&path, &a.key, &a.layout)).filter(|z| z.iter().all(|z| *z < a.zones.len())).map(|z| (i, z))
                });
                if let Some((i, z)) = hit {
                    self.snap(h, i, &z);
                    continue;
                }
            }
            if self.o.active_monitor && !win::is_maximized(h) {
                if let (Some(m), Some(r), Some(from)) = (screen::monitor_at(p.x, p.y), win::frame_rect(h).map(tuple), win::frame_rect(h).and_then(|r| screen::monitor_at((r.left + r.right) / 2, (r.top + r.bottom) / 2))) {
                    if from.name != m.name {
                        // Same size, inside the new screen.
                        let k = m.scale / from.scale;
                        let (w, t) = ((((r.2 - r.0) as f64 * k) as i32).min(m.work.2 - m.work.0), (((r.3 - r.1) as f64 * k) as i32).min(m.work.3 - m.work.1));
                        let x = (m.work.0 + ((r.0 - from.work.0) as f64 * k) as i32).clamp(m.work.0, m.work.2 - w);
                        let y = (m.work.1 + ((r.1 - from.work.1) as f64 * k) as i32).clamp(m.work.1, m.work.3 - t);
                        win::place(vec![Place { hwnd: key_of(h), to: (x, y, x + w, y + t) }]);
                    }
                }
            }
        }
    }
}

const DIGITS: [&str; 10] = ["_q0", "_q1", "_q2", "_q3", "_q4", "_q5", "_q6", "_q7", "_q8", "_q9"];

impl Tool for FancyZones {
    fn on_hotkey(&mut self, a: &str) {
        match a {
            "editor" => if let Some(app) = engine::app() {
                std::thread::spawn(move || { if let Err(e) = open_panel(app, ID, "Zones de fenêtres", (980.0, 720.0), false) { win::toast(&e); } });
            },
            "nextTab" => self.tab(false),
            "prevTab" => self.tab(true),
            "nextLayout" => self.cycle(false),
            "rotate" => self.rotate(),
            "_check" => self.check(),
            "_move" => self.moved(),
            "_wheelUp" => self.cycle(true),
            "_wheelDown" => self.cycle(false),
            "_reload" => self.layouts_changed(),
            "_left" | "_right" | "_up" | "_down" | "_left+" | "_right+" | "_up+" | "_down+" => {
                let d = match a.trim_end_matches('+') { "_left" => Dir::Left, "_right" => Dir::Right, "_up" => Dir::Up, _ => Dir::Down };
                self.arrow(d, a.ends_with('+'));
            }
            _ => if let Some(i) = DIGITS.iter().position(|d| *d == a) { self.quick(i as u8) },
        }
    }

    /// The windows already in a zone stay known when an option changes.
    fn on_opts(&mut self, o: &Value) -> bool {
        if let Some(mut d) = self.drag.take() { self.set_clear(&mut d, false); }
        (self.painter, self.flash_end) = (None, None);
        self.o = read(o);
        if !self.o.square { for h in self.squared.drain() { set_corner(HWND(h as *mut _), false); } }
        self.known = known(&self.o);
        self.layouts_changed();
        true
    }

    fn wants_mouse(&self) -> bool { true }

    fn on_mouse(&mut self, e: &MouseEvent) -> bool {
        match e.msg {
            WM_LBUTTONDOWN => (self.down, self.checked) = (true, Instant::now()),
            WM_LBUTTONUP => {
                self.down = false;
                if let Some(d) = &mut self.drag { d.ending = Some(Instant::now()); }
            }
            WM_MOUSEMOVE if !self.pending => {
                if self.drag.is_some() {
                    self.pending = later("_move");
                } else if self.down && self.checked.elapsed() >= Duration::from_millis(40) {
                    self.checked = Instant::now();
                    self.pending = later("_check");
                }
            }
            WM_MOUSEWHEEL if self.o.wheel && self.drag.as_ref().map(|d| d.snapping).unwrap_or(false) => {
                later(if e.data > 0 { "_wheelUp" } else { "_wheelDown" });
                return true;
            }
            _ => {
                let Some((b, down)) = win::button_of(e.msg) else { return false };
                let (switch, many) = (self.o.mouse_switch, self.o.middle_many);
                if !down && self.swallow == Some(b) {
                    self.swallow = None;
                    return true;
                }
                let Some(d) = &mut self.drag else { return false };
                if !down || !switch { return false; }
                if b == win::Button::Middle && many { d.many = !d.many } else { d.other = !d.other }
                self.swallow = Some(b);
                later("_move");
                return true;
            }
        }
        false
    }

    fn wants_keyboard(&self) -> bool { self.o.arrows || (self.o.quick && !self.keys.is_empty()) }

    fn on_key(&mut self, e: &KeyEvent) -> bool {
        if !e.down || !matches!(e.vk, 0x25..=0x28 | 0x30..=0x39 | 0x60..=0x69) || !(win::down(VK_LWIN.0) || win::down(VK_RWIN.0)) { return false; }
        let (shift, ctrl, alt) = (win::down(VK_SHIFT.0), win::down(VK_CONTROL.0), win::down(VK_MENU.0));
        let action = if e.vk <= 0x28 {
            let more = ctrl && alt;
            if !self.o.arrows || !((!shift && !ctrl) || more) || (matches!(e.vk, 0x26 | 0x28) && !self.o.by_position) { return false; }
            let h = unsafe { GetForegroundWindow() };
            if self.areas.iter().all(|a| a.zones.is_empty()) || !win::is_app_window(h) || win::protected(h) { return false; }
            match (e.vk, more) { (0x25, false) => "_left", (0x26, false) => "_up", (0x27, false) => "_right", (_, false) => "_down", (0x25, _) => "_left+", (0x26, _) => "_up+", (0x27, _) => "_right+", _ => "_down+" }
        } else {
            let n = if e.vk >= 0x60 { e.vk - 0x60 } else { e.vk - 0x30 };
            if !self.o.quick || shift || !ctrl || !alt || !self.keys.contains(&(n as u8)) { return false; }
            DIGITS[n as usize]
        };
        // Windows did not see the arrow: without another key, the Start menu would open.
        engine::send_keys(&[(0xFF, true), (0xFF, false)]);
        later(action);
        true
    }

    fn timer_ms(&self) -> u32 {
        if let Some(d) = &self.drag { return if d.ending.is_some() { 15 } else { 50 }; }
        if self.flash_end.is_some() { return 100; }
        if self.o.last_zone || self.o.active_monitor { return 700; }
        if self.o.follow_screen && !self.snapped.is_empty() { 2000 } else { 0 }
    }

    fn on_timer(&mut self) {
        if let Some(t) = self.drag.as_ref().map(|d| d.ending) {
            match t {
                None => self.moved(),
                // Windows finishes its own move first (it can also choose the full size).
                Some(t) if in_move().is_none() && t.elapsed() >= Duration::from_millis(30) || t.elapsed() > Duration::from_secs(1) => {
                    if let Some(d) = self.drag.take() { self.finish(d, true); }
                }
                _ => {}
            }
            return;
        }
        if self.flash_end.map(|t| Instant::now() >= t).unwrap_or(false) {
            (self.flash_end, self.painter) = (None, None);
        }
        if self.o.last_zone || self.o.active_monitor { self.new_windows(); }
        if self.o.follow_screen && self.polled.elapsed() >= Duration::from_millis(1900) {
            self.polled = Instant::now();
            let works = |l: &[Area]| l.iter().map(|a| (a.key.clone(), a.work)).collect::<Vec<_>>();
            let old = works(&self.areas);
            if screens_sign() != self.screens || works(&areas(self.o.span)) != old {
                self.refresh_areas();
                self.put_back();
            }
        }
    }
}

impl Drop for FancyZones {
    fn drop(&mut self) {
        if let Some(mut d) = self.drag.take() { self.set_clear(&mut d, false); }
        for h in &self.squared { set_corner(HWND(*h as *mut _), false); }
    }
}

fn read(o: &Value) -> Opts {
    let part = win::num(o, "opacity", 50.0, 0.0, 100.0) as f32 / 100.0;
    let system = win::flag(o, "systemColors", true);
    let pick = |k: &str, def: &str| win::color_opt(if system { &Value::Null } else { o }, k, def);
    Opts {
        shift: win::flag(o, "shift", true),
        mouse_switch: win::flag(o, "mouseSwitch", false),
        middle_many: win::flag(o, "middleMany", false),
        wheel: win::flag(o, "wheel", false),
        arrows: win::flag(o, "arrows", false),
        across: win::flag(o, "across", false),
        by_position: win::flag(o, "byPosition", false),
        rule: win::num(o, "rule", 0.0, 0.0, 3.0) as u8,
        follow_screen: win::flag(o, "followScreen", true),
        follow_layout: win::flag(o, "followLayout", false),
        last_zone: win::flag(o, "lastZone", false),
        active_monitor: win::flag(o, "activeMonitor", false),
        restore: win::flag(o, "restoreSize", false),
        quick: win::flag(o, "quick", true),
        flash: win::flag(o, "flash", true),
        label: win::flag(o, "label", true),
        all_monitors: win::flag(o, "allMonitors", false),
        span: win::flag(o, "span", false),
        clear: win::flag(o, "clear", false),
        popups: win::flag(o, "popups", false),
        children: win::flag(o, "children", false),
        square: win::flag(o, "square", false),
        look: Look {
            on: win::alpha(if system { win::accent() } else { pick("colorOn", "#008CFF") }, part),
            off: win::alpha(pick("colorOff", "#AACDFF"), part),
            border: win::alpha(pick("colorBorder", "#FFFFFF"), (part + 0.3).min(1.0)),
            text: pick("colorText", "#000000"),
            numbers: win::flag(o, "numbers", true),
        },
        exclude: win::names(o, "exclude"),
    }
}

/// Windows already open: only the next ones are "new".
fn known(o: &Opts) -> HashSet<isize> {
    if !o.last_zone && !o.active_monitor { return HashSet::new(); }
    win::top_windows().into_iter().filter(|h| win::is_app_window(*h)).map(key_of).collect()
}

pub fn create(o: &Value) -> Option<Box<dyn Tool>> {
    let o = read(o);
    let now = Instant::now();
    let known = known(&o);
    let mut t = FancyZones {
        o, areas: vec![], down: false, checked: now, pending: false, drag: None, swallow: None, painter: None, flash_end: None, snapped: HashMap::new(), sizes: HashMap::new(),
        squared: HashSet::new(), extend: None, known, keys: vec![], screens: screens_sign(), polled: now,
    };
    t.refresh_areas();
    Some(Box::new(t))
}

// ---- the editor ----

fn state() -> Value {
    let span = win::flag(&super::super::opts(ID), "span", false);
    let mons = screen::monitors();
    let list: Vec<Value> = areas(span).iter().map(|a| {
        let m = mons.iter().find(|m| (m.x, m.y) == (a.screen.0, a.screen.1));
        json!({
            "key": a.key,
            "name": if a.key == ALL { "Tous les écrans".to_string() } else { format!("Écran {}", m.map(|m| m.name.trim_start_matches("\\\\.\\DISPLAY").to_string()).unwrap_or_default()) },
            "width": a.work.2 - a.work.0,
            "height": a.work.3 - a.work.1,
            "scale": a.scale,
            "primary": m.map(|m| m.primary).unwrap_or(true),
            "applied": with_data(|d| d.applied_to(&a.key)),
        })
    }).collect();
    json!({ "monitors": list, "layouts": with_data(|d| d.layouts.clone()) })
}

fn changed() -> Result<Value, String> {
    save()?;
    later("_reload");
    Ok(state())
}

fn arg<T: serde::de::DeserializeOwned>(v: Value) -> Result<T, String> {
    serde_json::from_value(v).map_err(|_| "Demande incomplète.".to_string())
}

pub fn call(app: &tauri::AppHandle, method: &str, args: Value) -> Result<Value, String> {
    match method {
        "state" => Ok(state()),
        "open" => open_panel(app, ID, "Zones de fenêtres", (980.0, 720.0), false).map(|_| Value::Null),
        "template" => {
            let kind = win::text(&args, "kind", "");
            if !TEMPLATES.contains(&kind) { return Err("Modèle inconnu.".into()); }
            let size = (win::num(&args, "width", 1920.0, 100.0, 100_000.0) as i32, win::num(&args, "height", 1080.0, 100.0, 100_000.0) as i32);
            Ok(json!(template(kind, win::num(&args, "count", 3.0, 1.0, 40.0) as i32, size)))
        }
        "apply" => {
            let mut a: Applied = arg(args.get("applied").cloned().unwrap_or_default())?;
            (a.count, a.spacing, a.radius) = (a.count.clamp(1, 40), a.spacing.clamp(0, 200), a.radius.clamp(0, 200));
            let wanted = win::text(&args, "monitor", "").to_string();
            let known = TEMPLATES.contains(&a.layout.as_str()) || with_data(|d| d.layouts.iter().any(|l| l.id == a.layout));
            if !known { return Err("Cette disposition n’existe plus.".into()); }
            let span = win::flag(&super::super::opts(ID), "span", false);
            let keys: Vec<String> = areas(span).into_iter().map(|x| x.key).filter(|k| win::flag(&args, "everywhere", false) || *k == wanted).collect();
            if keys.is_empty() { return Err("Cet écran n’est plus branché.".into()); }
            with_data(|d| for k in keys { d.applied.insert(k, a.clone()); });
            changed()
        }
        "saveLayout" => {
            let mut l: Layout = arg(args.get("layout").cloned().unwrap_or_default())?;
            check(&mut l)?;
            with_data(|d| {
                // One layout per digit.
                if l.key.is_some() { d.layouts.iter_mut().filter(|x| x.key == l.key && x.id != l.id).for_each(|x| x.key = None); }
                match d.layouts.iter_mut().find(|x| !l.id.is_empty() && x.id == l.id) {
                    Some(x) => *x = l,
                    None => {
                        if d.layouts.len() >= 100 { return Err("100 dispositions au maximum.".to_string()); }
                        l.id = format!("l{:x}", chrono::Utc::now().timestamp_micros());
                        d.layouts.push(l);
                    }
                }
                Ok(())
            })?;
            changed()
        }
        "deleteLayout" => {
            let id = win::text(&args, "id", "").to_string();
            with_data(|d| d.layouts.retain(|l| l.id != id));
            changed()
        }
        "forget" => {
            with_data(|d| d.history.clear());
            changed()
        }
        _ => Err("Demande inconnue.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn area(key: &str, work: R, n: i32) -> Area {
        Area { key: key.into(), scale: 1.0, screen: work, work, zones: place(&template("columns", n, (0, 0)), false, 0, work), radius: 20, layout: "columns".into(), name: "Colonnes".into() }
    }

    fn tool(o: Value, areas: Vec<Area>) -> FancyZones {
        FancyZones { o: read(&o), areas, down: false, checked: Instant::now(), pending: true, drag: None, swallow: None, painter: None, flash_end: None, snapped: HashMap::new(), sizes: HashMap::new(), squared: HashSet::new(), extend: None, known: HashSet::new(), keys: vec![], screens: (0, 0, 0, 0, 0), polled: Instant::now() }
    }

    #[test]
    fn arrows_by_number() {
        let two = || vec![area("a", (0, 0, 900, 600), 3), area("b", (900, 0, 1800, 600), 2)];
        let t = tool(json!({}), two());
        assert_eq!(t.by_number(0, &[], true), Some((0, 2)));
        assert_eq!(t.by_number(0, &[1], false), Some((0, 2)));
        assert_eq!(t.by_number(0, &[2], false), Some((0, 0)));
        let t = tool(json!({ "across": true }), two());
        assert_eq!(t.by_number(0, &[2], false), Some((1, 0)));
        assert_eq!(t.by_number(0, &[0], true), Some((1, 1)));
        assert_eq!(t.by_number(1, &[1], false), Some((0, 0)));
        assert_eq!(tool(json!({}), vec![area("a", (0, 0, 9, 9), 1); 1]).by_number(0, &[0], true), Some((0, 0)));
    }

    #[test]
    fn arrows_by_position_cross_the_screens_only_when_asked() {
        let two = || vec![area("a", (0, 0, 900, 600), 3), area("b", (900, 0, 1800, 600), 2)];
        let last = two()[0].zones[2];
        let t = tool(json!({ "byPosition": true }), two());
        assert_eq!(t.by_position(0, &[2], Dir::Right, last), Some((0, 0)));
        assert_eq!(t.by_position(0, &[2], Dir::Left, last), Some((0, 1)));
        let t = tool(json!({ "byPosition": true, "across": true }), two());
        assert_eq!(t.by_position(0, &[2], Dir::Right, last), Some((1, 0)));
        assert_eq!(t.by_position(0, &[0], Dir::Left, two()[0].zones[0]), Some((1, 1)));
    }

    #[test]
    fn screens_are_found_by_point() {
        let l = [area("a", (0, 0, 900, 600), 1), area("b", (-900, 0, 0, 600), 1)];
        assert_eq!((area_at(&l, (-1, 5)), area_at(&l, (0, 5)), area_at(&l, (2000, 5))), (Some(1), Some(0), None));
    }

    #[test]
    fn zones_are_drawn_never_shown() {
        let t = tool(json!({ "numbers": false }), vec![]);
        let v = View { area: area("a", (-300, 0, 0, 100), 3), lit: vec![1], label: false, zones: true, behind: 0 };
        let o = Overlay::new(-300, 0, 300, 100, false).unwrap();
        paint(&o, &v, &t.o.look).unwrap();
        let p = o.pixels();
        let at = |x: usize| p[(50 * 300 + x) * 4..][..4].to_vec();
        assert!(at(50)[3] > 100 && at(50) == at(250) && at(50) != at(150));
        assert!(!unsafe { IsWindowVisible(o.hwnd) }.as_bool());
    }

    #[test]
    fn a_hidden_press_never_leaves_its_release_behind() {
        let mut t = tool(json!({ "mouseSwitch": true }), vec![]);
        let ev = |msg| MouseEvent { msg, pt: POINT::default(), data: 0, injected: false, time: 0 };
        assert!(!t.on_mouse(&ev(WM_RBUTTONDOWN)) && !t.on_mouse(&ev(WM_RBUTTONUP)));
        t.drag = Some(Drag { h: HWND::default(), snapping: false, lit: vec![], first: vec![], area: 0, other: false, many: false, before: None, ending: None });
        assert!(t.on_mouse(&ev(WM_RBUTTONDOWN)));
        t.drag = None; // the move ends first
        assert!(t.on_mouse(&ev(WM_RBUTTONUP)));
        assert!(!t.on_mouse(&ev(WM_RBUTTONUP)));
    }

    #[test]
    fn hooks_only_for_the_options_that_need_them() {
        let mut t = tool(json!({}), vec![]);
        assert!(!t.wants_keyboard() && t.timer_ms() == 0);
        t.keys = vec![3];
        assert!(t.wants_keyboard());
        assert_eq!(tool(json!({ "lastZone": true }), vec![]).timer_ms(), 700);
    }

    /// A real window, on a desktop that is never shown, fills its zone exactly.
    #[test]
    fn a_window_fills_its_zone() {
        win::private_desktop(|| {
            use windows::core::w;
            let h = unsafe { CreateWindowExW(WINDOW_EX_STYLE(0), w!("STATIC"), w!("essai zones"), WS_OVERLAPPEDWINDOW | WS_VISIBLE, 10, 10, 300, 200, None, None, None, None) }.unwrap();
            let mut t = tool(json!({}), areas(false));
            assert!(t.can_snap(h));
            let i = t.area_of(h).unwrap();
            let to = t.areas[i].zones[0];
            assert!(win::place_now(Place { hwnd: key_of(h), to }));
            assert_eq!(win::frame_rect(h).map(tuple), Some(to));
            assert_eq!(t.zones_of(h, i), [0]);
            unsafe { let _ = ShowWindow(h, SW_MAXIMIZE); }
            assert!(win::place_now(Place { hwnd: key_of(h), to }) && !win::is_maximized(h));
            assert_eq!(win::frame_rect(h).map(tuple), Some(to));
            t.o.exclude = vec!["ESSAI ZONES".into()];
            assert!(!t.can_snap(h));
            unsafe { DestroyWindow(h) }.unwrap();
        });
    }
}
