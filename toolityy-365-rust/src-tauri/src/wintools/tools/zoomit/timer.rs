//! Break timer: a big countdown over the screen.

use super::super::super::overlay::{color, rect};
use super::super::super::screen::Shot;
use super::super::super::session::{self, Scene, Screen};
use super::board::color_of;
use serde_json::Value;
use std::time::{Duration, Instant};
use windows::core::{w, HSTRING};
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Direct2D::*;
use windows::Win32::Media::Audio::*;
use windows::Win32::System::Power::*;
use windows::Win32::System::Shutdown::LockWorkStation;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::*;

pub fn run(o: Value) -> Result<(), String> {
    let back = match o["back"].as_str() {
        Some("white") => Back::White,
        Some("desktop") => Back::Desktop,
        Some("image") => Back::Image(read_image(o["image"].as_str().unwrap_or(""))?),
        _ => Back::Black,
    };
    let screens = Screen::grab(o["allScreens"].as_bool().unwrap_or(false))?;
    let (x, y) = session::cursor();
    let main = screens.iter().position(|s| s.contains(x, y)).unwrap_or(0);
    let minutes = o["minutes"].as_u64().unwrap_or(10).clamp(1, 99) as i64;
    unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED) };
    session::play(Break {
        screens,
        main,
        clock: Clock::new(minutes * 60),
        back,
        ink: session::hex(o["color"].as_str().unwrap_or("")).unwrap_or((255, 0, 0)),
        place: o["place"].as_u64().unwrap_or(4).min(8) as usize,
        fade: o["opacity"].as_f64().unwrap_or(100.0).clamp(10.0, 100.0) as f32 / 100.0,
        stretch: o["stretch"].as_bool().unwrap_or(false),
        expired: o["expired"].as_bool().unwrap_or(true),
        sound: o["sound"].as_bool().unwrap_or(false).then(|| o["soundFile"].as_str().unwrap_or("").to_string()),
        lock: o["lock"].as_bool().unwrap_or(false),
        rang: false,
        shown: None,
    });
    unsafe { SetThreadExecutionState(ES_CONTINUOUS) };
    Ok(())
}

fn read_image(path: &str) -> Result<Shot, String> {
    let img = image::ImageReader::open(path).and_then(|r| r.with_guessed_format()).map_err(|_| "L’image de fond du minuteur est introuvable.")?;
    let img = img.decode().map_err(|_| "L’image de fond du minuteur n’est pas lisible.")?;
    // Larger than any screen brings nothing.
    let img = if img.width().max(img.height()) > 4096 { img.thumbnail(4096, 4096) } else { img };
    let mut px = img.to_rgba8();
    let (w, h) = px.dimensions();
    for p in px.pixels_mut() {
        let a = p.0[3] as u32;
        let k = |v: u8| (v as u32 * a / 255) as u8;
        p.0 = [k(p.0[2]), k(p.0[1]), k(p.0[0]), 255];
    }
    Ok(Shot { w: w as i32, h: h as i32, bgra: px.into_raw() })
}

enum Back {
    Black,
    White,
    Desktop,
    Image(Shot),
}

/// Seconds left; negative once the time is over.
struct Clock {
    end: Instant,
    /// Kept apart: an Instant cannot go before the start of the PC.
    late: Duration,
}

impl Clock {
    fn new(seconds: i64) -> Clock {
        Clock { end: Instant::now() + Duration::from_secs(seconds.max(0) as u64), late: Duration::ZERO }
    }

    fn left(&self, now: Instant) -> i64 {
        match self.end.checked_duration_since(now) {
            Some(d) if !d.is_zero() => (d.as_millis() as i64 + 999) / 1000,
            _ => -((now.duration_since(self.end) + self.late).as_secs() as i64),
        }
    }

    /// Adds seconds, on whole steps; never below zero.
    fn add(&mut self, seconds: i64, now: Instant) {
        let step = seconds.abs().max(1);
        let left = self.left(now).max(0);
        // 3:47 plus a minute is 4:00 for steps of a minute, like a kitchen timer.
        let next = if seconds > 0 { (left / step + 1) * step } else { ((left + step - 1) / step - 1).max(0) * step };
        self.end = now + Duration::from_secs(next.min(99 * 60 + 59) as u64);
        self.late = Duration::ZERO;
    }
}

fn clock_text(s: i64) -> String {
    format!("{}:{:02}", s.abs() / 60, s.abs() % 60)
}

struct Break {
    screens: Vec<Screen>,
    main: usize,
    clock: Clock,
    back: Back,
    ink: (u8, u8, u8),
    /// 0 to 8: left to right, top to bottom.
    place: usize,
    fade: f32,
    stretch: bool,
    expired: bool,
    /// Sound at the end; empty: the Windows one.
    sound: Option<String>,
    lock: bool,
    rang: bool,
    shown: Option<i64>,
}

impl Break {
    fn ring(&mut self) {
        self.rang = true;
        unsafe {
            if let Some(f) = &self.sound {
                let own = !f.is_empty() && PlaySoundW(&HSTRING::from(f.as_str()), None, SND_FILENAME | SND_ASYNC | SND_NODEFAULT).as_bool();
                if !own {
                    let _ = PlaySoundW(w!("SystemExclamation"), None, SND_ALIAS | SND_ASYNC);
                }
            }
            if self.lock {
                let _ = LockWorkStation();
                session::quit();
            }
        }
    }

    fn all(&mut self) {
        (0..self.screens.len()).for_each(|i| self.draw(i));
    }
}

impl Scene for Break {
    fn screens(&self) -> &[Screen] {
        &self.screens
    }

    fn take_screens(&mut self) -> Vec<Screen> {
        std::mem::take(&mut self.screens)
    }

    fn tick(&self) -> u32 {
        200
    }

    /// One can look something up during the break: the timer waits behind.
    fn stays(&self) -> bool {
        true
    }

    fn draw(&mut self, i: usize) {
        let s = &self.screens[i];
        let (w, h) = (s.mon.w as f32, s.mon.h as f32);
        let left = self.clock.left(Instant::now());
        self.shown = Some(left);
        let r = s.win.draw(|c| {
            let all = rect(0.0, 0.0, w, h);
            // Never fully transparent: the clicks must arrive here.
            let base = |v: f32| c.fill(all, 0.0, color(v, v, v, self.fade));
            match &self.back {
                Back::White => base(1.0)?,
                Back::Black => base(0.0)?,
                Back::Desktop => {
                    c.fill(all, 0.0, color(0.0, 0.0, 0.0, 1.0))?;
                    unsafe { c.target.DrawBitmap(s.picture(c)?, Some(&all), 0.3, D2D1_BITMAP_INTERPOLATION_MODE_NEAREST_NEIGHBOR, None) };
                }
                Back::Image(p) => {
                    base(0.0)?;
                    let (pw, ph) = (p.w as f32, p.h as f32);
                    let k = if self.stretch { (w / pw).max(h / ph) } else { (w / pw).min(h / ph).min(1.0) };
                    let to = rect((w - pw * k) / 2.0, (h - ph * k) / 2.0, pw * k, ph * k);
                    unsafe { c.target.DrawBitmap(&session::bitmap(c, p)?, Some(&to), self.fade, D2D1_BITMAP_INTERPOLATION_MODE_LINEAR, None) };
                }
            }
            if i != self.main {
                return Ok(());
            }
            let big = h / 5.0;
            let (text, small) = (clock_text(left.max(0)), big / 4.0);
            let late = (left < 0 && self.expired).then(|| format!("terminé depuis {}", clock_text(left)));
            let (tw, th) = c.measure(&text, big, true)?;
            let lw = match &late { Some(l) => c.measure(l, small, false)?.0, None => 0.0 };
            let (bw, bh) = (tw.max(lw) + 8.0, th + if late.is_some() { small * 1.4 } else { 0.0 });
            let gap = h / 20.0;
            let x = [gap, (w - bw) / 2.0, w - bw - gap][self.place % 3];
            let y = [gap, (h - bh) / 2.0, h - bh - gap][self.place / 3];
            c.label(&text, rect(x, y, bw, th), big, true, true, session::tint(self.ink, 1.0))?;
            if let Some(l) = late {
                c.label(&l, rect(x, y + th, bw, small * 1.4), small, false, true, session::tint(self.ink, 1.0))?;
            }
            Ok(())
        });
        if r.is_err() {
            session::quit();
        }
    }

    fn on(&mut self, _: usize, msg: u32, wp: WPARAM, _: LPARAM) -> Option<LRESULT> {
        let now = Instant::now();
        match msg {
            WM_TIMER => {
                let left = self.clock.left(now);
                if left <= 0 && !self.rang {
                    self.ring();
                }
                if self.shown != Some(left) {
                    let m = self.main;
                    self.draw(m);
                }
            }
            WM_MOUSEWHEEL => {
                self.clock.add(session::wheel(wp).signum() as i64 * 60, now);
                self.rang = false;
                self.all();
            }
            WM_KEYDOWN => {
                match VIRTUAL_KEY(wp.0 as u16) {
                    k @ (VK_UP | VK_DOWN | VK_LEFT | VK_RIGHT) => {
                        self.clock.add(match k { VK_UP => 60, VK_DOWN => -60, VK_RIGHT => 10, _ => -10 }, now);
                        self.rang = false;
                    }
                    k => match (k.0 as u8, unsafe { GetKeyState(VK_CONTROL.0 as i32) < 0 }) {
                        (b'K', true) => self.back = Back::Black,
                        (b'W', true) => self.back = Back::White,
                        (c, _) => self.ink = color_of(c)?,
                    },
                }
                self.all();
            }
            // In front only while it is used.
            WM_ACTIVATEAPP => {
                let place = if wp.0 == 0 { HWND_NOTOPMOST } else { HWND_TOPMOST };
                for s in &self.screens {
                    unsafe { let _ = SetWindowPos(s.win.hwnd, Some(place), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE); }
                }
            }
            _ => return None,
        }
        Some(LRESULT(0))
    }
}

/// Used by the settings page: is this picture usable?
pub fn check_image(path: &str) -> Result<(), String> {
    read_image(path).map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::super::super::super::session::tests::*;
    use super::*;

    #[test]
    fn counts_down_then_counts_the_delay() {
        let c = Clock::new(600);
        let t = c.end;
        let at = |s: u64| t - Duration::from_secs(s);
        assert_eq!((c.left(at(600)), c.left(at(1)), c.left(t)), (600, 1, 0));
        assert_eq!(c.left(t + Duration::from_secs(12)), -12);
        assert_eq!((clock_text(600), clock_text(9), clock_text(-72)), ("10:00".into(), "0:09".into(), "1:12".into()));
    }

    #[test]
    fn keys_change_the_time_by_whole_steps() {
        let mut c = Clock::new(227);
        let now = c.end - Duration::from_secs(227);
        c.add(60, now);
        assert_eq!(c.left(now), 240);
        c.add(-60, now);
        assert_eq!(c.left(now), 180);
        c.add(-10, now);
        assert_eq!(c.left(now), 170);
        for _ in 0..5 { c.add(-60, now); }
        assert_eq!(c.left(now), 0);
        c.add(10, now);
        assert_eq!(c.left(now), 10);
    }

    #[test]
    fn shows_the_time_and_reacts_to_keys() {
        hidden_desktop(|| {
            let s = Screen::new(monitor(400, 200), blank(400, 200)).unwrap();
            let mut b = Break { screens: vec![s], main: 0, clock: Clock::new(60), back: Back::Black, ink: (255, 0, 0), place: 8, fade: 1.0, stretch: false, expired: true, sound: None, lock: false, rang: false, shown: None };
            b.draw(0);
            let red = |b: &Break| {
                let p = b.screens[0].win.pixels();
                let at: Vec<usize> = (0..400 * 200).filter(|i| p[i * 4 + 2] > 200 && p[i * 4 + 1] < 50).collect();
                (at.len(), at.iter().map(|i| i % 400).min().unwrap_or(0))
            };
            let (n, left) = red(&b);
            assert!(n > 100 && left > 200, "bottom right");
            b.on(0, WM_KEYDOWN, WPARAM(b'G' as usize), LPARAM(0));
            assert_eq!((b.ink, red(&b).0), ((0, 255, 0), 0));
            assert!(b.on(0, WM_KEYDOWN, WPARAM(VK_ESCAPE.0 as usize), LPARAM(0)).is_none());
        });
    }

    #[test]
    fn a_missing_picture_is_explained() {
        assert!(check_image("Z:\\rien.png").unwrap_err().contains("introuvable"));
    }
}
