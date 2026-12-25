// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
const dialogOpen = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a), convertFileSrc: (s: string) => s }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: (...a: unknown[]) => dialogOpen(...a), save: vi.fn() }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }));

import { byName, fadeLevel, mountMusicPlayer } from '../apps/musicPlayer';

const f = (name: string, dir = 'C:\\m') => ({ path: `${dir}\\${name}`, name, ext: name.split('.').pop()!, size: 1 });
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

let decks: any[];
let store: Record<string, any>;
let siblings: any[];
let toasts: string[];
let root: HTMLElement;
let minis: any[];
let ctxs: any[];
let unplayable: string[];

function param(value = 1) {
  return { value, cancelScheduledValues: vi.fn(), setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() };
}
class FakeCtx {
  currentTime = 0; sampleRate = 100; state = 'running'; destination = {}; gains: any[] = [];
  constructor() { ctxs.push(this); }
  n() { return { connect() {}, gain: param(), frequency: param(), Q: param(), pan: param(), ratio: param(), threshold: param(), frequencyBinCount: 64 }; }
  createGain() { const g = this.n(); this.gains.push(g); return g; }
  createMediaElementSource() { return this.n(); }
  createBiquadFilter() { return this.n(); }
  createDynamicsCompressor() { return this.n(); }
  createConvolver() { return this.n(); }
  createStereoPanner() { return this.n(); }
  createAnalyser() { return this.n(); }
  createChannelSplitter() { return this.n(); }
  createBuffer(_c: number, l: number) { return { getChannelData: () => new Float32Array(l) }; }
  resume() { return Promise.resolve(); }
}

const $ = <T extends HTMLElement>(s: string) => root.querySelector(s) as T;
const playing = () => decks.filter((d) => !d.paused);
const nowPath = () => decodeURIComponent((playing()[0]?.src || '').split('path=')[1] || '');
const title = () => $('#muTitle').textContent;

function mount() {
  root = document.createElement('div');
  toasts = [];
  return mountMusicPlayer(root, { showToast: (m) => { toasts.push(m); }, openInToolbox: () => {} });
}
/** Moves the active deck to a position and lets the player react, as the browser does. */
function at(sec: number, dur = 100) {
  const d = playing()[0];
  d._dur = dur; d.currentTime = sec;
  d.dispatchEvent(new Event('timeupdate'));
}
const end = async () => { const d = playing()[0]; d._paused = true; d.dispatchEvent(new Event('ended')); await flush(); };

beforeEach(() => {
  vi.useFakeTimers();
  decks = []; ctxs = []; minis = []; unplayable = [];
  store = {};
  siblings = [f('1 - a.mp3'), f('10 - c.mp3'), f('2 - b.mp3')];
  invoke.mockReset();
  dialogOpen.mockReset();
  invoke.mockImplementation(async (cmd: string, a: any) => {
    if (cmd === 'store_get') return store[a.key] === undefined ? a.fallback : JSON.parse(JSON.stringify(store[a.key]));
    if (cmd === 'store_set') { store[a.key] = JSON.parse(JSON.stringify(a.value)); return true; }
    if (cmd === 'media_stream_url') return `http://127.0.0.1:1/stream?path=${encodeURIComponent(a.filePath)}`;
    if (cmd === 'fs_list_sibling_media') return { dir: '', files: siblings.map((x) => ({ ...x })), index: 0, subtitles: [] };
    if (cmd === 'fs_list_rename') return siblings.map((x) => ({ ...x }));
    return null;
  });
  const P = HTMLMediaElement.prototype as any;
  const def = (k: string, d: any) => Object.defineProperty(P, k, { configurable: true, ...d });
  def('paused', { get(this: any) { return this._paused !== false; } });
  def('duration', { get(this: any) { return this._dur ?? NaN; } });
  def('currentTime', { get(this: any) { return this._t || 0; }, set(this: any, v: number) { this._t = v; } });
  P.play = function () {
    if (unplayable.some((u) => decodeURIComponent(this.src).includes(u))) {
      this.dispatchEvent(new Event('error'));
      return Promise.reject(new Error('NotSupportedError'));
    }
    this._paused = false; this.dispatchEvent(new Event('play')); this.dispatchEvent(new Event('playing'));
    return Promise.resolve();
  };
  P.pause = function () {
    if (this._paused === false) { this._paused = true; this.dispatchEvent(new Event('timeupdate')); this.dispatchEvent(new Event('pause')); }
  };
  P.load = function () { this._paused = true; };
  const RealAudio = window.Audio;
  vi.stubGlobal('Audio', function () { const a = new RealAudio(); decks.push(a); return a; });
  vi.stubGlobal('AudioContext', FakeCtx);
  vi.stubGlobal('requestAnimationFrame', () => 0);
  window.addEventListener('t365-nowplaying', onMini);
});
const onMini = (e: Event) => { minis.push((e as CustomEvent).detail); };
afterEach(() => { window.removeEventListener('t365-nowplaying', onMini); delete (window as any).__T365_LAUNCH__; vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('music player: order and transitions', () => {
  it('orders tracks by number and keeps constant power through a smooth fade', () => {
    expect([f('10 - c.mp3'), f('2 - b.mp3'), f('1 - a.mp3')].sort(byName).map((x) => x.name)).toEqual(['1 - a.mp3', '2 - b.mp3', '10 - c.mp3']);
    for (const x of [0, 0.25, 0.5, 0.8, 1]) {
      expect(fadeLevel(x, 'smooth', 'in') ** 2 + fadeLevel(x, 'smooth', 'out') ** 2).toBeCloseTo(1, 10);
      expect(fadeLevel(x, 'linear', 'in') + fadeLevel(x, 'linear', 'out')).toBeCloseTo(1, 10);
    }
  });

  it('keeps playing when "next" is pressed twice during a crossfade', async () => {
    const p = mount();
    await p.openAudioPath('C:\\m\\1 - a.mp3');
    $('#muNextBtn').click(); await flush();
    vi.advanceTimersByTime(1000);
    $('#muNextBtn').click(); await flush();
    expect(nowPath()).toBeTruthy();
    vi.advanceTimersByTime(20000);
    expect(playing()).toHaveLength(1);
    expect(nowPath()).toBe('C:\\m\\10 - c.mp3');
    expect($('#muPlayBtn').textContent).toContain('Pause');
  });

  it('pauses both decks when paused in the middle of a crossfade', async () => {
    const p = mount();
    await p.openAudioPath('C:\\m\\1 - a.mp3');
    $('#muNextBtn').click(); await flush();
    expect(playing()).toHaveLength(2);
    $('#muPlayBtn').click();
    expect(playing()).toHaveLength(0);
    $('#muPlayBtn').click(); await flush();
    vi.advanceTimersByTime(20000);
    expect(playing()).toHaveLength(1);
  });

  it('leaves a repeated track on "next", repeats it on its own, and stops at the end when repeat is off', async () => {
    const p = mount();
    const xf = $<HTMLInputElement>('#muXfRange'); xf.value = '0'; xf.dispatchEvent(new Event('input'));
    await p.openAudioPath('C:\\m\\1 - a.mp3');
    $('#muRepBtn').click(); // one
    await end();
    expect(title()).toBe('1 - a');
    $('#muNextBtn').click(); await flush();
    expect(title()).toBe('2 - b');
    $('#muRepBtn').click(); // off
    await end();
    expect(title()).toBe('10 - c');
    await end();
    expect(playing()).toHaveLength(0);
    expect($('#muPlayBtn').textContent).toContain('Lire');
  });

  it('plays every track once in shuffle, then stops, and "previous" goes back', async () => {
    siblings = Array.from({ length: 12 }, (_, i) => f(`${i + 1}.mp3`));
    const p = mount();
    const xf = $<HTMLInputElement>('#muXfRange'); xf.value = '0'; xf.dispatchEvent(new Event('input'));
    await p.openAudioPath('C:\\m\\1.mp3');
    $('#muRepBtn').click(); $('#muRepBtn').click(); // off
    $('#muShufBtn').click();
    const seen = [title()];
    while (playing().length && seen.length < 40) { await end(); if (playing().length) seen.push(title()); }
    expect(new Set(seen).size).toBe(12);
    expect(seen).toHaveLength(12);
    $('#muPrevBtn').click(); await flush();
    expect(title()).toBe(seen[10]);
  });

  it('stays inside an A-B loop near the end of a track', async () => {
    const p = mount();
    await p.openAudioPath('C:\\m\\1 - a.mp3');
    // B placed before A: the order must not matter.
    playing()[0]._dur = 100; playing()[0].currentTime = 99.5; $('#muABBtn').click();
    playing()[0].currentTime = 90; $('#muABBtn').click();
    at(98); await flush();
    expect(title()).toBe('1 - a');
    at(99.6);
    expect(playing()[0].currentTime).toBe(90);
  });

  it('preloads the next track when crossfade is off and plays the prepared deck', async () => {
    const p = mount();
    const xf = $<HTMLInputElement>('#muXfRange'); xf.value = '0'; xf.dispatchEvent(new Event('input'));
    await p.openAudioPath('C:\\m\\1 - a.mp3');
    at(95); await flush();
    const idle = decks.find((d) => d.paused);
    expect(decodeURIComponent(idle.src)).toContain('2 - b.mp3');
    const calls = invoke.mock.calls.filter((c) => c[0] === 'media_stream_url').length;
    await end();
    expect(playing()).toEqual([idle]);
    expect(title()).toBe('2 - b');
    expect(invoke.mock.calls.filter((c) => c[0] === 'media_stream_url')).toHaveLength(calls);
  });
});

describe('music player: files and errors', () => {
  it('opens the chosen file even when the folder listing leaves it out (WMA)', async () => {
    const p = mount();
    await p.openAudioPath('C:\\m\\3 - z.wma');
    expect(nowPath()).toBe('C:\\m\\3 - z.wma');
    expect([...root.querySelectorAll('[data-midx]')].map((b) => (b as HTMLElement).title)).toEqual(['1 - a.mp3', '2 - b.mp3', '3 - z.wma', '10 - c.mp3']);
  });

  it('says when a track cannot be read, moves on, and stops if none can', async () => {
    unplayable = ['1 - a'];
    const p = mount();
    await p.openAudioPath('C:\\m\\1 - a.mp3'); await flush();
    expect(toasts.join()).toContain('« 1 - a.mp3 » ne peut pas être lu');
    expect($('#muPlayBtn').textContent).toContain('Lire');
    vi.advanceTimersByTime(1600); await flush();
    expect(title()).toBe('2 - b');
    unplayable = ['.mp3'];
    toasts.length = 0;
    $('#muNextBtn').click(); await flush();
    for (let i = 0; i < 10; i++) { vi.advanceTimersByTime(2000); await flush(); }
    expect(toasts).toHaveLength(3);
    expect(playing()).toHaveLength(0);
  });

  it('empties the player with the list', async () => {
    const p = mount();
    await p.openAudioPath('C:\\m\\1 - a.mp3');
    $('#muClearPl').click();
    $('#muPlayBtn').click(); await flush();
    expect(playing()).toHaveLength(0);
    expect($('#muPlayBtn').textContent).toContain('Lire');
    expect(minis[minis.length - 1].active).toBe(false);
  });

  it('counts only the tracks really added and escapes their names', async () => {
    const p = mount();
    siblings = [f('1 - a.mp3'), f('<img src=x onerror=alert(1)>.mp3')];
    await p.openAudioPath('C:\\m\\1 - a.mp3');
    dialogOpen.mockResolvedValue('C:\\m');
    siblings.push(f('new.mp3'));
    $('#muAddFolderBtn').click(); await flush();
    expect(toasts.join()).toContain('1 piste(s) ajoutée(s)');
    expect(root.querySelector('#muTrackList img')).toBeNull();
  });

  it('shows a large library in slices', async () => {
    siblings = Array.from({ length: 5000 }, (_, i) => f(`${i}.mp3`));
    const p = mount();
    await p.openAudioPath('C:\\m\\0.mp3');
    expect($('#muLibCount').textContent).toContain('5000');
    expect(root.querySelectorAll('[data-midx]')).toHaveLength(400);
    $('[data-mmore]').click();
    expect(root.querySelectorAll('[data-midx]')).toHaveLength(800);
  });
});

describe('music player: library, lyrics and settings', () => {
  const names = () => [...root.querySelectorAll('[data-midx]')].map((b) => (b as HTMLElement).title);
  const answers = (more: (cmd: string, a: any) => unknown) => {
    const base = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (cmd: string, a: any) => { const r = more(cmd, a); return r === undefined ? base(cmd, a) : r; });
  };

  it('brings the emptied list back, with the track and the position', async () => {
    const p = mount();
    await p.openAudioPath('C:\\m\\2 - b.mp3'); await flush();
    at(42);
    $('#muClearPl').click(); await flush();
    expect(names()).toEqual([]);
    $('#muUndoBtn').click(); await flush();
    expect(names()).toEqual(['1 - a.mp3', '2 - b.mp3', '10 - c.mp3']);
    playing()[0].dispatchEvent(new Event('loadedmetadata'));
    expect([nowPath(), playing()[0].currentTime]).toEqual(['C:\\m\\2 - b.mp3', 42]);
  });

  it('removes and moves tracks without stopping the music', async () => {
    const p = mount();
    await p.openAudioPath('C:\\m\\2 - b.mp3'); await flush();
    $('[data-mdel="0"]').click();
    expect(names()).toEqual(['2 - b.mp3', '10 - c.mp3']);
    $('[data-midx="0"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }));
    expect(names()).toEqual(['10 - c.mp3', '2 - b.mp3']);
    expect(nowPath()).toBe('C:\\m\\2 - b.mp3');
    $('#muPrevBtn').click(); await flush();
    expect(title()).toBe('10 - c');
  });

  it('shows the tags of the files, groups them and plays one album only', async () => {
    const tag: Record<string, any> = { '1 - a.mp3': ['Un', 'X', 'Alpha', 2], '2 - b.mp3': ['Deux', 'Y', 'Beta', 1], '10 - c.mp3': ['Trois', 'X', 'Alpha', 1] };
    answers((cmd, a) => cmd === 'music_read_tags' ? a.paths.map((path: string) => { const [title, artist, album, track] = tag[path.split('\\').pop()!]; return { path, title, artist, album, track }; }) : undefined);
    const p = mount();
    await p.openAudioPath('C:\\m\\2 - b.mp3'); await flush(); await flush();
    expect([title(), $('#muArtist').textContent]).toEqual(['Deux', 'Y • Beta']);
    const v = $<HTMLSelectElement>('#muView'); v.value = 'album'; v.dispatchEvent(new Event('change'));
    expect([...root.querySelectorAll('[data-group] strong')].map((x) => x.textContent)).toEqual(['Alpha', 'Beta']);
    $('[data-gplay="0"]').click(); await flush();
    vi.advanceTimersByTime(5000);
    expect(title()).toBe('Trois');
    $('#muNextBtn').click(); await flush(); vi.advanceTimersByTime(5000);
    expect(title()).toBe('Un');
    $('#muNextBtn').click(); await flush(); vi.advanceTimersByTime(5000);
    expect(title()).toBe('Trois');
  });

  it('scrolls the lyrics with the song and jumps to a clicked line', async () => {
    answers((cmd) => cmd === 'music_lyrics' ? { lrc: '[00:10]Un\n[00:20]<b>Deux</b>', lrcPath: '', text: '', synced: [] } : undefined);
    const p = mount();
    await p.openAudioPath('C:\\m\\1 - a.mp3'); await flush();
    at(21);
    expect(root.querySelector('[aria-current=true]')!.textContent).toBe('<b>Deux</b>');
    $('[data-li="0"]').click();
    expect(playing()[0].currentTime).toBe(10);
  });

  it('plays a WMA from its converted copy', async () => {
    answers((cmd) => cmd === 'media_ffmpeg_status' ? 'ffmpeg' : cmd === 'music_playable' ? 'C:\\cache\\z.m4a' : undefined);
    const p = mount();
    await p.openAudioPath('C:\\m\\3 - z.wma'); await flush();
    expect(nowPath()).toBe('C:\\cache\\z.m4a');
    expect(title()).toBe('3 - z');
  });

  it('keeps named lists, the volume and the equalizer; tells the panel about the track', async () => {
    const p = mount();
    const seen: (string | null)[] = [];
    p.practice.onTrackChange((x) => { seen.push(x); });
    await p.openAudioPath('C:\\m\\1 - a.mp3'); await flush();
    expect(p.practice.audio()).toBe(playing()[0]);
    vi.stubGlobal('prompt', () => 'Répétition');
    $('#muPlSave').click(); await flush();
    $<HTMLInputElement>('#muVol').value = '60'; $('#muVol').dispatchEvent(new Event('input'));
    const eq = $<HTMLInputElement>('[data-meq="0"]'); eq.value = '4'; eq.dispatchEvent(new Event('input'));
    $('#muClearPl').click();
    expect(seen).toEqual(['C:\\m\\1 - a.mp3', null]);
    vi.advanceTimersByTime(500); await flush();
    mount(); await flush();
    expect([$<HTMLInputElement>('#muVol').value, $<HTMLInputElement>('[data-meq="0"]').value]).toEqual(['60', '4']);
    const s = $<HTMLSelectElement>('#muPlSel');
    s.value = s.options[1].value; s.dispatchEvent(new Event('change')); await flush();
    expect(names()).toHaveLength(3);
  });
});

describe('music player: memory', () => {
  it('finds the list, the track and the position again after a restart', async () => {
    let p = mount();
    await p.openAudioPath('C:\\m\\2 - b.mp3');
    at(42);
    $('#muPlayBtn').click();
    vi.advanceTimersByTime(500); await flush();
    expect(store.music_session).toMatchObject({ index: 1, at: 42 });
    decks = [];
    p = mount(); await flush();
    expect(title()).toBe('2 - b');
    expect(playing()).toHaveLength(0);
    $('#muPlayBtn').click(); await flush();
    playing()[0].dispatchEvent(new Event('loadedmetadata'));
    expect(playing()[0].currentTime).toBe(42);
  });

  it('a detached window resumes at the right time and leaves the main list alone', async () => {
    (window as any).__T365_LAUNCH__ = { app: 'music', media: 'C:\\m\\1 - a.mp3', t: 73 };
    const p = mount();
    await p.openAudioPath('C:\\m\\1 - a.mp3');
    playing()[0].dispatchEvent(new Event('loadedmetadata'));
    expect(playing()[0].currentTime).toBe(73);
    vi.advanceTimersByTime(1000); await flush();
    expect(store.music_session).toBeUndefined();
  });

  it('keeps the entries saved by another window and reports a failed save', async () => {
    const p = mount();
    await p.openAudioPath('C:\\m\\1 - a.mp3');
    store.music_meta = { other: { title: 'X' } };
    $('#muFavBtn').click(); await flush();
    expect(store.music_meta).toEqual({ other: { title: 'X' }, 'C:\\m\\1 - a.mp3': { favorite: true } });
    const ok = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (c: string, a: any) => { if (c === 'store_set') throw 'disque plein'; return ok(c, a); });
    $('#muFavBtn').click(); await flush();
    expect(toasts.join()).toContain('non enregistrée : disque plein');
  });

  it('a mini-player closed with its stop button stays closed', async () => {
    const p = mount();
    await p.openAudioPath('C:\\m\\1 - a.mp3');
    at(5);
    expect(minis[minis.length - 1].active).toBe(true);
    window.dispatchEvent(new CustomEvent('t365-miniplayer-cmd', { detail: { source: 'music', cmd: 'stop' } }));
    decks.forEach((d) => d.dispatchEvent(new Event('timeupdate')));
    expect(minis[minis.length - 1].active).toBe(false);
  });

  it('fades out before the sleep timer pauses, then restores the volume', async () => {
    const p = mount();
    await p.openAudioPath('C:\\m\\1 - a.mp3');
    const sel = $<HTMLSelectElement>('#muSleepSel');
    sel.value = '15'; sel.dispatchEvent(new Event('change'));
    vi.advanceTimersByTime(15 * 60000 - 7000);
    const master = ctxs[0].gains[ctxs[0].gains.length - 1];
    expect(master.gain.linearRampToValueAtTime).toHaveBeenCalledWith(0, 8);
    expect(playing()).toHaveLength(1);
    vi.advanceTimersByTime(7000);
    expect(playing()).toHaveLength(0);
    expect(master.gain.value).toBe(1);
  });
});
