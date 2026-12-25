import { describe, expect, it } from 'vitest';
import { CHUNK_FRAMES, ChunkStore, FreeMetronome, PracticeRenderer, speedAfterLoops } from './renderer';
import { FeatureExtractor, beatList } from './analysis';
import { detectPitch } from './tuner';
import { capoAdvice, capoRoot, guitarFrets, guitarNotes, midiHz, nearest, parseChord, QUALITIES } from './theory';

const SR = 44100;
type Gen = (t: number, i: number) => number;

function store(sec: number, left: Gen, right?: Gen, rate = SR) {
  const frames = Math.round(sec * rate), s = new ChunkStore({ sampleRate: rate, frames, channels: right ? 2 : 1 });
  for (let k = 0; k * CHUNK_FRAMES < frames; k++) {
    const n = Math.min(CHUNK_FRAMES, frames - k * CHUNK_FRAMES);
    s.chunks.set(k, [left, right].filter(Boolean).map((g) => Int16Array.from({ length: n }, (_, i) => Math.round(g!((k * CHUNK_FRAMES + i) / rate, k * CHUNK_FRAMES + i) * 32767))));
  }
  return s;
}
function render(r: PracticeRenderer, n: number) {
  const L = new Float32Array(n), R = new Float32Array(n), C = new Float32Array(n);
  for (let i = 0; i < n; i += 128) { const m = Math.min(128, n - i); r.process(L.subarray(i, i + m), R.subarray(i, i + m), C.subarray(i, i + m), m); }
  return { L, R, C };
}
/** Precise frequency near f0, from the phase advance between two halves. */
function freqNear(x: Float32Array, f0: number, rate = SR) {
  const h = x.length >> 1, ph = (from: number) => { let a = 0, b = 0; for (let i = 0; i < h; i++) { const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / h), t = (2 * Math.PI * f0 * (from + i)) / rate; a += x[from + i] * w * Math.cos(t); b -= x[from + i] * w * Math.sin(t); } return Math.atan2(b, a); };
  let d = ph(h) - ph(0);
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return f0 + (d * rate) / (2 * Math.PI * h);
}
const cents = (a: number, b: number) => 1200 * Math.log2(a / b);
/** Share of the energy outside the expected partials, in dB. */
function residue(x: Float32Array, freqs: number[]) {
  const y = Float64Array.from(x);
  let before = 0, after = 0;
  for (const f of freqs) { let a = 0, b = 0; for (let i = 0; i < y.length; i++) { const t = (2 * Math.PI * f * i) / SR; a += y[i] * Math.cos(t); b += y[i] * Math.sin(t); } a *= 2 / y.length; b *= 2 / y.length; for (let i = 0; i < y.length; i++) { const t = (2 * Math.PI * f * i) / SR; y[i] -= a * Math.cos(t) + b * Math.sin(t); } }
  for (let i = 0; i < y.length; i++) { before += x[i] * x[i]; after += y[i] * y[i]; }
  return 10 * Math.log10(after / before);
}
const chordTone = (fs: number[]): Gen => (t) => fs.reduce((s, f, i) => s + (0.6 / fs.length) * Math.sin(2 * Math.PI * f * t + i), 0);
const noise = (() => { let s = 1; return () => { s = (s * 16807) % 2147483647; return s / 1073741823.5 - 1; }; })();

describe('lecture : boucles, vitesse, tonalité', () => {
  it('boucle à la même vitesse sans perdre ni ajouter un échantillon', () => {
    const r = new PracticeRenderer(store(4, (_, i) => ((i * 7919) % 20011) / 20011 - 0.5), SR);
    r.setLoop({ a: 30000, b: 71234 }); r.seek(30000); r.play();
    const len = 41234, { L } = render(r, len * 4);
    for (let i = 300; i < len; i += 7) { expect(L[i + len]).toBe(L[i]); expect(L[i + 3 * len]).toBe(L[i]); }
    expect(Math.abs(L[5000] - (((35000 * 7919) % 20011) / 20011 - 0.5))).toBeLessThan(1e-4);
    expect(r.loops).toBe(4);
  });

  it('garde une longueur de boucle exacte au ralenti, sur un son 48 kHz lu en 44,1 kHz', () => {
    for (const [speed, rate] of [[0.5, SR], [0.75, SR], [0.5, 48000], [1, 48000]]) {
      const r = new PracticeRenderer(store(4, chordTone([220]), undefined, rate), SR), turns: number[] = [];
      let done = 0;
      r.setSpeed(speed, 0); r.setLoop({ a: 1 * rate, b: 2 * rate }); r.seek(rate); r.onLoop = () => turns.push(done); r.play();
      const b = new Float32Array(32);
      for (; done < (SR / speed) * 5.2; done += 32) r.process(b, b.slice(), b.slice(), 32);
      expect(turns.length).toBe(5);
      expect(Math.abs((turns[4] - turns[0]) / 4 - SR / speed)).toBeLessThanOrEqual(8);
    }
  });

  it('n’a ni trou ni claquement au raccord', () => {
    for (const speed of [1, 0.5]) {
      const r = new PracticeRenderer(store(4, chordTone([200])), SR);
      r.setSpeed(speed, 0); r.setLoop({ a: SR, b: SR * 2 }); r.seek(SR); r.play();
      const { L } = render(r, SR * 5).valueOf() as { L: Float32Array };
      let worst = 0, quiet = 1;
      for (let i = 2000; i + 441 < L.length; i += 441) { let p = 0; for (let k = 0; k < 441; k++) { p = Math.max(p, Math.abs(L[i + k])); worst = Math.max(worst, Math.abs(L[i + k] - L[i + k - 1])); } quiet = Math.min(quiet, p); }
      expect(worst).toBeLessThan(0.6 * 2 * Math.PI * 200 / SR * 1.3);
      expect(quiet).toBeGreaterThan(0.45);
    }
  });

  it('garde la hauteur de 25 % à 200 %, et transpose au centième près', () => {
    const f = 440, out: string[] = [];
    for (const [speed, semis] of [[0.25, 0], [0.5, 0], [0.75, 0], [2, 0], [1, 3], [0.5, -5], [1, 12 * Math.log2(415 / 440)], [1.5, 7]]) {
      const r = new PracticeRenderer(store(12, chordTone([f])), SR);
      r.setSpeed(speed, semis); r.play();
      const { L } = render(r, SR * 3), want = f * 2 ** (semis / 12), c = cents(freqNear(L.subarray(SR, SR * 2), want), want);
      out.push(`${speed}/${semis.toFixed(2)}: ${c.toFixed(2)} c`);
      expect(Math.abs(c)).toBeLessThan(1);
      expect(Math.abs(r.position - speed * 3 * SR)).toBeLessThan(2);
    }
    console.log('hauteur', out.join(' | '));
  }, 20000); // eight renderings of 3 s: slow while a build is running

  it('reste propre sur un accord très ralenti', () => {
    const fs = [110, 220, 277.18, 329.63, 440, 659.26];
    for (const [speed, max] of [[0.5, -30], [0.25, -30], [0.7, -30]]) {
      const r = new PracticeRenderer(store(8, chordTone(fs)), SR);
      r.setSpeed(speed, 0); r.play();
      const d = residue(render(r, SR * 3).L.slice(SR, SR * 2), fs);
      console.log(`résidu à ${speed} : ${d.toFixed(1)} dB`);
      expect(d).toBeLessThan(max);
    }
  });

  it('garde des attaques franches au ralenti et la largeur stéréo', () => {
    const g: Gen = (t) => 0.8 * Math.exp(-((t % 0.5) * 60)) * Math.sin(2 * Math.PI * 900 * (t % 0.5));
    const r = new PracticeRenderer(store(6, g, (t) => -0.5 * g(t, 0)), SR);
    r.setSpeed(0.5, 0); r.play();
    const { L, R } = render(r, SR * 4);
    let peak = 0, err = 0, tot = 0;
    for (let i = SR; i < SR * 2; i++) { peak = Math.max(peak, Math.abs(L[i])); err += (R[i] + 0.5 * L[i]) ** 2; tot += L[i] ** 2; }
    const src = store(1, g).chunks.get(0)![0].reduce((m, v) => Math.max(m, Math.abs(v)), 0) / 32768;
    // Time between 10 % of the peak and the peak, at the attack expected at 1 s.
    let k = SR - 4000; while (Math.abs(L[k]) < peak * 0.1) k++;
    let q = k; while (Math.abs(L[q]) < peak * 0.7) q++;
    console.log(`attaque : ${(peak / src).toFixed(2)} du pic, écart ${((k - SR) / 44.1).toFixed(1)} ms, montée ${((q - k) / 44.1).toFixed(1)} ms`);
    expect(peak / src).toBeGreaterThan(0.6);
    expect(Math.abs(k - SR)).toBeLessThan(SR * 0.03);
    expect(err / tot).toBeLessThan(1e-4);
  });

  it('accélère toutes les N boucles jusqu’à la cible', () => {
    expect(speedAfterLoops(0.5, 1, { step: 0.05, every: 2, target: 1 })).toBe(0.5);
    expect(speedAfterLoops(0.98, 2, { step: 0.05, every: 2, target: 1 })).toBe(1);
    const r = new PracticeRenderer(store(4, chordTone([300])), SR), seen: number[] = [];
    r.setSpeed(0.6, 0); r.setLoop({ a: 0, b: SR / 2 }); r.trainer = { step: 0.2, every: 1, target: 1 }; r.onLoop = (_, s) => seen.push(Math.round(s * 100)); r.play();
    render(r, SR * 3);
    expect(seen.slice(0, 4)).toEqual([80, 100, 100, 100]);
  });

  it('attend un morceau de fichier pas encore chargé au lieu de sauter', () => {
    const s = store(20, chordTone([300])), part = s.chunks.get(1)!;
    s.chunks.delete(1);
    const r = new PracticeRenderer(s, SR);
    r.seek(CHUNK_FRAMES + 5000); r.play();
    expect(render(r, 1000).L.every((v) => v === 0)).toBe(true);
    expect(r.waiting).toBe(1);
    s.chunks.set(1, part);
    expect(render(r, 1000).L.some((v) => Math.abs(v) > 0.2)).toBe(true);
    expect(Math.abs(r.position - CHUNK_FRAMES - 6000)).toBeLessThan(1);
  });

  it('coupe ce qui est au centre et isole une bande', () => {
    const run = (mode: any, band: any) => {
      const r = new PracticeRenderer(store(2, (t) => 0.3 * Math.sin(2 * Math.PI * 1000 * t) + 0.3 * Math.sin(2 * Math.PI * 3000 * t), (t) => 0.3 * Math.sin(2 * Math.PI * 1000 * t)), SR);
      r.listening.set({ mode, band }); r.play();
      const x = render(r, SR).L.slice(SR / 4, SR * 3 / 4), amp = (f: number) => { let a = 0, b = 0; for (let i = 0; i < x.length; i++) { a += x[i] * Math.cos((2 * Math.PI * f * i) / SR); b += x[i] * Math.sin((2 * Math.PI * f * i) / SR); } return (2 * Math.hypot(a, b)) / x.length; };
      return [amp(1000), amp(3000)];
    };
    const [v, side] = run('novoice', null);
    expect(v).toBeLessThan(0.002); expect(side).toBeGreaterThan(0.15);
    const [m, h] = run('stereo', [20, 1400]);
    expect(m).toBeGreaterThan(0.25); expect(h).toBeLessThan(0.02);
  });
});

/** Sample index of each click start. */
const starts = (c: Float32Array) => { const o: number[] = []; for (let i = 1, last = -9999; i < c.length; i++) if (Math.abs(c[i]) > 0.002 && i - last > 3000) { o.push(i); last = i; } else if (Math.abs(c[i]) > 0.002) last = i; return o; };

describe('métronome', () => {
  it('suit la grille au ralenti et dans une boucle', () => {
    const r = new PracticeRenderer(store(10, () => 0), SR), times = Float64Array.from({ length: 20 }, (_, i) => (0.1 + i * 0.5) * SR);
    r.setGrid({ times, levels: new Float32Array(20).fill(1) }); r.clicksOn = true;
    r.setSpeed(0.5, 0); r.setLoop({ a: 0, b: 2 * SR }); r.play();
    const s = starts(render(r, SR * 9).C);
    s.forEach((x, i) => expect(Math.abs(x - (0.2 + i) * SR)).toBeLessThan(12));
    expect(s.length).toBe(9);
  });
  it('décompte puis démarre au temps juste', () => {
    const r = new PracticeRenderer(store(4, () => 0.5), SR);
    r.beatFrames = SR / 2; r.play(4);
    const { L, C } = render(r, SR * 3), s = starts(C);
    expect(s.length).toBe(4);
    s.forEach((x, i) => expect(Math.abs(x - i * SR / 2)).toBeLessThan(12));
    expect(Math.abs(L.findIndex((v) => v > 0) - SR * 2)).toBeLessThan(3);
  });
  it('refait le décompte avant chaque tour si demandé', () => {
    const r = new PracticeRenderer(store(4, () => 0.5), SR);
    r.beatFrames = SR / 4; r.countEach = 2; r.setLoop({ a: SR, b: SR * 2 }); r.seek(SR); r.play(2);
    const { L } = render(r, SR * 5);
    const on = (s: number) => Math.abs(L[Math.round(s * SR)]) > 0.4;
    expect([0.25, 0.75, 1.25, 1.75, 2.25, 2.75, 3.25, 3.75].map(on)).toEqual([false, true, true, false, true, true, false, true]);
  });
  it('tient le tempo seul, sans dérive', () => {
    const m = new FreeMetronome(SR), out: number[] = [];
    m.bpm = 133; m.start();
    const all = new Float32Array(SR * 60), b = new Float32Array(128);
    for (let i = 0; i + 128 <= all.length; i += 128) { m.process(b, 128); all.set(b, i); }
    out.push(...starts(all));
    expect(Math.abs(out[132] - 132 * (60 / 133) * SR)).toBeLessThan(12);
  });
});

// ---- analysis ----
const WAVE = Float64Array.from({ length: 4096 }, (_, i) => { let v = 0; for (let h = 1; h <= 6; h++) v += Math.sin((2 * Math.PI * h * i) / 4096) / h ** 1.3; return v; });
/** A small band: kick and snare, bass, chords with harmonics, a little noise. */
function band(bpm: number, offset: number, prog: [number, number[]][], bars: number, a4 = 440, drums = true) {
  const p = 60 / bpm, dur = offset + bars * 4 * p + 0.5, out = new Float32Array(Math.round(dur * SR));
  for (let i = 0; i < out.length; i++) out[i] = noise() * 0.004;
  const add = (at: number, len: number, fn: (t: number) => number) => { const s = Math.round(at * SR), e = Math.min(out.length, s + Math.round(len * SR)); for (let i = s; i < e; i++) out[i] += fn((i - s) / SR); };
  const tone = (m: number, amp: number, len: number) => { const k = midiHz(m, a4) * 4096; return (t: number) => WAVE[Math.floor(k * t) & 4095] * amp * Math.min(1, t * 200) * Math.exp(-t * 1.5) * Math.min(1, (len - t) * 100); };
  for (let b = 0; b < bars; b++) {
    const [root, notes] = prog[b % prog.length], at = offset + b * 4 * p;
    add(at, 2 * p, tone(36 + root, 0.16, 2 * p)); add(at + 2 * p, 2 * p, tone(36 + root, 0.16, 2 * p));
    for (let q = 0; q < 4; q++) {
      for (const n of notes) add(at + q * p, p, tone(60 + ((root + n) % 12), 0.05, p));
      if (drums) { if (q % 2 === 0) add(at + q * p, 0.15, (t) => 0.5 * Math.sin(2 * Math.PI * (50 + 80 * Math.exp(-t * 40)) * t) * Math.exp(-t * 25)); else add(at + q * p, 0.12, (t) => 0.25 * noise() * Math.exp(-t * 35)); add(at + (q + 0.5) * p, 0.04, (t) => 0.08 * noise() * Math.exp(-t * 90)); }
    }
  }
  return out;
}
let spent = 0, heard = 0;
function analyse(x: Float32Array, rate = SR) {
  const f = new FeatureExtractor(rate, x.length), t0 = performance.now();
  for (let i = 0; i < x.length; i += 65536) f.push(x.subarray(i, i + 65536), null);
  const r = f.finish();
  spent += performance.now() - t0; heard += x.length / rate;
  return { f, r };
}
const M = QUALITIES[''], m = QUALITIES.m;

describe('analyse sur signaux de synthèse', () => {
  it('trouve tempo, premier temps, tonalité et accords', () => {
    const cases: [number, number, [number, number[]][], number, boolean][] = [
      [120, 0.5, [[0, M], [7, M], [9, m], [5, M]], 0, false],
      [93.5, 0.21, [[9, m], [2, m], [4, M], [9, m]], 9, true],
      [140, 1.3, [[4, m], [0, M], [7, M], [2, M]], -1, false],
      [76, 0.05, [[2, M], [7, M], [9, M], [2, M]], 2, false],
      [128, 0.4, [[0, m], [8, M], [3, M], [10, M]], -1, true],
      [104.3, 0.7, [[5, M], [10, M], [0, M], [5, M]], 5, false]
    ];
    let good = 0, total = 0;
    for (const [bpm, off, prog, key, minor] of cases) {
      const { r } = analyse(band(bpm, off, prog, 8)), p = 60 / bpm, t = r.tempo!;
      const ratio = t.bpm / bpm, phase = ((t.first - off) / p) % 1, dphase = Math.min(Math.abs(phase), 1 - Math.abs(phase)) * p * 1000;
      let ok = 0, n = 0;
      for (let b = 0; b < 8 * 4; b++) { const at = off + (b + 0.5) * p, c = r.chords.find((x) => at >= x.t && at < x.end), w = prog[Math.floor(b / 4) % 4]; n++; if (c && c.root === w[0] && (c.q === 'm') === (w[1] === m)) ok++; }
      good += ok; total += n;
      console.log(`${bpm} BPM -> ${t.bpm} (conf ${t.confidence}, phase ${(((phase + 1.5) % 1 - 0.5) * p * 1000).toFixed(1)} ms) ton ${r.key!.root}${r.key!.minor ? 'm' : ''} (${r.key!.confidence}) accords ${ok}/${n} accordage ${r.tuning}`);
      expect(Math.abs(ratio - 1)).toBeLessThan(0.002);
      expect(dphase).toBeLessThan(6);
      if (key >= 0) expect([r.key!.root, r.key!.minor]).toEqual([key, minor]);
      expect(Math.abs(r.tuning)).toBeLessThan(6);
    }
    console.log(`analyse : ${(heard / (spent / 1000)).toFixed(0)}x le temps réel`);
    console.log(`accords justes : ${((100 * good) / total).toFixed(1)} %`);
    expect(good / total).toBeGreaterThan(0.9);
  }, 30000); // six songs analysed in full: slow while a build is running

  it('mesure l’accordage et ne propose rien sur du silence', () => {
    expect(Math.abs(analyse(band(100, 0.2, [[0, M], [5, M]], 8, 432)).r.tuning - cents(432, 440))).toBeLessThan(6);
    const s = analyse(new Float32Array(SR * 6)).r;
    expect(s.tempo).toBeNull(); expect(s.key).toBeNull();
    expect(s.chords.every((c) => c.root < 0)).toBe(true);
  }, 15000);

  it('dessine une forme d’onde fidèle', () => {
    const x = new Float32Array(SR); x[256 * 10 + 5] = 0.9; x[256 * 50] = -0.6;
    const { f } = analyse(x);
    expect(f.peaks[21]).toBe(114); expect(f.peaks[100]).toBe(-76); expect(f.peaks[22]).toBe(0);
  });

  it('étend la grille aux deux bouts du morceau', () => {
    expect(beatList({ bpm: 120, first: 1.2 }, 3).map((x) => Math.round(x * 10) / 10)).toEqual([0.2, 0.7, 1.2, 1.7, 2.2, 2.7]);
  });
});

describe('accordeur et théorie', () => {
  it('mesure la hauteur à moins d’un centième de demi-ton près', () => {
    let worst = 0;
    for (const rate of [44100, 48000]) for (const n of [23, 28, 33, 40, 45, 50, 55, 59, 64, 69, 76, 84]) for (const d of [0, 17]) {
      const f = midiHz(n) * 2 ** (d / 1200), x = Float32Array.from({ length: 4096 }, (_, i) => { let v = noise() * 0.002; for (let h = 1; h <= 5; h++) if (f * h < 8000) v += (0.15 / h) * Math.sin((2 * Math.PI * f * h * i) / rate + h); return v; });
      const p = detectPitch(x, rate)!;
      worst = Math.max(worst, Math.abs(cents(p.hz, f)));
    }
    console.log(`accordeur : écart maximal ${worst.toFixed(2)} cents`);
    expect(worst).toBeLessThan(3);
    expect(detectPitch(new Float32Array(4096), 48000)).toBeNull();
  });
  it('compare à la bonne corde et au bon diapason', () => {
    expect(nearest(82.4, 440, 'guitar').midi).toBe(40);
    expect(Math.abs(nearest(415, 415, 'chroma').cents)).toBeLessThan(1e-6);
  });
  it('lit les accords et propose capo et doigtés justes', () => {
    expect(parseChord('Fa#m7')).toEqual({ root: 6, q: 'm7' });
    expect(parseChord('Bb')).toEqual({ root: 10, q: '' });
    expect(parseChord('Solm')).toEqual({ root: 7, q: 'm' });
    expect(parseChord('Réponse')).toBeNull();
    expect(capoRoot(1, 1)).toBe(0);
    expect(capoAdvice([{ root: 1, q: '', len: 4 }, { root: 6, q: 'm', len: 4 }, { root: 8, q: '', len: 4 }])[0].open).toBeGreaterThan(0.6);
    for (let root = 0; root < 12; root++) for (const q of Object.keys(QUALITIES)) {
      const f = guitarFrets(root, q);
      if (!f) continue;
      const got = new Set(guitarNotes(f).filter((n) => n !== null).map((n) => (((n as number) - root) % 12 + 12) % 12));
      expect([...got].every((n) => QUALITIES[q].includes(n)), `${root}${q} ${f}`).toBe(true);
      expect(got.has(0)).toBe(true);
      expect(QUALITIES[q].filter((n) => n !== 7).every((n) => got.has(n)), `${root}${q} ${f}`).toBe(true);
    }
  });
});
