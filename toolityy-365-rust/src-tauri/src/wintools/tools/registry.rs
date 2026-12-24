//! Preview of a .reg file: what it contains, what it would change on this PC.
//!
//! We never write what the file asks for: Windows' own regedit applies it, with its own
//! question to the user. Before that, a file that undoes the changes is written.

use super::super::engine::Tool;
use super::hosts::ansi_to_text;
use crate::{elevated, store};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use winreg::enums::*;
use winreg::{RegKey, RegValue, HKEY};

const HEADER5: &str = "Windows Registry Editor Version 5.00";
const HEADER4: &str = "REGEDIT4";
/// Larger files are not worth a preview (PowerToys stops at 10 MB).
const MAX_BYTES: u64 = 10 << 20;
/// A deleted key is saved with everything below it, up to this many values.
const MAX_SAVED: usize = 50_000;

#[derive(Debug, Clone, PartialEq, Serialize)]
struct Data {
    kind: u32,
    bytes: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
enum Set {
    Write(Data),
    Delete,
    Error(&'static str),
}

#[derive(Debug, Clone, PartialEq)]
struct RegVal {
    /// Empty for the default value.
    name: String,
    set: Set,
}

#[derive(Debug, Clone, PartialEq)]
struct Key {
    path: String,
    delete: bool,
    error: Option<&'static str>,
    values: Vec<RegVal>,
}

fn utf16le(s: &str) -> Vec<u8> {
    s.encode_utf16().flat_map(u16::to_le_bytes).collect()
}

fn from_utf16(b: &[u8]) -> String {
    String::from_utf16_lossy(&b.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect::<Vec<_>>())
}

/// (text, true for UTF-16).
fn decode(b: &[u8]) -> (String, bool) {
    if let Some(r) = b.strip_prefix(b"\xFF\xFE") {
        return (from_utf16(r), true);
    }
    let b = b.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(b);
    (std::str::from_utf8(b).map(str::to_string).unwrap_or_else(|_| ansi_to_text(b)), false)
}

const ROOTS: [(&str, &str, HKEY); 5] = [
    ("HKEY_CLASSES_ROOT", "HKCR", HKEY_CLASSES_ROOT),
    ("HKEY_CURRENT_USER", "HKCU", HKEY_CURRENT_USER),
    ("HKEY_LOCAL_MACHINE", "HKLM", HKEY_LOCAL_MACHINE),
    ("HKEY_USERS", "HKU", HKEY_USERS),
    ("HKEY_CURRENT_CONFIG", "HKCC", HKEY_CURRENT_CONFIG),
];

/// Root and rest of a full path.
fn split(path: &str) -> Option<(HKEY, &'static str, &str)> {
    let (root, rest) = path.split_once('\\').unwrap_or((path, ""));
    ROOTS.iter().find(|(l, s, _)| l.eq_ignore_ascii_case(root) || s.eq_ignore_ascii_case(root)).map(|(l, _, h)| (*h, *l, rest))
}

/// `"text"` at the start: the unescaped text and what follows.
fn quoted(s: &str) -> Option<(String, &str)> {
    let mut out = String::new();
    let mut it = s.strip_prefix('"')?.char_indices();
    while let Some((i, c)) = it.next() {
        match c {
            '"' => return Some((out, &s[i + 2..])),
            '\\' => match it.next()?.1 {
                e @ ('"' | '\\') => out.push(e),
                _ => return None,
            },
            c => out.push(c),
        }
    }
    None
}

fn without_comment(s: &str) -> &str {
    s.split(';').next().unwrap_or("").trim()
}

fn hex_list(s: &str) -> Option<Vec<u8>> {
    let s: String = s.chars().filter(|c| !c.is_whitespace()).collect();
    let s = s.trim_end_matches(',');
    if s.is_empty() {
        return Some(Vec::new());
    }
    s.split(',').map(|p| (p.len() <= 2).then(|| u8::from_str_radix(p, 16).ok()).flatten()).collect()
}

fn parse_data(v: &str, v5: bool) -> Set {
    let v = v.trim();
    if v == "-" || without_comment(v) == "-" {
        return Set::Delete;
    }
    if v.starts_with('"') {
        return match quoted(v) {
            Some((t, rest)) if without_comment(rest).is_empty() => Set::Write(Data { kind: 1, bytes: utf16le(&(t + "\0")) }),
            _ => Set::Error("Texte mal écrit : guillemet ou \\ non valable."),
        };
    }
    let v = without_comment(v);
    let low = v.to_ascii_lowercase();
    if let Some(d) = low.strip_prefix("dword:") {
        let d = d.trim();
        return match u32::from_str_radix(d, 16) {
            Ok(n) if d.len() <= 8 && !d.starts_with('+') => Set::Write(Data { kind: 4, bytes: n.to_le_bytes().into() }),
            _ => Set::Error("Nombre non valable."),
        };
    }
    let Some(h) = low.strip_prefix("hex") else { return Set::Error("Type de valeur inconnu.") };
    let (kind, list) = match h.strip_prefix('(') {
        Some(r) => match r.split_once("):").and_then(|(k, l)| Some((u32::from_str_radix(k, 16).ok()?, l))) {
            Some(x) => x,
            None => return Set::Error("Type de valeur inconnu."),
        },
        None => match h.strip_prefix(':') {
            Some(l) => (3, l),
            None => return Set::Error("Type de valeur inconnu."),
        },
    };
    match hex_list(list) {
        // The old format writes texts with one byte per letter.
        Some(b) if !v5 && matches!(kind, 1 | 2 | 7) => Set::Write(Data { kind, bytes: utf16le(&ansi_to_text(&b)) }),
        Some(b) => Set::Write(Data { kind, bytes: b }),
        None => Set::Error("Suite d’octets non valable."),
    }
}

fn parse(text: &str) -> Result<Vec<Key>, String> {
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    let mut lines = text.split('\n');
    let head = lines.next().unwrap_or("").trim();
    let v5 = head.eq_ignore_ascii_case(HEADER5);
    if !v5 && !head.eq_ignore_ascii_case(HEADER4) {
        return Err("Ce n’est pas un fichier de registre : la première ligne n’est pas la bonne.".into());
    }
    let mut keys: Vec<Key> = Vec::new();
    while let Some(line) = lines.next() {
        let l = line.trim();
        if l.is_empty() || l.starts_with(';') {
            continue;
        }
        if let Some(k) = l.strip_prefix('[') {
            let (delete, k) = k.strip_prefix('-').map(|k| (true, k)).unwrap_or((false, k));
            // Like regedit: the last bracket ends the name, the rest is ignored.
            let (path, mut error) = match k.rfind(']') {
                Some(i) => (&k[..i], None),
                None => (k, Some("Crochet ] manquant.")),
            };
            match split(path) {
                None => error = Some("Racine inconnue."),
                Some((_, _, "")) if delete => error = Some("Une racine ne peut pas être supprimée."),
                _ => {}
            }
            keys.push(Key { path: path.trim_end_matches('\\').into(), delete, error, values: Vec::new() });
            continue;
        }
        let named = match l.strip_prefix('@') {
            Some(r) => Some((String::new(), r)),
            None => quoted(l),
        };
        let Some((name, value)) = named.and_then(|(n, r)| Some((n, r.trim_start().strip_prefix('=')?))) else {
            if let Some(k) = keys.last_mut() {
                k.values.push(RegVal { name: l.chars().take(80).collect(), set: Set::Error("Ligne non comprise.") });
            }
            continue;
        };
        let mut value = value.trim().to_string();
        // A list of bytes may go on: `\` at the end of the line.
        while !value.starts_with('"') && without_comment(&value).ends_with('\\') {
            value = without_comment(&value).trim_end_matches('\\').to_string();
            match lines.next() {
                Some(n) => value.push_str(n.trim()),
                None => break,
            }
        }
        if let Some(k) = keys.last_mut().filter(|k| !k.delete) {
            k.values.push(RegVal { name, set: parse_data(&value, v5) });
        }
    }
    Ok(keys)
}

fn kind_name(k: u32) -> String {
    ["REG_NONE", "REG_SZ", "REG_EXPAND_SZ", "REG_BINARY", "REG_DWORD", "REG_DWORD_BIG_ENDIAN", "REG_LINK", "REG_MULTI_SZ", "REG_RESOURCE_LIST", "REG_FULL_RESOURCE_DESCRIPTOR", "REG_RESOURCE_REQUIREMENTS_LIST", "REG_QWORD"]
        .get(k as usize).map(|s| s.to_string()).unwrap_or_else(|| format!("Type {k:x}"))
}

fn show(d: &Data) -> String {
    let b = &d.bytes;
    let text = match d.kind {
        1 | 2 => from_utf16(b).trim_end_matches('\0').to_string(),
        7 => from_utf16(b).trim_end_matches('\0').replace('\0', "\n"),
        4 if b.len() == 4 => { let n = u32::from_le_bytes(b[..].try_into().unwrap()); format!("0x{n:08x} ({n})") }
        11 if b.len() == 8 => { let n = u64::from_le_bytes(b[..].try_into().unwrap()); format!("0x{n:x} ({n})") }
        _ if b.is_empty() => "(vide)".into(),
        _ => b.iter().take(512).map(|x| format!("{x:02x}")).collect::<Vec<_>>().join(" ") + if b.len() > 512 { " …" } else { "" },
    };
    if text.chars().count() > 4000 { text.chars().take(4000).collect::<String>() + "…" } else { text }
}

fn data_of(v: RegValue) -> Data {
    // Public numbers of the types; winreg keeps the same order.
    Data { kind: v.vtype as u32, bytes: v.bytes.into_owned() }
}

/// Texts are equal with or without their final zeros.
fn same(a: &Data, b: &Data) -> bool {
    a.kind == b.kind && (a.bytes == b.bytes || (matches!(a.kind, 1 | 2 | 7) && from_utf16(&a.bytes).trim_end_matches('\0') == from_utf16(&b.bytes).trim_end_matches('\0')))
}

enum Here {
    Missing,
    Denied,
    Open(RegKey),
}

fn open(path: &str) -> Here {
    let Some((root, _, rest)) = split(path) else { return Here::Missing };
    match RegKey::predef(root).open_subkey_with_flags(rest, KEY_READ) {
        Ok(k) => Here::Open(k),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Here::Missing,
        Err(_) => Here::Denied,
    }
}

fn preview(keys: &[Key]) -> Value {
    keys.iter().map(|k| {
        let here = open(&k.path);
        let state = match (&here, k.delete) {
            (Here::Denied, _) => "unknown",
            (Here::Missing, true) => "same",
            (Here::Missing, false) => "new",
            (Here::Open(_), true) => "delete",
            (Here::Open(_), false) => "same",
        };
        let values: Vec<Value> = k.values.iter().map(|v| {
            let now = match &here { Here::Open(h) => h.get_raw_value(&v.name).ok().map(data_of), _ => None };
            let state = match (&v.set, &now) {
                (Set::Error(_), _) => "error",
                _ if matches!(here, Here::Denied) => "unknown",
                (Set::Delete, None) => "same",
                (Set::Delete, Some(_)) => "delete",
                (Set::Write(_), None) => "new",
                (Set::Write(d), Some(n)) => if same(d, n) { "same" } else { "changed" },
            };
            let (kind, value) = match &v.set {
                Set::Write(d) => (kind_name(d.kind), show(d)),
                Set::Delete => (String::new(), String::new()),
                Set::Error(e) => (String::new(), e.to_string()),
            };
            json!({ "name": v.name, "kind": kind, "value": value, "delete": v.set == Set::Delete, "state": state, "nowKind": now.as_ref().map(|n| kind_name(n.kind)), "now": now.as_ref().map(show) })
        }).collect();
        json!({ "path": k.path, "delete": k.delete, "error": k.error, "state": if k.error.is_some() { "error" } else { state }, "values": values })
    }).collect()
}

// ---------------------------------------------------------------------------
// Undo file
// ---------------------------------------------------------------------------

fn escape(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"")
}

fn write_value(out: &mut String, name: &str, d: Option<&Data>) {
    out.push_str(&if name.is_empty() { "@=".into() } else { format!("\"{}\"=", escape(name)) });
    match d {
        None => out.push('-'),
        Some(d) if d.kind == 1 && {
            // A text that regedit reads back identical; anything else goes as bytes.
            let t = from_utf16(&d.bytes);
            t.ends_with('\0') && !t[..t.len() - 1].contains(['\0', '\r', '\n']) && utf16le(&t) == d.bytes
        } => {
            let t = from_utf16(&d.bytes);
            out.push_str(&format!("\"{}\"", escape(t.trim_end_matches('\0'))));
        }
        Some(d) if d.kind == 4 && d.bytes.len() == 4 => out.push_str(&format!("dword:{:08x}", u32::from_le_bytes(d.bytes[..].try_into().unwrap()))),
        Some(d) => {
            out.push_str(&if d.kind == 3 { "hex:".into() } else { format!("hex({:x}):", d.kind) });
            for (i, b) in d.bytes.iter().enumerate() {
                out.push_str(&format!("{b:02x}"));
                if i + 1 < d.bytes.len() {
                    out.push_str(if i % 25 == 24 { ",\\\r\n  " } else { "," });
                }
            }
        }
    }
    out.push_str("\r\n");
}

/// Everything a key contains.
fn export(k: &RegKey, path: &str, out: &mut String, left: &mut usize) -> Result<(), String> {
    out.push_str(&format!("\r\n[{path}]\r\n"));
    for v in k.enum_values() {
        let (name, v) = v.map_err(|_| format!("Impossible de sauvegarder {path}."))?;
        *left = left.checked_sub(1).ok_or("Cette clé est trop grosse pour être sauvegardée.")?;
        write_value(out, &name, Some(&data_of(v)));
    }
    for s in k.enum_keys() {
        let s = s.map_err(|_| format!("Impossible de sauvegarder {path}."))?;
        *left = left.checked_sub(1).ok_or("Cette clé est trop grosse pour être sauvegardée.")?;
        let sub = k.open_subkey_with_flags(&s, KEY_READ).map_err(|_| format!("Impossible de sauvegarder {path}\\{s}."))?;
        export(&sub, &format!("{path}\\{s}"), out, left)?;
    }
    Ok(())
}

/// First missing level of a key: the one to delete to undo its creation.
fn first_missing(path: &str) -> Option<String> {
    let mut found = None;
    let mut p = path;
    while matches!(open(p), Here::Missing) {
        found = Some(p.to_string());
        p = p.rsplit_once('\\')?.0;
    }
    found
}

/// A .reg file that puts back what `keys` would change now.
fn undo_text(keys: &[Key]) -> Result<String, String> {
    let (mut gone, mut out, mut left) = (Vec::<String>::new(), String::new(), MAX_SAVED);
    for k in keys.iter().filter(|k| k.error.is_none()) {
        let full = split(&k.path).map(|(_, root, rest)| if rest.is_empty() { root.to_string() } else { format!("{root}\\{rest}") }).unwrap_or_default();
        match open(&full) {
            Here::Denied => return Err(format!("Windows refuse la lecture de {full}.")),
            Here::Missing => {
                if let Some(m) = first_missing(&full).filter(|m| !k.delete && !gone.contains(m)) {
                    gone.push(m);
                }
            }
            Here::Open(h) if k.delete => export(&h, &full, &mut out, &mut left)?,
            Here::Open(h) => {
                let mut part = String::new();
                for v in &k.values {
                    let now = h.get_raw_value(&v.name).ok().map(data_of);
                    match (&v.set, &now) {
                        (Set::Write(d), Some(n)) if !same(d, n) => write_value(&mut part, &v.name, Some(n)),
                        (Set::Write(_), None) => write_value(&mut part, &v.name, None),
                        (Set::Delete, Some(n)) => write_value(&mut part, &v.name, Some(n)),
                        _ => {}
                    }
                }
                if !part.is_empty() {
                    out.push_str(&format!("\r\n[{full}]\r\n{part}"));
                }
            }
        }
    }
    let gone: String = gone.iter().map(|g| format!("\r\n[-{g}]\r\n")).collect();
    Ok(format!("{HEADER5}\r\n{gone}{out}"))
}

fn undo_dir() -> PathBuf {
    store::get_appdata_root().join("registry-undo")
}

fn valid_undo(n: &str) -> bool {
    n.len() == 23 && n.starts_with("undo_") && n.ends_with(".reg") && n[5..19].bytes().all(|b| b.is_ascii_digit())
}

fn undo_files() -> Vec<String> {
    let mut l: Vec<String> = fs::read_dir(undo_dir()).into_iter().flatten().flatten().map(|e| e.file_name().to_string_lossy().to_string()).filter(|n| valid_undo(n)).collect();
    l.sort_by(|a, b| b.cmp(a));
    l
}

// ---------------------------------------------------------------------------

fn encode(text: &str, utf16: bool) -> Vec<u8> {
    let text = text.replace("\r\n", "\n").replace('\n', "\r\n");
    // Windows wants UTF-16 for its current format as soon as there is an accent.
    if utf16 || !text.is_ascii() {
        [b"\xFF\xFE".to_vec(), utf16le(&text)].concat()
    } else {
        text.into_bytes()
    }
}

fn reg_path(a: &Value) -> Result<PathBuf, String> {
    let p = PathBuf::from(a.as_str().unwrap_or(""));
    if !p.is_absolute() || !p.extension().map(|e| e.eq_ignore_ascii_case("reg")).unwrap_or(false) {
        return Err("Choisissez un fichier .reg.".into());
    }
    Ok(p)
}

fn load(p: &Path) -> Result<(Vec<u8>, String), String> {
    if fs::metadata(p).map_err(|e| format!("Fichier illisible : {e}"))?.len() > MAX_BYTES {
        return Err("Ce fichier est trop gros pour l’aperçu.".into());
    }
    let b = fs::read(p).map_err(|e| format!("Fichier illisible : {e}"))?;
    let t = decode(&b).0;
    Ok((b, t))
}

fn sha(b: &[u8]) -> String {
    hex::encode(Sha256::digest(b))
}

fn regedit(p: &Path) -> Result<(), String> {
    let windows = elevated::system_dir().parent().map(Path::to_path_buf).ok_or("Dossier de Windows introuvable.")?;
    elevated::shell_execute(&windows.join("regedit.exe").to_string_lossy(), &format!("\"{}\"", p.display()), false)
}

/// Used from its page only.
pub fn create(_opts: &Value) -> Option<Box<dyn Tool>> {
    None
}

pub fn call(_app: &tauri::AppHandle, method: &str, args: Value) -> Result<Value, String> {
    let text = || args["text"].as_str().filter(|t| t.len() as u64 <= MAX_BYTES).ok_or("Texte trop long.");
    match method {
        "open" => {
            let (b, t) = load(&reg_path(&args["path"])?)?;
            Ok(json!({ "text": t, "sha": sha(&b), "undo": undo_files() }))
        }
        "undoList" => Ok(json!(undo_files())),
        "parse" => parse(text()?).map(|k| preview(&k)),
        "save" => {
            let p = reg_path(&args["path"])?;
            let before = fs::read(&p).ok();
            // The page only knows the fingerprint of the file it opened.
            if let (Some(b), Some(s)) = (&before, args["sha"].as_str()) {
                if sha(b) != s {
                    return Err("Ce fichier a changé entre-temps. Enregistrez sous un autre nom.".into());
                }
            }
            let utf16 = before.as_ref().map(|b| decode(b).1).unwrap_or(true);
            let bytes = encode(text()?, utf16);
            store::write_atomic(&p, &bytes)?;
            Ok(json!({ "sha": sha(&bytes) }))
        }
        "apply" => {
            // What was shown is what is applied: same file, same content.
            let p = reg_path(&args["path"])?;
            let (b, t) = load(&p)?;
            if Some(sha(&b).as_str()) != args["sha"].as_str() {
                return Err("Ce fichier a changé depuis l’aperçu. Rouvrez-le.".into());
            }
            let undo = undo_text(&parse(&t)?)?;
            fs::create_dir_all(undo_dir()).map_err(|e| format!("Sauvegarde impossible : {e}"))?;
            let name = format!("undo_{}.reg", chrono::Local::now().format("%Y%m%d%H%M%S"));
            store::write_atomic(&undo_dir().join(&name), &encode(&undo, true))?;
            regedit(&p)?;
            Ok(json!({ "undo": undo_files() }))
        }
        "undo" => {
            let n = args["name"].as_str().filter(|n| valid_undo(n)).ok_or("Sauvegarde inconnue.")?;
            regedit(&undo_dir().join(n)).map(|_| Value::Null)
        }
        "goto" => {
            // Regedit opens on the last key it showed.
            let path = args["key"].as_str().unwrap_or("");
            let (_, root, rest) = split(path).ok_or("Clé non valable.")?;
            let (k, _) = RegKey::predef(HKEY_CURRENT_USER).create_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Applets\\Regedit").map_err(|e| e.to_string())?;
            k.set_value("LastKey", &format!("Computer\\{root}\\{rest}")).map_err(|e| e.to_string())?;
            let windows = elevated::system_dir().parent().map(Path::to_path_buf).ok_or("Dossier de Windows introuvable.")?;
            elevated::shell_execute(&windows.join("regedit.exe").to_string_lossy(), "/m", false).map(|_| Value::Null)
        }
        _ => Err("Action inconnue.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn one(line: &str) -> Set {
        parse(&format!("{HEADER5}\r\n\r\n[HKCU\\X]\r\n{line}\r\n")).unwrap()[0].values[0].set.clone()
    }
    fn d(kind: u32, bytes: &[u8]) -> Set {
        Set::Write(Data { kind, bytes: bytes.into() })
    }

    #[test]
    fn reads_all_types() {
        assert_eq!(one(r#""a"="b\\c\"d" ; note"#), d(1, &utf16le("b\\c\"d\0")));
        assert_eq!(one("@=dword:0000000A;x"), d(4, &[10, 0, 0, 0]));
        assert_eq!(one("\"a\"=hex:01,\\\r\n  02,ff"), d(3, &[1, 2, 255]));
        assert_eq!(one("\"a\"=hex:"), d(3, &[]));
        assert_eq!(one("\"a\"=hex(b):01,00,00,00,00,00,00,00"), d(11, &1u64.to_le_bytes()));
        assert_eq!(one("\"a\"=hex(2):25,00,00,00"), d(2, &[0x25, 0, 0, 0]));
        assert_eq!(one("\"a=b\"=-"), Set::Delete);
        for bad in ["\"a\"=x", "\"a\"=\"b", "\"a\"=\"b\\n\"", "\"a\"=dword:123456789", "\"a\"=hex:123", "\"a\"=hex(zz):1", "\"a\""] {
            assert!(matches!(one(bad), Set::Error(_)), "{bad}");
        }
        let old = parse("REGEDIT4\n[HKEY_CURRENT_USER\\X]\n\"a\"=hex(2):25,41,00").unwrap();
        assert_eq!(old[0].values[0].set, d(2, &utf16le("%A\0")));
    }

    #[test]
    fn reads_keys_and_refuses_other_files() {
        let k = parse("windows registry editor version 5.00\n; note\n[-HKLM\\Software\\X] y\n\"a\"=\"b\"\n[HKEY_FOO\\X]\n[HKCU\\a[b]c]\n[-HKCU]\n[HKCU\\x").unwrap();
        assert!(k[0].delete && k[0].values.is_empty() && k[0].path == "HKLM\\Software\\X");
        assert!(k[1].error.is_some() && k[2].error.is_none() && k[3].error.is_some() && k[4].error.is_some());
        assert_eq!(k[2].path, "HKCU\\a[b]c");
        assert!(parse("[HKCU\\X]\n").is_err());
        assert!(parse("").is_err());
    }

    /// Applies a parsed file to the test key, as regedit would.
    fn regedit_like(keys: &[Key]) {
        for k in keys {
            assert!(k.path.contains("\\ToolityyTest\\"), "{}", k.path);
            let (h, _, rest) = split(&k.path).unwrap();
            let root = RegKey::predef(h);
            if k.delete {
                let _ = root.delete_subkey_all(rest);
                continue;
            }
            let (key, _) = root.create_subkey(rest).unwrap();
            for v in &k.values {
                match &v.set {
                    Set::Delete => { let _ = key.delete_value(&v.name); }
                    Set::Write(x) => {
                        let vtype = [REG_NONE, REG_SZ, REG_EXPAND_SZ, REG_BINARY, REG_DWORD, REG_DWORD_BIG_ENDIAN, REG_LINK, REG_MULTI_SZ][x.kind as usize].clone();
                        key.set_raw_value(&v.name, &RegValue { bytes: x.bytes.clone().into(), vtype }).unwrap();
                    }
                    Set::Error(e) => panic!("{e}"),
                }
            }
        }
    }

    #[test]
    fn compares_with_the_registry_and_undoes() {
        let base = format!("HKEY_CURRENT_USER\\Software\\ToolityyTest\\reg{}", std::process::id());
        let start = format!("{HEADER5}\n[{base}\\a]\n@=\"déf \\\"x\\\"\"\n\"keep\"=\"1\"\n\"n\"=dword:5\n\"m\"=hex(7):61,00,00,00,62,00,00,00,00,00\n[{base}\\old\\sub]\n\"b\"=hex:{}\n", vec!["ab"; 60].join(","));
        regedit_like(&parse(&start).unwrap());
        let dump = || { let mut o = String::new(); if let Here::Open(k) = open(&base) { export(&k, &base, &mut o, &mut 1000).unwrap(); } let mut l: Vec<String> = o.lines().map(String::from).collect(); l.sort(); l };
        let before = dump();

        let change = parse(&format!("{HEADER5}\n[{base}\\a]\n@=-\n\"keep\"=\"1\"\n\"n\"=\"text\"\n\"m\"=-\n\"z\"=dword:1\n[-{base}\\old]\n[{base}\\new\\deep]\n\"q\"=\"1\"\n[{base}\\new\\other]\n")).unwrap();
        let p = preview(&change);
        let states: Vec<&str> = p[0]["values"].as_array().unwrap().iter().map(|v| v["state"].as_str().unwrap()).collect();
        assert_eq!(states, ["delete", "same", "changed", "delete", "new"]);
        assert_eq!((&p[0]["values"][2]["now"], &p[0]["values"][3]["now"]), (&json!("0x00000005 (5)"), &json!("a\nb")));
        assert_eq!((&p[1]["state"], &p[2]["state"]), (&json!("delete"), &json!("new")));

        let undo = undo_text(&change).unwrap();
        assert!(undo.contains(&format!("[-{base}\\new]")) && !undo.contains("keep"));
        regedit_like(&change);
        assert_ne!(dump(), before);
        // Through the bytes of the file, as Windows would read it.
        regedit_like(&parse(&decode(&encode(&undo, true)).0).unwrap());
        assert_eq!(dump(), before);

        let root = RegKey::predef(HKEY_CURRENT_USER);
        root.delete_subkey_all(split(&base).unwrap().2).unwrap();
        let _ = root.delete_subkey("Software\\ToolityyTest");
    }

    #[test]
    fn keeps_the_encoding() {
        assert_eq!(decode(&encode("é\nb", false)), ("é\r\nb".into(), true));
        assert_eq!(encode("a\nb", false), b"a\r\nb");
        assert!(valid_undo("undo_20260101120000.reg") && !valid_undo("undo_..\\..\\..\\aaaaa.reg"));
        assert!(reg_path(&json!("x.reg")).is_err() && reg_path(&json!("C:\\x.exe")).is_err());
    }
}
