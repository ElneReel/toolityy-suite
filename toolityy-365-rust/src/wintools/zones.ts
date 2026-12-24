/** Shapes of the zone editor. A zone is [left, top, right, bottom] in 1/10000 of the screen. */
export type Zone = [number, number, number, number];
export const FULL = 10000;
export const MIN = 400;
export const MAX_ZONES = 40;

/** Cuts a tile in two equal parts. Null when it would be too small. */
export function split(zones: Zone[], i: number, side: 'x' | 'y'): Zone[] | null {
  const z = zones[i];
  if (!z || zones.length >= MAX_ZONES) return null;
  const a = side === 'x' ? 0 : 1, mid = Math.round((z[a] + z[a + 2]) / 2);
  if (z[a + 2] - z[a] < MIN * 2) return null;
  const one = [...z] as Zone, two = [...z] as Zone;
  one[a + 2] = mid;
  two[a] = mid;
  return [...zones.slice(0, i), one, two, ...zones.slice(i + 1)];
}

const cross = (a: Zone, b: Zone) => Math.max(a[0], b[0]) < Math.min(a[2], b[2]) && Math.max(a[1], b[1]) < Math.min(a[3], b[3]);
const union = (a: Zone, b: Zone): Zone => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];

/** Joins tiles, with every other one needed to get a rectangle. */
export function merge(zones: Zone[], pick: number[]): Zone[] {
  const chosen = new Set(pick.filter((i) => zones[i]));
  if (chosen.size < 2) return zones;
  let box = [...chosen].map((i) => zones[i]).reduce(union);
  for (let grown = true; grown;) {
    grown = false;
    zones.forEach((z, i) => { if (!chosen.has(i) && cross(z, box)) { chosen.add(i); box = union(box, z); grown = true; } });
  }
  const at = Math.min(...chosen);
  return zones.flatMap((z, i) => (i === at ? [box] : chosen.has(i) ? [] : [z]));
}

/** A line between tiles that moves in one piece. */
export interface Divider { axis: 'x' | 'y'; at: number; from: number; to: number; before: number[]; after: number[]; min: number; max: number }

export function dividers(zones: Zone[]): Divider[] {
  const out: Divider[] = [];
  for (const axis of ['x', 'y'] as const) {
    const a = axis === 'x' ? 0 : 1, o = 1 - a;
    const lines = [...new Set(zones.map((z) => z[a]))].filter((v) => v > 0).sort((p, q) => p - q);
    for (const at of lines) {
      const before = zones.flatMap((z, i) => (z[a + 2] === at ? [i] : [])), after = zones.flatMap((z, i) => (z[a] === at ? [i] : []));
      const left = new Set([...before, ...after]);
      while (left.size) {
        const group = [[...left][0]];
        left.delete(group[0]);
        // Tiles face to face on both sides of the line move together.
        for (const i of group) for (const j of [...left]) {
          if (before.includes(i) !== before.includes(j) && Math.max(zones[i][o], zones[j][o]) < Math.min(zones[i][o + 2], zones[j][o + 2])) { group.push(j); left.delete(j); }
        }
        const b = group.filter((i) => before.includes(i)), f = group.filter((i) => after.includes(i));
        if (!b.length || !f.length) continue;
        out.push({
          axis, at, before: b, after: f,
          from: Math.min(...group.map((i) => zones[i][o])), to: Math.max(...group.map((i) => zones[i][o + 2])),
          min: Math.max(...b.map((i) => zones[i][a])) + MIN, max: Math.min(...f.map((i) => zones[i][a + 2])) - MIN
        });
      }
    }
  }
  return out;
}

/** Moves a line; it sticks to the other lines that are close. */
export function slide(zones: Zone[], d: Divider, to: number, stick = 80): Zone[] {
  if (d.max < d.min) return zones;
  const a = d.axis === 'x' ? 0 : 1;
  const others = zones.flatMap((z, i) => [...(d.after.includes(i) ? [] : [z[a]]), ...(d.before.includes(i) ? [] : [z[a + 2]])]);
  const near = others.filter((v) => Math.abs(v - to) <= stick).sort((p, q) => Math.abs(p - to) - Math.abs(q - to))[0];
  const at = Math.round(Math.min(d.max, Math.max(d.min, near ?? to)));
  return zones.map((z, i) => {
    const n = [...z] as Zone;
    if (d.before.includes(i)) n[a + 2] = at;
    if (d.after.includes(i)) n[a] = at;
    return n;
  });
}

/** Moves or resizes a free zone and keeps it on the screen. */
export function drag(z: Zone, dx: number, dy: number, edge: string): Zone {
  const n = [...z] as Zone, lim = (v: number, a: number, b: number) => Math.round(Math.min(b, Math.max(a, v)));
  if (!edge) {
    n[0] = lim(z[0] + dx, 0, FULL - (z[2] - z[0]));
    n[1] = lim(z[1] + dy, 0, FULL - (z[3] - z[1]));
    n[2] = n[0] + z[2] - z[0];
    n[3] = n[1] + z[3] - z[1];
  }
  if (edge.includes('w')) n[0] = lim(z[0] + dx, 0, z[2] - MIN);
  if (edge.includes('e')) n[2] = lim(z[2] + dx, z[0] + MIN, FULL);
  if (edge.includes('n')) n[1] = lim(z[1] + dy, 0, z[3] - MIN);
  if (edge.includes('s')) n[3] = lim(z[3] + dy, z[1] + MIN, FULL);
  return n;
}
