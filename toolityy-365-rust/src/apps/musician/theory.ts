/** Note names, chords, capo, fingerings and instrument tunings. */
export const FR = ['Do', 'Do♯', 'Ré', 'Mi♭', 'Mi', 'Fa', 'Fa♯', 'Sol', 'La♭', 'La', 'Si♭', 'Si'];
export const EN = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
export type Naming = 'fr' | 'en';

export const mod12 = (n: number) => ((Math.round(n) % 12) + 12) % 12;
export const noteName = (pc: number, n: Naming = 'fr') => (n === 'fr' ? FR : EN)[mod12(pc)];
export const keyName = (root: number, minor: boolean, n: Naming = 'fr') => `${noteName(root, n)} ${minor ? 'mineur' : 'majeur'}`;

/** Chord types that can be typed by hand; the analysis only proposes the first three. */
export const QUALITIES: Record<string, number[]> = {
  '': [0, 4, 7], m: [0, 3, 7], 7: [0, 4, 7, 10], m7: [0, 3, 7, 10], maj7: [0, 4, 7, 11],
  sus2: [0, 2, 7], sus4: [0, 5, 7], dim: [0, 3, 6], aug: [0, 4, 8], 5: [0, 7], 6: [0, 4, 7, 9]
};

export const chordName = (root: number, q: string, n: Naming = 'fr') => (root < 0 ? '–' : noteName(root, n) + q);

/** Reads "Fa#m7", "Bb", "Solm", "-" … Returns null when it is not a chord. */
export function parseChord(text: string): { root: number; q: string } | null {
  const s = text.trim().replace(/♯/g, '#').replace(/♭/g, 'b');
  if (/^(-|–|n\.?c\.?)$/i.test(s)) return { root: -1, q: '' };
  const m = /^(do|r[ée]|mi|fa|sol|la|si|[a-g])\s*(#|b)?\s*(.*)$/i.exec(s);
  if (!m) return null;
  const base: Record<string, number> = { do: 0, re: 2, ré: 2, mi: 4, fa: 5, sol: 7, la: 9, si: 11, c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
  const rest = m[3].trim(), q = /^(min|mineur|-)$/i.test(rest) ? 'm' : /^(maj|majeur|M)$/.test(rest) ? '' : /^(M7|Maj7)$/.test(rest) ? 'maj7' : rest;
  if (!Object.hasOwn(QUALITIES, q)) return null;
  return { root: mod12(base[m[1].toLowerCase()] + (m[2] === '#' ? 1 : m[2] ? -1 : 0)), q };
}

/** Shapes to play with a capo at this fret so that the listener hears `root`. */
export const capoRoot = (root: number, fret: number) => (root < 0 ? -1 : mod12(root - fret));

/** Capo positions that turn most chords into open ones, easiest first. */
export function capoAdvice(chords: { root: number; q: string; len: number }[]): { fret: number; open: number }[] {
  const easy = new Set(['0', '2', '4', '7', '9', '2m', '4m', '9m', '27', '47', '77', '97', '117', '4m7', '9m7', '2m7', '0maj7']);
  const total = chords.reduce((s, c) => s + (c.root < 0 ? 0 : c.len), 0) || 1;
  return Array.from({ length: 8 }, (_, fret) => ({ fret, open: chords.reduce((s, c) => s + (c.root >= 0 && easy.has(`${capoRoot(c.root, fret)}${c.q}`) ? c.len : 0), 0) / total }))
    .sort((a, b) => b.open - a.open || a.fret - b.fret);
}

/** Usual guitar shapes, low E to high E; x = not played. Others are built from barre shapes. */
const OPEN: Record<string, string> = {
  '0': 'x32010', '2': 'xx0232', '4': '022100', '5': '133211', '7': '320003', '9': 'x02220',
  '2m': 'xx0231', '4m': '022000', '9m': 'x02210',
  '07': 'x32310', '27': 'xx0212', '47': '020100', '77': '320001', '97': 'x02020', '117': 'x21202',
  '2m7': 'xx0211', '4m7': '020000', '9m7': 'x02010', '0maj7': 'x32000', '5maj7': 'xx3210', '9maj7': 'x02120', '2maj7': 'xx0222', '7maj7': '320002',
  '2sus4': 'xx0233', '2sus2': 'xx0230', '9sus4': 'x02230', '9sus2': 'x02200', '4sus4': '022200'
};
const E_SHAPE: Record<string, (number | null)[]> = {
  '': [0, 2, 2, 1, 0, 0], m: [0, 2, 2, 0, 0, 0], 7: [0, 2, 0, 1, 0, 0], m7: [0, 2, 0, 0, 0, 0], maj7: [0, null, 1, 1, 0, null], sus4: [0, 2, 2, 2, 0, 0], 5: [0, 2, 2, null, null, null]
};
const A_SHAPE: Record<string, (number | null)[]> = {
  '': [null, 0, 2, 2, 2, 0], m: [null, 0, 2, 2, 1, 0], 7: [null, 0, 2, 0, 2, 0], m7: [null, 0, 2, 0, 1, 0], maj7: [null, 0, 2, 1, 2, 0], sus2: [null, 0, 2, 2, 0, 0], sus4: [null, 0, 2, 2, 3, 0],
  dim: [null, 0, 1, 2, 1, null], aug: [null, 0, 3, 2, 2, null], 5: [null, 0, 2, 2, null, null], 6: [null, 0, 2, 2, 2, 2]
};
const STRINGS = [40, 45, 50, 55, 59, 64];

export function guitarFrets(root: number, q: string): (number | null)[] | null {
  if (root < 0) return null;
  const o = OPEN[`${mod12(root)}${q}`];
  if (o) return [...o].map((c) => (c === 'x' ? null : Number(c)));
  const e = mod12(root - 4), a = mod12(root - 9), useA = A_SHAPE[q] && (!E_SHAPE[q] || a < e);
  const s = useA ? A_SHAPE[q] : E_SHAPE[q];
  return s ? s.map((f) => (f === null ? null : f + (useA ? a : e))) : null;
}
export const guitarNotes = (f: (number | null)[]) => f.map((x, i) => (x === null ? null : STRINGS[i] + x));

const svg = (w: number, h: number, body: string, label: string) =>
  `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${label}">${body}</svg>`;

export function guitarSvg(root: number, q: string, label: string): string {
  const f = guitarFrets(root, q);
  if (!f) return '<span class="t-muted">Pas de doigté proposé.</span>';
  const max = Math.max(...f.map((x) => x ?? 0)), min = Math.min(...f.filter((x): x is number => !!x)), base = max <= 4 ? 1 : min;
  let b = '';
  for (let i = 0; i < 6; i++) b += `<line x1="${20 + i * 12}" y1="22" x2="${20 + i * 12}" y2="86" stroke="currentColor" opacity=".55"/>`;
  for (let i = 0; i < 5; i++) b += `<line x1="20" y1="${22 + i * 16}" x2="80" y2="${22 + i * 16}" stroke="currentColor" opacity=".55" stroke-width="${i === 0 && base === 1 ? 4 : 1}"/>`;
  if (base > 1) b += `<text x="2" y="34" font-size="10" fill="currentColor">${base}</text>`;
  f.forEach((x, i) => {
    const cx = 20 + i * 12;
    if (x === null || x === 0) b += `<text x="${cx}" y="16" font-size="11" text-anchor="middle" fill="currentColor">${x === null ? '×' : '○'}</text>`;
    else b += `<circle cx="${cx}" cy="${22 + (x - base) * 16 + 8}" r="5" fill="var(--t-accent)"/>`;
  });
  return svg(92, 90, b, `Accord ${label} à la guitare`);
}

export function pianoSvg(root: number, q: string, label: string): string {
  if (root < 0 || !QUALITIES[q]) return '';
  const on = new Set(QUALITIES[q].map((i) => root + i)), white = [0, 2, 4, 5, 7, 9, 11], black = [1, 3, null, 6, 8, 10, null];
  let w = '', b = '';
  for (let o = 0; o < 2; o++) for (let i = 0; i < 7; i++) {
    const x = (o * 7 + i) * 12, n = o * 12 + white[i], k = black[i];
    w += `<rect x="${x}" y="1" width="12" height="54" fill="${on.has(n) ? 'var(--t-accent)' : '#fff'}" stroke="#555"/>`;
    if (k !== null) b += `<rect x="${x + 8}" y="1" width="8" height="33" fill="${on.has(o * 12 + k) ? 'var(--t-accent)' : '#222'}" stroke="#555"/>`;
  }
  return svg(170, 57, w + b, `Accord ${label} au piano`);
}

/** Strings as MIDI numbers, lowest first. */
export const TUNINGS: Record<string, { label: string; notes: number[] }> = {
  chroma: { label: 'Chromatique (toutes les notes)', notes: [] },
  guitar: { label: 'Guitare (Mi La Ré Sol Si Mi)', notes: [40, 45, 50, 55, 59, 64] },
  dropd: { label: 'Guitare, Ré grave (Drop D)', notes: [38, 45, 50, 55, 59, 64] },
  bass: { label: 'Basse 4 cordes', notes: [28, 33, 38, 43] },
  bass5: { label: 'Basse 5 cordes', notes: [23, 28, 33, 38, 43] },
  ukulele: { label: 'Ukulélé (Sol Do Mi La)', notes: [67, 60, 64, 69] },
  violin: { label: 'Violon (Sol Ré La Mi)', notes: [55, 62, 69, 76] }
};
export const midiHz = (m: number, a4 = 440) => a4 * Math.pow(2, (m - 69) / 12);

/** Nearest note (or string of the instrument) and distance in cents. */
export function nearest(hz: number, a4: number, preset: string): { midi: number; cents: number } {
  const m = 69 + 12 * Math.log2(hz / a4), notes = TUNINGS[preset]?.notes || [];
  const midi = notes.length ? notes.reduce((b, n) => (Math.abs(n - m) < Math.abs(b - m) ? n : b), notes[0]) : Math.round(m);
  return { midi, cents: (m - midi) * 100 };
}
