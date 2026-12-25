import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null), convertFileSrc: (s: string) => s }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn(), save: vi.fn() }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }));

import { lineAt, parseLrc } from '../apps/lyrics';
import { groupTracks, moveItem } from '../apps/musicLibrary';
import { createWriter, pickMime } from '../apps/screenRecorder';
import { cleanCrop, cropRect, parseCube, rippleRemove, sampleCube } from '../apps/videoExtras';

describe('lyrics', () => {
  it('reads repeated times, offset, word times and ignores headers', () => {
    const l = parseLrc('[ti:Titre]\r\n[offset:+500]\r\n[00:10.50][01:00.5]Refrain\r\n[00:05]<00:05.10>Un <00:05.60>mot\r\n[00:07.250]\r\nsans temps');
    expect(l).toEqual([{ t: 4.5, text: 'Un mot' }, { t: 6.75, text: '' }, { t: 10, text: 'Refrain' }, { t: 60, text: 'Refrain' }]);
    expect([0, 4.5, 9, 1000].map((t) => lineAt(l, t))).toEqual([-1, 0, 1, 3]);
    expect(parseLrc('')).toEqual([]);
  });
});

describe('music library', () => {
  it('groups by album in track order and keeps the current entry when moving', () => {
    const info = (title: string, album: string, track: number, artist = 'A') => ({ title, album, track, artist });
    const g = groupTracks([{ idx: 0, info: info('b', 'Un', 2) }, { idx: 1, info: info('x', '', 0) }, { idx: 2, info: info('a', 'un', 1, 'B') }], 'album');
    expect(g.map((x) => [x.title, x.idx])).toEqual([['Un', [2, 0]], ['Album inconnu', [1]]]);
    expect(g[0].sub).toBe('Artistes variés · 2 pistes');
    expect(moveItem(['a', 'b', 'c'], 0, 2, 0)).toEqual({ list: ['b', 'c', 'a'], current: 2 });
    expect(moveItem(['a', 'b', 'c'], 2, 0, 1)).toEqual({ list: ['c', 'a', 'b'], current: 2 });
  });
});

describe('video extras', () => {
  it('crops, closes the gap on the same track only, and reads a .cube filter', () => {
    expect(cleanCrop({ l: 0, t: 0 })).toBeUndefined();
    expect(cropRect(200, 100, cleanCrop({ l: 10, t: 20, r: 40, b: 0 }))).toEqual({ x: 20, y: 20, w: 100, h: 80 });
    const c = (id: string, track: string, startSec: number, durationSec: number) => ({ id, track, startSec, durationSec });
    const left = rippleRemove([c('a', 'V1', 0, 2), c('b', 'V1', 2, 3), c('c', 'V1', 5, 1), c('d', 'A1', 5, 1)], 'b');
    expect(left.map((x) => [x.id, x.startSec])).toEqual([['a', 0], ['c', 2], ['d', 5]]);
    const rows = [0, 1].flatMap((b) => [0, 1].flatMap((g) => [0, 1].map((r) => `${1 - r} ${g} ${b}`)));
    const lut = parseCube(`TITLE "Inverse"\nLUT_3D_SIZE 2\n${rows.join('\n')}`);
    expect(sampleCube(lut, 255, 0, 255).map(Math.round)).toEqual([0, 0, 255]);
    expect(() => parseCube('LUT_3D_SIZE 2\n0 0 0')).toThrow();
  });
});

describe('screen recorder', () => {
  it('chooses a format that can follow a window, and writes the pieces in order', async () => {
    expect(pickMime('monitor', () => true).ext).toBe('mkv');
    expect(pickMime('window', () => true)).toEqual({ mime: 'video/webm;codecs=vp8,opus', ext: 'webm' });
    const got: number[] = [], errors: unknown[] = [];
    const w = createWriter(async (b) => { if (b[0] === 3) throw new Error('plein'); await new Promise((r) => setTimeout(r, 5 - b[0])); got.push(b[0]); }, (e) => errors.push(e));
    [1, 2, 3, 4].forEach((n) => w.push(new Blob([new Uint8Array([n])])));
    await new Promise((r) => setTimeout(r, 60));
    expect(got).toEqual([1, 2]);
    expect(errors).toHaveLength(1);
  });
});
