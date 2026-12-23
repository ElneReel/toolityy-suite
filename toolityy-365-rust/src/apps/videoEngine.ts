import type { ClipKeyframe, SerializedVideoClip, SpeedRampKind, TransitionKind, VideoMaskKind, VideoVfxKind } from '../utils/projectFormat';

export interface VideoLutPreset {
  id: string;
  label: string;
  filterCss: string;
}

export const VIDEO_LUTS: VideoLutPreset[] = [
  { id: 'none', label: 'Original', filterCss: '' },
  { id: 'cinema', label: '🎬 Cinéma Teal & Orange', filterCss: 'contrast(118%) saturate(112%) sepia(14%) hue-rotate(-6deg)' },
  { id: 'vlog', label: '✨ Vlog Lumineux', filterCss: 'brightness(108%) contrast(106%) saturate(126%)' },
  { id: 'portra', label: '🎞️ Kodak Portra', filterCss: 'brightness(105%) contrast(104%) saturate(94%) sepia(16%) hue-rotate(4deg)' },
  { id: 'velvia', label: '🌿 Fuji Velvia', filterCss: 'brightness(102%) contrast(124%) saturate(142%) hue-rotate(-4deg)' },
  { id: 'noir', label: '🖤 Film Noir N&B', filterCss: 'grayscale(100%) contrast(135%) brightness(102%)' },
  { id: 'vintage', label: '📼 Vintage 90s', filterCss: 'brightness(104%) contrast(92%) sepia(32%) saturate(85%)' },
  { id: 'warm', label: '🌅 Golden Hour', filterCss: 'sepia(24%) saturate(132%) brightness(105%)' },
  { id: 'cold', label: '❄️ Nordique Glacé', filterCss: 'saturate(88%) hue-rotate(-16deg) brightness(103%) contrast(110%)' },
  { id: 'cyber', label: '🌆 Cyberpunk Néon', filterCss: 'contrast(128%) saturate(158%) hue-rotate(20deg)' },
  { id: 'matrix', label: '💚 Matrix Vert', filterCss: 'brightness(95%) contrast(122%) saturate(118%) sepia(18%) hue-rotate(68deg)' },
  { id: 'pastel', label: '🌸 Pastel Doux', filterCss: 'brightness(112%) contrast(88%) saturate(92%) sepia(10%)' },
  { id: 'drama', label: '⚡ Dramatique', filterCss: 'brightness(90%) contrast(140%) saturate(86%) sepia(8%)' },
  { id: 'sepia', label: '📜 Sépia Vintage', filterCss: 'sepia(76%) contrast(104%) saturate(70%)' }
];

export interface VfxCatalogItem {
  id: VideoVfxKind;
  label: string;
  desc: string;
  swatch: string;
}

export const VFX_CATALOG: VfxCatalogItem[] = [
  { id: 'none', label: 'Aucun VFX', desc: 'Rendu original sans effet', swatch: 'linear-gradient(135deg,#1e293b,#0f172a)' },
  { id: 'cineBars', label: '🎬 Bandes Cinéma 21:9', desc: 'Cadrage film grand écran', swatch: 'linear-gradient(180deg,#000 18%,#334155 19%,#334155 81%,#000 82%)' },
  { id: 'progressBar', label: '📊 Barre Progression', desc: 'Barre rouge Shorts/TikTok', swatch: 'linear-gradient(180deg,#1e293b 78%,#ef4444 79%)' },
  { id: 'recFrame', label: '🎥 Viseur Caméra REC', desc: 'Point rouge + timecode', swatch: 'radial-gradient(circle at 22% 25%,#ef4444 12%,#0f172a 14%)' },
  { id: 'grain', label: '📼 Grain Film 35mm', desc: 'Texture pellicule cinéma', swatch: 'repeating-radial-gradient(circle,#94a3b8 0,#1e293b 2px,#0f172a 4px)' },
  { id: 'vhs', label: '📺 VHS / Scanlines', desc: 'Lignes CRT analogique', swatch: 'repeating-linear-gradient(180deg,#000 0 2px,#38bdf8 2px 4px)' },
  { id: 'glitchLoop', label: '⚡ Glitch RGB', desc: 'Sauts chromatiques néon', swatch: 'linear-gradient(90deg,#ff0055 33%,#111 34% 66%,#00f0ff 67%)' },
  { id: 'particles', label: '✨ Particules Dorées', desc: 'Poussière lumineuse', swatch: 'radial-gradient(circle at 30% 40%,#fde047 10%,transparent 12%),radial-gradient(circle at 70% 65%,#fde047 8%,#0f172a 10%)' },
  { id: 'shake', label: '📳 Caméra Shake', desc: 'Tremblement dynamique', swatch: 'linear-gradient(45deg,#3b82f6,#1e1b4b)' },
  { id: 'pulse', label: '💓 Pulse Rythme', desc: 'Zoom léger sur le beat', swatch: 'radial-gradient(circle,#f43f5e,#1e293b)' },
  { id: 'vignette', label: '🌑 Vignette Cinéma', desc: 'Bords assombris', swatch: 'radial-gradient(circle,#64748b 25%,#000 95%)' }
];

export const MUSIC_PRESETS = [
  { id: 'lofi', label: '☕ Lo-Fi Chill', bpm: 92 },
  { id: 'synthwave', label: '🌆 Synthwave', bpm: 112 },
  { id: 'trap', label: '🔥 Beat Shorts', bpm: 132 },
  { id: 'cinema', label: '🎬 Suspense', bpm: 84 },
  { id: 'phonk', label: '⚡ Électro Phonk', bpm: 140 }
] as const;

export const SFX_PRESETS = [
  { id: 'whoosh', label: '💨 Whoosh' },
  { id: 'pop', label: '🫧 Pop' },
  { id: 'ding', label: '🔔 Ding' },
  { id: 'boom', label: '💥 Boom Ciné' },
  { id: 'riser', label: '📈 Riser' },
  { id: 'glitch', label: '⚡ Glitch Bip' },
  { id: 'shutter', label: '📸 Déclic Photo' },
  { id: 'bassdrop', label: '🔊 Bass Drop' }
] as const;

export interface InterpolatedTransform {
  x: number;
  y: number;
  scale: number;
  rotation: number;
  opacity: number;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Interpolation douce (Ease In-Out) des images clés (Keyframes) sur un clip vidéo.
 */
export function evaluateKeyframes(
  keyframes: ClipKeyframe[] | undefined,
  localTimeSec: number,
  defaults: InterpolatedTransform
): InterpolatedTransform {
  if (!keyframes || keyframes.length === 0) return defaults;
  const sorted = [...keyframes].sort((a, b) => a.timeOffsetSec - b.timeOffsetSec);
  if (localTimeSec <= sorted[0].timeOffsetSec) {
    const k = sorted[0];
    return {
      x: k.x ?? defaults.x,
      y: k.y ?? defaults.y,
      scale: k.scale ?? defaults.scale,
      rotation: k.rotation ?? defaults.rotation,
      opacity: k.opacity ?? defaults.opacity
    };
  }
  const last = sorted[sorted.length - 1];
  if (localTimeSec >= last.timeOffsetSec) {
    return {
      x: last.x ?? defaults.x,
      y: last.y ?? defaults.y,
      scale: last.scale ?? defaults.scale,
      rotation: last.rotation ?? defaults.rotation,
      opacity: last.opacity ?? defaults.opacity
    };
  }
  let idx = 0;
  while (idx < sorted.length - 1 && localTimeSec > sorted[idx + 1].timeOffsetSec) idx++;
  const k0 = sorted[idx], k1 = sorted[idx + 1];
  const rawT = (localTimeSec - k0.timeOffsetSec) / Math.max(0.0001, k1.timeOffsetSec - k0.timeOffsetSec);
  const t = rawT * rawT * (3 - 2 * rawT);
  return {
    x: lerp(k0.x ?? defaults.x, k1.x ?? defaults.x, t),
    y: lerp(k0.y ?? defaults.y, k1.y ?? defaults.y, t),
    scale: lerp(k0.scale ?? defaults.scale, k1.scale ?? defaults.scale, t),
    rotation: lerp(k0.rotation ?? defaults.rotation, k1.rotation ?? defaults.rotation, t),
    opacity: lerp(k0.opacity ?? defaults.opacity, k1.opacity ?? defaults.opacity, t)
  };
}

/**
 * Calcule la position temporelle source selon une courbe de vitesse (Speed Ramping).
 */
export function evaluateSpeedRamp(
  speed: number,
  ramp: SpeedRampKind | undefined,
  localTimeSec: number,
  durationSec: number
): number {
  const spd = Math.max(0.1, speed || 1);
  const d = Math.max(0.1, durationSec);
  const p = Math.max(0, Math.min(1, localTimeSec / d));
  if (!ramp || ramp === 'flat') return localTimeSec * spd;
  if (ramp === 'rampUp') return d * spd * (0.4 * p + 0.6 * p * p);
  if (ramp === 'rampDown') return d * spd * (1.6 * p - 0.6 * p * p);
  if (ramp === 'bullet') return d * spd * (p - (0.14 * Math.sin(p * Math.PI * 2)) / Math.PI);
  if (ramp === 'montage') return d * spd * (p + (0.18 * Math.sin(p * Math.PI * 2)) / Math.PI);
  return localTimeSec * spd;
}

/** Instantaneous playback rate of a speed curve, within what a media element accepts. */
export function speedRampRate(speed: number, ramp: SpeedRampKind | undefined, localTimeSec: number, durationSec: number): number {
  const h = 0.02;
  const t = Math.max(0, Math.min(Math.max(0, durationSec - h), localTimeSec));
  const rate = (evaluateSpeedRamp(speed, ramp, t + h, durationSec) - evaluateSpeedRamp(speed, ramp, t, durationSec)) / h;
  return Math.max(0.0625, Math.min(16, rate));
}

const usesSourceTime = (c: { mediaType: string }) => c.mediaType === 'video' || c.mediaType === 'audio';

/** End of the last clip: the exact length of the edit (and of the export). */
export function getContentEnd(clips: { startSec: number; durationSec: number }[]): number {
  return clips.reduce((m, c) => Math.max(m, c.startSec + c.durationSec), 0);
}

/** Longest duration a clip may have before its source runs out. */
export function maxClipDuration(c: { mediaType: string; inOffsetSec: number; speed: number }, mediaDurSec: number): number {
  if (!usesSourceTime(c) || !Number.isFinite(mediaDurSec) || mediaDurSec <= 0) return Infinity;
  return Math.max(0.05, (mediaDurSec - c.inOffsetSec) / Math.max(0.1, c.speed));
}

/** Multiplier (0..1) of the fade in / fade out, for the picture and the sound. */
export function fadeLevel(c: { fadeInSec: number; fadeOutSec: number; durationSec: number }, localT: number): number {
  let k = 1;
  if (c.fadeInSec > 0 && localT < c.fadeInSec) k *= Math.max(0, localT / c.fadeInSec);
  if (c.fadeOutSec > 0 && c.durationSec - localT < c.fadeOutSec) k *= Math.max(0, (c.durationSec - localT) / c.fadeOutSec);
  return k;
}

const shiftKeyframes = (kfs: ClipKeyframe[] | undefined, delta: number) =>
  kfs?.map((k) => ({ ...k, timeOffsetSec: k.timeOffsetSec + delta }));

/**
 * Changes to apply to a clip cut at `cut` seconds from its start, and the fields of the second half.
 * Keyframes outside a half are kept: they still shape the curve inside it.
 */
export function splitClip(c: SerializedVideoClip, cut: number): { first: Partial<SerializedVideoClip>; second: Partial<SerializedVideoClip> } {
  const rest = c.durationSec - cut;
  const used = evaluateSpeedRamp(c.speed, c.speedRamp, cut, c.durationSec);
  const total = evaluateSpeedRamp(c.speed, c.speedRamp, c.durationSec, c.durationSec);
  const ramped = Boolean(c.speedRamp && c.speedRamp !== 'flat');
  const first: Partial<SerializedVideoClip> = { durationSec: cut, fadeOutSec: 0 };
  const second: Partial<SerializedVideoClip> = {
    startSec: c.startSec + cut, durationSec: rest, fadeInSec: 0, transitionIn: 'none',
    inOffsetSec: usesSourceTime(c) ? c.inOffsetSec + used : c.inOffsetSec,
    keyframes: shiftKeyframes(c.keyframes, -cut)
  };
  if (ramped) {
    // A curve cannot be cut in two: each half keeps its own images at their average speed.
    first.speedRamp = 'flat'; first.speed = used / cut;
    second.speedRamp = 'flat'; second.speed = (total - used) / rest;
  }
  return { first, second };
}

/** Moves the left edge of a clip; the right edge and the images under it stay in place. */
export function trimClipStart(c: SerializedVideoClip, wantedStart: number, minDur = 0.2): Partial<SerializedVideoClip> {
  const end = c.startSec + c.durationSec;
  const src = usesSourceTime(c);
  const lowest = src ? Math.max(0, c.startSec - c.inOffsetSec / Math.max(0.1, c.speed)) : 0;
  const startSec = Math.max(lowest, Math.min(end - minDur, wantedStart));
  const delta = startSec - c.startSec;
  return {
    startSec, durationSec: end - startSec,
    inOffsetSec: src ? Math.max(0, c.inOffsetSec + delta * c.speed) : c.inOffsetSec,
    keyframes: shiftKeyframes(c.keyframes, -delta)
  };
}

/** Converts segments given in source time into pieces of the clip (trim and speed included). */
export function mapSourceSegments(
  c: { startSec: number; durationSec: number; inOffsetSec: number; speed: number },
  segs: { start_sec: number; end_sec: number }[]
): { startSec: number; durationSec: number; inOffsetSec: number }[] {
  const spd = Math.max(0.1, c.speed), srcEnd = c.inOffsetSec + c.durationSec * spd;
  const out: { startSec: number; durationSec: number; inOffsetSec: number }[] = [];
  for (const s of segs) {
    const a = Math.max(c.inOffsetSec, s.start_sec), b = Math.min(srcEnd, s.end_sec);
    if (b - a < 0.05) continue;
    out.push({ startSec: c.startSec + (a - c.inOffsetSec) / spd, durationSec: (b - a) / spd, inOffsetSec: a });
  }
  return out;
}

/** Adds or updates the keyframe at `t`, starting from the values currently shown there. */
export function upsertKeyframe(kfs: ClipKeyframe[] | undefined, t: number, patch: Partial<InterpolatedTransform>, defaults: InterpolatedTransform): ClipKeyframe[] {
  const off = Math.round(t * 100) / 100;
  const cur = evaluateKeyframes(kfs, off, defaults);
  return (kfs || []).filter((k) => Math.abs(k.timeOffsetSec - off) > 0.05).concat({ timeOffsetSec: off, ...cur, ...patch });
}

/** How much offsets must grow so that they stay on the same spot of the picture after a format change. */
export function offsetScaleForResize(oldW: number, oldH: number, newW: number, newH: number, mediaW = 16, mediaH = 9): number {
  return Math.min(newW / mediaW, newH / mediaH) / Math.min(oldW / mediaW, oldH / mediaH);
}

/**
 * Splits a text into lines that fit `maxW`; the size is reduced only if a word is too wide or if there are too many lines.
 * `measure` gives the width at `baseSize`.
 */
export function layoutSubtitle(text: string, baseSize: number, maxW: number, maxLines: number, measure: (s: string) => number): { size: number; lines: string[][] } {
  const paragraphs = text.split('\n').map((p) => p.split(/\s+/).filter(Boolean)).filter((p) => p.length);
  const limit = Math.max(maxLines, paragraphs.length);
  let size = baseSize;
  for (;;) {
    const room = (maxW * baseSize) / size;
    const lines: string[][] = [];
    let tooWide = false;
    for (const words of paragraphs) {
      let line: string[] = [];
      for (const w of words) {
        if (line.length && measure([...line, w].join(' ')) > room) { lines.push(line); line = []; }
        line.push(w);
        if (line.length === 1 && measure(w) > room) tooWide = true;
      }
      if (line.length) lines.push(line);
    }
    if ((!tooWide && lines.length <= limit) || size <= baseSize * 0.3) return { size: Math.round(size), lines };
    size *= 0.92;
  }
}

/** Checks the path chosen for an export: known extension, and never a file used by the edit. */
export function planExport(outPath: string, sourcePaths: (string | undefined)[]): { path: string; ext: string; error?: string } {
  const name = outPath.split(/[\\/]/).pop() || '';
  const found = /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() || '';
  const known = ['mp4', 'webm', 'gif', 'mp3', 'wav'].includes(found);
  const path = known ? outPath : `${outPath}.mp4`;
  const norm = (p: string) => p.replace(/\//g, '\\').toLowerCase();
  const clash = sourcePaths.some((s) => s && norm(s) === norm(path));
  return {
    path, ext: known ? found : 'mp4',
    error: clash ? 'Ce fichier est utilisé dans le montage : choisissez un autre nom pour ne pas l’écraser.' : undefined
  };
}

/** File name without the characters Windows refuses. */
export function safeFileName(name: string, fallback = 'Mon montage'): string {
  return name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/[. ]+$/, '').trim() || fallback;
}

export interface TransitionFrameState {
  alphaMul: number;
  offsetX: number;
  offsetY: number;
  scaleMul: number;
  flashAlpha: number;
  wipeProgress: number;
  glitchShift: number;
}

export function computeTransitionState(
  kind: TransitionKind | undefined,
  localTimeSec: number,
  transitionDurSec: number,
  canvasW: number
): TransitionFrameState {
  const base: TransitionFrameState = {
    alphaMul: 1, offsetX: 0, offsetY: 0, scaleMul: 1, flashAlpha: 0, wipeProgress: 1, glitchShift: 0
  };
  if (!kind || kind === 'none' || transitionDurSec <= 0 || localTimeSec >= transitionDurSec) return base;
  const p = Math.max(0, Math.min(1, localTimeSec / transitionDurSec));
  const ease = 1 - Math.pow(1 - p, 3);
  switch (kind) {
    case 'crossfade':
      return { ...base, alphaMul: ease };
    case 'fadeBlack':
      return { ...base, alphaMul: p < 0.5 ? 0 : (p - 0.5) * 2 };
    case 'slideLeft':
      return { ...base, offsetX: (1 - ease) * canvasW };
    case 'slideRight':
      return { ...base, offsetX: -(1 - ease) * canvasW };
    case 'zoomIn':
      return { ...base, scaleMul: 0.45 + 0.55 * ease, alphaMul: Math.min(1, p * 1.4) };
    case 'wipeRight':
      return { ...base, wipeProgress: ease };
    case 'flash':
      return { ...base, flashAlpha: Math.sin(p * Math.PI) * 0.85 };
    case 'glitch':
      return { ...base, glitchShift: Math.round((1 - ease) * 28 * Math.sin(p * 30)) };
    default:
      return base;
  }
}

export function applyChromaKeyBuffer(
  data: Uint8ClampedArray,
  keyHex: string,
  tolerance: number
): void {
  const clean = keyHex.replace('#', '');
  const n = parseInt(clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean, 16);
  const kr = (n >> 16) & 255, kg = (n >> 8) & 255, kb = n & 255;
  const maxDist = Math.max(15, tolerance * 2.6);
  const feather = maxDist * 1.25;
  const featherSq = feather * feather;
  for (let i = 0; i < data.length; i += 4) {
    const dr = data[i] - kr, dg = data[i + 1] - kg, db = data[i + 2] - kb;
    const sq = dr * dr + dg * dg + db * db;
    if (sq >= featherSq) continue;
    const dist = Math.sqrt(sq);
    if (dist < maxDist) {
      data[i + 3] = 0;
    } else if (dist < feather) {
      const ratio = (dist - maxDist) / (feather - maxDist);
      data[i + 3] = Math.round(data[i + 3] * ratio);
    }
  }
}

export function applyVideoMaskClip(
  ctx: CanvasRenderingContext2D,
  maskKind: VideoMaskKind | undefined,
  dw: number,
  dh: number
): void {
  if (!maskKind || maskKind === 'none') return;
  ctx.beginPath();
  if (maskKind === 'circle') {
    ctx.arc(0, 0, Math.min(dw, dh) / 2, 0, Math.PI * 2);
  } else if (maskKind === 'rounded') {
    const rad = Math.min(dw, dh) * 0.1;
    ctx.roundRect(-dw / 2, -dh / 2, dw, dh, rad);
  } else if (maskKind === 'splitLeft') {
    ctx.rect(-dw / 2, -dh / 2, dw / 2, dh);
  } else if (maskKind === 'splitRight') {
    ctx.rect(0, -dh / 2, dw / 2, dh);
  } else if (maskKind === 'splitTop') {
    ctx.rect(-dw / 2, -dh / 2, dw, dh / 2);
  } else if (maskKind === 'splitBottom') {
    ctx.rect(-dw / 2, 0, dw, dh / 2);
  } else if (maskKind === 'heart') {
    const s = Math.min(dw, dh) * 0.42;
    ctx.moveTo(0, s * 0.85);
    ctx.bezierCurveTo(-s * 1.3, s * 0.1, -s * 1.0, -s * 1.0, 0, -s * 0.35);
    ctx.bezierCurveTo(s * 1.0, -s * 1.0, s * 1.3, s * 0.1, 0, s * 0.85);
  } else if (maskKind === 'star') {
    const rOut = Math.min(dw, dh) * 0.48;
    const rIn = rOut * 0.44;
    for (let i = 0; i < 10; i++) {
      const ang = (i * Math.PI) / 5 - Math.PI / 2;
      const rad = i % 2 === 0 ? rOut : rIn;
      if (i === 0) ctx.moveTo(Math.cos(ang) * rad, Math.sin(ang) * rad);
      else ctx.lineTo(Math.cos(ang) * rad, Math.sin(ang) * rad);
    }
    ctx.closePath();
  }
  ctx.clip();
}

export interface VfxFrameState {
  dx: number;
  dy: number;
  scaleMul: number;
  scanlines: boolean;
  cineBars: boolean;
  grain: boolean;
  particles: boolean;
  recFrame: boolean;
  progressBar: boolean;
  vignette: boolean;
  glitchShift: number;
}

export function computeVfxFrame(
  vfxKind: VideoVfxKind | undefined,
  globalTimeSec: number
): VfxFrameState {
  const base: VfxFrameState = {
    dx: 0, dy: 0, scaleMul: 1, scanlines: false, cineBars: false,
    grain: false, particles: false, recFrame: false, progressBar: false, vignette: false, glitchShift: 0
  };
  if (!vfxKind || vfxKind === 'none') return base;
  if (vfxKind === 'shake') {
    return {
      ...base,
      dx: Math.round(Math.sin(globalTimeSec * 29) * 10),
      dy: Math.round(Math.cos(globalTimeSec * 37) * 7),
      scaleMul: 1.05
    };
  }
  if (vfxKind === 'pulse') {
    const beat = Math.pow(Math.abs(Math.sin(globalTimeSec * Math.PI * 2)), 6);
    return { ...base, scaleMul: 1 + beat * 0.08 };
  }
  if (vfxKind === 'vhs') {
    return { ...base, scanlines: true, dx: Math.round(Math.sin(globalTimeSec * 14) * 2) };
  }
  if (vfxKind === 'cineBars') return { ...base, cineBars: true };
  if (vfxKind === 'grain') return { ...base, grain: true };
  if (vfxKind === 'particles') return { ...base, particles: true };
  if (vfxKind === 'recFrame') return { ...base, recFrame: true };
  if (vfxKind === 'progressBar') return { ...base, progressBar: true };
  if (vfxKind === 'vignette') return { ...base, vignette: true };
  if (vfxKind === 'glitchLoop') {
    const spike = Math.sin(globalTimeSec * 19) > 0.72;
    return { ...base, glitchShift: spike ? Math.round(Math.sin(globalTimeSec * 83) * 18) : 0 };
  }
  return base;
}

export function detectBeatsFromPeaks(peaks: number[], durationSec: number): number[] {
  if (!peaks.length || durationSec <= 0) return [];
  const avg = peaks.reduce((a, b) => a + b, 0) / peaks.length;
  const threshold = Math.max(0.25, avg * 1.38);
  const beats: number[] = [];
  let lastBeat = -1;
  for (let i = 1; i < peaks.length - 1; i++) {
    if (peaks[i] > threshold && peaks[i] >= peaks[i - 1] && peaks[i] >= peaks[i + 1]) {
      const t = (i / peaks.length) * durationSec;
      if (t - lastBeat >= 0.32) {
        beats.push(Math.round(t * 100) / 100);
        lastBeat = t;
      }
    }
  }
  return beats;
}

/**
 * Synthèse 100 % locale (sans Internet) des musiques libres de droits et SFX en PCM Float32 + WAV.
 */
export function generateSynthSfxSamples(kind: string, sampleRate = 44100): Float32Array {
  const dur = kind === 'boom' ? 1.2 : kind === 'riser' ? 1.4 : kind === 'bassdrop' ? 1.1 : 0.45;
  const out = new Float32Array(Math.floor(sampleRate * dur));
  for (let i = 0; i < out.length; i++) {
    const t = i / sampleRate, p = i / out.length;
    if (kind === 'whoosh') out[i] = (Math.random() * 2 - 1) * Math.sin(p * Math.PI) * 0.48;
    else if (kind === 'pop') out[i] = Math.sin(2 * Math.PI * (540 - p * 390) * t) * Math.exp(-t * 14) * 0.7;
    else if (kind === 'ding') out[i] = (Math.sin(2 * Math.PI * 1046 * t) + 0.5 * Math.sin(2 * Math.PI * 1568 * t)) * Math.exp(-t * 5) * 0.48;
    else if (kind === 'boom') out[i] = Math.sin(2 * Math.PI * (125 * Math.exp(-t * 3.1)) * t) * Math.exp(-t * 3.0) * 0.88;
    else if (kind === 'riser') out[i] = Math.sin(2 * Math.PI * (160 + p * 980) * t) * p * 0.45;
    else if (kind === 'glitch') out[i] = ((Math.sin(2 * Math.PI * (320 + Math.floor(t * 24) * 140) * t) > 0 ? 1 : -1) * 0.32 + (Math.random() * 2 - 1) * 0.2) * (1 - p);
    else if (kind === 'shutter') out[i] = (t < 0.04 || (t > 0.09 && t < 0.14)) ? (Math.random() * 2 - 1) * 0.65 : 0;
    else if (kind === 'bassdrop') out[i] = Math.sin(2 * Math.PI * (150 * Math.pow(0.22, p)) * t) * Math.exp(-t * 2.2) * 0.9;
  }
  return out;
}

export function generateSynthMusicSamples(style: string, durSec = 8.0, sampleRate = 44100): Float32Array {
  const out = new Float32Array(Math.floor(sampleRate * durSec));
  const bpm = style === 'phonk' ? 140 : style === 'trap' ? 132 : style === 'synthwave' ? 112 : style === 'cinema' ? 84 : 92;
  const beatSec = 60 / bpm;
  const chords = style === 'synthwave'
    ? [[110, 165, 220], [87.3, 130.8, 174.6], [130.8, 196, 261.6], [98, 146.8, 196]]
    : style === 'cinema'
      ? [[65.4, 98, 130.8], [61.7, 92.5, 123.5], [55, 82.4, 110], [73.4, 110, 146.8]]
      : style === 'phonk'
        ? [[73.4, 110, 146.8], [73.4, 110, 146.8], [65.4, 98, 130.8], [69.3, 103.8, 138.6]]
        : [[130.8, 164.8, 196, 246.9], [110, 130.8, 164.8, 196], [87.3, 110, 130.8, 164.8], [98, 123.5, 146.8, 196]];

  for (let i = 0; i < out.length; i++) {
    const t = i / sampleRate;
    const bPos = (t % beatSec) / beatSec;
    const bar = Math.floor(t / (beatSec * 4)) % chords.length;
    const notes = chords[bar];
    let sample = 0;
    for (const f of notes) sample += Math.sin(2 * Math.PI * f * t) * 0.08;
    const step = Math.floor(t / beatSec) % 4;
    if (step === 0 || (style !== 'cinema' && step === 2)) {
      const kt = t % beatSec;
      sample += Math.sin(2 * Math.PI * (120 * Math.exp(-kt * 25) + 38) * kt) * Math.exp(-kt * 10) * (style === 'phonk' ? 0.56 : 0.42);
    }
    if ((step === 1 || step === 3) && style !== 'cinema') {
      const st = t % beatSec;
      sample += (Math.random() * 2 - 1) * Math.exp(-st * 28) * 0.16;
    }
    if (style === 'trap' || style === 'synthwave' || style === 'phonk') {
      const ht = t % (beatSec * 0.5);
      sample += (Math.random() * 2 - 1) * Math.exp(-ht * 70) * 0.08;
    }
    if (style === 'phonk') {
      const cbT = t % (beatSec * 0.5);
      const cbF = [560, 620, 560, 490][Math.floor(t / (beatSec * 0.5)) % 4];
      sample += (Math.sin(2 * Math.PI * cbF * t) + 0.5 * Math.sin(2 * Math.PI * cbF * 1.48 * t)) * Math.exp(-cbT * 14) * 0.15;
    } else if (style === 'synthwave' || style === 'lofi') {
      const arpF = notes[Math.floor(t / (beatSec * 0.5)) % notes.length] * 2;
      sample += Math.sin(2 * Math.PI * arpF * t) * Math.exp(-bPos * 6) * 0.10;
    }
    out[i] = Math.max(-0.95, Math.min(0.95, sample));
  }
  return out;
}

export function samplesToPeaks(samples: Float32Array, bars = 80): number[] {
  const step = Math.max(1, Math.floor(samples.length / bars));
  const peaks: number[] = [];
  for (let i = 0; i < bars; i++) {
    let mx = 0;
    const end = Math.min(samples.length, (i + 1) * step);
    for (let j = i * step; j < end; j += Math.max(1, Math.floor(step / 12))) {
      const v = Math.abs(samples[j]);
      if (v > mx) mx = v;
    }
    peaks.push(mx);
  }
  return peaks;
}

export function samplesToWavBlob(samples: Float32Array, sampleRate = 44100): Blob {
  const len = samples.length * 2;
  const ab = new ArrayBuffer(44 + len);
  const dv = new DataView(ab);
  const wStr = (off: number, s: string) => { for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i)); };
  wStr(0, 'RIFF'); dv.setUint32(4, 36 + len, true); wStr(8, 'WAVE'); wStr(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, sampleRate, true); dv.setUint32(28, sampleRate * 2, true);
  dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  wStr(36, 'data'); dv.setUint32(40, len, true);
  let off = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    dv.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    off += 2;
  }
  return new Blob([ab], { type: 'audio/wav' });
}
