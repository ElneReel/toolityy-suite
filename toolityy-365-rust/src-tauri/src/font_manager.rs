use crate::store;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use native_tls::TlsConnector;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FreeFontInfo {
    pub name: String,
    pub category: String,
    pub hint: String,
    pub cached: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoadedFontFace {
    pub family: String,
    #[serde(rename = "requestedFamily")]
    pub requested_family: String,
    pub weight: String,
    pub style: String,
    pub format: String,
    pub data_base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EnsureFontResult {
    pub requested: String,
    pub resolved: String,
    pub status: String, // "system" | "cached" | "downloaded" | "fallback" | "unavailable"
    pub faces: Vec<LoadedFontFace>,
}

/// 32+ curated royalty-free (SIL OFL / Apache 2.0) fonts ready for Documents, Slides & PDF
pub fn curated_free_fonts() -> Vec<(&'static str, &'static str, &'static str)> {
    vec![
        // Bureau & Modernes (Sans-serif)
        ("Inter", "Moderne", "Très lisible pour tous documents"),
        ("Carlito", "Bureau", "Équivalent libre exact de Calibri"),
        ("Arimo", "Bureau", "Équivalent libre exact d’Arial"),
        ("Roboto", "Moderne", "Clair et polyvalent"),
        ("Open Sans", "Moderne", "Idéal pour courriers et rapports"),
        ("Lato", "Moderne", "Élégant et doux à lire"),
        ("Source Sans 3", "Bureau", "Professionnel et net"),
        ("Nunito", "Arrondie", "Amical et très lisible"),
        ("Work Sans", "Moderne", "Épuré pour présentations"),
        ("Plus Jakarta Sans", "Moderne", "Contemporain"),
        ("DM Sans", "Moderne", "Géométrique et propre"),
        ("Montserrat", "Titres", "Parfait pour titres et affiches"),
        ("Poppins", "Titres", "Moderne et impactant"),
        ("Raleway", "Titres", "Fin et raffiné"),
        ("Ubuntu", "Moderne", "Humain et chaleureux"),
        ("Fira Sans", "Bureau", "Haute lisibilité"),
        ("Noto Sans", "Universelle", "Supporte toutes les langues"),
        // Classiques & Livres (Serif)
        ("Caladea", "Classique", "Équivalent libre exact de Cambria"),
        ("Tinos", "Classique", "Équivalent libre exact de Times New Roman"),
        ("Gelasio", "Classique", "Équivalent libre de Georgia"),
        ("Merriweather", "Éditorial", "Confortable pour longs textes"),
        ("Lora", "Éditorial", "Élégant pour courriers officiels"),
        ("Playfair Display", "Titres chic", "Style magazine et invitations"),
        ("PT Serif", "Classique", "Équilibré pour rapports"),
        ("EB Garamond", "Classique", "Typographie de livre traditionnelle"),
        ("Libre Baskerville", "Classique", "Raffiné et intemporel"),
        ("Crimson Pro", "Éditorial", "Doux pour la lecture imprimée"),
        // Manuscrites & Créatives
        ("Caveat", "Manuscrite", "Style écriture à la main"),
        ("Dancing Script", "Calligraphie", "Invitations, cartes et signatures"),
        ("Pacifico", "Créative", "Titres rétro et festifs"),
        ("Oswald", "Affiche", "Condensée pour grands titres"),
        // Chasse fixe (Tableaux & Codes)
        ("JetBrains Mono", "Alignée", "Chiffres et tableaux parfaitement alignés"),
        ("Cousine", "Alignée", "Équivalent libre de Courier New"),
    ]
}

/// Map proprietary Windows/Office fonts to exact metric-compatible free OFL equivalents
fn map_proprietary_to_free(name: &str) -> Option<&'static str> {
    match name.trim().to_ascii_lowercase().as_str() {
        "calibri" | "calibri light" => Some("Carlito"),
        "cambria" => Some("Caladea"),
        "arial" | "arial narrow" | "helvetica" | "helvetica neue" => Some("Arimo"),
        "times new roman" | "times" => Some("Tinos"),
        "georgia" => Some("Gelasio"),
        "courier new" | "courier" => Some("Cousine"),
        "garamond" => Some("EB Garamond"),
        "baskerville" => Some("Libre Baskerville"),
        "trebuchet ms" | "verdana" | "tahoma" | "segoe ui" => Some("Open Sans"),
        "comic sans ms" => Some("Caveat"),
        "impact" => Some("Oswald"),
        _ => None,
    }
}

fn fonts_cache_dir() -> PathBuf {
    let dir = store::get_appdata_root().join("fonts");
    let _ = fs::create_dir_all(&dir);
    dir
}

fn slugify_font(name: &str) -> String {
    name.trim()
        .to_ascii_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect()
}

/// A font file added by the user, kept in the same folder as the others.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct ImportedFont {
    family: String,
    weight: String,
    style: String,
    format: String,
    file: String,
}

fn imported_fonts(dir: &Path) -> Vec<ImportedFont> {
    fs::read(dir.join("imported.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

#[derive(Debug, PartialEq)]
struct FontNames {
    family: String,
    bold: bool,
    italic: bool,
    format: &'static str,
    /// The maker forbids putting it in documents.
    restricted: bool,
}

/// Reads the family and the style written inside a TTF or OTF file.
fn read_font(b: &[u8]) -> Result<FontNames, String> {
    let u16_at = |o: usize| b.get(o..o + 2).map(|x| u16::from_be_bytes([x[0], x[1]]) as usize);
    let u32_at = |o: usize| Some(u16_at(o)? << 16 | u16_at(o + 2)?);
    let format = match b.get(..4) {
        Some([0, 1, 0, 0]) | Some(b"true") => "truetype",
        Some(b"OTTO") => "opentype",
        Some(b"ttcf") => return Err("Ce fichier regroupe plusieurs polices (TTC). Choisissez un fichier TTF ou OTF.".into()),
        Some(b"wOFF") | Some(b"wOF2") => return Err("Police pour site Web (WOFF). Choisissez un fichier TTF ou OTF.".into()),
        _ => return Err("Ce fichier n’est pas une police TTF ou OTF.".into()),
    };
    let read = || -> Option<FontNames> {
        let table = |tag: &[u8]| {
            (0..u16_at(4)?).map(|i| 12 + i * 16).find(|&r| b.get(r..r + 4) == Some(tag)).and_then(|r| u32_at(r + 8))
        };
        let (name, os2) = (table(b"name")?, table(b"OS/2"));
        table(b"cmap")?;
        let texts = name + u16_at(name + 4)?;
        let mut best: Option<(u8, String)> = None;
        for i in 0..u16_at(name + 2)? {
            let r = name + 6 + i * 12;
            let (platform, lang, id, len, off) = (u16_at(r)?, u16_at(r + 4)?, u16_at(r + 6)?, u16_at(r + 8)?, u16_at(r + 10)?);
            // Family as Windows groups it: at most four styles.
            if id != 1 || !matches!(platform, 0 | 1 | 3) {
                continue;
            }
            let raw = b.get(texts + off..texts + off + len)?;
            let s = if platform == 1 {
                raw.iter().map(|&c| c as char).collect()
            } else {
                String::from_utf16_lossy(&raw.chunks_exact(2).map(|x| u16::from_be_bytes([x[0], x[1]])).collect::<Vec<_>>())
            };
            let rank = if platform == 3 && lang == 0x409 { 3 } else if platform == 3 { 2 } else { 1 };
            if best.as_ref().is_none_or(|x| x.0 < rank) {
                best = Some((rank, s));
            }
        }
        // These characters would break the CSS that uses the name.
        let family: String = best?.1.chars().filter(|c| !c.is_control() && !"\"'\\;{}<>,".contains(*c)).take(80).collect();
        let family = family.trim().to_string();
        let sel = os2.and_then(|o| u16_at(o + 62)).unwrap_or(0);
        let rights = os2.and_then(|o| u16_at(o + 8)).unwrap_or(0);
        (!family.is_empty()).then_some(FontNames { family, bold: sel & 32 != 0, italic: sel & 1 != 0, format, restricted: rights & 0xF == 2 })
    };
    read().ok_or_else(|| "Cette police est abîmée ou incomplète.".into())
}

#[derive(Debug, Serialize)]
pub struct FontImport {
    pub family: String,
    pub bold: bool,
    pub italic: bool,
    pub restricted: bool,
    pub faces: Vec<LoadedFontFace>,
}

fn import_into(dir: &Path, path: &Path) -> Result<FontImport, String> {
    let size = fs::metadata(path).map_err(|e| format!("Lecture impossible : {e}"))?.len();
    if size > 60 * 1024 * 1024 {
        return Err("Fichier trop gros pour une police.".into());
    }
    let bytes = fs::read(path).map_err(|e| format!("Lecture impossible : {e}"))?;
    let n = read_font(&bytes)?;
    let digest = hex::encode(Sha256::digest(&bytes));
    let file = format!("import_{}.{}", &digest[..16], if n.format == "opentype" { "otf" } else { "ttf" });
    store::write_atomic(&dir.join(&file), &bytes)?;
    let mut all = imported_fonts(dir);
    let (weight, style) = (if n.bold { "700" } else { "400" }, if n.italic { "italic" } else { "normal" });
    let same = |x: &ImportedFont| x.family.eq_ignore_ascii_case(&n.family) && x.weight == weight && x.style == style;
    let old: Vec<String> = all.iter().filter(|x| same(x) && x.file != file).map(|x| x.file.clone()).collect();
    all.retain(|x| !same(x));
    all.push(ImportedFont { family: n.family.clone(), weight: weight.into(), style: style.into(), format: n.format.into(), file });
    store::write_atomic(&dir.join("imported.json"), &serde_json::to_vec_pretty(&all).map_err(|e| e.to_string())?)?;
    // Copies made here, replaced by the new file.
    for f in old.iter().filter(|f| !all.iter().any(|x| &x.file == *f)) {
        let _ = fs::remove_file(dir.join(f));
    }
    Ok(FontImport { faces: imported_faces(dir, &n.family, &n.family), family: n.family, bold: n.bold, italic: n.italic, restricted: n.restricted })
}

fn imported_faces(dir: &Path, requested: &str, family: &str) -> Vec<LoadedFontFace> {
    imported_fonts(dir)
        .into_iter()
        .filter(|x| x.family.eq_ignore_ascii_case(family) && !x.file.contains(['/', '\\', ':']))
        .filter_map(|x| {
            Some(LoadedFontFace {
                data_base64: B64.encode(fs::read(dir.join(&x.file)).ok()?),
                family: x.family,
                requested_family: requested.to_string(),
                weight: x.weight,
                style: x.style,
                format: x.format,
            })
        })
        .collect()
}

/// Adds a TTF or OTF file to the fonts of the app. Nothing is installed in Windows.
#[tauri::command]
pub async fn fonts_import(path: String) -> Result<FontImport, String> {
    tauri::async_runtime::spawn_blocking(move || import_into(&fonts_cache_dir(), Path::new(&path))).await.map_err(|e| e.to_string())?
}

/// Asks Windows itself: file names say little ("times.ttf", "calibri.ttf").
#[cfg(target_os = "windows")]
fn is_installed_on_system(font_name: &str) -> bool {
    use windows::Win32::Foundation::LPARAM;
    use windows::Win32::Graphics::Gdi::{EnumFontFamiliesExW, GetDC, ReleaseDC, DEFAULT_CHARSET, LOGFONTW, TEXTMETRICW};
    struct Search {
        name: String,
        found: bool,
    }
    unsafe extern "system" fn each(f: *const LOGFONTW, _: *const TEXTMETRICW, _: u32, p: LPARAM) -> i32 {
        let s = &mut *(p.0 as *mut Search);
        let face = &(*f).lfFaceName;
        let n = face.iter().position(|&c| c == 0).unwrap_or(face.len());
        // Windows may answer with a replacement font.
        s.found |= String::from_utf16_lossy(&face[..n]).to_lowercase() == s.name;
        !s.found as i32
    }
    let name: Vec<u16> = font_name.trim().encode_utf16().collect();
    if name.is_empty() || name.len() > 31 {
        return false;
    }
    let mut lf = LOGFONTW { lfCharSet: DEFAULT_CHARSET, ..Default::default() };
    lf.lfFaceName[..name.len()].copy_from_slice(&name);
    let mut s = Search { name: font_name.trim().to_lowercase(), found: false };
    unsafe {
        let dc = GetDC(None);
        EnumFontFamiliesExW(dc, &lf, Some(each), LPARAM(&mut s as *mut Search as isize), 0);
        ReleaseDC(None, dc);
    }
    s.found
}

#[cfg(not(target_os = "windows"))]
fn is_installed_on_system(font_name: &str) -> bool {
    let needle = font_name.trim().to_ascii_lowercase().replace(' ', "");
    if needle.is_empty() { return false; }
    let mut dirs_to_check: Vec<PathBuf> = Vec::new();
    #[cfg(target_os = "macos")]
    {
        dirs_to_check.push(PathBuf::from("/System/Library/Fonts"));
        dirs_to_check.push(PathBuf::from("/Library/Fonts"));
        if let Some(h) = dirs::home_dir() { dirs_to_check.push(h.join("Library/Fonts")); }
    }
    #[cfg(not(target_os = "macos"))]
    {
        dirs_to_check.push(PathBuf::from("/usr/share/fonts"));
        if let Some(h) = dirs::home_dir() { dirs_to_check.push(h.join(".local/share/fonts")); }
    }

    for d in dirs_to_check {
        if let Ok(rd) = fs::read_dir(d) {
            for e in rd.flatten() {
                let fname = e.file_name().to_string_lossy().to_ascii_lowercase().replace([' ', '-', '_'], "");
                if fname.starts_with(&needle) && (fname.ends_with(".ttf") || fname.ends_with(".otf") || fname.ends_with(".ttc")) {
                    return true;
                }
            }
        }
    }
    false
}

/// Minimal HTTPS GET over native-tls (Windows Schannel / macOS Security.framework)
fn https_get(host: &str, path_and_query: &str, user_agent: &str) -> Result<Vec<u8>, String> {
    let tcp = TcpStream::connect((host, 443)).map_err(|e| format!("Réseau indisponible : {}", e))?;
    let _ = tcp.set_read_timeout(Some(Duration::from_secs(12)));
    let _ = tcp.set_write_timeout(Some(Duration::from_secs(12)));
    let connector = TlsConnector::new().map_err(|e| e.to_string())?;
    let mut tls = connector.connect(host, tcp).map_err(|e| e.to_string())?;

    let req = format!(
        "GET {} HTTP/1.1\r\nHost: {}\r\nUser-Agent: {}\r\nAccept: */*\r\nConnection: close\r\n\r\n",
        path_and_query, host, user_agent
    );
    tls.write_all(req.as_bytes()).map_err(|e| e.to_string())?;
    tls.flush().map_err(|e| e.to_string())?;

    let mut raw = Vec::new();
    tls.read_to_end(&mut raw).map_err(|e| e.to_string())?;

    let split_pos = raw.windows(4).position(|w| w == b"\r\n\r\n").ok_or("Réponse HTTP invalide")?;
    let header_str = String::from_utf8_lossy(&raw[..split_pos]);
    let status_line = header_str.lines().next().unwrap_or("");
    if !status_line.contains("200") {
        return Err(format!("Police introuvable ({})", status_line.trim()));
    }
    let body = &raw[split_pos + 4..];
    if header_str.to_ascii_lowercase().contains("transfer-encoding: chunked") {
        Ok(decode_chunked(body))
    } else {
        Ok(body.to_vec())
    }
}

fn decode_chunked(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < data.len() {
        let Some(crlf) = data[i..].windows(2).position(|w| w == b"\r\n") else { break; };
        let len_str = String::from_utf8_lossy(&data[i..i + crlf]);
        let hex_part = len_str.split(';').next().unwrap_or("").trim();
        let Ok(chunk_len) = usize::from_str_radix(hex_part, 16) else { break; };
        i += crlf + 2;
        if chunk_len == 0 || i + chunk_len > data.len() { break; }
        out.extend_from_slice(&data[i..i + chunk_len]);
        i += chunk_len + 2;
    }
    out
}

fn encode_query_family(name: &str) -> String {
    let mut out = String::new();
    for ch in name.trim().chars() {
        if ch == ' ' {
            out.push('+');
        } else if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            out.push(ch);
        }
    }
    out
}

fn load_cached_faces(requested: &str, resolved: &str) -> Vec<LoadedFontFace> {
    let slug = slugify_font(resolved);
    let dir = fonts_cache_dir();
    let own = imported_faces(&dir, requested, resolved);
    if !own.is_empty() {
        return own;
    }
    let specs = [
        ("400", "normal", format!("{}_400.ttf", slug)),
        ("700", "normal", format!("{}_700.ttf", slug)),
        ("400", "italic", format!("{}_400i.ttf", slug)),
    ];
    let mut faces = Vec::new();
    for (weight, style, fname) in specs {
        let p = dir.join(&fname);
        if let Ok(bytes) = fs::read(&p) {
            if bytes.len() > 256 {
                faces.push(LoadedFontFace {
                    family: resolved.to_string(),
                    requested_family: requested.to_string(),
                    weight: weight.into(),
                    style: style.into(),
                    format: "truetype".into(),
                    data_base64: B64.encode(&bytes),
                });
            }
        }
    }
    faces
}

fn download_google_font_to_cache(family: &str) -> Result<usize, String> {
    let q = encode_query_family(family);
    if q.is_empty() {
        return Err("Nom de police vide.".into());
    }
    // Use classic desktop User-Agent so Google Fonts returns clean universal .ttf URLs!
    let ua = "Mozilla/5.0 (compatible; Toolityy365/1.0)";
    let css_bytes = https_get(
        "fonts.googleapis.com",
        &format!("/css2?family={}:ital,wght@0,400;0,700;1,400&display=swap", q),
        ua,
    )
    .or_else(|_| https_get("fonts.googleapis.com", &format!("/css2?family={}:wght@400;700&display=swap", q), ua))
    .or_else(|_| https_get("fonts.googleapis.com", &format!("/css2?family={}&display=swap", q), ua))?;

    let css = String::from_utf8_lossy(&css_bytes);
    let slug = slugify_font(family);
    let dir = fonts_cache_dir();
    let mut saved = 0usize;
    let mut seen_slots = HashSet::new();

    for block in css.split("@font-face").skip(1) {
        let is_italic = block.contains("font-style: italic");
        let is_bold = block.contains("font-weight: 700") || block.contains("font-weight: 600");
        let slot = if is_italic { "400i" } else if is_bold { "700" } else { "400" };
        if !seen_slots.insert(slot) {
            continue;
        }
        if let Some(u_start) = block.find("url(https://fonts.gstatic.com/") {
            let after = &block[u_start + 4..];
            if let Some(u_end) = after.find(')') {
                let full_url = &after[..u_end];
                if let Some(path_part) = full_url.strip_prefix("https://fonts.gstatic.com") {
                    if let Ok(font_bytes) = https_get("fonts.gstatic.com", path_part, ua) {
                        if font_bytes.len() > 256 {
                            let dest = dir.join(format!("{}_{}.ttf", slug, slot));
                            if fs::write(dest, &font_bytes).is_ok() {
                                saved += 1;
                            }
                        }
                    }
                }
            }
        }
    }

    if saved == 0 {
        return Err(format!("Police « {} » non disponible gratuitement.", family));
    }
    Ok(saved)
}

pub fn list_font_catalog() -> Vec<FreeFontInfo> {
    let dir = fonts_cache_dir();
    let mut own: Vec<String> = imported_fonts(&dir).into_iter().map(|x| x.family).collect();
    own.sort_by_key(|f| f.to_lowercase());
    own.dedup();
    let own = own.into_iter().map(|name| FreeFontInfo { name, category: "Mes polices".into(), hint: "Ajoutée par vous".into(), cached: true });
    let curated: Vec<_> = curated_free_fonts()
        .into_iter()
        .map(|(name, category, hint)| {
            let cached = dir.join(format!("{}_400.ttf", slugify_font(name))).exists();
            FreeFontInfo {
                name: name.into(),
                category: category.into(),
                hint: hint.into(),
                cached,
            }
        })
        .collect();
    let own: Vec<_> = own.filter(|o| !curated.iter().any(|c| c.name.eq_ignore_ascii_case(&o.name))).collect();
    own.into_iter().chain(curated).collect()
}

pub fn list_all_cached_faces() -> Vec<LoadedFontFace> {
    let mut out = Vec::new();
    for f in list_font_catalog() {
        out.extend(load_cached_faces(&f.name, &f.name));
    }
    out
}

/// Ensure a font is available: checks OS system fonts, local offline cache, or auto-downloads free OFL font!
pub fn ensure_font_available(font_name: &str) -> EnsureFontResult {
    let requested = font_name.trim().to_string();
    if requested.is_empty() {
        return EnsureFontResult {
            requested,
            resolved: String::new(),
            status: "unavailable".into(),
            faces: vec![],
        };
    }

    // 1. Already cached locally under exact name?
    let exact_cached = load_cached_faces(&requested, &requested);
    if !exact_cached.is_empty() {
        return EnsureFontResult {
            requested: requested.clone(),
            resolved: requested,
            status: "cached".into(),
            faces: exact_cached,
        };
    }

    // 2. Installed natively on user's Windows/macOS/Linux OS?
    if is_installed_on_system(&requested) {
        return EnsureFontResult {
            requested: requested.clone(),
            resolved: requested,
            status: "system".into(),
            faces: vec![],
        };
    }

    // 3. Try downloading exact font name if freely available on Google Fonts (SIL OFL / Apache 2.0)
    if download_google_font_to_cache(&requested).is_ok() {
        let faces = load_cached_faces(&requested, &requested);
        if !faces.is_empty() {
            return EnsureFontResult {
                requested: requested.clone(),
                resolved: requested,
                status: "downloaded".into(),
                faces,
            };
        }
    }

    // 4. If proprietary Office font (Calibri, Cambria, Times, etc.), auto-download metric-identical free equivalent!
    if let Some(equiv) = map_proprietary_to_free(&requested) {
        let cached_eq = load_cached_faces(&requested, equiv);
        if !cached_eq.is_empty() {
            return EnsureFontResult {
                requested,
                resolved: equiv.into(),
                status: "fallback".into(),
                faces: cached_eq,
            };
        }
        if download_google_font_to_cache(equiv).is_ok() {
            let faces = load_cached_faces(&requested, equiv);
            if !faces.is_empty() {
                return EnsureFontResult {
                    requested,
                    resolved: equiv.into(),
                    status: "fallback".into(),
                    faces,
                };
            }
        }
    }

    EnsureFontResult {
        requested,
        resolved: String::new(),
        status: "unavailable".into(),
        faces: vec![],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Smallest file with the tables that are read.
    fn font(family: &str, sel: u16) -> Vec<u8> {
        let text: Vec<u8> = family.encode_utf16().flat_map(|u| u.to_be_bytes()).collect();
        let mut name = vec![0, 0, 0, 1, 0, 18];
        for v in [3u16, 1, 0x409, 1, text.len() as u16, 0] {
            name.extend(v.to_be_bytes());
        }
        name.extend(&text);
        let mut os2 = vec![0u8; 78];
        os2[62..64].copy_from_slice(&sel.to_be_bytes());
        let tables = [(b"OS/2", os2), (b"cmap", vec![0; 4]), (b"name", name)];
        let mut f = vec![0, 1, 0, 0, 0, 3, 0, 0, 0, 0, 0, 0];
        let mut at = 12 + 48;
        for (tag, t) in &tables {
            f.extend(*tag);
            f.extend([0; 4]);
            f.extend((at as u32).to_be_bytes());
            f.extend((t.len() as u32).to_be_bytes());
            at += t.len();
        }
        tables.iter().for_each(|(_, t)| f.extend(t));
        f
    }

    #[test]
    fn own_fonts_are_read_and_kept() {
        let d = std::env::temp_dir().join(format!("toolityy_font_{:08x}", rand::random::<u32>()));
        fs::create_dir_all(&d).unwrap();
        let src = d.join("a.ttf");
        for (sel, bytes) in [(0, 1), (32, 2), (32, 2)] {
            fs::write(&src, font("Écriture; Zoé", sel)).unwrap();
            let r = import_into(&d, &src).unwrap();
            assert_eq!((r.family.as_str(), r.bold, r.faces.len()), ("Écriture Zoé", sel == 32, bytes));
        }
        fs::write(&src, b"MZ rien").unwrap();
        assert!(import_into(&d, &src).is_err());
        let whole = font("Zoé", 0);
        (0..whole.len()).for_each(|n| assert!(read_font(&whole[..n]).is_err() || n >= 12));
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    #[cfg(target_os = "windows")]
    fn windows_says_what_is_installed() {
        // "times.ttf" does not start with the name of its font.
        assert!(is_installed_on_system("times new roman") && is_installed_on_system("Arial"));
        assert!(!is_installed_on_system("Police Qui N’existe Pas") && !is_installed_on_system("Aria"));
    }
}
