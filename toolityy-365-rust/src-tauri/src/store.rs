use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

pub fn get_appdata_root() -> PathBuf {
    let base = dirs::config_dir().unwrap_or_else(|| PathBuf::from("."));
    let root = base.join("Toolityy Suite");
    // Preserve existing user data if upgrading from earlier Toolityy 365 install
    let legacy = base.join("Toolityy 365");
    if !root.exists() && legacy.exists() {
        let _ = fs::rename(&legacy, &root);
    }
    let _ = fs::create_dir_all(root.join("mail-cache"));
    let _ = fs::create_dir_all(root.join("documents"));
    let _ = fs::create_dir_all(root.join("fonts"));
    root
}

fn sanitize_key(key: &str) -> String {
    key.chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect()
}

fn key_path(key: &str) -> PathBuf {
    get_appdata_root().join(format!("{}.json", sanitize_key(key)))
}

/// Keys holding credentials. They keep a `.bak` of the last valid version and
/// are never reachable through the generic store_get / store_set commands.
pub fn is_protected_key(key: &str) -> bool {
    matches!(
        sanitize_key(key).to_ascii_lowercase().as_str(),
        "vault" | "vault_pin" | "vault_lock" | "accounts"
    )
}

/// Writes through a temporary file then renames it, so that a crash or power
/// cut leaves either the old content or the new one, never a truncated file.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let tmp = path.with_extension(format!(
        "tmp{}-{}",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    let res = (|| -> std::io::Result<()> {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        fs::rename(&tmp, path)
    })();
    if res.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    res.map_err(|e| format!("Écriture impossible : {}", e))
}

enum JsonFile {
    Missing,
    Valid(serde_json::Value),
    Unreadable,
}

fn load_json_file(p: &Path) -> JsonFile {
    match fs::read_to_string(p) {
        Ok(s) => match serde_json::from_str(&s) {
            Ok(v) => JsonFile::Valid(v),
            Err(_) => JsonFile::Unreadable,
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => JsonFile::Missing,
        Err(_) => JsonFile::Unreadable,
    }
}

/// Reads a list of credentials. Unlike read_json_value, damage is an error:
/// callers must never mistake an unreadable file for an empty one and then
/// save over it.
pub fn read_list_strict<T: serde::de::DeserializeOwned>(key: &str) -> Result<Vec<T>, String> {
    read_list_strict_at(&key_path(key))
}

fn read_list_strict_at<T: serde::de::DeserializeOwned>(p: &Path) -> Result<Vec<T>, String> {
    let parse = |v: serde_json::Value| serde_json::from_value::<Vec<T>>(v).ok();
    let main = load_json_file(p);
    if let JsonFile::Valid(v) = &main {
        if let Some(list) = parse(v.clone()) {
            return Ok(list);
        }
    }
    let backup = load_json_file(&p.with_extension("bak"));
    match (main, backup) {
        (JsonFile::Missing, JsonFile::Missing) => Ok(Vec::new()),
        (_, JsonFile::Valid(v)) => parse(v).ok_or_else(|| damaged_message(p)),
        _ => Err(damaged_message(p)),
    }
}

fn damaged_message(p: &Path) -> String {
    format!(
        "Le fichier {} est illisible. Rien n’a été modifié : restaurez-le depuis une sauvegarde avant de continuer.",
        p.display()
    )
}

/// Saves a list of credentials, keeping the previous valid file as `.bak`.
pub fn write_list_strict<T: Serialize>(key: &str, list: &[T]) -> Result<(), String> {
    write_list_strict_at(&key_path(key), list)
}

fn write_list_strict_at<T: Serialize>(p: &Path, list: &[T]) -> Result<(), String> {
    if let JsonFile::Valid(prev) = load_json_file(p) {
        if prev.is_array() {
            let txt = serde_json::to_string_pretty(&prev).map_err(|e| e.to_string())?;
            write_atomic(&p.with_extension("bak"), txt.as_bytes())?;
        }
    }
    let txt = serde_json::to_string_pretty(list).map_err(|e| e.to_string())?;
    write_atomic(p, txt.as_bytes())
}

pub fn read_json_value(key: &str, fallback: serde_json::Value) -> serde_json::Value {
    let p = key_path(key);
    match load_json_file(&p) {
        JsonFile::Valid(v) => v,
        JsonFile::Missing => fallback,
        JsonFile::Unreadable => {
            // Keep the damaged content: the caller will probably save over it.
            let _ = fs::copy(&p, p.with_extension("corrupt.json"));
            fallback
        }
    }
}

pub fn write_json_value(key: &str, value: &serde_json::Value) -> Result<(), String> {
    let txt = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    write_atomic(&key_path(key), txt.as_bytes())
}

/// The copy history is encrypted on disk: it can hold anything.
fn is_sealed_key(key: &str) -> bool {
    sanitize_key(key).eq_ignore_ascii_case("clipboard")
}

/// The local key can be unavailable, in which case the helpers panic.
fn guarded<T>(f: impl FnOnce() -> T + std::panic::UnwindSafe) -> Option<T> {
    std::panic::catch_unwind(f).ok()
}

fn unseal(v: &serde_json::Value) -> Option<serde_json::Value> {
    let enc = v.get("enc")?.as_str()?.to_string();
    serde_json::from_str(&guarded(move || decrypt_secret(&enc))?).ok()
}

/// Generic store access used by the interface.
pub fn read_store(key: &str, fallback: serde_json::Value) -> serde_json::Value {
    if !is_sealed_key(key) {
        return read_json_value(key, fallback);
    }
    let v = read_json_value(key, serde_json::Value::Null);
    if v.is_null() {
        return fallback;
    }
    if v.get("enc").is_some() {
        return unseal(&v).unwrap_or(fallback);
    }
    // Written in clear by versions up to 1.0.34.
    let _ = write_store(key, &v);
    v
}

pub fn write_store(key: &str, value: &serde_json::Value) -> Result<(), String> {
    if !is_sealed_key(key) {
        return write_json_value(key, value);
    }
    let txt = value.to_string();
    let enc = guarded(move || encrypt_checked(&txt)).ok_or("Clé locale indisponible.")??;
    write_json_value(key, &serde_json::json!({ "enc": enc }))
}

#[cfg(target_os = "windows")]
mod dpapi {
    use std::ptr;

    #[repr(C)]
    struct DataBlob {
        cb_data: u32,
        pb_data: *mut u8,
    }

    #[link(name = "crypt32")]
    extern "system" {
        fn CryptProtectData(
            p_data_in: *const DataBlob,
            sz_data_descr: *const u16,
            p_optional_entropy: *const DataBlob,
            pv_reserved: *mut std::ffi::c_void,
            p_prompt_struct: *mut std::ffi::c_void,
            dw_flags: u32,
            p_data_out: *mut DataBlob,
        ) -> i32;

        fn CryptUnprotectData(
            p_data_in: *const DataBlob,
            ppsz_data_descr: *mut *mut u16,
            p_optional_entropy: *const DataBlob,
            pv_reserved: *mut std::ffi::c_void,
            p_prompt_struct: *mut std::ffi::c_void,
            dw_flags: u32,
            p_data_out: *mut DataBlob,
        ) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn LocalFree(h_mem: *mut std::ffi::c_void) -> *mut std::ffi::c_void;
    }

    pub fn protect(plain: &[u8]) -> Option<Vec<u8>> {
        let mut in_blob = DataBlob {
            cb_data: plain.len() as u32,
            pb_data: plain.as_ptr() as *mut u8,
        };
        let mut out_blob = DataBlob { cb_data: 0, pb_data: ptr::null_mut() };
        let ok = unsafe {
            CryptProtectData(&mut in_blob, ptr::null(), ptr::null(), ptr::null_mut(), ptr::null_mut(), 0x01, &mut out_blob)
        };
        if ok != 0 && !out_blob.pb_data.is_null() {
            let slice = unsafe { std::slice::from_raw_parts(out_blob.pb_data, out_blob.cb_data as usize) }.to_vec();
            unsafe { LocalFree(out_blob.pb_data as *mut _) };
            Some(slice)
        } else {
            None
        }
    }

    pub fn unprotect(cipher: &[u8]) -> Option<Vec<u8>> {
        let mut in_blob = DataBlob {
            cb_data: cipher.len() as u32,
            pb_data: cipher.as_ptr() as *mut u8,
        };
        let mut out_blob = DataBlob { cb_data: 0, pb_data: ptr::null_mut() };
        let ok = unsafe {
            CryptUnprotectData(&mut in_blob, ptr::null_mut(), ptr::null(), ptr::null_mut(), ptr::null_mut(), 0x01, &mut out_blob)
        };
        if ok != 0 && !out_blob.pb_data.is_null() {
            let slice = unsafe { std::slice::from_raw_parts(out_blob.pb_data, out_blob.cb_data as usize) }.to_vec();
            unsafe { LocalFree(out_blob.pb_data as *mut _) };
            Some(slice)
        } else {
            None
        }
    }
}

// Machine-bound local AES-256-GCM key stored in %APPDATA%\Toolityy Suite\.local.key
// Protected via Windows DPAPI on Windows, combined with OS user profile identity
fn get_local_master_key() -> [u8; 32] {
    let key_path = get_appdata_root().join(".local.key");
    let existing = match fs::read(&key_path) {
        Ok(b) => Some(b),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        // A locked or unreadable key must never be replaced by a new one:
        // every saved password would become undecryptable.
        Err(e) => panic!("Local key unreadable: {}", e),
    };
    let raw = if let Some(bytes) = existing {
        #[cfg(target_os = "windows")]
        let resolved = if bytes.len() == 32 {
            // Migrate legacy raw 32-byte key to DPAPI-protected blob
            let protected = dpapi::protect(&bytes)
                .expect("DPAPI CryptProtectData failed while migrating local key");
            write_atomic(&key_path, &protected).expect("Failed to write DPAPI-protected key");
            bytes
        } else {
            dpapi::unprotect(&bytes)
                .filter(|b| b.len() == 32)
                .expect("DPAPI CryptUnprotectData failed: refusing to overwrite existing encrypted vault key")
        };
        #[cfg(not(target_os = "windows"))]
        let resolved = if bytes.len() == 32 {
            bytes
        } else {
            panic!("Corrupted .local.key: refusing to overwrite existing encrypted vault key");
        };
        resolved
    } else {
        let mut k = vec![0u8; 32];
        rand::thread_rng().fill_bytes(&mut k);
        #[cfg(target_os = "windows")]
        let to_write = dpapi::protect(&k).expect("DPAPI CryptProtectData failed while creating local key");
        #[cfg(not(target_os = "windows"))]
        let to_write = k.clone();
        write_atomic(&key_path, &to_write).expect("Failed to persist protected local key");
        k
    };
    let mut hasher = Sha256::new();
    hasher.update(&raw);
    hasher.update(std::env::var("USERNAME").or_else(|_| std::env::var("USER")).unwrap_or_default().as_bytes());
    let digest = hasher.finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest[..32]);
    out
}

pub fn encrypt_secret(plain: &str) -> String {
    if plain.is_empty() {
        return String::new();
    }
    let key = get_local_master_key();
    let cipher = Aes256Gcm::new_from_slice(&key).expect("AES key 32B");
    let mut iv = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut iv);
    if let Ok(ct) = cipher.encrypt(Nonce::from_slice(&iv), plain.as_bytes()) {
        let mut combined = Vec::with_capacity(12 + ct.len());
        combined.extend_from_slice(&iv);
        combined.extend_from_slice(&ct);
        return format!("aes256:{}", B64.encode(combined));
    }
    String::new()
}

pub fn decrypt_secret(encoded: &str) -> String {
    if encoded.is_empty() {
        return String::new();
    }
    if let Some(rest) = encoded.strip_prefix("aes256:") {
        if let Ok(raw) = B64.decode(rest) {
            if raw.len() > 12 {
                let key = get_local_master_key();
                let cipher = Aes256Gcm::new_from_slice(&key).expect("AES key 32B");
                if let Ok(pt) = cipher.decrypt(Nonce::from_slice(&raw[..12]), &raw[12..]) {
                    return String::from_utf8(pt).unwrap_or_default();
                }
            }
        }
    }
    String::new()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecentFile {
    pub path: String,
    pub name: String,
    pub size: u64,
    #[serde(rename = "openedAt")]
    pub opened_at: String,
}

pub fn get_recents() -> Vec<RecentFile> {
    let v = read_json_value("recents", serde_json::json!([]));
    serde_json::from_value(v).unwrap_or_default()
}

pub fn add_recent_file(path: &str, name: &str, size: u64) -> Vec<RecentFile> {
    let root = get_appdata_root();
    if ["photo-thumbs", "media-cache"].iter().any(|d| Path::new(path).starts_with(root.join(d))) {
        // Working copies made by the application itself.
        return get_recents();
    }
    let mut list: Vec<RecentFile> = get_recents()
        .into_iter()
        .filter(|r| r.path != path)
        .collect();
    list.insert(
        0,
        RecentFile {
            path: path.to_string(),
            name: name.to_string(),
            size,
            opened_at: chrono::Utc::now().to_rfc3339(),
        },
    );
    list.truncate(25);
    if let Ok(val) = serde_json::to_value(&list) {
        let _ = write_json_value("recents", &val);
    }
    list
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultEntryStored {
    pub id: String,
    pub title: String,
    pub category: String,
    pub username: String,
    pub url: String,
    pub password_enc: String,
    pub notes_enc: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultEntryDto {
    #[serde(default)]
    pub id: String,
    pub title: String,
    pub category: String,
    pub username: String,
    pub url: String,
    pub password: String,
    pub notes: String,
    #[serde(default)]
    pub updated_at: String,
}

// =========================================================================
// VAULT SESSION: the lock is enforced here, not in the interface
// =========================================================================
const VAULT_IDLE: Duration = Duration::from_secs(3 * 60);
const VAULT_LOCKED: &str = "VAULT_LOCKED";

static VAULT_UNLOCKED_UNTIL: Mutex<Option<Instant>> = Mutex::new(None);

fn vault_session() -> MutexGuard<'static, Option<Instant>> {
    VAULT_UNLOCKED_UNTIL.lock().unwrap_or_else(|e| e.into_inner())
}

/// Serialises read-modify-write cycles on the vault file.
fn vault_file_lock() -> MutexGuard<'static, ()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(())).lock().unwrap_or_else(|e| e.into_inner())
}

fn vault_open_session() {
    *vault_session() = Some(Instant::now() + VAULT_IDLE);
}

pub fn vault_lock_now() {
    *vault_session() = None;
}

fn require_vault_unlocked() -> Result<(), String> {
    let mut s = vault_session();
    match *s {
        Some(until) if Instant::now() < until => {
            *s = Some(Instant::now() + VAULT_IDLE);
            Ok(())
        }
        _ => {
            *s = None;
            Err(VAULT_LOCKED.into())
        }
    }
}

fn to_dto(s: VaultEntryStored) -> VaultEntryDto {
    VaultEntryDto {
        password: decrypt_secret(&s.password_enc),
        notes: decrypt_secret(&s.notes_enc),
        id: s.id,
        title: s.title,
        category: s.category,
        username: s.username,
        url: s.url,
        updated_at: s.updated_at,
    }
}

pub fn list_vault_entries() -> Result<Vec<VaultEntryDto>, String> {
    require_vault_unlocked()?;
    Ok(read_list_strict::<VaultEntryStored>("vault")?.into_iter().map(to_dto).collect())
}

fn encrypt_checked(plain: &str) -> Result<String, String> {
    let enc = encrypt_secret(plain);
    if enc.is_empty() && !plain.is_empty() {
        return Err("Chiffrement impossible : rien n’a été enregistré.".into());
    }
    Ok(enc)
}

pub fn save_vault_entry(mut entry: VaultEntryDto) -> Result<Vec<VaultEntryDto>, String> {
    require_vault_unlocked()?;
    {
        let _guard = vault_file_lock();
        let mut stored = read_list_strict::<VaultEntryStored>("vault")?;
        if entry.id.is_empty() {
            entry.id = format!("vlt_{}", chrono::Utc::now().timestamp_millis());
        }
        let clean = VaultEntryStored {
            id: entry.id.clone(),
            title: entry.title,
            category: entry.category,
            username: entry.username,
            url: entry.url,
            password_enc: encrypt_checked(&entry.password)?,
            notes_enc: encrypt_checked(&entry.notes)?,
            updated_at: chrono::Utc::now().to_rfc3339(),
        };
        if let Some(pos) = stored.iter().position(|x| x.id == clean.id) {
            stored[pos] = clean;
        } else {
            stored.insert(0, clean);
        }
        write_list_strict("vault", &stored)?;
    }
    list_vault_entries()
}

#[derive(Debug, Serialize)]
pub struct VaultImportReport {
    pub added: usize,
    pub already_there: usize,
    pub ignored: usize,
}

fn add_vault_entries(entries: Vec<VaultEntryDto>, ignored: usize) -> Result<VaultImportReport, String> {
    require_vault_unlocked()?;
    let _guard = vault_file_lock();
    let mut stored = read_list_strict::<VaultEntryStored>("vault")?;
    let mut known: std::collections::HashSet<[String; 4]> = stored
        .iter()
        .map(|s| [s.title.clone(), s.username.clone(), s.url.clone(), decrypt_secret(&s.password_enc)])
        .collect();
    let mut report = VaultImportReport { added: 0, already_there: 0, ignored };
    let stamp = chrono::Utc::now();
    let mut fresh = Vec::new();
    for e in entries {
        if !known.insert([e.title.clone(), e.username.clone(), e.url.clone(), e.password.clone()]) {
            report.already_there += 1;
            continue;
        }
        fresh.push(VaultEntryStored {
            id: format!("vlt_{}_{}", stamp.timestamp_millis(), report.added),
            password_enc: encrypt_checked(&e.password)?,
            notes_enc: encrypt_checked(&e.notes)?,
            title: e.title,
            category: e.category,
            username: e.username,
            url: e.url,
            updated_at: stamp.to_rfc3339(),
        });
        report.added += 1;
    }
    if !fresh.is_empty() {
        fresh.append(&mut stored);
        write_list_strict("vault", &fresh)?;
    }
    Ok(report)
}

/// Encrypted copy of the vault, in the same format as protected files.
pub fn vault_export(path: &str, password: &str) -> Result<usize, String> {
    let entries = list_vault_entries()?;
    if entries.iter().any(|e| e.password.is_empty()) {
        return Err("Un mot de passe du coffre est illisible : sauvegarde annulée.".into());
    }
    let json = serde_json::to_vec(&entries).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    crate::crypto_fs::encrypt_stream(&mut &json[..], &mut out, password)?;
    write_atomic(Path::new(path), &out)?;
    Ok(entries.len())
}

pub fn vault_import_backup(path: &str, password: &str) -> Result<VaultImportReport, String> {
    require_vault_unlocked()?;
    let mut f = fs::File::open(path).map_err(|e| format!("Lecture impossible : {}", e))?;
    let mut json = Vec::new();
    crate::crypto_fs::decrypt_stream(&mut f, &mut json, password)?;
    let entries = serde_json::from_slice(&json).map_err(|_| "Ce fichier n’est pas une sauvegarde du coffre.".to_string())?;
    add_vault_entries(entries, 0)
}

pub fn vault_import_csv(path: &str) -> Result<VaultImportReport, String> {
    require_vault_unlocked()?;
    let txt = fs::read_to_string(path).map_err(|e| format!("Lecture impossible : {}", e))?;
    let (entries, ignored) = parse_password_csv(&txt)?;
    add_vault_entries(entries, ignored)
}

fn parse_csv(txt: &str) -> Vec<Vec<String>> {
    let (mut rows, mut row, mut cell, mut quoted) = (Vec::new(), Vec::new(), String::new(), false);
    let mut chars = txt.trim_start_matches('\u{feff}').chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' if quoted && chars.peek() == Some(&'"') => {
                chars.next();
                cell.push('"');
            }
            '"' if quoted || cell.is_empty() => quoted = !quoted,
            ',' if !quoted => row.push(std::mem::take(&mut cell)),
            '\r' if !quoted => {}
            '\n' if !quoted => {
                row.push(std::mem::take(&mut cell));
                rows.push(std::mem::take(&mut row));
            }
            _ => cell.push(c),
        }
    }
    if !cell.is_empty() || !row.is_empty() {
        row.push(cell);
        rows.push(row);
    }
    rows
}

/// Exports of Chrome, Edge, Brave, Firefox and Bitwarden. Also returns the
/// number of lines without a password.
fn parse_password_csv(txt: &str) -> Result<(Vec<VaultEntryDto>, usize), String> {
    let mut rows = parse_csv(txt).into_iter();
    let head: Vec<String> = rows.next().unwrap_or_default().iter().map(|h| h.trim().to_lowercase()).collect();
    let col = |names: &[&str]| head.iter().position(|h| names.contains(&h.as_str()));
    let Some(c_pass) = col(&["password", "login_password"]) else {
        return Err("Fichier non reconnu : exportez vos mots de passe au format CSV depuis Chrome, Edge, Firefox ou Bitwarden.".into());
    };
    let (c_title, c_user) = (col(&["name", "title"]), col(&["username", "login_username"]));
    let (c_url, c_notes) = (col(&["url", "login_uri"]), col(&["note", "notes"]));
    let (mut out, mut ignored) = (Vec::new(), 0);
    for r in rows {
        if r.iter().all(|x| x.trim().is_empty()) {
            continue;
        }
        let get = |c: Option<usize>| c.and_then(|i| r.get(i)).cloned().unwrap_or_default();
        let (password, url) = (get(Some(c_pass)), get(c_url));
        if password.is_empty() {
            ignored += 1;
            continue;
        }
        let host = url.split("://").last().unwrap_or("").split('/').next().unwrap_or("").to_string();
        let title = [get(c_title).trim().to_string(), host, "Sans nom".into()].into_iter().find(|t| !t.is_empty()).unwrap_or_default();
        out.push(VaultEntryDto {
            id: String::new(),
            title,
            category: "Site Web".into(),
            username: get(c_user),
            url,
            password,
            notes: get(c_notes),
            updated_at: String::new(),
        });
    }
    Ok((out, ignored))
}

pub fn vault_authenticate(reason: &str) -> Result<bool, String> {
    let ok = vault_authenticate_os(reason)?;
    if ok {
        vault_open_session();
    }
    Ok(ok)
}

fn vault_authenticate_os(reason: &str) -> Result<bool, String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let safe_reason = reason.replace('\'', " ").replace('"', " ");
        let script = format!(
            "$ErrorActionPreference='Stop'; \
             Add-Type -AssemblyName System.Runtime.WindowsRuntime; \
             [Windows.Security.Credentials.UI.UserConsentVerifier,Windows.Security.Credentials.UI,ContentType=WindowsRuntime] | Out-Null; \
             $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {{ $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' }})[0]; \
             function Await($WinRtTask, $ResultType) {{ $asTask = $asTaskGeneric.MakeGenericMethod($ResultType); $netTask = $asTask.Invoke($null, @($WinRtTask)); $netTask.Wait(-1) | Out-Null; $netTask.Result }}; \
             $avail = Await ([Windows.Security.Credentials.UI.UserConsentVerifier]::CheckAvailabilityAsync()) ([Windows.Security.Credentials.UI.UserConsentVerifierAvailability]); \
             if ($avail -ne 'Available') {{ Write-Output ('UNAVAILABLE:' + $avail); exit 0 }}; \
             $res = Await ([Windows.Security.Credentials.UI.UserConsentVerifier]::RequestVerificationAsync('{}')) ([Windows.Security.Credentials.UI.UserConsentVerificationResult]); \
             Write-Output ('RESULT:' + $res)",
            safe_reason
        );
        let out = std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", &script])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| format!("HELLO_UNAVAILABLE:{}", e))?;
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if stdout.contains("RESULT:Verified") {
            return Ok(true);
        }
        if stdout.contains("UNAVAILABLE:") || stdout.is_empty() {
            return Err("HELLO_NOT_CONFIGURED".into());
        }
        return Ok(false);
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = reason;
        Err("HELLO_NOT_CONFIGURED".into())
    }
}

/// Slow, salted hash of the master PIN (scrypt, N = 2^15).
fn hash_pin(pin: &str, salt: &[u8]) -> Result<String, String> {
    let params = scrypt::Params::new(15, 8, 1, 32).map_err(|e| e.to_string())?;
    let mut out = [0u8; 32];
    scrypt::scrypt(pin.as_bytes(), salt, &params, &mut out).map_err(|e| e.to_string())?;
    Ok(hex::encode(out))
}

/// Format used up to 1.0.34, still accepted once to migrate existing PINs.
fn legacy_hash_pin(pin: &str, salt: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(salt);
    h.update(pin.as_bytes());
    hex::encode(h.finalize())
}

fn ct_eq(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |d, (x, y)| d | (x ^ y)) == 0
}

/// Seconds to wait after `fails` consecutive wrong PINs: nothing before the
/// fifth, then 30 s doubling up to one hour.
fn pin_delay_secs(fails: u64) -> i64 {
    if fails < 5 {
        0
    } else {
        (30i64 << (fails - 5).min(7)).min(3600)
    }
}

fn store_pin(pin: &str) -> Result<(), String> {
    let mut salt = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut salt);
    let hash = encrypt_checked(&hash_pin(pin, &salt)?)?;
    write_json_value(
        "vault_pin",
        &serde_json::json!({ "kdf": "scrypt15", "salt": B64.encode(salt), "hash": hash }),
    )
}

pub fn vault_has_pin() -> bool {
    let v = read_json_value("vault_pin", serde_json::json!({}));
    v.get("hash").and_then(|x| x.as_str()).map(|s| !s.is_empty()).unwrap_or(false)
}

pub fn vault_set_pin(pin: &str) -> Result<bool, String> {
    let clean = pin.trim();
    if clean.chars().count() < 4 {
        return Err("Le code PIN / mot de passe maître doit contenir au moins 4 caractères.".into());
    }
    // Choosing a PIN opens the vault, so it must not be a way around the lock
    // when something is already stored in it.
    if require_vault_unlocked().is_err() {
        if vault_has_pin() {
            return Err("Déverrouillez d’abord le coffre pour changer le code PIN.".into());
        }
        if !read_list_strict::<VaultEntryStored>("vault")?.is_empty() {
            match vault_authenticate_os("Créer un code PIN pour votre coffre Toolityy Suite") {
                Ok(true) => {}
                Ok(false) => return Err("Authentification Windows refusée.".into()),
                Err(e) if e == "HELLO_NOT_CONFIGURED" => {}
                Err(e) => return Err(e),
            }
        }
    }
    store_pin(clean)?;
    vault_open_session();
    Ok(true)
}

pub fn vault_verify_pin(pin: &str) -> Result<bool, String> {
    static VERIFY: Mutex<()> = Mutex::new(());
    let _one_at_a_time = VERIFY.lock().unwrap_or_else(|e| e.into_inner());

    let v = read_json_value("vault_pin", serde_json::json!({}));
    let salt_b64 = v.get("salt").and_then(|x| x.as_str()).unwrap_or("");
    let enc_hash = v.get("hash").and_then(|x| x.as_str()).unwrap_or("");
    if salt_b64.is_empty() || enc_hash.is_empty() {
        return Err("NO_PIN_SET".into());
    }
    let lock = read_json_value("vault_lock", serde_json::json!({}));
    let fails = lock.get("fails").and_then(|x| x.as_u64()).unwrap_or(0);
    let until = lock.get("until").and_then(|x| x.as_i64()).unwrap_or(0);
    let now = chrono::Utc::now().timestamp();
    // The upper bound keeps a clock change from locking the user out for good.
    if until > now && until - now <= 3600 {
        return Err(format!("Trop d’essais. Réessayez dans {} s.", until - now));
    }

    let salt = B64.decode(salt_b64).map_err(|_| "Données PIN invalides".to_string())?;
    let expected = decrypt_secret(enc_hash);
    if expected.is_empty() {
        return Err("Code PIN enregistré illisible. Utilisez Windows Hello.".into());
    }
    let clean = pin.trim();
    let is_scrypt = v.get("kdf").and_then(|x| x.as_str()) == Some("scrypt15");
    let actual = if is_scrypt { hash_pin(clean, &salt)? } else { legacy_hash_pin(clean, &salt) };
    if !ct_eq(&actual, &expected) {
        let fails = fails + 1;
        write_json_value(
            "vault_lock",
            &serde_json::json!({ "fails": fails, "until": now + pin_delay_secs(fails) }),
        )?;
        return Ok(false);
    }
    if fails > 0 {
        write_json_value("vault_lock", &serde_json::json!({}))?;
    }
    if !is_scrypt {
        let _ = store_pin(clean);
    }
    vault_open_session();
    Ok(true)
}

pub fn delete_vault_entry(id: &str) -> Result<Vec<VaultEntryDto>, String> {
    require_vault_unlocked()?;
    {
        let _guard = vault_file_lock();
        let mut stored = read_list_strict::<VaultEntryStored>("vault")?;
        stored.retain(|x| x.id != id);
        write_list_strict("vault", &stored)?;
    }
    list_vault_entries()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("toolityy_store_{}_{}", name, std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn damaged_list_is_an_error_and_never_an_empty_list() {
        let d = tmp("damaged");
        let p = d.join("vault.json");
        assert!(read_list_strict_at::<String>(&p).unwrap().is_empty());
        fs::write(&p, b"[\"a\", \"b").unwrap();
        assert!(read_list_strict_at::<String>(&p).is_err());
        fs::write(&p, b"").unwrap();
        assert!(read_list_strict_at::<String>(&p).is_err());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn damaged_list_falls_back_to_the_previous_version() {
        let d = tmp("bak");
        let p = d.join("vault.json");
        write_list_strict_at(&p, &["a".to_string()]).unwrap();
        write_list_strict_at(&p, &["a".to_string(), "b".to_string()]).unwrap();
        fs::write(&p, b"[\"a").unwrap();
        assert_eq!(read_list_strict_at::<String>(&p).unwrap(), vec!["a".to_string()]);
        // Saving again must not replace the good backup with the damaged file.
        write_list_strict_at(&p, &["c".to_string()]).unwrap();
        fs::write(&p, b"{").unwrap();
        assert_eq!(read_list_strict_at::<String>(&p).unwrap(), vec!["a".to_string()]);
        assert_eq!(fs::read_dir(&d).unwrap().count(), 2, "no temporary file left");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn vault_commands_are_refused_while_locked() {
        vault_lock_now();
        assert_eq!(list_vault_entries().unwrap_err(), VAULT_LOCKED);
        assert_eq!(delete_vault_entry("x").unwrap_err(), VAULT_LOCKED);
        vault_open_session();
        assert!(require_vault_unlocked().is_ok());
        vault_lock_now();
        assert!(require_vault_unlocked().is_err());
    }

    #[test]
    fn password_csv_of_browsers_is_understood() {
        let chrome = "\u{feff}name,url,username,password,note\r\nBanque,https://b.fr/x,moi,\"a,\"\"b\",\"ligne 1\nligne 2\"\r\nVide,,,,\r\n";
        let (list, ignored) = parse_password_csv(chrome).unwrap();
        assert_eq!((list.len(), ignored), (1, 1));
        assert_eq!((list[0].password.as_str(), list[0].notes.as_str()), ("a,\"b", "ligne 1\nligne 2"));
        let firefox = "\"url\",\"username\",\"password\"\n\"https://site.fr/login\",\"u\",\"p\"";
        assert_eq!(parse_password_csv(firefox).unwrap().0[0].title, "site.fr");
        assert!(parse_password_csv("a,b\n1,2").is_err());
    }

    #[test]
    fn copy_history_is_the_only_sealed_key() {
        assert!(is_sealed_key("clipboard") && is_sealed_key("Clipboard"));
        assert!(!is_sealed_key("notes"));
        assert!(unseal(&serde_json::json!([])).is_none());
    }

    #[test]
    fn protected_keys_cannot_be_reached_with_odd_spelling() {
        for k in ["vault", "VAULT", "vault_pin", "vault.pin", "accounts", "vault_lock"] {
            assert!(is_protected_key(k), "{k}");
        }
        assert!(!is_protected_key("calendar"));
    }

    #[test]
    fn pin_hash_and_delays() {
        let a = hash_pin("1234", b"0123456789abcdef").unwrap();
        assert_eq!(a, hash_pin("1234", b"0123456789abcdef").unwrap());
        assert_ne!(a, hash_pin("1235", b"0123456789abcdef").unwrap());
        assert_eq!(pin_delay_secs(4), 0);
        assert_eq!(pin_delay_secs(5), 30);
        assert_eq!(pin_delay_secs(6), 60);
        assert_eq!(pin_delay_secs(500), 3600);
    }
}
