//! The launcher: one box to open, find or compute. Everything is answered on this PC.

pub mod apps;
pub mod calc;
pub mod fuzzy;
pub mod panel;
mod search;
mod values;

use super::super::engine::{self, Tool};
use super::advancedpaste;
use super::keyboard::run::{is_address, Run};
use fuzzy::{fold, score};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::Mutex;
use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};

const USE: &str = "launcher-use";
const MOST: usize = 30;

struct Launcher;

pub fn create(_opts: &Value) -> Option<Box<dyn Tool>> {
    // The list of applications is ready before the first shortcut.
    std::thread::spawn(|| { apps::all(); });
    Some(Box::new(Launcher))
}

impl Tool for Launcher {
    fn on_hotkey(&mut self, _action: &str) {
        std::thread::spawn(|| {
            let Some(a) = engine::app() else { return };
            use tauri::Manager;
            // The same shortcut closes it.
            if a.get_webview_window("wt_launcher").map(|w| w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false)).unwrap_or(false) {
                return panel::hide(a, "launcher");
            }
            advancedpaste::remember();
            let _ = panel::show(a, "launcher", "Lanceur", (720.0, 480.0));
        });
    }

    fn on_opts(&mut self, _opts: &Value) -> bool { true }
}

impl Drop for Launcher {
    fn drop(&mut self) { panel::close("launcher"); }
}

/// One line of the list.
#[derive(Debug, Clone, Serialize)]
pub struct Hit {
    /// Remembers what is used often; empty when it must not be.
    id: String,
    /// app, window, file, url, cmd, sys, reg, copy, paste, tool
    kind: &'static str,
    title: String,
    sub: String,
    /// What the action needs.
    data: String,
    /// Shown before a dangerous action.
    ask: &'static str,
    #[serde(skip)]
    score: i32,
}

fn hit(kind: &'static str, title: impl Into<String>, sub: impl Into<String>, data: impl Into<String>, score: i32) -> Hit {
    let data = data.into();
    let id = if matches!(kind, "app" | "url" | "sys" | "tool" | "file") { format!("{kind}:{data}") } else { String::new() };
    Hit { id, kind, title: title.into(), sub: sub.into(), data, ask: "", score }
}

type Uses = BTreeMap<String, (u32, i64)>;

/// Points for what was chosen before: often, and not long ago.
fn bonus(u: &Uses, id: &str, now: i64) -> i32 {
    u.get(id).map(|(n, t)| {
        let days = ((now - t) / 86_400).max(0) as f64;
        ((12.0 * (1.0 + *n as f64).log2()).min(60.0) * (0.5f64).powf(days / 45.0)) as i32
    }).unwrap_or(0)
}

/// Adds one use; the oldest are forgotten.
fn count(u: &mut Uses, id: &str, now: i64) {
    let e = u.entry(id.into()).or_insert((0, now));
    *e = (e.0.saturating_add(1), now);
    while u.len() > 300 {
        let Some(old) = u.iter().min_by_key(|x| x.1 .1).map(|x| x.0.clone()) else { return };
        u.remove(&old);
    }
}

fn remember(id: &str) {
    static LOCK: Mutex<()> = Mutex::new(());
    let _l = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut u: Uses = serde_json::from_value(crate::store::read_json_value(USE, json!({}))).unwrap_or_default();
    count(&mut u, id, chrono::Utc::now().timestamp());
    let _ = crate::store::write_json_value(USE, &json!(u));
}

static TOOLS: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());

/// Best of the name and of the other words, which count less.
fn named(q: &str, name: &str, other: &str) -> i32 {
    score(q, name).max(score(q, other) * 7 / 10).max(if other.is_empty() { 0 } else { score(q, &format!("{name} {other}")) * 6 / 10 })
}

fn find_apps(q: &str) -> Vec<Hit> {
    apps::all().iter().filter_map(|a| {
        let exe = a.path.rsplit('\\').next().unwrap_or("").rsplit_once('.').map(|x| x.0).unwrap_or("");
        let mut s = named(q, &a.name, exe);
        // Nobody looks for these by accident.
        let f = fold(&a.name);
        if (f.contains("uninstall") || f.contains("desinstall")) && !q.contains("install") { s -= 60; }
        (s > 0).then(|| hit("app", &a.name, if a.path.is_empty() { "Application".into() } else { a.path.clone() }, &a.id, s + 15))
    }).collect()
}

fn find_windows(q: &str) -> Vec<Hit> {
    apps::windows().into_iter().filter_map(|w| {
        let s = if q.is_empty() { 1 } else { named(q, &w.title, w.app.trim_end_matches(".exe")) };
        (s > 0).then(|| hit("window", w.title, format!("Fenêtre ouverte — {}", w.app), w.hwnd.to_string(), s))
    }).collect()
}

fn find_settings(q: &str) -> Vec<Hit> {
    let l = search::SETTINGS.iter().map(|x| ("url", "Paramètres Windows", x)).chain(search::CLASSIC.iter().map(|x| ("classic", "Outil de Windows", x)));
    l.filter_map(|(k, sub, (n, o, u))| {
        let s = if q.is_empty() { 1 } else { named(q, n, o) };
        let mut h = hit(if k == "url" { "url" } else { "file" }, *n, sub, *u, s - 8);
        if k == "classic" { h.kind = "classic"; }
        (s > 0).then_some(h)
    }).collect()
}

fn find_system(q: &str) -> Vec<Hit> {
    search::SYSTEM.iter().filter_map(|(id, n, o, ask)| {
        let s = named(q, n, o);
        (s >= 90).then(|| { let mut h = hit("sys", *n, "Système", *id, s - 5); h.ask = *ask; h })
    }).collect()
}

fn find_tools(q: &str) -> Vec<Hit> {
    let t = TOOLS.lock().unwrap_or_else(|e| e.into_inner());
    t.iter().filter_map(|(id, n)| { let s = if q.is_empty() { 1 } else { score(q, n) }; (s > 0).then(|| hit("tool", n, "Outil Toolityy", id, s)) }).collect()
}

fn calculate(q: &str) -> Vec<Hit> {
    let Some(v) = calc::eval(q) else { return vec![] };
    let mut l = vec![hit("copy", calc::show(v, true, true), "Résultat — Entrée pour copier", calc::show(v, true, false), 300)];
    if q.contains("0x") || q.contains("0b") || q.contains("0o") {
        for (b, n) in [(16, "Hexadécimal"), (2, "Binaire"), (8, "Octal")] { if let Some(t) = calc::in_base(v, b) { l.push(hit("copy", t.clone(), n, t, 299 - b as i32)); } }
    }
    l
}

fn convert(q: &str) -> Vec<Hit> {
    calc::convert(q).into_iter().enumerate().map(|(i, (v, u))| match u.strip_prefix('=') {
        Some(t) => hit("copy", t, "Conversion — Entrée pour copier", t, 300),
        None => hit("copy", format!("{} {u}", calc::show(v, true, true)), "Conversion — Entrée pour copier", calc::show(v, true, false), 290 - i as i32),
    }).collect()
}

fn dates(q: &str) -> Vec<Hit> {
    values::time(q, chrono::Local::now()).into_iter().enumerate().map(|(i, (v, l))| hit("copy", v.clone(), l, v, 280 - i as i32)).collect()
}

const SEARCH: [(&str, &str, &str); 6] = [
    ("google", "Google", "https://www.google.com/search?q="), ("duckduckgo", "DuckDuckGo", "https://duckduckgo.com/?q="), ("bing", "Bing", "https://www.bing.com/search?q="),
    ("qwant", "Qwant", "https://www.qwant.com/?q="), ("ecosia", "Ecosia", "https://www.ecosia.org/search?q="), ("startpage", "Startpage", "https://www.startpage.com/do/search?q="),
];

fn web(q: &str, o: &Value) -> Option<Hit> {
    let e = o["engine"].as_str().unwrap_or("google");
    let e = SEARCH.iter().find(|s| s.0 == e).unwrap_or(&SEARCH[0]);
    let mut h = hit("url", format!("Chercher « {q} »"), format!("Sur le web avec {}", e.1), format!("{}{}", e.2, values::encode(q)), 5);
    h.id = String::new(); // searches are not kept
    (!q.is_empty()).then_some(h)
}

/// "toolityy.com/x" or "https://…", not "fichier.txt" nor "3.14".
fn address(q: &str, sure: bool) -> Option<Hit> {
    let (host, full) = (q.split(['/', '?', '#']).next().unwrap_or(""), q.contains("://"));
    let tld = host.rsplit('.').next().unwrap_or("").split(':').next().unwrap_or("");
    const COMMON: [&str; 26] = ["com", "org", "net", "ca", "fr", "be", "ch", "io", "dev", "app", "eu", "info", "gov", "edu", "uk", "us", "de", "qc", "tv", "co", "ai", "me", "biz", "xyz", "online", "quebec"];
    let local = host.split(':').next() == Some("localhost") || host.split(':').next().unwrap_or("").parse::<std::net::Ipv4Addr>().is_ok();
    let looks = full || local || host.contains('.') && COMMON.contains(&tld.to_lowercase().as_str());
    if !full && host.split_once(':').map(|(_, p)| p.parse::<u16>().is_err()).unwrap_or(false) { return None; }
    if q.contains(' ') || q.is_empty() || !(looks || sure) || host.starts_with('.') { return None; }
    let u = if full { q.to_string() } else { format!("{}://{q}", if local { "http" } else { "https" }) };
    (u.starts_with("http://") || u.starts_with("https://")).then_some(())?;
    is_address(&u).then(|| { let mut h = hit("url", u.clone(), "Ouvrir cette adresse", u, 260); h.id = String::new(); h })
}

/// Bookmarks and snippets of the user. "{…}" is replaced with what follows the name.
fn own(q: &str, o: &Value) -> Vec<Hit> {
    let (f, mut out) = (fold(q), vec![]);
    let list = |k: &str| o[k].as_array().cloned().unwrap_or_default();
    for b in list("bookmarks") {
        let (n, t) = (b["name"].as_str().unwrap_or("").trim(), b["target"].as_str().unwrap_or("").trim());
        if n.is_empty() || t.is_empty() { continue; }
        let (n2, web) = (fold(n), is_address(t) && t.contains("://"));
        let kind = if web || is_address(t) { "url" } else { "file" };
        match t.find('{').and_then(|a| t[a..].find('}').map(|b| (a, a + b + 1))) {
            Some((a, b)) => {
                let what = t[a + 1..b - 1].trim();
                let rest = f.strip_prefix(&n2).filter(|r| r.starts_with(' ')).map(|r| q.chars().skip(q.chars().count() - r.chars().count()).collect::<String>().trim().to_string()).unwrap_or_default();
                if !rest.is_empty() {
                    let full = format!("{}{}{}", &t[..a], if web { values::encode(&rest) } else { rest.clone() }, &t[b..]);
                    let mut h = hit(kind, format!("{n} : {rest}"), full.clone(), full, 280);
                    h.id = String::new();
                    out.push(h);
                } else {
                    let s = score(&f, n);
                    if s > 0 { let mut h = hit("fill", n, format!("Écrivez ensuite : {what}"), format!("{n} "), s + 20); h.id = String::new(); out.push(h); }
                }
            }
            None => { let s = score(&f, n); if s > 0 { out.push(hit(kind, n, t, t, s + 20)); } }
        }
    }
    for x in list("snippets") {
        let (n, t) = (x["name"].as_str().unwrap_or("").trim(), x["text"].as_str().unwrap_or(""));
        let s = score(&f, n);
        if s > 0 && !t.is_empty() { out.push(hit("paste", n, t.chars().take(90).collect::<String>().replace(['\r', '\n'], " "), t, s + 20)); }
    }
    out
}

/// Answers while typing: nothing here reads a disk for long.
fn query(text: &str, o: &Value, u: &Uses) -> Vec<Hit> {
    let t = text.trim_start();
    let off = |k: &str| o["off"].as_array().map(|l| l.iter().any(|x| x == k)).unwrap_or(false);
    let now = chrono::Utc::now().timestamp();
    let after = |p: &str| t.strip_prefix(p).map(str::trim);
    let mut l: Vec<Hit>;
    let mut sorted = false;
    // The longest prefixes first.
    if let Some(q) = after("??") { return web(q, o).into_iter().collect(); }
    if let Some(q) = after("//") { return address(q, true).into_iter().collect(); }
    if after("!!").is_some() || after("?").is_some() || search_path(t) { return vec![]; } // answered apart
    if let Some(q) = after("%%") { return convert(q); }
    if let Some(q) = after("=") { l = calculate(q); l.extend(convert(q)); return l; }
    if let Some(q) = after("#") {
        return match values::generate(q) {
            Ok(v) => v.into_iter().map(|(v, l)| hit("copy", v.clone(), format!("{l} — Entrée pour copier"), v, 1)).collect(),
            Err(e) => vec![hit("info", e, "", "", 1)],
        };
    }
    if let Some(q) = after(">") {
        return if q.is_empty() { vec![] } else { vec![hit("cmd", q, "Exécuter cette commande", q, 1)] };
    }
    if let Some(q) = after(":") {
        return search::registry(q).into_iter().take(80).map(|(p, v)| match v {
            Some(v) => hit("copy", v.clone(), format!("{p} — Entrée pour copier"), v, 1),
            None => hit("reg", p.rsplit('\\').next().unwrap_or(&p), p.clone(), p.clone(), 1),
        }).collect();
    }
    if let Some(q) = after("!") {
        return search::services(q).into_iter().map(|s| hit("service", s.label, format!("{} — {}", s.name, if s.running { "démarré" } else { "arrêté" }), s.name, 1)).collect();
    }
    if let Some(q) = after(")") { return dates(q); }
    if let Some(q) = after(".") { let q = fold(q); l = if q.is_empty() { vec![] } else { find_apps(&q) }; }
    else if let Some(q) = after("<") { l = find_windows(&fold(q)); sorted = q.is_empty(); }
    else if let Some(q) = after("$") { l = find_settings(&fold(q)); sorted = q.is_empty(); }
    else if let Some(q) = after("@") { l = find_tools(&fold(q)); sorted = q.is_empty(); }
    else {
        let q = fold(t.trim());
        if q.is_empty() {
            // What is used the most, ready to open.
            l = apps::all().iter().filter_map(|a| { let h = hit("app", &a.name, "Application", &a.id, 0); let b = bonus(u, &h.id, now); (b > 0).then_some(Hit { score: b, ..h }) }).collect();
            l.sort_by_key(|h| -h.score);
            l.truncate(8);
            return l;
        }
        l = own(t.trim(), o);
        if !off("apps") { l.extend(find_apps(&q)); }
        if !off("windows") { l.extend(find_windows(&q)); }
        if !off("settings") && q.chars().count() > 1 { l.extend(find_settings(&q)); }
        if !off("system") && q.chars().count() > 1 { l.extend(find_system(&q)); }
        if !off("tools") && q.chars().count() > 1 { l.extend(find_tools(&q)); }
        if !off("calc") {
            if calc::looks_like(&q) { l.extend(calculate(t.trim())); }
            if q.starts_with(|c: char| c.is_ascii_digit() || c == '-') { l.extend(convert(t.trim())); }
        }
        if q.starts_with("heure ") || q == "heure" || q == "date" || q.starts_with("dans ") || q == "semaine" { l.extend(dates(if q == "date" { "" } else { t.trim() }).into_iter().take(6)); }
        if !off("web") { l.extend(address(t.trim(), false)); l.extend(web(t.trim(), o)); }
    }
    if !sorted {
        for h in &mut l { h.score += bonus(u, &h.id, now); }
        l.sort_by(|a, b| b.score.cmp(&a.score).then(a.title.len().cmp(&b.title.len())));
        l.truncate(MOST);
    }
    l
}

/// "C:\…", "~\…", "%TEMP%\…" and shares are browsed as folders.
fn search_path(t: &str) -> bool {
    let b = t.as_bytes();
    b.len() > 2 && b[0].is_ascii_alphabetic() && b[1] == b':' && matches!(b[2], b'\\' | b'/') || t.starts_with("~\\") || t.starts_with("~/") || t.starts_with("\\\\") || t.starts_with('%') && t[1..].contains("%\\")
}

fn files(text: &str, o: &Value) -> Vec<Hit> {
    let t = text.trim_start();
    let asked = t.strip_prefix('?').filter(|r| !r.starts_with('?'));
    let off = o["off"].as_array().map(|l| l.iter().any(|x| x == "files")).unwrap_or(false);
    let own = t.starts_with(['.', '<', '>', '=', '#', ':', '!', '$', ')', '@', '?']) || t.starts_with("//") || t.starts_with("%%");
    let q = match asked { Some(q) => q.trim(), None if search_path(t) => t, None if off || own || t.chars().count() < 3 => return vec![], None => t };
    let most = if asked.is_some() || search_path(t) { 60 } else { 8 };
    search::files(q).into_iter().take(most).map(|f| {
        let n = f.path.trim_end_matches('\\').rsplit('\\').next().unwrap_or(&f.path).to_string();
        hit(if f.dir { "folder" } else { "file" }, n, f.path.clone(), f.path, 1)
    }).collect()
}

fn text<'a>(a: &'a Value, k: &str, most: usize) -> Result<&'a str, String> {
    a[k].as_str().filter(|t| t.len() <= most && !t.contains('\0')).ok_or_else(|| "Demande non valable.".to_string())
}

/// `how`: open, admin, folder, copy, close.
fn run(app: &tauri::AppHandle, a: &Value) -> Result<Value, String> {
    let (kind, data, how) = (text(a, "kind", 20)?, text(a, "data", 200_000)?, text(a, "how", 20)?);
    let admin = how == "admin";
    let hide = || panel::hide(app, "launcher");
    if how == "copy" {
        hide();
        return advancedpaste::clip::Clip::open()?.set_text(data).map(|_| Value::Null);
    }
    // Hidden first: Windows then gives the front to what opens.
    let open = |r: Run| -> Result<Value, String> { r.open()?; hide(); Ok(Value::Null) };
    let show = |p: &str| { let mut r = Run::file("%SystemRoot%\\explorer.exe"); r.args = format!("/select,\"{}\"", p.replace('"', "")); r };
    let r = match (kind, how) {
        ("app", "folder") => {
            let l = apps::all();
            let p = l.iter().find(|x| x.id == data).map(|x| x.path.as_str()).filter(|p| !p.is_empty()).ok_or("Cette application n’a pas de dossier à montrer.")?;
            open(show(p))
        }
        ("app", _) => {
            if !apps::all().iter().any(|x| x.id == data) { return Err("Application introuvable.".into()); }
            open(Run { admin, ..Run::file(&format!("shell:AppsFolder\\{data}")) })
        }
        ("file" | "folder", "folder") => open(show(data)),
        ("file" | "folder", _) => open(Run { admin, ..Run::file(data) }),
        ("classic", _) => { if !search::CLASSIC.iter().any(|c| c.2 == data) { return Err("Outil inconnu.".into()); } open(Run { admin, ..Run::file(&format!("%SystemRoot%\\System32\\{data}")) }) }
        ("url", _) => { if !is_address(data) { return Err("Cette adresse n’est pas valable.".into()); } open(Run::file(data)) }
        ("cmd", _) => {
            let o = super::super::opts("launcher");
            let keep = o["keepOpen"].as_bool().unwrap_or(true);
            let mut r = Run { admin, ..Run::file(if o["shell"] == "powershell" { "%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" } else { "%SystemRoot%\\System32\\cmd.exe" }) };
            r.args = if o["shell"] == "powershell" { format!("-NoLogo {}-EncodedCommand {}", if keep { "-NoExit " } else { "" }, encoded(data)) } else { format!("/{} {data}", if keep { 'k' } else { 'c' }) };
            r.dir = "%USERPROFILE%".into();
            open(r)
        }
        ("window", _) => {
            let h = HWND(data.parse::<isize>().map_err(|_| "Fenêtre introuvable.")? as *mut _);
            if !apps::windows().iter().any(|w| w.hwnd == h.0 as isize) { return Err("Cette fenêtre est déjà fermée.".into()); }
            if how == "close" {
                unsafe { let _ = windows::Win32::UI::WindowsAndMessaging::PostMessageW(Some(h), windows::Win32::UI::WindowsAndMessaging::WM_CLOSE, WPARAM(0), LPARAM(0)); }
            } else { hide(); super::keyboard::run::bring(h); }
            Ok(Value::Null)
        }
        ("reg", _) => { search::regedit(data)?; hide(); Ok(Value::Null) }
        ("service", _) => open(Run::file("%SystemRoot%\\System32\\services.msc")),
        ("sys", _) => { hide(); search::system(data).map(|_| Value::Null) }
        ("paste", _) => {
            let t = data.to_string();
            hide();
            std::thread::spawn(move || if let Err(e) = advancedpaste::paste_text(&t, true) { super::keyboard::flash(&e); });
            Ok(Value::Null)
        }
        ("tool", _) => {
            let (id, action) = data.split_once('/').ok_or("Outil inconnu.")?;
            hide();
            if id == "main" { super::super::show_main(app); return Ok(Value::Null); }
            std::thread::sleep(std::time::Duration::from_millis(120)); // the popup leaves the screen first
            engine::run_action(id, action).map(|_| Value::Null)
        }
        _ => Err("Action inconnue.".into()),
    }?;
    // Only what the program itself proposed is learned.
    let id = a["id"].as_str().unwrap_or("");
    if how != "close" && id.len() < 600 && id == format!("{}:{data}", if kind == "folder" || kind == "classic" { "file" } else { kind }) { remember(id); }
    Ok(r)
}

/// PowerShell takes any command safely this way.
fn encoded(c: &str) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.encode(c.encode_utf16().flat_map(u16::to_le_bytes).collect::<Vec<u8>>())
}

pub fn call(app: &tauri::AppHandle, method: &str, args: Value) -> Result<Value, String> {
    let o = || super::super::opts("launcher");
    match method {
        "tools" => {
            let l = args["tools"].as_array().filter(|l| l.len() <= 200).ok_or("Liste non valable.")?;
            *TOOLS.lock().unwrap_or_else(|e| e.into_inner()) = l.iter().filter_map(|t| Some((t[0].as_str()?.to_string(), t[1].as_str()?.to_string()))).collect();
            Ok(Value::Null)
        }
        "query" => {
            let u: Uses = serde_json::from_value(crate::store::read_json_value(USE, json!({}))).unwrap_or_default();
            Ok(json!(query(text(&args, "text", 4000)?, &o(), &u)))
        }
        "files" => Ok(json!(files(text(&args, "text", 1000)?, &o()))),
        "icon" => {
            let (kind, data) = (text(&args, "kind", 20)?, text(&args, "data", 2000)?);
            Ok(json!(match kind { "app" => apps::icon(&format!("shell:AppsFolder\\{data}")), "file" | "folder" if !data.starts_with("\\\\") => apps::icon(data), _ => None }))
        }
        "run" => run(app, &args),
        "hide" => { panel::hide(app, "launcher"); Ok(Value::Null) }
        "forget" => crate::store::write_json_value(USE, &json!({})).map(|_| Value::Null).map_err(|e| e.to_string()),
        _ => Err("Action inconnue.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn q(t: &str, o: Value) -> Vec<Hit> { query(t, &o, &Uses::new()) }

    #[test]
    fn prefixes() {
        assert_eq!(q("=2+2", json!({}))[0].title, "4");
        assert_eq!(q("%% 1 km en m", json!({}))[0].data, "1000");
        assert_eq!(q("#md5 abc", json!({}))[0].data, "900150983cd24fb0d6963f7d28e17f72");
        assert_eq!((q("> dir /b", json!({}))[0].kind, q("> dir /b", json!({}))[0].data.as_str()), ("cmd", "dir /b"));
        assert_eq!(q("?? été & co", json!({ "engine": "bing" }))[0].data, "https://www.bing.com/search?q=%C3%A9t%C3%A9%20%26%20co");
        assert_eq!(q("//toolityy.com", json!({}))[0].data, "https://toolityy.com");
        assert!(q("$ affichage", json!({})).iter().any(|h| h.data == "ms-settings:display"));
        assert!(q(":HKCU\\", json!({})).iter().any(|h| h.kind == "reg") && q("!rpcss", json!({})).iter().any(|h| h.data == "RpcSs"));
        assert!(q("?x", json!({})).is_empty() && q("C:\\", json!({})).is_empty());
        assert!(q(")", json!({})).len() > 8);
        for t in ["", " ", "?", "=", "#", ">", ":", "!", "<", "$", ")", "@", ".", "//", "??", "%%", "!!", "%", "%é", "\\"] { q(t, json!({})); files(t, &json!({})); }
    }

    #[test]
    fn plain_words() {
        let l = q("12*3", json!({}));
        assert!(l[0].title == "36" && l.last().unwrap().kind == "url");
        assert!(q("eteindre", json!({})).iter().any(|h| h.data == "shutdown" && !h.ask.is_empty()));
        assert!(q("12*3", json!({ "off": ["calc", "web"] })).iter().all(|h| h.kind != "copy" && h.kind != "url"));
        assert_eq!(address("fichier.txt", false).is_none() as i32 + address("3.14", false).is_none() as i32 + address("javascript:alert(1)", true).is_none() as i32 + address("a b.com", true).is_none() as i32, 4);
        assert_eq!((address("localhost:3000/x", false).unwrap().data, address("a.ca", false).unwrap().data), ("http://localhost:3000/x".into(), "https://a.ca".into()));
    }

    #[test]
    fn bookmarks_and_snippets() {
        let o = json!({ "bookmarks": [{ "name": "Wiki", "target": "https://fr.wikipedia.org/w/index.php?search={mots}" }, { "name": "Docs", "target": "C:\\Docs" }], "snippets": [{ "name": "Signature", "text": "Bien à vous,\nZoé" }] });
        assert_eq!(q("wiki Été 1", o.clone())[0].data, "https://fr.wikipedia.org/w/index.php?search=%C3%89t%C3%A9%201");
        assert!(q("wik", o.clone()).iter().any(|h| h.kind == "fill" && h.data == "Wiki "));
        assert!(q("docs", o.clone()).iter().any(|h| h.kind == "file" && h.data == "C:\\Docs"));
        assert!(q("signa", o).iter().any(|h| h.kind == "paste" && h.data.contains('\n') && h.id.is_empty()));
    }

    #[test]
    fn learns_and_forgets() {
        let (mut u, now) = (Uses::new(), 1_000_000_000);
        for _ in 0..5 { count(&mut u, "app:x", now); }
        count(&mut u, "app:y", now);
        assert!(bonus(&u, "app:x", now) > bonus(&u, "app:y", now) && bonus(&u, "app:y", now) > 0 && bonus(&u, "app:z", now) == 0);
        assert!(bonus(&u, "app:x", now + 86_400 * 365) < bonus(&u, "app:y", now));
        for i in 0..400 { count(&mut u, &format!("app:{i}"), now + i); }
        assert!(u.len() == 300 && !u.contains_key("app:x") && u.contains_key("app:399"));
    }

    #[test]
    fn answers_fast() {
        apps::all();
        let t = std::time::Instant::now();
        for w in ["w", "wo", "wor", "word"] { q(w, json!({})); }
        assert!(t.elapsed().as_millis() < 2000, "{:?}", t.elapsed());
    }

    #[test]
    fn powershell_command_is_encoded() {
        assert_eq!(encoded("dir"), "ZABpAHIA");
    }
}