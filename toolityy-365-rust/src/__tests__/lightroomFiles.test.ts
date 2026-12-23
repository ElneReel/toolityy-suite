import { describe, expect, it } from 'vitest';
import {
  base64ToBytes,
  bytesToBase64,
  encodeUncompressedImage,
  extractJpegExif,
  extractRawPreview,
  formatBatchOutputName,
  insertJpegExif,
  reserveFreeName,
} from '../apps/lightroomEngine';

const RGBA = new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 128, 7, 8, 9, 0, 10, 11, 12, 255, 13, 14, 15, 255, 16, 17, 18, 255]);
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const contains = (b: Uint8Array, part: number[]) => b.some((_, i) => part.every((v, k) => b[i + k] === v));

/** Little-endian EXIF with a camera name, an orientation and a thumbnail directory. */
function exifSegment(orientation: number): Uint8Array {
  const t = new Uint8Array(44);
  const v = view(t);
  t.set([0x49, 0x49, 42, 0], 0);
  v.setUint32(4, 8, true);
  v.setUint16(8, 2, true);
  v.setUint16(10, 0x010f, true); v.setUint16(12, 2, true); v.setUint32(14, 4, true); t.set([67, 97, 109, 0], 18);
  v.setUint16(22, 0x0112, true); v.setUint16(24, 3, true); v.setUint32(26, 1, true); v.setUint16(30, orientation, true);
  v.setUint32(34, 38, true);
  const seg = new Uint8Array(10 + t.length);
  seg.set([0xff, 0xe1, 0, 8 + t.length, 0x45, 0x78, 0x69, 0x66, 0, 0], 0);
  seg.set(t, 10);
  return seg;
}

function jpeg(w: number, h: number, segments: Uint8Array[] = [], body = 20): Uint8Array {
  const parts = [
    new Uint8Array([0xff, 0xd8]), ...segments,
    new Uint8Array([0xff, 0xc0, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0]),
    new Uint8Array([0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0]), new Uint8Array(body).fill(0x55), new Uint8Array([0xff, 0xd9]),
  ];
  return new Uint8Array(parts.flatMap((p) => Array.from(p)));
}

describe('batch output names', () => {
  it('never hands out the same name twice, whatever the case', () => {
    const taken = new Set(['photo.jpg', 'photo_1.jpg']);
    expect(reserveFreeName('Photo.jpg', taken)).toBe('Photo_2.jpg');
    expect(reserveFreeName('photo.jpg', taken)).toBe('photo_3.jpg');
    expect(reserveFreeName('autre.png', taken)).toBe('autre.png');
  });

  it('keeps "$&" found in a photo name', () => {
    expect(formatBatchOutputName('{name}_x', 'prix $& $1.jpg', 1, 'png')).toBe('prix $& $1_x.png');
  });
});

describe('file bytes', () => {
  it('round-trips base64 across piece boundaries', () => {
    const b = new Uint8Array(70001).map((_, i) => (i * 31) & 255);
    const s = bytesToBase64(b);
    expect(s).toBe(btoa(Array.from(b, (c) => String.fromCharCode(c)).join('')));
    expect(Array.from(base64ToBytes(s))).toEqual(Array.from(b));
  });

  it('writes a readable BMP: 3 x 2, padded rows, BGR', () => {
    const b = encodeUncompressedImage('bmp', RGBA, 3, 2), v = view(b);
    expect(String.fromCharCode(b[0], b[1])).toBe('BM');
    expect(v.getUint32(2, true)).toBe(b.length);
    expect([v.getInt32(18, true), Math.abs(v.getInt32(22, true))]).toEqual([3, 2]);
    const bpp = v.getUint16(28, true) / 8, off = v.getUint32(10, true), stride = Math.ceil((3 * bpp) / 4) * 4;
    expect(b.length).toBe(off + stride * 2);
    const bottomFirst = v.getInt32(22, true) > 0;
    expect(Array.from(b.slice(off, off + 3))).toEqual(bottomFirst ? [12, 11, 10] : [3, 2, 1]);
  });

  it('writes a TGA with its alpha', () => {
    const b = encodeUncompressedImage('tga', RGBA, 3, 2), v = view(b);
    expect([b[2], v.getUint16(12, true), v.getUint16(14, true), b[16]]).toEqual([2, 3, 2, 32]);
    const row = b[17] & 0x20 ? 0 : 1;
    const p = 18 + b[0] + row * 12 + 4;
    expect(Array.from(b.slice(p, p + 4))).toEqual([6, 5, 4, 128]);
  });

  it('writes a TIFF whose tags point at the pixels', () => {
    const b = encodeUncompressedImage('tiff', RGBA, 3, 2), v = view(b);
    expect(Array.from(b.slice(0, 4))).toEqual([0x49, 0x49, 42, 0]);
    const ifd = v.getUint32(4, true), tags = new Map<number, number>();
    let last = 0;
    for (let i = 0; i < v.getUint16(ifd, true); i++) {
      const e = ifd + 2 + i * 12, tag = v.getUint16(e, true);
      expect(tag).toBeGreaterThan(last);
      last = tag;
      tags.set(tag, v.getUint16(e + 2, true) === 3 ? v.getUint16(e + 8, true) : v.getUint32(e + 8, true));
    }
    expect([tags.get(256), tags.get(257), tags.get(259), tags.get(277)]).toEqual([3, 2, 1, 4]);
    const start = tags.get(273)!;
    expect(tags.get(279)).toBe(24);
    expect(Array.from(b.slice(start, start + 24))).toEqual(Array.from(RGBA));
  });

  it('copies EXIF to an already rotated export: upright, without the old thumbnail', () => {
    const seg = extractJpegExif(jpeg(40, 30, [exifSegment(6)]))!;
    const v = view(seg);
    expect(v.getUint16(30 + 10, true)).toBe(1);
    expect(v.getUint32(34 + 10, true)).toBe(0);
    const out = insertJpegExif(jpeg(30, 40), seg);
    expect(Array.from(out.slice(0, 4))).toEqual([0xff, 0xd8, 0xff, 0xe1]);
    expect(contains(out, [67, 97, 109])).toBe(true);
    expect(extractJpegExif(jpeg(10, 10))).toBeNull();
    expect(extractJpegExif(new Uint8Array([1, 2, 3]))).toBeNull();
  });

  it('takes the largest preview of a RAW file', () => {
    const small = jpeg(160, 120), big = jpeg(3000, 2000, [], 400);
    const raw = new Uint8Array([...new Uint8Array(64).fill(7), ...small, 1, 2, 3, ...big, 9, 9]);
    const got = extractRawPreview(raw)!;
    expect(contains(got, [0x07, 0xd0, 0x0b, 0xb8])).toBe(true);
    expect(extractRawPreview(new Uint8Array(500).fill(3))).toBeNull();
  });
});
