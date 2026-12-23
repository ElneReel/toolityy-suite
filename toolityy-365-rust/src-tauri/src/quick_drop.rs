use crate::dlna_server::detect_local_ipv4;
use rand::Rng;
use serde::Serialize;
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{BufReader, Read, Write};
use std::net::{IpAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

struct PinAttemptState {
    fails: u32,
    locked_until: Option<Instant>,
}

static PIN_ATTEMPTS: OnceLock<Mutex<HashMap<IpAddr, PinAttemptState>>> = OnceLock::new();

fn pin_attempts_map() -> &'static Mutex<HashMap<IpAddr, PinAttemptState>> {
    PIN_ATTEMPTS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Poison-tolerant lock helpers: these servers parse untrusted LAN input,
/// so if one handler panics while holding the state, every later
/// `.lock().unwrap()` would panic on the poisoned mutex and permanently
/// kill the server. Recover the guard instead.
fn lock_state() -> std::sync::MutexGuard<'static, DropState> {
    state_lock().lock().unwrap_or_else(|e| e.into_inner())
}

fn lock_pin_attempts() -> std::sync::MutexGuard<'static, HashMap<IpAddr, PinAttemptState>> {
    pin_attempts_map().lock().unwrap_or_else(|e| e.into_inner())
}

fn ct_eq_pin(a: &str, b: &str) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.as_bytes().iter().zip(b.as_bytes().iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedDropFile {
    pub id: usize,
    pub name: String,
    pub path: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceivedDropFile {
    pub name: String,
    pub path: String,
    pub size: u64,
    pub received_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickDropStatus {
    pub running: bool,
    pub port: u16,
    pub local_ip: String,
    pub pin: String,
    pub pair_url: String,
    pub inbox_dir: String,
    pub shared_files: Vec<SharedDropFile>,
    pub received_files: Vec<ReceivedDropFile>,
    pub shared_note: String,
}

struct DropState {
    running: Arc<AtomicBool>,
    port: u16,
    pin: String,
    inbox_dir: PathBuf,
    shared_files: Vec<SharedDropFile>,
    received_files: Vec<ReceivedDropFile>,
    shared_note: String,
}

static DROP_STATE: OnceLock<Mutex<DropState>> = OnceLock::new();

/// Six digits, as announced on the pairing page.
fn new_pin() -> String {
    format!("{:06}", rand::thread_rng().gen_range(0..1_000_000))
}

fn default_inbox_dir() -> PathBuf {
    let base = dirs::download_dir().unwrap_or_else(crate::store::get_appdata_root);
    let dir = base.join("Toolityy Drop");
    let _ = fs::create_dir_all(&dir);
    dir
}

fn state_lock() -> &'static Mutex<DropState> {
    DROP_STATE.get_or_init(|| {
        Mutex::new(DropState {
            running: Arc::new(AtomicBool::new(false)),
            port: 8098,
            pin: new_pin(),
            inbox_dir: default_inbox_dir(),
            shared_files: Vec::new(),
            received_files: Vec::new(),
            shared_note: String::new(),
        })
    })
}

fn snapshot_locked(st: &DropState) -> QuickDropStatus {
    let local_ip = detect_local_ipv4();
    let running = st.running.load(Ordering::Relaxed);
    let pair_url = if running {
        format!("http://{}:{}/?pin={}", local_ip, st.port, st.pin)
    } else {
        String::new()
    };
    QuickDropStatus {
        running,
        port: st.port,
        local_ip,
        pin: st.pin.clone(),
        pair_url,
        inbox_dir: st.inbox_dir.to_string_lossy().to_string(),
        shared_files: st.shared_files.clone(),
        received_files: st.received_files.clone(),
        shared_note: st.shared_note.clone(),
    }
}

pub fn get_status() -> QuickDropStatus {
    let st = lock_state();
    snapshot_locked(&st)
}

pub fn start_server(port: u16) -> Result<QuickDropStatus, String> {
    let base_port = if port < 1024 { 8098 } else { port };
    {
        let st = lock_state();
        if st.running.load(Ordering::Relaxed) {
            return Ok(snapshot_locked(&st));
        }
    }

    let mut bound: Option<(TcpListener, u16)> = None;
    for candidate in base_port..=base_port.saturating_add(15) {
        if let Ok(listener) = TcpListener::bind(("0.0.0.0", candidate)) {
            let _ = listener.set_nonblocking(true);
            bound = Some((listener, candidate));
            break;
        }
    }
    let (listener, actual_port) =
        bound.ok_or_else(|| "Aucun port réseau disponible pour Toolityy Drop.".to_string())?;

    let pin = new_pin();
    let running_flag = Arc::new(AtomicBool::new(true));
    let inbox_dir = default_inbox_dir();

    {
        let mut st = lock_state();
        st.running.store(false, Ordering::Relaxed);
        st.running = running_flag.clone();
        st.port = actual_port;
        st.pin = pin;
        st.inbox_dir = inbox_dir;
    }

    thread::spawn(move || {
        while running_flag.load(Ordering::Relaxed) {
            match listener.accept() {
                Ok((stream, _addr)) => {
                    let rf = running_flag.clone();
                    thread::spawn(move || {
                        if rf.load(Ordering::Relaxed) {
                            let _ = handle_client(stream);
                        }
                    });
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(80));
                }
                Err(_) => break,
            }
        }
    });

    Ok(get_status())
}

pub fn stop_server() -> QuickDropStatus {
    let st = lock_state();
    st.running.store(false, Ordering::Relaxed);
    snapshot_locked(&st)
}

pub fn set_shared_files(paths: Vec<String>) -> QuickDropStatus {
    let mut list = Vec::new();
    for (idx, p) in paths.into_iter().enumerate() {
        let path = Path::new(&p);
        if path.is_file() {
            let name = path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("fichier")
                .to_string();
            let size = fs::metadata(path).map(|m| m.len()).unwrap_or(0);
            list.push(SharedDropFile {
                id: idx + 1,
                name,
                path: p,
                size,
            });
        }
    }
    let mut st = lock_state();
    st.shared_files = list;
    snapshot_locked(&st)
}

pub fn set_shared_note(note: String) -> QuickDropStatus {
    let mut st = lock_state();
    st.shared_note = note.chars().take(32_000).collect();
    snapshot_locked(&st)
}

pub fn open_inbox_folder() -> bool {
    let dir = {
        let st = lock_state();
        st.inbox_dir.clone()
    };
    let _ = fs::create_dir_all(&dir);
    crate::os_defaults::open_folder_native(&dir.to_string_lossy())
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (
                (bytes[i + 1] as char).to_digit(16),
                (bytes[i + 2] as char).to_digit(16),
            ) {
                out.push(((h << 4) | l) as u8);
                i += 3;
                continue;
            }
        } else if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn sanitize_filename(raw: &str) -> String {
    // `raw` is already percent-decoded by parse_query_param: decoding twice
    // would turn a literal "+" or "%20" of the name into spaces.
    let base = raw
        .replace(['/', '\\', ':', '*', '?', '"', '<', '>', '|'], "_")
        .replace("..", "_");
    let cleaned: String = base
        .chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .to_string();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        format!("fichier_{}.bin", chrono::Utc::now().timestamp())
    } else {
        cleaned.chars().take(180).collect()
    }
}

fn unique_target_path(dir: &Path, filename: &str) -> PathBuf {
    let candidate = dir.join(filename);
    if !candidate.exists() {
        return candidate;
    }
    let p = Path::new(filename);
    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("fichier");
    let ext = p.extension().and_then(|s| s.to_str()).unwrap_or("");
    for n in 1..10_000 {
        let next_name = if ext.is_empty() {
            format!("{}_{}", stem, n)
        } else {
            format!("{}_{}.{}", stem, n, ext)
        };
        let next = dir.join(next_name);
        if !next.exists() {
            return next;
        }
    }
    dir.join(format!("{}_{}", chrono::Utc::now().timestamp(), filename))
}

fn parse_query_param(query: &str, key: &str) -> Option<String> {
    for part in query.split('&') {
        if let Some((k, v)) = part.split_once('=') {
            if k == key {
                return Some(percent_decode(v));
            }
        }
    }
    None
}

fn write_http_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    body: &[u8],
) -> std::io::Result<()> {
    let header = format!(
        "HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nX-Frame-Options: DENY\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'self' 'unsafe-inline'\r\nConnection: close\r\n\r\n",
        status,
        content_type,
        body.len()
    );
    stream.write_all(header.as_bytes())?;
    stream.write_all(body)?;
    stream.flush()
}

fn receive_file(
    input: &mut impl Read,
    leftover: &[u8],
    total: usize,
    target: &Path,
) -> Result<(), String> {
    let mut tmp_name = target.file_name().unwrap_or_default().to_os_string();
    tmp_name.push(format!(".{:08x}.part", rand::thread_rng().gen::<u32>()));
    let tmp = target.with_file_name(tmp_name);
    let res = (|| -> Result<(), String> {
        let mut out = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&tmp)
            .map_err(|e| e.to_string())?;
        let first = leftover.len().min(total);
        out.write_all(&leftover[..first]).map_err(|e| e.to_string())?;
        let mut written = first;
        let mut buf = vec![0u8; 64 * 1024];
        while written < total {
            let want = (total - written).min(buf.len());
            let n = input.read(&mut buf[..want]).map_err(|e| e.to_string())?;
            if n == 0 {
                return Err(format!("Transfert interrompu ({} octets sur {})", written, total));
            }
            out.write_all(&buf[..n]).map_err(|e| e.to_string())?;
            written += n;
        }
        out.sync_all().map_err(|e| e.to_string())?;
        drop(out);
        fs::rename(&tmp, target).map_err(|e| e.to_string())
    })();
    if res.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    res
}

fn safe_ascii_header_filename(raw: &str) -> String {
    raw.chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ' ') { c } else { '_' })
        .take(140)
        .collect()
}

fn handle_client(mut stream: TcpStream) -> Result<(), String> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(30)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));

    let mut header_buf = Vec::with_capacity(4096);
    let mut tmp = [0u8; 2048];
    let header_end = loop {
        if header_buf.len() > 64 * 1024 {
            return Err("Header HTTP trop volumineux.".into());
        }
        let n = stream.read(&mut tmp).map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("Connexion fermée.".into());
        }
        header_buf.extend_from_slice(&tmp[..n]);
        if let Some(pos) = header_buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos + 4;
        }
    };

    let head_str = String::from_utf8_lossy(&header_buf[..header_end]).to_string();
    let leftover = &header_buf[header_end..];
    let mut lines = head_str.lines();
    let req_line = lines.next().unwrap_or("");
    let mut parts = req_line.split_whitespace();
    let method = parts.next().unwrap_or("GET");
    let full_target = parts.next().unwrap_or("/");
    let (path, query) = full_target.split_once('?').unwrap_or((full_target, ""));

    let mut content_length: usize = 0;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("content-length") {
                content_length = v.trim().parse::<usize>().unwrap_or(0);
            }
        }
    }

    let (expected_pin, inbox_dir, shared_files, shared_note) = {
        let st = lock_state();
        (
            st.pin.clone(),
            st.inbox_dir.clone(),
            st.shared_files.clone(),
            st.shared_note.clone(),
        )
    };

    let peer_ip = stream
        .peer_addr()
        .map(|a| a.ip())
        .unwrap_or_else(|_| IpAddr::from([127, 0, 0, 1]));

    {
        let mut map = lock_pin_attempts();
        if let Some(st) = map.get_mut(&peer_ip) {
            if let Some(until) = st.locked_until {
                if Instant::now() < until {
                    let _ = write_http_response(
                        &mut stream,
                        "429 Too Many Requests",
                        "text/plain; charset=utf-8",
                        b"Trop de tentatives PIN. Reessayez dans 30 secondes.",
                    );
                    return Ok(());
                } else {
                    st.locked_until = None;
                    st.fails = 0;
                }
            }
        }
    }

    let supplied_pin = parse_query_param(query, "pin").unwrap_or_default();
    if !ct_eq_pin(&supplied_pin, &expected_pin) {
        if !supplied_pin.is_empty() {
            let mut map = lock_pin_attempts();
            let st = map.entry(peer_ip).or_insert(PinAttemptState { fails: 0, locked_until: None });
            st.fails += 1;
            if st.fails >= 5 {
                st.locked_until = Some(Instant::now() + Duration::from_secs(30));
            }
        }
        let html = b"<!DOCTYPE html><html lang='fr'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>Code PIN requis - Toolityy Drop</title><style>body{font-family:system-ui,sans-serif;background:#0b1120;color:#f8fafc;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:20px}.card{max-width:380px;width:100%;background:#111827;border:1px solid #334155;border-radius:18px;padding:24px;text-align:center}input{width:100%;padding:12px;border-radius:10px;border:1px solid #334155;background:#0f172a;color:#fff;font-size:1.3rem;text-align:center;letter-spacing:6px;margin:14px 0;box-sizing:border-box}button{width:100%;padding:12px;border:none;border-radius:10px;background:linear-gradient(135deg,#06b6d4,#2563eb);color:#fff;font-weight:700;font-size:1rem;cursor:pointer}</style></head><body><form class='card' method='GET' action='/'><h2>Toolityy Drop</h2><p style='color:#94a3b8;font-size:0.9rem'>Entrez le code PIN a 6 chiffres affiche sur votre ordinateur.</p><input name='pin' inputmode='numeric' maxlength='6' placeholder='000000' required /><button type='submit'>Se connecter</button></form></body></html>";
        let _ = write_http_response(
            &mut stream,
            "403 Forbidden",
            "text/html; charset=utf-8",
            html,
        );
        return Ok(());
    } else {
        let mut map = lock_pin_attempts();
        map.remove(&peer_ip);
    }

    if method == "GET" && path == "/" {
        let html = build_mobile_ui(&expected_pin);
        let _ = write_http_response(
            &mut stream,
            "200 OK",
            "text/html; charset=utf-8",
            html.as_bytes(),
        );
        return Ok(());
    }

    if method == "GET" && path == "/api/state" {
        let st = lock_state();
        let json = serde_json::json!({
            "sharedFiles": st.shared_files,
            "sharedNote": st.shared_note,
            "receivedCount": st.received_files.len(),
        });
        let _ = write_http_response(
            &mut stream,
            "200 OK",
            "application/json; charset=utf-8",
            json.to_string().as_bytes(),
        );
        return Ok(());
    }

    if method == "POST" && path == "/api/note" {
        let max_note = 32 * 1024;
        if content_length > max_note {
            let _ = write_http_response(
                &mut stream,
                "413 Payload Too Large",
                "text/plain",
                b"Note trop longue",
            );
            return Ok(());
        }
        let mut body = Vec::with_capacity(content_length);
        let take_init = leftover.len().min(content_length);
        body.extend_from_slice(&leftover[..take_init]);
        while body.len() < content_length {
            let need = (content_length - body.len()).min(8192);
            let mut chunk = vec![0u8; need];
            let n = stream.read(&mut chunk).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            body.extend_from_slice(&chunk[..n]);
        }
        let txt = String::from_utf8_lossy(&body).to_string();
        let _ = set_shared_note(txt);
        let _ = write_http_response(
            &mut stream,
            "200 OK",
            "application/json; charset=utf-8",
            b"{\"ok\":true}",
        );
        return Ok(());
    }

    if method == "POST" && path == "/upload" {
        const MAX_UPLOAD_BYTES: usize = 1024 * 1024 * 1024; // 1 Go
        if content_length == 0 || content_length > MAX_UPLOAD_BYTES {
            let _ = write_http_response(
                &mut stream,
                "400 Bad Request",
                "application/json; charset=utf-8",
                b"{\"error\":\"Taille invalide\"}",
            );
            return Ok(());
        }
        let raw_name = parse_query_param(query, "name").unwrap_or_else(|| "fichier".into());
        let safe_name = sanitize_filename(&raw_name);
        let _ = fs::create_dir_all(&inbox_dir);
        let target = unique_target_path(&inbox_dir, &safe_name);
        // Written under a temporary name: an interrupted transfer must neither
        // be reported as received nor leave a truncated file in the inbox.
        if let Err(e) = receive_file(&mut stream, leftover, content_length, &target) {
            let body = serde_json::json!({ "error": e }).to_string();
            let _ = write_http_response(
                &mut stream,
                "400 Bad Request",
                "application/json; charset=utf-8",
                body.as_bytes(),
            );
            return Ok(());
        }
        let written = content_length;

        let final_name = target
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(&safe_name)
            .to_string();
        let entry = ReceivedDropFile {
            name: final_name.clone(),
            path: target.to_string_lossy().to_string(),
            size: written as u64,
            received_at: chrono::Local::now().format("%H:%M:%S").to_string(),
        };
        {
            let mut st = lock_state();
            st.received_files.insert(0, entry);
            if st.received_files.len() > 80 {
                st.received_files.truncate(80);
            }
        }
        let resp = serde_json::json!({ "ok": true, "name": final_name, "size": written });
        let _ = write_http_response(
            &mut stream,
            "200 OK",
            "application/json; charset=utf-8",
            resp.to_string().as_bytes(),
        );
        return Ok(());
    }

    if method == "GET" && path.starts_with("/download/") {
        let id_str = path.trim_start_matches("/download/");
        let id = id_str.parse::<usize>().unwrap_or(0);
        if let Some(item) = shared_files.into_iter().find(|f| f.id == id) {
            let f = File::open(&item.path).map_err(|e| e.to_string())?;
            let len = f.metadata().map(|m| m.len()).unwrap_or(0);
            let safe_dl_name = safe_ascii_header_filename(&item.name);
            let header = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nContent-Disposition: attachment; filename=\"{}\"\r\nX-Content-Type-Options: nosniff\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
                len, safe_dl_name
            );
            stream
                .write_all(header.as_bytes())
                .map_err(|e| e.to_string())?;
            let mut reader = BufReader::with_capacity(64 * 1024, f);
            let mut chunk = vec![0u8; 64 * 1024];
            loop {
                let n = reader.read(&mut chunk).map_err(|e| e.to_string())?;
                if n == 0 {
                    break;
                }
                if stream.write_all(&chunk[..n]).is_err() {
                    break;
                }
            }
            let _ = stream.flush();
            return Ok(());
        }
        let _ = write_http_response(&mut stream, "404 Not Found", "text/plain", b"Introuvable");
        return Ok(());
    }

    let _ = shared_note;
    let _ = write_http_response(&mut stream, "404 Not Found", "text/plain", b"Not Found");
    Ok(())
}

fn build_mobile_ui(pin: &str) -> String {
    format!(
        r#"<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Toolityy Drop — Pont PC ↔ Mobile</title>
  <style>
    * {{ box-sizing: border-box; }}
    body {{
      margin: 0; padding: 18px; min-height: 100vh;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: radial-gradient(circle at top right, rgba(139,92,246,0.22), transparent 50%),
                  radial-gradient(circle at bottom left, rgba(6,182,212,0.2), transparent 55%),
                  #0b1120;
      color: #f8fafc;
    }}
    .wrap {{ max-width: 540px; margin: 0 auto; display: flex; flex-direction: column; gap: 14px; }}
    .hdr {{
      display: flex; align-items: center; justify-content: space-between;
      padding: 14px 16px; border-radius: 16px;
      background: rgba(17,24,39,0.92); border: 1px solid rgba(56,189,248,0.3);
    }}
    .hdr h1 {{ margin: 0; font-size: 1.15rem; }}
    .pill {{
      padding: 4px 10px; border-radius: 99px; font-size: 0.76rem; font-weight: 700;
      background: rgba(16,185,129,0.16); color: #34d399; border: 1px solid rgba(16,185,129,0.35);
    }}
    .card {{
      background: rgba(17,24,39,0.92); border: 1px solid rgba(148,163,184,0.2);
      border-radius: 16px; padding: 16px; display: flex; flex-direction: column; gap: 10px;
    }}
    .card h2 {{ margin: 0; font-size: 0.98rem; color: #e2e8f0; }}
    .btn {{
      display: inline-flex; align-items: center; justify-content: center; gap: 8px;
      padding: 12px 16px; border-radius: 12px; border: none; font-weight: 700;
      font-size: 0.94rem; cursor: pointer; text-decoration: none;
      background: linear-gradient(135deg, #06b6d4, #2563eb, #7c3aed); color: #fff;
    }}
    .btn-soft {{
      background: rgba(30,41,59,0.9); color: #f8fafc; border: 1px solid rgba(148,163,184,0.25);
    }}
    textarea {{
      width: 100%; min-height: 92px; border-radius: 12px; padding: 10px 12px;
      background: #0f172a; color: #f8fafc; border: 1px solid #334155; font-size: 0.92rem;
    }}
    .file-row {{
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      padding: 10px 12px; border-radius: 11px; background: #0f172a; border: 1px solid #1e293b;
    }}
    .muted {{ color: #94a3b8; font-size: 0.82rem; }}
  </style>
</head>
<body>
  <div class="wrap">
    <div class="hdr">
      <div>
        <h1>📡 Toolityy Drop</h1>
        <div class="muted">Transfert Wi-Fi privé • 0 internet, 0 cloud</div>
      </div>
      <span class="pill">Connecté</span>
    </div>

    <div class="card">
      <h2>📤 Envoyer vers l'ordinateur</h2>
      <div class="muted">Choisissez des photos, vidéos ou documents depuis votre téléphone : ils arrivent aussitôt dans <em>Toolityy Drop</em>.</div>
      <input type="file" id="upInput" multiple style="display:none;" />
      <button type="button" class="btn" id="pickBtn">📲 Choisir des fichiers à envoyer</button>
      <div id="upStatus" class="muted"></div>
    </div>

    <div class="card">
      <h2>📥 Fichiers disponibles depuis l'ordinateur</h2>
      <div id="dlList" class="muted">Chargement…</div>
    </div>

    <div class="card">
      <h2>📋 Note &amp; lien instantané PC ↔ Téléphone</h2>
      <textarea id="noteBox" placeholder="Collez un lien ou un texte à envoyer au PC…"></textarea>
      <div style="display:flex;gap:8px;">
        <button type="button" class="btn" id="sendNoteBtn" style="flex:1;">Envoyer vers le PC</button>
        <button type="button" class="btn btn-soft" id="copyNoteBtn">Copier</button>
      </div>
      <div id="noteSt" class="muted"></div>
    </div>
  </div>

  <script>
    const PIN = {pin_json};
    const upInput = document.getElementById('upInput');
    const upStatus = document.getElementById('upStatus');
    const dlList = document.getElementById('dlList');
    const noteBox = document.getElementById('noteBox');
    let noteDirty = false;
    noteBox.addEventListener('input', () => {{ noteDirty = true; }});

    document.getElementById('pickBtn').addEventListener('click', () => upInput.click());
    upInput.addEventListener('change', async () => {{
      const files = Array.from(upInput.files || []);
      if (!files.length) return;
      let ok = 0;
      for (const f of files) {{
        upStatus.textContent = 'Envoi de ' + f.name + ' (' + (ok + 1) + '/' + files.length + ')…';
        try {{
          const res = await fetch('/upload?pin=' + encodeURIComponent(PIN) + '&name=' + encodeURIComponent(f.name), {{
            method: 'POST',
            body: f
          }});
          if (res.ok) ok++;
        }} catch {{}}
      }}
      upStatus.textContent = '✅ ' + ok + ' / ' + files.length + ' fichier(s) reçu(s) sur votre ordinateur !';
      upInput.value = '';
    }});

    document.getElementById('sendNoteBtn').addEventListener('click', async () => {{
      const res = await fetch('/api/note?pin=' + encodeURIComponent(PIN), {{
        method: 'POST',
        body: noteBox.value
      }});
      if (res.ok) {{
        noteDirty = false;
        document.getElementById('noteSt').textContent = '✅ Texte envoyé sur l’ordinateur !';
      }}
    }});

    document.getElementById('copyNoteBtn').addEventListener('click', async () => {{
      try {{
        await navigator.clipboard.writeText(noteBox.value);
        document.getElementById('noteSt').textContent = '📋 Copié !';
      }} catch {{}}
    }});

    function fmt(b) {{
      if (!b) return '0 o';
      const u = ['o','Ko','Mo','Go']; let i = 0;
      while (b >= 1024 && i < 3) {{ b /= 1024; i++; }}
      return b.toFixed(i ? 1 : 0) + ' ' + u[i];
    }}

    async function refresh() {{
      try {{
        const res = await fetch('/api/state?pin=' + encodeURIComponent(PIN));
        if (!res.ok) return;
        const st = await res.json();
        if (!noteDirty && document.activeElement !== noteBox && typeof st.sharedNote === 'string' && noteBox.value !== st.sharedNote) {{
          noteBox.value = st.sharedNote;
        }}
        if (!st.sharedFiles || !st.sharedFiles.length) {{
          dlList.innerHTML = '<div class="muted">Aucun fichier partagé depuis le PC pour l’instant.</div>';
        }} else {{
          dlList.innerHTML = '';
          for (const f of st.sharedFiles) {{
            const row = document.createElement('div');
            row.className = 'file-row';
            const left = document.createElement('div');
            left.style.minWidth = '0';
            const title = document.createElement('div');
            title.style.fontWeight = '700';
            title.style.overflow = 'hidden';
            title.style.textOverflow = 'ellipsis';
            title.textContent = f.name;
            const sub = document.createElement('div');
            sub.className = 'muted';
            sub.textContent = fmt(f.size);
            left.appendChild(title); left.appendChild(sub);
            const a = document.createElement('a');
            a.className = 'btn';
            a.style.padding = '8px 12px';
            a.style.fontSize = '0.82rem';
            a.textContent = '⬇ Enregistrer';
            a.href = '/download/' + f.id + '?pin=' + encodeURIComponent(PIN);
            row.appendChild(left); row.appendChild(a);
            dlList.appendChild(row);
          }}
        }}
      }} catch {{}}
    }}
    refresh();
    setInterval(refresh, 2500);
  </script>
</body>
</html>"#,
        pin_json = serde_json::to_string(pin).unwrap_or_else(|_| "\"000000\"".into())
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quick_drop_pin_and_header_security() {
        assert!(ct_eq_pin("654321", "654321"));
        assert!(!ct_eq_pin("654321", "654320"));
        assert!(!ct_eq_pin("6543", "654321"));
        let cleaned = safe_ascii_header_filename("test\"\r\nSet-Cookie: evil=1.png");
        assert!(!cleaned.contains('\r'));
        assert!(!cleaned.contains('\n'));
        assert!(!cleaned.contains('"'));
        for _ in 0..200 {
            let pin = new_pin();
            assert_eq!(pin.len(), 6);
            assert!(pin.chars().all(|c| c.is_ascii_digit()));
        }
    }

    #[test]
    fn interrupted_upload_leaves_nothing_behind() {
        let dir = std::env::temp_dir().join(format!("toolityy_drop_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let target = dir.join("photo.jpg");
        let err = receive_file(&mut &b"cd"[..], b"ab", 10, &target).unwrap_err();
        assert!(err.contains("interrompu"));
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
        receive_file(&mut &b"cdef-next-request"[..], b"ab", 6, &target).unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"abcdef");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn filename_is_decoded_once_and_stays_in_the_inbox() {
        let name = parse_query_param("pin=1&name=C%2B%2B%20100%2525.pdf", "name").unwrap();
        assert_eq!(sanitize_filename(&name), "C++ 100%25.pdf");
        let evil = sanitize_filename("..\\..\\Windows/a.exe");
        assert!(!evil.contains('\\') && !evil.contains('/') && !evil.contains(".."));
    }
}
