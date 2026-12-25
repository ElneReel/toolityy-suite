/**
 * Tuner. The microphone is only opened by start(), called from a click, and every
 * track is stopped by stop(). The sound is measured in memory: never kept, never sent.
 */
export function detectPitch(x: Float32Array, rate: number, min = 27, max = 1700): { hz: number; clarity: number } | null {
  let rms = 0;
  for (let i = 0; i < x.length; i++) rms += x[i] * x[i];
  if (Math.sqrt(rms / x.length) < 0.003) return null;
  const maxLag = Math.min(Math.floor(rate / min), Math.floor(x.length / 2)), minLag = Math.max(2, Math.floor(rate / max)), w = x.length - maxLag;
  // Cumulative mean normalised difference (de Cheveigné and Kawahara, 2002).
  const d = new Float32Array(maxLag + 1);
  d[0] = 1;
  let sum = 0;
  for (let l = 1; l <= maxLag; l++) {
    let s = 0;
    for (let i = 0; i < w; i++) { const v = x[i] - x[i + l]; s += v * v; }
    sum += s;
    d[l] = sum > 0 ? (s * l) / sum : 1;
  }
  let best = -1;
  for (let l = minLag; l < maxLag; l++) if (d[l] < 0.12) { while (l + 1 < maxLag && d[l + 1] < d[l]) l++; best = l; break; }
  if (best < 0) { for (let l = minLag; l < maxLag; l++) if (best < 0 || d[l] < d[best]) best = l; if (best < 0 || d[best] > 0.3) return null; }
  const a = d[best - 1], b = d[best], c = d[best + 1], k = a - 2 * b + c;
  return { hz: rate / (best + (k > 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / k)) : 0)), clarity: 1 - b };
}

export class TunerSession {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private timer = 0;
  private run = 0;
  constructor(private onPitch: (p: { hz: number; clarity: number } | null) => void) {}
  get active() { return Boolean(this.stream); }

  async start() {
    this.stop();
    const run = ++this.run;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    // Closed while the permission question was on screen.
    if (run !== this.run) { stream.getTracks().forEach((t) => t.stop()); return; }
    this.stream = stream;
    this.ctx = new AudioContext();
    const src = this.ctx.createMediaStreamSource(stream), an = this.ctx.createAnalyser();
    an.fftSize = 4096;
    src.connect(an); // the analyser is not connected to the speakers
    const buf = new Float32Array(an.fftSize), last: number[] = [];
    this.timer = window.setInterval(() => {
      an.getFloatTimeDomainData(buf);
      const p = detectPitch(buf, this.ctx!.sampleRate);
      if (!p) { last.length = 0; this.onPitch(null); return; }
      last.push(p.hz);
      if (last.length > 5) last.shift();
      // The middle of the last five measures ignores one wrong octave.
      this.onPitch({ hz: [...last].sort((a, b) => a - b)[last.length >> 1], clarity: p.clarity });
    }, 70);
  }

  stop() {
    this.run++;
    window.clearInterval(this.timer);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.ctx?.close().catch(() => {});
    this.ctx = null;
  }
}
