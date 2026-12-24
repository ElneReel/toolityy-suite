//! Calculator, units and number bases. French writing ("1,5") and English writing ("1.5") both work.

use super::fuzzy::fold;

/// Result of a calculation, or None when the text is not one.
pub fn eval(text: &str) -> Option<f64> {
    if text.len() > 500 { return None; }
    let mut p = P { c: tidy(text), i: 0, depth: 0, many: false };
    let v = p.sum()?;
    p.space();
    (p.i == p.c.len() && v.is_finite()).then_some(v)
}

/// True when there is something to compute, not only a number.
pub fn looks_like(text: &str) -> bool {
    let t = text.trim();
    let ops = t.char_indices().any(|(i, c)| "+*/^%!×÷()".contains(c) || i > 0 && matches!(c, '-' | '−'));
    t.len() < 500 && t.chars().any(|c| c.is_ascii_digit() || c == '(') && (ops || t.starts_with("0x") || t.starts_with("0b")) && t.chars().filter(|c| c.is_alphabetic()).count() <= t.len()
}

fn tidy(t: &str) -> Vec<char> {
    let c: Vec<char> = fold(t).chars().map(|c| match c { '×' | '·' => '*', '÷' => '/', '−' | '–' => '-', '\u{202f}' => ' ', c => c }).collect();
    // "1 000 000" is one number.
    let mut out = vec![];
    for (i, x) in c.iter().enumerate() {
        let three = c[i + 1..].iter().take_while(|d| d.is_ascii_digit()).count() == 3;
        if !(*x == ' ' && three && i > 0 && c[i - 1].is_ascii_digit()) { out.push(*x); }
    }
    out
}

struct P { c: Vec<char>, i: usize, depth: u32, many: bool }

impl P {
    fn space(&mut self) { while self.c.get(self.i) == Some(&' ') { self.i += 1; } }

    fn eat(&mut self, x: char) -> bool {
        self.space();
        let ok = self.c.get(self.i) == Some(&x);
        if ok { self.i += 1; }
        ok
    }

    fn peek(&mut self) -> Option<char> { self.space(); self.c.get(self.i).copied() }

    fn sum(&mut self) -> Option<f64> {
        self.depth += 1;
        if self.depth > 100 { return None; }
        let mut v = self.product()?.0;
        loop {
            let sign = if self.eat('+') { 1.0 } else if self.eat('-') { -1.0 } else { break };
            let (r, percent) = self.product()?;
            // "200 + 10 %" adds ten percent of 200.
            v += sign * if percent { v * r } else { r };
        }
        self.depth -= 1;
        Some(v)
    }

    /// The value, and whether it is only a percentage.
    fn product(&mut self) -> Option<(f64, bool)> {
        let (mut v, mut percent) = self.unary()?;
        loop {
            let r = if self.peek() == Some('*') || self.peek() == Some('/') {
                let div = self.eat('/');
                if !div { self.eat('*'); }
                let r = self.unary()?.0;
                if div { v / r } else { v * r }
            } else if self.word("mod") || self.peek() == Some('%') && self.eat('%') {
                let r = self.unary()?.0;
                v % r
            } else if self.word("de") || self.word("of") || self.peek().map(|c| c == '(' || c.is_ascii_alphabetic()).unwrap_or(false) {
                v * self.unary()?.0
            } else {
                return Some((v, percent));
            };
            (v, percent) = (r, false);
        }
    }

    fn word(&mut self, w: &str) -> bool {
        self.space();
        let n = w.len();
        let ok = self.c[self.i..].iter().take(n).collect::<String>() == w && !self.c.get(self.i + n).map(|c| c.is_alphanumeric()).unwrap_or(false);
        if ok { self.i += n; }
        ok
    }

    fn unary(&mut self) -> Option<(f64, bool)> {
        self.depth += 1;
        if self.depth > 100 { return None; }
        let r = self.signed();
        self.depth -= 1;
        r
    }

    fn signed(&mut self) -> Option<(f64, bool)> {
        if self.eat('-') { return self.unary().map(|(v, p)| (-v, p)); }
        if self.eat('+') { return self.unary(); }
        let mut v = self.atom()?;
        loop {
            if self.eat('!') {
                if v < 0.0 || v.fract() != 0.0 || v > 170.0 { return None; }
                v = (1..=v as u32).map(f64::from).product();
            } else if self.eat('^') || self.power() {
                v = v.powf(self.unary()?.0);
            } else if self.peek() == Some('%') && !self.operand_after(self.i + 1) {
                self.i += 1;
                return Some((v / 100.0, true));
            } else {
                return Some((v, false));
            }
        }
    }

    fn power(&mut self) -> bool {
        self.space();
        let ok = self.c.get(self.i) == Some(&'*') && self.c.get(self.i + 1) == Some(&'*');
        if ok { self.i += 2; }
        ok
    }

    /// "7 % 3" is a remainder, "7 % de 3" and "7 %" are percentages.
    fn operand_after(&self, i: usize) -> bool {
        let rest: String = self.c[i..].iter().collect();
        let r = rest.trim_start();
        r.starts_with(|c: char| c.is_ascii_digit() || c == '(')
    }

    fn atom(&mut self) -> Option<f64> {
        let c = self.peek()?;
        if self.eat('(') {
            let many = std::mem::replace(&mut self.many, false);
            let v = self.sum()?;
            self.many = many;
            self.eat(')'); // the last one may be missing
            return Some(v);
        }
        if c.is_ascii_digit() || matches!(c, '.' | ',') { return self.number(); }
        if !c.is_ascii_alphabetic() && c != 'π' && c != '√' { return None; }
        if self.eat('π') { return Some(std::f64::consts::PI); }
        if self.eat('√') { return self.unary().map(|v| v.0.sqrt()); }
        let s = self.i;
        while self.c.get(self.i).map(|c| c.is_ascii_alphanumeric()).unwrap_or(false) { self.i += 1; }
        let name: String = self.c[s..self.i].iter().collect();
        match name.as_str() { "pi" => return Some(std::f64::consts::PI), "e" => return Some(std::f64::consts::E), "phi" => return Some(1.618033988749895), _ => {} }
        if !self.eat('(') { return None; }
        let several = matches!(name.as_str(), "max" | "min" | "pow" | "atan2" | "root" | "gcd" | "pgcd" | "lcm" | "ppcm" | "logb");
        let many = std::mem::replace(&mut self.many, several);
        let mut a = vec![];
        if !self.eat(')') {
            loop {
                a.push(self.sum()?);
                if self.eat(';') || self.eat(',') { continue; }
                self.eat(')');
                break;
            }
        }
        self.many = many;
        func(&name, &a)
    }

    fn number(&mut self) -> Option<f64> {
        let s = self.i;
        if self.c[s] == '0' {
            let base = match self.c.get(s + 1) { Some('x') => 16, Some('b') => 2, Some('o') => 8, _ => 0 };
            if base > 0 {
                self.i += 2;
                let from = self.i;
                while self.c.get(self.i).map(|c| c.is_digit(base) || *c == '_').unwrap_or(false) { self.i += 1; }
                let t: String = self.c[from..self.i].iter().filter(|c| **c != '_').collect();
                return u64::from_str_radix(&t, base).ok().map(|v| v as f64);
            }
        }
        let mut t = String::new();
        let mut dot = false;
        while let Some(c) = self.c.get(self.i) {
            let digit_next = self.c.get(self.i + 1).map(|d| d.is_ascii_digit()).unwrap_or(false);
            match c {
                '0'..='9' => t.push(*c),
                '.' if !dot => { dot = true; t.push('.'); }
                ',' if !dot && !self.many && digit_next => { dot = true; t.push('.'); }
                'e' if !t.is_empty() && (digit_next || matches!(self.c.get(self.i + 1), Some('-' | '+')) && self.c.get(self.i + 2).map(|d| d.is_ascii_digit()).unwrap_or(false)) => { t.push('e'); self.i += 1; t.push(self.c[self.i]); dot = true; }
                _ => break,
            }
            self.i += 1;
        }
        t.parse().ok()
    }
}

fn gcd(mut a: f64, mut b: f64) -> f64 {
    while b != 0.0 && !b.is_nan() { (a, b) = (b, a % b); }
    if b.is_nan() { b } else { a.abs() }
}

fn func(n: &str, a: &[f64]) -> Option<f64> {
    if a.is_empty() { return None; }
    if a.len() > 1 {
        return Some(match n {
            "max" => a.iter().copied().fold(f64::MIN, f64::max),
            "min" => a.iter().copied().fold(f64::MAX, f64::min),
            "gcd" | "pgcd" => a.iter().copied().reduce(gcd)?,
            "lcm" | "ppcm" => a.iter().copied().reduce(|x, y| x * y / gcd(x, y))?,
            _ if a.len() > 2 => return None,
            "pow" => a[0].powf(a[1]), "atan2" => a[0].atan2(a[1]), "root" => a[0].powf(1.0 / a[1]), "logb" => a[0].log(a[1]),
            _ => return None,
        });
    }
    let x = a[0];
    Some(match n {
        "sqrt" | "racine" => x.sqrt(), "cbrt" => x.cbrt(), "abs" => x.abs(), "round" | "arrondi" => x.round(), "floor" => x.floor(), "ceil" => x.ceil(), "trunc" | "int" => x.trunc(), "sign" => if x == 0.0 { 0.0 } else { x.signum() },
        "sin" => x.sin(), "cos" => x.cos(), "tan" => x.tan(), "cot" => 1.0 / x.tan(), "sec" => 1.0 / x.cos(), "csc" => 1.0 / x.sin(),
        "asin" | "arcsin" => x.asin(), "acos" | "arccos" => x.acos(), "atan" | "arctan" => x.atan(), "sinh" => x.sinh(), "cosh" => x.cosh(), "tanh" => x.tanh(), "asinh" => x.asinh(), "acosh" => x.acosh(), "atanh" => x.atanh(),
        // Degrees to radians and back.
        "rad" => x.to_radians(), "deg" => x.to_degrees(),
        "exp" => x.exp(), "ln" => x.ln(), "log" | "log10" => x.log10(), "log2" => x.log2(),
        "fact" | "factorial" => if x >= 0.0 && x.fract() == 0.0 && x <= 170.0 { (1..=x as u32).map(f64::from).product() } else { return None },
        "max" | "min" | "gcd" | "pgcd" | "lcm" | "ppcm" => x,
        _ => return None,
    })
}

/// Fifteen digits are exact: rounding there hides 0.30000000000000004.
pub fn show(v: f64, comma: bool, group: bool) -> String {
    if v == 0.0 { return "0".into(); }
    let v: f64 = format!("{v:.14e}").parse().unwrap_or(v);
    let s = if v.abs() >= 1e15 || v.abs() < 1e-9 { format!("{v:e}") } else { format!("{v}") };
    let (int, dec) = s.split_once('.').map(|(a, b)| (a.to_string(), Some(b.to_string()))).unwrap_or((s.clone(), None));
    let int = if group && !s.contains('e') {
        let (sign, d) = int.strip_prefix('-').map(|d| ("-", d)).unwrap_or(("", &int));
        let mut o = String::new();
        for (i, c) in d.chars().enumerate() {
            if i > 0 && (d.len() - i) % 3 == 0 { o.push('\u{202f}'); }
            o.push(c);
        }
        format!("{sign}{o}")
    } else { int };
    match dec { Some(d) => format!("{int}{}{d}", if comma { ',' } else { '.' }), None => int }
}

pub fn in_base(v: f64, base: u32) -> Option<String> {
    if v.fract() != 0.0 || v.abs() > 9.0e15 { return None; }
    let (n, sign) = (v.abs() as u64, if v < 0.0 { "-" } else { "" });
    Some(match base { 16 => format!("{sign}0x{n:X}"), 8 => format!("{sign}0o{n:o}"), 2 => format!("{sign}0b{n:b}"), _ => format!("{sign}{n}") })
}

type Unit = (&'static str, &'static str, f64);
/// Names (the first one is shown), kind, value in the base unit of the kind.
const UNITS: &[Unit] = &[
    ("m|metre|metres|meter|meters", "l", 1.0), ("km|kilometre|kilometres|kilometer|kilometers", "l", 1e3), ("cm|centimetre|centimetres", "l", 0.01), ("mm|millimetre|millimetres", "l", 0.001), ("dm|decimetre", "l", 0.1), ("µm|um|micron|microns|micrometre", "l", 1e-6), ("nm|nanometre", "l", 1e-9),
    ("po|pouce|pouces|in|inch|inches|\"", "l", 0.0254), ("pi|pied|pieds|ft|foot|feet|'", "l", 0.3048), ("vg|verge|verges|yd|yard|yards", "l", 0.9144), ("mi|mille|milles|mile|miles", "l", 1609.344), ("NM|mille marin|milles marins|nautique|nmi", "l", 1852.0), ("al|annee-lumiere|annees-lumiere|ly", "l", 9.4607304725808e15), ("ua|au|unite astronomique", "l", 1.495978707e11),
    ("kg|kilo|kilos|kilogramme|kilogrammes|kilogram", "m", 1.0), ("g|gramme|grammes|gram|grams", "m", 1e-3), ("mg|milligramme|milligrammes", "m", 1e-6), ("µg|ug|microgramme", "m", 1e-9), ("t|tonne|tonnes", "m", 1e3), ("lb|lbs|livre|livres|pound|pounds", "m", 0.45359237), ("oz|once|onces|ounce|ounces", "m", 0.028349523125), ("st|stone", "m", 6.35029318), ("tc|tonne courte|short ton", "m", 907.18474),
    ("L|l|litre|litres|liter|liters", "v", 1.0), ("ml|millilitre|millilitres", "v", 1e-3), ("cl|centilitre|centilitres", "v", 1e-2), ("dl|decilitre", "v", 0.1), ("m³|m3|metre cube|metres cubes", "v", 1e3), ("cm³|cm3|cc", "v", 1e-3), ("gal|gallon|gallons|gallon us|gallons us", "v", 3.785411784), ("gal imp|gallon imperial|gallons imperiaux", "v", 4.54609),
    ("pt|pinte|pintes|pint|pints", "v", 0.473176473), ("tasse|tasses|cup|cups", "v", 0.2365882365), ("fl oz|once liquide|onces liquides|floz", "v", 0.0295735295625), ("c. à soupe|cuillere a soupe|cuilleres a soupe|tbsp|c. a soupe", "v", 0.01478676478125), ("c. à thé|cuillere a the|cuilleres a the|tsp|cuillere a cafe|c. a the", "v", 0.00492892159375),
    ("m²|m2|metre carre|metres carres", "a", 1.0), ("km²|km2", "a", 1e6), ("cm²|cm2", "a", 1e-4), ("ha|hectare|hectares", "a", 1e4), ("ac|acre|acres", "a", 4046.8564224), ("pi²|pi2|pied carre|pieds carres|ft2|sqft", "a", 0.09290304), ("po²|po2|pouce carre|pouces carres|in2", "a", 0.00064516), ("mi²|mi2", "a", 2589988.110336),
    ("s|sec|seconde|secondes|second|seconds", "t", 1.0), ("ms|milliseconde|millisecondes", "t", 1e-3), ("min|minute|minutes", "t", 60.0), ("h|heure|heures|hour|hours", "t", 3600.0), ("j|jour|jours|day|days", "t", 86400.0), ("sem|semaine|semaines|week|weeks", "t", 604800.0), ("mois|month|months", "t", 2629746.0), ("an|ans|annee|annees|year|years", "t", 31556952.0),
    ("km/h|kmh|kph", "s", 1.0 / 3.6), ("m/s|mps", "s", 1.0), ("mi/h|mph", "s", 0.44704), ("nd|noeud|noeuds|knot|knots|kt", "s", 1852.0 / 3600.0), ("pi/s|ft/s|fps", "s", 0.3048), ("mach", "s", 340.29),
    ("o|octet|octets|byte|bytes", "d", 1.0), ("bit|bits", "d", 0.125), ("ko|kb|kilooctet|kilooctets", "d", 1e3), ("Mo|mb|megaoctet|megaoctets", "d", 1e6), ("Go|gb|gigaoctet|gigaoctets", "d", 1e9), ("To|tb|teraoctet|teraoctets", "d", 1e12), ("Po|pb", "d", 1e15), ("Kio|kib", "d", 1024.0), ("Mio|mib", "d", 1048576.0), ("Gio|gib", "d", 1073741824.0), ("Tio|tib", "d", 1099511627776.0), ("Mbit|mbits|megabit|megabits", "d", 125e3), ("Gbit|gbits|gigabit|gigabits", "d", 125e6),
    ("J|joule|joules", "e", 1.0), ("kJ|kilojoule|kilojoules", "e", 1e3), ("cal|calorie", "e", 4.184), ("kcal|calories|kilocalorie|kilocalories", "e", 4184.0), ("Wh", "e", 3600.0), ("kWh|kilowattheure", "e", 3.6e6), ("BTU", "e", 1055.05585262), ("eV", "e", 1.602176634e-19),
    ("W|watt|watts", "p", 1.0), ("kW|kilowatt|kilowatts", "p", 1e3), ("MW|megawatt", "p", 1e6), ("ch|cheval|chevaux", "p", 735.49875), ("hp|horsepower", "p", 745.6998715822702),
    ("Pa|pascal|pascals", "r", 1.0), ("kPa", "r", 1e3), ("hPa", "r", 100.0), ("bar|bars", "r", 1e5), ("mbar", "r", 100.0), ("psi", "r", 6894.757293168), ("atm|atmosphere|atmospheres", "r", 101325.0), ("mmHg", "r", 133.322387415),
    ("°|degre|degres|deg|degree|degrees", "g", std::f64::consts::PI / 180.0), ("rad|radian|radians", "g", 1.0), ("grad|grades|gon", "g", std::f64::consts::PI / 200.0), ("tr|tour|tours|turn", "g", std::f64::consts::TAU),
    ("L/100 km|l/100km|l/100", "c", 1.0), ("mi/gal|mpg", "c", 235.214583), ("km/L|km/l|kml", "c", 100.0),
    ("°C|c|celsius|degre celsius|degres celsius", "°", 0.0), ("°F|f|fahrenheit", "°", 1.0), ("K|kelvin|kelvins", "°", 2.0),
];

/// "10 km en milles", "0xff en bin", "20 °C". One line per answer: value, unit.
pub fn convert(q: &str) -> Vec<(f64, String)> {
    let f = q.trim();
    let (left, to) = [" en ", " in ", " to ", " vers ", "->", "→", "="].iter().filter_map(|s| fold(f).find(s).map(|_| s)).find_map(|s| {
        let low = f.to_lowercase();
        low.len().eq(&f.len()).then(|| low.rfind(s)).flatten().map(|i| (f[..i].trim(), f[i + s.len()..].trim()))
    }).unwrap_or((f, ""));
    let base = match fold(to).as_str() { "hex" | "hexa" | "hexadecimal" => 16, "bin" | "binaire" | "binary" => 2, "oct" | "octal" => 8, "dec" | "decimal" => 10, _ => 0 };
    if base > 0 {
        return eval(left).and_then(|v| in_base(v, base).map(|s| (v, s))).map(|(v, s)| (v, format!("={s}"))).into_iter().collect();
    }
    let cut = left.char_indices().map(|(i, _)| i).find(|i| find(&left[*i..]).is_some() && eval(&left[..*i]).is_some());
    let Some(cut) = cut else { return vec![] };
    let (Some(v), Some(from)) = (eval(&left[..cut]), find(&left[cut..])) else { return vec![] };
    let one = |t: &Unit| (change(v, from, t), t.0.split('|').next().unwrap_or("").to_string());
    if !to.is_empty() {
        return find(to).filter(|t| t.1 == from.1).map(|t| vec![one(t)]).unwrap_or_default();
    }
    // Everyday units when none is asked.
    let common = ["km", "m", "cm", "mi", "pi", "po", "kg", "g", "lb", "oz", "L", "ml", "gal", "tasse", "m²", "ha", "pi²", "ac", "s", "min", "h", "j", "km/h", "m/s", "mi/h", "nd", "Mo", "Go", "Mio", "Gio", "kJ", "kcal", "kWh", "kW", "ch", "hp", "bar", "kPa", "psi", "°", "rad", "L/100 km", "mi/gal", "°C", "°F", "K"];
    UNITS.iter().filter(|t| t.1 == from.1 && t.0 != from.0 && common.contains(&t.0.split('|').next().unwrap_or(""))).map(one).collect()
}

fn find(name: &str) -> Option<&'static Unit> {
    let n = name.trim();
    if n.is_empty() || n.len() > 30 { return None; }
    // Exact writing first: "Mo" is not "mo", "l" is a litre.
    UNITS.iter().find(|u| u.0.split('|').any(|x| x == n)).or_else(|| { let n = fold(n); UNITS.iter().find(|u| u.0.split('|').any(|x| fold(x) == n)) })
}

fn change(v: f64, a: &Unit, b: &Unit) -> f64 {
    match a.1 {
        "°" => {
            let c = match a.2 as u8 { 1 => (v - 32.0) / 1.8, 2 => v - 273.15, _ => v };
            match b.2 as u8 { 1 => c * 1.8 + 32.0, 2 => c + 273.15, _ => c }
        }
        // Litres per 100 km go the other way than the two others.
        "c" => {
            let l = if a.2 == 1.0 { v } else { a.2 / v };
            if b.2 == 1.0 { l } else { b.2 / l }
        }
        _ => v * a.2 / b.2,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn calculations() {
        let e = |s: &str| eval(s).map(|v| show(v, false, false)).unwrap_or("-".into());
        for (q, r) in [
            ("2+3*4", "14"), ("(2+3)*4", "20"), ("1,5+2", "3.5"), ("0.1+0.2", "0.3"), ("2^3^2", "512"), ("2**10", "1024"), ("-2^2", "-4"), ("5!", "120"), ("7%3", "1"), ("7 mod 4", "3"), ("200+10%", "220"), ("200-10 %", "180"), ("15% de 80", "12"), ("50%*4", "2"),
            ("1 000 000/2", "500000"), ("2pi", "6.28318530717959"), ("2(3+4)", "14"), ("sqrt(16)+√9", "7"), ("max(1;2,5)", "5"), ("max(1,5;2)", "5"), ("sin(rad(30))", "0.5"), ("0xFF+0b11", "258"), ("3×4÷2", "6"), ("log(1000)", "3"), ("1e3+1", "1001"), ("(1+2", "3"), ("pgcd(12;18)", "6"), ("racine(2)^2", "2"),
            ("1/0", "-"), ("2+", "-"), ("abc", "-"), ("2 3", "-"), ("171!", "-"), ("", "-"),
        ] { assert_eq!(e(q), r, "{q}"); }
        for bad in ["(".repeat(5000), "(".repeat(499), "-".repeat(490) + "1", "√".repeat(160) + "1", "2^".repeat(200) + "1", "pgcd(sqrt(-1);2)".into(), "pgcd(1/0;2)".into()] { assert!(eval(&bad).is_none(), "{bad}"); }
        assert!(looks_like("2+2") && looks_like("0xff") && !looks_like("2026") && !looks_like("-5") && !looks_like("word"));
    }

    #[test]
    fn writing() {
        assert_eq!((show(1234567.5, true, true).as_str(), show(-1000.0, true, true).as_str(), show(1e20, true, true).as_str()), ("1\u{202f}234\u{202f}567,5", "-1\u{202f}000", "1e20"));
        assert_eq!(in_base(255.0, 16).unwrap() + &in_base(-5.0, 2).unwrap(), "0xFF-0b101");
        assert!(in_base(1.5, 2).is_none());
    }

    #[test]
    fn units() {
        let c = |q: &str| convert(q).first().map(|(v, u)| format!("{} {u}", show(*v, true, false))).unwrap_or("-".into());
        for (q, r) in [
            ("10 km en miles", "6,21371192237334 mi"), ("5'  in cm", "152,4 cm"), ("100 °F en °C", "37,7777777777778 °C"), ("20c en f", "68 °F"), ("0 K en C", "-273,15 °C"), ("2+3 kg to g", "5000 g"), ("1 Go en Mo", "1000 Mo"), ("1 Gio -> Mio", "1024 Mio"),
            ("8 L/100 km en mpg", "29,401822875 mi/gal"), ("30 mpg en l/100km", "7,8404861 L/100 km"), ("90 min en h", "1,5 h"), ("1,5 tasse en ml", "354,88235475 ml"), ("6 pieds en m", "1,8288 m"), ("100 km/h en m/s", "27,7777777777778 m/s"),
            ("255 en hex", "255 =0xFF"), ("0b101 en dec", "5 =5"), ("10 km en kg", "-"), ("bonjour en anglais", "-"), ("km", "-"), ("12", "-"),
        ] { assert_eq!(c(q), r, "{q}"); }
        assert!(convert("10 km").len() >= 4 && convert("20 °C").len() == 2);
        let names: Vec<&str> = UNITS.iter().flat_map(|u| u.0.split('|')).collect();
        for (i, n) in names.iter().enumerate() { assert!(!names[..i].contains(n), "{n}"); }
    }
}