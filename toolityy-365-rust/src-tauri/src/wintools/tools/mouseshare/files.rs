//! What was copied follows the mouse: text, and files up to a limit.

use super::super::advancedpaste::clip::{self, Clip};
use super::msg::{Msg, CHUNK};
use super::net::{Key, Link};
use super::Opts;
use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

const TEXT: usize = 1 << 20;
const FILES: usize = 200;

#[derive(Debug, PartialEq)]
pub enum Done { Text(String), Files(Vec<PathBuf>) }

enum Open { No, Text { left: usize, data: Vec<u8> }, Files { left: u64, count: usize, dir: PathBuf, done: Vec<PathBuf>, now: Option<(File, u64)> } }

/// Puts the pieces together. Anything that does not match what was announced is thrown away.
pub struct Inbox { max: u64, open: Open }

impl Inbox {
    /// `max` 0 refuses files.
    pub fn new(max: u64) -> Inbox { Inbox { max, open: Open::No } }

    pub fn take(&mut self, m: Msg) -> Option<Done> {
        match self.step(m) {
            Ok(d) => d,
            Err(()) => { self.drop_all(); None }
        }
    }

    fn drop_all(&mut self) {
        if let Open::Files { dir, now, .. } = std::mem::replace(&mut self.open, Open::No) {
            drop(now);
            let _ = std::fs::remove_dir_all(dir);
        }
    }

    fn step(&mut self, m: Msg) -> Result<Option<Done>, ()> {
        match (m, &mut self.open) {
            (Msg::Text { size }, _) => {
                self.drop_all();
                if size as usize > TEXT { return Err(()); }
                self.open = Open::Text { left: size as usize, data: vec![] };
            }
            (Msg::Files { count, size }, _) => {
                self.drop_all();
                if size > self.max || self.max == 0 || count == 0 || count as usize > FILES { return Err(()); }
                self.open = Open::Files { left: size, count: count as usize, dir: clip::work_dir("Partage").map_err(|_| ())?, done: vec![], now: None };
            }
            (Msg::File { size, name }, Open::Files { left, count, dir, done, now }) => {
                if now.as_ref().map(|n| n.1 > 0).unwrap_or(false) || size > *left || done.len() >= *count { return Err(()); }
                let p = free(dir, &safe_name(&name));
                *now = Some((File::create_new(&p).map_err(|_| ())?, size));
                done.push(p);
            }
            (Msg::Data(d), Open::Text { left, data }) => {
                *left = left.checked_sub(d.len()).ok_or(())?;
                data.extend(d);
            }
            (Msg::Data(d), Open::Files { left, now: Some((f, n)), .. }) => {
                *n = n.checked_sub(d.len() as u64).ok_or(())?;
                *left -= d.len() as u64;
                f.write_all(&d).map_err(|_| ())?;
            }
            (Msg::End, Open::Text { left: 0, data }) => {
                let t = String::from_utf8(std::mem::take(data)).map_err(|_| ())?;
                self.open = Open::No;
                return Ok(Some(Done::Text(t)));
            }
            (Msg::End, Open::Files { left: 0, count, done, now, .. }) if done.len() == *count && now.as_ref().map(|n| n.1 == 0).unwrap_or(true) => {
                let l = std::mem::take(done);
                self.open = Open::No;
                return Ok(Some(Done::Files(l)));
            }
            // Refused earlier: the rest is ignored.
            (_, Open::No) => {}
            _ => return Err(()),
        }
        Ok(None)
    }
}

impl Drop for Inbox {
    fn drop(&mut self) { self.drop_all(); }
}

/// A plain file name, whatever was received.
fn safe_name(n: &str) -> String {
    let n = n.rsplit(['/', '\\']).next().unwrap_or("");
    let n: String = n.chars().map(|c| if c.is_control() || "<>:\"|?*".contains(c) { '_' } else { c }).collect();
    let n = n.trim().trim_end_matches(['.', ' ']);
    let base = n.split('.').next().unwrap_or("").trim_end().to_uppercase();
    let device = matches!(base.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$") || (base.starts_with("COM") || base.starts_with("LPT")) && base.chars().count() == 4;
    if n.is_empty() { "Fichier".into() } else if device { format!("_{n}") } else { n.into() }
}

fn free(dir: &Path, name: &str) -> PathBuf {
    let (stem, ext) = name.rsplit_once('.').filter(|x| !x.0.is_empty()).map(|(s, e)| (s, format!(".{e}"))).unwrap_or((name, String::new()));
    (1..).map(|i| dir.join(if i == 1 { name.to_string() } else { format!("{stem} ({i}){ext}") })).find(|p| !p.exists()).unwrap_or_else(|| dir.join(name))
}

/// Puts it in the clipboard of this PC. Gives its number, to avoid sending it back.
pub fn put(d: Done) -> Result<u32, String> {
    {
        let c = Clip::open()?;
        match d { Done::Text(t) => c.set_text(&t)?, Done::Files(f) => c.set_files(&f)? }
    }
    Ok(clip::sequence())
}

/// Sends what is copied on this PC when the other one does not have it yet.
pub fn give(link: Arc<Link>, o: &Opts, seen: &Mutex<HashMap<Key, u32>>) {
    let now = clip::sequence();
    if !o.clipboard || now == 0 || super::lock(seen).insert(link.peer, now) == Some(now) { return; }
    let max = if o.files { o.max } else { 0 };
    std::thread::spawn(move || {
        // Passwords marked as private by their program stay here.
        if clip::is_secret() { return; }
        let Ok((files, text)) = Clip::open().map(|c| (c.files(), c.text())) else { return };
        if !files.is_empty() {
            let size: Option<u64> = files.iter().map(|f| std::fs::metadata(f).ok().filter(|m| m.is_file()).map(|m| m.len())).sum();
            if files.len() <= FILES && size.map(|s| s <= max).unwrap_or(false) { push(&link, Done::Files(files)); }
        } else if let Some(t) = text.filter(|t| t.len() <= TEXT) { push(&link, Done::Text(t)); }
    });
}

/// Waits for the network. False when it could not be sent whole.
pub fn push(link: &Link, d: Done) -> bool {
    match d {
        Done::Text(t) => link.send_bulk(Msg::Text { size: t.len() as u32 }) && t.as_bytes().chunks(CHUNK).all(|c| link.send_bulk(Msg::Data(c.to_vec()))) && link.send_bulk(Msg::End),
        Done::Files(l) => {
            let mut open = vec![];
            for f in l {
                let Some((h, n)) = File::open(&f).ok().and_then(|h| h.metadata().ok().map(|m| (h, m.len()))) else { return false };
                open.push((h, n, f.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()));
            }
            if !link.send_bulk(Msg::Files { count: open.len() as u16, size: open.iter().map(|o| o.1).sum() }) { return false; }
            for (mut h, size, name) in open {
                if !link.send_bulk(Msg::File { size, name }) { return false; }
                let mut left = size;
                while left > 0 {
                    let mut b = vec![0; CHUNK.min(left as usize)];
                    // Cut short: the other PC sees that the size is wrong and drops everything.
                    let Ok(n) = h.read(&mut b) else { return link.send_bulk(Msg::End) && false };
                    if n == 0 { return link.send_bulk(Msg::End) && false; }
                    b.truncate(n);
                    left -= n as u64;
                    if !link.send_bulk(Msg::Data(b)) { return false; }
                }
            }
            link.send_bulk(Msg::End)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_stay_in_their_folder() {
        for (n, r) in [("..\\..\\a.exe", "a.exe"), ("C:\\x\\é.txt", "é.txt"), ("a:b", "a_b"), ("con.txt", "_con.txt"), ("LPT1", "_LPT1"), ("..", "Fichier"), ("", "Fichier"), ("x. . ", "x"), ("a/", "Fichier"), ("a\u{0}\nb", "a__b")] { assert_eq!(safe_name(n), r, "{n:?}"); }
    }

    #[test]
    fn only_what_was_announced() {
        let mut i = Inbox::new(100);
        let d = |n: usize| Msg::Data(vec![b'a'; n]);
        let file = |size, name: &str| Msg::File { size, name: name.into() };
        let run = |i: &mut Inbox, l: Vec<Msg>| l.into_iter().filter_map(|m| i.take(m)).last();
        assert_eq!(run(&mut i, vec![Msg::Text { size: 5 }, d(2), d(3), Msg::End]), Some(Done::Text("aaaaa".into())));
        for bad in [
            vec![Msg::Text { size: 5 }, d(6), Msg::End], vec![Msg::Text { size: 5 }, d(4), Msg::End], vec![Msg::Text { size: (TEXT + 1) as u32 }, d(1), Msg::End], vec![d(1), Msg::End], vec![file(1, "x"), d(1), Msg::End],
            vec![Msg::Files { count: 1, size: 101 }, file(1, "x"), d(1), Msg::End], vec![Msg::Files { count: 0, size: 0 }, Msg::End], vec![Msg::Files { count: 1, size: 5 }, file(6, "x"), Msg::End], vec![Msg::Files { count: 1, size: 5 }, file(5, "x"), d(6), Msg::End],
            vec![Msg::Files { count: 1, size: 5 }, file(5, "x"), d(4), Msg::End], vec![Msg::Files { count: 2, size: 2 }, file(2, "x"), d(2), Msg::End], vec![Msg::Files { count: 1, size: 2 }, file(1, "x"), d(1), file(1, "y"), d(1), Msg::End],
            vec![Msg::Text { size: 1 }, Msg::Data(vec![0xFF]), Msg::End],
        ] { assert_eq!(run(&mut i, bad), None); }
        match run(&mut i, vec![Msg::Files { count: 3, size: 3 }, file(3, "a.txt"), d(3), file(0, "a.txt"), file(0, "..\\b"), Msg::End]) {
            Some(Done::Files(l)) => {
                assert_eq!(l.iter().map(|p| p.file_name().unwrap().to_string_lossy().into_owned()).collect::<Vec<_>>(), ["a.txt", "a (2).txt", "b"]);
                assert!(l.iter().all(|p| p.parent() == l[0].parent()) && std::fs::read(&l[0]).unwrap() == b"aaa");
                std::fs::remove_dir_all(l[0].parent().unwrap()).unwrap();
            }
            x => panic!("{x:?}"),
        }
        assert_eq!(run(&mut Inbox::new(0), vec![Msg::Files { count: 1, size: 1 }, file(1, "x"), d(1), Msg::End]), None);
    }

    #[test]
    fn unfinished_files_are_removed() {
        let mut i = Inbox::new(100);
        i.take(Msg::Files { count: 1, size: 5 });
        i.take(Msg::File { size: 5, name: "x".into() });
        let Open::Files { dir, .. } = &i.open else { panic!() };
        let dir = dir.clone();
        assert!(dir.join("x").exists());
        drop(i);
        assert!(!dir.exists());
    }
}
