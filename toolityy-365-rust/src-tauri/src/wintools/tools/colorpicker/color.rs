//! Colour values and their written forms (from PowerToys ColorFormatHelper and ColorNameHelper).

pub type Rgb = (u8, u8, u8);

/// Name, format, shown by default.
pub const FORMATS: &[(&str, &str, bool)] = &[
    ("HEX", "%Rex%Grx%Blx", true),
    ("RGB", "rgb(%Re, %Gr, %Bl)", true),
    ("HSL", "hsl(%Hu, %Sl%, %Ll%)", true),
    ("HSV", "hsv(%Hu, %Sb%, %Va%)", false),
    ("CMYK", "cmyk(%Cy%, %Ma%, %Ye%, %Bk%)", false),
    ("HSB", "hsb(%Hu, %Sb%, %Br%)", false),
    ("HSI", "hsi(%Hu, %Si%, %In%)", false),
    ("HWB", "hwb(%Hu, %Wh%, %Bn%)", false),
    ("NCol", "%Hn, %Wh%, %Bn%", false),
    ("CIEXYZ", "XYZ(%Xv, %Yv, %Zv)", false),
    ("CIELAB", "CIELab(%Lc, %Ca, %Cb)", false),
    ("Oklab", "oklab(%Lo, %Oa, %Ob)", false),
    ("Oklch", "oklch(%Lo, %Oc, %Oh)", false),
    ("VEC4", "(%Reff, %Grff, %Blff, 1f)", false),
    ("Decimal", "%Dv", false),
    ("HEX Int", "0xFF%ReX%GrX%BlX", false),
];

fn unit(c: Rgb) -> (f64, f64, f64) {
    (c.0 as f64 / 255.0, c.1 as f64 / 255.0, c.2 as f64 / 255.0)
}

fn min_max(c: Rgb) -> (f64, f64) {
    (c.0.min(c.1).min(c.2) as f64 / 255.0, c.0.max(c.1).max(c.2) as f64 / 255.0)
}

/// 0 to 360.
pub fn hue(c: Rgb) -> f64 {
    let ((r, g, b), (min, max)) = (unit(c), min_max(c));
    if min == max {
        return 0.0;
    }
    let d = max - min;
    let h = 60.0 * (if r == max { (g - b) / d } else if g == max { 2.0 + (b - r) / d } else { 4.0 + (r - g) / d });
    if h < 0.0 { h + 360.0 } else { h }
}

/// Hue, saturation, value.
pub fn hsv(c: Rgb) -> (f64, f64, f64) {
    let (min, max) = min_max(c);
    (hue(c), if max == 0.0 { 0.0 } else { (max - min) / max }, max)
}

pub fn from_hsv(h: f64, s: f64, v: f64) -> Rgb {
    let (h, s, v) = (h.rem_euclid(360.0) / 60.0, s.clamp(0.0, 1.0), v.clamp(0.0, 1.0));
    let (i, f) = (h.floor(), h.fract());
    let (p, q, t) = (v * (1.0 - s), v * (1.0 - s * f), v * (1.0 - s * (1.0 - f)));
    let (r, g, b) = match i as i32 { 0 => (v, t, p), 1 => (q, v, p), 2 => (p, v, t), 3 => (p, q, v), 4 => (t, p, v), _ => (v, p, q) };
    let k = |x: f64| (x * 255.0).round() as u8;
    (k(r), k(g), k(b))
}

fn hsl(c: Rgb) -> (f64, f64, f64) {
    let (min, max) = min_max(c);
    let l = (max + min) / 2.0;
    let s = if l == 0.0 || min == max { 0.0 } else if l <= 0.5 { (max - min) / (max + min) } else { (max - min) / (2.0 - max - min) };
    (hue(c), s, l)
}

/// Saturation and intensity.
fn hsi(c: Rgb) -> (f64, f64) {
    let (r, g, b) = unit(c);
    let i = (r + g + b) / 3.0;
    if i == 0.0 { (0.0, 0.0) } else { (1.0 - min_max(c).0 / i, i) }
}

fn cmyk(c: Rgb) -> (f64, f64, f64, f64) {
    let ((r, g, b), k) = (unit(c), 1.0 - min_max(c).1);
    if k >= 1.0 {
        return (0.0, 0.0, 0.0, 1.0);
    }
    let f = |x: f64| (1.0 - x - k) / (1.0 - k);
    (f(r), f(g), f(b), k)
}

fn linear(c: Rgb) -> (f64, f64, f64) {
    let f = |x: f64| if x > 0.04045 { ((x + 0.055) / 1.055).powf(2.4) } else { x / 12.92 };
    let (r, g, b) = unit(c);
    (f(r), f(g), f(b))
}

fn xyz(c: Rgb) -> (f64, f64, f64) {
    let (r, g, b) = linear(c);
    (
        r * 0.41239079926595948 + g * 0.35758433938387796 + b * 0.18048078840183429,
        r * 0.21263900587151036 + g * 0.71516867876775593 + b * 0.07219231536073372,
        r * 0.01933081871559185 + g * 0.11919477979462599 + b * 0.95053215224966058,
    )
}

fn cielab(c: Rgb) -> (f64, f64, f64) {
    let (x, y, z) = xyz(c);
    let d: f64 = 6.0 / 29.0;
    let f = |t: f64| if t > d.powi(3) { t.cbrt() } else { t / (3.0 * d * d) + 16.0 / 116.0 };
    let (x, y, z) = (f(x / 0.9504559270516717), f(y), f(z / 1.0890577507598784));
    (116.0 * y - 16.0, 500.0 * (x - y), 200.0 * (y - z))
}

fn oklab(c: Rgb) -> (f64, f64, f64) {
    let (r, g, b) = linear(c);
    let l = (0.41222147079999993 * r + 0.5363325363 * g + 0.0514459929 * b).cbrt();
    let m = (0.2119034981999999 * r + 0.6806995450999999 * g + 0.1073969566 * b).cbrt();
    let s = (0.08830246189999998 * r + 0.2817188376 * g + 0.6299787005000002 * b).cbrt();
    (
        0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    )
}

/// Chroma and hue angle.
fn oklch(c: Rgb) -> (f64, f64) {
    let (_, a, b) = oklab(c);
    let ch = a.hypot(b);
    (ch, if round(ch, 3) == 0.0 { 0.0 } else { (b.atan2(a).to_degrees() + 360.0) % 360.0 })
}

/// Like .NET: a half goes to the even neighbour.
fn round(v: f64, digits: i32) -> f64 {
    let k = 10f64.powi(digits);
    (v * k).round_ties_even() / k + 0.0
}

fn num(v: f64, digits: i32) -> String {
    let r = round(v, digits);
    if r == 0.0 { "0".into() } else { r.to_string() }
}

fn natural(h: f64) -> String {
    let i = ((h / 60.0) as usize).min(5);
    format!("{}{}", ['R', 'Y', 'G', 'C', 'B', 'M'][i], num((h - 60.0 * i as f64) / 0.6, 0))
}

fn byte(v: u8, f: char) -> String {
    match f {
        'h' => format!("{:x}", v / 16),
        'H' => format!("{:X}", v / 16),
        'x' => format!("{v:02x}"),
        'X' => format!("{v:02X}"),
        'f' | 'F' => {
            let s = ((v as f64 / 255.0 * 100.0).round() / 100.0).to_string();
            if f == 'F' { s.strip_prefix('0').filter(|r| !r.is_empty()).map(str::to_string).unwrap_or(s) } else { s }
        }
        _ => v.to_string(),
    }
}

/// None: not a parameter.
fn param(c: Rgb, id: &str, f: Option<char>) -> Option<String> {
    let pct = |v: f64| num(v * 100.0, 0);
    let b = f.unwrap_or('b');
    let whole = |v: f64| num(v, if f == Some('i') { 0 } else { 2 });
    Some(match id {
        "Re" => byte(c.0, b),
        "Gr" => byte(c.1, b),
        "Bl" => byte(c.2, b),
        "Al" => byte(255, b),
        "Cy" => pct(cmyk(c).0),
        "Ma" => pct(cmyk(c).1),
        "Ye" => pct(cmyk(c).2),
        "Bk" => pct(cmyk(c).3),
        "Hu" => num(hue(c), 0),
        "Hn" => natural(hue(c)),
        "Sb" => pct(hsv(c).1),
        "Si" => pct(hsi(c).0),
        "Sl" => pct(hsl(c).1),
        "Va" | "Br" => pct(hsv(c).2),
        "In" => pct(hsi(c).1),
        "Ll" => pct(hsl(c).2),
        "Wh" => pct(min_max(c).0),
        "Bn" => pct(1.0 - min_max(c).1),
        "Lc" => whole(cielab(c).0),
        "Ca" => whole(cielab(c).1),
        "Cb" => whole(cielab(c).2),
        "Lo" => num(oklab(c).0, 2),
        "Oa" => num(oklab(c).1, 2),
        "Ob" => num(oklab(c).2, 2),
        "Oc" => num(oklch(c).0, 2),
        "Oh" => num(oklch(c).1, 2),
        "Xv" => num(xyz(c).0 * 100.0, 4),
        "Yv" => num(xyz(c).1 * 100.0, 4),
        "Zv" => num(xyz(c).2 * 100.0, 4),
        "Dr" => (c.0 as u32 * 65536 + c.1 as u32 * 256 + c.2 as u32).to_string(),
        "Dv" => (c.0 as u32 + c.1 as u32 * 256 + c.2 as u32 * 65536).to_string(),
        "Na" => name(c).to_string(),
        _ => return None,
    })
}

/// "%Re" is red, "%Rex" red in hexadecimal, "%Na" the name… Anything else stays as written.
pub fn write(c: Rgb, format: &str) -> String {
    let s: Vec<char> = format.chars().collect();
    let (mut out, mut i) = (String::new(), 0);
    while i < s.len() {
        if s[i] == '%' && i + 2 < s.len() {
            let id: String = s[i + 1..i + 3].iter().collect();
            let f = s.get(i + 3).copied().filter(|f| id != "Na" && "bhHxXfFpis".contains(*f));
            if let Some(t) = param(c, &id, f) {
                out += &t;
                i += if f.is_some() { 4 } else { 3 };
                continue;
            }
        }
        out.push(s[i]);
        i += 1;
    }
    out
}

const HUES: [[u16; 23]; 5] = [
    [8, 0, 0, 44, 0, 0, 0, 63, 0, 0, 122, 0, 134, 0, 0, 0, 0, 166, 176, 241, 0, 256, 0],
    [0, 10, 0, 32, 46, 0, 0, 0, 61, 0, 106, 0, 136, 144, 0, 0, 0, 158, 166, 241, 0, 0, 256],
    [0, 8, 0, 0, 39, 46, 0, 0, 0, 71, 120, 0, 131, 144, 0, 0, 163, 0, 177, 211, 249, 0, 256],
    [0, 11, 26, 0, 0, 38, 45, 0, 0, 56, 100, 121, 129, 0, 140, 0, 180, 0, 0, 224, 241, 0, 256],
    [0, 13, 27, 0, 0, 36, 45, 0, 0, 59, 118, 0, 127, 136, 142, 0, 185, 0, 0, 216, 239, 0, 256],
];
const DARK_BELOW: [u8; 23] = [130, 100, 115, 100, 100, 100, 110, 75, 100, 90, 100, 100, 100, 100, 80, 100, 100, 100, 100, 100, 100, 100, 100];
const LIGHT_ABOVE: [u8; 23] = [170, 170, 170, 155, 170, 170, 170, 170, 170, 115, 170, 170, 170, 170, 170, 170, 170, 170, 150, 150, 170, 140, 165];
const LIGHT: [&str; 23] = [
    "Corail", "Rose", "Orange clair", "Beige", "Beige", "Jaune clair", "Jaune clair", "Beige", "Vert clair", "Citron vert", "Vert clair", "Vert clair",
    "Bleu-vert", "Bleu ciel", "Turquoise clair", "Bleu pâle", "Bleu clair", "Bleu glacier", "Pervenche", "Lavande", "Rose", "Beige", "Rose",
];
const MID: [&str; 23] = [
    "Corail", "Rouge", "Orange", "Marron", "Beige", "Or", "Jaune", "Vert olive", "Vert olive", "Vert", "Vert", "Vert vif",
    "Sarcelle", "Bleu-vert", "Turquoise", "Bleu pâle", "Bleu", "Bleu-gris", "Indigo", "Violet", "Rose", "Marron", "Rouge",
];
const DARK: [&str; 23] = [
    "Marron", "Rouge foncé", "Marron", "Marron", "Marron", "Jaune foncé", "Jaune foncé", "Marron", "Vert foncé", "Vert foncé", "Vert foncé", "Vert foncé",
    "Sarcelle foncé", "Sarcelle foncé", "Sarcelle foncé", "Bleu foncé", "Bleu foncé", "Bleu-gris", "Indigo", "Violet foncé", "Prune", "Marron", "Rouge foncé",
];

pub fn name(c: Rgb) -> &'static str {
    let (h, s, l) = hsl(c);
    let (h, s, l) = (h / 360.0 * 255.0, s * 255.0, l * 255.0);
    if l > 240.0 {
        return "Blanc";
    }
    if l < 20.0 {
        return "Noir";
    }
    if s <= 20.0 {
        return if l > 170.0 { "Gris clair" } else if l > 100.0 { "Gris" } else { "Gris foncé" };
    }
    let row = &HUES[if s <= 75.0 { 0 } else if s <= 115.0 { 1 } else if s <= 150.0 { 2 } else if s <= 240.0 { 3 } else { 4 }];
    let i = row.iter().position(|m| h < *m as f64).unwrap_or(22);
    if l > LIGHT_ABOVE[i] as f64 { LIGHT[i] } else if l < DARK_BELOW[i] as f64 { DARK[i] } else { MID[i] }
}

/// Two lighter and two darker neighbours, as in the PowerToys editor.
pub fn variations(c: Rgb) -> [Rgb; 4] {
    let (h, s, v) = hsv(c);
    let up = if 1.0 - v < 0.15 { 1.0 } else { 0.0 };
    let down = if v - 0.3 < 0.0 { 1.0 } else { 0.0 };
    [
        from_hsv((h + up * 8.0).min(360.0), s, v + 0.3),
        from_hsv((h + up * 4.0).min(360.0), s, v + 0.15),
        from_hsv((h - down * 4.0).max(0.0), s, v - 0.2),
        from_hsv((h - down * 8.0).max(0.0), s, v - 0.3),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn std(c: Rgb, n: &str) -> String {
        write(c, FORMATS.iter().find(|f| f.0 == n).unwrap().1)
    }

    #[test]
    fn known_values() {
        let c = (255, 69, 0);
        for (n, v) in [
            ("HEX", "ff4500"), ("RGB", "rgb(255, 69, 0)"), ("HSL", "hsl(16, 100%, 50%)"), ("HSV", "hsv(16, 100%, 100%)"),
            ("CMYK", "cmyk(0%, 73%, 100%, 0%)"), ("HWB", "hwb(16, 0%, 0%)"), ("NCol", "R27, 0%, 0%"), ("VEC4", "(1f, 0.27f, 0f, 1f)"),
            ("Decimal", "17919"), ("HEX Int", "0xFFFF4500"), ("HSI", "hsi(16, 100%, 42%)"),
        ] {
            assert_eq!(std(c, n), v, "{n}");
        }
        assert_eq!(std((255, 255, 255), "CIEXYZ"), "XYZ(95.0456, 100, 108.9058)");
        assert_eq!(std((255, 0, 0), "CIELAB"), "CIELab(53.24, 80.09, 67.2)");
        assert_eq!(std((255, 0, 0), "Oklab"), "oklab(0.63, 0.22, 0.13)");
        assert_eq!(std((255, 0, 0), "Oklch"), "oklch(0.63, 0.26, 29.23)");
        assert_eq!(std((0, 0, 0), "CMYK"), "cmyk(0%, 0%, 0%, 100%)");
        assert_eq!(std((128, 128, 128), "Oklch"), "oklch(0.6, 0, 0)");
    }

    #[test]
    fn own_formats_and_odd_text() {
        let c = (18, 171, 0);
        assert_eq!(write(c, "#%ReX%GrX%BlX"), "#12AB00");
        assert_eq!(write(c, "%Reh%GrH %ReF"), "1A .07");
        assert_eq!(write(c, "100% %Zz % %R"), "100% %Zz % %R");
        assert_eq!(write(c, "%Re"), "18");
        assert_eq!(write((255, 0, 0), "%Na é%Lci"), "Rouge é53");
    }

    #[test]
    fn names_and_hsv_round_trip() {
        for (c, n) in [((255, 255, 255), "Blanc"), ((0, 0, 0), "Noir"), ((128, 128, 128), "Gris"), ((0, 0, 255), "Bleu"), ((255, 255, 0), "Jaune"), ((0, 60, 0), "Vert foncé")] {
            assert_eq!(name(c), n);
        }
        for c in [(1, 2, 3), (200, 100, 50), (0, 255, 128), (255, 0, 254)] {
            let (h, s, v) = hsv(c);
            assert_eq!(from_hsv(h, s, v), c);
        }
        assert_eq!(variations((100, 100, 100))[0], (177, 177, 177));
    }
}
