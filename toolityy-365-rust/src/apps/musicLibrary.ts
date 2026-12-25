import { rustApi } from '../api/tauriBridge';

export interface LibraryItem { path: string; name: string; ext: string; size: number }
export interface NamedList { id: string; name: string; items: LibraryItem[] }
export interface TrackInfo { title: string; artist: string; album: string; track: number }
export interface TrackGroup { key: string; title: string; sub: string; idx: number[] }

const KEY = 'music_playlists';

/** Named playlists. Each change starts from what is stored: another window may have changed it. */
export const playlistStore = {
  list: async (): Promise<NamedList[]> => {
    const raw = await rustApi.storeGet<NamedList[]>(KEY, []);
    return Array.isArray(raw) ? raw.filter((l) => l && typeof l.name === 'string' && Array.isArray(l.items)) : [];
  },
  /** Same name: replaces that list. */
  save: async (name: string, items: LibraryItem[]): Promise<NamedList[]> => {
    const all = await playlistStore.list();
    const old = all.find((l) => l.name.toLowerCase() === name.toLowerCase());
    if (old) { old.items = items; old.name = name; } else all.push({ id: Math.random().toString(36).slice(2), name, items });
    all.sort((a, b) => a.name.localeCompare(b.name, 'fr', { numeric: true, sensitivity: 'base' }));
    await rustApi.storeSet(KEY, all);
    return all;
  },
  remove: async (id: string): Promise<NamedList[]> => {
    const all = (await playlistStore.list()).filter((l) => l.id !== id);
    await rustApi.storeSet(KEY, all);
    return all;
  }
};

/** Tracks grouped by artist or by album; `idx` are positions in the list. */
export function groupTracks(items: { idx: number; info: TrackInfo }[], by: 'artist' | 'album'): TrackGroup[] {
  const cmp = (a: string, b: string) => a.localeCompare(b, 'fr', { numeric: true, sensitivity: 'base' });
  const groups = new Map<string, { title: string; artists: Set<string>; list: { idx: number; info: TrackInfo }[] }>();
  for (const it of items) {
    const title = by === 'artist' ? it.info.artist : it.info.album;
    const key = title.trim().toLowerCase();
    const g = groups.get(key) || { title: title.trim(), artists: new Set<string>(), list: [] };
    if (it.info.artist) g.artists.add(it.info.artist);
    g.list.push(it);
    groups.set(key, g);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (!a ? 1 : !b ? -1 : cmp(a, b))) // unknown at the end
    .map(([key, g]) => {
      g.list.sort((a, b) => (by === 'artist' ? cmp(a.info.album, b.info.album) : 0) || (a.info.track || 1e6) - (b.info.track || 1e6) || a.idx - b.idx);
      const n = `${g.list.length} piste${g.list.length > 1 ? 's' : ''}`;
      const who = g.artists.size === 1 ? [...g.artists][0] : g.artists.size ? 'Artistes variés' : '';
      return { key, title: g.title || (by === 'artist' ? 'Artiste inconnu' : 'Album inconnu'), sub: by === 'album' && key && who ? `${who} · ${n}` : n, idx: g.list.map((x) => x.idx) };
    });
}

/** Moves an entry and tells where the current one ends up. */
export function moveItem<T>(list: T[], from: number, to: number, current: number): { list: T[]; current: number } {
  const out = [...list];
  const cur = list[current];
  out.splice(to, 0, ...out.splice(from, 1));
  return { list: out, current: current < 0 ? current : out.indexOf(cur) };
}
