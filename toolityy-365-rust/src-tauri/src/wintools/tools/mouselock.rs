//! Click lock: a button held long enough stays down until the next click.
//! After PowerToys MouseButtonLock (MIT).

use super::super::engine::{self, MouseEvent, Tool};
use super::super::win::{self, Button};
use serde_json::Value;
use std::time::Instant;
use windows::Win32::Foundation::POINT;
use windows::Win32::UI::Input::KeyboardAndMouse::VK_ESCAPE;

const BUTTONS: [Button; 3] = [Button::Left, Button::Right, Button::Middle];
const VERIFY_MS: u32 = 50;

#[derive(Default, Clone, Copy)]
struct State {
    /// Real press in progress: when, where.
    press: Option<(u64, i32, i32)>,
    locked: bool,
    swallow_up: bool,
    moved: bool,
}

#[derive(Clone, Copy, PartialEq, Debug)]
struct Opts { on: [bool; 3], hold: u64, slack: i32 }

/// The rules alone: no Windows call, so that they can be tested.
struct Machine { o: Opts, s: [State; 3] }

/// Button to let go, and whether the menu it opens is closed right away.
type Release = (Button, bool);

impl Machine {
    fn event(&mut self, b: Button, down: bool, pt: POINT, now: u64) -> (bool, Vec<Release>) {
        let i = b as usize;
        let mut out = vec![];
        if down {
            // Another click ends the lock of the other buttons, and the menu stays with that click.
            for k in 0..3 {
                if k != i && self.s[k].locked {
                    self.s[k].locked = false;
                    out.push((BUTTONS[k], false));
                }
            }
            if self.s[i].locked {
                self.s[i] = State { swallow_up: true, ..Default::default() };
                out.push((b, true));
                return (true, out);
            }
            self.s[i] = State { press: Some((now, pt.x, pt.y)), ..Default::default() };
            return (false, out);
        }
        let s = &mut self.s[i];
        if s.swallow_up {
            *s = State::default();
            return (true, out);
        }
        let Some((t, ..)) = s.press.take() else { return (false, out) };
        s.locked = self.o.on[i] && !s.moved && now.saturating_sub(t) >= self.o.hold;
        (s.locked, out)
    }

    fn moved(&mut self, pt: POINT) {
        let k = self.o.slack;
        for s in &mut self.s {
            if let Some((_, x, y)) = s.press {
                s.moved |= (pt.x - x).abs() > k || (pt.y - y).abs() > k;
            }
        }
    }

    fn release_all(&mut self) -> Vec<Release> {
        (0..3).filter(|i| std::mem::take(&mut self.s[*i].locked)).map(|i| (BUTTONS[i], true)).collect()
    }
}

fn let_go(list: &[Release]) {
    for (b, close_menu) in list {
        win::send_button(*b, false);
        if *b == Button::Right && *close_menu {
            engine::send_keys(&[(VK_ESCAPE.0, true), (VK_ESCAPE.0, false)]);
        }
    }
}

struct MouseLock { m: Machine, start: Instant, verify: Vec<Button> }

fn read(o: &Value) -> Opts {
    Opts {
        on: [win::flag(o, "left", false), win::flag(o, "right", true), win::flag(o, "middle", false)],
        hold: win::num(o, "hold", 1200.0, 200.0, 60_000.0) as u64,
        slack: win::num(o, "slack", 5.0, 0.0, 10_000.0) as i32,
    }
}

impl Tool for MouseLock {
    fn wants_mouse(&self) -> bool { true }

    fn on_mouse(&mut self, e: &MouseEvent) -> bool {
        if let Some((b, down)) = win::button_of(e.msg) {
            let (eat, list) = self.m.event(b, down, e.pt, self.start.elapsed().as_millis() as u64);
            if !list.is_empty() {
                self.verify = list.iter().map(|r| r.0).collect();
                // Not from inside the hook: Windows handles the current click first.
                engine::post(Box::new(move |_| let_go(&list)));
            }
            return eat;
        }
        self.m.moved(e.pt);
        false
    }

    fn timer_ms(&self) -> u32 { if self.verify.is_empty() { 0 } else { VERIFY_MS } }

    /// Windows can lose what we send (secure screen…): never leave a button stuck.
    fn on_timer(&mut self) {
        for b in std::mem::take(&mut self.verify) {
            let s = &mut self.m.s[b as usize];
            if s.press.is_none() && win::button_down(b) {
                if s.swallow_up { s.swallow_up = false } else { s.locked = true }
            }
        }
    }

    fn on_opts(&mut self, o: &Value) -> bool {
        let new = read(o);
        if new != self.m.o {
            let_go(&self.m.release_all());
            self.m.o = new;
        }
        true
    }
}

impl Drop for MouseLock {
    fn drop(&mut self) {
        let_go(&self.m.release_all());
    }
}

pub fn create(o: &Value) -> Option<Box<dyn Tool>> {
    Some(Box::new(MouseLock { m: Machine { o: read(o), s: Default::default() }, start: Instant::now(), verify: vec![] }))
}

pub fn call(_app: &tauri::AppHandle, _method: &str, _args: Value) -> Result<Value, String> {
    Err("Demande inconnue.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use Button::*;

    fn machine() -> Machine {
        Machine { o: Opts { on: [true, true, false], hold: 1000, slack: 5 }, s: Default::default() }
    }
    const P: POINT = POINT { x: -50, y: 10 };

    #[test]
    fn a_long_press_locks_and_the_next_click_unlocks() {
        let mut m = machine();
        assert_eq!(m.event(Left, true, P, 0), (false, vec![]));
        assert_eq!(m.event(Left, false, P, 1000), (true, vec![])); // the "up" is kept: still down for Windows
        assert_eq!(m.event(Left, true, P, 3000), (true, vec![(Left, true)]));
        assert_eq!(m.event(Left, false, P, 3010), (true, vec![]));
        assert_eq!(m.event(Left, true, P, 4000), (false, vec![]));
        assert_eq!(m.event(Left, false, P, 4010), (false, vec![]));
    }

    #[test]
    fn short_or_moved_presses_and_other_buttons_do_not_lock() {
        let mut m = machine();
        m.event(Left, true, P, 0);
        assert!(!m.event(Left, false, P, 999).0);
        m.event(Left, true, P, 0);
        m.moved(POINT { x: -44, y: 10 });
        m.moved(P);
        assert!(!m.event(Left, false, P, 5000).0);
        m.event(Middle, true, P, 0);
        assert!(!m.event(Middle, false, P, 5000).0);
        assert!(!m.event(Right, false, P, 1).0); // an "up" seen alone
    }

    #[test]
    fn another_button_ends_the_lock_without_closing_its_menu() {
        let mut m = machine();
        m.event(Right, true, P, 0);
        assert!(m.event(Right, false, P, 1500).0);
        assert_eq!(m.event(Left, true, P, 2000), (false, vec![(Right, false)]));
        assert!(!m.event(Left, false, P, 2001).0);
        m.event(Right, true, P, 3000);
        m.event(Right, false, P, 4500);
        assert_eq!(m.release_all(), vec![(Right, true)]);
        assert_eq!(m.release_all(), vec![]);
    }
}
