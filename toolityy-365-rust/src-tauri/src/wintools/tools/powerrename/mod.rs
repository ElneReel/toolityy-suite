//! Renames many files at once: search and replace, numbers, dates, photo information.
//!
//! The page loads the items, asks for a preview after each change, then starts exactly what the
//! last preview showed. The last batch can be undone.

mod meta;

use super::super::engine::Tool;
use super::super::shellmenu::{MenuTool, Verb};
use crate::store;
use rand::Rng;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use windows::core::{HSTRING, PCWSTR};
use windows::Win32::Foundation::SYSTEMTIME;
use windows::Win32::Globalization::{GetDateFormatEx, NormalizationC, NormalizeString, ENUM_DATE_FORMATS_FLAGS};
use windows::Win32::Storage::FileSystem::{MoveFileExW, MOVE_FILE_FLAGS};
use windows::Win32::UI::Shell::StrCmpLogicalW;

const VERBS: &[Verb] = &[
    Verb { tool: "powerrename", verb: "rename", label: "Renommer en série…", on: &["*", "Directory"] },
    Verb { tool: "powerrename", verb: "inside", label: "Renommer le contenu en série…", on: &["Directory\\Background"] },
];
const MAX_ITEMS: usize = 100_000;
/// Lines sent to the page.
const MAX_ROWS: usize = 500;

#[derive(Debug, Clone, Default, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
struct Opts {
    search: String,
    replace: String,
    regex: bool,
    match_all: bool,
    case_sensitive: bool,
    /// "", "name" or "ext".
    part: String,
    no_files: bool,
    no_folders: bool,
    no_sub: bool,
    enumerate: bool,
    random: bool,
    /// "", "upper", "lower", "title" or "words".
    case: String,
    /// "created" (default), "modified" or "accessed".
    time: String,
    xmp: bool,
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

/// From the 100 ns units of Windows.
fn local_time(ticks: u64) -> SYSTEMTIME {
    let ms = (ticks / 10_000) as i64 - 11_644_473_600_000;
    chrono::DateTime::from_timestamp_millis(ms).map(|t| system_time(&t.with_timezone(&chrono::Local))).unwrap_or_default()
}

pub fn system_time(t: &chrono::DateTime<chrono::Local>) -> SYSTEMTIME {
    use chrono::{Datelike, Timelike};
    SYSTEMTIME {
        wYear: t.year() as u16, wMonth: t.month() as u16, wDayOfWeek: t.weekday().num_days_from_sunday() as u16, wDay: t.day() as u16,
        wHour: t.hour() as u16, wMinute: t.minute() as u16, wSecond: t.second() as u16, wMilliseconds: t.timestamp_subsec_millis() as u16,
    }
}
fn named(t: &SYSTEMTIME, format: &str) -> String {
    let mut b = [0u16; 128];
    let n = unsafe { GetDateFormatEx(PCWSTR::null(), ENUM_DATE_FORMATS_FLAGS(0), Some(t), &HSTRING::from(format), Some(&mut b), PCWSTR::null()) };
    let s = String::from_utf16_lossy(&b[..(n.max(1) - 1) as usize]);
    let mut c = s.chars();
    c.next().map(|f| f.to_uppercase().chain(c).collect()).unwrap_or_default()
}

/// Date code at the start of `s` (after the `$`): its length and its text.
pub fn date_token(s: &str, t: &SYSTEMTIME) -> Option<(usize, String)> {
    const CODES: [&str; 25] = ["YYYY", "YY", "Y", "MMMM", "MMM", "MM", "M", "DDDD", "DDD", "DD", "D", "HH", "H", "TT", "tt", "hh", "h", "mm", "m", "ss", "s", "fff", "ff", "f", ""];
    let c = *CODES.iter().find(|c| s.starts_with(**c))?;
    let h12 = if t.wHour % 12 == 0 { 12 } else { t.wHour % 12 };
    let v = match c {
        "YYYY" => format!("{:04}", t.wYear),
        "YY" => format!("{:02}", t.wYear % 100),
        "Y" => (t.wYear % 10).to_string(),
        "MMMM" => named(t, "MMMM"),
        "MMM" => named(t, "MMM"),
        "MM" => format!("{:02}", t.wMonth),
        "M" => t.wMonth.to_string(),
        "DDDD" => named(t, "dddd"),
        "DDD" => named(t, "ddd"),
        "DD" => format!("{:02}", t.wDay),
        "D" => t.wDay.to_string(),
        "HH" => format!("{h12:02}"),
        "H" => h12.to_string(),
        "TT" => if t.wHour < 12 { "AM" } else { "PM" }.into(),
        "tt" => if t.wHour < 12 { "am" } else { "pm" }.into(),
        "hh" => format!("{:02}", t.wHour),
        "h" => t.wHour.to_string(),
        "mm" => format!("{:02}", t.wMinute),
        "m" => t.wMinute.to_string(),
        "ss" => format!("{:02}", t.wSecond),
        "s" => t.wSecond.to_string(),
        "fff" => format!("{:03}", t.wMilliseconds),
        "ff" => format!("{:02}", t.wMilliseconds / 10),
        "f" => (t.wMilliseconds / 100).to_string(),
        _ => return None,
    };
    Some((c.len(), v))
}

// ---------------------------------------------------------------------------
// Replacement text
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
enum Part {
    Text(String),
    /// $0…$9 of the regular expression.
    Group(usize),
    Before,
    After,
}

fn number_after(s: &str, key: &str) -> Option<i64> {
    let r = &s[s.find(key)? + key.len()..];
    let end = r.char_indices().find(|(i, c)| !(c.is_ascii_digit() || (*i == 0 && *c == '-'))).map(|(i, _)| i).unwrap_or(r.len());
    r[..end].parse().ok()
}

fn random_text(code: &str) -> Option<String> {
    const LETTERS: &str = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
    const DIGITS: &str = "0123456789";
    let mut r = rand::thread_rng();
    if code.contains("ruuidv4") {
        let mut b: [u8; 16] = r.gen();
        b[6] = b[6] & 15 | 64;
        b[8] = b[8] & 63 | 128;
        let h = hex::encode(b);
        return Some([&h[..8], &h[8..12], &h[12..16], &h[16..20], &h[20..]].join("-"));
    }
    let (n, set) = [("rstringalnum=", LETTERS.to_string() + DIGITS), ("rstringalpha=", LETTERS.into()), ("rstringdigit=", DIGITS.into())].into_iter().find_map(|(k, s)| Some((number_after(code, k)?, s)))?;
    let set = set.as_bytes();
    // Windows does not accept longer names anyway.
    Some((0..n.clamp(0, 255)).map(|_| set[r.gen_range(0..set.len())] as char).collect())
}

struct Ctx<'a> {
    o: &'a Opts,
    index: i64,
    time: &'a SYSTEMTIME,
    meta: Option<&'a meta::Map>,
}

fn expand(ctx: &Ctx) -> Vec<Part> {
    let mut out: Vec<Part> = Vec::new();
    let push = |out: &mut Vec<Part>, s: &str| match out.last_mut() {
        Some(Part::Text(t)) => t.push_str(s),
        _ => out.push(Part::Text(s.into())),
    };
    let mut s = ctx.o.replace.as_str();
    while let Some(i) = s.find('$') {
        push(&mut out, &s[..i]);
        let r = &s[i + 1..];
        s = r;
        if let Some(rest) = r.strip_prefix('$') {
            push(&mut out, if ctx.o.regex { "$" } else { "$$" });
            s = rest;
            continue;
        }
        if let Some(end) = r.starts_with('{').then(|| r.find('}')).flatten() {
            let code = &r[1..end];
            let v = ctx.o.random.then(|| random_text(code)).flatten().or_else(|| ctx.o.enumerate.then(|| {
                let (start, step, pad) = (number_after(code, "start=").unwrap_or(0), number_after(code, "increment=").unwrap_or(1), number_after(code, "padding=").unwrap_or(0).clamp(0, 200) as usize);
                let n = start.saturating_add(step.saturating_mul(ctx.index));
                // The sign is not counted, as in PowerRename: -5 on 3 digits is -005.
                format!("{}{:0pad$}", if n < 0 { "-" } else { "" }, n.unsigned_abs())
            }));
            if let Some(v) = v {
                push(&mut out, &v);
                s = &r[end + 1..];
                continue;
            }
        }
        if let Some(n) = meta::name_at(r) {
            // A missing value shows its code, so that it is not overlooked.
            push(&mut out, &ctx.meta.and_then(|m| m.get(n).cloned()).unwrap_or_else(|| format!("${n}")));
            s = &r[n.len()..];
            continue;
        }
        if let Some((n, v)) = date_token(r, ctx.time) {
            push(&mut out, &v);
            s = &r[n..];
            continue;
        }
        if ctx.o.regex {
            let p = match r.chars().next() {
                Some('&') => Some(Part::Group(0)),
                Some(c @ '0'..='9') => Some(Part::Group(c as usize - '0' as usize)),
                Some('`') => Some(Part::Before),
                Some('\'') => Some(Part::After),
                _ => None,
            };
            if let Some(p) = p {
                out.push(p);
                s = &r[1..];
                continue;
            }
        }
        push(&mut out, "$");
    }
    push(&mut out, s);
    out
}

// ---------------------------------------------------------------------------
// One name
// ---------------------------------------------------------------------------

/// Composed accents and normal spaces: "é" typed on a keyboard finds the "é" of a Mac.
fn normal(s: &str) -> String {
    let s = s.replace('\u{a0}', " ");
    if s.is_ascii() {
        return s;
    }
    let w: Vec<u16> = s.encode_utf16().collect();
    unsafe {
        let n = NormalizeString(NormalizationC, &w, None);
        let mut b = vec![0u16; n.max(0) as usize];
        let n = NormalizeString(NormalizationC, &w, Some(&mut b));
        if n > 0 { String::from_utf16_lossy(&b[..n as usize]) } else { s }
    }
}

fn compile(o: &Opts) -> Result<fancy_regex::Regex, String> {
    let s = normal(&o.search);
    let s = if o.regex { s } else { fancy_regex::escape(&s).into_owned() };
    fancy_regex::RegexBuilder::new(&s).case_insensitive(!o.case_sensitive).backtrack_limit(200_000).build().map_err(|_| "Cette expression n’est pas valable.".into())
}

/// The new text, or None when nothing matches.
fn replace(re: &fancy_regex::Regex, all: bool, src: &str, parts: &[Part]) -> Result<Option<String>, String> {
    let (mut out, mut last, mut found) = (String::new(), 0, false);
    for c in re.captures_iter(src) {
        let c = c.map_err(|_| "Cette expression est trop longue à calculer.")?;
        let m = c.get(0).unwrap();
        found = true;
        out.push_str(&src[last..m.start()]);
        for p in parts {
            out.push_str(match p {
                Part::Text(t) => t,
                Part::Group(i) => c.get(*i).map(|g| g.as_str()).unwrap_or(""),
                Part::Before => &src[..m.start()],
                Part::After => &src[m.end()..],
            });
        }
        last = m.end();
        if !all {
            break;
        }
    }
    out.push_str(&src[last..]);
    Ok(found.then_some(out))
}

/// ("photo", ".jpg"). A name that starts with its only dot has no extension.
pub fn split_name(n: &str) -> (&str, &str) {
    match n.rfind('.') {
        Some(i) if i > 0 => n.split_at(i),
        _ => (n, ""),
    }
}

fn is_punct(c: char) -> bool {
    !c.is_alphanumeric() && !c.is_whitespace() && !c.is_control()
}

fn upper(c: char) -> char {
    let mut u = c.to_uppercase();
    match (u.next(), u.next()) { (Some(x), None) => x, _ => c }
}

fn lower(c: char) -> char {
    c.to_lowercase().next().unwrap_or(c)
}

/// Capital at the start of each word; `title` leaves the small English words, as PowerRename does.
fn words(s: &str, title: bool) -> String {
    const SMALL: [&str; 16] = ["a", "an", "to", "the", "at", "by", "for", "in", "of", "on", "up", "and", "as", "but", "or", "nor"];
    let mut c: Vec<char> = s.chars().collect();
    let len = c.iter().rposition(|x| !x.is_whitespace() && !is_punct(*x)).map(|i| i + 1).unwrap_or(0);
    let mut first = true;
    for i in 0..len {
        // "don't" stays one word, 'word' in quotes does not.
        let start = i == 0 || c[i - 1].is_whitespace() || (is_punct(c[i - 1]) && (c[i - 1] != '\'' || i == 1 || is_punct(c[i - 2]) || c[i - 2].is_whitespace()));
        if start && (c[i].is_whitespace() || is_punct(c[i])) {
            continue;
        }
        let capital = start && (!title || {
            let w: String = c[i..len].iter().take_while(|x| !x.is_whitespace() && !is_punct(**x)).map(|x| lower(*x)).collect();
            first || i + w.chars().count() == len || !SMALL.contains(&w.as_str())
        });
        if capital {
            first = false;
        }
        c[i] = if capital { upper(c[i]) } else { lower(c[i]) };
    }
    c.into_iter().collect()
}

fn change_case(n: &str, o: &Opts, folder: bool) -> String {
    let (stem, ext) = if folder { (n, "") } else { split_name(n) };
    let f = |s: &str, on: bool| -> String {
        if !on { return s.into(); }
        match o.case.as_str() { "upper" => s.chars().map(upper).collect(), "lower" => s.chars().map(lower).collect(), _ => s.into() }
    };
    match o.case.as_str() {
        "upper" | "lower" => f(stem, folder || o.part != "ext") + &f(ext, o.part != "name"),
        "title" | "words" if o.part != "ext" || folder => words(stem, o.case == "title") + ext,
        _ => n.into(),
    }
}

/// None: this item keeps its name. The counter only moves when the text was found.
fn new_name(name: &str, folder: bool, o: &Opts, re: Option<&fancy_regex::Regex>, parts: &dyn Fn(i64) -> Vec<Part>, index: &mut i64) -> Result<Option<String>, String> {
    if folder && o.part == "ext" {
        return Ok(None);
    }
    let (stem, ext) = split_name(name);
    let src = normal(match o.part.as_str() { "name" if !folder => stem, "ext" => ext.trim_start_matches('.'), _ => name });
    let changed = match re {
        Some(re) if !src.is_empty() => replace(re, o.match_all, &src, &parts(*index))?,
        _ => None,
    };
    if changed.is_some() {
        *index += 1;
    } else if o.case.is_empty() {
        return Ok(None);
    }
    let part = changed.unwrap_or(src);
    let full = match o.part.as_str() {
        "name" if !folder => part + ext,
        "ext" if ext.is_empty() => name.into(),
        "ext" => format!("{stem}.{part}"),
        _ => part,
    };
    let full = full.trim_start().trim_end_matches(|c: char| c.is_whitespace() || c == '.');
    let full = change_case(full, o, folder);
    // A name that only differs by the way its accents are stored is the same name.
    Ok((normal(name) != normal(&full) || (name.contains('\u{a0}') && name != full)).then_some(full))
}

fn problem(new: &str, path_len: usize, folder: bool) -> Option<&'static str> {
    let base = new.split('.').next().unwrap_or("").trim_end().to_ascii_uppercase();
    let reserved = ["CON", "PRN", "AUX", "NUL"].contains(&base.as_str()) || (base.len() == 4 && (base.starts_with("COM") || base.starts_with("LPT")) && base.as_bytes()[3].is_ascii_digit() && base.as_bytes()[3] != b'0');
    if new.is_empty() {
        Some("Nom vide")
    } else if new.chars().any(|c| "<>:\"/\\|?*".contains(c) || (c as u32) < 32) {
        Some("Caractère interdit")
    } else if reserved {
        Some("Nom réservé par Windows")
    } else if path_len > if folder { 247 } else { 260 } || new.encode_utf16().count() > 255 {
        Some("Nom trop long")
    } else {
        None
    }
}

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct Item {
    path: PathBuf,
    name: String,
    folder: bool,
    depth: u32,
    /// Creation, change and last access, in local time.
    times: [SYSTEMTIME; 3],
}

#[derive(Default)]
struct Session {
    items: Vec<Item>,
    cut: bool,
    meta: HashMap<(usize, bool), meta::Map>,
    /// What the last preview showed: (item, new name).
    plan: Vec<(usize, String)>,
    version: u64,
}

static SESSION: Mutex<Option<Session>> = Mutex::new(None);
static STOP: AtomicBool = AtomicBool::new(false);

fn item(path: PathBuf, depth: u32) -> Option<Item> {
    let m = std::fs::symlink_metadata(&path).ok()?;
    let name = path.file_name()?.to_string_lossy().to_string();
    // A name Windows itself cannot read as text would be damaged.
    if std::ffi::OsStr::new(&name) != path.file_name()? {
        return None;
    }
    // A link to a folder counts as a folder, but is never opened.
    Some(Item { folder: m.file_attributes() & 0x10 != 0, name, depth, times: [local_time(m.creation_time()), local_time(m.last_write_time()), local_time(m.last_access_time())], path })
}

/// Same order as the Explorer: "2" before "10".
fn natural(l: &mut [PathBuf]) {
    let key = |p: &PathBuf| HSTRING::from(p.file_name().unwrap_or(p.as_os_str()));
    l.sort_by(|a, b| unsafe { StrCmpLogicalW(&key(a), &key(b)) }.cmp(&0));
}

fn add_all(mut paths: Vec<PathBuf>, depth: u32, s: &mut Session) {
    natural(&mut paths);
    for p in paths {
        if s.items.len() >= MAX_ITEMS || STOP.load(Ordering::SeqCst) {
            s.cut = true;
            return;
        }
        let Some(i) = item(p, depth) else { continue };
        let link = std::fs::symlink_metadata(&i.path).map(|m| m.file_attributes() & 0x400 != 0).unwrap_or(true);
        let (path, folder) = (i.path.clone(), i.folder && !link);
        s.items.push(i);
        if folder && depth < 100 {
            add_all(std::fs::read_dir(path).into_iter().flatten().flatten().map(|e| e.path()).collect(), depth + 1, s);
        }
    }
}

fn load(paths: Vec<PathBuf>, inside: bool) -> Session {
    let mut s = Session::default();
    STOP.store(false, Ordering::SeqCst);
    let paths = if inside { paths.iter().flat_map(|p| std::fs::read_dir(p).into_iter().flatten().flatten().map(|e| e.path())).collect() } else { paths };
    add_all(paths, 0, &mut s);
    s
}

fn low(p: &Path) -> String {
    p.to_string_lossy().to_lowercase()
}

fn preview(s: &mut Session, o: &Opts, skip: &HashSet<usize>, only: bool) -> Result<Value, String> {
    let re = if o.search.is_empty() { None } else { Some(compile(o)?) };
    let wants_meta = o.replace.match_indices('$').any(|(i, _)| meta::name_at(&o.replace[i + 1..]).is_some());
    let mut index = 0;
    let mut new: Vec<(usize, String, Option<&'static str>)> = Vec::new();
    for (i, it) in s.items.iter().enumerate() {
        if skip.contains(&i) || (it.folder && o.no_folders) || (!it.folder && o.no_files) || (it.depth > 0 && o.no_sub) {
            continue;
        }
        if wants_meta && !it.folder && meta::supported(&it.path) {
            s.meta.entry((i, o.xmp)).or_insert_with(|| meta::read(&it.path, o.xmp));
        }
        let time = &it.times[match o.time.as_str() { "modified" => 1, "accessed" => 2, _ => 0 }];
        let found = s.meta.get(&(i, o.xmp));
        let parts = |index| expand(&Ctx { o, index, time, meta: found });
        if let Some(n) = new_name(&it.name, it.folder, o, re.as_ref(), &parts, &mut index)? {
            let len = it.path.as_os_str().encode_wide().count() + n.encode_utf16().count() - it.name.encode_utf16().count().min(it.path.as_os_str().encode_wide().count());
            let e = problem(&n, len, it.folder);
            new.push((i, n, e));
        }
    }
    // Two items with the same new name, or a name that is already taken by something that stays.
    let target = |i: usize, n: &str| low(&s.items[i].path.with_file_name(n));
    loop {
        let mut count: HashMap<String, usize> = HashMap::new();
        for (i, n, e) in &new {
            if e.is_none() { *count.entry(target(*i, n)).or_default() += 1; }
        }
        let leaving: HashSet<String> = new.iter().filter(|x| x.2.is_none()).map(|x| low(&s.items[x.0].path)).collect();
        let mut again = false;
        for x in new.iter_mut().filter(|x| x.2.is_none()) {
            let t = target(x.0, &x.1);
            if count[&t] > 1 {
                x.2 = Some("Deux éléments auraient ce nom");
            } else if !leaving.contains(&t) && std::fs::symlink_metadata(&t).is_ok() {
                x.2 = Some("Ce nom existe déjà");
            }
            again |= x.2.is_some();
        }
        // An item that keeps its name may block another one: check again.
        if !again { break; }
    }
    s.version += 1;
    s.plan = new.iter().filter(|x| x.2.is_none()).map(|x| (x.0, x.1.clone())).collect();
    let by: HashMap<usize, &(usize, String, Option<&'static str>)> = new.iter().map(|x| (x.0, x)).collect();
    let rows: Vec<Value> = s.items.iter().enumerate().filter(|(i, _)| !only || by.contains_key(i)).take(MAX_ROWS).map(|(i, it)| {
        let n = by.get(&i);
        json!({ "id": i, "name": it.name, "folder": it.folder, "depth": it.depth, "dir": it.path.parent().map(|p| p.to_string_lossy()), "new": n.map(|n| &n.1), "problem": n.and_then(|n| n.2) })
    }).collect();
    Ok(json!({ "version": s.version, "total": s.items.len(), "cut": s.cut, "count": s.plan.len(), "problems": new.len() - s.plan.len(), "shown": if only { new.len() } else { s.items.len() }, "rows": rows }))
}

// ---------------------------------------------------------------------------
// Renaming and undo
// ---------------------------------------------------------------------------

/// Never replaces anything.
fn move_item(from: &Path, to: &Path) -> Result<(), String> {
    let long = |p: &Path| HSTRING::from(if p.to_string_lossy().starts_with("\\\\") { p.as_os_str().to_owned() } else { format!("\\\\?\\{}", p.display()).into() }.as_os_str());
    unsafe { MoveFileExW(&long(from), &long(to), MOVE_FILE_FLAGS(0)) }.map_err(|e| match e.code().0 as u32 & 0xffff {
        5 => "accès refusé".into(),
        32 => "ouvert dans un autre programme".into(),
        80 | 183 => "ce nom existe déjà".into(),
        2 | 3 => "introuvable".into(),
        _ => e.message().to_string(),
    })
}

/// Renames inside folders before the folders themselves. Returns the moves really done.
fn run(mut todo: Vec<(PathBuf, String)>, errors: &mut Vec<String>) -> Vec<(PathBuf, PathBuf)> {
    let mut done = Vec::new();
    todo.sort_by_key(|(p, _)| std::cmp::Reverse(p.components().count()));
    let mut turn = 0;
    while !todo.is_empty() {
        // One folder level at a time: names may be exchanged between its items.
        let dir = todo[0].0.parent().map(Path::to_path_buf).unwrap_or_default();
        let (mut group, rest): (Vec<_>, Vec<_>) = todo.into_iter().partition(|(p, _)| p.parent() == Some(&dir));
        todo = rest;
        while !group.is_empty() {
            let before = group.len();
            let taken: HashSet<String> = group.iter().map(|(p, _)| low(p)).collect();
            group.retain(|(from, name)| {
                let to = dir.join(name);
                if low(&to) != low(from) && taken.contains(&low(&to)) {
                    return true;
                }
                match move_item(from, &to) {
                    Ok(()) => done.push((from.clone(), to)),
                    Err(e) => errors.push(format!("{} : {e}", from.display())),
                }
                false
            });
            if group.len() == before {
                // A circle (a → b, b → a): one of them goes aside for a moment.
                turn += 1;
                let aside = dir.join(format!("~toolityy{}-{turn}.tmp", std::process::id()));
                match move_item(&group[0].0, &aside) {
                    Ok(()) => { done.push((group[0].0.clone(), aside.clone())); group[0].0 = aside; }
                    Err(e) => { errors.push(format!("{} : {e}", group[0].0.display())); group.remove(0); }
                }
            }
        }
    }
    done
}

/// Undoes in reverse order. Returns what could not be put back.
fn undo(moves: Vec<(PathBuf, PathBuf)>, errors: &mut Vec<String>) -> Vec<(PathBuf, PathBuf)> {
    let mut left: Vec<(PathBuf, PathBuf)> = moves.into_iter().rev().filter(|(from, to)| match move_item(to, from) {
        Ok(()) => false,
        Err(e) => { errors.push(format!("{} : {e}", to.display())); true }
    }).collect();
    left.reverse();
    left
}

#[derive(Serialize, Deserialize)]
struct Journal {
    when: String,
    moves: Vec<(PathBuf, PathBuf)>,
}

fn journal_file() -> PathBuf {
    store::get_appdata_root().join("rename-undo.json")
}

fn journal() -> Option<Journal> {
    serde_json::from_slice(&std::fs::read(journal_file()).ok()?).ok()
}

fn write_journal(moves: Vec<(PathBuf, PathBuf)>, when: String) -> Result<(), String> {
    if moves.is_empty() {
        let _ = std::fs::remove_file(journal_file());
        return Ok(());
    }
    store::write_atomic(&journal_file(), &serde_json::to_vec(&Journal { when, moves }).map_err(|e| e.to_string())?)
}

fn undo_info() -> Value {
    journal().map(|j| json!({ "when": j.when, "count": j.moves.len() })).unwrap_or(Value::Null)
}

pub fn create(_opts: &Value) -> Option<Box<dyn Tool>> {
    MenuTool::create("powerrename", VERBS)
}

pub fn call(_app: &tauri::AppHandle, method: &str, args: Value) -> Result<Value, String> {
    if method == "stop" {
        STOP.store(true, Ordering::SeqCst);
        return Ok(Value::Null);
    }
    let mut session = SESSION.lock().unwrap_or_else(|e| e.into_inner());
    match method {
        "load" => {
            let paths: Vec<PathBuf> = serde_json::from_value(args["paths"].clone()).map_err(|_| "Demande invalide.")?;
            if paths.is_empty() || paths.iter().any(|p| !p.is_absolute()) {
                return Err("Choisissez des fichiers ou un dossier.".into());
            }
            let s = load(paths, args["inside"].as_bool().unwrap_or(false));
            let r = json!({ "total": s.items.len(), "cut": s.cut, "undo": undo_info() });
            *session = Some(s);
            Ok(r)
        }
        "undoInfo" => Ok(undo_info()),
        "preview" => {
            let o: Opts = serde_json::from_value(args["opts"].clone()).map_err(|_| "Demande invalide.")?;
            let skip: HashSet<usize> = serde_json::from_value(args["skip"].clone()).unwrap_or_default();
            // PowerRename accepts 1024 characters.
            if o.search.chars().count() > 1024 || o.replace.chars().count() > 1024 {
                return Err("Texte trop long.".into());
            }
            preview(session.as_mut().ok_or("Choisissez des fichiers ou un dossier.")?, &o, &skip, args["only"].as_bool().unwrap_or(false))
        }
        "rename" => {
            let s = session.as_mut().filter(|s| Some(s.version) == args["version"].as_u64() && !s.plan.is_empty()).ok_or("L’aperçu a changé. Vérifiez-le puis recommencez.")?;
            let todo: Vec<(PathBuf, String)> = s.plan.iter().map(|(i, n)| (s.items[*i].path.clone(), n.clone())).collect();
            let mut errors = Vec::new();
            let done = run(todo, &mut errors);
            *session = None;
            let kept = write_journal(done.clone(), chrono::Local::now().format("%d/%m/%Y à %H:%M").to_string());
            if let Err(e) = kept {
                errors.push(format!("L’annulation ne sera pas possible : {e}"));
            }
            let temp = |p: &Path| p.file_name().map(|n| n.to_string_lossy().starts_with("~toolityy")).unwrap_or(false);
            Ok(json!({ "done": done.iter().filter(|(_, to)| !temp(to)).count(), "errors": errors.iter().take(100).collect::<Vec<_>>(), "undo": undo_info() }))
        }
        "undo" => {
            let j = journal().ok_or("Rien à annuler.")?;
            let mut errors = Vec::new();
            let n = j.moves.len();
            let left = undo(j.moves, &mut errors);
            let done = n - left.len();
            write_journal(left, j.when)?;
            *session = None;
            Ok(json!({ "done": done, "errors": errors.iter().take(100).collect::<Vec<_>>(), "undo": undo_info() }))
        }
        _ => Err("Action inconnue.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const T: SYSTEMTIME = SYSTEMTIME { wYear: 2024, wMonth: 5, wDayOfWeek: 1, wDay: 6, wHour: 15, wMinute: 7, wSecond: 8, wMilliseconds: 95 };

    fn one(o: &Opts, name: &str, index: &mut i64) -> String {
        let re = if o.search.is_empty() { None } else { Some(compile(o).unwrap()) };
        let parts = |index| expand(&Ctx { o, index, time: &T, meta: None });
        new_name(name, false, o, re.as_ref(), &parts, index).unwrap().unwrap_or_else(|| name.into())
    }
    fn r(o: Opts, search: &str, replace: &str, name: &str) -> String {
        one(&Opts { search: search.into(), replace: replace.into(), ..o }, name, &mut 0)
    }
    fn re() -> Opts {
        Opts { regex: true, ..Default::default() }
    }

    /// Same tables as the tests of PowerRename.
    #[test]
    fn search_and_replace() {
        let d = Opts::default;
        assert_eq!(r(d(), "foo", "big", "foobar"), "bigbar");
        assert_eq!(r(d(), "foo", "", "foobar"), "bar");
        assert_eq!(r(d(), "B", "BB", "ABA"), "ABBA");
        assert_eq!(r(d(), ".*", "Foo", "AAAAAA"), "AAAAAA");
        let all = || Opts { match_all: true, ..Default::default() };
        assert_eq!(r(all(), "B", "A", "ABBBA"), "AAAAA");
        assert_eq!(r(all(), ".*", "Foo", ".*Bar.*"), "FooBarFoo");
        let case = || Opts { case_sensitive: true, match_all: true, ..Default::default() };
        assert_eq!(r(case(), "b", "BBB", "AbABAb"), "ABBBABABBB");
        assert_eq!(r(case(), "Foo", "boo", "foobar"), "foobar");
        assert_eq!(r(re(), ".*", "Foo", "AAAAAA"), "Foo");
        assert_eq!(r(re(), "(foo)(bar)", "$2_$1_$0_$$1", "foobar"), "bar_foo_foobar_$1");
        assert_eq!(r(re(), "(?<=a)b(?!c)", "X", "bcabcab"), "bcabcaX");
        // An accent stored in two pieces is found.
        assert_eq!(r(d(), "é", "e", "e\u{301}te"), "ete");
        assert!(compile(&Opts { search: "(".into(), ..re() }).is_err());
    }

    #[test]
    fn numbers_and_random() {
        let e = || Opts { enumerate: true, ..re() };
        assert_eq!(r(Opts { enumerate: true, ..Default::default() }, "bar", "$1bar_${}", "foobar"), "foo$1bar_0");
        assert_eq!(r(re(), "bar", "$1bar_${}", "foobar"), "foobar_${}");
        assert_eq!(r(e(), "bar", "_${}_bar_${}", "foobar"), "foo_0_bar_0");
        let o = Opts { search: "bar".into(), replace: "bar_${increment=10,start=100,padding=5}".into(), ..e() };
        let mut n = 1;
        assert_eq!(one(&o, "foobar", &mut n), "foobar_00110");
        // Nothing found: the number is not used up.
        assert_eq!(one(&o, "other", &mut n), "other");
        assert_eq!(one(&o, "bar", &mut n), "bar_00120");
        assert_eq!(r(e(), "a", "${start=-5,padding=3}", "a"), "-005");
        let x = r(Opts { random: true, ..e() }, "a", "${rstringdigit=6}-${rstringalpha=3}-${ruuidv4}-${}", "a");
        let p: Vec<&str> = x.splitn(3, '-').collect();
        assert!(p[0].len() == 6 && p[0].bytes().all(|b| b.is_ascii_digit()) && p[1].bytes().all(|b| b.is_ascii_alphabetic()) && p[2].len() == 38 && p[2].ends_with("-0"), "{x}");
    }

    #[test]
    fn dates() {
        assert_eq!(r(Opts::default(), "a", "$YYYY-$MM-$DD $hh$mm$ss $HH$tt $fff$f", "a"), "2024-05-06 150708 03pm 0950");
        assert_eq!(r(Opts::default(), "a", "$YY$Y$M$D$H$TT$h$m$s$ff", "a"), "2445" .to_string() + "63PM157809");
        assert!(r(Opts::default(), "a", "$MMMM", "a").chars().next().unwrap().is_uppercase());
        // Not the day followed by letters.
        assert_eq!(r(Opts::default(), "a", "$DATE_TAKEN_YYYY $HEIGHT", "a"), "$DATE_TAKEN_YYYY $HEIGHT");
        assert_eq!(r(re(), "a", "$$YYYY", "a"), "$YYYY");
    }

    #[test]
    fn name_or_extension_only_and_case() {
        let part = |p: &str, case: &str| Opts { part: p.into(), case: case.into(), match_all: true, ..Default::default() };
        assert_eq!(r(part("name", ""), "a", "b", "aa.data"), "bb.data");
        assert_eq!(r(part("ext", ""), "a", "b", "aa.data"), "aa.dbtb");
        assert_eq!(r(part("ext", ""), "a", "b", "aa"), "aa");
        assert_eq!(r(part("", "upper"), "", "", "été.txt"), "ÉTÉ.TXT");
        assert_eq!(r(part("name", "upper"), "", "", "a.txt"), "A.txt");
        assert_eq!(r(part("ext", "lower"), "", "", "A.TXT"), "A.txt");
        assert_eq!(r(part("", "title"), "", "", "THE lord of the rings and.txt"), "The Lord of the Rings And.txt");
        assert_eq!(r(part("", "words"), "", "", "it's of 'my' own-thing.TXT"), "It's Of 'My' Own-Thing.TXT");
        assert_eq!(r(part("", ""), "x", "", " x a. "), "a");
    }

    #[test]
    fn bad_names_are_seen() {
        assert!(problem("a?b", 10, false).is_some() && problem("", 1, false).is_some() && problem("nul.txt", 1, false).is_some() && problem("COM1", 1, false).is_some());
        assert!(problem("a", 261, false).is_some() && problem("a", 248, true).is_some());
        assert!(problem("com0.txt", 260, false).is_none() && problem("console", 247, true).is_none());
    }

    #[test]
    fn renames_and_undoes_a_real_folder() {
        let d = std::env::temp_dir().join(format!("toolityy_rename_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("dos 1\\dos 2")).unwrap();
        for f in ["2.txt", "10.txt", "1.txt", "keep.md", "dos 1\\f 1.txt", "dos 1\\dos 2\\f 2.txt"] {
            std::fs::write(d.join(f), f).unwrap();
        }
        let tree = |d: &Path| { let mut l: Vec<String> = walkdir::WalkDir::new(d).min_depth(1).into_iter().flatten().map(|e| e.path().strip_prefix(d).unwrap().to_string_lossy().to_string()).collect(); l.sort(); l };
        let before = tree(&d);

        // Everything below, folders included.
        let mut s = load(vec![d.clone()], true);
        assert_eq!(s.items.iter().map(|i| i.name.as_str()).collect::<Vec<_>>(), ["1.txt", "2.txt", "10.txt", "dos 1", "dos 2", "f 2.txt", "f 1.txt", "keep.md"]);
        let v = preview(&mut s, &Opts { search: " ".into(), replace: "_".into(), ..Default::default() }, &HashSet::new(), true).unwrap();
        assert_eq!((v["count"].as_u64(), v["problems"].as_u64()), (Some(4), Some(0)));
        let mut errors = Vec::new();
        let plan = |s: &Session| s.plan.iter().map(|(i, n)| (s.items[*i].path.clone(), n.clone())).collect::<Vec<_>>();
        let done = run(plan(&s), &mut errors);
        assert!(errors.is_empty() && d.join("dos_1\\dos_2\\f_2.txt").exists(), "{errors:?}");
        assert!(undo(done, &mut errors).is_empty() && errors.is_empty());
        assert_eq!(tree(&d), before);

        // 1 → 2, 2 → 3: a chain is fine. 10 → 2 would collide.
        let mut s = load(vec![d.join("1.txt"), d.join("2.txt")], false);
        let o = Opts { search: "\\d".into(), replace: "${start=2}".into(), enumerate: true, ..re() };
        assert_eq!(preview(&mut s, &o, &HashSet::new(), true).unwrap()["count"], 2);
        let done = run(plan(&s), &mut errors);
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!((std::fs::read_to_string(d.join("2.txt")).unwrap(), std::fs::read_to_string(d.join("3.txt")).unwrap()), ("1.txt".into(), "2.txt".into()));
        undo(done, &mut errors);
        assert_eq!(tree(&d), before);

        // An exchange of names.
        let done = run(vec![(d.join("1.txt"), "2.txt".into()), (d.join("2.txt"), "1.txt".into())], &mut errors);
        assert_eq!((errors.len(), std::fs::read_to_string(d.join("1.txt")).unwrap()), (0, "2.txt".into()));
        undo(done, &mut errors);
        assert_eq!((tree(&d), std::fs::read_to_string(d.join("1.txt")).unwrap()), (before.clone(), "1.txt".into()));

        // Same name for two items, name already there, left out by hand, change of case only.
        let mut s = load(vec![d.clone()], true);
        let v = preview(&mut s, &Opts { search: "^\\d+".into(), replace: "x".into(), ..re() }, &HashSet::new(), true).unwrap();
        assert_eq!((v["count"].as_u64(), v["problems"].as_u64()), (Some(0), Some(3)));
        let v = preview(&mut s, &Opts { search: "10".into(), replace: "2".into(), ..Default::default() }, &HashSet::new(), true).unwrap();
        assert_eq!((v["problems"].as_u64(), v["rows"][0]["problem"].as_str()), (Some(1), Some("Ce nom existe déjà")));
        let v = preview(&mut s, &Opts { case: "upper".into(), no_folders: true, no_sub: true, ..Default::default() }, &HashSet::from([0]), true).unwrap();
        assert_eq!((v["count"].as_u64(), v["problems"].as_u64()), (Some(3), Some(0)));
        // Never over an existing file.
        assert!(move_item(&d.join("1.txt"), &d.join("2.txt")).is_err());
        std::fs::remove_dir_all(&d).unwrap();
    }
}
