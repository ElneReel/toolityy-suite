import { blockRemoteContent, mailFrameCsp } from './utils/mailRemoteContent';
import './styles/app.css';
import { FileReadDto, isTauriRuntime, MailAccount, MailFolder, MailMessage, MailProvider, rustApi, UpdateCheckResult } from './api/tauriBridge';
import { ensureDocumentFonts, populateFontSelect, preloadCachedFonts } from './api/fonts';
// Heavy apps are NOT statically imported: their mount functions are loaded with
// dynamic import() on first open of their view (see switchApp). Only the
// controller types are imported here (erased at compile time, zero runtime cost).
import type { SheetsController } from './apps/sheets';
import type { PhotoViewerController } from './apps/photos';
import type { MediaPlayerController } from './apps/mediaPlayer';
import type { VideoEditorController } from './apps/videoEditor';
import type { MusicPlayerController } from './apps/musicPlayer';
import type { ToolboxController } from './apps/toolbox';
import type { WinToolsController } from './apps/winTools';
import type { ExplorerController } from './apps/explorer';
import { GROUPS as WIN_TOOL_GROUPS } from './wintools/catalog';
import { wt } from './wintools/api';
import { listen } from '@tauri-apps/api/event';
import { applySuiteLanguage, getUiStrings, installTranslatedContextMenu, SUITE_LANGS } from './utils/i18n';
import { normalizeSavePath } from './utils/pathFormat';
import { GIRLY_SVG_ICONS, GIRLY_TILE_STYLES, type SuiteThemeMode } from './utils/girlyIcons';
import { openTemplatesGalleryModal, syncSoutienCatalogOnline } from './utils/officeTemplates';
import { analyzeMailSafety } from './utils/securityAudit';
import { installCloseGuard, mayClose, type UnsavedSource } from './utils/closeGuard';

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m] || m));

function sanitizeRichHtml(raw: string, allowStyleTag = false): string {
  const dp = (window as any).DOMPurify;
  const forbid = ['script', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'select', 'meta', 'link', 'base'];
  if (!allowStyleTag) forbid.push('style');
  if (dp) {
    return dp.sanitize(raw, {
      WHOLE_DOCUMENT: false,
      ADD_TAGS: allowStyleTag ? ['style'] : [],
      ADD_ATTR: ['target', 'bgcolor', 'align', 'valign', 'cellpadding', 'cellspacing', 'border', 'background', 'width', 'height', 'style', 'class', 'color', 'face', 'size'],
      FORBID_TAGS: forbid,
      FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover', 'onfocus', 'onblur', 'onmouseenter']
    });
  }
  return raw
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<(iframe|object|embed|form|meta|link|base)\b[^>]*>([\s\S]*?<\/\1>)?/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*(["'])\s*javascript:[\s\S]*?\2/gi, '$1="#"');
}

function fmtBytes(n: number): string {
  if (!n) return '0 o';
  const u = ['o', 'Ko', 'Mo', 'Go'];
  let i = 0, v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i ? 1 : 0)} ${u[i]}`;
}

function base64ToUint8(b64: string): Uint8Array {
  const bin = atob(b64 || '');
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => {
      const s = String(fr.result || '');
      const idx = s.indexOf(',');
      resolve(idx >= 0 ? s.slice(idx + 1) : s);
    };
    fr.onerror = reject;
    fr.readAsDataURL(blob);
  });
}

let toastTimer: number | undefined;
function showToast(msg: string) {
  const el = document.getElementById('t365Toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove('show'), 4000);
}

// Called once, while the content is still there, however the modal is closed.
let onModalClose: (() => void) | null = null;
function leaveModal() {
  const fn = onModalClose;
  onModalClose = null;
  fn?.();
}
function openModal(html: string): HTMLElement {
  leaveModal();
  const bd = document.getElementById('t365ModalBackdrop')!;
  const box = document.getElementById('t365ModalBox')!;
  box.innerHTML = html;
  bd.style.display = 'flex';
  return box;
}
function closeModal() {
  leaveModal();
  document.getElementById('t365ModalBackdrop')!.style.display = 'none';
  // Emptied, otherwise the music studio (iframe) keeps playing and recording.
  document.getElementById('t365ModalBox')!.innerHTML = '';
}
document.getElementById('t365ModalBackdrop')!.addEventListener('click', (e) => {
  if ((e.target as HTMLElement).id === 't365ModalBackdrop') closeModal();
});

let activeSaveDialogCount = 0;

async function desktopDownloadBlob(blob: Blob, filename = 'document'): Promise<boolean> {
  if (!isTauriRuntime()) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    showToast(`💾 Téléchargé : ${filename}`);
    return true;
  }
  if (activeSaveDialogCount > 0) return false;
  activeSaveDialogCount++;
  try {
    const ext = (filename.split('.').pop() || '').toLowerCase();
    const filters = ext ? [{ name: `Fichier .${ext.toUpperCase()}`, extensions: [ext] }] : undefined;
    let outPath = await rustApi.saveFilePath(filename, filters);
    if (!outPath) {
      showToast('Enregistrement annulé.');
      return false;
    }
    // Normalize duplicated trailing extensions (e.g. .png.png from Linux GTK dialogs) and ensure expected extension
    outPath = normalizeSavePath(outPath, ext);
    const b64 = await blobToBase64(blob);
    await rustApi.writeBase64File(outPath, b64);
    const parts = outPath.split(/[\\/]/);
    const savedName = parts.pop() || filename;
    const parentName = parts.pop() || '';
    showToast(`💾 Enregistré : ${savedName}${parentName ? ` (dans ${parentName})` : ''}`);
    return true;
  } catch (err) {
    showToast('Erreur lors de l’enregistrement : ' + String(err));
    return false;
  } finally {
    activeSaveDialogCount = Math.max(0, activeSaveDialogCount - 1);
  }
}

async function desktopDownloadBlobVoid(blob: Blob, filename = 'document'): Promise<void> {
  await desktopDownloadBlob(blob, filename);
}

function makeStudioHelpers(rootEl: HTMLElement) {
  return {
    $: (sel: string) => rootEl.querySelector(sel) || document.querySelector(sel),
    $$: (sel: string) => Array.from(rootEl.querySelectorAll(sel)),
    showToast: (msg: string) => {
      // Avoid premature "exporté / téléchargé" toast from legacy sync callers while native Save dialog is open
      if (activeSaveDialogCount > 0 && /(exporté|téléchargé|prête à imprimer)/i.test(msg)) return;
      showToast(msg);
    },
    downloadBlob: desktopDownloadBlob,
    incrementProcessed: () => {},
    bindDropzone: (zoneEl: HTMLElement | null, inputEl: HTMLInputElement | null, onFiles: (f: File[]) => void) => {
      if (!zoneEl || !inputEl) return;
      zoneEl.addEventListener('click', (e) => {
        const t = e.target as HTMLElement;
        if (t.tagName !== 'INPUT' && t.tagName !== 'BUTTON') inputEl.click();
      });
      inputEl.addEventListener('change', () => {
        if (inputEl.files?.length) onFiles(Array.from(inputEl.files));
      });
      zoneEl.addEventListener('dragover', (e) => { e.preventDefault(); zoneEl.classList.add('dragover'); });
      zoneEl.addEventListener('dragleave', () => zoneEl.classList.remove('dragover'));
      zoneEl.addEventListener('drop', (e) => {
        e.preventDefault();
        zoneEl.classList.remove('dragover');
        if (e.dataTransfer?.files?.length) onFiles(Array.from(e.dataTransfer.files));
      });
    }
  };
}

// =========================================================================
// GLOBAL STATE
// =========================================================================
const APP_TITLES: Record<string, string> = {
  home: 'Accueil',
  mail: 'Messagerie',
  calendar: 'Calendrier',
  contacts: 'Contacts',
  notes: 'Notes & Tâches',
  docs: 'Écrire — Documents',
  sheets: 'Tableur',
  slides: 'Diaporama',
  pdf: 'Éditeur PDF',
  photos: 'Visionneuse & Retouche Photo',
  media: 'Lecteur Vidéo',
  videoeditor: 'Montage Vidéo Multipiste',
  music: 'Musique Hi-Fi Puriste',
  cloud: 'Mes Clouds (OneDrive, Google Drive…)',
  tvserver: 'Serveur TV & Maison (DLNA / Web)',
  drop: 'Toolityy Drop — Pont PC ↔ Téléphone',
  explorer: 'Fichiers et archives',
  wintools: 'Outils Windows',
  toolbox: 'Boîte à outils',
  settings: 'Paramètres'
};

interface CalEvent { id: string; title: string; date: string; time: string; color: string; }
interface Contact { id: string; name: string; email: string; phone: string; company: string; notes: string; }
interface NoteItem { id: string; title: string; body: string; updatedAt: string; }
interface TaskItem { id: string; title: string; prio: string; due: string; done: boolean; }
interface MailRule {
  id: string;
  field?: 'any' | 'from' | 'subject';
  keyword: string;
  action: 'star' | 'move' | 'category' | 'delete';
  targetFolder?: string;
  targetCategory?: string;
  enabled?: boolean;
}
interface MailDelegate {
  id: string;
  name: string;
  email: string;
  accountId: string;
  permission: 'send_as' | 'send_on_behalf' | 'read_only';
}
interface MailPrefs {
  checkIntervalMin: number;
  checkIntervalSec?: number;
  messageLimit: number;
  confirmDelete: boolean;
  addSigNew: boolean;
  addSigReply: boolean;
  blockRemoteImages: boolean;
  /** Set once the "blocked by default" setting has been applied to saved preferences. */
  imageBlockDefaultApplied?: boolean;
  readerTextSize: 'normal' | 'large' | 'xlarge';
  readingPane?: 'right' | 'bottom' | 'off';
  density?: 'compact' | 'normal' | 'comfortable';
  sortBy?: 'date_desc' | 'date_asc' | 'from' | 'subject';
  delegates?: MailDelegate[];
  categories?: Record<string, string>;
  folderOrder?: Record<string, string[]>;
  favoriteFolders?: Record<string, string[]>;
  outOfOffice?: { enabled: boolean; from: string; to: string; message: string };
  rules: MailRule[];
}
interface AppSettings {
  dark?: boolean;
  theme?: SuiteThemeMode;
  textSize?: 'normal' | 'large' | 'xlarge';
  autoCheckUpdates?: boolean;
  autoDownloadFonts?: boolean;
  lang?: string;
  langChosen?: boolean;
}

let calendarEvents: CalEvent[] = [];
let contactsList: Contact[] = [];
let notesList: NoteItem[] = [];
let tasksList: TaskItem[] = [];
let appSettings: AppSettings = { dark: false, textSize: 'normal', autoCheckUpdates: true, autoDownloadFonts: true };
interface MailDraft {
  id: string;
  accountId: string;
  to: string;
  cc: string;
  bcc: string;
  fromOverride: string;
  priority: string;
  requestReadReceipt: boolean;
  subject: string;
  body: string;
  attachmentPaths: string[];
  updatedAt: string;
}
interface MailOutboxItem {
  id: string;
  accountId: string;
  to: string;
  cc: string;
  bcc: string;
  fromOverride: string;
  priority: string;
  requestReadReceipt: boolean;
  subject: string;
  text: string;
  html: string;
  attachmentPaths: string[];
  status: 'pending' | 'failed';
  lastError: string;
  createdAt: string;
}
let mailDrafts: MailDraft[] = [];
let mailOutbox: MailOutboxItem[] = [];
const allowRemoteImagesUids = new Set<string>();

let mailPrefs: MailPrefs = {
  checkIntervalMin: 0,
  checkIntervalSec: 10,
  messageLimit: 40,
  confirmDelete: true,
  addSigNew: true,
  addSigReply: true,
  blockRemoteImages: true,
  readerTextSize: 'normal',
  rules: []
};
let updateInfo: UpdateCheckResult | null = null;
let updateDismissed = false;
let updateReady = false; // downloaded and checked: installed when the program closes

const mounted: Record<string, boolean> = {};
let sheetsCtrl: SheetsController | null = null;
interface DocImport { fonts: string[]; warnings: string[] }
interface DocsController {
  importFile(name: string, bytes: Uint8Array): Promise<DocImport | null>;
  loadHtml(title: string, html: string, info?: { losses?: string[]; openedTitle?: string }): void;
  canReplace(): Promise<boolean>;
  saveDocx(): Promise<boolean>;
  isDirty(): boolean;
  flush(): void;
  ready: Promise<void>;
}
interface SlidesController {
  openPptx(bytes: Uint8Array, name: string): Promise<DocImport | null>;
  loadDeck(deck: unknown): void;
  canReplace(): Promise<boolean>;
  setFont(font: string): void;
  getFont(): string;
  isDirty(): boolean;
  flush(): void;
  ready: Promise<void>;
}
let docsCtrl: DocsController | null = null;
let slidesCtrl: SlidesController | null = null;
let photoCtrl: PhotoViewerController | null = null;
let pdfCtrl: { hasUnsavedChanges: () => boolean } | null = null;
let mediaCtrl: MediaPlayerController | null = null;
let videoEditorCtrl: VideoEditorController | null = null;
let musicCtrl: MusicPlayerController | null = null;
let toolboxCtrl: ToolboxController | null = null;
let winToolsCtrl: WinToolsController | null = null;
let explorerCtrl: ExplorerController | null = null;
let mailSyncIntervalId: number | null = null;

function getActiveTheme(): SuiteThemeMode {
  if (appSettings.theme === 'girly' || appSettings.theme === 'dark' || appSettings.theme === 'light') {
    return appSettings.theme;
  }
  return appSettings.dark ? 'dark' : 'light';
}

function applyAppearance() {
  const thm = getActiveTheme();
  const isDark = thm === 'dark';
  const isGirly = thm === 'girly';
  document.body.classList.toggle('t365-dark', isDark);
  document.body.classList.toggle('theme-dark', isDark);
  document.body.classList.toggle('t365-girly', isGirly);
  document.body.classList.toggle('theme-girly', isGirly);
  document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
  document.body.classList.toggle('t365-text-lg', appSettings.textSize === 'large');
  document.body.classList.toggle('t365-text-xl', appSettings.textSize === 'xlarge');

  const topThemeBtn = document.getElementById('topThemeBtn');
  if (topThemeBtn) {
    if (isGirly) {
      topThemeBtn.innerHTML = '💖 <span class="t-lbl">Ultra Girly</span>';
    } else if (isDark) {
      topThemeBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg><span class="t-lbl">Sombre</span>';
    } else {
      topThemeBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><line x1="12" y1="2" x2="12" y2="4"/><line x1="12" y1="20" x2="12" y2="22"/><line x1="4.93" y1="4.93" x2="6.34" y2="6.34"/><line x1="17.66" y1="17.66" x2="19.07" y2="19.07"/><line x1="2" y1="12" x2="4" y2="12"/><line x1="20" y1="12" x2="22" y2="12"/><line x1="4.93" y1="19.07" x2="6.34" y2="17.66"/><line x1="17.66" y1="6.34" x2="19.07" y2="4.93"/></svg><span class="t-lbl">Clair</span>';
    }
    topThemeBtn.title = 'Changer le thème (Clair / Sombre / Ultra Girly)';
  }

  const brandSub = document.querySelector('.t365-brand-text span');
  if (brandSub) {
    brandSub.textContent = isGirly ? '🎀 Édition Ultra Girly ♡' : getUiStrings(appSettings.lang || 'fr').brandSub;
  }

  document.querySelectorAll<HTMLButtonElement>('.t365-nav-btn[data-app]').forEach((btn) => {
    const appId = btn.dataset.app || '';
    const svg = btn.querySelector('.t365-ic svg');
    if (!svg) return;
    if (svg.getAttribute('data-orig-svg') === null) {
      svg.setAttribute('data-orig-svg', svg.innerHTML);
    }
    const girlyInner = GIRLY_SVG_ICONS[appId];
    if (isGirly && girlyInner) {
      svg.innerHTML = girlyInner;
    } else {
      const orig = svg.getAttribute('data-orig-svg');
      if (orig !== null) svg.innerHTML = orig;
    }
  });
}

async function applyThemeSelection(nextTheme: SuiteThemeMode) {
  appSettings.theme = nextTheme;
  appSettings.dark = nextTheme === 'dark';
  applyAppearance();
  if (currentAppId === 'home') void renderHomeView();
  if (currentAppId === 'settings') void renderSettingsView();
  await rustApi.storeSet('settings', appSettings).catch(() => false);
  if (nextTheme === 'girly') {
    showToast('💖 Thème Ultra Girly activé !');
  }
}

let currentAppId = 'home';
let miniNowPlaying: { source: 'music' | 'media'; active: boolean; title: string; cover: string; playing: boolean; cur: number; dur: number } | null = null;

function fmtMiniTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function syncVideoElementDocking() {
  const vid = document.getElementById('mpVideo') as HTMLVideoElement | null;
  const slot = document.getElementById('t365MpVideoSlot') as HTMLElement | null;
  const stage = document.getElementById('mpStage') as HTMLElement | null;
  if (!vid || !slot || !stage) return;
  const wantDockedVideo = Boolean(miniNowPlaying && miniNowPlaying.active && miniNowPlaying.source === 'media' && currentAppId !== 'media');
  if (wantDockedVideo) {
    slot.style.display = 'flex';
    if (vid.parentElement !== slot) slot.appendChild(vid);
  } else {
    slot.style.display = 'none';
    if (vid.parentElement !== stage) {
      const viz = document.getElementById('mpAudioViz');
      if (viz && viz.parentElement === stage) stage.insertBefore(vid, viz);
      else stage.appendChild(vid);
    }
  }
}

function updateMiniPlayerWidget() {
  const el = document.getElementById('t365MiniPlayer');
  if (!el) return;
  syncVideoElementDocking();
  if (!miniNowPlaying || !miniNowPlaying.active || currentAppId === miniNowPlaying.source) {
    el.style.display = 'none';
    return;
  }
  el.style.display = 'flex';
  const ic = document.getElementById('t365MpIcon')!;
  if (miniNowPlaying.cover) ic.innerHTML = `<img src="${miniNowPlaying.cover}" alt="" />`;
  else ic.textContent = miniNowPlaying.source === 'music' ? '🎵' : '🎬';
  document.getElementById('t365MpTitle')!.textContent = miniNowPlaying.title || 'En cours';
  document.getElementById('t365MpTime')!.textContent = `${fmtMiniTime(miniNowPlaying.cur)} / ${fmtMiniTime(miniNowPlaying.dur)}`;
  const pct = miniNowPlaying.dur > 0 ? Math.min(100, (miniNowPlaying.cur / miniNowPlaying.dur) * 100) : 0;
  (document.getElementById('t365MpBar') as HTMLElement).style.width = `${pct.toFixed(1)}%`;
  document.getElementById('t365MpPlay')!.textContent = miniNowPlaying.playing ? '⏸' : '▶';
}

window.addEventListener('t365-nowplaying', (e: Event) => {
  miniNowPlaying = (e as CustomEvent).detail;
  updateMiniPlayerWidget();
});

window.addEventListener('t365-open-newwin', (e: Event) => {
  const appId = (e as CustomEvent).detail?.appId || currentAppId;
  const title = getUiStrings().titles[appId] || APP_TITLES[appId] || 'Toolityy Suite';
  rustApi.openAppWindow(appId, title).catch((err) => showToast(String(err)));
});

document.getElementById('t365MpOpen')?.addEventListener('click', () => { if (miniNowPlaying) switchApp(miniNowPlaying.source); });
document.getElementById('t365MpPrev')?.addEventListener('click', () => { if (miniNowPlaying) window.dispatchEvent(new CustomEvent('t365-miniplayer-cmd', { detail: { source: miniNowPlaying.source, cmd: 'prev' } })); });
document.getElementById('t365MpPlay')?.addEventListener('click', () => {
  if (!miniNowPlaying) return;
  window.dispatchEvent(new CustomEvent('t365-miniplayer-cmd', { detail: { source: miniNowPlaying.source, cmd: 'toggle' } }));
  miniNowPlaying.playing = !miniNowPlaying.playing;
  updateMiniPlayerWidget();
});
document.getElementById('t365MpNext')?.addEventListener('click', () => { if (miniNowPlaying) window.dispatchEvent(new CustomEvent('t365-miniplayer-cmd', { detail: { source: miniNowPlaying.source, cmd: 'next' } })); });
document.getElementById('t365MpDetach')?.addEventListener('click', () => {
  if (!miniNowPlaying) return;
  window.dispatchEvent(new CustomEvent('t365-miniplayer-cmd', { detail: { source: miniNowPlaying.source, cmd: 'detach' } }));
  miniNowPlaying = null;
  updateMiniPlayerWidget();
});
document.getElementById('t365MpStop')?.addEventListener('click', () => {
  if (!miniNowPlaying) return;
  window.dispatchEvent(new CustomEvent('t365-miniplayer-cmd', { detail: { source: miniNowPlaying.source, cmd: 'stop' } }));
  miniNowPlaying = null;
  updateMiniPlayerWidget();
});

// =========================================================================
// LAZY CLASSIC SCRIPTS — vendors & studio modules (formerly all loaded from
// index.html at startup: ~1.5 MB parsed before the first screen). Each one is
// now fetched once, memoized, on first open of the view that needs it.
// Dependencies are awaited BEFORE the module that consumes them.
// =========================================================================
const scriptPromises = new Map<string, Promise<void>>();
function loadScriptOnce(src: string): Promise<void> {
  const existing = scriptPromises.get(src);
  if (existing) return existing;
  const p = new Promise<void>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => resolve();
    s.onerror = () => { scriptPromises.delete(src); reject(new Error(`Échec de chargement : ${src}`)); };
    document.head.appendChild(s);
  });
  scriptPromises.set(src, p);
  return p;
}
const VENDOR_SCRIPT = {
  jszip: './vendor/jszip.min.js',
  purify: './vendor/purify.min.js',
  pdfLib: './vendor/pdf-lib.min.js',
  pdfJs: './vendor/pdf.min.js',
  qrcode: './vendor/qrcode.js',
  tesseract: './vendor/tesseract.min.js'
} as const;
const MODULE_SCRIPT = {
  pdfStudio: './modules/pdf-studio.js',
  exifStudio: './modules/exif-studio.js',
  idPhotoStudio: './modules/id-photo-studio.js',
  officeDocs: './modules/office-docs.js',
  officeSlides: './modules/office-slides.js'
} as const;
function ensureScripts(srcs: readonly string[]): Promise<void[]> {
  return Promise.all(srcs.map((s) => loadScriptOnce(s)));
}

async function switchApp(appId: string): Promise<void> {
  if (!APP_TITLES[appId]) return;
  currentAppId = appId;
  document.querySelectorAll<HTMLButtonElement>('.t365-nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.app === appId));
  document.querySelectorAll<HTMLElement>('.t365-view').forEach((v) => v.classList.toggle('active', v.id === `view-${appId}`));
  const ui = getUiStrings();
  document.getElementById('t365AppTitle')!.textContent = ui.titles[appId] || APP_TITLES[appId];
  updateMiniPlayerWidget();

  if (appId === 'home') renderHomeView();
  if (appId === 'mail') { await ensureScripts([VENDOR_SCRIPT.purify]); renderMailView(); }
  if (appId === 'calendar') renderCalendarView();
  if (appId === 'contacts') renderContactsView();
  if (appId === 'notes') renderNotesTasksView();
  if (appId === 'settings') renderSettingsView();

  if (appId === 'docs' && !mounted.docs) {
    mounted.docs = true;
    await ensureScripts([VENDOR_SCRIPT.purify, VENDOR_SCRIPT.jszip, MODULE_SCRIPT.officeDocs]);
    mountDocsStudio();
  }
  if (appId === 'sheets' && !mounted.sheets) {
    mounted.sheets = true;
    const m = await import('./apps/sheets');
    sheetsCtrl = m.mountRustSheets(document.getElementById('view-sheets')!, { showToast });
  }
  if (appId === 'slides' && !mounted.slides) {
    mounted.slides = true;
    await ensureScripts([VENDOR_SCRIPT.jszip, VENDOR_SCRIPT.pdfLib, MODULE_SCRIPT.officeSlides]);
    mountSlidesStudio();
  }
  if (appId === 'pdf' && !mounted.pdf) {
    mounted.pdf = true;
    await ensureScripts([VENDOR_SCRIPT.pdfJs, VENDOR_SCRIPT.pdfLib, VENDOR_SCRIPT.jszip, VENDOR_SCRIPT.tesseract, MODULE_SCRIPT.pdfStudio]);
    const v = document.getElementById('view-pdf')!;
    pdfCtrl = (window as any).renderPdfStudioPro?.(v, makeStudioHelpers(v)) ?? null;
  }
  if (appId === 'photos' && !mounted.photos) {
    mounted.photos = true;
    // photos/lightroom optionally export to PDF through window.PDFLib (guarded
    // in their code): preload it so the feature behaves exactly as before.
    await ensureScripts([VENDOR_SCRIPT.pdfLib]);
    const m = await import('./apps/photos');
    photoCtrl = m.mountPhotoViewer(document.getElementById('view-photos')!, {
      showToast, downloadBlob: desktopDownloadBlob,
      openInToolbox: (tab) => { void switchApp('toolbox').then(() => toolboxCtrl?.openTab(tab)); }
    });
  }
  if (appId === 'media' && !mounted.media) {
    mounted.media = true;
    const m = await import('./apps/mediaPlayer');
    mediaCtrl = m.mountMediaPlayer(document.getElementById('view-media')!, { showToast, downloadBlob: desktopDownloadBlobVoid });
  }
  if (appId === 'videoeditor' && !mounted.videoeditor) {
    mounted.videoeditor = true;
    const m = await import('./apps/videoEditor');
    videoEditorCtrl = m.mountVideoEditor(document.getElementById('view-videoeditor')!, { showToast, downloadBlob: desktopDownloadBlobVoid });
  }
  if (appId === 'music' && !mounted.music) {
    mounted.music = true;
    const m = await import('./apps/musicPlayer');
    musicCtrl = m.mountMusicPlayer(document.getElementById('view-music')!, {
      showToast,
      openInToolbox: (tab) => { void switchApp('toolbox').then(() => toolboxCtrl?.openTab(tab)); }
    });
  }
  if (appId === 'cloud' && !mounted.cloud) {
    mounted.cloud = true;
    const m = await import('./apps/cloudDrive');
    m.mountCloudDrive(document.getElementById('view-cloud')!, {
      showToast,
      openPath: async (p) => { await routeOpenedFile(await rustApi.readFileDirect(p)); }
    });
  }
  if (appId === 'tvserver' && !mounted.tvserver) {
    mounted.tvserver = true;
    await ensureScripts([VENDOR_SCRIPT.qrcode]);
    const m = await import('./apps/mediaServer');
    m.mountMediaServerView(document.getElementById('view-tvserver')!, { showToast });
  }
  if (appId === 'drop' && !mounted.drop) {
    mounted.drop = true;
    await ensureScripts([VENDOR_SCRIPT.qrcode]);
    const m = await import('./apps/quickDrop');
    m.mountQuickDropView(document.getElementById('view-drop')!, {
      showToast,
      openPath: async (p) => { await routeOpenedFile(await rustApi.readFileDirect(p)); }
    });
  }
  if (appId === 'explorer' && !explorerCtrl) {
    const m = await import('./apps/explorer');
    explorerCtrl ??= await m.mountExplorer(document.getElementById('view-explorer')!, { showToast, openFile: async (p) => { await routeOpenedFile(await rustApi.readFileDirect(p)); } });
  }
  if (appId === 'wintools' && !winToolsCtrl) {
    const m = await import('./apps/winTools');
    winToolsCtrl ??= await m.mountWinTools(document.getElementById('view-wintools')!, showToast);
  }
  if (appId === 'toolbox' && !mounted.toolbox) {
    mounted.toolbox = true;
    // The toolbox renders the EXIF / ID-photo studios and QR codes on tab open
    // (guarded window.* lookups in toolbox.ts): preload their scripts + vendors.
    await ensureScripts([VENDOR_SCRIPT.qrcode, VENDOR_SCRIPT.jszip, VENDOR_SCRIPT.pdfLib, MODULE_SCRIPT.exifStudio, MODULE_SCRIPT.idPhotoStudio]);
    const m = await import('./apps/toolbox');
    const v = document.getElementById('view-toolbox')!;
    toolboxCtrl = m.mountRustToolbox(v, makeStudioHelpers(v));
  }
}

const unsavedSources: UnsavedSource[] = [
    { label: 'Documents', isUnsaved: () => docsCtrl?.isDirty(), flush: () => docsCtrl?.flush() },
    { label: 'Tableur', isUnsaved: () => sheetsCtrl?.hasUnsavedChanges(), flush: () => sheetsCtrl?.flush() },
    { label: 'Diaporama', isUnsaved: () => slidesCtrl?.isDirty(), flush: () => slidesCtrl?.flush() },
    { label: 'PDF', isUnsaved: () => pdfCtrl?.hasUnsavedChanges() },
    { label: 'Retouche photo', isUnsaved: () => photoCtrl?.hasUnsavedChanges() },
    { label: 'Montage vidéo', isUnsaved: () => videoEditorCtrl?.hasUnsavedChanges() }
];
if (isTauriRuntime()) {
  const mainWindow = !(window as any).__T365_LAUNCH__?.app;
  if (mainWindow) {
    void listen('wt-quit', async () => { if (await mayClose(unsavedSources)) await wt.quit(); });
    void listen<string>('wt-open-file', async (e) => { await routeOpenedFile(await rustApi.readFileDirect(e.payload)); });
  }
  installCloseGuard(unsavedSources, mainWindow ? wt.keepRunning : undefined).catch((err) => console.warn('Close guard unavailable:', err));
}

// Drafts too big for localStorage go to the application folder.
const makeOfficeHelpers = (rootEl: HTMLElement) => ({
  ...makeStudioHelpers(rootEl),
  storeDraft: (key: string, value: unknown) => rustApi.storeSet(key, value),
  readDraft: (key: string) => rustApi.storeGet<unknown>(key, null)
});

// =========================================================================
// DOCUMENTS (.DOCX) & DIAPORAMA (.PPTX) WITH 33 FREE FONTS + AUTO-DOWNLOAD
// =========================================================================
function mountDocsStudio() {
  const v = document.getElementById('view-docs')!;
  v.innerHTML = `
    <div class="rs-rust-banner">
      <button type="button" class="t-btn t-btn-sm" id="rDocOpen">📂 Ouvrir un fichier Word (.docx)</button>
      <button type="button" class="t-btn t-btn-primary t-btn-sm" id="rDocSave">💾 Enregistrer en Word (.docx)</button>
      <button type="button" class="t-btn t-btn-sm" id="rDocTemplates">📚 Modèles (CV, Classiques &amp; SoutienCitoyen)</button>
      <span id="rDocPerf" class="t-muted" style="margin-left:auto;">33 polices libres + 220+ modèles CV &amp; SoutienCitoyen</span>
    </div>
    <div id="rDocInner"></div>
  `;
  const inner = v.querySelector('#rDocInner') as HTMLElement;
  docsCtrl = (window as any).renderOfficeDocsTool?.(inner, makeOfficeHelpers(inner)) ?? null;

  const openDocTemplates = () => {
    void openTemplatesGalleryModal({
      showToast,
      onSelectTemplate: async ({ title, html }) => {
        if (await docsCtrl?.canReplace()) docsCtrl?.loadHtml(title, sanitizeRichHtml(html, false));
      }
    });
  };
  (window as any).t365OpenDocTemplates = openDocTemplates;
  v.querySelector('#rDocTemplates')!.addEventListener('click', openDocTemplates);
  void syncSoutienCatalogOnline();

  // Upgrade the Docs font dropdown with all 33 royalty-free fonts + auto-download on select!
  const fontSel = inner.querySelector<HTMLSelectElement>('#odFontName');
  if (fontSel) {
    populateFontSelect(fontSel, (chosen) => {
      try { document.execCommand('fontName', false, chosen); } catch {}
      showToast(`Police « ${chosen} » prête !`);
    });
  }

  v.querySelector('#rDocOpen')!.addEventListener('click', async () => {
    const p = await rustApi.pickFile([{ name: 'Document Word (.docx)', extensions: ['docx'] }]);
    if (p[0]) await loadDocxFile(p[0]);
  });

  v.querySelector('#rDocSave')!.addEventListener('click', () => { void docsCtrl?.saveDocx(); });
}

async function loadDocxFile(filePath: string, opened?: FileReadDto) {
  await switchApp('docs');
  try {
    if (!docsCtrl) throw new Error('module Documents non chargé');
    const file = opened ?? await rustApi.readFileDirect(filePath);
    let res: DocImport | null;
    if (file.base64) {
      res = await docsCtrl.importFile(file.name, base64ToUint8(file.base64));
    } else {
      // Too big to be read here (more than 80 MB): text only.
      await docsCtrl.ready;
      if (!await docsCtrl.canReplace()) return;
      const txt = await rustApi.readDocxRust(filePath);
      const lost = ['images, tableaux et mise en forme (fichier trop volumineux : seul le texte est lu)'];
      docsCtrl.loadHtml(txt.title, sanitizeRichHtml(txt.html, false), { losses: lost, openedTitle: txt.title });
      res = { fonts: txt.fonts || [], warnings: lost };
    }
    if (!res) return;
    if (res.fonts.length && appSettings.autoDownloadFonts !== false) ensureDocumentFonts(res.fonts, showToast);
    const perf = document.getElementById('rDocPerf');
    if (perf) perf.textContent = res.warnings.length ? `⚠ Non conservé à l’enregistrement : ${res.warnings.join(', ')}` : `Document ouvert${res.fonts.length ? ` • Polices : ${res.fonts.slice(0, 3).join(', ')}` : ''}`;
  } catch (err) {
    showToast('Impossible d’ouvrir ce document Word : ' + String(err));
  }
}
function mountSlidesStudio() {
  const v = document.getElementById('view-slides')!;
  v.innerHTML = `
    <div class="rs-rust-banner">
      <button type="button" class="t-btn t-btn-sm" id="rPptOpen">📂 Ouvrir un diaporama PowerPoint (.pptx)</button>
      <select class="t-select" id="rPptFont" style="max-width:190px;padding:4px 8px;font-size:0.78rem;" title="Police du diaporama"></select>
      <span id="rPptPerf" class="t-muted" style="margin-left:auto;">Présentations 16:9 plein écran</span>
    </div>
    <div id="rPptInner"></div>
  `;
  const inner = v.querySelector('#rPptInner') as HTMLElement;
  slidesCtrl = (window as any).renderOfficeSlidesTool?.(inner, makeOfficeHelpers(inner)) ?? null;

  const fontSel = v.querySelector('#rPptFont') as HTMLSelectElement;
  void populateFontSelect(fontSel, (chosen) => {
    slidesCtrl?.setFont(chosen);
    showToast(`Police « ${chosen} » appliquée au diaporama !`);
  }).then(async () => {
    await slidesCtrl?.ready;
    const font = slidesCtrl?.getFont();
    if (font) fontSel.value = font;
  });

  v.querySelector('#rPptOpen')!.addEventListener('click', async () => {
    const p = await rustApi.pickFile([{ name: 'Présentation PowerPoint (.pptx)', extensions: ['pptx'] }]);
    if (p[0]) await loadPptxFile(p[0]);
  });
}

async function loadPptxFile(filePath: string, opened?: FileReadDto) {
  await switchApp('slides');
  try {
    if (!slidesCtrl) throw new Error('module Diaporama non chargé');
    const file = opened ?? await rustApi.readFileDirect(filePath);
    let res: DocImport | null;
    if (file.base64) {
      res = await slidesCtrl.openPptx(base64ToUint8(file.base64), file.name);
    } else {
      // Too big to be read here (more than 80 MB): text only.
      await slidesCtrl.ready;
      if (!await slidesCtrl.canReplace()) return;
      const txt = await rustApi.readPptxRust(filePath);
      const lost = ['images, notes et mise en page (fichier trop volumineux : seul le texte est lu)'];
      const id = () => 'it_' + Math.random().toString(36).slice(2, 10);
      slidesCtrl.loadDeck({
        title: txt.title,
        openedTitle: txt.title,
        losses: lost,
        theme: 'blue',
        slides: txt.slides.map((s) => ({
          id: id(),
          notes: '',
          items: [
            { id: id(), type: 'text', x: 0.06, y: 0.08, w: 0.88, h: 0.16, text: s.title, size: 34, bold: true, color: '#0f172a', align: 'left' },
            ...(s.body ? [{ id: id(), type: 'text', x: 0.06, y: 0.28, w: 0.88, h: 0.62, text: s.body, size: 20, bold: false, color: '#334155', align: 'left' }] : [])
          ]
        }))
      });
      showToast(`Diaporama « ${txt.title} » ouvert, texte seulement.`);
      res = { fonts: txt.fonts || [], warnings: lost };
    }
    if (!res) return;
    if (res.fonts.length && appSettings.autoDownloadFonts !== false) ensureDocumentFonts(res.fonts, showToast);
    const perf = document.getElementById('rPptPerf');
    if (perf) perf.textContent = res.warnings.length ? `⚠ Non conservé à l’enregistrement : ${res.warnings.join(', ')}` : 'Présentations 16:9 plein écran';
  } catch (err) {
    showToast('Impossible d’ouvrir cette présentation : ' + String(err));
  }
}
// =========================================================================
// UNIVERSAL FILE ROUTER (DOUBLE-CLICK WINDOWS / OUVRIR / RECENTS)
// =========================================================================
function dispatchToInput(inp: HTMLInputElement | null, bytes: Uint8Array, name: string, mime: string) {
  if (!inp) return;
  const dt = new DataTransfer();
  dt.items.add(new File([bytes.buffer as ArrayBuffer], name, { type: mime }));
  inp.files = dt.files;
  inp.dispatchEvent(new Event('change', { bubbles: true }));
}

function dispatchMultiToInput(inp: HTMLInputElement | null, items: { bytes: Uint8Array; name: string; mime: string }[]) {
  if (!inp || !items.length) return;
  const dt = new DataTransfer();
  for (const item of items) {
    dt.items.add(new File([item.bytes.buffer as ArrayBuffer], item.name, { type: item.mime }));
  }
  inp.files = dt.files;
  inp.dispatchEvent(new Event('change', { bubbles: true }));
}

async function routeOpenedFile(payload: FileReadDto) {
  const ext = (payload.name.split('.').pop() || '').toLowerCase();
  // The content of files over 80 MB is not transmitted.
  if (!payload.base64 && payload.size && /^(csv|tsv|pdf|txt|md|html|htm|rtf|ics|vcf)$/.test(ext)) {
    showToast(`« ${payload.name} » est trop volumineux pour être ouvert ici (plus de 80 Mo).`);
    return;
  }
  if (ext === 'docx') return loadDocxFile(payload.path, payload);
  if (ext === 'xlsx') { await switchApp('sheets'); await sheetsCtrl?.openXlsxPath(payload.path); return; }
  if (ext === 'csv' || ext === 'tsv') { await switchApp('sheets'); await sheetsCtrl?.openCsvText(payload.name, base64ToUint8(payload.base64)); return; }
  if (ext === 'pptx') return loadPptxFile(payload.path, payload);
  if (ext === 'pdf') {
    await switchApp('pdf');
    window.setTimeout(() => dispatchToInput(document.getElementById('psInput') as HTMLInputElement | null, base64ToUint8(payload.base64), payload.name, 'application/pdf'), 100);
    return;
  }
  if (/^(png|jpe?g|webp|gif|bmp|svg|ico|avif|tiff?|tga|cr2|cr3|nef|arw|dng|raf|orf|rw2|pef|srw|toolityy-img)$/.test(ext)) { await switchApp('photos'); await photoCtrl?.openFile(payload); return; }
  if (ext === 'toolityy-vid') { await switchApp('videoeditor'); await videoEditorCtrl?.openProjectPath(payload.path); return; }
  if (/^(mp4|mkv|webm|avi|mov|m4v|wmv|flv|ts|m2ts|mpg|mpeg|ogv)$/.test(ext)) { await switchApp('media'); await mediaCtrl?.openMediaPath(payload.path); return; }
  if (/^(mp3|wav|flac|ogg|m4a|aac|opus|wma)$/.test(ext)) { await switchApp('music'); await musicCtrl?.openAudioPath(payload.path); return; }
  if (/^(txt|md|html|htm|rtf)$/.test(ext)) {
    await switchApp('docs');
    await docsCtrl?.importFile(payload.name, base64ToUint8(payload.base64));
    return;
  }
  if (ext === 'eml') { await switchApp('mail'); mailState.selectedMsg = await rustApi.mailOpenEml(payload.path); renderMailView(); return; }
  if (ext === 'ics') { await importIcsText(new TextDecoder().decode(base64ToUint8(payload.base64))); switchApp('calendar'); return; }
  if (ext === 'vcf') { await importContactsFromVcf(new TextDecoder().decode(base64ToUint8(payload.base64))); switchApp('contacts'); return; }
  if (ext === 't365enc') { await switchApp('toolbox'); toolboxCtrl?.openTab('crypto', payload.path); return; }
  showToast(/^(doc|xls|ppt)$/.test(ext)
    ? `Ancien format .${ext} non pris en charge : enregistrez d’abord ce fichier en .${ext}x.`
    : `Toolityy ne sait pas ouvrir les fichiers .${ext}.`);
}

document.querySelectorAll<HTMLButtonElement>('.t365-nav-btn[data-app]').forEach((b) => b.addEventListener('click', () => switchApp(b.dataset.app || 'home')));
document.getElementById('t365BrandHome')!.addEventListener('click', () => switchApp('home'));
document.getElementById('topNewWinBtn')?.addEventListener('click', () => {
  const title = getUiStrings().titles[currentAppId] || APP_TITLES[currentAppId] || 'Toolityy Suite';
  rustApi.openAppWindow(currentAppId, title).catch((err) => showToast(String(err)));
});
let winPinned = false;
document.getElementById('topPinWinBtn')?.addEventListener('click', async () => {
  winPinned = !winPinned;
  await rustApi.setWindowAlwaysOnTop(winPinned).catch(() => {});
  const btn = document.getElementById('topPinWinBtn')!;
  btn.classList.toggle('is-active', winPinned);
  btn.title = winPinned ? 'Fenêtre épinglée au premier plan (cliquer pour libérer)' : 'Garder cette fenêtre toujours au premier plan';
  showToast(winPinned ? 'Fenêtre épinglée au premier plan !' : 'Fenêtre désépinglée.');
});
document.getElementById('topDefaultAppsBtn')!.addEventListener('click', () => switchApp('settings'));
document.getElementById('topThemeBtn')!.addEventListener('click', async () => {
  const cur = getActiveTheme();
  const next: SuiteThemeMode = cur === 'light' ? 'dark' : cur === 'dark' ? 'girly' : 'light';
  await applyThemeSelection(next);
});
document.getElementById('topOpenFileBtn')!.addEventListener('click', async () => {
  const picked = await rustApi.pickFile([
    { name: 'Tous fichiers pris en charge', extensions: ['pdf', 'docx', 'xlsx', 'pptx', 'csv', 'txt', 'md', 'eml', 'ics', 'vcf', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'ico', 'avif', 'tif', 'tiff', 'tga', 'cr2', 'cr3', 'nef', 'arw', 'dng', 'raf', 'orf', 'rw2', 'pef', 'srw', 'mp4', 'mkv', 'webm', 'avi', 'mov', 'mp3', 'wav', 'flac', 'm4a', 't365enc'] }
  ], true);
  if (!picked.length) return;
  const pdfPaths = picked.filter((p) => p.toLowerCase().endsWith('.pdf'));
  const otherPaths = picked.filter((p) => !p.toLowerCase().endsWith('.pdf'));
  if (pdfPaths.length > 1) {
    const payloads = await Promise.all(pdfPaths.map((p) => rustApi.readFileDirect(p)));
    await switchApp('pdf');
    window.setTimeout(() => {
      dispatchMultiToInput(
        document.getElementById('psInput') as HTMLInputElement | null,
        payloads.map((f) => ({ bytes: base64ToUint8(f.base64), name: f.name, mime: 'application/pdf' }))
      );
    }, 100);
    for (const op of otherPaths) {
      await routeOpenedFile(await rustApi.readFileDirect(op));
    }
    return;
  }
  for (const fp of picked) {
    await routeOpenedFile(await rustApi.readFileDirect(fp));
  }
});

// =========================================================================
// UPDATE PROMPT (AUTO-CHECK AT STARTUP FROM TOOLITYY.COM)
// =========================================================================
/** Looks for a new version, downloads it quietly and has it installed at closing. */
async function autoUpdate() {
  try {
    const info = await rustApi.updaterCheck();
    if (!info.online || !info.updateAvailable) return;
    const known = updateInfo?.latestVersion === info.latestVersion && updateInfo.updateAvailable;
    if (known && updateReady) return;
    updateInfo = info;
    updateReady = await rustApi.updaterPrepare(info.downloadUrl).catch(() => false);
    if (appSettings.autoCheckUpdates === false) { // switched off during the download
      await rustApi.updaterCancel().catch(() => {});
      updateReady = false;
      return;
    }
    if (updateReady) {
      updateDismissed = false;
      showToast(`Version ${info.latestVersion} prête : elle s’installera à la fermeture.`);
    } else if (!known) {
      showUpdatePopup(info);
    }
    if (document.getElementById('view-home')?.classList.contains('active')) renderHomeView();
  } catch { /* offline: tried again later */ }
}

async function restartForUpdate() {
  if (!await mayClose(unsavedSources)) return;
  try { await rustApi.updaterRestart(); } catch (err) { showToast(String(err)); }
}

async function triggerUpdateInstall(url: string) {
  if (updateReady) return restartForUpdate();
  if (!url) return;
  const sUpdMsg = document.getElementById('sUpdMsg');
  if (sUpdMsg) sUpdMsg.textContent = '⏳ Téléchargement et lancement de la mise à jour…';
  showToast('Téléchargement de la mise à jour en cours…');
  try {
    await rustApi.updaterDownloadAndRun(url);
    if (sUpdMsg) sUpdMsg.textContent = '✅ Mise à jour lancée ! Suivez les étapes à l’écran.';
    showToast('Installeur de mise à jour lancé ! Suivez les étapes à l’écran.');
  } catch (err) {
    if (sUpdMsg) sUpdMsg.textContent = '❌ ' + String(err);
    showToast('Impossible de télécharger la mise à jour : ' + String(err));
  }
}

function showUpdatePopup(info: UpdateCheckResult) {
  const box = openModal(`
    <div class="t-between" style="margin-bottom:10px;">
      <h3 style="margin:0;">✨ Mise à jour disponible (v${esc(info.latestVersion)})</h3>
      <button type="button" class="t-btn t-btn-sm" id="upCl">✕</button>
    </div>
    <p style="margin:0 0 10px;line-height:1.5;">Une nouvelle version de <strong>Toolityy Suite</strong> est disponible (vous avez actuellement la version ${esc(info.currentVersion)}).</p>
    ${info.notes ? `<div style="padding:10px 12px;border-radius:9px;background:var(--t-surface-2);border:1px solid var(--t-border);margin-bottom:14px;font-size:0.85rem;white-space:pre-line;">${esc(info.notes)}</div>` : ''}
    <div class="t-row" style="justify-content:flex-end;">
      <button type="button" class="t-btn" id="upLater">Plus tard</button>
      <button type="button" class="t-btn t-btn-primary" id="upGo">⬇ Installer la mise à jour</button>
    </div>
  `);
  box.querySelector('#upCl')!.addEventListener('click', closeModal);
  box.querySelector('#upLater')!.addEventListener('click', () => { updateDismissed = true; closeModal(); });
  box.querySelector('#upGo')!.addEventListener('click', async () => { closeModal(); await triggerUpdateInstall(info.downloadUrl); });
}

// =========================================================================
// 1. HOME VIEW (SIMPLE, WARM, ZERO TECH JARGON)
// =========================================================================
async function renderHomeView() {
  const v = document.getElementById('view-home')!;
  const [recents, mon] = await Promise.all([
    rustApi.getRecents().catch(() => [] as Awaited<ReturnType<typeof rustApi.getRecents>>),
    rustApi.getSystemMonitor().catch(() => ({ cpuPct: 0, memPct: 0, memUsedMb: 0, memTotalMb: 0, cpuCount: 0, uptimeSec: 0 }))
  ]);
  const todayIso = new Date().toISOString().slice(0, 10);
  const todayEvs = calendarEvents.filter((e) => e.date === todayIso);
  const openTasks = tasksList.filter((t) => !t.done);

  const isGirlyTheme = getActiveTheme() === 'girly';
  const updateBannerHtml = updateInfo?.updateAvailable && !updateDismissed ? `
    <div class="t-upd-banner">
      <div><strong>Mise à jour v${esc(updateInfo.latestVersion)} ${updateReady ? 'prête' : 'disponible'}</strong> — ${updateReady ? 'Elle s’installera quand vous fermerez Toolityy Suite.' : esc(updateInfo.notes || 'Nouvelle version prête à installer.')}</div>
      <div class="t-row">
        <button type="button" class="t-btn t-btn-primary t-btn-sm" id="hUpdNow">${updateReady ? 'Redémarrer maintenant' : 'Mettre à jour'}</button>
        <button type="button" class="t-btn t-btn-sm" id="hUpdHide">Plus tard</button>
      </div>
    </div>
  ` : '';

  if (isGirlyTheme) {
    const proTile = (app: string, title: string, desc: string, grad: string, glow: string, svgInner: string) => {
      const g = GIRLY_TILE_STYLES[app];
      const finalGrad = g ? g.grad : grad;
      const finalGlow = g ? g.glow : glow;
      const finalSvg = g ? g.svg : svgInner;
      return `
      <button type="button" class="t-app-tile" data-j="${app}">
        <div class="t-app-tile-badge" style="background:${finalGrad};--tile-glow:${finalGlow};">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">${finalSvg}</svg>
        </div>
        <div class="t-app-tile-copy">
          <strong>${title}</strong>
          <span>${desc}</span>
        </div>
      </button>
    `;
    };
    v.innerHTML = `
      ${updateBannerHtml}
      <div class="t-hero">
        <div class="t-hero-copy">
          <h2>Toolityy Suite — Édition Ultra Girly ♡</h2>
          <p>Vos documents, e-mails, retouches photo et médias, en local sur votre ordinateur.</p>
        </div>
        <div class="t-hero-actions">
          <button type="button" class="t-btn t-hero-btn-main" id="hOpenBtn">Ouvrir un fichier</button>
          <button type="button" class="t-btn t-hero-btn-ghost" id="hTplBtn">Modèles (300+)</button>
          <button type="button" class="t-btn t-hero-btn-ghost" id="hDefBtn">Par défaut</button>
        </div>
      </div>
      <div class="t-grid-5" style="margin-bottom:22px;">
        ${proTile('mail', 'Messagerie', 'Boîte de réception unifiée', '', '', '')}
        ${proTile('calendar', 'Calendrier', 'Rendez-vous & rappels', '', '', '')}
        ${proTile('contacts', 'Contacts', 'Carnet d’adresses local', '', '', '')}
        ${proTile('notes', 'Notes & Tâches', 'Mémos et suivi', '', '', '')}
        ${proTile('docs', 'Écrire', 'Documents .docx', '', '', '')}
        ${proTile('sheets', 'Tableur', 'Feuilles .xlsx', '', '', '')}
        ${proTile('slides', 'Diaporama', 'Présentations .pptx', '', '', '')}
        ${proTile('pdf', 'Éditeur PDF', 'Édition & signature', '', '', '')}
        ${proTile('photos', 'Studio Photo', 'Calques & retouche', '', '', '')}
        ${proTile('media', 'Lecteur Vidéo', 'Vidéo tous formats', '', '', '')}
        ${proTile('videoeditor', 'Montage Vidéo', 'Timeline multipiste', '', '', '')}
        ${proTile('music', 'Musique Hi-Fi', 'Égaliseur 10 bandes', '', '', '')}
        ${proTile('cloud', 'Mes Clouds', 'Dossiers connectés', '', '', '')}
        ${proTile('tvserver', 'Serveur TV', 'Diffusion DLNA locale', '', '', '')}
        ${proTile('drop', 'Toolityy Drop', 'Partage Wi-Fi QR Code', '', '', '')}
        ${proTile('toolbox', 'Boîte à outils', 'Utilitaires & coffre', '', '', '')}
      </div>
      <div class="t-grid-2">
        <div class="t-card">
          <div class="t-between" style="margin-bottom:12px;"><h3 style="margin:0;font-size:0.95rem;">Fichiers récents</h3><button type="button" class="t-btn t-btn-sm" id="hPick">Parcourir…</button></div>
          ${!recents.length ? '<p class="t-muted" style="margin:6px 0;">Aucun fichier récent.</p>' : `<div class="t-recent-list">${recents.slice(0, 6).map((r) => `<div class="t-recent-row"><span class="t-recent-name" title="${esc(r.path)}">${esc(r.name)}</span><button type="button" class="t-btn t-btn-sm" data-rec="${esc(r.path)}">Ouvrir</button></div>`).join('')}</div>`}
        </div>
        <div class="t-card">
          <h3 style="margin:0 0 12px;font-size:0.95rem;">Aujourd’hui</h3>
          <div style="display:flex;flex-direction:column;gap:8px;font-size:0.85rem;">
            <div class="t-home-stat-row"><span class="t-home-stat-k">Agenda</span><span class="t-home-stat-v">${todayEvs.length ? todayEvs.map((e) => `${esc(e.time)} ${esc(e.title)}`).join(' • ') : 'Rien aujourd’hui'}</span></div>
            <div class="t-home-stat-row"><span class="t-home-stat-k">Tâches</span><span class="t-home-stat-v">${openTasks.length} en cours</span></div>
            <div class="t-home-stat-row" style="flex-direction:column;align-items:stretch;gap:6px;"><div class="t-between"><span class="t-home-stat-k">Mémoire</span><span class="t-home-stat-v">${mon.memPct} %</span></div><div class="t-bar"><div style="width:${mon.memPct}%;"></div></div></div>
          </div>
        </div>
      </div>
    `;
  } else {
    const APP_COLORS: Record<string, [string, string, string]> = {
      mail: ['#557496', 'rgba(85,116,150,0.14)', '#85a4c7'],
      calendar: ['#b86554', 'rgba(184,101,84,0.14)', '#d98776'],
      contacts: ['#4c7f85', 'rgba(76,127,133,0.14)', '#76aab0'],
      notes: ['#b58547', 'rgba(181,133,71,0.14)', '#d4a66a'],
      docs: ['#5b6f8e', 'rgba(91,111,142,0.14)', '#899ebe'],
      sheets: ['#5e826b', 'rgba(94,130,107,0.14)', '#84ab92'],
      slides: ['#bf754e', 'rgba(191,117,78,0.14)', '#de9771'],
      pdf: ['#ad5b52', 'rgba(173,91,82,0.14)', '#d17f76'],
      photos: ['#876b8c', 'rgba(135,107,140,0.14)', '#ac90b2'],
      media: ['#b06879', 'rgba(176,104,121,0.14)', '#d48c9d'],
      videoeditor: ['#9c5668', 'rgba(156,86,104,0.14)', '#c27b8d'],
      music: ['#746c96', 'rgba(116,108,150,0.14)', '#9d95c2'],
      cloud: ['#5b7e8a', 'rgba(91,126,138,0.14)', '#82a6b3'],
      tvserver: ['#528076', 'rgba(82,128,118,0.14)', '#78aba0'],
      drop: ['#697496', 'rgba(105,116,150,0.14)', '#929dc2'],
      toolbox: ['#786b60', 'rgba(120,107,96,0.15)', '#a39589']
    };
    const isDarkMode = getActiveTheme() === 'dark';
    const iconBadgeStyle = (app: string) => {
      const [fg, bg, darkFg] = APP_COLORS[app] || ['#78716c', 'rgba(120,113,108,0.13)', '#a8a29e'];
      const c = isDarkMode ? darkFg : fg;
      const b = isDarkMode ? bg.replace(/0\.1[45]\)/, '0.18)') : bg;
      return `color:${c};background:${b};`;
    };
    const dirRow = (app: string, label: string, meta: string, svgInner: string) => `
      <button type="button" class="t-dir-row" data-j="${app}">
        <span class="t-dir-ic" style="${iconBadgeStyle(app)}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">${svgInner}</svg></span>
        <span class="t-dir-name">${label}</span>
        <span class="t-dir-meta">${meta}</span>
      </button>
    `;
    const quickItem = (app: string, label: string, meta: string, svgInner: string) => `
      <button type="button" class="t-quick-cell" data-j="${app}">
        <span class="t-quick-ic" style="${iconBadgeStyle(app)}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">${svgInner}</svg></span>
        <span class="t-quick-txt"><strong>${label}</strong><span>${meta}</span></span>
      </button>
    `;
    v.innerHTML = `
      ${updateBannerHtml}

      <div class="t-ws-head">
        <div>
          <h2 class="t-ws-title">Espace de travail</h2>
          <p class="t-ws-sub">Bureautique, messagerie et studios multimédias locaux — aucun compte requis.</p>
        </div>
        <div class="t-ws-actions">
          <button type="button" class="t-btn t-btn-primary" id="hOpenBtn"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg> Ouvrir un fichier</button>
          <button type="button" class="t-btn" id="hTplBtn">Modèles (300+)</button>
          <button type="button" class="t-btn" id="hDefBtn">Par défaut</button>
        </div>
      </div>

      <div class="t-quick-strip" role="group" aria-label="Création rapide">
        ${quickItem('docs', 'Document', '.docx / .md', '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/>')}
        ${quickItem('sheets', 'Tableur', '.xlsx / .csv', '<rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="3" y1="15" x2="21" y2="15"/><line x1="9" y1="3" x2="9" y2="21"/>')}
        ${quickItem('slides', 'Diaporama', '.pptx 16:9', '<rect x="2" y="4" width="20" height="13" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/>')}
        ${quickItem('pdf', 'Studio PDF', 'Signer & éditer', '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="M12 18l4-4-2-2-4 4v2h2z"/>')}
        ${quickItem('mail', 'Messagerie', 'IMAP / SMTP', '<rect x="2" y="4" width="20" height="16" rx="2.5"/><polyline points="22 6 12 13 2 6"/>')}
        ${quickItem('photos', 'Studio Photo', 'Calques & RAW', '<rect x="3" y="3" width="18" height="18" rx="2.5"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>')}
      </div>

      <div class="t-wb-split">
        <div class="t-wb-col">
          <div class="t-panel">
            <div class="t-panel-head">
              <h3>Applications</h3>
              <span class="t-muted" style="font-size:0.74rem;">16 outils intégrés</span>
            </div>
            <div class="t-dir-sections">
              <div class="t-dir-col">
                <div class="t-dir-label">Communication &amp; Agenda</div>
                ${dirRow('mail', 'Messagerie', 'IMAP', '<rect x="2" y="4" width="20" height="16" rx="2.5"/><polyline points="22 6 12 13 2 6"/>')}
                ${dirRow('calendar', 'Calendrier', '.ics', '<rect x="3" y="4" width="18" height="18" rx="2.5"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>')}
                ${dirRow('contacts', 'Contacts', '.vcf', '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/>')}
                ${dirRow('notes', 'Notes &amp; Tâches', 'Local', '<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>')}
                <div class="t-dir-label" style="margin-top:10px;">Bureautique</div>
                ${dirRow('docs', 'Écrire', '.docx', '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>')}
                ${dirRow('sheets', 'Tableur', '.xlsx', '<rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="9" y1="3" x2="9" y2="21"/>')}
                ${dirRow('slides', 'Diaporama', '.pptx', '<rect x="2" y="4" width="20" height="13" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/>')}
                ${dirRow('pdf', 'Éditeur PDF', '.pdf', '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M12 18l4-4-2-2-4 4v2h2z"/>')}
              </div>
              <div class="t-dir-col">
                <div class="t-dir-label">Création &amp; Multimédia</div>
                ${dirRow('photos', 'Studio Photo', 'Calques', '<rect x="3" y="3" width="18" height="18" rx="2.5"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>')}
                ${dirRow('media', 'Lecteur Vidéo', '.mp4/.mkv', '<rect x="2" y="4" width="20" height="16" rx="2.5"/><polygon points="10 9 16 12 10 15 10 9" fill="currentColor" stroke="none"/>')}
                ${dirRow('videoeditor', 'Montage Vidéo', 'FFmpeg', '<path d="M23 7l-7 5 7 5V7z"/><rect x="1" y="5" width="15" height="14" rx="2"/>')}
                ${dirRow('music', 'Musique Hi-Fi', 'EQ 10', '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>')}
                <div class="t-dir-label" style="margin-top:10px;">Réseau &amp; Système</div>
                ${dirRow('cloud', 'Mes Clouds', 'Montage', '<path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z"/>')}
                ${dirRow('tvserver', 'Serveur TV', 'DLNA', '<rect x="2" y="7" width="20" height="15" rx="2"/><polyline points="17 2 12 7 7 2"/>')}
                ${dirRow('drop', 'Toolityy Drop', 'Wi-Fi QR', '<rect x="7" y="2" width="10" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/>')}
                ${dirRow('toolbox', 'Boîte à outils', 'AES / Disque', '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>')}
              </div>
            </div>
          </div>

          <div class="t-panel">
            <div class="t-panel-head">
              <h3>Fichiers récents</h3>
              <button type="button" class="t-btn t-btn-sm" id="hPick">Parcourir…</button>
            </div>
            ${!recents.length ? '<div class="t-muted" style="padding:10px 4px;font-size:0.82rem;">Aucun document ouvert récemment. Glissez un fichier n’importe où dans la fenêtre ou cliquez sur « Ouvrir un fichier ».</div>' : `<div class="t-recent-list">${recents.slice(0, 6).map((r) => `
              <div class="t-recent-row">
                <span class="t-recent-name" title="${esc(r.path)}">${esc(r.name)}</span>
                <button type="button" class="t-btn t-btn-sm" data-rec="${esc(r.path)}">Ouvrir</button>
              </div>
            `).join('')}</div>`}
          </div>
        </div>

        <div class="t-wb-col">
          <div class="t-panel">
            <div class="t-panel-head">
              <h3>Aujourd’hui</h3>
              <span class="t-muted" style="font-size:0.74rem;">${new Date().toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' })}</span>
            </div>
            <div class="t-agenda-list">
              <div class="t-agenda-row">
                <span class="t-agenda-k">Agenda</span>
                <span class="t-agenda-v">${todayEvs.length ? todayEvs.map((e) => `${esc(e.time)} ${esc(e.title)}`).join(' • ') : 'Aucun rendez-vous'}</span>
              </div>
              <div class="t-agenda-row">
                <span class="t-agenda-k">Tâches</span>
                <span class="t-agenda-v">${openTasks.length} en cours</span>
              </div>
              <div class="t-agenda-row" style="flex-direction:column;align-items:stretch;gap:7px;">
                <div class="t-between"><span class="t-agenda-k">Mémoire vive</span><span class="t-agenda-v">${mon.memPct} %</span></div>
                <div class="t-bar"><div style="width:${mon.memPct}%;"></div></div>
              </div>
            </div>
          </div>

          <div class="t-panel">
            <div class="t-panel-head">
              <h3>Raccourcis clavier</h3>
            </div>
            <div class="t-kbd-list">
              <div class="t-kbd-row"><span>Recherche universelle</span><kbd>Ctrl + K</kbd></div>
              <div class="t-kbd-row"><span>Ouvrir un fichier par glisser</span><kbd>Déposer</kbd></div>
              <div class="t-kbd-row"><span>Minuteur Focus</span><kbd>25:00</kbd></div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  v.querySelector('#hUpdNow')?.addEventListener('click', () => updateInfo && triggerUpdateInstall(updateInfo.downloadUrl));
  v.querySelector('#hUpdHide')?.addEventListener('click', () => { updateDismissed = true; renderHomeView(); });
  v.querySelectorAll<HTMLButtonElement>('[data-j]').forEach((b) => b.addEventListener('click', () => switchApp(b.dataset.j || 'home')));
  v.querySelector('#hDefBtn')!.addEventListener('click', () => switchApp('settings'));
  v.querySelector('#hTplBtn')!.addEventListener('click', () => {
    void switchApp('docs').then(() => (window as any).t365OpenDocTemplates?.());
  });
  v.querySelector('#hOpenBtn')!.addEventListener('click', () => document.getElementById('topOpenFileBtn')!.click());
  v.querySelector('#hPick')!.addEventListener('click', () => document.getElementById('topOpenFileBtn')!.click());
  v.querySelectorAll<HTMLButtonElement>('[data-rec]').forEach((b) => b.addEventListener('click', async () => {
    try { await routeOpenedFile(await rustApi.readFileDirect(b.dataset.rec || '')); }
    catch { showToast('Ce fichier a été déplacé ou supprimé.'); }
  }));
}

// =========================================================================
// 2. MESSAGERIE COMPLÈTE (ZÉRO DÉMO, ÉDITION MOT DE PASSE, PARAMÈTRES MAIL)
// =========================================================================
const mailState: {
  accounts: MailAccount[]; activeAccountId: string; folders: MailFolder[]; activeFolder: string;
  messages: MailMessage[]; selectedMsg: MailMessage | null; search: string; filter: string;
  loading: boolean; lastError: string;
} = {
  accounts: [], activeAccountId: '', folders: [], activeFolder: 'INBOX',
  messages: [], selectedMsg: null, search: '', filter: 'all', loading: false, lastError: ''
};

function formatAccountLabel(a: MailAccount): string {
  if (!a.name || a.name.trim().toLowerCase() === a.email.trim().toLowerCase()) return a.email;
  return `${a.name} (${a.email})`;
}

let lastMailStatusKey = '';
let mailCheckingLive = false;

function getMailIntervalSec(): number {
  if (typeof mailPrefs.checkIntervalSec === 'number') return mailPrefs.checkIntervalSec;
  return mailPrefs.checkIntervalMin > 0 ? mailPrefs.checkIntervalMin * 60 : 10;
}

function restartMailAutoCheck() {
  if (mailSyncIntervalId) { window.clearInterval(mailSyncIntervalId); mailSyncIntervalId = null; }
  const sec = getMailIntervalSec();
  if (sec > 0 && mailState.activeAccountId && mailState.activeAccountId !== '__ALL__') {
    mailSyncIntervalId = window.setInterval(async () => {
      if (!mailState.activeAccountId || mailState.activeAccountId === '__ALL__' || mailState.loading || mailCheckingLive) return;
      mailCheckingLive = true;
      try {
        const st = await rustApi.mailCheckStatus(mailState.activeAccountId, mailState.activeFolder || 'INBOX');
        const key = `${mailState.activeAccountId}|${mailState.activeFolder}|${st.messages}|${st.uidnext}`;
        if (lastMailStatusKey && lastMailStatusKey !== key) {
          lastMailStatusKey = key;
          showToast('📩 Nouveau message reçu !');
          await refreshMail(false);
        } else {
          lastMailStatusKey = key;
          const badge = document.getElementById('navMailBadge');
          if (badge) {
            badge.textContent = String(st.unseen);
            badge.style.display = st.unseen > 0 ? 'inline-block' : 'none';
          }
        }
      } catch {
        // Silent background check; manual sync shows full error if needed
      } finally {
        mailCheckingLive = false;
      }
    }, sec * 1000);
  }
}

async function pickAndImportSignature(): Promise<{ text: string; html: string } | null> {
  const picked = await rustApi.pickFile([
    { name: 'Signature (HTML, Texte ou Image)', extensions: ['html', 'htm', 'txt', 'png', 'jpg', 'jpeg', 'webp'] }
  ]);
  if (!picked[0]) return null;
  const p = picked[0];
  const ext = (p.split('.').pop() || '').toLowerCase();
  if (/^(png|jpe?g|webp)$/.test(ext)) {
    const f = await rustApi.readFileDirect(p);
    const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
    return {
      text: '',
      html: `<div style="margin-top:10px;"><img src="data:${mime};base64,${f.base64}" alt="Signature" style="max-height:110px;max-width:340px;border-radius:6px;" /></div>`
    };
  }
  const raw = await rustApi.readTextFile(p);
  if (ext === 'html' || ext === 'htm') {
    const tmp = document.createElement('div');
    tmp.innerHTML = raw;
    const plain = (tmp.innerText || tmp.textContent || '').trim();
    return { text: plain, html: raw };
  }
  return { text: raw.trim(), html: '' };
}

async function refreshMail(reloadFolders = false) {
  mailState.accounts = await rustApi.mailGetAccounts().catch(() => []);
  if (!mailState.accounts.length) {
    mailState.activeAccountId = '';
    mailState.folders = [];
    mailState.messages = [];
    mailState.lastError = '';
    const badge = document.getElementById('navMailBadge');
    if (badge) badge.style.display = 'none';
    renderMailView();
    return;
  }
  const isUnified = mailState.activeAccountId === '__ALL__' && mailState.accounts.length >= 2;
  if (!isUnified && !mailState.accounts.some((a) => a.id === mailState.activeAccountId)) {
    mailState.activeAccountId = mailState.accounts[0].id || '';
  }

  mailState.loading = true;
  mailState.lastError = '';
  renderMailView();
  try {
    let msgs: MailMessage[] = [];
    if (mailState.activeAccountId === '__ALL__' && mailState.accounts.length >= 2) {
      mailState.folders = [{ path: 'INBOX', name: 'Toutes les boîtes (Réception)', specialUse: '\\Inbox' }];
      mailState.activeFolder = 'INBOX';
      const settled = await Promise.allSettled(
        mailState.accounts.map(async (acc) => {
          const list = await rustApi.mailFetchMessages(acc.id || '', 'INBOX', Math.max(15, Math.ceil((mailPrefs.messageLimit || 40) / mailState.accounts.length)));
          return list.map((m) => ({ ...m, accountId: acc.id, accountEmail: acc.email }));
        })
      );
      const errs: string[] = [];
      for (const r of settled) {
        if (r.status === 'fulfilled') msgs.push(...r.value);
        else errs.push(String(r.reason));
      }
      if (!msgs.length && errs.length) throw new Error(errs[0]);
      msgs.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
    } else {
      if (reloadFolders || !mailState.folders.length) {
        mailState.folders = await rustApi.mailListFolders(mailState.activeAccountId);
        if (!mailState.folders.some((f) => f.path === mailState.activeFolder)) {
          mailState.activeFolder = mailState.folders[0]?.path || 'INBOX';
        }
      }
      const fetched = await rustApi.mailFetchMessages(mailState.activeAccountId, mailState.activeFolder, mailPrefs.messageLimit || 40);
      const curAcc = mailState.accounts.find((a) => a.id === mailState.activeAccountId);
      msgs = fetched.map((m) => ({ ...m, accountId: mailState.activeAccountId, accountEmail: curAcc?.email || '' }));
    }
    // Apply user auto-star rules!
    if (mailPrefs.rules.length) {
      for (const m of msgs) {
        const hay = `${m.from} ${m.subject}`.toLowerCase();
        if (mailPrefs.rules.some((r) => r.keyword && hay.includes(r.keyword.toLowerCase()))) {
          m.flagged = true;
        }
      }
    }
    mailState.messages = msgs;
    const unread = mailState.messages.filter((m) => !m.seen).length;
    const badge = document.getElementById('navMailBadge')!;
    badge.textContent = String(unread);
    badge.style.display = unread > 0 ? 'inline-block' : 'none';
  } catch (e) {
    mailState.lastError = String(e);
  } finally {
    mailState.loading = false;
    renderMailView();
    restartMailAutoCheck();
  }
}

function renderMailView() {
  const v = document.getElementById('view-mail')!;
  const isUnifiedMode = mailState.activeAccountId === '__ALL__' && mailState.accounts.length >= 2;
  const activeAcc = mailState.accounts.find((a) => a.id === mailState.activeAccountId) || (isUnifiedMode ? mailState.accounts[0] : null);

  // Empty state when NO account configured yet (no confusing demo mailbox!)
  if (!mailState.accounts.length && !mailState.selectedMsg) {
    v.innerHTML = `
      <div style="margin:auto;text-align:center;max-width:460px;padding:40px 24px;">
        <div class="mail-empty-ic" style="margin:0 auto 14px;width:48px;height:48px;border-radius:12px;">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2.5"/><polyline points="22 6 12 13 2 6"/></svg>
        </div>
        <h2 style="margin:0 0 8px;font-size:1.18rem;font-weight:700;letter-spacing:-0.015em;">Messagerie</h2>
        <p class="t-muted" style="font-size:0.86rem;line-height:1.55;margin:0 0 20px;">
          Configurez une boîte mail (Gmail, Orange, Free, SFR, LaPoste, iCloud, Outlook ou IMAP/SMTP personnalisé) pour relever et envoyer vos messages localement.
        </p>
        <div class="t-row" style="justify-content:center;">
          <button type="button" class="t-btn t-btn-primary" id="mFirstAdd" style="padding:9px 18px;">Ajouter un compte e-mail</button>
          <button type="button" class="t-btn" id="mFirstEml" style="padding:9px 15px;">Ouvrir un .eml</button>
        </div>
      </div>
    `;
    v.querySelector('#mFirstAdd')!.addEventListener('click', () => openAccountModal());
    v.querySelector('#mFirstEml')!.addEventListener('click', async () => {
      const p = await rustApi.pickFile([{ name: 'E-mail (.eml)', extensions: ['eml'] }]);
      if (p[0]) { mailState.selectedMsg = await rustApi.mailOpenEml(p[0]); renderMailView(); }
    });
    return;
  }

  const categoriesMap = mailPrefs.categories || {};
  const delegatesList = mailPrefs.delegates || [];
  const readingPane = mailPrefs.readingPane || 'right';
  const density = mailPrefs.density || 'normal';
  const sortBy = mailPrefs.sortBy || 'date_desc';

  const CAT_DEFS: Record<string, { label: string; color: string; dot: string }> = {
    urgent: { label: 'Urgent', color: '#ef4444', dot: '🔴' },
    work: { label: 'Travail', color: '#2563eb', dot: '🔵' },
    personal: { label: 'Personnel', color: '#16a34a', dot: '🟢' },
    bills: { label: 'Factures', color: '#d97706', dot: '🟡' }
  };

  const extractSenderDisplay = (fromRaw: string) => {
    const raw = (fromRaw || '(Inconnu)').trim();
    const m = raw.match(/^"?([^"<]+?)"?\s*<[^>]+>$/);
    return (m ? m[1] : raw.replace(/^<|>$/g, '')).trim() || raw;
  };
  const senderInitials = (fromRaw: string) => {
    const clean = extractSenderDisplay(fromRaw).replace(/[^\p{L}\p{N}\s]/gu, ' ').trim();
    const parts = clean.split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  };
  const formatMailShortDate = (iso: string) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const now = new Date();
    if (d.toDateString() === now.toDateString()) {
      return d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    }
    if (d.getFullYear() === now.getFullYear()) {
      return d.toLocaleDateString('fr-FR', { day: '2-digit', month: 'short' });
    }
    return d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: '2-digit' });
  };

  const getFilteredMessages = () => {
    const q = (mailState.search || '').trim().toLowerCase();
    return mailState.messages.filter((m) => {
      const mAcc = m.accountId || mailState.activeAccountId;
      const catKey = `${mAcc}:${m.uid}`;
      if (mailState.filter === 'unread' && m.seen) return false;
      if (mailState.filter === 'flagged' && !m.flagged) return false;
      if (mailState.filter === 'att' && !m.hasAttachments && !(m.attachments && m.attachments.length)) return false;
      if (mailState.filter.startsWith('cat:') && categoriesMap[catKey] !== mailState.filter.slice(4)) return false;
      if (q && !`${m.from} ${m.subject} ${m.snippet || ''}`.toLowerCase().includes(q)) return false;
      return true;
    }).sort((a, b) => {
      if (sortBy === 'date_asc') return new Date(a.date).getTime() - new Date(b.date).getTime();
      if (sortBy === 'from') return extractSenderDisplay(a.from).localeCompare(extractSenderDisplay(b.from));
      if (sortBy === 'subject') return (a.subject || '').localeCompare(b.subject || '');
      return new Date(b.date).getTime() - new Date(a.date).getTime();
    });
  };

  const filtered = getFilteredMessages();
  const msg = mailState.selectedMsg;
  const msgAccountId = msg?.accountId || (mailState.activeAccountId === '__ALL__' ? (mailState.accounts[0]?.id || '') : mailState.activeAccountId);
  const msgCat = msg ? categoriesMap[`${msgAccountId}:${msg.uid}`] || '' : '';
  const msgSafety = msg ? analyzeMailSafety(msg) : null;
  const renderSafetyBadge = (rep: ReturnType<typeof analyzeMailSafety>) => {
    const ic = rep.level === 'safe' ? '🛡️' : rep.level === 'caution' ? '⚠️' : '🚨';
    const titleAttr = rep.warnings.length ? `title="${esc(rep.warnings.join(' | '))}"` : '';
    return `<div class="mail-safety-pill mail-safety-${rep.level}" ${titleAttr}>${ic} ${esc(rep.summary)}</div>${rep.warnings.length ? `<div style="margin-top:4px;font-size:0.75rem;color:${rep.level === 'danger' ? 'var(--t-danger)' : 'var(--t-warn)'};">• ${rep.warnings.map(esc).join('<br>• ')}</div>` : ''}`;
  };
  const buildSanitizedMailHtml = (targetMsg: MailMessage) => {
    const fsize = mailPrefs.readerTextSize === 'xlarge' ? '19px' : mailPrefs.readerTextSize === 'large' ? '16.5px' : '14.5px';
    const accKey = targetMsg.accountId || msgAccountId;
    const msgKey = `${accKey}:${targetMsg.uid}`;
    const rawSource = targetMsg.html || `<pre style="font-family:Segoe UI,sans-serif;white-space:pre-wrap;padding:16px;">${esc(targetMsg.text || '')}</pre>`;
    let cleanHtml = sanitizeRichHtml(rawSource, true);
    let blockedCount = 0;
    const allowRemote = !mailPrefs.blockRemoteImages || allowRemoteImagesUids.has(msgKey);
    if (!allowRemote) {
      const r = blockRemoteContent(cleanHtml);
      cleanHtml = r.html;
      blockedCount = r.blocked;
    }
    const srcdoc = `<!DOCTYPE html><html><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="${mailFrameCsp(allowRemote)}"><base target="_blank"><style>html,body{margin:0;padding:18px 22px;background:#ffffff;color:#1f2937;font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:${fsize};line-height:1.6;word-wrap:break-word;}img{max-width:100%;height:auto;}table{max-width:100%;}a{color:#2563eb;text-decoration:underline;}blockquote{margin:10px 0 10px 12px;padding-left:12px;border-left:2px solid #cbd5e1;color:#475569;}</style></head><body>${cleanHtml}</body></html>`;
    return { srcdoc, blockedCount, msgKey };
  };

  const customOrder = (mailPrefs.folderOrder || {})[mailState.activeAccountId] || [];
  const favPaths = (mailPrefs.favoriteFolders || {})[mailState.activeAccountId] || [];
  const orderedFolders = [...mailState.folders].sort((a, b) => {
    if (a.specialUse === '\\Inbox' && b.specialUse !== '\\Inbox') return -1;
    if (b.specialUse === '\\Inbox' && a.specialUse !== '\\Inbox') return 1;
    const ia = customOrder.indexOf(a.path);
    const ib = customOrder.indexOf(b.path);
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0) return -1;
    if (ib >= 0) return 1;
    return 0;
  });
  const svgIcon = (d: string, size = 14) =>
    `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;">${d}</svg>`;
  const folderSvg = (f: MailFolder) =>
    f.specialUse === '\\Inbox' ? svgIcon('<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>', 14) :
    f.specialUse === '\\Drafts' ? svgIcon('<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>', 14) :
    f.specialUse === '\\Sent' ? svgIcon('<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>', 14) :
    f.specialUse === '\\Junk' ? svgIcon('<circle cx="12" cy="12" r="10"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/>', 14) :
    f.specialUse === '\\Archive' ? svgIcon('<polyline points="21 8 21 21 3 21 3 8"/><rect x="1" y="3" width="22" height="5"/><line x1="10" y1="12" x2="14" y2="12"/>', 14) :
    f.specialUse === '\\Trash' ? svgIcon('<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/>', 14) :
    svgIcon('<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>', 14);
  const favFolders = orderedFolders.filter((f) => favPaths.includes(f.path));
  const activeFolderName = orderedFolders.find((f) => f.path === mailState.activeFolder)?.name || 'Boîte de réception';

  const buildListItemsHtml = (list: MailMessage[]) => {
    if (!list.length) {
      return `<div class="mail-empty-list">${mailState.loading ? 'Synchronisation des messages…' : 'Aucun message dans cette vue.'}</div>`;
    }
    const itemsHtml = list.map((m) => {
      const mAcc = m.accountId || mailState.activeAccountId;
      const cKey = categoriesMap[`${mAcc}:${m.uid}`];
      const cBadge = cKey && CAT_DEFS[cKey] ? `<span class="mail-cat-tag" style="background:${CAT_DEFS[cKey].color}18;color:${CAT_DEFS[cKey].color};">${CAT_DEFS[cKey].label}</span>` : '';
      const accTag = isUnifiedMode && m.accountEmail ? `<span class="mail-acc-tag">${esc(m.accountEmail.split('@')[0])}</span>` : '';
      const isActive = msg?.uid === m.uid && (!msg?.accountId || !m.accountId || msg.accountId === m.accountId);
      const hasAtt = m.hasAttachments || (m.attachments && m.attachments.length > 0);
      return `
        <div class="mail-item ${!m.seen ? 'unread' : ''} ${isActive ? 'active' : ''}" draggable="true" data-muid="${m.uid}" data-macc="${esc(mAcc)}">
          <div class="mail-item-top">
            <span class="mail-item-from">
              ${!m.seen ? '<span class="mail-unread-dot" aria-hidden="true"></span>' : ''}
              <span class="mail-sender-name">${esc(extractSenderDisplay(m.from))}</span>
              ${m.flagged ? `<span title="Important" style="color:#eab308;display:inline-flex;">${svgIcon('<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" fill="currentColor"/>', 12)}</span>` : ''}
              ${hasAtt ? `<span title="Contient une pièce jointe" style="color:var(--t-muted);display:inline-flex;">${svgIcon('<path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/>', 12)}</span>` : ''}
            </span>
            <span class="mail-item-date">${formatMailShortDate(m.date)}</span>
          </div>
          <div class="mail-item-subj">${esc(m.subject)}${accTag}${cBadge}</div>
          ${m.snippet && density !== 'compact' ? `<div class="mail-item-snip">${esc(m.snippet)}</div>` : ''}
        </div>
      `;
    }).join('');
    const olderHtml = mailState.messages.length >= (mailPrefs.messageLimit || 40) ? `
      <div style="padding:10px;text-align:center;">
        <button type="button" class="t-btn t-btn-sm" id="mLoadOlderBtn" style="width:100%;">Charger les messages plus anciens (+40)</button>
      </div>
    ` : '';
    return itemsHtml + olderHtml;
  };

  v.innerHTML = `
    <div class="mail-shell">
      <div class="mail-toolbar">
        <button type="button" class="t-btn t-btn-primary" id="mComp">${svgIcon('<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>', 14)} Nouveau</button>
        <button type="button" class="t-btn" id="mSync" title="Synchroniser les messages">${svgIcon('<polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>', 13)} ${mailState.loading ? 'Synchro…' : 'Actualiser'}</button>
        <select class="t-select mail-acc-select" id="mAccSel" title="Changer de boîte mail">
          ${mailState.accounts.length >= 2 ? `<option value="__ALL__" ${mailState.activeAccountId === '__ALL__' ? 'selected' : ''}>Toutes les boîtes (${mailState.accounts.length})</option>` : ''}
          ${mailState.accounts.map((a) => `<option value="${esc(a.id)}" ${mailState.activeAccountId === a.id ? 'selected' : ''}>${esc(formatAccountLabel(a))}</option>`).join('')}
        </select>
        ${activeAcc ? '<button type="button" class="t-btn t-btn-sm mail-ghost-btn" id="mEditAcc" title="Modifier ce compte mail">Compte</button>' : ''}
        <button type="button" class="t-btn t-btn-sm mail-ghost-btn" id="mAddAcc" title="Ajouter une adresse e-mail">+ Boîte</button>
        <div class="mail-search-wrap">
          ${svgIcon('<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>', 13)}
          <input class="mail-search-input" id="mSearch" value="${esc(mailState.search)}" placeholder="Rechercher…" />
        </div>
        <div class="t-row" style="gap:4px;">
          ${getMailIntervalSec() > 0 && getMailIntervalSec() <= 15 ? '<span class="t365-local-pill" title="Actualisation en direct">En direct</span>' : ''}
          ${mailPrefs.outOfOffice?.enabled ? `<span class="t365-local-pill" style="background:rgba(217,119,6,0.12);color:#d97706;border-color:rgba(217,119,6,0.3);">Absence</span>` : ''}
          <button type="button" class="t-btn t-btn-sm mail-ghost-btn" id="mRulesBtn" title="Règles de tri automatique">Règles (${(mailPrefs.rules || []).length})</button>
          <button type="button" class="t-btn t-btn-sm mail-ghost-btn" id="mDelegBtn" title="Boîtes déléguées et absence du bureau">Délégation</button>
          <button type="button" class="t-btn t-btn-sm mail-ghost-btn" id="mEml" title="Ouvrir un fichier .eml">.eml</button>
          <button type="button" class="t-btn t-btn-sm mail-ghost-btn" id="mPrefsBtn" title="Paramètres de messagerie">${svgIcon('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>', 14)}</button>
        </div>
      </div>

      ${mailState.lastError ? `
        <div class="t-err-banner">
          <div style="flex:1;">
            <strong>Connexion impossible :</strong> ${esc(mailState.lastError)}
          </div>
          <div class="t-row">
            ${activeAcc ? '<button type="button" class="t-btn t-btn-primary t-btn-sm" id="mFixPassBtn">Corriger le mot de passe</button>' : ''}
            <button type="button" class="t-btn t-btn-sm" id="mRetryBtn">Réessayer</button>
          </div>
        </div>
      ` : ''}

      <div class="mail-panes mail-pane-${readingPane} mail-dens-${density}">
        <div class="mail-col-folders">
          ${mailState.accounts.length >= 2 ? `
            <div class="mail-side-head">
              <span>COMPTES</span>
              <button type="button" id="mSideAddAcc" title="Ajouter un compte">+</button>
            </div>
            <button type="button" class="mail-folder-btn ${mailState.activeAccountId === '__ALL__' ? 'active' : ''}" data-mswitch-acc="__ALL__">
              <span>Toutes les boîtes</span>
            </button>
            ${mailState.accounts.map((a) => `
              <div class="mail-acc-row">
                <button type="button" class="mail-folder-btn ${a.id === mailState.activeAccountId ? 'active' : ''}" data-mswitch-acc="${esc(a.id)}" style="flex:1;min-width:0;" title="${esc(a.email)}">
                  <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(a.name || a.email)}</span>
                </button>
                <button type="button" class="mail-mini-icon-btn" data-medit-acc="${esc(a.id)}" title="Configurer ${esc(a.email)}">${svgIcon('<circle cx="12" cy="12" r="3"/>', 12)}</button>
              </div>
            `).join('')}
          ` : ''}

          ${favFolders.length ? `
            <div class="mail-side-head"><span>FAVORIS</span></div>
            ${favFolders.map((f) => `
              <button type="button" class="mail-folder-btn ${f.path === mailState.activeFolder ? 'active' : ''}" data-mf="${esc(f.path)}">
                <span style="display:inline-flex;align-items:center;gap:7px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${folderSvg(f)} <span>${esc(f.name)}</span></span>
              </button>
            `).join('')}
          ` : ''}

          <div class="mail-side-head">
            <span title="Glissez un message sur un dossier pour le déplacer">DOSSIERS</span>
            <button type="button" id="mNewFolderBtn" title="Créer un nouveau dossier">+</button>
          </div>
          ${orderedFolders.map((f) => {
            const depth = f.specialUse ? 0 : Math.min(3, (f.name.match(/\//g) || []).length);
            const shortLabel = depth > 0 ? f.name.split('/').pop() || f.name : f.name;
            const isFav = favPaths.includes(f.path);
            return `
              <div class="mail-folder-row" draggable="true" data-mf-drag="${esc(f.path)}" style="padding-left:${depth * 10}px;">
                <button type="button" class="mail-folder-btn ${f.path === mailState.activeFolder ? 'active' : ''}" data-mf="${esc(f.path)}" style="flex:1;min-width:0;" title="${esc(f.name)}">
                  <span style="display:inline-flex;align-items:center;gap:7px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${folderSvg(f)} <span style="overflow:hidden;text-overflow:ellipsis;">${esc(shortLabel)}</span></span>
                </button>
                <button type="button" class="mail-mini-icon-btn ${isFav ? 'is-fav' : ''}" data-mfav="${esc(f.path)}" title="${isFav ? 'Retirer des Favoris' : 'Épingler en Favori'}">${isFav ? '★' : '☆'}</button>
              </div>
            `;
          }).join('')}

          <div class="mail-side-head"><span>LOCAL</span></div>
          <button type="button" class="mail-folder-btn" id="mOpenDraftsBtn"><span style="display:inline-flex;align-items:center;gap:7px;">${svgIcon('<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>', 13)} Brouillons locaux</span>${mailDrafts.length ? `<span class="mail-side-count">${mailDrafts.length}</span>` : ''}</button>
          <button type="button" class="mail-folder-btn" id="mOpenOutboxBtn" style="${mailOutbox.length ? 'color:var(--t-warn);font-weight:700;' : ''}"><span style="display:inline-flex;align-items:center;gap:7px;">${svgIcon('<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>', 13)} Boîte d’envoi</span>${mailOutbox.length ? `<span class="mail-side-count">${mailOutbox.length}</span>` : ''}</button>

          <div class="mail-side-head"><span>CATÉGORIES</span></div>
          ${Object.entries(CAT_DEFS).map(([k, c]) => `<button type="button" class="mail-folder-btn ${mailState.filter === 'cat:' + k ? 'active' : ''}" data-mflt="cat:${k}"><span style="display:inline-flex;align-items:center;gap:7px;"><span style="width:8px;height:8px;border-radius:99px;background:${c.color};display:inline-block;"></span>${c.label}</span></button>`).join('')}

          ${delegatesList.length ? `
            <div class="mail-side-head"><span>DÉLÉGATION</span></div>
            ${delegatesList.map((d) => `<button type="button" class="mail-folder-btn" data-mdeleg-send="${esc(d.id)}" title="${esc(d.email)}">${esc(d.name || d.email)}</button>`).join('')}
          ` : ''}
        </div>

        <div class="mail-col-list">
          <div class="mail-list-head">
            <div class="t-between" style="gap:8px;margin-bottom:6px;">
              <strong style="font-size:0.86rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(activeFolderName)}</strong>
              <span class="t-muted" id="mCountBadge" style="font-size:0.74rem;font-weight:600;">${filtered.length}</span>
            </div>
            <div class="mail-filter-pills">
              <button type="button" class="mail-pill ${mailState.filter === 'all' ? 'active' : ''}" data-mflt="all">Tous</button>
              <button type="button" class="mail-pill ${mailState.filter === 'unread' ? 'active' : ''}" data-mflt="unread">Non lus</button>
              <button type="button" class="mail-pill ${mailState.filter === 'flagged' ? 'active' : ''}" data-mflt="flagged" title="Messages importants">${svgIcon('<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>', 12)}</button>
              <button type="button" class="mail-pill ${mailState.filter === 'att' ? 'active' : ''}" data-mflt="att" title="Avec pièces jointes">${svgIcon('<path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/>', 12)}</button>
              <select class="t-select mail-compact-sel" id="mSortSel" title="Trier les messages" style="margin-left:auto;">
                <option value="date_desc" ${sortBy === 'date_desc' ? 'selected' : ''}>Récents</option>
                <option value="date_asc" ${sortBy === 'date_asc' ? 'selected' : ''}>Anciens</option>
                <option value="from" ${sortBy === 'from' ? 'selected' : ''}>Expéditeur</option>
                <option value="subject" ${sortBy === 'subject' ? 'selected' : ''}>Objet</option>
              </select>
              <select class="t-select mail-compact-sel" id="mDensSel" title="Densité d’affichage">
                <option value="compact" ${density === 'compact' ? 'selected' : ''}>Compact</option>
                <option value="normal" ${density === 'normal' ? 'selected' : ''}>Normal</option>
                <option value="comfortable" ${density === 'comfortable' ? 'selected' : ''}>Aéré</option>
              </select>
              <select class="t-select mail-compact-sel" id="mPaneSel" title="Disposition">
                <option value="right" ${readingPane === 'right' ? 'selected' : ''}>Droite</option>
                <option value="bottom" ${readingPane === 'bottom' ? 'selected' : ''}>Bas</option>
                <option value="off" ${readingPane === 'off' ? 'selected' : ''}>Liste</option>
              </select>
            </div>
          </div>
          <div class="mail-list-scroll" id="mListContainer">${buildListItemsHtml(filtered)}</div>
        </div>

        ${readingPane === 'off' ? '' : `
          <div class="mail-col-reader">
            ${!msg ? `<div class="mail-empty-reader"><div class="mail-empty-ic">${svgIcon('<rect x="2" y="4" width="20" height="16" rx="2.5"/><polyline points="22 6 12 13 2 6"/>', 24)}</div><strong>Sélectionnez un message</strong><span>Cliquez sur un e-mail dans la liste pour l’afficher ici.</span></div>` : `
              <div class="mail-reader-head">
                <div class="t-between" style="margin-bottom:12px;gap:10px;flex-wrap:wrap;">
                  <h2 class="mail-reader-title">${esc(msg.subject)}</h2>
                  <div class="t-row" style="gap:5px;flex-wrap:wrap;">
                    <button type="button" class="t-btn t-btn-sm t-btn-primary" id="mRep">Répondre</button>
                    <button type="button" class="t-btn t-btn-sm" id="mRepAll">À tous</button>
                    <button type="button" class="t-btn t-btn-sm" id="mFwd">Transférer</button>
                    <button type="button" class="t-btn t-btn-sm" id="mArchiveBtn" title="Archiver ce message">${svgIcon('<polyline points="21 8 21 21 3 21 3 8"/><rect x="1" y="3" width="22" height="5"/>', 13)}</button>
                    <button type="button" class="t-btn t-btn-sm" id="mToggleSeenBtn" title="Marquer Lu / Non lu">${msg.seen ? svgIcon('<rect x="2" y="4" width="20" height="16" rx="2.5"/><polyline points="22 6 12 13 2 6"/>', 13) : svgIcon('<polyline points="20 6 9 17 4 12"/>', 13)}</button>
                    <select class="t-select mail-compact-sel" id="mMoveSel" title="Déplacer vers un dossier">
                      <option value="">Déplacer…</option>
                      ${orderedFolders.filter((f) => f.path !== mailState.activeFolder).map((f) => `<option value="${esc(f.path)}">${esc(f.name)}</option>`).join('')}
                    </select>
                    <select class="t-select mail-compact-sel" id="mCatSel" title="Assigner une catégorie">
                      <option value="">Catégorie</option>
                      ${Object.entries(CAT_DEFS).map(([k, c]) => `<option value="${k}" ${msgCat === k ? 'selected' : ''}>${c.label}</option>`).join('')}
                    </select>
                    <button type="button" class="t-btn t-btn-sm" id="mExpandReaderBtn" title="Ouvrir en grande fenêtre">${svgIcon('<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>', 13)}</button>
                    <button type="button" class="t-btn t-btn-sm" id="mPrintBtn" title="Imprimer">${svgIcon('<polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/>', 13)}</button>
                    <button type="button" class="t-btn t-btn-sm" id="mStar" title="Important">${msg.flagged ? svgIcon('<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" fill="currentColor"/>', 13) : svgIcon('<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>', 13)}</button>
                    <button type="button" class="t-btn t-btn-sm t-btn-danger" id="mDel" title="Supprimer">${svgIcon('<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>', 13)}</button>
                  </div>
                </div>
                <div class="mail-sender-card">
                  <div class="mail-avatar">${esc(senderInitials(msg.from))}</div>
                  <div style="min-width:0;flex:1;">
                    <div class="t-between" style="gap:8px;">
                      <strong style="font-size:0.88rem;">${esc(msg.from)}</strong>
                      <span class="t-muted" style="font-size:0.76rem;white-space:nowrap;">${new Date(msg.date).toLocaleString('fr-FR')}</span>
                    </div>
                    <div class="t-muted" style="font-size:0.78rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">À : ${esc(msg.to)}${msg.cc ? ` • Cc : ${esc(msg.cc)}` : ''}</div>
                  </div>
                </div>
                ${msgSafety ? renderSafetyBadge(msgSafety) : ''}
                ${msg.attachments?.length ? `
                  <div class="t-row" style="margin-top:10px;padding-top:10px;border-top:1px solid var(--t-border);flex-wrap:wrap;align-items:center;">
                    <span style="font-size:0.75rem;font-weight:700;color:var(--t-muted);">${msg.attachments.length} pièce(s) jointe(s) :</span>
                    ${msg.attachments.map((a, i) => {
                      const dangerous = /\.(exe|bat|cmd|msi|ps1|vbs|js|scr|hta|com|jar|pif)$/i.test(a.filename || '');
                      return `<button type="button" class="t-btn t-btn-sm ${dangerous ? 't-btn-danger' : ''}" data-matt="${i}" title="${dangerous ? 'Attention : fichier exécutable potentiellement dangereux' : 'Enregistrer la pièce jointe'}">${esc(a.filename)} (${fmtBytes(a.size)})</button>`;
                    }).join('')}
                    ${msg.attachments.length > 1 ? `<button type="button" class="t-btn t-btn-primary t-btn-sm" id="mSaveAllAtt">Tout enregistrer</button>` : ''}
                  </div>
                ` : ''}
                <div id="mRemoteImgBar" style="display:none;margin-top:10px;padding:7px 11px;border-radius:8px;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.3);font-size:0.76rem;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                  <span>Images distantes bloquées par défaut pour préserver votre confidentialité.</span>
                  <button type="button" class="t-btn t-btn-sm" id="mShowRemoteImgs">Afficher les images</button>
                </div>
              </div>
              <iframe class="mail-reader-iframe" id="mFrame" sandbox=""></iframe>
            `}
          </div>
        `}
      </div>
    </div>
  `;

  if (msg) {
    const fr = v.querySelector('#mFrame') as HTMLIFrameElement | null;
    if (fr) {
      const { srcdoc, blockedCount } = buildSanitizedMailHtml(msg);
      const imgBar = v.querySelector('#mRemoteImgBar') as HTMLElement | null;
      if (imgBar && blockedCount > 0) imgBar.style.display = 'flex';
      fr.srcdoc = srcdoc;
    }
  }

  const openMailReaderModal = (targetMsg: MailMessage) => {
    const { srcdoc, blockedCount, msgKey } = buildSanitizedMailHtml(targetMsg);
    const rep = analyzeMailSafety(targetMsg);
    const targetAccId = targetMsg.accountId || msgAccountId;
    const modal = openModal(`
      <div style="display:flex;flex-direction:column;height:min(82vh,760px);gap:10px;">
        <div class="t-between" style="gap:10px;flex-wrap:wrap;padding-bottom:8px;border-bottom:1px solid var(--t-border);">
          <div style="min-width:0;flex:1;">
            <h3 style="margin:0 0 4px;font-size:1.08rem;word-break:break-word;">${esc(targetMsg.subject || '(Sans objet)')}</h3>
            <div style="font-size:0.82rem;"><strong>De :</strong> ${esc(targetMsg.from)} &nbsp;•&nbsp; <strong>À :</strong> ${esc(targetMsg.to)}</div>
            <div class="t-muted" style="font-size:0.75rem;">${new Date(targetMsg.date).toLocaleString('fr-FR')}</div>
            ${renderSafetyBadge(rep)}
          </div>
          <div class="t-row" style="flex-wrap:wrap;">
            <button type="button" class="t-btn t-btn-sm t-btn-primary" id="mrRep">↩ Répondre</button>
            <button type="button" class="t-btn t-btn-sm" id="mrRepAll">↩↩ À tous</button>
            <button type="button" class="t-btn t-btn-sm" id="mrFwd">↪ Transférer</button>
            <button type="button" class="t-btn t-btn-sm" id="mrPrint">🖨️</button>
            <button type="button" class="t-btn t-btn-sm t-btn-danger" id="mrDel">🗑</button>
            <button type="button" class="t-btn t-btn-sm" id="mrCl">✕ Fermer</button>
          </div>
        </div>
        ${targetMsg.attachments?.length ? `
          <div class="t-row" style="flex-wrap:wrap;align-items:center;">
            <span style="font-size:0.75rem;font-weight:700;color:var(--t-muted);">📎 ${targetMsg.attachments.length} pièce(s) jointe(s) :</span>
            ${targetMsg.attachments.map((a, i) => `<button type="button" class="t-btn t-btn-sm" data-mr-att="${i}">📄 ${esc(a.filename)} (${fmtBytes(a.size)})</button>`).join('')}
          </div>
        ` : ''}
        ${blockedCount > 0 ? `
          <div id="mrRemoteImgBar" style="display:flex;padding:6px 10px;border-radius:8px;background:rgba(245,158,11,0.14);border:1px solid rgba(245,158,11,0.35);font-size:0.76rem;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <span>🛡️ Images distantes bloquées par sécurité.</span>
            <button type="button" class="t-btn t-btn-sm" id="mrShowImgs">Afficher les images</button>
          </div>
        ` : ''}
        <iframe id="mrFrame" sandbox="" style="flex:1;width:100%;border:1px solid var(--t-border);border-radius:10px;background:#ffffff;"></iframe>
      </div>
    `);
    modal.style.width = 'min(940px, 94vw)';

    const fr = modal.querySelector('#mrFrame') as HTMLIFrameElement;
    fr.srcdoc = srcdoc;

    modal.querySelector('#mrCl')?.addEventListener('click', closeModal);
    modal.querySelector('#mrRep')?.addEventListener('click', () => { closeModal(); openComposeModal({ to: targetMsg.from, subject: targetMsg.subject.startsWith('Re:') ? targetMsg.subject : `Re: ${targetMsg.subject}`, isReply: true, quote: targetMsg.text }); });
    modal.querySelector('#mrRepAll')?.addEventListener('click', () => {
      closeModal();
      const myEmail = (activeAcc?.email || '').toLowerCase();
      const all = [targetMsg.from, ...targetMsg.to.split(',').map((s) => s.trim())].filter((addr) => addr && (!myEmail || !addr.toLowerCase().includes(myEmail)));
      openComposeModal({ to: Array.from(new Set(all)).join(', '), subject: targetMsg.subject.startsWith('Re:') ? targetMsg.subject : `Re: ${targetMsg.subject}`, isReply: true, quote: targetMsg.text });
    });
    modal.querySelector('#mrFwd')?.addEventListener('click', () => { closeModal(); openComposeModal({ subject: targetMsg.subject.startsWith('Tr:') ? targetMsg.subject : `Tr: ${targetMsg.subject}`, quote: targetMsg.text }); });
    modal.querySelector('#mrPrint')?.addEventListener('click', () => { fr.contentWindow?.print(); });
    modal.querySelector('#mrShowImgs')?.addEventListener('click', () => {
      allowRemoteImagesUids.add(msgKey);
      fr.srcdoc = buildSanitizedMailHtml(targetMsg).srcdoc;
      (modal.querySelector('#mrRemoteImgBar') as HTMLElement | null)?.remove();
    });
    const delBtn = modal.querySelector('#mrDel');
    delBtn?.addEventListener('click', async () => {
      const folder = targetMsg.folder || mailState.activeFolder;
      if (mailPrefs.confirmDelete && !await confirm('Supprimer ce message ?')) return;
      await rustApi.mailDelete(targetAccId, folder, targetMsg.uid);
      mailState.messages = mailState.messages.filter((m) => !(m.uid === targetMsg.uid && (m.accountId || targetAccId) === targetAccId));
      if (mailState.selectedMsg?.uid === targetMsg.uid) mailState.selectedMsg = null;
      if (delBtn.isConnected) closeModal();
      renderMailView();
    });
    modal.querySelectorAll<HTMLButtonElement>('[data-mr-att]').forEach((b) => b.addEventListener('click', async () => {
      const att = targetMsg.attachments?.[Number(b.dataset.mrAtt)];
      if (!att) return;
      const out = await rustApi.saveFilePath(att.filename);
      if (out) { await rustApi.writeBase64File(out, att.contentBase64); showToast('Pièce jointe enregistrée !'); }
    }));
  };

  const openMailByUid = async (uid: number, accountIdHint: string, forceModal: boolean) => {
    const sum = mailState.messages.find((m) => m.uid === uid && (!accountIdHint || !m.accountId || m.accountId === accountIdHint));
    const accId = accountIdHint || sum?.accountId || msgAccountId;
    const folderPath = sum?.folder || mailState.activeFolder;
    const readerEl = v.querySelector('.mail-col-reader');
    if (readerEl && !forceModal) {
      readerEl.innerHTML = '<div class="mail-empty-reader"><div style="font-size:2rem;margin-bottom:8px;">⏳</div><strong>Ouverture du message…</strong></div>';
    }
    try {
      const loaded = await rustApi.mailFetchBody(accId, folderPath, uid);
      if (sum) sum.seen = true;
      const unread = mailState.messages.filter((m) => !m.seen).length;
      const badge = document.getElementById('navMailBadge');
      if (badge) {
        badge.textContent = String(unread);
        badge.style.display = unread > 0 ? 'inline-block' : 'none';
      }
      loaded.accountId = accId;
      loaded.accountEmail = sum?.accountEmail || mailState.accounts.find((a) => a.id === accId)?.email || '';
      mailState.selectedMsg = loaded;
      renderMailView();
      if (forceModal || readingPane === 'off') {
        openMailReaderModal(loaded);
      }
    } catch (e) {
      renderMailView();
      showToast('Impossible de charger ce message : ' + String(e));
    }
  };

  const bindListHandlers = () => {
    v.querySelectorAll<HTMLElement>('[data-muid]').forEach((el) => {
      const uid = Number(el.dataset.muid);
      const accHint = el.dataset.macc || '';
      el.addEventListener('dragstart', (e) => {
        e.dataTransfer?.setData('application/x-t365-uid', el.dataset.muid || '');
        e.dataTransfer?.setData('application/x-t365-acc', accHint);
      });
      el.addEventListener('click', () => openMailByUid(uid, accHint, false));
      el.addEventListener('dblclick', () => openMailByUid(uid, accHint, true));
    });
    v.querySelector('#mLoadOlderBtn')?.addEventListener('click', async () => {
      mailPrefs.messageLimit = Math.min(400, (mailPrefs.messageLimit || 40) + 40);
      await rustApi.storeSet('mail_prefs', mailPrefs);
      showToast(`Chargement des ${mailPrefs.messageLimit} derniers messages…`);
      refreshMail(false);
    });
  };
  bindListHandlers();

  v.querySelector('#mExpandReaderBtn')?.addEventListener('click', () => {
    if (msg) openMailReaderModal(msg);
  });
  v.querySelector('#mSideAddAcc')?.addEventListener('click', () => openAccountModal());
  v.querySelectorAll<HTMLButtonElement>('[data-mswitch-acc]').forEach((b) => b.addEventListener('click', () => {
    const id = b.dataset.mswitchAcc || '';
    if (!id || id === mailState.activeAccountId) return;
    mailState.activeAccountId = id;
    mailState.folders = [];
    mailState.selectedMsg = null;
    refreshMail(true);
  }));
  v.querySelectorAll<HTMLButtonElement>('[data-medit-acc]').forEach((b) => b.addEventListener('click', (e) => {
    e.stopPropagation();
    const acc = mailState.accounts.find((a) => a.id === b.dataset.meditAcc);
    if (acc) openAccountModal(acc, false);
  }));

  v.querySelector('#mComp')?.addEventListener('click', () => openComposeModal());
  v.querySelector('#mSync')?.addEventListener('click', () => refreshMail(true));
  v.querySelector('#mRetryBtn')?.addEventListener('click', () => refreshMail(true));
  v.querySelector('#mFixPassBtn')?.addEventListener('click', () => activeAcc && openAccountModal(activeAcc, true));
  v.querySelector('#mEditAcc')?.addEventListener('click', () => activeAcc && openAccountModal(activeAcc, false));
  v.querySelector('#mAddAcc')?.addEventListener('click', () => openAccountModal());
  v.querySelector('#mRulesBtn')?.addEventListener('click', () => openMailRulesModal());
  v.querySelector('#mDelegBtn')?.addEventListener('click', () => openDelegationModal());
  v.querySelector('#mNewFolderBtn')?.addEventListener('click', async () => {
    const name = window.prompt('Nom du nouveau dossier (ex. Factures ou Pro/Clients) :');
    if (!name || !name.trim()) return;
    try {
      await rustApi.mailCreateFolder(mailState.activeAccountId, name.trim());
      showToast(`Dossier « ${name.trim()} » créé !`);
      mailState.folders = [];
      refreshMail(true);
    } catch (e) { showToast('Impossible de créer le dossier : ' + String(e)); }
  });
  v.querySelectorAll<HTMLButtonElement>('[data-mfav]').forEach((b) => b.addEventListener('click', async (e) => {
    e.stopPropagation();
    const p = b.dataset.mfav || '';
    if (!mailPrefs.favoriteFolders) mailPrefs.favoriteFolders = {};
    const cur = mailPrefs.favoriteFolders[mailState.activeAccountId] || [];
    mailPrefs.favoriteFolders[mailState.activeAccountId] = cur.includes(p) ? cur.filter((x) => x !== p) : [...cur, p];
    await rustApi.storeSet('mail_prefs', mailPrefs);
    renderMailView();
  }));
  v.querySelectorAll<HTMLElement>('[data-mf-drag]').forEach((row) => {
    row.addEventListener('dragstart', (e) => {
      e.dataTransfer?.setData('application/x-t365-folder', row.dataset.mfDrag || '');
    });
    row.addEventListener('dragover', (e) => {
      e.preventDefault();
      row.style.outline = '2px dashed var(--t-accent)';
      row.style.borderRadius = '8px';
    });
    row.addEventListener('dragleave', () => { row.style.outline = ''; });
    row.addEventListener('drop', async (e) => {
      e.preventDefault();
      row.style.outline = '';
      const targetPath = row.dataset.mfDrag || '';
      const droppedUid = Number(e.dataTransfer?.getData('application/x-t365-uid') || 0);
      const droppedAcc = e.dataTransfer?.getData('application/x-t365-acc') || mailState.activeAccountId;
      const droppedFolder = e.dataTransfer?.getData('application/x-t365-folder') || '';
      if (droppedUid > 0 && targetPath && targetPath !== mailState.activeFolder) {
        try {
          await rustApi.mailMove(droppedAcc, mailState.activeFolder, targetPath, droppedUid);
          mailState.messages = mailState.messages.filter((m) => !(m.uid === droppedUid && (m.accountId || droppedAcc) === droppedAcc));
          if (mailState.selectedMsg?.uid === droppedUid) mailState.selectedMsg = null;
          showToast(`Message déplacé vers ${orderedFolders.find((f) => f.path === targetPath)?.name || targetPath}`);
          renderMailView();
        } catch (err) { showToast('Erreur de déplacement : ' + String(err)); }
      } else if (droppedFolder && targetPath && droppedFolder !== targetPath) {
        const order = orderedFolders.map((f) => f.path).filter((p) => p !== droppedFolder);
        const idx = order.indexOf(targetPath);
        order.splice(idx >= 0 ? idx : order.length, 0, droppedFolder);
        if (!mailPrefs.folderOrder) mailPrefs.folderOrder = {};
        mailPrefs.folderOrder[mailState.activeAccountId] = order;
        await rustApi.storeSet('mail_prefs', mailPrefs);
        renderMailView();
      }
    });
  });
  v.querySelector('#mPrefsBtn')?.addEventListener('click', () => openMailSettingsModal());
  v.querySelector('#mPaneSel')?.addEventListener('change', async (e) => {
    mailPrefs.readingPane = (e.target as HTMLSelectElement).value as any;
    await rustApi.storeSet('mail_prefs', mailPrefs);
    renderMailView();
  });
  v.querySelector('#mDensSel')?.addEventListener('change', async (e) => {
    mailPrefs.density = (e.target as HTMLSelectElement).value as any;
    await rustApi.storeSet('mail_prefs', mailPrefs);
    renderMailView();
  });
  v.querySelector('#mSortSel')?.addEventListener('change', async (e) => {
    mailPrefs.sortBy = (e.target as HTMLSelectElement).value as any;
    await rustApi.storeSet('mail_prefs', mailPrefs);
    renderMailView();
  });
  v.querySelectorAll<HTMLButtonElement>('[data-mdeleg-send]').forEach((b) => b.addEventListener('click', () => {
    const d = (mailPrefs.delegates || []).find((x) => x.id === b.dataset.mdelegSend);
    if (!d) return;
    if (d.permission === 'read_only') {
      showToast(`Boîte déléguée ${d.email} en lecture seule.`);
      return;
    }
    const fromVal = d.name ? `${d.name} <${d.email}>` : d.email;
    openComposeModal({ fromOverride: fromVal });
  }));
  v.querySelector('#mAccSel')?.addEventListener('change', (e) => {
    mailState.activeAccountId = (e.target as HTMLSelectElement).value;
    mailState.folders = []; mailState.selectedMsg = null;
    refreshMail(true);
  });
  v.querySelector('#mEml')?.addEventListener('click', async () => {
    const p = await rustApi.pickFile([{ name: 'E-mail (.eml)', extensions: ['eml'] }]);
    if (p[0]) { mailState.selectedMsg = await rustApi.mailOpenEml(p[0]); renderMailView(); }
  });
  v.querySelector('#mSearch')?.addEventListener('input', (e) => {
    mailState.search = (e.target as HTMLInputElement).value;
    const nextList = getFilteredMessages();
    const listBox = v.querySelector('#mListContainer') as HTMLElement | null;
    const countBadge = v.querySelector('#mCountBadge') as HTMLElement | null;
    if (listBox) {
      listBox.innerHTML = buildListItemsHtml(nextList);
      bindListHandlers();
    }
    if (countBadge) {
      countBadge.textContent = String(nextList.length);
    }
  });
  v.querySelectorAll<HTMLButtonElement>('[data-mf]').forEach((b) => b.addEventListener('click', () => { mailState.activeFolder = b.dataset.mf || 'INBOX'; mailState.selectedMsg = null; refreshMail(false); }));
  v.querySelectorAll<HTMLButtonElement>('[data-mflt]').forEach((b) => b.addEventListener('click', () => { mailState.filter = b.dataset.mflt || 'all'; renderMailView(); }));
  v.querySelector('#mRep')?.addEventListener('click', () => msg && openComposeModal({ to: msg.from, subject: msg.subject.startsWith('Re:') ? msg.subject : `Re: ${msg.subject}`, isReply: true, quote: msg.text }));
  v.querySelector('#mRepAll')?.addEventListener('click', () => {
    if (!msg) return;
    const ccOthers = (msg.to || '').split(/[,;]/).map((s) => s.trim()).filter((s) => s && (!activeAcc || !s.toLowerCase().includes(activeAcc.email.toLowerCase()))).join(', ');
    openComposeModal({ to: msg.from, cc: ccOthers, subject: msg.subject.startsWith('Re:') ? msg.subject : `Re: ${msg.subject}`, isReply: true, quote: msg.text });
  });
  v.querySelector('#mFwd')?.addEventListener('click', () => msg && openComposeModal({ to: '', subject: `Tr: ${msg.subject}`, isReply: true, quote: msg.text }));
  v.querySelector('#mOpenDraftsBtn')?.addEventListener('click', () => openDraftsModal());
  v.querySelector('#mOpenOutboxBtn')?.addEventListener('click', () => openOutboxModal());
  v.querySelector('#mShowRemoteImgs')?.addEventListener('click', () => {
    if (!msg) return;
    allowRemoteImagesUids.add(`${msgAccountId}:${msg.uid}`);
    renderMailView();
  });
  v.querySelector('#mToggleSeenBtn')?.addEventListener('click', async () => {
    if (!msg) return;
    const nextSeen = !msg.seen;
    try {
      await rustApi.mailSetSeen(msgAccountId, msg.folder || mailState.activeFolder, msg.uid, nextSeen);
      msg.seen = nextSeen;
      const item = mailState.messages.find((m) => m.uid === msg.uid && (!m.accountId || m.accountId === msgAccountId));
      if (item) item.seen = nextSeen;
      showToast(nextSeen ? '✓ Marqué comme lu' : '📩 Marqué comme non lu');
      renderMailView();
    } catch (e) { showToast('Impossible de modifier le statut Lu/Non lu : ' + String(e)); }
  });
  v.querySelector('#mArchiveBtn')?.addEventListener('click', async () => {
    if (!msg) return;
    const arch = mailState.folders.find((f) => f.specialUse === '\\Archive' || /^archives?$/i.test(f.name));
    const dest = arch?.path || 'Archives';
    try {
      if (!arch) await rustApi.mailCreateFolder(msgAccountId, dest).catch(() => {});
      await rustApi.mailMove(msgAccountId, msg.folder || mailState.activeFolder, dest, msg.uid);
      mailState.messages = mailState.messages.filter((m) => !(m.uid === msg.uid && (!m.accountId || m.accountId === msgAccountId)));
      mailState.selectedMsg = null;
      showToast('📦 Message archivé !');
      renderMailView();
    } catch (e) { showToast('Impossible d’archiver : ' + String(e)); }
  });
  v.querySelector('#mMoveSel')?.addEventListener('change', async (e) => {
    const dest = (e.target as HTMLSelectElement).value;
    if (!msg || !dest) return;
    try {
      await rustApi.mailMove(msgAccountId, msg.folder || mailState.activeFolder, dest, msg.uid);
      mailState.messages = mailState.messages.filter((m) => !(m.uid === msg.uid && (!m.accountId || m.accountId === msgAccountId)));
      mailState.selectedMsg = null;
      showToast(`📁 Message déplacé vers ${orderedFolders.find((f) => f.path === dest)?.name || dest}`);
      renderMailView();
    } catch (err) { showToast('Impossible de déplacer : ' + String(err)); }
  });
  v.querySelector('#mCatSel')?.addEventListener('change', async (e) => {
    if (!msg) return;
    const val = (e.target as HTMLSelectElement).value;
    if (!mailPrefs.categories) mailPrefs.categories = {};
    const key = `${msgAccountId}:${msg.uid}`;
    if (val) mailPrefs.categories[key] = val;
    else delete mailPrefs.categories[key];
    await rustApi.storeSet('mail_prefs', mailPrefs);
    renderMailView();
  });
  v.querySelector('#mPrintBtn')?.addEventListener('click', () => {
    const fr = v.querySelector('#mFrame') as HTMLIFrameElement | null;
    fr?.contentWindow?.print();
  });
  v.querySelector('#mSaveAllAtt')?.addEventListener('click', async () => {
    if (!msg?.attachments?.length) return;
    let saved = 0;
    for (const att of msg.attachments) {
      const out = await rustApi.saveFilePath(att.filename);
      if (out) { await rustApi.writeBase64File(out, att.contentBase64); saved++; }
    }
    if (saved) showToast(`💾 ${saved} pièce(s) jointe(s) enregistrée(s) !`);
  });
  v.querySelector('#mStar')?.addEventListener('click', async () => {
    if (!msg) return;
    const nxt = !msg.flagged;
    await rustApi.mailToggleFlag(msgAccountId, msg.folder || mailState.activeFolder, msg.uid, nxt);
    msg.flagged = nxt;
    const item = mailState.messages.find((m) => m.uid === msg.uid && (!m.accountId || m.accountId === msgAccountId));
    if (item) item.flagged = nxt;
    renderMailView();
  });
  v.querySelector('#mDel')?.addEventListener('click', async () => {
    if (!msg) return;
    const folder = msg.folder || mailState.activeFolder;
    if (mailPrefs.confirmDelete && !await confirm('Supprimer ce message ?')) return;
    await rustApi.mailDelete(msgAccountId, folder, msg.uid);
    mailState.messages = mailState.messages.filter((m) => !(m.uid === msg.uid && (!m.accountId || m.accountId === msgAccountId)));
    // Another message may have been opened in the meantime.
    if (mailState.selectedMsg === msg) mailState.selectedMsg = null;
    renderMailView();
  });
  v.querySelectorAll<HTMLButtonElement>('[data-matt]').forEach((b) => b.addEventListener('click', async () => {
    const att = msg?.attachments?.[Number(b.dataset.matt)];
    if (!att) return;
    const out = await rustApi.saveFilePath(att.filename);
    if (out) { await rustApi.writeBase64File(out, att.contentBase64); showToast('Pièce jointe enregistrée !'); }
  }));
}

async function openAccountModal(existing?: MailAccount, focusPassword = false) {
  const providers = await rustApi.mailProviders().catch(() => ({
    gmail: { label: 'Gmail (Google)', imapHost: 'imap.gmail.com', imapPort: 993, imapSecure: true, smtpHost: 'smtp.gmail.com', smtpPort: 465, smtpSecure: true, hint: 'Mot de passe d’application Google requis.' },
    custom: { label: 'Autre fournisseur', imapHost: '', imapPort: 993, imapSecure: true, smtpHost: '', smtpPort: 465, smtpSecure: true, hint: 'Renseignez vos serveurs IMAP/SMTP.' }
  }) as Record<string, MailProvider>);
  const isEdit = Boolean(existing?.id);
  let sigHtmlDraft = existing?.signatureHtml || '';
  const initialAuthType: 'password' | 'oauth2' = existing?.authType === 'oauth2' ? 'oauth2' : 'password';

  const box = openModal(`
    <div class="t-between" style="margin-bottom:12px;">
      <div>
        <h3 style="margin:0;">${isEdit ? '✏️ Modifier ce compte e-mail' : (mailState.accounts.length ? '✉️ Ajouter un autre compte e-mail' : '✉️ Ajouter mon adresse e-mail')}</h3>
        ${!isEdit ? `<div class="t-muted" style="font-size:0.78rem;margin-top:2px;">Connectez plusieurs comptes Gmail, Outlook, Yahoo, Orange, Free ou IMAP dans la même messagerie.</div>` : ''}
      </div>
      <button type="button" class="t-btn t-btn-sm" id="maCl">✕</button>
    </div>
    <div style="display:flex;flex-direction:column;gap:10px;">
      <div>
        <label class="t-label">Fournisseur de messagerie</label>
        <div class="t-row" style="flex-wrap:wrap;gap:6px;margin-bottom:8px;">
          ${Object.entries(providers).map(([k, p]) => `<button type="button" class="t-btn t-btn-sm ${(existing?.provider || 'gmail') === k ? 't-btn-primary' : ''}" data-ma-prov-btn="${k}">${esc(p.label.split(' ')[0])}</button>`).join('')}
        </div>
        <select class="t-select" id="maProv">
          ${Object.entries(providers).map(([k, p]) => `<option value="${k}" ${(existing?.provider || 'gmail') === k ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}
        </select>
        <div id="maHint" class="t-muted" style="font-size:0.78rem;margin-top:4px;line-height:1.45;"></div>
        <button type="button" class="t-btn t-btn-sm" id="maGoogleHelp" style="margin-top:6px;display:none;">🔗 Ouvrir la page Google « Mots de passe d’application »</button>
      </div>
      <div class="t-row">
        <div style="flex:1;"><label class="t-label">Votre nom (affiché aux destinataires)</label><input class="t-input" id="maName" value="${esc(existing?.name || '')}" placeholder="Ex : Monique Dupont" /></div>
        <div style="flex:1;"><label class="t-label">Votre adresse e-mail</label><input class="t-input" id="maEmail" type="email" value="${esc(existing?.email || '')}" placeholder="prenom.nom@gmail.com" /></div>
      </div>
      <div>
        <label class="t-label">Mode de connexion</label>
        <select class="t-select" id="maAuthType">
          <option value="password" ${initialAuthType === 'password' ? 'selected' : ''}>🔑 Mot de passe classique / mot de passe d’application</option>
          <option value="oauth2" ${initialAuthType === 'oauth2' ? 'selected' : ''}>🌐 Token Web (OAuth2 — connexion via navigateur sans mot de passe)</option>
        </select>
      </div>
      <div id="maOauthHelpBox" style="display:${initialAuthType === 'oauth2' ? 'block' : 'none'};padding:10px 12px;border-radius:9px;background:var(--t-surface-2);border:1px solid var(--t-border);font-size:0.79rem;line-height:1.5;">
        <strong>Connexion par navigateur (OAuth2) :</strong> autorisez votre boîte directement dans votre navigateur par défaut.
        <div class="t-row" style="margin-top:7px;">
          <button type="button" class="t-btn t-btn-primary t-btn-sm" id="maBrowserOauthBtn">🌐 Se connecter par navigateur (auto)</button>
          <button type="button" class="t-btn t-btn-sm" id="maGetWebTokenBtn">🔑 Obtenir un token rapide (Google)</button>
        </div>
        <details style="margin-top:7px;">
          <summary style="cursor:pointer;font-size:0.75rem;color:var(--t-muted);">Configurer un Client ID OAuth (pour la connexion 1-clic directe)</summary>
          <div class="t-grid-2" style="margin-top:6px;">
            <input class="t-input" id="maOauthCid" placeholder="Client ID (Google ou Microsoft)" style="font-size:0.76rem;" />
            <input class="t-input" id="maOauthCsec" placeholder="Client Secret (facultatif)" style="font-size:0.76rem;" />
          </div>
        </details>
      </div>
      <div>
        <label class="t-label" id="maPassLbl">${initialAuthType === 'oauth2' ? 'Token Web d’accès (OAuth2 Bearer)' : (isEdit ? 'Nouveau mot de passe (laissez vide pour garder l’actuel)' : 'Mot de passe de messagerie')}</label>
        <div class="t-row">
          <input class="t-input" id="maPass" type="password" placeholder="${initialAuthType === 'oauth2' ? 'Collez votre Access Token (ya29.…)' : (isEdit ? 'Tapez le nouveau mot de passe ici…' : 'Votre mot de passe ou mot de passe d’application')}" style="flex:1;" />
          <button type="button" class="t-btn t-btn-sm" id="maEye">👁 Afficher</button>
        </div>
      </div>
      <div>
        <div class="t-between" style="margin-bottom:4px;">
          <label class="t-label" style="margin:0;">Signature automatique (texte, HTML ou image)</label>
          <div class="t-row">
            <button type="button" class="t-btn t-btn-sm" id="maImportSig">📂 Importer une signature</button>
            <button type="button" class="t-btn t-btn-sm" id="maClearSigHtml" style="display:${sigHtmlDraft ? 'inline-flex' : 'none'};">✕ Retirer l’image/HTML</button>
          </div>
        </div>
        <textarea class="t-textarea" id="maSig" rows="2" placeholder="Ex : Bien cordialement,\nMonique">${esc(existing?.signature || '')}</textarea>
        <div id="maSigPreview" style="margin-top:6px;padding:8px 10px;border-radius:8px;border:1px dashed var(--t-border);background:#ffffff;color:#0f172a;display:${sigHtmlDraft ? 'block' : 'none'};max-height:140px;overflow:auto;">${sigHtmlDraft}</div>
      </div>
      <details style="border:1px solid var(--t-border);border-radius:9px;padding:8px 10px;background:var(--t-surface-2);">
        <summary style="cursor:pointer;font-size:0.8rem;font-weight:600;color:var(--t-muted);">Réglages avancés des serveurs (pré-remplis automatiquement)</summary>
        <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
          <div class="t-grid-2">
            <div><label class="t-label">Serveur de réception (IMAP)</label><input class="t-input" id="maIh" value="${esc(existing?.imapHost || '')}" /></div>
            <div class="t-row"><div style="flex:1;"><label class="t-label">Port</label><input class="t-input" id="maIp" type="number" value="${existing?.imapPort || 993}" /></div><label style="margin-top:16px;font-size:0.8rem;"><input type="checkbox" id="maIs" ${existing?.imapSecure !== false ? 'checked' : ''} /> Sécurisé</label></div>
          </div>
          <div class="t-grid-2">
            <div><label class="t-label">Serveur d’envoi (SMTP)</label><input class="t-input" id="maSh" value="${esc(existing?.smtpHost || '')}" /></div>
            <div class="t-row"><div style="flex:1;"><label class="t-label">Port</label><input class="t-input" id="maSp" type="number" value="${existing?.smtpPort || 465}" /></div><label style="margin-top:16px;font-size:0.8rem;"><input type="checkbox" id="maSs" ${existing?.smtpSecure !== false ? 'checked' : ''} /> Sécurisé</label></div>
          </div>
          <div><label class="t-label">Adresse de réponse différente (facultatif)</label><input class="t-input" id="maReplyTo" value="${esc(existing?.replyTo || '')}" placeholder="autre@exemple.fr" /></div>
        </div>
      </details>
      <div id="maSt" style="font-size:0.84rem;"></div>
      <div class="t-between" style="margin-top:6px;">
        <div>${isEdit ? '<button type="button" class="t-btn t-btn-danger t-btn-sm" id="maDel">🗑 Supprimer cette boîte</button>' : ''}</div>
        <div class="t-row">
          <button type="button" class="t-btn" id="maTest">🧪 Vérifier la connexion</button>
          <button type="button" class="t-btn t-btn-primary" id="maSave">✓ Enregistrer</button>
        </div>
      </div>
    </div>
  `);

  const fillProv = (k: string, overwriteHosts: boolean) => {
    const p = providers[k] || providers.custom;
    if (overwriteHosts) {
      (box.querySelector('#maIh') as HTMLInputElement).value = p.imapHost;
      (box.querySelector('#maIp') as HTMLInputElement).value = String(p.imapPort);
      (box.querySelector('#maIs') as HTMLInputElement).checked = p.imapSecure;
      (box.querySelector('#maSh') as HTMLInputElement).value = p.smtpHost;
      (box.querySelector('#maSp') as HTMLInputElement).value = String(p.smtpPort);
      (box.querySelector('#maSs') as HTMLInputElement).checked = p.smtpSecure;
    }
    box.querySelector('#maHint')!.textContent = p.hint;
    (box.querySelector('#maGoogleHelp') as HTMLElement).style.display = k === 'gmail' ? 'inline-flex' : 'none';
    box.querySelectorAll<HTMLButtonElement>('[data-ma-prov-btn]').forEach((b) => {
      b.classList.toggle('t-btn-primary', b.dataset.maProvBtn === k);
    });
  };
  fillProv(existing?.provider || 'gmail', !isEdit);

  box.querySelectorAll<HTMLButtonElement>('[data-ma-prov-btn]').forEach((b) => b.addEventListener('click', () => {
    const k = b.dataset.maProvBtn || 'gmail';
    (box.querySelector('#maProv') as HTMLSelectElement).value = k;
    fillProv(k, true);
  }));
  box.querySelector('#maProv')!.addEventListener('change', (e) => fillProv((e.target as HTMLSelectElement).value, true));
  box.querySelector('#maGoogleHelp')!.addEventListener('click', () => rustApi.openExternal('https://myaccount.google.com/apppasswords'));
  box.querySelector('#maGetWebTokenBtn')!.addEventListener('click', () => {
    rustApi.openExternal('https://developers.google.com/oauthplayground/?scope=https://mail.google.com/');
    showToast('Page OAuth ouverte dans votre navigateur : copiez le « Access token » puis collez-le ici.');
  });
  box.querySelector('#maBrowserOauthBtn')!.addEventListener('click', async () => {
    const prov = (box.querySelector('#maProv') as HTMLSelectElement).value;
    const cid = (box.querySelector('#maOauthCid') as HTMLInputElement).value.trim();
    const csec = (box.querySelector('#maOauthCsec') as HTMLInputElement).value.trim();
    if (!cid) {
      box.querySelector('#maSt')!.innerHTML = '<span style="color:var(--t-warn);">Renseignez votre Client ID OAuth ci-dessus (ou cliquez sur « Obtenir un token rapide »).</span>';
      return;
    }
    box.querySelector('#maSt')!.innerHTML = '🌐 Navigateur ouvert — cliquez sur « Autoriser » puis revenez ici…';
    try {
      const token = await rustApi.mailOauthBrowserLogin(prov, cid, csec);
      if (!box.querySelector('#maPass')) return;
      (box.querySelector('#maPass') as HTMLInputElement).value = token;
      box.querySelector('#maSt')!.innerHTML = '<span style="color:var(--t-ok);font-weight:700;">✅ Autorisation réussie ! Token récupéré automatiquement. Cliquez sur « Enregistrer ».</span>';
      showToast('Connexion par navigateur réussie !');
    } catch (err) {
      const st = box.querySelector('#maSt');
      if (st) st.innerHTML = `<span style="color:var(--t-danger);">❌ ${esc(String(err))}</span>`;
    }
  });
  box.querySelector('#maAuthType')!.addEventListener('change', (e) => {
    const mode = (e.target as HTMLSelectElement).value;
    (box.querySelector('#maOauthHelpBox') as HTMLElement).style.display = mode === 'oauth2' ? 'block' : 'none';
    box.querySelector('#maPassLbl')!.textContent = mode === 'oauth2'
      ? 'Token Web d’accès (OAuth2 Bearer)'
      : (isEdit ? 'Nouveau mot de passe (laissez vide pour garder l’actuel)' : 'Mot de passe de messagerie');
    (box.querySelector('#maPass') as HTMLInputElement).placeholder = mode === 'oauth2'
      ? 'Collez votre Access Token (ya29.…)'
      : 'Votre mot de passe ou mot de passe d’application';
  });
  box.querySelector('#maImportSig')!.addEventListener('click', async () => {
    const imported = await pickAndImportSignature();
    if (!imported || !box.querySelector('#maSig')) return;
    if (imported.text) (box.querySelector('#maSig') as HTMLTextAreaElement).value = imported.text;
    if (imported.html) {
      sigHtmlDraft = imported.html;
      const prev = box.querySelector('#maSigPreview') as HTMLElement;
      prev.innerHTML = sigHtmlDraft;
      prev.style.display = 'block';
      (box.querySelector('#maClearSigHtml') as HTMLElement).style.display = 'inline-flex';
    }
    showToast('Signature importée avec succès !');
  });
  box.querySelector('#maClearSigHtml')!.addEventListener('click', () => {
    sigHtmlDraft = '';
    const prev = box.querySelector('#maSigPreview') as HTMLElement;
    prev.innerHTML = '';
    prev.style.display = 'none';
    (box.querySelector('#maClearSigHtml') as HTMLElement).style.display = 'none';
  });
  box.querySelector('#maEye')!.addEventListener('click', () => {
    const inp = box.querySelector('#maPass') as HTMLInputElement;
    inp.type = inp.type === 'password' ? 'text' : 'password';
  });
  box.querySelector('#maCl')!.addEventListener('click', closeModal);

  if (focusPassword) {
    setTimeout(() => (box.querySelector('#maPass') as HTMLInputElement)?.focus(), 50);
  }

  const grab = (): MailAccount => ({
    id: existing?.id || '',
    provider: (box.querySelector('#maProv') as HTMLSelectElement).value,
    authType: (box.querySelector('#maAuthType') as HTMLSelectElement).value as 'password' | 'oauth2',
    name: (box.querySelector('#maName') as HTMLInputElement).value.trim(),
    email: (box.querySelector('#maEmail') as HTMLInputElement).value.trim(),
    password: (box.querySelector('#maPass') as HTMLInputElement).value,
    signature: (box.querySelector('#maSig') as HTMLTextAreaElement).value,
    signatureHtml: sigHtmlDraft,
    replyTo: (box.querySelector('#maReplyTo') as HTMLInputElement).value.trim(),
    imapHost: (box.querySelector('#maIh') as HTMLInputElement).value.trim(),
    imapPort: Number((box.querySelector('#maIp') as HTMLInputElement).value || 993),
    imapSecure: (box.querySelector('#maIs') as HTMLInputElement).checked,
    smtpHost: (box.querySelector('#maSh') as HTMLInputElement).value.trim(),
    smtpPort: Number((box.querySelector('#maSp') as HTMLInputElement).value || 465),
    smtpSecure: (box.querySelector('#maSs') as HTMLInputElement).checked
  });

  box.querySelector('#maTest')!.addEventListener('click', async () => {
    const st = box.querySelector('#maSt')!;
    st.innerHTML = '⏳ Vérification en cours…';
    try {
      await rustApi.mailTestAccount(grab());
      st.innerHTML = '<span style="color:var(--t-ok);font-weight:700;">✅ Parfait ! Votre boîte fonctionne pour la réception et l’envoi.</span>';
    } catch (e) {
      st.innerHTML = `<span style="color:var(--t-danger);">❌ ${esc(String(e))}</span>`;
    }
  });

  const accDelBtn = box.querySelector('#maDel');
  accDelBtn?.addEventListener('click', async () => {
    if (!existing?.id || !await confirm(`Retirer « ${existing.email} » de Toolityy Suite ? (Vos e-mails restent sur votre fournisseur.)`)) return;
    await rustApi.mailDeleteAccount(existing.id);
    if (accDelBtn.isConnected) closeModal();
    mailState.activeAccountId = '';
    mailState.folders = [];
    mailState.selectedMsg = null;
    showToast('Boîte retirée.');
    refreshMail(true);
  });

  box.querySelector('#maSave')!.addEventListener('click', async () => {
    const acc = grab();
    if (!acc.email || !acc.imapHost || !acc.smtpHost) {
      box.querySelector('#maSt')!.innerHTML = '<span style="color:var(--t-danger);">Merci d’indiquer votre adresse e-mail.</span>';
      return;
    }
    const saved = await rustApi.mailSaveAccount(acc);
    mailState.activeAccountId = saved.id || '';
    mailState.folders = [];
    closeModal();
    showToast(isEdit ? 'Compte mis à jour !' : `Boîte ${saved.email} ajoutée !`);
    refreshMail(true);
  });
}

function openMailSettingsModal(tab: 'accounts' | 'reading' | 'sending' | 'rules' = 'accounts') {
  const box = openModal(`
    <div class="t-between" style="margin-bottom:12px;">
      <h3 style="margin:0;">⚙️ Paramètres de messagerie</h3>
      <button type="button" class="t-btn t-btn-sm" id="mpCl">✕</button>
    </div>
    <div class="tb-tabs" style="margin-bottom:14px;">
      <button type="button" class="tb-tab ${tab === 'accounts' ? 'active' : ''}" data-mpt="accounts">✉️ Mes comptes</button>
      <button type="button" class="tb-tab ${tab === 'sending' ? 'active' : ''}" data-mpt="sending">✍️ Signatures &amp; Envoi</button>
      <button type="button" class="tb-tab ${tab === 'reading' ? 'active' : ''}" data-mpt="reading">👁 Relevé &amp; Lecture</button>
      <button type="button" class="tb-tab ${tab === 'rules' ? 'active' : ''}" data-mpt="rules">⭐ Règles de tri</button>
    </div>
    <div id="mpBody"></div>
  `);

  box.querySelector('#mpCl')!.addEventListener('click', closeModal);
  box.querySelectorAll<HTMLButtonElement>('[data-mpt]').forEach((b) => b.addEventListener('click', () => openMailSettingsModal(b.dataset.mpt as any)));
  const body = box.querySelector('#mpBody')!;

  if (tab === 'accounts') {
    body.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:12px;">
        ${!mailState.accounts.length ? '<p class="t-muted">Aucun compte configuré.</p>' : mailState.accounts.map((a) => `
          <div class="t-between" style="padding:10px 12px;border-radius:10px;background:var(--t-surface-2);border:1px solid var(--t-border);">
            <div><strong>${esc(formatAccountLabel(a))}</strong><div class="t-muted" style="font-size:0.76rem;">${esc(a.imapHost)}</div></div>
            <button type="button" class="t-btn t-btn-sm t-btn-primary" data-mp-ed="${esc(a.id)}">✏️ Modifier / Mot de passe</button>
          </div>
        `).join('')}
      </div>
      <button type="button" class="t-btn t-btn-primary" id="mpNewAcc">+ Ajouter une nouvelle adresse e-mail</button>
    `;
    body.querySelector('#mpNewAcc')!.addEventListener('click', () => openAccountModal());
    body.querySelectorAll<HTMLButtonElement>('[data-mp-ed]').forEach((b) => b.addEventListener('click', () => {
      const a = mailState.accounts.find((x) => x.id === b.dataset.mpEd);
      if (a) openAccountModal(a, false);
    }));
  } else if (tab === 'sending') {
    const curAcc = mailState.accounts.find((a) => a.id === mailState.activeAccountId) || mailState.accounts[0] || null;
    body.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:10px;">
        <label style="display:flex;gap:8px;align-items:center;"><input type="checkbox" id="psSigNew" ${mailPrefs.addSigNew ? 'checked' : ''} /> Ajouter automatiquement ma signature aux nouveaux messages</label>
        <label style="display:flex;gap:8px;align-items:center;"><input type="checkbox" id="psSigRep" ${mailPrefs.addSigReply ? 'checked' : ''} /> Ajouter ma signature lors d’une réponse ou d’un transfert</label>
        <label style="display:flex;gap:8px;align-items:center;"><input type="checkbox" id="psConfDel" ${mailPrefs.confirmDelete ? 'checked' : ''} /> Demander une confirmation avant de supprimer un message</label>
        ${curAcc ? `
          <div style="padding:10px 12px;border-radius:10px;background:var(--t-surface-2);border:1px solid var(--t-border);">
            <div class="t-between" style="margin-bottom:6px;">
              <strong>✍️ Signature de ${esc(curAcc.email)}</strong>
              <button type="button" class="t-btn t-btn-sm" id="psImpSigBtn">📂 Importer (.html, .txt, image)</button>
            </div>
            ${curAcc.signatureHtml ? `<div style="padding:8px;border-radius:7px;background:#fff;color:#0f172a;max-height:120px;overflow:auto;">${curAcc.signatureHtml}</div>` : `<div class="t-muted" style="font-size:0.8rem;">${curAcc.signature ? esc(curAcc.signature) : 'Aucune signature enregistrée.'}</div>`}
          </div>
        ` : ''}
        <button type="button" class="t-btn t-btn-primary" id="psSaveSend">✓ Enregistrer ces préférences</button>
      </div>
    `;
    body.querySelector('#psImpSigBtn')?.addEventListener('click', async () => {
      if (!curAcc) return;
      const imp = await pickAndImportSignature();
      if (!imp) return;
      const updated: MailAccount = {
        ...curAcc,
        password: '',
        signature: imp.text || curAcc.signature || '',
        signatureHtml: imp.html || ''
      };
      await rustApi.mailSaveAccount(updated);
      mailState.accounts = await rustApi.mailGetAccounts();
      showToast('Signature importée et enregistrée !');
      openMailSettingsModal('sending');
    });
    body.querySelector('#psSaveSend')!.addEventListener('click', async () => {
      mailPrefs.addSigNew = (body.querySelector('#psSigNew') as HTMLInputElement).checked;
      mailPrefs.addSigReply = (body.querySelector('#psSigRep') as HTMLInputElement).checked;
      mailPrefs.confirmDelete = (body.querySelector('#psConfDel') as HTMLInputElement).checked;
      await rustApi.storeSet('mail_prefs', mailPrefs);
      showToast('Préférences d’envoi enregistrées !');
    });
  } else if (tab === 'reading') {
    const curSec = getMailIntervalSec();
    body.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:10px;">
        <div>
          <label class="t-label">Fréquence d’actualisation automatique des e-mails</label>
          <select class="t-select" id="psInt">
            <option value="10" ${curSec === 10 ? 'selected' : ''}>⚡ En direct (temps réel — toutes les 10 secondes)</option>
            <option value="30" ${curSec === 30 ? 'selected' : ''}>Toutes les 30 secondes</option>
            <option value="60" ${curSec === 60 ? 'selected' : ''}>Toutes les minutes</option>
            <option value="300" ${curSec === 300 ? 'selected' : ''}>Toutes les 5 minutes</option>
            <option value="0" ${curSec === 0 ? 'selected' : ''}>Manuellement uniquement</option>
          </select>
        </div>
        <div>
          <label class="t-label">Nombre de messages affichés par dossier</label>
          <select class="t-select" id="psLim">
            <option value="25" ${mailPrefs.messageLimit === 25 ? 'selected' : ''}>25 messages</option>
            <option value="40" ${mailPrefs.messageLimit === 40 ? 'selected' : ''}>40 messages</option>
            <option value="80" ${mailPrefs.messageLimit === 80 ? 'selected' : ''}>80 messages</option>
          </select>
        </div>
        <div>
          <label class="t-label">Taille du texte des e-mails</label>
          <select class="t-select" id="psSz">
            <option value="normal" ${mailPrefs.readerTextSize === 'normal' ? 'selected' : ''}>Normale</option>
            <option value="large" ${mailPrefs.readerTextSize === 'large' ? 'selected' : ''}>Grande (plus facile à lire)</option>
            <option value="xlarge" ${mailPrefs.readerTextSize === 'xlarge' ? 'selected' : ''}>Très grande</option>
          </select>
        </div>
        <label style="display:flex;gap:8px;align-items:center;"><input type="checkbox" id="psBlkImg" ${mailPrefs.blockRemoteImages ? 'checked' : ''} /> Bloquer les images distantes (protège contre le suivi publicitaire)</label>
        <button type="button" class="t-btn t-btn-primary" id="psSaveRead">✓ Enregistrer</button>
      </div>
    `;
    body.querySelector('#psSaveRead')!.addEventListener('click', async () => {
      const sec = Number((body.querySelector('#psInt') as HTMLSelectElement).value);
      mailPrefs.checkIntervalSec = sec;
      mailPrefs.checkIntervalMin = Math.floor(sec / 60);
      mailPrefs.messageLimit = Number((body.querySelector('#psLim') as HTMLSelectElement).value);
      mailPrefs.readerTextSize = (body.querySelector('#psSz') as HTMLSelectElement).value as any;
      mailPrefs.blockRemoteImages = (body.querySelector('#psBlkImg') as HTMLInputElement).checked;
      await rustApi.storeSet('mail_prefs', mailPrefs);
      restartMailAutoCheck();
      renderMailView();
      showToast('Paramètres de lecture enregistrés !');
    });
  } else if (tab === 'rules') {
    body.innerHTML = `
      <p class="t-muted" style="margin:0 0 10px;">Marquez automatiquement d’une étoile ⭐ les e-mails importants contenant un mot-clé (ex : « facture », « impôts », « rendez-vous »).</p>
      <div class="t-row" style="margin-bottom:10px;">
        <input class="t-input" id="prKw" placeholder="Mot-clé (ex : facture, banque, docteur…)" style="flex:1;" />
        <button type="button" class="t-btn t-btn-primary" id="prAdd">+ Ajouter règle</button>
      </div>
      <div style="display:flex;flex-direction:column;gap:6px;">
        ${!mailPrefs.rules.length ? '<p class="t-muted">Aucune règle définie.</p>' : mailPrefs.rules.map((r) => `
          <div class="t-between" style="padding:8px 10px;border-radius:8px;background:var(--t-surface-2);border:1px solid var(--t-border);">
            <span>Si expéditeur ou objet contient <strong>« ${esc(r.keyword)} »</strong> → ⭐ Important</span>
            <button type="button" class="t-btn t-btn-sm t-btn-danger" data-pr-d="${esc(r.id)}">✕</button>
          </div>
        `).join('')}
      </div>
    `;
    body.querySelector('#prAdd')!.addEventListener('click', async () => {
      const kw = (body.querySelector('#prKw') as HTMLInputElement).value.trim();
      if (!kw) return;
      mailPrefs.rules.push({ id: 'r_' + Date.now(), keyword: kw, action: 'star' });
      await rustApi.storeSet('mail_prefs', mailPrefs);
      openMailSettingsModal('rules');
    });
    body.querySelectorAll<HTMLButtonElement>('[data-pr-d]').forEach((b) => b.addEventListener('click', async () => {
      mailPrefs.rules = mailPrefs.rules.filter((x) => x.id !== b.dataset.prD);
      await rustApi.storeSet('mail_prefs', mailPrefs);
      openMailSettingsModal('rules');
    }));
  }
}

async function executeMailRulesOnCurrentFolder(): Promise<number> {
  const rules = (mailPrefs.rules || []).filter((r) => r.enabled !== false && r.keyword.trim());
  if (!rules.length) return 0;
  let affected = 0;
  for (const m of [...mailState.messages]) {
    for (const r of rules) {
      const kw = r.keyword.trim().toLowerCase();
      const hay = r.field === 'from' ? m.from : r.field === 'subject' ? m.subject : `${m.from} ${m.subject} ${m.snippet || ''}`;
      if (!hay.toLowerCase().includes(kw)) continue;
      try {
        if (r.action === 'move' && r.targetFolder && r.targetFolder !== mailState.activeFolder) {
          await rustApi.mailMove(mailState.activeAccountId, mailState.activeFolder, r.targetFolder, m.uid);
          mailState.messages = mailState.messages.filter((x) => x.uid !== m.uid);
          affected++;
          break;
        } else if (r.action === 'star' && !m.flagged) {
          await rustApi.mailToggleFlag(mailState.activeAccountId, mailState.activeFolder, m.uid, true);
          m.flagged = true;
          affected++;
        } else if (r.action === 'category' && r.targetCategory) {
          if (!mailPrefs.categories) mailPrefs.categories = {};
          mailPrefs.categories[`${mailState.activeAccountId}:${m.uid}`] = r.targetCategory;
          affected++;
        } else if (r.action === 'delete') {
          await rustApi.mailDelete(mailState.activeAccountId, mailState.activeFolder, m.uid);
          mailState.messages = mailState.messages.filter((x) => x.uid !== m.uid);
          affected++;
          break;
        }
      } catch {}
    }
  }
  await rustApi.storeSet('mail_prefs', mailPrefs);
  return affected;
}

function openMailRulesModal() {
  const rules = mailPrefs.rules || [];
  const box = openModal(`
    <div class="t-between" style="margin-bottom:12px;">
      <h3 style="margin:0;">⚡ Règles automatiques de boîte de réception</h3>
      <button type="button" class="t-btn t-btn-sm" id="mrCl">✕</button>
    </div>
    <p class="t-muted" style="font-size:0.8rem;margin:0 0 12px;">
      Classez automatiquement vos messages : déplacez les factures, newsletters ou notifications dans vos dossiers en 1 clic.
    </p>
    <div style="display:flex;flex-direction:column;gap:8px;max-height:38vh;overflow-y:auto;margin-bottom:12px;">
      ${rules.length ? rules.map((r) => `
        <div class="t-between" style="padding:8px 10px;border:1px solid var(--t-border);border-radius:8px;gap:8px;">
          <div style="font-size:0.82rem;">
            Si <strong>${r.field === 'from' ? 'Expéditeur' : r.field === 'subject' ? 'Objet' : 'Message'}</strong> contient <code>${esc(r.keyword)}</code>
            → <strong>${r.action === 'move' ? `📁 Déplacer vers ${esc(r.targetFolder || '')}` : r.action === 'category' ? `🏷️ Catégorie ${esc(r.targetCategory || '')}` : r.action === 'delete' ? '🗑 Supprimer' : '⭐ Marquer Important'}</strong>
          </div>
          <button type="button" class="t-btn t-btn-sm t-btn-danger" data-del-rule="${esc(r.id)}">✕</button>
        </div>
      `).join('') : '<div class="t-muted" style="font-size:0.82rem;">Aucune règle créée pour le moment.</div>'}
    </div>
    <div class="t-card" style="padding:12px;margin-bottom:12px;">
      <strong style="display:block;margin-bottom:8px;font-size:0.86rem;">➕ Nouvelle règle</strong>
      <div class="t-grid-2" style="gap:8px;margin-bottom:8px;">
        <select class="t-select" id="mrField">
          <option value="any">Si le message contient</option>
          <option value="from">Si l’expéditeur contient</option>
          <option value="subject">Si l’objet contient</option>
        </select>
        <input class="t-input" id="mrKw" placeholder="Mot-clé ou domaine (ex. @spotify.com, facture)" />
      </div>
      <div class="t-grid-2" style="gap:8px;margin-bottom:8px;">
        <select class="t-select" id="mrAct">
          <option value="move">📁 Déplacer vers un dossier</option>
          <option value="star">⭐ Marquer Important</option>
          <option value="category">🏷️ Assigner une catégorie</option>
          <option value="delete">🗑 Supprimer</option>
        </select>
        <select class="t-select" id="mrDestFolder">
          ${mailState.folders.map((f) => `<option value="${esc(f.path)}">${esc(f.name)}</option>`).join('')}
        </select>
      </div>
      <select class="t-select" id="mrDestCat" style="display:none;margin-bottom:8px;">
        <option value="urgent">🔴 Urgent</option>
        <option value="work">🔵 Travail</option>
        <option value="personal">🟢 Personnel</option>
        <option value="bills">🟡 Factures</option>
      </select>
      <button type="button" class="t-btn t-btn-primary t-btn-sm" id="mrAddBtn">+ Ajouter cette règle</button>
    </div>
    <div class="t-between">
      <button type="button" class="t-btn t-btn-primary" id="mrRunNow">▶ Exécuter les règles maintenant</button>
      <button type="button" class="t-btn" id="mrClose2">Fermer</button>
    </div>
  `);
  const actSel = box.querySelector('#mrAct') as HTMLSelectElement;
  const fSel = box.querySelector('#mrDestFolder') as HTMLSelectElement;
  const cSel = box.querySelector('#mrDestCat') as HTMLSelectElement;
  const syncDest = () => {
    fSel.style.display = actSel.value === 'move' ? 'block' : 'none';
    cSel.style.display = actSel.value === 'category' ? 'block' : 'none';
  };
  actSel.addEventListener('change', syncDest);
  syncDest();
  box.querySelector('#mrCl')!.addEventListener('click', closeModal);
  box.querySelector('#mrClose2')!.addEventListener('click', closeModal);
  box.querySelector('#mrAddBtn')!.addEventListener('click', async () => {
    const keyword = (box.querySelector('#mrKw') as HTMLInputElement).value.trim();
    if (!keyword) return showToast('Indiquez un mot-clé pour la règle.');
    if (!mailPrefs.rules) mailPrefs.rules = [];
    mailPrefs.rules.push({
      id: 'rule_' + Date.now(),
      field: (box.querySelector('#mrField') as HTMLSelectElement).value as MailRule['field'],
      keyword,
      action: actSel.value as MailRule['action'],
      targetFolder: actSel.value === 'move' ? fSel.value : undefined,
      targetCategory: actSel.value === 'category' ? cSel.value : undefined,
      enabled: true
    });
    await rustApi.storeSet('mail_prefs', mailPrefs);
    showToast('⚡ Règle ajoutée !');
    openMailRulesModal();
    renderMailView();
  });
  box.querySelectorAll<HTMLButtonElement>('[data-del-rule]').forEach((b) => b.addEventListener('click', async () => {
    mailPrefs.rules = (mailPrefs.rules || []).filter((x) => x.id !== b.dataset.delRule);
    await rustApi.storeSet('mail_prefs', mailPrefs);
    openMailRulesModal();
    renderMailView();
  }));
  box.querySelector('#mrRunNow')!.addEventListener('click', async () => {
    showToast('⏳ Exécution des règles en cours…');
    const n = await executeMailRulesOnCurrentFolder();
    closeModal();
    renderMailView();
    showToast(n > 0 ? `⚡ ${n} message(s) traité(s) par vos règles !` : 'Aucun message correspondant aux règles dans ce dossier.');
  });
}

function openDelegationModal() {
  const delegates = mailPrefs.delegates || [];
  const ooo = mailPrefs.outOfOffice || { enabled: false, from: '', to: '', message: '' };
  const box = openModal(`
    <div class="t-between" style="margin-bottom:12px;">
      <h3 style="margin:0;">👥 Délégation, Boîtes partagées &amp; Absence du bureau</h3>
      <button type="button" class="t-btn t-btn-sm" id="mdCl">✕</button>
    </div>

    <div style="display:flex;flex-direction:column;gap:14px;max-height:72vh;overflow-y:auto;padding-right:4px;">
      <div class="t-card" style="padding:12px;">
        <strong style="display:block;margin-bottom:6px;">👥 Adresses déléguées &amp; Envoyer en tant que</strong>
        <p class="t-muted" style="font-size:0.78rem;margin:0 0 10px;">
          Ajoutez une boîte partagée (ex. <code>contact@entreprise.fr</code>) ou un alias autorisé sur votre serveur SMTP pour choisir son identité dans le champ <strong>De :</strong>. <em>Note : la délégation doit également être autorisée par votre fournisseur mail.</em>
        </p>
        <div id="mdList" style="display:flex;flex-direction:column;gap:6px;margin-bottom:10px;">
          ${delegates.length ? delegates.map((d) => `
            <div class="t-between" style="padding:7px 10px;border:1px solid var(--t-border);border-radius:8px;">
              <div>
                <strong>${esc(d.name || d.email)}</strong> <span class="t-muted" style="font-size:0.78rem;">&lt;${esc(d.email)}&gt;</span>
                <div class="t-muted" style="font-size:0.72rem;">Droit : ${d.permission === 'send_as' ? 'Envoyer en tant que' : d.permission === 'send_on_behalf' ? 'Envoyer de la part de' : 'Lecture seule'}</div>
              </div>
              <button type="button" class="t-btn t-btn-sm t-btn-danger" data-del-deleg="${esc(d.id)}">✕</button>
            </div>
          `).join('') : '<div class="t-muted" style="font-size:0.8rem;">Aucune délégation configurée pour le moment.</div>'}
        </div>
        <div class="t-grid-2" style="gap:8px;margin-bottom:8px;">
          <input class="t-input" id="mdName" placeholder="Nom affiché (ex. Service Client)" />
          <input class="t-input" id="mdEmail" type="email" placeholder="Adresse déléguée (ex. contact@...)" />
        </div>
        <div class="t-row" style="gap:8px;flex-wrap:wrap;">
          <select class="t-select" id="mdPerm" style="flex:1;">
            <option value="send_as">Envoyer en tant que (Send As)</option>
            <option value="send_on_behalf">Envoyer de la part de (Send on Behalf)</option>
            <option value="read_only">Lecture seule</option>
          </select>
          <button type="button" class="t-btn t-btn-primary t-btn-sm" id="mdAddBtn">+ Ajouter cette délégation</button>
          <button type="button" class="t-btn t-btn-sm" id="mdAddSharedBox">📬 Connecter une boîte partagée (IMAP)</button>
        </div>
      </div>

      <div class="t-card" style="padding:12px;">
        <div class="t-between" style="margin-bottom:8px;">
          <strong>✈️ Modèle d’absence du bureau (rappel local)</strong>
          <label style="display:flex;align-items:center;gap:6px;font-size:0.82rem;cursor:pointer;">
            <input type="checkbox" id="mdOooEn" ${ooo.enabled ? 'checked' : ''} /> Activer le rappel
          </label>
        </div>
        <p class="t-muted" style="font-size:0.74rem;margin:0 0 8px;">Enregistré localement dans Toolityy Suite (ne modifie pas automatiquement la réponse serveur Gmail/Microsoft).</p>
        <div class="t-grid-2" style="gap:8px;margin-bottom:8px;">
          <label style="font-size:0.76rem;">Du :<input class="t-input" type="date" id="mdOooFrom" value="${esc(ooo.from || '')}" /></label>
          <label style="font-size:0.76rem;">Au :<input class="t-input" type="date" id="mdOooTo" value="${esc(ooo.to || '')}" /></label>
        </div>
        <textarea class="t-textarea" id="mdOooMsg" rows="3" placeholder="Bonjour, je suis actuellement absent(e) du bureau et je vous répondrai dès mon retour…">${esc(ooo.message || '')}</textarea>
        <div class="t-row" style="justify-content:flex-end;margin-top:8px;">
          <button type="button" class="t-btn t-btn-primary t-btn-sm" id="mdSaveOoo">💾 Enregistrer l’absence</button>
        </div>
      </div>
    </div>
  `);

  box.querySelector('#mdCl')!.addEventListener('click', closeModal);
  box.querySelector('#mdAddSharedBox')!.addEventListener('click', () => { closeModal(); openAccountModal(); });
  box.querySelector('#mdAddBtn')!.addEventListener('click', async () => {
    const email = (box.querySelector('#mdEmail') as HTMLInputElement).value.trim();
    const name = (box.querySelector('#mdName') as HTMLInputElement).value.trim();
    const permission = (box.querySelector('#mdPerm') as HTMLSelectElement).value as MailDelegate['permission'];
    if (!email || !email.includes('@')) return showToast('Indiquez une adresse e-mail valide.');
    if (!mailPrefs.delegates) mailPrefs.delegates = [];
    mailPrefs.delegates.push({ id: 'del_' + Date.now(), name: name || email, email, accountId: mailState.activeAccountId, permission });
    await rustApi.storeSet('mail_prefs', mailPrefs);
    showToast(`👥 Délégation ajoutée : ${email}`);
    openDelegationModal();
    renderMailView();
  });
  box.querySelectorAll<HTMLButtonElement>('[data-del-deleg]').forEach((b) => b.addEventListener('click', async () => {
    mailPrefs.delegates = (mailPrefs.delegates || []).filter((x) => x.id !== b.dataset.delDeleg);
    await rustApi.storeSet('mail_prefs', mailPrefs);
    openDelegationModal();
    renderMailView();
  }));
  box.querySelector('#mdSaveOoo')!.addEventListener('click', async () => {
    mailPrefs.outOfOffice = {
      enabled: (box.querySelector('#mdOooEn') as HTMLInputElement).checked,
      from: (box.querySelector('#mdOooFrom') as HTMLInputElement).value,
      to: (box.querySelector('#mdOooTo') as HTMLInputElement).value,
      message: (box.querySelector('#mdOooMsg') as HTMLTextAreaElement).value.trim()
    };
    await rustApi.storeSet('mail_prefs', mailPrefs);
    showToast('Paramètres d’absence enregistrés !');
    closeModal();
    renderMailView();
  });
}

function openDraftsModal() {
  const box = openModal(`
    <div class="t-between" style="margin-bottom:12px;">
      <h3 style="margin:0;">📝 Brouillons locaux (${mailDrafts.length})</h3>
      <button type="button" class="t-btn t-btn-sm" id="mdrCl">✕</button>
    </div>
    <p class="t-muted" style="font-size:0.78rem;margin:0 0 10px;">Sauvegardés automatiquement pendant votre rédaction pour ne jamais perdre un message.</p>
    <div style="display:flex;flex-direction:column;gap:8px;max-height:55vh;overflow-y:auto;">
      ${mailDrafts.length ? mailDrafts.map((d) => `
        <div class="t-between" style="padding:9px 12px;border:1px solid var(--t-border);border-radius:8px;gap:8px;">
          <div style="min-width:0;flex:1;">
            <div style="font-weight:700;font-size:0.86rem;">${esc(d.subject || '(Sans objet)')}</div>
            <div class="t-muted" style="font-size:0.76rem;">À : ${esc(d.to || '—')} • ${new Date(d.updatedAt).toLocaleString('fr-FR')}</div>
          </div>
          <div class="t-row">
            <button type="button" class="t-btn t-btn-primary t-btn-sm" data-open-draft="${esc(d.id)}">✏️ Reprendre</button>
            <button type="button" class="t-btn t-btn-sm t-btn-danger" data-del-draft="${esc(d.id)}">🗑</button>
          </div>
        </div>
      `).join('') : '<div class="t-muted" style="text-align:center;padding:24px;">Aucun brouillon enregistré.</div>'}
    </div>
  `);
  box.querySelector('#mdrCl')!.addEventListener('click', closeModal);
  box.querySelectorAll<HTMLButtonElement>('[data-open-draft]').forEach((b) => b.addEventListener('click', () => {
    const d = mailDrafts.find((x) => x.id === b.dataset.openDraft);
    if (!d) return;
    closeModal();
    openComposeModal({
      draftId: d.id,
      to: d.to,
      cc: d.cc,
      bcc: d.bcc,
      fromOverride: d.fromOverride,
      subject: d.subject,
      initialText: d.body,
      attachmentPaths: [...(d.attachmentPaths || [])]
    });
  }));
  box.querySelectorAll<HTMLButtonElement>('[data-del-draft]').forEach((b) => b.addEventListener('click', async () => {
    mailDrafts = mailDrafts.filter((x) => x.id !== b.dataset.delDraft);
    await rustApi.storeSet('mail_drafts', mailDrafts);
    openDraftsModal();
    renderMailView();
  }));
}

async function retryOutboxItem(item: MailOutboxItem): Promise<boolean> {
  try {
    await rustApi.mailSend(item.accountId, {
      to: item.to,
      cc: item.cc,
      bcc: item.bcc,
      fromOverride: item.fromOverride,
      priority: item.priority,
      requestReadReceipt: item.requestReadReceipt,
      subject: item.subject,
      text: item.text,
      html: item.html,
      attachmentPaths: item.attachmentPaths
    });
    mailOutbox = mailOutbox.filter((x) => x.id !== item.id);
    await rustApi.storeSet('mail_outbox', mailOutbox);
    return true;
  } catch (e) {
    item.status = 'failed';
    item.lastError = String(e);
    await rustApi.storeSet('mail_outbox', mailOutbox);
    return false;
  }
}

function openOutboxModal() {
  const box = openModal(`
    <div class="t-between" style="margin-bottom:12px;">
      <h3 style="margin:0;">📤 Boîte d’envoi hors-ligne (${mailOutbox.length})</h3>
      <button type="button" class="t-btn t-btn-sm" id="mobCl">✕</button>
    </div>
    <p class="t-muted" style="font-size:0.78rem;margin:0 0 10px;">Messages en attente ou en échec SMTP : ils sont conservés ici jusqu’à leur envoi réussi.</p>
    <div style="display:flex;flex-direction:column;gap:8px;max-height:55vh;overflow-y:auto;margin-bottom:12px;">
      ${mailOutbox.length ? mailOutbox.map((o) => `
        <div class="t-between" style="padding:9px 12px;border:1px solid var(--t-border);border-radius:8px;gap:8px;">
          <div style="min-width:0;flex:1;">
            <div style="font-weight:700;font-size:0.86rem;">${o.status === 'failed' ? '⚠️ Échec' : '⏳ En attente'} — ${esc(o.subject)}</div>
            <div class="t-muted" style="font-size:0.76rem;">À : ${esc(o.to)} • ${new Date(o.createdAt).toLocaleString('fr-FR')}</div>
            ${o.lastError ? `<div style="font-size:0.72rem;color:#ef4444;margin-top:2px;">${esc(o.lastError)}</div>` : ''}
          </div>
          <div class="t-row">
            <button type="button" class="t-btn t-btn-primary t-btn-sm" data-retry-out="${esc(o.id)}">🔄 Réessayer</button>
            <button type="button" class="t-btn t-btn-sm t-btn-danger" data-del-out="${esc(o.id)}">🗑</button>
          </div>
        </div>
      `).join('') : '<div class="t-muted" style="text-align:center;padding:24px;">Boîte d’envoi vide — tous vos messages sont partis.</div>'}
    </div>
    ${mailOutbox.length ? `<div class="t-row" style="justify-content:flex-end;"><button type="button" class="t-btn t-btn-primary" id="mobRetryAll">🔄 Tout renvoyer maintenant</button></div>` : ''}
  `);
  box.querySelector('#mobCl')!.addEventListener('click', closeModal);
  box.querySelectorAll<HTMLButtonElement>('[data-retry-out]').forEach((b) => b.addEventListener('click', async () => {
    const item = mailOutbox.find((x) => x.id === b.dataset.retryOut);
    if (!item) return;
    const ok = await retryOutboxItem(item);
    showToast(ok ? '📤 Message envoyé avec succès !' : 'Échec : vérifiez votre connexion Internet.');
    openOutboxModal();
    renderMailView();
  }));
  box.querySelectorAll<HTMLButtonElement>('[data-del-out]').forEach((b) => b.addEventListener('click', async () => {
    mailOutbox = mailOutbox.filter((x) => x.id !== b.dataset.delOut);
    await rustApi.storeSet('mail_outbox', mailOutbox);
    openOutboxModal();
    renderMailView();
  }));
  box.querySelector('#mobRetryAll')?.addEventListener('click', async () => {
    let sent = 0;
    for (const item of [...mailOutbox]) {
      if (await retryOutboxItem(item)) sent++;
    }
    showToast(sent ? `📤 ${sent} message(s) envoyé(s) !` : 'Aucun message n’a pu être envoyé pour le moment.');
    openOutboxModal();
    renderMailView();
  });
}

function openComposeModal(prefill: { draftId?: string; to?: string; cc?: string; bcc?: string; subject?: string; isReply?: boolean; quote?: string; fromOverride?: string; initialText?: string; attachmentPaths?: string[] } = {}) {
  const activeAcc = mailState.accounts.find((a) => a.id === mailState.activeAccountId);
  const sig = activeAcc?.signature?.trim() || '';
  const sigHtml = activeAcc?.signatureHtml?.trim() || '';
  const wantSig = Boolean((sig || sigHtml) && (prefill.isReply ? mailPrefs.addSigReply : mailPrefs.addSigNew));
  let initialBody = prefill.initialText ?? '';
  if (!prefill.initialText) {
    if (wantSig && sig && !sigHtml) initialBody += `\n\n--\n${sig}`;
    if (prefill.quote) initialBody += `\n\n--- Message précédent ---\n${prefill.quote}`;
  }

  const draftId = prefill.draftId || ('draft_' + Date.now());
  const sendableDelegates = (mailPrefs.delegates || []).filter((d) => d.permission !== 'read_only');
  const attPaths: string[] = [...(prefill.attachmentPaths || [])];
  const box = openModal(`
    <div class="t-between" style="margin-bottom:10px;"><h3 style="margin:0;">✏️ Nouveau message <span id="mcDraftStatus" class="t-muted" style="font-size:0.72rem;font-weight:500;"></span></h3><button type="button" class="t-btn t-btn-sm" id="mcCl">✕</button></div>
    <datalist id="mcCts">${contactsList.map((c) => `<option value="${esc(c.email)}">${esc(c.name)}</option>`).join('')}</datalist>
    <div style="display:flex;flex-direction:column;gap:8px;">
      <div class="t-row" style="gap:8px;align-items:center;">
        <span class="t-muted" style="font-size:0.8rem;min-width:34px;">De :</span>
        <select class="t-select" id="mcFrom" style="flex:1;">
          <option value="">✉️ ${esc(activeAcc ? formatAccountLabel(activeAcc) : 'Compte actif')}</option>
          ${sendableDelegates.map((d) => {
            const val = d.name ? `${d.name} <${d.email}>` : d.email;
            return `<option value="${esc(val)}" ${prefill.fromOverride === val ? 'selected' : ''}>👥 ${esc(val)} (${d.permission === 'send_as' ? 'En tant que' : 'De la part de'})</option>`;
          }).join('')}
        </select>
        <select class="t-select" id="mcPrio" style="width:auto;" title="Importance du message">
          <option value="normal">Priorité : Normale</option>
          <option value="high">🔴 Haute importance</option>
          <option value="low">🔽 Basse importance</option>
        </select>
      </div>
      <input class="t-input" id="mcTo" list="mcCts" value="${esc(prefill.to || '')}" placeholder="À (destinataire1@exemple.fr, destinataire2@…)" />
      <div class="t-grid-2">
        <input class="t-input" id="mcCc" list="mcCts" value="${esc(prefill.cc || '')}" placeholder="Copie (Cc — facultatif)" />
        <input class="t-input" id="mcBcc" list="mcCts" value="${esc(prefill.bcc || '')}" placeholder="Copie cachée (Cci — facultatif)" />
      </div>
      <input class="t-input" id="mcSub" value="${esc(prefill.subject || '')}" placeholder="Objet de votre message" />
      <textarea class="t-textarea" id="mcBody" rows="9" spellcheck="true" placeholder="Écrivez votre message ici…">${esc(initialBody)}</textarea>
      ${wantSig && sigHtml ? `<div style="padding:8px 10px;border-radius:8px;background:#ffffff;color:#0f172a;border:1px dashed var(--t-border);max-height:110px;overflow:auto;"><div style="font-size:0.72rem;color:#64748b;margin-bottom:4px;">✍️ Signature visuelle incluse automatiquement :</div>${sigHtml}</div>` : ''}
      <div class="t-row" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">
        <div class="t-row" style="flex-wrap:wrap;gap:6px;">
          <button type="button" class="t-btn t-btn-sm" id="mcAtt">📎 Joindre des fichiers</button>
          <label style="display:flex;align-items:center;gap:5px;font-size:0.78rem;cursor:pointer;">
            <input type="checkbox" id="mcReceipt" /> 📩 Accusé de réception
          </label>
        </div>
        <span id="mcAttInfo" class="t-muted" style="font-size:0.78rem;"></span>
      </div>
      <div id="mcAttChips" style="display:flex;flex-wrap:wrap;gap:6px;"></div>
      <div class="t-row" style="justify-content:flex-end;"><button type="button" class="t-btn" id="mcCan">Fermer (garde brouillon)</button><button type="button" class="t-btn t-btn-primary" id="mcSend">📤 Envoyer</button></div>
    </div>
  `);
  const renderAttChips = () => {
    const chips = box.querySelector('#mcAttChips');
    if (!chips) return;
    box.querySelector('#mcAttInfo')!.textContent = attPaths.length ? `${attPaths.length} pièce(s) jointe(s)` : '';
    chips.innerHTML = attPaths.map((p, idx) => {
      const name = p.split(/[\\/]/).pop() || p;
      return `<span style="display:inline-flex;align-items:center;gap:6px;padding:3px 8px;border-radius:99px;background:var(--t-surface2,rgba(100,116,139,0.14));font-size:0.75rem;">📎 ${esc(name)} <button type="button" data-rm-att="${idx}" style="border:none;background:transparent;cursor:pointer;color:inherit;font-weight:700;">✕</button></span>`;
    }).join('');
    chips.querySelectorAll<HTMLButtonElement>('[data-rm-att]').forEach((b) => b.addEventListener('click', () => {
      attPaths.splice(Number(b.dataset.rmAtt), 1);
      renderAttChips();
    }));
  };
  renderAttChips();

  const saveDraftNow = async () => {
    if (!box.querySelector('#mcBody')) return;
    const to = (box.querySelector('#mcTo') as HTMLInputElement)?.value.trim() || '';
    const sub = (box.querySelector('#mcSub') as HTMLInputElement)?.value.trim() || '';
    const body = (box.querySelector('#mcBody') as HTMLTextAreaElement)?.value || '';
    if (!to && !sub && !body.trim() && !attPaths.length) return;
    const draft: MailDraft = {
      id: draftId,
      accountId: mailState.activeAccountId,
      to,
      cc: (box.querySelector('#mcCc') as HTMLInputElement)?.value.trim() || '',
      bcc: (box.querySelector('#mcBcc') as HTMLInputElement)?.value.trim() || '',
      fromOverride: (box.querySelector('#mcFrom') as HTMLSelectElement)?.value.trim() || '',
      priority: (box.querySelector('#mcPrio') as HTMLSelectElement)?.value || 'normal',
      requestReadReceipt: Boolean((box.querySelector('#mcReceipt') as HTMLInputElement)?.checked),
      subject: sub,
      body,
      attachmentPaths: [...attPaths],
      updatedAt: new Date().toISOString()
    };
    mailDrafts = [draft, ...mailDrafts.filter((x) => x.id !== draftId)].slice(0, 30);
    await rustApi.storeSet('mail_drafts', mailDrafts);
    const st = box.querySelector('#mcDraftStatus');
    if (st) st.textContent = '• Brouillon enregistré';
  };
  const draftTimer = window.setInterval(saveDraftNow, 2500);
  // Also with Escape or a click outside. The fields are read before the first await.
  onModalClose = () => {
    window.clearInterval(draftTimer);
    void saveDraftNow().catch(() => showToast('Le brouillon n’a pas pu être enregistré.'));
  };
  const stopAndClose = () => {
    closeModal();
    renderMailView();
  };
  box.querySelector('#mcCl')!.addEventListener('click', stopAndClose);
  box.querySelector('#mcCan')!.addEventListener('click', stopAndClose);
  box.querySelector('#mcAtt')!.addEventListener('click', async () => {
    const p = await rustApi.pickFile(undefined, true);
    attPaths.push(...p);
    renderAttChips();
  });
  const sendBtn = box.querySelector('#mcSend') as HTMLButtonElement;
  // Sent: the draft must not be saved again, and another modal may be open by now.
  const closeSent = () => {
    if (!sendBtn.isConnected) return;
    onModalClose = null;
    closeModal();
  };
  sendBtn.addEventListener('click', async () => {
    const field = (id: string) => (box.querySelector(id) as HTMLInputElement).value;
    if (!field('#mcTo').trim()) return showToast('Indiquez au moins un destinataire.');
    // One click, one message: also while the question below is on screen.
    sendBtn.disabled = true;
    if (!attPaths.length && /(pi[eè]ce\s*jointe|ci-?joint|fichier\s*joint|attach(ed|ment))/i.test(`${field('#mcSub')} ${field('#mcBody')}`)) {
      const go = await confirm('Vous mentionnez une pièce jointe mais aucun fichier n’est attaché. Envoyer quand même ?');
      if (!sendBtn.isConnected) return;
      if (!go) { sendBtn.disabled = false; return; }
    }
    const to = field('#mcTo').trim();
    const bodyText = field('#mcBody');
    const subject = field('#mcSub').trim() || '(Sans objet)';    const htmlPayload = wantSig && sigHtml
      ? `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14.5px;line-height:1.6;color:#0f172a;">${esc(bodyText).replace(/\n/g, '<br>')}<br><br>${sigHtml}</div>`
      : '';
    const payload = {
      to,
      cc: (box.querySelector('#mcCc') as HTMLInputElement).value.trim(),
      bcc: (box.querySelector('#mcBcc') as HTMLInputElement).value.trim(),
      fromOverride: (box.querySelector('#mcFrom') as HTMLSelectElement).value.trim(),
      priority: (box.querySelector('#mcPrio') as HTMLSelectElement).value,
      requestReadReceipt: (box.querySelector('#mcReceipt') as HTMLInputElement).checked,
      subject,
      text: wantSig && sig && sigHtml ? `${bodyText}\n\n--\n${sig}` : bodyText,
      html: htmlPayload,
      attachmentPaths: attPaths
    };
    window.clearInterval(draftTimer);
    try {
      await rustApi.mailSend(mailState.activeAccountId, payload);
      mailDrafts = mailDrafts.filter((x) => x.id !== draftId);
      // The message is gone: a failure here must not queue it a second time.
      await rustApi.storeSet('mail_drafts', mailDrafts).catch(() => false);
      closeSent();
      showToast('✅ Votre message a bien été envoyé !');
      refreshMail(false);
    } catch (e) {
      // Never lose a message on SMTP / offline failure: queue in Outbox!
      mailOutbox.unshift({
        id: 'out_' + Date.now(),
        accountId: mailState.activeAccountId,
        ...payload,
        status: 'failed',
        lastError: String(e),
        createdAt: new Date().toISOString()
      });
      await rustApi.storeSet('mail_outbox', mailOutbox);
      mailDrafts = mailDrafts.filter((x) => x.id !== draftId);
      await rustApi.storeSet('mail_drafts', mailDrafts);
      closeSent();
      showToast('📤 Envoi échoué : message sauvegardé dans la Boîte d’envoi pour réessai !');
      renderMailView();
    }
  });
}

// =========================================================================
// 3. CALENDRIER
// =========================================================================
const cal = { year: new Date().getFullYear(), month: new Date().getMonth(), selected: new Date().toISOString().slice(0, 10) };

async function importIcsText(txt: string) {
  let count = 0;
  for (const blk of txt.split('BEGIN:VEVENT').slice(1)) {
    const sum = (blk.match(/SUMMARY:(.*)/) || [])[1]?.trim() || 'Rendez-vous';
    const d = blk.match(/DTSTART[^:]*:(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2}))?/);
    if (d) {
      calendarEvents.push({ id: 'ev_' + Date.now() + Math.random(), title: sum, date: `${d[1]}-${d[2]}-${d[3]}`, time: d[4] ? `${d[4]}:${d[5]}` : '09:00', color: '#2563eb' });
      count++;
    }
  }
  await rustApi.storeSet('calendar', calendarEvents);
  showToast(`${count} rendez-vous importé(s) !`);
}

function renderCalendarView() {
  const v = document.getElementById('view-calendar')!;
  const first = new Date(cal.year, cal.month, 1);
  const off = (first.getDay() + 6) % 7;
  const dim = new Date(cal.year, cal.month + 1, 0).getDate();
  const todayIso = new Date().toISOString().slice(0, 10);
  const cells = Array.from({ length: 42 }, (_, i) => {
    const dn = i - off + 1;
    const dt = new Date(cal.year, cal.month, dn);
    const iso = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
    return { iso, day: dt.getDate(), inM: dn >= 1 && dn <= dim, evs: calendarEvents.filter((e) => e.date === iso) };
  });
  const dayEvs = calendarEvents.filter((e) => e.date === cal.selected);

  v.innerHTML = `
    <div style="display:grid;grid-template-columns:minmax(0,1fr) 310px;gap:16px;">
      <div class="t-card">
        <div class="t-between" style="margin-bottom:12px;">
          <div class="t-row">
            <button type="button" class="t-btn t-btn-sm" id="cPrev">◀</button>
            <strong style="text-transform:capitalize;min-width:165px;text-align:center;">${esc(first.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }))}</strong>
            <button type="button" class="t-btn t-btn-sm" id="cNext">▶</button>
          </div>
          <div class="t-row">
            <button type="button" class="t-btn t-btn-sm" id="cImp">⬆ Importer (.ics)</button>
            <button type="button" class="t-btn t-btn-sm" id="cExp">⬇ Exporter (.ics)</button>
          </div>
        </div>
        <div class="cal-grid">${['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'].map((d) => `<div class="cal-head-cell">${d}</div>`).join('')}</div>
        <div class="cal-grid">${cells.map((c) => `
          <div class="cal-cell ${c.inM ? '' : 'dim'} ${c.iso === todayIso ? 'today' : ''} ${c.iso === cal.selected ? 'selected' : ''}" data-cd="${c.iso}">
            <div style="font-size:0.78rem;font-weight:700;">${c.day}</div>
            ${c.evs.slice(0, 3).map((e) => `<div class="cal-ev-pill" style="background:${esc(e.color)};">${esc(e.time)} ${esc(e.title)}</div>`).join('')}
          </div>`).join('')}</div>
      </div>
      <div class="t-card">
        <h3 style="margin:0 0 10px;">📅 ${esc(cal.selected)}</h3>
        <input class="t-input" id="evT" placeholder="Nouveau rendez-vous…" style="margin-bottom:8px;" />
        <div class="t-row" style="margin-bottom:8px;"><input class="t-input" id="evH" type="time" value="10:00" style="flex:1;" /><select class="t-select" id="evC" style="flex:1;"><option value="#2563eb">Général</option><option value="#059669">Famille / Perso</option><option value="#dc2626">Important</option></select></div>
        <button type="button" class="t-btn t-btn-primary" id="evAdd" style="width:100%;margin-bottom:14px;">+ Ajouter</button>
        ${!dayEvs.length ? '<p class="t-muted">Aucun rendez-vous ce jour.</p>' : dayEvs.map((e) => `<div class="t-between" style="padding:8px 10px;border-left:4px solid ${esc(e.color)};background:var(--t-surface-2);border-radius:8px;margin-bottom:6px;"><strong>${esc(e.time)} ${esc(e.title)}</strong><button type="button" class="t-btn t-btn-sm t-btn-danger" data-dev="${esc(e.id)}">✕</button></div>`).join('')}
      </div>
    </div>
  `;
  v.querySelector('#cPrev')!.addEventListener('click', () => { cal.month--; if (cal.month < 0) { cal.month = 11; cal.year--; } renderCalendarView(); });
  v.querySelector('#cNext')!.addEventListener('click', () => { cal.month++; if (cal.month > 11) { cal.month = 0; cal.year++; } renderCalendarView(); });
  v.querySelectorAll<HTMLElement>('[data-cd]').forEach((el) => el.addEventListener('click', () => { cal.selected = el.dataset.cd || cal.selected; renderCalendarView(); }));
  v.querySelector('#evAdd')!.addEventListener('click', async () => {
    const title = (v.querySelector('#evT') as HTMLInputElement).value.trim();
    if (!title) return;
    calendarEvents.push({ id: 'ev_' + Date.now(), title, date: cal.selected, time: (v.querySelector('#evH') as HTMLInputElement).value, color: (v.querySelector('#evC') as HTMLSelectElement).value });
    await rustApi.storeSet('calendar', calendarEvents);
    renderCalendarView();
  });
  v.querySelectorAll<HTMLButtonElement>('[data-dev]').forEach((b) => b.addEventListener('click', async () => {
    calendarEvents = calendarEvents.filter((e) => e.id !== b.dataset.dev);
    await rustApi.storeSet('calendar', calendarEvents);
    renderCalendarView();
  }));
  v.querySelector('#cImp')!.addEventListener('click', async () => {
    const p = await rustApi.pickFile([{ name: 'Calendrier (.ics)', extensions: ['ics'] }]);
    if (p[0]) { await importIcsText(await rustApi.readTextFile(p[0])); renderCalendarView(); }
  });
  v.querySelector('#cExp')!.addEventListener('click', () => {
    const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', ...calendarEvents.flatMap((e) => ['BEGIN:VEVENT', `DTSTART:${e.date.replace(/-/g, '')}T${e.time.replace(':', '')}00`, `SUMMARY:${e.title}`, 'END:VEVENT']), 'END:VCALENDAR'].join('\r\n');
    desktopDownloadBlob(new Blob([ics], { type: 'text/calendar' }), 'calendrier-toolityy.ics');
  });
}

// =========================================================================
// 4. CONTACTS — UNIVERSAL IMPORT (GOOGLE CSV, MICROSOFT CSV, APPLE/ANDROID VCF!)
// =========================================================================
function decodeQuotedPrintableUtf8(str: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < str.length; i++) {
    if (str[i] === '=' && /^[0-9A-Fa-f]{2}/.test(str.slice(i + 1, i + 3))) {
      bytes.push(parseInt(str.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(str.charCodeAt(i));
    }
  }
  try { return new TextDecoder('utf-8').decode(new Uint8Array(bytes)); } catch { return str; }
}

function parseCsvRows(text: string): string[][] {
  const firstLine = text.split(/\r?\n/)[0] || '';
  const delim = (firstLine.split(';').length > firstLine.split(',').length) ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') inQ = false;
      else cur += ch;
    } else if (ch === '"') {
      inQ = true;
    } else if (ch === delim) {
      row.push(cur.trim()); cur = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cur.trim()); cur = '';
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
    } else {
      cur += ch;
    }
  }
  if (cur.length || row.length) { row.push(cur.trim()); if (row.some((c) => c.length > 0)) rows.push(row); }
  return rows;
}

async function mergeImportedContacts(incoming: Omit<Contact, 'id'>[]): Promise<{ added: number; skipped: number }> {
  let added = 0, skipped = 0;
  for (const item of incoming) {
    if (!item.name && !item.email && !item.phone) continue;
    const dup = contactsList.some((c) =>
      (item.email && c.email && c.email.toLowerCase() === item.email.toLowerCase()) ||
      (!item.email && item.name && c.name.toLowerCase() === item.name.toLowerCase() && c.phone === item.phone)
    );
    if (dup) { skipped++; continue; }
    contactsList.unshift({ id: 'ct_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6), ...item });
    added++;
  }
  await rustApi.storeSet('contacts', contactsList);
  return { added, skipped };
}

async function importContactsFromVcf(txt: string) {
  const unfolded = txt.replace(/\r?\n[ \t]/g, '');
  const list: Omit<Contact, 'id'>[] = [];
  for (const card of unfolded.split('BEGIN:VCARD').slice(1)) {
    const grab = (re: RegExp) => {
      const m = card.match(re);
      if (!m) return '';
      const fullLine = m[0];
      const val = (m[1] || '').trim();
      return /QUOTED-PRINTABLE/i.test(fullLine) ? decodeQuotedPrintableUtf8(val) : val;
    };
    const fn = grab(/^FN[^:]*:(.*)$/im);
    const email = grab(/^EMAIL[^:]*:(.*)$/im);
    const phone = grab(/^TEL[^:]*:(.*)$/im);
    const org = grab(/^ORG[^:]*:(.*)$/im).replace(/;/g, ' ').trim();
    const note = grab(/^NOTE[^:]*:(.*)$/im);
    if (fn || email || phone) list.push({ name: fn || email || 'Contact', email, phone, company: org, notes: note });
  }
  const { added, skipped } = await mergeImportedContacts(list);
  showToast(`✅ ${added} contact(s) importé(s)${skipped ? ` (${skipped} doublon(s) ignoré(s))` : ''} !`);
}

async function importContactsFromCsv(txt: string) {
  txt = txt.replace(/^\ufeff/, '');
  const rows = parseCsvRows(txt);
  if (rows.length < 2) return showToast('Fichier CSV vide ou invalide.');
  const headers = rows[0].map((h) => h.toLowerCase().trim());
  const findCol = (patterns: string[]) => headers.findIndex((h) => patterns.some((p) => h === p || h.includes(p)));

  const iFullName = findCol(['name', 'nom complet', 'display name', 'nom affiché', 'file as']);
  const iFirst = findCol(['first name', 'prénom', 'prenom', 'given name']);
  const iLast = findCol(['last name', 'nom de famille', 'family name', 'nom']);
  const iEmail = findCol(['e-mail 1 - value', 'e-mail address', 'email 1', 'adresse de messagerie', 'adresse e-mail', 'e-mail', 'email', 'courriel']);
  const iPhone = findCol(['phone 1 - value', 'mobile phone', 'tél. mobile', 'téléphone mobile', 'telephone', 'téléphone', 'phone', 'home phone', 'business phone']);
  const iOrg = findCol(['organization name', 'organization 1 - name', 'company', 'société', 'societe', 'entreprise']);
  const iNotes = findCol(['notes', 'remarques']);

  const list: Omit<Contact, 'id'>[] = [];
  for (const r of rows.slice(1)) {
    const first = iFirst >= 0 ? (r[iFirst] || '') : '';
    const last = iLast >= 0 && iLast !== iFirst ? (r[iLast] || '') : '';
    const combined = `${first} ${last}`.trim();
    const full = (iFullName >= 0 && iFullName !== iLast ? r[iFullName] : '') || combined;
    const email = iEmail >= 0 ? (r[iEmail] || '').split(':::')[0].trim() : '';
    const phone = iPhone >= 0 ? (r[iPhone] || '').split(':::')[0].trim() : '';
    const company = iOrg >= 0 ? (r[iOrg] || '') : '';
    const notes = iNotes >= 0 ? (r[iNotes] || '') : '';
    const name = full || email || phone;
    if (name) list.push({ name, email, phone, company, notes });
  }
  const { added, skipped } = await mergeImportedContacts(list);
  showToast(`✅ ${added} contact(s) importé(s)${skipped ? ` (${skipped} doublon(s) ignoré(s))` : ''} !`);
}

function openContactsImportModal() {
  const box = openModal(`
    <div class="t-between" style="margin-bottom:10px;">
      <h3 style="margin:0;">👥 Importer vos contacts (Google, Hotmail, iPhone, Android…)</h3>
      <button type="button" class="t-btn t-btn-sm" id="ciCl">✕</button>
    </div>
    <p class="t-muted" style="margin:0 0 12px;line-height:1.5;">
      Choisissez le fichier exporté depuis votre téléphone ou votre messagerie : Toolityy Suite reconnaît automatiquement tous les formats (<strong>CSV Google</strong>, <strong>CSV Microsoft/Hotmail</strong>, <strong>CSV Yahoo/Thunderbird</strong> et <strong>vCard .vcf iPhone / iCloud / Android</strong>) et évite les doublons.
    </p>
    <div class="t-grid-2" style="margin-bottom:14px;font-size:0.8rem;">
      <div style="padding:10px;border-radius:9px;background:var(--t-surface-2);border:1px solid var(--t-border);">
        <strong>Google Contacts</strong><br>Sur <em>contacts.google.com</em> → <strong>Exporter</strong> → <em>CSV Google</em> ou <em>vCard</em>.
      </div>
      <div style="padding:10px;border-radius:9px;background:var(--t-surface-2);border:1px solid var(--t-border);">
        <strong>Microsoft / Hotmail / Live</strong><br>Dans Contacts → <strong>Gérer les contacts</strong> → <strong>Exporter (.csv)</strong>.
      </div>
      <div style="padding:10px;border-radius:9px;background:var(--t-surface-2);border:1px solid var(--t-border);">
        <strong>iPhone / iCloud (Apple)</strong><br>Sur <em>icloud.com/contacts</em> → tout sélectionner → <strong>Exporter vCard (.vcf)</strong>.
      </div>
      <div style="padding:10px;border-radius:9px;background:var(--t-surface-2);border:1px solid var(--t-border);">
        <strong>Android / Orange / Free</strong><br>Application Contacts → <strong>Paramètres</strong> → <strong>Exporter (.vcf)</strong>.
      </div>
    </div>
    <button type="button" class="t-btn t-btn-primary" id="ciPick" style="width:100%;padding:10px;">📂 Choisir un fichier de contacts (.csv ou .vcf)</button>
  `);
  box.querySelector('#ciCl')!.addEventListener('click', closeModal);
  box.querySelector('#ciPick')!.addEventListener('click', async () => {
    const p = await rustApi.pickFile([{ name: 'Contacts (.csv, .vcf)', extensions: ['csv', 'vcf'] }]);
    if (!p[0]) return;
    const txt = await rustApi.readTextFile(p[0]);
    closeModal();
    if (p[0].toLowerCase().endsWith('.vcf')) await importContactsFromVcf(txt);
    else await importContactsFromCsv(txt);
    renderContactsView('');
  });
}

function renderContactsView(q = '') {
  const v = document.getElementById('view-contacts')!;
  const flt = q ? contactsList.filter((c) => `${c.name} ${c.email} ${c.phone} ${c.company}`.toLowerCase().includes(q.toLowerCase())) : contactsList;
  v.innerHTML = `
    <div class="t-grid-2">
      <div class="t-card">
        <div class="t-between" style="margin-bottom:10px;">
          <h3 style="margin:0;">👤 Ajouter un contact</h3>
          <button type="button" class="t-btn t-btn-primary t-btn-sm" id="ctImpGuide">⬆ Importer (Google, iPhone, CSV…)</button>
        </div>
        <div style="display:flex;flex-direction:column;gap:8px;">
          <input class="t-input" id="ctN" placeholder="Nom et prénom" />
          <input class="t-input" id="ctE" placeholder="Adresse e-mail" />
          <div class="t-row"><input class="t-input" id="ctP" placeholder="Téléphone" style="flex:1;" /><input class="t-input" id="ctC" placeholder="Entreprise / Lien" style="flex:1;" /></div>
          <textarea class="t-textarea" id="ctNotes" rows="2" placeholder="Notes (adresse postale, anniversaire…)"></textarea>
          <div class="t-row">
            <button type="button" class="t-btn t-btn-primary" id="ctAdd">+ Enregistrer</button>
            <button type="button" class="t-btn t-btn-sm" id="ctExpVcf">⬇ Exporter vCard (.vcf)</button>
            <button type="button" class="t-btn t-btn-sm" id="ctExpCsv">⬇ Exporter Excel (.csv)</button>
          </div>
        </div>
      </div>
      <div class="t-card">
        <div class="t-between" style="margin-bottom:10px;"><h3 style="margin:0;">Carnet d’adresses (${contactsList.length})</h3><input class="t-input" id="ctQ" value="${esc(q)}" placeholder="Rechercher…" style="max-width:190px;" /></div>
        <div style="max-height:500px;overflow-y:auto;">
          ${!flt.length ? '<p class="t-muted">Aucun contact trouvé. Cliquez sur « Importer » pour récupérer vos contacts Google, Hotmail, iPhone ou Android.</p>' : flt.map((c) => `
            <div class="t-between" style="padding:9px 11px;background:var(--t-surface-2);border:1px solid var(--t-border);border-radius:9px;margin-bottom:6px;">
              <div><strong>${esc(c.name)}</strong> ${c.company ? `<span class="t-muted">• ${esc(c.company)}</span>` : ''}<div class="t-muted" style="font-size:0.8rem;">${esc(c.email)} ${c.phone ? ' • ' + esc(c.phone) : ''}</div></div>
              <div class="t-row">${c.email ? `<button type="button" class="t-btn t-btn-sm t-btn-primary" data-cm="${esc(c.email)}">✉️ Écrire</button>` : ''}<button type="button" class="t-btn t-btn-sm t-btn-danger" data-cdel="${esc(c.id)}">🗑</button></div>
            </div>
          `).join('')}
        </div>
      </div>
    </div>
  `;
  v.querySelector('#ctImpGuide')!.addEventListener('click', openContactsImportModal);
  v.querySelector('#ctQ')!.addEventListener('input', (e) => renderContactsView((e.target as HTMLInputElement).value));
  v.querySelector('#ctAdd')!.addEventListener('click', async () => {
    const name = (v.querySelector('#ctN') as HTMLInputElement).value.trim();
    if (!name) return showToast('Entrez un nom.');
    contactsList.unshift({
      id: 'ct_' + Date.now(), name,
      email: (v.querySelector('#ctE') as HTMLInputElement).value.trim(),
      phone: (v.querySelector('#ctP') as HTMLInputElement).value.trim(),
      company: (v.querySelector('#ctC') as HTMLInputElement).value.trim(),
      notes: (v.querySelector('#ctNotes') as HTMLTextAreaElement).value.trim()
    });
    await rustApi.storeSet('contacts', contactsList);
    renderContactsView('');
  });
  v.querySelectorAll<HTMLButtonElement>('[data-cm]').forEach((b) => b.addEventListener('click', () => { void switchApp('mail').then(() => openComposeModal({ to: b.dataset.cm })); }));
  v.querySelectorAll<HTMLButtonElement>('[data-cdel]').forEach((b) => b.addEventListener('click', async () => { contactsList = contactsList.filter((x) => x.id !== b.dataset.cdel); await rustApi.storeSet('contacts', contactsList); renderContactsView(q); }));
  v.querySelector('#ctExpVcf')!.addEventListener('click', () => {
    const vcf = contactsList.map((c) => `BEGIN:VCARD\r\nVERSION:3.0\r\nFN:${c.name}\r\nEMAIL:${c.email}\r\nTEL:${c.phone}\r\nORG:${c.company}\r\nEND:VCARD`).join('\r\n');
    desktopDownloadBlob(new Blob([vcf], { type: 'text/vcard' }), 'mes-contacts.vcf');
  });
  v.querySelector('#ctExpCsv')!.addEventListener('click', () => {
    const csv = ['Nom;E-mail;Téléphone;Société;Notes', ...contactsList.map((c) => [c.name, c.email, c.phone, c.company, c.notes].map((x) => `"${String(x ?? '').replace(/"/g, '""')}"`).join(';'))].join('\r\n');
    desktopDownloadBlob(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }), 'mes-contacts.csv');
  });
}

// =========================================================================
// 5. NOTES & TÂCHES
// =========================================================================
let activeNoteId = '';
function renderNotesTasksView() {
  const v = document.getElementById('view-notes')!;
  if (!notesList.length) notesList.push({ id: 'n1', title: 'Ma première note', body: 'Écrivez vos idées, recettes, listes de courses ou rappels ici : tout s’enregistre automatiquement.', updatedAt: new Date().toISOString() });
  if (!activeNoteId || !notesList.some((n) => n.id === activeNoteId)) activeNoteId = notesList[0].id;
  const cur = notesList.find((n) => n.id === activeNoteId)!;
  const done = tasksList.filter((t) => t.done).length;
  const pct = tasksList.length ? Math.round((done / tasksList.length) * 100) : 0;

  v.innerHTML = `
    <div class="t-grid-2">
      <div class="t-card">
        <div class="t-between" style="margin-bottom:10px;"><h3 style="margin:0;">🗒️ Mes notes (${notesList.length})</h3><button type="button" class="t-btn t-btn-primary t-btn-sm" id="nNew">+ Nouvelle note</button></div>
        <div style="display:grid;grid-template-columns:165px minmax(0,1fr);gap:10px;">
          <div style="display:flex;flex-direction:column;gap:5px;">${notesList.map((n) => `<button type="button" class="mail-folder-btn ${n.id === activeNoteId ? 'active' : ''}" data-nid="${esc(n.id)}" style="border:1px solid var(--t-border);">${esc(n.title || 'Sans titre')}</button>`).join('')}</div>
          <div style="display:flex;flex-direction:column;gap:8px;">
            <div class="t-row"><input class="t-input" id="nTitle" value="${esc(cur.title)}" style="flex:1;font-weight:700;" /><button type="button" class="t-btn t-btn-sm t-btn-danger" id="nDel">🗑</button></div>
            <textarea class="t-textarea" id="nBody" rows="16">${esc(cur.body)}</textarea>
          </div>
        </div>
      </div>
      <div class="t-card">
        <div class="t-between" style="margin-bottom:8px;"><h3 style="margin:0;">✅ Choses à faire (${done}/${tasksList.length})</h3><span class="t-muted">${pct} %</span></div>
        <div class="t-bar" style="margin-bottom:10px;"><div style="width:${pct}%;"></div></div>
        <div class="t-row" style="margin-bottom:10px;"><input class="t-input" id="tkT" placeholder="Ajouter une tâche…" style="flex:1;" /><button type="button" class="t-btn t-btn-primary" id="tkA">+</button></div>
        ${tasksList.map((t) => `<div class="t-between" style="padding:8px 10px;border-radius:8px;background:var(--t-surface-2);border:1px solid var(--t-border);margin-bottom:6px;"><label style="display:flex;gap:8px;align-items:center;flex:1;"><input type="checkbox" data-tkt="${esc(t.id)}" ${t.done ? 'checked' : ''} /><span style="${t.done ? 'text-decoration:line-through;opacity:0.6;' : ''}">${esc(t.title)}</span></label><button type="button" class="t-btn t-btn-sm t-btn-danger" data-tkd="${esc(t.id)}">✕</button></div>`).join('')}
      </div>
    </div>
  `;
  v.querySelectorAll<HTMLButtonElement>('[data-nid]').forEach((b) => b.addEventListener('click', () => { activeNoteId = b.dataset.nid || ''; renderNotesTasksView(); }));
  v.querySelector('#nNew')!.addEventListener('click', async () => { const n = { id: 'n_' + Date.now(), title: 'Nouvelle note', body: '', updatedAt: new Date().toISOString() }; notesList.unshift(n); activeNoteId = n.id; await rustApi.storeSet('notes', notesList); renderNotesTasksView(); });
  const saveN = async () => { cur.title = (v.querySelector('#nTitle') as HTMLInputElement).value; cur.body = (v.querySelector('#nBody') as HTMLTextAreaElement).value; await rustApi.storeSet('notes', notesList); };
  v.querySelector('#nTitle')!.addEventListener('input', saveN);
  v.querySelector('#nBody')!.addEventListener('input', saveN);
  v.querySelector('#nDel')!.addEventListener('click', async () => { notesList = notesList.filter((n) => n.id !== activeNoteId); activeNoteId = notesList[0]?.id || ''; await rustApi.storeSet('notes', notesList); renderNotesTasksView(); });
  v.querySelector('#tkA')!.addEventListener('click', async () => { const title = (v.querySelector('#tkT') as HTMLInputElement).value.trim(); if (!title) return; tasksList.unshift({ id: 'tk_' + Date.now(), title, prio: 'med', due: '', done: false }); await rustApi.storeSet('tasks', tasksList); renderNotesTasksView(); });
  v.querySelectorAll<HTMLInputElement>('[data-tkt]').forEach((c) => c.addEventListener('change', async () => { const t = tasksList.find((x) => x.id === c.dataset.tkt); if (t) t.done = c.checked; await rustApi.storeSet('tasks', tasksList); renderNotesTasksView(); }));
  v.querySelectorAll<HTMLButtonElement>('[data-tkd]').forEach((b) => b.addEventListener('click', async () => { tasksList = tasksList.filter((x) => x.id !== b.dataset.tkd); await rustApi.storeSet('tasks', tasksList); renderNotesTasksView(); }));
}

// =========================================================================
// 6. PARAMÈTRES (SIMPLE, ZÉRO APPDATA, ZÉRO JARGON, MAJ AUTO & POLICES LIBRES)
// =========================================================================
async function renderSettingsView() {
  const v = document.getElementById('view-settings')!;
  const [info, exts, fontCat] = await Promise.all([
    rustApi.getSystemInfo(),
    rustApi.getSupportedExtensions(),
    rustApi.fontsListCatalog()
  ]);
  const cachedFonts = fontCat.filter((f) => f.cached).length;
  const groups = [
    { title: '📕 Documents PDF', items: exts.filter((e) => e.cat === 'pdf') },
    { title: '📝 Textes & Word', items: exts.filter((e) => e.cat === 'docs') },
    { title: '📊 Tableurs Excel', items: exts.filter((e) => e.cat === 'sheets') },
    { title: '📽️ Diaporamas', items: exts.filter((e) => e.cat === 'slides') },
    { title: '🖼️ Photos & Images', items: exts.filter((e) => e.cat === 'image') },
    { title: '🎬 Vidéos & Musique', items: exts.filter((e) => e.cat === 'media') }
  ];

  const isWin = info.platform === 'windows';
  const osChoiceBtn = isWin ? '🪟 Choisir dans Windows' : '⚙️ Choisir sur ce système';
  const osTitleIcon = isWin ? '🪟' : '⚙️';
  const osFormatsReady = isWin ? 'Formats prêts dans Windows !' : 'Formats prêts sur ce système !';
  const osSettingsOpened = isWin ? 'Paramètres Windows ouverts.' : 'Paramètres système ouverts.';

  v.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:16px;max-width:980px;">
      <!-- DEFAULT APPS -->
      <div class="t-card" style="border:2px solid var(--t-accent);">
        <div class="t-between" style="margin-bottom:10px;">
          <div>
            <h3 style="margin:0 0 4px;">${osTitleIcon} Ouvrir automatiquement vos fichiers avec Toolityy Suite</h3>
            <p class="t-muted" style="margin:0;">Définissez Toolityy Suite comme lecteur par défaut pour vos PDF, documents, photos, vidéos et musiques.</p>
          </div>
          <div class="t-row">
            <button type="button" class="t-btn" id="sReg">⚡ Préparer les formats</button>
            <button type="button" class="t-btn t-btn-primary" id="sWinDef">${osChoiceBtn}</button>
          </div>
        </div>
        <div class="t-grid-3">${groups.map((g) => `<div style="padding:10px;border-radius:9px;background:var(--t-surface-2);border:1px solid var(--t-border);"><strong style="font-size:0.83rem;display:block;margin-bottom:5px;">${g.title}</strong><div class="t-row" style="gap:4px;">${g.items.map((x) => `<span style="font-size:0.74rem;padding:2px 6px;border-radius:6px;background:var(--t-surface);border:1px solid var(--t-border);">${esc(x.ext)}</span>`).join('')}</div></div>`).join('')}</div>
        <div id="sDefMsg" class="t-muted" style="margin-top:8px;"></div>
      </div>

      <div class="t-grid-2">
        <!-- AUTOMATIC UPDATES -->
        <div class="t-card">
          <h3 style="margin:0 0 8px;">🔄 Mises à jour automatiques</h3>
          <p class="t-muted" style="margin:0 0 10px;">Version installée : <strong>Toolityy Suite ${esc(info.version)}</strong></p>
          <label style="display:flex;gap:8px;align-items:center;margin-bottom:10px;font-size:0.86rem;">
            <input type="checkbox" id="sAutoUpd" ${appSettings.autoCheckUpdates !== false ? 'checked' : ''} /> Télécharger et installer les nouvelles versions tout seul
          </label>
          <div class="t-row">
            <button type="button" class="t-btn t-btn-primary" id="sCheckUpd">🔄 Vérifier les mises à jour</button>
            ${updateInfo?.updateAvailable ? `<button type="button" class="t-btn" id="sInstUpd">⬇ Installer v${esc(updateInfo.latestVersion)}</button>` : ''}
          </div>
          <div id="sUpdMsg" class="t-muted" style="margin-top:8px;">${updateInfo ? (updateInfo.updateAvailable ? `✨ Version ${esc(updateInfo.latestVersion)} disponible !` : '✓ Votre logiciel est à jour.') : ''}</div>
        </div>

        <!-- FREE FONTS PACK -->
        <div class="t-card">
          <h3 style="margin:0 0 8px;">🔤 Polices d’écriture libres (${cachedFonts} / ${fontCat.length} prêtes hors-ligne)</h3>
          <p class="t-muted" style="margin:0 0 10px;">Les polices manquantes dans vos documents sont téléchargées automatiquement si elles sont disponibles gratuitement.</p>
          <label style="display:flex;gap:8px;align-items:center;margin-bottom:10px;font-size:0.86rem;">
            <input type="checkbox" id="sAutoFont" ${appSettings.autoDownloadFonts !== false ? 'checked' : ''} /> Télécharger automatiquement les polices d’un document ouvert
          </label>
          <button type="button" class="t-btn t-btn-primary" id="sDlAllFonts">⬇ Télécharger les ${fontCat.length} polices libres (hors-ligne)</button>
          <div id="sFontMsg" class="t-muted" style="margin-top:8px;"></div>
        </div>
      </div>

      <div class="t-grid-2">
        <!-- VISUAL COMFORT & LANGUAGE -->
        <div class="t-card">
          <h3 style="margin:0 0 10px;">👁 Confort visuel, Langue &amp; Apparence</h3>
          <div style="display:flex;flex-direction:column;gap:10px;">
            <div>
              <label class="t-label">🌍 ${esc(getUiStrings().langLabel)}</label>
              <select class="t-select" id="sLangSel">
                ${SUITE_LANGS.map((l) => `<option value="${l.code}" ${(appSettings.lang || 'fr') === l.code ? 'selected' : ''}>${esc(l.label)}</option>`).join('')}
              </select>
            </div>
            <div>
              <label class="t-label">Taille du texte du logiciel</label>
              <select class="t-select" id="sTextSz">
                <option value="normal" ${(appSettings.textSize || 'normal') === 'normal' ? 'selected' : ''}>Normale</option>
                <option value="large" ${appSettings.textSize === 'large' ? 'selected' : ''}>Grande (confort des yeux)</option>
                <option value="xlarge" ${appSettings.textSize === 'xlarge' ? 'selected' : ''}>Très grande</option>
              </select>
            </div>
            <div>
              <label class="t-label">🎨 Thème visuel de la suite</label>
              <div class="t-row" style="gap:8px;flex-wrap:wrap;">
                <button type="button" class="t-btn ${getActiveTheme() === 'light' ? 't-btn-primary' : ''}" id="sThmLight">☀️ Clair</button>
                <button type="button" class="t-btn ${getActiveTheme() === 'dark' ? 't-btn-primary' : ''}" id="sThmDark">🌙 Sombre</button>
                <button type="button" class="t-btn ${getActiveTheme() === 'girly' ? 't-btn-primary' : ''}" id="sThmGirly">💖 Ultra Girly</button>
                <button type="button" class="t-btn" id="sWeb">🌐 Site toolityy.com</button>
              </div>
            </div>
          </div>
        </div>

        <!-- BACKUP & RESTORE (ZERO APPDATA JARGON!) -->
        <div class="t-card">
          <h3 style="margin:0 0 8px;">💾 Sauvegarder mes données</h3>
          <p class="t-muted" style="margin:0 0 12px;line-height:1.5;">Enregistrez une copie de vos contacts, rendez-vous, notes, tâches et réglages sur une clé USB ou un disque externe, et restaurez-la en un clic sur un nouvel ordinateur.</p>
          <div class="t-row">
            <button type="button" class="t-btn t-btn-primary" id="sBkpExp">⬇ Faire une sauvegarde</button>
            <button type="button" class="t-btn" id="sBkpImp">⬆ Restaurer une sauvegarde</button>
          </div>
        </div>
      </div>

      <!-- À PROPOS & LICENCES OPEN SOURCE -->
      <div class="t-card">
        <h3 style="margin:0 0 8px;">ℹ️ À propos de Toolityy Suite</h3>
        <p class="t-muted" style="margin:0 0 8px;line-height:1.55;">
          <strong>Toolityy Suite v${esc(info.version)}</strong> — Suite bureautique, messagerie, photo, vidéo et outils système 100 % locaux et gratuits.
        </p>
        <p class="t-muted" style="margin:0;font-size:0.8rem;line-height:1.55;">
          <strong>Composants &amp; inspirations Open Source :</strong> Tauri (MIT / Apache-2.0), GIMP — GNU Image Manipulation Program (traitement photo, calques, masques, courbes, niveaux, convolutions), FFmpeg (LGPL / GPL), pdf-lib &amp; PDF.js, DOMPurify, JSZip, Tesseract.js, Microsoft PowerToys (MIT, outils Windows).
        </p>
        <details id="sLic" style="margin-top:8px;"><summary style="cursor:pointer;">Lire les licences</summary><pre style="max-height:320px;overflow:auto;white-space:pre-wrap;font-size:0.72rem;user-select:text;">Chargement…</pre></details>
      </div>
    </div>
  `;

  v.querySelector('#sLic')!.addEventListener('toggle', async (e) => {
    const files = ['/THIRD-PARTY-POWERTOYS.txt', '/THIRD-PARTY-RUST.txt'];
    const texts = await Promise.all(files.map((f) => fetch(f).then((r) => (r.ok ? r.text() : '')).catch(() => '')));
    (e.target as HTMLElement).querySelector('pre')!.textContent = texts.filter(Boolean).join('\n\n') || 'Licences introuvables.';
  }, { once: true });
  v.querySelector('#sReg')!.addEventListener('click', async () => {
    const r = await rustApi.registerDefaultApps();
    v.querySelector('#sDefMsg')!.textContent = r.ok ? `✅ ${r.registeredCount} ${osFormatsReady.replace(/^Formats /, 'formats ')}` : 'Impossible d’enregistrer les formats.';
    showToast(osFormatsReady);
  });
  v.querySelector('#sWinDef')!.addEventListener('click', async () => { await rustApi.openDefaultAppsSettings(); showToast(osSettingsOpened); });
  v.querySelector('#sAutoUpd')!.addEventListener('change', async (e) => { appSettings.autoCheckUpdates = (e.target as HTMLInputElement).checked; await rustApi.storeSet('settings', appSettings); if (appSettings.autoCheckUpdates) autoUpdate(); else { updateReady = false; await rustApi.updaterCancel().catch(() => {}); } });
  v.querySelector('#sAutoFont')!.addEventListener('change', async (e) => { appSettings.autoDownloadFonts = (e.target as HTMLInputElement).checked; await rustApi.storeSet('settings', appSettings); });
  v.querySelector('#sCheckUpd')!.addEventListener('click', async () => {
    const msgEl = v.querySelector('#sUpdMsg')!;
    msgEl.textContent = '⏳ Vérification sur toolityy.com…';
    updateInfo = await rustApi.updaterCheck();
    if (!updateInfo.online) {
      msgEl.textContent = 'Serveur injoignable (vérifiez votre connexion Internet).';
    } else if (updateInfo.updateAvailable) {
      msgEl.textContent = `✨ Version ${updateInfo.latestVersion} disponible !`;
      showUpdatePopup(updateInfo);
    } else {
      msgEl.textContent = `✓ Vous avez déjà la dernière version (v${updateInfo.currentVersion}).`;
    }
  });
  v.querySelector('#sInstUpd')?.addEventListener('click', () => updateInfo && triggerUpdateInstall(updateInfo.downloadUrl));
  v.querySelector('#sDlAllFonts')!.addEventListener('click', async () => {
    const msg = v.querySelector('#sFontMsg')!;
    let doneCount = 0;
    for (const f of fontCat) {
      msg.textContent = `⏳ Téléchargement des polices libres (${doneCount + 1}/${fontCat.length}) : ${f.name}…`;
      await ensureDocumentFonts([f.name]);
      doneCount++;
    }
    msg.textContent = `✅ Toutes les ${fontCat.length} polices libres sont installées hors-ligne !`;
    showToast('Pack complet des polices libres téléchargé !');
    renderSettingsView();
  });
  v.querySelector('#sLangSel')!.addEventListener('change', async (e) => {
    const lang = (e.target as HTMLSelectElement).value;
    appSettings.lang = lang;
    appSettings.langChosen = true;
    const s = applySuiteLanguage(lang);
    await rustApi.storeSet('settings', appSettings);
    showToast(s.langApplied);
    renderSettingsView();
  });
  v.querySelector('#sTextSz')!.addEventListener('change', async (e) => {
    appSettings.textSize = (e.target as HTMLSelectElement).value as any;
    applyAppearance();
    await rustApi.storeSet('settings', appSettings);
  });
  v.querySelector('#sThmLight')!.addEventListener('click', () => applyThemeSelection('light'));
  v.querySelector('#sThmDark')!.addEventListener('click', () => applyThemeSelection('dark'));
  v.querySelector('#sThmGirly')!.addEventListener('click', () => applyThemeSelection('girly'));
  v.querySelector('#sWeb')!.addEventListener('click', () => rustApi.openExternal('https://toolityy.com'));
  v.querySelector('#sBkpExp')!.addEventListener('click', async () => {
    const p = await rustApi.saveFilePath(`Sauvegarde-Toolityy-${new Date().toISOString().slice(0, 10)}.json`, [{ name: 'Sauvegarde Toolityy', extensions: ['json'] }]);
    if (p) { await rustApi.exportBackup(p); showToast('Sauvegarde enregistrée !'); }
  });
  v.querySelector('#sBkpImp')!.addEventListener('click', async () => {
    const p = await rustApi.pickFile([{ name: 'Sauvegarde Toolityy', extensions: ['json'] }]);
    if (p[0]) { await rustApi.importBackup(p[0]); showToast('Sauvegarde restaurée !'); }
  });
}

// =========================================================================
// BOOTSTRAP
// =========================================================================
(async () => {
  try {
    const [calD, ctD, ntD, tkD, stD, mpD, drD, obD] = await Promise.all([
      rustApi.storeGet<CalEvent[]>('calendar', []).catch(() => []),
      rustApi.storeGet<Contact[]>('contacts', []).catch(() => []),
      rustApi.storeGet<NoteItem[]>('notes', []).catch(() => []),
      rustApi.storeGet<TaskItem[]>('tasks', []).catch(() => []),
      rustApi.storeGet<AppSettings>('settings', { dark: false, textSize: 'normal', autoCheckUpdates: true, autoDownloadFonts: true }).catch(() => ({ dark: false, textSize: 'normal', autoCheckUpdates: true, autoDownloadFonts: true } as AppSettings)),
      rustApi.storeGet<MailPrefs>('mail_prefs', mailPrefs).catch(() => mailPrefs),
      rustApi.storeGet<MailDraft[]>('mail_drafts', []).catch(() => []),
      rustApi.storeGet<MailOutboxItem[]>('mail_outbox', []).catch(() => [])
    ]);
    calendarEvents = Array.isArray(calD) ? calD : [];
    contactsList = Array.isArray(ctD) ? ctD : [];
    notesList = Array.isArray(ntD) ? ntD : [];
    tasksList = Array.isArray(tkD) ? tkD : [];
    appSettings = { dark: false, textSize: 'normal', autoCheckUpdates: true, autoDownloadFonts: true, lang: 'fr', ...(stD || {}) };
    mailPrefs = { ...mailPrefs, ...(mpD || {}) };
    if (!mailPrefs.imageBlockDefaultApplied) {
      // Older versions saved "false" as a default nobody had chosen.
      mailPrefs.blockRemoteImages = true;
      mailPrefs.imageBlockDefaultApplied = true;
    }
    mailDrafts = Array.isArray(drD) ? drD : [];
    mailOutbox = Array.isArray(obD) ? obD : [];
  } catch (err) {
    console.warn('Bootstrap store load fallback:', err);
  }
  installTranslatedContextMenu();
  applySuiteLanguage(appSettings.lang || 'fr');
  applyAppearance();

  preloadCachedFonts();
  refreshMail(true).catch(() => {});

  // Support detached / multi-window launch via Tauri initialization_script or URL params
  const launch = (window as any).__T365_LAUNCH__ as { app?: string; media?: string; t?: number } | undefined;
  const params = new URLSearchParams(window.location.search);
  const startApp = launch?.app || params.get('app');
  const startMedia = launch?.media || params.get('media');
  const startT = Number(launch?.t ?? params.get('t') ?? 0);
  if (startApp && APP_TITLES[startApp]) {
    await switchApp(startApp);
    if (startMedia) {
      if (startApp === 'media') await (mediaCtrl as MediaPlayerController | null)?.openMediaPath(startMedia, true, startT);
      else if (startApp === 'music') await (musicCtrl as MusicPlayerController | null)?.openAudioPath(startMedia);
    }
  } else {
    switchApp('home');
  }

  // First-run language chooser (only on primary window, works for both .msi and .exe installs)
  if (!appSettings.langChosen && !launch?.app) {
    const box = openModal(`
      <div style="text-align:center;margin-bottom:14px;">
        <div style="font-size:2.4rem;margin-bottom:6px;">🌍</div>
        <h3 style="margin:0 0 6px;">Choisissez votre langue / Choose your language</h3>
        <p class="t-muted" style="margin:0;">Vous pourrez la changer à tout moment dans <strong>Paramètres</strong>.</p>
      </div>
      <div style="display:flex;flex-direction:column;gap:12px;">
        <select class="t-select" id="firstLangSel" style="font-size:1rem;padding:10px;">
          ${SUITE_LANGS.map((l) => `<option value="${l.code}" ${(appSettings.lang || 'fr') === l.code ? 'selected' : ''}>${esc(l.label)}</option>`).join('')}
        </select>
        <button type="button" class="t-btn t-btn-primary" id="firstLangOk" style="width:100%;padding:11px;font-size:0.96rem;">✓ Continuer / Continue</button>
      </div>
    `);
    box.querySelector('#firstLangSel')!.addEventListener('change', (e) => {
      applySuiteLanguage((e.target as HTMLSelectElement).value);
    });
    box.querySelector('#firstLangOk')!.addEventListener('click', async () => {
      const chosen = (box.querySelector('#firstLangSel') as HTMLSelectElement).value;
      appSettings.lang = chosen;
      appSettings.langChosen = true;
      applySuiteLanguage(chosen);
      closeModal();
      await rustApi.storeSet('settings', appSettings).catch(() => false);
    });
  }

  // If opened by double-clicking a file in Windows Explorer, open it right away!
  const startupFile = await rustApi.takeStartupFile().catch(() => null);
  if (startupFile) await routeOpenedFile(startupFile);

  // Automatic updates, at startup then every 4 hours, against https://toolityy.com/updates/toolityy-suite.json
  if (!launch?.app) { // the main window only
    const tick = () => { if (appSettings.autoCheckUpdates !== false) autoUpdate(); };
    setTimeout(tick, 2500);
    setInterval(tick, 4 * 3600 * 1000);
  }

  // =========================================================================
  // OMNISCIENT COMMAND PALETTE (CTRL+K), FOCUS TIMER (25 MIN) & UNIVERSAL DROP
  // =========================================================================
  let focusRunning = false;
  let focusSec = 25 * 60;
  let focusTimerId: number | null = null;
  const focusBtn = document.getElementById('topFocusBtn');

  function updateFocusBtnUi() {
    if (!focusBtn) return;
    const mm = String(Math.floor(focusSec / 60)).padStart(2, '0');
    const ss = String(focusSec % 60).padStart(2, '0');
    focusBtn.classList.toggle('is-active', focusRunning);
    const clockSvg = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/></svg>';
    const txt = focusRunning ? `${mm}:${ss}` : (focusSec < 25 * 60 ? `${mm}:${ss} (pause)` : 'Focus');
    focusBtn.innerHTML = `${clockSvg}<span class="t-lbl">${txt}</span>`;
  }

  function playFocusChime() {
    try {
      const AC = (window as any).AudioContext || (window as any).webkitAudioContext;
      if (!AC) return;
      const ac = new AC();
      [523.25, 659.25, 783.99].forEach((freq, i) => {
        const osc = ac.createOscillator();
        const gain = ac.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.001, ac.currentTime + i * 0.14);
        gain.gain.exponentialRampToValueAtTime(0.14, ac.currentTime + i * 0.14 + 0.04);
        gain.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + i * 0.14 + 0.45);
        osc.connect(gain);
        gain.connect(ac.destination);
        osc.start(ac.currentTime + i * 0.14);
        osc.stop(ac.currentTime + i * 0.14 + 0.5);
      });
    } catch {}
  }

  function toggleFocusTimer() {
    if (focusRunning) {
      focusRunning = false;
      if (focusTimerId) { window.clearInterval(focusTimerId); focusTimerId = null; }
      updateFocusBtnUi();
      showToast('⏱ Session Focus mise en pause.');
      return;
    }
    if (focusSec <= 0) focusSec = 25 * 60;
    focusRunning = true;
    updateFocusBtnUi();
    showToast('⏱ Session Focus 25 min lancée !');
    focusTimerId = window.setInterval(() => {
      if (!focusRunning) return;
      focusSec--;
      if (focusSec <= 0) {
        focusRunning = false;
        if (focusTimerId) { window.clearInterval(focusTimerId); focusTimerId = null; }
        focusSec = 25 * 60;
        playFocusChime();
        showToast('🎉 Session Focus terminée ! Accordez-vous 5 min de pause.');
      }
      updateFocusBtnUi();
    }, 1000);
  }
  focusBtn?.addEventListener('click', toggleFocusTimer);
  focusBtn?.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    focusRunning = false;
    if (focusTimerId) { window.clearInterval(focusTimerId); focusTimerId = null; }
    focusSec = 25 * 60;
    updateFocusBtnUi();
    showToast('⏱ Minuteur Focus réinitialisé à 25:00.');
  });

  async function openCommandPalette() {
    const recents = await rustApi.getRecents().catch(() => []);
    interface CmdItem { label: string; cat: string; keywords: string; run: () => void; }
    const cmds: CmdItem[] = [
      ...Object.entries(APP_TITLES).map(([id, title]) => ({
        label: title,
        cat: 'Application',
        keywords: `${id} ${title}`,
        run: () => switchApp(id)
      })),
      { label: 'Nettoyeur PC (fichiers inutiles, démarrage, programmes)', cat: 'Boîte à outils', keywords: 'nettoyer ccleaner temporaires cache cookies registre desinstaller demarrage', run: () => { void switchApp('toolbox').then(() => toolboxCtrl?.openTab('clean')); } },
      { label: 'Récupérer des fichiers supprimés', cat: 'Boîte à outils', keywords: 'recuperation fichier supprime perdu corbeille restaurer', run: () => { void switchApp('toolbox').then(() => toolboxCtrl?.openTab('recover')); } },
      { label: 'Copier tout le système (image Windows)', cat: 'Boîte à outils', keywords: 'image systeme sauvegarde backup clone windows reinstaller', run: () => { void switchApp('toolbox').then(() => toolboxCtrl?.openTab('sysimage')); } },
      ...WIN_TOOL_GROUPS.flatMap((g) => g.tools).map((t) => ({ label: t.name, cat: 'Outils Windows', keywords: `${t.id} ${t.desc}`, run: () => { void switchApp('wintools').then(() => winToolsCtrl?.open(t.id)); } })),
    { label: 'Radar d’Espace Disque', cat: 'Boîte à outils', keywords: 'disque espace gros fichiers stockage radar', run: () => { void switchApp('toolbox').then(() => toolboxCtrl?.openTab('disk')); } },
      { label: 'Broyeur Cryptographique 3 Passes', cat: 'Boîte à outils', keywords: 'broyer effacer detruire secret shredder', run: () => { void switchApp('toolbox').then(() => toolboxCtrl?.openTab('shred')); } },
      { label: 'Coffre de Mots de Passe (Windows Hello)', cat: 'Boîte à outils', keywords: 'mdp coffre password vault hello pin', run: () => { void switchApp('toolbox').then(() => toolboxCtrl?.openTab('vault')); } },
      { label: 'Nettoyeur EXIF / GPS & Photo d’Identité', cat: 'Boîte à outils', keywords: 'exif gps identite passeport 300 dpi', run: () => { void switchApp('toolbox').then(() => toolboxCtrl?.openTab('exif')); } },
      { label: 'Générateur de QR Code Libre (Lien, Wi-Fi, Contact)', cat: 'Boîte à outils', keywords: 'qr code qrcode wifi lien vcard svg png', run: () => { void switchApp('toolbox').then(() => toolboxCtrl?.openTab('qrcode')); } },
      { label: 'Nouveau message e-mail', cat: 'Action', keywords: 'ecrire mail email composer', run: () => { void switchApp('mail').then(() => openComposeModal()); } },
      { label: 'Bibliothèque de Modèles (CV, Lettres, Factures & SoutienCitoyen)', cat: 'Action', keywords: 'cv modele lettre soutiencitoyen gratuit facture devis attestation', run: () => { void switchApp('docs').then(() => (window as any).t365OpenDocTemplates?.()); } },
      { label: 'Changer de thème (Clair / Sombre / Ultra Girly)', cat: 'Action', keywords: 'theme dark light clair sombre girly rose', run: () => document.getElementById('topThemeBtn')?.click() },
      { label: 'Activer le thème Ultra Girly 💖', cat: 'Action', keywords: 'girly rose pink kawaii coeur pastel glamour', run: () => applyThemeSelection('girly') },
      { label: 'Studio Vidéo Pro 4K (LUTs, VFX, Karaoké, Flou)', cat: 'Action', keywords: 'video 4k montage create lut vfx chroma key sous-titres karaoke flou', run: () => switchApp('videoeditor') },
      { label: '🎹 Toolityy DAW — Beatmaker, Synthé & Enregistreur Vocal', cat: 'Action', keywords: 'daw musique beatmaker sequenceur rec micro voix guitare synth wav', run: () => {
        openModal(`<div style="display:flex;flex-direction:column;gap:8px;width:min(1180px,92vw);height:82vh;">
          <div class="t-between"><strong>🎹 Toolityy DAW — Beatmaker &amp; Studio Vocal (100 % Local)</strong><button type="button" class="t-btn t-btn-sm" id="dawModalCl">Fermer (Échap)</button></div>
          <iframe src="./modules/daw.html" allow="microphone" style="flex:1;width:100%;border:1px solid var(--t-border);border-radius:10px;background:#090b10;"></iframe>
        </div>`).querySelector('#dawModalCl')?.addEventListener('click', closeModal);
      } },
      { label: 'Catalogue Photo & Retouche en bloc (Lightroom)', cat: 'Action', keywords: 'photo lightroom catalogue retouche lot raw export webp jpeg', run: () => switchApp('photos') },
      { label: 'Vérifier les mises à jour Toolityy Suite', cat: 'Action', keywords: 'update mise a jour version nouvelle telecharger', run: () => { switchApp('settings'); window.setTimeout(() => document.getElementById('sCheckUpd')?.click(), 60); } },
      { label: 'Démarrer / Pause Minuteur Focus (25 min)', cat: 'Action', keywords: 'focus pomodoro timer chrono', run: () => toggleFocusTimer() },
      ...recents.slice(0, 8).map((r) => ({
        label: r.name,
        cat: 'Fichier récent',
        keywords: `${r.name} ${r.path}`,
        run: async () => { await routeOpenedFile(await rustApi.readFileDirect(r.path)).catch(() => showToast('Fichier introuvable.')); }
      })),
      ...contactsList.slice(0, 12).map((c) => ({
        label: `${c.name}${c.email ? ` (${c.email})` : ''}`,
        cat: 'Contact',
        keywords: `${c.name} ${c.email} ${c.phone}`,
        run: () => { if (c.email) { void switchApp('mail').then(() => openComposeModal({ to: c.email })); } else { switchApp('contacts'); } }
      })),
      ...notesList.slice(0, 10).map((n) => ({
        label: n.title || 'Note sans titre',
        cat: 'Note',
        keywords: `${n.title} ${n.body}`,
        run: () => { activeNoteId = n.id; switchApp('notes'); }
      }))
    ];

    const box = openModal(`
      <div>
        <div class="t-between" style="margin-bottom:8px;">
          <strong style="font-size:0.95rem;">⚡ Recherche rapide &amp; Commandes (Ctrl+K)</strong>
          <button type="button" class="t-btn t-btn-sm" id="cmdCl">Echap</button>
        </div>
        <input class="t-input" id="cmdInp" placeholder="Tapez une appli, un outil, un fichier récent, un contact ou une action…" />
        <div class="t365-cmd-list" id="cmdList"></div>
      </div>
    `);

    const inp = box.querySelector('#cmdInp') as HTMLInputElement;
    const listEl = box.querySelector('#cmdList') as HTMLElement;
    let selIdx = 0;
    let shown: CmdItem[] = [];

    const renderList = () => {
      const q = inp.value.trim().toLowerCase();
      shown = (q ? cmds.filter((c) => `${c.label} ${c.cat} ${c.keywords}`.toLowerCase().includes(q)) : cmds).slice(0, 14);
      if (selIdx >= shown.length) selIdx = 0;
      if (!shown.length) {
        listEl.innerHTML = '<div class="t-muted" style="padding:18px;text-align:center;">Aucun résultat pour cette recherche.</div>';
        return;
      }
      listEl.innerHTML = shown.map((c, idx) => `
        <button type="button" class="t365-cmd-item ${idx === selIdx ? 'selected' : ''}" data-cmd-idx="${idx}">
          <span style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(c.label)}</span>
          <span class="t365-cmd-cat">${esc(c.cat)}</span>
        </button>
      `).join('');
      listEl.querySelectorAll<HTMLButtonElement>('[data-cmd-idx]').forEach((b) =>
        b.addEventListener('click', () => {
          const item = shown[Number(b.dataset.cmdIdx)];
          closeModal();
          item?.run();
        })
      );
    };

    box.querySelector('#cmdCl')?.addEventListener('click', closeModal);
    inp.addEventListener('input', () => { selIdx = 0; renderList(); });
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); if (shown.length) { selIdx = (selIdx + 1) % shown.length; renderList(); } }
      else if (e.key === 'ArrowUp') { e.preventDefault(); if (shown.length) { selIdx = (selIdx - 1 + shown.length) % shown.length; renderList(); } }
      else if (e.key === 'Enter' && shown[selIdx]) { e.preventDefault(); const it = shown[selIdx]; closeModal(); it.run(); }
      else if (e.key === 'Escape') { e.preventDefault(); closeModal(); }
    });
    renderList();
    setTimeout(() => inp.focus(), 30);
  }

  document.getElementById('topCmdBtn')?.addEventListener('click', openCommandPalette);
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      openCommandPalette();
      return;
    }
    if (e.key === 'Escape') {
      const bd = document.getElementById('t365ModalBackdrop');
      if (bd && bd.style.display === 'flex') {
        e.preventDefault();
        closeModal();
      }
    }
  });

  // Global drag & drop router for files dropped anywhere on the window
  const dropOverlay = document.createElement('div');
  dropOverlay.className = 't365-drop-overlay';
  dropOverlay.innerHTML = `
    <div class="t365-drop-box">
      <div style="font-size:2.4rem;margin-bottom:8px;">📂</div>
      <div style="font-size:1.15rem;font-weight:800;margin-bottom:4px;">Déposez votre fichier pour l’ouvrir</div>
      <div style="font-size:0.86rem;color:#94a3b8;">PDF, Word, Excel, PowerPoint, Photo, Vidéo, Musique ou E-mail (.eml)</div>
    </div>
  `;
  document.body.appendChild(dropOverlay);

  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) {
      dragDepth++;
      dropOverlay.classList.add('visible');
    }
  });
  window.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
  });
  window.addEventListener('dragleave', () => {
    if (dragDepth > 0) dragDepth--;
    if (dragDepth === 0) dropOverlay.classList.remove('visible');
  });
  window.addEventListener('drop', async (e) => {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    dragDepth = 0;
    dropOverlay.classList.remove('visible');
    const f = e.dataTransfer.files[0];
    const nativePath = (f as any).path as string | undefined;
    if (nativePath) {
      await routeOpenedFile(await rustApi.readFileDirect(nativePath)).catch(() => {});
      return;
    }
    const buf = new Uint8Array(await f.arrayBuffer());
    let bin = '';
    const chunk = 8192;
    for (let i = 0; i < buf.length; i += chunk) {
      bin += String.fromCharCode(...buf.subarray(i, i + chunk));
    }
    await routeOpenedFile({ path: f.name, name: f.name, size: f.size, base64: btoa(bin) }).catch(() => {});
  });
})();
