//! Text extractor: draw a box on the frozen screen, Windows reads the text, it goes to the clipboard.
//! Formatting rules come from PowerToys PowerOCR.Core.

use super::super::engine::Tool;
use super::super::overlay::color;
use super::super::screen::Shot;
use super::super::session::{self, Drag, Scene, Screen, Slot};
use serde_json::{json, Value};
use std::sync::Mutex;
use windows::core::HSTRING;
use windows::Globalization::Language;
use windows::Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap};
use windows::Media::Ocr::OcrEngine;
use windows::Storage::Streams::DataWriter;
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Direct2D::Common::D2D_RECT_F;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::*;

const ID: &str = "textextract";
static SLOT: Slot = Mutex::new(None);
const NO_LANGUAGE: &str = "Windows n’a aucune langue de lecture. Ajoutez une langue dans Paramètres > Heure et langue > Langue, avec sa reconnaissance de texte.";

struct Extractor;

pub fn create(_: &Value) -> Option<Box<dyn Tool>> {
    Some(Box::new(Extractor))
}

impl Tool for Extractor {
    fn on_hotkey(&mut self, _: &str) {
        session::toggle(&SLOT, run);
    }
    fn on_opts(&mut self, _: &Value) -> bool {
        true // read again at each capture
    }
}

impl Drop for Extractor {
    fn drop(&mut self) {
        session::stop(&SLOT);
    }
}

pub fn call(_app: &tauri::AppHandle, method: &str, _: Value) -> Result<Value, String> {
    match method {
        "languages" => {
            let all = languages();
            Ok(json!({ "all": all.iter().map(|(t, n)| json!({ "tag": t, "name": n })).collect::<Vec<_>>(), "auto": auto_language(&all) }))
        }
        _ => Err("Action inconnue.".into()),
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Mode {
    Region,
    Line,
    Table,
}

impl Mode {
    fn of(v: &Value) -> Mode {
        match v["mode"].as_str() { Some("line") => Mode::Line, Some("table") => Mode::Table, _ => Mode::Region }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct Area {
    x: f64,
    y: f64,
    r: f64,
    b: f64,
}

impl Area {
    fn union(self, o: Area) -> Area {
        Area { x: self.x.min(o.x), y: self.y.min(o.y), r: self.r.max(o.r), b: self.b.max(o.b) }
    }
}

#[derive(Debug, Clone)]
struct Word {
    text: String,
    at: Area,
}

#[derive(Debug, Clone)]
struct Line {
    text: String,
    words: Vec<Word>,
    at: Area,
}

/// Languages Windows can read: tag and name.
fn languages() -> Vec<(String, String)> {
    let Ok(list) = OcrEngine::AvailableRecognizerLanguages() else { return Vec::new() };
    list.into_iter().filter_map(|l| {
        let name = l.NativeName().ok()?.to_string();
        let mut c = name.chars();
        let name = c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or(name.clone());
        Some((l.LanguageTag().ok()?.to_string(), name))
    }).collect()
}

/// The language of the Windows session when it can be read, else the first one.
fn auto_language(all: &[(String, String)]) -> Option<String> {
    let mine = OcrEngine::TryCreateFromUserProfileLanguages().and_then(|e| e.RecognizerLanguage()).and_then(|l| l.LanguageTag()).map(|t| t.to_string()).ok();
    mine.or_else(|| all.first().map(|l| l.0.clone()))
}

fn run() -> Result<(), String> {
    let opts = super::super::opts(ID);
    let langs = languages();
    let auto = auto_language(&langs).ok_or(NO_LANGUAGE)?;
    let want = opts["lang"].as_str().unwrap_or("").to_string();
    let lang = langs.iter().position(|l| l.0 == want).or_else(|| langs.iter().position(|l| l.0 == auto)).unwrap_or(0);
    let screens = Screen::grab(true)?;
    let n = screens.len();
    // The shot is cut out before the windows close.
    let s = session::play(Select { screens, langs, lang, mode: Mode::of(&opts), drag: None, bars: vec![Vec::new(); n], picked: None });
    let Some(s) = s else { return Ok(()) };
    let Some((shot, point)) = s.picked else { return Ok(()) };
    let tag = &s.langs[s.lang].0;
    let text = read(&shot, tag, s.mode, point)?;
    if text.trim().is_empty() {
        return Err("Aucun texte trouvé ici.".into());
    }
    session::copy_text(&text)?;
    let short: String = text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(80).collect();
    session::toast(&format!("Texte copié : {short}"));
    Ok(())
}

struct Select {
    screens: Vec<Screen>,
    langs: Vec<(String, String)>,
    lang: usize,
    mode: Mode,
    drag: Option<(usize, Drag)>,
    bars: Vec<Vec<D2D_RECT_F>>,
    /// The picture to read, and the clicked point when no box was drawn.
    picked: Option<(Shot, Option<(i32, i32)>)>,
}

impl Select {
    fn press(&mut self, button: usize) {
        match button {
            0 => self.lang = (self.lang + 1) % self.langs.len(),
            1 => self.mode = Mode::Region,
            2 => self.mode = if self.mode == Mode::Line { Mode::Region } else { Mode::Line },
            3 => self.mode = if self.mode == Mode::Table { Mode::Region } else { Mode::Table },
            _ => return session::quit(),
        }
        for i in 0..self.screens.len() {
            self.draw(i);
        }
    }
}

impl Scene for Select {
    fn screens(&self) -> &[Screen] {
        &self.screens
    }

    fn take_screens(&mut self) -> Vec<Screen> {
        std::mem::take(&mut self.screens)
    }

    fn draw(&mut self, i: usize) {
        let s = &self.screens[i];
        let sel = self.drag.filter(|d| d.0 == i).map(|d| d.1.area(s.mon.w, s.mon.h));
        let lang = format!("Langue : {}", self.langs[self.lang].1);
        let items = [(lang.as_str(), false), ("Texte", self.mode == Mode::Region), ("Une ligne", self.mode == Mode::Line), ("Tableau", self.mode == Mode::Table), ("Fermer", false)];
        let mut hits = Vec::new();
        s.draw(|c| {
            session::veil(c, s.mon.w, s.mon.h, sel, color(0.23, 0.51, 0.96, 1.0))?;
            if self.drag.is_none() {
                hits = session::bar(c, &s.mon, &items)?;
            }
            Ok(())
        });
        self.bars[i] = hits;
    }

    fn on(&mut self, i: usize, msg: u32, wp: WPARAM, lp: LPARAM) -> Option<LRESULT> {
        let p = session::mouse(lp);
        match msg {
            WM_LBUTTONDOWN => {
                if let Some(b) = session::hit(&self.bars[i], p) {
                    self.press(b);
                } else {
                    unsafe { SetCapture(self.screens[i].win.hwnd); }
                    self.drag = Some((i, Drag::new(p)));
                    self.draw(i);
                }
            }
            WM_MOUSEMOVE => {
                if let Some((n, d)) = self.drag.as_mut().filter(|d| d.0 == i) {
                    d.drag(p, wp.0 & 4 != 0); // MK_SHIFT
                    let n = *n;
                    self.draw(n);
                }
            }
            WM_LBUTTONUP => {
                let (n, d) = self.drag.take()?;
                unsafe { let _ = ReleaseCapture(); }
                let s = &self.screens[n];
                let (x, y, w, h) = d.area(s.mon.w, s.mon.h);
                self.picked = if w > 3 && h > 3 {
                    session::crop(&s.shot, x, y, w, h).map(|c| (c, None))
                } else {
                    // A click reads the word under the pointer, from its surroundings.
                    let k = s.mon.scale;
                    let (hw, hh) = ((600.0 * k) as i32, (200.0 * k) as i32);
                    let (l, t) = ((x - hw).max(0), (y - hh).max(0));
                    let (r, b) = ((x + hw).min(s.shot.w), (y + hh).min(s.shot.h));
                    session::crop(&s.shot, l, t, r - l, b - t).map(|c| (c, Some((x - l, y - t))))
                };
                session::quit();
            }
            WM_KEYDOWN => match wp.0 as u8 {
                b'L' => self.press(0),
                b'S' => self.press(2),
                b'T' => self.press(3),
                _ => return None,
            },
            WM_SETCURSOR => return session::set_cursor(Some(IDC_CROSS)),
            _ => return None,
        }
        Some(LRESULT(0))
    }
}

/// Reads a picture. `point`: only the word at this place.
fn read(shot: &Shot, tag: &str, mode: Mode, point: Option<(i32, i32)>) -> Result<String, String> {
    let max = OcrEngine::MaxImageDimension().unwrap_or(2600) as i32;
    let scale = scale_for(shot.w, shot.h, max, point.is_some());
    let (ready, ox, oy) = prepare(shot, scale);
    let lines = recognize(&ready, tag).map_err(|e| format!("La lecture du texte a échoué : {}", e.message()))?;
    if let Some((x, y)) = point {
        let (x, y) = ((x as f64 + 0.5) * scale + ox, (y as f64 + 0.5) * scale + oy);
        return Ok(lines.iter().flat_map(|l| &l.words).find(|w| x >= w.at.x && x <= w.at.r && y >= w.at.y && y <= w.at.b).map(|w| w.text.clone()).unwrap_or_default());
    }
    Ok(match mode {
        Mode::Region => document(&lines, tag),
        Mode::Line => single_line(&lines, tag),
        Mode::Table => table(&lines, tag),
    })
}

/// Small text reads better enlarged.
fn scale_for(w: i32, h: i32, max: i32, word: bool) -> f64 {
    let fits = |k: f64| (w as f64 * k) as i32 <= max && (h as f64 * k) as i32 <= max;
    if !word && fits(1.5) { 1.5 } else if fits(1.0) { 1.0 } else { (max as f64 / w as f64).min(max as f64 / h as f64) }
}

const MIN_SIDE: u32 = 64;
const PAD: u32 = 8;

/// Enlarged, and surrounded by its own background when it is tiny. Also gives the offset.
fn prepare(s: &Shot, scale: f64) -> (Shot, f64, f64) {
    let (w, h) = (((s.w as f64 * scale).round() as u32).max(1), ((s.h as f64 * scale).round() as u32).max(1));
    let img = image::RgbaImage::from_raw(s.w as u32, s.h as u32, s.bgra.clone()).expect("complete picture");
    let big = if (w, h) == img.dimensions() { img } else { image::imageops::resize(&img, w, h, image::imageops::FilterType::CatmullRom) };
    let side = |v: u32| if v < MIN_SIDE { (v + 2 * PAD).max(MIN_SIDE + 2 * PAD) } else { v };
    let (ow, oh) = (side(w), side(h));
    let (ox, oy) = (if w < MIN_SIDE { PAD } else { 0 }, if h < MIN_SIDE { PAD } else { 0 });
    let mut out = image::RgbaImage::from_pixel(ow, oh, *big.get_pixel(0, 0));
    image::imageops::replace(&mut out, &big, ox as i64, oy as i64);
    (Shot { w: ow as i32, h: oh as i32, bgra: out.into_raw() }, ox as f64, oy as f64)
}

fn recognize(s: &Shot, tag: &str) -> windows::core::Result<Vec<Line>> {
    let engine = OcrEngine::TryCreateFromLanguage(&Language::CreateLanguage(&HSTRING::from(tag))?)?;
    let w = DataWriter::new()?;
    w.WriteBytes(&s.bgra)?;
    let bmp = SoftwareBitmap::CreateCopyFromBuffer(&w.DetachBuffer()?, BitmapPixelFormat::Bgra8, s.w, s.h)?;
    let mut out = Vec::new();
    for l in engine.RecognizeAsync(&bmp)?.join()?.Lines()? {
        let mut words = Vec::new();
        for w in l.Words()? {
            let r = w.BoundingRect()?;
            words.push(Word { text: w.Text()?.to_string(), at: Area { x: r.X as f64, y: r.Y as f64, r: (r.X + r.Width) as f64, b: (r.Y + r.Height) as f64 } });
        }
        if let Some(at) = words.iter().map(|w| w.at).reduce(Area::union) {
            out.push(Line { text: l.Text()?.to_string(), words, at });
        }
    }
    Ok(out)
}

fn uses_spaces(tag: &str) -> bool {
    let t = tag.to_ascii_lowercase();
    !t.starts_with("zh") && !t.starts_with("ja")
}

fn right_to_left(tag: &str) -> bool {
    let t = tag.to_ascii_lowercase();
    ["ar", "he", "fa", "ur", "ps", "sd", "ug", "yi", "dv"].iter().any(|p| t == *p || t.starts_with(&format!("{p}-")))
}

fn document(lines: &[Line], tag: &str) -> String {
    let out: Vec<String> = lines.iter().map(|l| {
        let t = if uses_spaces(tag) { l.text.clone() } else { join_words(&l.words) };
        if right_to_left(tag) { t.split(' ').filter(|w| !w.is_empty()).rev().collect::<Vec<_>>().join(" ") } else { t }
    }).collect();
    out.join("\r\n").trim().to_string()
}

fn single_line(lines: &[Line], tag: &str) -> String {
    if uses_spaces(tag) {
        return document(lines, tag).split([' ', '\r', '\n']).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ");
    }
    join_words(&lines.iter().flat_map(|l| l.words.clone()).collect::<Vec<_>>()).trim().to_string()
}

/// Chinese and Japanese have no spaces, except around Latin words and numbers.
fn join_words(words: &[Word]) -> String {
    const OPEN: &str = "([{«“‘「『（［｛【〈《〔";
    const CLOSE: &str = ")]}»”’」』）］｝】〉》〕";
    const TIGHT: &str = "、。・！％，．：；？｡､･";
    const SUFFIX: &str = ",.:;!?%‥…";
    let spaced = |w: &str| w.chars().any(|c| c.is_uppercase() || c.is_lowercase() || c.is_ascii_digit() || ('０'..='９').contains(&c));
    let mut out = String::new();
    let mut before: Option<&str> = None;
    for w in words.iter().map(|w| w.text.as_str()).filter(|w| !w.is_empty()) {
        if let Some(b) = before {
            let (l, r) = (b.chars().next_back().unwrap(), w.chars().next().unwrap());
            let glued = OPEN.contains(l) || CLOSE.contains(r) || TIGHT.contains(l) || TIGHT.contains(r) || (SUFFIX.contains(r) && !w.chars().any(char::is_alphanumeric));
            if !glued && (spaced(b) || spaced(w)) {
                out.push(' ');
            }
        }
        out += w;
        before = Some(w);
    }
    out
}

/// Groups that do not overlap along one axis become rows or columns.
fn segments(items: &[(f64, f64)]) -> Vec<(f64, f64)> {
    let mut v: Vec<(f64, f64)> = items.iter().filter(|(a, b)| b > a).map(|&(a, b)| if b - a > 10.0 { (a + 3.0, b - 3.0) } else { (a, b) }).collect();
    v.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let mut out: Vec<(f64, f64)> = Vec::new();
    for (a, b) in v {
        match out.last_mut().filter(|l| a < l.1) {
            Some(l) => l.1 = l.1.max(b),
            None => out.push((a, b)),
        }
    }
    out
}

fn table(lines: &[Line], tag: &str) -> String {
    let rows = segments(&lines.iter().map(|l| (l.at.y, l.at.b)).collect::<Vec<_>>());
    let cols = segments(&lines.iter().map(|l| (l.at.x, l.at.r)).collect::<Vec<_>>());
    if rows.is_empty() || cols.is_empty() {
        return String::new();
    }
    let best = |s: &[(f64, f64)], a: f64, b: f64| {
        let common = |i: usize| s[i].1.min(b) - s[i].0.max(a);
        (0..s.len()).fold(0, |m, i| if common(i) > common(m) { i } else { m })
    };
    let mut cells = vec![vec![String::new(); cols.len()]; rows.len()];
    for l in lines {
        let c = &mut cells[best(&rows, l.at.y, l.at.b)][best(&cols, l.at.x, l.at.r)];
        if !c.is_empty() && uses_spaces(tag) {
            c.push(' ');
        }
        *c += &if uses_spaces(tag) { l.text.clone() } else { join_words(&l.words) };
    }
    cells.iter().map(|r| r.join("\t").trim_end_matches('\t').to_string()).collect::<Vec<_>>().join("\r\n")
}

#[cfg(test)]
mod tests {
    use super::super::super::overlay::{rect, Overlay};
    use super::super::super::session::tests::*;
    use super::*;

    fn line(text: &str, x: f64, y: f64, w: f64) -> Line {
        let at = Area { x, y, r: x + w, b: y + 20.0 };
        Line { text: text.into(), words: text.split(' ').map(|t| Word { text: t.into(), at }).collect(), at }
    }

    #[test]
    fn a_table_keeps_its_rows_and_columns() {
        let l = [line("Nom", 0.0, 0.0, 60.0), line("Prix", 100.0, 1.0, 50.0), line("Pain blanc", 0.0, 30.0, 80.0), line("Lait", 0.0, 60.0, 40.0), line("2,10", 102.0, 61.0, 40.0)];
        assert_eq!(table(&l, "fr-FR"), "Nom\tPrix\r\nPain blanc\r\nLait\t2,10");
        assert_eq!(table(&[], "fr-FR"), "");
    }

    #[test]
    fn lines_follow_the_language() {
        let l = [line("un  deux", 0.0, 0.0, 10.0), line("trois", 0.0, 30.0, 10.0)];
        assert_eq!(document(&l, "fr-FR"), "un  deux\r\ntrois");
        assert_eq!(single_line(&l, "fr-FR"), "un deux trois");
        assert_eq!(document(&[line("a b c", 0.0, 0.0, 9.0)], "ar-SA"), "c b a");
        assert_eq!(join_words(&line("今 日 は Windows 10 です 。", 0.0, 0.0, 9.0).words), "今日は Windows 10 です。");
        assert_eq!(join_words(&line("「 はい 」 と OK !", 0.0, 0.0, 9.0).words), "「はい」と OK!");
    }

    #[test]
    fn size_stays_under_the_windows_limit() {
        assert_eq!(scale_for(100, 100, 10_000, false), 1.5);
        assert_eq!(scale_for(100, 100, 10_000, true), 1.0);
        assert_eq!(scale_for(8000, 100, 10_000, false), 1.0);
        assert_eq!(scale_for(20_000, 100, 10_000, false), 0.5);
        let (p, ox, oy) = prepare(&blank(20, 100), 1.5);
        assert_eq!((p.w, p.h, ox, oy), (80, 150, 8.0, 0.0));
    }

    /// Real reading by Windows of a picture we draw. Passes without checking when Windows has no language.
    #[test]
    fn windows_reads_drawn_text() {
        let Some((tag, _)) = languages().into_iter().next() else { return eprintln!("no OCR language: not checked") };
        let o = Overlay::new(0, 0, 420, 120, false).unwrap();
        o.draw(|c| {
            c.fill(rect(0.0, 0.0, 420.0, 120.0), 0.0, color(1.0, 1.0, 1.0, 1.0))?;
            c.label("Toolityy 2026", rect(20.0, 10.0, 390.0, 45.0), 26.0, false, false, color(0.0, 0.0, 0.0, 1.0))?;
            c.label("HELLO WORLD", rect(20.0, 60.0, 390.0, 45.0), 26.0, false, false, color(0.0, 0.0, 0.0, 1.0))
        }).unwrap();
        let s = Shot { w: 420, h: 120, bgra: o.pixels() };
        let t = read(&s, &tag, Mode::Region, None).unwrap();
        assert!(t.contains("2026") && t.contains("HELLO WORLD") && t.contains("\r\n"), "{t:?}");
        assert!(read(&s, &tag, Mode::Line, None).unwrap().contains("2026 HELLO"));
        assert_eq!(read(&s, &tag, Mode::Region, Some((60, 82))).unwrap(), "HELLO");
    }

    #[test]
    fn a_drawn_box_is_cut_out() {
        let size = hidden_desktop(|| {
            let s = Screen::new(monitor(300, 200), blank(300, 200)).unwrap();
            let h = s.win.hwnd;
            for (m, x, y) in [(WM_LBUTTONDOWN, 100, 150), (WM_MOUSEMOVE, 40, 110), (WM_LBUTTONUP, 40, 110)] {
                unsafe { PostMessageW(Some(h), m, WPARAM(0), LPARAM(y << 16 | x)).unwrap() };
            }
            let t = Select { screens: vec![s], langs: vec![("fr-FR".into(), "Français".into())], lang: 0, mode: Mode::Region, drag: None, bars: vec![Vec::new()], picked: None };
            session::play(t).unwrap().picked.map(|(s, p)| (s.w, s.h, p))
        });
        assert_eq!(size, Some((60, 40, None)));
    }
}
