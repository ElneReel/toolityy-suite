/** Photo information (EXIF) carried from the original to an edited copy, and page sizes for PDF. */
import { extractJpegExif, insertJpegExif } from './lightroomEngine';

const text = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));

/** Removes the position from a TIFF block, in place: everything else keeps its bytes and its place. */
export function removeGps(tiff: Uint8Array): boolean {
  if (tiff.length < 14) return false;
  const le = tiff[0] === 0x49, v = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  const ifd = v.getUint32(4, le);
  if (ifd + 2 > tiff.length) return false;
  const count = v.getUint16(ifd, le), end = ifd + 2 + count * 12;
  if (end > tiff.length) return false;
  const SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8];
  for (let i = 0; i < count; i++) {
    const e = ifd + 2 + i * 12;
    if (v.getUint16(e, le) !== 0x8825) continue;
    const gps = v.getUint32(e + 8, le);
    if (gps + 2 <= tiff.length) {
      const n = v.getUint16(gps, le);
      for (let k = 0; k < n && gps + 14 + k * 12 <= tiff.length; k++) {
        const g = gps + 2 + k * 12, bytes = (SIZE[v.getUint16(g + 2, le)] || 1) * v.getUint32(g + 4, le), at = v.getUint32(g + 8, le);
        if (bytes > 4 && at + bytes <= tiff.length) tiff.fill(0, at, at + bytes);
      }
      tiff.fill(0, gps, Math.min(tiff.length, gps + 2 + n * 12 + 4));
    }
    // The entry leaves the list; the ones after it, and the link to the next list, move up.
    const tail = end + 4 <= tiff.length ? end + 4 : end;
    tiff.copyWithin(e, e + 12, tail);
    tiff.fill(0, tail - 12, tail);
    v.setUint16(ifd, count - 1, le);
    return true;
  }
  return false;
}

function chunkOf(b: Uint8Array): Uint8Array | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b[0] === 0x89 && text(b, 1, 3) === 'PNG') {
    for (let p = 8; p + 12 <= b.length; p += 12 + v.getUint32(p)) if (text(b, p + 4, 4) === 'eXIf') return b.slice(p + 8, p + 8 + v.getUint32(p));
  } else if (text(b, 0, 4) === 'RIFF' && text(b, 8, 4) === 'WEBP') {
    for (let p = 12; p + 8 <= b.length; ) {
      const n = v.getUint32(p + 4, true);
      if (text(b, p, 4) === 'EXIF') { const c = b.slice(p + 8, p + 8 + n); return text(c, 0, 4) === 'Exif' ? c.slice(6) : c; }
      p += 8 + n + (n % 2);
    }
  }
  return null;
}

/**
 * EXIF of a JPEG, PNG or WebP as a JPEG segment for a re-encoded copy: orientation reset, old
 * thumbnail unlinked, position removed unless it was asked for. Null when there is none.
 */
export function readExif(file: Uint8Array, keepGps: boolean): Uint8Array | null {
  let seg = extractJpegExif(file);
  if (!seg) {
    const tiff = chunkOf(file);
    if (!tiff || tiff.length > 65000) return null;
    const jpeg = new Uint8Array(12 + tiff.length), len = tiff.length + 8;
    jpeg.set([0xff, 0xd8, 0xff, 0xe1, len >> 8, len & 255, 0x45, 0x78, 0x69, 0x66, 0, 0]);
    jpeg.set(tiff, 12);
    seg = extractJpegExif(jpeg);
  }
  if (seg && !keepGps) removeGps(seg.subarray(10));
  return seg;
}

const join = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length), v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  let crc = 0xffffffff;
  for (let i = 4; i < 8 + data.length; i++) { crc ^= out[i]; for (let k = 0; k < 8; k++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1; }
  v.setUint32(8 + data.length, ~crc >>> 0);
  return out;
}

function riffChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + data.length + (data.length % 2));
  for (let i = 0; i < 4; i++) out[i] = type.charCodeAt(i);
  new DataView(out.buffer).setUint32(4, data.length, true);
  out.set(data, 8);
  return out;
}

/** Adds the segment to a freshly encoded JPEG, PNG or WebP. Other formats are returned as they are. */
export function writeExif(file: Uint8Array, segment: Uint8Array, width: number, height: number): Uint8Array {
  const tiff = segment.subarray(10);
  if (file[0] === 0xff && file[1] === 0xd8) return insertJpegExif(file, segment);
  if (file[0] === 0x89) return join(file.subarray(0, 33), pngChunk('eXIf', tiff), file.subarray(33));
  if (text(file, 0, 4) !== 'RIFF' || text(file, 8, 4) !== 'WEBP') return file;
  let body = file.slice(12);
  if (text(body, 0, 4) === 'VP8X') body[8] |= 8;
  else {
    const head = new Uint8Array(10), alpha = text(body, 0, 4) === 'VP8L' && (body[12] & 0x10) !== 0;
    head[0] = 8 | (alpha ? 0x10 : 0);
    [width - 1, height - 1].forEach((n, i) => head.set([n & 255, (n >> 8) & 255, (n >> 16) & 255], 4 + i * 3));
    body = join(riffChunk('VP8X', head), body);
  }
  const out = join(file.subarray(0, 12), body, riffChunk('EXIF', tiff));
  new DataView(out.buffer).setUint32(4, out.length - 8, true);
  return out;
}

export type PdfPage = 'a4' | 'real';
const A4 = [595.28, 841.89], MARGIN = 28.35; // points; 1 cm

/** Page and position of a picture: fitted on an A4 sheet, or a page of its size printed at 300 DPI. */
export function pdfPlacement(w: number, h: number, page: PdfPage): { page: [number, number]; x: number; y: number; width: number; height: number } {
  if (page === 'real') {
    const width = (w * 72) / 300, height = (h * 72) / 300;
    return { page: [width, height], x: 0, y: 0, width, height };
  }
  const [pw, ph] = w > h ? [A4[1], A4[0]] : A4;
  const k = Math.min((pw - 2 * MARGIN) / w, (ph - 2 * MARGIN) / h), width = w * k, height = h * k;
  return { page: [pw, ph], x: (pw - width) / 2, y: (ph - height) / 2, width, height };
}

/** Opens the print window of the system for one picture, fitted on the page. */
export function printPicture(blob: Blob, landscape: boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob), f = document.createElement('iframe');
    f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
    const done = () => { f.remove(); URL.revokeObjectURL(url); };
    f.onload = () => {
      const doc = f.contentDocument!, img = doc.createElement('img');
      doc.head.innerHTML = `<style>@page{size:${landscape ? 'landscape' : 'portrait'};margin:10mm}html,body{margin:0;height:100%}body{display:flex;align-items:center;justify-content:center}img{max-width:100%;max-height:99vh;object-fit:contain}</style>`;
      img.onload = () => { f.contentWindow!.focus(); f.contentWindow!.print(); setTimeout(done, 60000); resolve(); };
      img.onerror = () => { done(); reject(new Error('image illisible.')); };
      img.src = url;
      doc.body.appendChild(img);
    };
    f.srcdoc = '<!doctype html><html><head></head><body></body></html>';
    document.body.appendChild(f);
  });
}

/** Number of pictures in a GIF: more than one means it is animated. */
export function gifFrames(b: Uint8Array): number {
  if (text(b, 0, 3) !== 'GIF') return 0;
  let p = 13 + (b[10] & 0x80 ? 3 << ((b[10] & 7) + 1) : 0), frames = 0;
  const skip = () => { while (p < b.length && b[p]) p += b[p] + 1; p++; };
  while (p < b.length) {
    if (b[p] === 0x21) { p += 2; skip(); }
    else if (b[p] === 0x2c) { frames++; const flags = b[p + 9]; p += 10 + (flags & 0x80 ? 3 << ((flags & 7) + 1) : 0) + 1; skip(); }
    else break;
  }
  return frames;
}
