// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-ignore: no Node typings in this project
import { readFileSync } from 'node:fs';

const html: string = readFileSync('public/modules/daw.html', 'utf8');
const script = html.slice(html.lastIndexOf('<script>') + 8, html.lastIndexOf('</script>'));
const body = html.slice(html.indexOf('<body>') + 6, html.lastIndexOf('<script>'));

type AnyNode = { kind: string; to: AnyNode[]; [k: string]: any };
let ctxs: any[] = [];
let fillOffline: (ch: Float32Array, c: number) => void = () => {};

function param(value = 0) {
  return { value, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() };
}
class FakeBuffer {
  data: Float32Array[];
  constructor(public numberOfChannels: number, public length: number, public sampleRate: number) {
    this.data = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }
  get duration() { return this.length / this.sampleRate; }
  getChannelData(c: number) { return this.data[c]; }
}
class FakeCtx {
  currentTime = 0; sampleRate = 44100; state = 'running'; nodes: AnyNode[] = []; destination: AnyNode;
  constructor() { this.destination = this.make('dest'); ctxs.push(this); }
  make(kind: string): AnyNode {
    const n: AnyNode = {
      kind, to: [], gain: param(1), frequency: param(), Q: param(), delayTime: param(),
      frequencyBinCount: 8, getByteTimeDomainData: () => {},
      connect(d: AnyNode) { n.to.push(d); }, disconnect: vi.fn(), start: vi.fn(), stop: vi.fn()
    };
    this.nodes.push(n);
    return n;
  }
  createGain() { return this.make('gain'); }
  createBiquadFilter() { return this.make('filter'); }
  createWaveShaper() { return this.make('shaper'); }
  createDynamicsCompressor() { return this.make('comp'); }
  createConvolver() { return this.make('conv'); }
  createDelay() { return this.make('delay'); }
  createAnalyser() { return this.make('analyser'); }
  createOscillator() { return this.make('osc'); }
  createBufferSource() { return this.make('src'); }
  createMediaStreamSource() { return this.make('mic'); }
  createBuffer(c: number, l: number, r: number) { return new FakeBuffer(c, l, r); }
  resume() { return Promise.resolve(); }
  /** Arguments of start() for every started node of that kind. */
  starts(kind: string) { return this.nodes.filter((n) => n.kind === kind && n.start.mock.calls.length).map((n) => n.start.mock.calls[0]); }
}
class FakeOffline extends FakeCtx {
  offline = true;
  constructor(public channels: number, public length: number, public rate: number) { super(); }
  async startRendering() {
    const b = new FakeBuffer(this.channels, this.length, this.rate);
    b.data.forEach((d, c) => fillOffline(d, c));
    return b;
  }
  async decodeAudioData(ab: ArrayBuffer) {
    if (new TextDecoder().decode(ab).startsWith('bad')) throw new Error('decode');
    return new FakeBuffer(1, 44100 * 10, 44100); // every take lasts 10 s
  }
}

/** Just enough IndexedDB for the page: one database, two stores, survives a "reopening". */
function fakeIdb() {
  const stores: Record<string, Map<any, any>> = { takes: new Map(), live: new Map() };
  let auto = 0;
  const api = (m: Map<any, any>) => ({
    put: (v: any) => { m.set(v.id, v); return {}; },
    add: (v: any) => { m.set(++auto, v); return {}; },
    delete: (k: any) => { m.delete(k); return {}; },
    clear: () => { m.clear(); return {}; },
    getAll: () => ({ result: [...m.values()] })
  });
  const database = {
    createObjectStore: () => {},
    transaction: (name: string) => {
      const tx: any = { objectStore: () => api(stores[name]) };
      queueMicrotask(() => tx.oncomplete?.());
      return tx;
    }
  };
  return { stores, open: () => { const rq: any = { result: database }; queueMicrotask(() => rq.onsuccess()); return rq; } };
}

let recorder: any;
class FakeRecorder {
  state = 'inactive'; mimeType = 'audio/webm'; ondataavailable: any; onstart: any; onstop: any;
  constructor(public stream: any) { recorder = this; }
  start() { this.state = 'recording'; }
  data(text: string) { this.ondataavailable({ data: new Blob([text], { type: 'audio/webm' }) }); }
  stop() { this.state = 'inactive'; return this.onstop(); }
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = () => $('statusMsg').textContent || '';
const tick = () => new Promise((r) => setTimeout(r, 5));
const steps = () => [...document.querySelectorAll('.step.on')].map((b) => `${(b as HTMLElement).dataset.trk}:${(b as HTMLElement).dataset.step}`);
let saved: { blob: Blob; name: string }[] = [];
let idb: ReturnType<typeof fakeIdb>;
let micTrack: { stop: ReturnType<typeof vi.fn> };
let intervals: number[] = [];

async function openStudio() {
  document.body.innerHTML = body;
  ctxs = [];
  new Function(script)();
  await tick();
}

beforeEach(async () => {
  localStorage.clear();
  saved = []; intervals = []; fillOffline = () => {};
  idb = fakeIdb();
  micTrack = { stop: vi.fn() };
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  const realInterval = window.setInterval.bind(window);
  vi.stubGlobal('setInterval', (f: () => void, ms: number) => { const id = realInterval(f, ms); intervals.push(id as unknown as number); return id; });
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('AudioContext', FakeCtx);
  vi.stubGlobal('OfflineAudioContext', FakeOffline);
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  vi.stubGlobal('indexedDB', idb);
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [micTrack] })) } });
  HTMLCanvasElement.prototype.getContext = (() => ({ fillRect() {}, clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, createLinearGradient: () => ({ addColorStop() {} }) })) as any;
  let last: Blob;
  URL.createObjectURL = (b: any) => { last = b; return 'blob:x'; };
  URL.revokeObjectURL = () => {};
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { saved.push({ blob: last, name: this.download }); });
  await openStudio();
});
afterEach(() => { intervals.forEach((i) => clearInterval(i)); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function record(offsetAt = 0, data = 'voice') {
  $('btnRecVocal').click();
  await tick();
  const live = ctxs.find((c) => !c.offline);
  live.currentTime = offsetAt;
  recorder.onstart();
  if (data) recorder.data(data);
  await recorder.stop();
  await tick();
}

describe('studio: WAV export', () => {
  it('writes a valid 16-bit stereo 44.1 kHz header and samples', async () => {
    fillOffline = (d, c) => { d[0] = c === 0 ? 1 : -1; d[1] = 0.5; };
    $('btnExpWav').click();
    await tick();
    const dv = new DataView(await saved[0].blob.arrayBuffer());
    const txt = (o: number) => String.fromCharCode(dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3));
    expect([txt(0), txt(8), txt(12), txt(36)]).toEqual(['RIFF', 'WAVE', 'fmt ', 'data']);
    expect([dv.getUint16(20, true), dv.getUint16(22, true), dv.getUint32(24, true), dv.getUint32(28, true), dv.getUint16(32, true), dv.getUint16(34, true)])
      .toEqual([1, 2, 44100, 176400, 4, 16]);
    expect(dv.getUint32(4, true)).toBe(dv.byteLength - 8);
    expect(dv.getUint32(40, true)).toBe(dv.byteLength - 44);
    expect([dv.getInt16(44, true), dv.getInt16(46, true), dv.getInt16(48, true)]).toEqual([32767, -32768, 16383]);
    expect(status()).toContain('✅');
  });

  it('lowers the mix instead of clipping it', async () => {
    fillOffline = (d) => { d[0] = 2; d[1] = 1; };
    $('btnExpWav').click();
    await tick();
    const dv = new DataView(await saved[0].blob.arrayBuffer());
    expect(dv.getInt16(44, true)).toBe(Math.trunc(0.98 * 32767));
    expect(dv.getInt16(48, true)).toBe(Math.trunc(0.49 * 32767));
    expect(status()).toContain('saturation');
  });

  it('goes through the same effects and swing as the playback', async () => {
    $<HTMLInputElement>('swingRng').value = '40';
    $('btnClear').click();
    (document.querySelector('.step[data-trk="0"][data-step="0"]') as HTMLElement).click();
    (document.querySelector('.step[data-trk="0"][data-step="1"]') as HTMLElement).click();
    $<HTMLSelectElement>('expBars').value = '2';
    $('btnExpWav').click();
    await tick();
    const oac = ctxs.find((c) => c.offline);
    const kinds = oac.nodes.map((n: AnyNode) => n.kind);
    for (const k of ['filter', 'shaper', 'conv', 'delay', 'comp']) expect(kinds).toContain(k);
    const base = 60 / 124 / 4;
    const at = oac.starts('osc').map((c: number[]) => c[0]);
    expect(at).toHaveLength(4);
    expect(at[0]).toBe(0);
    expect(at[1]).toBeCloseTo(base * (1 + 0.4 * 0.45), 6);
    expect(at[2]).toBeCloseTo(16 * base, 6);
    // The kick reaches the output through the filter, not directly.
    const osc = oac.nodes.find((n: AnyNode) => n.kind === 'osc');
    expect(osc.to[0].to[0].kind).toBe('filter');
  });

  it('refuses to export silence and reports a failed render', async () => {
    $('btnClear').click();
    $('btnExpWav').click();
    await tick();
    expect(saved).toHaveLength(0);
    expect(status()).toContain('Rien à exporter');
    $('btnUndo').click();
    fillOffline = () => { throw new Error('mémoire'); };
    $('btnExpWav').click();
    await tick();
    expect(status()).toContain('Export impossible : mémoire');
  });
});

describe('studio: playback', () => {
  it('schedules notes on the audio clock, without drift, and silences them on stop', async () => {
    $('btnClear').click();
    for (let s = 0; s < 16; s++) (document.querySelector(`.step[data-trk="0"][data-step="${s}"]`) as HTMLElement).click();
    $<HTMLInputElement>('swingRng').value = '0';
    const ctx = ctxs.find((c) => !c.offline);
    const before = ctx.starts('osc').length;
    $('btnPlay').click();
    for (let i = 1; i <= 8; i++) { ctx.currentTime = i * 0.1; await new Promise((r) => setTimeout(r, 40)); }
    const at = ctx.starts('osc').slice(before).map((c: number[]) => c[0]);
    expect(at.length).toBeGreaterThan(5);
    at.forEach((t: number, i: number) => expect(t).toBeCloseTo(0.08 + i * (60 / 124 / 4), 6));
    const run = ctx.nodes.filter((n: AnyNode) => n.kind === 'gain').find((n: AnyNode) => n.to[0]?.kind === 'filter' && !n.gain.exponentialRampToValueAtTime.mock.calls.length);
    $('btnPlay').click();
    expect(run.gain.linearRampToValueAtTime).toHaveBeenCalledWith(0, expect.any(Number));
    const count = ctx.starts('osc').length;
    ctx.currentTime = 3;
    await new Promise((r) => setTimeout(r, 60));
    expect(ctx.starts('osc')).toHaveLength(count);
  });
});

describe('studio: nothing is lost', () => {
  it('restores the pattern, tempo, effects and mutes when reopened', async () => {
    $('btnClear').click();
    (document.querySelector('.step[data-trk="2"][data-step="7"]') as HTMLElement).click();
    $<HTMLInputElement>('bpmInp').value = '97';
    $('bpmInp').dispatchEvent(new Event('input', { bubbles: true }));
    $<HTMLInputElement>('fxRev').value = '0.6';
    (document.querySelector('[data-m="4"]') as HTMLElement).click();
    window.dispatchEvent(new Event('pagehide'));
    await openStudio();
    expect(steps()).toEqual(['2:7']);
    expect($<HTMLInputElement>('bpmInp').value).toBe('97');
    expect($<HTMLInputElement>('fxRev').value).toBe('0.6');
    expect(document.querySelector('[data-m="4"]')!.className).toContain('on-mute');
    expect(status()).toContain('restaurée');
  });

  it('undoes a cleared grid and a deleted take', async () => {
    const before = steps();
    $('btnClear').click();
    expect(steps()).toEqual([]);
    $('btnUndo').click();
    expect(steps()).toEqual(before);
    await record();
    (document.querySelector('[data-del]') as HTMLElement).click();
    await tick();
    expect(idb.stores.takes.size).toBe(0);
    $('btnUndo').click();
    await tick();
    expect(idb.stores.takes.size).toBe(1);
    expect(document.querySelector('[data-name]')!.textContent).toBe('Prise 1');
  });

  it('keeps takes across a reopening and recovers an interrupted recording', async () => {
    await record();
    expect(micTrack.stop).toHaveBeenCalled();
    $('btnRecVocal').click();
    await tick();
    recorder.onstart();
    recorder.data('half');
    await tick(); // the dialog is destroyed here, "stop" never happens
    await openStudio();
    const names = [...document.querySelectorAll('[data-name]')].map((n) => n.textContent);
    expect(names).toEqual(['Prise 1', 'Prise 2 (récupérée)']);
    expect(idb.stores.live.size).toBe(0);
  });

  it('saves takes in the project file, reads old projects and rejects others', async () => {
    await record();
    $('btnSaveProj').click();
    await tick(); await tick();
    const json = JSON.parse(await saved[0].blob.text());
    expect(atob(json.takes[0].data)).toBe('voice');
    json.takes[0].name = '<img src=x onerror=1>';
    const load = async (content: string) => {
      const inp = $<HTMLInputElement>('projFile');
      Object.defineProperty(inp, 'files', { configurable: true, value: [{ text: async () => content }] });
      Object.defineProperty(inp, 'value', { configurable: true, writable: true, value: '' });
      inp.dispatchEvent(new Event('change'));
      await tick();
    };
    await load(JSON.stringify(json));
    expect(status()).toContain('Projet DAW chargé');
    expect(document.querySelector('#takesList img')).toBeNull();
    await load(JSON.stringify({ bpm: 90, grid: [[1]] }));
    expect(steps()).toEqual(['0:0']);
    expect($<HTMLInputElement>('bpmInp').value).toBe('90');
    expect(document.querySelectorAll('[data-name]')).toHaveLength(1); // an old project has no takes: keep ours
    await load('{"hello":1}');
    expect(status()).toContain('invalide');
    expect(steps()).toEqual(['0:0']);
  });
});

describe('studio: voice recorder', () => {
  it('places a take where it was sung and keeps the beat under it', async () => {
    $('btnPlay').click(); // the pattern starts at 0.08 s
    await record(1.08);
    expect((document.querySelector('[data-off]') as HTMLInputElement).value).toBe('1000');
    $<HTMLSelectElement>('expBars').value = '2'; // 3.87 s, the take ends at 11 s
    $('btnExpWav').click();
    await tick();
    const oac = ctxs.filter((c) => c.offline).pop();
    expect(oac.starts('src').some((c: number[]) => Math.abs(c[0] - 1) < 1e-9 && c.length === 1)).toBe(true);
    expect(saved[0].name).toContain('6mesures');
    expect(status()).toContain('prolongé à 6 mesures');
  });

  it('never announces an empty or unreadable take as a success', async () => {
    await record(0, '');
    expect(status()).toContain('vide');
    expect(document.querySelectorAll('[data-name]')).toHaveLength(0);
    await record(0, 'bad');
    expect(status()).toContain('illisible');
  });

  it('opens the microphone once on a double click and releases it on failure', async () => {
    $('btnRecVocal').click(); $('btnRecVocal').click();
    await tick();
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);
    await recorder.stop();
    micTrack.stop.mockClear();
    vi.stubGlobal('MediaRecorder', class { constructor() { throw new Error('format'); } });
    $('btnRecVocal').click();
    await tick();
    expect(micTrack.stop).toHaveBeenCalled();
    expect(status()).toContain('Micro inaccessible');
  });
});
