//! CalDAV (RFC 4791) and read-only calendar addresses. Only the network and the
//! passwords are here: what to keep or to send is decided in calendarSync.ts.
use crate::store;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use quick_xml::events::Event;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;
use tauri::Url;

const MAX_BODY: u64 = 40 * 1024 * 1024;

// --------------------------------------------------------------- accounts
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Stored {
    id: String,
    /// "caldav" or "feed" (read-only address).
    kind: String,
    label: String,
    /// Address, user and password together: none can be changed without the others.
    enc: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct Secret {
    url: String,
    user: String,
    password: String,
}

#[derive(Debug, Serialize)]
pub struct AccountDto {
    id: String,
    kind: String,
    label: String,
    user: String,
    host: String,
}

static FILE: Mutex<()> = Mutex::new(());

/// The dot keeps this file out of reach of store_get and store_set.
fn file() -> PathBuf {
    store::get_appdata_root().join("calendar.accounts.json")
}

fn read_accounts() -> Result<Vec<Stored>, String> {
    match fs::read_to_string(file()) {
        Ok(t) => serde_json::from_str(&t).map_err(|_| "La liste des agendas en ligne est illisible. Rien n’a été modifié.".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(format!("Lecture impossible : {}", e)),
    }
}

fn write_accounts(l: &[Stored]) -> Result<(), String> {
    store::write_atomic(&file(), serde_json::to_string_pretty(l).map_err(|e| e.to_string())?.as_bytes())
}

fn add_account(kind: &str, label: &str, s: &Secret) -> Result<String, String> {
    let json = serde_json::to_string(s).map_err(|e| e.to_string())?;
    let enc = std::panic::catch_unwind(|| store::encrypt_secret(&json)).unwrap_or_default();
    if enc.is_empty() {
        return Err("Le mot de passe n’a pas pu être protégé : rien n’a été enregistré.".into());
    }
    let _g = FILE.lock().unwrap_or_else(|e| e.into_inner());
    let mut l = read_accounts()?;
    let id = format!("cal{}{:04x}", chrono::Utc::now().timestamp_millis(), rand::random::<u16>());
    l.push(Stored { id: id.clone(), kind: kind.into(), label: label.trim().chars().take(80).collect(), enc });
    write_accounts(&l)?;
    Ok(id)
}

fn secret_of(a: &Stored) -> Result<Secret, String> {
    let enc = a.enc.clone();
    let json = std::panic::catch_unwind(|| store::decrypt_secret(&enc)).unwrap_or_default();
    serde_json::from_str(&json).map_err(|_| "Mot de passe illisible sur cet ordinateur. Retirez puis ajoutez de nouveau cet agenda.".into())
}

fn find(id: &str) -> Result<Secret, String> {
    secret_of(read_accounts()?.iter().find(|a| a.id == id).ok_or("Agenda en ligne introuvable.")?)
}

// ------------------------------------------------------------------- HTTP
/// Encrypted connections only. The tests use a server on this computer.
fn check_url(u: &Url) -> Result<(), String> {
    let local_test = cfg!(test) && u.scheme() == "http" && u.host_str() == Some("127.0.0.1");
    if (u.scheme() == "https" && u.host_str().is_some()) || local_test {
        Ok(())
    } else {
        Err("Seules les adresses sécurisées (https://) sont acceptées.".into())
    }
}

fn read_url(text: &str) -> Result<Url, String> {
    let t = text.trim();
    let t = match t.split_once("://") {
        Some((s, rest)) if s.eq_ignore_ascii_case("webcal") || s.eq_ignore_ascii_case("webcals") => format!("https://{rest}"),
        Some(_) => t.to_string(),
        None => format!("https://{t}"),
    };
    let u: Url = t.parse().map_err(|_| "Adresse invalide.".to_string())?;
    if !u.username().is_empty() || u.password().is_some() {
        return Err("N’écrivez pas le mot de passe dans l’adresse.".into());
    }
    check_url(&u)?;
    Ok(u)
}

/// The password goes to the server chosen by the user and nowhere else. Apple
/// sends each person to a numbered server of icloud.com.
fn trusted(base: &Url, to: &Url) -> bool {
    let (a, b) = (base.host_str().unwrap_or(""), to.host_str().unwrap_or(""));
    let apple = |h: &str| h == "icloud.com" || h.ends_with(".icloud.com");
    base.scheme() == to.scheme() && base.port_or_known_default() == to.port_or_known_default() && (a == b || (apple(a) && apple(b)))
}

#[derive(Debug)]
struct Reply {
    status: u16,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
    url: Url,
}

impl Reply {
    fn header(&self, name: &str) -> &str {
        self.headers.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str()).unwrap_or("")
    }
    fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }
    fn failure(&self) -> String {
        match self.status {
            401 => "Identifiant ou mot de passe refusé. Pour iCloud, il faut un mot de passe pour application créé sur account.apple.com.".into(),
            403 => "Le serveur refuse cette action (droits insuffisants).".into(),
            404 | 410 => "Cette adresse n’existe pas sur le serveur.".into(),
            507 => "L’agenda en ligne est plein.".into(),
            s if s >= 500 => format!("Le serveur a un problème (erreur {s}). Réessayez plus tard."),
            s => format!("Réponse inattendue du serveur ({s})."),
        }
    }
}

enum Net {
    Plain(TcpStream),
    Tls(Box<native_tls::TlsStream<TcpStream>>),
}
impl Read for Net {
    fn read(&mut self, b: &mut [u8]) -> std::io::Result<usize> {
        match self {
            Net::Plain(s) => s.read(b),
            Net::Tls(s) => s.read(b),
        }
    }
}
impl Write for Net {
    fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
        match self {
            Net::Plain(s) => s.write(b),
            Net::Tls(s) => s.write(b),
        }
    }
    fn flush(&mut self) -> std::io::Result<()> {
        match self {
            Net::Plain(s) => s.flush(),
            Net::Tls(s) => s.flush(),
        }
    }
}

fn once(method: &str, url: &Url, headers: &[(&str, String)], body: &str) -> Result<Reply, String> {
    check_url(url)?;
    let host = url.host_str().unwrap_or("").to_string();
    let port = url.port_or_known_default().unwrap_or(443);
    let down = |e: std::io::Error| format!("Connexion à {} impossible ({}).", host, e);
    let mut tcp = None;
    let mut last = std::io::Error::other("adresse introuvable");
    for a in (host.as_str(), port).to_socket_addrs().map_err(down)? {
        match TcpStream::connect_timeout(&a, Duration::from_secs(12)) {
            Ok(s) => { tcp = Some(s); break; }
            Err(e) => last = e,
        }
    }
    let tcp = tcp.ok_or_else(|| down(last))?;
    let _ = tcp.set_read_timeout(Some(Duration::from_secs(40)));
    let _ = tcp.set_write_timeout(Some(Duration::from_secs(40)));
    let mut net = if url.scheme() == "https" {
        let c = native_tls::TlsConnector::new().map_err(|e| e.to_string())?;
        Net::Tls(Box::new(c.connect(&host, tcp).map_err(|e| format!("Connexion sécurisée à {} impossible : {}", host, e))?))
    } else {
        Net::Plain(tcp)
    };
    let mut target = url.path().to_string();
    if let Some(q) = url.query() {
        target = format!("{target}?{q}");
    }
    let shown = match url.port() { Some(p) => format!("{host}:{p}"), None => host.clone() };
    let mut req = format!("{method} {target} HTTP/1.1\r\nHost: {shown}\r\nUser-Agent: Toolityy-Suite\r\nAccept-Encoding: identity\r\nConnection: close\r\n");
    if !body.is_empty() || method == "PUT" {
        req.push_str(&format!("Content-Length: {}\r\n", body.len()));
    }
    for (k, v) in headers {
        if v.contains(['\r', '\n']) {
            return Err("Valeur refusée.".into());
        }
        req.push_str(&format!("{k}: {v}\r\n"));
    }
    req.push_str("\r\n");
    net.write_all(req.as_bytes()).and_then(|_| net.write_all(body.as_bytes())).and_then(|_| net.flush()).map_err(|e| format!("Envoi interrompu : {}", e))?;
    read_reply(BufReader::new(net), url)
}

fn read_reply(mut r: impl BufRead, url: &Url) -> Result<Reply, String> {
    let cut = |e: std::io::Error| format!("Réponse interrompue : {}", e);
    let line = |r: &mut dyn BufRead| -> Result<String, String> {
        let mut b = Vec::new();
        r.take(64 * 1024).read_until(b'\n', &mut b).map_err(cut)?;
        Ok(String::from_utf8_lossy(&b).trim_end().to_string())
    };
    let status = loop {
        let first = line(&mut r)?;
        let s: u16 = first.split_whitespace().nth(1).and_then(|s| s.parse().ok()).ok_or("Réponse illisible du serveur.")?;
        if s >= 200 {
            break s;
        }
        while !line(&mut r)?.is_empty() {}
    };
    let mut headers = Vec::new();
    loop {
        let l = line(&mut r)?;
        if l.is_empty() || headers.len() > 200 {
            break;
        }
        if let Some((k, v)) = l.split_once(':') {
            headers.push((k.trim().to_ascii_lowercase(), v.trim().to_string()));
        }
    }
    let mut out = Reply { status, headers, body: vec![], url: url.clone() };
    if status == 204 || status == 304 {
        return Ok(out);
    }
    if out.header("transfer-encoding").to_ascii_lowercase().contains("chunked") {
        loop {
            let size = line(&mut r)?;
            let n = u64::from_str_radix(size.split(';').next().unwrap_or("").trim(), 16).map_err(|_| "Réponse incomplète du serveur.".to_string())?;
            if n == 0 {
                break;
            }
            if out.body.len() as u64 + n > MAX_BODY {
                return Err("Cet agenda est trop gros (plus de 40 Mo).".into());
            }
            let start = out.body.len();
            out.body.resize(start + n as usize, 0);
            r.read_exact(&mut out.body[start..]).map_err(cut)?;
            line(&mut r)?;
        }
    } else if let Ok(n) = out.header("content-length").parse::<u64>() {
        if n > MAX_BODY {
            return Err("Cet agenda est trop gros (plus de 40 Mo).".into());
        }
        out.body = vec![0; n as usize];
        r.read_exact(&mut out.body).map_err(cut)?;
    } else {
        r.take(MAX_BODY + 1).read_to_end(&mut out.body).map_err(cut)?;
        if out.body.len() as u64 > MAX_BODY {
            return Err("Cet agenda est trop gros (plus de 40 Mo).".into());
        }
    }
    Ok(out)
}

/// Follows redirections, without ever giving the password to another server.
fn call(s: &Secret, method: &str, url: &Url, headers: &[(&str, String)], body: &str) -> Result<Reply, String> {
    let base = read_url(&s.url)?;
    let mut url = url.clone();
    for _ in 0..6 {
        let mut h = headers.to_vec();
        if !s.user.is_empty() {
            if !trusted(&base, &url) {
                return Err(format!("Cet agenda se trouve sur un autre serveur ({}). Pour protéger votre mot de passe, rien ne lui a été envoyé : ajoutez directement cette adresse.", url.host_str().unwrap_or("?")));
            }
            h.push(("Authorization", format!("Basic {}", B64.encode(format!("{}:{}", s.user, s.password)))));
        }
        let r = once(method, &url, &h, body)?;
        if matches!(r.status, 301 | 302 | 303 | 307 | 308) && !r.header("location").is_empty() {
            url = url.join(r.header("location")).map_err(|_| "Redirection invalide.".to_string())?;
            continue;
        }
        return Ok(r);
    }
    Err("Trop de redirections.".into())
}

// -------------------------------------------------------------------- XML
#[derive(Debug, Default)]
struct Node {
    name: String,
    attrs: Vec<(String, String)>,
    text: String,
    children: Vec<Node>,
}

impl Node {
    fn child(&self, n: &str) -> Option<&Node> {
        self.children.iter().find(|c| c.name == n)
    }
    fn all<'a>(&'a self, n: &str, out: &mut Vec<&'a Node>) {
        for c in &self.children {
            if c.name == n {
                out.push(c);
            }
            c.all(n, out);
        }
    }
}

fn parse_xml(text: &str) -> Result<Node, String> {
    let bad = || "Réponse illisible du serveur : ce n’est peut-être pas un agenda CalDAV.".to_string();
    let mut rd = quick_xml::Reader::from_str(text);
    let mut stack = vec![Node::default()];
    let open = |e: &quick_xml::events::BytesStart| Node {
        name: String::from_utf8_lossy(e.local_name().as_ref()).to_ascii_lowercase(),
        attrs: e.attributes().flatten().map(|a| (String::from_utf8_lossy(a.key.local_name().as_ref()).to_ascii_lowercase(), a.unescape_value().map(|v| v.into_owned()).unwrap_or_default())).collect(),
        ..Default::default()
    };
    loop {
        match rd.read_event().map_err(|_| bad())? {
            Event::Start(e) => {
                if stack.len() > 60 {
                    return Err(bad());
                }
                stack.push(open(&e));
            }
            Event::Empty(e) => stack.last_mut().ok_or_else(bad)?.children.push(open(&e)),
            Event::End(_) => {
                let n = stack.pop().ok_or_else(bad)?;
                stack.last_mut().ok_or_else(bad)?.children.push(n);
            }
            Event::Text(t) => stack.last_mut().ok_or_else(bad)?.text.push_str(&t.unescape().map_err(|_| bad())?),
            Event::CData(t) => stack.last_mut().ok_or_else(bad)?.text.push_str(&String::from_utf8_lossy(&t)),
            Event::Eof => break,
            _ => {}
        }
    }
    // Cut in the middle: a short list would look like deletions.
    if stack.len() != 1 {
        return Err(bad());
    }
    stack.pop().ok_or_else(bad)
}

/// (address, properties found) of each element of a multistatus answer.
fn multistatus(r: &Reply) -> Result<Vec<(String, Vec<Node>)>, String> {
    if r.status != 207 {
        return Err(r.failure());
    }
    let mut root = parse_xml(&r.text())?;
    let ms = root.children.iter().position(|c| c.name == "multistatus").ok_or("Réponse illisible du serveur.")?;
    let mut out = Vec::new();
    for resp in root.children.swap_remove(ms).children.into_iter().filter(|c| c.name == "response") {
        let href = resp.child("href").map(|h| h.text.trim().to_string()).unwrap_or_default();
        let Ok(url) = r.url.join(&href) else { continue };
        let mut props = Vec::new();
        for ps in resp.children.into_iter().filter(|c| c.name == "propstat") {
            if ps.child("status").is_some_and(|s| !s.text.contains(" 200")) {
                continue;
            }
            props.extend(ps.children.into_iter().filter(|c| c.name == "prop").flat_map(|p| p.children));
        }
        out.push((url.to_string(), props));
    }
    Ok(out)
}

fn prop<'a>(props: &'a [Node], n: &str) -> Option<&'a Node> {
    props.iter().find(|p| p.name == n)
}

fn propfind(s: &Secret, url: &Url, depth: &str, props: &str) -> Result<Reply, String> {
    let body = format!("<?xml version=\"1.0\" encoding=\"utf-8\"?><d:propfind xmlns:d=\"DAV:\" xmlns:c=\"urn:ietf:params:xml:ns:caldav\" xmlns:a=\"http://apple.com/ns/ical/\"><d:prop>{props}</d:prop></d:propfind>");
    call(s, "PROPFIND", url, &[("Depth", depth.into()), ("Content-Type", "application/xml; charset=utf-8".into())], &body)
}

// ----------------------------------------------------------------- CalDAV
#[derive(Debug, Clone, Serialize)]
pub struct RemoteCalendar {
    url: String,
    name: String,
    color: String,
    writable: bool,
}

const CAL_PROPS: &str = "<d:resourcetype/><d:displayname/><a:calendar-color/><c:supported-calendar-component-set/><d:current-user-privilege-set/>";

fn calendars_in(r: &Reply) -> Result<Vec<RemoteCalendar>, String> {
    Ok(multistatus(r)?
        .into_iter()
        .filter(|(_, p)| prop(p, "resourcetype").is_some_and(|t| t.child("calendar").is_some()))
        // A list of tasks has the same type.
        .filter(|(_, p)| match prop(p, "supported-calendar-component-set") {
            Some(c) if !c.children.is_empty() => c.children.iter().any(|x| x.attrs.iter().any(|(k, v)| k == "name" && v.eq_ignore_ascii_case("VEVENT"))),
            _ => true,
        })
        .map(|(url, p)| {
            let mut rights = Vec::new();
            if let Some(s) = prop(&p, "current-user-privilege-set") {
                for n in ["write", "write-content", "all", "bind"] {
                    s.all(n, &mut rights);
                }
            }
            let color = prop(&p, "calendar-color").map(|c| c.text.trim().chars().take(7).collect::<String>()).unwrap_or_default();
            RemoteCalendar {
                name: prop(&p, "displayname").map(|n| n.text.trim().to_string()).filter(|n| !n.is_empty()).unwrap_or_else(|| "Agenda".into()),
                color: if color.len() == 7 && color.starts_with('#') && color[1..].bytes().all(|b| b.is_ascii_hexdigit()) { color } else { "#0891b2".into() },
                writable: prop(&p, "current-user-privilege-set").is_none() || !rights.is_empty(),
                url,
            }
        })
        .collect())
}

fn discover(s: &Secret) -> Result<Vec<RemoteCalendar>, String> {
    let base = read_url(&s.url)?;
    let mut starts = vec![base.clone()];
    if let Ok(u) = base.join("/.well-known/caldav") {
        if base.path() == "/" { starts.insert(0, u) } else { starts.push(u) }
    }
    let mut last = "Aucun agenda trouvé à cette adresse.".to_string();
    for start in starts {
        let r = match propfind(s, &start, "0", &format!("<d:current-user-principal/><c:calendar-home-set/>{CAL_PROPS}")) {
            Ok(r) if r.status == 207 => r,
            Ok(r) => {
                if r.status == 401 {
                    return Err(r.failure());
                }
                last = r.failure();
                continue;
            }
            Err(e) => { last = e; continue }
        };
        let direct = calendars_in(&r)?;
        if !direct.is_empty() {
            return Ok(direct);
        }
        let link = |r: &Reply, n: &str| -> Result<Option<Url>, String> {
            Ok(multistatus(r)?.iter().find_map(|(_, p)| prop(p, n).and_then(|x| x.child("href")).and_then(|h| r.url.join(h.text.trim()).ok())))
        };
        let mut home = link(&r, "calendar-home-set")?;
        if home.is_none() {
            if let Some(who) = link(&r, "current-user-principal")? {
                home = link(&propfind(s, &who, "0", "<c:calendar-home-set/>")?, "calendar-home-set")?;
            }
        }
        let found = calendars_in(&propfind(s, &home.unwrap_or_else(|| r.url.clone()), "1", CAL_PROPS)?)?;
        if !found.is_empty() {
            return Ok(found);
        }
    }
    Err(last)
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Resource {
    href: String,
    etag: String,
    #[serde(default)]
    ics: String,
}

fn list(s: &Secret, cal: &Url) -> Result<Vec<Resource>, String> {
    Ok(multistatus(&propfind(s, cal, "1", "<d:getetag/><d:resourcetype/>")?)?
        .into_iter()
        .filter(|(h, p)| h != cal.as_str() && !prop(p, "resourcetype").is_some_and(|t| t.child("collection").is_some()))
        .map(|(href, p)| Resource { href, etag: prop(&p, "getetag").map(|e| e.text.trim().to_string()).unwrap_or_default(), ics: String::new() })
        .collect())
}

/// An address must be inside the calendar: the page cannot send the password elsewhere.
fn inside(cal: &Url, href: &str) -> Result<Url, String> {
    let u: Url = href.parse().map_err(|_| "Adresse invalide.".to_string())?;
    let same = u.scheme() == cal.scheme() && u.host_str() == cal.host_str() && u.port_or_known_default() == cal.port_or_known_default();
    if same && u.path().starts_with(cal.path()) && u.path().len() > cal.path().len() { Ok(u) } else { Err("Adresse hors de cet agenda.".into()) }
}

fn get(s: &Secret, cal: &Url, hrefs: &[String]) -> Result<Vec<Resource>, String> {
    let mut out = Vec::new();
    for part in hrefs.chunks(40) {
        let mut body = String::from("<?xml version=\"1.0\" encoding=\"utf-8\"?><c:calendar-multiget xmlns:d=\"DAV:\" xmlns:c=\"urn:ietf:params:xml:ns:caldav\"><d:prop><d:getetag/><c:calendar-data/></d:prop>");
        for h in part {
            body.push_str(&format!("<d:href>{}</d:href>", quick_xml::escape::escape(inside(cal, h)?.path())));
        }
        body.push_str("</c:calendar-multiget>");
        let r = call(s, "REPORT", cal, &[("Depth", "1".into()), ("Content-Type", "application/xml; charset=utf-8".into())], &body)?;
        for (href, p) in multistatus(&r)? {
            let Some(data) = prop(&p, "calendar-data") else { continue };
            // A slightly different spelling of the same address must not look like another event.
            let href = part.iter().find(|h| same_path(h, &href)).cloned().unwrap_or(href);
            out.push(Resource { href, etag: prop(&p, "getetag").map(|e| e.text.trim().to_string()).unwrap_or_default(), ics: data.text.clone() });
        }
    }
    Ok(out)
}

fn same_path(a: &str, b: &str) -> bool {
    let plain = |s: &str| {
        let b = s.as_bytes();
        let (mut out, mut i) = (Vec::new(), 0);
        while i < b.len() {
            let hex = if b[i] == b'%' { s.get(i + 1..i + 3).and_then(|h| u8::from_str_radix(h, 16).ok()) } else { None };
            out.push(hex.unwrap_or(b[i]));
            i += if hex.is_some() { 3 } else { 1 };
        }
        out
    };
    plain(a) == plain(b)
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Changed {
    /// "ok", "conflict" or "refused".
    status: String,
    etag: String,
    message: String,
}

fn put(s: &Secret, cal: &Url, href: &str, ics: &str, etag: Option<&str>) -> Result<Changed, String> {
    let guard = match etag {
        Some("") => return Ok(refused("Le serveur ne donne pas de numéro de version : l’envoi serait risqué.")),
        Some(e) => ("If-Match", e.to_string()),
        None => ("If-None-Match", "*".to_string()),
    };
    let r = call(s, "PUT", &inside(cal, href)?, &[guard, ("Content-Type", "text/calendar; charset=utf-8".into())], ics)?;
    Ok(match r.status {
        200 | 201 | 204 => Changed { status: "ok".into(), etag: Some(r.header("etag")).filter(|e| !e.starts_with("W/")).unwrap_or("").into(), message: String::new() },
        412 => conflict(),
        401 => return Err(r.failure()),
        s if s >= 500 => return Err(r.failure()),
        _ => refused(&r.failure()),
    })
}

fn delete(s: &Secret, cal: &Url, href: &str, etag: &str) -> Result<Changed, String> {
    if etag.is_empty() {
        return Ok(refused("Le serveur ne donne pas de numéro de version : la suppression serait risquée."));
    }
    let r = call(s, "DELETE", &inside(cal, href)?, &[("If-Match", etag.into())], "")?;
    Ok(match r.status {
        200 | 202 | 204 | 404 | 410 => Changed { status: "ok".into(), etag: String::new(), message: String::new() },
        412 => conflict(),
        401 => return Err(r.failure()),
        s if s >= 500 => return Err(r.failure()),
        _ => refused(&r.failure()),
    })
}

fn refused(m: &str) -> Changed {
    Changed { status: "refused".into(), etag: String::new(), message: m.into() }
}
fn conflict() -> Changed {
    Changed { status: "conflict".into(), etag: String::new(), message: String::new() }
}

fn read_feed(s: &Secret) -> Result<String, String> {
    let r = call(s, "GET", &read_url(&s.url)?, &[("Accept", "text/calendar, */*".into())], "")?;
    if r.status != 200 {
        return Err(r.failure());
    }
    let t = r.text();
    if !t.trim_start_matches('\u{feff}').trim_start().starts_with("BEGIN:VCALENDAR") {
        return Err("Cette adresse ne donne pas un calendrier .ics.".into());
    }
    Ok(t)
}

// --------------------------------------------------------------- commands
async fn off<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn cal_accounts() -> Result<Vec<AccountDto>, String> {
    off(|| {
        Ok(read_accounts()?
            .into_iter()
            .map(|a| {
                let s = secret_of(&a).unwrap_or_default();
                let host = read_url(&s.url).ok().and_then(|u| u.host_str().map(String::from)).unwrap_or_default();
                AccountDto { id: a.id, kind: a.kind, label: a.label, user: s.user, host }
            })
            .collect())
    })
    .await
}

#[tauri::command]
pub async fn cal_account_add(label: String, url: String, user: String, password: String) -> Result<(String, Vec<RemoteCalendar>), String> {
    off(move || {
        let s = Secret { url: read_url(&url)?.to_string(), user: user.trim().into(), password: password.trim().into() };
        if s.user.is_empty() || s.password.is_empty() {
            return Err("Indiquez l’identifiant et le mot de passe.".into());
        }
        if s.url.contains("google.com") || s.url.contains("googleusercontent.com") {
            return Err("Google n’accepte pas cette connexion. Utilisez plutôt « Google (lecture seule) ».".into());
        }
        let cals = discover(&s)?;
        Ok((add_account("caldav", &label, &s)?, cals))
    })
    .await
}

#[tauri::command]
pub async fn cal_account_calendars(id: String) -> Result<Vec<RemoteCalendar>, String> {
    off(move || discover(&find(&id)?)).await
}

/// Returns the identifier and the first content.
#[tauri::command]
pub async fn cal_feed_add(label: String, url: String) -> Result<(String, String), String> {
    off(move || {
        let s = Secret { url: read_url(&url)?.to_string(), ..Default::default() };
        let text = read_feed(&s)?;
        Ok((add_account("feed", &label, &s)?, text))
    })
    .await
}

#[tauri::command]
pub async fn cal_feed_read(id: String) -> Result<String, String> {
    off(move || read_feed(&find(&id)?)).await
}

#[tauri::command]
pub async fn cal_account_remove(id: String) -> Result<(), String> {
    off(move || {
        let _g = FILE.lock().unwrap_or_else(|e| e.into_inner());
        let l: Vec<Stored> = read_accounts()?.into_iter().filter(|a| a.id != id).collect();
        write_accounts(&l)
    })
    .await
}

#[tauri::command]
pub async fn cal_list(id: String, cal_url: String) -> Result<Vec<Resource>, String> {
    off(move || list(&find(&id)?, &read_url(&cal_url)?)).await
}

#[tauri::command]
pub async fn cal_get(id: String, cal_url: String, hrefs: Vec<String>) -> Result<Vec<Resource>, String> {
    off(move || get(&find(&id)?, &read_url(&cal_url)?, &hrefs)).await
}

#[tauri::command]
pub async fn cal_put(id: String, cal_url: String, href: String, ics: String, etag: Option<String>) -> Result<Changed, String> {
    off(move || put(&find(&id)?, &read_url(&cal_url)?, &href, &ics, etag.as_deref())).await
}

#[tauri::command]
pub async fn cal_delete(id: String, cal_url: String, href: String, etag: String) -> Result<Changed, String> {
    off(move || delete(&find(&id)?, &read_url(&cal_url)?, &href, &etag)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    use std::net::TcpListener;
    use std::sync::Arc;

    type Files = Arc<Mutex<(BTreeMap<String, (String, u32)>, u32, Vec<String>)>>;

    /// Small CalDAV server on this computer, with version numbers and passwords.
    fn server() -> (Url, Files) {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let base: Url = format!("http://127.0.0.1:{}/", l.local_addr().unwrap().port()).parse().unwrap();
        let files: Files = Default::default();
        let f = files.clone();
        std::thread::spawn(move || {
            for s in l.incoming() {
                let mut s = s.unwrap();
                let mut r = BufReader::new(s.try_clone().unwrap());
                let mut head = Vec::new();
                loop { let mut x = String::new(); r.read_line(&mut x).unwrap(); if x.trim().is_empty() { break } head.push(x.trim().to_string()); }
                let h = |n: &str| head.iter().find_map(|l| l.split_once(": ").filter(|(k, _)| k.eq_ignore_ascii_case(n)).map(|(_, v)| v.to_string()));
                let mut body = vec![0; h("Content-Length").and_then(|n| n.parse().ok()).unwrap_or(0)];
                r.read_exact(&mut body).unwrap();
                let body = String::from_utf8(body).unwrap();
                let mut w = head[0].split(' ');
                let (m, path) = (w.next().unwrap_or("").to_string(), w.next().unwrap_or("").to_string());
                let mut g = f.lock().unwrap();
                g.2.push(format!("{m} {path}"));
                let ms = |x: String| (207, String::new(), format!("<?xml version=\"1.0\"?><D:multistatus xmlns:D=\"DAV:\" xmlns:C=\"urn:ietf:params:xml:ns:caldav\">{x}</D:multistatus>"));
                let row = |p: &str, x: String| format!("<D:response><D:href>{p}</D:href><D:propstat><D:prop>{x}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>");
                let ok = h("Authorization").as_deref() == Some(&format!("Basic {}", B64.encode("moi:secret")));
                let (code, extra, out) = if path == "/feed.ics" { (200, String::new(), "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n".into()) }
                    else if !ok { (401, String::new(), String::new()) }
                    else if path == "/.well-known/caldav" { (301, "Location: /dav/\r\n".into(), String::new()) }
                    else if path == "/ailleurs/" { (302, "Location: http://127.0.0.2:9/vol\r\n".into(), String::new()) }
                    else if path == "/dav/" { ms(row(&path, "<D:current-user-principal><D:href>/u/</D:href></D:current-user-principal>".into())) }
                    else if path == "/u/" { ms(row(&path, "<C:calendar-home-set><D:href>/h/</D:href></C:calendar-home-set>".into())) }
                    else if path == "/h/" { ms(row("/h/", "<D:resourcetype><D:collection/></D:resourcetype>".into())
                        + &row("/h/cal/", "<D:resourcetype><D:collection/><C:calendar/></D:resourcetype><D:displayname>Maison &amp; co</D:displayname><C:supported-calendar-component-set><C:comp name=\"VEVENT\"/></C:supported-calendar-component-set>".into())
                        + &row("/h/todo/", "<D:resourcetype><D:collection/><C:calendar/></D:resourcetype><C:supported-calendar-component-set><C:comp name=\"VTODO\"/></C:supported-calendar-component-set>".into())) }
                    else if m == "PROPFIND" { let x: String = g.0.iter().map(|(p, (_, e))| row(p, format!("<D:getetag>\"{e}\"</D:getetag><D:resourcetype/>"))).collect(); ms(row("/h/cal/", "<D:resourcetype><D:collection/><C:calendar/></D:resourcetype>".into()) + &x) }
                    else if m == "REPORT" { let x: String = g.0.iter().filter(|(p, _)| body.contains(&format!(">{p}<"))).map(|(p, (t, e))| row(p, format!("<D:getetag>\"{e}\"</D:getetag><C:calendar-data><![CDATA[{t}]]></C:calendar-data>"))).collect(); ms(x) }
                    else {
                        let now = g.0.get(&path).map(|x| format!("\"{}\"", x.1));
                        let pass = match h("If-Match") { Some(e) => now.as_deref() == Some(e.as_str()), None => h("If-None-Match").is_none() || now.is_none() };
                        if !pass { (412, String::new(), String::new()) }
                        else if m == "DELETE" { g.0.remove(&path); (204, String::new(), String::new()) }
                        else { g.1 += 1; let e = g.1; g.0.insert(path.clone(), (body, e)); (201, format!("ETag: \"{e}\"\r\n"), String::new()) }
                    };
                // Cut in pieces, as real servers do.
                let mut a = format!("HTTP/1.1 {code} X\r\n{extra}Transfer-Encoding: chunked\r\n\r\n").into_bytes();
                if code == 204 { a = b"HTTP/1.1 204 X\r\n\r\n".to_vec(); } else {
                    for c in out.as_bytes().chunks(50) { a.extend(format!("{:x}\r\n", c.len()).bytes()); a.extend(c); a.extend(b"\r\n"); }
                    a.extend(b"0\r\n\r\n");
                }
                let _ = s.write_all(&a);
            }
        });
        (base, files)
    }

    fn me(base: &Url) -> Secret {
        Secret { url: base.to_string(), user: "moi".into(), password: "secret".into() }
    }

    #[test]
    fn finds_the_calendar_and_protects_each_version() {
        let (base, files) = server();
        let s = me(&base);
        let cals = discover(&s).unwrap();
        assert_eq!(cals.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), ["Maison & co"]);
        let cal: Url = cals[0].url.parse().unwrap();
        let href = cal.join("a.ics").unwrap().to_string();
        let a = put(&s, &cal, &href, "BEGIN:VCALENDAR é", None).unwrap();
        assert_eq!((a.status.as_str(), a.etag.as_str()), ("ok", "\"1\""));
        assert_eq!(put(&s, &cal, &href, "x", None).unwrap().status, "conflict");
        let b = put(&s, &cal, &href, "v2", Some(&a.etag)).unwrap();
        assert_eq!(put(&s, &cal, &href, "v3", Some(&a.etag)).unwrap().status, "conflict");
        let l = list(&s, &cal).unwrap();
        assert_eq!(l.iter().map(|r| (r.href.as_str(), r.etag.as_str())).collect::<Vec<_>>(), [(href.as_str(), b.etag.as_str())]);
        assert_eq!(get(&s, &cal, &[href.clone()]).unwrap()[0].ics, "v2");
        assert_eq!(delete(&s, &cal, &href, &a.etag).unwrap().status, "conflict");
        assert_eq!(files.lock().unwrap().0.len(), 1);
        assert_eq!(delete(&s, &cal, &href, &b.etag).unwrap().status, "ok");
        assert_eq!(put(&s, &cal, &href, "x", Some("")).unwrap().status, "refused");
        assert_eq!(read_feed(&Secret { url: base.join("feed.ics").unwrap().to_string(), ..Default::default() }).unwrap().len(), 32);
    }

    #[test]
    fn password_never_goes_elsewhere() {
        let (base, _) = server();
        let s = me(&base);
        assert!(discover(&Secret { password: "faux".into(), ..s.clone() }).unwrap_err().contains("refusé"));
        assert!(call(&s, "GET", &base.join("/ailleurs/").unwrap(), &[], "").unwrap_err().contains("autre serveur"));
        let cal = base.join("/h/cal/").unwrap();
        for bad in ["http://127.0.0.1:1/h/cal/a.ics", "https://evil.example/h/cal/a.ics"] {
            assert!(inside(&cal, bad).is_err());
        }
        assert!(inside(&cal, base.join("/h/autre/a.ics").unwrap().as_str()).is_err());
        assert!(inside(&cal, &format!("{cal}../autre/a.ics")).is_err());
        let u = |x: &str| x.parse::<Url>().unwrap();
        assert!(trusted(&u("https://caldav.icloud.com/"), &u("https://p42-caldav.icloud.com/")));
        assert!(!trusted(&u("https://caldav.icloud.com/"), &u("https://icloud.com.evil.example/")));
        assert!(!trusted(&u("https://dav.example.com/"), &u("https://www.example.com/")));
    }

    #[test]
    fn only_encrypted_addresses() {
        assert!(read_url("http://exemple.fr/cal").is_err());
        assert!(read_url("ftp://exemple.fr").is_err());
        assert!(read_url("https://moi:secret@exemple.fr").is_err());
        assert_eq!(read_url("webcal://exemple.fr/a.ics").unwrap().as_str(), "https://exemple.fr/a.ics");
        assert_eq!(read_url("caldav.icloud.com").unwrap().as_str(), "https://caldav.icloud.com/");
    }

    #[test]
    fn a_cut_answer_is_an_error_and_not_a_short_list() {
        let u: Url = "http://127.0.0.1/".parse().unwrap();
        let cut = b"HTTP/1.1 207 X\r\nContent-Length: 500\r\n\r\n<a>".as_slice();
        assert!(read_reply(BufReader::new(cut), &u).is_err());
        assert!(parse_xml("<a><b></b>").is_err());
        assert!(same_path("/a%40b.ics", "/a@b.ics") && !same_path("/a", "/b"));
    }
}
