//! Two-factor codes (TOTP, RFC 6238) of the vault, and reading of the QR code
//! that sites show when they are set up. Nothing here is ever logged.

use hmac::{Hmac, Mac};
use sha1::Sha1;
use sha2::{Sha256, Sha512};

#[derive(Clone, Copy, PartialEq)]
enum Algo {
    Sha1,
    Sha256,
    Sha512,
}

/// No Debug on purpose: it holds the secret.
pub struct Totp {
    secret: Vec<u8>,
    algo: Algo,
    digits: u32,
    pub period: u64,
    /// "Site:compte", as written in the link.
    label: String,
    issuer: String,
}

const BASE32: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

fn base32_decode(text: &str) -> Option<Vec<u8>> {
    let (mut out, mut acc, mut bits) = (Vec::new(), 0u32, 0);
    let clean = text.trim().trim_end_matches('=');
    for c in clean.chars().filter(|c| !c.is_whitespace() && *c != '-') {
        let v = BASE32.iter().position(|b| *b as char == c.to_ascii_uppercase())? as u32;
        acc = (acc << 5) | v;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    (!out.is_empty()).then_some(out)
}

fn base32_encode(data: &[u8]) -> String {
    let (mut out, mut acc, mut bits) = (String::new(), 0u32, 0);
    for b in data {
        acc = (acc << 8) | *b as u32;
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            out.push(BASE32[(acc >> bits) as usize & 31] as char);
            acc &= (1 << bits) - 1;
        }
    }
    if bits > 0 {
        out.push(BASE32[(acc << (5 - bits)) as usize & 31] as char);
    }
    out
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let (mut out, mut i) = (Vec::with_capacity(b.len()), 0);
    while i < b.len() {
        let hex = (b[i] == b'%').then(|| b.get(i + 1..i + 3)).flatten().and_then(|h| u8::from_str_radix(std::str::from_utf8(h).ok()?, 16).ok());
        match hex {
            Some(v) => {
                out.push(v);
                i += 3;
            }
            None => {
                out.push(b[i]);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn percent_encode(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-._~:@".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

impl Totp {
    /// Reads an `otpauth://totp/…` link, or a secret typed alone.
    pub fn parse(input: &str) -> Result<Totp, String> {
        let input = input.trim();
        let mut t = Totp { secret: Vec::new(), algo: Algo::Sha1, digits: 6, period: 30, label: String::new(), issuer: String::new() };
        let bad_key = || "Clé à deux facteurs non reconnue : elle ne contient que des lettres de A à Z et des chiffres de 2 à 7.".to_string();
        let lower = input.to_ascii_lowercase();
        if lower.starts_with("otpauth-migration:") {
            return Err("Ce QR code est un export de Google Authenticator, qui n’est pas pris en charge : utilisez la clé donnée par chaque site.".into());
        }
        if !lower.starts_with("otpauth:") {
            t.secret = base32_decode(input).ok_or_else(bad_key)?;
            return Ok(t);
        }
        if !lower.starts_with("otpauth://totp/") && !lower.starts_with("otpauth://totp?") {
            return Err("Seuls les codes qui changent avec l’heure (TOTP) sont pris en charge.".into());
        }
        let (path, query) = input["otpauth://totp".len()..].split_once('?').ok_or("Ce lien ne contient pas de clé.")?;
        t.label = percent_decode(path.trim_start_matches('/'));
        let mut secret = None;
        for pair in query.split('&') {
            let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
            let v = percent_decode(&v.replace('+', " "));
            match k.to_ascii_lowercase().as_str() {
                "secret" => secret = Some(base32_decode(&v).ok_or_else(bad_key)?),
                "issuer" => t.issuer = v,
                "algorithm" => {
                    t.algo = match v.to_ascii_uppercase().replace('-', "").as_str() {
                        "SHA1" | "" => Algo::Sha1,
                        "SHA256" => Algo::Sha256,
                        "SHA512" => Algo::Sha512,
                        _ => return Err("Ce type de code à deux facteurs n’est pas pris en charge.".into()),
                    }
                }
                "digits" => t.digits = v.parse().ok().filter(|d| [6, 8].contains(d)).ok_or("Un code à deux facteurs compte 6 ou 8 chiffres.")?,
                "period" => t.period = v.parse().ok().filter(|p| (1..=86_400).contains(p)).ok_or("Durée du code à deux facteurs non valable.")?,
                _ => {}
            }
        }
        t.secret = secret.ok_or("Ce lien ne contient pas de clé.")?;
        Ok(t)
    }

    /// Standard link: what the vault keeps and exports.
    pub fn to_uri(&self) -> String {
        let algo = match self.algo {
            Algo::Sha1 => "SHA1",
            Algo::Sha256 => "SHA256",
            Algo::Sha512 => "SHA512",
        };
        let issuer = if self.issuer.is_empty() { String::new() } else { format!("&issuer={}", percent_encode(&self.issuer)) };
        format!("otpauth://totp/{}?secret={}&algorithm={algo}&digits={}&period={}{issuer}", percent_encode(&self.label), base32_encode(&self.secret), self.digits, self.period)
    }

    pub fn code_at(&self, unix_secs: u64) -> String {
        fn mac<M: Mac + hmac::digest::KeyInit>(key: &[u8], msg: &[u8]) -> Vec<u8> {
            let mut m = <M as Mac>::new_from_slice(key).expect("HMAC accepts any key length");
            m.update(msg);
            m.finalize().into_bytes().to_vec()
        }
        let msg = (unix_secs / self.period).to_be_bytes();
        let h = match self.algo {
            Algo::Sha1 => mac::<Hmac<Sha1>>(&self.secret, &msg),
            Algo::Sha256 => mac::<Hmac<Sha256>>(&self.secret, &msg),
            Algo::Sha512 => mac::<Hmac<Sha512>>(&self.secret, &msg),
        };
        let o = (h[h.len() - 1] & 15) as usize;
        let n = u32::from_be_bytes([h[o] & 0x7f, h[o + 1], h[o + 2], h[o + 3]]) % 10u32.pow(self.digits);
        format!("{n:0width$}", width = self.digits as usize)
    }
}

/// Text of the first QR code of a picture, light on dark included.
fn read_qr(img: image::DynamicImage) -> Option<String> {
    let full = img.to_luma8();
    let mut tries = vec![full];
    if tries[0].width().max(tries[0].height()) > 1600 {
        tries.push(img.thumbnail(1200, 1200).to_luma8());
    }
    for g in tries {
        for invert in [false, true] {
            let at = |x: usize, y: usize| { let v = g.get_pixel(x as u32, y as u32).0[0]; if invert { 255 - v } else { v } };
            let mut p = rqrr::PreparedImage::prepare_from_greyscale(g.width() as usize, g.height() as usize, at);
            if let Some(text) = p.detect_grids().into_iter().find_map(|d| d.decode().ok().map(|(_, t)| t)) {
                return Some(text);
            }
        }
    }
    None
}

/// Reads the QR code of a picture file, or of the picture just copied (screenshot).
#[tauri::command]
pub async fn vault_read_qr(path: Option<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::store::vault_touch_session()?;
        let img = match path {
            Some(p) => image::ImageReader::open(&p)
                .and_then(|r| r.with_guessed_format())
                .map_err(|e| format!("Lecture impossible : {e}"))?
                .decode()
                .map_err(|_| "Image non lisible : utilisez un fichier PNG, JPEG ou BMP.")?,
            None => {
                let i = arboard::Clipboard::new()
                    .and_then(|mut c| c.get_image())
                    .map_err(|_| "Aucune image copiée. Faites une capture avec Windows + Maj + S, puis recommencez.")?;
                image::RgbaImage::from_raw(i.width as u32, i.height as u32, i.bytes.into_owned()).ok_or("Image copiée non lisible.")?.into()
            }
        };
        let text = read_qr(img).ok_or("Aucun QR code lisible dans cette image.")?;
        if !text.to_ascii_lowercase().starts_with("otpauth") {
            return Err("Ce QR code n’est pas celui d’un code à deux facteurs.".to_string());
        }
        Ok(Totp::parse(&text)?.to_uri())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rfc_6238_vectors() {
        let long = b"1234567890123456789012345678901234567890123456789012345678901234";
        let rows = [
            (59u64, "94287082", "46119246", "90693936"),
            (1111111109, "07081804", "68084774", "25091201"),
            (1111111111, "14050471", "67062674", "99943326"),
            (1234567890, "89005924", "91819424", "93441116"),
            (2000000000, "69279037", "90698825", "38618901"),
            (20000000000, "65353130", "77737706", "47863826"),
        ];
        for (n, algo) in [(20, "SHA1"), (32, "SHA256"), (64, "SHA512")] {
            let t = Totp::parse(&format!("otpauth://totp/x?secret={}&algorithm={algo}&digits=8", base32_encode(&long[..n]))).unwrap();
            for r in rows {
                assert_eq!(t.code_at(r.0), [r.1, r.2, r.3][[20, 32, 64].iter().position(|x| *x == n).unwrap()], "{algo} {}", r.0);
            }
        }
    }

    #[test]
    fn links_and_typed_keys() {
        let t = Totp::parse("otpauth://totp/Ma%20Banque:moi@ex.fr?secret=gezd%20gnbv-gy3tqojq&issuer=Ma+Banque&period=45").unwrap();
        assert_eq!((t.label.as_str(), t.issuer.as_str(), t.period), ("Ma Banque:moi@ex.fr", "Ma Banque", 45));
        let again = Totp::parse(&t.to_uri()).unwrap();
        assert_eq!((again.to_uri(), again.secret), (t.to_uri(), b"1234567890".to_vec()));
        assert_eq!(Totp::parse("GEZD GNBV GY3T QOJQ GEZD GNBV GY3T QOJQ").unwrap().code_at(59), "287082");
        for bad in ["", "clé!", "otpauth://hotp/x?secret=GEZDGNBV&counter=1", "otpauth://totp/x?digits=6", "otpauth://totp/x?secret=GEZDGNBV&digits=7", "otpauth://totp/x?secret=GEZDGNBV&period=0", "otpauth-migration://offline?data=x", "otpauth://totp/é"] {
            assert!(Totp::parse(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn reads_the_qr_code_of_a_site_light_or_dark() {
        const N: u32 = 33;
        #[rustfmt::skip]
        const ROWS: [u64; N as usize] = [0x1fc43ae7f, 0x104431941, 0x175870c5d, 0x175b0305d, 0x175f7e85d, 0x1057c8941, 0x1fd55557f, 0x1d52b00, 0x17c05827c, 0xf9b83aec, 0x1071e1466, 0x14abb3abc, 0x1f6f7b70a, 0x987230cf, 0x1f7b7d45a, 0x82321e4f, 0xd5f38f37, 0xa51f244, 0x6d6f5926, 0x128db5ccd, 0x16e1265a1, 0x13b1b7c89, 0x164381cf2, 0x16ab91dcf, 0x13c8485f6, 0x1e9ff16, 0x1fc72835e, 0x10564ef1e, 0x175ff35fa, 0x1759e7617, 0x1751fda40, 0x104422b8c, 0x1fddf930e];
        for dark in [false, true] {
            let img = image::GrayImage::from_fn(700, 500, |x, y| {
                let (c, r) = ((x as i64 - 150) / 7, (y as i64 - 90) / 7);
                let on = x >= 150 && y >= 90 && c < N as i64 && r < N as i64 && ROWS[r as usize] >> (N as i64 - 1 - c) & 1 == 1;
                image::Luma([if on != dark { 20 } else { 235 }])
            });
            assert_eq!(read_qr(img.into()).as_deref(), Some("otpauth://totp/Ex:moi?secret=GEZDGNBVGY3TQOJQ&issuer=Ex"));
        }
    }
    #[test]
    fn a_picture_without_qr_is_refused() {
        assert!(read_qr(image::DynamicImage::new_luma8(200, 200)).is_none());
    }
}
