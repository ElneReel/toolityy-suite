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
    // Tests never touch the data of the person running them.
    #[cfg(test)]
    let base = {
        let _ = base;
        std::env::temp_dir().join(format!("toolityy_test_data_{}", std::process::id()))
    };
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
    crate::versions::keep_before_write(path, bytes);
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
pub fn write_list_strict<T: Serialize + serde::de::DeserializeOwned>(key: &str, list: &[T]) -> Result<(), String> {
    write_list_strict_at(&key_path(key), list)
}

fn write_list_strict_at<T: Serialize + serde::de::DeserializeOwned>(p: &Path, list: &[T]) -> Result<(), String> {
    match load_json_file(p) {
        JsonFile::Missing => {}
        JsonFile::Valid(prev) if serde_json::from_value::<Vec<T>>(prev.clone()).is_ok() => {
            let txt = serde_json::to_string_pretty(&prev).map_err(|e| e.to_string())?;
            write_atomic(&p.with_extension("bak"), txt.as_bytes())?;
        }
        // A damaged file may still be repaired: it is set aside, never written over.
        _ => {
            let aside = p.with_extension(format!("damaged-{}.json", chrono::Utc::now().timestamp_millis()));
            fs::copy(p, aside).map_err(|e| format!("Fichier abîmé impossible à mettre de côté, rien n’a été enregistré : {}", e))?;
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

/// Entry written by versions up to 1.0.37: names and addresses are readable.
#[derive(Clone, Serialize, Deserialize)]
pub struct VaultEntryStored {
    pub id: String,
    pub title: String,
    pub category: String,
    pub username: String,
    pub url: String,
    pub password_enc: String,
    pub notes_enc: String,
    pub updated_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deleted_at: Option<String>,
}

/// Entry whose whole content is encrypted.
#[derive(Clone, Serialize, Deserialize)]
struct VaultSealed {
    id: String,
    updated_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    deleted_at: Option<String>,
    sealed: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(untagged)]
enum VaultStored {
    Sealed(VaultSealed),
    Clear(VaultEntryStored),
}

#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
struct VaultPlain {
    title: String,
    category: String,
    username: String,
    url: String,
    password: String,
    notes: String,
    /// `otpauth://` link of the two-factor codes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    totp: Option<String>,
}

/// None when the text cannot be decrypted, unlike decrypt_secret.
fn open_secret(enc: &str) -> Option<String> {
    if enc.is_empty() {
        return Some(String::new());
    }
    let enc = enc.to_string();
    guarded(move || decrypt_secret(&enc)).filter(|p| !p.is_empty())
}

fn seal_text(txt: String) -> Result<String, String> {
    guarded(move || encrypt_checked(&txt)).ok_or("Clé locale indisponible : rien n’a été enregistré.")?
}

impl VaultStored {
    fn seal(id: String, updated_at: String, deleted_at: Option<String>, plain: &VaultPlain) -> Result<VaultStored, String> {
        let sealed = seal_text(serde_json::to_string(plain).map_err(|e| e.to_string())?)?;
        Ok(VaultStored::Sealed(VaultSealed { id, updated_at, deleted_at, sealed }))
    }

    fn open(&self) -> Option<VaultPlain> {
        match self {
            VaultStored::Sealed(s) => serde_json::from_str(&open_secret(&s.sealed)?).ok(),
            VaultStored::Clear(c) => Some(VaultPlain {
                password: open_secret(&c.password_enc)?,
                notes: open_secret(&c.notes_enc)?,
                title: c.title.clone(),
                category: c.category.clone(),
                username: c.username.clone(),
                url: c.url.clone(),
                totp: None,
            }),
        }
    }

    fn id(&self) -> &str {
        match self { VaultStored::Sealed(s) => &s.id, VaultStored::Clear(c) => &c.id }
    }

    fn updated_at(&self) -> &str {
        match self { VaultStored::Sealed(s) => &s.updated_at, VaultStored::Clear(c) => &c.updated_at }
    }

    fn deleted_at(&self) -> &Option<String> {
        match self { VaultStored::Sealed(s) => &s.deleted_at, VaultStored::Clear(c) => &c.deleted_at }
    }

    fn set_deleted_at(&mut self, v: Option<String>) {
        match self { VaultStored::Sealed(s) => s.deleted_at = v, VaultStored::Clear(c) => c.deleted_at = v }
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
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
    /// Link of the two-factor codes. Only filled in encrypted backups; when
    /// saving, absent means "unchanged" and empty means "remove".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub totp: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub has_totp: bool,
    /// The content cannot be decrypted: it is shown, and never written over.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub unreadable: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deleted_at: Option<String>,
}

/// Encrypts the names of an old vault. The old file is first kept, encrypted
/// and checked; the new one is read again before anything else is replaced.
fn migrate_vault(p: &Path) -> Result<usize, String> {
    let Ok(raw) = fs::read_to_string(p) else { return Ok(0) };
    let read = |t: &str| serde_json::from_str::<Vec<VaultStored>>(t).ok();
    let Some(old) = read(&raw) else { return Ok(0) };
    let (mut new, mut n) = (Vec::with_capacity(old.len()), 0);
    for e in &old {
        // What cannot be decrypted stays exactly as it is.
        match (e, e.open()) {
            (VaultStored::Clear(c), Some(plain)) => {
                new.push(VaultStored::seal(c.id.clone(), c.updated_at.clone(), c.deleted_at.clone(), &plain)?);
                n += 1;
            }
            _ => new.push(e.clone()),
        }
    }
    if n == 0 {
        return Ok(0);
    }
    let mut copy = p.with_extension("old-format.sealed");
    if copy.exists() {
        copy = p.with_extension(format!("old-format-{}.sealed", chrono::Utc::now().timestamp_millis()));
    }
    write_atomic(&copy, seal_text(raw.clone())?.as_bytes())?;
    if fs::read_to_string(&copy).ok().and_then(|t| open_secret(&t)).as_deref() != Some(raw.as_str()) {
        let _ = fs::remove_file(&copy);
        return Err("Copie de l’ancien coffre non conforme : rien n’a été changé.".into());
    }
    let txt = serde_json::to_string_pretty(&new).map_err(|e| e.to_string())?;
    write_atomic(p, txt.as_bytes())?;
    let same = |a: &VaultStored, b: &VaultStored| a.id() == b.id() && a.updated_at() == b.updated_at() && a.deleted_at() == b.deleted_at() && a.open() == b.open();
    let ok = fs::read_to_string(p).ok().and_then(|t| read(&t)).is_some_and(|now| now.len() == old.len() && now.iter().zip(&old).all(|(a, b)| same(a, b)));
    if !ok {
        write_atomic(p, raw.as_bytes())?;
        return Err("Nouveau coffre non conforme : l’ancien a été remis en place.".into());
    }
    // The previous file still shows the names.
    write_atomic(&p.with_extension("bak"), txt.as_bytes())?;
    Ok(n)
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

/// Shows that someone is using the vault.
pub fn vault_touch_session() -> Result<(), String> {
    require_vault_unlocked()
}

fn to_dto(s: &VaultStored, with_totp: bool) -> VaultEntryDto {
    let base = VaultEntryDto {
        id: s.id().into(),
        updated_at: s.updated_at().into(),
        deleted_at: s.deleted_at().clone(),
        ..Default::default()
    };
    match (s.open(), s) {
        (Some(p), _) => VaultEntryDto {
            title: p.title,
            category: p.category,
            username: p.username,
            url: p.url,
            password: p.password,
            notes: p.notes,
            has_totp: p.totp.is_some(),
            totp: p.totp.filter(|_| with_totp),
            ..base
        },
        (None, VaultStored::Clear(c)) => VaultEntryDto {
            title: c.title.clone(),
            category: c.category.clone(),
            username: c.username.clone(),
            url: c.url.clone(),
            unreadable: true,
            ..base
        },
        (None, _) => VaultEntryDto { title: "Fiche illisible".into(), unreadable: true, ..base },
    }
}

fn read_vault() -> Result<Vec<VaultStored>, String> {
    read_list_strict("vault")
}

pub fn list_vault_entries() -> Result<Vec<VaultEntryDto>, String> {
    require_vault_unlocked()?;
    let _guard = vault_file_lock();
    if let Err(e) = migrate_vault(&key_path("vault")) {
        eprintln!("Coffre laissé à l’ancien format : {e}");
    }
    Ok(read_vault()?.iter().filter(|s| s.deleted_at().is_none()).map(|s| to_dto(s, false)).collect())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultTotpCode {
    id: String,
    code: String,
    period: u64,
    /// Milliseconds left before the code changes.
    left_ms: u64,
}

/// Codes of the moment. Does not count as activity: a screen left open must
/// still lock by itself.
fn totp_codes(now_ms: u64) -> Result<Vec<VaultTotpCode>, String> {
    if !vault_session().is_some_and(|until| Instant::now() < until) {
        return Err(VAULT_LOCKED.into());
    }
    let _guard = vault_file_lock();
    Ok(read_vault()?
        .iter()
        .filter(|s| s.deleted_at().is_none())
        .filter_map(|s| {
            let t = crate::totp::Totp::parse(&s.open()?.totp?).ok()?;
            let period_ms = t.period * 1000;
            Some(VaultTotpCode { id: s.id().into(), code: t.code_at(now_ms / 1000), period: t.period, left_ms: period_ms - now_ms % period_ms })
        })
        .collect())
}

#[tauri::command]
pub async fn vault_totp_codes() -> Result<Vec<VaultTotpCode>, String> {
    tauri::async_runtime::spawn_blocking(|| totp_codes(chrono::Utc::now().timestamp_millis().max(0) as u64)).await.map_err(|e| e.to_string())?
}

/// Called while the user types in the vault.
#[tauri::command]
pub fn vault_touch() -> Result<(), String> {
    vault_touch_session()
}

#[tauri::command]
pub async fn vault_bin() -> Result<Vec<VaultEntryDto>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        require_vault_unlocked()?;
        let _guard = vault_file_lock();
        Ok(read_vault()?.iter().filter(|s| s.deleted_at().is_some()).map(|s| VaultEntryDto { password: String::new(), notes: String::new(), ..to_dto(s, false) }).collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn change_vault(f: impl FnOnce(&mut Vec<VaultStored>)) -> Result<(), String> {
    require_vault_unlocked()?;
    let _guard = vault_file_lock();
    let mut stored = read_vault()?;
    f(&mut stored);
    write_list_strict("vault", &stored)
}

#[tauri::command]
pub async fn vault_restore(id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || change_vault(|l| l.iter_mut().filter(|s| s.id() == id).for_each(|s| s.set_deleted_at(None))))
        .await
        .map_err(|e| e.to_string())?
}

/// Erases for good one entry of the bin, or the whole bin. An entry that is not
/// in the bin is never touched.
#[tauri::command]
pub async fn vault_purge(id: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || purge_vault(id.as_deref())).await.map_err(|e| e.to_string())?
}

fn purge_vault(id: Option<&str>) -> Result<(), String> {
    change_vault(|l| l.retain(|s| s.deleted_at().is_none() || id.is_some_and(|i| i != s.id())))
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
        let mut stored = read_vault()?;
        if entry.id.is_empty() {
            entry.id = format!("vlt_{}", chrono::Utc::now().timestamp_millis());
        }
        let pos = stored.iter().position(|x| x.id() == entry.id);
        let before = match pos {
            Some(i) => Some(stored[i].open().ok_or("Cette fiche ne peut pas être déchiffrée : elle n’a pas été modifiée. Créez-en une nouvelle.")?),
            None => None,
        };
        let totp = match entry.totp.as_deref().map(str::trim) {
            None => before.and_then(|b| b.totp),
            Some("") => None,
            Some(t) => Some(crate::totp::Totp::parse(t)?.to_uri()),
        };
        let plain = VaultPlain {
            title: entry.title,
            category: entry.category,
            username: entry.username,
            url: entry.url,
            password: entry.password,
            notes: entry.notes,
            totp,
        };
        let clean = VaultStored::seal(entry.id, chrono::Utc::now().to_rfc3339(), None, &plain)?;
        match pos {
            Some(i) => stored[i] = clean,
            None => stored.insert(0, clean),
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
    /// Entries already there that only received their two-factor code.
    pub completed: usize,
}

fn add_vault_entries(entries: Vec<VaultEntryDto>, ignored: usize) -> Result<VaultImportReport, String> {
    require_vault_unlocked()?;
    let _guard = vault_file_lock();
    let mut stored = read_vault()?;
    let mut known: Vec<Option<VaultPlain>> = stored.iter().map(|s| s.open().filter(|_| s.deleted_at().is_none())).collect();
    let mut index: std::collections::HashMap<[String; 4], Vec<usize>> = Default::default();
    let key = |p: &VaultPlain| [p.title.clone(), p.username.clone(), p.url.clone(), p.password.clone()];
    for (i, p) in known.iter().enumerate() {
        if let Some(p) = p {
            index.entry(key(p)).or_default().push(i);
        }
    }
    let mut report = VaultImportReport { added: 0, already_there: 0, ignored, completed: 0 };
    let stamp = chrono::Utc::now();
    let old_len = stored.len();
    for mut e in entries {
        let totp = match e.totp.as_deref().filter(|t| !t.trim().is_empty()) {
            None => None,
            Some(t) => match crate::totp::Totp::parse(t) {
                Ok(ok) => Some(ok.to_uri()),
                // Kept where the user can find it rather than dropped.
                Err(_) => {
                    let sep = if e.notes.is_empty() { "" } else { "\n" };
                    e.notes = format!("{}{sep}Code à deux facteurs non reconnu : {t}", e.notes);
                    None
                }
            },
        };
        let plain = VaultPlain { title: e.title, category: e.category, username: e.username, url: e.url, password: e.password, notes: e.notes, totp };
        let same = index.entry(key(&plain)).or_default();
        if same.iter().any(|&i| plain.totp.is_none() || known[i].as_ref().is_some_and(|k| k.totp == plain.totp)) {
            report.already_there += 1;
            continue;
        }
        if let Some(&i) = same.iter().find(|&&i| known[i].as_ref().is_some_and(|k| k.totp.is_none())) {
            let full = VaultPlain { totp: plain.totp, ..known[i].clone().unwrap_or_default() };
            stored[i] = VaultStored::seal(stored[i].id().into(), stamp.to_rfc3339(), None, &full)?;
            known[i] = Some(full);
            report.completed += 1;
            continue;
        }
        same.push(stored.len());
        stored.push(VaultStored::seal(format!("vlt_{}_{}", stamp.timestamp_millis(), report.added), stamp.to_rfc3339(), None, &plain)?);
        known.push(Some(plain));
        report.added += 1;
    }
    if report.added + report.completed > 0 {
        // New entries come first.
        stored.rotate_left(old_len);
        write_list_strict("vault", &stored)?;
    }
    Ok(report)
}
/// Encrypted copy of the vault, in the same format as protected files.
pub fn vault_export(path: &str, password: &str) -> Result<usize, String> {
    require_vault_unlocked()?;
    let entries: Vec<VaultEntryDto> = {
        let _guard = vault_file_lock();
        read_vault()?.iter().filter(|s| s.deleted_at().is_none()).map(|s| to_dto(s, true)).collect()
    };
    if entries.iter().any(|e| e.unreadable || e.password.is_empty()) {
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
    let c_totp = col(&["login_totp", "totp", "otpauth"]);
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
            totp: Some(get(c_totp)).filter(|t| !t.trim().is_empty()),
            ..Default::default()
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

fn check_new_pin(pin: &str) -> Result<&str, String> {
    let clean = pin.trim();
    if clean.chars().count() < 4 {
        return Err("Le code PIN / mot de passe maître doit contenir au moins 4 caractères.".into());
    }
    Ok(clean)
}

enum Proof {
    Given,
    Refused,
    /// Neither Windows Hello nor a password on the Windows account.
    Impossible,
}

/// Windows Hello when it is set up, otherwise the password of the Windows account.
fn prove_identity(reason: &str) -> Proof {
    match vault_authenticate_os(reason) {
        Ok(true) => Proof::Given,
        Ok(false) => Proof::Refused,
        Err(_) => match crate::win_identity::check_account(reason) {
            crate::win_identity::Check::Confirmed => Proof::Given,
            crate::win_identity::Check::Refused => Proof::Refused,
            crate::win_identity::Check::NoPassword => Proof::Impossible,
        },
    }
}

const NOT_PROVED: &str = "Windows n’a pas pu confirmer votre identité : rien n’a été changé. Vous pouvez réessayer, ou créer un code PIN Windows dans Paramètres > Comptes > Options de connexion, puis ouvrir le coffre avec Windows Hello.";

/// Creates the first code, or a new one when it was forgotten. Choosing a code
/// opens the vault, so it must not be a way around the lock.
pub fn vault_set_pin(pin: &str, forgotten: bool, accept_risk: bool) -> Result<bool, String> {
    let clean = check_new_pin(pin)?;
    let has_pin = vault_has_pin();
    if has_pin && !forgotten {
        return Err("Un code existe déjà : ouvrez le coffre, puis « Changer le code ».".into());
    }
    let filled = has_pin || !read_vault()?.is_empty();
    if filled && (has_pin || require_vault_unlocked().is_err()) {
        match prove_identity("Confirmez que ce coffre est le vôtre pour choisir son code") {
            Proof::Given => {}
            Proof::Refused => return Err(NOT_PROVED.into()),
            Proof::Impossible if has_pin => {
                return Err("Ce compte Windows n’a ni mot de passe ni Windows Hello : rien ne prouve que ce coffre est le vôtre. Ajoutez un mot de passe ou un code PIN dans Paramètres > Comptes > Options de connexion, puis recommencez.".into())
            }
            Proof::Impossible if !accept_risk => return Err("VAULT_NO_PROOF".into()),
            Proof::Impossible => {}
        }
    }
    store_pin(clean)?;
    let _ = write_json_value("vault_lock", &serde_json::json!({}));
    vault_open_session();
    Ok(true)
}

/// `current` empty: Windows Hello replaces the code in use.
#[tauri::command]
pub async fn vault_change_pin(current: String, pin: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || change_pin(&current, &pin)).await.map_err(|e| e.to_string())?
}

fn change_pin(current: &str, pin: &str) -> Result<(), String> {
    require_vault_unlocked()?;
    let clean = check_new_pin(pin)?;
    if vault_has_pin() {
        if current.trim().is_empty() {
            match vault_authenticate_os("Changer le code du coffre Toolityy Suite") {
                Ok(true) => {}
                Ok(false) => return Err("Authentification Windows refusée : le code n’a pas changé.".into()),
                Err(_) => return Err("Windows Hello n’est pas configuré : entrez votre code actuel.".into()),
            }
        } else if !vault_verify_pin(current)? {
            return Err("Code actuel incorrect : le code n’a pas changé.".into());
        }
    }
    store_pin(clean)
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

/// Puts an entry in the bin of the vault.
pub fn delete_vault_entry(id: &str) -> Result<Vec<VaultEntryDto>, String> {
    change_vault(|l| l.iter_mut().filter(|s| s.id() == id).for_each(|s| s.set_deleted_at(Some(chrono::Utc::now().to_rfc3339()))))?;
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

    /// The vault session is shared by the whole program.
    fn one_vault_test() -> MutexGuard<'static, ()> {
        static ALONE: Mutex<()> = Mutex::new(());
        ALONE.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn entry(title: &str, password: &str, totp: Option<&str>) -> VaultEntryDto {
        VaultEntryDto { title: title.into(), category: "Autre".into(), username: "moi".into(), url: "https://ex.fr".into(), password: password.into(), notes: "note".into(), totp: totp.map(Into::into), ..Default::default() }
    }

    #[test]
    fn old_vault_is_migrated_without_loss_and_codes_travel() {
        let _alone = one_vault_test();
        let p = key_path("vault");
        assert!(p.starts_with(std::env::temp_dir()));
        let old = |id: &str, title: &str, password_enc: String| serde_json::json!({
            "id": id, "title": title, "category": "Banque", "username": "moi", "url": "https://b.fr",
            "password_enc": password_enc, "notes_enc": "", "updated_at": "2026-01-02T03:04:05+00:00" });
        let raw = serde_json::to_string_pretty(&serde_json::json!([old("a", "MaBanque", encrypt_secret("secret-a")), old("b", "Abîmée", "aes256:AAAA".into())])).unwrap();
        fs::write(&p, &raw).unwrap();
        fs::write(p.with_extension("bak"), &raw).unwrap();
        vault_open_session();

        let list = list_vault_entries().unwrap();
        assert_eq!((list[0].title.as_str(), list[0].password.as_str(), list[0].updated_at.as_str()), ("MaBanque", "secret-a", "2026-01-02T03:04:05+00:00"));
        assert!(list[1].unreadable);
        for f in [p.clone(), p.with_extension("bak")] {
            let t = fs::read_to_string(f).unwrap();
            assert!(!t.contains("MaBanque") && t.contains("aes256:AAAA"), "names hidden, unreadable entry untouched");
        }
        assert_eq!(open_secret(&fs::read_to_string(p.with_extension("old-format.sealed")).unwrap()).unwrap(), raw);
        // An unreadable entry is never written over.
        assert!(save_vault_entry(VaultEntryDto { id: "b".into(), ..entry("x", "y", None) }).is_err());

        // Two-factor codes: hidden from the list, kept when the form does not mention them.
        let key = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
        let before_a = read_vault().unwrap()[0].clone();
        let list = save_vault_entry(entry("Site", "p1", Some(key))).unwrap();
        assert!(list[0].has_totp && list[0].totp.is_none());
        assert!(save_vault_entry(entry("Faux", "p", Some("clé!"))).is_err());
        let id = list[0].id.clone();
        save_vault_entry(VaultEntryDto { id: id.clone(), ..entry("Site", "p2", None) }).unwrap();
        let codes = totp_codes(59_000).unwrap();
        assert_eq!((codes.len(), codes[0].code.as_str(), codes[0].left_ms), (1, "287082", 1000));
        let stored = read_vault().unwrap();
        assert_eq!(serde_json::to_string(&stored[1]).unwrap(), serde_json::to_string(&before_a).unwrap(), "other entries are not rewritten");
        assert!(!fs::read_to_string(&p).unwrap().contains(key));

        // Bin, then encrypted export and import.
        delete_vault_entry("b").unwrap();
        purge_vault(Some("a")).unwrap();
        assert_eq!(list_vault_entries().unwrap().len(), 2, "purging only touches the bin");
        purge_vault(None).unwrap();
        assert_eq!(read_vault().unwrap().len(), 2);
        let bk = tmp("export").join("c.t365enc");
        assert_eq!(vault_export(bk.to_str().unwrap(), "motdepasse").unwrap(), 2);
        assert!(!String::from_utf8_lossy(&fs::read(&bk).unwrap()).contains(key));
        save_vault_entry(VaultEntryDto { id: id.clone(), ..entry("Site", "p2", Some("")) }).unwrap();
        assert!(totp_codes(59_000).unwrap().is_empty());
        let r = vault_import_backup(bk.to_str().unwrap(), "motdepasse").unwrap();
        assert_eq!((r.added, r.already_there, r.completed), (0, 1, 1));
        assert_eq!(totp_codes(59_000).unwrap()[0].code, "287082");
        fs::write(&p, "[]").unwrap();
        assert_eq!(vault_import_backup(bk.to_str().unwrap(), "motdepasse").unwrap().added, 2);
        assert_eq!(totp_codes(59_000).unwrap()[0].code, "287082");

        // Changing the code needs the current one.
        store_pin("1234").unwrap();
        assert!(vault_set_pin("9999", false, true).is_err());
        assert!(change_pin("0000", "5678").is_err());
        change_pin("1234", "5678").unwrap();
        assert!(vault_verify_pin("5678").unwrap() && !vault_verify_pin("1234").unwrap());

        // A damaged vault is an error, and is kept.
        let _ = fs::remove_file(p.with_extension("bak"));
        fs::write(&p, "[{\"id\"").unwrap();
        assert!(list_vault_entries().is_err() && save_vault_entry(entry("n", "p", None)).is_err() && delete_vault_entry("a").is_err());
        assert_eq!(fs::read_to_string(&p).unwrap(), "[{\"id\"");
        vault_lock_now();
        assert!(totp_codes(0).is_err() && change_pin("5678", "0000").is_err());
        let _ = fs::remove_file(&p);
        let _ = fs::remove_file(key_path("vault_pin"));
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
        assert_eq!(fs::read_dir(&d).unwrap().count(), 3, "file, backup and damaged copy, no temporary file left");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn vault_commands_are_refused_while_locked() {
        let _alone = one_vault_test();
        vault_lock_now();
        // No Debug on entries: they hold secrets.
        assert_eq!(list_vault_entries().err().as_deref(), Some(VAULT_LOCKED));
        assert_eq!(delete_vault_entry("x").err().as_deref(), Some(VAULT_LOCKED));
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
