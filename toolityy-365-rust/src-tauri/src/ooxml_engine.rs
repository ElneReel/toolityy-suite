use crate::calc_engine::{self, Literal, NumUnit};
use crate::sheet_refs;
use crate::xlsx_extras::{self, Extras};
use crate::xlsx_package::Package;
use crate::xlsx_save;
use crate::xlsx_structure::{self, Book};
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::File;
use std::io::{Cursor, Read, Write};
use std::path::Path;
use std::time::Instant;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

const XML_HEAD: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>";
const SHEET_NS: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

/// Control characters are forbidden in XML, even escaped: Word and Excel refuse
/// the whole file.
pub fn xml_escape(s: &str) -> String {
    s.chars()
        .filter(|c| matches!(c, '\t' | '\n' | '\r') || (*c >= ' ' && !matches!(c, '\u{fffe}' | '\u{ffff}')))
        .collect::<String>()
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn open_ooxml(p: &Path, kind: &str) -> Result<ZipArchive<File>, String> {
    let mut file = File::open(p).map_err(|e| format!("Ouverture {} impossible : {}", kind, e))?;
    let mut magic = [0u8; 4];
    if file.read(&mut magic).unwrap_or(0) == 4 && magic == [0xD0, 0xCF, 0x11, 0xE0] {
        return Err("ce fichier est protégé par un mot de passe, ou enregistré dans l’ancien format d’Office (97-2003). Enregistrez-le sans mot de passe au format actuel, puis réessayez.".into());
    }
    std::io::Seek::rewind(&mut file).map_err(|e| e.to_string())?;
    ZipArchive::new(file).map_err(|e| format!("Archive {} invalide : {}", kind, e))
}

/// Builds the archive in memory, then replaces the target in one step: a full
/// disk or a crash never destroys the file being overwritten.
pub fn pack<'a>(parts: impl IntoIterator<Item = (&'a str, &'a str)>) -> Result<Vec<u8>, String> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    for (name, data) in parts {
        zip.start_file(name, opts).map_err(|e| e.to_string())?;
        zip.write_all(data.as_bytes()).map_err(|e| e.to_string())?;
    }
    Ok(zip.finish().map_err(|e| e.to_string())?.into_inner())
}

fn write_package<'a>(path: &str, parts: impl IntoIterator<Item = (&'a str, &'a str)>) -> Result<u64, String> {
    let bytes = pack(parts)?;
    crate::store::write_atomic(Path::new(path), &bytes)?;
    Ok(bytes.len() as u64)
}

// =========================================================================
// 1. NATIVE RUST .DOCX READER & WRITER (Handles hundreds of pages in ms!)
// =========================================================================
#[derive(Debug, Serialize, Deserialize)]
pub struct DocxReadResult {
    pub title: String,
    pub html: String,
    pub fonts: Vec<String>,
    pub paragraph_count: usize,
    pub word_count: usize,
    pub elapsed_ms: u128,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct DocxBlock {
    pub kind: String, // "h1" | "h2" | "h3" | "p" | "li"
    pub text: String,
    #[serde(default)]
    pub font: String,
}

pub fn read_docx_native(path_str: &str) -> Result<DocxReadResult, String> {
    let t0 = Instant::now();
    let p = Path::new(path_str);
    let title = p.file_stem().and_then(|s| s.to_str()).unwrap_or("document").to_string();

    let mut zip = open_ooxml(p, ".docx")?;
    let mut doc_xml = String::new();
    zip.by_name("word/document.xml")
        .map_err(|_| "word/document.xml introuvable dans le .docx".to_string())?
        .read_to_string(&mut doc_xml)
        .map_err(|e| e.to_string())?;

    let mut found_fonts: Vec<String> = Vec::new();
    // Also inspect word/styles.xml for default document font
    let mut default_doc_font = String::new();
    if let Ok(mut sf) = zip.by_name("word/styles.xml") {
        let mut sxml = String::new();
        let _ = sf.read_to_string(&mut sxml);
        let mut sr = Reader::from_str(&sxml);
        let mut sbuf = Vec::new();
        loop {
            match sr.read_event_into(&mut sbuf) {
                Ok(Event::Empty(e)) | Ok(Event::Start(e)) if e.local_name().as_ref() == b"rFonts" => {
                    for attr in e.attributes().flatten() {
                        if matches!(attr.key.local_name().as_ref(), b"ascii" | b"hAnsi") {
                            let f = String::from_utf8_lossy(&attr.value).trim().to_string();
                            if !f.is_empty() {
                                if default_doc_font.is_empty() { default_doc_font = f.clone(); }
                                if !found_fonts.contains(&f) { found_fonts.push(f); }
                            }
                        }
                    }
                }
                Ok(Event::Eof) | Err(_) => break,
                _ => {}
            }
            sbuf.clear();
        }
    }

    let mut reader = Reader::from_str(&doc_xml);
    reader.config_mut().trim_text(false);

    let mut buf = Vec::new();
    let mut in_p = false;
    let mut in_t = false;
    let mut cur_text = String::new();
    let mut cur_tag = "p".to_string();
    let mut cur_font = String::new();
    let mut html = String::with_capacity(doc_xml.len() / 2);
    let mut paragraph_count = 0usize;
    let mut word_count = 0usize;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) => {
                let name = e.local_name();
                match name.as_ref() {
                    b"p" => {
                        in_p = true;
                        cur_text.clear();
                        cur_tag = "p".to_string();
                        cur_font.clear();
                    }
                    b"t" if in_p => {
                        in_t = true;
                    }
                    _ => {}
                }
            }
            Ok(Event::Empty(e)) => {
                let name = e.local_name();
                if in_p && name.as_ref() == b"pStyle" {
                    for attr in e.attributes().flatten() {
                        if attr.key.local_name().as_ref() == b"val" {
                            let val = String::from_utf8_lossy(&attr.value).to_ascii_lowercase();
                            if val.contains("heading1") || val.contains("titre1") || val == "title" {
                                cur_tag = "h1".into();
                            } else if val.contains("heading2") || val.contains("titre2") {
                                cur_tag = "h2".into();
                            } else if val.contains("heading3") || val.contains("titre3") {
                                cur_tag = "h3".into();
                            }
                        }
                    }
                } else if in_p && name.as_ref() == b"rFonts" {
                    for attr in e.attributes().flatten() {
                        if matches!(attr.key.local_name().as_ref(), b"ascii" | b"hAnsi") {
                            let f = String::from_utf8_lossy(&attr.value).trim().to_string();
                            if !f.is_empty() {
                                if cur_font.is_empty() { cur_font = f.clone(); }
                                if !found_fonts.contains(&f) { found_fonts.push(f); }
                            }
                        }
                    }
                } else if in_p && name.as_ref() == b"br" {
                    cur_text.push('\n');
                }
            }
            Ok(Event::Text(e)) if in_t => {
                if let Ok(t) = e.unescape() {
                    cur_text.push_str(&t);
                }
            }
            Ok(Event::End(e)) => {
                let name = e.local_name();
                if name.as_ref() == b"t" {
                    in_t = false;
                } else if name.as_ref() == b"p" && in_p {
                    in_p = false;
                    let trimmed = cur_text.trim();
                    if !trimmed.is_empty() {
                        paragraph_count += 1;
                        word_count += trimmed.split_whitespace().count();
                        let safe = html_escape(trimmed).replace('\n', "<br>");
                        let use_font = if !cur_font.is_empty() { cur_font.as_str() } else { default_doc_font.as_str() };
                        if !use_font.is_empty() {
                            html.push_str(&format!("<{0} style=\"font-family:'{1}', sans-serif;\">{2}</{0}>\n", cur_tag, html_escape(use_font), safe));
                        } else {
                            html.push_str(&format!("<{0}>{1}</{0}>\n", cur_tag, safe));
                        }
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("Erreur XML .docx : {}", e)),
            _ => {}
        }
        buf.clear();
    }

    if html.is_empty() {
        html = "<p></p>".into();
    }

    Ok(DocxReadResult {
        title,
        html,
        fonts: found_fonts,
        paragraph_count,
        word_count,
        elapsed_ms: t0.elapsed().as_millis(),
    })
}

pub fn write_docx_native(path_str: &str, blocks: Vec<DocxBlock>) -> Result<u64, String> {
    let mut body = String::new();
    for b in blocks {
        let style = match b.kind.as_str() {
            "h1" => "<w:pPr><w:pStyle w:val=\"Heading1\"/></w:pPr>",
            "h2" => "<w:pPr><w:pStyle w:val=\"Heading2\"/></w:pPr>",
            "h3" => "<w:pPr><w:pStyle w:val=\"Heading3\"/></w:pPr>",
            _ => "",
        };
        let rpr = if !b.font.trim().is_empty() {
            let f = xml_escape(b.font.trim());
            format!("<w:rPr><w:rFonts w:ascii=\"{0}\" w:hAnsi=\"{0}\"/></w:rPr>", f)
        } else {
            String::new()
        };
        let text = if b.kind == "li" {
            format!("• {}", b.text)
        } else {
            b.text
        };
        body.push_str(&format!(
            "<w:p>{}<w:r>{}<w:t xml:space=\"preserve\">{}</w:t></w:r></w:p>",
            style,
            rpr,
            xml_escape(&text)
        ));
    }

    let document_xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
        <w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">\
        <w:body>{}<w:sectPr><w:pgSz w:w=\"11906\" w:h=\"16838\"/><w:pgMar w:top=\"1440\" w:right=\"1440\" w:bottom=\"1440\" w:left=\"1440\"/></w:sectPr></w:body></w:document>",
        body
    );

    let styles_xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:rPr><w:b/><w:color w:val="1D4ED8"/><w:sz w:val="40"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:rPr><w:b/><w:color w:val="0F172A"/><w:sz w:val="30"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:rPr><w:b/><w:color w:val="334155"/><w:sz w:val="26"/></w:rPr></w:style>
</w:styles>"#;

    let content_types = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>"#;

    let root_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"#;

    let doc_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>"#;

    write_package(path_str, [
        ("[Content_Types].xml", content_types),
        ("_rels/.rels", root_rels),
        ("word/_rels/document.xml.rels", doc_rels),
        ("word/styles.xml", styles_xml),
        ("word/document.xml", document_xml.as_str()),
    ])
}

// =========================================================================
// 2. NATIVE RUST .XLSX READER & WRITER (Multi-sheet + Formulas!)
// =========================================================================
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SheetData {
    pub name: String,
    /// Raw contents: formulas start with "=", forced text with an apostrophe.
    pub cells: HashMap<String, String>,
    /// Number format codes, merged areas and column widths of an opened file.
    /// The page hands them back untouched so that they survive a save.
    #[serde(default)]
    pub formats: HashMap<String, String>,
    #[serde(default)]
    pub merges: Vec<String>,
    #[serde(default)]
    pub widths: Vec<(u32, u32, f64)>,
    /// Part of the opened file; none for a sheet added in the app.
    #[serde(default)]
    pub origin: Option<String>,
    /// Formulas that the app cannot calculate, with Excel's last result.
    #[serde(default)]
    pub cached: HashMap<String, (String, String)>,
    /// Blocks of cells calculated together: they cannot be changed in part.
    #[serde(default)]
    pub locked: Vec<String>,
    /// The sheet is hidden in Excel.
    #[serde(default)]
    pub concealed: bool,
    #[serde(default)]
    pub extras: Extras,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct XlsxReadResult {
    pub title: String,
    pub sheets: Vec<SheetData>,
    pub total_cells: usize,
    pub elapsed_ms: u128,
    /// What would be lost if the copy of the original disappeared before the
    /// workbook is saved.
    #[serde(default)]
    pub warnings: Vec<String>,
    /// What the user should know about this file.
    #[serde(default)]
    pub notes: Vec<String>,
    /// Defined names, and what they stand for.
    #[serde(default)]
    pub names: HashMap<String, String>,
    /// Copy of the original from which the workbook is saved.
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub macros: bool,
}

type Zip = ZipArchive<File>;

fn read_part(zip: &mut Zip, name: &str) -> Result<Option<String>, String> {
    let mut f = match zip.by_name(name) {
        Ok(f) => f,
        Err(zip::result::ZipError::FileNotFound) => return Ok(None),
        Err(e) => return Err(format!("Fichier endommagé ({}) : {}", name, e)),
    };
    let mut s = String::new();
    f.read_to_string(&mut s).map_err(|e| format!("Fichier endommagé ({}) : {}", name, e))?;
    Ok(Some(s))
}

/// Unescaped attribute, looked up by its local name.
fn attr(e: &BytesStart, name: &str) -> Option<String> {
    e.attributes()
        .flatten()
        .find(|a| a.key.local_name().as_ref() == name.as_bytes())
        .map(|a| a.unescape_value().map(|v| v.to_string()).unwrap_or_else(|_| String::from_utf8_lossy(&a.value).to_string()))
}

fn xml_error(part: &str, e: impl std::fmt::Display) -> String {
    format!("Fichier endommagé ({}) : {}", part, e)
}

fn read_shared_strings(xml: &str) -> Result<(Vec<String>, bool), String> {
    let mut out = Vec::new();
    let mut rich = false;
    let mut r = Reader::from_str(xml);
    let (mut in_t, mut phonetic, mut cur) = (false, false, String::new());
    loop {
        match r.read_event().map_err(|e| xml_error("sharedStrings.xml", e))? {
            Event::Start(e) => match e.local_name().as_ref() {
                b"si" => cur.clear(),
                b"rPh" => phonetic = true,
                b"rPr" => rich = true,
                b"t" => in_t = !phonetic,
                _ => {}
            },
            // An empty entry still counts: skipping it would shift every text
            // that follows.
            Event::Empty(e) if e.local_name().as_ref() == b"si" => out.push(String::new()),
            Event::Text(t) if in_t => cur.push_str(&t.unescape().map_err(|e| xml_error("sharedStrings.xml", e))?),
            Event::CData(t) if in_t => cur.push_str(&String::from_utf8_lossy(&t)),
            Event::End(e) => match e.local_name().as_ref() {
                b"t" => in_t = false,
                b"rPh" => phonetic = false,
                b"si" => out.push(std::mem::take(&mut cur)),
                _ => {}
            },
            Event::Eof => break,
            _ => {}
        }
    }
    Ok((out, rich))
}

pub fn builtin_format(id: u32) -> &'static str {
    match id {
        1 => "0",
        2 => "0.00",
        3 => "#,##0",
        4 => "#,##0.00",
        9 => "0%",
        10 => "0.00%",
        11 => "0.00E+00",
        14 => "dd/mm/yyyy",
        15 => "d-mmm-yy",
        16 => "d-mmm",
        17 => "mmm-yy",
        18 | 20 => "h:mm",
        19 | 21 => "h:mm:ss",
        22 => "dd/mm/yyyy h:mm",
        37 | 38 => "#,##0",
        39 | 40 => "#,##0.00",
        45 => "mm:ss",
        46 => "[h]:mm:ss",
        49 => "@",
        _ => "",
    }
}

/// Number format of each cell style, and whether the workbook uses colours,
/// borders or fonts of its own.
fn read_styles(xml: &str) -> Result<(Vec<String>, bool), String> {
    let mut codes: HashMap<u32, String> = HashMap::new();
    let mut formats = Vec::new();
    let mut in_xfs = false;
    let mut styled = false;
    let mut r = Reader::from_str(xml);
    loop {
        match r.read_event().map_err(|e| xml_error("styles.xml", e))? {
            Event::Start(e) | Event::Empty(e) => match e.local_name().as_ref() {
                b"numFmt" => {
                    if let (Some(id), Some(code)) = (attr(&e, "numFmtId").and_then(|v| v.parse().ok()), attr(&e, "formatCode")) {
                        codes.insert(id, code);
                    }
                }
                b"cellXfs" => in_xfs = true,
                b"xf" if in_xfs => {
                    let id = attr(&e, "numFmtId").and_then(|v| v.parse::<u32>().ok()).unwrap_or(0);
                    let code = codes.get(&id).cloned().unwrap_or_else(|| builtin_format(id).to_string());
                    formats.push(if code.eq_ignore_ascii_case("general") { String::new() } else { code });
                    styled |= ["fontId", "fillId", "borderId"].iter().any(|k| attr(&e, k).is_some_and(|v| v != "0"));
                }
                _ => {}
            },
            Event::End(e) if e.local_name().as_ref() == b"cellXfs" => in_xfs = false,
            Event::Eof => break,
            _ => {}
        }
    }
    Ok((formats, styled))
}

/// Number format of each cell style.
pub fn format_codes(xml: &str) -> Result<Vec<String>, String> {
    read_styles(xml).map(|x| x.0)
}

/// Format code without its quoted texts, colours and escaped characters.
fn bare_format(code: &str) -> String {
    let mut out = String::new();
    let mut it = code.chars();
    while let Some(c) = it.next() {
        match c {
            '"' => { it.by_ref().find(|x| *x == '"'); }
            '[' => {
                let tag: String = it.by_ref().take_while(|x| *x != ']').collect();
                if matches!(tag.to_ascii_lowercase().as_str(), "h" | "hh" | "m" | "mm" | "s" | "ss") { out.push_str(&tag); }
            }
            '\\' | '_' | '*' => { it.next(); }
            _ => out.push(c.to_ascii_lowercase()),
        }
    }
    out
}

fn is_date_format(code: &str) -> bool {
    !code.is_empty() && bare_format(code).contains(['y', 'd', 'h', 's', 'm'])
}

fn number_to_raw(n: f64) -> String {
    if n.abs() >= 1e15 || (n != 0.0 && n.abs() < 1e-7) { format!("{:e}", n) } else { n.to_string() }.replace('.', ",")
}

/// Raw content of a numeric cell, as a French user would type it.
fn numeric_cell(v: &str, format: &str, date1904: bool) -> String {
    let Ok(n) = v.trim().parse::<f64>() else { return calc_engine::text_to_raw(v) };
    if is_date_format(format) {
        let serial = if date1904 { n + 1462.0 } else { n };
        let shown = calc_engine::format_serial_date(serial);
        if calc_engine::parse_date_literal(&shown).is_some_and(|back| (back - serial).abs() < 1e-6) {
            return shown;
        }
    } else if bare_format(format).contains('%') {
        let pct = (n * 100.0 * 1e10).round() / 1e10;
        return format!("{}%", number_to_raw(pct));
    }
    number_to_raw(n)
}

/// '[' is only used by links to other workbooks and by table columns: both rely
/// on parts of the file that are not kept.
fn needs_missing_part(formula: &str) -> bool {
    let mut quote = false;
    formula.chars().any(|c| {
        if c == '"' { quote = !quote; }
        c == '[' && !quote
    })
}

#[derive(Default)]
struct Losses(Vec<String>);

impl Losses {
    fn add(&mut self, what: &str) {
        if !self.0.iter().any(|x| x == what) { self.0.push(what.to_string()); }
    }
}

struct Shared<'a> { strings: &'a [String], styles: &'a [String], date1904: bool, names: &'a HashMap<String, String> }

fn read_worksheet(xml: &str, part: &str, name: String, book: &Shared, losses: &mut Losses) -> Result<SheetData, String> {
    let (strings, styles, date1904) = (book.strings, book.styles, book.date1904);
    let mut sheet = SheetData { name, ..Default::default() };
    let mut shared: HashMap<String, (String, i64, i64)> = HashMap::new();
    let mut r = Reader::from_str(xml);
    let (mut row, mut col) = (0usize, 0usize); // one-based position of the current cell
    let (mut in_f, mut in_v, mut in_t, mut phonetic, mut in_cell) = (false, false, false, false, false);
    let (mut c_type, mut c_style, mut c_f, mut c_v) = (String::new(), 0usize, String::new(), String::new());
    let (mut f_type, mut f_si, mut f_ref, mut c_dynamic) = (String::new(), String::new(), String::new(), false);
    // Areas filled by a formula that the app calculates itself.
    let mut filled: Vec<(i64, i64, i64, i64)> = Vec::new();
    let mut depth_ext = false;
    loop {
        let ev = r.read_event().map_err(|e| xml_error(part, e))?;
        let is_empty_tag = matches!(ev, Event::Empty(_));
        match ev {
            Event::Start(e) | Event::Empty(e) => match e.local_name().as_ref() {
                b"row" => {
                    row = attr(&e, "r").and_then(|v| v.parse().ok()).unwrap_or(row + 1);
                    col = 0;
                }
                b"c" => {
                    match attr(&e, "r").and_then(|v| calc_engine::parse_cell_ref(&v)) {
                        Some((rr, cc)) => { row = rr + 1; col = cc + 1; }
                        None => col += 1,
                    }
                    c_type = attr(&e, "t").unwrap_or_default();
                    c_style = attr(&e, "s").and_then(|v| v.parse().ok()).unwrap_or(0);
                    c_f.clear();
                    c_v.clear();
                    f_type.clear();
                    f_si.clear();
                    f_ref.clear();
                    c_dynamic = attr(&e, "cm").is_some();
                    in_cell = !is_empty_tag;
                }
                b"f" if in_cell => {
                    f_type = attr(&e, "t").unwrap_or_default();
                    f_si = attr(&e, "si").unwrap_or_default();
                    f_ref = attr(&e, "ref").unwrap_or_default();
                    in_f = !is_empty_tag;
                }
                b"v" if in_cell => in_v = !is_empty_tag,
                b"rPh" => phonetic = !is_empty_tag,
                b"t" if in_cell => in_t = !is_empty_tag && !phonetic,
                b"mergeCell" => sheet.merges.extend(attr(&e, "ref")),
                b"col" => {
                    let num = |k: &str| attr(&e, k).and_then(|v| v.parse::<f64>().ok());
                    if let (Some(a), Some(b), Some(w)) = (num("min"), num("max"), num("width")) {
                        sheet.widths.push((a as u32, b as u32, w));
                    }
                }
                b"extLst" => depth_ext = !is_empty_tag,
                _ if depth_ext => {}
                b"conditionalFormatting" => losses.add("mise en forme conditionnelle"),
                b"dataValidation" => losses.add("listes déroulantes et règles de saisie"),
                b"hyperlink" => losses.add("liens hypertexte"),
                b"autoFilter" => losses.add("filtres"),
                b"pane" => losses.add("volets figés"),
                b"sheetProtection" => losses.add("protection des feuilles"),
                _ => {}
            },
            Event::Text(t) if in_f || in_v || in_t => {
                let s = t.unescape().map_err(|e| xml_error(part, e))?;
                if in_f { c_f.push_str(&s) } else { c_v.push_str(&s) }
            }
            Event::CData(t) if in_f || in_v || in_t => {
                let s = String::from_utf8_lossy(&t).to_string();
                if in_f { c_f.push_str(&s) } else { c_v.push_str(&s) }
            }
            Event::End(e) => match e.local_name().as_ref() {
                b"f" => in_f = false,
                b"v" => in_v = false,
                b"t" => in_t = false,
                b"rPh" => phonetic = false,
                b"extLst" => depth_ext = false,
                b"c" if in_cell => {
                    in_cell = false;
                    let format = styles.get(c_style).map(String::as_str).unwrap_or("");
                    let mut formula = None;
                    if !c_f.is_empty() {
                        if f_type == "shared" {
                            shared.insert(f_si.clone(), (c_f.clone(), row as i64, col as i64));
                        }
                        formula = Some(c_f.clone());
                    } else if f_type == "shared" {
                        formula = shared.get(&f_si).map(|(f, r0, c0)| sheet_refs::offset(f, row as i64 - r0, col as i64 - c0));
                    }
                    if formula.as_deref().is_some_and(needs_missing_part) {
                        losses.add("formules liées à un autre classeur ou à un tableau structuré (remplacées par leur résultat)");
                    }
                    let here = (row as i64, col as i64);
                    if formula.is_none() && filled.iter().any(|b| (b.0..=b.2).contains(&here.0) && (b.1..=b.3).contains(&here.1)) { continue; }
                    let key = format!("{}{}", calc_engine::index_to_col(col - 1), row);
                    let formula = formula.map(|f| format!("={}", calc_engine::formula_from_xlsx(&f)));
                    let mut calculable = formula.as_deref().is_some_and(|f| calc_engine::can_calculate(&f[1..], book.names));
                    let area = if f_type == "array" || f_type == "dataTable" { sheet_refs::bounds(&f_ref).filter(|b| b.0 != b.2 || b.1 != b.3) } else { None };
                    if let Some(b) = area {
                        if calculable && c_dynamic { filled.push(b); } else { calculable = false; sheet.locked.push(f_ref.clone()); }
                    }
                    let value = || match c_type.as_str() {
                            "s" => {
                                let i = c_v.trim().parse::<usize>().ok();
                                calc_engine::text_to_raw(i.and_then(|i| strings.get(i)).map(String::as_str).unwrap_or(""))
                            }
                            "str" | "inlineStr" => calc_engine::text_to_raw(&c_v),
                            "b" => if c_v.trim() == "1" { "VRAI".into() } else { "FAUX".into() },
                            "e" => c_v.clone(),
                            "d" => c_v.trim().trim_end_matches("T00:00:00").replace('T', " "),
                            _ if c_v.is_empty() => String::new(),
                            _ => numeric_cell(&c_v, format, date1904),
                        };
                    let raw = match formula {
                        Some(f) => {
                            if !calculable { sheet.cached.insert(key.clone(), (f.clone(), value())); }
                            f
                        }
                        None => value(),
                    };
                    if !raw.is_empty() {
                        if !format.is_empty() && format != "@" {
                            sheet.formats.insert(key.clone(), format.to_string());
                        }
                        sheet.cells.insert(key, raw);
                    }
                }
                _ => {}
            },
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(sheet)
}

pub fn read_xlsx_native(path_str: &str) -> Result<XlsxReadResult, String> {
    read_xlsx_bytes(std::fs::read(path_str).map_err(|e| format!("Ouverture .xlsx impossible : {}", e))?, path_str)
}

/// Opens a workbook and keeps a copy of it, from which it will be saved.
pub fn open_xlsx(path_str: &str) -> Result<XlsxReadResult, String> {
    let bytes = std::fs::read(path_str).map_err(|e| format!("Ouverture .xlsx impossible : {}", e))?;
    let token = xlsx_save::keep_original(&bytes);
    let mut res = read_xlsx_bytes(bytes, path_str)?;
    match token {
        Ok(t) => res.source = Some(t),
        Err(e) => eprintln!("{e}"),
    }
    Ok(res)
}

/// Defined names. A name used by several sheets for different things is left
/// out: Excel's results are shown for the formulas that need it.
fn read_names(xml: &str) -> HashMap<String, String> {
    let mut all: HashMap<String, Option<(bool, String)>> = HashMap::new();
    for e in crate::xlsx_package::named(xml, "definedName") {
        let Some(name) = e.attr("name").filter(|n| !n.starts_with("_xlnm.")) else { continue };
        let def = calc_engine::formula_from_xlsx(&crate::xlsx_package::unescape(e.inner(xml)));
        let local = e.attr("localSheetId").is_some();
        match all.entry(name) {
            std::collections::hash_map::Entry::Vacant(v) => { v.insert(Some((local, format!("={def}")))); }
            std::collections::hash_map::Entry::Occupied(mut o) => { o.insert(None); }
        }
    }
    all.into_iter().filter_map(|(k, v)| Some((k, v?.1))).collect()
}

/// Sheets of a package, with the names of the workbook.
pub fn read_book(pkg: &mut Package, book: &Book) -> Result<(Vec<SheetData>, HashMap<String, String>), String> {
    let (sheets, names, _) = read_book_with(pkg, book)?;
    Ok((sheets, names))
}

fn read_book_with(pkg: &mut Package, book: &Book) -> Result<(Vec<SheetData>, HashMap<String, String>, Losses), String> {
    let mut losses = Losses::default();
    let (strings, rich) = match pkg.text(&book.strings)? {
        Some(xml) => read_shared_strings(&xml)?,
        None => (Vec::new(), false),
    };
    let styles_xml = pkg.text(&book.styles)?.unwrap_or_default();
    let (styles, styled) = read_styles(&styles_xml)?;
    if rich || styled {
        losses.add("couleurs, polices et bordures des cellules");
    }
    let dxfs = xlsx_extras::read_dxfs(&styles_xml);
    let wb = pkg.need(&book.part)?;
    let names = read_names(&wb);
    let pivots = xlsx_extras::read_pivots(pkg)?;
    if wb.contains("definedName ") { losses.add("noms définis (les formules qui les utilisent ne fonctionneront plus)"); }
    let list = pkg.list();
    for (prefix, what) in [
        ("xl/charts/", "graphiques"),
        ("xl/media/", "images"),
        ("xl/comments", "commentaires"),
        ("xl/threadedComments/", "commentaires"),
        ("xl/pivotTables/", "tableaux croisés dynamiques"),
        ("xl/tables/", "tableaux structurés"),
        ("xl/chartsheets/", "feuilles de graphique"),
        ("xl/vbaProject", "macros"),
    ] {
        if list.iter().any(|n| n.starts_with(prefix)) { losses.add(what); }
    }
    let shared = Shared { strings: &strings, styles: &styles, date1904: book.date1904, names: &names };
    let mut sheets = Vec::new();
    for s in book.sheets.iter().filter(|s| s.grid) {
        let xml = pkg.text(&s.part)?.ok_or_else(|| format!("Classeur incomplet : la feuille « {} » est introuvable.", s.name))?;
        let mut sheet = read_worksheet(&xml, &s.part, s.name.clone(), &shared, &mut losses)?;
        let xml = xlsx_structure::normalise(xml);
        sheet.extras = xlsx_extras::read_extras(&xml, &dxfs);
        sheet.extras.charts = xlsx_extras::read_charts(pkg, &s.part)?;
        sheet.extras.pivot = pivots.get(&s.name).cloned();
        sheet.origin = Some(s.part.clone());
        sheet.concealed = s.concealed;
        if s.concealed { losses.add("feuilles masquées (elles seront visibles)"); }
        sheets.push(sheet);
    }
    Ok((sheets, names, losses))
}

fn read_xlsx_bytes(bytes: Vec<u8>, path_str: &str) -> Result<XlsxReadResult, String> {
    let t0 = Instant::now();
    let title = Path::new(path_str).file_stem().and_then(|s| s.to_str()).unwrap_or("classeur").to_string();
    let mut pkg = Package::open(bytes)?;
    let book = xlsx_structure::load_book(&mut pkg)?;
    let (mut sheets, names, losses) = read_book_with(&mut pkg, &book)?;
    if sheets.is_empty() {
        if !book.sheets.is_empty() { return Err("Ce classeur ne contient que des feuilles de graphique.".into()); }
        sheets.push(SheetData { name: "Feuille 1".into(), ..Default::default() });
    }
    let mut notes = Vec::new();
    if xlsx_structure::is_signed(&mut pkg) { notes.push("Ce classeur est signé numériquement : la signature sera retirée si vous le modifiez.".to_string()); }
    let known: usize = sheets.iter().map(|s| s.cached.len()).sum();
    if known > 0 { notes.push(format!("{} formule(s) que Toolityy ne calcule pas montrent le dernier résultat d’Excel.", known)); }
    let macros = pkg.content_types()?.iter().any(|(n, t)| n.eq_ignore_ascii_case(&book.part) && t.contains("macroEnabled"));

    Ok(XlsxReadResult {
        title,
        total_cells: sheets.iter().map(|s| s.cells.len()).sum(),
        sheets,
        elapsed_ms: t0.elapsed().as_millis(),
        warnings: losses.0,
        notes,
        names,
        source: None,
        macros,
    })
}

/// Excel refuses a workbook whose sheet names are empty, too long, duplicated
/// or contain one of []:*?/\
pub fn safe_sheet_names(sheets: &[SheetData]) -> Vec<String> {
    let mut used: Vec<String> = Vec::new();
    let mut out = Vec::new();
    for (i, sh) in sheets.iter().enumerate() {
        let cleaned: String = sh.name.chars().map(|c| if "[]:*?/\\".contains(c) || c.is_control() { '-' } else { c }).take(31).collect();
        let base = match cleaned.trim().trim_matches('\'') { "" => format!("Feuille {}", i + 1), s => s.to_string() };
        let mut name = base.clone();
        let mut n = 2;
        while used.contains(&name.to_lowercase()) {
            let suffix = format!(" ({})", n);
            name = base.chars().take(31 - suffix.len()).collect::<String>() + &suffix;
            n += 1;
        }
        used.push(name.to_lowercase());
        out.push(name);
    }
    out
}

fn default_format(lit: &Literal, raw: &str) -> &'static str {
    match lit {
        Literal::Number(_, NumUnit::Percent) if raw.contains([',', '.']) => "0.00%",
        Literal::Number(_, NumUnit::Percent) => "0%",
        Literal::Number(_, NumUnit::Euro) => "#,##0.00\\ \"€\"",
        Literal::Date(d) if d.fract() != 0.0 => "dd/mm/yyyy hh:mm",
        Literal::Date(_) => "dd/mm/yyyy",
        _ => "",
    }
}

/// Keeps the format of the original cell as long as it suits its new content.
pub fn pick_format<'a>(kept: &'a str, lit: &Literal, raw: &str) -> &'a str {
    let suits = match lit {
        Literal::Date(_) => is_date_format(kept),
        Literal::Number(n, unit) => {
            !kept.is_empty() && (!is_date_format(kept) || n.fract() != 0.0) && (*unit != NumUnit::Percent || kept.contains('%'))
        }
        _ => true,
    };
    if suits { kept } else { default_format(lit, raw) }
}

#[cfg(test)]
pub fn write_xlsx_native(path_str: &str, sheets: Vec<SheetData>) -> Result<u64, String> {
    let bytes = new_workbook(&sheets)?;
    crate::store::write_atomic(Path::new(path_str), &bytes)?;
    Ok(bytes.len() as u64)
}

/// A workbook written in full, without any original.
pub fn new_workbook(sheets: &[SheetData]) -> Result<Vec<u8>, String> {
    let single = [SheetData { name: "Feuille 1".into(), ..Default::default() }];
    let safe_sheets: &[SheetData] = if sheets.is_empty() { &single } else { sheets };
    let names = safe_sheet_names(safe_sheets);
    // The formulas know the sheets under the names of the page.
    let results = calc_engine::evaluate_book(xlsx_save::inputs(safe_sheets), HashMap::new());
    let mut dynamic = false;
    let mut formats: Vec<String> = vec![String::new()];
    let mut ct_overrides = String::new();
    let mut wb_sheets = String::new();
    let mut wb_rels = String::new();
    let mut parts: Vec<(String, String)> = Vec::new();

    for (idx, sh) in safe_sheets.iter().enumerate() {
        let sid = idx + 1;
        ct_overrides.push_str(&format!(
            "<Override PartName=\"/xl/worksheets/sheet{0}.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/>",
            sid
        ));
        wb_sheets.push_str(&format!("<sheet name=\"{}\" sheetId=\"{1}\" r:id=\"rId{1}\"/>", xml_escape(&names[idx]), sid));
        wb_rels.push_str(&format!(
            "<Relationship Id=\"rId{0}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet{0}.xml\"/>",
            sid
        ));

        // Results are stored next to the formulas: previews and phones do not
        // recalculate.
        let sheet_id = idx as u32;
        // Cells filled by the formula of another one.
        let filled: Vec<((usize, usize), String)> = results.filled.keys().filter(|k| k.0 == sheet_id).map(|k| ((k.1 as usize, k.2 as usize), String::new())).collect();
        let mut cells: Vec<(usize, usize, &String, &String)> = sh
            .cells
            .iter()
            .filter(|(_, v)| !v.is_empty())
            .filter_map(|(k, v)| calc_engine::parse_cell_ref(k).map(|(r, c)| (r, c, k, v)))
            .collect();
        cells.extend(filled.iter().map(|x| (x.0 .0, x.0 .1, &x.1, &x.1)));
        cells.sort_by_key(|x| (x.0, x.1));

        let mut rows = String::new();
        let mut open_row = None;
        // Excel shows ######## when a number or a date is wider than its column.
        let mut needed: std::collections::BTreeMap<u32, usize> = Default::default();
        let mut need = |c: usize, code: &str, n: f64| {
            let len = if is_date_format(code) { code.len() + 2 } else if code.is_empty() { 0 } else { format!("{:.0}", n).len() * 4 / 3 + 7 };
            let w = needed.entry(c as u32 + 1).or_default();
            *w = (*w).max(len);
        };
        for (r, c, key, raw) in cells {
            if open_row != Some(r) {
                if open_row.is_some() { rows.push_str("</row>"); }
                rows.push_str(&format!("<row r=\"{}\">", r + 1));
                open_row = Some(r);
            }
            let cell_ref = format!("{}{}", calc_engine::index_to_col(c), r + 1);
            let kept = sh.formats.get(key).map(String::as_str).unwrap_or("");
            if let Some(v) = results.filled.get(&(sheet_id, r as u32, c as u32)).filter(|_| raw.is_empty()) {
                let s = formats.iter().position(|f| f == pick_format("", v, "")).unwrap_or_else(|| { formats.push(pick_format("", v, "").to_string()); formats.len() - 1 });
                rows.push_str(&xlsx_save::literal_xml(&cell_ref, s as u32, v, false)?);
                continue;
            }
            let known = sh.cached.get(key).filter(|k| k.0 == *raw).map(|k| &k.1);
            // A link to another file or to a table is lost: its value stays.
            let raw = match known { Some(v) if needs_missing_part(raw) => v, _ => raw };
            if let Some(expr) = raw.trim_start().strip_prefix('=') {
                if let Some(formula) = calc_engine::formula_to_xlsx(expr) {
                    let out = results.formulas.get(&(sheet_id, r as u32, c as u32));
                    let known = known.map(|v| calc_engine::classify_literal(v));
                    let result = known.as_ref().or(out.map(|o| &o.value));
                    let code = match result {
                        Some(l @ Literal::Date(_)) => pick_format(kept, l, ""),
                        _ => kept,
                    };
                    if let Some(Literal::Number(n, _) | Literal::Date(n)) = result { need(c, code, *n); }
                    let s = formats.iter().position(|f| f == code).unwrap_or_else(|| { formats.push(code.to_string()); formats.len() - 1 });
                    let block = out.and_then(|o| o.block);
                    dynamic |= block.is_some();
                    rows.push_str(&xlsx_save::formula_xml(&cell_ref, s as u32, &formula, result, block, Some(1), false));
                    continue;
                }
            }
            let lit = if raw.trim_start().starts_with('=') { Literal::Text(raw.clone()) } else { calc_engine::classify_literal(raw) };
            let code = pick_format(kept, &lit, raw);
            if let Literal::Number(n, _) | Literal::Date(n) = &lit { need(c, code, *n); }
            let s = formats.iter().position(|f| f == code).unwrap_or_else(|| { formats.push(code.to_string()); formats.len() - 1 });
            rows.push_str(&xlsx_save::literal_xml(&cell_ref, s as u32, &lit, false)?);
        }
        if open_row.is_some() { rows.push_str("</row>"); }

        let mut cols = String::new();
        let mut last = 0;
        let mut widths = sh.widths.clone();
        for (c, len) in needed {
            if len > 8 && !widths.iter().any(|(a, b, _)| (*a..=*b).contains(&c)) { widths.push((c, c, len.min(60) as f64)); }
        }
        widths.sort_by_key(|x| x.0);
        for (a, b, w) in &widths {
            if *a > last && b >= a && *b <= 16_384 && w.is_finite() && (0.0..=255.0).contains(w) {
                cols.push_str(&format!("<col min=\"{}\" max=\"{}\" width=\"{}\" customWidth=\"1\"/>", a, b, w));
                last = *b;
            }
        }
        if !cols.is_empty() { cols = format!("<cols>{}</cols>", cols); }
        let merges: Vec<String> = sh
            .merges
            .iter()
            .filter(|m| m.split_once(':').is_some_and(|(a, b)| calc_engine::parse_cell_ref(a).is_some() && calc_engine::parse_cell_ref(b).is_some()))
            .map(|m| format!("<mergeCell ref=\"{}\"/>", xml_escape(m)))
            .collect();
        let merges = if merges.is_empty() { String::new() } else { format!("<mergeCells count=\"{}\">{}</mergeCells>", merges.len(), merges.concat()) };

        parts.push((
            format!("xl/worksheets/sheet{}.xml", sid),
            format!("{}<worksheet xmlns=\"{}\">{}<sheetData>{}</sheetData>{}</worksheet>", XML_HEAD, SHEET_NS, cols, rows, merges),
        ));
    }

    let num_fmts: String = formats.iter().enumerate().skip(1).map(|(i, f)| format!("<numFmt numFmtId=\"{}\" formatCode=\"{}\"/>", 163 + i, xml_escape(f))).collect();
    let xfs: String = (0..formats.len())
        .map(|i| if i == 0 {
            "<xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\"/>".to_string()
        } else {
            format!("<xf numFmtId=\"{}\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\" applyNumberFormat=\"1\"/>", 163 + i)
        })
        .collect();
    let styles = format!(
        "{}<styleSheet xmlns=\"{}\">{}<fonts count=\"1\"><font><sz val=\"11\"/><name val=\"Calibri\"/></font></fonts>\
        <fills count=\"2\"><fill><patternFill patternType=\"none\"/></fill><fill><patternFill patternType=\"gray125\"/></fill></fills>\
        <borders count=\"1\"><border><left/><right/><top/><bottom/><diagonal/></border></borders>\
        <cellStyleXfs count=\"1\"><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\"/></cellStyleXfs>\
        <cellXfs count=\"{}\">{}</cellXfs>\
        <cellStyles count=\"1\"><cellStyle name=\"Normal\" xfId=\"0\" builtinId=\"0\"/></cellStyles></styleSheet>",
        XML_HEAD,
        SHEET_NS,
        if num_fmts.is_empty() { String::new() } else { format!("<numFmts count=\"{}\">{}</numFmts>", formats.len() - 1, num_fmts) },
        formats.len(),
        xfs
    );
    wb_rels.push_str(&format!(
        "<Relationship Id=\"rId{}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/>",
        safe_sheets.len() + 1
    ));
    if dynamic {
        wb_rels.push_str(&format!("<Relationship Id=\"rId{}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/sheetMetadata\" Target=\"metadata.xml\"/>", safe_sheets.len() + 2));
        ct_overrides.push_str(&format!("<Override PartName=\"/xl/metadata.xml\" ContentType=\"{}\"/>", xlsx_save::METADATA_TYPE));
        parts.push(("xl/metadata.xml".into(), xlsx_save::METADATA.into()));
    }

    let mut all = vec![
        ("[Content_Types].xml".to_string(), format!(
            "{}<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">\
            <Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>\
            <Default Extension=\"xml\" ContentType=\"application/xml\"/>\
            <Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/>\
            <Override PartName=\"/xl/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml\"/>{}</Types>",
            XML_HEAD, ct_overrides
        )),
        ("_rels/.rels".to_string(), format!(
            "{}<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\
            <Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"xl/workbook.xml\"/></Relationships>",
            XML_HEAD
        )),
        ("xl/workbook.xml".to_string(), format!(
            "{}<workbook xmlns=\"{}\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\">\
            <sheets>{}</sheets><calcPr calcId=\"0\" fullCalcOnLoad=\"1\"/></workbook>",
            XML_HEAD, SHEET_NS, wb_sheets
        )),
        ("xl/_rels/workbook.xml.rels".to_string(), format!(
            "{}<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">{}</Relationships>",
            XML_HEAD, wb_rels
        )),
        ("xl/styles.xml".to_string(), styles),
    ];
    all.extend(parts);
    pack(all.iter().map(|(n, d)| (n.as_str(), d.as_str())))
}

// =========================================================================
// 3. NATIVE RUST .PPTX READER & WRITER
// =========================================================================
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PptxSlideData {
    pub title: String,
    pub body: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct PptxReadResult {
    pub title: String,
    pub slides: Vec<PptxSlideData>,
    pub fonts: Vec<String>,
    pub elapsed_ms: u128,
}

pub fn read_pptx_native(path_str: &str) -> Result<PptxReadResult, String> {
    let t0 = Instant::now();
    let p = Path::new(path_str);
    let title = p.file_stem().and_then(|s| s.to_str()).unwrap_or("presentation").to_string();

    let mut zip = open_ooxml(p, ".pptx")?;

    let mut slide_paths: Vec<(usize, String)> = Vec::new();
    for i in 0..zip.len() {
        if let Ok(f) = zip.by_index(i) {
            let n = f.name().to_string();
            if n.starts_with("ppt/slides/slide") && n.ends_with(".xml") {
                let num = n
                    .trim_start_matches("ppt/slides/slide")
                    .trim_end_matches(".xml")
                    .parse::<usize>()
                    .unwrap_or(0);
                slide_paths.push((num, n));
            }
        }
    }
    slide_paths.sort_by_key(|x| x.0);

    let mut slides = Vec::new();
    let mut found_fonts: Vec<String> = Vec::new();
    for (idx, (_, sp)) in slide_paths.iter().enumerate() {
        let mut xml = String::new();
        if let Ok(mut f) = zip.by_name(sp) {
            let _ = f.read_to_string(&mut xml);
        }
        let mut r = Reader::from_str(&xml);
        let mut buf = Vec::new();
        let mut paras: Vec<String> = Vec::new();
        let mut cur_p = String::new();
        let mut in_p = false;
        let mut in_t = false;
        loop {
            match r.read_event_into(&mut buf) {
                Ok(Event::Start(e)) => match e.local_name().as_ref() {
                    b"p" => { in_p = true; cur_p.clear(); }
                    b"t" if in_p => { in_t = true; }
                    _ => {}
                },
                Ok(Event::Empty(e)) if e.local_name().as_ref() == b"latin" => {
                    for attr in e.attributes().flatten() {
                        if attr.key.local_name().as_ref() == b"typeface" {
                            let f = String::from_utf8_lossy(&attr.value).trim().to_string();
                            if !f.is_empty() && !f.starts_with('+') && !found_fonts.contains(&f) {
                                found_fonts.push(f);
                            }
                        }
                    }
                }
                Ok(Event::Text(e)) if in_t => {
                    if let Ok(t) = e.unescape() { cur_p.push_str(&t); }
                }
                Ok(Event::End(e)) => match e.local_name().as_ref() {
                    b"t" => { in_t = false; }
                    b"p" => {
                        in_p = false;
                        let tr = cur_p.trim();
                        if !tr.is_empty() { paras.push(tr.to_string()); }
                    }
                    _ => {}
                },
                Ok(Event::Eof) | Err(_) => break,
                _ => {}
            }
            buf.clear();
        }
        let s_title = paras.first().cloned().unwrap_or_else(|| format!("Diapositive {}", idx + 1));
        let s_body = if paras.len() > 1 { paras[1..].join("\n") } else { String::new() };
        slides.push(PptxSlideData { title: s_title, body: s_body });
    }

    Ok(PptxReadResult {
        title,
        slides,
        fonts: found_fonts,
        elapsed_ms: t0.elapsed().as_millis(),
    })
}

pub fn write_pptx_native(path_str: &str, slides: Vec<PptxSlideData>) -> Result<u64, String> {
    let safe_slides = if slides.is_empty() {
        vec![PptxSlideData { title: "Nouvelle présentation".into(), body: String::new() }]
    } else {
        slides
    };

    let mut ct_slides = String::new();
    let mut pres_sld_ids = String::new();
    let mut pres_rels = String::new();
    let mut slide_parts: Vec<(String, String)> = Vec::new();

    for (idx, s) in safe_slides.iter().enumerate() {
        let sid = idx + 1;
        ct_slides.push_str(&format!(
            "<Override PartName=\"/ppt/slides/slide{0}.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.presentationml.slide+xml\"/>",
            sid
        ));
        pres_sld_ids.push_str(&format!("<p:sldId id=\"{}\" r:id=\"rId{}\"/>", 255 + sid, sid));
        pres_rels.push_str(&format!(
            "<Relationship Id=\"rId{0}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide\" Target=\"slides/slide{0}.xml\"/>",
            sid
        ));

        let body_paras: String = s
            .body
            .lines()
            .map(|l| format!("<a:p><a:r><a:rPr lang=\"fr-FR\" sz=\"2200\"/><a:t>{}</a:t></a:r></a:p>", xml_escape(l)))
            .collect();

        let slide_xml = format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
            <p:sld xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" xmlns:p=\"http://schemas.openxmlformats.org/presentationml/2006/main\">\
            <p:cSld><p:spTree>\
            <p:nvGrpSpPr><p:cNvPr id=\"1\" name=\"\"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>\
            <p:sp><p:nvSpPr><p:cNvPr id=\"2\" name=\"Titre\"/><p:cNvSpPr txBox=\"1\"/><p:nvPr/></p:nvSpPr>\
            <p:spPr><a:xfrm><a:off x=\"685800\" y=\"548640\"/><a:ext cx=\"10820400\" cy=\"1143000\"/></a:xfrm><a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom></p:spPr>\
            <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang=\"fr-FR\" sz=\"3600\" b=\"1\"/><a:t>{}</a:t></a:r></a:p></p:txBody></p:sp>\
            <p:sp><p:nvSpPr><p:cNvPr id=\"3\" name=\"Corps\"/><p:cNvSpPr txBox=\"1\"/><p:nvPr/></p:nvSpPr>\
            <p:spPr><a:xfrm><a:off x=\"685800\" y=\"1900000\"/><a:ext cx=\"10820400\" cy=\"4400000\"/></a:xfrm><a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom></p:spPr>\
            <p:txBody><a:bodyPr/><a:lstStyle/>{}</p:txBody></p:sp>\
            </p:spTree></p:cSld></p:sld>",
            xml_escape(&s.title),
            if body_paras.is_empty() { "<a:p/>".to_string() } else { body_paras }
        );
        slide_parts.push((format!("ppt/slides/slide{}.xml", sid), slide_xml));
    }

    let content_types = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
        <Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">\
        <Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>\
        <Default Extension=\"xml\" ContentType=\"application/xml\"/>\
        <Override PartName=\"/ppt/presentation.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml\"/>\
        {}</Types>",
        ct_slides
    );
    let root_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>"#;
    let pres_xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
        <p:presentation xmlns:p=\"http://schemas.openxmlformats.org/presentationml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\">\
        <p:sldIdLst>{}</p:sldIdLst><p:sldSz cx=\"12192000\" cy=\"6858000\"/><p:notesSz cx=\"6858000\" cy=\"9144000\"/></p:presentation>",
        pres_sld_ids
    );
    let pres_rels_xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
        <Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">{}</Relationships>",
        pres_rels
    );

    let mut parts: Vec<(&str, &str)> = slide_parts.iter().map(|(n, d)| (n.as_str(), d.as_str())).collect();
    parts.extend([
        ("[Content_Types].xml", content_types.as_str()),
        ("_rels/.rels", root_rels),
        ("ppt/presentation.xml", pres_xml.as_str()),
        ("ppt/_rels/presentation.xml.rels", pres_rels_xml.as_str()),
    ]);
    write_package(path_str, parts)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> String {
        let dir = std::env::temp_dir().join(format!("toolityy-ooxml-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join(name).to_string_lossy().to_string()
    }

    fn part(path: &str, name: &str) -> String {
        read_part(&mut open_ooxml(Path::new(path), "").unwrap(), name).unwrap().unwrap()
    }

    fn sheet(name: &str, cells: &[(&str, &str)]) -> SheetData {
        SheetData { name: name.into(), cells: cells.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(), ..Default::default() }
    }

    #[test]
    fn xlsx_round_trip_keeps_contents() {
        let p = temp("round.xlsx");
        let cells = [
            ("A1", "01000"), ("A2", "1234,5"), ("A3", "20%"), ("A4", "31/12/2026"), ("A5", "'42"), ("A6", "'=1+1"),
            ("A7", " R&D <été> \u{1}\"x\" "), ("A8", "VRAI"), ("B1", "=SI(A2>1000,5;\"oui; ok\";SOMME(A2:A3))"),
            ("B2", "=A4+1"), ("B3", "='Mes ventes'!A1*2"), ("AA300", "loin"),
        ];
        write_xlsx_native(&p, vec![sheet("Données", &cells), sheet("Mes ventes", &[("A1", "7")])]).unwrap();
        let xml = part(&p, "xl/worksheets/sheet1.xml");
        assert!(xml.contains("<f>IF(A2&gt;1000.5,&quot;oui; ok&quot;,SUM(A2:A3))</f><v>oui; ok</v>"), "{xml}");
        assert!(xml.contains("<f>&apos;Mes ventes&apos;!A1*2</f><v>14</v>") || xml.contains("<f>'Mes ventes'!A1*2</f><v>14</v>"), "{xml}");
        assert!(xml.contains("<v>46387</v>") && xml.contains("<v>46388</v>"), "{xml}");
        let back = read_xlsx_native(&p).unwrap();
        assert!(back.warnings.is_empty(), "{:?}", back.warnings);
        assert_eq!(back.sheets.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), ["Données", "Mes ventes"]);
        for (k, v) in cells {
            assert_eq!(back.sheets[0].cells[k], v.replace('\u{1}', ""), "{k}");
        }
        assert_eq!(back.sheets[0].cells.len(), cells.len());
        // Dates need more than the default width.
        assert!(xml.contains("<col min=\"1\" max=\"1\" width=\"12\" customWidth=\"1\"/><col min=\"2\""), "{xml}");
        // Saving what was read changes nothing more.
        let p2 = temp("round2.xlsx");
        write_xlsx_native(&p2, back.sheets).unwrap();
        assert_eq!(part(&p2, "xl/worksheets/sheet1.xml"), xml);
    }

    #[test]
    fn xlsx_sheet_names_are_made_valid() {
        let p = temp("names.xlsx");
        write_xlsx_native(&p, vec![sheet("Budget 2026/27", &[]), sheet("feuille", &[]), sheet("Feuille", &[]), sheet("", &[]), sheet(&"x".repeat(50), &[])]).unwrap();
        let names: Vec<String> = read_xlsx_native(&p).unwrap().sheets.into_iter().map(|s| s.name).collect();
        assert_eq!(names, ["Budget 2026-27", "feuille", "Feuille (2)", "Feuille 4", &"x".repeat(31)]);
    }

    /// Workbook laid out as Excel does: sheets out of order, shared formulas,
    /// empty shared string, date and currency formats, merged cells, a chart.
    fn excel_like(path: &str) {
        let sheets_ns = format!("xmlns=\"{}\"", SHEET_NS);
        let ws = |body: &str| format!("<worksheet {sheets_ns}>{body}</worksheet>");
        let files = [
            ("xl/workbook.xml", format!("<workbook {sheets_ns} xmlns:r=\"x\"><sheets><sheet name=\"R&amp;D\" sheetId=\"9\" r:id=\"rId7\"/><sheet name=\"Deux\" sheetId=\"1\" r:id=\"rId1\"/></sheets></workbook>")),
            ("xl/_rels/workbook.xml.rels", "<Relationships><Relationship Id=\"rId1\" Target=\"worksheets/sheet1.xml\"/><Relationship Id=\"rId7\" Target=\"/xl/worksheets/sheet10.xml\"/></Relationships>".to_string()),
            ("xl/sharedStrings.xml", format!("<sst {sheets_ns}><si><t>zéro</t></si><si/><si><r><t>de</t></r><r><t>ux</t></r><rPh><t>XX</t></rPh></si><si><t>0612</t></si></sst>")),
            ("xl/styles.xml", format!("<styleSheet {sheets_ns}><numFmts><numFmt numFmtId=\"170\" formatCode=\"#,##0.00\\ &quot;€&quot;\"/></numFmts><cellXfs><xf numFmtId=\"0\"/><xf numFmtId=\"14\"/><xf numFmtId=\"170\"/><xf numFmtId=\"10\"/></cellXfs></styleSheet>")),
            ("xl/worksheets/sheet10.xml", ws("<cols><col min=\"1\" max=\"1\" width=\"30\"/></cols><sheetData><row r=\"1\"><c r=\"A1\" t=\"s\"><v>2</v></c><c r=\"B1\" t=\"s\"><v>3</v></c><c r=\"C1\" s=\"1\"><v>45292</v></c><c r=\"D1\" s=\"2\"><v>1234.5</v></c><c r=\"E1\" s=\"3\"><v>0.055</v></c></row>\
              <row r=\"2\"><c r=\"A2\"><f t=\"shared\" ref=\"A2:A4\" si=\"0\">D1*$D$1</f><v>1</v></c></row><row r=\"3\"><c r=\"A3\"><f t=\"shared\" si=\"0\"/><v>1</v></c><c r=\"B3\"><f>[1]Autre!A1</f><v>9</v></c><c r=\"C3\" t=\"b\"><v>1</v></c></row></sheetData><mergeCells><mergeCell ref=\"A1:A2\"/></mergeCells>")),
            ("xl/worksheets/sheet1.xml", ws("<sheetData><row><c><v>5</v></c><c><v>6</v></c></row></sheetData>")),
            ("xl/charts/chart1.xml", "<c/>".to_string()),
        ];
        write_package(path, files.iter().map(|(n, d)| (*n, d.as_str()))).unwrap();
    }

    #[test]
    fn xlsx_reads_real_workbook_layout() {
        let p = temp("excel.xlsx");
        excel_like(&p);
        let r = read_xlsx_native(&p).unwrap();
        assert_eq!(r.sheets[0].name, "R&D");
        let c = &r.sheets[0].cells;
        assert_eq!(c["A1"], "deux");
        assert_eq!(c["B1"], "'0612".trim_start_matches('\''));
        assert_eq!(c["C1"], "01/01/2024");
        assert_eq!(c["D1"], "1234,5");
        assert_eq!(c["E1"], "5,5%");
        assert_eq!(c["A2"], "=D1*$D$1");
        assert_eq!(c["A3"], "=D2*$D$1");
        assert_eq!(c["B3"], "=[1]Autre!A1");
        assert_eq!(r.sheets[0].cached["B3"].1, "9");
        assert_eq!(c["C3"], "VRAI");
        assert_eq!(r.sheets[1].cells["B1"], "6");
        assert!(r.warnings.iter().any(|w| w == "graphiques"));
        assert!(r.warnings.iter().any(|w| w.contains("autre classeur")));

        // Formats, merged cells and widths survive a save.
        let p2 = temp("excel2.xlsx");
        write_xlsx_native(&p2, r.sheets).unwrap();
        let again = read_xlsx_native(&p2).unwrap();
        assert_eq!(again.sheets[0].merges, ["A1:A2"]);
        assert_eq!(again.sheets[0].widths[0], (1, 1, 30.0));
        assert_eq!(again.sheets[0].formats["D1"], "#,##0.00\\ \"€\"");
        assert_eq!(again.sheets[0].cells["C1"], "01/01/2024");
        assert_eq!(again.sheets[0].cells["E1"], "5,5%");
    }

    #[test]
    fn damaged_files_are_refused() {
        let p = temp("bad.xlsx");
        std::fs::write(&p, [0xD0, 0xCF, 0x11, 0xE0, 0, 0, 0, 0]).unwrap();
        assert!(read_xlsx_native(&p).unwrap_err().contains("mot de passe"));
        write_package(&p, [("xl/workbook.xml", "<workbook><sheets><sheet name=\"a\" r:id=\"r\"/></sheets></workbook>"), ("xl/worksheets/sheet1.xml", "<worksheet><sheetData><row><c r=\"A1\"><v>1</v></c></oops>")]).unwrap();
        assert!(read_xlsx_native(&p).is_err());
    }

    #[test]
    fn failed_save_keeps_the_previous_file() {
        let p = temp("keep.xlsx");
        write_xlsx_native(&p, vec![sheet("a", &[("A1", "1")])]).unwrap();
        assert!(write_xlsx_native(&p, vec![sheet("a", &[("A1", &"x".repeat(40_000))])]).is_err());
        assert_eq!(read_xlsx_native(&p).unwrap().sheets[0].cells["A1"], "1");
    }

    #[test]
    fn docx_and_pptx_escape_control_characters() {
        let p = temp("t.docx");
        write_docx_native(&p, vec![DocxBlock { kind: "p".into(), text: "a\u{b}<b> & c".into(), font: String::new() }]).unwrap();
        assert!(read_docx_native(&p).unwrap().html.contains("a&lt;b&gt; &amp; c"));
        let p = temp("t.pptx");
        write_pptx_native(&p, vec![PptxSlideData { title: "T\u{1}&".into(), body: "x\ny".into() }]).unwrap();
        let r = read_pptx_native(&p).unwrap();
        assert_eq!((r.slides[0].title.as_str(), r.slides[0].body.as_str()), ("T&", "x\ny"));
    }
}
