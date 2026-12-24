use native_tls::TlsConnector;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

const UPDATE_HOST: &str = "toolityy.com";
const UPDATE_PATH: &str = "/updates/toolityy-suite.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateWindowsLinks {
    #[serde(default, rename = "msiUrl")]
    pub msi_url: String,
    #[serde(default, rename = "exeUrl")]
    pub exe_url: String,
    #[serde(default, rename = "msiSha256")]
    pub msi_sha256: String,
    #[serde(default, rename = "exeSha256")]
    pub exe_sha256: String,
    /// Set when this system does not have the general version yet.
    #[serde(default)]
    pub version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateMacosLinks {
    #[serde(default, rename = "dmgUrl")]
    pub dmg_url: String,
    #[serde(default, rename = "dmgSha256")]
    pub dmg_sha256: String,
    #[serde(default)]
    pub version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateLinuxLinks {
    #[serde(default, rename = "appimageUrl")]
    pub appimage_url: String,
    #[serde(default, rename = "appimageSha256")]
    pub appimage_sha256: String,
    #[serde(default, rename = "debUrl")]
    pub deb_url: String,
    #[serde(default, rename = "debSha256")]
    pub deb_sha256: String,
    #[serde(default)]
    pub version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateManifest {
    pub version: String,
    #[serde(default, rename = "releasedAt")]
    pub released_at: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub windows: Option<UpdateWindowsLinks>,
    #[serde(default)]
    pub macos: Option<UpdateMacosLinks>,
    #[serde(default)]
    pub linux: Option<UpdateLinuxLinks>,
}

#[derive(Debug, Clone, Serialize)]
pub struct UpdateCheckResult {
    #[serde(rename = "currentVersion")]
    pub current_version: String,
    #[serde(rename = "latestVersion")]
    pub latest_version: String,
    #[serde(rename = "updateAvailable")]
    pub update_available: bool,
    pub notes: String,
    #[serde(rename = "releasedAt")]
    pub released_at: String,
    #[serde(rename = "downloadUrl")]
    pub download_url: String,
    pub online: bool,
}

fn parse_semver(v: &str) -> (u32, u32, u32) {
    let clean = v.trim().trim_start_matches('v');
    let mut parts = clean.split('.');
    let a = parts.next().and_then(|x| x.parse::<u32>().ok()).unwrap_or(0);
    let b = parts.next().and_then(|x| x.parse::<u32>().ok()).unwrap_or(0);
    let c = parts.next().and_then(|x| x.parse::<u32>().ok()).unwrap_or(0);
    (a, b, c)
}

/// The version offered to this system.
fn offered_version(m: &UpdateManifest) -> String {
    #[cfg(target_os = "windows")]
    let own = m.windows.as_ref().map(|w| w.version.clone());
    #[cfg(target_os = "macos")]
    let own = m.macos.as_ref().map(|w| w.version.clone());
    #[cfg(target_os = "linux")]
    let own = m.linux.as_ref().map(|w| w.version.clone());
    own.filter(|v| !v.trim().is_empty()).unwrap_or_else(|| m.version.clone())
}

fn decode_chunked(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < data.len() {
        let Some(crlf) = data[i..].windows(2).position(|w| w == b"\r\n") else { break; };
        let len_str = String::from_utf8_lossy(&data[i..i + crlf]);
        let hex_part = len_str.split(';').next().unwrap_or("").trim();
        let Ok(chunk_len) = usize::from_str_radix(hex_part, 16) else { break; };
        i += crlf + 2;
        if chunk_len == 0 || i + chunk_len > data.len() { break; }
        out.extend_from_slice(&data[i..i + chunk_len]);
        i += chunk_len + 2;
    }
    out
}

fn https_fetch_follow(url: &str, max_redirects: u8) -> Result<Vec<u8>, String> {
    let mut current = url.to_string();
    for _ in 0..=max_redirects {
        let rest = current
            .strip_prefix("https://")
            .ok_or_else(|| "Seul HTTPS est autorisé pour les mises à jour.".to_string())?;
        let (host_port, path) = match rest.find('/') {
            Some(i) => (&rest[..i], &rest[i..]),
            None => (rest, "/"),
        };
        let host = host_port.split(':').next().unwrap_or(host_port);
        let port: u16 = host_port.split(':').nth(1).and_then(|p| p.parse().ok()).unwrap_or(443);

        // Security allow-list: only toolityy.com
        let allowed = host == "toolityy.com" || host.ends_with(".toolityy.com");
        if !allowed {
            return Err("Serveur de mise à jour non autorisé.".into());
        }

        let tcp = TcpStream::connect((host, port)).map_err(|e| format!("Serveur injoignable : {}", e))?;
        let _ = tcp.set_read_timeout(Some(Duration::from_secs(60)));
        let _ = tcp.set_write_timeout(Some(Duration::from_secs(30)));
        let connector = TlsConnector::new().map_err(|e| e.to_string())?;
        let mut tls = connector.connect(host, tcp).map_err(|e| e.to_string())?;

        let req = format!(
            "GET {} HTTP/1.1\r\nHost: {}\r\nUser-Agent: ToolityySuite/{}\r\nAccept: */*\r\nConnection: close\r\n\r\n",
            path,
            host,
            env!("CARGO_PKG_VERSION")
        );
        tls.write_all(req.as_bytes()).map_err(|e| e.to_string())?;
        tls.flush().map_err(|e| e.to_string())?;

        let mut raw = Vec::new();
        tls.read_to_end(&mut raw).map_err(|e| e.to_string())?;
        let split_pos = raw.windows(4).position(|w| w == b"\r\n\r\n").ok_or("Réponse serveur invalide")?;
        let headers = String::from_utf8_lossy(&raw[..split_pos]);
        let status = headers.lines().next().unwrap_or("");

        if status.contains(" 301 ") || status.contains(" 302 ") || status.contains(" 307 ") || status.contains(" 308 ") {
            if let Some(loc_line) = headers.lines().find(|l| l.to_ascii_lowercase().starts_with("location:")) {
                let loc = loc_line.split_once(':').map(|x| x.1.trim()).unwrap_or("");
                if loc.starts_with("https://") {
                    current = loc.to_string();
                    continue;
                } else if loc.starts_with('/') {
                    current = format!("https://{}{}", host, loc);
                    continue;
                }
            }
        }

        if !status.contains(" 200 ") {
            return Err(format!("Serveur : {}", status.trim()));
        }

        let body = &raw[split_pos + 4..];
        if headers.to_ascii_lowercase().contains("transfer-encoding: chunked") {
            return Ok(decode_chunked(body));
        }
        return Ok(body.to_vec());
    }
    Err("Trop de redirections serveur.".into())
}

pub fn check_for_updates() -> UpdateCheckResult {
    let cur = env!("CARGO_PKG_VERSION").to_string();
    let url = format!("https://{}{}", UPDATE_HOST, UPDATE_PATH);

    match https_fetch_follow(&url, 3) {
        Ok(bytes) => {
            if let Ok(manifest) = serde_json::from_slice::<UpdateManifest>(&bytes) {
                let offered = offered_version(&manifest);
                let update_available = parse_semver(&offered) > parse_semver(&cur);
                #[cfg(target_os = "windows")]
                let download_url = manifest
                    .windows
                    .as_ref()
                    .map(|w| {
                        // The .exe setup leaves its own uninstaller beside the program: keep the same kind.
                        let dir = std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.to_path_buf())).unwrap_or_default();
                        let from_exe = dir.join("uninstall.exe").is_file() || dir.to_string_lossy().to_ascii_lowercase().contains("\\appdata\\");
                        if from_exe && !w.exe_url.is_empty() {
                            w.exe_url.clone()
                        } else if !w.msi_url.is_empty() {
                            w.msi_url.clone()
                        } else {
                            w.exe_url.clone()
                        }
                    })
                    .unwrap_or_else(|| "https://toolityy.com/suite".into());

                #[cfg(target_os = "macos")]
                let download_url = manifest
                    .macos
                    .as_ref()
                    .map(|m| m.dmg_url.clone())
                    .filter(|u| !u.is_empty())
                    .unwrap_or_else(|| "https://toolityy.com/suite".into());

                #[cfg(target_os = "linux")]
                let download_url = manifest
                    .linux
                    .as_ref()
                    .map(|l| if !l.appimage_url.is_empty() { l.appimage_url.clone() } else { l.deb_url.clone() })
                    .filter(|u| !u.is_empty())
                    .unwrap_or_else(|| "https://toolityy.com/suite".into());

                UpdateCheckResult {
                    current_version: cur,
                    latest_version: offered,
                    update_available,
                    notes: manifest.notes,
                    released_at: manifest.released_at,
                    download_url,
                    online: true,
                }
            } else {
                UpdateCheckResult {
                    current_version: cur.clone(),
                    latest_version: cur,
                    update_available: false,
                    notes: String::new(),
                    released_at: String::new(),
                    download_url: String::new(),
                    online: false,
                }
            }
        }
        Err(_) => UpdateCheckResult {
            current_version: cur.clone(),
            latest_version: cur,
            update_available: false,
            notes: String::new(),
            released_at: String::new(),
            download_url: String::new(),
            online: false,
        },
    }
}

pub fn compute_sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|b| format!("{:02x}", b)).collect()
}

pub fn verify_sha256(bytes: &[u8], expected_hex: &str) -> Result<(), String> {
    let expected = expected_hex.trim().to_ascii_lowercase();
    if expected.len() != 64 || !expected.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("Empreinte SHA-256 absente ou invalide dans le manifeste de mise à jour.".into());
    }
    let actual = compute_sha256_hex(bytes);
    if actual != expected {
        return Err(format!(
            "Vérification d'intégrité SHA-256 échouée (attendu {}, reçu {}). Exécution annulée par sécurité.",
            expected, actual
        ));
    }
    Ok(())
}

/// Manifest version, file extension and expected SHA-256 for an address of toolityy.com.
fn expected_file(download_url: &str) -> Result<(String, &'static str, String), String> {
    if !download_url.starts_with("https://toolityy.com/") {
        return Err("URL de mise à jour non autorisée : domaine toolityy.com requis.".into());
    }

    // Fetch official manifest to obtain expected SHA-256 before executing anything
    let manifest_url = format!("https://{}{}", UPDATE_HOST, UPDATE_PATH);
    let manifest_bytes = https_fetch_follow(&manifest_url, 3)?;
    let manifest: UpdateManifest = serde_json::from_slice(&manifest_bytes)
        .map_err(|_| "Manifeste de mise à jour invalide.".to_string())?;
    let lower = download_url.to_ascii_lowercase();
    let (ext, expected_sha): (&'static str, String) = if lower.ends_with(".msi") {
        let sha = manifest.windows.as_ref().map(|w| w.msi_sha256.clone()).unwrap_or_default();
        ("msi", sha)
    } else if lower.ends_with(".exe") {
        let sha = manifest.windows.as_ref().map(|w| w.exe_sha256.clone()).unwrap_or_default();
        ("exe", sha)
    } else if lower.ends_with(".dmg") {
        let sha = manifest.macos.as_ref().map(|m| m.dmg_sha256.clone()).unwrap_or_default();
        ("dmg", sha)
    } else if lower.ends_with(".appimage") {
        let sha = manifest.linux.as_ref().map(|l| l.appimage_sha256.clone()).unwrap_or_default();
        ("AppImage", sha)
    } else if lower.ends_with(".deb") {
        let sha = manifest.linux.as_ref().map(|l| l.deb_sha256.clone()).unwrap_or_default();
        ("deb", sha)
    } else {
        return Err("Format d'installateur non pris en charge.".into());
    };

    Ok((offered_version(&manifest), ext, expected_sha))
}

fn fetch_verified(download_url: &str, expected_sha: &str) -> Result<Vec<u8>, String> {
    let bytes = https_fetch_follow(download_url, 4)?;
    if bytes.len() < 100_000 {
        return Err("Le fichier de mise à jour téléchargé semble incomplet.".into());
    }
    verify_sha256(&bytes, expected_sha)?;
    Ok(bytes)
}

// ---------------------------------------------------------------------------
// Automatic update: downloaded in the background, installed when the program closes
// ---------------------------------------------------------------------------

struct Staged {
    version: String,
    path: PathBuf,
    sha: String,
}

static STAGED: Mutex<Option<Staged>> = Mutex::new(None);
static PREPARING: Mutex<()> = Mutex::new(());
static RELAUNCH: AtomicBool = AtomicBool::new(false);
/// Closings that may start the installer for one version (the user can refuse the Windows prompt).
const MAX_TRIES: u32 = 2;

fn updates_dir() -> PathBuf {
    dirs::data_local_dir().unwrap_or_else(std::env::temp_dir).join("Toolityy Suite").join("updates")
}

fn staged_name(version: &str, ext: &str) -> String {
    let (a, b, c) = parse_semver(version);
    format!("Toolityy-Suite-{}.{}.{}.{}", a, b, c, ext)
}

/// True when this copy can replace itself without the user following an installer.
fn installs_by_itself(ext: &str) -> bool {
    if cfg!(target_os = "windows") {
        ext == "msi" || ext == "exe"
    } else {
        cfg!(target_os = "linux") && ext == "AppImage" && std::env::var_os("APPIMAGE").is_some()
    }
}

fn installer_args(path: &Path, relaunch: bool) -> Vec<String> {
    let is_msi = path.extension().map(|e| e.eq_ignore_ascii_case("msi")).unwrap_or(false);
    let mut args: Vec<String> = if is_msi {
        vec!["/i".into(), path.to_string_lossy().to_string(), "/passive".into(), "/norestart".into()]
    } else {
        vec!["/P".into(), "/UPDATE".into()]
    };
    if relaunch {
        args.push(if is_msi { "AUTOLAUNCHAPP=True".into() } else { "/R".into() });
    }
    args
}

fn read_tries(dir: &Path, version: &str) -> u32 {
    fs::read_to_string(dir.join(staged_name(version, "tries"))).ok().and_then(|t| t.trim().parse().ok()).unwrap_or(0)
}

/// Downloads and checks the update. Ok(true): it will be installed when the program closes.
pub fn prepare_update(download_url: &str) -> Result<bool, String> {
    let _one = PREPARING.lock().map_err(|_| "Mise à jour déjà en cours.".to_string())?;
    let (version, ext, sha) = expected_file(download_url)?;
    if !installs_by_itself(ext) || parse_semver(&version) <= parse_semver(env!("CARGO_PKG_VERSION")) {
        return Ok(false);
    }
    let dir = updates_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("Écriture impossible : {}", e))?;
    let name = staged_name(&version, ext);
    let path = dir.join(&name);
    let ready = fs::read(&path).map(|b| verify_sha256(&b, &sha).is_ok()).unwrap_or(false);
    if !ready {
        let bytes = fetch_verified(download_url, &sha)?;
        let part = dir.join(format!("{}.part", name));
        fs::write(&part, &bytes).and_then(|_| fs::rename(&part, &path)).map_err(|e| format!("Écriture impossible : {}", e))?;
    }
    // Setups of earlier versions are no longer needed
    if let Ok(list) = fs::read_dir(&dir) {
        for e in list.flatten() {
            let n = e.file_name().to_string_lossy().to_string();
            if n.starts_with("Toolityy-Suite-") && n != name && n != staged_name(&version, "tries") {
                let _ = fs::remove_file(e.path());
            }
        }
    }
    let refused = read_tries(&dir, &version) >= MAX_TRIES;
    if let Ok(mut s) = STAGED.lock() {
        *s = if refused { None } else { Some(Staged { version, path, sha }) };
    }
    Ok(!refused)
}

pub fn cancel_staged() {
    if let Ok(mut s) = STAGED.lock() {
        *s = None;
    }
}

pub fn is_staged() -> bool {
    STAGED.lock().map(|s| s.is_some()).unwrap_or(false)
}

pub fn request_relaunch() {
    RELAUNCH.store(true, Ordering::SeqCst);
}

/// Another window process or an administrator job of this program: its files cannot be replaced now.
fn other_copy_running() -> bool {
    let Ok(me) = std::env::current_exe() else { return true };
    let own = std::process::id();
    let mut sys = sysinfo::System::new();
    sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
    let name = me.file_name().map(|n| n.to_ascii_lowercase());
    sys.processes().iter().any(|(pid, p)| {
        // The path of an administrator process may be hidden: compare the name then.
        pid.as_u32() != own && p.thread_kind().is_none() && match p.exe() {
            Some(x) => x == me,
            None => Some(p.name().to_ascii_lowercase()) == name,
        }
    })
}

/// Called once, when the last window is closed.
pub fn install_on_exit() {
    let Some(s) = STAGED.lock().ok().and_then(|mut s| s.take()) else { return };
    if other_copy_running() {
        return; // offered again at the next start
    }
    let Ok(bytes) = fs::read(&s.path) else { return };
    if verify_sha256(&bytes, &s.sha).is_err() {
        let _ = fs::remove_file(&s.path);
        return;
    }
    drop(bytes);
    let relaunch = RELAUNCH.load(Ordering::SeqCst);
    let dir = updates_dir();
    let _ = fs::write(dir.join(staged_name(&s.version, "tries")), (read_tries(&dir, &s.version) + 1).to_string());
    let args = installer_args(&s.path, relaunch);
    #[cfg(target_os = "windows")]
    {
        let is_msi = args.first().map(|a| a == "/i").unwrap_or(false);
        let program = if is_msi { crate::elevated::system_tool("msiexec.exe") } else { s.path.clone() };
        if is_msi {
            let _ = Command::new(program).args(&args).spawn();
        } else {
            // The setup asks for administrator rights: only the shell can show that prompt.
            let _ = crate::elevated::shell_execute(&program.to_string_lossy(), &args.join(" "), false);
        }
    }
    #[cfg(target_os = "linux")]
    {
        let _ = args;
        if let Some(current) = std::env::var_os("APPIMAGE").map(PathBuf::from) {
            let staging = current.with_extension("AppImage.new");
            let ok = fs::copy(&s.path, &staging).is_ok()
                && Command::new("chmod").arg("+x").arg(&staging).status().map(|c| c.success()).unwrap_or(false)
                && fs::rename(&staging, &current).is_ok();
            if !ok {
                let _ = fs::remove_file(&staging);
            }
            if relaunch {
                let _ = Command::new(&current).spawn();
            }
        }
    }
    #[cfg(target_os = "macos")]
    let _ = (args, Command::new("true"));
}

pub fn download_and_launch_update(download_url: &str) -> Result<String, String> {
    let (_, ext, expected_sha) = expected_file(download_url)?;
    let bytes = fetch_verified(download_url, &expected_sha)?;

    let dest = std::env::temp_dir().join(format!("Toolityy-Suite-Update.{}", ext));
    fs::write(&dest, &bytes).map_err(|e| format!("Écriture impossible : {}", e))?;

    #[cfg(target_os = "windows")]
    {
        if ext == "msi" {
            Command::new("msiexec")
                .args(["/i", &dest.to_string_lossy()])
                .spawn()
                .map_err(|e| format!("Impossible de lancer l’installeur : {}", e))?;
        } else {
            Command::new(&dest)
                .spawn()
                .map_err(|e| format!("Impossible de lancer la mise à jour : {}", e))?;
        }
    }

    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&dest)
            .spawn()
            .map_err(|e| format!("Impossible d’ouvrir le fichier .dmg : {}", e))?;
    }

    #[cfg(target_os = "linux")]
    {
        if ext == "AppImage" {
            let _ = Command::new("chmod").args(["+x", &dest.to_string_lossy()]).status();
            // If running from an AppImage, try replacing it in-place or launch the downloaded AppImage directly.
            let target_launch = if let Some(current_appimage) = std::env::var_os("APPIMAGE") {
                let current_path = std::path::PathBuf::from(current_appimage);
                let staging = current_path.with_extension("AppImage.new");
                if fs::copy(&dest, &staging).is_ok() {
                    let _ = Command::new("chmod").args(["+x", &staging.to_string_lossy()]).status();
                    if fs::rename(&staging, &current_path).is_ok() {
                        current_path
                    } else {
                        let _ = fs::remove_file(&staging);
                        dest.clone()
                    }
                } else {
                    dest.clone()
                }
            } else {
                dest.clone()
            };
            Command::new(&target_launch)
                .spawn()
                .map_err(|e| format!("Impossible de lancer la nouvelle AppImage : {}", e))?;
        } else if ext == "deb" {
            Command::new("pkexec")
                .args(["dpkg", "-i", &dest.to_string_lossy()])
                .spawn()
                .or_else(|_| Command::new("xdg-open").arg(&dest).spawn())
                .map_err(|e| format!("Impossible d’installer le paquet .deb : {}", e))?;
        } else {
            Command::new(&dest)
                .spawn()
                .map_err(|e| format!("Impossible de lancer la mise à jour : {}", e))?;
        }
    }

    Ok(dest.to_string_lossy().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_verify_sha256_accepts_valid_hash() {
        let payload = b"toolityy-suite-installer-bytes";
        let expected = compute_sha256_hex(payload);
        assert!(verify_sha256(payload, &expected).is_ok());
        assert!(verify_sha256(payload, &expected.to_uppercase()).is_ok());
    }

    #[test]
    fn test_verify_sha256_rejects_mismatch_or_empty() {
        let payload = b"toolityy-suite-installer-bytes";
        assert!(verify_sha256(payload, "").is_err());
        assert!(verify_sha256(payload, "0000000000000000000000000000000000000000000000000000000000000000").is_err());
    }

    #[test]
    fn test_installer_args() {
        let msi = Path::new("C:\\a b\\x.msi");
        assert_eq!(installer_args(msi, false), ["/i", "C:\\a b\\x.msi", "/passive", "/norestart"]);
        assert_eq!(installer_args(msi, true).last().unwrap(), "AUTOLAUNCHAPP=True");
        assert_eq!(installer_args(Path::new("x.exe"), true), ["/P", "/UPDATE", "/R"]);
    }

    #[test]
    fn test_staged_name_cannot_leave_the_folder() {
        assert_eq!(staged_name("1.0.36", "msi"), "Toolityy-Suite-1.0.36.msi");
        assert_eq!(staged_name("..\\..\\x", "msi"), "Toolityy-Suite-0.0.0.msi");
    }

    #[test]
    fn test_system_without_the_new_version_keeps_its_own() {
        let m: UpdateManifest = serde_json::from_str(r#"{"version":"9.0.0","windows":{"version":"1.0.1"},"macos":{"version":"1.0.1"},"linux":{"version":"1.0.1"}}"#).unwrap();
        assert_eq!(offered_version(&m), "1.0.1");
        let m: UpdateManifest = serde_json::from_str(r#"{"version":"9.0.0","windows":{},"macos":{},"linux":{}}"#).unwrap();
        assert_eq!(offered_version(&m), "9.0.0");
    }

    #[test]
    fn test_nothing_staged_does_nothing_on_exit() {
        cancel_staged();
        assert!(!is_staged());
        install_on_exit();
    }

    #[test]
    fn test_parse_semver_ordering() {
        assert!(parse_semver("1.0.8") > parse_semver("1.0.7"));
        assert!(parse_semver("v2.0.0") > parse_semver("1.9.9"));
    }
}
