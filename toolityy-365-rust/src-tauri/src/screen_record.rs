//! Screen recording. The picture goes to a file that stays readable at any moment
//! (Matroska/WebM written second by second), then is copied into a normal video.
//!
//! Windows: the web view captures (its own picker shows screens and windows) and
//! sends the pieces here. macOS and Linux (X11): ffmpeg captures.

use crate::media_server::{find_ffmpeg, partial_path};
use crate::store;
use crate::video_tools::{ffmpeg_command, Job};
use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};

struct Active {
    id: String,
    file: Option<File>,
    /// The window writes every second: a long silence means that it is gone.
    last: Instant,
    native: Option<Native>,
}

struct Native {
    child: Child,
    writer: std::thread::JoinHandle<()>,
    errors: std::thread::JoinHandle<String>,
}

fn active() -> &'static Mutex<Option<Active>> {
    static A: OnceLock<Mutex<Option<Active>>> = OnceLock::new();
    A.get_or_init(Default::default)
}

fn folder() -> PathBuf {
    store::get_appdata_root().join("recordings")
}

/// The raw file of a recording. Only names made here are accepted.
fn raw_path(id: &str) -> Result<PathBuf, String> {
    let ok = id
        .strip_prefix("rec-")
        .and_then(|r| r.split_once('.'))
        .is_some_and(|(n, ext)| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()) && matches!(ext, "mkv" | "webm"));
    if ok { Ok(folder().join(id)) } else { Err("enregistrement inconnu.".into()) }
}

/// Reserves the only recording slot and creates its file.
fn open_raw(ext: &str) -> Result<(String, File), String> {
    if !matches!(ext, "mkv" | "webm") {
        return Err("format inconnu.".into());
    }
    let mut slot = active().lock().map_err(|e| e.to_string())?;
    if let Some(a) = slot.as_mut() {
        let alive = match a.native.as_mut() {
            Some(n) => matches!(n.child.try_wait(), Ok(None)),
            None => a.last.elapsed() < Duration::from_secs(10),
        };
        if alive {
            return Err("un enregistrement est déjà en cours.".into());
        }
    }
    fs::create_dir_all(folder()).map_err(|e| e.to_string())?;
    let now = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let id = format!("rec-{now}.{ext}");
    let file = File::create(raw_path(&id)?).map_err(|e| e.to_string())?;
    *slot = Some(Active { id: id.clone(), file: Some(file.try_clone().map_err(|e| e.to_string())?), last: Instant::now(), native: None });
    Ok((id, file))
}

#[derive(Serialize, Clone)]
pub struct WindowRef {
    pub id: String,
    pub title: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Backend {
    /// "web", "native" or "none".
    pub kind: String,
    pub message: String,
    pub windows: Vec<WindowRef>,
    pub mic: bool,
    pub system_sound: bool,
}

#[tauri::command]
pub async fn screen_rec_backend() -> Result<Backend, String> {
    tauri::async_runtime::spawn_blocking(backend).await.map_err(|e| e.to_string())
}

#[cfg(target_os = "windows")]
fn backend() -> Backend {
    Backend { kind: "web".into(), message: "Windows vous demandera quel écran ou quelle fenêtre filmer. Le son de l’ordinateur est proposé pour un écran entier.".into(), windows: vec![], mic: true, system_sound: true }
}

#[cfg(target_os = "macos")]
fn backend() -> Backend {
    // Without this sentence in the app's file, macOS closes an app that opens the microphone.
    let mic = std::env::current_exe()
        .ok()
        .and_then(|e| fs::read(e.parent()?.parent()?.join("Info.plist")).ok())
        .is_some_and(|b| String::from_utf8_lossy(&b).contains("NSMicrophoneUsageDescription"));
    Backend {
        kind: "native".into(),
        message: "L’écran entier est filmé. La première fois, macOS demande l’autorisation « Enregistrement de l’écran ». Le son du Mac ne peut pas être capté.".into(),
        windows: vec![],
        mic,
        system_sound: false,
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn backend() -> Backend {
    let wayland = std::env::var("XDG_SESSION_TYPE").is_ok_and(|v| v == "wayland") || std::env::var("WAYLAND_DISPLAY").is_ok();
    let x11 = std::env::var("DISPLAY").is_ok();
    if wayland || !x11 {
        return Backend {
            kind: "none".into(),
            message: "L’enregistrement de l’écran fonctionne sous Linux avec une session X11 (Xorg), pas avec Wayland. Choisissez « Xorg » à l’ouverture de session, ou l’enregistreur de votre bureau.".into(),
            windows: vec![],
            mic: false,
            system_sound: false,
        };
    }
    let xprop = |args: &[&str]| std::process::Command::new("xprop").args(args).output().ok().map(|o| String::from_utf8_lossy(&o.stdout).to_string()).unwrap_or_default();
    let windows = xprop(&["-root", "_NET_CLIENT_LIST"])
        .split_once('#')
        .map(|(_, ids)| {
            ids.split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| s.starts_with("0x"))
                .filter_map(|id| {
                    let title = xprop(&["-id", &id, "_NET_WM_NAME"]).split_once('=')?.1.trim().trim_matches('"').to_string();
                    (!title.is_empty()).then_some(WindowRef { id, title })
                })
                .collect()
        })
        .unwrap_or_default();
    Backend { kind: "native".into(), message: "Écran entier ou une fenêtre. Le son passe par PulseAudio ou PipeWire.".into(), windows, mic: true, system_sound: true }
}

#[tauri::command]
pub fn screen_rec_begin(ext: String) -> Result<String, String> {
    open_raw(&ext).map(|r| r.0)
}

/// A piece of the recording, as raw bytes. An empty piece only says "still here".
#[tauri::command]
pub fn screen_rec_append(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let id = request.headers().get("x-rec").and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
    let from_json;
    let bytes: &[u8] = match request.body() {
        tauri::ipc::InvokeBody::Raw(b) => b,
        tauri::ipc::InvokeBody::Json(v) => {
            from_json = serde_json::from_value::<Vec<u8>>(v.clone()).unwrap_or_default();
            &from_json
        }
    };
    append(&id, bytes)
}

fn append(id: &str, bytes: &[u8]) -> Result<(), String> {
    let mut slot = active().lock().map_err(|e| e.to_string())?;
    let a = slot.as_mut().filter(|a| a.id == id && a.native.is_none()).ok_or("enregistrement terminé.")?;
    a.last = Instant::now();
    match a.file.as_mut() {
        Some(f) => f.write_all(bytes).map_err(|e| format!("écriture impossible ({e})")),
        None => Err("enregistrement terminé.".into()),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeOptions {
    /// Empty for the whole screen, else a window id given by `screen_rec_backend`.
    pub window: String,
    pub fps: u32,
    pub mic: bool,
    pub system_sound: bool,
}

#[cfg(target_os = "macos")]
fn capture_args(ffmpeg: &str, o: &NativeOptions) -> Result<Vec<String>, String> {
    let list = ffmpeg_command(ffmpeg).args(["-hide_banner", "-f", "avfoundation", "-list_devices", "true", "-i", ""]).output().map_err(|e| e.to_string())?;
    let log = String::from_utf8_lossy(&list.stderr).to_string();
    let screen = log
        .lines()
        .find(|l| l.contains("Capture screen"))
        .and_then(|l| l.split('[').next_back()?.split(']').next()?.parse::<u32>().ok())
        .ok_or("macOS ne donne pas accès à l’écran. Autorisez Toolityy dans Réglages > Confidentialité > Enregistrement de l’écran.")?;
    let sound = if o.mic { "default" } else { "none" };
    Ok(["-f", "avfoundation", "-capture_cursor", "1", "-framerate", &o.fps.to_string(), "-i", &format!("{screen}:{sound}")].map(String::from).to_vec())
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn capture_args(_ffmpeg: &str, o: &NativeOptions) -> Result<Vec<String>, String> {
    let mut a: Vec<String> = ["-thread_queue_size", "512", "-f", "x11grab", "-framerate", &o.fps.to_string()].map(String::from).to_vec();
    if !o.window.is_empty() {
        if !o.window.strip_prefix("0x").is_some_and(|h| !h.is_empty() && h.bytes().all(|b| b.is_ascii_hexdigit())) {
            return Err("fenêtre inconnue.".into());
        }
        a.extend(["-window_id".into(), o.window.clone()]);
    }
    a.extend(["-i".into(), std::env::var("DISPLAY").unwrap_or_else(|_| ":0".into())]);
    let mut sounds = 0;
    for (on, src) in [(o.mic, "default"), (o.system_sound, "@DEFAULT_MONITOR@")] {
        if on {
            a.extend(["-thread_queue_size", "512", "-f", "pulse", "-i", src].map(String::from));
            sounds += 1;
        }
    }
    if sounds == 2 {
        a.extend(["-filter_complex", "[1:a][2:a]amix=inputs=2:duration=longest:normalize=0[a]", "-map", "0:v", "-map", "[a]"].map(String::from));
    }
    Ok(a)
}

#[cfg(target_os = "windows")]
fn capture_args(_ffmpeg: &str, _o: &NativeOptions) -> Result<Vec<String>, String> {
    Err("non utilisé sous Windows.".into())
}

#[tauri::command]
pub async fn screen_rec_start_native(options: NativeOptions) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let ffmpeg = find_ffmpeg().ok_or("FFMPEG_MISSING")?;
        let mut args = capture_args(&ffmpeg, &NativeOptions { fps: options.fps.clamp(10, 60), ..options })?;
        args.extend(
            ["-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "18", "-g", "60", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-f", "matroska", "-flush_packets", "1", "pipe:1"]
                .map(String::from),
        );
        let (id, mut file) = open_raw("mkv")?;
        let drop_it = |e: String| {
            if let Ok(mut s) = active().lock() {
                *s = None;
            }
            let _ = raw_path(&id).map(fs::remove_file);
            e
        };
        // ffmpeg writes to us: if the app dies, its pipe closes and it stops by itself.
        let mut child = ffmpeg_command(&ffmpeg)
            .args(["-hide_banner", "-loglevel", "error"])
            .args(&args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| drop_it(e.to_string()))?;
        let (Some(mut out), Some(mut err)) = (child.stdout.take(), child.stderr.take()) else {
            return Err(drop_it("capture impossible.".into()));
        };
        let writer = std::thread::spawn(move || {
            let mut buf = vec![0u8; 1 << 16];
            while let Ok(n) = out.read(&mut buf) {
                if n == 0 || file.write_all(&buf[..n]).is_err() {
                    break;
                }
            }
        });
        let errors = std::thread::spawn(move || {
            let mut b = Vec::new();
            let _ = err.read_to_end(&mut b);
            String::from_utf8_lossy(&b).trim().lines().last().unwrap_or_default().to_string()
        });
        if let Some(a) = active().lock().map_err(|e| e.to_string())?.as_mut() {
            a.file = None;
            a.native = Some(Native { child, writer, errors });
        }
        // A refused capture ends at once: better said now than after ten minutes.
        std::thread::sleep(Duration::from_millis(1200));
        if !native_running() {
            let why = active().lock().ok().and_then(|mut s| s.take()).and_then(|a| a.native).and_then(|n| n.errors.join().ok()).unwrap_or_default();
            return Err(drop_it(format!("la capture a été refusée. {why}")));
        }
        Ok(id)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn native_running() -> bool {
    active().lock().ok().and_then(|mut s| s.as_mut().and_then(|a| a.native.as_mut().map(|n| matches!(n.child.try_wait(), Ok(None))))).unwrap_or(false)
}

/// Lets the window notice that a capture stopped by itself.
#[tauri::command]
pub fn screen_rec_running() -> bool {
    native_running()
}

/// Ends the recording and returns the finished video.
#[tauri::command]
pub async fn screen_rec_stop(id: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let taken = {
            let mut slot = active().lock().map_err(|e| e.to_string())?;
            if slot.as_ref().is_some_and(|a| a.id == id) { slot.take() } else { None }
        };
        if let Some(n) = taken.and_then(|a| a.native) {
            stop_native(n);
        }
        save(&id)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn stop_native(mut n: Native) {
    if let Some(mut i) = n.child.stdin.take() {
        let _ = i.write_all(b"q\n");
    }
    let t = Instant::now();
    while matches!(n.child.try_wait(), Ok(None)) && t.elapsed() < Duration::from_secs(10) {
        std::thread::sleep(Duration::from_millis(50));
    }
    let _ = n.child.kill();
    let _ = n.child.wait();
    let _ = n.writer.join();
}

fn save(id: &str) -> Result<String, String> {
    let raw = raw_path(id)?;
    if fs::metadata(&raw).map(|m| m.len()).unwrap_or(0) < 1000 {
        let _ = fs::remove_file(&raw);
        return Err("rien n’a été enregistré.".into());
    }
    let dir = dirs::video_dir().or_else(dirs::home_dir).ok_or("dossier Vidéos introuvable.")?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    save_into(&raw, &dir).map(|p| p.to_string_lossy().to_string())
}

/// Copies the raw recording into a normal video. The raw file goes only once the video is there.
fn save_into(raw: &Path, dir: &Path) -> Result<PathBuf, String> {
    let when = chrono::Local::now().format("%Y-%m-%d %Hh%M");
    let name = |ext: &str| (1..1000).map(|n| dir.join(if n == 1 { format!("Enregistrement écran {when}.{ext}") } else { format!("Enregistrement écran {when} ({n}).{ext}") })).find(|p| !p.exists()).ok_or("aucun nom libre.".to_string());
    let raw_ext = raw.extension().unwrap_or_default().to_string_lossy().to_string();
    let src = raw.to_string_lossy().to_string();
    let tries: &[(&str, &[&str])] = if raw_ext == "mkv" {
        &[("mp4", &["-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"]), ("mkv", &["-c", "copy"])]
    } else {
        &[("webm", &["-c", "copy"])]
    };
    if let Some(ffmpeg) = find_ffmpeg() {
        for (ext, codec) in tries {
            let out = name(ext)?;
            let part = partial_path(&out);
            let mut args: Vec<String> = vec!["-i".into(), src.clone(), "-map".into(), "0:v:0".into(), "-map".into(), "0:a:0?".into()];
            args.extend(codec.iter().map(|s| s.to_string()));
            args.push(part.to_string_lossy().to_string());
            // A recording cut by a crash ends badly, but everything before is kept.
            let done = Job::default().run(&ffmpeg, &args, None, |_| ()).is_ok();
            if done && fs::metadata(&part).map(|m| m.len() > 1000).unwrap_or(false) && fs::rename(&part, &out).is_ok() {
                let _ = fs::remove_file(raw);
                return Ok(out);
            }
            let _ = fs::remove_file(&part);
        }
    }
    let out = name(&raw_ext)?;
    if fs::rename(raw, &out).is_err() {
        fs::copy(raw, &out).map_err(|e| format!("{e}. L’enregistrement est conservé : {src}"))?;
        let _ = fs::remove_file(raw);
    }
    Ok(out)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pending {
    pub id: String,
    pub size: u64,
    pub modified_ms: u64,
}

/// Recordings left by a crash or a sudden stop.
#[tauri::command]
pub fn screen_rec_pending() -> Vec<Pending> {
    let current = active().lock().ok().and_then(|s| s.as_ref().map(|a| a.id.clone()));
    let Ok(rd) = fs::read_dir(folder()) else { return vec![] };
    let mut list: Vec<Pending> = rd
        .flatten()
        .filter_map(|e| {
            let id = e.file_name().to_string_lossy().to_string();
            let m = e.metadata().ok()?;
            (raw_path(&id).is_ok() && m.len() > 1000 && current.as_deref() != Some(&id)).then(|| Pending {
                id,
                size: m.len(),
                modified_ms: m.modified().ok().and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(0),
            })
        })
        .collect();
    list.sort_by_key(|p| std::cmp::Reverse(p.modified_ms));
    list
}

#[tauri::command]
pub fn screen_rec_discard(id: String) -> Result<(), String> {
    if active().lock().ok().is_some_and(|s| s.as_ref().is_some_and(|a| a.id == id)) {
        return Err("cet enregistrement est en cours.".into());
    }
    fs::remove_file(raw_path(&id)?).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_its_own_files_are_reachable() {
        assert!(raw_path("rec-123.mkv").is_ok());
        for bad in ["", "rec-.mkv", "../rec-1.mkv", "rec-1.mp4", "rec-1/../../x.mkv", "rec-1.mkv/.."] {
            assert!(raw_path(bad).is_err(), "{bad}");
        }
    }

    // Needs ffmpeg on the PATH. No screen is captured: the picture is synthetic.
    #[test]
    #[ignore]
    fn screen_record_saves_a_recording_cut_in_the_middle() {
        let d = std::env::temp_dir().join(format!("toolityy_rec_{}", std::process::id()));
        fs::create_dir_all(&d).unwrap();
        let raw = d.join("rec-1.mkv");
        let made = ffmpeg_command(&find_ffmpeg().unwrap())
            .args(["-f", "lavfi", "-i", "testsrc2=d=4:s=320x240", "-f", "lavfi", "-i", "sine=d=4", "-c:v", "libx264", "-g", "25", "-pix_fmt", "yuv420p", "-c:a", "aac", "-f", "matroska", "pipe:1"])
            .output()
            .unwrap();
        fs::write(&raw, &made.stdout[..made.stdout.len() * 7 / 10]).unwrap();
        let out = save_into(&raw, &d).unwrap();
        assert_eq!(out.extension().unwrap(), "mp4");
        let s = crate::media_server::probe_media_info(&out.to_string_lossy()).duration_sec;
        assert!(s > 1.5 && s < 3.9, "{s}");
        assert!(!raw.exists());
        let _ = fs::remove_dir_all(&d);
    }
}
