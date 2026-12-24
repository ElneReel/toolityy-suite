//! Zoom, drawing, live zoom and break timer for presentations (behaviour of Sysinternals ZoomIt).

mod board;
mod ink;
mod timer;

use super::super::engine::{KeyEvent, Tool};
use super::super::session::{self, Screen, Slot};
use board::{offset, zoomed, Board, LEVELS};
use serde_json::Value;
use std::sync::Mutex;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::Magnification::*;

static SLOT: Slot = Mutex::new(None);

struct ZoomIt {
    opts: Value,
    live: Option<Live>,
    /// A key we swallowed: its release is swallowed too.
    eaten: Option<u16>,
}

pub fn create(opts: &Value) -> Option<Box<dyn Tool>> {
    Some(Box::new(ZoomIt { opts: opts.clone(), live: None, eaten: None }))
}

pub fn call(_app: &tauri::AppHandle, method: &str, args: Value) -> Result<Value, String> {
    match method {
        "checkImage" => timer::check_image(args["path"].as_str().unwrap_or("")).map(|_| Value::Null),
        _ => Err("Action inconnue.".into()),
    }
}

/// The whole Windows screen enlarged, still in use. Windows undoes it by itself if the program stops.
struct Live {
    level: f32,
    goal: f32,
    last: (i32, i32, f32),
}

impl Live {
    fn start(goal: f32, animate: bool) -> Option<Live> {
        unsafe { MagInitialize() }.as_bool().then(|| Live { level: if animate { 1.0 } else { goal }, goal, last: (0, 0, 0.0) })
    }

    fn step(&mut self) {
        if self.level != self.goal {
            let next = self.level * if self.goal > self.level { 1.08 } else { 1.0 / 1.08 };
            self.level = if (next - self.goal) * (self.level - self.goal) <= 0.0 { self.goal } else { next };
        }
        let (x, y) = session::cursor();
        if (x, y, self.level) != self.last {
            self.last = (x, y, self.level);
            let o = offset((x as f32, y as f32), self.level);
            unsafe { let _ = MagSetFullscreenTransform(self.level, o.0.round() as i32, o.1.round() as i32); }
        }
    }
}

impl Drop for Live {
    fn drop(&mut self) {
        unsafe {
            let _ = MagSetFullscreenTransform(1.0, 0, 0);
            let _ = MagUninitialize();
        }
    }
}

fn open(opts: Value, draw: bool, level: Option<f32>) {
    session::toggle(&SLOT, move || {
        let screen = Screen::grab(false)?.pop().ok_or("Aucun écran trouvé.")?;
        session::play(Board::new(screen, &opts, draw, level));
        Ok(())
    });
}

impl Tool for ZoomIt {
    fn on_hotkey(&mut self, action: &str) {
        let level = self.live.take().map(|l| l.goal);
        match action {
            "live" if level.is_none() => {
                session::stop(&SLOT);
                let goal = LEVELS[self.opts["level"].as_u64().unwrap_or(3).min(5) as usize];
                self.live = Live::start(goal, self.opts["animate"].as_bool().unwrap_or(true));
                if self.live.is_none() {
                    session::toast("Windows refuse d’agrandir l’écran. Fermez la Loupe si elle est ouverte.");
                }
            }
            "live" => {}
            "timer" => {
                let o = self.opts["timer"].clone();
                session::toggle(&SLOT, move || timer::run(o));
            }
            // From the live zoom, the drawing starts at the same size.
            _ => open(self.opts.clone(), action == "draw", level),
        }
    }

    fn wants_keyboard(&self) -> bool {
        self.live.is_some() || self.eaten.is_some()
    }

    fn on_key(&mut self, e: &KeyEvent) -> bool {
        if !e.down {
            return self.eaten.take_if(|k| *k == e.vk).is_some();
        }
        let Some(l) = &mut self.live else { return false };
        let ctrl = unsafe { GetAsyncKeyState(VK_CONTROL.0 as i32) < 0 };
        match VIRTUAL_KEY(e.vk) {
            VK_ESCAPE => self.live = None,
            k @ (VK_UP | VK_DOWN) if ctrl => {
                l.goal = zoomed(l.goal, if k == VK_UP { 1 } else { -1 });
            }
            _ => return false,
        }
        self.eaten = Some(e.vk);
        true
    }

    fn timer_ms(&self) -> u32 {
        if self.live.is_some() { 15 } else { 0 }
    }

    fn on_timer(&mut self) {
        if let Some(l) = &mut self.live {
            l.step();
        }
    }

    fn on_opts(&mut self, opts: &Value) -> bool {
        self.opts = opts.clone();
        true
    }
}

impl Drop for ZoomIt {
    fn drop(&mut self) {
        session::stop(&SLOT);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Without the live zoom, the tool asks for no hook and no timer.
    #[test]
    fn costs_nothing_at_rest() {
        let mut t = ZoomIt { opts: Value::Null, live: None, eaten: None };
        assert!(!t.wants_keyboard() && !t.wants_mouse() && t.timer_ms() == 0);
        let e = |vk: VIRTUAL_KEY, down| KeyEvent { vk: vk.0, scan: 0, extended: false, down, injected: false, time: 0 };
        assert!(!t.on_key(&e(VK_ESCAPE, true)));
        t.eaten = Some(VK_ESCAPE.0);
        assert!(!t.on_key(&e(VK_UP, false)) && t.on_key(&e(VK_ESCAPE, false)) && !t.wants_keyboard());
    }
}
