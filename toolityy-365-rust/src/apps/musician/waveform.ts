/** Draws the overview and the zoomed waveform with beats, chords, markers and the loop. */
import { PEAK_FRAMES } from './analysis';

export interface Scene {
  peaks: Int8Array | null; rate: number; dur: number; now: number;
  from: number; len: number;
  loop: { a: number; b: number } | null; loopOn: boolean;
  beats: number[]; strong: (i: number) => boolean;
  chords: { t: number; end: number; name: string }[]; markers: { t: number; name: string }[];
}
export const CHORD_H = 24;

function setup(c: HTMLCanvasElement) {
  const k = window.devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
  if (c.width !== Math.round(w * k) || c.height !== Math.round(h * k)) { c.width = Math.round(w * k); c.height = Math.round(h * k); }
  const g = c.getContext('2d');
  if (!g || !w) return null;
  g.setTransform(k, 0, 0, k, 0, 0); g.clearRect(0, 0, w, h);
  const s = getComputedStyle(c), v = (n: string, d: string) => s.getPropertyValue(n).trim() || d;
  return { g, w, h, text: v('--t-text', '#222'), muted: v('--t-muted', '#777'), border: v('--t-border', '#ccc'), accent: v('--t-accent', '#557496'), warn: v('--t-warn', '#b58547'), surface: v('--t-surface-2', '#eee') };
}

function wave(g: CanvasRenderingContext2D, s: Scene, from: number, len: number, w: number, top: number, h: number) {
  const p = s.peaks;
  if (!p) return;
  const per = ((len / w) * s.rate) / PEAK_FRAMES, f0 = (from * s.rate) / PEAK_FRAMES, mid = top + h / 2, n = p.length / 2;
  g.beginPath();
  for (let x = 0; x < w; x++) {
    const a = Math.floor(f0 + x * per), b = Math.max(a + 1, Math.floor(f0 + (x + 1) * per));
    let lo = 0, hi = 0;
    for (let i = Math.max(0, a); i < b && i < n; i++) { if (p[i * 2] < lo) lo = p[i * 2]; if (p[i * 2 + 1] > hi) hi = p[i * 2 + 1]; }
    const y0 = mid - (hi / 127) * (h / 2 - 2), y1 = mid - (lo / 127) * (h / 2 - 2);
    g.rect(x, y0, 1, Math.max(1, y1 - y0));
  }
  g.fill();
}

export function drawOverview(c: HTMLCanvasElement, s: Scene) {
  const u = setup(c);
  if (!u || !s.dur) return;
  const { g, w, h } = u, X = (t: number) => (t / s.dur) * w;
  g.fillStyle = u.muted; wave(g, s, 0, s.dur, w, 0, h);
  if (s.loop) { g.globalAlpha = s.loopOn ? 0.3 : 0.14; g.fillStyle = u.warn; g.fillRect(X(s.loop.a), 0, Math.max(2, X(s.loop.b) - X(s.loop.a)), h); g.globalAlpha = 1; }
  g.fillStyle = u.accent;
  for (const m of s.markers) g.fillRect(X(m.t), 0, 2, h);
  g.strokeStyle = u.accent; g.lineWidth = 2; g.strokeRect(X(s.from) + 1, 1, Math.max(4, X(s.len) - 2), h - 2);
  g.fillStyle = u.text; g.fillRect(X(s.now) - 1, 0, 2, h);
}

export function drawDetail(c: HTMLCanvasElement, s: Scene) {
  const u = setup(c);
  if (!u || !s.dur) return;
  const { g, w, h } = u, X = (t: number) => ((t - s.from) / s.len) * w, end = s.from + s.len, top = CHORD_H + 16;
  if (s.loop) { g.globalAlpha = s.loopOn ? 0.22 : 0.1; g.fillStyle = u.warn; g.fillRect(X(s.loop.a), CHORD_H, X(s.loop.b) - X(s.loop.a), h); g.globalAlpha = 1; }
  // Beat lines, thinned out when they would touch each other.
  const gap = s.beats.length > 1 ? (w * (s.beats[1] - s.beats[0])) / s.len : 0;
  s.beats.forEach((t, i) => { if (t < s.from || t > end) return; const st = s.strong(i); if (!st && gap < 7) return; if (gap < 1.5) return; g.fillStyle = st ? u.muted : u.border; g.globalAlpha = st ? 0.7 : 1; g.fillRect(Math.round(X(t)), CHORD_H, 1, h); });
  g.globalAlpha = 1;
  g.fillStyle = u.accent; wave(g, s, s.from, s.len, Math.floor(w), top, h - top);
  g.font = '600 13px system-ui, sans-serif'; g.textBaseline = 'middle';
  for (const x of s.chords) {
    if (x.end < s.from || x.t > end) continue;
    const a = X(x.t), b = X(x.end);
    g.fillStyle = x.t <= s.now && s.now < x.end ? u.accent : u.surface; g.fillRect(a + 1, 0, Math.max(1, b - a - 2), CHORD_H - 3);
    if (b - a > 20) { g.save(); g.beginPath(); g.rect(a, 0, b - a - 2, CHORD_H); g.clip(); g.fillStyle = x.t <= s.now && s.now < x.end ? '#fff' : u.text; g.fillText(x.name, Math.max(a, 0) + 6, (CHORD_H - 3) / 2 + 1); g.restore(); }
  }
  for (const m of s.markers) if (m.t >= s.from && m.t <= end) { const x = X(m.t); g.fillStyle = u.text; g.fillRect(x, CHORD_H, 2, h); g.fillText(m.name, x + 5, CHORD_H + 9); }
  if (s.loop) for (const [t, n] of [[s.loop.a, 'A'], [s.loop.b, 'B']] as [number, string][]) {
    const x = X(t);
    g.fillStyle = u.warn; g.fillRect(x - 1.5, CHORD_H, 3, h); g.fillRect(n === 'A' ? x : x - 18, h - 20, 18, 20);
    g.fillStyle = '#fff'; g.fillText(n, (n === 'A' ? x : x - 18) + 5, h - 9);
  }
  g.fillStyle = u.text; g.fillRect(X(s.now) - 1, 0, 2, h);
}