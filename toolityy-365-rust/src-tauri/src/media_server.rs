use crate::store;
use rand::RngCore;
use serde::Serialize;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::Instant;

static STREAM_PORT: OnceLock<u16> = OnceLock::new();
static STREAM_TOKEN: OnceLock<String> = OnceLock::new();

fn session_stream_token() -> &'static str {
    STREAM_TOKEN
        .get_or_init(|| {
            let mut raw = [0u8; 16];
            rand::thread_rng().fill_bytes(&mut raw);
            hex::encode(raw)
        })
        .as_str()
}

fn ct_eq(a: &str, b: &str) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.as_bytes().iter().zip(b.as_bytes().iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn is_allowed_stream_ext(path: &str) -> bool {
    let ext = Path::new(path)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(
        ext.as_str(),
        "mp4" | "m4v" | "webm" | "mkv" | "mov" | "avi" | "wmv" | "flv" | "ts" | "m2ts"
            | "mpg" | "mpeg" | "vob" | "3gp" | "ogv" | "mp3" | "wav" | "flac" | "ogg" | "opus" | "m4a"
            | "aac" | "wma" | "srt" | "vtt" | "png" | "jpg" | "jpeg" | "webp" | "gif"
    )
}

fn allowed_cors_origin(origin: Option<&str>) -> &'static str {
    match origin.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("https://tauri.localhost") => "https://tauri.localhost",
        Some("http://tauri.localhost") => "http://tauri.localhost",
        Some("tauri://localhost") => "tauri://localhost",
        Some("http://localhost:1420") => "http://localhost:1420",
        _ => "https://tauri.localhost",
    }
}

fn extract_query_param(target: &str, key: &str) -> String {
    let query = target.split_once('?').map(|x| x.1).unwrap_or("");
    for part in query.split('&') {
        if let Some((k, v)) = part.split_once('=') {
            if k == key {
                return url_decode(v);
            }
        }
    }
    String::new()
}

fn mime_for_ext(path: &str) -> &'static str {
    let ext = Path::new(path)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "mov" => "video/quicktime",
        "avi" => "video/x-msvideo",
        "wmv" => "video/x-ms-wmv",
        "ogv" => "video/ogg",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "flac" => "audio/flac",
        "ogg" | "opus" => "audio/ogg",
        "m4a" | "aac" => "audio/mp4",
        _ => "application/octet-stream",
    }
}

fn url_decode(s: &str) -> String {
    let mut bytes = Vec::with_capacity(s.len());
    let b = s.as_bytes();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(val) = u8::from_str_radix(&String::from_utf8_lossy(&b[i + 1..i + 3]), 16) {
                bytes.push(val);
                i += 3;
                continue;
            }
        } else if b[i] == b'+' {
            bytes.push(b' ');
            i += 1;
            continue;
        }
        bytes.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&bytes).to_string()
}

fn handle_stream_client(mut stream: TcpStream) {
    let mut req_buf = [0u8; 4096];
    let Ok(n) = stream.read(&mut req_buf) else { return; };
    if n == 0 { return; }
    let req_str = String::from_utf8_lossy(&req_buf[..n]);
    let mut lines = req_str.lines();
    let first = lines.next().unwrap_or("");
    let mut parts = first.split_whitespace();
    let method = parts.next().unwrap_or("GET");
    let target = parts.next().unwrap_or("/");

    let mut req_origin: Option<String> = None;
    let mut range_hdr: Option<String> = None;
    for l in lines {
        if let Some((k, v)) = l.split_once(':') {
            let kl = k.trim().to_ascii_lowercase();
            if kl == "origin" {
                req_origin = Some(v.trim().to_string());
            } else if kl == "range" {
                range_hdr = Some(v.trim().to_string());
            }
        }
    }
    let cors_origin = allowed_cors_origin(req_origin.as_deref());

    if method == "OPTIONS" {
        let resp = format!(
            "HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: {}\r\nVary: Origin\r\nAccess-Control-Allow-Methods: GET, HEAD, OPTIONS\r\nAccess-Control-Allow-Headers: Range\r\nX-Content-Type-Options: nosniff\r\n\r\n",
            cors_origin
        );
        let _ = stream.write_all(resp.as_bytes());
        return;
    }

    let supplied_token = extract_query_param(target, "token");
    if !ct_eq(&supplied_token, session_stream_token()) {
        let resp = format!(
            "HTTP/1.1 403 Forbidden\r\nAccess-Control-Allow-Origin: {}\r\nX-Content-Type-Options: nosniff\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            cors_origin
        );
        let _ = stream.write_all(resp.as_bytes());
        return;
    }

    let path_param = extract_query_param(target, "path");
    if path_param.is_empty() || path_param.contains('\0') || !is_allowed_stream_ext(&path_param) {
        let resp = format!(
            "HTTP/1.1 403 Forbidden\r\nAccess-Control-Allow-Origin: {}\r\nX-Content-Type-Options: nosniff\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            cors_origin
        );
        let _ = stream.write_all(resp.as_bytes());
        return;
    }

    if target.starts_with("/live") {
        let start_sec = extract_query_param(target, "t")
            .parse::<f64>()
            .unwrap_or(0.0)
            .max(0.0);
        let mode = extract_query_param(target, "mode");
        let use_mode = if mode == "full" { "full" } else { "audio" };
        handle_live_ffmpeg_stream(stream, &path_param, start_sec, use_mode, cors_origin);
        return;
    }

    let Ok(mut file) = File::open(&path_param) else {
        let resp = format!(
            "HTTP/1.1 404 Not Found\r\nAccess-Control-Allow-Origin: {}\r\nX-Content-Type-Options: nosniff\r\nContent-Length: 0\r\n\r\n",
            cors_origin
        );
        let _ = stream.write_all(resp.as_bytes());
        return;
    };
    let Ok(meta) = file.metadata() else { return; };
    let total = meta.len();
    let mime = mime_for_ext(&path_param);

    let (start, end, is_partial) = if let Some(ref rh) = range_hdr {
        if let Some(spec) = rh.strip_prefix("bytes=") {
            let (s_str, e_str) = spec.split_once('-').unwrap_or(("0", ""));
            let s = s_str.trim().parse::<u64>().unwrap_or(0).min(total.saturating_sub(1));
            let e = if e_str.trim().is_empty() {
                total.saturating_sub(1)
            } else {
                e_str.trim().parse::<u64>().unwrap_or(total.saturating_sub(1)).min(total.saturating_sub(1))
            };
            if e >= s { (s, e, true) } else { (0, total.saturating_sub(1), false) }
        } else {
            (0, total.saturating_sub(1), false)
        }
    } else {
        (0, total.saturating_sub(1), false)
    };

    let content_len = if total == 0 { 0 } else { end - start + 1 };
    let header = if is_partial {
        format!(
            "HTTP/1.1 206 Partial Content\r\nContent-Type: {}\r\nContent-Length: {}\r\nContent-Range: bytes {}-{}/{}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: {}\r\nVary: Origin\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n",
            mime, content_len, start, end, total, cors_origin
        )
    } else {
        format!(
            "HTTP/1.1 200 OK\r\nContent-Type: {}\r\nContent-Length: {}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: {}\r\nVary: Origin\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n",
            mime, content_len, cors_origin
        )
    };

    if stream.write_all(header.as_bytes()).is_err() { return; }
    if method == "HEAD" || content_len == 0 { return; }

    if file.seek(SeekFrom::Start(start)).is_err() { return; }
    let mut remaining = content_len;
    let mut buf = [0u8; 65536];
    while remaining > 0 {
        let to_read = (remaining as usize).min(buf.len());
        let Ok(r) = file.read(&mut buf[..to_read]) else { break; };
        if r == 0 { break; }
        if stream.write_all(&buf[..r]).is_err() { break; }
        remaining -= r as u64;
    }
}

fn handle_live_ffmpeg_stream(mut stream: TcpStream, file_path: &str, start_sec: f64, mode: &str, cors_origin: &str) {
    let Some(ffmpeg) = find_ffmpeg() else {
        let resp = format!("HTTP/1.1 503 Service Unavailable\r\nAccess-Control-Allow-Origin: {}\r\nX-Content-Type-Options: nosniff\r\nContent-Length: 0\r\n\r\n", cors_origin);
        let _ = stream.write_all(resp.as_bytes());
        return;
    };
    if !Path::new(file_path).exists() {
        let resp = format!("HTTP/1.1 404 Not Found\r\nAccess-Control-Allow-Origin: {}\r\nX-Content-Type-Options: nosniff\r\nContent-Length: 0\r\n\r\n", cors_origin);
        let _ = stream.write_all(resp.as_bytes());
        return;
    }

    let mut cmd = Command::new(&ffmpeg);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }

    cmd.arg("-hide_banner").arg("-loglevel").arg("error");
    if start_sec > 0.1 {
        cmd.args(["-noaccurate_seek", "-ss", &format!("{:.3}", start_sec)]);
    }
    cmd.args(["-fflags", "+genpts+discardcorrupt", "-i", file_path]);

    if mode == "full" {
        cmd.args([
            "-map", "0:v:0?", "-map", "0:a:0?",
            "-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency", "-crf", "23", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "192k", "-ac", "2",
            "-avoid_negative_ts", "make_zero",
            "-f", "mp4", "-movflags", "frag_keyframe+empty_moov+default_base_moof",
            "pipe:1",
        ]);
    } else {
        // Ultra-fast live transmux: copy video intact (0% CPU!) + live transcode audio (AC3/DTS/TrueHD -> AAC)
        cmd.args([
            "-map", "0:v:0?", "-map", "0:a:0?",
            "-c:v", "copy",
            "-c:a", "aac", "-b:a", "192k", "-ac", "2",
            "-avoid_negative_ts", "make_zero",
            "-f", "mp4", "-movflags", "frag_keyframe+empty_moov+default_base_moof",
            "pipe:1",
        ]);
    }

    cmd.stdout(Stdio::piped()).stderr(Stdio::null());
    let Ok(mut child) = cmd.spawn() else {
        let resp = format!("HTTP/1.1 500 Internal Server Error\r\nAccess-Control-Allow-Origin: {}\r\nX-Content-Type-Options: nosniff\r\nContent-Length: 0\r\n\r\n", cors_origin);
        let _ = stream.write_all(resp.as_bytes());
        return;
    };

    let header = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: video/mp4\r\nAccess-Control-Allow-Origin: {}\r\nVary: Origin\r\nX-Content-Type-Options: nosniff\r\nTransfer-Encoding: chunked\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        cors_origin
    );
    if stream.write_all(header.as_bytes()).is_err() {
        let _ = child.kill();
        let _ = child.wait();
        return;
    }

    if let Some(mut stdout) = child.stdout.take() {
        let mut buf = [0u8; 32768];
        loop {
            match stdout.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let prefix = format!("{:X}\r\n", n);
                    if stream.write_all(prefix.as_bytes()).is_err()
                        || stream.write_all(&buf[..n]).is_err()
                        || stream.write_all(b"\r\n").is_err()
                    {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
        let _ = stream.write_all(b"0\r\n\r\n");
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[derive(Debug, Clone, Serialize)]
pub struct MediaProbeInfo {
    #[serde(rename = "durationSec")]
    pub duration_sec: f64,
    #[serde(rename = "videoCodec")]
    pub video_codec: String,
    #[serde(rename = "audioCodec")]
    pub audio_codec: String,
    #[serde(rename = "recommendedMode")]
    pub recommended_mode: String, // "direct" | "audio" | "full"
    #[serde(rename = "ffmpegReady")]
    pub ffmpeg_ready: bool,
}

fn url_encode_path(file_path: &str) -> String {
    let mut enc = String::new();
    for b in file_path.as_bytes() {
        if b.is_ascii_alphanumeric() || *b == b'-' || *b == b'_' || *b == b'.' {
            enc.push(*b as char);
        } else {
            enc.push_str(&format!("%{:02X}", b));
        }
    }
    enc
}

pub fn get_live_stream_url(file_path: &str, start_sec: f64, mode: &str) -> String {
    let port = ensure_stream_server();
    let tok = session_stream_token();
    let m = if mode == "full" { "full" } else { "audio" };
    format!("http://127.0.0.1:{}/live?path={}&t={:.3}&mode={}&token={}", port, url_encode_path(file_path), start_sec.max(0.0), m, tok)
}

pub fn probe_media_info(file_path: &str) -> MediaProbeInfo {
    let ext = Path::new(file_path)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let native_container = matches!(ext.as_str(), "mp4" | "m4v" | "webm" | "mp3" | "wav" | "flac" | "ogg" | "m4a" | "aac" | "opus");
    let Some(ffmpeg) = find_ffmpeg() else {
        return MediaProbeInfo {
            duration_sec: 0.0,
            video_codec: String::new(),
            audio_codec: String::new(),
            recommended_mode: if native_container { "direct".into() } else { "full".into() },
            ffmpeg_ready: false,
        };
    };

    let mut cmd = Command::new(&ffmpeg);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let out = cmd.args(["-hide_banner", "-i", file_path]).output();
    let stderr = out.map(|o| String::from_utf8_lossy(&o.stderr).to_string()).unwrap_or_default();

    let mut duration_sec = 0.0;
    let mut video_codec = String::new();
    let mut audio_codec = String::new();

    for line in stderr.lines() {
        let trimmed = line.trim();
        if duration_sec == 0.0 {
            if let Some(pos) = trimmed.find("Duration:") {
                let rest = trimmed[pos + 9..].trim();
                let dur_token = rest.split(',').next().unwrap_or("").trim();
                let parts: Vec<&str> = dur_token.split(':').collect();
                if parts.len() == 3 {
                    let h = parts[0].parse::<f64>().unwrap_or(0.0);
                    let m = parts[1].parse::<f64>().unwrap_or(0.0);
                    let s = parts[2].parse::<f64>().unwrap_or(0.0);
                    duration_sec = h * 3600.0 + m * 60.0 + s;
                }
            }
        }
        if video_codec.is_empty() && trimmed.contains("Video:") {
            if let Some(pos) = trimmed.find("Video:") {
                let rest = trimmed[pos + 6..].trim();
                let tok = rest.split(|c: char| c == ',' || c == ' ' || c == '(').next().unwrap_or("").to_ascii_lowercase();
                if !matches!(tok.as_str(), "mjpeg" | "png" | "bmp") {
                    video_codec = tok;
                }
            }
        }
        if audio_codec.is_empty() && trimmed.contains("Audio:") {
            if let Some(pos) = trimmed.find("Audio:") {
                let rest = trimmed[pos + 6..].trim();
                audio_codec = rest.split(|c: char| c == ',' || c == ' ' || c == '(').next().unwrap_or("").to_ascii_lowercase();
            }
        }
    }

    let video_native = video_codec.is_empty() || matches!(video_codec.as_str(), "h264" | "vp8" | "vp9" | "av1");
    let video_mp4_copyable = video_codec == "h264";
    let audio_native = audio_codec.is_empty() || matches!(audio_codec.as_str(), "aac" | "mp3" | "opus" | "vorbis" | "flac") || audio_codec.starts_with("pcm_");

    let recommended_mode = if native_container && video_native && audio_native {
        "direct".to_string()
    } else if video_mp4_copyable {
        "audio".to_string()
    } else if video_codec.is_empty() && audio_native && native_container {
        "direct".to_string()
    } else {
        "full".to_string()
    };

    MediaProbeInfo {
        duration_sec,
        video_codec,
        audio_codec,
        recommended_mode,
        ffmpeg_ready: true,
    }
}

pub fn ensure_stream_server() -> u16 {
    *STREAM_PORT.get_or_init(|| {
        let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind media stream server");
        let port = listener.local_addr().map(|a| a.port()).unwrap_or(0);
        thread::spawn(move || {
            for conn in listener.incoming().flatten() {
                thread::spawn(move || handle_stream_client(conn));
            }
        });
        port
    })
}

pub fn get_stream_url(file_path: &str) -> String {
    let port = ensure_stream_server();
    let tok = session_stream_token();
    let mut enc = String::new();
    for b in file_path.as_bytes() {
        if b.is_ascii_alphanumeric() || *b == b'-' || *b == b'_' || *b == b'.' {
            enc.push(*b as char);
        } else {
            enc.push_str(&format!("%{:02X}", b));
        }
    }
    format!("http://127.0.0.1:{}/stream?path={}&token={}", port, enc, tok)
}

// =========================================================================
// FFMPEG UNIVERSAL CODEC SUPPORT (H.265/HEVC, AC3, DTS, AVI, WMV, MKV)
// =========================================================================
fn local_ffmpeg_path() -> PathBuf {
    let dir = store::get_appdata_root().join("bin");
    let _ = fs::create_dir_all(&dir);
    #[cfg(target_os = "windows")]
    return dir.join("ffmpeg.exe");
    #[cfg(not(target_os = "windows"))]
    return dir.join("ffmpeg");
}

pub fn find_ffmpeg() -> Option<String> {
    let bin_name = if cfg!(target_os = "windows") { "ffmpeg.exe" } else { "ffmpeg" };
    // 1. Bundled offline ffmpeg right next to toolityy-suite.exe (100% offline!)
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let bundled = dir.join(bin_name);
            if bundled.exists() {
                return Some(bundled.to_string_lossy().to_string());
            }
            let res_bundled = dir.join("libs").join(bin_name);
            if res_bundled.exists() {
                return Some(res_bundled.to_string_lossy().to_string());
            }
        }
    }
    // 2. AppData fallback
    let local = local_ffmpeg_path();
    if local.exists() {
        return Some(local.to_string_lossy().to_string());
    }
    // 3. System PATH fallback
    let mut cmd = Command::new(bin_name);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    if cmd.arg("-version").output().map(|o| o.status.success()).unwrap_or(false) {
        return Some(bin_name.to_string());
    }
    None
}

/// Same archive and hash as in .github/workflows/build-toolityy-suite.yml.
#[cfg(target_os = "windows")]
const FFMPEG_URL: &str = "https://github.com/ffbinaries/ffbinaries-prebuilt/releases/download/v6.1/ffmpeg-6.1-win-64.zip";
#[cfg(target_os = "windows")]
const FFMPEG_SHA256: &str = "B0FB4BCEF9D4B5F7A77D2E4854F80D4CE3E43809BC29FD1F97CAA1B467F96993";

/// Downloads the archive and unpacks it only if its hash is the expected one.
#[cfg(target_os = "windows")]
fn fetch_ffmpeg(url: &str, sha256: &str, bin_dir: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    fs::create_dir_all(bin_dir).map_err(|e| e.to_string())?;
    let zip = bin_dir.join(format!("ffmpeg-{:08x}.zip", rand::random::<u32>()));
    let quote = |p: &Path| p.to_string_lossy().replace('\'', "''");
    let ps_script = format!(
        "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; $zip='{}'; \
         Invoke-WebRequest -Uri '{}' -OutFile $zip -UseBasicParsing; \
         if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne '{}') {{ exit 3 }}; \
         Expand-Archive -LiteralPath $zip -DestinationPath '{}' -Force",
        quote(&zip),
        url,
        sha256,
        quote(bin_dir)
    );
    let out = Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", &ps_script])
        .creation_flags(0x08000000)
        .output();
    let _ = fs::remove_file(&zip);
    let out = out.map_err(|e| format!("Téléchargement impossible : {}", e))?;
    match out.status.code() {
        Some(0) => Ok(()),
        Some(3) => Err("Le fichier FFmpeg reçu n’est pas celui attendu : rien n’a été installé.".into()),
        _ => Err(format!("Échec installation FFmpeg : {}", String::from_utf8_lossy(&out.stderr))),
    }
}

pub fn install_ffmpeg_local() -> Result<String, String> {
    if let Some(p) = find_ffmpeg() {
        return Ok(p);
    }
    #[cfg(target_os = "windows")]
    {
        fetch_ffmpeg(FFMPEG_URL, FFMPEG_SHA256, &store::get_appdata_root().join("bin"))?;
        let target = local_ffmpeg_path();
        if target.exists() {
            return Ok(target.to_string_lossy().to_string());
        }
        return Err("FFmpeg introuvable après extraction.".into());
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("Veuillez installer ffmpeg via votre gestionnaire de paquets (brew install ffmpeg / apt install ffmpeg).".into())
    }
}

/// Sibling name for a file being written: it takes its final name only once
/// complete, so a failed run is never mistaken for a good file.
fn partial_path(out: &Path) -> PathBuf {
    let ext = out.extension().and_then(|e| e.to_str()).unwrap_or("tmp");
    let stem = out.file_stem().unwrap_or_default().to_string_lossy();
    out.with_file_name(format!("{}.{:08x}.part.{}", stem, rand::random::<u32>(), ext))
}

pub fn transcode_for_playback(input_path: &str, force_full_video: bool) -> Result<String, String> {
    let ffmpeg = find_ffmpeg().ok_or_else(|| "FFMPEG_MISSING".to_string())?;
    let cache_dir = store::get_appdata_root().join("media-cache");
    let _ = fs::create_dir_all(&cache_dir);

    // Deterministic cache key based on path + file size + mode
    let meta = fs::metadata(input_path).map_err(|e| e.to_string())?;
    let key = format!("{}_{}_{}.mp4", input_path, meta.len(), if force_full_video { "full" } else { "fast" });
    let mut hash: u64 = 14695981039346656037;
    for b in key.as_bytes() {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(1099511628211);
    }
    let out_path = cache_dir.join(format!("{:016x}.mp4", hash));
    if out_path.exists() && fs::metadata(&out_path).map(|m| m.len() > 10_000).unwrap_or(false) {
        return Ok(out_path.to_string_lossy().to_string());
    }

    let part = partial_path(&out_path);
    let out_str = part.to_string_lossy().to_string();
    let mut cmd = Command::new(&ffmpeg);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }

    if force_full_video {
        // Re-encode both video (H.264) and audio (AAC) for AVI/WMV/HEVC/H.265
        cmd.args([
            "-y", "-i", input_path,
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "192k", "-ac", "2",
            "-movflags", "+faststart",
            &out_str,
        ]);
    } else {
        // Try fast copy of video + transcode audio to AAC (fixes 90% of MKV with AC3/DTS sound in seconds!)
        cmd.args([
            "-y", "-i", input_path,
            "-c:v", "copy",
            "-c:a", "aac", "-b:a", "192k", "-ac", "2",
            "-movflags", "+faststart",
            &out_str,
        ]);
    }

    let res = cmd.output().map_err(|e| format!("Erreur conversion : {}", e))?;
    if !res.status.success() {
        let _ = fs::remove_file(&part);
    }
    if !res.status.success() && !force_full_video {
        // Fallback to full video+audio transcode if stream copy wasn't MP4-compatible
        return transcode_for_playback(input_path, true);
    }
    if !res.status.success() {
        return Err(format!("Conversion impossible : {}", String::from_utf8_lossy(&res.stderr).lines().last().unwrap_or("erreur")));
    }
    fs::rename(&part, &out_path).map_err(|e| e.to_string())?;
    Ok(out_path.to_string_lossy().to_string())
}

#[derive(Serialize, Clone, Default)]
pub struct VideoExportStatus {
    pub running: bool,
    pub cancelled: bool,
    pub progress_pct: f64,
    pub elapsed_sec: f64,
    pub finished: bool,
    pub ok: bool,
    pub output_path: String,
    pub message: String,
}

#[derive(Serialize, Clone)]
pub struct SpeechSegment {
    pub start_sec: f64,
    pub end_sec: f64,
}

static EXPORT_STATE: OnceLock<Mutex<VideoExportStatus>> = OnceLock::new();
static EXPORT_PID: OnceLock<Mutex<Option<u32>>> = OnceLock::new();

fn export_state() -> &'static Mutex<VideoExportStatus> {
    EXPORT_STATE.get_or_init(|| Mutex::new(VideoExportStatus::default()))
}

fn export_pid() -> &'static Mutex<Option<u32>> {
    EXPORT_PID.get_or_init(|| Mutex::new(None))
}

pub fn get_video_export_status() -> VideoExportStatus {
    export_state().lock().map(|g| g.clone()).unwrap_or_default()
}

pub fn cancel_video_export() -> bool {
    if let Ok(mut st) = export_state().lock() {
        st.cancelled = true;
        st.message = "Annulation en cours…".into();
    }
    if let Ok(mut pid_guard) = export_pid().lock() {
        if let Some(pid) = pid_guard.take() {
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                let _ = Command::new("taskkill")
                    .args(["/PID", &pid.to_string(), "/F", "/T"])
                    .creation_flags(0x08000000)
                    .output();
            }
            #[cfg(not(target_os = "windows"))]
            {
                let _ = Command::new("kill").args(["-9", &pid.to_string()]).output();
            }
            return true;
        }
    }
    false
}

pub fn save_temp_video_blob(bytes: Vec<u8>, ext: &str) -> Result<String, String> {
    let dir = store::get_appdata_root().join("media-cache").join("tmp");
    let _ = fs::create_dir_all(&dir);
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let path = dir.join(format!("render_{}_{:08x}.{}", stamp, rand::random::<u32>(), ext.trim_start_matches('.')));
    fs::write(&path, &bytes).map_err(|e| format!("Écriture temporaire impossible : {}", e))?;
    Ok(path.to_string_lossy().to_string())
}

/// Deletes render parts, and nothing outside the temporary render folder.
pub fn delete_temp_video_blobs(paths: &[String]) {
    let Ok(dir) = fs::canonicalize(store::get_appdata_root().join("media-cache").join("tmp")) else { return };
    for p in paths {
        if let Ok(real) = fs::canonicalize(p) {
            if real.parent() == Some(dir.as_path()) {
                let _ = fs::remove_file(real);
            }
        }
    }
}

pub fn run_video_export_ffmpeg(
    input_path: String,
    output_path: String,
    format: String,
    width: u32,
    height: u32,
    fps: u32,
    crf: u32,
    duration_sec: f64,
    cleanup_input: bool,
) -> Result<VideoExportStatus, String> {
    let ffmpeg = find_ffmpeg().ok_or_else(|| "FFMPEG_MISSING".to_string())?;
    let started = Instant::now();
    if let Ok(mut st) = export_state().lock() {
        *st = VideoExportStatus {
            running: true,
            cancelled: false,
            progress_pct: 0.0,
            elapsed_sec: 0.0,
            finished: false,
            ok: false,
            output_path: output_path.clone(),
            message: "Encodage FFmpeg démarré…".into(),
        };
    }

    let mut cmd = Command::new(&ffmpeg);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }

    let scale_vf = format!("scale={}:{}:force_original_aspect_ratio=decrease,pad={}:{}:(ow-iw)/2:(oh-ih)/2", width, height, width, height);
    let crf_str = crf.clamp(12, 36).to_string();
    let fps_str = fps.clamp(15, 60).to_string();

    let part = partial_path(Path::new(&output_path));
    let mut args: Vec<String> = ["-hide_banner", "-loglevel", "error", "-y", "-i", &input_path].map(String::from).to_vec();
    match format.as_str() {
        "mp4_hevc" => {
            args.extend(["-vf".into(), scale_vf, "-r".into(), fps_str, "-c:v".into(), "libx265".into(), "-preset".into(), "fast".into(), "-crf".into(), crf_str, "-pix_fmt".into(), "yuv420p".into(), "-c:a".into(), "aac".into(), "-b:a".into(), "192k".into(), "-movflags".into(), "+faststart".into()]);
        }
        "gif" => {
            args.extend(["-vf".into(), format!("{},fps={},split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse", scale_vf, fps.clamp(8, 24))]);
        }
        "mp3" => {
            args.extend(["-vn".into(), "-c:a".into(), "libmp3lame".into(), "-b:a".into(), "256k".into()]);
        }
        "wav" => {
            args.extend(["-vn".into(), "-c:a".into(), "pcm_s16le".into()]);
        }
        "webm" => {
            args.extend(["-vf".into(), scale_vf, "-r".into(), fps_str, "-c:v".into(), "libvpx-vp9".into(), "-crf".into(), crf_str, "-b:v".into(), "0".into(), "-c:a".into(), "libopus".into()]);
        }
        _ => {
            args.extend(["-vf".into(), scale_vf, "-r".into(), fps_str, "-c:v".into(), "libx264".into(), "-preset".into(), "veryfast".into(), "-crf".into(), crf_str, "-pix_fmt".into(), "yuv420p".into(), "-c:a".into(), "aac".into(), "-b:a".into(), "192k".into(), "-movflags".into(), "+faststart".into()]);
        }
    }
    args.extend(["-progress".into(), "pipe:1".into(), "-nostats".into(), part.to_string_lossy().to_string()]);

    cmd.args(&args).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            if let Ok(mut st) = export_state().lock() { *st = VideoExportStatus::default(); }
            return Err(format!("Démarrage FFmpeg impossible : {}", e));
        }
    };
    // Read apart: a full error pipe would block ffmpeg for ever.
    let errors = child.stderr.take().map(|e| {
        std::thread::spawn(move || {
            let mut last = String::new();
            for line in BufReader::new(e).split(b'\n').map_while(Result::ok) {
                let line = String::from_utf8_lossy(&line).trim().to_string();
                if !line.is_empty() { last = line; }
            }
            last
        })
    });
    if let Ok(mut pid_guard) = export_pid().lock() {
        *pid_guard = Some(child.id());
    }

    if let Some(stdout) = child.stdout.take() {
        let reader = BufReader::new(stdout);
        let dur_us = (duration_sec.max(0.5) * 1_000_000.0) as f64;
        for line in reader.lines().map_while(Result::ok) {
            if let Some(us_str) = line.strip_prefix("out_time_us=") {
                if let Ok(us) = us_str.trim().parse::<f64>() {
                    let pct = ((us / dur_us) * 100.0).clamp(0.0, 99.0);
                    if let Ok(mut st) = export_state().lock() {
                        st.progress_pct = pct;
                        st.elapsed_sec = started.elapsed().as_secs_f64();
                        st.message = format!("Encodage {} %…", pct.round());
                    }
                }
            }
        }
    }

    let status = child.wait().map_err(|e| e.to_string())?;
    let last_error = errors.and_then(|t| t.join().ok()).unwrap_or_default();
    if let Ok(mut pid_guard) = export_pid().lock() {
        *pid_guard = None;
    }
    if cleanup_input {
        let _ = fs::remove_file(&input_path);
    }

    let was_cancelled = export_state().lock().map(|g| g.cancelled).unwrap_or(false);
    if was_cancelled {
        let _ = fs::remove_file(&part);
        let res = VideoExportStatus {
            running: false,
            cancelled: true,
            progress_pct: 0.0,
            elapsed_sec: started.elapsed().as_secs_f64(),
            finished: true,
            ok: false,
            output_path,
            message: "Exportation annulée par l’utilisateur.".into(),
        };
        if let Ok(mut st) = export_state().lock() { *st = res.clone(); }
        return Ok(res);
    }

    let written = if status.success() && fs::metadata(&part).map(|m| m.len() > 1000).unwrap_or(false) {
        fs::rename(&part, &output_path).map_err(|e| e.to_string())
    } else {
        Err(last_error)
    };
    let valid_file = written.is_ok();
    if !valid_file {
        let _ = fs::remove_file(&part);
    }
    let final_state = if valid_file {
        VideoExportStatus {
            running: false,
            cancelled: false,
            progress_pct: 100.0,
            elapsed_sec: started.elapsed().as_secs_f64(),
            finished: true,
            ok: true,
            output_path,
            message: "Exportation terminée et vérifiée !".into(),
        }
    } else {
        VideoExportStatus {
            running: false,
            cancelled: false,
            progress_pct: 0.0,
            elapsed_sec: started.elapsed().as_secs_f64(),
            finished: true,
            ok: false,
            output_path,
            message: format!("Échec lors de l’encodage FFmpeg. {}", written.unwrap_err()).trim().to_string(),
        }
    };
    if let Ok(mut st) = export_state().lock() { *st = final_state.clone(); }
    Ok(final_state)
}

pub fn generate_video_proxy(input_path: &str) -> Result<String, String> {
    let ffmpeg = find_ffmpeg().ok_or_else(|| "FFMPEG_MISSING".to_string())?;
    let dir = store::get_appdata_root().join("media-cache").join("proxies");
    let _ = fs::create_dir_all(&dir);
    let meta = fs::metadata(input_path).map_err(|e| e.to_string())?;
    let key = format!("proxy_{}_{}", input_path, meta.len());
    let mut hash: u64 = 14695981039346656037;
    for b in key.as_bytes() { hash ^= *b as u64; hash = hash.wrapping_mul(1099511628211); }
    let out_path = dir.join(format!("{:016x}_720p.mp4", hash));
    if out_path.exists() && fs::metadata(&out_path).map(|m| m.len() > 10_000).unwrap_or(false) {
        return Ok(out_path.to_string_lossy().to_string());
    }
    let part = partial_path(&out_path);
    let out_str = part.to_string_lossy().to_string();
    let mut cmd = Command::new(&ffmpeg);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.args([
        "-y", "-i", input_path,
        "-vf", "scale='min(1280,iw)':-2",
        "-c:v", "libx264", "-preset", "ultrafast", "-crf", "26", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "128k",
        &out_str,
    ]);
    let res = cmd.output().map_err(|e| e.to_string())?;
    if !res.status.success() {
        let _ = fs::remove_file(&part);
        return Err("Création du proxy impossible.".into());
    }
    fs::rename(&part, &out_path).map_err(|e| e.to_string())?;
    Ok(out_path.to_string_lossy().to_string())
}

fn extract_pcm_8k_mono(input_path: &str) -> Result<Vec<i16>, String> {
    let ffmpeg = find_ffmpeg().ok_or_else(|| "FFMPEG_MISSING".to_string())?;
    let mut cmd = Command::new(&ffmpeg);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.args(["-i", input_path, "-vn", "-ac", "1", "-ar", "8000", "-f", "s16le", "pipe:1"]);
    let out = cmd.output().map_err(|e| e.to_string())?;
    if !out.status.success() || out.stdout.len() < 4 {
        return Err("Aucune piste audio exploitable.".into());
    }
    let samples: Vec<i16> = out
        .stdout
        .chunks_exact(2)
        .map(|c| i16::from_le_bytes([c[0], c[1]]))
        .collect();
    Ok(samples)
}

pub fn extract_audio_waveform_peaks(input_path: &str, bins: usize) -> Result<Vec<f32>, String> {
    let samples = extract_pcm_8k_mono(input_path)?;
    let n = bins.clamp(16, 400);
    let step = (samples.len() / n).max(1);
    let mut peaks = Vec::with_capacity(n);
    for chunk in samples.chunks(step).take(n) {
        let max_amp = chunk.iter().map(|&s| (s as i32).abs()).max().unwrap_or(0) as f32;
        peaks.push((max_amp / 32768.0).clamp(0.02, 1.0));
    }
    Ok(peaks)
}

pub fn detect_speech_segments(input_path: &str) -> Result<Vec<SpeechSegment>, String> {
    let samples = extract_pcm_8k_mono(input_path)?;
    let win = 800; // 100ms à 8000 Hz
    let mut active: Vec<bool> = Vec::new();
    for chunk in samples.chunks(win) {
        let rms = (chunk.iter().map(|&s| (s as f64) * (s as f64)).sum::<f64>() / (chunk.len() as f64)).sqrt();
        active.push(rms > 420.0);
    }
    let mut segs: Vec<SpeechSegment> = Vec::new();
    let mut in_speech = false;
    let mut start_idx = 0usize;
    let mut silence_gap = 0usize;
    for (i, &is_v) in active.iter().enumerate() {
        if is_v {
            if !in_speech {
                in_speech = true;
                start_idx = i;
            }
            silence_gap = 0;
        } else if in_speech {
            silence_gap += 1;
            if silence_gap >= 4 {
                let end_idx = i.saturating_sub(2);
                if end_idx > start_idx + 2 {
                    segs.push(SpeechSegment {
                        start_sec: (start_idx as f64) * 0.1,
                        end_sec: (end_idx as f64) * 0.1,
                    });
                }
                in_speech = false;
            }
        }
    }
    if in_speech && active.len() > start_idx + 2 {
        segs.push(SpeechSegment {
            start_sec: (start_idx as f64) * 0.1,
            end_sec: (active.len() as f64) * 0.1,
        });
    }
    Ok(segs)
}

#[cfg(test)]
mod tests {
    use super::*;

    // Needs ffmpeg on the PATH: cargo test -- --ignored video_export
    #[test]
    #[ignore]
    fn video_export_keeps_the_old_file_when_it_fails() {
        let d = std::env::temp_dir().join(format!("toolityy_vx_{}", std::process::id()));
        fs::create_dir_all(&d).unwrap();
        let (src, out) = (d.join("s.mp4"), d.join("l'été 100%.mp4"));
        let made = Command::new(find_ffmpeg().unwrap())
            .args(["-y", "-f", "lavfi", "-i", "testsrc=d=1:s=320x240", "-f", "lavfi", "-i", "sine=d=1", "-pix_fmt", "yuv420p"])
            .arg(&src).output().unwrap();
        assert!(made.status.success());
        let st = |p: &Path| p.to_string_lossy().to_string();
        let run = |input: &Path| run_video_export_ffmpeg(st(input), st(&out), "mp4".into(), 640, 360, 30, 23, 1.0, false).unwrap();
        assert!(run(&src).ok);
        let good = fs::read(&out).unwrap();
        fs::write(d.join("bad.webm"), b"not a video").unwrap();
        let res = run(&d.join("bad.webm"));
        assert!(!res.ok && res.message.len() > 40, "{}", res.message);
        assert_eq!(fs::read(&out).unwrap(), good);
        assert_eq!(fs::read_dir(&d).unwrap().count(), 3, "no partial file left");
        let _ = fs::remove_dir_all(&d);
    }
    #[cfg(target_os = "windows")]
    #[test]
    fn ffmpeg_archive_is_unpacked_only_with_the_right_hash() {
        use sha2::{Digest, Sha256};
        let d = std::env::temp_dir().join(format!("toolityy_ff_{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        let src = d.join("src.zip");
        let mut w = zip::ZipWriter::new(File::create(&src).unwrap());
        w.start_file("ffmpeg.exe", zip::write::SimpleFileOptions::default()).unwrap();
        w.write_all(b"demo").unwrap();
        w.finish().unwrap();
        let url = format!("file:///{}", src.to_string_lossy().replace('\\', "/"));
        let bin = d.join("l'été");
        let err = fetch_ffmpeg(&url, &"0".repeat(64), &bin).unwrap_err();
        assert!(err.contains("attendu"), "{err}");
        assert_eq!(fs::read_dir(&bin).unwrap().count(), 0);
        fetch_ffmpeg(&url, &hex::encode(Sha256::digest(fs::read(&src).unwrap())), &bin).unwrap();
        assert_eq!(fs::read(bin.join("ffmpeg.exe")).unwrap(), b"demo");
        assert_eq!(fs::read_dir(&bin).unwrap().count(), 1);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn media_stream_security_checks() {
        assert!(is_allowed_stream_ext("C:\\Videos\\film.mp4"));
        assert!(is_allowed_stream_ext("/tmp/music.flac"));
        assert!(!is_allowed_stream_ext("C:\\Users\\Alice\\.ssh\\id_rsa"));
        assert!(!is_allowed_stream_ext("C:\\Windows\\System32\\config\\SAM"));
        assert!(ct_eq("abc123", "abc123"));
        assert!(!ct_eq("abc123", "abc124"));
        assert!(!ct_eq("abc", "abcd"));
        assert_eq!(allowed_cors_origin(Some("https://evil.com")), "https://tauri.localhost");
        assert_eq!(allowed_cors_origin(Some("http://localhost:1420")), "http://localhost:1420");
    }
}
