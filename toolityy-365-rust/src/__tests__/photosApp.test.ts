// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * jsdom has no canvas: this is a small software one (nearest neighbour, straight alpha) so that the
 * real photo workshop runs on real pixels. Files on the fake disk are "FIMG" + width + height + RGBA.
 */
const disk = new Map<string, Uint8Array>();
const store = new Map<string, unknown>();
const calls = { trash: [] as string[], batch: [] as any[], erased: [] as string[] };
let noBin = false;
let failWrite = '';
let failStoreGet = false;
let storeDelay = 0;
let savePath: string | null = null;
let pickedFolder = '';

const b64 = (b: Uint8Array) => btoa(Array.from(b, (c) => String.fromCharCode(c)).join(''));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const nameOf = (p: string) => p.split('\\').pop()!;
const dirOf = (p: string) => p.slice(0, p.lastIndexOf('\\'));

vi.mock('../api/tauriBridge', () => {
  const impl: Record<string, (...a: any[]) => any> = {
    storeGet: async (k: string, fallback: unknown) => {
      if (storeDelay) await new Promise((r) => setTimeout(r, storeDelay));
      if (failStoreGet) throw new Error('illisible');
      return store.has(k) ? store.get(k) : fallback;
    },
    storeSet: async (k: string, v: unknown) => { store.set(k, JSON.parse(JSON.stringify(v))); return true; },
    getSystemInfo: async () => ({ appDataDir: 'C:\\App' }),
    pickFolder: async () => pickedFolder,
    photoExplorerRoots: async () => [{ id: 'pictures', label: 'Images', kind: 'user', path: 'C:\\P', totalBytes: 0, availBytes: 0 }],
    photoListDir: async (dir: string) => {
      const files = [...disk.keys()].filter((p) => dirOf(p) === dir);
      if (!files.length) throw new Error('Dossier introuvable');
      return {
        dir, parentDir: null, breadcrumbs: [], folders: [], rawCount: 0, truncated: false,
        photos: files.map((p) => ({
          path: p, name: nameOf(p), ext: p.split('.').pop()!, size: disk.get(p)!.length, modifiedTs: 1, modifiedLabel: '', width: 0, height: 0,
          isRaw: false, isProject: false, exif: { camera: '', dateTaken: '', iso: '', fNumber: '', shutter: '', focalLength: '', orientation: 1 },
        })),
      };
    },
    photoGetThumbnails: async () => ({}),
    photoBatchConvert: async (jobs: any[]) => {
      calls.batch.push(...jobs);
      jobs.forEach((j) => disk.set(j.destPath, disk.get(j.srcPath)!));
      return { succeeded: jobs.length, failed: 0, bytesBefore: 1, bytesAfter: 1, results: jobs.map((j) => ({ srcPath: j.srcPath, ok: true })) };
    },
    hashDiskFile: async (p: string) => { if (!disk.has(p)) throw new Error('absent'); return 'x'; },
    readFileDirect: async (p: string) => {
      const b = disk.get(p);
      if (!b) throw new Error('Fichier introuvable');
      return { path: p, name: nameOf(p), size: b.length, base64: b64(b) };
    },
    listSiblingImages: async (p: string) => {
      const files = [...disk.keys()].filter((f) => dirOf(f) === dirOf(p)).map((path) => ({ path, name: nameOf(path) }));
      return { dir: dirOf(p), files, index: files.findIndex((f) => f.path === p) };
    },
    writeBase64File: async (p: string, data: string) => {
      if (failWrite) throw new Error(failWrite);
      disk.set(p, unb64(data));
      return 1;
    },
    saveFilePath: async () => savePath,
    trashItem: async (p: string) => { if (noBin) throw 'SANS_CORBEILLE : ce disque n’a pas de Corbeille'; calls.trash.push(p); disk.delete(p); return true; },
    erasePermanently: async (p: string) => { calls.erased.push(p); disk.delete(p); return { deleted: 1, errors: [] }; },
  };
  return { isTauriRuntime: () => true, rustApi: new Proxy({}, { get: (_, k: string) => impl[k] ?? (async () => undefined) }) };
});

type Mat = [number, number, number, number, number, number];
interface Surface { w: number; h: number; px: Uint8ClampedArray }
const surfaces = new WeakMap<object, Surface>();
const surfaceOf = (c: object): Surface => {
  let s = surfaces.get(c);
  if (!s) { s = { w: 300, h: 150, px: new Uint8ClampedArray(300 * 150 * 4) }; surfaces.set(c, s); }
  return s;
};
const resize = (c: object, w: number, h: number) => surfaces.set(c, { w, h, px: new Uint8ClampedArray(w * h * 4) });

class FakeImageData {
  data: Uint8ClampedArray; width: number; height: number;
  constructor(a: Uint8ClampedArray | number, b: number, c?: number) {
    if (typeof a === 'number') { this.width = a; this.height = b; this.data = new Uint8ClampedArray(a * b * 4); }
    else { this.data = a; this.width = b; this.height = c ?? a.length / 4 / b; if (a.length !== this.width * this.height * 4) throw new Error('ImageData size'); }
  }
}

class FakeCtx {
  globalAlpha = 1; globalCompositeOperation = 'source-over'; fillStyle: any = '#000000'; strokeStyle: any = '#000000'; lineWidth = 1; filter = 'none';
  private m: Mat = [1, 0, 0, 1, 0, 0]; private stack: any[] = []; private path: [number, number][] = [];
  constructor(public canvas: HTMLCanvasElement) {}
  save() { this.stack.push([this.globalAlpha, this.globalCompositeOperation, this.fillStyle, this.strokeStyle, this.lineWidth, this.filter, [...this.m]]); }
  restore() { const s = this.stack.pop(); if (s) [this.globalAlpha, this.globalCompositeOperation, this.fillStyle, this.strokeStyle, this.lineWidth, this.filter, this.m] = s; }
  transform(a: number, b: number, c: number, d: number, e: number, f: number) {
    const [A, B, C, D, E, F] = this.m;
    this.m = [A * a + C * b, B * a + D * b, A * c + C * d, B * c + D * d, A * e + C * f + E, B * e + D * f + F];
  }
  translate(x: number, y: number) { this.transform(1, 0, 0, 1, x, y); }
  scale(x: number, y: number) { this.transform(x, 0, 0, y, 0, 0); }
  rotate(r: number) { this.transform(Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0); }
  beginPath() { this.path = []; }
  moveTo(x: number, y: number) { this.path.push([x, y]); }
  lineTo(x: number, y: number) { this.path.push([x, y]); }
  closePath() {} arc() {} ellipse() {} clip() {} fill() {} fillText() {} strokeText() {} strokeRect() {} setLineDash() {} roundRect() {} rect() {}
  bezierCurveTo() {} quadraticCurveTo() {}
  measureText() { return { width: 10 }; }
  createLinearGradient() { return { addColorStop() {} }; }
  createRadialGradient() { return { addColorStop() {} }; }
  createImageData(w: number, h: number) { return new FakeImageData(w, h); }
  private plot(i: number, r: number, g: number, b: number, a: number) {
    const { px } = surfaceOf(this.canvas), sa = (a / 255) * this.globalAlpha, da = px[i + 3] / 255, op = this.globalCompositeOperation;
    if (op === 'destination-out') { px[i + 3] = Math.round(da * (1 - sa) * 255); return; }
    if (op === 'destination-in') { px[i + 3] = Math.round(da * sa * 255); return; }
    const oa = op === 'source-atop' ? da : sa + da * (1 - sa), ws = op === 'source-atop' ? sa * da : sa, wd = da * (1 - sa);
    const src = [r, g, b];
    for (let c = 0; c < 3; c++) px[i + c] = oa ? Math.round((src[c] * ws + px[i + c] * wd) / oa) : 0;
    px[i + 3] = Math.round(oa * 255);
  }
  private color(style: any): number[] { return typeof style === 'string' && style[0] === '#' ? [1, 3, 5].map((k) => parseInt(style.slice(k, k + 2), 16)) : [0, 0, 0]; }
  stroke() {
    const { w, h } = surfaceOf(this.canvas), [r, g, b] = this.color(this.strokeStyle);
    if (this.path.length < 2) return;
    const [[ax, ay], [bx, by]] = this.path, vx = bx - ax, vy = by - ay, len = vx * vx + vy * vy;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const t = len ? Math.max(0, Math.min(1, ((x + 0.5 - ax) * vx + (y + 0.5 - ay) * vy) / len)) : 0;
      if (Math.hypot(x + 0.5 - ax - vx * t, y + 0.5 - ay - vy * t) <= this.lineWidth / 2) this.plot((y * w + x) * 4, r, g, b, 255);
    }
  }
  fillRect(x: number, y: number, w: number, h: number) {
    const s = surfaceOf(this.canvas), [r, g, b] = this.color(this.fillStyle);
    for (let j = Math.max(0, y); j < Math.min(s.h, y + h); j++) for (let i = Math.max(0, x); i < Math.min(s.w, x + w); i++) this.plot((j * s.w + i) * 4, r, g, b, 255);
  }
  clearRect(x: number, y: number, w: number, h: number) {
    const s = surfaceOf(this.canvas);
    for (let j = Math.max(0, y); j < Math.min(s.h, y + h); j++) for (let i = Math.max(0, x); i < Math.min(s.w, x + w); i++) s.px.fill(0, (j * s.w + i) * 4, (j * s.w + i) * 4 + 4);
  }
  drawImage(src: any, ...a: number[]) {
    const S = surfaceOf(src), D = surfaceOf(this.canvas);
    const [sx, sy, sw, sh, dx, dy, dw, dh] = a.length === 2 ? [0, 0, S.w, S.h, a[0], a[1], S.w, S.h] : a.length === 4 ? [0, 0, S.w, S.h, ...a] : a;
    const from = src === this.canvas ? new Uint8ClampedArray(S.px) : S.px, [A, B, C, Dd, E, F] = this.m, det = A * Dd - B * C;
    const keep = this.globalCompositeOperation === 'destination-in';
    for (let y = 0; y < D.h; y++) for (let x = 0; x < D.w; x++) {
      const X = x + 0.5 - E, Y = y + 0.5 - F, ux = (Dd * X - C * Y) / det, uy = (A * Y - B * X) / det;
      const fx = Math.floor(sx + ((ux - dx) / dw) * sw + 1e-9), fy = Math.floor(sy + ((uy - dy) / dh) * sh + 1e-9), i = (y * D.w + x) * 4;
      const inside = ux >= dx && uy >= dy && ux < dx + dw && uy < dy + dh && fx >= 0 && fy >= 0 && fx < S.w && fy < S.h;
      if (inside) { const k = (fy * S.w + fx) * 4; this.plot(i, from[k], from[k + 1], from[k + 2], from[k + 3]); }
      else if (keep) this.plot(i, 0, 0, 0, 0);
    }
  }
  getImageData(x: number, y: number, w: number, h: number) {
    const s = surfaceOf(this.canvas), out = new FakeImageData(w, h);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const X = x + i, Y = y + j;
      if (X >= 0 && Y >= 0 && X < s.w && Y < s.h) out.data.set(s.px.subarray((Y * s.w + X) * 4, (Y * s.w + X) * 4 + 4), (j * w + i) * 4);
    }
    return out;
  }
  putImageData(img: FakeImageData, x: number, y: number) {
    const s = surfaceOf(this.canvas);
    for (let j = 0; j < img.height; j++) for (let i = 0; i < img.width; i++) {
      const X = x + i, Y = y + j;
      if (X >= 0 && Y >= 0 && X < s.w && Y < s.h) s.px.set(img.data.subarray((j * img.width + i) * 4, (j * img.width + i) * 4 + 4), (Y * s.w + X) * 4);
    }
  }
}

function encode(w: number, h: number, px: ArrayLike<number>): Uint8Array {
  const out = new Uint8Array(8 + w * h * 4);
  out.set([70, 73, 77, 71, w >> 8, w & 255, h >> 8, h & 255]);
  out.set(px, 8);
  return out;
}
const decode = (b: Uint8Array) => ({ w: (b[4] << 8) | b[5], h: (b[6] << 8) | b[7], px: new Uint8ClampedArray(b.slice(8)) });
const picture = (w: number, h: number, f: (x: number, y: number) => number[]) => {
  const px: number[] = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px.push(...f(x, y));
  return encode(w, h, px);
};

const blobUrls = new Map<string, Blob>();
const blobBytes = (b: Blob) => new Promise<Uint8Array>((res) => { const r = new FileReader(); r.onload = () => res(new Uint8Array(r.result as ArrayBuffer)); r.readAsArrayBuffer(b); });
class FakeImage {
  onload: (() => void) | null = null; onerror: (() => void) | null = null; naturalWidth = 0; naturalHeight = 0;
  get width() { return this.naturalWidth; }
  get height() { return this.naturalHeight; }
  set src(url: string) {
    void (async () => {
      const bytes = url.startsWith('blob:') ? await blobBytes(blobUrls.get(url)!) : unb64(url.split(',')[1] || '');
      if (bytes[0] !== 70 || bytes[1] !== 73) return this.onerror?.();
      const d = decode(bytes);
      this.naturalWidth = d.w; this.naturalHeight = d.h;
      surfaces.set(this, d);
      this.onload?.();
    })();
  }
}

function installCanvas() {
  const proto = HTMLCanvasElement.prototype as any;
  Object.defineProperty(proto, 'width', { configurable: true, get() { return surfaceOf(this).w; }, set(v) { resize(this, Number(v), surfaceOf(this).h); } });
  Object.defineProperty(proto, 'height', { configurable: true, get() { return surfaceOf(this).h; }, set(v) { resize(this, surfaceOf(this).w, Number(v)); } });
  const ctxs = new WeakMap<object, FakeCtx>();
  proto.getContext = function () { if (!ctxs.has(this)) ctxs.set(this, new FakeCtx(this)); return ctxs.get(this); };
  proto.toBlob = function (cb: (b: Blob) => void, type = 'image/png') { const s = surfaceOf(this), blob = new Blob([encode(s.w, s.h, s.px) as BlobPart], { type }); setTimeout(() => cb(blob)); };
  proto.toDataURL = function (type = 'image/png') { const s = surfaceOf(this); return `data:${type};base64,${b64(encode(s.w, s.h, s.px))}`; };
  vi.stubGlobal('ImageData', FakeImageData);
  vi.stubGlobal('Image', FakeImage);
  if (!Blob.prototype.arrayBuffer) (Blob.prototype as any).arrayBuffer = function () { return blobBytes(this).then((b) => b.buffer); };
  (URL as any).createObjectURL = (b: Blob) => { const u = `blob:${blobUrls.size}`; blobUrls.set(u, b); return u; };
  (URL as any).revokeObjectURL = () => {};
  if (!(globalThis as any).CSS?.escape) vi.stubGlobal('CSS', { escape: (s: string) => s.replace(/["\\]/g, '\\$&') });
}

const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const GREY = [100, 100, 100, 255], A = 'C:\\P\\a.png', B = 'C:\\P\\b.png', CATALOG = 'photo_lightroom_catalog_v1';
let root: HTMLElement, ctrl: any, toasts: string[];
/** Like the desktop app, where confirm() answers later. */
let answer = true;
const $ = <T extends HTMLElement>(s: string) => root.querySelector(s) as T;
const click = (s: string) => $(s).click();
const setInput = (s: string, v: string | number, end = true) => {
  const el = $<HTMLInputElement>(s); el.value = String(v);
  el.dispatchEvent(new Event('input')); if (end) el.dispatchEvent(new Event('change'));
};
const check = (s: string, on: boolean) => { const el = $<HTMLInputElement>(s); el.checked = on; el.dispatchEvent(new Event('change')); };
/** What is on screen at (x, y). */
const pixel = (x: number, y: number) => { const s = surfaceOf($('#pvCanvas')); return Array.from(s.px.slice((y * s.w + x) * 4, (y * s.w + x) * 4 + 4)); };
const screenPixels = () => Array.from(surfaceOf($('#pvCanvas')).px);
const mouse = (type: string, x: number, y: number, init: MouseEventInit = {}) =>
  (type === 'mousedown' ? $('#pvCanvas') : window).dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true, ...init }));
const drag = (...pts: [number, number][]) => { mouse('mousedown', ...pts[0]); pts.slice(1).forEach((p) => mouse('mousemove', ...p)); mouse('mouseup', ...pts[pts.length - 1]); };
const tool = (t: string) => click(`.ps-tbtn[data-tool="${t}"]`);
const near = (got: number[], want: number[], tol = 1) => got.forEach((v, i) => expect(Math.abs(v - want[i]), `${got} / ${want}`).toBeLessThanOrEqual(tol));

async function mount() {
  // The window listeners of the previous view stay alive: switch it off as when another app is shown.
  root?.classList.remove('active');
  document.body.innerHTML = '<div id="view-photos" class="active"></div>';
  root = document.getElementById('view-photos')!;
  toasts = [];
  const { mountPhotoViewer } = await import('../apps/photos');
  ctrl = mountPhotoViewer(root, { showToast: (m: string) => { toasts.push(m); }, downloadBlob: async () => {}, openInToolbox: () => {} } as any);
  const cv = $<HTMLCanvasElement>('#pvCanvas');
  cv.getBoundingClientRect = () => ({ left: 0, top: 0, width: cv.width, height: cv.height, right: cv.width, bottom: cv.height, x: 0, y: 0, toJSON() {} }) as DOMRect;
  await settle();
}
const openDto = async (p: string) => ({ path: p, name: nameOf(p), size: disk.get(p)!.length, base64: b64(disk.get(p)!) });
async function openInStudio(p: string) {
  await ctrl.openFile(await openDto(p));
  click('.lr-mode-tab[data-vmode="studio"]');
  setInput('#psHardness', 100);
  setInput('#psSize', 4);
  setInput('#psOpacity', 100);
}

beforeEach(async () => {
  disk.clear(); store.clear(); calls.trash = []; calls.batch = []; calls.erased = []; noBin = false; failWrite = ''; failStoreGet = false; storeDelay = 0; savePath = null; answer = true;
  installCanvas();
  const later = vi.fn(async () => answer);
  vi.stubGlobal('confirm', later); window.confirm = later as any;
  disk.set(A, picture(20, 10, () => GREY));
  disk.set(B, picture(8, 8, (x) => [x * 10, 0, 0, 255]));
  await mount();
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('photo studio', () => {
  it('paints with the chosen opacity even where the stroke overlaps, then undoes and redoes', async () => {
    await openInStudio(A);
    setInput('#psColor', '#ff0000'); setInput('#psOpacity', 50);
    tool('brush');
    drag([5, 5], [8, 5], [5, 5], [8, 5]);
    near(pixel(6, 5), [178, 50, 50, 255]);
    expect(pixel(15, 5)).toEqual(GREY);
    expect(ctrl.hasUnsavedChanges()).toBe(true);
    drag([15, 5], [15, 5]);
    click('#pvUndoBtn'); click('#pvUndoBtn'); await settle();
    expect(pixel(6, 5)).toEqual(GREY); expect(pixel(15, 5)).toEqual(GREY);
    click('#pvRedoBtn'); await settle();
    near(pixel(6, 5), [178, 50, 50, 255]);
    expect(pixel(15, 5)).toEqual(GREY);
  });

  it('restores every step after old ones were compressed', async () => {
    await openInStudio(A);
    setInput('#psColor', '#ff0000'); tool('brush');
    for (let i = 0; i < 6; i++) { drag([2 + i * 3, 5], [2 + i * 3, 5]); await settle(15); }
    for (let i = 5; i >= 0; i--) {
      click('#pvUndoBtn'); await settle(15);
      expect(pixel(2 + i * 3, 5)).toEqual(GREY);
      if (i) expect(pixel(2 + (i - 1) * 3, 5)).toEqual([255, 0, 0, 255]);
    }
  });

  it('keeps unsaved work when the asynchronous question is answered no', async () => {
    await openInStudio(A);
    setInput('#psColor', '#ff0000'); tool('brush'); drag([5, 5], [6, 5]);
    answer = false;
    await ctrl.openFile(await openDto(B));
    click('#pvNewDocBtn'); await settle();
    click('#lrDevToStudioBtn'); await settle();
    expect($<HTMLCanvasElement>('#pvCanvas').width).toBe(20);
    expect(pixel(5, 5)).toEqual([255, 0, 0, 255]);
    click('#pvTrashBtn'); await settle();
    expect(calls.trash).toEqual([]);
    answer = true;
    await ctrl.openFile(await openDto(B));
    expect($<HTMLCanvasElement>('#pvCanvas').width).toBe(8);
    expect(ctrl.hasUnsavedChanges()).toBe(false);
  });

  it('keeps a filter inside the selection on a layer that was moved', async () => {
    await openInStudio(A);
    tool('move'); drag([0, 0], [4, 2]);
    tool('selRect'); drag([10, 4], [15, 9]);
    click('[data-gflt="invert"]');
    click('#psSelClearBtn');
    expect(pixel(11, 5)).toEqual([155, 155, 155, 255]);
    expect(pixel(8, 3)).toEqual(GREY); expect(pixel(16, 5)).toEqual(GREY);
    expect(pixel(1, 1)[3]).toBe(0);
  });

  it('paints on a moved layer outside its original pixels', async () => {
    await openInStudio(A);
    tool('move'); drag([0, 0], [10, 0]);
    setInput('#psColor', '#00ff00'); tool('brush'); drag([3, 5], [4, 5]);
    expect(pixel(3, 5)).toEqual([0, 255, 0, 255]);
    expect(pixel(12, 5)).toEqual(GREY);
  });

  it('merges down exactly what is on screen', async () => {
    await openInStudio(A);
    tool('move'); drag([0, 0], [3, 1]);
    setInput('#psLayerOp', 40);
    click('#psAddLayerBtn');
    setInput('#psColor', '#0000ff'); tool('brush'); drag([8, 5], [10, 5]);
    setInput('#psLayerOp', 50);
    await settle();
    const before = screenPixels();
    click('#psMergeDownBtn');
    expect(root.querySelectorAll('.ps-layer-row').length).toBe(1);
    // Colours may move by a rounding step where the result is translucent.
    screenPixels().forEach((v, i) => expect(Math.abs(v - before[i])).toBeLessThanOrEqual(2));
    click('#pvUndoBtn'); await settle();
    expect(root.querySelectorAll('.ps-layer-row').length).toBe(2);
    expect(screenPixels()).toEqual(before);
  });

  it('rotates and flips the mask along with the picture', async () => {
    await openInStudio(A);
    click('#psAddMaskBtn');
    tool('brush'); drag([3, 2], [3, 2]);
    expect(pixel(3, 2)[3]).toBe(0);
    click('#pvRotR');
    expect($<HTMLCanvasElement>('#pvCanvas').width).toBe(10);
    expect(pixel(7, 3)[3]).toBe(0); expect(pixel(3, 2)[3]).toBe(255);
    click('#pvRotL');
    expect(pixel(3, 2)[3]).toBe(0); expect(pixel(7, 3)[3]).toBe(255);
    click('#pvFlipH');
    expect(pixel(16, 2)[3]).toBe(0); expect(pixel(3, 2)[3]).toBe(255);
  });

  it('crops at the right place, mask included, and undoes the size', async () => {
    const big = 'C:\\P\\big.png';
    disk.set(big, picture(40, 30, (x, y) => [x, y, 0, 255]));
    await openInStudio(big);
    click('#psAddMaskBtn'); tool('brush'); drag([20, 15], [20, 15]);
    tool('crop'); drag([12, 7], [32, 25]);
    click('#pvApplyCropBtn');
    const cv = $<HTMLCanvasElement>('#pvCanvas');
    expect([cv.width, cv.height]).toEqual([20, 18]);
    expect(pixel(0, 0)).toEqual([12, 7, 0, 255]);
    expect(pixel(8, 8)[3]).toBe(0);
    click('#pvUndoBtn'); await settle();
    expect([cv.width, cv.height]).toEqual([40, 30]);
    expect(pixel(1, 2)).toEqual([1, 2, 0, 255]);
  });

  it('undoes a slider drag in one step, also right after a live adjustment', async () => {
    await openInStudio(A);
    setInput('#glBlk', 50, false); await settle();
    const dark = pixel(5, 5);
    expect(dark[0]).toBeLessThan(100);
    setInput('#psLayerOp', 80, false); setInput('#psLayerOp', 60, false); setInput('#psLayerOp', 50);
    await settle();
    click('#pvUndoBtn'); await settle();
    expect($<HTMLInputElement>('#psLayerOp').value).toBe('100');
    expect(pixel(5, 5)).toEqual(dark);
    click('#pvUndoBtn'); await settle();
    expect(pixel(5, 5)).toEqual(GREY);
  });

  it('clones the original pixels, not the ones it has just painted', async () => {
    const ramp = 'C:\\P\\ramp.png';
    disk.set(ramp, picture(60, 20, (x) => [x * 4, 0, 0, 255]));
    await openInStudio(ramp);
    setInput('#psSize', 12); tool('clone');
    mouse('mousedown', 10, 10, { altKey: true }); mouse('mouseup', 10, 10);
    drag([20, 10], [30, 10], [45, 10]);
    expect(pixel(25, 10)).toEqual([60, 0, 0, 255]);
    expect(pixel(40, 10)).toEqual([120, 0, 0, 255]);
  });
});

describe('projects and files', () => {
  it('saves a project, reopens it identically, and never trashes the previous photo afterwards', async () => {
    await openInStudio(A);
    click('#psAddLayerBtn'); setInput('#psColor', '#00ff00'); tool('brush'); drag([5, 5], [9, 5]);
    await settle();
    const before = screenPixels();
    savePath = 'C:\\Q\\montage.toolityy-img';
    click('#pvSaveProjBtn'); await settle();
    expect(ctrl.hasUnsavedChanges()).toBe(false);
    await ctrl.openFile(await openDto(B));
    await ctrl.openFile(await openDto(savePath));
    expect(screenPixels()).toEqual(before);
    click('#pvTrashBtn'); await settle();
    expect(calls.trash).toEqual([savePath]);
    expect(disk.has(B)).toBe(true);
  });

  it('gives new layers a free id after reopening a project', async () => {
    await openInStudio(A);
    for (let i = 0; i < 3; i++) click('#psAddLayerBtn');
    root.querySelector<HTMLButtonElement>('[data-ldel="l_2"]')!.click();
    savePath = 'C:\\Q\\ids.toolityy-img';
    click('#pvSaveProjBtn'); await settle();
    await ctrl.openFile(await openDto(savePath));
    click('#psAddLayerBtn');
    const ids = [...root.querySelectorAll<HTMLElement>('[data-lvis]')].map((b) => b.dataset.lvis);
    expect(ids.length).toBe(4);
    expect(new Set(ids).size).toBe(4);
  });

  const drafts = () => (store.get('photo_drafts_v1') as any[] | undefined) || [];
  const paintRed = () => { setInput('#psColor', '#ff0000'); tool('brush'); drag([5, 5], [6, 5]); };

  it('keeps one automatic copy per document and gives back the chosen one', async () => {
    // The views of the tests above still have their copies to write.
    await settle(3800); store.clear();
    await openInStudio(A); paintRed(); await settle(3800);
    await openInStudio(B); paintRed(); await settle(3800);
    expect(drafts().map((d) => d.name).sort()).toEqual(['a.png', 'b.png']);
    paintRed(); await settle(3800);
    expect(drafts()).toHaveLength(2);
    await mount();
    expect($('#lrTopRecoverBtn').style.display).toBe('inline-flex');
    click('#lrTopRecoverBtn'); await settle();
    const row = [...document.querySelectorAll('[data-draft]')].find((r) => r.textContent!.includes('a.png'))!;
    row.querySelector<HTMLButtonElement>('[data-take]')!.click(); await settle();
    expect($('#pvTitleLabel').textContent).toBe('a.png');
    expect(pixel(5, 5)).toEqual([255, 0, 0, 255]);
    expect(ctrl.hasUnsavedChanges()).toBe(true);
    // Saving the project removes its copy only.
    savePath = 'C:\\Q\\a.toolityy-img';
    click('#pvSaveProjBtn'); await settle();
    expect(drafts().map((d) => d.name)).toEqual(['b.png']);
  }, 30000);

  it('keeps the copy left by the previous version', async () => {
    await openInStudio(A);
    savePath = 'C:\\Q\\old.toolityy-img'; click('#pvSaveProjBtn'); await settle();
    store.set('autosave_photo_v1', new TextDecoder().decode(disk.get(savePath)!));
    await mount();
    expect(drafts()).toHaveLength(1);
    expect(store.get('autosave_photo_v1')).toBe('');
  });

  it('saves with Ctrl+S to the known project without asking again', async () => {
    const save = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true }));
    await openInStudio(A); paintRed();
    savePath = 'C:\\Q\\p.toolityy-img'; save(); await settle();
    const first = disk.get(savePath)!.length;
    paintRed(); savePath = null; click('#psAddLayerBtn'); save(); await settle();
    expect(ctrl.hasUnsavedChanges()).toBe(false);
    expect(disk.get('C:\\Q\\p.toolityy-img')!.length).toBeGreaterThan(first);
  });

  it('never replaces the original photo', async () => {
    await openInStudio(A); paintRed();
    const before = disk.get(A); savePath = A;
    click('#pvSaveAsBtn'); await settle();
    expect(disk.get(A)).toBe(before);
    expect(toasts.pop()).toMatch(/jamais remplacée/);
  });

  it('offers the permanent deletion when the disk has no bin, and only after a yes', async () => {
    await openInStudio(A); noBin = true;
    (window.confirm as any).mockImplementation(async (m: string) => !m.includes('DÉFINITIVE'));
    click('#pvTrashBtn'); await settle();
    expect([calls.erased, disk.has(A)]).toEqual([[], true]);
    (window.confirm as any).mockImplementation(async () => true);
    click('#pvTrashBtn'); await settle();
    expect(calls.erased).toEqual([A]);
  });

  it('keeps a text editable through a saved project, until it is painted on', async () => {
    await openInStudio(A);
    click('#psQuickTextBtn');
    document.querySelector<HTMLTextAreaElement>('.ph-dialog [data-value]')!.value = 'Bonjour';
    document.querySelector<HTMLButtonElement>('.ph-dialog [data-ok]')!.click(); await settle();
    savePath = 'C:\\Q\\t.toolityy-img'; click('#pvSaveProjBtn'); await settle();
    await ctrl.openFile(await openDto(savePath));
    click('#psEditTextBtn');
    const area = document.querySelector<HTMLTextAreaElement>('.ph-dialog [data-value]')!;
    expect(area.value).toBe('Bonjour');
    area.value = 'Salut';
    document.querySelector<HTMLButtonElement>('.ph-dialog [data-ok]')!.click(); await settle();
    expect($('#psLayersList').textContent).toContain('Salut');
    click('#pvUndoBtn'); await settle();
    expect($('#psLayersList').textContent).toContain('Bonjour');
    tool('brush'); drag([5, 5], [6, 5]);
    click('#psEditTextBtn');
    expect(document.querySelector('.ph-dialog')).toBeNull();
    click('#pvUndoBtn'); await settle(); click('#psEditTextBtn');
    expect(document.querySelector('.ph-dialog')).not.toBeNull();
  });

  it('corrects the perspective of every layer, and undoes it', async () => {
    const big = 'C:\\P\\big.png';
    disk.set(big, picture(80, 60, (x, y) => [x * 3, y * 4, 0, 255]));
    await openInStudio(big); click('#psAddMaskBtn'); await settle();
    const before = screenPixels();
    click('#pvPerspBtn');
    const v = document.querySelector<HTMLInputElement>('.ph-dialog [data-v]')!;
    v.value = '50'; v.dispatchEvent(new Event('input')); await settle();
    document.querySelector<HTMLButtonElement>('.ph-dialog [data-ok]')!.click(); await settle(200);
    const cv = $<HTMLCanvasElement>('#pvCanvas');
    expect(cv.width).toBe(80); expect(cv.height).toBeGreaterThan(60);
    near(pixel(0, 0), [36, 2, 0, 255], 4); // the top left corner now comes from 15 % further in
    click('#pvUndoBtn'); await settle();
    expect(screenPixels()).toEqual(before);
  });

  it('sends the photo on screen to the tools', async () => {
    await openInStudio(A);
    click('#pvSendExifBtn'); await settle();
    const sent = (window as any).__TOOLITYY_PHOTO__;
    expect([sent.tab, sent.file.name]).toEqual(['exif', 'a.png']);
    expect(Array.from(await blobBytes(sent.file))).toEqual(Array.from(disk.get(A)!));
    click('#pvSendIdBtn'); await settle();
    expect((window as any).__TOOLITYY_PHOTO__.tab).toBe('idphoto');
  });

  it('refuses a damaged project and keeps the open document', async () => {
    await openInStudio(A);
    savePath = 'C:\\Q\\bad.toolityy-img';
    click('#pvSaveProjBtn'); await settle();
    const json = JSON.parse(new TextDecoder().decode(disk.get(savePath)!));
    json.layers[0].dataUrl = 'data:image/png;base64,AAAA';
    disk.set(savePath, Uint8Array.from(new TextEncoder().encode(JSON.stringify(json))));
    const dto = await openDto(savePath);
    await expect(ctrl.openFile(dto)).rejects.toThrow('illisible');
    expect(pixel(5, 5)).toEqual(GREY);
    expect($('#pvTitleLabel').textContent).toBe('a.png');
  });

  it('says so when saving fails, and still counts the work as unsaved', async () => {
    await openInStudio(A);
    setInput('#psColor', '#ff0000'); tool('brush'); drag([5, 5], [6, 5]);
    failWrite = 'disque plein'; savePath = 'C:\\Q\\x.png';
    click('#pvSaveAsBtn'); await settle();
    expect(toasts[toasts.length - 1]).toContain('disque plein');
    toasts.length = 0;
    click('#pvSaveProjBtn'); await settle();
    expect(toasts[toasts.length - 1]).toContain('disque plein');
    expect(ctrl.hasUnsavedChanges()).toBe(true);
  });

  it('exports transparent areas as white in JPEG', async () => {
    await openInStudio(A);
    tool('move'); drag([0, 0], [10, 0]);
    savePath = 'C:\\Q\\x.jpg';
    click('#pvSaveAsBtn'); await settle();
    const out = decode(disk.get(savePath)!);
    expect([out.w, out.h]).toEqual([20, 10]);
    expect(Array.from(out.px.slice(0, 4))).toEqual([255, 255, 255, 255]);
    expect(Array.from(out.px.slice(15 * 4, 15 * 4 + 4))).toEqual(GREY);
  });
});

describe('batch conversion', () => {
  async function runBatch(fmt: string, outDir: string, overwrite = false) {
    click('.lr-mode-tab[data-vmode="batch"]');
    const sel = $<HTMLSelectElement>('#lrBatchFmtSel'); sel.value = fmt; sel.dispatchEvent(new Event('change'));
    const from = $<HTMLSelectElement>('#lrBatchSourceSel'); from.value = 'filtered'; from.dispatchEvent(new Event('change'));
    check('#lrBatchOverwriteChk', overwrite);
    setInput('#lrBatchNameTpl', '{name}');
    pickedFolder = outDir;
    click('#lrBatchPickOutBtn'); await settle(10);
    click('#lrRunBatchBtn'); await settle(300);
  }
  const fresh = async (files: [string, Uint8Array][]) => { disk.clear(); files.forEach(([p, b]) => disk.set(p, b)); store.clear(); await mount(); };

  it('keeps the files already in the destination', async () => {
    const old = new Uint8Array([1, 2, 3]);
    await fresh([[A, picture(20, 10, () => GREY)], ['C:\\Out\\a.webp', old]]);
    await runBatch('webp', 'C:\\Out');
    expect(disk.get('C:\\Out\\a.webp')).toBe(old);
    expect(decode(disk.get('C:\\Out\\a_1.webp')!).w).toBe(20);
  });

  it('never replaces an original of the batch, even with overwrite on', async () => {
    const src = picture(20, 10, () => GREY);
    await fresh([['C:\\P\\a.webp', src]]);
    await runBatch('webp', 'C:\\P', true);
    expect(disk.get('C:\\P\\a.webp')).toBe(src);
    expect(disk.has('C:\\P\\a_1.webp')).toBe(true);
  });

  it('gives two photos with the same name two files, and reports the unreadable one', async () => {
    await fresh([[A, picture(20, 10, () => GREY)], ['C:\\P\\a.gif', picture(4, 4, () => GREY)], ['C:\\P\\<b>.png', new Uint8Array([9, 9, 9])]]);
    await runBatch('webp', 'C:\\Out');
    expect([...disk.keys()].filter((p) => p.startsWith('C:\\Out')).sort()).toEqual(['C:\\Out\\a.webp', 'C:\\Out\\a_1.webp']);
    expect($('#lrBatchSummaryBox').textContent).toContain('<b>.png');
    expect($('#lrBatchSummaryBox').textContent).toContain('2 réussie(s) sur 3');
    expect(toasts.some((t) => t.includes('1 échec'))).toBe(true);
  });

  it('opens a TIFF at full size through the Rust engine', async () => {
    const tif = 'C:\\P\\scan.tif';
    await fresh([[tif, picture(900, 3, () => GREY)]]);
    await ctrl.openFile(await openDto(tif));
    expect($<HTMLCanvasElement>('#pvCanvas').width).toBe(900);
    expect(calls.batch[0]).toMatchObject({ srcPath: tif, format: 'png' });
    expect(calls.batch[0].destPath.startsWith('C:\\App\\photo-thumbs')).toBe(true);
  });
});

describe('catalogue', () => {
  const key = (k: string, init: KeyboardEventInit = {}) => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...init }));
  const saved = () => store.get(CATALOG) as any;

  it('does not write over a catalogue that could not be read', async () => {
    await settle(700); // the view mounted before this test finishes its own save
    failStoreGet = true;
    await mount();
    store.set(CATALOG, 'original');
    await ctrl.openFile(await openDto(A));
    key('4'); await settle(800);
    expect(store.get(CATALOG)).toBe('original');
    expect(toasts.some((t) => t.includes('Catalogue photo illisible'))).toBe(true);
  });

  it('keeps earlier ratings when a photo is opened before the catalogue is loaded', async () => {
    await ctrl.openFile(await openDto(B));
    key('5'); await settle(800);
    expect(saved().records[B].rating).toBe(5);
    storeDelay = 120;
    document.body.innerHTML = '';
    const mounting = mount();
    await settle(20);
    await ctrl.openFile(await openDto(A));
    await mounting;
    key('3'); await settle(800);
    expect(saved().records[A].rating).toBe(3);
    expect(saved().records[B].rating).toBe(5);
  });

  it('undoes and redoes develop settings with the keyboard', async () => {
    await ctrl.openFile(await openDto(A));
    const inp = $<HTMLInputElement>('[data-dev-slider="exposure"]');
    for (const v of ['0.5', '1']) { inp.value = v; inp.dispatchEvent(new Event('input')); }
    inp.dispatchEvent(new Event('change'));
    await settle(800);
    expect(saved().records[A].recipe.exposure).toBe(1);
    key('z', { ctrlKey: true }); await settle(800);
    expect(saved().records[A].recipe.exposure).toBe(0);
    key('y', { ctrlKey: true }); await settle(800);
    expect(saved().records[A].recipe.exposure).toBe(1);
  });

  it('keeps an album when the question is answered no', async () => {
    const before = root.querySelectorAll('[data-del-album]').length;
    if (!before) store.set(CATALOG, { version: 1, records: {}, collections: [{ id: 'col_x', name: 'Été', createdAt: '' }], presets: [], lastFolder: '' });
    if (!before) await mount();
    const count = root.querySelectorAll('[data-del-album]').length;
    expect(count).toBeGreaterThan(0);
    answer = false;
    click('[data-del-album]'); await settle();
    expect(root.querySelectorAll('[data-del-album]').length).toBe(count);
    answer = true;
    click('[data-del-album]'); await settle();
    expect(root.querySelectorAll('[data-del-album]').length).toBe(count - 1);
  });
});
