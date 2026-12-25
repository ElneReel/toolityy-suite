/**
 * Tempo, key, tuning, chords and waveform of a song, computed on this device.
 * The song is pushed piece by piece: only compact features are kept in memory.
 */
import { Fft, hann } from './fft';

export const PEAK_FRAMES = 256;
const ONSET_N = 512, ONSET_HOP = 128, CHROMA_N = 4096, CHROMA_HOP = 1024, BINS = 60;

export interface TempoEstimate { bpm: number; first: number; confidence: number; /** Only when the tempo moves during the song. */ beats?: number[] }
export interface KeyEstimate { root: number; minor: boolean; confidence: number }
export interface ChordSpan { t: number; end: number; root: number; q: string }
export interface Analysis { tempo: TempoEstimate | null; key: KeyEstimate | null; tuning: number; chords: ChordSpan[] }

/** Low-pass then keep one sample out of `d`. */
class Decimator {
  private taps: Float64Array; private buf: Float32Array; private at = 0; private phase = 0;
  constructor(private d: number) {
    const n = d === 1 ? 1 : 12 * d + 1, c = (n - 1) / 2, fc = 0.42 / d;
    this.taps = new Float64Array(n);
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const x = i - c, w = n === 1 ? 1 : 0.54 + 0.46 * Math.cos((Math.PI * x) / c);
      this.taps[i] = (x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x)) * w; sum += this.taps[i];
    }
    for (let i = 0; i < n; i++) this.taps[i] /= sum;
    this.buf = new Float32Array(n);
  }
  /** Delay added by the filter, in input samples. */
  get delay() { return (this.taps.length - 1) / 2; }
  push(x: Float32Array, out: (y: number) => void) {
    const { taps, buf, d } = this, n = taps.length;
    for (let i = 0; i < x.length; i++) {
      buf[this.at] = x[i]; this.at = (this.at + 1) % n;
      if (++this.phase < d) continue;
      this.phase = 0;
      let y = 0;
      for (let k = 0, j = this.at; k < n; k++) { y += taps[k] * buf[j]; if (++j === n) j = 0; }
      out(y);
    }
  }
}

class Grow {
  data = new Float32Array(4096); n = 0;
  push(v: number) { if (this.n === this.data.length) { const b = new Float32Array(this.n * 2); b.set(this.data); this.data = b; } this.data[this.n++] = v; }
  get view() { return this.data.subarray(0, this.n); }
}

export class FeatureExtractor {
  readonly low: number;
  peaks: Int8Array;
  private dec: Decimator;
  private ring = new Float32Array(CHROMA_N); private count = 0;
  private onset = new Grow(); private chroma = new Grow(); private bass = new Grow();
  private f1 = new Fft(ONSET_N); private f2 = new Fft(CHROMA_N);
  private w1 = hann(ONSET_N); private w2 = hann(CHROMA_N);
  private bands: number[] = []; private prev: Float64Array; private prev2: Float64Array;
  private a = { re: new Float64Array(ONSET_N), im: new Float64Array(ONSET_N) };
  private b = { re: new Float64Array(CHROMA_N), im: new Float64Array(CHROMA_N) };
  private frames = 0; private lo = 0; private hi = 0;

  constructor(readonly sampleRate: number, readonly totalFrames: number) {
    const d = Math.max(1, Math.round(sampleRate / 11025));
    this.low = sampleRate / d;
    this.dec = new Decimator(d);
    this.peaks = new Int8Array(Math.ceil(totalFrames / PEAK_FRAMES) * 2);
    for (let f = 1; f < ONSET_N / 2; f = Math.max(f + 1, Math.round(f * 1.22))) this.bands.push(f);
    this.bands.push(ONSET_N / 2);
    this.prev = new Float64Array(this.bands.length); this.prev2 = new Float64Array(this.bands.length);
  }

  push(L: Float32Array, R: Float32Array | null) {
    const mono = new Float32Array(L.length);
    for (let i = 0; i < L.length; i++) {
      const m = (mono[i] = R ? (L[i] + R[i]) / 2 : L[i]);
      const a = R ? Math.min(L[i], R[i]) : m, b = R ? Math.max(L[i], R[i]) : m;
      if (a < this.lo) this.lo = a;
      if (b > this.hi) this.hi = b;
      if (++this.frames % PEAK_FRAMES === 0) this.flushPeak(this.frames / PEAK_FRAMES - 1);
    }
    this.dec.push(mono, (y) => this.sample(y));
  }

  private flushPeak(i: number) {
    if (i * 2 + 1 < this.peaks.length) { this.peaks[i * 2] = Math.max(-127, Math.round(this.lo * 127)); this.peaks[i * 2 + 1] = Math.min(127, Math.round(this.hi * 127)); }
    this.lo = this.hi = 0;
  }

  private sample(y: number) {
    this.ring[this.count++ & (CHROMA_N - 1)] = y;
    if (this.count >= ONSET_N && this.count % ONSET_HOP === 0) this.onsetFrame();
    if (this.count >= CHROMA_N && this.count % CHROMA_HOP === 0) this.chromaFrame();
  }

  private onsetFrame() {
    const { re, im } = this.a, s = this.count - ONSET_N;
    for (let i = 0; i < ONSET_N; i++) { re[i] = this.ring[(s + i) & (CHROMA_N - 1)] * this.w1[i]; im[i] = 0; }
    this.f1.run(re, im);
    let flux = 0;
    for (let b = 0; b + 1 < this.bands.length; b++) {
      let e = 0;
      for (let k = this.bands[b]; k < this.bands[b + 1]; k++) e += re[k] * re[k] + im[k] * im[k];
      const v = Math.log1p(30 * Math.sqrt(e / (this.bands[b + 1] - this.bands[b])));
      flux += Math.max(0, v - this.prev2[b]);
      this.prev2[b] = this.prev[b]; this.prev[b] = v;
    }
    this.onset.push(flux);
  }

  private chromaFrame() {
    const { re, im } = this.b, s = this.count - CHROMA_N;
    for (let i = 0; i < CHROMA_N; i++) { re[i] = this.ring[(s + i) & (CHROMA_N - 1)] * this.w2[i]; im[i] = 0; }
    this.f2.run(re, im);
    const c = new Float64Array(BINS), bass = new Float64Array(BINS), hz = this.low / CHROMA_N;
    const m = (k: number) => Math.sqrt(re[k] * re[k] + im[k] * im[k]);
    const last = Math.min(CHROMA_N / 2 - 2, Math.floor(2100 / hz));
    let top = 0;
    for (let k = Math.ceil(55 / hz); k <= last; k++) top = Math.max(top, m(k));
    if (top > 0.05) for (let k = Math.max(2, Math.ceil(55 / hz)); k <= last; k++) {
      const y = m(k);
      if (y < top * 0.02) continue;
      const a = m(k - 1), d = m(k + 1);
      if (y < a || y <= d) continue;
      const la = Math.log(a + 1e-12), lb = Math.log(y + 1e-12), ld = Math.log(d + 1e-12), off = (0.5 * (la - ld)) / (la - 2 * lb + ld || -1);
      const midi = 69 + 12 * Math.log2(((k + Math.max(-0.5, Math.min(0.5, off))) * hz) / 440);
      const w = Math.sqrt(y) * Math.exp(-0.5 * ((midi - 60) / 16) ** 2);
      const p = (((midi % 12) + 12) % 12) * (BINS / 12), i = Math.floor(p), f = p - i;
      c[i % BINS] += w * (1 - f); c[(i + 1) % BINS] += w * f;
      if (midi < 56) { bass[i % BINS] += Math.sqrt(y) * (1 - f); bass[(i + 1) % BINS] += Math.sqrt(y) * f; }
    }
    for (let i = 0; i < BINS; i++) { this.chroma.push(c[i]); this.bass.push(bass[i]); }
  }

  finish(beatTimes?: number[]): Analysis {
    if (this.frames % PEAK_FRAMES) this.flushPeak(Math.floor(this.frames / PEAK_FRAMES));
    const delay = this.dec.delay / this.sampleRate, dur = this.frames / this.sampleRate;
    // The flux peaks around the middle of the window (offset measured on synthetic drums).
    const onsetTime = (i: number) => (i * ONSET_HOP + ONSET_N * 0.44) / this.low - delay;
    const tempo = findTempo(this.onset.view, this.low / ONSET_HOP, onsetTime, dur);
    const n = this.chroma.n / BINS, tuning = findTuning(this.chroma.view);
    const fold = (src: Float32Array, i: number) => {
      const o = new Float64Array(12);
      for (let b = 0; b < BINS; b++) o[(Math.round((b * 100 * 12) / BINS / 100 - tuning / 100) + 12) % 12] += src[i * BINS + b];
      return o;
    };
    const chroma: Float64Array[] = [], bass: Float64Array[] = [];
    for (let i = 0; i < n; i++) { chroma.push(fold(this.chroma.view, i)); bass.push(fold(this.bass.view, i)); }
    const time = (i: number) => (i * CHROMA_HOP + CHROMA_N / 2) / this.low - delay;
    const beats = beatTimes ?? (tempo ? beatList(tempo, dur) : Array.from({ length: Math.ceil(dur / 0.5) }, (_, i) => i * 0.5));
    return { tempo, key: findKey(chroma), tuning, chords: findChords(chroma, bass, time, beats, dur) };
  }
}

/** Beat times over the whole song. */
export function beatList(t: { bpm: number; first: number; beats?: number[] }, dur: number): number[] {
  if (t.beats?.length) return t.beats.filter((x) => x >= 0 && x < dur);
  const p = 60 / t.bpm, out: number[] = [];
  if (!(p > 0.05)) return out;
  const k0 = Math.ceil(-t.first / p - 1e-9);
  for (let k = k0; t.first + k * p < dur; k++) out.push(t.first + k * p);
  return out;
}

export function findTempo(raw: Float32Array, fps: number, time: (i: number) => number, dur: number): TempoEstimate | null {
  const n = raw.length;
  if (n < fps * 3) return null;
  // Local mean removed: only what stands out from the last second counts.
  const env = new Float64Array(n), half = Math.round(fps / 2);
  let sum = 0;
  for (let i = -half; i < n; i++) {
    if (i + half < n) sum += raw[i + half];
    if (i - half - 1 >= 0) sum -= raw[i - half - 1];
    if (i >= 0) env[i] = Math.max(0, raw[i] - (sum / (Math.min(n - 1, i + half) - Math.max(0, i - half) + 1)) * 1.1);
  }
  let energy = 0;
  for (const v of env) energy += v * v;
  if (energy / n < 1e-4) return null;
  const smooth = new Float64Array(n);
  for (let i = 0; i < n; i++) smooth[i] = env[i] * 0.4 + ((env[i - 1] ?? 0) + (env[i + 1] ?? 0)) * 0.24 + ((env[i - 2] ?? 0) + (env[i + 2] ?? 0)) * 0.06;

  const maxLag = Math.min(n - 1, Math.ceil((60 / 40) * fps * 4) + 2), acf = new Float64Array(maxLag + 1);
  for (let l = 0; l <= maxLag; l++) { let s = 0; for (let i = l; i < n; i++) s += smooth[i] * smooth[i - l]; acf[l] = s / (n - l * 0.5); }
  const at = (x: number) => { const i = Math.floor(x); return i + 1 > maxLag ? 0 : acf[i] + (acf[i + 1] - acf[i]) * (x - i); };
  let best = 0, period = 0;
  for (let bpm = 40; bpm <= 240; bpm *= 1.002) {
    const l = (60 / bpm) * fps;
    const s = (at(l) + 0.8 * at(2 * l) + 0.6 * at(3 * l) + 0.8 * at(4 * l)) * Math.exp(-0.5 * (Math.log2(bpm / 118) / 0.85) ** 2);
    if (s > best) { best = s; period = l; }
  }
  if (!period) return null;

  // Beats by dynamic programming: strong onsets, spaced like the period.
  const score = new Float64Array(n), back = new Int32Array(n).fill(-1);
  const sd = Math.sqrt(energy / n), tight = 120;
  const from = Math.round(period * 0.5), to = Math.round(period * 2), cost = new Float64Array(to + 1);
  for (let l = from; l <= to; l++) cost[l] = -tight * Math.log(l / period) ** 2;
  for (let i = 0; i < n; i++) {
    let m = -Infinity, w = -1;
    for (let l = from; l <= to && l <= i; l++) { const v = score[i - l] + cost[l]; if (v > m) { m = v; w = i - l; } }
    score[i] = smooth[i] / sd + (w >= 0 && m > 0 ? m : 0);
    back[i] = w >= 0 && m > 0 ? w : -1;
  }
  let end = n - 1;
  for (let i = Math.max(0, n - to); i < n; i++) if (score[i] > score[end]) end = i;
  const idx: number[] = [];
  for (let i = end; i >= 0; i = back[i]) idx.push(i);
  idx.reverse();
  if (idx.length < 4) return null;
  // Beats laid over silence at both ends are not beats of the song.
  const lvl = idx.reduce((s, i) => s + smooth[i], 0) / idx.length;
  while (idx.length > 4 && smooth[idx[0]] < lvl * 0.2) idx.shift();
  while (idx.length > 4 && smooth[idx[idx.length - 1]] < lvl * 0.2) idx.pop();
  const peak = (i: number) => { const a = smooth[i - 1] ?? 0, b = smooth[i], c = smooth[i + 1] ?? 0, d = a - 2 * b + c; return i + (d < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / d)) : 0); };
  const times = idx.map((i) => time(peak(i)));

  // Straight line through the beats, without the ones that fall far from it.
  let keep = times.map((t, i) => [i, t]), slope = 0, base = 0;
  for (let pass = 0; pass < 4; pass++) {
    const k = keep.length, mx = keep.reduce((s, p) => s + p[0], 0) / k, my = keep.reduce((s, p) => s + p[1], 0) / k;
    slope = keep.reduce((s, p) => s + (p[0] - mx) * (p[1] - my), 0) / keep.reduce((s, p) => s + (p[0] - mx) ** 2, 0);
    base = my - slope * mx;
    const next = times.map((t, i) => [i, t]).filter(([i, t]) => Math.abs(t - base - slope * i) < Math.max(0.02, slope * 0.06));
    if (next.length < 4) break;
    keep = next;
  }
  const steady = keep.length / times.length;
  const onBeat = idx.reduce((s, i) => s + smooth[i], 0) / idx.length, mean = smooth.reduce((s, v) => s + v, 0) / n;
  const contrast = Math.max(0, Math.min(1, (onBeat / (mean + 1e-9) - 1.5) / 4));
  if (steady >= 0.6 && slope > 0) {
    return { bpm: Math.round((60 / slope) * 100) / 100, first: Math.max(0, base), confidence: Math.round(contrast * steady * 100) / 100 };
  }
  const gaps = times.slice(1).map((t, i) => t - times[i]).sort((a, b) => a - b);
  return { bpm: Math.round((60 / gaps[gaps.length >> 1]) * 10) / 10, first: Math.max(0, times[0]), confidence: Math.round(contrast * 70) / 100, beats: times.map((t) => Math.round(t * 1000) / 1000) };
}

/** Distance of the whole song from A = 440 Hz, in cents (-50 to 50). */
function findTuning(ch: Float32Array): number {
  const per = BINS / 12;
  let x = 0, y = 0;
  for (let i = 0; i < ch.length; i++) { const a = (2 * Math.PI * (i % per)) / per; x += ch[i] * Math.cos(a); y += ch[i] * Math.sin(a); }
  return x || y ? Math.round((Math.atan2(y, x) / (2 * Math.PI)) * 100) : 0;
}

// Relative weight of each degree, after the listening tests of Krumhansl and Kessler (1982).
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function correlate(a: ArrayLike<number>, b: number[], shift: number): number {
  let ma = 0, mb = 0;
  for (let i = 0; i < 12; i++) { ma += a[i] / 12; mb += b[i] / 12; }
  let s = 0, x = 0, y = 0;
  for (let i = 0; i < 12; i++) { const u = a[(i + shift) % 12] - ma, v = b[i] - mb; s += u * v; x += u * u; y += v * v; }
  return x && y ? s / Math.sqrt(x * y) : 0;
}

export function findKey(chroma: ArrayLike<number>[]): KeyEstimate | null {
  const sum = new Float64Array(12);
  let used = 0;
  for (const c of chroma) { let t = 0; for (let i = 0; i < 12; i++) t += c[i]; if (t < 1e-6) continue; used++; for (let i = 0; i < 12; i++) sum[i] += c[i] / t; }
  if (used < 8) return null;
  const all: { root: number; minor: boolean; r: number }[] = [];
  for (let k = 0; k < 12; k++) { all.push({ root: k, minor: false, r: correlate(sum, MAJOR, k) }); all.push({ root: k, minor: true, r: correlate(sum, MINOR, k) }); }
  all.sort((a, b) => b.r - a.r);
  const [a, b] = all;
  return { root: a.root, minor: a.minor, confidence: Math.round(Math.max(0, Math.min(1, a.r)) * Math.min(1, 0.35 + (a.r - b.r) * 5) * 100) / 100 };
}

const SHAPES: [string, number[]][] = [['', [0, 4, 7]], ['m', [0, 3, 7]], ['7', [0, 4, 7, 10]]];

/** What a chord leaves in the chroma: each note with its harmonics (octave, fifth, third). */
function templates() {
  return Array.from({ length: 12 }, (_, root) => SHAPES.map(([q, notes]) => {
    const v = new Float64Array(12);
    for (const k of notes) for (const [i, w] of [[0, 1], [7, 0.3], [4, 0.12]]) v[(root + k + i) % 12] += w;
    let s = 0;
    for (const x of v) s += x * x;
    for (let i = 0; i < 12; i++) v[i] /= Math.sqrt(s);
    return { root, q, v };
  })).flat();
}

export function findChords(chroma: ArrayLike<number>[], bass: ArrayLike<number>[], time: (i: number) => number, beats: number[], dur: number): ChordSpan[] {
  if (!chroma.length || !beats.length) return [];
  const T = templates(), N = T.length, marks = [...(beats[0] > 0.3 ? [0] : []), ...beats], rows: Float64Array[] = [];
  let i = 0;
  for (let b = 0; b < marks.length; b++) {
    const from = marks[b], to = marks[b + 1] ?? dur, c = new Float64Array(12), low = new Float64Array(12), pad = Math.min(0.08, (to - from) * 0.2);
    while (i < chroma.length && time(i) < from + pad) i++;
    let j = i, used = 0;
    // A beat shorter than the analysis step takes the nearest frame.
    if (j >= chroma.length) j = chroma.length - 1;
    do { for (let k = 0; k < 12; k++) { c[k] += chroma[j][k]; low[k] += bass[j][k]; } j++; used++; } while (j < chroma.length && time(j) < to - pad);
    let s = 0, ls = 0;
    for (let k = 0; k < 12; k++) { s += c[k] * c[k]; ls = Math.max(ls, low[k]); }
    const row = new Float64Array(N + 1);
    if (s / used < 1e-4) row[N] = 1; else {
      for (let t = 0; t < N; t++) {
        let d = 0;
        for (let k = 0; k < 12; k++) d += T[t].v[k] * c[k];
        row[t] = d / Math.sqrt(s) + (ls ? (0.08 * low[T[t].root]) / ls : 0) - (T[t].q === '7' ? 0.03 : 0);
      }
      row[N] = 0.62;
    }
    rows.push(row);
  }
  // Most likely sequence: changing chord costs a little, which removes one-beat accidents.
  const CHANGE = 0.09, back: Int16Array[] = [];
  let cur = Float64Array.from(rows[0]);
  for (let b = 1; b < rows.length; b++) {
    let best = 0;
    for (let s = 1; s <= N; s++) if (cur[s] > cur[best]) best = s;
    const nx = new Float64Array(N + 1), bk = new Int16Array(N + 1);
    for (let s = 0; s <= N; s++) { const stay = cur[s] >= cur[best] - CHANGE; bk[s] = stay ? s : best; nx[s] = rows[b][s] + (stay ? cur[s] : cur[best] - CHANGE); }
    back.push(bk); cur = nx;
  }
  let s = 0;
  for (let k = 1; k <= N; k++) if (cur[k] > cur[s]) s = k;
  const path = [s];
  for (let b = back.length - 1; b >= 0; b--) path.push((s = back[b][s]));
  path.reverse();
  const out: ChordSpan[] = [];
  path.forEach((st, b) => {
    const last = out[out.length - 1], root = st === N ? -1 : T[st].root, q = st === N ? '' : T[st].q, end = marks[b + 1] ?? dur;
    if (last && last.root === root && last.q === q) last.end = end; else out.push({ t: marks[b], end, root, q });
  });
  return out;
}
