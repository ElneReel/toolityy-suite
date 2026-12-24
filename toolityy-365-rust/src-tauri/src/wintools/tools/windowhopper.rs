//! Goes from one window to the next inside the same application, with small previews.
//! After PowerToys AltWindowCycle (MIT).

use super::super::engine::{self, KeyEvent, Tool};
use super::super::overlay::{color, rect, Overlay};
use super::super::screen::{self, Shot};
use super::super::win;
use serde_json::Value;
use std::sync::Mutex;
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};
use windows::Win32::UI::Input::KeyboardAndMouse::VK_ESCAPE;
use windows::Win32::UI::WindowsAndMessaging::*;

const TILE: (f32, f32) = (300.0, 218.0);
const GAP: f32 = 18.0;
const PAD: f32 = 26.0;
const HEAD: f32 = 40.0;
const COLS: usize = 6;
const ROWS: usize = 3;

/// The next place in the circle.
fn step(now: usize, n: usize, back: bool) -> usize {
    if back { (now + n - 1) % n } else { (now + 1) % n }
}

/// Columns, rows, first window of the page that holds `sel`.
fn page(n: usize, sel: usize, room: (f32, f32), k: f32) -> (usize, usize, usize) {
    let fit = |size: f32, tile: f32| (((size / k - PAD * 2.0 + GAP) / (tile + GAP)) as usize).max(1);
    let cols = fit(room.0, TILE.0).min(COLS).min(n);
    let rows = fit(room.1, TILE.1).min(ROWS).min(n.div_ceil(cols));
    (cols, rows, sel / (cols * rows) * (cols * rows))
}

/// Windows of the application in front, the front one first.
fn same_app() -> Vec<HWND> {
    let front = unsafe { GetAncestor(GetForegroundWindow(), GA_ROOTOWNER) };
    let me = win::app_path(front);
    if front.is_invalid() || me.is_empty() { return vec![]; }
    let mut list: Vec<HWND> = win::top_windows().into_iter().filter(|h| {
        let ex = win::style(*h).1;
        let owned = unsafe { GetWindow(*h, GW_OWNER) }.map(|o| !o.is_invalid()).unwrap_or(false);
        win::is_app_window(*h) && (!owned || ex.contains(WS_EX_APPWINDOW)) && !win::title(*h).is_empty() && win::app_path(*h).eq_ignore_ascii_case(&me)
    }).collect();
    if let Some(i) = list.iter().position(|h| *h == front) {
        let f = list.remove(i);
        list.insert(0, f);
    }
    list
}

/// Copy of a window, reduced. Can wait for that window: never on the engine thread.
fn shot(h: HWND, w: i32, t: i32) -> Option<Shot> {
    unsafe {
        if IsIconic(h).as_bool() || IsHungAppWindow(h).as_bool() { return None; }
        let r = win::window_rect(h)?;
        let (ww, hh) = (r.right - r.left, r.bottom - r.top);
        if ww <= 0 || hh <= 0 || ww > 16_000 || hh > 16_000 { return None; }
        let k = (w as f32 / ww as f32).min(t as f32 / hh as f32).min(1.0);
        let (sw, sh) = (((ww as f32 * k) as i32).max(1), ((hh as f32 * k) as i32).max(1));
        let dc = GetDC(None);
        let (a, b) = (CreateCompatibleDC(Some(dc)), CreateCompatibleDC(Some(dc)));
        let big = CreateCompatibleBitmap(dc, ww, hh);
        let mut info = BITMAPINFO::default();
        info.bmiHeader = BITMAPINFOHEADER { biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32, biWidth: sw, biHeight: -sh, biPlanes: 1, biBitCount: 32, biCompression: BI_RGB.0, ..Default::default() };
        let mut bits = std::ptr::null_mut();
        let small = CreateDIBSection(Some(b), &info, DIB_RGB_COLORS, &mut bits, None, 0);
        let mut out = None;
        if let Ok(small) = small {
            let (oa, ob) = (SelectObject(a, big.into()), SelectObject(b, small.into()));
            // 2: also what is drawn by the graphics card.
            if PrintWindow(h, a, PRINT_WINDOW_FLAGS(2)).as_bool() {
                SetStretchBltMode(b, HALFTONE);
                if StretchBlt(b, 0, 0, sw, sh, Some(a), 0, 0, ww, hh, SRCCOPY).as_bool() {
                    let _ = GdiFlush();
                    let mut bgra = std::slice::from_raw_parts(bits as *const u8, (sw * sh * 4) as usize).to_vec();
                    bgra.iter_mut().skip(3).step_by(4).for_each(|x| *x = 255);
                    out = Some(Shot { w: sw, h: sh, bgra });
                }
            }
            SelectObject(a, oa);
            SelectObject(b, ob);
            let _ = DeleteObject(small.into());
        }
        let _ = DeleteObject(big.into());
        let _ = DeleteDC(a);
        let _ = DeleteDC(b);
        ReleaseDC(None, dc);
        out
    }
}

/// Finished previews: session, place in the list, picture.
static SHOTS: Mutex<Vec<(u32, usize, Shot)>> = Mutex::new(Vec::new());

struct Session { id: u32, list: Vec<HWND>, names: Vec<String>, sel: usize, held: Vec<u16>, win: Option<Overlay>, pics: Vec<Option<Shot>>, mon: screen::Monitor }

struct Hopper { previews: bool, game: bool, exclude: Vec<String>, next_id: u32, s: Option<Session> }

fn paint(o: &Overlay, s: &Session, grid: (usize, usize, usize), k: f32) -> windows::core::Result<()> {
    let (cols, rows, first) = grid;
    let (w, h) = (o.size().0 as f32, o.size().1 as f32);
    o.draw(|c| {
        c.fill(rect(0.0, 0.0, w, h), 14.0 * k, color(0.11, 0.12, 0.15, 0.97))?;
        for (n, i) in (first..s.list.len().min(first + cols * rows)).enumerate() {
            let (x, y) = ((PAD + (n % cols) as f32 * (TILE.0 + GAP)) * k, (PAD + (n / cols) as f32 * (TILE.1 + GAP)) * k);
            let (tw, th) = (TILE.0 * k, TILE.1 * k);
            c.fill(rect(x, y, tw, th), 10.0 * k, color(0.2, 0.21, 0.26, 1.0))?;
            if i == s.sel {
                c.frame(rect(x, y, tw, th), 10.0 * k, 4.0 * k, color(0.25, 0.62, 1.0, 1.0))?;
            }
            let mut name: String = s.names[i].chars().take(38).collect();
            if name.len() < s.names[i].len() { name.push('…'); }
            c.label(&name, rect(x + 12.0 * k, y + 10.0 * k, tw - 24.0 * k, HEAD * k - 10.0 * k), 14.0 * k, i == s.sel, false, color(1.0, 1.0, 1.0, 1.0))?;
            let (bw, bh) = (tw - 20.0 * k, th - (HEAD + 10.0) * k);
            match &s.pics[i] {
                Some(p) => {
                    let z = (bw / p.w as f32).min(bh / p.h as f32);
                    let (pw, ph) = (p.w as f32 * z, p.h as f32 * z);
                    c.image(p, rect(x + (tw - pw) / 2.0, y + HEAD * k + (bh - ph) / 2.0, pw, ph), true)?;
                }
                None => c.label(if unsafe { IsIconic(s.list[i]) }.as_bool() { "Réduite" } else { "…" }, rect(x + 10.0 * k, y + HEAD * k, bw, bh), 14.0 * k, false, true, color(0.7, 0.72, 0.78, 1.0))?,
            }
        }
        Ok(())
    })
}

impl Hopper {
    fn go(&mut self, back: bool) {
        if let Some(s) = &mut self.s {
            s.sel = step(s.sel, s.list.len(), back);
            return self.refresh();
        }
        if (self.game && win::game_mode()) || win::excluded(unsafe { GetForegroundWindow() }, &self.exclude) { return; }
        let list = same_app();
        if list.len() < 2 { return; }
        let sel = step(0, list.len(), back);
        // Shift only turns the direction round: the other keys keep the list open.
        let held: Vec<u16> = [0x11, 0x12, 0x5B, 0x5C].into_iter().filter(|k| win::down(*k)).collect();
        if held.is_empty() || !self.previews {
            return win::activate(list[sel]);
        }
        let p = win::cursor();
        let Some(mon) = screen::monitor_at(p.x, p.y) else { return };
        self.next_id = self.next_id.wrapping_add(1);
        let (id, k) = (self.next_id, mon.scale as f32);
        SHOTS.lock().unwrap_or_else(|e| e.into_inner()).clear();
        let handles: Vec<isize> = list.iter().map(|h| h.0 as isize).collect();
        std::thread::spawn(move || {
            win::dpi_aware();
            for (i, h) in handles.into_iter().enumerate() {
                let Some(s) = shot(HWND(h as *mut _), ((TILE.0 - 20.0) * k) as i32, ((TILE.1 - HEAD - 10.0) * k) as i32) else { continue };
                SHOTS.lock().unwrap_or_else(|e| e.into_inner()).push((id, i, s));
                engine::post(Box::new(|e| if let Some(t) = e.active.get_mut("windowhopper") { t.on_hotkey("_shot") }));
            }
        });
        let names = list.iter().map(|h| win::title(*h)).collect();
        let pics = list.iter().map(|_| None).collect();
        self.s = Some(Session { id, list, names, sel, held, win: None, pics, mon });
        self.refresh();
    }

    fn refresh(&mut self) {
        let Some(s) = &mut self.s else { return };
        for (id, i, p) in SHOTS.lock().unwrap_or_else(|e| e.into_inner()).drain(..) {
            if id == s.id { s.pics[i] = Some(p); }
        }
        let k = s.mon.scale as f32;
        let (l, t, r, b) = s.mon.work;
        let g = page(s.list.len(), s.sel, ((r - l) as f32, (b - t) as f32), k);
        let w = ((PAD * 2.0 + g.0 as f32 * (TILE.0 + GAP) - GAP) * k) as i32;
        let h = ((PAD * 2.0 + g.1 as f32 * (TILE.1 + GAP) - GAP) * k) as i32;
        if s.win.is_none() {
            s.win = Overlay::new(l + (r - l - w) / 2, t + (b - t - h) / 2, w, h, false).ok();
        }
        if let Some(o) = &s.win {
            let _ = paint(o, s, g, k);
            o.show(true);
        }
    }
}

impl Tool for Hopper {
    fn on_hotkey(&mut self, a: &str) {
        match a { "_shot" => self.refresh(), "prev" => self.go(true), _ => self.go(false) }
    }

    fn wants_keyboard(&self) -> bool { self.s.is_some() }
    fn on_key(&mut self, e: &KeyEvent) -> bool {
        if self.s.is_none() || e.vk != VK_ESCAPE.0 { return false; }
        // Both parts of the key are kept: the list closes when it comes up.
        if !e.down { self.s = None; }
        true
    }

    fn timer_ms(&self) -> u32 { if self.s.is_some() { 25 } else { 0 } }
    fn on_timer(&mut self) {
        if self.s.as_ref().map(|s| !s.held.iter().any(|k| win::down(*k))).unwrap_or(false) {
            if let Some(s) = self.s.take() {
                drop(s.win);
                win::activate(s.list[s.sel]);
            }
        }
    }
}

pub fn create(o: &Value) -> Option<Box<dyn Tool>> {
    Some(Box::new(Hopper { previews: win::flag(o, "previews", true), game: win::flag(o, "notInGames", true), exclude: win::names(o, "exclude"), next_id: 0, s: None }))
}

pub fn call(_app: &tauri::AppHandle, _method: &str, _args: Value) -> Result<Value, String> {
    Err("Demande inconnue.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_turns_around() {
        assert_eq!((step(0, 3, false), step(2, 3, false), step(0, 3, true)), (1, 0, 2));
    }

    #[test]
    fn pages_follow_the_choice() {
        assert_eq!(page(2, 1, (1920.0, 1040.0), 1.0), (2, 1, 0));
        let (c, r, first) = page(40, 39, (1920.0, 1040.0), 1.0);
        assert!(c == 5 && r == 3 && first == 30);
        assert_eq!(page(9, 0, (300.0, 100.0), 2.0), (1, 1, 0));
    }

    #[test]
    fn the_list_is_drawn() {
        let mon = screen::Monitor { name: String::new(), x: 0, y: 0, w: 800, h: 600, work: (0, 0, 800, 600), scale: 1.0, primary: true };
        let s = Session { id: 1, list: vec![HWND::default(); 2], names: vec!["Un".into(), "Deux".repeat(30)], sel: 1, held: vec![], win: None, pics: vec![Some(Shot { w: 1, h: 1, bgra: vec![0, 0, 255, 255] }), None], mon };
        let o = Overlay::new(0, 0, 700, 280, false).unwrap();
        paint(&o, &s, (2, 1, 0), 1.0).unwrap();
        let p = o.pixels();
        let i = (((PAD + HEAD + 80.0) as usize) * 700 + (PAD + 150.0) as usize) * 4;
        assert_eq!(p[i..i + 4], [0, 0, 255, 255]);
    }
}
