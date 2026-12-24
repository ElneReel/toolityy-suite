//! Identifiers, hashes, encodings (`#`) and dates (`)`).

use super::fuzzy::{fold, score};
use base64::Engine;
use chrono::{DateTime, Datelike, Duration, Local, NaiveDate, NaiveDateTime, TimeZone, Timelike, Utc};
use sha2::Digest;

/// (value, what it is). Err explains what is missing.
pub fn generate(q: &str) -> Result<Vec<(String, String)>, String> {
    let q = q.trim_start();
    let (cmd, text) = q.split_once(' ').map(|(c, t)| (c.to_lowercase(), t)).unwrap_or((q.to_lowercase(), ""));
    let need = |f: &dyn Fn(&str) -> String, n: &str| if text.is_empty() { Err("Ajoutez un texte après la commande.".to_string()) } else { Ok(vec![(f(text), n.to_string())]) };
    let b64 = base64::engine::general_purpose::STANDARD;
    match cmd.as_str() {
        "" => Ok(vec![]),
        "md5" => need(&|t| hex::encode(md5::Md5::digest(t)), "Empreinte MD5"),
        "sha1" => need(&|t| hex::encode(sha1::Sha1::digest(t)), "Empreinte SHA-1"),
        "sha256" => need(&|t| hex::encode(sha2::Sha256::digest(t)), "Empreinte SHA-256"),
        "sha384" => need(&|t| hex::encode(sha2::Sha384::digest(t)), "Empreinte SHA-384"),
        "sha512" => need(&|t| hex::encode(sha2::Sha512::digest(t)), "Empreinte SHA-512"),
        "base64" => need(&|t| b64.encode(t), "Texte en Base64"),
        "base64d" => b64.decode(text.trim()).ok().and_then(|b| String::from_utf8(b).ok()).filter(|t| !t.is_empty()).map(|t| vec![(t, "Texte décodé".into())]).ok_or("Ce n’est pas du texte en Base64.".into()),
        "url" | "esc:data" => need(&encode, "Texte pour une adresse web"),
        "urld" | "uesc:data" => need(&decode, "Texte décodé"),
        "esc:hex" => match text.chars().collect::<Vec<_>>()[..] { [c] if (c as u32) < 256 => Ok(vec![(format!("%{:02X}", c as u32), "Caractère codé".into())]), _ => Err("Un seul caractère est attendu.".into()) },
        "uesc:hex" => u8::from_str_radix(text.trim().trim_start_matches('%'), 16).map(|b| vec![(char::from(b).to_string(), "Caractère décodé".into())]).map_err(|_| "Écrivez par exemple %41.".into()),
        c if c.starts_with("guid") || c.starts_with("uuid") => {
            let v = c[4..].trim_start_matches('v');
            match if v.is_empty() { 4 } else { v.parse().unwrap_or(0) } {
                4 => Ok(vec![(uuid(rand::random(), 4), "Identifiant unique (version 4)".into())]),
                7 => {
                    let mut b: [u8; 16] = rand::random();
                    b[..6].copy_from_slice(&(Utc::now().timestamp_millis() as u64).to_be_bytes()[2..]);
                    Ok(vec![(uuid(b, 7), "Identifiant unique (version 7)".into())])
                }
                n @ (3 | 5) => {
                    let (ns, name) = text.trim().split_once(' ').ok_or("Écrivez un espace de noms (ns:dns, ns:url, ns:oid, ns:x500 ou un identifiant), puis un nom.")?;
                    let id = match ns.to_lowercase().as_str() { "ns:dns" => "6ba7b810-9dad-11d1-80b4-00c04fd430c8", "ns:url" => "6ba7b811-9dad-11d1-80b4-00c04fd430c8", "ns:oid" => "6ba7b812-9dad-11d1-80b4-00c04fd430c8", "ns:x500" => "6ba7b814-9dad-11d1-80b4-00c04fd430c8", _ => ns }.replace(['-', '{', '}'], "");
                    let mut b = hex::decode(id).ok().filter(|b| b.len() == 16).ok_or("Cet espace de noms n’est pas valable.")?;
                    b.extend(name.as_bytes());
                    let h: Vec<u8> = if n == 3 { md5::Md5::digest(&b).to_vec() } else { sha1::Sha1::digest(&b).to_vec() };
                    Ok(vec![(uuid(h[..16].try_into().unwrap(), n), format!("Identifiant unique (version {n})"))])
                }
                _ => Err("Versions possibles : 3, 4, 5 et 7.".into()),
            }
        }
        "mdp" | "password" => {
            // Letters and digits that cannot be confused.
            use rand::Rng;
            let n = text.trim().parse().unwrap_or(20usize).clamp(8, 128);
            const C: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789-_!?+=";
            let mut r = rand::rngs::OsRng;
            Ok(vec![((0..n).map(|_| char::from(C[r.gen_range(0..C.len())])).collect(), format!("Mot de passe de {n} caractères"))])
        }
        _ => Err("Commandes : guid, md5, sha1, sha256, sha512, base64, base64d, url, urld, mdp.".into()),
    }
}

fn uuid(mut b: [u8; 16], v: u8) -> String {
    b[6] = b[6] & 0x0F | v << 4;
    b[8] = b[8] & 0x3F | 0x80;
    let h = hex::encode(b);
    format!("{}-{}-{}-{}-{}", &h[..8], &h[8..12], &h[12..16], &h[16..20], &h[20..])
}

pub fn encode(t: &str) -> String {
    t.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { char::from(b).to_string() } else { format!("%{b:02X}") }).collect()
}

fn decode(t: &str) -> String {
    let b = t.as_bytes();
    let (mut out, mut i) = (vec![], 0);
    while i < b.len() {
        let h = (b[i] == b'%').then(|| b.get(i + 1..i + 3)).flatten().and_then(|h| std::str::from_utf8(h).ok()).and_then(|h| u8::from_str_radix(h, 16).ok());
        match h { Some(x) => { out.push(x); i += 3; } None => { out.push(if b[i] == b'+' { b' ' } else { b[i] }); i += 1; } }
    }
    String::from_utf8_lossy(&out).into_owned()
}

const DAYS: [&str; 7] = ["lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche"];
const MONTHS: [&str; 12] = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];

pub fn long_date(d: NaiveDate) -> String {
    let n = if d.day() == 1 { "1er".into() } else { d.day().to_string() };
    format!("{} {n} {} {}", DAYS[d.weekday().num_days_from_monday() as usize], MONTHS[d.month0() as usize], d.year())
}

/// Every way to write a moment.
fn ways(t: DateTime<Local>) -> Vec<(String, String)> {
    let u = t.with_timezone(&Utc);
    [
        (t.format("%H:%M").to_string(), "Heure"), (long_date(t.date_naive()), "Date"), (t.format("%d/%m/%Y %H:%M").to_string(), "Date et heure"), (t.format("%Y-%m-%d").to_string(), "Date courte (tri facile)"),
        (t.timestamp().to_string(), "Temps Unix (secondes)"), (t.timestamp_millis().to_string(), "Temps Unix (millisecondes)"), (t.iso_week().week().to_string(), "Numéro de la semaine"), (t.ordinal().to_string(), "Jour de l’année"),
        (t.format("%Y-%m-%dT%H:%M:%S%:z").to_string(), "ISO 8601"), (u.format("%Y-%m-%dT%H:%M:%SZ").to_string(), "ISO 8601 en temps universel"), (u.format("%H:%M").to_string(), "Heure universelle (UTC)"), (t.to_rfc2822(), "RFC 2822"),
        (((u.timestamp() + 11_644_473_600) * 10_000_000 + u.timestamp_subsec_nanos() as i64 / 100).to_string(), "Temps de fichier Windows"),
    ].into_iter().map(|(v, l)| (v, l.to_string())).collect()
}

/// Dates and hours for what is typed after `)`.
pub fn time(q: &str, now: DateTime<Local>) -> Vec<(String, String)> {
    let f = fold(q.trim());
    if f.is_empty() || f == "maintenant" || f == "now" { return ways(now); }
    if let Some(t) = read(&f, now) { return ways(t); }
    let place = f.strip_prefix("heure ").or(f.strip_prefix("time ")).unwrap_or(&f);
    let place = ["a ", "au ", "en ", "aux ", "de "].iter().find_map(|p| place.strip_prefix(p)).unwrap_or(place);
    let mut out: Vec<(i32, (String, String))> = ways(now).into_iter().map(|w| (score(&f, &w.1), w)).filter(|w| w.0 > 60).collect();
    if place.chars().count() >= 3 {
        for z in zones(place) {
            if let Some(t) = z.at(now.with_timezone(&Utc)) {
                let day = (t.date() - now.date_naive()).num_days();
                let day = match day { 0 => "", 1 => " (demain)", _ => " (hier)" };
                out.push((z.points, (t.format("%H:%M").to_string(), format!("{}{day}", z.label))));
            }
        }
    }
    out.sort_by_key(|x| -x.0);
    out.truncate(12);
    out.into_iter().map(|x| x.1).collect()
}

/// "1700000000", "24/12/2026 18:30", "2026-12-24", "dans 30 jours", "+2 semaines".
fn read(f: &str, now: DateTime<Local>) -> Option<DateTime<Local>> {
    if f.len() >= 9 && f.len() <= 14 {
        if let Ok(n) = f.parse::<i64>() {
            return Local.timestamp_millis_opt(if f.len() > 11 { n } else { n * 1000 }).single();
        }
    }
    let rel = f.strip_prefix("dans ").map(|r| (1, r)).or(f.strip_prefix('+').map(|r| (1, r))).or(f.strip_prefix("il y a ").map(|r| (-1, r))).or(f.strip_prefix('-').map(|r| (-1, r)));
    if let Some((s, r)) = rel {
        let r = r.trim();
        let n: i64 = r.chars().take_while(|c| c.is_ascii_digit()).collect::<String>().parse().ok().filter(|n| *n < 1_000_000)?;
        let unit = r.trim_start_matches(|c: char| c.is_ascii_digit()).trim();
        let n = n * s;
        return match unit {
            "min" | "minute" | "minutes" => now.checked_add_signed(Duration::minutes(n)), "h" | "heure" | "heures" => now.checked_add_signed(Duration::hours(n)),
            "j" | "jour" | "jours" => now.checked_add_signed(Duration::days(n)), "semaine" | "semaines" | "sem" => now.checked_add_signed(Duration::weeks(n)),
            "mois" | "an" | "ans" | "annee" | "annees" => {
                let m = n * if unit == "mois" { 1 } else { 12 };
                if m >= 0 { now.checked_add_months(chrono::Months::new(m as u32)) } else { now.checked_sub_months(chrono::Months::new(-m as u32)) }
            }
            _ => None,
        };
    }
    let naive = ["%d/%m/%Y %H:%M", "%Y-%m-%d %H:%M", "%Y-%m-%dt%H:%M:%S", "%Y-%m-%d %H:%M:%S"].iter().find_map(|p| NaiveDateTime::parse_from_str(f, p).ok())
        .or_else(|| ["%d/%m/%Y", "%Y-%m-%d", "%d-%m-%Y"].iter().find_map(|p| NaiveDate::parse_from_str(f, p).ok()).and_then(|d| d.and_hms_opt(0, 0, 0)))?;
    Local.from_local_datetime(&naive).earliest()
}

struct Zone { label: String, points: i32, info: windows::Win32::System::Time::DYNAMIC_TIME_ZONE_INFORMATION }

impl Zone {
    fn at(&self, u: DateTime<Utc>) -> Option<NaiveDateTime> {
        use windows::Win32::Foundation::SYSTEMTIME;
        let s = SYSTEMTIME { wYear: u.year() as u16, wMonth: u.month() as u16, wDay: u.day() as u16, wHour: u.hour() as u16, wMinute: u.minute() as u16, wSecond: u.second() as u16, ..Default::default() };
        let mut l = SYSTEMTIME::default();
        unsafe { windows::Win32::System::Time::SystemTimeToTzSpecificLocalTimeEx(Some(&self.info), &s, &mut l) }.ok()?;
        NaiveDate::from_ymd_opt(l.wYear as i32, l.wMonth as u32, l.wDay as u32)?.and_hms_opt(l.wHour as u32, l.wMinute as u32, 0)
    }
}

/// Cities and countries by Windows time zone, for names that Windows does not know.
const CITIES: &[(&str, &str)] = &[
    ("Eastern Standard Time", "Montréal|Québec|Ottawa|Toronto|New York|Boston|Miami|Washington|Gatineau"), ("Atlantic Standard Time", "Halifax|Moncton|Nouveau-Brunswick"), ("Newfoundland Standard Time", "Terre-Neuve|Saint-Jean"), ("Central Standard Time", "Winnipeg|Chicago|Dallas|Houston"),
    ("Mountain Standard Time", "Calgary|Edmonton|Denver"), ("Pacific Standard Time", "Vancouver|Los Angeles|San Francisco|Seattle|Las Vegas|Californie"), ("Hawaiian Standard Time", "Hawaï|Honolulu"), ("Alaskan Standard Time", "Alaska|Anchorage"),
    ("Central Standard Time (Mexico)", "Mexico|Mexique"), ("SA Pacific Standard Time", "Bogota|Lima|Colombie|Pérou"), ("Venezuela Standard Time", "Caracas|Venezuela"), ("SA Western Standard Time", "Martinique|Guadeloupe|Porto Rico"), ("Haiti Standard Time", "Haïti|Port-au-Prince"), ("E. South America Standard Time", "São Paulo|Rio de Janeiro|Brésil"), ("Argentina Standard Time", "Buenos Aires|Argentine"), ("Pacific SA Standard Time", "Santiago|Chili"),
    ("GMT Standard Time", "Londres|Royaume-Uni|Dublin|Irlande|Lisbonne|Portugal"), ("Romance Standard Time", "Paris|France|Bruxelles|Belgique|Madrid|Espagne|Copenhague"), ("W. Europe Standard Time", "Berlin|Allemagne|Suisse|Genève|Zurich|Rome|Italie|Amsterdam|Vienne|Stockholm|Luxembourg"), ("Central Europe Standard Time", "Prague|Budapest"), ("Central European Standard Time", "Varsovie|Pologne"), ("GTB Standard Time", "Athènes|Grèce|Bucarest|Roumanie"), ("FLE Standard Time", "Kiev|Helsinki|Ukraine|Finlande"), ("Turkey Standard Time", "Istanbul|Turquie"), ("Russian Standard Time", "Moscou|Russie"),
    ("Morocco Standard Time", "Maroc|Casablanca|Rabat"), ("W. Central Africa Standard Time", "Alger|Algérie|Tunis|Tunisie|Cameroun|Lagos|Kinshasa"), ("Greenwich Standard Time", "Dakar|Sénégal|Abidjan|Côte d’Ivoire|Islande|Bamako|Mali"), ("Egypt Standard Time", "Le Caire|Égypte"), ("South Africa Standard Time", "Johannesburg|Afrique du Sud"), ("E. Africa Standard Time", "Nairobi|Madagascar|Kenya"),
    ("Israel Standard Time", "Jérusalem|Israël"), ("Middle East Standard Time", "Beyrouth|Liban"), ("Arab Standard Time", "Riyad|Koweït|Arabie saoudite"), ("Arabian Standard Time", "Dubaï|Abou Dhabi|Émirats"), ("Iran Standard Time", "Téhéran|Iran"), ("Mauritius Standard Time", "La Réunion|Maurice"), ("Pakistan Standard Time", "Karachi|Pakistan"), ("India Standard Time", "Inde|Mumbai|New Delhi|Delhi"), ("SE Asia Standard Time", "Bangkok|Thaïlande|Hanoï|Vietnam|Jakarta"),
    ("China Standard Time", "Pékin|Shanghai|Chine|Hong Kong"), ("Singapore Standard Time", "Singapour|Malaisie|Philippines"), ("Taipei Standard Time", "Taïwan"), ("Tokyo Standard Time", "Tokyo|Japon"), ("Korea Standard Time", "Séoul|Corée"), ("AUS Eastern Standard Time", "Sydney|Melbourne|Australie"), ("W. Australia Standard Time", "Perth"), ("New Zealand Standard Time", "Auckland|Nouvelle-Zélande"), ("Central Pacific Standard Time", "Nouméa|Nouvelle-Calédonie"), ("UTC", "UTC|GMT"),
];

fn zones(place: &str) -> Vec<Zone> {
    use windows::Win32::System::Time::*;
    let text = |s: &[u16]| String::from_utf16_lossy(&s[..s.iter().position(|c| *c == 0).unwrap_or(s.len())]);
    let mut out = vec![];
    let mut i = 0;
    loop {
        let mut z = DYNAMIC_TIME_ZONE_INFORMATION::default();
        if unsafe { EnumDynamicTimeZoneInformation(i, &mut z) } != 0 { break; }
        i += 1;
        let key = text(&z.TimeZoneKeyName);
        let city = CITIES.iter().find(|c| c.0 == key).and_then(|c| c.1.split('|').map(|n| (score(place, n), n)).max_by_key(|x| x.0)).filter(|c| c.0 >= 100);
        let zone = score(place, &text(&z.StandardName)).max(score(place, &key));
        if let Some((points, n)) = city { out.push(Zone { label: format!("Heure : {n}"), points: points + 20, info: z }); }
        else if zone >= 100 { out.push(Zone { label: text(&z.StandardName), points: zone - 40, info: z }); }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn g(q: &str) -> String { generate(q).map(|l| l[0].0.clone()).unwrap_or("-".into()) }

    #[test]
    fn generator() {
        assert_eq!(g("md5 abc"), "900150983cd24fb0d6963f7d28e17f72");
        assert_eq!(g("SHA1 abc"), "a9993e364706816aba3e25717850c26c9cd0d89d");
        assert!(g("sha256 abc").starts_with("ba7816bf") && g("sha512 a b").len() == 128);
        assert_eq!((g("base64 été"), g("base64d w6l0w6k="), g("base64d ???")), ("w6l0w6k=".into(), "été".into(), "-".into()));
        assert_eq!((g("url a b&é"), g("urld a%20b%26%C3%A9%"), g("esc:hex A"), g("uesc:hex %41")), ("a%20b%26%C3%A9".into(), "a b&é%".into(), "%41".into(), "A".into()));
        assert_eq!(g("uuidv5 ns:DNS python.org"), "886313e1-3b8a-5372-9b90-0c9aee199e5d");
        assert_eq!(g("guidv3 ns:dns python.org"), "6fa459ea-ee8a-3ca4-894e-db77e160355e");
        assert!(g("guid").as_bytes()[14] == b'4' && g("uuidv7").as_bytes()[14] == b'7' && g("guid") != g("guid"));
        assert_eq!((g("uuidv9"), g("md5"), g("zzz"), g("uuidv5 x y")), ("-".into(), "-".into(), "-".into(), "-".into()));
        assert_eq!((g("mdp 32").len(), g("mdp").len()), (32, 20));
    }

    #[test]
    fn dates() {
        let now = Local.with_ymd_and_hms(2026, 12, 23, 15, 4, 5).unwrap();
        let has = |q: &str, v: &str| assert!(time(q, now).iter().any(|x| x.0 == v), "{q}: {:?}", time(q, now));
        has("", "mercredi 23 décembre 2026");
        has("semaine", "52");
        has("01/01/2027", "vendredi 1er janvier 2027");
        has("dans 10 jours", "samedi 2 janvier 2027");
        has("il y a 1 mois", "2026-11-23");
        has("1700000000", "2023-11-14T22:13:20Z");
        let paris = time("heure à Paris", Utc.with_ymd_and_hms(2026, 7, 1, 12, 0, 0).unwrap().with_timezone(&Local));
        assert_eq!((paris[0].0.as_str(), paris[0].1.starts_with("Heure : Paris")), ("14:00", true), "{paris:?}");
        assert_eq!(time("tokyo", Utc.with_ymd_and_hms(2026, 1, 1, 1, 0, 0).unwrap().with_timezone(&Local))[0].0, "10:00");
        assert!(time("qsdfgh", now).is_empty() && time("+99999999999 jours", now).is_empty());
    }

    #[test]
    fn every_city_has_a_real_zone() {
        for (_, names) in CITIES { let n = names.split('|').next().unwrap(); assert!(zones(&fold(n)).iter().any(|z| z.label.ends_with(n)), "{n}"); }
    }
}