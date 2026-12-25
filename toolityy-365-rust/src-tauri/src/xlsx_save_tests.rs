use super::*;
use crate::xlsx_extras::{Chart, CondRule, Filter, ListRule, Series};

const M: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

/// A small workbook with everything a save used to lose.
fn sample(sheet: &str, macros: bool) -> Vec<u8> {
    let rel = |id: &str, kind: &str, target: &str| format!("<Relationship Id=\"{id}\" Type=\"{REL_NS}/{kind}\" Target=\"{target}\"/>");
    let rels = |list: &[String]| format!("<?xml version=\"1.0\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">{}</Relationships>", list.concat());
    let over = |part: &str, ct: &str| format!("<Override PartName=\"/{part}\" ContentType=\"application/vnd.{ct}+xml\"/>");
    let wb_type = if macros { "ms-excel.sheet.macroEnabled.main" } else { "openxmlformats-officedocument.spreadsheetml.sheet.main" };
    let types = format!("<?xml version=\"1.0\"?><Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Default Extension=\"bin\" ContentType=\"application/vnd.ms-office.vbaProject\"/>{}{}{}{}{}{}{}{}{}{}</Types>",
        over("xl/workbook.xml", wb_type), over("xl/worksheets/sheet1.xml", "openxmlformats-officedocument.spreadsheetml.worksheet"), over("xl/worksheets/sheet2.xml", "openxmlformats-officedocument.spreadsheetml.worksheet"),
        over("xl/styles.xml", "openxmlformats-officedocument.spreadsheetml.styles"), over("xl/sharedStrings.xml", "openxmlformats-officedocument.spreadsheetml.sharedStrings"),
        over("xl/calcChain.xml", "openxmlformats-officedocument.spreadsheetml.calcChain"), over("xl/drawings/drawing1.xml", "openxmlformats-officedocument.drawing"),
        over("xl/charts/chart1.xml", "openxmlformats-officedocument.drawingml.chart"), over("xl/pivotTables/pivotTable1.xml", "openxmlformats-officedocument.spreadsheetml.pivotTable"), over("xl/comments1.xml", "openxmlformats-officedocument.spreadsheetml.comments"));
    let mut wb_rels = vec![rel("rId1", "worksheet", "worksheets/sheet1.xml"), rel("rId2", "worksheet", "worksheets/sheet2.xml"), rel("rId3", "styles", "styles.xml"), rel("rId4", "sharedStrings", "sharedStrings.xml"), rel("rId5", "calcChain", "calcChain.xml")];
    if macros { wb_rels.push("<Relationship Id=\"rId6\" Type=\"http://schemas.microsoft.com/office/2006/relationships/vbaProject\" Target=\"vbaProject.bin\"/>".into()); }
    let mut parts: Vec<(&str, String)> = vec![
        ("[Content_Types].xml", types),
        ("_rels/.rels", rels(&[rel("rId1", "officeDocument", "xl/workbook.xml")])),
        ("xl/workbook.xml", format!("<?xml version=\"1.0\"?><workbook xmlns=\"{M}\" xmlns:r=\"{REL_NS}\"><sheets><sheet name=\"Ventes\" sheetId=\"1\" r:id=\"rId1\"/><sheet name=\"Calculs\" sheetId=\"2\" r:id=\"rId2\"/></sheets><definedNames><definedName name=\"Taux\">Ventes!$B$2</definedName></definedNames><calcPr calcId=\"1\"/></workbook>")),
        ("xl/_rels/workbook.xml.rels", rels(&wb_rels)),
        ("xl/worksheets/sheet1.xml", sheet.to_string()),
        ("xl/worksheets/_rels/sheet1.xml.rels", rels(&[rel("rId1", "drawing", "../drawings/drawing1.xml"), rel("rId2", "comments", "../comments1.xml")])),
        ("xl/worksheets/sheet2.xml", format!("<?xml version=\"1.0\"?><worksheet xmlns=\"{M}\"><sheetData><row r=\"1\"><c r=\"A1\"><f>SUM(Ventes!B2:B4)</f><v>60</v></c><c r=\"B1\"><f>Taux*2</f><v>20</v></c></row></sheetData></worksheet>")),
        ("xl/worksheets/_rels/sheet2.xml.rels", rels(&[rel("rId1", "pivotTable", "../pivotTables/pivotTable1.xml")])),
        ("xl/pivotTables/pivotTable1.xml", format!("<pivotTableDefinition xmlns=\"{M}\" name=\"TCD\"><location ref=\"D1:E5\"/></pivotTableDefinition>")),
        ("xl/comments1.xml", format!("<comments xmlns=\"{M}\"><commentList><comment ref=\"B3\" authorId=\"0\"><text><t>note</t></text></comment></commentList></comments>")),
        ("xl/styles.xml", format!("<styleSheet xmlns=\"{M}\"><fonts count=\"1\"><font><b/></font></fonts><fills count=\"1\"><fill/></fills><borders count=\"1\"><border/></borders><cellXfs count=\"2\"><xf numFmtId=\"0\"/><xf numFmtId=\"4\" fontId=\"0\" fillId=\"0\" borderId=\"0\" applyFont=\"1\"/></cellXfs><dxfs count=\"1\"><dxf><font><color rgb=\"FF9C0006\"/></font><fill><patternFill><bgColor rgb=\"FFFFC7CE\"/></patternFill></fill></dxf></dxfs></styleSheet>")),
        ("xl/sharedStrings.xml", format!("<sst xmlns=\"{M}\"><si><t>Mois</t></si><si><t>Total</t></si></sst>")),
        ("xl/calcChain.xml", format!("<calcChain xmlns=\"{M}\"><c r=\"C2\" i=\"1\"/></calcChain>")),
        ("xl/drawings/drawing1.xml", "<xdr:wsDr xmlns:xdr=\"http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing\"><xdr:twoCellAnchor><xdr:from><xdr:col>5</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>6</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>9</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>12</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame><c:chart xmlns:c=\"http://schemas.openxmlformats.org/drawingml/2006/chart\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\" r:id=\"rId1\"/></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>".into()),
        ("xl/drawings/_rels/drawing1.xml.rels", rels(&[rel("rId1", "chart", "../charts/chart1.xml")])),
        ("xl/charts/chart1.xml", "<c:chartSpace xmlns:c=\"http://schemas.openxmlformats.org/drawingml/2006/chart\"><c:chart><c:plotArea><c:barChart><c:barDir val=\"col\"/><c:ser><c:cat><c:strRef><c:f>Ventes!$A$2:$A$4</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Ventes!$B$2:$B$4</c:f></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>".into()),
    ];
    if macros { parts.push(("xl/vbaProject.bin", "macros".into())); }
    crate::ooxml_engine::pack(parts.iter().map(|(a, b)| (*a, b.as_str()))).unwrap()
}

fn main_sheet() -> String {
    format!("<?xml version=\"1.0\"?>\n<worksheet xmlns=\"{M}\" xmlns:r=\"{REL_NS}\"><dimension ref=\"A1:C4\"/><sheetData><row r=\"1\" spans=\"1:3\"><c r=\"A1\" t=\"s\"><v>0</v></c><c r=\"B1\" s=\"1\" t=\"s\"><v>1</v></c></row><row r=\"2\"><c r=\"B2\" s=\"1\"><v>10</v></c><c r=\"C2\"><f t=\"shared\" ref=\"C2:C4\" si=\"0\">B2*2</f><v>20</v></c></row><row r=\"3\"><c r=\"B3\"><v>20</v></c><c r=\"C3\"><f t=\"shared\" si=\"0\"/><v>40</v></c></row><row r=\"4\"><c r=\"B4\"><v>30</v></c><c r=\"C4\"><f t=\"shared\" si=\"0\"/><v>60</v></c></row></sheetData><conditionalFormatting sqref=\"B2:B4\"><cfRule type=\"cellIs\" dxfId=\"0\" priority=\"1\" operator=\"greaterThan\"><formula>15</formula></cfRule></conditionalFormatting><dataValidations count=\"1\"><dataValidation type=\"list\" sqref=\"A2:A4\"><formula1>\"Jan,Fev\"</formula1></dataValidation></dataValidations><pageMargins left=\"1\" right=\"1\" top=\"1\" bottom=\"1\" header=\"0\" footer=\"0\"/><pageSetup orientation=\"landscape\"/><drawing r:id=\"rId1\"/></worksheet>")
}

fn open(bytes: &[u8]) -> Vec<SheetData> {
    let mut p = Package::open(bytes.to_vec()).unwrap();
    let b = structure::load_book(&mut p).unwrap();
    read_book(&mut p, &b).unwrap().0
}
fn text(bytes: &[u8], part: &str) -> String { Package::open(bytes.to_vec()).unwrap().need(part).unwrap() }
fn differing(a: &[u8], b: &[u8]) -> Vec<String> {
    let (mut x, mut y) = (Package::open(a.to_vec()).unwrap(), Package::open(b.to_vec()).unwrap());
    let mut all: BTreeSet<String> = x.list().into_iter().collect();
    all.extend(y.list());
    all.into_iter().filter(|n| x.read(n).unwrap() != y.read(n).unwrap()).collect()
}

#[test]
fn ooxml_save_untouched_is_identical() {
    let src = sample(&main_sheet(), false);
    let out = build(src.clone(), &open(&src), &[]).unwrap();
    assert!(!out.changed);
    assert!(out.bytes == src);
}

#[test]
fn ooxml_save_patches_one_cell() {
    let src = sample(&main_sheet(), false);
    let mut s = open(&src);
    s[0].cells.insert("B3".into(), "25".into());
    let out = build(src.clone(), &s, &[]).unwrap();
    assert_eq!(differing(&src, &out.bytes), ["[Content_Types].xml", "xl/_rels/workbook.xml.rels", "xl/calcChain.xml", "xl/workbook.xml", "xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml"]);
    let x = text(&out.bytes, "xl/worksheets/sheet1.xml");
    assert_eq!(x, main_sheet().replace("<c r=\"B3\"><v>20</v></c>", "<c r=\"B3\"><v>25</v></c>").replace("<v>40</v>", "<v>50</v>"));
    assert!(text(&out.bytes, "xl/worksheets/sheet2.xml").contains("<v>65</v>"));
    assert!(text(&out.bytes, "xl/workbook.xml").contains("fullCalcOnLoad=\"1\""));
}

#[test]
fn ooxml_save_text_style_new_cell_and_shared_master() {
    let src = sample(&main_sheet(), false);
    let mut s = open(&src);
    s[0].cells.insert("B2".into(), "a & b".into());
    s[0].cells.insert("C2".into(), "=B2".into());
    s[0].cells.insert("E9".into(), "7".into());
    s[0].cells.remove("B4");
    let out = build(src, &s, &[]).unwrap();
    let x = text(&out.bytes, "xl/worksheets/sheet1.xml");
    assert!(x.contains("<c r=\"B2\" s=\"1\" t=\"inlineStr\"><is><t xml:space=\"preserve\">a &amp; b</t></is></c>"), "{x}");
    assert!(x.contains("<dimension ref=\"A1:E9\"/>"), "{x}");
    let back = open(&out.bytes);
    assert_eq!(back[0].cells["C3"], "=B3*2");
    assert_eq!(back[0].cells["C4"], "=B4*2");
    assert_eq!(back[0].cells["C2"], "=B2");
    assert_eq!(back[0].cells["E9"], "7");
    assert!(!back[0].cells.contains_key("B4"));
}

#[test]
fn ooxml_save_format_keeps_font() {
    let src = sample(&main_sheet(), false);
    let mut s = open(&src);
    s[0].formats.insert("B2".into(), "0%".into());
    let out = build(src, &s, &[]).unwrap();
    let st = text(&out.bytes, "xl/styles.xml");
    assert!(st.contains("<cellXfs count=\"3\">") && st.contains("applyNumberFormat=\"1\" numFmtId=\"9\" fontId=\"0\" fillId=\"0\" borderId=\"0\" applyFont=\"1\""), "{st}");
    assert!(text(&out.bytes, "xl/worksheets/sheet1.xml").contains("<c r=\"B2\" s=\"2\"><v>10</v></c>"));
}

#[test]
fn ooxml_edit_rows_and_sheets_shift_everything() {
    let src = sample(&main_sheet(), false);
    let book = SaveBook { sheets: open(&src), source: None, ops: vec![], names: [("Taux".to_string(), "=Ventes!$B$2".to_string())].into() };
    let b = edit(book, Edit::Shift { sheet: 0, shift: Shift { rows: true, at: 2, n: 3, del: false } }).unwrap();
    let b = edit(b, Edit::Rename { sheet: 0, name: "Mes ventes".into() }).unwrap();
    assert_eq!(b.sheets[1].cells["A1"], "=SOMME('Mes ventes'!B5:B7)");
    assert_eq!(b.names["Taux"], "='Mes ventes'!$B$5");
    let out = build(src.clone(), &b.sheets, &b.ops).unwrap();
    let x = text(&out.bytes, "xl/worksheets/sheet1.xml");
    assert!(x.contains("sqref=\"B5:B7\"") && x.contains("sqref=\"A5:A7\"") && x.contains("orientation=\"landscape\""), "{x}");
    assert!(text(&out.bytes, "xl/charts/chart1.xml").contains("'Mes ventes'!$B$5:$B$7"));
    assert!(text(&out.bytes, "xl/comments1.xml").contains("ref=\"B6\""));
    assert!(text(&out.bytes, "xl/workbook.xml").contains("'Mes ventes'!$B$5"));
    let back = open(&out.bytes);
    assert_eq!(back[0].cells, b.sheets[0].cells);
    assert_eq!(back[1].cells, b.sheets[1].cells);
    // Deleting a sheet that holds a pivot table is refused.
    let b = edit(b, Edit::Delete { sheet: 1 }).unwrap();
    assert!(build(src, &b.sheets, &b.ops).is_err());
}

#[test]
fn ooxml_save_adds_extras_beside_the_old_ones() {
    let src = sample(&main_sheet(), false);
    let mut s = open(&src);
    assert_eq!(s[0].extras.rules[0].kind, "gt");
    assert_eq!(s[0].extras.charts[0].kind, "column");
    let x = &mut s[0].extras;
    x.freeze = (1, 0);
    x.rules.push(CondRule { range: "C2:C4".into(), kind: "text".into(), a: "x".into(), fill: "#ffeb9c".into(), ..Default::default() });
    x.lists.push(ListRule { range: "D2:D4".into(), source: "Oui,Non".into(), src: None });
    x.filter = Some(Filter { range: "A1:C4".into(), keep: [(1, vec!["20".to_string()])].into(), other: false });
    x.hidden = vec![2, 4];
    x.charts.push(Chart { kind: "line".into(), title: "Ventes".into(), series: vec![Series { name: "Ventes!$B$1".into(), cat: "".into(), val: "Ventes!$B$2:$B$4".into() }], place: (10, 1), src: None });
    let out = build(src.clone(), &s, &[]).unwrap();
    let back = open(&out.bytes);
    let y = &back[0].extras;
    assert_eq!((y.freeze, y.hidden.clone(), y.rules.len(), y.lists.len(), y.charts.len()), ((1, 0), vec![2, 4], 2, 2, 2));
    assert_eq!(y.charts[1].series, s[0].extras.charts[1].series);
    assert_eq!(y.filter, s[0].extras.filter);
    assert_eq!(differing(&src, &out.bytes).iter().filter(|n| n.contains("chart1.xml") || n.contains("comments") || n.contains("pivot")).count(), 0);
    // And they can be removed.
    let mut again = back.clone();
    again[0].extras.rules.remove(0);
    again[0].extras.removed.rules = vec![0];
    again[0].extras.charts.remove(0);
    again[0].extras.removed.charts = vec!["xl/charts/chart1.xml".into()];
    let out = build(out.bytes, &again, &[]).unwrap();
    let z = open(&out.bytes);
    assert_eq!((z[0].extras.rules.len(), z[0].extras.rules[0].kind.as_str(), z[0].extras.charts.len()), (1, "text", 1));
    assert!(!Package::open(out.bytes).unwrap().has("xl/charts/chart1.xml"));
}

#[test]
fn ooxml_save_keeps_macros_and_checks_the_extension() {
    let src = sample(&main_sheet(), true);
    let mut s = open(&src);
    s[0].cells.insert("B3".into(), "1".into());
    let out = build(src, &s, &[]).unwrap();
    assert_eq!(text(&out.bytes, "xl/vbaProject.bin"), "macros");
    let dir = std::env::temp_dir().join("toolityy-sheets-test");
    std::fs::create_dir_all(&dir).unwrap();
    let book = SaveBook { sheets: open(&out.bytes), source: Some(keep_original(&out.bytes).unwrap()), ..Default::default() };
    let at = |n: &str| dir.join(n).to_string_lossy().into_owned();
    assert!(save(&at("a.xlsx"), &book).is_err());
    save(&at("a.xlsm"), &book).unwrap();
    assert!(std::fs::read(dir.join("a.xlsm")).unwrap() == out.bytes);
    assert_eq!(check(&SaveBook { source: Some("0".repeat(64)), ..book }).unwrap_err(), "ORIGINAL_ABSENT");
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn ooxml_save_new_workbook_with_array_result() {
    let mut a = SheetData { name: "Feuille 1".into(), ..Default::default() };
    for (k, v) in [("A1", "b"), ("A2", "a"), ("A3", "b"), ("C1", "=UNIQUE(A1:A3)")] { a.cells.insert(k.into(), v.into()); }
    a.extras.freeze = (1, 1);
    let out = prepare(&SaveBook { sheets: vec![a.clone()], ..Default::default() }).unwrap();
    let x = text(&out.bytes, "xl/worksheets/sheet1.xml");
    assert!(x.contains("t=\"array\" ref=\"C1:C2\"") && x.contains("cm=\"1\"") && x.contains("state=\"frozen\""), "{x}");
    let back = open(&out.bytes);
    assert_eq!(back[0].cells, a.cells);
    assert!(back[0].locked.is_empty());
}
/// The exact shapes sent by the page.
#[test]
fn ooxml_edit_reads_what_the_page_sends() {
    let book: SaveBook = serde_json::from_str(r#"{"sheets":[{"name":"S","cells":{"A1":"x","B2":"=A1"},"extras":{"freeze":[1,0],"rules":[],"lists":[],"filter":{"range":"A1:B2","keep":{"0":["x"]},"other":false},"hidden":[2],"charts":[{"kind":"line","title":"","series":[{"name":"","cat":"","val":"'S'!$B$2:$B$2"}],"place":[1,4],"src":null}],"pivot":null,"removed":{"rules":[],"lists":[],"charts":[]}}}],"source":null,"ops":[{"part":null,"rows":true,"at":9,"n":1,"del":false}],"names":{}}"#).unwrap();
    let change: Edit = serde_json::from_str(r#"{"kind":"shift","sheet":0,"rows":true,"at":2,"n":1,"del":false}"#).unwrap();
    let b = edit(book, change).unwrap();
    assert_eq!(b.sheets[0].cells["B3"], "=A1");
    assert_eq!((b.sheets[0].extras.hidden.clone(), b.sheets[0].extras.charts[0].series[0].val.as_str()), (vec![3], "S!$B$3:$B$3"));
    let back: serde_json::Value = serde_json::from_str(&serde_json::to_string(&b).unwrap()).unwrap();
    assert_eq!(back["ops"][1]["at"], 2);
    let out = prepare(&b).unwrap();
    assert_eq!(open(&out.bytes)[0].extras.filter.as_ref().unwrap().keep[&0], ["x"]);
}