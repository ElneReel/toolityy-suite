//! Notifications of the system (new mail, reminders). A click brings the window
//! back and tells the page which notification it was.

#[tauri::command]
pub async fn notify_show(app: tauri::AppHandle, title: String, body: String, target: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || show(&app, &title, &body, &target)).await.map_err(|e| e.to_string())?
}

/// The text comes from strangers: short, on a few lines, without control characters.
fn tidy(s: &str, max: usize) -> String {
    let one: String = s.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let one = one.split_whitespace().collect::<Vec<_>>().join(" ");
    if one.chars().count() > max { format!("{}…", one.chars().take(max).collect::<String>()) } else { one }
}

#[cfg(windows)]
fn show(app: &tauri::AppHandle, title: &str, body: &str, target: &str) -> Result<(), String> {
    use std::collections::VecDeque;
    use std::sync::Mutex;
    use windows::core::{IInspectable, HSTRING};
    use windows::Data::Xml::Dom::XmlDocument;
    use windows::Foundation::TypedEventHandler;
    use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};

    const APP: &str = "com.toolityy.suite";
    // Released too early, a notification no longer answers to a click.
    static KEPT: Mutex<VecDeque<ToastNotification>> = Mutex::new(VecDeque::new());

    register(APP);
    let esc = |s: String| s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    let xml = format!(
        "<toast><visual><binding template=\"ToastGeneric\"><text>{}</text><text>{}</text></binding></visual></toast>",
        esc(tidy(title, 90)),
        esc(tidy(body, 220))
    );
    let made = (|| -> windows::core::Result<()> {
        let doc = XmlDocument::new()?;
        doc.LoadXml(&HSTRING::from(xml))?;
        let toast = ToastNotification::CreateToastNotification(&doc)?;
        let (app, target) = (app.clone(), target.to_string());
        toast.Activated(&TypedEventHandler::<ToastNotification, IInspectable>::new(move |_, _| {
            use tauri::Emitter;
            crate::wintools::show_main(&app);
            let _ = app.emit_to("main", "notify-open", target.clone());
            Ok(())
        }))?;
        ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(APP))?.Show(&toast)?;
        let mut kept = KEPT.lock().unwrap_or_else(|e| e.into_inner());
        kept.push_back(toast);
        while kept.len() > 30 {
            kept.pop_front();
        }
        Ok(())
    })();
    made.map_err(|e| format!("Notification impossible : {}", e.message()))
}

/// Windows shows notifications only for a program it knows by name.
#[cfg(windows)]
fn register(id: &str) {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        let hkcu = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER);
        if let Ok((k, _)) = hkcu.create_subkey(format!("Software\\Classes\\AppUserModelId\\{id}")) {
            let _ = k.set_value("DisplayName", &"Toolityy Suite");
        }
    });
}

#[cfg(target_os = "macos")]
fn show(_app: &tauri::AppHandle, title: &str, body: &str, _target: &str) -> Result<(), String> {
    // Given as arguments: the text can never be read as a script.
    std::process::Command::new("osascript")
        .args(["-e", "on run a", "-e", "display notification (item 2 of a) with title (item 1 of a)", "-e", "end run", "--"])
        .args([tidy(title, 90), tidy(body, 220)])
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[cfg(all(not(windows), not(target_os = "macos")))]
fn show(_app: &tauri::AppHandle, title: &str, body: &str, _target: &str) -> Result<(), String> {
    std::process::Command::new("notify-send")
        .args(["-a", "Toolityy Suite", "--"])
        .args([tidy(title, 90), tidy(body, 220)])
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    #[test]
    fn text_of_a_stranger_is_tidied() {
        assert_eq!(super::tidy("a\r\n\u{7}b   c", 90), "a b c");
        assert_eq!(super::tidy("éééé", 2), "éé…");
    }
}
