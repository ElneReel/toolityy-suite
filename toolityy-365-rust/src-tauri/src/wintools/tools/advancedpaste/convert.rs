//! Text conversions: JSON from XML, INI, CSV or a table, Markdown and plain text from HTML.

/// JSON that keeps the order of what was copied.
#[derive(Debug, Clone, PartialEq)]
enum J { Null, S(String), L(Vec<J>), O(Vec<(String, J)>) }

impl J {
    fn write(&self, out: &mut String, depth: usize) {
        let pad = |out: &mut String, d: usize| { out.push('\n'); out.push_str(&"  ".repeat(d)); };
        let q = |s: &str| serde_json::Value::from(s).to_string();
        match self {
            J::Null => out.push_str("null"),
            J::S(s) => out.push_str(&q(s)),
            J::L(l) if l.is_empty() => out.push_str("[]"),
            J::O(l) if l.is_empty() => out.push_str("{}"),
            J::L(l) => {
                out.push('[');
                for (i, v) in l.iter().enumerate() {
                    if i > 0 { out.push(','); }
                    pad(out, depth + 1);
                    v.write(out, depth + 1);
                }
                pad(out, depth);
                out.push(']');
            }
            J::O(l) => {
                out.push('{');
                for (i, (k, v)) in l.iter().enumerate() {
                    if i > 0 { out.push(','); }
                    pad(out, depth + 1);
                    out.push_str(&q(k));
                    out.push_str(": ");
                    v.write(out, depth + 1);
                }
                pad(out, depth);
                out.push('}');
            }
        }
    }
}

/// JSON is kept, then XML, INI and CSV are tried; anything else becomes a list of lines.
pub fn to_json(text: &str, header: bool) -> String {
    if serde_json::from_str::<serde::de::IgnoredAny>(text).is_ok() {
        return text.to_string();
    }
    let j = xml(text).or_else(|| ini(text)).or_else(|| csv(text, header)).unwrap_or_else(|| J::L(lines(text).into_iter().map(|l| J::S(l.into())).collect()));
    let mut out = String::new();
    j.write(&mut out, 0);
    out
}

fn lines(t: &str) -> Vec<&str> {
    t.split(['\r', '\n']).filter(|l| !l.is_empty()).collect()
}

/// Same shape as Newtonsoft.Json: "@attribute", "#text", a list for repeated elements.
fn xml(text: &str) -> Option<J> {
    use quick_xml::events::{BytesStart, Event};
    if !text.trim_start().starts_with('<') {
        return None;
    }
    struct Node { name: String, kids: Vec<(String, J)>, text: String }
    fn attrs(b: &BytesStart) -> Option<Vec<(String, J)>> {
        b.attributes().map(|a| {
            let a = a.ok()?;
            Some((format!("@{}", String::from_utf8_lossy(a.key.as_ref())), J::S(a.unescape_value().ok()?.into_owned())))
        }).collect()
    }
    fn add(l: &mut Vec<(String, J)>, k: String, v: J) {
        match l.iter_mut().find(|x| x.0 == k) {
            Some((_, J::L(many))) => many.push(v),
            Some((_, one)) => { let first = std::mem::replace(one, J::Null); *one = J::L(vec![first, v]); }
            None => l.push((k, v)),
        }
    }
    fn done(mut n: Node) -> (String, J) {
        let t = n.text.trim().to_string();
        let v = if n.kids.is_empty() { if t.is_empty() { J::Null } else { J::S(t) } } else {
            if !t.is_empty() { n.kids.push(("#text".into(), J::S(t))); }
            J::O(n.kids)
        };
        (n.name, v)
    }
    let mut r = quick_xml::Reader::from_str(text);
    let mut stack = vec![Node { name: String::new(), kids: vec![], text: String::new() }];
    let name = |b: &BytesStart| String::from_utf8_lossy(b.name().as_ref()).into_owned();
    loop {
        match r.read_event().ok()? {
            Event::Start(b) => {
                if stack.len() > 200 || stack.len() == 1 && stack[0].kids.iter().any(|k| !k.0.starts_with('?')) { return None; }
                stack.push(Node { name: name(&b), kids: attrs(&b)?, text: String::new() });
            }
            Event::Empty(b) => {
                let (k, v) = done(Node { name: name(&b), kids: attrs(&b)?, text: String::new() });
                add(&mut stack.last_mut()?.kids, k, v);
            }
            Event::End(_) => {
                let (k, v) = done(stack.pop()?);
                add(&mut stack.last_mut()?.kids, k, v);
            }
            Event::Text(t) => stack.last_mut()?.text.push_str(&t.unescape().ok()?),
            Event::CData(t) => stack.last_mut()?.text.push_str(&String::from_utf8_lossy(&t)),
            Event::Decl(d) => {
                let mut l = vec![("@version".to_string(), J::S(String::from_utf8_lossy(&d.version().ok()?).into_owned()))];
                if let Some(Ok(e)) = d.encoding() { l.push(("@encoding".into(), J::S(String::from_utf8_lossy(&e).into_owned()))); }
                stack[0].kids.push(("?xml".into(), J::O(l)));
            }
            Event::Eof => break,
            _ => {}
        }
    }
    let root = stack.pop().filter(|_| stack.is_empty())?;
    (root.text.trim().is_empty() && root.kids.iter().filter(|k| !k.0.starts_with('?')).count() == 1).then_some(J::O(root.kids))
}

fn ini(text: &str) -> Option<J> {
    let l: Vec<&str> = lines(text).into_iter().filter(|l| !l.starts_with(';')).collect();
    let section = |s: &str| s.strip_prefix('[').and_then(|s| s.rsplit_once(']')).map(|(n, _)| n.trim().to_string()).filter(|n| !n.is_empty());
    if l.len() < 2 || section(l[0]).is_none() {
        return None;
    }
    let mut out: Vec<(String, J)> = Vec::new();
    for s in l {
        if let Some(n) = section(s) {
            if out.iter().any(|o| o.0 == n) { return None; }
            out.push((n, J::O(vec![])));
        } else {
            let (k, v) = s.split_once('=').map(|(k, v)| (k.trim().to_string(), v.trim_start().to_string())).filter(|x| !x.0.is_empty())?;
            let Some((_, J::O(cur))) = out.last_mut() else { return None };
            if cur.iter().any(|c| c.0 == k) { return None; }
            cur.push((k, J::S(v)));
        }
    }
    Some(J::O(out))
}

/// Rows of a CSV text; a quoted value may hold line breaks. None when a quote is not closed.
fn rows(text: &str, sep: char) -> Option<Vec<Vec<String>>> {
    let (mut all, mut row, mut cell, mut quoted, mut start) = (vec![], vec![], String::new(), false, true);
    let mut it = text.chars().peekable();
    while let Some(c) = it.next() {
        match c {
            '"' if quoted && it.peek() == Some(&'"') => { it.next(); cell.push('"'); }
            '"' if quoted => quoted = false,
            '"' if start => { quoted = true; start = false; }
            '\r' | '\n' if !quoted => {
                row.push(std::mem::take(&mut cell));
                let r = std::mem::take(&mut row);
                if r.len() > 1 || !r[0].is_empty() { all.push(r); }
                start = true;
            }
            c if c == sep && !quoted => { row.push(std::mem::take(&mut cell)); start = true; }
            c => { cell.push(c); start = false; }
        }
    }
    if quoted { return None; }
    row.push(cell);
    if row.len() > 1 || !row[0].is_empty() { all.push(row); }
    Some(all)
}

fn csv(text: &str, header: bool) -> Option<J> {
    let first = lines(text).first().copied()?;
    let (body, seps) = match first.to_ascii_lowercase().strip_prefix("sep=") {
        Some(s) if s.chars().count() == 1 => (text.split_once(first)?.1.trim_start_matches(['\r', '\n']), vec![s.chars().next()?]),
        _ => (text, vec![',', ';', '\t']),
    };
    // The separator that gives the most columns, the same number on every row.
    let r = seps.into_iter().filter_map(|s| rows(body, s)).filter(|r| r[0].len() > 1 && r.iter().all(|x| x.len() == r[0].len())).max_by_key(|r| r[0].len())?;
    if header && r.len() > 1 {
        let names = &r[0];
        let unique = names.iter().enumerate().all(|(i, n)| !n.trim().is_empty() && !names[..i].contains(n));
        if unique {
            return Some(J::L(r[1..].iter().map(|x| J::O(names.iter().cloned().zip(x.iter().cloned().map(J::S)).collect())).collect()));
        }
    }
    Some(J::L(r.into_iter().map(|x| J::L(x.into_iter().map(J::S).collect())).collect()))
}

/// The useful part of the "HTML Format" of the clipboard.
pub fn fragment(cf: &str) -> &str {
    let at = |k: &str| cf.find(k).and_then(|i| cf[i + k.len()..].split(['\r', '\n']).next()).and_then(|v| v.trim().parse::<usize>().ok());
    if let (Some(a), Some(b)) = (at("StartFragment:"), at("EndFragment:")) {
        if let Some(s) = cf.get(a..b) { return s; }
    }
    cf.find('<').map(|i| &cf[i..]).unwrap_or(cf)
}

#[derive(Debug)]
enum Node { Text(String), El(String, Vec<(String, String)>, Vec<Node>) }

const VOID: [&str; 14] = ["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"];
const BLOCK: [&str; 27] = ["address", "article", "aside", "blockquote", "body", "center", "dd", "details", "div", "dl", "dt", "fieldset", "figure", "footer", "form", "header", "html", "main", "nav", "p", "section", "summary", "figcaption", "caption", "ul", "ol", "table"];

/// Forgiving reader: unclosed and badly nested tags are accepted, as in a browser.
fn parse(html: &str) -> Vec<Node> {
    let mut stack: Vec<(String, Vec<(String, String)>, Vec<Node>)> = vec![(String::new(), vec![], vec![])];
    fn close(stack: &mut Vec<(String, Vec<(String, String)>, Vec<Node>)>) {
        if stack.len() > 1 {
            let (n, a, k) = stack.pop().unwrap();
            stack.last_mut().unwrap().2.push(Node::El(n, a, k));
        }
    }
    let mut s = html;
    while !s.is_empty() {
        let tag = s.starts_with("<") && s[1..].starts_with(|c: char| c.is_ascii_alphabetic() || matches!(c, '/' | '!' | '?'));
        if !tag {
            let first = s.chars().next().map_or(1, char::len_utf8);
            let end = s[first..].match_indices('<').map(|(i, _)| i + first).find(|i| s[i + 1..].starts_with(|c: char| c.is_ascii_alphabetic() || matches!(c, '/' | '!' | '?'))).unwrap_or(s.len());
            stack.last_mut().unwrap().2.push(Node::Text(entities(&s[..end])));
            s = &s[end..];
            continue;
        }
        if s.starts_with("<!--") {
            s = s.find("-->").map(|i| &s[i + 3..]).unwrap_or("");
            continue;
        }
        // End of the tag, outside quotes.
        let (mut q, mut end) = (None, s.len());
        for (i, c) in s.char_indices() {
            match (q, c) {
                (None, '>') => { end = i; break; }
                (None, '"' | '\'') => q = Some(c),
                (Some(x), c) if c == x => q = None,
                _ => {}
            }
        }
        let inner = &s[1..end];
        s = s.get(end + 1..).unwrap_or("");
        if inner.starts_with(['!', '?']) {
            continue;
        }
        if let Some(n) = inner.strip_prefix('/') {
            let n = n.trim().to_ascii_lowercase();
            if let Some(p) = stack.iter().rposition(|e| e.0 == n).filter(|p| *p > 0) {
                while stack.len() > p { close(&mut stack); }
            }
            continue;
        }
        let cut = inner.find(|c: char| c.is_whitespace() || c == '/').unwrap_or(inner.len());
        let (name, rest) = (inner[..cut].to_ascii_lowercase(), &inner[cut..]);
        if matches!(name.as_str(), "script" | "style" | "title" | "template" | "noscript") {
            let low = s.to_ascii_lowercase();
            s = low.find(&format!("</{name}")).and_then(|i| s[i..].find('>').map(|j| &s[i + j + 1..])).unwrap_or("");
            continue;
        }
        // Tags that end the previous one by themselves.
        let ends: &[&str] = match name.as_str() {
            "li" => &["li"], "td" | "th" => &["td", "th"], "tr" => &["td", "th", "tr"], "dd" | "dt" => &["dd", "dt"], "option" => &["option"],
            n if BLOCK.contains(&n) || n.starts_with('h') && n.len() == 2 => &["p"],
            _ => &[],
        };
        let stop = match name.as_str() { "li" => &["ul", "ol"][..], "td" | "th" | "tr" => &["table"], _ => &["li", "td", "th", "div", "blockquote", "table"] };
        while let Some(p) = stack.iter().rposition(|e| ends.contains(&e.0.as_str())) {
            if p == 0 || stack[p + 1..].iter().any(|e| stop.contains(&e.0.as_str())) { break; }
            while stack.len() > p { close(&mut stack); }
        }
        let a = attributes(rest);
        if VOID.contains(&name.as_str()) || rest.ends_with('/') && name.contains(':') || stack.len() > 400 {
            stack.last_mut().unwrap().2.push(Node::El(name, a, vec![]));
        } else {
            stack.push((name, a, vec![]));
        }
    }
    while stack.len() > 1 { close(&mut stack); }
    stack.pop().unwrap().2
}

fn attributes(mut s: &str) -> Vec<(String, String)> {
    let mut out = vec![];
    loop {
        s = s.trim_start_matches(|c: char| c.is_whitespace() || c == '/');
        if s.is_empty() { return out; }
        let n = s.find(|c: char| c.is_whitespace() || c == '=' || c == '/').filter(|n| *n > 0).unwrap_or(s.len().min(s.chars().next().map(char::len_utf8).unwrap_or(1).max(if s.starts_with('=') { 1 } else { s.len() })));
        let name = s[..n].to_ascii_lowercase();
        s = s[n..].trim_start();
        let mut v = String::new();
        if let Some(r) = s.strip_prefix('=') {
            let r = r.trim_start();
            if let Some(q) = r.chars().next().filter(|c| matches!(c, '"' | '\'')) {
                let e = r[1..].find(q).map(|i| i + 1).unwrap_or(r.len());
                v = entities(&r[1..e]);
                s = r.get(e + 1..).unwrap_or("");
            } else {
                let e = r.find(char::is_whitespace).unwrap_or(r.len());
                v = entities(&r[..e]);
                s = &r[e..];
            }
        }
        out.push((name, v));
    }
}

fn entities(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut s = s;
    while let Some(i) = s.find('&') {
        out.push_str(&s[..i]);
        s = &s[i..];
        let end = s[1..].find(|c: char| !(c.is_ascii_alphanumeric() || c == '#')).map(|e| e + 1).unwrap_or(s.len());
        let c = match &s[1..end] {
            n if n.starts_with("#x") || n.starts_with("#X") => u32::from_str_radix(&n[2..], 16).ok().and_then(char::from_u32),
            n if n.starts_with('#') => n[1..].parse().ok().and_then(char::from_u32),
            n => ENTITIES.iter().find(|e| e.0 == n).and_then(|e| e.1.chars().next()),
        };
        match c {
            Some(c) => { out.push(c); s = &s[end + s[end..].starts_with(';') as usize..]; }
            None => { out.push('&'); s = &s[1..]; }
        }
    }
    out + s
}

const ENTITIES: &[(&str, &str)] = &[
    ("amp", "&"), ("lt", "<"), ("gt", ">"), ("quot", "\""), ("apos", "'"), ("nbsp", "\u{a0}"), ("euro", "€"), ("copy", "©"), ("reg", "®"), ("trade", "™"), ("deg", "°"), ("hellip", "…"),
    ("ndash", "–"), ("mdash", "—"), ("lsquo", "‘"), ("rsquo", "’"), ("ldquo", "“"), ("rdquo", "”"), ("laquo", "«"), ("raquo", "»"), ("bull", "•"), ("middot", "·"), ("times", "×"), ("divide", "÷"),
    ("eacute", "é"), ("egrave", "è"), ("ecirc", "ê"), ("euml", "ë"), ("agrave", "à"), ("acirc", "â"), ("ccedil", "ç"), ("icirc", "î"), ("iuml", "ï"), ("ocirc", "ô"), ("ugrave", "ù"), ("ucirc", "û"), ("uuml", "ü"), ("oelig", "œ"), ("aelig", "æ"),
    ("Eacute", "É"), ("Egrave", "È"), ("Ecirc", "Ê"), ("Agrave", "À"), ("Ccedil", "Ç"), ("aacute", "á"), ("atilde", "ã"), ("auml", "ä"), ("aring", "å"), ("iacute", "í"), ("igrave", "ì"), ("ntilde", "ñ"), ("oacute", "ó"), ("ograve", "ò"), ("otilde", "õ"), ("ouml", "ö"), ("oslash", "ø"), ("uacute", "ú"), ("yacute", "ý"), ("yuml", "ÿ"), ("szlig", "ß"), ("Acirc", "Â"), ("Auml", "Ä"), ("Icirc", "Î"), ("Iuml", "Ï"), ("Ocirc", "Ô"), ("Ouml", "Ö"), ("Ucirc", "Û"), ("Ugrave", "Ù"), ("Uuml", "Ü"), ("Ntilde", "Ñ"), ("OElig", "Œ"), ("AElig", "Æ"),
    ("iexcl", "¡"), ("iquest", "¿"), ("cent", "¢"), ("pound", "£"), ("yen", "¥"), ("sect", "§"), ("para", "¶"), ("ordf", "ª"), ("ordm", "º"), ("plusmn", "±"), ("micro", "µ"), ("sup1", "¹"), ("frac14", "¼"), ("frac34", "¾"), ("sbquo", "\u{201a}"), ("bdquo", "\u{201e}"), ("lsaquo", "‹"), ("rsaquo", "›"), ("permil", "‰"), ("minus", "−"), ("le", "≤"), ("ge", "≥"), ("ne", "≠"), ("uarr", "↑"), ("darr", "↓"), ("shy", "\u{ad}"), ("zwnj", "\u{200c}"), ("zwj", "\u{200d}"), ("frac12", "½"), ("sup2", "²"), ("sup3", "³"), ("larr", "←"), ("rarr", "→"), ("thinsp", "\u{2009}"), ("ensp", "\u{2002}"), ("emsp", "\u{2003}"),
];

fn attr<'a>(a: &'a [(String, String)], k: &str) -> &'a str {
    a.iter().find(|x| x.0 == k).map(|x| x.1.as_str()).unwrap_or("")
}

struct Md { out: String, marks: bool }

pub fn to_markdown(html: &str) -> String {
    render(html, true)
}

pub fn html_to_text(html: &str) -> String {
    render(html, false)
}

fn render(html: &str, marks: bool) -> String {
    let mut m = Md { out: String::new(), marks };
    m.blocks(&parse(html));
    let mut out = String::new();
    let mut empty = 0;
    for l in m.out.lines() {
        // Two spaces at the end mean a line break in Markdown.
        let l = if marks && l.ends_with("  ") && !l.trim().is_empty() { format!("{}  ", l.trim_end()) } else { l.trim_end().to_string() };
        empty = if l.is_empty() { empty + 1 } else { 0 };
        if empty < 2 { out.push_str(&l); out.push('\n'); }
    }
    out.trim_matches('\n').trim_end().to_string()
}

fn is_block(n: &Node) -> bool {
    matches!(n, Node::El(t, _, _) if BLOCK.contains(&t.as_str()) || matches!(t.as_str(), "li" | "pre" | "hr" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "tr" | "td" | "th"))
}

fn has_block(n: &Node) -> bool {
    is_block(n) || matches!(n, Node::El(_, _, k) if k.iter().any(has_block))
}

fn raw(n: &[Node], out: &mut String) {
    for n in n {
        match n {
            Node::Text(t) => out.push_str(t),
            Node::El(t, _, k) => { if t == "br" { out.push('\n'); } raw(k, out); }
        }
    }
}

impl Md {
    fn gap(&mut self) {
        let e = self.out.trim_end_matches('\n').len();
        self.out.truncate(e);
        if !self.out.is_empty() { self.out.push_str("\n\n"); }
    }

    fn blocks(&mut self, nodes: &[Node]) {
        let mut line: Vec<&Node> = vec![];
        for n in nodes {
            if has_block(n) {
                self.para(&std::mem::take(&mut line));
                self.block(n);
            } else {
                line.push(n);
            }
        }
        self.para(&line);
    }

    fn para(&mut self, nodes: &[&Node]) {
        let t = self.inline(nodes);
        if t.trim().is_empty() { return; }
        self.gap();
        let t = t.trim_matches([' ', '\n']);
        // A text that starts like a title or a list is not one.
        let starts = t.starts_with(['#', '>']) || t.starts_with("- ") || t.starts_with("+ ") || t.trim_start_matches(|c: char| c.is_ascii_digit()).starts_with(". ") && t.starts_with(|c: char| c.is_ascii_digit());
        if self.marks && starts {
            let i = t.find(['#', '>', '-', '+', '.']).unwrap_or(0);
            self.out.push_str(&t[..i]);
            self.out.push('\\');
            self.out.push_str(&t[i..]);
        } else {
            self.out.push_str(t);
        }
        self.gap();
    }

    fn block(&mut self, n: &Node) {
        let Node::El(t, a, k) = n else { return };
        match t.as_str() {
            "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
                let x = self.inline(&k.iter().collect::<Vec<_>>()).replace('\n', " ");
                if x.trim().is_empty() { return; }
                self.gap();
                if self.marks { self.out.push_str(&"#".repeat(t[1..].parse().unwrap_or(1))); self.out.push(' '); }
                self.out.push_str(x.trim());
                self.gap();
            }
            "hr" => { self.gap(); if self.marks { self.out.push_str("---"); self.gap(); } }
            "pre" => {
                let mut x = String::new();
                raw(k, &mut x);
                let x = x.trim_matches('\n').replace("\r\n", "\n");
                self.gap();
                if self.marks {
                    let class = k.iter().find_map(|n| match n { Node::El(t, a, _) if t == "code" => Some(attr(a, "class")), _ => None }).unwrap_or(attr(a, "class"));
                    let lang = class.split([' ', ':']).find_map(|c| c.strip_prefix("language-").or(c.strip_prefix("lang-"))).unwrap_or("");
                    let mut fence = "```".to_string();
                    while x.contains(&fence) { fence.push('`'); }
                    self.out.push_str(&format!("{fence}{lang}\n{x}\n{fence}"));
                } else { self.out.push_str(&x); }
                self.gap();
            }
            "blockquote" => self.nested(k, |i| if i.is_empty() { ">".into() } else { format!("> {i}") }),
            "ul" | "ol" => self.list(t == "ol", attr(a, "start").parse().unwrap_or(1), k),
            "table" => self.table(k),
            _ => self.blocks(k),
        }
    }

    /// Renders apart, then puts something in front of each line.
    fn nested(&mut self, k: &[Node], f: impl Fn(&str) -> String) {
        let mut m = Md { out: String::new(), marks: self.marks };
        m.blocks(k);
        let t = m.out.trim_matches('\n').to_string();
        if t.is_empty() { return; }
        self.gap();
        for l in t.lines() {
            self.out.push_str(&if self.marks { f(l) } else { l.to_string() });
            self.out.push('\n');
        }
        self.gap();
    }

    fn list(&mut self, ordered: bool, start: usize, k: &[Node]) {
        self.gap();
        let mut i = start;
        for n in k {
            let kids = match n {
                Node::El(t, _, k) if t == "li" => k,
                // Word and others put the inner list beside the items.
                Node::El(t, _, _) if t == "ul" || t == "ol" => { let one = std::slice::from_ref(n); self.item(one, "  ", "  "); continue; }
                Node::El(_, _, k) if has_block(n) => k,
                _ => continue,
            };
            let mark = if ordered { format!("{i}. ") } else { "- ".to_string() };
            self.item(kids, &mark, &" ".repeat(mark.len()));
            i += 1;
        }
        self.gap();
    }

    fn item(&mut self, kids: &[Node], mark: &str, indent: &str) {
        let mut m = Md { out: String::new(), marks: self.marks };
        m.blocks(kids);
        // A list right under its item stays close to it.
        let t = m.out.trim_matches('\n').to_string();
        let mut prev = false;
        for (i, l) in t.lines().enumerate() {
            let listy = l.trim_start().starts_with("- ") || l.trim_start().split_once(". ").map(|x| x.0.parse::<u32>().is_ok()).unwrap_or(false);
            if prev && !listy { self.out.push('\n'); }
            prev = l.is_empty();
            if prev { continue; }
            self.out.push_str(if i == 0 { mark } else { indent });
            self.out.push_str(l);
            self.out.push('\n');
        }
        if t.is_empty() && !mark.trim().is_empty() { self.out.push_str(mark.trim_end()); self.out.push('\n'); }
    }

    fn table(&mut self, k: &[Node]) {
        let mut all: Vec<Vec<String>> = vec![];
        self.rows(k, &mut all);
        all.retain(|r| r.iter().any(|c| !c.is_empty()));
        let n = all.iter().map(Vec::len).max().unwrap_or(0);
        if n == 0 { return; }
        self.gap();
        for (i, r) in all.iter().enumerate() {
            let mut r = r.clone();
            r.resize(n, String::new());
            if self.marks {
                self.out.push_str(&format!("| {} |\n", r.join(" | ")));
                if i == 0 { self.out.push_str(&format!("|{}\n", " --- |".repeat(n))); }
            } else {
                self.out.push_str(&r.join("\t"));
                self.out.push('\n');
            }
        }
        self.gap();
    }

    fn rows(&self, k: &[Node], all: &mut Vec<Vec<String>>) {
        for n in k {
            let Node::El(t, _, k) = n else { continue };
            if t != "tr" { if t != "caption" && t != "colgroup" { self.rows(k, all); } continue; }
            let mut row = vec![];
            for c in k {
                let Node::El(t, a, k) = c else { continue };
                if t != "td" && t != "th" { continue; }
                let mut m = Md { out: String::new(), marks: self.marks };
                m.blocks(k);
                let x = m.out.trim().lines().map(str::trim).filter(|l| !l.is_empty()).collect::<Vec<_>>().join(if self.marks { "<br>" } else { " " });
                row.push(if self.marks { x.replace('|', "\\|") } else { x });
                for _ in 1..attr(a, "colspan").parse::<usize>().unwrap_or(1).min(50) { row.push(String::new()); }
            }
            all.push(row);
        }
    }

    fn inline(&self, nodes: &[&Node]) -> String {
        let mut out = String::new();
        for n in nodes { self.span(n, &mut out); }
        out
    }

    fn span(&self, n: &Node, out: &mut String) {
        match n {
            Node::Text(t) => {
                for w in t.split_inclusive([' ', '\n', '\r', '\t']) {
                    let c = w.trim_end_matches([' ', '\n', '\r', '\t']);
                    if self.marks { escape(c, out); } else { out.push_str(c); }
                    if c.len() < w.len() && !out.is_empty() && !out.ends_with([' ', '\n']) { out.push(' '); }
                }
            }
            Node::El(t, a, k) => {
                let inner = self.inline(&k.iter().collect::<Vec<_>>());
                let style = attr(a, "style").replace(' ', "").to_ascii_lowercase();
                let heavy = style.contains("font-weight:bold") || ["600", "700", "800", "900"].iter().any(|w| style.contains(&format!("font-weight:{w}")));
                let mark = match t.as_str() {
                    "br" => { while out.ends_with(' ') { out.pop(); } out.push_str(if self.marks && !out.is_empty() { "  \n" } else { "\n" }); return; }
                    "img" => { if self.marks && !attr(a, "src").is_empty() { out.push_str(&format!("![{}]({})", attr(a, "alt").replace(['[', ']', '\n'], " "), url(attr(a, "src")))); } return; }
                    "a" if self.marks => {
                        let h = attr(a, "href");
                        if h.is_empty() || h.starts_with('#') || h.to_ascii_lowercase().starts_with("javascript:") || inner.trim().is_empty() { out.push_str(&inner); } else { wrap(&inner, "[", &format!("]({})", url(h)), out); }
                        return;
                    }
                    "code" | "kbd" | "samp" | "tt" if self.marks => {
                        let mut x = String::new();
                        raw(k, &mut x);
                        let x = x.replace('\n', " ");
                        let f = if x.contains('`') { "``" } else { "`" };
                        if !x.trim().is_empty() { out.push_str(&format!("{f}{}{f}", x.trim())); }
                        return;
                    }
                    "input" => { if self.marks && attr(a, "type") == "checkbox" { out.push_str(if a.iter().any(|x| x.0 == "checked") { "[x] " } else { "[ ] " }); } return; }
                    // Google Docs wraps everything in a <b> that is not bold.
                    "b" | "strong" if !style.contains("font-weight:normal") && !style.contains("font-weight:400") => "**",
                    "i" | "em" if !style.contains("font-style:normal") => "*",
                    "s" | "del" | "strike" => "~~",
                    "span" if heavy && style.contains("font-style:italic") => "***",
                    "span" if heavy => "**",
                    "span" if style.contains("font-style:italic") => "*",
                    _ => "",
                };
                if mark.is_empty() || !self.marks || inner.trim().is_empty() || inner.starts_with(mark) { out.push_str(&inner); } else { wrap(&inner, mark, mark, out); }
            }
        }
    }
}

/// Marks must touch the words: spaces go outside.
fn wrap(s: &str, a: &str, b: &str, out: &mut String) {
    let t = s.trim();
    let lead = &s[..s.len() - s.trim_start().len()];
    if !lead.is_empty() && !out.is_empty() && !out.ends_with([' ', '\n']) { out.push(' '); }
    out.push_str(a);
    out.push_str(t);
    out.push_str(b);
    if s.trim_end().len() < s.len() { out.push(' '); }
}

fn url(u: &str) -> String {
    u.trim().replace(' ', "%20").replace('(', "%28").replace(')', "%29").replace('\n', "")
}

fn escape(w: &str, out: &mut String) {
    let c: Vec<char> = w.chars().collect();
    for (i, x) in c.iter().enumerate() {
        let word = |j: Option<&char>| j.map(|c| c.is_alphanumeric()).unwrap_or(false);
        let inside = *x == '_' && word(i.checked_sub(1).and_then(|j| c.get(j))) && word(c.get(i + 1));
        if matches!(x, '*' | '`' | '[' | ']' | '\\' | '<') || *x == '_' && !inside { out.push('\\'); }
        out.push(*x);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn j(s: &str) -> serde_json::Value { serde_json::from_str(&to_json(s, false)).unwrap() }

    #[test]
    fn json_from_everything() {
        use serde_json::json;
        assert_eq!(to_json("{\"b\":1,\"a\":2}", false), "{\"b\":1,\"a\":2}");
        assert_eq!(j("<?xml version=\"1.0\"?><r a=\"1\"><x>é &amp; b</x><x/><y><![CDATA[<z>]]></y></r>"), json!({ "?xml": { "@version": "1.0" }, "r": { "@a": "1", "x": ["é & b", null], "y": "<z>" } }));
        assert!(to_json("<r><b>1</b><a>2</a></r>", false).find("\"b\"") < to_json("<r><b>1</b><a>2</a></r>", false).find("\"a\""));
        assert_eq!(j("[un]\r\n; note\r\na = 1\r\nb=x=y\r\n[deux]\r\n"), json!({ "un": { "a": "1", "b": "x=y" }, "deux": {} }));
        assert_eq!(j("a;b\n\"1;2\";\"dit \"\"oui\"\"\""), json!([["a", "b"], ["1;2", "dit \"oui\""]]));
        assert_eq!(j("nom\tâge\r\nZoé\t12\r\n"), json!([["nom", "âge"], ["Zoé", "12"]]));
        assert_eq!(j("sep=|\na|b\nc|d"), json!([["a", "b"], ["c", "d"]]));
        assert_eq!(j("x\t\"deux\nlignes\"\ny\tz"), json!([["x", "deux\nlignes"], ["y", "z"]]));
        assert_eq!(j("Bonjour, ça va\nOui"), json!(["Bonjour, ça va", "Oui"]));
        assert_eq!(j("<p>pas fermé"), json!(["<p>pas fermé"]));
        assert_eq!(serde_json::from_str::<serde_json::Value>(&to_json("nom;ville\nA;B\nC;D", true)).unwrap(), json!([{ "nom": "A", "ville": "B" }, { "nom": "C", "ville": "D" }]));
    }

    #[test]
    fn markdown_blocks() {
        assert_eq!(to_markdown("<h1>Titre</h1><p>Un <b>mot</b> et <i>un </i>autre.</p><hr><blockquote><p>cité</p><p>deux</p></blockquote>"), "# Titre\n\nUn **mot** et *un* autre.\n\n---\n\n> cité\n>\n> deux");
        assert_eq!(to_markdown("<ul><li>a<li>b<ul><li>c</ul></ul><ol start=3><li><p>x</p></li><li>y</li></ol>"), "- a\n- b\n  - c\n\n3. x\n4. y");
        assert_eq!(to_markdown("<pre><code class=\"language-rust\">fn a() {\n  1 &lt; 2\n}</code></pre>"), "```rust\nfn a() {\n  1 < 2\n}\n```");
        assert_eq!(to_markdown("<table><tr><th>A</th><th>B</th></tr><tr><td>1|2</td><td>x<br>y</td></tr></table>"), "| A | B |\n| --- | --- |\n| 1\\|2 | x<br>y |");
    }

    #[test]
    fn markdown_inline() {
        assert_eq!(to_markdown("<a href='https://a.b/c d'>lien</a> <code>a*b</code> 2*3 snake_case _x <img src=i.png alt=z><script>bad()</script><!-- c -->"), "[lien](https://a.b/c%20d) `a*b` 2\\*3 snake_case \\_x ![z](i.png)");
        assert_eq!(to_markdown("<b style='font-weight:normal'><span style='font-weight:700'>gras</span> non</b>"), "**gras** non");
        assert_eq!(to_markdown("un<br>deux<div>trois</div>"), "un  \ndeux\n\ntrois");
        assert_eq!(to_markdown("<p># pas un titre</p><p>1. non plus</p>"), "\\# pas un titre\n\n1\\. non plus");
        assert_eq!(to_markdown("<a href=\"javascript:x()\">non</a>"), "non");
    }

    #[test]
    fn text_from_html() {
        assert_eq!(html_to_text("<div>Un <b>deux</b>&nbsp;!</div><ul><li>a</li></ul><table><tr><td>1</td><td>2</td></tr></table>"), "Un deux\u{a0}!\n\n- a\n\n1\t2");
    }

    #[test]
    fn broken_html_never_fails() {
        for h in ["<", "<a", "</", "<a href=", "<p <b>x", "a<b", "&#x110000; &zzz; &", "<é>é</é>", "<a =é b>é", "<table><td>1<tr><td>2", "é<é<a>é", "<ul><li><table><tr><td><li>x</table>", "<a / = '>"] {
            to_markdown(h);
            html_to_text(h);
        }
        let deep = "<div>".repeat(3000) + "x";
        assert_eq!(to_markdown(&deep), "x");
        assert_eq!(to_markdown("a < b & c"), "a \\< b & c");
        use rand::{Rng, SeedableRng};
        let mut r = rand::rngs::StdRng::seed_from_u64(3);
        let bits = ["<", ">", "/", "p", "li", "table", "td", " ", "=", "\"", "'", "é", "&", "amp;", "<!--", "-->", "ul", "\n", "<b>", "</b>", "a", "<pre>", "1."];
        for _ in 0..3000 {
            let s: String = (0..r.gen_range(1..25)).map(|_| bits[r.gen_range(0..bits.len())]).collect();
            to_markdown(&s);
            to_json(&s, true);
        }
    }

    #[test]
    fn clipboard_header_is_removed() {
        let body = "<html><body><!--StartFragment--><b>é</b><!--EndFragment--></body></html>";
        let head = |a: usize, b: usize| format!("Version:0.9\r\nStartHTML:00000105\r\nEndHTML:00000200\r\nStartFragment:{a:08}\r\nEndFragment:{b:08}\r\n");
        let n = head(0, 0).len();
        let a = n + body.find("<b>").unwrap();
        let s = head(a, a + "<b>é</b>".len()) + body;
        assert_eq!(fragment(&s), "<b>é</b>");
        assert_eq!(fragment("Version:0.9\nStartFragment:99999\n<i>x</i>"), "<i>x</i>");
    }
}