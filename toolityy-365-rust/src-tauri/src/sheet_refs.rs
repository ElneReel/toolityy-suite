//! Cell references inside formulas: finds and rewrites them without touching
//! the rest of the text, so that a formula the app does not understand still
//! survives. Works on the syntax of the files and on the French one alike.

use crate::calc_engine::{col_to_index, index_to_col, parse_cell_ref, sheet_prefix};
use serde::{Deserialize, Serialize};

pub const MAX_ROW: i64 = 1_048_576;
pub const MAX_COL: i64 = 16_384;
pub const REF_ERROR: &str = "#REF!";

/// One reference of a formula: `Feuil1!$A$1:B2`, `A:C`, `3:5`, or a name after
/// a sheet (`Feuil1!Total`).
pub struct Found<'a> {
    pub sheet: Option<String>,
    /// Last sheet of a reference running over several sheets.
    pub sheet_end: Option<String>,
    pub a: &'a str,
    pub b: Option<&'a str>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct Corner {
    row: Option<(i64, bool)>,
    col: Option<(i64, bool)>,
}

fn corner(s: &str) -> Option<Corner> {
    let (abs_c, rest) = match s.strip_prefix('$') { Some(r) => (true, r), None => (false, s) };
    let n = rest.bytes().take_while(|b| b.is_ascii_alphabetic()).count();
    let (letters, tail) = rest.split_at(n);
    let col = if letters.is_empty() { None } else { Some((col_to_index(letters).filter(|c| (*c as i64) < MAX_COL)? as i64 + 1, abs_c)) };
    let (abs_r, digits) = if letters.is_empty() {
        (abs_c, tail)
    } else {
        match tail.strip_prefix('$') { Some(r) => (true, r), None => (false, tail) }
    };
    if digits.is_empty() {
        return if col.is_some() && !tail.starts_with('$') { Some(Corner { row: None, col }) } else { None };
    }
    if !digits.bytes().all(|b| b.is_ascii_digit()) { return None; }
    let row = digits.parse::<i64>().ok().filter(|r| (1..=MAX_ROW).contains(r))?;
    Some(Corner { row: Some((row, abs_r)), col })
}

impl Corner {
    fn text(&self) -> String {
        let mut s = String::new();
        if let Some((c, abs)) = self.col {
            if abs { s.push('$'); }
            s.push_str(&index_to_col(c as usize - 1));
        }
        if let Some((r, abs)) = self.row {
            if abs { s.push('$'); }
            s.push_str(&r.to_string());
        }
        s
    }
}

fn token_len(s: &str) -> usize {
    s.char_indices().find(|(_, c)| !(c.is_alphanumeric() || matches!(c, '_' | '.' | '$' | '\\' | '?'))).map(|(i, _)| i).unwrap_or(s.len())
}

/// Length of a quoted text or name starting at the quote, closing quote included.
fn quoted_len(s: &str) -> usize {
    let q = s.as_bytes()[0];
    let b = s.as_bytes();
    let mut i = 1;
    while i < b.len() {
        if b[i] == q {
            if b.get(i + 1) == Some(&q) { i += 1 } else { return i + 1 }
        }
        i += 1;
    }
    b.len()
}

fn bracket_len(s: &str) -> usize {
    let mut depth = 0;
    let mut escaped = false;
    for (i, c) in s.char_indices() {
        if escaped { escaped = false; continue; }
        match c {
            '\'' => escaped = true,
            '[' => depth += 1,
            ']' => { depth -= 1; if depth == 0 { return i + 1; } }
            _ => {}
        }
    }
    s.len()
}

/// Calls `f` for each reference; the text it returns takes its place.
pub fn rewrite(text: &str, mut f: impl FnMut(&Found) -> Option<String>) -> String {
    let mut out = String::with_capacity(text.len() + 8);
    let mut i = 0;
    while i < text.len() {
        let rest = &text[i..];
        let ch = rest.chars().next().unwrap();
        let mut external = false;
        let mut sheet: Option<(String, Option<String>)> = None;
        let mut p = 0; // start of the reference proper, inside `rest`
        match ch {
            '"' => { let n = quoted_len(rest); out.push_str(&rest[..n]); i += n; continue; }
            '#' => {
                // An error value: #REF!, #DIV/0!...
                let n = rest[1..].find(|c: char| !(c.is_ascii_alphanumeric() || c == '/')).map(|x| x + 1).unwrap_or(rest.len());
                let n = if rest[n..].starts_with(['!', '?']) { n + 1 } else { n };
                out.push_str(&rest[..n]); i += n; continue;
            }
            '[' => {
                let n = bracket_len(rest);
                let m = token_len(&rest[n..]);
                if rest[n + m..].starts_with('!') { external = true; p = n + m + 1; } else { out.push_str(&rest[..n]); i += n; continue; }
            }
            '\'' => {
                let n = quoted_len(rest);
                if !rest[n..].starts_with('!') { out.push_str(&rest[..n]); i += n; continue; }
                let name = rest[1..n - 1].replace("''", "'");
                p = n + 1;
                if name.contains('[') { external = true; } else {
                    sheet = Some(match name.split_once(':') { Some((a, b)) => (a.into(), Some(b.into())), None => (name, None) });
                }
            }
            c if c.is_alphanumeric() || matches!(c, '_' | '$' | '\\') => {
                let n = token_len(rest);
                if rest[n..].starts_with('!') {
                    sheet = Some((rest[..n].to_string(), None));
                    p = n + 1;
                } else if rest[n..].starts_with(':') {
                    let m = token_len(&rest[n + 1..]);
                    if m > 0 && rest[n + 1 + m..].starts_with('!') && !corner(&rest[..n]).is_some_and(|c| c.row.is_some() && c.col.is_some()) {
                        sheet = Some((rest[..n].to_string(), Some(rest[n + 1..n + 1 + m].to_string())));
                        p = n + m + 2;
                    }
                }
            }
            c => { out.push(c); i += c.len_utf8(); continue; }
        }
        let body = &rest[p..];
        let n = if body.starts_with(REF_ERROR) { REF_ERROR.len() } else { token_len(body) };
        if n == 0 || (sheet.is_none() && !external && body[n..].starts_with('(')) || body[n..].starts_with('[') {
            let end = (p + n).max(ch.len_utf8());
            out.push_str(&rest[..end]);
            i += end;
            continue;
        }
        let a = &body[..n];
        let mut end = n;
        let mut b = None;
        if let Some(first) = corner(a) {
            if let Some(tail) = body[n..].strip_prefix(':') {
                let m = token_len(tail);
                let ok = !tail[m..].starts_with(['(', '!']) && corner(&tail[..m]).is_some_and(|c| c.row.is_some() == first.row.is_some() && c.col.is_some() == first.col.is_some());
                if ok { b = Some(&tail[..m]); end = n + 1 + m; }
            }
        }
        let is_ref = sheet.is_some() || b.is_some() || corner(a).is_some_and(|c| c.row.is_some() && c.col.is_some());
        let whole = &rest[..p + end];
        let new = if external || !is_ref { None } else {
            let (s, e) = match sheet { Some((s, e)) => (Some(s), e), None => (None, None) };
            f(&Found { sheet: s, sheet_end: e, a, b })
        };
        out.push_str(new.as_deref().unwrap_or(whole));
        i += p + end;
    }
    out
}

/// Moves the relative references, as when a formula is copied elsewhere.
pub fn offset(text: &str, d_row: i64, d_col: i64) -> String {
    rewrite(text, |r| {
        let go = |s: &str| {
            let mut c = corner(s)?;
            if let Some((v, false)) = &mut c.row { *v += d_row; if !(1..=MAX_ROW).contains(v) { return None; } }
            if let Some((v, false)) = &mut c.col { *v += d_col; if !(1..=MAX_COL).contains(v) { return None; } }
            Some(c.text())
        };
        corner(r.a)?;
        let prefix = r.sheet.as_deref().map(|s| prefix(s, r.sheet_end.as_deref())).unwrap_or_default();
        Some(match (go(r.a), r.b.map(go)) {
            (Some(a), None) => format!("{prefix}{a}"),
            (Some(a), Some(Some(b))) => format!("{prefix}{a}:{b}"),
            _ => REF_ERROR.into(),
        })
    })
}

fn prefix(name: &str, end: Option<&str>) -> String {
    match end {
        None => sheet_prefix(name),
        Some(e) => {
            let (a, b) = (sheet_prefix(name), sheet_prefix(e));
            if a.starts_with('\'') || b.starts_with('\'') { format!("'{}:{}'!", name.replace('\'', "''"), e.replace('\'', "''")) } else { format!("{name}:{e}!") }
        }
    }
}

/// Insertion or deletion of whole rows or columns of one sheet.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Shift {
    pub rows: bool,
    /// First inserted or deleted row or column, from 1.
    pub at: i64,
    pub n: i64,
    pub del: bool,
}

impl Shift {
    fn max(&self) -> i64 { if self.rows { MAX_ROW } else { MAX_COL } }

    /// New place of a row or column number; None when it is deleted.
    pub fn one(&self, v: i64) -> Option<i64> {
        if v < self.at { return Some(v); }
        if self.del {
            if v < self.at + self.n { None } else { Some(v - self.n) }
        } else {
            Some(v + self.n).filter(|x| *x <= self.max())
        }
    }

    pub fn span(&self, a: i64, b: i64) -> Option<(i64, i64)> {
        if !self.del {
            return Some((self.one(a)?, self.one(b).unwrap_or(self.max())));
        }
        let end = self.at + self.n;
        let a2 = if a < self.at { a } else if a < end { self.at } else { a - self.n };
        let b2 = if b < self.at { b } else if b < end { self.at - 1 } else { b - self.n };
        if a2 > b2 { None } else { Some((a2, b2)) }
    }

    /// True when the operation happens inside the span, not on either side of
    /// it nor over all of it.
    pub fn cuts(&self, a: i64, b: i64) -> bool {
        if self.del { self.at <= b && self.at + self.n > a && !(self.at <= a && self.at + self.n > b) } else { self.at > a && self.at <= b }
    }

    fn shift(&self, a: &str, b: Option<&str>) -> Option<String> {
        let mut x = corner(a)?;
        fn axis<'c>(s: &Shift, c: &'c mut Corner) -> Option<&'c mut (i64, bool)> { if s.rows { c.row.as_mut() } else { c.col.as_mut() } }
        let Some(b) = b else {
            let p = axis(self, &mut x)?;
            p.0 = self.one(p.0)?;
            return Some(x.text());
        };
        let mut y = corner(b)?;
        // Whole columns do not move when rows do.
        if let (Some(p), Some(q)) = (axis(self, &mut x), axis(self, &mut y)) {
            if p.0 > q.0 { std::mem::swap(&mut p.0, &mut q.0); }
            (p.0, q.0) = self.span(p.0, q.0)?;
        }
        Some(format!("{}:{}", x.text(), y.text()))
    }

    /// "A1" or "A1:B5" without a sheet. None when it is entirely deleted.
    pub fn area(&self, r: &str) -> Option<String> {
        match r.split_once(':') { Some((a, b)) => self.shift(a, Some(b)), None => self.shift(r, None) }
    }

    /// Several areas separated by spaces.
    pub fn areas(&self, r: &str) -> Option<String> {
        let v: Vec<String> = r.split_whitespace().filter_map(|x| self.area(x)).collect();
        if v.is_empty() { None } else { Some(v.join(" ")) }
    }

    /// `own` is the sheet holding the formula, `target` the changed one.
    pub fn formula(&self, text: &str, own: Option<&str>, target: &str) -> String {
        rewrite(text, |r| {
            let sheet = r.sheet.as_deref().or(own)?;
            if !same_sheet(sheet, target) || r.sheet_end.is_some() { return None; }
            corner(r.a)?;
            Some(match self.shift(r.a, r.b) {
                Some(t) => format!("{}{}", r.sheet.as_deref().map(sheet_prefix).unwrap_or_default(), t),
                None => REF_ERROR.into(),
            })
        })
    }
}

pub fn same_sheet(a: &str, b: &str) -> bool {
    a == b || a.to_lowercase() == b.to_lowercase()
}

/// Renames sheets (`Some`) or replaces what refers to a deleted one (`None`).
pub fn rename_sheets(text: &str, map: &[(String, Option<String>)]) -> String {
    if !text.contains('!') { return text.to_string(); }
    rewrite(text, |r| {
        let find = |n: &str| map.iter().find(|(old, _)| same_sheet(old, n)).map(|x| &x.1);
        let s = r.sheet.as_deref()?;
        let (x, y) = (find(s), r.sheet_end.as_deref().and_then(find));
        if x.is_none() && y.is_none() { return None; }
        let keep = |n: Option<&Option<String>>, old: &str| match n { Some(new) => new.clone(), None => Some(old.to_string()) };
        let (Some(a), Some(e)) = (keep(x, s), match r.sheet_end.as_deref() { Some(e) => keep(y, e).map(Some), None => Some(None) }) else {
            return Some(REF_ERROR.into());
        };
        let range = match r.b { Some(b) => format!("{}:{}", r.a, b), None => r.a.to_string() };
        Some(format!("{}{}", prefix(&a, e.as_deref()), range))
    })
}

/// True when a reference runs over several sheets.
pub fn has_3d(text: &str) -> bool {
    let mut found = false;
    if text.contains('!') && text.contains(':') {
        rewrite(text, |r| { found |= r.sheet_end.is_some(); None });
    }
    found
}

/// "B2:D9" -> first row, first column, last row, last column, from 1.
pub fn bounds(r: &str) -> Option<(i64, i64, i64, i64)> {
    let (a, b) = r.split_once(':').unwrap_or((r, r));
    let ((r1, c1), (r2, c2)) = (parse_cell_ref(a)?, parse_cell_ref(b)?);
    Some((r1.min(r2) as i64 + 1, c1.min(c2) as i64 + 1, r1.max(r2) as i64 + 1, c1.max(c2) as i64 + 1))
}

pub fn cell_name(row: i64, col: i64) -> String {
    format!("{}{}", index_to_col(col as usize - 1), row)
}

pub fn area_name(b: (i64, i64, i64, i64)) -> String {
    if b.0 == b.2 && b.1 == b.3 { cell_name(b.0, b.1) } else { format!("{}:{}", cell_name(b.0, b.1), cell_name(b.2, b.3)) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rows(at: i64, n: i64, del: bool) -> Shift { Shift { rows: true, at, n, del } }

    #[test]
    fn calc_refs_move_with_rows_and_columns() {
        let ins = rows(3, 2, false);
        let f = |s: &str| ins.formula(s, Some("Un"), "Un");
        assert_eq!(f("SUM(A1:A3)+$B$3*A2"), "SUM(A1:A5)+$B$5*A2");
        assert_eq!(f("SUM(A:A,3:4)&\"A3\"&LOG10(C9)"), "SUM(A:A,5:6)&\"A3\"&LOG10(C11)");
        assert_eq!(f("Deux!A3+Un!A3+'Un'!A3+[1]Un!A3+'[x.xlsx]Un'!A3"), "Deux!A3+Un!A5+Un!A5+[1]Un!A3+'[x.xlsx]Un'!A3");
        assert_eq!(f("T1[[#Totals],[A3]]+T1[A3]+{1,2}+1E5+TVA_3"), "T1[[#Totals],[A3]]+T1[A3]+{1,2}+1E5+TVA_3");
        assert_eq!(ins.formula("A3+Un!A3", Some("Deux"), "Un"), "A3+Un!A5");
        let del = rows(3, 2, true);
        assert_eq!(del.formula("A3+A5+SUM(A1:A4)+SUM(A3:A4)+SUM(A4:A9)", Some("Un"), "Un"), "#REF!+A3+SUM(A1:A2)+SUM(#REF!)+SUM(A3:A7)");
        let col = Shift { rows: false, at: 2, n: 1, del: false };
        assert_eq!(col.formula("SOMME(A1:C1;B:B)*1,5", Some("Un"), "Un"), "SOMME(A1:D1;C:C)*1,5");
        assert_eq!(del.areas("A1:B2 A3:A4 C9"), Some("A1:B2 C7".into()));
    }

    #[test]
    fn calc_refs_copy_and_sheet_names() {
        assert_eq!(offset("A1+$B$1+Deux!C$1&\"A1\"+#REF!", 1, 1), "B2+$B$1+Deux!D$1&\"A1\"+#REF!");
        assert_eq!(offset("A1", -1, 0), "#REF!");
        let map = [("Un".to_string(), Some("Mes ventes".to_string())), ("Deux".to_string(), None)];
        assert_eq!(rename_sheets("Un!A1:B2+Deux!A1+Trois!A1+Un!Total", &map), "'Mes ventes'!A1:B2+#REF!+Trois!A1+'Mes ventes'!Total");
        assert!(has_3d("SUM(Un:Trois!A1)") && !has_3d("SUM(Un!A1:B2)"));
    }
}
