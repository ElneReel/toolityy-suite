//! Advanced Paste: the clipboard in another shape. Nothing leaves the PC.

pub mod clip;
pub mod convert;

use super::super::engine::{self, Tool};
use super::keyboard::{flash, is_down, run::bring};
use super::launcher::panel;
use clip::Clip;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicIsize, Ordering};
use std::time::Duration;
use windows::core::HSTRING;
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

const VIDEO: &[&str] = &["mp4", "m4v", "mov", "avi", "wmv", "mkv", "webm", "mpg", "mpeg", "3gp", "asf"];
const AUDIO: &[&str] = &["mp3", "wav", "m4a", "aac", "wma", "flac", "ogg", "opus"];

/// Window where the result goes.
static TARGET: AtomicIsize = AtomicIsize::new(0);

struct Paste;

pub fn create(_opts: &Value) -> Option<Box<dyn Tool>> {
    Some(Box::new(Paste))
}

impl Tool for Paste {
    fn on_hotkey(&mut self, action: &str) {
        remember();
        let format = action.to_string();
        std::thread::spawn(move || {
            if format == "panel" {
                if let Some(a) = engine::app() { let _ = panel::show(a, "advancedpaste", "Collage avancé", (420.0, 520.0)); }
            } else if let Err(e) = paste(&format) {
                flash(&e);
            }
        });
    }

    fn on_opts(&mut self, _opts: &Value) -> bool { true }
}

impl Drop for Paste {
    fn drop(&mut self) { panel::close("advancedpaste"); }
}

/// The window in use now is the one to paste into.
pub fn remember() {
    TARGET.store(unsafe { GetForegroundWindow() }.0 as isize, Ordering::SeqCst);
}

enum Result_ { Text(String), File(PathBuf) }

fn options() -> Value {
    super::super::opts("advancedpaste")
}

fn paste(format: &str) -> Result<(), String> {
    let o = options();
    let r = {
        let c = Clip::open()?;
        convert_clip(&c, format, &o)?
    };
    let r = match r {
        Input::Done(r) => r,
        Input::Image(i) => Result_::Text(ocr(&i)?),
        Input::Media(f) => Result_::File(transcode(&f, format == "mp4")?),
    };
    put(r, o["restore"].as_bool().unwrap_or(false))
}

/// Types a text in the window that was in use, through the clipboard.
pub fn paste_text(t: &str, restore: bool) -> Result<(), String> {
    put(Result_::Text(t.into()), restore)
}

fn put(r: Result_, restore: bool) -> Result<(), String> {
    let before = {
        let c = Clip::open()?;
        let before = if restore { c.save() } else { vec![] };
        match r {
            Result_::Text(t) => c.set_text(&t)?,
            Result_::File(f) => c.set_files(&[f])?,
        }
        if restore { c.keep_private(); }
        before
    };
    let mine = clip::sequence();
    let t = HWND(TARGET.load(Ordering::SeqCst) as *mut _);
    unsafe {
        for _ in 0..25 {
            if t.is_invalid() || GetForegroundWindow() == t { break; }
            bring(t);
            std::thread::sleep(Duration::from_millis(20));
        }
        if !t.is_invalid() && GetForegroundWindow() != t {
            return Err("La fenêtre n’est plus là. Le résultat est copié : collez-le où vous voulez.".into());
        }
    }
    engine::send_keys(&paste_keys(&held()));
    if restore && !before.is_empty() {
        // The application reads the clipboard after the keys: leave it the time.
        std::thread::sleep(Duration::from_millis(700));
        if clip::sequence() == mine {
            Clip::open()?.restore(&before)?;
        }
    }
    Ok(())
}

fn held() -> Vec<u16> {
    [0x5B, 0x5C, 0xA4, 0xA5, 0xA2, 0xA3, 0xA0, 0xA1].into_iter().filter(|k| is_down(*k)).collect()
}

/// Ctrl+V, after letting go of the modifiers of the shortcut.
fn paste_keys(held: &[u16]) -> Vec<(u16, bool)> {
    let mut k = vec![];
    if !held.is_empty() { k.extend([(0xFF, true), (0xFF, false)]); }
    k.extend(held.iter().map(|h| (*h, false)));
    k.extend([(0xA2, true), (0x56, true), (0x56, false), (0xA2, false)]);
    k
}

enum Input { Done(Result_), Image(image::DynamicImage), Media(PathBuf) }

fn convert_clip(c: &Clip, format: &str, o: &Value) -> Result<Input, String> {
    let none = |w: &str| format!("Le presse-papiers ne contient pas {w}.");
    let text = || c.text().or_else(|| c.html().map(|h| convert::html_to_text(&h)));
    let file = |ext: &str| -> Result<PathBuf, String> {
        Ok(clip::work_dir("Collage")?.join(format!("Collage {}.{ext}", chrono::Local::now().format("%Y-%m-%d %H%M%S"))))
    };
    let write = |ext: &str, b: &[u8]| -> Result<Input, String> {
        let f = file(ext)?;
        std::fs::write(&f, b).map_err(|e| format!("Fichier impossible à créer : {e}"))?;
        Ok(Input::Done(Result_::File(f)))
    };
    let done = |t: String| Ok(Input::Done(Result_::Text(t)));
    match format {
        "plain" => done(text().ok_or_else(|| none("de texte"))?),
        "markdown" => done(c.html().map(|h| convert::to_markdown(&h)).filter(|m| !m.is_empty()).or_else(|| c.text()).ok_or_else(|| none("de texte"))?),
        "json" => {
            let t = text().ok_or_else(|| none("de texte"))?;
            done(convert::to_json(&t, o["jsonHeader"].as_bool().unwrap_or(false)))
        }
        "txt" => write("txt", text().ok_or_else(|| none("de texte"))?.as_bytes()),
        "html" => {
            let h = c.html().ok_or_else(|| none("de page mise en forme"))?;
            // Without it, a browser would show wrong accents.
            write("html", format!("<!DOCTYPE html>\n<meta charset=\"utf-8\">\n{h}").as_bytes())
        }
        "png" | "jpg" => {
            let i = c.image().ok_or_else(|| none("d’image"))?;
            let f = file(format)?;
            let r = if format == "png" { i.save(&f) } else {
                let q = o["quality"].as_u64().unwrap_or(90).clamp(1, 100) as u8;
                std::fs::File::create(&f).map_err(image::ImageError::IoError).and_then(|w| image::codecs::jpeg::JpegEncoder::new_with_quality(std::io::BufWriter::new(w), q).encode_image(&i.to_rgb8()))
            };
            r.map_err(|e| format!("Image impossible à enregistrer : {e}"))?;
            Ok(Input::Done(Result_::File(f)))
        }
        "ocr" => {
            let i = c.image().or_else(|| match c.files().as_slice() { [f] => image::open(f).ok(), _ => None });
            i.map(Input::Image).ok_or_else(|| none("d’image"))
        }
        "mp3" | "mp4" => match c.files().as_slice() {
            [f] if is(f, VIDEO) || format == "mp3" && is(f, AUDIO) => Ok(Input::Media(f.clone())),
            _ => Err(none(if format == "mp4" { "de vidéo" } else { "de son ou de vidéo" })),
        },
        _ => Err("Format inconnu.".into()),
    }
}

fn is(f: &Path, l: &[&str]) -> bool {
    f.extension().and_then(|e| e.to_str()).map(|e| l.contains(&e.to_ascii_lowercase().as_str())).unwrap_or(false)
}

fn formats(text: bool, html: bool, image: bool, files: &[PathBuf]) -> Vec<&'static str> {
    let one = match files { [f] => Some(f.as_path()), _ => None };
    let any = |l: &[&str]| one.map(|f| is(f, l)).unwrap_or(false);
    let words = text || html;
    let picture = image || any(&["png", "jpg", "jpeg", "bmp", "tif", "tiff"]);
    [("plain", words), ("markdown", words), ("json", words), ("ocr", picture), ("txt", words), ("html", html), ("png", image), ("jpg", image), ("mp3", any(AUDIO) || any(VIDEO)), ("mp4", any(VIDEO))]
        .into_iter().filter(|f| f.1).map(|f| f.0).collect()
}

/// Text in a picture, read by Windows on this PC.
pub fn ocr(i: &image::DynamicImage) -> Result<String, String> {
    use windows::Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap};
    use windows::Media::Ocr::OcrEngine;
    use windows::Storage::Streams::DataWriter;
    let most = OcrEngine::MaxImageDimension().unwrap_or(2600);
    let i = if i.width().max(i.height()) > most { i.resize(most, most, image::imageops::FilterType::Triangle) } else { i.clone() };
    let mut px = i.to_rgba8();
    px.pixels_mut().for_each(|p| p.0.swap(0, 2));
    let run = || -> windows::core::Result<String> {
        let w = DataWriter::new()?;
        w.WriteBytes(&px)?;
        let b = SoftwareBitmap::CreateCopyFromBuffer(&w.DetachBuffer()?, BitmapPixelFormat::Bgra8, px.width() as i32, px.height() as i32)?;
        let r = OcrEngine::TryCreateFromUserProfileLanguages()?.RecognizeAsync(&b)?.join()?;
        let mut t = String::new();
        for l in r.Lines()? {
            if !t.is_empty() { t.push('\n'); }
            t.push_str(&l.Text()?.to_string());
        }
        Ok(t)
    };
    match run() {
        Ok(t) if t.trim().is_empty() => Err("Aucun texte trouvé dans l’image.".into()),
        Ok(t) => Ok(t),
        Err(_) => Err("Windows ne peut pas lire le texte des images. Ajoutez une langue avec « Reconnaissance optique » dans les paramètres.".into()),
    }
}

/// Converts with the codecs of Windows.
fn transcode(from: &Path, video: bool) -> Result<PathBuf, String> {
    use windows::Media::MediaProperties::{AudioEncodingQuality, MediaEncodingProfile, VideoEncodingQuality};
    use windows::Media::Transcoding::MediaTranscoder;
    use windows::Storage::{CreationCollisionOption, StorageFile, StorageFolder};
    let dir = clip::work_dir("Collage")?;
    let ext = if video { "mp4" } else { "mp3" };
    let name = format!("{}.{ext}", from.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "Collage".into()));
    let run = || -> windows::core::Result<bool> {
        let src = StorageFile::GetFileFromPathAsync(&HSTRING::from(from))?.join()?;
        let out = StorageFolder::GetFolderFromPathAsync(&HSTRING::from(dir.as_path()))?.join()?.CreateFileAsync(&HSTRING::from(&name), CreationCollisionOption::GenerateUniqueName)?.join()?;
        let p = if video { MediaEncodingProfile::CreateMp4(VideoEncodingQuality::Auto)? } else { MediaEncodingProfile::CreateMp3(AudioEncodingQuality::High)? };
        let t = MediaTranscoder::new()?.PrepareFileTranscodeAsync(&src, &out, &p)?.join()?;
        if !t.CanTranscode()? { return Ok(false); }
        t.TranscodeAsync()?.join()?;
        Ok(true)
    };
    match run() {
        Ok(true) => Ok(dir.join(name)),
        Ok(false) => Err("Windows ne sait pas convertir ce fichier.".into()),
        Err(e) => Err(format!("La conversion a échoué : {}", e.message())),
    }
}

pub fn call(app: &tauri::AppHandle, method: &str, args: Value) -> Result<Value, String> {
    match method {
        "state" => {
            let files = Clip::open()?.files();
            let (t, html, image) = (clip::has_text(), clip::has_html(), clip::has_image());
            let preview = if options()["preview"].as_bool().unwrap_or(true) && !clip::is_secret() { Clip::open()?.text().map(|t| t.chars().take(400).collect::<String>()) } else { None };
            let names: Vec<String> = files.iter().take(5).filter_map(|f| f.file_name()).map(|n| n.to_string_lossy().into_owned()).collect();
            Ok(json!({ "formats": formats(t, html, image, &files), "preview": preview, "image": image, "files": names }))
        }
        "paste" => {
            let f = args["format"].as_str().unwrap_or("").to_string();
            panel::hide(app, "advancedpaste");
            // The window is gone: errors are shown over the desktop.
            std::thread::spawn(move || {
                if f == "mp3" || f == "mp4" { flash("Conversion en cours…"); }
                if let Err(e) = paste(&f) { flash(&e); }
            });
            Ok(Value::Null)
        }
        "hide" => { panel::hide(app, "advancedpaste"); Ok(Value::Null) }
        _ => Err("Action inconnue.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn right_formats_for_each_content() {
        assert_eq!(formats(true, false, false, &[]), ["plain", "markdown", "json", "txt"]);
        assert_eq!(formats(false, false, true, &[]), ["ocr", "png", "jpg"]);
        assert_eq!(formats(false, false, false, &["a.MKV".into()]), ["mp3", "mp4"]);
        assert_eq!(formats(false, false, false, &["a.wav".into()]), ["mp3"]);
        assert!(formats(false, false, false, &["a.mp4".into(), "b.mp4".into()]).is_empty());
    }

    #[test]
    fn modifiers_of_the_shortcut_are_released_first() {
        assert_eq!(paste_keys(&[]), [(0xA2, true), (0x56, true), (0x56, false), (0xA2, false)]);
        let k = paste_keys(&[0x5B, 0xA4]);
        assert_eq!(k[..4], [(0xFF, true), (0xFF, false), (0x5B, false), (0xA4, false)]);
    }

    #[test]
    fn converts_the_clipboard() {
        if !clip::tests::in_private_station("wintools::tools::advancedpaste::tests::converts_the_clipboard") { return; }
        let c = Clip::open().unwrap();
        let get = |f: &str| match convert_clip(&c, f, &json!({ "jsonHeader": true })) { Ok(Input::Done(Result_::Text(t))) => t, Ok(Input::Done(Result_::File(p))) => std::fs::read_to_string(p).unwrap(), Ok(_) => "?".into(), Err(e) => e };
        c.set_text("a;b\n1;é").unwrap();
        assert_eq!(get("plain"), "a;b\r\n1;é");
        assert_eq!(serde_json::from_str::<Value>(&get("json")).unwrap(), json!([{ "a": "1", "b": "é" }]));
        assert_eq!(get("txt"), "a;b\r\n1;é");
        assert!(get("png").contains("pas d’image") && get("html").contains("pas de page") && get("mp4").contains("pas de vidéo"));
    }

    #[test]
    fn reads_text_in_a_picture() {
        use super::super::super::overlay::{color, rect, Overlay};
        let o = Overlay::new(0, 0, 700, 120, false).unwrap();
        o.draw(|c| { c.fill(rect(0.0, 0.0, 700.0, 120.0), 0.0, color(1.0, 1.0, 1.0, 1.0))?; c.label("Bonjour Toolityy 2026", rect(20.0, 20.0, 660.0, 80.0), 48.0, false, false, color(0.0, 0.0, 0.0, 1.0)) }).unwrap();
        let i = image::DynamicImage::ImageRgba8(image::RgbaImage::from_raw(700, 120, o.pixels()).unwrap());
        match ocr(&i) {
            Ok(t) => assert!(t.contains("Bonjour") && t.contains("2026"), "{t}"),
            Err(e) => assert!(e.contains("Reconnaissance"), "{e}"), // no OCR language installed
        }
        assert!(ocr(&image::DynamicImage::new_rgb8(200, 100)).is_err());
    }

    #[test]
    fn converts_a_sound() {
        let dir = clip::work_dir("Essai").unwrap();
        let (f, n) = (dir.join("été.wav"), 44100u32);
        let mut b = b"RIFF".to_vec();
        b.extend((36 + n * 2).to_le_bytes());
        b.extend(b"WAVEfmt ");
        for x in [16u32, 0x0001_0001, 44100, 88200, 0x0010_0002] { b.extend(x.to_le_bytes()); }
        b.extend(b"data");
        b.extend((n * 2).to_le_bytes());
        for i in 0..n { b.extend((((i as f32 * 0.06).sin() * 9000.0) as i16).to_le_bytes()); }
        std::fs::write(&f, b).unwrap();
        let r = transcode(&f, false).unwrap();
        assert!(std::fs::metadata(&r).unwrap().len() > 5000 && r.ends_with("été.mp3"));
        assert!(transcode(&dir.join("absent.wav"), false).is_err());
        let _ = std::fs::remove_dir_all(r.parent().unwrap());
        let _ = std::fs::remove_dir_all(dir);
    }
}