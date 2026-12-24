//! Brightness, contrast, volume and input of each screen, over its own cable (DDC/CI),
//! or through Windows for the screen of a laptop.

use super::super::engine::Tool;
use super::super::screen;
use super::super::session;
use crate::store;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};
use windows::Win32::Devices::Display::*;
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Gdi::{MonitorFromPoint, HMONITOR, MONITOR_DEFAULTTONULL};

const STORE: &str = "wt_powerdisplay";
/// (name, code on the cable).
const CONTROLS: [(&str, u8); 3] = [("brightness", 0x10), ("contrast", 0x12), ("volume", 0x62)];
const INPUT: u8 = 0x60;
const INPUTS: [(u8, &str); 19] = [
    (0x01, "VGA 1"), (0x02, "VGA 2"), (0x03, "DVI 1"), (0x04, "DVI 2"), (0x05, "Composite 1"), (0x06, "Composite 2"), (0x07, "S-Video 1"), (0x08, "S-Video 2"),
    (0x09, "Tuner 1"), (0x0A, "Tuner 2"), (0x0B, "Tuner 3"), (0x0C, "Composantes 1"), (0x0D, "Composantes 2"), (0x0E, "Composantes 3"),
    (0x0F, "DisplayPort 1"), (0x10, "DisplayPort 2"), (0x11, "HDMI 1"), (0x12, "HDMI 2"), (0x1B, "USB-C"),
];
/// Screens known to misbehave when asked (list of PowerToys).
const AVOID: [&str; 2] = ["LTM2C02", "GSM7714"];

struct Panel;

pub fn create(_: &Value) -> Option<Box<dyn Tool>> {
    Some(Box::new(Panel))
}

impl Tool for Panel {
    fn on_hotkey(&mut self, _: &str) {
        session::panel("powerdisplay", "Réglage des écrans", (460.0, 620.0), false);
    }
    fn on_opts(&mut self, _: &Value) -> bool {
        true
    }
}

pub fn call(_app: &tauri::AppHandle, method: &str, args: Value) -> Result<Value, String> {
    let text = |k: &str| args[k].as_str().map(str::trim).filter(|s| !s.is_empty() && s.chars().count() <= 400).map(str::to_string).ok_or("Demande incomplète.".to_string());
    match method {
        "panel" => {
            session::panel("powerdisplay", "Réglage des écrans", (460.0, 620.0), false);
            Ok(Value::Null)
        }
        "list" => list(&mut known()),
        // The last search stopped the PC or the program, and the user wants to try again.
        "allow" => {
            let mut k = known();
            let _ = std::fs::remove_file(marker());
            list(&mut k)
        }
        "set" => {
            let v = args["value"].as_u64().filter(|v| *v <= 0xFFFF).ok_or("Valeur non valable.")? as u32;
            let mut k = known();
            scan(&mut k)?;
            set(&mut k, &text("id")?, &text("what")?, v).map(|_| Value::Null)
        }
        "profiles" => Ok(json!(profiles().keys().collect::<Vec<_>>())),
        "saveProfile" => {
            let name = text("name")?;
            let mut k = known();
            scan(&mut k)?;
            let mut all = profiles();
            all.insert(name, snapshot(&k.list));
            save(&all)
        }
        "deleteProfile" => {
            let mut all = profiles();
            all.remove(&text("name")?);
            save(&all)
        }
        "applyProfile" => apply_profile(&text("name")?).map(|_| Value::Null),
        _ => Err("Action inconnue.".into()),
    }
}

/// Profile name, then screen, then control and value.
type Profiles = BTreeMap<String, BTreeMap<String, BTreeMap<String, u32>>>;

fn profiles() -> Profiles {
    serde_json::from_value(store::read_json_value(STORE, json!({}))).unwrap_or_default()
}

fn save(p: &Profiles) -> Result<Value, String> {
    store::write_json_value(STORE, &json!(p))?;
    Ok(json!(p.keys().collect::<Vec<_>>()))
}

/// Not the input: a profile must never leave a black screen.
fn snapshot(list: &[Display]) -> BTreeMap<String, BTreeMap<String, u32>> {
    list.iter().filter(|d| !d.values.is_empty()).map(|d| (d.id.clone(), d.values.iter().map(|(n, v)| (n.to_string(), v.0)).collect())).collect()
}

pub fn apply_profile(name: &str) -> Result<(), String> {
    let all = profiles();
    let p = all.get(name).ok_or(format!("Le profil « {name} » n’existe plus."))?;
    let mut k = known();
    scan(&mut k)?;
    let mut failed = Vec::new();
    for (id, values) in p {
        // A screen that is not plugged in today is not an error.
        let Some(d) = k.list.iter().find(|d| d.id == *id) else { continue };
        let (label, has): (String, Vec<&str>) = (d.name.clone(), d.values.keys().copied().collect());
        for (what, v) in values.iter().filter(|(w, _)| has.contains(&w.as_str())) {
            if set(&mut k, id, what, *v).is_err() && !failed.contains(&label) {
                failed.push(label.clone());
            }
        }
    }
    if failed.is_empty() { Ok(()) } else { Err(format!("Cet écran n’a pas répondu : {}.", failed.join(", "))) }
}

#[derive(Debug, Clone, Default)]
struct Display {
    /// Path given by Windows: the same after a restart.
    id: String,
    name: String,
    /// "\\.\DISPLAY1" and rank among the screens showing the same picture.
    gdi: String,
    rank: usize,
    internal: bool,
    /// "GSM7714"
    model: String,
    /// Control: value and maximum.
    values: BTreeMap<&'static str, (u32, u32)>,
    input: Option<u32>,
    inputs: Vec<u8>,
    problem: &'static str,
}

#[derive(Default)]
struct Known {
    list: Vec<Display>,
    /// Screens plugged in at the last search.
    seen: Vec<String>,
    /// What each screen says it can do: slow to ask, and it never changes.
    abilities: HashMap<String, Option<BTreeMap<u8, Vec<u8>>>>,
}

/// One question at a time on the cables.
static KNOWN: Mutex<Option<Known>> = Mutex::new(None);

struct Guard(MutexGuard<'static, Option<Known>>);
impl std::ops::Deref for Guard {
    type Target = Known;
    fn deref(&self) -> &Known { self.0.as_ref().expect("set in known()") }
}
impl std::ops::DerefMut for Guard {
    fn deref_mut(&mut self) -> &mut Known { self.0.as_mut().expect("set in known()") }
}

fn known() -> Guard {
    let mut g = KNOWN.lock().unwrap_or_else(|e| e.into_inner());
    g.get_or_insert_with(Known::default);
    Guard(g)
}

/// There only while the screens are being asked. A few screens stop the whole PC at that moment:
/// if the file is still there next time, nothing is asked without the user's consent.
fn marker() -> PathBuf {
    store::get_appdata_root().join("powerdisplay-recherche.tmp")
}

fn list(k: &mut Known) -> Result<Value, String> {
    if marker().exists() {
        return Ok(json!({ "blocked": true, "screens": [] }));
    }
    k.seen.clear(); // ask again: the buttons of the screen may have been used
    scan(k)?;
    Ok(json!({ "blocked": false, "screens": k.list.iter().map(describe).collect::<Vec<_>>() }))
}

fn describe(d: &Display) -> Value {
    let values: Vec<Value> = d.values.iter().map(|(n, (v, m))| json!({ "what": n, "value": v, "max": m })).collect();
    let mut codes = d.inputs.clone();
    // The input in use is always offered, even when the screen forgot to list it.
    if let Some(i) = d.input.map(|i| i as u8).filter(|i| !codes.contains(i) && !codes.is_empty()) {
        codes.push(i);
    }
    let inputs: Vec<Value> = codes.iter().map(|c| json!({ "code": c, "name": INPUTS.iter().find(|i| i.0 == *c).map(|i| i.1.to_string()).unwrap_or(format!("Entrée {c}")) })).collect();
    json!({ "id": d.id, "name": d.name, "internal": d.internal, "values": values, "input": d.input, "inputs": inputs, "problem": d.problem })
}

/// Looks for the screens, only when they changed.
fn scan(k: &mut Known) -> Result<(), String> {
    let mut found = displays();
    let ids: Vec<String> = found.iter().map(|d| d.id.clone()).collect();
    if !ids.is_empty() && ids == k.seen {
        return Ok(());
    }
    if marker().exists() {
        return Err("La dernière recherche des écrans s’est mal terminée. Ouvrez « Réglage des écrans » pour réessayer.".into());
    }
    let laptop = if found.iter().any(|d| d.internal) { wmi::read().unwrap_or_default() } else { Vec::new() };
    let ask = found.iter().any(|d| !d.internal && !AVOID.contains(&d.model.as_str()));
    if ask {
        std::fs::write(marker(), b"").map_err(|e| format!("La recherche des écrans n’a pas commencé : {e}"))?;
    }
    for d in &mut found {
        if d.internal {
            match laptop.iter().find(|(name, _)| same_panel(name, &d.id)) {
                Some((_, v)) => { d.values.insert("brightness", (*v as u32, 100)); }
                None => d.problem = "Windows ne permet pas de régler cet écran.",
            }
        } else if AVOID.contains(&d.model.as_str()) {
            d.problem = "Ce modèle peut bloquer l’ordinateur quand on le règle : il est laissé de côté.";
        } else {
            read_ddc(d, &mut k.abilities);
        }
    }
    if ask {
        let _ = std::fs::remove_file(marker());
    }
    (k.list, k.seen) = (found, ids);
    Ok(())
}

fn read_ddc(d: &mut Display, abilities: &mut HashMap<String, Option<BTreeMap<u8, Vec<u8>>>>) {
    let got = with_handle(d, |h| {
        let can = abilities.entry(d.id.clone()).or_insert_with(|| capabilities(h)).clone();
        let has = |c: u8| can.as_ref().map(|m| m.contains_key(&c)).unwrap_or(true);
        let mut values = BTreeMap::new();
        for (name, code) in CONTROLS.into_iter().filter(|c| has(c.1)) {
            if let Some((v, max)) = get(h, code).filter(|r| r.1 > 0) {
                values.insert(name, (v.min(max), max));
            }
        }
        let inputs = can.as_ref().and_then(|m| m.get(&INPUT)).cloned().unwrap_or_default();
        let input = if inputs.is_empty() { None } else { get(h, INPUT).map(|r| r.0 & 0xFF) };
        (values, input, inputs)
    });
    match got {
        Some((v, i, l)) if !v.is_empty() || i.is_some() => (d.values, d.input, d.inputs) = (v, i, l),
        _ => d.problem = "Cet écran ne répond pas. Vérifiez que « DDC/CI » est activé dans son menu.",
    }
}

fn set(k: &mut Known, id: &str, what: &str, value: u32) -> Result<(), String> {
    let d = k.list.iter_mut().find(|d| d.id == id).ok_or("Cet écran n’est plus branché.")?;
    if what == "input" {
        let code = u8::try_from(value).ok().filter(|c| d.inputs.contains(c)).ok_or("Cette entrée n’existe pas sur cet écran.")?;
        return match with_handle(d, |h| put(h, INPUT, code as u32)) {
            Some(true) => { d.input = Some(value); Ok(()) }
            _ => Err(format!("« {} » n’a pas répondu.", d.name)),
        };
    }
    let code = CONTROLS.iter().find(|c| c.0 == what).map(|c| c.1).ok_or("Réglage inconnu.")?;
    let old = *d.values.get(what).ok_or("Cet écran n’a pas ce réglage.")?;
    let value = value.min(old.1);
    let done = if d.internal { wmi::write(id, value as u8).is_ok() } else { with_handle(d, |h| put(h, code, value)) == Some(true) };
    if !done {
        return Err(format!("« {} » n’a pas répondu.", d.name));
    }
    d.values.entry(CONTROLS.iter().find(|c| c.0 == what).expect("checked above").0).and_modify(|v| v.0 = value);
    Ok(())
}

/// Opens the cable of a screen, for the time of a question.
fn with_handle<R>(d: &Display, f: impl FnOnce(HANDLE) -> R) -> Option<R> {
    let m = screen::monitors().into_iter().find(|m| m.name == d.gdi)?;
    unsafe {
        let h: HMONITOR = MonitorFromPoint(POINT { x: m.x + m.w / 2, y: m.y + m.h / 2 }, MONITOR_DEFAULTTONULL);
        let mut n = 0;
        GetNumberOfPhysicalMonitorsFromHMONITOR(h, &mut n).ok()?;
        let mut all = vec![PHYSICAL_MONITOR::default(); n as usize];
        GetPhysicalMonitorsFromHMONITOR(h, &mut all).ok()?;
        let one = all.get(d.rank).map(|p| p.hPhysicalMonitor);
        let r = one.filter(|h| !h.is_invalid()).map(f);
        let _ = DestroyPhysicalMonitors(&all);
        r
    }
}

/// The cable is slow and often drops an answer: three tries.
fn tries(mut f: impl FnMut() -> bool) -> bool {
    (0..3).any(|i| {
        if i > 0 {
            std::thread::sleep(std::time::Duration::from_millis(60));
        }
        f()
    })
}

fn get(h: HANDLE, code: u8) -> Option<(u32, u32)> {
    let (mut v, mut max) = (0, 0);
    tries(|| unsafe { GetVCPFeatureAndVCPFeatureReply(h, code, None, &mut v, Some(&mut max)) } != 0).then_some((v, max))
}

fn put(h: HANDLE, code: u8, v: u32) -> bool {
    tries(|| unsafe { SetVCPFeature(h, code, v) } != 0)
}

fn capabilities(h: HANDLE) -> Option<BTreeMap<u8, Vec<u8>>> {
    let mut n = 0;
    if !tries(|| unsafe { GetCapabilitiesStringLength(h, &mut n) } != 0) || n == 0 || n > 65_536 {
        return None;
    }
    let mut b = vec![0u8; n as usize];
    if !tries(|| unsafe { CapabilitiesRequestAndCapabilitiesReply(h, &mut b) } != 0) {
        return None;
    }
    let end = b.iter().position(|c| *c == 0).unwrap_or(b.len());
    parse(&String::from_utf8_lossy(&b[..end]))
}

/// "(prot(monitor)vcp(10 12 60(0F 11))…)" to codes and their accepted values.
fn parse(caps: &str) -> Option<BTreeMap<u8, Vec<u8>>> {
    let low = caps.to_ascii_lowercase();
    let start = low.match_indices("vcp").find_map(|(i, _)| {
        let rest = low[i + 3..].trim_start();
        // Not "vcpname(".
        rest.starts_with('(').then(|| &rest[1..])
    })?;
    let (mut out, mut last, mut deep) = (BTreeMap::<u8, Vec<u8>>::new(), None, 0);
    let mut word = String::new();
    for c in start.chars() {
        if c.is_ascii_hexdigit() {
            word.push(c);
        }
        if !c.is_ascii_hexdigit() || word.len() == 2 {
            if let Ok(v) = u8::from_str_radix(&word, 16) {
                match (deep, last) {
                    (0, _) => { out.entry(v).or_default(); last = Some(v); }
                    (1, Some(code)) => out.entry(code).or_default().push(v),
                    _ => {}
                }
            }
            word.clear();
        }
        match c {
            '(' => deep += 1,
            ')' if deep == 0 => break,
            ')' => deep -= 1,
            _ => {}
        }
    }
    (!out.is_empty()).then_some(out)
}

/// "GSM7714" from the two numbers of the screen's identity card.
fn model(maker: u16, product: u16) -> String {
    let m = maker.swap_bytes();
    let letter = |s: u16| char::from(b'@' + ((m >> s) & 31) as u8);
    format!("{}{}{}{:04X}", letter(10), letter(5), letter(0), product)
}

/// WMI says "DISPLAY\LGD0123\4&ab&0_0", the display list "\\?\DISPLAY#LGD0123#4&ab&0#{…}".
fn same_panel(instance: &str, path: &str) -> bool {
    let p = path.trim_start_matches("\\\\?\\").split("#{").next().unwrap_or("").replace('#', "\\").to_ascii_lowercase();
    let i = instance.to_ascii_lowercase();
    !p.is_empty() && i.strip_prefix(&p).map(|r| r.is_empty() || r.starts_with('_')).unwrap_or(false)
}

fn text(b: &[u16]) -> String {
    String::from_utf16_lossy(&b[..b.iter().position(|c| *c == 0).unwrap_or(b.len())])
}

/// Screens in use, with their real names. Asks Windows only, not the screens.
fn displays() -> Vec<Display> {
    let mut out: Vec<Display> = Vec::new();
    unsafe {
        let (mut np, mut nm) = (0, 0);
        if GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &mut np, &mut nm).is_err() {
            return out;
        }
        let (mut paths, mut modes) = (vec![DISPLAYCONFIG_PATH_INFO::default(); np as usize], vec![DISPLAYCONFIG_MODE_INFO::default(); nm as usize]);
        if QueryDisplayConfig(QDC_ONLY_ACTIVE_PATHS, &mut np, paths.as_mut_ptr(), &mut nm, modes.as_mut_ptr(), None).is_err() {
            return out;
        }
        for p in &paths[..np as usize] {
            let mut s = DISPLAYCONFIG_SOURCE_DEVICE_NAME::default();
            s.header = DISPLAYCONFIG_DEVICE_INFO_HEADER { r#type: DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME, size: std::mem::size_of_val(&s) as u32, adapterId: p.sourceInfo.adapterId, id: p.sourceInfo.id };
            let mut t = DISPLAYCONFIG_TARGET_DEVICE_NAME::default();
            t.header = DISPLAYCONFIG_DEVICE_INFO_HEADER { r#type: DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME, size: std::mem::size_of_val(&t) as u32, adapterId: p.targetInfo.adapterId, id: p.targetInfo.id };
            if DisplayConfigGetDeviceInfo(&mut s.header) != 0 || DisplayConfigGetDeviceInfo(&mut t.header) != 0 {
                continue;
            }
            let internal = [DISPLAYCONFIG_OUTPUT_TECHNOLOGY_INTERNAL, DISPLAYCONFIG_OUTPUT_TECHNOLOGY_LVDS, DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DISPLAYPORT_EMBEDDED, DISPLAYCONFIG_OUTPUT_TECHNOLOGY_UDI_EMBEDDED].contains(&t.outputTechnology);
            let gdi = text(&s.viewGdiDeviceName);
            let name = text(&t.monitorFriendlyDeviceName);
            let rank = out.iter().filter(|d| d.gdi == gdi).count();
            out.push(Display {
                id: text(&t.monitorDevicePath),
                name: if !name.trim().is_empty() { name } else if internal { "Écran intégré".into() } else { format!("Écran {}", out.len() + 1) },
                rank, gdi, internal,
                model: model(t.edidManufactureId, t.edidProductCodeId),
                ..Default::default()
            });
        }
    }
    out
}

/// Brightness of a laptop screen.
mod wmi {
    use windows::core::{w, Result, BSTR, PCWSTR};
    use windows::Win32::System::Com::*;
    use windows::Win32::System::Variant::*;
    use windows::Win32::System::Wmi::*;

    fn connect() -> Result<IWbemServices> {
        unsafe {
            // Already set up on this thread is fine.
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let l: IWbemLocator = CoCreateInstance(&WbemLocator, None, CLSCTX_INPROC_SERVER)?;
            let none = BSTR::new();
            let s = l.ConnectServer(&BSTR::from("ROOT\\WMI"), &none, &none, &none, 0, &none, None)?;
            CoSetProxyBlanket(&s, 10, 0, None, RPC_C_AUTHN_LEVEL_CALL, RPC_C_IMP_LEVEL_IMPERSONATE, None, EOAC_NONE)?;
            Ok(s)
        }
    }

    fn all(s: &IWbemServices, query: &str) -> Result<Vec<IWbemClassObject>> {
        unsafe {
            let e = s.ExecQuery(&BSTR::from("WQL"), &BSTR::from(query), WBEM_FLAG_FORWARD_ONLY | WBEM_FLAG_RETURN_IMMEDIATELY, None)?;
            let mut out = Vec::new();
            loop {
                let (mut one, mut n) = ([None], 0);
                e.Next(5000, &mut one, &mut n).ok()?;
                match one[0].take() {
                    Some(o) if n > 0 => out.push(o),
                    _ => return Ok(out),
                }
            }
        }
    }

    fn field(o: &IWbemClassObject, name: PCWSTR) -> Result<VARIANT> {
        let mut v = VARIANT::default();
        unsafe { o.Get(name, 0, &mut v, None, None)? };
        Ok(v)
    }

    /// Screen and brightness in percent.
    pub fn read() -> Result<Vec<(String, u8)>> {
        let s = connect()?;
        all(&s, "SELECT InstanceName, CurrentBrightness FROM WmiMonitorBrightness WHERE Active = TRUE")?.iter().map(|o| {
            let v = field(o, w!("CurrentBrightness"))?;
            let percent = unsafe { v.Anonymous.Anonymous.Anonymous.bVal };
            Ok((BSTR::try_from(&field(o, w!("InstanceName"))?)?.to_string(), percent.min(100)))
        }).collect()
    }

    pub fn write(id: &str, percent: u8) -> Result<()> {
        let s = connect()?;
        let class = BSTR::from("WmiMonitorBrightnessMethods");
        let mut done = Err(windows::core::Error::from_hresult(windows::Win32::Foundation::E_FAIL));
        for o in all(&s, "SELECT * FROM WmiMonitorBrightnessMethods WHERE Active = TRUE")? {
            if !super::same_panel(&BSTR::try_from(&field(&o, w!("InstanceName"))?)?.to_string(), id) {
                continue;
            }
            unsafe {
                let (mut c, mut args, mut back) = (None, None, None);
                s.GetObject(&class, WBEM_FLAG_RETURN_WBEM_COMPLETE, None, Some(&mut c), None)?;
                let c = c.ok_or(windows::Win32::Foundation::E_FAIL)?;
                c.GetMethod(w!("WmiSetBrightness"), 0, &mut args, &mut back)?;
                let args = args.ok_or(windows::Win32::Foundation::E_FAIL)?.SpawnInstance(0)?;
                args.Put(w!("Timeout"), 0, &VARIANT::from(0i32), 0)?;
                args.Put(w!("Brightness"), 0, &VARIANT::from(percent), 0)?;
                let path = BSTR::try_from(&field(&o, w!("__PATH"))?)?;
                done = s.ExecMethod(&path, &BSTR::from("WmiSetBrightness"), WBEM_FLAG_RETURN_WBEM_COMPLETE, None, &args, None, None);
            }
        }
        done
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_a_screen_can_do() {
        let c = parse("(prot(monitor)type(LCD)model(X)cmds(01 02)vcp(02 04 10 12 14(05 08 0B) 60(0F 11 12 1B)62 AC D6(01 04))mccs_ver(2.1))").unwrap();
        assert_eq!(c[&0x60], [0x0F, 0x11, 0x12, 0x1B]);
        assert!(c.contains_key(&0x62) && c[&0x10].is_empty() && !c.contains_key(&0x01));
        // Without spaces, as some screens answer; then unusable answers.
        let c = parse("VCP (101260(0F11)62)").unwrap();
        assert_eq!((c.len(), c[&0x60].clone()), (4, vec![0x0F, 0x11]));
        assert!(parse("").is_none() && parse("vcpname(10)").is_none() && parse("vcp(").is_none());
    }

    #[test]
    fn names_the_model_and_finds_the_laptop_panel() {
        assert_eq!(model(0x6D1E, 0x7714), "GSM7714");
        assert!(AVOID.contains(&model(0x6D1E, 0x7714).as_str()));
        let path = "\\\\?\\DISPLAY#LGD0123#4&ab&0&UID1#{e6f07b5f}";
        assert!(same_panel("DISPLAY\\LGD0123\\4&AB&0&UID1_0", path));
        assert!(!same_panel("DISPLAY\\LGD0123\\4&AB&0&UID12_0", path) && !same_panel("DISPLAY\\LGD0123\\4&AB&0&UID1_0", ""));
    }

    #[test]
    fn a_profile_keeps_no_input_and_no_silent_screen() {
        let a = Display { id: "a".into(), values: BTreeMap::from([("brightness", (30, 100)), ("volume", (5, 50))]), input: Some(0x11), ..Default::default() };
        let s = snapshot(&[a, Display { id: "b".into(), ..Default::default() }]);
        assert_eq!(json!(s), json!({ "a": { "brightness": 30, "volume": 5 } }));
    }

    #[test]
    fn describes_a_screen_and_refuses_what_it_lacks() {
        let d = Display { id: "a".into(), name: "X".into(), values: BTreeMap::from([("brightness", (30, 100))]), input: Some(0x12), inputs: vec![0x0F, 0x77], ..Default::default() };
        let v = describe(&d);
        assert_eq!(v["inputs"], json!([{ "code": 15, "name": "DisplayPort 1" }, { "code": 119, "name": "Entrée 119" }, { "code": 18, "name": "HDMI 2" }]));
        let mut k = Known { list: vec![d], ..Default::default() };
        // All refused before any question to a screen.
        for (id, what, n) in [("b", "brightness", 1), ("a", "volume", 1), ("a", "power", 1), ("a", "input", 0x11), ("a", "input", 300)] {
            assert!(set(&mut k, id, what, n).is_err());
        }
    }

    /// Asks Windows only: no question goes to the screens.
    #[test]
    fn lists_the_screens_of_this_pc() {
        for d in displays() {
            assert!(d.id.starts_with("\\\\?\\") && !d.name.is_empty() && d.gdi.starts_with("\\\\.\\DISPLAY"), "{d:?}");
        }
    }
}
