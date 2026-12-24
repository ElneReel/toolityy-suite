//! Editor of the Windows hosts file.
//!
//! The page works without administrator rights: it reads the file, keeps a copy, then asks
//! `elevated.rs` to write. The elevated side trusts nothing: it checks each line, writes only
//! the real hosts file, and only if it has not changed since the page read it.

use super::super::engine::Tool;
use crate::{elevated, store};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use windows::core::HSTRING;
use windows::Win32::Storage::FileSystem::*;

/// Windows reads at most 9 names on a line.
const MAX_HOSTS: usize = 9;
const MAX_BYTES: u64 = 32 << 20;
/// Copies kept: the 5 newest, and all those of the last 15 days (PowerToys defaults).
const KEEP_COUNT: usize = 5;
const KEEP_DAYS: u64 = 15;
/// Examples of the original Windows file: they stay comments.
const EXAMPLES: [(&str, &str); 2] = [("102.54.94.97", "rhino.acme.com"), ("38.25.63.10", "x.acme.com")];
const BOM: &[u8] = b"\xEF\xBB\xBF";

/// One line of the file: an address, or any other text kept as it is.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
enum Line {
    Entry { address: String, hosts: String, #[serde(default)] comment: String, active: bool },
    Raw { raw: String },
}

fn valid_address(a: &str) -> bool {
    let (ip, scope) = a.split_once('%').map(|(i, s)| (i, Some(s))).unwrap_or((a, None));
    match ip.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(_)) => scope.is_none(),
        Ok(std::net::IpAddr::V6(_)) => scope.map(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric())).unwrap_or(true),
        Err(_) => false,
    }
}

fn valid_host(h: &str) -> bool {
    if valid_address(h) {
        return true;
    }
    let h = h.strip_suffix('.').unwrap_or(h);
    !h.is_empty() && h.len() <= 253 && h.split('.').all(|l| {
        !l.is_empty() && l.len() <= 63 && !l.starts_with('-') && !l.ends_with('-') && l.chars().all(|c| c.is_alphanumeric() || c == '-' || c == '_')
    })
}

/// A comment or a kept line: printable, on one line.
fn valid_text(t: &str) -> bool {
    t.chars().all(|c| c == '\t' || !c.is_control()) && t.len() <= 4096
}

fn parse_line(line: &str) -> Line {
    let raw = || Line::Raw { raw: line.trim_end().to_string() };
    let t = line.trim();
    let active = !t.starts_with('#');
    let body = t.trim_start_matches([' ', '#']);
    let (left, comment) = body.split_once('#').unwrap_or((body, ""));
    let mut words = left.split_whitespace();
    let Some(address) = words.next().filter(|a| valid_address(a)) else { return raw() };
    let hosts: Vec<&str> = words.collect();
    if hosts.is_empty() || !hosts.iter().all(|h| valid_host(h)) || !valid_text(comment) {
        return raw();
    }
    if !active && EXAMPLES.iter().any(|(a, h)| *a == address && hosts == [*h]) {
        return raw();
    }
    Line::Entry { address: address.into(), hosts: hosts.join(" "), comment: comment.trim().into(), active }
}

fn parse(text: &str) -> Vec<Line> {
    let mut out = Vec::new();
    for line in text.lines() {
        match parse_line(line) {
            // Windows ignores the names after the ninth: share them between several lines.
            Line::Entry { address, hosts, comment, active } if hosts.split(' ').count() > MAX_HOSTS => {
                for part in hosts.split(' ').collect::<Vec<_>>().chunks(MAX_HOSTS) {
                    out.push(Line::Entry { address: address.clone(), hosts: part.join(" "), comment: comment.clone(), active });
                }
            }
            l => out.push(l),
        }
    }
    out
}

/// Text of the file, after a strict check of every line. `current` is the text it replaces.
fn render(lines: &[Line], current: &str) -> Result<String, String> {
    let kept: std::collections::HashSet<&str> = current.lines().map(str::trim_end).collect();
    let (mut wide_a, mut wide_h, mut disabled) = (0, 0, false);
    for (i, l) in lines.iter().enumerate() {
        let bad = |why: &str| Err(format!("Ligne {} : {}", i + 1, why));
        match l {
            Line::Entry { address, hosts, comment, active } => {
                let n = hosts.split(' ').count();
                if !valid_address(address) {
                    return bad("adresse non valable.");
                }
                if n > MAX_HOSTS || !hosts.split(' ').all(valid_host) {
                    return bad("nom de site non valable (9 noms au plus).");
                }
                if !valid_text(comment) {
                    return bad("commentaire non valable.");
                }
                // One huge line must not make the whole file wide.
                wide_a = wide_a.max(address.len().min(40));
                wide_h = wide_h.max(hosts.len().min(60));
                disabled |= !active;
            }
            Line::Raw { raw } => {
                if !valid_text(raw) || raw.contains('\u{feff}') {
                    return bad("caractères non valables.");
                }
                // An address may not slip in as plain text, unless it was already there.
                if matches!(parse_line(raw), Line::Entry { active: true, .. }) && !kept.contains(raw.trim_end()) {
                    return bad("une adresse doit passer par la liste.");
                }
            }
        }
    }
    let mut out = String::new();
    for l in lines {
        match l {
            Line::Raw { raw } => out.push_str(raw.trim_end()),
            Line::Entry { address, hosts, comment, active } => {
                let lead = if !active { "# " } else if disabled { "  " } else { "" };
                let mut s = format!("{lead}{address:<w$} {hosts:<h$}", w = wide_a, h = wide_h);
                if !comment.is_empty() {
                    s.push_str(" # ");
                    s.push_str(comment);
                }
                out.push_str(s.trim_end());
            }
        }
        out.push_str("\r\n");
    }
    Ok(out)
}

fn hosts_path() -> PathBuf {
    elevated::system_dir().join("drivers\\etc\\hosts")
}

fn sha(b: &[u8]) -> String {
    hex::encode(Sha256::digest(b))
}

/// Bytes of the file, empty when it does not exist.
fn read_bytes(p: &Path) -> Result<Vec<u8>, String> {
    match fs::metadata(p) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(format!("Fichier hosts illisible : {e}")),
        Ok(m) if m.len() > MAX_BYTES => Err("Le fichier hosts est trop gros.".into()),
        Ok(_) => fs::read(p).map_err(|e| format!("Fichier hosts illisible : {e}")),
    }
}

/// UTF-8 when it is, else the Windows code page. The second value tells which.
fn decode(b: &[u8]) -> (String, bool) {
    let b = b.strip_prefix(BOM).unwrap_or(b);
    match std::str::from_utf8(b) {
        Ok(s) => (s.into(), true),
        Err(_) => (ansi_to_text(b), false),
    }
}

pub fn ansi_to_text(b: &[u8]) -> String {
    use windows::Win32::Globalization::*;
    if b.is_empty() {
        return String::new();
    }
    let n = unsafe { MultiByteToWideChar(CP_ACP, MULTI_BYTE_TO_WIDE_CHAR_FLAGS(0), b, None) };
    let mut w = vec![0u16; n.max(0) as usize];
    unsafe { MultiByteToWideChar(CP_ACP, MULTI_BYTE_TO_WIDE_CHAR_FLAGS(0), b, Some(&mut w)) };
    String::from_utf16_lossy(&w)
}

fn read_only(p: &Path) -> bool {
    fs::metadata(p).map(|m| m.permissions().readonly()).unwrap_or(false)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Job {
    lines: Vec<Line>,
    /// Fingerprint of the file the page was working on.
    expected: String,
    #[serde(default)]
    unlock: bool,
}

/// Runs with administrator rights.
pub fn job_write(payload: Value) -> Result<Value, String> {
    let job: Job = serde_json::from_value(payload).map_err(|_| "Demande invalide.")?;
    write_file(&hosts_path(), &job)
}

fn write_file(path: &Path, job: &Job) -> Result<Value, String> {
    let before = read_bytes(path)?;
    if sha(&before) != job.expected {
        return Err("Le fichier hosts a changé entre-temps. Rechargez-le.".into());
    }
    let mut bytes = if before.starts_with(BOM) { BOM.to_vec() } else { Vec::new() };
    bytes.extend_from_slice(render(&job.lines, &decode(&before).0)?.as_bytes());
    if bytes.len() as u64 > MAX_BYTES {
        return Err("Le fichier hosts serait trop gros.".into());
    }
    let name = HSTRING::from(path.as_os_str());
    let attrs = unsafe { GetFileAttributesW(&name) };
    let exists = attrs != INVALID_FILE_ATTRIBUTES;
    let locked = exists && attrs & FILE_ATTRIBUTE_READONLY.0 != 0;
    if locked && !job.unlock {
        return Err("Le fichier hosts est en lecture seule.".into());
    }
    let tmp = path.with_file_name(format!("hosts.toolityy-{}.tmp", std::process::id()));
    let _ = fs::remove_file(&tmp);
    let result = (|| -> Result<(), String> {
        use std::io::Write;
        let mut f = fs::OpenOptions::new().write(true).create_new(true).open(&tmp).map_err(|e| format!("Écriture impossible : {e}"))?;
        f.write_all(&bytes).and_then(|_| f.sync_all()).map_err(|e| format!("Écriture impossible : {e}"))?;
        drop(f);
        let from = HSTRING::from(tmp.as_os_str());
        if !exists {
            return unsafe { MoveFileExW(&from, &name, MOVEFILE_WRITE_THROUGH) }.map_err(|e| format!("Écriture impossible : {}", e.message()));
        }
        if locked {
            unsafe { SetFileAttributesW(&name, FILE_FLAGS_AND_ATTRIBUTES(attrs & !FILE_ATTRIBUTE_READONLY.0)) }.map_err(|e| e.message().to_string())?;
        }
        // Keeps the owner and rights of the original file.
        let r = unsafe { ReplaceFileW(&name, &from, None, REPLACEFILE_WRITE_THROUGH, None, None) };
        if locked {
            unsafe { let _ = SetFileAttributesW(&name, FILE_FLAGS_AND_ATTRIBUTES(attrs)); }
        }
        r.map_err(|e| format!("Windows a refusé la modification. Un antivirus protège peut-être ce fichier. ({})", e.message()))
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result.map(|_| json!({ "sha": sha(&bytes) }))
}

// ---------------------------------------------------------------------------
// Side without administrator rights
// ---------------------------------------------------------------------------

fn backup_dir() -> PathBuf {
    store::get_appdata_root().join("hosts-backups")
}

fn valid_backup(name: &str) -> bool {
    name.len() == 20 && name.starts_with("hosts_") && name[6..].bytes().all(|b| b.is_ascii_digit())
}

/// Newest first.
fn backups(dir: &Path) -> Vec<String> {
    let mut l: Vec<String> = fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.file_name().to_string_lossy().to_string()).filter(|n| valid_backup(n)).collect();
    l.sort_by(|a, b| b.cmp(a));
    l
}

fn backup(dir: &Path, bytes: &[u8]) -> Result<(), String> {
    if bytes.is_empty() {
        return Ok(());
    }
    fs::create_dir_all(dir).map_err(|e| format!("Sauvegarde impossible : {e}"))?;
    let old = backups(dir);
    if old.first().and_then(|n| fs::read(dir.join(n)).ok()).as_deref() == Some(bytes) {
        return Ok(());
    }
    let name = format!("hosts_{}", chrono::Local::now().format("%Y%m%d%H%M%S"));
    store::write_atomic(&dir.join(name), bytes)?;
    let limit = std::time::SystemTime::now() - std::time::Duration::from_secs(KEEP_DAYS * 86_400);
    for n in backups(dir).into_iter().skip(KEEP_COUNT) {
        let p = dir.join(n);
        if fs::metadata(&p).and_then(|m| m.modified()).map(|t| t < limit).unwrap_or(false) {
            let _ = fs::remove_file(p);
        }
    }
    Ok(())
}

fn read_view() -> Result<Value, String> {
    let bytes = read_bytes(&hosts_path())?;
    let (text, utf8) = decode(&bytes);
    Ok(json!({ "lines": parse(&text), "sha": sha(&bytes), "readOnly": read_only(&hosts_path()), "utf8": utf8, "path": hosts_path(), "backups": backups(&backup_dir()) }))
}

fn save(args: Value) -> Result<Value, String> {
    let job: Job = serde_json::from_value(args.clone()).map_err(|_| "Demande invalide.")?;
    let before = read_bytes(&hosts_path())?;
    if sha(&before) != job.expected {
        return Err("Le fichier hosts a changé entre-temps. Rechargez-le.".into());
    }
    // Same checks as the other side, before asking for the Windows authorization.
    render(&job.lines, &decode(&before).0)?;
    backup(&backup_dir(), &before)?;
    elevated::run("hosts", json!({ "lines": job.lines, "expected": job.expected, "unlock": job.unlock }))?;
    read_view()
}

fn ping(address: &str) -> Result<Value, String> {
    use std::os::windows::process::CommandExt;
    if !valid_address(address) {
        return Err("Adresse non valable.".into());
    }
    let out = std::process::Command::new(elevated::system_tool("ping.exe")).args(["-n", "1", "-w", "4000", address]).creation_flags(0x0800_0000).output().map_err(|e| e.to_string())?;
    // Without an answer, ping may still end well: only a reply has a TTL or a time.
    let text = String::from_utf8_lossy(&out.stdout).to_lowercase();
    Ok(json!(out.status.success() && (text.contains("ttl=") || text.contains("ms\r\n"))))
}

/// Used from its page only.
pub fn create(_opts: &Value) -> Option<Box<dyn Tool>> {
    None
}

pub fn call(_app: &tauri::AppHandle, method: &str, args: Value) -> Result<Value, String> {
    match method {
        "read" => read_view(),
        "save" => save(args),
        "backup" => {
            let name = args["name"].as_str().filter(|n| valid_backup(n)).ok_or("Sauvegarde inconnue.")?;
            Ok(json!(parse(&decode(&read_bytes(&backup_dir().join(name))?).0)))
        }
        "ping" => ping(args["address"].as_str().unwrap_or("")),
        "check" => Ok(json!({
            "address": valid_address(args["address"].as_str().unwrap_or("")),
            "hosts": args["hosts"].as_str().map(|h| !h.is_empty() && h.split_whitespace().all(valid_host)).unwrap_or(false),
        })),
        "folder" => elevated::shell_execute(&hosts_path().with_file_name("").to_string_lossy(), "", false).map(|_| Value::Null),
        _ => Err("Action inconnue.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn e(address: &str, hosts: &str, comment: &str, active: bool) -> Line {
        Line::Entry { address: address.into(), hosts: hosts.into(), comment: comment.into(), active }
    }

    #[test]
    fn reads_every_kind_of_line() {
        assert_eq!(parse_line("127.0.0.1\tlocalhost  alias # ici # là"), e("127.0.0.1", "localhost alias", "ici # là", true));
        assert_eq!(parse_line("  ## ::1 localhost"), e("::1", "localhost", "", false));
        assert_eq!(parse_line("fe80::1%lo0 localhost"), e("fe80::1%lo0", "localhost", "", true));
        for raw in ["", "# Copyright (c)", "#      102.54.94.97     rhino.acme.com          # source server", "127.0.0.1", "1.2.3 site.fr", "10.0.0.1 a/b"] {
            assert_eq!(parse_line(raw), Line::Raw { raw: raw.into() }, "{raw}");
        }
        let many: Vec<String> = (0..20).map(|i| format!("h{i}")).collect();
        assert_eq!(parse(&format!("0.0.0.0 {}", many.join(" "))).len(), 3);
    }

    #[test]
    fn checks_names_and_addresses() {
        for h in ["localhost", "a-b.example.com", "été.fr", "my_host", "x.", "0.0.0.0"] {
            assert!(valid_host(h), "{h}");
        }
        for h in ["", "-a", "a-", "a..b", "a b", "a#b", "a\nb", "http://x"] {
            assert!(!valid_host(h), "{h:?}");
        }
        assert!(valid_address("::ffff:1.2.3.4") && !valid_address("256.1.1.1") && !valid_address("1.2.3.4%x") && !valid_address("1.2.3.4\r\n"));
    }

    #[test]
    fn writes_what_it_reads_and_refuses_the_rest() {
        let lines = vec![Line::Raw { raw: "# note".into() }, e("127.0.0.1", "a.fr", "", true), e("10.0.0.10", "b.fr c.fr", "x", false)];
        let text = render(&lines, "").unwrap();
        assert_eq!(text, "# note\r\n  127.0.0.1 a.fr\r\n# 10.0.0.10 b.fr c.fr # x\r\n");
        assert_eq!(parse(&text), lines);
        for bad in [
            e("127.0.0.1", "a.fr\r\n1.2.3.4 banque.fr", "", true),
            e("127.0.0.1", "a.fr", "x\n1.2.3.4 banque.fr", true),
            e("1.2.3.4 banque.fr #", "a.fr", "", true),
            Line::Raw { raw: "1.2.3.4 banque.fr".into() },
            Line::Raw { raw: "# a\n1.2.3.4 banque.fr".into() },
        ] {
            assert!(render(&[bad.clone()], "").is_err(), "{bad:?}");
        }
        assert!(render(&[Line::Raw { raw: "1.2.3.4 banque.fr".into() }], "1.2.3.4 banque.fr\r\n").is_ok());
    }

    #[test]
    fn replaces_the_file_only_if_it_did_not_change() {
        let d = std::env::temp_dir().join(format!("toolityy_hosts_{}", std::process::id()));
        fs::create_dir_all(&d).unwrap();
        let p = d.join("hosts");
        let before = b"\xEF\xBB\xBF127.0.0.1 a.fr\r\n";
        fs::write(&p, before).unwrap();
        let mut job = Job { lines: vec![e("10.0.0.1", "b.fr", "", true)], expected: "00".into(), unlock: false };
        assert!(write_file(&p, &job).unwrap_err().contains("changé"));
        job.expected = sha(before);
        let mut perm = fs::metadata(&p).unwrap().permissions();
        perm.set_readonly(true);
        fs::set_permissions(&p, perm).unwrap();
        assert!(write_file(&p, &job).unwrap_err().contains("lecture seule"));
        assert_eq!(fs::read(&p).unwrap(), before);
        job.unlock = true;
        write_file(&p, &job).unwrap();
        assert_eq!(fs::read(&p).unwrap(), b"\xEF\xBB\xBF10.0.0.1 b.fr\r\n");
        assert!(read_only(&p), "stays read only");
        assert_eq!(fs::read_dir(&d).unwrap().count(), 1, "no temporary file left");
        // A missing file is created.
        let q = d.join("sub");
        fs::create_dir_all(&q).unwrap();
        job.expected = sha(b"");
        write_file(&q.join("hosts"), &job).unwrap();
        assert_eq!(fs::read(q.join("hosts")).unwrap(), b"10.0.0.1 b.fr\r\n");
        let mut perm = fs::metadata(&p).unwrap().permissions();
        #[allow(clippy::permissions_set_readonly_false)]
        perm.set_readonly(false);
        fs::set_permissions(&p, perm).unwrap();
        fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn copies_are_kept_once() {
        let d = std::env::temp_dir().join(format!("toolityy_hosts_b_{}", std::process::id()));
        backup(&d, b"a").unwrap();
        backup(&d, b"a").unwrap();
        assert_eq!(backups(&d).len(), 1);
        assert!(valid_backup(&backups(&d)[0]) && !valid_backup("hosts_../../../abcd"));
        fs::remove_dir_all(&d).unwrap();
    }
}
