//! Long operations that need administrator rights.
//!
//! The interface never runs elevated. It writes a job description, then starts
//! this same executable again through the Windows consent prompt with
//! `--toolityy-elevated <job.json> <sha256>`. The two processes only talk
//! through files in the job folder: status.json, result.json and cancel.

use crate::store;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const FLAG: &str = "--toolityy-elevated";
const JOB_FILES: [&str; 4] = ["job.json", "status.json", "result.json", "cancel"];
/// The helper refreshes its status every second: past this, it is gone.
const DEAD_AFTER_SECS: i64 = 45;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobStatus {
    pub id: String,
    pub kind: String,
    /// "running" | "done" | "error" | "cancelled"
    pub state: String,
    /// 0 to 100, or -1 when the duration is unknown.
    pub pct: f64,
    pub message: String,
    pub updated_at: i64,
}

#[derive(Debug, Serialize, Deserialize)]
struct JobFile {
    id: String,
    kind: String,
    payload: serde_json::Value,
}

/// Progress channel handed to the running operation.
#[derive(Clone)]
pub struct Reporter {
    dir: PathBuf,
    status: Arc<Mutex<JobStatus>>,
}

impl Reporter {
    pub fn set(&self, pct: f64, message: impl Into<String>) {
        let mut s = self.status.lock().unwrap_or_else(|e| e.into_inner());
        s.pct = pct;
        s.message = message.into();
    }

    pub fn cancelled(&self) -> bool {
        self.dir.join("cancel").exists()
    }

    pub fn check(&self) -> Result<(), String> {
        if self.cancelled() {
            Err(CANCELLED.into())
        } else {
            Ok(())
        }
    }

    fn flush(&self) -> Result<(), String> {
        let snapshot = {
            let mut s = self.status.lock().unwrap_or_else(|e| e.into_inner());
            s.updated_at = chrono::Utc::now().timestamp();
            s.clone()
        };
        write_json(&self.dir.join("status.json"), &snapshot)
    }
}

pub const CANCELLED: &str = "Opération annulée.";

fn new_status(id: &str, kind: &str) -> JobStatus {
    JobStatus {
        id: id.into(),
        kind: kind.into(),
        state: "running".into(),
        pct: -1.0,
        message: "En attente de l’autorisation Windows…".into(),
        updated_at: chrono::Utc::now().timestamp(),
    }
}

fn write_json<T: Serialize>(p: &Path, v: &T) -> Result<(), String> {
    let txt = serde_json::to_vec(v).map_err(|e| e.to_string())?;
    store::write_atomic(p, &txt)
}

fn jobs_root() -> PathBuf {
    store::get_appdata_root().join("jobs")
}

fn job_dir(id: &str) -> Result<PathBuf, String> {
    if id.len() != 16 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("Identifiant d’opération invalide.".into());
    }
    Ok(jobs_root().join(id))
}

fn read_status(dir: &Path) -> Option<JobStatus> {
    serde_json::from_slice(&fs::read(dir.join("status.json")).ok()?).ok()
}

pub fn status(id: &str) -> Result<JobStatus, String> {
    let mut s = read_status(&job_dir(id)?).ok_or("Opération introuvable.")?;
    if s.state == "running" && chrono::Utc::now().timestamp() - s.updated_at > DEAD_AFTER_SECS {
        s.state = "error".into();
        s.message = "L’opération s’est interrompue sans terminer.".into();
    }
    Ok(s)
}

pub fn result(id: &str) -> Result<serde_json::Value, String> {
    let bytes = fs::read(job_dir(id)?.join("result.json")).map_err(|e| e.to_string())?;
    serde_json::from_slice(&bytes).map_err(|e| e.to_string())
}

pub fn cancel(id: &str) -> Result<bool, String> {
    fs::write(job_dir(id)?.join("cancel"), b"1").map_err(|e| e.to_string())?;
    Ok(true)
}

/// Results list file names: do not keep them longer than needed.
fn purge_finished_jobs() -> Result<(), String> {
    let Ok(rd) = fs::read_dir(jobs_root()) else { return Ok(()) };
    for ent in rd.flatten() {
        let name = ent.file_name().to_string_lossy().to_string();
        let Ok(dir) = job_dir(&name) else { continue };
        if status(&name).map(|s| s.state == "running").unwrap_or(false) {
            return Err("Une autre opération est déjà en cours.".into());
        }
        for f in JOB_FILES {
            let _ = fs::remove_file(dir.join(f));
        }
        let _ = fs::remove_dir(&dir);
    }
    Ok(())
}

/// Starts an operation and returns its identifier. Blocks while the Windows
/// consent prompt is on screen.
pub fn start(kind: &str, payload: serde_json::Value) -> Result<String, String> {
    if !matches!(kind, "clean" | "startup" | "wipe" | "scan" | "recover" | "image" | "hosts" | "env") {
        return Err("Opération inconnue.".into());
    }
    if !cfg!(target_os = "windows") {
        return Err("Cette fonction est disponible sur Windows uniquement.".into());
    }
    static START: Mutex<()> = Mutex::new(());
    let _guard = START.lock().unwrap_or_else(|e| e.into_inner());
    purge_finished_jobs()?;

    let id = hex::encode(rand::random::<[u8; 8]>());
    let dir = job_dir(&id)?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let job = serde_json::to_vec(&JobFile { id: id.clone(), kind: kind.into(), payload })
        .map_err(|e| e.to_string())?;
    let job_path = dir.join("job.json");
    store::write_atomic(&job_path, &job)?;
    write_json(&dir.join("status.json"), &new_status(&id, kind))?;

    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let params = format!("{} \"{}\" {}", FLAG, job_path.display(), hex::encode(Sha256::digest(&job)));
    if let Err(e) = shell_execute(&exe.to_string_lossy(), &params, true) {
        for f in JOB_FILES {
            let _ = fs::remove_file(dir.join(f));
        }
        let _ = fs::remove_dir(&dir);
        return Err(e);
    }
    Ok(id)
}

/// Starts a short operation and waits for its result.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn run(kind: &str, payload: serde_json::Value) -> Result<serde_json::Value, String> {
    let id = start(kind, payload)?;
    let mut misses = 0;
    loop {
        std::thread::sleep(Duration::from_millis(250));
        match status(&id) {
            Ok(s) if s.state == "done" => return result(&id),
            Ok(s) if s.state == "running" => misses = 0,
            Ok(s) => return Err(s.message),
            // The file may be in the middle of being replaced.
            Err(e) => {
                misses += 1;
                if misses > 20 {
                    return Err(e);
                }
            }
        }
    }
}

#[cfg(target_os = "windows")]
pub fn shell_execute(file: &str, params: &str, as_admin: bool) -> Result<(), String> {
    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: *mut std::ffi::c_void,
            op: *const u16,
            file: *const u16,
            params: *const u16,
            dir: *const u16,
            show: i32,
        ) -> isize;
    }
    let w = |s: &str| s.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let (op, file, params) = (w(if as_admin { "runas" } else { "open" }), w(file), w(params));
    let show = if as_admin { 0 } else { 1 };
    let rc = unsafe {
        ShellExecuteW(std::ptr::null_mut(), op.as_ptr(), file.as_ptr(), params.as_ptr(), std::ptr::null(), show)
    };
    match rc {
        x if x > 32 => Ok(()),
        5 => Err("Autorisation administrateur refusée.".into()),
        x => Err(format!("Lancement impossible (code Windows {}).", x)),
    }
}

#[cfg(not(target_os = "windows"))]
pub fn shell_execute(_file: &str, _params: &str, _as_admin: bool) -> Result<(), String> {
    Err("Cette fonction est disponible sur Windows uniquement.".into())
}

/// Absolute path of a Windows tool. The environment is not trusted for this:
/// an elevated process inherits variables any program of the user can change.
#[cfg(target_os = "windows")]
pub fn system_tool(name: &str) -> PathBuf {
    system_dir().join(name)
}

#[cfg(target_os = "windows")]
pub fn system_dir() -> PathBuf {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetSystemDirectoryW(buf: *mut u16, len: u32) -> u32;
    }
    let mut buf = [0u16; 260];
    let n = unsafe { GetSystemDirectoryW(buf.as_mut_ptr(), buf.len() as u32) } as usize;
    if n == 0 || n >= buf.len() {
        return PathBuf::from("C:\\Windows\\System32");
    }
    PathBuf::from(String::from_utf16_lossy(&buf[..n]))
}

#[cfg(not(target_os = "windows"))]
pub fn system_dir() -> PathBuf {
    PathBuf::from("/")
}

/// Entry point of the helper. Returns false in a normal start.
pub fn run_if_requested() -> bool {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) != Some(FLAG) {
        return false;
    }
    if let (Some(path), Some(sha)) = (args.get(2), args.get(3)) {
        let _ = run_job(Path::new(path), sha);
    }
    true
}

fn run_job(job_path: &Path, sha: &str) -> Result<(), String> {
    let bytes = fs::read(job_path).map_err(|e| e.to_string())?;
    if !hex::encode(Sha256::digest(&bytes)).eq_ignore_ascii_case(sha) {
        return Err("Job modifié.".into());
    }
    let job: JobFile = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    let dir = job_path.parent().ok_or("Chemin invalide")?.to_path_buf();
    let rep = Reporter { dir: dir.clone(), status: Arc::new(Mutex::new(new_status(&job.id, &job.kind))) };
    rep.set(-1.0, "Démarrage…");
    rep.flush()?;

    let stop = Arc::new(AtomicBool::new(false));
    let beat = {
        let (rep, stop) = (rep.clone(), stop.clone());
        std::thread::spawn(move || {
            while !stop.load(Ordering::Relaxed) {
                let _ = rep.flush();
                std::thread::sleep(Duration::from_secs(1));
            }
        })
    };

    let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| match job.kind.as_str() {
        "clean" => crate::pc_care::job_clean(job.payload, &rep),
        "startup" => crate::pc_care::job_startup(job.payload),
        "wipe" => crate::pc_care::job_wipe(job.payload, &rep),
        "scan" => crate::file_recovery::job_scan(job.payload, &rep),
        "recover" => crate::file_recovery::job_recover(job.payload, &rep),
        "image" => crate::system_image::job_capture(job.payload, &rep),
        #[cfg(target_os = "windows")]
        "hosts" => crate::wintools::tools::hosts::job_write(job.payload),
        #[cfg(target_os = "windows")]
        "env" => crate::wintools::tools::envvars::job_apply(job.payload),
        _ => Err("Opération inconnue.".into()),
    }))
    .unwrap_or_else(|_| Err("Erreur interne pendant l’opération.".into()));

    stop.store(true, Ordering::Relaxed);
    let _ = beat.join();

    let outcome = outcome.and_then(|v| write_json(&dir.join("result.json"), &v));
    {
        let mut s = rep.status.lock().unwrap_or_else(|e| e.into_inner());
        match outcome {
            Ok(()) => {
                s.state = "done".into();
                s.pct = 100.0;
                s.message = "Terminé.".into();
            }
            Err(e) => {
                s.state = if e == CANCELLED { "cancelled" } else { "error" }.into();
                s.message = e;
            }
        }
    }
    // The interface may be reading the file at this very moment.
    for _ in 0..20 {
        if rep.flush().is_ok() {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    Err("Statut final non écrit.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn job_ids_cannot_escape_the_jobs_folder() {
        assert!(job_dir("../../etc/passwd").is_err());
        assert!(job_dir("..\\..\\..\\..\\ab").is_err());
        assert!(job_dir("0123456789abcdef").is_ok());
        assert!(start("format", serde_json::json!({})).is_err());
    }

    #[test]
    fn a_job_that_was_modified_is_refused() {
        let d = std::env::temp_dir().join(format!("toolityy_job_{}", std::process::id()));
        fs::create_dir_all(&d).unwrap();
        let p = d.join("job.json");
        fs::write(&p, br#"{"id":"0123456789abcdef","kind":"nope","payload":{}}"#).unwrap();
        assert!(run_job(&p, "00").is_err());
        assert!(!d.join("status.json").exists());
        let sha = hex::encode(Sha256::digest(fs::read(&p).unwrap()));
        run_job(&p, &sha).unwrap();
        assert_eq!(read_status(&d).unwrap().state, "error");
        let _ = fs::remove_dir_all(&d);
    }
}
