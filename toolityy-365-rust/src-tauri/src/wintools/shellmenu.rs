//! Entries in the Explorer right-click menu, for the current user only.
//!
//! Windows starts the program once per selected file with `--wt <tool> <verb> <path>`.
//! The copies hand their file to the running program, which groups them.

use std::sync::Mutex;
use std::time::{Duration, Instant};
use winreg::enums::{HKEY_CURRENT_USER, KEY_READ};
use winreg::RegKey;

pub const VERB_FLAG: &str = "--wt";
const CLASSES: &str = "Software\\Classes";

pub struct Verb {
    pub tool: &'static str,
    /// Letters and digits only.
    pub verb: &'static str,
    pub label: &'static str,
    /// "*" (all files), "Directory", "Directory\\Background", "Drive", or an extension such as ".zip".
    pub on: &'static [&'static str],
}

fn place(target: &str) -> String {
    match target.strip_prefix('.') {
        Some(_) => format!("{CLASSES}\\SystemFileAssociations\\{target}\\shell"),
        None => format!("{CLASSES}\\{target}\\shell"),
    }
}

fn key_name(v: &Verb) -> String {
    format!("Toolityy.{}.{}", v.tool, v.verb)
}

fn command(exe: &str, v: &Verb, target: &str) -> String {
    let what = if target.ends_with("Background") { "%V" } else { "%1" };
    format!("\"{exe}\" {VERB_FLAG} {} {} \"{what}\"", v.tool, v.verb)
}

/// Adds or removes these entries.
pub fn set(verbs: &[Verb], on: bool) -> Result<(), String> {
    let root = RegKey::predef(HKEY_CURRENT_USER);
    let exe = std::env::current_exe().map_err(|e| e.to_string())?.to_string_lossy().to_string();
    for v in verbs {
        for t in v.on {
            let path = format!("{}\\{}", place(t), key_name(v));
            if on {
                let write = || -> std::io::Result<()> {
                    let (k, _) = root.create_subkey(&path)?;
                    k.set_value("MUIVerb", &v.label)?;
                    k.set_value("Icon", &format!("\"{exe}\",0"))?;
                    k.set_value("MultiSelectModel", &"Player")?;
                    k.create_subkey("command")?.0.set_value("", &command(&exe, v, t))
                };
                write().map_err(|e| format!("Menu du clic droit : {e}"))?;
            } else if let Err(e) = root.delete_subkey_all(&path) {
                if e.kind() != std::io::ErrorKind::NotFound {
                    return Err(format!("Menu du clic droit : {e}"));
                }
            }
        }
    }
    unsafe {
        use windows::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};
        SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None);
    }
    Ok(())
}

/// Removes every entry of ours below `classes`, whatever tool or version wrote it.
fn clean_in(classes: &RegKey) {
    let mut places: Vec<String> = ["*", "Directory", "Directory\\Background", "Drive"].map(|p| format!("{p}\\shell")).to_vec();
    if let Ok(k) = classes.open_subkey_with_flags("SystemFileAssociations", KEY_READ) {
        places.extend(k.enum_keys().flatten().map(|e| format!("SystemFileAssociations\\{e}\\shell")));
    }
    for p in places {
        let Ok(k) = classes.open_subkey_with_flags(&p, KEY_READ) else { continue };
        for name in k.enum_keys().flatten().filter(|n| n.starts_with("Toolityy.")).collect::<Vec<_>>() {
            let _ = classes.delete_subkey_all(format!("{p}\\{name}"));
        }
    }
}

/// For the uninstaller.
pub fn clean() {
    if let Ok(k) = RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags(CLASSES, KEY_READ) {
        clean_in(&k);
    }
}

/// True when every entry is present and starts this copy of the program.
pub fn is_set(verbs: &[Verb]) -> bool {
    let root = RegKey::predef(HKEY_CURRENT_USER);
    let Ok(exe) = std::env::current_exe() else { return false };
    verbs.iter().all(|v| v.on.iter().all(|t| {
        root.open_subkey_with_flags(format!("{}\\{}\\command", place(t), key_name(v)), KEY_READ)
            .and_then(|k| k.get_value::<String, _>(""))
            .map(|c| c.eq_ignore_ascii_case(&command(&exe.to_string_lossy(), v, t)))
            .unwrap_or(false)
    }))
}

/// A tool that only adds right-click entries. They stay when the program closes, because
/// Windows starts it again from the menu, and go away when the tool is switched off.
pub struct MenuTool {
    id: &'static str,
    verbs: &'static [Verb],
}

impl MenuTool {
    pub fn create(id: &'static str, verbs: &'static [Verb]) -> Option<Box<dyn super::engine::Tool>> {
        if !is_set(verbs) {
            let _ = set(verbs, true);
        }
        Some(Box::new(MenuTool { id, verbs }))
    }
}

impl super::engine::Tool for MenuTool {
    /// The options only matter to the tool window.
    fn on_opts(&mut self, _opts: &serde_json::Value) -> bool { true }
}

impl Drop for MenuTool {
    fn drop(&mut self) {
        if !super::is_enabled(self.id) {
            let _ = set(self.verbs, false);
        }
    }
}

// ---------------------------------------------------------------------------
// Files sent by the menu
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Selection {
    pub tool: String,
    pub verb: String,
    pub files: Vec<String>,
}

struct Pending {
    sel: Selection,
    last: Instant,
}

static PENDING: Mutex<Vec<Pending>> = Mutex::new(Vec::new());
/// Windows starts the copies one after the other: wait for a short silence.
const QUIET: Duration = Duration::from_millis(500);

/// `tool`, `verb` and path from the command line.
pub fn from_args(args: &[String]) -> Option<(String, String, String)> {
    let i = args.iter().position(|a| a == VERB_FLAG)?;
    let name = |s: &String| (!s.is_empty() && s.len() < 40 && s.bytes().all(|b| b.is_ascii_alphanumeric())).then(|| s.clone());
    // `C:\` at the end of a quoted argument arrives as `C:"`.
    Some((name(args.get(i + 1)?)?, name(args.get(i + 2)?)?, args.get(i + 3)?.replace('"', "\\")))
}

/// Adds one file. True when it opens a new group, which the caller must follow with `collect`.
pub fn add(tool: &str, verb: &str, file: &str) -> bool {
    let mut all = PENDING.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(p) = all.iter_mut().find(|p| p.sel.tool == tool && p.sel.verb == verb) {
        if !p.sel.files.iter().any(|f| f == file) {
            p.sel.files.push(file.into());
        }
        p.last = Instant::now();
        return false;
    }
    all.push(Pending { sel: Selection { tool: tool.into(), verb: verb.into(), files: vec![file.into()] }, last: Instant::now() });
    true
}

/// Waits until no more file arrives, then returns the whole group.
pub fn collect(tool: &str, verb: &str) -> Option<Selection> {
    loop {
        {
            let mut all = PENDING.lock().unwrap_or_else(|e| e.into_inner());
            let i = all.iter().position(|p| p.sel.tool == tool && p.sel.verb == verb)?;
            if all[i].last.elapsed() >= QUIET {
                let mut s = all.remove(i).sel;
                s.files.sort_by_key(|f| f.to_lowercase());
                return Some(s);
            }
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const V: Verb = Verb { tool: "archives", verb: "here", label: "Extraire ici", on: &[".zip", "Directory\\Background"] };

    #[test]
    fn registry_places_and_commands() {
        assert_eq!(place(".zip"), "Software\\Classes\\SystemFileAssociations\\.zip\\shell");
        assert_eq!(place("Directory\\Background"), "Software\\Classes\\Directory\\Background\\shell");
        assert_eq!(command("C:\\a b\\t.exe", &V, ".zip"), "\"C:\\a b\\t.exe\" --wt archives here \"%1\"");
        assert!(command("t", &V, "Directory\\Background").ends_with("\"%V\""));
    }

    #[test]
    fn the_uninstaller_only_removes_our_entries() {
        let root = RegKey::predef(HKEY_CURRENT_USER);
        let path = format!("Software\\ToolityyTest\\clean{}", std::process::id());
        let (k, _) = root.create_subkey(&path).unwrap();
        let ours = ["*\\shell\\Toolityy.a.b", "Directory\\Background\\shell\\Toolityy.newplus\\shell\\01", "SystemFileAssociations\\.zip\\shell\\Toolityy.archives.here\\command"];
        let others = ["*\\shell\\Other", "SystemFileAssociations\\.zip\\shell\\open\\command", "Applications\\Toolityy.exe\\shell"];
        for p in ours.iter().chain(&others) { k.create_subkey(p).unwrap(); }
        clean_in(&k);
        let there = |p: &str| k.open_subkey(p).is_ok();
        let r = (ours.iter().any(|p| there(p)), others.iter().all(|p| there(p)));
        root.delete_subkey_all(&path).unwrap();
        let _ = root.delete_subkey("Software\\ToolityyTest");
        assert_eq!(r, (false, true));
    }

    #[test]
    fn command_line() {
        let a = |l: &[&str]| l.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(from_args(&a(&["x.exe", "--wt", "archives", "here", "C:\\a b.zip"])), Some(("archives".into(), "here".into(), "C:\\a b.zip".into())));
        assert_eq!(from_args(&a(&["x.exe", "--wt", "archives", "here", "C:\""])).unwrap().2, "C:\\");
        assert_eq!(from_args(&a(&["x.exe", "--wt", "../x", "here", "a"])), None);
        assert_eq!(from_args(&a(&["x.exe", "--wt", "archives"])), None);
        assert_eq!(from_args(&a(&["x.exe", "C:\\file.txt"])), None);
    }

    #[test]
    fn files_are_grouped() {
        assert!(add("t1", "v", "b"));
        assert!(!add("t1", "v", "A"));
        assert!(!add("t1", "v", "b"));
        assert_eq!(collect("t1", "v").unwrap().files, ["A", "b"]);
        assert_eq!(collect("t1", "v"), None);
    }
}
