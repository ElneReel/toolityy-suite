/**
 * Plays decoded audio at any speed and pitch, with exact loops.
 * Pure code: the same class runs in the AudioWorklet, in the export worker and in the tests.
 *
 * Positions are in source frames. "Virtual" positions keep growing across loop turns;
 * `map` folds them back into the song, so the stretcher sees one continuous signal.
 */
import { Fft, hann } from './fft';

export const CHUNK_FRAMES = 1 << 19;

export interface PcmInfo { sampleRate: number; frames: number; channels: number }
export type ListenMode = 'stereo' | 'left' | 'right' | 'mono' | 'novoice';
export interface ListenSettings { mode: ListenMode; band: [number, number] | null }
export interface LoopRange { a: number; b: number }
export interface Trainer { step: number; every: number; target: number }
/** times in source frames, sorted; levels: 1 strong, 0.6 beat, 0.3 subdivision. */
export interface ClickGrid { times: Float64Array; levels: Float32Array }
export type ClickSound = 'clic' | 'bois' | 'doux';

export class ChunkStore {
  chunks = new Map<number, Int16Array[]>();
  constructor(public info: PcmInfo) {}
  has(frame: number): boolean {
    return frame < 0 || frame >= this.info.frames || this.chunks.has(Math.floor(frame / CHUNK_FRAMES));
  }
}

export function speedAfterLoops(speed: number, loops: number, t: Trainer | null): number {
  if (!t || t.every < 1 || !t.step || loops % t.every !== 0) return speed;
  const up = t.target >= speed;
  const next = speed + Math.abs(t.step) * (up ? 1 : -1);
  return up ? Math.min(t.target, next) : Math.max(t.target, next);
}

class Biquad {
  private x1 = 0; private x2 = 0; private y1 = 0; private y2 = 0;
  private b0 = 1; private b1 = 0; private b2 = 0; private a1 = 0; private a2 = 0;
  constructor(type: 'low' | 'high', freq: number, q: number, rate: number) {
    const w = (2 * Math.PI * Math.min(freq, rate * 0.49)) / rate, c = Math.cos(w), al = Math.sin(w) / (2 * q), a0 = 1 + al;
    const k = type === 'low' ? 1 - c : 1 + c;
    this.b0 = k / 2 / a0; this.b1 = (type === 'low' ? k : -k) / a0; this.b2 = this.b0;
    this.a1 = (-2 * c) / a0; this.a2 = (1 - al) / a0;
  }
  run(x: number): number {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = Math.abs(y) < 1e-20 ? 0 : y;
    return y;
  }
}

/** Fourth-order Butterworth, one chain per channel. */
const chain = (type: 'low' | 'high', f: number, rate: number) => [new Biquad(type, f, 0.5412, rate), new Biquad(type, f, 1.3066, rate)];

export class Listening {
  private mode: ListenMode = 'stereo';
  private band: Biquad[][] | null = null;
  private bass: Biquad[] = [];
  constructor(private rate: number) {}
  set(s: ListenSettings) {
    this.mode = s.mode;
    this.bass = chain('low', 140, this.rate);
    this.band = s.band ? [0, 1].map(() => [...(s.band![0] > 21 ? chain('high', s.band![0], this.rate) : []), ...(s.band![1] < 19000 ? chain('low', s.band![1], this.rate) : [])]) : null;
  }
  run(L: Float32Array, R: Float32Array, from: number, to: number) {
    if (this.mode === 'stereo' && !this.band) return;
    for (let i = from; i < to; i++) {
      let l = L[i], r = R[i];
      if (this.mode === 'left') r = l;
      else if (this.mode === 'right') l = r;
      else if (this.mode === 'mono') l = r = (l + r) / 2;
      else if (this.mode === 'novoice') {
        // What is identical on both sides disappears; the bass, usually centred too, is put back.
        let low = (l + r) / 2;
        for (const f of this.bass) low = f.run(low);
        l = r = (l - r) * 0.7 + low;
      }
      if (this.band) { for (const f of this.band[0]) l = f.run(l); for (const f of this.band[1]) r = f.run(r); }
      L[i] = l; R[i] = r;
    }
  }
}

/** Short synthetic metronome sounds, mixed into one mono buffer. */
export class Clicker {
  sound: ClickSound = 'clic';
  private voices: { t: number; level: number; at: number }[] = [];
  constructor(private rate: number) {}
  trigger(at: number, level: number) { if (this.voices.length < 16) this.voices.push({ t: 0, level, at }); }
  clear() { this.voices = []; }
  run(out: Float32Array, from: number, to: number) {
    if (!this.voices.length) return;
    const [f1, f2, decay] = this.sound === 'bois' ? [780, 1870, 90] : this.sound === 'doux' ? [440, 880, 38] : [1000, 0, 70];
    for (const v of this.voices) {
      const mul = v.level > 0.9 ? 1.5 : v.level < 0.5 ? 0.8 : 1;
      for (let i = Math.max(from, v.at); i < to; i++) {
        const t = v.t / this.rate;
        if (t > 0.15) break;
        const env = Math.exp(-t * decay) * Math.min(1, t * 2000) * v.level * 0.7;
        out[i] += env * (Math.sin(2 * Math.PI * f1 * mul * t) * (f2 ? 0.6 : 1) + (f2 ? 0.4 * Math.sin(2 * Math.PI * f2 * mul * t) : 0));
        v.t++;
      }
      v.at = 0;
    }
    this.voices = this.voices.filter((v) => v.t / this.rate <= 0.15);
  }
}

const RING = 1 << 15, MASK = RING - 1, PHASES = 512, SUB = 32, TAIL = 256;

export class PracticeRenderer {
  playing = false;
  ended = false;
  /** Chunk to load before going on, or -1. Output stays silent meanwhile. */
  waiting = -1;
  loops = 0;
  speed = 1;
  semis = 0;
  loop: LoopRange | null = null;
  trainer: Trainer | null = null;
  /** Beats of count-in replayed before each loop turn (0 = gapless loop). */
  countEach = 0;
  countBar = 4;
  /** Length of a beat in source frames, for the count-in. */
  beatFrames = 0;
  clicksOn = false;
  fade = 128;
  onLoop: ((loops: number, speed: number) => void) | null = null;

  readonly listening: Listening;
  readonly clicker: Clicker;
  private grid: ClickGrid | null = null;
  private n: number;
  private hs: number;
  private win: Float64Array;
  private fft: Fft;
  private zr: Float64Array; private zi: Float64Array; private pr: Float64Array; private pi: Float64Array;
  private lr: Float64Array; private li: Float64Array; // previous frame, before rotation
  private rr: Float64Array; private ri: Float64Array; // rotation of each bin
  private mag: Float64Array; private tl: Float64Array; private tr: Float64Array;
  private olaL: Float64Array; private olaR: Float64Array;
  private ringL = new Float32Array(RING); private ringR = new Float32Array(RING);
  private kernel = new Float32Array(0); private half = 16; private kernelFor = 0;
  private written = 0; private readPos = 0; private frame = -1; private centre = 0; private started = false;
  private segs: { m: number; v: number; slope: number }[] = [];
  private blocks = new Float64Array(32);
  private nextWrap = Infinity;
  private startPos = 0;
  private tailL = new Float32Array(TAIL); private tailR = new Float32Array(TAIL); private tailPos = TAIL;
  private fadeIn = 0; private fadeLen = 1;
  private counting: { left: number; total: number; wait: number; step: number } | null = null;

  constructor(private store: ChunkStore, readonly outRate: number) {
    const r = store.info.sampleRate;
    this.n = r > 64000 ? 8192 : r < 25000 ? 2048 : 4096;
    this.hs = this.n / 4;
    this.fft = new Fft(this.n);
    this.win = hann(this.n);
    const f = () => new Float64Array(this.n);
    this.zr = f(); this.zi = f(); this.pr = f(); this.pi = f(); this.lr = f(); this.li = f();
    this.rr = f(); this.ri = f(); this.mag = f(); this.tl = f(); this.tr = f(); this.olaL = f(); this.olaR = f();
    this.listening = new Listening(outRate);
    this.clicker = new Clicker(outRate);
    this.reset(0);
  }

  private get rate() { return Math.pow(2, this.semis / 12); }
  private get copy() { return Math.abs(this.speed / this.rate - 1) < 1e-9; }
  /** Stretched samples consumed per output sample. */
  private get step() { return (this.rate * this.store.info.sampleRate) / this.outRate; }

  /** Song position (source frames) of the next output sample. */
  get position(): number { return this.map(this.virtual()); }

  setGrid(g: ClickGrid | null) { this.grid = g && g.times.length ? g : null; }

  setSpeed(speed: number, semis: number) {
    const was = this.copy;
    speed = Math.max(0.25, Math.min(2, speed)); semis = Math.max(-24, Math.min(24, semis));
    if (speed === this.speed && semis === this.semis) return;
    // The stretcher takes a new speed at its next frame; only a change of method restarts it.
    const restart = was || Math.abs(speed / Math.pow(2, semis / 12) - 1) < 1e-9 || !this.playing, p = this.position;
    if (restart && this.playing && !this.counting) this.keepTail();
    this.speed = speed; this.semis = semis;
    if (restart) this.reset(p);
  }

  setLoop(loop: LoopRange | null) {
    const { frames, sampleRate } = this.store.info;
    if (loop) {
      const a = Math.max(0, Math.round(loop.a)), b = Math.min(frames, Math.round(loop.b));
      loop = b - a >= sampleRate * 0.05 ? { a, b } : null;
    }
    if (loop?.a === this.loop?.a && loop?.b === this.loop?.b) return;
    const p = this.position;
    if (this.playing && !this.counting) this.keepTail();
    this.loop = loop;
    this.loops = 0;
    this.reset(loop && p >= loop.b ? loop.a : p);
  }

  seek(frame: number) {
    if (this.playing && !this.counting) this.keepTail();
    this.ended = false;
    this.counting = null;
    const f = Math.max(0, Math.min(this.store.info.frames, frame));
    this.reset(this.loop && f >= this.loop.b ? this.loop.a : f);
  }

  play(countBeats = 0) {
    if (this.playing) return;
    if (this.ended) { this.ended = false; this.reset(this.loop?.a ?? 0); }
    else this.reset(this.position);
    this.loops = 0;
    this.tailPos = TAIL;
    this.playing = true;
    if (countBeats > 0) this.startCount(countBeats);
  }

  /** The caller fades its gain node out: here the sound simply stops. */
  pause() { const p = this.position; this.playing = false; this.counting = null; this.clicker.clear(); this.reset(p); }

  private startCount(beats: number) {
    const step = this.beatFrames > 0 ? (this.beatFrames / this.store.info.sampleRate) * this.outRate / this.speed : this.outRate / 2;
    this.counting = { left: beats, total: beats, wait: 0, step };
  }

  private map(v: number): number {
    const l = this.loop;
    if (!l || this.countEach > 0 || v < l.b) return v;
    return l.a + ((v - l.b) % (l.b - l.a));
  }

  private virtual(): number {
    const s = this.segs;
    let i = s.length - 1;
    while (i > 0 && s[i].m > this.readPos) i--;
    return i < 0 ? this.startPos : s[i].v + (this.readPos - s[i].m) * s[i].slope;
  }

  private reset(at: number) {
    this.startPos = at;
    this.written = 0; this.readPos = 0; this.frame = -1; this.started = false;
    this.centre = at - (this.hs * this.speed) / this.rate;
    this.segs = [];
    this.ringL.fill(0); this.ringR.fill(0); this.olaL.fill(0); this.olaR.fill(0);
    this.nextWrap = this.loop ? this.loop.b : Infinity;
    this.fadeIn = this.fadeLen = this.tailPos === 0 ? TAIL : this.fade;
    this.waiting = -1;
  }

  /** Renders a few more samples of the current sound, faded out under what comes next. */
  private keepTail() {
    this.tailL.fill(0); this.tailR.fill(0);
    if (this.waiting < 0) this.raw(this.tailL, this.tailR, 0, TAIL);
    this.tailPos = 0;
  }

  // ---- reading the song ----
  private fill(start: number, n: number, L: Float64Array | Float32Array, R: Float64Array | Float32Array, mask = -1, at = 0) {
    const { frames, channels } = this.store.info, l = this.countEach > 0 ? null : this.loop;
    const len = l ? l.b - l.a : 0, xf = l ? Math.min(Math.round(this.store.info.sampleRate * 0.004), len >> 2, l.a) : 0;
    let ci = -1, c: Int16Array[] | undefined;
    const sample = (i: number, ch: number): number => {
      if (i < 0 || i >= frames) return 0;
      const k = Math.floor(i / CHUNK_FRAMES);
      if (k !== ci) { ci = k; c = this.store.chunks.get(k); }
      return c ? c[ch][i - k * CHUNK_FRAMES] / 32768 : 0;
    };
    const rc = channels > 1 ? 1 : 0;
    for (let i = 0; i < n; i++) {
      let p = start + i;
      if (l && p >= l.b) p = l.a + ((p - l.b) % len);
      let a = sample(p, 0), b = rc ? sample(p, 1) : a;
      // The last 4 ms glide towards what precedes A: no click, and the length does not change.
      if (l && p >= l.b - xf && p < l.b) {
        const w = (p - (l.b - xf) + 1) / (xf + 1), a2 = sample(p - len, 0), b2 = rc ? sample(p - len, 1) : a2;
        a += (a2 - a) * w; b += (b2 - b) * w;
      }
      const o = mask < 0 ? i : (at + i) & mask;
      L[o] = a; R[o] = b;
    }
  }

  private ready(v: number): boolean {
    for (const d of [0, -this.n, this.n]) {
      const p = this.map(Math.max(0, v + d));
      if (!this.store.has(p)) { this.waiting = Math.floor(p / CHUNK_FRAMES); return false; }
    }
    this.waiting = -1;
    return true;
  }

  private makeCopy(): boolean {
    const n = 512, v = this.written === 0 ? Math.round(this.startPos) : this.segs[this.segs.length - 1].v + n;
    if (!this.ready(v)) return false;
    this.fill(v, n, this.ringL, this.ringR, MASK, this.written);
    this.addSeg(this.written, v, 1);
    this.written += n;
    return true;
  }

  private addSeg(m: number, v: number, slope: number) {
    this.segs.push({ m, v, slope });
    while (this.segs.length > 2 && this.segs[1].m <= this.readPos) this.segs.shift();
  }

  private makeFrame(): boolean {
    const { n, hs, win, zr, zi, pr, pi, lr, li, rr, ri, mag, tl, tr } = this, h = n / 2;
    if (!this.ready(this.centre)) return false;
    const c = Math.round(this.centre), ha = (hs * this.speed) / this.rate;
    this.fill(c - h, n, tl, tr);
    const B = n >> 5, now = Math.max(5, Math.floor((h - ha / 2) / B)), after = Math.floor((h + ha / 2 - 1) / B) + 1;
    const hit = this.attack(now, Math.max(now, after - 1));
    // An attack still to come is hidden until the window is centred on it: no echo before a drum hit.
    const next = this.attack(Math.max(now + 1, after), 31), cut = next < 0 ? n * 2 : next * B;
    for (let i = cut; i < n; i++) tl[i] = tr[i] = 0;
    for (let i = 0; i < n; i++) { zr[i] = tl[i] * win[i]; zi[i] = tr[i] * win[i]; }
    this.fft.run(zr, zi);
    const reset = !this.started || hit >= 0;
    if (reset) { rr.fill(1); ri.fill(0); this.started = true; } else {
      // Same signal one synthesis hop earlier: the phase step between both is the true one,
      // whatever the speed. Both channels turn together, which keeps the stereo image.
      this.fill(c - h - hs, n, tl, tr);
      for (let i = cut + hs; i < n; i++) tl[i] = tr[i] = 0;
      for (let i = 0; i < n; i++) { pr[i] = tl[i] * win[i]; pi[i] = tr[i] * win[i]; }
      this.fft.run(pr, pi);
      for (let k = 0; k <= h; k++) { const j = (n - k) & (n - 1); mag[k] = zr[k] * zr[k] + zi[k] * zi[k] + zr[j] * zr[j] + zi[j] * zi[j]; }
      const nr = tl, ni = tr; // scratch: new rotations
      let from = 0, peak = -1;
      const close = (to: number) => {
        let x = 1, y = 0;
        if (peak >= 0) {
          const k = peak, j = (n - k) & (n - 1);
          const a = lr[k] * pr[k] + li[k] * pi[k] + lr[j] * pr[j] + li[j] * pi[j];
          const b = li[k] * pr[k] - lr[k] * pi[k] - (li[j] * pr[j] - lr[j] * pi[j]);
          const u = rr[k] * a - ri[k] * b, w = rr[k] * b + ri[k] * a, m = Math.sqrt(u * u + w * w);
          if (m > 1e-12) { x = u / m; y = w / m; } else { x = rr[k]; y = ri[k]; }
        }
        for (let i = from; i < to; i++) { nr[i] = x; ni[i] = y; }
        from = to;
      };
      for (let k = 2; k <= h - 2; k++) {
        const m = mag[k];
        if (m > mag[k - 1] && m > mag[k - 2] && m >= mag[k + 1] && m >= mag[k + 2]) {
          if (peak >= 0) {
            let low = peak + 1;
            for (let i = peak + 1; i < k; i++) if (mag[i] < mag[low]) low = i;
            close(low);
          }
          peak = k;
        }
      }
      close(h + 1);
      for (let k = 0; k <= h; k++) { rr[k] = nr[k]; ri[k] = ni[k]; }
    }
    lr.set(zr); li.set(zi);
    for (let k = 0; k < n; k++) {
      const up = k > h, q = up ? n - k : k, x = rr[q], y = up ? -ri[q] : ri[q], a = zr[k], b = zi[k];
      zr[k] = a * x - b * y; zi[k] = a * y + b * x;
    }
    this.fft.run(zi, zr); // inverse
    const g = 1 / (1.5 * n), oL = this.olaL, oR = this.olaR;
    for (let i = 0; i < n; i++) { oL[i] += zr[i] * win[i] * g; oR[i] += zi[i] * win[i] * g; }
    if (this.frame >= 2) {
      const at = (this.frame - 2) * hs;
      for (let i = 0; i < hs; i++) { this.ringL[(at + i) & MASK] = oL[i]; this.ringR[(at + i) & MASK] = oR[i]; }
      this.written = at + hs;
    }
    oL.copyWithin(0, hs); oR.copyWithin(0, hs); oL.fill(0, n - hs); oR.fill(0, n - hs);
    this.addSeg(this.frame * hs, this.centre, ha / hs);
    this.frame++;
    this.centre += ha;
    return true;
  }

  /** First block, between two blocks of the window, where a sharp attack starts (-1 if none). */
  private attack(first: number, last: number): number {
    const { tl, tr } = this, B = this.n >> 5, e = this.blocks;
    if (first > last) return -1;
    for (let b = first - 4; b <= last; b++) { let s = 0; for (let i = b * B; i < b * B + B; i++) { const d = tl[i] - tl[i - 1], g = tr[i] - tr[i - 1]; s += d * d + g * g; } e[b] = s; }
    for (let b = first; b <= last; b++) if (e[b] > B * 1e-5 && e[b] > 2 * (e[b - 1] + e[b - 2] + e[b - 3] + e[b - 4])) return b;
    return -1;
  }
  // ---- output ----
  private buildKernel(step: number) {
    const fc = Math.min(1, 1 / step) * 0.97, half = Math.min(96, Math.ceil(16 / fc));
    this.half = half; this.kernelFor = step;
    const len = (half * 2 + 1) * PHASES;
    if (this.kernel.length !== len) this.kernel = new Float32Array(len);
    for (let p = 0; p < PHASES; p++) {
      let sum = 0;
      const o = p * (half * 2 + 1);
      for (let j = 0; j <= half * 2; j++) {
        const x = j - half - p / PHASES, u = x / (half + 1);
        const w = 0.42 + 0.5 * Math.cos(Math.PI * u) + 0.08 * Math.cos(2 * Math.PI * u);
        const s = Math.abs(x) < 1e-9 ? fc : Math.sin(Math.PI * fc * x) / (Math.PI * x);
        this.kernel[o + j] = s * w; sum += s * w;
      }
      for (let j = 0; j <= half * 2; j++) this.kernel[o + j] /= sum;
    }
  }

  private raw(L: Float32Array, R: Float32Array, from: number, n: number): boolean {
    const step = this.step, exact = Math.abs(step - 1) < 1e-9 && this.readPos === Math.floor(this.readPos);
    if (!exact && Math.abs(step - this.kernelFor) > 1e-12) this.buildKernel(step);
    const need = this.readPos + n * step + (exact ? 0 : this.half + 2);
    const copy = this.copy;
    while (this.written < need) if (!(copy ? this.makeCopy() : this.makeFrame())) return false;
    const { ringL, ringR, kernel, half } = this;
    if (exact) {
      for (let i = 0; i < n; i++) { const o = (this.readPos + i) & MASK; L[from + i] = ringL[o]; R[from + i] = ringR[o]; }
      this.readPos += n;
      return true;
    }
    const w = half * 2 + 1;
    for (let i = 0; i < n; i++) {
      const p = this.readPos + i * step, b = Math.floor(p), f = (p - b) * PHASES;
      const k0 = Math.floor(f), t = f - k0, o0 = k0 * w;
      // Between the last phase and the next sample, the kernel is phase 0 moved by one.
      const last = k0 === PHASES - 1, o1 = last ? 0 : o0 + w, sh = last ? 1 : 0;
      let l = 0, r = 0;
      for (let j = 0; j < w; j++) {
        const k = kernel[o0 + j] * (1 - t) + (j >= sh ? kernel[o1 + j - sh] : 0) * t, q = (b - half + j) & MASK;
        l += ringL[q] * k; r += ringR[q] * k;
      }
      L[from + i] = l; R[from + i] = r;
    }
    this.readPos += n * step;
    return true;
  }

  private clicksBetween(v0: number, v1: number, at: number, n: number) {
    const g = this.grid;
    if (!g || v1 <= v0) return;
    let a = v0;
    while (a < v1) {
      const m = this.map(a), l = this.countEach > 0 ? null : this.loop;
      const room = l && m < l.b ? l.b - m : Infinity, part = Math.min(v1 - a, room);
      let lo = 0, hi = g.times.length;
      while (lo < hi) { const k = (lo + hi) >> 1; if (g.times[k] < m) lo = k + 1; else hi = k; }
      for (; lo < g.times.length && g.times[lo] < m + part; lo++) this.clicker.trigger(at + Math.min(n - 1, Math.floor(((a - v0 + g.times[lo] - m) / (v1 - v0)) * n)), g.levels[lo]);
      a += Math.max(part, 1e-6);
    }
  }

  /** Fills the three buffers with n samples: the song (left, right) and the metronome. Returns how many are real. */
  process(L: Float32Array, R: Float32Array, click: Float32Array, n: number): number {
    L.fill(0, 0, n); R.fill(0, 0, n); click.fill(0, 0, n);
    let i = 0;
    while (i < n) {
      if (!this.playing) break;
      let len = Math.min(SUB, n - i);
      if (this.counting) {
        const c = this.counting;
        if (c.wait < 0.5) {
          if (c.left <= 0) { this.counting = null; continue; }
          this.clicker.trigger(i, (c.total - c.left) % Math.max(1, this.countBar) === 0 ? 1 : 0.6);
          c.left--; c.wait += c.step;
        }
        // Whole samples only; the fraction is carried over so that the count never drifts.
        len = Math.min(n - i, Math.max(1, Math.round(c.wait)));
        c.wait -= len;
        this.mixTail(L, R, i, len);
        this.clicker.run(click, i, i + len);
        i += len;
        continue;
      }
      const v0 = this.virtual();
      const each = this.countEach > 0 && this.loop;
      if (each) {
        const left = ((this.loop!.b - v0) / this.speed) * (this.outRate / this.store.info.sampleRate);
        if (left < 0.5) {
          this.keepTail(); this.turn();
          this.reset(this.loop!.a);
          this.startCount(this.countEach);
          continue;
        }
        len = Math.min(len, Math.max(1, Math.round(left)));
      }
      if (!this.raw(L, R, i, len)) break; // the missing part is being loaded
      const v1 = this.virtual();
      if (this.fadeIn > 0) for (let k = 0; k < len && this.fadeIn > 0; k++, this.fadeIn--) { const g = 1 - this.fadeIn / this.fadeLen; L[i + k] *= g; R[i + k] *= g; }
      this.mixTail(L, R, i, len);
      if (this.clicksOn) this.clicksBetween(v0, v1, i, len);
      this.clicker.run(click, i, i + len);
      i += len;
      if (!each) while (this.virtual() >= this.nextWrap) { this.nextWrap += this.loop!.b - this.loop!.a; this.turn(); }
      if (!this.loop && v1 >= this.store.info.frames) { this.playing = false; this.ended = true; }
    }
    this.listening.run(L, R, 0, i);
    return i;
  }

  private turn() {
    this.loops++;
    const s = speedAfterLoops(this.speed, this.loops, this.trainer);
    if (s !== this.speed) this.setSpeed(s, this.semis);
    this.onLoop?.(this.loops, this.speed);
  }

  private mixTail(L: Float32Array, R: Float32Array, at: number, n: number) {
    for (let k = 0; k < n && this.tailPos < TAIL; k++, this.tailPos++) {
      const g = 1 - (this.tailPos + 1) / TAIL;
      L[at + k] += this.tailL[this.tailPos] * g; R[at + k] += this.tailR[this.tailPos] * g;
    }
  }
}

/** Metronome used without any song: exact spacing, tempo changes taken at the next click. */
export class FreeMetronome {
  on = false; bpm = 120; beats = 4; sub = 1;
  accents: number[] = [1, 0.6, 0.6, 0.6];
  readonly clicker: Clicker;
  private wait = 0; private i = 0;
  onBeat: ((beat: number) => void) | null = null;
  constructor(private rate: number) { this.clicker = new Clicker(rate); }
  start() { this.on = true; this.wait = 0; this.i = 0; }
  stop() { this.on = false; this.clicker.clear(); }
  process(out: Float32Array, n: number) {
    out.fill(0, 0, n);
    if (!this.on) return;
    while (this.wait < n) {
      const beat = Math.floor(this.i / this.sub) % this.beats, main = this.i % this.sub === 0;
      const level = main ? (this.accents[beat] ?? 0.6) : 0.3;
      if (level > 0) this.clicker.trigger(Math.floor(this.wait), level);
      if (main) this.onBeat?.(beat);
      this.i = (this.i + 1) % (this.sub * this.beats);
      this.wait += (60 / this.bpm / this.sub) * this.rate;
    }
    this.wait -= n;
    this.clicker.run(out, 0, n);
  }
}
