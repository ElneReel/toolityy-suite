import { describe, expect, it } from 'vitest';
import { CHUNK_FRAMES } from './renderer';
import { cleanSong, SongLibrary } from './songData';
import { assign, cleanKeys, commandFor, defaultKeys, keyId } from './shortcuts';
import { crc8, fingerprint, flacFrame, mp3Frame, openSource, type Reader } from './source';
import { toStudio } from './studio';
import { wavHeader } from './exporter';

const reader = (b: Uint8Array): Reader => async (a, z) => b.slice(a, Math.min(z, b.length));

describe('données par morceau', () => {
  const memory = () => { const m: Record<string, any> = {}; return { m, store: { get: async <T,>(k: string, d: T) => (k in m ? structuredClone(m[k]) : d), set: async (k: string, v: unknown) => { m[k] = structuredClone(v); } } }; };

  it('retrouve le travail après un déplacement ou un changement de tags', async () => {
    const { store } = memory(), lib = new SongLibrary(store), a = cleanSong(null, 'C:\\Musique\\a.mp3', 10);
    a.loops.push({ id: '1', name: 'Solo', a: 1, b: 2 });
    await lib.save('P1', a);
    expect((await lib.load('D:\\ailleurs\\b.mp3', 10, 'P1')).loops[0].name).toBe('Solo');
    expect((await lib.load('c:/musique/A.mp3', 12, 'P2')).loops[0].name).toBe('Solo');
    expect((await lib.load('C:\\autre.mp3', 12, 'P3')).loops).toEqual([]);
  });
  it('remplace les valeurs abîmées par des valeurs sûres', () => {
    const d = cleanSong({ loops: [{ a: 5, b: 1 }, 3, { name: 'ok', a: 1, b: 3, speed: 99 }], grid: { bpm: 'x' }, markers: 'non', speed: NaN, key: { root: 99 }, chords: [{ t: 0, end: 1, root: 40, q: 'm' }] }, 'p', 1);
    expect(d.loops).toHaveLength(1); expect(d.loops[0].speed).toBe(2);
    expect([d.grid, d.markers, d.speed, d.key!.root, d.chords[0].root]).toEqual([null, [], 1, 11, 11]);
  });
  it('distingue deux fichiers de même taille', async () => {
    const a = new Uint8Array(200000).fill(7), b = a.slice(); b[199999] = 8;
    expect(await fingerprint(a.length, reader(a))).not.toBe(await fingerprint(b.length, reader(b)));
    expect(await fingerprint(a.length, reader(a))).toBe(await fingerprint(a.length, reader(a.slice())));
  });
});

describe('lecture des fichiers par morceaux', () => {
  it('lit un WAV sans jamais demander plus d’un morceau', async () => {
    const frames = CHUNK_FRAMES + 1000, b = new Uint8Array(44 + frames * 4), v = new DataView(b.buffer);
    b.set(wavHeader(frames * 4, 48000));
    for (let i = 0; i < frames; i++) { v.setInt16(44 + i * 4, i % 30000, true); v.setInt16(46 + i * 4, -(i % 30000), true); }
    let most = 0;
    const s = await openSource(b.length, async (x, y) => { most = Math.max(most, y - x); return b.slice(x, y); }, 0);
    expect(s.info).toEqual({ sampleRate: 48000, frames, channels: 2 });
    const c = await s.chunk(1);
    expect(c[0].length).toBe(1000);
    expect(Math.round(c[1][999] * 32768)).toBe(-((CHUNK_FRAMES + 999) % 30000));
    expect(most).toBeLessThanOrEqual(CHUNK_FRAMES * 4);
  });
  it('reconnaît les trames MP3 et FLAC, et refuse les fausses', () => {
    expect(mp3Frame(Uint8Array.of(0xff, 0xfb, 0x90, 0x00), 0)).toEqual({ len: 417, rate: 44100, n: 1152, ch: 2 });
    expect(mp3Frame(Uint8Array.of(0xff, 0xff, 0xff, 0xff), 0)).toBeNull();
    const h = new Uint8Array(24); h.set([0xff, 0xf8, 0xc9, 0x18, 0x00]); h[5] = crc8(h, 0, 5);
    expect(flacFrame(h, 0, 4096)).toBe(4096);
    h[5] ^= 1; expect(flacFrame(h, 0, 4096)).toBe(0);
  });
  it('explique pourquoi un très long fichier non découpable est refusé', async () => {
    const b = new Uint8Array(5000); b.set([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]);
    await expect(openSource(b.length, reader(b), 3600, async () => { throw new Error('décodé'); })).rejects.toThrow('25 minutes');
  });
});

describe('raccourcis et envoi au studio', () => {
  it('accepte une pédale et déplace une touche déjà prise', () => {
    const k = defaultKeys();
    expect(commandFor(k, keyId({ code: 'PageDown', key: 'PageDown', shiftKey: false }))).toBe('play');
    expect(commandFor(k, keyId({ code: 'Comma', key: '?', shiftKey: true }))).toBe('bLeft');
    expect(assign(k, 'nextMark', 'PageDown')).toBe('play');
    expect(commandFor(k, 'PageDown')).toBe('nextMark'); expect(k.play).toEqual(['Space']);
    expect(cleanKeys({ play: 3, tap: ['KeyP', 5] }).tap).toEqual(['KeyP']);
    const all = Object.values(defaultKeys()).flat();
    expect(new Set(all).size).toBe(all.length);
  });
  it('convertit temps, tempo et tonalité dans le passage envoyé', () => {
    const m = toStudio({ name: 'x', audio: new Blob(), from: 10, to: 18, speed: 0.5, semis: 2, bpm: 120, first: 0.5, bar: 4, key: { root: 11, minor: true }, markers: [{ name: 'Refrain', t: 12 }, { name: 'Fin', t: 30 }], chords: [{ t: 9, end: 11, name: 'C' }], loop: true });
    expect([m.bpm, m.duration, m.firstBeat]).toEqual([60, 16, 1]);
    expect(m.key).toEqual({ root: 1, scale: 'minor' });
    expect(m.markers).toEqual([{ name: 'Refrain', time: 4 }]);
    expect(m.chords).toEqual([{ time: 0, end: 2, name: 'C' }]);
  });
});
