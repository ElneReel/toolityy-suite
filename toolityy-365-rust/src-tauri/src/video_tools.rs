//! Video work done by ffmpeg beside the plain export: graphics card encoding,
//! stabilisation, noise reduction, tracks of a film, and the media cache limits.

use crate::media_server::{find_ffmpeg, partial_path, probe_media_info};
use crate::store;
use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};

/// ffmpeg command without a console window and without a keyboard.
pub fn ffmpeg_command(ffmpeg: &str) -> Command {
    let mut cmd = Command::new(ffmpeg);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.stdin(Stdio::null());
    cmd
}

fn strings(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| s.to_string()).collect()
}

// ==================== JOBS ====================

/// One ffmpeg job that can be cancelled at any time, even between two passes.
#[derive(Default)]
pub struct Job {
    cancelled: AtomicBool,
    child: Mutex<Option<Child>>,
}

impl Job {
    pub fn reset(&self) {
        self.cancelled.store(false, Ordering::SeqCst);
    }
    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }
    /// True when something was running.
    pub fn cancel(&self) -> bool {
        self.cancelled.store(true, Ordering::SeqCst);
        match self.child.lock().ok().and_then(|mut c| c.as_mut().map(|c| c.kill().is_ok())) {
            Some(ok) => ok,
            None => false,
        }
    }

    /// Runs ffmpeg to the end. `progress` receives the seconds already written.
    /// The error is the last line ffmpeg wrote.
    pub fn run(&self, ffmpeg: &str, args: &[String], cwd: Option<&Path>, mut progress: impl FnMut(f64)) -> Result<(), String> {
        let mut cmd = ffmpeg_command(ffmpeg);
        cmd.args(["-hide_banner", "-loglevel", "error", "-y", "-progress", "pipe:1", "-nostats"]).args(args);
        if let Some(d) = cwd {
            cmd.current_dir(d);
        }
        cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = cmd.spawn().map_err(|e| format!("Démarrage FFmpeg impossible : {e}"))?;
        let (out, err) = (child.stdout.take(), child.stderr.take());
        if let Ok(mut slot) = self.child.lock() {
            *slot = Some(child);
        }
        if self.is_cancelled() {
            self.cancel();
        }
        // Read apart: a full error pipe would block ffmpeg for ever.
        let errors = std::thread::spawn(move || {
            let mut last = String::new();
            if let Some(e) = err {
                for line in BufReader::new(e).split(b'\n').map_while(Result::ok) {
                    let line = String::from_utf8_lossy(&line).trim().to_string();
                    if !line.is_empty() {
                        last = line;
                    }
                }
            }
            last
        });
        if let Some(o) = out {
            for line in BufReader::new(o).lines().map_while(Result::ok) {
                if let Some(us) = line.strip_prefix("out_time_us=").and_then(|v| v.trim().parse::<f64>().ok()) {
                    progress(us / 1_000_000.0);
                }
            }
        }
        let last = errors.join().unwrap_or_default();
        // The pipes are closed: the process is ending, waiting under the lock is short.
        let done = self.child.lock().ok().and_then(|mut c| c.take()).map(|mut c| c.wait());
        if self.is_cancelled() {
            return Err("annulé".into());
        }
        match done {
            Some(Ok(s)) if s.success() => Ok(()),
            Some(Err(e)) => Err(e.to_string()),
            _ => Err(if last.is_empty() { "FFmpeg s’est arrêté sans explication.".into() } else { last }),
        }
    }
}

// ==================== GRAPHICS CARD ENCODING ====================

#[derive(Clone, Copy, PartialEq, Eq, Debug, Hash)]
pub enum Gpu {
    Nvenc,
    Qsv,
    Amf,
    VideoToolbox,
    /// Intel Macs have no constant quality mode.
    VideoToolboxRate,
}

impl Gpu {
    pub fn label(self) -> &'static str {
        match self {
            Gpu::Nvenc => "carte graphique NVIDIA (NVENC)",
            Gpu::Qsv => "carte graphique Intel (Quick Sync)",
            Gpu::Amf => "carte graphique AMD (AMF)",
            Gpu::VideoToolbox | Gpu::VideoToolboxRate => "puce vidéo du Mac (VideoToolbox)",
        }
    }
}

const CANDIDATES: &[Gpu] = if cfg!(target_os = "macos") {
    &[Gpu::VideoToolbox, Gpu::VideoToolboxRate]
} else {
    &[Gpu::Nvenc, Gpu::Qsv, Gpu::Amf]
};

/// Video arguments of a graphics card encoder, for a quality close to x264/x265 at the same `crf`.
pub fn gpu_args(gpu: Gpu, hevc: bool, crf: u32, width: u32, height: u32, fps: u32) -> Vec<String> {
    let family = if hevc { "hevc" } else { "h264" };
    let q = crf.to_string();
    let mut a = match gpu {
        Gpu::Nvenc => strings(&["-c:v", &format!("{family}_nvenc"), "-preset", "p5", "-rc", "vbr", "-cq", &q, "-b:v", "0", "-pix_fmt", "yuv420p"]),
        Gpu::Qsv => strings(&["-c:v", &format!("{family}_qsv"), "-preset", "medium", "-global_quality", &q, "-pix_fmt", "nv12"]),
        Gpu::Amf => strings(&["-c:v", &format!("{family}_amf"), "-quality", "quality", "-rc", "cqp", "-qp_i", &q, "-qp_p", &q, "-pix_fmt", "yuv420p"]),
        Gpu::VideoToolbox => strings(&["-c:v", &format!("{family}_videotoolbox"), "-allow_sw", "0", "-q:v", &(100 - (crf * 7 / 4).min(80)).to_string(), "-pix_fmt", "yuv420p"]),
        Gpu::VideoToolboxRate => {
            let rate = f64::from(width) * f64::from(height) * f64::from(fps) * 0.12 * 2f64.powf((20.0 - f64::from(crf)) / 6.0);
            strings(&["-c:v", &format!("{family}_videotoolbox"), "-allow_sw", "0", "-b:v", &format!("{}k", (rate / 1000.0).clamp(1500.0, 80_000.0) as u32), "-pix_fmt", "yuv420p"])
        }
    };
    if hevc {
        a.extend(strings(&["-tag:v", "hvc1"]));
    }
    a
}

pub fn software_args(hevc: bool, crf: u32) -> Vec<String> {
    let q = crf.to_string();
    if hevc {
        strings(&["-c:v", "libx265", "-preset", "fast", "-crf", &q, "-pix_fmt", "yuv420p", "-tag:v", "hvc1"])
    } else {
        strings(&["-c:v", "libx264", "-preset", "veryfast", "-crf", &q, "-pix_fmt", "yuv420p"])
    }
}

/// Encodes a third of a second of a test picture; the encoder being listed by ffmpeg proves nothing.
fn trial(ffmpeg: &str, gpu: Gpu, hevc: bool) -> bool {
    let mut cmd = ffmpeg_command(ffmpeg);
    cmd.args(["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=0.35"])
        .args(gpu_args(gpu, hevc, 23, 640, 360, 30))
        .args(["-f", "null", "-"])
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let Ok(mut child) = cmd.spawn() else { return false };
    let t = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(s)) => return s.success(),
            Ok(None) if t.elapsed() < Duration::from_secs(12) => std::thread::sleep(Duration::from_millis(25)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}

type GpuCache = Mutex<HashMap<(String, bool), Option<Gpu>>>;
fn gpu_cache() -> &'static GpuCache {
    static CACHE: OnceLock<GpuCache> = OnceLock::new();
    CACHE.get_or_init(Default::default)
}

/// The encoder that really works here, found once per session.
pub fn detect_gpu(ffmpeg: &str, hevc: bool) -> Option<Gpu> {
    let key = (ffmpeg.to_string(), hevc);
    if let Some(known) = gpu_cache().lock().ok().and_then(|c| c.get(&key).copied()) {
        return known;
    }
    let found = CANDIDATES.iter().copied().find(|g| trial(ffmpeg, *g, hevc));
    if let Ok(mut c) = gpu_cache().lock() {
        c.insert(key, found);
    }
    found
}

/// After a failure in the middle of a file, the card is left alone until the next start.
fn give_up_gpu(ffmpeg: &str, hevc: bool) {
    if let Ok(mut c) = gpu_cache().lock() {
        c.insert((ffmpeg.to_string(), hevc), None);
    }
}

/// Encoding attempts in order: the card when there is one, then the processor.
pub struct Attempt {
    pub gpu: Option<Gpu>,
    pub args: Vec<String>,
}

pub fn attempts(ffmpeg: &str, use_gpu: bool, hevc: bool, crf: u32, size: (u32, u32), fps: u32) -> Vec<Attempt> {
    let mut list = Vec::new();
    if use_gpu {
        if let Some(g) = detect_gpu(ffmpeg, hevc) {
            list.push(Attempt { gpu: Some(g), args: gpu_args(g, hevc, crf, size.0, size.1, fps) });
        }
    }
    list.push(Attempt { gpu: None, args: software_args(hevc, crf) });
    list
}

/// Tries each attempt until one works. `say` announces the encoder used.
pub fn encode_with_fallback(
    job: &Job,
    ffmpeg: &str,
    hevc: bool,
    list: &[Attempt],
    build: impl Fn(&[String]) -> Vec<String>,
    cwd: Option<&Path>,
    mut say: impl FnMut(Option<Gpu>, bool),
    mut progress: impl FnMut(f64),
) -> Result<Option<Gpu>, String> {
    let mut last = String::from("aucun encodeur");
    let mut card_failed = false;
    for (i, a) in list.iter().enumerate() {
        say(a.gpu, i > 0);
        match job.run(ffmpeg, &build(&a.args), cwd, &mut progress) {
            Ok(()) => {
                // Only the card is to blame when the processor manages the same file.
                if card_failed {
                    give_up_gpu(ffmpeg, hevc);
                }
                return Ok(a.gpu);
            }
            Err(_) if job.is_cancelled() => return Err("annulé".into()),
            Err(e) => {
                card_failed |= a.gpu.is_some();
                last = e;
            }
        }
    }
    Err(last)
}

#[tauri::command]
pub async fn video_gpu_detect() -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let ffmpeg = find_ffmpeg()?;
        detect_gpu(&ffmpeg, false).map(|g| g.label().to_string())
    })
    .await
    .map_err(|e| e.to_string())
}

// ==================== STABILISATION AND NOISE REDUCTION ====================

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct ToolStatus {
    pub running: bool,
    pub pct: f64,
    pub message: String,
}

fn tool_job() -> &'static Job {
    static J: OnceLock<Job> = OnceLock::new();
    J.get_or_init(Job::default)
}
fn tool_state() -> &'static Mutex<ToolStatus> {
    static S: OnceLock<Mutex<ToolStatus>> = OnceLock::new();
    S.get_or_init(Default::default)
}
fn tool_say(pct: f64, message: &str) {
    if let Ok(mut s) = tool_state().lock() {
        *s = ToolStatus { running: true, pct: pct.clamp(0.0, 99.0), message: message.into() };
    }
}

pub fn has_filter(ffmpeg: &str, name: &str) -> bool {
    let Ok(out) = ffmpeg_command(ffmpeg).args(["-hide_banner", "-filters"]).output() else { return false };
    String::from_utf8_lossy(&out.stdout).lines().any(|l| l.split_whitespace().nth(1) == Some(name))
}

/// "film.mp4" -> "film (stabilisé).mp4", numbered when taken. Next to the original
/// if that folder can be written, else in the user's videos.
fn new_file_beside(input: &Path, word: &str, ext: &str) -> Result<PathBuf, String> {
    let stem = input.file_stem().unwrap_or_default().to_string_lossy().to_string();
    let mut dirs_to_try: Vec<PathBuf> = input.parent().map(|p| p.to_path_buf()).into_iter().collect();
    dirs_to_try.extend(dirs::video_dir());
    for dir in dirs_to_try {
        for n in 1..1000 {
            let suffix = if n == 1 { String::new() } else { format!(" {n}") };
            let p = dir.join(format!("{stem} ({word}{suffix}).{ext}"));
            // Reserved at once: a second job never picks the same name.
            match fs::OpenOptions::new().write(true).create_new(true).open(&p) {
                Ok(_) => return Ok(p),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(_) => break,
            }
        }
    }
    Err("aucun dossier où écrire le nouveau fichier.".into())
}

fn finish(part: &Path, out: &Path, res: Result<(), String>) -> Result<(), String> {
    let res = res.and_then(|()| {
        if fs::metadata(part).map(|m| m.len() > 1000).unwrap_or(false) {
            fs::rename(part, out).map_err(|e| e.to_string())
        } else {
            Err("le fichier obtenu est vide.".into())
        }
    });
    if res.is_err() {
        let _ = fs::remove_file(part);
        // Only the empty file reserved above.
        if fs::metadata(out).map(|m| m.len() == 0).unwrap_or(false) {
            let _ = fs::remove_file(out);
        }
    }
    res
}

/// Filters of the last pass. `vidstab`: the measures are in "t.trf" of the working folder.
fn stabilise_filter(strength: u32, vidstab: bool) -> String {
    let s = strength.clamp(1, 100);
    if vidstab {
        format!("vidstabtransform=input=t.trf:smoothing={}:optzoom=1:interpol=bicubic,unsharp=5:5:0.6:3:3:0.3", 5 + s * 45 / 100)
    } else {
        let r = 16 * (1 + s * 3 / 100);
        format!("deshake=rx={r}:ry={r}:edge=mirror")
    }
}

pub fn stabilise(ffmpeg: &str, input: &Path, strength: u32, use_gpu: bool) -> Result<PathBuf, String> {
    let job = tool_job();
    let src = input.to_string_lossy().to_string();
    let duration = probe_media_info(&src).duration_sec.max(0.5);
    let vidstab = has_filter(ffmpeg, "vidstabtransform") && has_filter(ffmpeg, "vidstabdetect");
    // ffmpeg runs inside this folder: a Windows path cannot be written safely in a filter.
    let work = std::env::temp_dir().join(format!("toolityy_stab_{:08x}", rand::random::<u32>()));
    fs::create_dir_all(&work).map_err(|e| e.to_string())?;
    let result = (|| {
        let mut base = 0.0;
        if vidstab {
            tool_say(0.0, "Analyse des mouvements…");
            let shake = 4 + strength.clamp(1, 100) * 6 / 100;
            let args = strings(&["-i", &src, "-map", "0:v:0", "-vf", &format!("vidstabdetect=shakiness={shake}:accuracy=15:result=t.trf"), "-an", "-f", "null", "-"]);
            job.run(ffmpeg, &args, Some(&work), |t| tool_say(t / duration * 45.0, "Analyse des mouvements…"))?;
            base = 45.0;
        }
        let out = new_file_beside(input, "stabilisé", "mp4")?;
        let part = partial_path(&out);
        let filter = format!("{},format=yuv420p,scale=trunc(iw/2)*2:trunc(ih/2)*2", stabilise_filter(strength, vidstab));
        let build = |v: &[String]| {
            let mut a = strings(&["-i", &src, "-map", "0:v:0", "-map", "0:a:0?", "-vf", &filter]);
            a.extend_from_slice(v);
            a.extend(strings(&["-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", &part.to_string_lossy()]));
            a
        };
        let msg = Mutex::new(String::new());
        let list = attempts(ffmpeg, use_gpu, false, 18, (1920, 1080), 30);
        let res = encode_with_fallback(job, ffmpeg, false, &list, build, Some(&work),
            |g, again| *msg.lock().unwrap() = match (g, again) {
                (Some(g), _) => format!("Stabilisation, {}…", g.label()),
                (None, true) => "La carte graphique a échoué : reprise avec le processeur…".into(),
                (None, false) => "Stabilisation…".into(),
            },
            |t| tool_say(base + t / duration * (99.0 - base), &msg.lock().unwrap()));
        finish(&part, &out, res.map(|_| ()))?;
        Ok(out)
    })();
    let _ = fs::remove_dir_all(&work);
    result
}

/// Spectral noise reduction of the sound; the picture is copied as it is.
pub fn denoise(ffmpeg: &str, input: &Path, strength: u32) -> Result<PathBuf, String> {
    if !has_filter(ffmpeg, "afftdn") {
        return Err("ce moteur vidéo ne contient pas la réduction de bruit.".into());
    }
    let src = input.to_string_lossy().to_string();
    let info = probe_media_info(&src);
    if info.audio_codec.is_empty() {
        return Err("ce fichier n’a pas de son.".into());
    }
    let duration = info.duration_sec.max(0.5);
    let nr = 6 + strength.clamp(1, 100) * 30 / 100;
    let filter = format!("afftdn=nr={nr}:nf=-30:tn=1");
    let tries: &[(&str, &[&str])] = if info.video_codec.is_empty() {
        &[("flac", &["-vn", "-c:a", "flac"])]
    } else {
        &[
            ("mp4", &["-map", "0:v:0", "-map", "0:a:0", "-c:v", "copy", "-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart"]),
            ("mkv", &["-map", "0:v:0", "-map", "0:a:0", "-c:v", "copy", "-c:a", "aac", "-b:a", "256k"]),
        ]
    };
    let mut last = String::new();
    for (ext, codec) in tries {
        let out = new_file_beside(input, "son nettoyé", ext)?;
        let part = partial_path(&out);
        let mut args = strings(&["-i", &src, "-af", &filter]);
        args.extend(strings(codec));
        args.push(part.to_string_lossy().to_string());
        let res = tool_job().run(ffmpeg, &args, None, |t| tool_say(t / duration * 99.0, "Réduction du bruit…"));
        match finish(&part, &out, res) {
            Ok(()) => return Ok(out),
            Err(e) if tool_job().is_cancelled() => return Err(e),
            Err(e) => last = e,
        }
    }
    Err(last)
}

/// "stabilize" or "denoise". Returns the new file; the original is never touched.
#[tauri::command]
pub async fn video_tool_run(kind: String, input_path: String, strength: u32, use_gpu: bool) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let ffmpeg = find_ffmpeg().ok_or("FFMPEG_MISSING")?;
        {
            let mut s = tool_state().lock().map_err(|e| e.to_string())?;
            if s.running {
                return Err("Un autre traitement est en cours.".to_string());
            }
            *s = ToolStatus { running: true, pct: 0.0, message: "Préparation…".into() };
        }
        tool_job().reset();
        let input = Path::new(&input_path);
        let res = if !input.is_file() {
            Err("fichier introuvable.".into())
        } else if kind == "stabilize" {
            stabilise(&ffmpeg, input, strength, use_gpu)
        } else {
            denoise(&ffmpeg, input, strength)
        };
        if let Ok(mut s) = tool_state().lock() {
            *s = ToolStatus::default();
        }
        res.map(|p| p.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn video_tool_status() -> ToolStatus {
    tool_state().lock().map(|s| s.clone()).unwrap_or_default()
}

#[tauri::command]
pub fn video_tool_cancel() {
    tool_job().cancel();
}

// ==================== TRACKS OF A FILM ====================

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MediaTrack {
    /// Position among the tracks of the same kind.
    pub index: usize,
    pub lang: String,
    pub title: String,
    pub codec: String,
    pub default: bool,
    /// False for subtitles made of pictures (DVD, Blu-ray): they cannot be shown as text.
    pub text: bool,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct MediaTracks {
    pub audio: Vec<MediaTrack>,
    pub subs: Vec<MediaTrack>,
}

/// Reads the "Stream #" lines that `ffmpeg -i` prints.
fn parse_tracks(log: &str) -> MediaTracks {
    let mut t = MediaTracks::default();
    let mut last = 0; // 1 audio, 2 subtitle
    for line in log.lines() {
        let l = line.trim();
        if let Some(rest) = l.strip_prefix("Stream #") {
            last = 0;
            for (word, kind) in [(": Audio: ", 1), (": Subtitle: ", 2)] {
                let Some((head, info)) = rest.split_once(word) else { continue };
                let list = if kind == 1 { &mut t.audio } else { &mut t.subs };
                let codec = info.split([' ', ',', '(']).next().unwrap_or("").to_string();
                let lang = head.split_once('(').and_then(|(_, r)| r.split_once(')')).map(|(l, _)| l.to_string()).unwrap_or_default();
                list.push(MediaTrack {
                    index: list.len(),
                    lang: if lang == "und" { String::new() } else { lang },
                    title: String::new(),
                    text: !matches!(codec.as_str(), "hdmv_pgs_subtitle" | "dvd_subtitle" | "dvb_subtitle" | "xsub"),
                    default: info.contains("(default)"),
                    codec,
                });
                last = kind;
                break;
            }
        } else if let Some(v) = l.strip_prefix("title").and_then(|r| r.trim_start().strip_prefix(':')) {
            let list = match last {
                1 => &mut t.audio,
                2 => &mut t.subs,
                _ => continue,
            };
            if let Some(x) = list.last_mut() {
                x.title = v.trim().to_string();
            }
        }
    }
    t
}

fn media_log(ffmpeg: &str, path: &str) -> String {
    ffmpeg_command(ffmpeg).args(["-hide_banner", "-i", path]).output().map(|o| String::from_utf8_lossy(&o.stderr).to_string()).unwrap_or_default()
}

#[tauri::command]
pub async fn media_tracks(file_path: String) -> Result<MediaTracks, String> {
    tauri::async_runtime::spawn_blocking(move || match find_ffmpeg() {
        Some(f) => parse_tracks(&media_log(&f, &file_path)),
        None => MediaTracks::default(),
    })
    .await
    .map_err(|e| e.to_string())
}

/// Text of a subtitle track held inside the film, as SRT.
#[tauri::command]
pub async fn media_extract_subtitle(file_path: String, index: usize) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let ffmpeg = find_ffmpeg().ok_or("FFMPEG_MISSING")?;
        let out = ffmpeg_command(&ffmpeg)
            .args(["-hide_banner", "-loglevel", "error", "-i", &file_path, "-map", &format!("0:s:{index}"), "-f", "srt", "pipe:1"])
            .output()
            .map_err(|e| e.to_string())?;
        let text = String::from_utf8_lossy(&out.stdout).to_string();
        if text.trim().is_empty() {
            return Err(String::from_utf8_lossy(&out.stderr).lines().last().unwrap_or("piste vide").to_string());
        }
        Ok(text)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// When the picture is copied, playback restarts on the key image before the
/// requested time. Gives that real start, so that the clock and subtitles stay right.
pub fn copy_start(ffmpeg: &str, path: &str, at: f64) -> Option<f64> {
    if at <= 0.1 {
        return Some(0.0);
    }
    let out = ffmpeg_command(ffmpeg)
        .args(["-hide_banner", "-copyts", "-ss", &format!("{at:.3}"), "-i", path, "-map", "0:v:0", "-c", "copy", "-frames:v", "1", "-f", "framecrc", "-"])
        .output()
        .ok()?;
    let (text, log) = (String::from_utf8_lossy(&out.stdout).to_string(), String::from_utf8_lossy(&out.stderr).to_string());
    let tb = text.lines().find_map(|l| l.strip_prefix("#tb 0:"))?.trim().split_once('/').and_then(|(a, b)| Some(a.parse::<f64>().ok()? / b.parse::<f64>().ok()?))?;
    let pts = text.lines().find(|l| !l.starts_with('#'))?.split(',').nth(2)?.trim().parse::<f64>().ok()? * tb;
    let start = log.split_once("start: ").and_then(|(_, r)| r.split(',').next()?.trim().parse::<f64>().ok()).unwrap_or(0.0);
    let real = pts - start;
    // A wild answer is worse than the small shift it corrects.
    (real >= -0.5 && real <= at + 1.0 && at - real < 60.0).then_some(real.max(0.0))
}

#[tauri::command]
pub async fn media_live_start(file_path: String, start_sec: f64) -> Result<f64, String> {
    tauri::async_runtime::spawn_blocking(move || find_ffmpeg().and_then(|f| copy_start(&f, &file_path, start_sec)).unwrap_or(start_sec))
        .await
        .map_err(|e| e.to_string())
}

/// Path the music player can read: WMA and the like become an AAC copy in the cache.
#[tauri::command]
pub async fn music_playable(file_path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let ffmpeg = find_ffmpeg().ok_or("FFMPEG_MISSING")?;
        let meta = fs::metadata(&file_path).map_err(|e| e.to_string())?;
        let changed = meta.modified().ok().and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0);
        let mut hash: u64 = 14695981039346656037;
        for b in format!("music_{file_path}_{}_{changed}", meta.len()).bytes() {
            hash = (hash ^ u64::from(b)).wrapping_mul(1099511628211);
        }
        let dir = cache_root();
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let out = dir.join(format!("{hash:016x}.m4a"));
        if out.is_file() {
            touch(&out);
            return Ok(out.to_string_lossy().to_string());
        }
        let part = partial_path(&out);
        let args = strings(&["-i", &file_path, "-vn", "-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart", &part.to_string_lossy()]);
        finish(&part, &out, Job::default().run(&ffmpeg, &args, None, |_| ()))?;
        prune_media_cache();
        Ok(out.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

// ==================== MEDIA CACHE ====================

const CACHE_MAX_BYTES: u64 = 10 * 1024 * 1024 * 1024;
const DAY: u64 = 24 * 3600;
const CACHE_MAX_AGE: u64 = 30 * DAY;

fn cache_root() -> PathBuf {
    store::get_appdata_root().join("media-cache")
}

/// Marks a cached file as used now, so that it is among the last to go.
pub fn touch(p: &Path) {
    if let Ok(f) = fs::OpenOptions::new().append(true).open(p) {
        let _ = f.set_modified(SystemTime::now());
    }
}

/// Which cached files to delete: (path, size, age in seconds). Recent ones are never chosen, they may be playing.
fn to_prune(mut files: Vec<(PathBuf, u64, u64)>, max_bytes: u64) -> Vec<PathBuf> {
    files.sort_by_key(|f| f.2);
    let mut total = 0u64;
    files
        .into_iter()
        .filter(|(p, size, age)| {
            total += size;
            let unfinished = p.file_name().map(|n| n.to_string_lossy().contains(".part.")).unwrap_or(false);
            *age > CACHE_MAX_AGE || (unfinished && *age > DAY) || (total > max_bytes && *age > DAY / 2)
        })
        .map(|f| f.0)
        .collect()
}

/// Keeps the app's own cache of converted files bounded. Looks at two known folders
/// only, never below them, and never follows links.
pub fn prune_media_cache() {
    prune_dir_set(&cache_root(), CACHE_MAX_BYTES);
}

fn prune_dir_set(root: &Path, max_bytes: u64) {
    let list = |dir: &Path| -> Vec<(PathBuf, u64, u64)> {
        let Ok(rd) = fs::read_dir(dir) else { return Vec::new() };
        rd.flatten()
            .filter_map(|e| {
                let m = fs::symlink_metadata(e.path()).ok()?;
                let age = m.modified().ok().and_then(|t| SystemTime::now().duration_since(t).ok()).map(|d| d.as_secs()).unwrap_or(0);
                m.is_file().then(|| (e.path(), m.len(), age))
            })
            .collect()
    };
    if fs::symlink_metadata(root).map(|m| !m.is_dir()).unwrap_or(true) {
        return;
    }
    let mut files = list(root);
    files.extend(list(&root.join("proxies")));
    for p in to_prune(files, max_bytes) {
        let _ = fs::remove_file(p);
    }
    // Parts of an export: useless once it is over.
    for (p, _, age) in list(&root.join("tmp")) {
        if age > DAY {
            let _ = fs::remove_file(p);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_tracks_of_a_film() {
        let log = "Input #0, matroska\n  Metadata:\n    title           : Le film\n  Stream #0:0(eng): Video: h264 (High), yuv420p\n  Stream #0:1(fre): Audio: ac3 (AC-3), 48000 Hz (default)\n    Metadata:\n      title           : VF : 5.1\n  Stream #0:2[0x2](und): Audio: aac (LC), 48000 Hz\n  Stream #0:3(fre): Subtitle: subrip (srt) (default)\n  Stream #0:4(eng): Subtitle: hdmv_pgs_subtitle\n    Metadata:\n      title           : Full\n";
        let t = parse_tracks(log);
        assert_eq!(t.audio.len(), 2);
        assert_eq!((t.audio[0].lang.as_str(), t.audio[0].title.as_str(), t.audio[0].default), ("fre", "VF : 5.1", true));
        assert_eq!((t.audio[1].index, t.audio[1].lang.as_str(), t.audio[1].codec.as_str()), (1, "", "aac"));
        assert_eq!(t.subs.iter().map(|s| s.text).collect::<Vec<_>>(), [true, false]);
        assert_eq!(t.subs[1].title, "Full");
    }

    #[test]
    fn cache_keeps_recent_files_and_drops_the_oldest() {
        let f = |n: &str, size, age| (PathBuf::from(n), size, age);
        let gone = to_prune(vec![f("old", 1, 40 * DAY), f("a", 60, 2 * DAY), f("b", 60, 3 * DAY), f("new", 500, 60), f("x.1.part.mp4", 1, 2 * DAY)], 600);
        let names: Vec<String> = gone.iter().map(|p| p.to_string_lossy().to_string()).collect();
        assert_eq!(names, ["x.1.part.mp4", "b", "old"]);
        assert!(to_prune(vec![f("playing", 9999, 60)], 10).is_empty());
    }

    // The two tests below need ffmpeg on the PATH: cargo test -- --ignored video_tools
    fn sample(dir: &Path) -> PathBuf {
        let src = dir.join("l'été 100%.mp4");
        let made = ffmpeg_command(&find_ffmpeg().unwrap())
            .args(["-y", "-f", "lavfi", "-i", "testsrc2=d=2:s=640x360:r=30,crop=560:300:40+20*sin(n):30+15*cos(1.7*n)", "-f", "lavfi", "-i", "sine=d=2", "-pix_fmt", "yuv420p", "-g", "30", "-sc_threshold", "0"])
            .arg(&src)
            .output()
            .unwrap();
        assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
        src
    }

    #[test]
    #[ignore]
    fn video_tools_falls_back_to_the_processor() {
        let d = std::env::temp_dir().join(format!("toolityy_gpu_{}", std::process::id()));
        fs::create_dir_all(&d).unwrap();
        let (src, ff) = (sample(&d), find_ffmpeg().unwrap());
        eprintln!("h264 : {:?}, hevc : {:?}", detect_gpu(&ff, false), detect_gpu(&ff, true));
        let out = d.join("o.mp4");
        let run = |list: &[Attempt]| {
            let mut said = Vec::new();
            let r = encode_with_fallback(&Job::default(), &ff, false, list, |v| {
                let mut a = strings(&["-i", &src.to_string_lossy()]);
                a.extend_from_slice(v);
                a.push(out.to_string_lossy().to_string());
                a
            }, None, |g, again| said.push((g, again)), |_| ());
            (r, said)
        };
        // An encoder that fails: the processor takes over by itself.
        let broken = [Attempt { gpu: Some(Gpu::Nvenc), args: strings(&["-c:v", "h264_nvenc", "-preset", "nope"]) }, Attempt { gpu: None, args: software_args(false, 20) }];
        assert_eq!(run(&broken), (Ok(None), vec![(Some(Gpu::Nvenc), false), (None, true)]));
        assert!(fs::metadata(&out).unwrap().len() > 1000);
        assert_eq!(detect_gpu(&ff, false), None, "the card is not tried again in this session");
        // Real start of a copied picture: key images every second.
        let at = copy_start(&ff, &src.to_string_lossy(), 1.6).unwrap();
        assert!((at - 1.0).abs() < 0.1, "{at}");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    #[ignore]
    fn video_tools_stabilises_into_a_new_file() {
        let d = std::env::temp_dir().join(format!("toolityy_st_{}", std::process::id()));
        fs::create_dir_all(&d).unwrap();
        let (src, ff) = (sample(&d), find_ffmpeg().unwrap());
        let before = fs::read(&src).unwrap();
        let out = stabilise(&ff, &src, 60, true).unwrap();
        assert!(out.ends_with("l'été 100% (stabilisé).mp4"), "{out:?}");
        let info = probe_media_info(&out.to_string_lossy());
        assert!((info.duration_sec - 2.0).abs() < 0.3 && info.video_codec == "h264" && info.audio_codec == "aac");
        assert!(denoise(&ff, &src, 50).unwrap().ends_with("l'été 100% (son nettoyé).mp4"));
        assert_eq!(fs::read(&src).unwrap(), before);
        tool_job().cancel();
        assert!(stabilise(&ff, &src, 60, true).is_err());
        tool_job().reset();
        assert_eq!(fs::read_dir(&d).unwrap().count(), 3, "no partial file left");
        let _ = fs::remove_dir_all(&d);
    }
}
