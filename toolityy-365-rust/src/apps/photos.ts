import { isTauriRuntime, rustApi } from '../api/tauriBridge';
import type { FileReadDto } from '../api/tauriBridge';
import {
  applyAutoBackgroundRemove,
  applyBloomGlow,
  applyChromaticAberration,
  applyColorBalance,
  applyCurves,
  applyDesaturate,
  applyEdgeDetect,
  applyEmboss,
  applyFloodFill,
  applyGaussianBlur,
  applyHalftone,
  applyHighPass,
  applyHslByHueRange,
  applyInvert,
  applyLevels,
  applyLiquifyPush,
  applyMaskClippedEdit,
  applyMotionBlur,
  applyNoise,
  applyOilPaint,
  applyPixelate,
  applyPosterize,
  applyRadialBlur,
  applyShadowsHighlights,
  applySpongeAt,
  applySpotHealAt,
  applyTemperatureAndClarity,
  applyThreshold,
  applyUnsharpMask,
  computeHistogram,
  createColorSelection,
  createEllipseSelection,
  createFuzzySelection,
  createLassoSelection,
  createRectSelection,
  featherSelection,
  getAlphaBounds,
  getSelectionBounds,
  growSelection,
  invertSelection,
  shiftSelection,
  type HueRangeKey,
  type SelectionMask
} from './gimpEngine';
import {
  mountLightroomWorkspace,
  type LightroomWorkspaceController,
} from './lightroomWorkspace';
import { base64ToBytes, bytesToBase64 } from './lightroomEngine';
import {
  type LayerStyleFx,
  parseImgProject,
  serializeImgProject,
  type ToolityyImgProject
} from '../utils/projectFormat';
import { dropDraft, listDrafts, newDraftId, readDraft, saveDraft } from './photoDrafts';
import { isPhotoDialogOpen, openPhotoDialog } from './photoDialog';
import { askPerspective, outputSize as warpedSize, warpCanvas } from './perspective';
import { applyHdrLook } from './hdrLook';
import { drawSelectionOutline } from './selectionOutline';
import { gifFrames, pdfPlacement, printPicture, readExif, writeExif, type PdfPage } from './photoExif';
import { askText, drawText, readTextProps, type TextProps, type TextStyle } from './photoText';
import { ratioOptions, ratioValue, rectFrom } from './photoCrop';

export interface PhotoViewerController {
  openFile(payload: FileReadDto, refreshSibs?: boolean): Promise<void>;
  /** True while closing would lose edits (a montage of several layers counts until its project is saved). */
  hasUnsavedChanges(): boolean;
}

type ViewMode = 'library' | 'develop' | 'batch' | 'viewer' | 'studio';

type ToolId =
  | 'selRect'
  | 'selEllipse'
  | 'lasso'
  | 'polyLasso'
  | 'wand'
  | 'selColor'
  | 'move'
  | 'brush'
  | 'pencil'
  | 'airbrush'
  | 'eraser'
  | 'spotHeal'
  | 'clone'
  | 'liquify'
  | 'sponge'
  | 'smudge'
  | 'dodge'
  | 'burn'
  | 'blur'
  | 'bucket'
  | 'gradient'
  | 'picker'
  | 'text'
  | 'rect'
  | 'circle'
  | 'arrow'
  | 'crop';

function defaultLayerStyle(): LayerStyleFx {
  return {
    shadowEnabled: false, shadowBlur: 18, shadowColor: '#000000',
    strokeEnabled: false, strokeWidth: 4, strokeColor: '#ffffff',
    glowEnabled: false, glowBlur: 18, glowColor: '#38bdf8'
  };
}

interface Layer {
  id: string;
  name: string;
  canvas: HTMLCanvasElement;
  maskCanvas?: HTMLCanvasElement;
  maskEnabled: boolean;
  editingMask: boolean;
  lockAlpha: boolean;
  locked: boolean;
  styles: LayerStyleFx;
  x: number;
  y: number;
  visible: boolean;
  opacity: number;
  blend: GlobalCompositeOperation;
  /** What was typed, while the layer still is editable text. Never changed in place: the history shares it. */
  text?: TextProps;
}

/** Pixels kept by the history: a canvas that is never drawn on again, or its PNG once it gets old. */
interface CanvasRef {
  canvas: HTMLCanvasElement | null;
  blob: Blob | null;
  packFailed?: boolean;
}

interface GlobalAdj {
  brightness: number; contrast: number; saturate: number; sepia: number; grayscale: number;
  hue: number; invert: number; vignette: number; blurPx: number;
}

interface HistorySnap {
  docW: number;
  docH: number;
  activeLayerId: string;
  adj: GlobalAdj;
  baseOriginal: HTMLCanvasElement | null;
  layers: { layer: Layer; pixels: CanvasRef; mask?: CanvasRef }[];
}

/** Formats the web view cannot show: the Rust engine, or the preview inside a RAW file, gives the pixels. */
const DECODED_EXT = /\.(tiff?|tga|hei[cf]|cr2|cr3|nef|arw|dng|raf|orf|rw2|pef|srw)$/i;
const OPEN_EXTS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'ico', 'avif', 'heic', 'heif', 'tif', 'tiff', 'tga', 'cr2', 'cr3', 'nef', 'arw', 'dng', 'raf', 'orf', 'rw2', 'pef', 'srw'];

const esc = (s: string) =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function fmtBytes(n: number): string {
  if (!n) return '0 o';
  const u = ['o', 'Ko', 'Mo', 'Go'];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return (n / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1) + ' ' + u[i];
}

function extToMime(name: string): string {
  const ext = (name.split('.').pop() || '').toLowerCase();
  const map: Record<string, string> = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
    gif: 'image/gif', bmp: 'image/bmp', svg: 'image/svg+xml', ico: 'image/x-icon', avif: 'image/avif'
  };
  return map[ext] || 'image/png';
}

const PHOTO_PRESETS: Record<string, { bri: number; con: number; sat: number; sep: number; gray: number; hue: number; vig: number; blur: number }> = {
  orig:    { bri: 100, con: 100, sat: 100, sep: 0,  gray: 0,   hue: 0,   vig: 0,  blur: 0 },
  auto:    { bri: 106, con: 114, sat: 118, sep: 0,  gray: 0,   hue: 0,   vig: 8,  blur: 0 },
  vivid:   { bri: 105, con: 116, sat: 145, sep: 0,  gray: 0,   hue: 0,   vig: 10, blur: 0 },
  cinema:  { bri: 96,  con: 122, sat: 92,  sep: 12, gray: 0,   hue: -6,  vig: 34, blur: 0 },
  bw:      { bri: 104, con: 124, sat: 100, sep: 0,  gray: 100, hue: 0,   vig: 18, blur: 0 },
  sepia:   { bri: 102, con: 108, sat: 88,  sep: 78, gray: 0,   hue: 0,   vig: 22, blur: 0 },
  vintage: { bri: 104, con: 94,  sat: 82,  sep: 38, gray: 0,   hue: -10, vig: 28, blur: 0 },
  cool:    { bri: 102, con: 106, sat: 108, sep: 0,  gray: 0,   hue: 16,  vig: 10, blur: 0 },
  drama:   { bri: 92,  con: 138, sat: 84,  sep: 8,  gray: 0,   hue: 0,   vig: 44, blur: 0 }
};

const BLEND_MODES: { val: GlobalCompositeOperation; label: string }[] = [
  { val: 'source-over', label: 'Normal' },
  { val: 'multiply', label: 'Produit (Multiply)' },
  { val: 'screen', label: 'Superposition (Screen)' },
  { val: 'overlay', label: 'Incrustation (Overlay)' },
  { val: 'darken', label: 'Obscurcir' },
  { val: 'lighten', label: 'Éclaircir' },
  { val: 'color-dodge', label: 'Densité couleur -' },
  { val: 'color-burn', label: 'Densité couleur +' },
  { val: 'hard-light', label: 'Lumière crue' },
  { val: 'soft-light', label: 'Lumière tamisée' },
  { val: 'difference', label: 'Différence' },
  { val: 'exclusion', label: 'Exclusion' },
  { val: 'hue', label: 'Teinte' },
  { val: 'saturation', label: 'Saturation' },
  { val: 'color', label: 'Couleur' },
  { val: 'luminosity', label: 'Luminosité' }
];

function hexToRgba(hex: string): [number, number, number, number] {
  const clean = hex.replace('#', '');
  const n = parseInt(clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
}

function makeLayerCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function cloneCanvas(src: HTMLCanvasElement): HTMLCanvasElement {
  const c = makeLayerCanvas(src.width, src.height);
  c.getContext('2d')!.drawImage(src, 0, 0);
  return c;
}

/** Layer masks only use luminance: paint them in grey whatever the current colour. */
function toMaskGray(hex: string): string {
  const [r, g, b] = hexToRgba(hex);
  const v = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
  return rgbToHex(v, v, v);
}

function canvasToDataUrl(c: HTMLCanvasElement): Promise<string> {
  return new Promise((res, rej) => {
    c.toBlob((blob) => {
      if (!blob) return rej(new Error('Calque trop grand pour être encodé.'));
      const fr = new FileReader();
      fr.onload = () => res(String(fr.result));
      fr.onerror = () => rej(new Error('Lecture du calque impossible.'));
      fr.readAsDataURL(blob);
    }, 'image/png');
  });
}

export function mountPhotoViewer(
  root: HTMLElement,
  opts: { showToast: (m: string) => void; downloadBlob: (b: Blob, n: string) => Promise<boolean | void>; openInToolbox: (tab: string) => void }
): PhotoViewerController {
  const { showToast, downloadBlob, openInToolbox } = opts;

  let viewMode: ViewMode = 'library';
  let currentPath: string | null = null;
  let currentName = 'montage.png';
  let siblings: { path: string; name: string }[] = [];
  let sibIndex = -1;

  let docW = 0;
  let docH = 0;
  let zoom = 1;
  let fitMode = true;
  let showOriginal = false;
  let showGrid = false;

  // Global non-destructive filters
  let brightness = 100, contrast = 100, saturate = 100, sepia = 0, grayscale = 0, hue = 0, invert = 0, vignette = 0, blurPx = 0;

  // Layer stack
  let layers: Layer[] = [];
  let activeLayerId = '';
  let layerSeq = 1;

  // History
  let undoStack: HistorySnap[] = [];
  let redoStack: HistorySnap[] = [];

  // Selection mask
  let selectionMask: SelectionMask | null = null;
  let lassoPoints: { x: number; y: number }[] = [];
  let polyPoints: { x: number; y: number }[] = [];
  let previewSelRect: { x: number; y: number; w: number; h: number } | null = null;

  // Live non-destructive adjustment session for active Studio Pro sliders/curves!
  // Zero "Appliquer" click needed — every drag updates the canvas IMMEDIATELY!
  let liveSession: { layerId: string; baseData: ImageData; baseCanvas: HTMLCanvasElement } | null = null;
  let liveRaf = 0;
  let renderRaf = 0;
  const compositeBuf = document.createElement('canvas');
  const histogramBuf = document.createElement('canvas');
  const selectionBounds = new WeakMap<SelectionMask, ReturnType<typeof getSelectionBounds>>();

  // Unsaved work
  let dirty = false;
  /** Automatic copy of the open document, and the project file it was last saved to. */
  let docId = newDraftId();
  let projectPath: string | null = null;
  let docRev = 0;
  let openSeq = 0;
  let loadFailed = false;
  let navIndex = -1;
  let exporting = false;

  // Canvas untouched since the current tool stroke started, and the stroke itself
  let paintBase: HTMLCanvasElement | null = null;
  let strokeBuf: HTMLCanvasElement | null = null;

  // Studio tools state
  let activeTool: ToolId = 'brush';
  let brushColor = '#ef4444';
  let bgColor = '#ffffff';
  let brushSize = 24;
  let brushOpacity = 100;
  let brushHardness = 85;
  let wandTolerance = 32;
  let shapeFilled = false;
  let textStyle: 'solid' | 'gradient' | 'neon' | '3d' | 'outline' = 'gradient';
  let textSize = 72;
  let gradMode: 'linear' | 'radial' = 'linear';
  let exportQuality = 0.92;

  // Pointer interaction state
  let isDown = false;
  let startPt = { x: 0, y: 0 };
  let lastPt = { x: 0, y: 0 };
  let dragLayerOrigin = { x: 0, y: 0 };
  let cloneSrc: { x: number; y: number } | null = null;
  let cloneOffset = { dx: 0, dy: 0 };
  let cropRect: { x: number; y: number; w: number; h: number } | null = null;
  let previewShape: { x1: number; y1: number; x2: number; y2: number } | null = null;
  let previewGrad: { x1: number; y1: number; x2: number; y2: number } | null = null;
  let baseOriginalCanvas: HTMLCanvasElement | null = null;

  // Interactive Curves points
  let curveMidY = 128;
  let curveLowY = 64;
  let curveHighY = 192;

  root.innerHTML = `
    <div class="pv-shell is-library" id="pvShell">
      <!-- UNIFIED LIGHTROOM TOP SWITCHER -->
      <div class="lr-topbar">
        <div class="lr-topbar-left">
          <button class="t-btn t-btn-sm" id="lrTopOpenFileBtn">Ouvrir un fichier…</button>
          <button class="t-btn t-btn-sm" id="lrTopRecoverBtn" style="display:none" title="Rouvrir le dernier montage enregistré automatiquement">Récupérer le montage</button>
        </div>
        <div class="lr-mode-tabs" role="tablist">
          <button type="button" class="lr-mode-tab active" data-vmode="library">Bibliothèque &amp; Explorateur</button>
          <button type="button" class="lr-mode-tab" data-vmode="develop">Développement</button>
          <button type="button" class="lr-mode-tab" data-vmode="batch">Lot &amp; Conversion</button>
          <button type="button" class="lr-mode-tab" data-vmode="studio">Studio Calques</button>
          <button type="button" class="lr-mode-tab" data-vmode="viewer">Visionneuse</button>
        </div>
        <div class="lr-topbar-right">
          <span class="t-mono t-muted" id="lrHeaderStatusTitle" style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"></span>
        </div>
      </div>

      <!-- LIGHTROOM WORKSPACE HOST -->
      <div class="lr-host" id="lrHost"></div>

      <!-- TOP BAR -->
      <div class="pv-toolbar ps-legacy-bar">
        <button class="t-btn t-btn-primary" id="pvOpenBtn">📂 Ouvrir</button>
        <button class="t-btn ps-studio-only" id="pvSaveProjBtn" title="Enregistrer le projet sous… (Ctrl+S : même fichier)">💼 Projet</button>
        <button class="t-btn ps-studio-only" id="pvNewDocBtn">✨ Nouveau</button>
        <button class="t-btn" id="pvPrevBtn" title="Photo précédente">‹</button>
        <button class="t-btn" id="pvNextBtn" title="Photo suivante">›</button>
        <span style="width:1px;height:20px;background:var(--t-border)"></span>
        <button class="t-btn" id="pvZoomOut" title="Zoom -">🔍-</button>
        <span class="t-mono" id="pvZoomLabel" style="min-width:44px;text-align:center">Auto</span>
        <button class="t-btn" id="pvZoomIn" title="Zoom +">🔍+</button>
        <button class="t-btn" id="pvFitBtn">Ajuster</button>
        <button class="t-btn ps-studio-only" id="pvGridBtn" title="Grille Règle des tiers">⊞ Grille</button>
        <span style="width:1px;height:20px;background:var(--t-border)"></span>
        <button class="t-btn" id="pvRotL" title="Pivoter -90°">↺</button>
        <button class="t-btn" id="pvRotR" title="Pivoter +90°">↻</button>
        <button class="t-btn" id="pvFlipH" title="Miroir horizontal">⇄</button>
        <button class="t-btn" id="pvFlipV" title="Miroir vertical">⇅</button>
        <button class="t-btn" id="pvPerspBtn" title="Redresser une façade, un tableau, un document">▱ Perspective</button>
        <span style="width:1px;height:20px;background:var(--t-border)"></span>
        <button class="t-btn" id="pvUndoBtn" title="Annuler (Ctrl+Z)" disabled>↶</button>
        <button class="t-btn" id="pvRedoBtn" title="Rétablir (Ctrl+Y)" disabled>↷</button>
        <button class="t-btn" id="pvCompareBtn" title="Maintenir pour voir l’original">👁 Comparer</button>
        <div style="margin-left:auto;display:flex;gap:6px;align-items:center">
          <button class="t-btn t-btn-primary ps-viewer-only" id="pvEnterStudioBtn" style="font-weight:700">🎨 Retouche Pro</button>
          <button class="t-btn ps-studio-only" id="pvExitStudioBtn" title="Revenir à la visionneuse simple">👁 Visionneuse</button>
          <span class="t-mono t-muted" id="pvTitleLabel" style="max-width:170px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"></span>
          <button class="t-btn t-btn-primary" id="pvQuickSaveBtn">💾 Enregistrer</button>
        </div>
      </div>

      <!-- DYNAMIC TOOL OPTIONS BAR -->
      <div class="ps-optbar" id="psOptBar">
        <strong id="psToolName" style="color:var(--t-accent)">🖌️ Pinceau</strong>
        <span id="psToolHint" class="t-muted" style="font-size:0.74rem">Peignez sur le calque actif</span>
        <span style="width:1px;height:18px;background:var(--t-border)"></span>
        <div class="gimp-fg-bg" title="Couleur Premier Plan / Arrière-Plan">
          <input type="color" id="psColor" value="#ef4444" title="Premier plan (FG)" style="width:24px;height:22px;border:none;background:none;cursor:pointer" />
          <button class="t-btn" id="psSwapColorsBtn" title="Permuter FG/BG (X)" style="padding:1px 5px;font-size:0.72rem">⇄</button>
          <input type="color" id="psBgColor" value="#ffffff" title="Arrière-plan (BG)" style="width:24px;height:22px;border:none;background:none;cursor:pointer" />
        </div>
        <label style="display:flex;align-items:center;gap:4px">Taille <input type="range" id="psSize" min="2" max="140" value="24" style="width:66px" /> <span class="t-mono" id="psSizeVal">24</span></label>
        <label style="display:flex;align-items:center;gap:4px">Opacité <input type="range" id="psOpacity" min="5" max="100" value="100" style="width:56px" /> <span class="t-mono" id="psOpacityVal">100%</span></label>
        <label style="display:flex;align-items:center;gap:4px">Dureté <input type="range" id="psHardness" min="10" max="100" value="85" style="width:52px" /></label>
        <label style="display:flex;align-items:center;gap:4px">Tolérance <input type="range" id="psTol" min="4" max="110" value="32" style="width:52px" /></label>
        <select class="t-select" id="psGradMode" style="width:94px;padding:2px 5px;font-size:0.72rem;display:none">
          <option value="linear">Linéaire</option><option value="radial">Radial</option>
        </select>
        <label style="display:flex;align-items:center;gap:4px;cursor:pointer"><input type="checkbox" id="psShapeFill" /> Remplir</label>
        <button class="t-btn" id="psAutoCutoutTopBtn" style="padding:2px 8px;font-size:0.73rem" title="Détourer le fond automatiquement en 1 clic">✨ Détourage auto</button>
        <span id="psMaskModeBadge" class="t-badge t-badge-amber" style="display:none">🎭 Édition du masque</span>
        <span id="psSelActions" style="display:none;margin-left:auto;gap:4px;align-items:center">
          <span class="t-badge t-badge-blue">Sélection</span>
          <button class="t-btn" id="psSelGrowBtn" style="padding:2px 6px;font-size:0.71rem" title="Dilater +3px">+3px</button>
          <button class="t-btn" id="psSelInvBtn" style="padding:2px 6px;font-size:0.71rem">Inverser</button>
          <button class="t-btn" id="psSelFeatherBtn" style="padding:2px 6px;font-size:0.71rem">Adoucir 6px</button>
          <button class="t-btn" id="psSelDelBtn" style="padding:2px 6px;font-size:0.71rem">Supprimer</button>
          <button class="t-btn" id="psSelClearBtn" style="padding:2px 6px;font-size:0.71rem">✕</button>
        </span>
        <span id="pvCropBar" style="display:none;margin-left:auto">
          <select class="t-select" id="pvCropRatio" title="Proportions" style="padding:3px;font-size:0.74rem">${ratioOptions()}</select>
          <button class="t-btn t-btn-primary" id="pvApplyCropBtn" style="padding:3px 9px">✂️ Valider</button>
          <button class="t-btn" id="pvCancelCropBtn" style="padding:3px 9px">Annuler</button>
        </span>
      </div>

      <!-- MAIN WORKSPACE -->
      <div class="ps-body">
        <!-- LEFT PRO TOOL RAIL -->
        <aside class="ps-toolrail" id="psToolRail">
          <button class="ps-tbtn" data-tool="selRect" title="Sélection Rectangulaire (R)">▭</button>
          <button class="ps-tbtn" data-tool="selEllipse" title="Sélection Elliptique">◯</button>
          <button class="ps-tbtn" data-tool="lasso" title="Lasso libre (L)">〰</button>
          <button class="ps-tbtn" data-tool="polyLasso" title="Lasso polygonal (clics points, double-clic = fermer)">⬠</button>
          <button class="ps-tbtn" data-tool="wand" title="Baguette magique (W)">✨</button>
          <button class="ps-tbtn" data-tool="selColor" title="Sélection par couleur">🎯</button>
          <div class="ps-tool-sep"></div>
          <button class="ps-tbtn" data-tool="move" title="Déplacer calque (V)">✥</button>
          <button class="ps-tbtn active" data-tool="brush" title="Pinceau (B)">🖌️</button>
          <button class="ps-tbtn" data-tool="pencil" title="Crayon dur pixel (N)">✏️</button>
          <button class="ps-tbtn" data-tool="airbrush" title="Aérographe">💨</button>
          <button class="ps-tbtn" data-tool="eraser" title="Gomme (E)">🧽</button>
          <button class="ps-tbtn" data-tool="spotHeal" title="Correcteur localisé (J)">🧽✨</button>
          <button class="ps-tbtn" data-tool="clone" title="Tampon de clonage (S / Alt+Clic)">🧽</button>
          <button class="ps-tbtn" data-tool="liquify" title="Fluidité / Liquify (pousser les pixels)">🌊</button>
          <button class="ps-tbtn" data-tool="sponge" title="Éponge Saturation (Alt = N&B local)">🧽🎨</button>
          <button class="ps-tbtn" data-tool="smudge" title="Doigt / Étalement">👆</button>
          <button class="ps-tbtn" data-tool="dodge" title="Éclaircir (Dodge)">☀️</button>
          <button class="ps-tbtn" data-tool="burn" title="Assombrir (Burn)">🌑</button>
          <button class="ps-tbtn" data-tool="blur" title="Flou localisé">💧</button>
          <button class="ps-tbtn" data-tool="bucket" title="Pot de peinture (G)">🎨</button>
          <button class="ps-tbtn" data-tool="gradient" title="Dégradé FG → BG">🌈</button>
          <div class="ps-tool-sep"></div>
          <button class="ps-tbtn" data-tool="picker" title="Pipette (I)">💉</button>
          <button class="ps-tbtn" data-tool="text" title="Texte avec effets (T)">𝐓</button>
          <button class="ps-tbtn" data-tool="rect" title="Rectangle">▢</button>
          <button class="ps-tbtn" data-tool="circle" title="Cercle / Ellipse">◎</button>
          <button class="ps-tbtn" data-tool="arrow" title="Flèche">➜</button>
          <button class="ps-tbtn" data-tool="crop" title="Recadrer (C)">✂️</button>
        </aside>

        <!-- CENTER CANVAS STAGE -->
        <div class="pv-canvas-area ps-checker" id="pvCanvasArea" style="align-items:flex-start;justify-content:flex-start">
          <button class="pv-nav-arrow pv-nav-prev" id="pvArrowPrev" style="display:none">‹</button>
          <canvas id="pvCanvas" style="display:none;margin:auto;flex-shrink:0;box-shadow:0 16px 48px rgba(0,0,0,0.45);border-radius:3px"></canvas>
          <div id="pvEmpty" class="t-card" style="text-align:center;max-width:480px;margin:auto">
            <div style="font-size:2.6rem;margin-bottom:8px">🖼️</div>
            <h3>Visionneuse & Studio Photo Pro</h3>
            <p class="t-muted" style="margin:6px 0 14px">
              Ouvrez n’importe quelle photo pour la visionner rapidement sans calques, ou lancez le Studio Pro temps réel (calques, masques, courbes en direct, TSL, fluidité, correcteur, détourage auto).
            </p>
            <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap">
              <button class="t-btn t-btn-primary" id="pvEmptyOpenBtn">📂 Ouvrir une photo</button>
              <button class="t-btn" id="pvEmptyStudioBtn">🎨 Nouveau montage</button>
              <button class="t-btn" id="pvRecoverAutoBtn" style="display:none">♻️ Récupérer la session</button>
            </div>
          </div>
          <button class="pv-nav-arrow pv-nav-next" id="pvArrowNext" style="display:none">›</button>
        </div>

        <!-- RIGHT PANEL -->
        <aside class="pv-side">
          <!-- CLASSIC VIEWER SIDEBAR -->
          <div class="ps-viewer-only" id="pvViewerSidebar" style="display:flex;flex-direction:column;gap:10px">
            <div class="t-card" style="padding:10px;background:linear-gradient(135deg,rgba(37,99,235,0.12),rgba(99,102,241,0.08));border-color:rgba(37,99,235,0.35)">
              <strong style="font-size:0.84rem">🎨 Retouche professionnelle</strong>
              <p class="t-muted" style="font-size:0.74rem;margin:4px 0 8px">
                Calques, masques, réglages en direct, courbes, TSL par couleur, correcteur localisé, fluidité, filtres.
              </p>
              <button class="t-btn t-btn-primary" id="pvEnterStudioSideBtn" style="width:100%;font-weight:700">✨ Ouvrir Retouche Pro</button>
            </div>

            <strong style="font-size:0.84rem">⚡ Retouche rapide (sans calque)</strong>
            <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px">
              <button class="t-btn" data-pp="orig">Original</button><button class="t-btn" data-pp="auto">Auto ✨</button><button class="t-btn" data-pp="vivid">Éclatant</button>
              <button class="t-btn" data-pp="cinema">Cinéma</button><button class="t-btn" data-pp="bw">N & B</button><button class="t-btn" data-pp="sepia">Sépia</button>
              <button class="t-btn" data-pp="vintage">Vintage</button><button class="t-btn" data-pp="cool">Froid</button><button class="t-btn" data-pp="drama">Dramatique</button>
            </div>
            <label style="font-size:0.78rem">Luminosité <span class="t-mono" id="pvBriValV">100</span><input type="range" id="pvBriV" min="40" max="180" value="100" style="width:100%" /></label>
            <label style="font-size:0.78rem">Contraste <span class="t-mono" id="pvConValV">100</span><input type="range" id="pvConV" min="40" max="180" value="100" style="width:100%" /></label>
            <label style="font-size:0.78rem">Saturation <span class="t-mono" id="pvSatValV">100</span><input type="range" id="pvSatV" min="0" max="200" value="100" style="width:100%" /></label>
            <label style="font-size:0.78rem">Vignette <span class="t-mono" id="pvVigValV">0</span><input type="range" id="pvVigV" min="0" max="85" value="0" style="width:100%" /></label>
            <div style="display:flex;gap:6px">
              <button class="t-btn" id="pvViewerCropBtn" style="flex:1">✂️ Recadrer</button>
              <button class="t-btn" id="pvViewerResetBtn" style="flex:1">↺ Réinitialiser</button>
            </div>
            <span style="border-top:1px solid var(--t-border);margin:2px 0"></span>
            <strong style="font-size:0.82rem">💾 Format &amp; Compression</strong>
            <select class="t-select" id="pvViewerOutFmt" style="font-size:0.78rem">
              <option value="image/jpeg">JPEG (.jpg) — Compressé</option>
              <option value="image/webp">WebP (.webp) — Ultra léger</option>
              <option value="image/png">PNG (.png) — Sans perte</option>
              <option value="application/pdf">PDF (.pdf)</option>
            </select>
            <label style="font-size:0.76rem">Qualité JPG / WebP <span class="t-mono" id="pvViewerQualVal">90%</span>
              <input type="range" id="pvViewerQual" min="40" max="100" value="90" style="width:100%" />
            </label>
            <div style="display:flex;gap:6px">
              <button class="t-btn" id="pvSendExifBtn" style="flex:1">🔍 Infos EXIF</button>
              <button class="t-btn" id="pvSendIdBtn" style="flex:1">🆔 Photo ID</button>
            </div>
            <div style="display:flex;gap:6px">
              <button class="t-btn" id="pvExplorerBtn" style="flex:1">📂 Dossier</button>
              <button class="t-btn" id="pvTrashBtn" style="color:#ef4444">🗑️</button>
            </div>
            <div class="t-muted" id="pvMetaBox" style="font-size:0.76rem"></div>
          </div>

          <!-- NAVIGATOR PANEL (Photoshop/GIMP Zoom & Pan minimap) -->
          <div class="t-card ps-studio-only" id="psNavigatorBox" style="padding:7px;display:flex;flex-direction:column;gap:5px">
            <div style="display:flex;justify-content:space-between;align-items:center;font-size:0.75rem">
              <strong>🧭 Navigation</strong>
              <span class="t-mono" id="psNavPct">Auto</span>
            </div>
            <canvas id="psNavCanvas" width="290" height="96" style="width:100%;height:96px;border-radius:6px;border:1px solid var(--t-border);background:#0f172a;cursor:crosshair;display:block"></canvas>
            <div style="display:flex;align-items:center;gap:4px">
              <button class="t-btn" id="psNavOutBtn" style="padding:1px 6px;font-size:0.75rem">−</button>
              <input type="range" id="psNavZoomRange" min="15" max="500" value="100" style="flex:1" />
              <button class="t-btn" id="psNavInBtn" style="padding:1px 6px;font-size:0.75rem">+</button>
              <button class="t-btn" id="psNav100Btn" style="padding:1px 5px;font-size:0.68rem">100%</button>
              <button class="t-btn" id="psNavFitBtn" style="padding:1px 5px;font-size:0.68rem">Auto</button>
            </div>
          </div>

          <!-- STUDIO 5 TABS -->
          <div class="ps-tabs ps-studio-only">
            <button class="ps-tab active" data-ptab="gimp">🎛️ Studio</button>
            <button class="ps-tab" data-ptab="layers">📚 Calques</button>
            <button class="ps-tab" data-ptab="design">✨ Créer</button>
            <button class="ps-tab" data-ptab="adjust">🌈 Rapide</button>
            <button class="ps-tab" data-ptab="export">💾 Export</button>
          </div>

          <!-- TAB 1: STUDIO PRO — 100% EN DIRECT -->
          <div id="psPaneGimp" class="ps-studio-only" style="display:flex;flex-direction:column;gap:7px">
            <div style="display:flex;justify-content:space-between;align-items:center">
              <strong style="font-size:0.8rem">📊 Histogramme temps réel</strong>
              <button class="t-btn" id="psLiveResetAllBtn" style="padding:2px 7px;font-size:0.71rem" title="Annuler les curseurs en cours">↺ Réinit. réglage</button>
            </div>
            <canvas id="gimpHistCanvas" class="gimp-hist-canvas" width="290" height="70"></canvas>

            <details open class="t-card" style="padding:7px">
              <summary style="cursor:pointer;font-weight:700;font-size:0.79rem">☀️ Lumière &amp; couleur (En direct)</summary>
              <div style="display:flex;flex-direction:column;gap:4px;margin-top:6px;font-size:0.74rem">
                <label>Température <span class="t-mono" id="grTempVal">0</span><input type="range" id="grTemp" min="-60" max="60" value="0" style="width:100%" /></label>
                <label>Vibrance <span class="t-mono" id="grVibVal">0</span><input type="range" id="grVib" min="-60" max="80" value="0" style="width:100%" /></label>
                <label>Clarté <span class="t-mono" id="grClarVal">0</span><input type="range" id="grClar" min="-40" max="80" value="0" style="width:100%" /></label>
                <label>Ombres <span class="t-mono" id="grShdVal">0</span><input type="range" id="grShd" min="-60" max="80" value="0" style="width:100%" /></label>
                <label>Hautes lumières <span class="t-mono" id="grHglVal">0</span><input type="range" id="grHgl" min="-60" max="80" value="0" style="width:100%" /></label>
              </div>
            </details>

            <details class="t-card" style="padding:7px">
              <summary style="cursor:pointer;font-weight:700;font-size:0.79rem">🎨 Mélangeur TSL (En direct)</summary>
              <div style="display:flex;flex-direction:column;gap:4px;margin-top:6px;font-size:0.74rem">
                <select class="t-select" id="ghRange" style="padding:3px;font-size:0.74rem">
                  <option value="all">Toutes les couleurs</option><option value="red">Rouges</option><option value="yellow">Jaunes</option>
                  <option value="green">Verts</option><option value="cyan">Cyans</option><option value="blue">Bleus</option><option value="magenta">Magentas</option>
                </select>
                <label>Teinte <input type="range" id="ghH" min="-90" max="90" value="0" style="width:100%" /></label>
                <label>Saturation <input type="range" id="ghS" min="-100" max="100" value="0" style="width:100%" /></label>
                <label>Luminance <input type="range" id="ghL" min="-80" max="80" value="0" style="width:100%" /></label>
              </div>
            </details>

            <details class="t-card" style="padding:7px">
              <summary style="cursor:pointer;font-weight:700;font-size:0.79rem">📉 Niveaux (En direct)</summary>
              <div style="display:flex;flex-direction:column;gap:4px;margin-top:6px;font-size:0.74rem">
                <label>Point Noir <span class="t-mono" id="glBlkVal">0</span><input type="range" id="glBlk" min="0" max="180" value="0" style="width:100%" /></label>
                <label>Gamma <span class="t-mono" id="glGamVal">1.00</span><input type="range" id="glGam" min="0.3" max="2.8" step="0.05" value="1" style="width:100%" /></label>
                <label>Point Blanc <span class="t-mono" id="glWhtVal">255</span><input type="range" id="glWht" min="80" max="255" value="255" style="width:100%" /></label>
              </div>
            </details>

            <details open class="t-card" style="padding:7px">
              <summary style="cursor:pointer;font-weight:700;font-size:0.79rem">📈 Courbes (Glissez directement = En direct)</summary>
              <div style="display:flex;flex-direction:column;gap:4px;margin-top:6px;font-size:0.74rem">
                <canvas id="gimpCurveCanvas" class="gimp-curve-canvas" width="280" height="120"></canvas>
                <label>Ombres <input type="range" id="gcLow" min="0" max="255" value="64" style="width:100%" /></label>
                <label>Tons moyens <input type="range" id="gcMid" min="0" max="255" value="128" style="width:100%" /></label>
                <label>Hautes lumières <input type="range" id="gcHigh" min="0" max="255" value="192" style="width:100%" /></label>
                <div style="display:flex;gap:4px">
                  <select class="t-select" id="gcChan" style="flex:1;padding:3px;font-size:0.74rem">
                    <option value="rgb">RVB</option><option value="r">Rouge</option><option value="g">Vert</option><option value="b">Bleu</option>
                  </select>
                  <button class="t-btn" id="gcResetBtn">↺ Réinit.</button>
                </div>
              </div>
            </details>

            <details class="t-card" style="padding:7px">
              <summary style="cursor:pointer;font-weight:700;font-size:0.79rem">⚖️ Balance des couleurs (En direct)</summary>
              <div style="display:flex;flex-direction:column;gap:4px;margin-top:6px;font-size:0.74rem">
                <label>Cyan ↔ Rouge <input type="range" id="gbCR" min="-80" max="80" value="0" style="width:100%" /></label>
                <label>Magenta ↔ Vert <input type="range" id="gbMG" min="-80" max="80" value="0" style="width:100%" /></label>
                <label>Jaune ↔ Bleu <input type="range" id="gbYB" min="-80" max="80" value="0" style="width:100%" /></label>
                <select class="t-select" id="gbRange" style="padding:3px;font-size:0.74rem">
                  <option value="mid">Tons moyens</option><option value="shd">Ombres</option><option value="hgl">Hautes lumières</option>
                </select>
              </div>
            </details>

            <details class="t-card" style="padding:7px">
              <summary style="cursor:pointer;font-weight:700;font-size:0.79rem">⤢ Transformation libre / Redresser (En direct)</summary>
              <div style="display:flex;flex-direction:column;gap:4px;margin-top:6px;font-size:0.74rem">
                <label>Rotation calque (°) <span class="t-mono" id="gtRotVal">0°</span><input type="range" id="gtRot" min="-180" max="180" value="0" style="width:100%" /></label>
                <label>Échelle (%) <span class="t-mono" id="gtSclVal">100%</span><input type="range" id="gtScl" min="20" max="250" value="100" style="width:100%" /></label>
                <label>Inclinaison H <input type="range" id="gtSkew" min="-45" max="45" value="0" style="width:100%" /></label>
                <div style="display:flex;gap:4px">
                  <button class="t-btn" id="gtCenterBtn" style="flex:1;padding:3px 6px;font-size:0.72rem">⌖ Centrer</button>
                  <button class="t-btn" id="gtFitCanvasBtn" style="flex:1;padding:3px 6px;font-size:0.72rem">⛶ Ajuster toile</button>
                </div>
              </div>
            </details>

            <strong style="font-size:0.79rem">🧪 Filtres Studio &amp; Artistiques</strong>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px">
              <button class="t-btn" data-gflt="hdrlook" title="Effet sur une seule photo : pour une vraie fusion HDR, sélectionnez plusieurs photos dans la Bibliothèque" style="grid-column:span 2">🌄 Effet HDR (simulé)</button>
              <button class="t-btn" data-gflt="gblur">🌫️ Flou Gaussien</button>
              <button class="t-btn" data-gflt="motion">💨 Mouvement</button>
              <button class="t-btn" data-gflt="radial">🌀 Flou Radial</button>
              <button class="t-btn" data-gflt="sharpen">✨ Netteté</button>
              <button class="t-btn" data-gflt="highpass">🔍 Passe-Haut</button>
              <button class="t-btn" data-gflt="bloom">🌟 Bloom / Lueur</button>
              <button class="t-btn" data-gflt="oil">🎨 Peinture Huile</button>
              <button class="t-btn" data-gflt="halftone">🗞️ Trame BD</button>
              <button class="t-btn" data-gflt="chroma">🟣 Aberration RVB</button>
              <button class="t-btn" data-gflt="emboss">🗿 Relief</button>
              <button class="t-btn" data-gflt="edge">📐 Contours Sobel</button>
              <button class="t-btn" data-gflt="pixelate">👾 Pixelliser</button>
              <button class="t-btn" data-gflt="noise">🎞️ Grain / Bruit</button>
              <button class="t-btn" data-gflt="posterize">🎭 Postériser</button>
              <button class="t-btn" data-gflt="threshold">⬛ Seuil N&B</button>
              <button class="t-btn" data-gflt="desat">⚪ Désaturer</button>
              <button class="t-btn" data-gflt="invert">🔄 Inverser</button>
              <button class="t-btn" id="psAutoCutoutPaneBtn">✨ Détourage auto</button>
            </div>
          </div>

          <!-- TAB 2: LAYERS, MASKS & STYLES FX -->
          <div id="psPaneLayers" class="ps-studio-only" style="display:none;flex-direction:column;gap:7px">
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px">
              <button class="t-btn t-btn-primary" id="psAddLayerBtn">+ Calque</button>
              <button class="t-btn" id="psImportImgLayerBtn">🖼️ Importer img</button>
              <button class="t-btn" id="psDupLayerBtn">📑 Dupliquer</button>
              <button class="t-btn" id="psMergeDownBtn">⬇ Fusionner</button>
              <button class="t-btn" id="psAddMaskBtn">🎭 + Masque</button>
              <button class="t-btn" id="psApplyMaskBtn">✓ Appliquer masque</button>
              <button class="t-btn" id="psFlattenBtn" style="grid-column:span 2">🥞 Aplatir tout</button>
            </div>
            <div style="display:flex;flex-direction:column;gap:5px;padding:7px;border:1px solid var(--t-border);border-radius:9px;background:var(--t-surface-2);font-size:0.75rem">
              <div style="display:flex;align-items:center;gap:6px">
                <span style="min-width:40px">Mode</span>
                <select class="t-select" id="psLayerBlend" style="flex:1;padding:3px 6px;font-size:0.76rem"></select>
              </div>
              <label>Opacité <span class="t-mono" id="psLayerOpVal">100%</span>
                <input type="range" id="psLayerOp" min="0" max="100" value="100" style="width:100%" />
              </label>
              <div style="display:flex;gap:8px;flex-wrap:wrap">
                <label style="display:flex;gap:4px;align-items:center"><input type="checkbox" id="psLockAlpha" /> Verr. alpha</label>
                <label style="display:flex;gap:4px;align-items:center"><input type="checkbox" id="psEditMaskChk" /> Peindre masque</label>
              </div>
            </div>
            <details class="t-card" style="padding:7px">
              <summary style="cursor:pointer;font-weight:700;font-size:0.78rem">✨ Styles de calque (FX en direct)</summary>
              <div style="display:flex;flex-direction:column;gap:4px;margin-top:6px;font-size:0.74rem">
                <label style="display:flex;gap:5px;align-items:center"><input type="checkbox" id="fxShadow" /> Ombre portée <input type="color" id="fxShadowCol" value="#000000" style="margin-left:auto" /></label>
                <label style="display:flex;gap:5px;align-items:center"><input type="checkbox" id="fxStroke" /> Contour <input type="color" id="fxStrokeCol" value="#ffffff" style="margin-left:auto" /></label>
                <label style="display:flex;gap:5px;align-items:center"><input type="checkbox" id="fxGlow" /> Lueur externe <input type="color" id="fxGlowCol" value="#38bdf8" style="margin-left:auto" /></label>
              </div>
            </details>
            <div id="psLayersList" style="display:flex;flex-direction:column;gap:4px;max-height:240px;overflow-y:auto"></div>
          </div>

          <!-- TAB 3: CREATE & DESIGN -->
          <div id="psPaneDesign" class="ps-studio-only" style="display:none;flex-direction:column;gap:9px">
            <strong style="font-size:0.82rem">📄 Nouveau format Social / Affiche</strong>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:5px">
              <button class="t-btn" data-tpl="1400x1400">🎵 Pochette 1400</button>
              <button class="t-btn" data-tpl="1280x720">▶️ Miniature YT</button>
              <button class="t-btn" data-tpl="1080x1920">📱 Story / Reel</button>
              <button class="t-btn" data-tpl="1240x1754">📃 Affiche A4</button>
            </div>
            <strong style="font-size:0.82rem">🌈 Fonds dégradés</strong>
            <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:5px">
              <button class="t-btn" data-bggrad="#0f172a,#4f46e5,#06b6d4" style="height:26px;background:linear-gradient(135deg,#0f172a,#4f46e5,#06b6d4)"></button>
              <button class="t-btn" data-bggrad="#7c2d12,#ea580c,#facc15" style="height:26px;background:linear-gradient(135deg,#7c2d12,#ea580c,#facc15)"></button>
              <button class="t-btn" data-bggrad="#064e3b,#10b981,#a7f3d0" style="height:26px;background:linear-gradient(135deg,#064e3b,#10b981,#a7f3d0)"></button>
              <button class="t-btn" data-bggrad="#4c1d95,#ec4899,#f43f5e" style="height:26px;background:linear-gradient(135deg,#4c1d95,#ec4899,#f43f5e)"></button>
            </div>
            <strong style="font-size:0.82rem">𝐓 Titres & Effets 3D / Néon</strong>
            <select class="t-select" id="psTextStyle" style="font-size:0.8rem">
              <option value="gradient">Dégradé Métallique + Ombre</option>
              <option value="neon">Effet Néon Lumineux</option>
              <option value="3d">Effet 3D Extrudé</option>
              <option value="outline">Contour Épais (Style YouTube)</option>
              <option value="solid">Couleur Unie</option>
            </select>
            <label style="font-size:0.76rem">Taille texte <span class="t-mono" id="psTextSzVal">72px</span>
              <input type="range" id="psTextSz" min="22" max="180" value="72" style="width:100%" />
            </label>
            <button class="t-btn t-btn-primary" id="psQuickTextBtn">➕ Ajouter un texte au centre</button>
            <button class="t-btn" id="psEditTextBtn">✏️ Modifier le texte du calque</button>
            <strong style="font-size:0.82rem">✨ Badges & Autocollants</strong>
            <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:4px">
              <button class="t-btn" data-sticker="🔥">🔥</button><button class="t-btn" data-sticker="⭐">⭐</button>
              <button class="t-btn" data-sticker="🚀">🚀</button><button class="t-btn" data-sticker="👑">👑</button>
              <button class="t-btn" data-sticker="✅">✅</button><button class="t-btn" data-sticker="🎵">🎵</button>
              <button class="t-btn" data-sticker="NOUVEAU" style="grid-column:span 2;font-size:0.72rem;font-weight:800">🏷️ NOUVEAU</button>
            </div>
          </div>

          <!-- TAB 4: QUICK GLOBAL ADJUSTMENTS -->
          <div id="psPaneAdjust" class="ps-studio-only" style="display:none;flex-direction:column;gap:8px">
            <strong style="font-size:0.82rem">⚡ Préréglages globaux</strong>
            <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px">
              <button class="t-btn" data-pp="orig">Original</button><button class="t-btn" data-pp="auto">Auto ✨</button><button class="t-btn" data-pp="vivid">Éclatant</button>
              <button class="t-btn" data-pp="cinema">Cinéma</button><button class="t-btn" data-pp="bw">N & B</button><button class="t-btn" data-pp="sepia">Sépia</button>
              <button class="t-btn" data-pp="vintage">Vintage</button><button class="t-btn" data-pp="cool">Froid</button><button class="t-btn" data-pp="drama">Dramatique</button>
            </div>
            <label style="font-size:0.78rem">Luminosité <span class="t-mono" id="pvBriVal">100</span><input type="range" id="pvBri" min="40" max="180" value="100" style="width:100%" /></label>
            <label style="font-size:0.78rem">Contraste <span class="t-mono" id="pvConVal">100</span><input type="range" id="pvCon" min="40" max="180" value="100" style="width:100%" /></label>
            <label style="font-size:0.78rem">Saturation <span class="t-mono" id="pvSatVal">100</span><input type="range" id="pvSat" min="0" max="200" value="100" style="width:100%" /></label>
            <label style="font-size:0.78rem">Sépia <span class="t-mono" id="pvSepVal">0</span><input type="range" id="pvSep" min="0" max="100" value="0" style="width:100%" /></label>
            <label style="font-size:0.78rem">Teinte <span class="t-mono" id="pvHueVal">0</span>°<input type="range" id="pvHue" min="-180" max="180" value="0" style="width:100%" /></label>
            <label style="font-size:0.78rem">Vignette <span class="t-mono" id="pvVigVal">0</span><input type="range" id="pvVig" min="0" max="85" value="0" style="width:100%" /></label>
            <label style="font-size:0.78rem">Flou global <span class="t-mono" id="pvBlurVal">0</span>px<input type="range" id="pvBlur" min="0" max="14" value="0" style="width:100%" /></label>
            <label style="font-size:0.78rem;display:flex;align-items:center;gap:6px"><input type="checkbox" id="pvInv" /> Inverser les couleurs</label>
            <button class="t-btn" id="pvResetAdjBtn">↺ Réinitialiser</button>
          </div>

          <!-- TAB 5: EXPORT -->
          <div id="psPaneExport" class="ps-studio-only" style="display:none;flex-direction:column;gap:8px">
            <strong style="font-size:0.82rem">💾 Exporter l’image finale</strong>
            <select class="t-select" id="pvOutFmt">
              <option value="image/png">PNG (Qualité & transparence)</option>
              <option value="image/jpeg">JPEG (Photo légère)</option>
              <option value="image/webp">WebP (Web haute qualité)</option>
              <option value="application/pdf">PDF (Document imprimable)</option>
            </select>
            <label style="font-size:0.75rem">Qualité JPG/WebP <span class="t-mono" id="pvOutQualVal">92%</span>
              <input type="range" id="pvOutQual" min="40" max="100" value="92" style="width:100%" />
            </label>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px">
              <label style="font-size:0.74rem">Largeur<input class="t-input" id="pvOutW" type="number" min="16" max="8000" /></label>
              <label style="font-size:0.74rem">Hauteur<input class="t-input" id="pvOutH" type="number" min="16" max="8000" /></label>
            </div>
            <label style="font-size:0.74rem;display:flex;gap:5px;align-items:center"><input type="checkbox" id="pvOutLock" checked /> Garder les proportions</label>
            <div id="pvOutEstSize" class="t-muted" style="font-size:0.73rem"></div>
            <label style="font-size:0.74rem">Page du PDF<select class="t-select" id="pvPdfPage" style="width:100%"><option value="a4">A4, image ajustée</option><option value="real">Taille de l’image à 300 DPI</option></select></label>
            <label style="font-size:0.74rem;display:flex;gap:5px;align-items:center"><input type="checkbox" id="pvKeepExif" /> Garder les infos de la photo (date, appareil…)</label>
            <label style="font-size:0.74rem;display:flex;gap:5px;align-items:center"><input type="checkbox" id="pvKeepGps" disabled /> Garder aussi la position GPS</label>
            <button class="t-btn" id="pvPrintBtn">🖨️ Imprimer…</button>
            <button class="t-btn t-btn-primary" id="pvSaveAsBtn">💾 Enregistrer sous…</button>
            <button class="t-btn" id="pvSaveProjBtn2">💼 Sauvegarder projet (.toolityy-img)</button>
          </div>
        </aside>
      </div>

      <!-- BOTTOM FILMSTRIP -->
      <div class="pv-strip" id="pvStrip" style="display:none"></div>
    </div>
  `;

  const $ = <T extends HTMLElement>(s: string) => root.querySelector(s) as T;
  const shell = $('#pvShell');
  const canvas = $<HTMLCanvasElement>('#pvCanvas');
  const ctx = canvas.getContext('2d')!;
  const blendSel = $<HTMLSelectElement>('#psLayerBlend');
  blendSel.innerHTML = BLEND_MODES.map((m) => `<option value="${m.val}">${m.label}</option>`).join('');

  (async () => {
    try {
      await refreshRecoverButtons();
    } catch { /* ignore */ }
  })();

  async function refreshRecoverButtons() { showRecoverButtons((await listDrafts()).some((d) => d.id !== docId || !docW)); }

  function showRecoverButtons(on: boolean) {
    $('#pvRecoverAutoBtn').style.display = on ? 'inline-flex' : 'none';
    $('#lrTopRecoverBtn').style.display = on ? 'inline-flex' : 'none';
  }

  /** Asks before dropping unsaved edits. */
  async function confirmDiscard(): Promise<boolean> {
    if (liveRaf) commitLiveSession();
    if (!dirty) return true;
    const seq = openSeq, rev = docRev;
    // In the desktop app this dialog is asynchronous.
    const ok = await confirm(`Les modifications de « ${currentName} » ne sont pas enregistrées. Les abandonner ?`);
    // The answer is only valid for the document it was asked about.
    return ok && seq === openSeq && rev === docRev;
  }

  /** Common reset when another document takes the place of the current one. */
  function resetDocState() {
    undoStack = []; redoStack = [];
    updateHistoryUi();
    selectionMask = null; cropRect = null; lassoPoints = []; polyPoints = [];
    previewSelRect = null; previewShape = null; previewGrad = null; cloneSrc = null;
    isDown = false; paintBase = null; strokeBuf = null; gestureOpen = false; dirty = false;
    docId = newDraftId(); projectPath = null;
    updateSelectionUi();
    void refreshRecoverButtons().catch(() => {});
  }

  function syncOutputSize() {
    $<HTMLInputElement>('#pvOutW').value = String(docW);
    $<HTMLInputElement>('#pvOutH').value = String(docH);
    updateExportEstimate();
  }

  function setDefaultOutputFormat() {
    const mime = /\.(jpe?g)$/i.test(currentName) ? 'image/jpeg' : /\.webp$/i.test(currentName) ? 'image/webp' : 'image/png';
    $<HTMLSelectElement>('#pvOutFmt').value = mime;
    $<HTMLSelectElement>('#pvViewerOutFmt').value = mime;
  }

  let lrCtrl: LightroomWorkspaceController | null = null;

  function setViewMode(mode: ViewMode) {
    if (mode !== 'studio') commitLiveSession();
    viewMode = mode;
    shell.classList.toggle('is-library', mode === 'library');
    shell.classList.toggle('is-develop', mode === 'develop');
    shell.classList.toggle('is-batch', mode === 'batch');
    shell.classList.toggle('is-viewer', mode === 'viewer');
    shell.classList.toggle('is-studio', mode === 'studio');
    shell.classList.toggle('is-lr-active', mode === 'library' || mode === 'develop' || mode === 'batch');
    root.querySelectorAll<HTMLButtonElement>('.lr-mode-tab[data-vmode]').forEach((b) => {
      b.classList.toggle('active', b.dataset.vmode === mode);
    });
    if (mode === 'library' || mode === 'develop' || mode === 'batch') {
      lrCtrl?.setTab(mode);
      return;
    }
    if (mode === 'viewer') {
      selectionMask = null; cropRect = null; $('#pvCropBar').style.display = 'none'; updateSelectionUi();
    } else {
      updateHistogramUI(); drawCurvePreview();
    }
    renderComposite();
  }

  lrCtrl = mountLightroomWorkspace($('#lrHost'), {
    showToast,
    downloadBlob,
    onTitleChange: (title) => {
      $('#lrHeaderStatusTitle').textContent = title;
    },
    onSendToStudio: async (bakedCanvas, name, origPath) => {
      if (!(await confirmDiscard())) return;
      openSeq++;
      commitLiveSession();
      resetDocState();
      currentPath = origPath;
      currentName = name;
      siblings = [];
      sibIndex = -1;
      renderStrip();
      docW = bakedCanvas.width;
      docH = bakedCanvas.height;
      const bg = makeLayerCanvas(docW, docH);
      bg.getContext('2d')!.drawImage(bakedCanvas, 0, 0);
      baseOriginalCanvas = makeLayerCanvas(docW, docH);
      baseOriginalCanvas.getContext('2d')!.drawImage(bakedCanvas, 0, 0);
      layerSeq = 1;
      layers = [
        {
          id: 'l_bg',
          name: 'Développement Photo',
          canvas: bg,
          maskEnabled: true,
          editingMask: false,
          lockAlpha: false,
          locked: false,
          styles: defaultLayerStyle(),
          x: 0,
          y: 0,
          visible: true,
          opacity: 100,
          blend: 'source-over',
        },
      ];
      activeLayerId = 'l_bg';
      $('#pvEmpty').style.display = 'none';
      canvas.style.display = 'block';
      $('#pvTitleLabel').textContent = name;
      $('#lrHeaderStatusTitle').textContent = name;
      setDefaultOutputFormat();
      syncOutputSize();
      fitMode = true;
      resetGlobalAdj();
      renderLayersPanel();
      setViewMode('studio');
    },
    onSendToViewer: async (path, name, dataUrl) => {
      if ((path.startsWith('demo://') || path.startsWith('mem://')) && dataUrl) {
        const b64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
        try {
          if (await openDocument({ path, name, size: Math.round((b64.length * 3) / 4), base64: b64 }, false)) setViewMode('viewer');
        } catch (e: any) { showToast('Erreur photo : ' + (e?.message || e)); }
      } else {
        await hostLoadIntoViewer(path, name);
      }
    },
  });

  root.querySelectorAll<HTMLButtonElement>('.lr-mode-tab[data-vmode]').forEach((b) => {
    b.addEventListener('click', () => {
      const target = (b.dataset.vmode || 'library') as ViewMode;
      if ((target === 'viewer' || target === 'studio') && !docW) {
        const focus = lrCtrl?.getFocusedItem();
        if (focus) {
          if (target === 'studio') {
            hostSendFocusedToStudioOrLoad(focus.path, focus.name);
            return;
          } else {
            hostLoadIntoViewer(focus.path, focus.name);
            return;
          }
        }
      }
      setViewMode(target);
    });
  });

  async function hostLoadIntoViewer(path: string, name: string) {
    if (path.startsWith('demo://') || path.startsWith('mem://')) {
      const btn = root.querySelector<HTMLButtonElement>('#lrDevToViewerBtn');
      if (btn) btn.click();
      return;
    }
    // A layered project opens in the studio by itself.
    if ((await loadPath(path, true)) && !/\.toolityy-img$/i.test(name)) setViewMode('viewer');
  }

  async function hostSendFocusedToStudioOrLoad(_path: string, _name: string) {
    const btn = root.querySelector<HTMLButtonElement>('#lrDevToStudioBtn');
    if (btn) btn.click();
    else setViewMode('studio');
  }

  $('#lrTopOpenFileBtn').addEventListener('click', () => pickPhoto());

  function getActiveLayer(): Layer | null {
    return layers.find((l) => l.id === activeLayerId) || layers[layers.length - 1] || null;
  }

  const canvasRefs = new WeakMap<HTMLCanvasElement, CanvasRef>();
  function refOf(c: HTMLCanvasElement): CanvasRef {
    let ref = canvasRefs.get(c);
    if (!ref) { ref = { canvas: c, blob: null }; canvasRefs.set(c, ref); }
    return ref;
  }

  function currentAdj(): GlobalAdj {
    return { brightness, contrast, saturate, sepia, grayscale, hue, invert, vignette, blurPx };
  }

  function setAdj(a: GlobalAdj) {
    brightness = a.brightness; contrast = a.contrast; saturate = a.saturate; sepia = a.sepia; grayscale = a.grayscale;
    hue = a.hue; invert = a.invert; vignette = a.vignette; blurPx = a.blurPx;
  }

  function snapshotLayers(): HistorySnap {
    return {
      docW, docH, activeLayerId, adj: currentAdj(), baseOriginal: baseOriginalCanvas,
      layers: layers.map((l) => ({
        layer: { ...l, styles: { ...l.styles } },
        pixels: refOf(l.canvas),
        mask: l.maskCanvas ? refOf(l.maskCanvas) : undefined
      })).map((s) => {
        // Only the refs hold the pixels, so that old ones can be compressed.
        s.layer.canvas = compositeBuf; s.layer.maskCanvas = undefined;
        return s;
      })
    };
  }

  function updateHistoryUi() {
    $<HTMLButtonElement>('#pvUndoBtn').disabled = undoStack.length === 0;
    $<HTMLButtonElement>('#pvRedoBtn').disabled = redoStack.length === 0;
  }

  /**
   * Records the current state. The history keeps the canvases themselves, so they must not be drawn
   * on afterwards: `willPaint` gives the active layer a fresh copy to draw on.
   */
  function pushUndo(willPaint = true) {
    // A live adjustment keeps rewriting its canvas: close it before the history takes that canvas.
    commitLiveSession();
    if (!layers.length) return;
    undoStack.push(snapshotLayers());
    if (undoStack.length > 25) undoStack.shift();
    redoStack = [];
    gestureOpen = false;
    const l = willPaint ? getActiveLayer() : null;
    if (l) {
      l.canvas = cloneCanvas(l.canvas);
      if (l.maskCanvas) l.maskCanvas = cloneCanvas(l.maskCanvas);
      if (l.text && !(l.editingMask && l.maskCanvas)) {
        l.text = undefined;
        showToast('Ce calque de texte devient une image. Annulez (Ctrl+Z) pour pouvoir encore changer le texte.');
      }
    }
    updateHistoryUi();
    dirty = true; docRev++;
    scheduleAutosave();
    void packHistory();
  }

  let gestureOpen = false;
  /** One undo step for a whole slider drag. */
  function beginGesture() {
    if (gestureOpen) return;
    pushUndo(false);
    gestureOpen = true;
  }
  function endGesture() {
    gestureOpen = false;
    if (dirty) scheduleAutosave();
  }

  let packing = false;
  /** Compresses the pixels of the older steps in the background to limit memory use. */
  async function packHistory() {
    if (packing) return;
    packing = true;
    const refsOf = (snaps: HistorySnap[]) => snaps.flatMap((s) => s.layers.flatMap((l) => (l.mask ? [l.pixels, l.mask] : [l.pixels])));
    const isPinned = (c: HTMLCanvasElement) =>
      layers.some((l) => l.canvas === c || l.maskCanvas === c) ||
      refsOf([...undoStack.slice(-2), ...redoStack.slice(-2)]).some((r) => r.canvas === c);
    try {
      for (;;) {
        const ref = refsOf([...undoStack.slice(0, -2), ...redoStack.slice(0, -2)]).find((r) => r.canvas && !r.packFailed && !isPinned(r.canvas));
        if (!ref) break;
        if (!ref.blob) {
          const c = ref.canvas!;
          ref.blob = await new Promise<Blob | null>((res) => c.toBlob(res, 'image/png'));
          if (!ref.blob) { ref.packFailed = true; continue; }
          if (isPinned(c)) continue;
        }
        ref.canvas = null;
      }
    } finally {
      packing = false;
    }
  }

  async function unpackRef(ref: CanvasRef): Promise<HTMLCanvasElement> {
    if (ref.canvas) return ref.canvas;
    const url = URL.createObjectURL(ref.blob!);
    try {
      const c = await loadImgFromUrl(url, 1, 1);
      ref.canvas = c;
      canvasRefs.set(c, ref);
      return c;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  // LIVE ADJUSTMENT ENGINE — zero "Appliquer" button needed!
  function ensureLiveSession(layer: Layer) {
    if (liveSession && liveSession.layerId === layer.id) return;
    pushUndo();
    const lctx = layer.canvas.getContext('2d')!;
    const baseData = lctx.getImageData(0, 0, layer.canvas.width, layer.canvas.height);
    const bc = makeLayerCanvas(layer.canvas.width, layer.canvas.height);
    bc.getContext('2d')!.drawImage(layer.canvas, 0, 0);
    liveSession = { layerId: layer.id, baseData, baseCanvas: bc };
  }

  function resetStudioLiveControlsUi() {
    ['#grTemp', '#grVib', '#grClar', '#grShd', '#grHgl', '#ghH', '#ghS', '#ghL', '#gbCR', '#gbMG', '#gbYB', '#gtRot', '#gtSkew'].forEach((id) => {
      const el = root.querySelector<HTMLInputElement>(id); if (el) el.value = '0';
    });
    const setV = (id: string, txt: string) => { const e = root.querySelector<HTMLElement>(id); if (e) e.textContent = txt; };
    setV('#grTempVal', '0'); setV('#grVibVal', '0'); setV('#grClarVal', '0'); setV('#grShdVal', '0'); setV('#grHglVal', '0');
    setV('#gtRotVal', '0°'); setV('#gtSclVal', '100%');
    $<HTMLInputElement>('#glBlk').value = '0'; $('#glBlkVal').textContent = '0';
    $<HTMLInputElement>('#glGam').value = '1'; $('#glGamVal').textContent = '1.00';
    $<HTMLInputElement>('#glWht').value = '255'; $('#glWhtVal').textContent = '255';
    $<HTMLInputElement>('#gtScl').value = '100';
    curveLowY = 64; curveMidY = 128; curveHighY = 192;
    $<HTMLInputElement>('#gcLow').value = '64'; $<HTMLInputElement>('#gcMid').value = '128'; $<HTMLInputElement>('#gcHigh').value = '192';
    drawCurvePreview();
  }

  function commitLiveSession() {
    // A slider moved just before another action: apply its last value first.
    if (liveRaf) { cancelAnimationFrame(liveRaf); liveRaf = 0; runLiveStudioPipeline(); }
    if (!liveSession) return;
    liveSession = null;
    resetStudioLiveControlsUi();
  }

  function liveControlsAreNeutral(): boolean {
    const neutral: [string, number][] = [
      ['#glBlk', 0], ['#glGam', 1], ['#glWht', 255], ['#gcLow', 64], ['#gcMid', 128], ['#gcHigh', 192], ['#gtScl', 100],
      ...['#grTemp', '#grVib', '#grClar', '#grShd', '#grHgl', '#ghH', '#ghS', '#ghL', '#gbCR', '#gbMG', '#gbYB', '#gtRot', '#gtSkew'].map((id): [string, number] => [id, 0])
    ];
    return neutral.every(([id, v]) => Number($<HTMLInputElement>(id).value) === v);
  }

  function runLiveStudioPipeline() {
    const layer = getActiveLayer();
    if (!layer) return;
    if (!liveSession && liveControlsAreNeutral()) return;
    ensureLiveSession(layer);
    if (!liveSession) return;
    const selection = layerSelection(layer);

    const w = layer.canvas.width, h = layer.canvas.height;
    let buf: Uint8ClampedArray = new Uint8ClampedArray(liveSession.baseData.data);

    // 1. Levels
    const blk = Number($<HTMLInputElement>('#glBlk').value);
    const gam = Number($<HTMLInputElement>('#glGam').value);
    const wht = Number($<HTMLInputElement>('#glWht').value);
    if (blk !== 0 || Math.abs(gam - 1) > 0.01 || wht !== 255) {
      buf = new Uint8ClampedArray(applyLevels(buf, blk, gam, wht, 0, 255, selection));
    }

    // 2. Curves
    if (curveLowY !== 64 || curveMidY !== 128 || curveHighY !== 192) {
      const ch = $<HTMLSelectElement>('#gcChan').value as 'rgb' | 'r' | 'g' | 'b';
      buf = new Uint8ClampedArray(applyCurves(buf, [{ x: 0, y: 0 }, { x: 64, y: curveLowY }, { x: 128, y: curveMidY }, { x: 192, y: curveHighY }, { x: 255, y: 255 }], ch, selection));
    }

    // 3. RAW Temp / Vibrance / Clarity / Shadows / Highlights
    const temp = Number($<HTMLInputElement>('#grTemp').value), vib = Number($<HTMLInputElement>('#grVib').value), clar = Number($<HTMLInputElement>('#grClar').value);
    const shd = Number($<HTMLInputElement>('#grShd').value), hgl = Number($<HTMLInputElement>('#grHgl').value);
    if (temp !== 0 || vib !== 0 || clar !== 0) {
      buf = new Uint8ClampedArray(applyTemperatureAndClarity(buf, w, h, temp, vib, clar, selection));
    }
    if (shd !== 0 || hgl !== 0) {
      buf = new Uint8ClampedArray(applyShadowsHighlights(buf, shd, hgl, selection));
    }

    // 4. HSL by Hue Range
    const rg = $<HTMLSelectElement>('#ghRange').value as HueRangeKey;
    const hh = Number($<HTMLInputElement>('#ghH').value), ss = Number($<HTMLInputElement>('#ghS').value), ll = Number($<HTMLInputElement>('#ghL').value);
    if (hh !== 0 || ss !== 0 || ll !== 0) {
      buf = new Uint8ClampedArray(applyHslByHueRange(buf, hh, ss, ll, rg, selection));
    }

    // 5. Color Balance
    const cr = Number($<HTMLInputElement>('#gbCR').value), mg = Number($<HTMLInputElement>('#gbMG').value), yb = Number($<HTMLInputElement>('#gbYB').value), brg = $<HTMLSelectElement>('#gbRange').value;
    if (cr !== 0 || mg !== 0 || yb !== 0) {
      buf = new Uint8ClampedArray(applyColorBalance(buf, brg === 'shd' ? [cr, mg, yb] : [0, 0, 0], brg === 'mid' ? [cr, mg, yb] : [0, 0, 0], brg === 'hgl' ? [cr, mg, yb] : [0, 0, 0], selection));
    }

    const lctx = layer.canvas.getContext('2d')!;
    lctx.putImageData(new ImageData(new Uint8ClampedArray(buf), w, h), 0, 0);

    // 6. Layer Rotation / Scale / Skew
    const deg = Number($<HTMLInputElement>('#gtRot').value), scl = Number($<HTMLInputElement>('#gtScl').value) / 100, skew = Number($<HTMLInputElement>('#gtSkew').value);
    if (deg !== 0 || Math.abs(scl - 1) > 0.01 || skew !== 0) {
      const tmp = makeLayerCanvas(w, h); tmp.getContext('2d')!.drawImage(layer.canvas, 0, 0);
      lctx.clearRect(0, 0, w, h); lctx.save();
      lctx.translate(w / 2, h / 2);
      if (deg) lctx.rotate((deg * Math.PI) / 180);
      if (skew) lctx.transform(1, 0, Math.tan((skew * Math.PI) / 180), 1, 0, 0);
      lctx.scale(scl, scl);
      lctx.drawImage(tmp, -w / 2, -h / 2); lctx.restore();
    }

    renderComposite();
    updateHistogramUI();
    scheduleAutosave();
  }

  function scheduleLiveUpdate() {
    cancelAnimationFrame(liveRaf);
    liveRaf = requestAnimationFrame(() => { liveRaf = 0; runLiveStudioPipeline(); });
  }

  let autosaveTimer: any = null;
  let autosaveErrorShown = false;
  function scheduleAutosave() {
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(async () => {
      if (!docW || !layers.length || !dirty) return;
      const id = docId, path = projectPath;
      try {
        const proj = await exportProjectObject();
        // Saved for good while the copy was being prepared.
        if (id === docId && !dirty) return;
        await saveDraft({ id, name: proj.name, savedAt: proj.savedAt, width: proj.width, height: proj.height, projectPath: path }, serializeImgProject(proj));
      } catch (e: any) {
        if (!isTauriRuntime() || autosaveErrorShown) return;
        autosaveErrorShown = true;
        showToast('Sauvegarde automatique du montage impossible : enregistrez le projet. ' + (e?.message || e));
      }
    }, 3500);
  }

  async function exportProjectObject(): Promise<ToolityyImgProject> {
    const proj: ToolityyImgProject = {
      format: 'toolityy-img', version: 1, id: 'img_' + Date.now(), name: currentName, width: docW, height: docH,
      savedAt: new Date().toISOString(), activeLayerId,
      globalAdjustments: currentAdj(),
      layers: layers.map((l) => ({
        id: l.id, name: l.name, x: l.x, y: l.y, visible: l.visible, opacity: l.opacity, blend: l.blend,
        locked: l.locked, lockAlpha: l.lockAlpha,
        dataUrl: '', maskEnabled: l.maskEnabled, styles: { ...l.styles }, ...(l.text ? { text: l.text } : {})
      }))
    };
    // All encodings start now, on the same state; the window stays responsive meanwhile.
    await Promise.all(layers.flatMap((l, i) => [
      canvasToDataUrl(l.canvas).then((u) => { proj.layers[i].dataUrl = u; }),
      ...(l.maskCanvas ? [canvasToDataUrl(l.maskCanvas).then((u) => { proj.layers[i].maskDataUrl = u; })] : [])
    ]));
    return proj;
  }

  /** The canvas takes the size of the picture; `w` x `h` is only used for an empty layer. */
  async function loadImgFromUrl(url: string, w: number, h: number): Promise<HTMLCanvasElement> {
    if (!url) return makeLayerCanvas(w, h);
    const im = new Image();
    await new Promise<void>((res, rej) => { im.onload = () => res(); im.onerror = () => rej(new Error('Un calque du projet est illisible.')); im.src = url; });
    const c = makeLayerCanvas(im.naturalWidth, im.naturalHeight);
    c.getContext('2d')!.drawImage(im, 0, 0); return c;
  }

  /** Replaces the document only once the whole project has been read. */
  async function loadProjectJson(rawJson: string, path: string | null) {
    const seq = ++openSeq;
    const proj = parseImgProject(rawJson), rawLayers = JSON.parse(rawJson).layers as any[];
    if (!proj.layers.length) throw new Error('Ce projet ne contient aucun calque.');
    const loaded: Layer[] = [];
    const ids = new Set<string>();
    for (const [i, l] of proj.layers.entries()) {
      const c = await loadImgFromUrl(l.dataUrl, proj.width, proj.height);
      const maskCanvas = l.maskDataUrl ? await loadImgFromUrl(l.maskDataUrl, proj.width, proj.height) : undefined;
      // Older projects can hold two layers with the same id.
      let id = l.id;
      while (ids.has(id)) id += '_b';
      ids.add(id);
      loaded.push({
        id, name: l.name, canvas: c, maskCanvas, maskEnabled: l.maskEnabled !== false, editingMask: false,
        lockAlpha: Boolean(l.lockAlpha), locked: Boolean(l.locked), styles: l.styles ? { ...defaultLayerStyle(), ...l.styles } : defaultLayerStyle(),
        x: l.x, y: l.y, visible: l.visible, opacity: l.opacity, blend: l.blend, text: readTextProps(rawLayers[i]?.text)
      });
    }
    if (seq !== openSeq) return false;
    commitLiveSession();
    resetDocState();
    docW = proj.width; docH = proj.height; currentName = proj.name; activeLayerId = proj.activeLayerId;
    // Forget the previous photo: "Corbeille" and the arrows would act on it.
    currentPath = path; projectPath = path; siblings = []; sibIndex = -1; renderStrip();
    layers = loaded;
    // Next id after the highest one in use, so that a new layer never shares an id.
    layerSeq = Math.max(layers.length, ...layers.map((l) => Number(/(\d{1,9})$/.exec(l.id)?.[1] || 0)));
    setAdj(proj.globalAdjustments);
    baseOriginalCanvas = makeLayerCanvas(docW, docH); if (layers[0]) baseOriginalCanvas.getContext('2d')!.drawImage(layers[0].canvas, 0, 0);
    $('#pvEmpty').style.display = 'none'; canvas.style.display = 'block';
    $('#pvTitleLabel').textContent = currentName; $('#pvMetaBox').innerHTML = `<strong>${esc(currentName)}</strong><br>${docW} × ${docH} px`;
    syncOutputSize();
    syncSliders(); renderLayersPanel(); setViewMode('studio');
    return true;
  }

  async function restoreSnap(snap: HistorySnap) {
    const restored: Layer[] = [];
    for (const s of snap.layers) {
      restored.push({
        ...s.layer, styles: { ...s.layer.styles },
        canvas: await unpackRef(s.pixels), maskCanvas: s.mask ? await unpackRef(s.mask) : undefined
      });
    }
    cancelAnimationFrame(liveRaf); liveRaf = 0;
    liveSession = null; resetStudioLiveControlsUi();
    if (snap.docW !== docW || snap.docH !== docH) { selectionMask = null; cropRect = null; cloneSrc = null; updateSelectionUi(); }
    docW = snap.docW; docH = snap.docH; activeLayerId = snap.activeLayerId;
    setAdj(snap.adj); baseOriginalCanvas = snap.baseOriginal;
    gestureOpen = false; dirty = true; docRev++;
    layers = restored; syncOutputSize(); syncSliders();
    renderLayersPanel(); renderComposite(); updateHistogramUI();
    scheduleAutosave();
  }

  // One step at a time: a fast double Ctrl+Z must not read a half restored document.
  let historyQueue: Promise<void> = Promise.resolve();
  function moveInHistory(back: boolean): Promise<void> {
    historyQueue = historyQueue.then(async () => {
      const from = back ? undoStack : redoStack;
      const snap = from[from.length - 1];
      if (!snap || isDown) return;
      const current = snapshotLayers();
      try {
        await restoreSnap(snap);
      } catch (e: any) {
        showToast('Impossible de restaurer cette étape : ' + (e?.message || e));
        return;
      }
      from.pop();
      (back ? redoStack : undoStack).push(current);
      updateHistoryUi();
      void packHistory();
    });
    return historyQueue;
  }
  const doUndo = () => moveInHistory(true);
  const doRedo = () => moveInHistory(false);

  /** The selection is stored in document coordinates; this is the same one in the layer's own pixels. */
  function layerSelection(layer: Layer): SelectionMask | null {
    return selectionMask ? shiftSelection(selectionMask, layer.x, layer.y, layer.canvas.width, layer.canvas.height) : null;
  }

  /** An empty selection would silently block every tool: drop it and say so. */
  function setSelection(mask: SelectionMask | null, okMsg = '') {
    const empty = mask !== null && !boundsOf(mask);
    selectionMask = empty ? null : mask;
    updateSelectionUi();
    if (empty) showToast('Rien à sélectionner ici.');
    else if (okMsg) showToast(okMsg);
  }

  function boundsOf(mask: SelectionMask) {
    if (!selectionBounds.has(mask)) selectionBounds.set(mask, getSelectionBounds(mask));
    return selectionBounds.get(mask)!;
  }

  function updateSelectionUi() { $('#psSelActions').style.display = selectionMask ? 'inline-flex' : 'none'; }

  function updateHistogramUI() {
    if (viewMode !== 'studio' || !docW || !docH) return;
    const hc = $<HTMLCanvasElement>('#gimpHistCanvas'); if (!hc) return;
    renderComposite(histogramBuf, false);
    // A few hundred thousand pixels are enough for a 256-bar chart.
    const k = Math.min(1, 640 / Math.max(docW, docH)), sw = Math.max(1, Math.round(docW * k)), sh = Math.max(1, Math.round(docH * k));
    const sample = makeLayerCanvas(sw, sh), sctx = sample.getContext('2d', { willReadFrequently: true })!;
    sctx.imageSmoothingEnabled = false;
    sctx.drawImage(histogramBuf, 0, 0, sw, sh);
    const hist = computeHistogram(sctx.getImageData(0, 0, sw, sh).data);
    const hctx = hc.getContext('2d')!, W = hc.width, H = hc.height;
    hctx.fillStyle = '#0f172a'; hctx.fillRect(0, 0, W, H);
    const drawChan = (arr: Uint32Array, color: string) => {
      hctx.fillStyle = color;
      for (let x = 0; x < 256; x++) {
        const px = Math.round((x / 255) * W), barH = Math.round((arr[x] / hist.max) * (H - 6));
        hctx.fillRect(px, H - barH, 2, barH);
      }
    };
    drawChan(hist.r, 'rgba(239,68,68,0.45)'); drawChan(hist.g, 'rgba(34,197,94,0.45)');
    drawChan(hist.b, 'rgba(59,130,246,0.45)'); drawChan(hist.luma, 'rgba(248,250,252,0.45)');
  }

  function drawCurvePreview() {
    const cc = $<HTMLCanvasElement>('#gimpCurveCanvas'); if (!cc) return;
    const cctx = cc.getContext('2d')!, W = cc.width, H = cc.height;
    cctx.fillStyle = '#0f172a'; cctx.fillRect(0, 0, W, H);
    cctx.strokeStyle = 'rgba(148,163,184,0.22)'; cctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      cctx.beginPath(); cctx.moveTo((W * i) / 4, 0); cctx.lineTo((W * i) / 4, H); cctx.stroke();
      cctx.beginPath(); cctx.moveTo(0, (H * i) / 4); cctx.lineTo(W, (H * i) / 4); cctx.stroke();
    }
    cctx.strokeStyle = '#38bdf8'; cctx.lineWidth = 2.2;
    const pts = [{ x: 0, y: 0 }, { x: 64, y: curveLowY }, { x: 128, y: curveMidY }, { x: 192, y: curveHighY }, { x: 255, y: 255 }];
    cctx.beginPath();
    pts.forEach((p, idx) => { const px = (p.x / 255) * W, py = H - (p.y / 255) * H; if (idx === 0) cctx.moveTo(px, py); else cctx.lineTo(px, py); });
    cctx.stroke();
    cctx.fillStyle = '#facc15';
    pts.slice(1, 4).forEach((p) => { cctx.beginPath(); cctx.arc((p.x / 255) * W, H - (p.y / 255) * H, 4.5, 0, Math.PI * 2); cctx.fill(); });
  }

  /** Layer pixels with the mask applied, in the layer's own coordinates. */
  function bakeMask(l: Layer): HTMLCanvasElement {
    if (!l.maskCanvas || !l.maskEnabled) return l.canvas;
    const masked = cloneCanvas(l.canvas), mctx = masked.getContext('2d')!;
    const mData = l.maskCanvas.getContext('2d')!.getImageData(0, 0, masked.width, masked.height);
    const img = mctx.getImageData(0, 0, masked.width, masked.height), id = img.data, md = mData.data;
    for (let i = 0; i < id.length; i += 4) id[i + 3] = Math.round((id[i + 3] * md[i]) / 255);
    mctx.putImageData(img, 0, 0);
    return masked;
  }

  function renderMaskedLayer(l: Layer): HTMLCanvasElement {
    const hasFx = l.styles.shadowEnabled || l.styles.strokeEnabled || l.styles.glowEnabled;
    if (!l.maskCanvas && !hasFx) return l.canvas;
    const tmp = makeLayerCanvas(docW, docH), tctx = tmp.getContext('2d')!;
    const src = bakeMask(l);
    // Draw the picture outside the canvas and bring back only its shadow: drawing it for real
    // would thicken transparent pixels, and show copies of the picture instead of a coloured outline.
    const off = docW + Math.max(0, l.x) + src.width;
    const castShadow = (color: string, blur: number, dx: number, dy: number) => {
      tctx.save(); tctx.shadowColor = color; tctx.shadowBlur = blur; tctx.shadowOffsetX = off + dx; tctx.shadowOffsetY = dy;
      tctx.drawImage(src, l.x - off, l.y); tctx.restore();
    };
    if (l.styles.glowEnabled) castShadow(l.styles.glowColor, l.styles.glowBlur, 0, 0);
    if (l.styles.shadowEnabled) castShadow(l.styles.shadowColor, l.styles.shadowBlur, 4, 6);
    if (l.styles.strokeEnabled) {
      const sw = Math.max(2, l.styles.strokeWidth);
      for (let k = 0; k < 16; k++) castShadow(l.styles.strokeColor, 0, Math.cos((k * Math.PI) / 8) * sw, Math.sin((k * Math.PI) / 8) * sw);
    }
    tctx.drawImage(src, l.x, l.y);
    return tmp;
  }

  function drawLayer(c: CanvasRenderingContext2D, l: Layer, blend: GlobalCompositeOperation = l.blend) {
    c.save(); c.globalAlpha = l.opacity / 100; c.globalCompositeOperation = blend;
    const rendered = renderMaskedLayer(l);
    if (rendered === l.canvas) c.drawImage(rendered, l.x, l.y); else c.drawImage(rendered, 0, 0);
    c.restore();
  }

  /** Redraw at the next frame, however many mouse moves arrive before it. */
  function requestRender() {
    if (!renderRaf) renderRaf = requestAnimationFrame(() => { renderRaf = 0; renderComposite(); });
  }

  function renderComposite(targetCanvas: HTMLCanvasElement = canvas, includeOverlays = true) {
    if (!docW || !docH) return;
    targetCanvas.width = docW; targetCanvas.height = docH;
    const tctx = targetCanvas.getContext('2d')!;
    tctx.clearRect(0, 0, docW, docH);

    if (showOriginal && baseOriginalCanvas && includeOverlays) {
      tctx.drawImage(baseOriginalCanvas, 0, 0, docW, docH);
    } else {
      const buf = compositeBuf; buf.width = docW; buf.height = docH;
      const bctx = buf.getContext('2d')!;
      for (const l of layers) if (l.visible) drawLayer(bctx, l);
      tctx.save();
      const neutral = brightness === 100 && contrast === 100 && saturate === 100 && !sepia && !grayscale && !hue && !invert && !blurPx;
      if (!neutral) tctx.filter = `brightness(${brightness}%) contrast(${contrast}%) saturate(${saturate}%) sepia(${sepia}%) grayscale(${grayscale}%) hue-rotate(${hue}deg) invert(${invert}%) blur(${blurPx}px)`;
      tctx.drawImage(buf, 0, 0); tctx.restore();
      if (vignette > 0) {
        const grd = tctx.createRadialGradient(docW / 2, docH / 2, Math.min(docW, docH) * 0.25, docW / 2, docH / 2, Math.max(docW, docH) * 0.72);
        grd.addColorStop(0, 'rgba(0,0,0,0)'); grd.addColorStop(1, `rgba(0,0,0,${vignette / 100})`);
        tctx.fillStyle = grd; tctx.fillRect(0, 0, docW, docH);
      }
    }

    if (includeOverlays) {
      if (showGrid) {
        tctx.save(); tctx.strokeStyle = 'rgba(56,189,248,0.45)'; tctx.lineWidth = Math.max(1, docW / 600);
        for (let i = 1; i <= 2; i++) {
          tctx.beginPath(); tctx.moveTo((docW * i) / 3, 0); tctx.lineTo((docW * i) / 3, docH); tctx.stroke();
          tctx.beginPath(); tctx.moveTo(0, (docH * i) / 3); tctx.lineTo(docW, (docH * i) / 3); tctx.stroke();
        }
        tctx.restore();
      }
      if (previewShape) { tctx.save(); drawShapeOnCtx(tctx, activeTool, previewShape.x1, previewShape.y1, previewShape.x2, previewShape.y2); tctx.restore(); }
      if (previewGrad) { tctx.save(); tctx.strokeStyle = '#38bdf8'; tctx.lineWidth = Math.max(2, docW / 400); tctx.setLineDash([6, 4]); tctx.beginPath(); tctx.moveTo(previewGrad.x1, previewGrad.y1); tctx.lineTo(previewGrad.x2, previewGrad.y2); tctx.stroke(); tctx.restore(); }
      if (previewSelRect && previewSelRect.w > 2 && previewSelRect.h > 2) {
        tctx.save(); tctx.strokeStyle = '#38bdf8'; tctx.lineWidth = Math.max(2, docW / 400); tctx.setLineDash([6, 4]);
        if (activeTool === 'selEllipse') { tctx.beginPath(); tctx.ellipse(previewSelRect.x + previewSelRect.w / 2, previewSelRect.y + previewSelRect.h / 2, previewSelRect.w / 2, previewSelRect.h / 2, 0, 0, Math.PI * 2); tctx.stroke(); }
        else tctx.strokeRect(previewSelRect.x, previewSelRect.y, previewSelRect.w, previewSelRect.h);
        tctx.restore();
      }
      if (lassoPoints.length > 1) {
        tctx.save(); tctx.strokeStyle = '#facc15'; tctx.lineWidth = Math.max(2, docW / 400); tctx.setLineDash([5, 4]);
        tctx.beginPath(); tctx.moveTo(lassoPoints[0].x, lassoPoints[0].y); for (let i = 1; i < lassoPoints.length; i++) tctx.lineTo(lassoPoints[i].x, lassoPoints[i].y); tctx.stroke(); tctx.restore();
      }
      if (polyPoints.length > 0) {
        tctx.save(); tctx.strokeStyle = '#38bdf8'; tctx.fillStyle = '#facc15'; tctx.lineWidth = Math.max(2, docW / 400);
        tctx.beginPath(); tctx.moveTo(polyPoints[0].x, polyPoints[0].y); for (let i = 1; i < polyPoints.length; i++) tctx.lineTo(polyPoints[i].x, polyPoints[i].y); tctx.stroke();
        polyPoints.forEach((p) => { tctx.beginPath(); tctx.arc(p.x, p.y, Math.max(4, docW / 240), 0, Math.PI * 2); tctx.fill(); });
        tctx.restore();
      }
      if (selectionMask) {
        drawSelectionOutline(tctx, selectionMask, Math.max(1.5, docW / 700));
      }
      if (activeTool === 'clone' && cloneSrc) {
        tctx.save(); tctx.strokeStyle = '#fde047'; tctx.lineWidth = Math.max(2, docW / 450); tctx.beginPath(); tctx.arc(cloneSrc.x, cloneSrc.y, Math.max(8, brushSize / 2), 0, Math.PI * 2); tctx.stroke(); tctx.restore();
      }
      if (activeTool === 'crop' && cropRect && cropRect.w > 6 && cropRect.h > 6) {
        tctx.save(); tctx.fillStyle = 'rgba(0,0,0,0.45)';
        tctx.fillRect(0, 0, docW, cropRect.y); tctx.fillRect(0, cropRect.y + cropRect.h, docW, docH - (cropRect.y + cropRect.h));
        tctx.fillRect(0, cropRect.y, cropRect.x, cropRect.h); tctx.fillRect(cropRect.x + cropRect.w, cropRect.y, docW - (cropRect.x + cropRect.w), cropRect.h);
        tctx.strokeStyle = '#38bdf8'; tctx.lineWidth = Math.max(3, Math.round(docW / 320)); tctx.setLineDash([10, 6]); tctx.strokeRect(cropRect.x, cropRect.y, cropRect.w, cropRect.h); tctx.restore();
      }

      if (fitMode) { canvas.style.width = 'auto'; canvas.style.height = 'auto'; canvas.style.maxWidth = '100%'; canvas.style.maxHeight = '100%'; $('#pvZoomLabel').textContent = 'Auto'; }
      else { canvas.style.maxWidth = 'none'; canvas.style.maxHeight = 'none'; canvas.style.width = `${Math.round(docW * zoom)}px`; canvas.style.height = `${Math.round(docH * zoom)}px`; $('#pvZoomLabel').textContent = `${Math.round(zoom * 100)}%`; }
      updateNavigatorUi();
    }
  }

  function updateNavigatorUi() {
    if (viewMode !== 'studio' || !docW || !docH) return;
    const nc = $<HTMLCanvasElement>('#psNavCanvas'); if (!nc) return;
    const area = $('#pvCanvasArea'), nctx = nc.getContext('2d')!;
    const W = nc.width, H = nc.height;
    nctx.fillStyle = '#0f172a'; nctx.fillRect(0, 0, W, H);
    const scale = Math.min((W - 8) / docW, (H - 8) / docH);
    const dw = docW * scale, dh = docH * scale, ox = (W - dw) / 2, oy = (H - dh) / 2;
    nctx.drawImage(canvas, ox, oy, dw, dh);

    const effW = canvas.clientWidth || docW, effH = canvas.clientHeight || docH;
    const visRatioW = Math.min(1, area.clientWidth / Math.max(1, effW));
    const visRatioH = Math.min(1, area.clientHeight / Math.max(1, effH));
    const rxRatio = effW > area.clientWidth ? area.scrollLeft / effW : 0;
    const ryRatio = effH > area.clientHeight ? area.scrollTop / effH : 0;

    nctx.strokeStyle = '#ef4444'; nctx.lineWidth = 2;
    nctx.strokeRect(ox + rxRatio * dw, oy + ryRatio * dh, Math.max(8, visRatioW * dw), Math.max(8, visRatioH * dh));
    const curPct = Math.round((effW / docW) * 100);
    $('#psNavPct').textContent = fitMode ? `Auto (${curPct}%)` : `${Math.round(zoom * 100)}%`;
    $<HTMLInputElement>('#psNavZoomRange').value = String(Math.max(15, Math.min(500, fitMode ? curPct : Math.round(zoom * 100))));
  }

  function drawShapeOnCtx(c: CanvasRenderingContext2D, kind: ToolId, x1: number, y1: number, x2: number, y2: number, color = brushColor) {
    c.strokeStyle = color; c.fillStyle = color; c.globalAlpha = brushOpacity / 100;
    c.lineWidth = Math.max(2, brushSize / 3); c.lineCap = 'round'; c.lineJoin = 'round';
    if (kind === 'rect') {
      const rx = Math.min(x1, x2), ry = Math.min(y1, y2), rw = Math.abs(x2 - x1), rh = Math.abs(y2 - y1);
      if (shapeFilled) c.fillRect(rx, ry, rw, rh); else c.strokeRect(rx, ry, rw, rh);
    } else if (kind === 'circle') {
      const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2, rx = Math.abs(x2 - x1) / 2, ry = Math.abs(y2 - y1) / 2;
      c.beginPath(); c.ellipse(cx, cy, Math.max(1, rx), Math.max(1, ry), 0, 0, Math.PI * 2);
      if (shapeFilled) c.fill(); else c.stroke();
    } else if (kind === 'arrow') {
      const head = Math.max(14, brushSize * 0.9), ang = Math.atan2(y2 - y1, x2 - x1);
      c.beginPath(); c.moveTo(x1, y1); c.lineTo(x2, y2); c.stroke();
      c.beginPath(); c.moveTo(x2, y2); c.lineTo(x2 - head * Math.cos(ang - Math.PI / 6), y2 - head * Math.sin(ang - Math.PI / 6));
      c.lineTo(x2 - head * Math.cos(ang + Math.PI / 6), y2 - head * Math.sin(ang + Math.PI / 6)); c.closePath(); c.fill();
    }
  }

  function getPaintTargetCanvas(layer: Layer): HTMLCanvasElement {
    return layer.editingMask && layer.maskCanvas ? layer.maskCanvas : layer.canvas;
  }


  function renderLayersPanel() {
    const list = $('#psLayersList'), active = getActiveLayer();
    if (active) {
      blendSel.value = active.blend; $<HTMLInputElement>('#psLayerOp').value = String(active.opacity); $('#psLayerOpVal').textContent = `${active.opacity}%`;
      $<HTMLInputElement>('#psLockAlpha').checked = active.lockAlpha; $<HTMLInputElement>('#psEditMaskChk').checked = active.editingMask;
      $<HTMLInputElement>('#psEditMaskChk').disabled = !active.maskCanvas;
      $('#psMaskModeBadge').style.display = active.editingMask && active.maskCanvas ? 'inline-flex' : 'none';
      $<HTMLInputElement>('#fxShadow').checked = active.styles.shadowEnabled; $<HTMLInputElement>('#fxShadowCol').value = active.styles.shadowColor;
      $<HTMLInputElement>('#fxStroke').checked = active.styles.strokeEnabled; $<HTMLInputElement>('#fxStrokeCol').value = active.styles.strokeColor;
      $<HTMLInputElement>('#fxGlow').checked = active.styles.glowEnabled; $<HTMLInputElement>('#fxGlowCol').value = active.styles.glowColor;
    }
    list.innerHTML = '';
    for (const l of [...layers].reverse()) {
      const row = document.createElement('div');
      row.className = 'ps-layer-row' + (l.id === activeLayerId ? ' active' : '');
      row.innerHTML = `
        <button class="t-btn" data-lvis="${esc(l.id)}" style="padding:2px 5px;font-size:0.74rem">${l.visible ? '👁' : '🚫'}</button>
        <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(l.name)}${l.maskCanvas ? ' 🎭' : ''}</span>
        <button class="t-btn" data-lup="${esc(l.id)}" style="padding:1px 5px;font-size:0.7rem">▲</button>
        <button class="t-btn" data-ldn="${esc(l.id)}" style="padding:1px 5px;font-size:0.7rem">▼</button>
        ${layers.length > 1 ? `<button class="t-btn" data-ldel="${esc(l.id)}" style="padding:1px 5px;font-size:0.7rem;color:#ef4444">✕</button>` : ''}
      `;
      row.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('button')) return;
        commitLiveSession(); activeLayerId = l.id; renderLayersPanel();
      });
      list.appendChild(row);
    }
    list.querySelectorAll<HTMLButtonElement>('[data-lvis]').forEach((b) => b.addEventListener('click', () => { const l = layers.find((x) => x.id === b.dataset.lvis); if (l) { commitLiveSession(); pushUndo(false); l.visible = !l.visible; renderLayersPanel(); renderComposite(); } }));
    list.querySelectorAll<HTMLButtonElement>('[data-lup]').forEach((b) => b.addEventListener('click', () => { const i = layers.findIndex((x) => x.id === b.dataset.lup); if (i >= 0 && i < layers.length - 1) { commitLiveSession(); pushUndo(false); [layers[i], layers[i + 1]] = [layers[i + 1], layers[i]]; renderLayersPanel(); renderComposite(); } }));
    list.querySelectorAll<HTMLButtonElement>('[data-ldn]').forEach((b) => b.addEventListener('click', () => { const i = layers.findIndex((x) => x.id === b.dataset.ldn); if (i > 0) { commitLiveSession(); pushUndo(false); [layers[i], layers[i - 1]] = [layers[i - 1], layers[i]]; renderLayersPanel(); renderComposite(); } }));
    list.querySelectorAll<HTMLButtonElement>('[data-ldel]').forEach((b) => b.addEventListener('click', () => { if (layers.length <= 1) return; commitLiveSession(); pushUndo(false); layers = layers.filter((x) => x.id !== b.dataset.ldel); if (!layers.some((x) => x.id === activeLayerId)) activeLayerId = layers[layers.length - 1].id; renderLayersPanel(); renderComposite(); }));
  }

  function syncSliders() {
    const pairs: [string, string, number][] = [
      ['#pvBri', '#pvBriVal', brightness], ['#pvCon', '#pvConVal', contrast], ['#pvSat', '#pvSatVal', saturate],
      ['#pvSep', '#pvSepVal', sepia], ['#pvHue', '#pvHueVal', hue], ['#pvVig', '#pvVigVal', vignette], ['#pvBlur', '#pvBlurVal', blurPx],
      ['#pvBriV', '#pvBriValV', brightness], ['#pvConV', '#pvConValV', contrast], ['#pvSatV', '#pvSatValV', saturate], ['#pvVigV', '#pvVigValV', vignette]
    ];
    for (const [inp, lbl, val] of pairs) {
      const el = root.querySelector<HTMLInputElement>(inp), lb = root.querySelector<HTMLElement>(lbl);
      if (el) el.value = String(val); if (lb) lb.textContent = String(val);
    }
    $<HTMLInputElement>('#pvInv').checked = invert > 0;
  }

  function resetGlobalAdj() {
    brightness = 100; contrast = 100; saturate = 100; sepia = 0; grayscale = 0; hue = 0; invert = 0; vignette = 0; blurPx = 0;
    syncSliders(); renderComposite();
  }

  function applyGimpFilterToActiveLayer(fn: (d: Uint8ClampedArray, w: number, h: number, sel: SelectionMask | null) => Uint8ClampedArray, label: string) {
    commitLiveSession();
    const layer = getActiveLayer(); if (!layer) return showToast('Aucun calque actif.');
    const w = layer.canvas.width, h = layer.canvas.height, sel = layerSelection(layer);
    if (sel && !boundsOf(sel)) return showToast('La sélection est en dehors du calque actif.');
    const before = layer.canvas.getContext('2d')!.getImageData(0, 0, w, h).data;
    const result = fn(new Uint8ClampedArray(before), w, h, sel);
    if (result.every((v, i) => v === before[i])) return showToast(`${label} : aucun pixel à modifier sur ce calque.`);
    pushUndo();
    layer.canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(result), w, h), 0, 0);
    renderComposite(); updateHistogramUI(); showToast(`Appliqué : ${label}`);
  }

  const textLayerName = (t: TextProps) => `𝐓 ${t.value.replace(/\s+/g, ' ').trim().slice(0, 14)}`;
  function drawnText(t: TextProps, w: number, h: number): HTMLCanvasElement {
    const c = makeLayerCanvas(w, h); drawText(c.getContext('2d')!, t); return c;
  }

  let lastText: Partial<TextProps> = {};
  /** Asks for the text, then adds it as a layer that stays editable. */
  async function addTextLayer(cx: number, cy: number) {
    commitLiveSession();
    const seq = openSeq, size = Math.max(26, Math.round(textSize * (Math.min(docW, docH) / 720)));
    const t = await askText({ value: '', font: 'Segoe UI', bold: true, italic: false, ...lastText, size, color: brushColor, style: textStyle as TextStyle, x: cx, y: cy }, 'Ajouter un texte');
    if (!t || seq !== openSeq || !docW) return;
    lastText = { font: t.font, bold: t.bold, italic: t.italic };
    pushUndo(false); layerSeq++;
    const nl: Layer = { id: 'l_' + layerSeq, name: textLayerName(t), canvas: drawnText(t, docW, docH), maskEnabled: true, editingMask: false, lockAlpha: false, locked: false, styles: defaultLayerStyle(), x: 0, y: 0, visible: true, opacity: 100, blend: 'source-over', text: t };
    layers.push(nl); activeLayerId = nl.id; renderLayersPanel(); renderComposite(); setTool('move');
  }

  async function editTextLayer() {
    commitLiveSession();
    const l = getActiveLayer(), before = l?.canvas, start = l?.text;
    if (!l || !before || !start) return showToast('Choisissez d’abord un calque de texte. Un texte peint ou transformé est devenu une image.');
    const seq = openSeq;
    const t = await askText(start, 'Modifier le texte', (now) => { l.canvas = drawnText(now, before.width, before.height); requestRender(); });
    l.canvas = before;
    if (seq !== openSeq || !layers.includes(l)) return;
    if (t && JSON.stringify(t) !== JSON.stringify(start)) {
      pushUndo(false);
      l.canvas = drawnText(t, before.width, before.height); l.text = t; l.name = textLayerName(t);
    }
    renderLayersPanel(); renderComposite();
  }

  function addStickerLayer(label: string) {
    commitLiveSession(); pushUndo(false); layerSeq++;
    const c = makeLayerCanvas(docW, docH), lctx = c.getContext('2d')!, cx = docW / 2, cy = docH / 2, isBadge = label.length > 2;
    if (isBadge) {
      const sz = Math.max(24, Math.round(Math.min(docW, docH) * 0.055)); lctx.font = `900 ${sz}px "Segoe UI", sans-serif`;
      const tw = lctx.measureText(label).width, pw = tw + sz * 1.4, ph = sz * 1.8;
      lctx.fillStyle = brushColor; lctx.beginPath(); lctx.roundRect(cx - pw / 2, cy - ph / 2, pw, ph, ph / 2); lctx.fill();
      lctx.fillStyle = '#ffffff'; lctx.textAlign = 'center'; lctx.textBaseline = 'middle'; lctx.fillText(label, cx, cy);
    } else {
      lctx.font = `${Math.max(64, Math.round(Math.min(docW, docH) * 0.16))}px Segoe UI Emoji, sans-serif`;
      lctx.textAlign = 'center'; lctx.textBaseline = 'middle'; lctx.fillText(label, cx, cy);
    }
    const nl: Layer = { id: 'l_' + layerSeq, name: `${isBadge ? '🏷️' : '✨'} ${label}`, canvas: c, maskEnabled: true, editingMask: false, lockAlpha: false, locked: false, styles: defaultLayerStyle(), x: 0, y: 0, visible: true, opacity: 100, blend: 'source-over' };
    layers.push(nl); activeLayerId = nl.id; renderLayersPanel(); renderComposite(); setTool('move');
  }

  function setTool(t: ToolId) {
    commitLiveSession();
    // A shortcut pressed in the middle of a stroke ends that stroke.
    isDown = false; endStroke(); endGesture(); previewShape = null; previewGrad = null;
    activeTool = t; cropRect = null; lassoPoints = []; polyPoints = []; previewSelRect = null;
    $('#pvCropBar').style.display = t === 'crop' ? 'block' : 'none';
    $('#psGradMode').style.display = t === 'gradient' ? 'inline-block' : 'none';
    root.querySelectorAll<HTMLButtonElement>('.ps-tbtn').forEach((b) => b.classList.toggle('active', b.dataset.tool === t));
    const labels: Record<ToolId, [string, string, string]> = {
      selRect:    ['▭ Sél. Rectangle', 'Glissez pour sélectionner un rectangle', 'crosshair'],
      selEllipse: ['◯ Sél. Ellipse', 'Glissez pour sélectionner une ellipse', 'crosshair'],
      lasso:      ['〰 Lasso libre', 'Tracez à main levée la sélection', 'crosshair'],
      polyLasso:  ['⬠ Lasso polygonal', 'Cliquez les sommets, double-clic pour fermer', 'crosshair'],
      wand:       ['✨ Baguette magique', 'Sélectionne une zone (Alt+Clic = détourer)', 'crosshair'],
      selColor:   ['🎯 Sél. par couleur', 'Sélectionne les pixels de couleur similaire', 'crosshair'],
      move:       ['✥ Déplacer', 'Glissez le calque actif', 'grab'],
      brush:      ['🖌️ Pinceau', 'Peignez sur le calque ou son masque', 'crosshair'],
      pencil:     ['✏️ Crayon dur', 'Dessinez au pixel près', 'crosshair'],
      airbrush:   ['💨 Aérographe', 'Pulvérisation douce', 'crosshair'],
      eraser:     ['🧽 Gomme', 'Efface sur le calque actif', 'crosshair'],
      spotHeal:   ['🧽✨ Correcteur localisé', 'Cliquez sur une tache ou défaut', 'crosshair'],
      clone:      ['🧽 Tampon (Alt+Clic)', 'Alt+Clic source puis peignez', 'crosshair'],
      liquify:    ['🌊 Fluidité (Liquify)', 'Glissez pour pousser et modeler les pixels', 'crosshair'],
      sponge:     ['🧽🎨 Éponge', 'Glissez pour saturer (Alt+Glisser = désaturer)', 'crosshair'],
      smudge:     ['👆 Doigt', 'Étalez les pixels sous le curseur', 'crosshair'],
      dodge:      ['☀️ Éclaircir', 'Éclaircissez localement', 'crosshair'],
      burn:       ['🌑 Assombrir', 'Assombrissez localement', 'crosshair'],
      blur:       ['💧 Flou localisé', 'Floutez la zone peinte', 'crosshair'],
      bucket:     ['🎨 Pot de peinture', 'Remplit la zone de couleur FG', 'cell'],
      gradient:   ['🌈 Dégradé FG → BG', 'Glissez pour tracer un dégradé', 'crosshair'],
      picker:     ['💉 Pipette', 'Prélevez une couleur sur l’image', 'copy'],
      text:       ['𝐓 Texte', 'Ajoutez un titre avec effet', 'text'],
      rect:       ['▢ Rectangle', 'Tracez un rectangle', 'crosshair'],
      circle:     ['◎ Cercle', 'Tracez un cercle', 'crosshair'],
      arrow:      ['➜ Flèche', 'Tracez une flèche', 'crosshair'],
      crop:       ['✂️ Recadrer', 'Définissez le cadre à garder', 'crosshair']
    };
    const [nm, hint, cur] = labels[t];
    $('#psToolName').textContent = nm; $('#psToolHint').textContent = hint; canvas.style.cursor = cur;
    renderComposite();
  }

  async function newDocByUser(w = 1280, h = 720) {
    if (await confirmDiscard()) createBlankDoc(w, h, '#ffffff');
  }

  /** Does not ask: the callers that may replace a document go through newDocByUser. */
  function createBlankDoc(w = 1280, h = 720, fill = '#ffffff') {
    openSeq++;
    commitLiveSession(); resetDocState();
    docW = w; docH = h; currentPath = null; currentName = 'montage.png'; siblings = []; sibIndex = -1; renderStrip();
    const bg = makeLayerCanvas(w, h), bctx = bg.getContext('2d')!; bctx.fillStyle = fill; bctx.fillRect(0, 0, w, h);
    baseOriginalCanvas = makeLayerCanvas(w, h); baseOriginalCanvas.getContext('2d')!.drawImage(bg, 0, 0);
    const paint = makeLayerCanvas(w, h); layerSeq = 2;
    layers = [
      { id: 'l_bg', name: 'Arrière-plan', canvas: bg, maskEnabled: true, editingMask: false, lockAlpha: false, locked: false, styles: defaultLayerStyle(), x: 0, y: 0, visible: true, opacity: 100, blend: 'source-over' },
      { id: 'l_2', name: 'Calque 1', canvas: paint, maskEnabled: true, editingMask: false, lockAlpha: false, locked: false, styles: defaultLayerStyle(), x: 0, y: 0, visible: true, opacity: 100, blend: 'source-over' }
    ];
    activeLayerId = 'l_2';
    $('#pvEmpty').style.display = 'none'; canvas.style.display = 'block'; $('#pvTitleLabel').textContent = 'Nouveau montage';
    setDefaultOutputFormat(); syncOutputSize();
    $('#pvMetaBox').innerHTML = `<strong>Nouveau montage</strong><br>${docW} × ${docH} px`;
    resetGlobalAdj(); renderLayersPanel(); setViewMode('studio'); setTool('brush');
  }

  /** Returns false when the user keeps the current document, or when another file was opened meanwhile. */
  async function openDocument(payload: FileReadDto, refreshSibs = true): Promise<boolean> {
    if (!(await confirmDiscard())) return false;
    const seq = ++openSeq;
    const virtual = !payload.path || payload.path.startsWith('demo://') || payload.path.startsWith('mem://');
    if (payload.name.toLowerCase().endsWith('.toolityy-img')) {
      // Files over 80 MB come without their content.
      const txt = payload.base64 || virtual ? new TextDecoder().decode(base64ToBytes(payload.base64)) : await rustApi.readTextFile(payload.path);
      if (seq !== openSeq || !(await loadProjectJson(txt, virtual ? null : payload.path))) return false;
      showToast(`Projet « ${payload.name} » chargé !`); return true;
    }
    let source: HTMLCanvasElement | HTMLImageElement;
    if (!virtual && lrCtrl && DECODED_EXT.test(payload.name)) {
      source = await lrCtrl.decodeFile(payload.path, payload.name);
    } else {
      if (!payload.base64) throw new Error(payload.size ? 'fichier trop volumineux (plus de 80 Mo).' : 'fichier vide.');
      const img = new Image();
      await new Promise<void>((res, rej) => { img.onload = () => res(); img.onerror = () => rej(new Error('Image illisible.')); img.src = `data:${extToMime(payload.name)};base64,${payload.base64}`; });
      if (!img.naturalWidth || !img.naturalHeight) throw new Error('dimensions de l’image inconnues.');
      source = img;
    }
    if (seq !== openSeq) return false;
    commitLiveSession(); resetDocState();
    currentPath = virtual ? null : payload.path; currentName = payload.name;
    if (virtual) { siblings = []; sibIndex = -1; renderStrip(); }
    docW = source instanceof HTMLImageElement ? source.naturalWidth : source.width;
    docH = source instanceof HTMLImageElement ? source.naturalHeight : source.height;
    const bg = makeLayerCanvas(docW, docH); bg.getContext('2d')!.drawImage(source, 0, 0);
    baseOriginalCanvas = cloneCanvas(bg);
    layerSeq = 1;
    layers = [{ id: 'l_bg', name: 'Photo d’origine', canvas: bg, maskEnabled: true, editingMask: false, lockAlpha: false, locked: false, styles: defaultLayerStyle(), x: 0, y: 0, visible: true, opacity: 100, blend: 'source-over' }];
    activeLayerId = 'l_bg';
    $('#pvEmpty').style.display = 'none'; canvas.style.display = 'block'; $('#pvTitleLabel').textContent = payload.name;
    setDefaultOutputFormat(); syncOutputSize();
    $('#pvMetaBox').innerHTML = `<strong>${esc(payload.name)}</strong><br>${docW} × ${docH} px · ${fmtBytes(payload.size)}`;
    const frames = /\.gif$/i.test(payload.name) && payload.base64 ? gifFrames(base64ToBytes(payload.base64)) : 0;
    if (frames > 1) {
      $('#pvMetaBox').insertAdjacentHTML('beforeend', `<br>GIF animé (${frames} images) : seule la première est affichée et modifiable. <button class="t-btn t-btn-sm" data-anim>▶ Voir l’animation</button>`);
      $('#pvMetaBox [data-anim]').addEventListener('click', () => {
        const dlg = openPhotoDialog(`<img src="data:image/gif;base64,${payload.base64}" alt="" style="display:block;margin:0 auto;max-width:100%;max-height:75vh" /><div style="text-align:right;margin-top:10px"><button class="t-btn" data-close>Fermer</button></div>`, { width: 900 });
        dlg.$('[data-close]').addEventListener('click', () => dlg.close());
      });
      showToast('GIF animé : seule la première image est affichée. L’animation est visible depuis la visionneuse.');
    }
    fitMode = true; resetGlobalAdj(); renderLayersPanel(); updateHistogramUI();
    if (refreshSibs && payload.path && lrCtrl) {
      await lrCtrl.openExternalPath(payload.path, payload.name, payload.base64 ? `data:${extToMime(payload.name)};base64,${payload.base64}` : undefined);
      if (seq !== openSeq) return false;
      if (viewMode !== 'studio' && viewMode !== 'viewer') {
        setViewMode('develop');
      }
    }
    if (refreshSibs && !virtual) {
      try { const res = await rustApi.listSiblingImages(payload.path); if (seq !== openSeq) return false; siblings = res.files || []; sibIndex = res.index >= 0 ? res.index : siblings.findIndex((s) => s.path === payload.path); renderStrip(); }
      catch { siblings = []; sibIndex = -1; renderStrip(); }
    }
    return true;
  }

  function renderStrip() {
    const strip = $('#pvStrip'), prevArrow = $('#pvArrowPrev'), nextArrow = $('#pvArrowNext');
    if (siblings.length <= 1) { strip.style.display = 'none'; prevArrow.style.display = 'none'; nextArrow.style.display = 'none'; return; }
    strip.style.display = 'flex'; prevArrow.style.display = 'block'; nextArrow.style.display = 'block';
    strip.innerHTML = '';
    siblings.forEach((s, idx) => {
      const b = document.createElement('button'); b.className = 'pv-strip-item' + (idx === sibIndex ? ' active' : '');
      b.textContent = s.name; b.title = s.name; b.addEventListener('click', () => loadPath(s.path, false)); strip.appendChild(b);
    });
  }

  async function loadPath(path: string, refreshSibs = true): Promise<boolean> {
    loadFailed = false;
    try {
      if (!(await openDocument(await rustApi.readFileDirect(path), refreshSibs))) return false;
      sibIndex = siblings.findIndex((s) => s.path === path); navIndex = -1; renderStrip();
      return true;
    } catch (e: any) {
      loadFailed = true;
      const msg = String(e?.message || e);
      if (msg.includes('décodeur HEIC') && await confirm(`${msg}\n\nTélécharger et installer ce moteur maintenant, puis ouvrir la photo ?`)) {
        try {
          showToast('Installation du moteur vidéo en cours…');
          await rustApi.mediaInstallFfmpeg();
          return await loadPath(path, refreshSibs);
        } catch (err: any) { showToast('Installation impossible : ' + (err?.message || err)); return false; }
      }
      showToast('Erreur photo : ' + msg);
      return false;
    }
  }

  function canvasCoords(e: MouseEvent, clamp = true): { x: number; y: number } {
    const r = canvas.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * docW, y = ((e.clientY - r.top) / r.height) * docH;
    return clamp ? { x: Math.max(0, Math.min(docW, x)), y: Math.max(0, Math.min(docH, y)) } : { x, y };
  }

  const paintColor = (layer: Layer, hex = brushColor) => (layer.editingMask && layer.maskCanvas ? toMaskGray(hex) : hex);

  /** A layer that was moved or cropped may not reach the whole document: enlarge it before painting. */
  function growLayerToDoc(layer: Layer) {
    const c = layer.canvas, x0 = Math.min(0, layer.x), y0 = Math.min(0, layer.y);
    const w = Math.max(docW, layer.x + c.width) - x0, h = Math.max(docH, layer.y + c.height) - y0;
    if (w === c.width && h === c.height) return;
    const grown = makeLayerCanvas(w, h);
    grown.getContext('2d')!.drawImage(c, layer.x - x0, layer.y - y0);
    layer.canvas = grown;
    if (layer.maskCanvas) {
      const mask = makeLayerCanvas(w, h), mctx = mask.getContext('2d')!;
      mctx.fillStyle = '#ffffff'; mctx.fillRect(0, 0, w, h);
      mctx.drawImage(layer.maskCanvas, layer.x - x0, layer.y - y0);
      layer.maskCanvas = mask;
    }
    if (layer.text) layer.text = { ...layer.text, x: layer.text.x + layer.x - x0, y: layer.text.y + layer.y - y0 };
    layer.x = x0; layer.y = y0;
  }

  /** The selection as an alpha channel, in the layer's own pixels. */
  function selectionAlpha(layer: Layer): HTMLCanvasElement | null {
    const sel = layerSelection(layer);
    if (!sel) return null;
    const c = makeLayerCanvas(sel.width, sel.height), cctx = c.getContext('2d')!;
    const img = cctx.createImageData(sel.width, sel.height);
    for (let p = 0; p < sel.data.length; p++) img.data[p * 4 + 3] = sel.data[p];
    cctx.putImageData(img, 0, 0);
    return c;
  }

  /** Lays a painted buffer on the layer (or its mask), inside the selection and the locked transparency. */
  function blendPaint(layer: Layer, paint: HTMLCanvasElement, sel: HTMLCanvasElement | null, x: number, y: number, w: number, h: number, opacity: number, erase = false) {
    let src = paint, sx = x, sy = y;
    if (sel) {
      src = makeLayerCanvas(w, h); sx = 0; sy = 0;
      const sctx = src.getContext('2d')!;
      sctx.drawImage(paint, x, y, w, h, 0, 0, w, h);
      sctx.globalCompositeOperation = 'destination-in';
      sctx.drawImage(sel, x, y, w, h, 0, 0, w, h);
    }
    const onMask = layer.editingMask && layer.maskCanvas;
    const tctx = getPaintTargetCanvas(layer).getContext('2d')!;
    tctx.save();
    tctx.globalAlpha = opacity;
    tctx.globalCompositeOperation = erase ? 'destination-out' : layer.lockAlpha && !onMask ? 'source-atop' : 'source-over';
    tctx.drawImage(src, sx, sy, w, h, x, y, w, h);
    tctx.restore();
  }

  let strokeSel: HTMLCanvasElement | null = null;
  function beginStroke(layer: Layer) {
    pushUndo();
    growLayerToDoc(layer);
    const tc = getPaintTargetCanvas(layer);
    paintBase = cloneCanvas(tc);
    strokeBuf = makeLayerCanvas(tc.width, tc.height);
    strokeSel = selectionAlpha(layer);
  }

  function endStroke() {
    paintBase = null; strokeBuf = null; strokeSel = null; cloneBase = null; cloneCover = null;
  }

  /**
   * The stroke is built opaque in its own buffer, then laid once on the untouched pixels: overlapping
   * segments do not add up, so the opacity is the one chosen.
   */
  function paintBrushStroke(layer: Layer, x1: number, y1: number, x2: number, y2: number, mode: 'brush' | 'pencil' | 'airbrush' | 'eraser') {
    if (!paintBase || !strokeBuf) return;
    const onMask = Boolean(layer.editingMask && layer.maskCanvas), erase = mode === 'eraser';
    // Erasing on a mask means hiding, that is painting black.
    const color = erase ? '#000000' : paintColor(layer);
    const sctx = strokeBuf.getContext('2d')!;
    sctx.save();
    sctx.globalAlpha = mode === 'airbrush' ? 0.28 : 1;
    sctx.strokeStyle = color; sctx.lineWidth = brushSize;
    sctx.lineCap = mode === 'pencil' ? 'square' : 'round'; sctx.lineJoin = 'round';
    const softness = mode === 'airbrush' ? Math.max(4, brushSize * 0.65) : mode === 'pencil' ? 0 : Math.round(((100 - brushHardness) / 100) * (brushSize * 0.45));
    if (softness > 0) { sctx.shadowColor = color; sctx.shadowBlur = softness; }
    const ax = x1 - layer.x, ay = y1 - layer.y, bx = x2 - layer.x, by = y2 - layer.y;
    sctx.beginPath(); sctx.moveTo(ax, ay); sctx.lineTo(bx, by); sctx.stroke(); sctx.restore();

    const m = Math.ceil(brushSize * 0.75 + softness * 1.5) + 3, tc = getPaintTargetCanvas(layer);
    const x = Math.max(0, Math.floor(Math.min(ax, bx) - m)), y = Math.max(0, Math.floor(Math.min(ay, by) - m));
    const w = Math.min(tc.width, Math.ceil(Math.max(ax, bx) + m)) - x, h = Math.min(tc.height, Math.ceil(Math.max(ay, by) + m)) - y;
    if (w <= 0 || h <= 0) return;
    const tctx = tc.getContext('2d')!;
    tctx.clearRect(x, y, w, h);
    tctx.drawImage(paintBase, x, y, w, h, x, y, w, h);
    blendPaint(layer, strokeBuf, strokeSel, x, y, w, h, brushOpacity / 100, erase && !onMask);
  }

  /**
   * Edits the pixels of one area of the layer (or of its mask when it is being edited). `fn` gets the
   * area and its position in the layer. The selection and the locked transparency are respected.
   */
  function editRegion(layer: Layer, x0: number, y0: number, x1: number, y1: number, fn: (d: Uint8ClampedArray, w: number, h: number, ox: number, oy: number) => Uint8ClampedArray) {
    const tc = getPaintTargetCanvas(layer), lctx = tc.getContext('2d')!;
    const ox = Math.max(0, Math.floor(x0)), oy = Math.max(0, Math.floor(y0));
    const w = Math.min(tc.width, Math.ceil(x1)) - ox, h = Math.min(tc.height, Math.ceil(y1)) - oy;
    if (w <= 0 || h <= 0) return;
    const img = lctx.getImageData(ox, oy, w, h), before = new Uint8ClampedArray(img.data);
    let after = fn(img.data, w, h, ox, oy);
    if (selectionMask) after = applyMaskClippedEdit(before, after, shiftSelection(selectionMask, layer.x + ox, layer.y + oy, w, h));
    if (layer.lockAlpha && tc === layer.canvas) for (let i = 3; i < after.length; i += 4) after[i] = before[i];
    lctx.putImageData(new ImageData(new Uint8ClampedArray(after), w, h), ox, oy);
  }

  function applyDodgeBurnAt(layer: Layer, x: number, y: number, lighten: boolean) {
    const r = Math.max(6, Math.round(brushSize / 2)), lx = Math.round(x - layer.x), ly = Math.round(y - layer.y);
    const factor = (brushOpacity / 100) * 18 * (lighten ? 1 : -1);
    editRegion(layer, lx - r, ly - r, lx + r + 1, ly + r + 1, (d, w, h, ox, oy) => {
      for (let py = 0; py < h; py++) for (let px = 0; px < w; px++) {
        const dist = Math.hypot(ox + px - lx, oy + py - ly); if (dist > r) continue;
        const delta = Math.round(factor * (1 - dist / r)), i = (py * w + px) * 4;
        d[i] += delta; d[i + 1] += delta; d[i + 2] += delta;
      }
      return d;
    });
  }

  function applySmudgeMove(layer: Layer, x1: number, y1: number, x2: number, y2: number) {
    const r = Math.max(6, Math.round(brushSize / 2)), sz = r * 2;
    const ax = x1 - layer.x, ay = y1 - layer.y, bx = x2 - layer.x, by = y2 - layer.y;
    editRegion(layer, Math.min(ax, bx) - r - 1, Math.min(ay, by) - r - 1, Math.max(ax, bx) + r + 1, Math.max(ay, by) + r + 1, (d, w, h, ox, oy) => {
      const area = makeLayerCanvas(w, h), actx = area.getContext('2d')!;
      actx.putImageData(new ImageData(new Uint8ClampedArray(d), w, h), 0, 0);
      const patch = makeLayerCanvas(sz, sz), pctx = patch.getContext('2d')!;
      // Small steps, so that a quick move pulls a continuous trail.
      const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / Math.max(2, r / 3)));
      for (let s = 1; s <= steps; s++) {
        const fx = Math.round(ax + ((bx - ax) * (s - 1)) / steps - r) - ox, fy = Math.round(ay + ((by - ay) * (s - 1)) / steps - r) - oy;
        const cx = ax + ((bx - ax) * s) / steps - ox, cy = ay + ((by - ay) * s) / steps - oy;
        pctx.clearRect(0, 0, sz, sz); pctx.drawImage(area, -fx, -fy);
        actx.save(); actx.globalAlpha = (brushOpacity / 100) * 0.45; actx.beginPath(); actx.arc(cx, cy, r, 0, Math.PI * 2); actx.clip();
        actx.drawImage(patch, Math.round(cx - r), Math.round(cy - r)); actx.restore();
      }
      return actx.getImageData(0, 0, w, h).data;
    });
  }

  function applyLocalBlurAt(layer: Layer, x: number, y: number) {
    const r = Math.max(8, brushSize / 2), pad = 10, lx = x - layer.x, ly = y - layer.y;
    editRegion(layer, lx - r - pad, ly - r - pad, lx + r + pad, ly + r + pad, (d, w, h, ox, oy) => {
      const blurred = applyGaussianBlur(d, w, h, 5);
      for (let py = 0; py < h; py++) for (let px = 0; px < w; px++) {
        if (Math.hypot(ox + px - lx, oy + py - ly) > r) continue;
        const i = (py * w + px) * 4;
        d[i] = blurred[i]; d[i + 1] = blurred[i + 1]; d[i + 2] = blurred[i + 2]; d[i + 3] = blurred[i + 3];
      }
      return d;
    });
  }

  // Clone stamp: always copies the pixels as they were before the stroke, never its own result.
  let cloneBase: ImageData | null = null;
  let cloneCover: Uint8Array | null = null;
  function beginClone(layer: Layer) {
    pushUndo();
    growLayerToDoc(layer);
    const tc = getPaintTargetCanvas(layer);
    cloneBase = tc.getContext('2d')!.getImageData(0, 0, tc.width, tc.height);
    cloneCover = new Uint8Array(tc.width * tc.height);
  }

  function applyCloneMove(layer: Layer, x1: number, y1: number, x2: number, y2: number) {
    if (!cloneBase || !cloneCover) return;
    const base = cloneBase.data, W = cloneBase.width, H = cloneBase.height, cover = cloneCover;
    const r = Math.max(6, brushSize / 2), ax = x1 - layer.x, ay = y1 - layer.y, vx = x2 - x1, vy = y2 - y1, len2 = vx * vx + vy * vy;
    editRegion(layer, Math.min(ax, ax + vx) - r - 1, Math.min(ay, ay + vy) - r - 1, Math.max(ax, ax + vx) + r + 1, Math.max(ay, ay + vy) + r + 1, (d, w, h, ox, oy) => {
      for (let py = 0; py < h; py++) for (let px = 0; px < w; px++) {
        const X = ox + px, Y = oy + py, sx = X + cloneOffset.dx, sy = Y + cloneOffset.dy;
        const t = len2 ? Math.max(0, Math.min(1, ((X + 0.5 - ax) * vx + (Y + 0.5 - ay) * vy) / len2)) : 0;
        const reach = Math.max(0, Math.min(1, r + 0.5 - Math.hypot(X + 0.5 - ax - vx * t, Y + 0.5 - ay - vy * t)));
        const p = Y * W + X;
        cover[p] = Math.max(cover[p], Math.round(reach * 255));
        const i = (py * w + px) * 4, b = p * 4, k = (cover[p] / 255) * (brushOpacity / 100);
        const inside = sx >= 0 && sy >= 0 && sx < W && sy < H;
        const s = inside ? (sy * W + sx) * 4 : 0, sa = inside ? (base[s + 3] / 255) * k : 0, ba = base[b + 3] / 255, oa = sa + ba * (1 - sa);
        for (let c = 0; c < 3; c++) d[i + c] = oa ? Math.round((base[s + c] * sa + base[b + c] * ba * (1 - sa)) / oa) : base[b + c];
        d[i + 3] = Math.round(oa * 255);
      }
      return d;
    });
  }

  function applySpongeStamp(layer: Layer, x: number, y: number, saturateMode: boolean) {
    const r = Math.max(5, Math.round(brushSize / 2)) + 2, lx = x - layer.x, ly = y - layer.y;
    editRegion(layer, lx - r, ly - r, lx + r, ly + r, (d, w, h, ox, oy) => applySpongeAt(d, w, h, lx - ox, ly - oy, brushSize / 2, saturateMode));
  }

  function applyLiquifyMove(layer: Layer, x1: number, y1: number, x2: number, y2: number) {
    const ax = x1 - layer.x, ay = y1 - layer.y, bx = x2 - layer.x, by = y2 - layer.y;
    const r = Math.max(8, brushSize) + Math.ceil(Math.hypot(bx - ax, by - ay)) + 2;
    editRegion(layer, bx - r, by - r, bx + r, by + r, (d, w, h, ox, oy) => applyLiquifyPush(d, w, h, ax - ox, ay - oy, bx - ox, by - oy, brushSize, 0.75));
  }

  function applySpotHeal(layer: Layer, x: number, y: number) {
    const r = Math.ceil(Math.max(4, Math.min(90, brushSize / 2)) * 1.5) + 8, lx = x - layer.x, ly = y - layer.y;
    editRegion(layer, lx - r, ly - r, lx + r, ly + r, (d, w, h, ox, oy) => applySpotHealAt(d, w, h, lx - ox, ly - oy, brushSize / 2));
  }

  canvas.addEventListener('contextmenu', (e) => { if (viewMode === 'studio' && activeTool === 'clone') e.preventDefault(); });
  canvas.addEventListener('dblclick', () => {
    if (activeTool === 'polyLasso' && polyPoints.length >= 3) {
      const mask = createLassoSelection(docW, docH, polyPoints);
      polyPoints = []; setSelection(mask, 'Sélection polygonale créée !'); renderComposite();
    } else if (viewMode === 'studio' && activeTool === 'move' && getActiveLayer()?.text) void editTextLayer();
  });

  canvas.addEventListener('mousedown', (e) => {
    if (!layers.length || viewMode === 'viewer') return;
    if (e.button !== 0 && !(activeTool === 'clone' && e.button === 2)) return;
    const pt = canvasCoords(e);

    if (activeTool === 'polyLasso') { polyPoints.push(pt); renderComposite(); return; }
    if (activeTool === 'clone' && (e.altKey || e.button === 2)) { cloneSrc = pt; showToast('Point source défini !'); renderComposite(); return; }
    if (activeTool === 'picker') {
      // Read the picture itself, not the grid or selection lines drawn over it.
      renderComposite(histogramBuf, false);
      const px = histogramBuf.getContext('2d')!.getImageData(Math.min(docW - 1, Math.floor(pt.x)), Math.min(docH - 1, Math.floor(pt.y)), 1, 1).data;
      if (!px[3]) return showToast('Zone transparente : aucune couleur à prélever.');
      brushColor = rgbToHex(px[0], px[1], px[2]); $<HTMLInputElement>('#psColor').value = brushColor;
      showToast(`Couleur prélevée : ${brushColor}`); return;
    }
    commitLiveSession();
    const layer = getActiveLayer(); if (!layer) return;
    if (activeTool === 'wand' || activeTool === 'selColor') {
      const w = layer.canvas.width, h = layer.canvas.height, lx = Math.floor(pt.x - layer.x), ly = Math.floor(pt.y - layer.y);
      if (lx < 0 || ly < 0 || lx >= w || ly >= h) return showToast('Ce point est en dehors du calque actif.');
      const imgData = layer.canvas.getContext('2d')!.getImageData(0, 0, w, h), i0 = (ly * w + lx) * 4;
      const mask = activeTool === 'wand'
        ? createFuzzySelection(imgData.data, w, h, lx, ly, wandTolerance)
        : createColorSelection(imgData.data, w, h, imgData.data[i0], imgData.data[i0 + 1], imgData.data[i0 + 2], wandTolerance);
      if (activeTool === 'wand' && e.altKey) {
        pushUndo();
        for (let p = 0; p < mask.data.length; p++) if (mask.data[p] > 0) imgData.data[p * 4 + 3] = 0;
        layer.canvas.getContext('2d')!.putImageData(imgData, 0, 0); showToast('Zone détourée !');
      } else {
        setSelection(shiftSelection(mask, -layer.x, -layer.y, docW, docH), activeTool === 'wand' ? 'Sélection Baguette créée !' : 'Sélection par couleur active !');
      }
      renderComposite(); return;
    }
    if (activeTool === 'bucket') {
      pushUndo(); growLayerToDoc(layer);
      const [r, g, b] = hexToRgba(paintColor(layer)), tc = getPaintTargetCanvas(layer);
      const sx = Math.min(docW - 1, Math.floor(pt.x)) - layer.x, sy = Math.min(docH - 1, Math.floor(pt.y)) - layer.y;
      editRegion(layer, 0, 0, tc.width, tc.height, (d, w, h) => applyFloodFill(d, w, h, sx, sy, [r, g, b], brushOpacity / 100, wandTolerance + 8));
      renderComposite(); updateHistogramUI(); return;
    }
    if (activeTool === 'text') { void addTextLayer(pt.x, pt.y); return; }
    if (activeTool === 'spotHeal') { pushUndo(); applySpotHeal(layer, pt.x, pt.y); renderComposite(); updateHistogramUI(); return; }

    isDown = true; startPt = pt; lastPt = pt;
    if (activeTool === 'move') dragLayerOrigin = { x: layer.x, y: layer.y };
    else if (activeTool === 'selRect' || activeTool === 'selEllipse') previewSelRect = { x: pt.x, y: pt.y, w: 0, h: 0 };
    else if (activeTool === 'lasso') lassoPoints = [pt];
    else if (activeTool === 'brush' || activeTool === 'pencil' || activeTool === 'airbrush' || activeTool === 'eraser') { beginStroke(layer); paintBrushStroke(layer, pt.x, pt.y, pt.x + 0.1, pt.y + 0.1, activeTool); renderComposite(); }
    else if (activeTool === 'dodge' || activeTool === 'burn') { pushUndo(); applyDodgeBurnAt(layer, pt.x, pt.y, activeTool === 'dodge'); renderComposite(); }
    else if (activeTool === 'liquify' || activeTool === 'smudge') pushUndo();
    else if (activeTool === 'sponge') { pushUndo(); applySpongeStamp(layer, pt.x, pt.y, !e.altKey); renderComposite(); }
    else if (activeTool === 'blur') { pushUndo(); applyLocalBlurAt(layer, pt.x, pt.y); renderComposite(); }
    else if (activeTool === 'clone') {
      if (!cloneSrc) { showToast('Alt+Clic d’abord sur la zone source !'); isDown = false; return; }
      beginClone(layer); cloneOffset = { dx: Math.round(cloneSrc.x - pt.x), dy: Math.round(cloneSrc.y - pt.y) }; applyCloneMove(layer, pt.x, pt.y, pt.x, pt.y); renderComposite();
    } else if (activeTool === 'gradient') previewGrad = { x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y };
    else if (activeTool === 'crop') cropRect = { x: pt.x, y: pt.y, w: 0, h: 0 };
    else if (activeTool === 'rect' || activeTool === 'circle' || activeTool === 'arrow') previewShape = { x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y };
  });

  // Tools that may go past the edge: clamping them would draw along the border.
  const FREE_TOOLS: ToolId[] = ['move', 'brush', 'pencil', 'airbrush', 'eraser', 'dodge', 'burn', 'liquify', 'sponge', 'smudge', 'blur', 'clone'];
  window.addEventListener('mousemove', (e) => {
    if (!isDown) return;
    const pt = canvasCoords(e, !FREE_TOOLS.includes(activeTool)), layer = getActiveLayer(); if (!layer) return;
    if (activeTool === 'move') {
      const nx = Math.round(dragLayerOrigin.x + (pt.x - startPt.x)), ny = Math.round(dragLayerOrigin.y + (pt.y - startPt.y));
      if (nx === layer.x && ny === layer.y) return;
      beginGesture(); layer.x = nx; layer.y = ny;
    }
    else if (activeTool === 'selRect' || activeTool === 'selEllipse') previewSelRect = { x: Math.min(startPt.x, pt.x), y: Math.min(startPt.y, pt.y), w: Math.abs(pt.x - startPt.x), h: Math.abs(pt.y - startPt.y) };
    else if (activeTool === 'lasso') lassoPoints.push(pt);
    else if (activeTool === 'brush' || activeTool === 'pencil' || activeTool === 'airbrush' || activeTool === 'eraser') paintBrushStroke(layer, lastPt.x, lastPt.y, pt.x, pt.y, activeTool);
    else if (activeTool === 'dodge' || activeTool === 'burn') applyDodgeBurnAt(layer, pt.x, pt.y, activeTool === 'dodge');
    else if (activeTool === 'liquify') applyLiquifyMove(layer, lastPt.x, lastPt.y, pt.x, pt.y);
    else if (activeTool === 'sponge') applySpongeStamp(layer, pt.x, pt.y, !e.altKey);
    else if (activeTool === 'smudge') applySmudgeMove(layer, lastPt.x, lastPt.y, pt.x, pt.y);
    else if (activeTool === 'blur') applyLocalBlurAt(layer, pt.x, pt.y);
    else if (activeTool === 'clone') applyCloneMove(layer, lastPt.x, lastPt.y, pt.x, pt.y);
    else if (activeTool === 'gradient') previewGrad = { x1: startPt.x, y1: startPt.y, x2: pt.x, y2: pt.y };
    else if (activeTool === 'crop') cropRect = rectFrom(startPt.x, startPt.y, pt.x, pt.y, ratioValue($<HTMLSelectElement>('#pvCropRatio').value, docW, docH), docW, docH);
    else if (activeTool === 'rect' || activeTool === 'circle' || activeTool === 'arrow') previewShape = { x1: startPt.x, y1: startPt.y, x2: pt.x, y2: pt.y };
    lastPt = pt;
    requestRender();
  });

  window.addEventListener('mouseup', () => {
    if (!isDown) return; isDown = false;
    endStroke();
    const layer = getActiveLayer();
    if ((activeTool === 'selRect' || activeTool === 'selEllipse') && previewSelRect) {
      const p = previewSelRect; previewSelRect = null;
      setSelection(p.w > 3 && p.h > 3 ? (activeTool === 'selEllipse' ? createEllipseSelection : createRectSelection)(docW, docH, p.x, p.y, p.w, p.h) : null);
      renderComposite(); return;
    }
    if (activeTool === 'lasso') { const pts = lassoPoints; lassoPoints = []; if (pts.length >= 3) setSelection(createLassoSelection(docW, docH, pts)); renderComposite(); return; }
    if (activeTool === 'crop') { renderComposite(); return; }
    const commitBuffer = (opacity: number, draw: (c: CanvasRenderingContext2D, w: number, h: number) => void) => {
      pushUndo(); growLayerToDoc(layer!);
      const tc = getPaintTargetCanvas(layer!), buf = makeLayerCanvas(tc.width, tc.height);
      draw(buf.getContext('2d')!, tc.width, tc.height);
      blendPaint(layer!, buf, selectionAlpha(layer!), 0, 0, tc.width, tc.height, opacity);
    };
    if (activeTool === 'gradient' && previewGrad && layer) {
      const { x1, y1, x2, y2 } = previewGrad; previewGrad = null;
      const len = Math.hypot(x2 - x1, y2 - y1);
      if (len > 4) commitBuffer(brushOpacity / 100, (c, w, h) => {
        const ax = x1 - layer.x, ay = y1 - layer.y;
        const grd = gradMode === 'radial' ? c.createRadialGradient(ax, ay, 0, ax, ay, Math.max(10, len)) : c.createLinearGradient(ax, ay, x2 - layer.x, y2 - layer.y);
        grd.addColorStop(0, paintColor(layer)); grd.addColorStop(1, paintColor(layer, bgColor)); c.fillStyle = grd; c.fillRect(0, 0, w, h);
      });
    }
    if (previewShape && layer) {
      const s = previewShape; previewShape = null;
      if (Math.hypot(s.x2 - s.x1, s.y2 - s.y1) > 3) commitBuffer(1, (c) => drawShapeOnCtx(c, activeTool, s.x1 - layer.x, s.y1 - layer.y, s.x2 - layer.x, s.y2 - layer.y, paintColor(layer)));
    }
    endGesture();
    renderComposite(); updateHistogramUI();
  });

  type TransformKind = 'rotL' | 'rotR' | 'flipH' | 'flipV';
  function transformCanvas(c: HTMLCanvasElement, kind: TransformKind): HTMLCanvasElement {
    const turn = kind === 'rotL' || kind === 'rotR';
    const nc = makeLayerCanvas(turn ? c.height : c.width, turn ? c.width : c.height), nctx = nc.getContext('2d')!;
    if (kind === 'rotL') { nctx.translate(0, nc.height); nctx.rotate(-Math.PI / 2); }
    else if (kind === 'rotR') { nctx.translate(nc.width, 0); nctx.rotate(Math.PI / 2); }
    else if (kind === 'flipH') { nctx.translate(nc.width, 0); nctx.scale(-1, 1); }
    else { nctx.translate(0, nc.height); nctx.scale(1, -1); }
    nctx.drawImage(c, 0, 0);
    return nc;
  }

  function transformAllLayers(kind: TransformKind) {
    if (!layers.length) return;
    commitLiveSession(); pushUndo(false);
    for (const l of layers) {
      const { x, y } = l, right = docW - x - l.canvas.width, bottom = docH - y - l.canvas.height;
      l.canvas = transformCanvas(l.canvas, kind); l.text = undefined;
      if (l.maskCanvas) l.maskCanvas = transformCanvas(l.maskCanvas, kind);
      if (kind === 'rotL') { l.x = y; l.y = right; } else if (kind === 'rotR') { l.x = bottom; l.y = x; }
      else if (kind === 'flipH') l.x = right; else l.y = bottom;
    }
    if (baseOriginalCanvas) baseOriginalCanvas = transformCanvas(baseOriginalCanvas, kind);
    if (kind === 'rotL' || kind === 'rotR') [docW, docH] = [docH, docW];
    selectionMask = null; cropRect = null; cloneSrc = null; updateSelectionUi();
    syncOutputSize();
    renderComposite(); updateHistogramUI();
  }

  $('#pvApplyCropBtn').addEventListener('click', () => {
    if (!cropRect || cropRect.w < 12 || cropRect.h < 12) return showToast('Tracez d’abord un rectangle.');
    const ox = Math.round(cropRect.x), oy = Math.round(cropRect.y);
    const nw = Math.min(docW, Math.round(cropRect.x + cropRect.w)) - ox, nh = Math.min(docH, Math.round(cropRect.y + cropRect.h)) - oy;
    commitLiveSession(); pushUndo(false);
    const cut = (c: HTMLCanvasElement, x: number, y: number, fill = '') => {
      const nc = makeLayerCanvas(nw, nh), nctx = nc.getContext('2d')!;
      if (fill) { nctx.fillStyle = fill; nctx.fillRect(0, 0, nw, nh); }
      nctx.drawImage(c, x - ox, y - oy);
      return nc;
    };
    for (const l of layers) {
      l.canvas = cut(l.canvas, l.x, l.y);
      if (l.maskCanvas) l.maskCanvas = cut(l.maskCanvas, l.x, l.y, '#ffffff');
      if (l.text) l.text = { ...l.text, x: l.text.x + l.x - ox, y: l.text.y + l.y - oy };
      l.x = 0; l.y = 0;
    }
    if (baseOriginalCanvas) baseOriginalCanvas = cut(baseOriginalCanvas, 0, 0);
    docW = nw; docH = nh; selectionMask = null; cloneSrc = null; updateSelectionUi();
    syncOutputSize();
    setTool('move'); updateHistogramUI(); showToast(`Image recadrée à ${docW} × ${docH} px`);
  });

  let warping = false;
  async function correctPerspective() {
    if (!docW || !layers.length || warping) return;
    commitLiveSession();
    const seq = openSeq, rev = docRev, whole = makeLayerCanvas(docW, docH);
    renderComposite(whole, false);
    const quad = await askPerspective(whole);
    if (!quad || seq !== openSeq || rev !== docRev) return;
    warping = true;
    let stop = false;
    const dlg = openPhotoDialog('<strong>Correction de la perspective…</strong><progress max="1" value="0" style="width:100%;margin-top:10px"></progress><div style="text-align:right;margin-top:10px"><button class="t-btn" data-stop>Annuler</button></div>', { width: 360, onClose: () => { stop = true; } });
    dlg.$('[data-stop]').addEventListener('click', () => dlg.close());
    try {
      const jobs = layers.length + layers.filter((l) => l.maskCanvas).length + (baseOriginalCanvas ? 1 : 0);
      let done = 0;
      const warp = async (c: HTMLCanvasElement, x: number, y: number, fill = '') => {
        const page = makeLayerCanvas(docW, docH), pctx = page.getContext('2d')!;
        if (fill) { pctx.fillStyle = fill; pctx.fillRect(0, 0, docW, docH); }
        pctx.drawImage(c, x, y);
        const out = await warpCanvas(page, quad, (p) => { const bar = dlg.el.querySelector('progress'); if (bar) bar.value = (done + p) / jobs; }, () => stop);
        done++;
        return out;
      };
      const results: { canvas: HTMLCanvasElement; mask?: HTMLCanvasElement }[] = [];
      for (const l of layers) {
        const c = await warp(l.canvas, l.x, l.y), m = c && l.maskCanvas ? await warp(l.maskCanvas, l.x, l.y, '#ffffff') : undefined;
        if (!c || m === null) return;
        results.push({ canvas: c, mask: m });
      }
      const original = baseOriginalCanvas ? await warp(baseOriginalCanvas, 0, 0) : null;
      if (stop || seq !== openSeq || rev !== docRev) return;
      pushUndo(false);
      layers.forEach((l, i) => { l.canvas = results[i].canvas; if (results[i].mask) l.maskCanvas = results[i].mask; l.x = 0; l.y = 0; l.text = undefined; });
      baseOriginalCanvas = original;
      const size = warpedSize(quad, docW * docH * 1.5);
      docW = size.w; docH = size.h;
      selectionMask = null; cropRect = null; cloneSrc = null; updateSelectionUi();
      syncOutputSize(); renderLayersPanel(); renderComposite(); updateHistogramUI();
      showToast(`Perspective corrigée : ${docW} × ${docH} px`);
    } catch (e: any) {
      showToast('Correction impossible : ' + (e?.message || e));
    } finally {
      warping = false; dlg.close();
    }
  }
  $('#pvPerspBtn').addEventListener('click', () => void correctPerspective());
  $('#pvCancelCropBtn').addEventListener('click', () => { cropRect = null; setTool('move'); });

  root.querySelectorAll<HTMLButtonElement>('.ps-tbtn').forEach((b) => b.addEventListener('click', () => setTool((b.dataset.tool || 'brush') as ToolId)));
  $('#psColor').addEventListener('input', (e) => { brushColor = (e.target as HTMLInputElement).value; });
  $('#psBgColor').addEventListener('input', (e) => { bgColor = (e.target as HTMLInputElement).value; });
  $('#psSwapColorsBtn').addEventListener('click', () => { const tmp = brushColor; brushColor = bgColor; bgColor = tmp; $<HTMLInputElement>('#psColor').value = brushColor; $<HTMLInputElement>('#psBgColor').value = bgColor; });
  $('#psSize').addEventListener('input', (e) => { brushSize = Number((e.target as HTMLInputElement).value); $('#psSizeVal').textContent = String(brushSize); });
  $('#psOpacity').addEventListener('input', (e) => { brushOpacity = Number((e.target as HTMLInputElement).value); $('#psOpacityVal').textContent = `${brushOpacity}%`; });
  $('#psHardness').addEventListener('input', (e) => { brushHardness = Number((e.target as HTMLInputElement).value); });
  $('#psTol').addEventListener('input', (e) => { wandTolerance = Number((e.target as HTMLInputElement).value); });
  $('#psGradMode').addEventListener('change', (e) => { gradMode = (e.target as HTMLSelectElement).value as 'linear' | 'radial'; });
  $('#psShapeFill').addEventListener('change', (e) => { shapeFilled = (e.target as HTMLInputElement).checked; });
  $('#psTextStyle').addEventListener('change', (e) => { textStyle = (e.target as HTMLSelectElement).value as any; });
  $('#psTextSz').addEventListener('input', (e) => { textSize = Number((e.target as HTMLInputElement).value); $('#psTextSzVal').textContent = `${textSize}px`; });
  $('#pvGridBtn').addEventListener('click', () => { showGrid = !showGrid; renderComposite(); });

  const runAutoCutout = () => applyGimpFilterToActiveLayer((d, w, h) => applyAutoBackgroundRemove(d, w, h, wandTolerance + 6), 'Détourage automatique');
  $('#psAutoCutoutTopBtn').addEventListener('click', runAutoCutout);
  $('#psAutoCutoutPaneBtn').addEventListener('click', runAutoCutout);

  $('#psSelGrowBtn').addEventListener('click', () => { if (selectionMask) { selectionMask = growSelection(selectionMask, 3); updateSelectionUi(); renderComposite(); } });
  $('#psSelInvBtn').addEventListener('click', () => { if (selectionMask) { setSelection(invertSelection(selectionMask)); renderComposite(); } });
  $('#psSelFeatherBtn').addEventListener('click', () => { if (selectionMask) { selectionMask = featherSelection(selectionMask, 6); renderComposite(); showToast('Contours adoucis (6px).'); } });
  $('#psSelDelBtn').addEventListener('click', () => {
    commitLiveSession();
    const l = getActiveLayer(), sel = l && layerSelection(l); if (!l || !sel) return;
    if (!boundsOf(sel)) return showToast('La sélection est en dehors du calque actif.');
    pushUndo();
    const lctx = l.canvas.getContext('2d')!, img = lctx.getImageData(0, 0, l.canvas.width, l.canvas.height);
    for (let p = 0; p < sel.data.length; p++) if (sel.data[p] > 0) img.data[p * 4 + 3] = Math.round(img.data[p * 4 + 3] * (1 - sel.data[p] / 255));
    lctx.putImageData(img, 0, 0); renderComposite(); updateHistogramUI();
  });
  $('#psSelClearBtn').addEventListener('click', () => { selectionMask = null; updateSelectionUi(); renderComposite(); });

  // ALL STUDIO ADJUSTMENTS UPDATE LIVE ON INPUT!
  $('#psLiveResetAllBtn').addEventListener('click', () => {
    cancelAnimationFrame(liveRaf); liveRaf = 0;
    if (liveSession) {
      const l = getActiveLayer();
      if (l && liveSession.layerId === l.id) {
        l.canvas.getContext('2d')!.putImageData(liveSession.baseData, 0, 0);
        renderComposite(); updateHistogramUI();
      }
      liveSession = null;
    }
    resetStudioLiveControlsUi();
    showToast('Réglages remis à zéro.');
  });

  ['#grTemp', '#grVib', '#grClar', '#grShd', '#grHgl', '#ghH', '#ghS', '#ghL', '#glBlk', '#glGam', '#glWht', '#gcLow', '#gcMid', '#gcHigh', '#gbCR', '#gbMG', '#gbYB', '#gtRot', '#gtScl', '#gtSkew'].forEach((id) => {
    root.querySelector<HTMLInputElement>(id)?.addEventListener('input', () => {
      $('#grTempVal').textContent = $<HTMLInputElement>('#grTemp').value;
      $('#grVibVal').textContent = $<HTMLInputElement>('#grVib').value;
      $('#grClarVal').textContent = $<HTMLInputElement>('#grClar').value;
      $('#grShdVal').textContent = $<HTMLInputElement>('#grShd').value;
      $('#grHglVal').textContent = $<HTMLInputElement>('#grHgl').value;
      $('#glBlkVal').textContent = $<HTMLInputElement>('#glBlk').value;
      $('#glGamVal').textContent = Number($<HTMLInputElement>('#glGam').value).toFixed(2);
      $('#glWhtVal').textContent = $<HTMLInputElement>('#glWht').value;
      $('#gtRotVal').textContent = `${$<HTMLInputElement>('#gtRot').value}°`;
      $('#gtSclVal').textContent = `${$<HTMLInputElement>('#gtScl').value}%`;
      curveLowY = Number($<HTMLInputElement>('#gcLow').value);
      curveMidY = Number($<HTMLInputElement>('#gcMid').value);
      curveHighY = Number($<HTMLInputElement>('#gcHigh').value);
      drawCurvePreview();
      scheduleLiveUpdate();
    });
  });
  ['#ghRange', '#gcChan', '#gbRange'].forEach((id) => {
    root.querySelector<HTMLSelectElement>(id)?.addEventListener('change', scheduleLiveUpdate);
  });

  $('#gcResetBtn').addEventListener('click', () => {
    curveLowY = 64; curveMidY = 128; curveHighY = 192;
    $<HTMLInputElement>('#gcLow').value = '64'; $<HTMLInputElement>('#gcMid').value = '128'; $<HTMLInputElement>('#gcHigh').value = '192';
    drawCurvePreview(); scheduleLiveUpdate();
  });

  (() => {
    const cc = $<HTMLCanvasElement>('#gimpCurveCanvas');
    let dragPt: 'low' | 'mid' | 'high' | null = null;
    const updCurveDrag = (ev: MouseEvent) => {
      if (!dragPt) return;
      const r = cc.getBoundingClientRect(), val = Math.max(0, Math.min(255, Math.round((1 - (ev.clientY - r.top) / r.height) * 255)));
      if (dragPt === 'low') { curveLowY = val; $<HTMLInputElement>('#gcLow').value = String(val); }
      else if (dragPt === 'mid') { curveMidY = val; $<HTMLInputElement>('#gcMid').value = String(val); }
      else { curveHighY = val; $<HTMLInputElement>('#gcHigh').value = String(val); }
      drawCurvePreview();
      scheduleLiveUpdate();
    };
    cc.addEventListener('mousedown', (ev) => { const r = cc.getBoundingClientRect(), rx = (ev.clientX - r.left) / r.width; dragPt = rx < 0.37 ? 'low' : rx < 0.63 ? 'mid' : 'high'; updCurveDrag(ev); });
    window.addEventListener('mousemove', updCurveDrag);
    window.addEventListener('mouseup', () => { dragPt = null; });
  })();

  /** Box around what is actually drawn on the layer (its canvas is usually as large as the document). */
  function contentBounds(l: Layer) {
    const b = getAlphaBounds(l.canvas.getContext('2d')!.getImageData(0, 0, l.canvas.width, l.canvas.height).data, l.canvas.width, l.canvas.height);
    if (!b) showToast('Ce calque est vide.');
    return b;
  }
  $('#gtCenterBtn').addEventListener('click', () => {
    commitLiveSession();
    const l = getActiveLayer(), b = l && contentBounds(l); if (!l || !b) return;
    pushUndo(false); l.x = Math.round((docW - b.w) / 2 - b.x); l.y = Math.round((docH - b.h) / 2 - b.y); renderComposite();
  });
  $('#gtFitCanvasBtn').addEventListener('click', () => {
    commitLiveSession();
    const l = getActiveLayer(), b = l && contentBounds(l); if (!l || !b) return;
    pushUndo(false);
    const k = Math.min(docW / b.w, docH / b.h), dw = Math.round(b.w * k), dh = Math.round(b.h * k);
    const fit = (c: HTMLCanvasElement, fill = '') => {
      const nc = makeLayerCanvas(docW, docH), nctx = nc.getContext('2d')!;
      if (fill) { nctx.fillStyle = fill; nctx.fillRect(0, 0, docW, docH); }
      nctx.imageSmoothingQuality = 'high';
      nctx.drawImage(c, b.x, b.y, b.w, b.h, Math.round((docW - dw) / 2), Math.round((docH - dh) / 2), dw, dh);
      return nc;
    };
    l.canvas = fit(l.canvas); if (l.maskCanvas) l.maskCanvas = fit(l.maskCanvas, '#ffffff');
    l.x = 0; l.y = 0; l.text = undefined; renderComposite();
  });

  root.querySelectorAll<HTMLButtonElement>('[data-gflt]').forEach((b) => {
    b.addEventListener('click', () => {
      const f = b.dataset.gflt!;
      if (f === 'hdrlook') applyGimpFilterToActiveLayer((d, w, h, sel) => applyHdrLook(d, w, h, sel), 'Effet HDR (simulé)');
      else if (f === 'gblur') applyGimpFilterToActiveLayer((d, w, h, sel) => applyGaussianBlur(d, w, h, 3, sel), 'Flou Gaussien');
      else if (f === 'motion') applyGimpFilterToActiveLayer((d, w, h, sel) => applyMotionBlur(d, w, h, 14, 0, sel), 'Flou directionnel');
      else if (f === 'radial') applyGimpFilterToActiveLayer((d, w, h, sel) => applyRadialBlur(d, w, h, 12, sel), 'Flou Radial');
      else if (f === 'sharpen') applyGimpFilterToActiveLayer((d, w, h, sel) => applyUnsharpMask(d, w, h, 1.3, 2, sel), 'Netteté');
      else if (f === 'highpass') applyGimpFilterToActiveLayer((d, w, h, sel) => applyHighPass(d, w, h, 4, sel), 'Passe-Haut');
      else if (f === 'bloom') applyGimpFilterToActiveLayer((d, w, h, sel) => applyBloomGlow(d, w, h, 0.55, sel), 'Bloom / Lueur');
      else if (f === 'oil') applyGimpFilterToActiveLayer((d, w, h, sel) => applyOilPaint(d, w, h, 3, sel), 'Peinture Huile');
      else if (f === 'halftone') applyGimpFilterToActiveLayer((d, w, h, sel) => applyHalftone(d, w, h, 8, sel), 'Trame Halftone');
      else if (f === 'chroma') applyGimpFilterToActiveLayer((d, w, h, sel) => applyChromaticAberration(d, w, h, 6, sel), 'Aberration chromatique');
      else if (f === 'emboss') applyGimpFilterToActiveLayer((d, w, h, sel) => applyEmboss(d, w, h, sel), 'Estampage / Relief');
      else if (f === 'edge') applyGimpFilterToActiveLayer((d, w, h, sel) => applyEdgeDetect(d, w, h, sel), 'Contours Sobel');
      else if (f === 'pixelate') applyGimpFilterToActiveLayer((d, w, h, sel) => applyPixelate(d, w, h, 12, sel), 'Pixelliser');
      else if (f === 'noise') applyGimpFilterToActiveLayer((d, _w, _h, sel) => applyNoise(d, 26, true, sel), 'Grain / Bruit');
      else if (f === 'posterize') applyGimpFilterToActiveLayer((d, _w, _h, sel) => applyPosterize(d, 5, sel), 'Postériser');
      else if (f === 'threshold') applyGimpFilterToActiveLayer((d, _w, _h, sel) => applyThreshold(d, 128, sel), 'Seuil N&B');
      else if (f === 'desat') applyGimpFilterToActiveLayer((d, _w, _h, sel) => applyDesaturate(d, 'luminance', sel), 'Désaturer');
      else if (f === 'invert') applyGimpFilterToActiveLayer((d, _w, _h, sel) => applyInvert(d, sel), 'Inverser');
    });
  });

  $('#psAddMaskBtn').addEventListener('click', () => {
    commitLiveSession(); const l = getActiveLayer(); if (!l) return; pushUndo(false);
    const mc = makeLayerCanvas(l.canvas.width, l.canvas.height), mctx = mc.getContext('2d')!;
    mctx.fillStyle = '#ffffff'; mctx.fillRect(0, 0, mc.width, mc.height);
    const sel = layerSelection(l);
    if (sel) {
      const img = mctx.getImageData(0, 0, mc.width, mc.height);
      for (let p = 0; p < sel.data.length; p++) { const v = sel.data[p]; img.data[p * 4] = v; img.data[p * 4 + 1] = v; img.data[p * 4 + 2] = v; }
      mctx.putImageData(img, 0, 0);
    }
    l.maskCanvas = mc; l.maskEnabled = true; l.editingMask = true;
    brushColor = '#000000'; $<HTMLInputElement>('#psColor').value = '#000000';
    renderLayersPanel(); renderComposite(); showToast('Masque créé ! Peignez en noir pour masquer, blanc pour révéler.');
  });
  $('#psApplyMaskBtn').addEventListener('click', () => {
    commitLiveSession();
    const l = getActiveLayer(); if (!l || !l.maskCanvas) return; pushUndo(false);
    // Only the mask: shadow, outline and glow stay editable layer effects.
    l.canvas = bakeMask(l); l.maskCanvas = undefined; l.editingMask = false; l.text = undefined;
    renderLayersPanel(); renderComposite();
  });
  $('#psLockAlpha').addEventListener('change', (e) => { const l = getActiveLayer(); if (l) l.lockAlpha = (e.target as HTMLInputElement).checked; });
  $('#psEditMaskChk').addEventListener('change', (e) => { const l = getActiveLayer(); if (!l || !l.maskCanvas) return; l.editingMask = (e.target as HTMLInputElement).checked; renderLayersPanel(); });
  const updFx = (fn: (s: LayerStyleFx) => void) => { if (!getActiveLayer()) return; commitLiveSession(); beginGesture(); fn(getActiveLayer()!.styles); requestRender(); };

  $('#fxShadow').addEventListener('change', (e) => updFx((s) => { s.shadowEnabled = (e.target as HTMLInputElement).checked; }));
  $('#fxShadowCol').addEventListener('input', (e) => updFx((s) => { s.shadowColor = (e.target as HTMLInputElement).value; }));
  $('#fxStroke').addEventListener('change', (e) => updFx((s) => { s.strokeEnabled = (e.target as HTMLInputElement).checked; }));
  $('#fxStrokeCol').addEventListener('input', (e) => updFx((s) => { s.strokeColor = (e.target as HTMLInputElement).value; }));
  $('#fxGlow').addEventListener('change', (e) => updFx((s) => { s.glowEnabled = (e.target as HTMLInputElement).checked; }));
  $('#fxGlowCol').addEventListener('input', (e) => updFx((s) => { s.glowColor = (e.target as HTMLInputElement).value; }));
  ['#fxShadow', '#fxStroke', '#fxGlow', '#fxShadowCol', '#fxStrokeCol', '#fxGlowCol'].forEach((id) => $(id).addEventListener('change', endGesture));

  $('#psQuickTextBtn').addEventListener('click', () => { if (!docW) createBlankDoc(1280, 720, '#0f172a'); void addTextLayer(docW / 2, docH / 2); });
  $('#psEditTextBtn').addEventListener('click', () => void editTextLayer());
  root.querySelectorAll<HTMLButtonElement>('[data-tpl]').forEach((b) => b.addEventListener('click', () => { const [tw, th] = (b.dataset.tpl || '1400x1400').split('x').map(Number); void newDocByUser(tw, th); }));
  root.querySelectorAll<HTMLButtonElement>('[data-bggrad]').forEach((b) => {
    b.addEventListener('click', () => {
      if (!docW) createBlankDoc(1280, 720, '#0f172a'); commitLiveSession(); pushUndo(false);
      const cols = (b.dataset.bggrad || '#0f172a,#4f46e5,#06b6d4').split(','), c = makeLayerCanvas(docW, docH), lctx = c.getContext('2d')!;
      const g = lctx.createLinearGradient(0, 0, docW, docH); g.addColorStop(0, cols[0]); g.addColorStop(0.55, cols[1] || cols[0]); g.addColorStop(1, cols[2] || cols[1] || cols[0]);
      lctx.fillStyle = g; lctx.fillRect(0, 0, docW, docH); layerSeq++;
      const nl: Layer = { id: 'l_' + layerSeq, name: '🌈 Fond dégradé', canvas: c, maskEnabled: true, editingMask: false, lockAlpha: false, locked: false, styles: defaultLayerStyle(), x: 0, y: 0, visible: true, opacity: 100, blend: 'source-over' };
      layers.unshift(nl); activeLayerId = nl.id; renderLayersPanel(); renderComposite(); updateHistogramUI();
    });
  });
  root.querySelectorAll<HTMLButtonElement>('[data-sticker]').forEach((b) => b.addEventListener('click', () => { if (!docW) createBlankDoc(1280, 720, '#0f172a'); addStickerLayer(b.dataset.sticker || '⭐'); }));

  root.querySelectorAll<HTMLButtonElement>('.ps-tab').forEach((b) => {
    b.addEventListener('click', () => {
      root.querySelectorAll<HTMLButtonElement>('.ps-tab').forEach((x) => x.classList.remove('active')); b.classList.add('active');
      const t = b.dataset.ptab || 'gimp';
      $('#psPaneGimp').style.display = t === 'gimp' ? 'flex' : 'none'; $('#psPaneLayers').style.display = t === 'layers' ? 'flex' : 'none';
      $('#psPaneDesign').style.display = t === 'design' ? 'flex' : 'none'; $('#psPaneAdjust').style.display = t === 'adjust' ? 'flex' : 'none';
      $('#psPaneExport').style.display = t === 'export' ? 'flex' : 'none';
      if (t === 'gimp') { updateHistogramUI(); drawCurvePreview(); }
      if (t === 'export') updateExportEstimate();
    });
  });

  $('#psAddLayerBtn').addEventListener('click', () => { commitLiveSession(); if (!docW) createBlankDoc(1280, 720, '#ffffff'); pushUndo(false); layerSeq++; const nl: Layer = { id: 'l_' + layerSeq, name: `Calque ${layerSeq}`, canvas: makeLayerCanvas(docW, docH), maskEnabled: true, editingMask: false, lockAlpha: false, locked: false, styles: defaultLayerStyle(), x: 0, y: 0, visible: true, opacity: 100, blend: 'source-over' }; layers.push(nl); activeLayerId = nl.id; renderLayersPanel(); });
  $('#psImportImgLayerBtn').addEventListener('click', async () => {
    const im = new Image();
    let pic: CanvasImageSource = im, iw = 0, ih = 0;
    let f: FileReadDto;
    try {
      const picked = await rustApi.pickFile([{ name: 'Images', extensions: OPEN_EXTS }]); if (!picked.length) return;
      f = await rustApi.readFileDirect(picked[0]);
      if (lrCtrl && DECODED_EXT.test(f.name)) { const c = await lrCtrl.decodeFile(f.path, f.name); pic = c; iw = c.width; ih = c.height; }
      else {
      if (!f.base64) throw new Error('fichier vide ou trop volumineux (plus de 80 Mo).');
      await new Promise<void>((res, rej) => { im.onload = () => res(); im.onerror = () => rej(new Error('image illisible.')); im.src = `data:${extToMime(f.name)};base64,${f.base64}`; });
        iw = im.naturalWidth; ih = im.naturalHeight;
      }
    } catch (e: any) { return showToast('Import impossible : ' + (e?.message || e)); }
    commitLiveSession(); if (!docW) createBlankDoc(1280, 720, '#ffffff');
    pushUndo(false); layerSeq++;
    const lc = makeLayerCanvas(docW, docH), scale = Math.min(1, (docW * 0.65) / iw, (docH * 0.65) / ih);
    const dw = Math.round(iw * scale), dh = Math.round(ih * scale);
    lc.getContext('2d')!.imageSmoothingQuality = 'high';
    lc.getContext('2d')!.drawImage(pic, Math.round((docW - dw) / 2), Math.round((docH - dh) / 2), dw, dh);
    const nl: Layer = { id: 'l_' + layerSeq, name: `🖼️ ${f.name.slice(0, 16)}`, canvas: lc, maskEnabled: true, editingMask: false, lockAlpha: false, locked: false, styles: defaultLayerStyle(), x: 0, y: 0, visible: true, opacity: 100, blend: 'source-over' };
    layers.push(nl); activeLayerId = nl.id; renderLayersPanel(); renderComposite(); setTool('move');
  });
  $('#psDupLayerBtn').addEventListener('click', () => { commitLiveSession(); const l = getActiveLayer(); if (!l) return; pushUndo(false); layerSeq++; const copy: Layer = { ...l, id: 'l_' + layerSeq, name: `${l.name} (copie)`, canvas: cloneCanvas(l.canvas), maskCanvas: l.maskCanvas && cloneCanvas(l.maskCanvas), styles: { ...l.styles }, x: l.x + 16, y: l.y + 16 }; layers.push(copy); activeLayerId = copy.id; renderLayersPanel(); renderComposite(); });
  $('#psMergeDownBtn').addEventListener('click', () => {
    commitLiveSession(); const idx = layers.findIndex((x) => x.id === activeLayerId); if (idx <= 0) return showToast('Aucun calque en dessous.');
    const top = layers[idx], bot = layers[idx - 1];
    if (!top.visible || !bot.visible) return showToast('Affichez les deux calques avant de les fusionner.');
    pushUndo(false);
    // Bake both as they look (position, opacity, mask, effects); the result keeps the blend mode of the lower one.
    const merged = makeLayerCanvas(docW, docH), mctx = merged.getContext('2d')!;
    drawLayer(mctx, bot, 'source-over'); drawLayer(mctx, top);
    bot.canvas = merged; bot.maskCanvas = undefined; bot.editingMask = false; bot.styles = defaultLayerStyle();
    bot.x = 0; bot.y = 0; bot.opacity = 100; bot.text = undefined;
    layers.splice(idx, 1); activeLayerId = bot.id; renderLayersPanel(); renderComposite();
  });
  $('#psFlattenBtn').addEventListener('click', () => {
    commitLiveSession(); if (layers.length <= 1) return; pushUndo(false);
    const flat = makeLayerCanvas(docW, docH); renderComposite(flat, false);
    layers = [{ id: 'l_flat', name: 'Image aplatie', canvas: flat, maskEnabled: true, editingMask: false, lockAlpha: false, locked: false, styles: defaultLayerStyle(), x: 0, y: 0, visible: true, opacity: 100, blend: 'source-over' }];
    activeLayerId = 'l_flat'; resetGlobalAdj(); renderLayersPanel(); renderComposite();
  });
  blendSel.addEventListener('change', () => { commitLiveSession(); const l = getActiveLayer(); if (l) { pushUndo(false); l.blend = blendSel.value as GlobalCompositeOperation; renderComposite(); } });
  $('#psLayerOp').addEventListener('input', (e) => { commitLiveSession(); const l = getActiveLayer(); if (l) { beginGesture(); l.opacity = Number((e.target as HTMLInputElement).value); $('#psLayerOpVal').textContent = `${l.opacity}%`; requestRender(); } });
  $('#psLayerOp').addEventListener('change', endGesture);

  /** `here`: into the file the project already has, without asking. */
  async function savePhotoProject(here = false) {
    if (!docW) return showToast('Aucun document ouvert.');
    commitLiveSession();
    try {
      const rev = docRev, id = docId, fileName = `${(currentName || 'montage').replace(/\.[^.]+$/, '')}.toolityy-img`;
      const json = serializeImgProject(await exportProjectObject());
      if (isTauriRuntime()) {
        let outPath = here && projectPath ? projectPath : await rustApi.saveFilePath(projectPath || fileName, [{ name: 'Projet photo Toolityy', extensions: ['toolityy-img'] }]);
        if (!outPath) return;
        if (!/\.toolityy-img$/i.test(outPath)) outPath += '.toolityy-img';
        await rustApi.writeBase64File(outPath, bytesToBase64(new TextEncoder().encode(json)));
        showToast(`Projet enregistré : ${outPath.split(/[\\/]/).pop()}`);
        if (id === docId) projectPath = outPath;
      } else {
        if (await downloadBlob(new Blob([json], { type: 'application/json' }), fileName) === false) return;
      }
      if (rev !== docRev || id !== docId) return;
      dirty = false;
      clearTimeout(autosaveTimer);
      await dropDraft(id).then(refreshRecoverButtons).catch(() => {});
    } catch (e: any) {
      showToast('Le projet n’a pas pu être enregistré : ' + (e?.message || e));
    }
  }
  async function pickPhoto() {
    const picked = await rustApi.pickFile([{ name: 'Photos & Projets Toolityy', extensions: [...OPEN_EXTS, 'toolityy-img'] }]);
    if (picked.length) await loadPath(picked[0], true);
  }
  async function step(delta: number) {
    if (siblings.length <= 1) return;
    // After an unreadable photo, continue from it rather than trying it again and again.
    const next = ((navIndex >= 0 ? navIndex : sibIndex) + delta + siblings.length) % siblings.length;
    if (!(await loadPath(siblings[next].path, false)) && loadFailed) navIndex = next;
  }

  $('#pvOpenBtn').addEventListener('click', pickPhoto); $('#pvEmptyOpenBtn').addEventListener('click', pickPhoto);
  $('#pvSaveProjBtn').addEventListener('click', () => void savePhotoProject()); $('#pvSaveProjBtn2').addEventListener('click', () => void savePhotoProject());
  const recoverAutosave = async () => {
    let drafts;
    try { drafts = await listDrafts(); } catch (e: any) { return showToast('Récupération impossible : ' + (e?.message || e)); }
    drafts = drafts.filter((d) => d.id !== docId || !docW);
    if (!drafts.length) return showToast('Aucun montage à récupérer.');
    const dlg = openPhotoDialog(`
      <h3 style="margin:0 0 6px;font-size:1rem">Montages à récupérer</h3>
      <div class="t-muted" style="font-size:0.78rem;margin-bottom:8px">Une copie automatique est gardée pour chaque image modifiée et non enregistrée comme projet (les 20 plus récentes).</div>
      ${drafts.map((d) => `<div data-draft="${esc(d.id)}" style="display:flex;gap:8px;align-items:center;padding:7px 0;border-top:1px solid var(--t-border)">
        <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis"><strong>${esc(d.name)}</strong><br><span class="t-muted" style="font-size:0.75rem">${esc(new Date(d.savedAt).toLocaleString('fr-FR'))} · ${d.width} × ${d.height} px</span></span>
        <button class="t-btn t-btn-primary t-btn-sm" data-take>Rouvrir</button><button class="t-btn t-btn-sm" data-drop title="Supprimer cette copie">🗑️</button></div>`).join('')}
      <div style="text-align:right;margin-top:10px"><button class="t-btn" data-close>Fermer</button></div>`);
    dlg.$('[data-close]').addEventListener('click', () => dlg.close());
    dlg.el.querySelectorAll<HTMLElement>('[data-draft]').forEach((row) => {
      const d = drafts.find((x) => x.id === row.dataset.draft)!;
      row.querySelector('[data-take]')!.addEventListener('click', async () => {
        if (!(await confirmDiscard())) return;
        try {
          const raw = await readDraft(d.id);
          if (!raw) throw new Error('cette copie est vide.');
          if (!(await loadProjectJson(raw, null))) return;
          // The next automatic copies go on in the same place.
          docId = d.id; projectPath = d.projectPath; dirty = true;
          dlg.close(); showToast('Montage récupéré. Enregistrez-le comme projet pour le garder.');
          void refreshRecoverButtons().catch(() => {});
        } catch (e: any) { showToast('Récupération impossible : ' + (e?.message || e)); }
      });
      row.querySelector('[data-drop]')!.addEventListener('click', async () => {
        if (!(await confirm(`Supprimer définitivement la copie automatique de « ${d.name} » ?`))) return;
        try { await dropDraft(d.id); row.remove(); await refreshRecoverButtons(); } catch (e: any) { showToast('Suppression impossible : ' + (e?.message || e)); }
      });
    });
  };
  $('#pvRecoverAutoBtn').addEventListener('click', recoverAutosave); $('#lrTopRecoverBtn').addEventListener('click', recoverAutosave);
  $('#pvNewDocBtn').addEventListener('click', () => newDocByUser()); $('#pvEmptyStudioBtn').addEventListener('click', () => newDocByUser());
  $('#pvEnterStudioBtn').addEventListener('click', () => setViewMode('studio')); $('#pvEnterStudioSideBtn').addEventListener('click', () => setViewMode('studio'));
  $('#pvExitStudioBtn').addEventListener('click', () => setViewMode('viewer'));
  $('#pvUndoBtn').addEventListener('click', doUndo); $('#pvRedoBtn').addEventListener('click', doRedo);
  $('#pvPrevBtn').addEventListener('click', () => step(-1)); $('#pvNextBtn').addEventListener('click', () => step(1));
  $('#pvArrowPrev').addEventListener('click', () => step(-1)); $('#pvArrowNext').addEventListener('click', () => step(1));
  $('#pvZoomIn').addEventListener('click', () => { fitMode = false; zoom = Math.min(6, zoom * 1.25); renderComposite(); });
  $('#pvZoomOut').addEventListener('click', () => { fitMode = false; zoom = Math.max(0.1, zoom / 1.25); renderComposite(); });
  $('#pvFitBtn').addEventListener('click', () => { fitMode = true; renderComposite(); });
  (() => {
    const area = $('#pvCanvasArea'), nc = $<HTMLCanvasElement>('#psNavCanvas');
    let navDragging = false;
    const panFromNav = (ev: MouseEvent) => {
      if (!docW || !docH) return;
      const r = nc.getBoundingClientRect();
      const scale = Math.min((nc.width - 8) / docW, (nc.height - 8) / docH);
      const dw = docW * scale, dh = docH * scale, ox = (nc.width - dw) / 2, oy = (nc.height - dh) / 2;
      const mx = ((ev.clientX - r.left) / r.width) * nc.width, my = ((ev.clientY - r.top) / r.height) * nc.height;
      const u = Math.max(0, Math.min(1, (mx - ox) / dw)), v = Math.max(0, Math.min(1, (my - oy) / dh));
      area.scrollLeft = Math.max(0, u * canvas.clientWidth - area.clientWidth / 2);
      area.scrollTop = Math.max(0, v * canvas.clientHeight - area.clientHeight / 2);
      updateNavigatorUi();
    };
    nc.addEventListener('mousedown', (ev) => { navDragging = true; panFromNav(ev); });
    window.addEventListener('mousemove', (ev) => { if (navDragging) panFromNav(ev); });
    window.addEventListener('mouseup', () => { navDragging = false; });
    area.addEventListener('scroll', updateNavigatorUi);
    area.addEventListener('wheel', (ev) => {
      if (!docW || !ev.ctrlKey) return;
      ev.preventDefault();
      fitMode = false;
      zoom = ev.deltaY < 0 ? Math.min(6, zoom * 1.15) : Math.max(0.12, zoom / 1.15);
      renderComposite();
    }, { passive: false });
    $('#psNavZoomRange').addEventListener('input', (e) => { fitMode = false; zoom = Number((e.target as HTMLInputElement).value) / 100; renderComposite(); });
    $('#psNavInBtn').addEventListener('click', () => { fitMode = false; zoom = Math.min(6, zoom * 1.25); renderComposite(); });
    $('#psNavOutBtn').addEventListener('click', () => { fitMode = false; zoom = Math.max(0.15, zoom / 1.25); renderComposite(); });
    $('#psNav100Btn').addEventListener('click', () => { fitMode = false; zoom = 1; renderComposite(); });
    $('#psNavFitBtn').addEventListener('click', () => { fitMode = true; renderComposite(); });
  })();
  $('#pvRotL').addEventListener('click', () => transformAllLayers('rotL')); $('#pvRotR').addEventListener('click', () => transformAllLayers('rotR'));
  $('#pvFlipH').addEventListener('click', () => transformAllLayers('flipH')); $('#pvFlipV').addEventListener('click', () => transformAllLayers('flipV'));
  const resetAdjByUser = () => { pushUndo(false); resetGlobalAdj(); };
  $('#pvResetAdjBtn').addEventListener('click', resetAdjByUser); $('#pvViewerResetBtn').addEventListener('click', resetAdjByUser);
  $('#pvViewerCropBtn').addEventListener('click', () => { setViewMode('studio'); setTool('crop'); });

  const cmp = $('#pvCompareBtn');
  cmp.addEventListener('mousedown', () => { showOriginal = true; renderComposite(); });
  cmp.addEventListener('mouseup', () => { showOriginal = false; renderComposite(); });
  cmp.addEventListener('mouseleave', () => { if (showOriginal) { showOriginal = false; renderComposite(); } });

  root.querySelectorAll<HTMLButtonElement>('[data-pp]').forEach((b) => b.addEventListener('click', () => { const p = PHOTO_PRESETS[b.dataset.pp || 'orig']; if (!p) return; pushUndo(false); if (b.dataset.pp === 'orig') invert = 0; brightness = p.bri; contrast = p.con; saturate = p.sat; sepia = p.sep; grayscale = p.gray; hue = p.hue; vignette = p.vig; blurPx = p.blur; syncSliders(); renderComposite(); }));
  const bindSlider = (id: string, setter: (v: number) => void) => root.querySelector<HTMLInputElement>(id)?.addEventListener('input', (e) => { beginGesture(); setter(Number((e.target as HTMLInputElement).value)); syncSliders(); requestRender(); });
  ['#pvBri', '#pvBriV', '#pvCon', '#pvConV', '#pvSat', '#pvSatV', '#pvSep', '#pvHue', '#pvVig', '#pvVigV', '#pvBlur'].forEach((id) => root.querySelector(id)?.addEventListener('change', endGesture));
  bindSlider('#pvBri', (v) => (brightness = v)); bindSlider('#pvBriV', (v) => (brightness = v)); bindSlider('#pvCon', (v) => (contrast = v)); bindSlider('#pvConV', (v) => (contrast = v));
  bindSlider('#pvSat', (v) => (saturate = v)); bindSlider('#pvSatV', (v) => (saturate = v)); bindSlider('#pvSep', (v) => (sepia = v)); bindSlider('#pvHue', (v) => (hue = v));
  bindSlider('#pvVig', (v) => (vignette = v)); bindSlider('#pvVigV', (v) => (vignette = v)); bindSlider('#pvBlur', (v) => (blurPx = v));
  $('#pvInv').addEventListener('change', (e) => { pushUndo(false); invert = (e.target as HTMLInputElement).checked ? 100 : 0; renderComposite(); });

  function updateExportEstimate() {
    if (!docW || !docH) return;
    const fmt = $<HTMLSelectElement>('#pvOutFmt').value;
    if (fmt === 'application/pdf') { $('#pvOutEstSize').textContent = 'PDF d’une page contenant l’image'; return; }

    const { tw, th } = outputSize();
    const est = fmt === 'image/png' ? tw * th * 1.4 : tw * th * 0.25 * exportQuality;
    $('#pvOutEstSize').textContent = `Poids estimé : ~${fmtBytes(Math.round(est))}`;
  }
  $('#pvOutFmt').addEventListener('change', () => {
    const vFmt = root.querySelector<HTMLSelectElement>('#pvViewerOutFmt');
    if (vFmt) vFmt.value = $<HTMLSelectElement>('#pvOutFmt').value;
    updateExportEstimate();
  });
  root.querySelector<HTMLSelectElement>('#pvViewerOutFmt')?.addEventListener('change', (e) => {
    $<HTMLSelectElement>('#pvOutFmt').value = (e.target as HTMLSelectElement).value;
    updateExportEstimate();
  });
  $('#pvOutQual').addEventListener('input', (e) => {
    exportQuality = Number((e.target as HTMLInputElement).value) / 100;
    $('#pvOutQualVal').textContent = `${Math.round(exportQuality * 100)}%`;
    const vq = root.querySelector<HTMLInputElement>('#pvViewerQual');
    const vqv = root.querySelector<HTMLElement>('#pvViewerQualVal');
    if (vq) vq.value = String(Math.round(exportQuality * 100));
    if (vqv) vqv.textContent = `${Math.round(exportQuality * 100)}%`;
    updateExportEstimate();
  });
  root.querySelector<HTMLInputElement>('#pvViewerQual')?.addEventListener('input', (e) => {
    exportQuality = Number((e.target as HTMLInputElement).value) / 100;
    const pct = Math.round(exportQuality * 100);
    $<HTMLInputElement>('#pvOutQual').value = String(pct);
    $('#pvOutQualVal').textContent = `${pct}%`;
    const vqv = root.querySelector<HTMLElement>('#pvViewerQualVal');
    if (vqv) vqv.textContent = `${pct}%`;
    updateExportEstimate();
  });

  $('#pvOutW').addEventListener('input', () => {
    const v = Number($<HTMLInputElement>('#pvOutW').value);
    if (v > 0 && docW && $<HTMLInputElement>('#pvOutLock').checked) $<HTMLInputElement>('#pvOutH').value = String(Math.max(1, Math.round((v * docH) / docW)));
    updateExportEstimate();
  });
  $('#pvOutH').addEventListener('input', () => {
    const v = Number($<HTMLInputElement>('#pvOutH').value);
    if (v > 0 && docH && $<HTMLInputElement>('#pvOutLock').checked) $<HTMLInputElement>('#pvOutW').value = String(Math.max(1, Math.round((v * docW) / docH)));
    updateExportEstimate();
  });

  function outputSize(): { tw: number; th: number } {
    const read = (id: string, fallback: number) => { const v = Math.round(Number($<HTMLInputElement>(id).value)); return v > 0 ? v : fallback; };
    return { tw: read('#pvOutW', docW), th: read('#pvOutH', docH) };
  }

  async function encodeDocument(mime: string): Promise<Blob> {
    const { tw, th } = outputSize();
    const full = makeLayerCanvas(docW, docH); renderComposite(full, false);
    const out = makeLayerCanvas(tw, th), octx = out.getContext('2d')!;
    const pdf = mime === 'application/pdf';
    // JPEG has no transparency: without a background it would come out black.
    if (pdf || mime === 'image/jpeg') { octx.fillStyle = '#ffffff'; octx.fillRect(0, 0, tw, th); }
    octx.imageSmoothingQuality = 'high';
    octx.drawImage(full, 0, 0, tw, th);
    const imgMime = pdf ? 'image/jpeg' : mime;
    const blob = await new Promise<Blob | null>((res) => out.toBlob(res, imgMime, exportQuality));
    if (!blob) throw new Error('image trop grande pour être encodée.');
    // An unknown format silently falls back to PNG.
    if (blob.type && blob.type !== imgMime) throw new Error(`ce système ne sait pas créer de fichier ${imgMime.replace('image/', '').toUpperCase()}.`);
    if (!pdf) {
      const path = currentPath;
      if (!$<HTMLInputElement>('#pvKeepExif').checked || !path || !/\.(jpe?g|png|webp)$/i.test(path)) return blob;
      const exif = readExif(base64ToBytes((await rustApi.readFileDirect(path)).base64 || ''), $<HTMLInputElement>('#pvKeepGps').checked);
      return exif ? new Blob([writeExif(new Uint8Array(await blob.arrayBuffer()), exif, tw, th) as BlobPart], { type: mime }) : blob;
    }
    const PDFLib = (window as any).PDFLib;
    if (!PDFLib) throw new Error('le module PDF n’est pas chargé.');
    const doc = await PDFLib.PDFDocument.create();
    const emb = await doc.embedJpg(await blob.arrayBuffer());
    const place = pdfPlacement(tw, th, $<HTMLSelectElement>('#pvPdfPage').value as PdfPage);
    doc.addPage(place.page).drawImage(emb, { x: place.x, y: place.y, width: place.width, height: place.height });
    return new Blob([await doc.save()], { type: 'application/pdf' });
  }

  async function exportDocument() {
    if (!docW || !docH) return showToast('Aucune image à enregistrer.');
    if (exporting) return;
    commitLiveSession();
    exporting = true;
    try {
      let fmt = $<HTMLSelectElement>('#pvOutFmt').value;
      const base = (currentName || 'photo').replace(/\.[^.]+$/, '');
      const defaultExt = fmt === 'image/jpeg' ? 'jpg' : fmt === 'image/webp' ? 'webp' : fmt === 'application/pdf' ? 'pdf' : 'png';
      const rev = docRev;
      // A flat copy does not keep the layers: a montage stays "unsaved" until its project is saved.
      const markExported = () => { if (rev === docRev && layers.length === 1) dirty = false; };

      if (isTauriRuntime()) {
        const allFilters = [
          { name: 'JPEG Compressé (.jpg)', extensions: ['jpg', 'jpeg'] },
          { name: 'WebP Ultra léger (.webp)', extensions: ['webp'] },
          { name: 'PNG Sans perte (.png)', extensions: ['png'] },
          { name: 'Document PDF (.pdf)', extensions: ['pdf'] },
        ];
        allFilters.sort((a, b) => (a.extensions.includes(defaultExt) ? -1 : b.extensions.includes(defaultExt) ? 1 : 0));
        let outPath = await rustApi.saveFilePath(`${base}-retouche.${defaultExt}`, allFilters);
        if (!outPath) return;
        if (!/\.(jpe?g|png|webp|pdf)$/i.test(outPath)) {
          outPath = `${outPath}.${defaultExt}`;
        }
        const same = (p: string) => p.replace(/\//g, '\\').toLowerCase();
        if (currentPath && same(outPath) === same(currentPath)) return showToast('Choisissez un autre nom : la photo d’origine n’est jamais remplacée.');
        // Always encode in the REAL format matching the chosen file extension!
        const low = outPath.toLowerCase();
        fmt = low.endsWith('.jpg') || low.endsWith('.jpeg')
          ? 'image/jpeg'
          : low.endsWith('.webp')
            ? 'image/webp'
            : low.endsWith('.pdf')
              ? 'application/pdf'
              : 'image/png';
        const blob = await encodeDocument(fmt);
        await rustApi.writeBase64File(outPath, bytesToBase64(new Uint8Array(await blob.arrayBuffer())));
        markExported();
        showToast(`💾 Enregistré (${fmtBytes(blob.size)}) : ${outPath.split(/[\\/]/).pop()}`);
        return;
      }

      if (await downloadBlob(await encodeDocument(fmt), `${base}-retouche.${defaultExt}`) === false) return;
      markExported();
    } catch (e: any) {
      showToast('Enregistrement impossible : ' + (e?.message || e));
    } finally {
      exporting = false;
    }
  }
  $('#pvKeepExif').addEventListener('change', (e) => {
    const on = (e.target as HTMLInputElement).checked, gps = $<HTMLInputElement>('#pvKeepGps');
    gps.disabled = !on; if (!on) gps.checked = false;
    if (on && currentPath && !/\.(jpe?g|png|webp)$/i.test(currentPath)) showToast('Les infos ne peuvent être reprises que d’une photo JPG, PNG ou WebP : elles ne le seront pas pour celle-ci.');
  });
  $('#pvPrintBtn').addEventListener('click', async () => {
    if (!docW) return showToast('Aucune image à imprimer.');
    commitLiveSession();
    try {
      const full = makeLayerCanvas(docW, docH); renderComposite(full, false);
      const blob = await new Promise<Blob | null>((res) => full.toBlob(res, 'image/png'));
      if (!blob) throw new Error('image trop grande.');
      await printPicture(blob, docW > docH);
    } catch (e: any) { showToast('Impression impossible : ' + (e?.message || e)); }
  });
  $('#pvSaveAsBtn').addEventListener('click', exportDocument); $('#pvQuickSaveBtn').addEventListener('click', exportDocument);
  $('#pvExplorerBtn').addEventListener('click', () => { if (currentPath) rustApi.showItemInFolder(currentPath); });
  $('#pvTrashBtn').addEventListener('click', async () => {
    const path = currentPath;
    if (!path || !(await confirm(`Mettre « ${currentName} » à la corbeille ?`))) return;
    // Another photo was opened while the question was on screen.
    if (path !== currentPath) return;
    let done = 'Photo envoyée à la corbeille.';
    try {
      await rustApi.trashItem(path);
    } catch (e: any) {
      if (!String(e?.message || e).includes('SANS_CORBEILLE')) return showToast('Suppression impossible : ' + (e?.message || e));
      if (!(await confirm(`SUPPRESSION DÉFINITIVE\n\nCe disque n’a pas de Corbeille (clé USB, réseau) ou le fichier est trop gros pour elle. Vous ne pourrez pas récupérer cette photo :\n${path}\n\nLa supprimer quand même ?`))) return;
      try {
        const r = await rustApi.erasePermanently(path);
        if (r.errors.length) throw r.errors[0];
      } catch (err: any) { return showToast('Suppression impossible : ' + (err?.message || err)); }
      done = 'Photo supprimée définitivement.';
    }
    showToast(done);
    siblings = siblings.filter((s) => s.path !== path);
    if (path !== currentPath) return renderStrip();
    dirty = false; clearTimeout(autosaveTimer);

    if (siblings.length && (await loadPath(siblings[Math.max(0, Math.min(sibIndex, siblings.length - 1))].path, false))) return;
    else { resetDocState(); currentPath = null; layers = []; docW = 0; docH = 0; canvas.style.display = 'none'; $('#pvEmpty').style.display = 'block'; renderStrip(); renderLayersPanel(); }
  });
  /** Opens a tool with the photo on screen: its file for the information, its pixels as edited for an ID photo. */
  async function sendPhoto(tab: 'exif' | 'idphoto') {
    try {
      let file: File | null = null;
      if (docW && tab === 'exif' && currentPath) {
        const dto = await rustApi.readFileDirect(currentPath);
        if (!dto.base64) throw new Error('fichier trop volumineux (plus de 80 Mo).');
        file = new File([base64ToBytes(dto.base64) as BlobPart], currentName);
      } else if (docW) {
        commitLiveSession();
        const full = makeLayerCanvas(docW, docH); renderComposite(full, false);
        const blob = await new Promise<Blob | null>((res) => full.toBlob(res, 'image/png'));
        if (!blob) throw new Error('image trop grande.');
        file = new File([blob], `${currentName.replace(/\.[^.]+$/, '')}.png`, { type: 'image/png' });
      }
      // Read by the tool when it opens, or at once when it already is.
      (window as any).__TOOLITYY_PHOTO__ = file && { tab, file };
      if (file) window.dispatchEvent(new CustomEvent('toolityy:photo'));
    } catch (e: any) { showToast('La photo n’a pas pu être transmise : ' + (e?.message || e)); }
    openInToolbox(tab);
  }
  $('#pvSendExifBtn').addEventListener('click', () => void sendPhoto('exif'));
  $('#pvSendIdBtn').addEventListener('click', () => void sendPhoto('idphoto'));

  window.addEventListener('keydown', (e) => {
    if (!root.classList.contains('active') || isPhotoDialogOpen()) return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's' && docW && (viewMode === 'studio' || viewMode === 'viewer')) {
      e.preventDefault();
      // A plain photo in the viewer has no project: it is saved as a new picture.
      if (viewMode === 'studio' || projectPath) void savePhotoProject(true); else void exportDocument();
      return;
    }
    if ((e.target as HTMLElement)?.tagName === 'INPUT' || (e.target as HTMLElement)?.tagName === 'TEXTAREA' || (e.target as HTMLElement)?.tagName === 'SELECT') return;
    // The studio document is hidden in these tabs: its shortcuts must not change it.
    if (viewMode === 'library' || viewMode === 'develop' || viewMode === 'batch') {
      lrCtrl?.handleKeydown(e);
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) doRedo(); else doUndo(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); doRedo(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && viewMode === 'studio' && docW) { e.preventDefault(); selectionMask = createRectSelection(docW, docH, 0, 0, docW, docH); updateSelectionUi(); renderComposite(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Escape' && (selectionMask || polyPoints.length)) { selectionMask = null; polyPoints = []; updateSelectionUi(); renderComposite(); return; }
    if (e.key === 'ArrowRight') step(1); else if (e.key === 'ArrowLeft') step(-1);
    else if (e.key === '+' || e.key === '=') { fitMode = false; zoom = Math.min(6, zoom * 1.2); renderComposite(); }
    else if (e.key === '-') { fitMode = false; zoom = Math.max(0.1, zoom / 1.2); renderComposite(); }
    else if (viewMode === 'studio') {
      const k = e.key.toLowerCase();
      if (k === 'v') setTool('move'); else if (k === 'r') setTool('selRect'); else if (k === 'l') setTool('lasso');
      else if (k === 'w') setTool('wand'); else if (k === 'b') setTool('brush'); else if (k === 'n') setTool('pencil');
      else if (k === 'e') setTool('eraser'); else if (k === 'j') setTool('spotHeal'); else if (k === 's') setTool('clone');
      else if (k === 'g') setTool('bucket'); else if (k === 'i') setTool('picker'); else if (k === 't') setTool('text');
      else if (k === 'c') setTool('crop'); else if (k === 'x') $('#psSwapColorsBtn').click();
    }
  });

  window.addEventListener('beforeunload', (e) => { if (dirty && !isTauriRuntime()) e.preventDefault(); });

  return {
    openFile: async (payload, refreshSibs) => { await openDocument(payload, refreshSibs); },
    hasUnsavedChanges: () => dirty,
  };
}
