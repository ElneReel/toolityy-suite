/** Converts decoded audio to 16 bits and, when asked, analyses it. One song at a time. */
import { FeatureExtractor } from './analysis';

let f: FeatureExtractor | null = null;
const post = (m: unknown, t: Transferable[] = []) => (self as unknown as Worker).postMessage(m, t);

self.onmessage = (e: MessageEvent) => {
  const m = e.data;
  try {
    if (m.t === 'open') { f = m.analyse ? new FeatureExtractor(m.sampleRate, m.frames) : null; return; }
    if (m.t === 'chunk') {
      const src = m.data as Float32Array[];
      const data = src.map((x) => { const o = new Int16Array(x.length); for (let i = 0; i < x.length; i++) o[i] = Math.max(-32768, Math.min(32767, Math.round(x[i] * 32768))); return o; });
      post({ id: m.id, data }, data.map((x) => x.buffer));
      if (f && m.analyse) { f.push(src[0], src[1] || null); const peaks = f.peaks.slice(); post({ t: 'peaks', peaks }, [peaks.buffer]); }
      return;
    }
    if (m.t === 'finish') { const analysis = f!.finish(m.beats); post({ id: m.id, analysis, peaks: f!.peaks }); return; }
  } catch (err) { post({ id: m.id, error: String((err as Error)?.message || err) }); }
};