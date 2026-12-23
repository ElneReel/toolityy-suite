import { describe, expect, it } from 'vitest';
import {
  applyAutoBackgroundRemove,
  applyFloodFill,
  applyGaussianBlur,
  applyHslByHueRange,
  applyMaskClippedEdit,
  createRectSelection,
  getAlphaBounds,
  shiftSelection,
} from '../apps/gimpEngine';

const solid = (w: number, h: number, px: number[]) => new Uint8ClampedArray(Array.from({ length: w * h }, () => px).flat());
const at = (d: Uint8ClampedArray, w: number, x: number, y: number) => Array.from(d.slice((y * w + x) * 4, (y * w + x) * 4 + 4));

describe('gimpEngine pixel arithmetic', () => {
  it('blends a feathered edit without darkening when the area was transparent', () => {
    const mask = { width: 1, height: 1, data: new Uint8Array([128]) };
    const out = applyMaskClippedEdit(solid(1, 1, [0, 0, 0, 0]), solid(1, 1, [200, 100, 50, 255]), mask);
    expect(Array.from(out)).toEqual([200, 100, 50, 128]);
    const mid = applyMaskClippedEdit(solid(1, 1, [0, 0, 0, 255]), solid(1, 1, [200, 100, 50, 255]), mask);
    expect(Array.from(mid)).toEqual([100, 50, 25, 255]);
  });

  it('keeps a flat colour identical through a blur, and does not bleed black from transparency', () => {
    const flat = solid(12, 12, [201, 77, 33, 255]);
    expect(Array.from(applyGaussianBlur(flat, 12, 12, 3))).toEqual(Array.from(flat));
    const half = solid(12, 12, [0, 0, 0, 0]);
    for (let y = 0; y < 12; y++) for (let x = 0; x < 6; x++) half.set([250, 10, 10, 255], (y * 12 + x) * 4);
    const edge = at(applyGaussianBlur(half, 12, 12, 3), 12, 6, 6);
    expect(edge[3]).toBeGreaterThan(20);
    expect(edge[3]).toBeLessThan(235);
    expect(edge[0]).toBeGreaterThan(240);
  });

  it('flood fills the connected area over what is there', () => {
    const d = solid(5, 1, [100, 100, 100, 255]);
    d.set([255, 0, 0, 255], 2 * 4);
    const out = applyFloodFill(d, 5, 1, 0, 0, [0, 0, 200], 0.5, 10);
    expect(at(out, 5, 1, 0)).toEqual([50, 50, 150, 255]);
    expect(at(out, 5, 2, 0)).toEqual([255, 0, 0, 255]);
    expect(at(out, 5, 3, 0)).toEqual([100, 100, 100, 255]);
  });

  it('moves a selection between document and layer coordinates', () => {
    const doc = createRectSelection(10, 10, 4, 5, 2, 2);
    const layer = shiftSelection(doc, 3, 1, 8, 6);
    const on: string[] = [];
    layer.data.forEach((v, p) => { if (v) on.push(`${p % 8},${Math.floor(p / 8)}`); });
    expect(on).toEqual(['1,4', '2,4', '1,5', '2,5']);
    const back = shiftSelection(layer, -3, -1, 10, 10);
    expect(Array.from(back.data)).toEqual(Array.from(doc.data));
    expect(shiftSelection(doc, 50, 0, 4, 4).data.every((v) => v === 0)).toBe(true);
  });

  it('finds the drawn area of a layer', () => {
    const d = solid(8, 8, [0, 0, 0, 0]);
    d[(2 * 8 + 3) * 4 + 3] = 1;
    d[(6 * 8 + 5) * 4 + 3] = 255;
    expect(getAlphaBounds(d, 8, 8)).toEqual({ x: 3, y: 2, w: 3, h: 5 });
    expect(getAlphaBounds(solid(4, 4, [9, 9, 9, 0]), 4, 4)).toBeNull();
  });

  it('leaves greys alone when only one hue range is adjusted', () => {
    const grey = solid(1, 1, [128, 128, 128, 255]);
    expect(Array.from(applyHslByHueRange(grey, 0, 80, 40, 'red' as any))).toEqual([128, 128, 128, 255]);
  });

  it('does not touch a layer that is already cut out', () => {
    const d = solid(9, 9, [0, 0, 0, 0]);
    d.set([5, 5, 5, 255], (4 * 9 + 4) * 4);
    expect(Array.from(applyAutoBackgroundRemove(d, 9, 9))).toEqual(Array.from(d));
  });
});
