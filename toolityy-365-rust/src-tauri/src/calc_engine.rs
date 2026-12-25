use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use std::time::Instant;

use crate::calc_functions::{canonical, NAMES};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CalcRequest {
    /// "A1" keys belong to the calculated sheet; "Other sheet!A1" keys are only
    /// there to resolve references to other sheets.
    pub cells: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CalcResponse {
    pub values: HashMap<String, String>,
    pub numeric: HashMap<String, f64>,
    /// Serial numbers of the dates, to sort them.
    #[serde(default)]
    pub dates: HashMap<String, f64>,
    pub evaluated_count: usize,
    pub elapsed_us: u128,
}

const MAX_ROW: usize = 1_048_576;
const MAX_COL: usize = 16_384;
/// A running balance is a chain as long as the column: the evaluation runs on a
/// thread with a large stack, and a longer chain gives an error, not a crash.
const EVAL_STACK: usize = 512 * 1024 * 1024;
const MAX_DEPTH: usize = 20_000;

const ERR_SYNTAX: &str = "#ERREUR!";
pub const ERR_VALUE: &str = "#VALUE!";
pub const ERR_DIV: &str = "#DIV/0!";

/// Values of a block of cells, row by row.
#[derive(Debug)]
pub struct Arr {
    pub rows: usize,
    pub cols: usize,
    pub v: Vec<Val>,
}

#[derive(Debug, Clone)]
pub enum Val {
    Num(f64),
    /// Spreadsheet serial number shown as a date.
    Date(f64),
    Str(String),
    Bool(bool),
    /// English code; it is translated when shown.
    Err(String),
    Empty,
    /// A reference, even to a single cell.
    Area(Area),
    Arr(Rc<Arr>),
}

pub fn err(code: &str) -> Val {
    Val::Err(code.to_string())
}

impl Val {
    /// Value for arithmetic: a text that is not a number is an error, as in
    /// Excel, instead of silently counting as zero.
    pub fn num(&self) -> Result<f64, Val> {
        match self {
            Val::Num(n) | Val::Date(n) => Ok(*n),
            Val::Bool(b) => Ok(if *b { 1.0 } else { 0.0 }),
            Val::Empty => Ok(0.0),
            Val::Str(s) => text_to_num(s).ok_or_else(|| err(ERR_VALUE)),
            Val::Err(_) => Err(self.clone()),
            Val::Area(_) | Val::Arr(_) => Err(err(ERR_VALUE)),
        }
    }

    pub fn truth(&self) -> Result<bool, Val> {
        match self {
            Val::Bool(b) => Ok(*b),
            Val::Num(n) | Val::Date(n) => Ok(*n != 0.0),
            Val::Str(s) => match s.to_lowercase().as_str() {
                "vrai" | "true" => Ok(true),
                "faux" | "false" => Ok(false),
                _ => Err(err(ERR_VALUE)),
            },
            Val::Empty => Ok(false),
            Val::Err(_) => Err(self.clone()),
            Val::Area(_) | Val::Arr(_) => Err(err(ERR_VALUE)),
        }
    }

    pub fn to_display(&self) -> String {
        match self {
            Val::Num(n) => format_number(*n),
            Val::Date(n) => format_serial_date(*n),
            Val::Str(s) => s.clone(),
            Val::Bool(b) => if *b { "VRAI".into() } else { "FAUX".into() },
            Val::Err(e) => french_error(e),
            Val::Empty | Val::Area(_) => String::new(),
            Val::Arr(a) => a.v.first().map(Val::to_display).unwrap_or_default(),
        }
    }
}

fn format_number(n: f64) -> String {
    if !n.is_finite() {
        return "#NOMBRE!".to_string();
    }
    if n != 0.0 && n.abs() < 1e-6 {
        return format!("{:.5E}", n).replace('.', ",");
    }
    if (n - n.round()).abs() < 1e-10 && n.abs() < 1e15 {
        return format!("{}", n.round() as i64);
    }
    let s = format!("{:.8}", n);
    s.trim_end_matches('0').trim_end_matches('.').replace('.', ",")
}

pub fn epoch() -> chrono::NaiveDate {
    chrono::NaiveDate::from_ymd_opt(1899, 12, 30).expect("valid epoch")
}

/// dd/mm/yyyy, followed by the time when there is one.
pub fn format_serial_date(serial: f64) -> String {
    if !serial.is_finite() || !(0.0..2_958_466.0).contains(&serial) {
        return "#NOMBRE!".into();
    }
    let mut minutes = (serial.fract() * 1440.0).round() as i64;
    let mut days = serial.floor() as i64;
    if minutes >= 1440 {
        minutes = 0;
        days += 1;
    }
    let date = epoch() + chrono::Duration::days(days);
    if minutes == 0 {
        date.format("%d/%m/%Y").to_string()
    } else {
        format!("{} {:02}:{:02}", date.format("%d/%m/%Y"), minutes / 60, minutes % 60)
    }
}

/// "31/12/2026", "2026-12-31", optionally followed by "14:30".
pub fn parse_date_literal(s: &str) -> Option<f64> {
    let t = s.trim();
    let (d, time) = match t.split_once(' ') {
        Some((d, h)) => (d, Some(h.trim())),
        None => (t, None),
    };
    let digits = |p: &str, max: usize| !p.is_empty() && p.len() <= max && p.bytes().all(|b| b.is_ascii_digit());
    let (y, m, day) = if d.contains('/') {
        let p: Vec<&str> = d.split('/').collect();
        if p.len() != 3 || !digits(p[0], 2) || !digits(p[1], 2) || p[2].len() != 4 || !digits(p[2], 4) { return None; }
        (p[2], p[1], p[0])
    } else {
        let p: Vec<&str> = d.split('-').collect();
        if p.len() != 3 || p[0].len() != 4 || !digits(p[0], 4) || p[1].len() != 2 || !digits(p[1], 2) || p[2].len() != 2 || !digits(p[2], 2) { return None; }
        (p[0], p[1], p[2])
    };
    let date = chrono::NaiveDate::from_ymd_opt(y.parse().ok()?, m.parse().ok()?, day.parse().ok()?)?;
    // Before March 1900 Excel counts a day that never existed.
    if date < chrono::NaiveDate::from_ymd_opt(1900, 3, 1)? {
        return None;
    }
    let mut serial = (date - epoch()).num_days() as f64;
    if let Some(h) = time {
        let p: Vec<&str> = h.split(':').collect();
        if !(2..=3).contains(&p.len()) || p.iter().any(|x| x.len() != 2 || !digits(x, 2)) { return None; }
        let v: Vec<f64> = p.iter().filter_map(|x| x.parse().ok()).collect();
        let sec = v.get(2).copied().unwrap_or(0.0);
        if v[0] > 23.0 || v[1] > 59.0 || sec > 59.0 { return None; }
        serial += (v[0] * 3600.0 + v[1] * 60.0 + sec) / 86_400.0;
    }
    Some(serial)
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum NumUnit {
    None,
    Percent,
    Euro,
}

/// Number as typed by a user: "1 234,56", "20 %", "12,50 €", "1.5E3".
/// "01000", "06 12 34 56 78" or a 16-digit card number are codes, not
/// quantities: they stay text so that no digit is ever lost.
pub fn parse_number_literal(s: &str) -> Option<(f64, NumUnit)> {
    let mut t = s.trim();
    let mut unit = NumUnit::None;
    if let Some(r) = t.strip_suffix('%') {
        t = r.trim_end();
        unit = NumUnit::Percent;
    } else if let Some(r) = t.strip_suffix('€') {
        t = r.trim_end();
        unit = NumUnit::Euro;
    }
    let (neg, body) = match t.chars().next()? {
        '-' => (true, &t[1..]),
        '+' => (false, &t[1..]),
        _ => (false, t),
    };
    let (mantissa, exp) = match body.find(['e', 'E']) {
        Some(i) => {
            let e = &body[i + 1..];
            let ed = e.strip_prefix(['+', '-']).unwrap_or(e);
            if ed.is_empty() || ed.len() > 3 || !ed.bytes().all(|b| b.is_ascii_digit()) { return None; }
            (&body[..i], Some(e))
        }
        None => (body, None),
    };
    let (int_part, dec_part) = match mantissa.find([',', '.']) {
        Some(i) => (&mantissa[..i], Some(&mantissa[i + 1..])),
        None => (mantissa, None),
    };
    if let Some(d) = dec_part {
        if d.is_empty() || !d.bytes().all(|b| b.is_ascii_digit()) { return None; }
    }
    let groups: Vec<&str> = int_part.split([' ', '\u{a0}', '\u{202f}']).collect();
    if groups.iter().any(|g| !g.bytes().all(|b| b.is_ascii_digit())) { return None; }
    if groups.len() > 1 && (groups[0].is_empty() || groups[0].len() > 3 || groups[1..].iter().any(|g| g.len() != 3)) {
        return None;
    }
    let digits = groups.concat();
    if digits.is_empty() && dec_part.is_none() { return None; }
    if digits.len() > 1 && digits.starts_with('0') { return None; }
    if digits.len() > 15 { return None; }
    let txt = format!("{}{}.{}{}", if neg { "-" } else { "" }, if digits.is_empty() { "0" } else { &digits }, dec_part.unwrap_or("0"), exp.map(|e| format!("e{}", e)).unwrap_or_default());
    let n = txt.parse::<f64>().ok().filter(|n| n.is_finite())?;
    Some((if unit == NumUnit::Percent { n / 100.0 } else { n }, unit))
}

/// Looser conversion used when a formula needs a number out of a text.
pub fn text_to_num(s: &str) -> Option<f64> {
    let t = s.trim();
    if let Some((n, _)) = parse_number_literal(t) {
        return Some(n);
    }
    if let Some(d) = parse_date_literal(t) {
        return Some(d);
    }
    if !t.is_empty() && t.bytes().all(|b| b.is_ascii_digit()) {
        return t.parse().ok();
    }
    None
}

/// Error codes of the files, and what French Excel shows.
const ERRORS: [(&str, &str); 9] = [
    ("#N/A", "#N/A"), ("#REF!", "#REF!"), ("#VALUE!", "#VALEUR!"), ("#DIV/0!", "#DIV/0!"), ("#NAME?", "#NOM?"),
    ("#NUM!", "#NOMBRE!"), ("#NULL!", "#NUL!"), ("#SPILL!", "#PROPAGATION!"), ("#CALC!", "#CALC!"),
];

/// English code of an error written in either language.
fn error_code(t: &str) -> Option<&'static str> {
    ERRORS.iter().find(|e| e.0 == t || e.1 == t).map(|e| e.0)
}

fn french_error(e: &str) -> String {
    // "#NAME?(X)" also tells which name is unknown.
    ERRORS.iter().find_map(|(en, fr)| e.strip_prefix(en).map(|rest| format!("{fr}{rest}"))).unwrap_or_else(|| e.to_string())
}

/// Errors that a file can hold as the value of a cell.
pub fn is_file_error(e: &str) -> bool {
    ERRORS[..7].iter().any(|x| x.0 == e)
}

/// Typed content of a cell that is not a formula. A leading apostrophe forces
/// text, as in Excel.
fn literal_value(raw: &str) -> Val {
    let t = raw.trim();
    if t.is_empty() {
        return Val::Empty;
    }
    if let Some(rest) = raw.strip_prefix('\'') {
        return Val::Str(rest.to_string());
    }
    if let Some((n, _)) = parse_number_literal(t) {
        return Val::Num(n);
    }
    if let Some(d) = parse_date_literal(t) {
        return Val::Date(d);
    }
    if t.eq_ignore_ascii_case("vrai") || t.eq_ignore_ascii_case("true") {
        return Val::Bool(true);
    }
    if t.eq_ignore_ascii_case("faux") || t.eq_ignore_ascii_case("false") {
        return Val::Bool(false);
    }
    if let Some(e) = error_code(t) {
        return err(e);
    }
    Val::Str(raw.to_string())
}

/// What a non-formula cell is, for the .xlsx writer.
pub enum Literal {
    Number(f64, NumUnit),
    Date(f64),
    Bool(bool),
    Error(String),
    Text(String),
}

pub fn classify_literal(raw: &str) -> Literal {
    match literal_value(raw) {
        Val::Num(n) => Literal::Number(n, parse_number_literal(raw).map(|x| x.1).unwrap_or(NumUnit::None)),
        Val::Date(d) => Literal::Date(d),
        Val::Bool(b) => Literal::Bool(b),
        Val::Err(e) => Literal::Error(e),
        Val::Str(s) => Literal::Text(s),
        Val::Empty | Val::Area(_) | Val::Arr(_) => Literal::Text(raw.to_string()),
    }
}

/// Raw content for a cell known to hold text, marked with an apostrophe when it
/// would otherwise be read as a number, a date or a formula.
pub fn text_to_raw(s: &str) -> String {
    let ambiguous = s.starts_with('=') || s.starts_with('\'') || s.trim_start().starts_with('=')
        || !matches!(literal_value(s), Val::Str(_) | Val::Empty);
    if ambiguous { format!("'{}", s) } else { s.to_string() }
}

pub fn col_to_index(col: &str) -> Option<usize> {
    let mut n: usize = 0;
    for ch in col.chars() {
        if !ch.is_ascii_alphabetic() || n > MAX_COL {
            return None;
        }
        n = n * 26 + ((ch.to_ascii_uppercase() as u8 - b'A') as usize + 1);
    }
    if n == 0 { None } else { Some(n - 1) }
}

pub fn index_to_col(idx: usize) -> String {
    let mut out = Vec::new();
    let mut n = idx + 1;
    while n > 0 {
        let rem = (n - 1) % 26;
        out.push((b'A' + rem as u8) as char);
        n = (n - 1) / 26;
    }
    out.reverse();
    out.into_iter().collect()
}

/// "B12" or "$B$12" -> (row, column), zero-based.
pub fn parse_cell_ref(s: &str) -> Option<(usize, usize)> {
    let cleaned = s.replace('$', "").to_ascii_uppercase();
    let split = cleaned.chars().take_while(|c| c.is_ascii_alphabetic()).count();
    if split == 0 || split == cleaned.len() || !cleaned[split..].bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let col = col_to_index(&cleaned[..split])?;
    let row = cleaned[split..].parse::<usize>().ok()?;
    if row == 0 || row > MAX_ROW || col >= MAX_COL {
        return None;
    }
    Some((row - 1, col))
}

pub type CellId = (u32, u32, u32); // sheet, row, column

#[derive(Debug, Clone, Copy)]
pub struct Area {
    pub sheet: u32,
    pub r1: u32,
    pub c1: u32,
    pub r2: u32,
    pub c2: u32,
}

pub struct Evaluator<'a> {
    cells: HashMap<CellId, &'a str>,
    /// Sheet names in lower case; index 0 is the calculated sheet.
    sheets: Vec<String>,
    /// Last used row and column of each sheet, to bound "A:A" ranges.
    extents: Vec<(u32, u32)>,
    cache: HashMap<CellId, Val>,
    visiting: HashSet<CellId>,
    /// Cell being calculated.
    pub cur: CellId,
    depth: usize,
    syntax_error: bool,
    /// A name or a function that the app does not know was met.
    pub unknown: bool,
    /// Defined names of the workbook, in lower case, and what they stand for.
    names: HashMap<String, &'a str>,
    /// Last result known by Excel, for formulas that the app cannot calculate.
    known: HashMap<CellId, &'a str>,
    /// Rows hidden by a filter, and all the hidden rows.
    pub filtered: HashSet<(u32, u32)>,
    pub hidden: HashSet<(u32, u32)>,
    /// Results that fill several cells, and the cells they fill.
    arrays: HashMap<CellId, Rc<Arr>>,
    spill: HashMap<CellId, Val>,
    blocked: HashSet<CellId>,
    /// An operation was repeated over a range: the file must say so.
    lifted: bool,
    lifted_cells: HashSet<CellId>,
    /// Columns and rows already read by lookups.
    lines: HashMap<(Area2, bool), Rc<Vec<Val>>>,
}

type Area2 = (u32, u32, u32, u32);

impl<'a> Evaluator<'a> {
    fn empty() -> Self {
        Self {
            cells: HashMap::new(), sheets: vec![String::new()], extents: vec![(0, 0)], cache: HashMap::new(), visiting: HashSet::new(), cur: (0, 0, 0), depth: 0,
            syntax_error: false, unknown: false, names: HashMap::new(), known: HashMap::new(), filtered: HashSet::new(), hidden: HashSet::new(),
            arrays: HashMap::new(), spill: HashMap::new(), blocked: HashSet::new(), lifted: false, lifted_cells: HashSet::new(), lines: HashMap::new(),
        }
    }

    fn new(raw: &'a HashMap<String, String>) -> Self {
        let mut ev = Self::empty();
        ev.cells.reserve(raw.len());
        for (k, v) in raw {
            if let Some(name) = k.strip_prefix('@') { ev.names.insert(name.to_lowercase(), v); continue; }
            let (sheet, cell) = match k.rsplit_once('!') {
                Some((s, c)) => (s.to_lowercase(), c),
                None => (String::new(), k.as_str()),
            };
            let sid = match ev.sheets.iter().position(|s| *s == sheet) {
                Some(i) => i,
                None => {
                    ev.sheets.push(sheet);
                    ev.extents.push((0, 0));
                    ev.sheets.len() - 1
                }
            };
            ev.put(sid, cell, v);
        }
        ev
    }

    /// "A1" is a cell, "~A1" the last result known by Excel for it, "^filtre"
    /// and "^masque" the rows hidden by a filter or by any means.
    fn put(&mut self, sid: usize, key: &str, v: &'a str) {
        if key.starts_with('^') {
            let rows = v.split(',').filter_map(|r| r.trim().parse::<u32>().ok()).map(|r| (sid as u32, r.saturating_sub(1)));
            if key == "^filtre" { self.filtered.extend(rows) } else { self.hidden.extend(rows) }
            return;
        }
        let known = key.strip_prefix('~');
        let Some((r, c)) = parse_cell_ref(known.unwrap_or(key)) else { return };
        let id = (sid as u32, r as u32, c as u32);
        if known.is_some() { self.known.insert(id, v); return; }
        self.stretch(id);
        self.cells.insert(id, v);
    }

    fn stretch(&mut self, id: CellId) {
        let ext = &mut self.extents[id.0 as usize];
        ext.0 = ext.0.max(id.1);
        ext.1 = ext.1.max(id.2);
    }

    pub fn eval_cell(&mut self, id: CellId) -> Val {
        if let Some(v) = self.cache.get(&id) {
            return v.clone();
        }
        let txt = match self.cells.get(&id).copied() { Some(t) if !t.trim().is_empty() => t, _ => return self.spill.get(&id).cloned().unwrap_or(Val::Empty) };
        let formula = txt.trim_start().strip_prefix('=');
        let known = if formula.is_some() { self.known.get(&id).copied() } else { None };
        let Some(expr) = formula.filter(|_| known.is_none()) else {
            let v = literal_value(known.unwrap_or(txt));
            self.cache.insert(id, v.clone());
            return v;
        };
        if self.blocked.contains(&id) { return err("#SPILL!"); }
        if !self.visiting.insert(id) {
            return err("#CIRC!");
        }
        let prev = std::mem::replace(&mut self.cur, id);
        let lifted = std::mem::replace(&mut self.lifted, false);
        let res = self.eval_expr(expr);
        let res = match self.value(res) {
            // As in Excel, a formula never shows nothing.
            Val::Empty => Val::Num(0.0),
            Val::Arr(a) => {
                self.lifted = true;
                let first = match a.v.first() { None | Some(Val::Empty) => Val::Num(0.0), Some(v) => v.clone() };
                self.arrays.insert(id, a);
                first
            }
            v => v,
        };
        if self.lifted { self.lifted_cells.insert(id); }
        self.lifted = lifted;
        self.cur = prev;
        self.visiting.remove(&id);
        self.cache.insert(id, res.clone());
        res
    }

    fn eval_expr(&mut self, expr: &str) -> Val {
        let tokens = tokenize(expr, false);
        let mut p = Parser { tokens: &tokens, pos: 0, eval: self };
        let v = p.parse_comparison();
        // Anything left over means that the formula was not understood: a wrong
        // result must never be shown as if it were right.
        if p.pos < tokens.len() {
            self.syntax_error = true;
            return match v {
                Val::Err(_) => v,
                _ => err(ERR_SYNTAX),
            };
        }
        v
    }

    /// Reference written as a text, for INDIRECT.
    pub fn reference(&mut self, text: &str) -> Val {
        let tokens = tokenize(text, false);
        let mut p = Parser { tokens: &tokens, pos: 0, eval: self };
        match p.reference() { Some(Ok(a)) if p.pos == tokens.len() => Val::Area(a), Some(Err(e)) => e, _ => err("#REF!") }
    }

    /// Rows and columns of a value, as written.
    pub fn full_dims(&self, v: &Val) -> (usize, usize) {
        match v { Val::Area(a) => ((a.r2 - a.r1 + 1) as usize, (a.c2 - a.c1 + 1) as usize), Val::Arr(a) => (a.rows, a.cols), _ => (1, 1) }
    }

    /// The same without the rows and columns past the last used ones.
    pub fn dims(&self, v: &Val) -> (usize, usize) {
        let full = self.full_dims(v);
        let Val::Area(a) = v else { return full };
        let e = self.extents[a.sheet as usize];
        let left = |first: u32, last: u32| (last + 1).saturating_sub(first) as usize;
        (full.0.min(left(a.r1, e.0)), full.1.min(left(a.c1, e.1)))
    }

    pub fn at(&mut self, v: &Val, r: usize, c: usize) -> Val {
        match v {
            Val::Area(a) => self.eval_cell((a.sheet, a.r1 + r as u32, a.c1 + c as u32)),
            Val::Arr(a) => if r < a.rows && c < a.cols { a.v[r * a.cols + c].clone() } else { Val::Empty },
            v => v.clone(),
        }
    }

    /// Values, row by row, without the unused end of the ranges. Empty columns
    /// stay in the list so that two ranges of the same shape stay aligned.
    pub fn cells_of(&mut self, v: &Val) -> Vec<Val> {
        match v {
            Val::Area(a) => {
                let last = self.extents.iter().fold((0, 0), |m, e| (m.0.max(e.0), m.1.max(e.1)));
                let mut out = Vec::new();
                for r in a.r1..=a.r2.min(last.0) { for c in a.c1..=a.c2.min(last.1) { out.push(self.eval_cell((a.sheet, r, c))); } }
                out
            }
            Val::Arr(a) => a.v.clone(),
            v => vec![v.clone()],
        }
    }

    /// Whole block; the unused end of very large ranges is left out.
    pub fn grid(&mut self, v: &Val) -> Rc<Arr> {
        match v {
            Val::Arr(a) => a.clone(),
            Val::Area(a) => {
                let last = self.extents.iter().fold((0, 0), |m, e| (m.0.max(e.0), m.1.max(e.1)));
                let mut a = *a;
                if a.r2 - a.r1 >= 100_000 { a.r2 = a.r2.min(last.0.max(a.r1)); }
                if a.c2 - a.c1 >= 1_000 { a.c2 = a.c2.min(last.1.max(a.c1)); }
                let (rows, cols) = self.full_dims(&Val::Area(a));
                let mut out = Vec::with_capacity(rows * cols);
                for r in a.r1..=a.r2 { for c in a.c1..=a.c2 { out.push(self.eval_cell((a.sheet, r, c))); } }
                Rc::new(Arr { rows, cols, v: out })
            }
            v => Rc::new(Arr { rows: 1, cols: 1, v: vec![v.clone()] }),
        }
    }

    /// One column or row of a table, kept for the next lookups.
    pub fn line(&mut self, v: &Val, k: usize, vertical: bool) -> Rc<Vec<Val>> {
        let (rows, cols) = self.dims(v);
        let read = |me: &mut Self| -> Rc<Vec<Val>> { Rc::new((0..if vertical { rows } else { cols }).map(|i| if vertical { me.at(v, i, k) } else { me.at(v, k, i) }).collect()) };
        let Val::Area(a) = v else { return read(self) };
        let key = ((a.sheet, a.r1 + if vertical { 0 } else { k as u32 }, a.c1 + if vertical { k as u32 } else { 0 }, if vertical { rows } else { cols } as u32), vertical);
        if let Some(l) = self.lines.get(&key) { return l.clone(); }
        let l = read(self);
        // A list read in the middle of a loop is not complete.
        if self.visiting.len() < 2 || !l.iter().any(|x| matches!(x, Val::Err(e) if e == "#CIRC!")) { self.lines.insert(key, l.clone()); }
        l
    }

    /// Content of a reference: one value, or a block.
    pub fn value(&mut self, v: Val) -> Val {
        match v {
            Val::Area(a) if a.r1 == a.r2 && a.c1 == a.c2 => self.eval_cell((a.sheet, a.r1, a.c1)),
            Val::Area(_) => Val::Arr(self.grid(&v)),
            Val::Arr(a) if a.v.len() == 1 => a.v[0].clone(),
            v => v,
        }
    }

    /// Repeats an operation over blocks; a single row, column or value is used
    /// for all the others.
    pub fn broadcast(&mut self, args: Vec<Val>, f: &dyn Fn(&[Val]) -> Val) -> Val {
        self.lifted = true;
        let args: Vec<Rc<Arr>> = args.into_iter().map(|a| self.grid(&a)).collect();
        let rows = args.iter().map(|a| a.rows).max().unwrap_or(1);
        let cols = args.iter().map(|a| a.cols).max().unwrap_or(1);
        let mut out = Vec::with_capacity(rows * cols);
        for r in 0..rows { for c in 0..cols {
            let cell: Vec<Val> = args.iter().map(|a| {
                let (i, j) = (if a.rows == 1 { 0 } else { r }, if a.cols == 1 { 0 } else { c });
                if i < a.rows && j < a.cols { a.v[i * a.cols + j].clone() } else { err("#N/A") }
            }).collect();
            out.push(f(&cell));
        } }
        Val::Arr(Rc::new(Arr { rows, cols, v: out }))
    }

    pub fn is_subtotal(&self, id: CellId) -> bool {
        self.cells.get(&id).is_some_and(|t| t.trim_start().starts_with('=') && {
            let up = t.to_uppercase();
            ["SOUS.TOTAL(", "SUBTOTAL(", "AGREGAT(", "AGGREGATE("].iter().any(|f| up.contains(f))
        })
    }

    /// Calculates cells, then places the results that fill several of them and
    /// starts again with these, until nothing moves any more.
    fn run(&mut self, ids: &[CellId]) {
        for _ in 0..6 {
            for id in ids { self.eval_cell(*id); }
            if self.arrays.is_empty() && self.spill.is_empty() { return; }
            let mut spill: HashMap<CellId, Val> = HashMap::new();
            let mut blocked = HashSet::new();
            let mut masters: Vec<(CellId, Rc<Arr>)> = std::mem::take(&mut self.arrays).into_iter().collect();
            masters.sort_by_key(|m| m.0);
            for (id, a) in &masters {
                let fits = (id.1 as usize + a.rows) <= MAX_ROW && (id.2 as usize + a.cols) <= MAX_COL;
                let place = |i: usize| (id.0, id.1 + (i / a.cols) as u32, id.2 + (i % a.cols) as u32);
                let free = fits && (1..a.v.len()).all(|i| { let p = place(i); !spill.contains_key(&p) && self.cells.get(&p).is_none_or(|t| t.trim().is_empty()) });
                if !free { blocked.insert(*id); continue; }
                for (i, v) in a.v.iter().enumerate().skip(1) { spill.insert(place(i), if matches!(v, Val::Empty) { Val::Num(0.0) } else { v.clone() }); }
            }
            // The blocked ones no longer give an array: they stay aside.
            blocked.extend(self.blocked.iter().copied());
            let same = blocked == self.blocked && spill.len() == self.spill.len() && spill.iter().all(|(k, v)| self.spill.get(k).is_some_and(|o| o.to_display() == v.to_display()));
            self.arrays = masters.into_iter().collect();
            if same { return; }
            for k in spill.keys() { self.stretch(*k); }
            self.spill = spill;
            self.blocked = blocked;
            self.cache.clear();
            self.lines.clear();
            self.arrays.clear();
        }
        for id in ids { self.eval_cell(*id); }
    }
}

/// Upper case without accents: "Médiane" and "MEDIANE" are the same function.
pub fn normalize_fn_name(name: &str) -> String {
    name.to_uppercase()
        .chars()
        .map(|c| match c { 'É' | 'È' | 'Ê' => 'E', 'À' | 'Â' => 'A', 'Ç' => 'C', 'Ô' => 'O', 'Î' => 'I', 'Û' | 'Ù' => 'U', o => o })
        .collect()
}

/// Excel order: numbers, then texts, then logical values. Two numbers closer
/// than 1e-10 are equal so that 0,1+0,2 = 0,3.
pub fn compare(a: &Val, b: &Val) -> Ordering {
    let like = |v: &Val, other: &Val| match (v, other) {
        (Val::Empty, Val::Str(_)) => Val::Str(String::new()),
        (Val::Empty, Val::Bool(_)) => Val::Bool(false),
        (Val::Empty, _) => Val::Num(0.0),
        (v, _) => v.clone(),
    };
    match (like(a, b), like(b, a)) {
        (Val::Num(x) | Val::Date(x), Val::Num(y) | Val::Date(y)) => cmp_num(x, y),
        (Val::Num(_) | Val::Date(_), _) => Ordering::Less,
        (_, Val::Num(_) | Val::Date(_)) => Ordering::Greater,
        (Val::Bool(x), Val::Bool(y)) => x.cmp(&y),
        (Val::Bool(_), _) => Ordering::Greater,
        (_, Val::Bool(_)) => Ordering::Less,
        (x, y) => {
            let (x, y) = (x.to_display().to_lowercase(), y.to_display().to_lowercase());
            // Accents only count between words that are otherwise the same.
            fold(&x).cmp(&fold(&y)).then_with(|| x.cmp(&y))
        }
    }
}

fn fold(s: &str) -> String {
    s.chars().map(|c| match c { 'à' | 'â' | 'ä' | 'á' => 'a', 'é' | 'è' | 'ê' | 'ë' => 'e', 'î' | 'ï' | 'í' => 'i', 'ô' | 'ö' | 'ó' => 'o', 'ù' | 'û' | 'ü' | 'ú' => 'u', 'ç' => 'c', 'ñ' => 'n', c => c }).collect()
}

fn cmp_num(x: f64, y: f64) -> Ordering {
    if (x - y).abs() < 1e-10 { Ordering::Equal } else { x.partial_cmp(&y).unwrap_or(Ordering::Equal) }
}

pub struct Criteria {
    op: &'static str,
    text: String,
    num: Option<f64>,
    jokers: Option<Vec<Joker>>,
}

impl Criteria {
    pub fn new(v: &Val) -> Self {
        let shown = v.to_display();
        let c = shown.trim();
        let (op, rest) = [">=", "<=", "<>", "!=", ">", "<", "="]
            .into_iter()
            .find_map(|op| c.strip_prefix(op).map(|r| (op, r.trim())))
            .unwrap_or(("=", c));
        let num = match v {
            Val::Num(n) | Val::Date(n) => Some(*n),
            Val::Empty => Some(0.0),
            _ => parse_number_literal(rest).map(|x| x.0).or_else(|| parse_date_literal(rest)),
        };
        let text = rest.to_lowercase();
        let jokers = if text.contains(['*', '?', '~']) { Some(pattern(&text)) } else { None };
        Self { op, text, num, jokers }
    }

    pub fn matches(&self, v: &Val) -> bool {
        // Only real numbers can be greater or smaller than a number: headings
        // and empty cells must not count as zero.
        let n = match v { Val::Num(n) | Val::Date(n) => Some(*n), _ => None };
        match self.op {
            "=" => self.equals(v, n),
            "<>" | "!=" => !self.equals(v, n),
            op => {
                let ord = match (n, self.num, v) {
                    (Some(a), Some(b), _) => cmp_num(a, b),
                    (None, None, Val::Str(s)) => compare(&Val::Str(s.clone()), &Val::Str(self.text.clone())),
                    _ => return false,
                };
                match ord {
                    Ordering::Greater => op.starts_with('>'),
                    Ordering::Less => op.starts_with('<'),
                    Ordering::Equal => op.ends_with('='),
                }
            }
        }
    }

    fn equals(&self, v: &Val, n: Option<f64>) -> bool {
        if let (Some(a), Some(b)) = (n, self.num) {
            return cmp_num(a, b) == Ordering::Equal;
        }
        let shown = v.to_display().to_lowercase();
        if let Some(p) = &self.jokers {
            return matches!(v, Val::Str(_)) && wildcard(p, &shown.chars().collect::<Vec<_>>());
        }
        shown == self.text
    }
}

#[derive(Clone, Copy, PartialEq)]
pub enum Joker { Any, One, Is(char) }

/// "*" and "?" of a searched text; "~" in front makes them ordinary.
pub fn pattern(s: &str) -> Vec<Joker> {
    let mut out = Vec::new();
    let mut it = s.chars().peekable();
    while let Some(c) = it.next() {
        out.push(match c {
            '~' if matches!(it.peek(), Some('*' | '?' | '~')) => Joker::Is(it.next().unwrap_or('~')),
            '*' => Joker::Any,
            '?' => Joker::One,
            c => Joker::Is(c),
        });
    }
    out
}

pub fn wildcard(p: &[Joker], t: &[char]) -> bool {
    let (mut i, mut j, mut star, mut mark) = (0, 0, None, 0);
    while j < t.len() {
        if i < p.len() && p[i] == Joker::Any {
            star = Some(i);
            mark = j;
            i += 1;
        } else if i < p.len() && (p[i] == Joker::One || p[i] == Joker::Is(t[j])) {
            i += 1;
            j += 1;
        } else if let Some(s) = star {
            i = s + 1;
            mark += 1;
            j = mark;
        } else {
            return false;
        }
    }
    p[i..].iter().all(|c| *c == Joker::Any)
}

#[derive(Debug, Clone, PartialEq)]
enum Tok {
    Num(f64),
    Str(String),
    Ident(String),
    /// Sheet name in front of a reference: Feuil2! or 'Ma feuille'!
    Sheet(String),
    ErrLit(String),
    Op(String),
    LParen,
    RParen,
    Sep,
    Colon,
}

/// Functions with a single argument: a comma between two digits can only be a
/// decimal comma there.
fn is_unary_fn(name: &str) -> bool {
    matches!(normalize_fn_name(name).as_str(), "ABS" | "INT" | "ENT" | "SQRT" | "RACINE" | "NOT" | "NON" | "LEN" | "NBCAR")
}

fn has_semicolon(chars: &[char]) -> bool {
    let mut quote = None;
    for &c in chars {
        match quote {
            Some(q) => if c == q { quote = None },
            None if c == '"' || c == '\'' => quote = Some(c),
            None => if c == ';' { return true },
        }
    }
    false
}

/// `english` is the syntax stored in .xlsx files: "," separates the arguments
/// and "." is the decimal point. In the app both that syntax and the French one
/// are accepted; when a formula contains ";", "1,5" is a decimal number.
fn tokenize(src: &str, english: bool) -> Vec<Tok> {
    let chars: Vec<char> = src.chars().collect();
    let french = !english && has_semicolon(&chars);
    let mut i = 0;
    let mut out: Vec<Tok> = Vec::new();
    // For each open parenthesis, whether a comma between digits is a decimal.
    let mut decimal_ctx: Vec<bool> = Vec::new();
    while i < chars.len() {
        let ch = chars[i];
        if ch.is_whitespace() {
            i += 1;
            continue;
        }
        if ch == '"' || ch == '\'' {
            i += 1;
            let mut s = String::new();
            while i < chars.len() {
                if chars[i] == ch {
                    if chars.get(i + 1) == Some(&ch) {
                        i += 1;
                    } else {
                        break;
                    }
                }
                s.push(chars[i]);
                i += 1;
            }
            i += 1;
            if ch == '"' {
                out.push(Tok::Str(s));
            } else if chars.get(i) == Some(&'!') {
                i += 1;
                out.push(Tok::Sheet(s));
            } else {
                out.push(Tok::Op("'".into()));
            }
            continue;
        }
        if ch.is_ascii_digit() || (matches!(ch, '.' | ',') && chars.get(i + 1).is_some_and(|c| c.is_ascii_digit()) && (ch == '.' || french)) {
            let mut s = String::new();
            while i < chars.len() {
                let c = chars[i];
                let digit_next = chars.get(i + 1).is_some_and(|c| c.is_ascii_digit());
                if c.is_ascii_digit() || c == '.' {
                    s.push(c);
                } else if c == ',' && digit_next && !s.contains('.') && !english && (french || decimal_ctx.last().copied().unwrap_or(true)) {
                    s.push('.');
                } else if (c == 'e' || c == 'E')
                    && (digit_next || (matches!(chars.get(i + 1), Some('+' | '-')) && chars.get(i + 2).is_some_and(|c| c.is_ascii_digit())))
                {
                    s.push('e');
                    s.push(chars[i + 1]);
                    i += 1;
                } else {
                    break;
                }
                i += 1;
            }
            match s.parse::<f64>() {
                Ok(n) if n.is_finite() => out.push(Tok::Num(n)),
                _ => out.push(Tok::Op("?".into())),
            }
            continue;
        }
        if ch.is_alphabetic() || ch == '$' || ch == '_' {
            let mut s = String::new();
            while i < chars.len() && (chars[i].is_alphanumeric() || matches!(chars[i], '$' | '.' | '_')) {
                s.push(chars[i]);
                i += 1;
            }
            if chars.get(i) == Some(&'!') {
                i += 1;
                out.push(Tok::Sheet(s));
            } else {
                out.push(Tok::Ident(s));
            }
            continue;
        }
        if ch == '#' {
            let rest: String = chars[i..].iter().take(13).collect::<String>().to_uppercase();
            if let Some((e, n)) = ERRORS.iter().find_map(|(en, fr)| [en, fr].into_iter().find(|t| rest.starts_with(**t)).map(|t| (*en, t.chars().count()))) {
                i += n;
                out.push(Tok::ErrLit(e.to_string()));
                continue;
            }
        }
        if ch == '(' {
            decimal_ctx.push(match out.last() {
                Some(Tok::Ident(f)) => is_unary_fn(f),
                _ => true,
            });
            out.push(Tok::LParen);
            i += 1;
            continue;
        }
        if ch == ')' { decimal_ctx.pop(); out.push(Tok::RParen); i += 1; continue; }
        if ch == ';' || ch == ',' { out.push(Tok::Sep); i += 1; continue; }
        if ch == ':' { out.push(Tok::Colon); i += 1; continue; }

        if i + 1 < chars.len() {
            let two: String = [ch, chars[i + 1]].iter().collect();
            if matches!(two.as_str(), ">=" | "<=" | "<>" | "!=" | "==") {
                out.push(Tok::Op(two));
                i += 2;
                continue;
            }
        }
        out.push(Tok::Op(ch.to_string()));
        i += 1;
    }
    out
}

struct Parser<'a, 'b, 'c> {
    tokens: &'a [Tok],
    pos: usize,
    eval: &'b mut Evaluator<'c>,
}

impl Parser<'_, '_, '_> {
    fn peek(&self) -> Option<&Tok> {
        self.tokens.get(self.pos)
    }

    fn next(&mut self) -> Option<Tok> {
        let t = self.tokens.get(self.pos).cloned();
        if t.is_some() { self.pos += 1; }
        t
    }

    fn peek_op(&self, ops: &[&str]) -> Option<String> {
        match self.peek() {
            Some(Tok::Op(op)) if ops.contains(&op.as_str()) => Some(op.clone()),
            _ => None,
        }
    }

    pub fn parse_comparison(&mut self) -> Val {
        // Every nested cell and parenthesis goes through here.
        self.eval.depth += 1;
        let v = if self.eval.depth > MAX_DEPTH { self.pos = self.tokens.len(); err("#LIMITE!") } else { self.comparison() };
        self.eval.depth -= 1;
        v
    }

    fn comparison(&mut self) -> Val {
        let mut left = self.parse_concat();
        while let Some(op) = self.peek_op(&["=", "==", "<>", "!=", "<", "<=", ">", ">="]) {
            self.next();
            let right = self.parse_concat();
            left = self.binary(left, &op, right);
        }
        left
    }

    fn parse_concat(&mut self) -> Val {
        let mut left = self.parse_add_sub();
        while self.peek_op(&["&"]).is_some() {
            self.next();
            let right = self.parse_add_sub();
            left = self.binary(left, "&", right);
        }
        left
    }

    /// Applies an operator to two values, cell by cell when one is a block.
    fn binary(&mut self, left: Val, op: &str, right: Val) -> Val {
        let (l, r) = (self.eval.value(left), self.eval.value(right));
        if matches!(l, Val::Arr(_)) || matches!(r, Val::Arr(_)) {
            return self.eval.broadcast(vec![l, r], &|a| Self::operate(&a[0], op, &a[1]));
        }
        Self::operate(&l, op, &r)
    }

    fn operate(l: &Val, op: &str, r: &Val) -> Val {
        if matches!(op, "+" | "-" | "*" | "/" | "^") { return Self::arith(l, op, r); }
        if let Val::Err(_) = l { return l.clone(); }
        if let Val::Err(_) = r { return r.clone(); }
        if op == "&" { return Val::Str(format!("{}{}", l.to_display(), r.to_display())); }
        let ord = compare(l, r);
        Val::Bool(match op {
            "=" | "==" => ord == Ordering::Equal,
            "<>" | "!=" => ord != Ordering::Equal,
            "<" => ord == Ordering::Less,
            "<=" => ord != Ordering::Greater,
            ">" => ord == Ordering::Greater,
            _ => ord != Ordering::Less,
        })
    }

    fn arith(left: &Val, op: &str, right: &Val) -> Val {
        let (a, b) = match (left.num(), right.num()) {
            (Ok(a), Ok(b)) => (a, b),
            (Err(e), _) | (_, Err(e)) => return e,
        };
        let dates = (matches!(left, Val::Date(_)), matches!(right, Val::Date(_)));
        let n = match op {
            "+" => a + b,
            "-" => a - b,
            "*" => a * b,
            "/" if b == 0.0 => return err(ERR_DIV),
            "/" => a / b,
            _ if a == 0.0 && b == 0.0 => return err("#NUM!"),
            _ if a == 0.0 && b < 0.0 => return err(ERR_DIV),
            _ => a.powf(b),
        };
        if !n.is_finite() { return err("#NUM!"); }
        // Subtracting almost equal numbers leaves binary dust: Excel shows zero.
        let n = if matches!(op, "+" | "-") && n != 0.0 && n.abs() < a.abs().max(b.abs()) * 1e-15 { 0.0 } else { n };
        // A date plus a number of days is a date; two dates give a duration.
        match (op, dates) {
            ("+", (true, false)) | ("+", (false, true)) | ("-", (true, false)) => Val::Date(n),
            _ => Val::Num(n),
        }
    }

    fn parse_add_sub(&mut self) -> Val {
        let mut left = self.parse_mul_div();
        while let Some(op) = self.peek_op(&["+", "-"]) {
            self.next();
            let right = self.parse_mul_div();
            left = self.binary(left, &op, right);
        }
        left
    }

    fn parse_mul_div(&mut self) -> Val {
        let mut left = self.parse_pow();
        while let Some(op) = self.peek_op(&["*", "/"]) {
            self.next();
            let right = self.parse_pow();
            left = self.binary(left, &op, right);
        }
        left
    }

    // Left to right, as in Excel: 2^3^2 is 64.
    fn parse_pow(&mut self) -> Val {
        let mut left = self.parse_unary();
        while self.peek_op(&["^"]).is_some() {
            self.next();
            let right = self.parse_unary();
            left = self.binary(left, "^", right);
        }
        left
    }

    fn parse_unary(&mut self) -> Val {
        let mut neg = false;
        let mut signed = false;
        while let Some(op) = self.peek_op(&["-", "+"]) {
            self.next();
            signed |= op == "-";
            neg ^= op == "-";
        }
        let v = self.parse_percent();
        if !signed {
            return v;
        }
        self.each(v, &|v| v.num().map(|n| Val::Num(if neg { -n } else { n })).unwrap_or_else(|e| e))
    }

    fn each(&mut self, v: Val, f: &dyn Fn(&Val) -> Val) -> Val {
        match self.eval.value(v) {
            v @ Val::Arr(_) => self.eval.broadcast(vec![v], &|a| f(&a[0])),
            v => f(&v),
        }
    }

    fn parse_percent(&mut self) -> Val {
        let mut v = self.parse_primary();
        while self.peek_op(&["%"]).is_some() {
            self.next();
            v = self.each(v, &|v| v.num().map(|n| Val::Num(n / 100.0)).unwrap_or_else(|e| e));
        }
        v
    }
    /// Reads "A1:B5", "A:C", "Feuil2!A1:B5" at the current position.
    fn try_range(&mut self) -> Option<Result<Area, Val>> {
        let (sheet, p) = match self.tokens.get(self.pos) {
            Some(Tok::Sheet(s)) => (Some(s.clone()), self.pos + 1),
            _ => (None, self.pos),
        };
        let text = |i: usize| match self.tokens.get(i) { Some(Tok::Ident(s)) => Some(s.clone()), Some(Tok::Num(n)) if n.fract() == 0.0 => Some(n.to_string()), _ => None };
        let (Some(a), Some(Tok::Colon), Some(b)) = (text(p), self.tokens.get(p + 1), text(p + 2)) else {
            return None;
        };
        let (a, b) = (a.as_str(), b.as_str());
        // A1:INDEX(...) is not a plain range.
        if matches!(self.tokens.get(p + 3), Some(Tok::LParen)) { return None; }
        let row_only = |s: &str| s.replace('$', "").parse::<usize>().ok().filter(|r| (1..=MAX_ROW).contains(r)).map(|r| r - 1);
        let col_only = |s: &str| col_to_index(&s.replace('$', "")).filter(|c| *c < MAX_COL);
        let corners = match (parse_cell_ref(a), parse_cell_ref(b)) {
            (Some(x), Some(y)) => Some((x, y)),
            _ => match (col_only(a), col_only(b), row_only(a), row_only(b)) {
                (Some(x), Some(y), ..) => Some(((0, x), (MAX_ROW - 1, y))),
                (_, _, Some(x), Some(y)) => Some(((x, 0), (y, MAX_COL - 1))),
                _ => None,
            },
        };
        let ((r1, c1), (r2, c2)) = corners?;
        self.pos = p + 3;
        let sheet = match self.sheet_id(sheet.as_deref()) {
            Ok(s) => s,
            Err(e) => return Some(Err(e)),
        };
        Some(Ok(Area {
            sheet,
            r1: r1.min(r2) as u32,
            c1: c1.min(c2) as u32,
            r2: r1.max(r2) as u32,
            c2: c1.max(c2) as u32,
        }))
    }

    fn sheet_id(&self, name: Option<&str>) -> Result<u32, Val> {
        match name {
            None => Ok(self.eval.cur.0),
            Some(n) => {
                let low = n.to_lowercase();
                self.eval.sheets.iter().position(|s| *s == low).map(|i| i as u32).ok_or_else(|| err("#REF!"))
            }
        }
    }

    fn syntax_error(&mut self) -> Val {
        self.eval.syntax_error = true;
        err(ERR_SYNTAX)
    }


    fn cell_area(sheet: u32, r: usize, c: usize) -> Val {
        Val::Area(Area { sheet, r1: r as u32, c1: c as u32, r2: r as u32, c2: c as u32 })
    }

    /// "A1", "A1:B5", "A:C", "3:5", with or without a sheet, or a defined name.
    fn reference(&mut self) -> Option<Result<Area, Val>> {
        if let Some(r) = self.try_range() { return Some(r); }
        match self.parse_primary() { Val::Area(a) => Some(Ok(a)), e @ Val::Err(_) => Some(Err(match e { Val::Err(ref t) if t == "#REF!" => e, _ => err("#REF!") })), _ => None }
    }

    /// What a defined name of the workbook stands for.
    fn name(&mut self, id: &str) -> Val {
        let low = id.to_lowercase();
        let Some(def) = self.eval.names.get(&low).copied() else {
            self.eval.unknown = true;
            return Val::Err(format!("#NAME?({})", id));
        };
        self.eval.depth += 50;
        let v = if self.eval.depth > MAX_DEPTH { err("#CIRC!") } else { self.eval.eval_expr(def.trim_start().trim_start_matches('=')) };
        self.eval.depth -= 50;
        v
    }

    fn parse_primary(&mut self) -> Val {
        if let Some(r) = self.try_range() { return r.map(Val::Area).unwrap_or_else(|e| e); }
        // A separator or a closing parenthesis here is a missing operand: it
        // belongs to the caller and must not be swallowed.
        if matches!(self.peek(), None | Some(Tok::Sep | Tok::RParen | Tok::Colon | Tok::Op(_))) {
            return self.syntax_error();
        }
        match self.next() {
            Some(Tok::Num(n)) => Val::Num(n),
            Some(Tok::Str(s)) => Val::Str(s),
            Some(Tok::ErrLit(e)) => Val::Err(e),
            Some(Tok::LParen) => {
                let v = self.parse_comparison();
                if matches!(self.peek(), Some(Tok::RParen)) { self.next(); }
                v
            }
            Some(Tok::Sheet(name)) => match self.next() {
                Some(Tok::Ident(id)) => match (parse_cell_ref(&id), self.sheet_id(Some(&name))) {
                    (Some((r, c)), Ok(s)) => Self::cell_area(s, r, c),
                    (_, Err(e)) => e,
                    _ => self.name(&id),
                },
                Some(Tok::ErrLit(e)) => Val::Err(e),
                _ => self.syntax_error(),
            },
            Some(Tok::Ident(id)) => {
                if matches!(self.peek(), Some(Tok::LParen)) {
                    self.next(); // consume '('
                    // SUMPRODUCT works on whole blocks by itself.
                    let native = canonical(&id) == Some("SUMPRODUCT");
                    let lifted = self.eval.lifted;
                    let mut args = Vec::new();
                    if !matches!(self.peek(), Some(Tok::RParen) | None) {
                        loop {
                            // Omitted argument: SI(A1>0;;5)
                            args.push(if matches!(self.peek(), Some(Tok::Sep | Tok::RParen)) { Val::Empty } else { self.parse_comparison() });
                            if matches!(self.peek(), Some(Tok::Sep)) {
                                self.next();
                            } else {
                                break;
                            }
                        }
                    }
                    if matches!(self.peek(), Some(Tok::RParen)) { self.next(); }
                    let v = self.eval.call(&id, args);
                    if native { self.eval.lifted = lifted; }
                    v
                } else if id.eq_ignore_ascii_case("TRUE") || id.eq_ignore_ascii_case("VRAI") {
                    Val::Bool(true)
                } else if id.eq_ignore_ascii_case("FALSE") || id.eq_ignore_ascii_case("FAUX") {
                    Val::Bool(false)
                } else if let Some((r, c)) = parse_cell_ref(&id) {
                    Self::cell_area(self.eval.cur.0, r, c)
                } else {
                    self.name(&id)
                }
            }
            _ => self.syntax_error(),
        }
    }
}

// =========================================================================
// FORMULA SYNTAX OF .XLSX FILES (English names, "," and ".") <-> THE APP
// =========================================================================
/// Name of a sheet in front of a reference, quoted when it has to be.
pub fn sheet_prefix(name: &str) -> String {
    let up = name.to_ascii_uppercase();
    // R1C1 and the like would be read as another way to name a cell.
    let r1c1 = up.starts_with(['R', 'C']) && up.chars().all(|c| matches!(c, 'R' | 'C') || c.is_ascii_digit());
    let plain = !name.is_empty()
        && name.chars().all(|c| c.is_alphanumeric() || c == '_')
        && !name.starts_with(|c: char| c.is_ascii_digit())
        && !r1c1
        && parse_cell_ref(name).is_none();
    if plain { format!("{}!", name) } else { format!("'{}'!", name.replace('\'', "''")) }
}

fn render(tokens: &[Tok], english: bool) -> String {
    let mut s = String::new();
    let mut open = 0usize;
    for (i, t) in tokens.iter().enumerate() {
        match t {
            Tok::Num(n) => {
                let txt = if n.abs() >= 1e15 || (*n != 0.0 && n.abs() < 1e-7) { format!("{:e}", n) } else { n.to_string() };
                s.push_str(&if english { txt } else { txt.replace('.', ",") });
            }
            Tok::Str(v) => s.push_str(&format!("\"{}\"", v.replace('"', "\"\""))),
            Tok::Sheet(n) => s.push_str(&sheet_prefix(n)),
            Tok::ErrLit(e) => s.push_str(&if english { e.clone() } else { french_error(e) }),
            Tok::Ident(id) => {
                let up = normalize_fn_name(id);
                if matches!(tokens.get(i + 1), Some(Tok::LParen)) {
                    match canonical(id).and_then(|en| NAMES.iter().find(|x| x.0 == en)) {
                        Some((en, _, prefix)) if english => { s.push_str(prefix); s.push_str(en); }
                        Some((en, "", _)) => s.push_str(en),
                        Some((_, fr, _)) => s.push_str(fr),
                        None => s.push_str(id),
                    }
                } else {
                    s.push_str(match (up.as_str(), english) {
                        ("VRAI", true) => "TRUE",
                        ("FAUX", true) => "FALSE",
                        ("TRUE", false) => "VRAI",
                        ("FALSE", false) => "FAUX",
                        _ => id,
                    });
                }
            }
            Tok::Op(o) => s.push_str(match (o.as_str(), english) { ("==", true) => "=", ("!=", true) => "<>", _ => o }),
            Tok::LParen => { open += 1; s.push('('); }
            Tok::RParen => { open = open.saturating_sub(1); s.push(')'); }
            Tok::Sep => s.push(if english { ',' } else { ';' }),
            Tok::Colon => s.push(':'),
        }
    }
    // Excel rejects the whole file when a parenthesis is missing.
    if english { s.push_str(&")".repeat(open)); }
    s
}

/// (understood, everything in it can be calculated)
fn check(expr: &str, names: Option<&HashMap<String, String>>) -> (bool, bool) {
    let mut ev = Evaluator::empty();
    if let Some(n) = names { for (k, v) in n { ev.names.insert(k.to_lowercase(), v); } }
    ev.eval_expr(expr);
    (!ev.syntax_error, !ev.unknown)
}

/// Array constants, structured references and links to other workbooks are kept
/// exactly as the file writes them.
fn is_foreign(expr: &str) -> bool {
    let mut quote = false;
    expr.chars().any(|c| {
        if c == '"' { quote = !quote; }
        !quote && matches!(c, '{' | '[' | '@')
    })
}

/// Formula of the app -> formula for an .xlsx file. None when it is not a valid
/// formula: written as is, it would make Excel "repair" the file.
pub fn formula_to_xlsx(expr: &str) -> Option<String> {
    if is_foreign(expr) { return Some(expr.to_string()); }
    if check(expr, None).0 { Some(render(&tokenize(expr, false), true)) } else { None }
}

/// Formula of an .xlsx file -> formula of the app.
pub fn formula_from_xlsx(expr: &str) -> String {
    if is_foreign(expr) { return expr.to_string(); }
    let fr = render(&tokenize(expr, true), false);
    if check(&fr, None).0 { fr } else { expr.to_string() }
}

/// False when the app cannot calculate a formula: Excel's result is then shown.
pub fn can_calculate(expr: &str, names: &HashMap<String, String>) -> bool {
    !is_foreign(expr) && !crate::sheet_refs::has_3d(expr) && check(expr, Some(names)) == (true, true)
}

/// Shows a typed number as the user wrote it ("12,50", "20 %").
fn literal_display(raw: &str, v: &Val) -> String {
    let t = raw.trim();
    match v {
        Val::Num(_) if t.ends_with(['%', '€']) => t.to_string(),
        Val::Num(_) if t.len() <= 15 && !t.contains(['e', 'E', '+']) => t.replace('.', ","),
        Val::Date(_) => t.to_string(),
        _ => v.to_display(),
    }
}

/// Functions whose result may fill cells that another sheet reads.
fn may_spill(raw: &str) -> bool {
    let up = raw.to_uppercase();
    raw.trim_start().starts_with('=') && ["FILTRE(", "FILTER(", "TRIER", "SORT", "UNIQUE(", "SEQUENCE(", "TRANSPOSE("].iter().any(|f| up.contains(f))
}

fn evaluate(req: CalcRequest) -> CalcResponse {
    let t0 = Instant::now();
    let mut keys: Vec<(CellId, &String)> = req
        .cells
        .keys()
        .filter(|k| !k.contains('!') && !k.starts_with('@'))
        .filter_map(|k| parse_cell_ref(k).map(|(r, c)| ((0, r as u32, c as u32), k)))
        .collect();
    // From top to bottom, so that running totals do not recurse at all.
    keys.sort();
    let mut evaluator = Evaluator::new(&req.cells);
    let mut ids: Vec<CellId> = keys.iter().map(|k| k.0).collect();
    let mut others: Vec<CellId> = evaluator.cells.iter().filter(|(id, v)| id.0 != 0 && may_spill(v)).map(|(id, _)| *id).collect();
    others.sort();
    ids.extend(others);
    evaluator.run(&ids);

    let mut values = HashMap::with_capacity(keys.len());
    let mut numeric = HashMap::new();
    let mut dates = HashMap::new();
    let mut put = |key: String, v: &Val, shown: String| {
        match v {
            Val::Num(n) if n.is_finite() => { numeric.insert(key.clone(), *n); }
            Val::Date(n) => { dates.insert(key.clone(), *n); }
            _ => {}
        }
        values.insert(key, shown);
    };
    for (id, k) in &keys {
        let raw = &req.cells[*k];
        let v = evaluator.eval_cell(*id);
        let shown = if raw.trim_start().starts_with('=') { v.to_display() } else { literal_display(raw, &v) };
        put(k.replace('$', "").to_ascii_uppercase(), &v, shown);
    }
    for (id, v) in evaluator.spill.iter().filter(|(id, _)| id.0 == 0) {
        put(format!("{}{}", index_to_col(id.2 as usize), id.1 + 1), v, v.to_display());
    }

    CalcResponse {
        evaluated_count: keys.len(),
        values,
        numeric,
        dates,
        elapsed_us: t0.elapsed().as_micros(),
    }
}

fn on_calc_thread<T: Send + 'static>(job: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    std::thread::Builder::new()
        .name("calc".into())
        .stack_size(EVAL_STACK)
        .spawn(job)
        .ok()
        .and_then(|h| h.join().ok())
}

pub fn evaluate_sheet_rust(req: CalcRequest) -> CalcResponse {
    on_calc_thread(move || evaluate(req))
        .unwrap_or_else(|| CalcResponse { values: HashMap::new(), numeric: HashMap::new(), dates: HashMap::new(), evaluated_count: 0, elapsed_us: 0 })
}

/// One sheet handed to `evaluate_book`; see `Evaluator::put` for the keys.
pub struct SheetInput {
    pub name: String,
    pub cells: HashMap<String, String>,
}

/// Result of a formula.
pub struct Outcome {
    pub value: Literal,
    /// Size of the block it fills, when the file must describe one.
    pub block: Option<(u32, u32)>,
}

#[derive(Default)]
pub struct BookResults {
    /// Formulas, by sheet, row and column from 0.
    pub formulas: HashMap<CellId, Outcome>,
    /// Cells filled by the formula of another cell.
    pub filled: HashMap<CellId, Literal>,
}

/// Typed results of every formula of a workbook.
pub fn evaluate_book(sheets: Vec<SheetInput>, names: HashMap<String, String>) -> BookResults {
    on_calc_thread(move || {
        let mut ev = Evaluator::empty();
        ev.sheets = sheets.iter().map(|s| s.name.to_lowercase()).collect();
        ev.extents = vec![(0, 0); sheets.len()];
        for (k, v) in &names { ev.names.insert(k.to_lowercase(), v); }
        for (i, s) in sheets.iter().enumerate() { for (k, v) in &s.cells { ev.put(i, k, v); } }
        let mut ids: Vec<CellId> = ev.cells.iter().filter(|(_, v)| v.trim_start().starts_with('=')).map(|(id, _)| *id).collect();
        ids.sort();
        ev.run(&ids);
        let literal = |v: Val| match v {
            Val::Num(n) => Literal::Number(n, NumUnit::None),
            Val::Date(d) => Literal::Date(d),
            Val::Bool(b) => Literal::Bool(b),
            Val::Str(s) => Literal::Text(s),
            Val::Err(e) => Literal::Error(e),
            _ => Literal::Text(String::new()),
        };
        let mut out = BookResults::default();
        for id in ids {
            let value = literal(ev.eval_cell(id));
            let block = if ev.blocked.contains(&id) { Some((1, 1)) } else if let Some(a) = ev.arrays.get(&id) { Some((a.rows as u32, a.cols as u32)) }
                else if ev.lifted_cells.contains(&id) { Some((1, 1)) } else { None };
            out.formulas.insert(id, Outcome { value, block });
        }
        out.filled = ev.spill.iter().map(|(id, v)| (*id, literal(v.clone()))).collect();
        out
    })
    .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn calc(cells: &[(&str, &str)]) -> CalcResponse {
        evaluate_sheet_rust(CalcRequest { cells: cells.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect() })
    }

    /// Value of a formula next to a few fixed cells.
    fn f(expr: &str) -> String {
        let r = calc(&[
            ("A1", "10"), ("A2", "2,5"), ("A3", "texte"), ("A5", "20 %"), ("A6", "'0612"),
            ("B1", "pomme"), ("B2", "poire"), ("B3", "pomme"), ("C1", "1"), ("C2", "2"), ("C3", "4"),
            ("D1", "=1/0"), ("Z1", expr),
        ]);
        r.values["Z1"].clone()
    }

    #[test]
    fn precedence_percent_and_power() {
        assert_eq!(f("=2+3*4"), "14");
        assert_eq!(f("=-2^2"), "4");
        assert_eq!(f("=2^3^2"), "64");
        assert_eq!(f("=2^-1"), "0,5");
        assert_eq!(f("=(1+1)%"), "0,02");
        assert_eq!(f("=A1*A5"), "2");
        assert_eq!(f("=A1*20%"), "2");
        assert_eq!(f("=100%-A5"), "0,8");
        assert_eq!(f("=\"a\"&1+1"), "a2");
    }

    #[test]
    fn french_and_english_separators() {
        assert_eq!(f("=1,5*2"), "3");
        assert_eq!(f("=(1,5+0,5)*3"), "6");
        assert_eq!(f("=SOMME(1,5;2,5)"), "4");
        assert_eq!(f("=SUM(1,2)"), "3");
        assert_eq!(f("=ENT(2,7)"), "2");
        assert_eq!(f("=ROUND(2.567,2)"), "2,57");
        assert_eq!(f("=SI(A1>9,5;\"oui\";\"non\")"), "oui");
        assert_eq!(f("=SI(A1>0;;5)"), "0");
    }

    #[test]
    fn errors_are_never_hidden() {
        assert_eq!(f("=D1+1"), "#DIV/0!");
        assert_eq!(f("=SOMME(D1:D2)"), "#DIV/0!");
        assert_eq!(f("=A3*2"), "#VALEUR!");
        assert_eq!(f("=A1 A2"), "#ERREUR!");
        assert_eq!(f("=1+"), "#ERREUR!");
        assert_eq!(f("=Inconnu!A1"), "#REF!");
        assert_eq!(f("=SIERREUR(A1/0;\"vide\")"), "vide");
        assert_eq!(f("=A9/2"), "0");
        assert_eq!(f("=A1/A9"), "#DIV/0!");
    }

    #[test]
    fn circular_references() {
        let r = calc(&[("A1", "=B1"), ("B1", "=A1+1"), ("C1", "=C1"), ("D1", "=SOMME(D1:D3)")]);
        for k in ["A1", "B1", "C1", "D1"] {
            assert_eq!(r.values[k], "#CIRC!", "{k}");
        }
    }

    #[test]
    fn ranges_and_criteria() {
        assert_eq!(f("=SOMME(A:A)"), "12,7");
        assert_eq!(f("=SOMME(A1:A6)"), "12,7");
        assert_eq!(f("=NB(A1:A6)"), "3");
        assert_eq!(f("=NB.SI(A1:A9;\"<100\")"), "3");
        assert_eq!(f("=NB.SI(B1:B3;\"po*\")"), "3");
        assert_eq!(f("=SOMME.SI(B1:B3;\"pomme\";C1:C3)"), "5");
        assert_eq!(f("=SOMME.SI(B:B;\"pomme\";C:C)"), "5");
        assert_eq!(f("=MIN(E1:E5)"), "0");
        assert_eq!(f("=RECHERCHEV(\"poire\";B1:C3;2;FAUX)"), "2");
        assert_eq!(f("=RECHERCHEV(\"kiwi\";B1:C3;2;FAUX)"), "#N/A");
        assert_eq!(f("=RECHERCHEV(3;C1:C3;1)"), "2");
    }

    #[test]
    fn large_range_is_not_cut() {
        let mut cells: Vec<(String, String)> = (1..=60_000).map(|i| (format!("A{i}"), "1".to_string())).collect();
        cells.push(("B1".into(), "=SOMME(A1:A60000)".into()));
        let r = evaluate_sheet_rust(CalcRequest { cells: cells.into_iter().collect() });
        assert_eq!(r.values["B1"], "60000");
    }

    #[test]
    fn long_chains_do_not_crash() {
        let mut down: HashMap<String, String> = HashMap::from([("A1".into(), "1".into())]);
        for i in 2..=30_000 { down.insert(format!("A{i}"), format!("=A{}+1", i - 1)); }
        assert_eq!(evaluate_sheet_rust(CalcRequest { cells: down }).values["A30000"], "30000");
        // Upwards: every cell needs the whole chain below it.
        let mut up: HashMap<String, String> = HashMap::from([("A15000".into(), "1".into())]);
        for i in 1..15_000 { up.insert(format!("A{i}"), format!("=A{}+1", i + 1)); }
        assert_eq!(evaluate_sheet_rust(CalcRequest { cells: up }).values["A1"], "15000");
        let deep = format!("={}1{}", "(".repeat(50_000), ")".repeat(50_000));
        assert_eq!(f(&deep), "#LIMITE!");
    }

    #[test]
    fn codes_stay_text_and_numbers_are_read() {
        let r = calc(&[("A1", "01000"), ("A2", "06 12 34 56 78"), ("A3", "1 234,50"), ("A4", "'12"), ("A5", "12,50 €"), ("A6", "nan"), ("A7", "4970101234567890")]);
        assert_eq!(r.values["A1"], "01000");
        assert_eq!(r.values["A2"], "06 12 34 56 78");
        assert_eq!(r.values["A4"], "12");
        assert_eq!(r.values["A7"], "4970101234567890");
        assert_eq!(r.numeric.get("A3"), Some(&1234.5));
        assert_eq!(r.numeric.get("A5"), Some(&12.5));
        assert_eq!(r.numeric.len(), 2);
    }

    #[test]
    fn dates() {
        let r = calc(&[("A1", "31/01/2026"), ("A2", "=A1+1"), ("A3", "=A2-A1"), ("A4", "=MAX(A1:A2)"), ("A5", "31/02/2026"), ("A6", "=AUJOURDHUI()-AUJOURDHUI()")]);
        assert_eq!(r.values["A2"], "01/02/2026");
        assert_eq!(r.values["A3"], "1");
        assert_eq!(r.values["A4"], "01/02/2026");
        assert_eq!(r.values["A5"], "31/02/2026");
        assert_eq!(r.values["A6"], "0");
        assert_eq!(parse_date_literal("01/01/2024"), Some(45292.0));
    }

    #[test]
    fn rounding_and_modulo() {
        assert_eq!(f("=ARRONDI(1,005;2)"), "1,01");
        assert_eq!(f("=ARRONDI(-2,5;0)"), "-3");
        assert_eq!(f("=MOD(-3;5)"), "2");
        assert_eq!(f("=0,1+0,2=0,3"), "VRAI");
        assert_eq!(f("=\"b\">\"a\""), "VRAI");
    }

    #[test]
    fn other_sheets() {
        let r = calc(&[("A1", "=Feuil2!B1*2"), ("A2", "=SOMME('Mes ventes'!A1:A2)"), ("A3", "7"), ("Feuil2!B1", "=A3"), ("Feuil2!A3", "5"), ("Mes ventes!A1", "1"), ("Mes ventes!A2", "2")]);
        assert_eq!(r.values["A1"], "10");
        assert_eq!(r.values["A2"], "3");
        assert_eq!(r.values.len(), 3);
    }

    #[test]
    fn xlsx_formula_syntax() {
        assert_eq!(formula_to_xlsx("SI(F2>1700,5;\"Attention; ici\";SOMME(B2:E2))").unwrap(), "IF(F2>1700.5,\"Attention; ici\",SUM(B2:E2))");
        assert_eq!(formula_to_xlsx("SOMME(A1:A3").unwrap(), "SUM(A1:A3)");
        assert_eq!(formula_to_xlsx("A1*20%").unwrap(), "A1*20%");
        assert_eq!(formula_to_xlsx("1+"), None);
        assert_eq!(formula_from_xlsx("IF(A1>1.5,SUM(1,2),'Ma f'!B2)"), "SI(A1>1,5;SOMME(1;2);'Ma f'!B2)");
        assert_eq!(formula_from_xlsx("SUMIFS(A:A,B:B,TRUE)"), "SOMME.SI.ENS(A:A;B:B;VRAI)");
        assert_eq!(crate::sheet_refs::offset("A1+$B$1+SUM(C1:C2,A$1)*LOG10(D:D)", 2, 1), "B3+$B$1+SUM(D3:D4,B$1)*LOG10(E:E)");
    }
}
