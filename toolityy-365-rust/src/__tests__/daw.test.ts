// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-ignore: no Node typings in this project
import { readFileSync } from 'node:fs';

const html: string = readFileSync('public/modules/daw.html', 'utf8');
const script = html.slice(html.lastIndexOf('<script>') + 8, html.lastIndexOf('</script>'));
const body = html.slice(html.indexOf('<body>') + 6, html.lastIndexOf('<script>'));

type AnyNode = { kind: string; to: any[]; [k: string]: any };
let ctxs: any[] = [];
let recNode: any;
let fillOffline: (ch: Float32Array, c: number) => void = () => {};

function param(value = 0) {
  return { value, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), setTargetAtTime: vi.fn(), cancelScheduledValues: vi.fn() };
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
  audioWorklet = { addModule: async () => {} };
  constructor() { this.destination = this.make('dest'); ctxs.push(this); }
  make(kind: string): AnyNode {
    const n: AnyNode = {
      kind, to: [], disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(), setPeriodicWave: vi.fn(),
      connect(d: any) { n.to.push(d); }
    };
    for (const p of ['gain', 'frequency', 'Q', 'delayTime', 'detune', 'pan', 'playbackRate', 'threshold', 'ratio', 'attack', 'release']) n[p] = param(p === 'gain' ? 1 : 0);
    this.nodes.push(n);
    return n;
  }
  createGain() { return this.make('gain'); }
  createBiquadFilter() { return this.make('filter'); }
  createWaveShaper() { return this.make('shaper'); }
  createDynamicsCompressor() { return this.make('comp'); }
  createConvolver() { return this.make('conv'); }
  createDelay() { return this.make('delay'); }
  createStereoPanner() { return this.make('pan'); }
  createAnalyser() { return this.make('analyser'); }
  createOscillator() { return this.make('osc'); }
  createBufferSource() { return this.make('src'); }
  createMediaStreamSource() { return this.make('mic'); }
  createPeriodicWave() { return {}; }
  createBuffer(c: number, l: number, r: number) { return new FakeBuffer(c, l, r); }
  resume() { return Promise.resolve(); }
  /** Start times of every started node of that kind. */
  starts(kind: string): number[] { return this.nodes.filter((n) => n.kind === kind && n.start.mock.calls.length).map((n) => n.start.mock.calls[0][0]); }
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
    return new FakeBuffer(1, 44100 * 10, 44100); // every file lasts 10 s
  }
}
class FakeWorkletNode {
  constructor(ctx: FakeCtx, name: string) {
    const n = ctx.make(name);
    n.parameters = { get: () => param() };
    n.port = { onmessage: null, postMessage: () => n.port.onmessage({ data: { end: true } }) };
    if (name === 'tl-rec') recNode = n;
    return n as any;
  }
}

/** Just enough IndexedDB for the page: one database, two stores, survives a "reopening". */
function fakeIdb() {
  const stores: Record<string, Map<any, any>> = { takes: new Map(), live: new Map(), projects: new Map() };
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

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = () => $('statusMsg').textContent || '';
const wait = (ms = 10) => new Promise((r) => setTimeout(r, ms));
const live = () => ctxs.find((c) => !c.offline);
/** What the page saved on this device. */
const song = () => { window.dispatchEvent(new Event('pagehide')); return JSON.parse(localStorage.getItem('toolityy-daw-session')!); };
const key = (k: string, o: KeyboardEventInit = {}) => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...o }));
const change = (id: string, v: string) => { const e = $<HTMLInputElement>(id); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); };
const menuItem = (label: string) => ([...document.querySelectorAll('.menu button')].find((b) => b.textContent === label) as HTMLElement).click();
let saved: { blob: Blob; name: string }[] = [];
let idb: ReturnType<typeof fakeIdb>;
let micTrack: any;
let intervals: number[] = [];

async function openStudio() {
  document.body.innerHTML = body;
  ctxs = [];
  new Function(script)();
  await wait();
}
const note = (t: number, p = 36, d = 0.25, v = 1) => ({ t, d, p, v });
const clip = (notes: any[], o = {}) => ({ id: 'c' + Math.random(), name: 'Clip', start: 0, len: 4, clen: 4, off: 0, notes, ...o });
const track = (type: string, clips: any[], o = {}) => ({ id: 't' + Math.random(), type, name: type, color: '#f97316', vol: 1, pan: 0, kit: 'club', inst: 'sine', fx: [], clips, ...o });
async function openSong(o: any) {
  // The page being replaced must not save itself over the new song.
  const text = JSON.stringify({ version: 3, name: 'Test', bpm: 120, sig: [4, 4], key: 0, scale: 'major', swing: 0, loop: { on: false, start: 0, end: 4 }, master: { vol: 1, fx: [], limit: true }, ...o });
  localStorage.setItem('toolityy-daw-session', text);
  await openStudio();
}
async function openFile(content: string) {
  const inp = $<HTMLInputElement>('projFile');
  Object.defineProperty(inp, 'files', { configurable: true, value: [{ text: async () => content }] });
  Object.defineProperty(inp, 'value', { configurable: true, writable: true, value: '' });
  inp.dispatchEvent(new Event('change'));
  await wait(20);
}
async function exportWav() {
  $('btnExport').click();
  $('expGo').click();
  await wait(20);
  return saved.length ? new DataView(await saved[saved.length - 1].blob.arrayBuffer()) : null;
}

beforeEach(async () => {
  localStorage.clear();
  localStorage.setItem('toolityy-daw-prefs', JSON.stringify({ metro: false, count: 0 }));
  saved = []; intervals = []; fillOffline = () => {};
  idb = fakeIdb();
  micTrack = { stop: vi.fn() };
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  const realInterval = window.setInterval.bind(window);
  vi.stubGlobal('setInterval', (f: () => void, ms: number) => { const id = realInterval(f, ms); intervals.push(id as unknown as number); return id; });
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('AudioContext', FakeCtx);
  vi.stubGlobal('OfflineAudioContext', FakeOffline);
  vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
  vi.stubGlobal('Worker', undefined);
  vi.stubGlobal('indexedDB', idb);
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [micTrack] })) } });
  HTMLCanvasElement.prototype.getContext = (() => ({ fillRect() {}, clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {} })) as any;
  let last: Blob;
  URL.createObjectURL = (b: any) => { last = b; return 'blob:x'; };
  URL.revokeObjectURL = () => {};
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { saved.push({ blob: last, name: this.download }); });
  await openStudio();
});
afterEach(() => {
  if ($('btnPlay')?.getAttribute('aria-label') === 'Arrêt') $('btnPlay').click();
  intervals.forEach((i) => clearInterval(i)); vi.unstubAllGlobals(); vi.restoreAllMocks();
});

/** Records for some seconds, the microphone being open 80 ms before the first beat. */
async function record(seconds = 1.5, during?: () => Promise<void>) {
  recNode = null;
  $('btnRecVocal').click();
  await wait(20);
  recNode?.port.onmessage({ data: { frame: 0, data: new Float32Array(Math.round(44100 * (seconds + 0.08))).fill(0.2) } });
  await during?.();
  live().currentTime = 0.08 + seconds;
  $('btnRecVocal').click();
  await wait(30);
}

describe('studio: export', () => {
  it('writes a valid 16-bit stereo 44.1 kHz file and lowers a mix that would clip', async () => {
    await openSong({ master: { vol: 1, fx: [], limit: false }, tracks: [track('drum', [clip([note(0)])])] });
    fillOffline = (d, c) => { d[0] = c === 0 ? 1 : -1; d[1] = 0.5; };
    let dv = (await exportWav())!;
    const txt = (o: number) => String.fromCharCode(dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3));
    expect([txt(0), txt(8), txt(12), txt(36)]).toEqual(['RIFF', 'WAVE', 'fmt ', 'data']);
    expect([dv.getUint16(20, true), dv.getUint16(22, true), dv.getUint32(24, true), dv.getUint32(28, true), dv.getUint16(32, true), dv.getUint16(34, true)])
      .toEqual([1, 2, 44100, 176400, 4, 16]);
    expect(dv.getUint32(4, true)).toBe(dv.byteLength - 8);
    expect(dv.getUint32(40, true)).toBe(dv.byteLength - 44);
    expect([dv.getInt16(44, true), dv.getInt16(46, true), dv.getInt16(48, true)]).toEqual([32767, -32768, 16383]);
    expect(status()).toContain('Exporté');
    fillOffline = (d) => { d[0] = 2; d[1] = 1; };
    dv = (await exportWav())!;
    expect(dv.getInt16(44, true)).toBe(Math.trunc(0.98 * 32767));
    expect(dv.getInt16(48, true)).toBe(Math.trunc(0.49 * 32767));
    expect(status()).toContain('saturation');
  });

  it('goes through the same effects, swing, loops and mutes as the playback', async () => {
    const fx = ['filter', 'dist', 'delay', 'reverb', 'comp', 'gate'].map((type) => ({ type, on: true, p: {} }));
    await openSong({ swing: 40, tracks: [track('drum', [clip([note(0), note(0.25)], { len: 8 })], { fx }), track('drum', [clip([note(1)])], { mute: true })] });
    await exportWav();
    const oac = ctxs.filter((c) => c.offline).pop();
    const kinds = oac.nodes.map((n: AnyNode) => n.kind);
    for (const k of ['filter', 'shaper', 'conv', 'delay', 'comp', 'tl-gate', 'tl-limit']) expect(kinds).toContain(k);
    const at = oac.starts('src');
    expect(at).toHaveLength(4);
    [0, 0.125 * (1 + 0.4 * 0.45), 2, 2 + 0.125 * (1 + 0.4 * 0.45)].forEach((t, i) => expect(at[i]).toBeCloseTo(t, 6));
  });

  it('refuses to export silence and reports a failed render', async () => {
    await openSong({ tracks: [track('drum', [clip([])])] });
    expect(await exportWav()).toBeNull();
    expect(status()).toContain('Rien à exporter');
    await openSong({ tracks: [track('drum', [clip([note(0)])])] });
    fillOffline = () => { throw new Error('mémoire'); };
    expect(await exportWav()).toBeNull();
    expect(status()).toContain('Export impossible : mémoire');
  });
});

describe('studio: playback', () => {
  it('schedules notes on the audio clock, repeats the loop without a gap and is silent on stop', async () => {
    await openSong({ loop: { on: true, start: 0, end: 1 }, tracks: [track('drum', [clip([0, 0.25, 0.5, 0.75, 1].map((t) => note(t)))])] });
    $('btnPlay').click();
    await wait(20);
    const ctx = live();
    for (let i = 1; i <= 9; i++) { ctx.currentTime = i * 0.1; await wait(35); }
    const at = ctx.starts('src');
    expect(at.length).toBeGreaterThan(6);
    at.forEach((t: number, i: number) => expect(t).toBeCloseTo(0.08 + i * 0.125, 6));
    const src = ctx.nodes.find((n: AnyNode) => n.kind === 'src');
    const run = src.to[0].to[0];
    $('btnPlay').click();
    expect(run.gain.linearRampToValueAtTime).toHaveBeenCalledWith(0, expect.any(Number));
    ctx.currentTime = 3;
    await wait(60);
    expect(ctx.starts('src')).toHaveLength(at.length);
  });

  it('cuts a clip in two parts that play exactly like the whole', async () => {
    await openSong({ tracks: [track('drum', [clip([0, 1, 2, 3].map((t) => note(t)), { len: 8 })])] });
    await exportWav();
    const before = ctxs.filter((c) => c.offline).pop().starts('src');
    for (let i = 0; i < 5; i++) key('ArrowRight');
    key('s');
    expect(song().tracks[0].clips.map((c: any) => [c.start, c.len])).toEqual([[0, 5], [5, 3]]);
    await exportWav();
    const after = ctxs.filter((c) => c.offline).pop().starts('src').sort((a: number, b: number) => a - b);
    expect(after).toHaveLength(before.length);
    after.forEach((t: number, i: number) => expect(t).toBeCloseTo(before[i], 9));
  });
});

describe('studio: nothing is lost', () => {
  it('restores the song when reopened and undoes or redoes any change', async () => {
    (document.querySelector('.step[data-trk="45"][data-step="7"]') as HTMLElement).click();
    change('bpmInp', '97');
    (document.querySelector('[data-m]') as HTMLElement).click();
    const now = song();
    expect(now.bpm).toBe(97);
    expect(now.tracks[0].mute).toBe(true);
    expect(now.tracks[0].clips[0].notes).toContainEqual({ t: 1.75, d: 0.25, p: 45, v: 0.8 });
    await openStudio();
    expect(song()).toEqual(now);
    expect(status()).toContain('restaurée');
    key('Delete'); // the first clip is selected on opening
    expect(song().tracks[0].clips).toHaveLength(0);
    $('btnUndo').click();
    expect(song()).toEqual(now);
    $('btnRedo').click();
    expect(song().tracks[0].clips).toHaveLength(0);
  });

  it('says so when the project cannot be saved', () => {
    expect($('saveState').textContent).toBe('Enregistré ici');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    window.dispatchEvent(new Event('pagehide'));
    expect($('saveState').textContent).toContain('Non enregistré');
  });

  it('converts the session and the takes of the first version', async () => {
    const grid = Array.from({ length: 6 }, (_, t) => Array.from({ length: 16 }, (__, s) => (t !== 3 && s === t ? 1 : 0)));
    localStorage.setItem('toolityy-daw-session', JSON.stringify({ version: 2, bpm: 90, grid, swing: 20, wave: 'square', fx: { vol: 0.7, rev: 0.5 }, tracks: [{ key: 'hat', mute: true, solo: false }] }));
    idb.stores.takes.set(1, { id: 1, name: 'Prise 1', blob: new Blob(['voice']), vol: 1.2, fx: 'phone', muted: false, offset: 2 });
    await openStudio();
    const s = song();
    expect([s.bpm, s.swing, s.master.vol]).toEqual([90, 20, 0.7]);
    expect(s.tracks.map((t: any) => t.name)).toEqual(['Grosse caisse', 'Caisse claire', 'Charley', 'Basse', 'Synthé', 'Prise 1']);
    expect(s.tracks[2].mute).toBe(true);
    expect(s.tracks[4].inst).toBe('square');
    expect(s.tracks[0].fx.find((f: any) => f.type === 'reverb').p.mix).toBe(0.5);
    expect(s.tracks[5].clips[0]).toMatchObject({ media: 1, start: 3, gain: 1.2, dur: 10 });
    expect(s.tracks[5].fx[0].type).toBe('filter');
    await openStudio();
    expect(song()).toEqual(s); // converted once
  });

  it('saves the audio in the project file, reads old projects and rejects others', async () => {
    await openSong({ tracks: [track('audio', [])] });
    await record();
    $('btnMenu').click(); menuItem('Enregistrer dans un fichier');
    await wait(30);
    const json = JSON.parse(await saved[0].blob.text());
    expect(json.media).toHaveLength(1);
    expect(atob(json.media[0].data).slice(0, 4)).toBe('RIFF');
    json.song.tracks[0].name = '<img src=x onerror=1>';
    json.song.tracks[0].vol = 'fort';
    await openFile(JSON.stringify(json));
    expect(status()).toContain('Projet chargé');
    expect(document.querySelector('#rows img')).toBeNull();
    expect(song().tracks[0].vol).toBe(0.8);
    expect(song().tracks[0].clips).toHaveLength(1);
    await openFile(JSON.stringify({ bpm: 90, grid: [[1]], takes: [{ name: 'Prise 1', offset: 1, data: btoa('voice') }] }));
    expect(song().bpm).toBe(90);
    expect(song().tracks.map((t: any) => t.type)).toEqual(['drum', 'audio']);
    await openFile('{"hello":1}');
    expect(status()).toContain('invalide');
    expect(song().bpm).toBe(90);
  });
});

describe('studio: projects, mixer, notes', () => {
  it('keeps the current project in the list when another one is opened, with its audio', async () => {
    await openSong({ name: 'Premier', tracks: [track('audio', [])] });
    await record();
    const first = song();
    $('btnMenu').click(); menuItem('Nouveau projet'); await wait(30);
    expect(song().tracks).toHaveLength(0);
    await openFile(JSON.stringify({ version: 3, song: { ...first, name: 'Deux', tracks: [track('drum', [clip([note(0)])])] }, media: [] })); await wait(30);
    await openStudio(); // reopened: the audio of the shelved project must survive
    expect(song().name).toBe('Deux');
    expect(song().tracks).toHaveLength(1);
    expect(idb.stores.takes.size).toBe(1);
    $('btnMenu').click(); menuItem('Mes projets…');
    (document.querySelector('#shelfList [data-open]') as HTMLElement).click(); await wait(40);
    expect(song()).toEqual(first);
    $('btnMenu').click(); menuItem('Mes projets…');
    expect($('shelfList').textContent).toContain('Deux');
  });

  it('aligns notes with a strength and a swing, in one undo step', async () => {
    const at = () => song().tracks[0].clips[0].notes.map((n: any) => Math.round(n.t * 1000) / 1000);
    const pickIn = (title: RegExp, v: string) => { const s = [...document.querySelectorAll<HTMLSelectElement>('#pbody select')].find((e) => title.test(e.title))!; s.value = v; s.dispatchEvent(new Event('change')); };
    await openSong({ tracks: [track('inst', [clip([note(0.1, 60), note(0.35, 62), note(3.95, 64)])])] });
    pickIn(/Force du calage/, '0.5'); $('btnQuant').click();
    expect(at()).toEqual([0.05, 0.3, 3.975]);
    key('z', { ctrlKey: true });
    pickIn(/Force du calage/, '1'); pickIn(/Swing du calage/, '1'); key('q');
    expect(at()).toEqual([0, 0.333, 3.833]);
    key('z', { ctrlKey: true });
    expect(at()).toEqual([0.1, 0.35, 3.95]);
  });

  it('shows one strip per track, moves the same volume as the track head and keeps old values', async () => {
    await openSong({ tracks: [track('inst', [clip([note(0, 60)])], { id: 'a', vol: 0.37, fx: [{ type: 'comp', on: true, p: {} }] }), track('drum', [], { id: 'b' })] });
    document.querySelector<HTMLElement>('[data-tab=mix]')!.click();
    expect(document.querySelectorAll('.strip')).toHaveLength(3);
    expect(song().tracks[0].vol).toBe(0.37);
    const db = document.querySelector<HTMLInputElement>('[data-db=a]')!;
    expect(db.value).toBe('-8.6');
    db.value = '0'; db.dispatchEvent(new Event('change'));
    expect(song().tracks[0].vol).toBe(1);
    const fader = document.querySelector<HTMLInputElement>('[data-mixvol=a]')!;
    fader.value = '0.5'; fader.dispatchEvent(new Event('input')); fader.dispatchEvent(new Event('change'));
    expect(song().tracks[0].vol).toBeCloseTo(0.1875, 6);
    expect(Number(document.querySelector<HTMLInputElement>('[data-vol=a]')!.value)).toBeCloseTo(0.19, 2);
    [...document.querySelectorAll<HTMLElement>('.strip[data-strip=a] .mini')][1].click();
    expect(song().tracks[0].solo).toBe(true);
    expect(document.querySelector('.strip[data-strip=b]')!.classList.contains('off')).toBe(true);
    (document.querySelector('.strip[data-strip=a] .ins button') as HTMLElement).click();
    expect(song().tracks[0].fx[0].on).toBe(false);
  });

  it('writes a MIDI file that reads back the same, and warns about tempo changes', async () => {
    await openSong({ bpm: 90, tracks: [track('inst', [clip([note(0.5, 60, 1, 0.5)], { len: 8 })]), track('drum', [clip([note(1, 38)])])] });
    $('btnMenu').click(); menuItem('Exporter en MIDI…'); await wait(30);
    const bytes = new Uint8Array(await saved[0].blob.arrayBuffer());
    const send = async (b: Uint8Array) => { const f = new File([b as BlobPart], 'x.mid'); Object.defineProperty($('audioFile'), 'files', { value: [f], configurable: true }); $('audioFile').dispatchEvent(new Event('change')); await wait(40); };
    await send(bytes);
    const back = song().tracks.slice(2);
    expect(back.map((x: any) => x.type)).toEqual(['inst', 'drum']);
    expect(back[0].clips[0].notes.map((n: any) => [n.t, n.d, n.p])).toEqual([[0.5, 1, 60], [4.5, 1, 60]]);
    expect(back[1].clips[0].notes[0].p).toBe(38);
    const ev = [0, 0xff, 0x51, 3, 7, 0xa1, 0x20, 0, 0x90, 60, 100, 96, 0xff, 0x51, 3, 6, 0, 0, 0, 0x80, 60, 0, 0, 0xff, 0x2f, 0];
    await send(new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0, 96, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, ev.length, ...ev]));
    expect(status()).toContain('change de tempo');
  });
});

describe('studio: recorder', () => {
  beforeEach(() => openSong({ tracks: [track('audio', [], { name: 'Voix' })] }));

  it('places a take where it was sung, and keeps it when reopened', async () => {
    await record();
    const c = song().tracks[0].clips[0];
    expect(c.start).toBe(0);
    expect(c.off).toBeCloseTo(0.08, 6);
    expect(c.dur).toBeCloseTo(1.5, 3);
    expect(micTrack.stop).toHaveBeenCalled();
    expect(idb.stores.takes.size).toBe(1);
    await openStudio();
    expect([...document.querySelectorAll('.clip .t')].map((n) => n.textContent)).toEqual(['Prise 1']);
  });

  it('makes one take per pass of the loop', async () => {
    $('btnLoop').click();
    await record(5, async () => { for (const t of [2, 4]) { live().currentTime = t; await wait(60); } });
    const c = song().tracks[0].clips[0];
    expect(c.takes.map((t: any) => [Number(t.off.toFixed(2)), Number(t.dur.toFixed(2))])).toEqual([[0.08, 2], [2.08, 2], [4.08, 1]]);
    expect(c.take).toBe(1); // the last complete one
    expect([c.start, Number(c.off.toFixed(2)), Number(c.dur.toFixed(2))]).toEqual([0, 2.08, 2]);
  });

  it('recovers an interrupted recording', async () => {
    $('btnRecVocal').click();
    await wait(20);
    for (let i = 0; i < 25; i++) recNode.port.onmessage({ data: { frame: i * 4096, data: new Float32Array(4096).fill(0.1) } });
    await wait(); // the page is destroyed here, "stop" never happens
    expect(idb.stores.live.size).toBeGreaterThan(0);
    await openStudio();
    expect([...document.querySelectorAll('.clip .t')].map((n) => n.textContent)).toEqual(['Enregistrement récupéré']);
    expect(idb.stores.live.size).toBe(0);
  });

  it('never announces an empty take as a success and opens the microphone once', async () => {
    $('btnRecVocal').click(); $('btnRecVocal').click();
    await wait(20);
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);
    $('btnRecVocal').click();
    await wait(20);
    expect(status()).toContain('Aucun son reçu');
    expect(song().tracks[0].clips).toHaveLength(0);
    vi.spyOn(FakeCtx.prototype, 'createMediaStreamSource').mockImplementation(() => { throw new Error('format'); });
    micTrack.stop.mockClear();
    $('btnRecVocal').click();
    await wait(20);
    expect(micTrack.stop).toHaveBeenCalled();
    expect(status()).toContain('Micro inaccessible');
  });
});

describe('studio: clip processing', () => {
  const core = script.slice(script.indexOf('function dspCore()'), script.indexOf('// end dspCore'));
  const dsp = new Function(`${core}; return dspCore();`)();
  const SR = 44100;
  const tone = (f: number, sec: number) => Float32Array.from({ length: SR * sec }, (_, i) => { let s = 0; for (let k = 1; k < 8; k++) s += Math.sin((2 * Math.PI * f * k * i) / SR) / k; return s * 0.3; });
  /** Median pitch of the middle of a sound. */
  const pitch = (x: Float32Array) => { const f = ([...dsp.pitchTrack(x, SR)] as number[]).slice(30, 70).filter(Boolean).sort((a, b) => a - b); return f[f.length >> 1]; };

  it('changes the pitch without the length, and the length without the pitch', () => {
    const [up] = dsp.processClip([tone(200, 1)], SR, { pitch: 7, stretch: 1 });
    expect(Math.abs(up.length - SR)).toBeLessThan(3);
    expect(pitch(up)).toBeCloseTo(200 * 2 ** (7 / 12), 0);
    const [long] = dsp.processClip([tone(200, 1)], SR, { pitch: 0, stretch: 1.5 });
    expect(long.length).toBe(SR * 1.5);
    expect(pitch(long)).toBeCloseTo(200, 0);
  });

  it('brings an out-of-tune voice to the nearest note of the scale', () => {
    const [x] = dsp.processClip([tone(220 * 2 ** (0.4 / 12), 1)], SR, { pitch: 0, stretch: 1, tune: 1, scale: [9, 0, 4] });
    expect(1200 * Math.abs(Math.log2(pitch(x) / 220))).toBeLessThan(6);
  });
});
