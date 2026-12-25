//! Backup of the personal data in one file, and its restoration. The file is not
//! encrypted: no password, no token and nothing of the vault goes in.
use crate::mail_engine::MailAccountStored;
use crate::store;
use serde_json::{json, Map, Value};
use std::fs;
use std::path::{Path, PathBuf};

/// Lists of objects that have an `id`.
const LISTS: [(&str, &str); 6] = [
    ("contacts", "Contacts"),
    ("calendar", "Rendez-vous"),
    ("notes", "Notes"),
    ("tasks", "Tâches"),
    ("mail_drafts", "Brouillons et messages en attente"),
    ("clipboard", "Textes épinglés"),
];
const OBJECTS: [&str; 2] = ["settings", "mail_prefs"];

fn is_damaged(key: &str) -> bool {
    let p = store::get_appdata_root().join(format!("{key}.json"));
    p.exists() && fs::read_to_string(&p).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).is_none()
}

fn list_of(key: &str) -> Vec<Value> {
    store::read_store(key, json!([])).as_array().cloned().unwrap_or_default()
}

/// A message waiting to be sent travels as a draft: a restored backup never sends anything.
fn as_draft(id: &str, account: &str, p: &Value) -> Value {
    let s = |k: &str| p[k].as_str().unwrap_or("").to_string();
    json!({
        "id": format!("draft_{id}"), "accountId": account, "to": s("to"), "cc": s("cc"), "bcc": s("bcc"), "fromOverride": s("fromOverride"),
        "priority": if s("priority").is_empty() { "normal".into() } else { s("priority") }, "requestReadReceipt": p["requestReadReceipt"] == true,
        "subject": s("subject"), "body": s("text"), "attachmentPaths": p["attachmentPaths"].as_array().cloned().unwrap_or_default(),
        "inReplyTo": s("inReplyTo"), "references": s("references"), "updatedAt": chrono::Utc::now().to_rfc3339()
    })
}

fn bundle(strict: bool) -> Result<Value, String> {
    let mut out = Map::new();
    out.insert("app".into(), json!("Toolityy Suite"));
    out.insert("version".into(), json!(env!("CARGO_PKG_VERSION")));
    out.insert("exportedAt".into(), json!(chrono::Utc::now().to_rfc3339()));
    for key in LISTS.iter().map(|l| l.0).chain(OBJECTS) {
        if strict && is_damaged(key) {
            return Err(format!("Le fichier « {key}.json » de Toolityy est abîmé : la sauvegarde serait incomplète, elle n’a pas été faite."));
        }
    }
    for (key, _) in LISTS {
        let mut l = list_of(key);
        // Only the texts the user chose to keep go in.
        if key == "clipboard" {
            l.retain(|x| x["pinned"] == true);
        }
        if key == "mail_drafts" {
            for it in crate::mail_queue::waiting() {
                l.push(as_draft(&it.id, &it.account_id, &serde_json::to_value(&it.payload).map_err(|e| e.to_string())?));
            }
            for it in list_of("mail_outbox") {
                l.push(as_draft(it["id"].as_str().unwrap_or("ancien"), it["accountId"].as_str().unwrap_or(""), &it["payload"]));
            }
        }
        out.insert(key.into(), json!(l));
    }
    for key in OBJECTS {
        out.insert(key.into(), store::read_json_value(key, json!({})));
    }
    let mut accounts: Vec<MailAccountStored> = match store::read_list_strict("accounts") {
        Ok(l) => l,
        Err(e) if strict => return Err(e),
        Err(_) => Vec::new(),
    };
    accounts.iter_mut().for_each(|a| a.password_enc.clear());
    out.insert("mail_accounts".into(), serde_json::to_value(accounts).map_err(|e| e.to_string())?);
    Ok(Value::Object(out))
}

fn write_bundle(path: &Path, v: &Value) -> Result<(), String> {
    store::write_atomic(path, serde_json::to_string_pretty(v).map_err(|e| e.to_string())?.as_bytes())
}

pub fn export(path: &str) -> Result<(), String> {
    write_bundle(Path::new(path), &bundle(true)?)
}

fn read_bundle(path: &str) -> Result<(Value, Vec<MailAccountStored>), String> {
    let txt = fs::read_to_string(path).map_err(|e| format!("Fichier illisible : {e}"))?;
    let v: Value = serde_json::from_str(txt.trim_start_matches('\u{feff}')).map_err(|_| "Ce fichier est abîmé ou n’est pas une sauvegarde Toolityy.".to_string())?;
    if !matches!(v["app"].as_str(), Some("Toolityy Suite" | "Toolityy 365")) {
        return Err("Fichier de sauvegarde Toolityy non reconnu.".into());
    }
    let bad = |k: &str| format!("La partie « {k} » de cette sauvegarde est abîmée. Rien n’a été changé.");
    for (k, label) in LISTS {
        match &v[k] {
            Value::Null => {}
            Value::Array(l) if l.iter().all(|x| x["id"].as_str().is_some_and(|s| !s.is_empty()) || (x.is_object() && x["id"].is_number())) => {}
            _ => return Err(bad(label)),
        }
    }
    for k in OBJECTS {
        if !v[k].is_null() && !v[k].is_object() {
            return Err(bad(k));
        }
    }
    let accounts = if v["mail_accounts"].is_null() { Vec::new() } else { serde_json::from_value(v["mail_accounts"].clone()).map_err(|_| bad("Comptes e-mail"))? };
    Ok((v, accounts))
}

/// What the file holds, shown to the user before anything is replaced.
pub fn check(path: &str) -> Result<Value, String> {
    let (v, accounts) = read_bundle(path)?;
    let mut content: Vec<(String, usize)> = LISTS.iter().filter_map(|(k, label)| v[*k].as_array().map(|l| (label.to_string(), l.len()))).collect();
    if !v["mail_accounts"].is_null() {
        content.push(("Comptes e-mail (sans mot de passe)".into(), accounts.len()));
    }
    Ok(json!({ "exportedAt": v["exportedAt"].as_str().unwrap_or(""), "content": content }))
}

/// `first`, then what `then` has in addition.
fn merged(first: Vec<Value>, then: Vec<Value>) -> Vec<Value> {
    let ids: std::collections::HashSet<String> = first.iter().map(|x| x["id"].to_string()).collect();
    first.into_iter().chain(then.into_iter().filter(|x| !ids.contains(&x["id"].to_string()))).collect()
}

/// Events of an online calendar connected here stay as they are: the server decides.
/// The others come from the backup, as events of this computer.
fn merge_calendar(saved: Vec<Value>, now: Vec<Value>, online: &[Value]) -> Vec<Value> {
    let connected = |e: &Value| e["calId"].as_str().is_some_and(|c| online.iter().any(|o| o["id"] == c));
    let kept: Vec<Value> = now.into_iter().filter(|e| connected(e)).collect();
    let mut back: Vec<Value> = saved.into_iter().filter(|e| !connected(e)).collect();
    for e in &mut back {
        if let Some(o) = e.as_object_mut() {
            o.remove("calId");
        }
    }
    merged(kept, back)
}

/// Returns the copy of the data that were there before.
pub fn import(path: &str) -> Result<PathBuf, String> {
    let (v, accounts) = read_bundle(path)?;
    let dir = store::get_appdata_root().join("avant-restauration");
    fs::create_dir_all(&dir).map_err(|e| format!("Copie des données actuelles impossible, rien n’a été changé : {e}"))?;
    let stamp = chrono::Local::now().format("%Y-%m-%d_%Hh%Mm%S").to_string();
    let safe = dir.join(format!("Toolityy-{stamp}.json"));
    write_bundle(&safe, &bundle(false)?).map_err(|e| format!("Copie des données actuelles impossible, rien n’a été changé : {e}"))?;
    for key in LISTS.iter().map(|l| l.0).chain(OBJECTS).filter(|k| is_damaged(k)) {
        let _ = fs::copy(store::get_appdata_root().join(format!("{key}.json")), dir.join(format!("{key}-{stamp}.json")));
    }
    let failed = |e: String| format!("{e}. La restauration est incomplète : vos anciennes données sont dans {}", safe.display());
    for (key, _) in LISTS {
        let Some(saved) = v[key].as_array().cloned() else { continue };
        let next = match key {
            "calendar" => merge_calendar(saved, list_of(key), &list_of("calendars_online")),
            // Nothing being written or kept here is lost.
            "mail_drafts" | "clipboard" => merged(saved, list_of(key)),
            _ => saved,
        };
        store::write_store(key, &json!(next)).map_err(failed)?;
    }
    for key in OBJECTS {
        if v[key].is_object() {
            store::write_store(key, &v[key]).map_err(failed)?;
        }
    }
    if !accounts.is_empty() {
        let mut here: Vec<MailAccountStored> = store::read_list_strict("accounts").map_err(failed)?;
        for mut a in accounts {
            // A backup never holds a password, whatever the file says.
            a.password_enc.clear();
            match here.iter_mut().find(|x| x.id == a.id || x.email.eq_ignore_ascii_case(&a.email)) {
                Some(x) if x.signature.is_empty() && x.signature_html.is_empty() => {
                    x.signature = a.signature;
                    x.signature_html = a.signature_html;
                }
                Some(_) => {}
                None => here.push(a),
            }
        }
        store::write_list_strict("accounts", &here).map_err(failed)?;
    }
    Ok(safe)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backup_has_no_password_and_comes_back() {
        let d = store::get_appdata_root();
        let acc = json!([{ "id": "a1", "name": "Moi", "email": "moi@ex.fr", "provider": "custom", "imapHost": "h", "imapPort": 993, "imapSecure": true,
            "smtpHost": "h", "smtpPort": 465, "smtpSecure": true, "signature": "Bien à vous", "password_enc": "SECRETSECRET" }]);
        fs::write(d.join("accounts.json"), acc.to_string()).unwrap();
        store::write_store("notes", &json!([{ "id": "n1", "title": "Avant" }])).unwrap();
        let f = d.join("sauvegarde.json").to_string_lossy().to_string();
        export(&f).unwrap();
        assert!(!fs::read_to_string(&f).unwrap().contains("SECRETSECRET"));
        store::write_store("notes", &json!([{ "id": "n2", "title": "Après" }])).unwrap();
        let safe = import(&f).unwrap();
        assert_eq!(store::read_store("notes", json!([]))[0]["title"], "Avant");
        assert!(fs::read_to_string(safe).unwrap().contains("Après"));
        // The account that is here keeps its password.
        let l: Vec<MailAccountStored> = store::read_list_strict("accounts").unwrap();
        assert_eq!((l.len(), l[0].password_enc.as_str()), (1, "SECRETSECRET"));

        fs::write(&f, r#"{"app":"Toolityy Suite","notes":[{"id":"x"}],"contacts":"zut"}"#).unwrap();
        assert!(import(&f).is_err());
        assert_eq!(store::read_store("notes", json!([]))[0]["title"], "Avant");
    }

    #[test]
    fn backup_leaves_online_events_alone() {
        let online = [json!({ "id": "c1" })];
        let now = vec![json!({ "id": "1", "calId": "c1", "title": "serveur" }), json!({ "id": "2", "title": "local" })];
        let saved = vec![json!({ "id": "1", "calId": "c1", "title": "vieux" }), json!({ "id": "3", "calId": "parti" })];
        let l = merge_calendar(saved, now, &online);
        assert_eq!(l, vec![json!({ "id": "1", "calId": "c1", "title": "serveur" }), json!({ "id": "3" })]);
    }
}
