import { blockRemoteContent, mailFrameCsp } from './utils/mailRemoteContent';
import { calendarEvents, changeEvents, importIcsText, initCalendar, occurrenceTime, openEvent, reloadCalendar, renderCalendarView, showDay, todayOccurrences } from './apps/calendar';
import { expandEvents, localIso } from './apps/calendarModel';
import { createListStore, emailsOf, mountContacts, norm, phonesOf, storeIo, type Contact, type ContactsController } from './apps/contactsApp';
import { mountNotesTasks, startTaskReminders, type Note, type NotesTasksController, type Task } from './apps/notesTasksApp';
import { mountInvitation } from './apps/invitationCard';
import { askTime, initMailQueue, mayQuitWithQueue, openOutbox, queueCount, queueNeedsAnswer, sendMail, type OldOutboxItem } from './apps/mailQueue';
import { applyRules, catKey, checkInbox, isAuto, migrateCategories, moveCategories, type MailRule } from './apps/mailWatch';
import { bindFileDrops } from './utils/fileDrops';
import { makeDraggable } from './utils/pointerDrag';
import { showUndoBar } from './utils/undoBar';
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
import { emit, listen } from '@tauri-apps/api/event';
import { applySuiteLanguage, getUiStrings, installTranslatedContextMenu, SUITE_LANGS } from './utils/i18n';
import { normalizeSavePath } from './utils/pathFormat';
import { GIRLY_SVG_ICONS, GIRLY_TILE_STYLES, type SuiteThemeMode } from './utils/girlyIcons';
import { effectiveTheme, rememberWindow, themeChoice, themePatch, watchSystemTheme, type ThemeChoice } from './utils/appearanceSync';
import { createRichMailEditor } from './apps/richMailEditor';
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

/** The music studio, in its window. Returns its frame. */
function openDaw(): HTMLIFrameElement | null {
  const box = openModal(`<div style="display:flex;flex-direction:column;gap:8px;width:min(1180px,92vw);height:82vh;">
        <div class="t-between"><strong>🎹 Toolityy DAW — Beatmaker &amp; Studio Vocal (100 % Local)</strong><button type="button" class="t-btn t-btn-sm" id="dawModalCl">Fermer (Échap)</button></div>
        <iframe src="./modules/daw.html" allow="microphone" style="flex:1;width:100%;border:1px solid var(--t-border);border-radius:10px;background:#090b10;"></iframe>
      </div>`);
  box.querySelector('#dawModalCl')?.addEventListener('click', closeModal);
  return box.querySelector('iframe');
}

let activeSaveDialogCount = 0;

/** Files opened as text only: writing over them would destroy the rest of their content. */
const textOnlyFiles = new Set<string>();
const samePath = (p: string) => p.replace(/\//g, '\\').toLowerCase();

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
    if (textOnlyFiles.has(samePath(outPath))) {
      await confirm('Ce fichier est trop volumineux : seul son texte a été ouvert. L’écraser ferait perdre ses images et sa mise en page.\n\nChoisissez un autre nom pour enregistrer une copie.');
      outPath = await rustApi.saveFilePath(filename.replace(/(\.[^.]+)$/, ' (texte seul)$1'), filters);
      if (outPath) outPath = normalizeSavePath(outPath, ext);
      if (!outPath || textOnlyFiles.has(samePath(outPath))) {
        showToast('Rien n’a été enregistré : le fichier d’origine est gardé intact.');
        return false;
      }
    }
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
      zoneEl.dataset.dropzone = '1';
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
  /** Seconds left to change one's mind after « Envoyer ». */
  undoSendSec?: number;
  notifyMail?: boolean;
  notifyHide?: boolean;
}
interface AppSettings {
  /** The theme follows the computer; `theme` still holds the one shown. */
  followSystem?: boolean;
  dark?: boolean;
  theme?: SuiteThemeMode;
  textSize?: 'normal' | 'large' | 'xlarge';
  autoCheckUpdates?: boolean;
  autoDownloadFonts?: boolean;
  lang?: string;
  langChosen?: boolean;
}

let contactsList: Contact[] = [];
let notesList: Note[] = [];
let tasksList: Task[] = [];
/** Each page keeps its own list, merged with the other windows; the lists above are copies for reading. */
const contactsIo = storeIo<Contact>('contacts', rustApi.storeGet, rustApi.storeSet);
const notesIo = storeIo<Note>('notes', rustApi.storeGet, rustApi.storeSet);
const tasksIo = storeIo<Task>('tasks', rustApi.storeGet, rustApi.storeSet);
let contactsPage: Promise<ContactsController> | null = null;
let notesPage: Promise<NotesTasksController> | null = null;
let notesCtrl: NotesTasksController | null = null;
let contactsCtrl: ContactsController | null = null;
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
  html?: string;
  plain?: boolean;
  attachmentPaths: string[];
  updatedAt: string;
  inReplyTo?: string;
  references?: string;
}
const mainWindow = !(window as any).__T365_LAUNCH__?.app;
/** Shared by all the windows: each one adds or removes its own drafts only. */
const drafts = createListStore<MailDraft>('mail_drafts', storeIo('mail_drafts', rustApi.storeGet, rustApi.storeSet), () => showToast('Les brouillons n’ont pas pu être enregistrés.'));
let mailOutbox: OldOutboxItem[] = [];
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
  return effectiveTheme(appSettings);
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

async function applyThemeSelection(nextTheme: ThemeChoice) {
  Object.assign(appSettings, themePatch(nextTheme));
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
  officeDocsLayout: './modules/office-docs-layout.js',
  officeDocs: './modules/office-docs.js',
  officeSlides: './modules/office-slides.js'
} as const;
function ensureScripts(srcs: readonly string[]): Promise<void[]> {
  return Promise.all(srcs.map((s) => loadScriptOnce(s)));
}

async function switchApp(appId: string): Promise<void> {
  if (!APP_TITLES[appId]) return;
  if (currentAppId === 'notes' && appId !== 'notes') void notesCtrl?.flush();
  currentAppId = appId;
  document.querySelectorAll<HTMLButtonElement>('.t365-nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.app === appId));
  document.querySelectorAll<HTMLElement>('.t365-view').forEach((v) => v.classList.toggle('active', v.id === `view-${appId}`));
  const ui = getUiStrings();
  document.getElementById('t365AppTitle')!.textContent = ui.titles[appId] || APP_TITLES[appId];
  updateMiniPlayerWidget();

  if (appId === 'home') renderHomeView();
  if (appId === 'mail') { await ensureScripts([VENDOR_SCRIPT.purify]); renderMailView(); }
  if (appId === 'calendar') renderCalendarView();
  if (appId === 'contacts') await openContacts();
  if (appId === 'notes') await openNotes();
  if (appId === 'settings') renderSettingsView();

  if (appId === 'docs' && !mounted.docs) {
    mounted.docs = true;
    await ensureScripts([VENDOR_SCRIPT.purify, VENDOR_SCRIPT.jszip, MODULE_SCRIPT.officeDocsLayout, MODULE_SCRIPT.officeDocs]);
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
      openInToolbox: (tab: string, path?: string) => { void switchApp('toolbox').then(() => toolboxCtrl?.openTab(tab, path)); }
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
    const musicView = document.getElementById('view-music')!;
    musicCtrl = m.mountMusicPlayer(musicView, {
      showToast,
      openInToolbox: (tab: string, path?: string) => { void switchApp('toolbox').then(() => toolboxCtrl?.openTab(tab, path)); }
    });
    const { connectMusician } = await import('./apps/musician');
    const host = document.createElement('div');
    host.style.cssText = 'position:absolute;inset:0;z-index:5;pointer-events:none;';
    musicView.style.position = 'relative';
    musicView.append(host);
    const musician = connectMusician(host, musicCtrl.practice, { showToast, openStudio: openDaw });
    document.getElementById('muPracticeBtn')!.addEventListener('click', () => { musicView.scrollTop = 0; void musician.open(); });
  }
  if (appId === 'cloud' && !mounted.cloud) {
    mounted.cloud = true;
    const m = await import('./apps/cloudDrive');
    m.mountCloudDrive(document.getElementById('view-cloud')!, {
      showToast,
      openInExplorer: async (p) => { await switchApp('explorer'); explorerCtrl?.open(p); },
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
    { label: 'Notes et tâches', isUnsaved: () => notesCtrl?.isUnsaved(), flush: () => void notesCtrl?.flush() },
    { label: 'Fiche de contact', isUnsaved: () => contactsCtrl?.isEditing() },
    { label: 'PDF', isUnsaved: () => pdfCtrl?.hasUnsavedChanges() },
    { label: 'Retouche photo', isUnsaved: () => photoCtrl?.hasUnsavedChanges() },
    { label: 'Montage vidéo', isUnsaved: () => videoEditorCtrl?.hasUnsavedChanges() }
];
if (isTauriRuntime()) {
  if (mainWindow) {
    void listen('wt-quit', async () => { if (await mayClose(unsavedSources) && await mayQuitWithQueue()) await wt.quit(); });
    void listen<string>('notify-open', (e) => void openNotified(e.payload));
    void listen<string>('wt-open-file', async (e) => { await routeOpenedFile(await rustApi.readFileDirect(e.payload)); });
  }
  installCloseGuard(unsavedSources, mainWindow ? async () => await wt.keepRunning() || !await mayQuitWithQueue() : undefined).catch((err) => console.warn('Close guard unavailable:', err));
}

// Drafts too big for localStorage go to the application folder.
const makeOfficeHelpers = (rootEl: HTMLElement) => ({
  ...makeStudioHelpers(rootEl),
  storeDraft: (key: string, value: unknown) => rustApi.storeSet(key, value),
  useFont: (names: string[]) => ensureDocumentFonts(names, showToast),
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
        if (!docsCtrl || !await docsCtrl.canReplace()) return false;
        docsCtrl.loadHtml(title, sanitizeRichHtml(html, false));
        return true;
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
    const p = await rustApi.pickFile([{ name: 'Document Word', extensions: ['docx', 'docm', 'dotx', 'dotm'] }]);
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
    let textOnly = false;
    if (file.base64) {
      res = await docsCtrl.importFile(file.name, base64ToUint8(file.base64));
    } else {
      // Too big to be read here (more than 80 MB): text only.
      await docsCtrl.ready;
      if (!await docsCtrl.canReplace()) return;
      const txt = await rustApi.readDocxRust(filePath);
      const lost = ['images, tableaux et mise en forme (fichier trop volumineux : seul le texte est lu)'];
      textOnlyFiles.add(samePath(filePath));
      textOnly = true;
      docsCtrl.loadHtml(txt.title, sanitizeRichHtml(txt.html, false), { losses: lost, openedTitle: txt.title });
      res = { fonts: txt.fonts || [], warnings: lost };
    }
    if (!res) return;
    if (res.fonts.length && appSettings.autoDownloadFonts !== false) ensureDocumentFonts(res.fonts, showToast);
    const perf = document.getElementById('rDocPerf');
    if (perf) perf.textContent = res.warnings.length ? `⚠ ${textOnly ? 'Non conservé à l’enregistrement' : 'À savoir'} : ${res.warnings.join(', ')}` : `Document ouvert${res.fonts.length ? ` • Polices : ${res.fonts.slice(0, 3).join(', ')}` : ''}`;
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
    const p = await rustApi.pickFile([{ name: 'Présentation PowerPoint', extensions: ['pptx', 'pptm', 'ppsx', 'ppsm', 'potx', 'potm'] }]);
    if (p[0]) await loadPptxFile(p[0]);
  });
}

async function loadPptxFile(filePath: string, opened?: FileReadDto) {
  await switchApp('slides');
  try {
    if (!slidesCtrl) throw new Error('module Diaporama non chargé');
    const file = opened ?? await rustApi.readFileDirect(filePath);
    let res: DocImport | null;
    let textOnly = false;
    if (file.base64) {
      res = await slidesCtrl.openPptx(base64ToUint8(file.base64), file.name);
    } else {
      // Too big to be read here (more than 80 MB): text only.
      await slidesCtrl.ready;
      if (!await slidesCtrl.canReplace()) return;
      const txt = await rustApi.readPptxRust(filePath);
      const lost = ['images, notes et mise en page (fichier trop volumineux : seul le texte est lu)'];
      textOnlyFiles.add(samePath(filePath));
      textOnly = true;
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
    if (perf) perf.textContent = res.warnings.length ? `⚠ ${textOnly ? 'Non conservé à l’enregistrement' : 'À savoir'} : ${res.warnings.join(', ')}` : 'Présentations 16:9 plein écran';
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
  if (/^(docx|docm|dotx|dotm)$/.test(ext)) return loadDocxFile(payload.path, payload);
  if (ext === 'xlsx' || ext === 'xlsm') { await switchApp('sheets'); await sheetsCtrl?.openXlsxPath(payload.path); return; }
  if (ext === 'csv' || ext === 'tsv') { await switchApp('sheets'); await sheetsCtrl?.openCsvText(payload.name, base64ToUint8(payload.base64)); return; }
  if (/^(pptx|pptm|ppsx|ppsm|potx|potm)$/.test(ext)) return loadPptxFile(payload.path, payload);
  if (ext === 'pdf') {
    await switchApp('pdf');
    window.setTimeout(() => dispatchToInput(document.getElementById('psInput') as HTMLInputElement | null, base64ToUint8(payload.base64), payload.name, 'application/pdf'), 100);
    return;
  }
  if (/^(png|jpe?g|webp|gif|bmp|svg|ico|avif|hei[cf]|tiff?|tga|cr2|cr3|nef|arw|dng|raf|orf|rw2|pef|srw|toolityy-img)$/.test(ext)) { await switchApp('photos'); await photoCtrl?.openFile(payload); return; }
  if (ext === 'toolityy-vid') { await switchApp('videoeditor'); await videoEditorCtrl?.openProjectPath(payload.path); return; }
  if (/^(mp4|mkv|webm|avi|mov|m4v|wmv|flv|ts|m2ts|mpg|mpeg|ogv)$/.test(ext)) { await switchApp('media'); await mediaCtrl?.openMediaPath(payload.path); return; }
  if (/^(mp3|wav|flac|ogg|m4a|aac|opus|wma)$/.test(ext)) { await switchApp('music'); await musicCtrl?.openAudioPath(payload.path); return; }
  if (/^(txt|md|html|htm|rtf)$/.test(ext)) {
    await switchApp('docs');
    await docsCtrl?.importFile(payload.name, base64ToUint8(payload.base64));
    return;
  }
  if (ext === 'eml') { await switchApp('mail'); await openEmlFile(payload.path); return; }
  if (ext === 'ics') { await switchApp('calendar'); await importIcsText(new TextDecoder().decode(base64ToUint8(payload.base64))); return; }
  if (ext === 'vcf') { await switchApp('contacts'); (await openContacts()).importFile(payload.name, base64ToUint8(payload.base64)); return; }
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
    { name: 'Tous fichiers pris en charge', extensions: ['pdf', 'docx', 'docm', 'dotx', 'dotm', 'xlsx', 'xlsm', 'pptx', 'pptm', 'ppsx', 'ppsm', 'potx', 'potm', 'csv', 'txt', 'md', 'eml', 'ics', 'vcf', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'ico', 'avif', 'heic', 'heif', 'tif', 'tiff', 'tga', 'cr2', 'cr3', 'nef', 'arw', 'dng', 'raf', 'orf', 'rw2', 'pef', 'srw', 'mp4', 'mkv', 'webm', 'avi', 'mov', 'mp3', 'wav', 'flac', 'm4a', 't365enc'] }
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
  if (!await mayClose(unsavedSources) || !await mayQuitWithQueue()) return;
  try { await rustApi.updaterRestart(); } catch (err) { showToast(String(err)); }
}

async function triggerUpdateInstall(url: string) {
  if (updateReady) return restartForUpdate();
  // The installer closes the program: same questions as when closing it.
  if (!url || !await mayClose(unsavedSources) || !await mayQuitWithQueue()) return;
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
  const todayEvs = todayOccurrences();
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
        ${proTile('explorer', 'Fichiers et archives', 'Dossiers, zip, 7z…', 'linear-gradient(135deg,#fff0f6,#fbcfe8)', 'rgba(236,72,153,0.32)', '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>')}
        ${proTile('wintools', 'Outils Windows', 'Réglages et raccourcis', 'linear-gradient(135deg,#fdf2f8,#e9d5ff)', 'rgba(168,85,247,0.32)', '<rect x="3" y="3" width="8" height="8" rx="1"/><rect x="13" y="3" width="8" height="8" rx="1"/><rect x="3" y="13" width="8" height="8" rx="1"/><rect x="13" y="13" width="8" height="8" rx="1"/>')}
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
            <div class="t-home-stat-row"><span class="t-home-stat-k">Agenda</span><span class="t-home-stat-v">${todayEvs.length ? todayEvs.map((o) => `${esc(occurrenceTime(o))} ${esc(o.ev.title)}`).join(' • ') : 'Rien aujourd’hui'}</span></div>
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
              <span class="t-muted" style="font-size:0.74rem;">18 outils intégrés</span>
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
                ${dirRow('explorer', 'Fichiers et archives', '.zip/.7z', '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>')}
                ${dirRow('wintools', 'Outils Windows', 'Réglages', '<rect x="3" y="3" width="8" height="8" rx="1"/><rect x="13" y="3" width="8" height="8" rx="1"/><rect x="3" y="13" width="8" height="8" rx="1"/><rect x="13" y="13" width="8" height="8" rx="1"/>')}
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
                <span class="t-agenda-v">${todayEvs.length ? todayEvs.map((o) => `${esc(occurrenceTime(o))} ${esc(o.ev.title)}`).join(' • ') : 'Aucun rendez-vous'}</span>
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
  /** Result of a search on the server, shown instead of the folder. */
  found: { q: string; list: MailMessage[] } | null;
  picked: Set<string>; pickedLast: string;
  /** Nothing older on the server. */
  noOlder: boolean;
} = {
  accounts: [], activeAccountId: '', folders: [], activeFolder: 'INBOX',
  messages: [], selectedMsg: null, search: '', filter: 'all', loading: false, lastError: '',
  found: null, picked: new Set(), pickedLast: '', noOlder: false
};
const msgKey = (m: MailMessage) => catKey(m.accountId || '', m.folder || 'INBOX', m.uid);
const folderCache = new Map<string, MailFolder[]>();
async function foldersOf(accountId: string): Promise<MailFolder[]> {
  if (accountId === mailState.activeAccountId && mailState.folders.length) return mailState.folders;
  if (!folderCache.has(accountId)) folderCache.set(accountId, await rustApi.mailListFolders(accountId));
  return folderCache.get(accountId)!;
}
/** An account that really exists: « Toutes les boîtes » cannot send. */
function realAccount(id?: string): MailAccount | undefined {
  return mailState.accounts.find((a) => a.id === id) || mailState.accounts.find((a) => a.id === mailState.activeAccountId) || mailState.accounts[0];
}
const saveMailPrefs = () => rustApi.storeSet('mail_prefs', mailPrefs);

function formatAccountLabel(a: MailAccount): string {
  if (!a.name || a.name.trim().toLowerCase() === a.email.trim().toLowerCase()) return a.email;
  return `${a.name} (${a.email})`;
}

let lastMailStatusKey = '';
let mailCheckingLive = false;
let mailWatchedAt = 0;
const mailWatchHost = {
  prefs: () => mailPrefs,
  savePrefs: saveMailPrefs,
  arrived: (acc: string) => {
    if (mailState.activeFolder === 'INBOX' && (mailState.activeAccountId === acc || mailState.activeAccountId === '__ALL__')) void refreshMail(false, true);
  }
};

function getMailIntervalSec(): number {
  if (typeof mailPrefs.checkIntervalSec === 'number') return mailPrefs.checkIntervalSec;
  return mailPrefs.checkIntervalMin > 0 ? mailPrefs.checkIntervalMin * 60 : 10;
}

function restartMailAutoCheck() {
  if (mailSyncIntervalId) { window.clearInterval(mailSyncIntervalId); mailSyncIntervalId = null; }
  const sec = getMailIntervalSec();
  if (sec <= 0 || !mailState.accounts.length) return;
  mailSyncIntervalId = window.setInterval(async () => {
    if (mailState.loading || mailCheckingLive) return;
    mailCheckingLive = true;
    try {
      // The other inboxes less often: each check is a connection.
      const all = Date.now() - mailWatchedAt >= Math.max(60, sec) * 1000;
      if (all) mailWatchedAt = Date.now();
      const active = mailState.activeAccountId;
      for (const acc of mailState.accounts) {
        const shown = acc.id === active;
        if (!shown && (!all || !mainWindow)) continue;
        try {
          const folder = mailState.activeFolder || 'INBOX';
          // Only one window applies the rules and notifies.
          const st = mainWindow && (all || (shown && folder === 'INBOX')) ? await checkInbox(acc, mailWatchHost) : null;
          if (!shown || mailState.activeAccountId !== active || mailState.activeFolder !== folder) continue;
          const cur = st && folder === 'INBOX' ? st : await rustApi.mailCheckStatus(active, folder);
          const key = `${active}|${folder}|${cur.messages}|${cur.uidnext}`;
          const changed = Boolean(lastMailStatusKey) && lastMailStatusKey.startsWith(`${active}|${folder}|`) && lastMailStatusKey !== key;
          lastMailStatusKey = key;
          if (changed) await refreshMail(false, true);
          else {
            const badge = document.getElementById('navMailBadge');
            if (badge && folder === 'INBOX') {
              badge.textContent = String(cur.unseen);
              badge.style.display = cur.unseen > 0 ? 'inline-block' : 'none';
            }
          }
        } catch {
          // Silent background check; manual sync shows full error if needed
        }
      }
    } finally {
      mailCheckingLive = false;
    }
  }, sec * 1000);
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

/** `quiet`: a check in the background, which must not disturb what is on screen. */
let mailAsked = 0;
async function refreshMail(reloadFolders = false, quiet = false) {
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
  if (!quiet) { mailState.found = null; mailState.noOlder = false; renderMailView(); }
  const asked = ++mailAsked;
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
    // Another folder was chosen meanwhile: this answer is not for it.
    if (asked !== mailAsked) return;
    if (quiet) {
      // Older pages already loaded stay.
      for (const acc of new Set(msgs.map((m) => m.accountId))) {
        const low = Math.min(...msgs.filter((m) => m.accountId === acc).map((m) => m.uid));
        msgs.push(...mailState.messages.filter((m) => m.accountId === acc && m.folder === msgs[0].folder && m.uid < low));
      }
    }
    mailState.messages = msgs;
    const unread = mailState.messages.filter((m) => !m.seen).length;
    const badge = document.getElementById('navMailBadge')!;
    badge.textContent = String(unread);
    badge.style.display = unread > 0 ? 'inline-block' : 'none';
  } catch (e) {
    if (!quiet && asked === mailAsked) mailState.lastError = String(e);
  } finally {
    if (asked !== mailAsked) return;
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
      if (p[0]) await openEmlFile(p[0]);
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
    return (mailState.found?.list || mailState.messages).filter((m) => {
      if (mailState.filter === 'unread' && m.seen) return false;
      if (mailState.filter === 'flagged' && !m.flagged) return false;
      if (mailState.filter === 'att' && !m.hasAttachments && !(m.attachments && m.attachments.length)) return false;
      if (mailState.filter.startsWith('cat:') && categoriesMap[msgKey(m)] !== mailState.filter.slice(4)) return false;
      if (q && !mailState.found && !`${m.from} ${m.subject} ${m.snippet || ''}`.toLowerCase().includes(q)) return false;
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
  const msgCat = msg ? categoriesMap[msgKey(msg)] || '' : '';
  const msgSafety = msg ? analyzeMailSafety(msg) : null;
  const renderSafetyBadge = (rep: ReturnType<typeof analyzeMailSafety>) => {
    const ic = rep.level === 'safe' ? '🛡️' : rep.level === 'caution' ? '⚠️' : '🚨';
    const titleAttr = rep.warnings.length ? `title="${esc(rep.warnings.join(' | '))}"` : '';
    return `<div class="mail-safety-pill mail-safety-${rep.level}" ${titleAttr}>${ic} ${esc(rep.summary)}</div>${rep.warnings.length ? `<div style="margin-top:4px;font-size:0.75rem;color:${rep.level === 'danger' ? 'var(--t-danger)' : 'var(--t-warn)'};">• ${rep.warnings.map(esc).join('<br>• ')}</div>` : ''}`;
  };
  const buildSanitizedMailHtml = (targetMsg: MailMessage) => {
    const fsize = mailPrefs.readerTextSize === 'xlarge' ? '19px' : mailPrefs.readerTextSize === 'large' ? '16.5px' : '14.5px';
    const imgKey = targetMsg.isFile ? targetMsg.messageId || targetMsg.subject : msgKey(targetMsg);
    const rawSource = targetMsg.html || `<pre style="font-family:Segoe UI,sans-serif;white-space:pre-wrap;padding:16px;">${esc(targetMsg.text || '')}</pre>`;
    let cleanHtml = sanitizeRichHtml(rawSource, true);
    let blockedCount = 0;
    const allowRemote = !mailPrefs.blockRemoteImages || allowRemoteImagesUids.has(imgKey);
    if (!allowRemote) {
      const r = blockRemoteContent(cleanHtml);
      cleanHtml = r.html;
      blockedCount = r.blocked;
    }
    const srcdoc = `<!DOCTYPE html><html><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="${mailFrameCsp(allowRemote)}"><base target="_blank"><style>html,body{margin:0;padding:18px 22px;background:#ffffff;color:#1f2937;font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:${fsize};line-height:1.6;word-wrap:break-word;}img{max-width:100%;height:auto;}table{max-width:100%;}a{color:#2563eb;text-decoration:underline;}blockquote{margin:10px 0 10px 12px;padding-left:12px;border-left:2px solid #cbd5e1;color:#475569;}</style></head><body>${cleanHtml}</body></html>`;
    return { srcdoc, blockedCount, imgKey };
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
      return `<div class="mail-empty-list">${mailState.loading ? 'Synchronisation des messages…' : 'Aucun message dans cette vue.'}</div>${listEndHtml()}`;
    }
    const itemsHtml = list.map((m) => {
      const mAcc = m.accountId || mailState.activeAccountId;
      const cKey = categoriesMap[msgKey(m)];
      const cBadge = cKey && CAT_DEFS[cKey] ? `<span class="mail-cat-tag" style="background:${CAT_DEFS[cKey].color}18;color:${CAT_DEFS[cKey].color};">${CAT_DEFS[cKey].label}</span>` : '';
      const accTag = isUnifiedMode && m.accountEmail ? `<span class="mail-acc-tag">${esc(m.accountEmail.split('@')[0])}</span>` : '';
      const isActive = Boolean(msg && !msg.isFile && msgKey(msg) === msgKey(m));
      const isPicked = mailState.picked.has(msgKey(m));
      const hasAtt = m.hasAttachments || (m.attachments && m.attachments.length > 0);
      return `
        <div class="mail-item ${!m.seen ? 'unread' : ''} ${isActive ? 'active' : ''}" data-muid="${m.uid}" data-macc="${esc(mAcc)}" data-mkey="${esc(msgKey(m))}" style="${isPicked ? 'box-shadow:inset 0 0 0 2px var(--t-accent);' : ''}">
          <div class="mail-item-top">
            <span class="mail-item-from">
              <input type="checkbox" class="mail-pick" data-mpick aria-label="Choisir ce message" ${isPicked ? 'checked' : ''}/>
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
    return itemsHtml + listEndHtml();
  };
  const listEndHtml = () => {
    const q = mailState.search.trim();
    const wide = 'style="width:100%;"';
    if (mailState.found) return `<div style="padding:10px;"><button type="button" class="t-btn t-btn-sm" id="mStopFind" ${wide}>Revenir au dossier</button></div>`;
    const search = q.length > 1 ? `<button type="button" class="t-btn t-btn-sm" id="mFindAll" ${wide}>Chercher « ${esc(q)} » dans tout le dossier</button>` : '';
    const older = mailState.messages.length && !mailState.noOlder ? `<button type="button" class="t-btn t-btn-sm" id="mLoadOlderBtn" ${wide}>Charger les messages plus anciens</button>` : '';
    return search || older ? `<div style="padding:10px;display:flex;flex-direction:column;gap:6px;">${search}${older}</div>` : '';
  };
  const bulkBarHtml = () => {
    const n = mailState.picked.size;
    if (!n) return '';
    return `<div class="t-row" id="mBulk" style="flex-wrap:wrap;gap:5px;padding:7px 0;">
      <strong style="font-size:.8rem;">${n} choisi${n > 1 ? 's' : ''}</strong>
      <button type="button" class="t-btn t-btn-sm" data-bulk="all">Tout</button>
      <button type="button" class="t-btn t-btn-sm" data-bulk="seen">Lu</button>
      <button type="button" class="t-btn t-btn-sm" data-bulk="unseen">Non lu</button>
      <button type="button" class="t-btn t-btn-sm" data-bulk="archive">Archiver</button>
      ${isUnifiedMode ? '' : `<select class="t-select mail-compact-sel" id="mBulkMove" aria-label="Déplacer vers"><option value="">Déplacer…</option>${orderedFolders.filter((f) => f.path !== mailState.activeFolder).map((f) => `<option value="${esc(f.path)}">${esc(f.name)}</option>`).join('')}</select>`}
      <button type="button" class="t-btn t-btn-sm t-btn-danger" data-bulk="delete">Supprimer</button>
      <button type="button" class="t-btn t-btn-sm" data-bulk="none" aria-label="Ne rien choisir">✕</button></div>`;
  };
  // What the user is doing survives a redraw.
  const listScroll = v.querySelector('#mListContainer')?.scrollTop || 0;
  const typing = document.activeElement?.id === 'mSearch' ? (document.activeElement as HTMLInputElement).selectionStart : null;
  const oldFrame = v.querySelector<HTMLIFrameElement>('#mFrame');
  const readScroll = msg && oldFrame?.dataset.key === msgKey(msg) ? oldFrame.contentWindow?.scrollY || 0 : 0;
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
              <div class="mail-folder-row" data-mf-drag="${esc(f.path)}" style="padding-left:${depth * 10}px;">
                <button type="button" class="mail-folder-btn ${f.path === mailState.activeFolder ? 'active' : ''}" data-mf="${esc(f.path)}" style="flex:1;min-width:0;" title="${esc(f.name)}">
                  <span style="display:inline-flex;align-items:center;gap:7px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${folderSvg(f)} <span style="overflow:hidden;text-overflow:ellipsis;">${esc(shortLabel)}</span></span>
                </button>
                <button type="button" class="mail-mini-icon-btn ${isFav ? 'is-fav' : ''}" data-mfav="${esc(f.path)}" title="${isFav ? 'Retirer des Favoris' : 'Épingler en Favori'}">${isFav ? '★' : '☆'}</button>
              </div>
            `;
          }).join('')}

          <div class="mail-side-head"><span>LOCAL</span></div>
          <button type="button" class="mail-folder-btn" id="mOpenDraftsBtn"><span style="display:inline-flex;align-items:center;gap:7px;">${svgIcon('<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>', 13)} Brouillons locaux</span>${drafts.items().length ? `<span class="mail-side-count">${drafts.items().length}</span>` : ''}</button>
          <button type="button" class="mail-folder-btn" id="mOpenOutboxBtn" style="${queueNeedsAnswer() ? 'color:var(--t-warn);font-weight:700;' : ''}"><span style="display:inline-flex;align-items:center;gap:7px;">${svgIcon('<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>', 13)} Boîte d’envoi</span>${queueCount() ? `<span class="mail-side-count">${queueCount()}</span>` : ''}</button>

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
            <div id="mBulkBox">${bulkBarHtml()}</div>
          </div>
          <div class="mail-list-scroll" id="mListContainer" tabindex="0" aria-label="Messages">${buildListItemsHtml(filtered)}</div>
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
                    ${msg.isFile ? '' : `<button type="button" class="t-btn t-btn-sm" id="mArchiveBtn" title="Archiver ce message">${svgIcon('<polyline points="21 8 21 21 3 21 3 8"/><rect x="1" y="3" width="22" height="5"/>', 13)}</button>
                    <button type="button" class="t-btn t-btn-sm" id="mToggleSeenBtn" title="Marquer Lu / Non lu">${msg.seen ? svgIcon('<rect x="2" y="4" width="20" height="16" rx="2.5"/><polyline points="22 6 12 13 2 6"/>', 13) : svgIcon('<polyline points="20 6 9 17 4 12"/>', 13)}</button>
                    <select class="t-select mail-compact-sel" id="mMoveSel" title="Déplacer vers un dossier">
                      <option value="">Déplacer…</option>
                      ${(isUnifiedMode ? folderCache.get(msgAccountId) || [] : orderedFolders).filter((f) => f.path !== (msg.folder || mailState.activeFolder)).map((f) => `<option value="${esc(f.path)}">${esc(f.name)}</option>`).join('')}
                    </select>
                    <select class="t-select mail-compact-sel" id="mCatSel" title="Assigner une catégorie">
                      <option value="">Catégorie</option>
                      ${Object.entries(CAT_DEFS).map(([k, c]) => `<option value="${k}" ${msgCat === k ? 'selected' : ''}>${c.label}</option>`).join('')}
                    </select>`}
                    <button type="button" class="t-btn t-btn-sm" id="mExpandReaderBtn" title="Ouvrir en grande fenêtre">${svgIcon('<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>', 13)}</button>
                    <button type="button" class="t-btn t-btn-sm" id="mPrintBtn" title="Imprimer">${svgIcon('<polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/>', 13)}</button>
                    ${msg.isFile ? '' : `<button type="button" class="t-btn t-btn-sm" id="mStar" title="Important">${msg.flagged ? svgIcon('<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" fill="currentColor"/>', 13) : svgIcon('<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>', 13)}</button>
                    <button type="button" class="t-btn t-btn-sm t-btn-danger" id="mDel" title="Supprimer">${svgIcon('<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>', 13)}</button>`}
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
                <div id="mInvite" style="display:none;"></div>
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
              <iframe class="mail-reader-iframe" id="mFrame" sandbox="allow-same-origin allow-modals"></iframe>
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
      fr.dataset.key = msgKey(msg);
      if (readScroll) fr.addEventListener('load', () => fr.contentWindow?.scrollTo(0, readScroll), { once: true });
      watchMailLinks(fr);
    }
    const inv = v.querySelector('#mInvite') as HTMLElement | null;
    if (inv && msg.calendar) mountInvitation(inv, msg, inviteDeps(msgAccountId));
  }
  const scrollBox = v.querySelector('#mListContainer');
  if (scrollBox) scrollBox.scrollTop = listScroll;
  if (typing !== null) { const s = v.querySelector<HTMLInputElement>('#mSearch'); s?.focus(); s?.setSelectionRange(typing, typing); }

  const openMailReaderModal = (targetMsg: MailMessage) => {
    const { srcdoc, blockedCount, imgKey } = buildSanitizedMailHtml(targetMsg);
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
            ${targetMsg.isFile ? '' : '<button type="button" class="t-btn t-btn-sm t-btn-danger" id="mrDel" aria-label="Supprimer">🗑</button>'}
            <button type="button" class="t-btn t-btn-sm" id="mrCl">✕ Fermer</button>
          </div>
        </div>
        <div id="mrInvite" style="display:none;"></div>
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
        <iframe id="mrFrame" sandbox="allow-same-origin allow-modals" style="flex:1;width:100%;border:1px solid var(--t-border);border-radius:10px;background:#ffffff;"></iframe>
      </div>
    `);
    modal.style.width = 'min(940px, 94vw)';

    const fr = modal.querySelector('#mrFrame') as HTMLIFrameElement;
    fr.srcdoc = srcdoc;
    watchMailLinks(fr);
    if (targetMsg.calendar) mountInvitation(modal.querySelector('#mrInvite') as HTMLElement, targetMsg, inviteDeps(targetAccId));

    modal.querySelector('#mrCl')?.addEventListener('click', closeModal);
    modal.querySelector('#mrRep')?.addEventListener('click', () => { closeModal(); void answerMail(targetMsg, 'reply'); });
    modal.querySelector('#mrRepAll')?.addEventListener('click', () => { closeModal(); void answerMail(targetMsg, 'all'); });
    modal.querySelector('#mrFwd')?.addEventListener('click', () => { closeModal(); void answerMail(targetMsg, 'forward'); });
    modal.querySelector('#mrPrint')?.addEventListener('click', () => printMail(fr, targetMsg));
    modal.querySelector('#mrShowImgs')?.addEventListener('click', () => {
      allowRemoteImagesUids.add(imgKey);
      fr.srcdoc = buildSanitizedMailHtml(targetMsg).srcdoc;
      (modal.querySelector('#mrRemoteImgBar') as HTMLElement | null)?.remove();
    });
    const delBtn = modal.querySelector('#mrDel');
    delBtn?.addEventListener('click', async () => {
      if (await removeMessages([{ ...targetMsg, accountId: targetAccId }]) && delBtn.isConnected) closeModal();
    });
    modal.querySelectorAll<HTMLButtonElement>('[data-mr-att]').forEach((b) => b.addEventListener('click', async () => {
      const att = targetMsg.attachments?.[Number(b.dataset.mrAtt)];
      if (!att) return;
      const out = await rustApi.saveFilePath(att.filename);
      if (out) { await rustApi.writeBase64File(out, att.contentBase64); showToast('Pièce jointe enregistrée !'); }
    }));
  };

  openMailReader = openMailReaderModal;
  const openMailByUid = async (uid: number, accountIdHint: string, forceModal: boolean) => {
    const sum = (mailState.found?.list || mailState.messages).find((m) => m.uid === uid && (!accountIdHint || !m.accountId || m.accountId === accountIdHint));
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
      if (isUnifiedMode && !folderCache.has(accId)) await foldersOf(accId).catch(() => {});
      renderMailView();
      if (forceModal || readingPane === 'off') {
        openMailReaderModal(loaded);
      }
    } catch (e) {
      renderMailView();
      showToast('Impossible de charger ce message : ' + String(e));
    }
  };

  openMailNow = (uid, acc) => openMailByUid(uid, acc, false);
  const paintPicked = () => {
    v.querySelectorAll<HTMLElement>('[data-mkey]').forEach((el) => {
      const on = mailState.picked.has(el.dataset.mkey!);
      el.style.boxShadow = on ? 'inset 0 0 0 2px var(--t-accent)' : '';
      const box = el.querySelector<HTMLInputElement>('[data-mpick]');
      if (box) box.checked = on;
    });
    v.querySelector('#mBulkBox')!.innerHTML = bulkBarHtml();
    bindBulk();
  };
  const pick = (key: string, range: boolean) => {
    const keys = [...v.querySelectorAll<HTMLElement>('[data-mkey]')].map((el) => el.dataset.mkey!);
    const a = keys.indexOf(mailState.pickedLast), b = keys.indexOf(key);
    if (range && a >= 0 && b >= 0) keys.slice(Math.min(a, b), Math.max(a, b) + 1).forEach((k) => mailState.picked.add(k));
    else if (mailState.picked.has(key)) mailState.picked.delete(key);
    else mailState.picked.add(key);
    mailState.pickedLast = key;
    paintPicked();
  };
  const pickedMessages = () => (mailState.found?.list || mailState.messages).filter((m) => mailState.picked.has(msgKey(m)));
  const pickAll = () => { getFilteredMessages().forEach((m) => mailState.picked.add(msgKey(m))); paintPicked(); };
  const bindBulk = () => {
    v.querySelectorAll<HTMLButtonElement>('[data-bulk]').forEach((b) => b.addEventListener('click', async () => {
      const list = pickedMessages();
      const what = b.dataset.bulk;
      if (what === 'all') return pickAll();
      if (what === 'none') { mailState.picked.clear(); return paintPicked(); }
      b.disabled = true;
      if (what === 'delete') await removeMessages(list);
      else if (what === 'archive') await archiveMessages(list);
      else await markMessages(list, 'seen', what === 'seen');
      b.disabled = false;
    }));
    v.querySelector('#mBulkMove')?.addEventListener('change', (e) => { const dest = (e.target as HTMLSelectElement).value; if (dest) void moveMessages(pickedMessages(), dest); });
  };
  bindBulk();
  v.querySelector('#mListContainer')?.addEventListener('keydown', (ev) => {
    const e = ev as KeyboardEvent;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); pickAll(); }
    else if (e.key === 'Delete') { e.preventDefault(); const l = pickedMessages(); if (l.length) void removeMessages(l); else if (msg && !msg.isFile) void removeMessages([msg]); }
    else if (e.key === 'Escape' && mailState.picked.size) { mailState.picked.clear(); paintPicked(); }
  });
  const bindListHandlers = () => {
    v.querySelectorAll<HTMLElement>('[data-muid]').forEach((el) => {
      const uid = Number(el.dataset.muid);
      const accHint = el.dataset.macc || '';
      const key = el.dataset.mkey || '';
      makeDraggable(el, () => ({ label: mailState.picked.has(key) ? `${mailState.picked.size} message(s)` : el.querySelector('.mail-item-subj')?.textContent || 'Message', target: '[data-mf-drag]' }), (row) => {
        const dest = row.dataset.mfDrag || '';
        const list = mailState.picked.has(key) ? pickedMessages() : (mailState.found?.list || mailState.messages).filter((m) => msgKey(m) === key);
        if (dest && !isUnifiedMode) void moveMessages(list, dest);
      });
      el.querySelector('[data-mpick]')?.addEventListener('click', (e) => { e.stopPropagation(); pick(key, (e as MouseEvent).shiftKey); });
      el.addEventListener('click', (e) => {
        if (e.ctrlKey || e.metaKey || e.shiftKey) { e.preventDefault(); pick(key, e.shiftKey); return; }
        if (mailState.picked.size) { mailState.picked.clear(); paintPicked(); }
        mailState.pickedLast = key;
        void openMailByUid(uid, accHint, false);
      });
      el.addEventListener('dblclick', () => openMailByUid(uid, accHint, true));
    });
    v.querySelector('#mLoadOlderBtn')?.addEventListener('click', (e) => { (e.target as HTMLButtonElement).disabled = true; void loadOlderMessages(); });
    v.querySelector('#mFindAll')?.addEventListener('click', () => void searchOnServer());
    v.querySelector('#mStopFind')?.addEventListener('click', () => { mailState.found = null; mailState.search = ''; mailState.picked.clear(); renderMailView(); });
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
    const moved = row.dataset.mfDrag || '';
    makeDraggable(row, () => ({ label: row.textContent?.trim() || moved, target: '[data-mf-drag]' }), async (to) => {
      const targetPath = to.dataset.mfDrag || '';
      if (!targetPath || targetPath === moved) return;
      const order = orderedFolders.map((f) => f.path).filter((p) => p !== moved);
      const idx = order.indexOf(targetPath);
      order.splice(idx >= 0 ? idx : order.length, 0, moved);
      (mailPrefs.folderOrder ||= {})[mailState.activeAccountId] = order;
      await saveMailPrefs();
      renderMailView();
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
      showToast(`${d.email} est seulement notée ici. Pour lire cette boîte, ajoutez-la avec « + Boîte ».`);
      return;
    }
    const fromVal = d.name ? `${d.name} <${d.email}>` : d.email;
    openComposeModal({ fromOverride: fromVal, accountId: d.accountId });
  }));
  v.querySelector('#mAccSel')?.addEventListener('change', (e) => {
    mailState.activeAccountId = (e.target as HTMLSelectElement).value;
    mailState.folders = []; mailState.selectedMsg = null;
    refreshMail(true);
  });
  v.querySelector('#mEml')?.addEventListener('click', async () => {
    const p = await rustApi.pickFile([{ name: 'E-mail (.eml)', extensions: ['eml'] }]);
    if (p[0]) await openEmlFile(p[0]);
  });
  v.querySelector('#mSearch')?.addEventListener('input', (e) => {
    mailState.search = (e.target as HTMLInputElement).value;
    mailState.found = null;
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
  v.querySelector('#mSearch')?.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter' && mailState.search.trim().length > 1) void searchOnServer(); });
  v.querySelectorAll<HTMLButtonElement>('[data-mf]').forEach((b) => b.addEventListener('click', () => { mailState.activeFolder = b.dataset.mf || 'INBOX'; mailState.selectedMsg = null; mailState.picked.clear(); mailState.messages = []; refreshMail(false); }));
  v.querySelectorAll<HTMLButtonElement>('[data-mflt]').forEach((b) => b.addEventListener('click', () => { mailState.filter = b.dataset.mflt || 'all'; renderMailView(); }));
  v.querySelector('#mRep')?.addEventListener('click', () => msg && void answerMail(msg, 'reply'));
  v.querySelector('#mRepAll')?.addEventListener('click', () => msg && void answerMail(msg, 'all'));
  v.querySelector('#mFwd')?.addEventListener('click', () => msg && void answerMail(msg, 'forward'));
  v.querySelector('#mOpenDraftsBtn')?.addEventListener('click', () => openDraftsModal());
  v.querySelector('#mOpenOutboxBtn')?.addEventListener('click', () => openOutbox());
  v.querySelector('#mShowRemoteImgs')?.addEventListener('click', () => {
    if (!msg) return;
    allowRemoteImagesUids.add(buildSanitizedMailHtml(msg).imgKey);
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
  v.querySelector('#mArchiveBtn')?.addEventListener('click', () => msg && void archiveMessages([msg]));
  v.querySelector('#mMoveSel')?.addEventListener('change', (e) => { const dest = (e.target as HTMLSelectElement).value; if (msg && dest) void moveMessages([msg], dest); });
  v.querySelector('#mCatSel')?.addEventListener('change', async (e) => {
    if (!msg) return;
    const val = (e.target as HTMLSelectElement).value;
    if (!mailPrefs.categories) mailPrefs.categories = {};
    const key = msgKey(msg);
    if (val) mailPrefs.categories[key] = val;
    else delete mailPrefs.categories[key];
    await rustApi.storeSet('mail_prefs', mailPrefs);
    renderMailView();
  });
  v.querySelector('#mPrintBtn')?.addEventListener('click', () => {
    const fr = v.querySelector('#mFrame') as HTMLIFrameElement | null;
    if (fr && msg) printMail(fr, msg);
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
  v.querySelector('#mDel')?.addEventListener('click', () => msg && void removeMessages([msg]));
  v.querySelectorAll<HTMLButtonElement>('[data-matt]').forEach((b) => b.addEventListener('click', async () => {
    const att = msg?.attachments?.[Number(b.dataset.matt)];
    if (!att) return;
    const out = await rustApi.saveFilePath(att.filename);
    if (out) { await rustApi.writeBase64File(out, att.contentBase64); showToast('Pièce jointe enregistrée !'); }
  }));
}

let openMailReader: ((m: MailMessage) => void) | null = null;
let openMailNow: ((uid: number, acc: string) => Promise<void>) | null = null;
const inviteDeps = (accountId: string) => ({ accounts: mailState.accounts, accountId, showToast, openCalendar: () => { closeModal(); void switchApp('calendar'); } });

async function openEmlFile(path: string) {
  try {
    mailState.selectedMsg = { ...await rustApi.mailOpenEml(path), isFile: true };
  } catch (e) { return showToast('Ce message est illisible : ' + String(e)); }
  renderMailView();
  // The « list only » layout has no place to read it.
  if (mailPrefs.readingPane === 'off' && mailState.accounts.length) openMailReader?.(mailState.selectedMsg);
}

/** Scripts stay forbidden in the message: this page listens to its links. */
function watchMailLinks(fr: HTMLIFrameElement) {
  const handle = async (e: MouseEvent) => {
    const a = (e.target as Element | null)?.closest?.('a[href],area[href]');
    if (!a) return;
    e.preventDefault();
    const href = (a.getAttribute('href') || '').trim();
    const mail = href.match(/^mailto:([^?]*)/i);
    if (mail) { let to = mail[1]; try { to = decodeURIComponent(to); } catch { /* as it is */ } void openComposeModal({ to }); return; }
    let url: URL;
    try { url = new URL(href); } catch { return; }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return showToast('Ce lien n’est pas une adresse web : il n’a pas été ouvert.');
    const said = (a.textContent || '').trim().match(/^(?:https?:\/\/)?((?:[\w-]+\.)+[a-z]{2,})(?:[/?#:]|$)/i)?.[1]?.toLowerCase().replace(/^www\./, '');
    const real = url.hostname.toLowerCase().replace(/^www\./, '');
    const trap = said && said !== real && !real.endsWith('.' + said) ? `\n\nAttention : le texte du lien indique « ${said} », mais il mène à « ${real} ».` : '';
    const shown = url.href.length > 300 ? url.href.slice(0, 300) + '…' : url.href;
    if (await confirm(`Ouvrir cette page dans votre navigateur ?\n\n${shown}${trap}`)) await rustApi.openExternal(url.href);
  };
  fr.addEventListener('load', () => {
    fr.contentDocument?.addEventListener('click', (e) => void handle(e));
    fr.contentDocument?.addEventListener('auxclick', (e) => e.preventDefault());
  });
}

function printMail(fr: HTMLIFrameElement, m: MailMessage) {
  const d = fr.contentDocument;
  if (!d?.body) return;
  const head = d.createElement('div');
  head.style.cssText = 'border-bottom:1px solid #999;margin-bottom:14px;padding-bottom:10px;';
  for (const [i, line] of [m.subject || '(Sans objet)', `De : ${m.from}`, `À : ${m.to}`, ...(m.cc ? [`Cc : ${m.cc}`] : []), new Date(m.date).toLocaleString('fr-FR')].entries()) {
    const el = d.createElement(i ? 'div' : 'h2');
    el.textContent = line;
    head.appendChild(el);
  }
  d.body.prepend(head);
  try { fr.contentWindow?.print(); } finally { head.remove(); }
}

/** Addresses of a header; a comma inside a quoted name does not separate. */
function splitAddresses(s: string): string[] {
  return (s.match(/(?:"(?:\\.|[^"\\])*"|[^,;"])+/g) || []).map((x) => x.trim()).filter(Boolean);
}
const addressOf = (s: string) => (s.match(/<([^<>]+)>\s*$/)?.[1] ?? s).trim().toLowerCase();

async function answerMail(m: MailMessage, how: 'reply' | 'all' | 'forward') {
  const subject = m.subject || '';
  const quote = m.text || '';
  const thread = { references: [m.references, m.messageId].filter(Boolean).join(' ') };
  if (how === 'forward') {
    let attachmentPaths: string[] = [];
    if (m.attachments?.length) {
      try { attachmentPaths = await rustApi.mailAttachmentsToFiles(m.attachments.map((a) => [a.filename, a.contentBase64])); }
      catch (e) { return showToast('Les pièces jointes n’ont pas pu être reprises, le transfert est annulé : ' + String(e)); }
    }
    return openComposeModal({
      accountId: m.accountId, subject: /^(tr|fwd?)\s*:/i.test(subject) ? subject : `Tr: ${subject}`, isReply: true, attachmentPaths, ...thread,
      quote, quoteHtml: m.html,
      quoteHeader: `Message transféré — De : ${m.from} • Date : ${new Date(m.date).toLocaleString('fr-FR')} • À : ${m.to} • Objet : ${subject}`
    });
  }
  const mine = new Set(mailState.accounts.map((a) => a.email.toLowerCase()));
  // Answering one's own message goes on with the same people.
  const own = mine.has(addressOf(m.from));
  const to = own ? splitAddresses(m.to) : splitAddresses(m.replyTo || m.from);
  const seen = new Set([...mine, ...to.map(addressOf)]);
  const cc = how === 'all' ? [...(own ? [] : splitAddresses(m.to)), ...splitAddresses(m.cc || '')].filter((a) => { const k = addressOf(a); if (seen.has(k)) return false; seen.add(k); return true; }) : [];
  return openComposeModal({
    accountId: m.accountId, to: to.join(', '), cc: cc.join(', '), subject: /^re\s*:/i.test(subject) ? subject : `Re: ${subject}`,
    isReply: true, quote, quoteHtml: m.html, quoteHeader: `Le ${new Date(m.date).toLocaleString('fr-FR')}, ${m.from} a écrit :`, inReplyTo: m.messageId, ...thread
  });
}

const byFolder = (list: MailMessage[]) => {
  const out = new Map<string, { acc: string; folder: string; list: MailMessage[] }>();
  for (const m of list) {
    const acc = m.accountId || realAccount()?.id || '', folder = m.folder || mailState.activeFolder;
    const k = `${acc}|${folder}`;
    if (!out.has(k)) out.set(k, { acc, folder, list: [] });
    out.get(k)!.list.push(m);
  }
  return [...out.values()];
};
function dropMessages(list: MailMessage[]) {
  const keys = new Set(list.map(msgKey));
  const keep = (m: MailMessage) => !keys.has(msgKey(m));
  mailState.messages = mailState.messages.filter(keep);
  if (mailState.found) mailState.found.list = mailState.found.list.filter(keep);
  keys.forEach((k) => mailState.picked.delete(k));
  if (mailState.selectedMsg && !mailState.selectedMsg.isFile && !keep(mailState.selectedMsg)) mailState.selectedMsg = null;
}
/** `act` moves the messages of one folder; they can be brought back when the server gives their new numbers. */
async function relocate(list: MailMessage[], act: (acc: string, folder: string, uids: number[]) => Promise<import('./api/tauriBridge').MailMoveResult>, done: string): Promise<boolean> {
  const back: (() => Promise<unknown>)[] = [];
  let ok = 0, sure = true;
  for (const g of byFolder(list)) {
    try {
      const r = await act(g.acc, g.folder, g.list.map((m) => m.uid));
      moveCategories(mailPrefs.categories, g.acc, g.folder, r.folder, r.uids);
      dropMessages(g.list);
      ok += g.list.length;
      const news = r.uids.filter(([, b]) => b > 0);
      if (r.permanent || news.length < g.list.length) sure = false;
      else back.push(async () => {
        const u = await rustApi.mailMoveMany(g.acc, r.folder, g.folder, news.map(([, b]) => b));
        moveCategories(mailPrefs.categories, g.acc, r.folder, g.folder, u.uids);
      });
    } catch (e) { showToast(String(e)); }
  }
  renderMailView();
  if (!ok) return false;
  await saveMailPrefs();
  const text = `${ok} message${ok > 1 ? 's' : ''} ${done.replace(/\(s\)/g, ok > 1 ? 's' : '')}`;
  if (!sure) showToast(text);
  else showUndoBar(() => text, 'Annuler', async () => {
    try { for (const b of back) await b(); await saveMailPrefs(); } catch (e) { showToast('Impossible d’annuler : ' + String(e)); }
    void refreshMail(false);
  });
  return true;
}
async function removeMessages(list: MailMessage[]): Promise<boolean> {
  if (!list.length) return false;
  if (mailPrefs.confirmDelete && !await confirm(list.length > 1 ? `Mettre ${list.length} messages à la corbeille ?` : 'Mettre ce message à la corbeille ?')) return false;
  const inTrash: MailMessage[] = [];
  let done = false;
  for (const g of byFolder(list)) {
    done = await relocate(g.list, async (acc, folder, uids) => {
      try { return await rustApi.mailDeleteMany(acc, folder, uids, false); } catch (e) {
        if (String(e) !== 'PERMANENT') throw e;
        inTrash.push(...g.list);
        throw 'Déjà dans la corbeille.';
      }
    }, 'à la corbeille') || done;
  }
  if (!inTrash.length || !await confirm(`Supprimer définitivement ${inTrash.length} message${inTrash.length > 1 ? 's' : ''} de la corbeille ?\n\nCette action ne peut pas être annulée.`)) return done;
  return await relocate(inTrash, (acc, folder, uids) => rustApi.mailDeleteMany(acc, folder, uids, true), 'effacé(s) pour toujours') || done;
}
const moveMessages = (list: MailMessage[], dest: string) => relocate(list.filter((m) => (m.folder || mailState.activeFolder) !== dest), (acc, folder, uids) => rustApi.mailMoveMany(acc, folder, dest, uids),
  `vers « ${mailState.folders.find((f) => f.path === dest)?.name || dest} »`);
const archiveMessages = (list: MailMessage[]) => relocate(list, async (acc, folder, uids) => {
  const arch = (await foldersOf(acc)).find((f) => f.specialUse === '\\Archive' || /^archives?$/i.test(f.name));
  if (!arch) { await rustApi.mailCreateFolder(acc, 'Archives'); folderCache.delete(acc); }
  return rustApi.mailMoveMany(acc, folder, arch?.path || 'Archives', uids);
}, 'archivé(s)');
async function markMessages(list: MailMessage[], flag: 'seen' | 'flagged', on: boolean) {
  for (const g of byFolder(list)) {
    try {
      await rustApi.mailFlagMany(g.acc, g.folder, g.list.map((m) => m.uid), flag, on);
      g.list.forEach((m) => { m[flag] = on; });
      if (mailState.selectedMsg && g.list.some((m) => msgKey(m) === msgKey(mailState.selectedMsg!))) mailState.selectedMsg[flag] = on;
    } catch (e) { showToast(String(e)); }
  }
  renderMailView();
}

/** Accounts and folder on screen. */
const shownBoxes = () => (mailState.activeAccountId === '__ALL__' ? mailState.accounts.map((a) => ({ a, folder: 'INBOX' })) : mailState.accounts.filter((a) => a.id === mailState.activeAccountId).map((a) => ({ a, folder: mailState.activeFolder })));
const owned = (a: MailAccount, l: MailMessage[]) => l.map((m) => ({ ...m, accountId: a.id, accountEmail: a.email }));

async function loadOlderMessages() {
  let got = 0;
  for (const { a, folder } of shownBoxes()) {
    const mine = mailState.messages.filter((m) => m.accountId === a.id).map((m) => m.uid);
    if (!mine.length) continue;
    try {
      const l = owned(a, await rustApi.mailFetchOlder(a.id!, folder, Math.min(...mine), 40));
      if (folder !== mailState.activeFolder) return;
      got += l.length;
      mailState.messages.push(...l);
    } catch (e) { showToast(String(e)); got++; }
  }
  mailState.noOlder = !got;
  if (!got) showToast('Il n’y a pas de message plus ancien.');
  renderMailView();
}

async function searchOnServer() {
  const q = mailState.search.trim();
  showToast('Recherche sur le serveur…');
  const list: MailMessage[] = [];
  let failed = '';
  for (const { a, folder } of shownBoxes()) {
    try { list.push(...owned(a, await rustApi.mailSearch(a.id!, folder, q, 200))); } catch (e) { failed = String(e); }
  }
  if (q !== mailState.search.trim()) return;
  if (failed && !list.length) return showToast('Recherche impossible : ' + failed);
  mailState.found = { q, list };
  mailState.picked.clear();
  renderMailView();
  showToast(list.length >= 200 ? 'Les 200 messages les plus récents sont affichés.' : `${list.length} message(s) trouvé(s).`);
}

/** Click on a notification of the system. */
async function openNotified(target: string) {
  const [what, a, b] = target.split('|');
  if (what === 'outbox') { await switchApp('mail'); return openOutbox(); }
  if (what === 'notes') { await switchApp('notes'); return (await openNotes()).openTask(a); }
  if (what === 'calendar') { await switchApp('calendar'); return showDay(a || localIso()); }
  if (what !== 'mail') return;
  await switchApp('mail');
  if (!mailState.accounts.some((x) => x.id === a)) return;
  if (mailState.activeAccountId !== a) { mailState.activeAccountId = a; mailState.folders = []; }
  mailState.activeFolder = 'INBOX';
  mailState.selectedMsg = null;
  mailState.search = '';
  mailState.filter = 'all';
  await refreshMail(!mailState.folders.length);
  if (b) await openMailNow?.(Number(b), a);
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

function openMailSettingsModal(tab: 'accounts' | 'reading' | 'sending' = 'accounts') {
  const box = openModal(`
    <div class="t-between" style="margin-bottom:12px;">
      <h3 style="margin:0;">⚙️ Paramètres de messagerie</h3>
      <button type="button" class="t-btn t-btn-sm" id="mpCl">✕</button>
    </div>
    <div class="tb-tabs" style="margin-bottom:14px;">
      <button type="button" class="tb-tab ${tab === 'accounts' ? 'active' : ''}" data-mpt="accounts">✉️ Mes comptes</button>
      <button type="button" class="tb-tab ${tab === 'sending' ? 'active' : ''}" data-mpt="sending">✍️ Signatures &amp; Envoi</button>
      <button type="button" class="tb-tab ${tab === 'reading' ? 'active' : ''}" data-mpt="reading">👁 Relevé &amp; Lecture</button>
      <button type="button" class="tb-tab" data-mpt="rules">⭐ Règles de tri</button>
    </div>
    <div id="mpBody"></div>
  `);

  box.querySelector('#mpCl')!.addEventListener('click', closeModal);
  box.querySelectorAll<HTMLButtonElement>('[data-mpt]').forEach((b) => b.addEventListener('click', () => (b.dataset.mpt === 'rules' ? openMailRulesModal() : openMailSettingsModal(b.dataset.mpt as any))));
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
        <div><label class="t-label" for="psUndo">Délai pour annuler un envoi</label>
          <select class="t-select" id="psUndo">${[0, 5, 10, 20, 30].map((n) => `<option value="${n}" ${(mailPrefs.undoSendSec ?? 10) === n ? 'selected' : ''}>${n ? `${n} secondes` : 'Aucun, envoyer tout de suite'}</option>`).join('')}</select></div>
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
      mailPrefs.undoSendSec = Number((body.querySelector('#psUndo') as HTMLSelectElement).value);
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
        <label style="display:flex;gap:8px;align-items:center;"><input type="checkbox" id="psNotif" ${mailPrefs.notifyMail !== false ? 'checked' : ''} /> Afficher une notification pour chaque nouveau message (si l’actualisation est automatique)</label>
        <label style="display:flex;gap:8px;align-items:center;"><input type="checkbox" id="psNotifHide" ${mailPrefs.notifyHide ? 'checked' : ''} /> Cacher l’expéditeur et l’objet dans les notifications</label>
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
      mailPrefs.notifyMail = (body.querySelector('#psNotif') as HTMLInputElement).checked;
      mailPrefs.notifyHide = (body.querySelector('#psNotifHide') as HTMLInputElement).checked;
      await rustApi.storeSet('mail_prefs', mailPrefs);
      restartMailAutoCheck();
      renderMailView();
      showToast('Paramètres de lecture enregistrés !');
    });
  }
}

async function executeMailRulesOnCurrentFolder(): Promise<number> {
  const rules = (mailPrefs.rules || []).filter((r) => r.enabled !== false);
  let affected = 0;
  for (const { a, folder } of shownBoxes()) {
    const list = mailState.messages.filter((m) => m.accountId === a.id);
    const r = await applyRules(rules, a.id!, folder, list, mailPrefs);
    dropMessages(list.filter((m) => r.gone.includes(m.uid)));
    affected += r.done;
    if (r.errors.length) showToast(r.errors[0]);
  }
  await saveMailPrefs();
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
      Les règles cochées « nouveaux messages » s’appliquent à l’arrivée dans la boîte de réception, quand Toolityy est ouvert. « Supprimer » met à la corbeille.
    </p>
    <div style="display:flex;flex-direction:column;gap:8px;max-height:38vh;overflow-y:auto;margin-bottom:12px;">
      ${rules.length ? rules.map((r) => `
        <div class="t-between" style="padding:8px 10px;border:1px solid var(--t-border);border-radius:8px;gap:8px;">
          <div style="font-size:0.82rem;">
            Si <strong>${r.field === 'from' ? 'Expéditeur' : r.field === 'subject' ? 'Objet' : 'Message'}</strong> contient <code>${esc(r.keyword)}</code>
            → <strong>${r.action === 'move' ? `📁 Déplacer vers ${esc(r.targetFolder || '')}` : r.action === 'category' ? `🏷️ Catégorie ${esc(r.targetCategory || '')}` : r.action === 'delete' ? '🗑 Supprimer' : '⭐ Marquer Important'}</strong>
          </div>
          <label style="display:flex;gap:5px;align-items:center;font-size:.76rem;white-space:nowrap;"><input type="checkbox" data-auto-rule="${esc(r.id)}" ${isAuto(r) ? 'checked' : ''}/> nouveaux messages</label>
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
      <label style="display:flex;gap:6px;align-items:center;font-size:.8rem;margin-bottom:8px;"><input type="checkbox" id="mrAuto" checked/> L’appliquer automatiquement aux nouveaux messages</label>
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
  actSel.addEventListener('change', () => { (box.querySelector('#mrAuto') as HTMLInputElement).checked = actSel.value !== 'delete'; });
  box.querySelectorAll<HTMLInputElement>('[data-auto-rule]').forEach((c) => c.addEventListener('change', async () => {
    const r = mailPrefs.rules.find((x) => x.id === c.dataset.autoRule);
    if (r) { r.auto = c.checked; await saveMailPrefs(); }
  }));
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
    if (keyword.length < 2) return showToast('Indiquez un mot-clé d’au moins 2 lettres.');
    if (actSel.value === 'move' && mailState.activeAccountId === '__ALL__') return showToast('Choisissez d’abord un compte : un dossier n’existe que dans une boîte.');
    if (!mailPrefs.rules) mailPrefs.rules = [];
    mailPrefs.rules.push({
      id: 'rule_' + Date.now(),
      field: (box.querySelector('#mrField') as HTMLSelectElement).value as MailRule['field'],
      keyword,
      action: actSel.value as MailRule['action'],
      targetFolder: actSel.value === 'move' ? fSel.value : undefined,
      targetCategory: actSel.value === 'category' ? cSel.value : undefined,
      enabled: true,
      auto: (box.querySelector('#mrAuto') as HTMLInputElement).checked,
      accountId: actSel.value === 'move' && mailState.activeAccountId !== '__ALL__' ? mailState.activeAccountId : undefined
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
                <div class="t-muted" style="font-size:0.72rem;">Droit : ${d.permission === 'send_as' ? 'Envoyer en tant que' : d.permission === 'send_on_behalf' ? 'Envoyer de la part de' : 'Adresse notée seulement (ne donne pas accès à la boîte)'}</div>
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
    mailPrefs.delegates.push({ id: 'del_' + Date.now(), name: name || email, email, accountId: realAccount()?.id || '', permission });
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
      <h3 style="margin:0;">📝 Brouillons locaux (${drafts.items().length})</h3>
      <button type="button" class="t-btn t-btn-sm" id="mdrCl">✕</button>
    </div>
    <p class="t-muted" style="font-size:0.78rem;margin:0 0 10px;">Sauvegardés automatiquement pendant votre rédaction pour ne jamais perdre un message.</p>
    <div style="display:flex;flex-direction:column;gap:8px;max-height:55vh;overflow-y:auto;">
      ${drafts.items().length ? drafts.items().map((d) => `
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
    const d = drafts.items().find((x) => x.id === b.dataset.openDraft);
    if (!d) return;
    closeModal();
    openDraft(d);
  }));
  box.querySelectorAll<HTMLButtonElement>('[data-del-draft]').forEach((b) => b.addEventListener('click', async () => {
    const d = drafts.items().find((x) => x.id === b.dataset.delDraft);
    await drafts.commit((l) => l.filter((x) => x.id !== b.dataset.delDraft));
    if (d) showUndoBar(() => 'Brouillon supprimé', 'Annuler', () => void drafts.commit((l) => (l.some((x) => x.id === d.id) ? l : [d, ...l])));
    openDraftsModal();
    renderMailView();
  }));
}

const openDraft = (d: MailDraft) => openComposeModal({
  draftId: d.id, accountId: d.accountId, to: d.to, cc: d.cc, bcc: d.bcc, fromOverride: d.fromOverride, subject: d.subject, initialText: d.body, initialHtml: d.html, plain: d.plain,
  attachmentPaths: [...(d.attachmentPaths || [])], priority: d.priority, requestReadReceipt: d.requestReadReceipt, inReplyTo: d.inReplyTo, references: d.references
});

async function openComposeModal(prefill: { accountId?: string; priority?: string; requestReadReceipt?: boolean; inReplyTo?: string; references?: string; draftId?: string; to?: string; cc?: string; bcc?: string; subject?: string; isReply?: boolean; quote?: string; quoteHtml?: string; quoteHeader?: string; fromOverride?: string; initialText?: string; initialHtml?: string; plain?: boolean; attachmentPaths?: string[] } = {}) {
  if (!mailState.accounts.length) mailState.accounts = await rustApi.mailGetAccounts().catch(() => []);
  let activeAcc = realAccount(prefill.accountId);
  if (!activeAcc) { showToast('Ajoutez d’abord votre adresse e-mail.'); return openAccountModal(); }
  const autoSig = prefill.isReply ? mailPrefs.addSigReply : mailPrefs.addSigNew;

  const draftId = prefill.draftId || ('draft_' + Date.now());
  const sendableDelegates = (mailPrefs.delegates || []).filter((d) => d.permission !== 'read_only');
  const attPaths: string[] = [...(prefill.attachmentPaths || [])];
  // « account|address shown »: the account always exists.
  const fromOptions = [
    ...mailState.accounts.map((a) => ({ v: `${a.id}|`, l: formatAccountLabel(a) })),
    ...sendableDelegates.map((d) => { const val = d.name ? `${d.name} <${d.email}>` : d.email; return { v: `${realAccount(d.accountId)!.id}|${val}`, l: `${val} (${d.permission === 'send_as' ? 'en tant que' : 'de la part de'})` }; })
  ];
  if (prefill.fromOverride && !fromOptions.some((o) => o.v.endsWith(`|${prefill.fromOverride}`))) fromOptions.push({ v: `${activeAcc.id}|${prefill.fromOverride}`, l: prefill.fromOverride });
  const fromNow = (prefill.fromOverride && fromOptions.find((o) => o.v.endsWith(`|${prefill.fromOverride}`))?.v) || `${activeAcc.id}|`;
  const box = openModal(`
    <div class="t-between" style="margin-bottom:10px;"><h3 style="margin:0;">✏️ Nouveau message <span id="mcDraftStatus" class="t-muted" style="font-size:0.72rem;font-weight:500;"></span></h3><button type="button" class="t-btn t-btn-sm" id="mcCl">✕</button></div>
    <datalist id="mcCts">${contactsList.flatMap((c) => emailsOf(c).map((e) => `<option value="${esc(e.value)}">${esc(c.name)}</option>`)).join('')}</datalist>
    <div style="display:flex;flex-direction:column;gap:8px;">
      <div class="t-row" style="gap:8px;align-items:center;">
        <span class="t-muted" style="font-size:0.8rem;min-width:34px;">De :</span>
        <select class="t-select" id="mcFrom" style="flex:1;">
          ${fromOptions.map((o) => `<option value="${esc(o.v)}" ${o.v === fromNow ? 'selected' : ''}>${esc(o.l)}</option>`).join('')}
        </select>
        <select class="t-select" id="mcPrio" style="width:auto;" title="Importance du message">
          <option value="normal">Priorité : Normale</option>
          <option value="high" ${prefill.priority === 'high' ? 'selected' : ''}>🔴 Haute importance</option>
          <option value="low" ${prefill.priority === 'low' ? 'selected' : ''}>🔽 Basse importance</option>
        </select>
      </div>
      <input class="t-input" id="mcTo" list="mcCts" value="${esc(prefill.to || '')}" placeholder="À (destinataire1@exemple.fr, destinataire2@…)" />
      <div class="t-grid-2">
        <input class="t-input" id="mcCc" list="mcCts" value="${esc(prefill.cc || '')}" placeholder="Copie (Cc — facultatif)" />
        <input class="t-input" id="mcBcc" list="mcCts" value="${esc(prefill.bcc || '')}" placeholder="Copie cachée (Cci — facultatif)" />
      </div>
      <input class="t-input" id="mcSub" value="${esc(prefill.subject || '')}" placeholder="Objet de votre message" />
      <div id="mcBody"></div>
      <div class="t-row" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">
        <div class="t-row" style="flex-wrap:wrap;gap:6px;">
          <button type="button" class="t-btn t-btn-sm" id="mcAtt">📎 Joindre des fichiers</button>
          <label style="display:flex;align-items:center;gap:5px;font-size:0.78rem;cursor:pointer;">
            <input type="checkbox" id="mcReceipt" ${prefill.requestReadReceipt ? 'checked' : ''} /> 📩 Accusé de réception
          </label>
        </div>
        <span id="mcAttInfo" class="t-muted" style="font-size:0.78rem;"></span>
      </div>
      <div id="mcAttChips" style="display:flex;flex-wrap:wrap;gap:6px;"></div>
      <div class="t-row" style="justify-content:flex-end;"><button type="button" class="t-btn" id="mcCan">Fermer (garde brouillon)</button><button type="button" class="t-btn" id="mcLater">Envoyer plus tard…</button><button type="button" class="t-btn t-btn-primary" id="mcSend">📤 Envoyer</button></div>
    </div>
  `);
  const from = () => { const v = (box.querySelector('#mcFrom') as HTMLSelectElement).value; const i = v.indexOf('|'); return { accountId: v.slice(0, i), fromOverride: v.slice(i + 1) }; };
  const signature = (a: MailAccount) => (autoSig ? { signatureHtml: a.signatureHtml?.trim() || '', signatureText: a.signature?.trim() || '' } : {});
  const editor = createRichMailEditor(box.querySelector<HTMLElement>('#mcBody')!, {
    html: prefill.initialHtml, text: prefill.initialText, plain: prefill.plain, toast: showToast,
    ...(prefill.draftId ? {} : {
      ...signature(activeAcc),
      quote: prefill.quote || prefill.quoteHtml ? { header: prefill.quoteHeader, html: prefill.quoteHtml, text: prefill.quote } : undefined
    })
  });
  box.querySelector('#mcFrom')!.addEventListener('change', () => {
    const next = realAccount(from().accountId)!;
    if (next.id === activeAcc!.id) return;
    activeAcc = next;
    // The signature belongs to the account.
    const shown = box.querySelector<HTMLElement>('#mcBody [data-sig]');
    if (!shown || editor.isPlain()) { if (autoSig) showToast('Vérifiez la signature : le compte d’envoi a changé.'); return; }
    const s = signature(next);
    shown.innerHTML = s.signatureHtml ? sanitizeRichHtml(s.signatureHtml) : esc(s.signatureText || '').replace(/\n/g, '<br>');
    shown.dispatchEvent(new Event('input', { bubbles: true }));
  });
  composeAttach = (paths) => { attPaths.push(...paths); renderAttChips(); };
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

  let savedDraft = '';
  let gone = false; // the editor no longer exists
  const saveDraftNow = async () => {
    if (gone || !box.querySelector('#mcBody')) return;
    const to = (box.querySelector('#mcTo') as HTMLInputElement)?.value.trim() || '';
    const sub = (box.querySelector('#mcSub') as HTMLInputElement)?.value.trim() || '';
    const own = editor.ownText();
    if (!to && !sub && !own.trim() && !attPaths.length && !box.querySelector('#mcBody img')) return;
    const draft: MailDraft = {
      id: draftId,
      accountId: from().accountId,
      to,
      cc: (box.querySelector('#mcCc') as HTMLInputElement)?.value.trim() || '',
      bcc: (box.querySelector('#mcBcc') as HTMLInputElement)?.value.trim() || '',
      fromOverride: from().fromOverride,
      inReplyTo: prefill.inReplyTo,
      references: prefill.references,
      priority: (box.querySelector('#mcPrio') as HTMLSelectElement)?.value || 'normal',
      requestReadReceipt: Boolean((box.querySelector('#mcReceipt') as HTMLInputElement)?.checked),
      subject: sub,
      body: '',
      attachmentPaths: [...attPaths],
      updatedAt: new Date().toISOString()
    };
    const print = JSON.stringify({ ...draft, updatedAt: '', body: editor.revision() });
    if (print === savedDraft) return;
    const content = editor.getDraft();
    Object.assign(draft, { body: content.text, html: content.html, plain: content.plain });
    if (await drafts.commit((l) => [draft, ...l.filter((x) => x.id !== draftId)]) === null) throw new Error('draft');
    savedDraft = print;
    const st = box.querySelector('#mcDraftStatus');
    if (st) st.textContent = '• Brouillon enregistré';
  };
  const draftTimer = window.setInterval(() => void saveDraftNow().catch(() => {}), 2500);
  // Also with Escape or a click outside. The fields are read before the first await.
  onModalClose = () => {
    window.clearInterval(draftTimer);
    composeAttach = null;
    void saveDraftNow().catch(() => showToast('Le brouillon n’a pas pu être enregistré.'));
    gone = true;
    editor.destroy();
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
    composeAttach = null;
    window.clearInterval(draftTimer);
    gone = true;
    editor.destroy();
    closeModal();
  };
  box.querySelector('#mcLater')!.addEventListener('click', async () => {
    const at = await askTime();
    if (at && sendBtn.isConnected) void send(at);
  });
  sendBtn.addEventListener('click', () => void send());
  const send = async (at?: number) => {
    if (sendBtn.disabled) return;
    const field = (id: string) => (box.querySelector(id) as HTMLInputElement).value;
    if (!field('#mcTo').trim()) return showToast('Indiquez au moins un destinataire.');
    // One click, one message: also while the question below is on screen.
    sendBtn.disabled = true;
    if (!attPaths.length && /(pi[eè]ce\s*jointe|ci-?joint|fichier\s*joint|attach(ed|ment))/i.test(`${field('#mcSub')} ${editor.ownText()}`)) {
      const go = await confirm('Vous mentionnez une pièce jointe mais aucun fichier n’est attaché. Envoyer quand même ?');
      if (!sendBtn.isConnected) return;
      if (!go) { sendBtn.disabled = false; return; }
    }
    const to = field('#mcTo').trim();
    const content = editor.getValue();
    const subject = field('#mcSub').trim() || '(Sans objet)';
    // The images go inside the HTML up to the engine, which makes parts of them.
    const html = content.inlineImages.reduce((h, i) => h.split(`cid:${i.cid}`).join(`data:${i.mime};base64,${i.base64}`), content.html);
    const payload = {
      to,
      cc: (box.querySelector('#mcCc') as HTMLInputElement).value.trim(),
      bcc: (box.querySelector('#mcBcc') as HTMLInputElement).value.trim(),
      fromOverride: from().fromOverride,
      inReplyTo: prefill.inReplyTo,
      references: prefill.references,
      priority: (box.querySelector('#mcPrio') as HTMLSelectElement).value,
      requestReadReceipt: (box.querySelector('#mcReceipt') as HTMLInputElement).checked,
      subject,
      text: content.text,
      html,
      attachmentPaths: [...attPaths]
    };
    try {
      // Kept on the disk before anything is said: the draft can go.
      await sendMail(from().accountId, payload, { at });
      closeSent();
      await drafts.commit((l) => l.filter((x) => x.id !== draftId));
      renderMailView();
    } catch (e) {
      showToast(String(e));
      if (sendBtn.isConnected) sendBtn.disabled = false;
    }
  };
}
let composeAttach: ((paths: string[]) => void) | null = null;

// =========================================================================
// 4. CONTACTS, NOTES & TÂCHES
// =========================================================================
function openContacts(): Promise<ContactsController> {
  return contactsPage ||= mountContacts(document.getElementById('view-contacts')!, {
    io: contactsIo,
    toast: showToast,
    pickFile: async () => {
      const p = await rustApi.pickFile([{ name: 'Contacts (.csv, .vcf)', extensions: ['csv', 'vcf'] }]);
      if (!p[0]) return null;
      const f = await rustApi.readFileDirect(p[0]);
      return { name: f.name, bytes: base64ToUint8(f.base64) };
    },
    saveFile: desktopDownloadBlob,
    composeMail: (to) => { void switchApp('mail').then(() => openComposeModal({ to })); },
    offerBirthdays: async (list) => {
      const known = new Set(calendarEvents().map((e) => e.id));
      const add = list.filter((b) => !known.has(`bday_${b.contactId}`)).map((b) => ({ id: `bday_${b.contactId}`, title: `Anniversaire de ${b.name}`, date: b.date, time: '', allDay: true, color: b.color, rrule: 'FREQ=YEARLY' }));
      if (!add.length) return showToast('Les anniversaires sont déjà dans l’agenda.');
      if (!await confirm(`Ajouter ${add.length} anniversaire${add.length > 1 ? 's' : ''} à l’agenda, chaque année ?`)) return;
      if (await changeEvents((l) => [...l, ...add.filter((a) => !l.some((e) => e.id === a.id))])) showToast('Anniversaires ajoutés à l’agenda.');
    },
    onChange: (l) => { contactsList = l; }
  }).then((c) => (contactsCtrl = c));
}
function openNotes(): Promise<NotesTasksController> {
  return notesPage ||= mountNotesTasks(document.getElementById('view-notes')!, {
    notes: notesIo,
    tasks: tasksIo,
    toast: showToast,
    saveFile: desktopDownloadBlob,
    openLink: (url) => { void rustApi.openExternal(url); },
    onNotesChange: (l) => { notesList = l; },
    onTasksChange: (l) => { tasksList = l; }
  }).then((c) => (notesCtrl = c));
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
  const osChoiceBtn = isWin ? '🔲 Choisir dans Windows' : '⚙️ Choisir sur ce système';
  const osTitleIcon = isWin ? '🔲' : '⚙️';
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
            <button type="button" class="t-btn" id="sAddFont">➕ Ajouter ma police (.ttf, .otf)</button>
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
                <button type="button" class="t-btn ${themeChoice(appSettings) === 'light' ? 't-btn-primary' : ''}" id="sThmLight">☀️ Clair</button>
                <button type="button" class="t-btn ${themeChoice(appSettings) === 'dark' ? 't-btn-primary' : ''}" id="sThmDark">🌙 Sombre</button>
                <button type="button" class="t-btn ${getActiveTheme() === 'girly' ? 't-btn-primary' : ''}" id="sThmGirly">💖 Ultra Girly</button>
                <button type="button" class="t-btn ${themeChoice(appSettings) === 'system' ? 't-btn-primary' : ''}" id="sThmSystem">🖥️ Comme le système</button>
                <button type="button" class="t-btn" id="sWeb">🌐 Site toolityy.com</button>
              </div>
            </div>
          </div>
        </div>

        <!-- BACKUP & RESTORE (ZERO APPDATA JARGON!) -->
        <div class="t-card">
          <h3 style="margin:0 0 8px;">💾 Sauvegarder mes données</h3>
          <p class="t-muted" style="margin:0 0 12px;line-height:1.5;">Copie de vos contacts, rendez-vous, notes, tâches, réglages, comptes e-mail avec leurs signatures, brouillons et messages en attente (sans leurs pièces jointes).</p>
          <p class="t-muted" style="margin:0 0 12px;line-height:1.5;"><strong>Pas inclus :</strong> les mots de passe, le coffre (il a sa propre sauvegarde dans la Boîte à outils), les accès aux agendas en ligne, vos messages restés sur le serveur et vos fichiers. Ce fichier n’est pas chiffré : gardez-le en lieu sûr.</p>
          <div class="t-row">
            <button type="button" class="t-btn t-btn-primary" id="sBkpExp">⬇ Faire une sauvegarde</button>
            <button type="button" class="t-btn" id="sBkpImp">⬆ Restaurer une sauvegarde</button>
          </div>
        </div>
      </div>

      <!-- VERSION HISTORY -->
      <div class="t-card" id="sVersions"></div>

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

  void import('./apps/versionHistory').then((m) => m.mountVersionHistory(v.querySelector('#sVersions')!, {
    showToast,
    openPath: async (p) => { await routeOpenedFile(await rustApi.readFileDirect(p)); }
  }));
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
  v.querySelector('#sAddFont')!.addEventListener('click', async () => {
    const [p] = await rustApi.pickFile([{ name: 'Polices', extensions: ['ttf', 'otf'] }]);
    if (!p) return;
    try { await rustApi.fontsImport(p); preloadCachedFonts(); showToast('Police ajoutée : elle est dans « Mes polices ».'); void renderSettingsView(); }
    catch (e) { showToast('Cette police n’a pas pu être ajoutée : ' + String(e)); }
  });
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
  v.querySelector('#sThmSystem')!.addEventListener('click', () => applyThemeSelection('system'));
  v.querySelector('#sThmLight')!.addEventListener('click', () => applyThemeSelection('light'));
  v.querySelector('#sThmDark')!.addEventListener('click', () => applyThemeSelection('dark'));
  v.querySelector('#sThmGirly')!.addEventListener('click', () => applyThemeSelection('girly'));
  v.querySelector('#sWeb')!.addEventListener('click', () => rustApi.openExternal('https://toolityy.com'));
  v.querySelector('#sBkpExp')!.addEventListener('click', async () => {
    const p = await rustApi.saveFilePath(`Sauvegarde-Toolityy-${new Date().toISOString().slice(0, 10)}.json`, [{ name: 'Sauvegarde Toolityy', extensions: ['json'] }]);
    if (!p) return;
    try { await rustApi.exportBackup(p); showToast('Sauvegarde enregistrée !'); } catch (e) { showToast('Sauvegarde impossible : ' + String(e)); }
  });
  v.querySelector('#sBkpImp')!.addEventListener('click', async () => {
    const p = await rustApi.pickFile([{ name: 'Sauvegarde Toolityy', extensions: ['json'] }]);
    if (!p[0]) return;
    try {
      const b = await rustApi.checkBackup(p[0]);
      const date = b.exportedAt ? new Date(b.exportedAt).toLocaleString('fr-FR') : 'date inconnue';
      const content = b.content.map(([k, n]) => `• ${k} : ${n}`).join('\n');
      if (!await confirm(`Sauvegarde du ${date} :\n\n${content}\n\nCes données remplaceront celles de cet ordinateur. Une copie des données actuelles est gardée avant. Continuer ?`)) return;
      const safe = await rustApi.importBackup(p[0]);
      await loadUserData();
      await reloadCalendar();
      void emit('data-restored');
      applySuiteLanguage(appSettings.lang || 'fr');
      applyAppearance();
      openModal(`<h3 style="margin:0 0 10px;">Sauvegarde restaurée</h3><p>Vos anciennes données sont gardées ici :</p><p style="user-select:text;overflow-wrap:anywhere;"><code>${esc(safe)}</code></p>
        <p>Les mots de passe des comptes e-mail ne sont jamais dans une sauvegarde : tapez-les de nouveau dans la messagerie pour les comptes ajoutés.</p>`);
      void refreshMail(true);
      renderSettingsView();
    } catch (e) { showToast(String(e)); }
  });
}

// =========================================================================
// BOOTSTRAP
// =========================================================================
/** Read at startup and after a restoration. */
async function loadUserData() {
  const list = async <T>(key: string): Promise<T[]> => { const v = await rustApi.storeGet<T[]>(key, []).catch(() => []); return Array.isArray(v) ? v : []; };
  const [ct, nt, tk, st, mp, ob] = await Promise.all([
    list<Contact>('contacts'), list<Note>('notes'), list<Task>('tasks'),
    rustApi.storeGet<AppSettings | null>('settings', null).catch(() => null),
    rustApi.storeGet<MailPrefs | null>('mail_prefs', null).catch(() => null),
    list<OldOutboxItem>('mail_outbox')
  ]);
  contactsList = ct;
  notesList = nt.filter((n) => !n.deletedAt);
  tasksList = tk;
  mailOutbox = ob;
  appSettings = { dark: false, textSize: 'normal', autoCheckUpdates: true, autoDownloadFonts: true, lang: 'fr', ...(st || {}) };
  mailPrefs = { ...mailPrefs, ...(mp || {}) };
  mailPrefs.categories = migrateCategories(mailPrefs.categories);
  mailPrefs.rules = Array.isArray(mailPrefs.rules) ? mailPrefs.rules : [];
  if (!mailPrefs.imageBlockDefaultApplied) {
    // Older versions saved "false" as a default nobody had chosen.
    mailPrefs.blockRemoteImages = true;
    mailPrefs.imageBlockDefaultApplied = true;
  }
  await Promise.all([drafts.reload(), contactsCtrl?.reload(), notesCtrl?.reload()]);
}

(async () => {
  try {
    await loadUserData();
  } catch (err) {
    console.warn('Bootstrap store load fallback:', err);
  }
  await initCalendar({
    openModal, closeModal, showToast, mainWindow,
    save: desktopDownloadBlob,
    isVisible: () => currentAppId === 'calendar',
    changed: () => { if (currentAppId === 'home') void renderHomeView(); }
  }).catch((err) => console.warn('Calendar:', err));
  await initMailQueue({
    openModal, closeModal, showToast, mainWindow,
    undoSeconds: () => mailPrefs.undoSendSec ?? 10,
    accountFor: (id) => realAccount(id)?.id || '',
    accountName: (id) => mailState.accounts.find((a) => a.id === id)?.email || 'compte supprimé',
    isVisible: () => currentAppId === 'mail',
    oldItems: () => mailOutbox,
    dropOld: async (id) => {
      const list = await rustApi.storeGet<OldOutboxItem[]>('mail_outbox', []);
      mailOutbox = (Array.isArray(list) ? list : []).filter((x) => x.id !== id);
      await rustApi.storeSet('mail_outbox', mailOutbox);
    },
    takeBack: async (it) => {
      const p = it.payload;
      const acc = realAccount(it.accountId);
      const draft: MailDraft = {
        id: 'draft_' + Date.now(), accountId: acc?.id || '', to: p.to, cc: p.cc || '', bcc: p.bcc || '', fromOverride: p.fromOverride || '',
        priority: p.priority || 'normal', requestReadReceipt: Boolean(p.requestReadReceipt), subject: p.subject,
        // The signature is already in the message: a draft never adds it again.
        body: p.text, html: p.html, plain: !p.html, attachmentPaths: p.attachmentPaths || [], updatedAt: new Date().toISOString(), inReplyTo: p.inReplyTo, references: p.references
      };
      if (await drafts.commit((l) => [draft, ...l]) === null) throw new Error('Le brouillon n’a pas pu être enregistré : le message reste dans la boîte d’envoi.');
      if (currentAppId !== 'mail') await switchApp('mail');
      void openDraft(draft);
    },
    changed: () => { if (currentAppId === 'mail') renderMailView(); },
    sent: () => { if (currentAppId === 'mail') void refreshMail(false, true); }
  }).catch((err) => console.warn('Mail queue:', err));
  drafts.subscribe(() => { const n = document.querySelector('#mOpenDraftsBtn .mail-side-count'); if (n) n.textContent = String(drafts.items().length); });
  // Another window has saved: the copies used by the search and the mail follow.
  const follow = <T,>(key: string, io: { onExternalChange?(cb: () => void): unknown }, put: (l: T[]) => void) => io.onExternalChange?.(async () => { const l = await rustApi.storeGet<T[] | null>(key, null).catch(() => null); if (Array.isArray(l)) put(l); });
  follow<Contact>('contacts', contactsIo, (l) => { contactsList = l; });
  follow<Note>('notes', notesIo, (l) => { notesList = l.filter((n) => !n.deletedAt); });
  follow<Task>('tasks', tasksIo, (l) => { tasksList = l; });
  if (mainWindow) startTaskReminders(tasksIo, (task) => { showToast('Rappel : ' + task.title); void rustApi.notifyShow('Tâche à faire', task.title, 'notes|' + task.id).catch(() => {}); });
  void listen('data-restored', async () => { await loadUserData(); await reloadCalendar(); applyAppearance(); }).catch(() => {});
  installTranslatedContextMenu();
  applySuiteLanguage(appSettings.lang || 'fr');
  applyAppearance();
  watchSystemTheme(() => { if (appSettings.followSystem) void applyThemeSelection('system'); });
  if (mainWindow && isTauriRuntime()) void rememberWindow({ load: () => rustApi.storeGet<unknown>('window_state', null), save: (p) => rustApi.storeSet('window_state', p) }).catch(() => {});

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
      { label: 'Sauvegarde automatique de dossiers', cat: 'Boîte à outils', keywords: 'sauvegarde automatique backup copie dossier disque externe restaurer', run: () => { void switchApp('toolbox').then(() => toolboxCtrl?.openTab('backup')); } },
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
      { label: '🎹 Toolityy DAW — Beatmaker, Synthé & Enregistreur Vocal', cat: 'Action', keywords: 'daw musique beatmaker sequenceur rec micro voix guitare synth wav', run: () => { openDaw(); } },
      { label: 'Catalogue Photo & Retouche en bloc (Lightroom)', cat: 'Action', keywords: 'photo lightroom catalogue retouche lot raw export webp jpeg', run: () => switchApp('photos') },
      { label: 'Vérifier les mises à jour Toolityy Suite', cat: 'Action', keywords: 'update mise a jour version nouvelle telecharger', run: () => { switchApp('settings'); window.setTimeout(() => document.getElementById('sCheckUpd')?.click(), 60); } },
      { label: 'Démarrer / Pause Minuteur Focus (25 min)', cat: 'Action', keywords: 'focus pomodoro timer chrono', run: () => toggleFocusTimer() },
      ...recents.slice(0, 8).map((r) => ({
        label: r.name,
        cat: 'Fichier récent',
        keywords: `${r.name} ${r.path}`,
        run: async () => { await routeOpenedFile(await rustApi.readFileDirect(r.path)).catch(() => showToast('Fichier introuvable.')); }
      })),
      ...contactsList.map((c) => ({
        label: `${c.name}${c.email ? ` (${c.email})` : ''}`,
        cat: 'Contact',
        keywords: `${c.company || ''} ${[...emailsOf(c), ...phonesOf(c)].map((x) => x.value).join(' ')}`,
        run: () => { if (c.email) { void switchApp('mail').then(() => openComposeModal({ to: c.email })); } else { switchApp('contacts'); } }
      })),
      ...expandEvents(calendarEvents(), localIso(new Date(Date.now() - 7 * 86400000)), localIso(new Date(Date.now() + 180 * 86400000))).slice(0, 1500).map((o) => ({
        label: `${o.ev.title} — ${new Date(`${o.start.slice(0, 10)}T12:00:00`).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' })}${o.allDay ? '' : ` ${o.start.slice(11, 16)}`}`,
        cat: 'Rendez-vous',
        keywords: `${o.ev.location || ''} ${o.ev.notes || ''}`,
        run: () => { void switchApp('calendar').then(() => { showDay(o.start.slice(0, 10)); openEvent(o); }); }
      })),
      ...tasksList.filter((t) => !t.done).map((t) => ({ label: t.title, cat: 'Tâche', keywords: 'a faire', run: () => { void switchApp('notes').then(openNotes).then((n) => n.openTask(t.id)); } })),
      ...notesList.map((n) => ({
        label: n.title || 'Note sans titre',
        cat: 'Note',
        keywords: `${n.title} ${n.body}`,
        run: () => { void switchApp('notes').then(openNotes).then((p) => p.openNote(n.id)); }
      }))
    ];

    const box = openModal(`
      <div>
        <div class="t-between" style="margin-bottom:8px;">
          <strong style="font-size:0.95rem;">⚡ Recherche rapide &amp; Commandes (Ctrl+K)</strong>
          <button type="button" class="t-btn t-btn-sm" id="cmdCl">Echap</button>
        </div>
        <input class="t-input" id="cmdInp" placeholder="Tapez une appli, un outil, un fichier récent, un contact, un rendez-vous, une tâche…" />
        <div class="t365-cmd-list" id="cmdList"></div>
      </div>
    `);

    const inp = box.querySelector('#cmdInp') as HTMLInputElement;
    const listEl = box.querySelector('#cmdList') as HTMLElement;
    let selIdx = 0;
    let shown: CmdItem[] = [];
    const text = new Map<CmdItem, string>();

    const renderList = () => {
      const words = norm(inp.value).split(' ').filter(Boolean);
      // Every word, in any order, without accents; titles first.
      const hits = words.length ? cmds.filter((c) => { text.has(c) || text.set(c, norm(`${c.label} ${c.cat} ${c.keywords}`)); return words.every((w) => text.get(c)!.includes(w)); }) : cmds;
      const top = (c: CmdItem) => words.every((w) => norm(c.label).includes(w));
      shown = (words.length ? [...hits.filter(top), ...hits.filter((c) => !top(c))] : hits).slice(0, 14);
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

  // The native window receives the files itself: the page only gets their paths.
  bindFileDrops({
    ignore: () => currentAppId === 'explorer' || currentAppId === 'drop',
    overlay: (on) => dropOverlay.classList.toggle('visible', on),
    attach: () => composeAttach,
    open: async (path) => { await routeOpenedFile(await rustApi.readFileDirect(path)); },
    showToast
  });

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
    // Already taken by a page (photo, PDF…).
    if (e.defaultPrevented) { dragDepth = 0; dropOverlay.classList.remove('visible'); return; }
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
