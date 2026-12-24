//! "New from a template" in the right-click menu of folders and of the desktop.
//!
//! The menu is a list of registry entries for the current user (a key with `SubCommands` and its
//! own `shell` key gives a submenu). A thread follows the templates folder and rewrites them.

use super::super::engine::Tool;
use super::super::shellmenu::{Selection, VERB_FLAG};
use super::powerrename::{date_token, split_name, system_time};
use crate::{elevated, store};
use serde::Deserialize;
use serde_json::{json, Value};
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::{fs, io};
use windows::core::HSTRING;
use windows::Win32::Foundation::{CloseHandle, HANDLE, SYSTEMTIME, WAIT_OBJECT_0};
use windows::Win32::Storage::FileSystem::{FindCloseChangeNotification, FindFirstChangeNotificationW, FindNextChangeNotification, FILE_NOTIFY_CHANGE_ATTRIBUTES, FILE_NOTIFY_CHANGE_DIR_NAME, FILE_NOTIFY_CHANGE_FILE_NAME};
use windows::Win32::System::Threading::{CreateEventW, SetEvent, WaitForMultipleObjects, WaitForSingleObject, INFINITE};
use windows::Win32::UI::Shell::*;
use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_SET_VALUE};
use winreg::RegKey;

const BACKGROUND: &str = "Software\\Classes\\Directory\\Background";
const MENU: &str = "shell\\Toolityy.newplus";
const LABEL: &str = "Nouveau depuis un modèle";
/// Windows shows 16 entries in such a submenu; two are ours.
const MAX_MENU: usize = 14;
/// Same mark as PowerToys: both programs understand each other.
const NEW_HANDLER: &str = "ShellEx\\ContextMenuHandlers\\New";
const HIDDEN_MARK: &str = "disabled_";

#[derive(Debug, Clone, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Opts {
    /// Empty: a folder of the program.
    folder: String,
    hide_extension: bool,
    hide_digits: bool,
    variables: bool,
    hide_windows_new: bool,
}

impl Default for Opts {
    fn default() -> Self {
        Opts { folder: String::new(), hide_extension: true, hide_digits: true, variables: false, hide_windows_new: false }
    }
}

fn opts(v: &Value) -> Opts {
    serde_json::from_value(v.clone()).unwrap_or_default()
}

fn folder(o: &Opts) -> PathBuf {
    let p = PathBuf::from(&o.folder);
    if p.is_absolute() { p } else { store::get_appdata_root().join("modeles") }
}

/// The folder, with a few examples the first time.
fn ensure_folder(o: &Opts) -> Result<PathBuf, String> {
    let d = folder(o);
    if d.is_dir() {
        return Ok(d);
    }
    let make = || -> io::Result<()> {
        fs::create_dir_all(d.join("03. Dossier de projet\\Documents"))?;
        fs::create_dir_all(d.join("03. Dossier de projet\\Images"))?;
        fs::write(d.join("01. Document texte.txt"), "")?;
        fs::write(d.join("02. Note du $DD-$MM-$YYYY.txt"), "Les codes de date du nom sont remplacés si vous l’avez choisi dans les réglages.\r\n")
    };
    make().map_err(|e| format!("Dossier des modèles impossible à créer : {e}"))?;
    Ok(d)
}

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

/// "01. Lettre.docx" → "Lettre.docx". A name made of digits only is kept.
fn without_digits(name: &str, is_dir: bool) -> &str {
    let (stem, ext) = split_name(name);
    if stem.bytes().all(|b| b.is_ascii_digit()) && (!is_dir || ext.is_empty()) {
        return name;
    }
    let r = name.trim_start_matches(|c: char| c.is_ascii_digit());
    if r.len() == name.len() {
        return name;
    }
    if let Some(x) = r.strip_prefix('.') { x.strip_prefix(' ').unwrap_or(x) } else if let Some(x) = r.strip_prefix(' ') { x.strip_prefix('.').unwrap_or(x) } else { r }
}

/// Dates, %NAMES% and $PARENT_FOLDER_NAME.
fn resolve(name: &str, parent: &str, t: &SYSTEMTIME) -> String {
    let (mut out, mut s) = (String::new(), name);
    while let Some(i) = s.find(['$', '%']) {
        out.push_str(&s[..i]);
        let r = &s[i + 1..];
        if s[i..].starts_with('%') {
            if let Some((v, n)) = r.find('%').and_then(|e| Some((std::env::var(&r[..e]).ok()?, e))) {
                out.push_str(&v);
                s = &r[n + 1..];
                continue;
            }
            out.push('%');
        } else if let Some(rest) = r.strip_prefix("PARENT_FOLDER_NAME") {
            out.push_str(parent);
            s = rest;
            continue;
        } else if let Some((n, v)) = date_token(r, t) {
            out.push_str(&v);
            s = &r[n..];
            continue;
        } else {
            out.push('$');
        }
        s = r;
    }
    out.push_str(s);
    let out: String = out.chars().map(|c| if "/\\:*?\"<>|".contains(c) { ' ' } else { c }).collect();
    let out = out.trim_end_matches([' ', '.']);
    if out.is_empty() { name.into() } else { out.into() }
}

/// "x.txt", "x (1).txt", "x (2).txt"…
fn unique(p: PathBuf, is_dir: bool) -> PathBuf {
    let name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let (stem, ext) = if is_dir { (name.as_str(), "") } else { split_name(&name) };
    let mut free = p.clone();
    let mut n = 1;
    while fs::symlink_metadata(&free).is_ok() {
        free = p.with_file_name(format!("{stem} ({n}){ext}"));
        n += 1;
    }
    free
}

fn hidden(m: &fs::Metadata) -> bool {
    m.file_attributes() & 6 != 0
}

#[derive(Debug, Clone, PartialEq)]
struct Template {
    name: String,
    title: String,
    dir: bool,
}

fn templates(d: &Path, o: &Opts) -> Vec<Template> {
    let mut l: Vec<Template> = fs::read_dir(d).into_iter().flatten().flatten().filter_map(|e| {
        let m = fs::metadata(e.path()).ok().filter(|m| !hidden(m))?;
        let name = e.file_name().into_string().ok()?;
        let title = if o.hide_digits { without_digits(&name, m.is_dir()) } else { &name };
        let title = if o.hide_extension && !m.is_dir() { split_name(title).0 } else { title };
        Some(Template { title: title.into(), dir: m.is_dir(), name })
    }).collect();
    l.sort_by(|a, b| unsafe { StrCmpLogicalW(&HSTRING::from(&a.name), &HSTRING::from(&b.name)) }.cmp(&0));
    l
}

// ---------------------------------------------------------------------------
// Copy
// ---------------------------------------------------------------------------

fn copy_all(from: &Path, to: &Path) -> io::Result<()> {
    if !from.is_dir() {
        return fs::copy(from, to).map(|_| ());
    }
    // The list first: a folder may be copied inside itself.
    let inside: Vec<_> = fs::read_dir(from)?.collect::<io::Result<_>>()?;
    fs::create_dir(to)?;
    inside.iter().try_for_each(|e| copy_all(&e.path(), &to.join(e.file_name())))
}

/// Names inside a copied folder, from the top so that $PARENT_FOLDER_NAME is already right.
fn resolve_inside(d: &Path, t: &SYSTEMTIME) {
    let parent = d.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let inside: Vec<PathBuf> = fs::read_dir(d).into_iter().flatten().flatten().map(|e| e.path()).collect();
    for mut p in inside {
        let (Ok(m), Some(name)) = (fs::metadata(&p), p.file_name().and_then(|n| n.to_str()).map(str::to_string)) else { continue };
        let new = resolve(&name, &parent, t);
        if !hidden(&m) && !new.eq_ignore_ascii_case(&name) {
            let to = unique(p.with_file_name(new), m.is_dir());
            if fs::rename(&p, &to).is_ok() {
                p = to;
            }
        }
        if m.is_dir() {
            resolve_inside(&p, t);
        }
    }
}

/// The new file is dated from now, not from the template.
fn touch(p: &Path) {
    const BACKUP_SEMANTICS: u32 = 0x0200_0000;
    const WRITE_ATTRIBUTES: u32 = 0x100;
    if p.is_dir() {
        fs::read_dir(p).into_iter().flatten().flatten().for_each(|e| touch(&e.path()));
    }
    if let Ok(f) = fs::OpenOptions::new().access_mode(WRITE_ATTRIBUTES).custom_flags(BACKUP_SEMANTICS).open(p) {
        let _ = f.set_modified(std::time::SystemTime::now());
    }
}

fn copy_template(src: &Path, dir: &Path, o: &Opts, t: &SYSTEMTIME) -> Result<PathBuf, String> {
    let name = src.file_name().and_then(|n| n.to_str()).ok_or("Modèle inconnu.")?;
    let is_dir = src.is_dir();
    let mut new = if o.hide_digits { without_digits(name, is_dir) } else { name }.to_string();
    if o.variables {
        let parent = dir.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        new = resolve(&new, &parent, t);
    }
    let to = unique(dir.join(new), is_dir);
    if let Err(e) = copy_all(src, &to) {
        // Only what we have just created.
        let _ = if is_dir { fs::remove_dir_all(&to) } else { fs::remove_file(&to) };
        return Err(format!("Copie impossible : {e}"));
    }
    if o.variables && is_dir {
        resolve_inside(&to, t);
    }
    touch(&to);
    Ok(to)
}

/// Selects the new item in the Explorer, ready to be renamed.
fn rename_in_explorer(p: &Path) {
    use windows::Win32::System::Com::*;
    let p = p.to_path_buf();
    std::thread::spawn(move || unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        SHChangeNotify(SHCNE_CREATE, SHCNF_PATHW | SHCNF_FLUSH, Some(HSTRING::from(p.as_os_str()).as_ptr() as _), None);
        let desktop = dirs::desktop_dir().map(|d| Some(d.as_path()) == p.parent()).unwrap_or(false);
        let id = ILCreateFromPathW(&HSTRING::from(p.as_os_str()));
        if !id.is_null() {
            let flags = OFASI_EDIT | if desktop { OFASI_OPENDESKTOP } else { 0 };
            let _ = SHOpenFolderAndSelectItems(id, None, flags);
            ILFree(Some(id));
        }
        CoUninitialize();
    });
}

fn use_template(name: &str, dir: &Path) -> Result<(), String> {
    let o = opts(&super::super::opts("newplus"));
    let d = folder(&o);
    if !templates(&d, &o).iter().any(|t| t.name == name) {
        return Err("Ce modèle n’existe plus.".into());
    }
    if !dir.is_absolute() || !dir.is_dir() {
        return Err("Dossier introuvable.".into());
    }
    let new = copy_template(&d.join(name), dir, &o, &system_time(&chrono::Local::now()))?;
    rename_in_explorer(&new);
    Ok(())
}

// ---------------------------------------------------------------------------
// The menu
// ---------------------------------------------------------------------------

/// Letters and digits only, so that a name can never act on the command line.
fn verb(name: &str) -> String {
    let h = name.to_lowercase().bytes().fold(0xcbf2_9ce4_8422_2325u64, |h, b| (h ^ b as u64).wrapping_mul(0x0100_0000_01b3));
    format!("t{h:016x}")
}

fn icon(p: &Path) -> Option<String> {
    let mut i = SHFILEINFOW::default();
    let ok = unsafe { SHGetFileInfoW(&HSTRING::from(p.as_os_str()), Default::default(), Some(&mut i), std::mem::size_of::<SHFILEINFOW>() as u32, SHGFI_ICONLOCATION) };
    let file = String::from_utf16_lossy(&i.szDisplayName).trim_end_matches('\0').to_string();
    (ok != 0 && !file.is_empty() && file != "*").then(|| format!("{file},{}", i.iIcon))
}

/// `base` is the `Directory\Background` key.
fn write_menu(base: &RegKey, exe: &str, d: &Path, list: &[Template]) -> io::Result<()> {
    remove_menu(base)?;
    let (k, _) = base.create_subkey(MENU)?;
    k.set_value("MUIVerb", &LABEL)?;
    k.set_value("Icon", &format!("\"{exe}\",0"))?;
    k.set_value("SubCommands", &"")?;
    let mut n = 0;
    let mut add = |label: &str, icon: Option<String>, verb: &str, line: bool| -> io::Result<()> {
        // Windows reads them in the order of their names.
        let (s, _) = k.create_subkey(format!("shell\\{n:02}"))?;
        n += 1;
        s.set_value("MUIVerb", &label.replace('&', "&&"))?;
        if let Some(i) = icon {
            s.set_value("Icon", &i)?;
        }
        if line {
            s.set_value("CommandFlags", &0x20u32)?;
        }
        s.create_subkey("command")?.0.set_value("", &format!("\"{exe}\" {VERB_FLAG} newplus {verb} \"%V\""))
    };
    for t in list.iter().take(MAX_MENU) {
        add(&t.title, icon(&d.join(&t.name)), &verb(&t.name), false)?;
    }
    if list.len() > MAX_MENU {
        add("Tous les modèles…", None, "all", true)?;
    }
    add("Ouvrir le dossier des modèles", Some("shell32.dll,3".into()), "open", list.len() <= MAX_MENU && !list.is_empty())
}

fn remove_menu(base: &RegKey) -> io::Result<()> {
    match base.delete_subkey_all(MENU) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// Hides or shows the "New" entry of Windows, for this user only.
fn hide_windows_new(base: &RegKey, hide: bool) -> io::Result<()> {
    if hide {
        return base.create_subkey(NEW_HANDLER)?.0.set_value("", &HIDDEN_MARK);
    }
    let Ok(k) = base.open_subkey_with_flags(NEW_HANDLER, KEY_READ | KEY_SET_VALUE) else { return Ok(()) };
    if k.get_value::<String, _>("").map(|v| v == HIDDEN_MARK).unwrap_or(false) { k.delete_value("") } else { Ok(()) }
}

fn background() -> io::Result<RegKey> {
    RegKey::predef(HKEY_CURRENT_USER).create_subkey(BACKGROUND).map(|k| k.0)
}

/// Everything this tool wrote in Windows, for the uninstaller.
pub fn clean() {
    if let Ok(b) = RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags(BACKGROUND, KEY_READ | KEY_SET_VALUE) {
        let _ = remove_menu(&b);
        let _ = hide_windows_new(&b, false);
    }
}

fn refresh(o: &Opts) -> Result<(), String> {
    let d = ensure_folder(o)?;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?.to_string_lossy().to_string();
    let b = background().map_err(|e| e.to_string())?;
    write_menu(&b, &exe, &d, &templates(&d, o)).map_err(|e| e.to_string())
}

struct NewPlus {
    stop: usize,
    thread: Option<std::thread::JoinHandle<()>>,
}

fn follow(o: Opts, stop: usize) {
    let stop = HANDLE(stop as _);
    unsafe {
        loop {
            let _ = refresh(&o);
            let what = FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_DIR_NAME | FILE_NOTIFY_CHANGE_ATTRIBUTES;
            let Ok(watch) = FindFirstChangeNotificationW(&HSTRING::from(folder(&o).as_os_str()), false, what) else {
                // The folder is on a drive that is not there: look again later.
                if WaitForSingleObject(stop, 60_000) == WAIT_OBJECT_0 { return; }
                continue;
            };
            // Something may have changed between the reading and the watch.
            let _ = refresh(&o);
            loop {
                if WaitForMultipleObjects(&[stop, watch], false, INFINITE) == WAIT_OBJECT_0 {
                    let _ = FindCloseChangeNotification(watch);
                    return;
                }
                // Several files arrive together.
                if WaitForSingleObject(stop, 700) == WAIT_OBJECT_0 {
                    let _ = FindCloseChangeNotification(watch);
                    return;
                }
                if !folder(&o).is_dir() || FindNextChangeNotification(watch).is_err() {
                    break;
                }
                let _ = refresh(&o);
            }
            let _ = FindCloseChangeNotification(watch);
            if WaitForSingleObject(stop, 2000) == WAIT_OBJECT_0 { return; }
        }
    }
}

impl Tool for NewPlus {}

impl Drop for NewPlus {
    fn drop(&mut self) {
        let h = HANDLE(self.stop as _);
        unsafe { let _ = SetEvent(h); }
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
        unsafe { let _ = CloseHandle(h); }
        // The entries stay when the program closes: Windows starts it again from the menu.
        if !super::super::is_enabled("newplus") {
            if let Ok(b) = background() {
                let _ = remove_menu(&b);
                let _ = hide_windows_new(&b, false);
            }
        }
    }
}

pub fn create(v: &Value) -> Option<Box<dyn Tool>> {
    let o = opts(v);
    if let Ok(b) = background() {
        let _ = hide_windows_new(&b, o.hide_windows_new);
    }
    let stop = unsafe { CreateEventW(None, true, false, None) }.ok()?.0 as usize;
    let thread = std::thread::Builder::new().name("wt-newplus".into()).spawn(move || follow(o, stop)).ok();
    Some(Box::new(NewPlus { stop, thread }))
}

/// Why the last click in the menu did nothing.
static ERROR: Mutex<Option<String>> = Mutex::new(None);

/// A click in the menu. True when no window is needed.
pub fn from_menu(_app: &tauri::AppHandle, sel: &Selection) -> bool {
    let o = opts(&super::super::opts("newplus"));
    let r = match sel.verb.as_str() {
        "all" => return false,
        "open" => ensure_folder(&o).and_then(|d| elevated::shell_execute(&d.to_string_lossy(), "", false)),
        v => templates(&folder(&o), &o).into_iter().find(|t| verb(&t.name) == v).ok_or("Ce modèle n’existe plus.".to_string())
            .and_then(|t| sel.files.iter().try_for_each(|d| use_template(&t.name, Path::new(d)))),
    };
    r.map_err(|e| *ERROR.lock().unwrap_or_else(|e| e.into_inner()) = Some(e)).is_ok()
}

pub fn call(_app: &tauri::AppHandle, method: &str, args: Value) -> Result<Value, String> {
    let o = opts(&super::super::opts("newplus"));
    match method {
        "list" => {
            let d = ensure_folder(&o)?;
            let l: Vec<Value> = templates(&d, &o).into_iter().map(|t| json!({ "name": t.name, "title": t.title, "dir": t.dir })).collect();
            Ok(json!({ "folder": d, "templates": l, "max": MAX_MENU, "error": ERROR.lock().unwrap_or_else(|e| e.into_inner()).take() }))
        }
        "folder" => elevated::shell_execute(&ensure_folder(&o)?.to_string_lossy(), "", false).map(|_| Value::Null),
        "create" => use_template(args["name"].as_str().unwrap_or(""), Path::new(args["dir"].as_str().unwrap_or(""))).map(|_| Value::Null),
        "add" => {
            let d = ensure_folder(&o)?;
            let paths: Vec<PathBuf> = serde_json::from_value(args["paths"].clone()).map_err(|_| "Demande invalide.")?;
            for p in paths {
                let name = p.file_name().filter(|_| p.is_absolute()).ok_or("Demande invalide.")?;
                if d.starts_with(&p) {
                    return Err("Ce dossier contient les modèles : il ne peut pas en être un.".into());
                }
                copy_all(&p, &unique(d.join(name), p.is_dir())).map_err(|e| format!("Copie impossible : {e}"))?;
            }
            Ok(Value::Null)
        }
        _ => Err("Action inconnue.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const T: SYSTEMTIME = SYSTEMTIME { wYear: 2024, wMonth: 5, wDayOfWeek: 1, wDay: 6, wHour: 15, wMinute: 7, wSecond: 8, wMilliseconds: 95 };

    fn temp(n: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("toolityy_newplus_{n}_{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    /// The cases listed in PowerToys.
    #[test]
    fn starting_digits() {
        for (n, dir, w) in [
            ("01. First entry.txt", false, "First entry.txt"), ("02. Second entry", true, "Second entry"), ("03 Third entry", true, "Third entry"),
            ("05.Fifth entry.txt", false, "Fifth entry.txt"), ("001231", true, "001231"), ("001231.txt", false, "001231.txt"),
            ("13. 0123456789012345.txt", false, "0123456789012345.txt"), ("01 .Name", true, "Name"), ("0123.Name", true, "Name"), ("a1", false, "a1"),
        ] {
            assert_eq!(without_digits(n, dir), w, "{n}");
        }
    }

    #[test]
    fn variables_in_names() {
        std::env::set_var("TOOLITYY_TEST_NAME", "a:b");
        assert_eq!(resolve("$YYYY-$MM $PARENT_FOLDER_NAME %toolityy_test_name% 100% $x %nope%.txt", "Parent", &T), "2024-05 Parent a b 100% $x %nope%.txt");
        assert_eq!(resolve("...", "", &T), "...");
    }

    #[test]
    fn copies_a_template() {
        let (d, to) = (temp("src"), temp("dst"));
        fs::create_dir_all(d.join("2. $YYYY\\$PARENT_FOLDER_NAME-$DD")).unwrap();
        fs::write(d.join("2. $YYYY\\$PARENT_FOLDER_NAME-$DD\\$PARENT_FOLDER_NAME.txt"), "x").unwrap();
        fs::write(d.join("1. a.b.txt"), "one").unwrap();
        fs::write(d.join("10. z.txt"), "").unwrap();
        fs::write(d.join("desktop.ini"), "").unwrap();
        std::process::Command::new(elevated::system_tool("attrib.exe")).arg("+h").arg(d.join("desktop.ini")).status().unwrap();
        let o = Opts { variables: true, ..Default::default() };
        let l = templates(&d, &o);
        assert_eq!(l.iter().map(|t| (t.title.as_str(), t.dir)).collect::<Vec<_>>(), [("a.b", false), ("$YYYY", true), ("z", false)]);

        let a = copy_template(&d.join("1. a.b.txt"), &to, &o, &T).unwrap();
        let b = copy_template(&d.join("1. a.b.txt"), &to, &o, &T).unwrap();
        assert_eq!((a.file_name().unwrap().to_str(), b.file_name().unwrap().to_str()), (Some("a.b.txt"), Some("a.b (1).txt")));
        copy_template(&d.join("2. $YYYY"), &to, &o, &T).unwrap();
        assert!(to.join("2024\\2024-06\\2024-06.txt").is_file());
        // A template folder copied inside itself stops by itself.
        assert!(copy_template(&d.join("2. $YYYY"), &d.join("2. $YYYY"), &Opts::default(), &T).is_ok());
        assert!(d.join("2. $YYYY\\$YYYY\\$PARENT_FOLDER_NAME-$DD").is_dir() && !d.join("2. $YYYY\\$YYYY\\$YYYY").exists());
        fs::remove_dir_all(d).unwrap();
        fs::remove_dir_all(to).unwrap();
    }

    #[test]
    fn menu_entries() {
        let path = format!("Software\\ToolityyTest\\newplus{}", std::process::id());
        let root = RegKey::predef(HKEY_CURRENT_USER);
        let (b, _) = root.create_subkey(&path).unwrap();
        let t = |n: usize| (0..n).map(|i| Template { name: format!("{i} & x\" y.txt"), title: format!("{i} & x"), dir: false }).collect::<Vec<_>>();
        write_menu(&b, "C:\\a b\\t.exe", Path::new("C:\\none"), &t(20)).unwrap();
        let k = b.open_subkey(MENU).unwrap();
        assert_eq!(k.get_value::<String, _>("SubCommands").unwrap(), "");
        assert_eq!(k.open_subkey("shell").unwrap().enum_keys().count(), 16);
        let e = k.open_subkey("shell\\00").unwrap();
        assert_eq!(e.get_value::<String, _>("MUIVerb").unwrap(), "0 && x");
        let c: String = e.open_subkey("command").unwrap().get_value("").unwrap();
        assert_eq!(c, format!("\"C:\\a b\\t.exe\" --wt newplus {} \"%V\"", verb("0 & x\" y.txt")));
        assert!(verb("É.txt").bytes().all(|b| b.is_ascii_alphanumeric()) && verb("É.txt") == verb("é.TXT"));
        // Fewer templates: nothing is left from before.
        write_menu(&b, "t.exe", Path::new("C:\\none"), &t(1)).unwrap();
        assert_eq!(b.open_subkey(MENU).unwrap().open_subkey("shell").unwrap().enum_keys().count(), 2);
        remove_menu(&b).unwrap();
        remove_menu(&b).unwrap();
        assert!(b.open_subkey(MENU).is_err());

        hide_windows_new(&b, true).unwrap();
        let v = || b.open_subkey(NEW_HANDLER).unwrap().get_value::<String, _>("");
        assert_eq!(v().unwrap(), "disabled_");
        hide_windows_new(&b, false).unwrap();
        assert!(v().is_err());
        drop((k, e, b));
        root.delete_subkey_all(&path).unwrap();
        let _ = root.delete_subkey("Software\\ToolityyTest");
    }
}
