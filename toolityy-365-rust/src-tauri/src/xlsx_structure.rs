//! Rows, columns and sheets of an existing workbook: every part that refers to
//! a moved cell follows it. What cannot be moved safely is refused.

use crate::sheet_refs::{self as refs, bounds, same_sheet, Shift};
use crate::xlsx_package::*;
use std::collections::{HashMap, HashSet};

pub struct BookSheet {
    pub name: String,
    pub part: String,
    pub rid: String,
    /// False for a sheet that only holds a chart or an old dialog box.
    pub grid: bool,
    pub concealed: bool,
}

pub struct Book {
    pub part: String,
    pub sheets: Vec<BookSheet>,
    pub styles: String,
    pub strings: String,
    pub date1904: bool,
}

pub const WORKBOOK_ORDER: [&str; 19] = ["fileVersion", "fileSharing", "workbookPr", "workbookProtection", "bookViews", "sheets", "functionGroups", "externalReferences",
    "definedNames", "calcPr", "oleSize", "customWorkbookViews", "pivotCaches", "smartTagPr", "smartTagTypes", "webPublishing", "fileRecoveryPr", "webPublishObjects", "extLst"];

pub fn load_book(pkg: &mut Package) -> Result<Book, String> {
    let part = pkg.rel_of("", "officeDocument")?.filter(|p| pkg.has(p)).unwrap_or_else(|| "xl/workbook.xml".into());
    let xml = pkg.text(&part)?.ok_or("Classeur illisible : xl/workbook.xml est absent.")?;
    let rels = pkg.rels(&part)?;
    let of = |kind: &str, default: &str| rels.iter().find(|r| r.kind == kind && !r.external).map(|r| r.target.clone()).unwrap_or_else(|| default.into());
    let sheets = elements(&xml, |n, d| n == "sheet" && d == 2).iter().enumerate().map(|(i, e)| {
        let rid = e.attr("id").unwrap_or_default();
        let part = rels.iter().find(|r| r.id == rid).map(|r| r.target.clone()).unwrap_or_else(|| format!("xl/worksheets/sheet{}.xml", i + 1));
        BookSheet {
            name: e.attr("name").unwrap_or_default(),
            grid: !(part.contains("chartsheets/") || part.contains("dialogsheets/") || part.contains("macrosheets/")),
            part,
            rid,
            concealed: e.attr("state").is_some_and(|s| s != "visible"),
        }
    }).collect();
    let date1904 = first(&xml, "workbookPr").and_then(|e| e.attr("date1904")).is_some_and(|v| v == "1" || v == "true");
    Ok(Book { styles: of("styles", "xl/styles.xml"), strings: of("sharedStrings", "xl/sharedStrings.xml"), part, sheets, date1904 })
}

fn owned_parts(pkg: &mut Package, sheet: &str, kind: &str) -> Result<Vec<String>, String> {
    Ok(pkg.rels(sheet)?.into_iter().filter(|r| r.kind == kind && !r.external).map(|r| r.target).filter(|t| pkg.has(t)).collect())
}

/// Rows and cells may omit their address: it is then given by their place.
pub fn normalise(xml: String) -> String {
    let list = elements(&xml, |n, d| d <= 3 && matches!(n, "row" | "c"));
    if list.iter().all(|e| e.attr("r").is_some()) { return xml; }
    let (mut row, mut col) = (0, 0);
    let mut edits = Vec::new();
    for e in &list {
        let r = e.attr("r");
        if e.tag.name == "row" {
            row = r.as_deref().and_then(|v| v.parse().ok()).unwrap_or(row + 1);
            col = 0;
            if r.is_none() { edits.push((e.tag.start, e.tag.end, set_attr(e.tag.src, "r", &row.to_string()))); }
        } else {
            match r.as_deref().and_then(bounds) { Some(b) => col = b.1, None => {
                col += 1;
                edits.push((e.tag.start, e.tag.end, set_attr(e.tag.src, "r", &refs::cell_name(row, col))));
            } }
        }
    }
    splice(&xml, edits)
}

/// Writes in full the formulas that are stored once for a block of cells.
/// `only` limits it to some blocks.
pub fn unshare(xml: &str, only: Option<&HashSet<String>>) -> String {
    if !xml.contains("\"shared\"") && !xml.contains("'shared'") { return xml.to_string(); }
    let p = root_prefix(xml);
    let mut masters: HashMap<String, (String, i64, i64)> = HashMap::new();
    let mut at = (0, 0);
    let mut edits = Vec::new();
    for e in elements(xml, |n, _| n == "c" || n == "f") {
        if e.tag.name == "c" { if let Some(b) = e.attr("r").as_deref().and_then(bounds) { at = (b.0, b.1); } continue; }
        if e.attr("t").as_deref() != Some("shared") { continue; }
        let si = e.attr("si").unwrap_or_default();
        let own = unescape(e.inner(xml));
        let text = if own.is_empty() {
            match masters.get(&si) { Some((f, r, c)) => refs::offset(f, at.0 - r, at.1 - c), None => continue }
        } else {
            masters.insert(si.clone(), (own.clone(), at.0, at.1));
            own
        };
        if only.is_some_and(|s| !s.contains(&si)) { continue; }
        let ca = if e.attr("ca").is_some() { " ca=\"1\"" } else { "" };
        edits.push((e.tag.start, e.end, format!("<{p}f{ca}>{}</{p}f>", escape(&text))));
    }
    splice(xml, edits)
}

/// Rewrites every formula of a part, wherever the format keeps them.
fn map_formulas(xml: &str, f: &dyn Fn(&str) -> String) -> String {
    const TEXTS: [&str; 12] = ["f", "formula", "formula1", "formula2", "definedName", "calculatedColumnFormula", "totalsRowFormula", "FmlaLink", "FmlaRange", "FmlaPict", "FmlaTxbx", "FmlaGroup"];
    const ATTRS: [&str; 6] = ["textlink", "fmlaLink", "fmlaRange", "fmlaTxbx", "fmlaPict", "fmlaGroup"];
    let mut edits = Vec::new();
    let mut open: Option<Tag> = None;
    for t in tags(xml) {
        if t.kind != Kind::Close {
            let mut src = t.src.to_string();
            for a in ATTRS.into_iter().chain(if t.name == "hyperlink" { Some("location") } else { None }) {
                if let Some(v) = attr(&src, a) {
                    let new = f(&v);
                    if new != v { src = set_attr(&src, a, &new); }
                }
            }
            if src != t.src { edits.push((t.start, t.end, src)); }
        } else if let Some(o) = open {
            if o.name == t.name {
                let old = unescape(&xml[o.end..t.start]);
                let new = f(&old);
                if new != old { edits.push((o.end, t.start, escape(&new))); }
            }
        }
        open = if t.kind == Kind::Open && TEXTS.contains(&t.name) { Some(t) } else { None };
    }
    splice(xml, edits)
}

/// Parts in which formulas may refer to a sheet, with the sheet they belong to.
fn formula_parts(pkg: &mut Package, book: &Book) -> Result<Vec<(String, Option<String>)>, String> {
    let mut owner: HashMap<String, String> = HashMap::new();
    for s in &book.sheets {
        owner.insert(s.part.clone(), s.name.clone());
        for t in owned_parts(pkg, &s.part, "table")? { owner.insert(t, s.name.clone()); }
    }
    Ok(pkg.list().into_iter().filter(|n| {
        *n == book.part || owner.contains_key(n) || ["xl/charts/", "xl/drawings/", "xl/ctrlProps/", "xl/chartsheets/"].iter().any(|p| n.starts_with(p))
    }).filter(|n| (n.ends_with(".xml") || n.ends_with(".vml")) && !n.contains("/_rels/")).map(|n| { let o = owner.get(&n).cloned(); (n, o) }).collect())
}

/// Text of a part that Office may have written in an odd encoding (old
/// drawings): None when it cannot be edited.
fn part_text(pkg: &mut Package, name: &str) -> Result<Option<String>, String> {
    if name.ends_with(".vml") { return Ok(pkg.read(name)?.and_then(|b| String::from_utf8(b).ok())); }
    pkg.text(name)
}

fn check_structure(pkg: &mut Package, book: &Book) -> Result<(), String> {
    if pkg.list().iter().any(|n| n.starts_with("xl/revisions/")) {
        return Err("Ce classeur est partagé avec un suivi des modifications : ses lignes, colonnes et feuilles ne peuvent être changées que dans Excel.".into());
    }
    let xml = pkg.need(&book.part)?;
    if first(&xml, "workbookProtection").and_then(|e| e.attr("lockStructure")).is_some_and(|v| v == "1" || v == "true") {
        return Err("La structure de ce classeur est protégée dans Excel : retirez d’abord cette protection.".into());
    }
    Ok(())
}

/// Removes the containers left empty and corrects their count.
fn tidy(mut xml: String) -> String {
    for (parent, child) in [("mergeCells", "mergeCell"), ("dataValidations", "dataValidation"), ("hyperlinks", "hyperlink"), ("cols", "col"), ("rowBreaks", "brk"), ("colBreaks", "brk"),
        ("protectedRanges", "protectedRange"), ("ignoredErrors", "ignoredError"), ("cellWatches", "cellWatch"), ("tableParts", "tablePart")] {
        // The ones in extensions are never emptied by the callers.
        let Some(e) = elements(&xml, |n, d| n == parent && d == 1).into_iter().next() else { continue };
        let n = named(e.inner(&xml), child).len();
        let edit = if n == 0 { (e.tag.start, e.end, String::new()) } else if e.attr("count").is_some() { (e.tag.start, e.tag.end, set_attr(e.tag.src, "count", &n.to_string())) } else { continue };
        xml = splice(&xml, vec![edit]);
    }
    xml
}

pub fn remove_elements(xml: &str, mut gone: impl FnMut(&Elem) -> bool, names: &[&str]) -> String {
    let edits = elements(xml, |n, _| names.contains(&n)).iter().filter(|e| gone(e)).map(|e| (e.tag.start, e.end, String::new())).collect();
    tidy(splice(xml, edits))
}

fn line(op: &Shift) -> &'static str { if op.rows { "lignes" } else { "colonnes" } }

/// Moves the zero-based anchors of a drawing, or of the controls of a sheet.
fn move_anchors(xml: &str, op: &Shift) -> String {
    let (pos, off) = if op.rows { ("row", "rowOff") } else { ("col", "colOff") };
    let mut edits = Vec::new();
    for e in elements(xml, |n, _| n == "from" || n == "to") {
        let inner = e.inner(xml);
        let Some(p) = first(inner, pos) else { continue };
        let Ok(v) = unescape(p.inner(inner)).trim().parse::<i64>() else { continue };
        let new = op.one(v + 1);
        let at = e.tag.end;
        if new != Some(v + 1) {
            edits.push((at + p.tag.end, at + p.inner_end, (new.unwrap_or(op.at) - 1).to_string()));
            if new.is_none() { if let Some(o) = first(inner, off) { edits.push((at + o.tag.end, at + o.inner_end, "0".into())); } }
        }
    }
    splice(xml, edits)
}

/// Old-style drawings hold the frame of the comments.
fn move_vml(xml: &str, op: &Shift) -> String {
    let own = if op.rows { "Row" } else { "Column" };
    let mut edits = Vec::new();
    for shape in named(xml, "shape") {
        let inner = shape.inner(xml);
        let base = shape.tag.end;
        if let Some(p) = first(inner, own) {
            if let Ok(v) = p.inner(inner).trim().parse::<i64>() {
                match op.one(v + 1) {
                    None => { edits.push((shape.tag.start, shape.end, String::new())); continue; }
                    Some(n) => edits.push((base + p.tag.end, base + p.inner_end, (n - 1).to_string())),
                }
            }
        }
        if let Some(a) = first(inner, "Anchor") {
            let mut v: Vec<i64> = a.inner(inner).split(',').filter_map(|x| x.trim().parse().ok()).collect();
            if v.len() == 8 {
                for i in if op.rows { [2, 6] } else { [0, 4] } { v[i] = op.one(v[i] + 1).unwrap_or(op.at) - 1; }
                let t: Vec<String> = v.iter().map(i64::to_string).collect();
                edits.push((base + a.tag.end, base + a.inner_end, t.join(", ")));
            }
        }
    }
    splice(xml, edits)
}

/// Everything in the changed sheet that has a place in the grid.
fn move_grid(xml: &str, op: &Shift) -> Result<String, String> {
    let mut edits: Vec<(usize, usize, String)> = Vec::new();
    let mut filter: Option<(i64, i64)> = None;
    let mut skip_to = 0;
    for t in tags(xml) {
        if t.kind == Kind::Close || t.start < skip_to { continue; }
        let mut src = t.src.to_string();
        // Element to drop: its end is looked for below.
        let mut gone = false;
        let area = |src: &mut String, name: &str, gone: &mut bool| if let Some(v) = attr(src, name) {
            match op.areas(&v) { Some(n) => if n != v { *src = set_attr(src, name, &n) }, None => *gone = true }
        };
        match t.name {
            "row" if op.rows => {
                let r: i64 = attr(t.src, "r").and_then(|v| v.parse().ok()).unwrap_or(0);
                match op.one(r) { Some(n) => if n != r { src = set_attr(&src, "r", &n.to_string()) }, None => gone = true }
            }
            "row" => src = del_attr(&src, "spans"),
            "c" => area(&mut src, "r", &mut gone),
            "f" => {
                if let Some(b) = attr(t.src, "ref").as_deref().and_then(bounds) {
                    let (x, y) = if op.rows { (b.0, b.2) } else { (b.1, b.3) };
                    if op.cuts(x, y) { return Err(format!("Un calcul matriciel occupe ces {} : il ne peut pas être coupé en deux.", line(op))); }
                }
                let mut never = false;
                for a in ["ref", "r1", "r2"] { area(&mut src, a, &mut never); }
            }
            "col" => {
                if !op.rows {
                    let num = |k: &str| attr(t.src, k).and_then(|v| v.parse::<i64>().ok()).unwrap_or(1);
                    match op.span(num("min"), num("max")) {
                        Some((a, b)) => src = set_attr(&set_attr(&src, "min", &a.to_string()), "max", &b.to_string()),
                        None => gone = true,
                    }
                }
            }
            "mergeCell" => {
                area(&mut src, "ref", &mut gone);
                gone |= attr(&src, "ref").as_deref().and_then(bounds).is_some_and(|b| b.0 == b.2 && b.1 == b.3);
            }
            "autoFilter" => {
                filter = attr(t.src, "ref").as_deref().and_then(bounds).map(|b| (b.1, b.3));
                area(&mut src, "ref", &mut gone);
            }
            "filterColumn" if !op.rows => if let (Some((c1, _)), Some(id)) = (filter, attr(t.src, "colId").and_then(|v| v.parse::<i64>().ok())) {
                match (op.one(c1 + id), op.one(c1)) {
                    (Some(n), first) => src = set_attr(&src, "colId", &(n - first.unwrap_or(op.at)).to_string()),
                    _ => gone = true,
                }
            },
            "hyperlink" | "sortState" | "sortCondition" => area(&mut src, "ref", &mut gone),
            "conditionalFormatting" | "dataValidation" | "protectedRange" | "ignoredError" => area(&mut src, "sqref", &mut gone),
            "dimension" => { let mut lost = false; area(&mut src, "ref", &mut lost); if lost { src = set_attr(&src, "ref", "A1"); } }
            "selection" => { let mut never = false; area(&mut src, "sqref", &mut never); area(&mut src, "activeCell", &mut never); if never { src = del_attr(&del_attr(&src, "sqref"), "activeCell"); } }
            "pane" | "sheetView" | "customSheetView" => { let mut never = false; area(&mut src, "topLeftCell", &mut never); }
            "cellWatch" | "inputCells" => area(&mut src, "r", &mut gone),
            _ => {}
        }
        if gone {
            let end = if t.kind == Kind::Empty { t.end } else { elements(&xml[t.start..], |_, d| d == 0).first().map(|e| t.start + e.end).unwrap_or(t.end) };
            edits.push((t.start, end, String::new()));
            skip_to = end;
        } else if src != t.src {
            edits.push((t.start, t.end, src));
        }
    }
    let mut xml = splice(xml, edits);
    // Page breaks.
    if let Some(b) = first(&xml, if op.rows { "rowBreaks" } else { "colBreaks" }) {
        let edits = named(b.inner(&xml), "brk").iter().filter_map(|e| {
            let id: i64 = e.attr("id")?.parse().ok()?;
            let at = b.tag.end;
            Some((at + e.tag.start, at + e.end, match op.one(id) { Some(n) => set_attr(e.tag.src, "id", &n.to_string()), None => String::new() }))
        }).filter(|x| x.0 != x.1).collect();
        xml = splice(&xml, edits);
    }
    // Areas of the newer formats are written as text.
    let mut edits = Vec::new();
    for e in named(&xml, "sqref") {
        let old = unescape(e.inner(&xml));
        let new = op.areas(&old).ok_or_else(|| format!("Ces {} portent des mises en forme avancées d’Excel : supprimez-les dans Excel.", line(op)))?;
        if new != old { edits.push((e.tag.end, e.inner_end, new)); }
    }
    Ok(tidy(move_anchors(&splice(&xml, edits), op)))
}

fn check_tables(pkg: &mut Package, part: &str, op: &Shift) -> Result<(), String> {
    for t in owned_parts(pkg, part, "table")? {
        let xml = pkg.need(&t)?;
        let Some(e) = first(&xml, "table") else { continue };
        let Some(b) = e.attr("ref").as_deref().and_then(bounds) else { continue };
        let name = e.attr("displayName").or_else(|| e.attr("name")).unwrap_or_default();
        let count = |k: &str, d: i64| e.attr(k).and_then(|v| v.parse::<i64>().ok()).unwrap_or(d);
        let (head, total) = (count("headerRowCount", 1), count("totalsRowCount", 0));
        let (x, y) = if op.rows { (b.0, b.2) } else { (b.1, b.3) };
        let touched = if op.del { op.at <= y && op.at + op.n > x } else { op.at > x && op.at <= y };
        if !touched { continue; }
        let last = op.at + op.n - 1;
        let fine = op.rows && if op.del {
            op.at >= x + head && last <= y - total && (y - x + 1 - head - total) > last.min(y) - op.at + 1
        } else { op.at >= x + head };
        if !fine {
            return Err(format!("Le tableau « {} » occupe ces {} : cette modification doit être faite dans Excel.", name, line(op)));
        }
    }
    for t in owned_parts(pkg, part, "pivotTable")? {
        let xml = pkg.need(&t)?;
        let Some(e) = first(&xml, "location") else { continue };
        let Some(b) = e.attr("ref").as_deref().and_then(bounds) else { continue };
        let pages = named(&xml, "pageField").len() as i64;
        let (x, y) = if op.rows { ((b.0 - if pages > 0 { pages + 1 } else { 0 }).max(1), b.2) } else { (b.1, b.3) };
        if if op.del { op.at <= y && op.at + op.n > x } else { op.at > x && op.at <= y } {
            return Err(format!("Un tableau croisé dynamique occupe ces {} : cette modification doit être faite dans Excel.", line(op)));
        }
    }
    Ok(())
}

/// Inserts or deletes rows or columns of a sheet, in the whole workbook.
pub fn shift(pkg: &mut Package, book: &Book, sheet: usize, op: &Shift) -> Result<(), String> {
    if op.n < 1 || op.at < 1 { return Err("Lignes ou colonnes incorrectes.".into()); }
    check_structure(pkg, book)?;
    let (name, part) = (book.sheets[sheet].name.clone(), book.sheets[sheet].part.clone());
    check_tables(pkg, &part, op)?;
    let old = pkg.need(&part)?;
    if !op.del {
        let last = elements(&old, |n, _| n == if op.rows { "row" } else { "c" }).iter().filter_map(|e| {
            let r = e.attr("r")?;
            if op.rows { r.parse().ok() } else { bounds(&r).map(|b| b.1) }
        }).max().unwrap_or(0);
        if last + op.n > if op.rows { refs::MAX_ROW } else { refs::MAX_COL } {
            return Err(format!("Impossible d’insérer ces {} : la feuille est remplie jusqu’au bout.", line(op)));
        }
    }
    for (p, own) in formula_parts(pkg, book)? {
        let Some(xml) = part_text(pkg, &p)? else { continue };
        let mine = p == part;
        if !mine && !xml.contains('!') && !own.as_deref().is_some_and(|o| same_sheet(o, &name)) { continue; }
        let full = if own.is_some() && book.sheets.iter().any(|s| s.part == p) { unshare(&normalise(xml.clone()), None) } else { xml.clone() };
        let several = std::cell::Cell::new(false);
        let new = map_formulas(&full, &|f| { several.set(several.get() || refs::has_3d(f)); op.formula(f, own.as_deref(), &name) });
        if several.get() {
            return Err("Une formule additionne plusieurs feuilles à la fois (Feuil1:Feuil3!A1) : cette modification doit être faite dans Excel.".into());
        }
        let new = if mine { move_grid(&new, op)? } else { new };
        // Expanding shared formulas alone is not worth a change.
        if mine || new != full { pkg.update(&p, &xml, new); }
    }
    for t in owned_parts(pkg, &part, "table")? {
        let xml = pkg.need(&t)?;
        let new = edit_attr(&xml, &["table", "autoFilter", "sortState", "sortCondition"], "ref", |v| op.area(v));
        pkg.update(&t, &xml, new);
    }
    for t in owned_parts(pkg, &part, "pivotTable")? {
        let xml = pkg.need(&t)?;
        let new = edit_attr(&xml, &["location"], "ref", |v| op.area(v));
        pkg.update(&t, &xml, new);
    }
    for kind in ["comments", "threadedComment"] {
        for t in owned_parts(pkg, &part, kind)? {
            let xml = pkg.need(&t)?;
            let kept = remove_elements(&xml, |e| e.attr("ref").is_some_and(|r| op.area(&r).is_none()), &["comment", "threadedComment"]);
            let new = edit_attr(&kept, &["comment", "threadedComment"], "ref", |v| op.area(v));
            pkg.update(&t, &xml, new);
        }
    }
    for t in owned_parts(pkg, &part, "vmlDrawing")? {
        let Some(xml) = part_text(pkg, &t)? else { return Err("Les commentaires de cette feuille sont enregistrés dans un format ancien : cette modification doit être faite dans Excel.".into()) };
        let new = move_vml(&xml, op);
        pkg.update(&t, &xml, new);
    }
    for t in owned_parts(pkg, &part, "drawing")? {
        let xml = pkg.need(&t)?;
        let new = move_anchors(&xml, op);
        pkg.update(&t, &xml, new);
    }
    source_sheets(pkg, &part, |src| {
        if !attr(src, "sheet").is_some_and(|s| same_sheet(&s, &name)) { return None; }
        let r = attr(src, "ref")?;
        op.area(&r).map(|n| set_attr(src, "ref", &n))
    })
}

fn edit_attr(xml: &str, names: &[&str], key: &str, f: impl Fn(&str) -> Option<String>) -> String {
    let edits = tags(xml).filter(|t| t.kind != Kind::Close && names.contains(&t.name)).filter_map(|t| {
        let new = f(&attr(t.src, key)?)?;
        Some((t.start, t.end, set_attr(t.src, key, &new)))
    }).collect();
    splice(xml, edits)
}

/// Areas that pivot tables and consolidations read from.
fn source_sheets(pkg: &mut Package, sheet_part: &str, f: impl Fn(&str) -> Option<String>) -> Result<(), String> {
    let mut parts: Vec<String> = pkg.list().into_iter().filter(|n| n.contains("pivotCacheDefinition") && n.ends_with(".xml")).collect();
    parts.push(sheet_part.to_string());
    for p in parts {
        let Some(xml) = pkg.text(&p)? else { continue };
        let edits = tags(&xml).filter(|t| matches!(t.name, "worksheetSource" | "rangeSet" | "dataRef")).filter_map(|t| Some((t.start, t.end, f(t.src)?))).collect();
        let new = splice(&xml, edits);
        pkg.update(&p, &xml, new);
    }
    Ok(())
}

/// Renames, deletes and adds sheets. `wanted` gives, in order, the part of an
/// existing sheet or None, and its name. Returns the part of each.
pub fn set_sheets(pkg: &mut Package, book: &Book, wanted: &[(Option<String>, String)]) -> Result<Vec<String>, String> {
    let mut map: Vec<(String, Option<String>)> = Vec::new();
    for s in book.sheets.iter().filter(|s| s.grid) {
        match wanted.iter().find(|(p, _)| p.as_deref() == Some(&s.part)) {
            Some((_, n)) => if *n != s.name { map.push((s.name.clone(), Some(n.clone()))) },
            None => map.push((s.name.clone(), None)),
        }
    }
    if map.is_empty() && wanted.iter().all(|w| w.0.is_some()) {
        return Ok(wanted.iter().filter_map(|w| w.0.clone()).collect());
    }
    check_structure(pkg, book)?;
    let before = pkg.reachable()?;
    let gone: Vec<(usize, &BookSheet)> = book.sheets.iter().enumerate().filter(|(_, s)| map.iter().any(|m| m.1.is_none() && m.0 == s.name)).collect();
    for (_, s) in &gone {
        for (kind, what) in [("pivotTable", "un tableau croisé dynamique"), ("slicer", "des segments"), ("timeline", "une chronologie"), ("table", "un tableau structuré")] {
            if !owned_parts(pkg, &s.part, kind)?.is_empty() {
                return Err(format!("La feuille « {} » contient {} : supprimez-la dans Excel.", s.name, what));
            }
        }
    }
    if !map.is_empty() {
        for (p, _) in formula_parts(pkg, book)? {
            let Some(xml) = part_text(pkg, &p)? else { continue };
            if !xml.contains('!') { continue; }
            let several = std::cell::Cell::new(false);
            let new = map_formulas(&xml, &|f| { several.set(several.get() || refs::has_3d(f)); refs::rename_sheets(f, &map) });
            if several.get() && !gone.is_empty() {
                return Err("Une formule additionne plusieurs feuilles à la fois (Feuil1:Feuil3!A1) : supprimez la feuille dans Excel.".into());
            }
            pkg.update(&p, &xml, new);
        }
        for s in &book.sheets {
            source_sheets(pkg, &s.part, |src| {
                let old = attr(src, "sheet")?;
                let new = map.iter().find(|m| same_sheet(&m.0, &old))?.1.clone()?;
                Some(set_attr(src, "sheet", &new))
            })?;
        }
        // Links of pictures and shapes towards a cell.
        for n in pkg.list().into_iter().filter(|n| n.starts_with("xl/drawings/_rels/")) {
            let xml = pkg.need(&n)?;
            let new = edit_attr(&xml, &["Relationship"], "Target", |t| t.strip_prefix('#').filter(|t| !t.contains('%')).map(|t| format!("#{}", refs::rename_sheets(t, &map))));
            pkg.update(&n, &xml, new);
        }
    }
    let xml = pkg.need(&book.part)?;
    let list = elements(&xml, |n, d| n == "sheet" && d == 2);
    let mut edits = Vec::new();
    for (i, e) in list.iter().enumerate() {
        if gone.iter().any(|g| g.0 == i) { edits.push((e.tag.start, e.end, String::new())); continue; }
        if let Some((_, Some(n))) = map.iter().find(|m| e.attr("name").as_deref() == Some(&m.0)) { edits.push((e.tag.start, e.tag.end, set_attr(e.tag.src, "name", n))); }
    }
    let left = |i: usize| i - gone.iter().filter(|g| g.0 < i).count();
    for e in elements(&xml, |n, _| matches!(n, "definedName" | "workbookView")) {
        let num = |k: &str| e.attr(k).and_then(|v| v.parse::<usize>().ok());
        if e.tag.name == "definedName" {
            match num("localSheetId") {
                Some(i) if gone.iter().any(|g| g.0 == i) => edits.push((e.tag.start, e.end, String::new())),
                Some(i) if left(i) != i => edits.push((e.tag.start, e.tag.end, set_attr(e.tag.src, "localSheetId", &left(i).to_string()))),
                _ => {}
            }
        } else if !gone.is_empty() {
            let last = list.len() - gone.len();
            let mut src = e.tag.src.to_string();
            for k in ["activeTab", "firstSheet"] { if let Some(i) = num(k) { src = set_attr(&src, k, &left(i).min(last.saturating_sub(1)).to_string()); } }
            edits.push((e.tag.start, e.tag.end, src));
        }
    }
    let mut new = splice(&xml, edits);
    if let Some(d) = first(&new, "definedNames") { if named(&new, "definedName").is_empty() { new = splice(&new, vec![(d.tag.start, d.end, String::new())]); } }
    let kept: Vec<Elem> = elements(&new, |n, d| n == "sheet" && d == 2);
    if !gone.is_empty() && !kept.iter().any(|e| e.attr("state").is_none_or(|s| s == "visible")) && wanted.iter().all(|w| w.0.is_some()) {
        return Err("Un classeur doit garder au moins une feuille visible.".into());
    }
    if !gone.is_empty() && new.contains("customWorkbookView ") {
        return Err("Ce classeur contient des affichages personnalisés : supprimez la feuille dans Excel.".into());
    }
    pkg.set(&book.part, new);
    pkg.del_rels(&book.part, |r| gone.iter().any(|g| g.1.rid == r.id))?;

    let mut out = Vec::new();
    for (p, name) in wanted {
        if let Some(p) = p { out.push(p.clone()); continue; }
        let part = pkg.free_name("xl/worksheets/sheet", ".xml");
        let ns = root_namespace(&pkg.need(&book.part)?);
        pkg.add_part(&part, "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml",
            format!("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<worksheet xmlns=\"{ns}\" xmlns:r=\"{REL_NS}\"><sheetData/></worksheet>"))?;
        let rid = pkg.add_rel(&book.part, "worksheet", &part)?;
        let xml = pkg.need(&book.part)?;
        let id = elements(&xml, |n, d| n == "sheet" && d == 2).iter().filter_map(|e| e.attr("sheetId")?.parse::<u32>().ok()).max().unwrap_or(0) + 1;
        let holder = first(&xml, "sheets").ok_or("Classeur illisible : aucune feuille.")?;
        let new = append_to(&xml, &holder, &format!("<sheet name=\"{}\" sheetId=\"{id}\" r:id=\"{rid}\" xmlns:r=\"{REL_NS}\"/>", escape(name)));
        pkg.set(&book.part, new);
        out.push(part);
    }
    pkg.collect(&before)?;
    // The list of sheet names kept in the file properties is only a copy.
    if let Some(app) = pkg.text("docProps/app.xml")? {
        let new = remove_elements(&app, |_| true, &["HeadingPairs", "TitlesOfParts"]);
        pkg.update("docProps/app.xml", &app, new);
    }
    Ok(out)
}

pub fn root_namespace(xml: &str) -> String {
    let p = root_prefix(xml);
    let key = if p.is_empty() { "xmlns".to_string() } else { format!("xmlns:{}", p.trim_end_matches(':')) };
    tags(xml).next().and_then(|t| attr(t.src, &key)).unwrap_or_else(|| "http://schemas.openxmlformats.org/spreadsheetml/2006/main".into())
}

/// Removes the saved calculation order and asks for a full calculation when
/// the file is opened.
pub fn request_calculation(pkg: &mut Package, book: &Book) -> Result<(), String> {
    let chains: Vec<String> = pkg.rels(&book.part)?.into_iter().filter(|r| r.kind == "calcChain").map(|r| r.target).collect();
    pkg.del_rels(&book.part, |r| r.kind == "calcChain")?;
    pkg.drop_parts(&chains)?;
    let xml = pkg.need(&book.part)?;
    let new = match first(&xml, "calcPr") {
        Some(e) => splice(&xml, vec![(e.tag.start, e.tag.end, set_attr(e.tag.src, "fullCalcOnLoad", "1"))]),
        None => insert_child(&xml, &WORKBOOK_ORDER, "calcPr", "<calcPr fullCalcOnLoad=\"1\"/>"),
    };
    pkg.update(&book.part, &xml, new);
    Ok(())
}

/// Digital signatures of the whole file: a single changed byte breaks them.
pub fn is_signed(pkg: &mut Package) -> bool {
    pkg.list().iter().any(|n| n.starts_with("_xmlsignatures/")) || pkg.rel_of("", "origin").ok().flatten().is_some()
}

pub fn remove_signatures(pkg: &mut Package) -> Result<(), String> {
    let parts: Vec<String> = pkg.list().into_iter().filter(|n| n.starts_with("_xmlsignatures/")).collect();
    pkg.del_rels("", |r| r.kind == "origin" && r.target.starts_with("_xmlsignatures/"))?;
    pkg.drop_parts(&parts)
}
