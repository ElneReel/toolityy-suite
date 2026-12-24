//! Mouse Without Borders: one mouse and one keyboard for several PC of the same network.
//!
//! `net` is the encrypted link, `guest` the PC that is driven, this file the PC that drives.

mod files;
mod guest;
mod msg;
mod net;

use super::super::engine::{self, KeyEvent, MouseEvent, Tool, OWN_INPUT};
use super::super::hotkey::Hotkey;
use super::super::overlay::Overlay;
use super::super::{config, effective_hotkey, screen};
use super::keyboard::{flash, is_down, notice, on_user_desktop};
use crate::store;
use guest::{crossed, entry, in_corner, opposite, part, Guest, Hands, Screen};
use msg::Msg;
use net::{Host, Key, Link, Node};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::net::Ipv4Addr;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::SeqCst};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use windows::Win32::Foundation::POINT;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::*;

const STORE: &str = "mouseshare";
/// Asked by the network threads, handled on the engine thread.
const EVENT: &str = "#event";

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// One PC that was paired.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
struct Peer {
    key: String,
    name: String,
    /// Where to call it; empty on the side that waits for the call.
    addr: String,
    /// Where it is for this PC: 0 nowhere, then left, right, top, bottom.
    side: u8,
    /// May it drive this PC?
    allow: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
struct Saved { secret: String, public: String, peers: Vec<Peer> }

/// Keys and PC, sealed with the protection of the application.
fn load() -> Result<Saved, String> {
    let v = store::read_json_value(STORE, Value::Null);
    let Some(enc) = v["enc"].as_str() else { return Ok(Saved::default()) };
    std::panic::catch_unwind(|| store::decrypt_secret(enc)).ok().filter(|t| !t.is_empty()).and_then(|t| serde_json::from_str(&t).ok()).ok_or_else(|| "Les PC reliés ne peuvent plus être lus. Reliez-les de nouveau.".into())
}

fn save(s: &Saved) -> Result<(), String> {
    let t = serde_json::to_string(s).map_err(|e| e.to_string())?;
    let enc = std::panic::catch_unwind(|| store::encrypt_secret(&t)).ok().filter(|t| !t.is_empty()).ok_or("Impossible de protéger les clés sur ce PC.")?;
    store::write_json_value(STORE, &json!({ "enc": enc }))
}

fn key_of(t: &str) -> Option<Key> { hex::decode(t).ok()?.try_into().ok() }

#[derive(Debug, Clone, Copy, PartialEq)]
enum Edge { Always, Ctrl, Shift, Off }

#[derive(Debug, Clone)]
struct Opts { edge: Edge, corners: bool, games: bool, clipboard: bool, files: bool, max: u64 }

fn read_opts(v: &Value) -> Opts {
    let on = |k: &str, d: bool| v[k].as_bool().unwrap_or(d);
    Opts {
        edge: match v["edge"].as_str() { Some("ctrl") => Edge::Ctrl, Some("shift") => Edge::Shift, Some("off") => Edge::Off, _ => Edge::Always },
        corners: on("corners", true), games: on("games", false), clipboard: on("clipboard", true), files: on("files", true),
        max: v["maxMb"].as_u64().unwrap_or(100).clamp(1, 1000) << 20,
    }
}

enum Event { Leave { link: u64, pos: u16 }, Refused { link: u64 }, Links }

/// What the network threads and the engine thread share.
struct Shared {
    saved: Mutex<Saved>,
    opts: Mutex<Opts>,
    /// Never locked by the engine thread while it runs: sending input waits for its hooks.
    guest: Mutex<Guest<Windows>>,
    /// Link that drives this PC, 0 for none.
    driver: AtomicU64,
    inbox: Mutex<Option<(u64, files::Inbox)>>,
    events: Mutex<Vec<Event>>,
    code: Mutex<Option<String>>,
    /// Clipboard number that each PC already has.
    seen: Mutex<HashMap<Key, u32>>,
    stop: AtomicBool,
    problem: Mutex<String>,
}

struct Running { shared: Arc<Shared>, node: Node }

impl Running {
    /// Takes this PC back from the one that drives it.
    fn dismiss(&self, l: &Link) {
        if self.shared.guest(|g| g.gone(Some(l.id))).0 { l.send(Msg::Leave { pos: 32_768 }); }
        self.shared.event(Event::Links);
    }
}

static RUNNING: Mutex<Option<Arc<Running>>> = Mutex::new(None);

fn running() -> Option<Arc<Running>> { lock(&RUNNING).clone() }

/// Wakes the engine thread, which also puts the hooks on or off.
fn poke() {
    engine::post(Box::new(|e| {
        if let Some(t) = e.active.get_mut("mouseshare") { t.on_hotkey(EVENT); }
        e.sync();
    }));
    if let Some(app) = engine::app() {
        use tauri::Emitter;
        let _ = app.emit("wt-mouseshare", ());
    }
}

fn my_name() -> String {
    std::env::var("COMPUTERNAME").ok().filter(|n| !n.trim().is_empty()).unwrap_or_else(|| "PC".into())
}

/// Addresses of this PC on home and office networks.
pub fn addresses() -> Vec<Ipv4Addr> {
    let n = sysinfo::Networks::new_with_refreshed_list();
    let mut l: Vec<Ipv4Addr> = n.values().flat_map(|d| d.ip_networks()).filter_map(|i| match i.addr { std::net::IpAddr::V4(a) if net::is_private(a.into()) => Some(a), _ => None }).collect();
    l.sort_by_key(|a| (a.is_link_local(), *a));
    l.dedup();
    l
}

impl Shared {
    fn peer(&self, k: &Key) -> Option<Peer> {
        let h = hex::encode(k);
        lock(&self.saved).peers.iter().find(|p| p.key == h).cloned()
    }

    fn change(&self, f: impl FnOnce(&mut Saved)) -> Result<(), String> {
        let mut s = lock(&self.saved);
        let mut new = s.clone();
        f(&mut new);
        if new != *s { save(&new)?; *s = new; }
        Ok(())
    }

    fn driver(&self) -> Option<u64> { Some(self.driver.load(SeqCst)).filter(|d| *d != 0) }

    /// Changes the PC that is driven, and tells whether the driver changed.
    fn guest<R>(&self, f: impl FnOnce(&mut Guest<Windows>) -> R) -> (R, bool) {
        let mut g = lock(&self.guest);
        let r = f(&mut g);
        let now = g.driver().unwrap_or(0);
        (r, self.driver.swap(now, SeqCst) != now)
    }

    fn event(&self, e: Event) {
        lock(&self.events).push(e);
        poke();
    }
}

/// Only one PC per side.
fn place(s: &mut Saved, key: &str, side: u8) {
    for p in &mut s.peers {
        if p.key == key { p.side = side; } else if side != 0 && p.side == side { p.side = 0; }
    }
}

/// The first free side, right first.
fn free_side(s: &Saved) -> u8 {
    [guest::RIGHT, guest::LEFT, guest::TOP, guest::BOTTOM].into_iter().find(|x| s.peers.iter().all(|p| p.side != *x)).unwrap_or(0)
}

/// A new PC, or a known one paired again.
fn add(s: &mut Saved, key: &str, name: &str, addr: Option<&str>) {
    let name: String = name.chars().filter(|c| !c.is_control()).take(64).collect();
    let old = s.peers.iter().position(|p| p.key == key).map(|i| s.peers.remove(i));
    // The side that typed the code chooses; the other one follows.
    let side = old.as_ref().map(|o| o.side).unwrap_or_else(|| if addr.is_some() { free_side(s) } else { 0 });
    s.peers.push(Peer { key: key.into(), name: if name.trim().is_empty() { "PC".into() } else { name }, addr: addr.unwrap_or("").into(), side, allow: old.map(|o| o.allow).unwrap_or(true) });
}

impl Host for Shared {
    fn trusted(&self, k: &Key) -> bool { self.peer(k).is_some() }

    fn hello(&self, k: &Key) -> Msg { Msg::Hello { name: my_name(), side: self.peer(k).map(|p| p.side).unwrap_or(0) } }

    fn paired(&self, k: Key, name: &str, addr: Option<&str>) -> Result<(), String> {
        let h = hex::encode(k);
        self.change(|s| add(s, &h, name, addr))?;
        *lock(&self.code) = None;
        lock(&self.problem).clear();
        self.event(Event::Links);
        flash(&format!("{name} est relié à ce PC"));
        Ok(())
    }

    fn up(&self, link: &Arc<Link>, hello: Msg) {
        if let Msg::Hello { name, side } = hello {
            let h = hex::encode(link.peer);
            let _ = self.change(|s| {
                let Some(p) = s.peers.iter_mut().find(|p| p.key == h) else { return };
                let name: String = name.chars().filter(|c| !c.is_control()).collect();
                if !name.trim().is_empty() { p.name = name; }
                // Not placed yet: take the place that matches the other PC.
                if p.side == 0 && side != 0 { place(s, &h, opposite(side)); }
            });
        }
        self.event(Event::Links);
    }

    fn down(&self, link: &Arc<Link>) {
        self.guest(|g| g.gone(Some(link.id)));
        let mut i = lock(&self.inbox);
        if i.as_ref().map(|i| i.0 == link.id).unwrap_or(false) { *i = None; }
        drop(i);
        self.event(Event::Links);
    }

    fn message(&self, link: &Arc<Link>, m: Msg) {
        let Some(peer) = self.peer(&link.peer) else { return link.close() };
        match m {
            Msg::Leave { pos } => self.event(Event::Leave { link: link.id, pos }),
            Msg::No => self.event(Event::Refused { link: link.id }),
            Msg::Place { side } => { let _ = self.change(|s| place(s, &peer.key, opposite(side))); self.event(Event::Links); }
            m if m.is_bulk() => {
                let o = lock(&self.opts).clone();
                if !peer.allow || !o.clipboard { return; }
                let mut i = lock(&self.inbox);
                if i.as_ref().map(|i| i.0 != link.id).unwrap_or(true) { *i = Some((link.id, files::Inbox::new(if o.files { o.max } else { 0 }))); }
                let done = i.as_mut().and_then(|i| i.1.take(m));
                drop(i);
                if let Some(d) = done { if let Ok(n) = files::put(d) { lock(&self.seen).insert(link.peer, n); } }
            }
            m => {
                let was = self.driver();
                let (answer, changed) = self.guest(|g| g.handle(link.id, peer.allow, &m));
                if changed {
                    self.event(Event::Links);
                    // Back on the other PC: what was copied here goes with the mouse.
                    if was == Some(link.id) { files::give(link.clone(), &lock(&self.opts), &self.seen); }
                }
                if let Some(a) = answer { link.send(a); }
            }
        }
    }
}

/// The real mouse and keyboard of this PC.
struct Windows;

fn send(i: INPUT_0, kind: INPUT_TYPE) {
    unsafe { SendInput(&[INPUT { r#type: kind, Anonymous: i }], std::mem::size_of::<INPUT>() as i32); }
}

fn mouse(dx: i32, dy: i32, data: i32, f: MOUSE_EVENT_FLAGS) {
    send(INPUT_0 { mi: MOUSEINPUT { dx, dy, mouseData: data as u32, dwFlags: f, time: 0, dwExtraInfo: OWN_INPUT } }, INPUT_MOUSE);
}

/// Place on all the screens, from 0 to 65535.
fn absolute(l: &[Screen], x: i32, y: i32) -> (i32, i32) {
    let (l0, t0) = (l.iter().map(|s| s.0).min().unwrap_or(0), l.iter().map(|s| s.1).min().unwrap_or(0));
    let (r0, b0) = (l.iter().map(|s| s.0 + s.2).max().unwrap_or(1), l.iter().map(|s| s.1 + s.3).max().unwrap_or(1));
    // Rounded up, so that Windows finds the same pixel again.
    let k = |v: i32, a: i32, b: i32| (((v - a) as i64 * 65_536 + (b - a - 1) as i64) / ((b - a) as i64).max(1)) as i32;
    (k(x, l0, r0), k(y, t0, b0))
}

fn screens() -> Vec<Screen> { screen::monitors().iter().map(|m| (m.x, m.y, m.w, m.h)).collect() }

/// Real pixels, whatever the thread.
fn sharp<R>(f: impl FnOnce() -> R) -> R {
    use windows::Win32::UI::HiDpi::{SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};
    unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2); }
    f()
}

fn cursor() -> (i32, i32) {
    let mut p = POINT::default();
    unsafe { let _ = GetCursorPos(&mut p); }
    (p.x, p.y)
}

impl Hands for Windows {
    fn screens(&self) -> Vec<Screen> { sharp(screens) }
    fn cursor(&self) -> (i32, i32) { sharp(cursor) }
    fn point(&mut self, x: i32, y: i32) {
        let (x, y) = absolute(&sharp(screens), x, y);
        mouse(x, y, 0, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK);
    }
    fn button(&mut self, b: u8, down: bool) {
        // The main button may be the right one: Windows swaps what is sent, so swap it back.
        let swapped = unsafe { GetSystemMetrics(SM_SWAPBUTTON) } != 0;
        let b = if swapped && b < 2 { 1 - b } else { b };
        let (f, d) = match (b, down) {
            (0, true) => (MOUSEEVENTF_LEFTDOWN, 0), (0, false) => (MOUSEEVENTF_LEFTUP, 0), (1, true) => (MOUSEEVENTF_RIGHTDOWN, 0), (1, false) => (MOUSEEVENTF_RIGHTUP, 0),
            (2, true) => (MOUSEEVENTF_MIDDLEDOWN, 0), (2, false) => (MOUSEEVENTF_MIDDLEUP, 0), (_, true) => (MOUSEEVENTF_XDOWN, b as i32 - 2), _ => (MOUSEEVENTF_XUP, b as i32 - 2),
        };
        mouse(0, 0, d, f);
    }
    fn wheel(&mut self, across: bool, delta: i16) { mouse(0, 0, delta as i32, if across { MOUSEEVENTF_HWHEEL } else { MOUSEEVENTF_WHEEL }); }
    fn key(&mut self, vk: u8, scan: u16, ext: bool, down: bool) {
        let mut f = KEYBD_EVENT_FLAGS(0);
        if !down { f |= KEYEVENTF_KEYUP; }
        if ext { f |= KEYEVENTF_EXTENDEDKEY; }
        send(INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(vk as u16), wScan: scan, dwFlags: f, time: 0, dwExtraInfo: OWN_INPUT } }, INPUT_KEYBOARD);
    }
}

/// While this PC drives another one.
struct Drive {
    link: Arc<Link>,
    side: u8,
    /// Where the pointer waits on this PC.
    rest: (i32, i32),
    /// Keys that were down before: their release belongs to this PC.
    before: HashSet<u16>,
    held: HashSet<u16>,
    _badge: Option<Overlay>,
}

struct Share {
    run: Arc<Running>,
    screens: Vec<Screen>,
    drive: Option<Drive>,
    /// Keys and buttons whose press went to the other PC, waiting for their release.
    eaten: HashSet<u16>,
    until: Instant,
    paused: bool,
    back: Option<Hotkey>,
    /// "This PC is driven by…"
    badge: Option<(u64, Overlay)>,
}

pub fn create(opts: &Value) -> Option<Box<dyn Tool>> {
    let (saved, problem) = match load() { Ok(s) => (s, String::new()), Err(e) => (Saved::default(), e) };
    let mut saved = saved;
    if key_of(&saved.secret).is_none() {
        // Written only when a PC is paired.
        let (s, p) = net::new_keys()?;
        saved = Saved { secret: hex::encode(s), public: hex::encode(p), peers: vec![] };
    }
    let secret = key_of(&saved.secret)?;
    let shared = Arc::new(Shared {
        saved: Mutex::new(saved), opts: Mutex::new(read_opts(opts)), guest: Mutex::new(Guest::new(Windows)), driver: AtomicU64::new(0), inbox: Mutex::new(None), events: Mutex::default(), code: Mutex::new(None),
        seen: Mutex::default(), stop: AtomicBool::new(false), problem: Mutex::new(problem),
    });
    let run = Arc::new(Running { node: Node::new(shared.clone(), secret, my_name(), net::PORT, false), shared });
    *lock(&RUNNING) = Some(run.clone());
    let r = run.clone();
    std::thread::spawn(move || keep_linked(&r));
    Some(Box::new(Share { run, screens: screens(), drive: None, eaten: HashSet::new(), until: Instant::now(), paused: false, back: None, badge: None }))
}

const BUSY: &str = "Ce PC ne peut pas recevoir d’appel : un autre programme utilise déjà la même porte réseau.";

/// Opens the door only when a PC may knock, and calls those that are away.
fn keep_linked(r: &Arc<Running>) {
    let calling: Arc<Mutex<HashSet<Key>>> = Arc::default();
    while !r.shared.stop.load(SeqCst) {
        let peers = lock(&r.shared.saved).peers.clone();
        let wait = r.node.pairing() || peers.iter().any(|p| p.addr.is_empty());
        if !r.node.pairing() { *lock(&r.shared.code) = None; }
        let bad = r.node.listen(&if wait { addresses() } else { vec![] });
        let mut problem = lock(&r.shared.problem);
        if !bad.is_empty() { *problem = BUSY.into(); } else if *problem == BUSY { problem.clear(); }
        drop(problem);
        for p in peers.iter().filter(|p| !p.addr.is_empty()) {
            let Some(k) = key_of(&p.key) else { continue };
            if r.node.link(&k).is_some() || !lock(&calling).insert(k) { continue; }
            let (r, calling, addr) = (r.clone(), calling.clone(), p.addr.clone());
            std::thread::spawn(move || { let _ = r.node.dial(k, &addr); lock(&calling).remove(&k); });
        }
        for _ in 0..if r.node.pairing() { 5 } else { 20 } {
            if r.shared.stop.load(SeqCst) { return; }
            std::thread::sleep(Duration::from_millis(200));
        }
    }
}

const BUTTONS: [u16; 5] = [1, 2, 4, 5, 6];

impl Share {
    fn shared(&self) -> &Shared { &self.run.shared }

    /// The PC placed on this side, when it is connected.
    fn neighbour(&self, side: u8) -> Option<Arc<Link>> {
        let k = lock(&self.shared().saved).peers.iter().find(|p| p.side == side).and_then(|p| key_of(&p.key))?;
        self.run.node.link(&k).filter(|l| l.is_open())
    }

    /// The pointer pushes against an edge.
    fn try_cross(&mut self, pt: POINT) -> bool {
        if self.screens.iter().any(|s| pt.x >= s.0 && pt.y >= s.1 && pt.x < s.0 + s.2 && pt.y < s.1 + s.3) { return false; }
        self.screens = screens();
        let at = cursor();
        let Some(side) = crossed(&self.screens, at, (pt.x, pt.y)) else { return false };
        let Some(link) = self.neighbour(side) else { return false };
        let o = lock(&self.shared().opts).clone();
        let ready = match o.edge { Edge::Always => true, Edge::Ctrl => is_down(0x11), Edge::Shift => is_down(0x10), Edge::Off => false };
        if self.paused || !ready || BUTTONS.iter().any(|b| is_down(*b)) || self.shared().driver().is_some() { return false; }
        if o.corners && in_corner(&self.screens, at.0, at.1, 60) { return false; }
        if !o.games && in_game() { return false; }
        self.start(link, side, at);
        true
    }

    fn start(&mut self, link: Arc<Link>, side: u8, at: (i32, i32)) {
        let name = self.shared().peer(&link.peer).map(|p| p.name).unwrap_or_default();
        let cfg = config();
        let info = super::INFOS.iter().find(|i| i.id == "mouseshare");
        // There is always a way back, even without a chosen shortcut.
        self.back = info.and_then(|i| Hotkey::parse(&effective_hotkey(i, cfg.tools.get("mouseshare"), "back"))).or_else(|| Hotkey::parse("Win+Alt+Backspace"));
        link.send(Msg::Enter { side: opposite(side), pos: part(&self.screens, side, at.0, at.1) });
        let before = (8u16..255).filter(|k| !matches!(k, 0x10..=0x12) && is_down(*k)).collect();
        let s = self.screens.iter().find(|s| at.0 >= s.0 && at.1 >= s.1 && at.0 < s.0 + s.2 && at.1 < s.1 + s.3).copied().unwrap_or((0, 0, 100, 100));
        let rest = (s.0 + s.2 / 2, s.1 + s.3 / 2);
        unsafe { let _ = SetCursorPos(rest.0, rest.1); }
        // Replaced keys that are held would never be seen again by their tool.
        engine::post(Box::new(|e| if let Some(k) = e.active.get_mut("keyboard") { k.on_hotkey(super::keyboard::RESET); }));
        let keys = self.back.map(|h| h.to_string().replace("Backspace", "Retour arrière").replace("Shift", "Maj").replace('+', " + ")).unwrap_or_default();
        let badge = notice(&format!("Vous utilisez {name}  •  {keys} pour revenir"));
        files::give(link.clone(), &lock(&self.shared().opts), &self.shared().seen);
        self.drive = Some(Drive { link, side, rest, before, held: HashSet::new(), _badge: badge });
    }

    /// The mouse is back on this PC, at `pos` along the side it left by, or where it is.
    fn stop(&mut self, pos: Option<u16>) {
        let Some(d) = self.drive.take() else { return };
        d.link.send(Msg::Release);
        if let Some(pos) = pos {
            let (x, y) = entry(&self.screens, d.side, pos);
            unsafe { let _ = SetCursorPos(x, y); }
        }
        self.until = Instant::now() + Duration::from_secs(5);
    }

    fn events(&mut self) {
        let l = std::mem::take(&mut *lock(&self.shared().events));
        for e in l {
            let mine = |id: u64| self.drive.as_ref().map(|d| d.link.id == id).unwrap_or(false);
            match e {
                Event::Leave { link, pos } if mine(link) => self.stop(Some(pos)),
                Event::Refused { link } if mine(link) => { self.stop(None); flash("L’autre PC refuse d’être utilisé d’ici, ou quelqu’un l’utilise déjà."); }
                _ => {}
            }
        }
        let by = self.shared().driver();
        if by != self.badge.as_ref().map(|b| b.0) {
            self.badge = by.and_then(|id| {
                let name = lock(&self.shared().saved).peers.iter().find(|p| key_of(&p.key).and_then(|k| self.run.node.link(&k)).map(|l| l.id == id).unwrap_or(false)).map(|p| p.name.clone())?;
                notice(&format!("Ce PC est utilisé depuis {name}")).map(|o| (id, o))
            });
        }
        if self.drive.as_ref().map(|d| !d.link.is_open()).unwrap_or(false) { self.stop(None); flash("La liaison avec l’autre PC est coupée"); }
    }
}

fn in_game() -> bool {
    use windows::Win32::UI::Shell::{SHQueryUserNotificationState, QUNS_RUNNING_D3D_FULL_SCREEN};
    unsafe { SHQueryUserNotificationState() }.map(|s| s == QUNS_RUNNING_D3D_FULL_SCREEN).unwrap_or(false)
}

/// The shortcut that brings the mouse back, from the keys held.
fn is_back(h: &Hotkey, held: &HashSet<u16>, vk: u16) -> bool {
    let any = |a: u16, b: u16| held.contains(&a) || held.contains(&b);
    vk == h.vk && h.win == any(0x5B, 0x5C) && h.ctrl == any(0xA2, 0xA3) && h.alt == any(0xA4, 0xA5) && h.shift == any(0xA0, 0xA1)
}

impl Tool for Share {
    fn on_hotkey(&mut self, action: &str) {
        match action {
            EVENT => self.events(),
            "back" => {
                self.stop(None);
                // On the PC that is driven, the same keys take it back.
                if let Some(id) = self.shared().driver() {
                    let run = self.run.clone();
                    std::thread::spawn(move || {
                        let peers = lock(&run.shared.saved).peers.clone();
                        for l in peers.iter().filter_map(|p| run.node.link(&key_of(&p.key)?)).filter(|l| l.id == id) { run.dismiss(&l); }
                    });
                }
            }
            _ => {
                self.paused = !self.paused;
                flash(if self.paused { "Passage vers l’autre PC : en pause" } else { "Passage vers l’autre PC : actif" });
            }
        }
    }

    fn wants_keyboard(&self) -> bool { self.drive.is_some() || !self.eaten.is_empty() }

    fn wants_mouse(&self) -> bool {
        self.wants_keyboard() || lock(&self.shared().saved).peers.iter().any(|p| p.side != 0 && key_of(&p.key).and_then(|k| self.run.node.link(&k)).is_some())
    }

    fn on_key(&mut self, e: &KeyEvent) -> bool {
        if e.injected { return false; }
        let Some(d) = &mut self.drive else {
            // The release of a key pressed for the other PC, or its repeats.
            return if e.down { self.eaten.contains(&e.vk) } else { self.eaten.remove(&e.vk) };
        };
        // The Ctrl that Windows adds before AltGr: the other PC adds its own.
        if e.vk == 0xA2 && e.scan & 0x200 != 0 { return true; }
        if e.down && d.before.contains(&e.vk) { return true; }
        // Pressed before the mouse left: this PC needs the release.
        if !e.down && !d.held.contains(&e.vk) { d.before.remove(&e.vk); return false; }
        if e.down { d.held.insert(e.vk); self.eaten.insert(e.vk); } else { d.held.remove(&e.vk); self.eaten.remove(&e.vk); }
        if e.down && self.back.map(|h| is_back(&h, &d.held, e.vk)).unwrap_or(false) {
            self.stop(None);
        } else if e.vk < 255 && e.vk > 0 {
            d.link.send(Msg::Key { vk: e.vk as u8, scan: e.scan as u16, ext: e.extended, down: e.down });
        }
        true
    }

    fn on_mouse(&mut self, e: &MouseEvent) -> bool {
        if e.injected { return false; }
        let button = match e.msg {
            WM_LBUTTONDOWN | WM_LBUTTONUP => Some(0u8), WM_RBUTTONDOWN | WM_RBUTTONUP => Some(1), WM_MBUTTONDOWN | WM_MBUTTONUP => Some(2),
            WM_XBUTTONDOWN | WM_XBUTTONUP => Some(if e.data == 2 { 4 } else { 3 }), _ => None,
        };
        let down = matches!(e.msg, WM_LBUTTONDOWN | WM_RBUTTONDOWN | WM_MBUTTONDOWN | WM_XBUTTONDOWN);
        let Some(d) = &self.drive else {
            if let Some(b) = button { return !down && self.eaten.remove(&(0x100 + b as u16)); }
            return e.msg == WM_MOUSEMOVE && self.try_cross(e.pt);
        };
        if let Some(b) = button {
            if down { self.eaten.insert(0x100 + b as u16); } else { self.eaten.remove(&(0x100 + b as u16)); }
            d.link.send(Msg::Button { b, down });
            return true;
        }
        match e.msg {
            WM_MOUSEMOVE => {
                let (x, y) = cursor();
                let lim = |v: i32| v.clamp(-30_000, 30_000) as i16;
                if (e.pt.x, e.pt.y) != (x, y) { d.link.send(Msg::Move { dx: lim(e.pt.x - x), dy: lim(e.pt.y - y) }); }
            }
            WM_MOUSEWHEEL | WM_MOUSEHWHEEL => d.link.send(Msg::Wheel { across: e.msg == WM_MOUSEHWHEEL, delta: e.data }),
            _ => return false,
        }
        true
    }

    fn timer_ms(&self) -> u32 { if self.drive.is_some() { 250 } else if !self.eaten.is_empty() { 1000 } else { 0 } }

    fn on_timer(&mut self) {
        self.events();
        if self.drive.is_some() {
            // Locked PC, consent prompt: the keyboard belongs to Windows again.
            if !on_user_desktop() { self.stop(None); self.eaten.clear(); }
            else if let Some(d) = &self.drive { if cursor() != d.rest { unsafe { let _ = SetCursorPos(d.rest.0, d.rest.1); } } }
        } else if Instant::now() > self.until { self.eaten.clear(); }
    }

    fn on_opts(&mut self, opts: &Value) -> bool {
        *lock(&self.shared().opts) = read_opts(opts);
        true
    }
}

impl Drop for Share {
    fn drop(&mut self) {
        self.stop(None);
        self.shared().stop.store(true, SeqCst);
        self.run.node.stop();
        self.shared().guest(|g| g.gone(None));
        let mut r = lock(&RUNNING);
        if r.as_ref().map(|r| Arc::ptr_eq(r, &self.run)).unwrap_or(false) { *r = None; }
    }
}

pub fn call(_app: &tauri::AppHandle, method: &str, args: Value) -> Result<Value, String> {
    let r = running().ok_or("Activez d’abord cet outil.")?;
    let text = |k: &str| args[k].as_str().unwrap_or("").trim().to_string();
    let known = || { let id = text("id"); lock(&r.shared.saved).peers.iter().find(|p| p.key == id).cloned().ok_or("Ce PC n’est plus dans la liste.".to_string()) };
    match method {
        "state" => {
            let driver = r.shared.driver();
            let peers: Vec<Value> = lock(&r.shared.saved).peers.iter().map(|p| {
                let l = key_of(&p.key).and_then(|k| r.node.link(&k));
                json!({ "id": p.key, "name": p.name, "addr": p.addr, "side": p.side, "allow": p.allow, "connected": l.is_some(), "driving": l.map(|l| Some(l.id) == driver).unwrap_or(false) })
            }).collect();
            let code = lock(&r.shared.code).clone().filter(|_| r.node.pairing());
            Ok(json!({ "name": my_name(), "addresses": addresses().iter().map(|a| a.to_string()).collect::<Vec<_>>(), "peers": peers, "code": code, "problem": *lock(&r.shared.problem) }))
        }
        "code" => {
            let l = addresses();
            if l.is_empty() { return Err("Ce PC n’est sur aucun réseau local.".into()); }
            let c = r.node.open_pairing();
            *lock(&r.shared.code) = Some(c.clone());
            r.node.listen(&l);
            Ok(json!(c))
        }
        "cancel" => { r.node.close_pairing(); *lock(&r.shared.code) = None; Ok(Value::Null) }
        "pair" => r.node.pair(&text("addr"), &text("code")).map(|n| json!(n)),
        "set" => {
            let p = known()?;
            if let Some(side) = args["side"].as_u64() {
                if side > 4 { return Err("Place inconnue.".into()); }
                r.shared.change(|s| place(s, &p.key, side as u8))?;
                if let Some(l) = key_of(&p.key).and_then(|k| r.node.link(&k)) { l.send(Msg::Place { side: side as u8 }); }
            }
            if let Some(a) = args["addr"].as_str().map(str::trim) {
                if a.is_empty() || a.len() > 100 || p.addr.is_empty() { return Err("Adresse non valable.".into()); }
                r.shared.change(|s| if let Some(x) = s.peers.iter_mut().find(|x| x.key == p.key) { x.addr = a.into(); })?;
            }
            if let Some(allow) = args["allow"].as_bool() {
                r.shared.change(|s| if let Some(x) = s.peers.iter_mut().find(|x| x.key == p.key) { x.allow = allow; })?;
                if !allow {
                    if let Some(l) = key_of(&p.key).and_then(|k| r.node.link(&k)) { r.dismiss(&l); }
                }
            }
            poke();
            Ok(Value::Null)
        }
        "forget" => {
            let p = known()?;
            r.shared.change(|s| s.peers.retain(|x| x.key != p.key))?;
            if let Some(k) = key_of(&p.key) { r.node.drop_peer(&k); }
            poke();
            Ok(Value::Null)
        }
        _ => Err("Action inconnue.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use guest::tests::Paper;
    use net::tests::wait;

    #[test]
    fn list_of_pc() {
        let mut s = Saved::default();
        add(&mut s, "a", "Bureau\n", Some("192.168.1.2"));
        add(&mut s, "b", "", Some("192.168.1.3"));
        add(&mut s, "c", "Salon", None);
        assert_eq!(s.peers.iter().map(|p| (p.name.as_str(), p.side, p.allow)).collect::<Vec<_>>(), [("Bureau", guest::RIGHT, true), ("PC", guest::LEFT, true), ("Salon", 0, true)]);
        place(&mut s, "c", guest::RIGHT);
        assert_eq!(s.peers.iter().map(|p| p.side).collect::<Vec<_>>(), [0, guest::LEFT, guest::RIGHT]);
        s.peers[1].allow = false;
        add(&mut s, "b", "Neuf", Some("pc-b"));
        assert_eq!(s.peers.len(), 3);
        assert_eq!((s.peers[2].side, s.peers[2].allow, s.peers[2].addr.as_str()), (guest::LEFT, false, "pc-b"));
    }

    #[test]
    fn way_back() {
        let h = Hotkey::parse("Win+Alt+Backspace").unwrap();
        let k = |l: &[u16]| l.iter().copied().collect::<HashSet<u16>>();
        assert!(is_back(&h, &k(&[0x5C, 0xA4, 0x08]), 0x08));
        assert!(!is_back(&h, &k(&[0x5B, 0x08]), 0x08) && !is_back(&h, &k(&[0x5B, 0xA4, 0xA0, 0x08]), 0x08) && !is_back(&h, &k(&[0x5B, 0xA4]), 0xA4));
    }

    #[test]
    fn places_on_all_screens() {
        // Windows computes pixel = value * width / 65536.
        let l = [(-1920, 0, 1920, 1080), (0, -300, 2560, 1440)];
        for (x, y) in [(-1920, 0), (-1, 1079), (0, -300), (2559, 1139), (777, 555)] {
            let (a, b) = absolute(&l, x, y);
            assert_eq!(((a as i64 * 4480 / 65_536) as i32 - 1920, (b as i64 * 1440 / 65_536) as i32 - 300), (x, y));
        }
    }

    #[test]
    fn options() {
        let o = read_opts(&json!({ "edge": "ctrl", "maxMb": 99_999 }));
        assert!(o.edge == Edge::Ctrl && o.clipboard && o.max == 1000 << 20 && read_opts(&Value::Null).edge == Edge::Always);
        assert!(addresses().iter().all(|a| net::is_private((*a).into())));
    }

    /// Two PC on 127.0.0.1: one drives, the other has a false mouse and keyboard.
    struct Far { guest: Mutex<Guest<Paper>>, peers: Mutex<Vec<Key>>, inbox: Mutex<files::Inbox>, got: Mutex<Vec<files::Done>> }
    impl Host for Far {
        fn trusted(&self, k: &Key) -> bool { lock(&self.peers).contains(k) }
        fn hello(&self, _: &Key) -> Msg { Msg::Hello { name: "loin".into(), side: 0 } }
        fn paired(&self, k: Key, _: &str, _: Option<&str>) -> Result<(), String> { lock(&self.peers).push(k); Ok(()) }
        fn up(&self, _: &Arc<Link>, _: Msg) {}
        fn down(&self, l: &Arc<Link>) { lock(&self.guest).gone(Some(l.id)); }
        fn message(&self, l: &Arc<Link>, m: Msg) {
            if m.is_bulk() { if let Some(d) = lock(&self.inbox).take(m) { lock(&self.got).push(d); } return; }
            if let Some(a) = lock(&self.guest).handle(l.id, true, &m) { l.send(a); }
        }
    }

    #[test]
    fn one_pc_drives_the_other() {
        let log = Arc::new(Mutex::new(vec![]));
        let far = Arc::new(Far { guest: Mutex::new(Guest::new(Paper(log.clone(), vec![(0, 0, 1000, 1000)]))), peers: Mutex::default(), inbox: Mutex::new(files::Inbox::new(10 << 20)), got: Mutex::default() });
        let near = Arc::new(net::tests::Fake::default());
        let (a, b) = (Node::new(near.clone(), net::new_keys().unwrap().0, "près".into(), 0, true), Node::new(far.clone(), net::new_keys().unwrap().0, "loin".into(), 0, true));
        b.listen(&[Ipv4Addr::LOCALHOST]);
        let at = format!("127.0.0.1:{}", b.port());
        a.pair(&at, &b.open_pairing()).unwrap();
        let k = lock(&near.peers)[0].0;
        let a2 = a.clone();
        std::thread::spawn(move || a2.dial(k, &at));
        wait("linked", || a.link(&k).is_some());
        let l = a.link(&k).unwrap();
        l.send(Msg::Enter { side: guest::LEFT, pos: 0 });
        l.send(Msg::Key { vk: 65, scan: 30, ext: false, down: true });
        l.send(Msg::Button { b: 0, down: true });
        wait("driven", || lock(&log).join(" ") == "2,0 k65+ b0+");
        // Text and a file follow.
        let dir = super::super::advancedpaste::clip::work_dir("Essai").unwrap();
        std::fs::write(dir.join("été.bin"), vec![7u8; 150_000]).unwrap();
        assert!(files::push(&l, files::Done::Text("ça\r\nva".into())));
        assert!(files::push(&l, files::Done::Files(vec![dir.join("été.bin")])));
        wait("received", || lock(&far.got).len() == 2);
        match &lock(&far.got)[..] {
            [files::Done::Text(t), files::Done::Files(f)] => { assert_eq!(t, "ça\r\nva"); assert!(f[0].ends_with("été.bin") && std::fs::read(&f[0]).unwrap() == vec![7u8; 150_000]); let _ = std::fs::remove_dir_all(f[0].parent().unwrap()); }
            x => panic!("{x:?}"),
        }
        // The mouse goes back by itself, then the cable is cut while a key is down.
        l.send(Msg::Button { b: 0, down: false });
        l.send(Msg::Move { dx: -50, dy: 0 });
        wait("back", || lock(&near.got).iter().any(|m| matches!(m, Msg::Leave { .. })));
        assert!(lock(&log).join(" ").ends_with("b0- k65-"), "{:?}", lock(&log));
        l.send(Msg::Enter { side: guest::LEFT, pos: 0 });
        l.send(Msg::Key { vk: 0xA2, scan: 29, ext: false, down: true });
        wait("again", || lock(&log).last().map(|x| x == "k162+").unwrap_or(false));
        a.stop();
        wait("released", || lock(&log).last().map(|x| x == "k162-").unwrap_or(false));
        assert_eq!(lock(&far.guest).driver(), None);
        b.stop();
        let _ = std::fs::remove_dir_all(dir);
    }
}
