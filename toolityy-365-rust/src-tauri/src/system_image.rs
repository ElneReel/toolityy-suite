//! Full copy of the running Windows (system, sessions, programs, files) into a
//! WIM file, with a script that reinstalls it from a Windows setup USB key.
//!
//! Windows' own tools do the work: a volume snapshot gives a frozen view of C:,
//! DISM captures it. Nothing here ever erases a disk: only the generated
//! script does, once started by hand outside of Windows.

mod cloud;
mod wim_check;

use crate::elevated::Reporter;
use crate::file_recovery::{drive_letter, real_drive_letter};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

const PERSONAL: [&str; 6] = ["Desktop", "Documents", "Downloads", "Music", "Pictures", "Videos"];

/// Folders of "Program Files" that Windows or many programs rely on.
const WINDOWS_PROGRAMS: [&str; 13] = [
    "common files",
    "dotnet",
    "internet explorer",
    "microsoft",
    "microsoft.net",
    "microsoft update health tools",
    "modifiablewindowsapps",
    "msbuild",
    "packagemanagement",
    "reference assemblies",
    "uninstall information",
    "windowsapps",
    "windowspowershell",
];

const STANDARD_ROOT: [&str; 13] = [
    "$recycle.bin",
    "$winreagent",
    "$windows.~bt",
    "$windows.~ws",
    "config.msi",
    "documents and settings",
    "perflogs",
    "program files",
    "program files (x86)",
    "programdata",
    "recovery",
    "system volume information",
    "windows",
];

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageOptions {
    pub dest: String,
    pub keep_files: bool,
    pub keep_programs: bool,
    /// Names of folders at the root of C: to leave out.
    #[serde(default)]
    pub skip_root: Vec<String>,
    #[serde(default)]
    pub max_compression: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageDrive {
    letter: String,
    label: String,
    fs: String,
    free: u64,
    usable: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImagePreflight {
    system_drive: String,
    used: u64,
    root_folders: Vec<String>,
    program_folders: Vec<String>,
    drives: Vec<ImageDrive>,
}

fn is_link(meta: &fs::Metadata) -> bool {
    crate::pc_care::is_reparse(meta)
}

fn real_subdirs(dir: &Path) -> Vec<String> {
    let mut v: Vec<String> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| fs::symlink_metadata(e.path()).map(|m| m.is_dir() && !is_link(&m)).unwrap_or(false))
        .map(|e| e.file_name().to_string_lossy().to_string())
        .collect();
    v.sort_by_key(|s| s.to_lowercase());
    v
}

fn system_drive() -> Result<char, String> {
    drive_letter(&crate::elevated::system_dir().to_string_lossy()).map_err(|_| "Disque système introuvable.".to_string())
}

fn other_root_folders(root: &Path) -> Vec<String> {
    real_subdirs(root)
        .into_iter()
        .filter(|n| {
            let l = n.to_lowercase();
            l != "users" && !STANDARD_ROOT.contains(&l.as_str())
        })
        .collect()
}

fn third_party_programs(root: &Path) -> Vec<String> {
    let mut out = Vec::new();
    for base in ["Program Files", "Program Files (x86)"] {
        for n in real_subdirs(&root.join(base)) {
            let l = n.to_lowercase();
            if !l.starts_with("windows ") && !WINDOWS_PROGRAMS.contains(&l.as_str()) {
                out.push(format!("{}\\{}", base, n));
            }
        }
    }
    out
}

pub fn preflight() -> Result<ImagePreflight, String> {
    let sys = system_drive()?;
    let root = PathBuf::from(format!("{}:\\", sys));
    let mut used = 0;
    let mut drives = Vec::new();
    for d in sysinfo::Disks::new_with_refreshed_list().list() {
        let Ok(l) = drive_letter(&d.mount_point().to_string_lossy()) else { continue };
        if l == sys {
            used = d.total_space().saturating_sub(d.available_space());
            continue;
        }
        let fs = d.file_system().to_string_lossy().to_uppercase();
        drives.push(ImageDrive {
            letter: format!("{}:", l),
            label: d.name().to_string_lossy().to_string(),
            usable: matches!(fs.as_str(), "NTFS" | "EXFAT"),
            fs,
            free: d.available_space(),
        });
    }
    Ok(ImagePreflight {
        system_drive: format!("{}:", sys),
        used,
        root_folders: other_root_folders(&root),
        program_folders: third_party_programs(&root),
        drives,
    })
}

/// Paths to leave out, relative to the root of the captured volume.
fn exclusions(root: &Path, opt: &ImageOptions) -> Vec<String> {
    let mut out: Vec<String> = [
        "$ntfs.log",
        "hiberfil.sys",
        "pagefile.sys",
        "swapfile.sys",
        "DumpStack.log.tmp",
        "System Volume Information",
        "$Recycle.Bin",
        "RECYCLER",
        "$WinREAgent",
        "Windows\\CSC",
        "Windows\\SoftwareDistribution\\Download",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    for user in real_subdirs(&root.join("Users")) {
        let home = root.join("Users").join(&user);
        for d in real_subdirs(&home) {
            if !opt.keep_files && PERSONAL.iter().any(|p| p.eq_ignore_ascii_case(&d)) {
                out.push(format!("Users\\{}\\{}", user, d));
            }
        }
    }
    // Copied apart: see "cloud".
    out.extend(cloud::roots(root));
    if !opt.keep_programs {
        out.extend(third_party_programs(root));
    }
    // Only names really offered to the user: "Windows" can never get in.
    out.extend(other_root_folders(root).into_iter().filter(|n| opt.skip_root.contains(n)));
    out.into_iter().map(|p| format!("\\{}", p)).collect()
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LeftOutReport {
    /// Whole folders and system files.
    items: Vec<cloud::LeftOut>,
    /// Items of the synchronised folders that are not on this PC, the first ones.
    online: Vec<cloud::LeftOut>,
    online_count: usize,
    online_bytes: u64,
    /// Files of the synchronised folders that will be copied beside the image.
    local_count: usize,
    local_bytes: u64,
}

fn why(path: &str) -> &'static str {
    match path.trim_start_matches('\\').split('\\').next().unwrap_or("").to_lowercase().as_str() {
        "$recycle.bin" | "recycler" => "corbeille",
        "windows" | "$winreagent" => "fichiers temporaires de Windows",
        "users" => "fichiers personnels non cochés",
        "program files" | "program files (x86)" => "logiciel non coché",
        "$ntfs.log" | "hiberfil.sys" | "pagefile.sys" | "swapfile.sys" | "dumpstack.log.tmp" | "system volume information" => "recréé par Windows",
        _ => "dossier non coché",
    }
}

/// Synchronised folders to copy apart: they are personal files.
fn cloud_scan(root: &Path, opt: &ImageOptions) -> cloud::Scan {
    let mut s = cloud::Scan::default();
    if opt.keep_files {
        for r in cloud::roots(root) {
            // Not inside a folder of the disk that was not ticked.
            if !opt.skip_root.iter().any(|k| r.split('\\').next() == Some(k)) {
                cloud::scan(root, &r, &mut s);
            }
        }
    }
    s
}

fn left_out(root: &Path, opt: &ImageOptions, scan: &cloud::Scan) -> Vec<cloud::LeftOut> {
    let clouds: Vec<String> = cloud::roots(root).into_iter().map(|r| format!("\\{r}")).collect();
    exclusions(root, opt)
        .into_iter()
        .filter(|p| !opt.keep_files || !clouds.contains(p))
        .filter(|p| root.join(p.trim_start_matches('\\')).symlink_metadata().is_ok())
        .map(|p| cloud::LeftOut { reason: why(&p).into(), path: p, size: 0 })
        .chain(scan.left.iter().cloned())
        .collect()
}

/// Everything the image will not contain, before it is made.
#[tauri::command]
pub async fn image_left_out(options: ImageOptions) -> Result<LeftOutReport, String> {
    tauri::async_runtime::spawn_blocking(move || preview_left_out(options)).await.map_err(|e| e.to_string())?
}

fn preview_left_out(opt: ImageOptions) -> Result<LeftOutReport, String> {
    let root = PathBuf::from(format!("{}:\\", system_drive()?));
    let mut scan = cloud_scan(&root, &opt);
    let online = std::mem::take(&mut scan.left);
    let mut items = left_out(&root, &opt, &scan);
    if opt.keep_files {
        // Folders of this session that were moved to another disk.
        for (name, p) in [
            ("Bureau", dirs::desktop_dir()),
            ("Documents", dirs::document_dir()),
            ("Téléchargements", dirs::download_dir()),
            ("Images", dirs::picture_dir()),
            ("Musique", dirs::audio_dir()),
            ("Vidéos", dirs::video_dir()),
        ] {
            if let Some(p) = p.filter(|p| !p.starts_with(&root)) {
                items.push(cloud::LeftOut { path: p.to_string_lossy().into(), reason: format!("votre dossier {name} est sur un autre disque"), size: 0 });
            }
        }
    }
    Ok(LeftOutReport {
        items,
        online_count: online.len(),
        online_bytes: online.iter().map(|x| x.size).sum(),
        online: online.into_iter().take(3000).collect(),
        local_count: scan.files.len(),
        local_bytes: scan.bytes,
    })
}

fn left_out_text(all: &[cloud::LeftOut]) -> String {
    let mut t = String::from("\u{FEFF}Ce que cette copie ne contient pas\r\n\r\n");
    for x in all {
        t.push_str(&format!("{}  ({})\r\n", x.path, x.reason));
    }
    t
}

fn config_file(excluded: &[String]) -> Vec<u8> {
    let txt = format!(
        "[ExclusionList]\r\n{}\r\n\r\n[CompressionExclusionList]\r\n*.mp3\r\n*.zip\r\n*.cab\r\n\\WINDOWS\\inf\\*.pnf\r\n",
        excluded.join("\r\n")
    );
    if txt.is_ascii() {
        txt.into_bytes()
    } else {
        let mut b = vec![0xFF, 0xFE];
        b.extend(txt.encode_utf16().flat_map(|u| u.to_le_bytes()));
        b
    }
}

/// Last percentage printed by DISM, as in "[=====      12.0%      ]".
fn last_percent(txt: &str) -> Option<f64> {
    let end = txt.rfind('%')?;
    let start = txt[..end].rfind(|c: char| !c.is_ascii_digit() && c != '.').map(|i| i + 1).unwrap_or(0);
    txt[start..end].parse().ok()
}

fn restore_script(min_gb: u64) -> String {
    RESTORE_CMD.replace("@MIN_GB@", &min_gb.to_string()).replace("\r\n", "\n").replace('\n', "\r\n")
}

const RESTORE_CMD: &str = include_str!("../resources/restaurer.cmd");

const README: &str = "IMAGE SYSTEME TOOLITYY SUITE
============================

Contenu
- systeme.wim    : la copie de Windows (comptes, reglages, et selon vos choix logiciels et fichiers)
- RESTAURER.cmd  : reinstalle cette copie sur un disque
- LISEZMOI.txt   : ce fichier

ATTENTION
- Cette image n'est PAS chiffree. Elle contient vos comptes et vos donnees : gardez le disque en lieu sur.
- La restauration EFFACE ENTIEREMENT le disque choisi.
- Une image jamais testee n'est pas une sauvegarde sure : gardez aussi une copie separee de vos fichiers importants.
- Les fichiers OneDrive (ou autre cloud) presents sur le PC sont dans le dossier Fichiers-cloud, a cote
  de l'image. Apres la restauration, copiez le contenu de Fichiers-cloud a la racine de C: (Users sur Users).
- Les fichiers qui etaient seulement en ligne ne sont pas copies : voir NON-COPIE.txt.

Restaurer
1. Sur un PC, creez une cle USB d'installation de Windows avec l'outil officiel de Microsoft
   (meme version de Windows que l'image, ou plus recente).
2. Branchez le disque qui contient ce dossier, puis demarrez le PC sur la cle USB.
3. Au premier ecran d'installation, appuyez sur Maj+F10 (parfois Maj+Fn+F10).
4. Tapez  notepad  puis Fichier > Ouvrir pour reperer la lettre du disque de l'image.
5. Lancez le script, par exemple :  E:\\NomDuDossier\\RESTAURER.cmd
6. Choisissez le disque a effacer, puis tapez EFFACER.

Bon a savoir
- Prevu pour le meme PC, ou le meme PC avec un nouveau disque. Sur un autre PC, Windows peut
  demander une nouvelle activation et des pilotes.
- Le disque de destination doit etre assez grand pour toutes les donnees de l'image.
- BitLocker n'est pas actif apres la restauration : reactivez-le si vous l'utilisiez.
- L'environnement de depannage de Windows (WinRE) n'est pas recree.
";

#[cfg(target_os = "windows")]
mod win {
    use super::*;
    use crate::elevated::{system_tool, CANCELLED};
    use std::io::Read;
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    const NO_WINDOW: u32 = 0x0800_0000;

    fn powershell(script: &str) -> Result<String, String> {
        let out = Command::new(system_tool("WindowsPowerShell\\v1.0\\powershell.exe"))
            .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script])
            .creation_flags(NO_WINDOW)
            .stdin(Stdio::null())
            .output()
            .map_err(|e| e.to_string())?;
        let txt = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if out.status.success() {
            Ok(txt)
        } else {
            Err(format!("{} {}", txt, String::from_utf8_lossy(&out.stderr).trim()))
        }
    }

    /// Frozen view of the system volume, removed when dropped.
    struct Snapshot {
        id: String,
        link: PathBuf,
    }

    impl Snapshot {
        fn create(letter: char) -> Result<Self, String> {
            let out = powershell(&format!(
                "$ErrorActionPreference='Stop'; $r=Invoke-CimMethod -ClassName Win32_ShadowCopy -MethodName Create -Arguments @{{Volume='{}:\\';Context='ClientAccessible'}}; if($r.ReturnValue -ne 0){{Write-Output ('code '+$r.ReturnValue); exit 1}}; $s=Get-CimInstance Win32_ShadowCopy | Where-Object ID -eq $r.ShadowID; Write-Output ($s.ID+'|'+$s.DeviceObject)",
                letter
            ))
            .map_err(|e| format!("Windows n’a pas pu créer l’instantané du disque : {}", e))?;
            let (id, device) = out.lines().last().unwrap_or("").split_once('|').ok_or("Instantané introuvable.")?;
            if id.len() != 38 || !id.bytes().all(|b| b.is_ascii_hexdigit() || b"{}-".contains(&b)) {
                return Err("Identifiant d’instantané inattendu.".into());
            }
            // Inside the Windows folder, where only administrators can write.
            let win = crate::elevated::system_dir().parent().ok_or("Dossier Windows introuvable")?.to_path_buf();
            let snap = Snapshot { id: id.into(), link: win.join(format!("toolityy_{:08x}", rand::random::<u32>())) };
            std::os::windows::fs::symlink_dir(format!("{}\\", device.trim()), &snap.link)
                .map_err(|e| format!("Accès à l’instantané impossible : {}", e))?;
            Ok(snap)
        }
    }

    impl Drop for Snapshot {
        fn drop(&mut self) {
            // remove_dir on a link removes the link, never what it points to.
            if fs::symlink_metadata(&self.link).map(|m| is_link(&m)).unwrap_or(false) {
                let _ = fs::remove_dir(&self.link);
            }
            let _ = powershell(&format!(
                "Get-CimInstance Win32_ShadowCopy | Where-Object ID -eq '{}' | Remove-CimInstance",
                self.id
            ));
        }
    }

    fn same_physical_disk(a: char, b: char) -> bool {
        powershell(&format!(
            "$ErrorActionPreference='Stop'; (Get-Partition -DriveLetter {}).DiskNumber -eq (Get-Partition -DriveLetter {}).DiskNumber",
            a, b
        ))
        .map(|s| s.eq_ignore_ascii_case("true"))
        .unwrap_or(false)
    }

    fn run_dism(args: &[String], rep: &Reporter) -> Result<(), String> {
        let mut child = Command::new(system_tool("dism.exe"))
            .args(args)
            .creation_flags(NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("DISM introuvable : {}", e))?;
        let log = Arc::new(Mutex::new(String::new()));
        let mut out = child.stdout.take().ok_or("Sortie DISM indisponible")?;
        let sink = log.clone();
        let reader = std::thread::spawn(move || {
            let mut b = [0u8; 4096];
            while let Ok(n) = out.read(&mut b) {
                if n == 0 {
                    break;
                }
                sink.lock().unwrap_or_else(|e| e.into_inner()).push_str(&String::from_utf8_lossy(&b[..n]));
            }
        });
        let status = loop {
            if let Some(s) = child.try_wait().map_err(|e| e.to_string())? {
                break s;
            }
            if rep.cancelled() {
                let _ = child.kill();
                let _ = child.wait();
                return Err(CANCELLED.into());
            }
            if let Some(p) = last_percent(&log.lock().unwrap_or_else(|e| e.into_inner())) {
                rep.set(p.min(99.0), "Copie du système en cours. Vous pouvez continuer à utiliser le PC.");
            }
            std::thread::sleep(Duration::from_millis(700));
        };
        let _ = reader.join();
        if status.success() {
            return Ok(());
        }
        let txt = log.lock().unwrap_or_else(|e| e.into_inner());
        let detail: Vec<&str> =
            txt.lines().map(str::trim).filter(|l| !l.is_empty() && !l.contains('%') && !l.contains("dism.log")).collect();
        let tail = detail[detail.len().saturating_sub(3)..].join(" ");
        Err(format!("La copie a échoué. {}", tail))
    }

    const CLOUD_DIR: &str = "Fichiers-cloud";

    /// Windows itself finds the copy in the finished file.
    fn dism_reads(wim: &Path) -> bool {
        Command::new(system_tool("dism.exe"))
            .args(["/English", "/Get-ImageInfo", "/Index:1"])
            .arg(format!("/ImageFile:{}", wim.display()))
            .creation_flags(NO_WINDOW)
            .stdin(Stdio::null())
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }

    pub fn capture(opt: ImageOptions, rep: &Reporter) -> Result<serde_json::Value, String> {
        let sys = system_drive()?;
        let base = PathBuf::from(&opt.dest);
        let dest_letter = real_drive_letter(&base)?;
        if dest_letter == sys || same_physical_disk(sys, dest_letter) {
            return Err("L’image doit être créée sur un autre disque physique que celui de Windows.".into());
        }
        let info = preflight()?;
        let drive = info
            .drives
            .iter()
            .find(|d| d.letter.starts_with(dest_letter))
            .ok_or("Disque de destination introuvable.")?;
        if !drive.usable {
            return Err(format!("Le disque {} est en {} : il faut du NTFS ou de l’exFAT.", drive.letter, drive.fs));
        }
        if opt.keep_files && opt.keep_programs && opt.skip_root.is_empty() && drive.free < info.used / 2 {
            return Err("Espace libre insuffisant sur le disque de destination.".into());
        }

        let root = PathBuf::from(format!("{}:\\", sys));
        let excluded = exclusions(&root, &opt);
        rep.set(-1.0, "Recherche des fichiers OneDrive présents sur ce PC…");
        let scan = cloud_scan(&root, &opt);
        if scan.bytes > drive.free {
            return Err("Espace libre insuffisant sur le disque de destination pour les fichiers OneDrive de ce PC.".into());
        }
        let mut left = left_out(&root, &opt, &scan);
        let dir = base.join(format!("Toolityy-Image-{}", chrono::Local::now().format("%Y-%m-%d_%Hh%M%S")));
        fs::create_dir(&dir).map_err(|e| format!("Création du dossier impossible : {}", e))?;
        let (wim, cfg) = (dir.join("systeme.wim"), dir.join("exclusions.ini"));
        let res = (|| {
            fs::write(&cfg, config_file(&excluded)).map_err(|e| e.to_string())?;
            let failed = cloud::copy(&scan.files, &dir.join(CLOUD_DIR), &mut |done, p| {
                rep.set(done as f64 * 100.0 / scan.bytes.max(1) as f64, format!("Copie des fichiers OneDrive : {}", p.file_name().unwrap_or_default().to_string_lossy()));
                rep.check()
            })?;
            let cloud_failed = failed.len();
            left.extend(failed);
            fs::write(dir.join("NON-COPIE.txt"), left_out_text(&left)).map_err(|e| e.to_string())?;
            rep.set(-1.0, "Création de l’instantané du disque…");
            let snap = Snapshot::create(sys)?;
            rep.check()?;
            rep.set(0.0, "Analyse des fichiers…");
            // /NoRpFix keeps the links of Windows as they are; without it DISM
            // drops those pointing outside the captured folder.
            run_dism(
                &[
                    "/English".into(),
                    "/Capture-Image".into(),
                    format!("/ImageFile:{}", wim.display()),
                    format!("/CaptureDir:{}\\", snap.link.display()),
                    "/Name:Toolityy".into(),
                    format!("/ConfigFile:{}", cfg.display()),
                    format!("/Compress:{}", if opt.max_compression { "max" } else { "fast" }),
                    "/CheckIntegrity".into(),
                    "/NoRpFix".into(),
                ],
                rep,
            )?;
            drop(snap);
            let size = fs::metadata(&wim).map_err(|_| "Image absente après la copie.".to_string())?.len();
            let mut verdict = wim_check::check(&wim, &mut |pct| {
                rep.set(pct, "Vérification de l’image. Vous pouvez continuer à utiliser le PC.");
                rep.check()
            })?;
            if verdict == wim_check::Verdict::Good && !dism_reads(&wim) {
                verdict = wim_check::Verdict::Damaged("Windows n’arrive pas à relire l’image.".into());
            }
            let (verified, note) = match verdict {
                wim_check::Verdict::Good => ("ok", String::new()),
                wim_check::Verdict::Damaged(t) => ("damaged", t),
                wim_check::Verdict::Unknown(t) => ("unknown", t),
            };
            fs::write(dir.join("RESTAURER.cmd"), restore_script(info.used / 1_000_000_000 + 5)).map_err(|e| e.to_string())?;
            fs::write(dir.join("LISEZMOI.txt"), README.replace("\r\n", "\n").replace('\n', "\r\n"))
                .map_err(|e| e.to_string())?;
            Ok(serde_json::json!({
                "folder": dir.to_string_lossy(),
                "size": size,
                "excluded": excluded,
                "verified": verified,
                "verifyNote": note,
                "cloudCopied": scan.files.len() - cloud_failed,
                "cloudFailed": cloud_failed,
                "unsureExclusions": excluded.iter().any(|e| !e.is_ascii()),
            }))
        })();
        let _ = fs::remove_file(&cfg);
        if res.is_err() {
            // Only our own files, in the folder created above.
            for f in ["systeme.wim", "RESTAURER.cmd", "LISEZMOI.txt", "NON-COPIE.txt"] {
                let _ = fs::remove_file(dir.join(f));
            }
            let _ = fs::remove_dir_all(dir.join(CLOUD_DIR));
            let _ = fs::remove_dir(&dir);
        }
        res
    }
}

pub fn job_capture(payload: serde_json::Value, rep: &Reporter) -> Result<serde_json::Value, String> {
    let opt: ImageOptions = serde_json::from_value(payload).map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    return win::capture(opt, rep);
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (opt, rep, config_file(&[]), last_percent(""), restore_script(0), README, real_drive_letter(Path::new("/")));
        Err("Disponible sur Windows uniquement.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn opts(keep_files: bool, keep_programs: bool, skip: &[&str]) -> ImageOptions {
        ImageOptions {
            dest: String::new(),
            keep_files,
            keep_programs,
            skip_root: skip.iter().map(|s| s.to_string()).collect(),
            max_compression: false,
        }
    }

    // Windows paths; the feature itself refuses to start on other systems.
    #[cfg(windows)]
    #[test]
    fn exclusions_follow_the_choices_and_never_touch_windows() {
        let r = std::env::temp_dir().join(format!("toolityy_img_{}", std::process::id()));
        for d in [
            "Windows/System32",
            "Users/Zoé/Documents",
            "Users/Zoé/AppData",
            "Users/Zoé/OneDrive - École",
            "Program Files/VideoLAN",
            "Program Files/Windows Defender",
            "Program Files/Common Files",
            "Program Files (x86)/Microsoft/EdgeWebView",
            "Films",
        ] {
            fs::create_dir_all(r.join(d)).unwrap();
        }
        let has = |v: &[String], s: &str| v.iter().any(|x| x == s);
        let all = exclusions(&r, &opts(true, true, &[]));
        assert!(has(&all, "\\pagefile.sys") && has(&all, "\\Users\\Zoé\\OneDrive - École"));
        assert!(!has(&all, "\\Users\\Zoé\\Documents") && !has(&all, "\\Program Files\\VideoLAN") && !has(&all, "\\Films"));

        // The cloud folder is copied apart: it is announced only when it is not.
        let said = |o: &ImageOptions| left_out(&r, o, &cloud_scan(&r, o)).iter().any(|x| x.path.contains("OneDrive"));
        assert!(!said(&opts(true, true, &[])) && said(&opts(false, true, &[])));
        fs::write(r.join("Users/Zoé/OneDrive - École/a.txt"), b"abc").unwrap();
        assert_eq!((cloud_scan(&r, &opts(true, true, &[])).bytes, cloud_scan(&r, &opts(false, true, &[])).bytes), (3, 0));

        let min = exclusions(&r, &opts(false, false, &["Films", "Windows", "Users", "..\\x"]));
        assert!(has(&min, "\\Users\\Zoé\\Documents") && has(&min, "\\Program Files\\VideoLAN") && has(&min, "\\Films"));
        for keep in ["\\Windows", "\\Users", "\\..\\x", "\\Users\\Zoé\\AppData", "\\Program Files\\Windows Defender", "\\Program Files\\Common Files", "\\Program Files (x86)\\Microsoft"] {
            assert!(!has(&min, keep), "{keep}");
        }
        let _ = fs::remove_dir_all(&r);
    }

    #[test]
    fn dism_progress() {
        assert_eq!(last_percent("[=   3.0%   ]\r[==   12.5%   ]"), Some(12.5));
        assert_eq!(last_percent("[====100.0%====]"), Some(100.0));
        assert_eq!(last_percent("Deployment Image"), None);
    }

    #[test]
    fn restore_script_is_plain_ascii_with_windows_line_ends() {
        let s = restore_script(120);
        assert!(s.is_ascii() && README.is_ascii(), "the setup console may not know accents");
        assert!(!s.contains("@MIN_GB@") && s.contains("120"));
        assert_eq!(s.matches('\n').count(), s.matches("\r\n").count());
        let pos = |t: &str| s.find(t).unwrap_or_else(|| panic!("{t}"));
        assert!(pos("MiniNT") < pos("EFFACER") && pos("\"%OK%\"==\"EFFACER\"") < pos("echo clean"));
    }

    #[test]
    fn config_encoding() {
        assert!(config_file(&["\\a".into()]).starts_with(b"[ExclusionList]\r\n\\a\r\n"));
        assert!(config_file(&["\\é".into()]).starts_with(&[0xFF, 0xFE]));
    }
}
