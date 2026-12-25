// @vitest-environment jsdom
// Real ID photo module; jsdom has no canvas, so drawing is ignored here.
import { beforeAll, beforeEach, expect, it } from 'vitest';
// @ts-expect-error the project has no Node type definitions
import { readFileSync } from 'node:fs';

const W = window as any;
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const JPG = '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBD';
const bytes = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
let root: HTMLElement, toasts: string[], out: Uint8Array[], answer: boolean, encodes: boolean, open: (f: any[]) => void;
const $ = (s: string) => root.querySelector(s) as any;
const settle = () => new Promise((r) => setTimeout(r, 60));
const readBlob = (b: Blob) => new Promise<ArrayBuffer>((r) => { const f = new FileReader(); f.onload = () => r(f.result as ArrayBuffer); f.readAsArrayBuffer(b); });

beforeAll(() => {
  Blob.prototype.arrayBuffer ||= function (this: Blob) { return readBlob(this); };
  const ctx = new Proxy({} as any, { get: () => () => undefined, set: () => true });
  HTMLCanvasElement.prototype.getContext = (() => ctx) as any;
  HTMLCanvasElement.prototype.toBlob = function (cb: any, type: string) { cb(encodes ? new Blob([bytes(type === 'image/png' ? PNG : JPG)], { type }) : null); };
  URL.createObjectURL = () => 'blob:x';
  URL.revokeObjectURL = () => {};
  W.Image = class { naturalWidth = 200; naturalHeight = 260; onload: any; set src(_v: string) { setTimeout(() => this.onload(), 0); } };
  new Function(readFileSync('public/modules/id-photo-studio.js', 'utf8'))();
});

beforeEach(async () => {
  toasts = []; out = []; answer = true; encodes = true;
  root = document.createElement('div');
  W.renderIdPhotoStudio(root, {
    $: (s: string) => root.querySelector(s), showToast: (m: string) => toasts.push(m), incrementProcessed: () => {},
    downloadBlob: async (b: Blob) => { out.push(new Uint8Array(await readBlob(b))); return answer; },
    bindDropzone: (_z: any, _i: any, cb: any) => { open = cb; }
  });
  open([{ name: 'moi.jpg', type: 'image/jpeg' }]);
  await settle();
  toasts.length = 0;
});

it('writes the 300 DPI resolution in the PNG and the JPEG', async () => {
  $('#idpDlSinglePng').click();
  $('#idpDlSheetJpg').click();
  await settle();
  const png = out[0], dv = new DataView(png.buffer);
  expect(new TextDecoder('latin1').decode(png.slice(37, 41))).toBe('pHYs');
  expect([dv.getUint32(41), dv.getUint32(45), png[49]]).toEqual([11811, 11811, 1]);
  expect(dv.getUint32(50)).toBe(0x78a53f76); // CRC of the usual 300 DPI chunk
  expect(new TextDecoder('latin1').decode(png.slice(58, 62))).toBe('IDAT');
  expect([...out[1].slice(13, 18)]).toEqual([1, 1, 44, 1, 44]);
});

it('opens a HEIC through the desktop engine, and says so elsewhere', async () => {
  const heic = [{ name: 'IMG_1.HEIC', type: '', arrayBuffer: async () => Uint8Array.of(1, 2).buffer }];
  open(heic); await settle();
  expect(toasts.pop()).toMatch(/application de bureau/);
  let sent = '';
  W.__TAURI_INTERNALS__ = { invoke: async (cmd: string, a: any) => { sent = `${cmd}:${a.base64Data}`; return JPG; } };
  try { open(heic); await settle(); } finally { delete W.__TAURI_INTERNALS__; }
  expect(sent).toBe('photo_decode_heic:AQI=');
  expect(toasts.pop()).toMatch(/Photo chargée/);
});

it('keeps the JPG under the asked size or explains why it cannot', async () => {
  $('#idpDlSmallJpg').click(); await settle();
  expect(out).toHaveLength(1);
  const encode = HTMLCanvasElement.prototype.toBlob;
  HTMLCanvasElement.prototype.toBlob = function (cb: any, type: string) { cb(new Blob([new Uint8Array(400 * 1024)], { type })); };
  try { $('#idpDlSmallJpg').click(); await settle(); } finally { HTMLCanvasElement.prototype.toBlob = encode; }
  expect(out).toHaveLength(1);
  expect(toasts.pop()).toMatch(/Impossible de descendre/);
});

it('leaves no white corner when straightening, and warns when the zoom shows the edge', () => {
  const set = (id: string, v: string) => { $(id).value = v; $(id).dispatchEvent(new Event('input')); };
  set('#idpRot', '12');
  expect($('#idpSheetInfo').textContent).not.toMatch(/bord blanc/);
  set('#idpZoom', '70');
  expect($('#idpSheetInfo').textContent).toMatch(/bord blanc/);
});

it('announces success only after a real save', async () => {
  answer = false;
  $('#idpDlSinglePng').click();
  await settle();
  expect(toasts).toEqual([]);
  encodes = false;
  $('#idpDlSheetJpg').click();
  await settle();
  expect(toasts.pop()).toMatch(/Erreur/);
  delete W.PDFLib;
  $('#idpDlSheetPdf').click();
  expect(toasts.pop()).toMatch(/PDF indisponible/);
});

it('resets the sliders with the view, and warns about a photo too small', async () => {
  expect($('#idpSheetInfo').textContent).toMatch(/145 DPI réels/); // 200 px over 35 mm
  $('#idpZoom').value = '200';
  $('#idpZoom').dispatchEvent(new Event('input'));
  $('#idpChangeBtn').click();
  expect($('#idpWorkspace').style.display).toBe('block'); // still there if the choice is cancelled
  open([{ name: 'autre.jpg', type: 'image/jpeg' }]);
  await settle();
  expect($('#idpZoom').value).toBe('100');
  expect($('#idpZoomVal').textContent).toBe('100%');
});
