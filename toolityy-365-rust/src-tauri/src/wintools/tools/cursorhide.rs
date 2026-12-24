//! Hides the pointer while typing, or when the mouse rests. After PowerToys AutoHideCursor (MIT).
//!
//! The pointers of Windows are replaced for the whole session, so a mark is saved before the
//! first change: if the program stops badly, the next start puts them back.

use super::super::engine::{self, KeyEvent, MouseEvent, Tool};
use super::super::win;
use crate::store;
use serde_json::{json, Value};
use std::time::Instant;
use windows::Win32::Foundation::*;
use windows::Win32::UI::WindowsAndMessaging::*;

const MARK: &str = "wintools_cursor_hidden";
const IDS: [u32; 13] = [32512, 32513, 32514, 32515, 32516, 32642, 32643, 32644, 32645, 32646, 32648, 32649, 32650];

fn restore() {
    unsafe {
        let _ = SystemParametersInfoW(SPI_SETCURSORS, 0, None, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0));
    }
}

/// Puts the pointers back when the last run could not.
fn recover() {
    if store::read_json_value(MARK, json!(false)) == json!(true) {
        restore();
        let _ = store::write_json_value(MARK, &json!(false));
    }
}

fn blank() -> Option<HCURSOR> {
    unsafe {
        let (w, h) = (GetSystemMetrics(SM_CXCURSOR), GetSystemMetrics(SM_CYCURSOR));
        let n = (((w + 15) / 16 * 2) * h) as usize;
        let (and, xor) = (vec![0xFFu8; n], vec![0u8; n]);
        CreateCursor(None, 0, 0, w, h, and.as_ptr() as *const _, xor.as_ptr() as *const _).ok()
    }
}

/// Windows shows the new pointer only when a window is asked for it.
fn refresh() {
    unsafe {
        let p = win::cursor();
        let h = WindowFromPoint(p);
        if !h.is_invalid() {
            let at = LPARAM(((p.y as i16 as u16 as isize) << 16) | p.x as i16 as u16 as isize);
            let mut hit = 0usize;
            if SendMessageTimeoutW(h, WM_NCHITTEST, WPARAM(0), at, SMTO_ABORTIFHUNG, 20, Some(&mut hit)).0 != 0 {
                let _ = PostMessageW(Some(h), WM_SETCURSOR, WPARAM(h.0 as usize), LPARAM(((WM_MOUSEMOVE as isize) << 16) | (hit as isize & 0xFFFF)));
            }
        }
    }
}

fn is_modifier(vk: u16) -> bool {
    matches!(vk, 0x10..=0x12 | 0x14 | 0x5B | 0x5C | 0xA0..=0xA5)
}

struct CursorHide {
    typing: bool,
    idle: Option<u64>,
    hidden: bool,
    /// A change is on its way to the engine loop.
    pending: bool,
    marked: bool,
    at: POINT,
    since: Instant,
}

impl CursorHide {
    /// Changing the pointers is too slow for a hook: done from the engine loop.
    fn ask(&mut self, action: &'static str) {
        if !self.pending {
            self.pending = engine::post(Box::new(move |e| {
                if let Some(t) = e.active.get_mut("cursorhide") {
                    t.on_hotkey(action);
                }
                e.sync();
            }));
        }
    }

    fn hide(&mut self) {
        if self.hidden {
            return;
        }
        if !self.marked {
            if store::write_json_value(MARK, &json!(true)).is_err() {
                return; // without the mark, a crash could leave the PC without a pointer
            }
            self.marked = true;
        }
        self.at = win::cursor();
        for id in IDS {
            let ok = blank().map(|c| unsafe { SetSystemCursor(c, SYSTEM_CURSOR_ID(id)) }.is_ok()).unwrap_or(false);
            // A few of these pointers do not exist everywhere; the arrow and the text bar matter.
            if !ok && matches!(id, 32512 | 32513) {
                restore();
                return;
            }
        }
        self.hidden = true;
        refresh();
    }

    fn show(&mut self) {
        if std::mem::take(&mut self.hidden) {
            restore();
            refresh();
        }
    }
}

impl Tool for CursorHide {
    fn on_hotkey(&mut self, action: &str) {
        self.pending = false;
        if action == "_hide" { self.hide() } else { self.show() }
    }

    fn wants_keyboard(&self) -> bool { self.typing }
    fn wants_mouse(&self) -> bool { self.hidden || self.idle.is_some() }

    fn on_key(&mut self, e: &KeyEvent) -> bool {
        if e.down && !e.injected && !is_modifier(e.vk) && !self.hidden {
            self.ask("_hide");
        }
        false
    }

    fn on_mouse(&mut self, e: &MouseEvent) -> bool {
        let (dx, dy) = (e.pt.x - self.at.x, e.pt.y - self.at.y);
        if e.msg != WM_MOUSEMOVE || dx * dx + dy * dy >= 4 {
            self.at = e.pt;
            self.since = Instant::now();
            if self.hidden {
                self.ask("_show");
            }
        }
        false
    }

    fn timer_ms(&self) -> u32 { if self.idle.is_some() && !self.hidden { 500 } else { 0 } }

    fn on_timer(&mut self) {
        if self.idle.map(|ms| self.since.elapsed().as_millis() as u64 >= ms).unwrap_or(false) {
            self.hide();
        }
    }
}

impl Drop for CursorHide {
    fn drop(&mut self) {
        self.show();
        if self.marked {
            let _ = store::write_json_value(MARK, &json!(false));
        }
    }
}

pub fn create(o: &Value) -> Option<Box<dyn Tool>> {
    recover();
    Some(Box::new(CursorHide {
        typing: win::flag(o, "typing", true),
        idle: win::flag(o, "idle", false).then(|| (win::num(o, "seconds", 5.0, 1.0, 60.0) * 1000.0) as u64),
        hidden: false,
        pending: false,
        marked: false,
        at: win::cursor(),
        since: Instant::now(),
    }))
}

pub fn call(_app: &tauri::AppHandle, method: &str, _args: Value) -> Result<Value, String> {
    match method {
        // The way back for the user, whatever the state of the tool.
        "restore" => {
            engine::call(|e| {
                if let Some(t) = e.active.get_mut("cursorhide") { t.on_hotkey("_show"); }
                e.sync();
            });
            restore();
            Ok(Value::Null)
        }
        _ => Err("Demande inconnue.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tool(o: Value) -> CursorHide {
        CursorHide { typing: win::flag(&o, "typing", true), idle: None, hidden: false, pending: true, marked: false, at: POINT { x: 100, y: 100 }, since: Instant::now() }
    }

    #[test]
    fn modifiers_are_not_typing() {
        assert!([0x10, 0xA2, 0x5B, 0x14].iter().all(|k| is_modifier(*k)));
        assert!(![0x41, 0x20, 0x0D].iter().any(|k| is_modifier(*k)));
    }

    #[test]
    fn hooks_exist_only_when_useful() {
        let mut t = tool(json!({}));
        assert!(t.wants_keyboard() && !t.wants_mouse() && t.timer_ms() == 0);
        t.idle = Some(5000);
        assert!(t.wants_mouse() && t.timer_ms() > 0);
        t.idle = None;
        assert!(!tool(json!({ "typing": false })).wants_keyboard());
    }

    #[test]
    fn a_trembling_mouse_does_not_count_as_a_move() {
        let mut t = tool(json!({}));
        let e = |x| MouseEvent { msg: WM_MOUSEMOVE, pt: POINT { x, y: 100 }, data: 0, injected: false, time: 0 };
        t.on_mouse(&e(101));
        assert_eq!(t.at.x, 100);
        t.on_mouse(&e(102));
        assert_eq!(t.at.x, 102);
    }
}
