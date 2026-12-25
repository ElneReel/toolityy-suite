//! What a sheet has besides its cells: conditional formats, drop-down lists,
//! filter, frozen panes, hidden rows, charts, pivot summaries. The simple ones
//! are shown and created by the app; the others stay as they are in the file.

use crate::calc_engine::{self, Literal};
use crate::sheet_refs::{self as refs, bounds, Shift};
use crate::xlsx_package::*;
use crate::xlsx_structure::{remove_elements, root_namespace, Book};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct CondRule {
    pub range: String,
    /// gt, ge, lt, le, eq, ne, between, text, dup, top, bottom, above, below,
    /// scale, or "other" for a rule that is kept but not shown.
    pub kind: String,
    /// Compared value as typed: "100", "Oui", "=$B$1". Colours for a scale.
    pub a: String,
    pub b: String,
    pub fill: String,
    pub font: String,
    /// Place of the rule in the opened file; none for a new one.
    pub src: Option<u32>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ListRule {
    pub range: String,
    /// "Oui,Non" or "=Feuil2!$A$1:$A$9"; empty for another kind of check.
    pub source: String,
    pub src: Option<u32>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Filter {
    pub range: String,
    /// Column of the range, from 0, and the texts that stay visible.
    pub keep: BTreeMap<u32, Vec<String>>,
    /// A criterion that the app does not know is active.
    pub other: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Series { pub name: String, pub cat: String, pub val: String }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Chart {
    /// column, bar, line, pie, scatter, or "other".
    pub kind: String,
    pub title: String,
    pub series: Vec<Series>,
    /// Row and column of the top left corner, from 1.
    pub place: (i64, i64),
    /// Part of the opened file; none for a new chart.
    pub src: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Pivot {
    pub sheet: String,
    pub range: String,
    pub rows: Vec<String>,
    pub cols: Vec<String>,
    pub value: String,
    pub how: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Removed { pub rules: Vec<u32>, pub lists: Vec<u32>, pub charts: Vec<String> }

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Extras {
    /// Frozen rows and columns.
    pub freeze: (u32, u32),
    pub rules: Vec<CondRule>,
    pub lists: Vec<ListRule>,
    pub filter: Option<Filter>,
    pub hidden: Vec<u32>,
    pub charts: Vec<Chart>,
    pub pivot: Option<Pivot>,
    pub removed: Removed,
}

impl Extras {
    /// Follows the rows and columns inserted in or deleted from `target`.
    pub fn shift(&mut self, op: &Shift, own: &str, target: &str) {
        let mine = refs::same_sheet(own, target);
        let formula = |s: &mut String| if let Some(f) = s.strip_prefix('=') { *s = format!("={}", op.formula(f, Some(own), target)); };
        for r in &mut self.rules { formula(&mut r.a); formula(&mut r.b); }
        for l in &mut self.lists { formula(&mut l.source); }
        for s in self.charts.iter_mut().flat_map(|c| c.series.iter_mut()) {
            for f in [&mut s.name, &mut s.cat, &mut s.val] { if f.contains('!') { *f = op.formula(f, None, target); } }
        }
        if let Some(p) = &mut self.pivot { if refs::same_sheet(&p.sheet, target) { if let Some(r) = op.area(&p.range) { p.range = r; } } }
        if !mine { return; }
        self.rules.retain_mut(|r| op.areas(&r.range).map(|n| r.range = n).is_some());
        self.lists.retain_mut(|r| op.areas(&r.range).map(|n| r.range = n).is_some());
        if op.rows { self.hidden = self.hidden.iter().filter_map(|r| op.one(*r as i64)).map(|r| r as u32).collect(); }
        if let Some(f) = &mut self.filter {
            let first = bounds(&f.range).map(|b| b.1).unwrap_or(1);
            if !op.rows {
                let new_first = op.one(first).unwrap_or(op.at);
                f.keep = std::mem::take(&mut f.keep).into_iter().filter_map(|(c, v)| Some(((op.one(first + c as i64)? - new_first) as u32, v))).collect();
            }
            match op.area(&f.range) { Some(r) => f.range = r, None => self.filter = None }
        }
        for c in &mut self.charts { let p = if op.rows { &mut c.place.0 } else { &mut c.place.1 }; *p = op.one(*p).unwrap_or(op.at); }
    }

    pub fn rename(&mut self, map: &[(String, Option<String>)]) {
        let go = |s: &mut String| if s.contains('!') { *s = refs::rename_sheets(s, map); };
        for r in &mut self.rules { go(&mut r.a); go(&mut r.b); }
        for l in &mut self.lists { go(&mut l.source); }
        for s in self.charts.iter_mut().flat_map(|c| c.series.iter_mut()) { go(&mut s.name); go(&mut s.cat); go(&mut s.val); }
        if let Some(p) = &mut self.pivot { if let Some((_, Some(n))) = map.iter().find(|m| refs::same_sheet(&m.0, &p.sheet)) { p.sheet = n.clone(); } }
    }
}

const SHEET_ORDER: [&str; 38] = ["sheetPr", "dimension", "sheetViews", "sheetFormatPr", "cols", "sheetData", "sheetCalcPr", "sheetProtection", "protectedRanges", "scenarios", "autoFilter",
    "sortState", "dataConsolidate", "customSheetViews", "mergeCells", "phoneticPr", "conditionalFormatting", "dataValidations", "hyperlinks", "printOptions", "pageMargins", "pageSetup",
    "headerFooter", "rowBreaks", "colBreaks", "customProperties", "cellWatches", "ignoredErrors", "smartTags", "drawing", "legacyDrawing", "legacyDrawingHF", "drawingHF", "picture",
    "oleObjects", "controls", "webPublishItems", "tableParts"];
const STYLE_ORDER: [&str; 11] = ["numFmts", "fonts", "fills", "borders", "cellStyleXfs", "cellXfs", "cellStyles", "dxfs", "tableStyles", "colors", "extLst"];

pub fn insert_in_sheet(xml: &str, name: &str, fragment: &str) -> String {
    let mut order = SHEET_ORDER.to_vec();
    order.push("extLst");
    insert_child(xml, &order, name, fragment)
}
pub fn insert_in_styles(xml: &str, name: &str, fragment: &str) -> String { insert_child(xml, &STYLE_ORDER, name, fragment) }

/// Direct children of the sheet, which leaves the extensions out.
fn direct<'a>(xml: &'a str, name: &str) -> Vec<Elem<'a>> { elements(xml, |n, d| d == 1 && n == name) }

// ---------------------------------------------------------------- reading --

/// Value of a rule, as the user would type it.
fn typed(formula: &str) -> String {
    let f = unescape(formula);
    let t = f.trim();
    if t.is_empty() { return String::new(); }
    if let Ok(n) = t.parse::<f64>() { return n.to_string().replace('.', ","); }
    if let Some(s) = t.strip_prefix('"').and_then(|s| s.strip_suffix('"')) { if !s.replace("\"\"", "").contains('"') { return s.replace("\"\"", "\""); } }
    format!("={}", calc_engine::formula_from_xlsx(t))
}

fn untyped(v: &str) -> Result<String, String> {
    if let Some(f) = v.trim().strip_prefix('=') { return calc_engine::formula_to_xlsx(f).ok_or_else(|| format!("La formule « {v} » n’est pas correcte.")); }
    Ok(match calc_engine::classify_literal(v) {
        Literal::Number(n, _) | Literal::Date(n) => n.to_string(),
        Literal::Bool(b) => if b { "TRUE".into() } else { "FALSE".into() },
        _ => format!("\"{}\"", v.replace('"', "\"\"")),
    })
}

fn rgb(e: &Elem) -> String {
    e.attr("rgb").filter(|c| c.len() >= 6 && c.bytes().all(|b| b.is_ascii_hexdigit())).map(|c| format!("#{}", c[c.len() - 6..].to_lowercase())).unwrap_or_default()
}

/// Background and text colours of the differential formats.
pub fn read_dxfs(styles: &str) -> Vec<(String, String)> {
    named(styles, "dxf").iter().map(|d| {
        let x = d.inner(styles);
        let fill = first(x, "fill").map(|f| { let i = f.inner(x); first(i, "bgColor").or_else(|| first(i, "fgColor")).map(|c| rgb(&c)).unwrap_or_default() }).unwrap_or_default();
        let font = first(x, "font").and_then(|f| first(f.inner(x), "color").map(|c| rgb(&c))).unwrap_or_default();
        (fill, font)
    }).collect()
}

pub fn read_extras(xml: &str, dxfs: &[(String, String)]) -> Extras {
    let mut out = Extras::default();
    let mut k = 0;
    for cf in direct(xml, "conditionalFormatting") {
        let range = cf.attr("sqref").unwrap_or_default();
        let inner = cf.inner(xml);
        for r in named(inner, "cfRule") {
            let body = r.inner(inner);
            let f: Vec<String> = named(body, "formula").iter().map(|e| typed(e.inner(body))).collect();
            let kind = r.attr("type").unwrap_or_default();
            let on = |k: &str| r.attr(k).is_some_and(|v| v == "1" || v == "true");
            let mut rule = CondRule { range: range.clone(), src: Some(k), a: f.first().cloned().unwrap_or_default(), b: f.get(1).cloned().unwrap_or_default(), ..Default::default() };
            k += 1;
            rule.kind = match (kind.as_str(), r.attr("operator").as_deref()) {
                ("cellIs", Some("greaterThan")) => "gt", ("cellIs", Some("greaterThanOrEqual")) => "ge", ("cellIs", Some("lessThan")) => "lt", ("cellIs", Some("lessThanOrEqual")) => "le",
                ("cellIs", Some("equal")) => "eq", ("cellIs", Some("notEqual")) => "ne", ("cellIs", Some("between")) => "between",
                ("containsText", _) => { rule.a = r.attr("text").unwrap_or_default(); "text" }
                ("duplicateValues", _) => "dup",
                ("top10", _) if !on("percent") => { rule.a = r.attr("rank").unwrap_or_else(|| "10".into()); if on("bottom") { "bottom" } else { "top" } }
                ("aboveAverage", _) if r.attr("stdDev").is_none() => if r.attr("aboveAverage").is_some_and(|v| v == "0" || v == "false") { "below" } else { "above" },
                ("colorScale", _) => {
                    let c: Vec<String> = named(body, "color").iter().map(rgb).collect();
                    let plain = named(body, "cfvo").iter().enumerate().all(|(i, e)| matches!((e.attr("type").as_deref(), i), (Some("min"), 0) | (Some("max"), _)) || (e.attr("type").as_deref() == Some("percentile") && e.attr("val").as_deref() == Some("50")));
                    rule.a = c.join(",");
                    if plain && c.len() >= 2 && c.iter().all(|x| !x.is_empty()) { "scale" } else { "other" }
                }
                _ => { rule.a = kind.clone(); "other" }
            }.into();
            if let Some((fill, font)) = r.attr("dxfId").and_then(|v| v.parse::<usize>().ok()).and_then(|i| dxfs.get(i)) { rule.fill = fill.clone(); rule.font = font.clone(); }
            out.rules.push(rule);
        }
    }
    for dvs in direct(xml, "dataValidations") {
        let inner = dvs.inner(xml);
        for (i, d) in named(inner, "dataValidation").iter().enumerate() {
            let body = d.inner(inner);
            let source = if d.attr("type").as_deref() == Some("list") { first(body, "formula1").map(|f| typed(f.inner(body))).unwrap_or_default() } else { String::new() };
            out.lists.push(ListRule { range: d.attr("sqref").unwrap_or_default(), source, src: Some(i as u32) });
        }
    }
    if let Some(f) = direct(xml, "autoFilter").first() {
        let mut filter = Filter { range: f.attr("ref").unwrap_or_default().replace('$', ""), ..Default::default() };
        let inner = f.inner(xml);
        for c in named(inner, "filterColumn") {
            let body = c.inner(inner);
            let Some(id) = c.attr("colId").and_then(|v| v.parse().ok()) else { continue };
            if body.is_empty() { continue; }
            let Some(list) = first(body, "filters").filter(|_| first(body, "dateGroupItem").is_none()) else { filter.other = true; continue };
            let mut v: Vec<String> = named(body, "filter").iter().filter_map(|e| e.attr("val")).collect();
            if list.attr("blank").is_some_and(|b| b == "1" || b == "true") { v.push(String::new()); }
            filter.keep.insert(id, v);
        }
        out.filter = Some(filter);
    }
    if let Some(p) = first(xml, "pane").filter(|p| p.attr("state").is_some_and(|s| s.starts_with("frozen"))) {
        let num = |k: &str| p.attr(k).and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0) as u32;
        out.freeze = (num("ySplit"), num("xSplit"));
    }
    out.hidden = elements(xml, |n, d| d == 2 && n == "row").iter().filter(|e| e.attr("hidden").is_some_and(|v| v == "1" || v == "true")).filter_map(|e| e.attr("r")?.parse().ok()).collect();
    out
}

/// Charts of a sheet, enough of them to be drawn.
pub fn read_charts(pkg: &mut Package, sheet: &str) -> Result<Vec<Chart>, String> {
    let mut out = Vec::new();
    let Some(drawing) = pkg.rel_of(sheet, "drawing")? else { return Ok(out) };
    let Some(dxml) = pkg.text(&drawing)? else { return Ok(out) };
    let rels = pkg.rels(&drawing)?;
    for a in elements(&dxml, |_, d| d == 1) {
        let inner = a.inner(&dxml);
        for c in named(inner, "chart") {
            let Some(part) = c.attr("r:id").or_else(|| c.attr("id")).and_then(|id| rels.iter().find(|r| r.id == id)).map(|r| r.target.clone()) else { continue };
            let Some(x) = pkg.text(&part)? else { continue };
            let corner = |k: &str| first(inner, "from").and_then(|f| { let b = f.inner(inner); first(b, k).and_then(|e| e.inner(b).trim().parse::<i64>().ok()) }).unwrap_or(0) + 1;
            let mut chart = Chart { kind: "other".into(), src: Some(part), place: (corner("row"), corner("col")), ..Default::default() };
            if let Some(t) = elements(&x, |n, d| n == "title" && d == 2).first() {
                let b = t.inner(&x);
                chart.title = named(b, "t").iter().map(|e| unescape(e.inner(b))).collect();
                if chart.title.is_empty() { chart.title = named(b, "v").iter().map(|e| unescape(e.inner(b))).collect(); }
            }
            let plots = elements(&x, |n, _| n.ends_with("Chart") && n != "chart");
            if let Some(p) = plots.first() {
                let b = p.inner(&x);
                chart.kind = match p.tag.name {
                    "barChart" | "bar3DChart" => if first(b, "barDir").and_then(|e| e.attr("val")).as_deref() == Some("bar") { "bar" } else { "column" },
                    "lineChart" | "line3DChart" | "areaChart" => "line", "pieChart" | "pie3DChart" | "doughnutChart" => "pie", "scatterChart" => "scatter", _ => "other",
                }.into();
            }
            for s in named(&x, "ser") {
                let b = s.inner(&x);
                let f = |k: &str| first(b, k).and_then(|e| { let i = e.inner(b); first(i, "f").map(|e| unescape(e.inner(i))) }).unwrap_or_default();
                let either = |p: &str, q: &str| { let v = f(p); if v.is_empty() { f(q) } else { v } };
                chart.series.push(Series { name: f("tx"), cat: either("cat", "xVal"), val: either("val", "yVal") });
            }
            out.push(chart);
        }
    }
    Ok(out)
}

const PIVOT_NS: &str = "urn:toolityy:tableaux-croises";

fn pivot_part(pkg: &mut Package) -> Result<Option<(String, String)>, String> {
    for n in pkg.list().into_iter().filter(|n| n.starts_with("customXml/item") && n.ends_with(".xml") && !n.contains("Props")) {
        // Another program may have stored anything there.
        if let Some(x) = pkg.read(&n)?.and_then(|b| String::from_utf8(b).ok()) { if x.contains(PIVOT_NS) { return Ok(Some((n, x))); } }
    }
    Ok(None)
}

/// Definitions of the summaries, by name of the sheet that shows them.
pub fn read_pivots(pkg: &mut Package) -> Result<HashMap<String, Pivot>, String> {
    let Some((_, x)) = pivot_part(pkg)? else { return Ok(HashMap::new()) };
    Ok(named(&x, "pivot").iter().filter_map(|e| Some((e.attr("feuille")?, serde_json::from_str(&unescape(e.inner(&x))).ok()?))).collect())
}

pub fn write_pivots(pkg: &mut Package, book: &Book, list: &[(String, Pivot)]) -> Result<(), String> {
    let old = pivot_part(pkg)?;
    if list.is_empty() && old.is_none() { return Ok(()); }
    let items: String = list.iter().map(|(n, p)| format!("<pivot feuille=\"{}\">{}</pivot>", escape(n), escape(&serde_json::to_string(p).unwrap_or_default()))).collect();
    let xml = format!("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<pivots xmlns=\"{PIVOT_NS}\">{items}</pivots>");
    match old {
        Some((n, x)) => pkg.update(&n, &x, xml),
        None => {
            let n = pkg.free_name("customXml/item", ".xml");
            pkg.default_type("xml", "application/xml")?;
            pkg.set(&n, xml);
            pkg.add_rel(&book.part, "customXml", &n)?;
        }
    }
    Ok(())
}

// ---------------------------------------------------------------- writing --

/// Removes the rules, lists and charts deleted by the user. The places are
/// those of the opened file: this comes before anything else.
pub fn remove(pkg: &mut Package, sheet: &str, gone: &Removed) -> Result<(), String> {
    let old = pkg.need(sheet)?;
    let mut xml = old.clone();
    if !gone.rules.is_empty() {
        let mut k = 0;
        let mut edits = Vec::new();
        for cf in direct(&xml, "conditionalFormatting") {
            let inner = cf.inner(&xml);
            let rules = named(inner, "cfRule");
            let cut: Vec<&Elem> = rules.iter().filter(|_| { k += 1; gone.rules.contains(&(k - 1)) }).collect();
            if cut.len() == rules.len() && !rules.is_empty() { edits.push((cf.tag.start, cf.end, String::new())); }
            else { for c in cut { edits.push((cf.tag.end + c.tag.start, cf.tag.end + c.end, String::new())); } }
        }
        xml = splice(&xml, edits);
    }
    if !gone.lists.is_empty() {
        let area = direct(&xml, "dataValidations").first().map(|e| (e.tag.end, e.inner_end)).unwrap_or((0, 0));
        let mut k = 0;
        xml = remove_elements(&xml, |e| {
            if e.tag.start < area.0 || e.tag.start >= area.1 { return false; }
            k += 1;
            gone.lists.contains(&(k - 1))
        }, &["dataValidation"]);
    }
    pkg.update(sheet, &old, xml);
    if gone.charts.is_empty() { return Ok(()); }
    let Some(drawing) = pkg.rel_of(sheet, "drawing")? else { return Ok(()) };
    let before = pkg.reachable()?;
    let ids: Vec<String> = pkg.rels(&drawing)?.into_iter().filter(|r| gone.charts.contains(&r.target)).map(|r| r.id).collect();
    let old = pkg.need(&drawing)?;
    let edits = elements(&old, |_, d| d == 1).iter().filter(|a| {
        let i = a.inner(&old);
        let charts = named(i, "chart");
        charts.len() == 1 && charts[0].attr("r:id").is_some_and(|id| ids.contains(&id)) && first(i, "grpSp").is_none()
    }).map(|a| (a.tag.start, a.end, String::new())).collect::<Vec<_>>();
    if edits.is_empty() { return Ok(()); }
    let new = splice(&old, edits);
    pkg.set(&drawing, new);
    pkg.del_rels(&drawing, |r| ids.contains(&r.id))?;
    pkg.collect(&before)
}

pub fn add_rules(xml: &str, styles: &mut String, rules: &[&CondRule]) -> Result<String, String> {
    let mut xml = xml.to_string();
    let mut priority = named(&xml, "cfRule").iter().filter_map(|e| e.attr("priority")?.parse::<i64>().ok()).max().unwrap_or(0);
    for r in rules {
        priority += 1;
        let corner = bounds(r.range.split(' ').next().unwrap_or("")).map(|b| refs::cell_name(b.0, b.1)).ok_or_else(|| format!("La plage « {} » n’est pas correcte.", r.range))?;
        let dxf = if r.kind == "scale" { String::new() } else { format!(" dxfId=\"{}\"", add_dxf(styles, &r.fill, &r.font)) };
        let f = |v: &str| untyped(v).map(|t| format!("<formula>{}</formula>", escape(&t)));
        let cell = |op: &str, body: String| format!("<cfRule type=\"cellIs\"{dxf} priority=\"{priority}\" operator=\"{op}\">{body}</cfRule>");
        let rank = |extra: &str| format!("<cfRule type=\"top10\"{dxf} priority=\"{priority}\"{extra} rank=\"{}\"/>", r.a.trim().parse::<u32>().unwrap_or(10).clamp(1, 1000));
        let rule = match r.kind.as_str() {
            "gt" => cell("greaterThan", f(&r.a)?), "ge" => cell("greaterThanOrEqual", f(&r.a)?), "lt" => cell("lessThan", f(&r.a)?), "le" => cell("lessThanOrEqual", f(&r.a)?),
            "eq" => cell("equal", f(&r.a)?), "ne" => cell("notEqual", f(&r.a)?), "between" => cell("between", f(&r.a)? + &f(&r.b)?),
            "text" => format!("<cfRule type=\"containsText\"{dxf} priority=\"{priority}\" operator=\"containsText\" text=\"{}\"><formula>NOT(ISERROR(SEARCH(\"{}\",{corner})))</formula></cfRule>", escape(&r.a), escape(&r.a.replace('"', "\"\""))),
            "dup" => format!("<cfRule type=\"duplicateValues\"{dxf} priority=\"{priority}\"/>"),
            "top" => rank(""), "bottom" => rank(" bottom=\"1\""),
            "above" => format!("<cfRule type=\"aboveAverage\"{dxf} priority=\"{priority}\"/>"),
            "below" => format!("<cfRule type=\"aboveAverage\"{dxf} priority=\"{priority}\" aboveAverage=\"0\"/>"),
            "scale" => {
                let c: Vec<String> = r.a.split(',').map(argb).collect();
                if !(2..=3).contains(&c.len()) { return Err("Une échelle de couleurs a deux ou trois couleurs.".into()); }
                format!("<cfRule type=\"colorScale\" priority=\"{priority}\"><colorScale><cfvo type=\"min\"/>{}<cfvo type=\"max\"/>{}</colorScale></cfRule>",
                    if c.len() == 3 { "<cfvo type=\"percentile\" val=\"50\"/>" } else { "" }, c.iter().map(|x| format!("<color rgb=\"{x}\"/>")).collect::<String>())
            }
            _ => continue,
        };
        xml = insert_in_sheet(&xml, "conditionalFormatting", &format!("<conditionalFormatting sqref=\"{}\">{rule}</conditionalFormatting>", escape(&r.range)));
    }
    Ok(xml)
}

fn argb(c: &str) -> String {
    let h: String = c.trim().trim_start_matches('#').chars().filter(|x| x.is_ascii_hexdigit()).collect::<String>().to_uppercase();
    if h.len() == 6 { format!("FF{h}") } else { "FFFFEB9C".into() }
}

fn add_dxf(styles: &mut String, fill: &str, font: &str) -> usize {
    let mut body = String::new();
    if !font.is_empty() { body.push_str(&format!("<font><color rgb=\"{}\"/></font>", argb(font))); }
    body.push_str(&format!("<fill><patternFill><bgColor rgb=\"{}\"/></patternFill></fill>", argb(fill)));
    let holder = elements(styles, |n, d| n == "dxfs" && d == 1).into_iter().next();
    let Some(e) = holder else {
        *styles = insert_in_styles(styles, "dxfs", &format!("<dxfs count=\"1\"><dxf>{body}</dxf></dxfs>"));
        return 0;
    };
    let n = elements(styles, |n, d| n == "dxf" && d == 2).len();
    let start = e.tag.start;
    let new = append_to(styles, &e, &format!("<dxf>{body}</dxf>"));
    let tag = tags(&new[start..]).next().unwrap();
    *styles = splice(&new, vec![(start, start + tag.end, set_attr(tag.src, "count", &(n + 1).to_string()))]);
    n
}

pub fn add_lists(xml: &str, lists: &[&ListRule]) -> Result<String, String> {
    let mut xml = xml.to_string();
    for l in lists {
        let source = if l.source.starts_with('=') { untyped(&l.source)? } else {
            if l.source.encode_utf16().count() > 255 { return Err(format!("La liste déroulante de {} dépasse 255 caractères : placez ses choix dans des cellules.", l.range)); }
            format!("\"{}\"", l.source.replace('"', "\"\""))
        };
        let rule = format!("<dataValidation type=\"list\" allowBlank=\"1\" showInputMessage=\"1\" showErrorMessage=\"1\" sqref=\"{}\"><formula1>{}</formula1></dataValidation>", escape(&l.range), escape(&source));
        let holder = direct(&xml, "dataValidations").into_iter().next();
        xml = match holder {
            Some(e) => {
                let n = named(e.inner(&xml), "dataValidation").len();
                let start = e.tag.start;
                let new = append_to(&xml, &e, &rule);
                let tag = tags(&new[start..]).next().unwrap();
                splice(&new, vec![(start, start + tag.end, set_attr(tag.src, "count", &(n + 1).to_string()))])
            }
            None => insert_in_sheet(&xml, "dataValidations", &format!("<dataValidations count=\"1\">{rule}</dataValidations>")),
        };
    }
    Ok(xml)
}

pub fn set_filter(xml: &str, filter: Option<&Filter>) -> String {
    let old = direct(xml, "autoFilter").into_iter().chain(direct(xml, "sortState")).map(|e| (e.tag.start, e.end, String::new())).collect();
    let xml = splice(xml, old);
    let Some(f) = filter else { return xml };
    let cols: String = f.keep.iter().map(|(c, v)| {
        let blank = if v.iter().any(String::is_empty) { " blank=\"1\"" } else { "" };
        format!("<filterColumn colId=\"{c}\"><filters{blank}>{}</filters></filterColumn>", v.iter().filter(|x| !x.is_empty()).map(|x| format!("<filter val=\"{}\"/>", escape(x))).collect::<String>())
    }).collect();
    insert_in_sheet(&xml, "autoFilter", &if cols.is_empty() { format!("<autoFilter ref=\"{}\"/>", escape(&f.range)) } else { format!("<autoFilter ref=\"{}\">{cols}</autoFilter>", escape(&f.range)) })
}

pub fn set_freeze(xml: &str, (rows, cols): (u32, u32)) -> String {
    // The selections belong to the panes: they go with them.
    let holder = direct(xml, "sheetViews").first().map(|e| (e.tag.end, e.inner_end));
    let xml = match holder {
        Some((a, b)) => splice(xml, elements(xml, |n, d| d == 3 && matches!(n, "pane" | "selection")).iter().filter(|e| e.tag.start >= a && e.end <= b).map(|e| (e.tag.start, e.end, String::new())).collect()),
        None => insert_in_sheet(xml, "sheetViews", "<sheetViews><sheetView workbookViewId=\"0\"/></sheetViews>"),
    };
    if rows == 0 && cols == 0 { return xml; }
    let pane = match (rows, cols) { (0, _) => "topRight", (_, 0) => "bottomLeft", _ => "bottomRight" };
    let mut frag = "<pane".to_string();
    if cols > 0 { frag.push_str(&format!(" xSplit=\"{cols}\"")); }
    if rows > 0 { frag.push_str(&format!(" ySplit=\"{rows}\"")); }
    frag.push_str(&format!(" topLeftCell=\"{}\" activePane=\"{pane}\" state=\"frozen\"/><selection pane=\"{pane}\"/>", refs::cell_name(rows as i64 + 1, cols as i64 + 1)));
    let Some(view) = elements(&xml, |n, d| n == "sheetView" && d == 2).into_iter().next() else { return xml };
    if view.tag.kind == Kind::Empty { return append_to(&xml, &view, &frag); }
    splice(&xml, vec![(view.tag.end, view.tag.end, with_prefix(&frag, &root_prefix(&xml)))])
}

/// Reads the content of cells for the copies kept inside a chart.
pub type Values<'a> = dyn Fn(&str, i64, i64) -> Option<Literal> + 'a;

fn cells_of(r: &str) -> Vec<(String, i64, i64)> {
    let mut out = Vec::new();
    refs::rewrite(r, |f| {
        if let (Some(s), Some(b)) = (&f.sheet, bounds(&match f.b { Some(b) => format!("{}:{}", f.a, b), None => f.a.to_string() })) {
            for r in b.0..=b.2.min(b.0 + 20_000) { for c in b.1..=b.3.min(b.1 + 1_000) { out.push((s.clone(), r, c)); } }
        }
        None
    });
    out
}

fn source_xml(tag: &str, r: &str, numbers: bool, values: &Values) -> String {
    if r.is_empty() { return String::new(); }
    let cells = cells_of(r);
    let points: String = cells.iter().enumerate().filter_map(|(i, (s, r, c))| {
        let v = match values(s, *r, *c)? {
            Literal::Number(n, _) | Literal::Date(n) if numbers => n.to_string(),
            _ if numbers => return None,
            Literal::Number(n, _) => n.to_string().replace('.', ","),
            Literal::Date(d) => calc_engine::format_serial_date(d),
            Literal::Text(t) | Literal::Error(t) => t,
            Literal::Bool(b) => if b { "VRAI".into() } else { "FAUX".into() },
        };
        Some(format!("<c:pt idx=\"{i}\"><c:v>{}</c:v></c:pt>", escape(&v)))
    }).collect();
    let (kind, head) = if numbers { ("num", "<c:formatCode>General</c:formatCode>") } else { ("str", "") };
    format!("<c:{tag}><c:{kind}Ref><c:f>{}</c:f><c:{kind}Cache>{head}<c:ptCount val=\"{}\"/>{points}</c:{kind}Cache></c:{kind}Ref></c:{tag}>", escape(r), cells.len())
}

fn chart_xml(ch: &Chart, values: &Values) -> String {
    let scatter = ch.kind == "scatter";
    let series: String = ch.series.iter().enumerate().map(|(i, s)| {
        let name = if s.name.is_empty() { String::new() } else { source_xml("tx", &s.name, false, values) };
        let look = match ch.kind.as_str() {
            "scatter" => "<c:spPr><a:ln w=\"19050\"><a:noFill/></a:ln></c:spPr><c:marker><c:symbol val=\"circle\"/><c:size val=\"7\"/></c:marker>",
            "line" => "<c:marker><c:symbol val=\"circle\"/><c:size val=\"5\"/></c:marker>",
            "pie" => "",
            _ => "<c:invertIfNegative val=\"0\"/>",
        };
        let data = if scatter {
            let numeric = cells_of(&s.cat).iter().any(|(sh, r, c)| matches!(values(sh, *r, *c), Some(Literal::Number(..) | Literal::Date(_))));
            source_xml("xVal", &s.cat, numeric, values) + &source_xml("yVal", &s.val, true, values) + "<c:smooth val=\"0\"/>"
        } else {
            source_xml("cat", &s.cat, false, values) + &source_xml("val", &s.val, true, values) + if ch.kind == "line" { "<c:smooth val=\"0\"/>" } else { "" }
        };
        format!("<c:ser><c:idx val=\"{i}\"/><c:order val=\"{i}\"/>{name}{look}{data}</c:ser>")
    }).collect();
    let ids = "<c:axId val=\"111111111\"/><c:axId val=\"222222222\"/>";
    let grid = "<c:majorGridlines><c:spPr><a:ln w=\"9525\"><a:solidFill><a:srgbClr val=\"D9D9D9\"/></a:solidFill></a:ln></c:spPr></c:majorGridlines>";
    let axis = |kind: &str, id: &str, cross: &str, pos: &str, grid: &str, end: &str| format!("<c:{kind}><c:axId val=\"{id}\"/><c:scaling><c:orientation val=\"minMax\"/></c:scaling><c:delete val=\"0\"/><c:axPos val=\"{pos}\"/>{grid}<c:numFmt formatCode=\"General\" sourceLinked=\"1\"/><c:majorTickMark val=\"none\"/><c:minorTickMark val=\"none\"/><c:tickLblPos val=\"nextTo\"/><c:crossAx val=\"{cross}\"/><c:crosses val=\"autoZero\"/>{end}</c:{kind}>");
    let cat_end = "<c:auto val=\"1\"/><c:lblAlgn val=\"ctr\"/><c:lblOffset val=\"100\"/><c:noMultiLvlLbl val=\"0\"/>";
    let (cat_pos, val_pos) = if ch.kind == "bar" { ("l", "b") } else { ("b", "l") };
    let axes = axis("catAx", "111111111", "222222222", cat_pos, "", cat_end) + &axis("valAx", "222222222", "111111111", val_pos, grid, "<c:crossBetween val=\"between\"/>");
    let plot = match ch.kind.as_str() {
        "line" => format!("<c:lineChart><c:grouping val=\"standard\"/><c:varyColors val=\"0\"/>{series}<c:marker val=\"1\"/>{ids}</c:lineChart>{axes}"),
        "pie" => format!("<c:pieChart><c:varyColors val=\"1\"/>{series}<c:dLbls><c:showLegendKey val=\"0\"/><c:showVal val=\"0\"/><c:showCatName val=\"0\"/><c:showSerName val=\"0\"/><c:showPercent val=\"1\"/><c:showBubbleSize val=\"0\"/><c:showLeaderLines val=\"1\"/></c:dLbls><c:firstSliceAng val=\"0\"/></c:pieChart>"),
        "scatter" => format!("<c:scatterChart><c:scatterStyle val=\"lineMarker\"/><c:varyColors val=\"0\"/>{series}{ids}</c:scatterChart>{}{}",
            axis("valAx", "111111111", "222222222", "b", "", "<c:crossBetween val=\"midCat\"/>"), axis("valAx", "222222222", "111111111", "l", grid, "<c:crossBetween val=\"midCat\"/>")),
        kind => format!("<c:barChart><c:barDir val=\"{}\"/><c:grouping val=\"clustered\"/><c:varyColors val=\"0\"/>{series}<c:gapWidth val=\"100\"/>{ids}</c:barChart>{axes}", if kind == "bar" { "bar" } else { "col" }),
    };
    let title = if ch.title.is_empty() { "<c:autoTitleDeleted val=\"1\"/>".to_string() } else {
        format!("<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz=\"1400\" b=\"0\"/></a:pPr><a:r><a:rPr lang=\"fr-FR\" sz=\"1400\" b=\"0\"/><a:t>{}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val=\"0\"/></c:title><c:autoTitleDeleted val=\"0\"/>", escape(&ch.title))
    };
    let legend = if ch.series.len() > 1 || ch.kind == "pie" { "<c:legend><c:legendPos val=\"b\"/><c:overlay val=\"0\"/></c:legend>" } else { "" };
    format!("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<c:chartSpace xmlns:c=\"http://schemas.openxmlformats.org/drawingml/2006/chart\" xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" xmlns:r=\"{REL_NS}\"><c:roundedCorners val=\"0\"/><c:chart>{title}<c:plotArea><c:layout/>{plot}</c:plotArea>{legend}<c:plotVisOnly val=\"1\"/><c:dispBlanksAs val=\"gap\"/></c:chart></c:chartSpace>")
}

pub fn add_chart(pkg: &mut Package, sheet: &str, ch: &Chart, values: &Values) -> Result<(), String> {
    let xml = pkg.need(sheet)?;
    if root_namespace(&xml).contains("purl.oclc.org") {
        return Err("Ce classeur est au format « Open XML strict » : enregistrez-le d’abord en .xlsx ordinaire dans Excel pour y ajouter un graphique.".into());
    }
    if ch.series.is_empty() || ch.series.iter().any(|s| cells_of(&s.val).is_empty()) { return Err("Un graphique n’a plus de données : supprimez-le ou choisissez une autre plage.".into()); }
    const DRAW: &str = "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing";
    let drawing = match pkg.rel_of(sheet, "drawing")?.filter(|d| pkg.has(d) && !direct(&xml, "drawing").is_empty()) {
        Some(d) => d,
        None => {
            let d = pkg.free_name("xl/drawings/drawing", ".xml");
            pkg.add_part(&d, "application/vnd.openxmlformats-officedocument.drawing+xml", format!("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<xdr:wsDr xmlns:xdr=\"{DRAW}\" xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\"></xdr:wsDr>"))?;
            let id = pkg.add_rel(sheet, "drawing", &d)?;
            let new = insert_in_sheet(&xml, "drawing", &format!("<drawing xmlns:r=\"{REL_NS}\" r:id=\"{id}\"/>"));
            pkg.set(sheet, new);
            d
        }
    };
    let part = pkg.free_name("xl/charts/chart", ".xml");
    pkg.add_part(&part, "application/vnd.openxmlformats-officedocument.drawingml.chart+xml", chart_xml(ch, values))?;
    let rid = pkg.add_rel(&drawing, "chart", &part)?;
    let d = pkg.need(&drawing)?;
    let n = named(&d, "cNvPr").iter().filter_map(|e| e.attr("id")?.parse::<u32>().ok()).max().unwrap_or(1) + 1;
    let (r, c) = (ch.place.0.max(1) - 1, ch.place.1.max(1) - 1);
    let point = |tag: &str, c: i64, r: i64| format!("<xdr:{tag}><xdr:col>{c}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>{r}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:{tag}>");
    let anchor = format!("<xdr:twoCellAnchor xmlns:xdr=\"{DRAW}\" xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\">{}{}<xdr:graphicFrame macro=\"\"><xdr:nvGraphicFramePr><xdr:cNvPr id=\"{n}\" name=\"Graphique {n}\"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x=\"0\" y=\"0\"/><a:ext cx=\"0\" cy=\"0\"/></xdr:xfrm><a:graphic><a:graphicData uri=\"http://schemas.openxmlformats.org/drawingml/2006/chart\"><c:chart xmlns:c=\"http://schemas.openxmlformats.org/drawingml/2006/chart\" xmlns:r=\"{REL_NS}\" r:id=\"{rid}\"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>", point("from", c, r), point("to", c + 8, r + 16));
    let root = elements(&d, |_, d| d == 0);
    let new = append_to(&d, root.first().ok_or("Dessin illisible.")?, &anchor);
    pkg.set(&drawing, new);
    Ok(())
}
