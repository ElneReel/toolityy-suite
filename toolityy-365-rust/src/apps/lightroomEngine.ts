import { applyShadowsHighlights, applyTemperatureAndClarity, applyUnsharpMask } from './gimpEngine';

import { coverScale, mirrorCrop, readCrop, turnCrop, type CropRect } from './photoCrop';

export type FlagStatus = 'none' | 'pick' | 'reject';
export type ColorLabel = 'none' | 'red' | 'yellow' | 'green' | 'blue' | 'purple';

export interface DevelopRecipe {
  exposure: number;    // -2.5 .. +2.5
  contrast: number;    // -100 .. +100
  highlights: number;  // -100 .. +100
  shadows: number;     // -100 .. +100
  whites: number;      // -100 .. +100
  blacks: number;      // -100 .. +100
  temp: number;        // -100 .. +100
  tint: number;        // -100 .. +100
  vibrance: number;    // -100 .. +100
  saturation: number;  // -100 .. +100
  clarity: number;     // -100 .. +100
  sharpen: number;     // 0 .. 100
  vignette: number;    // -100 .. +100 (négatif = assombri, positif = halo clair)
  sepia: number;       // 0 .. 100
  blackAndWhite: boolean;
  rotateDeg: 0 | 90 | 180 | 270;
  flipH: boolean;
  flipV: boolean;
  presetId: string | null;
  /** Fine rotation in degrees and area kept, both applied after the turns and mirrors. Absent: untouched. */
  straighten?: number;
  crop?: CropRect;
}

export interface DevelopPreset {
  id: string;
  name: string;
  category: string;
  recipe: Partial<DevelopRecipe>;
  custom?: boolean;
}

export interface PhotoCatalogRecord {
  path: string;
  name: string;
  ext: string;
  size: number;
  width: number;
  height: number;
  modifiedTs: number;
  camera?: string;
  dateTaken?: string;
  iso?: string;
  fNumber?: string;
  shutter?: string;
  focalLength?: string;
  rating: 0 | 1 | 2 | 3 | 4 | 5;
  flag: FlagStatus;
  color: ColorLabel;
  tags: string[];
  collections: string[];
  recipe: DevelopRecipe;
  updatedAt: string;
}

export interface PhotoCollection {
  id: string;
  name: string;
  color: string;
  createdAt: string;
}

export interface PhotoCatalogState {
  version: number;
  records: Record<string, PhotoCatalogRecord>;
  collections: PhotoCollection[];
  presets: DevelopPreset[];
  lastFolder: string;
}

export interface DevelopSyncMask {
  tone: boolean;
  color: boolean;
  detail: boolean;
  effects: boolean;
  transform: boolean;
}

export interface CatalogFilterOptions {
  search: string;
  minRating: number;
  flag: 'all' | FlagStatus;
  color: 'all' | ColorLabel;
  format: string;
  collectionId: string;
  onlyEdited: boolean;
  sortBy: 'name' | 'date' | 'size' | 'rating' | 'resolution';
  sortDir: 'asc' | 'desc';
}

export const COLOR_LABELS: { id: ColorLabel; label: string; hex: string }[] = [
  { id: 'none', label: 'Aucune', hex: 'transparent' },
  { id: 'red', label: 'Rouge', hex: '#b86554' },
  { id: 'yellow', label: 'Ambre', hex: '#b58547' },
  { id: 'green', label: 'Sauge', hex: '#5e826b' },
  { id: 'blue', label: 'Ardoise', hex: '#557496' },
  { id: 'purple', label: 'Prune', hex: '#876b8c' },
];

export const LIGHTROOM_PRESETS: DevelopPreset[] = [
  { id: 'original', name: 'Original', category: 'Base', recipe: {} },
  {
    id: 'nude_editorial',
    name: 'Nude Éditorial',
    category: 'Atelier',
    recipe: { exposure: 0.15, contrast: 12, highlights: -18, shadows: 22, whites: 8, blacks: -6, temp: 14, tint: 4, vibrance: -12, saturation: -14, clarity: 6, vignette: -12 },
  },
  {
    id: 'pierre_chaude',
    name: 'Pierre Chaude',
    category: 'Atelier',
    recipe: { exposure: 0.1, contrast: 16, highlights: -24, shadows: 18, temp: 22, vibrance: 10, saturation: -6, clarity: 14, sharpen: 18, vignette: -16 },
  },
  {
    id: 'argentique_portra',
    name: 'Argentique Doux',
    category: 'Film',
    recipe: { exposure: 0.2, contrast: -8, highlights: -30, shadows: 28, blacks: 14, temp: 16, tint: 6, vibrance: 18, saturation: -10, sepia: 8, vignette: -14 },
  },
  {
    id: 'cinema_ombre',
    name: 'Cinéma Ombré',
    category: 'Cinéma',
    recipe: { exposure: -0.1, contrast: 28, highlights: -25, shadows: 14, whites: -10, blacks: -18, temp: -12, tint: -4, vibrance: 16, saturation: -12, clarity: 22, vignette: -28 },
  },
  {
    id: 'noir_blanc_leica',
    name: 'N&B Argentique',
    category: 'Monochrome',
    recipe: { blackAndWhite: true, contrast: 32, highlights: -18, shadows: 20, whites: 18, blacks: -16, clarity: 26, sharpen: 24, vignette: -22 },
  },
  {
    id: 'portrait_lumineux',
    name: 'Portrait Lumineux',
    category: 'Portrait',
    recipe: { exposure: 0.28, contrast: 6, highlights: -22, shadows: 34, whites: 12, temp: 10, tint: 6, vibrance: 14, saturation: -4, clarity: -8, sharpen: 12 },
  },
  {
    id: 'paysage_eclat',
    name: 'Paysage Éclatant',
    category: 'Paysage',
    recipe: { contrast: 20, highlights: -36, shadows: 28, whites: 14, blacks: -10, temp: 8, vibrance: 34, saturation: 10, clarity: 24, sharpen: 28 },
  },
];

export function defaultRecipe(): DevelopRecipe {
  return {
    exposure: 0,
    contrast: 0,
    highlights: 0,
    shadows: 0,
    whites: 0,
    blacks: 0,
    temp: 0,
    tint: 0,
    vibrance: 0,
    saturation: 0,
    clarity: 0,
    sharpen: 0,
    vignette: 0,
    sepia: 0,
    blackAndWhite: false,
    rotateDeg: 0,
    flipH: false,
    flipV: false,
    presetId: null,
  };
}

export function normalizeRecipe(raw?: Partial<DevelopRecipe> | null): DevelopRecipe {
  const base = defaultRecipe();
  if (!raw) return base;
  const rot = raw.rotateDeg === 90 || raw.rotateDeg === 180 || raw.rotateDeg === 270 ? raw.rotateDeg : 0;
  return {
    exposure: clampNum(raw.exposure, -2.5, 2.5, 0),
    contrast: clampNum(raw.contrast, -100, 100, 0),
    highlights: clampNum(raw.highlights, -100, 100, 0),
    shadows: clampNum(raw.shadows, -100, 100, 0),
    whites: clampNum(raw.whites, -100, 100, 0),
    blacks: clampNum(raw.blacks, -100, 100, 0),
    temp: clampNum(raw.temp, -100, 100, 0),
    tint: clampNum(raw.tint, -100, 100, 0),
    vibrance: clampNum(raw.vibrance, -100, 100, 0),
    saturation: clampNum(raw.saturation, -100, 100, 0),
    clarity: clampNum(raw.clarity, -100, 100, 0),
    sharpen: clampNum(raw.sharpen, 0, 100, 0),
    vignette: clampNum(raw.vignette, -100, 100, 0),
    sepia: clampNum(raw.sepia, 0, 100, 0),
    blackAndWhite: Boolean(raw.blackAndWhite),
    rotateDeg: rot,
    flipH: Boolean(raw.flipH),
    flipV: Boolean(raw.flipV),
    presetId: raw.presetId ?? null,
    ...framing(raw),
  };
}

/** Only the settings in use, so that recipes made before they existed stay the same. */
function framing(raw: Partial<DevelopRecipe>): Partial<DevelopRecipe> {
  const straighten = clampNum(raw.straighten, -45, 45, 0), crop = readCrop(raw.crop);
  return { ...(Math.abs(straighten) > 0.01 ? { straighten } : {}), ...(crop ? { crop } : {}) };
}

/** A recipe that only keeps the geometry: the photo before its colour settings. */
export function geometryOnly(r: DevelopRecipe): DevelopRecipe {
  return { ...defaultRecipe(), rotateDeg: r.rotateDeg, flipH: r.flipH, flipV: r.flipV, ...framing(r) };
}

/** Quarter turn to the right (1) or to the left (-1); the area kept follows the photo. */
export function turnRecipe(r: DevelopRecipe, dir: 1 | -1) {
  r.rotateDeg = ((r.rotateDeg + 90 * dir + 360) % 360) as DevelopRecipe['rotateDeg'];
  if (r.crop) for (let i = 0; i < (dir === 1 ? 1 : 3); i++) r.crop = turnCrop(r.crop);
}

/** Horizontal mirror of the photo as it is shown. */
export function mirrorRecipe(r: DevelopRecipe) {
  // Flips are applied before the rotation: on a photo turned a quarter, the visible
  // horizontal mirror is the vertical one.
  if (r.rotateDeg === 90 || r.rotateDeg === 270) r.flipV = !r.flipV; else r.flipH = !r.flipH;
  if (r.crop) r.crop = mirrorCrop(r.crop);
  if (r.straighten) r.straighten = -r.straighten;
}

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return Math.max(min, Math.min(max, n));
}

export function hasDevelopPixelEdits(r: DevelopRecipe): boolean {
  return (
    Math.abs(r.exposure) > 0.005 ||
    r.contrast !== 0 ||
    r.highlights !== 0 ||
    r.shadows !== 0 ||
    r.whites !== 0 ||
    r.blacks !== 0 ||
    r.temp !== 0 ||
    r.tint !== 0 ||
    r.vibrance !== 0 ||
    r.saturation !== 0 ||
    r.clarity !== 0 ||
    r.sharpen > 0 ||
    r.vignette !== 0 ||
    r.sepia > 0 ||
    r.blackAndWhite
  );
}

export function hasDevelopEdits(r?: DevelopRecipe | null): boolean {
  if (!r) return false;
  return hasDevelopPixelEdits(r) || r.rotateDeg !== 0 || r.flipH || r.flipV || Boolean(r.straighten) || Boolean(r.crop);
}

export function defaultSyncMask(): DevelopSyncMask {
  return { tone: true, color: true, detail: true, effects: true, transform: false };
}

export function syncRecipeWithMask(target: DevelopRecipe, source: DevelopRecipe, mask: DevelopSyncMask): DevelopRecipe {
  const out: DevelopRecipe = { ...normalizeRecipe(target) };
  const s = normalizeRecipe(source);
  if (mask.tone) {
    out.exposure = s.exposure;
    out.contrast = s.contrast;
    out.highlights = s.highlights;
    out.shadows = s.shadows;
    out.whites = s.whites;
    out.blacks = s.blacks;
  }
  if (mask.color) {
    out.temp = s.temp;
    out.tint = s.tint;
    out.vibrance = s.vibrance;
    out.saturation = s.saturation;
  }
  if (mask.detail) {
    out.clarity = s.clarity;
    out.sharpen = s.sharpen;
  }
  if (mask.effects) {
    out.vignette = s.vignette;
    out.sepia = s.sepia;
    out.blackAndWhite = s.blackAndWhite;
    out.presetId = s.presetId;
  }
  if (mask.transform) {
    out.rotateDeg = s.rotateDeg;
    out.flipH = s.flipH;
    out.flipV = s.flipV;
    delete out.straighten; delete out.crop;
    Object.assign(out, framing(s));
  }
  return out;
}

export function applyPresetToRecipe(preset: DevelopPreset, existing?: DevelopRecipe): DevelopRecipe {
  const geo = existing
    ? { rotateDeg: existing.rotateDeg, flipH: existing.flipH, flipV: existing.flipV, ...framing(existing) }
    : { rotateDeg: 0 as const, flipH: false, flipV: false };
  return {
    ...defaultRecipe(),
    ...preset.recipe,
    ...geo,
    presetId: preset.id === 'original' ? null : preset.id,
  };
}

export function createEmptyCatalog(): PhotoCatalogState {
  return {
    version: 1,
    records: {},
    collections: [
      { id: 'col_client', name: 'Sélection Client', color: '#876b8c', createdAt: new Date().toISOString() },
      { id: 'col_social', name: 'Réseaux & Web', color: '#557496', createdAt: new Date().toISOString() },
    ],
    presets: [],
    lastFolder: '',
  };
}

/**
 * Calcule automatiquement un développement équilibré à partir des percentiles de luminance.
 */
export function computeAutoToneRecipe(rgba: Uint8ClampedArray, base?: DevelopRecipe): DevelopRecipe {
  const hist = new Uint32Array(256);
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let count = 0;
  const step = Math.max(4, Math.floor(rgba.length / 4 / 20000) * 4);
  for (let i = 0; i < rgba.length; i += step) {
    if (rgba[i + 3] === 0) continue;
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
    const l = Math.max(0, Math.min(255, Math.round(0.299 * r + 0.587 * g + 0.114 * b)));
    hist[l]++;
    sumR += r;
    sumG += g;
    sumB += b;
    count++;
  }
  if (!count) return normalizeRecipe(base);

  const percentile = (pct: number) => {
    const target = count * pct;
    let acc = 0;
    for (let i = 0; i < 256; i++) {
      acc += hist[i];
      if (acc >= target) return i;
    }
    return 255;
  };

  const p02 = percentile(0.02);
  const p50 = percentile(0.5);
  const p98 = percentile(0.98);

  const avgR = sumR / count;
  const avgB = sumB / count;
  const avgG = sumG / count;

  const out = normalizeRecipe(base);
  // Target midtone around 124
  const expShift = Math.max(-1.2, Math.min(1.2, ((124 - p50) / 140) * 1.1));
  out.exposure = Math.round(expShift * 20) / 20;
  out.blacks = p02 > 18 ? -Math.min(35, Math.round((p02 - 12) * 0.7)) : 0;
  out.whites = p98 < 238 ? Math.min(38, Math.round((245 - p98) * 0.75)) : 0;
  out.highlights = p98 > 246 ? -24 : -10;
  out.shadows = p02 < 24 && p50 < 115 ? 24 : 12;
  out.contrast = p98 - p02 < 170 ? 18 : 10;
  out.vibrance = 16;
  out.clarity = 8;
  // Subtle neutral white-balance nudge if strong color cast
  if (Math.abs(avgR - avgB) > 18) {
    out.temp = Math.max(-24, Math.min(24, Math.round((avgB - avgR) * 0.25)));
  }
  if (avgG - (avgR + avgB) * 0.5 > 16) {
    out.tint = 8;
  }
  return out;
}

/**
 * Pipeline Lightroom pixel-exact non destructif :
 * 1) Température / Clarté locale / Ombres & Hautes lumières (via gimpEngine)
 * 2) Exposition EV + Contraste courbe en S + Blancs/Noirs + Teinte (vert/magenta)
 * 3) Vibrance + Saturation + N&B / Sépia
 * 4) Netteté (Unsharp Mask) + Vignettage optique lisse
 */
export function applyDevelopRecipeToPixels(
  srcData: Uint8ClampedArray,
  width: number,
  height: number,
  rawRecipe: DevelopRecipe
): Uint8ClampedArray {
  const r = normalizeRecipe(rawRecipe);
  if (!hasDevelopPixelEdits(r)) return new Uint8ClampedArray(srcData);
  // Radii are defined for the 1400 px preview: scale them so the export looks the same.
  const radiusScale = Math.max(width, height) / 1400;

  let buf: Uint8ClampedArray = new Uint8ClampedArray(srcData);

  // 1. Local clarity + Temperature via existing gimpEngine
  if (r.temp !== 0 || r.clarity !== 0) {
    buf = new Uint8ClampedArray(
      applyTemperatureAndClarity(buf, width, height, r.temp * 0.65, 0, r.clarity * 0.75, null, 3 * radiusScale)
    );
  }

  // 2. Shadows & Highlights recovery
  if (r.shadows !== 0 || r.highlights !== 0) {
    buf = new Uint8ClampedArray(applyShadowsHighlights(buf, r.shadows * 0.8, -r.highlights * 0.8, null));
  }

  // 3. Fast LUT / single pass for EV exposure, Contrast, Whites, Blacks, Tint, Saturation, Vibrance, Sepia, B&W
  const expMult = Math.pow(2, r.exposure);
  const contrastFactor = r.contrast >= 0 ? 1 + (r.contrast / 100) * 0.9 : 1 + (r.contrast / 100) * 0.55;
  const blackFloor = -r.blacks * 0.28;
  const whiteTop = 255 - r.whites * 0.35;
  const span = Math.max(24, whiteTop - blackFloor);
  const tintShift = r.tint * 0.45;
  const satScale = 1 + r.saturation / 100;
  const vibAmt = r.vibrance / 100;
  const sepiaPct = r.sepia / 100;

  for (let i = 0; i < buf.length; i += 4) {
    if (buf[i + 3] === 0) continue;
    let cr = buf[i] * expMult;
    let cg = buf[i + 1] * expMult - tintShift;
    let cb = buf[i + 2] * expMult + tintShift * 0.4;

    // Whites / Blacks tonal remap
    if (r.blacks !== 0 || r.whites !== 0) {
      cr = ((cr - blackFloor) / span) * 255;
      cg = ((cg - blackFloor) / span) * 255;
      cb = ((cb - blackFloor) / span) * 255;
    }

    // Contrast around midgray 128
    if (r.contrast !== 0) {
      cr = (cr - 128) * contrastFactor + 128;
      cg = (cg - 128) * contrastFactor + 128;
      cb = (cb - 128) * contrastFactor + 128;
    }

    // Vibrance (protects saturated pixels & skin) + Saturation
    if (r.vibrance !== 0 || r.saturation !== 0) {
      const mx = Math.max(cr, cg, cb);
      const mn = Math.min(cr, cg, cb);
      const luma = 0.299 * cr + 0.587 * cg + 0.114 * cb;
      const chroma = (mx - mn) / 255;
      if (r.vibrance !== 0) {
        const vFactor = 1 + vibAmt * (1 - chroma) * 0.9;
        cr = luma + (cr - luma) * vFactor;
        cg = luma + (cg - luma) * vFactor;
        cb = luma + (cb - luma) * vFactor;
      }
      if (r.saturation !== 0) {
        cr = luma + (cr - luma) * satScale;
        cg = luma + (cg - luma) * satScale;
        cb = luma + (cb - luma) * satScale;
      }
    }

    // Monochrome / B&W
    if (r.blackAndWhite) {
      const bw = 0.26 * cr + 0.62 * cg + 0.12 * cb;
      cr = bw;
      cg = bw;
      cb = bw;
    }

    // Subtle Sepia toning
    if (sepiaPct > 0) {
      const sr = 0.393 * cr + 0.769 * cg + 0.189 * cb;
      const sg = 0.349 * cr + 0.686 * cg + 0.168 * cb;
      const sb = 0.272 * cr + 0.534 * cg + 0.131 * cb;
      cr = cr + (sr - cr) * sepiaPct;
      cg = cg + (sg - cg) * sepiaPct;
      cb = cb + (sb - cb) * sepiaPct;
    }

    buf[i] = cr < 0 ? 0 : cr > 255 ? 255 : Math.round(cr);
    buf[i + 1] = cg < 0 ? 0 : cg > 255 ? 255 : Math.round(cg);
    buf[i + 2] = cb < 0 ? 0 : cb > 255 ? 255 : Math.round(cb);
  }

  // 4. Sharpen (Unsharp Mask)
  if (r.sharpen > 0 && width >= 4 && height >= 4) {
    buf = new Uint8ClampedArray(applyUnsharpMask(buf, width, height, (r.sharpen / 100) * 1.4, 1.4 * radiusScale));
  }

  // 5. Optical vignette (smooth elliptical falloff)
  if (r.vignette !== 0 && width > 1 && height > 1) {
    const cx = width * 0.5;
    const cy = height * 0.5;
    const maxR2 = cx * cx + cy * cy;
    const strength = (r.vignette / 100) * 0.85;
    for (let y = 0; y < height; y++) {
      const dy = y - cy;
      const dy2 = dy * dy;
      for (let x = 0; x < width; x++) {
        const dx = x - cx;
        const d2 = (dx * dx + dy2) / maxR2;
        if (d2 <= 0.14) continue;
        const t = Math.max(0, Math.min(1, (d2 - 0.14) / 0.86));
        const falloff = t * t * Math.abs(strength);
        const idx = (y * width + x) * 4;
        if (strength < 0) {
          const factor = Math.max(0.08, 1 - falloff);
          buf[idx] = Math.round(buf[idx] * factor);
          buf[idx + 1] = Math.round(buf[idx + 1] * factor);
          buf[idx + 2] = Math.round(buf[idx + 2] * factor);
        } else {
          buf[idx] = Math.min(255, Math.round(buf[idx] + (255 - buf[idx]) * falloff));
          buf[idx + 1] = Math.min(255, Math.round(buf[idx + 1] + (255 - buf[idx + 1]) * falloff));
          buf[idx + 2] = Math.min(255, Math.round(buf[idx + 2] + (255 - buf[idx + 2]) * falloff));
        }
      }
    }
  }

  return buf;
}

export interface RenderDevelopedOptions {
  maxEdge?: number;
  exactWidth?: number;
  exactHeight?: number;
  scalePct?: number;
  watermarkText?: string;
  watermarkPos?: 'br' | 'bl' | 'center';
  watermarkOpacity?: number;
  /** Colour painted under transparent areas, for formats without alpha (JPEG, BMP, PDF). */
  background?: string;
}

export function renderDevelopedCanvas(
  source: HTMLCanvasElement | HTMLImageElement,
  rawRecipe: DevelopRecipe,
  opts: RenderDevelopedOptions = {}
): HTMLCanvasElement {
  const r = normalizeRecipe(rawRecipe);
  const srcW = source instanceof HTMLCanvasElement ? source.width : source.naturalWidth;
  const srcH = source instanceof HTMLCanvasElement ? source.height : source.naturalHeight;
  const rot90 = r.rotateDeg === 90 || r.rotateDeg === 270;
  // The whole photo once turned, then the part of it that is kept.
  const frameW = rot90 ? srcH : srcW, frameH = rot90 ? srcW : srcH, crop = r.crop;
  const keptW = crop ? Math.max(1, Math.round(frameW * crop.w)) : frameW, keptH = crop ? Math.max(1, Math.round(frameH * crop.h)) : frameH;
  let tw = keptW;
  let th = keptH;

  if (opts.exactWidth && opts.exactHeight && opts.exactWidth > 0 && opts.exactHeight > 0) {
    tw = Math.round(opts.exactWidth);
    th = Math.round(opts.exactHeight);
  } else if (opts.scalePct && opts.scalePct > 0 && opts.scalePct !== 100) {
    tw = Math.max(1, Math.round((tw * opts.scalePct) / 100));
    th = Math.max(1, Math.round((th * opts.scalePct) / 100));
  } else if (opts.maxEdge && opts.maxEdge > 0 && Math.max(tw, th) > opts.maxEdge) {
    const ratio = opts.maxEdge / Math.max(tw, th);
    tw = Math.max(1, Math.round(tw * ratio));
    th = Math.max(1, Math.round(th * ratio));
  }

  const out = document.createElement('canvas');
  out.width = tw;
  out.height = th;
  const ctx = out.getContext('2d')!;
  ctx.save();
  ctx.imageSmoothingQuality = 'high';
  if (crop || r.straighten) {
    ctx.scale(tw / keptW, th / keptH);
    ctx.translate(frameW / 2 - (crop ? crop.x * frameW : 0), frameH / 2 - (crop ? crop.y * frameH : 0));
    if (r.straighten) {
      const k = coverScale(frameW, frameH, r.straighten);
      ctx.rotate((r.straighten * Math.PI) / 180);
      ctx.scale(k, k);
    }
  } else ctx.translate(tw / 2, th / 2);
  if (r.rotateDeg) ctx.rotate((r.rotateDeg * Math.PI) / 180);
  ctx.scale(r.flipH ? -1 : 1, r.flipV ? -1 : 1);
  const whole = Boolean(crop || r.straighten);
  const drawW = whole ? srcW : rot90 ? th : tw;
  const drawH = whole ? srcH : rot90 ? tw : th;
  ctx.drawImage(source, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();

  if (hasDevelopPixelEdits(r)) {
    const imgData = ctx.getImageData(0, 0, tw, th);
    const edited = applyDevelopRecipeToPixels(imgData.data, tw, th, r);
    ctx.putImageData(new ImageData(new Uint8ClampedArray(edited), tw, th), 0, 0);
  }

  if (opts.background) {
    ctx.save();
    ctx.globalCompositeOperation = 'destination-over';
    ctx.fillStyle = opts.background;
    ctx.fillRect(0, 0, tw, th);
    ctx.restore();
  }

  const wm = (opts.watermarkText || '').trim();
  if (wm) {
    const pad = Math.max(12, Math.round(Math.min(tw, th) * 0.032));
    const fontSize = Math.max(13, Math.round(Math.min(tw, th) * 0.035));
    ctx.save();
    ctx.globalAlpha = Math.max(0.1, Math.min(1, opts.watermarkOpacity ?? 0.68));
    ctx.font = `600 ${fontSize}px "Segoe UI", system-ui, sans-serif`;
    ctx.shadowColor = 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = 6;
    ctx.fillStyle = '#ffffff';
    if (opts.watermarkPos === 'center') {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(wm, tw / 2, th / 2);
    } else if (opts.watermarkPos === 'bl') {
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(wm, pad, th - pad);
    } else {
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.fillText(wm, tw - pad, th - pad);
    }
    ctx.restore();
  }

  return out;
}

export function filterAndSortCatalog(
  items: PhotoCatalogRecord[],
  opts: CatalogFilterOptions
): PhotoCatalogRecord[] {
  const q = opts.search.trim().toLowerCase();
  const filtered = items.filter((item) => {
    if (q) {
      const hay = `${item.name} ${item.camera || ''} ${item.tags.join(' ')} ${item.ext}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (opts.minRating > 0 && item.rating < opts.minRating) return false;
    if (opts.flag !== 'all' && item.flag !== opts.flag) return false;
    if (opts.color !== 'all' && item.color !== opts.color) return false;
    if (opts.onlyEdited && !hasDevelopEdits(item.recipe)) return false;
    if (opts.format !== 'all') {
      const ext = item.ext.toLowerCase();
      if (opts.format === 'jpg' && ext !== 'jpg' && ext !== 'jpeg') return false;
      else if (opts.format === 'tiff' && ext !== 'tif' && ext !== 'tiff') return false;
      else if (opts.format === 'raw' && !['cr2', 'cr3', 'nef', 'arw', 'dng', 'raf', 'orf', 'rw2', 'pef', 'srw'].includes(ext)) return false;
      else if (!['jpg', 'tiff', 'raw'].includes(opts.format) && ext !== opts.format) return false;
    }
    if (opts.collectionId === 'picks' && item.flag !== 'pick') return false;
    else if (opts.collectionId === 'rejected' && item.flag !== 'reject') return false;
    else if (opts.collectionId === 'edited' && !hasDevelopEdits(item.recipe)) return false;
    else if (opts.collectionId === 'starred' && item.rating < 1) return false;
    else if (
      opts.collectionId !== 'all' &&
      !['picks', 'rejected', 'edited', 'starred'].includes(opts.collectionId) &&
      !item.collections.includes(opts.collectionId)
    ) {
      return false;
    }
    return true;
  });

  const dir = opts.sortDir === 'desc' ? -1 : 1;
  filtered.sort((a, b) => {
    let cmp = 0;
    switch (opts.sortBy) {
      case 'date':
        cmp = (a.modifiedTs || 0) - (b.modifiedTs || 0);
        break;
      case 'size':
        cmp = (a.size || 0) - (b.size || 0);
        break;
      case 'rating':
        cmp = a.rating - b.rating;
        break;
      case 'resolution':
        cmp = (a.width * a.height) - (b.width * b.height);
        break;
      case 'name':
      default:
        cmp = a.name.toLowerCase().localeCompare(b.name.toLowerCase(), 'fr');
        break;
    }
    return cmp !== 0 ? cmp * dir : a.name.toLowerCase().localeCompare(b.name.toLowerCase(), 'fr');
  });

  return filtered;
}

export function formatBatchOutputName(
  template: string,
  origName: string,
  indexOneBased: number,
  targetExt: string,
  presetName?: string
): string {
  const base = origName.replace(/\.[^.]+$/, '') || 'photo';
  const extClean = targetExt.replace(/^\./, '').toLowerCase() || 'jpg';
  const now = new Date();
  const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const idx3 = String(indexOneBased).padStart(3, '0');
  const rawTpl = (template || '{name}_retouche').trim() || '{name}';
  const replaced = rawTpl
    .replace(/\{name\}/gi, () => base)
    .replace(/\{index3\}/gi, idx3)
    .replace(/\{index\}/gi, String(indexOneBased))
    .replace(/\{date\}/gi, dateStr)
    .replace(/\{preset\}/gi, () => (presetName || 'custom').replace(/\s+/g, '-').toLowerCase());
  const sanitized = replaced.replace(/[\\/:*?"<>|]/g, '_').replace(/\.+$/, '') || `${base}_${idx3}`;
  return `${sanitized}.${extClean}`;
}

/** Returns `name`, or `name_1`, `name_2`… when it is taken, and reserves the result. Case-insensitive. */
export function reserveFreeName(name: string, taken: Set<string>): string {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  let candidate = name;
  for (let i = 1; taken.has(candidate.toLowerCase()); i++) candidate = `${stem}_${i}${ext}`;
  taken.add(candidate.toLowerCase());
  return candidate;
}

export function bytesToBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  // Multiple of 3 so that each piece encodes without padding.
  for (let i = 0; i < bytes.length; i += 30000) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 30000))));
  }
  return parts.join('');
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Uncompressed BMP (24 bits), TGA (32 bits) or TIFF (RGB, or RGBA when needed). */
export function encodeUncompressedImage(
  format: 'bmp' | 'tga' | 'tiff',
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): Uint8Array {
  const px = width * height;
  if (format === 'bmp') {
    const stride = Math.ceil((width * 3) / 4) * 4;
    const out = new Uint8Array(54 + stride * height);
    const v = new DataView(out.buffer);
    out[0] = 0x42; out[1] = 0x4d;
    v.setUint32(2, out.length, true);
    v.setUint32(10, 54, true);
    v.setUint32(14, 40, true);
    v.setInt32(18, width, true);
    v.setInt32(22, height, true);
    v.setUint16(26, 1, true);
    v.setUint16(28, 24, true);
    v.setUint32(34, stride * height, true);
    for (let y = 0; y < height; y++) {
      let o = 54 + (height - 1 - y) * stride;
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        out[o++] = rgba[i + 2]; out[o++] = rgba[i + 1]; out[o++] = rgba[i];
      }
    }
    return out;
  }
  if (format === 'tga') {
    const out = new Uint8Array(18 + px * 4);
    const v = new DataView(out.buffer);
    out[2] = 2;
    v.setUint16(12, width, true);
    v.setUint16(14, height, true);
    out[16] = 32;
    out[17] = 0x28; // top-left origin, 8 alpha bits
    for (let i = 0, o = 18; i < px * 4; i += 4) {
      out[o++] = rgba[i + 2]; out[o++] = rgba[i + 1]; out[o++] = rgba[i]; out[o++] = rgba[i + 3];
    }
    return out;
  }
  let opaque = true;
  for (let i = 3; i < px * 4 && opaque; i += 4) opaque = rgba[i] === 255;
  const spp = opaque ? 3 : 4;
  const tags: [number, number, number, number][] = [
    [256, 4, 1, width], [257, 4, 1, height], [258, 3, spp, 0], [259, 3, 1, 1], [262, 3, 1, 2],
    [273, 4, 1, 0], [277, 3, 1, spp], [278, 4, 1, height], [279, 4, 1, px * spp],
  ];
  if (!opaque) tags.push([338, 3, 1, 2]);
  const bpsOff = 8 + 2 + tags.length * 12 + 4;
  const dataOff = bpsOff + spp * 2;
  tags[2][3] = bpsOff;
  tags[5][3] = dataOff;
  const out = new Uint8Array(dataOff + px * spp);
  const v = new DataView(out.buffer);
  out[0] = 0x49; out[1] = 0x49;
  v.setUint16(2, 42, true);
  v.setUint32(4, 8, true);
  v.setUint16(8, tags.length, true);
  tags.forEach(([tag, type, count, value], n) => {
    const e = 10 + n * 12;
    v.setUint16(e, tag, true);
    v.setUint16(e + 2, type, true);
    v.setUint32(e + 4, count, true);
    v.setUint32(e + 8, value, true);
  });
  for (let c = 0; c < spp; c++) v.setUint16(bpsOff + c * 2, 8, true);
  for (let i = 0, o = dataOff; i < px * 4; i += 4) {
    out[o++] = rgba[i]; out[o++] = rgba[i + 1]; out[o++] = rgba[i + 2];
    if (!opaque) out[o++] = rgba[i + 3];
  }
  return out;
}

/** Position of the orientation value and of the "next IFD" pointer in a TIFF header (EXIF or RAW file). */
function readTiffHead(b: Uint8Array, start: number): { le: boolean; orientationAt: number; nextIfdAt: number } | null {
  if (start + 8 > b.length) return null;
  const le = b[start] === 0x49 && b[start + 1] === 0x49;
  if (!le && !(b[start] === 0x4d && b[start + 1] === 0x4d)) return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const ifd = start + v.getUint32(start + 4, le);
  if (ifd + 2 > b.length) return null;
  const count = v.getUint16(ifd, le);
  const nextIfdAt = ifd + 2 + count * 12;
  if (nextIfdAt + 4 > b.length) return null;
  let orientationAt = -1;
  for (let i = 0; i < count; i++) {
    const e = ifd + 2 + i * 12;
    if (v.getUint16(e, le) === 0x0112) orientationAt = e + 8;
  }
  return { le, orientationAt, nextIfdAt };
}

/**
 * EXIF segment of a JPEG, ready for a re-encoded copy: orientation reset (the pixels are already
 * upright) and embedded thumbnail unlinked (it would show the unedited picture).
 */
export function extractJpegExif(jpeg: Uint8Array): Uint8Array | null {
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return null;
  let p = 2;
  while (p + 4 <= jpeg.length && jpeg[p] === 0xff && jpeg[p + 1] !== 0xda && jpeg[p + 1] !== 0xd9) {
    const len = (jpeg[p + 2] << 8) | jpeg[p + 3];
    if (len < 2 || p + 2 + len > jpeg.length) return null;
    const isExif = jpeg[p + 1] === 0xe1 && jpeg[p + 4] === 0x45 && jpeg[p + 5] === 0x78 && jpeg[p + 6] === 0x69 && jpeg[p + 7] === 0x66;
    if (isExif) {
      const seg = jpeg.slice(p, p + 2 + len);
      const head = readTiffHead(seg, 10);
      if (!head) return null;
      const v = new DataView(seg.buffer);
      if (head.orientationAt >= 0) v.setUint16(head.orientationAt, 1, head.le);
      v.setUint32(head.nextIfdAt, 0, head.le);
      return seg;
    }
    p += 2 + len;
  }
  return null;
}

export function insertJpegExif(jpeg: Uint8Array, segment: Uint8Array): Uint8Array {
  const out = new Uint8Array(jpeg.length + segment.length);
  out.set(jpeg.subarray(0, 2), 0);
  out.set(segment, 2);
  out.set(jpeg.subarray(2), 2 + segment.length);
  return out;
}

/** Walks one JPEG stream from its SOI marker. */
function walkJpeg(b: Uint8Array, start: number): { end: number; pixels: number; hasExif: boolean } | null {
  let p = start + 2, pixels = 0, hasExif = false;
  while (p + 4 <= b.length) {
    if (b[p] !== 0xff) return null;
    const m = b[p + 1];
    if (m === 0xff) { p++; continue; }
    if (m === 0xd9) return { end: p + 2, pixels, hasExif };
    if (m < 0xc0 || (m >= 0xd0 && m <= 0xd8)) return null;
    const len = (b[p + 2] << 8) | b[p + 3];
    if (len < 2) return null;
    // Baseline, extended or progressive only: a lossless SOF3 is the raw data itself.
    if (m === 0xc0 || m === 0xc1 || m === 0xc2) pixels = ((b[p + 5] << 8) | b[p + 6]) * ((b[p + 7] << 8) | b[p + 8]);
    if (m === 0xe1 && b[p + 4] === 0x45 && b[p + 5] === 0x78) hasExif = true;
    p += 2 + len;
    if (m !== 0xda) continue;
    for (;;) {
      p = b.indexOf(0xff, p);
      if (p < 0 || p + 1 >= b.length) return null;
      const n = b[p + 1];
      if (n === 0 || (n >= 0xd0 && n <= 0xd7)) { p += 2; continue; }
      break;
    }
  }
  return null;
}

/** Largest JPEG preview stored by the camera inside a RAW file, or null. */
export function extractRawPreview(raw: Uint8Array): Uint8Array | null {
  let best: { start: number; end: number; pixels: number; hasExif: boolean } | null = null;
  let p = 0;
  while ((p = raw.indexOf(0xff, p)) >= 0 && p + 3 < raw.length) {
    const found = raw[p + 1] === 0xd8 && raw[p + 2] === 0xff ? walkJpeg(raw, p) : null;
    if (!found) { p++; continue; }
    if (found.pixels > (best?.pixels ?? 0)) best = { start: p, ...found };
    p = found.end;
  }
  if (!best) return null;
  const jpeg = raw.slice(best.start, best.end);
  const head = best.hasExif ? null : readTiffHead(raw, 0);
  const orientation = head && head.orientationAt >= 0
    ? new DataView(raw.buffer, raw.byteOffset).getUint16(head.orientationAt, head.le)
    : 1;
  if (orientation < 2 || orientation > 8) return jpeg;
  // The preview does not carry the rotation: add it so that the browser turns the picture.
  const exif = new Uint8Array([
    0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x49, 0x49, 42, 0, 8, 0, 0, 0,
    1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, orientation, 0, 0, 0, 0, 0, 0, 0,
  ]);
  return insertJpegExif(jpeg, exif);
}

export function computeCatalogStats(records: PhotoCatalogRecord[]): {
  total: number;
  picks: number;
  rejected: number;
  edited: number;
  starred: number;
  totalBytes: number;
} {
  let picks = 0, rejected = 0, edited = 0, starred = 0, totalBytes = 0;
  for (const r of records) {
    if (r.flag === 'pick') picks++;
    if (r.flag === 'reject') rejected++;
    if (hasDevelopEdits(r.recipe)) edited++;
    if (r.rating > 0) starred++;
    totalBytes += r.size || 0;
  }
  return { total: records.length, picks, rejected, edited, starred, totalBytes };
}
