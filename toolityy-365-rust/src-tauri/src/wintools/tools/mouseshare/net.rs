//! Encrypted links between paired PC, with the Noise protocol (crate `snow`).
//!
//! Pairing: Noise XXpsk3, where the secret comes from a random code of 130 bits read on one screen
//! and typed on the other. It only serves to exchange the permanent keys of the two PC.
//! Every later link: Noise IK between these keys, so an unknown PC gets no answer at all.
//! Each message has its own counter (never sent, never reused): a message that is repeated, moved
//! or changed cannot be read, and the link closes.

use super::msg::Msg;
use rand::Rng;
use sha2::Digest;
use snow::{Builder, HandshakeState, StatelessTransportState};
use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, Shutdown, SocketAddr, SocketAddrV4, TcpListener, TcpStream, ToSocketAddrs};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering::SeqCst};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

pub const PORT: u16 = 47815;
pub type Key = [u8; 32];

const PAIR: &str = "Noise_XXpsk3_25519_ChaChaPoly_BLAKE2s";
const TALK: &str = "Noise_IK_25519_ChaChaPoly_BLAKE2s";
/// First bytes of a connection, also mixed in the encryption. The last one is the kind.
const HEAD: [u8; 6] = *b"TSMS1\0";
const HANDSHAKE: Duration = Duration::from_secs(6);
const SILENCE: Duration = Duration::from_millis(3500);
const PING: Duration = Duration::from_millis(1000);
const CODE_LIFE: Duration = Duration::from_secs(600);
const TRIES: u8 = 5;
/// Connections that have not proved who they are, at the same time.
const STRANGERS: usize = 4;
const LETTERS: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// What the rest of the tool does with the links.
pub trait Host: Send + Sync + 'static {
    fn trusted(&self, peer: &Key) -> bool;
    fn hello(&self, peer: &Key) -> Msg;
    /// Keeps the new PC. `addr` is set on the side that typed the code.
    fn paired(&self, peer: Key, name: &str, addr: Option<&str>) -> Result<(), String>;
    fn up(&self, link: &Arc<Link>, hello: Msg);
    fn down(&self, link: &Arc<Link>);
    fn message(&self, link: &Arc<Link>, m: Msg);
}

/// 26 characters, in groups; no letter that looks like a digit.
pub fn new_code() -> String {
    let mut r = rand::rngs::OsRng;
    let c: String = (0..26).map(|_| char::from(LETTERS[r.gen_range(0..32)])).collect();
    c.as_bytes().chunks(5).map(|g| std::str::from_utf8(g).unwrap_or("")).collect::<Vec<_>>().join("-")
}

/// The shared secret of a code as typed. None when it cannot be a code.
fn secret_of(code: &str) -> Option<Key> {
    let c: String = code.chars().filter(|c| !c.is_whitespace() && *c != '-').map(|c| match c.to_ascii_uppercase() { 'O' => '0', 'I' | 'L' => '1', c => c }).collect();
    (c.len() == 26 && c.bytes().all(|b| LETTERS.contains(&b))).then(|| sha2::Sha256::digest(format!("Toolityy mouseshare code 1:{c}")).into())
}

pub fn new_keys() -> Option<(Key, Key)> {
    let k = Builder::new(TALK.parse().ok()?).generate_keypair().ok()?;
    Some((k.private.try_into().ok()?, k.public.try_into().ok()?))
}

/// Home and office networks only.
pub fn is_private(ip: IpAddr) -> bool {
    match ip { IpAddr::V4(a) => a.is_private() || a.is_link_local(), IpAddr::V6(a) => a.to_ipv4_mapped().map(|a| is_private(a.into())).unwrap_or(false) }
}

struct Queue { fast: VecDeque<Msg>, bulk: VecDeque<Msg> }

/// One PC that is connected.
pub struct Link {
    pub peer: Key,
    pub id: u64,
    sock: TcpStream,
    queue: Mutex<Queue>,
    wake: Condvar,
    closed: AtomicBool,
}

impl Link {
    pub fn is_open(&self) -> bool { !self.closed.load(SeqCst) }

    /// Never waits: called from the mouse and keyboard hooks.
    pub fn send(&self, m: Msg) {
        if !self.is_open() { return; }
        let mut q = lock(&self.queue);
        // Moves that wait are added together.
        if let (Msg::Move { dx, dy }, Some(Msg::Move { dx: a, dy: b })) = (&m, q.fast.back_mut()) {
            if let (Some(x), Some(y)) = (a.checked_add(*dx), b.checked_add(*dy)) { (*a, *b) = (x, y); return; }
        }
        if q.fast.len() > 5000 { drop(q); return self.close(); }
        q.fast.push_back(m);
        drop(q);
        self.wake.notify_all();
    }

    /// Waits for room. False when the link is closed.
    pub fn send_bulk(&self, m: Msg) -> bool {
        let mut q = lock(&self.queue);
        while q.bulk.len() >= 4 {
            if !self.is_open() { return false; }
            q = self.wake.wait_timeout(q, Duration::from_millis(200)).unwrap_or_else(|e| e.into_inner()).0;
        }
        q.bulk.push_back(m);
        drop(q);
        self.wake.notify_all();
        self.is_open()
    }

    pub fn close(&self) {
        self.closed.store(true, SeqCst);
        let _ = self.sock.shutdown(Shutdown::Both);
        self.wake.notify_all();
    }

    fn write(&self, t: &StatelessTransportState) {
        let mut buf = vec![0u8; 65_535];
        let mut sock = &self.sock;
        for n in 0u64.. {
            let m = {
                let mut q = lock(&self.queue);
                let end = Instant::now() + PING;
                loop {
                    if !self.is_open() { return; }
                    if let Some(m) = q.fast.pop_front().or_else(|| q.bulk.pop_front()) { break m; }
                    let left = end.saturating_duration_since(Instant::now());
                    if left.is_zero() { break Msg::Ping; }
                    q = self.wake.wait_timeout(q, left).unwrap_or_else(|e| e.into_inner()).0;
                }
            };
            if m.is_bulk() { self.wake.notify_all(); }
            let Ok(len) = t.write_message(n, &m.encode(), &mut buf[2..]) else { break };
            buf[..2].copy_from_slice(&(len as u16).to_be_bytes());
            if sock.write_all(&buf[..len + 2]).is_err() { break; }
        }
        self.close();
    }
}

/// One message, whole, before `end`: a slow sender cannot hold a place.
fn read_frame(mut s: &TcpStream, most: usize, end: Instant) -> std::io::Result<Vec<u8>> {
    let mut fill = |b: &mut [u8]| -> std::io::Result<()> {
        let mut got = 0;
        while got < b.len() {
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() { return Err(std::io::ErrorKind::TimedOut.into()); }
            s.set_read_timeout(Some(left))?;
            match s.read(&mut b[got..])? { 0 => return Err(std::io::ErrorKind::UnexpectedEof.into()), n => got += n }
        }
        Ok(())
    };
    let mut n = [0; 2];
    fill(&mut n)?;
    let n = u16::from_be_bytes(n) as usize;
    if n < 16 || n > most { return Err(std::io::ErrorKind::InvalidData.into()); }
    let mut b = vec![0; n];
    fill(&mut b)?;
    Ok(b)
}

fn write_frame(mut s: &TcpStream, b: &[u8]) -> std::io::Result<()> {
    s.write_all(&[&(b.len() as u16).to_be_bytes()[..], b].concat())
}

const BROKEN: &str = "L’autre PC ne répond pas comme prévu. Vérifiez que l’outil y est activé.";

fn say(h: &mut HandshakeState, s: &TcpStream, payload: &[u8]) -> Result<(), String> {
    let mut b = [0; 1024];
    let n = h.write_message(payload, &mut b).map_err(|_| BROKEN)?;
    write_frame(s, &b[..n]).map_err(|_| BROKEN.into())
}

fn hear(h: &mut HandshakeState, s: &TcpStream, end: Instant) -> Result<Vec<u8>, String> {
    let b = read_frame(s, 1024, end).map_err(|_| BROKEN)?;
    let mut o = vec![0; 1024];
    let n = h.read_message(&b, &mut o).map_err(|_| "Ce code n’est pas le bon.")?;
    o.truncate(n);
    Ok(o)
}

struct Code { secret: Key, end: Instant, tries: u8 }

struct Inner {
    host: Arc<dyn Host>,
    secret: Key,
    name: String,
    port: u16,
    /// Tests only: 127.0.0.1 counts as private.
    here: bool,
    stop: AtomicBool,
    code: Mutex<Option<Code>>,
    listeners: Mutex<HashMap<Ipv4Addr, (SocketAddr, Arc<AtomicBool>)>>,
    links: Mutex<HashMap<Key, Arc<Link>>>,
    strangers: AtomicUsize,
    next: AtomicU64,
}

#[derive(Clone)]
pub struct Node(Arc<Inner>);

impl Node {
    pub fn new(host: Arc<dyn Host>, secret: Key, name: String, port: u16, here: bool) -> Node {
        Node(Arc::new(Inner { host, secret, name, port, here, stop: AtomicBool::new(false), code: Mutex::new(None), listeners: Mutex::default(), links: Mutex::default(), strangers: AtomicUsize::new(0), next: AtomicU64::new(1) }))
    }

    /// A new code to type on the other PC. The one before stops working.
    pub fn open_pairing(&self) -> String {
        let c = new_code();
        *lock(&self.0.code) = secret_of(&c).map(|secret| Code { secret, end: Instant::now() + CODE_LIFE, tries: 0 });
        c
    }

    pub fn close_pairing(&self) { *lock(&self.0.code) = None; }

    pub fn pairing(&self) -> bool { lock(&self.0.code).as_ref().map(|c| c.end > Instant::now()).unwrap_or(false) }

    pub fn link(&self, peer: &Key) -> Option<Arc<Link>> { lock(&self.0.links).get(peer).cloned() }

    /// Closes the link with a PC that is no longer wanted.
    pub fn drop_peer(&self, peer: &Key) { if let Some(l) = self.link(peer) { l.close(); } }

    /// Listens on these addresses, and only these. Returns those that could not be opened.
    pub fn listen(&self, addrs: &[Ipv4Addr]) -> Vec<Ipv4Addr> {
        let mut l = lock(&self.0.listeners);
        l.retain(|a, (at, stop)| {
            let keep = addrs.contains(a);
            if !keep { stop.store(true, SeqCst); wake(*at); }
            keep
        });
        let mut bad = vec![];
        for a in addrs {
            if l.contains_key(a) || self.0.stop.load(SeqCst) || !(is_private((*a).into()) || self.0.here && a.is_loopback()) { continue; }
            let Ok(sock) = TcpListener::bind(SocketAddrV4::new(*a, self.0.port)) else { bad.push(*a); continue };
            let Ok(at) = sock.local_addr() else { continue };
            let stop = Arc::new(AtomicBool::new(false));
            l.insert(*a, (at, stop.clone()));
            let n = self.clone();
            std::thread::spawn(move || n.accept(sock, stop));
        }
        bad
    }

    #[cfg(test)]
    pub fn port(&self) -> u16 { lock(&self.0.listeners).values().next().map(|l| l.0.port()).unwrap_or(0) }

    pub fn stop(&self) {
        self.0.stop.store(true, SeqCst);
        self.close_pairing();
        for (_, (at, stop)) in lock(&self.0.listeners).drain() { stop.store(true, SeqCst); wake(at); }
        let links: Vec<_> = lock(&self.0.links).values().cloned().collect();
        links.iter().for_each(|l| l.close());
    }

    fn accept(&self, sock: TcpListener, stop: Arc<AtomicBool>) {
        loop {
            let r = sock.accept();
            if stop.load(SeqCst) { return; }
            let Ok((s, from)) = r else { std::thread::sleep(Duration::from_millis(300)); continue };
            if !(is_private(from.ip()) || self.0.here && from.ip().is_loopback()) { continue; }
            if self.0.strangers.fetch_add(1, SeqCst) >= STRANGERS { self.0.strangers.fetch_sub(1, SeqCst); continue; }
            let n = self.clone();
            std::thread::spawn(move || {
                let r = n.answer(&s);
                n.0.strangers.fetch_sub(1, SeqCst);
                if let Ok(Some((t, peer))) = r { n.run(s, t, peer, HANDSHAKE); }
            });
        }
    }

    /// The other PC called. Some when it proved to be one of ours.
    fn answer(&self, s: &TcpStream) -> Result<Option<(StatelessTransportState, Key)>, String> {
        let end = Instant::now() + HANDSHAKE;
        let _ = s.set_write_timeout(Some(HANDSHAKE));
        let _ = s.set_nodelay(true);
        let head = {
            // Same rules as any message: whole, and in time.
            let mut b = [0u8; 6];
            let mut got = 0;
            while got < 6 {
                let left = end.saturating_duration_since(Instant::now());
                if left.is_zero() { return Err(BROKEN.into()); }
                let _ = s.set_read_timeout(Some(left));
                match (&*s).read(&mut b[got..]) { Ok(n) if n > 0 => got += n, _ => return Err(BROKEN.into()) }
            }
            b
        };
        if head[..5] != HEAD[..5] { return Err(BROKEN.into()); }
        match head[5] {
            0 => {
                let mut h = Builder::new(TALK.parse().map_err(|_| BROKEN)?).local_private_key(&self.0.secret).prologue(&head).build_responder().map_err(|_| BROKEN)?;
                hear(&mut h, s, end)?;
                let peer: Key = h.get_remote_static().and_then(|k| k.try_into().ok()).ok_or(BROKEN)?;
                if !self.0.host.trusted(&peer) { return Err(BROKEN.into()); }
                say(&mut h, s, &[])?;
                Ok(Some((h.into_stateless_transport_mode().map_err(|_| BROKEN)?, peer)))
            }
            1 => {
                let secret = lock(&self.0.code).as_ref().filter(|c| c.end > Instant::now()).map(|c| c.secret).ok_or(BROKEN)?;
                let mut h = Builder::new(PAIR.parse().map_err(|_| BROKEN)?).local_private_key(&self.0.secret).psk(3, &secret).prologue(&head).build_responder().map_err(|_| BROKEN)?;
                hear(&mut h, s, end)?;
                say(&mut h, s, &[])?;
                let b = read_frame(s, 1024, end).map_err(|_| BROKEN)?;
                let mut o = vec![0; 1024];
                let mut code = lock(&self.0.code);
                // Another try may have used the code meanwhile.
                if code.as_ref().map(|c| c.secret) != Some(secret) { return Err(BROKEN.into()); }
                let Ok(n) = h.read_message(&b, &mut o) else {
                    // Wrong code: a few tries only, then a new one is needed.
                    if let Some(c) = code.as_mut() { c.tries += 1; if c.tries >= TRIES { *code = None; } }
                    return Err(BROKEN.into());
                };
                *code = None;
                drop(code);
                let peer: Key = h.get_remote_static().and_then(|k| k.try_into().ok()).ok_or(BROKEN)?;
                let Some(Msg::Hello { name, .. }) = Msg::decode(&o[..n]) else { return Err(BROKEN.into()) };
                self.0.host.paired(peer, &name, None)?;
                let t = h.into_stateless_transport_mode().map_err(|_| BROKEN)?;
                let mut b = [0; 1024];
                let n = t.write_message(0, &Msg::Hello { name: self.0.name.clone(), side: 0 }.encode(), &mut b).map_err(|_| BROKEN)?;
                write_frame(s, &b[..n]).map_err(|_| BROKEN)?;
                // Lets the other side read the answer before the connection closes.
                let _ = read_frame(s, 1024, end);
                Ok(None)
            }
            _ => Err(BROKEN.into()),
        }
    }

    fn connect(&self, addr: &str, kind: u8) -> Result<(TcpStream, [u8; 6]), String> {
        let bad = "Adresse introuvable. Écrivez le nom ou l’adresse affichés sur l’autre PC.";
        let a = addr.trim();
        if a.is_empty() || a.len() > 100 || a.contains(['/', '\\', '@', ' ']) { return Err(bad.into()); }
        let full = if self.0.here && a.contains(':') { a.to_string() } else { format!("{a}:{}", self.0.port) };
        let all: Vec<SocketAddr> = full.to_socket_addrs().map_err(|_| bad)?.filter(|x| x.is_ipv4() && (is_private(x.ip()) || self.0.here && x.ip().is_loopback())).take(4).collect();
        if all.is_empty() { return Err("Seuls les PC du même réseau local peuvent être reliés.".into()); }
        let s = all.iter().find_map(|x| TcpStream::connect_timeout(x, Duration::from_secs(3)).ok()).ok_or("L’autre PC ne répond pas. Vérifiez que l’outil y est activé et que le pare-feu l’autorise.")?;
        let _ = s.set_nodelay(true);
        let _ = s.set_write_timeout(Some(HANDSHAKE));
        let mut head = HEAD;
        head[5] = kind;
        (&s).write_all(&head).map_err(|_| BROKEN)?;
        Ok((s, head))
    }

    /// Uses the code shown on the other PC. Returns its name.
    pub fn pair(&self, addr: &str, code: &str) -> Result<String, String> {
        let secret = secret_of(code).ok_or("Ce code n’est pas complet : il a 26 lettres et chiffres.")?;
        let (s, head) = self.connect(addr, 1)?;
        let end = Instant::now() + HANDSHAKE;
        let mut h = Builder::new(PAIR.parse().map_err(|_| BROKEN)?).local_private_key(&self.0.secret).psk(3, &secret).prologue(&head).build_initiator().map_err(|_| BROKEN)?;
        say(&mut h, &s, &[])?;
        hear(&mut h, &s, end).map_err(|_| "L’autre PC n’attend pas de code. Demandez-lui un nouveau code.")?;
        say(&mut h, &s, &Msg::Hello { name: self.0.name.clone(), side: 0 }.encode())?;
        let peer: Key = h.get_remote_static().and_then(|k| k.try_into().ok()).ok_or(BROKEN)?;
        let t = h.into_stateless_transport_mode().map_err(|_| BROKEN)?;
        // Only a PC that knows the code can write this answer.
        let b = read_frame(&s, 1024, end).map_err(|_| "Ce code n’est pas le bon, ou il ne sert plus.")?;
        let mut o = vec![0; 1024];
        let n = t.read_message(0, &b, &mut o).map_err(|_| "Ce code n’est pas le bon.")?;
        let Some(Msg::Hello { name, .. }) = Msg::decode(&o[..n]) else { return Err(BROKEN.into()) };
        self.0.host.paired(peer, &name, Some(addr.trim()))?;
        Ok(name)
    }

    /// Calls a paired PC, then follows the link until it closes. Err when it could not be reached.
    pub fn dial(&self, peer: Key, addr: &str) -> Result<(), String> {
        let (s, head) = self.connect(addr, 0)?;
        let end = Instant::now() + HANDSHAKE;
        let mut h = Builder::new(TALK.parse().map_err(|_| BROKEN)?).local_private_key(&self.0.secret).remote_public_key(&peer).prologue(&head).build_initiator().map_err(|_| BROKEN)?;
        say(&mut h, &s, &[])?;
        hear(&mut h, &s, end)?;
        let t = h.into_stateless_transport_mode().map_err(|_| BROKEN)?;
        self.run(s, t, peer, HANDSHAKE);
        Ok(())
    }

    fn run(&self, s: TcpStream, t: StatelessTransportState, peer: Key, first: Duration) {
        let Ok(sock) = s.try_clone() else { return };
        let _ = s.set_write_timeout(Some(SILENCE));
        let link = Arc::new(Link { peer, id: self.0.next.fetch_add(1, SeqCst), sock, queue: Mutex::new(Queue { fast: VecDeque::new(), bulk: VecDeque::new() }), wake: Condvar::new(), closed: AtomicBool::new(false) });
        let t = Arc::new(t);
        link.send(self.0.host.hello(&peer));
        let writer = { let (l, t) = (link.clone(), t.clone()); std::thread::spawn(move || l.write(&t)) };
        let mut buf = vec![0; 65_535];
        let mut read = |n: u64, wait: Duration| -> Option<Msg> {
            let b = read_frame(&s, 65_535, Instant::now() + wait).ok()?;
            let len = t.read_message(n, &b, &mut buf).ok()?;
            Msg::decode(&buf[..len])
        };
        // A copy of an old call cannot write this first message: until then, nothing is believed.
        if let Some(hello @ Msg::Hello { .. }) = read(0, first) {
            if !self.0.stop.load(SeqCst) && self.0.host.trusted(&peer) {
                if let Some(old) = lock(&self.0.links).insert(peer, link.clone()) { old.close(); }
                self.0.host.up(&link, hello);
                // Checked again: the tool may have stopped just now.
                for n in 1u64.. {
                    if self.0.stop.load(SeqCst) { break; }
                    match read(n, SILENCE) { Some(Msg::Ping) => {} Some(Msg::Hello { .. }) | None => break, Some(m) => self.0.host.message(&link, m) }
                }
                link.close();
                let mut l = lock(&self.0.links);
                if l.get(&peer).map(|x| x.id == link.id).unwrap_or(false) { l.remove(&peer); }
                drop(l);
                self.0.host.down(&link);
            }
        }
        link.close();
        let _ = writer.join();
    }
}

/// Lets a waiting `accept` see that it must stop.
fn wake(at: SocketAddr) {
    std::thread::spawn(move || TcpStream::connect_timeout(&at, Duration::from_millis(500)));
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// A PC in memory: nothing is written, nothing touches Windows.
    #[derive(Default)]
    pub struct Fake { pub peers: Mutex<Vec<(Key, String, Option<String>)>>, pub log: Mutex<Vec<String>>, pub got: Mutex<Vec<Msg>> }

    impl Host for Fake {
        fn trusted(&self, p: &Key) -> bool { lock(&self.peers).iter().any(|x| x.0 == *p) }
        fn hello(&self, _: &Key) -> Msg { Msg::Hello { name: "x".into(), side: 0 } }
        fn paired(&self, p: Key, n: &str, a: Option<&str>) -> Result<(), String> { lock(&self.peers).push((p, n.into(), a.map(String::from))); Ok(()) }
        fn up(&self, _: &Arc<Link>, _: Msg) { lock(&self.log).push("up".into()); }
        fn down(&self, _: &Arc<Link>) { lock(&self.log).push("down".into()); }
        fn message(&self, _: &Arc<Link>, m: Msg) { lock(&self.got).push(m); }
    }

    pub fn wait(what: &str, f: impl Fn() -> bool) {
        let end = Instant::now() + Duration::from_secs(10);
        while !f() { assert!(Instant::now() < end, "{what}"); std::thread::sleep(Duration::from_millis(10)); }
    }

    fn node(name: &str) -> (Node, Arc<Fake>, Key) {
        let f = Arc::new(Fake::default());
        let (s, p) = new_keys().unwrap();
        let n = Node::new(f.clone(), s, name.into(), 0, true);
        assert!(n.listen(&[Ipv4Addr::LOCALHOST]).is_empty());
        (n, f, p)
    }

    fn call(n: &Node, peer: Key, at: String) { let n = n.clone(); std::thread::spawn(move || n.dial(peer, &at)); }

    #[test]
    fn code_is_strong_and_easy_to_type() {
        let c = new_code();
        assert_eq!((c.len(), c.matches('-').count()), (31, 5));
        assert_ne!(c, new_code());
        assert_eq!(secret_of(&c), secret_of(&c.to_lowercase().replace('-', " ")));
        assert_eq!(secret_of("oil00-00000-00000-00000-00000-0"), secret_of("01100000000000000000000000"));
        for bad in ["", "1234", "U1100-00000-00000-00000-00000-0", &format!("{c}1")] { assert!(secret_of(bad).is_none(), "{bad}"); }
    }

    #[test]
    fn only_private_addresses() {
        for a in ["192.168.1.4", "10.0.0.1", "172.16.0.9", "169.254.3.3"] { assert!(is_private(a.parse().unwrap()), "{a}"); }
        for a in ["8.8.8.8", "172.32.0.1", "0.0.0.0", "127.0.0.1", "100.64.0.1", "::1", "2001:db8::1", "::ffff:8.8.8.8"] { assert!(!is_private(a.parse().unwrap()), "{a}"); }
        let f = Arc::new(Fake::default());
        let n = Node::new(f, new_keys().unwrap().0, "x".into(), 0, false);
        n.listen(&[Ipv4Addr::LOCALHOST, Ipv4Addr::UNSPECIFIED]);
        assert!(lock(&n.0.listeners).is_empty());
        assert!(n.pair("8.8.8.8", &new_code()).unwrap_err().contains("réseau local"));
        assert!(n.pair("127.0.0.1", &new_code()).unwrap_err().contains("réseau local"));
    }

    #[test]
    fn pair_then_talk() {
        let ((a, fa, pa), (b, fb, pb)) = (node("Bureau"), node("Portable"));
        let at = format!("127.0.0.1:{}", a.port());
        assert!(b.pair(&at, &new_code()).is_err(), "no code is waited for");
        let code = a.open_pairing();
        assert_eq!(b.pair(&at, &code).unwrap(), "Bureau");
        assert_eq!(*lock(&fb.peers), [(pa, "Bureau".to_string(), Some(at.clone()))]);
        assert_eq!(*lock(&fa.peers), [(pb, "Portable".to_string(), None)]);
        assert!(!a.pairing() && b.pair(&at, &code).is_err(), "a code works once");
        call(&b, pa, at);
        wait("both up", || a.link(&pb).is_some() && b.link(&pa).is_some());
        let (la, lb) = (a.link(&pb).unwrap(), b.link(&pa).unwrap());
        lb.send(Msg::Key { vk: 65, scan: 30, ext: false, down: true });
        for i in 0..20u8 { assert!(la.send_bulk(Msg::Data(vec![i; 60_000]))); }
        la.send(Msg::Leave { pos: 7 });
        wait("messages", || lock(&fa.got).len() == 1 && lock(&fb.got).len() == 21);
        // The mouse passes in front of the files.
        assert!(lock(&fb.got).iter().position(|m| *m == Msg::Leave { pos: 7 }).unwrap() < 20);
        // Quiet for longer than the limit: the pings keep the link.
        std::thread::sleep(SILENCE + Duration::from_millis(500));
        assert!(la.is_open() && lb.is_open());
        b.stop();
        wait("down", || a.link(&pb).is_none());
        assert_eq!((lock(&fa.log).join(" "), lock(&fb.log).last().cloned()), ("up down".into(), Some("down".into())));
        a.stop();
    }

    #[test]
    fn wrong_codes_close_the_door() {
        let ((a, fa, _), (b, fb, _)) = (node("a"), node("b"));
        let at = format!("127.0.0.1:{}", a.port());
        let code = a.open_pairing();
        for _ in 0..TRIES { assert!(a.pairing()); assert!(b.pair(&at, &new_code()).is_err()); }
        wait("closed", || !a.pairing());
        assert!(b.pair(&at, &code).is_err() && lock(&fa.peers).is_empty() && lock(&fb.peers).is_empty());
        a.stop(); b.stop();
    }

    #[test]
    fn a_false_pc_learns_nothing_and_enters_nowhere() {
        // It pretends to be the PC with the code, without knowing the code.
        let ((liar, _, _), (b, fb, _)) = (node("faux"), node("b"));
        liar.open_pairing();
        assert!(b.pair(&format!("127.0.0.1:{}", liar.port()), &new_code()).is_err());
        assert!(lock(&fb.peers).is_empty());
        // Unknown key: no answer.
        let (a, fa, pa) = node("a");
        let at = format!("127.0.0.1:{}", a.port());
        assert!(liar.dial(pa, &at).is_err());
        // Known key, but not the PC that was expected.
        lock(&fa.peers).push((b_key(&b), "b".into(), None));
        let (_, wrong) = new_keys().unwrap();
        assert!(b.dial(wrong, &at).is_err());
        assert!(lock(&fa.log).is_empty() && lock(&fb.log).is_empty());
        a.stop(); b.stop(); liar.stop();
    }

    fn b_key(n: &Node) -> Key {
        // The public key, from the private one, through a handshake with ourselves.
        let (s, p) = new_keys().unwrap();
        let mut i = Builder::new(TALK.parse().unwrap()).local_private_key(&n.0.secret).remote_public_key(&p).build_initiator().unwrap();
        let mut r = Builder::new(TALK.parse().unwrap()).local_private_key(&s).build_responder().unwrap();
        let (mut m, mut o) = ([0; 200], [0; 200]);
        let l = i.write_message(&[], &mut m).unwrap();
        r.read_message(&m[..l], &mut o).unwrap();
        r.get_remote_static().unwrap().try_into().unwrap()
    }

    /// Copies everything between the two PC, as someone on the network would.
    fn relay(to: String, change: impl Fn(usize, &mut Vec<u8>) + Send + 'static) -> (String, Arc<Mutex<Vec<u8>>>) {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let at = l.local_addr().unwrap().to_string();
        let kept = Arc::new(Mutex::new(vec![]));
        let k = kept.clone();
        std::thread::spawn(move || {
            let (c, _) = l.accept().unwrap();
            let s = TcpStream::connect(to).unwrap();
            let (mut c2, mut s2) = (c.try_clone().unwrap(), s.try_clone().unwrap());
            std::thread::spawn(move || { let _ = std::io::copy(&mut s2, &mut c2); let _ = c2.shutdown(Shutdown::Both); });
            let (mut c, mut s, mut n) = (c, s, 0);
            let mut b = [0; 6];
            c.read_exact(&mut b).unwrap();
            s.write_all(&b).unwrap();
            lock(&k).extend(b);
            loop {
                let mut h = [0; 2];
                if c.read_exact(&mut h).is_err() { break; }
                let mut f = vec![0; u16::from_be_bytes(h) as usize];
                if c.read_exact(&mut f).is_err() { break; }
                lock(&k).extend(h); lock(&k).extend(&f);
                change(n, &mut f);
                n += 1;
                if s.write_all(&h).and_then(|_| s.write_all(&f)).is_err() { break; }
            }
            let _ = s.shutdown(Shutdown::Both);
        });
        (at, kept)
    }

    #[test]
    fn recorded_or_changed_traffic_is_refused() {
        let ((a, fa, pa), (b, fb, pb)) = (node("a"), node("b"));
        lock(&fa.peers).push((pb, "b".into(), None));
        lock(&fb.peers).push((pa, "a".into(), None));
        let at = format!("127.0.0.1:{}", a.port());
        let (via, kept) = relay(at.clone(), |_, _| {});
        call(&b, pa, via);
        wait("up", || b.link(&pa).is_some() && a.link(&pb).is_some());
        b.link(&pa).unwrap().send(Msg::Key { vk: 66, scan: 1, ext: false, down: true });
        wait("key", || lock(&fa.got).len() == 1);
        let tape = lock(&kept).clone();
        assert!(!tape.windows(5).any(|w| w == Msg::Key { vk: 66, scan: 1, ext: false, down: true }.encode().get(..5).unwrap()));
        b.drop_peer(&pa);
        wait("down", || a.link(&pb).is_none());
        // The whole conversation played again.
        let mut s = TcpStream::connect(&at).unwrap();
        let _ = s.write_all(&tape);
        std::thread::sleep(Duration::from_millis(400));
        assert_eq!((lock(&fa.got).len(), lock(&fa.log).join(" ")), (1, "up down".to_string()));
        // One bit changed in the third message.
        let (via, _) = relay(at, |n, f| if n == 2 { f[3] ^= 1; });
        call(&b, pa, via);
        wait("up again", || b.link(&pa).is_some());
        let l = b.link(&pa).unwrap();
        l.send(Msg::Release);
        wait("cut", || !l.is_open());
        assert_eq!(lock(&fa.got).len(), 1);
        a.stop(); b.stop();
    }

    #[test]
    fn noise_and_slow_callers_do_not_block() {
        let ((a, fa, pa), (b, fb, pb)) = (node("a"), node("b"));
        lock(&fa.peers).push((pb, "b".into(), None));
        lock(&fb.peers).push((pa, "a".into(), None));
        let at = format!("127.0.0.1:{}", a.port());
        for junk in [&b"GET / HTTP/1.1\r\n\r\n"[..], b"TSMS1\0\xff\xff", b"TSMS1\0\0\x01x", b"TSMS1\x07", b"TSMS1\x01\0\x20"] { let _ = TcpStream::connect(&at).unwrap().write_all(junk); }
        let quiet: Vec<_> = (0..STRANGERS + 3).map(|_| TcpStream::connect(&at).unwrap()).collect();
        std::thread::sleep(HANDSHAKE + Duration::from_millis(700));
        // Called again until it answers, as the tool does. The quiet ones are still connected.
        for _ in 0..10 {
            if a.link(&pb).is_some() { break; }
            call(&b, pa, at.clone());
            std::thread::sleep(Duration::from_millis(500));
        }
        assert!(a.link(&pb).is_some(), "still open");
        drop(quiet);
        assert!(lock(&fa.got).is_empty());
        a.stop(); b.stop();
    }

    #[test]
    fn moves_are_added_while_they_wait() {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let s = TcpStream::connect(l.local_addr().unwrap()).unwrap();
        let k = Link { peer: [0; 32], id: 1, sock: s, queue: Mutex::new(Queue { fast: VecDeque::new(), bulk: VecDeque::new() }), wake: Condvar::new(), closed: AtomicBool::new(false) };
        for m in [Msg::Move { dx: 1, dy: 2 }, Msg::Move { dx: 3, dy: -4 }, Msg::Button { b: 0, down: true }, Msg::Move { dx: 32_000, dy: 0 }, Msg::Move { dx: 32_000, dy: 0 }] { k.send(m); }
        assert_eq!(lock(&k.queue).fast, [Msg::Move { dx: 4, dy: -2 }, Msg::Button { b: 0, down: true }, Msg::Move { dx: 32_000, dy: 0 }, Msg::Move { dx: 32_000, dy: 0 }]);
        k.close();
        assert!(!k.send_bulk(Msg::End));
    }
}
