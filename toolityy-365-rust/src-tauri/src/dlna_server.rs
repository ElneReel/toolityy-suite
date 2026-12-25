//! Shares folders of films, music and photos on the local network: a web page, a playlist, and the
//! DLNA protocol of televisions. Listens only while the user has turned it on.

use crate::media_server;
use crate::quick_drop::percent_encode;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::{IpAddr, Ipv4Addr, Shutdown, SocketAddr, SocketAddrV4, TcpListener, TcpStream, UdpSocket};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

/// Files shared at most: beyond, the user is told.
const MAX_ITEMS: usize = 50_000;
const PAGE: &str = include_str!("dlna_page.html");
const DEFAULT_NAME: &str = "Toolityy Media Server";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanServerStatus {
    pub running: bool,
    pub port: u16,
    pub local_ip: String,
    pub web_url: String,
    pub m3u_url: String,
    pub dlna_name: String,
    pub folders: Vec<String>,
    pub item_count: usize,
    pub video_count: usize,
    pub audio_count: usize,
    pub photo_count: usize,
    /// Some files are left out: there are too many.
    pub truncated: bool,
    /// Shared folders that cannot be read now.
    pub missing: Vec<String>,
    /// Detection by televisions: "on", "off", or "busy" when another program holds its port.
    pub discovery: String,
    pub code_on: bool,
}

// ----------------------------------------------------------------- library

/// A folder or a file, as the devices see it.
#[derive(Debug)]
struct Node {
    /// Made from the path and a secret: it stays the same, says nothing and cannot be guessed.
    id: String,
    parent: usize,
    name: String,
    /// Real place, never sent.
    path: PathBuf,
    /// Empty for a folder.
    kind: &'static str,
    ext: String,
    size: u64,
    children: Vec<usize>,
}

#[derive(Debug, Default)]
struct Library {
    /// The first one is the root.
    nodes: Vec<Node>,
    by_id: HashMap<String, usize>,
    items: usize,
    truncated: bool,
    missing: Vec<String>,
}

fn classify_ext(ext: &str) -> Option<&'static str> {
    match ext {
        "mp4" | "mkv" | "webm" | "avi" | "mov" | "m4v" | "wmv" | "flv" | "ts" | "m2ts" | "mpg" | "mpeg" | "ogv" => Some("video"),
        "mp3" | "flac" | "wav" | "ogg" | "m4a" | "aac" | "opus" | "wma" => Some("audio"),
        "jpg" | "jpeg" | "png" | "webp" | "gif" | "bmp" => Some("photo"),
        _ => None,
    }
}

fn mime_for(ext: &str) -> &'static str {
    match ext {
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "avi" => "video/x-msvideo",
        "mov" => "video/quicktime",
        "wmv" => "video/x-ms-wmv",
        "flv" => "video/x-flv",
        "ogv" => "video/ogg",
        "ts" | "m2ts" => "video/mp2t",
        "mpg" | "mpeg" => "video/mpeg",
        "mp3" => "audio/mpeg",
        "flac" => "audio/flac",
        "wav" => "audio/wav",
        "ogg" | "opus" => "audio/ogg",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "wma" => "audio/x-ms-wma",
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        _ => "application/octet-stream",
    }
}

fn secret_id(secret: &str, text: &str) -> String {
    hex::encode(&Sha256::digest(format!("{secret}\0{text}"))[..12])
}

impl Library {
    fn scan(folders: &[String], secret: &str, max: usize) -> Library {
        let mut lib = Library::default();
        lib.add(0, "", PathBuf::new(), "", 0, "0".into());
        for f in folders {
            let p = Path::new(f);
            if fs::read_dir(p).is_err() {
                lib.missing.push(f.clone());
                continue;
            }
            let base = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| f.trim_end_matches(['\\', '/']).to_string());
            let taken = |l: &Library, n: &str| l.nodes[0].children.iter().any(|c| l.nodes[*c].name == n);
            let name = (1..).map(|i| if i == 1 { base.clone() } else { format!("{base} ({i})") }).find(|n| !taken(&lib, n)).unwrap_or_default();
            lib.folder(0, p, &name, secret, max, 0);
        }
        lib
    }

    fn add(&mut self, parent: usize, name: &str, path: PathBuf, kind: &'static str, size: u64, id: String) -> usize {
        let at = self.nodes.len();
        let ext = path.extension().unwrap_or_default().to_string_lossy().to_ascii_lowercase();
        self.by_id.insert(id.clone(), at);
        self.nodes.push(Node { id, parent, name: name.into(), path, kind, ext, size, children: Vec::new() });
        if at > 0 {
            self.nodes[parent].children.push(at);
        }
        at
    }

    /// Adds a folder, unless it holds nothing to share.
    fn folder(&mut self, parent: usize, dir: &Path, name: &str, secret: &str, max: usize, depth: usize) {
        let id = secret_id(secret, &dir.to_string_lossy());
        // Same folder twice, or endless nesting.
        if self.by_id.contains_key(&id) || depth > 40 {
            return;
        }
        let Ok(list) = fs::read_dir(dir) else { return };
        let mut entries: Vec<_> = list.flatten().filter_map(|e| Some((e.file_type().ok()?, e.file_name().to_string_lossy().to_string(), e))).collect();
        entries.sort_by_cached_key(|(t, n, _)| (!t.is_dir(), n.to_lowercase()));
        let at = self.add(parent, name, dir.into(), "", 0, id);
        for (t, name, e) in entries {
            if t.is_dir() {
                self.folder(at, &e.path(), &name, secret, max, depth + 1);
            } else if let Some(kind) = classify_ext(&e.path().extension().unwrap_or_default().to_string_lossy().to_ascii_lowercase()) {
                // Links to files are followed, links to folders are not: they can loop.
                let Some(m) = e.path().metadata().ok().filter(|m| m.is_file()) else { continue };
                if self.items >= max {
                    self.truncated = true;
                    break;
                }
                let id = secret_id(secret, &e.path().to_string_lossy());
                if !self.by_id.contains_key(&id) {
                    self.items += 1;
                    self.add(at, &name, e.path(), kind, m.len(), id);
                }
            }
        }
        if self.nodes[at].children.is_empty() && depth > 0 {
            // It is still the last one.
            self.nodes[parent].children.pop();
            if let Some(n) = self.nodes.pop() {
                self.by_id.remove(&n.id);
            }
        }
    }

    fn files(&self) -> impl Iterator<Item = &Node> {
        self.nodes.iter().filter(|n| !n.kind.is_empty())
    }

    fn file(&self, id: &str) -> Option<&Node> {
        self.by_id.get(id).map(|i| &self.nodes[*i]).filter(|n| !n.kind.is_empty())
    }

    /// "Films / Action"
    fn place(&self, n: &Node) -> String {
        let (mut parts, mut at) = (Vec::new(), n.parent);
        while at != 0 {
            parts.push(self.nodes[at].name.as_str());
            at = self.nodes[at].parent;
        }
        parts.reverse();
        parts.join(" / ")
    }
}

// ------------------------------------------------------------------- state

/// Identity of this PC for the televisions, and the secret of its addresses.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Device {
    uuid: String,
    secret: String,
}

impl Device {
    fn new() -> Device {
        let mut b = rand::random::<[u8; 16]>();
        b[6] = b[6] & 0x0F | 0x40;
        b[8] = b[8] & 0x3F | 0x80;
        let h = hex::encode(b);
        Device { uuid: format!("{}-{}-{}-{}-{}", &h[..8], &h[8..12], &h[12..16], &h[16..20], &h[20..]), secret: hex::encode(rand::random::<[u8; 16]>()) }
    }

    /// The same one each time, so that a television recognises this PC.
    fn load() -> Device {
        const KEY: &str = "lan_media_device";
        serde_json::from_value(crate::store::read_store(KEY, serde_json::Value::Null)).unwrap_or_else(|_| {
            let d = Device::new();
            let _ = crate::store::write_store(KEY, &serde_json::json!(d));
            d
        })
    }
}

struct ServerState {
    running: Arc<AtomicBool>,
    /// Detection by televisions, apart from the rest.
    ssdp: Arc<AtomicBool>,
    discovery: &'static str,
    port: u16,
    name: String,
    code: String,
    tv: bool,
    folders: Vec<String>,
    library: Arc<Library>,
    /// Tells the televisions that the content changed.
    update: u32,
    device: Device,
    tries: HashMap<IpAddr, (u32, Instant)>,
}

static LAN_STATE: OnceLock<Mutex<ServerState>> = OnceLock::new();

/// The lock survives a panic: this server reads what the network sends, and one bad
/// request must not stop it for good.
fn lock_state() -> std::sync::MutexGuard<'static, ServerState> {
    LAN_STATE
        .get_or_init(|| {
            Mutex::new(ServerState {
                running: Default::default(),
                ssdp: Default::default(),
                discovery: "off",
                port: 8096,
                name: DEFAULT_NAME.into(),
                code: String::new(),
                tv: true,
                folders: vec![],
                library: Arc::new(Library::scan(&[], "", 0)),
                update: 1,
                device: Device::load(),
                tries: HashMap::new(),
            })
        })
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

/// Address of this PC on its network. Nothing is sent.
pub fn detect_local_ipv4() -> String {
    UdpSocket::bind("0.0.0.0:0")
        .and_then(|s| s.connect("8.8.8.8:80").and_then(|_| s.local_addr()))
        .map(|a| a.ip().to_string())
        .unwrap_or_else(|_| "127.0.0.1".into())
}

impl ServerState {
    /// Proof that the code was given; changes with it.
    fn token(&self) -> String {
        secret_id(&self.device.secret, &format!("code {}", self.code))
    }

    /// With a code, the playlist has an address that cannot be guessed: players cannot type a code.
    fn playlist(&self) -> String {
        if self.code.is_empty() { "/playlist.m3u".into() } else { format!("/playlist-{}.m3u", secret_id(&self.device.secret, &format!("liste {}", self.code))) }
    }

    fn status(&self) -> LanServerStatus {
        let ip = detect_local_ipv4();
        let count = |k: &str| self.library.files().filter(|n| n.kind == k).count();
        LanServerStatus {
            running: self.running.load(Ordering::Relaxed),
            port: self.port,
            web_url: format!("http://{}:{}/", ip, self.port),
            m3u_url: format!("http://{}:{}{}", ip, self.port, self.playlist()),
            local_ip: ip,
            dlna_name: self.name.clone(),
            folders: self.folders.clone(),
            item_count: self.library.items,
            video_count: count("video"),
            audio_count: count("audio"),
            photo_count: count("photo"),
            truncated: self.library.truncated,
            missing: self.library.missing.clone(),
            discovery: self.discovery.into(),
            code_on: !self.code.is_empty(),
        }
    }
}

pub fn get_status() -> LanServerStatus {
    lock_state().status()
}

/// Starts the server, or applies the changes to the one that runs.
pub fn start_server(folders: Vec<String>, port: u16, name: String, code: String, tv: bool) -> Result<LanServerStatus, String> {
    let secret = lock_state().device.secret.clone();
    let library = Arc::new(Library::scan(&folders, &secret, MAX_ITEMS));
    let mut st = lock_state();
    st.folders = folders;
    st.library = library;
    st.update = st.update.wrapping_add(1);
    st.name = if name.trim().is_empty() { DEFAULT_NAME.into() } else { name.trim().chars().take(60).collect() };
    st.code = code.trim().to_string();
    st.tv = tv;
    if !st.running.load(Ordering::Relaxed) {
        let use_port = if port == 0 { 8096 } else { port };
        let listener = TcpListener::bind(("0.0.0.0", use_port))
            .or_else(|_| TcpListener::bind(("0.0.0.0", 0)))
            .map_err(|e| format!("Impossible de démarrer le serveur réseau : {}", e))?;
        listener.set_nonblocking(true).map_err(|e| e.to_string())?;
        st.port = listener.local_addr().map(|a| a.port()).unwrap_or(use_port);
        st.running = Arc::new(AtomicBool::new(true));
        let running = st.running.clone();
        thread::spawn(move || serve(listener, running));
    }
    if tv && !st.ssdp.load(Ordering::Relaxed) {
        st.discovery = match ssdp_socket(1900) {
            Ok(sock) => {
                st.ssdp = Arc::new(AtomicBool::new(true));
                let (on, uuid, port) = (st.ssdp.clone(), st.device.uuid.clone(), st.port);
                thread::spawn(move || ssdp_run(sock, on, uuid, port));
                "on"
            }
            Err(_) => "busy",
        };
    } else if !tv {
        leave_network(&mut st);
    }
    Ok(st.status())
}

pub fn stop_server() -> LanServerStatus {
    let mut st = lock_state();
    st.running.store(false, Ordering::Relaxed);
    leave_network(&mut st);
    // Films being played stop too.
    for (_, s) in connections().drain() {
        let _ = s.shutdown(Shutdown::Both);
    }
    st.status()
}

/// Called when the program closes.
pub fn shutdown() {
    if LAN_STATE.get().is_some() {
        stop_server();
    }
}

// -------------------------------------------------------------------- HTTP

fn connections() -> std::sync::MutexGuard<'static, HashMap<u64, TcpStream>> {
    static ALL: OnceLock<Mutex<HashMap<u64, TcpStream>>> = OnceLock::new();
    ALL.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}

fn serve(listener: TcpListener, running: Arc<AtomicBool>) {
    while running.load(Ordering::Relaxed) {
        let Ok((stream, _)) = listener.accept() else {
            thread::sleep(Duration::from_millis(60));
            continue;
        };
        let id = rand::random::<u64>();
        {
            let mut all = connections();
            // Windows gives the mode of the listener to the connection.
            let (Ok(copy), Ok(())) = (stream.try_clone(), stream.set_nonblocking(false)) else { continue };
            if all.len() >= 100 {
                continue;
            }
            all.insert(id, copy);
        }
        thread::spawn(move || {
            struct Leave(u64);
            impl Drop for Leave {
                fn drop(&mut self) {
                    connections().remove(&self.0);
                }
            }
            let _leave = Leave(id);
            handle(stream);
        });
    }
}

#[derive(Default)]
struct Request {
    method: String,
    path: String,
    headers: Vec<(String, String)>,
    body: String,
}

impl Request {
    fn header(&self, name: &str) -> &str {
        self.headers.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str()).unwrap_or("")
    }

    fn read(stream: &mut TcpStream) -> Option<Request> {
        let (mut buf, mut tmp) = (Vec::new(), [0u8; 4096]);
        let end = loop {
            if buf.len() > 64 * 1024 {
                return None;
            }
            let n = stream.read(&mut tmp).ok().filter(|n| *n > 0)?;
            buf.extend_from_slice(&tmp[..n]);
            if let Some(p) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                break p + 4;
            }
        };
        let head = String::from_utf8_lossy(&buf[..end]).to_string();
        let mut lines = head.lines();
        let mut first = lines.next()?.split_whitespace();
        let mut r = Request { method: first.next()?.into(), path: first.next()?.split('?').next()?.into(), ..Default::default() };
        r.headers = lines.filter_map(|l| l.split_once(':')).map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_string())).collect();
        let len = r.header("content-length").parse::<usize>().unwrap_or(0);
        if len > 256 * 1024 {
            return None;
        }
        let mut body = buf[end..].to_vec();
        if body.len() < len {
            stream.take((len - body.len()) as u64).read_to_end(&mut body).ok()?;
        }
        r.body = String::from_utf8_lossy(&body).to_string();
        Some(r)
    }

    /// A web site could aim its own name at this PC to read the page through the browser of the user.
    fn host_is_local(&self) -> bool {
        let h = self.header("host");
        let name = h.rsplit_once(':').map(|x| x.0).unwrap_or(h).to_ascii_lowercase();
        name.parse::<Ipv4Addr>().is_ok() || !name.contains('.') || [".local", ".lan", ".home"].iter().any(|e| name.ends_with(e))
    }
}

fn send(stream: &mut TcpStream, status: &str, kind: &str, extra: &str, body: &[u8]) {
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {kind}; charset=utf-8\r\nContent-Length: {}\r\n{extra}Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nX-Frame-Options: DENY\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'self' 'unsafe-inline'\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(head.as_bytes()).and_then(|_| stream.write_all(body)).and_then(|_| stream.flush());
}

fn handle(mut stream: TcpStream) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let Some(r) = Request::read(&mut stream) else { return };
    let s = &mut stream;
    // The address by which the device reached this PC: right even with several network cards.
    let Ok(here) = s.local_addr() else { return };
    let base = format!("http://{here}");
    let (lib, name, uuid, update, tv, playlist, token, open) = {
        let st = lock_state();
        let token = st.token();
        let open = st.code.is_empty() || r.header("cookie").split(';').any(|c| c.trim().strip_prefix("tmedia=") == Some(token.as_str()));
        (st.library.clone(), st.name.clone(), st.device.uuid.clone(), st.update, st.tv, st.playlist(), token, open)
    };
    let head = r.method == "HEAD";
    match r.path.as_str() {
        "/" => send(s, "200 OK", "text/html", "", PAGE.as_bytes()),
        "/login" if r.method == "POST" => match try_code(s.peer_addr().map(|a| a.ip()).ok(), r.body.trim()) {
            Ok(()) => send(s, "200 OK", "text/plain", &format!("Set-Cookie: tmedia={token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000\r\n"), b"ok"),
            Err(why) => send(s, "403 Forbidden", "text/plain", "", why.as_bytes()),
        },
        "/api/library" if !r.host_is_local() => send(s, "403 Forbidden", "text/plain", "", b""),
        "/api/library" if !open => send(s, "401 Unauthorized", "text/plain", "", b""),
        "/api/library" => {
            let items: Vec<_> = lib.files().map(|n| serde_json::json!({ "id": n.id, "name": n.name, "kind": n.kind, "size": n.size, "folder": lib.place(n) })).collect();
            let v = serde_json::json!({ "name": name, "items": items, "playlist": playlist, "compat": media_server::find_ffmpeg().is_some() });
            send(s, "200 OK", "application/json", "", v.to_string().as_bytes());
        }
        p if p == playlist => {
            let mut m3u = String::from("#EXTM3U\n");
            for n in lib.files().filter(|n| n.kind != "photo") {
                m3u.push_str(&format!("#EXTINF:-1,{}\n{base}/media/{}\n", n.name.replace(['\r', '\n'], " "), n.id));
            }
            send(s, "200 OK", "audio/x-mpegurl", "", m3u.as_bytes());
        }
        "/dlna/device.xml" if tv => send(s, "200 OK", "text/xml", "", device_xml(&name, &uuid).as_bytes()),
        "/dlna/cds.xml" if tv => send(s, "200 OK", "text/xml", "", scpd(CDS).as_bytes()),
        "/dlna/cm.xml" if tv => send(s, "200 OK", "text/xml", "", scpd(CM).as_bytes()),
        "/dlna/control" if tv && r.method == "POST" => match soap(&lib, r.header("soapaction"), &r.body, &base, update, &name) {
            Ok(xml) => send(s, "200 OK", "text/xml", "EXT:\r\n", xml.as_bytes()),
            Err((code, text)) => send(s, "500 Internal Server Error", "text/xml", "EXT:\r\n", fault(code, text).as_bytes()),
        },
        p => {
            if let Some(n) = p.strip_prefix("/media/").and_then(|id| lib.file(id)) {
                stream_file(s, n, r.header("range"), head);
            } else if let Some(n) = p.strip_prefix("/transcode/").and_then(|id| lib.file(id)).filter(|n| n.kind != "photo") {
                transcode(s, n);
            } else {
                send(s, "404 Not Found", "text/plain", "", b"Introuvable");
            }
        }
    }
}

fn try_code(ip: Option<IpAddr>, code: &str) -> Result<(), &'static str> {
    let ip = ip.ok_or("Adresse inconnue.")?;
    let mut st = lock_state();
    let (fails, last) = st.tries.get(&ip).copied().unwrap_or((0, Instant::now()));
    let fails = if last.elapsed() > Duration::from_secs(30) { 0 } else { fails };
    if fails >= 5 {
        return Err("Trop d’essais. Attendez 30 secondes.");
    }
    if code == st.code {
        st.tries.remove(&ip);
        return Ok(());
    }
    st.tries.insert(ip, (fails + 1, Instant::now()));
    Err("Code incorrect.")
}

/// First and last byte asked, None for the whole file, Err when outside the file.
fn parse_range(h: &str, total: u64) -> Result<Option<(u64, u64)>, ()> {
    let Some((a, b)) = h.strip_prefix("bytes=").and_then(|s| s.split(',').next()).and_then(|s| s.split_once('-')) else { return Ok(None) };
    let (a, b) = (a.trim().parse::<u64>().ok(), b.trim().parse::<u64>().ok());
    let last = total.checked_sub(1).ok_or(())?;
    match (a, b) {
        (Some(a), _) if a > last => Err(()),
        (Some(a), Some(b)) if b < a => Ok(None),
        (Some(a), b) => Ok(Some((a, b.unwrap_or(last).min(last)))),
        (None, Some(0)) => Err(()),
        (None, Some(n)) => Ok(Some((total.saturating_sub(n), last))),
        (None, None) => Ok(None),
    }
}

/// Seeking is possible, the file is sent as it is.
const FEATURES: &str = "DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000";

fn stream_file(stream: &mut TcpStream, n: &Node, range: &str, head: bool) {
    let Ok((mut file, total)) = File::open(&n.path).and_then(|f| f.metadata().map(|m| (f, m.len()))) else { return send(stream, "404 Not Found", "text/plain", "", b"Introuvable") };
    let (status, start, len, extra) = match parse_range(range, total) {
        Err(()) => return send(stream, "416 Range Not Satisfiable", "text/plain", &format!("Content-Range: bytes */{total}\r\n"), b""),
        Ok(None) => ("200 OK", 0, total, String::new()),
        Ok(Some((a, b))) => ("206 Partial Content", a, b - a + 1, format!("Content-Range: bytes {a}-{b}/{total}\r\n")),
    };
    let mode = if n.kind == "photo" { "Interactive" } else { "Streaming" };
    let hdr = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {}\r\nContent-Length: {len}\r\n{extra}Accept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nX-Content-Type-Options: nosniff\r\nContent-Disposition: inline; filename*=UTF-8''{}\r\ntransferMode.dlna.org: {mode}\r\ncontentFeatures.dlna.org: {FEATURES}\r\nConnection: close\r\n\r\n",
        mime_for(&n.ext),
        percent_encode(&n.name)
    );
    if stream.write_all(hdr.as_bytes()).is_ok() && !head && file.seek(SeekFrom::Start(start)).is_ok() {
        let _ = std::io::copy(&mut std::io::BufReader::with_capacity(256 * 1024, file.take(len)), stream);
    }
}

/// Converts on the fly for browsers that cannot read the file.
fn transcode(stream: &mut TcpStream, n: &Node) {
    static BUSY: AtomicUsize = AtomicUsize::new(0);
    let Some(ffmpeg) = media_server::find_ffmpeg() else { return send(stream, "404 Not Found", "text/plain", "", b"Introuvable") };
    if BUSY.fetch_add(1, Ordering::Relaxed) >= 3 {
        BUSY.fetch_sub(1, Ordering::Relaxed);
        return send(stream, "503 Service Unavailable", "text/plain", "", "Trop de conversions en même temps.".as_bytes());
    }
    let mut cmd = std::process::Command::new(ffmpeg);
    #[cfg(target_os = "windows")]
    std::os::windows::process::CommandExt::creation_flags(&mut cmd, 0x0800_0000);
    cmd.args(["-hide_banner", "-loglevel", "error", "-i"]).arg(&n.path).args([
        "-map", "0:v:0?", "-map", "0:a:0?", "-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency", "-crf", "23", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "192k", "-ac", "2", "-f", "mp4", "-movflags", "frag_keyframe+empty_moov+default_base_moof", "pipe:1",
    ]);
    cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null());
    if let Ok(mut child) = cmd.spawn() {
        let head = "HTTP/1.1 200 OK\r\nContent-Type: video/mp4\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n";
        if let (Ok(()), Some(mut out)) = (stream.write_all(head.as_bytes()), child.stdout.take()) {
            let mut buf = [0u8; 32768];
            while let Ok(r) = out.read(&mut buf) {
                let sent = stream.write_all(format!("{r:X}\r\n").as_bytes()).and_then(|_| stream.write_all(&buf[..r])).and_then(|_| stream.write_all(b"\r\n"));
                if r == 0 || sent.is_err() {
                    break;
                }
            }
        }
        let _ = child.kill();
        let _ = child.wait();
    }
    BUSY.fetch_sub(1, Ordering::Relaxed);
}

// -------------------------------------------------------------------- DLNA

fn xml_esc(s: &str) -> String {
    let s: String = s.chars().filter(|c| *c >= ' ').collect();
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&apos;")
}

fn device_xml(name: &str, uuid: &str) -> String {
    let service = |kind: &str, file: &str| {
        format!("<service><serviceType>urn:schemas-upnp-org:service:{kind}:1</serviceType><serviceId>urn:upnp-org:serviceId:{kind}</serviceId><SCPDURL>/dlna/{file}.xml</SCPDURL><controlURL>/dlna/control</controlURL><eventSubURL></eventSubURL></service>")
    };
    format!(
        r#"<?xml version="1.0" encoding="utf-8"?>
<root xmlns="urn:schemas-upnp-org:device-1-0"><specVersion><major>1</major><minor>0</minor></specVersion><device><deviceType>urn:schemas-upnp-org:device:MediaServer:1</deviceType><friendlyName>{}</friendlyName><manufacturer>Toolityy</manufacturer><modelName>Toolityy Suite Media Server</modelName><UDN>uuid:{uuid}</UDN><dlna:X_DLNADOC xmlns:dlna="urn:schemas-dlna-org:device-1-0">DMS-1.50</dlna:X_DLNADOC><serviceList>{}{}</serviceList></device></root>"#,
        xml_esc(name),
        service("ContentDirectory", "cds"),
        service("ConnectionManager", "cm")
    )
}

/// Actions of a service: name, then its arguments ("+" goes in, "-" comes out).
type Actions = &'static [(&'static str, &'static [&'static str])];
const CDS: Actions = &[
    ("Browse", &["+ObjectID", "+BrowseFlag", "+Filter", "+StartingIndex", "+RequestedCount", "+SortCriteria", "-Result", "-NumberReturned", "-TotalMatches", "-UpdateID"]),
    ("GetSearchCapabilities", &["-SearchCaps"]),
    ("GetSortCapabilities", &["-SortCaps"]),
    ("GetSystemUpdateID", &["-Id"]),
];
const CM: Actions = &[("GetProtocolInfo", &["-Source", "-Sink"]), ("GetCurrentConnectionIDs", &["-ConnectionIDs"])];

fn scpd(actions: Actions) -> String {
    let (mut list, mut vars) = (String::new(), std::collections::BTreeSet::new());
    for (name, args) in actions {
        list.push_str(&format!("<action><name>{name}</name><argumentList>"));
        for a in *args {
            let (way, a) = (if a.starts_with('+') { "in" } else { "out" }, &a[1..]);
            vars.insert(a);
            list.push_str(&format!("<argument><name>{a}</name><direction>{way}</direction><relatedStateVariable>A_ARG_TYPE_{a}</relatedStateVariable></argument>"));
        }
        list.push_str("</argumentList></action>");
    }
    let number = ["StartingIndex", "RequestedCount", "NumberReturned", "TotalMatches", "UpdateID", "Id"];
    let vars: String = vars.iter().map(|v| format!("<stateVariable sendEvents=\"no\"><name>A_ARG_TYPE_{v}</name><dataType>{}</dataType></stateVariable>", if number.contains(v) { "ui4" } else { "string" })).collect();
    format!("<?xml version=\"1.0\" encoding=\"utf-8\"?>\n<scpd xmlns=\"urn:schemas-upnp-org:service-1-0\"><specVersion><major>1</major><minor>0</minor></specVersion><actionList>{list}</actionList><serviceStateTable>{vars}</serviceStateTable></scpd>")
}

/// Text of an argument, whatever its attributes.
fn argument(body: &str, name: &str) -> Option<String> {
    let open = body.match_indices(&format!("<{name}")).find(|(i, m)| body[i + m.len()..].starts_with(['>', ' ', '/', '\t', '\r', '\n']))?.0;
    let start = open + body[open..].find('>')? + 1;
    if body[..start].ends_with("/>") {
        return Some(String::new());
    }
    let end = start + body[start..].find("</")?;
    Some(body[start..end].trim().replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&"))
}

fn didl(lib: &Library, n: &Node, at: usize, base: &str, name: &str) -> String {
    let parent = if at == 0 { "-1" } else { &lib.nodes[n.parent].id };
    let title = xml_esc(if at == 0 { name } else { &n.name });
    if n.kind.is_empty() {
        return format!(r#"<container id="{}" parentID="{parent}" restricted="1" searchable="0" childCount="{}"><dc:title>{title}</dc:title><upnp:class>object.container.storageFolder</upnp:class></container>"#, n.id, n.children.len());
    }
    let class = match n.kind {
        "video" => "object.item.videoItem",
        "audio" => "object.item.audioItem.musicTrack",
        _ => "object.item.imageItem.photo",
    };
    format!(
        r#"<item id="{}" parentID="{parent}" restricted="1"><dc:title>{title}</dc:title><upnp:class>{class}</upnp:class><res size="{}" protocolInfo="http-get:*:{}:{FEATURES}">{base}/media/{}</res></item>"#,
        n.id, n.size, mime_for(&n.ext), n.id
    )
}

fn soap(lib: &Library, action: &str, body: &str, base: &str, update: u32, name: &str) -> Result<String, (u32, &'static str)> {
    let action = action.trim_matches('"').rsplit('#').next().unwrap_or("");
    let (service, out) = match action {
        "Browse" => {
            let get = |n: &str| argument(body, n).ok_or((402, "Invalid Args"));
            // Old televisions name it otherwise.
            let id = argument(body, "ObjectID").or_else(|| argument(body, "ContainerID")).ok_or((402, "Invalid Args"))?;
            let at = *lib.by_id.get(&id).ok_or((701, "No such object"))?;
            let node = &lib.nodes[at];
            let (page, total): (Vec<usize>, usize) = match get("BrowseFlag")?.as_str() {
                "BrowseMetadata" => (vec![at], 1),
                "BrowseDirectChildren" => {
                    let number = |n: &str| argument(body, n).filter(|v| !v.is_empty()).map_or(Ok(0), |v| v.parse::<usize>().map_err(|_| (402, "Invalid Args")));
                    let (start, count) = (number("StartingIndex")?, number("RequestedCount")?);
                    // 0 means all; a page never grows beyond what a television can hold.
                    let count = if count == 0 { 1000 } else { count.min(1000) };
                    (node.children.iter().skip(start).take(count).copied().collect(), node.children.len())
                }
                _ => return Err((402, "Invalid Args")),
            };
            let list: String = page.iter().map(|i| didl(lib, &lib.nodes[*i], *i, base, name)).collect();
            let list = format!(r#"<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">{list}</DIDL-Lite>"#);
            ("ContentDirectory", format!("<Result>{}</Result><NumberReturned>{}</NumberReturned><TotalMatches>{total}</TotalMatches><UpdateID>{update}</UpdateID>", xml_esc(&list), page.len()))
        }
        "GetSearchCapabilities" => ("ContentDirectory", "<SearchCaps></SearchCaps>".into()),
        "GetSortCapabilities" => ("ContentDirectory", "<SortCaps></SortCaps>".into()),
        "GetSystemUpdateID" => ("ContentDirectory", format!("<Id>{update}</Id>")),
        "GetProtocolInfo" => {
            let kinds: std::collections::BTreeSet<String> = lib.files().map(|n| format!("http-get:*:{}:*", mime_for(&n.ext))).collect();
            ("ConnectionManager", format!("<Source>{}</Source><Sink></Sink>", kinds.into_iter().collect::<Vec<_>>().join(",")))
        }
        "GetCurrentConnectionIDs" => ("ConnectionManager", "<ConnectionIDs>0</ConnectionIDs>".into()),
        _ => return Err((401, "Invalid Action")),
    };
    Ok(envelope(&format!(r#"<u:{action}Response xmlns:u="urn:schemas-upnp-org:service:{service}:1">{out}</u:{action}Response>"#)))
}

fn envelope(body: &str) -> String {
    format!("<?xml version=\"1.0\" encoding=\"utf-8\"?>\n<s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\" s:encodingStyle=\"http://schemas.xmlsoap.org/soap/encoding/\"><s:Body>{body}</s:Body></s:Envelope>")
}

fn fault(code: u32, text: &str) -> String {
    envelope(&format!("<s:Fault><faultcode>s:Client</faultcode><faultstring>UPnPError</faultstring><detail><UPnPError xmlns=\"urn:schemas-upnp-org:control-1-0\"><errorCode>{code}</errorCode><errorDescription>{text}</errorDescription></UPnPError></detail></s:Fault>"))
}

// ------------------------------------------------- detection by televisions

const GROUP: Ipv4Addr = Ipv4Addr::new(239, 255, 255, 250);

/// What this server says it is: (target, full name).
fn targets(uuid: &str) -> Vec<(String, String)> {
    let mut out = vec![(format!("uuid:{uuid}"), format!("uuid:{uuid}"))];
    for t in ["upnp:rootdevice", "urn:schemas-upnp-org:device:MediaServer:1", "urn:schemas-upnp-org:service:ContentDirectory:1", "urn:schemas-upnp-org:service:ConnectionManager:1"] {
        out.push((t.into(), format!("uuid:{uuid}::{t}")));
    }
    out
}

fn announce(uuid: &str, ip: &str, port: u16, here: bool) -> Vec<String> {
    targets(uuid)
        .into_iter()
        .map(|(nt, usn)| {
            let more = if here { format!("CACHE-CONTROL: max-age=1800\r\nLOCATION: http://{ip}:{port}/dlna/device.xml\r\nSERVER: Windows/10 UPnP/1.0 Toolityy/1.0\r\n") } else { String::new() };
            format!("NOTIFY * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\n{more}NT: {nt}\r\nNTS: ssdp:{}\r\nUSN: {usn}\r\n\r\n", if here { "alive" } else { "byebye" })
        })
        .collect()
}

/// Answers to a search, none when it is not for this server.
fn answers(msg: &str, uuid: &str, ip: &str, port: u16) -> Vec<String> {
    let get = |name: &str| msg.lines().filter_map(|l| l.split_once(':')).find(|(k, _)| k.trim().eq_ignore_ascii_case(name)).map(|(_, v)| v.trim()).unwrap_or("");
    if !msg.starts_with("M-SEARCH") || !get("man").contains("ssdp:discover") {
        return Vec::new();
    }
    let st = get("st");
    targets(uuid)
        .into_iter()
        .filter(|(t, _)| st == "ssdp:all" || st == t)
        .map(|(t, usn)| format!("HTTP/1.1 200 OK\r\nCACHE-CONTROL: max-age=1800\r\nEXT:\r\nLOCATION: http://{ip}:{port}/dlna/device.xml\r\nSERVER: Windows/10 UPnP/1.0 Toolityy/1.0\r\nST: {t}\r\nUSN: {usn}\r\n\r\n"))
        .collect()
}

/// Windows and other programs also use this port: it has to be shared.
fn ssdp_socket(port: u16) -> std::io::Result<UdpSocket> {
    use socket2::{Domain, Protocol, Socket, Type};
    let s = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))?;
    s.set_reuse_address(true)?;
    s.bind(&SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, port)).into())?;
    s.set_read_timeout(Some(Duration::from_millis(800)))?;
    Ok(s.into())
}

/// Speaks to the whole network from the card that has this address.
fn say(ip: &str, messages: &[String]) {
    let Ok(addr) = ip.parse::<Ipv4Addr>() else { return };
    let Ok(s) = UdpSocket::bind((addr, 0)) else { return };
    let _ = s.set_multicast_ttl_v4(2);
    // UDP loses messages: everything is said twice.
    for m in messages.iter().chain(messages) {
        let _ = s.send_to(m.as_bytes(), (GROUP, 1900));
    }
}

fn ssdp_run(sock: UdpSocket, on: Arc<AtomicBool>, uuid: String, port: u16) {
    let (mut ip, mut looked, mut said) = (String::new(), None::<Instant>, None::<Instant>);
    let mut buf = [0u8; 2048];
    while on.load(Ordering::Relaxed) {
        if looked.is_none_or(|t| t.elapsed() > Duration::from_secs(20)) {
            looked = Some(Instant::now());
            // The PC may join another network while the server runs.
            let new = detect_local_ipv4();
            if new != ip {
                ip = new;
                said = None;
                if let Ok(a) = ip.parse::<Ipv4Addr>() {
                    let _ = sock.join_multicast_v4(&GROUP, &a);
                }
            }
        }
        if said.is_none_or(|t| t.elapsed() > Duration::from_secs(600)) {
            said = Some(Instant::now());
            say(&ip, &announce(&uuid, &ip, port, true));
        }
        if let Ok((n, SocketAddr::V4(from))) = sock.recv_from(&mut buf) {
            // Never an answer outside the local network.
            if from.ip().is_private() || from.ip().is_link_local() || from.ip().is_loopback() {
                for a in answers(&String::from_utf8_lossy(&buf[..n]), &uuid, &ip, port) {
                    let _ = sock.send_to(a.as_bytes(), from);
                }
            }
        }
    }
}

/// Tells the televisions that the server goes away.
fn leave_network(st: &mut ServerState) {
    if st.ssdp.swap(false, Ordering::Relaxed) {
        let ip = detect_local_ipv4();
        say(&ip, &announce(&st.device.uuid, &ip, st.port, false));
    }
    st.discovery = "off";
}

#[cfg(test)]
mod tests {
    use super::*;

    fn library() -> (PathBuf, Library) {
        let d = std::env::temp_dir().join(format!("toolityy_lan_{:016x}", rand::random::<u64>()));
        for f in ["Films/Action/a.mkv", "Films/z&'.mp4", "Films/notes.txt", "Films/vide/x.txt", "Photos/1/2/3/4/5/6/loin.jpg"] {
            let p = d.join(f);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, b"0123456789").unwrap();
        }
        let folders = ["Films", "Photos", "absent"].map(|f| d.join(f).to_string_lossy().to_string());
        let lib = Library::scan(&folders, "s", 100);
        (d, lib)
    }

    fn browse(lib: &Library, id: &str, flag: &str, start: usize, count: usize) -> Result<String, (u32, &'static str)> {
        let body = format!("<u:Browse><ObjectID dt:dt=\"string\">{id}</ObjectID><BrowseFlag>{flag}</BrowseFlag><Filter/><StartingIndex>{start}</StartingIndex><RequestedCount>{count}</RequestedCount></u:Browse>");
        soap(lib, "\"urn:schemas-upnp-org:service:ContentDirectory:1#Browse\"", &body, "http://1.2.3.4:5", 7, "Salon").map(|x| argument(&x, "Result").unwrap() + &x[x.find("</Result>").unwrap()..])
    }

    #[test]
    fn televisions_browse_folder_by_folder() {
        let (d, lib) = library();
        assert_eq!((lib.items, lib.missing.len(), lib.truncated), (3, 1, false));
        let root = browse(&lib, "0", "BrowseDirectChildren", 0, 0).unwrap();
        assert!(root.contains(">Films<") && root.contains(">Photos<") && root.contains("<TotalMatches>2<") && !root.contains("<item"));
        let films = secret_id("s", &d.join("Films").to_string_lossy());
        let all = browse(&lib, &films, "BrowseDirectChildren", 0, 0).unwrap();
        assert!(all.contains(">Action<") && all.contains("z&amp;&apos;.mp4") && !all.contains(">vide<") && all.contains("<NumberReturned>2<"));
        let second = browse(&lib, &films, "BrowseDirectChildren", 1, 1).unwrap();
        assert!(!second.contains(">Action<") && second.contains("<NumberReturned>1<") && second.contains("<TotalMatches>2<"));
        let meta = browse(&lib, &films, "BrowseMetadata", 0, 0).unwrap();
        assert!(meta.contains("parentID=\"0\"") && meta.contains("childCount=\"2\""));
        assert!(browse(&lib, "0", "BrowseMetadata", 0, 0).unwrap().contains("parentID=\"-1\""));
        assert_eq!(browse(&lib, "999", "BrowseMetadata", 0, 0).unwrap_err().0, 701);
        assert_eq!(soap(&lib, "x#Search", "", "", 1, "").unwrap_err().0, 401);
        // No folder of the PC in what is sent.
        assert!(![root, all, meta].iter().any(|x| x.contains("toolityy_lan_")));
        assert!(Library::scan(&[d.to_string_lossy().to_string()], "s", 1).truncated);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn searches_and_announcements() {
        let ask = |st: &str| answers(&format!("M-SEARCH * HTTP/1.1\r\nMAN: \"ssdp:discover\"\r\nST: {st}\r\n\r\n"), "u", "1.2.3.4", 5).len();
        assert_eq!((ask("ssdp:all"), ask("upnp:rootdevice"), ask("uuid:u"), ask("urn:schemas-upnp-org:device:MediaRenderer:1")), (5, 1, 1, 0));
        assert!(announce("u", "1.2.3.4", 5, true).iter().all(|m| m.contains("ssdp:alive") && m.contains("http://1.2.3.4:5/")));
        assert!(announce("u", "", 5, false).iter().all(|m| m.contains("ssdp:byebye") && !m.contains("LOCATION")));
        assert_eq!(Device::new().uuid.len(), 36);
    }

    #[test]
    fn ranges() {
        assert_eq!(parse_range("", 10), Ok(None));
        assert_eq!(parse_range("bytes=2-", 10), Ok(Some((2, 9))));
        assert_eq!(parse_range("bytes=2-400", 10), Ok(Some((2, 9))));
        assert_eq!(parse_range("bytes=-3", 10), Ok(Some((7, 9))));
        assert_eq!((parse_range("bytes=10-", 10), parse_range("bytes=0-", 0)), (Err(()), Err(())));
    }

    /// On this PC only: neither the announcements nor the port of the televisions are used.
    #[test]
    fn page_code_and_media() {
        let (d, lib) = library();
        let id = lib.files().next().unwrap().id.clone();
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        l.set_nonblocking(true).unwrap();
        {
            let mut st = lock_state();
            st.library = Arc::new(lib);
            st.code = "sésame".into();
        }
        let on = Arc::new(AtomicBool::new(true));
        let flag = on.clone();
        thread::spawn(move || serve(l, flag));
        let ask = |first: &str, more: &str, body: &str| {
            let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
            s.write_all(format!("{first} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{more}Content-Length: {}\r\n\r\n{body}", body.len()).as_bytes()).unwrap();
            let mut out = Vec::new();
            s.read_to_end(&mut out).unwrap();
            String::from_utf8_lossy(&out).to_string()
        };
        assert!(ask("GET /", "", "").contains("Lecteur réseau"));
        assert!(ask("GET /api/library", "", "").starts_with("HTTP/1.1 401") && ask("GET /playlist.m3u", "", "").starts_with("HTTP/1.1 404"));
        assert!(ask("POST /login", "", "non").starts_with("HTTP/1.1 403"));
        let ok = ask("POST /login", "", "sésame");
        let cookie = format!("Cookie: {}\r\n", ok.split("Set-Cookie: ").nth(1).unwrap().split(';').next().unwrap());
        let list = ask("GET /api/library", &cookie, "");
        assert!(list.contains("Films / Action") && !list.contains("toolityy_lan_"));
        let part = ask(&format!("GET /media/{id}"), "Range: bytes=3-5\r\n", "");
        assert!(part.starts_with("HTTP/1.1 206") && part.ends_with("\r\n\r\n345"));
        assert!(ask("GET /media/1", "", "").starts_with("HTTP/1.1 404"));
        assert!(ask("GET /dlna/device.xml", "", "").contains("ContentDirectory"));
        on.store(false, Ordering::Relaxed);
        let _ = fs::remove_dir_all(&d);
    }
}
