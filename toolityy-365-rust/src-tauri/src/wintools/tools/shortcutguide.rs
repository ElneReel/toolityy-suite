//! Shortcut guide: opens a searchable window, by shortcut or by holding the Windows key.

use super::super::engine::{self, KeyEvent, Tool};
use super::super::session;
use serde_json::Value;
use windows::Win32::UI::Input::KeyboardAndMouse::{VK_LWIN, VK_RWIN};

/// Unused key: Windows then no longer sees a lone press of the Windows key, so Start stays closed.
const DUMMY: u16 = 0xE8;

struct Guide {
    hold: bool,
    delay: u32,
    /// The Windows key is down.
    down: bool,
    /// Down alone, not long enough yet.
    waiting: bool,
}

pub fn create(opts: &Value) -> Option<Box<dyn Tool>> {
    Some(Box::new(Guide::new(opts)))
}

pub fn call(_app: &tauri::AppHandle, _method: &str, _args: Value) -> Result<Value, String> {
    Err("Action inconnue.".into())
}

impl Guide {
    fn new(o: &Value) -> Guide {
        Guide { hold: o["hold"].as_bool().unwrap_or(false), delay: o["delay"].as_u64().unwrap_or(900).clamp(300, 5000) as u32, down: false, waiting: false }
    }
}

fn show(toggle: bool) {
    std::thread::spawn(move || {
        use tauri::Manager;
        let old = engine::app().and_then(|a| a.get_webview_window("wt_shortcutguide"));
        match old {
            Some(w) if toggle => { let _ = w.destroy(); }
            _ => session::panel("shortcutguide", "Guide des raccourcis", (1000.0, 680.0), true),
        }
    });
}

impl Tool for Guide {
    fn on_hotkey(&mut self, _: &str) {
        self.waiting = false;
        show(true);
    }

    fn wants_keyboard(&self) -> bool {
        self.hold
    }

    fn on_key(&mut self, e: &KeyEvent) -> bool {
        if e.vk == VK_LWIN.0 || e.vk == VK_RWIN.0 {
            if e.down && !self.down {
                self.waiting = true;
            } else if !e.down {
                self.waiting = false;
            }
            self.down = e.down;
        } else if e.down {
            self.waiting = false; // a normal shortcut
        }
        false
    }

    fn timer_ms(&self) -> u32 {
        if self.waiting { self.delay } else { 0 }
    }

    fn on_timer(&mut self) {
        if std::mem::take(&mut self.waiting) {
            engine::send_keys(&[(DUMMY, true), (DUMMY, false)]);
            show(false);
        }
    }

    fn on_opts(&mut self, o: &Value) -> bool {
        *self = Guide::new(o);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_a_lone_and_long_press_counts() {
        let e = |vk: u16, down| KeyEvent { vk, scan: 0, extended: false, down, injected: false, time: 0 };
        let mut g = Guide::new(&json!({ "hold": true, "delay": 10 }));
        assert!(g.wants_keyboard() && g.timer_ms() == 0);
        assert!(!g.on_key(&e(VK_LWIN.0, true)));
        assert_eq!(g.timer_ms(), 300);
        g.on_key(&e(b'E' as u16, true)); // Win+E
        g.on_key(&e(b'E' as u16, false));
        g.on_key(&e(VK_LWIN.0, true)); // the key repeats while it is held
        assert_eq!(g.timer_ms(), 0);
        g.on_key(&e(VK_LWIN.0, false));
        g.on_key(&e(VK_RWIN.0, true));
        assert!(g.waiting);
        g.on_key(&e(VK_RWIN.0, false)); // short press
        assert!(!g.waiting);
        assert!(!Guide::new(&Value::Null).wants_keyboard());
    }
}
