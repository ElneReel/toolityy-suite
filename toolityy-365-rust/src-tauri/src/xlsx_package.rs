//! An Office package edited in place: the parts that are not changed keep
//! their compressed bytes, the changed ones are edited as text so that what the
//! app does not know stays as it was.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::{Cursor, Read, Write};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

// ---------------------------------------------------------------- XML text --

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Kind { Open, Close, Empty }

/// One tag of an XML text, with its place in it.
#[derive(Debug, Clone, Copy)]
pub struct Tag<'a> {
    pub src: &'a str,
    /// Name without its prefix.
    pub name: &'a str,
    pub start: usize,
    pub end: usize,
    pub kind: Kind,
}

pub struct Tags<'a> { s: &'a str, pos: usize }

pub fn tags(s: &str) -> Tags<'_> { Tags { s, pos: 0 } }

impl<'a> Iterator for Tags<'a> {
    type Item = Tag<'a>;
    fn next(&mut self) -> Option<Tag<'a>> {
        loop {
            let start = self.pos + self.s[self.pos..].find('<')?;
            let rest = &self.s[start..];
            let skip = |mark: &str| rest.find(mark).map(|i| start + i + mark.len()).unwrap_or(self.s.len());
            if rest.starts_with("<!--") { self.pos = skip("-->"); continue; }
            if rest.starts_with("<![CDATA[") { self.pos = skip("]]>"); continue; }
            if rest.starts_with("<?") { self.pos = skip("?>"); continue; }
            if rest.starts_with("<!") { self.pos = skip(">"); continue; }
            let mut quote = 0u8;
            let len = rest.bytes().position(|b| {
                if quote != 0 { if b == quote { quote = 0; } false } else { if b == b'"' || b == b'\'' { quote = b; } b == b'>' }
            })? + 1;
            let src = &rest[..len];
            self.pos = start + len;
            let kind = if src.starts_with("</") { Kind::Close } else if src.ends_with("/>") { Kind::Empty } else { Kind::Open };
            let from = if kind == Kind::Close { 2 } else { 1 };
            let n = src[from..].find(|c: char| c.is_whitespace() || c == '>' || c == '/').unwrap_or(0);
            let full = &src[from..from + n];
            return Some(Tag { src, name: full.rsplit(':').next().unwrap_or(full), start, end: start + len, kind });
        }
    }
}

/// Place of the value of an attribute inside a tag. With a prefix in `name`
/// the match is exact, otherwise the prefix is ignored.
fn attr_span(tag: &str, name: &str) -> Option<(usize, usize, usize)> {
    let b = tag.as_bytes();
    let mut i = tag.find(|c: char| c.is_whitespace())?;
    loop {
        while i < b.len() && b[i].is_ascii_whitespace() { i += 1; }
        let key = i;
        while i < b.len() && b[i] != b'=' && !b[i].is_ascii_whitespace() && b[i] != b'>' && b[i] != b'/' { i += 1; }
        if i == key { return None; }
        let full = &tag[key..i];
        while i < b.len() && b[i] != b'"' && b[i] != b'\'' { i += 1; }
        let q = *b.get(i)?;
        let v = i + 1;
        i = v + tag[v..].find(q as char)?;
        if full == name || (!name.contains(':') && !full.starts_with("xmlns") && full.rsplit(':').next() == Some(name)) { return Some((key, v, i)); }
        i += 1;
    }
}

pub fn unescape(s: &str) -> String {
    let mut out = String::new();
    let mut rest = s;
    while let Some(i) = rest.find("<![CDATA[") {
        out.push_str(&unescape(&rest[..i]));
        let tail = &rest[i + 9..];
        let end = tail.find("]]>").unwrap_or(tail.len());
        out.push_str(&tail[..end]);
        rest = tail.get(end + 3..).unwrap_or("");
    }
    out + &quick_xml::escape::unescape(rest).map(|c| c.into_owned()).unwrap_or_else(|_| rest.to_string())
}

pub fn escape(s: &str) -> String { crate::ooxml_engine::xml_escape(s) }

pub fn attr(tag: &str, name: &str) -> Option<String> {
    attr_span(tag, name).map(|(_, a, b)| unescape(&tag[a..b]))
}

pub fn set_attr(tag: &str, name: &str, value: &str) -> String {
    match attr_span(tag, name) {
        Some((_, a, b)) => format!("{}{}{}", &tag[..a], escape(value).replace('\'', "&#39;"), &tag[b..]),
        None => {
            let at = tag.find(|c: char| c.is_whitespace() || c == '/' || c == '>').unwrap_or(tag.len() - 1);
            format!("{} {}=\"{}\"{}", &tag[..at], name, escape(value), &tag[at..])
        }
    }
}

pub fn del_attr(tag: &str, name: &str) -> String {
    match attr_span(tag, name) {
        Some((key, _, b)) => format!("{}{}", tag[..key].trim_end(), &tag[b + 1..]),
        None => tag.to_string(),
    }
}

/// Replaces places of a text; they must not overlap.
pub fn splice(s: &str, mut edits: Vec<(usize, usize, String)>) -> String {
    edits.sort_by_key(|e| (e.0, e.1));
    let mut out = String::with_capacity(s.len() + 64);
    let mut at = 0;
    for (a, b, new) in edits {
        if a < at { continue; }
        out.push_str(&s[at..a]);
        out.push_str(&new);
        at = b;
    }
    out.push_str(&s[at..]);
    out
}

/// An element with its opening tag and the place of its closing one.
#[derive(Debug, Clone, Copy)]
pub struct Elem<'a> {
    pub tag: Tag<'a>,
    /// Start of the closing tag (end of the tag when the element is empty).
    pub inner_end: usize,
    pub end: usize,
    pub depth: usize,
}

impl<'a> Elem<'a> {
    pub fn inner(&self, xml: &'a str) -> &'a str { &xml[self.tag.end..self.inner_end] }
    pub fn attr(&self, name: &str) -> Option<String> { attr(self.tag.src, name) }
}

/// Every element accepted by `want`, in document order; the root is at depth 0.
pub fn elements<'a>(xml: &'a str, mut want: impl FnMut(&str, usize) -> bool) -> Vec<Elem<'a>> {
    let mut out: Vec<Elem> = Vec::new();
    let mut stack: Vec<Option<usize>> = Vec::new();
    for t in tags(xml) {
        match t.kind {
            Kind::Close => if let Some(Some(i)) = stack.pop() { out[i].inner_end = t.start; out[i].end = t.end; },
            Kind::Empty => if want(t.name, stack.len()) { out.push(Elem { tag: t, inner_end: t.end, end: t.end, depth: stack.len() }); },
            Kind::Open => {
                let keep = want(t.name, stack.len());
                if keep { out.push(Elem { tag: t, inner_end: xml.len(), end: xml.len(), depth: stack.len() }); }
                stack.push(if keep { Some(out.len() - 1) } else { None });
            }
        }
    }
    out
}

pub fn named<'a>(xml: &'a str, name: &str) -> Vec<Elem<'a>> { elements(xml, |n, _| n == name) }

pub fn first<'a>(xml: &'a str, name: &str) -> Option<Elem<'a>> { named(xml, name).into_iter().next() }

/// Prefix of the root element, as in "x:" for <x:worksheet>.
pub fn root_prefix(xml: &str) -> String {
    tags(xml).next().and_then(|t| {
        let full = t.src[1..].split(|c: char| c.is_whitespace() || c == '>' || c == '/').next().unwrap_or("");
        full.split_once(':').map(|(p, _)| format!("{p}:"))
    }).unwrap_or_default()
}

/// Gives the prefix of the file to the elements of a fragment without any.
pub fn with_prefix(fragment: &str, prefix: &str) -> String {
    if prefix.is_empty() { return fragment.to_string(); }
    splice(fragment, tags(fragment).filter(|t| !t.src.split(|c: char| c.is_whitespace() || c == '>').next().unwrap_or("").contains(':')).map(|t| {
        let at = t.start + if t.kind == Kind::Close { 2 } else { 1 };
        (at, at, prefix.to_string())
    }).collect())
}

/// Inserts a child of the root at the place its schema wants.
pub fn insert_child(xml: &str, order: &[&str], name: &str, fragment: &str) -> String {
    let rank = |n: &str| order.iter().position(|x| *x == n);
    let mine = rank(name).unwrap_or(order.len());
    let fragment = with_prefix(fragment, &root_prefix(xml));
    let root = elements(xml, |_, d| d == 0);
    let Some(root) = root.first() else { return xml.to_string() };
    if root.tag.kind == Kind::Empty {
        let src = root.tag.src;
        let full = src[1..].split(|c: char| c.is_whitespace() || c == '/').next().unwrap_or("");
        return splice(xml, vec![(root.tag.start, root.tag.end, format!("{}>{}</{}>", src[..src.len() - 2].trim_end(), fragment, full))]);
    }
    let at = elements(xml, |_, d| d == 1).iter().find(|e| {
        let n = if e.tag.name == "AlternateContent" { "controls" } else { e.tag.name };
        rank(n).is_some_and(|r| r > mine)
    }).map(|e| e.tag.start).unwrap_or(root.inner_end);
    splice(xml, vec![(at, at, fragment)])
}

/// Adds a fragment at the end of an element, opening it when it is empty.
pub fn append_to(xml: &str, e: &Elem, fragment: &str) -> String {
    let fragment = with_prefix(fragment, &root_prefix(xml));
    if e.tag.kind == Kind::Empty {
        let full = e.tag.src[1..].split(|c: char| c.is_whitespace() || c == '/').next().unwrap_or("");
        let open = e.tag.src[..e.tag.src.len() - 2].trim_end();
        splice(xml, vec![(e.tag.start, e.end, format!("{open}>{fragment}</{full}>"))])
    } else {
        splice(xml, vec![(e.inner_end, e.inner_end, fragment)])
    }
}

// ----------------------------------------------------------------- package --

pub struct Rel { pub id: String, pub kind: String, pub target: String, pub external: bool }

pub struct Package {
    zip: ZipArchive<Cursor<Vec<u8>>>,
    names: Vec<String>,
    changed: BTreeMap<String, Option<Vec<u8>>>,
}

pub const REL_NS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const RELS_ROOT: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"></Relationships>";

impl Package {
    pub fn open(bytes: Vec<u8>) -> Result<Self, String> {
        if bytes.starts_with(&[0xD0, 0xCF, 0x11, 0xE0]) {
            return Err("ce fichier est protégé par un mot de passe, ou enregistré dans l’ancien format d’Office (97-2003). Enregistrez-le sans mot de passe au format actuel, puis réessayez.".into());
        }
        let zip = ZipArchive::new(Cursor::new(bytes)).map_err(|e| format!("Archive .xlsx invalide : {}", e))?;
        let names = zip.file_names().map(str::to_string).collect();
        Ok(Self { zip, names, changed: BTreeMap::new() })
    }

    /// Real spelling of a part name: Office ignores the case.
    fn real(&self, name: &str) -> Option<String> {
        if self.changed.contains_key(name) { return Some(name.to_string()); }
        if self.zip.index_for_name(name).is_some() { return Some(name.to_string()); }
        self.names.iter().find(|n| n.eq_ignore_ascii_case(name)).cloned()
    }

    pub fn has(&self, name: &str) -> bool {
        self.real(name).is_some_and(|n| !matches!(self.changed.get(&n), Some(None)))
    }

    pub fn list(&self) -> Vec<String> {
        let mut v: BTreeSet<String> = self.names.iter().filter(|n| !n.ends_with('/')).cloned().collect();
        for (n, c) in &self.changed { if c.is_some() { v.insert(n.clone()); } else { v.remove(n); } }
        v.into_iter().collect()
    }

    pub fn read(&mut self, name: &str) -> Result<Option<Vec<u8>>, String> {
        let Some(real) = self.real(name) else { return Ok(None) };
        if let Some(c) = self.changed.get(&real) { return Ok(c.clone()); }
        let mut f = self.zip.by_name(&real).map_err(|e| format!("Fichier endommagé ({}) : {}", name, e))?;
        let mut v = Vec::new();
        f.read_to_end(&mut v).map_err(|e| format!("Fichier endommagé ({}) : {}", name, e))?;
        Ok(Some(v))
    }

    pub fn text(&mut self, name: &str) -> Result<Option<String>, String> {
        self.read(name)?.map(|b| String::from_utf8(b).map_err(|e| format!("Fichier endommagé ({}) : {}", name, e))).transpose()
    }

    pub fn need(&mut self, name: &str) -> Result<String, String> {
        self.text(name)?.ok_or_else(|| format!("Classeur incomplet : {} est absent.", name))
    }

    pub fn set(&mut self, name: &str, data: impl Into<Vec<u8>>) {
        let real = self.real(name).unwrap_or_else(|| name.to_string());
        self.changed.insert(real, Some(data.into()));
    }

    /// Writes a text part only when it is not what it already is.
    pub fn update(&mut self, name: &str, old: &str, new: String) {
        if old != new { self.set(name, new); }
    }

    pub fn remove(&mut self, name: &str) {
        if let Some(real) = self.real(name) {
            if self.names.contains(&real) { self.changed.insert(real, None); } else { self.changed.remove(&real); }
        }
    }

    pub fn is_changed(&self) -> bool { !self.changed.is_empty() }

    pub fn save(mut self) -> Result<Vec<u8>, String> {
        let mut out = ZipWriter::new(Cursor::new(Vec::new()));
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for i in 0..self.zip.len() {
            let f = self.zip.by_index_raw(i).map_err(|e| e.to_string())?;
            let name = f.name().to_string();
            match self.changed.remove(&name) {
                None => out.raw_copy_file(f).map_err(|e| e.to_string())?,
                Some(None) => {}
                Some(Some(data)) => {
                    out.start_file(name, opts).map_err(|e| e.to_string())?;
                    out.write_all(&data).map_err(|e| e.to_string())?;
                }
            }
        }
        for (name, data) in std::mem::take(&mut self.changed) {
            let Some(data) = data else { continue };
            out.start_file(name, opts).map_err(|e| e.to_string())?;
            out.write_all(&data).map_err(|e| e.to_string())?;
        }
        Ok(out.finish().map_err(|e| e.to_string())?.into_inner())
    }

    // Relationships ---------------------------------------------------------

    pub fn rels(&mut self, part: &str) -> Result<Vec<Rel>, String> {
        let Some(xml) = self.text(&rels_name(part))? else { return Ok(Vec::new()) };
        Ok(tags(&xml).filter(|t| t.name == "Relationship" && t.kind != Kind::Close).filter_map(|t| {
            let target = attr(t.src, "Target")?;
            let external = attr(t.src, "TargetMode").as_deref() == Some("External") || target.starts_with('#');
            Some(Rel {
                id: attr(t.src, "Id")?,
                kind: attr(t.src, "Type").and_then(|k| k.rsplit('/').next().map(str::to_string)).unwrap_or_default(),
                target: if external { target } else { resolve(part, &target) },
                external,
            })
        }).collect())
    }

    /// Target of the first relationship of a kind ("styles", "drawing"...).
    pub fn rel_of(&mut self, part: &str, kind: &str) -> Result<Option<String>, String> {
        Ok(self.rels(part)?.into_iter().find(|r| r.kind == kind && !r.external).map(|r| r.target))
    }

    pub fn add_rel(&mut self, part: &str, kind: &str, target: &str) -> Result<String, String> {
        let name = rels_name(part);
        let xml = self.text(&name)?.unwrap_or_else(|| RELS_ROOT.to_string());
        let used: Vec<String> = self.rels(part)?.into_iter().map(|r| r.id).collect();
        let id = (1..).map(|i| format!("rId{i}")).find(|i| !used.contains(i)).unwrap();
        let kind = if kind.contains("://") { kind.to_string() } else { format!("{REL_NS}/{kind}") };
        let root = elements(&xml, |_, d| d == 0);
        let root = root.first().ok_or("Classeur illisible : relations vides.")?;
        let new = append_to(&xml, root, &format!("<Relationship Id=\"{id}\" Type=\"{kind}\" Target=\"/{}\"/>", escape(target)));
        self.set(&name, new);
        Ok(id)
    }

    pub fn del_rels(&mut self, part: &str, mut gone: impl FnMut(&Rel) -> bool) -> Result<(), String> {
        let list = self.rels(part)?;
        let name = rels_name(part);
        let Some(xml) = self.text(&name)? else { return Ok(()) };
        let ids: Vec<String> = list.into_iter().filter(|r| gone(r)).map(|r| r.id).collect();
        let edits = named(&xml, "Relationship").iter().filter(|e| e.attr("Id").is_some_and(|i| ids.contains(&i))).map(|e| (e.tag.start, e.end, String::new())).collect();
        let new = splice(&xml, edits);
        self.update(&name, &xml, new);
        Ok(())
    }

    /// First free name of the form `xl/charts/chart{n}.xml`.
    pub fn free_name(&self, before: &str, after: &str) -> String {
        (1..).map(|i| format!("{before}{i}{after}")).find(|n| self.real(n).is_none()).unwrap()
    }

    pub fn add_part(&mut self, name: &str, content_type: &str, data: String) -> Result<(), String> {
        self.set(name, data);
        let ct = self.need("[Content_Types].xml")?;
        let root = elements(&ct, |_, d| d == 0);
        let root = root.first().ok_or("Classeur illisible : types absents.")?;
        let new = append_to(&ct, root, &format!("<Override PartName=\"/{}\" ContentType=\"{}\"/>", escape(name), content_type));
        self.set("[Content_Types].xml", new);
        Ok(())
    }

    /// Declares a file extension that has no type yet.
    pub fn default_type(&mut self, ext: &str, content_type: &str) -> Result<(), String> {
        let ct = self.need("[Content_Types].xml")?;
        if named(&ct, "Default").iter().any(|e| e.attr("Extension").is_some_and(|x| x.eq_ignore_ascii_case(ext))) { return Ok(()); }
        let root = elements(&ct, |_, d| d == 0);
        let Some(root) = root.first() else { return Ok(()) };
        // The defaults come before the overrides.
        let frag = with_prefix(&format!("<Default Extension=\"{ext}\" ContentType=\"{content_type}\"/>"), &root_prefix(&ct));
        let new = splice(&ct, vec![(root.tag.end, root.tag.end, frag)]);
        self.set("[Content_Types].xml", new);
        Ok(())
    }

    /// Parts reachable from the relationships of the package.
    pub fn reachable(&mut self) -> Result<BTreeSet<String>, String> {
        let mut seen = BTreeSet::new();
        let mut todo = vec![String::new()];
        while let Some(p) = todo.pop() {
            for r in self.rels(&p)? {
                if r.external { continue; }
                let Some(real) = self.real(&r.target) else { continue };
                if seen.insert(real.clone()) { todo.push(real); }
            }
        }
        Ok(seen)
    }

    /// Removes the parts that were in `before` and that nothing uses any more.
    pub fn collect(&mut self, before: &BTreeSet<String>) -> Result<(), String> {
        let now = self.reachable()?;
        let gone: Vec<String> = before.difference(&now).cloned().collect();
        self.drop_parts(&gone)
    }

    pub fn drop_parts(&mut self, gone: &[String]) -> Result<(), String> {
        if gone.is_empty() { return Ok(()); }
        for g in gone { self.remove(g); self.remove(&rels_name(g)); }
        let ct = self.need("[Content_Types].xml")?;
        let edits = named(&ct, "Override").iter().filter(|e| e.attr("PartName").is_some_and(|n| gone.iter().any(|g| g.eq_ignore_ascii_case(n.trim_start_matches('/'))))).map(|e| (e.tag.start, e.end, String::new())).collect();
        let new = splice(&ct, edits);
        self.update("[Content_Types].xml", &ct, new);
        Ok(())
    }

    pub fn content_types(&mut self) -> Result<HashMap<String, String>, String> {
        let ct = self.text("[Content_Types].xml")?.unwrap_or_default();
        Ok(named(&ct, "Override").iter().filter_map(|e| Some((e.attr("PartName")?.trim_start_matches('/').to_string(), e.attr("ContentType")?))).collect())
    }
}

pub fn rels_name(part: &str) -> String {
    match part.rsplit_once('/') { Some((dir, f)) => format!("{dir}/_rels/{f}.rels"), None => format!("_rels/{part}.rels") }
}

/// Target of a relationship, relative to the part that holds it.
fn resolve(part: &str, target: &str) -> String {
    let mut path: Vec<&str> = if target.starts_with('/') { Vec::new() } else { part.split('/').collect() };
    if !target.starts_with('/') { path.pop(); }
    for p in target.split(['/', '\\']) {
        match p { "" | "." => {} ".." => { path.pop(); } _ => path.push(p) }
    }
    path.join("/")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ooxml_text_edits_are_exact() {
        let x = "<?xml version=\"1.0\"?><!-- <a> --><x:r xmlns:x=\"u\"><x:c r='A1' t = \"s\"><v>1</v></x:c><x:e a=\">\"/></x:r>";
        let c = first(x, "c").unwrap();
        assert_eq!((c.inner(x), c.attr("t").as_deref(), c.depth), ("<v>1</v>", Some("s"), 1));
        assert_eq!(del_attr(c.tag.src, "t"), "<x:c r='A1'>");
        assert_eq!(set_attr(c.tag.src, "s", "4"), "<x:c s=\"4\" r='A1' t = \"s\">");
        assert_eq!(insert_child(x, &["c", "d", "e"], "d", "<d><f/></d>").matches("<x:d><x:f/></x:d><x:e").count(), 1);
        assert_eq!(resolve("xl/worksheets/s.xml", "../drawings/d.xml"), "xl/drawings/d.xml");
        assert_eq!(resolve("", "/xl/w.xml"), "xl/w.xml");
        assert_eq!(unescape("a&amp;<![CDATA[<b>]]>&#33;"), "a&<b>!");
    }
}
