// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  store: {} as Record<string, unknown>, files: {} as Record<string, string>, missing: new Set<string>(),
  pick: [] as string[], savePath: null as string | null, speech: [] as { start_sec: number; end_sec: number }[],
  ffmpeg: [] as any[], ffResult: { ok: true } as any, temp: [] as number[], shred: [] as string[]
}));
vi.mock('../api/tauriBridge', () => ({
  isTauriRuntime: () => true,
  rustApi: {
    storeGet: async (k: string, d: unknown) => h.store[k] ?? d,
    storeSet: async (k: string, v: unknown) => { h.store[k] = v; return true; },
    readFileDirect: async (p: string) => { if (h.missing.has(p)) throw new Error('introuvable'); return { path: p, name: p.split(/[\\/]/).pop(), size: 1, base64: '' }; },
    mediaProbe: async () => ({ ffmpegReady: true, recommendedMode: 'direct' }),
    mediaTranscodeCompatible: async () => { throw new Error('non'); },
    mediaStreamUrl: async (p: string) => 'http://127.0.0.1:1/stream?path=' + (h.missing.has(p) ? 'MISSING' : encodeURIComponent(p)),
    videoExtractPeaks: async () => [0.2, 0.9], videoDetectSpeech: async () => h.speech,
    readTextFile: async (p: string) => h.files[p],
    writeBase64File: async (p: string, b: string) => { h.files[p] = new TextDecoder().decode(Uint8Array.from(atob(b), (c) => c.charCodeAt(0))); return 1; },
    saveFilePath: async () => h.savePath, pickFile: async () => h.pick,
    mediaFfmpegStatus: async () => 'ffmpeg', videoExportStatus: async () => ({ running: false }), videoExportCancel: async () => true,
    videoSaveTempBlob: async (b: number[]) => { h.temp.push(b.length); return `C:\\t\\r${h.temp.length}.webm`; },
    videoExportFfmpeg: async (a: unknown) => { h.ffmpeg.push(a); return h.ffResult; },
    videoDeleteTempBlobs: async (p: string[]) => { h.shred.push(...p); }
  }
}));
import { mountVideoEditor, type VideoEditorController } from '../apps/videoEditor';

const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const downloads: string[] = [];
let toasts: string[] = [], root: HTMLElement, ed: VideoEditorController;
const $ = <T extends HTMLElement>(s: string) => root.querySelector(s) as T;
const lane = (k: string) => [...root.querySelectorAll<HTMLElement>(`[data-lane="${k}"] > div`)];
const select = (el: HTMLElement) => { el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); window.dispatchEvent(new MouseEvent('mouseup')); };
const seek = (t: number) => { $('#veRuler').dispatchEvent(new MouseEvent('mousedown', { clientX: t * 52, bubbles: true })); window.dispatchEvent(new MouseEvent('mouseup')); };
const set = (s: string, v: string, ev = 'input') => { const e = $<HTMLInputElement>(s); e.value = v; e.dispatchEvent(new Event(ev, { bubbles: true })); };
const key = (o: KeyboardEventInit) => window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...o }));
const projectAt = (p: string) => JSON.parse(h.files[p]);
const removedSrc: Element[] = [];

beforeEach(() => {
  Object.assign(h, { store: {}, files: {}, missing: new Set(), pick: [], savePath: null, speech: [], ffmpeg: [], ffResult: { ok: true }, temp: [], shred: [] });
  toasts = []; downloads.length = 0; removedSrc.length = 0;
  const ctx: any = new Proxy({}, {
    get: (t: any, k) => k in t ? t[k] : k === 'measureText' ? (s: string) => ({ width: s.length * 20 }) : k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => undefined,
    set: (t, k, v) => { t[k] = v; return true; }
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx);
  const M = HTMLMediaElement.prototype;
  vi.spyOn(M, 'play').mockImplementation(async () => {}); vi.spyOn(M, 'pause').mockImplementation(() => {}); vi.spyOn(M, 'load').mockImplementation(() => {});
  vi.spyOn(M, 'duration', 'get').mockReturnValue(3);
  vi.spyOn(M, 'readyState', 'get').mockReturnValue(0);
  vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get').mockReturnValue(1280);
  vi.spyOn(HTMLVideoElement.prototype, 'videoHeight', 'get').mockReturnValue(720);
  const src = Object.getOwnPropertyDescriptor(M, 'src')!;
  vi.spyOn(M, 'src', 'set').mockImplementation(function (this: HTMLMediaElement, v: string) {
    src.set!.call(this, v);
    setTimeout(() => this.dispatchEvent(new Event(v.includes('MISSING') ? 'error' : 'loadedmetadata')), 0);
  });
  const rm = Element.prototype.removeAttribute;
  vi.spyOn(Element.prototype, 'removeAttribute').mockImplementation(function (this: Element, n: string) { if (n === 'src') removedSrc.push(this); rm.call(this, n); });
  URL.createObjectURL = vi.fn(() => 'blob:x' + Math.random()); URL.revokeObjectURL = vi.fn();
  vi.stubGlobal('confirm', vi.fn(async () => true)); // asynchronous, as in the desktop app
  root = document.createElement('div'); root.className = 'active'; document.body.appendChild(root);
  ed = mountVideoEditor(root, { showToast: (m) => { toasts.push(m); }, downloadBlob: async (_b, n) => { downloads.push(n); } });
});
afterEach(() => { root.classList.remove('active'); root.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('video editor', () => {
  it('keeps the other half alive when one half of a split clip is deleted', async () => {
    await ed.addMediaPath('C:\\v\\a.mp4');
    select(lane('video1')[0]); seek(1);
    $('#veSplitBtn').click();
    expect(lane('video1').map((e) => [parseFloat(e.style.left), parseFloat(e.style.width)])).toEqual([[0, 52], [52, 104]]);
    select(lane('video1')[1]);
    $('#veDelClipBtn').click();
    expect(removedSrc).toHaveLength(1);
    $('#veUndoBtn').click(); await wait(20);
    expect(lane('video1')).toHaveLength(2);
    $('#veUndoBtn').click(); await wait(20);
    expect(lane('video1').map((e) => parseFloat(e.style.width))).toEqual([156]);
  });

  it('saves generated sounds and reopens them; Ctrl+S reuses the file and does not split', async () => {
    await ed.addMediaPath('C:\\v\\a.mp4');
    root.querySelector<HTMLElement>('[data-ltab=audio]')!.click(); root.querySelector<HTMLElement>('[data-asfx=pop]')!.click();
    h.savePath = 'C:\\p\\Été n°1';
    select(lane('video1')[0]); seek(1);
    key({ key: 's', ctrlKey: true }); await wait(60);
    const p = projectAt('C:\\p\\Été n°1.toolityy-vid');
    expect(p.name).toBe('Été n°1');
    expect(p.clips).toHaveLength(2);
    expect(p.clips[1].embeddedMedia).toMatch(/^data:audio\/wav;base64,UklGR/);
    set('#veClipVol', '50');
    h.savePath = null;
    key({ key: 's', ctrlKey: true }); await wait(60);
    expect(projectAt('C:\\p\\Été n°1.toolityy-vid').clips[0].volume).toBe(50);
    await ed.openProjectPath('C:\\p\\Été n°1.toolityy-vid');
    expect(confirm).not.toHaveBeenCalled();
    expect(lane('audio')[0].textContent).not.toContain('⚠️');
    expect($<HTMLButtonElement>('#veUndoBtn').disabled).toBe(true);
  });

  it('asks before replacing unsaved work, and never reuses a clip id', async () => {
    h.files['C:\\p.toolityy-vid'] = JSON.stringify({ format: 'toolityy-vid', width: 1080, height: 1920, clips: [{ id: 'vc_3', track: 'text', mediaType: 'text', text: 'x' }, { id: 'vc_3', track: 'text', mediaType: 'text', text: 'y' }] });
    await ed.addMediaPath('C:\\v\\a.mp4');
    vi.mocked(confirm as unknown as () => Promise<boolean>).mockResolvedValueOnce(false);
    await ed.openProjectPath('C:\\p.toolityy-vid');
    expect(lane('video1')).toHaveLength(1);
    await ed.openProjectPath('C:\\p.toolityy-vid');
    expect($<HTMLSelectElement>('#veResSel').value).toBe('1080x1920');
    await ed.addMediaPath('C:\\v\\a.mp4');
    h.savePath = 'C:\\q.toolityy-vid';
    $('#veSaveProjBtn').dispatchEvent(new MouseEvent('click', { shiftKey: true })); await wait(60);
    const ids = projectAt('C:\\q.toolityy-vid').clips.map((c: any) => c.id);
    expect(new Set(ids).size).toBe(3);
  });

  it('reports missing media, refuses unreadable files and relinks', async () => {
    h.files['C:\\p.toolityy-vid'] = JSON.stringify({ format: 'toolityy-vid', clips: [{ id: 'vc_1', name: 'a.mp4', sourcePath: 'C:\\v\\a.mp4' }] });
    h.missing = new Set(['C:\\v\\a.mp4', 'C:\\a.mp4']);
    await ed.openProjectPath('C:\\p.toolityy-vid');
    expect(toasts.at(-1)).toContain('introuvable');
    expect(lane('video1')[0].textContent).toContain('⚠️');
    h.pick = ['D:\\b.mp4'];
    $('#veRelinkBtn').click(); await wait(30);
    expect(lane('video1')[0].textContent).not.toContain('⚠️');
    h.missing.add('C:\\x.mp4');
    await ed.addMediaPath('C:\\x.mp4');
    expect(lane('video1')).toHaveLength(1);
    await ed.openProjectPath('C:\\none');
    expect(toasts.at(-1)).toContain('impossible à ouvrir');
  });

  it('makes one undo step per inspector edit and keeps redo after a simple selection', async () => {
    await ed.addMediaPath('C:\\v\\a.mp4');
    for (const v of ['90', '80', '70']) set('#veClipVol', v);
    $('#veUndoBtn').click(); await wait(10);
    expect($<HTMLInputElement>('#veClipVol').value).toBe('100');
    select(lane('video1')[0]);
    expect($<HTMLButtonElement>('#veRedoBtn').disabled).toBe(false);
    $('#veRedoBtn').click(); await wait(10);
    expect($<HTMLInputElement>('#veClipVol').value).toBe('70');
  });

  it('gives the first length back when the speed slider returns to 1x', async () => {
    await ed.addMediaPath('C:\\v\\a.mp4'); await ed.addMediaPath('C:\\v\\b.mp4');
    select(lane('video1')[0]);
    set('#veClipSpd', '2'); expect($<HTMLInputElement>('#veClipDur').value).toBe('1.5');
    set('#veClipSpd', '0.5'); expect($<HTMLInputElement>('#veClipDur').value).toBe('3');
    set('#veClipSpd', '1'); expect($<HTMLInputElement>('#veClipDur').value).toBe('3');
    set('#veClipDur', '50', 'change'); expect($<HTMLInputElement>('#veClipDur').value).toBe('3');
  });

  it('cuts silences using the trimmed part of the clip only', async () => {
    await ed.addMediaPath('C:\\v\\a.mp4');
    h.speech = [{ start_sec: 0, end_sec: 0.5 }, { start_sec: 1, end_sec: 1.5 }, { start_sec: 2, end_sec: 9 }];
    $('#veCutSilencesBtn').click(); await wait(20);
    expect(lane('video1').map((e) => [parseFloat(e.style.left) / 52, parseFloat(e.style.width) / 52])).toEqual([[0, 0.5], [0.5, 0.5], [1, 1]]);
  });

  it('does not lose the previous automatic save when a new edit starts', async () => {
    const old = '{"format":"toolityy-vid","clips":[]}';
    root.remove(); h.store.autosave_video_v1 = old;
    root = document.createElement('div'); document.body.appendChild(root);
    ed = mountVideoEditor(root, { showToast: () => {}, downloadBlob: async () => {} });
    await wait(5);
    expect($('#veRecoverBtn').style.display).toBe('inline-flex');
    await ed.addMediaPath('C:\\v\\a.mp4');
    window.dispatchEvent(new Event('pagehide')); await wait(40);
    expect(h.store.autosave_video_prev_v1).toBe(old);
    expect(String(h.store.autosave_video_v1)).toContain('a.mp4');
  });

  describe('export', () => {
    let size = 10;
    beforeEach(() => {
      vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(4);
      let t = 0;
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb((t += 500) as number), 0));
      vi.stubGlobal('cancelAnimationFrame', (id: any) => clearTimeout(id));
      const track = { stop() {} };
      (HTMLCanvasElement.prototype as any).captureStream = () => ({ addTrack() {}, getTracks: () => [track] });
      vi.stubGlobal('MediaRecorder', class {
        static isTypeSupported() { return true; }
        state = 'inactive'; ondataavailable: any; onstop: any;
        start() { this.state = 'recording'; }
        stop() { this.state = 'inactive'; setTimeout(() => { this.ondataavailable({ data: new Blob([new Uint8Array(size)]) }); this.onstop(); }, 0); }
      });
      h.savePath = 'C:\\o\\film.mp4';
    });
    const exportAll = async () => { $('#veExportBtn').click(); await wait(20); for (let i = 0; i < 100 && $('#veExportShield').style.display !== 'none'; i++) await wait(30); await wait(10); };
    const silentClip = async () => { await ed.addMediaPath('C:\\v\\a.mp4'); set('#veClipVol', '0'); };

    it('sends a large render in parts read as one file, and cleans them up', async () => {
      size = 9 * 1024 * 1024;
      await silentClip(); await exportAll();
      expect(h.temp).toEqual([8 * 1024 * 1024, 1024 * 1024]);
      expect(h.ffmpeg[0]).toMatchObject({ inputPath: 'concat:C:\\t\\r1.webm|C:\\t\\r2.webm', format: 'mp4', durationSec: 3, cleanupInput: false });
      expect(h.shred).toEqual(['C:\\t\\r1.webm', 'C:\\t\\r2.webm']);
      expect(toasts.at(-1)).toContain('Export réussi');
      size = 10;
    });

    it('offers the render instead of losing it when FFmpeg fails', async () => {
      h.ffResult = { ok: false, message: 'boum' };
      await silentClip(); await exportAll();
      expect(toasts.some((t) => t.includes('réussi'))).toBe(false);
      expect(toasts.at(-1)).toContain('boum');
      expect(downloads).toEqual(['Mon montage.webm']);
    });

    it('refuses to write over a source, and to drop the sound silently', async () => {
      await ed.addMediaPath('C:\\v\\a.mp4');
      h.savePath = 'c:/v/A.MP4'; await exportAll();
      expect(toasts.at(-1)).toContain('utilisé dans le montage');
      h.savePath = 'C:\\o\\film.mp4'; await exportAll(); // jsdom has no AudioContext
      expect(toasts.at(-1)).toContain('le son ne peut pas être enregistré');
      expect(h.ffmpeg).toHaveLength(0);
      expect($('#veExportBanner').style.display).toBe('none');
    });

    it('does not export with missing clips when the user declines', async () => {
      h.files['C:\\p.toolityy-vid'] = JSON.stringify({ format: 'toolityy-vid', clips: [{ id: 'vc_1', name: 'a.mp4', volume: 0, sourcePath: 'C:\\v\\a.mp4' }] });
      const ready = vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(0);
      h.missing = new Set(['C:\\v\\a.mp4', 'C:\\a.mp4']);
      await ed.openProjectPath('C:\\p.toolityy-vid');
      ready.mockReturnValue(4);
      vi.mocked(confirm as unknown as () => Promise<boolean>).mockResolvedValueOnce(false);
      await exportAll();
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(h.ffmpeg).toHaveLength(0);
      await exportAll();
      expect(h.ffmpeg).toHaveLength(1);
    });

    it('stops without a file when cancelled', async () => {
      await silentClip();
      $('#veExportBtn').click(); await wait(0);
      $('#veCancelExpBtn').click(); await wait(400);
      expect(toasts.at(-1)).toBe('Exportation annulée.');
      expect(h.ffmpeg).toHaveLength(0);
    });
  });
});
