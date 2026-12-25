// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fullQuad, isUsableQuad, keystone, outputSize, rectToQuad, warpRows, type Quad } from '../apps/perspective';
import { applyHdrLook } from '../apps/hdrLook';
import { traceSelection } from '../apps/selectionOutline';
import { gifFrames, pdfPlacement, readExif, removeGps, writeExif } from '../apps/photoExif';
import { coverScale, ratioValue, readCrop, rectFrom, turnCrop } from '../apps/photoCrop';
import { defaultRecipe, geometryOnly, hasDevelopEdits, mirrorRecipe, normalizeRecipe, syncRecipeWithMask, turnRecipe } from '../apps/lightroomEngine';
import { readTextProps } from '../apps/photoText';

vi.mock('../api/tauriBridge', () => ({ rustApi: {}, isTauriRuntime: () => false }));

const pixels = (w: number, h: number, f: (x: number, y: number) => number[]) => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(f(x, y), (y * w + x) * 4);
  return { data, width: w, height: h };
};

describe('perspective', () => {
  it('maps the rectangle onto the four corners', () => {
    const q: Quad = [{ x: 12, y: 8 }, { x: 90, y: 20 }, { x: 84, y: 71 }, { x: 5, y: 60 }], m = rectToQuad(q, 100, 50);
    [[0, 0], [100, 0], [100, 50], [0, 50]].forEach(([x, y], i) => {
      const z = m[6] * x + m[7] * y + m[8];
      expect((m[0] * x + m[1] * y + m[2]) / z).toBeCloseTo(q[i].x, 6);
      expect((m[3] * x + m[4] * y + m[5]) / z).toBeCloseTo(q[i].y, 6);
    });
  });

  it('gives back a picture drawn in perspective, and leaves an untouched one alone', () => {
    const q: Quad = [{ x: 20, y: 10 }, { x: 170, y: 25 }, { x: 160, y: 120 }, { x: 35, y: 135 }], W = 120, H = 90;
    const pattern = (u: number, v: number) => [128 + 90 * Math.sin(u / 9), 128 + 90 * Math.cos(v / 8), 60, 255];
    // Where each pixel of the slanted photo comes from: found by Newton steps on the exact mapping.
    const m = rectToQuad(q, W, H), slanted = pixels(200, 150, (x, y) => {
      let u = W / 2, v = H / 2;
      for (let k = 0; k < 12; k++) {
        const z = m[6] * u + m[7] * v + 1, X = (m[0] * u + m[1] * v + m[2]) / z, Y = (m[3] * u + m[4] * v + m[5]) / z;
        const a = (m[0] - X * m[6]) / z, b = (m[1] - X * m[7]) / z, c = (m[3] - Y * m[6]) / z, d = (m[4] - Y * m[7]) / z, det = a * d - b * c;
        const ex = x + 0.5 - X, ey = y + 0.5 - Y;
        u += (d * ex - b * ey) / det; v += (a * ey - c * ex) / det;
      }
      return pattern(u, v);
    });
    const out = pixels(W, H, () => [0, 0, 0, 0]);
    warpRows(slanted, out, m, 0, H);
    let worst = 0;
    for (let y = 2; y < H - 2; y++) for (let x = 2; x < W - 2; x++) pattern(x + 0.5, y + 0.5).forEach((v, c) => { worst = Math.max(worst, Math.abs(v - out.data[(y * W + x) * 4 + c])); });
    expect(worst).toBeLessThan(4);

    const same = pixels(200, 150, () => [0, 0, 0, 0]);
    warpRows(slanted, same, rectToQuad(fullQuad(200, 150), 200, 150), 0, 150);
    expect(same.data.every((v, i) => Math.abs(v - slanted.data[i]) <= 1)).toBe(true);
  });

  it('keeps the slider corners inside the picture and refuses crossed ones', () => {
    for (const [v, h] of [[100, 100], [-100, 40], [30, -100]]) {
      const q = keystone(fullQuad(300, 200), v, h);
      expect(isUsableQuad(q)).toBe(true);
      q.forEach((p) => { expect(p.x).toBeGreaterThanOrEqual(0); expect(p.x).toBeLessThanOrEqual(300); expect(p.y).toBeGreaterThanOrEqual(0); expect(p.y).toBeLessThanOrEqual(200); });
    }
    const [a, b, c, d] = fullQuad(300, 200);
    expect(isUsableQuad([b, a, c, d])).toBe(false);
    expect(outputSize(fullQuad(300, 200))).toEqual({ w: 300, h: 200 });
  });
});

it('the HDR look lifts shadows, holds highlights and keeps colours and transparency', () => {
  const p = pixels(80, 40, (x) => (x < 40 ? [30, 20, 15, 255] : [225, 230, 240, 128]));
  const out = applyHdrLook(p.data, 80, 40);
  const at = (x: number) => Array.from(out.slice((20 * 80 + x) * 4, (20 * 80 + x) * 4 + 4));
  expect(at(5)[0]).toBeGreaterThan(33);
  expect(at(75)[0]).toBeLessThan(225);
  expect(at(5)[0]).toBeGreaterThan(at(5)[2]);
  expect([at(5)[3], at(75)[3]]).toEqual([255, 128]);
});

it('outlines the exact shape, holes and touching corners included', () => {
  const rows = ['11100', '10100', '11100', '00011'], data = Uint8Array.from(rows.join(''), (c) => (c === '1' ? 255 : 0));
  const loops = traceSelection({ width: 5, height: 4, data });
  expect(loops).toEqual([[0, 0, 3, 0, 3, 3, 0, 3], [1, 1, 1, 2, 2, 2, 2, 1], [3, 3, 5, 3, 5, 4, 3, 4]]);
});

describe('photo information', () => {
  // IFD0: make, orientation 6, position; position list with a latitude stored apart.
  const tiff = () => {
    const b = new Uint8Array(110), v = new DataView(b.buffer);
    b.set([0x49, 0x49, 42, 0, 8]);
    v.setUint16(8, 3, true);
    const entry = (at: number, tag: number, type: number, n: number, val: number) => { v.setUint16(at, tag, true); v.setUint16(at + 2, type, true); v.setUint32(at + 4, n, true); v.setUint32(at + 8, val, true); };
    entry(10, 0x010f, 2, 4, 0x00434241); entry(22, 0x0112, 3, 1, 6); entry(34, 0x8825, 4, 1, 54);
    v.setUint16(54, 1, true); entry(56, 2, 5, 3, 72);
    b.fill(7, 72, 96);
    return b;
  };
  const jpeg = () => Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0, 118, 0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff(), 0xff, 0xd9]);
  const blank = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);

  it('removes only the position', () => {
    const b = tiff();
    expect(removeGps(b)).toBe(true);
    expect(new DataView(b.buffer).getUint16(8, true)).toBe(2);
    expect(b.slice(10, 34)).toEqual(tiff().slice(10, 34));
    expect(b.includes(7)).toBe(false);
    expect(removeGps(b)).toBe(false);
  });

  it('carries the rest to JPEG, PNG and WebP, upright and without position unless asked', () => {
    const seg = readExif(jpeg(), false)!, v = new DataView(seg.buffer);
    expect(v.getUint16(10 + 22 + 8, true)).toBe(1); // orientation reset: the pixels are upright
    expect(seg.includes(7)).toBe(false);
    expect(readExif(jpeg(), true)!.includes(7)).toBe(true);
    const png = new Uint8Array(45); png.set([0x89, 0x50, 0x4e, 0x47]); png[11] = 13;
    const webp = Uint8Array.from([...'RIFF'].map((c) => c.charCodeAt(0)).concat([14, 0, 0, 0], [...'WEBPVP8 '].map((c) => c.charCodeAt(0)), [2, 0, 0, 0, 9, 9]));
    for (const f of [blank, png, webp]) {
      const out = writeExif(f, seg, 300, 200);
      expect(readExif(out, true)).toEqual(seg);
    }
    const w = writeExif(webp, seg, 300, 200);
    expect(new DataView(w.buffer).getUint32(4, true)).toBe(w.length - 8);
    expect([w[20], w[24], w[25], w[27]]).toEqual([8, 43, 1, 199]);
    expect(readExif(blank, false)).toBeNull();
  });
});

it('fits a picture on an A4 page, or uses its size at 300 DPI', () => {
  const p = pdfPlacement(6000, 4000, 'a4');
  expect(p.page[0]).toBeGreaterThan(p.page[1]);
  expect(p.width / p.height).toBeCloseTo(1.5);
  expect(p.x).toBeGreaterThanOrEqual(28); expect(p.y).toBeGreaterThanOrEqual(28);
  expect(pdfPlacement(3000, 1500, 'real').page).toEqual([720, 360]);
});

it('counts the pictures of a GIF', () => {
  const head = [71, 73, 70, 56, 57, 97, 1, 0, 1, 0, 0x80, 0, 0, 1, 2, 3, 4, 5, 6], frame = [0x21, 0xf9, 4, 0, 0, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 9, 9, 0];
  expect(gifFrames(Uint8Array.from([...head, ...frame, 0x3b]))).toBe(1);
  expect(gifFrames(Uint8Array.from([...head, ...frame, ...frame, 0x3b]))).toBe(2);
});

describe('crop', () => {
  it('keeps the proportions and stays in the picture', () => {
    for (const [x, y] of [[90, 20], [500, 500], [-50, -50], [10, 90]]) {
      const r = rectFrom(40, 40, x, y, 1.5, 100, 100);
      expect(r.w / r.h).toBeCloseTo(1.5);
      expect(r.x).toBeGreaterThanOrEqual(-1e-9); expect(r.y).toBeGreaterThanOrEqual(-1e-9);
      expect(r.x + r.w).toBeLessThanOrEqual(100 + 1e-9); expect(r.y + r.h).toBeLessThanOrEqual(100 + 1e-9);
    }
    expect(ratioValue('orig', 300, 200)).toBe(1.5);
    expect(ratioValue('', 300, 200)).toBe(0);
  });

  it('leaves the recipes made before unchanged, and undoes turns and mirrors', () => {
    expect(normalizeRecipe({ exposure: 1 })).toEqual({ ...defaultRecipe(), exposure: 1 });
    expect('crop' in normalizeRecipe({}) || 'straighten' in normalizeRecipe({})).toBe(false);
    const crop = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 }, r = { ...defaultRecipe(), crop: { ...crop }, straighten: 3 };
    turnRecipe(r, 1); expect(r.rotateDeg).toBe(90); turnRecipe(r, -1);
    mirrorRecipe(r); expect(r.straighten).toBe(-3); mirrorRecipe(r);
    for (const k of ['x', 'y', 'w', 'h'] as const) expect(r.crop![k]).toBeCloseTo(crop[k]);
    expect(turnCrop({ x: 0, y: 0, w: 0.5, h: 0.25 })).toEqual({ x: 0.75, y: 0, w: 0.25, h: 0.5 });
    expect(hasDevelopEdits({ ...defaultRecipe(), crop })).toBe(true);
    expect(geometryOnly({ ...r, exposure: 2 })).toMatchObject({ exposure: 0, straighten: 3 });
    const mask = { tone: false, color: false, detail: false, effects: false, transform: true };
    expect(syncRecipeWithMask({ ...defaultRecipe(), crop }, defaultRecipe(), mask).crop).toBeUndefined();
    expect(readCrop({ x: 0, y: 0, w: 1, h: 1 })).toBeUndefined();
    expect(coverScale(300, 200, 0)).toBe(1);
  });
});

it('reads the text of a layer from a project, and ignores damaged ones', () => {
  expect(readTextProps({ value: 'Bonjour', font: 'Ari"al', size: 'x', color: 'red' })).toMatchObject({ value: 'Bonjour', font: 'Arial', size: 72, color: '#ffffff', style: 'solid' });
  expect(readTextProps({ value: '  ' })).toBeUndefined();
  expect(readTextProps(undefined)).toBeUndefined();
});
