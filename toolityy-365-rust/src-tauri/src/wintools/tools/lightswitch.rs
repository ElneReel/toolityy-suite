//! Light or dark Windows: by hand, at fixed hours, with the sun or with the night light.
//! Everything is computed on the PC.

use super::super::engine::Tool;
use super::super::session;
use crate::store;
use chrono::{Datelike, Local, Offset, Timelike};
use serde_json::{json, Value};
use std::sync::Mutex;
use windows::core::w;
use windows::Win32::Foundation::*;
use windows::Win32::UI::WindowsAndMessaging::*;
use winreg::{enums::*, RegKey};

const ID: &str = "lightswitch";
const THEME: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize";
const NIGHT: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\CloudStore\\Store\\DefaultAccount\\Current\\default$windows.data.bluelightreduction.bluelightreductionstate\\windows.data.bluelightreduction.bluelightreductionstate";
/// One change at a time, in order.
static CHANGE: Mutex<()> = Mutex::new(());

struct Switch {
    opts: Value,
    /// What the schedule last asked for. Between two changes the user's own choice is left alone.
    last: Option<bool>,
}

pub fn create(opts: &Value) -> Option<Box<dyn Tool>> {
    let mut s = Switch { opts: opts.clone(), last: None };
    s.on_timer();
    Some(Box::new(s))
}

pub fn call(_app: &tauri::AppHandle, method: &str, args: Value) -> Result<Value, String> {
    let opts = super::super::opts(ID);
    match method {
        "state" => Ok(json!({ "system": light("SystemUsesLightTheme"), "apps": apps_light(), "sun": sun_today(&opts).map(|s| match s {
            Sun::Times(r, d) => json!({ "rise": r, "set": d }),
            Sun::Always(day) => json!({ "always": if day { "day" } else { "night" } }),
        }) })),
        "set" => {
            let light = args["light"].as_bool().ok_or("Demande incomplète.")?;
            change(&opts, light).map(|_| Value::Null)
        }
        _ => Err("Action inconnue.".into()),
    }
}

impl Tool for Switch {
    fn on_hotkey(&mut self, _: &str) {
        let now = if parts(&self.opts).1 { apps_light() } else { light("SystemUsesLightTheme") };
        change_later(self.opts.clone(), !now);
    }

    fn timer_ms(&self) -> u32 {
        if self.opts["mode"].as_str().unwrap_or("off") == "off" { 0 } else { 30_000 }
    }

    fn on_timer(&mut self) {
        let want = wanted(&self.opts);
        if want.is_some() && want != self.last {
            change_later(self.opts.clone(), want == Some(true));
        }
        self.last = want.or(self.last);
    }

    fn on_opts(&mut self, opts: &Value) -> bool {
        self.opts = opts.clone();
        self.last = None;
        self.on_timer();
        true
    }
}

/// Windows (taskbar, Start), applications.
fn parts(o: &Value) -> (bool, bool) {
    let (s, a) = (o["system"].as_bool().unwrap_or(true), o["apps"].as_bool().unwrap_or(true));
    if s || a { (s, a) } else { (true, true) }
}

fn light(name: &str) -> bool {
    RegKey::predef(HKEY_CURRENT_USER).open_subkey(THEME).and_then(|k| k.get_value::<u32, _>(name)).map(|v| v != 0).unwrap_or(true)
}

pub fn apps_light() -> bool {
    light("AppsUseLightTheme")
}

fn change_later(opts: Value, light: bool) {
    std::thread::spawn(move || {
        if let Err(e) = change(&opts, light) {
            session::toast(&e);
        }
    });
}

fn change(opts: &Value, light: bool) -> Result<(), String> {
    let _g = CHANGE.lock().unwrap_or_else(|e| e.into_inner());
    let (key, _) = RegKey::predef(HKEY_CURRENT_USER).create_subkey(THEME).map_err(|e| format!("Windows refuse le changement : {e}"))?;
    let (system, apps) = parts(opts);
    let kept = store::read_json_value("wt_lightswitch", json!({}))["accent"] == true;
    let (changed, keep) = write(&key, light, system, apps, kept).map_err(|e| format!("Windows refuse le changement : {e}"))?;
    if keep != kept {
        store::write_json_value("wt_lightswitch", &json!({ "accent": keep }))?;
    }
    if changed {
        tell_windows();
    }
    let profile = opts[if light { "lightProfile" } else { "darkProfile" }].as_str().unwrap_or("");
    if !profile.is_empty() {
        super::powerdisplay::apply_profile(profile)?;
    }
    Ok(())
}

/// Gives (something changed, accent colour to put back in dark). Windows does not support a coloured
/// taskbar in light mode: it is switched off, and put back with the dark mode.
fn write(key: &RegKey, light: bool, system: bool, apps: bool, kept: bool) -> std::io::Result<(bool, bool)> {
    let get = |n: &str, d: u32| key.get_value::<u32, _>(n).unwrap_or(d);
    let (new, mut changed, mut keep) = (light as u32, false, kept);
    if apps && get("AppsUseLightTheme", 1) != new {
        key.set_value("AppsUseLightTheme", &new)?;
        changed = true;
    }
    if system {
        if get("SystemUsesLightTheme", 1) != new {
            key.set_value("SystemUsesLightTheme", &new)?;
            changed = true;
        }
        if light && get("ColorPrevalence", 0) == 1 {
            key.set_value("ColorPrevalence", &0u32)?;
            (changed, keep) = (true, true);
        } else if !light && kept {
            key.set_value("ColorPrevalence", &1u32)?;
            (changed, keep) = (true, false);
        }
    }
    Ok((changed, keep))
}

fn tell_windows() {
    let name = w!("ImmersiveColorSet");
    for (m, lp) in [(WM_SETTINGCHANGE, LPARAM(name.0 as isize)), (WM_THEMECHANGED, LPARAM(0)), (WM_DWMCOLORIZATIONCOLORCHANGED, LPARAM(0))] {
        unsafe { SendMessageTimeoutW(HWND_BROADCAST, m, WPARAM(0), lp, SMTO_ABORTIFHUNG, 1000, None); }
    }
}

fn night_light(data: &[u8]) -> bool {
    data.len() >= 25 && data[23] == 0x10 && data[24] == 0
}

fn minutes(v: &Value, default: i32) -> i32 {
    v.as_i64().map(|m| m.clamp(-720, 1439) as i32).unwrap_or(default)
}

/// What the schedule wants now; None without a schedule.
fn wanted(o: &Value) -> Option<bool> {
    let now = Local::now();
    let now = (now.hour() * 60 + now.minute()) as i32;
    match o["mode"].as_str()? {
        "hours" => Some(is_day(now, minutes(&o["light"], 480), minutes(&o["dark"], 1200))),
        "sun" => Some(match sun_today(o)? {
            Sun::Times(r, s) => is_day(now, r + minutes(&o["riseOffset"], 0), s + minutes(&o["setOffset"], 0)),
            Sun::Always(day) => day,
        }),
        "night" => {
            let v = RegKey::predef(HKEY_CURRENT_USER).open_subkey(NIGHT).and_then(|k| k.get_raw_value("Data")).ok()?;
            Some(!night_light(&v.bytes))
        }
        _ => None,
    }
}

/// Minutes of the day; the light part may go past midnight.
fn is_day(now: i32, light: i32, dark: i32) -> bool {
    let (n, l, d) = (now.rem_euclid(1440), light.rem_euclid(1440), dark.rem_euclid(1440));
    if l < d { n >= l && n < d } else { n >= l || n < d }
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Sun {
    /// Rise and set, local minutes.
    Times(i32, i32),
    /// Near the poles: day (true) or night all day long.
    Always(bool),
}

fn sun_today(o: &Value) -> Option<Sun> {
    let (lat, lon) = (o["lat"].as_f64()?, o["lon"].as_f64()?);
    if !(-90.0..=90.0).contains(&lat) || !(-180.0..=180.0).contains(&lon) {
        return None;
    }
    let now = Local::now();
    Some(sun(lat, lon, now.ordinal() as f64, now.offset().fix().local_minus_utc() / 60))
}

/// Almanac formula used by PowerToys. `zone`: local time minus UTC, in minutes.
fn sun(lat: f64, lon: f64, day: f64, zone: i32) -> Sun {
    let (sin, cos) = (|d: f64| d.to_radians().sin(), |d: f64| d.to_radians().cos());
    let hour = lon / 15.0;
    let at = |rise: bool| -> Result<i32, bool> {
        let t = day + ((if rise { 6.0 } else { 18.0 }) - hour) / 24.0;
        let m = 0.9856 * t - 3.289;
        let l = (m + 1.916 * sin(m) + 0.020 * sin(2.0 * m) + 282.634).rem_euclid(360.0);
        let ra = (0.91764 * l.to_radians().tan()).atan().to_degrees().rem_euclid(360.0);
        let ra = (ra + (l / 90.0).floor() * 90.0 - (ra / 90.0).floor() * 90.0) / 15.0;
        let sd = 0.39782 * sin(l);
        let h = (cos(90.833) - sd * sin(lat)) / (sd.asin().cos() * cos(lat));
        if h.abs() > 1.0 {
            return Err(h < 0.0);
        }
        let h = h.acos().to_degrees();
        let h = if rise { 360.0 - h } else { h } / 15.0;
        let utc = h + ra - 0.06571 * t - 6.622 - hour;
        Ok((((utc * 60.0).round() as i32) + zone).rem_euclid(1440))
    };
    match (at(true), at(false)) {
        (Ok(r), Ok(s)) => Sun::Times(r, s),
        (Err(day), _) | (_, Err(day)) => Sun::Always(day),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hours_before_after_and_past_midnight() {
        assert!(is_day(480, 480, 1200) && is_day(1199, 480, 1200));
        assert!(!is_day(1200, 480, 1200) && !is_day(479, 480, 1200));
        assert!(is_day(1300, 1200, 480) && is_day(10, 1200, 480) && !is_day(600, 1200, 480));
        // A sunrise moved before midnight.
        assert!(is_day(1435, -10, 700));
    }

    #[test]
    fn sun_matches_the_almanac() {
        let near = |s: Sun, r: i32, d: i32| matches!(s, Sun::Times(a, b) if (a - r).abs() <= 4 && (b - d).abs() <= 4);
        // Paris, 21 June: 5:47 and 21:58 summer time. Montreal, 21 December: 7:31 and 16:14.
        assert!(near(sun(48.8566, 2.3522, 172.0, 120), 347, 1318), "{:?}", sun(48.8566, 2.3522, 172.0, 120));
        assert!(near(sun(45.5019, -73.5674, 355.0, -300), 451, 974), "{:?}", sun(45.5019, -73.5674, 355.0, -300));
        // Tromsø: midnight sun, then polar night.
        assert_eq!(sun(69.65, 18.96, 172.0, 120), Sun::Always(true));
        assert_eq!(sun(69.65, 18.96, 355.0, 60), Sun::Always(false));
    }

    #[test]
    fn schedule_needs_complete_settings() {
        assert_eq!(wanted(&Value::Null), None);
        assert_eq!(wanted(&json!({ "mode": "off" })), None);
        assert_eq!(wanted(&json!({ "mode": "sun" })), None);
        assert_eq!(wanted(&json!({ "mode": "sun", "lat": 95, "lon": 0 })), None);
        assert_eq!(wanted(&json!({ "mode": "hours", "light": 0, "dark": 0 })), Some(true));
        assert_eq!(parts(&json!({ "system": false })), (false, true));
    }

    #[test]
    fn reads_the_night_light() {
        let mut d = vec![0u8; 43];
        (d[23], d[24]) = (0x10, 0);
        assert!(night_light(&d));
        d[23] = 0x15;
        assert!(!night_light(&d) && !night_light(&d[..20]));
    }

    /// In a throwaway key: the real theme is not touched.
    #[test]
    fn writes_the_theme_and_gives_the_accent_back() {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let path = format!("Software\\ToolityyTest\\lightswitch-{}", std::process::id());
        let (k, _) = hkcu.create_subkey(&path).unwrap();
        for (n, v) in [("AppsUseLightTheme", 0u32), ("SystemUsesLightTheme", 0), ("ColorPrevalence", 1)] {
            k.set_value(n, &v).unwrap();
        }
        let get = || ["AppsUseLightTheme", "SystemUsesLightTheme", "ColorPrevalence"].map(|n| k.get_value::<u32, _>(n).unwrap());
        assert_eq!(write(&k, true, false, true, false).unwrap(), (true, false));
        assert_eq!(get(), [1, 0, 1]);
        assert_eq!(write(&k, true, true, true, false).unwrap(), (true, true));
        assert_eq!(get(), [1, 1, 0]);
        assert_eq!(write(&k, true, true, true, true).unwrap(), (false, true));
        assert_eq!(write(&k, false, true, true, true).unwrap(), (true, false));
        assert_eq!(get(), [0, 0, 1]);
        hkcu.delete_subkey_all(&path).unwrap();
        let _ = hkcu.delete_subkey("Software\\ToolityyTest"); // only when empty
    }
}
