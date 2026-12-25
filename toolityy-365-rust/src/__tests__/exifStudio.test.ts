// @vitest-environment jsdom
// Real EXIF module, on files built byte by byte (no camera or phone file involved).
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error the project has no Node type definitions
import { readFileSync } from 'node:fs';

const W = window as any;
const read = (p: string) => readFileSync(`public/${p}`, 'utf8') as string;
let E: any;
beforeAll(() => {
  new Function(read('modules/exif-studio.js'))();
  E = W.__EXIF_ENGINE__;
  const m: any = { exports: {} };
  new Function('module', 'exports', read('vendor/jszip.min.js'))(m, m.exports);
  W.JSZip = m.exports;
});

const cat = (...p: (Uint8Array | number[] | string)[]) =>
  Uint8Array.from(p.flatMap((x) => (typeof x === 'string' ? [...x].map((c) => c.charCodeAt(0)) : [...x])));
const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const le32 = (n: number) => be32(n).reverse();
const text = (u: Uint8Array) => new TextDecoder('latin1').decode(u);
const run = (u: Uint8Array, name: string, mode = 'clean', meta: any = null, cover: any = null) =>
  E.transformFileBytes(u, E.inspectFileBytes(u, name, ''), mode, meta, cover) as Uint8Array;
const box = (t: string, ...p: any[]) => { const d = cat(...p); return cat(be32(8 + d.length), t, d); };

const seg = (m: number, ...p: any[]) => { const d = cat(...p); return cat([0xff, m, ((d.length + 2) >> 8) & 255, (d.length + 2) & 255], d); };
const EXIF = () => E.buildTiffExif({ title: 'Été', gpsLat: '48.8566', gpsLon: '2.3522', orientation: 6 });
const SCAN = cat([0xff, 0xda, 0, 3, 0, 1, 2, 0xff, 0, 5, 0xff, 0xd0, 7]);
const jpeg = () => cat(
  [0xff, 0xd8], seg(0xe0, 'JFIF\0', [1, 1, 0, 0, 72, 0, 72, 0, 0]), seg(0xe1, 'Exif\0\0', EXIF()),
  seg(0xe2, 'ICC_PROFILE\0', [1, 1, 9, 9]), seg(0xe2, 'MPF\0', [1]), seg(0xeb, 'JP jumb c2pa'), seg(0xee, 'Adobe', [0, 100, 0, 0, 0, 0, 1]),
  seg(0xdb, [0, 1, 2]), SCAN, seg(0xc4, [3, 4]), seg(0xfe, 'entre deux'), SCAN, [0xff, 0xd9], 'SECONDE IMAGE AVEC GPS 48.8566 2.3522 ......');

describe('photos', () => {
  it('cleans a JPEG without touching the picture, its colours or its orientation', () => {
    const before = E.inspectFileBytes(jpeg(), 'a.jpg', '');
    expect(before.meta).toMatchObject({ title: 'Été', gpsLat: '48.856600' });
    expect(before.extras.join()).toMatch(/C2PA.*après l’image/);
    const out = run(jpeg(), 'a.jpg');
    const s = text(out);
    for (const gone of ['MPF', 'c2pa', 'entre deux', 'SECONDE', '\u00c9t']) expect(s).not.toContain(gone);
    expect(s).toContain('ICC_PROFILE');
    expect(s).toContain('Adobe');
    expect(s.split(text(SCAN))).toHaveLength(3); // both scans intact
    expect(out.slice(-2)).toEqual(Uint8Array.of(0xff, 0xd9));
    const after = E.inspectFileBytes(out, 'a.jpg', '');
    expect(after.meta).toEqual({});
    expect(after.extras).toEqual([]);
    expect(E.parseTiffExif(out, s.indexOf('Exif\0\0') + 6).orientation).toBe(6);
  });

  it('writes accents in the comment and keeps the orientation when editing', () => {
    const out = run(jpeg(), 'a.jpg', 'edit', { title: 'Nouveau', comment: 'Été à Łódź', date: '2026-11-28 14:30', gpsLat: '', gpsLon: '' });
    const i = E.inspectFileBytes(out, 'a.jpg', '');
    expect(i.meta).toEqual({ title: 'Nouveau', comment: 'Été à Łódź', date: '2026:11:28 14:30:00' });
    expect(E.parseTiffExif(out, text(out).indexOf('Exif\0\0') + 6).orientation).toBe(6);
  });

  it('refuses a text too long for JPEG instead of writing a broken file', () => {
    expect(() => run(jpeg(), 'a.jpg', 'edit', { comment: 'x'.repeat(70000) })).toThrow(/trop long/);
  });

  it('keeps the rest of a damaged picture', () => {
    const cut = jpeg().slice(0, text(jpeg()).indexOf('entre deux') + 3);
    expect(text(run(cut, 'a.jpg'))).toContain(text(SCAN));
    const png = cat([0x89], 'PNG\r\n\x1a\n', be32(1), 'IHDR', [1], be32(0), be32(500), 'IDAT', 'debut');
    expect(text(run(png, 'a.png'))).toContain('debut');
  });

  it('removes every private PNG chunk and keeps animation and colours', () => {
    const c = (t: string, d: string) => cat(be32(d.length), t, d, be32(0));
    const png = cat([0x89], 'PNG\r\n\x1a\n', c('IHDR', '0123456789012'), c('iCCP', 'icc'), c('acTL', 'anim'), c('caBX', 'c2pa'), c('tEXt', 'parameters\0prompt'), c('prVt', 'secret'), c('fdAT', 'frame'), c('IDAT', 'px'), c('IEND', ''), 'APRES');
    const s = text(run(png, 'a.png'));
    for (const kept of ['icc', 'anim', 'frame', 'px']) expect(s).toContain(kept);
    for (const gone of ['c2pa', 'prompt', 'secret', 'APRES']) expect(s).not.toContain(gone);
  });

  it('keeps the transparency flag of a lossless WebP when adding tags', () => {
    const vp8l = cat([0x2f, 9, 0, 0, 0x10, 0]);
    const webp = cat('RIFF', le32(4 + 8 + 6), 'WEBP', 'VP8L', le32(6), vp8l);
    const out = run(webp, 'a.webp', 'edit', { title: 'T' });
    expect(text(out.slice(12, 16))).toBe('VP8X');
    expect(out[20] & 0x18).toBe(0x18);
    expect(E.inspectFileBytes(out, 'a.webp', '').meta.title).toBe('T');
  });

  // HEIC / AVIF: item 1 is the picture, item 2 the EXIF, item 3 the XMP.
  const heif = () => {
    const fb = (t: string, v: number, ...p: any[]) => box(t, [v, 0, 0, 0], ...p);
    const infe = (id: number, type: string, end = '') => fb('infe', 2, [0, id, 0, 0], type, '\0', end);
    const exif = cat(be32(6), 'Exif\0\0', EXIF()), xmp = 'trainedAlgorithmicMedia', px = 'PIXELS';
    const ftyp = box('ftyp', 'heic', be32(0));
    const make = (at: number) => {
      const loc = (id: number, off: number, len: number) => cat([0, id, 0, 0, 0, 1], be32(off), be32(len));
      return fb('meta', 0, fb('hdlr', 0, be32(0), 'pict', new Uint8Array(13)), fb('pitm', 0, [0, 1]),
        fb('iloc', 0, [0x44, 0, 0, 3], loc(1, at, 6), loc(2, at + 6, exif.length), loc(3, at + 6 + exif.length, xmp.length)),
        fb('iinf', 0, [0, 3], infe(1, 'hvc1'), infe(2, 'Exif'), infe(3, 'mime', 'application/rdf+xml\0')),
        fb('iref', 0, box('cdsc', [0, 2, 0, 1, 0, 1]), box('cdsc', [0, 3, 0, 1, 0, 1])), box('iprp', 'irot'));
    };
    const at = ftyp.length + make(0).length + 8;
    return { at, file: cat(ftyp, make(at), box('mdat', px, exif, xmp), box('uuid', new Uint8Array(16), 'c2pa.claim')) };
  };

  it('cleans a HEIC without moving the picture', () => {
    const { at, file } = heif();
    const before = E.inspectFileBytes(file, 'IMG.HEIC', '');
    expect(before).toMatchObject({ kind: 'heif', group: 'photo', meta: { title: 'Été', gpsLat: '48.856600' } });
    expect(before.ai).toHaveLength(2);
    const out = run(file, 'IMG.HEIC');
    expect(out.length).toBe(file.length);
    expect(text(out.slice(at, at + 6))).toBe('PIXELS');
    for (const kept of ['irot', 'pitm', 'hvc1']) expect(text(out)).toContain(kept);
    for (const gone of ['Exif', 'cdsc', 'mime', 'Algorithmic', 'c2pa']) expect(text(out)).not.toContain(gone);
    expect(E.inspectFileBytes(out, 'IMG.HEIC', '')).toMatchObject({ meta: {}, extras: [], ai: [] });
    expect(() => run(file, 'a.heic', 'edit', { title: 'x' })).toThrow(/effacement/);
  });

  it('removes only the position of a JPEG, everything else byte for byte', () => {
    const xmp = 'http://ns.adobe.com/xap/1.0/\0<x dc:title="Vue" exif:GPSLatitude="48,51.4N" exif:FNumber="28/10"><exif:GPSLongitude>2,21E</exif:GPSLongitude></x>';
    const src = cat([0xff, 0xd8], seg(0xe1, 'Exif\0\0', EXIF()), seg(0xe1, xmp), seg(0xe2, 'ICC_PROFILE\0', [1, 1, 9]), seg(0xfe, 'mon commentaire'), SCAN, [0xff, 0xd9], 'AUTRE IMAGE', 'Exif\0\0', EXIF());
    const out = run(src, 'a.jpg', 'gps');
    expect(out.length).toBe(src.length);
    const i = E.inspectFileBytes(out, 'a.jpg', '');
    expect(i.meta).toEqual({ title: 'Été', comment: 'mon commentaire' });
    expect(E.parseTiffExif(out, text(out).indexOf('Exif\0\0') + 6).orientation).toBe(6);
    const s = text(out);
    for (const kept of ['dc:title="Vue"', 'exif:FNumber="28/10"', 'ICC_PROFILE', 'mon commentaire', 'AUTRE IMAGE', text(SCAN)]) expect(s).toContain(kept);
    expect(s).not.toMatch(/GPSL|48,51|2,21E/);
    expect(E.parseTiffExif(out, s.lastIndexOf('Exif\0\0') + 6).gpsLat).toBeUndefined();
    expect(() => run(out, 'a.jpg', 'gps')).toThrow(/aucune position/);
  });

  it('removes only the position of a PNG, a WebP and a HEIC', () => {
    const png = run(run(cat([0x89], 'PNG\r\n\x1a\n', be32(13), 'IHDR', '0123456789012', be32(0), be32(2), 'IDAT', 'px', be32(0), be32(0), 'IEND', be32(0)), 'a.png', 'edit',
      { title: 'T', artist: 'A', gpsLat: '1.5', gpsLon: '2.5' }), 'a.png', 'gps');
    expect(E.inspectFileBytes(png, 'a.png', '').meta).toEqual({ title: 'T', artist: 'A' });
    const webp = run(run(cat('RIFF', le32(18), 'WEBP', 'VP8L', le32(6), [0x2f, 9, 0, 0, 0x10, 0]), 'a.webp', 'edit', { title: 'T', gpsLat: '1.5', gpsLon: '2.5' }), 'a.webp', 'gps');
    expect(E.inspectFileBytes(webp, 'a.webp', '').meta).toEqual({ title: 'T' });
    const { file, at } = heif(), out = run(file, 'IMG.HEIC', 'gps');
    expect(out.length).toBe(file.length);
    expect(text(out.slice(at, at + 6))).toBe('PIXELS');
    expect(E.inspectFileBytes(out, 'IMG.HEIC', '').meta).toEqual({ title: 'Été' });
  });

  it('cleans a GIF and keeps its animation', () => {
    const gif = cat('GIF89a', [1, 0, 1, 0, 0x80, 0, 0], 'RGBRGB', [0x21, 0xff, 11], 'NETSCAPE2.0', [3, 1, 0, 0, 0],
      [0x21, 0xfe, 10], 'Midjourney', [0], [0x21, 0xff, 11], 'XMP DataXMP', [3], 'xmp', [0], [0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2], 'PX', [0, 0x3b], 'APRES');
    expect(E.inspectFileBytes(gif, 'a.gif', '').ai).toEqual(['Nom du générateur IA']);
    const out = text(run(gif, 'a.gif'));
    for (const kept of ['NETSCAPE2.0', 'PX']) expect(out).toContain(kept);
    for (const gone of ['Midjourney', 'xmp', 'APRES']) expect(out).not.toContain(gone);
  });

  it('refuses the formats it cannot clean', () => {
    expect(E.inspectFileBytes(box('ftyp', 'crx ', [0, 0, 0, 0]), 'a.cr3', '').kind).toBe('unsupported');
    expect(E.inspectFileBytes(cat([0, 0, 1, 0xba], 'x'.repeat(20)), 'a.mpg', 'video/mpeg').kind).toBe('unsupported');
    expect(() => run(box('ftyp', 'heic', [0, 0, 0, 0]), 'a.heic')).toThrow(/introuvable/);
    expect(() => run(cat(box('ftyp', 'isom', [0, 0, 0, 0]), box('mdat', 'x')), 'a.mp4')).toThrow(/structure/);
  });
});

describe('video', () => {
  const full = (...p: any[]) => cat([0, 0, 0, 0], ...p);
  const trak = (kind: string, offs: number[], sizes: number[], extra: any = []) => box('trak',
    box('tkhd', full(be32(5), be32(5), be32(1))), extra,
    box('mdia', box('hdlr', full(be32(0), kind, new Uint8Array(12))),
      box('minf', box('stbl', box('stsc', full(be32(1), be32(1), be32(1), be32(1))), box('stsz', full(be32(0), be32(sizes.length), ...sizes.map(be32))), box('stco', full(be32(offs.length), ...offs.map(be32)))))));
  const build = (first: 'moov' | 'mdat', gps = true) => {
    const ftyp = box('ftyp', 'isom', be32(0));
    const make = (a: number) => box('moov', box('mvhd', full(be32(9), be32(9), new Uint8Array(12))),
      trak('vide', [a, a + 15], [5, 5], box('udta', box('name', 'nom prive'))),
      gps ? trak('meta', [a + 5], [10]) : [], box('udta', box('loci', 'maison')));
    const media = 'IMG01GPS48.8566IMG02';
    const uuid = box('uuid', new Uint8Array(16), 'xmp prive');
    const size = make(0).length;
    const at = first === 'moov' ? ftyp.length + uuid.length + size + 8 : ftyp.length + uuid.length + 8;
    return first === 'moov' ? cat(ftyp, uuid, make(at), box('mdat', media)) : cat(ftyp, uuid, box('mdat', media), make(at));
  };
  const samples = (u: Uint8Array) => {
    const s = text(u), at = s.indexOf('stco') + 12;
    const dv = new DataView(u.buffer);
    return [0, 1].map((i) => s.substr(dv.getUint32(at + i * 4), 5));
  };

  for (const first of ['moov', 'mdat'] as const) {
    it(`cleans tags, private boxes and the GPS track (${first} first)`, () => {
      const src = build(first);
      expect(E.inspectFileBytes(src, 'a.mp4', '').extras.join()).toMatch(/capteurs/);
      const out = run(src, 'a.mp4');
      for (const gone of ['GPS', '48.8566', 'maison', 'nom prive', 'xmp prive']) expect(text(out)).not.toContain(gone);
      expect(samples(out)).toEqual(['IMG01', 'IMG02']);
      expect(E.inspectFileBytes(out, 'a.mp4', '')).toMatchObject({ meta: {}, extras: [] });
    });

    it(`keeps the media reachable when tags are added (${first} first)`, () => {
      const meta = { title: 'Mon film', gpsLat: '48.856614', gpsLon: '-2.352222', date: '2024-05-01T12:00:00+0200', comment: 'x'.repeat(500) };
      const out = run(build(first), 'a.mp4', 'edit', meta);
      expect(samples(out)).toEqual(['IMG01', 'IMG02']);
      expect(E.inspectFileBytes(out, 'a.mp4', '').meta).toMatchObject({ title: 'Mon film', gpsLat: '48.856614', gpsLon: '-2.352222', date: '2024:05:01 10:00:00' });
    });
  }

  it('does not move anything in a fragmented file, and refuses to grow it', () => {
    const src = cat(build('moov', false), box('moof', 'positions absolues'), box('mdat', 'suite'));
    const out = run(src, 'a.mp4');
    expect(out.length).toBe(src.length);
    expect(text(out).indexOf('suite')).toBe(text(src).indexOf('suite'));
    expect(() => run(src, 'a.mp4', 'edit', { comment: 'x'.repeat(5000) })).toThrow(/fragmentée/);
  });

  it('keeps the end of an incomplete download', () => {
    const src = build('moov');
    expect(text(run(src.slice(0, -3), 'a.mp4'))).toContain('IMG01');
  });

  it('keeps the cover and track number of an M4A', () => {
    const cover = { mime: 'image/png', bytes: cat([0x89], 'PNG image') };
    const out = run(build('moov', false), 'a.m4a', 'edit', { title: 'T', track: '3/12' }, cover);
    const i = E.inspectFileBytes(out, 'a.m4a', '');
    expect(i.meta).toMatchObject({ title: 'T', track: '3/12' });
    expect(i.cover).toEqual(cover);
    expect(i.group).toBe('audio');
  });
});

describe('music', () => {
  const AUDIO = cat([0xff, 0xfb, 0x90, 0], 'son');
  it('removes the APE tag as well', () => {
    const items = 'Artist=secret';
    const foot = cat('APETAGEX', le32(2000), le32(items.length + 32), le32(1), le32(0), new Uint8Array(8));
    const src = cat(AUDIO, items, foot, 'TAG', new Uint8Array(125));
    expect(E.inspectFileBytes(src, 'a.mp3', '').extras).toContain('APE');
    expect(run(src, 'a.mp3')).toEqual(AUDIO);
  });

  it('reads old v2.2 and unsynchronised tags, so that editing does not lose them', () => {
    const f22 = (id: string, d: Uint8Array) => cat(id, be32(d.length).slice(1), d);
    const b22 = cat(f22('TT2', cat([0], 'Titre')), f22('PIC', cat([0], 'PNG', [3, 0], [0x89], 'PNGx')));
    const old = E.inspectFileBytes(cat('ID3', [2, 0, 0], [0, 0, 0, b22.length], b22, AUDIO), 'a.mp3', '');
    expect(old.meta.title).toBe('Titre');
    expect(old.cover.mime).toBe('image/png');
    const frame = cat('TIT2', be32(5), [0, 0, 1, 0xff, 0xfe, 0x41, 0]);
    const unsync = cat(frame.slice(0, 12), [0], frame.slice(12));
    const i = E.inspectFileBytes(cat('ID3', [3, 0, 0x80], [0, 0, 0, unsync.length], unsync, AUDIO), 'a.mp3', '');
    expect(i.meta.title).toBe('A');
  });

  it('keeps the full release date', () => {
    const out = run(AUDIO, 'a.mp3', 'edit', { year: '2024-05-12' });
    expect(E.inspectFileBytes(out, 'a.mp3', '').meta.year).toBe('2024-05-12');
  });

  it('keeps the sound of a WAV whose size was never written, and drops bext', () => {
    const src = cat('RIFF', le32(0), 'WAVE', 'fmt ', le32(2), [1, 0], 'bext', le32(6), 'auteur', 'data', le32(0xffffffff), 'LESON!');
    const out = run(src, 'a.wav');
    expect(text(out)).toContain('data' + text(cat(le32(6))) + 'LESON!');
    expect(text(out)).not.toContain('auteur');
  });
});

it('removes the position of a phone video in place, and refuses when a sensor track is left', () => {
  const full = (...p: any[]) => cat([0, 0, 0, 0], ...p), key = (n: string) => cat(be32(8 + n.length), 'mdta', n);
  const item = (n: number, v: string) => cat(be32(24 + v.length), be32(n), box('data', be32(1), be32(0), v));
  const moov = (extra: any = []) => box('moov', box('mvhd', full(be32(9), be32(9), new Uint8Array(12))), extra,
    box('meta', box('hdlr', full(be32(0), 'mdta', new Uint8Array(13))), box('keys', full(be32(2), key('com.apple.quicktime.location.ISO6709'), key('com.apple.quicktime.model'))),
      box('ilst', item(1, '+48.8566+002.3522/'), item(2, 'iPhone 16'))),
    box('udta', box('\xa9xyz', [0, 18, 0x15, 0xc7], '+48.8566+002.3522/')));
  const src = cat(box('ftyp', 'qt  ', be32(0)), moov(), box('mdat', 'IMAGES'));
  expect(E.inspectFileBytes(src, 'a.mov', '').meta.gpsLat).toBe('48.856600');
  const out = run(src, 'a.mov', 'gps');
  expect(out.length).toBe(src.length);
  expect(E.inspectFileBytes(out, 'a.mov', '').meta).toEqual({ model: 'iPhone 16' });
  expect(text(out)).toContain('IMAGES');
  expect(text(out)).not.toContain('48.8566');
  const track = box('trak', box('mdia', box('hdlr', full(be32(0), 'meta', new Uint8Array(12)))));
  expect(() => run(cat(box('ftyp', 'qt  ', be32(0)), moov(track), box('mdat', 'x')), 'a.mov', 'gps')).toThrow(/Tout effacer/);
});

describe('screen', () => {
  let root: HTMLElement, toasts: string[], names: string[], blobs: Blob[], answer: boolean, add: (f: any[]) => Promise<void>;
  const $ = (s: string) => root.querySelector(s) as any;
  const file = (b: Uint8Array, name: string) => ({ name, size: b.length, type: '', arrayBuffer: async () => b.slice().buffer });
  const settle = () => new Promise((r) => setTimeout(r, 120));
  beforeEach(() => {
    toasts = []; names = []; blobs = []; answer = true;
    URL.createObjectURL = () => 'blob:x';
    URL.revokeObjectURL = () => {};
    root = document.createElement('div');
    W.confirm = vi.fn(async () => true); // asynchronous, as in the desktop app
    W.renderExifStudio(root, {
      $: (s: string) => root.querySelector(s), $$: (s: string) => [...root.querySelectorAll(s)], showToast: (m: string) => toasts.push(m),
      downloadBlob: async (b: Blob, n: string) => { names.push(n); blobs.push(b); return answer; }, incrementProcessed: () => {}, bindDropzone: (_z: any, _i: any, cb: any) => { add = cb; }
    });
  });

  it('hides the form for a format that cannot be edited', async () => {
    await add([file(cat('GIF89a', [1, 0, 1, 0, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 0, 0x3b]), 'a.gif')]);
    $('#exModeEdit').click();
    expect($('#exEditForm').style.display).toBe('none');
    expect($('#exNoEdit').style.display).toBe('block');
  });

  it('asks for the folder once and never writes over a file', async () => {
    const disk = new Set(['C:\\S\\photo-1.jpg']), asked: string[] = [];
    W.__TAURI_INTERNALS__ = { invoke: async (cmd: string, a: any) => {
      asked.push(cmd);
      if (cmd === 'plugin:dialog|open') return 'C:\\S';
      if (cmd === 'fs_hash_file') { if (!disk.has(a.filePath)) throw new Error('absent'); return {}; }
      disk.add(a.filePath); return 1;
    } };
    try {
      root.innerHTML = '';
      W.renderExifStudio(root, { $: (s: string) => root.querySelector(s), $$: () => [], showToast: (m: string) => toasts.push(m), downloadBlob: async () => { throw new Error('dialog'); }, incrementProcessed: () => {}, bindDropzone: (_z: any, _i: any, cb: any) => { add = cb; } });
      await add([file(jpeg(), 'a.jpg'), file(jpeg(), 'b.jpg')]);
      $('#exCleanEachBtn').click();
      await settle();
    } finally { delete W.__TAURI_INTERNALS__; }
    expect(asked.filter((c) => c.startsWith('plugin'))).toHaveLength(1);
    expect([...disk]).toEqual(['C:\\S\\photo-1.jpg', 'C:\\S\\photo-1 (2).jpg', 'C:\\S\\photo-2.jpg']);
    expect(toasts.pop()).toMatch(/^2 fichier/);
  });

  it('opens the photo sent by the photo app', async () => {
    W.__TOOLITYY_PHOTO__ = { tab: 'exif', file: file(jpeg(), 'envoyee.jpg') };
    window.dispatchEvent(new CustomEvent('toolityy:photo'));
    await settle();
    expect(root.textContent).toContain('envoyee.jpg');
    expect(W.__TOOLITYY_PHOTO__).toBeNull();
  });

  it('announces success only when the file was saved', async () => {
    answer = false;
    await add([file(jpeg(), 'a.jpg'), file(jpeg(), 'b.jpg')]);
    toasts.length = 0;
    $('[data-act="dl"]').click();
    await settle();
    expect(toasts).toEqual([]);
    names.length = 0;
    $('#exCleanEachBtn').click();
    await settle();
    expect(names).toEqual(['photo-1.jpg']); // no dialog for each remaining file
    expect(toasts.pop()).toMatch(/^0 fichier\(s\) sur 2/);
  });

  it('keeps both files of the same name in the archive', async () => {
    await add([file(jpeg(), 'IMG_1.jpg'), file(jpeg(), 'IMG_1.jpg')]);
    $('#exNeutralName').checked = false;
    $('#exCleanZipBtn').click();
    await settle();
    const buf = await new Promise((r) => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsArrayBuffer(blobs[0]); });
    expect(Object.keys((await W.JSZip.loadAsync(buf)).files)).toEqual(['IMG_1-clean.jpg', 'IMG_1-clean (2).jpg']);
  });

  it('asks before overwriting the tags of every file, and obeys "Cancel"', async () => {
    W.confirm = vi.fn(async () => false);
    await add([file(jpeg(), 'a.jpg'), file(jpeg(), 'b.jpg')]);
    $('#exModeEdit').click();
    $('#exSaveAllBtn').click();
    await settle();
    expect(W.confirm).toHaveBeenCalledOnce();
    expect(names).toEqual([]);
  });

  it('reports an invalid date or position instead of dropping it', async () => {
    await add([file(jpeg(), 'a.jpg')]);
    $('#exModeEdit').click();
    $('#exFGpsLat').value = '148';
    $('#exSaveOneBtn').click();
    expect(toasts.pop()).toMatch(/GPS invalide/);
    $('#exFGpsLat').value = '48,5';
    $('#exFDate').value = 'hier';
    $('#exSaveOneBtn').click();
    expect(toasts.pop()).toMatch(/Date invalide/);
    expect(names).toEqual([]);
  });

  it('shows hidden data instead of calling the file clean', async () => {
    await add([file(cat([0xff, 0xd8], seg(0xeb, 'jumb'), SCAN, [0xff, 0xd9]), 'a.jpg')]);
    expect($('#exFileList').textContent).not.toContain('Vierge');
    expect($('#exMetaDump').textContent).toContain('C2PA');
  });
});
