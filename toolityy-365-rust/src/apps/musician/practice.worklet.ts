/** Audio thread side of the practice mode. Loaded with `?worker&url`, see practiceEngine.ts. */
import { ChunkStore, FreeMetronome, PracticeRenderer } from './renderer';

declare const sampleRate: number;
declare class AudioWorkletProcessor { readonly port: MessagePort; constructor(options?: unknown); }
declare function registerProcessor(name: string, c: unknown): void;

class PracticeProcessor extends AudioWorkletProcessor {
  private store: ChunkStore | null = null;
  private r: PracticeRenderer | null = null;
  private free = new FreeMetronome(sampleRate);
  private tick = 0; private asked = -1; private stopping = false; private alive = true; private was = false;
  private song = 0;
  private spare = new Float32Array(128);

  constructor() {
    super();
    this.port.onmessage = (e) => this.on(e.data);
    this.free.onBeat = (beat) => this.port.postMessage({ t: 'beat', beat });
  }

  private on(m: any) {
    const r = this.r;
    switch (m.t) {
      case 'song':
        this.song = m.song;
        this.store = new ChunkStore(m.info);
        this.r = new PracticeRenderer(this.store, sampleRate);
        this.r.onLoop = (loops, speed) => this.port.postMessage({ t: 'loop', loops, speed });
        this.asked = -1;
        break;
      case 'chunk': if (this.store && m.song === this.song) this.store.chunks.set(m.k, m.data); this.asked = -1; break;
      case 'drop': this.store?.chunks.delete(m.k); break;
      case 'unload': this.store = null; this.r = null; break;
      case 'end': this.alive = false; break;
      case 'free': Object.assign(this.free, m.set); if (m.on === true) this.free.start(); else if (m.on === false) this.free.stop(); break;
      case 'sound': this.free.clicker.sound = m.sound; if (r) r.clicker.sound = m.sound; break;
    }
    if (!r) return;
    switch (m.t) {
      case 'play': this.stopping = false; if (m.at !== undefined) r.seek(m.at); r.play(m.count || 0); break;
      case 'pause': this.stopping = r.playing; break;
      case 'seek': r.seek(m.at); break;
      case 'loop': r.setLoop(m.loop); break;
      case 'speed': r.setSpeed(m.speed, m.semis); break;
      case 'set': Object.assign(r, m.set); break;
      case 'grid': r.setGrid(m.grid); break;
      case 'listen': r.listening.set(m.listen); break;
    }
    this.tick = 0;
  }

  process(_in: Float32Array[][], out: Float32Array[][]): boolean {
    const [L, R] = out[0], click = out[1][0], r = this.r, n = L.length;
    if (r) {
      r.process(L, R, click, n);
      if (this.stopping) {
        for (let i = 0; i < n; i++) { const g = 1 - i / n; L[i] *= g; R[i] *= g; click[i] *= g; }
        r.pause(); this.stopping = false; this.tick = 0;
      }
      if (r.waiting >= 0 && r.waiting !== this.asked) { this.asked = r.waiting; this.port.postMessage({ t: 'need', k: r.waiting }); }
      if (r.playing !== this.was) { this.was = r.playing; this.tick = 0; }
      if (this.tick-- <= 0) { this.tick = 8; this.port.postMessage({ t: 'pos', at: r.position, playing: r.playing, ended: r.ended, waiting: r.waiting >= 0, loops: r.loops, speed: r.speed }); }
    }
    if (this.free.on) {
      if (this.spare.length !== n) this.spare = new Float32Array(n);
      this.free.process(this.spare, n);
      for (let i = 0; i < n; i++) click[i] += this.spare[i];
    }
    return this.alive;
  }
}
registerProcessor('toolityy-practice', PracticeProcessor);