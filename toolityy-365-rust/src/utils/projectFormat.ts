/**
 * Formats de projet versionnés et non destructifs pour Toolityy Suite :
 * - `.toolityy-img` (Studio Photo : calques, masques, styles, calques de réglage)
 * - `.toolityy-vid` (Studio Vidéo : pistes, clips, keyframes, transitions, sous-titres, chroma key)
 */

export const PROJECT_IMG_EXT = 'toolityy-img';
export const PROJECT_VID_EXT = 'toolityy-vid';

export interface LayerStyleFx {
  shadowEnabled: boolean;
  shadowBlur: number;
  shadowColor: string;
  strokeEnabled: boolean;
  strokeWidth: number;
  strokeColor: string;
  glowEnabled: boolean;
  glowBlur: number;
  glowColor: string;
}

export interface SerializedPhotoLayer {
  id: string;
  name: string;
  x: number;
  y: number;
  visible: boolean;
  opacity: number;
  blend: GlobalCompositeOperation;
  locked?: boolean;
  lockAlpha?: boolean;
  dataUrl: string;
  maskDataUrl?: string;
  maskEnabled?: boolean;
  styles?: LayerStyleFx;
}

export interface PhotoGlobalAdjustments {
  brightness: number;
  contrast: number;
  saturate: number;
  sepia: number;
  grayscale: number;
  hue: number;
  invert: number;
  vignette: number;
  blurPx: number;
}

export interface ToolityyImgProject {
  format: 'toolityy-img';
  version: number;
  id: string;
  name: string;
  width: number;
  height: number;
  savedAt: string;
  activeLayerId: string;
  globalAdjustments: PhotoGlobalAdjustments;
  layers: SerializedPhotoLayer[];
}

export interface ClipKeyframe {
  timeOffsetSec: number;
  x?: number;
  y?: number;
  scale?: number;
  rotation?: number;
  opacity?: number;
}

export type TransitionKind =
  | 'none'
  | 'crossfade'
  | 'fadeBlack'
  | 'slideLeft'
  | 'slideRight'
  | 'zoomIn'
  | 'wipeRight'
  | 'flash'
  | 'glitch';

export type SubtitleStyleKind = 'classic' | 'karaoke' | 'pill' | 'neon' | 'outline';

export type VideoMaskKind =
  | 'none'
  | 'circle'
  | 'rounded'
  | 'splitLeft'
  | 'splitRight'
  | 'splitTop'
  | 'splitBottom'
  | 'heart'
  | 'star';

export type VideoVfxKind =
  | 'none'
  | 'shake'
  | 'vhs'
  | 'cineBars'
  | 'glitchLoop'
  | 'pulse'
  | 'grain'
  | 'particles'
  | 'recFrame'
  | 'progressBar'
  | 'vignette';

export type SpeedRampKind = 'flat' | 'montage' | 'bullet' | 'rampUp' | 'rampDown';
export type AudioEqKind = 'normal' | 'podcast' | 'bass' | 'phone' | 'echo' | 'denoise';
export type CensorModeKind = 'mosaic' | 'blur' | 'black';

export interface SerializedVideoClip {
  id: string;
  track: 'video1' | 'video2' | 'text' | 'audio';
  name: string;
  sourcePath?: string;
  mediaType: 'video' | 'image' | 'audio' | 'text' | 'censor';
  startSec: number;
  durationSec: number;
  inOffsetSec: number;
  text?: string;
  textColor?: string;
  hiColor?: string;
  fontSize?: number;
  subtitleStyle?: SubtitleStyleKind;
  volume: number;
  speed: number;
  speedRamp?: SpeedRampKind;
  audioEq?: AudioEqKind;
  opacity: number;
  brightness: number;
  contrast: number;
  saturate: number;
  temperature?: number;
  hueDeg?: number;
  vignette?: number;
  blurPx?: number;
  lutPreset?: string;
  blendMode?: GlobalCompositeOperation;
  transitionIn?: TransitionKind;
  transitionDurSec?: number;
  fadeInSec: number;
  fadeOutSec: number;
  scale: number;
  xOffset: number;
  yOffset: number;
  rotationDeg?: number;
  mirrorH?: boolean;
  mirrorV?: boolean;
  maskKind?: VideoMaskKind;
  vfxKind?: VideoVfxKind;
  autoBlurBg?: boolean;
  censorMode?: CensorModeKind;
  censorW?: number;
  censorH?: number;
  censorStrength?: number;
  chromaKey?: {
    enabled: boolean;
    color: string;
    tolerance: number;
  };
  keyframes?: ClipKeyframe[];
}

export interface ToolityyVidProject {
  format: 'toolityy-vid';
  version: number;
  id: string;
  name: string;
  width: number;
  height: number;
  fps: number;
  savedAt: string;
  playheadSec: number;
  clips: SerializedVideoClip[];
}

export function serializeImgProject(proj: ToolityyImgProject): string {
  return JSON.stringify(
    {
      ...proj,
      format: 'toolityy-img',
      version: 1,
      savedAt: new Date().toISOString()
    },
    null,
    2
  );
}

export function parseImgProject(rawJson: string): ToolityyImgProject {
  const obj = JSON.parse(rawJson);
  if (!obj || obj.format !== 'toolityy-img' || !Array.isArray(obj.layers)) {
    throw new Error('Fichier .toolityy-img invalide ou corrompu.');
  }
  const w = Number(obj.width);
  const h = Number(obj.height);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 1 || h < 1) {
    throw new Error('Dimensions du projet photo invalides.');
  }
  return {
    format: 'toolityy-img',
    version: Number(obj.version) || 1,
    id: String(obj.id || 'img_' + Date.now()),
    name: String(obj.name || 'Sans titre'),
    width: Math.round(w),
    height: Math.round(h),
    savedAt: String(obj.savedAt || new Date().toISOString()),
    activeLayerId: String(obj.activeLayerId || obj.layers[0]?.id || ''),
    globalAdjustments: {
      brightness: Number(obj.globalAdjustments?.brightness ?? 100),
      contrast: Number(obj.globalAdjustments?.contrast ?? 100),
      saturate: Number(obj.globalAdjustments?.saturate ?? 100),
      sepia: Number(obj.globalAdjustments?.sepia ?? 0),
      grayscale: Number(obj.globalAdjustments?.grayscale ?? 0),
      hue: Number(obj.globalAdjustments?.hue ?? 0),
      invert: Number(obj.globalAdjustments?.invert ?? 0),
      vignette: Number(obj.globalAdjustments?.vignette ?? 0),
      blurPx: Number(obj.globalAdjustments?.blurPx ?? 0)
    },
    layers: obj.layers.map((l: any, idx: number) => ({
      id: String(l.id || `l_${idx}`),
      name: String(l.name || `Calque ${idx + 1}`),
      x: Number(l.x || 0),
      y: Number(l.y || 0),
      visible: l.visible !== false,
      opacity: Math.max(0, Math.min(100, Number(l.opacity ?? 100))),
      blend: (l.blend || 'source-over') as GlobalCompositeOperation,
      locked: Boolean(l.locked),
      lockAlpha: Boolean(l.lockAlpha),
      dataUrl: String(l.dataUrl || ''),
      maskDataUrl: l.maskDataUrl ? String(l.maskDataUrl) : undefined,
      maskEnabled: l.maskEnabled !== false,
      styles: l.styles
    }))
  };
}

export function serializeVidProject(proj: ToolityyVidProject): string {
  return JSON.stringify(
    {
      ...proj,
      format: 'toolityy-vid',
      version: 1,
      savedAt: new Date().toISOString()
    },
    null,
    2
  );
}

export function parseVidProject(rawJson: string): ToolityyVidProject {
  const obj = JSON.parse(rawJson);
  if (!obj || obj.format !== 'toolityy-vid' || !Array.isArray(obj.clips)) {
    throw new Error('Fichier .toolityy-vid invalide ou corrompu.');
  }
  return {
    format: 'toolityy-vid',
    version: Number(obj.version) || 1,
    id: String(obj.id || 'vid_' + Date.now()),
    name: String(obj.name || 'Montage vidéo'),
    width: Math.max(320, Number(obj.width) || 1280),
    height: Math.max(240, Number(obj.height) || 720),
    fps: Math.max(15, Math.min(60, Number(obj.fps) || 30)),
    savedAt: String(obj.savedAt || new Date().toISOString()),
    playheadSec: Math.max(0, Number(obj.playheadSec) || 0),
    clips: obj.clips.map((c: any, idx: number) => ({
      id: String(c.id || `vc_${idx}`),
      track: c.track || 'video1',
      name: String(c.name || `Clip ${idx + 1}`),
      sourcePath: c.sourcePath ? String(c.sourcePath) : undefined,
      mediaType: c.mediaType || 'video',
      startSec: Math.max(0, Number(c.startSec) || 0),
      durationSec: Math.max(0.2, Number(c.durationSec) || 5),
      inOffsetSec: Math.max(0, Number(c.inOffsetSec) || 0),
      text: c.text != null ? String(c.text) : undefined,
      textColor: c.textColor ? String(c.textColor) : '#ffffff',
      hiColor: c.hiColor ? String(c.hiColor) : '#facc15',
      fontSize: Number(c.fontSize) || 54,
      subtitleStyle: c.subtitleStyle || 'karaoke',
      volume: Math.max(0, Math.min(200, Number(c.volume ?? 100))),
      speed: Math.max(0.1, Math.min(16, Number(c.speed ?? 1))),
      speedRamp: c.speedRamp || 'flat',
      audioEq: c.audioEq || 'normal',
      opacity: Math.max(0, Math.min(100, Number(c.opacity ?? 100))),
      brightness: Number(c.brightness ?? 100),
      contrast: Number(c.contrast ?? 100),
      saturate: Number(c.saturate ?? 100),
      temperature: Number(c.temperature ?? 0),
      hueDeg: Number(c.hueDeg ?? 0),
      vignette: Number(c.vignette ?? 0),
      blurPx: Number(c.blurPx ?? 0),
      lutPreset: c.lutPreset || 'none',
      blendMode: (c.blendMode || 'source-over') as GlobalCompositeOperation,
      transitionIn: c.transitionIn || 'none',
      transitionDurSec: Number(c.transitionDurSec ?? 0.5),
      fadeInSec: Math.max(0, Number(c.fadeInSec ?? 0)),
      fadeOutSec: Math.max(0, Number(c.fadeOutSec ?? 0)),
      scale: Number(c.scale ?? 100),
      xOffset: Number(c.xOffset ?? 0),
      yOffset: Number(c.yOffset ?? 0),
      rotationDeg: Number(c.rotationDeg ?? 0),
      mirrorH: Boolean(c.mirrorH),
      mirrorV: Boolean(c.mirrorV),
      maskKind: c.maskKind || 'none',
      vfxKind: c.vfxKind || 'none',
      autoBlurBg: Boolean(c.autoBlurBg),
      censorMode: c.censorMode || 'mosaic',
      censorW: Number(c.censorW ?? 26),
      censorH: Number(c.censorH ?? 26),
      censorStrength: Number(c.censorStrength ?? 16),
      chromaKey: c.chromaKey,
      keyframes: Array.isArray(c.keyframes) ? c.keyframes : []
    }))
  };
}

/**
 * Parseur & exporteur de sous-titres SRT / VTT pour la timeline vidéo.
 */
export function parseSrtTime(ts: string): number {
  const m = ts.trim().match(/(\d+):(\d+):(\d+)[,.](\d+)/);
  if (!m) return 0;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0').slice(0, 3)) / 1000;
}

export function formatSrtTime(sec: number): string {
  const totalMs = Math.max(0, Math.round(sec * 1000));
  const ms = totalMs % 1000;
  const totalS = Math.floor(totalMs / 1000);
  const s = totalS % 60;
  const m = Math.floor(totalS / 60) % 60;
  const h = Math.floor(totalS / 3600);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

export interface SubtitleCue {
  startSec: number;
  endSec: number;
  text: string;
}

export function parseSrtContent(raw: string): SubtitleCue[] {
  const blocks = raw.replace(/\r/g, '').trim().split(/\n\n+/);
  const cues: SubtitleCue[] = [];
  for (const b of blocks) {
    const lines = b.split('\n').filter((l) => l.trim().length > 0);
    const arrowIdx = lines.findIndex((l) => l.includes('-->'));
    if (arrowIdx < 0) continue;
    const [a, c] = lines[arrowIdx].split('-->');
    const startSec = parseSrtTime(a || '');
    const endSec = parseSrtTime((c || '').split(/\s+/)[1] || c || '');
    const text = lines.slice(arrowIdx + 1).join('\n').trim();
    if (text && endSec > startSec) cues.push({ startSec, endSec, text });
  }
  return cues;
}

export function exportSrtContent(cues: SubtitleCue[]): string {
  return cues
    .map((c, idx) => `${idx + 1}\n${formatSrtTime(c.startSec)} --> ${formatSrtTime(c.endSec)}\n${c.text}\n`)
    .join('\n');
}
