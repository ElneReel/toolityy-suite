//! Saves an opened workbook from its original package: only the cells that
//! changed are rewritten, all the rest of the file stays as it was.

use crate::calc_engine::{self, BookResults, Literal, SheetInput};
use crate::ooxml_engine::{builtin_format, format_codes, pick_format, read_book, safe_sheet_names, SheetData};
use crate::sheet_refs::{self as refs, bounds, cell_name, Shift};
use crate::xlsx_extras::{self as extras, insert_in_styles};
use crate::xlsx_package::*;
use crate::xlsx_structure as structure;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// Rows or columns inserted or deleted since the file was opened.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Op {
    /// Part of the changed sheet; none for a sheet added in the app.
    pub part: Option<String>,
    #[serde(flatten)]
    pub shift: Shift,
}

pub struct Built { pub bytes: Vec<u8>, pub changed: bool, pub warnings: Vec<String> }

// ------------------------------------------------------- originals on disk --

fn originals() -> PathBuf { crate::store::get_appdata_root().join("classeurs-ouverts") }

fn original_path(dir: &Path, token: &str) -> Result<PathBuf, String> {
    if token.len() != 64 || !token.bytes().all(|b| b.is_ascii_hexdigit()) { return Err("Copie du classeur d’origine inconnue.".into()); }
    Ok(dir.join(format!("{token}.bin")))
}

/// Keeps the bytes of an opened file: the file itself may change or disappear
/// before the workbook is saved, and a draft may be restored days later.
pub fn keep_original(bytes: &[u8]) -> Result<String, String> { keep_in(&originals(), bytes) }

fn keep_in(dir: &Path, bytes: &[u8]) -> Result<String, String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("Copie de l’original impossible : {e}"))?;
    let token = hex::encode(Sha256::digest(bytes));
    let p = original_path(dir, &token)?;
    crate::store::write_atomic(&p, bytes)?;
    Ok(token)
}

pub fn load_original(token: &str) -> Result<Vec<u8>, String> {
    let bytes = std::fs::read(original_path(&originals(), token)?).map_err(|_| "ORIGINAL_ABSENT".to_string())?;
    if hex::encode(Sha256::digest(&bytes)) != token { return Err("ORIGINAL_ABSENT".into()); }
    Ok(bytes)
}

/// Forgets the copies unused for a month, except the one of the current draft.
pub fn forget_originals(keep: &str) {
    if let Ok(p) = original_path(&originals(), keep) { if let Ok(f) = std::fs::File::options().append(true).open(p) { let _ = f.set_modified(SystemTime::now()); } }
    let Ok(list) = std::fs::read_dir(originals()) else { return };
    for f in list.flatten() {
        let old = f.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|d| d > Duration::from_secs(30 * 86_400));
        if old && f.path().file_stem().and_then(|s| s.to_str()) != Some(keep) { let _ = std::fs::remove_file(f.path()); }
    }
}

// ------------------------------------------------------------------ styles --

pub struct Styles { pub xml: String, codes: Vec<String>, made: HashMap<(u32, String), u32> }

impl Styles {
    fn new(xml: String) -> Result<Self, String> { Ok(Self { codes: format_codes(&xml)?, xml, made: HashMap::new() }) }

    fn code(&self, s: u32) -> &str { self.codes.get(s as usize).map(String::as_str).unwrap_or("") }

    /// The same style with another number format.
    fn with_format(&mut self, s: u32, code: &str) -> u32 {
        if self.code(s) == code { return s; }
        if let Some(i) = self.made.get(&(s, code.to_string())) { return *i; }
        let id = self.format_id(code);
        let Some(holder) = elements(&self.xml, |n, d| n == "cellXfs" && d == 1).into_iter().next() else { return s };
        let inner = holder.inner(&self.xml);
        let list = elements(inner, |n, d| n == "xf" && d == 0);
        let copy = match list.get(s as usize).or_else(|| list.first()) {
            Some(e) => format!("{}{}", set_attr(&set_attr(e.tag.src, "numFmtId", &id.to_string()), "applyNumberFormat", "1"), &inner[e.tag.end..e.end]),
            None => format!("<xf numFmtId=\"{id}\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\" applyNumberFormat=\"1\"/>"),
        };
        let n = list.len() as u32;
        let tag = set_attr(holder.tag.src, "count", &(n + 1).to_string());
        let new = splice(&self.xml, vec![(holder.tag.start, holder.tag.end, tag), (holder.inner_end, holder.inner_end, copy)]);
        self.xml = new;
        self.codes.push(code.to_string());
        self.made.insert((s, code.to_string()), n);
        n
    }

    fn format_id(&mut self, code: &str) -> u32 {
        if code.is_empty() { return 0; }
        if let Some(i) = [1, 2, 3, 4, 9, 10, 11, 14, 20, 21, 22, 49].into_iter().find(|i| builtin_format(*i) == code) { return i; }
        let holder = elements(&self.xml, |n, d| n == "numFmts" && d == 1).into_iter().next();
        let own: Vec<(u32, String)> = holder.as_ref().map(|h| { let i = h.inner(&self.xml); named(i, "numFmt").iter().filter_map(|e| Some((e.attr("numFmtId")?.parse().ok()?, e.attr("formatCode")?))).collect() }).unwrap_or_default();
        if let Some(x) = own.iter().find(|x| x.1 == code) { return x.0; }
        let id = own.iter().map(|x| x.0).max().unwrap_or(0).max(163) + 1;
        let frag = format!("<numFmt numFmtId=\"{id}\" formatCode=\"{}\"/>", escape(code));
        self.xml = match holder {
            Some(h) => {
                let start = h.tag.start;
                let new = append_to(&self.xml, &h, &frag);
                let tag = tags(&new[start..]).next().unwrap();
                splice(&new, vec![(start, start + tag.end, set_attr(tag.src, "count", &(own.len() + 1).to_string()))])
            }
            None => insert_in_styles(&self.xml, "numFmts", &format!("<numFmts count=\"1\">{frag}</numFmts>")),
        };
        id
    }
}

const EMPTY_STYLES: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<styleSheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><fonts count=\"1\"><font><sz val=\"11\"/><name val=\"Calibri\"/></font></fonts><fills count=\"2\"><fill><patternFill patternType=\"none\"/></fill><fill><patternFill patternType=\"gray125\"/></fill></fills><borders count=\"1\"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count=\"1\"><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\"/></cellStyleXfs><cellXfs count=\"1\"><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\"/></cellXfs><cellStyles count=\"1\"><cellStyle name=\"Normal\" xfId=\"0\" builtinId=\"0\"/></cellStyles></styleSheet>";

// ------------------------------------------------------------------- cells --

pub const METADATA: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<metadata xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:xda=\"http://schemas.microsoft.com/office/spreadsheetml/2017/dynamicarray\"><metadataTypes count=\"1\"><metadataType name=\"XLDAPR\" minSupportedVersion=\"120000\" copy=\"1\" pasteAll=\"1\" pasteValues=\"1\" merge=\"1\" splitFirst=\"1\" rowColShift=\"1\" clearFormats=\"1\" clearComments=\"1\" assign=\"1\" coerce=\"1\" cellMeta=\"1\"/></metadataTypes><futureMetadata name=\"XLDAPR\" count=\"1\"><bk><extLst><ext uri=\"{bdbb8cdc-fa1e-496e-a857-3c3f30c029c3}\"><xda:dynamicArrayProperties fDynamic=\"1\" fCollapsed=\"0\"/></ext></extLst></bk></futureMetadata><cellMetadata count=\"1\"><bk><rc t=\"1\" v=\"0\"/></bk></cellMetadata></metadata>";
pub const METADATA_TYPE: &str = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheetMetadata+xml";

/// Number of the cell metadata that marks a formula able to fill its
/// neighbours. None: the older form of matrix formula is written instead.
fn dynamic_mark(pkg: &mut Package, book: &structure::Book) -> Result<Option<u32>, String> {
    if let Some(p) = pkg.rel_of(&book.part, "sheetMetadata")? {
        let xml = pkg.need(&p)?;
        let Some(t) = named(&xml, "metadataType").iter().position(|e| e.attr("name").as_deref() == Some("XLDAPR")) else { return Ok(None) };
        let Some(cm) = first(&xml, "cellMetadata") else { return Ok(None) };
        let inner = cm.inner(&xml);
        return Ok(named(inner, "bk").iter().position(|b| { let i = b.inner(inner); named(i, "rc").iter().any(|r| r.attr("t").as_deref() == Some(&(t + 1).to_string())) }).map(|i| i as u32 + 1));
    }
    if structure::root_namespace(&pkg.need(&book.part)?).contains("purl.oclc.org") { return Ok(None); }
    pkg.add_part("xl/metadata.xml", METADATA_TYPE, METADATA.into())?;
    pkg.add_rel(&book.part, "sheetMetadata", "xl/metadata.xml")?;
    Ok(Some(1))
}

/// (type attribute, value element) of a result.
fn value_xml(v: &Literal, date1904: bool) -> (&'static str, String) {
    match v {
        Literal::Number(n, _) => ("", format!("<v>{n}</v>")),
        Literal::Date(n) => ("", format!("<v>{}</v>", if date1904 { n - 1462.0 } else { *n })),
        Literal::Bool(b) => (" t=\"b\"", format!("<v>{}</v>", *b as u8)),
        Literal::Text(t) => (" t=\"str\"", format!("<v>{}</v>", escape(t))),
        Literal::Error(e) if calc_engine::is_file_error(e) => (" t=\"e\"", format!("<v>{e}</v>")),
        Literal::Error(_) => ("", String::new()),
    }
}

/// A formula cell of a file. `block` is the area it fills, `cm` its mark.
pub fn formula_xml(at: &str, style: u32, formula: &str, value: Option<&Literal>, block: Option<(u32, u32)>, cm: Option<u32>, date1904: bool) -> String {
    let (t, v) = value.map(|v| value_xml(v, date1904)).unwrap_or(("", String::new()));
    let s = if style == 0 { String::new() } else { format!(" s=\"{style}\"") };
    let (f, cm) = match (block, bounds(at)) {
        (Some((h, w)), Some(b)) => (format!(" t=\"array\" ref=\"{}\"", refs::area_name((b.0, b.1, b.0 + h as i64 - 1, b.1 + w as i64 - 1))), cm.map(|c| format!(" cm=\"{c}\"")).unwrap_or_default()),
        _ => (String::new(), String::new()),
    };
    format!("<c r=\"{at}\"{s}{t}{cm}><f{f}>{}</f>{v}</c>", escape(formula))
}

pub fn literal_xml(at: &str, style: u32, v: &Literal, date1904: bool) -> Result<String, String> {
    let s = if style == 0 { String::new() } else { format!(" s=\"{style}\"") };
    if let Literal::Text(t) = v {
        if t.encode_utf16().count() > 32_767 { return Err(format!("La cellule {at} dépasse 32 767 caractères, la limite d’Excel. Rien n’a été enregistré.")); }
        return Ok(format!("<c r=\"{at}\"{s} t=\"inlineStr\"><is><t xml:space=\"preserve\">{}</t></is></c>", escape(t)));
    }
    let (t, v) = value_xml(v, date1904);
    Ok(if v.is_empty() && s.is_empty() { String::new() } else { format!("<c r=\"{at}\"{s}{t}>{v}</c>") })
}

fn same_value(a: &Literal, b: &Literal) -> bool {
    match (a, b) {
        (Literal::Number(x, _) | Literal::Date(x), Literal::Number(y, _) | Literal::Date(y)) => x == y || (x - y).abs() <= 1e-12 * x.abs().max(y.abs()),
        (Literal::Bool(x), Literal::Bool(y)) => x == y,
        (Literal::Text(x), Literal::Text(y)) | (Literal::Error(x), Literal::Error(y)) => x == y,
        _ => false,
    }
}

/// Sheets as the calculation wants them.
pub fn inputs(sheets: &[SheetData]) -> Vec<SheetInput> {
    sheets.iter().map(|s| {
        let mut cells = s.cells.clone();
        for (k, (raw, v)) in &s.cached { if s.cells.get(k) == Some(raw) { cells.insert(format!("~{k}"), v.clone()); } }
        let list = |v: Vec<u32>| v.iter().map(u32::to_string).collect::<Vec<_>>().join(",");
        if !s.extras.hidden.is_empty() {
            cells.insert("^masque".into(), list(s.extras.hidden.clone()));
            if let Some(b) = s.extras.filter.as_ref().and_then(|f| bounds(&f.range)) {
                cells.insert("^filtre".into(), list(s.extras.hidden.iter().copied().filter(|r| (b.0 + 1..=b.2).contains(&(*r as i64))).collect()));
            }
        }
        SheetInput { name: s.name.clone(), cells }
    }).collect()
}

/// What to write in a cell.
enum Write { Clear, Style, Raw(String), Formula(String), Filled(Literal), Value(Literal), Constant(String) }

struct Patch<'a> {
    base: &'a SheetData,
    cur: &'a SheetData,
    sid: u32,
    before: &'a BookResults,
    after: &'a BookResults,
    date1904: bool,
}

/// Raw contents and formats that are not what they were.
fn changed_keys(base: &SheetData, cur: &SheetData) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    let get = |s: &SheetData, k: &str| s.cells.get(k).filter(|v| !v.is_empty()).cloned();
    for k in base.cells.keys().chain(cur.cells.keys()) { if get(base, k) != get(cur, k) { out.insert(k.clone()); } }
    for k in base.formats.keys().chain(cur.formats.keys()) {
        let gone = get(cur, k).is_none() && (base.formats.contains_key(k) || get(base, k).is_some());
        if !gone && base.formats.get(k) != cur.formats.get(k) { out.insert(k.clone()); }
    }
    out
}

impl Patch<'_> {
    fn plan(&self) -> BTreeMap<(i64, i64), Write> {
        let mut out: BTreeMap<(i64, i64), Write> = BTreeMap::new();
        let place = |k: &str| bounds(k).map(|b| (b.0, b.1));
        let id = |p: (i64, i64)| (self.sid, p.0 as u32 - 1, p.1 as u32 - 1);
        let changed = changed_keys(self.base, self.cur);
        for k in &changed {
            let Some(p) = place(k) else { continue };
            let raw = self.cur.cells.get(k).cloned().unwrap_or_default();
            out.insert(p, if raw.is_empty() { if self.cur.formats.get(k) != self.base.formats.get(k) && self.cur.formats.contains_key(k) { Write::Style } else { Write::Clear } }
                else if raw.trim_start().starts_with('=') { Write::Formula(raw) } else { Write::Raw(raw) });
        }
        // A block of cells calculated together cannot be changed in part: it
        // keeps its values and loses its formula.
        for area in &self.base.locked {
            let Some(b) = bounds(area) else { continue };
            let master = (b.0, b.1);
            if !out.contains_key(&master) && out.keys().any(|p| (b.0..=b.2).contains(&p.0) && (b.1..=b.3).contains(&p.1)) {
                if let Some((_, v)) = self.base.cached.get(&cell_name(master.0, master.1)) { out.insert(master, Write::Constant(v.clone())); }
            }
        }
        for (cell, now) in self.after.formulas.iter().filter(|x| x.0 .0 == self.sid) {
            let p = (cell.1 as i64 + 1, cell.2 as i64 + 1);
            let k = cell_name(p.0, p.1);
            if out.contains_key(&p) || self.cur.cached.contains_key(&k) { continue; }
            let Some(old) = self.before.formulas.get(cell) else { continue };
            if old.block != now.block { if let Some(raw) = self.cur.cells.get(&k) { out.insert(p, Write::Formula(raw.clone())); } }
            else if !same_value(&old.value, &now.value) { out.insert(p, Write::Value(clone(&now.value))); }
        }
        for (cell, v) in self.after.filled.iter().filter(|x| x.0 .0 == self.sid) {
            let p = (cell.1 as i64 + 1, cell.2 as i64 + 1);
            if !matches!(out.get(&p), None | Some(Write::Clear)) { continue; }
            if !self.before.filled.get(cell).is_some_and(|o| same_value(o, v)) || out.contains_key(&p) { out.insert(p, Write::Filled(clone(v))); }
        }
        for cell in self.before.filled.keys().filter(|c| c.0 == self.sid && !self.after.filled.contains_key(*c)) {
            let p = (cell.1 as i64 + 1, cell.2 as i64 + 1);
            debug_assert_eq!(id(p), *cell);
            out.entry(p).or_insert(Write::Clear);
        }
        out
    }

    /// Applies the changes to the text of the sheet.
    fn apply(&self, xml: String, plan: BTreeMap<(i64, i64), Write>, styles: &mut Styles, mark: Option<u32>, warnings: &mut Vec<String>) -> Result<String, String> {
        let hidden: HashSet<u32> = self.cur.extras.hidden.iter().copied().collect();
        let was: HashSet<u32> = self.base.extras.hidden.iter().copied().collect();
        let flips: BTreeSet<i64> = hidden.symmetric_difference(&was).map(|r| *r as i64).collect();
        if plan.is_empty() && flips.is_empty() { return Ok(xml); }
        let mut xml = structure::normalise(xml);
        // The first cell of a shared formula holds the text for the others.
        let mut masters = HashSet::new();
        let mut at = (0, 0);
        for e in elements(&xml, |n, d| (n == "c" && d == 3) || (n == "f" && d == 4)) {
            if e.tag.name == "c" { at = e.attr("r").as_deref().and_then(bounds).map(|b| (b.0, b.1)).unwrap_or((0, 0)); }
            else if e.attr("t").as_deref() == Some("shared") && !e.inner(&xml).is_empty() && plan.contains_key(&at) { masters.extend(e.attr("si")); }
        }
        if !masters.is_empty() { xml = structure::unshare(&xml, Some(&masters)); }

        let p = root_prefix(&xml);
        let list = elements(&xml, |n, d| (n == "row" && d == 2) || (n == "c" && d == 3));
        let mut rows: BTreeMap<i64, (usize, BTreeMap<i64, usize>)> = BTreeMap::new();
        let mut cur = 0;
        for (i, e) in list.iter().enumerate() {
            let r = e.attr("r").unwrap_or_default();
            if e.tag.name == "row" { cur = r.parse().unwrap_or(0); rows.entry(cur).or_insert((i, BTreeMap::new())); }
            else if let (Some(b), Some(row)) = (bounds(&r), rows.get_mut(&cur)) { row.1.insert(b.1, i); }
        }
        let cols: Vec<(i64, i64, u32)> = elements(&xml, |n, d| n == "col" && d == 2).iter().filter_map(|e| Some((e.attr("min")?.parse().ok()?, e.attr("max")?.parse().ok()?, e.attr("style")?.parse().ok()?))).collect();
        let col_style = |c: i64| cols.iter().find(|x| (x.0..=x.1).contains(&c)).map(|x| x.2).unwrap_or(0);

        let mut by_row: BTreeMap<i64, Vec<(i64, Write)>> = BTreeMap::new();
        for ((r, c), w) in plan { by_row.entry(r).or_default().push((c, w)); }
        for r in &flips { by_row.entry(*r).or_default(); }
        let mut edits: Vec<(usize, usize, String)> = Vec::new();
        let mut added = String::new();
        let holder = elements(&xml, |n, d| n == "sheetData" && d == 1).into_iter().next().ok_or("Classeur illisible : une feuille n’a pas de cellules.")?;
        for (r, cells) in by_row {
            let row = rows.get(&r);
            let row_style = row.and_then(|x| { let e = &list[x.0]; if e.attr("customFormat").is_some() { e.attr("s")?.parse().ok() } else { None } });
            let mut fresh = String::new();
            let mut wrote = false;
            for (c, w) in cells {
                let old = row.and_then(|x| x.1.get(&c)).map(|i| &list[*i]);
                let style = old.map(|e| e.attr("s").and_then(|v| v.parse().ok()).unwrap_or(0)).or(row_style).unwrap_or_else(|| col_style(c));
                let new = with_prefix(&self.cell(r, c, style, w, old.map(|e| (e, xml.as_str())), styles, mark, warnings)?, &p);
                match old {
                    Some(e) => edits.push((e.tag.start, e.end, new)),
                    None if new.is_empty() => {}
                    None => {
                        wrote = true;
                        // Before the next existing cell of the row, if any.
                        match row.and_then(|x| x.1.range(c..).next()).map(|x| list[*x.1].tag.start) { Some(at) => edits.push((at, at, new)), None => fresh.push_str(&new) }
                    }
                }
            }
            let hide = hidden.contains(&(r as u32));
            match row {
                Some((i, _)) => {
                    let e = &list[*i];
                    let mut tag = e.tag.src.to_string();
                    if wrote { tag = del_attr(&tag, "spans"); }
                    if flips.contains(&r) { tag = if hide { set_attr(&tag, "hidden", "1") } else { del_attr(&tag, "hidden") }; }
                    if e.tag.kind == Kind::Empty {
                        if !fresh.is_empty() { tag = format!("{}>{fresh}</{p}row>", tag[..tag.len() - 2].trim_end()); }
                        if tag != e.tag.src { edits.push((e.tag.start, e.end, tag)); }
                    } else {
                        if tag != e.tag.src { edits.push((e.tag.start, e.tag.end, tag)); }
                        if !fresh.is_empty() { edits.push((e.inner_end, e.inner_end, fresh)); }
                    }
                }
                None if fresh.is_empty() && !hide => {}
                None => {
                    let text = format!("<{p}row r=\"{r}\"{}>{fresh}</{p}row>", if hide { " hidden=\"1\"" } else { "" });
                    match rows.range(r..).next() { Some((_, x)) => { let at = list[x.0].tag.start; edits.push((at, at, text)); } None => added.push_str(&text) }
                }
            }
        }
        if !added.is_empty() {
            if holder.tag.kind == Kind::Empty { edits.push((holder.tag.start, holder.end, format!("<{p}sheetData>{added}</{p}sheetData>"))); } else { edits.push((holder.inner_end, holder.inner_end, added)); }
        }
        // Insertions at the same place keep their order: the sort is stable.
        let mut xml = splice(&xml, edits);
        let used = self.cur.cells.keys().chain(self.base.cells.keys()).filter_map(|k| bounds(k)).fold(None, |m: Option<(i64, i64, i64, i64)>, b| Some(m.map_or(b, |m| (m.0.min(b.0), m.1.min(b.1), m.2.max(b.2), m.3.max(b.3)))));
        if let (Some(d), Some(u)) = (elements(&xml, |n, d| n == "dimension" && d == 1).into_iter().next(), used) {
            let b = d.attr("ref").as_deref().and_then(bounds).unwrap_or(u);
            let tag = set_attr(d.tag.src, "ref", &refs::area_name((b.0.min(u.0), b.1.min(u.1), b.2.max(u.2), b.3.max(u.3))));
            xml = splice(&xml, vec![(d.tag.start, d.tag.end, tag)]);
        }
        Ok(xml)
    }

    #[allow(clippy::too_many_arguments)]
    fn cell(&self, r: i64, c: i64, style: u32, w: Write, old: Option<(&Elem, &str)>, styles: &mut Styles, mark: Option<u32>, warnings: &mut Vec<String>) -> Result<String, String> {
        let at = cell_name(r, c);
        let kept = match (self.cur.formats.get(&at), self.base.formats.get(&at)) { (a, b) if a != b => a.cloned().unwrap_or_default(), _ => styles.code(style).to_string() };
        let named = |s: u32| if s == 0 { String::new() } else { format!("<c r=\"{at}\" s=\"{s}\"/>") };
        Ok(match w {
            Write::Clear => named(style),
            Write::Style => named(styles.with_format(style, &kept)),
            Write::Constant(raw) => literal_xml(&at, style, &calc_engine::classify_literal(&raw), self.date1904)?,
            Write::Filled(v) => {
                let code = pick_format(&kept, &v, "").to_string();
                let s = styles.with_format(style, &code);
                let (t, x) = value_xml(&v, self.date1904);
                format!("<c r=\"{at}\"{}{t}>{x}</c>", if s == 0 { String::new() } else { format!(" s=\"{s}\"") })
            }
            // Same formula, other result.
            Write::Value(v) => {
                let Some((e, xml)) = old else { return Ok(String::new()) };
                let inner = e.inner(xml);
                let f = first(inner, "f").map(|f| &inner[f.tag.start..f.end]).unwrap_or("");
                let (t, x) = value_xml(&v, self.date1904);
                let tag = del_attr(&del_attr(e.tag.src, "t"), "vm");
                // The formula already has the prefix of the file: only the
                // value goes through the caller.
                let p = root_prefix(xml);
                let tag = tag.replacen(&format!("<{p}c"), &format!("<{p}c{t}"), 1);
                return Ok(format!("{tag}{f}{}</{p}c>", with_prefix(&x, &p)));
            }
            Write::Raw(raw) => {
                let lit = calc_engine::classify_literal(&raw);
                let s = styles.with_format(style, pick_format(&kept, &lit, &raw));
                literal_xml(&at, s, &lit, self.date1904)?
            }
            Write::Formula(raw) => {
                let expr = raw.trim_start().trim_start_matches('=');
                let Some(f) = calc_engine::formula_to_xlsx(expr) else {
                    warnings.push(format!("la formule de {} ({}) n’est pas correcte : elle sera enregistrée comme un texte", at, self.cur.name));
                    return literal_xml(&at, style, &Literal::Text(raw), self.date1904);
                };
                let out = self.after.formulas.get(&(self.sid, r as u32 - 1, c as u32 - 1));
                let known = self.cur.cached.get(&at).filter(|k| k.0 == raw).map(|k| calc_engine::classify_literal(&k.1));
                let value = known.as_ref().or(out.map(|o| &o.value));
                let code = match value { Some(v @ Literal::Date(_)) => pick_format(&kept, v, "").to_string(), _ => kept };
                let s = styles.with_format(style, &code);
                formula_xml(&at, s, &f, value, out.and_then(|o| o.block), mark, self.date1904)
            }
        })
    }
}

fn clone(v: &Literal) -> Literal {
    match v { Literal::Number(n, u) => Literal::Number(*n, *u), Literal::Date(d) => Literal::Date(*d), Literal::Bool(b) => Literal::Bool(*b), Literal::Text(t) => Literal::Text(t.clone()), Literal::Error(e) => Literal::Error(e.clone()) }
}

/// Column titles of the structured tables are written twice in a file: Excel
/// refuses it when they differ.
fn sync_tables(pkg: &mut Package, part: &str, changed: &BTreeSet<String>, text: &dyn Fn(i64, i64) -> String) -> Result<Vec<(i64, i64, String)>, String> {
    let mut titles = Vec::new();
    for r in pkg.rels(part)?.into_iter().filter(|r| r.kind == "table" && !r.external) {
        let Some(xml) = pkg.text(&r.target)? else { continue };
        let Some(t) = first(&xml, "table") else { continue };
        let Some(b) = t.attr("ref").as_deref().and_then(bounds) else { continue };
        if t.attr("headerRowCount").as_deref() == Some("0") { continue; }
        let table = t.attr("displayName").unwrap_or_default();
        let cols = named(&xml, "tableColumn");
        let mut names: Vec<String> = cols.iter().map(|c| c.attr("name").unwrap_or_default()).collect();
        let mut edits = Vec::new();
        for (i, c) in cols.iter().enumerate() {
            let at = (b.0, b.1 + i as i64);
            let k = cell_name(at.0, at.1);
            if !changed.contains(&k) { continue; }
            let new = text(at.0, at.1);
            if new.trim().is_empty() || names.iter().enumerate().any(|(j, n)| j != i && n.to_lowercase() == new.to_lowercase()) {
                return Err(format!("La cellule {k} est le titre d’une colonne du tableau « {table} » : elle doit contenir un texte, différent des autres titres."));
            }
            let old = names[i].clone();
            if old == new { titles.push((at.0, at.1, new)); continue; }
            let used = format!("[{old}]");
            for n in pkg.list().into_iter().filter(|n| n.starts_with("xl/") && n.ends_with(".xml") && !n.contains("/_rels/") && *n != r.target && !n.ends_with("sharedStrings.xml")) {
                if pkg.read(&n)?.is_some_and(|x| String::from_utf8_lossy(&x).contains(&escape(&used))) {
                    return Err(format!("Le titre « {old} » (cellule {k}) sert dans des formules : renommez-le dans Excel."));
                }
            }
            edits.push((c.tag.start, c.tag.end, set_attr(c.tag.src, "name", &new)));
            names[i] = new.clone();
            titles.push((at.0, at.1, new));
        }
        let new = splice(&xml, edits);
        pkg.update(&r.target, &xml, new);
    }
    Ok(titles)
}

// -------------------------------------------------------------------- build --

/// The original package with the changes made in the app.
pub fn build(original: Vec<u8>, sheets: &[SheetData], ops: &[Op]) -> Result<Built, String> {
    let mut pkg = Package::open(original.clone())?;
    let mut warnings = Vec::new();
    let signed = structure::is_signed(&mut pkg);
    let mut book = structure::load_book(&mut pkg)?;
    for s in sheets {
        if let Some(p) = &s.origin {
            if !book.sheets.iter().any(|b| b.part == *p) { return Err("Ce classeur ne correspond pas à son fichier d’origine.".into()); }
            extras::remove(&mut pkg, p, &s.extras.removed)?;
        }
    }
    for op in ops {
        // Sheets deleted later on are changed all the same: others refer to them.
        if let Some(i) = op.part.as_ref().and_then(|p| book.sheets.iter().position(|b| b.part == *p)) { structure::shift(&mut pkg, &book, i, &op.shift)?; }
    }
    // The names already in the file are kept even when Excel would not accept
    // them for a new sheet.
    let safe = safe_sheet_names(sheets);
    let wanted: Vec<(Option<String>, String)> = sheets.iter().zip(safe).map(|(s, n)| {
        let kept = s.origin.as_ref().and_then(|p| book.sheets.iter().find(|b| b.part == *p)).is_some_and(|b| b.name == s.name);
        (s.origin.clone(), if kept { s.name.clone() } else { n })
    }).collect();
    let parts = structure::set_sheets(&mut pkg, &book, &wanted)?;
    book = structure::load_book(&mut pkg)?;

    let (all, names) = read_book(&mut pkg, &book)?;
    let base: Vec<SheetData> = parts.iter().map(|p| all.iter().find(|s| s.origin.as_deref() == Some(p)).cloned().ok_or_else(|| "Classeur illisible : une feuille a disparu.".to_string())).collect::<Result<_, _>>()?;
    // The page may still hold the name as typed.
    let cur: Vec<SheetData> = sheets.iter().zip(&wanted).map(|(s, w)| SheetData { name: w.1.clone(), ..s.clone() }).collect();
    let changed: Vec<BTreeSet<String>> = base.iter().zip(&cur).map(|(b, c)| changed_keys(b, c)).collect();
    let any_cell = changed.iter().any(|c| !c.is_empty()) || pkg.is_changed() || base.iter().zip(&cur).any(|(b, c)| b.extras.hidden != c.extras.hidden);

    let mut results = (BookResults::default(), BookResults::default());
    let mut styles = Styles::new(pkg.text(&book.styles)?.unwrap_or_else(|| EMPTY_STYLES.into()))?;
    let styles_before = styles.xml.clone();
    if any_cell {
        results = (calc_engine::evaluate_book(inputs(&base), names.clone()), calc_engine::evaluate_book(inputs(&cur), names.clone()));
        let mut mark = None;
        for i in 0..cur.len() {
            let patch = Patch { base: &base[i], cur: &cur[i], sid: i as u32, before: &results.0, after: &results.1, date1904: book.date1904 };
            let mut plan = patch.plan();
            let shown = |r: i64, c: i64| shown_text(value_at(&cur[i], i, &results.1, r, c));
            for (r, c, t) in sync_tables(&mut pkg, &parts[i], &changed[i], &shown)? { plan.insert((r, c), Write::Constant(calc_engine::text_to_raw(&t))); }
            for p in pkg.rels(&parts[i])?.into_iter().filter(|r| r.kind == "pivotTable").map(|r| r.target).collect::<Vec<_>>() {
                let area = pkg.text(&p)?.and_then(|x| first(&x, "location").and_then(|e| e.attr("ref"))).as_deref().and_then(bounds);
                if area.is_some_and(|b| plan.keys().any(|k| (b.0..=b.2).contains(&k.0) && (b.1..=b.3).contains(&k.1))) {
                    warnings.push(format!("des cellules d’un tableau croisé dynamique de « {} » ont été modifiées : Excel les effacera à la prochaine actualisation", cur[i].name));
                }
            }
            if mark.is_none() && plan.iter().any(|(k, w)| matches!(w, Write::Formula(_)) && results.1.formulas.get(&(i as u32, k.0 as u32 - 1, k.1 as u32 - 1)).is_some_and(|o| o.block.is_some())) {
                mark = dynamic_mark(&mut pkg, &book)?;
            }
            let old = pkg.need(&parts[i])?;
            let mut new = patch.apply(old.clone(), plan, &mut styles, mark, &mut warnings)?;
            if sheets[i].origin.is_none() { new = set_widths(&new, &cur[i]); }
            pkg.update(&parts[i], &old, new);
        }
        if cur.iter().any(|s| s.cells.values().any(|v| v.trim_start().starts_with('='))) || base.iter().any(|s| s.cells.values().any(|v| v.trim_start().starts_with('='))) {
            structure::request_calculation(&mut pkg, &book)?;
        }
    }

    if !any_cell && cur.iter().any(|s| s.extras.charts.iter().any(|c| c.src.is_none())) { results.1 = calc_engine::evaluate_book(inputs(&cur), names); }
    for i in 0..cur.len() {
        let (b, c) = (&base[i].extras, &cur[i].extras);
        let old = pkg.need(&parts[i])?;
        let mut xml = old.clone();
        let rules: Vec<_> = c.rules.iter().filter(|r| r.src.is_none()).collect();
        if !rules.is_empty() { xml = extras::add_rules(&xml, &mut styles.xml, &rules)?; }
        let lists: Vec<_> = c.lists.iter().filter(|r| r.src.is_none()).collect();
        if !lists.is_empty() { xml = extras::add_lists(&xml, &lists)?; }
        if b.filter != c.filter {
            xml = extras::set_filter(&xml, c.filter.as_ref());
            filter_name(&mut pkg, &book, &parts[i], c.filter.as_ref())?;
        }
        if b.freeze != c.freeze { xml = extras::set_freeze(&xml, c.freeze); }
        pkg.update(&parts[i], &old, xml);
        for ch in c.charts.iter().filter(|c| c.src.is_none()) {
            let values = |s: &str, r: i64, k: i64| { let j = cur.iter().position(|x| refs::same_sheet(&x.name, s))?; value_at(&cur[j], j, &results.1, r, k) };
            extras::add_chart(&mut pkg, &parts[i], ch, &values)?;
        }
    }
    let pivots: Vec<(String, extras::Pivot)> = cur.iter().filter_map(|s| Some((s.name.clone(), s.extras.pivot.clone()?))).collect();
    extras::write_pivots(&mut pkg, &book, &pivots)?;
    if styles.xml != styles_before {
        if pkg.has(&book.styles) { pkg.set(&book.styles, styles.xml); } else {
            pkg.add_part("xl/styles.xml", "application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml", styles.xml)?;
            pkg.add_rel(&book.part, "styles", "xl/styles.xml")?;
        }
    }
    if !pkg.is_changed() { return Ok(Built { bytes: original, changed: false, warnings }); }
    if signed {
        structure::remove_signatures(&mut pkg)?;
        warnings.insert(0, "la signature numérique du fichier sera retirée, car elle ne vaut que pour le contenu d’origine".into());
    }
    let bytes = pkg.save()?;
    // Nothing is written on the disk unless the result can be read again.
    let mut check = Package::open(bytes.clone())?;
    let b = structure::load_book(&mut check)?;
    let (back, _) = read_book(&mut check, &b).map_err(|e| format!("Le fichier préparé est incorrect, rien n’a été enregistré : {e}"))?;
    if back.len() != cur.len() { return Err("Le fichier préparé est incomplet, rien n’a été enregistré.".into()); }
    warnings.dedup();
    Ok(Built { bytes, changed: true, warnings })
}

/// Content of a cell once calculated.
fn value_at(s: &SheetData, i: usize, r: &BookResults, row: i64, col: i64) -> Option<Literal> {
    let id = (i as u32, row as u32 - 1, col as u32 - 1);
    if let Some(o) = r.formulas.get(&id) { return Some(clone(&o.value)); }
    if let Some(v) = r.filled.get(&id) { return Some(clone(v)); }
    s.cells.get(&cell_name(row, col)).filter(|v| !v.is_empty()).map(|v| calc_engine::classify_literal(v))
}

fn shown_text(v: Option<Literal>) -> String {
    match v {
        None => String::new(),
        Some(Literal::Number(n, _)) => n.to_string().replace('.', ","),
        Some(Literal::Date(d)) => calc_engine::format_serial_date(d),
        Some(Literal::Bool(b)) => if b { "VRAI".into() } else { "FAUX".into() },
        Some(Literal::Text(t) | Literal::Error(t)) => t,
    }
}

/// Excel repeats the area of a filter in a hidden name.
fn filter_name(pkg: &mut Package, book: &structure::Book, part: &str, f: Option<&extras::Filter>) -> Result<(), String> {
    let Some(i) = book.sheets.iter().position(|s| s.part == part) else { return Ok(()) };
    let xml = pkg.need(&book.part)?;
    let edits = named(&xml, "definedName").iter().filter(|e| e.attr("name").as_deref() == Some("_xlnm._FilterDatabase") && e.attr("localSheetId").and_then(|v| v.parse().ok()) == Some(i)).map(|e| {
        match f.and_then(|f| bounds(&f.range)) {
            Some(b) => { let abs = |r: i64, c: i64| format!("${}${}", calc_engine::index_to_col(c as usize - 1), r); (e.tag.end, e.inner_end, escape(&format!("{}{}:{}", calc_engine::sheet_prefix(&book.sheets[i].name), abs(b.0, b.1), abs(b.2, b.3)))) }
            None => (e.tag.start, e.end, String::new()),
        }
    }).collect();
    let mut new = splice(&xml, edits);
    if let Some(d) = first(&new, "definedNames") { if named(&new, "definedName").is_empty() { new = splice(&new, vec![(d.tag.start, d.end, String::new())]); } }
    pkg.update(&book.part, &xml, new);
    Ok(())
}

/// A date is wider than the default column.
fn set_widths(xml: &str, s: &SheetData) -> String {
    let mut w: BTreeMap<u32, f64> = BTreeMap::new();
    for (k, v) in &s.cells { if let (Some(b), Literal::Date(_)) = (bounds(k), calc_engine::classify_literal(v)) { w.insert(b.1 as u32, 12.0); } }
    for (a, b, x) in &s.widths { for c in *a..=(*b).min(*a + 200) { w.insert(c, *x); } }
    let cols: String = w.iter().filter(|(c, x)| (1..=16_384).contains(*c) && x.is_finite()).map(|(c, x)| format!("<col min=\"{c}\" max=\"{c}\" width=\"{}\" customWidth=\"1\"/>", x.clamp(0.0, 255.0))).collect();
    if cols.is_empty() || !elements(xml, |n, d| n == "cols" && d == 1).is_empty() { xml.to_string() } else { extras::insert_in_sheet(xml, "cols", &format!("<cols>{cols}</cols>")) }
}

// ----------------------------------------------------------------- commands --

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct SaveBook {
    pub sheets: Vec<SheetData>,
    pub source: Option<String>,
    pub ops: Vec<Op>,
    /// Defined names, moved along with the cells for the calculations.
    pub names: HashMap<String, String>,
}

fn prepare(book: &SaveBook) -> Result<Built, String> {
    match &book.source {
        Some(t) => build(load_original(t)?, &book.sheets, &book.ops),
        None => {
            // A new workbook is written in full, then completed like any other.
            let fresh = crate::ooxml_engine::new_workbook(&book.sheets)?;
            let mut pkg = Package::open(fresh.clone())?;
            let b = structure::load_book(&mut pkg)?;
            let sheets: Vec<SheetData> = book.sheets.iter().zip(&b.sheets).map(|(s, x)| {
                let mut s = SheetData { origin: Some(x.part.clone()), name: x.name.clone(), ..s.clone() };
                s.extras.removed = Default::default();
                for r in &mut s.extras.rules { r.src = None; }
                for r in &mut s.extras.lists { r.src = None; }
                s.extras.lists.retain(|l| !l.source.is_empty());
                s.extras.charts.retain_mut(|c| { c.src = None; c.kind != "other" && !c.series.is_empty() });
                s
            }).collect();
            if sheets.iter().all(|s| s.extras == Default::default()) || sheets.is_empty() { return Ok(Built { bytes: fresh, changed: true, warnings: Vec::new() }); }
            // The cells are already written: only the rest is compared.
            let (back, _) = read_book(&mut pkg, &b)?;
            let sheets: Vec<SheetData> = sheets.into_iter().zip(back).map(|(s, r)| SheetData { cells: r.cells, formats: r.formats, cached: r.cached, locked: r.locked, ..s }).collect();
            build(fresh, &sheets, &[])
        }
    }
}

/// What a save would do, without writing anything.
pub fn check(book: &SaveBook) -> Result<Vec<String>, String> { prepare(book).map(|b| b.warnings) }

pub fn save(path: &str, book: &SaveBook) -> Result<u64, String> {
    let built = prepare(book)?;
    let mut pkg = Package::open(built.bytes.clone())?;
    let wb = structure::load_book(&mut pkg)?.part;
    let macros = pkg.content_types()?.iter().any(|(n, t)| n.eq_ignore_ascii_case(&wb) && t.contains("macroEnabled"));
    let ext = Path::new(path).extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    if macros != (ext == "xlsm") {
        return Err(if macros { "ce classeur contient des macros : enregistrez-le avec l’extension .xlsm.".into() } else { "ce classeur ne contient pas de macros : enregistrez-le avec l’extension .xlsx.".to_string() });
    }
    crate::store::write_atomic(Path::new(path), &built.bytes)?;
    Ok(built.bytes.len() as u64)
}

/// Structural change asked by the user.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Edit {
    Shift { sheet: usize, #[serde(flatten)] shift: Shift },
    Rename { sheet: usize, name: String },
    Delete { sheet: usize },
}

/// Applies a structural change to the sheets of the page. It is first tried on
/// the original file: what cannot be saved is refused at once.
pub fn edit(mut book: SaveBook, change: Edit) -> Result<SaveBook, String> {
    let of = |i: usize, b: &SaveBook| b.sheets.get(i).map(|s| (s.name.clone(), s.origin.clone())).ok_or_else(|| "Feuille inconnue.".to_string());
    match &change {
        Edit::Shift { sheet, shift } => {
            let (target, part) = of(*sheet, &book)?;
            if shift.n < 1 || shift.at < 1 { return Err("Lignes ou colonnes incorrectes.".into()); }
            for (i, s) in book.sheets.iter_mut().enumerate() {
                let own = s.name.clone();
                let fix = |v: &str| match v.trim_start().strip_prefix('=') { Some(f) => format!("={}", shift.formula(f, Some(&own), &target)), None => v.to_string() };
                let mine = i == *sheet;
                if mine {
                    for a in &s.locked { if let Some(b) = bounds(a) { let (x, y) = if shift.rows { (b.0, b.2) } else { (b.1, b.3) }; if shift.cuts(x, y) { return Err("Un calcul matriciel occupe cet endroit : il ne peut pas être coupé en deux.".into()); } } }
                    if !shift.del && s.cells.keys().filter_map(|k| bounds(k)).any(|b| if shift.rows { b.0 + shift.n > refs::MAX_ROW && b.0 >= shift.at } else { b.1 + shift.n > refs::MAX_COL && b.1 >= shift.at }) { return Err("Impossible d’insérer ici : la feuille est remplie jusqu’au bout.".into()); }
                }
                let key = |k: &String| if mine { shift.area(k) } else { Some(k.clone()) };
                s.cells = s.cells.iter().filter_map(|(k, v)| Some((key(k)?, fix(v)))).collect();
                s.formats = s.formats.iter().filter_map(|(k, v)| Some((key(k)?, v.clone()))).collect();
                s.cached = s.cached.iter().filter_map(|(k, (raw, v))| Some((key(k)?, (fix(raw), v.clone())))).collect();
                if mine {
                    s.locked = s.locked.iter().filter_map(|a| shift.area(a)).collect();
                    s.merges = s.merges.iter().filter_map(|a| shift.area(a)).filter(|a| bounds(a).is_some_and(|b| b.0 != b.2 || b.1 != b.3)).collect();
                    if !shift.rows { s.widths = s.widths.iter().filter_map(|(a, b, w)| { let x = shift.span(*a as i64, *b as i64)?; Some((x.0 as u32, x.1 as u32, *w)) }).collect(); }
                }
                s.extras.shift(shift, &own, &target);
            }
            for v in book.names.values_mut() { if v.contains('!') { *v = shift.formula(v, None, &target); } }
            book.ops.push(Op { part, shift: shift.clone() });
        }
        Edit::Rename { .. } | Edit::Delete { .. } => {
            let (sheet, new) = match &change { Edit::Rename { sheet, name } => (*sheet, Some(name.trim().to_string())), Edit::Delete { sheet } => (*sheet, None), _ => unreachable!() };
            let (old, _) = of(sheet, &book)?;
            if let Some(n) = &new {
                if n.is_empty() || n.chars().count() > 31 || n.chars().any(|c| "[]:*?/\\".contains(c) || c.is_control()) || n.starts_with('\'') || n.ends_with('\'') {
                    return Err("Le nom d’une feuille a de 1 à 31 caractères, sans [ ] : * ? / \\ ni apostrophe au bord.".into());
                }
                if book.sheets.iter().enumerate().any(|(i, s)| i != sheet && refs::same_sheet(&s.name, n)) { return Err("Une autre feuille porte déjà ce nom.".into()); }
            } else if book.sheets.len() < 2 { return Err("Un classeur doit garder au moins une feuille.".into()); }
            let map = [(old, new.clone())];
            for s in &mut book.sheets {
                let fix = |v: &str| if v.trim_start().starts_with('=') { refs::rename_sheets(v, &map) } else { v.to_string() };
                for v in s.cells.values_mut() { if v.contains('!') { *v = fix(v); } }
                for (raw, _) in s.cached.values_mut() { if raw.contains('!') { *raw = fix(raw); } }
                s.extras.rename(&map);
            }
            for v in book.names.values_mut() { if v.contains('!') { *v = refs::rename_sheets(v, &map); } }
            match new { Some(n) => book.sheets[sheet].name = n, None => { book.sheets.remove(sheet); } }
        }
    }
    if let Some(t) = &book.source {
        match load_original(t) { Ok(bytes) => { build(bytes, &book.sheets, &book.ops)?; } Err(e) if e == "ORIGINAL_ABSENT" => {} Err(e) => return Err(e) }
    }
    Ok(book)
}

#[cfg(test)]
#[path = "xlsx_save_tests.rs"]
mod tests;
