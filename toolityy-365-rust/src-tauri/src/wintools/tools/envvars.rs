//! Environment variables of the user and of the PC, and profiles to apply in one click.
//!
//! Variables are read and written in the registry, without expanding %NAMES%. Those of the PC
//! go through `elevated.rs`. Every change is preceded by a copy of both lists.

use super::super::engine::Tool;
use crate::{elevated, store};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use winreg::enums::*;
use winreg::{RegKey, RegValue, HKEY};

const USER_KEY: &str = "Environment";
const MACHINE_KEY: &str = "SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment";
/// The editors of Windows refuse longer names.
const MAX_NAME: usize = 259;
/// Name, "=", value and the final zero.
const MAX_TOTAL: usize = 32_766;
const KEEP: usize = 20;
/// Windows does not start properly without these.
const NEEDED: [&str; 5] = ["path", "pathext", "comspec", "windir", "os"];
const STORE: &str = "wintools_env";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Var {
    name: String,
    value: String,
}

/// `value: None` deletes. `expected` is what the page showed: anything else means that
/// another program changed it meanwhile.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Change {
    name: String,
    value: Option<String>,
    #[serde(default)]
    expected: Option<String>,
}

fn check_name(n: &str) -> Result<(), String> {
    if n.trim().is_empty() {
        return Err("Donnez un nom.".into());
    }
    if n != n.trim() || n.contains('=') || n.chars().any(char::is_control) || n.encode_utf16().count() > MAX_NAME {
        return Err(format!("Nom non valable : {n}"));
    }
    Ok(())
}

fn check(name: &str, value: &str) -> Result<(), String> {
    check_name(name)?;
    if value.contains('\0') || name.encode_utf16().count() + 1 + value.encode_utf16().count() > MAX_TOTAL {
        return Err(format!("Valeur trop longue ou non valable : {name}"));
    }
    Ok(())
}

fn same(a: &str, b: &str) -> bool {
    a.to_lowercase() == b.to_lowercase()
}

fn text_of(v: &RegValue) -> Option<String> {
    if !matches!(v.vtype, REG_SZ | REG_EXPAND_SZ) {
        return None;
    }
    let w: Vec<u16> = v.bytes.chunks_exact(2).map(|b| u16::from_le_bytes([b[0], b[1]])).collect();
    let end = w.iter().position(|c| *c == 0).unwrap_or(w.len());
    Some(String::from_utf16_lossy(&w[..end]))
}

fn read_key(k: &RegKey) -> Vec<Var> {
    let mut l: Vec<Var> = k.enum_values().flatten().filter(|(n, _)| !n.is_empty()).filter_map(|(name, v)| Some(Var { name, value: text_of(&v)? })).collect();
    l.sort_by_key(|v| v.name.to_lowercase());
    l
}

fn read(root: HKEY, path: &str) -> Result<Vec<Var>, String> {
    match RegKey::predef(root).open_subkey_with_flags(path, KEY_READ) {
        Ok(k) => Ok(read_key(&k)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(format!("Variables illisibles : {e}")),
    }
}

/// Checks everything first, then writes. The caller made a copy.
fn apply(k: &RegKey, changes: &[Change]) -> Result<(), String> {
    let now = read_key(k);
    let find = |n: &str| now.iter().find(|v| same(&v.name, n)).map(|v| v.value.clone());
    for (i, c) in changes.iter().enumerate() {
        match &c.value {
            Some(v) => check(&c.name, v)?,
            None if NEEDED.contains(&c.name.to_lowercase().as_str()) && c.expected.is_some() && k.get_raw_value("ComSpec").is_ok() => {
                return Err(format!("{} est nécessaire à Windows : elle ne peut pas être supprimée.", c.name));
            }
            None => {}
        }
        if changes[..i].iter().any(|o| same(&o.name, &c.name)) {
            return Err(format!("{} est indiquée deux fois.", c.name));
        }
        if find(&c.name) != c.expected {
            return Err(format!("{} a changé entre-temps. Rechargez la liste.", c.name));
        }
        // A value of another type (number, list…) is not ours to replace.
        if c.expected.is_none() && k.get_raw_value(&c.name).is_ok() {
            return Err(format!("{} contient autre chose que du texte : elle n’est pas modifiée.", c.name));
        }
    }
    for c in changes {
        match &c.value {
            None => match k.delete_value(&c.name) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(format!("{} : {e}", c.name)),
                _ => {}
            },
            Some(v) => {
                // Same choice as Windows: a % makes a value to expand. One that already is stays so.
                let expand = v.contains('%') || k.get_raw_value(&c.name).map(|o| o.vtype == REG_EXPAND_SZ).unwrap_or(false);
                let bytes: Vec<u8> = v.encode_utf16().chain([0]).flat_map(u16::to_le_bytes).collect();
                k.set_raw_value(&c.name, &RegValue { bytes: bytes.into(), vtype: if expand { REG_EXPAND_SZ } else { REG_SZ } }).map_err(|e| format!("{} : {e}", c.name))?;
            }
        }
    }
    Ok(())
}

/// Runs with administrator rights: writes only the variables of the PC.
pub fn job_apply(payload: Value) -> Result<Value, String> {
    let changes: Vec<Change> = serde_json::from_value(payload["changes"].clone()).map_err(|_| "Demande invalide.")?;
    if changes.is_empty() || changes.len() > 1000 {
        return Err("Demande invalide.".into());
    }
    let k = RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey_with_flags(MACHINE_KEY, KEY_READ | KEY_SET_VALUE).map_err(|e| e.to_string())?;
    apply(&k, &changes).map(|_| Value::Null)
}

fn apply_user(changes: &[Change]) -> Result<(), String> {
    let k = RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags(USER_KEY, KEY_READ | KEY_SET_VALUE).map_err(|e| format!("Variables illisibles : {e}"))?;
    apply(&k, changes)
}

/// Tells open programs. Some answer slowly: never wait for them.
fn broadcast() {
    use windows::Win32::Foundation::{LPARAM, WPARAM};
    use windows::Win32::UI::WindowsAndMessaging::*;
    std::thread::spawn(|| unsafe {
        let name = windows::core::w!("Environment");
        SendMessageTimeoutW(HWND_BROADCAST, WM_SETTINGCHANGE, WPARAM(0), LPARAM(name.as_ptr() as isize), SMTO_ABORTIFHUNG, 1000, None);
    });
}

// ---------------------------------------------------------------------------
// Copies
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Copy {
    user: Vec<Var>,
    machine: Vec<Var>,
}

fn copy_dir() -> PathBuf {
    store::get_appdata_root().join("env-backups")
}

fn valid_copy(n: &str) -> bool {
    n.len() == 23 && n.starts_with("env_") && n.ends_with(".json") && n[4..18].bytes().all(|b| b.is_ascii_digit())
}

/// Newest first.
fn copies(dir: &Path) -> Vec<String> {
    let mut l: Vec<String> = fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.file_name().to_string_lossy().to_string()).filter(|n| valid_copy(n)).collect();
    l.sort_by(|a, b| b.cmp(a));
    l
}

fn read_copy(dir: &Path, name: &str) -> Result<Copy, String> {
    if !valid_copy(name) {
        return Err("Sauvegarde inconnue.".into());
    }
    serde_json::from_slice(&fs::read(dir.join(name)).map_err(|e| e.to_string())?).map_err(|_| "Sauvegarde illisible.".into())
}

fn keep_copy(dir: &Path, c: &Copy) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("Sauvegarde impossible : {e}"))?;
    if copies(dir).first().and_then(|n| read_copy(dir, n).ok()).as_ref() == Some(c) {
        return Ok(());
    }
    let name = format!("env_{}.json", chrono::Local::now().format("%Y%m%d%H%M%S"));
    store::write_atomic(&dir.join(name), &serde_json::to_vec(c).map_err(|e| e.to_string())?)?;
    for n in copies(dir).into_iter().skip(KEEP) {
        let _ = fs::remove_file(dir.join(n));
    }
    Ok(())
}

fn now() -> Result<Copy, String> {
    Ok(Copy { user: read(HKEY_CURRENT_USER, USER_KEY)?, machine: read(HKEY_LOCAL_MACHINE, MACHINE_KEY)? })
}

/// What turns `from` into `to`.
fn difference(from: &[Var], to: &[Var]) -> Vec<Change> {
    let get = |l: &[Var], n: &str| l.iter().find(|v| same(&v.name, n)).map(|v| v.value.clone());
    let gone = from.iter().filter(|v| get(to, &v.name).is_none()).map(|v| Change { name: v.name.clone(), value: None, expected: Some(v.value.clone()) });
    let set = to.iter().filter(|v| get(from, &v.name).as_ref() != Some(&v.value)).map(|v| Change { name: v.name.clone(), value: Some(v.value.clone()), expected: get(from, &v.name) });
    gone.chain(set).collect()
}

fn write(user: &[Change], machine: &[Change]) -> Result<(), String> {
    keep_copy(&copy_dir(), &now()?)?;
    // The PC first: if the user refuses the Windows prompt, nothing has changed.
    if !machine.is_empty() {
        elevated::run("env", json!({ "changes": machine }))?;
    }
    let r = if user.is_empty() { Ok(()) } else { apply_user(user) };
    broadcast();
    r
}

// ---------------------------------------------------------------------------
// Profiles
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Profile {
    id: String,
    name: String,
    vars: Vec<Var>,
}

/// The profile in force: what it wrote, and what was there before.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Applied {
    id: String,
    saved: Vec<Saved>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Saved {
    name: String,
    set: String,
    old: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Profiles {
    list: Vec<Profile>,
    applied: Option<Applied>,
}

fn load_profiles() -> Profiles {
    serde_json::from_value(store::read_json_value(STORE, json!({}))).unwrap_or_default()
}

fn save_profiles(p: &Profiles) -> Result<(), String> {
    store::write_json_value(STORE, &serde_json::to_value(p).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

fn check_profile(p: &Profile) -> Result<(), String> {
    check_name(&p.name)?;
    if p.id.is_empty() || p.id.len() > 40 || !p.id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        return Err("Profil non valable.".into());
    }
    for (i, v) in p.vars.iter().enumerate() {
        check(&v.name, &v.value)?;
        if p.vars[..i].iter().any(|o| same(&o.name, &v.name)) {
            return Err(format!("{} est indiquée deux fois.", v.name));
        }
    }
    Ok(())
}

fn plan_apply(p: &Profile, user: &[Var]) -> (Applied, Vec<Change>) {
    let saved: Vec<Saved> = p.vars.iter().map(|v| Saved { name: v.name.clone(), set: v.value.clone(), old: user.iter().find(|u| same(&u.name, &v.name)).map(|u| u.value.clone()) }).collect();
    let changes = saved.iter().map(|s| Change { name: s.name.clone(), value: Some(s.set.clone()), expected: s.old.clone() }).collect();
    (Applied { id: p.id.clone(), saved }, changes)
}

/// Puts back what was there. A value changed since then by someone else is left alone.
fn plan_undo(a: &Applied, user: &[Var]) -> (Vec<Change>, Vec<String>) {
    let (mut changes, mut left) = (Vec::new(), Vec::new());
    for s in &a.saved {
        let now = user.iter().find(|u| same(&u.name, &s.name)).map(|u| u.value.clone());
        if now.as_ref() == Some(&s.set) {
            if s.old != now {
                changes.push(Change { name: s.name.clone(), value: s.old.clone(), expected: now });
            }
        } else if now != s.old {
            left.push(s.name.clone());
        }
    }
    (changes, left)
}

/// Returns the names left as they are.
fn undo_profile(p: &mut Profiles) -> Result<Vec<String>, String> {
    let Some(a) = p.applied.clone() else { return Ok(Vec::new()) };
    let (changes, left) = plan_undo(&a, &read(HKEY_CURRENT_USER, USER_KEY)?);
    if !changes.is_empty() {
        write(&changes, &[])?;
    }
    p.applied = None;
    save_profiles(p)?;
    Ok(left)
}

fn apply_profile(p: &mut Profiles, id: &str) -> Result<(), String> {
    let prof = p.list.iter().find(|x| x.id == id).cloned().ok_or("Profil inconnu.")?;
    check_profile(&prof)?;
    let (applied, changes) = plan_apply(&prof, &read(HKEY_CURRENT_USER, USER_KEY)?);
    // Saved before writing: after a power cut, the old values are still known.
    p.applied = Some(applied);
    save_profiles(p)?;
    if changes.is_empty() {
        return Ok(());
    }
    if let Err(e) = write(&changes, &[]) {
        let _ = undo_profile(p);
        return Err(e);
    }
    Ok(())
}

fn view() -> Result<Value, String> {
    let (c, p) = (now()?, load_profiles());
    let intact = p.applied.as_ref().map(|a| a.saved.iter().all(|s| c.user.iter().any(|u| same(&u.name, &s.name) && u.value == s.set)));
    Ok(json!({ "user": c.user, "machine": c.machine, "profiles": p.list, "applied": p.applied.map(|a| a.id), "intact": intact, "copies": copies(&copy_dir()) }))
}

/// Used from its page only.
pub fn create(_opts: &Value) -> Option<Box<dyn Tool>> {
    None
}

pub fn call(_app: &tauri::AppHandle, method: &str, args: Value) -> Result<Value, String> {
    // Two clicks at once must not mix their changes.
    static BUSY: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _one = BUSY.lock().unwrap_or_else(|e| e.into_inner());
    let changes = |k: &str| -> Result<Vec<Change>, String> { if args[k].is_null() { Ok(Vec::new()) } else { serde_json::from_value(args[k].clone()).map_err(|_| "Demande invalide.".to_string()) } };
    let id = args["id"].as_str().unwrap_or("");
    match method {
        "read" => view(),
        "write" => {
            write(&changes("user")?, &changes("machine")?)?;
            view()
        }
        "compare" => {
            let (c, n) = (read_copy(&copy_dir(), args["name"].as_str().unwrap_or(""))?, now()?);
            Ok(json!({ "user": difference(&n.user, &c.user), "machine": difference(&n.machine, &c.machine) }))
        }
        "saveProfile" => {
            let new: Profile = serde_json::from_value(args["profile"].clone()).map_err(|_| "Profil non valable.")?;
            check_profile(&new)?;
            let mut p = load_profiles();
            let on = p.applied.as_ref().map(|a| a.id == new.id).unwrap_or(false);
            if on {
                undo_profile(&mut p)?;
            }
            let nid = new.id.clone();
            match p.list.iter_mut().find(|x| x.id == new.id) {
                Some(x) => *x = new,
                None => p.list.push(new),
            }
            save_profiles(&p)?;
            if on {
                apply_profile(&mut p, &nid)?;
            }
            view()
        }
        "applyProfile" => {
            let mut p = load_profiles();
            undo_profile(&mut p)?;
            apply_profile(&mut p, id)?;
            view()
        }
        "undoProfile" => {
            let left = undo_profile(&mut load_profiles())?;
            let mut v = view()?;
            v["left"] = json!(left);
            Ok(v)
        }
        "deleteProfile" => {
            let mut p = load_profiles();
            if p.applied.as_ref().map(|a| a.id == id).unwrap_or(false) {
                undo_profile(&mut p)?;
            }
            p.list.retain(|x| x.id != id);
            save_profiles(&p)?;
            view()
        }
        _ => Err("Action inconnue.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(n: &str, x: &str) -> Var {
        Var { name: n.into(), value: x.into() }
    }
    fn c(n: &str, x: Option<&str>, e: Option<&str>) -> Change {
        Change { name: n.into(), value: x.map(Into::into), expected: e.map(Into::into) }
    }

    #[test]
    fn names_and_values_are_checked() {
        assert!(check("JAVA_HOME", "C:\\x").is_ok());
        for n in ["", " a", "a=b", "a\nb", &"x".repeat(260)] {
            assert!(check(n, "").is_err(), "{n:?}");
        }
        assert!(check("A", &"x".repeat(MAX_TOTAL)).is_err());
        assert!(check("A", "x\0y").is_err());
    }

    #[test]
    fn writes_in_a_test_key() {
        let path = format!("Software\\ToolityyTest\\env{}", std::process::id());
        let root = RegKey::predef(HKEY_CURRENT_USER);
        let (k, _) = root.create_subkey(&path).unwrap();
        k.set_value("Num", &5u32).unwrap();
        apply(&k, &[c("A", Some("1"), None), c("P", Some("%A%;b"), None)]).unwrap();
        assert_eq!(read_key(&k), [v("A", "1"), v("P", "%A%;b")]);
        assert_eq!(k.get_raw_value("A").unwrap().vtype, REG_SZ);
        assert_eq!(k.get_raw_value("P").unwrap().vtype, REG_EXPAND_SZ);
        // Changed meanwhile: nothing is written, not even the valid part.
        assert!(apply(&k, &[c("B", Some("x"), None), c("a", Some("2"), Some("old"))]).is_err());
        assert!(k.get_raw_value("B").is_err());
        assert!(apply(&k, &[c("Num", Some("x"), None)]).is_err());
        assert!(apply(&k, &[c("X", Some("1"), None), c("x", Some("2"), None)]).is_err());
        // Stays expandable, and the name keeps its case.
        apply(&k, &[c("p", Some("b"), Some("%A%;b")), c("A", None, Some("1"))]).unwrap();
        assert_eq!(k.get_raw_value("P").unwrap().vtype, REG_EXPAND_SZ);
        assert_eq!(read_key(&k), [v("P", "b")]);
        // Where Windows keeps ComSpec, its own variables cannot go away.
        k.set_value("ComSpec", &"c").unwrap();
        assert!(apply(&k, &[c("Path", None, None)]).is_ok());
        assert!(apply(&k, &[c("comspec", None, Some("c"))]).is_err());
        drop(k);
        root.delete_subkey_all(&path).unwrap();
        let _ = root.delete_subkey("Software\\ToolityyTest");
    }

    #[test]
    fn a_copy_can_be_restored() {
        let (old, new) = ([v("A", "1"), v("B", "2")], [v("a", "9"), v("C", "3")]);
        assert_eq!(difference(&new, &old), [c("C", None, Some("3")), c("A", Some("1"), Some("9")), c("B", Some("2"), None)]);
        let d = std::env::temp_dir().join(format!("toolityy_env_{}", std::process::id()));
        let copy = Copy { user: old.to_vec(), machine: vec![] };
        keep_copy(&d, &copy).unwrap();
        keep_copy(&d, &copy).unwrap();
        let l = copies(&d);
        assert_eq!(l.len(), 1);
        assert_eq!(read_copy(&d, &l[0]).unwrap(), copy);
        assert!(read_copy(&d, "..\\x.json").is_err());
        fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn a_profile_gives_back_what_it_replaced() {
        let p = Profile { id: "p".into(), name: "Travail".into(), vars: vec![v("A", "new"), v("N", "x"), v("T", "t")] };
        let user = [v("a", "old"), v("Z", "z")];
        let (applied, changes) = plan_apply(&p, &user);
        assert_eq!(changes[0], c("A", Some("new"), Some("old")));
        assert_eq!(changes[1], c("N", Some("x"), None));
        // T was changed by hand since.
        let (undo, left) = plan_undo(&applied, &[v("a", "new"), v("N", "x"), v("T", "mine")]);
        assert_eq!(undo, [c("A", Some("old"), Some("new")), c("N", None, Some("x"))]);
        assert_eq!(left, ["T"]);
        // Nothing was written before a power cut: nothing to do.
        assert_eq!(plan_undo(&applied, &user), (vec![], vec![]));
        assert!(check_profile(&Profile { vars: vec![v("A", ""), v("a", "")], ..p }).is_err());
    }
}
