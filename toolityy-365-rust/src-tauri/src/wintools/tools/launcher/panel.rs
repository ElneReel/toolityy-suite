//! Popup windows that come and go: launcher and paste menu.

use super::super::super::{config, open_panel, screen};
use std::sync::{Mutex, Once};
use tauri::{Manager, PhysicalPosition, PhysicalSize};
use windows::Win32::Foundation::POINT;
use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;

const POPUPS: [&str; 2] = ["wt_launcher", "wt_advancedpaste"];
/// Their windows, as Windows knows them.
static OURS: Mutex<Vec<isize>> = Mutex::new(Vec::new());

/// Shows the window on the screen where the mouse is. Call it from a worker thread.
pub fn show(app: &tauri::AppHandle, id: &str, title: &str, size: (f64, f64)) -> Result<(), String> {
    static WATCH: Once = Once::new();
    // A hidden popup must not keep the program alive once the main window is gone.
    WATCH.call_once(|| {
        if let Some(main) = app.get_webview_window("main") {
            let app = app.clone();
            main.on_window_event(move |e| {
                if matches!(e, tauri::WindowEvent::Destroyed) {
                    POPUPS.iter().filter_map(|l| app.get_webview_window(l)).for_each(|w| { let _ = w.destroy(); });
                }
            });
        }
    });
    let mut p = POINT::default();
    unsafe { let _ = GetCursorPos(&mut p); }
    let at = screen::monitor_at(p.x, p.y).map(|m| place(&m, size));
    let put = |w: &tauri::WebviewWindow| if let Some((x, y, cx, cy)) = at {
        let _ = w.set_position(PhysicalPosition::new(x, y));
        let _ = w.set_size(PhysicalSize::new(cx as u32, cy as u32));
    };
    let label = format!("wt_{id}");
    let known = app.get_webview_window(&label);
    if let Some(w) = &known { put(w); }
    open_panel(app, id, title, size, true)?;
    if known.is_none() {
        if let Some(w) = app.get_webview_window(&label) {
            put(&w);
            if let Ok(h) = w.hwnd() { OURS.lock().unwrap_or_else(|e| e.into_inner()).push(h.0 as isize); }
        }
    }
    Ok(())
}

/// Centred, a little above the middle, never larger than the screen.
fn place(m: &screen::Monitor, size: (f64, f64)) -> (i32, i32, i32, i32) {
    let (l, t, r, b) = m.work;
    let (w, h) = (((size.0 * m.scale) as i32).min(r - l), ((size.1 * m.scale) as i32).min(b - t));
    (l + (r - l - w) / 2, t + (b - t - h) / 3, w, h)
}

pub fn hide(app: &tauri::AppHandle, id: &str) {
    let Some(w) = app.get_webview_window(&format!("wt_{id}")) else { return };
    let main = app.get_webview_window("main").and_then(|w| w.is_visible().ok()).unwrap_or(false);
    let _ = if config().background || main { w.hide() } else { w.destroy() };
}

/// One of the popups, whatever its title.
pub fn is_ours(hwnd: isize) -> bool {
    OURS.lock().unwrap_or_else(|e| e.into_inner()).contains(&hwnd)
}

pub fn close(id: &'static str) {
    let Some(app) = super::super::super::engine::app() else { return };
    std::thread::spawn(move || app.get_webview_window(&format!("wt_{id}")).map(|w| w.destroy()));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stays_on_its_screen() {
        let m = |x: i32, w: i32, h: i32, scale: f64| screen::Monitor { name: String::new(), x, y: -50, w, h, work: (x, -50, x + w, h - 90), scale, primary: false };
        assert_eq!(place(&m(-1920, 1920, 1080, 1.0), (720.0, 480.0)), (-1320, 136, 720, 480));
        let (x, y, w, h) = place(&m(0, 1000, 600, 2.0), (720.0, 480.0));
        assert!(x >= 0 && w <= 1000 && y >= -50 && y + h <= 510);
    }
}