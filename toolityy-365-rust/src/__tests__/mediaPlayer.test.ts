// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
const dialogOpen = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a), convertFileSrc: (s: string) => s }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: (...a: unknown[]) => dialogOpen(...a), save: vi.fn() }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }));
vi.mock('../utils/qr', () => ({ renderQrToElement: vi.fn() }));

import { findSubtitle, mountMediaPlayer, parseSrtOrVtt } from '../apps/mediaPlayer';
import { isFinished, withPosition } from '../apps/resumeStore';
import { mountMediaServerView } from '../apps/mediaServer';

const f = (name: string) => ({ path: `C:\\v\\${name}`, name, ext: '', size: 1 });
const flush = async () => { for (let i = 0; i < 15; i++) await Promise.resolve(); };
const srt = (text: string) => `1\n00:00:01,000 --> 00:00:05,000\n${text}\n`;

let root: HTMLElement;
let toasts: string[];
let files: any[];
let subs: any[];
let mode: string;
let slow: Record<string, Promise<void>>;
let gains: any[];
let minis: any[];

const $ = <T extends HTMLElement>(s: string) => root.querySelector(s) as T;
const video = () => $<HTMLVideoElement>('#mpVideo') as any;
const srcPath = () => decodeURIComponent(video().src.split('path=')[1]?.split('&')[0] || '');
const label = () => $('#mpPlayBtn').textContent;

function mount() {
  root = document.createElement('div');
  toasts = [];
  return mountMediaPlayer(root, { showToast: (m) => { toasts.push(m); }, downloadBlob: async () => {} });
}
function at(sec: number, dur = 100) {
  video()._dur = dur; video().currentTime = sec;
  video().dispatchEvent(new Event('timeupdate'));
}
const end = async () => { video()._paused = true; video().dispatchEvent(new Event('ended')); await flush(); };
const onMini = (e: Event) => { minis.push((e as CustomEvent).detail); };

beforeEach(() => {
  files = [f('E1.mp4'), f('E10.mp4'), f('E2.mp4')];
  subs = []; mode = 'direct'; slow = {}; gains = []; minis = [];
  invoke.mockReset(); dialogOpen.mockReset();
  invoke.mockImplementation(async (cmd: string, a: any) => {
    if (cmd === 'media_probe') { await slow[a.filePath]; return { durationSec: 100, videoCodec: '', audioCodec: '', recommendedMode: mode, ffmpegReady: true }; }
    if (cmd === 'media_stream_url') return `http://127.0.0.1:1/stream?path=${encodeURIComponent(a.filePath)}`;
    if (cmd === 'media_live_url') return `http://127.0.0.1:1/live?path=${encodeURIComponent(a.filePath)}&t=${a.startSec}&mode=${a.mode}`;
    if (cmd === 'media_ffmpeg_status') return 'ffmpeg';
    if (cmd === 'fs_list_sibling_media') return { dir: '', files: files.map((x) => ({ ...x })), index: 0, subtitles: subs };
    if (cmd === 'fs_read_text') return srt(a.filePath);
    return null;
  });
  const P = HTMLMediaElement.prototype as any;
  const def = (k: string, d: any) => Object.defineProperty(P, k, { configurable: true, ...d });
  def('paused', { get(this: any) { return this._paused !== false; } });
  def('duration', { get(this: any) { return this._dur ?? NaN; } });
  def('currentTime', { get(this: any) { return this._t || 0; }, set(this: any, v: number) { this._t = v; } });
  P.play = function () { this._paused = false; this.dispatchEvent(new Event('play')); return Promise.resolve(); };
  P.pause = function () { if (this._paused === false) { this._paused = true; this.dispatchEvent(new Event('timeupdate')); this.dispatchEvent(new Event('pause')); } };
  P.load = function () { this._paused = true; };
  const node = () => ({ connect() {}, disconnect() {}, gain: { value: 1 }, frequency: {}, Q: {}, frequencyBinCount: 8 });
  vi.stubGlobal('AudioContext', class {
    state = 'running'; destination = {};
    createMediaElementSource() { return node(); }
    createAnalyser() { return node(); }
    createBiquadFilter() { const n = node(); gains.push(n); return n; }
    createGain() { const n = node(); gains.push(n); return n; }
  });
  vi.stubGlobal('requestAnimationFrame', () => 0);
  window.addEventListener('t365-nowplaying', onMini);
});
afterEach(() => { window.removeEventListener('t365-nowplaying', onMini); vi.unstubAllGlobals(); });

describe('video player: subtitles', () => {
  it('matches the right episode and reads usual files', () => {
    const s = (name: string) => ({ name });
    expect(findSubtitle('Film 1.mkv', [s('Film 10.srt'), s('Film 1.fr.srt')])?.name).toBe('Film 1.fr.srt');
    expect(findSubtitle('Film 1.mkv', [s('Film 1.en.srt'), s('Film 1.srt')])?.name).toBe('Film 1.srt');
    expect(findSubtitle('Film 1.mkv', [s('Film 10.srt')])).toBeUndefined();
    expect(parseSrtOrVtt('1\r\n00:00:01,500 --> 00:00:02,000\r\n{\\an8}<i>Oui</i>\r\n \r\n2\r\n01:00:00,000 --> 01:00:01,000\r\nNon'))
      .toEqual([{ start: 1.5, end: 2, text: 'Oui' }, { start: 3600, end: 3601, text: 'Non' }]);
  });

  it('never shows the subtitles or the offset of the previous episode', async () => {
    subs = [{ ...f('E1.srt') }];
    const p = mount();
    await p.openMediaPath('C:\\v\\E1.mp4'); await flush();
    at(2);
    expect($('#mpSubOverlay').textContent).toBe('C:\\v\\E1.srt');
    $('#mpSubPlus').click();
    subs = [];
    $('#mpNextBtn').click(); await flush();
    expect(srcPath()).toBe('C:\\v\\E2.mp4');
    at(2);
    expect($('#mpSubOverlay').style.display).toBe('none');
    expect($('#mpSubOffLbl').textContent).toBe('0.0 s');
  });

  it('refuses a subtitle file without any line', async () => {
    mount();
    dialogOpen.mockResolvedValue(['C:\\v\\x.srt']);
    invoke.mockImplementation(async () => 'rien');
    $('#mpSubLoadBtn').click(); await flush();
    expect(toasts).toEqual(['Aucune réplique trouvée dans ce fichier de sous-titres.']);
  });
});

describe('video player: playback', () => {
  it('goes E1, E2, E10 and stops, or loops a single file', async () => {
    const p = mount();
    await p.openMediaPath('C:\\v\\E1.mp4'); await flush();
    await end(); expect(srcPath()).toBe('C:\\v\\E2.mp4');
    await end(); expect(srcPath()).toBe('C:\\v\\E10.mp4');
    await end(); expect(video().paused).toBe(true);
    expect(label()).toContain('Lire');
    files = [f('solo.mp4')];
    await p.openMediaPath('C:\\v\\solo.mp4'); await flush();
    $('#mpLoopBtn').click();
    await end();
    expect(video().paused).toBe(false);
  });

  it('keeps the last file opened when an earlier one answers late', async () => {
    let release = () => {};
    slow['C:\\v\\E1.mp4'] = new Promise((r) => { release = r; });
    const p = mount();
    const first = p.openMediaPath('C:\\v\\E1.mp4');
    await p.openMediaPath('C:\\v\\E2.mp4'); await flush();
    release(); await first; await flush();
    expect(srcPath()).toBe('C:\\v\\E2.mp4');
    expect(root.querySelector('.mp-pl-item.active')!.textContent).toContain('E2.mp4');
  });

  it('applies the speed, volume and equalizer chosen before opening', async () => {
    const p = mount();
    const sp = $<HTMLSelectElement>('#mpSpeed'); sp.value = '1.5'; sp.dispatchEvent(new Event('change'));
    const v = $<HTMLInputElement>('#mpVol'); v.value = '150'; v.dispatchEvent(new Event('input'));
    const pre = $<HTMLSelectElement>('#maPreset'); pre.value = 'bass'; pre.dispatchEvent(new Event('change'));
    await p.openMediaPath('C:\\v\\E1.mp4'); await flush();
    expect(gains.map((g) => g.gain.value)).toEqual([1.5, 7, 5, 1, 0, 0, 0]); // volume, then the six bands
    expect(video().defaultPlaybackRate).toBe(1.5);
  });

  it('resumes at the requested time (detached window)', async () => {
    const p = mount();
    await p.openMediaPath('C:\\v\\E1.mp4', true, 61); await flush();
    video().dispatchEvent(new Event('loadedmetadata'));
    expect(video().currentTime).toBe(61);
  });

  it('loops, seeks and restarts at the real position in converted playback', async () => {
    mode = 'full';
    const p = mount();
    await p.openMediaPath('C:\\v\\E1.mp4', true, 40); await flush();
    at(5); $('#mpSetA').click();
    at(12); $('#mpSetB').click();
    expect($('#mpABLabel').textContent).toBe('A: 00:45 → B: 00:52');
    at(12); await flush();
    expect(video().src).toContain('&t=45&');
    $('#mpClrAB').click();
    $('#mpLoopBtn').click(); $('#mpLoopBtn').click(); // one
    await end();
    expect(video().src).toContain('&t=0&');
  });

  it('plays exactly the files chosen, and keeps an unlisted format in its list', async () => {
    const p = mount();
    dialogOpen.mockResolvedValue(['C:\\v\\E10.mp4', 'D:\\x\\Z.mp4']);
    $('#mpOpenBtn').click(); await flush();
    expect([...root.querySelectorAll('.mp-pl-item')].map((b) => (b as HTMLElement).title)).toEqual(['E10.mp4', 'Z.mp4']);
    await p.openMediaPath('C:\\v\\E3.flv'); await flush();
    expect(root.querySelector('.mp-pl-item.active')!.textContent).toContain('E3.flv');
    $('#mpNextBtn').click(); await flush();
    expect(srcPath()).toBe('C:\\v\\E10.mp4');
  });

  it('retries a web radio without cross-origin access, then says why it fails', async () => {
    mount();
    $<HTMLInputElement>('#mpStreamUrlInput').value = 'https://radio.example/live.mp3';
    $('#mpStreamUrlGo').click();
    expect(video().getAttribute('crossorigin')).toBe('anonymous');
    video().dispatchEvent(new Event('error'));
    const radio = $<HTMLVideoElement>('#mpRadio') as any;
    expect(radio.hasAttribute('crossorigin')).toBe(false);
    expect(radio.src).toContain('radio.example');
    expect([radio.paused, video().hasAttribute('src')]).toEqual([false, false]);
    radio.dispatchEvent(new Event('error'));
    expect(toasts.pop()).toContain('Flux illisible');
  });

  it('plays a web radio after a local file, then goes back to the file', async () => {
    const p = mount();
    await p.openMediaPath('C:\\v\\E1.mp4'); await flush();
    $<HTMLInputElement>('#mpStreamUrlInput').value = 'https://radio.example/live.mp3';
    $('#mpStreamUrlGo').click();
    video().dispatchEvent(new Event('error'));
    const radio = $<HTMLVideoElement>('#mpRadio') as any;
    expect([radio.paused, label()]).toEqual([false, '⏸ Pause']);
    $('#mpPlayBtn').click();
    expect(radio.paused).toBe(true);
    await p.openMediaPath('C:\\v\\E2.mp4'); await flush();
    expect(radio.hasAttribute('src')).toBe(false);
    expect(srcPath()).toBe('C:\\v\\E2.mp4');
  });
});

describe('video player: resume, tracks and settings', () => {
  it('knows what is worth remembering', () => {
    const none = { on: true, items: {} };
    expect(isFinished(7000, 7200)).toBe(false);
    expect(isFinished(7100, 7200)).toBe(true);
    expect(withPosition(none, 'a', 5, 1000)).toBeNull();
    expect(withPosition(none, 'a', 20, 50)).toBeNull();
    expect(withPosition({ on: false, items: {} }, 'a', 20, 1000)).toBeNull();
    const one = withPosition(none, 'a', 200, 1000, 1)!;
    expect(one.items.a.t).toBe(200);
    expect(withPosition(one, 'a', 995, 1000)!.items).toEqual({});
  });

  it('resumes a film where it stopped, starts again on request, and remembers the volume', async () => {
    const store: Record<string, any> = {};
    const base = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (cmd: string, a: any) => {
      if (cmd === 'store_get') return store[a.key] ?? a.fallback;
      if (cmd === 'store_set') { store[a.key] = JSON.parse(JSON.stringify(a.value)); return true; }
      return base(cmd, a);
    });
    const p = mount();
    await p.openMediaPath('C:\\v\\E1.mp4'); await flush();
    at(42);
    video().pause();
    await flush(); await flush();
    expect(store.media_resume.items['C:\\v\\E1.mp4'].t).toBe(42);
    await p.openMediaPath('C:\\v\\E2.mp4'); await flush();
    expect($('#mpResumeBar').style.display).toBe('none');
    await p.openMediaPath('C:\\v\\E1.mp4'); await flush(); await flush();
    expect($('#mpResumeMsg').textContent).toBe('Reprise à 00:42');
    video()._t = 0;
    video().dispatchEvent(new Event('loadedmetadata'));
    expect(video().currentTime).toBe(42);
    $('#mpRestart').click(); await flush(); await flush();
    expect(video().currentTime).toBe(0);
    expect(store.media_resume.items['C:\\v\\E1.mp4']).toBeUndefined();
    $<HTMLInputElement>('#mpVol').value = '35';
    $('#mpVol').dispatchEvent(new Event('input'));
    await new Promise((r) => setTimeout(r, 450));
    mount(); await flush();
    expect($<HTMLInputElement>('#mpVol').value).toBe('35');
  });

  it('switches to another language and keeps the clock on the real start', async () => {
    const base = invoke.getMockImplementation()!;
    const t = (index: number, lang: string) => ({ index, lang, title: '', codec: 'aac', default: index === 0, text: true });
    invoke.mockImplementation(async (cmd: string, a: any) => cmd === 'media_tracks' ? { audio: [t(0, 'fr'), t(1, 'en')], subs: [t(0, 'fr')] }
      : cmd === 'media_live_start' ? a.startSec - 4 : cmd === 'media_extract_subtitle' ? srt('Dedans') : base(cmd, a));
    const p = mount();
    await p.openMediaPath('C:\\v\\E1.mp4'); await flush();
    at(50);
    const s = $<HTMLSelectElement>('#mpAudTrack');
    expect([...s.options].map((o) => o.textContent)).toEqual(['1. français', '2. anglais']);
    s.value = '1'; s.dispatchEvent(new Event('change')); await flush();
    expect(video().src).toContain('&t=50&mode=audio&a=1');
    at(2);
    expect($('#mpCurTime').textContent).toBe('00:48');
    const sub = $<HTMLSelectElement>('#mpSubTrack');
    sub.value = '0'; sub.dispatchEvent(new Event('change')); await flush();
    expect(toasts.pop()).toContain('Sous-titres affichés');
  });

  it('a mini-player closed with its stop button stays closed', async () => {
    const p = mount();
    await p.openMediaPath('C:\\v\\E1.mp4'); await flush();
    at(3);
    expect(minis[minis.length - 1].active).toBe(true);
    window.dispatchEvent(new CustomEvent('t365-miniplayer-cmd', { detail: { source: 'media', cmd: 'stop' } }));
    video().dispatchEvent(new Event('timeupdate'));
    expect(minis[minis.length - 1].active).toBe(false);
  });
});

describe('home media server', () => {
  const lan = (o = {}) => ({ running: true, port: 8096, localIp: '', webUrl: 'http://x/', m3uUrl: '', dlnaName: '', folders: [], itemCount: 3, videoCount: 0, audioCount: 3, photoCount: 0, ...o });
  let started: any[];
  async function open(running: boolean, start: (a: any) => any = (a) => lan({ port: a.port })) {
    started = []; toasts = [];
    invoke.mockImplementation(async (cmd: string, a: any) => {
      if (cmd === 'store_get') return { folders: ['C:\\a', 'C:\\b'], name: 'N', port: 8096 };
      if (cmd === 'lan_media_status') return lan({ running });
      if (cmd === 'lan_media_stop') { started.push('stop'); return lan({ running: false }); }
      if (cmd === 'lan_media_start') { started.push(a); return start(a); }
      return true;
    });
    root = document.createElement('div');
    mountMediaServerView(root, { showToast: (m) => { toasts.push(m); } });
    await flush();
  }

  it('refuses an impossible port and restarts when the port changes', async () => {
    await open(true);
    $<HTMLInputElement>('#msPort').value = '99999';
    $('#msRescanBtn').click(); await flush();
    expect(toasts.pop()).toContain('Port invalide');
    expect(started).toEqual([]);
    $<HTMLInputElement>('#msPort').value = '9000';
    $('#msRescanBtn').click(); await flush();
    expect(started[0]).toBe('stop');
    expect(started[1].port).toBe(9000);
  });

  it('says when a removed folder is still shared and keeps the typed name', async () => {
    await open(true, () => { throw 'verrou'; });
    $<HTMLInputElement>('#msName').value = 'Salon';
    $('[data-ms-rm="0"]').click(); await flush();
    expect(toasts.join()).toContain('n’a pas pris en compte');
    expect($<HTMLInputElement>('#msName').value).toBe('Salon');
    expect(root.querySelectorAll('[data-ms-rm]')).toHaveLength(1);
  });

  it('does not present an empty server or a busy port as a plain success', async () => {
    await open(false, () => lan({ itemCount: 0 }));
    $('#msStartBtn').click(); await flush();
    expect(toasts.pop()).toContain('aucun fichier');
    await open(false, () => lan({ port: 51234 }));
    $('#msStartBtn').click(); await flush();
    expect(toasts.pop()).toContain('Port 8096 déjà utilisé');
  });
});
