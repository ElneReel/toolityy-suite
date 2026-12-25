mod archives;
mod backup;
mod calc_engine;
mod clip_history;
mod calc_functions;
mod calendar_sync;
mod crypto_fs;
mod desktop_notify;
mod dlna_server;
mod elevated;
mod file_recovery;
mod folder_backup;
mod font_manager;
mod mail_engine;
mod mail_queue;
mod media_server;
mod music_tags;
mod ooxml_engine;
mod os_defaults;
mod pc_care;
mod pdf_sign;
mod heic;
mod photo_align;
mod photo_engine;
mod photo_merge;
mod quick_drop;
mod screen_record;
mod sheet_refs;
mod store;
mod system_image;
mod totp;
mod updater;
mod versions;
mod win_identity;
mod video_tools;
mod wintools;
mod xlsx_extras;
mod xlsx_package;
mod xlsx_save;
mod xlsx_structure;

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::Mutex;

struct StartupFileState(Mutex<Option<String>>);

#[derive(Serialize)]
struct SysInfoDto {
    version: String,
    platform: String,
    arch: String,
    #[serde(rename = "exePath")]
    exe_path: String,
    #[serde(rename = "appDataDir")]
    appdata_dir: String,
    #[serde(rename = "installDir")]
    install_dir: String,
    #[serde(rename = "documentsDir")]
    documents_dir: String,
}

#[derive(Serialize)]
struct FileReadDto {
    path: String,
    name: String,
    size: u64,
    base64: String,
}

#[tauri::command]
fn sys_info() -> SysInfoDto {
    let exe = std::env::current_exe().unwrap_or_default();
    let install_dir = exe.parent().map(|p| p.to_string_lossy().to_string()).unwrap_or_default();
    let docs = dirs::document_dir()
        .or_else(dirs::download_dir)
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| std::path::PathBuf::from("."));
    let _ = fs::create_dir_all(&docs);
    SysInfoDto {
        version: env!("CARGO_PKG_VERSION").into(),
        platform: std::env::consts::OS.into(),
        arch: std::env::consts::ARCH.into(),
        exe_path: exe.to_string_lossy().to_string(),
        appdata_dir: store::get_appdata_root().to_string_lossy().to_string(),
        install_dir,
        documents_dir: docs.to_string_lossy().to_string(),
    }
}

#[tauri::command]
fn sys_open_appdata() -> bool {
    os_defaults::open_folder_native(&store::get_appdata_root().to_string_lossy())
}

#[tauri::command]
fn sys_show_in_folder(file_path: String) -> bool {
    os_defaults::show_in_file_manager(&file_path)
}

#[tauri::command]
async fn sys_trash_item(file_path: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        match crypto_fs::trash_or_refuse(&file_path, false)? {
            crypto_fs::Trashed::Done => Ok(true),
            crypto_fs::Trashed::NoBin => Err("SANS_CORBEILLE : ce disque n’a pas de Corbeille (clé USB, réseau) ou le fichier est trop gros pour elle. Rien n’a été supprimé.".to_string()),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn fs_trash_duplicates(groups: Vec<crypto_fs::DupCleanGroup>, permanent: Option<bool>) -> Result<crypto_fs::TrashReport, String> {
    tauri::async_runtime::spawn_blocking(move || crypto_fs::trash_duplicates(groups, permanent.unwrap_or(false)))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn sys_supported_extensions() -> Vec<os_defaults::SupportedExt> {
    os_defaults::supported_extensions()
}

#[tauri::command]
fn sys_register_defaults() -> os_defaults::RegisterDefaultsResult {
    os_defaults::register_windows_default_apps()
}

#[tauri::command]
fn sys_open_defaults_settings() -> bool {
    os_defaults::open_default_apps_settings()
}

#[tauri::command]
async fn sys_monitor() -> crypto_fs::SystemMonitorDto {
    // get_system_monitor() builds a full sysinfo snapshot (all processes);
    // it is polled by the dashboard, so keep it off the UI thread.
    tauri::async_runtime::spawn_blocking(crypto_fs::get_system_monitor)
        .await
        .unwrap_or_else(|_| crypto_fs::SystemMonitorDto {
            hostname: String::new(),
            username: String::new(),
            platform: String::new(),
            cpu_model: String::new(),
            cpu_cores: 0,
            total_mem: 0,
            used_mem: 0,
            mem_pct: 0,
            uptime_sec: 0,
            appdata_bytes: 0,
            appdata_files: 0,
        })
}

#[tauri::command]
async fn sys_gpus() -> Result<Vec<crypto_fs::GpuDto>, String> {
    tauri::async_runtime::spawn_blocking(crypto_fs::detect_gpus).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn sys_task_manager(include_gpu: bool) -> Result<crypto_fs::TaskManagerSnapshot, String> {
    tauri::async_runtime::spawn_blocking(move || crypto_fs::get_task_manager_snapshot(include_gpu))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn sys_kill_process(pid: u32, name: String) -> Result<bool, String> {
    crypto_fs::kill_process_by_pid(pid, &name)
}

#[tauri::command]
fn fs_list_sibling_media(file_path: String) -> crypto_fs::SiblingMediaResult {
    crypto_fs::list_sibling_media(&file_path)
}

#[tauri::command]
fn fs_read_text(file_path: String) -> Result<String, String> {
    crypto_fs::read_text_file_smart(&file_path)
}

#[tauri::command]
async fn media_search_subtitles(query: String, lang: String, video_path: Option<String>) -> Result<Vec<crypto_fs::SubtitleSearchHit>, String> {
    tauri::async_runtime::spawn_blocking(move || crypto_fs::search_subtitles_online(&query, &lang, video_path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn docs_fetch_soutien_models() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(crypto_fs::fetch_soutien_models_json)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn docs_get_cached_soutien_models() -> Option<String> {
    crypto_fs::load_cached_soutien_models()
}

#[tauri::command]
async fn media_download_subtitle(download_url: String, video_path: Option<String>, lang: String) -> Result<crypto_fs::DownloadedSubResult, String> {
    tauri::async_runtime::spawn_blocking(move || crypto_fs::download_subtitle_file(&download_url, video_path, &lang))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn media_stream_url(file_path: String) -> String {
    media_server::get_stream_url(&file_path)
}

#[tauri::command]
fn media_live_url(file_path: String, start_sec: f64, mode: String) -> String {
    media_server::get_live_stream_url(&file_path, start_sec, &mode)
}

#[tauri::command]
async fn media_probe(file_path: String) -> Result<media_server::MediaProbeInfo, String> {
    tauri::async_runtime::spawn_blocking(move || media_server::probe_media_info(&file_path))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn media_ffmpeg_status() -> Option<String> {
    media_server::find_ffmpeg()
}

#[tauri::command]
async fn media_install_ffmpeg() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(media_server::install_ffmpeg_local)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn media_transcode_compatible(file_path: String, force_full_video: bool) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || media_server::transcode_for_playback(&file_path, force_full_video))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn mail_check_status(account_id: String, folder: String) -> Result<mail_engine::InboxStatusDto, String> {
    tauri::async_runtime::spawn_blocking(move || mail_engine::check_inbox_status(&account_id, &folder))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn mail_oauth_browser_login(provider: String, client_id: String, client_secret: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || mail_engine::oauth_browser_login(&provider, &client_id, &client_secret))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn sys_copy_text(text: String) -> Result<bool, String> {
    crypto_fs::copy_to_clipboard(&text)
}

#[tauri::command]
fn sys_copy_secret(text: String) -> Result<u64, String> {
    crypto_fs::copy_secret_to_clipboard(&text)
}

#[tauri::command]
fn sys_read_clipboard() -> String {
    crypto_fs::read_from_clipboard()
}

#[tauri::command]
fn sys_take_startup_file(state: tauri::State<'_, StartupFileState>) -> Option<FileReadDto> {
    let path_opt = state.0.lock().ok()?.take();
    let p_str = path_opt?;
    read_file_direct_sync(p_str).ok()
}

// =========================================================================
// HIGH-PERFORMANCE RUST CALC ENGINE & NATIVE .DOCX / .XLSX / .PPTX ENGINE
// =========================================================================
#[tauri::command]
async fn rust_calc_sheet(cells: HashMap<String, String>) -> calc_engine::CalcResponse {
    tauri::async_runtime::spawn_blocking(move || {
        calc_engine::evaluate_sheet_rust(calc_engine::CalcRequest { cells })
    })
    .await
    .unwrap_or_else(|_| calc_engine::CalcResponse {
        values: HashMap::new(),
        numeric: HashMap::new(),
        dates: HashMap::new(),
        evaluated_count: 0,
        elapsed_us: 0,
    })
}

#[tauri::command]
async fn rust_read_docx(file_path: String) -> Result<ooxml_engine::DocxReadResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let meta_sz = fs::metadata(&file_path).map(|m| m.len()).unwrap_or(0);
        let name = Path::new(&file_path).file_name().and_then(|s| s.to_str()).unwrap_or("doc.docx");
        store::add_recent_file(&file_path, name, meta_sz);
        ooxml_engine::read_docx_native(&file_path)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn rust_write_docx(file_path: String, blocks: Vec<ooxml_engine::DocxBlock>) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let sz = ooxml_engine::write_docx_native(&file_path, blocks)?;
        let name = Path::new(&file_path).file_name().and_then(|s| s.to_str()).unwrap_or("doc.docx");
        store::add_recent_file(&file_path, name, sz);
        Ok(sz)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn rust_read_xlsx(file_path: String) -> Result<ooxml_engine::XlsxReadResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let meta_sz = fs::metadata(&file_path).map(|m| m.len()).unwrap_or(0);
        let name = Path::new(&file_path).file_name().and_then(|s| s.to_str()).unwrap_or("sheet.xlsx");
        store::add_recent_file(&file_path, name, meta_sz);
        ooxml_engine::open_xlsx(&file_path)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn rust_write_xlsx(file_path: String, book: xlsx_save::SaveBook) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let sz = xlsx_save::save(&file_path, &book)?;
        let name = Path::new(&file_path).file_name().and_then(|s| s.to_str()).unwrap_or("sheet.xlsx");
        store::add_recent_file(&file_path, name, sz);
        Ok(sz)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// What saving the workbook would change besides its cells.
#[tauri::command]
async fn rust_check_xlsx(book: xlsx_save::SaveBook) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || xlsx_save::check(&book)).await.map_err(|e| e.to_string())?
}

/// Inserts, deletes or renames rows, columns and sheets.
#[tauri::command]
async fn rust_edit_xlsx(book: xlsx_save::SaveBook, change: xlsx_save::Edit) -> Result<xlsx_save::SaveBook, String> {
    tauri::async_runtime::spawn_blocking(move || xlsx_save::edit(book, change)).await.map_err(|e| e.to_string())?
}

/// Forgets the old copies of opened workbooks, except the one of the draft.
#[tauri::command]
async fn rust_forget_xlsx(keep: String) {
    let _ = tauri::async_runtime::spawn_blocking(move || xlsx_save::forget_originals(&keep)).await;
}

#[tauri::command]
async fn rust_read_pptx(file_path: String) -> Result<ooxml_engine::PptxReadResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let meta_sz = fs::metadata(&file_path).map(|m| m.len()).unwrap_or(0);
        let name = Path::new(&file_path).file_name().and_then(|s| s.to_str()).unwrap_or("slides.pptx");
        store::add_recent_file(&file_path, name, meta_sz);
        ooxml_engine::read_pptx_native(&file_path)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn rust_write_pptx(file_path: String, slides: Vec<ooxml_engine::PptxSlideData>) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let sz = ooxml_engine::write_pptx_native(&file_path, slides)?;
        let name = Path::new(&file_path).file_name().and_then(|s| s.to_str()).unwrap_or("slides.pptx");
        store::add_recent_file(&file_path, name, sz);
        Ok(sz)
    })
    .await
    .map_err(|e| e.to_string())?
}

// =========================================================================
// FILESYSTEM, CRYPTO, RAYON DUPLICATES, RENAME, SIBLINGS, BACKUP
// =========================================================================
fn read_file_direct_sync(file_path: String) -> Result<FileReadDto, String> {
    let meta = fs::metadata(&file_path).map_err(|e| e.to_string())?;
    let name = Path::new(&file_path).file_name().and_then(|s| s.to_str()).unwrap_or("").to_string();
    store::add_recent_file(&file_path, &name, meta.len());
    let low = file_path.to_ascii_lowercase();
    let is_stream = low.ends_with(".t365enc")
        || low.ends_with(".mp4") || low.ends_with(".mkv") || low.ends_with(".webm")
        || low.ends_with(".avi") || low.ends_with(".mov") || low.ends_with(".m4v")
        || low.ends_with(".wmv") || low.ends_with(".ogv") || low.ends_with(".mp3")
        || low.ends_with(".wav") || low.ends_with(".flac") || low.ends_with(".ogg")
        || low.ends_with(".m4a") || low.ends_with(".aac") || low.ends_with(".opus")
        || meta.len() > 80 * 1024 * 1024;
    let base64 = if is_stream {
        String::new()
    } else {
        B64.encode(fs::read(&file_path).map_err(|e| e.to_string())?)
    };
    Ok(FileReadDto { path: file_path, name, size: meta.len(), base64 })
}

#[tauri::command]
async fn fs_read_direct(file_path: String) -> Result<FileReadDto, String> {
    tauri::async_runtime::spawn_blocking(move || read_file_direct_sync(file_path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn fs_write_base64(file_path: String, base64_data: String) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = B64.decode(base64_data).map_err(|e| e.to_string())?;
        let target = Path::new(&file_path);
        if let Some(parent) = target.parent() {
            if !parent.as_os_str().is_empty() {
                let _ = fs::create_dir_all(parent);
            }
        }
        store::write_atomic(target, &bytes).map_err(|e| format!("{} ({})", e, file_path))?;
        let name = target.file_name().and_then(|s| s.to_str()).unwrap_or("fichier");
        store::add_recent_file(&file_path, name, bytes.len() as u64);
        Ok(bytes.len() as u64)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn fs_get_recents() -> Vec<store::RecentFile> {
    store::get_recents()
}

#[tauri::command]
fn fs_list_siblings(file_path: String) -> crypto_fs::SiblingImagesResult {
    crypto_fs::list_sibling_images(&file_path)
}

#[tauri::command]
async fn fs_encrypt_file(input_path: String, output_path: String, password: String) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || crypto_fs::encrypt_disk_file(&input_path, &output_path, &password))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn fs_decrypt_file(input_path: String, output_path: String, password: String) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || crypto_fs::decrypt_disk_file(&input_path, &output_path, &password))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn fs_hash_file(file_path: String) -> Result<crypto_fs::HashResult, String> {
    tauri::async_runtime::spawn_blocking(move || crypto_fs::hash_disk_file(&file_path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn fs_scan_duplicates(folder_path: String, recursive: bool) -> Result<crypto_fs::DupScanResult, String> {
    tauri::async_runtime::spawn_blocking(move || crypto_fs::scan_duplicates_rayon(&folder_path, recursive))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn fs_list_rename(folder_path: String, ext_filter: String) -> Result<Vec<crypto_fs::FolderFileEntry>, String> {
    crypto_fs::list_folder_for_rename(&folder_path, &ext_filter)
}

#[tauri::command]
async fn fs_execute_rename(operations: Vec<crypto_fs::RenameOp>) -> Result<Vec<crypto_fs::RenameResult>, String> {
    tauri::async_runtime::spawn_blocking(move || crypto_fs::execute_batch_rename(operations))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn fs_export_backup(file_path: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || backup::export(&file_path)).await.map_err(|e| e.to_string())??;
    Ok(true)
}

#[tauri::command]
async fn fs_check_backup(file_path: String) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || backup::check(&file_path)).await.map_err(|e| e.to_string())?
}

/// Returns the path of the copy of the previous data.
#[tauri::command]
async fn fs_import_backup(file_path: String) -> Result<String, String> {
    let safe = tauri::async_runtime::spawn_blocking(move || backup::import(&file_path)).await.map_err(|e| e.to_string())??;
    Ok(safe.to_string_lossy().to_string())
}

// =========================================================================
// STORE & VAULT
// =========================================================================
#[tauri::command]
fn store_get(key: String, fallback: serde_json::Value) -> serde_json::Value {
    if store::is_protected_key(&key) {
        return fallback;
    }
    store::read_store(&key, fallback)
}

#[tauri::command]
fn store_set(key: String, value: serde_json::Value) -> Result<bool, String> {
    if store::is_protected_key(&key) {
        return Err("Clé réservée.".into());
    }
    store::write_store(&key, &value)?;
    Ok(true)
}

#[tauri::command]
fn vault_list() -> Result<Vec<store::VaultEntryDto>, String> {
    store::list_vault_entries()
}

#[tauri::command]
fn vault_save(entry: store::VaultEntryDto) -> Result<Vec<store::VaultEntryDto>, String> {
    store::save_vault_entry(entry)
}

#[tauri::command]
fn vault_delete(id: String) -> Result<Vec<store::VaultEntryDto>, String> {
    store::delete_vault_entry(&id)
}

#[tauri::command]
async fn vault_authenticate(reason: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || store::vault_authenticate(&reason))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn vault_lock() {
    store::vault_lock_now();
}

#[tauri::command]
fn vault_has_pin() -> bool {
    store::vault_has_pin()
}

#[tauri::command]
async fn vault_set_pin(pin: String, forgotten: Option<bool>, accept_risk: Option<bool>) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || store::vault_set_pin(&pin, forgotten.unwrap_or(false), accept_risk.unwrap_or(false)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn vault_verify_pin(pin: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || store::vault_verify_pin(&pin))
        .await
        .map_err(|e| e.to_string())?
}

// =========================================================================
// PC CARE: CLEANER, FILE RECOVERY, SYSTEM IMAGE
// =========================================================================
#[tauri::command]
async fn care_analyze() -> Result<Vec<pc_care::CategoryDto>, String> {
    tauri::async_runtime::spawn_blocking(move || pc_care::analyze())
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn care_clean(ids: Vec<String>) -> Result<pc_care::CleanReport, String> {
    tauri::async_runtime::spawn_blocking(move || pc_care::clean(&ids))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn care_startup_list() -> Result<Vec<pc_care::StartupItem>, String> {
    tauri::async_runtime::spawn_blocking(move || Ok(pc_care::startup_list()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn care_startup_set(source: String, name: String, enabled: bool) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        pc_care::startup_set(&source, &name, enabled, false).map(|_| true)
    })
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn care_programs() -> Result<Vec<pc_care::InstalledProgram>, String> {
    tauri::async_runtime::spawn_blocking(move || Ok(pc_care::programs()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn care_uninstall(id: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || pc_care::uninstall(&id).map(|_| true))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn care_registry_issues() -> Result<Vec<pc_care::RegistryIssue>, String> {
    tauri::async_runtime::spawn_blocking(move || Ok(pc_care::registry_issues()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn care_registry_fix(issues: Vec<pc_care::RegistryIssue>) -> Result<(usize, String), String> {
    tauri::async_runtime::spawn_blocking(move || pc_care::registry_fix(&issues))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn image_preflight() -> Result<system_image::ImagePreflight, String> {
    tauri::async_runtime::spawn_blocking(move || system_image::preflight())
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn job_start(kind: String, payload: serde_json::Value) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || elevated::start(&kind, payload))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn job_status(id: String) -> Result<elevated::JobStatus, String> {
    tauri::async_runtime::spawn_blocking(move || elevated::status(&id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn job_result(id: String) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || elevated::result(&id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn job_cancel(id: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || elevated::cancel(&id))
        .await
        .map_err(|e| e.to_string())?
}

// =========================================================================
// MAIL IMAP / SMTP / EML
// =========================================================================
#[tauri::command]
fn mail_providers() -> HashMap<String, mail_engine::ProviderPreset> {
    mail_engine::get_providers()
}

#[tauri::command]
fn mail_get_accounts() -> Vec<mail_engine::MailAccountStored> {
    mail_engine::get_accounts_public()
}

#[tauri::command]
fn mail_save_account(acc: mail_engine::MailAccountInput) -> Result<mail_engine::MailAccountStored, String> {
    mail_engine::save_account(acc)
}

#[tauri::command]
fn mail_delete_account(id: String) -> Result<bool, String> {
    mail_engine::delete_account(&id)
}

#[tauri::command]
async fn mail_test_account(acc: mail_engine::MailAccountInput) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || mail_engine::test_connection(acc))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn mail_list_folders(account_id: String) -> Result<Vec<mail_engine::MailFolder>, String> {
    tauri::async_runtime::spawn_blocking(move || mail_engine::list_folders(&account_id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn mail_fetch_messages(account_id: String, folder: String, limit: usize) -> Result<Vec<mail_engine::MailMessageDto>, String> {
    tauri::async_runtime::spawn_blocking(move || mail_engine::fetch_folder_messages(&account_id, &folder, limit))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn mail_fetch_body(account_id: String, folder: String, uid: u32) -> Result<mail_engine::MailMessageDto, String> {
    tauri::async_runtime::spawn_blocking(move || mail_engine::fetch_message_body(&account_id, &folder, uid))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn mail_send(account_id: String, payload: mail_engine::SendMailPayload) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || mail_engine::send_mail(&account_id, payload))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn mail_delete(account_id: String, folder: String, uid: u32) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || mail_engine::delete_message(&account_id, &folder, uid))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn mail_toggle_flag(account_id: String, folder: String, uid: u32, flagged: bool) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || mail_engine::toggle_flag(&account_id, &folder, uid, flagged))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn mail_set_seen(account_id: String, folder: String, uid: u32, seen: bool) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || mail_engine::set_seen(&account_id, &folder, uid, seen))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn mail_move_message(account_id: String, from_folder: String, to_folder: String, uid: u32) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || mail_engine::move_message(&account_id, &from_folder, &to_folder, uid))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn mail_create_folder(account_id: String, folder_name: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || mail_engine::create_folder(&account_id, &folder_name))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn mail_open_eml(file_path: String) -> Result<mail_engine::MailMessageDto, String> {
    tauri::async_runtime::spawn_blocking(move || mail_engine::parse_eml_file(&file_path))
        .await
        .map_err(|e| e.to_string())?
}

// =========================================================================
// FREE FONTS CATALOG & AUTO-DOWNLOADER + SERVER UPDATE CHECKER
// =========================================================================
#[tauri::command]
fn fonts_list_catalog() -> Vec<font_manager::FreeFontInfo> {
    font_manager::list_font_catalog()
}

#[tauri::command]
fn fonts_load_cached() -> Vec<font_manager::LoadedFontFace> {
    font_manager::list_all_cached_faces()
}

#[tauri::command]
async fn fonts_ensure(font_name: String) -> font_manager::EnsureFontResult {
    let fallback_name = font_name.clone();
    tauri::async_runtime::spawn_blocking(move || font_manager::ensure_font_available(&font_name))
        .await
        .unwrap_or_else(|_| font_manager::EnsureFontResult {
            requested: fallback_name,
            resolved: String::new(),
            status: "unavailable".to_string(),
            faces: Vec::new(),
        })
}

#[derive(Serialize)]
struct CloudDriveDto {
    id: String,
    name: String,
    provider: String,
    icon: String,
    path: String,
    #[serde(rename = "webUrl")]
    web_url: String,
    connected: bool,
}

#[derive(Serialize)]
struct CloudEntryDto {
    name: String,
    path: String,
    #[serde(rename = "isDir")]
    is_dir: bool,
    size: u64,
    ext: String,
    modified: String,
}

#[tauri::command]
fn cloud_list_drives() -> Vec<CloudDriveDto> {
    let home = dirs::home_dir().unwrap_or_default();
    let mut out: Vec<CloudDriveDto> = Vec::new();
    let mut seen: Vec<String> = Vec::new();

    let mut push_drive = |id: &str, name: &str, provider: &str, icon: &str, path_opt: Option<std::path::PathBuf>, web_url: &str| {
        if let Some(p) = path_opt {
            if p.is_dir() {
                let ps = p.to_string_lossy().to_string();
                let low = ps.to_ascii_lowercase();
                if !seen.contains(&low) {
                    seen.push(low);
                    out.push(CloudDriveDto {
                        id: id.into(), name: name.into(), provider: provider.into(),
                        icon: icon.into(), path: ps, web_url: web_url.into(), connected: true,
                    });
                    return;
                }
            }
        }
        out.push(CloudDriveDto {
            id: id.into(), name: name.into(), provider: provider.into(),
            icon: icon.into(), path: String::new(), web_url: web_url.into(), connected: false,
        });
    };

    // 1. OneDrive (env var or %USERPROFILE%\OneDrive)
    let od_env = std::env::var("OneDrive").ok().map(std::path::PathBuf::from);
    let od_path = od_env.filter(|p| p.is_dir()).or_else(|| {
        let p = home.join("OneDrive");
        if p.is_dir() { Some(p) } else { None }
    });
    push_drive("onedrive", "OneDrive", "onedrive", "☁️", od_path, "https://onedrive.live.com");

    // 2. Google Drive (Drive for Desktop G:\My Drive, G:\Mon Drive, or %USERPROFILE%\Google Drive)
    let mut gd_path: Option<std::path::PathBuf> = None;
    for candidate in [
        home.join("Google Drive"),
        home.join("Mon Drive"),
        std::path::PathBuf::from("G:\\Mon Drive"),
        std::path::PathBuf::from("G:\\My Drive"),
        std::path::PathBuf::from("G:\\"),
    ] {
        if candidate.is_dir() { gd_path = Some(candidate); break; }
    }
    push_drive("gdrive", "Google Drive", "gdrive", "📁", gd_path, "https://drive.google.com");

    // 3. Dropbox
    let db_path = {
        let p = home.join("Dropbox");
        if p.is_dir() { Some(p) } else { None }
    };
    push_drive("dropbox", "Dropbox", "dropbox", "📦", db_path, "https://www.dropbox.com");

    // 4. iCloud Drive
    let ic_path = [home.join("iCloudDrive"), home.join("iCloud Drive")].into_iter().find(|p| p.is_dir());
    push_drive("icloud", "iCloud Drive", "icloud", "🍏", ic_path, "https://www.icloud.com/iclouddrive");

    // 5. Nextcloud / Proton Drive / pCloud / MEGA (only add if detected locally)
    for (id, name, icon, folder, url) in [
        ("nextcloud", "Nextcloud", "🔵", "Nextcloud", "https://nextcloud.com"),
        ("protondrive", "Proton Drive", "🛡️", "Proton Drive", "https://drive.proton.me"),
        ("mega", "MEGA", "🔴", "MEGA", "https://mega.nz"),
    ] {
        let p = home.join(folder);
        if p.is_dir() {
            push_drive(id, name, id, icon, Some(p), url);
        }
    }
    if Path::new("P:\\").is_dir() {
        push_drive("pcloud", "pCloud Drive", "pcloud", "🩵", Some(std::path::PathBuf::from("P:\\")), "https://my.pcloud.com");
    }

    out
}

#[tauri::command]
fn cloud_list_dir(dir_path: String) -> Result<Vec<CloudEntryDto>, String> {
    let entries = fs::read_dir(&dir_path).map_err(|e| format!("Impossible de lire le dossier : {}", e))?;
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || name.eq_ignore_ascii_case("desktop.ini") || name.eq_ignore_ascii_case("thumbs.db") {
            continue;
        }
        let meta = entry.metadata().ok();
        let is_dir = meta.as_ref().map(|m| m.is_dir()).unwrap_or(false);
        let size = if is_dir { 0 } else { meta.as_ref().map(|m| m.len()).unwrap_or(0) };
        let ext = if is_dir {
            String::new()
        } else {
            path.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase()
        };
        let modified = meta
            .and_then(|m| m.modified().ok())
            .map(|st| {
                let dt: chrono::DateTime<chrono::Local> = st.into();
                dt.format("%d/%m/%Y %H:%M").to_string()
            })
            .unwrap_or_default();
        out.push(CloudEntryDto {
            name,
            path: path.to_string_lossy().to_string(),
            is_dir,
            size,
            ext,
            modified,
        });
    }
    out.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(out)
}

#[tauri::command]
async fn cloud_open_embedded(app: tauri::AppHandle, id: String, title: String, url: String) -> Result<bool, String> {
    use tauri::Manager;
    let label = format!("cloud_{}", id.chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>());
    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.unminimize();
        let _ = existing.set_focus();
        return Ok(true);
    }
    let parsed = url.parse().map_err(|e| format!("URL invalide : {}", e))?;
    tauri::WebviewWindowBuilder::new(&app, &label, tauri::WebviewUrl::External(parsed))
        .title(format!("{} — Toolityy Suite", title))
        .inner_size(1220.0, 820.0)
        .center()
        .build()
        .map_err(|e| format!("Impossible d’ouvrir {} : {}", title, e))?;
    Ok(true)
}

#[tauri::command]
async fn win_open_app_window(
    app: tauri::AppHandle,
    app_id: String,
    title: String,
    media_path: Option<String>,
    start_sec: Option<f64>,
    compact: Option<bool>,
) -> Result<bool, String> {
    let ts = chrono::Utc::now().timestamp_millis();
    let label = format!("win_{}_{}", app_id.chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>(), ts);
    let payload = serde_json::json!({
        "app": app_id,
        "media": media_path.unwrap_or_default(),
        "t": start_sec.unwrap_or(0.0)
    });
    let init_js = format!("window.__T365_LAUNCH__ = {};", payload);
    let is_compact = compact.unwrap_or(false);
    let (w, h) = if is_compact { (920.0, 580.0) } else { (1280.0, 820.0) };
    tauri::WebviewWindowBuilder::new(&app, &label, tauri::WebviewUrl::App("index.html".into()))
        .title(format!("{} — Toolityy Suite", title))
        .inner_size(w, h)
        .min_inner_size(480.0, 320.0)
        .resizable(true)
        .initialization_script(&init_js)
        .build()
        .map_err(|e| format!("Impossible d’ouvrir une nouvelle fenêtre : {}", e))?;
    Ok(true)
}

#[tauri::command]
fn win_toggle_always_on_top(window: tauri::WebviewWindow, on_top: bool) -> Result<bool, String> {
    window.set_always_on_top(on_top).map_err(|e| e.to_string())?;
    Ok(on_top)
}

#[tauri::command]
fn lan_media_status() -> dlna_server::LanServerStatus {
    dlna_server::get_status()
}

#[tauri::command]
async fn lan_media_start(folders: Vec<String>, port: u16, name: String, code: Option<String>, tv: Option<bool>) -> Result<dlna_server::LanServerStatus, String> {
    tauri::async_runtime::spawn_blocking(move || dlna_server::start_server(folders, port, name, code.unwrap_or_default(), tv.unwrap_or(true)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn lan_media_stop() -> dlna_server::LanServerStatus {
    dlna_server::stop_server()
}

#[tauri::command]
async fn fs_analyze_space(folder_path: String) -> Result<crypto_fs::DiskSpaceReport, String> {
    tauri::async_runtime::spawn_blocking(move || crypto_fs::analyze_disk_space(&folder_path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn fs_space_progress() -> (u64, u64) {
    crypto_fs::space_progress()
}

#[tauri::command]
fn fs_space_cancel() {
    crypto_fs::space_cancel();
}

#[tauri::command]
async fn fs_shred_folder(folder_path: String) -> Result<crypto_fs::ShredReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let res = crypto_fs::shred_folder_secure(&folder_path);
        if res.is_ok() {
            versions::forget(Path::new(&folder_path));
        }
        res
    })
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn vault_export(file_path: String, password: String) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || store::vault_export(&file_path, &password))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn vault_import_backup(file_path: String, password: String) -> Result<store::VaultImportReport, String> {
    tauri::async_runtime::spawn_blocking(move || store::vault_import_backup(&file_path, &password))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn vault_import_csv(file_path: String) -> Result<store::VaultImportReport, String> {
    tauri::async_runtime::spawn_blocking(move || store::vault_import_csv(&file_path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn fs_shred_file(file_path: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let res = crypto_fs::shred_file_secure(&file_path);
        if res.is_ok() {
            versions::forget(Path::new(&file_path));
        }
        res
    })
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn drop_status() -> quick_drop::QuickDropStatus {
    quick_drop::get_status()
}

#[tauri::command]
async fn drop_start(port: u16) -> Result<quick_drop::QuickDropStatus, String> {
    tauri::async_runtime::spawn_blocking(move || quick_drop::start_server(port))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn drop_stop() -> quick_drop::QuickDropStatus {
    quick_drop::stop_server()
}

#[tauri::command]
fn drop_set_files(paths: Vec<String>) -> quick_drop::QuickDropStatus {
    quick_drop::set_shared_files(paths)
}

#[tauri::command]
fn drop_set_note(note: String) -> quick_drop::QuickDropStatus {
    quick_drop::set_shared_note(note)
}

#[tauri::command]
fn drop_open_inbox() -> bool {
    quick_drop::open_inbox_folder()
}

#[tauri::command]
fn video_export_status() -> media_server::VideoExportStatus {
    media_server::get_video_export_status()
}

#[tauri::command]
fn video_export_cancel() -> bool {
    media_server::cancel_video_export()
}

#[tauri::command]
async fn video_save_temp_blob(bytes: Vec<u8>, ext: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || media_server::save_temp_video_blob(bytes, &ext))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn video_delete_temp_blobs(paths: Vec<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || media_server::delete_temp_video_blobs(&paths))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn video_export_ffmpeg(
    input_path: String,
    output_path: String,
    format: String,
    width: u32,
    height: u32,
    fps: u32,
    crf: u32,
    duration_sec: f64,
    cleanup_input: bool,
    use_gpu: Option<bool>,
) -> Result<media_server::VideoExportStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        media_server::run_video_export_ffmpeg(input_path, output_path, format, width, height, fps, crf, duration_sec, cleanup_input, use_gpu.unwrap_or(true))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn video_generate_proxy(input_path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || media_server::generate_video_proxy(&input_path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn video_extract_peaks(input_path: String, bins: usize) -> Result<Vec<f32>, String> {
    tauri::async_runtime::spawn_blocking(move || media_server::extract_audio_waveform_peaks(&input_path, bins))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn video_detect_speech(input_path: String) -> Result<Vec<media_server::SpeechSegment>, String> {
    tauri::async_runtime::spawn_blocking(move || media_server::detect_speech_segments(&input_path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn updater_check() -> updater::UpdateCheckResult {
    tauri::async_runtime::spawn_blocking(updater::check_for_updates)
        .await
        .unwrap_or_else(|_| updater::UpdateCheckResult {
            current_version: env!("CARGO_PKG_VERSION").to_string(),
            latest_version: env!("CARGO_PKG_VERSION").to_string(),
            update_available: false,
            notes: String::new(),
            released_at: String::new(),
            download_url: String::new(),
            online: false,
        })
}

#[tauri::command]
async fn updater_download_and_run(download_url: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || updater::download_and_launch_update(&download_url))
        .await
        .map_err(|e| e.to_string())?
}

/// Downloads the update in the background; true when it will be installed at closing.
#[tauri::command]
async fn updater_prepare(download_url: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || updater::prepare_update(&download_url))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn updater_cancel() {
    updater::cancel_staged();
}

/// Closes the program, installs the update that is ready and opens it again.
#[tauri::command]
fn updater_restart(app: tauri::AppHandle) -> Result<(), String> {
    use tauri::Manager;
    if !updater::is_staged() {
        return Err("La mise à jour n’est pas encore prête.".into());
    }
    if app.webview_windows().len() > 1 {
        return Err("Fermez d’abord les autres fenêtres de Toolityy Suite.".into());
    }
    updater::request_relaunch();
    app.exit(0);
    Ok(())
}

#[tauri::command]
fn photo_explorer_roots() -> Vec<photo_engine::PhotoExplorerRoot> {
    photo_engine::list_explorer_roots()
}

#[tauri::command]
async fn photo_list_dir(
    dir_path: String,
    recursive: bool,
    max_items: Option<usize>,
) -> Result<photo_engine::PhotoDirListing, String> {
    tauri::async_runtime::spawn_blocking(move || photo_engine::list_photo_dir(&dir_path, recursive, max_items))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn photo_get_thumbnails(
    paths: Vec<String>,
    max_size: Option<u32>,
) -> Result<HashMap<String, String>, String> {
    tauri::async_runtime::spawn_blocking(move || photo_engine::get_thumbnails_batch(paths, max_size.unwrap_or(280)))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn photo_encode_rgba_to_file(
    rgba_bytes: Vec<u8>,
    width: u32,
    height: u32,
    output_path: String,
    format: String,
    quality: Option<u8>,
) -> Result<photo_engine::PhotoEncodeResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        photo_engine::encode_rgba_to_file(rgba_bytes, width, height, &output_path, &format, quality.unwrap_or(92))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn photo_batch_convert(
    jobs: Vec<photo_engine::PhotoBatchJob>,
) -> Result<photo_engine::PhotoBatchReport, String> {
    tauri::async_runtime::spawn_blocking(move || photo_engine::batch_convert_photos(jobs))
        .await
        .map_err(|e| e.to_string())
}

/// HEIC photo given by its content, as a JPEG: for the tools that receive files without their path.
#[tauri::command]
async fn photo_decode_heic(base64_data: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let img = heic::decode_bytes(B64.decode(base64_data).map_err(|e| e.to_string())?, 0)?;
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 95).encode_image(&img.to_rgb8()).map_err(|e| e.to_string())?;
        Ok(B64.encode(jpeg))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// HDR or panorama: one new file made from several photos.
#[tauri::command]
async fn photo_merge(
    request: photo_merge::MergeRequest,
    on_progress: tauri::ipc::Channel<photo_merge::MergeProgress>,
) -> Result<photo_merge::MergeResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        photo_merge::run(request, &|pct, text| {
            let _ = on_progress.send(photo_merge::MergeProgress { pct, text: text.to_string() });
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn photo_merge_cancel(job: String) {
    photo_merge::cancel(&job);
}

#[tauri::command]
fn photo_open_folder(dir_path: String) -> bool {
    os_defaults::open_folder_native(&dir_path)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Started again by ourselves with administrator rights: do the job, no window.
    if elevated::run_if_requested() {
        return;
    }
    #[cfg(target_os = "windows")]
    if std::env::args().any(|a| a == wintools::CLEAN_FLAG) {
        wintools::clean_traces();
        return;
    }
    let _ = store::get_appdata_root();

    // Auto-register Windows Default Apps capabilities silently once + keep pinned taskbar/desktop icons valid
    std::thread::spawn(|| {
        os_defaults::ensure_windows_shortcut_icons();
    });
    let mut settings = store::read_json_value("settings", serde_json::json!({}));
    if !settings.get("hkcuRegistered").and_then(|v| v.as_bool()).unwrap_or(false) {
        let reg = os_defaults::register_windows_default_apps();
        if reg.ok {
            if let Some(obj) = settings.as_object_mut() {
                obj.insert("hkcuRegistered".into(), serde_json::json!(true));
                let _ = store::write_json_value("settings", &settings);
            }
        }
    }

    // Detect if user double-clicked a file in Windows Explorer / Finder
    let startup_file = std::env::args()
        .skip(1)
        .find(|a| !a.starts_with('-') && Path::new(a).is_file());

    let in_background = std::env::args().any(|a| a == wintools::BACKGROUND_FLAG);
    #[cfg(target_os = "windows")]
    let menu = wintools::shellmenu::from_args(&std::env::args().collect::<Vec<_>>());
    #[cfg(target_os = "windows")]
    if let Some((tool, verb, file)) = &menu {
        if wintools::engine::hand_over_menu(tool, verb, file) {
            return;
        }
        wintools::set_for_menu();
    }
    #[cfg(target_os = "windows")]
    let in_background = in_background || menu.is_some();
    // Our window may only be hidden: bring it back instead of starting twice.
    #[cfg(target_os = "windows")]
    if !in_background && wintools::engine::hand_over(startup_file.as_deref()) {
        return;
    }

    tauri::Builder::default()
        .setup(move |app| {
            clip_history::start();
            folder_backup::start();
            mail_queue::start(app.handle().clone());
            #[cfg(target_os = "windows")]
            {
                // Without its icon near the clock, a hidden window could not be reached.
                let tray = wintools::build_tray(app.handle()).is_ok();
                if !in_background || !tray {
                    wintools::show_main(app.handle());
                }
                wintools::engine::start(app.handle().clone());
                if let Some((tool, verb, file)) = &menu {
                    wintools::menu_file(app.handle(), tool, verb, file);
                }
            }
            #[cfg(not(target_os = "windows"))]
            {
                let _ = in_background;
                wintools::show_main(app.handle());
            }
            Ok(())
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(StartupFileState(Mutex::new(startup_file)))
        .invoke_handler(tauri::generate_handler![
            sys_info,
            sys_open_appdata,
            sys_show_in_folder,
            sys_trash_item,
            fs_trash_duplicates,
            fs_shred_folder,
            fs_space_progress,
            fs_space_cancel,
            sys_copy_secret,
            vault_export,
            vault_import_backup,
            vault_import_csv,
            sys_supported_extensions,
            sys_register_defaults,
            sys_open_defaults_settings,
            sys_monitor,
            sys_task_manager,
            sys_kill_process,
            fs_list_sibling_media,
            fs_read_text,
            media_search_subtitles,
            media_download_subtitle,
            media_stream_url,
            media_live_url,
            media_probe,
            media_ffmpeg_status,
            media_install_ffmpeg,
            media_transcode_compatible,
            mail_check_status,
            mail_oauth_browser_login,
            sys_copy_text,
            sys_read_clipboard,
            sys_take_startup_file,
            rust_calc_sheet,
            rust_read_docx,
            rust_write_docx,
            rust_read_xlsx,
            rust_write_xlsx,
            rust_check_xlsx,
            rust_edit_xlsx,
            rust_forget_xlsx,
            rust_read_pptx,
            rust_write_pptx,
            docs_fetch_soutien_models,
            docs_get_cached_soutien_models,
            fs_read_direct,
            fs_write_base64,
            versions::versions_list,
            versions::versions_restore,
            versions::versions_set_enabled,
            versions::versions_clear,
            fs_get_recents,
            fs_list_siblings,
            fs_encrypt_file,
            fs_decrypt_file,
            fs_hash_file,
            fs_scan_duplicates,
            fs_list_rename,
            fs_execute_rename,
            fs_export_backup,
            fs_import_backup,
            fs_check_backup,
            store_get,
            store_set,
            vault_list,
            vault_save,
            vault_delete,
            vault_authenticate,
            vault_has_pin,
            vault_set_pin,
            vault_verify_pin,
            mail_providers,
            mail_get_accounts,
            mail_save_account,
            mail_delete_account,
            mail_test_account,
            mail_list_folders,
            mail_fetch_messages,
            mail_fetch_body,
            mail_send,
            mail_delete,
            mail_move_message,
            mail_create_folder,
            mail_toggle_flag,
            mail_set_seen,
            mail_open_eml,
            mail_engine::mail_fetch_older,
            mail_engine::mail_search,
            mail_engine::mail_delete_many,
            mail_engine::mail_move_many,
            mail_engine::mail_flag_many,
            mail_engine::mail_attachments_to_files,
            mail_queue::mailq_add,
            mail_queue::mailq_list,
            mail_queue::mailq_hold,
            mail_queue::mailq_reschedule,
            mail_queue::mailq_remove,
            desktop_notify::notify_show,
            calendar_sync::cal_accounts,
            calendar_sync::cal_account_add,
            calendar_sync::cal_account_calendars,
            calendar_sync::cal_account_remove,
            calendar_sync::cal_feed_add,
            calendar_sync::cal_feed_read,
            calendar_sync::cal_list,
            calendar_sync::cal_get,
            calendar_sync::cal_put,
            calendar_sync::cal_delete,
            fonts_list_catalog,
            fonts_load_cached,
            fonts_ensure,
            font_manager::fonts_import,
            cloud_list_drives,
            cloud_list_dir,
            cloud_open_embedded,
            win_open_app_window,
            win_toggle_always_on_top,
            lan_media_status,
            lan_media_start,
            lan_media_stop,
            fs_analyze_space,
            fs_shred_file,
            drop_status,
            drop_start,
            drop_stop,
            drop_set_files,
            drop_set_note,
            drop_open_inbox,
            quick_drop::drop_set_inbox,
            updater_check,
            updater_download_and_run,
            updater_prepare,
            updater_cancel,
            updater_restart,
            archives::arc_cancel,
            archives::arc_answer,
            archives::arc_list,
            archives::arc_extract,
            archives::arc_test,
            archives::arc_create,
            archives::arc_edit,
            archives::exp_undo,
            archives::exp_undo_label,
            archives::clip::exp_clip_write,
            archives::clip::exp_clip_read,
            archives::clip::exp_open_with,
            archives::arc_open_entry,
            archives::arc_preview,
            archives::exp_transfer,
            archives::exp_properties,
            archives::exp_search,
            archives::exp_places,
            archives::exp_list,
            archives::exp_resolve,
            archives::exp_mkdir,
            archives::exp_rename,
            archives::exp_delete,
            archives::exp_open,
            wintools::wt_state,
            wintools::wt_set_tool,
            wintools::wt_set_general,
            wintools::wt_run,
            wintools::wt_call,
            wintools::wt_keep_running,
            wintools::wt_quit,
            wintools::wt_take_selection,
            video_export_status,
            video_export_cancel,
            video_save_temp_blob,
            video_delete_temp_blobs,
            video_export_ffmpeg,
            video_generate_proxy,
            video_extract_peaks,
            video_detect_speech,
            video_tools::video_gpu_detect,
            video_tools::video_tool_run,
            video_tools::video_tool_status,
            video_tools::video_tool_cancel,
            video_tools::media_tracks,
            video_tools::media_extract_subtitle,
            video_tools::media_live_start,
            video_tools::music_playable,
            screen_record::screen_rec_backend,
            screen_record::screen_rec_begin,
            screen_record::screen_rec_append,
            screen_record::screen_rec_start_native,
            screen_record::screen_rec_running,
            screen_record::screen_rec_stop,
            screen_record::screen_rec_pending,
            screen_record::screen_rec_discard,
            music_tags::music_read_tags,
            music_tags::music_cover,
            music_tags::music_lyrics,
            music_tags::music_read_lyrics_file,
            music_tags::music_scan_folder,
            photo_explorer_roots,
            photo_list_dir,
            photo_get_thumbnails,
            photo_encode_rgba_to_file,
            photo_batch_convert,
            photo_open_folder,
            photo_decode_heic,
            photo_merge,
            photo_merge_cancel,
            vault_lock,
            store::vault_touch,
            store::vault_totp_codes,
            store::vault_bin,
            store::vault_restore,
            store::vault_purge,
            store::vault_change_pin,
            totp::vault_read_qr,
            sys_gpus,
            clip_history::clip_state,
            clip_history::clip_set_recording,
            clip_history::clip_change,
            folder_backup::backup_state,
            folder_backup::backup_save_plan,
            folder_backup::backup_delete_plan,
            folder_backup::backup_run,
            folder_backup::backup_cancel,
            folder_backup::backup_points,
            folder_backup::backup_browse,
            folder_backup::backup_restore,
            care_analyze,
            care_clean,
            care_startup_list,
            care_startup_set,
            care_programs,
            care_uninstall,
            care_registry_issues,
            care_registry_fix,
            image_preflight,
            system_image::image_left_out,
            job_start,
            job_status,
            job_result,
            pdf_sign::pdf_sign,
            pdf_sign::pdf_sign_verify,
            pdf_sign::pdf_sign_create_certificate,
            pdf_sign::pdf_protect,
            job_cancel
        ])
        .build(tauri::generate_context!())
        .expect("Erreur démarrage Toolityy 365 Tauri")
        .run(|app, event| {
            if let tauri::RunEvent::WindowEvent { label, event: tauri::WindowEvent::Destroyed, .. } = &event {
                wintools::panel_closed(app, label);
            }
            if let tauri::RunEvent::Exit = event {
                crypto_fs::clear_secret_from_clipboard();
                #[cfg(target_os = "windows")]
                wintools::engine::shutdown();
                archives::cleanup();
                dlna_server::shutdown();
                updater::install_on_exit();
            }
        });
}
