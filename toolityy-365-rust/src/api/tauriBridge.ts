import { Channel, convertFileSrc, invoke } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';
import { openUrl } from '@tauri-apps/plugin-opener';

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
}

let cachedUserDocsDir: string | null = null;
let cachedLastDir: string | null = null;

function isAbsoluteOsPath(p: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith('/') || p.startsWith('\\\\');
}

function joinOsPath(dir: string, name: string): string {
  const sep = dir.includes('\\') && !dir.startsWith('/') ? '\\' : '/';
  return dir.endsWith(sep) ? `${dir}${name}` : `${dir}${sep}${name}`;
}

function rememberDialogDirFromFile(filePath: string) {
  const idx = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
  if (idx > 0) {
    const dir = filePath.slice(0, idx);
    if (!dir.includes('/.mount_')) {
      cachedLastDir = dir.endsWith(':') ? `${dir}\\` : dir;
    }
  }
}

async function resolveDialogDefaultPath(nameOrPath?: string): Promise<string | undefined> {
  if (nameOrPath && isAbsoluteOsPath(nameOrPath)) return nameOrPath;
  if (!cachedUserDocsDir && isTauriRuntime()) {
    try {
      const info = await invoke<SysInfo>('sys_info');
      if (info?.documentsDir && !info.documentsDir.includes('/.mount_')) {
        cachedUserDocsDir = info.documentsDir;
      }
    } catch {
      /* ignore */
    }
  }
  const baseDir = cachedLastDir || cachedUserDocsDir || undefined;
  if (!baseDir) return nameOrPath || undefined;
  if (!nameOrPath) return baseDir;
  return joinOsPath(baseDir, nameOrPath);
}

export interface SysInfo {
  version: string;
  platform: string;
  arch: string;
  exePath: string;
  appDataDir: string;
  installDir: string;
  documentsDir: string;
}

export interface FileReadDto {
  path: string;
  name: string;
  size: number;
  base64: string;
}

export interface RecentFile {
  path: string;
  name: string;
  size: number;
  openedAt: string;
}

export interface CalcResponse {
  values: Record<string, string>;
  numeric: Record<string, number>;
  dates?: Record<string, number>;
  evaluated_count: number;
  elapsed_us: number;
}

export interface DocxReadResult {
  title: string;
  html: string;
  fonts: string[];
  paragraph_count: number;
  word_count: number;
  elapsed_ms: number;
}

export interface DocxBlock {
  kind: 'h1' | 'h2' | 'h3' | 'p' | 'li';
  text: string;
  font?: string;
}

export interface FreeFontInfo {
  name: string;
  category: string;
  hint: string;
  cached: boolean;
}

export interface LoadedFontFace {
  family: string;
  requestedFamily: string;
  weight: string;
  style: string;
  format: string;
  data_base64: string;
}

export interface EnsureFontResult {
  requested: string;
  resolved: string;
  status: 'system' | 'cached' | 'downloaded' | 'fallback' | 'unavailable';
  faces: LoadedFontFace[];
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  notes: string;
  releasedAt: string;
  downloadUrl: string;
  online: boolean;
}

export type SheetData = import('../apps/sheetsModel').Sheet;
/** Rows or columns inserted or deleted since the file was opened. */
export interface SheetOp { part: string | null; rows: boolean; at: number; n: number; del: boolean }
export interface SheetBook { sheets: SheetData[]; source: string | null; ops: SheetOp[]; names?: Record<string, string> }

export interface XlsxReadResult {
  title: string;
  sheets: SheetData[];
  total_cells: number;
  elapsed_ms: number;
  warnings?: string[];
  notes?: string[];
  names?: Record<string, string>;
  source?: string | null;
  macros?: boolean;
}

export interface PptxSlideData {
  title: string;
  body: string;
}

export interface PptxReadResult {
  title: string;
  slides: PptxSlideData[];
  fonts: string[];
  elapsed_ms: number;
}

export interface SupportedExt {
  ext: string;
  cat: string;
  desc: string;
}

export interface VaultImportReport {
  added: number;
  already_there: number;
  ignored: number;
  /** Entries already there that only received their two-factor code. */
  completed?: number;
}

export interface VaultEntry {
  id?: string;
  title: string;
  category: string;
  username: string;
  url: string;
  password: string;
  notes: string;
  updated_at?: string;
  /** Two-factor key, only sent when saving: absent = unchanged, empty = removed. */
  totp?: string;
  has_totp?: boolean;
  /** Cannot be decrypted: shown, never written over. */
  unreadable?: boolean;
  deleted_at?: string;
}

export interface VaultTotpCode { id: string; code: string; period: number; leftMs: number }
export interface ClipItem { id: string; text: string; pinned: boolean; at: string; fullLength?: number }
export interface ClipState { recording: boolean; items: ClipItem[] }

export interface MailProvider {
  label: string;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  hint: string;
}

export interface MailAccount {
  id?: string;
  name: string;
  email: string;
  provider: string;
  authType?: 'password' | 'oauth2';
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  signature?: string;
  signatureHtml?: string;
  replyTo?: string;
  password?: string;
}

export interface InboxStatus {
  messages: number;
  unseen: number;
  uidnext: number;
}

export interface MailFolder {
  path: string;
  name: string;
  specialUse: string;
}

export interface MailAttachment {
  idx: number;
  filename: string;
  contentType: string;
  size: number;
  contentBase64: string;
}

export interface MailMessage {
  uid: number;
  folder: string;
  seen: boolean;
  flagged: boolean;
  from: string;
  to: string;
  cc?: string;
  subject: string;
  date: string;
  snippet?: string;
  html?: string;
  text?: string;
  hasAttachments?: boolean;
  attachments?: MailAttachment[];
  accountId?: string;
  accountEmail?: string;
  replyTo?: string;
  messageId?: string;
  references?: string;
  /** Text of the invitation carried by the message. */
  calendar?: string;
  /** Opened from a file: nothing to do on a server. */
  isFile?: boolean;
}

export interface MailPayload {
  to: string; cc?: string; bcc?: string; replyTo?: string; fromOverride?: string; priority?: string; requestReadReceipt?: boolean;
  subject: string; text: string;
  /** Images written as `data:` in the HTML are sent as parts of the message. */
  html?: string;
  attachmentPaths?: string[]; inReplyTo?: string; references?: string; calendar?: string; calendarMethod?: string;
}
export interface MailQueueItem {
  id: string; accountId: string; payload: MailPayload; files: string[]; kind: 'undo' | 'later';
  state: 'scheduled' | 'sending' | 'failed' | 'unknown' | 'overdue' | 'held' | 'sent';
  sendAt: number; createdAt: number; lastError: string;
}
export interface MailMoveResult { folder: string; uids: [number, number][]; permanent: boolean }
export interface CalAccount { id: string; kind: 'caldav' | 'feed'; label: string; user: string; host: string }
export interface CalRemote { url: string; name: string; color: string; writable: boolean }
export interface CalResource { href: string; etag: string; ics: string }
export interface CalChanged { status: 'ok' | 'conflict' | 'refused'; etag: string; message: string }

export interface DiskSpaceReport {
  folderPath: string;
  totalBytes: number;
  fileCount: number;
  dirCount: number;
  elapsedMs: number;
  topSubfolders: { name: string; path: string; bytes: number; pct: number }[];
  byCategory: { category: string; bytes: number; pct: number; count: number }[];
  largestFiles: { name: string; path: string; ext: string; bytes: number }[];
  unreadable?: number;
}

export interface QuickDropStatus {
  running: boolean;
  port: number;
  localIp: string;
  pin: string;
  pairUrl: string;
  inboxDir: string;
  sharedFiles: { id: number; name: string; path: string; size: number }[];
  receivedFiles: { name: string; path: string; size: number; receivedAt: string }[];
  incoming: { name: string; done: number; size: number }[];
  sharedNote: string;
}

export interface SystemMonitor {
  hostname: string;
  username: string;
  platform: string;
  cpuModel: string;
  cpuCores: number;
  totalMem: number;
  usedMem: number;
  memPct: number;
  uptimeSec: number;
  appDataBytes: number;
  appDataFiles: number;
}

export interface DupScanResult {
  folderPath: string;
  scannedFiles: number;
  totalBytes: number;
  reclaimableBytes: number;
  elapsedMs: number;
  groups: { hash: string; size: number; files: { path: string; name: string; size: number }[] }[];
  truncated?: boolean;
  skippedFolders?: number;
  cloudOnlyFiles?: number;
}

export interface FolderFileEntry {
  path: string;
  name: string;
  ext: string;
  size: number;
}

export interface TaskManagerSnapshot {
  hostname: string;
  username: string;
  platform: string;
  cpuModel: string;
  cpuCores: number;
  cpuUsagePct: number;
  cpuPerCore: number[];
  cpuFreqMhz: number;
  totalMem: number;
  usedMem: number;
  memPct: number;
  uptimeSec: number;
  gpus: { name: string; usagePct?: number | null; vramUsedMb?: number | null; vramTotalMb?: number | null; tempC?: number | null }[];
  disks: { name: string; mount: string; totalBytes: number; availBytes: number; usedPct: number }[];
  processes: { pid: number; name: string; cpu: number; memoryBytes: number; status: string; critical?: boolean }[];
  processCount: number;
}

export interface SubtitleSearchHit {
  title: string;
  language: string;
  fileName: string;
  rating: string;
  downloadUrl: string;
}

export interface CloudDrive {
  id: string;
  name: string;
  provider: string;
  icon: string;
  path: string;
  webUrl: string;
  connected: boolean;
}

export interface CloudEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  ext: string;
  modified: string;
}

export interface LanServerStatus {
  running: boolean;
  port: number;
  localIp: string;
  webUrl: string;
  m3uUrl: string;
  dlnaName: string;
  folders: string[];
  itemCount: number;
  videoCount: number;
  audioCount: number;
  photoCount: number;
  truncated?: boolean;
  missing?: string[];
  discovery?: 'on' | 'off' | 'busy';
  codeOn?: boolean;
}

export interface MediaProbeInfo {
  durationSec: number;
  videoCodec: string;
  audioCodec: string;
  recommendedMode: 'direct' | 'audio' | 'full';
  ffmpegReady: boolean;
}

export interface VideoExportStatus {
  running: boolean;
  cancelled: boolean;
  progress_pct: number;
  elapsed_sec: number;
  finished: boolean;
  ok: boolean;
  output_path: string;
  message: string;
  encoder?: string;
}

export interface SpeechSegment {
  start_sec: number;
  end_sec: number;
}

export interface PhotoExplorerRoot {
  id: string;
  label: string;
  kind: 'user' | 'drive' | 'cloud';
  path: string;
  totalBytes: number;
  availBytes: number;
}

export interface PhotoExifSummary {
  camera: string;
  dateTaken: string;
  iso: string;
  fNumber: string;
  shutter: string;
  focalLength: string;
  orientation: number;
}

export interface PhotoFileEntry {
  path: string;
  name: string;
  ext: string;
  size: number;
  modifiedTs: number;
  modifiedLabel: string;
  width: number;
  height: number;
  isRaw: boolean;
  isProject: boolean;
  exif: PhotoExifSummary;
}

export interface PhotoDirListing {
  dir: string;
  parentDir: string | null;
  breadcrumbs: { name: string; path: string }[];
  folders: { name: string; path: string }[];
  photos: PhotoFileEntry[];
  rawCount: number;
  truncated: boolean;
}

export interface PhotoBatchJob {
  srcPath: string;
  destPath: string;
  format: string;
  quality?: number;
  maxEdge?: number | null;
  exactWidth?: number | null;
  exactHeight?: number | null;
  scalePct?: number | null;
  overwrite?: boolean;
}

export interface PhotoBatchReport {
  total: number;
  succeeded: number;
  failed: number;
  bytesBefore: number;
  bytesAfter: number;
  results: { srcPath: string; destPath: string; ok: boolean; sizeBefore: number; sizeAfter: number; error?: string | null }[];
}

export interface VersionList {
  enabled: boolean;
  total: number;
  versions: { id: string; path: string; name: string; savedAt: number; size: number }[];
}

export interface PhotoMergeRequest {
  job: string;
  kind: 'hdr' | 'panorama';
  paths: string[];
  /** Empty: next to the first photo. */
  outDir: string;
  format: 'jpg' | 'png';
  deghost: boolean;
  autoCrop: boolean;
}

export interface PhotoMergeResult {
  path: string;
  width: number;
  height: number;
  size: number;
  notes: string[];
  preview: string;
}

export const rustApi = {
  toAssetUrl: (filePath: string) => convertFileSrc(filePath),
  // System & Defaults
  getSystemInfo: () => invoke<SysInfo>('sys_info'),
  openAppDataFolder: () => invoke<boolean>('sys_open_appdata'),
  showItemInFolder: (filePath: string) => invoke<boolean>('sys_show_in_folder', { filePath }),
  trashItem: (filePath: string) => invoke<boolean>('sys_trash_item', { filePath }),
  /** `permanent` only after the user accepted it, for disks without a recycle bin (`no_bin`). */
  trashDuplicates: (groups: { keep: string; remove: string[] }[], permanent = false) => invoke<{ trashed: string[]; no_bin?: string[]; errors: { path: string; error: string }[] }>('fs_trash_duplicates', { groups, permanent }),
  erasePermanently: (path: string) => invoke<{ deleted: number; errors: string[] }>('exp_delete', { paths: [path], permanent: true }),
  getSupportedExtensions: () => invoke<SupportedExt[]>('sys_supported_extensions'),
  registerDefaultApps: () => invoke<{ ok: boolean; registeredCount: number; exePath: string }>('sys_register_defaults'),
  openDefaultAppsSettings: () => invoke<boolean>('sys_open_defaults_settings'),
  getSystemMonitor: () => invoke<SystemMonitor>('sys_monitor'),
  getTaskManager: (includeGpu: boolean) => invoke<TaskManagerSnapshot>('sys_task_manager', { includeGpu }),
  getGpus: () => invoke<TaskManagerSnapshot['gpus']>('sys_gpus'),
  clipState: () => invoke<ClipState>('clip_state'),
  clipSetRecording: (on: boolean) => invoke<void>('clip_set_recording', { on }),
  clipChange: (action: 'pin' | 'unpin' | 'delete' | 'clear', id?: string) => invoke<ClipState>('clip_change', { action, id: id ?? null }),
  killProcess: (pid: number, name: string) => invoke<boolean>('sys_kill_process', { pid, name }),
  listSiblingMedia: (filePath: string) => invoke<{ dir: string; files: FolderFileEntry[]; index: number; subtitles: FolderFileEntry[] }>('fs_list_sibling_media', { filePath }),
  readTextFile: (filePath: string) => invoke<string>('fs_read_text', { filePath }),
  searchSubtitles: (query: string, lang: string, videoPath?: string) => invoke<SubtitleSearchHit[]>('media_search_subtitles', { query, lang, videoPath: videoPath || null }),
  downloadSubtitle: (downloadUrl: string, videoPath: string | null, lang: string) => invoke<{ savedPath: string; content: string }>('media_download_subtitle', { downloadUrl, videoPath, lang }),
  mediaStreamUrl: (filePath: string) => invoke<string>('media_stream_url', { filePath }),
  mediaLiveUrl: (filePath: string, startSec: number, mode: 'audio' | 'full') => invoke<string>('media_live_url', { filePath, startSec, mode }),
  mediaProbe: (filePath: string) => invoke<MediaProbeInfo>('media_probe', { filePath }),
  mediaFfmpegStatus: () => invoke<string | null>('media_ffmpeg_status'),
  mediaInstallFfmpeg: () => invoke<string>('media_install_ffmpeg'),
  mediaTranscodeCompatible: (filePath: string, forceFullVideo = false) => invoke<string>('media_transcode_compatible', { filePath, forceFullVideo }),
  copyText: (text: string) => invoke<boolean>('sys_copy_text', { text }),
  /** Copies a password: kept out of the histories and erased after the returned number of seconds. */
  copySecret: (text: string) => invoke<number>('sys_copy_secret', { text }),
  readClipboard: () => invoke<string>('sys_read_clipboard'),
  takeStartupFile: () => invoke<FileReadDto | null>('sys_take_startup_file'),
  openExternal: (url: string) => openUrl(url),

  // Native Dialogs (always anchor to real user folder so Linux AppImage never opens /tmp/.mount_...)
  pickFile: async (filters?: { name: string; extensions: string[] }[], multiple = false, startDir?: string): Promise<string[]> => {
    const defaultPath = await resolveDialogDefaultPath(startDir);
    const res = await open({ title: multiple ? 'Ouvrir des fichiers' : 'Ouvrir un fichier', multiple, directory: false, filters, defaultPath });
    if (!res) return [];
    const arr = Array.isArray(res) ? res : [res];
    if (arr[0]) rememberDialogDirFromFile(arr[0]);
    return arr;
  },
  pickFolder: async (startDir?: string): Promise<string | null> => {
    const defaultPath = await resolveDialogDefaultPath(startDir);
    const res = await open({ title: 'Choisir un dossier', multiple: false, directory: true, defaultPath });
    if (typeof res === 'string') {
      cachedLastDir = res;
      return res;
    }
    return null;
  },
  saveFilePath: async (defaultNameOrPath: string, filters?: { name: string; extensions: string[] }[]): Promise<string | null> => {
    const resolved = await resolveDialogDefaultPath(defaultNameOrPath);
    const picked = await save({ title: 'Enregistrer sous', defaultPath: resolved, filters });
    if (typeof picked === 'string' && picked.trim()) {
      rememberDialogDirFromFile(picked);
      return picked;
    }
    return null;
  },

  // HIGH-PERFORMANCE RUST ENGINES (Calc + .docx / .xlsx / .pptx!)
  calcSheetRust: (cells: Record<string, string>) => invoke<CalcResponse>('rust_calc_sheet', { cells }),
  readDocxRust: (filePath: string) => invoke<DocxReadResult>('rust_read_docx', { filePath }),
  writeDocxRust: (filePath: string, blocks: DocxBlock[]) => invoke<number>('rust_write_docx', { filePath, blocks }),
  readXlsxRust: (filePath: string) => invoke<XlsxReadResult>('rust_read_xlsx', { filePath }),
  writeXlsxRust: (filePath: string, sheets: SheetData[], source: string | null = null, ops: SheetOp[] = []) => invoke<number>('rust_write_xlsx', { filePath, book: { sheets, source, ops } }),
  checkXlsxRust: (book: SheetBook) => invoke<string[]>('rust_check_xlsx', { book }),
  editXlsxRust: (book: SheetBook, change: Record<string, unknown>) => invoke<Required<SheetBook>>('rust_edit_xlsx', { book, change }),
  forgetXlsxRust: (keep: string) => invoke<void>('rust_forget_xlsx', { keep }),
  readPptxRust: (filePath: string) => invoke<PptxReadResult>('rust_read_pptx', { filePath }),
  writePptxRust: (filePath: string, slides: PptxSlideData[]) => invoke<number>('rust_write_pptx', { filePath, slides }),

  // Filesystem & Crypto & Rayon
  readFileDirect: (filePath: string) => invoke<FileReadDto>('fs_read_direct', { filePath }),
  writeBase64File: (filePath: string, base64Data: string) => invoke<number>('fs_write_base64', { filePath, base64Data }),
  versionsList: () => invoke<VersionList>('versions_list'),
  versionsRestore: (id: string, dest?: string) => invoke<string>('versions_restore', { id, dest: dest ?? null }),
  versionsSetEnabled: (enabled: boolean) => invoke<void>('versions_set_enabled', { enabled }),
  versionsClear: () => invoke<void>('versions_clear'),
  getRecents: () => invoke<RecentFile[]>('fs_get_recents'),
  listSiblingImages: (filePath: string) => invoke<{ dir: string; files: FolderFileEntry[]; index: number }>('fs_list_siblings', { filePath }),
  encryptDiskFile: (inputPath: string, outputPath: string, password: string) => invoke<number>('fs_encrypt_file', { inputPath, outputPath, password }),
  decryptDiskFile: (inputPath: string, outputPath: string, password: string) => invoke<number>('fs_decrypt_file', { inputPath, outputPath, password }),
  hashDiskFile: (filePath: string) => invoke<{ path: string; name: string; size: number; hashes: Record<string, string> }>('fs_hash_file', { filePath }),
  scanDuplicates: (folderPath: string, recursive: boolean) => invoke<DupScanResult>('fs_scan_duplicates', { folderPath, recursive }),
  listFolderRename: (folderPath: string, extFilter: string) => invoke<FolderFileEntry[]>('fs_list_rename', { folderPath, extFilter }),
  executeRename: (operations: { from: string; to: string }[]) => invoke<{ ok: boolean; skipped: boolean; error?: string }[]>('fs_execute_rename', { operations }),
  exportBackup: (filePath: string) => invoke<boolean>('fs_export_backup', { filePath }),
  /** Returns the path of the copy of the previous data. */
  importBackup: (filePath: string) => invoke<string>('fs_import_backup', { filePath }),
  checkBackup: (filePath: string) => invoke<{ exportedAt: string; content: [string, number][] }>('fs_check_backup', { filePath }),

  // AppData Store & Encrypted Vault
  storeGet: <T>(key: string, fallback: T) => invoke<T>('store_get', { key, fallback }),
  storeSet: (key: string, value: unknown) => invoke<boolean>('store_set', { key, value }),
  vaultList: () => invoke<VaultEntry[]>('vault_list'),
  vaultSave: (entry: VaultEntry) => invoke<VaultEntry[]>('vault_save', { entry }),
  vaultDelete: (id: string) => invoke<VaultEntry[]>('vault_delete', { id }),
  vaultExport: (filePath: string, password: string) => invoke<number>('vault_export', { filePath, password }),
  vaultImportBackup: (filePath: string, password: string) => invoke<VaultImportReport>('vault_import_backup', { filePath, password }),
  vaultImportCsv: (filePath: string) => invoke<VaultImportReport>('vault_import_csv', { filePath }),
  vaultLock: () => invoke<void>('vault_lock'),
  vaultAuthenticate: (reason: string) => invoke<boolean>('vault_authenticate', { reason }),
  vaultHasPin: () => invoke<boolean>('vault_has_pin'),
  /** Rejects with VAULT_NO_PROOF when Windows cannot confirm the owner of a filled vault. */
  vaultSetPin: (pin: string, forgotten = false, acceptRisk = false) => invoke<boolean>('vault_set_pin', { pin, forgotten, acceptRisk }),
  /** An empty `current` asks for Windows Hello instead. */
  vaultChangePin: (current: string, pin: string) => invoke<void>('vault_change_pin', { current, pin }),
  vaultTouch: () => invoke<void>('vault_touch'),
  vaultTotpCodes: () => invoke<VaultTotpCode[]>('vault_totp_codes'),
  /** Without a path: the picture just copied. */
  vaultReadQr: (path?: string) => invoke<string>('vault_read_qr', { path: path ?? null }),
  vaultBin: () => invoke<VaultEntry[]>('vault_bin'),
  vaultRestore: (id: string) => invoke<void>('vault_restore', { id }),
  vaultPurge: (id?: string) => invoke<void>('vault_purge', { id: id ?? null }),
  vaultVerifyPin: (pin: string) => invoke<boolean>('vault_verify_pin', { pin }),

  // PC care: cleaner, file recovery, system image
  careAnalyze: () => invoke<CareCategory[]>('care_analyze'),
  careClean: (ids: string[]) => invoke<CareReport>('care_clean', { ids }),
  careStartupList: () => invoke<StartupItem[]>('care_startup_list'),
  careStartupSet: (source: string, name: string, enabled: boolean) => invoke<boolean>('care_startup_set', { source, name, enabled }),
  carePrograms: () => invoke<InstalledProgram[]>('care_programs'),
  careUninstall: (id: string) => invoke<boolean>('care_uninstall', { id }),
  careRegistryIssues: () => invoke<RegistryIssue[]>('care_registry_issues'),
  careRegistryFix: (issues: RegistryIssue[]) => invoke<[number, string]>('care_registry_fix', { issues }),
  imagePreflight: () => invoke<ImagePreflight>('image_preflight'),
  imageLeftOut: (options: ImageOptions) => invoke<ImageLeftOut>('image_left_out', { options }),
  jobStart: (kind: JobKind, payload: unknown) => invoke<string>('job_start', { kind, payload }),
  jobStatus: (id: string) => invoke<JobStatus>('job_status', { id }),
  jobResult: <T>(id: string) => invoke<T>('job_result', { id }),
  jobCancel: (id: string) => invoke<boolean>('job_cancel', { id }),

  // Native Rust Mail IMAP/SMTP
  mailProviders: () => invoke<Record<string, MailProvider>>('mail_providers'),
  mailGetAccounts: () => invoke<MailAccount[]>('mail_get_accounts'),
  mailSaveAccount: (acc: MailAccount) => invoke<MailAccount>('mail_save_account', { acc }),
  mailDeleteAccount: (id: string) => invoke<boolean>('mail_delete_account', { id }),
  mailTestAccount: (acc: MailAccount) => invoke<boolean>('mail_test_account', { acc }),
  mailListFolders: (accountId: string) => invoke<MailFolder[]>('mail_list_folders', { accountId }),
  mailFetchMessages: (accountId: string, folder: string, limit: number) => invoke<MailMessage[]>('mail_fetch_messages', { accountId, folder, limit }),
  mailFetchBody: (accountId: string, folder: string, uid: number) => invoke<MailMessage>('mail_fetch_body', { accountId, folder, uid }),
  mailCheckStatus: (accountId: string, folder: string) => invoke<InboxStatus>('mail_check_status', { accountId, folder }),
  mailOauthBrowserLogin: (provider: string, clientId: string, clientSecret: string) => invoke<string>('mail_oauth_browser_login', { provider, clientId, clientSecret }),
  mailSend: (accountId: string, payload: MailPayload) => invoke<string>('mail_send', { accountId, payload }),
  mailDelete: (accountId: string, folder: string, uid: number) => invoke<boolean>('mail_delete', { accountId, folder, uid }),
  mailMove: (accountId: string, fromFolder: string, toFolder: string, uid: number) => invoke<boolean>('mail_move_message', { accountId, fromFolder, toFolder, uid }),
  mailCreateFolder: (accountId: string, folderName: string) => invoke<boolean>('mail_create_folder', { accountId, folderName }),
  mailToggleFlag: (accountId: string, folder: string, uid: number, flagged: boolean) => invoke<boolean>('mail_toggle_flag', { accountId, folder, uid, flagged }),
  mailSetSeen: (accountId: string, folder: string, uid: number, seen: boolean) => invoke<boolean>('mail_set_seen', { accountId, folder, uid, seen }),
  mailFetchOlder: (accountId: string, folder: string, beforeUid: number, limit: number) => invoke<MailMessage[]>('mail_fetch_older', { accountId, folder, beforeUid, limit }),
  mailSearch: (accountId: string, folder: string, query: string, limit: number) => invoke<MailMessage[]>('mail_search', { accountId, folder, query, limit }),
  mailDeleteMany: (accountId: string, folder: string, uids: number[], permanent: boolean) => invoke<MailMoveResult>('mail_delete_many', { accountId, folder, uids, permanent }),
  mailMoveMany: (accountId: string, fromFolder: string, toFolder: string, uids: number[]) => invoke<MailMoveResult>('mail_move_many', { accountId, fromFolder, toFolder, uids }),
  mailFlagMany: (accountId: string, folder: string, uids: number[], flag: 'seen' | 'flagged', on: boolean) => invoke<boolean>('mail_flag_many', { accountId, folder, uids, flag, on }),
  mailAttachmentsToFiles: (files: [string, string][]) => invoke<string[]>('mail_attachments_to_files', { files }),
  mailqAdd: (accountId: string, payload: MailPayload, delayMs: number, sendAt?: number) => invoke<MailQueueItem>('mailq_add', { accountId, payload, delayMs, sendAt: sendAt ?? null }),
  mailqList: () => invoke<MailQueueItem[]>('mailq_list'),
  mailqHold: (id: string) => invoke<MailQueueItem>('mailq_hold', { id }),
  mailqReschedule: (id: string, sendAt: number) => invoke<MailQueueItem>('mailq_reschedule', { id, sendAt }),
  mailqRemove: (id: string) => invoke<void>('mailq_remove', { id }),
  notifyShow: (title: string, body: string, target: string) => invoke<void>('notify_show', { title, body, target }),

  // Online calendars
  calAccounts: () => invoke<CalAccount[]>('cal_accounts'),
  calAccountAdd: (label: string, url: string, user: string, password: string) => invoke<[string, CalRemote[]]>('cal_account_add', { label, url, user, password }),
  calAccountCalendars: (id: string) => invoke<CalRemote[]>('cal_account_calendars', { id }),
  calAccountRemove: (id: string) => invoke<void>('cal_account_remove', { id }),
  calFeedAdd: (label: string, url: string) => invoke<[string, string]>('cal_feed_add', { label, url }),
  calFeedRead: (id: string) => invoke<string>('cal_feed_read', { id }),
  calList: (id: string, calUrl: string) => invoke<CalResource[]>('cal_list', { id, calUrl }),
  calGet: (id: string, calUrl: string, hrefs: string[]) => invoke<CalResource[]>('cal_get', { id, calUrl, hrefs }),
  calPut: (id: string, calUrl: string, href: string, ics: string, etag: string | null) => invoke<CalChanged>('cal_put', { id, calUrl, href, ics, etag }),
  calDelete: (id: string, calUrl: string, href: string, etag: string) => invoke<CalChanged>('cal_delete', { id, calUrl, href, etag }),
  mailOpenEml: (filePath: string) => invoke<MailMessage>('mail_open_eml', { filePath }),

  // Free Fonts Catalog & Auto-Downloader + Update Checker
  fontsListCatalog: () => invoke<FreeFontInfo[]>('fonts_list_catalog'),
  fontsLoadCached: () => invoke<LoadedFontFace[]>('fonts_load_cached'),
  /** Adds a TTF or OTF file to the fonts of the app. */
  fontsImport: (path: string) => invoke<{ family: string; bold: boolean; italic: boolean; restricted: boolean; faces: LoadedFontFace[] }>('fonts_import', { path }),
  fontsEnsure: (fontName: string) => invoke<EnsureFontResult>('fonts_ensure', { fontName }),
  cloudListDrives: () => invoke<CloudDrive[]>('cloud_list_drives'),
  cloudListDir: (dirPath: string) => invoke<CloudEntry[]>('cloud_list_dir', { dirPath }),
  cloudOpenEmbedded: (id: string, title: string, url: string) => invoke<boolean>('cloud_open_embedded', { id, title, url }),
  openAppWindow: (appId: string, title: string, mediaPath?: string | null, startSec?: number | null, compact = false) =>
    invoke<boolean>('win_open_app_window', { appId, title, mediaPath: mediaPath || null, startSec: startSec ?? null, compact }),
  setWindowAlwaysOnTop: (onTop: boolean) => invoke<boolean>('win_toggle_always_on_top', { onTop }),
  lanMediaStatus: () => invoke<LanServerStatus>('lan_media_status'),
  lanMediaStart: (folders: string[], port: number, name: string, code = '', tv = true) => invoke<LanServerStatus>('lan_media_start', { folders, port, name, code, tv }),
  lanMediaStop: () => invoke<LanServerStatus>('lan_media_stop'),
  analyzeDiskSpace: (folderPath: string) => invoke<DiskSpaceReport>('fs_analyze_space', { folderPath }),
  spaceProgress: () => invoke<[number, number]>('fs_space_progress'),
  spaceCancel: () => invoke<void>('fs_space_cancel'),
  shredFolderSecure: (folderPath: string) => invoke<{ files: number; errors: { path: string; error: string }[] }>('fs_shred_folder', { folderPath }),
  shredFileSecure: (filePath: string) => invoke<boolean>('fs_shred_file', { filePath }),
  dropStatus: () => invoke<QuickDropStatus>('drop_status'),
  dropStart: (port = 8098) => invoke<QuickDropStatus>('drop_start', { port }),
  dropStop: () => invoke<QuickDropStatus>('drop_stop'),
  dropSetFiles: (paths: string[]) => invoke<QuickDropStatus>('drop_set_files', { paths }),
  dropSetNote: (note: string) => invoke<QuickDropStatus>('drop_set_note', { note }),
  dropOpenInbox: () => invoke<boolean>('drop_open_inbox'),
  dropSetInbox: (path: string) => invoke<QuickDropStatus>('drop_set_inbox', { path }),
  updaterCheck: () => invoke<UpdateCheckResult>('updater_check'),
  updaterPrepare: (downloadUrl: string) => invoke<boolean>('updater_prepare', { downloadUrl }),
  updaterCancel: () => invoke<void>('updater_cancel'),
  updaterRestart: () => invoke<void>('updater_restart'),
  updaterDownloadAndRun: (downloadUrl: string) => invoke<string>('updater_download_and_run', { downloadUrl }),
  videoExportStatus: () => invoke<VideoExportStatus>('video_export_status'),
  videoExportCancel: () => invoke<boolean>('video_export_cancel'),
  videoDeleteTempBlobs: (paths: string[]) => invoke<void>('video_delete_temp_blobs', { paths }),
  videoSaveTempBlob: (bytes: number[], ext: string) => invoke<string>('video_save_temp_blob', { bytes, ext }),
  videoExportFfmpeg: (args: {
    inputPath: string; outputPath: string; format: string; width: number; height: number; fps: number; crf: number; durationSec: number; cleanupInput: boolean; useGpu?: boolean;
  }) => invoke<VideoExportStatus>('video_export_ffmpeg', args),
  videoGenerateProxy: (inputPath: string) => invoke<string>('video_generate_proxy', { inputPath }),
  videoExtractPeaks: (inputPath: string, bins = 96) => invoke<number[]>('video_extract_peaks', { inputPath, bins }),
  videoDetectSpeech: (inputPath: string) => invoke<SpeechSegment[]>('video_detect_speech', { inputPath }),
  fetchSoutienModels: () => invoke<string>('docs_fetch_soutien_models'),
  getCachedSoutienModels: () => invoke<string | null>('docs_get_cached_soutien_models'),
  photoExplorerRoots: () => invoke<PhotoExplorerRoot[]>('photo_explorer_roots'),
  photoListDir: (dirPath: string, recursive = false, maxItems?: number) =>
    invoke<PhotoDirListing>('photo_list_dir', { dirPath, recursive, maxItems: maxItems ?? null }),
  photoGetThumbnails: (paths: string[], maxSize = 280) =>
    invoke<Record<string, string>>('photo_get_thumbnails', { paths, maxSize }),
  photoEncodeRgbaToFile: (args: {
    rgbaBytes: number[];
    width: number;
    height: number;
    outputPath: string;
    format: string;
    quality?: number;
  }) => invoke<{ path: string; size: number }>('photo_encode_rgba_to_file', {
    rgbaBytes: args.rgbaBytes,
    width: args.width,
    height: args.height,
    outputPath: args.outputPath,
    format: args.format,
    quality: args.quality ?? 92,
  }),
  photoBatchConvert: (jobs: PhotoBatchJob[]) => invoke<PhotoBatchReport>('photo_batch_convert', { jobs }),
  photoOpenFolder: (dirPath: string) => invoke<boolean>('photo_open_folder', { dirPath }),
  /** HDR or panorama: writes one new file and leaves the photos untouched. */
  photoMerge: (request: PhotoMergeRequest, onProgress: (p: { pct: number; text: string }) => void) => {
    const channel = new Channel<{ pct: number; text: string }>();
    channel.onmessage = onProgress;
    return invoke<PhotoMergeResult>('photo_merge', { request, onProgress: channel });
  },
  photoMergeCancel: (job: string) => invoke<void>('photo_merge_cancel', { job })
};

export type JobKind = 'clean' | 'startup' | 'wipe' | 'scan' | 'recover' | 'image';
export interface JobStatus { id: string; kind: string; state: 'running' | 'done' | 'error' | 'cancelled'; pct: number; message: string; updatedAt: number; }
export interface CareCategory { id: string; group: string; label: string; hint: string; admin: boolean; selected: boolean; blockedBy: string | null; bytes: number; files: number; known: boolean; }
export interface CareReport { bytes: number; files: number; skipped: number; notes: string[]; }
export interface StartupItem { source: string; name: string; command: string; enabled: boolean; admin: boolean; }
export interface InstalledProgram { id: string; name: string; version: string; publisher: string; size: number; installDate: string; }
export interface RegistryIssue { kind: string; key: string; value: string; missing: string; }
export interface FoundFile { kind: 'mft' | 'raw'; name: string; folder: string; size: number; pos: number; seq: number; condition: string; changed: number; }
export interface ScanResult { volume: string; items: FoundFile[]; total: number; partialTable: boolean; }
export interface RecoverResult { recovered: number; bytes: number; failed: { name: string; error: string }[]; dest: string; }
export interface PreviewResult { previews: { name: string; image?: string; text?: string; error?: string }[]; }
export interface ImageOptions { dest: string; keepFiles: boolean; keepPrograms: boolean; skipRoot: string[]; maxCompression: boolean; }
export interface LeftOutItem { path: string; reason: string; size: number; }
export interface ImageLeftOut { items: LeftOutItem[]; online: LeftOutItem[]; onlineCount: number; onlineBytes: number; localCount: number; localBytes: number; }
export interface ImagePreflight { systemDrive: string; used: number; rootFolders: string[]; programFolders: string[]; drives: { letter: string; label: string; fs: string; free: number; usable: boolean }[]; }
export interface ImageResult { folder: string; size: number; excluded: string[]; unsureExclusions: boolean; verified: 'ok' | 'damaged' | 'unknown'; verifyNote: string; cloudCopied: number; cloudFailed: number; }
