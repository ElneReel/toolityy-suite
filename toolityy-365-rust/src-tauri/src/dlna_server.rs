use crate::media_server;
use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::{Ipv4Addr, SocketAddrV4, TcpListener, TcpStream, UdpSocket};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LanMediaItem {
    pub id: usize,
    pub name: String,
    pub folder: String,
    pub path: String,
    pub kind: String, // "video" | "audio" | "photo"
    pub ext: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LanServerStatus {
    pub running: bool,
    pub port: u16,
    #[serde(rename = "localIp")]
    pub local_ip: String,
    #[serde(rename = "webUrl")]
    pub web_url: String,
    #[serde(rename = "m3uUrl")]
    pub m3u_url: String,
    #[serde(rename = "dlnaName")]
    pub dlna_name: String,
    pub folders: Vec<String>,
    #[serde(rename = "itemCount")]
    pub item_count: usize,
    #[serde(rename = "videoCount")]
    pub video_count: usize,
    #[serde(rename = "audioCount")]
    pub audio_count: usize,
    #[serde(rename = "photoCount")]
    pub photo_count: usize,
}

struct ServerState {
    running: Arc<AtomicBool>,
    port: u16,
    dlna_name: String,
    folders: Vec<String>,
    items: Vec<LanMediaItem>,
}

static LAN_STATE: OnceLock<Mutex<ServerState>> = OnceLock::new();

fn state_lock() -> &'static Mutex<ServerState> {
    LAN_STATE.get_or_init(|| {
        Mutex::new(ServerState {
            running: Arc::new(AtomicBool::new(false)),
            port: 8096,
            dlna_name: "Toolityy Media Server".into(),
            folders: vec![],
            items: vec![],
        })
    })
}

/// Poison-tolerant lock: this server parses untrusted LAN input, so if one
/// handler panics while holding the state, every later `.lock().unwrap()`
/// would panic on the poisoned mutex and permanently kill the server.
/// Recover the guard instead.
fn lock_state() -> std::sync::MutexGuard<'static, ServerState> {
    state_lock().lock().unwrap_or_else(|e| e.into_inner())
}

pub fn detect_local_ipv4() -> String {
    if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
        if sock.connect("8.8.8.8:80").is_ok() {
            if let Ok(addr) = sock.local_addr() {
                return addr.ip().to_string();
            }
        }
    }
    "127.0.0.1".into()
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
        "ts" | "m2ts" => "video/mp2t",
        "mpg" | "mpeg" => "video/mpeg",
        "mp3" => "audio/mpeg",
        "flac" => "audio/flac",
        "wav" => "audio/wav",
        "ogg" | "opus" => "audio/ogg",
        "m4a" | "aac" => "audio/mp4",
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "webp" => "image/webp",
        "gif" => "image/gif",
        _ => "application/octet-stream",
    }
}

fn scan_folders(folders: &[String]) -> Vec<LanMediaItem> {
    let mut items = Vec::new();
    fn walk(dir: &Path, root_label: &str, out: &mut Vec<LanMediaItem>, depth: usize) {
        if depth > 4 || out.len() >= 3000 { return; }
        let Ok(rd) = fs::read_dir(dir) else { return; };
        for entry in rd.flatten() {
            let p = entry.path();
            if p.is_dir() {
                walk(&p, root_label, out, depth + 1);
            } else if p.is_file() {
                let ext = p.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
                if let Some(kind) = classify_ext(&ext) {
                    let name = p.file_name().and_then(|s| s.to_str()).unwrap_or("").to_string();
                    let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
                    let id = out.len() + 1;
                    out.push(LanMediaItem {
                        id,
                        name,
                        folder: root_label.to_string(),
                        path: p.to_string_lossy().to_string(),
                        kind: kind.to_string(),
                        ext,
                        size,
                    });
                }
            }
        }
    }
    for f in folders {
        let p = Path::new(f);
        if p.is_dir() {
            let lbl = p.file_name().and_then(|s| s.to_str()).unwrap_or(f);
            walk(p, lbl, &mut items, 0);
        }
    }
    items.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    for (i, it) in items.iter_mut().enumerate() {
        it.id = i + 1;
    }
    items
}

fn xml_esc(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn send_http(stream: &mut TcpStream, status: &str, ctype: &str, body: &[u8]) {
    let hdr = format!(
        "HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n",
        status, ctype, body.len()
    );
    let _ = stream.write_all(hdr.as_bytes());
    let _ = stream.write_all(body);
}

fn build_jellyfin_html(server_name: &str, items: &[LanMediaItem]) -> String {
    let items_json = serde_json::to_string(items).unwrap_or_else(|_| "[]".into());
    format!(
r##"<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{name} — Lecteur Réseau</title>
<style>
*{{box-sizing:border-box}}body{{margin:0;font-family:Segoe UI,system-ui,sans-serif;background:#090d16;color:#f8fafc}}
header{{position:sticky;top:0;z-index:10;background:rgba(11,17,32,.95);backdrop-filter:blur(8px);border-bottom:1px solid #1e293b;padding:12px 20px;display:flex;align-items:center;gap:12px;flex-wrap:wrap}}
h1{{margin:0;font-size:1.15rem;color:#38bdf8}}
input{{flex:1;min-width:180px;max-width:340px;padding:8px 12px;border-radius:9px;border:1px solid #334155;background:#0f172a;color:#fff;font-size:.9rem}}
.tabs{{display:flex;gap:6px}}.tab{{padding:7px 12px;border-radius:8px;border:1px solid #334155;background:#111827;color:#cbd5e1;cursor:pointer;font-weight:700;font-size:.82rem}}
.tab.active{{background:#2563eb;border-color:#38bdf8;color:#fff}}
main{{padding:18px 20px;max-width:1400px;margin:0 auto}}
.grid{{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:14px}}
.card{{background:#111827;border:1px solid #1e293b;border-radius:14px;padding:14px;cursor:pointer;transition:transform .15s,border-color .15s;display:flex;flex-direction:column;gap:8px}}
.card:hover{{transform:translateY(-3px);border-color:#38bdf8}}
.thumb{{height:110px;border-radius:10px;background:linear-gradient(135deg,#1e293b,#0f172a);display:flex;align-items:center;justify-content:center;font-size:2.4rem;overflow:hidden}}
.thumb img{{width:100%;height:100%;object-fit:cover}}
.title{{font-weight:700;font-size:.88rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}}
.meta{{font-size:.74rem;color:#94a3b8;display:flex;justify-content:space-between}}
#playerModal{{position:fixed;inset:0;background:rgba(0,0,0,.92);z-index:99;display:none;flex-direction:column;align-items:center;justify-content:center;padding:16px}}
#playerBar{{width:100%;max-width:1100px;display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;gap:10px}}
video,audio{{width:100%;max-width:1100px;max-height:78vh;border-radius:12px;background:#000}}
.btn{{padding:7px 12px;border-radius:8px;border:1px solid #334155;background:#1e293b;color:#fff;cursor:pointer;font-weight:600;text-decoration:none;font-size:.82rem}}
.btn-p{{background:#2563eb;border-color:#38bdf8}}
</style>
</head>
<body>
<header>
  <h1>📺 {name}</h1>
  <input id="q" placeholder="🔍 Rechercher un film, une série, une musique…">
  <div class="tabs">
    <button class="tab active" data-k="all">Tout</button>
    <button class="tab" data-k="video">🎬 Vidéos</button>
    <button class="tab" data-k="audio">🎵 Musiques</button>
    <button class="tab" data-k="photo">🖼️ Photos</button>
  </div>
  <a class="btn" href="/playlist.m3u" download>📺 Playlist M3U (VLC/Kodi)</a>
</header>
<main><div class="grid" id="grid"></div></main>
<div id="playerModal">
  <div id="playerBar">
    <strong id="pTitle" style="font-size:1rem;"></strong>
    <div style="display:flex;gap:8px;">
      <button class="btn" id="pCompatBtn" style="display:none;">🔧 Mode compatible TV</button>
      <a class="btn" id="pDl" download>⬇ Télécharger</a>
      <button class="btn btn-p" id="pClose">✕ Fermer</button>
    </div>
  </div>
  <div id="pBox" style="width:100%;display:flex;justify-content:center;"></div>
</div>
<script>
const ITEMS = {json};
let kind = 'all', q = '', curItem = null;
const fmtSz = n => n>1e9?(n/1e9).toFixed(2)+' Go':n>1e6?(n/1e6).toFixed(1)+' Mo':Math.round(n/1024)+' Ko';
function render(){{
  const g = document.getElementById('grid');
  const list = ITEMS.filter(x => (kind==='all'||x.kind===kind) && (!q || x.name.toLowerCase().includes(q)));
  if(!list.length){{ g.innerHTML='<p style="color:#94a3b8">Aucun média trouvé.</p>'; return; }}
  g.innerHTML = list.map(it => `
    <div class="card" onclick="openItem(${{it.id}})">
      <div class="thumb">${{it.kind==='photo'?`<img src="/media/${{it.id}}" loading="lazy">`:(it.kind==='video'?'🎬':'🎵')}}</div>
      <div class="title" title="${{it.name}}">${{it.name}}</div>
      <div class="meta"><span>${{it.ext.toUpperCase()}}</span><span>${{fmtSz(it.size)}}</span></div>
    </div>`).join('');
}}
function openItem(id, compat=false){{
  const it = ITEMS.find(x=>x.id===id); if(!it) return; curItem = it;
  document.getElementById('pTitle').textContent = it.name;
  document.getElementById('pDl').href = '/media/'+it.id;
  document.getElementById('pCompatBtn').style.display = it.kind==='video'?'inline-block':'none';
  const box = document.getElementById('pBox');
  if(it.kind==='video'){{
    const src = compat ? '/transcode/'+it.id : '/media/'+it.id;
    box.innerHTML = `<video controls autoplay playsinline src="${{src}}"></video>`;
  }} else if(it.kind==='audio'){{
    box.innerHTML = `<audio controls autoplay src="/media/${{it.id}}"></audio>`;
  }} else {{
    box.innerHTML = `<img src="/media/${{it.id}}" style="max-width:100%;max-height:80vh;border-radius:12px;">`;
  }}
  document.getElementById('playerModal').style.display='flex';
}}
document.getElementById('pCompatBtn').onclick = () => curItem && openItem(curItem.id, true);
document.getElementById('pClose').onclick = () => {{ document.getElementById('pBox').innerHTML=''; document.getElementById('playerModal').style.display='none'; }};
document.getElementById('q').oninput = e => {{ q = e.target.value.toLowerCase(); render(); }};
document.querySelectorAll('.tab').forEach(b => b.onclick = () => {{ document.querySelectorAll('.tab').forEach(x=>x.classList.remove('active')); b.classList.add('active'); kind=b.dataset.k; render(); }});
render();
</script>
</body>
</html>"##,
        name = xml_esc(server_name),
        json = items_json
    )
}

fn stream_file_range(stream: &mut TcpStream, file_path: &str, ext: &str, range_hdr: Option<&str>, is_head: bool) {
    let Ok(mut file) = File::open(file_path) else {
        send_http(stream, "404 Not Found", "text/plain", b"Not Found");
        return;
    };
    let Ok(meta) = file.metadata() else { return; };
    let total = meta.len();
    let mime = mime_for(ext);

    let (start, end, is_partial) = if let Some(rh) = range_hdr {
        if let Some(spec) = rh.strip_prefix("bytes=") {
            let (s_str, e_str) = spec.split_once('-').unwrap_or(("0", ""));
            let s = s_str.trim().parse::<u64>().unwrap_or(0).min(total.saturating_sub(1));
            let e = if e_str.trim().is_empty() {
                total.saturating_sub(1)
            } else {
                e_str.trim().parse::<u64>().unwrap_or(total.saturating_sub(1)).min(total.saturating_sub(1))
            };
            if e >= s { (s, e, true) } else { (0, total.saturating_sub(1), false) }
        } else { (0, total.saturating_sub(1), false) }
    } else { (0, total.saturating_sub(1), false) };

    let len = if total == 0 { 0 } else { end - start + 1 };
    let hdr = if is_partial {
        format!(
            "HTTP/1.1 206 Partial Content\r\nContent-Type: {}\r\nContent-Length: {}\r\nContent-Range: bytes {}-{}/{}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\ntransferMode.dlna.org: Streaming\r\nConnection: close\r\n\r\n",
            mime, len, start, end, total
        )
    } else {
        format!(
            "HTTP/1.1 200 OK\r\nContent-Type: {}\r\nContent-Length: {}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\ntransferMode.dlna.org: Streaming\r\nConnection: close\r\n\r\n",
            mime, len
        )
    };
    if stream.write_all(hdr.as_bytes()).is_err() || is_head || len == 0 { return; }
    if file.seek(SeekFrom::Start(start)).is_err() { return; }
    let mut rem = len;
    let mut buf = [0u8; 65536];
    while rem > 0 {
        let to_read = (rem as usize).min(buf.len());
        let Ok(r) = file.read(&mut buf[..to_read]) else { break; };
        if r == 0 { break; }
        if stream.write_all(&buf[..r]).is_err() { break; }
        rem -= r as u64;
    }
}

fn handle_lan_http(mut stream: TcpStream, local_ip: String, port: u16) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let mut req_buf = [0u8; 8192];
    let Ok(n) = stream.read(&mut req_buf) else { return; };
    if n == 0 { return; }
    let req = String::from_utf8_lossy(&req_buf[..n]);
    let mut lines = req.lines();
    let first = lines.next().unwrap_or("");
    let mut parts = first.split_whitespace();
    let method = parts.next().unwrap_or("GET");
    let target = parts.next().unwrap_or("/");

    let mut range_hdr: Option<String> = None;
    for l in lines {
        if l.to_ascii_lowercase().starts_with("range:") {
            range_hdr = l.split_once(':').map(|x| x.1.trim().to_string());
        }
    }

    let (dlna_name, items) = {
        let st = lock_state();
        (st.dlna_name.clone(), st.items.clone())
    };
    let base_url = format!("http://{}:{}", local_ip, port);

    // 1. Web Jellyfin-like Home UI
    if target == "/" || target.starts_with("/?") {
        let html = build_jellyfin_html(&dlna_name, &items);
        send_http(&mut stream, "200 OK", "text/html; charset=utf-8", html.as_bytes());
        return;
    }

    // 2. M3U Playlist for VLC TV / Kodi / Infuse / IPTV players
    if target == "/playlist.m3u" {
        let mut m3u = String::from("#EXTM3U\n");
        for it in &items {
            if it.kind == "video" || it.kind == "audio" {
                m3u.push_str(&format!("#EXTINF:-1,{}\n{}/media/{}\n", it.name, base_url, it.id));
            }
        }
        send_http(&mut stream, "200 OK", "audio/x-mpegurl; charset=utf-8", m3u.as_bytes());
        return;
    }

    // 3. DLNA / UPnP Device Description XML (Smart TVs, VLC, Kodi, PS5, Xbox)
    if target == "/dlna/device.xml" {
        let xml = format!(
r#"<?xml version="1.0" encoding="utf-8"?>
<root xmlns="urn:schemas-upnp-org:device-1-0">
  <specVersion><major>1</major><minor>0</minor></specVersion>
  <device>
    <deviceType>urn:schemas-upnp-org:device:MediaServer:1</deviceType>
    <friendlyName>{}</friendlyName>
    <manufacturer>Toolityy</manufacturer>
    <modelName>Toolityy Suite Media Server</modelName>
    <UDN>uuid:746f6f6c-6974-7979-7375-697465303031</UDN>
    <serviceList>
      <service>
        <serviceType>urn:schemas-upnp-org:service:ContentDirectory:1</serviceType>
        <serviceId>urn:upnp-org:serviceId:ContentDirectory</serviceId>
        <SCPDURL>/dlna/cds.xml</SCPDURL>
        <controlURL>/dlna/control</controlURL>
        <eventSubURL>/dlna/event</eventSubURL>
      </service>
    </serviceList>
  </device>
</root>"#,
            xml_esc(&dlna_name)
        );
        send_http(&mut stream, "200 OK", "text/xml; charset=utf-8", xml.as_bytes());
        return;
    }

    if target == "/dlna/cds.xml" {
        let xml = r#"<?xml version="1.0" encoding="utf-8"?>
<scpd xmlns="urn:schemas-upnp-org:service-1-0">
  <specVersion><major>1</major><minor>0</minor></specVersion>
  <actionList><action><name>Browse</name><argumentList>
    <argument><name>ObjectID</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_ObjectID</relatedStateVariable></argument>
    <argument><name>BrowseFlag</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_BrowseFlag</relatedStateVariable></argument>
    <argument><name>Filter</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_Filter</relatedStateVariable></argument>
    <argument><name>StartingIndex</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_Index</relatedStateVariable></argument>
    <argument><name>RequestedCount</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_Count</relatedStateVariable></argument>
    <argument><name>SortCriteria</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_SortCriteria</relatedStateVariable></argument>
    <argument><name>Result</name><direction>out</direction><relatedStateVariable>A_ARG_TYPE_Result</relatedStateVariable></argument>
    <argument><name>NumberReturned</name><direction>out</direction><relatedStateVariable>A_ARG_TYPE_Count</relatedStateVariable></argument>
    <argument><name>TotalMatches</name><direction>out</direction><relatedStateVariable>A_ARG_TYPE_Count</relatedStateVariable></argument>
    <argument><name>UpdateID</name><direction>out</direction><relatedStateVariable>A_ARG_TYPE_UpdateID</relatedStateVariable></argument>
  </argumentList></action></actionList>
  <serviceStateTable>
    <stateVariable sendEvents="no"><name>A_ARG_TYPE_ObjectID</name><dataType>string</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>A_ARG_TYPE_BrowseFlag</name><dataType>string</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>A_ARG_TYPE_Filter</name><dataType>string</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>A_ARG_TYPE_Index</name><dataType>ui4</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>A_ARG_TYPE_Count</name><dataType>ui4</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>A_ARG_TYPE_SortCriteria</name><dataType>string</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>A_ARG_TYPE_Result</name><dataType>string</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>A_ARG_TYPE_UpdateID</name><dataType>ui4</dataType></stateVariable>
  </serviceStateTable>
</scpd>"#;
        send_http(&mut stream, "200 OK", "text/xml; charset=utf-8", xml.as_bytes());
        return;
    }

    // 4. DLNA ContentDirectory SOAP Browse
    if target == "/dlna/control" {
        let mut didl = String::from(r#"<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">"#);
        for it in &items {
            let cls = match it.kind.as_str() {
                "video" => "object.item.videoItem",
                "audio" => "object.item.audioItem.musicTrack",
                _ => "object.item.imageItem.photo",
            };
            let mime = mime_for(&it.ext);
            didl.push_str(&format!(
                r#"<item id="{}" parentID="0" restricted="1"><dc:title>{}</dc:title><upnp:class>{}</upnp:class><res size="{}" protocolInfo="http-get:*:{}:*">{}/media/{}</res></item>"#,
                it.id, xml_esc(&it.name), cls, it.size, mime, base_url, it.id
            ));
        }
        didl.push_str("</DIDL-Lite>");
        let soap = format!(
r#"<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
  <s:Body>
    <u:BrowseResponse xmlns:u="urn:schemas-upnp-org:service:ContentDirectory:1">
      <Result>{}</Result>
      <NumberReturned>{}</NumberReturned>
      <TotalMatches>{}</TotalMatches>
      <UpdateID>1</UpdateID>
    </u:BrowseResponse>
  </s:Body>
</s:Envelope>"#,
            xml_esc(&didl),
            items.len(),
            items.len()
        );
        send_http(&mut stream, "200 OK", "text/xml; charset=utf-8", soap.as_bytes());
        return;
    }

    // 5. Direct media stream (/media/<id>)
    if let Some(id_str) = target.strip_prefix("/media/") {
        if let Ok(id) = id_str.split('?').next().unwrap_or("").parse::<usize>() {
            if let Some(it) = items.iter().find(|x| x.id == id) {
                stream_file_range(&mut stream, &it.path, &it.ext, range_hdr.as_deref(), method == "HEAD");
                return;
            }
        }
    }

    // 6. Live FFmpeg transcode for TV browsers (/transcode/<id>)
    if let Some(id_str) = target.strip_prefix("/transcode/") {
        if let Ok(id) = id_str.split('?').next().unwrap_or("").parse::<usize>() {
            if let Some(it) = items.iter().find(|x| x.id == id) {
                if let Some(ffmpeg) = media_server::find_ffmpeg() {
                    let mut cmd = std::process::Command::new(&ffmpeg);
                    #[cfg(target_os = "windows")]
                    {
                        use std::os::windows::process::CommandExt;
                        cmd.creation_flags(0x08000000);
                    }
                    cmd.args([
                        "-hide_banner", "-loglevel", "error", "-i", &it.path,
                        "-map", "0:v:0?", "-map", "0:a:0?",
                        "-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency", "-crf", "23", "-pix_fmt", "yuv420p",
                        "-c:a", "aac", "-b:a", "192k", "-ac", "2",
                        "-f", "mp4", "-movflags", "frag_keyframe+empty_moov+default_base_moof", "pipe:1",
                    ]);
                    cmd.stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null());
                    if let Ok(mut child) = cmd.spawn() {
                        let hdr = "HTTP/1.1 200 OK\r\nContent-Type: video/mp4\r\nAccess-Control-Allow-Origin: *\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n";
                        if stream.write_all(hdr.as_bytes()).is_ok() {
                            if let Some(mut stdout) = child.stdout.take() {
                                let mut buf = [0u8; 32768];
                                while let Ok(r) = stdout.read(&mut buf) {
                                    if r == 0 { break; }
                                    let pre = format!("{:X}\r\n", r);
                                    if stream.write_all(pre.as_bytes()).is_err()
                                        || stream.write_all(&buf[..r]).is_err()
                                        || stream.write_all(b"\r\n").is_err()
                                    {
                                        break;
                                    }
                                }
                                let _ = stream.write_all(b"0\r\n\r\n");
                            }
                        }
                        let _ = child.kill();
                        let _ = child.wait();
                        return;
                    }
                }
            }
        }
    }

    send_http(&mut stream, "404 Not Found", "text/plain", b"Not Found");
}

fn spawn_ssdp_responder(running: Arc<AtomicBool>, local_ip: String, port: u16) {
    thread::spawn(move || {
        let Ok(sock) = UdpSocket::bind(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, 1900)) else {
            return;
        };
        let _ = sock.join_multicast_v4(&Ipv4Addr::new(239, 255, 255, 250), &Ipv4Addr::UNSPECIFIED);
        let _ = sock.set_read_timeout(Some(Duration::from_millis(800)));

        let location = format!("http://{}:{}/dlna/device.xml", local_ip, port);
        let mut buf = [0u8; 2048];
        while running.load(Ordering::Relaxed) {
            if let Ok((n, src)) = sock.recv_from(&mut buf) {
                let msg = String::from_utf8_lossy(&buf[..n]);
                if msg.starts_with("M-SEARCH") {
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nCACHE-CONTROL: max-age=1800\r\nEXT:\r\nLOCATION: {}\r\nSERVER: Toolityy/1.0 UPnP/1.0 DLNADOC/1.50\r\nST: urn:schemas-upnp-org:device:MediaServer:1\r\nUSN: uuid:746f6f6c-6974-7979-7375-697465303031::urn:schemas-upnp-org:device:MediaServer:1\r\n\r\n",
                        location
                    );
                    let _ = sock.send_to(resp.as_bytes(), src);
                }
            }
        }
    });
}

pub fn get_status() -> LanServerStatus {
    let st = lock_state();
    let running = st.running.load(Ordering::Relaxed);
    let ip = detect_local_ipv4();
    let video_count = st.items.iter().filter(|x| x.kind == "video").count();
    let audio_count = st.items.iter().filter(|x| x.kind == "audio").count();
    let photo_count = st.items.iter().filter(|x| x.kind == "photo").count();
    LanServerStatus {
        running,
        port: st.port,
        local_ip: ip.clone(),
        web_url: format!("http://{}:{}/", ip, st.port),
        m3u_url: format!("http://{}:{}/playlist.m3u", ip, st.port),
        dlna_name: st.dlna_name.clone(),
        folders: st.folders.clone(),
        item_count: st.items.len(),
        video_count,
        audio_count,
        photo_count,
    }
}

pub fn start_server(folders: Vec<String>, port: u16, name: String) -> Result<LanServerStatus, String> {
    let items = scan_folders(&folders);
    let use_port = if port == 0 { 8096 } else { port };
    let dlna_name = if name.trim().is_empty() { "Toolityy Media Server".into() } else { name.trim().to_string() };

    let was_running = {
        let mut st = lock_state();
        st.folders = folders;
        st.items = items;
        st.dlna_name = dlna_name;
        st.running.load(Ordering::Relaxed)
    };

    if was_running {
        return Ok(get_status());
    }

    let listener = TcpListener::bind(("0.0.0.0", use_port))
        .or_else(|_| TcpListener::bind(("0.0.0.0", 0)))
        .map_err(|e| format!("Impossible de démarrer le serveur réseau : {}", e))?;
    let actual_port = listener.local_addr().map(|a| a.port()).unwrap_or(use_port);
    let _ = listener.set_nonblocking(true);
    let local_ip = detect_local_ipv4();

    let flag = Arc::new(AtomicBool::new(true));
    {
        let mut st = lock_state();
        st.port = actual_port;
        st.running = flag.clone();
    }

    spawn_ssdp_responder(flag.clone(), local_ip.clone(), actual_port);

    thread::spawn(move || {
        while flag.load(Ordering::Relaxed) {
            match listener.accept() {
                Ok((conn, _)) => {
                    let ip_c = local_ip.clone();
                    thread::spawn(move || handle_lan_http(conn, ip_c, actual_port));
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(60));
                }
                Err(_) => break,
            }
        }
    });

    Ok(get_status())
}

pub fn stop_server() -> LanServerStatus {
    {
        let st = lock_state();
        st.running.store(false, Ordering::Relaxed);
    }
    get_status()
}
