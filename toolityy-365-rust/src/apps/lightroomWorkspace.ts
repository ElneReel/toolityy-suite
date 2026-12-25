import {
  isTauriRuntime,
  PhotoBatchJob,
  PhotoDirListing,
  PhotoExplorerRoot,
  PhotoFileEntry,
  rustApi,
} from '../api/tauriBridge';
import { computeHistogram } from './gimpEngine';
import {
  applyPresetToRecipe,
  base64ToBytes,
  bytesToBase64,
  CatalogFilterOptions,
  COLOR_LABELS,
  ColorLabel,
  computeAutoToneRecipe,
  computeCatalogStats,
  createEmptyCatalog,
  defaultRecipe,
  defaultSyncMask,
  DevelopPreset,
  DevelopRecipe,
  DevelopSyncMask,
  encodeUncompressedImage,
  extractRawPreview,
  filterAndSortCatalog,
  FlagStatus,
  formatBatchOutputName,
  hasDevelopEdits,
  LIGHTROOM_PRESETS,
  normalizeRecipe,
  PhotoCatalogRecord,
  PhotoCatalogState,
  PhotoCollection,
  renderDevelopedCanvas,
  reserveFreeName,
  syncRecipeWithMask,
  geometryOnly,
  mirrorRecipe,
  turnRecipe,
} from './lightroomEngine';
import { askCrop } from './photoCrop';
import { pdfPlacement, readExif, writeExif, type PdfPage } from './photoExif';
import { openMergeDialog } from './photoMergeDialog';

const CATALOG_STORE_KEY = 'photo_lightroom_catalog_v1';
const RAW_EXTS = ['cr2', 'cr3', 'nef', 'arw', 'dng', 'raf', 'orf', 'rw2', 'pef', 'srw'];
/** Formats the web view cannot decode: the Rust engine converts them first. */
const RUST_ONLY_EXTS = ['tif', 'tiff', 'tga', 'heic', 'heif'];
const MAX_DIR_ITEMS = 1500;

/** Sample or imported photo that has no file on disk. */
const isVirtualPath = (p: string) => p.startsWith('demo://') || p.startsWith('mem://');

export type LightroomTabMode = 'library' | 'develop' | 'batch';
export type LibrarySubView = 'grid' | 'loupe' | 'compare';

export interface LightroomWorkspaceCallbacks {
  showToast: (m: string) => void;
  /** false: cancelled or failed, and already reported to the user. */
  downloadBlob: (b: Blob, n: string) => Promise<boolean | void>;
  onSendToStudio: (canvas: HTMLCanvasElement, name: string, path: string | null) => void;
  onSendToViewer: (path: string, name: string, base64DataUri?: string) => void;
  onTitleChange: (title: string) => void;
}

export interface LightroomWorkspaceController {
  setTab(mode: LightroomTabMode): void;
  openExternalPath(path: string, name: string, dataUrl?: string): Promise<void>;
  handleKeydown(e: KeyboardEvent): boolean;
  getFocusedRecipe(): DevelopRecipe | null;
  getFocusedItem(): PhotoCatalogRecord | null;
  /** Full resolution pixels of a file the web view cannot decode itself (TIFF, TGA, RAW). */
  decodeFile(path: string, name: string): Promise<HTMLCanvasElement>;
}

function esc(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function fmtBytes(n: number): string {
  if (!n || n <= 0) return '0 o';
  if (n < 1024) return `${n} o`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} Ko`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} Mo`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} Go`;
}

function dirnameOf(p: string): string {
  const idx = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  if (idx < 0) return '';
  if (idx === 0 && p.startsWith('/')) return '/';
  const dir = p.slice(0, idx);
  return dir.endsWith(':') ? `${dir}\\` : dir;
}

function joinPath(dir: string, child: string): string {
  if (!dir) return child;
  const sep = dir.includes('/') && !dir.includes('\\') ? '/' : '\\';
  return dir.endsWith(sep) ? `${dir}${child}` : `${dir}${sep}${child}`;
}

function svgIcon(inner: string, sz = 15): string {
  return `<svg width="${sz}" height="${sz}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
}

const ICONS = {
  folder: svgIcon('<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>', 14),
  drive: svgIcon('<rect x="2" y="13" width="20" height="7" rx="2"/><path d="M5 13V6a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v7"/><circle cx="17" cy="16.5" r="0.8"/>', 14),
  image: svgIcon('<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>', 14),
  up: svgIcon('<path d="M12 19V5"/><polyline points="5 12 12 5 19 12"/>', 13),
  refresh: svgIcon('<polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>', 13),
  grid: svgIcon('<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/>', 14),
  loupe: svgIcon('<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="11" cy="11" r="3"/><path d="M16 16l-2.5-2.5"/>', 14),
  compare: svgIcon('<rect x="3" y="4" width="8" height="16" rx="1.5"/><rect x="13" y="4" width="8" height="16" rx="1.5"/>', 14),
  copy: svgIcon('<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>', 13),
  sync: svgIcon('<polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>', 13),
  split: svgIcon('<line x1="12" y1="3" x2="12" y2="21"/><rect x="3" y="5" width="18" height="14" rx="2"/>', 14),
  check: svgIcon('<polyline points="20 6 9 17 4 12"/>', 12),
  reject: svgIcon('<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>', 12),
  batch: svgIcon('<path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/>', 14),
};

/**
 * Generates clean procedural sample photographs for web/browser preview mode
 * so users & automated QA can exercise Library, Develop & Batch without local FS.
 */
function buildBrowserDemoPhotos(): { records: PhotoCatalogRecord[]; previews: Map<string, string> } {
  const defs = [
    { name: 'Portrait_Atelier_01.jpg', ext: 'jpg', w: 960, h: 1200, cam: 'Sony A7 IV · 85mm', iso: 'ISO 100', f: 'f/1.8', sh: '1/250 s', fl: '85 mm', pal: ['#f3ece6', '#c8a38f', '#6d4c3d'], rating: 5 as const, flag: 'pick' as FlagStatus, color: 'purple' as ColorLabel, tags: ['portrait', 'studio', 'nude'] },
    { name: 'Cimes_Dorees_Alpes.jpg', ext: 'jpg', w: 1280, h: 854, cam: 'Canon EOS R5 · 24-70mm', iso: 'ISO 160', f: 'f/8.0', sh: '1/500 s', fl: '35 mm', pal: ['#1c2838', '#d99559', '#f5e7d6'], rating: 4 as const, flag: 'pick' as FlagStatus, color: 'yellow' as ColorLabel, tags: ['paysage', 'montagne'] },
    { name: 'Architecture_Pierre.png', ext: 'png', w: 1200, h: 900, cam: 'Fujifilm X-T5 · 23mm', iso: 'ISO 200', f: 'f/4.0', sh: '1/320 s', fl: '23 mm', pal: ['#ebe6de', '#9c9286', '#3d3732'], rating: 4 as const, flag: 'none' as FlagStatus, color: 'none' as ColorLabel, tags: ['architecture', 'minimal'] },
    { name: 'Foret_Sauge_Matin.webp', ext: 'webp', w: 1280, h: 854, cam: 'Nikon Z7 II · 50mm', iso: 'ISO 400', f: 'f/2.8', sh: '1/125 s', fl: '50 mm', pal: ['#1e3028', '#5e826b', '#cfe0d4'], rating: 3 as const, flag: 'none' as FlagStatus, color: 'green' as ColorLabel, tags: ['nature', 'matin'] },
    { name: 'Studio_Mode_Warm.jpg', ext: 'jpg', w: 1000, h: 1250, cam: 'Sony A7 IV · 50mm', iso: 'ISO 125', f: 'f/2.2', sh: '1/400 s', fl: '50 mm', pal: ['#efe5dc', '#b88573', '#2e2421'], rating: 5 as const, flag: 'pick' as FlagStatus, color: 'red' as ColorLabel, tags: ['mode', 'editorial'] },
    { name: 'Littoral_Ardoise.tiff', ext: 'tiff', w: 1280, h: 720, cam: 'Leica Q3 · 28mm', iso: 'ISO 100', f: 'f/5.6', sh: '1/800 s', fl: '28 mm', pal: ['#223240', '#557496', '#dce5ee'], rating: 2 as const, flag: 'reject' as FlagStatus, color: 'blue' as ColorLabel, tags: ['mer', 'horizon'] },
  ];

  const previews = new Map<string, string>();
  const records: PhotoCatalogRecord[] = defs.map((d, idx) => {
    const c = document.createElement('canvas');
    c.width = d.w;
    c.height = d.h;
    const ctx = c.getContext('2d')!;
    const grd = ctx.createLinearGradient(0, 0, d.w * 0.85, d.h);
    grd.addColorStop(0, d.pal[0]);
    grd.addColorStop(0.52, d.pal[1]);
    grd.addColorStop(1, d.pal[2]);
    ctx.fillStyle = grd;
    ctx.fillRect(0, 0, d.w, d.h);

    // Light editorial compositional geometry
    ctx.save();
    ctx.globalAlpha = 0.28;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(d.w * (0.28 + (idx % 3) * 0.2), d.h * 0.34, Math.min(d.w, d.h) * 0.26, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 0.16;
    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.moveTo(0, d.h * 0.72);
    ctx.quadraticCurveTo(d.w * 0.45, d.h * (0.52 + (idx % 2) * 0.12), d.w, d.h * 0.68);
    ctx.lineTo(d.w, d.h);
    ctx.lineTo(0, d.h);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    const dataUrl = c.toDataURL('image/jpeg', 0.86);
    const vPath = `demo://Studio/${d.name}`;
    previews.set(vPath, dataUrl);
    return {
      path: vPath,
      name: d.name,
      ext: d.ext,
      size: Math.round((d.w * d.h * 0.32) + idx * 142000),
      width: d.w,
      height: d.h,
      modifiedTs: Math.floor(Date.now() / 1000) - idx * 86400,
      camera: d.cam,
      dateTaken: `2026:12:0${6 - idx} 14:2${idx}:00`,
      iso: d.iso,
      fNumber: d.f,
      shutter: d.sh,
      focalLength: d.fl,
      rating: d.rating,
      flag: d.flag,
      color: d.color,
      tags: d.tags,
      collections: idx === 0 || idx === 4 ? ['col_client'] : idx === 1 ? ['col_social'] : [],
      recipe: idx === 4 ? applyPresetToRecipe(LIGHTROOM_PRESETS[1]) : defaultRecipe(),
      updatedAt: new Date().toISOString(),
    };
  });

  return { records, previews };
}

export function mountLightroomWorkspace(
  host: HTMLElement,
  callbacks: LightroomWorkspaceCallbacks
): LightroomWorkspaceController {
  const { showToast, downloadBlob, onSendToStudio, onSendToViewer, onTitleChange } = callbacks;

  let activeTab: LightroomTabMode = 'library';
  let subView: LibrarySubView = 'grid';
  let catalog: PhotoCatalogState = createEmptyCatalog();
  let roots: PhotoExplorerRoot[] = [];
  let currentListing: PhotoDirListing | null = null;
  let currentDir = '';
  let includeSubfolders = false;
  let catalogScope: 'folder' | 'global' = 'folder';
  let loadingDir = false;

  // Browser virtual files + decoded caches
  const thumbCache = new Map<string, string>();
  const previewSourceCache = new Map<string, HTMLCanvasElement>();
  const sourceLoads = new Map<string, Promise<HTMLCanvasElement>>();
  let thumbQueueActive = false;
  let thumbWanted: string[] = [];
  const thumbFailed = new Set<string>();
  let rawNoticeShown = false;

  // Selection & Focus state
  let selectedPaths = new Set<string>();
  let focusedPath: string | null = null;
  let compareSecondPath: string | null = null;
  let lastClickedIndex = -1;
  let thumbGridSize = 185;

  // Clipboard & Before/After state
  let copiedRecipe: DevelopRecipe | null = null;
  let splitBeforeAfter = false;
  let splitRatio = 0.5;
  let showOriginalHold = false;
  let devZoom: 'fit' | number = 'fit';

  // Filter options
  const filters: CatalogFilterOptions = {
    search: '',
    minRating: 0,
    flag: 'all',
    color: 'all',
    format: 'all',
    collectionId: 'all',
    onlyEdited: false,
    sortBy: 'name',
    sortDir: 'asc',
  };

  // Batch conversion state
  let batchRunning = false;
  let batchCancelRequested = false;
  let batchSourceMode: 'selection' | 'picks' | 'filtered' = 'selection';
  let batchOutDir = '';
  let batchOutDirChosen = false;
  let batchFormat = 'webp';
  let batchQuality = 90;
  let batchResizeMode: 'orig' | 'maxEdge' | 'scale' | 'exact' = 'orig';
  let batchMaxEdge = 2048;
  let batchScalePct = 50;
  let batchExactW = 1920;
  let batchExactH = 1080;
  let batchApplyDevelop = true;
  let batchStripExif = true;
  let batchOverwrite = false;
  let batchNameTpl = '{name}_export';
  let batchWatermark = '';
  let batchWatermarkPos: 'br' | 'bl' | 'center' = 'br';
  let batchLastSummary = '';

  // Until the saved catalogue has been read, writing would replace it with an empty one.
  let catalogReady = false;
  let saveErrorShown = false;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  function saveCatalogNow() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    // Photos dropped in from memory cannot be found again after a restart.
    const records = Object.fromEntries(Object.entries(catalog.records).filter(([p]) => !p.startsWith('mem://')));
    rustApi.storeSet(CATALOG_STORE_KEY, { ...catalog, records }).catch((e) => {
      if (!isTauriRuntime() || saveErrorShown) return;
      saveErrorShown = true;
      showToast('Le catalogue photo n’a pas pu être enregistré : ' + (e?.message || e));
    });
  }
  function scheduleCatalogSave() {
    if (!catalogReady) return;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(saveCatalogNow, 600);
  }
  window.addEventListener('beforeunload', () => { if (saveTimer) saveCatalogNow(); });

  // Undo / redo of the develop settings (one entry = one user action, on one or many photos)
  type RecipeChange = { path: string; recipe: DevelopRecipe }[];
  let recipeUndo: RecipeChange[] = [];
  let recipeRedo: RecipeChange[] = [];
  let sliderGesture = false;

  const captureRecipes = (paths: string[]): RecipeChange =>
    paths.filter((p) => catalog.records[p]).map((p) => ({ path: p, recipe: { ...catalog.records[p].recipe } }));

  function rememberRecipes(paths: string[]) {
    const change = captureRecipes(paths);
    if (!change.length) return;
    recipeUndo.push(change);
    if (recipeUndo.length > 100) recipeUndo.shift();
    recipeRedo = [];
    updateRecipeHistoryUi();
  }

  /** Records the state once per slider drag, not once per pixel moved. */
  function rememberSliderGesture(path: string) {
    if (sliderGesture) return;
    sliderGesture = true;
    rememberRecipes([path]);
  }

  function updateRecipeHistoryUi() {
    $<HTMLButtonElement>('#lrDevUndoBtn').disabled = !recipeUndo.length;
    $<HTMLButtonElement>('#lrDevRedoBtn').disabled = !recipeRedo.length;
  }

  function stepRecipeHistory(from: RecipeChange[], to: RecipeChange[]) {
    const change = from.pop();
    if (!change) return;
    sliderGesture = false;
    to.push(captureRecipes(change.map((c) => c.path)));
    change.forEach((c) => {
      const rec = catalog.records[c.path];
      if (!rec) return;
      rec.recipe = { ...c.recipe };
      rec.updatedAt = new Date().toISOString();
    });
    scheduleCatalogSave();
    updateRecipeHistoryUi();
    renderCatalogTree();
    if (activeTab === 'develop') {
      renderPresetDropdowns();
      renderDevelopSliders();
      renderDevelopPreview();
      renderDevelopFilmstrip();
    } else if (activeTab === 'batch') {
      renderBatchWorkspace();
    } else {
      renderLibraryGrid();
    }
  }

  const presetNameOf = (id: string | null | undefined) =>
    [...LIGHTROOM_PRESETS, ...catalog.presets].find((p) => p.id === id)?.name;

  /** Photos a bulk action applies to: the visible part of the selection, or the active photo. */
  function getTargetPaths(): string[] {
    const sel = getActivePoolRecords().map((x) => x.path).filter((p) => selectedPaths.has(p));
    if (sel.length) return sel;
    const focus = getFocusedItem();
    return focus ? [focus.path] : [];
  }

  host.innerHTML = `
    <div class="lr-workspace" id="lrWorkspaceRoot">
      <!-- ==================== LIBRARY & EXPLORER ==================== -->
      <section class="lr-view" data-lr-panel="library">
        <aside class="lr-left-rail">
          <div class="lr-rail-section">
            <div class="lr-rail-head">
              <span>Explorateur PC</span>
              <div style="display:flex;gap:4px">
                <button class="t-btn t-btn-sm" id="lrPickDirBtn" title="Choisir un dossier">Dossier…</button>
                <button class="t-btn t-btn-sm" id="lrImportFilesBtn" title="Importer des fichiers">Importer</button>
              </div>
              <input type="file" id="lrHiddenFileInput" multiple accept="image/*" style="display:none" />
            </div>
            <div class="lr-roots-list" id="lrRootsList"></div>
          </div>

          <div class="lr-rail-section">
            <div class="lr-rail-head">
              <span>Sous-dossiers</span>
              <label class="lr-mini-check" title="Inclure tous les sous-dossiers">
                <input type="checkbox" id="lrRecursiveChk" /> Récursif
              </label>
            </div>
            <div class="lr-folder-list" id="lrSubfoldersList"></div>
          </div>

          <div class="lr-rail-section" style="flex:1;min-height:130px">
            <div class="lr-rail-head">
              <span>Catalogue &amp; Albums</span>
              <button class="t-btn t-btn-sm" id="lrNewAlbumBtn" title="Nouvel album">+ Album</button>
            </div>
            <div class="lr-catalog-tree" id="lrCatalogTree"></div>
          </div>
        </aside>

        <main class="lr-center">
          <div class="lr-explorer-bar">
            <button class="t-btn t-btn-sm" id="lrUpDirBtn" title="Dossier parent">${ICONS.up}</button>
            <div class="lr-breadcrumbs" id="lrBreadcrumbs"></div>
            <button class="t-btn t-btn-sm" id="lrRefreshDirBtn" title="Actualiser le dossier">${ICONS.refresh}</button>
            <button class="t-btn t-btn-sm" id="lrRevealDirBtn" title="Ouvrir dans l’explorateur de fichiers">Ouvrir dossier</button>
          </div>

          <div class="lr-filter-bar">
            <input type="search" class="t-input lr-search-inp" id="lrSearchInp" placeholder="Rechercher nom, appareil, mot-clé…" />
            <select class="t-select lr-sel" id="lrRatingSel" title="Note minimale">
              <option value="0">Toutes notes</option>
              <option value="1">★ 1+</option>
              <option value="2">★★ 2+</option>
              <option value="3">★★★ 3+</option>
              <option value="4">★★★★ 4+</option>
              <option value="5">★★★★★ 5</option>
            </select>
            <select class="t-select lr-sel" id="lrFlagSel" title="Drapeau de tri">
              <option value="all">Tous statuts</option>
              <option value="pick">Retenues (P)</option>
              <option value="reject">Rejetées (X)</option>
              <option value="none">Sans drapeau</option>
            </select>
            <select class="t-select lr-sel" id="lrFormatSel" title="Format fichier">
              <option value="all">Tous formats</option>
              <option value="jpg">JPEG</option>
              <option value="png">PNG</option>
              <option value="webp">WebP</option>
              <option value="tiff">TIFF</option>
              <option value="bmp">BMP</option>
              <option value="raw">RAW</option>
            </select>
            <div class="lr-color-dots" id="lrColorFilterDots" title="Filtrer par couleur"></div>
            <select class="t-select lr-sel" id="lrSortSel" title="Trier par">
              <option value="name:asc">Nom A→Z</option>
              <option value="date:desc">Plus récentes</option>
              <option value="rating:desc">Meilleure note</option>
              <option value="size:desc">Plus lourdes</option>
              <option value="resolution:desc">Résolution</option>
            </select>
            <div class="lr-subview-btns">
              <button class="t-btn t-btn-sm active" data-subview="grid" title="Grille (G)">${ICONS.grid}</button>
              <button class="t-btn t-btn-sm" data-subview="loupe" title="Loupe (E)">${ICONS.loupe}</button>
              <button class="t-btn t-btn-sm" data-subview="compare" title="Comparer 2 photos (C)">${ICONS.compare}</button>
            </div>
            <input type="range" id="lrGridZoom" min="125" max="320" value="185" style="width:74px" title="Taille des vignettes" />
          </div>

          <div class="lr-batch-strip" id="lrBatchStrip">
            <span class="lr-batch-count" id="lrSelCountBadge">0 sélectionnée</span>
            <button class="t-btn t-btn-sm" id="lrSelAllBtn">Tout sél.</button>
            <button class="t-btn t-btn-sm" id="lrSelNoneBtn">Désél.</button>
            <span class="lr-vsep"></span>
            <select class="t-select lr-sel" id="lrQuickBatchPreset" title="Appliquer un préréglage photo au lot">
              <option value="">Appliquer preset au lot…</option>
            </select>
            <button class="t-btn t-btn-sm" id="lrBatchPasteBtn" title="Coller réglages copiés sur le lot" disabled>Coller lot</button>
            <button class="t-btn t-btn-sm" id="lrBatchRate5Btn" title="Noter 5★ les sélectionnées">★★★★★</button>
            <button class="t-btn t-btn-sm" id="lrBatchPickBtn" title="Marquer Retenue (P)">Retenir</button>
            <select class="t-select lr-sel" id="lrBatchAddAlbumSel" title="Ajouter la sélection à un album">
              <option value="">+ Ajouter à album…</option>
            </select>
            <button class="t-btn t-btn-sm" id="lrMergeHdrBtn" title="Fusionner plusieurs expositions de la même scène">HDR</button>
            <button class="t-btn t-btn-sm" id="lrMergePanoBtn" title="Assembler des photos qui se chevauchent">Panorama</button>
            <button class="t-btn t-btn-primary t-btn-sm" id="lrGoBatchExportBtn" style="margin-left:auto">
              ${ICONS.batch} Convertir / Exporter (<span id="lrGoBatchCount">0</span>)
            </button>
          </div>

          <div class="lr-stage-wrap" id="lrLibraryStageWrap">
            <div class="lr-grid" id="lrPhotoGrid"></div>
            <div class="lr-loupe-stage" id="lrLoupeStage" style="display:none"></div>
            <div class="lr-compare-stage" id="lrCompareStage" style="display:none"></div>
          </div>
          <div class="lr-statusbar" id="lrLibraryStatus">Prêt</div>
        </main>

        <aside class="lr-right-rail">
          <div class="lr-panel-block">
            <div class="lr-block-title">Histogramme RVB</div>
            <canvas id="lrLibHistCanvas" class="lr-hist-canvas" width="260" height="72"></canvas>
          </div>

          <div class="lr-panel-block">
            <div class="lr-block-title">Métadonnées &amp; EXIF</div>
            <div id="lrMetaDetails" class="lr-meta-table">Sélectionnez une photo</div>
          </div>

          <div class="lr-panel-block">
            <div class="lr-block-title">Classement &amp; Mots-clés</div>
            <div id="lrQuickTagBox" class="lr-tag-box"></div>
          </div>

          <div class="lr-panel-block">
            <div class="lr-block-title">Retouche rapide catalogue</div>
            <div id="lrLibQuickDev"></div>
            <div style="display:flex;gap:6px;margin-top:8px">
              <button class="t-btn t-btn-primary t-btn-sm" id="lrOpenInDevelopBtn" style="flex:1">Ouvrir Développement</button>
              <button class="t-btn t-btn-sm" id="lrOpenInStudioBtn" style="flex:1">Studio Calques</button>
            </div>
          </div>
        </aside>
      </section>

      <!-- ==================== DEVELOP (RETOUCHE LIGHTROOM) ==================== -->
      <section class="lr-view" data-lr-panel="develop" style="display:none">
        <div class="lr-dev-body">
          <aside class="lr-dev-left">
            <div class="lr-panel-block">
              <div class="lr-block-title">
                <span>Préréglages Photo</span>
                <button class="t-btn t-btn-sm" id="lrSavePresetBtn" title="Enregistrer les curseurs actuels">+ Créer</button>
              </div>
              <div class="lr-preset-list" id="lrPresetList"></div>
            </div>

            <div class="lr-panel-block">
              <div class="lr-block-title">Retouche en bloc</div>
              <div style="display:flex;flex-direction:column;gap:6px">
                <button class="t-btn t-btn-sm" id="lrDevCopyBtn">${ICONS.copy} Copier réglages</button>
                <button class="t-btn t-btn-sm" id="lrDevPasteBtn" disabled>Coller réglages</button>
                <button class="t-btn t-btn-primary t-btn-sm" id="lrDevSyncBtn">${ICONS.sync} Synchroniser lot (<span id="lrDevSyncCount">0</span>)</button>
                <button class="t-btn t-btn-sm" id="lrDevResetBtn">Réinitialiser tout</button>
              </div>
            </div>
          </aside>

          <main class="lr-dev-center">
            <div class="lr-dev-toolbar">
              <button class="t-btn t-btn-sm" id="lrDevPrevBtn">‹ Préc.</button>
              <button class="t-btn t-btn-sm" id="lrDevNextBtn">Suiv. ›</button>
              <span class="lr-vsep"></span>
              <button class="t-btn t-btn-sm" id="lrDevUndoBtn" title="Annuler la retouche (Ctrl+Z)" disabled>↶</button>
              <button class="t-btn t-btn-sm" id="lrDevRedoBtn" title="Rétablir (Ctrl+Y)" disabled>↷</button>
              <span class="lr-vsep"></span>
              <button class="t-btn t-btn-sm" id="lrDevAutoToneBtn">Ton Auto</button>
              <button class="t-btn t-btn-sm" id="lrDevSplitBtn" title="Vue Avant / Après (\)">${ICONS.split} Avant / Après</button>
              <button class="t-btn t-btn-sm" id="lrDevHoldOrigBtn" title="Maintenir pour voir l’original">Original</button>
              <span class="lr-vsep"></span>
              <button class="t-btn t-btn-sm" id="lrDevRotLBtn" title="Pivoter -90°">↺ -90°</button>
              <button class="t-btn t-btn-sm" id="lrDevRotRBtn" title="Pivoter +90°">↻ +90°</button>
              <button class="t-btn t-btn-sm" id="lrDevFlipHBtn" title="Miroir H">⇄</button>
              <button class="t-btn t-btn-sm" id="lrDevCropBtn" title="Recadrer et redresser">✂️ Recadrer</button>
              <button class="t-btn t-btn-sm" id="lrDevFitBtn">Ajuster</button>
              <button class="t-btn t-btn-sm" id="lrDev100Btn">100%</button>
              <div style="margin-left:auto;display:flex;gap:6px">
                <button class="t-btn t-btn-sm" id="lrDevToViewerBtn">Visionneuse</button>
                <button class="t-btn t-btn-sm" id="lrDevToStudioBtn">Calques Pro →</button>
                <button class="t-btn t-btn-primary t-btn-sm" id="lrDevToBatchBtn">Exporter ce lot →</button>
              </div>
            </div>

            <div class="lr-dev-canvas-stage" id="lrDevStage">
              <canvas id="lrDevCanvas" class="lr-dev-canvas"></canvas>
              <div class="lr-split-handle" id="lrSplitHandle" style="display:none" title="Glissez pour comparer Avant / Après">
                <span class="lr-split-badge lr-split-left">AVANT</span>
                <span class="lr-split-badge lr-split-right">APRÈS</span>
              </div>
              <div class="lr-dev-empty" id="lrDevEmpty">Sélectionnez une photo dans la Bibliothèque</div>
            </div>

            <div class="lr-filmstrip" id="lrDevFilmstrip"></div>
          </main>

          <aside class="lr-dev-right">
            <div class="lr-panel-block">
              <div class="lr-block-title">
                <span>Histogramme</span>
                <span class="t-mono t-muted" id="lrDevActiveName" style="font-size:0.72rem;max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"></span>
              </div>
              <canvas id="lrDevHistCanvas" class="lr-hist-canvas" width="260" height="72"></canvas>
              <div class="lr-dev-rate-bar" id="lrDevRateBar"></div>
            </div>

            <div class="lr-sliders-scroll" id="lrDevSlidersContainer"></div>
          </aside>
        </div>
      </section>

      <!-- ==================== BATCH CONVERT & EXPORT ==================== -->
      <section class="lr-view" data-lr-panel="batch" style="display:none">
        <div class="lr-batch-workspace">
          <div class="lr-batch-config card t-card">
            <h3 style="margin:0 0 10px;font-size:1rem">Conversion &amp; Exportation en bloc</h3>

            <div class="lr-form-grid">
              <div class="lr-form-group">
                <label class="lr-lbl">Lot de photos à traiter</label>
                <select class="t-select" id="lrBatchSourceSel">
                  <option value="selection">Sélection actuelle</option>
                  <option value="picks">Uniquement les retenues (P)</option>
                  <option value="filtered">Toutes les photos affichées dans la grille</option>
                </select>
              </div>

              <div class="lr-form-group">
                <label class="lr-lbl">Format cible</label>
                <select class="t-select" id="lrBatchFmtSel">
                  <option value="webp">WebP (.webp) — Web moderne très léger</option>
                  <option value="jpg">JPEG (.jpg) — Photo universelle</option>
                  <option value="png">PNG (.png) — Sans perte &amp; transparence</option>
                  <option value="tiff">TIFF (.tiff) — Archive &amp; impression</option>
                  <option value="bmp">BMP (.bmp) — Bitmap brut</option>
                  <option value="ico">ICO (.ico) — Icône Windows (≤256px)</option>
                  <option value="tga">TGA (.tga) — Graphisme / Textures</option>
                  <option value="pdf">PDF (.pdf) — Album, une photo par page</option>
                </select>
              </div>

              <div class="lr-form-group">
                <label class="lr-lbl">Qualité (JPG / WebP) : <span class="t-mono" id="lrBatchQualVal">90%</span></label>
                <input type="range" id="lrBatchQualRange" min="40" max="100" value="90" />
              </div>

              <div class="lr-form-group">
                <label class="lr-lbl">Redimensionnement</label>
                <select class="t-select" id="lrBatchResizeSel">
                  <option value="orig">Dimensions d’origine (100%)</option>
                  <option value="maxEdge">Grand côté maximum…</option>
                  <option value="scale">Réduction en pourcentage…</option>
                  <option value="exact">Dimensions exactes (L × H)</option>
                </select>
              </div>

              <div class="lr-form-group" id="lrBatchMaxEdgeWrap" style="display:none">
                <label class="lr-lbl">Grand côté max (px)</label>
                <select class="t-select" id="lrBatchMaxEdgeSel">
                  <option value="3840">3840 px (4K UHD)</option>
                  <option value="2560">2560 px (QHD)</option>
                  <option value="2048" selected>2048 px (HD Éditorial)</option>
                  <option value="1920">1920 px (Full HD)</option>
                  <option value="1200">1200 px (Web)</option>
                  <option value="800">800 px (Vignette / Mail)</option>
                  <option value="512">512 px (Miniature)</option>
                </select>
              </div>

              <div class="lr-form-group" id="lrBatchScaleWrap" style="display:none">
                <label class="lr-lbl">Pourcentage : <span class="t-mono" id="lrBatchScaleVal">50%</span></label>
                <input type="range" id="lrBatchScaleRange" min="10" max="100" step="5" value="50" />
              </div>

              <div class="lr-form-group" id="lrBatchExactWrap" style="display:none">
                <label class="lr-lbl">Largeur × Hauteur (px) — étire l’image si les proportions diffèrent</label>
                <div style="display:flex;gap:6px">
                  <input type="number" class="t-input" id="lrBatchExactW" value="1920" min="16" max="8000" />
                  <input type="number" class="t-input" id="lrBatchExactH" value="1080" min="16" max="8000" />
                </div>
              </div>

              <div class="lr-form-group">
                <label class="lr-lbl">Modèle de nom de fichier</label>
                <input type="text" class="t-input" id="lrBatchNameTpl" value="{name}_export" placeholder="{name}, {index3}_{name}, {date}" />
                <div class="t-muted" style="font-size:0.72rem;margin-top:3px">Aperçu : <span class="t-mono" id="lrBatchNamePreview">-</span></div>
              </div>

              <div class="lr-form-group">
                <label class="lr-lbl">Dossier de destination</label>
                <div style="display:flex;gap:6px">
                  <input type="text" class="t-input" id="lrBatchOutDirInp" placeholder="Sous-dossier /Export ou téléchargement navigateur" readonly />
                  <button class="t-btn t-btn-sm" id="lrBatchPickOutBtn">Choisir…</button>
                </div>
              </div>

              <div class="lr-form-group" style="grid-column:1 / -1">
                <label class="lr-lbl">Filigrane optionnel (texte)</label>
                <div style="display:flex;gap:6px">
                  <input type="text" class="t-input" id="lrBatchWmInp" placeholder="Ex : © Atelier Toolityy (laisser vide = aucun)" style="flex:1" />
                  <select class="t-select" id="lrBatchWmPos" style="width:140px">
                    <option value="br">Bas droite</option>
                    <option value="bl">Bas gauche</option>
                    <option value="center">Centré</option>
                  </select>
                </div>
              </div>
            </div>

            <div class="lr-batch-checks">
              <label><input type="checkbox" id="lrBatchApplyDevChk" checked /> Appliquer les retouches du catalogue</label>
              <label><input type="checkbox" id="lrBatchStripExifChk" checked /> Supprimer métadonnées EXIF / GPS privées (décoché : conservées, position GPS comprise, de JPG, PNG ou WebP vers JPG, PNG ou WebP)</label>
              <label>Pages de l’album PDF : <select class="t-select" id="lrBatchPdfPage"><option value="a4">A4, image ajustée</option><option value="real">Taille de l’image à 300 DPI</option></select></label>
              <label><input type="checkbox" id="lrBatchOverwriteChk" /> Écraser si le fichier existe déjà</label>
            </div>

            <div class="lr-batch-actions">
              <button class="t-btn t-btn-primary" id="lrRunBatchBtn" style="font-weight:700">Lancer la conversion en bloc</button>
              <button class="t-btn" id="lrCancelBatchBtn" style="display:none">Annuler</button>
              <button class="t-btn" id="lrOpenBatchOutDirBtn" style="display:none">Ouvrir dossier de sortie</button>
            </div>

            <div id="lrBatchProgressWrap" style="display:none;margin-top:12px">
              <div class="t-between" style="font-size:0.8rem;margin-bottom:4px">
                <span id="lrBatchProgLabel">Préparation…</span>
                <span class="t-mono" id="lrBatchProgPct">0%</span>
              </div>
              <div class="t-bar"><div id="lrBatchProgBar" style="width:0%"></div></div>
            </div>
            <div id="lrBatchSummaryBox" class="lr-batch-summary" style="display:none"></div>
          </div>

          <div class="lr-batch-queue t-card">
            <div class="t-between" style="margin-bottom:10px">
              <h3 style="margin:0;font-size:0.95rem">File de traitement (<span id="lrBatchQueueCount">0</span>)</h3>
              <button class="t-btn t-btn-sm" id="lrBatchBackLibBtn">← Modifier la sélection</button>
            </div>
            <div class="lr-batch-queue-list" id="lrBatchQueueList"></div>
          </div>
        </div>
      </section>

      <!-- SYNC SETTINGS MODAL -->
      <div class="lr-modal-backdrop" id="lrSyncModal" style="display:none">
        <div class="lr-modal t-card">
          <h3 style="margin:0 0 8px;font-size:1rem">Synchroniser les retouches sur <span id="lrSyncTargetCount">0</span> photo(s)</h3>
          <p class="t-muted" style="font-size:0.82rem;margin:0 0 12px">Choisissez les réglages de la photo active à copier sur l’ensemble de la sélection :</p>
          <div class="lr-sync-checks">
            <label><input type="checkbox" id="lrSyncTone" checked /> Tonalité (Exposition, Contraste, Hautes lumières, Ombres, Blancs, Noirs)</label>
            <label><input type="checkbox" id="lrSyncColor" checked /> Couleurs &amp; Balance (Température, Teinte, Vibrance, Saturation)</label>
            <label><input type="checkbox" id="lrSyncDetail" checked /> Présence &amp; Détails (Clarté, Netteté)</label>
            <label><input type="checkbox" id="lrSyncEffects" checked /> Effets &amp; Traitement (Vignette, N&amp;B, Sépia, Preset)</label>
            <label><input type="checkbox" id="lrSyncTransform" /> Géométrie (Rotation, Miroir horizontal / vertical)</label>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px">
            <button class="t-btn" id="lrSyncCancelBtn">Annuler</button>
            <button class="t-btn t-btn-primary" id="lrSyncApplyBtn">Appliquer au lot</button>
          </div>
        </div>
      </div>
    </div>
  `;

  const $ = <T extends HTMLElement>(s: string) => host.querySelector(s) as T;

  function ensureRecord(entry: PhotoFileEntry): PhotoCatalogRecord {
    const existing = catalog.records[entry.path];
    // The file header gives the sensor size: swap it when EXIF says the photo is turned a quarter.
    if (entry.exif.orientation >= 5) {
      entry = { ...entry, width: entry.height, height: entry.width };
    }
    if (existing) {
      if (entry.modifiedTs && (existing.modifiedTs !== entry.modifiedTs || existing.size !== entry.size) && !isVirtualPath(entry.path)) {
        previewSourceCache.delete(entry.path);
        thumbCache.delete(entry.path);
        thumbFailed.delete(entry.path);
      }
      existing.name = entry.name;
      existing.ext = entry.ext;
      existing.size = entry.size;
      if (entry.width > 0) existing.width = entry.width;
      if (entry.height > 0) existing.height = entry.height;
      existing.modifiedTs = entry.modifiedTs;
      if (entry.exif.camera) existing.camera = entry.exif.camera;
      if (entry.exif.dateTaken) existing.dateTaken = entry.exif.dateTaken;
      if (entry.exif.iso) existing.iso = entry.exif.iso;
      if (entry.exif.fNumber) existing.fNumber = entry.exif.fNumber;
      if (entry.exif.shutter) existing.shutter = entry.exif.shutter;
      if (entry.exif.focalLength) existing.focalLength = entry.exif.focalLength;
      existing.recipe = normalizeRecipe(existing.recipe);
      return existing;
    }
    const created: PhotoCatalogRecord = {
      path: entry.path,
      name: entry.name,
      ext: entry.ext,
      size: entry.size,
      width: entry.width,
      height: entry.height,
      modifiedTs: entry.modifiedTs,
      camera: entry.exif.camera || undefined,
      dateTaken: entry.exif.dateTaken || undefined,
      iso: entry.exif.iso || undefined,
      fNumber: entry.exif.fNumber || undefined,
      shutter: entry.exif.shutter || undefined,
      focalLength: entry.exif.focalLength || undefined,
      rating: 0,
      flag: 'none',
      color: 'none',
      tags: [],
      collections: [],
      recipe: defaultRecipe(),
      updatedAt: new Date().toISOString(),
    };
    catalog.records[entry.path] = created;
    return created;
  }

  function getActivePoolRecords(): PhotoCatalogRecord[] {
    let rawList: PhotoCatalogRecord[];
    if (catalogScope === 'global' || !currentListing) {
      rawList = Object.values(catalog.records);
    } else {
      rawList = currentListing.photos.map((p) => ensureRecord(p));
    }
    return filterAndSortCatalog(rawList, filters);
  }

  function getFocusedItem(): PhotoCatalogRecord | null {
    if (focusedPath && catalog.records[focusedPath]) return catalog.records[focusedPath];
    const pool = getActivePoolRecords();
    return pool[0] || null;
  }

  function getFocusedRecipe(): DevelopRecipe | null {
    return getFocusedItem()?.recipe || null;
  }

  function updateBatchCounts() {
    const selCount = selectedPaths.size;
    $('#lrSelCountBadge').textContent = selCount <= 1 ? `${selCount} sélectionnée` : `${selCount} sélectionnées`;
    $('#lrGoBatchCount').textContent = String(selCount || getActivePoolRecords().length);
    $('#lrDevSyncCount').textContent = String(Math.max(0, selCount));
    const pasteDisabled = !copiedRecipe;
    $<HTMLButtonElement>('#lrBatchPasteBtn').disabled = pasteDisabled;
    $<HTMLButtonElement>('#lrDevPasteBtn').disabled = pasteDisabled;
  }

  function renderPresetDropdowns() {
    const allPresets = [...LIGHTROOM_PRESETS, ...catalog.presets];
    const sel = $<HTMLSelectElement>('#lrQuickBatchPreset');
    sel.innerHTML =
      '<option value="">Appliquer preset au lot…</option>' +
      allPresets.map((p) => `<option value="${esc(p.id)}">${esc(p.name)} (${esc(p.category)})</option>`).join('');

    const albumSel = $<HTMLSelectElement>('#lrBatchAddAlbumSel');
    albumSel.innerHTML =
      '<option value="">+ Ajouter à album…</option>' +
      catalog.collections.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');

    const listEl = $('#lrPresetList');
    const focus = getFocusedItem();
    listEl.innerHTML = allPresets
      .map((p) => {
        const isActive = focus?.recipe.presetId === p.id;
        return `<button class="lr-preset-chip ${isActive ? 'active' : ''}" data-preset-id="${esc(p.id)}">
          <span>${esc(p.name)}</span>
          <small class="t-muted">${esc(p.category)}</small>
        </button>`;
      })
      .join('');

    listEl.querySelectorAll<HTMLButtonElement>('[data-preset-id]').forEach((b) => {
      b.addEventListener('click', () => {
        const p = allPresets.find((x) => x.id === b.dataset.presetId);
        const item = getFocusedItem();
        if (!p || !item) return;
        rememberRecipes([item.path]);
        item.recipe = applyPresetToRecipe(p, item.recipe);
        item.updatedAt = new Date().toISOString();
        scheduleCatalogSave();
        renderDevelopSliders();
        renderDevelopPreview();
        renderDevelopFilmstrip();
        renderPresetDropdowns();
        showToast(`Préréglage « ${p.name} » appliqué`);
      });
    });
  }

  function renderColorFilterDots() {
    const el = $('#lrColorFilterDots');
    el.innerHTML =
      `<button class="lr-cdot ${filters.color === 'all' ? 'active' : ''}" data-cf="all" title="Toutes couleurs">•</button>` +
      COLOR_LABELS.filter((c) => c.id !== 'none')
        .map(
          (c) =>
            `<button class="lr-cdot ${filters.color === c.id ? 'active' : ''}" data-cf="${c.id}" style="background:${c.hex}" title="${esc(c.label)}"></button>`
        )
        .join('');
    el.querySelectorAll<HTMLButtonElement>('[data-cf]').forEach((b) => {
      b.addEventListener('click', () => {
        filters.color = (b.dataset.cf || 'all') as 'all' | ColorLabel;
        renderColorFilterDots();
        renderLibraryGrid();
      });
    });
  }

  function renderRootsAndFolders() {
    const rootsEl = $('#lrRootsList');
    if (!roots.length) {
      rootsEl.innerHTML = `<button class="lr-tree-row active" data-root-dir="demo://Studio">${ICONS.image}<span>Photothèque Démo</span></button>`;
    } else {
      rootsEl.innerHTML = roots
        .map((r) => {
          const isAct = currentDir.toLowerCase() === r.path.toLowerCase();
          const ico = r.kind === 'drive' ? ICONS.drive : r.kind === 'user' ? ICONS.folder : ICONS.image;
          return `<button class="lr-tree-row ${isAct ? 'active' : ''}" data-root-dir="${esc(r.path)}" title="${esc(r.path)}">
            ${ico}<span>${esc(r.label)}</span>
          </button>`;
        })
        .join('');
    }
    rootsEl.querySelectorAll<HTMLButtonElement>('[data-root-dir]').forEach((b) => {
      b.addEventListener('click', () => {
        const dir = b.dataset.rootDir || '';
        catalogScope = 'folder';
        filters.collectionId = 'all';
        loadDirectory(dir);
      });
    });

    const subEl = $('#lrSubfoldersList');
    const folders = currentListing?.folders || [];
    subEl.innerHTML = folders.length
      ? folders
          .slice(0, 120)
          .map(
            (f) => `<button class="lr-tree-row" data-sub-dir="${esc(f.path)}" title="${esc(f.path)}">
              ${ICONS.folder}<span>${esc(f.name)}</span>
            </button>`
          )
          .join('')
      : '<div class="t-muted" style="font-size:0.74rem;padding:4px 6px">Aucun sous-dossier</div>';
    subEl.querySelectorAll<HTMLButtonElement>('[data-sub-dir]').forEach((b) => {
      b.addEventListener('click', () => {
        catalogScope = 'folder';
        loadDirectory(b.dataset.subDir || '');
      });
    });

    const crumbsEl = $('#lrBreadcrumbs');
    const crumbs = currentListing?.breadcrumbs || (currentDir ? [{ name: currentDir, path: currentDir }] : []);
    crumbsEl.innerHTML = crumbs
      .map(
        (c, i) =>
          `${i > 0 ? '<span class="lr-crumb-sep">/</span>' : ''}<button class="lr-crumb" data-crumb-dir="${esc(c.path)}">${esc(c.name)}</button>`
      )
      .join('');
    crumbsEl.querySelectorAll<HTMLButtonElement>('[data-crumb-dir]').forEach((b) => {
      b.addEventListener('click', () => {
        catalogScope = 'folder';
        loadDirectory(b.dataset.crumbDir || '');
      });
    });
  }

  function renderCatalogTree() {
    const allRecs = Object.values(catalog.records);
    const stats = computeCatalogStats(allRecs);
    const folderActive = catalogScope === 'folder' && filters.collectionId === 'all';
    const treeEl = $('#lrCatalogTree');

    const smartBtn = (scope: 'folder' | 'global', colId: string, label: string, count: number) => {
      const act = scope === catalogScope && filters.collectionId === colId;
      return `<button class="lr-tree-row ${act ? 'active' : ''}" data-cat-scope="${scope}" data-cat-col="${esc(colId)}">
        <span>${esc(label)}</span><span class="lr-tree-cnt">${count}</span>
      </button>`;
    };

    const albumBtns = catalog.collections
      .map((col) => {
        const cnt = allRecs.filter((r) => r.collections.includes(col.id)).length;
        const act = catalogScope === 'global' && filters.collectionId === col.id;
        return `<div class="lr-album-row ${act ? 'active' : ''}">
          <button class="lr-tree-row" data-cat-scope="global" data-cat-col="${esc(col.id)}" style="flex:1">
            <span class="lr-album-dot" style="background:${esc(col.color)}"></span>
            <span>${esc(col.name)}</span><span class="lr-tree-cnt">${cnt}</span>
          </button>
          <button class="lr-album-del" data-del-album="${esc(col.id)}" title="Supprimer l’album">×</button>
        </div>`;
      })
      .join('');

    treeEl.innerHTML = `
      <button class="lr-tree-row ${folderActive ? 'active' : ''}" data-cat-scope="folder" data-cat-col="all">
        <span>Dossier ouvert</span><span class="lr-tree-cnt">${currentListing?.photos.length || 0}</span>
      </button>
      ${smartBtn('global', 'all', 'Catalogue indexé', stats.total)}
      ${smartBtn('global', 'picks', 'Retenues (P)', stats.picks)}
      ${smartBtn('global', 'edited', 'Photos retouchées', stats.edited)}
      ${smartBtn('global', 'starred', 'Notées ★+', stats.starred)}
      ${smartBtn('global', 'rejected', 'Rejetées (X)', stats.rejected)}
      <div class="lr-tree-sep">Albums</div>
      ${albumBtns}
    `;

    treeEl.querySelectorAll<HTMLButtonElement>('[data-cat-scope]').forEach((b) => {
      b.addEventListener('click', () => {
        catalogScope = (b.dataset.catScope || 'folder') as 'folder' | 'global';
        filters.collectionId = b.dataset.catCol || 'all';
        renderCatalogTree();
        renderLibraryGrid();
      });
    });

    treeEl.querySelectorAll<HTMLButtonElement>('[data-del-album]').forEach((b) => {
      b.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = b.dataset.delAlbum || '';
        const album = catalog.collections.find((c) => c.id === id);
        // In the desktop app this dialog is asynchronous.
        if (!album || !(await confirm(`Supprimer l’album « ${album.name} » ? Les photos ne sont pas effacées.`))) return;
        catalog.collections = catalog.collections.filter((c) => c.id !== id);
        Object.values(catalog.records).forEach((r) => {
          r.collections = r.collections.filter((cid) => cid !== id);
        });
        if (filters.collectionId === id) filters.collectionId = 'all';
        scheduleCatalogSave();
        renderCatalogTree();
        renderPresetDropdowns();
        renderLibraryGrid();
      });
    });
  }

  /** WebP, GIF or AVIF files arrive whole as "thumbnails": keep a small copy instead. */
  async function shrinkThumb(url: string): Promise<string> {
    if (url.length < 150_000) return url;
    try {
      return makeThumb(await decodeImage(url));
    } catch {
      return url;
    }
  }

  function makeThumb(source: HTMLCanvasElement): string {
    return renderDevelopedCanvas(source, defaultRecipe(), { maxEdge: 300 }).toDataURL('image/webp', 0.82);
  }

  /** Puts freshly loaded thumbnails in place of the grid and filmstrip placeholders. */
  function showThumbs(paths: string[]) {
    const wanted = new Set(paths);
    host.querySelectorAll<HTMLElement>('[data-thumb-path]').forEach((el) => {
      const p = el.dataset.thumbPath || '';
      const url = wanted.has(p) ? thumbCache.get(p) : '';
      if (!url) return;
      if (el instanceof HTMLImageElement) {
        el.src = url;
        return;
      }
      const img = document.createElement('img');
      img.alt = '';
      img.dataset.thumbPath = p;
      img.src = url;
      el.replaceWith(img);
    });
  }

  async function ensureThumbnailsForPaths(paths: string[]) {
    // Always aim at the latest view: the user may change folder while the previous one loads.
    thumbWanted = paths;
    if (thumbQueueActive || !isTauriRuntime()) return;
    thumbQueueActive = true;
    try {
      for (;;) {
        const chunk = thumbWanted.filter((p) => !thumbCache.has(p) && !thumbFailed.has(p) && !isVirtualPath(p)).slice(0, 24);
        if (!chunk.length) break;
        let map: Record<string, string> = {};
        try {
          map = await rustApi.photoGetThumbnails(chunk, 300);
        } catch {
          /* the whole chunk is marked as failed below */
        }
        for (const p of chunk) {
          if (map[p]) thumbCache.set(p, await shrinkThumb(map[p]));
          else thumbFailed.add(p);
        }
        showThumbs(chunk);
      }
    } finally {
      thumbQueueActive = false;
    }
  }

  function renderLibraryGrid() {
    const grid = $('#lrPhotoGrid');
    const loupe = $('#lrLoupeStage');
    const cmpStage = $('#lrCompareStage');
    const items = getActivePoolRecords();

    grid.style.setProperty('--lr-thumb-min', `${thumbGridSize}px`);
    grid.style.display = subView === 'grid' ? 'grid' : 'none';
    loupe.style.display = subView === 'loupe' ? 'flex' : 'none';
    cmpStage.style.display = subView === 'compare' ? 'grid' : 'none';

    const totalMb = items.reduce((s, x) => s + (x.size || 0), 0);
    $('#lrLibraryStatus').textContent = loadingDir
      ? 'Analyse du dossier en cours…'
      : `${items.length} photo(s) affichée(s) · ${fmtBytes(totalMb)}${currentListing?.rawCount ? ` · ${currentListing.rawCount} fichier(s) RAW détecté(s)` : ''}${currentListing?.truncated && catalogScope === 'folder' ? ` · liste limitée aux ${MAX_DIR_ITEMS} premiers fichiers` : ''}`;

    if (subView === 'loupe') {
      renderLibraryLoupe(items);
    } else if (subView === 'compare') {
      renderLibraryCompare(items);
    }

    if (!items.length) {
      grid.innerHTML = `<div class="lr-empty-state">
        <strong>Aucune photo dans cette vue</strong>
        <p class="t-muted">Naviguez dans l’Explorateur à gauche ou importez des images pour démarrer votre catalogue photo.</p>
      </div>`;
      renderInspector();
      updateBatchCounts();
      return;
    }

    grid.innerHTML = items
      .map((item, idx) => {
        const isSel = selectedPaths.has(item.path);
        const isFocus = focusedPath === item.path;
        const edited = hasDevelopEdits(item.recipe);
        const thumbUrl = thumbCache.get(item.path) || '';
        const colMeta = COLOR_LABELS.find((c) => c.id === item.color);
        const starsHtml = [1, 2, 3, 4, 5]
          .map((n) => `<button class="lr-star-btn ${item.rating >= n ? 'on' : ''}" data-rate-path="${esc(item.path)}" data-rate-val="${n}" title="${n} étoile(s)">★</button>`)
          .join('');

        return `
          <div class="lr-card ${isSel ? 'selected' : ''} ${isFocus ? 'focused' : ''} ${item.flag === 'reject' ? 'rejected' : ''}"
               data-photo-idx="${idx}" data-photo-path="${esc(item.path)}">
            <div class="lr-card-media">
              ${
                thumbUrl
                  ? `<img src="${thumbUrl}" alt="${esc(item.name)}" data-thumb-path="${esc(item.path)}" loading="lazy" />`
                  : `<div class="lr-thumb-placeholder" data-thumb-path="${esc(item.path)}">${esc(item.ext.toUpperCase())}</div>`
              }
              <button class="lr-card-chk ${isSel ? 'checked' : ''}" data-toggle-sel="${esc(item.path)}" title="Sélectionner">${isSel ? ICONS.check : ''}</button>
              <div class="lr-card-badges">
                <span class="lr-ext-pill">${esc(item.ext.toUpperCase())}</span>
                ${edited ? '<span class="lr-edited-dot" title="Retouchée (Développement)"></span>' : ''}
                ${colMeta && colMeta.id !== 'none' ? `<span class="lr-color-pill" style="background:${colMeta.hex}"></span>` : ''}
              </div>
              <div class="lr-card-flags">
                <button class="lr-flag-btn ${item.flag === 'pick' ? 'is-pick' : ''}" data-flag-path="${esc(item.path)}" data-flag-val="pick" title="Retenir (P)">${ICONS.check}</button>
                <button class="lr-flag-btn ${item.flag === 'reject' ? 'is-reject' : ''}" data-flag-path="${esc(item.path)}" data-flag-val="reject" title="Rejeter (X)">${ICONS.reject}</button>
              </div>
            </div>
            <div class="lr-card-foot">
              <div class="lr-card-name" title="${esc(item.name)}">${esc(item.name)}</div>
              <div class="lr-card-sub">
                <span class="lr-stars">${starsHtml}</span>
                <span class="t-mono t-muted" style="font-size:0.67rem">${item.width ? `${item.width}×${item.height}` : fmtBytes(item.size)}</span>
              </div>
            </div>
          </div>
        `;
      })
      .join('');

    ensureThumbnailsForPaths(items.map((x) => x.path));

    grid.querySelectorAll<HTMLElement>('.lr-card').forEach((card) => {
      const idx = Number(card.dataset.photoIdx || 0);
      const p = card.dataset.photoPath || '';
      card.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('button')) return;
        if (e.shiftKey && lastClickedIndex >= 0) {
          const lo = Math.min(lastClickedIndex, idx);
          const hi = Math.max(lastClickedIndex, idx);
          if (!e.ctrlKey && !e.metaKey) selectedPaths.clear();
          for (let k = lo; k <= hi; k++) selectedPaths.add(items[k].path);
        } else if (e.ctrlKey || e.metaKey) {
          if (selectedPaths.has(p)) selectedPaths.delete(p);
          else selectedPaths.add(p);
        } else {
          selectedPaths.clear();
          selectedPaths.add(p);
        }
        focusedPath = p;
        lastClickedIndex = idx;
        renderLibraryGrid();
      });

      card.addEventListener('dblclick', (e) => {
        if ((e.target as HTMLElement).closest('button')) return;
        focusedPath = p;
        if (!selectedPaths.has(p)) {
          selectedPaths.clear();
          selectedPaths.add(p);
        }
        setTab('develop');
      });
    });

    grid.querySelectorAll<HTMLButtonElement>('[data-toggle-sel]').forEach((b) => {
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        const p = b.dataset.toggleSel || '';
        if (selectedPaths.has(p)) selectedPaths.delete(p);
        else selectedPaths.add(p);
        focusedPath = p;
        renderLibraryGrid();
      });
    });

    grid.querySelectorAll<HTMLButtonElement>('[data-rate-path]').forEach((b) => {
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        const p = b.dataset.ratePath || '';
        const val = Number(b.dataset.rateVal || 0) as 0 | 1 | 2 | 3 | 4 | 5;
        const rec = catalog.records[p];
        if (!rec) return;
        rec.rating = rec.rating === val ? 0 : val;
        rec.updatedAt = new Date().toISOString();
        scheduleCatalogSave();
        renderCatalogTree();
        renderLibraryGrid();
      });
    });

    grid.querySelectorAll<HTMLButtonElement>('[data-flag-path]').forEach((b) => {
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        const p = b.dataset.flagPath || '';
        const val = (b.dataset.flagVal || 'none') as FlagStatus;
        const rec = catalog.records[p];
        if (!rec) return;
        rec.flag = rec.flag === val ? 'none' : val;
        rec.updatedAt = new Date().toISOString();
        scheduleCatalogSave();
        renderCatalogTree();
        renderLibraryGrid();
      });
    });

    renderInspector();
    updateBatchCounts();
  }

  async function decodeImage(url: string, label = ''): Promise<HTMLCanvasElement> {
    const img = new Image();
    await new Promise<void>((res, rej) => {
      img.onload = () => res();
      img.onerror = () => rej(new Error(`Format non décodable dans la visionneuse (${label})`));
      img.src = url;
    });
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    c.getContext('2d')!.drawImage(img, 0, 0);
    return c;
  }

  // One conversion at a time: they all go through the same temporary file.
  let rustDecodeChain: Promise<unknown> = Promise.resolve();
  function decodeWithRust(path: string): Promise<HTMLCanvasElement> {
    const run = async () => {
      const { appDataDir } = await rustApi.getSystemInfo();
      for (const format of ['png', 'jpg']) {
        const destPath = joinPath(joinPath(appDataDir, 'photo-thumbs'), `apercu_studio.${format}`);
        const report = await rustApi.photoBatchConvert([{ srcPath: path, destPath, format, quality: 98, overwrite: true }]);
        const res = report.results[0];
        if (!res?.ok) throw new Error(res?.error || 'Conversion impossible');
        const dto = await rustApi.readFileDirect(destPath);
        // Files over 80 MB come back empty: try again with a lighter format.
        if (dto.base64) return decodeImage(`data:image/${format === 'jpg' ? 'jpeg' : 'png'};base64,${dto.base64}`, format);
      }
      throw new Error('Image trop volumineuse pour être ouverte');
    };
    const result = rustDecodeChain.then(run);
    rustDecodeChain = result.catch(() => {});
    return result;
  }

  function loadFullSourceCanvas(item: PhotoCatalogRecord): Promise<HTMLCanvasElement> {
    const cached = previewSourceCache.get(item.path);
    if (cached) return Promise.resolve(cached);
    // The inspector and the preview ask for the same photo together: decode it once.
    const pending = sourceLoads.get(item.path);
    if (pending) return pending;
    const load = readSourceCanvas(item).finally(() => sourceLoads.delete(item.path));
    sourceLoads.set(item.path, load);
    return load;
  }

  async function readSourceCanvas(item: PhotoCatalogRecord): Promise<HTMLCanvasElement> {
    const ext = item.ext.toLowerCase();
    let dataUrl = '';
    let c: HTMLCanvasElement | null = null;
    if (isVirtualPath(item.path)) {
      dataUrl = thumbCache.get(item.path) || '';
    } else if (isTauriRuntime()) {
      if (ext === 'toolityy-img') throw new Error('Projet à calques : ouvrez-le avec « Calques Pro ».');
      if (RUST_ONLY_EXTS.includes(ext)) {
        c = await decodeWithRust(item.path);
      } else {
        const dto = await rustApi.readFileDirect(item.path);
        if (!dto.base64) throw new Error('Fichier trop volumineux (plus de 80 Mo) ou vide.');
        if (RAW_EXTS.includes(ext)) {
          const preview = extractRawPreview(base64ToBytes(dto.base64));
          if (!preview) throw new Error('Aucun aperçu exploitable dans ce fichier RAW.');
          const url = URL.createObjectURL(new Blob([preview as BlobPart], { type: 'image/jpeg' }));
          try {
            c = await decodeImage(url, ext);
          } finally {
            URL.revokeObjectURL(url);
          }
          thumbCache.set(item.path, makeThumb(c));
          showThumbs([item.path]);
          if (!rawNoticeShown) {
            rawNoticeShown = true;
            showToast(`Fichier RAW : la retouche porte sur l’aperçu JPEG intégré (${c.width} × ${c.height}).`);
          }
        } else {
        const mime =
          ext === 'png'
            ? 'image/png'
            : ext === 'webp'
              ? 'image/webp'
              : ext === 'bmp'
                ? 'image/bmp'
                : ext === 'gif'
                  ? 'image/gif'
                  : ext === 'svg'
                    ? 'image/svg+xml'
                    : ext === 'avif'
                      ? 'image/avif'
                      : 'image/jpeg';
        dataUrl = `data:${mime};base64,${dto.base64}`;
        }
      }
    }

    if (!c) {
      if (!dataUrl) throw new Error('Source image introuvable');
      c = await decodeImage(dataUrl, item.ext);
    }
    if (!item.width || !item.height) {
      item.width = c.width;
      item.height = c.height;
    }
    previewSourceCache.set(item.path, c);
    // Bound the cache by total pixels, not just by count: 16 full-res
    // canvases from a 50 MP camera would otherwise exceed several GB of RAM.
    let totalPx = 0;
    for (const cv of previewSourceCache.values()) totalPx += cv.width * cv.height;
    while ((previewSourceCache.size > 16 || totalPx > 150_000_000) && previewSourceCache.size > 1) {
      const firstKey = previewSourceCache.keys().next().value;
      if (!firstKey) break;
      const old = previewSourceCache.get(firstKey)!;
      totalPx -= old.width * old.height;
      previewSourceCache.delete(firstKey);
    }
    return c;
  }

  async function renderLibraryLoupe(items: PhotoCatalogRecord[]) {
    const loupe = $('#lrLoupeStage');
    const focus = getFocusedItem() || items[0];
    if (!focus) {
      loupe.innerHTML = '<div class="lr-empty-state">Aucune photo sélectionnée</div>';
      return;
    }
    loupe.innerHTML = `<div class="lr-loupe-card"><canvas id="lrLoupeCanvas"></canvas><div class="lr-loupe-caption">${esc(focus.name)} · ${focus.width}×${focus.height}</div></div>`;
    const lc = loupe.querySelector<HTMLCanvasElement>('#lrLoupeCanvas')!;
    try {
      const src = await loadFullSourceCanvas(focus);
      if (!lc.isConnected) return;
      const rendered = renderDevelopedCanvas(src, focus.recipe, { maxEdge: 1600 });
      lc.width = rendered.width;
      lc.height = rendered.height;
      lc.getContext('2d')!.drawImage(rendered, 0, 0);
    } catch (e: any) {
      const cap = lc.parentElement?.querySelector('.lr-loupe-caption');
      if (cap) cap.textContent = `${focus.name} — ${e?.message || 'Aperçu indisponible'}`;
    }
  }

  async function renderLibraryCompare(items: PhotoCatalogRecord[]) {
    const stage = $('#lrCompareStage');
    const leftItem = getFocusedItem() || items[0];
    const selectedArr = items.filter((i) => selectedPaths.has(i.path));
    const rightItem =
      (compareSecondPath && items.find((x) => x.path === compareSecondPath && x.path !== leftItem?.path)) ||
      selectedArr.find((x) => x.path !== leftItem?.path) ||
      items.find((x) => x.path !== leftItem?.path) ||
      leftItem;

    if (!leftItem) {
      stage.innerHTML = '<div class="lr-empty-state">Sélectionnez deux photos pour comparer</div>';
      return;
    }
    compareSecondPath = rightItem?.path || null;

    const renderSide = async (slot: 'A' | 'B', item: PhotoCatalogRecord | undefined) => {
      const box = stage.querySelector<HTMLElement>(`[data-cmp-slot="${slot}"]`);
      if (!box || !item) return;
      try {
        const src = await loadFullSourceCanvas(item);
        const out = renderDevelopedCanvas(src, item.recipe, { maxEdge: 1100 });
        const c = box.querySelector('canvas');
        if (c) {
          c.width = out.width;
          c.height = out.height;
          c.getContext('2d')!.drawImage(out, 0, 0);
        }
      } catch (e: any) {
        const head = box.querySelector('.lr-cmp-head span');
        if (head) head.textContent = `${item.name} — ${e?.message || 'Aperçu indisponible'}`;
      }
    };

    stage.innerHTML = `
      <div class="lr-cmp-pane" data-cmp-slot="A">
        <div class="lr-cmp-head"><span>Candidat A : ${esc(leftItem.name)}</span><span class="t-mono">${'★'.repeat(leftItem.rating)}</span></div>
        <canvas></canvas>
      </div>
      <div class="lr-cmp-pane" data-cmp-slot="B">
        <div class="lr-cmp-head"><span>Candidat B : ${esc(rightItem?.name || '-')}</span><span class="t-mono">${'★'.repeat(rightItem?.rating || 0)}</span></div>
        <canvas></canvas>
      </div>
    `;
    renderSide('A', leftItem);
    renderSide('B', rightItem);
  }

  function drawHistogram(canvasEl: HTMLCanvasElement | null, imgCanvas: HTMLCanvasElement) {
    if (!canvasEl) return;
    const w = Math.min(260, imgCanvas.width);
    const h = Math.max(1, Math.round((imgCanvas.height / Math.max(1, imgCanvas.width)) * w));
    const smp = document.createElement('canvas');
    smp.width = w;
    smp.height = h;
    const sctx = smp.getContext('2d')!;
    sctx.drawImage(imgCanvas, 0, 0, w, h);
    const data = sctx.getImageData(0, 0, w, h).data;
    const hist = computeHistogram(data);

    const hctx = canvasEl.getContext('2d')!;
    const CW = canvasEl.width;
    const CH = canvasEl.height;
    hctx.fillStyle = '#181513';
    hctx.fillRect(0, 0, CW, CH);

    const maxBin = Math.max(1, ...Array.from(hist.r), ...Array.from(hist.g), ...Array.from(hist.b));
    const drawCh = (arr: Uint32Array, color: string) => {
      hctx.strokeStyle = color;
      hctx.lineWidth = 1.1;
      hctx.beginPath();
      for (let i = 0; i < 256; i++) {
        const x = (i / 255) * CW;
        const y = CH - (arr[i] / maxBin) * (CH - 6);
        if (i === 0) hctx.moveTo(x, y);
        else hctx.lineTo(x, y);
      }
      hctx.stroke();
    };
    drawCh(hist.r, 'rgba(209,127,118,0.8)');
    drawCh(hist.g, 'rgba(132,171,146,0.8)');
    drawCh(hist.b, 'rgba(133,164,199,0.8)');
    drawCh(hist.luma, 'rgba(245,242,237,0.45)');
  }

  let inspectorSeq = 0;
  async function renderInspector() {
    const seq = ++inspectorSeq;
    const focus = getFocusedItem();
    const metaEl = $('#lrMetaDetails');
    const tagBox = $('#lrQuickTagBox');
    const quickDevEl = $('#lrLibQuickDev');

    if (!focus) {
      metaEl.innerHTML = '<span class="t-muted">Sélectionnez une photo dans l’explorateur.</span>';
      tagBox.innerHTML = '';
      quickDevEl.innerHTML = '';
      return;
    }

    const exifBits = [
      focus.camera ? `<div><span>Boîtier</span><strong>${esc(focus.camera)}</strong></div>` : '',
      focus.dateTaken ? `<div><span>Date</span><strong>${esc(focus.dateTaken)}</strong></div>` : '',
      focus.focalLength || focus.fNumber || focus.shutter || focus.iso
        ? `<div><span>Exposition</span><strong>${esc([focus.focalLength, focus.fNumber, focus.shutter, focus.iso].filter(Boolean).join(' · '))}</strong></div>`
        : '',
    ]
      .filter(Boolean)
      .join('');

    metaEl.innerHTML = `
      <div><span>Fichier</span><strong title="${esc(focus.path)}">${esc(focus.name)}</strong></div>
      <div><span>Dimensions</span><strong>${focus.width ? `${focus.width} × ${focus.height} px` : '—'}</strong></div>
      <div><span>Poids</span><strong>${fmtBytes(focus.size)} · ${esc(focus.ext.toUpperCase())}</strong></div>
      ${exifBits}
    `;

    tagBox.innerHTML = `
      <div class="lr-color-dots" style="margin-bottom:6px">
        ${COLOR_LABELS.map((c) => `<button class="lr-cdot ${focus.color === c.id ? 'active' : ''}" data-set-color="${c.id}" style="background:${c.id === 'none' ? 'var(--t-surface-2)' : c.hex}" title="${esc(c.label)}">${c.id === 'none' ? '×' : ''}</button>`).join('')}
      </div>
      <div class="lr-tags-list">
        ${focus.tags.map((t) => `<span class="lr-tag-chip">${esc(t)} <button data-rm-tag="${esc(t)}">×</button></span>`).join('')}
      </div>
      <div style="display:flex;gap:4px;margin-top:6px">
        <input type="text" class="t-input" id="lrAddTagInp" placeholder="+ Mot-clé…" style="padding:3px 7px;font-size:0.75rem" />
        <button class="t-btn t-btn-sm" id="lrAddTagBtn">+</button>
      </div>
    `;

    tagBox.querySelectorAll<HTMLButtonElement>('[data-set-color]').forEach((b) => {
      b.addEventListener('click', () => {
        const targets = selectedPaths.has(focus.path) ? getTargetPaths() : [focus.path];
        const col = (b.dataset.setColor || 'none') as ColorLabel;
        targets.forEach((p) => {
          if (catalog.records[p]) {
            catalog.records[p].color = col;
            catalog.records[p].updatedAt = new Date().toISOString();
          }
        });
        scheduleCatalogSave();
        renderLibraryGrid();
      });
    });

    tagBox.querySelectorAll<HTMLButtonElement>('[data-rm-tag]').forEach((b) => {
      b.addEventListener('click', () => {
        focus.tags = focus.tags.filter((t) => t !== b.dataset.rmTag);
        scheduleCatalogSave();
        renderInspector();
      });
    });

    const addTagAction = () => {
      const val = $<HTMLInputElement>('#lrAddTagInp')?.value.trim();
      if (!val) return;
      const targets = selectedPaths.has(focus.path) ? getTargetPaths() : [focus.path];
      targets.forEach((p) => {
        const rec = catalog.records[p];
        if (rec && !rec.tags.includes(val)) rec.tags.push(val);
      });
      scheduleCatalogSave();
      renderInspector();
    };
    tagBox.querySelector('#lrAddTagBtn')?.addEventListener('click', addTagAction);
    tagBox.querySelector<HTMLInputElement>('#lrAddTagInp')?.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') addTagAction();
    });

    quickDevEl.innerHTML = `
      <div class="lr-quick-dev-grid">
        <label>Exposition <span class="t-mono">${focus.recipe.exposure >= 0 ? '+' : ''}${focus.recipe.exposure.toFixed(2)}</span>
          <input type="range" id="lrQExp" min="-2.5" max="2.5" step="0.05" value="${focus.recipe.exposure}" />
        </label>
        <label>Contraste <span class="t-mono">${focus.recipe.contrast}</span>
          <input type="range" id="lrQCon" min="-100" max="100" value="${focus.recipe.contrast}" />
        </label>
        <label>Température <span class="t-mono">${focus.recipe.temp}</span>
          <input type="range" id="lrQTemp" min="-100" max="100" value="${focus.recipe.temp}" />
        </label>
        <label>Vibrance <span class="t-mono">${focus.recipe.vibrance}</span>
          <input type="range" id="lrQVib" min="-100" max="100" value="${focus.recipe.vibrance}" />
        </label>
      </div>
    `;

    const bindQ = (id: string, key: 'exposure' | 'contrast' | 'temp' | 'vibrance') => {
      const inp = quickDevEl.querySelector<HTMLInputElement>(id);
      inp?.addEventListener('change', () => { sliderGesture = false; });
      inp?.addEventListener('input', () => {
        rememberSliderGesture(focus.path);
        focus.recipe[key] = Number(inp.value);
        focus.updatedAt = new Date().toISOString();
        scheduleCatalogSave();
        const valEl = inp.previousElementSibling;
        if (valEl) valEl.textContent = key === 'exposure' ? `${Number(inp.value) >= 0 ? '+' : ''}${Number(inp.value).toFixed(2)}` : inp.value;
        if (subView === 'loupe') renderLibraryLoupe(getActivePoolRecords());
      });
    };
    bindQ('#lrQExp', 'exposure');
    bindQ('#lrQCon', 'contrast');
    bindQ('#lrQTemp', 'temp');
    bindQ('#lrQVib', 'vibrance');

    try {
      const src = await loadFullSourceCanvas(focus);
      if (seq !== inspectorSeq) return;
      drawHistogram(host.querySelector<HTMLCanvasElement>('#lrLibHistCanvas'), renderDevelopedCanvas(src, focus.recipe, { maxEdge: 320 }));
    } catch {
      /* ignore histogram fail */
    }
  }

  function renderDevelopSliders() {
    const focus = getFocusedItem();
    const r = focus?.recipe || defaultRecipe();
    const container = $('#lrDevSlidersContainer');
    const defs: { section: string; items: { key: keyof DevelopRecipe; label: string; min: number; max: number; step?: number }[] }[] = [
      {
        section: 'Lumière & Tonalité',
        items: [
          { key: 'exposure', label: 'Exposition (IL)', min: -2.5, max: 2.5, step: 0.05 },
          { key: 'contrast', label: 'Contraste', min: -100, max: 100 },
          { key: 'highlights', label: 'Hautes lumières', min: -100, max: 100 },
          { key: 'shadows', label: 'Ombres', min: -100, max: 100 },
          { key: 'whites', label: 'Blancs', min: -100, max: 100 },
          { key: 'blacks', label: 'Noirs', min: -100, max: 100 },
        ],
      },
      {
        section: 'Couleur & Balance',
        items: [
          { key: 'temp', label: 'Température', min: -100, max: 100 },
          { key: 'tint', label: 'Teinte', min: -100, max: 100 },
          { key: 'vibrance', label: 'Vibrance', min: -100, max: 100 },
          { key: 'saturation', label: 'Saturation', min: -100, max: 100 },
        ],
      },
      {
        section: 'Détails & Effets',
        items: [
          { key: 'clarity', label: 'Clarté locale', min: -100, max: 100 },
          { key: 'sharpen', label: 'Netteté', min: 0, max: 100 },
          { key: 'vignette', label: 'Vignette optique', min: -100, max: 100 },
          { key: 'sepia', label: 'Patine Sépia', min: 0, max: 100 },
        ],
      },
    ];

    container.innerHTML =
      defs
        .map(
          (sec, sidx) => `<details class="lr-dev-sec" ${sidx < 2 ? 'open' : ''}>
            <summary>${sec.section}</summary>
            <div class="lr-dev-fields">
              ${sec.items
                .map((it) => {
                  const val = Number(r[it.key] ?? 0);
                  const disp = it.key === 'exposure' ? `${val >= 0 ? '+' : ''}${val.toFixed(2)}` : String(val);
                  return `<label class="lr-slider-row">
                    <span>${it.label}</span>
                    <span class="t-mono lr-slider-val" data-sval="${it.key}">${disp}</span>
                    <input type="range" data-dev-slider="${it.key}" min="${it.min}" max="${it.max}" step="${it.step || 1}" value="${val}" />
                  </label>`;
                })
                .join('')}
            </div>
          </details>`
        )
        .join('') +
      `<div class="lr-dev-sec" style="padding:8px 10px">
         <label style="display:flex;align-items:center;gap:8px;font-size:0.8rem;cursor:pointer">
           <input type="checkbox" id="lrDevBwChk" ${r.blackAndWhite ? 'checked' : ''} /> Traitement Noir &amp; Blanc monochrome
         </label>
       </div>`;

    container.querySelectorAll<HTMLInputElement>('[data-dev-slider]').forEach((inp) => {
      const key = inp.dataset.devSlider as keyof DevelopRecipe;
      inp.addEventListener('dblclick', () => {
        const item = getFocusedItem();
        if (!item) return;
        rememberRecipes([item.path]);
        (item.recipe as any)[key] = 0;
        inp.value = '0';
        const valSpan = container.querySelector<HTMLElement>(`[data-sval="${key}"]`);
        if (valSpan) valSpan.textContent = key === 'exposure' ? '+0.00' : '0';
        scheduleCatalogSave();
        scheduleDevelopPreview();
      });
      inp.addEventListener('change', () => { sliderGesture = false; });
      inp.addEventListener('input', () => {
        const item = getFocusedItem();
        if (!item) return;
        rememberSliderGesture(item.path);
        const v = Number(inp.value);
        (item.recipe as any)[key] = v;
        item.updatedAt = new Date().toISOString();
        const valSpan = container.querySelector<HTMLElement>(`[data-sval="${key}"]`);
        if (valSpan) valSpan.textContent = key === 'exposure' ? `${v >= 0 ? '+' : ''}${v.toFixed(2)}` : String(v);
        scheduleCatalogSave();
        scheduleDevelopPreview();
      });
    });

    container.querySelector<HTMLInputElement>('#lrDevBwChk')?.addEventListener('change', (ev) => {
      const item = getFocusedItem();
      if (!item) return;
      rememberRecipes([item.path]);
      item.recipe.blackAndWhite = (ev.target as HTMLInputElement).checked;
      item.updatedAt = new Date().toISOString();
      scheduleCatalogSave();
      scheduleDevelopPreview();
    });

    const rateBar = $('#lrDevRateBar');
    if (focus) {
      rateBar.innerHTML = `
        <div class="lr-stars">${[1, 2, 3, 4, 5].map((n) => `<button class="lr-star-btn ${focus.rating >= n ? 'on' : ''}" data-dr="${n}">★</button>`).join('')}</div>
        <button class="t-btn t-btn-sm ${focus.flag === 'pick' ? 't-btn-primary' : ''}" data-df="pick">Retenue</button>
        <button class="t-btn t-btn-sm ${focus.flag === 'reject' ? 't-btn-primary' : ''}" data-df="reject">Rejetée</button>
      `;
      rateBar.querySelectorAll<HTMLButtonElement>('[data-dr]').forEach((b) =>
        b.addEventListener('click', () => {
          const val = Number(b.dataset.dr || 0) as 0 | 1 | 2 | 3 | 4 | 5;
          focus.rating = focus.rating === val ? 0 : val;
          scheduleCatalogSave();
          renderDevelopSliders();
          renderDevelopFilmstrip();
        })
      );
      rateBar.querySelectorAll<HTMLButtonElement>('[data-df]').forEach((b) =>
        b.addEventListener('click', () => {
          const f = (b.dataset.df || 'none') as FlagStatus;
          focus.flag = focus.flag === f ? 'none' : f;
          scheduleCatalogSave();
          renderDevelopSliders();
          renderDevelopFilmstrip();
        })
      );
    } else {
      rateBar.innerHTML = '';
    }
  }

  let devPreviewRaf = 0;
  let devRenderSeq = 0;
  let devSettleTimer: ReturnType<typeof setTimeout> | undefined;
  function scheduleDevelopPreview() {
    cancelAnimationFrame(devPreviewRaf);
    devPreviewRaf = requestAnimationFrame(() => renderDevelopPreview(true));
    // At 100% a slider drag shows a lighter version, then the real pixels once it stops.
    clearTimeout(devSettleTimer);
    if (devZoom !== 'fit') devSettleTimer = setTimeout(() => renderDevelopPreview(), 350);
  }

  async function renderDevelopPreview(quick = false) {
    const seq = ++devRenderSeq;
    const focus = getFocusedItem();
    const cv = $<HTMLCanvasElement>('#lrDevCanvas');
    const emptyEl = $('#lrDevEmpty');
    const handle = $('#lrSplitHandle');
    $('#lrDevActiveName').textContent = focus ? focus.name : '';

    if (!focus) {
      cv.style.display = 'none';
      emptyEl.style.display = 'flex';
      handle.style.display = 'none';
      return;
    }

    try {
      const src = await loadFullSourceCanvas(focus);
      // A newer render was requested while this one loaded its source:
      // drop this stale frame instead of overwriting the fresher preview.
      if (seq !== devRenderSeq) return;
      emptyEl.style.display = 'none';
      cv.style.display = 'block';

      const maxPreview = devZoom === 'fit' ? 1400 : quick ? 1800 : undefined;
      const afterCanvas = renderDevelopedCanvas(src, focus.recipe, { maxEdge: maxPreview });
      const w = afterCanvas.width;
      const h = afterCanvas.height;
      cv.width = w;
      cv.height = h;
      const ctx = cv.getContext('2d')!;

      if (showOriginalHold) {
        const beforeOnly = renderDevelopedCanvas(src, geometryOnly(focus.recipe), { maxEdge: maxPreview });
        ctx.drawImage(beforeOnly, 0, 0, w, h);
        handle.style.display = 'none';
      } else if (splitBeforeAfter) {
        const beforeOnly = renderDevelopedCanvas(src, geometryOnly(focus.recipe), { maxEdge: maxPreview });
        const splitX = Math.round(w * splitRatio);
        ctx.drawImage(afterCanvas, 0, 0);
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, splitX, h);
        ctx.clip();
        ctx.drawImage(beforeOnly, 0, 0, w, h);
        ctx.restore();
        handle.style.display = 'flex';
      } else {
        ctx.drawImage(afterCanvas, 0, 0);
        handle.style.display = 'none';
      }

      if (devZoom === 'fit') {
        cv.style.width = 'auto';
        cv.style.height = 'auto';
        cv.style.maxWidth = '100%';
        cv.style.maxHeight = '100%';
      } else {
        const quarter = focus.recipe.rotateDeg === 90 || focus.recipe.rotateDeg === 270, kept = focus.recipe.crop;
        cv.style.maxWidth = 'none';
        cv.style.maxHeight = 'none';
        cv.style.width = `${Math.round((quarter ? src.height : src.width) * (kept?.w ?? 1))}px`;
        cv.style.height = `${Math.round((quarter ? src.width : src.height) * (kept?.h ?? 1))}px`;
      }
      // The handle is positioned in the stage, the split in the picture: use the picture's box.
      handle.style.left = cv.clientWidth
        ? `${Math.round(cv.offsetLeft + cv.clientWidth * splitRatio)}px`
        : `${Math.round(splitRatio * 100)}%`;

      drawHistogram($<HTMLCanvasElement>('#lrDevHistCanvas'), showOriginalHold ? src : afterCanvas);
    } catch (e: any) {
      emptyEl.style.display = 'flex';
      emptyEl.textContent = e?.message || 'Aperçu indisponible';
      cv.style.display = 'none';
    }
  }

  function renderDevelopFilmstrip() {
    const strip = $('#lrDevFilmstrip');
    const items = getActivePoolRecords();
    strip.innerHTML = items
      .map((item) => {
        const active = item.path === focusedPath;
        const selected = selectedPaths.has(item.path);
        const url = thumbCache.get(item.path) || '';
        return `<button class="lr-film-item ${active ? 'active' : ''} ${selected ? 'selected' : ''}" data-film-path="${esc(item.path)}" title="${esc(item.name)}">
          ${url ? `<img src="${url}" alt="" data-thumb-path="${esc(item.path)}" />` : `<span data-thumb-path="${esc(item.path)}">${esc(item.ext.toUpperCase())}</span>`}
          <span class="lr-film-name">${esc(item.name)}</span>
          ${hasDevelopEdits(item.recipe) ? '<span class="lr-edited-dot"></span>' : ''}
        </button>`;
      })
      .join('');

    ensureThumbnailsForPaths(items.map((x) => x.path));

    strip.querySelectorAll<HTMLButtonElement>('[data-film-path]').forEach((b) => {
      b.addEventListener('click', (e) => {
        const p = b.dataset.filmPath || '';
        if (e.ctrlKey || e.metaKey) {
          if (selectedPaths.has(p)) selectedPaths.delete(p);
          else selectedPaths.add(p);
        } else {
          selectedPaths.clear();
          selectedPaths.add(p);
        }
        focusedPath = p;
        updateBatchCounts();
        renderPresetDropdowns();
        renderDevelopSliders();
        renderDevelopPreview();
        renderDevelopFilmstrip();
      });
    });
  }

  function getBatchQueueItems(): PhotoCatalogRecord[] {
    const pool = getActivePoolRecords();
    if (batchSourceMode === 'picks') return pool.filter((x) => x.flag === 'pick');
    if (batchSourceMode === 'filtered') return pool;
    const sel = pool.filter((x) => selectedPaths.has(x.path));
    return sel.length ? sel : pool;
  }

  function renderBatchWorkspace() {
    const q = getBatchQueueItems();
    $('#lrBatchQueueCount').textContent = String(q.length);
    const first = q[0]?.name || 'photo.jpg';
    const presetName = presetNameOf(q[0]?.recipe.presetId) || 'custom';
    $('#lrBatchNamePreview').textContent = `${first} → ${formatBatchOutputName(batchNameTpl, first, 1, batchFormat, presetName)}`;
    $('#lrBatchQualRange').parentElement!.style.display = batchFormat === 'jpg' || batchFormat === 'webp' ? 'flex' : 'none';
    $('#lrBatchMaxEdgeWrap').style.display = batchResizeMode === 'maxEdge' ? 'flex' : 'none';
    $('#lrBatchScaleWrap').style.display = batchResizeMode === 'scale' ? 'flex' : 'none';
    $('#lrBatchExactWrap').style.display = batchResizeMode === 'exact' ? 'flex' : 'none';

    // The default destination follows the open folder until the user picks one.
    if (isTauriRuntime() && !batchOutDirChosen && !batchRunning && currentDir && !isVirtualPath(currentDir)) {
      batchOutDir = joinPath(currentDir, 'Export_Toolityy');
      $<HTMLInputElement>('#lrBatchOutDirInp').value = batchOutDir;
    }

    const listEl = $('#lrBatchQueueList');
    listEl.innerHTML = q.length
      ? q
          .map((item, idx) => {
            const outName = formatBatchOutputName(batchNameTpl, item.name, idx + 1, batchFormat, presetNameOf(item.recipe.presetId));
            const url = thumbCache.get(item.path) || '';
            return `<div class="lr-q-row">
              ${url ? `<img src="${url}" class="lr-q-thumb" alt="" />` : `<div class="lr-q-thumb">${esc(item.ext.toUpperCase())}</div>`}
              <div class="lr-q-info">
                <div class="lr-q-orig">${esc(item.name)}</div>
                <div class="t-mono t-muted" style="font-size:0.71rem">→ ${esc(outName)}${hasDevelopEdits(item.recipe) ? ' · Retouche catalogue' : ''}</div>
              </div>
              <span class="t-mono t-muted" style="font-size:0.72rem">${fmtBytes(item.size)}</span>
            </div>`;
          })
          .join('')
      : '<div class="t-muted" style="padding:18px;text-align:center">Aucune photo sélectionnée pour le lot.</div>';

    if (batchLastSummary) {
      const box = $('#lrBatchSummaryBox');
      box.style.display = 'block';
      box.innerHTML = batchLastSummary;
    }
  }

  /** Encoded picture, or an error when the web view cannot write that format. */
  async function canvasToBytes(c: HTMLCanvasElement, mime: string, quality: number): Promise<Uint8Array> {
    const blob = await new Promise<Blob | null>((res) => c.toBlob(res, mime, quality));
    if (!blob) throw new Error('Encodage impossible (image trop grande ?)');
    // Unknown formats silently fall back to PNG: do not save that under another extension.
    if (blob.type && blob.type !== mime) throw new Error(`Ce système ne sait pas encoder en ${mime.replace('image/', '').toUpperCase()}`);
    return new Uint8Array(await blob.arrayBuffer());
  }

  async function encodeBatchItem(out: HTMLCanvasElement, item: PhotoCatalogRecord): Promise<Uint8Array> {
    if (batchFormat === 'tiff' || batchFormat === 'bmp' || batchFormat === 'tga') {
      const rgba = out.getContext('2d')!.getImageData(0, 0, out.width, out.height).data;
      return encodeUncompressedImage(batchFormat, rgba, out.width, out.height);
    }
    const mime = batchFormat === 'webp' ? 'image/webp' : batchFormat === 'jpg' ? 'image/jpeg' : 'image/png';
    const bytes = await canvasToBytes(out, mime, batchQuality / 100);
    if (batchStripExif || !/^(jpe?g|png|webp)$/i.test(item.ext)) return bytes;
    const b64 = isVirtualPath(item.path)
      ? (thumbCache.get(item.path) || '').split(',')[1] || ''
      : (await rustApi.readFileDirect(item.path)).base64;
    const exif = readExif(base64ToBytes(b64), true);
    return exif ? writeExif(bytes, exif, out.width, out.height) : bytes;
  }

  /**
   * Output names for the whole batch: no two photos share one, an existing file is only replaced
   * when the user asked for it, and a photo of the batch is never replaced.
   */
  async function planBatchNames(queue: PhotoCatalogRecord[], outDir: string): Promise<string[]> {
    const norm = (p: string) => p.replace(/\//g, '\\').toLowerCase();
    const sources = new Set(queue.map((x) => norm(x.path)));
    const taken = new Set<string>();
    let listingComplete = true;
    if (outDir && !batchOverwrite) {
      try {
        const listing = await rustApi.photoListDir(outDir, false, 5000);
        listing.photos.forEach((p) => taken.add(p.name.toLowerCase()));
        listingComplete = !listing.truncated;
      } catch (e: any) {
        // A destination that does not exist yet is empty.
        listingComplete = String(e?.message || e).includes('introuvable');
      }
    }
    const exists = async (path: string) => {
      try {
        await rustApi.hashDiskFile(path);
        return true;
      } catch {
        return false;
      }
    };
    const names: string[] = [];
    for (let i = 0; i < queue.length; i++) {
      const wanted = formatBatchOutputName(batchNameTpl, queue[i].name, i + 1, batchFormat, presetNameOf(queue[i].recipe.presetId));
      let name = reserveFreeName(wanted, taken);
      while (
        outDir &&
        (sources.has(norm(joinPath(outDir, name))) ||
          // Listings leave out names starting with "." or "$".
          (!batchOverwrite && (!listingComplete || /^[.$]/.test(name)) && (await exists(joinPath(outDir, name)))))
      ) {
        name = reserveFreeName(wanted, taken);
      }
      names.push(name);
    }
    return names;
  }

  async function runBatchConversion() {
    if (batchRunning) return;
    const queue = getBatchQueueItems();
    if (!queue.length) return showToast('Aucune photo à convertir.');
    const PDFLib = (window as any).PDFLib;
    if (batchFormat === 'pdf' && !PDFLib) return showToast('Le module PDF n’est pas chargé : export PDF impossible.');

    batchRunning = true;
    batchCancelRequested = false;
    $('#lrCancelBatchBtn').style.display = 'inline-flex';
    $('#lrRunBatchBtn').setAttribute('disabled', 'true');
    const progLbl = $('#lrBatchProgLabel');
    $('#lrBatchProgressWrap').style.display = 'block';
    const setProgress = (done: number) => {
      const pct = Math.round((done / queue.length) * 100);
      $('#lrBatchProgBar').style.width = `${pct}%`;
      $('#lrBatchProgPct').textContent = `${pct}%`;
    };
    setProgress(0);
    batchLastSummary = '';

    let succeeded = 0;
    let bytesBefore = 0;
    let bytesAfter = 0;
    const errors: string[] = [];
    const outDir = isTauriRuntime()
      ? batchOutDir || (currentDir && !isVirtualPath(currentDir) ? joinPath(currentDir, 'Export_Toolityy') : '')
      : '';
    const flat = batchFormat === 'jpg' || batchFormat === 'bmp' || batchFormat === 'pdf';

    const renderItem = async (item: PhotoCatalogRecord) => {
      const src = await loadFullSourceCanvas(item);
      return renderDevelopedCanvas(src, batchApplyDevelop ? item.recipe : defaultRecipe(), {
        maxEdge: batchResizeMode === 'maxEdge' ? batchMaxEdge : undefined,
        scalePct: batchResizeMode === 'scale' ? batchScalePct : undefined,
        exactWidth: batchResizeMode === 'exact' ? batchExactW : undefined,
        exactHeight: batchResizeMode === 'exact' ? batchExactH : undefined,
        watermarkText: batchWatermark,
        watermarkPos: batchWatermarkPos,
        background: flat ? '#ffffff' : undefined,
      });
    };
    /** Runs `fn` on each photo; one failure does not stop the others and is reported at the end. */
    const forEachItem = async (fn: (item: PhotoCatalogRecord, i: number) => Promise<void>) => {
      for (let i = 0; i < queue.length && !batchCancelRequested; i++) {
        progLbl.textContent = `Traitement ${i + 1} / ${queue.length} : ${queue[i].name}`;
        // Let the window repaint and the Cancel button react between two photos.
        await new Promise((res) => setTimeout(res));
        if (batchCancelRequested) break;
        try {
          await fn(queue[i], i);
          succeeded++;
        } catch (e: any) {
          errors.push(`${queue[i].name} : ${e?.message || e}`);
        }
        setProgress(i + 1);
      }
    };

    try {
      if (batchFormat === 'pdf') {
        const pdf = await PDFLib.PDFDocument.create();
        await forEachItem(async (item) => {
          const out = await renderItem(item);
          const emb = await pdf.embedJpg(await canvasToBytes(out, 'image/jpeg', batchQuality / 100));
          const place = pdfPlacement(out.width, out.height, $<HTMLSelectElement>('#lrBatchPdfPage').value as PdfPage);
          pdf.addPage(place.page).drawImage(emb, { x: place.x, y: place.y, width: place.width, height: place.height });
        });
        if (succeeded && !batchCancelRequested) {
          const saved = await downloadBlob(new Blob([await pdf.save()], { type: 'application/pdf' }), formatBatchOutputName(batchNameTpl, 'Album', 1, 'pdf'));
          if (saved === false) {
            batchLastSummary = '<strong>Album PDF non enregistré.</strong>';
            return;
          }
        }
        batchLastSummary = batchCancelRequested ? '<strong>Album PDF annulé.</strong>' : `Album PDF préparé : ${succeeded} page(s).`;
      } else {
        const names = await planBatchNames(queue, outDir);
        // Pure Rust path: no develop edits, no watermark, a format Rust reads and writes, no
        // transparency to flatten (Rust would turn it black) and no EXIF to keep.
        const canUseFastRust =
          outDir &&
          !batchWatermark.trim() &&
          ['jpg', 'png', 'bmp', 'tiff', 'ico', 'tga'].includes(batchFormat) &&
          (batchStripExif || !['jpg', 'png'].includes(batchFormat)) &&
          queue.every(
            (it) =>
              !isVirtualPath(it.path) &&
              (!batchApplyDevelop || !hasDevelopEdits(it.recipe)) &&
              (flat ? ['jpg', 'jpeg', 'bmp', 'heic', 'heif'] : ['jpg', 'jpeg', 'png', 'bmp', 'tif', 'tiff', 'ico', 'tga', 'heic', 'heif']).includes(it.ext.toLowerCase())
          );

        if (canUseFastRust) {
          for (let i = 0; i < queue.length && !batchCancelRequested; i += 8) {
            progLbl.textContent = `Conversion native multi-cœurs : ${i} / ${queue.length} photo(s)…`;
            const jobs: PhotoBatchJob[] = queue.slice(i, i + 8).map((item, k) => ({
              srcPath: item.path,
              destPath: joinPath(outDir, names[i + k]),
              format: batchFormat,
              quality: batchQuality,
              maxEdge: batchResizeMode === 'maxEdge' ? batchMaxEdge : null,
              scalePct: batchResizeMode === 'scale' ? batchScalePct : null,
              exactWidth: batchResizeMode === 'exact' ? batchExactW : null,
              exactHeight: batchResizeMode === 'exact' ? batchExactH : null,
              overwrite: batchOverwrite,
            }));
            const report = await rustApi.photoBatchConvert(jobs);
            succeeded += report.succeeded;
            bytesBefore += report.bytesBefore;
            bytesAfter += report.bytesAfter;
            report.results.filter((r) => !r.ok).forEach((r) => errors.push(`${r.srcPath.split(/[\\/]/).pop()} : ${r.error || 'échec'}`));
            setProgress(Math.min(queue.length, i + 8));
          }
        } else {
          await forEachItem(async (item, i) => {
            const out = await renderItem(item);
            let written: number;
            if (batchFormat === 'ico') {
              if (!outDir) throw new Error('le format ICO demande l’application de bureau et un dossier de destination');
              const icon = renderDevelopedCanvas(out, defaultRecipe(), { maxEdge: 256 });
              const rgba = icon.getContext('2d')!.getImageData(0, 0, icon.width, icon.height).data;
              written = (await rustApi.photoEncodeRgbaToFile({
                rgbaBytes: Array.from(rgba),
                width: icon.width,
                height: icon.height,
                outputPath: joinPath(outDir, names[i]),
                format: 'ico',
              })).size;
            } else {
              const bytes = await encodeBatchItem(out, item);
              if (outDir) await rustApi.writeBase64File(joinPath(outDir, names[i]), bytesToBase64(bytes));
              else if (await downloadBlob(new Blob([bytes as BlobPart]), names[i]) === false) throw new Error('non enregistrée');
              written = bytes.length;
            }
            bytesBefore += item.size || 0;
            bytesAfter += written;
          });
        }
        const diffPct = bytesBefore > 0 ? Math.round(((bytesAfter - bytesBefore) / bytesBefore) * 100) : 0;
        batchLastSummary = `<strong>${batchCancelRequested ? 'Lot annulé' : 'Conversion terminée'} :</strong> ${succeeded} réussie(s) sur ${queue.length}, ${errors.length} échouée(s) · Avant ${fmtBytes(bytesBefore)} → Après ${fmtBytes(bytesAfter)} (${diffPct > 0 ? `+${diffPct}` : diffPct}%)`;
        if (outDir && succeeded) $('#lrOpenBatchOutDirBtn').style.display = 'inline-flex';
      }
      showToast(
        batchCancelRequested
          ? `Lot annulé : ${succeeded} photo(s) traitée(s) sur ${queue.length}`
          : errors.length
            ? `Lot terminé avec ${errors.length} échec(s) : ${succeeded} photo(s) traitée(s)`
            : `Lot terminé : ${succeeded} photo(s) traitée(s)`
      );
    } catch (e: any) {
      errors.push(String(e?.message || e));
      batchLastSummary = `<strong>Lot interrompu :</strong> ${succeeded} photo(s) traitée(s) sur ${queue.length}`;
      showToast('Lot interrompu : ' + (e?.message || e));
    } finally {
      if (errors.length) {
        batchLastSummary += `<ul style="margin:6px 0 0;padding-left:18px">${errors.slice(0, 20).map((x) => `<li>${esc(x)}</li>`).join('')}${errors.length > 20 ? `<li>… et ${errors.length - 20} autre(s)</li>` : ''}</ul>`;
      }
      batchRunning = false;
      $('#lrCancelBatchBtn').style.display = 'none';
      $('#lrRunBatchBtn').removeAttribute('disabled');
      renderBatchWorkspace();
    }
  }
  let dirLoadSeq = 0;
  async function loadDirectory(dirPath: string) {
    if (dirPath === 'demo://Studio') {
      dirLoadSeq++;
      loadingDir = false;
      const demo = buildBrowserDemoPhotos();
      demo.records.forEach((r) => {
        if (!catalog.records[r.path]) catalog.records[r.path] = r;
        const url = demo.previews.get(r.path);
        if (url) thumbCache.set(r.path, url);
      });
      currentDir = 'demo://Studio';
      currentListing = {
        dir: 'demo://Studio',
        parentDir: null,
        breadcrumbs: [{ name: 'Photothèque Démo', path: 'demo://Studio' }],
        folders: [],
        photos: demo.records.map((r) => ({
          path: r.path,
          name: r.name,
          ext: r.ext,
          size: r.size,
          modifiedTs: r.modifiedTs,
          modifiedLabel: '',
          width: r.width,
          height: r.height,
          isRaw: false,
          isProject: false,
          exif: {
            camera: r.camera || '',
            dateTaken: r.dateTaken || '',
            iso: r.iso || '',
            fNumber: r.fNumber || '',
            shutter: r.shutter || '',
            focalLength: r.focalLength || '',
            orientation: 1,
          },
        })),
        rawCount: 0,
        truncated: false,
      };
      if (!focusedPath || !currentListing.photos.some((p) => p.path === focusedPath)) {
        focusedPath = currentListing.photos[0]?.path || null;
        if (focusedPath) selectedPaths = new Set([focusedPath]);
      }
      renderRootsAndFolders();
      renderCatalogTree();
      renderLibraryGrid();
      return;
    }

    const seq = ++dirLoadSeq;
    loadingDir = true;
    $('#lrLibraryStatus').textContent = 'Lecture du dossier…';
    try {
      const listing = await rustApi.photoListDir(dirPath, includeSubfolders, MAX_DIR_ITEMS);
      // Another folder was opened meanwhile: keep that one.
      if (seq !== dirLoadSeq) return;
      currentListing = listing;
      currentDir = listing.dir;
      catalog.lastFolder = listing.dir;
      listing.photos.forEach((p) => ensureRecord(p));
      if (!focusedPath || !listing.photos.some((p) => p.path === focusedPath)) {
        focusedPath = listing.photos[0]?.path || null;
        if (focusedPath) selectedPaths = new Set([focusedPath]);
      }
      scheduleCatalogSave();
    } catch (e: any) {
      if (seq === dirLoadSeq) showToast(e?.message || String(e));
    } finally {
      if (seq === dirLoadSeq) {
        loadingDir = false;
        renderRootsAndFolders();
        renderCatalogTree();
        renderLibraryGrid();
      }
    }
  }

  /** Makes sure a file is in the catalogue, even when the folder listing left it out. */
  function ensureListed(path: string, name = path.split(/[\\/]/).pop() || path) {
    if (catalog.records[path]) return;
    ensureRecord({
      path,
      name,
      ext: (name.split('.').pop() || 'png').toLowerCase(),
      size: 0,
      modifiedTs: 0,
      modifiedLabel: '',
      width: 0,
      height: 0,
      isRaw: false,
      isProject: false,
      exif: { camera: '', dateTaken: '', iso: '', fNumber: '', shutter: '', focalLength: '', orientation: 1 },
    });
  }

  function setSubView(mode: LibrarySubView) {
    subView = mode;
    host.querySelectorAll<HTMLElement>('[data-subview]').forEach((x) => x.classList.toggle('active', x.dataset.subview === mode));
    renderLibraryGrid();
  }

  function setTab(mode: LightroomTabMode) {
    activeTab = mode;
    host.querySelectorAll<HTMLElement>('[data-lr-panel]').forEach((el) => {
      el.style.display = el.dataset.lrPanel === mode ? 'flex' : 'none';
    });
    if (mode === 'library') {
      onTitleChange(currentDir ? currentDir : 'Bibliothèque & Explorateur');
      renderLibraryGrid();
    } else if (mode === 'develop') {
      const f = getFocusedItem();
      onTitleChange(f ? f.name : 'Développement Photo');
      renderPresetDropdowns();
      renderDevelopSliders();
      renderDevelopPreview();
      renderDevelopFilmstrip();
    } else if (mode === 'batch') {
      onTitleChange('Conversion & Export en bloc');
      renderBatchWorkspace();
    }
    updateBatchCounts();
  }

  function openSyncModal() {
    const targets = getTargetPaths();
    if (targets.length < 2) {
      showToast('Sélectionnez au moins 2 photos pour synchroniser les retouches.');
      return;
    }
    $('#lrSyncTargetCount').textContent = String(targets.length);
    $('#lrSyncModal').style.display = 'flex';
  }

  function bindUi() {
    $('#lrPickDirBtn').addEventListener('click', async () => {
      if (isTauriRuntime()) {
        const picked = await rustApi.pickFolder();
        if (picked) {
          catalogScope = 'folder';
          await loadDirectory(picked);
        }
      } else {
        $<HTMLInputElement>('#lrHiddenFileInput').click();
      }
    });

    $('#lrImportFilesBtn').addEventListener('click', async () => {
      if (!isTauriRuntime()) return $<HTMLInputElement>('#lrHiddenFileInput').click();
      // Real paths, not in-memory copies: otherwise ratings and edits would be lost on restart.
      const picked = await rustApi.pickFile(
        [{ name: 'Photos', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'tga', 'heic', 'heif', 'avif', 'svg', 'ico', ...RAW_EXTS] }],
        true
      );
      if (!picked.length) return;
      catalogScope = 'folder';
      filters.collectionId = 'all';
      await loadDirectory(dirnameOf(picked[0]));
      picked.forEach((p) => ensureListed(p));
      focusedPath = picked[0];
      selectedPaths = new Set(picked);
      renderCatalogTree();
      renderLibraryGrid();
      showToast(`${picked.length} photo(s) ouverte(s) et sélectionnée(s) dans leur dossier`);
    });

    $<HTMLInputElement>('#lrHiddenFileInput').addEventListener('change', async (ev) => {
      const files = Array.from((ev.target as HTMLInputElement).files || []);
      if (!files.length) return;
      const newEntries: PhotoFileEntry[] = [];
      for (const f of files) {
        const url = await new Promise<string>((res) => {
          const fr = new FileReader();
          fr.onload = () => res(String(fr.result || ''));
          fr.readAsDataURL(f);
        });
        const im = new Image();
        await new Promise<void>((res) => {
          im.onload = () => res();
          im.onerror = () => res();
          im.src = url;
        });
        const mPath = `mem://${Date.now()}_${f.name}`;
        thumbCache.set(mPath, url);
        const ext = (f.name.split('.').pop() || 'png').toLowerCase();
        newEntries.push({
          path: mPath,
          name: f.name,
          ext,
          size: f.size,
          modifiedTs: Math.floor(f.lastModified / 1000),
          modifiedLabel: '',
          width: im.naturalWidth,
          height: im.naturalHeight,
          isRaw: false,
          isProject: false,
          exif: { camera: '', dateTaken: '', iso: '', fNumber: '', shutter: '', focalLength: '', orientation: 1 },
        });
      }
      if (!currentListing) {
        currentListing = {
          dir: 'mem://Importées',
          parentDir: null,
          breadcrumbs: [{ name: 'Fichiers importés', path: 'mem://Importées' }],
          folders: [],
          photos: [],
          rawCount: 0,
          truncated: false,
        };
      }
      currentListing.photos = [...newEntries, ...currentListing.photos];
      newEntries.forEach((e) => ensureRecord(e));
      focusedPath = newEntries[0].path;
      selectedPaths = new Set(newEntries.map((x) => x.path));
      renderCatalogTree();
      renderLibraryGrid();
      showToast(`${files.length} photo(s) ajoutée(s) au catalogue`);
    });

    $<HTMLInputElement>('#lrRecursiveChk').addEventListener('change', (ev) => {
      includeSubfolders = (ev.target as HTMLInputElement).checked;
      if (currentDir) loadDirectory(currentDir);
    });

    $('#lrUpDirBtn').addEventListener('click', () => {
      if (currentListing?.parentDir) {
        catalogScope = 'folder';
        loadDirectory(currentListing.parentDir);
      }
    });
    $('#lrRefreshDirBtn').addEventListener('click', () => {
      thumbFailed.clear();
      if (currentDir) loadDirectory(currentDir);
    });
    $('#lrRevealDirBtn').addEventListener('click', () => {
      if (isTauriRuntime() && currentDir && !currentDir.startsWith('demo://')) rustApi.photoOpenFolder(currentDir);
    });

    $('#lrNewAlbumBtn').addEventListener('click', () => {
      const name = prompt('Nom du nouvel album photo :');
      if (!name || !name.trim()) return;
      const palette = ['#876b8c', '#b86554', '#5e826b', '#557496', '#b58547'];
      const col: PhotoCollection = {
        id: 'col_' + Date.now(),
        name: name.trim(),
        color: palette[catalog.collections.length % palette.length],
        createdAt: new Date().toISOString(),
      };
      catalog.collections.push(col);
      scheduleCatalogSave();
      renderCatalogTree();
      renderPresetDropdowns();
      showToast(`Album « ${col.name} » créé`);
    });

    $<HTMLInputElement>('#lrSearchInp').addEventListener('input', (ev) => {
      filters.search = (ev.target as HTMLInputElement).value;
      renderLibraryGrid();
    });
    $<HTMLSelectElement>('#lrRatingSel').addEventListener('change', (ev) => {
      filters.minRating = Number((ev.target as HTMLSelectElement).value);
      renderLibraryGrid();
    });
    $<HTMLSelectElement>('#lrFlagSel').addEventListener('change', (ev) => {
      filters.flag = (ev.target as HTMLSelectElement).value as 'all' | FlagStatus;
      renderLibraryGrid();
    });
    $<HTMLSelectElement>('#lrFormatSel').addEventListener('change', (ev) => {
      filters.format = (ev.target as HTMLSelectElement).value;
      renderLibraryGrid();
    });
    $<HTMLSelectElement>('#lrSortSel').addEventListener('change', (ev) => {
      const [sBy, sDir] = (ev.target as HTMLSelectElement).value.split(':');
      filters.sortBy = sBy as any;
      filters.sortDir = (sDir as any) || 'asc';
      renderLibraryGrid();
    });
    $<HTMLInputElement>('#lrGridZoom').addEventListener('input', (ev) => {
      thumbGridSize = Number((ev.target as HTMLInputElement).value);
      $('#lrPhotoGrid').style.setProperty('--lr-thumb-min', `${thumbGridSize}px`);
    });

    host.querySelectorAll<HTMLButtonElement>('[data-subview]').forEach((b) => {
      b.addEventListener('click', () => setSubView((b.dataset.subview || 'grid') as LibrarySubView));
    });

    $('#lrSelAllBtn').addEventListener('click', () => {
      selectedPaths = new Set(getActivePoolRecords().map((x) => x.path));
      renderLibraryGrid();
    });
    $('#lrSelNoneBtn').addEventListener('click', () => {
      selectedPaths.clear();
      renderLibraryGrid();
    });

    $<HTMLSelectElement>('#lrQuickBatchPreset').addEventListener('change', (ev) => {
      const pid = (ev.target as HTMLSelectElement).value;
      if (!pid) return;
      const preset = [...LIGHTROOM_PRESETS, ...catalog.presets].find((p) => p.id === pid);
      if (!preset) return;
      const targets = getTargetPaths();
      rememberRecipes(targets);
      targets.forEach((p) => {
        const rec = catalog.records[p];
        if (rec) {
          rec.recipe = applyPresetToRecipe(preset, rec.recipe);
          rec.updatedAt = new Date().toISOString();
        }
      });
      (ev.target as HTMLSelectElement).value = '';
      scheduleCatalogSave();
      renderLibraryGrid();
      showToast(`Preset « ${preset.name} » appliqué à ${targets.length} photo(s)`);
    });

    $<HTMLSelectElement>('#lrBatchAddAlbumSel').addEventListener('change', (ev) => {
      const cid = (ev.target as HTMLSelectElement).value;
      if (!cid) return;
      const targets = getTargetPaths();
      targets.forEach((p) => {
        const rec = catalog.records[p];
        if (rec && !rec.collections.includes(cid)) rec.collections.push(cid);
      });
      (ev.target as HTMLSelectElement).value = '';
      scheduleCatalogSave();
      renderCatalogTree();
      showToast(`${targets.length} photo(s) ajoutée(s) à l’album`);
    });

    $('#lrBatchRate5Btn').addEventListener('click', () => {
      const targets = getTargetPaths();
      targets.forEach((p) => {
        if (catalog.records[p]) catalog.records[p].rating = 5;
      });
      scheduleCatalogSave();
      renderCatalogTree();
      renderLibraryGrid();
    });

    $('#lrBatchPickBtn').addEventListener('click', () => {
      const targets = getTargetPaths();
      targets.forEach((p) => {
        if (catalog.records[p]) catalog.records[p].flag = 'pick';
      });
      scheduleCatalogSave();
      renderCatalogTree();
      renderLibraryGrid();
    });

    const pasteToSelection = () => {
      if (!copiedRecipe) return;
      const targets = getTargetPaths();
      rememberRecipes(targets);
      targets.forEach((p) => {
        const rec = catalog.records[p];
        if (rec) {
          rec.recipe = syncRecipeWithMask(rec.recipe, copiedRecipe!, defaultSyncMask());
          rec.updatedAt = new Date().toISOString();
        }
      });
      scheduleCatalogSave();
      if (activeTab === 'develop') {
        renderDevelopSliders();
        renderDevelopPreview();
        renderDevelopFilmstrip();
      } else {
        renderLibraryGrid();
      }
      showToast(`Réglages collés sur ${targets.length} photo(s)`);
    };

    $('#lrBatchPasteBtn').addEventListener('click', pasteToSelection);
    $('#lrDevPasteBtn').addEventListener('click', pasteToSelection);

    $('#lrDevCopyBtn').addEventListener('click', () => {
      const f = getFocusedItem();
      if (!f) return;
      copiedRecipe = { ...normalizeRecipe(f.recipe) };
      updateBatchCounts();
      showToast(`Réglages copiés depuis « ${f.name} »`);
    });

    $('#lrDevSyncBtn').addEventListener('click', openSyncModal);
    $('#lrSyncCancelBtn').addEventListener('click', () => {
      $('#lrSyncModal').style.display = 'none';
    });
    $('#lrSyncApplyBtn').addEventListener('click', () => {
      const focus = getFocusedItem();
      if (!focus) return;
      const mask: DevelopSyncMask = {
        tone: $<HTMLInputElement>('#lrSyncTone').checked,
        color: $<HTMLInputElement>('#lrSyncColor').checked,
        detail: $<HTMLInputElement>('#lrSyncDetail').checked,
        effects: $<HTMLInputElement>('#lrSyncEffects').checked,
        transform: $<HTMLInputElement>('#lrSyncTransform').checked,
      };
      let count = 0;
      const targets = getTargetPaths().filter((p) => p !== focus.path);
      rememberRecipes(targets);
      targets.forEach((p) => {
        const rec = catalog.records[p];
        if (rec) {
          rec.recipe = syncRecipeWithMask(rec.recipe, focus.recipe, mask);
          rec.updatedAt = new Date().toISOString();
          count++;
        }
      });
      $('#lrSyncModal').style.display = 'none';
      scheduleCatalogSave();
      renderDevelopFilmstrip();
      renderLibraryGrid();
      showToast(`Retouche synchronisée sur ${count} autre(s) photo(s)`);
    });

    $('#lrDevAutoToneBtn').addEventListener('click', async () => {
      const focus = getFocusedItem();
      if (!focus) return;
      try {
        const src = await loadFullSourceCanvas(focus);
        const smp = document.createElement('canvas');
        smp.width = 240;
        smp.height = Math.max(24, Math.round((src.height / Math.max(1, src.width)) * 240));
        smp.getContext('2d')!.drawImage(src, 0, 0, smp.width, smp.height);
        const data = smp.getContext('2d')!.getImageData(0, 0, smp.width, smp.height).data;
        rememberRecipes([focus.path]);
        focus.recipe = computeAutoToneRecipe(data, focus.recipe);
        focus.updatedAt = new Date().toISOString();
        scheduleCatalogSave();
        renderDevelopSliders();
        renderDevelopPreview();
        renderDevelopFilmstrip();
        showToast('Ton Auto appliqué');
      } catch (e: any) {
        showToast(e?.message || 'Ton Auto impossible sur cette photo');
      }
    });

    $('#lrDevResetBtn').addEventListener('click', () => {
      const focus = getFocusedItem();
      if (!focus) return;
      rememberRecipes([focus.path]);
      focus.recipe = defaultRecipe();
      scheduleCatalogSave();
      renderPresetDropdowns();
      renderDevelopSliders();
      renderDevelopPreview();
      renderDevelopFilmstrip();
    });

    $('#lrSavePresetBtn').addEventListener('click', () => {
      const focus = getFocusedItem();
      if (!focus) return;
      const name = prompt('Nom du préréglage photo personnalisé :');
      if (!name || !name.trim()) return;
      const preset: DevelopPreset = {
        id: 'usr_' + Date.now(),
        name: name.trim(),
        category: 'Perso',
        recipe: { ...normalizeRecipe(focus.recipe) },
        custom: true,
      };
      catalog.presets.push(preset);
      scheduleCatalogSave();
      renderPresetDropdowns();
      showToast(`Préréglage « ${preset.name} » enregistré`);
    });

    $('#lrDevSplitBtn').addEventListener('click', () => {
      splitBeforeAfter = !splitBeforeAfter;
      $('#lrDevSplitBtn').classList.toggle('t-btn-primary', splitBeforeAfter);
      renderDevelopPreview();
    });

    const holdBtn = $('#lrDevHoldOrigBtn');
    holdBtn.addEventListener('mousedown', () => {
      showOriginalHold = true;
      renderDevelopPreview();
    });
    holdBtn.addEventListener('mouseup', () => {
      showOriginalHold = false;
      renderDevelopPreview();
    });
    holdBtn.addEventListener('mouseleave', () => {
      if (showOriginalHold) {
        showOriginalHold = false;
        renderDevelopPreview();
      }
    });

    // Draggable Avant/Après handle
    let splitDragging = false;
    $('#lrSplitHandle').addEventListener('mousedown', (e) => {
      e.preventDefault();
      splitDragging = true;
    });
    window.addEventListener('mousemove', (e) => {
      if (!splitDragging) return;
      const cv = $('#lrDevCanvas');
      const r = cv.getBoundingClientRect();
      if (r.width <= 0) return;
      splitRatio = Math.max(0.05, Math.min(0.95, (e.clientX - r.left) / r.width));
      renderDevelopPreview();
    });
    window.addEventListener('mouseup', () => {
      splitDragging = false;
    });

    const stepDev = (delta: number) => {
      const items = getActivePoolRecords();
      if (!items.length) return;
      const curIdx = items.findIndex((x) => x.path === focusedPath);
      const nextIdx = (curIdx + delta + items.length) % items.length;
      focusedPath = items[nextIdx].path;
      selectedPaths = new Set([focusedPath]);
      updateBatchCounts();
      renderPresetDropdowns();
      renderDevelopSliders();
      renderDevelopPreview();
      renderDevelopFilmstrip();
    };
    $('#lrDevPrevBtn').addEventListener('click', () => stepDev(-1));
    $('#lrDevNextBtn').addEventListener('click', () => stepDev(1));

    $('#lrDevRotLBtn').addEventListener('click', () => {
      const f = getFocusedItem();
      if (!f) return;
      rememberRecipes([f.path]);
      turnRecipe(f.recipe, -1);
      scheduleCatalogSave();
      renderDevelopPreview();
    });
    $('#lrDevRotRBtn').addEventListener('click', () => {
      const f = getFocusedItem();
      if (!f) return;
      rememberRecipes([f.path]);
      turnRecipe(f.recipe, 1);
      scheduleCatalogSave();
      renderDevelopPreview();
    });
    $('#lrDevFlipHBtn').addEventListener('click', () => {
      const f = getFocusedItem();
      if (!f) return;
      rememberRecipes([f.path]);
      mirrorRecipe(f.recipe);
      scheduleCatalogSave();
      renderDevelopPreview();
    });
    $('#lrDevCropBtn').addEventListener('click', async () => {
      const f = getFocusedItem();
      if (!f) return;
      try {
        const src = await loadFullSourceCanvas(f), { crop, straighten, ...rest } = normalizeRecipe(f.recipe);
        const small = renderDevelopedCanvas(src, { ...rest }, { maxEdge: 760 });
        const ans = await askCrop((deg) => renderDevelopedCanvas(small, { ...defaultRecipe(), straighten: deg }), crop, straighten || 0);
        if (!ans) return;
        rememberRecipes([f.path]);
        delete f.recipe.crop; delete f.recipe.straighten;
        if (ans.crop) f.recipe.crop = ans.crop;
        if (Math.abs(ans.straighten) > 0.01) f.recipe.straighten = ans.straighten;
        f.updatedAt = new Date().toISOString();
        scheduleCatalogSave();
        renderDevelopPreview();
        renderDevelopFilmstrip();
      } catch (e: any) { showToast('Recadrage impossible : ' + (e?.message || e)); }
    });
    const merge = (kind: 'hdr' | 'panorama') => {
      if (!isTauriRuntime()) return showToast('Disponible dans l’application de bureau uniquement.');
      const paths = getActivePoolRecords().filter((x) => selectedPaths.has(x.path) && !isVirtualPath(x.path) && x.ext !== 'toolityy-img' && x.ext !== 'svg').map((x) => x.path);
      openMergeDialog(kind, paths, showToast,
        (r) => { if (dirnameOf(r.path) === currentDir) void loadDirectory(currentDir); },
        (path) => onSendToViewer(path, path.split(/[\\/]/).pop() || path));
    };
    $('#lrMergeHdrBtn').addEventListener('click', () => merge('hdr'));
    $('#lrMergePanoBtn').addEventListener('click', () => merge('panorama'));
    $('#lrDevUndoBtn').addEventListener('click', () => stepRecipeHistory(recipeUndo, recipeRedo));
    $('#lrDevRedoBtn').addEventListener('click', () => stepRecipeHistory(recipeRedo, recipeUndo));
    $('#lrDevFitBtn').addEventListener('click', () => {
      devZoom = 'fit';
      renderDevelopPreview();
    });
    $('#lrDev100Btn').addEventListener('click', () => {
      devZoom = 1;
      renderDevelopPreview();
    });

    const sendFocusToStudio = async () => {
      const f = getFocusedItem();
      if (!f) return;
      if (f.ext === 'toolityy-img') return sendFocusToViewer();
      try {
        const src = await loadFullSourceCanvas(f);
        const baked = renderDevelopedCanvas(src, f.recipe);
        onSendToStudio(baked, f.name, isVirtualPath(f.path) ? null : f.path);
      } catch (e: any) {
        showToast(e?.message || 'Impossible de charger dans Studio Calques');
      }
    };

    const sendFocusToViewer = () => {
      const f = getFocusedItem();
      if (!f) return;
      onSendToViewer(f.path, f.name, thumbCache.get(f.path));
    };

    $('#lrOpenInDevelopBtn').addEventListener('click', () => setTab('develop'));
    $('#lrOpenInStudioBtn').addEventListener('click', sendFocusToStudio);
    $('#lrDevToStudioBtn').addEventListener('click', sendFocusToStudio);
    $('#lrDevToViewerBtn').addEventListener('click', sendFocusToViewer);
    $('#lrGoBatchExportBtn').addEventListener('click', () => setTab('batch'));
    $('#lrDevToBatchBtn').addEventListener('click', () => setTab('batch'));
    $('#lrBatchBackLibBtn').addEventListener('click', () => setTab('library'));

    // Batch Controls
    $<HTMLSelectElement>('#lrBatchSourceSel').addEventListener('change', (ev) => {
      batchSourceMode = (ev.target as HTMLSelectElement).value as any;
      renderBatchWorkspace();
    });
    $<HTMLSelectElement>('#lrBatchFmtSel').addEventListener('change', (ev) => {
      batchFormat = (ev.target as HTMLSelectElement).value;
      renderBatchWorkspace();
    });
    $<HTMLInputElement>('#lrBatchQualRange').addEventListener('input', (ev) => {
      batchQuality = Number((ev.target as HTMLInputElement).value);
      $('#lrBatchQualVal').textContent = `${batchQuality}%`;
    });
    $<HTMLSelectElement>('#lrBatchResizeSel').addEventListener('change', (ev) => {
      batchResizeMode = (ev.target as HTMLSelectElement).value as any;
      renderBatchWorkspace();
    });
    $<HTMLSelectElement>('#lrBatchMaxEdgeSel').addEventListener('change', (ev) => {
      batchMaxEdge = Number((ev.target as HTMLSelectElement).value);
    });
    $<HTMLInputElement>('#lrBatchScaleRange').addEventListener('input', (ev) => {
      batchScalePct = Number((ev.target as HTMLInputElement).value);
      $('#lrBatchScaleVal').textContent = `${batchScalePct}%`;
    });
    $<HTMLInputElement>('#lrBatchExactW').addEventListener('input', (ev) => {
      batchExactW = Number((ev.target as HTMLInputElement).value) || 1920;
    });
    $<HTMLInputElement>('#lrBatchExactH').addEventListener('input', (ev) => {
      batchExactH = Number((ev.target as HTMLInputElement).value) || 1080;
    });
    $<HTMLInputElement>('#lrBatchNameTpl').addEventListener('input', (ev) => {
      batchNameTpl = (ev.target as HTMLInputElement).value;
      renderBatchWorkspace();
    });
    $<HTMLInputElement>('#lrBatchWmInp').addEventListener('input', (ev) => {
      batchWatermark = (ev.target as HTMLInputElement).value;
    });
    $<HTMLSelectElement>('#lrBatchWmPos').addEventListener('change', (ev) => {
      batchWatermarkPos = (ev.target as HTMLSelectElement).value as any;
    });
    $<HTMLInputElement>('#lrBatchApplyDevChk').addEventListener('change', (ev) => {
      batchApplyDevelop = (ev.target as HTMLInputElement).checked;
      renderBatchWorkspace();
    });
    $<HTMLInputElement>('#lrBatchStripExifChk').addEventListener('change', (ev) => {
      batchStripExif = (ev.target as HTMLInputElement).checked;
    });
    $<HTMLInputElement>('#lrBatchOverwriteChk').addEventListener('change', (ev) => {
      batchOverwrite = (ev.target as HTMLInputElement).checked;
    });
    $('#lrBatchPickOutBtn').addEventListener('click', async () => {
      if (!isTauriRuntime()) return showToast('En mode web, les exports se téléchargent automatiquement.');
      const picked = await rustApi.pickFolder();
      if (picked) {
        batchOutDir = picked;
        batchOutDirChosen = true;
        $<HTMLInputElement>('#lrBatchOutDirInp').value = picked;
      }
    });
    $('#lrRunBatchBtn').addEventListener('click', runBatchConversion);
    $('#lrCancelBatchBtn').addEventListener('click', () => {
      batchCancelRequested = true;
    });
    $('#lrOpenBatchOutDirBtn').addEventListener('click', () => {
      if (isTauriRuntime() && batchOutDir) rustApi.photoOpenFolder(batchOutDir);
    });
  }

  let externalRequested = false;

  async function loadCatalog() {
    try {
      const saved = await rustApi.storeGet<PhotoCatalogState | null>(CATALOG_STORE_KEY, null);
      if (saved && saved.records) {
        catalog = {
          version: 1,
          records: saved.records || {},
          collections: Array.isArray(saved.collections) && saved.collections.length ? saved.collections : createEmptyCatalog().collections,
          presets: Array.isArray(saved.presets) ? saved.presets : [],
          lastFolder: saved.lastFolder || '',
        };
      }
      catalogReady = true;
    } catch {
      // Never write over a catalogue that could not be read.
      if (isTauriRuntime()) showToast('Catalogue photo illisible : les notes et retouches de cette session ne seront pas enregistrées.');
    }
  }

  async function init() {
    await catalogLoaded;
    if (isTauriRuntime()) {
      try {
        roots = await rustApi.photoExplorerRoots();
        if (externalRequested) {
          renderRootsAndFolders();
          renderPresetDropdowns();
          return;
        }
        const startDir = catalog.lastFolder || roots.find((r) => r.id === 'pictures')?.path || roots[0]?.path || '';
        if (startDir) {
          await loadDirectory(startDir);
        } else {
          await loadDirectory('demo://Studio');
        }
      } catch {
        await loadDirectory('demo://Studio');
      }
    } else {
      await loadDirectory('demo://Studio');
    }
    renderPresetDropdowns();
  }

  async function openExternalPath(path: string, name: string, dataUrl?: string) {
    if (!isVirtualPath(path) && isTauriRuntime()) externalRequested = true;
    else if (dataUrl) thumbCache.set(path, dataUrl);
    await catalogLoaded;
    const parent = path ? dirnameOf(path) : '';
    if (parent && parent !== currentDir && !path.startsWith('demo://') && isTauriRuntime()) {
      await loadDirectory(parent);
    }
    ensureListed(path, name);
    focusedPath = path;
    selectedPaths = new Set([path]);
    setTab('develop');
  }

  function handleKeydown(e: KeyboardEvent): boolean {
    if ((e.target as HTMLElement)?.tagName === 'INPUT' || (e.target as HTMLElement)?.tagName === 'TEXTAREA' || (e.target as HTMLElement)?.tagName === 'SELECT') {
      return false;
    }
    const focus = getFocusedItem();
    const k = e.key.toLowerCase();

    if ((e.ctrlKey || e.metaKey) && e.shiftKey && k === 'c' && focus) {
      e.preventDefault();
      copiedRecipe = { ...normalizeRecipe(focus.recipe) };
      updateBatchCounts();
      showToast(`Réglages copiés depuis « ${focus.name} »`);
      return true;
    }
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && k === 'v' && copiedRecipe) {
      e.preventDefault();
      $('#lrBatchPasteBtn').click();
      return true;
    }
    if ((e.ctrlKey || e.metaKey) && (k === 'z' || k === 'y')) {
      e.preventDefault();
      if (k === 'y' || e.shiftKey) stepRecipeHistory(recipeRedo, recipeUndo);
      else stepRecipeHistory(recipeUndo, recipeRedo);
      return true;
    }
    // Ctrl+C, Ctrl+P… are not rating shortcuts, and the batch tab does not show ratings.
    if (e.ctrlKey || e.metaKey || e.altKey || activeTab === 'batch') return false;
    if (['0', '1', '2', '3', '4', '5'].includes(k) && focus) {
      e.preventDefault();
      const rating = Number(k) as 0 | 1 | 2 | 3 | 4 | 5;
      const targets = getTargetPaths();
      targets.forEach((p) => {
        if (catalog.records[p]) catalog.records[p].rating = rating;
      });
      scheduleCatalogSave();
      renderCatalogTree();
      if (activeTab === 'develop') {
        renderDevelopSliders();
        renderDevelopFilmstrip();
      } else {
        renderLibraryGrid();
      }
      return true;
    }
    if ((k === 'p' || k === 'x' || k === 'u') && focus) {
      e.preventDefault();
      const f: FlagStatus = k === 'p' ? 'pick' : k === 'x' ? 'reject' : 'none';
      const targets = getTargetPaths();
      targets.forEach((p) => {
        if (catalog.records[p]) catalog.records[p].flag = f;
      });
      scheduleCatalogSave();
      renderCatalogTree();
      if (activeTab === 'develop') {
        renderDevelopSliders();
        renderDevelopFilmstrip();
      } else {
        renderLibraryGrid();
      }
      return true;
    }
    if (e.key === '\\' && activeTab === 'develop') {
      e.preventDefault();
      splitBeforeAfter = !splitBeforeAfter;
      $('#lrDevSplitBtn').classList.toggle('t-btn-primary', splitBeforeAfter);
      renderDevelopPreview();
      return true;
    }
    if (k === 'g' || k === 'e') {
      setSubView(k === 'g' ? 'grid' : 'loupe');
      setTab('library');
      return true;
    }
    if (k === 'd' && focus) {
      setTab('develop');
      return true;
    }
    if (k === 'c' && activeTab === 'library') {
      setSubView(subView === 'compare' ? 'grid' : 'compare');
      return true;
    }
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      const items = getActivePoolRecords();
      if (!items.length) return false;
      const delta = e.key === 'ArrowRight' ? 1 : -1;
      const curIdx = items.findIndex((x) => x.path === focusedPath);
      const nextIdx = (curIdx + delta + items.length) % items.length;
      focusedPath = items[nextIdx].path;
      selectedPaths = new Set([focusedPath]);
      if (activeTab === 'develop') {
        renderPresetDropdowns();
        renderDevelopSliders();
        renderDevelopPreview();
        renderDevelopFilmstrip();
      } else if (activeTab === 'library') {
        renderLibraryGrid();
      }
      return true;
    }
    return false;
  }

  bindUi();
  renderColorFilterDots();
  renderPresetDropdowns();
  const catalogLoaded = loadCatalog();
  init();

  return {
    setTab,
    openExternalPath,
    handleKeydown,
    getFocusedRecipe,
    getFocusedItem,
    decodeFile: (path, name) => {
      ensureListed(path, name);
      return loadFullSourceCanvas(catalog.records[path]);
    },
  };
}
