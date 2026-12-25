//! History of the copied texts, recorded for as long as the program runs.
//! Passwords marked as private by the program they come from never enter it.

use crate::store;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

const KEY: &str = "clipboard";
const OPTIONS: &str = "clipboard_opts";
const MAX_CHARS: usize = 50_000;
const MAX_UNPINNED: usize = 50;

#[derive(Clone, Serialize, Deserialize)]
pub struct Clip {
    id: String,
    text: String,
    #[serde(default)]
    pinned: bool,
    #[serde(default)]
    at: String,
    /// Length of the copied text when only its beginning is kept.
    #[serde(default, rename = "fullLength", skip_serializing_if = "Option::is_none")]
    full_length: Option<usize>,
}

#[derive(Serialize)]
pub struct ClipState {
    recording: bool,
    items: Vec<Clip>,
}

fn lock() -> MutexGuard<'static, ()> {
    static LOCK: Mutex<()> = Mutex::new(());
    LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

fn recording() -> bool {
    store::read_json_value(OPTIONS, json!({}))["record"].as_bool().unwrap_or(true)
}

fn load() -> Vec<Clip> {
    store::read_store(KEY, json!([])).as_array().map(|l| l.iter().filter_map(|x| serde_json::from_value(x.clone()).ok()).collect()).unwrap_or_default()
}

fn save(items: &[Clip]) -> Result<(), String> {
    store::write_store(KEY, &serde_json::to_value(items).map_err(|e| e.to_string())?)
}

fn add(items: &mut Vec<Clip>, text: &str, now: chrono::DateTime<chrono::Utc>) {
    let length = text.chars().count();
    let kept: String = text.chars().take(MAX_CHARS).collect();
    let pinned = items.iter().position(|x| x.text == kept).map(|i| items.remove(i).pinned).unwrap_or(false);
    items.insert(0, Clip { id: format!("c_{}", now.timestamp_micros()), text: kept, pinned, at: now.to_rfc3339(), full_length: (length > MAX_CHARS).then_some(length) });
    let mut free = 0;
    items.retain(|x| {
        free += usize::from(!x.pinned);
        x.pinned || free <= MAX_UNPINNED
    });
    items.sort_by_key(|x| !x.pinned);
}

/// Changes with every copy, where the system counts them.
#[cfg(windows)]
fn sequence() -> Option<u32> {
    Some(unsafe { windows::Win32::System::DataExchange::GetClipboardSequenceNumber() })
}
#[cfg(not(windows))]
fn sequence() -> Option<u32> {
    None
}

pub fn start() {
    std::thread::spawn(|| {
        let (mut seen, mut last) = (None, String::new());
        loop {
            std::thread::sleep(Duration::from_millis(if cfg!(windows) { 700 } else { 2000 }));
            let now = sequence();
            if now.is_some() && now == seen {
                continue;
            }
            seen = now;
            if !recording() {
                continue;
            }
            let text = crate::crypto_fs::read_from_clipboard();
            if text.trim().is_empty() || (now.is_none() && text == last) {
                continue;
            }
            let _guard = lock();
            let mut items = load();
            add(&mut items, &text, chrono::Utc::now());
            if let Err(e) = save(&items) {
                eprintln!("Historique des copies non enregistré : {e}");
            }
            last = text;
        }
    });
}

#[tauri::command]
pub async fn clip_state() -> Result<ClipState, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let _guard = lock();
        ClipState { recording: recording(), items: load() }
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn clip_set_recording(on: bool) -> Result<(), String> {
    store::write_json_value(OPTIONS, &json!({ "record": on }))
}

/// `action`: "pin", "unpin", "delete" on one text, or "clear" for all those that are not pinned.
#[tauri::command]
pub async fn clip_change(action: String, id: Option<String>) -> Result<ClipState, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock();
        let mut items = load();
        change(&mut items, &action, id.as_deref().unwrap_or(""));
        save(&items)?;
        Ok(ClipState { recording: recording(), items })
    })
    .await
    .map_err(|e| e.to_string())?
}

fn change(items: &mut Vec<Clip>, action: &str, id: &str) {
    match action {
        "pin" | "unpin" => items.iter_mut().filter(|x| x.id == id).for_each(|x| x.pinned = action == "pin"),
        "delete" => items.retain(|x| x.id != id),
        "clear" => items.retain(|x| x.pinned),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_pinned_texts_limits_the_others_and_says_when_a_text_is_cut() {
        let mut l = Vec::new();
        let t = |i: i64| chrono::DateTime::from_timestamp(1_700_000_000 + i, 0).unwrap();
        add(&mut l, "garder", t(0));
        let id = l[0].id.clone();
        change(&mut l, "pin", &id);
        for i in 1..80 {
            add(&mut l, &format!("texte {i}"), t(i));
        }
        assert_eq!((l.len(), l[0].text.as_str(), l[1].text.as_str()), (MAX_UNPINNED + 1, "garder", "texte 79"));
        add(&mut l, "texte 70", t(90));
        assert_eq!((l.len(), l[1].text.as_str()), (MAX_UNPINNED + 1, "texte 70"));
        add(&mut l, &"é".repeat(MAX_CHARS + 5), t(91));
        assert_eq!((l[1].full_length, l[1].text.chars().count()), (Some(MAX_CHARS + 5), MAX_CHARS));
        change(&mut l, "clear", "");
        assert_eq!(l.len(), 1);
        // Entries written by earlier versions.
        let old: Clip = serde_json::from_value(json!({ "id": "c_1", "text": "a", "pinned": true, "at": "2026-01-01" })).unwrap();
        assert!(old.full_length.is_none());
    }
}
