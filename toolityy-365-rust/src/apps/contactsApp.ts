/**
 * Contacts: address book, import/export, duplicates.
 * The first part (shared list) is also used by the notes and the tasks: several
 * windows can be open, so every change is applied to the list read again just
 * before writing, never to the one the window had in memory.
 */
import { addStyle, escHtml as esc } from './richMailEditor';

// ---------------------------------------------------------------- shared list

export interface ListIo<T> {
  /** null when nothing was ever saved. */
  load(): Promise<T[] | null | undefined>;
  save(list: T[]): Promise<unknown>;
  /** Another window has saved. Returns the function that stops listening. */
  onExternalChange?(cb: () => void): () => void;
}
export interface ListStore<T> {
  items(): T[];
  init(): Promise<void>;
  /** `fn` can run several times: ids must be made outside. Gives the list as it was on disk, null when not saved. */
  commit(fn: (list: T[]) => T[]): Promise<T[] | null>;
  subscribe(cb: () => void): void;
  reload(): Promise<void>;
  hasPending(): boolean;
  destroy(): void;
}

export function createListStore<T extends { id: string }>(name: string, io: ListIo<T>, onError: (e: unknown) => void = () => {}): ListStore<T> {
  interface Op { fn: (l: T[]) => T[]; done: ((l: T[] | null) => void) | null }
  let base: T[] = [];
  let view: T[] = [];
  let ops: Op[] = [];
  let chain: Promise<unknown> = Promise.resolve();
  const subs = new Set<() => void>();
  const refresh = () => { view = ops.reduce((l, o) => o.fn(l), base); subs.forEach((s) => s()); };
  const read = async () => {
    const v = await io.load();
    // A list that has become unreadable must not erase what is on screen.
    return Array.isArray(v) ? v : base;
  };
  const locked = <R>(fn: () => Promise<R>): Promise<R> =>
    typeof navigator !== 'undefined' && navigator.locks ? navigator.locks.request(`t365-list-${name}`, fn) as Promise<R> : fn();
  const queue = (fn: () => Promise<void>) => { const p = chain.then(fn); chain = p.catch(() => {}); return p; };

  const flush = () => queue(async () => {
    if (!ops.length) return;
    const batch = [...ops];
    const befores: T[][] = [];
    try {
      await locked(async () => {
        const fresh = await read();
        let next = fresh;
        for (const o of batch) { befores.push(next); next = o.fn(next); }
        if (next !== fresh) await io.save(next);
        base = next;
      });
      ops = ops.filter((o) => !batch.includes(o));
      refresh();
      batch.forEach((o, i) => o.done?.(befores[i]));
    } catch (e) {
      // Kept: they are written with the next change.
      batch.forEach((o) => { o.done?.(null); o.done = null; });
      onError(e);
    }
  });
  const reload = () => queue(async () => {
    const before = JSON.stringify(base);
    base = await read().catch(() => base);
    if (JSON.stringify(base) !== before) refresh();
  }).then(() => (ops.length ? flush() : undefined));
  const stop = io.onExternalChange?.(() => void reload());

  return {
    items: () => view,
    init: () => queue(async () => { base = await read(); refresh(); }),
    commit: (fn) => new Promise((done) => { ops.push({ fn, done }); refresh(); void flush(); }),
    subscribe: (cb) => { subs.add(cb); },
    reload,
    hasPending: () => ops.length > 0,
    destroy: () => { stop?.(); subs.clear(); }
  };
}

/** Storage functions for a key of the application store, with a signal between windows. */
export function storeIo<T>(key: string, get: (key: string, fallback: any) => Promise<any>, set: (key: string, value: unknown) => Promise<unknown>): ListIo<T> {
  const subs = new Set<() => void>();
  const tell = () => subs.forEach((s) => s());
  let ch: BroadcastChannel | null = null;
  try { ch = new BroadcastChannel(`t365-store-${key}`); ch.onmessage = tell; } catch { /* the focus is enough */ }
  if (typeof window !== 'undefined') window.addEventListener('focus', tell);
  return {
    load: () => get(key, null),
    async save(list) {
      if (await set(key, list) === false) throw new Error('Enregistrement refusé.');
      ch?.postMessage(1);
      tell();
    },
    onExternalChange(cb) { subs.add(cb); return () => { subs.delete(cb); }; }
  };
}

const replace = <T extends { id: string }>(l: T[], id: string, fn: (x: T) => T) => l.map((x) => (x.id === id ? fn(x) : x));
export const newId = (prefix: string) => `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
/** Lower case, without accents nor doubled spaces. */
export const norm = (s: unknown) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------- model

export interface Labeled { label: string; value: string }
export interface Address { street?: string; postalCode?: string; city?: string; region?: string; country?: string }
/** The first six fields are those of the older versions: they are always filled. */
export interface ContactData {
  name: string; email: string; phone: string; company: string; notes: string;
  firstName?: string; lastName?: string;
  emails?: Labeled[]; phones?: Labeled[];
  address?: Address;
  /** AAAA-MM-JJ, or --MM-JJ when the year is unknown. */
  birthday?: string;
  groups?: string[];
  favorite?: boolean;
  createdAt?: string; updatedAt?: string;
  [other: string]: unknown;
}
export interface Contact extends ContactData { id: string }

/** An older version only knows `email` and `phone`: they win over the first line of the list. */
const values = (list: Labeled[] | undefined, first: string): Labeled[] => {
  const l = (Array.isArray(list) ? list : []).filter((x) => x && x.value);
  return !first || l.some((x) => x.value === first) ? l : [{ label: '', value: first }, ...l];
};
export const emailsOf = (c: ContactData) => values(c.emails, c.email);
export const phonesOf = (c: ContactData) => values(c.phones, c.phone);
export const addressText = (a?: Address) => a ? [a.street, [a.postalCode, a.city].filter(Boolean).join(' '), a.region, a.country].filter(Boolean).join('\n') : '';

function searchText(c: Contact): string {
  return norm([c.name, c.firstName, c.lastName, c.company, c.notes, addressText(c.address), ...(c.groups || []), ...emailsOf(c).map((x) => x.value),
    ...phonesOf(c).flatMap((x) => [x.value, x.value.replace(/[^\d+]/g, '')])].filter(Boolean).join(' '));
}
export const matches = (c: Contact, q: string) => { const t = searchText(c); return norm(q).split(' ').every((w) => t.includes(w)); };

export type ContactSort = 'name' | 'last' | 'company' | 'recent';
export function sortContacts(list: Contact[], by: ContactSort): Contact[] {
  if (by === 'recent') return [...list].sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')));
  const key = (c: Contact) => norm(by === 'company' ? c.company || '\uffff' : by === 'last' ? c.lastName || String(c.name || '').trim().split(/\s+/).pop() : c.name) + '\u0001' + norm(c.name);
  return [...list].sort((a, b) => key(a).localeCompare(key(b), 'fr', { numeric: true }));
}

/** Drops empty fields and fills those of the older versions. */
function complete(p: Partial<ContactData>): ContactData {
  const uniq = (l: Labeled[] | undefined, k: (s: string) => string) => {
    const seen = new Set<string>();
    return (l || []).map((x) => ({ label: (x.label || '').trim(), value: (x.value || '').trim() })).filter((x) => x.value && !seen.has(k(x.value)) && seen.add(k(x.value)));
  };
  const emails = uniq(p.emails, (s) => s.toLowerCase());
  const phones = uniq(p.phones, (s) => s.replace(/[^\d+]/g, '') || s);
  const full = [p.firstName, p.lastName].map((s) => (s || '').trim()).filter(Boolean).join(' ');
  const out: ContactData = {
    ...p,
    name: (p.name || '').trim() || full || (p.company || '').trim() || emails[0]?.value || phones[0]?.value || '',
    email: emails[0]?.value || '', phone: phones[0]?.value || '',
    company: (p.company || '').trim(), notes: (p.notes || '').trim(), emails, phones
  };
  const address = Object.fromEntries(Object.entries(p.address || {}).map(([k, v]) => [k, String(v || '').trim()]).filter(([, v]) => v));
  out.address = Object.keys(address).length ? address : undefined;
  out.groups = [...new Set((p.groups || []).map((g) => g.trim()).filter(Boolean))];
  for (const k of ['firstName', 'lastName'] as const) out[k] = (p[k] || '').trim() || undefined;
  if (!out.emails!.length) delete out.emails;
  if (!out.phones!.length) delete out.phones;
  if (!out.groups.length) delete out.groups;
  if (!out.favorite) delete out.favorite;
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out;
}

// ---------------------------------------------------------------- birthdays

const pad = (n: number | string) => String(n).padStart(2, '0');
function makeDate(y: number, m: number, d: number): string {
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y || 2000, m, 0)).getUTCDate())) return '';
  return y && y !== 1604 ? `${String(y).padStart(4, '0')}-${pad(m)}-${pad(d)}` : `--${pad(m)}-${pad(d)}`;
}
/** Dates written 04/12/1985 are day first in French files, month first in English ones. */
export function parseBirthday(raw: string, monthFirst = false): string {
  const s = raw.trim();
  let m = s.match(/^(\d{4})-?(\d{2})-?(\d{2})(?:$|[T ])/);
  if (m) return makeDate(+m[1], +m[2], +m[3]);
  m = s.match(/^--(\d{2})-?(\d{2})/);
  if (m) return makeDate(0, +m[1], +m[2]);
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{4}|\d{2}))?$/);
  if (!m) return '';
  let [a, b] = [+m[1], +m[2]];
  if (monthFirst ? a <= 12 : b > 12) [a, b] = [b, a];
  let y = +(m[3] || 0);
  if (m[3]?.length === 2) y += y > new Date().getFullYear() % 100 ? 1900 : 2000;
  return makeDate(y, b, a);
}
export function birthdayText(b?: string): string {
  const m = String(b || '').match(/^(\d{4}|-)-(\d{2})-(\d{2})$/);
  if (!m) return '';
  const known = m[1] !== '-';
  return new Date(known ? +m[1] : 2000, +m[2] - 1, +m[3]).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', ...(known ? { year: 'numeric' } : {}) } as Intl.DateTimeFormatOptions);
}

/** Same shape as the events of the calendar, `id` stable for one person and one year. */
export interface BirthdayEvent { id: string; contactId: string; name: string; title: string; date: string; time: string; color: string; birthday: string }
export function nextBirthdays(list: Contact[], from = new Date()): BirthdayEvent[] {
  const today = `${from.getFullYear()}-${pad(from.getMonth() + 1)}-${pad(from.getDate())}`;
  return list.flatMap((c) => {
    const m = String(c.birthday || '').match(/^(\d{4}|-)-(\d{2})-(\d{2})$/);
    if (!m) return [];
    // 29 February is kept on the 28th in ordinary years.
    const at = (y: number) => makeDate(y, +m[2], +m[3]) || `${y}-02-28`;
    let y = from.getFullYear();
    if (at(y) < today) y++;
    const age = m[1] === '-' ? 0 : y - +m[1];
    return [{ id: `bday_${c.id}_${y}`, contactId: c.id, name: c.name, title: `Anniversaire de ${c.name}${age > 0 ? ` (${age} an${age > 1 ? 's' : ''})` : ''}`, date: at(y), time: '09:00', color: '#db2777', birthday: c.birthday! }];
  }).sort((a, b) => a.date.localeCompare(b.date));
}

// ---------------------------------------------------------------- duplicates

const phoneKey = (s: string) => { const d = s.replace(/\D/g, ''); return d.length >= 8 ? d.slice(-9) : ''; };
export interface DuplicateGroup { ids: string[]; reasons: string[] }

export function findDuplicates(list: Contact[]): DuplicateGroup[] {
  const parent = list.map((_, i) => i);
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i])));
  const seen = new Map<string, number>();
  const why = new Map<number, Set<string>>();
  const hits: [number, string][] = [];
  list.forEach((c, i) => {
    const keys: [string, string][] = [
      ...emailsOf(c).map((e) => [`e:${e.value.toLowerCase()}`, 'même adresse e-mail'] as [string, string]),
      ...phonesOf(c).filter((p) => phoneKey(p.value)).map((p) => [`p:${phoneKey(p.value)}`, 'même numéro'] as [string, string])
    ];
    const n = norm(c.name).split(' ').sort().join(' ');
    if (n) keys.push([`n:${n}`, 'même nom']);
    for (const [k, r] of keys) {
      const j = seen.get(k);
      if (j === undefined) seen.set(k, i);
      else if (j !== i) { parent[root(i)] = root(j); hits.push([i, r]); }
    }
  });
  hits.forEach(([i, r]) => { const k = root(i); why.set(k, (why.get(k) || new Set()).add(r)); });
  return [...why].map(([k, r]) => ({ ids: list.filter((_, i) => root(i) === k).map((c) => c.id), reasons: [...r] }));
}

/** Keeps the first card and adds what the others have. A different value goes to the notes. */
export function mergeContacts(cards: Contact[]): Contact {
  const [first, ...rest] = cards;
  const extra: string[] = [];
  const out: Contact = { ...first };
  for (const c of rest) {
    for (const [k, v] of Object.entries(c)) if (out[k] === undefined || out[k] === '' || out[k] === null) out[k] = v;
    const differ = (label: string, mine?: string, other?: string) => { if (mine && other && norm(mine) !== norm(other)) extra.push(`${label} : ${other.replace(/\n/g, ', ')}`); };
    differ('Autre nom', out.name, c.name);
    differ('Autre société', out.company, c.company);
    differ('Autre adresse', addressText(out.address), addressText(c.address));
    differ('Autre anniversaire', birthdayText(out.birthday), birthdayText(c.birthday));
  }
  const notes = [...new Set([...cards.map((c) => (c.notes || '').trim()), ...extra].filter(Boolean))].join('\n');
  const merged = complete({ ...out, notes, emails: cards.flatMap(emailsOf), phones: cards.flatMap(phonesOf), groups: cards.flatMap((c) => c.groups || []), favorite: cards.some((c) => c.favorite) });
  return { ...merged, id: first.id } as Contact;
}

// ---------------------------------------------------------------- reading files

export interface ParsedContacts { contacts: ContactData[]; format: string; warnings: string[] }

/** Outlook writes in Windows-1252, phones in UTF-8. */
export function decodeText(b: Uint8Array): string {
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { return new TextDecoder('windows-1252').decode(b); }
}

function decodeQp(s: string, charset: string): string {
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const hex = s[i] === '=' ? s.slice(i + 1, i + 3) : '';
    if (/^[0-9a-f]{2}$/i.test(hex)) { out.push(parseInt(hex, 16)); i += 2; } else out.push(...new TextEncoder().encode(s[i]));
  }
  const bytes = new Uint8Array(out);
  try { return charset ? new TextDecoder(charset).decode(bytes) : decodeText(bytes); } catch { return decodeText(bytes); }
}

const splitEsc = (s: string, sep: string) => {
  const out = [''];
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && i + 1 < s.length) out[out.length - 1] += s[i] + s[++i];
    else if (s[i] === sep) out.push('');
    else out[out.length - 1] += s[i];
  }
  return out;
};
const VC_LABEL: Record<string, string> = { HOME: 'Domicile', WORK: 'Travail', CELL: 'Mobile', IPHONE: 'Mobile', MOBILE: 'Mobile', FAX: 'Fax', PAGER: 'Bipeur', OTHER: 'Autre', MAIN: 'Principal' };

export function parseVcf(text: string): ParsedContacts {
  const contacts: ContactData[] = [];
  let photos = 0;
  const versions = new Set<string>();
  for (const block of text.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n').split(/^BEGIN:VCARD[ \t]*$/im).slice(1)) {
    const body = block.split(/^END:VCARD[ \t]*$/im)[0];
    const version = (body.match(/^VERSION:\s*([\d.]+)/im) || [])[1] || '3.0';
    versions.add(version);
    const old = version.startsWith('2');
    const lines: string[] = [];
    for (const raw of body.split('\n')) {
      const last = lines[lines.length - 1];
      if (last !== undefined && last.endsWith('=') && /;(?:ENCODING=)?QUOTED-PRINTABLE/i.test(last.split(':')[0])) lines[lines.length - 1] = last.slice(0, -1) + raw.replace(/^[ \t](?==)/, '');
      else if (/^[ \t]/.test(raw) && last !== undefined) lines[lines.length - 1] += old ? raw : raw.slice(1);
      else if (raw) lines.push(raw);
    }
    const unesc = (s: string) => (old ? s.replace(/\\([;,\\])/g, '$1') : s.replace(/\\(.)/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c))).trim();
    const p: Partial<ContactData> = { emails: [], phones: [], groups: [] };
    const more: string[] = [];
    const custom: Record<string, string> = {};
    const target: Record<string, Labeled> = {};
    const prefs = new Map<Labeled, number>();
    let fn = '';
    for (const line of lines) {
      const m = line.match(/^(?:([\w-]+)\.)?([\w-]+)((?:;(?:"[^"]*"|[^":])*)?):([\s\S]*)$/);
      if (!m) continue;
      const [, group, key0, params, value0] = m;
      const key = key0.toUpperCase();
      const up = params.toUpperCase();
      let v = value0;
      if (/QUOTED-PRINTABLE/.test(up)) v = decodeQp(v, (params.match(/CHARSET="?([\w-]+)/i) || [])[1] || '').replace(/\r\n?/g, '\n');
      const types = up.replace(/"/g, '').split(/[;,]/).map((t) => t.replace(/^TYPE=/, ''));
      const label = types.includes('FAX') ? 'Fax' : types.includes('CELL') ? 'Mobile' : types.map((t) => VC_LABEL[t]).find(Boolean) || '';
      const pref = types.includes('PREF') ? 1 : Number((up.match(/PREF=(\d+)/) || [])[1]) || 100;
      const add = (list: Labeled[], value: string) => { const x = { label, value }; if (value) { list.push(x); prefs.set(x, pref); if (group) target[group.toLowerCase()] = x; } };
      if (key === 'FN') fn = fn || unesc(v);
      else if (key === 'N') {
        const [last, first, middle] = splitEsc(v, ';').map((x) => splitEsc(x, ',').map(unesc).filter(Boolean).join(' '));
        p.lastName = last || '';
        p.firstName = [first, middle].filter(Boolean).join(' ');
      } else if (key === 'EMAIL') add(p.emails!, unesc(v).replace(/^mailto:/i, ''));
      else if (key === 'TEL') add(p.phones!, unesc(v).replace(/^tel:/i, ''));
      else if (key === 'ORG') { const [org, ...units] = splitEsc(v, ';').map(unesc); if (!p.company) { p.company = org || units.find(Boolean) || ''; if (org && units.some(Boolean)) more.push(`Service : ${units.filter(Boolean).join(', ')}`); } else if (org) more.push(`Autre société : ${org}`); }
      else if (key === 'NOTE') { if (unesc(v)) p.notes = [p.notes, unesc(v)].filter(Boolean).join('\n'); }
      else if (key === 'BDAY') { const b = parseBirthday(unesc(v)); if (b) p.birthday = b; else if (unesc(v)) more.push(`Anniversaire : ${unesc(v)}`); }
      else if (key === 'CATEGORIES') p.groups!.push(...splitEsc(v, ',').map(unesc).filter((g) => g && !/^mycontacts$/i.test(g)));
      else if (key === 'ADR') {
        const [box, ext, street, city, region, postalCode, country] = splitEsc(v, ';').map((x) => splitEsc(x, ',').map(unesc).filter(Boolean).join(', '));
        const a: Address = { street: [box, ext, street].filter(Boolean).join('\n'), city, region, postalCode, country };
        if (!addressText(a)) continue;
        if (!p.address) p.address = a; else more.push(`Autre adresse${label ? ` (${label})` : ''} : ${addressText(a).replace(/\n/g, ', ')}`);
      } else if (key === 'TITLE') { if (unesc(v)) more.push(`Fonction : ${unesc(v)}`); }
      else if (key === 'URL') { if (unesc(v)) more.push(`Site web : ${unesc(v)}`); }
      else if (key === 'NICKNAME') { if (unesc(v)) more.push(`Surnom : ${unesc(v)}`); }
      else if (key === 'X-TOOLITYY-FAVORITE') p.favorite = unesc(v) === '1';
      else if (key === 'X-ABLABEL' && group) custom[group.toLowerCase()] = unesc(v).replace(/^_\$!<(.*)>!\$_$/, '$1');
      else if (key === 'PHOTO') photos++;
    }
    for (const [g, l] of Object.entries(custom)) if (target[g]) target[g].label = VC_LABEL[l.toUpperCase()] || l;
    const byPref = (a: Labeled, b: Labeled) => prefs.get(a)! - prefs.get(b)!;
    p.emails!.sort(byPref);
    p.phones!.sort(byPref);
    p.name = fn;
    // Many programs put the whole name in the surname: it is not one.
    if (!p.firstName && fn && norm(p.lastName) === norm(fn)) p.lastName = '';
    p.notes = [p.notes, ...more].filter(Boolean).join('\n');
    const c = complete(p);
    if (c.name) contacts.push(c);
  }
  return { contacts, format: `vCard ${[...versions].join(', ')}`.trim(), warnings: photos ? [`${photos} photo(s) de contact ne sont pas reprises.`] : [] };
}

export function parseCsvRows(text: string): string[][] {
  const t = text.replace(/^\ufeff/, '').replace(/^sep=(.)\r?\n/i, '');
  const count = (d: string) => { let n = 0; let q = false; for (const c of t) { if (c === '"') q = !q; else if (!q && c === d) n++; else if (!q && c === '\n') break; } return n; };
  const delim = [';', ',', '\t'].map((d) => [d, count(d)] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let q = false;
  const end = () => { row.push(cur.trim()); cur = ''; if (row.some(Boolean)) rows.push(row); row = []; };
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"' && t[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
    else if (c === '"' && !cur.trim()) { q = true; cur = ''; }
    else if (c === delim) { row.push(cur.trim()); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; end(); }
    else cur += c;
  }
  if (cur || row.length) end();
  return rows;
}

const labelOf = (h: string) =>
  /fax|telecopie/.test(h) ? 'Fax' : /mobile|portable|cell/.test(h) ? 'Mobile' : /business|bureau|work|travail|societe|company|profession/.test(h) ? 'Travail' : /home|domicile|personnel/.test(h) ? 'Domicile' : /other|autre/.test(h) ? 'Autre' : /pager|bipeur/.test(h) ? 'Bipeur' : '';
const ADDR: [RegExp, keyof Address][] = [
  [/postal|zip/, 'postalCode'], [/street|\brue\b/, 'street'], [/\bcity\b|\bville\b|\blocalite\b/, 'city'],
  [/country|\bpays\b/, 'country'], [/\bstate\b|region|\bdep\b|departement|province/, 'region']
];

export function parseCsv(text: string): ParsedContacts {
  const rows = parseCsvRows(text);
  if (rows.length < 2) return { contacts: [], format: 'CSV', warnings: ['Le fichier est vide ou n’a pas de ligne de titres.'] };
  const heads = rows[0].map((h) => norm(h.replace(/^\ufeff/, '')).replace(/[’`]/g, "'"));
  const has = (...n: string[]) => heads.some((h) => n.includes(h));
  const hasFirst = has('prenom', 'first name', 'given name', 'prenom usuel');
  const french = heads.some((h) => /prenom|telephone|societe|anniversaire|messagerie|libelle/.test(h));
  const unread = new Set<string>();

  const contacts: ContactData[] = [];
  for (const r of rows.slice(1)) {
    const p: Partial<ContactData> = { emails: [], phones: [], groups: [] };
    const more: string[] = [];
    let middle = '';
    const slots: Record<string, Record<string, string>> = {};
    const addrs: Record<string, Address> = {};
    heads.forEach((h, i) => {
      const v = (r[i] || '').replace(/^'(?=[=+\-@])/, '');
      if (!v) return;
      const g = h.match(/^(e-?mail|courriel|adresse e-mail|phone|telephone|address|adresse|organization|organisation|website|site web) (\d+) ?- ?(.+)$/);
      if (g) { (slots[`${g[1][0] === 'o' ? 'org' : /^(e|courriel|adresse e)/.test(g[1]) ? 'mail' : /^(p|t)/.test(g[1]) ? 'tel' : g[1][0] === 'a' ? 'adr' : 'web'}:${g[2]}`] ??= {})[g[3].trim()] = v; return; }
      if (/phonet|yomi/.test(h)) return;
      if (['first name', 'given name', 'prenom'].includes(h)) p.firstName = v;
      else if (['last name', 'family name', 'nom de famille', 'surname'].includes(h) || (h === 'nom' && hasFirst && !has('nom de famille'))) p.lastName = v;
      else if (['middle name', 'additional name', 'deuxieme prenom', 'autres prenoms'].includes(h)) middle = v;
      else if (['name', 'nom', 'nom complet', 'full name', 'display name', 'nom affiche', 'nom a afficher', 'nom et prenom', 'prenom et nom'].includes(h)) p.name = v;
      else if (/^(company|company name|organization|organization name|organisation|nom de l'organisation|societe|entreprise|nom de la societe)$/.test(h)) p.company = v;
      else if (/^(notes?|remarques?|commentaires?)$/.test(h)) p.notes = v;
      else if (/^(birthday|anniversaire|date de naissance)$/.test(h)) {
        if (/^0+\/0+\/0+$/.test(v)) return;
        const b = parseBirthday(v, !french);
        if (b) p.birthday = b; else more.push(`Anniversaire : ${v}`);
      } else if (/^(labels?|libelles?|group membership|groupes?|groups?|categories)$/.test(h)) {
        for (const g2 of v.split(/ ?::: ?|[;,]/).map((s) => s.trim()).filter(Boolean)) {
          const clean = g2.replace(/^\* ?/, '');
          if (/^(starred|favoris?)$/i.test(clean)) p.favorite = true; else if (!/^my ?contacts$|^mes contacts$/i.test(clean)) p.groups!.push(clean);
        }
      } else if (/^favori/.test(h)) p.favorite = /^(oui|yes|1|true|x)$/i.test(v);
      else if (/^(job title|organization title|fonction|poste)$/.test(h)) more.push(`Fonction : ${v}`);
      else if (/^(department|organization department|service)$/.test(h)) more.push(`Service : ${v}`);
      else if (/^(nickname|surnom)$/.test(h)) more.push(`Surnom : ${v}`);
      else if (/^(web page|personal web page|business web page|website|site web|page web)$/.test(h)) more.push(`Site web : ${v}`);
      else if (/e-?mail|courriel|messagerie|adresse electronique/.test(h)) { if (!/type|display|nom complet|affich|format/.test(h)) p.emails!.push({ label: labelOf(h), value: v }); }
      else if (/phone|\btel\b|\btel\.|telephone|mobile|portable|\bfax\b|telecopie|pager/.test(h)) { if (!/type|country/.test(h)) p.phones!.push({ label: labelOf(h), value: v }); }
      else {
        const a = ADDR.find(([re]) => re.test(h));
        const place = labelOf(h);
        const slot = (addrs[place] ??= {});
        if (a) slot[a[1]] = [slot[a[1]], v].filter(Boolean).join(a[1] === 'street' ? '\n' : ' ');
        else if (/^(adresse|address|adresse postale)$/.test(h)) slot.street = v;
        else unread.add(rows[0][i]);
      }
    });
    const list: [string, Address][] = Object.entries(addrs).filter(([, a]) => addressText(a));
    for (const [k, s] of Object.entries(slots).sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }))) {
      const of = (...n: string[]) => n.map((x) => s[x]).find(Boolean) || '';
      const label = of('label', 'type', 'libelle').replace(/^\* ?/, '');
      const nice = VC_LABEL[label.toUpperCase()] || labelOf(norm(label)) || label;
      const multi = of('value', 'valeur').split(':::').map((x) => x.trim()).filter(Boolean).map((value) => ({ label: nice, value }));
      if (k.startsWith('mail')) p.emails!.push(...multi);
      else if (k.startsWith('tel')) p.phones!.push(...multi);
      else if (k.startsWith('web')) more.push(...multi.map((x) => `Site web : ${x.value}`));
      else if (k.startsWith('org')) { p.company ||= of('name', 'nom'); if (of('title', 'titre', 'fonction')) more.push(`Fonction : ${of('title', 'titre', 'fonction')}`); }
      else {
        const a: Address = { street: [of('street', 'rue'), of('extended address', 'complement d\'adresse')].filter(Boolean).join('\n'), city: of('city', 'ville'), region: of('region'), postalCode: of('postal code', 'code postal'), country: of('country', 'pays') };
        list.push([nice, addressText(a) ? a : { street: of('formatted', 'mise en forme', 'adresse formatee') }]);
      }
    }
    if (list.length) p.address = list[0][1];
    list.slice(1).forEach(([l, a]) => { if (addressText(a)) more.push(`Autre adresse${l ? ` (${l})` : ''} : ${addressText(a).replace(/\n/g, ', ')}`); });
    if (middle) p.firstName = [p.firstName, middle].filter(Boolean).join(' ');
    p.notes = [p.notes, ...more].filter(Boolean).join('\n');
    const c = complete(p);
    if (c.name) contacts.push(c);
  }
  const format = heads.some((h) => /^(e-mail|phone) 1 - /.test(h)) || has('group membership') ? 'CSV Google' : has('e-mail address', 'adresse de messagerie') ? 'CSV Outlook' : 'CSV';
  return { contacts, format, warnings: unread.size ? [`Colonnes non reprises : ${[...unread].join(', ')}.`] : [] };
}

export const parseContactsFile = (name: string, bytes: Uint8Array): ParsedContacts => {
  const text = decodeText(bytes);
  return /^\s*BEGIN:VCARD/i.test(text.replace(/^\ufeff/, '')) || /\.(vcf|vcard)$/i.test(name) ? parseVcf(text) : parseCsv(text);
};

export interface ImportRow { data: ContactData; sameAs?: string }
/** Finds the cards that are already there: same e-mail, else same name and same number. */
export function planImport(list: Contact[], incoming: ContactData[]): ImportRow[] {
  const byMail = new Map(list.flatMap((c) => emailsOf(c).map((e) => [e.value.toLowerCase(), c.id] as const)));
  return incoming.map((data) => {
    const mail = emailsOf(data).map((e) => byMail.get(e.value.toLowerCase())).find(Boolean);
    const twin = mail || list.find((c) => norm(c.name) === norm(data.name) && (!data.phone || !c.phone || phonesOf(c).some((p) => phonesOf(data).some((q) => q.value === p.value || (phoneKey(q.value) && phoneKey(q.value) === phoneKey(p.value))))))?.id;
    return { data, sameAs: twin };
  });
}

// ---------------------------------------------------------------- writing files

const VC_TYPE: Record<string, string> = { Domicile: 'HOME', Travail: 'WORK', Mobile: 'CELL', Fax: 'FAX', Bipeur: 'PAGER' };

export function toVcf(list: ContactData[], version: '2.1' | '3.0' | '4.0' = '3.0'): string {
  const old = version === '2.1';
  const enc = new TextEncoder();
  const e = (s: unknown) => { const t = String(s ?? '').replace(/\r\n?/g, '\n'); return old ? t.replace(/;/g, '\\;') : t.replace(/([\\,;])/g, '\\$1').replace(/\n/g, '\\n'); };
  const fold = (line: string) => {
    let out = '';
    let n = 0;
    for (const ch of line) { const b = enc.encode(ch).length; if (n + b > 74) { out += '\r\n '; n = 1; } out += ch; n += b; }
    return out;
  };
  const put = (key: string, value: string) => {
    if (!old) return fold(`${key}:${value}`);
    if (/^[\x20-\x7e]*$/.test(value)) return `${key}:${value}`;
    let out = `${key};CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:`;
    let n = out.length;
    for (const b of enc.encode(value.replace(/\n/g, '\r\n'))) {
      const c = b < 33 || b > 126 || b === 61 ? `=${b.toString(16).toUpperCase().padStart(2, '0')}` : String.fromCharCode(b);
      if (n + c.length > 74) { out += '=\r\n'; n = 0; }
      out += c;
      n += c.length;
    }
    return out;
  };
  return list.map((c) => {
    const l = ['BEGIN:VCARD', `VERSION:${version}`];
    const known = c.firstName || c.lastName;
    l.push(put('N', `${e(known ? c.lastName || '' : c.name)};${e(c.firstName || '')};;;`), put('FN', e(c.name)));
    let item = 0;
    const many = (key: string, vals: Labeled[]) => vals.forEach((x) => {
      const t = VC_TYPE[x.label];
      const type = t ? (old ? `;${t}` : `;TYPE=${version === '4.0' ? t.toLowerCase() : t}`) : '';
      if (t || !x.label) l.push(put(key + type, e(x.value)));
      else { item++; l.push(put(`item${item}.${key}`, e(x.value)), put(`item${item}.X-ABLabel`, e(x.label))); }
    });
    many('EMAIL', emailsOf(c));
    many('TEL', phonesOf(c));
    if (c.company) l.push(put('ORG', e(c.company)));
    if (c.address) l.push(put('ADR', ['', '', c.address.street, c.address.city, c.address.region, c.address.postalCode, c.address.country].map((x) => e(x || '')).join(';')));
    if (c.birthday) {
      const none = c.birthday.startsWith('--');
      l.push(version === '4.0' ? `BDAY:${c.birthday.replace(/(\d)-/g, '$1')}` : none ? `BDAY;X-APPLE-OMIT-YEAR=1604:1604-${c.birthday.slice(2)}` : `BDAY:${c.birthday}`);
    }
    if (c.groups?.length) l.push(put('CATEGORIES', c.groups.map(e).join(',')));
    if (c.favorite) l.push('X-TOOLITYY-FAVORITE:1');
    if (c.notes) l.push(put('NOTE', e(c.notes)));
    l.push('END:VCARD');
    return l.join('\r\n');
  }).join('\r\n') + '\r\n';
}

export type CsvKind = 'excel' | 'google' | 'outlook-fr' | 'outlook-en';
export function toCsv(list: ContactData[], kind: CsvKind = 'excel'): string {
  const heads: string[] = [];
  const lines: Record<string, string>[] = list.map((c) => {
    const o: Record<string, string> = {};
    const put = (h: string, v?: string) => { if (!heads.includes(h)) heads.push(h); o[h] = v || ''; };
    const [mails, tels] = [emailsOf(c), phonesOf(c)];
    const a = c.address || {};
    const first = c.firstName || (c.lastName ? '' : c.name);
    if (kind === 'excel') {
      put('Nom', c.name); put('Prénom', c.firstName); put('Nom de famille', c.lastName);
      put('E-mail', mails[0]?.value); put('Téléphone', tels[0]?.value); put('Société', c.company);
      put('Rue', a.street); put('Code postal', a.postalCode); put('Ville', a.city); put('Région', a.region); put('Pays', a.country);
      put('Anniversaire', c.birthday); put('Groupes', c.groups?.join(', ')); put('Favori', c.favorite ? 'Oui' : ''); put('Notes', c.notes);
      mails.slice(1).forEach((x, i) => put(`E-mail ${i + 2}`, x.value));
      tels.slice(1).forEach((x, i) => put(`Téléphone ${i + 2}`, x.value));
    } else if (kind === 'google') {
      put('First Name', first); put('Last Name', c.lastName); put('Organization Name', c.company); put('Birthday', c.birthday); put('Notes', c.notes);
      put('Labels', ['* myContacts', ...(c.favorite ? ['* starred'] : []), ...(c.groups || [])].join(' ::: '));
      const en: Record<string, string> = { Domicile: 'Home', Travail: 'Work', Mobile: 'Mobile', Autre: 'Other' };
      mails.forEach((x, i) => { put(`E-mail ${i + 1} - Label`, en[x.label] || x.label); put(`E-mail ${i + 1} - Value`, x.value); });
      tels.forEach((x, i) => { put(`Phone ${i + 1} - Label`, en[x.label] || x.label); put(`Phone ${i + 1} - Value`, x.value); });
      if (c.address) { put('Address 1 - Street', a.street); put('Address 1 - City', a.city); put('Address 1 - Region', a.region); put('Address 1 - Postal Code', a.postalCode); put('Address 1 - Country', a.country); }
    } else {
      const fr = kind === 'outlook-fr';
      const t = (f: string, g: string) => (fr ? f : g);
      put(t('Prénom', 'First Name'), first); put(t('Nom', 'Last Name'), c.lastName); put(t('Société', 'Company'), c.company);
      const adr = (f: string, g: string, v?: string) => put(t(`${f} (domicile)`, `Home ${g}`), v);
      adr('Rue', 'Street', a.street); adr('Ville', 'City', a.city); adr('Dép/Région', 'State', a.region); adr('Code postal', 'Postal Code', a.postalCode); adr('Pays/Région', 'Country/Region', a.country);
      const slots: [string, string, string][] = [['Mobile', 'Tél. mobile', 'Mobile Phone'], ['Travail', 'Téléphone (bureau)', 'Business Phone'], ['Domicile', 'Téléphone (domicile)', 'Home Phone'], ['Fax', 'Télécopie (domicile)', 'Home Fax'], ['*', 'Téléphone (autre)', 'Other Phone'], ['*', 'Téléphone 2 (domicile)', 'Home Phone 2'], ['*', 'Téléphone 2 (bureau)', 'Business Phone 2']];
      let left = [...tels];
      for (const [l, f, g] of slots) { const i = l === '*' ? (left.length ? 0 : -1) : left.findIndex((x) => x.label === l); put(t(f, g), i < 0 ? '' : left[i].value); if (i >= 0) left = left.filter((_, j) => j !== i); }
      [1, 2, 3].forEach((n) => put(t(`Adresse de messagerie${n > 1 ? ` ${n}` : ''}`, n > 1 ? `E-mail ${n} Address` : 'E-mail Address'), mails[n - 1]?.value));
      const b = c.birthday && !c.birthday.startsWith('--') ? c.birthday.split('-') : null;
      put(t('Anniversaire', 'Birthday'), b ? (fr ? `${b[2]}/${b[1]}/${b[0]}` : `${+b[1]}/${+b[2]}/${b[0]}`) : '');
      put(t('Catégories', 'Categories'), c.groups?.join(';'));
      put('Notes', [c.notes, ...left.map((x) => `Téléphone : ${x.value}`), ...mails.slice(3).map((x) => `E-mail : ${x.value}`), ...(c.birthday && !b ? [`Anniversaire : ${birthdayText(c.birthday)}`] : [])].filter(Boolean).join('\n'));
    }
    return o;
  });
  const sep = kind === 'excel' || kind === 'outlook-fr' ? ';' : ',';
  // In Excel, a cell starting with = would be run as a formula.
  const cell = (v: string) => `"${(kind === 'excel' && /^(?:[=@]|[+-](?![\d\s().-]+$))/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`;
  return '\ufeff' + [heads, ...lines.map((o) => heads.map((h) => o[h] || ''))].map((r) => r.map((v) => cell(v.trim())).join(sep)).join('\r\n') + '\r\n';
}

// ---------------------------------------------------------------- view

export interface ContactsDeps {
  io: ListIo<Contact>;
  toast(msg: string): void;
  /** Lets the person choose a .csv or .vcf file. */
  pickFile(): Promise<{ name: string; bytes: Uint8Array } | null>;
  saveFile(blob: Blob, name: string): Promise<unknown>;
  composeMail(to: string): void;
  /** Without it, the birthday button is not shown. */
  offerBirthdays?(events: BirthdayEvent[]): void | Promise<void>;
  /** The list has changed, here or in another window. For reading only. */
  onChange?(list: Contact[]): void;
}
export interface ContactsController {
  importFile(name: string, bytes: Uint8Array): void;
  open(id: string): void;
  reload(): Promise<void>;
  /** A form holds changes that were not saved. */
  isEditing(): boolean;
  destroy(): void;
}

const PHONE_LABELS = ['Mobile', 'Domicile', 'Travail', 'Fax', 'Autre'];
const option = (v: string, t: string, cur?: string) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(t)}</option>`;

export async function mountContacts(host: HTMLElement, d: ContactsDeps): Promise<ContactsController> {
  addStyle('t365-ct-style', `
    .ct-grid{display:grid;grid-template-columns:minmax(270px,1fr) minmax(0,1.5fr);gap:16px;align-items:start;}
    .ct-list{max-height:62vh;overflow-y:auto;margin-top:10px;}
    .ct-row{display:flex;gap:8px;align-items:center;width:100%;text-align:left;padding:8px 10px;margin-bottom:5px;border:1px solid var(--t-border);border-radius:9px;background:var(--t-surface-2);color:var(--t-text);font:inherit;cursor:pointer;}
    .ct-row:hover,.ct-row.active{border-color:var(--t-accent);} .ct-row>span{min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
    .ct-form{display:flex;flex-direction:column;gap:10px;} .ct-line{display:flex;gap:6px;margin-bottom:5px;} .ct-line .t-input:first-child{width:120px;flex:none;}
    .ct-undo{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;margin-top:8px;border-radius:8px;background:var(--t-surface-2);border:1px solid var(--t-border);font-size:.82rem;}
    .ct-tbl{width:100%;border-collapse:collapse;font-size:.8rem;} .ct-tbl td,.ct-tbl th{padding:6px;border-bottom:1px solid var(--t-border);text-align:left;overflow-wrap:anywhere;}
    @media(max-width:900px){.ct-grid{grid-template-columns:minmax(0,1fr);}}`);
  host.innerHTML = `<div class="ct-grid">
    <div class="t-card">
      <div class="t-between"><h3 style="margin:0;">Carnet d’adresses (<span data-count>0</span>)</h3><button type="button" class="t-btn t-btn-primary t-btn-sm" data-act="new">+ Nouveau contact</button></div>
      <div class="t-row" style="margin-top:10px;">
        <input class="t-input" type="search" data-q placeholder="Rechercher…" aria-label="Rechercher un contact" />
        <select class="t-select" data-group aria-label="Groupe" style="flex:1;width:auto;"></select>
        <select class="t-select" data-sort aria-label="Trier" style="flex:1;width:auto;">${option('name', 'Par nom affiché')}${option('last', 'Par nom de famille')}${option('company', 'Par société')}${option('recent', 'Modifiés récemment')}</select>
      </div>
      <div data-undo></div>
      <div class="ct-list" data-list></div>
      <div class="t-row" style="margin-top:10px;">
        <button type="button" class="t-btn t-btn-sm" data-act="import">Importer…</button>
        <select class="t-select" data-export aria-label="Exporter" style="width:auto;padding:4px 6px;font-size:.75rem;">
          <option value="">Exporter…</option>${option('vcf3', 'vCard 3.0 (iPhone, Google, Outlook)')}${option('vcf4', 'vCard 4.0')}${option('vcf2', 'vCard 2.1 (anciens téléphones)')}${option('excel', 'Excel (.csv)')}${option('google', 'CSV pour Google')}${option('outlook-fr', 'CSV pour Outlook en français')}${option('outlook-en', 'CSV pour Outlook en anglais')}
        </select>
        <button type="button" class="t-btn t-btn-sm" data-act="dups">Chercher les doublons</button>
        ${d.offerBirthdays ? '<button type="button" class="t-btn t-btn-sm" data-act="bdays">Anniversaires dans l’agenda</button>' : ''}
      </div>
    </div>
    <div class="t-card" data-side></div>
  </div>`;
  const $ = <E extends HTMLElement = HTMLElement>(s: string) => host.querySelector<E>(s)!;
  const store = createListStore<Contact>('contacts', d.io, (e) => d.toast(`Contacts non enregistrés, nouvel essai à la prochaine modification : ${String(e)}`));
  const list = () => store.items().filter((c) => c && c.id);
  const get = (id: string) => list().find((c) => c.id === id);
  type Side = { kind: 'none' } | { kind: 'card'; id: string } | { kind: 'form'; id: string; orig: Contact | null; start: string } | { kind: 'import' } | { kind: 'dups' };
  let side: Side = { kind: 'none' };
  let undo: { label: string; run: () => Promise<unknown> } | null = null;
  let rows: ImportRow[] = [];
  let skipped = new Set<string>();

  const setUndo = (label: string, run: () => Promise<unknown>) => { undo = { label, run }; renderUndo(); };
  function renderUndo() {
    $('[data-undo]').innerHTML = undo ? `<div class="ct-undo" role="status"><span>${esc(undo.label)}</span><button type="button" class="t-btn t-btn-sm" data-act="undo">Annuler</button></div>` : '';
  }
  /** Puts back the cards as they were, and removes those that were added. */
  const restore = (cards: Contact[], added: string[] = []) => store.commit((l) => {
    const kept = l.filter((c) => !added.includes(c.id)).map((c) => cards.find((x) => x.id === c.id) || c);
    return [...cards.filter((c) => !kept.some((x) => x.id === c.id)), ...kept];
  });

  function renderList() {
    const q = $<HTMLInputElement>('[data-q]').value;
    const sel = $<HTMLSelectElement>('[data-group]');
    const groups = [...new Set(list().flatMap((c) => c.groups || []))].sort((a, b) => a.localeCompare(b, 'fr'));
    const html = option('', 'Tous les contacts') + option('*', '★ Favoris') + groups.map((g) => option(`g:${g}`, g)).join('');
    if (sel.dataset.html !== html) { const cur = sel.value; sel.innerHTML = html; sel.dataset.html = html; sel.value = cur; if (sel.selectedIndex < 0) sel.value = ''; }
    const g = sel.value;
    const shown = sortContacts(list().filter((c) => (!g || (g === '*' ? c.favorite : c.groups?.includes(g.slice(2)))) && (!q.trim() || matches(c, q))), $<HTMLSelectElement>('[data-sort]').value as ContactSort);
    const cur = side.kind === 'card' || side.kind === 'form' ? side.id : '';
    $('[data-count]').textContent = String(list().length);
    $('[data-list]').innerHTML = shown.map((c) => `<button type="button" class="ct-row ${c.id === cur ? 'active' : ''}" data-id="${esc(c.id)}"><span><strong>${esc(c.name || 'Sans nom')}</strong>${c.favorite ? ' <span title="Favori">★</span>' : ''}<br><span class="t-muted">${esc([c.company, c.email || c.phone].filter(Boolean).join(' • '))}</span></span></button>`).join('')
      || `<p class="t-muted">${list().length ? 'Aucun contact ne correspond.' : 'Aucun contact. Ajoutez-en un, ou importez ceux de Google, Outlook, iPhone ou Android.'}</p>`;
  }

  function show(next: Side) { side = next; renderSide(); renderList(); }

  function renderSide() {
    const el = $('[data-side]');
    if (side.kind === 'card') {
      const c = get(side.id);
      if (!c) { side = { kind: 'none' }; return renderSide(); }
      const line = (t: string, v: string) => (v ? `<div style="margin-bottom:9px;"><div class="t-label">${esc(t)}</div><div style="white-space:pre-wrap;overflow-wrap:anywhere;">${v}</div></div>` : '');
      el.innerHTML = `<div class="t-between" style="margin-bottom:12px;"><h3 style="margin:0;">${esc(c.name || 'Sans nom')}</h3><div class="t-row">
          <button type="button" class="t-btn t-btn-sm" data-act="fav" aria-pressed="${Boolean(c.favorite)}">${c.favorite ? '★ Favori' : '☆ Ajouter aux favoris'}</button>
          <button type="button" class="t-btn t-btn-sm" data-act="edit">Modifier</button><button type="button" class="t-btn t-btn-sm t-btn-danger" data-act="del">Supprimer</button></div></div>
        ${line('Prénom', esc(c.firstName))}${line('Nom de famille', esc(c.lastName))}${line('Société', esc(c.company))}
        ${emailsOf(c).map((x) => line(x.label ? `E-mail (${x.label})` : 'E-mail', `${esc(x.value)} <button type="button" class="t-btn t-btn-sm t-btn-primary" data-mail="${esc(x.value)}">Écrire un e-mail</button>`)).join('')}
        ${phonesOf(c).map((x) => line(x.label ? `Téléphone (${x.label})` : 'Téléphone', esc(x.value))).join('')}
        ${line('Adresse', esc(addressText(c.address)))}${line('Anniversaire', esc(birthdayText(c.birthday)))}${line('Groupes', esc((c.groups || []).join(', ')))}${line('Notes', esc(c.notes))}`;
    } else if (side.kind === 'none') {
      el.innerHTML = `<h3 style="margin:0 0 8px;">Contacts</h3><p class="t-muted" style="line-height:1.6;">Choisissez un contact dans la liste, ou ajoutez-en un.</p><p class="t-muted" style="line-height:1.6;">Pour reprendre vos contacts : dans Google Contacts, « Exporter » puis « CSV Google » ; dans Outlook, « Gérer les contacts » puis « Exporter » ; sur iCloud, tout sélectionner puis « Exporter vCard » ; sur Android, « Paramètres » puis « Exporter ».</p>`;
    } else if (side.kind === 'form') renderForm(el, side.orig);
    else if (side.kind === 'import') renderImport(el);
    else renderDups(el);
  }

  // --- form
  const lineHtml = (kind: 'mail' | 'tel', x: Labeled) => `<div class="ct-line" data-line="${kind}"><input class="t-input" list="ctLabels" value="${esc(x.label)}" placeholder="Libellé" aria-label="Libellé" /><input class="t-input" type="${kind === 'mail' ? 'email' : 'tel'}" value="${esc(x.value)}" placeholder="${kind === 'mail' ? 'Adresse e-mail' : 'Numéro'}" aria-label="${kind === 'mail' ? 'Adresse e-mail' : 'Numéro de téléphone'}" /><button type="button" class="t-btn t-btn-sm" data-act="rmline" title="Retirer" aria-label="Retirer">✕</button></div>`;
  function renderForm(el: HTMLElement, c: Contact | null) {
    const f = (k: string, label: string, v: unknown, attrs = '') => `<label style="flex:1;min-width:130px;"><span class="t-label">${label}</span><input class="t-input" data-f="${k}" value="${esc(v)}" ${attrs} /></label>`;
    const b = String(c?.birthday || '').match(/^(\d{4}|-)-(\d{2})-(\d{2})$/);
    const lines = (k: 'mail' | 'tel', l: Labeled[]) => (l.length ? l : [{ label: '', value: '' }]).map((x) => lineHtml(k, x)).join('');
    el.innerHTML = `<form class="ct-form" novalidate>
      <h3 style="margin:0;">${c ? 'Modifier le contact' : 'Nouveau contact'}</h3>
      <div class="t-row">${f('firstName', 'Prénom', c?.firstName)}${f('lastName', 'Nom de famille', c?.lastName)}</div>
      <div class="t-row">${f('name', 'Nom affiché', c?.name, 'placeholder="Prénom et nom"')}${f('company', 'Société', c?.company)}</div>
      <datalist id="ctLabels">${PHONE_LABELS.map((l) => `<option value="${l}">`).join('')}</datalist>
      <div><span class="t-label">Adresses e-mail</span><div data-lines="mail">${lines('mail', c ? emailsOf(c) : [])}</div><button type="button" class="t-btn t-btn-sm" data-act="addmail">+ E-mail</button></div>
      <div><span class="t-label">Téléphones</span><div data-lines="tel">${lines('tel', c ? phonesOf(c) : [{ label: 'Mobile', value: '' }])}</div><button type="button" class="t-btn t-btn-sm" data-act="addtel">+ Téléphone</button></div>
      <label><span class="t-label">Rue</span><textarea class="t-textarea" rows="2" data-f="street">${esc(c?.address?.street)}</textarea></label>
      <div class="t-row">${f('postalCode', 'Code postal', c?.address?.postalCode)}${f('city', 'Ville', c?.address?.city)}</div>
      <div class="t-row">${f('region', 'Région', c?.address?.region)}${f('country', 'Pays', c?.address?.country)}</div>
      <div class="t-row">${f('bd', 'Anniversaire : jour', b ? +b[3] : '', 'inputmode="numeric" maxlength="2"')}
        <label style="flex:1;min-width:130px;"><span class="t-label">Mois</span><select class="t-select" data-f="bm"><option value="">—</option>${Array.from({ length: 12 }, (_, i) => option(pad(i + 1), new Date(2000, i, 1).toLocaleDateString('fr-FR', { month: 'long' }), b?.[2])).join('')}</select></label>
        ${f('by', 'Année (facultatif)', b && b[1] !== '-' ? b[1] : '', 'inputmode="numeric" maxlength="4"')}</div>
      ${f('groups', 'Groupes (séparés par des virgules)', (c?.groups || []).join(', '))}
      <label style="display:flex;gap:7px;align-items:center;"><input type="checkbox" data-f="favorite" ${c?.favorite ? 'checked' : ''} /> Favori</label>
      <label><span class="t-label">Notes</span><textarea class="t-textarea" rows="4" data-f="notes">${esc(c?.notes)}</textarea></label>
      <div class="t-row"><button type="submit" class="t-btn t-btn-primary">Enregistrer</button><button type="button" class="t-btn" data-act="cancel">Annuler</button></div>
    </form>`;
    el.querySelector('form')!.addEventListener('submit', (e) => { e.preventDefault(); void saveForm(); });
    el.querySelector<HTMLInputElement>('[data-f="firstName"]')!.focus();
    if (side.kind === 'form') side.start = JSON.stringify(readForm());
  }
  function readForm(): Partial<ContactData> & { badDate?: boolean } {
    const v = (k: string) => $<HTMLInputElement>(`[data-side] [data-f="${k}"]`).value.trim();
    const lines = (k: string) => Array.from(host.querySelectorAll(`[data-line="${k}"]`), (l) => { const [a, b] = Array.from(l.querySelectorAll('input')); return { label: a.value.trim(), value: b.value.trim() }; }).filter((x) => x.value);
    const birthday = v('bd') && v('bm') ? makeDate(Number(v('by')) || 0, Number(v('bm')), Number(v('bd'))) : '';
    return {
      firstName: v('firstName'), lastName: v('lastName'), name: v('name'), company: v('company'), notes: v('notes'),
      emails: lines('mail'), phones: lines('tel'), address: { street: v('street'), postalCode: v('postalCode'), city: v('city'), region: v('region'), country: v('country') },
      birthday: birthday || undefined, badDate: Boolean((v('bd') || v('bm') || v('by')) && (!birthday || (v('by') && !/^\d{4}$/.test(v('by'))))),
      groups: v('groups').split(','), favorite: $<HTMLInputElement>('[data-side] [data-f="favorite"]').checked
    };
  }
  async function saveForm() {
    if (side.kind !== 'form') return;
    const { badDate, ...data } = readForm();
    if (badDate) return d.toast('La date d’anniversaire n’est pas valable. Indiquez au moins le jour et le mois.');
    const { orig, id } = side;
    // A displayed name that was only "first name + surname" follows them.
    if (orig && data.name === orig.name && norm(orig.name) === norm(`${orig.firstName || ''} ${orig.lastName || ''}`)) data.name = '';
    const c = complete(data);
    if (!c.name) return d.toast('Indiquez au moins un nom, une adresse e-mail ou un téléphone.');
    const bad = c.emails?.find((x) => !/^[^\s@]+@[^\s@]+$/.test(x.value));
    if (bad) return d.toast(`Adresse e-mail non valable : ${bad.value}`);
    const now = new Date().toISOString();
    // Only what was changed here is written: another window may have changed the rest.
    const before: Partial<ContactData> = orig ? complete({ ...orig, emails: emailsOf(orig), phones: phonesOf(orig) }) : {};
    const keys = ['name', 'firstName', 'lastName', 'company', 'notes', 'email', 'phone', 'emails', 'phones', 'address', 'birthday', 'groups', 'favorite'];
    const changed = keys.filter((k) => JSON.stringify(c[k]) !== JSON.stringify(before[k]));
    show({ kind: 'none' });
    const p = store.commit((l) => {
      if (!l.some((x) => x.id === id)) return [{ ...(orig || {}), ...c, id, createdAt: orig?.createdAt || now, updatedAt: now } as Contact, ...l];
      return changed.length ? replace(l, id, (x) => {
        const y: Contact = { ...x, updatedAt: now };
        for (const k of changed) if (c[k] === undefined) delete y[k]; else y[k] = c[k];
        return y;
      }) : l;
    });
    show({ kind: 'card', id });
    if (await p) d.toast('Contact enregistré.');
  }
  const formChanged = () => side.kind === 'form' && JSON.stringify(readForm()) !== side.start;
  const leaveForm = async () => !formChanged() || await window.confirm('Abandonner les modifications de ce contact ?');

  // --- import
  function renderImport(el: HTMLElement, format = '', warnings: string[] = []) {
    const dup = rows.filter((r) => r.sameAs).length;
    el.innerHTML = `<div class="t-between" style="margin-bottom:8px;"><h3 style="margin:0;">Aperçu de l’import</h3><button type="button" class="t-btn t-btn-sm" data-act="close">Fermer</button></div>
      <p class="t-muted" style="margin:0 0 8px;">${rows.length} contact(s) lu(s)${format ? ` — ${esc(format)}` : ''}. ${dup ? `${dup} existe(nt) déjà.` : ''}</p>
      ${warnings.map((w) => `<p class="t-muted" style="margin:0 0 8px;color:var(--t-warn);">${esc(w)}</p>`).join('')}
      ${dup ? `<label style="display:block;margin-bottom:8px;"><span class="t-label">Contacts déjà présents</span><select class="t-select" data-dupmode>${option('skip', 'Ne pas les importer')}${option('merge', 'Compléter la fiche existante')}${option('add', 'Les ajouter quand même')}</select></label>` : ''}
      <div style="max-height:52vh;overflow:auto;"><table class="ct-tbl"><thead><tr><th><input type="checkbox" data-all checked aria-label="Tout choisir" /></th><th>Nom</th><th>E-mail</th><th>Téléphone</th><th>Autres renseignements</th></tr></thead><tbody>
      ${rows.map((r, i) => `<tr><td><input type="checkbox" data-row="${i}" checked aria-label="Importer ${esc(r.data.name)}" /></td><td><strong>${esc(r.data.name)}</strong>${r.sameAs ? '<br><span class="t-muted">Déjà présent</span>' : ''}</td><td>${emailsOf(r.data).map((x) => esc(x.value)).join('<br>')}</td><td>${phonesOf(r.data).map((x) => esc(x.value)).join('<br>')}</td><td>${esc([r.data.company, addressText(r.data.address).replace(/\n/g, ', '), birthdayText(r.data.birthday), r.data.notes.slice(0, 90)].filter(Boolean).join(' • '))}</td></tr>`).join('')}</tbody></table></div>
      <div class="t-row" style="margin-top:10px;"><button type="button" class="t-btn t-btn-primary" data-act="doimport" ${rows.length ? '' : 'disabled'}>Importer les contacts cochés</button></div>`;
  }
  async function doImport() {
    const mode = $<HTMLSelectElement>('[data-dupmode]')?.value || 'skip';
    const chosen = Array.from(host.querySelectorAll<HTMLInputElement>('[data-row]:checked'), (b) => rows[Number(b.dataset.row)]);
    const now = new Date().toISOString();
    const fresh = chosen.filter((r) => !r.sameAs || mode === 'add').map((r) => ({ ...r.data, id: newId('ct'), createdAt: now, updatedAt: now }) as Contact);
    const fill = mode === 'merge' ? chosen.filter((r) => r.sameAs) : [];
    const before = [...new Set(fill.map((r) => r.sameAs!))].map((id) => get(id)!).filter(Boolean);
    show({ kind: 'none' });
    if (!fresh.length && !fill.length) return d.toast('Aucun contact à importer.');
    const ok = await store.commit((l) => {
      let out = l;
      for (const r of fill) out = replace(out, r.sameAs!, (x) => ({ ...mergeContacts([x, { ...r.data, id: x.id } as Contact]), updatedAt: now }));
      return [...fresh.filter((c) => !out.some((x) => x.id === c.id)), ...out];
    });
    if (!ok) return;
    const label = `${fresh.length} contact(s) ajouté(s)${before.length ? `, ${before.length} complété(s)` : ''}.`;
    d.toast(label);
    setUndo(label, () => restore(before, fresh.map((c) => c.id)));
  }

  // --- duplicates
  const groupsLeft = () => findDuplicates(list()).filter((g) => !skipped.has(g.ids.join()));
  function renderDups(el: HTMLElement) {
    const groups = groupsLeft();
    el.innerHTML = `<div class="t-between" style="margin-bottom:8px;"><h3 style="margin:0;">Doublons possibles (${groups.length})</h3><button type="button" class="t-btn t-btn-sm" data-act="close">Fermer</button></div>
      <p class="t-muted" style="margin:0 0 10px;">Rien n’est fusionné sans votre accord. Décochez les fiches qui ne sont pas la même personne.</p>
      ${groups.slice(0, 50).map((g) => `<div data-dup="${esc(g.ids.join('\n'))}" style="padding:10px;margin-bottom:10px;border:1px solid var(--t-border);border-radius:9px;background:var(--t-surface-2);">
        <div class="t-label">${esc(g.reasons.join(', '))}</div>
        ${g.ids.map((id) => { const c = get(id)!; return `<label style="display:flex;gap:8px;align-items:flex-start;margin-bottom:5px;"><input type="checkbox" data-dupid="${esc(id)}" checked /><span><strong>${esc(c.name)}</strong> <span class="t-muted">${esc([c.company, ...emailsOf(c).map((x) => x.value), ...phonesOf(c).map((x) => x.value)].filter(Boolean).join(' • '))}</span></span></label>`; }).join('')}
        <div data-preview style="margin:8px 0;padding:8px;border-radius:7px;background:var(--t-surface);font-size:.82rem;"></div>
        <div class="t-row"><button type="button" class="t-btn t-btn-sm t-btn-primary" data-act="merge">Fusionner</button><button type="button" class="t-btn t-btn-sm" data-act="nodup">Ce ne sont pas des doublons</button></div></div>`).join('')}`;
    el.querySelectorAll<HTMLElement>('[data-dup]').forEach(previewDup);
  }
  const chosenDup = (box: HTMLElement) => Array.from(box.querySelectorAll<HTMLInputElement>('[data-dupid]:checked'), (b) => get(b.dataset.dupid!)!).filter(Boolean);
  function previewDup(box: HTMLElement) {
    const cards = chosenDup(box);
    box.querySelector<HTMLButtonElement>('[data-act="merge"]')!.disabled = cards.length < 2;
    const m = cards.length > 1 ? mergeContacts(cards) : null;
    box.querySelector('[data-preview]')!.innerHTML = m ? `<div class="t-label">Résultat de la fusion</div><strong>${esc(m.name)}</strong>${[m.company, ...emailsOf(m).map((x) => x.value), ...phonesOf(m).map((x) => x.value), addressText(m.address), birthdayText(m.birthday), m.notes].filter(Boolean).map((x) => `<div style="white-space:pre-wrap;">${esc(x)}</div>`).join('')}` : '<span class="t-muted">Cochez au moins deux fiches.</span>';
  }
  async function doMerge(box: HTMLElement) {
    const cards = chosenDup(box);
    if (cards.length < 2) return;
    const ids = cards.map((c) => c.id);
    const now = new Date().toISOString();
    const ok = await store.commit((l) => {
      const fresh = ids.map((id) => l.find((c) => c.id === id)).filter(Boolean) as Contact[];
      if (fresh.length < 2) return l;
      const merged = { ...mergeContacts(fresh), updatedAt: now };
      return l.filter((c) => c.id === merged.id || !ids.includes(c.id)).map((c) => (c.id === merged.id ? merged : c));
    });
    if (!ok) return;
    setUndo(`${cards.length} fiches fusionnées en une seule.`, () => restore(ok.filter((c) => ids.includes(c.id))));
    if (side.kind === 'dups') renderSide();
  }

  // --- actions
  function importFile(name: string, bytes: Uint8Array) {
    const p = parseContactsFile(name, bytes);
    if (!p.contacts.length) return d.toast(p.warnings[0] || 'Aucun contact trouvé dans ce fichier.');
    rows = planImport(list(), p.contacts);
    show({ kind: 'import' });
    renderImport($('[data-side]'), p.format, p.warnings);
  }
  async function exportAs(kind: string) {
    const l = sortContacts(list(), 'name');
    if (!l.length) return d.toast('Il n’y a aucun contact à exporter.');
    if (kind.startsWith('vcf')) await d.saveFile(new Blob([toVcf(l, kind === 'vcf2' ? '2.1' : kind === 'vcf4' ? '4.0' : '3.0')], { type: 'text/vcard;charset=utf-8' }), 'mes-contacts.vcf');
    else await d.saveFile(new Blob([toCsv(l, kind as CsvKind)], { type: 'text/csv;charset=utf-8' }), `mes-contacts${kind === 'excel' ? '' : `-${kind}`}.csv`);
  }
  async function act(name: string, el: HTMLElement) {
    const id = side.kind === 'card' ? side.id : '';
    if (name === 'undo') { const u = undo; undo = null; renderUndo(); if (u && await u.run()) d.toast('Action annulée.'); renderSideIfRead(); return; }
    if (name === 'addmail' || name === 'addtel') { const k = name === 'addmail' ? 'mail' : 'tel'; $(`[data-lines="${k}"]`).insertAdjacentHTML('beforeend', lineHtml(k, { label: '', value: '' })); host.querySelector<HTMLInputElement>(`[data-lines="${k}"] .ct-line:last-child input:nth-child(2)`)!.focus(); return; }
    if (name === 'rmline') { el.closest('.ct-line')!.remove(); return; }
    if (name === 'edit') { const c = get(id); if (c) show({ kind: 'form', id, orig: c, start: '' }); return; }
    if (name === 'fav') { const on = !get(id)?.favorite; await store.commit((l) => replace(l, id, (c) => { const x = { ...c, favorite: on }; if (!on) delete (x as Contact).favorite; return x; })); return; }
    if (name === 'del') {
      const c = get(id);
      if (!c) return;
      show({ kind: 'none' });
      const before = await store.commit((l) => l.filter((x) => x.id !== id));
      if (before) setUndo(`« ${c.name} » supprimé.`, () => restore([before.find((x) => x.id === id) || c]));
      return;
    }
    if (name === 'merge') return doMerge(el.closest<HTMLElement>('[data-dup]')!);
    if (name === 'nodup') { skipped.add(el.closest<HTMLElement>('[data-dup]')!.dataset.dup!.split('\n').join()); return renderSide(); }
    if (name === 'doimport') return doImport();
    if (!await leaveForm()) return;
    if (name === 'new') show({ kind: 'form', id: newId('ct'), orig: null, start: '' });
    if (name === 'cancel') show(side.kind === 'form' && side.orig ? { kind: 'card', id: side.id } : { kind: 'none' });
    if (name === 'close') show({ kind: 'none' });
    if (name === 'dups') { skipped = new Set(); show({ kind: 'dups' }); if (!groupsLeft().length) d.toast('Aucun doublon trouvé.'); }
    if (name === 'import') { const f = await d.pickFile(); if (f) importFile(f.name, f.bytes); }
    if (name === 'bdays') { const ev = nextBirthdays(list()); if (!ev.length) d.toast('Aucun contact n’a de date d’anniversaire.'); else await d.offerBirthdays?.(ev); }
  }
  const renderSideIfRead = () => { if (side.kind === 'card' || side.kind === 'dups') renderSide(); };

  const onClick = (e: Event) => {
    const t = e.target as HTMLElement;
    const a = t.closest<HTMLElement>('[data-act]');
    if (a) { void act(a.dataset.act!, a); return; }
    const mail = t.closest<HTMLElement>('[data-mail]');
    if (mail) { d.composeMail(mail.dataset.mail!); return; }
    const row = t.closest<HTMLElement>('[data-id]');
    if (row) void leaveForm().then((ok) => { if (ok) show({ kind: 'card', id: row.dataset.id! }); });
  };
  const onChange = (e: Event) => {
    const t = e.target as HTMLInputElement;
    if (t.matches('[data-group],[data-sort]')) renderList();
    else if (t.matches('[data-export]')) { const v = t.value; t.value = ''; if (v) void exportAs(v); }
    else if (t.matches('[data-all]')) host.querySelectorAll<HTMLInputElement>('[data-row]').forEach((b) => { b.checked = t.checked; });
    else if (t.matches('[data-dupid]')) previewDup(t.closest<HTMLElement>('[data-dup]')!);
  };
  const onInput = (e: Event) => { if ((e.target as HTMLElement).matches('[data-q]')) renderList(); };
  host.addEventListener('click', onClick);
  host.addEventListener('change', onChange);
  host.addEventListener('input', onInput);
  // The form is never redrawn by a change made elsewhere.
  store.subscribe(() => { renderList(); if (side.kind === 'card') renderSide(); d.onChange?.(list()); });
  renderSide();
  await store.init().catch((e) => d.toast(`Contacts illisibles : ${String(e)}`));

  return {
    importFile,
    open: (id) => { void leaveForm().then((ok) => { if (ok) show({ kind: 'card', id }); }); },
    reload: store.reload,
    isEditing: () => formChanged() || store.hasPending(),
    destroy() { store.destroy(); host.removeEventListener('click', onClick); host.removeEventListener('change', onChange); host.removeEventListener('input', onInput); host.innerHTML = ''; }
  };
}
