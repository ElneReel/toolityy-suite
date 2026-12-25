/** Main thread side: opens the song, feeds the audio thread, and follows its position. */
import workletUrl from './practice.worklet.ts?worker&url';
import type { Analysis } from './analysis';
import { CHUNK_FRAMES, type ClickSound, type ListenSettings, type LoopRange, type PcmInfo, type Trainer } from './renderer';
import type { PcmSource } from './source';

export interface PracticeState { playing: boolean; waiting: boolean; loops: number; speed: number; ended: boolean }
interface Events { state: () => void; loop: (loops: number, speed: number) => void; beat: (beat: number) => void; error: (m: string) => void }

const RESIDENT_BYTES = 170e6, WINDOW_BYTES = 80e6;

export class PracticeEngine {
  state: PracticeState = { playing: false, waiting: false, loops: 0, speed: 1, ended: false };
  info: PcmInfo | null = null;
  loop: LoopRange | null = null;
  source: PcmSource | null = null;
  readonly songOut: GainNode;
  readonly clickOut: GainNode;
  private node: AudioWorkletNode;
  private worker: Worker;
  private run = 0; private ids = 0; private pending = new Map<number, { ok: (m: any) => void; no: (e: Error) => void }>();
  private resident = new Set<number>(); private loading = new Set<number>(); private maxChunks = 1;
  private at = 0; private stamp = 0;
  onPeaks: (p: Int8Array) => void = () => {};

  static async create(ctx: AudioContext, input: AudioNode, ev: Events): Promise<PracticeEngine> {
    await ctx.audioWorklet.addModule(workletUrl);
    return new PracticeEngine(ctx, input, ev);
  }

  private constructor(readonly ctx: AudioContext, input: AudioNode, private ev: Events) {
    this.node = new AudioWorkletNode(ctx, 'toolityy-practice', { numberOfInputs: 0, numberOfOutputs: 2, outputChannelCount: [2, 1] });
    this.songOut = ctx.createGain(); this.clickOut = ctx.createGain();
    this.node.connect(this.songOut, 0); this.node.connect(this.clickOut, 1);
    this.songOut.connect(input); this.clickOut.connect(ctx.destination); // the metronome skips equaliser and effects
    this.node.port.onmessage = (e) => this.on(e.data);
    this.node.onprocessorerror = () => this.ev.error('Le moteur audio s’est arrêté. Fermez puis rouvrez « Travailler le morceau ».');
    this.worker = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e) => {
      const m = e.data;
      if (m.t === 'peaks') { this.onPeaks(m.peaks); return; }
      const p = this.pending.get(m.id);
      this.pending.delete(m.id);
      if (m.error) p?.no(new Error(m.error)); else p?.ok(m);
    };
    this.worker.onerror = () => { for (const p of this.pending.values()) p.no(new Error('analyse interrompue')); this.pending.clear(); };
  }

  private post(m: any, t: Transferable[] = []) { this.node.port.postMessage(m, t); }
  private ask(m: any, t: Transferable[] = []): Promise<any> { const id = ++this.ids; return new Promise((ok, no) => { this.pending.set(id, { ok, no }); this.worker.postMessage({ ...m, id }, t); }); }

  private on(m: any) {
    if (m.t === 'pos') {
      const s = this.state, changed = s.playing !== m.playing || s.waiting !== m.waiting || s.speed !== m.speed || s.loops !== m.loops;
      this.at = m.at; this.stamp = this.ctx.currentTime;
      this.state = { playing: m.playing, waiting: m.waiting, loops: m.loops, speed: m.speed, ended: m.ended };
      if (changed) this.ev.state();
    } else if (m.t === 'loop') this.ev.loop(m.loops, m.speed);
    else if (m.t === 'beat') this.ev.beat(m.beat);
    else if (m.t === 'need') { const run = this.run; this.supply(m.k, run).then(() => { if (run === this.run && this.info && (m.k + 1) * CHUNK_FRAMES < this.info.frames) return this.supply(m.k + 1, run); }).catch((e) => { if (run === this.run) this.ev.error(`Lecture interrompue : ${e.message || e}`); }); }
  }

  /** Song position heard now, in seconds. */
  get time(): number {
    if (!this.info) return 0;
    let p = this.at / this.info.sampleRate;
    if (this.state.playing && !this.state.waiting) p += Math.min(0.2, this.ctx.currentTime - this.stamp) * this.state.speed;
    if (this.loop && p >= this.loop.b) p = this.loop.a + ((p - this.loop.b) % (this.loop.b - this.loop.a));
    return p;
  }

  get duration() { return this.info ? this.info.frames / this.info.sampleRate : 0; }

  /** Loads a song. With `analyse`, reads it completely and returns what was found. */
  async load(source: PcmSource, analyse: boolean, progress: (x: number) => void): Promise<{ analysis: Analysis; peaks: Int8Array } | null> {
    this.unload();
    const run = this.run, info = source.info, count = Math.ceil(info.frames / CHUNK_FRAMES), bytes = CHUNK_FRAMES * info.channels * 2;
    this.source = source; this.info = info; this.at = 0;
    this.maxChunks = info.frames * info.channels * 2 <= RESIDENT_BYTES ? count : Math.max(4, Math.floor(WINDOW_BYTES / bytes));
    this.post({ t: 'song', info, song: run });
    this.worker.postMessage({ t: 'open', analyse, sampleRate: info.sampleRate, frames: info.frames });
    const last = analyse || count <= this.maxChunks ? count : Math.min(2, count);
    for (let k = 0; k < last; k++) {
      await this.supply(k, run, analyse);
      if (run !== this.run) return null;
      progress((k + 1) / last);
    }
    if (source.whole) source.release();
    if (!analyse) return null;
    const m = await this.ask({ t: 'finish' });
    return run === this.run ? { analysis: m.analysis, peaks: m.peaks } : null;
  }

  private async supply(k: number, run: number, analyse = false) {
    if (!analyse && (this.resident.has(k) || this.loading.has(k))) return;
    this.loading.add(k);
    try {
      const data = await this.source!.chunk(k);
      if (run !== this.run) return;
      const m = await this.ask({ t: 'chunk', data, analyse }, data.map((x) => x.buffer));
      if (run !== this.run || this.resident.has(k)) return;
      const here = Math.floor(this.at / CHUNK_FRAMES);
      // While a long song is being analysed, only what surrounds the listener is kept.
      if (analyse && this.resident.size >= this.maxChunks) return;
      this.post({ t: 'chunk', k, data: m.data, song: run }, m.data.map((x: Int16Array) => x.buffer));
      this.resident.add(k);
      const keep = this.loop && this.info ? Math.floor((this.loop.a * this.info.sampleRate) / CHUNK_FRAMES) : -1;
      while (this.resident.size > this.maxChunks) {
        const far = [...this.resident].filter((x) => x !== k && x !== keep).sort((a, b) => Math.abs(b - here) - Math.abs(a - here))[0];
        this.resident.delete(far); this.post({ t: 'drop', k: far });
      }
    } finally { if (run === this.run) this.loading.delete(k); }
  }

  unload() {
    this.run++;
    this.source?.release();
    this.source = null; this.info = null; this.loop = null; this.resident.clear(); this.loading.clear();
    this.state = { playing: false, waiting: false, loops: 0, speed: 1, ended: false };
    this.post({ t: 'unload' });
  }

  private f(sec: number) { return sec * (this.info?.sampleRate || 44100); }
  play(count = 0, at?: number) { this.ctx.resume().catch(() => {}); this.post({ t: 'play', count, ...(at === undefined ? {} : { at: this.f(at) }) }); }
  pause() { this.post({ t: 'pause' }); }
  seek(sec: number) { const t = Math.max(0, Math.min(this.duration, sec)); this.at = this.f(t); this.stamp = this.ctx.currentTime; this.post({ t: 'seek', at: this.at }); }
  setLoop(l: LoopRange | null) { this.loop = l; this.post({ t: 'loop', loop: l && { a: this.f(l.a), b: this.f(l.b) } }); }
  setSpeed(speed: number, semis: number) { this.post({ t: 'speed', speed, semis }); }
  set(o: { trainer?: Trainer | null; countEach?: number; countBar?: number; beatFrames?: number; clicksOn?: boolean }) { this.post({ t: 'set', set: o }); }
  setGrid(times: number[], levels: number[]) { this.post({ t: 'grid', grid: { times: Float64Array.from(times, (x) => this.f(x)), levels: Float32Array.from(levels) } }); }
  listen(listen: ListenSettings) { this.post({ t: 'listen', listen }); }
  sound(sound: ClickSound) { this.post({ t: 'sound', sound }); }
  free(set: { bpm?: number; beats?: number; sub?: number; accents?: number[] }, on?: boolean) { if (on) this.ctx.resume().catch(() => {}); this.post({ t: 'free', set, on }); }

  destroy() {
    this.unload();
    this.post({ t: 'end' });
    this.node.disconnect(); this.songOut.disconnect(); this.clickOut.disconnect();
    this.worker.terminate();
  }
}