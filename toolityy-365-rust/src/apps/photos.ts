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
  getSelectionBounds,
  growSelection,
  invertSelection,
  type HueRangeKey,
  type SelectionMask
} from './gimpEngine';
import {
  mountLightroomWorkspace,
  type LightroomWorkspaceController,
} from './lightroomWorkspace';
import {
  type LayerStyleFx,
  parseImgProject,
  serializeImgProject,
  type ToolityyImgProject
} from '../utils/projectFormat';

export interface PhotoViewerController {
  openFile(payload: FileReadDto, refreshSibs?: boolean): Promise<void>;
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
}

interface HistorySnap {
  docW: number;
  docH: number;
  activeLayerId: string;
  layers: {
    id: string; name: string; dataUrl: string; maskDataUrl?: string;
    maskEnabled: boolean; editingMask: boolean; lockAlpha: boolean; locked: boolean;
    styles: LayerStyleFx; x: number; y: number; visible: boolean; opacity: number; blend: GlobalCompositeOperation;
  }[];
}

const AUTOSAVE_PHOTO_KEY = 'autosave_photo_v1';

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

export function mountPhotoViewer(
  root: HTMLElement,
  opts: { showToast: (m: string) => void; downloadBlob: (b: Blob, n: string) => Promise<void>; openInToolbox: (tab: string) => void }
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
        <button class="t-btn ps-studio-only" id="pvSaveProjBtn" title="Enregistrer le projet (.toolityy-img)">💼 Projet</button>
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
        <button class="t-btn" id="psAutoCutoutTopBtn" style="padding:2px 8px;font-size:0.73rem" title="Détourer le fond automatiquement en 1 clic">🪄 Détourage auto</button>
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
          <button class="ps-tbtn" data-tool="wand" title="Baguette magique (W)">🪄</button>
          <button class="ps-tbtn" data-tool="selColor" title="Sélection par couleur">🎯</button>
          <div class="ps-tool-sep"></div>
          <button class="ps-tbtn" data-tool="move" title="Déplacer calque (V)">✥</button>
          <button class="ps-tbtn active" data-tool="brush" title="Pinceau (B)">🖌️</button>
          <button class="ps-tbtn" data-tool="pencil" title="Crayon dur pixel (N)">✏️</button>
          <button class="ps-tbtn" data-tool="airbrush" title="Aérographe">💨</button>
          <button class="ps-tbtn" data-tool="eraser" title="Gomme (E)">🧽</button>
          <button class="ps-tbtn" data-tool="spotHeal" title="Correcteur localisé (J)">🩹✨</button>
          <button class="ps-tbtn" data-tool="clone" title="Tampon de clonage (S / Alt+Clic)">🩹</button>
          <button class="ps-tbtn" data-tool="liquify" title="Fluidité / Liquify (pousser les pixels)">🌊</button>
          <button class="ps-tbtn" data-tool="sponge" title="Éponge Saturation (Alt = N&B local)">🧽🎨</button>
          <button class="ps-tbtn" data-tool="smudge" title="Doigt / Étalement">👆</button>
          <button class="ps-tbtn" data-tool="dodge" title="Éclaircir (Dodge)">☀️</button>
          <button class="ps-tbtn" data-tool="burn" title="Assombrir (Burn)">🌑</button>
          <button class="ps-tbtn" data-tool="blur" title="Flou localisé">💧</button>
          <button class="ps-tbtn" data-tool="bucket" title="Pot de peinture (G)">🪣</button>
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
        <div class="pv-canvas-area ps-checker" id="pvCanvasArea">
          <button class="pv-nav-arrow pv-nav-prev" id="pvArrowPrev" style="display:none">‹</button>
          <canvas id="pvCanvas" style="display:none;box-shadow:0 16px 48px rgba(0,0,0,0.45);border-radius:3px"></canvas>
          <div id="pvEmpty" class="t-card" style="text-align:center;max-width:480px">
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
              <button class="t-btn" id="pvSendIdBtn" style="flex:1">🪪 Photo ID</button>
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
              <summary style="cursor:pointer;font-weight:700;font-size:0.79rem">☀️ Développement RAW (En direct)</summary>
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
              <button class="t-btn" data-gflt="desat">🩶 Désaturer</button>
              <button class="t-btn" data-gflt="invert">🔄 Inverser</button>
              <button class="t-btn" id="psAutoCutoutPaneBtn">🪄 Détourage auto</button>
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
            <button class="t-btn t-btn-primary" id="psQuickTextBtn">➕ Ajouter un titre au centre</button>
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
            <div id="pvOutEstSize" class="t-muted" style="font-size:0.73rem"></div>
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
      const saved = await rustApi.storeGet<string>(AUTOSAVE_PHOTO_KEY, '');
      if (saved && saved.includes('"toolityy-img"')) $('#pvRecoverAutoBtn').style.display = 'inline-flex';
    } catch { /* ignore */ }
  })();

  let lrCtrl: LightroomWorkspaceController | null = null;

  function setViewMode(mode: ViewMode) {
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
      selectionMask = null; cropRect = null; $('#pvCropBar').style.display = 'none';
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
    onSendToStudio: (bakedCanvas, name, origPath) => {
      commitLiveSession();
      currentPath = origPath;
      currentName = name;
      docW = bakedCanvas.width;
      docH = bakedCanvas.height;
      selectionMask = null;
      updateSelectionUi();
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
      undoStack = [];
      redoStack = [];
      $<HTMLButtonElement>('#pvUndoBtn').disabled = true;
      $<HTMLButtonElement>('#pvRedoBtn').disabled = true;
      $('#pvEmpty').style.display = 'none';
      canvas.style.display = 'block';
      $('#pvTitleLabel').textContent = name;
      $('#lrHeaderStatusTitle').textContent = name;
      $<HTMLInputElement>('#pvOutW').value = String(docW);
      $<HTMLInputElement>('#pvOutH').value = String(docH);
      fitMode = true;
      resetGlobalAdj();
      renderLayersPanel();
      setViewMode('studio');
    },
    onSendToViewer: async (path, name, dataUrl) => {
      if ((path.startsWith('demo://') || path.startsWith('mem://')) && dataUrl) {
        const b64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
        await openFile({ path, name, size: Math.round((b64.length * 3) / 4), base64: b64 }, false);
        setViewMode('viewer');
      } else {
        await loadPath(path, true);
        setViewMode('viewer');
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
      setViewMode('viewer');
      const btn = root.querySelector<HTMLButtonElement>('#lrDevToViewerBtn');
      if (btn) btn.click();
      return;
    }
    await loadPath(path, true);
    setViewMode('viewer');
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

  function snapshotLayers(): HistorySnap {
    return {
      docW, docH, activeLayerId,
      layers: layers.map((l) => ({
        id: l.id, name: l.name, dataUrl: l.canvas.toDataURL('image/png'),
        maskDataUrl: l.maskCanvas ? l.maskCanvas.toDataURL('image/png') : undefined,
        maskEnabled: l.maskEnabled, editingMask: l.editingMask, lockAlpha: l.lockAlpha, locked: l.locked,
        styles: { ...l.styles }, x: l.x, y: l.y, visible: l.visible, opacity: l.opacity, blend: l.blend
      }))
    };
  }

  function pushUndo() {
    if (!layers.length) return;
    undoStack.push(snapshotLayers());
    if (undoStack.length > 25) undoStack.shift();
    redoStack = [];
    $<HTMLButtonElement>('#pvUndoBtn').disabled = false;
    $<HTMLButtonElement>('#pvRedoBtn').disabled = true;
    scheduleAutosave();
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
    if (!liveSession) return;
    liveSession = null;
    resetStudioLiveControlsUi();
  }

  function runLiveStudioPipeline() {
    const layer = getActiveLayer();
    if (!layer) return;
    ensureLiveSession(layer);
    if (!liveSession) return;

    const w = layer.canvas.width, h = layer.canvas.height;
    let buf: Uint8ClampedArray = new Uint8ClampedArray(liveSession.baseData.data);

    // 1. Levels
    const blk = Number($<HTMLInputElement>('#glBlk').value);
    const gam = Number($<HTMLInputElement>('#glGam').value);
    const wht = Number($<HTMLInputElement>('#glWht').value);
    if (blk !== 0 || Math.abs(gam - 1) > 0.01 || wht !== 255) {
      buf = new Uint8ClampedArray(applyLevels(buf, blk, gam, wht, 0, 255, selectionMask));
    }

    // 2. Curves
    if (curveLowY !== 64 || curveMidY !== 128 || curveHighY !== 192) {
      const ch = $<HTMLSelectElement>('#gcChan').value as 'rgb' | 'r' | 'g' | 'b';
      buf = new Uint8ClampedArray(applyCurves(buf, [{ x: 0, y: 0 }, { x: 64, y: curveLowY }, { x: 128, y: curveMidY }, { x: 192, y: curveHighY }, { x: 255, y: 255 }], ch, selectionMask));
    }

    // 3. RAW Temp / Vibrance / Clarity / Shadows / Highlights
    const temp = Number($<HTMLInputElement>('#grTemp').value), vib = Number($<HTMLInputElement>('#grVib').value), clar = Number($<HTMLInputElement>('#grClar').value);
    const shd = Number($<HTMLInputElement>('#grShd').value), hgl = Number($<HTMLInputElement>('#grHgl').value);
    if (temp !== 0 || vib !== 0 || clar !== 0) {
      buf = new Uint8ClampedArray(applyTemperatureAndClarity(buf, w, h, temp, vib, clar, selectionMask));
    }
    if (shd !== 0 || hgl !== 0) {
      buf = new Uint8ClampedArray(applyShadowsHighlights(buf, shd, hgl, selectionMask));
    }

    // 4. HSL by Hue Range
    const rg = $<HTMLSelectElement>('#ghRange').value as HueRangeKey;
    const hh = Number($<HTMLInputElement>('#ghH').value), ss = Number($<HTMLInputElement>('#ghS').value), ll = Number($<HTMLInputElement>('#ghL').value);
    if (hh !== 0 || ss !== 0 || ll !== 0) {
      buf = new Uint8ClampedArray(applyHslByHueRange(buf, hh, ss, ll, rg, selectionMask));
    }

    // 5. Color Balance
    const cr = Number($<HTMLInputElement>('#gbCR').value), mg = Number($<HTMLInputElement>('#gbMG').value), yb = Number($<HTMLInputElement>('#gbYB').value), brg = $<HTMLSelectElement>('#gbRange').value;
    if (cr !== 0 || mg !== 0 || yb !== 0) {
      buf = new Uint8ClampedArray(applyColorBalance(buf, brg === 'shd' ? [cr, mg, yb] : [0, 0, 0], brg === 'mid' ? [cr, mg, yb] : [0, 0, 0], brg === 'hgl' ? [cr, mg, yb] : [0, 0, 0], selectionMask));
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
    liveRaf = requestAnimationFrame(runLiveStudioPipeline);
  }

  let autosaveTimer: any = null;
  function scheduleAutosave() {
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(async () => {
      if (!docW || !layers.length) return;
      try { await rustApi.storeSet(AUTOSAVE_PHOTO_KEY, serializeImgProject(exportProjectObject())); } catch { /* ignore */ }
    }, 3500);
  }

  function exportProjectObject(): ToolityyImgProject {
    return {
      format: 'toolityy-img', version: 1, id: 'img_' + Date.now(), name: currentName, width: docW, height: docH,
      savedAt: new Date().toISOString(), activeLayerId,
      globalAdjustments: { brightness, contrast, saturate, sepia, grayscale, hue, invert, vignette, blurPx },
      layers: layers.map((l) => ({
        id: l.id, name: l.name, x: l.x, y: l.y, visible: l.visible, opacity: l.opacity, blend: l.blend,
        locked: l.locked, lockAlpha: l.lockAlpha,
        dataUrl: l.canvas.toDataURL('image/png'),
        maskDataUrl: l.maskCanvas ? l.maskCanvas.toDataURL('image/png') : undefined,
        maskEnabled: l.maskEnabled, styles: { ...l.styles }
      }))
    };
  }

  async function loadImgFromUrl(url: string, w: number, h: number): Promise<HTMLCanvasElement> {
    const c = makeLayerCanvas(w, h); if (!url) return c;
    const im = new Image(); await new Promise<void>((res) => { im.onload = () => res(); im.onerror = () => res(); im.src = url; });
    c.getContext('2d')!.drawImage(im, 0, 0); return c;
  }

  async function loadProjectJson(rawJson: string) {
    commitLiveSession();
    const proj = parseImgProject(rawJson);
    docW = proj.width; docH = proj.height; currentName = proj.name; activeLayerId = proj.activeLayerId;
    const loaded: Layer[] = [];
    for (const l of proj.layers) {
      const c = await loadImgFromUrl(l.dataUrl, docW, docH);
      const maskCanvas = l.maskDataUrl ? await loadImgFromUrl(l.maskDataUrl, docW, docH) : undefined;
      loaded.push({
        id: l.id, name: l.name, canvas: c, maskCanvas, maskEnabled: l.maskEnabled !== false, editingMask: false,
        lockAlpha: Boolean(l.lockAlpha), locked: Boolean(l.locked), styles: l.styles ? { ...defaultLayerStyle(), ...l.styles } : defaultLayerStyle(),
        x: l.x, y: l.y, visible: l.visible, opacity: l.opacity, blend: l.blend
      });
    }
    layers = loaded; layerSeq = layers.length + 1;
    const g = proj.globalAdjustments;
    brightness = g.brightness; contrast = g.contrast; saturate = g.saturate; sepia = g.sepia; grayscale = g.grayscale; hue = g.hue; invert = g.invert; vignette = g.vignette; blurPx = g.blurPx;
    baseOriginalCanvas = makeLayerCanvas(docW, docH); if (layers[0]) baseOriginalCanvas.getContext('2d')!.drawImage(layers[0].canvas, 0, 0);
    $('#pvEmpty').style.display = 'none'; canvas.style.display = 'block';
    $('#pvTitleLabel').textContent = currentName; $<HTMLInputElement>('#pvOutW').value = String(docW); $<HTMLInputElement>('#pvOutH').value = String(docH);
    syncSliders(); renderLayersPanel(); setViewMode('studio');
  }

  async function restoreSnap(snap: HistorySnap) {
    liveSession = null; resetStudioLiveControlsUi();
    docW = snap.docW; docH = snap.docH; activeLayerId = snap.activeLayerId;
    const restored: Layer[] = [];
    for (const item of snap.layers) {
      const c = await loadImgFromUrl(item.dataUrl, docW, docH);
      const maskCanvas = item.maskDataUrl ? await loadImgFromUrl(item.maskDataUrl, docW, docH) : undefined;
      restored.push({
        id: item.id, name: item.name, canvas: c, maskCanvas, maskEnabled: item.maskEnabled, editingMask: item.editingMask,
        lockAlpha: item.lockAlpha, locked: item.locked, styles: { ...item.styles }, x: item.x, y: item.y, visible: item.visible, opacity: item.opacity, blend: item.blend
      });
    }
    layers = restored; $<HTMLInputElement>('#pvOutW').value = String(docW); $<HTMLInputElement>('#pvOutH').value = String(docH);
    renderLayersPanel(); renderComposite(); updateHistogramUI();
  }

  async function doUndo() {
    if (!undoStack.length) return;
    const prev = undoStack.pop()!; redoStack.push(snapshotLayers());
    await restoreSnap(prev);
    $<HTMLButtonElement>('#pvUndoBtn').disabled = undoStack.length === 0; $<HTMLButtonElement>('#pvRedoBtn').disabled = false;
  }

  async function doRedo() {
    if (!redoStack.length) return;
    const nxt = redoStack.pop()!; undoStack.push(snapshotLayers());
    await restoreSnap(nxt);
    $<HTMLButtonElement>('#pvUndoBtn').disabled = false; $<HTMLButtonElement>('#pvRedoBtn').disabled = redoStack.length === 0;
  }

  function updateSelectionUi() { $('#psSelActions').style.display = selectionMask ? 'inline-flex' : 'none'; }

  function updateHistogramUI() {
    if (viewMode !== 'studio' || !docW || !docH) return;
    const hc = $<HTMLCanvasElement>('#gimpHistCanvas'); if (!hc) return;
    const buf = makeLayerCanvas(docW, docH); renderComposite(buf, false);
    const hist = computeHistogram(buf.getContext('2d')!.getImageData(0, 0, docW, docH).data);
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

  function renderMaskedLayer(l: Layer): HTMLCanvasElement {
    const hasFx = l.styles.shadowEnabled || l.styles.strokeEnabled || l.styles.glowEnabled;
    if (!l.maskCanvas && !hasFx) return l.canvas;
    const tmp = makeLayerCanvas(docW, docH), tctx = tmp.getContext('2d')!;
    let src: HTMLCanvasElement = l.canvas;
    if (l.maskCanvas && l.maskEnabled) {
      const masked = makeLayerCanvas(l.canvas.width, l.canvas.height), mctx = masked.getContext('2d')!;
      mctx.drawImage(l.canvas, 0, 0);
      const mData = l.maskCanvas.getContext('2d')!.getImageData(0, 0, masked.width, masked.height);
      const img = mctx.getImageData(0, 0, masked.width, masked.height), id = img.data, md = mData.data;
      for (let i = 0; i < id.length; i += 4) id[i + 3] = Math.round((id[i + 3] * md[i]) / 255);
      mctx.putImageData(img, 0, 0); src = masked;
    }
    if (l.styles.glowEnabled) { tctx.save(); tctx.shadowColor = l.styles.glowColor; tctx.shadowBlur = l.styles.glowBlur; tctx.drawImage(src, l.x, l.y); tctx.restore(); }
    if (l.styles.shadowEnabled) { tctx.save(); tctx.shadowColor = l.styles.shadowColor; tctx.shadowBlur = l.styles.shadowBlur; tctx.shadowOffsetX = 4; tctx.shadowOffsetY = 6; tctx.drawImage(src, l.x, l.y); tctx.restore(); }
    if (l.styles.strokeEnabled) {
      tctx.save(); const sw = Math.max(2, l.styles.strokeWidth); tctx.shadowColor = l.styles.strokeColor; tctx.shadowBlur = 1;
      for (let a = 0; a < Math.PI * 2; a += Math.PI / 4) tctx.drawImage(src, l.x + Math.cos(a) * sw, l.y + Math.sin(a) * sw);
      tctx.restore();
    }
    tctx.drawImage(src, l.x, l.y);
    return tmp;
  }

  function renderComposite(targetCanvas: HTMLCanvasElement = canvas, includeOverlays = true) {
    if (!docW || !docH) return;
    targetCanvas.width = docW; targetCanvas.height = docH;
    const tctx = targetCanvas.getContext('2d')!;
    tctx.clearRect(0, 0, docW, docH);

    if (showOriginal && baseOriginalCanvas && includeOverlays) {
      tctx.drawImage(baseOriginalCanvas, 0, 0, docW, docH);
    } else {
      const buf = makeLayerCanvas(docW, docH), bctx = buf.getContext('2d')!;
      for (const l of layers) {
        if (!l.visible) continue;
        bctx.save(); bctx.globalAlpha = l.opacity / 100; bctx.globalCompositeOperation = l.blend;
        const rendered = renderMaskedLayer(l);
        if (rendered === l.canvas) bctx.drawImage(rendered, l.x, l.y); else bctx.drawImage(rendered, 0, 0);
        bctx.restore();
      }
      tctx.save();
      tctx.filter = `brightness(${brightness}%) contrast(${contrast}%) saturate(${saturate}%) sepia(${sepia}%) grayscale(${grayscale}%) hue-rotate(${hue}deg) invert(${invert}%) blur(${blurPx}px)`;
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
        const b = getSelectionBounds(selectionMask);
        if (b) {
          tctx.save(); tctx.strokeStyle = '#ffffff'; tctx.lineWidth = Math.max(2, docW / 420); tctx.setLineDash([8, 6]); tctx.strokeRect(b.x, b.y, b.w, b.h);
          tctx.strokeStyle = '#0f172a'; tctx.lineDashOffset = 7; tctx.strokeRect(b.x, b.y, b.w, b.h); tctx.restore();
        }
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

  function drawShapeOnCtx(c: CanvasRenderingContext2D, kind: ToolId, x1: number, y1: number, x2: number, y2: number) {
    c.strokeStyle = brushColor; c.fillStyle = brushColor; c.globalAlpha = brushOpacity / 100;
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

  function commitLayerEditWithSelection(layer: Layer, beforeData: Uint8ClampedArray) {
    if (!selectionMask) return;
    const tc = getPaintTargetCanvas(layer), lctx = tc.getContext('2d')!;
    const merged = applyMaskClippedEdit(beforeData, lctx.getImageData(0, 0, tc.width, tc.height).data, selectionMask);
    lctx.putImageData(new ImageData(new Uint8ClampedArray(merged), tc.width, tc.height), 0, 0);
  }

  function floodFillLayer(layer: Layer, startX: number, startY: number, fillHex: string) {
    const tc = getPaintTargetCanvas(layer), lctx = tc.getContext('2d')!;
    const lx = Math.floor(startX - layer.x), ly = Math.floor(startY - layer.y), w = tc.width, h = tc.height;
    if (lx < 0 || ly < 0 || lx >= w || ly >= h) return;
    const imgData = lctx.getImageData(0, 0, w, h), before = new Uint8ClampedArray(imgData.data), d = imgData.data;
    const idx0 = (ly * w + lx) * 4, tr = d[idx0], tg = d[idx0 + 1], tb = d[idx0 + 2], ta = d[idx0 + 3];
    const [fr, fg, fb] = hexToRgba(fillHex), fa = Math.round((brushOpacity / 100) * 255);
    if (tr === fr && tg === fg && tb === fb && ta === fa) return;
    const tol = wandTolerance + 8, visited = new Uint8Array(w * h), stack = [lx + ly * w];
    while (stack.length) {
      const p = stack.pop()!; if (visited[p]) continue; visited[p] = 1;
      const i = p * 4;
      if (Math.abs(d[i] - tr) <= tol && Math.abs(d[i + 1] - tg) <= tol && Math.abs(d[i + 2] - tb) <= tol && Math.abs(d[i + 3] - ta) <= tol) {
        d[i] = fr; d[i + 1] = fg; d[i + 2] = fb; d[i + 3] = fa;
        const x = p % w, y = (p / w) | 0;
        if (x > 0 && !visited[p - 1]) stack.push(p - 1); if (x < w - 1 && !visited[p + 1]) stack.push(p + 1);
        if (y > 0 && !visited[p - w]) stack.push(p - w); if (y < h - 1 && !visited[p + w]) stack.push(p + w);
      }
    }
    lctx.putImageData(new ImageData(new Uint8ClampedArray(applyMaskClippedEdit(before, d, selectionMask)), w, h), 0, 0);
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
        <button class="t-btn" data-lvis="${l.id}" style="padding:2px 5px;font-size:0.74rem">${l.visible ? '👁' : '🚫'}</button>
        <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(l.name)}${l.maskCanvas ? ' 🎭' : ''}</span>
        <button class="t-btn" data-lup="${l.id}" style="padding:1px 5px;font-size:0.7rem">▲</button>
        <button class="t-btn" data-ldn="${l.id}" style="padding:1px 5px;font-size:0.7rem">▼</button>
        ${layers.length > 1 ? `<button class="t-btn" data-ldel="${l.id}" style="padding:1px 5px;font-size:0.7rem;color:#ef4444">✕</button>` : ''}
      `;
      row.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('button')) return;
        commitLiveSession(); activeLayerId = l.id; renderLayersPanel();
      });
      list.appendChild(row);
    }
    list.querySelectorAll<HTMLButtonElement>('[data-lvis]').forEach((b) => b.addEventListener('click', () => { const l = layers.find((x) => x.id === b.dataset.lvis); if (l) { l.visible = !l.visible; renderLayersPanel(); renderComposite(); } }));
    list.querySelectorAll<HTMLButtonElement>('[data-lup]').forEach((b) => b.addEventListener('click', () => { const i = layers.findIndex((x) => x.id === b.dataset.lup); if (i >= 0 && i < layers.length - 1) { pushUndo(); [layers[i], layers[i + 1]] = [layers[i + 1], layers[i]]; renderLayersPanel(); renderComposite(); } }));
    list.querySelectorAll<HTMLButtonElement>('[data-ldn]').forEach((b) => b.addEventListener('click', () => { const i = layers.findIndex((x) => x.id === b.dataset.ldn); if (i > 0) { pushUndo(); [layers[i], layers[i - 1]] = [layers[i - 1], layers[i]]; renderLayersPanel(); renderComposite(); } }));
    list.querySelectorAll<HTMLButtonElement>('[data-ldel]').forEach((b) => b.addEventListener('click', () => { if (layers.length <= 1) return; pushUndo(); commitLiveSession(); layers = layers.filter((x) => x.id !== b.dataset.ldel); if (!layers.some((x) => x.id === activeLayerId)) activeLayerId = layers[layers.length - 1].id; renderLayersPanel(); renderComposite(); }));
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

  function applyGimpFilterToActiveLayer(fn: (d: Uint8ClampedArray, w: number, h: number) => Uint8ClampedArray, label: string) {
    commitLiveSession();
    const layer = getActiveLayer(); if (!layer) return showToast('Aucun calque actif.');
    pushUndo();
    const lctx = layer.canvas.getContext('2d')!, w = layer.canvas.width, h = layer.canvas.height;
    const result = fn(lctx.getImageData(0, 0, w, h).data, w, h);
    lctx.putImageData(new ImageData(new Uint8ClampedArray(result), w, h), 0, 0);
    renderComposite(); updateHistogramUI(); showToast(`Appliqué : ${label}`);
  }

  function addStyledTextLayer(txt: string, cx: number, cy: number) {
    commitLiveSession(); pushUndo(); layerSeq++;
    const tc = makeLayerCanvas(docW, docH), tctx = tc.getContext('2d')!, sz = Math.max(26, Math.round(textSize * (Math.min(docW, docH) / 720)));
    tctx.font = `900 ${sz}px "Segoe UI", system-ui, sans-serif`; tctx.textAlign = 'center'; tctx.textBaseline = 'middle';
    if (textStyle === 'neon') { tctx.shadowColor = brushColor; tctx.shadowBlur = Math.round(sz * 0.45); tctx.fillStyle = '#ffffff'; tctx.fillText(txt, cx, cy); tctx.strokeStyle = brushColor; tctx.lineWidth = Math.max(2, sz / 24); tctx.strokeText(txt, cx, cy); }
    else if (textStyle === 'gradient') { const grd = tctx.createLinearGradient(cx, cy - sz / 2, cx, cy + sz / 2); grd.addColorStop(0, '#ffffff'); grd.addColorStop(0.5, brushColor); grd.addColorStop(1, '#0f172a'); tctx.shadowColor = 'rgba(0,0,0,0.65)'; tctx.shadowBlur = 14; tctx.shadowOffsetY = 5; tctx.fillStyle = grd; tctx.fillText(txt, cx, cy); }
    else if (textStyle === '3d') { const depth = Math.max(4, Math.round(sz / 10)); tctx.fillStyle = '#0f172a'; for (let d = depth; d >= 1; d--) tctx.fillText(txt, cx + d, cy + d); tctx.fillStyle = brushColor; tctx.fillText(txt, cx, cy); }
    else if (textStyle === 'outline') { tctx.strokeStyle = '#0f172a'; tctx.lineWidth = Math.max(6, sz / 6); tctx.lineJoin = 'round'; tctx.strokeText(txt, cx, cy); tctx.fillStyle = brushColor; tctx.fillText(txt, cx, cy); }
    else { tctx.fillStyle = brushColor; tctx.fillText(txt, cx, cy); }
    const nl: Layer = { id: 'l_' + layerSeq, name: `𝐓 ${txt.slice(0, 14)}`, canvas: tc, maskEnabled: true, editingMask: false, lockAlpha: false, locked: false, styles: defaultLayerStyle(), x: 0, y: 0, visible: true, opacity: 100, blend: 'source-over' };
    layers.push(nl); activeLayerId = nl.id; renderLayersPanel(); renderComposite(); setTool('move');
  }

  function addStickerLayer(label: string) {
    commitLiveSession(); pushUndo(); layerSeq++;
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
    activeTool = t; cropRect = null; lassoPoints = []; polyPoints = []; previewSelRect = null;
    $('#pvCropBar').style.display = t === 'crop' ? 'block' : 'none';
    $('#psGradMode').style.display = t === 'gradient' ? 'inline-block' : 'none';
    root.querySelectorAll<HTMLButtonElement>('.ps-tbtn').forEach((b) => b.classList.toggle('active', b.dataset.tool === t));
    const labels: Record<ToolId, [string, string, string]> = {
      selRect:    ['▭ Sél. Rectangle', 'Glissez pour sélectionner un rectangle', 'crosshair'],
      selEllipse: ['◯ Sél. Ellipse', 'Glissez pour sélectionner une ellipse', 'crosshair'],
      lasso:      ['〰 Lasso libre', 'Tracez à main levée la sélection', 'crosshair'],
      polyLasso:  ['⬠ Lasso polygonal', 'Cliquez les sommets, double-clic pour fermer', 'crosshair'],
      wand:       ['🪄 Baguette magique', 'Sélectionne une zone (Alt+Clic = détourer)', 'crosshair'],
      selColor:   ['🎯 Sél. par couleur', 'Sélectionne les pixels de couleur similaire', 'crosshair'],
      move:       ['✥ Déplacer', 'Glissez le calque actif', 'grab'],
      brush:      ['🖌️ Pinceau', 'Peignez sur le calque ou son masque', 'crosshair'],
      pencil:     ['✏️ Crayon dur', 'Dessinez au pixel près', 'crosshair'],
      airbrush:   ['💨 Aérographe', 'Pulvérisation douce', 'crosshair'],
      eraser:     ['🧽 Gomme', 'Efface sur le calque actif', 'crosshair'],
      spotHeal:   ['🩹✨ Correcteur localisé', 'Cliquez sur une tache ou défaut', 'crosshair'],
      clone:      ['🩹 Tampon (Alt+Clic)', 'Alt+Clic source puis peignez', 'crosshair'],
      liquify:    ['🌊 Fluidité (Liquify)', 'Glissez pour pousser et modeler les pixels', 'crosshair'],
      sponge:     ['🧽🎨 Éponge', 'Glissez pour saturer (Alt+Glisser = désaturer)', 'crosshair'],
      smudge:     ['👆 Doigt', 'Étalez les pixels sous le curseur', 'crosshair'],
      dodge:      ['☀️ Éclaircir', 'Éclaircissez localement', 'crosshair'],
      burn:       ['🌑 Assombrir', 'Assombrissez localement', 'crosshair'],
      blur:       ['💧 Flou localisé', 'Floutez la zone peinte', 'crosshair'],
      bucket:     ['🪣 Pot de peinture', 'Remplit la zone de couleur FG', 'cell'],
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

  function createBlankDoc(w = 1280, h = 720, fill = '#ffffff') {
    commitLiveSession();
    docW = w; docH = h; currentPath = null; currentName = 'montage.png'; siblings = []; sibIndex = -1; renderStrip();
    selectionMask = null; updateSelectionUi();
    const bg = makeLayerCanvas(w, h), bctx = bg.getContext('2d')!; bctx.fillStyle = fill; bctx.fillRect(0, 0, w, h);
    baseOriginalCanvas = makeLayerCanvas(w, h); baseOriginalCanvas.getContext('2d')!.drawImage(bg, 0, 0);
    const paint = makeLayerCanvas(w, h); layerSeq = 2;
    layers = [
      { id: 'l_bg', name: 'Arrière-plan', canvas: bg, maskEnabled: true, editingMask: false, lockAlpha: false, locked: false, styles: defaultLayerStyle(), x: 0, y: 0, visible: true, opacity: 100, blend: 'source-over' },
      { id: 'l_2', name: 'Calque 1', canvas: paint, maskEnabled: true, editingMask: false, lockAlpha: false, locked: false, styles: defaultLayerStyle(), x: 0, y: 0, visible: true, opacity: 100, blend: 'source-over' }
    ];
    activeLayerId = 'l_2'; undoStack = []; redoStack = [];
    $('#pvEmpty').style.display = 'none'; canvas.style.display = 'block';
    $<HTMLInputElement>('#pvOutW').value = String(docW); $<HTMLInputElement>('#pvOutH').value = String(docH);
    const defaultMime = /\.(jpe?g)$/i.test(currentName) ? 'image/jpeg' : /\.webp$/i.test(currentName) ? 'image/webp' : 'image/png';
    const outFmtEl = root.querySelector<HTMLSelectElement>('#pvOutFmt');
    const vFmtEl = root.querySelector<HTMLSelectElement>('#pvViewerOutFmt');
    if (outFmtEl) outFmtEl.value = defaultMime;
    if (vFmtEl) vFmtEl.value = defaultMime;
    updateExportEstimate();
    $('#pvMetaBox').innerHTML = `<strong>Nouveau montage</strong><br>${docW} × ${docH} px`;
    resetGlobalAdj(); renderLayersPanel(); setViewMode('studio'); setTool('brush');
  }

  async function openFile(payload: FileReadDto, refreshSibs = true) {
    commitLiveSession();
    if (payload.name.toLowerCase().endsWith('.toolityy-img')) {
      const txt = new TextDecoder().decode(Uint8Array.from(atob(payload.base64), (c) => c.charCodeAt(0)));
      await loadProjectJson(txt); showToast(`Projet « ${payload.name} » chargé !`); return;
    }
    const img = new Image();
    await new Promise<void>((res, rej) => { img.onload = () => res(); img.onerror = () => rej(new Error('Image illisible.')); img.src = `data:${extToMime(payload.name)};base64,${payload.base64}`; });
    currentPath = payload.path; currentName = payload.name; docW = img.naturalWidth; docH = img.naturalHeight;
    selectionMask = null; updateSelectionUi();
    const bg = makeLayerCanvas(docW, docH); bg.getContext('2d')!.drawImage(img, 0, 0);
    baseOriginalCanvas = makeLayerCanvas(docW, docH); baseOriginalCanvas.getContext('2d')!.drawImage(img, 0, 0);
    layerSeq = 1;
    layers = [{ id: 'l_bg', name: 'Photo d’origine', canvas: bg, maskEnabled: true, editingMask: false, lockAlpha: false, locked: false, styles: defaultLayerStyle(), x: 0, y: 0, visible: true, opacity: 100, blend: 'source-over' }];
    activeLayerId = 'l_bg'; undoStack = []; redoStack = [];
    $<HTMLButtonElement>('#pvUndoBtn').disabled = true; $<HTMLButtonElement>('#pvRedoBtn').disabled = true;
    $('#pvEmpty').style.display = 'none'; canvas.style.display = 'block'; $('#pvTitleLabel').textContent = payload.name;
    $<HTMLInputElement>('#pvOutW').value = String(docW); $<HTMLInputElement>('#pvOutH').value = String(docH);
    const defaultMime = /\.(jpe?g)$/i.test(currentName) ? 'image/jpeg' : /\.webp$/i.test(currentName) ? 'image/webp' : 'image/png';
    const outFmtEl = root.querySelector<HTMLSelectElement>('#pvOutFmt');
    const vFmtEl = root.querySelector<HTMLSelectElement>('#pvViewerOutFmt');
    if (outFmtEl) outFmtEl.value = defaultMime;
    if (vFmtEl) vFmtEl.value = defaultMime;
    updateExportEstimate();
    $('#pvMetaBox').innerHTML = `<strong>${esc(payload.name)}</strong><br>${docW} × ${docH} px · ${fmtBytes(payload.size)}`;
    fitMode = true; resetGlobalAdj(); renderLayersPanel(); updateHistogramUI();
    if (refreshSibs && payload.path && lrCtrl) {
      await lrCtrl.openExternalPath(payload.path, payload.name, `data:${extToMime(payload.name)};base64,${payload.base64}`);
      if (viewMode !== 'studio' && viewMode !== 'viewer') {
        setViewMode('develop');
      }
    }
    if (refreshSibs && payload.path) {
      try { const res = await rustApi.listSiblingImages(payload.path); siblings = res.files || []; sibIndex = res.index >= 0 ? res.index : siblings.findIndex((s) => s.path === payload.path); renderStrip(); }
      catch { siblings = []; sibIndex = -1; renderStrip(); }
    }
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

  async function loadPath(path: string, refreshSibs = true) {
    try { const f = await rustApi.readFileDirect(path); await openFile(f, refreshSibs); sibIndex = siblings.findIndex((s) => s.path === path); renderStrip(); }
    catch (e: any) { showToast('Erreur photo : ' + (e?.message || e)); }
  }

  function canvasCoords(e: MouseEvent): { x: number; y: number } {
    const r = canvas.getBoundingClientRect();
    return { x: Math.max(0, Math.min(docW, ((e.clientX - r.left) / r.width) * docW)), y: Math.max(0, Math.min(docH, ((e.clientY - r.top) / r.height) * docH)) };
  }

  function paintBrushStroke(layer: Layer, x1: number, y1: number, x2: number, y2: number, mode: 'brush' | 'pencil' | 'airbrush' | 'eraser') {
    const tc = getPaintTargetCanvas(layer), lctx = tc.getContext('2d')!;
    const needRestore = Boolean(selectionMask) || (layer.lockAlpha && !layer.editingMask && mode !== 'eraser');
    const before = needRestore ? lctx.getImageData(0, 0, tc.width, tc.height).data : null;
    lctx.save();
    lctx.globalCompositeOperation = mode === 'eraser' ? 'destination-out' : 'source-over';
    lctx.globalAlpha = mode === 'airbrush' ? (brushOpacity / 100) * 0.28 : brushOpacity / 100;
    lctx.strokeStyle = brushColor; lctx.lineWidth = brushSize;
    lctx.lineCap = mode === 'pencil' ? 'square' : 'round'; lctx.lineJoin = 'round';
    if (mode === 'airbrush') { lctx.shadowColor = brushColor; lctx.shadowBlur = Math.max(4, brushSize * 0.65); }
    else if (mode !== 'pencil') { const softness = Math.round(((100 - brushHardness) / 100) * (brushSize * 0.45)); if (softness > 0) { lctx.shadowColor = mode === 'eraser' ? 'rgba(0,0,0,1)' : brushColor; lctx.shadowBlur = softness; } }
    lctx.beginPath(); lctx.moveTo(x1 - layer.x, y1 - layer.y); lctx.lineTo(x2 - layer.x, y2 - layer.y); lctx.stroke(); lctx.restore();
    if (before) {
      if (layer.lockAlpha && !layer.editingMask && mode !== 'eraser') {
        const after = lctx.getImageData(0, 0, tc.width, tc.height).data;
        for (let i = 0; i < after.length; i += 4) after[i + 3] = before[i + 3];
        lctx.putImageData(new ImageData(new Uint8ClampedArray(after), tc.width, tc.height), 0, 0);
      }
      if (selectionMask) commitLayerEditWithSelection(layer, before);
    }
  }

  function applyDodgeBurnAt(layer: Layer, x: number, y: number, lighten: boolean) {
    const lctx = layer.canvas.getContext('2d')!, r = Math.max(6, Math.round(brushSize / 2));
    const lx = Math.round(x - layer.x), ly = Math.round(y - layer.y), sx = Math.max(0, lx - r), sy = Math.max(0, ly - r);
    const sw = Math.min(layer.canvas.width - sx, r * 2), sh = Math.min(layer.canvas.height - sy, r * 2);
    if (sw <= 1 || sh <= 1) return;
    const img = lctx.getImageData(sx, sy, sw, sh), d = img.data, factor = (brushOpacity / 100) * 18 * (lighten ? 1 : -1);
    for (let py = 0; py < sh; py++) for (let px = 0; px < sw; px++) {
      const dist = Math.hypot(sx + px - lx, sy + py - ly); if (dist > r) continue;
      if (selectionMask && selectionMask.data[(sy + py) * layer.canvas.width + (sx + px)] === 0) continue;
      const delta = Math.round(factor * (1 - dist / r)), i = (py * sw + px) * 4;
      d[i] = Math.max(0, Math.min(255, d[i] + delta)); d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + delta)); d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + delta));
    }
    lctx.putImageData(img, sx, sy);
  }

  function applySmudgeMove(layer: Layer, x1: number, y1: number, x2: number, y2: number) {
    const lctx = layer.canvas.getContext('2d')!, r = Math.max(6, Math.round(brushSize / 2));
    const lx1 = Math.round(x1 - layer.x - r), ly1 = Math.round(y1 - layer.y - r), lx2 = Math.round(x2 - layer.x - r), ly2 = Math.round(y2 - layer.y - r), sz = r * 2;
    if (lx1 < 0 || ly1 < 0 || lx1 + sz >= layer.canvas.width || ly1 + sz >= layer.canvas.height) return;
    const patch = makeLayerCanvas(sz, sz); patch.getContext('2d')!.drawImage(layer.canvas, lx1, ly1, sz, sz, 0, 0, sz, sz);
    lctx.save(); lctx.globalAlpha = (brushOpacity / 100) * 0.45; lctx.beginPath(); lctx.arc(x2 - layer.x, y2 - layer.y, r, 0, Math.PI * 2); lctx.clip(); lctx.drawImage(patch, lx2, ly2); lctx.restore();
  }

  function applyLocalBlurAt(layer: Layer, x: number, y: number) {
    const lctx = layer.canvas.getContext('2d')!, r = Math.max(8, brushSize / 2);
    const lx = x - layer.x, ly = y - layer.y, sx = Math.max(0, Math.floor(lx - r)), sy = Math.max(0, Math.floor(ly - r));
    const sw = Math.min(layer.canvas.width - sx, Math.ceil(r * 2)), sh = Math.min(layer.canvas.height - sy, Math.ceil(r * 2));
    if (sw <= 1 || sh <= 1) return;
    const patch = makeLayerCanvas(sw, sh), pctx = patch.getContext('2d')!;
    pctx.filter = 'blur(8px)'; pctx.drawImage(layer.canvas, sx, sy, sw, sh, 0, 0, sw, sh);
    lctx.save(); lctx.beginPath(); lctx.arc(lx, ly, r, 0, Math.PI * 2); lctx.clip(); lctx.drawImage(patch, sx, sy); lctx.restore();
  }

  function applyCloneAt(layer: Layer, x: number, y: number) {
    if (!cloneSrc) return;
    const lctx = layer.canvas.getContext('2d')!, r = Math.max(6, brushSize / 2);
    const lx = x - layer.x, ly = y - layer.y, sx = Math.max(0, Math.floor(lx + cloneOffset.dx - r)), sy = Math.max(0, Math.floor(ly + cloneOffset.dy - r));
    const sw = Math.min(layer.canvas.width - sx, Math.ceil(r * 2)), sh = Math.min(layer.canvas.height - sy, Math.ceil(r * 2));
    if (sw <= 1 || sh <= 1) return;
    lctx.save(); lctx.globalAlpha = brushOpacity / 100; lctx.beginPath(); lctx.arc(lx, ly, r, 0, Math.PI * 2); lctx.clip(); lctx.drawImage(layer.canvas, sx, sy, sw, sh, lx - r, ly - r, sw, sh); lctx.restore();
  }

  canvas.addEventListener('contextmenu', (e) => { if (viewMode === 'studio' && activeTool === 'clone') e.preventDefault(); });
  canvas.addEventListener('dblclick', () => {
    if (activeTool === 'polyLasso' && polyPoints.length >= 3) {
      selectionMask = createLassoSelection(docW, docH, polyPoints);
      polyPoints = []; updateSelectionUi(); renderComposite();
      showToast('Sélection polygonale créée !');
    }
  });

  canvas.addEventListener('mousedown', (e) => {
    if (!layers.length) return;
    if (viewMode === 'viewer' && activeTool !== 'crop') return;
    const pt = canvasCoords(e), layer = getActiveLayer(); if (!layer) return;

    if (activeTool === 'polyLasso') { polyPoints.push(pt); renderComposite(); return; }
    if (activeTool === 'clone' && (e.altKey || e.button === 2)) { cloneSrc = pt; showToast('Point source défini !'); renderComposite(); return; }
    if (activeTool === 'picker') {
      const px = ctx.getImageData(Math.floor(pt.x), Math.floor(pt.y), 1, 1).data;
      brushColor = rgbToHex(px[0], px[1], px[2]); $<HTMLInputElement>('#psColor').value = brushColor;
      showToast(`Couleur prélevée : ${brushColor}`); return;
    }
    if (activeTool === 'wand') {
      commitLiveSession();
      const lctx = layer.canvas.getContext('2d')!, imgData = lctx.getImageData(0, 0, layer.canvas.width, layer.canvas.height);
      const mask = createFuzzySelection(imgData.data, layer.canvas.width, layer.canvas.height, pt.x - layer.x, pt.y - layer.y, wandTolerance);
      if (e.altKey) { pushUndo(); for (let p = 0; p < mask.data.length; p++) if (mask.data[p] > 0) imgData.data[p * 4 + 3] = 0; lctx.putImageData(imgData, 0, 0); showToast('Zone détourée !'); }
      else { selectionMask = mask; updateSelectionUi(); showToast('Sélection Baguette créée !'); }
      renderComposite(); return;
    }
    if (activeTool === 'selColor') {
      const lctx = layer.canvas.getContext('2d')!, imgData = lctx.getImageData(0, 0, layer.canvas.width, layer.canvas.height);
      const lx = Math.floor(pt.x - layer.x), ly = Math.floor(pt.y - layer.y), i0 = (ly * layer.canvas.width + lx) * 4;
      selectionMask = createColorSelection(imgData.data, layer.canvas.width, layer.canvas.height, imgData.data[i0], imgData.data[i0 + 1], imgData.data[i0 + 2], wandTolerance);
      updateSelectionUi(); renderComposite(); showToast('Sélection par couleur active !'); return;
    }
    if (activeTool === 'bucket') { commitLiveSession(); pushUndo(); floodFillLayer(layer, pt.x, pt.y, brushColor); renderComposite(); updateHistogramUI(); return; }
    if (activeTool === 'text') { const txt = prompt('Texte à ajouter :', 'MON TITRE'); if (txt && txt.trim()) addStyledTextLayer(txt.trim(), pt.x, pt.y); return; }
    if (activeTool === 'spotHeal') {
      commitLiveSession(); pushUndo();
      const lctx = layer.canvas.getContext('2d')!, img = lctx.getImageData(0, 0, layer.canvas.width, layer.canvas.height);
      const res = applySpotHealAt(img.data, layer.canvas.width, layer.canvas.height, pt.x - layer.x, pt.y - layer.y, brushSize / 2, selectionMask);
      lctx.putImageData(new ImageData(new Uint8ClampedArray(res), layer.canvas.width, layer.canvas.height), 0, 0);
      renderComposite(); updateHistogramUI(); return;
    }

    commitLiveSession();
    isDown = true; startPt = pt; lastPt = pt;
    if (activeTool === 'move') { dragLayerOrigin = { x: layer.x, y: layer.y }; pushUndo(); }
    else if (activeTool === 'selRect' || activeTool === 'selEllipse') previewSelRect = { x: pt.x, y: pt.y, w: 0, h: 0 };
    else if (activeTool === 'lasso') lassoPoints = [pt];
    else if (activeTool === 'brush' || activeTool === 'pencil' || activeTool === 'airbrush' || activeTool === 'eraser') { pushUndo(); paintBrushStroke(layer, pt.x, pt.y, pt.x + 0.1, pt.y + 0.1, activeTool); renderComposite(); }
    else if (activeTool === 'dodge' || activeTool === 'burn') { pushUndo(); applyDodgeBurnAt(layer, pt.x, pt.y, activeTool === 'dodge'); renderComposite(); }
    else if (activeTool === 'liquify' || activeTool === 'smudge') pushUndo();
    else if (activeTool === 'sponge') {
      pushUndo();
      const lctx = layer.canvas.getContext('2d')!, img = lctx.getImageData(0, 0, layer.canvas.width, layer.canvas.height);
      const res = applySpongeAt(img.data, layer.canvas.width, layer.canvas.height, pt.x - layer.x, pt.y - layer.y, brushSize / 2, !e.altKey, selectionMask);
      lctx.putImageData(new ImageData(new Uint8ClampedArray(res), layer.canvas.width, layer.canvas.height), 0, 0); renderComposite();
    } else if (activeTool === 'blur') { pushUndo(); applyLocalBlurAt(layer, pt.x, pt.y); renderComposite(); }
    else if (activeTool === 'clone') {
      if (!cloneSrc) { showToast('Alt+Clic d’abord sur la zone source !'); isDown = false; return; }
      pushUndo(); cloneOffset = { dx: cloneSrc.x - pt.x, dy: cloneSrc.y - pt.y }; applyCloneAt(layer, pt.x, pt.y); renderComposite();
    } else if (activeTool === 'gradient') previewGrad = { x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y };
    else if (activeTool === 'crop') cropRect = { x: pt.x, y: pt.y, w: 0, h: 0 };
    else if (activeTool === 'rect' || activeTool === 'circle' || activeTool === 'arrow') previewShape = { x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y };
  });

  window.addEventListener('mousemove', (e) => {
    if (!isDown) return;
    const pt = canvasCoords(e), layer = getActiveLayer(); if (!layer) return;
    if (activeTool === 'move') { layer.x = Math.round(dragLayerOrigin.x + (pt.x - startPt.x)); layer.y = Math.round(dragLayerOrigin.y + (pt.y - startPt.y)); renderComposite(); }
    else if (activeTool === 'selRect' || activeTool === 'selEllipse') { previewSelRect = { x: Math.min(startPt.x, pt.x), y: Math.min(startPt.y, pt.y), w: Math.abs(pt.x - startPt.x), h: Math.abs(pt.y - startPt.y) }; renderComposite(); }
    else if (activeTool === 'lasso') { lassoPoints.push(pt); renderComposite(); }
    else if (activeTool === 'brush' || activeTool === 'pencil' || activeTool === 'airbrush' || activeTool === 'eraser') { paintBrushStroke(layer, lastPt.x, lastPt.y, pt.x, pt.y, activeTool); lastPt = pt; renderComposite(); }
    else if (activeTool === 'dodge' || activeTool === 'burn') { applyDodgeBurnAt(layer, pt.x, pt.y, activeTool === 'dodge'); lastPt = pt; renderComposite(); }
    else if (activeTool === 'liquify') {
      const lctx = layer.canvas.getContext('2d')!, img = lctx.getImageData(0, 0, layer.canvas.width, layer.canvas.height);
      const res = applyLiquifyPush(img.data, layer.canvas.width, layer.canvas.height, lastPt.x - layer.x, lastPt.y - layer.y, pt.x - layer.x, pt.y - layer.y, brushSize, 0.75);
      lctx.putImageData(new ImageData(new Uint8ClampedArray(res), layer.canvas.width, layer.canvas.height), 0, 0); lastPt = pt; renderComposite();
    } else if (activeTool === 'sponge') {
      const lctx = layer.canvas.getContext('2d')!, img = lctx.getImageData(0, 0, layer.canvas.width, layer.canvas.height);
      const res = applySpongeAt(img.data, layer.canvas.width, layer.canvas.height, pt.x - layer.x, pt.y - layer.y, brushSize / 2, !e.altKey, selectionMask);
      lctx.putImageData(new ImageData(new Uint8ClampedArray(res), layer.canvas.width, layer.canvas.height), 0, 0); lastPt = pt; renderComposite();
    } else if (activeTool === 'smudge') { applySmudgeMove(layer, lastPt.x, lastPt.y, pt.x, pt.y); lastPt = pt; renderComposite(); }
    else if (activeTool === 'blur') { applyLocalBlurAt(layer, pt.x, pt.y); lastPt = pt; renderComposite(); }
    else if (activeTool === 'clone') { applyCloneAt(layer, pt.x, pt.y); lastPt = pt; renderComposite(); }
    else if (activeTool === 'gradient') { previewGrad = { x1: startPt.x, y1: startPt.y, x2: pt.x, y2: pt.y }; renderComposite(); }
    else if (activeTool === 'crop') { cropRect = { x: Math.min(startPt.x, pt.x), y: Math.min(startPt.y, pt.y), w: Math.abs(pt.x - startPt.x), h: Math.abs(pt.y - startPt.y) }; renderComposite(); }
    else if (activeTool === 'rect' || activeTool === 'circle' || activeTool === 'arrow') { previewShape = { x1: startPt.x, y1: startPt.y, x2: pt.x, y2: pt.y }; renderComposite(); }
  });

  window.addEventListener('mouseup', () => {
    if (!isDown) return; isDown = false;
    const layer = getActiveLayer();
    if ((activeTool === 'selRect' || activeTool === 'selEllipse') && previewSelRect) {
      selectionMask = previewSelRect.w > 3 && previewSelRect.h > 3
        ? (activeTool === 'selEllipse' ? createEllipseSelection(docW, docH, previewSelRect.x, previewSelRect.y, previewSelRect.w, previewSelRect.h) : createRectSelection(docW, docH, previewSelRect.x, previewSelRect.y, previewSelRect.w, previewSelRect.h))
        : null;
      previewSelRect = null; updateSelectionUi(); renderComposite(); return;
    }
    if (activeTool === 'lasso') { if (lassoPoints.length >= 3) selectionMask = createLassoSelection(docW, docH, lassoPoints); lassoPoints = []; updateSelectionUi(); renderComposite(); return; }
    if (activeTool === 'gradient' && previewGrad && layer) {
      const { x1, y1, x2, y2 } = previewGrad; previewGrad = null;
      if (Math.hypot(x2 - x1, y2 - y1) > 4) {
        pushUndo();
        const tc = getPaintTargetCanvas(layer), lctx = tc.getContext('2d')!, before = selectionMask ? lctx.getImageData(0, 0, tc.width, tc.height).data : null;
        lctx.save(); lctx.globalAlpha = brushOpacity / 100;
        const grd = gradMode === 'radial' ? lctx.createRadialGradient(x1 - layer.x, y1 - layer.y, 0, x1 - layer.x, y1 - layer.y, Math.max(10, Math.hypot(x2 - x1, y2 - y1))) : lctx.createLinearGradient(x1 - layer.x, y1 - layer.y, x2 - layer.x, y2 - layer.y);
        grd.addColorStop(0, brushColor); grd.addColorStop(1, bgColor); lctx.fillStyle = grd; lctx.fillRect(0, 0, tc.width, tc.height); lctx.restore();
        if (before) commitLayerEditWithSelection(layer, before); updateHistogramUI();
      }
      renderComposite(); return;
    }
    if (previewShape && layer) {
      pushUndo(); const lctx = layer.canvas.getContext('2d')!; lctx.save();
      drawShapeOnCtx(lctx, activeTool, previewShape.x1 - layer.x, previewShape.y1 - layer.y, previewShape.x2 - layer.x, previewShape.y2 - layer.y);
      lctx.restore(); previewShape = null; renderComposite(); updateHistogramUI();
    }
  });

  function transformAllLayers(kind: 'rotL' | 'rotR' | 'flipH' | 'flipV') {
    if (!layers.length) return;
    commitLiveSession(); pushUndo();
    const newW = (kind === 'rotL' || kind === 'rotR') ? docH : docW, newH = (kind === 'rotL' || kind === 'rotR') ? docW : docH;
    for (const l of layers) {
      const nc = makeLayerCanvas(newW, newH), nctx = nc.getContext('2d')!; nctx.save();
      if (kind === 'rotL') { nctx.translate(0, newH); nctx.rotate(-Math.PI / 2); } else if (kind === 'rotR') { nctx.translate(newW, 0); nctx.rotate(Math.PI / 2); }
      else if (kind === 'flipH') { nctx.translate(newW, 0); nctx.scale(-1, 1); } else if (kind === 'flipV') { nctx.translate(0, newH); nctx.scale(1, -1); }
      nctx.drawImage(l.canvas, l.x, l.y); nctx.restore(); l.canvas = nc; l.x = 0; l.y = 0;
    }
    docW = newW; docH = newH; selectionMask = null; updateSelectionUi();
    $<HTMLInputElement>('#pvOutW').value = String(docW); $<HTMLInputElement>('#pvOutH').value = String(docH);
    const defaultMime = /\.(jpe?g)$/i.test(currentName) ? 'image/jpeg' : /\.webp$/i.test(currentName) ? 'image/webp' : 'image/png';
    const outFmtEl = root.querySelector<HTMLSelectElement>('#pvOutFmt');
    const vFmtEl = root.querySelector<HTMLSelectElement>('#pvViewerOutFmt');
    if (outFmtEl) outFmtEl.value = defaultMime;
    if (vFmtEl) vFmtEl.value = defaultMime;
    updateExportEstimate();
    renderComposite(); updateHistogramUI();
  }

  $('#pvApplyCropBtn').addEventListener('click', () => {
    if (!cropRect || cropRect.w < 12 || cropRect.h < 12) return showToast('Tracez d’abord un rectangle.');
    commitLiveSession(); pushUndo();
    const nw = Math.round(cropRect.w), nh = Math.round(cropRect.h), ox = Math.round(cropRect.x), oy = Math.round(cropRect.y);
    for (const l of layers) { const nc = makeLayerCanvas(nw, nh); nc.getContext('2d')!.drawImage(l.canvas, ox - l.x, oy - l.y, nw, nh, 0, 0, nw, nh); l.canvas = nc; l.x = 0; l.y = 0; }
    docW = nw; docH = nh; cropRect = null; selectionMask = null; updateSelectionUi();
    $<HTMLInputElement>('#pvOutW').value = String(docW); $<HTMLInputElement>('#pvOutH').value = String(docH);
    const defaultMime = /\.(jpe?g)$/i.test(currentName) ? 'image/jpeg' : /\.webp$/i.test(currentName) ? 'image/webp' : 'image/png';
    const outFmtEl = root.querySelector<HTMLSelectElement>('#pvOutFmt');
    const vFmtEl = root.querySelector<HTMLSelectElement>('#pvViewerOutFmt');
    if (outFmtEl) outFmtEl.value = defaultMime;
    if (vFmtEl) vFmtEl.value = defaultMime;
    updateExportEstimate();
    setTool('move'); renderComposite(); updateHistogramUI(); showToast(`Image recadrée à ${docW} × ${docH} px`);
  });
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

  $('#psSelGrowBtn').addEventListener('click', () => { if (selectionMask) { selectionMask = growSelection(selectionMask, 3); renderComposite(); } });
  $('#psSelInvBtn').addEventListener('click', () => { if (selectionMask) { selectionMask = invertSelection(selectionMask); renderComposite(); } });
  $('#psSelFeatherBtn').addEventListener('click', () => { if (selectionMask) { selectionMask = featherSelection(selectionMask, 6); renderComposite(); showToast('Contours adoucis (6px).'); } });
  $('#psSelDelBtn').addEventListener('click', () => {
    const l = getActiveLayer(); if (!selectionMask || !l) return; pushUndo();
    const lctx = l.canvas.getContext('2d')!, img = lctx.getImageData(0, 0, l.canvas.width, l.canvas.height);
    for (let p = 0; p < selectionMask.data.length; p++) if (selectionMask.data[p] > 0) img.data[p * 4 + 3] = Math.round(img.data[p * 4 + 3] * (1 - selectionMask.data[p] / 255));
    lctx.putImageData(img, 0, 0); renderComposite(); updateHistogramUI();
  });
  $('#psSelClearBtn').addEventListener('click', () => { selectionMask = null; updateSelectionUi(); renderComposite(); });

  // ALL STUDIO ADJUSTMENTS UPDATE LIVE ON INPUT!
  $('#psLiveResetAllBtn').addEventListener('click', () => {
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

  $('#gtCenterBtn').addEventListener('click', () => { const l = getActiveLayer(); if (l) { pushUndo(); l.x = 0; l.y = 0; renderComposite(); } });
  $('#gtFitCanvasBtn').addEventListener('click', () => {
    const l = getActiveLayer(); if (!l) return;
    commitLiveSession(); pushUndo();
    const nc = makeLayerCanvas(docW, docH); nc.getContext('2d')!.drawImage(l.canvas, 0, 0, docW, docH);
    l.canvas = nc; l.x = 0; l.y = 0; renderComposite();
  });

  root.querySelectorAll<HTMLButtonElement>('[data-gflt]').forEach((b) => {
    b.addEventListener('click', () => {
      const f = b.dataset.gflt!;
      if (f === 'gblur') applyGimpFilterToActiveLayer((d, w, h) => applyGaussianBlur(d, w, h, 3, selectionMask), 'Flou Gaussien');
      else if (f === 'motion') applyGimpFilterToActiveLayer((d, w, h) => applyMotionBlur(d, w, h, 14, 0, selectionMask), 'Flou directionnel');
      else if (f === 'radial') applyGimpFilterToActiveLayer((d, w, h) => applyRadialBlur(d, w, h, 12, selectionMask), 'Flou Radial');
      else if (f === 'sharpen') applyGimpFilterToActiveLayer((d, w, h) => applyUnsharpMask(d, w, h, 1.3, 2, selectionMask), 'Netteté');
      else if (f === 'highpass') applyGimpFilterToActiveLayer((d, w, h) => applyHighPass(d, w, h, 4, selectionMask), 'Passe-Haut');
      else if (f === 'bloom') applyGimpFilterToActiveLayer((d, w, h) => applyBloomGlow(d, w, h, 0.55, selectionMask), 'Bloom / Lueur');
      else if (f === 'oil') applyGimpFilterToActiveLayer((d, w, h) => applyOilPaint(d, w, h, 3, selectionMask), 'Peinture Huile');
      else if (f === 'halftone') applyGimpFilterToActiveLayer((d, w, h) => applyHalftone(d, w, h, 8, selectionMask), 'Trame Halftone');
      else if (f === 'chroma') applyGimpFilterToActiveLayer((d, w, h) => applyChromaticAberration(d, w, h, 6, selectionMask), 'Aberration chromatique');
      else if (f === 'emboss') applyGimpFilterToActiveLayer((d, w, h) => applyEmboss(d, w, h, selectionMask), 'Estampage / Relief');
      else if (f === 'edge') applyGimpFilterToActiveLayer((d, w, h) => applyEdgeDetect(d, w, h, selectionMask), 'Contours Sobel');
      else if (f === 'pixelate') applyGimpFilterToActiveLayer((d, w, h) => applyPixelate(d, w, h, 12, selectionMask), 'Pixelliser');
      else if (f === 'noise') applyGimpFilterToActiveLayer((d) => applyNoise(d, 26, true, selectionMask), 'Grain / Bruit');
      else if (f === 'posterize') applyGimpFilterToActiveLayer((d) => applyPosterize(d, 5, selectionMask), 'Postériser');
      else if (f === 'threshold') applyGimpFilterToActiveLayer((d) => applyThreshold(d, 128, selectionMask), 'Seuil N&B');
      else if (f === 'desat') applyGimpFilterToActiveLayer((d) => applyDesaturate(d, 'luminance', selectionMask), 'Désaturer');
      else if (f === 'invert') applyGimpFilterToActiveLayer((d) => applyInvert(d, selectionMask), 'Inverser');
    });
  });

  $('#psAddMaskBtn').addEventListener('click', () => {
    commitLiveSession(); const l = getActiveLayer(); if (!l) return; pushUndo();
    const mc = makeLayerCanvas(l.canvas.width, l.canvas.height), mctx = mc.getContext('2d')!;
    mctx.fillStyle = '#ffffff'; mctx.fillRect(0, 0, mc.width, mc.height);
    if (selectionMask) {
      const img = mctx.getImageData(0, 0, mc.width, mc.height);
      for (let p = 0; p < selectionMask.data.length; p++) { const v = selectionMask.data[p]; img.data[p * 4] = v; img.data[p * 4 + 1] = v; img.data[p * 4 + 2] = v; }
      mctx.putImageData(img, 0, 0);
    }
    l.maskCanvas = mc; l.maskEnabled = true; l.editingMask = true;
    brushColor = '#000000'; $<HTMLInputElement>('#psColor').value = '#000000';
    renderLayersPanel(); renderComposite(); showToast('Masque créé ! Peignez en noir pour masquer, blanc pour révéler.');
  });
  $('#psApplyMaskBtn').addEventListener('click', () => {
    const l = getActiveLayer(); if (!l || !l.maskCanvas) return; pushUndo();
    l.canvas = renderMaskedLayer(l); l.maskCanvas = undefined; l.editingMask = false;
    renderLayersPanel(); renderComposite();
  });
  $('#psLockAlpha').addEventListener('change', (e) => { const l = getActiveLayer(); if (l) l.lockAlpha = (e.target as HTMLInputElement).checked; });
  $('#psEditMaskChk').addEventListener('change', (e) => { const l = getActiveLayer(); if (!l || !l.maskCanvas) return; l.editingMask = (e.target as HTMLInputElement).checked; renderLayersPanel(); });
  const updFx = (fn: (s: LayerStyleFx) => void) => { const l = getActiveLayer(); if (!l) return; fn(l.styles); renderComposite(); };
  $('#fxShadow').addEventListener('change', (e) => updFx((s) => { s.shadowEnabled = (e.target as HTMLInputElement).checked; }));
  $('#fxShadowCol').addEventListener('input', (e) => updFx((s) => { s.shadowColor = (e.target as HTMLInputElement).value; }));
  $('#fxStroke').addEventListener('change', (e) => updFx((s) => { s.strokeEnabled = (e.target as HTMLInputElement).checked; }));
  $('#fxStrokeCol').addEventListener('input', (e) => updFx((s) => { s.strokeColor = (e.target as HTMLInputElement).value; }));
  $('#fxGlow').addEventListener('change', (e) => updFx((s) => { s.glowEnabled = (e.target as HTMLInputElement).checked; }));
  $('#fxGlowCol').addEventListener('input', (e) => updFx((s) => { s.glowColor = (e.target as HTMLInputElement).value; }));

  $('#psQuickTextBtn').addEventListener('click', () => { if (!docW) createBlankDoc(1280, 720, '#0f172a'); const txt = prompt('Texte du titre :', 'MON TITRE'); if (txt && txt.trim()) addStyledTextLayer(txt.trim(), docW / 2, docH / 2); });
  root.querySelectorAll<HTMLButtonElement>('[data-tpl]').forEach((b) => b.addEventListener('click', () => { const [tw, th] = (b.dataset.tpl || '1400x1400').split('x').map(Number); createBlankDoc(tw, th, '#ffffff'); }));
  root.querySelectorAll<HTMLButtonElement>('[data-bggrad]').forEach((b) => {
    b.addEventListener('click', () => {
      if (!docW) createBlankDoc(1280, 720, '#0f172a'); commitLiveSession(); pushUndo();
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

  $('#psAddLayerBtn').addEventListener('click', () => { commitLiveSession(); if (!docW) createBlankDoc(1280, 720, '#ffffff'); pushUndo(); layerSeq++; const nl: Layer = { id: 'l_' + layerSeq, name: `Calque ${layerSeq}`, canvas: makeLayerCanvas(docW, docH), maskEnabled: true, editingMask: false, lockAlpha: false, locked: false, styles: defaultLayerStyle(), x: 0, y: 0, visible: true, opacity: 100, blend: 'source-over' }; layers.push(nl); activeLayerId = nl.id; renderLayersPanel(); });
  $('#psImportImgLayerBtn').addEventListener('click', async () => {
    commitLiveSession(); if (!docW) createBlankDoc(1280, 720, '#ffffff');
    const picked = await rustApi.pickFile([{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg'] }]); if (!picked.length) return;
    const f = await rustApi.readFileDirect(picked[0]), im = new Image();
    await new Promise<void>((res, rej) => { im.onload = () => res(); im.onerror = () => rej(); im.src = `data:${extToMime(f.name)};base64,${f.base64}`; });
    pushUndo(); layerSeq++;
    const lc = makeLayerCanvas(docW, docH), scale = Math.min(1, (docW * 0.65) / im.naturalWidth, (docH * 0.65) / im.naturalHeight);
    const dw = Math.round(im.naturalWidth * scale), dh = Math.round(im.naturalHeight * scale);
    lc.getContext('2d')!.drawImage(im, Math.round((docW - dw) / 2), Math.round((docH - dh) / 2), dw, dh);
    const nl: Layer = { id: 'l_' + layerSeq, name: `🖼️ ${f.name.slice(0, 16)}`, canvas: lc, maskEnabled: true, editingMask: false, lockAlpha: false, locked: false, styles: defaultLayerStyle(), x: 0, y: 0, visible: true, opacity: 100, blend: 'source-over' };
    layers.push(nl); activeLayerId = nl.id; renderLayersPanel(); renderComposite(); setTool('move');
  });
  $('#psDupLayerBtn').addEventListener('click', () => { commitLiveSession(); const l = getActiveLayer(); if (!l) return; pushUndo(); layerSeq++; const c = makeLayerCanvas(l.canvas.width, l.canvas.height); c.getContext('2d')!.drawImage(l.canvas, 0, 0); const copy: Layer = { ...l, id: 'l_' + layerSeq, name: `${l.name} (copie)`, canvas: c, styles: { ...l.styles }, x: l.x + 16, y: l.y + 16 }; layers.push(copy); activeLayerId = copy.id; renderLayersPanel(); renderComposite(); });
  $('#psMergeDownBtn').addEventListener('click', () => {
    commitLiveSession(); const idx = layers.findIndex((x) => x.id === activeLayerId); if (idx <= 0) return showToast('Aucun calque en dessous.');
    pushUndo(); const top = layers[idx], bot = layers[idx - 1], bctx = bot.canvas.getContext('2d')!;
    bctx.save(); bctx.globalAlpha = top.opacity / 100; bctx.globalCompositeOperation = top.blend; bctx.drawImage(renderMaskedLayer(top), 0, 0); bctx.restore();
    layers.splice(idx, 1); activeLayerId = bot.id; renderLayersPanel(); renderComposite();
  });
  $('#psFlattenBtn').addEventListener('click', () => {
    commitLiveSession(); if (layers.length <= 1) return; pushUndo();
    const flat = makeLayerCanvas(docW, docH); renderComposite(flat, false);
    layers = [{ id: 'l_flat', name: 'Image aplatie', canvas: flat, maskEnabled: true, editingMask: false, lockAlpha: false, locked: false, styles: defaultLayerStyle(), x: 0, y: 0, visible: true, opacity: 100, blend: 'source-over' }];
    activeLayerId = 'l_flat'; resetGlobalAdj(); renderLayersPanel(); renderComposite();
  });
  blendSel.addEventListener('change', () => { const l = getActiveLayer(); if (l) { l.blend = blendSel.value as GlobalCompositeOperation; renderComposite(); } });
  $('#psLayerOp').addEventListener('input', (e) => { const l = getActiveLayer(); if (l) { l.opacity = Number((e.target as HTMLInputElement).value); $('#psLayerOpVal').textContent = `${l.opacity}%`; renderComposite(); } });

  async function savePhotoProject() {
    if (!docW) return showToast('Aucun document ouvert.');
    const json = serializeImgProject(exportProjectObject()), blob = new Blob([json], { type: 'application/json' });
    await downloadBlob(blob, `${(currentName || 'montage').replace(/\.[^.]+$/, '')}.toolityy-img`);
  }
  async function pickPhoto() {
    const picked = await rustApi.pickFile([{ name: 'Photos & Projets Toolityy', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'ico', 'avif', 'toolityy-img'] }]);
    if (picked.length) await loadPath(picked[0], true);
  }
  function step(delta: number) { if (siblings.length <= 1) return; sibIndex = (sibIndex + delta + siblings.length) % siblings.length; loadPath(siblings[sibIndex].path, false); }

  $('#pvOpenBtn').addEventListener('click', pickPhoto); $('#pvEmptyOpenBtn').addEventListener('click', pickPhoto);
  $('#pvSaveProjBtn').addEventListener('click', savePhotoProject); $('#pvSaveProjBtn2').addEventListener('click', savePhotoProject);
  $('#pvRecoverAutoBtn').addEventListener('click', async () => { const raw = await rustApi.storeGet<string>(AUTOSAVE_PHOTO_KEY, ''); if (raw) { await loadProjectJson(raw); showToast('Session récupérée !'); } });
  $('#pvNewDocBtn').addEventListener('click', () => createBlankDoc(1280, 720, '#ffffff')); $('#pvEmptyStudioBtn').addEventListener('click', () => createBlankDoc(1280, 720, '#ffffff'));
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
  $('#pvResetAdjBtn').addEventListener('click', resetGlobalAdj); $('#pvViewerResetBtn').addEventListener('click', resetGlobalAdj);
  $('#pvViewerCropBtn').addEventListener('click', () => { setViewMode('studio'); setTool('crop'); });

  const cmp = $('#pvCompareBtn');
  cmp.addEventListener('mousedown', () => { showOriginal = true; renderComposite(); });
  cmp.addEventListener('mouseup', () => { showOriginal = false; renderComposite(); });
  cmp.addEventListener('mouseleave', () => { if (showOriginal) { showOriginal = false; renderComposite(); } });

  root.querySelectorAll<HTMLButtonElement>('[data-pp]').forEach((b) => b.addEventListener('click', () => { const p = PHOTO_PRESETS[b.dataset.pp || 'orig']; if (!p) return; brightness = p.bri; contrast = p.con; saturate = p.sat; sepia = p.sep; grayscale = p.gray; hue = p.hue; vignette = p.vig; blurPx = p.blur; syncSliders(); renderComposite(); }));
  const bindSlider = (id: string, setter: (v: number) => void) => root.querySelector<HTMLInputElement>(id)?.addEventListener('input', (e) => { setter(Number((e.target as HTMLInputElement).value)); syncSliders(); renderComposite(); });
  bindSlider('#pvBri', (v) => (brightness = v)); bindSlider('#pvBriV', (v) => (brightness = v)); bindSlider('#pvCon', (v) => (contrast = v)); bindSlider('#pvConV', (v) => (contrast = v));
  bindSlider('#pvSat', (v) => (saturate = v)); bindSlider('#pvSatV', (v) => (saturate = v)); bindSlider('#pvSep', (v) => (sepia = v)); bindSlider('#pvHue', (v) => (hue = v));
  bindSlider('#pvVig', (v) => (vignette = v)); bindSlider('#pvVigV', (v) => (vignette = v)); bindSlider('#pvBlur', (v) => (blurPx = v));
  $('#pvInv').addEventListener('change', (e) => { invert = (e.target as HTMLInputElement).checked ? 100 : 0; renderComposite(); });

  function updateExportEstimate() {
    if (!docW || !docH) return;
    const fmt = $<HTMLSelectElement>('#pvOutFmt').value;
    if (fmt === 'application/pdf') { $('#pvOutEstSize').textContent = 'Format PDF vectoriel/image'; return; }
    const tw = Math.max(16, Number($<HTMLInputElement>('#pvOutW').value) || docW), th = Math.max(16, Number($<HTMLInputElement>('#pvOutH').value) || docH);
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

  async function exportDocument() {
    if (!docW || !docH) return showToast('Aucune image à enregistrer.');
    let fmt = $<HTMLSelectElement>('#pvOutFmt').value;
    const tw = Math.max(16, Number($<HTMLInputElement>('#pvOutW').value) || docW);
    const th = Math.max(16, Number($<HTMLInputElement>('#pvOutH').value) || docH);
    const full = makeLayerCanvas(docW, docH); renderComposite(full, false);
    const out = makeLayerCanvas(tw, th); out.getContext('2d')!.drawImage(full, 0, 0, tw, th);
    const base = (currentName || 'photo').replace(/\.[^.]+$/, '');
    const defaultExt = fmt === 'image/jpeg' ? 'jpg' : fmt === 'image/webp' ? 'webp' : fmt === 'application/pdf' ? 'pdf' : 'png';

    const encodeCanvasToMime = async (targetMime: string): Promise<Blob | null> => {
      if (targetMime === 'application/pdf' && (window as any).PDFLib) {
        const pdf = await (window as any).PDFLib.PDFDocument.create();
        const jpgBytes = await new Promise<ArrayBuffer>((res) => out.toBlob((b) => b!.arrayBuffer().then(res), 'image/jpeg', exportQuality));
        const emb = await pdf.embedJpg(jpgBytes);
        const pg = pdf.addPage([tw, th]);
        pg.drawImage(emb, { x: 0, y: 0, width: tw, height: th });
        return new Blob([await pdf.save()], { type: 'application/pdf' });
      }
      return await new Promise<Blob | null>((res) => out.toBlob(res, targetMime, exportQuality));
    };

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
      // Always encode in the REAL format matching the chosen file extension!
      const low = outPath.toLowerCase();
      fmt = low.endsWith('.jpg') || low.endsWith('.jpeg')
        ? 'image/jpeg'
        : low.endsWith('.webp')
          ? 'image/webp'
          : low.endsWith('.pdf')
            ? 'application/pdf'
            : 'image/png';
      const blob = await encodeCanvasToMime(fmt);
      if (!blob) return showToast('Impossible d’encoder l’image.');
      const buf = new Uint8Array(await blob.arrayBuffer());
      let bin = '';
      for (let i = 0; i < buf.length; i += 8192) bin += String.fromCharCode(...buf.subarray(i, i + 8192));
      await rustApi.writeBase64File(outPath, btoa(bin));
      showToast(`💾 Enregistré (${fmtBytes(blob.size)}) : ${outPath.split(/[\\/]/).pop()}`);
      return;
    }

    const blob = await encodeCanvasToMime(fmt);
    if (blob) await downloadBlob(blob, `${base}-retouche.${defaultExt}`);
  }

  $('#pvSaveAsBtn').addEventListener('click', exportDocument); $('#pvQuickSaveBtn').addEventListener('click', exportDocument);
  $('#pvExplorerBtn').addEventListener('click', () => { if (currentPath) rustApi.showItemInFolder(currentPath); });
  $('#pvTrashBtn').addEventListener('click', async () => {
    if (!currentPath || !confirm(`Mettre « ${currentName} » à la corbeille ?`)) return;
    await rustApi.trashItem(currentPath); showToast('Photo envoyée à la corbeille.');
    siblings = siblings.filter((s) => s.path !== currentPath);
    if (siblings.length) loadPath(siblings[Math.min(sibIndex, siblings.length - 1)].path, false);
    else { currentPath = null; layers = []; docW = 0; docH = 0; canvas.style.display = 'none'; $('#pvEmpty').style.display = 'block'; renderStrip(); renderLayersPanel(); }
  });
  $('#pvSendExifBtn').addEventListener('click', () => openInToolbox('exif'));
  $('#pvSendIdBtn').addEventListener('click', () => openInToolbox('idphoto'));

  window.addEventListener('keydown', (e) => {
    if (!root.classList.contains('active')) return;
    if ((e.target as HTMLElement)?.tagName === 'INPUT' || (e.target as HTMLElement)?.tagName === 'TEXTAREA' || (e.target as HTMLElement)?.tagName === 'SELECT') return;
    if ((viewMode === 'library' || viewMode === 'develop' || viewMode === 'batch') && lrCtrl?.handleKeydown(e)) {
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); doUndo(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); doRedo(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && viewMode === 'studio' && docW) { e.preventDefault(); selectionMask = createRectSelection(docW, docH, 0, 0, docW, docH); updateSelectionUi(); renderComposite(); return; }
    if (e.key === 'Escape' && selectionMask) { selectionMask = null; updateSelectionUi(); renderComposite(); return; }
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

  return { openFile };
}
