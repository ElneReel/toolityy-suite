//! Keeps chosen windows above the others, with a coloured border. After PowerToys AlwaysOnTop (MIT).

use super::super::engine::Tool;
use super::super::overlay::{Canvas, Overlay};
use super::super::{screen, win};
use serde_json::Value;
use std::time::{Duration, Instant};
use windows::core::{w, HSTRING, PCWSTR};
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Direct2D::Common::{D2D1_COLOR_F, D2D_RECT_F};
use windows::Win32::Media::Audio::{PlaySoundW, SND_ASYNC, SND_FILENAME, SND_NODEFAULT};
use windows::Win32::UI::WindowsAndMessaging::*;

/// Left on a pinned window, so that a next start can free it after a crash.
const MARK: PCWSTR = w!("ToolityySuitePinned");
const KEEP: SET_WINDOW_POS_FLAGS = SET_WINDOW_POS_FLAGS(SWP_NOMOVE.0 | SWP_NOSIZE.0 | SWP_NOACTIVATE.0);

// ---- border: four thin windows, light even around a very big one ----

/// Top, bottom, left, right: x, y, w, h. The corners belong to the first two.
fn strips(r: RECT, thick: i32, radius: i32) -> [(i32, i32, i32, i32); 4] {
    let (l, t) = (r.left - thick, r.top - thick);
    let (w, h) = (r.right - r.left + thick * 2, r.bottom - r.top + thick * 2);
    let e = (thick + radius).min(h / 2).max(1);
    [(l, t, w, e), (l, t + h - e, w, e), (l, t + e, thick, h - e * 2), (l + w - thick, t + e, thick, h - e * 2)]
}

pub struct Border { parts: Vec<Overlay>, rect: RECT, look: (i32, i32), shown: bool }

impl Border {
    pub fn new() -> windows::core::Result<Border> {
        let parts = (0..4).map(|_| Overlay::new(0, 0, 1, 1, false)).collect::<windows::core::Result<_>>()?;
        Ok(Border { parts, rect: RECT::default(), look: (0, 0), shown: false })
    }

    /// Around this rectangle, just behind the window when it is given.
    pub fn around(&mut self, r: RECT, thick: i32, radius: i32, c: D2D1_COLOR_F, behind: Option<HWND>) {
        if (r, (thick, radius)) != (self.rect, self.look) {
            let resized = (r.right - r.left, r.bottom - r.top, thick, radius) != (self.rect.right - self.rect.left, self.rect.bottom - self.rect.top, self.look.0, self.look.1);
            (self.rect, self.look) = (r, (thick, radius));
            for (o, s) in self.parts.iter_mut().zip(strips(r, thick, radius)) {
                let _ = o.place(s.0, s.1, s.2, s.3);
                if resized {
                    let _ = o.draw(|cv| line(cv, r, thick, radius, c, (s.0, s.1)));
                }
            }
        }
        if let Some(h) = behind {
            unsafe {
                if GetWindow(h, GW_HWNDNEXT).ok() != Some(self.parts[3].hwnd) {
                    for o in &self.parts {
                        let _ = SetWindowPos(o.hwnd, Some(h), 0, 0, 0, 0, KEEP);
                    }
                }
            }
        }
        self.show(true);
    }

    pub fn show(&mut self, on: bool) {
        if self.shown != on {
            self.shown = on;
            self.parts.iter().for_each(|o| o.show(on));
        }
    }
}

/// The whole border, seen from the corner `from` of one strip.
fn line(c: &Canvas, r: RECT, thick: i32, radius: i32, col: D2D1_COLOR_F, from: (i32, i32)) -> windows::core::Result<()> {
    let h = thick as f32 / 2.0;
    let q = D2D_RECT_F { left: (r.left - from.0) as f32 - h, top: (r.top - from.1) as f32 - h, right: (r.right - from.0) as f32 + h, bottom: (r.bottom - from.1) as f32 + h };
    if radius == 0 {
        // Direct2D rounds the outside of a "rounded" frame even without a radius.
        unsafe { c.target.DrawRectangle(&q, &c.brush(col)?, thick as f32, None) };
        return Ok(());
    }
    c.frame(q, radius as f32 + h, thick as f32, col)
}

pub fn is_windows_11() -> bool {
    use std::sync::OnceLock;
    static YES: OnceLock<bool> = OnceLock::new();
    *YES.get_or_init(|| {
        winreg::RegKey::predef(winreg::enums::HKEY_LOCAL_MACHINE)
            .open_subkey("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion")
            .and_then(|k| k.get_value::<String, _>("CurrentBuildNumber"))
            .ok().and_then(|b| b.parse::<u32>().ok()).map(|b| b >= 22_000).unwrap_or(false)
    })
}

// ---- transparency ----

/// How the window was before: kept in the mark too.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Before { layered: bool, alpha: u8, flags: u8 }

impl Before {
    fn pack(self) -> usize { 1 | (self.layered as usize) << 1 | (self.alpha as usize) << 8 | (self.flags as usize) << 16 }
    fn unpack(v: usize) -> Before { Before { layered: v >> 1 & 1 == 1, alpha: (v >> 8) as u8, flags: (v >> 16) as u8 } }
}

pub fn read_before(h: HWND) -> Option<Before> {
    if !win::style(h).1.contains(WS_EX_LAYERED) {
        return Some(Before { layered: false, alpha: 255, flags: 0 });
    }
    let (mut a, mut f) = (255u8, LAYERED_WINDOW_ATTRIBUTES_FLAGS(0));
    // Fails for the windows that draw their own transparency: those are left alone.
    unsafe { GetLayeredWindowAttributes(h, None, Some(&mut a), Some(&mut f)) }.ok()?;
    Some(Before { layered: true, alpha: if f.contains(LWA_ALPHA) { a } else { 255 }, flags: f.0 as u8 })
}

fn color_key(h: HWND) -> COLORREF {
    let mut k = COLORREF(0);
    unsafe { let _ = GetLayeredWindowAttributes(h, Some(&mut k), None, None); }
    k
}

pub fn set_opacity(h: HWND, percent: i32, b: Before) -> bool {
    unsafe {
        if !win::style(h).1.contains(WS_EX_LAYERED) {
            SetWindowLongPtrW(h, GWL_EXSTYLE, (win::style(h).1 | WS_EX_LAYERED).0 as isize);
        }
        SetLayeredWindowAttributes(h, color_key(h), (255 * percent / 100) as u8, LAYERED_WINDOW_ATTRIBUTES_FLAGS(b.flags as u32) | LWA_ALPHA).is_ok()
    }
}

pub fn restore_opacity(h: HWND, b: Before) {
    unsafe {
        if b.layered {
            let _ = SetLayeredWindowAttributes(h, color_key(h), b.alpha, LAYERED_WINDOW_ATTRIBUTES_FLAGS(b.flags as u32));
        } else if win::style(h).1.contains(WS_EX_LAYERED) {
            let _ = SetLayeredWindowAttributes(h, COLORREF(0), 255, LWA_ALPHA);
            SetWindowLongPtrW(h, GWL_EXSTYLE, (win::style(h).1 & !WS_EX_LAYERED).0 as isize);
        }
    }
}

fn next_opacity(now: i32, more: bool) -> i32 {
    (now + if more { 10 } else { -10 }).clamp(20, 100)
}

// ---- pinned windows ----

struct Opts { frame: bool, thick: i32, color: D2D1_COLOR_F, sound: bool, game: bool, round: bool, exclude: Vec<String> }

struct Pin { h: HWND, border: Option<Border>, opacity: i32, before: Option<Before>, moved: Instant, last: RECT }

struct AlwaysOnTop { o: Opts, pins: Vec<Pin> }

fn topmost(h: HWND) -> bool { win::style(h).1.contains(WS_EX_TOPMOST) }

fn set_topmost(h: HWND, on: bool) -> bool {
    unsafe {
        // A blocked window would block us too.
        if IsHungAppWindow(h).as_bool() {
            let _ = SetWindowPos(h, Some(if on { HWND_TOPMOST } else { HWND_NOTOPMOST }), 0, 0, 0, 0, KEEP | SWP_ASYNCWINDOWPOS);
            return true;
        }
        SetWindowPos(h, Some(if on { HWND_TOPMOST } else { HWND_NOTOPMOST }), 0, 0, 0, 0, KEEP).is_ok() && topmost(h) == on
    }
}

fn free(h: HWND, before: Option<Before>) {
    unsafe {
        if !IsWindow(Some(h)).as_bool() { return; }
        if let Some(b) = before { restore_opacity(h, b); }
        set_topmost(h, false);
        let _ = RemovePropW(h, MARK);
    }
}

fn play(file: &str) {
    let dir = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
    unsafe { let _ = PlaySoundW(&HSTRING::from(format!("{dir}\\Media\\{file}")), None, SND_FILENAME | SND_ASYNC | SND_NODEFAULT); }
}

impl AlwaysOnTop {
    fn sound(&self, file: &str) { if self.o.sound { play(file) } }

    fn unpin(&mut self, h: HWND) {
        if let Some(i) = self.pins.iter().position(|p| p.h == h) {
            let p = self.pins.remove(i);
            free(h, p.before);
        } else {
            free(h, None);
        }
    }

    fn toggle(&mut self) {
        let h = unsafe { GetAncestor(GetForegroundWindow(), GA_ROOT) };
        if h.is_invalid() || (self.o.game && win::game_mode()) { return; }
        if win::is_system_window(h) { return win::toast("Cliquez d’abord sur la fenêtre à épingler."); }
        if win::protected(h) { return win::toast(win::PROTECTED); }
        if self.pins.iter().any(|p| p.h == h) || topmost(h) {
            self.unpin(h);
            return self.sound("Speech Sleep.wav");
        }
        if win::excluded(h, &self.o.exclude) { return win::toast("Cette application est dans vos exceptions."); }
        if !set_topmost(h, true) { return win::toast("Cette fenêtre refuse de rester devant."); }
        unsafe { let _ = SetPropW(h, MARK, Some(HANDLE(1 as *mut _))); }
        self.pins.push(Pin { h, border: None, opacity: 100, before: None, moved: Instant::now(), last: RECT::default() });
        self.sound("Speech On.wav");
        self.follow();
    }

    fn opacity(&mut self, more: bool) {
        let h = unsafe { GetAncestor(GetForegroundWindow(), GA_ROOT) };
        let Some(p) = self.pins.iter_mut().find(|p| p.h == h) else { return win::toast("Épinglez d’abord cette fenêtre.") };
        let next = next_opacity(p.opacity, more);
        if next == p.opacity { return; }
        let Some(b) = p.before.or_else(|| read_before(h)) else { return win::toast("Cette fenêtre ne peut pas devenir transparente.") };
        unsafe { let _ = SetPropW(h, MARK, Some(HANDLE(b.pack() as *mut _))); }
        p.before = Some(b);
        if next == 100 { restore_opacity(h, b) } else if !set_opacity(h, next, b) { return win::toast("Cette fenêtre ne peut pas devenir transparente."); }
        p.opacity = next;
        self.sound(if more { "Windows Hardware Insert.wav" } else { "Windows Hardware Remove.wav" });
    }

    /// Borders follow their windows; closed windows are forgotten.
    fn follow(&mut self) {
        self.pins.retain(|p| unsafe { IsWindow(Some(p.h)) }.as_bool());
        for p in &mut self.pins {
            if !topmost(p.h) { set_topmost(p.h, true); }
            if !self.o.frame { p.border = None; continue; }
            let visible = unsafe { IsWindowVisible(p.h).as_bool() && !IsIconic(p.h).as_bool() } && !win::cloaked(p.h);
            let Some(r) = win::frame_rect(p.h).filter(|_| visible) else {
                if let Some(b) = &mut p.border { b.show(false); }
                continue;
            };
            if r != p.last { (p.last, p.moved) = (r, Instant::now()); }
            if p.border.is_none() { p.border = Border::new().ok(); }
            let k = screen::monitor_at((r.left + r.right) / 2, (r.top + r.bottom) / 2).map(|m| m.scale).unwrap_or(1.0);
            let round = if self.o.round && is_windows_11() && !win::is_maximized(p.h) { (8.0 * k) as i32 } else { 0 };
            if let Some(b) = &mut p.border {
                b.around(r, ((self.o.thick as f64 * k).round() as i32).max(1), round, self.o.color, Some(p.h));
            }
        }
    }
}

impl Tool for AlwaysOnTop {
    fn on_hotkey(&mut self, a: &str) {
        match a { "more" => self.opacity(true), "less" => self.opacity(false), _ => self.toggle() }
    }

    /// Faster while a window is moving.
    fn timer_ms(&self) -> u32 {
        if self.pins.is_empty() { 0 } else if self.o.frame && self.pins.iter().any(|p| p.moved.elapsed() < Duration::from_millis(600)) { 15 } else { 100 }
    }
    fn on_timer(&mut self) { self.follow() }

    fn on_opts(&mut self, o: &Value) -> bool {
        self.o = read(o);
        for h in self.pins.iter().map(|p| p.h).filter(|h| win::excluded(*h, &self.o.exclude)).collect::<Vec<_>>() {
            self.unpin(h);
        }
        self.pins.iter_mut().for_each(|p| p.border = None);
        self.follow();
        true
    }
}

impl Drop for AlwaysOnTop {
    fn drop(&mut self) {
        for p in self.pins.drain(..) { free(p.h, p.before); }
    }
}

fn read(o: &Value) -> Opts {
    let c = if win::flag(o, "accent", true) { win::accent() } else { win::color_opt(o, "color", "#0099CC") };
    Opts {
        frame: win::flag(o, "frame", true),
        thick: win::num(o, "thickness", 4.0, 1.0, 30.0) as i32,
        color: win::alpha(c, win::num(o, "opacity", 100.0, 1.0, 100.0) as f32 / 100.0),
        sound: win::flag(o, "sound", true),
        game: win::flag(o, "notInGames", true),
        round: win::flag(o, "round", true),
        exclude: win::names(o, "exclude"),
    }
}

pub fn create(o: &Value) -> Option<Box<dyn Tool>> {
    // Windows still pinned by a run that ended badly.
    for h in win::top_windows() {
        let m = unsafe { GetPropW(h, MARK) }.0 as usize;
        if m != 0 { free(h, (m > 1).then(|| Before::unpack(m))); }
    }
    Some(Box::new(AlwaysOnTop { o: read(o), pins: vec![] }))
}

pub fn call(_app: &tauri::AppHandle, _method: &str, _args: Value) -> Result<Value, String> {
    Err("Demande inconnue.".into())
}

#[cfg(test)]
mod tests {
    use super::super::super::overlay::color;
    use super::*;

    #[test]
    fn strips_surround_the_window() {
        let r = RECT { left: -100, top: 50, right: 100, bottom: 250 };
        assert_eq!(strips(r, 4, 0), [(-104, 46, 208, 4), (-104, 250, 208, 4), (-104, 50, 4, 200), (100, 50, 4, 200)]);
        let s = strips(r, 4, 8);
        assert_eq!((s[0].3, s[1].1, s[2].3), (12, 242, 184));
    }

    #[test]
    fn the_border_is_continuous() {
        let r = RECT { left: 10, top: 10, right: 60, bottom: 50 };
        let c = color(1.0, 0.0, 0.0, 1.0);
        for (i, s) in strips(r, 4, 0).into_iter().enumerate() {
            let o = Overlay::new(0, 0, s.2, s.3, false).unwrap();
            o.draw(|cv| line(cv, r, 4, 0, c, (s.0, s.1))).unwrap();
            let bad: Vec<_> = o.pixels().chunks(4).enumerate().filter(|(_, p)| *p != [0, 0, 255, 255]).map(|(k, p)| (k as i32 % s.2, k as i32 / s.2, p.to_vec())).collect();
            assert!(bad.is_empty(), "strip {i}: {bad:?}");
        }
    }

    #[test]
    fn opacity_steps_and_mark() {
        assert_eq!((next_opacity(100, true), next_opacity(100, false), next_opacity(20, false)), (100, 90, 20));
        for b in [Before { layered: true, alpha: 200, flags: 2 }, Before { layered: false, alpha: 255, flags: 0 }] {
            assert_eq!(Before::unpack(b.pack()), b);
            assert!(b.pack() > 1);
        }
    }

    /// Window on a desktop that is never shown: pinned, made see-through, then given back as it was.
    #[test]
    fn a_window_gets_everything_back() {
        win::private_desktop(|| {
            let o = unsafe { CreateWindowExW(WINDOW_EX_STYLE(0), w!("STATIC"), w!("essai"), WS_OVERLAPPEDWINDOW, 0, 0, 50, 50, None, None, None, None) }.unwrap();
            let before = win::style(o).1;
            unsafe { let _ = ShowWindow(o, SW_SHOWNOACTIVATE); }
            assert!(set_topmost(o, true) && topmost(o));
            let b = read_before(o).unwrap();
            assert!(set_opacity(o, 50, b));
            let now = read_before(o).unwrap();
            assert!(now.layered && now.alpha == 127);
            unsafe { SetPropW(o, MARK, Some(HANDLE(b.pack() as *mut _))) }.unwrap();
            free(o, Some(b));
            assert_eq!(win::style(o).1, before);
            assert!(unsafe { GetPropW(o, MARK) }.is_invalid());
            unsafe { DestroyWindow(o) }.unwrap();
        });
    }
}