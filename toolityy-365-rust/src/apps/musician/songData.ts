/** What the musician saves for each song. Kept in the application data, never in the music file. */
import type { ChordSpan, KeyEstimate } from './analysis';

export interface SavedLoop { id: string; name: string; a: number; b: number; speed?: number }
export interface Marker { id: string; name: string; t: number }
export interface Grid { bpm: number; first: number; beats?: number[]; confidence: number; manual?: boolean }
export interface SongData {
  v: 1; path: string; size: number;
  loops: SavedLoop[]; markers: Marker[]; notes: string;
  /** null = not analysed or nothing found. */
  grid: Grid | null; bar: number; key: (KeyEstimate & { manual?: boolean }) | null; chords: ChordSpan[]; chordsEdited: boolean; tuning: number;
  analysed: boolean; speed: number; semis: number; cents: number; capo: number;
}
export interface MusicianStore { get<T>(key: string, fallback: T): Promise<T>; set(key: string, value: unknown): Promise<unknown> }

const num = (v: unknown, d: number, a: number, b: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(a, Math.min(b, v)) : d);
const str = (v: unknown, n: number) => String(v ?? '').slice(0, n);
export const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

export function emptySong(path: string, size: number): SongData {
  return { v: 1, path, size, loops: [], markers: [], notes: '', grid: null, bar: 4, key: null, chords: [], chordsEdited: false, tuning: 0, analysed: false, speed: 1, semis: 0, cents: 0, capo: 0 };
}

/** Rebuilds the data from the file on disk: unknown or damaged values take their default. */
export function cleanSong(d: any, path: string, size: number): SongData {
  const e = emptySong(path, size);
  if (!d || typeof d !== 'object') return e;
  const list = (x: unknown) => (Array.isArray(x) ? x.filter((i) => i && typeof i === 'object') : []) as any[];
  const T = 1e6;
  return {
    ...e,
    loops: list(d.loops).slice(0, 200).map((l) => ({ id: str(l.id, 40) || newId(), name: str(l.name, 80), a: num(l.a, 0, 0, T), b: num(l.b, 0, 0, T), ...(typeof l.speed === 'number' ? { speed: num(l.speed, 1, 0.25, 2) } : {}) })).filter((l) => l.b > l.a),
    markers: list(d.markers).slice(0, 500).map((m) => ({ id: str(m.id, 40) || newId(), name: str(m.name, 80), t: num(m.t, 0, 0, T) })).sort((a, b) => a.t - b.t),
    notes: str(d.notes, 50000),
    grid: d.grid && num(d.grid.bpm, 0, 0, 400) >= 20 ? { bpm: num(d.grid.bpm, 120, 20, 400), first: num(d.grid.first, 0, 0, T), confidence: num(d.grid.confidence, 0, 0, 1), manual: Boolean(d.grid.manual), ...(Array.isArray(d.grid.beats) ? { beats: d.grid.beats.filter((x: unknown) => Number.isFinite(x)).sort((a: number, b: number) => a - b) } : {}) } : null,
    bar: Math.round(num(d.bar, 4, 1, 12)),
    key: d.key && Number.isInteger(d.key.root) ? { root: num(d.key.root, 0, 0, 11), minor: Boolean(d.key.minor), confidence: num(d.key.confidence, 0, 0, 1), manual: Boolean(d.key.manual) } : null,
    chords: list(d.chords).slice(0, 5000).map((c) => ({ t: num(c.t, 0, 0, T), end: num(c.end, 0, 0, T), root: Math.round(num(c.root, -1, -1, 11)), q: str(c.q, 6) })).filter((c) => c.end > c.t),
    chordsEdited: Boolean(d.chordsEdited), tuning: num(d.tuning, 0, -50, 50), analysed: Boolean(d.analysed),
    speed: num(d.speed, 1, 0.25, 2), semis: Math.round(num(d.semis, 0, -12, 12)), cents: Math.round(num(d.cents, 0, -120, 120)), capo: Math.round(num(d.capo, 0, 0, 11))
  };
}

const norm = (p: string) => p.replace(/\//g, '\\').toLowerCase();

/**
 * One small file per song, named after its content. A second list links paths to names:
 * the work is found again when the file was moved, and also when its tags were edited.
 */
export class SongLibrary {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private store: MusicianStore) {}

  async load(path: string, size: number, print: string): Promise<SongData> {
    const own = await this.store.get<unknown>(`musician_song_${print}`, null);
    if (own) return cleanSong(own, path, size);
    const index = await this.store.get<Record<string, string>>('musician_index', {}), other = index?.[norm(path)];
    return cleanSong(other && other !== print ? await this.store.get<unknown>(`musician_song_${other}`, null) : null, path, size);
  }

  /** Writes follow one another, so the last state always wins. */
  save(print: string, d: SongData): Promise<void> {
    const copy = JSON.parse(JSON.stringify(d)) as SongData;
    const job = this.queue.catch(() => {}).then(async () => {
      await this.store.set(`musician_song_${print}`, copy);
      const index = await this.store.get<Record<string, string>>('musician_index', {}), map = index && typeof index === 'object' ? index : {};
      if (map[norm(copy.path)] !== print) { map[norm(copy.path)] = print; await this.store.set('musician_index', map); }
    });
    this.queue = job;
    return job;
  }
}

/** Waveforms already computed, in the browser database; the oldest leave first. */
const DB = 'toolityy-musician', LIMIT = 24e6;
function db(): Promise<IDBDatabase> {
  return new Promise((ok, no) => { const r = indexedDB.open(DB, 1); r.onupgradeneeded = () => r.result.createObjectStore('peaks', { keyPath: 'id' }); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
}
export async function readPeaks(id: string): Promise<Int8Array | null> {
  try {
    const d = await db();
    return await new Promise((ok) => { const s = d.transaction('peaks', 'readwrite').objectStore('peaks'), r = s.get(id); r.onsuccess = () => { if (r.result) s.put({ ...r.result, used: Date.now() }); ok(r.result?.peaks || null); d.close(); }; r.onerror = () => { ok(null); d.close(); }; });
  } catch { return null; }
}
export async function writePeaks(id: string, peaks: Int8Array): Promise<void> {
  try {
    const d = await db(), s = d.transaction('peaks', 'readwrite').objectStore('peaks');
    s.put({ id, peaks, used: Date.now() });
    const r = s.getAll();
    r.onsuccess = () => {
      const all = (r.result as { id: string; peaks: Int8Array; used: number }[]).sort((a, b) => b.used - a.used);
      let sum = 0;
      for (const x of all) { sum += x.peaks.length; if (sum > LIMIT && x.id !== id) s.delete(x.id); }
      d.close();
    };
  } catch { /* the waveform is simply computed again next time */ }
}