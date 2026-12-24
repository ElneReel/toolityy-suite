//! Colour picker: the screen is frozen, a small label follows the pointer, a click copies the colour.

mod color;

use super::super::engine::Tool;
use super::super::overlay::{color as rgba, rect};
use super::super::session::{self, Scene, Screen, Slot};
use crate::store;
use color::Rgb;
use serde_json::{json, Value};
use std::sync::Mutex;
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Direct2D::*;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::*;

const ID: &str = "colorpicker";
const HISTORY: &str = "wt_colorpicker";
static SLOT: Slot = Mutex::new(None);
static HISTORY_LOCK: Mutex<()> = Mutex::new(());

struct Picker {
    opts: Value,
}

pub fn create(opts: &Value) -> Option<Box<dyn Tool>> {
    Some(Box::new(Picker { opts: opts.clone() }))
}

impl Tool for Picker {
    fn on_hotkey(&mut self, _: &str) {
        if self.opts["activation"] == "editor" { open_editor() } else { pick(self.opts.clone()) }
    }
    fn on_opts(&mut self, opts: &Value) -> bool {
        self.opts = opts.clone();
        true
    }
}

impl Drop for Picker {
    fn drop(&mut self) {
        session::stop(&SLOT);
    }
}

pub fn call(_app: &tauri::AppHandle, method: &str, args: Value) -> Result<Value, String> {
    let opts = super::super::opts(ID);
    let asked = || session::hex(args["hex"].as_str().unwrap_or("")).ok_or("Couleur non reconnue. Exemple : #FF4500".to_string());
    match method {
        "formats" => Ok(formats(&opts).into_iter().map(|(n, f, on)| json!({ "name": n, "format": f, "on": on, "own": !color::FORMATS.iter().any(|x| x.0 == n) })).collect()),
        "write" => {
            let c = asked()?;
            let all: Vec<Value> = formats(&opts).into_iter().filter(|f| f.2).map(|(n, f, _)| json!({ "name": n, "text": color::write(c, &f) })).collect();
            Ok(json!({ "hex": as_hex(c), "name": color::name(c), "texts": all, "near": color::variations(c).map(as_hex) }))
        }
        "preview" => Ok(json!(color::write(asked()?, &args["format"].as_str().unwrap_or("").chars().take(200).collect::<String>()))),
        "history" => Ok(json!(history())),
        "add" => {
            remember(asked()?, limit(&opts))?;
            Ok(json!(history()))
        }
        "forget" => {
            let out: Vec<String> = args["colors"].as_array().map(|a| a.iter().filter_map(|c| c.as_str().map(str::to_string)).collect()).unwrap_or_default();
            let _g = HISTORY_LOCK.lock().unwrap_or_else(|e| e.into_inner());
            let left: Vec<String> = history().into_iter().filter(|c| !out.contains(c)).collect();
            store::write_json_value(HISTORY, &json!(left))?;
            Ok(json!(left))
        }
        "pick" => {
            pick(opts);
            Ok(Value::Null)
        }
        "editor" => {
            open_editor();
            Ok(Value::Null)
        }
        "copy" => session::copy_text(&args["text"].as_str().unwrap_or("").chars().take(100_000).collect::<String>()).map(|_| Value::Null),
        _ => Err("Action inconnue.".into()),
    }
}

fn open_editor() {
    session::panel(ID, "Pipette à couleurs", (520.0, 640.0), false);
}

fn as_hex(c: Rgb) -> String {
    format!("#{:02X}{:02X}{:02X}", c.0, c.1, c.2)
}

/// Built-in formats with the user's choices, then the user's own ones.
fn formats(opts: &Value) -> Vec<(String, String, bool)> {
    let mine = opts["formats"].as_array().cloned().unwrap_or_default();
    let get = |v: &Value| Some((v["name"].as_str()?.to_string(), v["format"].as_str()?.to_string(), v["on"].as_bool().unwrap_or(true)));
    let mine: Vec<_> = mine.iter().filter_map(get).take(60).collect();
    let mut out: Vec<_> = color::FORMATS.iter().map(|(n, f, on)| mine.iter().find(|m| m.0 == *n).cloned().unwrap_or((n.to_string(), f.to_string(), *on))).collect();
    out.extend(mine.into_iter().filter(|m| !color::FORMATS.iter().any(|f| f.0 == m.0)));
    out
}

fn copied_text(opts: &Value, c: Rgb) -> String {
    let want = opts["copy"].as_str().unwrap_or("HEX");
    let f = formats(opts).into_iter().find(|f| f.0 == want).map(|f| f.1).unwrap_or_else(|| color::FORMATS[0].1.into());
    color::write(c, &f)
}

fn limit(opts: &Value) -> usize {
    opts["limit"].as_u64().unwrap_or(20).clamp(1, 500) as usize
}

/// Newest first, "#RRGGBB".
fn history() -> Vec<String> {
    let v = store::read_json_value(HISTORY, json!([]));
    v.as_array().map(|a| a.iter().filter_map(|c| c.as_str().and_then(session::hex).map(as_hex)).collect()).unwrap_or_default()
}

fn remembered(mut list: Vec<String>, c: Rgb, limit: usize) -> Vec<String> {
    let h = as_hex(c);
    list.retain(|x| *x != h);
    list.insert(0, h);
    list.truncate(limit);
    list
}

fn remember(c: Rgb, limit: usize) -> Result<(), String> {
    let _g = HISTORY_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    store::write_json_value(HISTORY, &json!(remembered(history(), c, limit)))
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum After {
    Editor,
    Close,
    Cancel,
}

fn after(opts: &Value, button: &str, default: After) -> After {
    match opts[button].as_str() {
        Some("editor") => After::Editor,
        Some("close") => After::Close,
        Some("cancel") => After::Cancel,
        _ => default,
    }
}

fn pick(opts: Value) {
    session::toggle(&SLOT, move || {
        let (x, y) = session::cursor();
        let screens = Screen::grab(true)?;
        let at = screens.iter().position(|s| s.contains(x, y)).unwrap_or(0);
        let pos = (x - screens[at].mon.x, y - screens[at].mon.y);
        let Some(s) = session::play(Pick { screens, at, pos, zoom: 0, opts: opts.clone(), chosen: None }) else { return Ok(()) };
        let Some((c, then)) = s.chosen.filter(|c| c.1 != After::Cancel) else { return Ok(()) };
        remember(c, limit(&opts))?;
        let text = copied_text(&opts, c);
        session::copy_text(&text)?;
        if then == After::Editor {
            open_editor();
            if let Some(app) = super::super::engine::app() {
                use tauri::Emitter;
                let _ = app.emit_to("wt_colorpicker", "wt-color", as_hex(c));
            }
        } else {
            session::toast(&format!("Copié : {text}"));
        }
        Ok(())
    });
}

struct Pick {
    screens: Vec<Screen>,
    /// Screen under the pointer and place in it.
    at: usize,
    pos: (i32, i32),
    /// 0: no magnifier, then 4x, 8x, 16x.
    zoom: usize,
    opts: Value,
    chosen: Option<(Rgb, After)>,
}

const ZOOMS: [i32; 4] = [0, 4, 8, 16];

impl Pick {
    fn color(&self) -> Option<Rgb> {
        self.screens.get(self.at)?.shot.rgb(self.pos.0, self.pos.1)
    }

    fn end(&mut self, then: After) {
        if let Some(c) = self.color() {
            self.chosen = Some((c, then));
        }
        session::quit();
    }
}

impl Scene for Pick {
    fn screens(&self) -> &[Screen] {
        &self.screens
    }

    fn take_screens(&mut self) -> Vec<Screen> {
        std::mem::take(&mut self.screens)
    }

    fn draw(&mut self, i: usize) {
        let s = &self.screens[i];
        let Some(c) = self.color().filter(|_| i == self.at) else { return s.draw(|_| Ok(())) };
        let k = s.mon.scale as f32;
        let text = copied_text(&self.opts, c);
        let named = self.opts["showName"].as_bool().unwrap_or(false);
        let zoom = ZOOMS[self.zoom];
        s.draw(|g| {
            let half = 84.0 * k;
            let mut gap = 18.0 * k;
            if zoom > 0 {
                // The pointer's pixel is in the middle of the magnifier.
                let (cx, cy) = (self.pos.0 as f32 + 0.5, self.pos.1 as f32 + 0.5);
                let n = half / zoom as f32;
                let (l, t) = session::beside(self.pos, (half * 2.0, half * 2.0), (s.mon.w, s.mon.h), gap);
                let lens = rect(l, t, half * 2.0, half * 2.0);
                g.fill(lens, 0.0, rgba(0.5, 0.5, 0.5, 1.0))?;
                unsafe {
                    g.target.PushAxisAlignedClip(&lens, D2D1_ANTIALIAS_MODE_ALIASED);
                    let z = zoom as f32;
                    let to = rect(l + half - cx * z, t + half - cy * z, s.mon.w as f32 * z, s.mon.h as f32 * z);
                    // Only the visible part, at whole pixels.
                    let (a, b) = ((cx - n).floor().max(0.0), (cy - n).floor().max(0.0));
                    let (e, f) = ((cx + n).ceil().min(s.mon.w as f32), (cy + n).ceil().min(s.mon.h as f32));
                    let from = windows::Win32::Graphics::Direct2D::Common::D2D_RECT_F { left: a, top: b, right: e, bottom: f };
                    let dest = windows::Win32::Graphics::Direct2D::Common::D2D_RECT_F { left: to.left + a * z, top: to.top + b * z, right: to.left + e * z, bottom: to.top + f * z };
                    g.target.DrawBitmap(s.picture(g)?, Some(&dest), 1.0, D2D1_BITMAP_INTERPOLATION_MODE_NEAREST_NEIGHBOR, Some(&from));
                    g.target.PopAxisAlignedClip();
                }
                let z = zoom as f32;
                g.frame(rect(l + half - z / 2.0 - 1.0, t + half - z / 2.0 - 1.0, z + 2.0, z + 2.0), 0.0, 1.0, rgba(0.0, 0.0, 0.0, 1.0))?;
                g.frame(rect(l + half - z / 2.0 - 2.0, t + half - z / 2.0 - 2.0, z + 4.0, z + 4.0), 0.0, 1.0, rgba(1.0, 1.0, 1.0, 1.0))?;
                g.frame(lens, 0.0, 2.0, rgba(0.09, 0.09, 0.11, 1.0))?;
                gap += half * 2.0 + 6.0 * k;
            }
            let (tw, th) = g.measure(&text, 15.0 * k, true)?;
            let nw = if named { g.measure(color::name(c), 12.0 * k, false)?.0 } else { 0.0 };
            let (w, h) = (tw.max(nw) + 54.0 * k, th + if named { 32.0 * k } else { 16.0 * k });
            let (l, t) = session::beside(self.pos, (w, h), (s.mon.w, s.mon.h), if zoom > 0 { gap } else { 18.0 * k });
            g.fill(rect(l, t, w, h), 8.0 * k, rgba(0.09, 0.09, 0.11, 0.97))?;
            g.frame(rect(l + 0.5, t + 0.5, w - 1.0, h - 1.0), 8.0 * k, 1.0, rgba(1.0, 1.0, 1.0, 0.25))?;
            let side = 24.0 * k;
            g.fill(rect(l + 10.0 * k, t + (h - side) / 2.0, side, side), 5.0 * k, session::tint(c, 1.0))?;
            g.frame(rect(l + 10.0 * k, t + (h - side) / 2.0, side, side), 5.0 * k, 1.0, rgba(1.0, 1.0, 1.0, 0.5))?;
            g.label(&text, rect(l + 43.0 * k, t + 8.0 * k, tw + 4.0, th), 15.0 * k, true, false, rgba(1.0, 1.0, 1.0, 1.0))?;
            if named {
                g.label(color::name(c), rect(l + 43.0 * k, t + 8.0 * k + th, nw + 4.0, 18.0 * k), 12.0 * k, false, false, rgba(0.8, 0.8, 0.84, 1.0))?;
            }
            Ok(())
        });
    }

    fn on(&mut self, i: usize, msg: u32, wp: WPARAM, lp: LPARAM) -> Option<LRESULT> {
        match msg {
            WM_MOUSEMOVE => {
                let p = session::mouse(lp);
                if (i, p) != (self.at, self.pos) {
                    let old = std::mem::replace(&mut self.at, i);
                    self.pos = p;
                    if old != i {
                        self.draw(old);
                    }
                    self.draw(i);
                }
            }
            WM_MOUSEWHEEL => {
                self.zoom = (self.zoom as i32 + session::wheel(wp)).clamp(0, ZOOMS.len() as i32 - 1) as usize;
                self.draw(self.at);
            }
            WM_LBUTTONUP => self.end(after(&self.opts, "left", After::Editor)),
            WM_MBUTTONUP => self.end(after(&self.opts, "middle", After::Close)),
            WM_RBUTTONUP => self.end(after(&self.opts, "right", After::Cancel)),
            WM_KEYDOWN => match VIRTUAL_KEY(wp.0 as u16) {
                VK_RETURN | VK_SPACE => self.end(after(&self.opts, "left", After::Editor)),
                k @ (VK_LEFT | VK_RIGHT | VK_UP | VK_DOWN) => {
                    let (x, y) = session::cursor();
                    let (dx, dy) = match k { VK_LEFT => (-1, 0), VK_RIGHT => (1, 0), VK_UP => (0, -1), _ => (0, 1) };
                    unsafe { let _ = SetCursorPos(x + dx, y + dy); }
                }
                _ => return None,
            },
            WM_SETCURSOR => return session::set_cursor(Some(if self.opts["crosshair"].as_bool().unwrap_or(true) { IDC_CROSS } else { IDC_ARROW })),
            _ => return None,
        }
        Some(LRESULT(0))
    }
}

#[cfg(test)]
mod tests {
    use super::super::super::session::tests::*;
    use super::*;

    #[test]
    fn user_formats_replace_and_complete_the_built_in_ones() {
        let o = json!({ "copy": "Mon code", "formats": [{ "name": "HEX", "format": "#%ReX%GrX%BlX", "on": false }, { "name": "Mon code", "format": "c(%Re)" }, { "name": 3 }] });
        let f = formats(&o);
        assert_eq!(f.len(), color::FORMATS.len() + 1);
        assert_eq!(f[0], ("HEX".into(), "#%ReX%GrX%BlX".into(), false));
        assert_eq!(copied_text(&o, (9, 0, 0)), "c(9)");
        assert_eq!(copied_text(&json!({ "copy": "disparu" }), (255, 0, 1)), "ff0001");
        assert_eq!(copied_text(&Value::Null, (255, 0, 1)), "ff0001");
    }

    #[test]
    fn history_moves_a_known_colour_first_and_keeps_its_limit() {
        let l = vec!["#000001".to_string(), "#000002".into(), "#000003".into()];
        assert_eq!(remembered(l.clone(), (0, 0, 3), 20), ["#000003", "#000001", "#000002"]);
        assert_eq!(remembered(l, (255, 0, 0), 2), ["#FF0000", "#000001"]);
    }

    /// The whole moment on a hidden desktop: move, zoom, click.
    #[test]
    fn picks_the_pixel_under_the_pointer() {
        let (chosen, seen) = hidden_desktop(|| {
            let mut shot = blank(300, 200);
            let i = (20 * 300 + 30) * 4;
            shot.bgra[i..i + 3].copy_from_slice(&[10, 20, 30]);
            let s = Screen::new(monitor(300, 200), shot).unwrap();
            let h = s.win.hwnd;
            let at = |x: isize, y: isize| LPARAM(y << 16 | x);
            unsafe {
                PostMessageW(Some(h), WM_MOUSEMOVE, WPARAM(0), at(30, 20)).unwrap();
                PostMessageW(Some(h), WM_MOUSEWHEEL, WPARAM(120 << 16), at(30, 20)).unwrap();
                PostMessageW(Some(h), WM_LBUTTONUP, WPARAM(0), at(30, 20)).unwrap();
            }
            let mut p = Pick { screens: vec![s], at: 0, pos: (0, 0), zoom: 0, opts: json!({ "showName": true }), chosen: None };
            p.draw(0);
            let seen = p.screens[0].win.pixels().chunks(4).filter(|c| c[0] < 60 && c[3] == 255).count();
            (session::play(p).unwrap().chosen, seen)
        });
        assert_eq!(chosen, Some(((30, 20, 10), After::Editor)));
        assert!(seen > 500, "the label is drawn");
    }
}
