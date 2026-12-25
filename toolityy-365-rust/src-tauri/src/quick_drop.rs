//! Exchange with a phone on the local network. The server only runs while the user has turned it on.
//!
//! The code is in the part of the QR address after "#", which a browser never sends. The page gives it
//! once and receives a session cookie: neither appears in an address.

use crate::archives::{free_space, io_text, size_text};
use crate::dlna_server::detect_local_ipv4;
use rand::Rng;
use serde::Serialize;
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::net::{IpAddr, Shutdown, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

/// Wrong codes from one device before it waits.
const DEVICE_TRIES: u32 = 5;
/// Wrong codes from everybody before the code changes.
const ALL_TRIES: u32 = 20;
const LOCK: Duration = Duration::from_secs(30);
/// Left free on the disk.
const MARGIN: u64 = 100 << 20;
const INBOX_KEY: &str = "drop_inbox";
const PAGE: &str = include_str!("quick_drop_page.html");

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
pub struct IncomingDropFile {
    pub name: String,
    pub done: u64,
    pub size: u64,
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
    pub incoming: Vec<IncomingDropFile>,
    pub shared_note: String,
}

struct Incoming {
    id: u64,
    name: String,
    size: u64,
    done: Arc<AtomicU64>,
}

struct Tries {
    fails: u32,
    locked_until: Option<Instant>,
}

struct DropState {
    running: Arc<AtomicBool>,
    port: u16,
    pin: String,
    sessions: Vec<String>,
    tries: HashMap<IpAddr, Tries>,
    all_fails: u32,
    inbox_dir: PathBuf,
    shared_files: Vec<SharedDropFile>,
    received_files: Vec<ReceivedDropFile>,
    incoming: Vec<Incoming>,
    shared_note: String,
}

static DROP_STATE: OnceLock<Mutex<DropState>> = OnceLock::new();

/// Six digits, as announced on the pairing page.
fn new_pin() -> String {
    format!("{:06}", rand::thread_rng().gen_range(0..1_000_000))
}

fn default_inbox_dir() -> PathBuf {
    dirs::download_dir().unwrap_or_else(crate::store::get_appdata_root).join("Toolityy Drop")
}

fn saved_inbox() -> PathBuf {
    match crate::store::read_store(INBOX_KEY, serde_json::Value::Null).as_str() {
        Some(p) if !p.is_empty() => p.into(),
        _ => default_inbox_dir(),
    }
}

/// The lock survives a panic: this server reads what the network sends, and one bad
/// request must not stop it for good.
fn lock_state() -> std::sync::MutexGuard<'static, DropState> {
    DROP_STATE
        .get_or_init(|| {
            Mutex::new(DropState {
                running: Arc::new(AtomicBool::new(false)),
                port: 8098,
                pin: new_pin(),
                sessions: Vec::new(),
                tries: HashMap::new(),
                all_fails: 0,
                inbox_dir: saved_inbox(),
                shared_files: Vec::new(),
                received_files: Vec::new(),
                incoming: Vec::new(),
                shared_note: String::new(),
            })
        })
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

fn snapshot(st: &DropState) -> QuickDropStatus {
    let local_ip = detect_local_ipv4();
    let running = st.running.load(Ordering::Relaxed);
    QuickDropStatus {
        running,
        port: st.port,
        pair_url: if running { format!("http://{}:{}/#pin={}", local_ip, st.port, st.pin) } else { String::new() },
        local_ip,
        pin: st.pin.clone(),
        inbox_dir: st.inbox_dir.to_string_lossy().to_string(),
        shared_files: st.shared_files.clone(),
        received_files: st.received_files.clone(),
        incoming: st.incoming.iter().map(|i| IncomingDropFile { name: i.name.clone(), done: i.done.load(Ordering::Relaxed), size: i.size }).collect(),
        shared_note: st.shared_note.clone(),
    }
}

pub fn get_status() -> QuickDropStatus {
    snapshot(&lock_state())
}

/// The default folder is created; one chosen by the user must still be there.
fn ready_inbox(dir: &Path) -> Result<(), String> {
    if dir == default_inbox_dir() {
        fs::create_dir_all(dir).map_err(|e| format!("{} : {}", dir.display(), io_text(&e)))?;
    }
    if !dir.is_dir() {
        return Err(format!("Le dossier de réception est introuvable : {}. Choisissez-en un autre.", dir.display()));
    }
    Ok(())
}

pub fn start_server(port: u16) -> Result<QuickDropStatus, String> {
    let base_port = if port < 1024 { 8098 } else { port };
    let inbox = {
        let st = lock_state();
        if st.running.load(Ordering::Relaxed) {
            return Ok(snapshot(&st));
        }
        st.inbox_dir.clone()
    };
    ready_inbox(&inbox)?;
    let (listener, port) = (base_port..=base_port.saturating_add(15))
        .find_map(|p| TcpListener::bind(("0.0.0.0", p)).ok().map(|l| (l, p)))
        .ok_or("Aucun port réseau disponible pour Toolityy Drop.")?;
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let running = Arc::new(AtomicBool::new(true));
    {
        let mut st = lock_state();
        st.running.store(false, Ordering::Relaxed);
        st.running = running.clone();
        st.port = port;
        st.pin = new_pin();
        st.sessions.clear();
        st.tries.clear();
        st.all_fails = 0;
    }
    thread::spawn(move || serve(listener, running));
    Ok(get_status())
}

fn serve(listener: TcpListener, running: Arc<AtomicBool>) {
    static OPEN: AtomicUsize = AtomicUsize::new(0);
    while running.load(Ordering::Relaxed) {
        let Ok((stream, _)) = listener.accept() else {
            thread::sleep(Duration::from_millis(80));
            continue;
        };
        if OPEN.load(Ordering::Relaxed) >= 64 {
            continue;
        }
        OPEN.fetch_add(1, Ordering::Relaxed);
        let running = running.clone();
        thread::spawn(move || {
            struct Leave;
            impl Drop for Leave {
                fn drop(&mut self) {
                    OPEN.fetch_sub(1, Ordering::Relaxed);
                }
            }
            let _leave = Leave;
            // Windows gives the mode of the listener to the connection.
            if stream.set_nonblocking(false).is_ok() {
                let _ = handle_client(stream, &running);
            }
        });
    }
}

pub fn stop_server() -> QuickDropStatus {
    let mut st = lock_state();
    st.running.store(false, Ordering::Relaxed);
    st.sessions.clear();
    snapshot(&st)
}

pub fn set_shared_files(paths: Vec<String>) -> QuickDropStatus {
    let mut list: Vec<SharedDropFile> = Vec::new();
    for path in paths {
        if let Some(m) = fs::metadata(&path).ok().filter(|m| m.is_file()) {
            let name = Path::new(&path).file_name().unwrap_or_default().to_string_lossy().to_string();
            list.push(SharedDropFile { id: list.len() + 1, name, path, size: m.len() });
        }
    }
    let mut st = lock_state();
    st.shared_files = list;
    snapshot(&st)
}

pub fn set_shared_note(note: String) -> QuickDropStatus {
    let mut st = lock_state();
    st.shared_note = note.chars().take(32_000).collect();
    snapshot(&st)
}

/// Changes the receiving folder; an empty path goes back to the usual one.
#[tauri::command]
pub async fn drop_set_inbox(path: String) -> Result<QuickDropStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = if path.is_empty() { default_inbox_dir() } else { PathBuf::from(&path) };
        ready_inbox(&dir)?;
        let probe = dir.join(format!(".toolityy-{:016x}.part", rand::random::<u64>()));
        File::create_new(&probe).map_err(|e| format!("Impossible d’écrire dans ce dossier : {}.", io_text(&e)))?;
        let _ = fs::remove_file(&probe);
        crate::store::write_store(INBOX_KEY, &serde_json::json!(path))?;
        let mut st = lock_state();
        st.inbox_dir = dir;
        Ok(snapshot(&st))
    })
    .await
    .map_err(|e| e.to_string())?
}

pub fn open_inbox_folder() -> bool {
    let dir = lock_state().inbox_dir.clone();
    ready_inbox(&dir).is_ok() && crate::os_defaults::open_folder_native(&dir.to_string_lossy())
}

// ------------------------------------------------------------------- names

pub fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = ((bytes[i + 1] as char).to_digit(16), (bytes[i + 2] as char).to_digit(16)) {
                out.push(((h << 4) | l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(if bytes[i] == b'+' { b' ' } else { bytes[i] });
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

pub fn percent_encode(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-._~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

pub fn query_param(query: &str, key: &str) -> Option<String> {
    query.split('&').filter_map(|p| p.split_once('=')).find(|(k, _)| *k == key).map(|(_, v)| percent_decode(v))
}

/// The phone chooses the name, never the folder. `raw` is already decoded.
fn sanitize_filename(raw: &str) -> String {
    let clean: String = raw.chars().filter(|c| !c.is_control()).collect::<String>().replace("..", "_");
    let clean = clean.trim().trim_start_matches('.');
    if clean.is_empty() {
        return format!("fichier_{}.bin", chrono::Utc::now().timestamp());
    }
    // Always the Windows rules: the file may go to a USB key later.
    let name = crate::archives::safe_name(clean, true);
    let (stem, ext) = crate::archives::split_ext(&name);
    let ext: String = ext.chars().take(20).collect();
    format!("{}{}", stem.chars().take(150).collect::<String>().trim_end(), ext)
}

// -------------------------------------------------------------------- HTTP

struct Request {
    method: String,
    path: String,
    query: String,
    /// None when the sender does not say it.
    len: Option<u64>,
    session: String,
    /// Start of the body, read with the headers.
    body: Vec<u8>,
}

fn read_request(stream: &mut TcpStream) -> Result<Request, String> {
    let mut buf = Vec::with_capacity(4096);
    let mut tmp = [0u8; 4096];
    let end = loop {
        if buf.len() > 64 * 1024 {
            return Err("en-tête trop long".into());
        }
        let n = stream.read(&mut tmp).map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("fermé".into());
        }
        buf.extend_from_slice(&tmp[..n]);
        if let Some(p) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break p + 4;
        }
    };
    let head = String::from_utf8_lossy(&buf[..end]).to_string();
    let mut lines = head.lines();
    let mut first = lines.next().unwrap_or("").split_whitespace();
    let method = first.next().unwrap_or("").to_string();
    let target = first.next().unwrap_or("/");
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let mut r = Request { method, path: path.into(), query: query.into(), len: None, session: String::new(), body: buf[end..].to_vec() };
    for (k, v) in lines.filter_map(|l| l.split_once(':')) {
        if k.trim().eq_ignore_ascii_case("content-length") {
            r.len = v.trim().parse().ok();
        } else if k.trim().eq_ignore_ascii_case("cookie") {
            if let Some((_, v)) = v.split(';').filter_map(|c| c.trim().split_once('=')).find(|(k, _)| *k == "tdrop") {
                r.session = v.into();
            }
        }
    }
    Ok(r)
}

fn respond(stream: &mut TcpStream, status: &str, kind: &str, extra: &str, body: &[u8]) {
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {kind}; charset=utf-8\r\nContent-Length: {}\r\n{extra}Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nX-Frame-Options: DENY\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'self' 'unsafe-inline'\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(head.as_bytes()).and_then(|_| stream.write_all(body)).and_then(|_| stream.flush());
}

fn json(stream: &mut TcpStream, status: &str, v: serde_json::Value) {
    respond(stream, status, "application/json", "", v.to_string().as_bytes());
}

/// Refuses a request whose body may still be coming: closing at once would hide the answer.
fn refuse(stream: &mut TcpStream, status: &str, why: &str) {
    json(stream, status, serde_json::json!({ "error": why }));
    let _ = stream.shutdown(Shutdown::Write);
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    let (start, mut buf) = (Instant::now(), [0u8; 16 * 1024]);
    while start.elapsed() < Duration::from_secs(3) && matches!(stream.read(&mut buf), Ok(n) if n > 0) {}
}

fn small_body(stream: &mut TcpStream, r: &Request, max: u64) -> Option<String> {
    let len = r.len.filter(|n| *n <= max)? as usize;
    let mut body = r.body[..r.body.len().min(len)].to_vec();
    let need = (len - body.len()) as u64;
    stream.take(need).read_to_end(&mut body).ok()?;
    (body.len() == len).then(|| String::from_utf8_lossy(&body).to_string())
}

fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |d, (x, y)| d | (x ^ y)) == 0
}

/// Gives a session, or the reason of the refusal.
fn login(st: &mut DropState, ip: IpAddr, pin: &str) -> Result<String, &'static str> {
    if let Some(t) = st.tries.get(&ip).and_then(|t| t.locked_until) {
        if Instant::now() < t {
            return Err("Trop d’essais. Attendez 30 secondes.");
        }
        st.tries.remove(&ip);
    }
    if same(pin, &st.pin) {
        st.tries.remove(&ip);
        let token = hex::encode(rand::random::<[u8; 24]>());
        st.sessions.push(token.clone());
        if st.sessions.len() > 40 {
            st.sessions.remove(0);
        }
        return Ok(token);
    }
    let t = st.tries.entry(ip).or_insert(Tries { fails: 0, locked_until: None });
    t.fails += 1;
    if t.fails >= DEVICE_TRIES {
        t.locked_until = Some(Instant::now() + LOCK);
    }
    st.all_fails += 1;
    if st.all_fails >= ALL_TRIES {
        st.all_fails = 0;
        st.pin = new_pin();
        return Err("Trop d’essais : le code a changé sur l’ordinateur.");
    }
    Err("Code incorrect. Regardez celui affiché sur l’ordinateur.")
}

/// Reason why a file of this size cannot be received.
fn no_room(dir: &Path, size: u64) -> Option<String> {
    if let Err(e) = ready_inbox(dir) {
        return Some(e);
    }
    let free = free_space(dir)?;
    (free < size.saturating_add(MARGIN)).then(|| format!("Pas assez de place sur l’ordinateur : ce fichier fait {}, il reste {}.", size_text(size), size_text(free)))
}

/// Writes under a temporary name: an interrupted transfer leaves nothing in the folder.
/// `step` receives the bytes written and returns false to stop.
fn receive_file(input: &mut impl Read, start: &[u8], total: u64, dir: &Path, name: &str, step: &dyn Fn(u64) -> bool) -> Result<PathBuf, String> {
    let part = crate::archives::part_name(dir);
    let disk = |e: std::io::Error| match e.raw_os_error() {
        Some(223) if cfg!(windows) => "Ce disque n’accepte pas les fichiers de plus de 4 Go (format FAT32).".into(),
        _ => format!("Écriture impossible : {}.", io_text(&e)),
    };
    let res = (|| -> Result<PathBuf, String> {
        let mut out = OpenOptions::new().create_new(true).write(true).open(&part).map_err(disk)?;
        let first = start.len().min(total.min(usize::MAX as u64) as usize);
        out.write_all(&start[..first]).map_err(disk)?;
        let mut done = first as u64;
        let mut buf = vec![0u8; 256 * 1024];
        while done < total {
            if !step(done) {
                return Err("Toolityy Drop a été arrêté sur l’ordinateur.".into());
            }
            let want = (total - done).min(buf.len() as u64) as usize;
            match input.read(&mut buf[..want]) {
                Ok(0) | Err(_) => return Err(format!("Transfert interrompu à {} sur {}.", size_text(done), size_text(total))),
                Ok(n) => {
                    out.write_all(&buf[..n]).map_err(disk)?;
                    done += n as u64;
                }
            }
        }
        out.sync_all().map_err(disk)?;
        drop(out);
        // Never over an existing file, even when two arrive with the same name.
        let mut target = dir.join(name);
        for _ in 0..50 {
            match crate::archives::publish(&part, &target, false) {
                Ok(()) => return Ok(target),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => target = crate::archives::free_name(&dir.join(name)),
                Err(e) => return Err(disk(e)),
            }
        }
        Err("Trop de fichiers portent ce nom.".into())
    })();
    if res.is_err() {
        let _ = fs::remove_file(&part);
    }
    res
}

fn upload(stream: &mut TcpStream, r: &Request, inbox: &Path, running: &AtomicBool) {
    let Some(size) = r.len else { return refuse(stream, "411 Length Required", "Le téléphone n’indique pas la taille du fichier.") };
    if let Some(why) = no_room(inbox, size) {
        return refuse(stream, "507 Insufficient Storage", &why);
    }
    let name = sanitize_filename(&query_param(&r.query, "name").unwrap_or_default());
    let (id, done) = (rand::random::<u64>(), Arc::new(AtomicU64::new(0)));
    lock_state().incoming.push(Incoming { id, name: name.clone(), size, done: done.clone() });
    let res = receive_file(stream, &r.body, size, inbox, &name, &|n| {
        done.store(n, Ordering::Relaxed);
        running.load(Ordering::Relaxed)
    });
    let mut st = lock_state();
    st.incoming.retain(|i| i.id != id);
    match res {
        Ok(p) => {
            let name = p.file_name().unwrap_or_default().to_string_lossy().to_string();
            st.received_files.insert(0, ReceivedDropFile { name: name.clone(), path: p.to_string_lossy().to_string(), size, received_at: chrono::Local::now().format("%H:%M:%S").to_string() });
            st.received_files.truncate(80);
            drop(st);
            json(stream, "200 OK", serde_json::json!({ "ok": true, "name": name, "size": size }));
        }
        Err(e) => {
            drop(st);
            refuse(stream, "500 Internal Server Error", &e);
        }
    }
}

fn download(stream: &mut TcpStream, item: &SharedDropFile) {
    let Ok(f) = File::open(&item.path) else { return json(stream, "404 Not Found", serde_json::json!({ "error": "Ce fichier n’est plus sur l’ordinateur." })) };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    let plain: String = item.name.chars().map(|c| if c.is_ascii_alphanumeric() || ".-_ ".contains(c) { c } else { '_' }).take(140).collect();
    let head = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {len}\r\nContent-Disposition: attachment; filename=\"{plain}\"; filename*=UTF-8''{}\r\nX-Content-Type-Options: nosniff\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        percent_encode(&item.name)
    );
    let _ = stream.write_all(head.as_bytes()).and_then(|_| std::io::copy(&mut std::io::BufReader::with_capacity(256 * 1024, f.take(len)), stream)).and_then(|_| stream.flush());
}

fn handle_client(mut stream: TcpStream, running: &AtomicBool) -> Result<(), String> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(30)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));
    let r = read_request(&mut stream)?;
    let s = &mut stream;
    match (r.method.as_str(), r.path.as_str()) {
        ("GET", "/") => return Ok(respond(s, "200 OK", "text/html", "", PAGE.as_bytes())),
        ("POST", "/api/login") => {
            let ip = s.peer_addr().map(|a| a.ip()).map_err(|e| e.to_string())?;
            let pin = small_body(s, &r, 64).unwrap_or_default();
            let res = login(&mut lock_state(), ip, pin.trim());
            return Ok(match res {
                Ok(token) => respond(s, "200 OK", "application/json", &format!("Set-Cookie: tdrop={token}; HttpOnly; SameSite=Strict; Path=/\r\n"), b"{\"ok\":true}"),
                Err(why) => refuse(s, "403 Forbidden", why),
            });
        }
        _ => {}
    }
    let (known, inbox) = {
        let st = lock_state();
        (st.sessions.iter().any(|t| same(t, &r.session)), st.inbox_dir.clone())
    };
    if !known {
        return Ok(refuse(s, "401 Unauthorized", "Connexion expirée. Entrez de nouveau le code affiché sur l’ordinateur."));
    }
    match (r.method.as_str(), r.path.as_str()) {
        ("GET", "/api/state") => {
            let v = {
                let st = lock_state();
                // Names only: the phone does not need to know the folders of the PC.
                let files: Vec<_> = st.shared_files.iter().map(|f| serde_json::json!({ "id": f.id, "name": f.name, "size": f.size })).collect();
                serde_json::json!({ "sharedFiles": files, "sharedNote": st.shared_note })
            };
            json(s, "200 OK", v);
        }
        ("GET", "/api/room") => match no_room(&inbox, query_param(&r.query, "size").and_then(|n| n.parse().ok()).unwrap_or(0)) {
            None => json(s, "200 OK", serde_json::json!({ "ok": true })),
            Some(why) => json(s, "507 Insufficient Storage", serde_json::json!({ "error": why })),
        },
        ("POST", "/api/note") => match small_body(s, &r, 128 * 1024) {
            Some(t) => {
                set_shared_note(t);
                json(s, "200 OK", serde_json::json!({ "ok": true }));
            }
            None => refuse(s, "413 Payload Too Large", "Ce texte est trop long. Envoyez-le dans un fichier."),
        },
        ("POST", "/upload") => upload(s, &r, &inbox, running),
        ("GET", p) if p.starts_with("/download/") => {
            let item = p["/download/".len()..].parse::<usize>().ok().and_then(|id| lock_state().shared_files.iter().find(|f| f.id == id).cloned());
            match item {
                Some(f) => download(s, &f),
                None => json(s, "404 Not Found", serde_json::json!({ "error": "Ce fichier n’est plus partagé." })),
            }
        }
        _ => json(s, "404 Not Found", serde_json::json!({ "error": "Introuvable" })),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp() -> PathBuf {
        let d = std::env::temp_dir().join(format!("toolityy_drop_{:016x}", rand::random::<u64>()));
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn interrupted_upload_leaves_nothing_behind() {
        let d = tmp();
        let get = |input: &[u8], total| receive_file(&mut &input[..], b"ab", total, &d, "photo.jpg", &|_| true);
        assert!(get(b"cd", 10).unwrap_err().contains("interrompu"));
        assert_eq!(fs::read_dir(&d).unwrap().count(), 0);
        assert_eq!(fs::read(get(b"cdef-next-request", 6).unwrap()).unwrap(), b"abcdef");
        // Same name again: the first one is kept.
        assert_eq!(get(b"xx", 4).unwrap().file_name().unwrap(), "photo (2).jpg");
        assert_eq!(fs::read(d.join("photo.jpg")).unwrap(), b"abcdef");
        assert!(receive_file(&mut &b"cd"[..], b"", 2, &d, "x", &|_| false).is_err());
        assert_eq!(fs::read_dir(&d).unwrap().count(), 2);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn names_are_decoded_once_and_stay_in_the_folder() {
        let name = query_param("x=1&name=C%2B%2B%20100%2525.pdf", "name").unwrap();
        assert_eq!(sanitize_filename(&name), "C++ 100%25.pdf");
        let evil = sanitize_filename("..\\..\\Windows/a.exe");
        assert!(!evil.contains(['\\', '/']) && !evil.contains(".."));
        assert_eq!(sanitize_filename("CON.txt"), "_CON.txt");
        assert_eq!(sanitize_filename("a:b?.txt. "), "a_b_.txt_");
        assert!(sanitize_filename(" \u{7}").starts_with("fichier_"));
        let long = sanitize_filename(&format!("{}.jpeg", "é".repeat(400)));
        assert!(long.ends_with("é.jpeg") && long.chars().count() == 155);
        assert_eq!(percent_encode("é a"), "%C3%A9%20a");
    }

    /// One exchange on this PC only.
    fn ask(port: u16, head: &str, body: &[u8]) -> String {
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        s.write_all(format!("{head}\r\nContent-Length: {}\r\n\r\n", body.len()).as_bytes()).unwrap();
        s.write_all(body).unwrap();
        let mut out = Vec::new();
        s.read_to_end(&mut out).unwrap();
        String::from_utf8_lossy(&out).to_string()
    }

    #[test]
    fn a_phone_connects_sends_and_receives() {
        let d = tmp();
        let shared = d.join("été.txt");
        fs::write(&shared, b"contenu").unwrap();
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        l.set_nonblocking(true).unwrap();
        let running = Arc::new(AtomicBool::new(true));
        {
            let mut st = lock_state();
            st.inbox_dir = d.clone();
            st.pin = "123456".into();
        }
        set_shared_files(vec![shared.to_string_lossy().to_string(), "absent".into()]);
        let flag = running.clone();
        thread::spawn(move || serve(l, flag));

        assert!(ask(port, "GET / HTTP/1.1", b"").contains("Toolityy Drop") && !PAGE.contains("?pin="));
        for path in ["/api/state", "/download/1", "/api/state?pin=123456"] {
            assert!(ask(port, &format!("GET {path} HTTP/1.1"), b"").starts_with("HTTP/1.1 401"), "{path}");
        }
        assert!(ask(port, "POST /upload?name=a HTTP/1.1", b"x").starts_with("HTTP/1.1 401"));
        assert!(ask(port, "POST /api/login HTTP/1.1", b"000000").starts_with("HTTP/1.1 403"));
        let ok = ask(port, "POST /api/login HTTP/1.1", b"123456");
        let cookie = ok.split("tdrop=").nth(1).unwrap().split(';').next().unwrap().to_string();
        let with = |first: &str, body: &[u8]| ask(port, &format!("{first} HTTP/1.1\r\nCookie: a=b; tdrop={cookie}"), body);

        let state = with("GET /api/state", b"");
        assert!(state.contains("été.txt") && !state.contains("toolityy_drop_"), "no folder of the PC");
        assert!(with("GET /download/1", b"").ends_with("contenu"));
        assert!(with("POST /upload?name=vide.txt", b"").contains("\"ok\":true"));
        assert!(with("POST /upload?name=grand.bin", &vec![7u8; 700_000]).contains("\"size\":700000"));
        assert_eq!(fs::read(d.join("grand.bin")).unwrap(), vec![7u8; 700_000]);
        let full = with(&format!("GET /api/room?size={}", u64::MAX / 2), b"");
        assert!(full.starts_with("HTTP/1.1 507") && full.contains("Pas assez de place"));
        assert!(with("POST /api/note", "é".as_bytes()).contains("ok"));
        assert_eq!(get_status().shared_note, "é");

        // Limited tries, then a new code for everybody.
        for _ in 0..DEVICE_TRIES {
            ask(port, "POST /api/login HTTP/1.1", b"111111");
        }
        assert!(ask(port, "POST /api/login HTTP/1.1", b"123456").contains("Attendez"));
        assert!(with("GET /api/state", b"").starts_with("HTTP/1.1 200"), "a known phone goes on");
        let mut st = lock_state();
        for i in 0..ALL_TRIES as u8 {
            let _ = login(&mut st, IpAddr::from([10, 0, 0, i]), "x");
        }
        assert_ne!(st.pin, "123456");
        drop(st);
        running.store(false, Ordering::Relaxed);
        let _ = fs::remove_dir_all(&d);
    }
}
