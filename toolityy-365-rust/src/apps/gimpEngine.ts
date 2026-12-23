/**
 * Moteur de traitement d'image côté client inspiré de GIMP (GNU Image Manipulation Program — Open Source).
 * Opérations pixel-à-pixel, masques de sélection, histogramme, niveaux, courbes, balance des couleurs et convolutions.
 */

export interface SelectionMask {
  width: number;
  height: number;
  /** 0 = non sélectionné, 255 = totalement sélectionné */
  data: Uint8Array;
}

export interface HistogramData {
  r: Uint32Array;
  g: Uint32Array;
  b: Uint32Array;
  luma: Uint32Array;
  max: number;
}

function clamp255(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}

/**
 * Fusionne un buffer modifié (`after`) dans le buffer d'origine (`before`) en respectant un masque de sélection.
 */
export function applyMaskClippedEdit(
  before: Uint8ClampedArray,
  after: Uint8ClampedArray,
  mask?: SelectionMask | null
): Uint8ClampedArray {
  if (!mask) {
    return after;
  }
  const out = new Uint8ClampedArray(before.length);
  const m = mask.data;
  const pxCount = Math.min(m.length, before.length >> 2);
  for (let p = 0; p < pxCount; p++) {
    const a = m[p] / 255;
    const i = p * 4;
    if (a <= 0) {
      out[i] = before[i];
      out[i + 1] = before[i + 1];
      out[i + 2] = before[i + 2];
      out[i + 3] = before[i + 3];
    } else if (a >= 1) {
      out[i] = after[i];
      out[i + 1] = after[i + 1];
      out[i + 2] = after[i + 2];
      out[i + 3] = after[i + 3];
    } else {
      // Weight colours by alpha: a transparent pixel has no colour to contribute.
      const wb = (1 - a) * before[i + 3];
      const wa = a * after[i + 3];
      const sum = wb + wa;
      if (sum <= 0) continue;
      out[i] = Math.round((before[i] * wb + after[i] * wa) / sum);
      out[i + 1] = Math.round((before[i + 1] * wb + after[i + 1] * wa) / sum);
      out[i + 2] = Math.round((before[i + 2] * wb + after[i + 2] * wa) / sum);
      out[i + 3] = Math.round(sum);
    }
  }
  return out;
}

/**
 * Convertit une sélection du repère d'un calque vers un autre repère : le pixel (x, y)
 * du résultat vaut le pixel (x + dx, y + dy) de la source, 0 en dehors.
 */
export function shiftSelection(mask: SelectionMask, dx: number, dy: number, width: number, height: number): SelectionMask {
  if (dx === 0 && dy === 0 && width === mask.width && height === mask.height) return mask;
  const data = new Uint8Array(width * height);
  const x0 = Math.max(0, -dx), x1 = Math.min(width, mask.width - dx);
  if (x1 > x0) {
    for (let y = Math.max(0, -dy); y < Math.min(height, mask.height - dy); y++) {
      const row = (y + dy) * mask.width;
      data.set(mask.data.subarray(row + x0 + dx, row + x1 + dx), y * width + x0);
    }
  }
  return { width, height, data };
}

/** Plus petit rectangle contenant les pixels non transparents, ou null si tout est vide. */
export function getAlphaBounds(
  data: Uint8ClampedArray,
  width: number,
  height: number
): { x: number; y: number; w: number; h: number } | null {
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] === 0) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return maxX < 0 ? null : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

/** Remplissage par diffusion ; la couleur est composée au-dessus des pixels selon `opacity` (0..1). */
export function applyFloodFill(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  startX: number,
  startY: number,
  color: [number, number, number],
  opacity: number,
  tolerance: number
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(data);
  const sx = Math.floor(startX), sy = Math.floor(startY);
  if (sx < 0 || sy < 0 || sx >= width || sy >= height) return out;
  const i0 = (sy * width + sx) * 4;
  const visited = new Uint8Array(width * height);
  const stack = [sy * width + sx];
  while (stack.length) {
    const p = stack.pop()!;
    if (visited[p]) continue;
    visited[p] = 1;
    const i = p * 4;
    let near = true;
    for (let c = 0; c < 4; c++) if (Math.abs(data[i + c] - data[i0 + c]) > tolerance) near = false;
    if (!near) continue;
    const ab = (data[i + 3] / 255) * (1 - opacity);
    const ao = opacity + ab;
    if (ao > 0) {
      for (let c = 0; c < 3; c++) out[i + c] = Math.round((color[c] * opacity + data[i + c] * ab) / ao);
      out[i + 3] = Math.round(ao * 255);
    }
    const x = p % width, y = (p / width) | 0;
    if (x > 0 && !visited[p - 1]) stack.push(p - 1);
    if (x < width - 1 && !visited[p + 1]) stack.push(p + 1);
    if (y > 0 && !visited[p - width]) stack.push(p - width);
    if (y < height - 1 && !visited[p + width]) stack.push(p + width);
  }
  return out;
}

// ==========================================
// 1. MOTEUR DE SÉLECTIONS (GIMP)
// ==========================================

export function createRectSelection(
  width: number,
  height: number,
  rx: number,
  ry: number,
  rw: number,
  rh: number
): SelectionMask {
  const data = new Uint8Array(width * height);
  const x0 = Math.max(0, Math.floor(Math.min(rx, rx + rw)));
  const y0 = Math.max(0, Math.floor(Math.min(ry, ry + rh)));
  const x1 = Math.min(width, Math.ceil(Math.max(rx, rx + rw)));
  const y1 = Math.min(height, Math.ceil(Math.max(ry, ry + rh)));
  for (let y = y0; y < y1; y++) {
    data.fill(255, y * width + x0, y * width + x1);
  }
  return { width, height, data };
}

export function createEllipseSelection(
  width: number,
  height: number,
  rx: number,
  ry: number,
  rw: number,
  rh: number
): SelectionMask {
  const data = new Uint8Array(width * height);
  const x0 = Math.max(0, Math.floor(Math.min(rx, rx + rw)));
  const y0 = Math.max(0, Math.floor(Math.min(ry, ry + rh)));
  const x1 = Math.min(width, Math.ceil(Math.max(rx, rx + rw)));
  const y1 = Math.min(height, Math.ceil(Math.max(ry, ry + rh)));
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const radX = Math.max(1, (x1 - x0) / 2);
  const radY = Math.max(1, (y1 - y0) / 2);
  for (let y = y0; y < y1; y++) {
    const dy = (y + 0.5 - cy) / radY;
    const dy2 = dy * dy;
    if (dy2 > 1) continue;
    for (let x = x0; x < x1; x++) {
      const dx = (x + 0.5 - cx) / radX;
      if (dx * dx + dy2 <= 1) {
        data[y * width + x] = 255;
      }
    }
  }
  return { width, height, data };
}

export function createLassoSelection(
  width: number,
  height: number,
  points: { x: number; y: number }[]
): SelectionMask {
  const data = new Uint8Array(width * height);
  if (points.length < 3) return { width, height, data };
  let minY = height, maxY = 0;
  for (const pt of points) {
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }
  const yStart = Math.max(0, Math.floor(minY));
  const yEnd = Math.min(height - 1, Math.ceil(maxY));
  const n = points.length;
  for (let y = yStart; y <= yEnd; y++) {
    const sy = y + 0.5;
    const xs: number[] = [];
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const yi = points[i].y, yj = points[j].y;
      if ((yi > sy) !== (yj > sy)) {
        const xi = points[i].x, xj = points[j].x;
        xs.push(xi + ((sy - yi) * (xj - xi)) / (yj - yi));
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const x0 = Math.max(0, Math.floor(xs[k]));
      const x1 = Math.min(width, Math.ceil(xs[k + 1]));
      if (x1 > x0) data.fill(255, y * width + x0, y * width + x1);
    }
  }
  return { width, height, data };
}

export function createFuzzySelection(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  startX: number,
  startY: number,
  tolerance: number
): SelectionMask {
  const data = new Uint8Array(width * height);
  const sx = Math.floor(startX), sy = Math.floor(startY);
  if (sx < 0 || sy < 0 || sx >= width || sy >= height) return { width, height, data };
  const idx0 = (sy * width + sx) * 4;
  const tr = pixels[idx0], tg = pixels[idx0 + 1], tb = pixels[idx0 + 2], ta = pixels[idx0 + 3];
  const visited = new Uint8Array(width * height);
  const stack = [sy * width + sx];
  const maxDist = tolerance * 3;
  while (stack.length) {
    const p = stack.pop()!;
    if (visited[p]) continue;
    visited[p] = 1;
    const i = p * 4;
    const dist =
      Math.abs(pixels[i] - tr) +
      Math.abs(pixels[i + 1] - tg) +
      Math.abs(pixels[i + 2] - tb) +
      Math.abs(pixels[i + 3] - ta);
    if (dist <= maxDist) {
      data[p] = 255;
      const x = p % width, y = (p / width) | 0;
      if (x > 0 && !visited[p - 1]) stack.push(p - 1);
      if (x < width - 1 && !visited[p + 1]) stack.push(p + 1);
      if (y > 0 && !visited[p - width]) stack.push(p - width);
      if (y < height - 1 && !visited[p + width]) stack.push(p + width);
    }
  }
  return { width, height, data };
}

export function createColorSelection(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  targetR: number,
  targetG: number,
  targetB: number,
  tolerance: number
): SelectionMask {
  const data = new Uint8Array(width * height);
  const maxDist = tolerance * 3;
  const total = width * height;
  for (let p = 0; p < total; p++) {
    const i = p * 4;
    if (pixels[i + 3] === 0) continue;
    const dist =
      Math.abs(pixels[i] - targetR) +
      Math.abs(pixels[i + 1] - targetG) +
      Math.abs(pixels[i + 2] - targetB);
    if (dist <= maxDist) data[p] = 255;
  }
  return { width, height, data };
}

export function invertSelection(mask: SelectionMask): SelectionMask {
  const out = new Uint8Array(mask.data.length);
  for (let i = 0; i < mask.data.length; i++) {
    out[i] = 255 - mask.data[i];
  }
  return { width: mask.width, height: mask.height, data: out };
}

export function featherSelection(mask: SelectionMask, radius: number): SelectionMask {
  const r = Math.max(1, Math.min(40, Math.round(radius)));
  const w = mask.width, h = mask.height;
  const temp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  const win = r * 2 + 1;
  // Passe horizontale
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let k = -r; k <= r; k++) {
      sum += mask.data[row + Math.max(0, Math.min(w - 1, k))];
    }
    for (let x = 0; x < w; x++) {
      temp[row + x] = (sum / win) | 0;
      const addX = Math.min(w - 1, x + r + 1);
      const subX = Math.max(0, x - r);
      sum += mask.data[row + addX] - mask.data[row + subX];
    }
  }
  // Passe verticale
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let k = -r; k <= r; k++) {
      sum += temp[Math.max(0, Math.min(h - 1, k)) * w + x];
    }
    for (let y = 0; y < h; y++) {
      out[y * w + x] = (sum / win) | 0;
      const addY = Math.min(h - 1, y + r + 1);
      const subY = Math.max(0, y - r);
      sum += temp[addY * w + x] - temp[subY * w + x];
    }
  }
  return { width: w, height: h, data: out };
}

export function getSelectionBounds(mask: SelectionMask): { x: number; y: number; w: number; h: number } | null {
  let minX = mask.width, minY = mask.height, maxX = -1, maxY = -1;
  for (let y = 0; y < mask.height; y++) {
    const row = y * mask.width;
    for (let x = 0; x < mask.width; x++) {
      if (mask.data[row + x] > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return null;
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

// ==========================================
// 2. HISTOGRAMME & RÉGLAGES COULEUR GIMP
// ==========================================

export function computeHistogram(data: Uint8ClampedArray): HistogramData {
  const r = new Uint32Array(256);
  const g = new Uint32Array(256);
  const b = new Uint32Array(256);
  const luma = new Uint32Array(256);
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    const rv = data[i], gv = data[i + 1], bv = data[i + 2];
    r[rv]++;
    g[gv]++;
    b[bv]++;
    const lv = clamp255(Math.round(0.299 * rv + 0.587 * gv + 0.114 * bv));
    luma[lv]++;
  }
  let max = 1;
  for (let k = 0; k < 256; k++) {
    if (r[k] > max) max = r[k];
    if (g[k] > max) max = g[k];
    if (b[k] > max) max = b[k];
    if (luma[k] > max) max = luma[k];
  }
  return { r, g, b, luma, max };
}

/**
 * Niveaux (Levels) façon GIMP : point noir, gamma, point blanc, sortie min/max.
 */
export function applyLevels(
  data: Uint8ClampedArray,
  inBlack: number,
  gamma: number,
  inWhite: number,
  outBlack = 0,
  outWhite = 255,
  mask?: SelectionMask | null
): Uint8ClampedArray {
  const lut = new Uint8Array(256);
  const rangeIn = Math.max(1, inWhite - inBlack);
  const rangeOut = outWhite - outBlack;
  const invGamma = 1 / Math.max(0.1, Math.min(5, gamma));
  for (let v = 0; v < 256; v++) {
    const norm = Math.max(0, Math.min(1, (v - inBlack) / rangeIn));
    const curved = Math.pow(norm, invGamma);
    lut[v] = clamp255(Math.round(outBlack + curved * rangeOut));
  }
  const out = new Uint8ClampedArray(data);
  for (let i = 0; i < out.length; i += 4) {
    out[i] = lut[out[i]];
    out[i + 1] = lut[out[i + 1]];
    out[i + 2] = lut[out[i + 2]];
  }
  return applyMaskClippedEdit(data, out, mask);
}

/**
 * Courbes (Curves) façon GIMP à partir d'une liste de points (x,y dans [0..255]).
 */
export function applyCurves(
  data: Uint8ClampedArray,
  points: { x: number; y: number }[],
  channel: 'rgb' | 'r' | 'g' | 'b' = 'rgb',
  mask?: SelectionMask | null
): Uint8ClampedArray {
  const sorted = [...points].sort((a, b) => a.x - b.x);
  if (!sorted.length) return new Uint8ClampedArray(data);
  const lut = new Uint8Array(256);
  for (let v = 0; v < 256; v++) {
    if (v <= sorted[0].x) {
      lut[v] = clamp255(sorted[0].y);
    } else if (v >= sorted[sorted.length - 1].x) {
      lut[v] = clamp255(sorted[sorted.length - 1].y);
    } else {
      let idx = 0;
      while (idx < sorted.length - 1 && v > sorted[idx + 1].x) idx++;
      const p0 = sorted[Math.max(0, idx - 1)];
      const p1 = sorted[idx];
      const p2 = sorted[idx + 1];
      const p3 = sorted[Math.min(sorted.length - 1, idx + 2)];
      const t = (v - p1.x) / Math.max(1, p2.x - p1.x);
      const t2 = t * t;
      const t3 = t2 * t;
      // Catmull-Rom spline douce
      const y =
        0.5 *
        (2 * p1.y +
          (-p0.y + p2.y) * t +
          (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 +
          (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3);
      lut[v] = clamp255(Math.round(y));
    }
  }
  const out = new Uint8ClampedArray(data);
  for (let i = 0; i < out.length; i += 4) {
    if (channel === 'rgb' || channel === 'r') out[i] = lut[out[i]];
    if (channel === 'rgb' || channel === 'g') out[i + 1] = lut[out[i + 1]];
    if (channel === 'rgb' || channel === 'b') out[i + 2] = lut[out[i + 2]];
  }
  return applyMaskClippedEdit(data, out, mask);
}

/**
 * Balance des couleurs (Ombres, Tons moyens, Hautes lumières) sur axes Cyan-Rouge, Magenta-Vert, Jaune-Bleu (-100..+100).
 */
export function applyColorBalance(
  data: Uint8ClampedArray,
  shadows: [number, number, number],
  midtones: [number, number, number],
  highlights: [number, number, number],
  mask?: SelectionMask | null
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(data);
  for (let i = 0; i < out.length; i += 4) {
    const r = out[i], g = out[i + 1], b = out[i + 2];
    const l = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    const wS = Math.max(0, 1 - l * 2);
    const wH = Math.max(0, l * 2 - 1);
    const wM = Math.max(0, 1 - Math.abs(l - 0.5) * 2);
    const dr = (shadows[0] * wS + midtones[0] * wM + highlights[0] * wH) * 1.25;
    const dg = (shadows[1] * wS + midtones[1] * wM + highlights[1] * wH) * 1.25;
    const db = (shadows[2] * wS + midtones[2] * wM + highlights[2] * wH) * 1.25;
    out[i] = clamp255(Math.round(r + dr));
    out[i + 1] = clamp255(Math.round(g + dg));
    out[i + 2] = clamp255(Math.round(b + db));
  }
  return applyMaskClippedEdit(data, out, mask);
}

export function applyThreshold(
  data: Uint8ClampedArray,
  level = 128,
  mask?: SelectionMask | null
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(data);
  for (let i = 0; i < out.length; i += 4) {
    const l = 0.299 * out[i] + 0.587 * out[i + 1] + 0.114 * out[i + 2];
    const v = l >= level ? 255 : 0;
    out[i] = v;
    out[i + 1] = v;
    out[i + 2] = v;
  }
  return applyMaskClippedEdit(data, out, mask);
}

export function applyPosterize(
  data: Uint8ClampedArray,
  levels = 5,
  mask?: SelectionMask | null
): Uint8ClampedArray {
  const lv = Math.max(2, Math.min(32, Math.round(levels)));
  const step = 255 / (lv - 1);
  const out = new Uint8ClampedArray(data);
  for (let i = 0; i < out.length; i += 4) {
    out[i] = clamp255(Math.round(Math.round(out[i] / step) * step));
    out[i + 1] = clamp255(Math.round(Math.round(out[i + 1] / step) * step));
    out[i + 2] = clamp255(Math.round(Math.round(out[i + 2] / step) * step));
  }
  return applyMaskClippedEdit(data, out, mask);
}

export function applyInvert(data: Uint8ClampedArray, mask?: SelectionMask | null): Uint8ClampedArray {
  const out = new Uint8ClampedArray(data);
  for (let i = 0; i < out.length; i += 4) {
    out[i] = 255 - out[i];
    out[i + 1] = 255 - out[i + 1];
    out[i + 2] = 255 - out[i + 2];
  }
  return applyMaskClippedEdit(data, out, mask);
}

export function applyDesaturate(
  data: Uint8ClampedArray,
  mode: 'luminance' | 'lightness' | 'average' = 'luminance',
  mask?: SelectionMask | null
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(data);
  for (let i = 0; i < out.length; i += 4) {
    const r = out[i], g = out[i + 1], b = out[i + 2];
    let v = 0;
    if (mode === 'luminance') v = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
    else if (mode === 'lightness') v = Math.round((Math.max(r, g, b) + Math.min(r, g, b)) / 2);
    else v = Math.round((r + g + b) / 3);
    out[i] = v;
    out[i + 1] = v;
    out[i + 2] = v;
  }
  return applyMaskClippedEdit(data, out, mask);
}

// ==========================================
// 3. FILTRES & CONVOLUTIONS GIMP
// ==========================================

export function applyConvolution(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  kernel: number[],
  divisor?: number,
  bias = 0,
  mask?: SelectionMask | null
): Uint8ClampedArray {
  const side = Math.round(Math.sqrt(kernel.length));
  const half = (side / 2) | 0;
  const div = divisor ?? (kernel.reduce((a, b) => a + b, 0) || 1);
  const out = new Uint8ClampedArray(data);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0, g = 0, b = 0;
      for (let ky = 0; ky < side; ky++) {
        const sy = Math.max(0, Math.min(height - 1, y + ky - half));
        for (let kx = 0; kx < side; kx++) {
          const sx = Math.max(0, Math.min(width - 1, x + kx - half));
          const wt = kernel[ky * side + kx];
          const si = (sy * width + sx) * 4;
          r += data[si] * wt;
          g += data[si + 1] * wt;
          b += data[si + 2] * wt;
        }
      }
      const di = (y * width + x) * 4;
      out[di] = clamp255(Math.round(r / div + bias));
      out[di + 1] = clamp255(Math.round(g / div + bias));
      out[di + 2] = clamp255(Math.round(b / div + bias));
    }
  }
  return applyMaskClippedEdit(data, out, mask);
}

export function applyGaussianBlur(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number,
  mask?: SelectionMask | null
): Uint8ClampedArray {
  const r = Math.max(1, Math.min(25, Math.round(radius)));
  // Premultiplied by alpha (0..65025), so that transparent pixels do not bleed black into edges.
  const temp = new Uint16Array(data.length);
  const out = new Uint8ClampedArray(data.length);
  const win = r * 2 + 1;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sr = 0, sg = 0, sb = 0, sa = 0;
    for (let k = -r; k <= r; k++) {
      const si = (row + Math.max(0, Math.min(width - 1, k))) * 4;
      const a = data[si + 3];
      sr += data[si] * a; sg += data[si + 1] * a; sb += data[si + 2] * a; sa += a * 255;
    }
    for (let x = 0; x < width; x++) {
      const di = (row + x) * 4;
      temp[di] = sr / win + 0.5;
      temp[di + 1] = sg / win + 0.5;
      temp[di + 2] = sb / win + 0.5;
      temp[di + 3] = sa / win + 0.5;
      const addI = (row + Math.min(width - 1, x + r + 1)) * 4;
      const subI = (row + Math.max(0, x - r)) * 4;
      const aa = data[addI + 3], as = data[subI + 3];
      sr += data[addI] * aa - data[subI] * as;
      sg += data[addI + 1] * aa - data[subI + 1] * as;
      sb += data[addI + 2] * aa - data[subI + 2] * as;
      sa += (aa - as) * 255;
    }
  }

  for (let x = 0; x < width; x++) {
    let sr = 0, sg = 0, sb = 0, sa = 0;
    for (let k = -r; k <= r; k++) {
      const si = (Math.max(0, Math.min(height - 1, k)) * width + x) * 4;
      sr += temp[si]; sg += temp[si + 1]; sb += temp[si + 2]; sa += temp[si + 3];
    }
    for (let y = 0; y < height; y++) {
      const di = (y * width + x) * 4;
      if (sa > 0) {
        out[di] = Math.round((sr / sa) * 255);
        out[di + 1] = Math.round((sg / sa) * 255);
        out[di + 2] = Math.round((sb / sa) * 255);
        out[di + 3] = Math.round(sa / win / 255);
      }
      const addI = (Math.min(height - 1, y + r + 1) * width + x) * 4;
      const subI = (Math.max(0, y - r) * width + x) * 4;
      sr += temp[addI] - temp[subI];
      sg += temp[addI + 1] - temp[subI + 1];
      sb += temp[addI + 2] - temp[subI + 2];
      sa += temp[addI + 3] - temp[subI + 3];
    }
  }
  return applyMaskClippedEdit(data, out, mask);
}

export function applyUnsharpMask(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  amount = 1.2,
  radius = 2,
  mask?: SelectionMask | null
): Uint8ClampedArray {
  const blurred = applyGaussianBlur(data, width, height, radius, null);
  const out = new Uint8ClampedArray(data);
  for (let i = 0; i < out.length; i += 4) {
    out[i] = clamp255(Math.round(data[i] + amount * (data[i] - blurred[i])));
    out[i + 1] = clamp255(Math.round(data[i + 1] + amount * (data[i + 1] - blurred[i + 1])));
    out[i + 2] = clamp255(Math.round(data[i + 2] + amount * (data[i + 2] - blurred[i + 2])));
  }
  return applyMaskClippedEdit(data, out, mask);
}

export function applyEmboss(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  mask?: SelectionMask | null
): Uint8ClampedArray {
  return applyConvolution(data, width, height, [-2, -1, 0, -1, 1, 1, 0, 1, 2], 1, 128, mask);
}

export function applyEdgeDetect(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  mask?: SelectionMask | null
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(data);
  const gx = [-1, 0, 1, -2, 0, 2, -1, 0, 1];
  const gy = [-1, -2, -1, 0, 0, 0, 1, 2, 1];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sx = 0, sy = 0;
      for (let ky = 0; ky < 3; ky++) {
        const py = Math.max(0, Math.min(height - 1, y + ky - 1));
        for (let kx = 0; kx < 3; kx++) {
          const px = Math.max(0, Math.min(width - 1, x + kx - 1));
          const pi = (py * width + px) * 4;
          const lum = 0.299 * data[pi] + 0.587 * data[pi + 1] + 0.114 * data[pi + 2];
          sx += lum * gx[ky * 3 + kx];
          sy += lum * gy[ky * 3 + kx];
        }
      }
      const mag = clamp255(Math.round(Math.sqrt(sx * sx + sy * sy)));
      const di = (y * width + x) * 4;
      out[di] = mag;
      out[di + 1] = mag;
      out[di + 2] = mag;
    }
  }
  return applyMaskClippedEdit(data, out, mask);
}

export function applyPixelate(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  blockSize = 10,
  mask?: SelectionMask | null
): Uint8ClampedArray {
  const bs = Math.max(2, Math.min(80, Math.round(blockSize)));
  const out = new Uint8ClampedArray(data);
  for (let by = 0; by < height; by += bs) {
    for (let bx = 0; bx < width; bx += bs) {
      let sr = 0, sg = 0, sb = 0, cnt = 0;
      const maxY = Math.min(height, by + bs);
      const maxX = Math.min(width, bx + bs);
      for (let y = by; y < maxY; y++) {
        for (let x = bx; x < maxX; x++) {
          const i = (y * width + x) * 4;
          const a = data[i + 3];
          sr += data[i] * a; sg += data[i + 1] * a; sb += data[i + 2] * a; cnt += a;
        }
      }
      if (cnt === 0) continue;
      const ar = Math.round(sr / cnt), ag = Math.round(sg / cnt), ab = Math.round(sb / cnt);
      for (let y = by; y < maxY; y++) {
        for (let x = bx; x < maxX; x++) {
          const i = (y * width + x) * 4;
          out[i] = ar; out[i + 1] = ag; out[i + 2] = ab;
        }
      }
    }
  }
  return applyMaskClippedEdit(data, out, mask);
}

export function applyNoise(
  data: Uint8ClampedArray,
  amount = 24,
  monochrome = true,
  mask?: SelectionMask | null
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(data);
  for (let i = 0; i < out.length; i += 4) {
    if (out[i + 3] === 0) continue;
    if (monochrome) {
      const n = (Math.random() - 0.5) * 2 * amount;
      out[i] = clamp255(out[i] + n);
      out[i + 1] = clamp255(out[i + 1] + n);
      out[i + 2] = clamp255(out[i + 2] + n);
    } else {
      out[i] = clamp255(out[i] + (Math.random() - 0.5) * 2 * amount);
      out[i + 1] = clamp255(out[i + 1] + (Math.random() - 0.5) * 2 * amount);
      out[i + 2] = clamp255(out[i + 2] + (Math.random() - 0.5) * 2 * amount);
    }
  }
  return applyMaskClippedEdit(data, out, mask);
}

// ==========================================
// 4. OUTILS AVANCÉS (TSL PAR COULEUR, RAW, CORRECTEUR, MOTION BLUR)
// ==========================================

export type HueRangeKey = 'all' | 'red' | 'yellow' | 'green' | 'cyan' | 'blue' | 'magenta';

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
  let h = 0, s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h /= 6;
  }
  return [h * 360, s, l];
}

function hslToRgb(hDeg: number, s: number, l: number): [number, number, number] {
  const h = ((hDeg % 360) + 360) % 360 / 360;
  if (s === 0) {
    const v = clamp255(Math.round(l * 255));
    return [v, v, v];
  }
  const hue2rgb = (p: number, q: number, t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    clamp255(Math.round(hue2rgb(p, q, h + 1 / 3) * 255)),
    clamp255(Math.round(hue2rgb(p, q, h) * 255)),
    clamp255(Math.round(hue2rgb(p, q, h - 1 / 3) * 255))
  ];
}

function hueRangeWeight(hDeg: number, range: HueRangeKey): number {
  if (range === 'all') return 1;
  const centers: Record<Exclude<HueRangeKey, 'all'>, number> = {
    red: 0, yellow: 60, green: 120, cyan: 180, blue: 240, magenta: 300
  };
  const c = centers[range];
  const dist = Math.min(Math.abs(hDeg - c), 360 - Math.abs(hDeg - c));
  return Math.max(0, 1 - dist / 45);
}

/**
 * Réglage Teinte / Saturation / Luminosité par plage chromatique (façon GIMP / Photoshop HSL).
 */
export function applyHslByHueRange(
  data: Uint8ClampedArray,
  hueShiftDeg: number,
  satDeltaPct: number,
  lightDeltaPct: number,
  targetRange: HueRangeKey = 'all',
  mask?: SelectionMask | null
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(data);
  for (let i = 0; i < out.length; i += 4) {
    if (out[i + 3] === 0) continue;
    const [h, s, l] = rgbToHsl(out[i], out[i + 1], out[i + 2]);
    let w = hueRangeWeight(h, targetRange);
    // Greys report hue 0: without this they would be edited along with the reds.
    if (targetRange !== 'all') {
      const chroma = Math.max(out[i], out[i + 1], out[i + 2]) - Math.min(out[i], out[i + 1], out[i + 2]);
      w *= Math.min(1, chroma / 20);
    }
    if (w <= 0) continue;
    const nh = h + hueShiftDeg * w;
    const ns = Math.max(0, Math.min(1, s * (1 + (satDeltaPct / 100) * w)));
    const nl = Math.max(0, Math.min(1, l + (lightDeltaPct / 200) * w));
    const [nr, ng, nb] = hslToRgb(nh, ns, nl);
    out[i] = nr; out[i + 1] = ng; out[i + 2] = nb;
  }
  return applyMaskClippedEdit(data, out, mask);
}

/**
 * Développement RAW : Température, Vibrance & Clarté locale.
 */
export function applyTemperatureAndClarity(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  temp: number,
  vibrance: number,
  clarity: number,
  mask?: SelectionMask | null,
  clarityRadius = 3
): Uint8ClampedArray {
  const blurred = clarity !== 0 ? applyGaussianBlur(data, width, height, clarityRadius, null) : data;
  const out = new Uint8ClampedArray(data);
  const clarFactor = clarity / 100;
  const vibFactor = vibrance / 100;
  for (let i = 0; i < out.length; i += 4) {
    if (out[i + 3] === 0) continue;
    let r = out[i] + temp * 0.9;
    let g = out[i + 1] + temp * 0.12;
    let b = out[i + 2] - temp * 0.9;
    if (clarity !== 0) {
      r += (data[i] - blurred[i]) * clarFactor;
      g += (data[i + 1] - blurred[i + 1]) * clarFactor;
      b += (data[i + 2] - blurred[i + 2]) * clarFactor;
    }
    if (vibrance !== 0) {
      const mx = Math.max(r, g, b), avg = (r + g + b) / 3;
      const amt = ((Math.abs(mx - avg) * 2) / 255) * vibFactor * -1 + vibFactor;
      r += (mx - r) * -amt * 0.65;
      g += (mx - g) * -amt * 0.65;
      b += (mx - b) * -amt * 0.65;
    }
    out[i] = clamp255(Math.round(r));
    out[i + 1] = clamp255(Math.round(g));
    out[i + 2] = clamp255(Math.round(b));
  }
  return applyMaskClippedEdit(data, out, mask);
}

/**
 * Correcteur localisé (Spot Healing) : fusionne l'anneau environnant dans le disque cible.
 */
export function applySpotHealAt(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  cx: number,
  cy: number,
  radius: number,
  mask?: SelectionMask | null
): Uint8ClampedArray {
  const r = Math.max(4, Math.min(90, Math.round(radius)));
  const out = new Uint8ClampedArray(data);
  let sr = 0, sg = 0, sb = 0, cnt = 0;
  const ringIn = r + 1, ringOut = r + Math.max(4, Math.round(r * 0.45));
  for (let dy = -ringOut; dy <= ringOut; dy++) {
    const py = Math.round(cy + dy);
    if (py < 0 || py >= height) continue;
    for (let dx = -ringOut; dx <= ringOut; dx++) {
      const px = Math.round(cx + dx);
      if (px < 0 || px >= width) continue;
      const d = Math.hypot(dx, dy);
      if (d >= ringIn && d <= ringOut) {
        const i = (py * width + px) * 4;
        if (data[i + 3] > 0) { sr += data[i]; sg += data[i + 1]; sb += data[i + 2]; cnt++; }
      }
    }
  }
  if (!cnt) return out;
  const ar = sr / cnt, ag = sg / cnt, ab = sb / cnt;
  for (let dy = -r; dy <= r; dy++) {
    const py = Math.round(cy + dy);
    if (py < 0 || py >= height) continue;
    for (let dx = -r; dx <= r; dx++) {
      const px = Math.round(cx + dx);
      if (px < 0 || px >= width) continue;
      const dist = Math.hypot(dx, dy);
      if (dist > r) continue;
      const w = 1 - Math.pow(dist / r, 1.8);
      const sx = Math.max(0, Math.min(width - 1, Math.round(cx + (dx >= 0 ? ringIn : -ringIn))));
      const sy = Math.max(0, Math.min(height - 1, Math.round(cy + (dy >= 0 ? ringIn : -ringIn))));
      const si = (sy * width + sx) * 4;
      const di = (py * width + px) * 4;
      const near = data[si + 3] > 0 ? 0.45 : 0;
      const tr = ar * (1 - near) + data[si] * near;
      const tg = ag * (1 - near) + data[si + 1] * near;
      const tb = ab * (1 - near) + data[si + 2] * near;
      out[di] = clamp255(Math.round(data[di] * (1 - w) + tr * w));
      out[di + 1] = clamp255(Math.round(data[di + 1] * (1 - w) + tg * w));
      out[di + 2] = clamp255(Math.round(data[di + 2] * (1 - w) + tb * w));
    }
  }
  return applyMaskClippedEdit(data, out, mask);
}

/**
 * Flou directionnel / de mouvement (Motion Blur).
 */
export function applyMotionBlur(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  distance = 12,
  angleDeg = 0,
  mask?: SelectionMask | null
): Uint8ClampedArray {
  const steps = Math.max(3, Math.min(25, Math.round(distance)));
  const rad = (angleDeg * Math.PI) / 180;
  const ux = Math.cos(rad), uy = Math.sin(rad);
  const out = new Uint8ClampedArray(data);
  const half = (steps - 1) / 2;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sr = 0, sg = 0, sb = 0, cnt = 0;
      for (let s = 0; s < steps; s++) {
        const k = s - half;
        const sx = Math.max(0, Math.min(width - 1, Math.round(x + ux * k)));
        const sy = Math.max(0, Math.min(height - 1, Math.round(y + uy * k)));
        const si = (sy * width + sx) * 4;
        const a = data[si + 3];
        sr += data[si] * a; sg += data[si + 1] * a; sb += data[si + 2] * a; cnt += a;
      }
      if (cnt === 0) continue;
      const di = (y * width + x) * 4;
      out[di] = Math.round(sr / cnt);
      out[di + 1] = Math.round(sg / cnt);
      out[di + 2] = Math.round(sb / cnt);
    }
  }
  return applyMaskClippedEdit(data, out, mask);
}

/**
 * Dispersion / Aberration chromatique RVB.
 */
export function applyChromaticAberration(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  offsetPx = 6,
  mask?: SelectionMask | null
): Uint8ClampedArray {
  const off = Math.max(1, Math.min(30, Math.round(offsetPx)));
  const out = new Uint8ClampedArray(data);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const rx = Math.max(0, Math.min(width - 1, x - off));
      const bx = Math.max(0, Math.min(width - 1, x + off));
      const di = (y * width + x) * 4;
      out[di] = data[(y * width + rx) * 4];
      out[di + 2] = data[(y * width + bx) * 4 + 2];
    }
  }
  return applyMaskClippedEdit(data, out, mask);
}

/**
 * Récupération Ombres & Hautes lumières.
 */
export function applyShadowsHighlights(
  data: Uint8ClampedArray,
  shadowsPct: number,
  highlightsPct: number,
  mask?: SelectionMask | null
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(data);
  for (let i = 0; i < out.length; i += 4) {
    const l = (0.299 * out[i] + 0.587 * out[i + 1] + 0.114 * out[i + 2]) / 255;
    const sWeight = Math.pow(Math.max(0, 1 - l * 1.6), 1.5);
    const hWeight = Math.pow(Math.max(0, l * 1.6 - 0.6), 1.5);
    const delta = shadowsPct * 1.15 * sWeight - highlightsPct * 1.15 * hWeight;
    out[i] = clamp255(Math.round(out[i] + delta));
    out[i + 1] = clamp255(Math.round(out[i + 1] + delta));
    out[i + 2] = clamp255(Math.round(out[i + 2] + delta));
  }
  return applyMaskClippedEdit(data, out, mask);
}

// ==========================================
// 5. EFFETS STUDIO, FLUIDITÉ, AUTO-DÉTOURAGE & SÉLECTION AVANCÉE
// ==========================================

export function growSelection(mask: SelectionMask, px: number): SelectionMask {
  const w = mask.width, h = mask.height;
  const r = Math.max(1, Math.min(20, Math.abs(Math.round(px))));
  const dilate = px > 0;
  let cur = new Uint8Array(mask.data);
  for (let step = 0; step < r; step++) {
    const next = new Uint8Array(cur);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = y * w + x;
        const c = cur[idx];
        const n1 = x > 0 ? cur[idx - 1] : c;
        const n2 = x < w - 1 ? cur[idx + 1] : c;
        const n3 = y > 0 ? cur[idx - w] : c;
        const n4 = y < h - 1 ? cur[idx + w] : c;
        next[idx] = dilate ? Math.max(c, n1, n2, n3, n4) : Math.min(c, n1, n2, n3, n4);
      }
    }
    cur = next;
  }
  return { width: w, height: h, data: cur };
}

export function applyRadialBlur(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  strength = 12,
  mask?: SelectionMask | null
): Uint8ClampedArray {
  const cx = width / 2, cy = height / 2;
  const samples = Math.max(4, Math.min(18, Math.round(strength)));
  const out = new Uint8ClampedArray(data);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = (x - cx) * 0.015, dy = (y - cy) * 0.015;
      let sr = 0, sg = 0, sb = 0, cnt = 0;
      for (let s = 0; s < samples; s++) {
        const k = s / samples;
        const sx = Math.max(0, Math.min(width - 1, Math.round(cx + (x - cx) * (1 - k * 0.14) - dx * k)));
        const sy = Math.max(0, Math.min(height - 1, Math.round(cy + (y - cy) * (1 - k * 0.14) - dy * k)));
        const si = (sy * width + sx) * 4;
        const a = data[si + 3];
        sr += data[si] * a; sg += data[si + 1] * a; sb += data[si + 2] * a; cnt += a;
      }
      if (cnt === 0) continue;
      const di = (y * width + x) * 4;
      out[di] = Math.round(sr / cnt); out[di + 1] = Math.round(sg / cnt); out[di + 2] = Math.round(sb / cnt);
    }
  }
  return applyMaskClippedEdit(data, out, mask);
}

export function applyOilPaint(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  radius = 3,
  mask?: SelectionMask | null
): Uint8ClampedArray {
  const r = Math.max(1, Math.min(6, Math.round(radius)));
  const levels = 16;
  const out = new Uint8ClampedArray(data);
  const count = new Int32Array(levels);
  const sumR = new Int32Array(levels);
  const sumG = new Int32Array(levels);
  const sumB = new Int32Array(levels);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      count.fill(0); sumR.fill(0); sumG.fill(0); sumB.fill(0);
      for (let ky = -r; ky <= r; ky++) {
        const py = Math.max(0, Math.min(height - 1, y + ky));
        for (let kx = -r; kx <= r; kx++) {
          const px = Math.max(0, Math.min(width - 1, x + kx));
          const i = (py * width + px) * 4;
          if (data[i + 3] === 0) continue;
          const lum = ((data[i] + data[i + 1] + data[i + 2]) / 3 / 255) * (levels - 1);
          const bin = Math.max(0, Math.min(levels - 1, lum | 0));
          count[bin]++; sumR[bin] += data[i]; sumG[bin] += data[i + 1]; sumB[bin] += data[i + 2];
        }
      }
      let best = 0, bestC = -1;
      for (let b = 0; b < levels; b++) {
        if (count[b] > bestC) { bestC = count[b]; best = b; }
      }
      if (bestC <= 0) continue;
      const di = (y * width + x) * 4;
      out[di] = (sumR[best] / bestC) | 0;
      out[di + 1] = (sumG[best] / bestC) | 0;
      out[di + 2] = (sumB[best] / bestC) | 0;
    }
  }
  return applyMaskClippedEdit(data, out, mask);
}

export function applyHalftone(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  cellSize = 8,
  mask?: SelectionMask | null
): Uint8ClampedArray {
  const cs = Math.max(4, Math.min(28, Math.round(cellSize)));
  const out = new Uint8ClampedArray(data.length);
  out.fill(245);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      out[i + 3] = data[i + 3];
    }
  }
  for (let cy = Math.floor(cs / 2); cy < height; cy += cs) {
    for (let cx = Math.floor(cs / 2); cx < width; cx += cs) {
      const i = (cy * width + cx) * 4;
      const lum = (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) / 255;
      const dotR = (1 - lum) * (cs * 0.56);
      const r2 = dotR * dotR;
      for (let dy = -cs; dy <= cs; dy++) {
        const py = cy + dy; if (py < 0 || py >= height) continue;
        for (let dx = -cs; dx <= cs; dx++) {
          const px = cx + dx; if (px < 0 || px >= width) continue;
          if (dx * dx + dy * dy <= r2) {
            const di = (py * width + px) * 4;
            out[di] = Math.round(data[i] * 0.35);
            out[di + 1] = Math.round(data[i + 1] * 0.35);
            out[di + 2] = Math.round(data[i + 2] * 0.35);
          }
        }
      }
    }
  }
  return applyMaskClippedEdit(data, out, mask);
}

export function applyBloomGlow(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  strength = 0.65,
  mask?: SelectionMask | null
): Uint8ClampedArray {
  const blurred = applyGaussianBlur(data, width, height, 6, null);
  const out = new Uint8ClampedArray(data);
  for (let i = 0; i < out.length; i += 4) {
    const invA = 1 - (1 - blurred[i] / 255) * (1 - out[i] / 255);
    const invG = 1 - (1 - blurred[i + 1] / 255) * (1 - out[i + 1] / 255);
    const invB = 1 - (1 - blurred[i + 2] / 255) * (1 - out[i + 2] / 255);
    out[i] = clamp255(Math.round(out[i] * (1 - strength) + invA * 255 * strength));
    out[i + 1] = clamp255(Math.round(out[i + 1] * (1 - strength) + invG * 255 * strength));
    out[i + 2] = clamp255(Math.round(out[i + 2] * (1 - strength) + invB * 255 * strength));
  }
  return applyMaskClippedEdit(data, out, mask);
}

export function applyHighPass(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  radius = 4,
  mask?: SelectionMask | null
): Uint8ClampedArray {
  const blurred = applyGaussianBlur(data, width, height, radius, null);
  const out = new Uint8ClampedArray(data);
  for (let i = 0; i < out.length; i += 4) {
    out[i] = clamp255(Math.round(128 + (data[i] - blurred[i])));
    out[i + 1] = clamp255(Math.round(128 + (data[i + 1] - blurred[i + 1])));
    out[i + 2] = clamp255(Math.round(128 + (data[i + 2] - blurred[i + 2])));
  }
  return applyMaskClippedEdit(data, out, mask);
}

export function applyLiquifyPush(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  radius: number,
  strength = 0.75
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(data);
  const r = Math.max(8, Math.round(radius));
  const vx = (toX - fromX) * strength, vy = (toY - fromY) * strength;
  const x0 = Math.max(0, Math.floor(toX - r)), x1 = Math.min(width - 1, Math.ceil(toX + r));
  const y0 = Math.max(0, Math.floor(toY - r)), y1 = Math.min(height - 1, Math.ceil(toY + r));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dist = Math.hypot(x - toX, y - toY);
      if (dist >= r) continue;
      const w = Math.pow(1 - dist / r, 2);
      const sx = Math.max(0, Math.min(width - 1, Math.round(x - vx * w)));
      const sy = Math.max(0, Math.min(height - 1, Math.round(y - vy * w)));
      const si = (sy * width + sx) * 4, di = (y * width + x) * 4;
      out[di] = data[si]; out[di + 1] = data[si + 1]; out[di + 2] = data[si + 2]; out[di + 3] = data[si + 3];
    }
  }
  return out;
}

export function applySpongeAt(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  cx: number,
  cy: number,
  radius: number,
  saturateMode: boolean,
  mask?: SelectionMask | null
): Uint8ClampedArray {
  const r = Math.max(5, Math.round(radius));
  const out = new Uint8ClampedArray(data);
  const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(width - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(height - 1, Math.ceil(cy + r));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dist = Math.hypot(x - cx, y - cy);
      if (dist > r) continue;
      const w = (1 - dist / r) * 0.45;
      const i = (y * width + x) * 4;
      const lum = 0.299 * out[i] + 0.587 * out[i + 1] + 0.114 * out[i + 2];
      const f = saturateMode ? 1 + w : 1 - w;
      out[i] = clamp255(Math.round(lum + (out[i] - lum) * f));
      out[i + 1] = clamp255(Math.round(lum + (out[i + 1] - lum) * f));
      out[i + 2] = clamp255(Math.round(lum + (out[i + 2] - lum) * f));
    }
  }
  return applyMaskClippedEdit(data, out, mask);
}

/**
 * Détourage automatique intelligent depuis les bords du document (supprime le fond entourant le sujet).
 */
export function applyAutoBackgroundRemove(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  tolerance = 38
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(data);
  const seeds = [0, width - 1, (height - 1) * width, height * width - 1];
  let br = 0, bg = 0, bb = 0, corners = 0;
  for (const s of seeds) {
    const i = s * 4;
    if (data[i + 3] === 0) continue; // already cut out: no colour to learn from
    br += data[i]; bg += data[i + 1]; bb += data[i + 2]; corners++;
  }
  if (!corners) return out;
  br /= corners; bg /= corners; bb /= corners;
  const maxDist = tolerance * 3.1;
  const visited = new Uint8Array(width * height);
  const stack: number[] = [];
  for (let x = 0; x < width; x++) { stack.push(x, (height - 1) * width + x); }
  for (let y = 0; y < height; y++) { stack.push(y * width, y * width + width - 1); }

  while (stack.length) {
    const p = stack.pop()!;
    if (visited[p]) continue;
    visited[p] = 1;
    const i = p * 4;
    const dist = out[i + 3] === 0 ? 0 : Math.abs(out[i] - br) + Math.abs(out[i + 1] - bg) + Math.abs(out[i + 2] - bb);
    if (dist <= maxDist) {
      out[i + 3] = 0;
      const x = p % width, y = (p / width) | 0;
      if (x > 0 && !visited[p - 1]) stack.push(p - 1);
      if (x < width - 1 && !visited[p + 1]) stack.push(p + 1);
      if (y > 0 && !visited[p - width]) stack.push(p - width);
      if (y < height - 1 && !visited[p + width]) stack.push(p + width);
    } else if (dist <= maxDist * 1.25) {
      out[i + 3] = Math.round(out[i + 3] * ((dist - maxDist) / (maxDist * 0.25)));
    }
  }
  return out;
}
