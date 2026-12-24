//! Key remapping without any Windows call: events in, keys to send out.
//!
//! Two stages, as in PowerToys: a remapped key first becomes another key, then shortcuts are
//! looked up. `log` is what the user holds, `sys` what Windows believes is held; every change
//! goes through `to_sys`, so that a modifier can never stay pressed.

use super::super::super::hotkey;
use std::collections::{HashMap, HashSet};

/// Virtual key code; NUMPAD marks the numeric pad twin of Enter, arrows, Home…
pub type Key = u16;
pub const NUMPAD: u16 = 0x100;
pub const ANY_WIN: u16 = 0x200;
/// Between a modifier down and up, it keeps the Start menu and the menu bar closed.
const DUMMY: Key = 0xFF;

pub const LCTRL: u16 = 1;
pub const RCTRL: u16 = 2;
pub const LSHIFT: u16 = 4;
pub const RSHIFT: u16 = 8;
pub const LALT: u16 = 16;
pub const RALT: u16 = 32;
pub const LWIN: u16 = 64;
pub const RWIN: u16 = 128;
/// The left Ctrl that Windows adds by itself in front of AltGr.
pub const FAKE: u16 = 256;
/// Bit and key. FAKE comes first: Windows sends it before AltGr.
pub const MODS: [(u16, Key); 9] = [(FAKE, 0xA2), (LCTRL, 0xA2), (RCTRL, 0xA3), (LSHIFT, 0xA0), (RSHIFT, 0xA1), (LALT, 0xA4), (RALT, 0xA5), (LWIN, 0x5B), (RWIN, 0x5C)];

fn bit(k: Key) -> u16 {
    MODS[1..].iter().find(|m| m.1 == k).map(|m| m.0).unwrap_or(0)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Side { #[default] No, Any, Left, Right }

/// Ctrl, Shift, Alt, Win.
pub type Want = [Side; 4];
const PAIRS: [(u16, u16); 4] = [(LCTRL, RCTRL), (LSHIFT, RSHIFT), (LALT, RALT), (LWIN, RWIN)];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Combo {
    pub want: Want,
    pub key: Key,
    /// Second key of a chord, 0 for none.
    pub then: Key,
}

impl Combo {
    pub fn single(&self) -> bool {
        self.want == Want::default() && self.then == 0
    }
}

const NAMES: &[(&str, Key)] = &[
    ("CapsLock", 0x14), ("NumLock", 0x90), ("ScrollLock", 0x91), ("Apps", 0x5D), ("Sleep", 0x5F), ("Clear", 0x0C),
    ("NumMul", 0x6A), ("NumAdd", 0x6B), ("NumSub", 0x6D), ("NumDec", 0x6E), ("NumDiv", 0x6F), ("NumEnter", 0x0D | NUMPAD),
    ("NumInsert", 0x2D | NUMPAD), ("NumDelete", 0x2E | NUMPAD), ("NumHome", 0x24 | NUMPAD), ("NumEnd", 0x23 | NUMPAD), ("NumPageUp", 0x21 | NUMPAD),
    ("NumPageDown", 0x22 | NUMPAD), ("NumLeft", 0x25 | NUMPAD), ("NumUp", 0x26 | NUMPAD), ("NumRight", 0x27 | NUMPAD), ("NumDown", 0x28 | NUMPAD), ("NumClear", 0x0C),
    ("BrowserBack", 0xA6), ("BrowserForward", 0xA7), ("BrowserRefresh", 0xA8), ("BrowserStop", 0xA9), ("BrowserSearch", 0xAA), ("BrowserFavorites", 0xAB), ("BrowserHome", 0xAC),
    ("VolumeMute", 0xAD), ("VolumeDown", 0xAE), ("VolumeUp", 0xAF), ("MediaNext", 0xB0), ("MediaPrev", 0xB1), ("MediaStop", 0xB2), ("MediaPlay", 0xB3),
    ("LaunchMail", 0xB4), ("LaunchMedia", 0xB5), ("LaunchApp1", 0xB6), ("LaunchCalc", 0xB7),
];

const MOD_NAMES: [(&str, usize, Side, Key); 13] = [
    ("Ctrl", 0, Side::Any, 0x11), ("LCtrl", 0, Side::Left, 0xA2), ("RCtrl", 0, Side::Right, 0xA3),
    ("Shift", 1, Side::Any, 0x10), ("LShift", 1, Side::Left, 0xA0), ("RShift", 1, Side::Right, 0xA1),
    ("Alt", 2, Side::Any, 0x12), ("LAlt", 2, Side::Left, 0xA4), ("RAlt", 2, Side::Right, 0xA5), ("AltGr", 2, Side::Right, 0xA5),
    ("Win", 3, Side::Any, ANY_WIN), ("LWin", 3, Side::Left, 0x5B), ("RWin", 3, Side::Right, 0x5C),
];

/// "LCtrl+Shift+A", "CapsLock", "AltGr"… None when it cannot be used.
pub fn parse(text: &str, then: &str) -> Option<Combo> {
    let mut c = Combo::default();
    let mut lone = 0;
    let parts: Vec<&str> = text.split('+').map(str::trim).filter(|p| !p.is_empty()).collect();
    for p in &parts {
        if let Some((_, i, side, key)) = MOD_NAMES.iter().find(|m| m.0.eq_ignore_ascii_case(p)) {
            if c.want[*i] != Side::No {
                return None;
            }
            (c.want[*i], lone) = (*side, *key);
        } else if c.key == 0 {
            c.key = named(p)?;
        } else {
            return None;
        }
    }
    if c.key == 0 {
        // A modifier alone is a key like another.
        return (parts.len() == 1 && then.is_empty()).then(|| Combo { key: lone, ..Default::default() });
    }
    if !then.is_empty() {
        c.then = named(then)?;
        if c.want == Want::default() || c.then == c.key {
            return None;
        }
    }
    Some(c)
}

fn named(p: &str) -> Option<Key> {
    let k = NAMES.iter().find(|n| n.0.eq_ignore_ascii_case(p)).map(|n| n.1).or_else(|| hotkey::key_code(p))?;
    (bit(k) == 0 && !matches!(k, 0x10..=0x12 | 0xFF)).then_some(k)
}

#[derive(Debug, Clone, PartialEq)]
pub enum Target {
    Keys(Combo),
    Text(String),
    /// Program or address, by its place in the list of the tool.
    Run(usize),
    Off,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Rule {
    pub from: Combo,
    pub to: Target,
    /// Lower case, with or without ".exe"; empty for everywhere.
    pub app: String,
    /// Only when the key is tapped without another one.
    pub alone: bool,
    /// Refuse other modifiers held at the same time.
    pub exact: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Out {
    Key(Key, bool),
    Text(String),
    Run(usize),
}

#[derive(Debug, Clone, Copy)]
pub struct Ev {
    pub key: Key,
    pub scan: u32,
    pub extended: bool,
    pub down: bool,
    pub fake: bool,
}

enum Held {
    Key(Key),
    /// Modifiers and key pressed for a shortcut.
    Combo(u16, Key),
    Text(String),
    Nothing,
}

struct Active {
    key: Key,
    key_held: bool,
    mods: u16,
    to: Target,
    /// Key sent and still down.
    sent: Key,
    chord: bool,
}

#[derive(Default)]
pub struct Remapper {
    rules: Vec<Rule>,
    log: u16,
    sys: u16,
    held: HashMap<(u32, bool), Held>,
    pending: Vec<((u32, bool), usize, Key)>,
    active: Option<Active>,
    /// Still held although their shortcut is over: silent until released.
    dead: HashSet<Key>,
    chord: Option<Key>,
    fake_eaten: bool,
}

fn same_key(rule: Key, k: Key) -> bool {
    rule == k || match rule {
        0x11 => k == 0xA2 || k == 0xA3,
        0x10 => k == 0xA0 || k == 0xA1,
        0x12 => k == 0xA4 || k == 0xA5,
        ANY_WIN => k == 0x5B || k == 0x5C,
        _ => false,
    }
}

/// The key to send for "Ctrl" or "Win" without a side.
fn plain(k: Key) -> Key {
    match k { 0x11 => 0xA2, 0x10 => 0xA0, 0x12 => 0xA4, ANY_WIN => 0x5B, _ => k }
}

impl Remapper {
    pub fn new(rules: Vec<Rule>) -> Remapper {
        Remapper { rules, ..Default::default() }
    }

    pub fn needs_app(&self) -> bool {
        self.rules.iter().any(|r| !r.app.is_empty())
    }

    pub fn has_alone(&self) -> bool {
        self.rules.iter().any(|r| r.alone)
    }

    pub fn idle(&self) -> bool {
        self.held.is_empty() && self.pending.is_empty() && self.active.is_none() && self.dead.is_empty()
    }

    /// Real state of the modifiers, when nothing is being remapped: a release seen by nobody
    /// (locked screen, administrator window) is caught up here.
    pub fn sync(&mut self, os: u16) {
        if self.idle() {
            let fake = self.log & FAKE != 0 && os & (LCTRL | RALT) == LCTRL | RALT;
            let real = if fake { os & !LCTRL | FAKE | self.log & LCTRL } else { os };
            (self.log, self.sys) = (real, real);
        }
    }

    fn app_ok(r: &Rule, app: &str) -> bool {
        r.app.is_empty() || r.app == app || app.strip_suffix(".exe") == Some(&r.app)
    }

    fn single(&self, key: Key, app: &str) -> Option<usize> {
        let find = |specific: bool| self.rules.iter().position(|r| r.from.single() && r.app.is_empty() != specific && same_key(r.from.key, key) && Self::app_ok(r, app));
        find(true).or_else(|| find(false))
    }

    /// True swallows the event; the keys to send are in `out`.
    pub fn on_key(&mut self, e: &Ev, app: &str, out: &mut Vec<Out>) -> bool {
        let id = (e.scan, e.extended);
        if e.fake {
            // AltGr itself is remapped: its Ctrl has to disappear with it.
            if e.down { self.fake_eaten = self.single(0xA5, app).is_some(); }
            if self.fake_eaten { return true; }
            return self.pass(e.key, FAKE, e.down, app, out);
        }
        if e.down {
            if self.pending.iter().any(|p| p.0 == id) {
                return true;
            }
            self.promote(app, out);
            if let Some(h) = self.held.get(&id) {
                match h {
                    Held::Key(k) => { let k = *k; self.send(k, true, app, out); }
                    Held::Combo(_, k) => out.push(Out::Key(*k, true)),
                    Held::Text(t) => out.push(Out::Text(t.clone())),
                    Held::Nothing => {}
                }
                return true;
            }
            let Some(i) = self.single(e.key, app) else { return self.pass(e.key, bit(e.key), true, app, out) };
            if self.rules[i].alone {
                let other = self.held.keys().any(|h| self.alone_held(h, app));
                if other {
                    self.held.insert(id, Held::Key(e.key));
                    self.send(e.key, true, app, out);
                } else {
                    self.pending.push((id, i, e.key));
                }
                return true;
            }
            let to = self.rules[i].to.clone();
            // A modifier that becomes a letter must not turn it into a shortcut.
            if bit(e.key) & !(LWIN | RWIN) != 0 && !matches!(&to, Target::Keys(c) if bit(plain(c.key)) != 0) {
                out.push(Out::Key(e.key, false));
            }
            let h = self.press(to, app, out);
            self.held.insert(id, h);
            // Windows switched the light before we saw the key: switch it back.
            if e.key == 0x90 {
                out.extend([(0x90, false), (0x90, true), (0x90, false)].map(|(k, d)| Out::Key(k, d)));
            }
            return true;
        }
        if let Some(p) = self.pending.iter().position(|p| p.0 == id) {
            let (_, i, _) = self.pending.remove(p);
            let h = self.press(self.rules[i].to.clone(), app, out);
            self.release(h, app, out);
            return true;
        }
        if let Some(h) = self.held.remove(&id) {
            self.release(h, app, out);
            return true;
        }
        self.pass(e.key, bit(e.key), false, app, out)
    }

    fn alone_held(&self, id: &(u32, bool), app: &str) -> bool {
        matches!(self.held.get(id), Some(Held::Key(k)) if self.single(*k, app).map(|i| self.rules[i].alone).unwrap_or(false))
    }

    /// Keys waiting to know if they are tapped alone are now used with something else.
    pub fn promote(&mut self, app: &str, out: &mut Vec<Out>) {
        for (id, _, key) in std::mem::take(&mut self.pending) {
            self.held.insert(id, Held::Key(key));
            self.send(key, true, app, out);
        }
    }

    fn press(&mut self, to: Target, app: &str, out: &mut Vec<Out>) -> Held {
        match to {
            Target::Off => Held::Nothing,
            Target::Run(i) => { out.push(Out::Run(i)); Held::Nothing }
            Target::Text(t) => { out.push(Out::Text(t.clone())); Held::Text(t) }
            Target::Keys(c) if c.single() => { let k = plain(c.key); self.send(k, true, app, out); Held::Key(k) }
            Target::Keys(c) => {
                self.finish(out);
                let add = self.pick(&c.want) & !self.sys;
                self.to_sys(self.sys | add, out);
                out.push(Out::Key(c.key, true));
                Held::Combo(add, c.key)
            }
        }
    }

    fn release(&mut self, h: Held, app: &str, out: &mut Vec<Out>) {
        match h {
            Held::Key(k) => self.send(k, false, app, out),
            Held::Combo(add, k) => {
                out.push(Out::Key(k, false));
                self.to_sys(self.sys & !(add & !self.log), out);
            }
            Held::Text(_) | Held::Nothing => {}
        }
    }

    /// A key of ours goes through the shortcuts, then to Windows.
    fn send(&mut self, k: Key, down: bool, app: &str, out: &mut Vec<Out>) {
        if !self.stage2(k, bit(k), down, app, out) {
            self.sent(bit(k), down);
            out.push(Out::Key(k, down));
        }
    }

    /// The user's own key: left alone unless something had to be sent before it.
    fn pass(&mut self, k: Key, b: u16, down: bool, app: &str, out: &mut Vec<Out>) -> bool {
        if self.stage2(k, b, down, app, out) {
            return true;
        }
        self.sent(b, down);
        if out.is_empty() {
            return false;
        }
        out.push(Out::Key(k, down));
        true
    }

    fn sent(&mut self, b: u16, down: bool) {
        if down { self.sys |= b } else { self.sys &= !b }
    }

    /// Shortcuts. True: the key is dealt with.
    fn stage2(&mut self, k: Key, b: u16, down: bool, app: &str, out: &mut Vec<Out>) -> bool {
        if self.dead.contains(&k) {
            if !down { self.dead.remove(&k); }
            return true;
        }
        if let Some(a) = &mut self.active {
            if k == a.key {
                a.key_held = down;
                match (&a.to, down) {
                    (Target::Keys(c), true) => { a.sent = plain(c.key); out.push(Out::Key(a.sent, true)); }
                    (Target::Text(t), true) => out.push(Out::Text(t.clone())),
                    (Target::Keys(_), false) => self.lift(out),
                    _ => {}
                }
                // The second key of a chord alone does not start it again.
                if !down && self.active.as_ref().map(|a| a.chord).unwrap_or(false) { self.finish(out); }
                return true;
            }
            if b != 0 && !down {
                let mine = a.mods & b != 0;
                self.log &= !b;
                if mine {
                    self.finish(out);
                    return true;
                }
                return self.sys & b == 0;
            }
            if !down {
                return false;
            }
            if self.log & b != 0 {
                return true; // repeat of a modifier of the shortcut
            }
            self.finish(out);
        }
        if b != 0 {
            if down { self.log |= b } else { self.log &= !b; self.chord = None; }
            return false;
        }
        if !down {
            return false;
        }
        let first = self.chord.take();
        let hit = first.filter(|f| *f != k).and_then(|f| self.shortcut(f, k, app)).or_else(|| self.shortcut(k, 0, app));
        let Some((i, mods)) = hit else {
            let starts = |r: &Rule| r.from.then != 0 && r.from.key == k && Self::app_ok(r, app) && self.matched(r).is_some();
            if self.rules.iter().any(starts) { self.chord = Some(k); }
            return false;
        };
        self.fire(self.rules[i].to.clone(), k, mods, out);
        if let Some(a) = &mut self.active { a.chord = self.rules[i].from.then != 0; }
        true
    }

    /// The best rule: for this application first, then the one with the most modifiers.
    fn shortcut(&self, key: Key, then: Key, app: &str) -> Option<(usize, u16)> {
        self.rules.iter().enumerate()
            .filter(|(_, r)| !r.from.single() && r.from.key == key && r.from.then == then && Self::app_ok(r, app))
            .filter_map(|(i, r)| self.matched(r).map(|m| (i, m)))
            .max_by_key(|(i, _)| (!self.rules[*i].app.is_empty(), self.rules[*i].from.want.iter().filter(|w| **w != Side::No).count(), usize::MAX - i))
    }

    /// Modifiers of the user that belong to the rule; None when it does not apply.
    fn matched(&self, r: &Rule) -> Option<u16> {
        let mut used = 0;
        for (i, (l, rt)) in PAIRS.iter().enumerate() {
            // AltGr is not "Alt": only a rule that names it may use it.
            let altgr = i == 2 && self.log & FAKE != 0;
            let have = self.log & match r.from.want[i] {
                Side::No => continue,
                Side::Any => if altgr { *l } else { l | rt },
                Side::Left => *l,
                Side::Right => *rt,
            };
            if have == 0 {
                return None;
            }
            used |= have;
        }
        if used & RALT != 0 { used |= self.log & FAKE; }
        let extra = self.log & !used & !FAKE | if used & RALT == 0 { self.log & RALT } else { 0 };
        let lenient = !r.exact && match &r.to { Target::Keys(c) => c.single(), Target::Text(_) => true, _ => false };
        (extra == 0 || lenient).then_some(used)
    }

    /// Modifiers to hold for a target, keeping the side already held.
    fn pick(&self, w: &Want) -> u16 {
        PAIRS.iter().zip(w).map(|((l, r), s)| match s {
            Side::No => 0,
            Side::Left => *l,
            Side::Right => *r,
            Side::Any => if self.sys & l != 0 { *l } else if self.sys & r != 0 && !(*r == RALT && self.sys & FAKE != 0) { *r } else { *l },
        }).sum()
    }

    fn fire(&mut self, to: Target, key: Key, mods: u16, out: &mut Vec<Out>) {
        let mut sent = 0;
        match &to {
            Target::Keys(c) => {
                let goal = if c.single() { self.log & !mods } else { self.pick(&c.want) };
                self.to_sys(goal, out);
                sent = plain(c.key);
                self.sent(bit(sent), true);
                out.push(Out::Key(sent, true));
            }
            Target::Text(t) => { self.to_sys(0, out); out.push(Out::Text(t.clone())); }
            Target::Off => tap_dummy(out),
            Target::Run(i) => { tap_dummy(out); out.push(Out::Run(*i)); }
        }
        self.active = Some(Active { key, key_held: true, mods, to, sent, chord: false });
    }

    fn lift(&mut self, out: &mut Vec<Out>) {
        let Some(a) = &mut self.active else { return };
        let k = std::mem::take(&mut a.sent);
        if k != 0 {
            out.push(Out::Key(k, false));
            self.sent(bit(k), false);
        }
    }

    /// Ends the current shortcut: Windows sees again what is really held.
    fn finish(&mut self, out: &mut Vec<Out>) {
        self.lift(out);
        if let Some(a) = self.active.take() {
            if a.key_held { self.dead.insert(a.key); }
            self.to_sys(self.log, out);
        }
    }

    fn to_sys(&mut self, goal: u16, out: &mut Vec<Out>) {
        let menu = LWIN | RWIN | LALT | RALT;
        let (up, down) = (self.sys & !goal, goal & !self.sys);
        if up & menu != 0 { tap_dummy(out); }
        for (b, k) in MODS.iter().rev().filter(|m| up & m.0 != 0) {
            // The real left Ctrl stays when only the one of AltGr goes, and the reverse.
            let twin = match *b { FAKE => LCTRL, LCTRL => FAKE, _ => 0 };
            if goal & twin == 0 { out.push(Out::Key(*k, false)); }
        }
        for (_, k) in MODS.iter().filter(|m| down & m.0 != 0) {
            out.push(Out::Key(*k, true));
        }
        if down & menu != 0 { tap_dummy(out); }
        self.sys = goal;
    }

    /// Lets go of everything we hold. Keys still down stay silent until released.
    pub fn reset(&mut self) -> Vec<Out> {
        let mut out = Vec::new();
        self.finish(&mut out);
        for (_, h) in std::mem::take(&mut self.held) {
            match h {
                Held::Key(k) => { out.push(Out::Key(k, false)); self.log &= !bit(k); self.sys &= !bit(k); }
                h => self.release(h, "", &mut out),
            }
        }
        self.pending.clear();
        self.dead.clear();
        self.chord = None;
        out
    }
}

fn tap_dummy(out: &mut Vec<Out>) {
    out.extend([Out::Key(DUMMY, true), Out::Key(DUMMY, false)]);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A pretend Windows: applies what is passed or sent, and keeps what the application would receive.
    struct Pc { r: Remapper, down: HashSet<Key>, log: Vec<String>, app: &'static str, runs: Vec<usize> }

    fn rule(from: &str, to: &str) -> Rule {
        let (from, then) = from.split_once(',').unwrap_or((from, ""));
        let to = match to {
            "" => Target::Off,
            t if t.starts_with('"') => Target::Text(t[1..].into()),
            t if t.starts_with('#') => Target::Run(t[1..].parse().unwrap()),
            t => Target::Keys(parse(t, "").unwrap()),
        };
        Rule { from: parse(from, then).unwrap(), to, app: String::new(), alone: false, exact: false }
    }

    impl Pc {
        fn new(rules: Vec<Rule>) -> Pc { Pc { r: Remapper::new(rules), down: HashSet::new(), log: vec![], app: "notepad.exe", runs: vec![] } }
        fn apply(&mut self, k: Key, d: bool) {
            if d { self.down.insert(k); } else { self.down.remove(&k); }
            if k != DUMMY && bit(k) == 0 && d {
                let m: String = [(0xA2, "C"), (0xA3, "c"), (0xA0, "S"), (0xA1, "s"), (0xA4, "A"), (0xA5, "a"), (0x5B, "W"), (0x5C, "w")].iter().filter(|(v, _)| self.down.contains(v)).map(|x| x.1).collect();
                self.log.push(format!("{m}{}{}", if m.is_empty() { "" } else { "-" }, hotkey::key_name(k)));
            }
        }
        fn ev(&mut self, k: Key, d: bool, fake: bool) {
            let mut out = vec![];
            // One physical key keeps its scan code: the key code is good enough here.
            let e = Ev { key: k, scan: if fake { 0x21D } else { k as u32 }, extended: false, down: d, fake };
            if !self.r.on_key(&e, self.app, &mut out) {
                assert!(out.is_empty());
                self.apply(k, d);
            }
            for o in out {
                match o { Out::Key(k, d) => self.apply(k, d), Out::Text(t) => self.log.push(format!("'{t}'")), Out::Run(i) => self.runs.push(i) }
            }
        }
        /// "+Ctrl -Ctrl A": down, up, or both.
        fn go(&mut self, keys: &str) -> String {
            self.log.clear();
            for t in keys.split(' ') {
                let (n, d, u) = match t.as_bytes()[0] { b'+' => (&t[1..], true, false), b'-' => (&t[1..], false, true), _ => (t, true, true) };
                if n == "AltGr" {
                    // As Windows does it on French and Canadian keyboards.
                    if d { self.ev(0xA2, true, true); self.ev(0xA5, true, false); }
                    if u { self.ev(0xA2, false, true); self.ev(0xA5, false, false); }
                    continue;
                }
                let k = plain(parse(n, "").unwrap().key);
                if d { self.ev(k, true, false); }
                if u { self.ev(k, false, false); }
            }
            self.log.join(" ")
        }
        fn clean(&self) { assert!(self.down.is_empty() && self.r.idle() && self.r.log == 0 && self.r.sys == 0, "{:?} {} {}", self.down, self.r.log, self.r.sys); }
    }

    #[test]
    fn names() {
        for t in ["Ctrl+Alt+K", "CapsLock", "RCtrl", "AltGr", "AltGr+E", "LWin+F13", "NumEnter", "Shift+VK190", "A"] { assert!(parse(t, "").is_some(), "{t}"); }
        for t in ["", "Ctrl+Shift", "A+B", "Ctrl+Ctrl+A", "Zzz", "VK255", "VK17"] { assert!(parse(t, "").is_none(), "{t}"); }
        assert!(parse("Ctrl+K", "V").is_some() && parse("K", "V").is_none() && parse("Ctrl+K", "K").is_none());
        assert_ne!(parse("Enter", ""), parse("NumEnter", ""));
    }

    #[test]
    fn a_key_becomes_another() {
        let mut p = Pc::new(vec![rule("A", "B"), rule("B", "A"), rule("CapsLock", "LCtrl"), rule("X", ""), rule("F1", "Win+Shift+S"), rule("F2", "\"Bonjour")]);
        assert_eq!(p.go("A B X C"), "B A C");
        assert_eq!(p.go("+CapsLock C -CapsLock C"), "C-C C");
        assert_eq!(p.go("F1 F2 F2"), "SW-S 'Bonjour' 'Bonjour'");
        assert_eq!(p.go("+Shift F1 S -Shift"), "SW-S S-S");
        p.clean();
    }

    #[test]
    fn modifier_becomes_a_letter_or_another_modifier() {
        let mut p = Pc::new(vec![rule("LAlt", "LCtrl"), rule("LCtrl", "LAlt"), rule("RShift", "Backspace")]);
        assert_eq!(p.go("+LAlt C -LAlt +LCtrl Tab -LCtrl RShift"), "C-C A-Tab Backspace");
        p.clean();
    }

    #[test]
    fn shortcut_to_shortcut_repeats_and_restores() {
        let mut p = Pc::new(vec![rule("Ctrl+J", "Alt+Tab"), rule("Win+A", "Ctrl+V"), rule("Ctrl+D", "Ctrl+Shift+K")]);
        // Alt stays down while Ctrl is held: the window list stays open.
        assert_eq!(p.go("+LCtrl J J C -LCtrl"), "A-Tab A-Tab C-C");
        assert_eq!(p.go("+LWin +A +A -A E -LWin"), "C-V C-V W-E");
        assert_eq!(p.go("+RCtrl D D -RCtrl D"), "cS-K cS-K D");
        p.clean();
        // Releasing the modifier first must not type the letter still held.
        assert_eq!(p.go("+LCtrl +J -LCtrl +J +J -J J"), "A-Tab J");
        p.clean();
    }

    #[test]
    fn shortcut_to_key_text_nothing_and_program() {
        let mut p = Pc::new(vec![rule("Ctrl+A", "Delete"), rule("Win+T", "\"été"), rule("Win+L", ""), rule("Ctrl+Alt+N", "#3")]);
        assert_eq!(p.go("+LCtrl +LShift A -LShift A -LCtrl"), "S-Delete Delete");
        assert_eq!(p.go("+LWin T L E -LWin"), "'été' W-E");
        assert_eq!(p.go("+LCtrl +LAlt +N +N -N -LAlt -LCtrl N"), "N");
        assert_eq!(p.runs, [3]);
        p.clean();
    }

    #[test]
    fn extra_modifiers() {
        let mut p = Pc::new(vec![rule("Ctrl+A", "Alt+B"), Rule { exact: true, ..rule("Ctrl+E", "F") }]);
        assert_eq!(p.go("+LCtrl +LShift A E -LShift E -LCtrl"), "CS-A CS-E F");
        let mut p = Pc::new(vec![rule("Ctrl+A", "X"), rule("Ctrl+Shift+A", "Y")]);
        assert_eq!(p.go("+LCtrl A +LShift A -LShift -LCtrl"), "X Y");
        p.clean();
    }

    #[test]
    fn altgr_is_neither_ctrl_nor_alt() {
        let mut p = Pc::new(vec![rule("Ctrl+E", "1"), rule("Alt+E", "2"), rule("Ctrl+Alt+E", "3"), rule("AltGr+Q", "Ctrl+Z"), rule("LCtrl", "F9")]);
        // The € of the keyboard keeps working, and the Ctrl of AltGr is not the Ctrl key.
        assert_eq!(p.go("+AltGr E -AltGr E"), "Ca-E E");
        assert_eq!(p.go("+AltGr Q Q E -AltGr E"), "C-Z C-Z Ca-E E");
        assert_eq!(p.go("+RCtrl E -RCtrl +RCtrl +LAlt E -LAlt -RCtrl"), "1 3");
        p.clean();
    }

    #[test]
    fn altgr_itself_can_be_remapped() {
        let mut p = Pc::new(vec![rule("AltGr", "RCtrl")]);
        assert_eq!(p.go("+AltGr C -AltGr C"), "c-C C");
        p.clean();
        // Without AltGr on the layout, right Alt is an Alt.
        let mut p = Pc::new(vec![rule("Alt+E", "2")]);
        assert_eq!(p.go("+RAlt +RAlt -RAlt"), "");
        p.ev(0xA5, true, false); p.log.clear(); p.ev(0x45, true, false); p.ev(0x45, false, false); p.ev(0xA5, false, false);
        assert_eq!(p.log.join(" "), "2");
        p.clean();
    }

    #[test]
    fn chords() {
        let mut p = Pc::new(vec![rule("Ctrl+K,V", "F5"), rule("Ctrl+V", "F6")]);
        assert_eq!(p.go("+LCtrl K V V K X V -LCtrl V"), "C-K F5 F6 C-K C-X F6 V");
        assert_eq!(p.go("+LCtrl K -LCtrl +LCtrl V -LCtrl"), "C-K F6");
        p.clean();
    }

    #[test]
    fn applications_come_first() {
        let mut p = Pc::new(vec![rule("Ctrl+B", "1"), Rule { app: "code".into(), ..rule("Ctrl+B", "2") }, Rule { app: "code.exe".into(), ..rule("F3", "3") }]);
        assert_eq!(p.go("+LCtrl B -LCtrl F3"), "1 F3");
        p.app = "code.exe";
        assert_eq!(p.go("+LCtrl B -LCtrl"), "2");
        // The window changes while the key is held: the release follows the press.
        p.go("+F3"); p.app = "notepad.exe"; p.go("-F3");
        p.clean();
    }

    #[test]
    fn tapped_alone_or_held() {
        let mut p = Pc::new(vec![Rule { alone: true, ..rule("CapsLock", "Esc") }, Rule { alone: true, ..rule("LCtrl", "Ctrl+C") }]);
        assert_eq!(p.go("CapsLock LCtrl"), "Esc C-C");
        assert_eq!(p.go("+LCtrl V -LCtrl"), "C-V");
        assert_eq!(p.go("+LCtrl CapsLock -LCtrl"), "C-VK20");
        let mut out = vec![];
        p.go("+LCtrl"); p.r.promote("", &mut out); // a click
        assert_eq!(out, [Out::Key(0xA2, true)]);
        p.apply(0xA2, true); p.log.clear(); p.go("-LCtrl");
        p.clean();
    }

    #[test]
    fn numpad_key_as_shift_is_released_by_its_place() {
        let mut p = Pc::new(vec![rule("Num4", "LShift")]);
        p.ev(0x64, true, false);
        let mut out = vec![];
        // With Shift down, Windows reports the same key as Left.
        assert!(p.r.on_key(&Ev { key: 0x25 | NUMPAD, scan: 0x64, extended: false, down: false, fake: false }, "", &mut out));
        assert_eq!(out, [Out::Key(0xA0, false)]);
    }

    #[test]
    fn reset_leaves_nothing_pressed() {
        let mut p = Pc::new(vec![rule("CapsLock", "LCtrl"), rule("Ctrl+J", "Alt+Tab"), rule("F1", "Win+S")]);
        p.go("+CapsLock +J +F1");
        for o in p.r.reset() { if let Out::Key(k, d) = o { p.apply(k, d); } }
        assert!(p.down.is_empty(), "{:?}", p.down);
        // Held modifiers are given back.
        p.go("+LCtrl +J");
        for o in p.r.reset() { if let Out::Key(k, d) = o { p.apply(k, d); } }
        assert_eq!(p.down, HashSet::from([0xA2]));
    }

    #[test]
    fn random_typing_never_leaves_a_key_pressed() {
        use rand::{Rng, SeedableRng};
        let mut rng = rand::rngs::StdRng::seed_from_u64(7);
        let keys = ["LCtrl", "RCtrl", "LShift", "LAlt", "AltGr", "LWin", "CapsLock", "A", "J", "K", "V", "F1", "Tab"];
        for round in 0..400 {
            let mut p = Pc::new(vec![rule("CapsLock", "LCtrl"), rule("Ctrl+J", "Alt+Tab"), rule("Win+A", "Ctrl+V"), rule("AltGr+K", "Win+E"), rule("Ctrl+K,V", "\"x"),
                rule("F1", "Ctrl+Shift+T"), rule("Alt+V", "RCtrl"), Rule { alone: true, ..rule("LShift", "Esc") }, rule("Shift+Tab", ""), rule("K", "LAlt")]);
            let mut held: Vec<&str> = vec![];
            for _ in 0..60 {
                let k = keys[rng.gen_range(0..keys.len())];
                if let Some(i) = held.iter().position(|h| *h == k) { held.remove(i); p.go(&format!("-{k}")); } else { held.push(k); p.go(&format!("+{k}")); }
            }
            for k in held { p.go(&format!("-{k}")); }
            assert!(p.down.is_empty() && p.r.idle() && p.r.sys == 0 && p.r.log == 0, "round {round}: {:?} sys {} log {}", p.down, p.r.sys, p.r.log);
        }
    }
}