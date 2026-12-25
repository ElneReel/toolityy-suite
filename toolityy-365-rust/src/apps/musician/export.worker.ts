/** Renders a passage exactly as it is heard, as 16-bit stereo blocks. */
import { ChunkStore, PracticeRenderer } from './renderer';

let r: PracticeRenderer, store: ChunkStore, left = 0, total = 0, withClicks = 0;
const B = 1 << 15, L = new Float32Array(B), R = new Float32Array(B), C = new Float32Array(B);

self.onmessage = (e: MessageEvent) => {
  const m = e.data, post = (x: unknown, t: Transferable[] = []) => (self as unknown as Worker).postMessage(x, t);
  try {
    if (m.t === 'start') {
      store = new ChunkStore(m.info);
      r = new PracticeRenderer(store, m.outRate);
      r.listening.set(m.listen); r.setSpeed(m.speed, m.semis);
      if (m.seamless) { r.fade = 0; r.setLoop({ a: m.from, b: m.to }); }
      if (m.clicks) { r.setGrid(m.clicks.grid); r.clicksOn = true; r.clicker.sound = m.clicks.sound; withClicks = m.clicks.volume; }
      total = left = Math.round(((m.to - m.from) / m.info.sampleRate / m.speed) * m.outRate);
      r.seek(m.from); r.play();
    } else if (m.t === 'chunk') { store.chunks.set(m.k, m.data); for (const k of store.chunks.keys()) if (k < m.k - 1 && !r.loop) store.chunks.delete(k); }
    while (left > 0) {
      const want = Math.min(B, left), n = r.process(L, R, C, want), got = r.playing || r.waiting >= 0 ? n : want;
      if (got) {
        const o = new Int16Array(got * 2);
        for (let i = 0; i < got; i++) { const c = C[i] * withClicks; o[i * 2] = Math.max(-1, Math.min(1, L[i] + c)) * 32767; o[i * 2 + 1] = Math.max(-1, Math.min(1, R[i] + c)) * 32767; }
        left -= got;
        post({ t: 'pcm', data: o, done: 1 - left / total }, [o.buffer]);
      }
      if (r.waiting >= 0) { post({ t: 'need', k: r.waiting }); return; }
    }
    post({ t: 'end' });
  } catch (err) { post({ t: 'error', error: String((err as Error)?.message || err) }); }
};