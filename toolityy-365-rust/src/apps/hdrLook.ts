/**
 * "HDR look" from one photo: evens out bright and dark areas and brings out local detail. It is an
 * effect: areas that are pure white or black in the photo have no detail to give back.
 */
import { applyMaskClippedEdit, type SelectionMask } from './gimpEngine';

/** Mean over a square window, in constant time per pixel. */
function boxMean(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  const pass = (from: Float32Array, to: Float32Array, n: number, lines: number, step: number, lineStep: number) => {
    for (let l = 0; l < lines; l++) {
      const at = l * lineStep;
      let sum = 0;
      for (let i = 0; i <= Math.min(r, n - 1); i++) sum += from[at + i * step];
      for (let i = 0; i < n; i++) {
        to[at + i * step] = sum / (Math.min(n - 1, i + r) - Math.max(0, i - r) + 1);
        if (i + r + 1 < n) sum += from[at + (i + r + 1) * step];
        if (i - r >= 0) sum -= from[at + (i - r) * step];
      }
    }
  };
  pass(src, tmp, w, h, 1, w);
  pass(tmp, out, h, w, w, 1);
  return out;
}

export function applyHdrLook(d: Uint8ClampedArray, w: number, h: number, sel: SelectionMask | null = null, strength = 1): Uint8ClampedArray {
  const n = w * h, log = new Float32Array(n);
  for (let p = 0, i = 0; p < n; p++, i += 4) log[p] = Math.log2((0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) / 255 + 0.02);
  // Edge-preserving smoothing (guided filter) computed on a small copy, then applied to every pixel.
  const f = Math.max(1, Math.ceil(Math.max(w, h) / 700)), sw = Math.ceil(w / f), sh = Math.ceil(h / f);
  const small = new Float32Array(sw * sh), count = new Float32Array(sw * sh);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const s = Math.floor(y / f) * sw + Math.floor(x / f);
    small[s] += log[y * w + x]; count[s]++;
  }
  for (let s = 0; s < small.length; s++) small[s] /= count[s];
  const r = Math.max(2, Math.round(Math.max(sw, sh) / 28));
  const mean = boxMean(small, sw, sh, r), sq = boxMean(small.map((v) => v * v), sw, sh, r);
  const a = new Float32Array(sw * sh), b = new Float32Array(sw * sh);
  for (let s = 0; s < a.length; s++) {
    const v = Math.max(0, sq[s] - mean[s] * mean[s]);
    a[s] = v / (v + 0.12); b[s] = mean[s] * (1 - a[s]);
  }
  const A = boxMean(a, sw, sh, r), B = boxMean(b, sw, sh, r);
  let middle = 0;
  for (const v of mean) middle += v / mean.length;

  const out = new Uint8ClampedArray(d.length);
  for (let y = 0; y < h; y++) {
    const fy = Math.max(0, Math.min(sh - 1, (y + 0.5) / f - 0.5)), y0 = Math.floor(fy), y1 = Math.min(sh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.max(0, Math.min(sw - 1, (x + 0.5) / f - 0.5)), x0 = Math.floor(fx), x1 = Math.min(sw - 1, x0 + 1), tx = fx - x0;
      const at = (m: Float32Array) => (m[y0 * sw + x0] * (1 - tx) + m[y0 * sw + x1] * tx) * (1 - ty) + (m[y1 * sw + x0] * (1 - tx) + m[y1 * sw + x1] * tx) * ty;
      const p = y * w + x, i = p * 4, base = at(A) * log[p] + at(B), detail = log[p] - base;
      const change = (middle - base) * 0.35 + detail * 0.35;
      const gain = Math.pow(2, Math.max(-1.1, Math.min(1.1, change * strength)));
      const luma = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      const top = Math.max(d[i], d[i + 1], d[i + 2]) * gain;
      // Highlights are eased towards white instead of being cut.
      const ease = top > 235 ? (235 + 20 * (1 - Math.exp(-(top - 235) / 20))) / top : 1;
      const sat = 1 + 0.12 * strength;
      for (let c = 0; c < 3; c++) out[i + c] = (luma + (d[i + c] - luma) * sat) * gain * ease;
      out[i + 3] = d[i + 3];
    }
  }
  return applyMaskClippedEdit(d, out, sel);
}
