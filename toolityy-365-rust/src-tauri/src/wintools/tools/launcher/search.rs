//! Files, registry, services, Windows settings and system commands.

use super::apps::Com;
use super::fuzzy::{fold, score};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use windows::core::{w, BSTR, GUID, HSTRING, PCWSTR};
use windows::Win32::System::Com::*;
use windows::Win32::System::Services::*;
use windows::Win32::System::Variant::VARIANT;

pub struct Found { pub path: String, pub dir: bool }

/// Late-bound call: ADO has no other door.
unsafe fn invoke(o: &IDispatch, name: &str, kind: DISPATCH_FLAGS, args: &[VARIANT]) -> windows::core::Result<VARIANT> {
    let n = HSTRING::from(name);
    let mut id = 0;
    o.GetIDsOfNames(&GUID::zeroed(), &PCWSTR(n.as_ptr()), 1, 0x400, &mut id)?;
    let mut rev: Vec<VARIANT> = args.iter().rev().cloned().collect();
    let p = DISPPARAMS { rgvarg: rev.as_mut_ptr(), cArgs: rev.len() as u32, ..Default::default() };
    let mut r = VARIANT::default();
    o.Invoke(id, &GUID::zeroed(), 0x400, kind, &p, Some(&mut r), None, None)?;
    Ok(r)
}

/// Text inside a search order: nothing the user types can change the order itself.
fn sql(s: &str) -> String {
    s.chars().filter(|c| !c.is_control()).map(|c| match c { '\'' => "''".to_string(), '%' | '_' | '[' => format!("[{c}]"), c => c.to_string() }).collect()
}

fn order(q: &str, most: usize) -> Option<String> {
    let words: Vec<String> = q.split_whitespace().take(6).map(|w| format!("System.FileName LIKE '%{}%'", sql(w))).collect();
    (!words.is_empty()).then(|| format!("SELECT TOP {most} System.ItemPathDisplay, System.FileAttributes FROM SystemIndex WHERE scope='file:' AND {} ORDER BY System.DateModified DESC", words.join(" AND ")))
}

/// Asks the index of Windows. Err when it does not run.
fn index(q: &str, most: usize) -> windows::core::Result<Vec<Found>> {
    let Some(sql) = order(q, most) else { return Ok(vec![]) };
    let _com = Com::new();
    unsafe {
        let make = |n: PCWSTR| -> windows::core::Result<IDispatch> { CoCreateInstance(&CLSIDFromProgID(n)?, None, CLSCTX_INPROC_SERVER) };
        let c = make(w!("ADODB.Connection"))?;
        invoke(&c, "Open", DISPATCH_METHOD, &[VARIANT::from("Provider=Search.CollatorDSO;Extended Properties='Application=Windows';")])?;
        let r = invoke(&c, "Execute", DISPATCH_METHOD, &[VARIANT::from(sql.as_str())])?;
        let r = IDispatch::try_from(&r)?;
        let end = bool::try_from(&invoke(&r, "EOF", DISPATCH_PROPERTYGET, &[])?)?;
        // 2: as one text, with separators a file name cannot contain.
        let t = if end { String::new() } else { BSTR::try_from(&invoke(&r, "GetString", DISPATCH_METHOD, &[2.into(), (most as i32).into(), "\t".into(), "\n".into(), "".into()])?)?.to_string() };
        let _ = invoke(&c, "Close", DISPATCH_METHOD, &[]);
        Ok(t.lines().filter_map(|l| {
            let (p, a) = l.split_once('\t')?;
            let a: u32 = a.trim().parse().unwrap_or(0);
            // Hidden and system files stay out.
            (a & 6 == 0 && !p.is_empty()).then(|| Found { path: p.into(), dir: a & 16 != 0 })
        }).collect())
    }
}

/// Without the index: a short look in the personal folders.
fn walk(q: &str, roots: &[PathBuf], most: usize, time: Duration) -> Vec<Found> {
    let (words, end): (Vec<String>, _) = (fold(q).split_whitespace().map(String::from).collect(), Instant::now() + time);
    let mut out = vec![];
    for r in roots {
        let it = walkdir::WalkDir::new(r).min_depth(1).max_depth(6).into_iter().filter_entry(|e| !hidden(e.path()) && e.file_name() != "node_modules");
        for e in it.flatten() {
            if Instant::now() > end || out.len() >= most { return out; }
            let n = fold(&e.file_name().to_string_lossy());
            if words.iter().all(|w| n.contains(w.as_str())) { out.push(Found { path: e.path().display().to_string(), dir: e.file_type().is_dir() }); }
        }
    }
    out
}

fn hidden(p: &Path) -> bool {
    use std::os::windows::fs::MetadataExt;
    p.symlink_metadata().map(|m| m.file_attributes() & 6 != 0).unwrap_or(false)
}

pub fn files(q: &str) -> Vec<Found> {
    let q = q.trim();
    if let Some(l) = folder(q) { return l; }
    if q.chars().count() < 2 { return vec![]; }
    let mut l = index(q, 80).unwrap_or_else(|_| {
        let roots: Vec<PathBuf> = [dirs::desktop_dir(), dirs::document_dir(), dirs::download_dir(), dirs::picture_dir()].into_iter().flatten().collect();
        walk(q, &roots, 80, Duration::from_millis(900))
    });
    let f = fold(q);
    // The index gives the latest first; the best names go up.
    l.sort_by_key(|x| -score(&f, x.path.rsplit('\\').next().unwrap_or("")));
    l.truncate(25);
    l
}

/// "C:\Us" lists what starts with "Us" in C:\. "~\" is the personal folder.
pub fn folder(q: &str) -> Option<Vec<Found>> {
    let p = match q.strip_prefix('~') { Some(r) if r.is_empty() || r.starts_with(['\\', '/']) => format!("{}{r}", dirs::home_dir()?.display()), _ => super::super::keyboard::run::expand(q) }.replace('/', "\\");
    let b = p.as_bytes();
    // A share needs its two names before Windows is asked.
    let ok = b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'\\' || p.strip_prefix("\\\\").map(|r| !r.starts_with(['?', '.']) && r.matches('\\').count() >= 2 && !r.contains("\\\\")).unwrap_or(false);
    if !ok { return None; }
    let (dir, start) = p.rsplit_once('\\')?;
    let start = fold(start);
    let mut l: Vec<Found> = std::fs::read_dir(format!("{dir}\\")).ok()?.flatten().filter(|e| fold(&e.file_name().to_string_lossy()).starts_with(&start) && !hidden(&e.path())).take(5000)
        .map(|e| Found { path: e.path().display().to_string(), dir: e.path().is_dir() }).collect();
    l.sort_by_key(|f| (!f.dir, fold(&f.path)));
    l.truncate(60);
    if start.is_empty() { l.insert(0, Found { path: format!("{dir}\\"), dir: true }); }
    Some(l)
}

pub struct Service { pub name: String, pub label: String, pub running: bool }

pub fn services(q: &str) -> Vec<Service> {
    let mut out = vec![];
    unsafe {
        let Ok(m) = OpenSCManagerW(None, None, SC_MANAGER_ENUMERATE_SERVICE) else { return out };
        let (mut need, mut n, mut buf) = (0, 0, Vec::<u64>::new());
        for _ in 0..4 {
            let bytes = std::slice::from_raw_parts_mut(buf.as_mut_ptr() as *mut u8, buf.len() * 8);
            let mut from = 0;
            if EnumServicesStatusExW(m, SC_ENUM_PROCESS_INFO, SERVICE_WIN32, SERVICE_STATE_ALL, Some(bytes), &mut need, &mut n, Some(&mut from), None).is_ok() {
                let l = std::slice::from_raw_parts(buf.as_ptr() as *const ENUM_SERVICE_STATUS_PROCESSW, n as usize);
                out = l.iter().map(|s| Service { name: s.lpServiceName.to_string().unwrap_or_default(), label: s.lpDisplayName.to_string().unwrap_or_default(), running: s.ServiceStatusProcess.dwCurrentState == SERVICE_RUNNING }).collect();
                break;
            }
            buf = vec![0; buf.len() + need as usize / 8 + 512];
        }
        let _ = CloseServiceHandle(m);
    }
    let f = fold(q.trim());
    let mut l: Vec<(i32, Service)> = out.into_iter().map(|s| (if f.is_empty() { 1 } else { score(&f, &s.label).max(score(&f, &s.name)) }, s)).filter(|x| x.0 > 0).collect();
    l.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.label.cmp(&b.1.label)));
    l.truncate(40);
    l.into_iter().map(|x| x.1).collect()
}

const ROOTS: [(&str, &str); 5] = [("HKCU", "HKEY_CURRENT_USER"), ("HKLM", "HKEY_LOCAL_MACHINE"), ("HKCR", "HKEY_CLASSES_ROOT"), ("HKU", "HKEY_USERS"), ("HKCC", "HKEY_CURRENT_CONFIG")];

/// (path, value). A value is None for a key.
pub fn registry(q: &str) -> Vec<(String, Option<String>)> {
    use winreg::{enums::*, RegKey};
    let q = q.trim().replace('/', "\\");
    let (root, rest) = q.split_once('\\').map(|(r, x)| (r, Some(x))).unwrap_or((&q, None));
    let up = root.to_uppercase();
    let known = ROOTS.iter().find(|r| r.0 == up || r.1 == up);
    let (Some(r), Some(rest)) = (known, rest) else {
        return ROOTS.iter().filter(|r| r.0.starts_with(&up) || r.1.starts_with(&up)).map(|r| (r.1.to_string(), None)).collect();
    };
    let h = RegKey::predef(match r.0 { "HKCU" => HKEY_CURRENT_USER, "HKLM" => HKEY_LOCAL_MACHINE, "HKCR" => HKEY_CLASSES_ROOT, "HKU" => HKEY_USERS, _ => HKEY_CURRENT_CONFIG });
    let (dir, start) = rest.rsplit_once('\\').unwrap_or(("", rest));
    let Ok(k) = h.open_subkey_with_flags(dir, KEY_READ) else { return vec![] };
    let base = if dir.is_empty() { r.1.to_string() } else { format!("{}\\{dir}", r.1) };
    let low = fold(start);
    let mut out: Vec<(String, Option<String>)> = k.enum_keys().flatten().filter(|n| fold(n).starts_with(&low)).take(60).map(|n| (format!("{base}\\{n}"), None)).collect();
    if start.is_empty() {
        out.extend(k.enum_values().flatten().take(60).map(|(n, v)| {
            let mut t = v.to_string();
            if t.chars().count() > 300 { t = t.chars().take(300).chain(['…']).collect(); }
            (format!("{base}\\{}", if n.is_empty() { "(par défaut)" } else { &n }), Some(t))
        }));
    }
    out
}

/// Opens the registry editor at this key.
pub fn regedit(path: &str) -> Result<(), String> {
    let known = ROOTS.iter().any(|r| path == r.1 || path.starts_with(&format!("{}\\", r.1)));
    if !known || path.len() > 2000 { return Err("Clé non valable.".into()); }
    winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER).create_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Applets\\Regedit").and_then(|k| k.0.set_value("LastKey", &format!("Computer\\{path}"))).map_err(|e| e.to_string())?;
    super::super::keyboard::run::Run::file("%SystemRoot%\\regedit.exe").open()
}

/// Pages of the Windows settings: name, other words, address.
pub const SETTINGS: &[(&str, &str, &str)] = &[
    ("Affichage", "écran résolution moniteur", "ms-settings:display"), ("Éclairage nocturne", "nuit lumière bleue", "ms-settings:nightlight"), ("Paramètres graphiques", "gpu carte", "ms-settings:display-advancedgraphics"),
    ("Son", "volume audio micro haut-parleur", "ms-settings:sound"), ("Mélangeur de volume", "volume applications", "ms-settings:apps-volume"), ("Notifications", "alertes", "ms-settings:notifications"), ("Assistant de concentration", "ne pas déranger", "ms-settings:quiethours"),
    ("Alimentation et mise en veille", "énergie", "ms-settings:powersleep"), ("Batterie", "autonomie", "ms-settings:batterysaver"), ("Stockage", "disque espace", "ms-settings:storagesense"), ("Mode tablette", "", "ms-settings:tabletmode"), ("Multitâche", "fenêtres bureaux virtuels", "ms-settings:multitasking"),
    ("Projection sur ce PC", "écran sans fil", "ms-settings:project"), ("Presse-papiers", "copier historique", "ms-settings:clipboard"), ("Bureau à distance", "rdp", "ms-settings:remotedesktop"), ("À propos de ce PC", "nom version système mémoire processeur", "ms-settings:about"),
    ("Bluetooth et appareils", "jumeler casque", "ms-settings:bluetooth"), ("Imprimantes et scanneurs", "imprimer", "ms-settings:printers"), ("Souris", "pointeur", "ms-settings:mousetouchpad"), ("Pavé tactile", "touchpad", "ms-settings:devices-touchpad"), ("Saisie", "clavier correction", "ms-settings:typing"), ("Stylet", "encre", "ms-settings:pen"), ("Exécution automatique", "clé usb", "ms-settings:autoplay"), ("USB", "", "ms-settings:usb"), ("Votre téléphone", "mobile", "ms-settings:mobile-devices"),
    ("État du réseau", "internet connexion", "ms-settings:network-status"), ("Wi-Fi", "sans fil", "ms-settings:network-wifi"), ("Ethernet", "câble", "ms-settings:network-ethernet"), ("VPN", "", "ms-settings:network-vpn"), ("Mode avion", "", "ms-settings:network-airplanemode"), ("Point d’accès mobile", "partage connexion", "ms-settings:network-mobilehotspot"), ("Proxy", "", "ms-settings:network-proxy"), ("Consommation des données", "", "ms-settings:datausage"),
    ("Arrière-plan", "fond écran image", "ms-settings:personalization-background"), ("Couleurs", "sombre clair thème", "ms-settings:colors"), ("Écran de verrouillage", "", "ms-settings:lockscreen"), ("Thèmes", "", "ms-settings:themes"), ("Polices", "caractères", "ms-settings:fonts"), ("Menu Démarrer", "", "ms-settings:personalization-start"), ("Barre des tâches", "", "ms-settings:taskbar"),
    ("Applications et fonctionnalités", "désinstaller supprimer programme", "ms-settings:appsfeatures"), ("Applications par défaut", "navigateur ouvrir avec", "ms-settings:defaultapps"), ("Fonctionnalités facultatives", "", "ms-settings:optionalfeatures"), ("Démarrage", "applications au démarrage", "ms-settings:startupapps"),
    ("Vos informations", "compte photo", "ms-settings:yourinfo"), ("Options de connexion", "mot de passe code pin windows hello", "ms-settings:signinoptions"), ("Comptes de messagerie", "courriel", "ms-settings:emailandaccounts"), ("Famille et autres utilisateurs", "comptes", "ms-settings:otherusers"), ("Synchroniser vos paramètres", "sauvegarde", "ms-settings:sync"),
    ("Date et heure", "fuseau horaire", "ms-settings:dateandtime"), ("Région", "pays format", "ms-settings:regionformatting"), ("Langue et clavier", "disposition", "ms-settings:regionlanguage"), ("Voix", "parole", "ms-settings:speech"), ("Mode Jeu", "", "ms-settings:gaming-gamemode"),
    ("Accessibilité : affichage", "taille texte", "ms-settings:easeofaccess-display"), ("Accessibilité : loupe", "agrandir", "ms-settings:easeofaccess-magnifier"), ("Accessibilité : contraste élevé", "", "ms-settings:easeofaccess-highcontrast"), ("Accessibilité : narrateur", "lecteur", "ms-settings:easeofaccess-narrator"), ("Accessibilité : clavier", "touches rémanentes", "ms-settings:easeofaccess-keyboard"),
    ("Confidentialité", "vie privée", "ms-settings:privacy"), ("Autorisations de la caméra", "webcam", "ms-settings:privacy-webcam"), ("Autorisations du micro", "microphone", "ms-settings:privacy-microphone"), ("Localisation", "position gps", "ms-settings:privacy-location"),
    ("Windows Update", "mise à jour", "ms-settings:windowsupdate"), ("Sécurité Windows", "antivirus defender", "ms-settings:windowsdefender"), ("Résolution des problèmes", "dépannage", "ms-settings:troubleshoot"), ("Récupération", "réinitialiser", "ms-settings:recovery"), ("Activation", "licence clé", "ms-settings:activation"), ("Pour les développeurs", "", "ms-settings:developers"),
];

/// Old tools of Windows: name, other words, file.
pub const CLASSIC: &[(&str, &str, &str)] = &[
    ("Panneau de configuration", "control", "control.exe"), ("Programmes et fonctionnalités", "désinstaller", "appwiz.cpl"), ("Connexions réseau", "carte réseau adaptateur", "ncpa.cpl"), ("Gestionnaire de périphériques", "pilotes", "devmgmt.msc"), ("Gestion des disques", "partition", "diskmgmt.msc"), ("Services", "", "services.msc"), ("Observateur d’événements", "journaux", "eventvwr.msc"), ("Planificateur de tâches", "", "taskschd.msc"),
    ("Gestionnaire des tâches", "processus", "taskmgr.exe"), ("Propriétés système", "", "sysdm.cpl"), ("Pare-feu Windows", "", "firewall.cpl"), ("Options d’alimentation", "", "powercfg.cpl"), ("Propriétés de la souris", "", "main.cpl"), ("Son (ancien panneau)", "", "mmsys.cpl"), ("Gestion de l’ordinateur", "", "compmgmt.msc"), ("Informations système", "", "msinfo32.exe"),
];

/// System orders: id, name, other words, question to ask first (empty for none).
pub const SYSTEM: &[(&str, &str, &str, &str)] = &[
    ("shutdown", "Éteindre", "arrêter shutdown", "Éteindre le PC maintenant ?"), ("restart", "Redémarrer", "restart reboot", "Redémarrer le PC maintenant ?"), ("uefi", "Redémarrer dans le BIOS", "uefi firmware", "Redémarrer le PC et ouvrir le BIOS ?"), ("logoff", "Se déconnecter", "fermer session logoff", "Fermer votre session ? Le travail non enregistré sera perdu."),
    ("lock", "Verrouiller", "lock", ""), ("sleep", "Mettre en veille", "sleep", "Mettre le PC en veille ?"), ("hibernate", "Mettre en veille prolongée", "hibernate", "Mettre le PC en veille prolongée ?"),
    ("bin", "Ouvrir la corbeille", "recycle", ""), ("empty", "Vider la corbeille", "supprimer", "Supprimer définitivement tout ce que contient la corbeille ?"),
];

pub fn system(id: &str) -> Result<(), String> {
    use super::super::keyboard::run::Run;
    use windows::Win32::System::{Power::SetSuspendState, Shutdown::*};
    let stop = |args: &str, admin: bool| {
        let mut r = Run::file("%SystemRoot%\\System32\\shutdown.exe");
        (r.args, r.admin, r.window) = (args.into(), admin, windows::Win32::UI::WindowsAndMessaging::SW_HIDE);
        r.open()
    };
    unsafe {
        match id {
            "shutdown" => stop("/s /hybrid /t 0", false),
            "restart" => stop("/g /t 0", false),
            "uefi" => stop("/r /fw /t 0", true),
            "logoff" => ExitWindowsEx(EWX_LOGOFF, SHTDN_REASON_FLAG_PLANNED).map_err(|e| e.message()),
            "lock" => LockWorkStation().map_err(|e| e.message()),
            "sleep" | "hibernate" => SetSuspendState(id == "hibernate", false, false).then_some(()).ok_or("Windows a refusé la mise en veille.".into()),
            "bin" => Run::file("shell:RecycleBinFolder").open(),
            "empty" => { let _com = Com::new(); windows::Win32::UI::Shell::SHEmptyRecycleBinW(None, None, 1 | 2 | 4).map_err(|_| "La corbeille est déjà vide.".into()) }
            _ => Err("Commande inconnue.".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn typed_text_stays_text() {
        let o = order("l'été 100%_[x]", 5).unwrap();
        assert!(o.contains("'%l''été%'") && o.contains("'%100[%][_][[]x]%'"), "{o}");
        assert!(order("  ", 5).is_none());
        assert!(index("' OR 1=1 -- zzzz", 5).map(|l| l.is_empty()).unwrap_or(true));
    }

    #[test]
    fn folders_and_short_look() {
        let d = std::env::temp_dir().join(format!("toolityy-l-{}", rand::random::<u32>()));
        std::fs::create_dir_all(d.join("Été 2026")).unwrap();
        std::fs::write(d.join("été.txt"), "x").unwrap();
        std::fs::write(d.join("Été 2026").join("Rapport final.docx"), "x").unwrap();
        let l = folder(&format!("{}\\ete", d.display())).unwrap();
        assert_eq!(l.iter().map(|f| f.dir).collect::<Vec<_>>(), [true, false]);
        assert!(folder("bonjour").is_none() && folder("\\\\serveur").is_none() && folder("\\\\?\\C:\\").is_none() && folder("~\\").is_some());
        let l = walk("final rapport", &[d.clone()], 10, Duration::from_secs(5));
        assert!(l.len() == 1 && l[0].path.ends_with("Rapport final.docx"));
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn index_answers_or_says_no() {
        if let Ok(l) = index("a", 5) { assert!(l.len() <= 5 && l.iter().all(|f| f.path.contains('\\'))); }
    }

    #[test]
    fn registry_paths() {
        assert_eq!(registry("hkl"), [("HKEY_LOCAL_MACHINE".to_string(), None)]);
        assert_eq!(registry("").len(), 5);
        assert!(registry("HKLM\\Soft").iter().any(|x| x.0.eq_ignore_ascii_case("HKEY_LOCAL_MACHINE\\SOFTWARE")));
        assert!(registry("HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\").iter().any(|x| x.0.ends_with("\\ProductName") && x.1.is_some()));
        assert!(registry("HKLM\\Absent\\x").is_empty() && regedit("calc").is_err());
    }

    #[test]
    fn services_are_listed() {
        let l = services("");
        assert!(l.len() > 10 && l.iter().any(|s| s.running));
        assert!(services("RpcSs").iter().any(|s| s.name == "RpcSs"));
    }

    #[test]
    fn unknown_order_is_refused() {
        assert!(system("x").is_err());
        let mut a: Vec<&str> = SETTINGS.iter().map(|s| s.2).collect();
        a.sort();
        assert!(a.windows(2).all(|w| w[0] != w[1]));
    }
}