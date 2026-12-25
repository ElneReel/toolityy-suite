//! Windows tools: small helpers that work everywhere in Windows (shortcuts, windows, mouse, files…).
//!
//! Every tool is off until the user turns it on. One background thread (`engine`) owns the
//! global shortcuts and the keyboard/mouse hooks; tools never install their own.
//! The interface talks to a tool through `wt_call(tool, method, args)`.

pub mod hotkey;

#[cfg(target_os = "windows")]
pub mod engine;
#[cfg(target_os = "windows")]
pub mod overlay;
#[cfg(target_os = "windows")]
pub mod screen;
#[cfg(target_os = "windows")]
pub mod session;
#[cfg(target_os = "windows")]
pub mod shellmenu;
#[cfg(target_os = "windows")]
pub mod tools;
#[cfg(target_os = "windows")]
pub mod win;

use crate::store;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::Mutex;

/// What a tool needs, declared once in `tools/mod.rs`.
pub struct ToolInfo {
    pub id: &'static str,
    /// (action, default shortcut). An empty shortcut means "not set".
    pub hotkeys: &'static [(&'static str, &'static str)],
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct ToolConfig {
    pub enabled: bool,
    /// Only the shortcuts the user changed; an empty text switches one off.
    pub hotkeys: BTreeMap<String, String>,
    /// Free options of the tool.
    pub opts: Value,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Config {
    /// Keep the tools running when the window is closed.
    pub background: bool,
    /// Start with Windows, without a window.
    pub autostart: bool,
    pub tools: BTreeMap<String, ToolConfig>,
}

const KEY: &str = "wintools";
static CONFIG: Mutex<Option<Config>> = Mutex::new(None);

pub fn config() -> Config {
    let mut c = CONFIG.lock().unwrap_or_else(|e| e.into_inner());
    c.get_or_insert_with(|| serde_json::from_value(store::read_json_value(KEY, json!({}))).unwrap_or_default()).clone()
}

fn save(cfg: &Config) -> Result<(), String> {
    let v = serde_json::to_value(cfg).map_err(|e| e.to_string())?;
    store::write_json_value(KEY, &v).map_err(|e| e.to_string())?;
    *CONFIG.lock().unwrap_or_else(|e| e.into_inner()) = Some(cfg.clone());
    Ok(())
}

/// Options of one tool, for code outside the engine thread.
#[allow(dead_code)]
pub fn opts(id: &str) -> Value {
    config().tools.get(id).map(|t| t.opts.clone()).unwrap_or(Value::Null)
}

/// False once the user switched the tool off; still true while the program closes.
#[allow(dead_code)]
pub fn is_enabled(id: &str) -> bool {
    config().tools.get(id).map(|t| t.enabled).unwrap_or(false)
}

/// Shortcut in force for an action: the user's choice, else the default.
pub fn effective_hotkey(info: &ToolInfo, cfg: Option<&ToolConfig>, action: &str) -> String {
    if let Some(k) = cfg.and_then(|c| c.hotkeys.get(action)) {
        return k.clone();
    }
    info.hotkeys.iter().find(|(a, _)| *a == action).map(|(_, k)| k.to_string()).unwrap_or_default()
}

/// Another tool of ours that already uses this shortcut.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn duplicate_of(infos: &[ToolInfo], cfg: &Config, id: &str, action: &str) -> Option<&'static str> {
    let me = infos.iter().find(|i| i.id == id)?;
    let mine = hotkey::Hotkey::parse(&effective_hotkey(me, cfg.tools.get(id), action))?;
    infos.iter().filter(|i| cfg.tools.get(i.id).map(|t| t.enabled).unwrap_or(false)).find_map(|i| {
        i.hotkeys.iter().any(|(a, _)| (i.id != id || *a != action) && hotkey::Hotkey::parse(&effective_hotkey(i, cfg.tools.get(i.id), a)) == Some(mine)).then_some(i.id)
    })
}

#[cfg(target_os = "windows")]
fn state() -> Value {
    let cfg = config();
    let taken = engine::taken_hotkeys();
    let tools: Vec<Value> = tools::INFOS.iter().map(|i| {
        let c = cfg.tools.get(i.id);
        let keys: Vec<Value> = i.hotkeys.iter().map(|(a, d)| json!({
            "action": a,
            "keys": effective_hotkey(i, c, a),
            "default": d,
            "taken": taken.contains(&format!("{}/{}", i.id, a)),
            "duplicateOf": duplicate_of(tools::INFOS, &cfg, i.id, a),
        })).collect();
        json!({ "id": i.id, "enabled": c.map(|t| t.enabled).unwrap_or(false), "hotkeys": keys, "opts": c.map(|t| t.opts.clone()).unwrap_or(Value::Null) })
    }).collect();
    json!({ "available": true, "background": cfg.background, "autostart": cfg.autostart, "tools": tools, "powerToys": engine::powertoys_running(), "running": engine::is_owner() })
}

#[cfg(not(target_os = "windows"))]
fn state() -> Value {
    json!({ "available": false, "background": false, "autostart": false, "tools": [], "powerToys": false, "running": false })
}

#[tauri::command]
pub async fn wt_state() -> Value {
    tauri::async_runtime::spawn_blocking(state).await.unwrap_or(Value::Null)
}

#[tauri::command]
pub async fn wt_set_tool(id: String, config: ToolConfig) -> Result<Value, String> {
    #[cfg(target_os = "windows")]
    {
        let info = tools::INFOS.iter().find(|i| i.id == id).ok_or("Outil inconnu.")?;
        for (a, k) in &config.hotkeys {
            if !info.hotkeys.iter().any(|(x, _)| x == a) || (!k.is_empty() && hotkey::Hotkey::parse(k).is_none()) {
                return Err(format!("Raccourci non utilisable : {}", k));
            }
        }
        tauri::async_runtime::spawn_blocking(move || {
            let mut cfg = self::config();
            cfg.tools.insert(id, config);
            save(&cfg)?;
            engine::reload();
            Ok(state())
        }).await.map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (id, config);
        Err("Ces outils sont disponibles sur Windows uniquement.".into())
    }
}

#[tauri::command]
pub async fn wt_set_general(background: bool, autostart: bool) -> Result<Value, String> {
    let mut cfg = config();
    cfg.background = background;
    cfg.autostart = autostart && background;
    #[cfg(target_os = "windows")]
    set_autostart(cfg.autostart)?;
    save(&cfg)?;
    Ok(state())
}

#[cfg(target_os = "windows")]
fn set_autostart(on: bool) -> Result<(), String> {
    let run = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER)
        .create_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Run")
        .map_err(|e| e.to_string())?.0;
    if on {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        run.set_value("Toolityy Suite", &format!("\"{}\" {}", exe.display(), BACKGROUND_FLAG)).map_err(|e| e.to_string())
    } else {
        match run.delete_value("Toolityy Suite") {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        }
    }
}

/// Runs an action as if its shortcut had been pressed.
#[tauri::command]
pub async fn wt_run(id: String, action: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    return engine::run_action(&id, &action);
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (id, action);
        Err("Ces outils sont disponibles sur Windows uniquement.".into())
    }
}

/// Everything else a tool offers to its own page.
#[tauri::command]
pub async fn wt_call(app: tauri::AppHandle, tool: String, method: String, args: Value) -> Result<Value, String> {
    #[cfg(target_os = "windows")]
    return tauri::async_runtime::spawn_blocking(move || tools::call(&app, &tool, &method, args)).await.map_err(|e| e.to_string())?;
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, tool, method, args);
        Err("Ces outils sont disponibles sur Windows uniquement.".into())
    }
}

pub const BACKGROUND_FLAG: &str = "--background";
/// Given by the uninstallers (windows/hooks.nsh, windows/clean.wxs), never during an update.
#[cfg(target_os = "windows")]
pub const CLEAN_FLAG: &str = "--clean-traces";

/// Removes what the tools left in Windows: right-click entries, automatic start, PowerShell line.
#[cfg(target_os = "windows")]
pub fn clean_traces() {
    let _ = set_autostart(false);
    shellmenu::clean();
    tools::newplus::clean();
    let _ = tools::cmdnotfound::remove_block();
}

static SELECTION: Mutex<BTreeMap<String, Value>> = Mutex::new(BTreeMap::new());
/// Started by the right-click menu only: the program stops with its last tool window.
static FOR_MENU: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Files chosen in the Explorer for this tool: { tool, verb, files }, once. Null when there is none.
#[tauri::command]
pub fn wt_take_selection(tool: String) -> Value {
    SELECTION.lock().unwrap_or_else(|e| e.into_inner()).remove(&tool).unwrap_or(Value::Null)
}

/// One file coming from the right-click menu.
#[cfg(target_os = "windows")]
pub fn menu_file(app: &tauri::AppHandle, tool: &str, verb: &str, file: &str) {
    use tauri::Emitter;
    if !shellmenu::add(tool, verb, file) {
        return;
    }
    let (app, tool, verb) = (app.clone(), tool.to_string(), verb.to_string());
    std::thread::spawn(move || {
        let Some(sel) = shellmenu::collect(&tool, &verb) else { return };
        // A template is copied at once: no window.
        if tool == "newplus" && tools::newplus::from_menu(&app, &sel) {
            stop_if_for_menu(&app, "");
            return;
        }
        SELECTION.lock().unwrap_or_else(|e| e.into_inner()).insert(tool.clone(), serde_json::to_value(sel).unwrap_or(Value::Null));
        let title = "Toolityy Suite";
        if open_panel(&app, &tool, title, (900.0, 640.0), false).is_ok() {
            // A window that is already open reads the new selection.
            let _ = app.emit_to(format!("wt_{}", tool).as_str(), "wt-selection", ());
        }
    });
}

pub fn set_for_menu() {
    FOR_MENU.store(true, std::sync::atomic::Ordering::SeqCst);
}

/// A tool window was closed.
pub fn panel_closed(app: &tauri::AppHandle, label: &str) {
    if label.starts_with("wt_") {
        stop_if_for_menu(app, label);
    }
}

/// Stops a program that was only started by the right-click menu and has nothing left to show.
fn stop_if_for_menu(app: &tauri::AppHandle, label: &str) {
    use tauri::Manager;
    if !FOR_MENU.load(std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    let shown = app.get_webview_window("main").and_then(|w| w.is_visible().ok()).unwrap_or(false);
    let others = app.webview_windows().keys().any(|k| k != "main" && k != label);
    if !shown && !others && !config().background {
        app.exit(0);
    }
}

/// Called when the main window is about to close. True: it was hidden and the program keeps running.
#[tauri::command]
pub fn wt_keep_running(app: tauri::AppHandle) -> bool {
    use tauri::Manager;
    let cfg = config();
    let useful = cfg.background && (cfg.tools.values().any(|t| t.enabled) || crate::folder_backup::has_active_plan());
    // An update that is ready is installed now; the program comes back afterwards.
    if !useful || crate::updater::is_staged() {
        return false;
    }
    app.get_webview_window("main").map(|w| w.hide().is_ok()).unwrap_or(false)
}

/// Opens (or brings back) a small window for a tool: `panel.html?tool=<id>`.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn open_panel(app: &tauri::AppHandle, id: &str, title: &str, size: (f64, f64), popup: bool) -> Result<(), String> {
    use tauri::{Emitter, Manager};
    let label = format!("wt_{}", id);
    if let Some(w) = app.get_webview_window(&label) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        let _ = app.emit_to(label.as_str(), "wt-panel-shown", ());
        return Ok(());
    }
    tauri::WebviewWindowBuilder::new(app, &label, tauri::WebviewUrl::App(format!("panel.html?tool={}", id).into()))
        .title(title)
        .inner_size(size.0, size.1)
        .center()
        .decorations(!popup)
        .always_on_top(popup)
        .skip_taskbar(popup)
        .build()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// Icon near the clock: without it, a hidden program could not be opened or stopped.
#[cfg(target_os = "windows")]
pub fn build_tray(app: &tauri::AppHandle) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    let open = MenuItem::with_id(app, "open", "Ouvrir Toolityy Suite", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quitter", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;
    let mut b = TrayIconBuilder::with_id("toolityy")
        .tooltip("Toolityy Suite")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id().as_ref() {
            "open" => show_main(app),
            "quit" => quit_from_tray(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                show_main(tray.app_handle());
            }
        });
    if let Some(i) = app.default_window_icon() {
        b = b.icon(i.clone());
    }
    b.build(app).map(|_| ())
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn show_main(app: &tauri::AppHandle) {
    use tauri::Manager;
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// The page checks unsaved work, then closes the program.
#[cfg(target_os = "windows")]
fn quit_from_tray(app: &tauri::AppHandle) {
    use tauri::Emitter;
    show_main(app);
    if app.emit_to("main", "wt-quit", ()).is_err() {
        app.exit(0);
    }
}

#[tauri::command]
pub fn wt_quit(app: tauri::AppHandle) {
    app.exit(0);
}

#[cfg(test)]
mod tests {
    use super::*;

    const INFOS: &[ToolInfo] = &[
        ToolInfo { id: "a", hotkeys: &[("run", "Win+Alt+C"), ("stop", "")] },
        ToolInfo { id: "b", hotkeys: &[("run", "Win+Alt+C")] },
    ];

    fn on(keys: &[(&str, &str)]) -> ToolConfig {
        ToolConfig { enabled: true, hotkeys: keys.iter().map(|(a, k)| (a.to_string(), k.to_string())).collect(), opts: Value::Null }
    }

    #[test]
    fn user_shortcut_wins_and_empty_switches_off() {
        assert_eq!(effective_hotkey(&INFOS[0], None, "run"), "Win+Alt+C");
        assert_eq!(effective_hotkey(&INFOS[0], Some(&on(&[("run", "F9")])), "run"), "F9");
        assert_eq!(effective_hotkey(&INFOS[0], Some(&on(&[("run", "")])), "run"), "");
    }

    #[test]
    fn duplicates_are_seen_between_tools_that_are_on() {
        let mut c = Config::default();
        c.tools.insert("a".into(), on(&[]));
        assert_eq!(duplicate_of(INFOS, &c, "a", "run"), None);
        assert_eq!(duplicate_of(INFOS, &c, "b", "run"), Some("a"));
        c.tools.insert("a".into(), on(&[("run", "alt+win+x")]));
        assert_eq!(duplicate_of(INFOS, &c, "b", "run"), None);
    }

    #[test]
    fn damaged_settings_fall_back_to_everything_off() {
        let c: Config = serde_json::from_value(json!({ "background": true, "tools": { "a": {} }, "unknown": 1 })).unwrap();
        assert!(c.background && !c.tools["a"].enabled);
    }
}
