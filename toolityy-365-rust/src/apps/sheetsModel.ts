/** What a sheet holds besides its cells, as read and written by the Rust side
 *  (xlsx_extras.rs), and the calculations of the page that need no screen. */

export interface CondRule { range: string; kind: string; a: string; b: string; fill: string; font: string; src: number | null }
export interface ListRule { range: string; source: string; src: number | null }
export interface SheetFilter { range: string; keep: Record<string, string[]>; other: boolean }
export interface ChartSeries { name: string; cat: string; val: string }
export interface SheetChart { kind: string; title: string; series: ChartSeries[]; place: [number, number]; src: string | null }
export interface Pivot { sheet: string; range: string; rows: string[]; cols: string[]; value: string; how: string }
export interface Extras {
  freeze: [number, number];
  rules: CondRule[];
  lists: ListRule[];
  filter: SheetFilter | null;
  hidden: number[];
  charts: SheetChart[];
  pivot: Pivot | null;
  removed: { rules: number[]; lists: number[]; charts: string[] };
}

export interface Sheet {
  name: string;
  cells: Record<string, string>;
  formats?: Record<string, string>;
  merges?: string[];
  widths?: [number, number, number][];
  /** Part of the opened file; none for a sheet added here. */
  origin?: string | null;
  /** Formulas that the app cannot calculate: [formula, last result of Excel]. */
  cached?: Record<string, [string, string]>;
  locked?: string[];
  concealed?: boolean;
  extras?: Extras;
}

export interface Box { r1: number; c1: number; r2: number; c2: number }
/** Calculated sheet: texts shown, numbers, and serial numbers of the dates. */
export interface Values { text: Record<string, string>; num: Record<string, number>; dates: Record<string, number> }

export const emptyExtras = (): Extras => ({ freeze: [0, 0], rules: [], lists: [], filter: null, hidden: [], charts: [], pivot: null, removed: { rules: [], lists: [], charts: [] } });

export function idxToCol(c: number): string {
  let s = '';
  for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

export function splitRef(key: string): { col: number; row: number } | null {
  const m = key.match(/^([A-Z]+)(\d+)$/);
  if (!m) return null;
  let col = 0;
  for (const ch of m[1]) col = col * 26 + ch.charCodeAt(0) - 64;
  return { col: col - 1, row: parseInt(m[2], 10) };
}

/** "B2:D9" or "B2", with or without "$". Rows from 1, columns from 0. */
export function toBox(ref: string): Box | null {
  const [a, b] = ref.trim().toUpperCase().replace(/\$/g, '').split(':');
  const x = splitRef(a), y = splitRef(b ?? a);
  if (!x || !y || !x.row || !y.row || Math.max(x.row, y.row) > 1048576 || Math.max(x.col, y.col) > 16383) return null;
  return { r1: Math.min(x.row, y.row), c1: Math.min(x.col, y.col), r2: Math.max(x.row, y.row), c2: Math.max(x.col, y.col) };
}
export const boxText = (b: Box) => {
  const a = `${idxToCol(b.c1)}${b.r1}`, z = `${idxToCol(b.c2)}${b.r2}`;
  return a === z ? a : `${a}:${z}`;
};
export const inBox = (b: Box, row: number, col: number) => row >= b.r1 && row <= b.r2 && col >= b.c1 && col <= b.c2;
export const meets = (a: Box, b: Box) => a.r1 <= b.r2 && b.r1 <= a.r2 && a.c1 <= b.c2 && b.c1 <= a.c2;
/** A rule may cover several areas: "A1:A9 C1:C9". */
export const toBoxes = (refs: string) => refs.split(/\s+/).map(toBox).filter((b): b is Box => !!b);

const quote = (name: string) => `'${name.replace(/'/g, "''")}'`;
export const absRef = (sheet: string, b: Box) => {
  const a = `$${idxToCol(b.c1)}$${b.r1}`, z = `$${idxToCol(b.c2)}$${b.r2}`;
  return `${quote(sheet)}!${a === z ? a : `${a}:${z}`}`;
};
export function splitSheetRef(ref: string): { sheet: string; box: Box } | null {
  const m = ref.replace(/^=/, '').match(/^(?:'((?:[^']|'')+)'|([^!']+))!(.+)$/);
  const box = m && toBox(m[3]);
  return m && box ? { sheet: (m[1] ?? m[2]).replace(/''/g, "'"), box } : null;
}

/** Block of filled cells around a cell, as Excel guesses it. */
export function regionAround(cells: Record<string, string>, at: string): Box | null {
  const p = splitRef(at);
  if (!p) return null;
  const b: Box = { r1: p.row, c1: p.col, r2: p.row, c2: p.col };
  const full = (r1: number, c1: number, r2: number, c2: number) => {
    for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) if (cells[`${idxToCol(c)}${r}`]) return true;
    return false;
  };
  for (let moved = true; moved;) {
    moved = false;
    const [l, r] = [Math.max(0, b.c1 - 1), b.c2 + 1];
    if (full(b.r2 + 1, l, b.r2 + 1, r)) { b.r2++; moved = true; }
    if (b.r1 > 1 && full(b.r1 - 1, l, b.r1 - 1, r)) { b.r1--; moved = true; }
    if (full(Math.max(1, b.r1 - 1), r, b.r2 + 1, r)) { b.c2++; moved = true; }
    if (b.c1 > 0 && full(Math.max(1, b.r1 - 1), b.c1 - 1, b.r2 + 1, b.c1 - 1)) { b.c1--; moved = true; }
  }
  return b;
}

const collator = new Intl.Collator('fr', { sensitivity: 'base' });
const parseNum = (s: string) => { const t = s.trim().replace(/[\s\u00a0\u202f]/g, '').replace(',', '.'); return t !== '' && isFinite(Number(t)) ? Number(t) : null; };

/** Excel's order: numbers, texts, logical values, errors; blanks always last. */
export function compareCells(a: string, b: string, v: Values, down: boolean): number {
  const kind = (k: string) => {
    const t = v.text[k] ?? '';
    if (t === '') return 9;
    if (v.num[k] !== undefined || v.dates[k] !== undefined) return 0;
    return t.startsWith('#') ? 3 : /^(VRAI|FAUX)$/.test(t) ? 2 : 1;
  };
  const x = kind(a), y = kind(b);
  if (x === 9 || y === 9) return x === y ? 0 : x === 9 ? 1 : -1;
  const d = x !== y ? x - y : x === 0 ? (v.num[a] ?? v.dates[a]) - (v.num[b] ?? v.dates[b]) : collator.compare(v.text[a], v.text[b]);
  return down ? -d : d;
}

function mix(a: string, b: string, t: number): string {
  const p = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const x = p(a), y = p(b);
  return '#' + x.map((n, i) => Math.round(n + (y[i] - n) * t).toString(16).padStart(2, '0')).join('');
}

/** Colours of the cells that meet the conditional formats. */
export function condStyles(rules: CondRule[], v: Values): (key: string, row: number, col: number) => string {
  const ready = rules.filter((r) => r.kind !== 'other').map((r) => {
    const boxes = toBoxes(r.range);
    const nums: number[] = [];
    const seen = new Map<string, number>();
    if (['dup', 'top', 'bottom', 'above', 'below', 'scale'].includes(r.kind)) {
      for (const [k, t] of Object.entries(v.text)) {
        const p = splitRef(k);
        if (!p || t === '' || !boxes.some((b) => inBox(b, p.row, p.col))) continue;
        const n = v.num[k] ?? v.dates[k];
        if (n !== undefined) nums.push(n);
        seen.set(t.toLowerCase(), (seen.get(t.toLowerCase()) ?? 0) + 1);
      }
      nums.sort((a, b) => a - b);
    }
    const value = (raw: string): number | string | null => {
      if (!raw.startsWith('=')) return parseNum(raw) ?? raw.toLowerCase();
      // Only a fixed cell of the same sheet is followed.
      const m = raw.match(/^=\$([A-Z]+)\$(\d+)$/i);
      if (!m) return null;
      const k = m[1].toUpperCase() + m[2];
      return v.num[k] ?? v.dates[k] ?? (v.text[k] ?? '').toLowerCase();
    };
    return { r, boxes, nums, seen, a: value(r.a), b: value(r.b), mean: nums.reduce((x, y) => x + y, 0) / (nums.length || 1) };
  });
  return (key, row, col) => {
    let fill = '', font = '';
    for (const { r, boxes, nums, seen, a, b, mean } of ready) {
      if (!boxes.some((x) => inBox(x, row, col))) continue;
      const text = (v.text[key] ?? '').toLowerCase();
      const n = v.num[key] ?? v.dates[key];
      const cell: number | string = n ?? text;
      const same = typeof cell === typeof a;
      const order = (x: number | string, y: number | string) => (x > y ? 1 : x < y ? -1 : 0);
      let ok = false;
      switch (r.kind) {
        // Excel ranks every text after the numbers.
        case 'gt': ok = a !== null && text !== '' && (same ? order(cell, a) > 0 : typeof cell === 'string'); break;
        case 'ge': ok = a !== null && text !== '' && (same ? order(cell, a) >= 0 : typeof cell === 'string'); break;
        case 'lt': ok = a !== null && text !== '' && (same ? order(cell, a) < 0 : typeof cell === 'number'); break;
        case 'le': ok = a !== null && text !== '' && (same ? order(cell, a) <= 0 : typeof cell === 'number'); break;
        case 'eq': ok = a !== null && cell === a; break;
        case 'ne': ok = a !== null && cell !== a; break;
        case 'between': ok = typeof a === 'number' && typeof b === 'number' && n !== undefined && n >= Math.min(a, b) && n <= Math.max(a, b); break;
        case 'text': ok = r.a !== '' && text.includes(r.a.toLowerCase()); break;
        case 'dup': ok = text !== '' && (seen.get(text) ?? 0) > 1; break;
        case 'top': ok = n !== undefined && n >= nums[Math.max(0, nums.length - (Number(r.a) || 10))]; break;
        case 'bottom': ok = n !== undefined && n <= nums[Math.min(nums.length, Number(r.a) || 10) - 1]; break;
        case 'above': ok = n !== undefined && n > mean; break;
        case 'below': ok = n !== undefined && n < mean; break;
        case 'scale': {
          if (n === undefined || fill) break;
          const c = r.a.split(',');
          const [lo, hi] = [nums[0], nums[nums.length - 1]];
          const mid = nums.length % 2 ? nums[(nums.length - 1) / 2] : (nums[nums.length / 2 - 1] + nums[nums.length / 2]) / 2;
          const part = (x: number, y: number) => (y > x ? (n - x) / (y - x) : 0);
          fill = c.length < 3 ? mix(c[0], c[1], part(lo, hi)) : n <= mid ? mix(c[0], c[1], part(lo, mid)) : mix(c[1], c[2], part(mid, hi));
        }
      }
      if (ok) { fill ||= r.fill; font ||= r.font; }
    }
    // The fills come from the file: the text must stay readable in dark mode.
    return (fill ? `background:${fill};` : '') + (font || fill ? `color:${font || '#191919'};` : '');
  };
}

/** Rows of a filter that must be hidden. */
export function filteredRows(f: SheetFilter, shown: (key: string) => string): number[] {
  const b = toBox(f.range);
  const out: number[] = [];
  if (!b) return out;
  const cols = Object.entries(f.keep).map(([c, v]) => [idxToCol(b.c1 + Number(c)), new Set(v)] as const);
  for (let r = b.r1 + 1; r <= b.r2; r++) if (cols.some(([c, keep]) => !keep.has(shown(`${c}${r}`)))) out.push(r);
  return out;
}

/** Labels of the first row of a range. */
export function headers(b: Box, v: Values): string[] {
  const out: string[] = [];
  for (let c = b.c1; c <= b.c2; c++) {
    const t = (v.text[`${idxToCol(c)}${b.r1}`] ?? '').trim() || `Colonne ${idxToCol(c)}`;
    out.push(out.includes(t) ? `${t} (${idxToCol(c)})` : t);
  }
  return out;
}

export const PIVOT_HOW: Record<string, string> = { sum: 'Somme', count: 'Nombre', avg: 'Moyenne', min: 'Minimum', max: 'Maximum' };
export const numText = (n: number) => String(parseFloat(n.toPrecision(15))).replace('.', ',');
/** A text that would be read as a number, a date or a formula is marked. */
const asText = (s: string) => (/^[=+\-'\d(]|^\s|%$|€$/.test(s) || /^(vrai|faux)$/i.test(s) ? `'${s}` : s);

/** Cells of a summary table. Throws a message for the user. */
export function pivotCells(p: Pivot, v: Values): Record<string, string> {
  const b = toBox(p.range);
  if (!b || b.r2 <= b.r1) throw new Error('La plage doit contenir une ligne de titres et des données.');
  const names = headers(b, v);
  const col = (name: string) => {
    const i = names.indexOf(name);
    if (i < 0) throw new Error(`La colonne « ${name} » est introuvable dans les données.`);
    return idxToCol(b.c1 + i);
  };
  const rowCols = p.rows.map(col), colCols = p.cols.map(col), valCol = col(p.value);
  type Acc = { n: number; count: number; sum: number; min: number; max: number };
  const acc = new Map<string, Acc>();
  const rows = new Map<string, string[]>(), cols = new Map<string, string[]>();
  const order = new Map<string, number>();
  const add = (r: string, c: string, key: string) => {
    const id = `${r}\u0001${c}`;
    const a = acc.get(id) ?? { n: 0, count: 0, sum: 0, min: Infinity, max: -Infinity };
    if ((v.text[key] ?? '') !== '') a.count++;
    const x = v.num[key];
    if (x !== undefined) { a.n++; a.sum += x; a.min = Math.min(a.min, x); a.max = Math.max(a.max, x); }
    acc.set(id, a);
  };
  for (let r = b.r1 + 1; r <= b.r2; r++) {
    const label = (c: string) => {
      const k = `${c}${r}`, t = v.text[k] ?? '';
      if (v.num[k] !== undefined || v.dates[k] !== undefined) order.set(t, v.num[k] ?? v.dates[k]);
      return t || '(vide)';
    };
    if (![...rowCols, ...colCols, valCol].some((c) => v.text[`${c}${r}`])) continue;
    const rk = rowCols.map(label), ck = colCols.map(label);
    const [ri, ci] = [rk.join('\u0002'), ck.join('\u0002')];
    rows.set(ri, rk); cols.set(ci, ck);
    const key = `${valCol}${r}`;
    add(ri, ci, key); add(ri, '*', key); add('*', ci, key); add('*', '*', key);
  }
  if (!rows.size) throw new Error('Cette plage ne contient aucune donnée.');
  if (cols.size > 1000) throw new Error('Il y a trop de colonnes différentes : choisissez un autre champ en colonnes.');
  const cmp = (x: string[], y: string[]) => {
    for (let i = 0; i < x.length; i++) {
      const [m, n] = [order.get(x[i]), order.get(y[i])];
      const d = m !== undefined && n !== undefined ? m - n : m !== undefined ? -1 : n !== undefined ? 1 : collator.compare(x[i], y[i]);
      if (d) return d;
    }
    return 0;
  };
  const get = (r: string, c: string) => {
    const a = acc.get(`${r}\u0001${c}`);
    if (!a) return '';
    if (p.how === 'count') return String(a.count);
    if (!a.n) return '';
    return numText(p.how === 'avg' ? a.sum / a.n : p.how === 'min' ? a.min : p.how === 'max' ? a.max : a.sum);
  };
  const out: Record<string, string> = {};
  const put = (c: number, r: number, t: string) => { if (t !== '') out[`${idxToCol(c)}${r}`] = t; };
  const colList = [...cols].sort((x, y) => cmp(x[1], y[1]));
  const k = p.rows.length, title = `${PIVOT_HOW[p.how] ?? 'Somme'} de ${p.value}`;
  p.rows.forEach((n, i) => put(i, 1, asText(n)));
  if (p.cols.length) colList.forEach(([, c], i) => put(k + i, 1, asText(c.join(' - '))));
  const last = p.cols.length ? k + colList.length : k;
  put(last, 1, p.cols.length ? `Total (${title})` : title);
  let r = 2;
  for (const [id, labels] of [...rows].sort((x, y) => cmp(x[1], y[1]))) {
    labels.forEach((t, i) => put(i, r, asText(t)));
    if (p.cols.length) colList.forEach(([c], i) => put(k + i, r, get(id, c)));
    put(last, r, get(id, '*'));
    r++;
  }
  put(0, r, 'Total général');
  if (p.cols.length) colList.forEach(([c], i) => put(k + i, r, get('*', c)));
  put(last, r, get('*', '*'));
  return out;
}

/** Series of a chart from a selection: titles in the first row, labels in the
 *  first column when it is not made of numbers. */
export function chartFrom(sheet: string, b: Box, v: Values, kind: string, title: string): SheetChart {
  const num = (r: number, c: number) => v.num[`${idxToCol(c)}${r}`] !== undefined;
  const text = (r: number, c: number) => (v.text[`${idxToCol(c)}${r}`] ?? '') !== '';
  let top = false;
  for (let c = b.c1; c <= b.c2; c++) if (text(b.r1, c) && !num(b.r1, c)) top = true;
  const r1 = top && b.r2 > b.r1 ? b.r1 + 1 : b.r1;
  let labels = b.c2 > b.c1 && (kind === 'scatter' || !num(r1, b.c1));
  if (!labels && b.c2 > b.c1) { labels = true; for (let r = r1; r <= b.r2; r++) if (num(r, b.c1)) { labels = false; break; } }
  const first = labels ? b.c1 + 1 : b.c1;
  const part = (r: number, c: number, r2 = r) => absRef(sheet, { r1: r, c1: c, r2, c2: c });
  const series: ChartSeries[] = [];
  for (let c = first; c <= b.c2; c++) {
    let some = false;
    for (let r = r1; r <= b.r2 && !some; r++) some = num(r, c);
    if (some) series.push({ name: r1 > b.r1 && text(b.r1, c) ? part(b.r1, c) : '', cat: labels ? part(r1, b.c1, b.r2) : '', val: part(r1, c, b.r2) });
  }
  const max = kind === 'pie' ? 1 : kind === 'scatter' ? 3 : 8;
  if (!series.length) throw new Error('Sélectionnez une plage qui contient des nombres.');
  if (series.length > max) throw new Error(kind === 'pie' ? 'Un graphique en secteurs montre une seule colonne de nombres.' : `Ce graphique montre au plus ${max} séries : choisissez moins de colonnes.`);
  return { kind, title, series, place: [b.r1, b.c2 + 2], src: null };
}
