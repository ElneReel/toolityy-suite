//! Information kept inside photos ($CAMERA_MODEL, $DATE_TAKEN_YYYY…), written as PowerRename does.

use exif::{In, Tag, Value};
use std::collections::HashMap;
use std::io::{BufReader, Read};
use std::path::Path;

pub const NAMES: [&str; 42] = [
    "CAMERA_MAKE", "CAMERA_MODEL", "LENS", "ISO", "APERTURE", "SHUTTER", "FOCAL", "FLASH", "WIDTH", "HEIGHT", "AUTHOR", "COPYRIGHT", "LATITUDE", "LONGITUDE",
    "DATE_TAKEN_YYYY", "DATE_TAKEN_YY", "DATE_TAKEN_MM", "DATE_TAKEN_DD", "DATE_TAKEN_HH", "DATE_TAKEN_mm", "DATE_TAKEN_SS", "EXPOSURE_BIAS", "ORIENTATION", "COLOR_SPACE", "ALTITUDE",
    "RIGHTS", "TITLE", "DESCRIPTION", "SUBJECT", "CREATOR", "CREATOR_TOOL", "DOCUMENT_ID", "INSTANCE_ID", "ORIGINAL_DOCUMENT_ID", "VERSION_ID",
    "CREATE_DATE_YYYY", "CREATE_DATE_YY", "CREATE_DATE_MM", "CREATE_DATE_DD", "CREATE_DATE_HH", "CREATE_DATE_mm", "CREATE_DATE_SS",
];

pub type Map = HashMap<&'static str, String>;

pub fn supported(p: &Path) -> bool {
    p.extension().map(|e| ["jpg", "jpeg", "png", "tif", "tiff", "heic", "heif", "avif"].contains(&e.to_string_lossy().to_lowercase().as_str())).unwrap_or(false)
}

/// Longest known name at the start of `s`.
pub fn name_at(s: &str) -> Option<&'static str> {
    NAMES.iter().filter(|n| s.starts_with(**n)).max_by_key(|n| n.len()).copied()
}

/// A value that can be part of a file name.
fn clean(s: &str) -> String {
    s.chars().map(|c| if "<>:\"/\\|?*".contains(c) || (c as u32) < 32 { '_' } else { c }).collect::<String>().trim_end_matches(['.', ' ']).to_string()
}

fn dates(m: &mut Map, names: [&'static str; 7], [y, mo, d, h, mi, s]: [u32; 6]) {
    let v = [format!("{y:04}"), format!("{:02}", y % 100), format!("{mo:02}"), format!("{d:02}"), format!("{h:02}"), format!("{mi:02}"), format!("{s:02}")];
    m.extend(names.into_iter().zip(v));
}

fn shutter(s: f64) -> String {
    if s <= 0.0 {
        return "0".into();
    }
    let r = (1.0 / s).round();
    if s >= 1.0 { format!("{s:.1}s") } else if r <= 1.0 { format!("{s:.3}s") } else { format!("1/{r:.0}s") }
}

fn coordinate(v: f64, latitude: bool) -> String {
    let side = match (latitude, v >= 0.0) { (true, true) => 'N', (true, false) => 'S', (false, true) => 'E', (false, false) => 'W' };
    let a = v.abs();
    format!("{}°{:.2}'{side}", a as u32, (a - a.floor()) * 60.0)
}

fn from_exif(e: &exif::Exif) -> Map {
    let mut m = Map::new();
    let get = |t: Tag| e.get_field(t, In::PRIMARY).map(|f| &f.value);
    let text = |t: Tag| match get(t) {
        Some(Value::Ascii(l)) => l.first().map(|b| String::from_utf8_lossy(b).trim_matches(['\0', ' ']).to_string()).filter(|s| !s.is_empty()),
        _ => None,
    };
    let uint = |t: Tag| get(t).and_then(|v| v.get_uint(0));
    let real = |t: Tag| match get(t) {
        Some(Value::Rational(l)) => l.first().filter(|r| r.denom != 0).map(|r| r.to_f64()),
        Some(Value::SRational(l)) => l.first().filter(|r| r.denom != 0).map(|r| r.to_f64()),
        _ => None,
    };
    let angle = |t: Tag, side: Tag, minus: &str| match get(t) {
        Some(Value::Rational(l)) if l.len() >= 3 && l.iter().all(|r| r.denom != 0) => {
            let a = l[0].to_f64() + l[1].to_f64() / 60.0 + l[2].to_f64() / 3600.0;
            Some(if text(side).as_deref() == Some(minus) { -a } else { a })
        }
        _ => None,
    };
    let mut put = |k: &'static str, v: Option<String>| { if let Some(v) = v { m.insert(k, v); } };
    put("CAMERA_MAKE", text(Tag::Make));
    put("CAMERA_MODEL", text(Tag::Model));
    put("LENS", text(Tag::LensModel));
    put("ISO", uint(Tag::PhotographicSensitivity).map(|i| format!("ISO {i}")));
    put("APERTURE", real(Tag::FNumber).map(|f| format!("f/{f:.1}")));
    put("SHUTTER", real(Tag::ExposureTime).map(shutter));
    put("FOCAL", real(Tag::FocalLength).map(|f| format!("{}mm", f as i64)));
    put("FLASH", uint(Tag::Flash).map(|f| if f & 1 == 1 { "Flash On" } else { "Flash Off" }.into()));
    put("WIDTH", uint(Tag::PixelXDimension).map(|v| v.to_string()));
    put("HEIGHT", uint(Tag::PixelYDimension).map(|v| v.to_string()));
    put("AUTHOR", text(Tag::Artist));
    put("COPYRIGHT", text(Tag::Copyright));
    put("LATITUDE", angle(Tag::GPSLatitude, Tag::GPSLatitudeRef, "S").map(|v| coordinate(v, true)));
    put("LONGITUDE", angle(Tag::GPSLongitude, Tag::GPSLongitudeRef, "W").map(|v| coordinate(v, false)));
    put("EXPOSURE_BIAS", real(Tag::ExposureBiasValue).map(|v| format!("{v:.2}")));
    put("ORIENTATION", uint(Tag::Orientation).map(|v| v.to_string()));
    put("COLOR_SPACE", uint(Tag::ColorSpace).map(|v| v.to_string()));
    let below = matches!(get(Tag::GPSAltitudeRef), Some(Value::Byte(b)) if b.first() == Some(&1));
    put("ALTITUDE", real(Tag::GPSAltitude).map(|v| format!("{:.2} m", if below { -v } else { v })));
    if let Some(d) = text(Tag::DateTimeOriginal).and_then(|t| exif::DateTime::from_ascii(t.as_bytes()).ok()) {
        dates(&mut m, ["DATE_TAKEN_YYYY", "DATE_TAKEN_YY", "DATE_TAKEN_MM", "DATE_TAKEN_DD", "DATE_TAKEN_HH", "DATE_TAKEN_mm", "DATE_TAKEN_SS"], [d.year as u32, d.month as u32, d.day as u32, d.hour as u32, d.minute as u32, d.second as u32]);
    }
    m
}

/// Properties of the XMP packet: name → values.
fn xmp_values(xml: &str) -> HashMap<String, Vec<String>> {
    use quick_xml::events::Event;
    let mut out: HashMap<String, Vec<String>> = HashMap::new();
    let mut r = quick_xml::Reader::from_str(xml);
    let mut path: Vec<String> = Vec::new();
    loop {
        match r.read_event() {
            Ok(ev @ (Event::Start(_) | Event::Empty(_))) => {
                let (e, open) = match &ev { Event::Start(e) => (e, true), Event::Empty(e) => (e, false), _ => unreachable!() };
                let name = String::from_utf8_lossy(e.name().as_ref()).to_string();
                if name == "rdf:Description" && path.iter().filter(|p| *p == "rdf:Description").count() == 0 {
                    for a in e.attributes().flatten() {
                        if let Ok(v) = a.unescape_value() {
                            out.entry(String::from_utf8_lossy(a.key.as_ref()).to_string()).or_default().push(v.to_string());
                        }
                    }
                }
                if open {
                    path.push(name);
                }
            }
            Ok(Event::End(_)) => { path.pop(); }
            Ok(Event::Text(t)) => {
                // x:xmpmeta / rdf:RDF / rdf:Description / property [/ rdf:Alt / rdf:li]
                let at = path.iter().position(|p| p == "rdf:Description").map(|i| i + 1);
                if let (Some(p), Ok(v)) = (at.and_then(|i| path.get(i)), t.unescape()) {
                    if !v.trim().is_empty() && at.map(|i| path[i + 1..].iter().all(|x| x.starts_with("rdf:"))).unwrap_or(false) {
                        out.entry(p.clone()).or_default().push(v.trim().to_string());
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => return out,
            _ => {}
        }
    }
}

fn from_xmp(xml: &str) -> Map {
    let all = xmp_values(xml);
    let mut m = Map::new();
    let mut put = |k: &[&'static str], from: &str, join: bool| {
        if let Some(l) = all.get(from) {
            let v = if join { l.join("; ") } else { l[0].clone() };
            for k in k { m.insert(k, v.clone()); }
        }
    };
    put(&["CREATOR", "AUTHOR"], "dc:creator", false);
    put(&["RIGHTS", "COPYRIGHT"], "dc:rights", false);
    put(&["TITLE"], "dc:title", false);
    put(&["DESCRIPTION"], "dc:description", false);
    put(&["SUBJECT"], "dc:subject", true);
    put(&["CREATOR_TOOL"], "xmp:CreatorTool", false);
    put(&["DOCUMENT_ID"], "xmpMM:DocumentID", false);
    put(&["INSTANCE_ID"], "xmpMM:InstanceID", false);
    put(&["ORIGINAL_DOCUMENT_ID"], "xmpMM:OriginalDocumentID", false);
    put(&["VERSION_ID"], "xmpMM:VersionID", false);
    // 2024-05-06T07:08:09+02:00, the time may be missing.
    if let Some(d) = all.get("xmp:CreateDate").map(|l| l[0].clone()) {
        let mut n = d.get(..19).or(d.get(..10)).unwrap_or("").split(['-', 'T', ':']).map(|x| x.parse::<u32>().ok());
        if let (Some(Some(y)), Some(Some(mo)), Some(Some(da))) = (n.next(), n.next(), n.next()) {
            let mut t = || n.next().flatten().unwrap_or(0);
            let time = [t(), t(), t()];
            dates(&mut m, ["CREATE_DATE_YYYY", "CREATE_DATE_YY", "CREATE_DATE_MM", "CREATE_DATE_DD", "CREATE_DATE_HH", "CREATE_DATE_mm", "CREATE_DATE_SS"], [y, mo, da, time[0], time[1], time[2]]);
        }
    }
    m
}

fn find(b: &[u8], what: &[u8]) -> Option<usize> {
    b.windows(what.len()).position(|w| w == what)
}

/// Values of one photo, ready for a file name. Empty when there is none.
pub fn read(p: &Path, xmp: bool) -> Map {
    let Ok(f) = std::fs::File::open(p) else { return Map::new() };
    let mut m = if xmp {
        let mut b = Vec::new();
        let _ = f.take(64 << 20).read_to_end(&mut b);
        let packet = find(&b, b"<x:xmpmeta").and_then(|s| Some(&b[s..s + find(&b[s..], b"</x:xmpmeta>")? + 12]));
        packet.map(|x| from_xmp(&String::from_utf8_lossy(x))).unwrap_or_default()
    } else {
        let mut m = exif::Reader::new().read_from_container(&mut BufReader::new(f)).map(|e| from_exif(&e)).unwrap_or_default();
        if !m.contains_key("WIDTH") || !m.contains_key("HEIGHT") {
            if let Ok((w, h)) = image::image_dimensions(p) {
                m.insert("WIDTH", w.to_string());
                m.insert("HEIGHT", h.to_string());
            }
        }
        m
    };
    m.values_mut().for_each(|v| *v = clean(v));
    m.retain(|_, v| !v.is_empty());
    m
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_are_written_like_powerrename() {
        assert_eq!((shutter(0.004), shutter(2.0), shutter(0.8), shutter(0.0)), ("1/250s".into(), "2.0s".into(), "0.800s".into(), "0".into()));
        assert_eq!((coordinate(48.5, true), coordinate(-2.25, false)), ("48°30.00'N".into(), "2°15.00'W".into()));
        assert_eq!(clean("f/2.8: a. "), "f_2.8_ a");
        assert_eq!(name_at("DATE_TAKEN_YYYY-x"), Some("DATE_TAKEN_YYYY"));
        assert_eq!(name_at("DATE"), None);
    }

    #[test]
    fn reads_exif_and_xmp_from_a_file() {
        // JPEG with an EXIF block (big endian): Make, and an XMP packet.
        let mut tiff = b"MM\0*\0\0\0\x08\0\x01\x01\x0f\0\x02\0\0\0\x06\0\0\0\x1a\0\0\0\0Canon\0".to_vec();
        let mut app = |head: &[u8], body: &mut Vec<u8>| { let n = (head.len() + body.len() + 2) as u16; [&[0xff, 0xe1][..], &n.to_be_bytes(), head, body].concat() };
        let mut x = br#"<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF><rdf:Description xmp:CreatorTool="Outil &amp; co" xmp:CreateDate="2024-05-06T07:08:09+02:00"><dc:title><rdf:Alt><rdf:li xml:lang="x-default">Mon: titre</rdf:li></rdf:Alt></dc:title><dc:subject><rdf:Bag><rdf:li>a</rdf:li><rdf:li>b</rdf:li></rdf:Bag></dc:subject></rdf:Description></rdf:RDF></x:xmpmeta>"#.to_vec();
        let file = [&[0xff, 0xd8][..], &app(b"Exif\0\0", &mut tiff), &app(b"http://ns.adobe.com/xap/1.0/\0", &mut x), &[0xff, 0xd9]].concat();
        let p = std::env::temp_dir().join(format!("toolityy_meta_{}.jpg", std::process::id()));
        std::fs::write(&p, file).unwrap();
        assert_eq!(read(&p, false).get("CAMERA_MAKE").map(String::as_str), Some("Canon"));
        let m = read(&p, true);
        let g = |k: &str| m.get(k).map(String::as_str);
        assert_eq!((g("TITLE"), g("SUBJECT"), g("CREATOR_TOOL"), g("CREATE_DATE_mm"), g("RIGHTS")), (Some("Mon_ titre"), Some("a; b"), Some("Outil & co"), Some("08"), None));
        std::fs::remove_file(p).unwrap();
    }
}
