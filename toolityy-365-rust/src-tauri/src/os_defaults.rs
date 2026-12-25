use serde::Serialize;
use std::process::Command;

#[derive(Debug, Clone, Serialize)]
pub struct SupportedExt {
    pub ext: &'static str,
    pub cat: &'static str,
    pub desc: &'static str,
}

pub fn supported_extensions() -> Vec<SupportedExt> {
    vec![
        SupportedExt { ext: ".pdf", cat: "pdf", desc: "Document PDF — Toolityy Suite" },
        SupportedExt { ext: ".docx", cat: "docs", desc: "Document Word — Toolityy Suite" },
        SupportedExt { ext: ".rtf", cat: "docs", desc: "Document RTF — Toolityy Suite" },
        SupportedExt { ext: ".txt", cat: "docs", desc: "Document Texte — Toolityy Suite" },
        SupportedExt { ext: ".md", cat: "docs", desc: "Document Markdown — Toolityy Suite" },
        SupportedExt { ext: ".xlsx", cat: "sheets", desc: "Classeur Excel — Toolityy Suite" },
        SupportedExt { ext: ".csv", cat: "sheets", desc: "Tableau CSV — Toolityy Suite" },
        SupportedExt { ext: ".pptx", cat: "slides", desc: "Diaporama — Toolityy Suite" },
        SupportedExt { ext: ".eml", cat: "mail", desc: "Message E-mail — Toolityy Suite" },
        SupportedExt { ext: ".ics", cat: "cal", desc: "Calendrier — Toolityy Suite" },
        SupportedExt { ext: ".vcf", cat: "people", desc: "Fiche Contact — Toolityy Suite" },
        SupportedExt { ext: ".png", cat: "image", desc: "Image PNG — Toolityy Suite" },
        SupportedExt { ext: ".jpg", cat: "image", desc: "Image JPEG — Toolityy Suite" },
        SupportedExt { ext: ".jpeg", cat: "image", desc: "Image JPEG — Toolityy Suite" },
        SupportedExt { ext: ".webp", cat: "image", desc: "Image WebP — Toolityy Suite" },
        SupportedExt { ext: ".gif", cat: "image", desc: "Image GIF — Toolityy Suite" },
        SupportedExt { ext: ".bmp", cat: "image", desc: "Image Bitmap — Toolityy Suite" },
        SupportedExt { ext: ".svg", cat: "image", desc: "Image SVG — Toolityy Suite" },
        SupportedExt { ext: ".ico", cat: "image", desc: "Icône — Toolityy Suite" },
        SupportedExt { ext: ".avif", cat: "image", desc: "Image AVIF — Toolityy Suite" },
        SupportedExt { ext: ".heic", cat: "image", desc: "Photo HEIC — Toolityy Suite" },
        SupportedExt { ext: ".heif", cat: "image", desc: "Photo HEIF — Toolityy Suite" },
        SupportedExt { ext: ".mp4", cat: "media", desc: "Vidéo MP4 — Toolityy Suite" },
        SupportedExt { ext: ".mkv", cat: "media", desc: "Vidéo MKV — Toolityy Suite" },
        SupportedExt { ext: ".webm", cat: "media", desc: "Vidéo WebM — Toolityy Suite" },
        SupportedExt { ext: ".avi", cat: "media", desc: "Vidéo AVI — Toolityy Suite" },
        SupportedExt { ext: ".mov", cat: "media", desc: "Vidéo MOV — Toolityy Suite" },
        SupportedExt { ext: ".m4v", cat: "media", desc: "Vidéo M4V — Toolityy Suite" },
        SupportedExt { ext: ".wmv", cat: "media", desc: "Vidéo WMV — Toolityy Suite" },
        SupportedExt { ext: ".ogv", cat: "media", desc: "Vidéo OGV — Toolityy Suite" },
        SupportedExt { ext: ".mp3", cat: "media", desc: "Audio MP3 — Toolityy Suite" },
        SupportedExt { ext: ".wav", cat: "media", desc: "Audio WAV — Toolityy Suite" },
        SupportedExt { ext: ".flac", cat: "media", desc: "Audio FLAC — Toolityy Suite" },
        SupportedExt { ext: ".ogg", cat: "media", desc: "Audio OGG — Toolityy Suite" },
        SupportedExt { ext: ".m4a", cat: "media", desc: "Audio M4A — Toolityy Suite" },
        SupportedExt { ext: ".aac", cat: "media", desc: "Audio AAC — Toolityy Suite" },
        SupportedExt { ext: ".opus", cat: "media", desc: "Audio Opus — Toolityy Suite" },
        SupportedExt { ext: ".t365enc", cat: "vault", desc: "Fichier Protégé — Toolityy Suite" },
    ]
}

#[derive(Debug, Serialize)]
pub struct RegisterDefaultsResult {
    pub ok: bool,
    #[serde(rename = "registeredCount")]
    pub registered_count: usize,
    #[serde(rename = "exePath")]
    pub exe_path: String,
}

#[cfg(target_os = "windows")]
pub fn register_windows_default_apps() -> RegisterDefaultsResult {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;

    let exe = std::env::current_exe()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    let exts = supported_extensions();

    let run = |args: &[&str]| {
        Command::new("reg.exe")
            .args(args)
            .creation_flags(CREATE_NO_WINDOW)
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    };

    let mut ok_count = 0usize;
    let open_cmd = format!("\"{}\" \"%1\"", exe);
    let icon_val = format!("\"{}\",0", exe);

    let _ = run(&["add", "HKCU\\Software\\ToolityySuite\\Capabilities", "/v", "ApplicationName", "/d", "Toolityy Suite", "/f"]);
    let _ = run(&["add", "HKCU\\Software\\ToolityySuite\\Capabilities", "/v", "ApplicationDescription", "/d", "Suite Bureautique complète, Messagerie, Éditeur PDF, Photos et Lecteur Vidéo", "/f"]);
    let _ = run(&["add", "HKCU\\Software\\RegisteredApplications", "/v", "Toolityy Suite", "/d", "Software\\ToolityySuite\\Capabilities", "/f"]);

    // Older versions announced formats they could not open. Only the entries that
    // carry the name of this program are removed, never the choice of another one.
    for ext in ["doc", "xls", "ppt"] {
        let prog_id = format!("ToolityySuite.{}", ext.to_ascii_uppercase());
        let quiet = |args: &[&str]| {
            let _ = Command::new("reg.exe").args(args).creation_flags(CREATE_NO_WINDOW).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).status();
        };
        quiet(&["delete", &format!("HKCU\\Software\\Classes\\{prog_id}"), "/f"]);
        quiet(&["delete", &format!("HKCU\\Software\\Classes\\.{ext}\\OpenWithProgids"), "/v", &prog_id, "/f"]);
        quiet(&["delete", "HKCU\\Software\\ToolityySuite\\Capabilities\\FileAssociations", "/v", &format!(".{ext}"), "/f"]);
    }

    for item in &exts {
        let prog_id = format!("ToolityySuite.{}", item.ext.trim_start_matches('.').to_ascii_uppercase());
        let k_base = format!("HKCU\\Software\\Classes\\{}", prog_id);
        let k_icon = format!("{}\\DefaultIcon", k_base);
        let k_cmd = format!("{}\\shell\\open\\command", k_base);
        let k_owp = format!("HKCU\\Software\\Classes\\{}\\OpenWithProgids", item.ext);

        let _ = run(&["add", &k_base, "/ve", "/d", item.desc, "/f"]);
        let _ = run(&["add", &k_icon, "/ve", "/d", &icon_val, "/f"]);
        let _ = run(&["add", &k_cmd, "/ve", "/d", &open_cmd, "/f"]);
        let _ = run(&["add", &k_owp, "/v", &prog_id, "/t", "REG_NONE", "/f"]);
        if run(&["add", "HKCU\\Software\\ToolityySuite\\Capabilities\\FileAssociations", "/v", item.ext, "/d", &prog_id, "/f"]) {
            ok_count += 1;
        }
    }

    RegisterDefaultsResult {
        ok: ok_count > 0,
        registered_count: exts.len(),
        exe_path: exe,
    }
}

#[cfg(not(target_os = "windows"))]
pub fn ensure_windows_shortcut_icons() {}

#[cfg(target_os = "windows")]
pub fn ensure_windows_shortcut_icons() {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;

    let exe = match std::env::current_exe() {
        Ok(p) => p.to_string_lossy().to_string(),
        Err(_) => return,
    };
    let exe_esc = exe.replace('\'', "''");
    let script = format!(
        "$exe = '{exe}'; \
         $sh = New-Object -ComObject WScript.Shell; \
         $dirs = @( \
           (Join-Path $env:APPDATA 'Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar'), \
           (Join-Path $env:USERPROFILE 'Desktop'), \
           (Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs') \
         ); \
         $changed = $false; \
         foreach ($d in $dirs) {{ \
           if (-not (Test-Path $d)) {{ continue }} \
           Get-ChildItem $d -Recurse -Filter '*Toolityy*.lnk' -ErrorAction SilentlyContinue | ForEach-Object {{ \
             try {{ \
               $lnk = $sh.CreateShortcut($_.FullName); \
               $loc = [string]$lnk.IconLocation; \
               $tgt = [string]$lnk.TargetPath; \
               if ($loc -match '\\\\Windows\\\\Installer\\\\' -or [string]::IsNullOrWhiteSpace($loc) -or $loc.StartsWith(',') -or ($tgt -ne $exe -and $tgt -match 'toolityy-suite\\.exe$')) {{ \
                 $lnk.TargetPath = $exe; \
                 $lnk.IconLocation = \"$exe,0\"; \
                 $lnk.Save(); \
                 $changed = $true; \
               }} \
             }} catch {{}} \
           }} \
         }}; \
         if ($changed) {{ \
           Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class TlyShell{{[DllImport(\"shell32.dll\")] public static extern void SHChangeNotify(int wEventId,int uFlags,IntPtr d1,IntPtr d2);}}' -ErrorAction SilentlyContinue; \
           try {{ [TlyShell]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero) }} catch {{}} \
         }}",
        exe = exe_esc
    );

    let _ = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", &script])
        .creation_flags(CREATE_NO_WINDOW)
        .status();
}

#[cfg(not(target_os = "windows"))]
pub fn register_windows_default_apps() -> RegisterDefaultsResult {
    RegisterDefaultsResult {
        ok: true,
        registered_count: supported_extensions().len(),
        exe_path: std::env::current_exe().map(|p| p.to_string_lossy().to_string()).unwrap_or_default(),
    }
}

pub fn open_default_apps_settings() -> bool {
    let _ = register_windows_default_apps();
    #[cfg(target_os = "windows")]
    {
        return Command::new("cmd").args(["/C", "start", "", "ms-settings:defaultapps"]).spawn().is_ok();
    }
    #[cfg(not(target_os = "windows"))]
    {
        true
    }
}

pub fn show_in_file_manager(file_path: &str) -> bool {
    #[cfg(target_os = "windows")]
    {
        return Command::new("explorer").arg(format!("/select,{}", file_path)).spawn().is_ok();
    }
    #[cfg(target_os = "macos")]
    {
        return Command::new("open").args(["-R", file_path]).spawn().is_ok();
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        let dir = std::path::Path::new(file_path).parent().map(|p| p.to_string_lossy().to_string()).unwrap_or_else(|| file_path.into());
        return Command::new("xdg-open").arg(dir).spawn().is_ok();
    }
}

pub fn open_folder_native(dir_path: &str) -> bool {
    #[cfg(target_os = "windows")]
    {
        return Command::new("explorer").arg(dir_path).spawn().is_ok();
    }
    #[cfg(target_os = "macos")]
    {
        return Command::new("open").arg(dir_path).spawn().is_ok();
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        return Command::new("xdg-open").arg(dir_path).spawn().is_ok();
    }
}
