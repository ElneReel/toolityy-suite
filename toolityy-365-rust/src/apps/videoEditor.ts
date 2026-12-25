import { isTauriRuntime, rustApi } from '../api/tauriBridge';
import {
  applyChromaKeyBuffer,
  applyVideoMaskClip,
  computeTransitionState,
  computeVfxFrame,
  detectBeatsFromPeaks,
  evaluateKeyframes,
  evaluateSpeedRamp,
  fadeLevel,
  generateSynthMusicSamples,
  generateSynthSfxSamples,
  getContentEnd,
  layoutSubtitle,
  mapSourceSegments,
  maxClipDuration,
  MUSIC_PRESETS,
  offsetScaleForResize,
  planExport,
  safeFileName,
  samplesToPeaks,
  samplesToWavBlob,
  SFX_PRESETS,
  speedRampRate,
  splitClip,
  trimClipStart,
  upsertKeyframe,
  VFX_CATALOG,
  VIDEO_LUTS
} from './videoEngine';
import {
  type AudioEqKind,
  type CensorModeKind,
  exportSrtContent,
  parseSrtContent,
  parseVidProject,
  serializeVidProject,
  type SerializedVideoClip,
  type SpeedRampKind,
  type SubtitleStyleKind,
  type ToolityyVidProject,
  type TransitionKind,
  type VideoMaskKind,
  type VideoVfxKind,
  type VidTrackState
} from '../utils/projectFormat';
import { videoTools } from '../api/videoTools';
import { openScreenRecorder } from './screenRecorder';
import { cleanCrop, type ClipExtras, createCubeRenderer, cropRect, type CubeLut, fontCss, lutsToJson, parseCube, restoreExtras, rippleRemove, TEXT_FONTS } from './videoExtras';
import { GPU_KEY, gpuAllowed, runVideoTool } from './videoToolDialog';

export interface VideoEditorController {
  addMediaPath(path: string): Promise<void>;
  openProjectPath(path: string): Promise<void>;
  hasUnsavedChanges(): boolean;
}

type TrackKind = 'video1' | 'video2' | 'text' | 'audio';
type LibTabKind = 'luts' | 'vfx' | 'audio' | 'templates';

interface TimelineClip extends SerializedVideoClip, ClipExtras {
  mediaUrl?: string;
  videoEl?: HTMLVideoElement;
  imgEl?: HTMLImageElement;
  audioEl?: HTMLAudioElement;
  peaks?: number[];
  /** Why the media cannot be shown: file gone, or format the player cannot read. */
  problem?: 'absent' | 'unreadable';
  /** Full quality URL while the proxy is playing: the export goes back to it. */
  fullUrl?: string;
}

const AUTOSAVE_VID_KEY = 'autosave_video_v1';
const AUTOSAVE_PREV_KEY = 'autosave_video_prev_v1';
/** One IPC message per part: a whole render as a JSON array exceeds the maximum string size. */
const TEMP_PART_BYTES = 8 * 1024 * 1024;

const esc = (s: string) =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function fmtTimecode(sec: number): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const r = Math.floor(s % 60);
  const ms = Math.floor((s - Math.floor(s)) * 100);
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}.${String(ms).padStart(2, '0')}`;
}

function extToMime(name: string): string {
  const e = (name.split('.').pop() || '').toLowerCase();
  const map: Record<string, string> = {
    mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska', avi: 'video/x-msvideo',
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
    mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', flac: 'audio/flac'
  };
  return map[e] || 'application/octet-stream';
}

const baseName = (p: string) => p.split(/[\\/]/).pop() || p;
const errText = (e: any) => {
  const m = String(e?.message || e);
  return m.includes('FFMPEG_MISSING') ? 'FFmpeg n’est pas installé.' : m;
};

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.onerror = () => rej(r.error || new Error('Lecture impossible.'));
    r.readAsDataURL(blob);
  });
}

function dataUrlToBlob(url: string): Blob {
  const comma = url.indexOf(','), bin = atob(url.slice(comma + 1)), u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return new Blob([u8], { type: url.slice(5, comma).replace(/;base64$/, '') });
}

/** Projects saved before sounds were embedded only kept the preset name. */
function regeneratePreset(name: string): Blob | null {
  const music = MUSIC_PRESETS.find((m) => name.endsWith(m.label));
  if (music) return samplesToWavBlob(generateSynthMusicSamples(music.id, 8.0));
  const sfx = SFX_PRESETS.find((x) => name.endsWith(x.label));
  return sfx ? samplesToWavBlob(generateSynthSfxSamples(sfx.id)) : null;
}

export function mountVideoEditor(
  root: HTMLElement,
  opts: { showToast: (m: string) => void; downloadBlob: (b: Blob, n: string) => Promise<void> }
): VideoEditorController {
  const { showToast, downloadBlob } = opts;

  let clips: TimelineClip[] = [];
  let selectedClipId: string | null = null;
  let clipSeq = 1;
  let playheadSec = 0;
  let isPlaying = false;
  let isExporting = false;
  let cancelExportRequested = false;
  let pxPerSec = 52;
  let projW = 1280;
  let projH = 720;
  let projFps = 30;
  let projName = 'Mon montage';
  let rafId = 0;
  let lastTickMs = 0;
  let snapEnabled = true;
  let beatMarkers: number[] = [];
  let manualMarkers: number[] = [];
  let activeLibTab: LibTabKind = 'luts';
  let hoverLutCss: string | null = null;
  let hoverVfxKind: VideoVfxKind | null = null;
  let centerGuides = { x: false, y: false };

  // Live audio preview & EQ Web Audio state
  let previewAudioEl: HTMLAudioElement | null = null;
  let previewAudioKey: string | null = null;

  const trackState: Record<TrackKind, VidTrackState> = {
    video1: { hidden: false, muted: false, locked: false },
    video2: { hidden: false, muted: false, locked: false },
    text:   { hidden: false, muted: false, locked: false },
    audio:  { hidden: false, muted: false, locked: false }
  };

  let micRec: MediaRecorder | null = null;
  let micStream: MediaStream | null = null;
  let undoStack: string[] = [];
  let redoStack: string[] = [];

  let projPath: string | null = null;
  let revision = 0;
  let savedRevision = 0;
  let cleanFrame = false;
  let onExportEnd: (() => void) | null = null;
  // Bytes of the media that have no file on disk, by clip id. Kept after a deletion so that undo can restore them.
  const embedded = new Map<string, Blob>();
  const embeddedUrls = new WeakMap<Blob, string>();
  /** .cube filters of this project, by key. */
  let customLuts = new Map<string, CubeLut>();
  const applyCube = createCubeRenderer();
  /** Where each clip is drawn, from back to front, to pick it on the monitor. */
  let hitBoxes: { clip: TimelineClip; x: number; y: number; w: number; h: number }[] = [];
  const playablePaths = new Map<string, Promise<string>>();
  const peaksByPath = new Map<string, Promise<number[]>>();
  const isDirty = () => clips.length > 0 && revision !== savedRevision;
  const run = (fn: () => Promise<unknown>) => () => { fn().catch((e) => showToast('Erreur : ' + errText(e))); };

  const chromaCanvas = document.createElement('canvas');
  const chromaCtx = chromaCanvas.getContext('2d', { willReadFrequently: true })!;
  const censorCanvas = document.createElement('canvas');
  const censorCtx = censorCanvas.getContext('2d')!;

  root.innerHTML = `
    <div style="display:flex;flex-direction:column;height:100%;width:100%;background:var(--t-bg);color:var(--t-text);overflow:hidden;position:relative">
      <!-- TOP TOOLBAR -->
      <div class="pv-toolbar" style="gap:5px;flex-wrap:wrap">
        <button class="t-btn t-btn-primary" id="veAddVideoBtn">🎬 + Vidéo/Img</button>
        <button class="t-btn" id="veAddAudioBtn">🎵 + Audio</button>
        <button class="t-btn" id="veAddTextBtn">𝐓 + Titre</button>
        <button class="t-btn" id="veAutoSubBtn" title="Repérer les passages parlés et y placer des sous-titres à compléter (le texte n’est pas reconnu)">🎙️ Repérer la parole</button>
        <button class="t-btn" id="veEditSubsBtn" title="Éditer tous les sous-titres en tableau">💬 Éditer subs</button>
        <button class="t-btn" id="veCutSilencesBtn" title="Couper automatiquement les silences du clip sélectionné">✂️ Sans silences</button>
        <button class="t-btn" id="veBeatsBtn" title="Détecter les temps forts musicaux sur la règle · Maj+clic : les effacer">🥁 Beats</button>
        <button class="t-btn" id="veMarkerBtn" title="Poser un repère au curseur, ou retirer celui qui s’y trouve (M)">🔖 Repère</button>
        <button class="t-btn" id="veRecMicBtn" title="Enregistrer une voix-off au micro">🔴 Micro</button>
        <button class="t-btn" id="veRecScreenBtn" title="Filmer l’écran ou une fenêtre">🖥️ Écran</button>
        <span style="width:1px;height:20px;background:var(--t-border)"></span>
        <button class="t-btn" id="veUndoBtn" title="Annuler (Ctrl+Z)" disabled>↶</button>
        <button class="t-btn" id="veRedoBtn" title="Rétablir (Ctrl+Y)" disabled>↷</button>
        <button class="t-btn" id="veSplitBtn" title="Scinder au curseur (S)">✂️ Scinder</button>
        <button class="t-btn" id="veDupBtn" title="Dupliquer le clip (Ctrl+D)">📑 Dupl.</button>
        <button class="t-btn" id="veDetachAudioBtn" title="Extraire l’audio sur piste dédiée">🔊 Détacher</button>
        <button class="t-btn" id="veFreezeBtn" title="Arrêt sur image au curseur">❄️ Geler</button>
        <button class="t-btn" id="veSnapFrameBtn" title="Exporter l’image actuelle (Miniature PNG)">📸 Frame</button>
        <button class="t-btn" id="veSnapBtn" title="Aimantation magnétique" style="border-color:var(--t-accent)">🧲</button>
        <button class="t-btn" id="veDelClipBtn" style="color:#ef4444" title="Supprimer (Suppr)">🗑️</button>
        <button class="t-btn" id="veRippleBtn" style="color:#ef4444" title="Supprimer et recoller la suite de la piste (Maj+Suppr)">🗑️⇤</button>
        <div style="margin-left:auto;display:flex;gap:4px;align-items:center">
          <button class="t-btn" id="veOpenProjBtn" title="Ouvrir .toolityy-vid">📂</button>
          <button class="t-btn" id="veSaveProjBtn" title="Enregistrer .toolityy-vid (Ctrl+S) · Maj+clic : enregistrer sous">💼</button>
          <button class="t-btn" id="veImpSrtBtn" title="Importer .srt">📄+SRT</button>
          <button class="t-btn" id="veExpSrtBtn" title="Exporter .srt">⬇SRT</button>
          <select class="t-select" id="veResSel" style="width:138px;padding:3px 5px;font-size:0.73rem">
            <option value="1280x720">16:9 HD 720p</option>
            <option value="1920x1080">16:9 Full HD 1080p</option>
            <option value="3840x2160">16:9 Ultra HD 4K</option>
            <option value="1080x1920">9:16 TikTok/Reels</option>
            <option value="2160x3840">9:16 Shorts 4K</option>
            <option value="1080x1080">1:1 Instagram</option>
            <option value="1920x820">21:9 Cinéma</option>
          </select>
          <select class="t-select" id="veFpsSel" style="width:66px;padding:3px 4px;font-size:0.73rem">
            <option value="24">24fps</option>
            <option value="30" selected>30fps</option>
            <option value="60">60fps</option>
          </select>
          <select class="t-select" id="veCodecSel" title="Format des vidéos MP4" style="width:112px;padding:3px 4px;font-size:0.73rem">
            <option value="h264">MP4 H.264 (lu partout)</option>
            <option value="hevc">MP4 HEVC / H.265 (plus léger, appareils récents)</option>
          </select>
          <label style="display:flex;gap:4px;align-items:center;font-size:0.72rem" title="Exporter avec la carte graphique quand elle en est capable"><input type="checkbox" id="veGpu" checked /> Carte graphique</label>
          <button class="t-btn t-btn-primary" id="veExportBtn">💾 Exporter</button>
        </div>
      </div>

      <!-- UPPER WORKSPACE: LEFT PREVIEW LIBRARY + CENTER MONITOR + RIGHT INSPECTOR -->
      <div style="flex:1;min-height:0;display:grid;grid-template-columns:255px minmax(0,1fr) 318px;overflow:hidden">
        <!-- LEFT LIBRARY WITH LIVE PREVIEWS -->
        <aside style="background:var(--t-surface);border-right:1px solid var(--t-border);display:flex;flex-direction:column;min-height:0;overflow:hidden">
          <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:3px;padding:6px;border-bottom:1px solid var(--t-border);background:var(--t-surface-2)">
            <button class="t-btn ve-lib-tab t-btn-primary" data-ltab="luts" style="padding:4px 2px;font-size:0.68rem" title="Filtres de couleur avec aperçu">🎨 LUTs</button>
            <button class="t-btn ve-lib-tab" data-ltab="vfx" style="padding:4px 2px;font-size:0.68rem" title="Effets visuels temps réel">✨ VFX</button>
            <button class="t-btn ve-lib-tab" data-ltab="audio" style="padding:4px 2px;font-size:0.68rem" title="Musiques & SFX avec écoute">🎵 Sons</button>
            <button class="t-btn ve-lib-tab" data-ltab="templates" style="padding:4px 2px;font-size:0.68rem" title="Modèles & Floutage visage">🧩 Mod.</button>
          </div>
          <div id="veLibBody" style="flex:1;overflow-y:auto;padding:8px;display:flex;flex-direction:column;gap:7px;font-size:0.74rem"></div>
        </aside>

        <!-- PREVIEW STAGE -->
        <div style="display:flex;flex-direction:column;align-items:center;justify-content:center;padding:12px;background:#090d16;position:relative;overflow:hidden">
          <canvas id="veCanvas" width="1280" height="720" style="max-width:100%;max-height:calc(100% - 42px);background:#000;border-radius:6px;box-shadow:0 16px 40px rgba(0,0,0,0.55);cursor:grab"></canvas>
          <div style="display:flex;align-items:center;gap:10px;margin-top:8px;color:#e2e8f0;font-size:0.8rem">
            <button class="t-btn" id="veStopBtn" style="padding:3px 9px">⏹ 00:00</button>
            <button class="t-btn t-btn-primary" id="vePlayBtn" style="padding:4px 14px">▶️ Lecture</button>
            <span class="t-mono" id="veTimecode" style="font-weight:700;color:#38bdf8">00:00.00 / 00:10.00</span>
          </div>
          <div id="veEmptyOverlay" style="position:absolute;text-align:center;color:#cbd5e1;max-width:460px">
            <div style="font-size:2.4rem;margin-bottom:6px">🎞️</div>
            <strong>Studio de Montage Vidéo Pro 4K</strong>
            <p style="font-size:0.79rem;opacity:0.85;margin:6px 0 12px">
              Aperçu direct de ${VIDEO_LUTS.filter((l) => l.id !== 'none').length} filtres de couleur et de vos filtres .cube, ${VFX_CATALOG.filter((v) => v.id !== 'none').length} effets, boucles musicales et sons de synthèse, sous-titres karaoké, floutage de visage, fond vert, masques, courbes de vitesse et export 4K.
            </p>
            <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap">
              <button class="t-btn t-btn-primary" id="veEmptyAddBtn">🎬 Importer des médias</button>
              <button class="t-btn" id="veEmptyRecBtn">🖥️ Filmer l’écran</button>
              <button class="t-btn" id="veRecoverBtn" style="display:none">♻️ Récupérer le dernier projet</button>
              <button class="t-btn" id="veRecoverPrevBtn" style="display:none">♻️ Récupérer l’avant-dernier</button>
            </div>
          </div>
          <div id="veExportBanner" style="display:none;position:absolute;bottom:48px;z-index:61;background:rgba(15,23,42,0.95);color:#fff;padding:10px 16px;border-radius:10px;border:1px solid #38bdf8;font-size:0.82rem;gap:10px;align-items:center">
            <span id="veExportTxt">⏳ Exportation…</span>
            <button class="t-btn" id="veCancelExpBtn" style="padding:2px 8px;background:#ef4444;color:#fff;border:none">🛑 Annuler</button>
          </div>
        </div>

        <!-- INSPECTOR -->
        <aside style="background:var(--t-surface);border-left:1px solid var(--t-border);padding:10px;overflow-y:auto;display:flex;flex-direction:column;gap:7px">
          <strong style="font-size:0.84rem">🎛️ Inspecteur Pro (En direct)</strong>
          <div id="veNoClip" class="t-muted" style="font-size:0.76rem">
            Sélectionnez un clip sur la timeline pour modifier transitions, courbes de vitesse, masques, fusion, VFX, keyframes, floutage visage, texte, fond vert ou égaliseur audio.
          </div>
          <div id="veInspector" style="display:none;flex-direction:column;gap:7px;font-size:0.74rem">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:4px">
              <strong id="veClipTitle" style="color:var(--t-accent);overflow:hidden;text-overflow:ellipsis;white-space:nowrap"></strong>
              <button class="t-btn" id="veRelinkBtn" style="display:none;padding:2px 6px;font-size:0.69rem;color:#ef4444" title="Choisir le nouvel emplacement du fichier">🔗 Relier…</button>
              <button class="t-btn" id="veProxyBtn" style="padding:2px 6px;font-size:0.69rem" title="Créer proxy 720p fluide">⚡ Proxy</button>
            </div>

            <div style="display:grid;grid-template-columns:1fr 1fr;gap:5px">
              <label>Début (s) <input type="number" step="0.1" min="0" class="t-input" id="veClipStart" /></label>
              <label>Durée (s) <input type="number" step="0.1" min="0.2" class="t-input" id="veClipDur" /></label>
            </div>

            <!-- CENSOR / BLUR BOX PROPS -->
            <div id="veCensorProps" class="t-card" style="display:none;padding:7px;flex-direction:column;gap:5px">
              <strong style="font-size:0.76rem">🕶️ Zone Flou / Censure Visage</strong>
              <select class="t-select" id="veCensorMode" style="padding:3px;font-size:0.73rem">
                <option value="mosaic">Pixelisation Mosaïque</option>
                <option value="blur">Flou Gaussien Doux</option>
                <option value="black">Barre Noire Totale</option>
              </select>
              <label>Intensité <input type="range" id="veCensorStr" min="6" max="36" value="16" style="width:100%" /></label>
              <label>Largeur (%) <input type="range" id="veCensorW" min="6" max="90" value="26" style="width:100%" /></label>
              <label>Hauteur (%) <input type="range" id="veCensorH" min="6" max="90" value="26" style="width:100%" /></label>
            </div>

            <!-- TEXTE & SOUS-TITRES -->
            <div id="veTextProps" class="t-card" style="display:none;padding:7px;flex-direction:column;gap:5px">
              <strong style="font-size:0.76rem">𝐓 Texte &amp; Style Sous-titre</strong>
              <input type="text" class="t-input" id="veClipText" />
              <div style="display:grid;grid-template-columns:1fr 48px 48px;gap:4px">
                <select class="t-select" id="veSubStyle" style="padding:3px;font-size:0.72rem">
                  <option value="karaoke">Karaoké (mot surligné)</option>
                  <option value="pill">Pilule moderne</option>
                  <option value="neon">Néon fluo</option>
                  <option value="outline">Contour épais</option>
                  <option value="classic">Classique</option>
                </select>
                <input type="color" id="veClipColor" value="#ffffff" title="Couleur texte" style="width:100%;height:26px" />
                <input type="color" id="veClipHiCol" value="#facc15" title="Couleur surlignage karaoké" style="width:100%;height:26px" />
              </div>
              <label>Police <input class="t-input" id="veClipFont" list="veFontList" placeholder="Segoe UI" title="Choisissez une police, ou écrivez le nom d’une police installée" /></label>
              <datalist id="veFontList"></datalist>
              <label>Taille <span class="t-mono" id="veClipFszVal">54</span><input type="range" id="veClipFsz" min="18" max="140" value="54" style="width:100%" /></label>
            </div>

            <!-- TRANSITIONS, MASQUES, FUSION & EFFETS -->
            <details open class="t-card" style="padding:7px">
              <summary style="cursor:pointer;font-weight:700;font-size:0.76rem">✨ Transitions, Masques, Fusion &amp; VFX</summary>
              <div style="display:flex;flex-direction:column;gap:5px;margin-top:6px">
                <div style="display:grid;grid-template-columns:1fr 56px 32px;gap:4px">
                  <select class="t-select" id="veTransIn" style="padding:3px;font-size:0.72rem">
                    <option value="none">Transition : Aucune</option>
                    <option value="crossfade">Fondu enchaîné</option>
                    <option value="fadeBlack">Fondu au noir</option>
                    <option value="slideLeft">Glissement gauche</option>
                    <option value="slideRight">Glissement droite</option>
                    <option value="zoomIn">Zoom dynamique</option>
                    <option value="wipeRight">Balayage latéral</option>
                    <option value="flash">⚡ Flash lumineux</option>
                    <option value="glitch">Glitch passage</option>
                  </select>
                  <input type="number" step="0.1" min="0.1" max="3" class="t-input" id="veTransDur" value="0.5" title="Durée transition (s)" />
                  <button class="t-btn t-btn-primary" id="vePrevTransBtn" style="padding:2px 4px" title="Aperçu transition">▶</button>
                </div>
                <select class="t-select" id="veMaskSel" style="padding:3px;font-size:0.72rem">
                  <option value="none">Masque : Aucun</option>
                  <option value="circle">⭕ Cercle (Facecam / Webcam)</option>
                  <option value="rounded">▢ Cadre coins arrondis</option>
                  <option value="splitLeft">◧ Écran partagé — Gauche</option>
                  <option value="splitRight">◨ Écran partagé — Droite</option>
                  <option value="splitTop">⬒ Écran partagé — Haut</option>
                  <option value="splitBottom">⬓ Écran partagé — Bas</option>
                  <option value="heart">❤️ Forme Cœur</option>
                  <option value="star">⭐ Forme Étoile</option>
                </select>
                <select class="t-select" id="veBlendSel" style="padding:3px;font-size:0.72rem">
                  <option value="source-over">Mode Fusion : Normal</option>
                  <option value="screen">Écran (Screen — fond noir transparent)</option>
                  <option value="multiply">Produit (Multiply)</option>
                  <option value="overlay">Incrustation (Overlay)</option>
                  <option value="lighten">Éclaircir (Lighten)</option>
                  <option value="difference">Différence</option>
                </select>
                <select class="t-select" id="veVfxSel" style="padding:3px;font-size:0.72rem"></select>
                <label style="display:flex;gap:5px;align-items:center"><input type="checkbox" id="veAutoBlurBg" /> Fond flouté auto (pour TikTok 9:16)</label>
                <div style="display:flex;gap:4px;align-items:center">
                  <button class="t-btn t-btn-primary" id="veAddKfBtn" style="flex:1;padding:3px 7px;font-size:0.72rem">◆ + Image clé ici</button>
                  <button class="t-btn" id="veClearKfBtn" style="padding:3px 7px;font-size:0.72rem">✕</button>
                </div>
                <div id="veKfList" class="t-muted" style="font-size:0.69rem"></div>
              </div>
            </details>

            <!-- TRANSFORMATION & COLORIMETRIE / LUT -->
            <details class="t-card" style="padding:7px">
              <summary style="cursor:pointer;font-weight:700;font-size:0.76rem">🎨 Étalonnage Couleur &amp; Transformation</summary>
              <div style="display:flex;flex-direction:column;gap:4px;margin-top:6px">
                <select class="t-select" id="veLutSel" style="padding:3px;font-size:0.73rem"></select>
                <div style="display:flex;gap:4px;align-items:center"><button class="t-btn" id="veCubeBtn" style="flex:1;padding:3px 7px;font-size:0.72rem" title="Appliquer un filtre de couleur .cube">📥 Filtre .cube…</button><button class="t-btn" id="veCubeDelBtn" style="padding:3px 7px;font-size:0.72rem" title="Retirer le filtre .cube">✕</button></div>
                <div id="veCubeName" class="t-muted" style="font-size:0.69rem"></div>
                <span>Recadrer (% retirés : gauche, haut, droite, bas)</span>
                <div style="display:grid;grid-template-columns:1fr 1fr 1fr 1fr;gap:4px">
                  <input type="number" min="0" max="90" class="t-input" id="veCropL" title="À gauche" />
                  <input type="number" min="0" max="90" class="t-input" id="veCropT" title="En haut" />
                  <input type="number" min="0" max="90" class="t-input" id="veCropR" title="À droite" />
                  <input type="number" min="0" max="90" class="t-input" id="veCropB" title="En bas" />
                </div>
                <button class="t-btn" id="veStabBtn" style="padding:3px 7px;font-size:0.72rem">🎥 Stabiliser cette vidéo…</button>
                <label>Opacité <span class="t-mono" id="veClipOpVal">100%</span><input type="range" id="veClipOp" min="0" max="100" value="100" style="width:100%" /></label>
                <label>Échelle <span class="t-mono" id="veClipScaleVal">100%</span><input type="range" id="veClipScale" min="20" max="250" value="100" style="width:100%" /></label>
                <div style="display:grid;grid-template-columns:1fr 1fr 1fr 1fr;gap:4px">
                  <input type="number" class="t-input" id="veClipX" value="0" title="Position X" />
                  <input type="number" class="t-input" id="veClipY" value="0" title="Position Y" />
                  <button class="t-btn" id="veMirrorHBtn" title="Miroir horizontal">⇄</button>
                  <button class="t-btn" id="veMirrorVBtn" title="Miroir vertical">⇅</button>
                </div>
                <label>Rotation (°) <input type="range" id="veClipRot" min="-180" max="180" value="0" style="width:100%" /></label>
                <label>Luminosité <input type="range" id="veClipBri" min="40" max="180" value="100" style="width:100%" /></label>
                <label>Contraste <input type="range" id="veClipCon" min="40" max="180" value="100" style="width:100%" /></label>
                <label>Saturation <input type="range" id="veClipSat" min="0" max="200" value="100" style="width:100%" /></label>
                <label>Température <input type="range" id="veClipTemp" min="-45" max="45" value="0" style="width:100%" /></label>
                <label>Teinte (Hue) <input type="range" id="veClipHue" min="-180" max="180" value="0" style="width:100%" /></label>
                <label>Flou (px) <input type="range" id="veClipBlur" min="0" max="16" value="0" style="width:100%" /></label>
                <label>Vignette <input type="range" id="veClipVig" min="0" max="80" value="0" style="width:100%" /></label>
              </div>
            </details>

            <!-- CHROMA KEY, SPEED RAMP & AUDIO EQ -->
            <details class="t-card" style="padding:7px">
              <summary style="cursor:pointer;font-weight:700;font-size:0.76rem">🟢 Fond vert, Vitesse &amp; Audio EQ</summary>
              <div style="display:flex;flex-direction:column;gap:4px;margin-top:6px">
                <label style="display:flex;gap:6px;align-items:center"><input type="checkbox" id="veChromaEn" /> Chroma Key <input type="color" id="veChromaCol" value="#00ff00" style="margin-left:auto" /></label>
                <label>Tolérance fond vert <input type="range" id="veChromaTol" min="10" max="90" value="42" style="width:100%" /></label>
                <label>Volume <span class="t-mono" id="veClipVolVal">100%</span><input type="range" id="veClipVol" min="0" max="200" value="100" style="width:100%" /></label>
                <label>Vitesse <span class="t-mono" id="veClipSpdVal">1.0x</span><input type="range" id="veClipSpd" min="0.25" max="4" step="0.25" value="1" style="width:100%" /></label>
                <select class="t-select" id="veSpeedRampSel" style="padding:3px;font-size:0.72rem">
                  <option value="flat">Courbe Vitesse : Constante</option>
                  <option value="montage">⚡ Montage Épique</option>
                  <option value="bullet">🎯 Bullet Time</option>
                  <option value="rampUp">🚀 Accélération</option>
                  <option value="rampDown">🛑 Décélération</option>
                </select>
                <select class="t-select" id="veAudioEqSel" style="padding:3px;font-size:0.72rem">
                  <option value="normal">Égaliseur Audio : Normal</option>
                  <option value="podcast">🎙️ Voix Podcast / Radio</option>
                  <option value="bass">🔊 Bass Boost</option>
                  <option value="denoise">Coupe graves et aigus</option>
                  <option value="phone">📞 Effet Téléphone</option>
                  <option value="echo">🏛️ Écho Cathédrale</option>
                </select>
                <button class="t-btn" id="veDenoiseBtn" style="padding:3px 7px;font-size:0.72rem">🧹 Réduire le bruit de fond…</button>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px">
                  <label>Fondu in (s)<input type="number" step="0.1" min="0" max="5" class="t-input" id="veClipFadeIn" /></label>
                  <label>Fondu out (s)<input type="number" step="0.1" min="0" max="5" class="t-input" id="veClipFadeOut" /></label>
                </div>
              </div>
            </details>
          </div>
        </aside>
      </div>

      <!-- LOWER MULTITRACK TIMELINE -->
      <div style="height:242px;background:var(--t-surface);border-top:1px solid var(--t-border);display:flex;flex-direction:column;overflow:hidden">
        <div style="display:flex;align-items:center;gap:10px;padding:5px 12px;background:var(--t-surface-2);border-bottom:1px solid var(--t-border);font-size:0.74rem">
          <strong>⏱️ Timeline Multipiste</strong>
          <span class="t-muted">Glissez le centre = déplacer, aussi d’une piste à l’autre · Bords = rogner · 👁/🔊/🔒 par piste · ←/→ = image par image · Survolez LUT/VFX à gauche = aperçu direct</span>
          <label style="margin-left:auto;display:flex;align-items:center;gap:5px">Zoom <input type="range" id="veZoom" min="20" max="150" value="52" style="width:80px" /></label>
        </div>
        <div id="veTimelineScroll" style="flex:1;overflow:auto;position:relative;user-select:none">
          <div id="veRuler" style="height:24px;margin-left:134px;border-bottom:1px solid var(--t-border);position:relative;cursor:pointer;background:var(--t-surface-2)"></div>
          <div id="veTracksWrap" style="position:relative">
            ${(['video1', 'video2', 'text', 'audio'] as TrackKind[]).map((tk) => `
              <div class="ve-track-row" data-track="${tk}" style="display:flex;height:46px;border-bottom:1px solid var(--t-border)">
                <div style="width:134px;flex-shrink:0;padding:3px 6px;background:var(--t-surface-2);border-right:1px solid var(--t-border);font-size:0.7rem;font-weight:700;display:flex;align-items:center;justify-content:space-between;gap:2px">
                  <span>${tk === 'video1' ? '🎬 V1' : tk === 'video2' ? '🖼️ V2' : tk === 'text' ? '𝐓 Sub' : '🎵 Aud'}</span>
                  <span style="display:flex;gap:2px">
                    <button class="t-btn ve-thide" data-thide="${tk}" style="padding:1px 3px;font-size:0.63rem" title="Masquer piste">👁</button>
                    <button class="t-btn ve-tmute" data-tmute="${tk}" style="padding:1px 3px;font-size:0.63rem" title="Muter piste">🔊</button>
                    <button class="t-btn ve-tlock" data-tlock="${tk}" style="padding:1px 3px;font-size:0.63rem" title="Verrouiller piste">🔓</button>
                  </span>
                </div>
                <div class="ve-track-lane" data-lane="${tk}" style="position:relative;flex:1;min-width:1600px;background:var(--t-bg)"></div>
              </div>
            `).join('')}
            <div id="vePlayhead" style="position:absolute;top:0;bottom:0;left:134px;width:2px;background:#ef4444;pointer-events:none;z-index:10"></div>
          </div>
        </div>
      </div>

      <!-- Blocks the editor during an export: every change would end up in the video -->
      <div id="veExportShield" style="display:none;position:absolute;inset:0;z-index:60;background:rgba(0,0,0,0.12);cursor:progress"></div>

      <!-- SUBTITLE BULK EDITOR OVERLAY -->
      <div id="veSubModal" style="display:none;position:absolute;inset:0;background:rgba(15,23,42,0.72);z-index:40;align-items:center;justify-content:center;padding:20px">
        <div class="t-card" style="width:100%;max-width:560px;max-height:80vh;display:flex;flex-direction:column;gap:10px">
          <div style="display:flex;justify-content:space-between;align-items:center">
            <strong>💬 Éditeur rapide de sous-titres &amp; titres</strong>
            <button class="t-btn" id="veCloseSubModal">✕</button>
          </div>
          <div id="veSubList" style="overflow-y:auto;display:flex;flex-direction:column;gap:6px;max-height:55vh"></div>
          <button class="t-btn t-btn-primary" id="veSaveSubModal">✓ Fermer et appliquer</button>
        </div>
      </div>
    </div>
  `;

  const $ = <T extends HTMLElement>(s: string) => root.querySelector(s) as T;
  const canvas = $<HTMLCanvasElement>('#veCanvas');
  const ctx = canvas.getContext('2d')!;
  $<HTMLSelectElement>('#veLutSel').innerHTML = VIDEO_LUTS.map((l) => `<option value="${l.id}">${esc(l.label)}</option>`).join('');
  $('#veFontList').innerHTML = TEXT_FONTS.map((f) => `<option value="${f}"></option>`).join('');
  $<HTMLSelectElement>('#veVfxSel').innerHTML = VFX_CATALOG.map((v) => `<option value="${v.id}">${esc(v.label)}</option>`).join('');

  // Kept in memory: the first automatic save of this session would otherwise replace it.
  let recoverRaw = '', recoverPrevRaw = '';
  const recoverReady = (async () => {
    try {
      const saved = await rustApi.storeGet<string>(AUTOSAVE_VID_KEY, ''), prev = await rustApi.storeGet<string>(AUTOSAVE_PREV_KEY, '');
      if (saved && saved.includes('"toolityy-vid"')) { recoverRaw = saved; $('#veRecoverBtn').style.display = 'inline-flex'; }
      if (prev && prev.includes('"toolityy-vid"')) { recoverPrevRaw = prev; $('#veRecoverPrevBtn').style.display = 'inline-flex'; }
    } catch { /* ignore */ }
  })();

  function stopSoundPreview() {
    if (previewAudioEl) {
      previewAudioEl.pause();
      if (previewAudioEl.src.startsWith('blob:')) URL.revokeObjectURL(previewAudioEl.src);
      previewAudioEl = null;
    }
    previewAudioKey = null;
  }

  function playSamplePreview(key: string, samples: Float32Array) {
    if (previewAudioKey === key) {
      stopSoundPreview();
      renderLibraryPanel();
      return;
    }
    stopSoundPreview();
    const blob = samplesToWavBlob(samples, 44100);
    const url = URL.createObjectURL(blob);
    const aud = new Audio(url);
    previewAudioEl = aud;
    previewAudioKey = key;
    aud.onended = () => { stopSoundPreview(); renderLibraryPanel(); };
    aud.play().catch(() => {});
    renderLibraryPanel();
  }

  function addSynthAudioToTimeline(label: string, samples: Float32Array, durSec: number, withUndo = true) {
    if (isLocked('audio')) return;
    stopSoundPreview();
    if (withUndo) pushUndo();
    clipSeq++;
    const blob = samplesToWavBlob(samples, 44100);
    const url = URL.createObjectURL(blob);
    const c: TimelineClip = {
      id: 'vc_' + clipSeq, track: 'audio', name: label, mediaType: 'audio',
      mediaUrl: url, audioEl: makeMediaEl('audio', url) as HTMLAudioElement, peaks: samplesToPeaks(samples, 80),
      startSec: playheadSec, durationSec: durSec, inOffsetSec: 0,
      volume: 100, speed: 1, speedRamp: 'flat', audioEq: 'normal', opacity: 100,
      brightness: 100, contrast: 100, saturate: 100, fadeInSec: 0.1, fadeOutSec: 0.1,
      scale: 100, xOffset: 0, yOffset: 0
    };
    embedded.set(c.id, blob);
    clips.push(c);
    selectedClipId = c.id;
    renderTimeline(); syncInspector(); showToast(`Ajouté : ${label}`);
  }

  function addCensorBoxClip() {
    if (isLocked('video2')) return;
    pushUndo(); clipSeq++;
    const c: TimelineClip = {
      id: 'vc_' + clipSeq, track: 'video2', name: '🕶️ Zone Flou / Censure', mediaType: 'censor',
      startSec: playheadSec, durationSec: 4, inOffsetSec: 0,
      volume: 0, speed: 1, opacity: 100, brightness: 100, contrast: 100, saturate: 100,
      fadeInSec: 0, fadeOutSec: 0, scale: 100, xOffset: 0, yOffset: 0,
      censorMode: 'mosaic', censorW: 26, censorH: 26, censorStrength: 16, keyframes: []
    };
    clips.push(c); selectedClipId = c.id;
    renderTimeline(); syncInspector(); renderFrame();
    showToast('🕶️ Zone de flou ajoutée ! Glissez-la sur le moniteur.');
  }

  function renderLibraryPanel() {
    const body = $('#veLibBody');
    if (activeLibTab === 'luts') {
      body.innerHTML = `
        <div class="t-muted" style="font-size:0.7rem">Survolez pour prévisualiser sur le moniteur · Cliquez pour appliquer :</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px">
          ${VIDEO_LUTS.map((l) => `
            <button class="t-btn ve-lut-card" data-lut="${l.id}" style="display:flex;flex-direction:column;padding:4px;gap:4px;height:auto">
              <div style="width:100%;height:34px;border-radius:4px;background:linear-gradient(135deg,#0ea5e9,#f59e0b,#ec4899);filter:${l.filterCss || 'none'}"></div>
              <span style="font-size:0.66rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;width:100%">${esc(l.label)}</span>
            </button>
          `).join('')}
        </div>
      `;
      body.querySelectorAll<HTMLButtonElement>('.ve-lut-card').forEach((btn) => {
        const lut = VIDEO_LUTS.find((x) => x.id === btn.dataset.lut);
        btn.addEventListener('mouseenter', () => { hoverLutCss = lut?.filterCss ?? null; renderFrame(); });
        btn.addEventListener('mouseleave', () => { hoverLutCss = null; renderFrame(); });
        btn.addEventListener('click', () => {
          hoverLutCss = null;
          const target = clips.find((c) => c.id === selectedClipId && (c.mediaType === 'video' || c.mediaType === 'image'))
            || clips.find((c) => c.mediaType === 'video' || c.mediaType === 'image');
          if (!target) return showToast('Importez d’abord une vidéo ou image.');
          if (isLocked(target.track)) return;
          pushUndo();
          target.lutPreset = btn.dataset.lut || 'none';
          selectedClipId = target.id;
          syncInspector(); renderFrame(); showToast(`Filtre appliqué : ${lut?.label}`);
        });
      });
      return;
    }

    if (activeLibTab === 'vfx') {
      body.innerHTML = `
        <div class="t-muted" style="font-size:0.7rem">Survolez pour prévisualiser l’effet en direct · Cliquez pour appliquer :</div>
        ${VFX_CATALOG.map((v) => `
          <button class="t-btn ve-vfx-card" data-vfx="${v.id}" style="display:flex;align-items:center;gap:7px;padding:6px;text-align:left;height:auto">
            <span style="width:26px;height:26px;border-radius:5px;flex-shrink:0;border:1px solid var(--t-border);background:${v.swatch}"></span>
            <span style="flex:1;min-width:0"><strong>${esc(v.label)}</strong><br><span class="t-muted" style="font-size:0.65rem">${esc(v.desc)}</span></span>
          </button>
        `).join('')}
      `;
      body.querySelectorAll<HTMLButtonElement>('.ve-vfx-card').forEach((btn) => {
        btn.addEventListener('mouseenter', () => { hoverVfxKind = (btn.dataset.vfx as VideoVfxKind) || null; renderFrame(); });
        btn.addEventListener('mouseleave', () => { hoverVfxKind = null; renderFrame(); });
        btn.addEventListener('click', () => {
          hoverVfxKind = null;
          const target = clips.find((c) => c.id === selectedClipId && (c.mediaType === 'video' || c.mediaType === 'image'))
            || clips.find((c) => c.mediaType === 'video' || c.mediaType === 'image');
          if (!target) return showToast('Importez d’abord une vidéo ou image.');
          if (isLocked(target.track)) return;
          pushUndo();
          target.vfxKind = (btn.dataset.vfx as VideoVfxKind) || 'none';
          selectedClipId = target.id;
          syncInspector(); renderFrame(); showToast(`Effet VFX appliqué : ${btn.dataset.vfx}`);
        });
      });
      return;
    }

    if (activeLibTab === 'audio') {
      body.innerHTML = `
        <div class="t-muted" style="font-size:0.7rem">Boucles de synthèse de 8 secondes, libres de droits (▶ écouter / + ajouter) :</div>
        ${MUSIC_PRESETS.map((m) => `
          <div style="display:flex;align-items:center;gap:4px;padding:4px 6px;border:1px solid var(--t-border);border-radius:7px;background:var(--t-surface-2)">
            <button class="t-btn ve-prev-beat ${previewAudioKey === 'm:' + m.id ? 't-btn-primary' : ''}" data-pbeat="${m.id}" style="padding:2px 6px">${previewAudioKey === 'm:' + m.id ? '⏹' : '▶'}</button>
            <span style="flex:1;font-weight:600;font-size:0.71rem">${esc(m.label)}</span>
            <button class="t-btn t-btn-primary ve-add-beat" data-abeat="${m.id}" style="padding:2px 6px">+</button>
          </div>
        `).join('')}
        <div class="t-muted" style="font-size:0.7rem;margin-top:4px">Effets sonores SFX (▶ écouter / + ajouter) :</div>
        ${SFX_PRESETS.map((s) => `
          <div style="display:flex;align-items:center;gap:4px;padding:4px 6px;border:1px solid var(--t-border);border-radius:7px;background:var(--t-surface-2)">
            <button class="t-btn ve-prev-sfx ${previewAudioKey === 's:' + s.id ? 't-btn-primary' : ''}" data-psfx="${s.id}" style="padding:2px 6px">${previewAudioKey === 's:' + s.id ? '⏹' : '▶'}</button>
            <span style="flex:1;font-weight:600;font-size:0.71rem">${esc(s.label)}</span>
            <button class="t-btn ve-add-sfx" data-asfx="${s.id}" style="padding:2px 6px">+</button>
          </div>
        `).join('')}
      `;
      body.querySelectorAll<HTMLButtonElement>('.ve-prev-beat').forEach((b) => {
        b.addEventListener('click', () => playSamplePreview('m:' + b.dataset.pbeat, generateSynthMusicSamples(b.dataset.pbeat!, 3.5)));
      });
      body.querySelectorAll<HTMLButtonElement>('.ve-add-beat').forEach((b) => {
        b.addEventListener('click', () => {
          const item = MUSIC_PRESETS.find((x) => x.id === b.dataset.abeat);
          addSynthAudioToTimeline(`🎵 ${item?.label || b.dataset.abeat}`, generateSynthMusicSamples(b.dataset.abeat!, 8.0), 8.0);
        });
      });
      body.querySelectorAll<HTMLButtonElement>('.ve-prev-sfx').forEach((b) => {
        b.addEventListener('click', () => playSamplePreview('s:' + b.dataset.psfx, generateSynthSfxSamples(b.dataset.psfx!)));
      });
      body.querySelectorAll<HTMLButtonElement>('.ve-add-sfx').forEach((b) => {
        b.addEventListener('click', () => {
          const item = SFX_PRESETS.find((x) => x.id === b.dataset.asfx);
          const samples = generateSynthSfxSamples(b.dataset.asfx!);
          addSynthAudioToTimeline(`SFX ${item?.label || b.dataset.asfx}`, samples, Math.max(0.4, samples.length / 44100));
        });
      });
      return;
    }

    body.innerHTML = `
      <div class="t-muted" style="font-size:0.7rem">Modèles créateurs &amp; outils vie privée en 1 clic :</div>
      <button class="t-btn" id="veTplCensor" style="text-align:left;padding:7px;height:auto;border-color:#ec4899">
        <strong>🕶️ Zone Flou / Censure Visage</strong><br><span class="t-muted" style="font-size:0.66rem">Mosaïque / Flou / Noir + suivi keyframes</span>
      </button>
      <button class="t-btn" id="veTplSub" style="text-align:left;padding:7px;height:auto">
        <strong>🔔 Bouton S’abonner animé</strong><br><span class="t-muted" style="font-size:0.66rem">Call-to-Action YouTube / Shorts</span>
      </button>
      <button class="t-btn" id="veTplLower" style="text-align:left;padding:7px;height:auto">
        <strong>📺 Bandeau Présentateur</strong><br><span class="t-muted" style="font-size:0.66rem">Lower-Third Nom &amp; Titre pro</span>
      </button>
      <button class="t-btn" id="veTplCount" style="text-align:left;padding:7px;height:auto">
        <strong>⏱️ Compte à rebours 3-2-1-GO</strong><br><span class="t-muted" style="font-size:0.66rem">Intro dynamique + son Ding</span>
      </button>
    `;
    $('#veTplCensor').addEventListener('click', addCensorBoxClip);
    $('#veTplSub').addEventListener('click', () => {
      if (isLocked('text')) return;
      pushUndo(); clipSeq++;
      clips.push({ id: 'vc_' + clipSeq, track: 'text', name: '🔔 S’abonner', startSec: playheadSec, durationSec: 3.5, inOffsetSec: 0, mediaType: 'text', text: '🔔 ABONNE-TOI & ACTIVE LA CLOCHE', textColor: '#ffffff', hiColor: '#ef4444', fontSize: 44, subtitleStyle: 'pill', volume: 100, speed: 1, opacity: 100, brightness: 100, contrast: 100, saturate: 100, fadeInSec: 0.2, fadeOutSec: 0.2, scale: 100, xOffset: 0, yOffset: 0 });
      renderTimeline(); renderFrame();
    });
    $('#veTplLower').addEventListener('click', () => {
      if (isLocked('text')) return;
      pushUndo(); clipSeq++;
      clips.push({ id: 'vc_' + clipSeq, track: 'text', name: '📺 Bandeau', startSec: playheadSec, durationSec: 4, inOffsetSec: 0, mediaType: 'text', text: 'ALEX MARTIN • CRÉATEUR VIDÉO', textColor: '#ffffff', hiColor: '#3b82f6', fontSize: 42, subtitleStyle: 'pill', volume: 100, speed: 1, opacity: 100, brightness: 100, contrast: 100, saturate: 100, fadeInSec: 0.2, fadeOutSec: 0.2, scale: 100, xOffset: Math.round(-140 * refScale()), yOffset: Math.round(20 * refScale()) });
      renderTimeline(); renderFrame();
    });
    $('#veTplCount').addEventListener('click', () => {
      if (isLocked('text')) return;
      pushUndo();
      ['3', '2', '1', 'GO ! 🚀'].forEach((n, idx) => {
        clipSeq++;
        clips.push({ id: 'vc_' + clipSeq, track: 'text', name: `⏱️ ${n}`, startSec: playheadSec + idx * 0.85, durationSec: 0.8, inOffsetSec: 0, mediaType: 'text', text: n, textColor: '#38bdf8', hiColor: '#facc15', fontSize: 92, subtitleStyle: 'neon', volume: 100, speed: 1, opacity: 100, brightness: 100, contrast: 100, saturate: 100, fadeInSec: 0.05, fadeOutSec: 0.1, scale: 100, xOffset: 0, yOffset: Math.round(-180 * refScale()) });
      });
      const ding = generateSynthSfxSamples('ding');
      addSynthAudioToTimeline('SFX 🔔 Ding', ding, ding.length / 44100, false);
      renderTimeline(); renderFrame();
    });
  }

  root.querySelectorAll<HTMLButtonElement>('.ve-lib-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      root.querySelectorAll('.ve-lib-tab').forEach((x) => x.classList.remove('t-btn-primary'));
      btn.classList.add('t-btn-primary');
      activeLibTab = btn.dataset.ltab as LibTabKind;
      renderLibraryPanel();
    });
  });

  /** Offsets and strengths are written for a 720p picture. */
  function refScale() { return Math.min(projW, projH) / 720; }

  function serializeClipsList(): SerializedVideoClip[] {
    return clips.map(({ videoEl: _v, imgEl: _i, audioEl: _a, mediaUrl: _u, peaks: _p, problem: _pb, fullUrl: _f, ...rest }) => rest);
  }

  const snapshot = () => JSON.stringify({ w: projW, h: projH, clips: serializeClipsList() });

  function pushUndo(state = snapshot()) {
    undoStack.push(state);
    if (undoStack.length > 35) undoStack.shift();
    redoStack = [];
    lastEditKey = '';
    $<HTMLButtonElement>('#veUndoBtn').disabled = false; $<HTMLButtonElement>('#veRedoBtn').disabled = true;
    markChanged();
  }

  // Inspector edits: a whole slider move or word typed is a single undo step.
  let editControl = '', lastEditKey = '', lastEditMs = 0;
  function pushUndoForEdit(clipId: string) {
    const key = `${clipId}/${editControl}`, now = Date.now();
    if (key !== lastEditKey || now - lastEditMs > 1000) { pushUndo(); lastEditKey = key; } else markChanged();
    lastEditMs = now;
  }

  function markChanged() { revision++; scheduleAutosave(); }

  let autosaveTimer: any = null;
  let autosavePending = false;
  function scheduleAutosave() {
    clearTimeout(autosaveTimer);
    autosavePending = true;
    autosaveTimer = setTimeout(() => { void flushAutosave(); }, 3000);
  }
  async function flushAutosave() {
    clearTimeout(autosaveTimer);
    if (!autosavePending || !clips.length) return;
    autosavePending = false;
    try {
      await recoverReady;
      if (recoverRaw) { const old = recoverRaw; recoverPrevRaw = old; recoverRaw = ''; await rustApi.storeSet(AUTOSAVE_PREV_KEY, old); }
      await rustApi.storeSet(AUTOSAVE_VID_KEY, serializeVidProject(await buildProjectDto()));
    } catch { /* ignore */ }
  }
  window.addEventListener('pagehide', () => { void flushAutosave(); });

  async function embeddedDataUrl(id: string): Promise<string | undefined> {
    const blob = embedded.get(id);
    if (!blob) return undefined;
    let url = embeddedUrls.get(blob);
    if (!url) { url = await blobToDataUrl(blob); embeddedUrls.set(blob, url); }
    return url;
  }

  async function buildProjectDto(): Promise<ToolityyVidProject> {
    const list = serializeClipsList();
    for (const c of list) { const url = await embeddedDataUrl(c.id); if (url) c.embeddedMedia = url; }
    return {
      format: 'toolityy-vid', version: 1, id: 'vid_' + Date.now(), name: projName, width: projW, height: projH, fps: projFps,
      savedAt: new Date().toISOString(), playheadSec, clips: list, markers: manualMarkers, beatMarkers, trackState,
      ...(clips.some((c) => c.cubeId) ? { customLuts: lutsToJson(customLuts, new Set(clips.map((c) => c.cubeId))) } : {})
    } as ToolityyVidProject;
  }

  /** Every element is created here: without CORS the canvas and the audio mix would be locked by the browser. */
  function makeMediaEl(kind: 'video' | 'audio', url: string): HTMLVideoElement | HTMLAudioElement {
    const el = document.createElement(kind);
    if (!/^(blob|data):/.test(url)) el.crossOrigin = 'anonymous';
    el.preload = 'auto';
    el.src = url;
    // While paused nothing else redraws the picture once the requested image has arrived.
    if (kind === 'video') for (const evName of ['loadeddata', 'seeked']) el.addEventListener(evName, () => { if (!isPlaying) renderFrame(); });
    return el;
  }

  function waitMedia(el: HTMLMediaElement): Promise<boolean> {
    return new Promise((res) => {
      if (el.readyState >= 1) return res(true);
      const timer = setTimeout(() => done(false), 20000);
      const done = (ok: boolean) => { clearTimeout(timer); el.removeEventListener('loadedmetadata', onOk); el.removeEventListener('error', onErr); res(ok); };
      const onOk = () => done(true), onErr = () => done(false);
      el.addEventListener('loadedmetadata', onOk); el.addEventListener('error', onErr);
    });
  }

  /** Microphone recordings carry no duration: jumping to the end makes the browser compute it. */
  async function fixUnknownDuration(el: HTMLMediaElement) {
    if (el.duration !== Infinity) return;
    await new Promise<void>((res) => {
      const timer = setTimeout(res, 3000);
      el.addEventListener('durationchange', () => { if (Number.isFinite(el.duration)) { clearTimeout(timer); res(); } });
      el.currentTime = 1e7;
    });
    el.currentTime = 0;
  }

  /** Path that the player can read: the file itself, or a converted copy (AVI, HEVC, AC3 sound…). */
  function playablePath(path: string, force = false): Promise<string> {
    const key = (force ? '!' : '') + path;
    let p = playablePaths.get(key);
    if (!p) {
      p = (async () => {
        const info = await rustApi.mediaProbe(path).catch(() => null);
        if (!info?.ffmpegReady || (!force && info.recommendedMode === 'direct')) return path;
        showToast(`Conversion de « ${baseName(path)} » pour la lecture…`);
        return rustApi.mediaTranscodeCompatible(path, force || info.recommendedMode === 'full').catch(() => path);
      })();
      playablePaths.set(key, p);
      void p.then((r) => { if (r === path) playablePaths.delete(key); });
    }
    return p;
  }

  async function hydrateClipElements(clip: TimelineClip): Promise<void> {
    if (clip.mediaType === 'text' || clip.mediaType === 'censor' || clip.videoEl || clip.imgEl || clip.audioEl) return;
    clip.problem = undefined;
    try {
      let blob = embedded.get(clip.id);
      if (!blob && !clip.sourcePath) {
        blob = regeneratePreset(clip.name) || undefined;
        if (!blob) { clip.problem = 'absent'; return; }
        embedded.set(clip.id, blob);
      }
      if (clip.mediaType === 'image') {
        if (!blob) {
          const f = await rustApi.readFileDirect(clip.sourcePath!);
          blob = new Blob([Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0))], { type: extToMime(f.name) });
        }
        const url = URL.createObjectURL(blob), im = new Image();
        im.src = url;
        const ok = await new Promise<boolean>((res) => { im.onload = () => res(true); im.onerror = () => res(false); });
        if (!ok) { URL.revokeObjectURL(url); clip.problem = 'unreadable'; return; }
        clip.imgEl = im; clip.mediaUrl = url;
        return;
      }
      const kind = clip.mediaType === 'video' ? 'video' : 'audio';
      const open = async (url: string) => {
        const el = makeMediaEl(kind, url);
        if (!(await waitMedia(el)) || (kind === 'video' && !(el as HTMLVideoElement).videoWidth)) { el.removeAttribute('src'); return false; }
        await fixUnknownDuration(el);
        if (kind === 'video') clip.videoEl = el as HTMLVideoElement; else clip.audioEl = el;
        clip.mediaUrl = url;
        return true;
      };
      if (blob) {
        if (!(await open(URL.createObjectURL(blob)))) clip.problem = 'unreadable';
        return;
      }
      const src = clip.sourcePath!, play = await playablePath(src);
      let ok = await open(await rustApi.mediaStreamUrl(play));
      if (!ok) {
        await rustApi.readFileDirect(src); // throws when the file is gone
        const converted = await playablePath(src, true);
        ok = converted !== src && (await open(await rustApi.mediaStreamUrl(converted)));
        if (!ok) { clip.problem = 'unreadable'; return; }
      }
      let peaks = peaksByPath.get(src);
      if (!peaks) { peaks = rustApi.videoExtractPeaks(src, 80); peaksByPath.set(src, peaks); }
      peaks.then((p) => { clip.peaks = p; renderTimeline(); }).catch(() => {});
    } catch { clip.problem = 'absent'; }
  }

  /** Gives a copied clip its own player: two clips sharing one would stop each other. */
  function cloneMedia(from: TimelineClip, copy: TimelineClip) {
    if (from.videoEl && from.mediaUrl) copy.videoEl = makeMediaEl('video', from.mediaUrl) as HTMLVideoElement;
    if (from.audioEl && from.mediaUrl) copy.audioEl = makeMediaEl('audio', from.mediaUrl) as HTMLAudioElement;
    const blob = embedded.get(from.id);
    if (blob) embedded.set(copy.id, blob);
  }

  async function restoreSerializedState(jsonStr: string) {
    const st = JSON.parse(jsonStr) as { w: number; h: number; clips: SerializedVideoClip[] };
    const prev = clips, prevMap = new Map(prev.map((c) => [c.id, c]));
    projW = st.w; projH = st.h; syncFormatUi();
    const next: TimelineClip[] = st.clips.map((s) => {
      const old = prevMap.get(s.id);
      if (!old || old.sourcePath !== s.sourcePath) return { ...s };
      return { ...s, mediaUrl: old.mediaUrl, videoEl: old.videoEl, imgEl: old.imgEl, audioEl: old.audioEl, peaks: old.peaks, problem: old.problem, fullUrl: old.fullUrl };
    });
    clips = next;
    for (const c of prev) releaseClipMedia(c);
    if (!clips.some((c) => c.id === selectedClipId)) selectedClipId = null;
    lastEditKey = '';
    markChanged();
    renderTimeline(); syncInspector(); syncMediaPlayback(); renderFrame();
    for (const c of next) if (!c.problem) await hydrateClipElements(c);
    renderTimeline(); syncInspector(); syncMediaPlayback(); renderFrame();
  }

  async function doUndo() {
    if (!undoStack.length || isExporting) return;
    redoStack.push(snapshot());
    const st = undoStack.pop()!;
    $<HTMLButtonElement>('#veUndoBtn').disabled = undoStack.length === 0; $<HTMLButtonElement>('#veRedoBtn').disabled = false;
    await restoreSerializedState(st);
  }
  async function doRedo() {
    if (!redoStack.length || isExporting) return;
    undoStack.push(snapshot());
    const st = redoStack.pop()!;
    $<HTMLButtonElement>('#veUndoBtn').disabled = false; $<HTMLButtonElement>('#veRedoBtn').disabled = redoStack.length === 0;
    await restoreSerializedState(st);
  }

  /** Length of the source of a clip; Infinity when unknown or not applicable. */
  function mediaDuration(c: TimelineClip): number {
    const d = (c.videoEl || c.audioEl)?.duration;
    return d && Number.isFinite(d) ? d : Infinity;
  }

  function getTotalDuration(): number {
    return clips.length ? getContentEnd(clips) : 10;
  }

  function updateTimecodeUi() {
    $('#veTimecode').textContent = `${fmtTimecode(playheadSec)} / ${fmtTimecode(getTotalDuration())}`;
    $('#vePlayhead').style.left = `${134 + playheadSec * pxPerSec}px`;
    $('#veEmptyOverlay').style.display = clips.length ? 'none' : 'block';
  }

  function snapTime(val: number, ignoreId: string): number {
    if (!snapEnabled) return val;
    const snapSec = 10 / pxPerSec;
    if (Math.abs(val - playheadSec) <= snapSec) return playheadSec;
    if (Math.abs(val) <= snapSec) return 0;
    for (const b of [...beatMarkers, ...manualMarkers]) if (Math.abs(val - b) <= snapSec) return b;
    for (const other of clips) {
      if (other.id === ignoreId) continue;
      if (Math.abs(val - other.startSec) <= snapSec) return other.startSec;
      const end = other.startSec + other.durationSec;
      if (Math.abs(val - end) <= snapSec) return end;
    }
    return val;
  }

  /** Snaps the start of a moved clip, or its end when the start is not near anything. */
  function snapMove(start: number, dur: number, id: string): number {
    const s = snapTime(start, id);
    if (s !== start) return s;
    const e = snapTime(start + dur, id);
    return e !== start + dur ? e - dur : start;
  }

  /** Part of the waveform that the clip really plays. */
  function visiblePeaks(c: TimelineClip): number[] {
    const p = c.peaks || [], d = mediaDuration(c);
    if (!Number.isFinite(d) || !p.length) return p;
    const a = Math.floor((c.inOffsetSec / d) * p.length), b = Math.ceil(((c.inOffsetSec + c.durationSec * c.speed) / d) * p.length);
    return p.slice(Math.max(0, a), Math.max(a + 1, b));
  }

  function renderTimeline() {
    const total = Math.max(20, getTotalDuration() + 8), laneW = Math.round(total * pxPerSec), ruler = $('#veRuler');
    ruler.style.width = `${laneW}px`; ruler.innerHTML = '';
    const step = pxPerSec >= 75 ? 1 : pxPerSec >= 38 ? 2 : 5;
    for (let t = 0; t <= total; t += step) {
      const tick = document.createElement('span');
      tick.style.cssText = `position:absolute;left:${t * pxPerSec}px;top:2px;font-size:0.68rem;color:var(--t-muted);border-left:1px solid var(--t-border);padding-left:3px;height:20px`;
      tick.textContent = `${t}s`; ruler.appendChild(tick);
    }
    for (const b of beatMarkers) {
      if (b > total) continue;
      const dot = document.createElement('span');
      dot.style.cssText = `position:absolute;left:${b * pxPerSec}px;bottom:0;width:3px;height:9px;background:#facc15`;
      dot.title = `Temps fort à ${b.toFixed(2)} s · clic droit : retirer`; ruler.appendChild(dot);
      dot.addEventListener('contextmenu', (e) => { e.preventDefault(); beatMarkers = beatMarkers.filter((x) => x !== b); markChanged(); renderTimeline(); });
    }
    for (const m of manualMarkers) {
      if (m > total) continue;
      const dot = document.createElement('span');
      dot.style.cssText = `position:absolute;left:${m * pxPerSec}px;bottom:0;width:7px;height:14px;margin-left:-3px;background:#38bdf8;border-radius:2px;z-index:2`;
      dot.title = `Repère à ${m.toFixed(2)} s · clic : y aller · clic droit : retirer`; ruler.appendChild(dot);
      dot.addEventListener('mousedown', (e) => { e.stopPropagation(); if (e.button === 0) setPlayhead(m); });
      dot.addEventListener('contextmenu', (e) => { e.preventDefault(); manualMarkers = manualMarkers.filter((x) => x !== m); markChanged(); renderTimeline(); });
    }

    root.querySelectorAll<HTMLElement>('.ve-track-lane').forEach((lane) => {
      lane.style.minWidth = `${laneW}px`; lane.innerHTML = '';
      const tk = lane.dataset.lane as TrackKind;
      lane.style.opacity = trackState[tk].hidden ? '0.35' : '1';
      clips.filter((c) => c.track === tk).forEach((clip) => {
        const el = document.createElement('div');
        const bg = clip.mediaType === 'censor' ? '#db2777' : tk === 'video1' ? '#2563eb' : tk === 'video2' ? '#7c3aed' : tk === 'text' ? '#d97706' : '#059669';
        const selBorder = clip.id === selectedClipId ? '2px solid #facc15' : '1px solid rgba(255,255,255,0.28)';
        const wPx = Math.max(22, clip.durationSec * pxPerSec);
        el.style.cssText = `position:absolute;top:4px;bottom:4px;left:${clip.startSec * pxPerSec}px;width:${wPx}px;background:${bg};color:#fff;border:${selBorder};border-radius:6px;display:flex;align-items:center;font-size:0.72rem;font-weight:600;cursor:grab;overflow:hidden;box-shadow:0 2px 6px rgba(0,0,0,0.25)`;

        const peaks = visiblePeaks(clip);
        if (peaks.length) {
          const bars = peaks.map((p, i) => `<rect x="${(i / peaks.length) * 100}%" y="${Math.round((1 - p) * 100)}%" width="1%" height="${Math.max(4, Math.round(p * 100))}%" fill="rgba(255,255,255,0.28)"/>`).join('');
          el.innerHTML += `<svg viewBox="0 0 100 100" preserveAspectRatio="none" style="position:absolute;inset:0;width:100%;height:100%;pointer-events:none">${bars}</svg>`;
        }
        if (clip.keyframes?.length) {
          clip.keyframes.filter((kf) => kf.timeOffsetSec >= 0 && kf.timeOffsetSec <= clip.durationSec).forEach((kf) => {
            const pct = Math.max(0, Math.min(98, (kf.timeOffsetSec / Math.max(0.1, clip.durationSec)) * 100));
            el.innerHTML += `<span style="position:absolute;left:${pct}%;bottom:2px;font-size:9px;color:#facc15;pointer-events:none">◆</span>`;
          });
        }
        const labelSpan = document.createElement('span');
        labelSpan.style.cssText = 'position:relative;z-index:2;padding:0 10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none';
        if (clip.problem) {
          el.style.background = '#7f1d1d';
          el.title = clip.problem === 'absent' ? `Fichier introuvable : ${clip.sourcePath || clip.name}` : `Format illisible : ${clip.sourcePath || clip.name}`;
        }
        labelSpan.textContent = (clip.problem ? '⚠️ ' : '') + (clip.transitionIn && clip.transitionIn !== 'none' ? '✨ ' : '') + clip.name;
        el.appendChild(labelSpan);

        const leftHandle = document.createElement('div'); leftHandle.style.cssText = 'position:absolute;left:0;top:0;bottom:0;width:7px;cursor:ew-resize;background:rgba(255,255,255,0.22);z-index:3';
        const rightHandle = document.createElement('div'); rightHandle.style.cssText = 'position:absolute;right:0;top:0;bottom:0;width:7px;cursor:ew-resize;background:rgba(255,255,255,0.22);z-index:3';
        el.appendChild(leftHandle); el.appendChild(rightHandle);

        let dragMode: 'move' | 'trimL' | 'trimR' | null = null;
        el.addEventListener('mousedown', (ev) => {
          ev.stopPropagation(); selectedClipId = clip.id; syncInspector(); renderTimeline();
          if (isLocked(tk)) return;
          if (ev.target === leftHandle) dragMode = 'trimL'; else if (ev.target === rightHandle) dragMode = 'trimR'; else dragMode = 'move';
          const before = snapshot();
          let changed = false;
          const startX = ev.clientX, orig = { ...clip }, origStart = clip.startSec, origDur = clip.durationSec;
          const maxDur = maxClipDuration(orig, mediaDuration(clip));
          const onMove = (mEv: MouseEvent) => {
            const dx = (mEv.clientX - startX) / pxPerSec;
            const over = dragMode === 'move' ? trackAt(mEv.clientY) : null;
            const to = over && over !== clip.track && !trackState[over].locked && tracksFor(clip).includes(over) ? over : null;
            if (!changed && !to && Math.abs(mEv.clientX - startX) < 2) return;
            if (!changed) { changed = true; pushUndo(before); }
            if (to) clip.track = to;
            if (dragMode === 'move') clip.startSec = Math.max(0, snapMove(Math.round((origStart + dx) * 20) / 20, origDur, clip.id));
            else if (dragMode === 'trimR') {
              const rawEnd = snapTime(Math.max(origStart + 0.2, Math.round((origStart + origDur + dx) * 20) / 20), clip.id);
              clip.durationSec = Math.min(maxDur, Math.max(0.2, rawEnd - clip.startSec));
            } else if (dragMode === 'trimL') {
              Object.assign(clip, trimClipStart(orig, snapTime(Math.round((origStart + dx) * 20) / 20, clip.id)));
            }
            renderTimeline(); syncInspector(); syncMediaPlayback(); renderFrame();
          };
          const onUp = () => { dragMode = null; window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
          window.addEventListener('mousemove', onMove); window.addEventListener('mouseup', onUp);
        });
        lane.appendChild(el);
      });
    });
    updateTimecodeUi();
  }

  const CROP_IDS = [['#veCropL', 'l'], ['#veCropT', 't'], ['#veCropR', 'r'], ['#veCropB', 'b']] as const;
  function syncInspector() {
    const c = clips.find((x) => x.id === selectedClipId) || null;
    if (!c) { $('#veNoClip').style.display = 'block'; $('#veInspector').style.display = 'none'; return; }
    $('#veNoClip').style.display = 'none'; $('#veInspector').style.display = 'flex';
    $('#veClipTitle').textContent = c.name;
    $('#veRelinkBtn').style.display = c.problem && c.sourcePath ? 'inline-flex' : 'none';
    $('#veProxyBtn').style.display = c.mediaType === 'video' && !c.problem ? 'inline-flex' : 'none';
    $<HTMLInputElement>('#veClipStart').value = String(Math.round(c.startSec * 1000) / 1000); $<HTMLInputElement>('#veClipDur').value = String(Math.round(c.durationSec * 1000) / 1000);
    $<HTMLSelectElement>('#veTransIn').value = c.transitionIn || 'none'; $<HTMLInputElement>('#veTransDur').value = String(c.transitionDurSec ?? 0.5);
    $<HTMLSelectElement>('#veMaskSel').value = c.maskKind || 'none';
    $<HTMLSelectElement>('#veBlendSel').value = (c.blendMode as string) || 'source-over';
    $<HTMLSelectElement>('#veVfxSel').value = c.vfxKind || 'none';
    $<HTMLInputElement>('#veAutoBlurBg').checked = Boolean(c.autoBlurBg);
    $<HTMLSelectElement>('#veLutSel').value = c.lutPreset || 'none';
    const cube = c.cubeId ? customLuts.get(c.cubeId) : undefined;
    $('#veCubeName').textContent = cube ? `Filtre .cube : ${cube.name}` : ''; $('#veCubeDelBtn').style.display = cube ? '' : 'none';
    for (const [id, k] of CROP_IDS) $<HTMLInputElement>(id).value = String(Math.round((c.crop?.[k] || 0) * 10) / 10);
    $('#veStabBtn').style.display = c.mediaType === 'video' && c.sourcePath && !c.problem ? '' : 'none';
    $('#veDenoiseBtn').style.display = (c.mediaType === 'video' || c.mediaType === 'audio') && c.sourcePath && !c.problem ? '' : 'none';
    $<HTMLInputElement>('#veClipOp').value = String(c.opacity); $('#veClipOpVal').textContent = `${c.opacity}%`;
    $<HTMLInputElement>('#veClipScale').value = String(c.scale); $('#veClipScaleVal').textContent = `${c.scale}%`;
    $<HTMLInputElement>('#veClipX').value = String(c.xOffset); $<HTMLInputElement>('#veClipY').value = String(c.yOffset);
    $<HTMLInputElement>('#veClipRot').value = String(c.rotationDeg || 0);
    $<HTMLInputElement>('#veClipBri').value = String(c.brightness); $<HTMLInputElement>('#veClipCon').value = String(c.contrast); $<HTMLInputElement>('#veClipSat').value = String(c.saturate);
    $<HTMLInputElement>('#veClipTemp').value = String(c.temperature || 0);
    $<HTMLInputElement>('#veClipHue').value = String(c.hueDeg || 0);
    $<HTMLInputElement>('#veClipBlur').value = String(c.blurPx || 0);
    $<HTMLInputElement>('#veClipVig').value = String(c.vignette || 0);
    $<HTMLInputElement>('#veChromaEn').checked = Boolean(c.chromaKey?.enabled); $<HTMLInputElement>('#veChromaCol').value = c.chromaKey?.color || '#00ff00'; $<HTMLInputElement>('#veChromaTol').value = String(c.chromaKey?.tolerance ?? 42);
    $<HTMLInputElement>('#veClipVol').value = String(c.volume); $('#veClipVolVal').textContent = `${c.volume}%`;
    $<HTMLInputElement>('#veClipSpd').value = String(c.speed); $('#veClipSpdVal').textContent = `${Math.round(c.speed * 100) / 100}x`;
    $<HTMLSelectElement>('#veSpeedRampSel').value = c.speedRamp || 'flat';
    $<HTMLSelectElement>('#veAudioEqSel').value = c.audioEq || 'normal';
    $<HTMLInputElement>('#veClipFadeIn').value = String(c.fadeInSec); $<HTMLInputElement>('#veClipFadeOut').value = String(c.fadeOutSec);
    const kfs = (c.keyframes || []).filter((k) => k.timeOffsetSec >= 0 && k.timeOffsetSec <= c.durationSec).sort((a, b) => a.timeOffsetSec - b.timeOffsetSec);
    $('#veKfList').textContent = kfs.length ? `${kfs.length} image(s) clé : ${kfs.map((k) => `${k.timeOffsetSec.toFixed(1)}s`).join(', ')}` : 'Aucune image clé';

    const cp = $('#veCensorProps');
    if (c.mediaType === 'censor') {
      cp.style.display = 'flex';
      $<HTMLSelectElement>('#veCensorMode').value = c.censorMode || 'mosaic';
      $<HTMLInputElement>('#veCensorStr').value = String(c.censorStrength ?? 16);
      $<HTMLInputElement>('#veCensorW').value = String(c.censorW ?? 26);
      $<HTMLInputElement>('#veCensorH').value = String(c.censorH ?? 26);
    } else cp.style.display = 'none';

    const tp = $('#veTextProps');
    if (c.mediaType === 'text') {
      tp.style.display = 'flex';
      $<HTMLInputElement>('#veClipText').value = c.text || ''; $<HTMLSelectElement>('#veSubStyle').value = c.subtitleStyle || 'karaoke';
      $<HTMLInputElement>('#veClipColor').value = c.textColor || '#ffffff';
      $<HTMLInputElement>('#veClipHiCol').value = c.hiColor || '#facc15';
      $<HTMLInputElement>('#veClipFont').value = c.fontFamily || '';
      $<HTMLInputElement>('#veClipFsz').value = String(c.fontSize || 54);
      $('#veClipFszVal').textContent = String(c.fontSize || 54);
    } else tp.style.display = 'none';
  }

  /** Draws around the current origin; `originY` is its position on the picture. */
  function drawStyledSubtitle(c: TimelineClip, localT: number, originY: number) {
    const txt = c.text || ''; if (!txt.trim()) return;
    const baseSz = Math.round((c.fontSize || 54) * (projH / 720)), style = (c.subtitleStyle || 'karaoke') as SubtitleStyleKind;
    const setFont = (px: number) => { ctx.font = `900 ${px}px ${fontCss(c.fontFamily)}`; };
    setFont(baseSz); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const { size: sz, lines } = layoutSubtitle(txt, baseSz, projW * 0.94, 3, (t) => ctx.measureText(t).width);
    setFont(sz);
    // The last line stays where a single line would be; the block moves down only if it would leave the top.
    const lineH = sz * 1.3, top = Math.max(-(lines.length - 1) * lineH, Math.min(0, sz * 0.7 - originY));
    const lineY = (i: number) => top + i * lineH;
    if (style === 'karaoke') {
      const count = lines.reduce((n, l) => n + l.length, 0);
      const activeIdx = Math.min(count - 1, Math.floor((localT / Math.max(0.2, c.durationSec)) * count));
      ctx.textAlign = 'left';
      let n = 0;
      lines.forEach((words, li) => {
        const y = lineY(li);
        let curX = -ctx.measureText(words.join(' ')).width / 2;
        for (let i = 0; i < words.length; i++, n++) {
          const wStr = words[i] + (i < words.length - 1 ? ' ' : ''), ww = ctx.measureText(wStr).width;
          if (n === activeIdx) { ctx.fillStyle = c.hiColor || '#facc15'; ctx.fillRect(curX - 4, y - sz * 0.62, ww + 6, sz * 1.24); ctx.fillStyle = '#0f172a'; }
          else { ctx.strokeStyle = '#000000'; ctx.lineWidth = Math.max(4, sz / 7); ctx.lineJoin = 'round'; ctx.strokeText(wStr, curX, y); ctx.fillStyle = c.textColor || '#ffffff'; }
          ctx.fillText(wStr, curX, y); curX += ww;
        }
      });
      return;
    }
    const rows = lines.map((words) => words.join(' '));
    if (style === 'pill') {
      const w = Math.max(...rows.map((r) => ctx.measureText(r).width)) + sz * 0.9, h = sz * 1.5 + (rows.length - 1) * lineH;
      ctx.fillStyle = c.hiColor && c.hiColor !== '#facc15' ? c.hiColor : 'rgba(15,23,42,0.86)';
      ctx.beginPath(); ctx.roundRect(-w / 2, lineY(0) - sz * 0.75, w, h, sz * 0.75); ctx.fill();
      ctx.fillStyle = c.textColor || '#ffffff';
    } else if (style === 'neon') {
      ctx.shadowColor = c.textColor || '#38bdf8'; ctx.shadowBlur = Math.round(sz * 0.45); ctx.fillStyle = '#ffffff';
    } else if (style === 'outline') {
      ctx.strokeStyle = '#000000'; ctx.lineWidth = Math.max(6, sz / 5); ctx.lineJoin = 'round';
      rows.forEach((r, i) => ctx.strokeText(r, 0, lineY(i)));
      ctx.fillStyle = c.textColor || '#facc15';
    } else {
      ctx.shadowColor = 'rgba(0,0,0,0.85)'; ctx.shadowBlur = 10; ctx.fillStyle = c.textColor || '#ffffff';
    }
    rows.forEach((r, i) => ctx.fillText(r, 0, lineY(i)));
  }

  function drawCensorBox(c: TimelineClip, kf: { x: number; y: number }) {
    const bw = Math.max(24, Math.round(((c.censorW ?? 26) / 100) * projW));
    const bh = Math.max(24, Math.round(((c.censorH ?? 26) / 100) * projH));
    const x0 = Math.max(0, Math.min(projW - bw, Math.round(projW / 2 + kf.x - bw / 2)));
    const y0 = Math.max(0, Math.min(projH - bh, Math.round(projH / 2 + kf.y - bh / 2)));
    hitBoxes.push({ clip: c, x: x0, y: y0, w: bw, h: bh });
    ctx.save();
    if (c.censorMode === 'black') {
      ctx.fillStyle = '#000000'; ctx.fillRect(x0, y0, bw, bh);
    } else {
      // Always a mosaic first: a blur alone is transparent on its edges and lets the original show through.
      const strength = (c.censorStrength ?? 16) * refScale();
      const px = Math.max(4, Math.round(strength * 1.1));
      const sw = Math.max(2, Math.round(bw / px)), sh = Math.max(2, Math.round(bh / px));
      const blur = c.censorMode === 'blur';
      censorCanvas.width = sw; censorCanvas.height = sh;
      censorCtx.imageSmoothingEnabled = blur; censorCtx.imageSmoothingQuality = 'high';
      censorCtx.drawImage(canvas, x0, y0, bw, bh, 0, 0, sw, sh);
      ctx.imageSmoothingEnabled = blur;
      ctx.drawImage(censorCanvas, 0, 0, sw, sh, x0, y0, bw, bh);
      ctx.imageSmoothingEnabled = true;
      if (blur) {
        censorCanvas.width = bw; censorCanvas.height = bh;
        censorCtx.filter = `blur(${Math.max(4, strength)}px)`;
        censorCtx.drawImage(canvas, x0, y0, bw, bh, 0, 0, bw, bh);
        censorCtx.filter = 'none';
        ctx.drawImage(censorCanvas, x0, y0, bw, bh);
      }
    }
    if (c.id === selectedClipId && !isExporting && !cleanFrame) {
      ctx.strokeStyle = '#ec4899'; ctx.lineWidth = 2; ctx.setLineDash([6, 4]); ctx.strokeRect(x0, y0, bw, bh);
    }
    ctx.restore();
  }

  const isInside = (c: TimelineClip) => playheadSec >= c.startSec && playheadSec < c.startSec + c.durationSec;

  /** Clips whose last image stays under the transition of the clip that follows them. */
  function heldClips(): Map<TimelineClip, TimelineClip> {
    const held = new Map<TimelineClip, TimelineClip>();
    for (const c of clips) {
      if (!c.transitionIn || !['crossfade', 'slideLeft', 'slideRight', 'zoomIn', 'wipeRight'].includes(c.transitionIn) || c.mediaType === 'text' || !isInside(c)) continue;
      if (playheadSec - c.startSec >= (c.transitionDurSec ?? 0.5)) continue;
      const prev = clips.find((p) => p !== c && p.track === c.track && (p.mediaType === 'video' || p.mediaType === 'image')
        && Math.abs(p.startSec + p.durationSec - c.startSec) < 0.05 && !isInside(p));
      if (prev) held.set(c, prev);
    }
    return held;
  }

  /** Picture without the editing marks, for a file. */
  function renderCleanFrame() {
    cleanFrame = true;
    try { renderFrame(); } finally { cleanFrame = false; }
  }

  function renderFrame() {
    canvas.width = projW; canvas.height = projH;
    ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, projW, projH);

    hitBoxes = [];
    const active = clips.filter(isInside), held = heldClips();
    for (const tk of ['video1', 'video2', 'text'] as TrackKind[]) {
      if (trackState[tk].hidden) continue;
      const queue = active.filter((x) => x.track === tk).flatMap((x) => (held.has(x) ? [held.get(x)!, x] : [x]));
      for (const c of queue) {
        const localT = Math.min(playheadSec - c.startSec, Math.max(0, c.durationSec - 0.001));
        const kf = evaluateKeyframes(c.keyframes, localT, { x: c.xOffset, y: c.yOffset, scale: c.scale, rotation: c.rotationDeg || 0, opacity: c.opacity });
        const tr = computeTransitionState(c.transitionIn, localT, c.transitionDurSec ?? 0.5, projW);
        const effVfxKind = hoverVfxKind || c.vfxKind;
        const vfx = computeVfxFrame(effVfxKind, playheadSec);
        const alpha = (kf.opacity / 100) * tr.alphaMul * fadeLevel(c, localT);

        const lut = hoverLutCss !== null ? hoverLutCss : (VIDEO_LUTS.find((l) => l.id === c.lutPreset)?.filterCss || '');
        const tempSep = (c.temperature || 0) > 0 ? Math.min(40, (c.temperature || 0) * 0.8) : 0;
        const tempHue = (c.temperature || 0) * 0.4 + (c.hueDeg || 0);

        if (c.mediaType === 'censor') {
          drawCensorBox(c, kf);
        } else if ((c.mediaType === 'video' && c.videoEl && c.videoEl.readyState >= 2) || (c.mediaType === 'image' && c.imgEl)) {
          const srcEl = c.mediaType === 'video' ? c.videoEl! : c.imgEl!;
          const fullW = c.mediaType === 'video' ? (c.videoEl!.videoWidth || projW) : (c.imgEl!.naturalWidth || projW);
          const fullH = c.mediaType === 'video' ? (c.videoEl!.videoHeight || projH) : (c.imgEl!.naturalHeight || projH);
          const { x: sx, y: sy, w: sw, h: sh } = cropRect(fullW, fullH, c.crop);

          if (c.autoBlurBg) {
            const bgScale = Math.max(projW / sw, projH / sh) * 1.08;
            ctx.save(); ctx.globalAlpha = Math.max(0, Math.min(1, alpha)); ctx.filter = 'blur(26px) brightness(72%)';
            ctx.drawImage(srcEl, sx, sy, sw, sh, (projW - sw * bgScale) / 2, (projH - sh * bgScale) / 2, sw * bgScale, sh * bgScale);
            ctx.restore();
          }

          const baseScale = Math.min(projW / sw, projH / sh) * ((kf.scale * tr.scaleMul * vfx.scaleMul) / 100);
          const dw = sw * baseScale, dh = sh * baseScale;
          if (isInside(c)) hitBoxes.push({ clip: c, x: projW / 2 + kf.x - dw / 2, y: projH / 2 + kf.y - dh / 2, w: dw, h: dh });
          const cube = hoverLutCss === null && c.cubeId ? customLuts.get(c.cubeId) : undefined;
          ctx.save();
          ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
          ctx.globalCompositeOperation = (c.blendMode || 'source-over') as GlobalCompositeOperation;
          ctx.filter = `brightness(${c.brightness}%) contrast(${c.contrast}%) saturate(${c.saturate}%) sepia(${tempSep}%) hue-rotate(${tempHue}deg) blur(${c.blurPx || 0}px) ${lut}`.trim();
          if (tr.wipeProgress < 1) { ctx.beginPath(); ctx.rect(0, 0, projW * tr.wipeProgress, projH); ctx.clip(); }
          ctx.translate(projW / 2 + kf.x + tr.offsetX + tr.glitchShift + vfx.dx + vfx.glitchShift, projH / 2 + kf.y + tr.offsetY + vfx.dy);
          if (kf.rotation) ctx.rotate((kf.rotation * Math.PI) / 180);
          ctx.scale(c.mirrorH ? -1 : 1, c.mirrorV ? -1 : 1);
          applyVideoMaskClip(ctx, c.maskKind, dw, dh);

          if (c.chromaKey?.enabled) {
            // Same proportions as the source; more pixels for a file than for the live preview.
            const k = Math.min(1, Math.sqrt((isExporting || cleanFrame ? 1280 * 720 : 640 * 360) / (sw * sh)));
            const cw = Math.max(1, Math.round(sw * k)), ch = Math.max(1, Math.round(sh * k));
            chromaCanvas.width = cw; chromaCanvas.height = ch; chromaCtx.drawImage(srcEl, sx, sy, sw, sh, 0, 0, cw, ch);
            const img = chromaCtx.getImageData(0, 0, cw, ch);
            applyChromaKeyBuffer(img.data, c.chromaKey.color, c.chromaKey.tolerance);
            chromaCtx.putImageData(img, 0, 0); ctx.drawImage(cube ? applyCube(chromaCanvas, cw, ch, cube) : chromaCanvas, -dw / 2, -dh / 2, dw, dh);
          } else {
            const pic = cube ? applyCube(srcEl, fullW, fullH, cube) : srcEl;
            // The slow path of a filter gives a smaller picture.
            const k = pic instanceof HTMLCanvasElement ? pic.width / fullW : 1;
            ctx.drawImage(pic, sx * k, sy * k, sw * k, sh * k, -dw / 2, -dh / 2, dw, dh);
          }
          ctx.restore();

          if ((c.vignette || 0) > 0 || vfx.vignette) {
            const vigAmt = Math.max((c.vignette || 0) / 100, vfx.vignette ? 0.62 : 0);
            const gr = ctx.createRadialGradient(projW / 2, projH / 2, Math.min(projW, projH) * 0.25, projW / 2, projH / 2, Math.max(projW, projH) * 0.72);
            gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(1, `rgba(0,0,0,${vigAmt.toFixed(2)})`);
            ctx.fillStyle = gr; ctx.fillRect(0, 0, projW, projH);
          }
        } else if (c.mediaType === 'text') {
          ctx.save(); ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
          const cy = projH * 0.84 + kf.y, bandH = (c.fontSize || 54) * (projH / 720) * 1.6 * (kf.scale / 100);
          hitBoxes.push({ clip: c, x: projW * 0.05 + kf.x, y: cy - bandH / 2, w: projW * 0.9, h: bandH });
          if (tr.wipeProgress < 1) { ctx.beginPath(); ctx.rect(0, 0, projW * tr.wipeProgress, projH); ctx.clip(); }
          ctx.translate(projW / 2 + kf.x + tr.offsetX + tr.glitchShift, cy);
          if (kf.rotation) ctx.rotate((kf.rotation * Math.PI) / 180);
          const zoom = (kf.scale / 100) * tr.scaleMul;
          if (zoom !== 1) ctx.scale(zoom, zoom);
          drawStyledSubtitle(c, localT, cy);
          ctx.restore();
        }

        if (vfx.grain) {
          ctx.save(); ctx.fillStyle = 'rgba(255,255,255,0.08)';
          for (let i = 0; i < 100; i++) ctx.fillRect((Math.sin(playheadSec * 91 + i * 19.7) * 0.5 + 0.5) * projW, (Math.cos(playheadSec * 73 + i * 31.3) * 0.5 + 0.5) * projH, 3, 3);
          ctx.restore();
        }
        if (vfx.particles) {
          ctx.save(); ctx.fillStyle = 'rgba(255,240,180,0.68)';
          for (let i = 0; i < 36; i++) {
            const px = (i * 97 + playheadSec * 28) % projW, py = (i * 59 + playheadSec * (45 + (i % 5) * 14)) % projH;
            ctx.beginPath(); ctx.arc(px, py, 2 + (i % 4), 0, Math.PI * 2); ctx.fill();
          }
          ctx.restore();
        }
        if (vfx.scanlines) {
          ctx.save(); ctx.fillStyle = 'rgba(0,0,0,0.22)';
          for (let y = 0; y < projH; y += 6) ctx.fillRect(0, y, projW, 2);
          ctx.restore();
        }
        if (vfx.cineBars) {
          const barH = Math.round(projH * 0.11);
          ctx.save(); ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, projW, barH); ctx.fillRect(0, projH - barH, projW, barH); ctx.restore();
        }
        if (vfx.recFrame) {
          const m = Math.round(Math.min(projW, projH) * 0.05), len = Math.round(Math.min(projW, projH) * 0.08);
          ctx.save(); ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.lineWidth = 4;
          [[m, m, 1, 1], [projW - m, m, -1, 1], [m, projH - m, 1, -1], [projW - m, projH - m, -1, -1]].forEach(([x, y, sx, sy]) => {
            ctx.beginPath(); ctx.moveTo(x, y + sy * len); ctx.lineTo(x, y); ctx.lineTo(x + sx * len, y); ctx.stroke();
          });
          ctx.fillStyle = '#ef4444'; ctx.beginPath(); ctx.arc(m + 22, m + 24, 9, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = '#fff'; ctx.font = `800 ${Math.round(22 * (projH / 720))}px monospace`; ctx.textAlign = 'left';
          ctx.fillText(`REC ${fmtTimecode(playheadSec)}`, m + 38, m + 30);
          ctx.restore();
        }
        if (vfx.progressBar) {
          const bh = Math.max(8, Math.round(projH * 0.014));
          const pct = Math.min(1, Math.max(0.08, playheadSec / Math.max(0.1, getTotalDuration())));
          ctx.save(); ctx.fillStyle = 'rgba(255,255,255,0.22)'; ctx.fillRect(0, projH - bh, projW, bh);
          ctx.fillStyle = '#ef4444'; ctx.fillRect(0, projH - bh, projW * pct, bh); ctx.restore();
        }
        if (tr.flashAlpha > 0) { ctx.save(); ctx.fillStyle = `rgba(255,255,255,${tr.flashAlpha})`; ctx.fillRect(0, 0, projW, projH); ctx.restore(); }
      }
    }

    if (!isExporting && !cleanFrame && (centerGuides.x || centerGuides.y)) {
      ctx.save(); ctx.strokeStyle = '#38bdf8'; ctx.lineWidth = 2; ctx.setLineDash([8, 6]);
      if (centerGuides.x) { ctx.beginPath(); ctx.moveTo(projW / 2, 0); ctx.lineTo(projW / 2, projH); ctx.stroke(); }
      if (centerGuides.y) { ctx.beginPath(); ctx.moveTo(0, projH / 2); ctx.lineTo(projW, projH / 2); ctx.stroke(); }
      ctx.restore();
    }
  }

  // ---- Sound: the preview and the export use the same mixer, so the file sounds like what was heard.
  interface AudioChain { source: MediaElementAudioSourceNode; gain: GainNode; eq: AudioEqKind | null; nodes: AudioNode[] }
  let audioCtx: AudioContext | null = null;
  let audioMaster: GainNode | null = null;
  const audioChains = new WeakMap<HTMLMediaElement, AudioChain>();

  async function resumeAudio() {
    try {
      if (!audioCtx) {
        audioCtx = new AudioContext();
        audioMaster = audioCtx.createGain();
        audioMaster.connect(audioCtx.destination);
      }
      if (audioCtx.state !== 'running') await Promise.race([audioCtx.resume(), new Promise((r) => setTimeout(r, 1500))]);
    } catch { audioCtx = null; audioMaster = null; }
  }

  function applyEq(ch: AudioChain, kind: AudioEqKind) {
    const ac = audioCtx!;
    ch.source.disconnect(); ch.nodes.forEach((n) => n.disconnect());
    const biquad = (type: BiquadFilterType, freq: number, gain = 0, q = 0.8) => {
      const n = ac.createBiquadFilter(); n.type = type; n.frequency.value = freq; n.gain.value = gain; n.Q.value = q; return n;
    };
    let nodes: AudioNode[] = [];
    if (kind === 'podcast') {
      const comp = ac.createDynamicsCompressor(); comp.threshold.value = -22; comp.ratio.value = 3;
      nodes = [biquad('highpass', 85), biquad('peaking', 3200, 4), comp];
    } else if (kind === 'bass') nodes = [biquad('lowshelf', 130, 8)];
    else if (kind === 'phone') nodes = [biquad('highpass', 400), biquad('lowpass', 3200)];
    else if (kind === 'denoise') nodes = [biquad('highpass', 110), biquad('lowpass', 8500)];
    [ch.source as AudioNode, ...nodes, ch.gain].reduce((a, b) => a.connect(b));
    if (kind === 'echo') {
      const delay = ac.createDelay(1), back = ac.createGain(), wet = ac.createGain();
      delay.delayTime.value = 0.26; back.gain.value = 0.42; wet.gain.value = 0.45;
      ch.source.connect(delay); delay.connect(back); back.connect(delay); delay.connect(wet); wet.connect(ch.gain);
      nodes = [delay, back, wet];
    }
    ch.nodes = nodes; ch.eq = kind;
  }

  function chainFor(el: HTMLMediaElement): AudioChain | null {
    let ch = audioChains.get(el);
    if (!ch && audioCtx?.state === 'running' && audioMaster) {
      const gain = audioCtx.createGain(); gain.connect(audioMaster);
      ch = { source: audioCtx.createMediaElementSource(el), gain, eq: null, nodes: [] };
      audioChains.set(el, ch);
    }
    return ch || null;
  }

  function setClipSound(el: HTMLMediaElement, c: TimelineClip, localT: number) {
    const level = trackState[c.track].muted ? 0 : (Math.max(0, c.volume) / 100) * fadeLevel(c, localT);
    const ch = chainFor(el);
    if (!ch) { el.volume = Math.max(0, Math.min(1, level)); return; }
    if (ch.eq !== (c.audioEq || 'normal')) applyEq(ch, c.audioEq || 'normal');
    el.volume = 1;
    ch.gain.gain.value = Math.min(2, level);
  }

  /** The clip that drives each player: the one being shown, else the next one to come. */
  function mediaOwners(): Map<HTMLMediaElement, TimelineClip> {
    const held = new Set(heldClips().values()), owners = new Map<HTMLMediaElement, TimelineClip>();
    const rank = (c: TimelineClip) => (isInside(c) ? -2 : held.has(c) ? -1 : c.startSec > playheadSec ? c.startSec - playheadSec : 1e9 + playheadSec - c.startSec);
    for (const c of clips) {
      const el = c.videoEl || c.audioEl; if (!el) continue;
      const cur = owners.get(el);
      if (!cur || rank(c) < rank(cur)) owners.set(el, c);
    }
    return owners;
  }

  function syncMediaPlayback() {
    for (const [el, c] of mediaOwners()) {
      const inside = isInside(c), localT = Math.max(0, Math.min(c.durationSec, playheadSec - c.startSec));
      let target = c.inOffsetSec + evaluateSpeedRamp(c.speed, c.speedRamp, localT, c.durationSec);
      const end = Number.isFinite(el.duration) ? el.duration - 0.04 : Infinity, atEnd = target >= end;
      if (atEnd) target = Math.max(0, end);
      if (isPlaying && inside) setClipSound(el, c, localT);
      const rate = speedRampRate(c.speed, c.speedRamp, localT, c.durationSec);
      if (Math.abs(el.playbackRate - rate) > 0.01) el.playbackRate = rate;
      if (isPlaying && inside && !atEnd) {
        if (Math.abs(el.currentTime - target) > 0.28) el.currentTime = target;
        if (el.paused) el.play().catch(() => {});
      } else if (isPlaying && inside && !el.paused) {
        /* last instants of the source: let it finish; play() on a finished media would restart it */
      } else {
        if (!el.paused) el.pause();
        // A paused player still empties its buffer over the first instants of the next clip.
        const ch = audioChains.get(el);
        if (ch) ch.gain.gain.value = 0;
        // Also places the clips to come on their first image, so that a cut does not start with a black picture.
        if (Math.abs(el.currentTime - target) > (isPlaying ? 0.08 : 0.015)) el.currentTime = target;
      }
    }
  }

  function loop(now: number) {
    if (!isPlaying) return;
    if (!lastTickMs) lastTickMs = now;
    playheadSec += Math.max(0, now - lastTickMs) / 1000; lastTickMs = now;
    if (playheadSec >= getTotalDuration()) {
      if (onExportEnd) onExportEnd(); else stopPlayback(false);
      return;
    }
    syncMediaPlayback(); renderFrame(); updateTimecodeUi();
    rafId = requestAnimationFrame(loop);
  }
  function startPlayback() {
    if (!clips.length || isPlaying) return;
    stopSoundPreview(); void resumeAudio();
    if (playheadSec >= getTotalDuration() - 0.05) playheadSec = 0;
    isPlaying = true; lastTickMs = 0; $('#vePlayBtn').textContent = '⏸ Pause'; syncMediaPlayback(); rafId = requestAnimationFrame(loop);
  }
  function stopPlayback(resetTime = false) {
    isPlaying = false; cancelAnimationFrame(rafId); $('#vePlayBtn').textContent = '▶️ Lecture';
    playheadSec = resetTime ? 0 : Math.min(playheadSec, Math.max(0, getTotalDuration() - 0.01));
    syncMediaPlayback(); renderFrame(); updateTimecodeUi();
  }
  function setPlayhead(sec: number) { playheadSec = Math.max(0, sec); syncMediaPlayback(); renderFrame(); updateTimecodeUi(); }

  /** Position, scale, rotation or opacity; on an animated clip the value goes into the keyframe under the cursor. */
  function setTransform(c: TimelineClip, patch: { x?: number; y?: number; scale?: number; rotation?: number; opacity?: number }) {
    const t = playheadSec - c.startSec;
    if (c.keyframes?.length && t >= 0 && t <= c.durationSec) c.keyframes = upsertKeyframe(c.keyframes, t, patch, transformOf(c));
    if (patch.x !== undefined) c.xOffset = patch.x;
    if (patch.y !== undefined) c.yOffset = patch.y;
    if (patch.scale !== undefined) c.scale = patch.scale;
    if (patch.rotation !== undefined) c.rotationDeg = patch.rotation;
    if (patch.opacity !== undefined) c.opacity = patch.opacity;
  }
  const transformOf = (c: TimelineClip) => ({ x: c.xOffset, y: c.yOffset, scale: c.scale, rotation: c.rotationDeg || 0, opacity: c.opacity });

  /** Tells the user when a track is locked. */
  function isLocked(tk: TrackKind): boolean {
    if (trackState[tk].locked) showToast('🔒 Cette piste est verrouillée.');
    return trackState[tk].locked;
  }

  /** Tracks where a clip can go. */
  const tracksFor = (c: TimelineClip): TrackKind[] => (c.mediaType === 'video' || c.mediaType === 'image' ? ['video1', 'video2'] : [c.track]);
  function trackAt(y: number): TrackKind | null {
    for (const row of root.querySelectorAll<HTMLElement>('.ve-track-row')) {
      const r = row.getBoundingClientRect();
      if (y >= r.top && y < r.bottom) return row.dataset.track as TrackKind;
    }
    return null;
  }

  // Direct dragging on the monitor of whatever is under the pointer, with center snap guides.
  canvas.addEventListener('mousedown', (ev) => {
    if (isExporting) return;
    const r = canvas.getBoundingClientRect();
    const sx = projW / Math.max(1, r.width), sy = projH / Math.max(1, r.height);
    const px = (ev.clientX - r.left) * sx, py = (ev.clientY - r.top) * sy;
    const under = hitBoxes.filter((b) => clips.includes(b.clip) && px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h).map((b) => b.clip);
    // The selected clip first when the pointer is on it, else what is in front.
    const c = under.find((x) => x.id === selectedClipId) || under[under.length - 1]
      || clips.find((x) => x.id === selectedClipId && x.mediaType !== 'audio');
    if (!c) return;
    if (c.id !== selectedClipId) { selectedClipId = c.id; syncInspector(); renderTimeline(); renderFrame(); }
    if (isLocked(c.track)) return;
    const before = snapshot();
    let changed = false;
    const startX = ev.clientX, startY = ev.clientY;
    const { x: origX, y: origY } = evaluateKeyframes(c.keyframes, playheadSec - c.startSec, transformOf(c));
    const onMove = (me: MouseEvent) => {
      if (!changed && Math.hypot(me.clientX - startX, me.clientY - startY) < 2) return;
      if (!changed) { changed = true; pushUndo(before); }
      let nx = Math.round(origX + (me.clientX - startX) * sx);
      let ny = Math.round(origY + (me.clientY - startY) * sy);
      centerGuides.x = Math.abs(nx) < 16;
      centerGuides.y = Math.abs(ny) < 16;
      if (centerGuides.x) nx = 0;
      if (centerGuides.y) ny = 0;
      setTransform(c, { x: nx, y: ny });
      renderFrame();
    };
    const onUp = () => {
      centerGuides.x = false; centerGuides.y = false;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      syncInspector(); renderFrame();
    };
    window.addEventListener('mousemove', onMove); window.addEventListener('mouseup', onUp);
  });

  async function addMediaPath(path: string) {
    if (isExporting) return showToast('Attendez la fin de l’exportation.');
    let f: { name: string };
    try { f = await rustApi.readFileDirect(path); } catch (e) { return showToast(`« ${baseName(path)} » impossible à ouvrir : ${errText(e)}`); }
    const mime = extToMime(f.name);
    clipSeq++;
    const mediaType: 'video' | 'image' | 'audio' = mime.startsWith('image/') ? 'image' : mime.startsWith('audio/') ? 'audio' : 'video';
    const clip: TimelineClip = {
      id: 'vc_' + clipSeq, track: 'video1', name: `${mediaType === 'image' ? '🖼️' : mediaType === 'audio' ? '🎵' : '🎬'} ${f.name}`,
      sourcePath: path, mediaType, startSec: 0, durationSec: 6, inOffsetSec: 0,
      volume: 100, speed: 1, speedRamp: 'flat', audioEq: 'normal', opacity: 100, brightness: 100, contrast: 100, saturate: 100,
      temperature: 0, hueDeg: 0, blurPx: 0, vignette: 0, fadeInSec: 0, fadeOutSec: 0,
      scale: 100, xOffset: 0, yOffset: 0, rotationDeg: 0, lutPreset: 'none', blendMode: 'source-over',
      transitionIn: 'none', transitionDurSec: 0.5, maskKind: 'none', vfxKind: 'none',
      chromaKey: { enabled: false, color: '#00ff00', tolerance: 42 }, keyframes: []
    };
    await hydrateClipElements(clip);
    if (clip.problem) return showToast(`« ${f.name} » n’a pas été ajouté : format illisible ou fichier endommagé.`);
    const d = mediaDuration(clip);
    if (Number.isFinite(d)) clip.durationSec = Math.max(0.05, Math.floor(d * 1000) / 1000);
    const goes: TrackKind = mediaType === 'image' ? (clips.some((c) => c.track === 'video1') ? 'video2' : 'video1') : mediaType === 'audio' ? 'audio' : 'video1';
    if (isLocked(goes)) { releaseClipMedia(clip); return; }
    pushUndo();
    // Placed after the wait: other clips may have been added meanwhile.
    clip.track = goes;
    clip.startSec = getContentEnd(clips.filter((c) => c.track === (mediaType === 'audio' ? 'audio' : 'video1')));
    clips.push(clip); selectedClipId = clip.id;
    renderTimeline(); syncInspector(); syncMediaPlayback(); renderFrame(); showToast(`Ajouté : ${f.name}`);
  }

  function syncFormatUi() {
    const pick = (sel: HTMLSelectElement, value: string, label: string) => {
      if (![...sel.options].some((o) => o.value === value)) sel.add(new Option(label, value));
      sel.value = value;
    };
    pick($<HTMLSelectElement>('#veResSel'), `${projW}x${projH}`, `${projW} × ${projH}`);
    pick($<HTMLSelectElement>('#veFpsSel'), String(projFps), `${projFps}fps`);
  }

  function syncTrackUi() {
    for (const tk of Object.keys(trackState) as TrackKind[]) {
      root.querySelector(`[data-thide="${tk}"]`)!.textContent = trackState[tk].hidden ? '🚫' : '👁';
      root.querySelector(`[data-tmute="${tk}"]`)!.textContent = trackState[tk].muted ? '🔇' : '🔊';
      root.querySelector(`[data-tlock="${tk}"]`)!.textContent = trackState[tk].locked ? '🔒' : '🔓';
    }
  }

  // The desktop app replaces window.confirm with an asynchronous dialog.
  const confirmReplace = async () => !isDirty() || await confirm('Le montage en cours a des modifications non enregistrées. Le remplacer et les perdre ?');

  /** Second place to look for a moved file: next to `nearPath`, under the same name. */
  const sameFolder = (nearPath: string, file: string) => nearPath.slice(0, nearPath.length - baseName(nearPath).length) + baseName(file);

  async function hydrateOrFind(c: TimelineClip, nearPath: string | null) {
    await hydrateClipElements(c);
    if (c.problem !== 'absent' || !c.sourcePath || !nearPath) return;
    const old = c.sourcePath, other = sameFolder(nearPath, old);
    if (other === old) return;
    c.sourcePath = other;
    await hydrateClipElements(c);
    if (c.problem) { c.sourcePath = old; c.problem = 'absent'; }
  }

  async function loadProject(proj: ToolityyVidProject, path: string | null, raw: string) {
    stopPlayback(false);
    customLuts = restoreExtras(raw, proj.clips);
    const old = clips;
    clips = [];
    old.forEach(releaseClipMedia);
    embedded.clear();
    undoStack = []; redoStack = [];
    $<HTMLButtonElement>('#veUndoBtn').disabled = true; $<HTMLButtonElement>('#veRedoBtn').disabled = true;
    projName = proj.name; projW = proj.width; projH = proj.height; projFps = proj.fps; playheadSec = proj.playheadSec; projPath = path;
    manualMarkers = proj.markers || []; beatMarkers = proj.beatMarkers || [];
    for (const tk of Object.keys(trackState) as TrackKind[]) {
      const t = proj.trackState?.[tk];
      trackState[tk] = { hidden: Boolean(t?.hidden), muted: Boolean(t?.muted), locked: Boolean(t?.locked) };
    }
    clipSeq = proj.clips.reduce((m, c) => Math.max(m, Number(/^vc_(\d+)$/.exec(c.id)?.[1] || 0)), proj.clips.length + 1);
    const seen = new Set<string>();
    const mine: TimelineClip[] = proj.clips.map(({ embeddedMedia, ...c }) => {
      const id = seen.has(c.id) ? 'vc_' + ++clipSeq : c.id;
      seen.add(id);
      if (embeddedMedia) { try { embedded.set(id, dataUrlToBlob(embeddedMedia)); } catch { /* shown as missing below */ } }
      return { ...c, id };
    });
    clips = mine;
    selectedClipId = clips[0]?.id || null;
    clearTimeout(autosaveTimer); autosavePending = false;
    savedRevision = ++revision;
    syncFormatUi(); syncTrackUi(); renderTimeline(); syncInspector(); renderFrame();
    for (const c of mine) await hydrateOrFind(c, path);
    renderTimeline(); syncInspector(); syncMediaPlayback(); renderFrame();
    const bad = [...new Set(mine.filter((c) => c.problem).map((c) => baseName(c.sourcePath || c.name)))];
    if (bad.length) showToast(`Projet « ${proj.name} » chargé, mais ${bad.length} média(s) introuvable(s) ou illisible(s) : ${bad.slice(0, 3).join(', ')}${bad.length > 3 ? '…' : ''}. Sélectionnez le clip ⚠️ puis « Relier… ».`);
    else showToast(`Projet « ${proj.name} » chargé !`);
  }

  async function openProjectPath(path: string) {
    if (isExporting) return showToast('Attendez la fin de l’exportation.');
    let proj: ToolityyVidProject, raw = '';
    try { raw = await rustApi.readTextFile(path); proj = parseVidProject(raw); }
    catch (e) { return showToast('Projet impossible à ouvrir : ' + (e instanceof SyntaxError ? 'fichier endommagé.' : errText(e))); }
    if (!(await confirmReplace()) || isExporting) return;
    await loadProject(proj, path, raw);
  }

  async function saveProject(saveAs = false): Promise<void> {
    if (!clips.length) return showToast('Le montage est vide.');
    const ext = '.toolityy-vid';
    if (!isTauriRuntime()) return downloadBlob(new Blob([serializeVidProject(await buildProjectDto())], { type: 'application/json' }), safeFileName(projName) + ext);
    let path = saveAs ? null : projPath;
    if (!path) {
      path = await rustApi.saveFilePath(safeFileName(projName) + ext, [{ name: 'Projet Vidéo Toolityy', extensions: ['toolityy-vid'] }]);
      if (!path) return showToast('Enregistrement annulé.');
      if (!path.toLowerCase().endsWith(ext)) path += ext;
    }
    const oldName = projName, rev = revision;
    projName = baseName(path).slice(0, -ext.length) || projName;
    try {
      const url = await blobToDataUrl(new Blob([serializeVidProject(await buildProjectDto())], { type: 'application/json' }));
      await rustApi.writeBase64File(path, url.slice(url.indexOf(',') + 1));
    } catch (e) { projName = oldName; return showToast('Projet NON enregistré : ' + errText(e)); }
    projPath = path; savedRevision = rev;
    showToast(`💼 Projet enregistré : ${baseName(path)}`);
  }

  const pickMediaAndAdd = run(async () => { const picked = await rustApi.pickFile([{ name: 'Vidéos & Images', extensions: ['mp4', 'webm', 'mov', 'mkv', 'avi', 'png', 'jpg', 'jpeg', 'webp'] }], true); for (const p of picked) await addMediaPath(p); });
  $('#veAddVideoBtn').addEventListener('click', pickMediaAndAdd); $('#veEmptyAddBtn').addEventListener('click', pickMediaAndAdd);
  $('#veAddAudioBtn').addEventListener('click', run(async () => { const picked = await rustApi.pickFile([{ name: 'Audio', extensions: ['mp3', 'wav', 'ogg', 'm4a', 'flac'] }], true); for (const p of picked) await addMediaPath(p); }));
  $('#veAddTextBtn').addEventListener('click', () => {
    if (isLocked('text')) return;
    const txt = prompt('Texte du titre / sous-titre :', 'MON TITRE'); if (!txt || !txt.trim()) return;
    pushUndo(); clipSeq++;
    const clip: TimelineClip = { id: 'vc_' + clipSeq, track: 'text', name: `𝐓 ${txt.slice(0, 14)}`, startSec: playheadSec, durationSec: 4, inOffsetSec: 0, mediaType: 'text', text: txt.trim(), textColor: '#ffffff', hiColor: '#facc15', fontSize: 54, subtitleStyle: 'karaoke', volume: 100, speed: 1, opacity: 100, brightness: 100, contrast: 100, saturate: 100, fadeInSec: 0.2, fadeOutSec: 0.2, scale: 100, xOffset: 0, yOffset: 0 };
    clips.push(clip); selectedClipId = clip.id; renderTimeline(); syncInspector(); renderFrame();
  });

  $('#veAutoSubBtn').addEventListener('click', async () => {
    if (isLocked('text')) return;
    const target = clips.find((c) => c.id === selectedClipId && c.sourcePath) || clips.find((c) => c.sourcePath && (c.mediaType === 'video' || c.mediaType === 'audio'));
    if (!target || !target.sourcePath) return showToast('Ajoutez d’abord une vidéo ou un audio.');
    showToast('Détection des phrases parlées en cours…');
    try {
      const segs = mapSourceSegments(target, await rustApi.videoDetectSpeech(target.sourcePath));
      if (!segs.length) return showToast('Aucun segment parlé détecté.');
      pushUndo();
      for (let i = 0; i < segs.length; i++) {
        clipSeq++;
        clips.push({
          id: 'vc_' + clipSeq, track: 'text', name: `💬 Sub #${i + 1}`,
          startSec: segs[i].startSec, durationSec: Math.max(0.2, segs[i].durationSec), inOffsetSec: 0,
          mediaType: 'text', text: `Phrase ${i + 1}`, textColor: '#ffffff', hiColor: '#facc15', fontSize: 48, subtitleStyle: 'karaoke',
          volume: 100, speed: 1, opacity: 100, brightness: 100, contrast: 100, saturate: 100, fadeInSec: 0.1, fadeOutSec: 0.1, scale: 100, xOffset: 0, yOffset: 0
        });
      }
      renderTimeline(); renderFrame(); showToast(`${segs.length} passages repérés : complétez leur texte avec « 💬 Éditer subs ».`);
    } catch (e: any) { showToast('Erreur : ' + errText(e)); }
  });

  $('#veEditSubsBtn').addEventListener('click', () => {
    if (isLocked('text')) return;
    const subs = clips.filter((c) => c.mediaType === 'text').sort((a, b) => a.startSec - b.startSec);
    if (!subs.length) return showToast('Aucun sous-titre ou titre sur la timeline.');
    const list = $('#veSubList'); list.innerHTML = '';
    let recorded = false;
    subs.forEach((s) => {
      const row = document.createElement('div');
      row.style.cssText = 'display:grid;grid-template-columns:86px 1fr;gap:6px;align-items:center';
      row.innerHTML = `<span class="t-mono" style="font-size:0.72rem">${fmtTimecode(s.startSec)}</span><input type="text" class="t-input" value="${esc((s.text || '').replace(/\n/g, ' '))}" />`;
      row.querySelector('input')!.addEventListener('input', (ev) => {
        if (!recorded) { recorded = true; pushUndo(); } else markChanged();
        s.text = (ev.target as HTMLInputElement).value;
        s.name = `💬 ${s.text.slice(0, 14)}`;
      });
      list.appendChild(row);
    });
    $('#veSubModal').style.display = 'flex';
  });
  $('#veCloseSubModal').addEventListener('click', () => { $('#veSubModal').style.display = 'none'; renderTimeline(); renderFrame(); });
  $('#veSaveSubModal').addEventListener('click', () => { $('#veSubModal').style.display = 'none'; renderTimeline(); renderFrame(); });

  $('#veCutSilencesBtn').addEventListener('click', async () => {
    const target = clips.find((c) => c.id === selectedClipId && c.sourcePath) || clips.find((c) => c.sourcePath && c.mediaType === 'video');
    if (!target || !target.sourcePath) return showToast('Sélectionnez un clip vidéo ou audio.');
    if (isLocked(target.track)) return;
    showToast('Suppression automatique des silences…');
    try {
      const segs = mapSourceSegments(target, await rustApi.videoDetectSpeech(target.sourcePath));
      const kept = segs.reduce((n, x) => n + x.durationSec, 0);
      if (!segs.length || kept > target.durationSec - 0.3) return showToast('Aucun silence significatif détecté.');
      if (!clips.includes(target)) return;
      pushUndo();
      // Two players taking turns are enough, however many pieces there are.
      const spare: TimelineClip = { ...target };
      cloneMedia(target, spare);
      let cursor = target.startSec;
      const newClips: TimelineClip[] = segs.map((x, i) => {
        clipSeq++;
        const src = i % 2 ? spare : target, last = i === segs.length - 1;
        const piece: TimelineClip = {
          ...target, videoEl: src.videoEl, audioEl: src.audioEl, id: 'vc_' + clipSeq, name: `${target.name} #${i + 1}`,
          startSec: cursor, durationSec: x.durationSec, inOffsetSec: x.inOffsetSec, speedRamp: 'flat',
          keyframes: target.keyframes?.map((k) => ({ ...k, timeOffsetSec: k.timeOffsetSec - (x.startSec - target.startSec) })),
          fadeInSec: i ? 0 : target.fadeInSec, fadeOutSec: last ? target.fadeOutSec : 0, transitionIn: i ? 'none' : target.transitionIn
        };
        cursor = piece.startSec + piece.durationSec;
        return piece;
      });
      clips = clips.filter((x) => x.id !== target.id).concat(newClips);
      selectedClipId = newClips[0]?.id || null;
      renderTimeline(); syncInspector(); syncMediaPlayback(); renderFrame();
      showToast(`${segs.length} séquence(s) conservée(s) sans silences !`);
    } catch (e: any) { showToast('Erreur : ' + errText(e)); }
  });

  $('#veBeatsBtn').addEventListener('click', async (ev) => {
    if ((ev as MouseEvent).shiftKey) { beatMarkers = []; markChanged(); renderTimeline(); return showToast('Temps forts effacés.'); }
    const target = clips.find((c) => c.id === selectedClipId && (c.peaks?.length || c.sourcePath)) || clips.find((c) => c.peaks?.length || c.sourcePath);
    if (!target) return showToast('Sélectionnez un clip audio ou vidéo.');
    const peaks = target.sourcePath ? await rustApi.videoExtractPeaks(target.sourcePath, 400).catch(() => []) : target.peaks || [];
    if (!peaks.length) return showToast('Aucune piste audio analysable.');
    const srcDur = Number.isFinite(mediaDuration(target)) ? mediaDuration(target) : target.durationSec;
    const beats = detectBeatsFromPeaks(peaks, srcDur).map((t) => ({ start_sec: t, end_sec: t + 0.06 }));
    beatMarkers = mapSourceSegments(target, beats).map((b) => Math.round(b.startSec * 100) / 100);
    markChanged(); renderTimeline();
    showToast(`${beatMarkers.length} repères de rythme (jaunes) ajoutés${srcDur / peaks.length > 0.15 ? ' — approximatifs sur un son aussi long' : ''} !`);
  });

  $('#veMarkerBtn').addEventListener('click', () => {
    const t = Math.round(playheadSec * 100) / 100;
    const near = manualMarkers.find((m) => Math.abs(m - playheadSec) < 0.06);
    if (near !== undefined) { manualMarkers = manualMarkers.filter((m) => m !== near); markChanged(); renderTimeline(); return showToast('Repère retiré.'); }
    manualMarkers = [...manualMarkers, t]; markChanged();
    renderTimeline(); showToast(`🔖 Repère posé à ${fmtTimecode(t)}`);
  });

  $('#veRecMicBtn').addEventListener('click', async () => {
    if (micRec && micRec.state === 'recording') { micRec.stop(); $('#veRecMicBtn').textContent = '🔴 Micro'; return; }
    if (isLocked('audio')) return;
    try {
      micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chunks: BlobPart[] = []; micRec = new MediaRecorder(micStream); const startAt = playheadSec, t0 = Date.now();
      micRec.ondataavailable = (ev) => { if (ev.data.size > 0) chunks.push(ev.data); };
      micRec.onstop = () => {
        micStream?.getTracks().forEach((t) => t.stop()); micStream = null;
        $('#veRecMicBtn').textContent = '🔴 Micro';
        if (!chunks.length) return showToast('Aucun son enregistré.');
        const blob = new Blob(chunks, { type: 'audio/webm' });
        pushUndo(); clipSeq++;
        const dur = Math.max(0.5, Math.round(((Date.now() - t0) / 1000) * 10) / 10);
        const c: TimelineClip = { id: 'vc_' + clipSeq, track: 'audio', name: '🎙️ Voix-off', startSec: startAt, durationSec: dur, inOffsetSec: 0, mediaType: 'audio', volume: 100, speed: 1, audioEq: 'podcast', opacity: 100, brightness: 100, contrast: 100, saturate: 100, fadeInSec: 0.1, fadeOutSec: 0.1, scale: 100, xOffset: 0, yOffset: 0 };
        embedded.set(c.id, blob);
        clips.push(c); selectedClipId = c.id; renderTimeline(); syncInspector(); showToast('Voix-off ajoutée !');
        void hydrateClipElements(c).then(() => { c.durationSec = Math.min(c.durationSec, maxClipDuration(c, mediaDuration(c))); renderTimeline(); syncInspector(); });
      };
      micRec.start(); $('#veRecMicBtn').textContent = '⏹ Stop'; if (!isPlaying) startPlayback();
    } catch { micStream?.getTracks().forEach((t) => t.stop()); micStream = null; micRec = null; showToast('Micro indisponible ou refusé.'); }
  });

  root.querySelectorAll<HTMLButtonElement>('.ve-thide').forEach((b) => b.addEventListener('click', () => {
    const tk = b.dataset.thide as TrackKind; trackState[tk].hidden = !trackState[tk].hidden; markChanged();
    b.textContent = trackState[tk].hidden ? '🚫' : '👁'; renderTimeline(); renderFrame();
  }));
  root.querySelectorAll<HTMLButtonElement>('.ve-tmute').forEach((b) => b.addEventListener('click', () => {
    const tk = b.dataset.tmute as TrackKind; trackState[tk].muted = !trackState[tk].muted; markChanged();
    b.textContent = trackState[tk].muted ? '🔇' : '🔊'; syncMediaPlayback();
  }));
  root.querySelectorAll<HTMLButtonElement>('.ve-tlock').forEach((b) => b.addEventListener('click', () => {
    const tk = b.dataset.tlock as TrackKind; trackState[tk].locked = !trackState[tk].locked; markChanged();
    b.textContent = trackState[tk].locked ? '🔒' : '🔓';
  }));

  $('#veUndoBtn').addEventListener('click', doUndo); $('#veRedoBtn').addEventListener('click', doRedo);
  $('#vePlayBtn').addEventListener('click', () => { if (isPlaying) stopPlayback(false); else startPlayback(); });
  $('#veStopBtn').addEventListener('click', () => stopPlayback(true));
  $('#veSnapBtn').addEventListener('click', () => { snapEnabled = !snapEnabled; $('#veSnapBtn').style.borderColor = snapEnabled ? 'var(--t-accent)' : 'var(--t-border)'; });

  $('#veSplitBtn').addEventListener('click', () => {
    const c = clips.find((x) => x.id === selectedClipId);
    if (!c || playheadSec <= c.startSec + 0.1 || playheadSec >= c.startSec + c.durationSec - 0.1) return showToast('Placez le curseur rouge sur le clip.');
    if (isLocked(c.track)) return;
    pushUndo(); clipSeq++;
    const ramped = Boolean(c.speedRamp && c.speedRamp !== 'flat');
    const { first, second } = splitClip(c, playheadSec - c.startSec);
    const tail: TimelineClip = { ...c, ...second, id: 'vc_' + clipSeq, name: c.name + ' (2)' };
    cloneMedia(c, tail);
    Object.assign(c, first);
    clips.push(tail);
    renderTimeline(); syncInspector(); syncMediaPlayback(); renderFrame();
    if (ramped) showToast('Clip scindé : la courbe de vitesse devient une vitesse constante dans chaque partie.');
  });
  $('#veDupBtn').addEventListener('click', () => {
    const c = clips.find((x) => x.id === selectedClipId); if (!c || isLocked(c.track)) return;
    pushUndo(); clipSeq++;
    const mates = clips.filter((x) => x.track === c.track), at = c.startSec + c.durationSec;
    const free = !mates.some((x) => x !== c && x.startSec < at + c.durationSec - 0.01 && x.startSec + x.durationSec > at + 0.01);
    const copy: TimelineClip = { ...c, id: 'vc_' + clipSeq, name: c.name + ' (copie)', startSec: free ? at : getContentEnd(mates) };
    cloneMedia(c, copy);
    clips.push(copy); selectedClipId = copy.id; renderTimeline(); syncInspector(); syncMediaPlayback();
  });
  $('#veDetachAudioBtn').addEventListener('click', () => {
    const c = clips.find((x) => x.id === selectedClipId && x.mediaType === 'video'); if (!c || !c.mediaUrl) return showToast('Sélectionnez un clip vidéo.');
    if (isLocked(c.track) || isLocked('audio')) return;
    pushUndo(); clipSeq++;
    const url = c.fullUrl || c.mediaUrl;
    const audioClip: TimelineClip = { id: 'vc_' + clipSeq, track: 'audio', name: `🔊 ${c.name}`, sourcePath: c.sourcePath, mediaType: 'audio', mediaUrl: url, audioEl: makeMediaEl('audio', url) as HTMLAudioElement, startSec: c.startSec, durationSec: c.durationSec, inOffsetSec: c.inOffsetSec, peaks: c.peaks, volume: c.volume, speed: c.speed, speedRamp: c.speedRamp, audioEq: c.audioEq, opacity: 100, brightness: 100, contrast: 100, saturate: 100, fadeInSec: c.fadeInSec, fadeOutSec: c.fadeOutSec, scale: 100, xOffset: 0, yOffset: 0 };
    c.volume = 0; clips.push(audioClip); selectedClipId = audioClip.id; renderTimeline(); syncInspector(); syncMediaPlayback();
  });
  $('#veFreezeBtn').addEventListener('click', run(async () => {
    if (!clips.length || isLocked('video2')) return;
    renderCleanFrame();
    const at = playheadSec, blob = dataUrlToBlob(canvas.toDataURL('image/jpeg', 0.95));
    renderFrame();
    clipSeq++;
    const c: TimelineClip = { id: 'vc_' + clipSeq, track: 'video2', name: '❄️ Arrêt image', mediaType: 'image', startSec: at, durationSec: 3, inOffsetSec: 0, volume: 100, speed: 1, opacity: 100, brightness: 100, contrast: 100, saturate: 100, fadeInSec: 0, fadeOutSec: 0, scale: 100, xOffset: 0, yOffset: 0 };
    embedded.set(c.id, blob);
    await hydrateClipElements(c);
    if (c.problem) return showToast('Arrêt sur image impossible.');
    pushUndo(); clips.push(c); selectedClipId = c.id; renderTimeline(); syncInspector(); renderFrame();
  }));
  $('#veSnapFrameBtn').addEventListener('click', async () => {
    renderCleanFrame();
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/png'));
    renderFrame();
    if (blob) await downloadBlob(blob, `${safeFileName(projName)}-miniature.png`);
  });
  /** Call it once `clip` is out of `clips`. */
  function releaseClipMedia(clip: TimelineClip) {
    for (const el of [clip.videoEl, clip.audioEl]) {
      if (!el || clips.some((c) => c.videoEl === el || c.audioEl === el)) continue;
      const ch = audioChains.get(el);
      if (ch) { ch.source.disconnect(); ch.nodes.forEach((n) => n.disconnect()); ch.gain.disconnect(); audioChains.delete(el); }
      try { el.pause(); el.removeAttribute('src'); el.load(); } catch { /* ignore */ }
    }
    // Blob URLs (synth audio, voice-over, imported images) are owned by the
    // project: revoke only when no remaining clip still references the same
    // URL (duplicated clips share it). Stream URLs are left to the backend.
    if (clip.mediaUrl && clip.mediaUrl.startsWith('blob:') && !clips.some((c) => c.mediaUrl === clip.mediaUrl)) {
      URL.revokeObjectURL(clip.mediaUrl);
    }
    clip.videoEl = undefined; clip.audioEl = undefined; clip.imgEl = undefined;
  }

  const removeSelected = (closeGap: boolean) => {
    const sel = clips.find((c) => c.id === selectedClipId);
    if (!sel || isLocked(sel.track)) return;
    pushUndo();
    clips = closeGap ? rippleRemove(clips, sel.id) : clips.filter((c) => c !== sel);
    releaseClipMedia(sel);
    selectedClipId = null;
    renderTimeline(); syncInspector(); syncMediaPlayback(); renderFrame();
  };
  $('#veDelClipBtn').addEventListener('click', () => removeSelected(false));
  $('#veRippleBtn').addEventListener('click', () => removeSelected(true));

  $('#veProxyBtn').addEventListener('click', async () => {
    const c = clips.find((x) => x.id === selectedClipId && x.sourcePath); if (!c || !c.sourcePath) return;
    showToast('Création du proxy 720p fluide…');
    try {
      const url = await rustApi.mediaStreamUrl(await rustApi.videoGenerateProxy(c.sourcePath));
      if (!c.videoEl || !clips.includes(c)) return;
      if (!c.fullUrl) c.fullUrl = c.mediaUrl;
      c.videoEl.src = url; c.mediaUrl = url;
      await waitMedia(c.videoEl); syncMediaPlayback(); renderFrame();
      showToast('Proxy 720p activé pour l’aperçu (l’export garde la qualité d’origine).');
    } catch (e: any) { showToast('Proxy : ' + errText(e)); }
  });

  $('#veRelinkBtn').addEventListener('click', run(async () => {
    const c = clips.find((x) => x.id === selectedClipId && x.sourcePath && x.problem); if (!c) return;
    const [picked] = await rustApi.pickFile([{ name: 'Média', extensions: [baseName(c.sourcePath!).split('.').pop() || '*', 'mp4', 'webm', 'mov', 'mkv', 'avi', 'png', 'jpg', 'jpeg', 'webp', 'mp3', 'wav', 'ogg', 'm4a', 'flac'] }]);
    if (!picked) return;
    pushUndo();
    const old = c.sourcePath!;
    let found = 0;
    for (const x of clips.filter((y) => y.problem && y.sourcePath)) {
      if (x.sourcePath === old) { x.sourcePath = picked; await hydrateClipElements(x); } else await hydrateOrFind(x, picked);
      if (!x.problem) found++;
    }
    renderTimeline(); syncInspector(); syncMediaPlayback(); renderFrame();
    showToast(found ? `${found} clip(s) relié(s).` : 'Ce fichier n’est pas lisible.');
  }));

  $('#veSaveProjBtn').addEventListener('click', (e) => run(() => saveProject(e.shiftKey))());
  $('#veOpenProjBtn').addEventListener('click', run(async () => { const picked = await rustApi.pickFile([{ name: 'Projet Vidéo Toolityy', extensions: ['toolityy-vid'] }]); if (picked[0]) await openProjectPath(picked[0]); }));
  const recover = async (raw: string) => {
    if (!raw || !(await confirmReplace()) || isExporting) return;
    await loadProject(parseVidProject(raw), null, raw);
    savedRevision = -1; // recovered but not saved by the user yet
  };
  $('#veRecoverBtn').addEventListener('click', run(async () => recover(recoverRaw || (await rustApi.storeGet<string>(AUTOSAVE_VID_KEY, '')))));
  $('#veRecoverPrevBtn').addEventListener('click', run(async () => recover(recoverPrevRaw)));

  $('#veImpSrtBtn').addEventListener('click', run(async () => {
    if (isLocked('text')) return;
    const picked = await rustApi.pickFile([{ name: 'Sous-titres', extensions: ['srt', 'vtt'] }]); if (!picked[0]) return;
    const cues = parseSrtContent(await rustApi.readTextFile(picked[0])); if (!cues.length) return showToast('Aucun sous-titre valide.');
    pushUndo();
    cues.forEach((q, i) => { clipSeq++; clips.push({ id: 'vc_' + clipSeq, track: 'text', name: `💬 ${q.text.slice(0, 14) || i + 1}`, startSec: q.startSec, durationSec: Math.max(0.3, q.endSec - q.startSec), inOffsetSec: 0, mediaType: 'text', text: q.text, textColor: '#ffffff', hiColor: '#facc15', fontSize: 50, subtitleStyle: 'karaoke', volume: 100, speed: 1, opacity: 100, brightness: 100, contrast: 100, saturate: 100, fadeInSec: 0, fadeOutSec: 0, scale: 100, xOffset: 0, yOffset: 0 }); });
    renderTimeline(); renderFrame(); showToast(`${cues.length} sous-titres importés !`);
  }));
  $('#veExpSrtBtn').addEventListener('click', async () => {
    const textClips = clips.filter((c) => c.track === 'text' && c.text).sort((a, b) => a.startSec - b.startSec);
    if (!textClips.length) return showToast('Aucun sous-titre à exporter.');
    await downloadBlob(new Blob([exportSrtContent(textClips.map((c) => ({ startSec: c.startSec, endSec: c.startSec + c.durationSec, text: c.text! })))], { type: 'text/plain;charset=utf-8' }), 'sous-titres.srt');
  });

  $('#veResSel').addEventListener('change', (e) => {
    const [w, h] = (e.target as HTMLSelectElement).value.split('x').map(Number);
    if (!w || !h || (w === projW && h === projH)) return;
    pushUndo();
    // Offsets are in pixels of the picture: without this a title, or a mask over a face, would move away.
    const main = clips.find((c) => c.track === 'video1' && (c.videoEl?.videoWidth || c.imgEl?.naturalWidth));
    const k = offsetScaleForResize(projW, projH, w, h, main?.videoEl?.videoWidth || main?.imgEl?.naturalWidth, main?.videoEl?.videoHeight || main?.imgEl?.naturalHeight);
    for (const c of clips) {
      c.xOffset = Math.round(c.xOffset * k * 100) / 100; c.yOffset = Math.round(c.yOffset * k * 100) / 100;
      c.keyframes = c.keyframes?.map((f) => ({ ...f, x: f.x === undefined ? undefined : f.x * k, y: f.y === undefined ? undefined : f.y * k }));
    }
    projW = w; projH = h; syncInspector(); renderFrame();
  });
  $('#veFpsSel').addEventListener('change', (e) => { projFps = Number((e.target as HTMLSelectElement).value) || 30; markChanged(); });
  $('#veZoom').addEventListener('input', (e) => { pxPerSec = Number((e.target as HTMLInputElement).value); renderTimeline(); });
  $('#veRuler').addEventListener('mousedown', (e) => {
    const seek = (ev: MouseEvent) => setPlayhead(Math.round(((ev.clientX - $('#veRuler').getBoundingClientRect().left) / pxPerSec) * 20) / 20);
    const onUp = () => { window.removeEventListener('mousemove', seek); window.removeEventListener('mouseup', onUp); };
    window.addEventListener('mousemove', seek); window.addEventListener('mouseup', onUp);
    seek(e);
  });

  for (const evName of ['input', 'change', 'click']) $('#veInspector').addEventListener(evName, (e) => { editControl = (e.target as HTMLElement).id; }, true);
  const updSel = (fn: (c: TimelineClip) => void) => { const c = clips.find((x) => x.id === selectedClipId); if (!c) return; if (isLocked(c.track)) return syncInspector(); pushUndoForEdit(c.id); fn(c); renderTimeline(); syncMediaPlayback(); renderFrame(); };
  $('#veClipStart').addEventListener('change', (e) => updSel((c) => { c.startSec = Math.max(0, Number((e.target as HTMLInputElement).value) || 0); }));
  $('#veClipDur').addEventListener('change', (e) => { updSel((c) => { c.durationSec = Math.min(maxClipDuration(c, mediaDuration(c)), Math.max(0.2, Number((e.target as HTMLInputElement).value) || 1)); }); syncInspector(); });
  $('#veCensorMode').addEventListener('change', (e) => updSel((c) => { c.censorMode = (e.target as HTMLSelectElement).value as CensorModeKind; }));
  $('#veCensorStr').addEventListener('input', (e) => updSel((c) => { c.censorStrength = Number((e.target as HTMLInputElement).value); }));
  $('#veCensorW').addEventListener('input', (e) => updSel((c) => { c.censorW = Number((e.target as HTMLInputElement).value); }));
  $('#veCensorH').addEventListener('input', (e) => updSel((c) => { c.censorH = Number((e.target as HTMLInputElement).value); }));
  $('#veClipText').addEventListener('input', (e) => updSel((c) => { c.text = (e.target as HTMLInputElement).value; c.name = `𝐓 ${c.text.slice(0, 14)}`; }));
  $('#veSubStyle').addEventListener('change', (e) => updSel((c) => { c.subtitleStyle = (e.target as HTMLSelectElement).value as SubtitleStyleKind; }));
  $('#veClipColor').addEventListener('input', (e) => updSel((c) => { c.textColor = (e.target as HTMLInputElement).value; }));
  $('#veClipHiCol').addEventListener('input', (e) => updSel((c) => { c.hiColor = (e.target as HTMLInputElement).value; }));
  $('#veClipFont').addEventListener('change', (e) => updSel((c) => { c.fontFamily = (e.target as HTMLInputElement).value.trim() || undefined; }));
  for (const [id, k] of CROP_IDS) $(id).addEventListener('change', (e) => {
    updSel((c) => { c.crop = cleanCrop({ ...(c.crop || {}), [k]: Number((e.target as HTMLInputElement).value) || 0 }); });
    syncInspector();
  });
  $('#veCubeBtn').addEventListener('click', run(async () => {
    const c = clips.find((x) => x.id === selectedClipId && (x.mediaType === 'video' || x.mediaType === 'image'));
    if (!c) return showToast('Sélectionnez une vidéo ou une image.');
    if (isLocked(c.track)) return;
    const [path] = await rustApi.pickFile([{ name: 'Filtre de couleur', extensions: ['cube'] }]);
    if (!path) return;
    const lut = parseCube(await rustApi.readTextFile(path), baseName(path).replace(/\.cube$/i, ''));
    const id = 'cube_' + Date.now().toString(36);
    customLuts.set(id, lut);
    if (clips.includes(c)) { pushUndo(); c.cubeId = id; syncInspector(); renderFrame(); showToast(`Filtre appliqué : ${lut.name}`); }
  }));
  $('#veCubeDelBtn').addEventListener('click', () => { updSel((c) => { c.cubeId = undefined; }); syncInspector(); });

  /** Puts a processed copy in place of the source of every clip cut from the same file. */
  const processSource = (kind: 'stabilize' | 'denoise') => run(async () => {
    const c = clips.find((x) => x.id === selectedClipId && x.sourcePath && !x.problem);
    if (!c || isLocked(c.track)) return;
    stopPlayback(false);
    const old = c.sourcePath!, made = await runVideoTool(kind, old, showToast);
    if (!made) return;
    const same = clips.filter((x) => x.sourcePath === old && !trackState[x.track].locked && (kind === 'denoise' || x.mediaType === 'video'));
    if (!same.length || isExporting) return showToast(`Fichier créé : ${made}`);
    pushUndo();
    const before = same.map((x) => ({ ...x }));
    for (const x of same) { x.sourcePath = made; x.fullUrl = undefined; x.videoEl = undefined; x.audioEl = undefined; x.mediaUrl = undefined; }
    before.forEach(releaseClipMedia);
    for (const x of same) await hydrateClipElements(x);
    renderTimeline(); syncInspector(); syncMediaPlayback(); renderFrame();
    showToast(`${kind === 'stabilize' ? 'Vidéo stabilisée' : 'Bruit réduit'} : ${baseName(made)}. L’original est intact.`);
  });
  $('#veStabBtn').addEventListener('click', processSource('stabilize'));
  $('#veDenoiseBtn').addEventListener('click', processSource('denoise'));
  const recordScreen = run(() => openScreenRecorder({ showToast, openInEditor: addMediaPath }));
  $('#veRecScreenBtn').addEventListener('click', recordScreen); $('#veEmptyRecBtn').addEventListener('click', recordScreen);

  const gpuBox = $<HTMLInputElement>('#veGpu');
  void gpuAllowed().then((on) => { gpuBox.checked = on; });
  gpuBox.addEventListener('change', run(async () => {
    await rustApi.storeSet(GPU_KEY, gpuBox.checked);
    if (!gpuBox.checked) return showToast('Export par le processeur.');
    const found = await videoTools.detectGpu();
    showToast(found ? `Export accéléré : ${found}.` : 'Aucune carte graphique utilisable trouvée : l’export se fera avec le processeur.');
  }));

  $('#veClipFsz').addEventListener('input', (e) => updSel((c) => { c.fontSize = Number((e.target as HTMLInputElement).value); $('#veClipFszVal').textContent = String(c.fontSize); }));

  const previewClipTransition = () => {
    const c = clips.find((x) => x.id === selectedClipId);
    if (!c) return;
    playheadSec = c.startSec;
    const dur = (c.transitionDurSec ?? 0.5) + 0.35;
    const t0 = performance.now();
    const tick = (now: number) => {
      if (isPlaying || isExporting) return;
      const dt = (now - t0) / 1000;
      if (dt >= dur) return;
      setPlayhead(c.startSec + dt);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };
  $('#veTransIn').addEventListener('change', (e) => { updSel((c) => { c.transitionIn = (e.target as HTMLSelectElement).value as TransitionKind; }); previewClipTransition(); });
  $('#vePrevTransBtn').addEventListener('click', previewClipTransition);
  $('#veTransDur').addEventListener('change', (e) => updSel((c) => { c.transitionDurSec = Math.max(0.1, Number((e.target as HTMLInputElement).value) || 0.5); }));
  $('#veMaskSel').addEventListener('change', (e) => updSel((c) => { c.maskKind = (e.target as HTMLSelectElement).value as VideoMaskKind; }));
  $('#veBlendSel').addEventListener('change', (e) => updSel((c) => { c.blendMode = (e.target as HTMLSelectElement).value as GlobalCompositeOperation; }));
  $('#veVfxSel').addEventListener('change', (e) => updSel((c) => { c.vfxKind = (e.target as HTMLSelectElement).value as VideoVfxKind; }));
  $('#veAutoBlurBg').addEventListener('change', (e) => updSel((c) => { c.autoBlurBg = (e.target as HTMLInputElement).checked; }));
  $('#veLutSel').addEventListener('change', (e) => updSel((c) => { c.lutPreset = (e.target as HTMLSelectElement).value; }));
  $('#veClipOp').addEventListener('input', (e) => updSel((c) => { setTransform(c, { opacity: Number((e.target as HTMLInputElement).value) }); $('#veClipOpVal').textContent = `${c.opacity}%`; }));
  $('#veClipScale').addEventListener('input', (e) => updSel((c) => { setTransform(c, { scale: Number((e.target as HTMLInputElement).value) }); $('#veClipScaleVal').textContent = `${c.scale}%`; }));
  $('#veClipX').addEventListener('change', (e) => updSel((c) => { setTransform(c, { x: Number((e.target as HTMLInputElement).value) || 0 }); }));
  $('#veClipY').addEventListener('change', (e) => updSel((c) => { setTransform(c, { y: Number((e.target as HTMLInputElement).value) || 0 }); }));
  $('#veMirrorHBtn').addEventListener('click', () => updSel((c) => { c.mirrorH = !c.mirrorH; }));
  $('#veMirrorVBtn').addEventListener('click', () => updSel((c) => { c.mirrorV = !c.mirrorV; }));
  $('#veClipRot').addEventListener('input', (e) => updSel((c) => { setTransform(c, { rotation: Number((e.target as HTMLInputElement).value) }); }));
  $('#veClipBri').addEventListener('input', (e) => updSel((c) => { c.brightness = Number((e.target as HTMLInputElement).value); }));
  $('#veClipCon').addEventListener('input', (e) => updSel((c) => { c.contrast = Number((e.target as HTMLInputElement).value); }));
  $('#veClipSat').addEventListener('input', (e) => updSel((c) => { c.saturate = Number((e.target as HTMLInputElement).value); }));
  $('#veClipTemp').addEventListener('input', (e) => updSel((c) => { c.temperature = Number((e.target as HTMLInputElement).value); }));
  $('#veClipHue').addEventListener('input', (e) => updSel((c) => { c.hueDeg = Number((e.target as HTMLInputElement).value); }));
  $('#veClipBlur').addEventListener('input', (e) => updSel((c) => { c.blurPx = Number((e.target as HTMLInputElement).value); }));
  $('#veClipVig').addEventListener('input', (e) => updSel((c) => { c.vignette = Number((e.target as HTMLInputElement).value); }));
  $('#veChromaEn').addEventListener('change', (e) => updSel((c) => { c.chromaKey = { ...(c.chromaKey || { color: '#00ff00', tolerance: 42 }), enabled: (e.target as HTMLInputElement).checked }; }));
  $('#veChromaCol').addEventListener('input', (e) => updSel((c) => { c.chromaKey = { ...(c.chromaKey || { enabled: true, tolerance: 42 }), color: (e.target as HTMLInputElement).value }; }));
  $('#veChromaTol').addEventListener('input', (e) => updSel((c) => { c.chromaKey = { ...(c.chromaKey || { enabled: true, color: '#00ff00' }), tolerance: Number((e.target as HTMLInputElement).value) }; }));
  $('#veClipVol').addEventListener('input', (e) => updSel((c) => { c.volume = Number((e.target as HTMLInputElement).value); $('#veClipVolVal').textContent = `${c.volume}%`; }));
  // Length of source to show while the slider moves: going back to 1x must give the first length back.
  let speedEdit = { id: '', speed: 0, dur: 0, span: 0 };
  $('#veClipSpd').addEventListener('input', (e) => {
    updSel((c) => {
      const end = c.startSec + c.durationSec;
      if (speedEdit.id !== c.id || speedEdit.speed !== c.speed || speedEdit.dur !== c.durationSec) speedEdit.span = c.durationSec * c.speed;
      c.speed = Number((e.target as HTMLInputElement).value) || 1;
      if (c.mediaType !== 'video' && c.mediaType !== 'audio') return;
      // The same images last more or less time; a slowed clip grows only up to the next one.
      const next = Math.min(Infinity, ...clips.filter((x) => x !== c && x.track === c.track && x.startSec >= end - 0.01).map((x) => x.startSec));
      c.durationSec = Math.max(0.05, Math.min(speedEdit.span / c.speed, Math.max(c.durationSec, next - c.startSec), maxClipDuration(c, mediaDuration(c))));
      speedEdit = { id: c.id, speed: c.speed, dur: c.durationSec, span: speedEdit.span };
    });
    syncInspector();
  });
  $('#veSpeedRampSel').addEventListener('change', (e) => updSel((c) => { c.speedRamp = (e.target as HTMLSelectElement).value as SpeedRampKind; }));
  $('#veAudioEqSel').addEventListener('change', (e) => updSel((c) => { c.audioEq = (e.target as HTMLSelectElement).value as AudioEqKind; }));
  $('#veClipFadeIn').addEventListener('change', (e) => updSel((c) => { c.fadeInSec = Math.max(0, Number((e.target as HTMLInputElement).value) || 0); }));
  $('#veClipFadeOut').addEventListener('change', (e) => updSel((c) => { c.fadeOutSec = Math.max(0, Number((e.target as HTMLInputElement).value) || 0); }));

  $('#veAddKfBtn').addEventListener('click', () => {
    updSel((c) => {
      const off = Math.max(0, Math.min(c.durationSec, Math.round((playheadSec - c.startSec) * 100) / 100));
      c.keyframes = upsertKeyframe(c.keyframes, off, {}, transformOf(c));
      showToast(`Image clé posée à ${off.toFixed(1)}s !`);
    }); syncInspector();
  });
  $('#veClearKfBtn').addEventListener('click', () => { updSel((c) => { c.keyframes = []; }); syncInspector(); });

  $('#veCancelExpBtn').addEventListener('click', () => { cancelExportRequested = true; rustApi.videoExportCancel().catch(() => {}); });

  const setExportText = (t: string) => { $('#veExportTxt').textContent = t; };
  const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

  /** Swaps the proxies for the original files; returns the function that puts them back. */
  async function useFullQuality(): Promise<() => void> {
    const swapped = [...new Map(clips.filter((c) => c.fullUrl && c.videoEl).map((c) => [c.videoEl!, c])).values()];
    for (const c of swapped) {
      const el = c.videoEl!;
      el.src = c.fullUrl!;
      if (!(await waitMedia(el))) throw new Error(`« ${c.name} » : fichier d’origine illisible.`);
    }
    return () => { for (const c of swapped) if (c.videoEl && c.mediaUrl) c.videoEl.src = c.mediaUrl; };
  }

  /** Plays the edit once and records it. Returns null if the user cancelled. */
  async function captureTimeline(total: number, reencoded: boolean): Promise<Blob | null> {
    stopPlayback(true);
    await resumeAudio();
    syncMediaPlayback();
    // Every player must show its first image before the recording starts.
    for (let i = 0; i < 100 && clips.some((c) => c.videoEl && (c.videoEl.readyState < 2 || c.videoEl.seeking)); i++) await pause(80);
    if (cancelExportRequested) return null;
    renderFrame();

    const stream = canvas.captureStream(projFps);
    let dest: MediaStreamAudioDestinationNode | null = null;
    if (audioCtx?.state === 'running' && audioMaster) {
      dest = audioCtx.createMediaStreamDestination();
      audioMaster.connect(dest);
      for (const track of dest.stream.getAudioTracks()) stream.addTrack(track);
      for (const el of mediaOwners().keys()) chainFor(el);
    } else if (clips.some(hasSound)) throw new Error('le son ne peut pas être enregistré (aucun périphérique audio actif).');

    const recMime = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp9', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m)) || 'video/webm';
    // A copy that will be encoded again must lose almost nothing the first time.
    const workRate = Math.round(Math.max(12e6, Math.min(60e6, projW * projH * projFps * 0.35)));
    const rec = new MediaRecorder(stream, { mimeType: recMime, videoBitsPerSecond: reencoded ? workRate : projW * projH >= 3840 * 2160 ? 16_000_000 : 8_000_000 });
    const chunks: BlobPart[] = [];
    // A hidden window is no longer drawn: wait for it rather than record a frozen picture.
    const onVisibility = () => {
      if (rec.state === 'inactive') return;
      if (document.hidden) { isPlaying = false; cancelAnimationFrame(rafId); syncMediaPlayback(); rec.pause(); }
      else if (rec.state === 'paused') { rec.resume(); isPlaying = true; lastTickMs = 0; rafId = requestAnimationFrame(loop); }
    };
    let ticker: any = null;
    try {
      const done = new Promise<void>((res, rej) => {
        rec.ondataavailable = (ev) => { if (ev.data.size > 0) chunks.push(ev.data); };
        rec.onstop = () => res();
        rec.onerror = () => rej(new Error('l’enregistrement du rendu a échoué.'));
      });
      const finish = () => {
        isPlaying = false; cancelAnimationFrame(rafId);
        if (rec.state !== 'inactive') rec.stop();
      };
      onExportEnd = finish;
      ticker = setInterval(() => {
        if (cancelExportRequested) return finish();
        setExportText(document.hidden ? '⏸ Rendu en pause : gardez la fenêtre visible' : `⏳ Rendu : ${fmtTimecode(playheadSec)} / ${fmtTimecode(total)}`);
      }, 150);
      document.addEventListener('visibilitychange', onVisibility);
      rec.start(); startPlayback();
      if (document.hidden) onVisibility();
      await done;
    } finally {
      clearInterval(ticker); onExportEnd = null;
      document.removeEventListener('visibilitychange', onVisibility);
      if (rec.state !== 'inactive') { try { rec.stop(); } catch { /* already stopped */ } }
      stream.getTracks().forEach((t) => t.stop());
      if (dest && audioMaster) audioMaster.disconnect(dest);
      stopPlayback(true);
    }
    if (cancelExportRequested) return null;
    const blob = new Blob(chunks, { type: 'video/webm' });
    if (!blob.size) throw new Error('le rendu est vide.');
    return blob;
  }

  /** Encodes the recording with FFmpeg. Returns false if the user cancelled. */
  async function encodeWithFfmpeg(blob: Blob, path: string, ext: string, total: number): Promise<boolean> {
    if (!(await rustApi.mediaFfmpegStatus())) { setExportText('⬇️ Préparation encodeur FFmpeg…'); await rustApi.mediaInstallFfmpeg(); }
    const parts: string[] = [];
    let poll: any = null;
    try {
      for (let off = 0; off < blob.size; off += TEMP_PART_BYTES) {
        if (cancelExportRequested) return false;
        setExportText(`⚙️ Préparation du rendu ${Math.round((off / blob.size) * 100)} %…`);
        const bytes = Array.from(new Uint8Array(await blob.slice(off, off + TEMP_PART_BYTES).arrayBuffer()));
        const part = await rustApi.videoSaveTempBlob(bytes, 'webm');
        if (parts.includes(part)) throw new Error('fichier temporaire en double.');
        parts.push(part);
        await pause(3); // the backend names these files by the millisecond
      }
      if (cancelExportRequested) return false;
      setExportText(`⚙️ Encodage ${ext.toUpperCase()}…`);
      poll = setInterval(async () => { try { const st = await rustApi.videoExportStatus(); if (st.running) setExportText(`⚙️ ${st.message}`); } catch { /* ignore */ } }, 300);
      const res = await rustApi.videoExportFfmpeg({
        // FFmpeg reads the parts as a single file.
        inputPath: parts.length > 1 ? 'concat:' + parts.join('|') : parts[0],
        outputPath: path, format: ext === 'mp4' && $<HTMLSelectElement>('#veCodecSel').value === 'hevc' ? 'mp4_hevc' : ext, useGpu: gpuBox.checked, width: projW, height: projH, fps: projFps, crf: 20, durationSec: total, cleanupInput: parts.length === 1
      });
      if (res.cancelled) return false;
      if (!res.ok) throw new Error(res.message || 'erreur FFmpeg.');
      return true;
    } finally {
      clearInterval(poll);
      await rustApi.videoDeleteTempBlobs(parts).catch(() => {});
    }
  }

  const hasSound = (c: TimelineClip) => Boolean(c.videoEl || c.audioEl) && c.volume > 0 && !trackState[c.track].muted;

  $('#veExportBtn').addEventListener('click', run(async () => {
    if (!clips.length || isExporting) return;
    if (micRec?.state === 'recording') return showToast('Arrêtez d’abord l’enregistrement du micro.');
    const broken = clips.filter((c) => c.problem);
    if (broken.length && !(await confirm(`${broken.length} clip(s) ⚠️ introuvable(s) ou illisible(s) seront absents de la vidéo. Exporter quand même ?`))) return;
    const picked = await rustApi.saveFilePath(`${safeFileName(projName)}.mp4`, [
      { name: $<HTMLSelectElement>('#veCodecSel').value === 'hevc' ? 'Vidéo MP4 (HEVC / H.265)' : 'Vidéo MP4 (H.264 universel)', extensions: ['mp4'] },
      { name: 'Vidéo WebM', extensions: ['webm'] },
      { name: 'GIF animé', extensions: ['gif'] },
      { name: 'Audio MP3', extensions: ['mp3'] },
      { name: 'Audio WAV', extensions: ['wav'] }
    ]);
    if (!picked || isExporting || !clips.length) return;
    const plan = planExport(picked, [...clips.map((c) => c.sourcePath), projPath || undefined]);
    if (plan.error) return showToast(plan.error);
    if ((plan.ext === 'mp3' || plan.ext === 'wav') && !clips.some(hasSound)) return showToast('Ce montage n’a aucun son à exporter.');

    isExporting = true; cancelExportRequested = false;
    hoverLutCss = null; hoverVfxKind = null;
    (document.activeElement as HTMLElement | null)?.blur?.();
    setExportText('⏳ Préparation…');
    $('#veExportBanner').style.display = 'flex'; $('#veExportShield').style.display = 'block';
    const total = getTotalDuration();
    let restoreProxies: (() => void) | null = null, blob: Blob | null = null, failure = '';
    try {
      restoreProxies = await useFullQuality();
      blob = await captureTimeline(total, plan.ext !== 'webm');
      let ok = Boolean(blob);
      if (blob && plan.ext === 'webm') {
        const url = await blobToDataUrl(blob);
        await rustApi.writeBase64File(plan.path, url.slice(url.indexOf(',') + 1));
      } else if (blob) ok = await encodeWithFfmpeg(blob, plan.path, plan.ext, total);
      showToast(ok ? `Export réussi : ${plan.path}` : 'Exportation annulée.');
    } catch (err) {
      failure = errText(err);
    } finally {
      isExporting = false;
      $('#veExportBanner').style.display = 'none'; $('#veExportShield').style.display = 'none';
      restoreProxies?.();
      stopPlayback(true);
    }
    if (!failure) return;
    if (!blob) return showToast('Export impossible : ' + failure);
    // The recording took the whole length of the edit: do not lose it.
    showToast(`Export ${plan.ext.toUpperCase()} impossible (${failure}). Vous pouvez enregistrer le rendu en WebM.`);
    await downloadBlob(blob, `${safeFileName(projName)}.webm`);
  }));

  window.addEventListener('keydown', (e) => {
    if (!root.classList.contains('active') || isExporting) return;
    const key = e.key.toLowerCase(), ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && key === 's') { e.preventDefault(); run(() => saveProject(e.shiftKey))(); return; }
    const target = e.target as HTMLElement | null, tag = target?.tagName, slider = tag === 'INPUT' && (target as HTMLInputElement).type === 'range';
    if ((tag === 'INPUT' && !slider) || tag === 'TEXTAREA' || tag === 'SELECT' || $('#veSubModal').style.display === 'flex') return;
    if (ctrl) {
      if (key === 'z') { e.preventDefault(); void (e.shiftKey ? doRedo() : doUndo()); }
      else if (key === 'y') { e.preventDefault(); void doRedo(); }
      else if (key === 'd') { e.preventDefault(); $('#veDupBtn').click(); }
      return;
    }
    if (e.altKey) return;
    if (e.code === 'Space') { e.preventDefault(); $('#vePlayBtn').click(); }
    else if (key === 's') $('#veSplitBtn').click();
    else if (key === 'm') $('#veMarkerBtn').click();
    else if (e.key === 'Delete') $(e.shiftKey ? '#veRippleBtn' : '#veDelClipBtn').click();
    else if (!slider && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      // One image at a time, or one second with Shift.
      e.preventDefault();
      if (isPlaying) stopPlayback(false);
      setPlayhead(playheadSec + (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 1 : 1 / projFps));
    }
  });

  renderLibraryPanel();
  renderTimeline();
  renderFrame();
  return { addMediaPath, openProjectPath, hasUnsavedChanges: isDirty };
}
