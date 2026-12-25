//! Spreadsheet functions, under their English names. The French names and the
//! prefixes used in the files are in NAMES.

use crate::calc_engine::*;
use chrono::{Datelike, Duration, NaiveDate};
use std::cmp::Ordering;
use std::rc::Rc;

pub type R = Result<Val, Val>;

/// (name in the files, French name, prefix in the files). An empty French name
/// means that it is the same, or that it would clash with another function.
pub const NAMES: &[(&str, &str, &str)] = &[
    ("SUM", "SOMME", ""), ("AVERAGE", "MOYENNE", ""), ("PRODUCT", "PRODUIT", ""), ("MEDIAN", "MEDIANE", ""), ("MIN", "", ""), ("MAX", "", ""),
    ("COUNT", "NB", ""), ("COUNTA", "NBVAL", ""), ("COUNTBLANK", "NB.VIDE", ""), ("COUNTIF", "NB.SI", ""), ("COUNTIFS", "NB.SI.ENS", ""),
    ("SUMIF", "SOMME.SI", ""), ("SUMIFS", "SOMME.SI.ENS", ""), ("AVERAGEIF", "MOYENNE.SI", ""), ("AVERAGEIFS", "MOYENNE.SI.ENS", ""),
    ("MAXIFS", "MAX.SI", "_xlfn."), ("MINIFS", "MIN.SI", "_xlfn."), ("SUMPRODUCT", "SOMMEPROD", ""), ("SUMSQ", "SOMME.CARRES", ""),
    ("SUBTOTAL", "SOUS.TOTAL", ""), ("AGGREGATE", "AGREGAT", "_xlfn."),
    ("STDEV", "ECARTYPE", ""), ("STDEVP", "ECARTYPEP", ""), ("STDEV.S", "ECARTYPE.STANDARD", "_xlfn."), ("STDEV.P", "ECARTYPE.PEARSON", "_xlfn."),
    ("VAR", "", ""), ("VARP", "VAR.P", ""), ("VAR.S", "", "_xlfn."), ("VAR.P", "VAR.P.N", "_xlfn."), ("MODE", "", ""), ("MODE.SNGL", "MODE.SIMPLE", "_xlfn."),
    ("LARGE", "GRANDE.VALEUR", ""), ("SMALL", "PETITE.VALEUR", ""), ("RANK", "RANG", ""), ("RANK.EQ", "EQUATION.RANG", "_xlfn."), ("RANK.AVG", "MOYENNE.RANG", "_xlfn."),
    ("PERCENTILE", "CENTILE", ""), ("PERCENTILE.INC", "CENTILE.INCLURE", "_xlfn."), ("PERCENTILE.EXC", "CENTILE.EXCLURE", "_xlfn."),
    ("QUARTILE", "", ""), ("QUARTILE.INC", "QUARTILE.INCLURE", "_xlfn."), ("QUARTILE.EXC", "QUARTILE.EXCLURE", "_xlfn."),
    ("PERCENTRANK", "RANG.POURCENTAGE", ""), ("PERCENTRANK.INC", "RANG.POURCENTAGE.INCLURE", "_xlfn."),
    ("GEOMEAN", "MOYENNE.GEOMETRIQUE", ""), ("HARMEAN", "MOYENNE.HARMONIQUE", ""), ("TRIMMEAN", "MOYENNE.REDUITE", ""), ("AVEDEV", "ECART.MOYEN", ""),
    ("DEVSQ", "SOMME.CARRES.ECARTS", ""), ("SKEW", "COEFFICIENT.ASYMETRIE", ""), ("KURT", "KURTOSIS", ""),
    ("CORREL", "COEFFICIENT.CORRELATION", ""), ("COVAR", "COVARIANCE", ""), ("COVARIANCE.P", "COVARIANCE.PEARSON", "_xlfn."), ("COVARIANCE.S", "COVARIANCE.STANDARD", "_xlfn."),
    ("SLOPE", "PENTE", ""), ("INTERCEPT", "ORDONNEE.ORIGINE", ""), ("RSQ", "COEFFICIENT.DETERMINATION", ""), ("FORECAST", "PREVISION", ""), ("FORECAST.LINEAR", "PREVISION.LINEAIRE", "_xlfn."),
    ("IF", "SI", ""), ("IFS", "SI.CONDITIONS", "_xlfn."), ("SWITCH", "SI.MULTIPLE", "_xlfn."), ("IFERROR", "SIERREUR", ""), ("IFNA", "SI.NON.DISP", "_xlfn."),
    ("AND", "ET", ""), ("OR", "OU", ""), ("XOR", "OUX", "_xlfn."), ("NOT", "NON", ""), ("TRUE", "VRAI", ""), ("FALSE", "FAUX", ""),
    ("VLOOKUP", "RECHERCHEV", ""), ("HLOOKUP", "RECHERCHEH", ""), ("LOOKUP", "RECHERCHE", ""), ("XLOOKUP", "RECHERCHEX", "_xlfn."), ("MATCH", "EQUIV", ""), ("XMATCH", "EQUIVX", "_xlfn."),
    ("INDEX", "", ""), ("OFFSET", "DECALER", ""), ("INDIRECT", "", ""), ("CHOOSE", "CHOISIR", ""), ("ROW", "LIGNE", ""), ("ROWS", "LIGNES", ""), ("COLUMN", "COLONNE", ""), ("COLUMNS", "COLONNES", ""),
    ("ADDRESS", "ADRESSE", ""), ("TRANSPOSE", "", ""), ("HYPERLINK", "LIEN_HYPERTEXTE", ""),
    ("FILTER", "FILTRE", "_xlfn._xlws."), ("SORT", "TRIER", "_xlfn._xlws."), ("SORTBY", "TRIERPAR", "_xlfn."), ("UNIQUE", "", "_xlfn."), ("SEQUENCE", "", "_xlfn."),
    ("ROUND", "ARRONDI", ""), ("ROUNDUP", "ARRONDI.SUP", ""), ("ROUNDDOWN", "ARRONDI.INF", ""), ("MROUND", "ARRONDI.AU.MULTIPLE", ""), ("TRUNC", "TRONQUE", ""), ("INT", "ENT", ""),
    ("CEILING", "PLAFOND", ""), ("FLOOR", "PLANCHER", ""), ("CEILING.MATH", "PLAFOND.MATH", "_xlfn."), ("FLOOR.MATH", "PLANCHER.MATH", "_xlfn."), ("EVEN", "PAIR", ""), ("ODD", "IMPAIR", ""),
    ("ABS", "", ""), ("SIGN", "SIGNE", ""), ("SQRT", "RACINE", ""), ("POWER", "PUISSANCE", ""), ("MOD", "", ""), ("QUOTIENT", "", ""), ("EXP", "", ""), ("LN", "", ""), ("LOG", "", ""), ("LOG10", "", ""),
    ("SIN", "", ""), ("COS", "", ""), ("TAN", "", ""), ("ASIN", "", ""), ("ACOS", "", ""), ("ATAN", "", ""), ("ATAN2", "", ""), ("SINH", "", ""), ("COSH", "", ""), ("TANH", "", ""),
    ("RADIANS", "", ""), ("DEGREES", "DEGRES", ""), ("FACT", "", ""), ("COMBIN", "", ""), ("PERMUT", "PERMUTATION", ""), ("GCD", "PGCD", ""), ("LCM", "PPCM", ""), ("PI", "", ""), ("RAND", "ALEA", ""), ("RANDBETWEEN", "ALEA.ENTRE.BORNES", ""),
    ("CONCATENATE", "CONCATENER", ""), ("CONCAT", "", "_xlfn."), ("TEXTJOIN", "JOINDRE.TEXTE", "_xlfn."), ("UPPER", "MAJUSCULE", ""), ("LOWER", "MINUSCULE", ""), ("PROPER", "NOMPROPRE", ""),
    ("LEN", "NBCAR", ""), ("LEFT", "GAUCHE", ""), ("RIGHT", "DROITE", ""), ("MID", "STXT", ""), ("TRIM", "SUPPRESPACE", ""), ("CLEAN", "EPURAGE", ""), ("SUBSTITUTE", "SUBSTITUE", ""), ("REPLACE", "REMPLACER", ""),
    ("FIND", "TROUVE", ""), ("SEARCH", "CHERCHE", ""), ("REPT", "", ""), ("EXACT", "", ""), ("TEXT", "TEXTE", ""), ("VALUE", "CNUM", ""), ("NUMBERVALUE", "VALEURNOMBRE", "_xlfn."), ("FIXED", "CTXT", ""),
    ("CHAR", "CAR", ""), ("CODE", "", ""), ("UNICHAR", "UNICAR", "_xlfn."), ("UNICODE", "", "_xlfn."), ("T", "", ""), ("N", "", ""), ("TEXTBEFORE", "TEXTE.AVANT", "_xlfn."), ("TEXTAFTER", "TEXTE.APRES", "_xlfn."),
    ("ISBLANK", "ESTVIDE", ""), ("ISERROR", "ESTERREUR", ""), ("ISERR", "ESTERR", ""), ("ISNA", "ESTNA", ""), ("ISNUMBER", "ESTNUM", ""), ("ISTEXT", "ESTTEXTE", ""), ("ISNONTEXT", "ESTNONTEXTE", ""), ("ISLOGICAL", "ESTLOGIQUE", ""),
    ("ISEVEN", "EST.PAIR", ""), ("ISODD", "EST.IMPAIR", ""), ("NA", "NON.DISP", ""), ("ERROR.TYPE", "TYPE.ERREUR", ""),
    ("TODAY", "AUJOURDHUI", ""), ("NOW", "MAINTENANT", ""), ("DATE", "", ""), ("TIME", "TEMPS", ""), ("DATEVALUE", "DATEVAL", ""), ("TIMEVALUE", "TEMPSVAL", ""),
    ("YEAR", "ANNEE", ""), ("MONTH", "MOIS", ""), ("DAY", "JOUR", ""), ("HOUR", "HEURE", ""), ("MINUTE", "", ""), ("SECOND", "SECONDE", ""), ("WEEKDAY", "JOURSEM", ""), ("WEEKNUM", "NO.SEMAINE", ""), ("ISOWEEKNUM", "NO.SEMAINE.ISO", "_xlfn."),
    ("EDATE", "MOIS.DECALER", ""), ("EOMONTH", "FIN.MOIS", ""), ("DAYS", "JOURS", "_xlfn."), ("DAYS360", "JOURS360", ""), ("DATEDIF", "", ""), ("YEARFRAC", "FRACTION.ANNEE", ""),
    ("NETWORKDAYS", "NB.JOURS.OUVRES", ""), ("WORKDAY", "SERIE.JOUR.OUVRE", ""),
    ("PMT", "VPM", ""), ("IPMT", "INTPER", ""), ("PPMT", "PRINCPER", ""), ("PV", "VA", ""), ("FV", "VC", ""), ("NPER", "NPM", ""), ("RATE", "TAUX", ""), ("NPV", "VAN", ""), ("IRR", "TRI", ""), ("MIRR", "", ""),
    ("XNPV", "VAN.PAIEMENTS", ""), ("XIRR", "TRI.PAIEMENTS", ""), ("SLN", "AMORLIN", ""), ("SYD", "", ""), ("DDB", "", ""), ("EFFECT", "TAUX.EFFECTIF", ""), ("NOMINAL", "TAUX.NOMINAL", ""),
    ("CUMIPMT", "CUMUL.INTER", ""), ("CUMPRINC", "CUMUL.PRINCPER", ""),
];

/// English name of a function typed in either language.
pub fn canonical(name: &str) -> Option<&'static str> {
    let up = normalize_fn_name(name);
    let up = up.strip_prefix("_XLFN.").unwrap_or(&up);
    let up = up.strip_prefix("_XLWS.").unwrap_or(up);
    if up == "AVG" { return Some("AVERAGE"); }
    NAMES.iter().find(|x| x.1 == up).or_else(|| NAMES.iter().find(|x| x.0 == up)).map(|x| x.0)
}

pub fn na() -> Val { err("#N/A") }
pub fn num_err() -> Val { err("#NUM!") }

// ------------------------------------------------------- arguments of scalars

fn at<'a>(a: &'a [Val], i: usize) -> Result<&'a Val, Val> {
    let v = a.get(i).ok_or_else(|| err("#ARGS!"))?;
    if let Val::Err(_) = v { Err(v.clone()) } else { Ok(v) }
}
fn n(a: &[Val], i: usize) -> Result<f64, Val> { at(a, i)?.num() }
fn n_or(a: &[Val], i: usize, d: f64) -> Result<f64, Val> { match a.get(i) { None | Some(Val::Empty) => Ok(d), _ => n(a, i) } }
fn s(a: &[Val], i: usize) -> Result<String, Val> { Ok(at(a, i)?.to_display()) }
fn s_or(a: &[Val], i: usize, d: &str) -> Result<String, Val> { match a.get(i) { None | Some(Val::Empty) => Ok(d.into()), _ => s(a, i) } }
fn b_or(a: &[Val], i: usize, d: bool) -> Result<bool, Val> { match a.get(i) { None => Ok(d), Some(v) => v.truth() } }
/// Size or position of a text function: negative is an error.
fn count(a: &[Val], i: usize, d: f64) -> Result<usize, Val> {
    let v = n_or(a, i, d)?;
    if v < 0.0 { Err(err(ERR_VALUE)) } else { Ok(v.min(1e9) as usize) }
}

/// Goes through 15 significant digits: 1.005 * 100 is 100.49999999999999 in
/// binary, and amounts must round as on paper.
fn clean15(x: f64) -> f64 { format!("{:.14e}", x).parse().unwrap_or(x) }

pub fn round_to(x: f64, digits: f64, how: fn(f64) -> f64) -> f64 {
    let d = digits.trunc().clamp(-300.0, 300.0) as i32;
    if d >= 0 {
        let f = 10f64.powi(d);
        if !(x * f).is_finite() { return x; }
        let v = how(clean15(x.abs() * f)) / f;
        if x < 0.0 { -v } else { v }
    } else {
        let f = 10f64.powi(-d);
        let v = how(clean15(x.abs() / f)) * f;
        if x < 0.0 { -v } else { v }
    }
}

// ---------------------------------------------------------------------- dates

pub fn day_of(x: f64) -> Result<NaiveDate, Val> {
    let d = x.floor();
    if !(0.0..2_958_466.0).contains(&d) { return Err(num_err()); }
    // Excel counts 29 February 1900, which never existed.
    let d = d as i64;
    Ok(epoch() + Duration::days(if d < 60 { d + 1 } else { d }))
}
pub fn serial_of(d: NaiveDate) -> f64 {
    let v = (d - epoch()).num_days();
    (if v <= 60 { v - 1 } else { v }) as f64
}
fn last_day(y: i32, m: u32) -> u32 {
    let (y2, m2) = if m == 12 { (y + 1, 1) } else { (y, m + 1) };
    NaiveDate::from_ymd_opt(y2, m2, 1).and_then(|d| d.pred_opt()).map(|d| d.day()).unwrap_or(28)
}
fn add_months(d: NaiveDate, k: i64) -> Option<NaiveDate> {
    let t = d.year() as i64 * 12 + d.month0() as i64 + k;
    let (y, m) = (i32::try_from(t.div_euclid(12)).ok()?, t.rem_euclid(12) as u32 + 1);
    NaiveDate::from_ymd_opt(y, m, d.day().min(last_day(y, m)))
}
fn date_val(d: Option<NaiveDate>) -> R {
    d.map(serial_of).filter(|x| (0.0..2_958_466.0).contains(x)).map(Val::Date).ok_or_else(num_err)
}
fn days360(a: NaiveDate, b: NaiveDate, european: bool) -> f64 {
    let (mut d1, mut d2) = (a.day() as i64, b.day() as i64);
    if european { d1 = d1.min(30); d2 = d2.min(30); } else {
        let end_feb = |d: NaiveDate| d.month() == 2 && d.day() == last_day(d.year(), 2);
        if end_feb(a) && end_feb(b) { d2 = 30; }
        if end_feb(a) { d1 = 30; }
        if d2 == 31 && d1 >= 30 { d2 = 30; }
        d1 = d1.min(30);
    }
    ((b.year() - a.year()) as i64 * 360 + (b.month() as i64 - a.month() as i64) * 30 + d2 - d1) as f64
}
fn year_frac(a: NaiveDate, b: NaiveDate, basis: i64) -> Result<f64, Val> {
    let (a, b) = if a > b { (b, a) } else { (a, b) };
    let days = (b - a).num_days() as f64;
    Ok(match basis {
        0 => days360(a, b, false) / 360.0,
        1 => {
            let leap = |y: i32| NaiveDate::from_ymd_opt(y, 2, 29).is_some();
            let within_year = a.year() == b.year() || (a.year() + 1 == b.year() && (a.month(), a.day()) >= (b.month(), b.day()));
            let len = if within_year {
                let feb = |y: i32| NaiveDate::from_ymd_opt(y, 2, 29).is_some_and(|f| f >= a && f <= b);
                if (a.year() == b.year() && leap(a.year())) || feb(a.year()) || feb(b.year()) { 366.0 } else { 365.0 }
            } else {
                let years = a.year()..=b.year();
                let k = years.clone().count() as f64;
                years.map(|y| if leap(y) { 366.0 } else { 365.0 }).sum::<f64>() / k
            };
            days / len
        }
        2 => days / 360.0,
        3 => days / 365.0,
        4 => days360(a, b, true) / 360.0,
        _ => return Err(num_err()),
    })
}
/// Column of a day in a week starting on the day asked by the type.
fn week_pos(d: NaiveDate, kind: i64) -> Result<u32, Val> {
    let mon = d.weekday().num_days_from_monday();
    let start = match kind { 1 | 17 => 6, 2 | 11 => 0, 12..=16 => kind as u32 - 11, _ => return Err(num_err()) };
    Ok((mon + 7 - start) % 7)
}
fn working(d: NaiveDate) -> bool { d.weekday().num_days_from_monday() < 5 }

// -------------------------------------------------------------------- finance

fn growth(r: f64, k: f64) -> f64 { (1.0 + r).powf(k) }
fn pmt(r: f64, k: f64, pv: f64, fv: f64, t: f64) -> f64 {
    if r == 0.0 { -(pv + fv) / k } else { let g = growth(r, k); -r * (pv * g + fv) / ((1.0 + r * t) * (g - 1.0)) }
}
fn fv(r: f64, k: f64, p: f64, pv: f64, t: f64) -> f64 {
    if r == 0.0 { -(pv + p * k) } else { let g = growth(r, k); -(pv * g + p * (1.0 + r * t) * (g - 1.0) / r) }
}
fn ipmt(r: f64, per: f64, k: f64, pv: f64, f: f64, t: f64) -> f64 {
    if t != 0.0 && per <= 1.0 { return 0.0; }
    let v = fv(r, per - 1.0, pmt(r, k, pv, f, t), pv, t) * r;
    if t != 0.0 { v / (1.0 + r) } else { v }
}
/// Root of a function of a rate: Newton from the guess, then a search by halves.
fn solve_rate(f: impl Fn(f64) -> f64, guess: f64) -> Option<f64> {
    let mut x = guess;
    for _ in 0..60 {
        let y = f(x);
        let h = 1e-6 * (1.0 + x.abs());
        let d = (f(x + h) - f(x - h)) / (2.0 * h);
        if !y.is_finite() || !d.is_finite() || d == 0.0 { break; }
        let next = x - y / d;
        if next <= -1.0 || !next.is_finite() { break; }
        if (next - x).abs() < 1e-12 * (1.0 + x.abs()) { return Some(next); }
        x = next;
    }
    let grid: Vec<f64> = (0..400).map(|i| -0.99 + 0.01 * i as f64).chain((1..60).map(|i| 3.0 * 1.2f64.powi(i))).collect();
    for w in grid.windows(2) {
        let (mut a, mut b) = (w[0], w[1]);
        let (fa, fb) = (f(a), f(b));
        if !fa.is_finite() || !fb.is_finite() || fa * fb > 0.0 { continue; }
        for _ in 0..200 {
            let m = (a + b) / 2.0;
            if f(m) * f(a) <= 0.0 { b = m } else { a = m }
        }
        return Some((a + b) / 2.0);
    }
    None
}

// ----------------------------------------------------------------------- text

/// Number shown with a format code, French ("jj/mm/aaaa", "# ##0,00") or not.
pub fn format_text(v: f64, code: &str) -> Result<String, Val> {
    let mut parts: Vec<String> = vec![String::new()];
    let (mut quoted, mut esc) = (false, false);
    for c in code.chars() {
        if c == ';' && !quoted && !esc { parts.push(String::new()); continue; }
        if esc { esc = false } else if c == '\\' { esc = true } else if c == '"' { quoted = !quoted }
        parts.last_mut().unwrap().push(c);
    }
    let (part, x) = if v < 0.0 && parts.len() > 1 { (&parts[1], -v) } else if v == 0.0 && parts.len() > 2 { (&parts[2], v) } else { (&parts[0], v) };
    if code.is_empty() { return Ok(String::new()); }
    // Quoted and escaped texts are set aside first.
    let mut items: Vec<(bool, char)> = Vec::new();
    let mut it = part.chars();
    let mut elapsed = false;
    while let Some(c) = it.next() {
        match c {
            '"' => items.extend(it.by_ref().take_while(|x| *x != '"').map(|x| (true, x))),
            '\\' => items.extend(it.next().map(|x| (true, x))),
            '_' => { it.next(); items.push((true, ' ')); }
            '*' => { it.next(); }
            '[' => {
                let tag: String = it.by_ref().take_while(|x| *x != ']').collect();
                if let Some(cur) = tag.strip_prefix('$') { items.extend(cur.split('-').next().unwrap_or("").chars().map(|x| (true, x))); }
                else if matches!(tag.to_lowercase().as_str(), "h" | "hh" | "m" | "mm" | "s" | "ss") { elapsed = true; items.extend(tag.chars().map(|x| (false, x))); }
            }
            _ => items.push((false, c)),
        }
    }
    let bare: String = items.iter().filter(|i| !i.0).map(|i| i.1.to_ascii_lowercase()).collect();
    if bare == "general" || bare == "standard" { return Ok(Val::Num(v).to_display()); }
    if bare == "@" { return Ok(Val::Num(v).to_display()); }
    if bare.contains(['y', 'a', 'd', 'j', 'h', 's']) || (bare.contains('m') && !bare.contains(['0', '#'])) {
        return format_date(x, &items, elapsed);
    }
    // Numbers.
    let digits: Vec<usize> = items.iter().enumerate().filter(|(_, i)| !i.0 && matches!(i.1, '0' | '#' | '?')).map(|(k, _)| k).collect();
    let Some((&first, &last)) = digits.first().zip(digits.last()) else { return Ok(items.iter().map(|i| i.1).collect()) };
    let mid: String = items[first..=last].iter().map(|i| i.1).collect();
    let point = if mid.contains('.') { Some('.') } else if mid.contains(',') && !is_thousands(&mid) { Some(',') } else { None };
    let (int, dec) = match point.and_then(|p| mid.rfind(p)) { Some(i) => (&mid[..i], &mid[i + 1..]), None => (mid.as_str(), "") };
    let group = int.contains([' ', '\u{a0}', '\u{202f}']) || int.contains(',');
    let pct = items.iter().filter(|i| !i.0 && i.1 == '%').count() as i32;
    let sci = dec.to_lowercase().find("e+").or(dec.to_lowercase().find("e-"));
    let min_int = int.chars().filter(|c| *c == '0').count();
    let mut out = String::new();
    for i in &items[..first] { if i.0 || i.1 != '%' { out.push(i.1); } else { out.push('%'); } }
    if x < 0.0 { out.insert(0, '-'); }
    let y = clean15(x.abs() * 100f64.powi(pct));
    let show = |y: f64, dec: &str| {
        let places = dec.chars().filter(|c| matches!(c, '0' | '#' | '?')).count();
        let least = dec.rfind(['0', '?']).map(|i| i + 1).unwrap_or(0);
        let t = format!("{:.*}", places.min(30), round_to(y, places as f64, f64::round));
        let (a, b) = t.split_once('.').unwrap_or((&t, ""));
        let mut b = b.to_string();
        while b.len() > least && b.ends_with('0') { b.pop(); }
        (a.to_string(), b)
    };
    if let Some(e) = sci {
        let exp = if y == 0.0 { 0 } else { y.log10().floor() as i32 };
        let (a, b) = show(y / 10f64.powi(exp), &dec[..e]);
        out.push_str(&a);
        if !b.is_empty() { out.push(','); out.push_str(&b); }
        out.push_str(&format!("E{}{:0w$}", if exp < 0 { '-' } else if dec[e..].contains('+') { '+' } else { ' ' }, exp.abs(), w = dec[e + 2..].len()));
    } else {
        let (a, b) = show(y, dec);
        let mut a = if a == "0" && min_int == 0 { String::new() } else { format!("{:0>w$}", a, w = min_int) };
        if group {
            let mut g = String::new();
            for (i, c) in a.chars().enumerate() { if i > 0 && (a.len() - i) % 3 == 0 { g.push('\u{a0}'); } g.push(c); }
            a = g;
        }
        out.push_str(&a);
        if !b.is_empty() || (point.is_some() && dec.contains('0')) { out.push(','); out.push_str(&b); }
    }
    for i in &items[last + 1..] { out.push(i.1); }
    Ok(out)
}

/// "#,##0" groups the thousands; "0,00" has a decimal comma.
fn is_thousands(m: &str) -> bool {
    m.rsplit_once(',').is_some_and(|(a, b)| b.len() == 3 && a.contains('#'))
}

const MONTHS: [&str; 12] = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
const DAYS: [&str; 7] = ["lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche"];

fn format_date(x: f64, items: &[(bool, char)], elapsed: bool) -> Result<String, Val> {
    if x < 0.0 { return Err(err(ERR_VALUE)); }
    let mut sec = (x.fract() * 86_400.0).round() as i64;
    let mut day = x.floor();
    if sec >= 86_400 { sec = 0; day += 1.0; }
    let d = day_of(day)?;
    let low: Vec<(bool, char)> = items.iter().map(|i| (i.0, if i.0 { i.1 } else { i.1.to_ascii_lowercase() })).collect();
    let text: String = low.iter().map(|i| if i.0 { '\u{1}' } else { i.1 }).collect::<String>();
    let ampm = text.contains("am/pm");
    let mut out = String::new();
    let mut i = 0;
    let mut after_hour = false;
    while i < low.len() {
        let (lit, c) = low[i];
        if lit { out.push(c); i += 1; continue; }
        if ampm && low[i..].iter().take(5).map(|x| x.1).collect::<String>() == "am/pm" { out.push_str(if sec < 43_200 { "AM" } else { "PM" }); i += 5; continue; }
        let k = low[i..].iter().take_while(|x| **x == (false, c)).count();
        i += k;
        let two = |v: i64| if k >= 2 { format!("{:02}", v) } else { v.to_string() };
        let next = low[i..].iter().find(|x| !x.0 && x.1.is_ascii_alphabetic()).map(|x| x.1);
        match c {
            'y' | 'a' => out.push_str(&if k <= 2 { format!("{:02}", d.year() % 100) } else { format!("{:04}", d.year()) }),
            'd' | 'j' => out.push_str(&match k { 1 | 2 => two(d.day() as i64), 3 => format!("{}.", DAYS[d.weekday().num_days_from_monday() as usize].chars().take(3).collect::<String>()), _ => DAYS[d.weekday().num_days_from_monday() as usize].into() }),
            'h' => { let h = if elapsed { day as i64 * 24 + sec / 3600 } else if ampm { (sec / 3600 + 11) % 12 + 1 } else { sec / 3600 }; out.push_str(&two(h)); after_hour = true; continue; }
            'm' if after_hour || next == Some('s') => out.push_str(&two(if elapsed && !text.contains('h') { day as i64 * 1440 + sec / 60 } else { sec / 60 % 60 })),
            'm' => out.push_str(&match k { 1 | 2 => two(d.month() as i64), 3 => short_month(d.month0() as usize).into(), 5 => MONTHS[d.month0() as usize][..1].to_uppercase(), _ => MONTHS[d.month0() as usize].into() }),
            's' => out.push_str(&two(if elapsed && !text.contains(['h', 'm']) { day as i64 * 86_400 + sec } else { sec % 60 })),
            _ => { for _ in 0..k { out.push(c); } if c.is_ascii_punctuation() || c == ' ' { continue; } }
        }
        if c.is_ascii_alphabetic() { after_hour = false; }
    }
    Ok(out)
}
fn short_month(i: usize) -> &'static str { ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."][i] }

fn find_text(a: &[Val], fold: bool) -> R {
    let (what, inside) = (s(a, 0)?, s(a, 1)?);
    let low = |t: &str| -> Vec<char> { if fold { t.chars().flat_map(|c| { let mut l = c.to_lowercase(); let f = l.next().unwrap_or(c); std::iter::once(f) }).collect() } else { t.chars().collect() } };
    let (w, t) = (low(&what), low(&inside));
    let from = n_or(a, 2, 1.0)? as i64;
    if from < 1 || from as usize > t.len() + 1 { return Err(err(ERR_VALUE)); }
    let start = from as usize - 1;
    if fold && what.contains(['*', '?', '~']) {
        let p = pattern(&(what.to_lowercase() + "*"));
        return (start..=t.len()).find(|i| wildcard(&p, &t[*i..])).map(|i| Val::Num(i as f64 + 1.0)).ok_or_else(|| err(ERR_VALUE));
    }
    (start..=t.len()).find(|i| t[*i..].starts_with(&w)).map(|i| Val::Num(i as f64 + 1.0)).ok_or_else(|| err(ERR_VALUE))
}

fn around(a: &[Val], after: bool) -> R {
    let (t, d) = (s(a, 0)?, s(a, 1)?);
    let k = n_or(a, 2, 1.0)? as i64;
    if k == 0 { return Err(err(ERR_VALUE)); }
    let (t2, d2) = if n_or(a, 3, 0.0)? != 0.0 { (t.to_lowercase(), d.to_lowercase()) } else { (t.clone(), d.clone()) };
    if d2.is_empty() { return Ok(Val::Str(if after == (k > 0) { t } else { String::new() })); }
    let hits: Vec<usize> = if t2.len() == t.len() { t2.match_indices(&d2).map(|x| x.0).collect() } else { t.match_indices(&d).map(|x| x.0).collect() };
    let i = if k > 0 { hits.get(k as usize - 1) } else { hits.len().checked_sub(-k as usize).and_then(|i| hits.get(i)) };
    match i {
        Some(&i) => Ok(Val::Str(if after { t[i + d2.len()..].into() } else { t[..i].into() })),
        None => a.get(5).cloned().ok_or_else(na),
    }
}

// ------------------------------------------------- functions of single values

/// Functions that work on single values; given a range, they work on each cell.
pub fn scalar(name: &str, a: &[Val]) -> Option<R> {
    let num = |f: fn(f64) -> f64| n(a, 0).map(|x| Val::Num(f(x)));
    let text = |f: &dyn Fn(&str) -> String| s(a, 0).map(|x| Val::Str(f(&x)));
    let day = |f: &dyn Fn(NaiveDate) -> f64| n(a, 0).and_then(day_of).map(|d| Val::Num(f(d)));
    Some((|| -> R {
        Ok(match name {
            "ABS" => return num(f64::abs), "INT" => return num(f64::floor), "EXP" => return num(f64::exp),
            "SIN" => return num(f64::sin), "COS" => return num(f64::cos), "TAN" => return num(f64::tan), "ATAN" => return num(f64::atan),
            "ASIN" => return num(f64::asin), "ACOS" => return num(f64::acos), "SINH" => return num(f64::sinh), "COSH" => return num(f64::cosh), "TANH" => return num(f64::tanh),
            "SQRT" => return num(f64::sqrt), "RADIANS" => return num(f64::to_radians), "DEGREES" => return num(f64::to_degrees),
            "SIGN" => { let x = n(a, 0)?; Val::Num(if x == 0.0 { 0.0 } else { x.signum() }) }
            "LN" | "LOG10" | "LOG" => {
                let x = n(a, 0)?;
                let base = if name == "LOG" { n_or(a, 1, 10.0)? } else { 10.0 };
                if x <= 0.0 || base <= 0.0 { return Err(num_err()); }
                if base == 1.0 { return Err(err(ERR_DIV)); }
                Val::Num(if name == "LN" { x.ln() } else if base == 10.0 { x.log10() } else { x.ln() / base.ln() })
            }
            "ATAN2" => { let (x, y) = (n(a, 0)?, n(a, 1)?); if x == 0.0 && y == 0.0 { return Err(err(ERR_DIV)); } Val::Num(y.atan2(x)) }
            "POWER" => { let (x, y) = (n(a, 0)?, n(a, 1)?); if x == 0.0 && y == 0.0 { return Err(num_err()); } if x == 0.0 && y < 0.0 { return Err(err(ERR_DIV)); } Val::Num(x.powf(y)) }
            "MOD" => { let (x, y) = (n(a, 0)?, n(a, 1)?); if y == 0.0 { return Err(err(ERR_DIV)); } Val::Num(x - y * (x / y).floor()) }
            "QUOTIENT" => { let (x, y) = (n(a, 0)?, n(a, 1)?); if y == 0.0 { return Err(err(ERR_DIV)); } Val::Num((x / y).trunc()) }
            "ROUND" => Val::Num(round_to(n(a, 0)?, n_or(a, 1, 0.0)?, f64::round)),
            "ROUNDUP" => Val::Num(round_to(n(a, 0)?, n_or(a, 1, 0.0)?, f64::ceil)),
            "ROUNDDOWN" | "TRUNC" => Val::Num(round_to(n(a, 0)?, n_or(a, 1, 0.0)?, f64::floor)),
            "MROUND" => {
                let (x, m) = (n(a, 0)?, n(a, 1)?);
                if m == 0.0 || x == 0.0 { return Ok(Val::Num(0.0)); }
                if x * m < 0.0 { return Err(num_err()); }
                Val::Num(clean15(clean15(x / m).round() * m))
            }
            "CEILING" | "FLOOR" => {
                let (x, m) = (n(a, 0)?, n(a, 1)?);
                if x == 0.0 { return Ok(Val::Num(0.0)); }
                if m == 0.0 { return if name == "FLOOR" { Err(err(ERR_DIV)) } else { Ok(Val::Num(0.0)) }; }
                if x > 0.0 && m < 0.0 { return Err(num_err()); }
                let q = clean15(x / m);
                Val::Num(clean15(if name == "CEILING" { q.ceil() } else { q.floor() } * m))
            }
            "CEILING.MATH" | "FLOOR.MATH" => {
                let (x, m, mode) = (n(a, 0)?, n_or(a, 1, 1.0)?.abs(), n_or(a, 2, 0.0)?);
                if m == 0.0 { return Ok(Val::Num(0.0)); }
                let q = clean15(x / m);
                let up = (name == "CEILING.MATH") != (x < 0.0 && mode != 0.0);
                Val::Num(clean15(if up { q.ceil() } else { q.floor() } * m))
            }
            "EVEN" | "ODD" => {
                let x = n(a, 0)?;
                let up = clean15(x.abs()).ceil();
                let v = if name == "EVEN" { (up / 2.0).ceil() * 2.0 } else { ((up - 1.0).max(0.0) / 2.0).ceil() * 2.0 + 1.0 };
                Val::Num(if x < 0.0 { -v } else { v })
            }
            "FACT" => { let x = n(a, 0)?.trunc(); if x < 0.0 || x > 170.0 { return Err(num_err()); } Val::Num((1..=x as u32).map(f64::from).product()) }
            "COMBIN" | "PERMUT" => {
                let (x, k) = (n(a, 0)?.trunc(), n(a, 1)?.trunc());
                if x < 0.0 || k < 0.0 || x < k { return Err(num_err()); }
                let k2 = if name == "COMBIN" { k.min(x - k) } else { k };
                let mut v = 1.0;
                for i in 0..k2.min(2000.0) as u32 { v *= x - i as f64; if name == "COMBIN" { v /= i as f64 + 1.0; } }
                Val::Num(v.round())
            }
            "RANDBETWEEN" => { let (x, y) = (n(a, 0)?.ceil(), n(a, 1)?.floor()); if x > y { return Err(num_err()); } Val::Num(x + (rand::random::<f64>() * (y - x + 1.0)).floor()) }
            "NOT" => Val::Bool(!at(a, 0)?.truth()?),
            // Text
            "UPPER" => return text(&|t| t.to_uppercase()), "LOWER" => return text(&|t| t.to_lowercase()),
            "PROPER" => return text(&|t| { let mut up = true; t.chars().flat_map(|c| { let r: Vec<char> = if up { c.to_uppercase().collect() } else { c.to_lowercase().collect() }; up = !c.is_alphabetic(); r }).collect() }),
            "TRIM" => return text(&|t| t.split(' ').filter(|x| !x.is_empty()).collect::<Vec<_>>().join(" ")),
            "CLEAN" => return text(&|t| t.chars().filter(|c| *c >= ' ').collect()),
            // Excel counts in UTF-16 units.
            "LEN" => Val::Num(s(a, 0)?.encode_utf16().count() as f64),
            "LEFT" => { let k = count(a, 1, 1.0)?; Val::Str(s(a, 0)?.chars().take(k).collect()) }
            "RIGHT" => { let k = count(a, 1, 1.0)?; let t: Vec<char> = s(a, 0)?.chars().collect(); Val::Str(t[t.len().saturating_sub(k)..].iter().collect()) }
            "MID" => { let (i, k) = (n(a, 1)?, count(a, 2, 0.0)?); if i < 1.0 { return Err(err(ERR_VALUE)); } Val::Str(s(a, 0)?.chars().skip(i as usize - 1).take(k).collect()) }
            "REPLACE" => {
                let (t, i, k) = (s(a, 0)?.chars().collect::<Vec<_>>(), n(a, 1)?, count(a, 2, 0.0)?);
                if i < 1.0 { return Err(err(ERR_VALUE)); }
                let from = (i as usize - 1).min(t.len());
                Val::Str(t[..from].iter().collect::<String>() + &s(a, 3)? + &t[(from + k).min(t.len())..].iter().collect::<String>())
            }
            "SUBSTITUTE" => {
                let (t, old, new) = (s(a, 0)?, s(a, 1)?, s(a, 2)?);
                if old.is_empty() { return Ok(Val::Str(t)); }
                if a.len() < 4 { return Ok(Val::Str(t.replace(&old, &new))); }
                let k = n(a, 3)?;
                if k < 1.0 { return Err(err(ERR_VALUE)); }
                let hit = t.match_indices(&old).nth(k as usize - 1).map(|x| x.0);
                Val::Str(match hit { Some(i) => format!("{}{}{}", &t[..i], new, &t[i + old.len()..]), None => t })
            }
            "FIND" => return find_text(a, false), "SEARCH" => return find_text(a, true),
            "TEXTBEFORE" => return around(a, false), "TEXTAFTER" => return around(a, true),
            "REPT" => { let k = count(a, 1, 0.0)?; let t = s(a, 0)?; if t.len().saturating_mul(k) > 32_767 { return Err(err(ERR_VALUE)); } Val::Str(t.repeat(k)) }
            "EXACT" => Val::Bool(s(a, 0)? == s(a, 1)?),
            "TEXT" => { let f = s(a, 1)?; match at(a, 0)? { v @ Val::Str(t) => match v.num() { Ok(x) => Val::Str(format_text(x, &f)?), Err(_) => Val::Str(t.clone()) }, Val::Bool(b) => Val::Bool(*b), v => Val::Str(format_text(v.num()?, &f)?) } }
            "FIXED" => { let d = n_or(a, 1, 2.0)?.clamp(-15.0, 15.0); let plain = b_or(a, 2, false)?; let x = round_to(n(a, 0)?, d, f64::round); Val::Str(format_text(x, &format!("{}{}{}", if plain { "0" } else { "# ##0" }, if d >= 1.0 { "," } else { "" }, "0".repeat(d.max(0.0) as usize)))?) }
            "VALUE" => { let v = at(a, 0)?; Val::Num(v.num()?) }
            "NUMBERVALUE" => {
                let (d, g) = (s_or(a, 1, ",")?, s_or(a, 2, " ")?);
                let t: String = s(a, 0)?.chars().filter(|c| !c.is_whitespace() && !g.starts_with(*c)).collect();
                let pct = t.chars().rev().take_while(|c| *c == '%').count();
                let t = t.trim_end_matches('%').replace(&d, ".");
                if t.is_empty() { return Ok(Val::Num(0.0)); }
                Val::Num(t.parse::<f64>().map_err(|_| err(ERR_VALUE))? / 100f64.powi(pct as i32))
            }
            "CHAR" => { let k = n(a, 0)?.trunc(); if !(1.0..=255.0).contains(&k) { return Err(err(ERR_VALUE)); } Val::Str(cp1252(k as u8).to_string()) }
            "CODE" => { let c = s(a, 0)?.chars().next().ok_or_else(|| err(ERR_VALUE))?; Val::Num((1..=255u8).find(|b| cp1252(*b) == c).unwrap_or(b'?') as f64) }
            "UNICHAR" => Val::Str(char::from_u32(n(a, 0)? as u32).filter(|c| *c != '\0').ok_or_else(|| err(ERR_VALUE))?.to_string()),
            "UNICODE" => Val::Num(s(a, 0)?.chars().next().ok_or_else(|| err(ERR_VALUE))? as u32 as f64),
            "T" => match at(a, 0)? { Val::Str(t) => Val::Str(t.clone()), _ => Val::Str(String::new()) },
            "N" => match at(a, 0)? { v @ (Val::Num(_) | Val::Date(_)) => v.clone(), Val::Bool(b) => Val::Num(*b as u8 as f64), _ => Val::Num(0.0) },
            "HYPERLINK" => a.get(1).cloned().map(Ok).unwrap_or_else(|| at(a, 0).cloned())?,
            // Information
            "ISBLANK" => Val::Bool(matches!(a.first(), Some(Val::Empty))),
            "ISERROR" => Val::Bool(matches!(a.first(), Some(Val::Err(_)))),
            "ISNA" => Val::Bool(matches!(a.first(), Some(Val::Err(e)) if e == "#N/A")),
            "ISERR" => Val::Bool(matches!(a.first(), Some(Val::Err(e)) if e != "#N/A")),
            "ISNUMBER" => Val::Bool(matches!(a.first(), Some(Val::Num(_) | Val::Date(_)))),
            "ISTEXT" => Val::Bool(matches!(a.first(), Some(Val::Str(_)))),
            "ISNONTEXT" => Val::Bool(!matches!(a.first(), Some(Val::Str(_)))),
            "ISLOGICAL" => Val::Bool(matches!(a.first(), Some(Val::Bool(_)))),
            "ISEVEN" => Val::Bool(n(a, 0)?.trunc() % 2.0 == 0.0),
            "ISODD" => Val::Bool(n(a, 0)?.trunc() % 2.0 != 0.0),
            "ERROR.TYPE" => match a.first() {
                Some(Val::Err(e)) => Val::Num(["#NULL!", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#N/A"].iter().position(|x| e.starts_with(x)).ok_or_else(na)? as f64 + 1.0),
                _ => return Err(na()),
            },
            // Dates
            "DATE" => {
                let (y, m, d) = (n(a, 0)?.trunc(), n(a, 1)?.trunc(), n(a, 2)?.trunc());
                let y = if (0.0..1900.0).contains(&y) { y + 1900.0 } else { y };
                if !(1900.0..10_000.0).contains(&y) || m.abs() > 1e6 || d.abs() > 1e7 { return Err(num_err()); }
                let first = NaiveDate::from_ymd_opt(y as i32, 1, 1).and_then(|x| add_months(x, m as i64 - 1)).ok_or_else(num_err)?;
                let v = serial_of(first) + d - 1.0;
                if !(0.0..2_958_466.0).contains(&v) { return Err(num_err()); }
                Val::Date(v)
            }
            "TIME" => { let v = n(a, 0)?.trunc() * 3600.0 + n(a, 1)?.trunc() * 60.0 + n(a, 2)?.trunc(); if v < 0.0 { return Err(num_err()); } Val::Num((v / 86_400.0).fract()) }
            "DATEVALUE" => Val::Date(parse_date_literal(&s(a, 0)?).ok_or_else(|| err(ERR_VALUE))?.floor()),
            "TIMEVALUE" => Val::Num(text_to_num(&s(a, 0)?).ok_or_else(|| err(ERR_VALUE))?.fract()),
            "YEAR" => return day(&|d| d.year() as f64), "MONTH" => return day(&|d| d.month() as f64), "DAY" => return day(&|d| d.day() as f64),
            "HOUR" | "MINUTE" | "SECOND" => {
                let x = n(a, 0)?;
                if x < 0.0 { return Err(num_err()); }
                let v = (x.fract() * 86_400.0).round() as i64 % 86_400;
                Val::Num(match name { "HOUR" => v / 3600, "MINUTE" => v / 60 % 60, _ => v % 60 } as f64)
            }
            "WEEKDAY" => { let k = n_or(a, 1, 1.0)? as i64; let d = day_of(n(a, 0)?)?; if k == 3 { Val::Num(d.weekday().num_days_from_monday() as f64) } else { Val::Num(week_pos(d, k)? as f64 + 1.0) } }
            "WEEKNUM" => {
                let (d, k) = (day_of(n(a, 0)?)?, n_or(a, 1, 1.0)? as i64);
                if k == 21 { return Ok(Val::Num(d.iso_week().week() as f64)); }
                let first = NaiveDate::from_ymd_opt(d.year(), 1, 1).ok_or_else(num_err)?;
                Val::Num(((d.ordinal0() + week_pos(first, k)?) / 7 + 1) as f64)
            }
            "ISOWEEKNUM" => return day(&|d| d.iso_week().week() as f64),
            "EDATE" => { let d = day_of(n(a, 0)?)?; return date_val(add_months(d, n(a, 1)?.trunc() as i64)); }
            "EOMONTH" => { let d = day_of(n(a, 0)?)?; return date_val(add_months(d, n(a, 1)?.trunc() as i64).and_then(|x| x.with_day(last_day(x.year(), x.month())))); }
            "DAYS" => Val::Num(n(a, 0)?.floor() - n(a, 1)?.floor()),
            "DAYS360" => Val::Num(days360(day_of(n(a, 0)?)?, day_of(n(a, 1)?)?, b_or(a, 2, false)?)),
            "YEARFRAC" => Val::Num(year_frac(day_of(n(a, 0)?)?, day_of(n(a, 1)?)?, n_or(a, 2, 0.0)? as i64)?),
            "DATEDIF" => {
                let (x, y) = (day_of(n(a, 0)?)?, day_of(n(a, 1)?)?);
                if x > y { return Err(num_err()); }
                let months = (y.year() - x.year()) as i64 * 12 + y.month() as i64 - x.month() as i64 - (y.day() < x.day()) as i64;
                Val::Num(match s(a, 2)?.to_lowercase().replace('a', "y").replace('j', "d").as_str() {
                    "y" => months / 12, "m" => months, "d" => (y - x).num_days(), "ym" => months % 12,
                    "md" => (y - add_months(x, months).ok_or_else(num_err)?).num_days(),
                    "yd" => (y - add_months(x, months / 12 * 12).ok_or_else(num_err)?).num_days(),
                    _ => return Err(num_err()),
                } as f64)
            }
            // Finance
            "PMT" => Val::Num(pmt(n(a, 0)?, n(a, 1)?, n(a, 2)?, n_or(a, 3, 0.0)?, n_or(a, 4, 0.0)?)),
            "FV" => Val::Num(fv(n(a, 0)?, n(a, 1)?, n_or(a, 2, 0.0)?, n_or(a, 3, 0.0)?, n_or(a, 4, 0.0)?)),
            "PV" => {
                let (r, k, p, f, t) = (n(a, 0)?, n(a, 1)?, n_or(a, 2, 0.0)?, n_or(a, 3, 0.0)?, n_or(a, 4, 0.0)?);
                Val::Num(if r == 0.0 { -(f + p * k) } else { let g = growth(r, k); -(f + p * (1.0 + r * t) * (g - 1.0) / r) / g })
            }
            "NPER" => {
                let (r, p, v, f, t) = (n(a, 0)?, n(a, 1)?, n(a, 2)?, n_or(a, 3, 0.0)?, n_or(a, 4, 0.0)?);
                if r == 0.0 { if p == 0.0 { return Err(num_err()); } return Ok(Val::Num(-(v + f) / p)); }
                let q = p * (1.0 + r * t);
                Val::Num(((q - f * r) / (q + v * r)).ln() / (1.0 + r).ln())
            }
            "IPMT" | "PPMT" => {
                let (r, per, k, v, f, t) = (n(a, 0)?, n(a, 1)?, n(a, 2)?, n(a, 3)?, n_or(a, 4, 0.0)?, n_or(a, 5, 0.0)?);
                if per < 1.0 || per > k { return Err(num_err()); }
                let i = ipmt(r, per, k, v, f, t);
                Val::Num(if name == "IPMT" { i } else { pmt(r, k, v, f, t) - i })
            }
            "CUMIPMT" | "CUMPRINC" => {
                let (r, k, v, x, y, t) = (n(a, 0)?, n(a, 1)?, n(a, 2)?, n(a, 3)?.ceil(), n(a, 4)?.floor(), n(a, 5)?);
                if r <= 0.0 || k <= 0.0 || v <= 0.0 || x < 1.0 || y < x || y > k { return Err(num_err()); }
                let p = pmt(r, k, v, 0.0, t);
                Val::Num((x as i64..=y as i64).map(|i| { let i = ipmt(r, i as f64, k, v, 0.0, t); if name == "CUMIPMT" { i } else { p - i } }).sum())
            }
            "RATE" => {
                let (k, p, v, f, t, g) = (n(a, 0)?, n(a, 1)?, n(a, 2)?, n_or(a, 3, 0.0)?, n_or(a, 4, 0.0)?, n_or(a, 5, 0.1)?);
                let fun = |r: f64| if r.abs() < 1e-10 { v + p * k + f } else { let x = growth(r, k); v * x + p * (1.0 + r * t) * (x - 1.0) / r + f };
                Val::Num(solve_rate(fun, g).ok_or_else(num_err)?)
            }
            "SLN" => { let k = n(a, 2)?; if k == 0.0 { return Err(err(ERR_DIV)); } Val::Num((n(a, 0)? - n(a, 1)?) / k) }
            "SYD" => { let (c, r, k, p) = (n(a, 0)?, n(a, 1)?, n(a, 2)?, n(a, 3)?); if k <= 0.0 || p < 1.0 || p > k { return Err(num_err()); } Val::Num((c - r) * (k - p + 1.0) * 2.0 / (k * (k + 1.0))) }
            "DDB" => {
                let (c, r, k, p, f) = (n(a, 0)?, n(a, 1)?, n(a, 2)?, n(a, 3)?, n_or(a, 4, 2.0)?);
                if c < 0.0 || r < 0.0 || k <= 0.0 || p < 1.0 || p > k || f <= 0.0 { return Err(num_err()); }
                let (mut book, mut d) = (c, 0.0);
                for _ in 0..p.ceil().min(1e6) as i64 { d = (book * (f / k).min(1.0)).min((book - r).max(0.0)); book -= d; }
                Val::Num(d)
            }
            "EFFECT" => { let (r, k) = (n(a, 0)?, n(a, 1)?.trunc()); if r <= 0.0 || k < 1.0 { return Err(num_err()); } Val::Num((1.0 + r / k).powf(k) - 1.0) }
            "NOMINAL" => { let (r, k) = (n(a, 0)?, n(a, 1)?.trunc()); if r <= 0.0 || k < 1.0 { return Err(num_err()); } Val::Num(k * ((1.0 + r).powf(1.0 / k) - 1.0)) }
            "ADDRESS" => {
                let (r, c, k) = (n(a, 0)?, n(a, 1)?, n_or(a, 2, 1.0)? as i64);
                if r < 1.0 || c < 1.0 || r > 1_048_576.0 || c > 16_384.0 { return Err(err(ERR_VALUE)); }
                if !b_or(a, 3, true)? { return Err(err(ERR_VALUE)); }
                let sheet = s_or(a, 4, "")?;
                let (dc, dr) = (if k == 1 || k == 3 { "$" } else { "" }, if k == 1 || k == 2 { "$" } else { "" });
                Val::Str(format!("{}{dc}{}{dr}{}", if sheet.is_empty() { String::new() } else { sheet_prefix(&sheet) }, index_to_col(c as usize - 1), r as i64))
            }
            _ => return Err(err("\u{0}")),
        })
    })()).filter(|r| !matches!(r, Err(Val::Err(e)) if e == "\u{0}"))
}

fn cp1252(b: u8) -> char {
    const HIGH: [char; 32] = ['€', '\u{81}', '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', '\u{8d}', 'Ž', '\u{8f}', '\u{90}', '‘', '’', '“', '”', '•', '–', '—', '˜', '™', 'š', '›', 'œ', '\u{9d}', 'ž', 'Ÿ'];
    if (0x80..0xa0).contains(&b) { HIGH[b as usize - 0x80] } else { b as char }
}

// ----------------------------------------------------------------- statistics

fn mean(v: &[f64]) -> f64 { v.iter().sum::<f64>() / v.len() as f64 }
fn dev2(v: &[f64]) -> f64 { let m = mean(v); v.iter().map(|x| (x - m).powi(2)).sum() }
fn sorted(mut v: Vec<f64>) -> Vec<f64> { v.sort_by(|a, b| a.total_cmp(b)); v }

fn percentile(v: Vec<f64>, k: f64, exclusive: bool) -> Result<f64, Val> {
    let v = sorted(v);
    if v.is_empty() || !(0.0..=1.0).contains(&k) { return Err(num_err()); }
    let p = if exclusive { k * (v.len() as f64 + 1.0) - 1.0 } else { k * (v.len() as f64 - 1.0) };
    if p < 0.0 || p > v.len() as f64 - 1.0 { return Err(num_err()); }
    let i = p.floor() as usize;
    Ok(v[i] + p.fract() * (v.get(i + 1).copied().unwrap_or(v[i]) - v[i]))
}

/// Statistics of a list of numbers; shared with SUBTOTAL and AGGREGATE.
fn stat(name: &str, v: Vec<f64>) -> Result<f64, Val> {
    let k = v.len() as f64;
    let need = |m: usize| if v.len() < m { Err(err(ERR_DIV)) } else { Ok(()) };
    Ok(match name {
        "SUM" => v.iter().sum(),
        "AVERAGE" => { need(1)?; mean(&v) }
        "MIN" => if v.is_empty() { 0.0 } else { v.into_iter().fold(f64::INFINITY, f64::min) },
        "MAX" => if v.is_empty() { 0.0 } else { v.into_iter().fold(f64::NEG_INFINITY, f64::max) },
        "PRODUCT" => if v.is_empty() { 0.0 } else { v.iter().product() },
        "SUMSQ" => v.iter().map(|x| x * x).sum(),
        "MEDIAN" => { if v.is_empty() { return Err(num_err()); } percentile(v, 0.5, false)? }
        "STDEV" | "STDEV.S" => { need(2)?; (dev2(&v) / (k - 1.0)).sqrt() }
        "STDEVP" | "STDEV.P" => { need(1)?; (dev2(&v) / k).sqrt() }
        "VAR" | "VAR.S" => { need(2)?; dev2(&v) / (k - 1.0) }
        "VARP" | "VAR.P" => { need(1)?; dev2(&v) / k }
        "DEVSQ" => { if v.is_empty() { return Err(num_err()); } dev2(&v) }
        "AVEDEV" => { if v.is_empty() { return Err(num_err()); } let m = mean(&v); v.iter().map(|x| (x - m).abs()).sum::<f64>() / k }
        "GEOMEAN" => { if v.is_empty() || v.iter().any(|x| *x <= 0.0) { return Err(num_err()); } (v.iter().map(|x| x.ln()).sum::<f64>() / k).exp() }
        "HARMEAN" => { if v.is_empty() || v.iter().any(|x| *x <= 0.0) { return Err(num_err()); } k / v.iter().map(|x| 1.0 / x).sum::<f64>() }
        "MODE" | "MODE.SNGL" => {
            // The first of the most frequent values, in the order of the cells.
            let mut seen: std::collections::HashMap<u64, usize> = Default::default();
            for x in &v { *seen.entry(x.to_bits()).or_default() += 1; }
            let best = seen.values().copied().max().unwrap_or(0);
            if best < 2 { return Err(na()); }
            v.iter().copied().find(|x| seen[&x.to_bits()] == best).unwrap_or(0.0)
        }
        "SKEW" => {
            need(3)?;
            let (m, sd) = (mean(&v), (dev2(&v) / (k - 1.0)).sqrt());
            if sd == 0.0 { return Err(err(ERR_DIV)); }
            k / ((k - 1.0) * (k - 2.0)) * v.iter().map(|x| ((x - m) / sd).powi(3)).sum::<f64>()
        }
        "KURT" => {
            need(4)?;
            let (m, sd) = (mean(&v), (dev2(&v) / (k - 1.0)).sqrt());
            if sd == 0.0 { return Err(err(ERR_DIV)); }
            k * (k + 1.0) / ((k - 1.0) * (k - 2.0) * (k - 3.0)) * v.iter().map(|x| ((x - m) / sd).powi(4)).sum::<f64>() - 3.0 * (k - 1.0).powi(2) / ((k - 2.0) * (k - 3.0))
        }
        "GCD" | "LCM" => {
            if v.iter().any(|x| *x < 0.0 || *x > 9e15) { return Err(num_err()); }
            fn gcd(a: u64, b: u64) -> u64 { if b == 0 { a } else { gcd(b, a % b) } }
            let w = v.iter().map(|x| *x as u64);
            if name == "GCD" { w.fold(0, gcd) as f64 } else { w.fold(1u64, |a, b| if a == 0 || b == 0 { 0 } else { (a / gcd(a, b)).saturating_mul(b) }) as f64 }
        }
        _ => return Err(err(ERR_VALUE)),
    })
}

/// How a value is looked for in a list.
#[derive(Clone, Copy, PartialEq)]
enum Look { Exact, Wild, SortedBelow, SortedAbove, Below, Above }

fn position(list: &[Val], wanted: &Val, how: Look, backwards: bool) -> Option<usize> {
    let kind = |v: &Val| match v { Val::Num(_) | Val::Date(_) => 0, Val::Str(_) => 1, Val::Bool(_) => 2, _ => 9 };
    let zero = Val::Num(0.0);
    let wanted = if matches!(wanted, Val::Empty) { &zero } else { wanted };
    let k = kind(wanted);
    let same = |i: &usize| kind(&list[*i]) == k;
    let order: Box<dyn Iterator<Item = usize>> = if backwards { Box::new((0..list.len()).rev()) } else { Box::new(0..list.len()) };
    let mut idx = order.filter(same);
    match how {
        Look::Exact => idx.find(|i| compare(&list[*i], wanted) == Ordering::Equal),
        Look::Wild => match wanted {
            Val::Str(t) if t.contains(['*', '?', '~']) => {
                let p = pattern(&t.to_lowercase());
                idx.find(|i| wildcard(&p, &list[*i].to_display().to_lowercase().chars().collect::<Vec<_>>()))
            }
            _ => idx.find(|i| compare(&list[*i], wanted) == Ordering::Equal),
        },
        Look::SortedBelow => { let mut hit = None; for i in idx { if compare(&list[i], wanted) == Ordering::Greater { break; } hit = Some(i); } hit }
        Look::SortedAbove => { let mut hit = None; for i in idx { if compare(&list[i], wanted) == Ordering::Less { break; } hit = Some(i); } hit }
        Look::Below | Look::Above => {
            let side = if how == Look::Below { Ordering::Less } else { Ordering::Greater };
            let mut hit: Option<usize> = None;
            for i in idx {
                let o = compare(&list[i], wanted);
                if o == Ordering::Equal { return Some(i); }
                if o == side && hit.is_none_or(|h| compare(&list[i], &list[h]) == side.reverse()) { hit = Some(i); }
            }
            hit
        }
    }
}

impl Evaluator<'_> {
    /// Text and logical values of a range are ignored, those given directly
    /// are converted, an error anywhere is the result. The flag tells whether
    /// all the numbers are dates.
    fn nums(&mut self, args: &[Val]) -> Result<(Vec<f64>, bool), Val> {
        let mut out = Vec::new();
        let mut dates = true;
        for a in args {
            match a {
                Val::Empty => {}
                Val::Area(_) | Val::Arr(_) => for v in self.cells_of(a) {
                    match v {
                        Val::Num(x) => { out.push(x); dates = false; }
                        Val::Date(x) => out.push(x),
                        Val::Err(_) => return Err(v),
                        _ => {}
                    }
                },
                v => { out.push(v.num()?); dates &= matches!(v, Val::Date(_)); }
            }
        }
        let all = dates && !out.is_empty();
        Ok((out, all))
    }

    /// Pairs of numbers standing at the same place in two ranges.
    fn pairs(&mut self, args: &[Val], i: usize) -> Result<(Vec<f64>, Vec<f64>), Val> {
        let (Some(a), Some(b)) = (args.get(i), args.get(i + 1)) else { return Err(err("#ARGS!")) };
        if self.full_dims(a).0 * self.full_dims(a).1 != self.full_dims(b).0 * self.full_dims(b).1 { return Err(na()); }
        let (x, y) = (self.cells_of(a), self.cells_of(b));
        let mut out = (Vec::new(), Vec::new());
        for (p, q) in x.into_iter().zip(y) {
            match (p, q) {
                (e @ Val::Err(_), _) | (_, e @ Val::Err(_)) => return Err(e),
                (Val::Num(p) | Val::Date(p), Val::Num(q) | Val::Date(q)) => { out.0.push(p); out.1.push(q); }
                _ => {}
            }
        }
        Ok(out)
    }

    fn one(&mut self, args: &[Val], i: usize) -> R {
        let v = args.get(i).cloned().ok_or_else(|| err("#ARGS!"))?;
        let v = match self.value(v) { Val::Arr(a) => a.v.first().cloned().unwrap_or(Val::Empty), v => v };
        if let Val::Err(_) = v { Err(v) } else { Ok(v) }
    }
    fn one_num(&mut self, args: &[Val], i: usize) -> Result<f64, Val> { self.one(args, i)?.num() }
    fn num_or(&mut self, args: &[Val], i: usize, d: f64) -> Result<f64, Val> { match args.get(i) { None | Some(Val::Empty) => Ok(d), _ => self.one_num(args, i) } }

    /// Cells for which all the criteria hold, as places in the first range.
    fn matching(&mut self, pairs: &[Val], also: Option<&Val>) -> Result<(Vec<(usize, usize)>, f64), Val> {
        if pairs.is_empty() || pairs.len() % 2 != 0 { return Err(err("#ARGS!")); }
        let size = self.full_dims(&pairs[0]);
        let mut tests = Vec::new();
        for p in pairs.chunks(2) {
            if !matches!(p[0], Val::Area(_)) || self.full_dims(&p[0]) != size { return Err(err(ERR_VALUE)); }
            let c = match self.one(&p[1..2], 0) { Ok(v) | Err(v) => Criteria::new(&v) };
            tests.push((p[0].clone(), c));
        }
        if also.is_some_and(|a| self.full_dims(a) != size) { return Err(err(ERR_VALUE)); }
        let used = tests.iter().map(|t| self.dims(&t.0)).fold((0, 0), |m, d| (m.0.max(d.0), m.1.max(d.1)));
        let mut out = Vec::new();
        for r in 0..used.0 { for c in 0..used.1 {
            let mut ok = true;
            for (range, crit) in &tests { let v = self.at(range, r, c); if !crit.matches(&v) { ok = false; break; } }
            if ok { out.push((r, c)); }
        } }
        // Cells past the last used one are empty and may match too.
        let rest = if tests.iter().all(|t| t.1.matches(&Val::Empty)) { size.0 as f64 * size.1 as f64 - used.0 as f64 * used.1 as f64 } else { 0.0 };
        Ok((out, rest))
    }

    fn picked(&mut self, range: &Val, hits: &[(usize, usize)]) -> Result<(Vec<f64>, bool), Val> {
        let mut out = Vec::new();
        let mut dates = true;
        for (r, c) in hits {
            match self.at(range, *r, *c) { Val::Num(x) => { out.push(x); dates = false; } Val::Date(x) => out.push(x), e @ Val::Err(_) => return Err(e), _ => {} }
        }
        let all = dates && !out.is_empty();
        Ok((out, all))
    }

    /// Part of a range or of an array: a range stays a range.
    fn slice(&self, v: &Val, r: usize, c: usize, rows: usize, cols: usize) -> Val {
        match v {
            Val::Area(a) => Val::Area(Area { sheet: a.sheet, r1: a.r1 + r as u32, c1: a.c1 + c as u32, r2: a.r1 + (r + rows - 1) as u32, c2: a.c1 + (c + cols - 1) as u32 }),
            Val::Arr(a) => Arr::val(rows, cols, (0..rows).flat_map(|i| (0..cols).map(move |j| (i, j))).map(|(i, j)| a.v[(r + i) * a.cols + c + j].clone()).collect()),
            v => v.clone(),
        }
    }

    fn lookup(&mut self, args: &[Val], vertical: bool) -> R {
        if args.len() < 3 { return Err(err("#ARGS!")); }
        let wanted = self.one(args, 0)?;
        let table = args[1].clone();
        let k = self.one_num(args, 2)?.trunc();
        if k < 1.0 { return Err(err(ERR_VALUE)); }
        let (rows, cols) = self.full_dims(&table);
        if k as usize > if vertical { cols } else { rows } { return Err(err("#REF!")); }
        let approx = match args.get(3) { None => true, Some(_) => self.one(args, 3)?.truth()? };
        let line = self.line(&table, 0, vertical);
        let i = position(&line, &wanted, if approx { Look::SortedBelow } else { Look::Wild }, false).ok_or_else(na)?;
        Ok(if vertical { self.at(&table, i, k as usize - 1) } else { self.at(&table, k as usize - 1, i) })
    }

    /// Rows (or columns) of a table in a new order.
    fn reorder(&mut self, v: &Val, order: &[usize], by_col: bool) -> Val {
        let g = self.grid(v);
        if by_col { Arr::val(g.rows, order.len(), (0..g.rows).flat_map(|r| order.iter().map(move |c| (r, *c))).map(|(r, c)| g.v[r * g.cols + c].clone()).collect()) }
        else { Arr::val(order.len(), g.cols, order.iter().flat_map(|r| g.v[r * g.cols..(r + 1) * g.cols].to_vec()).collect()) }
    }

    /// Functions that need whole ranges. None when the name is not one.
    fn special(&mut self, name: &str, args: &[Val]) -> Option<R> {
        Some((|| -> R {
            Ok(match name {
                "SUM" | "PRODUCT" | "SUMSQ" | "STDEV" | "STDEV.S" | "STDEVP" | "STDEV.P" | "VAR" | "VAR.S" | "VARP" | "VAR.P" | "DEVSQ" | "AVEDEV" | "GEOMEAN" | "HARMEAN" | "SKEW" | "KURT" | "GCD" | "LCM" =>
                    { let v = self.nums(args)?.0; Val::Num(stat(name, v)?) }
                "AVERAGE" | "MIN" | "MAX" | "MEDIAN" | "MODE" | "MODE.SNGL" => { let (v, dates) = self.nums(args)?; let x = stat(name, v)?; if dates { Val::Date(x) } else { Val::Num(x) } }
                "COUNT" => {
                    let mut k = 0;
                    for a in args { k += match a { Val::Area(_) | Val::Arr(_) => self.cells_of(a).iter().filter(|v| matches!(v, Val::Num(_) | Val::Date(_))).count(), Val::Empty => 0, v => v.num().is_ok() as usize }; }
                    Val::Num(k as f64)
                }
                "COUNTA" => {
                    let mut k = 0;
                    for a in args { k += match a { Val::Area(_) | Val::Arr(_) => self.cells_of(a).iter().filter(|v| !matches!(v, Val::Empty)).count(), _ => 1 }; }
                    Val::Num(k as f64)
                }
                "COUNTBLANK" => {
                    let a = args.first().ok_or_else(|| err("#ARGS!"))?;
                    let (r, c) = self.full_dims(a);
                    let full = self.cells_of(a).iter().filter(|v| !matches!(v, Val::Empty) && !matches!(v, Val::Str(t) if t.is_empty())).count();
                    Val::Num(r as f64 * c as f64 - full as f64)
                }
                "LARGE" | "SMALL" => {
                    let (v, dates) = self.nums(&args[..args.len().min(1)])?;
                    let v = sorted(v);
                    let k = self.one_num(args, 1)?.ceil();
                    if k < 1.0 || k as usize > v.len() { return Err(num_err()); }
                    let x = if name == "SMALL" { v[k as usize - 1] } else { v[v.len() - k as usize] };
                    if dates { Val::Date(x) } else { Val::Num(x) }
                }
                "RANK" | "RANK.EQ" | "RANK.AVG" => {
                    let x = self.one_num(args, 0)?;
                    let v = self.nums(args.get(1..2).ok_or_else(|| err("#ARGS!"))?)?.0;
                    let up = self.num_or(args, 2, 0.0)? != 0.0;
                    let ties = v.iter().filter(|y| **y == x).count();
                    if ties == 0 { return Err(na()); }
                    let before = v.iter().filter(|y| if up { **y < x } else { **y > x }).count() as f64;
                    Val::Num(before + 1.0 + if name == "RANK.AVG" { (ties as f64 - 1.0) / 2.0 } else { 0.0 })
                }
                "PERCENTILE" | "PERCENTILE.INC" | "PERCENTILE.EXC" => { let v = self.nums(&args[..args.len().min(1)])?.0; let k = self.one_num(args, 1)?; Val::Num(percentile(v, k, name.ends_with("EXC"))?) }
                "QUARTILE" | "QUARTILE.INC" | "QUARTILE.EXC" => { let v = self.nums(&args[..args.len().min(1)])?.0; let k = self.one_num(args, 1)?.trunc(); Val::Num(percentile(v, k / 4.0, name.ends_with("EXC"))?) }
                "PERCENTRANK" | "PERCENTRANK.INC" => {
                    let v = sorted(self.nums(&args[..args.len().min(1)])?.0);
                    let (x, digits) = (self.one_num(args, 1)?, self.num_or(args, 2, 3.0)?);
                    if v.is_empty() || digits < 1.0 { return Err(num_err()); }
                    if x < v[0] || x > v[v.len() - 1] { return Err(na()); }
                    if v.len() == 1 { return Ok(Val::Num(1.0)); }
                    let below = v.iter().filter(|y| **y < x).count();
                    let p = if v[below] == x { below as f64 } else { below as f64 - 1.0 + (x - v[below - 1]) / (v[below] - v[below - 1]) };
                    Val::Num(round_to(p / (v.len() as f64 - 1.0), digits, f64::floor))
                }
                "TRIMMEAN" => {
                    let v = sorted(self.nums(&args[..args.len().min(1)])?.0);
                    let p = self.one_num(args, 1)?;
                    if v.is_empty() || !(0.0..1.0).contains(&p) { return Err(num_err()); }
                    let cut = (clean15(v.len() as f64 * p) / 2.0).floor() as usize;
                    Val::Num(mean(&v[cut..v.len() - cut]))
                }
                "CORREL" | "RSQ" | "COVAR" | "COVARIANCE.P" | "COVARIANCE.S" | "SLOPE" | "INTERCEPT" | "FORECAST" | "FORECAST.LINEAR" => {
                    let ahead = name.starts_with("FORECAST");
                    let (y, x) = self.pairs(args, ahead as usize)?;
                    if y.is_empty() { return Err(if name.starts_with("COV") || ahead { err(ERR_DIV) } else { err(ERR_DIV) }); }
                    let (my, mx, k) = (mean(&y), mean(&x), y.len() as f64);
                    let sxy: f64 = x.iter().zip(&y).map(|(a, b)| (a - mx) * (b - my)).sum();
                    let (sx, sy) = (dev2(&x), dev2(&y));
                    let div = |a: f64, b: f64| if b == 0.0 { Err(err(ERR_DIV)) } else { Ok(a / b) };
                    Val::Num(match name {
                        "COVAR" | "COVARIANCE.P" => sxy / k,
                        "COVARIANCE.S" => div(sxy, k - 1.0)?,
                        "CORREL" => div(sxy, (sx * sy).sqrt())?,
                        "RSQ" => div(sxy * sxy, sx * sy)?,
                        "SLOPE" => div(sxy, sx)?,
                        "INTERCEPT" => my - div(sxy, sx)? * mx,
                        _ => my + div(sxy, sx)? * (self.one_num(args, 0)? - mx),
                    })
                }
                "SUMPRODUCT" => {
                    if args.is_empty() { return Err(err("#ARGS!")); }
                    let size = self.full_dims(&args[0]);
                    if args.iter().any(|a| self.full_dims(a) != size) { return Err(err(ERR_VALUE)); }
                    let lists: Vec<Vec<Val>> = args.iter().map(|a| self.cells_of(a)).collect();
                    let mut total = 0.0;
                    for i in 0..lists.iter().map(Vec::len).min().unwrap_or(0) {
                        let mut p = 1.0;
                        for l in &lists { p *= match &l[i] { Val::Num(x) | Val::Date(x) => *x, e @ Val::Err(_) => return Err(e.clone()), _ => 0.0 }; }
                        total += p;
                    }
                    Val::Num(total)
                }
                "COUNTIF" | "COUNTIFS" => { let (h, rest) = self.matching(args, None)?; Val::Num(h.len() as f64 + rest) }
                "SUMIF" | "AVERAGEIF" => {
                    if args.len() < 2 { return Err(err("#ARGS!")); }
                    let hits = self.matching(&args[..2], None)?.0;
                    // The summed range starts at its own corner and follows the
                    // shape of the tested one.
                    let range = match args.get(2) {
                        Some(Val::Area(s)) => { let (r, c) = self.full_dims(&args[0]); Val::Area(Area { r2: s.r1.saturating_add(r as u32 - 1), c2: s.c1.saturating_add(c as u32 - 1), ..*s }) }
                        Some(Val::Empty) | None => args[0].clone(),
                        _ => return Err(err(ERR_VALUE)),
                    };
                    let (v, dates) = self.picked(&range, &hits)?;
                    if name == "SUMIF" { Val::Num(v.iter().sum()) } else { let x = stat("AVERAGE", v)?; if dates { Val::Date(x) } else { Val::Num(x) } }
                }
                "SUMIFS" | "AVERAGEIFS" | "MINIFS" | "MAXIFS" => {
                    if args.len() < 3 { return Err(err("#ARGS!")); }
                    let hits = self.matching(&args[1..], Some(&args[0]))?.0;
                    let (v, dates) = self.picked(&args[0], &hits)?;
                    let x = stat(&name[..name.len() - 3], v)?;
                    if dates && name != "SUMIFS" { Val::Date(x) } else { Val::Num(x) }
                }
                "SUBTOTAL" | "AGGREGATE" => {
                    let agg = name == "AGGREGATE";
                    let k = self.one_num(args, 0)? as i64;
                    let opt = if agg { self.one_num(args, 1)? as i64 } else { 0 };
                    let kind = if !agg && k > 100 { k - 100 } else { k };
                    let hide = if agg { opt % 2 == 1 } else { k > 100 };
                    let (no_errors, nested) = (agg && matches!(opt, 2 | 3 | 6 | 7), !agg || opt < 4);
                    let from = if agg { 2 } else { 1 };
                    let extra = agg && (14..=19).contains(&kind);
                    let ranges = args.get(from..if extra { from + 1 } else { args.len() }).ok_or_else(|| err("#ARGS!"))?.to_vec();
                    let mut vals = Vec::new();
                    for a in &ranges {
                        let Val::Area(z) = a else { vals.extend(self.cells_of(a)); continue };
                        let (rows, cols) = self.dims(a);
                        for r in 0..rows as u32 {
                            if self.filtered.contains(&(z.sheet, z.r1 + r)) || (hide && self.hidden.contains(&(z.sheet, z.r1 + r))) { continue; }
                            for c in 0..cols as u32 {
                                let id = (z.sheet, z.r1 + r, z.c1 + c);
                                if nested && self.is_subtotal(id) { continue; }
                                vals.push(self.eval_cell(id));
                            }
                        }
                    }
                    if no_errors { vals.retain(|v| !matches!(v, Val::Err(_))); }
                    if kind == 3 { return Ok(Val::Num(vals.iter().filter(|v| !matches!(v, Val::Empty)).count() as f64)); }
                    let list = [Arr::val(vals.len(), 1, vals)];
                    if kind == 2 { return self.special("COUNT", &list).unwrap_or_else(|| Err(num_err())); }
                    if extra {
                        let what = ["LARGE", "SMALL", "PERCENTILE.INC", "QUARTILE.INC", "PERCENTILE.EXC", "QUARTILE.EXC"][kind as usize - 14];
                        let k = self.one(args, 3)?;
                        return self.special(what, &[list[0].clone(), k]).unwrap_or_else(|| Err(num_err()));
                    }
                    let what = match kind { 1 => "AVERAGE", 4 => "MAX", 5 => "MIN", 6 => "PRODUCT", 7 => "STDEV", 8 => "STDEVP", 9 => "SUM", 10 => "VAR", 11 => "VARP", 12 if agg => "MEDIAN", 13 if agg => "MODE", _ => return Err(err(ERR_VALUE)) };
                    let v = self.nums(&list)?.0;
                    Val::Num(stat(what, v)?)
                }
                // Logic
                "IF" => {
                    let cond = args.first().cloned().ok_or_else(|| err("#ARGS!"))?;
                    let cond = self.value(cond);
                    if let Val::Arr(_) = cond {
                        let mut all = vec![cond];
                        all.push(args.get(1).cloned().unwrap_or(Val::Bool(true)));
                        all.push(args.get(2).cloned().unwrap_or(Val::Bool(false)));
                        return Ok(self.broadcast(all, &|a| match a[0].truth() { Err(e) => e, Ok(true) => a[1].clone(), Ok(false) => a[2].clone() }));
                    }
                    let i = if cond.truth()? { 1 } else { 2 };
                    match args.get(i) { Some(Val::Empty) => Val::Num(0.0), Some(v) => v.clone(), None => Val::Bool(i == 1) }
                }
                "IFS" => {
                    for p in args.chunks(2) { if self.one(p, 0)?.truth()? { return p.get(1).cloned().ok_or_else(|| err("#ARGS!")); } }
                    return Err(na());
                }
                "SWITCH" => {
                    let v = self.one(args, 0)?;
                    let rest = &args[1..];
                    for p in rest.chunks(2) {
                        if p.len() == 1 { return Ok(p[0].clone()); }
                        let w = self.one(p, 0)?;
                        if compare(&v, &w) == Ordering::Equal { return Ok(p[1].clone()); }
                    }
                    return Err(na());
                }
                "IFERROR" | "IFNA" => {
                    let v = args.first().cloned().ok_or_else(|| err("#ARGS!"))?;
                    let other = args.get(1).cloned().unwrap_or(Val::Empty);
                    let bad = move |v: &Val| matches!(v, Val::Err(e) if name == "IFERROR" || e == "#N/A");
                    match self.value(v) {
                        v @ Val::Arr(_) => self.broadcast(vec![v, other], &|a| if bad(&a[0]) { a[1].clone() } else { a[0].clone() }),
                        v => if bad(&v) { if matches!(other, Val::Empty) { Val::Num(0.0) } else { other } } else { v },
                    }
                }
                "AND" | "OR" | "XOR" => {
                    let mut v = Vec::new();
                    for a in args {
                        match a {
                            Val::Area(_) | Val::Arr(_) => for x in self.cells_of(a) { match x { Val::Err(_) => return Err(x), Val::Num(_) | Val::Date(_) | Val::Bool(_) => v.push(x.truth()?), _ => {} } },
                            Val::Empty => v.push(false),
                            x => v.push(x.truth()?),
                        }
                    }
                    if v.is_empty() { return Err(err(ERR_VALUE)); }
                    Val::Bool(match name { "AND" => v.iter().all(|x| *x), "OR" => v.iter().any(|x| *x), _ => v.iter().filter(|x| **x).count() % 2 == 1 })
                }
                "TRUE" => Val::Bool(true),
                "FALSE" => Val::Bool(false),
                "NA" => return Err(na()),
                "PI" => Val::Num(std::f64::consts::PI),
                "RAND" => Val::Num(rand::random::<f64>()),
                "TODAY" => Val::Date(serial_of(chrono::Local::now().date_naive())),
                "NOW" => {
                    let now = chrono::Local::now().naive_local();
                    let sec = (now - now.date().and_time(chrono::NaiveTime::MIN)).num_seconds() as f64;
                    Val::Date(serial_of(now.date()) + sec / 86_400.0)
                }
                // Text over ranges
                "CONCAT" | "CONCATENATE" | "TEXTJOIN" => {
                    let join = name == "TEXTJOIN";
                    let (sep, skip) = if join { (self.one(args, 0)?.to_display(), self.one(args, 1)?.truth()?) } else { (String::new(), false) };
                    let mut out: Vec<String> = Vec::new();
                    for a in args.get(if join { 2 } else { 0 }..).unwrap_or(&[]) {
                        for v in self.cells_of(a) {
                            if let Val::Err(_) = v { return Err(v); }
                            let t = v.to_display();
                            if !(skip && t.is_empty()) { out.push(t); }
                        }
                    }
                    let t = out.join(&sep);
                    if t.encode_utf16().count() > 32_767 { return Err(err(ERR_VALUE)); }
                    Val::Str(t)
                }
                // Lookup
                "VLOOKUP" => return self.lookup(args, true),
                "HLOOKUP" => return self.lookup(args, false),
                "LOOKUP" => {
                    let wanted = self.one(args, 0)?;
                    let list = args.get(1).cloned().ok_or_else(|| err("#ARGS!"))?;
                    let (r, c) = self.full_dims(&list);
                    let vertical = r >= c;
                    let line = self.line(&list, 0, vertical);
                    let i = position(&line, &wanted, Look::SortedBelow, false).ok_or_else(na)?;
                    match args.get(2) {
                        Some(res) => { let v = self.full_dims(res).0 > 1; if v { self.at(res, i, 0) } else { self.at(res, 0, i) } }
                        None => if vertical { self.at(&list, i, c - 1) } else { self.at(&list, r - 1, i) },
                    }
                }
                "MATCH" | "XMATCH" => {
                    let list = args.get(1).cloned().ok_or_else(|| err("#ARGS!"))?;
                    let (r, c) = self.full_dims(&list);
                    if r > 1 && c > 1 { return Err(na()); }
                    let line = self.line(&list, 0, c == 1);
                    let how = self.num_or(args, 2, if name == "MATCH" { 1.0 } else { 0.0 })?;
                    let back = name == "XMATCH" && self.num_or(args, 3, 1.0)? < 0.0;
                    let how = if name == "MATCH" { if how > 0.0 { Look::SortedBelow } else if how < 0.0 { Look::SortedAbove } else { Look::Wild } } else { xmode(how)? };
                    let wanted = args[0].clone();
                    match self.value(wanted) {
                        e @ Val::Err(_) => return Err(e),
                        v @ Val::Arr(_) => self.broadcast(vec![v], &|a| position(&line, &a[0], how, back).map(|i| Val::Num(i as f64 + 1.0)).unwrap_or_else(na)),
                        v => Val::Num(position(&line, &v, how, back).ok_or_else(na)? as f64 + 1.0),
                    }
                }
                "XLOOKUP" => {
                    if args.len() < 3 { return Err(err("#ARGS!")); }
                    let (list, res) = (args[1].clone(), args[2].clone());
                    let (r, c) = self.full_dims(&list);
                    let vertical = c == 1;
                    let (rr, rc) = self.full_dims(&res);
                    if (r > 1 && c > 1) || (if vertical { rr != r } else { rc != c }) { return Err(err(ERR_VALUE)); }
                    let line = self.line(&list, 0, vertical);
                    let how = { let m = self.num_or(args, 4, 0.0)?; xmode(m)? };
                    let back = self.num_or(args, 5, 1.0)? < 0.0;
                    let other = args.get(3).cloned().filter(|v| !matches!(v, Val::Empty));
                    let wanted = self.value(args[0].clone());
                    if let Val::Arr(_) = wanted {
                        // One result for each searched value.
                        let results = self.line(&res, 0, vertical);
                        let other = other.map(|o| self.value(o)).unwrap_or_else(na);
                        return Ok(self.broadcast(vec![wanted, other], &|a| position(&line, &a[0], how, back).map(|i| results.get(i).cloned().unwrap_or(Val::Empty)).unwrap_or_else(|| a[1].clone())));
                    }
                    if let Val::Err(_) = wanted { return Err(wanted); }
                    match position(&line, &wanted, how, back) {
                        Some(i) => if vertical { self.slice(&res, i, 0, 1, rc) } else { self.slice(&res, 0, i, rr, 1) },
                        None => return other.ok_or_else(na),
                    }
                }
                "INDEX" => {
                    let v = args.first().cloned().ok_or_else(|| err("#ARGS!"))?;
                    if let Val::Err(_) = v { return Err(v); }
                    let (rows, cols) = self.full_dims(&v);
                    let (mut r, mut c) = (self.num_or(args, 1, 0.0)?.trunc(), self.num_or(args, 2, if args.len() > 2 { 0.0 } else { -1.0 })?.trunc());
                    if c == -1.0 { if rows == 1 && cols > 1 { c = r; r = 1.0; } else { c = if cols == 1 { 1.0 } else { 0.0 }; } }
                    if r < 0.0 || c < 0.0 { return Err(err(ERR_VALUE)); }
                    let (r, c) = (r as usize, c as usize);
                    if r > rows || c > cols { return Err(err("#REF!")); }
                    let (r0, h) = if r == 0 { (0, rows) } else { (r - 1, 1) };
                    let (c0, w) = if c == 0 { (0, cols) } else { (c - 1, 1) };
                    self.slice(&v, r0, c0, h, w)
                }
                "OFFSET" => {
                    let Some(Val::Area(z)) = args.first().cloned() else { return Err(err(ERR_VALUE)) };
                    let (r, c) = (z.r1 as f64 + self.one_num(args, 1)?.trunc(), z.c1 as f64 + self.one_num(args, 2)?.trunc());
                    let h = self.num_or(args, 3, (z.r2 - z.r1 + 1) as f64)?.trunc();
                    let w = self.num_or(args, 4, (z.c2 - z.c1 + 1) as f64)?.trunc();
                    if h == 0.0 || w == 0.0 { return Err(err("#REF!")); }
                    let (r, h) = if h < 0.0 { (r + h + 1.0, -h) } else { (r, h) };
                    let (c, w) = if w < 0.0 { (c + w + 1.0, -w) } else { (c, w) };
                    if r < 0.0 || c < 0.0 || r + h > 1_048_576.0 || c + w > 16_384.0 { return Err(err("#REF!")); }
                    Val::Area(Area { sheet: z.sheet, r1: r as u32, c1: c as u32, r2: (r + h) as u32 - 1, c2: (c + w) as u32 - 1 })
                }
                "INDIRECT" => { let t = self.one(args, 0)?.to_display(); self.reference(&t) }
                "CHOOSE" => { let i = self.one_num(args, 0)?.trunc(); if i < 1.0 { return Err(err(ERR_VALUE)); } args.get(i as usize).cloned().ok_or_else(|| err(ERR_VALUE))? }
                "ROW" | "COLUMN" => {
                    let row = name == "ROW";
                    match args.first() {
                        None => Val::Num(if row { self.cur.1 } else { self.cur.2 } as f64 + 1.0),
                        Some(Val::Area(z)) => {
                            let (x, y) = if row { (z.r1, z.r2) } else { (z.c1, z.c2) };
                            if x == y { return Ok(Val::Num(x as f64 + 1.0)); }
                            let v: Vec<Val> = (x..=y.min(x + 99_999)).map(|i| Val::Num(i as f64 + 1.0)).collect();
                            if row { Arr::val(v.len(), 1, v) } else { Arr::val(1, v.len(), v) }
                        }
                        _ => return Err(err(ERR_VALUE)),
                    }
                }
                "ROWS" | "COLUMNS" => { let d = self.full_dims(args.first().ok_or_else(|| err("#ARGS!"))?); Val::Num(if name == "ROWS" { d.0 } else { d.1 } as f64) }
                // Results that fill several cells
                "TRANSPOSE" => {
                    let g = self.grid(args.first().ok_or_else(|| err("#ARGS!"))?);
                    Arr::val(g.cols, g.rows, (0..g.cols).flat_map(|c| (0..g.rows).map(move |r| (r, c))).map(|(r, c)| blank_zero(&g.v[r * g.cols + c])).collect())
                }
                "SEQUENCE" => {
                    let (r, c) = (self.num_or(args, 0, 1.0)?.trunc(), self.num_or(args, 1, 1.0)?.trunc());
                    let (x, d) = (self.num_or(args, 2, 1.0)?, self.num_or(args, 3, 1.0)?);
                    if r < 1.0 || c < 1.0 { return Err(err("#CALC!")); }
                    if r * c > 1_000_000.0 { return Err(num_err()); }
                    Arr::val(r as usize, c as usize, (0..(r * c) as usize).map(|i| Val::Num(x + d * i as f64)).collect())
                }
                "FILTER" => {
                    if args.len() < 2 { return Err(err("#ARGS!")); }
                    let g = self.grid(&args[0]);
                    let keep = self.grid(&args[1]);
                    let by_col = keep.rows == 1 && keep.cols == g.cols && !(keep.cols == 1 && g.rows == 1);
                    if !by_col && !(keep.cols == 1 && keep.rows == g.rows) { return Err(err(ERR_VALUE)); }
                    let mut order = Vec::new();
                    for (i, k) in keep.v.iter().enumerate() { if k.truth()? { order.push(i); } }
                    if order.is_empty() { return match args.get(2) { Some(v) => Ok(v.clone()), None => Err(err("#CALC!")) }; }
                    let g = Val::Arr(g);
                    self.reorder(&g, &order, by_col)
                }
                "SORT" => {
                    let g = self.grid(args.first().ok_or_else(|| err("#ARGS!"))?);
                    let k = self.num_or(args, 1, 1.0)?.trunc();
                    let sign = self.num_or(args, 2, 1.0)?;
                    let by_col = match args.get(3) { None | Some(Val::Empty) => false, Some(_) => self.one(args, 3)?.truth()? };
                    if k < 1.0 || k as usize > if by_col { g.rows } else { g.cols } || sign.abs() != 1.0 { return Err(err(ERR_VALUE)); }
                    let key = |i: usize| if by_col { &g.v[(k as usize - 1) * g.cols + i] } else { &g.v[i * g.cols + k as usize - 1] };
                    let mut order: Vec<usize> = (0..if by_col { g.cols } else { g.rows }).collect();
                    order.sort_by(|a, b| sort_order(key(*a), key(*b), sign < 0.0));
                    let g = Val::Arr(g.clone());
                    self.reorder(&g, &order, by_col)
                }
                "SORTBY" => {
                    let g = self.grid(args.first().ok_or_else(|| err("#ARGS!"))?);
                    let mut keys = Vec::new();
                    let mut by_col = false;
                    for (i, p) in args[1..].chunks(2).enumerate() {
                        let k = self.grid(&p[0]);
                        if i == 0 { by_col = k.rows == 1 && k.cols > 1; }
                        if k.v.len() != if by_col { g.cols } else { g.rows } { return Err(err(ERR_VALUE)); }
                        keys.push((k, self.num_or(p, 1, 1.0)? < 0.0));
                    }
                    if keys.is_empty() { return Err(err("#ARGS!")); }
                    let mut order: Vec<usize> = (0..keys[0].0.v.len()).collect();
                    order.sort_by(|a, b| keys.iter().map(|(k, d)| sort_order(&k.v[*a], &k.v[*b], *d)).find(|o| *o != Ordering::Equal).unwrap_or(Ordering::Equal));
                    let g = Val::Arr(g);
                    self.reorder(&g, &order, by_col)
                }
                "UNIQUE" => {
                    let g = self.grid(args.first().ok_or_else(|| err("#ARGS!"))?);
                    let flag = |me: &mut Self, i: usize| match args.get(i) { None | Some(Val::Empty) => Ok(false), Some(_) => me.one(args, i).and_then(|v| v.truth()) };
                    let (by_col, once) = (flag(self, 1)?, flag(self, 2)?);
                    let count = if by_col { g.cols } else { g.rows };
                    let key = |i: usize| -> String {
                        let cells: Vec<&Val> = if by_col { (0..g.rows).map(|r| &g.v[r * g.cols + i]).collect() } else { g.v[i * g.cols..(i + 1) * g.cols].iter().collect() };
                        cells.iter().map(|v| format!("{}{}\u{1}", match v { Val::Str(_) => 's', Val::Bool(_) => 'b', _ => 'n' }, v.to_display().to_lowercase())).collect()
                    };
                    let mut seen: std::collections::HashMap<String, usize> = Default::default();
                    let keys: Vec<String> = (0..count).map(key).collect();
                    for k in &keys { *seen.entry(k.clone()).or_default() += 1; }
                    let mut done = std::collections::HashSet::new();
                    let order: Vec<usize> = (0..count).filter(|i| if once { seen[&keys[*i]] == 1 } else { done.insert(&keys[*i]) }).collect();
                    if order.is_empty() { return Err(err("#CALC!")); }
                    let g = Val::Arr(g.clone());
                    self.reorder(&g, &order, by_col)
                }
                // Dates with a list of holidays
                "NETWORKDAYS" | "WORKDAY" => {
                    let start = day_of(self.one_num(args, 0)?)?;
                    let k = self.one_num(args, 1)?;
                    let off: Vec<NaiveDate> = match args.get(2) { Some(v) => { let v = v.clone(); self.nums(&[v])?.0.into_iter().filter_map(|x| day_of(x).ok()).collect() } None => Vec::new() };
                    let works = |d: NaiveDate| working(d) && !off.contains(&d);
                    if name == "NETWORKDAYS" {
                        let end = day_of(k)?;
                        let (x, y, sign) = if start <= end { (start, end, 1.0) } else { (end, start, -1.0) };
                        return Ok(Val::Num(sign * x.iter_days().take_while(|d| *d <= y).filter(|d| works(*d)).count() as f64));
                    }
                    let mut left = k.trunc() as i64;
                    let step = left.signum();
                    let mut d = start;
                    if left.abs() > 3_000_000 { return Err(num_err()); }
                    while left != 0 { d = d.checked_add_signed(Duration::days(step)).ok_or_else(num_err)?; if works(d) { left -= step; } }
                    return date_val(Some(d));
                }
                // Finance over a series
                "NPV" => {
                    let r = self.one_num(args, 0)?;
                    let v = self.nums(args.get(1..).unwrap_or(&[]))?.0;
                    if r == -1.0 { return Err(err(ERR_DIV)); }
                    Val::Num(v.iter().enumerate().map(|(i, x)| x / growth(r, i as f64 + 1.0)).sum())
                }
                "IRR" | "MIRR" => {
                    let v = self.nums(&args[..args.len().min(1)])?.0;
                    if !v.iter().any(|x| *x > 0.0) || !v.iter().any(|x| *x < 0.0) { return Err(if name == "IRR" { num_err() } else { err(ERR_DIV) }); }
                    if name == "MIRR" {
                        let (f, r, k) = (self.one_num(args, 1)?, self.one_num(args, 2)?, v.len() as f64);
                        let sum = |rate: f64, up: bool| v.iter().enumerate().filter(|(_, x)| (**x > 0.0) == up).map(|(i, x)| x / growth(rate, i as f64)).sum::<f64>();
                        return Ok(Val::Num((-sum(r, true) * growth(r, k - 1.0) / sum(f, false)).powf(1.0 / (k - 1.0)) - 1.0));
                    }
                    let g = self.num_or(args, 1, 0.1)?;
                    Val::Num(solve_rate(|r| v.iter().enumerate().map(|(i, x)| x / growth(r, i as f64)).sum(), g).ok_or_else(num_err)?)
                }
                "XNPV" | "XIRR" => {
                    let from = (name == "XNPV") as usize;
                    let (v, d) = self.pairs(args, from)?;
                    let Some(d0) = d.first().copied() else { return Err(num_err()) };
                    if d.iter().any(|x| *x < d0) { return Err(num_err()); }
                    let f = |r: f64| v.iter().zip(&d).map(|(x, t)| x / growth(r, (t.floor() - d0.floor()) / 365.0)).sum::<f64>();
                    if from == 1 { let r = self.one_num(args, 0)?; if r <= -1.0 { return Err(num_err()); } return Ok(Val::Num(f(r))); }
                    if !v.iter().any(|x| *x > 0.0) || !v.iter().any(|x| *x < 0.0) { return Err(num_err()); }
                    let g = self.num_or(args, 2, 0.1)?;
                    Val::Num(solve_rate(f, g).ok_or_else(num_err)?)
                }
                _ => return Err(err("\u{0}")),
            })
        })()).filter(|r| !matches!(r, Err(Val::Err(e)) if e == "\u{0}"))
    }

    pub fn call(&mut self, name: &str, args: Vec<Val>) -> Val {
        let Some(en) = canonical(name) else {
            self.unknown = true;
            return Val::Err(format!("#NAME?({})", normalize_fn_name(name)));
        };
        let r = match self.special(en, &args) {
            Some(r) => r,
            None => {
                let args: Vec<Val> = args.into_iter().map(|a| self.value(a)).collect();
                if args.iter().any(|a| matches!(a, Val::Arr(_))) {
                    Ok(self.broadcast(args, &|a| match scalar(en, a) { Some(Ok(v)) | Some(Err(v)) => finite(v), None => err(ERR_VALUE) }))
                } else {
                    match scalar(en, &args) { Some(r) => r, None => { self.unknown = true; Err(Val::Err(format!("#NAME?({en})"))) } }
                }
            }
        };
        finite(match r { Ok(v) | Err(v) => v })
    }
}

fn finite(v: Val) -> Val { match v { Val::Num(x) | Val::Date(x) if !x.is_finite() => num_err(), v => v } }
fn blank_zero(v: &Val) -> Val { if matches!(v, Val::Empty) { Val::Num(0.0) } else { v.clone() } }

fn xmode(m: f64) -> Result<Look, Val> {
    Ok(match m as i64 { 0 => Look::Exact, -1 => Look::Below, 1 => Look::Above, 2 => Look::Wild, _ => return Err(err(ERR_VALUE)) })
}

/// Order of a sort: numbers, texts, logical values, errors; empty cells last.
fn sort_order(a: &Val, b: &Val, down: bool) -> Ordering {
    let rank = |v: &Val| match v { Val::Empty => 2, Val::Err(_) => 1, _ => 0 };
    match (rank(a), rank(b)) {
        (0, 0) => { let o = compare(a, b); if down { o.reverse() } else { o } }
        (x, y) => x.cmp(&y),
    }
}

/// Kept here for the users of `Rc` arrays.
impl Arr {
    pub fn val(rows: usize, cols: usize, v: Vec<Val>) -> Val { Val::Arr(Rc::new(Arr { rows, cols, v })) }
}

#[cfg(test)]
mod tests {
    use crate::calc_engine::{evaluate_sheet_rust, CalcRequest};

    fn run(cells: &[(&str, &str)]) -> crate::calc_engine::CalcResponse {
        evaluate_sheet_rust(CalcRequest { cells: cells.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect() })
    }

    /// Values given by Excel or its documentation.
    #[test]
    fn calc_known_excel_values() {
        let data = [("A1", "-70000"), ("A2", "12000"), ("A3", "15000"), ("A4", "18000"), ("A5", "21000"), ("A6", "26000"), ("B1", "1"), ("B2", "3"), ("B3", "2"), ("B4", "4")];
        for (f, want) in [
            ("=VPM(0,08/12;10;10000)", -1037.0320893591606), ("=PMT(0,08/12;10;10000)", -1037.0320893591606),
            ("=VAN(0,1;-10000;3000;4200;6800)", 1188.4434123352207), ("=TRI(A1:A5)", -0.021244848272999), ("=TRI(A1:A6)", 0.086630948036531),
            ("=VA(0,08/12;240;500)", -59777.14585118777), ("=VC(0,06/12;10;-200;-500;1)", 2581.40337406012), ("=TAUX(48;-200;8000)", 0.00770147248820165),
            ("=NPM(0,01;-100;1000)", 10.588644459423), ("=ECARTYPE(1345;1301;1368;1322;1310;1370;1318;1350;1303;1299)", 27.46391571984349),
            ("=CENTILE(B1:B4;0,3)", 1.9), ("=QUARTILE(B1:B4;1)", 1.75), ("=NO.SEMAINE.ISO(DATE(2012;3;9))", 10.0), ("=NB.JOURS.OUVRES(DATE(2012;10;1);DATE(2013;3;1))", 110.0),
            ("=FRACTION.ANNEE(DATE(2012;1;1);DATE(2012;7;30))", 0.580555555555556), ("=ARRONDI(-2,5;0)", -3.0), ("=MOD(-3;2)", 1.0), ("=ENT(-8,9)", -9.0),
            ("=SOMMEPROD((B1:B4>1)*B1:B4)", 9.0), ("=NB.SI.ENS(B1:B4;\">1\";B1:B4;\"<4\")", 2.0), ("=SOMME.SI.ENS(A1:A4;B1:B4;\">=3\")", 30000.0), ("=MOYENNE.SI.ENS(A1:A4;B1:B4;\"<3\")", -27500.0),
            ("=EQUIV(3;B1:B4;0)", 2.0), ("=INDEX(A1:B4;3;1)", 15000.0), ("=RECHERCHEX(2;B1:B4;A1:A4)", 15000.0), ("=XLOOKUP(9;B1:B4;A1:A4;-1)", -1.0),
            ("=RANG(3;B1:B4)", 2.0), ("=GRANDE.VALEUR(B1:B4;2)", 3.0), ("=SOUS.TOTAL(9;B1:B4)", 10.0), ("=SOMME(FILTRE(B1:B4;B1:B4>2))", 7.0), ("=DATEDIF(DATE(2001;6;1);DATE(2002;8;15);\"d\")", 440.0),
        ] {
            let mut c = data.to_vec();
            c.push(("Z9", f));
            let r = run(&c);
            let got = r.numeric.get("Z9").copied();
            assert!(got.is_some_and(|g| (g - want).abs() <= 1e-9 * want.abs().max(1.0)), "{f}: {got:?} {:?}, expected {want}", r.values.get("Z9"));
        }
    }

    #[test]
    fn calc_texts_errors_and_spill() {
        let data = [("A1", "pomme"), ("A2", "Poire"), ("A3", "pomme"), ("B1", "10"), ("B2", "20"), ("B3", "30")];
        for (f, want) in [
            ("=RECHERCHEV(\"poire\";A1:B3;2;FAUX)", "20"), ("=RECHERCHEV(\"x\";A1:B3;2;FAUX)", "#N/A"), ("=RECHERCHEV(\"poire\";A1:B3;3;FAUX)", "#REF!"), ("=SIERREUR(1/0;\"non\")", "non"), ("=1/0", "#DIV/0!"),
            ("=SI.CONDITIONS(B1>10;\"a\";B1>5;\"b\")", "b"), ("=SI.MULTIPLE(2;1;\"x\";2;\"y\")", "y"), ("=GAUCHE(A1;2)&STXT(A1;3;2)", "pomm"), ("=SUBSTITUE(A1;\"m\";\"n\")", "ponne"),
            ("=TEXTE(0,285;\"0,0%\")", "28,5%"), ("=JOINDRE.TEXTE(\"-\";VRAI;A1:A3)", "pomme-Poire-pomme"), ("=RACINE(-1)", "#NOMBRE!"), ("=CNUM(\"abc\")", "#VALEUR!"), ("=FIN.MOIS(DATE(2011;1;1);1)", "28/02/2011"), ("=MAJUSCULE(A2)", "POIRE"),
        ] {
            let mut c = data.to_vec();
            c.push(("Z9", f));
            assert_eq!(run(&c).values["Z9"], want, "{f}");
        }
        let mut c = data.to_vec();
        c.extend([("D1", "=TRIER(UNIQUE(A1:A3))"), ("F1", "=UNIQUE(A1:A3)"), ("F2", "x")]);
        let r = run(&c);
        assert_eq!((r.values["D1"].as_str(), r.values["D2"].as_str(), r.values["F1"].as_str(), r.values["F2"].as_str()), ("Poire", "pomme", "#PROPAGATION!", "x"));
    }
}
