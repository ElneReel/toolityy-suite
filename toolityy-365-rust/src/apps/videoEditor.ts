import { rustApi } from '../api/tauriBridge';
import {
  applyChromaKeyBuffer,
  applyVideoMaskClip,
  computeTransitionState,
  computeVfxFrame,
  detectBeatsFromPeaks,
  evaluateKeyframes,
  evaluateSpeedRamp,
  generateSynthMusicSamples,
  generateSynthSfxSamples,
  MUSIC_PRESETS,
  samplesToPeaks,
  samplesToWavBlob,
  SFX_PRESETS,
  VFX_CATALOG,
  VIDEO_LUTS
} from './videoEngine';
import {
  type AudioEqKind,
  type CensorModeKind,
  type ClipKeyframe,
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
  type VideoVfxKind
} from '../utils/projectFormat';

export interface VideoEditorController {
  addMediaPath(path: string): Promise<void>;
  openProjectPath(path: string): Promise<void>;
}

type TrackKind = 'video1' | 'video2' | 'text' | 'audio';
type LibTabKind = 'luts' | 'vfx' | 'audio' | 'templates';

interface TimelineClip extends SerializedVideoClip {
  mediaUrl?: string;
  videoEl?: HTMLVideoElement;
  imgEl?: HTMLImageElement;
  audioEl?: HTMLAudioElement;
  peaks?: number[];
}

const AUTOSAVE_VID_KEY = 'autosave_video_v1';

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

  const trackState: Record<TrackKind, { hidden: boolean; muted: boolean; locked: boolean }> = {
    video1: { hidden: false, muted: false, locked: false },
    video2: { hidden: false, muted: false, locked: false },
    text:   { hidden: false, muted: false, locked: false },
    audio:  { hidden: false, muted: false, locked: false }
  };

  let micRec: MediaRecorder | null = null;
  let micStream: MediaStream | null = null;
  let undoStack: string[] = [];
  let redoStack: string[] = [];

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
        <button class="t-btn" id="veAutoSubBtn" title="Générer des sous-titres synchronisés depuis l’audio">🎙️ Sous-titres auto</button>
        <button class="t-btn" id="veEditSubsBtn" title="Éditer tous les sous-titres en tableau">💬 Éditer subs</button>
        <button class="t-btn" id="veCutSilencesBtn" title="Couper automatiquement les silences du clip sélectionné">✂️ Sans silences</button>
        <button class="t-btn" id="veBeatsBtn" title="Détecter les temps forts musicaux sur la règle">🥁 Beats</button>
        <button class="t-btn" id="veMarkerBtn" title="Poser un repère / chapitre au curseur (M)">🔖 Repère</button>
        <button class="t-btn" id="veRecMicBtn" title="Enregistrer une voix-off au micro">🔴 Micro</button>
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
        <div style="margin-left:auto;display:flex;gap:4px;align-items:center">
          <button class="t-btn" id="veOpenProjBtn" title="Ouvrir .toolityy-vid">📂</button>
          <button class="t-btn" id="veSaveProjBtn" title="Enregistrer .toolityy-vid">💼</button>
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
          <button class="t-btn t-btn-primary" id="veExportBtn">💾 Exporter</button>
        </div>
      </div>

      <!-- UPPER WORKSPACE: LEFT PREVIEW LIBRARY + CENTER MONITOR + RIGHT INSPECTOR -->
      <div style="flex:1;min-height:0;display:grid;grid-template-columns:255px minmax(0,1fr) 318px;overflow:hidden">
        <!-- LEFT LIBRARY WITH LIVE PREVIEWS -->
        <aside style="background:var(--t-surface);border-right:1px solid var(--t-border);display:flex;flex-direction:column;min-height:0;overflow:hidden">
          <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:3px;padding:6px;border-bottom:1px solid var(--t-border);background:var(--t-surface-2)">
            <button class="t-btn ve-lib-tab t-btn-primary" data-ltab="luts" style="padding:4px 2px;font-size:0.68rem" title="14 Filtres LUT avec aperçu">🎨 LUTs</button>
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
              Aperçu direct des 14 LUTs, 10 effets VFX, musiques libres de droits &amp; SFX, sous-titres karaoké, floutage visage/plaque, fond vert, masques, courbes de vitesse et export 4K FFmpeg.
            </p>
            <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap">
              <button class="t-btn t-btn-primary" id="veEmptyAddBtn">🎬 Importer des médias</button>
              <button class="t-btn" id="veRecoverBtn" style="display:none">♻️ Récupérer le dernier projet</button>
            </div>
          </div>
          <div id="veExportBanner" style="display:none;position:absolute;bottom:48px;background:rgba(15,23,42,0.95);color:#fff;padding:10px 16px;border-radius:10px;border:1px solid #38bdf8;font-size:0.82rem;gap:10px;align-items:center">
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
                  <option value="denoise">🧹 Filtre Anti-Bruit</option>
                  <option value="phone">📞 Effet Téléphone</option>
                  <option value="echo">🏛️ Écho Cathédrale</option>
                </select>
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
          <span class="t-muted">Glissez le centre = déplacer · Bords = rogner · 👁/🔊/🔒 par piste · Survolez LUT/VFX à gauche = aperçu direct</span>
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
  $<HTMLSelectElement>('#veVfxSel').innerHTML = VFX_CATALOG.map((v) => `<option value="${v.id}">${esc(v.label)}</option>`).join('');

  (async () => {
    try {
      const saved = await rustApi.storeGet<string>(AUTOSAVE_VID_KEY, '');
      if (saved && saved.includes('"toolityy-vid"')) $('#veRecoverBtn').style.display = 'inline-flex';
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

  function addSynthAudioToTimeline(label: string, samples: Float32Array, durSec: number) {
    stopSoundPreview();
    pushUndo();
    clipSeq++;
    const blob = samplesToWavBlob(samples, 44100);
    const url = URL.createObjectURL(blob);
    const aud = document.createElement('audio');
    aud.src = url;
    const c: TimelineClip = {
      id: 'vc_' + clipSeq, track: 'audio', name: label, mediaType: 'audio',
      mediaUrl: url, audioEl: aud, peaks: samplesToPeaks(samples, 80),
      startSec: playheadSec, durationSec: durSec, inOffsetSec: 0,
      volume: 100, speed: 1, speedRamp: 'flat', audioEq: 'normal', opacity: 100,
      brightness: 100, contrast: 100, saturate: 100, fadeInSec: 0.1, fadeOutSec: 0.1,
      scale: 100, xOffset: 0, yOffset: 0
    };
    clips.push(c);
    selectedClipId = c.id;
    renderTimeline(); syncInspector(); showToast(`Ajouté : ${label}`);
  }

  function addCensorBoxClip() {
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
        <div class="t-muted" style="font-size:0.7rem">Musiques libres de droits (▶ écouter / + ajouter) :</div>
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
      pushUndo(); clipSeq++;
      clips.push({ id: 'vc_' + clipSeq, track: 'text', name: '🔔 S’abonner', startSec: playheadSec, durationSec: 3.5, inOffsetSec: 0, mediaType: 'text', text: '🔔 ABONNE-TOI & ACTIVE LA CLOCHE', textColor: '#ffffff', hiColor: '#ef4444', fontSize: 44, subtitleStyle: 'pill', volume: 100, speed: 1, opacity: 100, brightness: 100, contrast: 100, saturate: 100, fadeInSec: 0.2, fadeOutSec: 0.2, scale: 100, xOffset: 0, yOffset: 0 });
      renderTimeline(); renderFrame();
    });
    $('#veTplLower').addEventListener('click', () => {
      pushUndo(); clipSeq++;
      clips.push({ id: 'vc_' + clipSeq, track: 'text', name: '📺 Bandeau', startSec: playheadSec, durationSec: 4, inOffsetSec: 0, mediaType: 'text', text: 'ALEX MARTIN • CRÉATEUR VIDÉO', textColor: '#ffffff', hiColor: '#3b82f6', fontSize: 42, subtitleStyle: 'pill', volume: 100, speed: 1, opacity: 100, brightness: 100, contrast: 100, saturate: 100, fadeInSec: 0.2, fadeOutSec: 0.2, scale: 100, xOffset: -140, yOffset: 20 });
      renderTimeline(); renderFrame();
    });
    $('#veTplCount').addEventListener('click', () => {
      pushUndo();
      ['3', '2', '1', 'GO ! 🚀'].forEach((n, idx) => {
        clipSeq++;
        clips.push({ id: 'vc_' + clipSeq, track: 'text', name: `⏱️ ${n}`, startSec: playheadSec + idx * 0.85, durationSec: 0.8, inOffsetSec: 0, mediaType: 'text', text: n, textColor: '#38bdf8', hiColor: '#facc15', fontSize: 92, subtitleStyle: 'neon', volume: 100, speed: 1, opacity: 100, brightness: 100, contrast: 100, saturate: 100, fadeInSec: 0.05, fadeOutSec: 0.1, scale: 100, xOffset: 0, yOffset: -180 });
      });
      const ding = generateSynthSfxSamples('ding');
      addSynthAudioToTimeline('SFX 🔔 Ding', ding, ding.length / 44100);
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

  function serializeClipsList(): SerializedVideoClip[] {
    return clips.map(({ videoEl: _v, imgEl: _i, audioEl: _a, mediaUrl: _u, peaks: _p, ...rest }) => rest);
  }

  function pushUndo() {
    undoStack.push(JSON.stringify(serializeClipsList()));
    if (undoStack.length > 35) undoStack.shift();
    redoStack = [];
    $<HTMLButtonElement>('#veUndoBtn').disabled = false; $<HTMLButtonElement>('#veRedoBtn').disabled = true;
    scheduleAutosave();
  }

  let autosaveTimer: any = null;
  function scheduleAutosave() {
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(async () => {
      if (!clips.length) return;
      try { await rustApi.storeSet(AUTOSAVE_VID_KEY, serializeVidProject(buildProjectDto())); } catch { /* ignore */ }
    }, 3000);
  }

  function buildProjectDto(): ToolityyVidProject {
    return { format: 'toolityy-vid', version: 1, id: 'vid_' + Date.now(), name: projName, width: projW, height: projH, fps: projFps, savedAt: new Date().toISOString(), playheadSec, clips: serializeClipsList() };
  }

  async function hydrateClipElements(clip: TimelineClip) {
    if (!clip.sourcePath || clip.mediaType === 'text' || clip.mediaType === 'censor') return;
    if (clip.mediaUrl && (clip.videoEl || clip.imgEl || clip.audioEl)) return;
    try {
      if (clip.mediaType === 'image') {
        const f = await rustApi.readFileDirect(clip.sourcePath);
        const bin = Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0));
        const url = URL.createObjectURL(new Blob([bin], { type: extToMime(f.name) }));
        const im = new Image(); im.src = url; await new Promise<void>((res) => { im.onload = () => res(); im.onerror = () => res(); });
        clip.imgEl = im; clip.mediaUrl = url;
      } else {
        const url = await rustApi.mediaStreamUrl(clip.sourcePath);
        clip.mediaUrl = url;
        if (clip.mediaType === 'video') {
          const vid = document.createElement('video'); vid.crossOrigin = 'anonymous'; vid.src = url; vid.preload = 'auto';
          await new Promise<void>((res) => { vid.onloadedmetadata = () => res(); vid.onerror = () => res(); });
          clip.videoEl = vid;
        } else {
          const aud = document.createElement('audio'); aud.crossOrigin = 'anonymous'; aud.src = url;
          await new Promise<void>((res) => { aud.onloadedmetadata = () => res(); aud.onerror = () => res(); });
          clip.audioEl = aud;
        }
        rustApi.videoExtractPeaks(clip.sourcePath, 80).then((p) => { clip.peaks = p; renderTimeline(); }).catch(() => {});
      }
    } catch { /* ignore */ }
  }

  async function restoreSerializedState(jsonStr: string) {
    const arr = JSON.parse(jsonStr) as SerializedVideoClip[];
    const prevMap = new Map(clips.map((c) => [c.id, c]));
    clips = arr.map((s) => {
      const old = prevMap.get(s.id);
      return { ...s, mediaUrl: old?.mediaUrl, videoEl: old?.videoEl, imgEl: old?.imgEl, audioEl: old?.audioEl, peaks: old?.peaks };
    });
    for (const c of clips) if (!c.videoEl && !c.imgEl && !c.audioEl && c.sourcePath) await hydrateClipElements(c);
    if (!clips.some((c) => c.id === selectedClipId)) selectedClipId = null;
    renderTimeline(); syncInspector(); renderFrame();
  }

  async function doUndo() {
    if (!undoStack.length) return;
    redoStack.push(JSON.stringify(serializeClipsList()));
    await restoreSerializedState(undoStack.pop()!);
    $<HTMLButtonElement>('#veUndoBtn').disabled = undoStack.length === 0; $<HTMLButtonElement>('#veRedoBtn').disabled = false;
  }
  async function doRedo() {
    if (!redoStack.length) return;
    undoStack.push(JSON.stringify(serializeClipsList()));
    await restoreSerializedState(redoStack.pop()!);
    $<HTMLButtonElement>('#veUndoBtn').disabled = false; $<HTMLButtonElement>('#veRedoBtn').disabled = redoStack.length === 0;
  }

  function getTotalDuration(): number {
    if (!clips.length) return 10;
    return Math.max(4, ...clips.map((c) => c.startSec + c.durationSec));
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
      dot.title = `Beat ${b.toFixed(2)}s`; ruler.appendChild(dot);
    }
    for (const m of manualMarkers) {
      if (m > total) continue;
      const dot = document.createElement('span');
      dot.style.cssText = `position:absolute;left:${m * pxPerSec}px;bottom:0;width:4px;height:12px;background:#38bdf8`;
      dot.title = `Repère ${m.toFixed(2)}s`; ruler.appendChild(dot);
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

        if (clip.peaks?.length) {
          const bars = clip.peaks.map((p, i) => `<rect x="${(i / clip.peaks!.length) * 100}%" y="${Math.round((1 - p) * 100)}%" width="1%" height="${Math.max(4, Math.round(p * 100))}%" fill="rgba(255,255,255,0.28)"/>`).join('');
          el.innerHTML += `<svg viewBox="0 0 100 100" preserveAspectRatio="none" style="position:absolute;inset:0;width:100%;height:100%;pointer-events:none">${bars}</svg>`;
        }
        if (clip.keyframes?.length) {
          clip.keyframes.forEach((kf) => {
            const pct = Math.max(0, Math.min(98, (kf.timeOffsetSec / Math.max(0.1, clip.durationSec)) * 100));
            el.innerHTML += `<span style="position:absolute;left:${pct}%;bottom:2px;font-size:9px;color:#facc15;pointer-events:none">◆</span>`;
          });
        }
        const labelSpan = document.createElement('span');
        labelSpan.style.cssText = 'position:relative;z-index:2;padding:0 10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none';
        labelSpan.textContent = (clip.transitionIn && clip.transitionIn !== 'none' ? '✨ ' : '') + clip.name;
        el.appendChild(labelSpan);

        const leftHandle = document.createElement('div'); leftHandle.style.cssText = 'position:absolute;left:0;top:0;bottom:0;width:7px;cursor:ew-resize;background:rgba(255,255,255,0.22);z-index:3';
        const rightHandle = document.createElement('div'); rightHandle.style.cssText = 'position:absolute;right:0;top:0;bottom:0;width:7px;cursor:ew-resize;background:rgba(255,255,255,0.22);z-index:3';
        el.appendChild(leftHandle); el.appendChild(rightHandle);

        let dragMode: 'move' | 'trimL' | 'trimR' | null = null;
        el.addEventListener('mousedown', (ev) => {
          ev.stopPropagation(); selectedClipId = clip.id; syncInspector(); renderTimeline();
          if (trackState[tk].locked) return showToast('🔒 Cette piste est verrouillée.');
          if (ev.target === leftHandle) dragMode = 'trimL'; else if (ev.target === rightHandle) dragMode = 'trimR'; else dragMode = 'move';
          pushUndo();
          const startX = ev.clientX, origStart = clip.startSec, origDur = clip.durationSec, origIn = clip.inOffsetSec;
          const onMove = (mEv: MouseEvent) => {
            const dx = (mEv.clientX - startX) / pxPerSec;
            if (dragMode === 'move') clip.startSec = Math.max(0, snapTime(Math.round((origStart + dx) * 20) / 20, clip.id));
            else if (dragMode === 'trimR') {
              const rawEnd = snapTime(Math.max(origStart + 0.2, Math.round((origStart + origDur + dx) * 20) / 20), clip.id);
              clip.durationSec = Math.max(0.2, rawEnd - clip.startSec);
            } else if (dragMode === 'trimL') {
              const clampedDx = Math.min(origDur - 0.2, Math.max(-origStart, dx));
              clip.startSec = Math.round((origStart + clampedDx) * 20) / 20;
              clip.durationSec = Math.round((origDur - clampedDx) * 20) / 20;
              clip.inOffsetSec = Math.max(0, origIn + clampedDx * clip.speed);
            }
            renderTimeline(); syncInspector(); renderFrame();
          };
          const onUp = () => { dragMode = null; window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
          window.addEventListener('mousemove', onMove); window.addEventListener('mouseup', onUp);
        });
        lane.appendChild(el);
      });
    });
    updateTimecodeUi();
  }

  function syncInspector() {
    const c = clips.find((x) => x.id === selectedClipId) || null;
    if (!c) { $('#veNoClip').style.display = 'block'; $('#veInspector').style.display = 'none'; return; }
    $('#veNoClip').style.display = 'none'; $('#veInspector').style.display = 'flex';
    $('#veClipTitle').textContent = c.name;
    $('#veProxyBtn').style.display = c.mediaType === 'video' ? 'inline-flex' : 'none';
    $<HTMLInputElement>('#veClipStart').value = String(c.startSec); $<HTMLInputElement>('#veClipDur').value = String(c.durationSec);
    $<HTMLSelectElement>('#veTransIn').value = c.transitionIn || 'none'; $<HTMLInputElement>('#veTransDur').value = String(c.transitionDurSec ?? 0.5);
    $<HTMLSelectElement>('#veMaskSel').value = c.maskKind || 'none';
    $<HTMLSelectElement>('#veBlendSel').value = (c.blendMode as string) || 'source-over';
    $<HTMLSelectElement>('#veVfxSel').value = c.vfxKind || 'none';
    $<HTMLInputElement>('#veAutoBlurBg').checked = Boolean(c.autoBlurBg);
    $<HTMLSelectElement>('#veLutSel').value = c.lutPreset || 'none';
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
    $<HTMLInputElement>('#veClipSpd').value = String(c.speed); $('#veClipSpdVal').textContent = `${c.speed}x`;
    $<HTMLSelectElement>('#veSpeedRampSel').value = c.speedRamp || 'flat';
    $<HTMLSelectElement>('#veAudioEqSel').value = c.audioEq || 'normal';
    $<HTMLInputElement>('#veClipFadeIn').value = String(c.fadeInSec); $<HTMLInputElement>('#veClipFadeOut').value = String(c.fadeOutSec);
    $('#veKfList').textContent = c.keyframes?.length ? `${c.keyframes.length} image(s) clé : ${c.keyframes.map((k) => `${k.timeOffsetSec.toFixed(1)}s`).join(', ')}` : 'Aucune image clé';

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
      $<HTMLInputElement>('#veClipFsz').value = String(c.fontSize || 54);
      $('#veClipFszVal').textContent = String(c.fontSize || 54);
    } else tp.style.display = 'none';
  }

  function drawStyledSubtitle(c: TimelineClip, localT: number, yPos: number) {
    const txt = c.text || ''; if (!txt) return;
    const sz = Math.round((c.fontSize || 54) * (projH / 720)), style = (c.subtitleStyle || 'karaoke') as SubtitleStyleKind;
    ctx.font = `900 ${sz}px "Segoe UI", system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const cx = projW / 2 + c.xOffset, cy = yPos + c.yOffset;
    if (style === 'karaoke') {
      const words = txt.split(/\s+/).filter(Boolean);
      const activeIdx = Math.min(words.length - 1, Math.floor((localT / Math.max(0.2, c.durationSec)) * words.length));
      const fullW = ctx.measureText(txt).width; let curX = cx - fullW / 2; ctx.textAlign = 'left';
      for (let i = 0; i < words.length; i++) {
        const wStr = words[i] + (i < words.length - 1 ? ' ' : ''), ww = ctx.measureText(wStr).width;
        if (i === activeIdx) { ctx.fillStyle = c.hiColor || '#facc15'; ctx.fillRect(curX - 4, cy - sz * 0.62, ww + 6, sz * 1.24); ctx.fillStyle = '#0f172a'; }
        else { ctx.strokeStyle = '#000000'; ctx.lineWidth = Math.max(4, sz / 7); ctx.lineJoin = 'round'; ctx.strokeText(wStr, curX, cy); ctx.fillStyle = c.textColor || '#ffffff'; }
        ctx.fillText(wStr, curX, cy); curX += ww;
      }
    } else if (style === 'pill') {
      const w = ctx.measureText(txt).width + sz * 0.9, h = sz * 1.5;
      ctx.fillStyle = c.hiColor && c.hiColor !== '#facc15' ? c.hiColor : 'rgba(15,23,42,0.86)';
      ctx.beginPath(); ctx.roundRect(cx - w / 2, cy - h / 2, w, h, h / 2); ctx.fill();
      ctx.fillStyle = c.textColor || '#ffffff'; ctx.fillText(txt, cx, cy);
    } else if (style === 'neon') {
      ctx.shadowColor = c.textColor || '#38bdf8'; ctx.shadowBlur = Math.round(sz * 0.45); ctx.fillStyle = '#ffffff'; ctx.fillText(txt, cx, cy);
    } else if (style === 'outline') {
      ctx.strokeStyle = '#000000'; ctx.lineWidth = Math.max(6, sz / 5); ctx.lineJoin = 'round'; ctx.strokeText(txt, cx, cy);
      ctx.fillStyle = c.textColor || '#facc15'; ctx.fillText(txt, cx, cy);
    } else {
      ctx.shadowColor = 'rgba(0,0,0,0.85)'; ctx.shadowBlur = 10; ctx.fillStyle = c.textColor || '#ffffff'; ctx.fillText(txt, cx, cy);
    }
  }

  function drawCensorBox(c: TimelineClip, kf: { x: number; y: number }) {
    const bw = Math.max(24, Math.round(((c.censorW ?? 26) / 100) * projW));
    const bh = Math.max(24, Math.round(((c.censorH ?? 26) / 100) * projH));
    const x0 = Math.max(0, Math.min(projW - bw, Math.round(projW / 2 + kf.x - bw / 2)));
    const y0 = Math.max(0, Math.min(projH - bh, Math.round(projH / 2 + kf.y - bh / 2)));
    ctx.save();
    if (c.censorMode === 'black') {
      ctx.fillStyle = '#000000'; ctx.fillRect(x0, y0, bw, bh);
    } else if (c.censorMode === 'blur') {
      censorCanvas.width = bw; censorCanvas.height = bh;
      censorCtx.clearRect(0, 0, bw, bh);
      censorCtx.filter = `blur(${Math.max(4, c.censorStrength ?? 16)}px)`;
      censorCtx.drawImage(canvas, x0, y0, bw, bh, 0, 0, bw, bh);
      ctx.drawImage(censorCanvas, x0, y0, bw, bh);
    } else {
      const px = Math.max(4, Math.round((c.censorStrength ?? 16) * 1.1));
      const sw = Math.max(2, Math.round(bw / px)), sh = Math.max(2, Math.round(bh / px));
      censorCanvas.width = sw; censorCanvas.height = sh;
      censorCtx.imageSmoothingEnabled = false;
      censorCtx.drawImage(canvas, x0, y0, bw, bh, 0, 0, sw, sh);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(censorCanvas, 0, 0, sw, sh, x0, y0, bw, bh);
      ctx.imageSmoothingEnabled = true;
    }
    if (c.id === selectedClipId && !isExporting) {
      ctx.strokeStyle = '#ec4899'; ctx.lineWidth = 2; ctx.setLineDash([6, 4]); ctx.strokeRect(x0, y0, bw, bh);
    }
    ctx.restore();
  }

  function renderFrame() {
    canvas.width = projW; canvas.height = projH;
    ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, projW, projH);

    const active = clips.filter((c) => playheadSec >= c.startSec && playheadSec <= c.startSec + c.durationSec);
    for (const tk of ['video1', 'video2', 'text'] as TrackKind[]) {
      if (trackState[tk].hidden) continue;
      for (const c of active.filter((x) => x.track === tk)) {
        const localT = playheadSec - c.startSec;
        const kf = evaluateKeyframes(c.keyframes, localT, { x: c.xOffset, y: c.yOffset, scale: c.scale, rotation: c.rotationDeg || 0, opacity: c.opacity });
        const tr = computeTransitionState(c.transitionIn, localT, c.transitionDurSec ?? 0.5, projW);
        const effVfxKind = hoverVfxKind || c.vfxKind;
        const vfx = computeVfxFrame(effVfxKind, playheadSec);
        let alpha = (kf.opacity / 100) * tr.alphaMul;
        if (c.fadeInSec > 0 && localT < c.fadeInSec) alpha *= localT / c.fadeInSec;
        if (c.fadeOutSec > 0 && c.durationSec - localT < c.fadeOutSec) alpha *= Math.max(0, (c.durationSec - localT) / c.fadeOutSec);

        const lut = hoverLutCss !== null ? hoverLutCss : (VIDEO_LUTS.find((l) => l.id === c.lutPreset)?.filterCss || '');
        const tempSep = (c.temperature || 0) > 0 ? Math.min(40, (c.temperature || 0) * 0.8) : 0;
        const tempHue = (c.temperature || 0) * 0.4 + (c.hueDeg || 0);

        if (c.mediaType === 'censor') {
          drawCensorBox(c, kf);
        } else if ((c.mediaType === 'video' && c.videoEl && c.videoEl.readyState >= 2) || (c.mediaType === 'image' && c.imgEl)) {
          const srcEl = c.mediaType === 'video' ? c.videoEl! : c.imgEl!;
          const sw = c.mediaType === 'video' ? (c.videoEl!.videoWidth || projW) : (c.imgEl!.naturalWidth || projW);
          const sh = c.mediaType === 'video' ? (c.videoEl!.videoHeight || projH) : (c.imgEl!.naturalHeight || projH);

          if (c.autoBlurBg) {
            const bgScale = Math.max(projW / sw, projH / sh) * 1.08;
            ctx.save(); ctx.filter = 'blur(26px) brightness(72%)';
            ctx.drawImage(srcEl, (projW - sw * bgScale) / 2, (projH - sh * bgScale) / 2, sw * bgScale, sh * bgScale);
            ctx.restore();
          }

          const baseScale = Math.min(projW / sw, projH / sh) * ((kf.scale * tr.scaleMul * vfx.scaleMul) / 100);
          const dw = sw * baseScale, dh = sh * baseScale;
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
            const cw = Math.min(640, sw), ch = Math.min(360, sh);
            chromaCanvas.width = cw; chromaCanvas.height = ch; chromaCtx.drawImage(srcEl, 0, 0, cw, ch);
            const img = chromaCtx.getImageData(0, 0, cw, ch);
            applyChromaKeyBuffer(img.data, c.chromaKey.color, c.chromaKey.tolerance);
            chromaCtx.putImageData(img, 0, 0); ctx.drawImage(chromaCanvas, -dw / 2, -dh / 2, dw, dh);
          } else {
            ctx.drawImage(srcEl, -dw / 2, -dh / 2, dw, dh);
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
          drawStyledSubtitle(c, localT, projH * 0.84);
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

    if (!isExporting && (centerGuides.x || centerGuides.y)) {
      ctx.save(); ctx.strokeStyle = '#38bdf8'; ctx.lineWidth = 2; ctx.setLineDash([8, 6]);
      if (centerGuides.x) { ctx.beginPath(); ctx.moveTo(projW / 2, 0); ctx.lineTo(projW / 2, projH); ctx.stroke(); }
      if (centerGuides.y) { ctx.beginPath(); ctx.moveTo(0, projH / 2); ctx.lineTo(projW, projH / 2); ctx.stroke(); }
      ctx.restore();
    }
  }

  function syncMediaPlayback() {
    for (const c of clips) {
      const inside = playheadSec >= c.startSec && playheadSec <= c.startSec + c.durationSec;
      const localT = Math.max(0, playheadSec - c.startSec);
      const targetTime = c.inOffsetSec + evaluateSpeedRamp(c.speed, c.speedRamp, localT, c.durationSec);
      const el = c.videoEl || c.audioEl; if (!el) continue;
      el.volume = trackState[c.track].muted ? 0 : Math.max(0, Math.min(1, c.volume / 100));
      el.playbackRate = Math.max(0.25, Math.min(4, c.speed));
      if (isPlaying && inside) {
        if (Math.abs(el.currentTime - targetTime) > 0.28) el.currentTime = targetTime;
        if (el.paused) el.play().catch(() => {});
      } else {
        if (!el.paused) el.pause();
        if (inside && Math.abs(el.currentTime - targetTime) > 0.08) el.currentTime = targetTime;
      }
    }
  }

  function loop(now: number) {
    if (!isPlaying) return;
    if (!lastTickMs) lastTickMs = now;
    playheadSec += (now - lastTickMs) / 1000; lastTickMs = now;
    if (playheadSec >= getTotalDuration()) { stopPlayback(false); return; }
    syncMediaPlayback(); renderFrame(); updateTimecodeUi();
    rafId = requestAnimationFrame(loop);
  }
  function startPlayback() { if (!clips.length) return; stopSoundPreview(); isPlaying = true; lastTickMs = 0; $('#vePlayBtn').textContent = '⏸ Pause'; syncMediaPlayback(); rafId = requestAnimationFrame(loop); }
  function stopPlayback(resetTime = false) { isPlaying = false; cancelAnimationFrame(rafId); $('#vePlayBtn').textContent = '▶️ Lecture'; if (resetTime) playheadSec = 0; syncMediaPlayback(); renderFrame(); updateTimecodeUi(); }

  // Direct Canvas Dragging for Text, V2 Overlays & Censor Boxes with center snap guides!
  canvas.addEventListener('mousedown', (ev) => {
    const c = clips.find((x) => x.id === selectedClipId && (x.mediaType === 'text' || x.mediaType === 'censor' || x.track === 'video2'));
    if (!c || trackState[c.track].locked) return;
    pushUndo();
    const r = canvas.getBoundingClientRect();
    const sx = projW / Math.max(1, r.width), sy = projH / Math.max(1, r.height);
    const startX = ev.clientX, startY = ev.clientY, origX = c.xOffset, origY = c.yOffset;
    const onMove = (me: MouseEvent) => {
      let nx = Math.round(origX + (me.clientX - startX) * sx);
      let ny = Math.round(origY + (me.clientY - startY) * sy);
      centerGuides.x = Math.abs(nx) < 16;
      centerGuides.y = Math.abs(ny) < 16;
      if (centerGuides.x) nx = 0;
      if (centerGuides.y) ny = 0;
      c.xOffset = nx; c.yOffset = ny;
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
    const f = await rustApi.readFileDirect(path), mime = extToMime(f.name);
    pushUndo();
    const endV1 = clips.filter((c) => c.track === 'video1').reduce((m, c) => Math.max(m, c.startSec + c.durationSec), 0);
    const endA1 = clips.filter((c) => c.track === 'audio').reduce((m, c) => Math.max(m, c.startSec + c.durationSec), 0);
    clipSeq++;
    const mediaType: 'video' | 'image' | 'audio' = mime.startsWith('image/') ? 'image' : mime.startsWith('audio/') ? 'audio' : 'video';
    const track: TrackKind = mediaType === 'image' ? (clips.some((c) => c.track === 'video1') ? 'video2' : 'video1') : mediaType === 'audio' ? 'audio' : 'video1';
    const clip: TimelineClip = {
      id: 'vc_' + clipSeq, track, name: `${mediaType === 'image' ? '🖼️' : mediaType === 'audio' ? '🎵' : '🎬'} ${f.name}`,
      sourcePath: path, mediaType, startSec: mediaType === 'audio' ? endA1 : endV1, durationSec: 6, inOffsetSec: 0,
      volume: 100, speed: 1, speedRamp: 'flat', audioEq: 'normal', opacity: 100, brightness: 100, contrast: 100, saturate: 100,
      temperature: 0, hueDeg: 0, blurPx: 0, vignette: 0, fadeInSec: 0, fadeOutSec: 0,
      scale: 100, xOffset: 0, yOffset: 0, rotationDeg: 0, lutPreset: 'none', blendMode: 'source-over',
      transitionIn: 'none', transitionDurSec: 0.5, maskKind: 'none', vfxKind: 'none',
      chromaKey: { enabled: false, color: '#00ff00', tolerance: 42 }, keyframes: []
    };
    await hydrateClipElements(clip);
    if (clip.videoEl && Number.isFinite(clip.videoEl.duration) && clip.videoEl.duration > 0) clip.durationSec = Math.round(clip.videoEl.duration * 10) / 10;
    else if (clip.audioEl && Number.isFinite(clip.audioEl.duration) && clip.audioEl.duration > 0) clip.durationSec = Math.round(clip.audioEl.duration * 10) / 10;
    clips.push(clip); selectedClipId = clip.id;
    renderTimeline(); syncInspector(); renderFrame(); showToast(`Ajouté : ${f.name}`);
  }

  async function openProjectPath(path: string) {
    const raw = await rustApi.readTextFile(path), proj = parseVidProject(raw);
    projName = proj.name; projW = proj.width; projH = proj.height; projFps = proj.fps; playheadSec = proj.playheadSec;
    clips = proj.clips.map((c) => ({ ...c })); clipSeq = clips.length + 1;
    for (const c of clips) await hydrateClipElements(c);
    selectedClipId = clips[0]?.id || null; renderTimeline(); syncInspector(); renderFrame(); showToast(`Projet « ${proj.name} » chargé !`);
  }

  const pickMediaAndAdd = async () => { const picked = await rustApi.pickFile([{ name: 'Vidéos & Images', extensions: ['mp4', 'webm', 'mov', 'mkv', 'avi', 'png', 'jpg', 'jpeg', 'webp'] }], true); for (const p of picked) await addMediaPath(p); };
  $('#veAddVideoBtn').addEventListener('click', pickMediaAndAdd); $('#veEmptyAddBtn').addEventListener('click', pickMediaAndAdd);
  $('#veAddAudioBtn').addEventListener('click', async () => { const picked = await rustApi.pickFile([{ name: 'Audio', extensions: ['mp3', 'wav', 'ogg', 'm4a', 'flac'] }], true); for (const p of picked) await addMediaPath(p); });
  $('#veAddTextBtn').addEventListener('click', () => {
    const txt = prompt('Texte du titre / sous-titre :', 'MON TITRE'); if (!txt || !txt.trim()) return;
    pushUndo(); clipSeq++;
    const clip: TimelineClip = { id: 'vc_' + clipSeq, track: 'text', name: `𝐓 ${txt.slice(0, 14)}`, startSec: playheadSec, durationSec: 4, inOffsetSec: 0, mediaType: 'text', text: txt.trim(), textColor: '#ffffff', hiColor: '#facc15', fontSize: 54, subtitleStyle: 'karaoke', volume: 100, speed: 1, opacity: 100, brightness: 100, contrast: 100, saturate: 100, fadeInSec: 0.2, fadeOutSec: 0.2, scale: 100, xOffset: 0, yOffset: 0 };
    clips.push(clip); selectedClipId = clip.id; renderTimeline(); syncInspector(); renderFrame();
  });

  $('#veAutoSubBtn').addEventListener('click', async () => {
    const target = clips.find((c) => c.id === selectedClipId && c.sourcePath) || clips.find((c) => c.sourcePath && (c.mediaType === 'video' || c.mediaType === 'audio'));
    if (!target || !target.sourcePath) return showToast('Ajoutez d’abord une vidéo ou un audio.');
    showToast('Détection des phrases parlées en cours…');
    try {
      const segs = await rustApi.videoDetectSpeech(target.sourcePath);
      if (!segs.length) return showToast('Aucun segment parlé détecté.');
      pushUndo();
      for (let i = 0; i < segs.length; i++) {
        clipSeq++;
        clips.push({
          id: 'vc_' + clipSeq, track: 'text', name: `💬 Sub #${i + 1}`,
          startSec: target.startSec + segs[i].start_sec, durationSec: Math.max(0.4, segs[i].end_sec - segs[i].start_sec), inOffsetSec: 0,
          mediaType: 'text', text: `Phrase ${i + 1}`, textColor: '#ffffff', hiColor: '#facc15', fontSize: 48, subtitleStyle: 'karaoke',
          volume: 100, speed: 1, opacity: 100, brightness: 100, contrast: 100, saturate: 100, fadeInSec: 0.1, fadeOutSec: 0.1, scale: 100, xOffset: 0, yOffset: 0
        });
      }
      renderTimeline(); renderFrame(); showToast(`${segs.length} sous-titres synchronisés créés !`);
    } catch (e: any) { showToast('Erreur : ' + (e?.message || e)); }
  });

  $('#veEditSubsBtn').addEventListener('click', () => {
    const subs = clips.filter((c) => c.mediaType === 'text').sort((a, b) => a.startSec - b.startSec);
    if (!subs.length) return showToast('Aucun sous-titre ou titre sur la timeline.');
    const list = $('#veSubList'); list.innerHTML = '';
    subs.forEach((s) => {
      const row = document.createElement('div');
      row.style.cssText = 'display:grid;grid-template-columns:86px 1fr;gap:6px;align-items:center';
      row.innerHTML = `<span class="t-mono" style="font-size:0.72rem">${fmtTimecode(s.startSec)}</span><input type="text" class="t-input" value="${esc(s.text || '')}" />`;
      row.querySelector('input')!.addEventListener('input', (ev) => {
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
    showToast('Suppression automatique des silences…');
    try {
      const segs = await rustApi.videoDetectSpeech(target.sourcePath);
      if (segs.length <= 1) return showToast('Aucun silence significatif détecté.');
      pushUndo();
      let cursor = target.startSec;
      const newClips: TimelineClip[] = [];
      segs.forEach((s, i) => {
        const dur = Math.max(0.25, s.end_sec - s.start_sec);
        clipSeq++;
        newClips.push({ ...target, id: 'vc_' + clipSeq, name: `${target.name} #${i + 1}`, startSec: Math.round(cursor * 100) / 100, durationSec: Math.round(dur * 100) / 100, inOffsetSec: target.inOffsetSec + s.start_sec * target.speed });
        cursor += dur;
      });
      clips = clips.filter((x) => x.id !== target.id).concat(newClips);
      selectedClipId = newClips[0]?.id || null;
      renderTimeline(); syncInspector(); renderFrame();
      showToast(`${segs.length} séquences dynamiques conservées sans silences !`);
    } catch (e: any) { showToast('Erreur : ' + (e?.message || e)); }
  });

  $('#veBeatsBtn').addEventListener('click', async () => {
    const target = clips.find((c) => c.id === selectedClipId && (c.peaks?.length || c.sourcePath)) || clips.find((c) => c.peaks?.length || c.sourcePath);
    if (!target) return showToast('Sélectionnez un clip audio ou vidéo.');
    const peaks = target.peaks?.length ? target.peaks : (target.sourcePath ? await rustApi.videoExtractPeaks(target.sourcePath, 180).catch(() => []) : []);
    if (!peaks.length) return showToast('Aucune piste audio analysable.');
    beatMarkers = detectBeatsFromPeaks(peaks, target.durationSec).map((t) => target.startSec + t);
    renderTimeline();
    showToast(`${beatMarkers.length} repères de rythme (jaunes) ajoutés !`);
  });

  $('#veMarkerBtn').addEventListener('click', () => {
    const t = Math.round(playheadSec * 100) / 100;
    if (!manualMarkers.includes(t)) manualMarkers.push(t);
    renderTimeline(); showToast(`🔖 Repère posé à ${fmtTimecode(t)}`);
  });

  $('#veRecMicBtn').addEventListener('click', async () => {
    if (micRec && micRec.state === 'recording') { micRec.stop(); $('#veRecMicBtn').textContent = '🔴 Micro'; return; }
    try {
      micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chunks: BlobPart[] = []; micRec = new MediaRecorder(micStream); const startAt = playheadSec, t0 = Date.now();
      micRec.ondataavailable = (ev) => { if (ev.data.size > 0) chunks.push(ev.data); };
      micRec.onstop = () => {
        micStream?.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunks, { type: 'audio/webm' }), url = URL.createObjectURL(blob), aud = document.createElement('audio'); aud.src = url;
        pushUndo(); clipSeq++;
        const dur = Math.max(0.5, Math.round(((Date.now() - t0) / 1000) * 10) / 10);
        const c: TimelineClip = { id: 'vc_' + clipSeq, track: 'audio', name: '🎙️ Voix-off', startSec: startAt, durationSec: dur, inOffsetSec: 0, mediaType: 'audio', mediaUrl: url, audioEl: aud, volume: 100, speed: 1, audioEq: 'podcast', opacity: 100, brightness: 100, contrast: 100, saturate: 100, fadeInSec: 0.1, fadeOutSec: 0.1, scale: 100, xOffset: 0, yOffset: 0 };
        clips.push(c); selectedClipId = c.id; renderTimeline(); syncInspector(); showToast('Voix-off ajoutée !');
      };
      micRec.start(); $('#veRecMicBtn').textContent = '⏹ Stop'; if (!isPlaying) startPlayback();
    } catch { showToast('Micro indisponible ou refusé.'); }
  });

  root.querySelectorAll<HTMLButtonElement>('.ve-thide').forEach((b) => b.addEventListener('click', () => {
    const tk = b.dataset.thide as TrackKind; trackState[tk].hidden = !trackState[tk].hidden;
    b.textContent = trackState[tk].hidden ? '🚫' : '👁'; renderTimeline(); renderFrame();
  }));
  root.querySelectorAll<HTMLButtonElement>('.ve-tmute').forEach((b) => b.addEventListener('click', () => {
    const tk = b.dataset.tmute as TrackKind; trackState[tk].muted = !trackState[tk].muted;
    b.textContent = trackState[tk].muted ? '🔇' : '🔊'; syncMediaPlayback();
  }));
  root.querySelectorAll<HTMLButtonElement>('.ve-tlock').forEach((b) => b.addEventListener('click', () => {
    const tk = b.dataset.tlock as TrackKind; trackState[tk].locked = !trackState[tk].locked;
    b.textContent = trackState[tk].locked ? '🔒' : '🔓';
  }));

  $('#veUndoBtn').addEventListener('click', doUndo); $('#veRedoBtn').addEventListener('click', doRedo);
  $('#vePlayBtn').addEventListener('click', () => { if (isPlaying) stopPlayback(false); else startPlayback(); });
  $('#veStopBtn').addEventListener('click', () => stopPlayback(true));
  $('#veSnapBtn').addEventListener('click', () => { snapEnabled = !snapEnabled; $('#veSnapBtn').style.borderColor = snapEnabled ? 'var(--t-accent)' : 'var(--t-border)'; });

  $('#veSplitBtn').addEventListener('click', () => {
    const c = clips.find((x) => x.id === selectedClipId);
    if (!c || playheadSec <= c.startSec + 0.1 || playheadSec >= c.startSec + c.durationSec - 0.1) return showToast('Placez le curseur rouge sur le clip.');
    pushUndo(); const splitAt = playheadSec - c.startSec, origDur = c.durationSec; c.durationSec = Math.round(splitAt * 10) / 10; clipSeq++;
    clips.push({ ...c, id: 'vc_' + clipSeq, name: c.name + ' (2)', startSec: playheadSec, durationSec: Math.round((origDur - splitAt) * 10) / 10, inOffsetSec: c.inOffsetSec + splitAt * c.speed });
    renderTimeline(); syncInspector();
  });
  $('#veDupBtn').addEventListener('click', () => {
    const c = clips.find((x) => x.id === selectedClipId); if (!c) return;
    pushUndo(); clipSeq++;
    const copy: TimelineClip = { ...c, id: 'vc_' + clipSeq, name: c.name + ' (copie)', startSec: c.startSec + c.durationSec };
    clips.push(copy); selectedClipId = copy.id; renderTimeline(); syncInspector();
  });
  $('#veDetachAudioBtn').addEventListener('click', () => {
    const c = clips.find((x) => x.id === selectedClipId && x.mediaType === 'video'); if (!c) return showToast('Sélectionnez un clip vidéo.');
    pushUndo(); clipSeq++; const aud = document.createElement('audio'); aud.src = c.mediaUrl || '';
    const audioClip: TimelineClip = { id: 'vc_' + clipSeq, track: 'audio', name: `🔊 ${c.name}`, sourcePath: c.sourcePath, mediaType: 'audio', mediaUrl: c.mediaUrl, audioEl: aud, startSec: c.startSec, durationSec: c.durationSec, inOffsetSec: c.inOffsetSec, peaks: c.peaks, volume: c.volume, speed: c.speed, opacity: 100, brightness: 100, contrast: 100, saturate: 100, fadeInSec: 0, fadeOutSec: 0, scale: 100, xOffset: 0, yOffset: 0 };
    c.volume = 0; clips.push(audioClip); selectedClipId = audioClip.id; renderTimeline(); syncInspector();
  });
  $('#veFreezeBtn').addEventListener('click', () => {
    renderFrame(); const dataUrl = canvas.toDataURL('image/png'), im = new Image(); im.src = dataUrl;
    pushUndo(); clipSeq++;
    const c: TimelineClip = { id: 'vc_' + clipSeq, track: 'video2', name: '❄️ Arrêt image', mediaType: 'image', mediaUrl: dataUrl, imgEl: im, startSec: playheadSec, durationSec: 3, inOffsetSec: 0, volume: 100, speed: 1, opacity: 100, brightness: 100, contrast: 100, saturate: 100, fadeInSec: 0, fadeOutSec: 0, scale: 100, xOffset: 0, yOffset: 0 };
    clips.push(c); selectedClipId = c.id; renderTimeline(); syncInspector();
  });
  $('#veSnapFrameBtn').addEventListener('click', async () => {
    renderFrame();
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/png'));
    if (blob) await downloadBlob(blob, `${projName}-miniature.png`);
  });
  function releaseClipMedia(clip: TimelineClip) {
    for (const el of [clip.videoEl, clip.audioEl]) {
      if (!el) continue;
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

  $('#veDelClipBtn').addEventListener('click', () => {
    if (!selectedClipId) return;
    pushUndo();
    const removed = clips.find((c) => c.id === selectedClipId);
    clips = clips.filter((c) => c.id !== selectedClipId);
    if (removed) releaseClipMedia(removed);
    selectedClipId = null;
    renderTimeline(); syncInspector(); renderFrame();
  });

  $('#veProxyBtn').addEventListener('click', async () => {
    const c = clips.find((x) => x.id === selectedClipId && x.sourcePath); if (!c || !c.sourcePath) return;
    showToast('Création du proxy 720p fluide…');
    try { const proxyPath = await rustApi.videoGenerateProxy(c.sourcePath), url = await rustApi.mediaStreamUrl(proxyPath); if (c.videoEl) { c.videoEl.src = url; c.mediaUrl = url; } showToast('Proxy 720p activé !'); }
    catch (e: any) { showToast('Proxy : ' + (e?.message || e)); }
  });

  $('#veSaveProjBtn').addEventListener('click', async () => { await downloadBlob(new Blob([serializeVidProject(buildProjectDto())], { type: 'application/json' }), `${projName}.toolityy-vid`); });
  $('#veOpenProjBtn').addEventListener('click', async () => { const picked = await rustApi.pickFile([{ name: 'Projet Vidéo Toolityy', extensions: ['toolityy-vid'] }]); if (picked[0]) await openProjectPath(picked[0]); });
  $('#veRecoverBtn').addEventListener('click', async () => {
    const raw = await rustApi.storeGet<string>(AUTOSAVE_VID_KEY, '');
    if (raw) { const p = parseVidProject(raw); projW = p.width; projH = p.height; projFps = p.fps; playheadSec = p.playheadSec; clips = p.clips.map((c) => ({ ...c })); clipSeq = clips.length + 1; for (const c of clips) await hydrateClipElements(c); renderTimeline(); syncInspector(); renderFrame(); showToast('Dernier projet restauré !'); }
  });

  $('#veImpSrtBtn').addEventListener('click', async () => {
    const picked = await rustApi.pickFile([{ name: 'Sous-titres', extensions: ['srt', 'vtt'] }]); if (!picked[0]) return;
    const cues = parseSrtContent(await rustApi.readTextFile(picked[0])); if (!cues.length) return showToast('Aucun sous-titre valide.');
    pushUndo();
    cues.forEach((q, i) => { clipSeq++; clips.push({ id: 'vc_' + clipSeq, track: 'text', name: `💬 ${q.text.slice(0, 14) || i + 1}`, startSec: q.startSec, durationSec: Math.max(0.3, q.endSec - q.startSec), inOffsetSec: 0, mediaType: 'text', text: q.text, textColor: '#ffffff', hiColor: '#facc15', fontSize: 50, subtitleStyle: 'karaoke', volume: 100, speed: 1, opacity: 100, brightness: 100, contrast: 100, saturate: 100, fadeInSec: 0, fadeOutSec: 0, scale: 100, xOffset: 0, yOffset: 0 }); });
    renderTimeline(); renderFrame(); showToast(`${cues.length} sous-titres importés !`);
  });
  $('#veExpSrtBtn').addEventListener('click', async () => {
    const textClips = clips.filter((c) => c.track === 'text' && c.text).sort((a, b) => a.startSec - b.startSec);
    if (!textClips.length) return showToast('Aucun sous-titre à exporter.');
    await downloadBlob(new Blob([exportSrtContent(textClips.map((c) => ({ startSec: c.startSec, endSec: c.startSec + c.durationSec, text: c.text! })))], { type: 'text/plain;charset=utf-8' }), 'sous-titres.srt');
  });

  $('#veResSel').addEventListener('change', (e) => { const [w, h] = (e.target as HTMLSelectElement).value.split('x').map(Number); projW = w; projH = h; renderFrame(); });
  $('#veFpsSel').addEventListener('change', (e) => { projFps = Number((e.target as HTMLSelectElement).value) || 30; });
  $('#veZoom').addEventListener('input', (e) => { pxPerSec = Number((e.target as HTMLInputElement).value); renderTimeline(); });
  $('#veRuler').addEventListener('mousedown', (e) => { const rect = $('#veRuler').getBoundingClientRect(); playheadSec = Math.round((Math.max(0, e.clientX - rect.left) / pxPerSec) * 20) / 20; syncMediaPlayback(); renderFrame(); updateTimecodeUi(); });

  const updSel = (fn: (c: TimelineClip) => void) => { const c = clips.find((x) => x.id === selectedClipId); if (!c) return; fn(c); renderTimeline(); renderFrame(); };
  $('#veClipStart').addEventListener('change', (e) => updSel((c) => { c.startSec = Math.max(0, Number((e.target as HTMLInputElement).value) || 0); }));
  $('#veClipDur').addEventListener('change', (e) => updSel((c) => { c.durationSec = Math.max(0.2, Number((e.target as HTMLInputElement).value) || 1); }));
  $('#veCensorMode').addEventListener('change', (e) => updSel((c) => { c.censorMode = (e.target as HTMLSelectElement).value as CensorModeKind; }));
  $('#veCensorStr').addEventListener('input', (e) => updSel((c) => { c.censorStrength = Number((e.target as HTMLInputElement).value); }));
  $('#veCensorW').addEventListener('input', (e) => updSel((c) => { c.censorW = Number((e.target as HTMLInputElement).value); }));
  $('#veCensorH').addEventListener('input', (e) => updSel((c) => { c.censorH = Number((e.target as HTMLInputElement).value); }));
  $('#veClipText').addEventListener('input', (e) => updSel((c) => { c.text = (e.target as HTMLInputElement).value; c.name = `𝐓 ${c.text.slice(0, 14)}`; }));
  $('#veSubStyle').addEventListener('change', (e) => updSel((c) => { c.subtitleStyle = (e.target as HTMLSelectElement).value as SubtitleStyleKind; }));
  $('#veClipColor').addEventListener('input', (e) => updSel((c) => { c.textColor = (e.target as HTMLInputElement).value; }));
  $('#veClipHiCol').addEventListener('input', (e) => updSel((c) => { c.hiColor = (e.target as HTMLInputElement).value; }));
  $('#veClipFsz').addEventListener('input', (e) => updSel((c) => { c.fontSize = Number((e.target as HTMLInputElement).value); $('#veClipFszVal').textContent = String(c.fontSize); }));

  const previewClipTransition = () => {
    const c = clips.find((x) => x.id === selectedClipId);
    if (!c) return;
    playheadSec = c.startSec;
    const dur = (c.transitionDurSec ?? 0.5) + 0.35;
    const t0 = performance.now();
    const tick = (now: number) => {
      if (isPlaying) return;
      const dt = (now - t0) / 1000;
      if (dt >= dur) return;
      playheadSec = c.startSec + dt;
      updateTimecodeUi(); renderFrame();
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
  $('#veClipOp').addEventListener('input', (e) => updSel((c) => { c.opacity = Number((e.target as HTMLInputElement).value); $('#veClipOpVal').textContent = `${c.opacity}%`; }));
  $('#veClipScale').addEventListener('input', (e) => updSel((c) => { c.scale = Number((e.target as HTMLInputElement).value); $('#veClipScaleVal').textContent = `${c.scale}%`; }));
  $('#veClipX').addEventListener('change', (e) => updSel((c) => { c.xOffset = Number((e.target as HTMLInputElement).value) || 0; }));
  $('#veClipY').addEventListener('change', (e) => updSel((c) => { c.yOffset = Number((e.target as HTMLInputElement).value) || 0; }));
  $('#veMirrorHBtn').addEventListener('click', () => updSel((c) => { c.mirrorH = !c.mirrorH; }));
  $('#veMirrorVBtn').addEventListener('click', () => updSel((c) => { c.mirrorV = !c.mirrorV; }));
  $('#veClipRot').addEventListener('input', (e) => updSel((c) => { c.rotationDeg = Number((e.target as HTMLInputElement).value); }));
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
  $('#veClipSpd').addEventListener('input', (e) => updSel((c) => { c.speed = Number((e.target as HTMLInputElement).value); $('#veClipSpdVal').textContent = `${c.speed}x`; }));
  $('#veSpeedRampSel').addEventListener('change', (e) => updSel((c) => { c.speedRamp = (e.target as HTMLSelectElement).value as SpeedRampKind; }));
  $('#veAudioEqSel').addEventListener('change', (e) => updSel((c) => { c.audioEq = (e.target as HTMLSelectElement).value as AudioEqKind; }));
  $('#veClipFadeIn').addEventListener('change', (e) => updSel((c) => { c.fadeInSec = Math.max(0, Number((e.target as HTMLInputElement).value) || 0); }));
  $('#veClipFadeOut').addEventListener('change', (e) => updSel((c) => { c.fadeOutSec = Math.max(0, Number((e.target as HTMLInputElement).value) || 0); }));

  $('#veAddKfBtn').addEventListener('click', () => {
    updSel((c) => {
      const off = Math.max(0, Math.min(c.durationSec, Math.round((playheadSec - c.startSec) * 100) / 100));
      const kf: ClipKeyframe = { timeOffsetSec: off, x: c.xOffset, y: c.yOffset, scale: c.scale, rotation: c.rotationDeg || 0, opacity: c.opacity };
      c.keyframes = (c.keyframes || []).filter((k) => Math.abs(k.timeOffsetSec - off) > 0.05).concat(kf);
      showToast(`Image clé posée à ${off.toFixed(1)}s !`);
    }); syncInspector();
  });
  $('#veClearKfBtn').addEventListener('click', () => { updSel((c) => { c.keyframes = []; }); syncInspector(); });

  $('#veCancelExpBtn').addEventListener('click', () => { cancelExportRequested = true; rustApi.videoExportCancel().catch(() => {}); });

  $('#veExportBtn').addEventListener('click', async () => {
    if (!clips.length || isExporting) return;
    const outPath = await rustApi.saveFilePath(`${projName}.mp4`, [
      { name: 'Vidéo MP4 (H.264 universel)', extensions: ['mp4'] },
      { name: 'Vidéo WebM', extensions: ['webm'] },
      { name: 'GIF animé', extensions: ['gif'] },
      { name: 'Audio MP3', extensions: ['mp3'] }
    ]);
    if (!outPath) return;
    isExporting = true; cancelExportRequested = false; stopPlayback(true);
    $('#veExportBanner').style.display = 'flex';
    const total = getTotalDuration();
    const vidStream = canvas.captureStream(projFps);

    // Capture mixed audio tracks into the MediaRecorder stream as well!
    let expAudioCtx: AudioContext | null = null;
    const audioTracks: MediaStreamTrack[] = [];
    try {
      const AC = window.AudioContext || (window as any).webkitAudioContext;
      if (AC) {
        expAudioCtx = new AC();
        const dest = expAudioCtx.createMediaStreamDestination();
        for (const c of clips) {
          const el = c.videoEl || c.audioEl;
          if (!el || c.volume <= 0 || trackState[c.track].muted) continue;
          try {
            const cap = (el as any).captureStream ? (el as any).captureStream() : null;
            if (cap && cap.getAudioTracks().length) {
              const src = expAudioCtx.createMediaStreamSource(cap);
              const g = expAudioCtx.createGain();
              g.gain.value = Math.min(2, c.volume / 100);
              src.connect(g); g.connect(dest);
            }
          } catch { /* ignore cross-origin */ }
        }
        audioTracks.push(...dest.stream.getAudioTracks());
      }
    } catch { /* fallback video-only capture */ }

    const combined = new MediaStream([...vidStream.getVideoTracks(), ...audioTracks]);
    const recMime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9,opus')
      ? 'video/webm;codecs=vp9,opus'
      : (MediaRecorder.isTypeSupported('video/webm;codecs=vp9') ? 'video/webm;codecs=vp9' : 'video/webm');
    const rec = new MediaRecorder(combined, { mimeType: recMime, videoBitsPerSecond: projW >= 3840 ? 16_000_000 : 8_000_000 });
    const chunks: BlobPart[] = []; rec.ondataavailable = (ev) => { if (ev.data.size > 0) chunks.push(ev.data); };
    const recDone = new Promise<Blob>((res) => { rec.onstop = () => res(new Blob(chunks, { type: 'video/webm' })); });
    rec.start(); startPlayback();

    const finishRender = setInterval(async () => {
      $('#veExportTxt').textContent = `⏳ Rendu aperçu : ${fmtTimecode(playheadSec)} / ${fmtTimecode(total)}`;
      if (cancelExportRequested || !isPlaying || playheadSec >= total - 0.05) {
        clearInterval(finishRender); stopPlayback(true); rec.stop();
        if (expAudioCtx) { expAudioCtx.close().catch(() => {}); expAudioCtx = null; }
        const blob = await recDone;
        if (cancelExportRequested) { $('#veExportBanner').style.display = 'none'; isExporting = false; showToast('Exportation annulée.'); return; }
        const ext = (outPath.split('.').pop() || 'mp4').toLowerCase();
        if (ext === 'webm') {
          const u8 = new Uint8Array(await blob.arrayBuffer()); let bin = ''; for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode(...u8.subarray(i, i + 0x8000));
          await rustApi.writeBase64File(outPath, btoa(bin)); $('#veExportBanner').style.display = 'none'; isExporting = false; showToast('Export WebM terminé !'); return;
        }
        try {
          const hasFfmpeg = await rustApi.mediaFfmpegStatus();
          if (!hasFfmpeg) { $('#veExportTxt').textContent = '⬇️ Préparation encodeur FFmpeg…'; await rustApi.mediaInstallFfmpeg(); }
          $('#veExportTxt').textContent = '⚙️ Encodage MP4 H.264 / FFmpeg…';
          const bytes = Array.from(new Uint8Array(await blob.arrayBuffer())), tmpIn = await rustApi.videoSaveTempBlob(bytes, 'webm');
          const poll = setInterval(async () => { try { const st = await rustApi.videoExportStatus(); if (st.running) $('#veExportTxt').textContent = `⚙️ ${st.message}`; } catch {} }, 300);
          const finalRes = await rustApi.videoExportFfmpeg({ inputPath: tmpIn, outputPath: outPath, format: ext, width: projW, height: projH, fps: projFps, crf: 20, durationSec: total, cleanupInput: true });
          clearInterval(poll); $('#veExportBanner').style.display = 'none'; isExporting = false;
          if (finalRes.ok) showToast(`Export réussi : ${outPath}`); else if (finalRes.cancelled) showToast('Exportation annulée.'); else showToast(finalRes.message || 'Erreur FFmpeg.');
        } catch (err: any) {
          $('#veExportBanner').style.display = 'none'; isExporting = false; await downloadBlob(blob, `${projName}.webm`);
          showToast('Exporté en WebM : ' + (err?.message || err));
        }
      }
    }, 150);
  });

  window.addEventListener('keydown', (e) => {
    if (!root.classList.contains('active')) return;
    if ((e.target as HTMLElement)?.tagName === 'INPUT' || (e.target as HTMLElement)?.tagName === 'TEXTAREA') return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); doUndo(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); doRedo(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') { e.preventDefault(); $('#veDupBtn').click(); return; }
    if (e.code === 'Space') { e.preventDefault(); $('#vePlayBtn').click(); }
    else if (e.key.toLowerCase() === 's') $('#veSplitBtn').click();
    else if (e.key.toLowerCase() === 'm') $('#veMarkerBtn').click();
    else if (e.key === 'Delete') $('#veDelClipBtn').click();
  });

  renderLibraryPanel();
  renderTimeline();
  renderFrame();
  return { addMediaPath, openProjectPath };
}
