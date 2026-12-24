//! PowerShell 7 suggests what to install when a command is unknown.
//!
//! The work is done by Microsoft's own module. This tool adds one line to the PowerShell
//! profile (between two marks) while it is on, and helps to install what is missing.

use super::super::engine::Tool;
use crate::{elevated, store};
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use winreg::enums::{HKEY_LOCAL_MACHINE, KEY_READ};
use winreg::RegKey;

const START: &str = "#toolityy-commande-introuvable";
/// Same, when we had to end the last line of the user first.
const START_NL: &str = "#toolityy-commande-introuvable-nl";
const END: &str = "#toolityy-commande-introuvable-fin";
const LINE: &str = "Import-Module -Name Microsoft.WinGet.CommandNotFound -ErrorAction SilentlyContinue";
/// Marks of PowerToys, which does the same.
const POWERTOYS: [&str; 2] = ["f45873b3-b655-43a6-b217-97c00aa0db58", "34de4b3d-13a8-4540-b76d-b9e8d3851756"];
const STORE: &str = "wintools_cnf";
const KEEP: usize = 5;

/// What we changed, to be able to undo it.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Memory {
    profile: Option<PathBuf>,
    /// We created the profile file.
    created: bool,
    module: bool,
    client: bool,
    features: Vec<String>,
}

static LOCK: Mutex<()> = Mutex::new(());

fn memory() -> Memory {
    serde_json::from_value(store::read_json_value(STORE, json!({}))).unwrap_or_default()
}

fn remember(m: &Memory) -> Result<(), String> {
    store::write_json_value(STORE, &serde_json::to_value(m).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------
// Profile
// ---------------------------------------------------------------------------

/// The marks are plain letters: only UTF-16 needs another writing.
fn write_as(file: &[u8], s: &str) -> Vec<u8> {
    if file.starts_with(b"\xff\xfe") { s.encode_utf16().flat_map(u16::to_le_bytes).collect() } else { s.into() }
}

fn find(b: &[u8], what: &[u8]) -> Option<usize> {
    b.windows(what.len()).position(|w| w == what)
}

fn has(b: &[u8], s: &str) -> bool {
    find(b, &write_as(b, s)).is_some()
}

/// The bytes of the user are never touched. None: nothing to add.
fn added(b: &[u8]) -> Option<Vec<u8>> {
    if has(b, START) || POWERTOYS.iter().any(|m| has(b, m)) {
        return None;
    }
    let body = b.strip_prefix(b"\xff\xfe").or(b.strip_prefix(b"\xef\xbb\xbf")).unwrap_or(b);
    let ended = body.is_empty() || body.ends_with(&write_as(b, "\n"));
    let block = if ended { format!("{START}\r\n{LINE}\r\n{END}\r\n") } else { format!("\r\n{START_NL}\r\n{LINE}\r\n{END}\r\n") };
    Some([b, &write_as(b, &block)].concat())
}

/// Exactly what was there before. None: our block is not there, or was cut.
fn removed(b: &[u8]) -> Option<Vec<u8>> {
    let mut from = find(b, &write_as(b, START))?;
    if b[from..].starts_with(&write_as(b, START_NL)) {
        let nl = write_as(b, "\r\n");
        if b[..from].ends_with(&nl) { from -= nl.len(); }
    }
    let end = write_as(b, END);
    let mut to = from + find(&b[from..], &end)? + end.len();
    for c in ["\r", "\n"] {
        let c = write_as(b, c);
        if b[to..].starts_with(&c) { to += c.len(); }
    }
    Some([&b[..from], &b[to..]].concat())
}

fn save(p: &Path, old: &[u8], new: &[u8]) -> Result<(), String> {
    let d = store::get_appdata_root().join("profile-backups");
    fs::create_dir_all(&d).map_err(|e| format!("Sauvegarde impossible : {e}"))?;
    if !old.is_empty() {
        store::write_atomic(&d.join(format!("profile_{}.ps1", chrono::Local::now().format("%Y%m%d%H%M%S"))), old)?;
        let mut l: Vec<PathBuf> = fs::read_dir(&d).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p.file_name().map(|n| n.to_string_lossy().starts_with("profile_")).unwrap_or(false)).collect();
        l.sort();
        for x in l.iter().rev().skip(KEEP) { let _ = fs::remove_file(x); }
    }
    if let Some(d) = p.parent() {
        fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    store::write_atomic(p, new)
}

fn read_profile(p: &Path) -> Result<Option<Vec<u8>>, String> {
    match fs::read(p) {
        Ok(b) => Ok(Some(b)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Profil PowerShell illisible : {e}")),
    }
}

fn add_block(p: &Path) -> Result<(), String> {
    let old = read_profile(p)?;
    if let Some(new) = added(old.as_deref().unwrap_or_default()) {
        let mut m = memory();
        m.created = old.is_none();
        m.profile = Some(p.into());
        remember(&m)?;
        save(p, old.as_deref().unwrap_or_default(), &new)?;
    }
    Ok(())
}

/// Also used by the uninstaller.
pub fn remove_block() -> Result<(), String> {
    let mut m = memory();
    let Some(p) = m.profile.take() else { return Ok(()) };
    if let Some(old) = read_profile(&p)? {
        if let Some(new) = removed(&old) {
            if new.is_empty() && m.created { fs::remove_file(&p).map_err(|e| e.to_string())?; } else { save(&p, &old, &new)?; }
        }
    }
    m.created = false;
    remember(&m)
}

// ---------------------------------------------------------------------------
// PowerShell
// ---------------------------------------------------------------------------

fn pwsh() -> Option<PathBuf> {
    if let Ok(k) = RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey_with_flags("SOFTWARE\\Microsoft\\PowerShellCore\\InstalledVersions", KEY_READ) {
        for s in k.enum_keys().flatten() {
            let p = k.open_subkey(&s).and_then(|v| v.get_value::<String, _>("InstallLocation")).map(|d| PathBuf::from(d).join("pwsh.exe"));
            if let Some(p) = p.ok().filter(|p| p.is_file()) { return Some(p); }
        }
    }
    let in_store = dirs::data_local_dir().map(|d| d.join("Microsoft\\WindowsApps\\pwsh.exe"));
    let normal = std::env::var_os("ProgramFiles").map(|d| PathBuf::from(d).join("PowerShell\\7\\pwsh.exe"));
    // The Store copy is a link that `is_file` cannot follow.
    [normal, in_store].into_iter().flatten().find(|p| fs::symlink_metadata(p).is_ok())
}

fn winget() -> Option<PathBuf> {
    dirs::data_local_dir().map(|d| d.join("Microsoft\\WindowsApps\\winget.exe")).filter(|p| fs::symlink_metadata(p).is_ok())
}

fn encoded(script: &str) -> String {
    base64::engine::general_purpose::STANDARD.encode(script.encode_utf16().flat_map(u16::to_le_bytes).collect::<Vec<u8>>())
}

const QUESTION: &str = r#"
$ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$m=Get-Module -ListAvailable -Name Microsoft.WinGet.CommandNotFound | Sort-Object Version -Descending | Select-Object -First 1
$off=@(Get-ExperimentalFeature -Name PSFeedbackProvider,PSCommandNotFoundSuggestion -ErrorAction Ignore | Where-Object { -not $_.Enabled } | ForEach-Object Name)
@{ version="$($PSVersionTable.PSVersion)"; profile="$($PROFILE.CurrentUserCurrentHost)"; module="$($m.Version)"; client=[bool](Get-Module -ListAvailable -Name Microsoft.WinGet.Client); off=$off } | ConvertTo-Json -Compress
"#;

#[derive(Debug, Clone, Deserialize, Serialize)]
struct Shell {
    version: String,
    profile: PathBuf,
    module: String,
    client: bool,
    off: Vec<String>,
}

/// Feedback in the console exists since 7.4.
fn recent(v: &str) -> bool {
    let mut n = v.split(['.', '-']).map(|x| x.parse::<u32>().unwrap_or(0));
    (n.next().unwrap_or(0), n.next().unwrap_or(0)) >= (7, 4)
}

fn ask(p: &Path) -> Result<Shell, String> {
    const NO_WINDOW: u32 = 0x0800_0000;
    let o = Command::new(p).args(["-NoProfile", "-NonInteractive", "-EncodedCommand", &encoded(QUESTION)]).creation_flags(NO_WINDOW).output().map_err(|e| format!("PowerShell 7 ne démarre pas : {e}"))?;
    let s: Shell = serde_json::from_slice(o.stdout.trim_ascii()).map_err(|_| "PowerShell 7 n’a pas répondu.")?;
    if !s.profile.is_absolute() { return Err("PowerShell 7 n’a pas donné son profil.".into()); }
    Ok(s)
}

/// In its own visible console: the user follows and can answer.
fn console(exe: &Path, args: &[&str]) -> Result<bool, String> {
    const NEW_CONSOLE: u32 = 0x10;
    Command::new(exe).args(args).creation_flags(NEW_CONSOLE).status().map(|s| s.success()).map_err(|e| e.to_string())
}

fn script(p: &Path, body: &str) -> Result<bool, String> {
    let s = format!("$ErrorActionPreference='Stop'; $code=0; try {{ {body} }} catch {{ Write-Host $_ -ForegroundColor Red; $code=1 }}; Read-Host 'Appuyez sur Entrée pour fermer' | Out-Null; exit $code");
    console(p, &["-NoProfile", "-EncodedCommand", &encoded(&s)])
}

fn install_script(off: &[String]) -> String {
    let features: String = off.iter().map(|f| format!("Enable-ExperimentalFeature -Name {f} -Scope CurrentUser -WarningAction Ignore; ")).collect();
    format!("Write-Host 'Installation du module de Microsoft...'; Install-Module -Name Microsoft.WinGet.CommandNotFound -Repository PSGallery -Scope CurrentUser -Force; {features}Write-Host 'Terminé.' -ForegroundColor Green")
}

fn uninstall_script(m: &Memory) -> String {
    let features: String = m.features.iter().map(|f| format!("Disable-ExperimentalFeature -Name {f} -Scope CurrentUser -WarningAction Ignore; ")).collect();
    let client = if m.client { "Uninstall-Module -Name Microsoft.WinGet.Client -AllVersions -Force; " } else { "" };
    format!("Uninstall-Module -Name Microsoft.WinGet.CommandNotFound -AllVersions -Force; {client}{features}Write-Host 'Terminé.' -ForegroundColor Green")
}

fn status() -> Value {
    let p = pwsh();
    let s = p.as_deref().map(ask);
    let (shell, error) = match s { Some(Ok(s)) => (Some(s), None), Some(Err(e)) => (None, Some(e)), None => (None, None) };
    let profile = shell.as_ref().and_then(|s| read_profile(&s.profile).ok().flatten()).unwrap_or_default();
    json!({
        "pwsh": p.is_some(), "winget": winget().is_some(), "error": error,
        "recent": shell.as_ref().map(|s| recent(&s.version)).unwrap_or(false),
        "shell": shell, "active": has(&profile, START), "powerToys": POWERTOYS.iter().any(|m| has(&profile, m)),
        "ours": memory().module,
    })
}

/// Adds the line when everything needed is there.
fn activate() -> Result<(), String> {
    let _one = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    // Switched off meanwhile.
    if !super::super::is_enabled("cmdnotfound") { return Ok(()); }
    let Some(p) = pwsh() else { return Ok(()) };
    let s = ask(&p)?;
    if recent(&s.version) && !s.module.is_empty() { add_block(&s.profile) } else { Ok(()) }
}

struct CmdNotFound;

impl Tool for CmdNotFound {}

impl Drop for CmdNotFound {
    fn drop(&mut self) {
        // The line stays when the program closes: PowerShell does not need us.
        if !super::super::is_enabled("cmdnotfound") {
            std::thread::spawn(|| {
                let _one = LOCK.lock().unwrap_or_else(|e| e.into_inner());
                if !super::super::is_enabled("cmdnotfound") { let _ = remove_block(); }
            });
        }
    }
}

pub fn create(_opts: &Value) -> Option<Box<dyn Tool>> {
    // Already done by an earlier start: PowerShell is not started again for nothing.
    let done = memory().profile.and_then(|p| fs::read(p).ok()).map(|b| has(&b, START)).unwrap_or(false);
    if !done {
        std::thread::spawn(|| { let _ = activate(); });
    }
    Some(Box::new(CmdNotFound))
}

pub fn call(_app: &tauri::AppHandle, method: &str, _args: Value) -> Result<Value, String> {
    let need = || pwsh().ok_or("PowerShell 7 n’est pas installé.".to_string());
    match method {
        "status" => Ok(status()),
        "installPwsh" => {
            console(&winget().ok_or("Le programme d’installation de Windows (winget) est absent.")?, &["install", "--id", "Microsoft.PowerShell", "--exact", "--source", "winget"])?;
            Ok(status())
        }
        "store" => elevated::shell_execute("ms-windows-store://pdp/?productid=9NBLGGH4NNS1", "", false).map(|_| Value::Null),
        "install" => {
            let p = need()?;
            let s = ask(&p)?;
            if !recent(&s.version) { return Err("Il faut PowerShell 7.4 ou plus récent.".into()); }
            let new = s.module.is_empty();
            script(&p, &install_script(&s.off))?;
            let after = ask(&p)?;
            if after.module.is_empty() { return Err("Le module n’a pas été installé.".into()); }
            let mut m = memory();
            m.module |= new;
            m.client |= !s.client && after.client;
            m.features.extend(s.off.into_iter().filter(|f| !after.off.contains(f)));
            m.features.dedup();
            remember(&m)?;
            activate()?;
            Ok(status())
        }
        "uninstall" => {
            let p = need()?;
            let mut m = memory();
            script(&p, &uninstall_script(&m))?;
            if !ask(&p)?.module.is_empty() { return Err("Le module n’a pas été retiré.".into()); }
            { let _one = LOCK.lock().unwrap_or_else(|e| e.into_inner()); remove_block()?; }
            m = Memory { profile: None, ..Default::default() };
            remember(&m)?;
            Ok(status())
        }
        "activate" => { activate()?; Ok(status()) }
        _ => Err("Action inconnue.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_profile_comes_back_byte_for_byte() {
        let wide = |s: &str| [b"\xff\xfe".to_vec(), s.encode_utf16().flat_map(u16::to_le_bytes).collect()].concat();
        for old in [b"".to_vec(), b"Set-Alias a b\r\n".to_vec(), b"# caf\xe9 sans fin".to_vec(), "\u{feff}é\n".into(), wide("Write-Host 'é'"), wide("x\r\n"), wide("")] {
            let new = added(&old).unwrap();
            assert!(new.starts_with(&old) && has(&new, LINE) && has(&new, END));
            assert!(added(&new).is_none(), "never twice");
            assert_eq!(removed(&new).unwrap(), old);
            // The user wrote below since then.
            let more = [new, write_as(&old, "later\r\n")].concat();
            assert!(removed(&more).unwrap().ends_with(&write_as(&old, "later\r\n")));
        }
        assert!(removed(b"nothing").is_none());
        assert!(removed(format!("{START}\r\n{LINE}").as_bytes()).is_none(), "the end is missing: hands off");
        assert!(added(b"#f45873b3-b655-43a6-b217-97c00aa0db58 PowerToys").is_none());
    }

    #[test]
    fn versions() {
        assert!(recent("7.4.0") && recent("7.10.1") && recent("8.0.0-preview.1") && !recent("7.3.9") && !recent("5.1") && !recent(""));
    }

    /// The scripts are read by the PowerShell of Windows without being run.
    #[test]
    fn scripts_are_valid() {
        let m = Memory { client: true, features: vec!["PSFeedbackProvider".into()], ..Default::default() };
        for s in [QUESTION.to_string(), install_script(&m.features), uninstall_script(&m)] {
            let quoted = s.replace('\'', "''");
            let check = format!("$e=$null;[void][Management.Automation.Language.Parser]::ParseInput('{quoted}',[ref]$null,[ref]$e);exit $e.Count");
            let r = Command::new(elevated::system_dir().join("WindowsPowerShell\\v1.0\\powershell.exe")).args(["-NoProfile", "-NonInteractive", "-EncodedCommand", &encoded(&check)]).creation_flags(0x0800_0000).status().unwrap();
            assert!(r.success(), "{s}");
        }
    }
}
