use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::time::Instant;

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
const ERR_VALUE: &str = "#VALEUR!";
const ERR_DIV: &str = "#DIV/0!";

#[derive(Debug, Clone)]
enum Val {
    Num(f64),
    /// Spreadsheet serial number shown as a date.
    Date(f64),
    Str(String),
    Bool(bool),
    Err(String),
    Empty,
}

fn err(code: &str) -> Val {
    Val::Err(code.to_string())
}

impl Val {
    /// Value for arithmetic: a text that is not a number is an error, as in
    /// Excel, instead of silently counting as zero.
    fn num(&self) -> Result<f64, Val> {
        match self {
            Val::Num(n) | Val::Date(n) => Ok(*n),
            Val::Bool(b) => Ok(if *b { 1.0 } else { 0.0 }),
            Val::Empty => Ok(0.0),
            Val::Str(s) => text_to_num(s).ok_or_else(|| err(ERR_VALUE)),
            Val::Err(_) => Err(self.clone()),
        }
    }

    fn as_bool(&self) -> bool {
        match self {
            Val::Bool(b) => *b,
            Val::Num(n) | Val::Date(n) => *n != 0.0,
            Val::Str(s) => !s.is_empty() && !s.eq_ignore_ascii_case("false") && !s.eq_ignore_ascii_case("faux"),
            Val::Empty | Val::Err(_) => false,
        }
    }

    fn to_display(&self) -> String {
        match self {
            Val::Num(n) => format_number(*n),
            Val::Date(n) => format_serial_date(*n),
            Val::Str(s) => s.clone(),
            Val::Bool(b) => if *b { "VRAI".into() } else { "FAUX".into() },
            Val::Err(e) => e.clone(),
            Val::Empty => String::new(),
        }
    }
}

fn format_number(n: f64) -> String {
    if !n.is_finite() {
        return "#NUM!".to_string();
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

fn epoch() -> chrono::NaiveDate {
    chrono::NaiveDate::from_ymd_opt(1899, 12, 30).expect("valid epoch")
}

/// dd/mm/yyyy, followed by the time when there is one.
pub fn format_serial_date(serial: f64) -> String {
    if !serial.is_finite() || !(0.0..2_958_466.0).contains(&serial) {
        return "#NUM!".into();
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
fn text_to_num(s: &str) -> Option<f64> {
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

const LITERAL_ERRORS: [&str; 7] = ["#N/A", "#REF!", "#VALUE!", "#DIV/0!", "#NAME?", "#NUM!", "#NULL!"];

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
    if LITERAL_ERRORS.contains(&t) {
        return Val::Err(t.to_string());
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
        Val::Empty => Literal::Text(raw.to_string()),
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

type CellId = (u32, u32, u32); // sheet, row, column

#[derive(Debug, Clone, Copy)]
struct Area {
    sheet: u32,
    r1: u32,
    c1: u32,
    r2: u32,
    c2: u32,
}

struct Evaluator<'a> {
    cells: HashMap<CellId, &'a str>,
    /// Sheet names in lower case; index 0 is the calculated sheet.
    sheets: Vec<String>,
    /// Last used row and column of each sheet, to bound "A:A" ranges.
    extents: Vec<(u32, u32)>,
    cache: HashMap<CellId, Val>,
    visiting: HashSet<CellId>,
    cur_sheet: u32,
    depth: usize,
    syntax_error: bool,
}

impl<'a> Evaluator<'a> {
    fn new(raw: &'a HashMap<String, String>) -> Self {
        let mut ev = Self {
            cells: HashMap::with_capacity(raw.len()),
            sheets: vec![String::new()],
            extents: vec![(0, 0)],
            cache: HashMap::with_capacity(raw.len()),
            visiting: HashSet::new(),
            cur_sheet: 0,
            depth: 0,
            syntax_error: false,
        };
        for (k, v) in raw {
            let (sheet, cell) = match k.rsplit_once('!') {
                Some((s, c)) => (s.to_lowercase(), c),
                None => (String::new(), k.as_str()),
            };
            let Some((r, c)) = parse_cell_ref(cell) else { continue };
            let sid = match ev.sheets.iter().position(|s| *s == sheet) {
                Some(i) => i,
                None => {
                    ev.sheets.push(sheet);
                    ev.extents.push((0, 0));
                    ev.sheets.len() - 1
                }
            };
            let ext = &mut ev.extents[sid];
            ext.0 = ext.0.max(r as u32);
            ext.1 = ext.1.max(c as u32);
            ev.cells.insert((sid as u32, r as u32, c as u32), v.as_str());
        }
        ev
    }

    fn eval_cell(&mut self, id: CellId) -> Val {
        if let Some(v) = self.cache.get(&id) {
            return v.clone();
        }
        let Some(txt) = self.cells.get(&id).copied() else { return Val::Empty };
        let Some(expr) = txt.trim_start().strip_prefix('=') else {
            let v = literal_value(txt);
            self.cache.insert(id, v.clone());
            return v;
        };
        if !self.visiting.insert(id) {
            return err("#CIRC!");
        }
        let prev_sheet = std::mem::replace(&mut self.cur_sheet, id.0);
        let res = self.eval_expr(expr);
        self.cur_sheet = prev_sheet;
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

    fn area_values(&mut self, a: &Area) -> Vec<Val> {
        let (max_r, max_c) = self.extents[a.sheet as usize];
        let mut out = Vec::new();
        if a.r1 > max_r {
            return out;
        }
        // Columns past the last used one are kept in the count (as empty cells)
        // so that the areas of SOMME.SI stay aligned.
        let c_end = a.c2.min(max_c.max(a.c1));
        for r in a.r1..=a.r2.min(max_r) {
            for c in a.c1..=c_end {
                out.push(self.eval_cell((a.sheet, r, c)));
            }
        }
        out
    }

    fn collect_vals(&mut self, items: &[ArgItem]) -> Vec<Val> {
        let mut out = Vec::new();
        for item in items {
            match item {
                ArgItem::Value(v) => out.push(v.clone()),
                ArgItem::Range(a) => out.extend(self.area_values(a)),
            }
        }
        out
    }

    /// Numbers of the arguments. Text in a range is ignored, text given
    /// directly is converted, and an error cell makes the result an error.
    /// The flag tells whether all of them are dates.
    fn collect_nums(&mut self, items: &[ArgItem]) -> Result<(Vec<f64>, bool), Val> {
        let mut out = Vec::new();
        let mut dates = true;
        for item in items {
            match item {
                ArgItem::Value(Val::Empty) => {}
                ArgItem::Value(v) => {
                    out.push(v.num()?);
                    dates &= matches!(v, Val::Date(_));
                }
                ArgItem::Range(a) => {
                    for v in self.area_values(a) {
                        match v {
                            Val::Num(n) => { out.push(n); dates = false; }
                            Val::Date(n) => out.push(n),
                            Val::Err(_) => return Err(v),
                            _ => {}
                        }
                    }
                }
            }
        }
        let all_dates = dates && !out.is_empty();
        Ok((out, all_dates))
    }

    fn eval_function(&mut self, name: &str, args: Vec<ArgItem>) -> Val {
        match self.try_function(name, &args) {
            Ok(Val::Num(n)) if !n.is_finite() => err("#NUM!"),
            Ok(v) | Err(v) => v,
        }
    }

    fn try_function(&mut self, name: &str, args: &[ArgItem]) -> Result<Val, Val> {
        let up = normalize_fn_name(name);
        let num_date = |n: f64, dates: bool| if dates { Val::Date(n) } else { Val::Num(n) };
        Ok(match up.as_str() {
            "SUM" | "SOMME" => Val::Num(self.collect_nums(args)?.0.iter().sum()),
            "AVERAGE" | "AVG" | "MOYENNE" => {
                let (nums, dates) = self.collect_nums(args)?;
                if nums.is_empty() { return Err(err(ERR_DIV)); }
                num_date(nums.iter().sum::<f64>() / nums.len() as f64, dates)
            }
            "MIN" => {
                let (nums, dates) = self.collect_nums(args)?;
                if nums.is_empty() { Val::Num(0.0) } else { num_date(nums.into_iter().fold(f64::INFINITY, f64::min), dates) }
            }
            "MAX" => {
                let (nums, dates) = self.collect_nums(args)?;
                if nums.is_empty() { Val::Num(0.0) } else { num_date(nums.into_iter().fold(f64::NEG_INFINITY, f64::max), dates) }
            }
            "PRODUCT" | "PRODUIT" => {
                let (nums, _) = self.collect_nums(args)?;
                if nums.is_empty() { Val::Num(0.0) } else { Val::Num(nums.iter().product()) }
            }
            "MEDIAN" | "MEDIANE" => {
                let (mut nums, _) = self.collect_nums(args)?;
                if nums.is_empty() { return Ok(Val::Num(0.0)); }
                nums.sort_by(|a, b| a.partial_cmp(b).unwrap_or(Ordering::Equal));
                let mid = nums.len() / 2;
                if nums.len() % 2 == 1 { Val::Num(nums[mid]) } else { Val::Num((nums[mid - 1] + nums[mid]) / 2.0) }
            }
            "STDEV" | "ECARTYPE" => {
                let (nums, _) = self.collect_nums(args)?;
                if nums.len() < 2 { return Err(err(ERR_DIV)); }
                let mean = nums.iter().sum::<f64>() / nums.len() as f64;
                let var = nums.iter().map(|x| (x - mean).powi(2)).sum::<f64>() / (nums.len() - 1) as f64;
                Val::Num(var.sqrt())
            }
            "COUNT" | "NB" => {
                let n = self.collect_vals(args).iter().filter(|v| matches!(v, Val::Num(_) | Val::Date(_))).count();
                Val::Num(n as f64)
            }
            "COUNTA" | "NBVAL" => {
                let cnt = self.collect_vals(args)
                    .into_iter()
                    .filter(|v| !matches!(v, Val::Empty) && !v.to_display().is_empty())
                    .count();
                Val::Num(cnt as f64)
            }
            "IF" | "SI" => {
                let cond = args.first().map(|a| self.arg_to_val(a)).unwrap_or(Val::Empty);
                if matches!(cond, Val::Err(_)) { return Err(cond); }
                if cond.as_bool() {
                    args.get(1).map(|a| self.arg_to_val(a)).unwrap_or(Val::Bool(true))
                } else {
                    args.get(2).map(|a| self.arg_to_val(a)).unwrap_or(Val::Bool(false))
                }
            }
            "IFERROR" | "SIERREUR" => {
                let v = args.first().map(|a| self.arg_to_val(a)).unwrap_or(Val::Empty);
                if matches!(v, Val::Err(_)) {
                    args.get(1).map(|a| self.arg_to_val(a)).unwrap_or(Val::Empty)
                } else {
                    v
                }
            }
            "AND" | "ET" | "OR" | "OU" => {
                let vals: Vec<Val> = self.collect_vals(args).into_iter().filter(|v| !matches!(v, Val::Empty)).collect();
                if let Some(e) = vals.iter().find(|v| matches!(v, Val::Err(_))) { return Err(e.clone()); }
                if up == "AND" || up == "ET" {
                    Val::Bool(!vals.is_empty() && vals.iter().all(|v| v.as_bool()))
                } else {
                    Val::Bool(vals.iter().any(|v| v.as_bool()))
                }
            }
            "NOT" | "NON" => {
                let v = args.first().map(|a| self.arg_to_val(a)).unwrap_or(Val::Empty);
                if matches!(v, Val::Err(_)) { return Err(v); }
                Val::Bool(!v.as_bool())
            }
            "COUNTIF" | "NB.SI" => {
                if args.len() < 2 { return Err(err("#ARGS!")); }
                let crit = Criteria::new(&self.arg_to_val(&args[1]));
                let count = self.collect_vals(&args[0..1]).iter().filter(|v| crit.matches(v)).count();
                Val::Num(count as f64)
            }
            "SUMIF" | "SOMME.SI" => {
                if args.len() < 2 { return Err(err("#ARGS!")); }
                let crit = Criteria::new(&self.arg_to_val(&args[1]));
                let mut total = 0.0;
                match (&args[0], args.get(2)) {
                    // The summed area starts at its own corner and follows the
                    // shape of the tested one.
                    (ArgItem::Range(t), Some(ArgItem::Range(s))) => {
                        let (max_r, max_c) = self.extents[t.sheet as usize];
                        for r in t.r1..=t.r2.min(max_r) {
                            for c in t.c1..=t.c2.min(max_c) {
                                let tested = self.eval_cell((t.sheet, r, c));
                                if !crit.matches(&tested) { continue; }
                                match self.eval_cell((s.sheet, s.r1 + (r - t.r1), s.c1 + (c - t.c1))) {
                                    Val::Num(n) | Val::Date(n) => total += n,
                                    e @ Val::Err(_) => return Err(e),
                                    _ => {}
                                }
                            }
                        }
                    }
                    _ => {
                        for v in self.collect_vals(&args[0..1]) {
                            if crit.matches(&v) {
                                if let Val::Num(n) | Val::Date(n) = v { total += n; }
                            }
                        }
                    }
                }
                Val::Num(total)
            }
            "VLOOKUP" | "RECHERCHEV" => {
                let (Some(ArgItem::Range(t)), Some(col)) = (args.get(1), args.get(2)) else { return Err(err("#ARGS!")) };
                let wanted = self.arg_to_val(&args[0]);
                if matches!(wanted, Val::Err(_)) { return Err(wanted); }
                let col = self.arg_to_val(col).num()? as i64;
                if col < 1 { return Err(err(ERR_VALUE)); }
                if col as u32 > t.c2 - t.c1 + 1 { return Err(err("#REF!")); }
                let approx = args.get(3).map(|a| self.arg_to_val(a).as_bool()).unwrap_or(true);
                let max_r = self.extents[t.sheet as usize].0;
                let mut found = None;
                for r in t.r1..=t.r2.min(max_r) {
                    let v = self.eval_cell((t.sheet, r, t.c1));
                    if matches!(v, Val::Empty | Val::Err(_)) { continue; }
                    match compare(&v, &wanted) {
                        Ordering::Equal => { found = Some(r); if !approx { break; } }
                        Ordering::Less if approx => found = Some(r),
                        Ordering::Greater if approx => break,
                        _ => {}
                    }
                }
                match found {
                    Some(r) => self.eval_cell((t.sheet, r, t.c1 + col as u32 - 1)),
                    None => return Err(err("#N/A")),
                }
            }
            "ROUND" | "ARRONDI" => {
                let n = self.arg_num(args, 0, 0.0)?;
                let d = self.arg_num(args, 1, 0.0)? as i32;
                let f = 10_f64.powi(d);
                // 1.005 * 100 is 100.49999999999999 in binary: go through 15
                // significant digits so that amounts round as on paper.
                let scaled: f64 = format!("{:.14e}", n * f).parse().unwrap_or(n * f);
                Val::Num(scaled.round() / f)
            }
            "ABS" => Val::Num(self.arg_num(args, 0, 0.0)?.abs()),
            "INT" | "ENT" => Val::Num(self.arg_num(args, 0, 0.0)?.floor()),
            "SQRT" | "RACINE" => {
                let n = self.arg_num(args, 0, 0.0)?;
                if n < 0.0 { return Err(err("#NUM!")); }
                Val::Num(n.sqrt())
            }
            "POWER" | "PUISSANCE" => Val::Num(self.arg_num(args, 0, 0.0)?.powf(self.arg_num(args, 1, 1.0)?)),
            "MOD" => {
                let a = self.arg_num(args, 0, 0.0)?;
                let b = self.arg_num(args, 1, 1.0)?;
                if b == 0.0 { return Err(err(ERR_DIV)); }
                Val::Num(a - b * (a / b).floor())
            }
            "CONCAT" | "CONCATENER" | "CONCATENATE" => {
                let vals = self.collect_vals(args);
                if let Some(e) = vals.iter().find(|v| matches!(v, Val::Err(_))) { return Err(e.clone()); }
                Val::Str(vals.into_iter().map(|v| v.to_display()).collect())
            }
            "UPPER" | "MAJUSCULE" => Val::Str(self.arg_text(args)?.to_uppercase()),
            "LOWER" | "MINUSCULE" => Val::Str(self.arg_text(args)?.to_lowercase()),
            "LEN" | "NBCAR" => Val::Num(self.arg_text(args)?.chars().count() as f64),
            "PI" => Val::Num(std::f64::consts::PI),
            "TODAY" | "AUJOURDHUI" => Val::Date((chrono::Local::now().date_naive() - epoch()).num_days() as f64),
            "NOW" | "MAINTENANT" => {
                let now = chrono::Local::now().naive_local();
                let sec = (now - now.date().and_time(chrono::NaiveTime::MIN)).num_seconds() as f64;
                Val::Date((now.date() - epoch()).num_days() as f64 + sec / 86_400.0)
            }
            _ => return Err(Val::Err(format!("#NOM?({})", up))),
        })
    }

    fn arg_to_val(&mut self, arg: &ArgItem) -> Val {
        match arg {
            ArgItem::Value(v) => v.clone(),
            ArgItem::Range(a) => self.eval_cell((a.sheet, a.r1, a.c1)),
        }
    }

    fn arg_num(&mut self, args: &[ArgItem], idx: usize, default: f64) -> Result<f64, Val> {
        match args.get(idx) {
            Some(a) => self.arg_to_val(a).num(),
            None => Ok(default),
        }
    }

    fn arg_text(&mut self, args: &[ArgItem]) -> Result<String, Val> {
        let v = args.first().map(|a| self.arg_to_val(a)).unwrap_or(Val::Empty);
        if matches!(v, Val::Err(_)) { Err(v) } else { Ok(v.to_display()) }
    }
}

/// Upper case without accents: "Médiane" and "MEDIANE" are the same function.
fn normalize_fn_name(name: &str) -> String {
    name.to_uppercase()
        .chars()
        .map(|c| match c { 'É' | 'È' | 'Ê' => 'E', 'À' | 'Â' => 'A', 'Ç' => 'C', 'Ô' => 'O', 'Î' => 'I', 'Û' | 'Ù' => 'U', o => o })
        .collect()
}

/// Excel order: numbers before text. Two values closer than 1e-10 are equal so
/// that 0,1+0,2 = 0,3.
fn compare(a: &Val, b: &Val) -> Ordering {
    let num = |v: &Val, other: &Val| match v {
        Val::Num(n) | Val::Date(n) => Some(*n),
        Val::Bool(b) => Some(if *b { 1.0 } else { 0.0 }),
        Val::Empty if !matches!(other, Val::Str(_)) => Some(0.0),
        _ => None,
    };
    match (num(a, b), num(b, a)) {
        (Some(x), Some(y)) => cmp_num(x, y),
        (Some(x), None) => match text_to_num(&b.to_display()) {
            Some(y) => cmp_num(x, y),
            None => Ordering::Less,
        },
        (None, Some(y)) => match text_to_num(&a.to_display()) {
            Some(x) => cmp_num(x, y),
            None => Ordering::Greater,
        },
        _ => a.to_display().to_lowercase().cmp(&b.to_display().to_lowercase()),
    }
}

fn cmp_num(x: f64, y: f64) -> Ordering {
    if (x - y).abs() < 1e-10 { Ordering::Equal } else { x.partial_cmp(&y).unwrap_or(Ordering::Equal) }
}

struct Criteria {
    op: &'static str,
    text: String,
    num: Option<f64>,
}

impl Criteria {
    fn new(v: &Val) -> Self {
        let shown = v.to_display();
        let c = shown.trim();
        let (op, rest) = [">=", "<=", "<>", "!=", ">", "<", "="]
            .into_iter()
            .find_map(|op| c.strip_prefix(op).map(|r| (op, r.trim())))
            .unwrap_or(("=", c));
        let num = match v {
            Val::Num(n) | Val::Date(n) => Some(*n),
            _ => parse_number_literal(rest).map(|x| x.0).or_else(|| parse_date_literal(rest)),
        };
        Self { op, text: rest.to_lowercase(), num }
    }

    fn matches(&self, v: &Val) -> bool {
        // Only real numbers can be greater or smaller than a number: headings
        // and empty cells must not count as zero.
        let n = match v { Val::Num(n) | Val::Date(n) => Some(*n), _ => None };
        match self.op {
            "=" => self.equals(v, n),
            "<>" | "!=" => !self.equals(v, n),
            op => match (n, self.num) {
                (Some(a), Some(b)) => match cmp_num(a, b) {
                    Ordering::Greater => op.starts_with('>'),
                    Ordering::Less => op.starts_with('<'),
                    Ordering::Equal => op.ends_with('='),
                },
                _ => false,
            },
        }
    }

    fn equals(&self, v: &Val, n: Option<f64>) -> bool {
        if let (Some(a), Some(b)) = (n, self.num) {
            return cmp_num(a, b) == Ordering::Equal;
        }
        let shown = v.to_display().to_lowercase();
        if self.text.contains(['*', '?']) {
            let (p, t): (Vec<char>, Vec<char>) = (self.text.chars().collect(), shown.chars().collect());
            return !t.is_empty() && wildcard(&p, &t);
        }
        shown == self.text
    }
}

fn wildcard(p: &[char], t: &[char]) -> bool {
    let (mut i, mut j, mut star, mut mark) = (0, 0, None, 0);
    while j < t.len() {
        if i < p.len() && p[i] == '*' {
            star = Some(i);
            mark = j;
            i += 1;
        } else if i < p.len() && (p[i] == '?' || p[i] == t[j]) {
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
    p[i..].iter().all(|c| *c == '*')
}

#[derive(Debug, Clone)]
enum ArgItem {
    Value(Val),
    Range(Area),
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
            let rest: String = chars[i..].iter().take(8).collect();
            if let Some(e) = LITERAL_ERRORS.iter().find(|e| rest.to_ascii_uppercase().starts_with(**e)) {
                i += e.chars().count();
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

    fn parse_comparison(&mut self) -> Val {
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
            if matches!(left, Val::Err(_)) { continue; }
            if matches!(right, Val::Err(_)) { left = right; continue; }
            let ord = compare(&left, &right);
            left = Val::Bool(match op.as_str() {
                "=" | "==" => ord == Ordering::Equal,
                "<>" | "!=" => ord != Ordering::Equal,
                "<" => ord == Ordering::Less,
                "<=" => ord != Ordering::Greater,
                ">" => ord == Ordering::Greater,
                _ => ord != Ordering::Less,
            });
        }
        left
    }

    fn parse_concat(&mut self) -> Val {
        let mut left = self.parse_add_sub();
        while self.peek_op(&["&"]).is_some() {
            self.next();
            let right = self.parse_add_sub();
            left = match (&left, &right) {
                (Val::Err(_), _) => left,
                (_, Val::Err(_)) => right,
                _ => Val::Str(format!("{}{}", left.to_display(), right.to_display())),
            };
        }
        left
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
            _ => a.powf(b),
        };
        if !n.is_finite() { return err("#NUM!"); }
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
            left = Self::arith(&left, &op, &right);
        }
        left
    }

    fn parse_mul_div(&mut self) -> Val {
        let mut left = self.parse_pow();
        while let Some(op) = self.peek_op(&["*", "/"]) {
            self.next();
            let right = self.parse_pow();
            left = Self::arith(&left, &op, &right);
        }
        left
    }

    // Left to right, as in Excel: 2^3^2 is 64.
    fn parse_pow(&mut self) -> Val {
        let mut left = self.parse_unary();
        while self.peek_op(&["^"]).is_some() {
            self.next();
            let right = self.parse_unary();
            left = Self::arith(&left, "^", &right);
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
        match v.num() {
            Ok(n) => Val::Num(if neg { -n } else { n }),
            Err(e) => e,
        }
    }

    fn parse_percent(&mut self) -> Val {
        let mut v = self.parse_primary();
        while self.peek_op(&["%"]).is_some() {
            self.next();
            v = match v.num() {
                Ok(n) => Val::Num(n / 100.0),
                Err(e) => e,
            };
        }
        v
    }

    /// Reads "A1:B5", "A:C", "Feuil2!A1:B5" at the current position.
    fn try_range(&mut self) -> Option<Result<Area, Val>> {
        let (sheet, p) = match self.tokens.get(self.pos) {
            Some(Tok::Sheet(s)) => (Some(s.clone()), self.pos + 1),
            _ => (None, self.pos),
        };
        let (Some(Tok::Ident(a)), Some(Tok::Colon), Some(Tok::Ident(b))) =
            (self.tokens.get(p), self.tokens.get(p + 1), self.tokens.get(p + 2))
        else {
            return None;
        };
        let col_only = |s: &str| col_to_index(&s.replace('$', "")).filter(|c| *c < MAX_COL);
        let corners = match (parse_cell_ref(a), parse_cell_ref(b)) {
            (Some(x), Some(y)) => Some((x, y)),
            _ => match (col_only(a), col_only(b)) {
                (Some(x), Some(y)) => Some(((0, x), (MAX_ROW - 1, y))),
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
            None => Ok(self.eval.cur_sheet),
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

    fn parse_primary(&mut self) -> Val {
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
                    (Some((r, c)), Ok(s)) => self.eval.eval_cell((s, r as u32, c as u32)),
                    (_, Err(e)) => e,
                    _ => Val::Err(format!("#NOM?({})", id)),
                },
                Some(Tok::ErrLit(e)) => Val::Err(e),
                _ => self.syntax_error(),
            },
            Some(Tok::Ident(id)) => {
                if matches!(self.peek(), Some(Tok::LParen)) {
                    self.next(); // consume '('
                    let mut args = Vec::new();
                    if !matches!(self.peek(), Some(Tok::RParen) | None) {
                        loop {
                            args.push(match self.try_range() {
                                Some(Ok(a)) => ArgItem::Range(a),
                                Some(Err(e)) => ArgItem::Value(e),
                                // Omitted argument: SI(A1>0;;5)
                                None if matches!(self.peek(), Some(Tok::Sep | Tok::RParen)) => ArgItem::Value(Val::Empty),
                                None => ArgItem::Value(self.parse_comparison()),
                            });
                            if matches!(self.peek(), Some(Tok::Sep)) {
                                self.next();
                            } else {
                                break;
                            }
                        }
                    }
                    if matches!(self.peek(), Some(Tok::RParen)) { self.next(); }
                    self.eval.eval_function(&id, args)
                } else if id.eq_ignore_ascii_case("TRUE") || id.eq_ignore_ascii_case("VRAI") {
                    Val::Bool(true)
                } else if id.eq_ignore_ascii_case("FALSE") || id.eq_ignore_ascii_case("FAUX") {
                    Val::Bool(false)
                } else if let Some((r, c)) = parse_cell_ref(&id) {
                    let s = self.eval.cur_sheet;
                    self.eval.eval_cell((s, r as u32, c as u32))
                } else {
                    Val::Err(format!("#NOM?({})", id))
                }
            }
            _ => self.syntax_error(),
        }
    }
}

// =========================================================================
// FORMULA SYNTAX OF .XLSX FILES (English names, "," and ".") <-> THE APP
// =========================================================================
const FN_NAMES: &[(&str, &str)] = &[
    ("SUM", "SOMME"), ("AVERAGE", "MOYENNE"), ("PRODUCT", "PRODUIT"), ("MEDIAN", "MEDIANE"), ("STDEV", "ECARTYPE"),
    ("COUNT", "NB"), ("COUNTA", "NBVAL"), ("COUNTBLANK", "NB.VIDE"), ("IF", "SI"), ("AND", "ET"), ("OR", "OU"), ("NOT", "NON"),
    ("IFERROR", "SIERREUR"), ("COUNTIF", "NB.SI"), ("COUNTIFS", "NB.SI.ENS"), ("SUMIF", "SOMME.SI"), ("SUMIFS", "SOMME.SI.ENS"),
    ("AVERAGEIF", "MOYENNE.SI"), ("ROUND", "ARRONDI"), ("ROUNDUP", "ARRONDI.SUP"), ("ROUNDDOWN", "ARRONDI.INF"),
    ("INT", "ENT"), ("SQRT", "RACINE"), ("POWER", "PUISSANCE"), ("CONCATENATE", "CONCATENER"),
    ("UPPER", "MAJUSCULE"), ("LOWER", "MINUSCULE"), ("LEN", "NBCAR"), ("LEFT", "GAUCHE"), ("RIGHT", "DROITE"), ("MID", "STXT"),
    ("TRIM", "SUPPRESPACE"), ("SUBSTITUTE", "SUBSTITUE"), ("TEXT", "TEXTE"), ("VALUE", "CNUM"),
    ("TODAY", "AUJOURDHUI"), ("NOW", "MAINTENANT"), ("YEAR", "ANNEE"), ("MONTH", "MOIS"), ("DAY", "JOUR"),
    ("VLOOKUP", "RECHERCHEV"), ("HLOOKUP", "RECHERCHEH"), ("MATCH", "EQUIV"), ("SUMPRODUCT", "SOMMEPROD"),
    ("RANK", "RANG"), ("LARGE", "GRANDE.VALEUR"), ("SMALL", "PETITE.VALEUR"), ("ISBLANK", "ESTVIDE"), ("ISERROR", "ESTERREUR"),
    ("ROW", "LIGNE"), ("COLUMN", "COLONNE"), ("RAND", "ALEA"),
];

fn sheet_prefix(name: &str) -> String {
    let plain = !name.is_empty()
        && name.chars().all(|c| c.is_alphanumeric() || c == '_')
        && !name.starts_with(|c: char| c.is_ascii_digit())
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
            Tok::ErrLit(e) => s.push_str(e),
            Tok::Ident(id) => {
                let is_fn = matches!(tokens.get(i + 1), Some(Tok::LParen));
                let up = normalize_fn_name(id);
                let mapped = if is_fn && english {
                    match up.as_str() {
                        "AVG" => Some("AVERAGE"),
                        "CONCAT" => Some("_xlfn.CONCAT"),
                        _ => FN_NAMES.iter().find(|(_, fr)| *fr == up).map(|x| x.0),
                    }
                } else if is_fn {
                    if up == "_XLFN.CONCAT" { Some("CONCAT") } else { FN_NAMES.iter().find(|(en, _)| *en == up).map(|x| x.1) }
                } else {
                    match (up.as_str(), english) {
                        ("VRAI", true) => Some("TRUE"),
                        ("FAUX", true) => Some("FALSE"),
                        ("TRUE", false) => Some("VRAI"),
                        ("FALSE", false) => Some("FAUX"),
                        _ => None,
                    }
                };
                s.push_str(mapped.unwrap_or(id));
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

/// Formula of the app -> formula for an .xlsx file. None when it is not a valid
/// formula: written as is, it would make Excel "repair" the file.
pub fn formula_to_xlsx(expr: &str) -> Option<String> {
    if expr.contains('{') {
        return Some(expr.to_string());
    }
    let empty = HashMap::new();
    let mut ev = Evaluator::new(&empty);
    ev.eval_expr(expr);
    if ev.syntax_error { None } else { Some(render(&tokenize(expr, false), true)) }
}

/// Formula of an .xlsx file -> formula of the app.
pub fn formula_from_xlsx(expr: &str) -> String {
    if expr.contains('{') { expr.to_string() } else { render(&tokenize(expr, true), false) }
}

/// Moves the relative references of a file formula ("shared" formulas are only
/// stored once, for the first cell of the block).
pub fn shift_xlsx_formula(expr: &str, d_row: i64, d_col: i64) -> String {
    let mut toks = tokenize(expr, true);
    for i in 0..toks.len() {
        let is_fn = matches!(toks.get(i + 1), Some(Tok::LParen));
        let near_colon = matches!(toks.get(i + 1), Some(Tok::Colon)) || (i > 0 && matches!(toks[i - 1], Tok::Colon));
        if let Tok::Ident(id) = &toks[i] {
            if is_fn { continue; }
            if let Some(n) = shift_ref(id, d_row, d_col, near_colon) {
                toks[i] = n;
            }
        }
    }
    render(&toks, true)
}

fn shift_ref(id: &str, d_row: i64, d_col: i64, col_allowed: bool) -> Option<Tok> {
    let (abs_c, rest) = match id.strip_prefix('$') { Some(r) => (true, r), None => (false, id) };
    let split = rest.chars().take_while(|c| c.is_ascii_alphabetic()).count();
    let col = col_to_index(&rest[..split]).filter(|c| *c < MAX_COL)? as i64;
    let row_part = &rest[split..];
    let new_col = if abs_c { col } else { col + d_col };
    let (abs_r, digits) = match row_part.strip_prefix('$') { Some(r) => (true, r), None => (false, row_part) };
    if digits.is_empty() && !col_allowed { return None; }
    let bad = || Some(Tok::ErrLit("#REF!".into()));
    if !(0..MAX_COL as i64).contains(&new_col) { return bad(); }
    let mut out = format!("{}{}", if abs_c { "$" } else { "" }, index_to_col(new_col as usize));
    if !digits.is_empty() {
        let row = digits.parse::<i64>().ok()?;
        let new_row = if abs_r { row } else { row + d_row };
        if !(1..=MAX_ROW as i64).contains(&new_row) { return bad(); }
        out.push_str(&format!("{}{}", if abs_r { "$" } else { "" }, new_row));
    }
    Some(Tok::Ident(out))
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

fn evaluate(req: CalcRequest) -> CalcResponse {
    let t0 = Instant::now();
    let mut keys: Vec<(CellId, &String)> = req
        .cells
        .keys()
        .filter(|k| !k.contains('!'))
        .filter_map(|k| parse_cell_ref(k).map(|(r, c)| ((0, r as u32, c as u32), k)))
        .collect();
    // From top to bottom, so that running totals do not recurse at all.
    keys.sort();
    let mut evaluator = Evaluator::new(&req.cells);

    let mut values = HashMap::with_capacity(keys.len());
    let mut numeric = HashMap::new();
    for (id, k) in &keys {
        let raw = &req.cells[*k];
        let v = evaluator.eval_cell(*id);
        let key = k.replace('$', "").to_ascii_uppercase();
        if let Val::Num(n) = &v {
            if n.is_finite() {
                numeric.insert(key.clone(), *n);
            }
        }
        let shown = if raw.trim_start().starts_with('=') { v.to_display() } else { literal_display(raw, &v) };
        values.insert(key, shown);
    }

    CalcResponse {
        evaluated_count: keys.len(),
        values,
        numeric,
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
        .unwrap_or_else(|| CalcResponse { values: HashMap::new(), numeric: HashMap::new(), evaluated_count: 0, elapsed_us: 0 })
}

/// Typed results of the formulas of the calculated sheet, keyed by "A1".
pub fn evaluate_formulas(cells: HashMap<String, String>) -> HashMap<String, Literal> {
    on_calc_thread(move || {
        let mut ev = Evaluator::new(&cells);
        let mut ids: Vec<CellId> = ev.cells.iter().filter(|(id, v)| id.0 == 0 && v.trim_start().starts_with('=')).map(|(id, _)| *id).collect();
        ids.sort();
        ids.into_iter()
            .filter_map(|id| {
                let lit = match ev.eval_cell(id) {
                    Val::Num(n) => Literal::Number(n, NumUnit::None),
                    Val::Date(d) => Literal::Date(d),
                    Val::Bool(b) => Literal::Bool(b),
                    Val::Str(s) => Literal::Text(s),
                    Val::Err(_) | Val::Empty => return None,
                };
                Some((format!("{}{}", index_to_col(id.2 as usize), id.1 + 1), lit))
            })
            .collect()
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
        assert_eq!(f("=SI(A1>0;;5)"), "");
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
        assert_eq!(shift_xlsx_formula("A1+$B$1+SUM(C1:C2,A$1)*LOG10(D:D)", 2, 1), "B3+$B$1+SUM(D3:D4,B$1)*LOG10(E:E)");
    }
}
