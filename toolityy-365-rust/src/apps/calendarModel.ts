// Events, time zones and recurrence (RFC 5545). No interface code here.
//
// Dates are "wall clock" texts: "2026-03-29" for a whole day, "2026-03-29T10:00"
// otherwise, read in the time zone of the event (`tz`). Without `tz`, the event
// keeps its hour wherever the computer is, like every event saved before 1.0.38.

export interface CalEvent {
  id: string;
  title: string;
  date: string;
  time: string;
  color: string;
  /** Last day included, for whole days as well. */
  endDate?: string;
  endTime?: string;
  allDay?: boolean;
  tz?: string;
  location?: string;
  notes?: string;
  /** Stored without "RRULE:", UNTIL being in the time zone of the event. */
  rrule?: string;
  exdates?: string[];
  rdates?: string[];
  /** This row replaces the occurrence `recurrenceId` of the event `seriesId`. */
  seriesId?: string;
  recurrenceId?: string;
  uid?: string;
  sequence?: number;
  /** Minutes before the start. */
  reminder?: number;
  /** Synchronised calendar; absent = only on this computer. */
  calId?: string;
  organizer?: string;
  partstat?: string;
  /** DTSTAMP of the last invitation applied. */
  stamp?: string;
}

export interface Rule {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  interval: number;
  count?: number;
  until?: string;
  byDay: { n: number; d: number }[];
  byMonthDay: number[];
  byMonth: number[];
  bySetPos: number[];
  wkst: number;
}

export interface Occurrence {
  ev: CalEvent;
  /** The event carrying the rule; same as `ev` for a single event. */
  master: CalEvent;
  /** Identifies the occurrence in its series, null for a single event. */
  recId: string | null;
  /** In the time zone of the computer. */
  start: string;
  end: string;
  allDay: boolean;
}

export type Scope = 'one' | 'following' | 'all';

const DAY = 86400000;
export const DAY_CODES = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
const pad = (n: number, l = 2) => String(n).padStart(l, '0');

export const newId = () => `ev_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
export const newUid = () => `${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}@toolityy`;
export const isAllDay = (e: CalEvent) => Boolean(e.allDay || !e.time);

// ---------------------------------------------------------------- days
export function dayNum(iso: string): number {
  return Math.round(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) / DAY);
}
export function dayIso(n: number): string {
  const d = new Date(n * DAY);
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}
export const addDays = (iso: string, n: number) => dayIso(dayNum(iso) + n);
/** 0 = Monday. */
export const weekday = (n: number) => (((n + 3) % 7) + 7) % 7;
const daysIn = (y: number, m0: number) => new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();
const ymd = (y: number, m0: number, d: number) => Math.round(Date.UTC(y, m0, d) / DAY);

/** Today on this computer; `toISOString()` would give the day in London. */
export function localIso(d = new Date()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
export function localWall(d = new Date()): string {
  return `${localIso(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export function isValidDate(iso: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) && dayIso(dayNum(iso)) === iso;
}

// ---------------------------------------------------------- time zones
export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

const formats = new Map<string, Intl.DateTimeFormat | null>();
function zoneFormat(tz: string): Intl.DateTimeFormat | null {
  let f = formats.get(tz);
  if (f === undefined) {
    try {
      f = new Intl.DateTimeFormat('en-US', {
        timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric'
      });
    } catch { f = null; }
    formats.set(tz, f);
  }
  return f;
}
export const isKnownZone = (tz: string) => zoneFormat(tz) !== null;

const wallToUtc = (wall: string) =>
  Date.UTC(Number(wall.slice(0, 4)), Number(wall.slice(5, 7)) - 1, Number(wall.slice(8, 10)), Number(wall.slice(11, 13) || 0), Number(wall.slice(14, 16) || 0));
const utcToWall = (ms: number) => {
  const d = new Date(ms);
  return `${dayIso(Math.floor(ms / DAY))}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
};

export function zoneOffset(ms: number, tz: string): number {
  if (tz === 'UTC') return 0;
  const f = zoneFormat(tz);
  if (!f) return 0;
  const p: Record<string, number> = {};
  for (const x of f.formatToParts(ms)) if (x.type !== 'literal') p[x.type] = Number(x.value);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

/** An hour skipped by daylight saving moves forward, an hour lived twice is the first one (RFC 5545). */
export function zonedToMs(wall: string, tz: string): number {
  const utc = wallToUtc(wall);
  const before = zoneOffset(utc - DAY, tz);
  const after = zoneOffset(utc + DAY, tz);
  if (zoneOffset(utc - before, tz) === before) return utc - before;
  if (zoneOffset(utc - after, tz) === after) return utc - after;
  return utc - before;
}
export const msToZoned = (ms: number, tz: string) => utcToWall(ms + zoneOffset(ms, tz));
export function convertWall(wall: string, from: string | undefined, to: string): string {
  return msToZoned(zonedToMs(wall, from || to), to);
}

/** Minutes added to the hour written on the clock. */
export const addMinutes = (wall: string, min: number) => utcToWall(wallToUtc(wall) + min * 60000);
export const minutesBetween = (a: string, b: string) => Math.round((wallToUtc(b) - wallToUtc(a)) / 60000);

// --------------------------------------------------------------- rules
/** null when the rule uses something this program cannot compute. */
export function parseRule(text: string | undefined): Rule | null {
  if (!text) return null;
  const r: Rule = { freq: 'DAILY', interval: 1, byDay: [], byMonthDay: [], byMonth: [], bySetPos: [], wkst: 0 };
  let freq = false;
  const ints = (v: string, max: number) => {
    const l = v.split(',').map(Number);
    return l.every((n) => Number.isInteger(n) && n !== 0 && Math.abs(n) <= max) ? l : null;
  };
  for (const part of text.replace(/^RRULE:/i, '').split(';')) {
    if (!part.trim()) continue;
    const [k, v = ''] = part.trim().toUpperCase().split('=');
    if (k === 'FREQ') {
      if (!['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(v)) return null;
      r.freq = v as Rule['freq'];
      freq = true;
    } else if (k === 'INTERVAL') {
      r.interval = Number(v);
      if (!Number.isInteger(r.interval) || r.interval < 1) return null;
    } else if (k === 'COUNT') {
      r.count = Number(v);
      if (!Number.isInteger(r.count) || r.count < 1) return null;
    } else if (k === 'UNTIL') {
      const m = v.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})\d{0,2}Z?)?$/);
      if (!m) return null;
      r.until = `${m[1]}-${m[2]}-${m[3]}T${m[4] ?? '23'}:${m[5] ?? '59'}`;
    } else if (k === 'BYDAY') {
      for (const x of v.split(',')) {
        const m = x.match(/^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$/);
        if (!m) return null;
        r.byDay.push({ n: Number(m[1] || 0), d: DAY_CODES.indexOf(m[2]) });
      }
    } else if (k === 'BYMONTHDAY' || k === 'BYMONTH' || k === 'BYSETPOS') {
      const l = ints(v, k === 'BYMONTH' ? 12 : k === 'BYMONTHDAY' ? 31 : 366);
      if (!l || (k === 'BYMONTH' && l.some((n) => n < 1))) return null;
      if (k === 'BYMONTHDAY') r.byMonthDay = l; else if (k === 'BYMONTH') r.byMonth = l; else r.bySetPos = l;
    } else if (k === 'WKST') {
      r.wkst = DAY_CODES.indexOf(v);
      if (r.wkst < 0) return null;
    } else return null;
  }
  if (!freq || (r.count && r.until)) return null;
  if (r.byDay.some((x) => x.n) && (r.freq === 'DAILY' || r.freq === 'WEEKLY')) return null;
  if (r.freq === 'WEEKLY' && r.byMonthDay.length) return null;
  return r;
}

export function formatRule(r: Rule): string {
  const out = [`FREQ=${r.freq}`];
  if (r.interval > 1) out.push(`INTERVAL=${r.interval}`);
  if (r.count) out.push(`COUNT=${r.count}`);
  if (r.until) out.push(`UNTIL=${r.until.replace(/[-:]/g, '')}00`);
  if (r.byMonth.length) out.push(`BYMONTH=${r.byMonth.join(',')}`);
  if (r.byMonthDay.length) out.push(`BYMONTHDAY=${r.byMonthDay.join(',')}`);
  if (r.byDay.length) out.push(`BYDAY=${r.byDay.map((x) => `${x.n || ''}${DAY_CODES[x.d]}`).join(',')}`);
  if (r.bySetPos.length) out.push(`BYSETPOS=${r.bySetPos.join(',')}`);
  if (r.wkst) out.push(`WKST=${DAY_CODES[r.wkst]}`);
  return out.join(';');
}

function daysOfMonth(r: Rule, y: number, m0: number, startDay: number): number[] {
  const len = daysIn(y, m0);
  const first = ymd(y, m0, 1);
  if (r.byMonthDay.length) {
    const days = r.byMonthDay.map((d) => (d > 0 ? d : len + d + 1)).filter((d) => d >= 1 && d <= len).map((d) => first + d - 1);
    return r.byDay.length ? days.filter((n) => r.byDay.some((b) => b.d === weekday(n))) : days;
  }
  if (r.byDay.length) return pickWeekdays(r.byDay, first, len);
  // A month without this day has no occurrence: 31 April does not exist.
  return startDay <= len ? [first + startDay - 1] : [];
}

function pickWeekdays(by: Rule['byDay'], first: number, len: number): number[] {
  const out: number[] = [];
  for (const { n, d } of by) {
    const all: number[] = [];
    for (let i = (d - weekday(first) + 7) % 7; i < len; i += 7) all.push(first + i);
    if (!n) out.push(...all);
    else { const x = n > 0 ? all[n - 1] : all[all.length + n]; if (x !== undefined) out.push(x); }
  }
  return out;
}

/** Days of the occurrences up to `last`, in order. The first day is always one of them. */
export function* ruleDays(r: Rule, start: number, last: number): Generator<number> {
  const s = new Date(start * DAY);
  const y0 = s.getUTCFullYear(), m0 = s.getUTCMonth(), d0 = s.getUTCDate();
  const okMonth = (n: number) => !r.byMonth.length || r.byMonth.includes(new Date(n * DAY).getUTCMonth() + 1);
  let made = 1;
  if (start > last) return;
  yield start;
  for (let i = 0; ; i++) {
    const step = i * r.interval;
    let from: number;
    let days: number[];
    if (r.freq === 'DAILY') {
      from = start + step;
      const dom = new Date(from * DAY);
      const len = daysIn(dom.getUTCFullYear(), dom.getUTCMonth());
      days = okMonth(from)
        && (!r.byDay.length || r.byDay.some((b) => b.d === weekday(from)))
        && (!r.byMonthDay.length || r.byMonthDay.some((d) => (d > 0 ? d : len + d + 1) === dom.getUTCDate())) ? [from] : [];
    } else if (r.freq === 'WEEKLY') {
      from = start - ((weekday(start) - r.wkst + 7) % 7) + step * 7;
      days = (r.byDay.length ? r.byDay.map((b) => b.d) : [weekday(start)]).map((d) => from + ((d - r.wkst + 7) % 7)).filter(okMonth);
    } else if (r.freq === 'MONTHLY') {
      const m = m0 + step;
      const y = y0 + Math.floor(m / 12);
      from = ymd(y, m % 12, 1);
      days = okMonth(from) ? daysOfMonth(r, y, m % 12, d0) : [];
    } else {
      const y = y0 + step;
      from = ymd(y, 0, 1);
      if (!r.byMonth.length && !r.byMonthDay.length && r.byDay.length) days = pickWeekdays(r.byDay, from, ymd(y + 1, 0, 1) - from);
      else {
        const months = r.byMonth.length ? r.byMonth.map((m) => m - 1) : r.byMonthDay.length ? [...Array(12).keys()] : [m0];
        days = months.flatMap((m) => daysOfMonth(r, y, m, d0));
      }
    }
    if (from > last || from > 2932896) return; // 31/12/9999
    days = [...new Set(days)].sort((a, b) => a - b);
    if (r.bySetPos.length) days = days.filter((_, k) => r.bySetPos.includes(k + 1) || r.bySetPos.includes(k - days.length));
    for (const n of days) {
      if (n <= start) continue;
      if (n > last || (r.count && made >= r.count)) return;
      made++;
      yield n;
    }
    if (r.count && made >= r.count) return;
  }
}

/** Identifiers of the occurrences computed by the rule, exceptions included, up to a day. */
export function* recIds(master: CalEvent, last: number): Generator<string> {
  const allDay = isAllDay(master);
  const suffix = allDay ? '' : `T${master.time}`;
  const rule = parseRule(master.rrule);
  if (!rule) { yield master.date + suffix; return; }
  let end = last;
  if (rule.until) end = Math.min(end, dayNum(rule.until));
  let first = true;
  for (const n of ruleDays(rule, dayNum(master.date), end)) {
    const id = dayIso(n) + suffix;
    if (!first && rule.until && !allDay && id > rule.until) return;
    first = false;
    yield id;
  }
}

const inSeries = (master: CalEvent, recId: string) => {
  const day = dayNum(recId);
  for (const id of recIds(master, day)) if (id === recId) return true;
  return Boolean(master.rdates?.includes(recId));
};

// -------------------------------------------------------- occurrences
const startOf = (e: CalEvent) => (isAllDay(e) ? e.date : `${e.date}T${e.time}`);
const endOf = (e: CalEvent) =>
  isAllDay(e) ? (e.endDate && e.endDate > e.date ? e.endDate : e.date)
    : e.endTime ? `${e.endDate || e.date}T${e.endTime}` : startOf(e);

function occurrence(ev: CalEvent, master: CalEvent, recId: string | null, zone: string): Occurrence {
  const allDay = isAllDay(ev);
  let start = startOf(ev), end = endOf(ev);
  if (recId && ev === master) {
    end = allDay ? addDays(recId, dayNum(end) - dayNum(start)) : addMinutes(recId, minutesBetween(start, end));
    start = recId;
  }
  if (!allDay) {
    if (end < start) end = start;
    start = convertWall(start, ev.tz, zone);
    end = convertWall(end, ev.tz, zone);
  }
  return { ev, master, recId, start, end, allDay };
}

/** Everything that takes place between two days included, sorted. */
export function expandEvents(events: CalEvent[], from: string, to: string, zone = localZone()): Occurrence[] {
  const byId = new Map(events.map((e) => [e.id, e]));
  const replaced = new Map<string, Set<string>>();
  for (const e of events) {
    if (e.seriesId && e.recurrenceId && byId.has(e.seriesId)) {
      if (!replaced.has(e.seriesId)) replaced.set(e.seriesId, new Set());
      replaced.get(e.seriesId)!.add(e.recurrenceId);
    }
  }
  const out: Occurrence[] = [];
  const add = (o: Occurrence) => {
    if (o.start.slice(0, 10) > to) return;
    // Ending at midnight is not being there the next day.
    const lastDay = !o.allDay && o.end > o.start && o.end.endsWith('T00:00') ? addDays(o.end.slice(0, 10), -1) : o.end.slice(0, 10);
    if (lastDay >= from) out.push(o);
  };
  for (const e of events) {
    if (!isValidDate(e.date)) continue;
    const master = e.seriesId ? byId.get(e.seriesId) : undefined;
    if (master && e.recurrenceId) { add(occurrence(e, master, e.recurrenceId, zone)); continue; }
    if (!e.rrule && !e.rdates?.length) { add(occurrence(e, e, null, zone)); continue; }
    const span = Math.max(0, dayNum(endOf(e)) - dayNum(e.date));
    const low = dayNum(from) - span - 2;
    const high = dayNum(to) + 2;
    const skip = new Set([...(e.exdates || []), ...(replaced.get(e.id) || [])]);
    const ids = new Set<string>();
    for (const id of recIds(e, high)) if (dayNum(id) >= low) ids.add(id);
    for (const id of e.rdates || []) if (dayNum(id) >= low && dayNum(id) <= high) ids.add(id);
    for (const id of ids) if (!skip.has(id)) add(occurrence(e, e, id, zone));
  }
  return out.sort((a, b) => (a.start.slice(0, 10) === b.start.slice(0, 10) && a.allDay !== b.allDay ? (a.allDay ? -1 : 1)
    : a.start.localeCompare(b.start) || a.ev.title.localeCompare(b.ev.title)));
}

export const coversDay = (o: Occurrence, iso: string) =>
  o.start.slice(0, 10) <= iso && (o.end.slice(0, 10) > iso || (o.end.slice(0, 10) === iso && (o.allDay || o.end === o.start || !o.end.endsWith('T00:00'))));

// ------------------------------------------------------------ editing
/** What the form gives, in the time zone of the computer. */
export interface EventPatch {
  title: string;
  color: string;
  allDay: boolean;
  start: string;
  /** Whole days: last day included. Empty: no known end. */
  end: string;
  rrule?: string;
  location?: string;
  notes?: string;
  reminder?: number;
  calId?: string;
}

const clean = (e: CalEvent): CalEvent => {
  const o = { ...e } as unknown as Record<string, unknown>;
  for (const k of Object.keys(o)) if (o[k] === undefined || (Array.isArray(o[k]) && !(o[k] as unknown[]).length)) delete o[k];
  return o as unknown as CalEvent;
};

type Placement = Pick<CalEvent, 'date' | 'time' | 'endDate' | 'endTime' | 'allDay'>;
function placed(p: EventPatch, tz: string | undefined, zone: string): Placement {
  if (p.allDay) {
    const d = p.start.slice(0, 10), e = p.end.slice(0, 10);
    return { date: d, time: '', allDay: true, endDate: e > d ? e : undefined, endTime: undefined };
  }
  const conv = (w: string) => (tz && tz !== zone ? convertWall(w, zone, tz) : w);
  const s = conv(p.start);
  const e = p.end && p.end >= p.start ? conv(p.end) : '';
  return {
    date: s.slice(0, 10), time: s.slice(11, 16), allDay: undefined,
    endTime: e ? e.slice(11, 16) : undefined,
    endDate: e && e.slice(0, 10) !== s.slice(0, 10) ? e.slice(0, 10) : undefined
  };
}

const fields = (p: EventPatch) => ({
  title: p.title, color: p.color, location: p.location || undefined, notes: p.notes || undefined, reminder: p.reminder
});

/** The first day of a weekly rule must be one of the chosen days. */
export function snapToRule(date: string, rrule: string | undefined): string {
  const r = parseRule(rrule);
  if (!r || r.freq !== 'WEEKLY' || !r.byDay.length) return date;
  for (let i = 0; i < 7; i++) if (r.byDay.some((b) => b.d === weekday(dayNum(date) + i))) return addDays(date, i);
  return date;
}

function snapped(e: CalEvent): CalEvent {
  const days = dayNum(snapToRule(e.date, e.rrule)) - dayNum(e.date);
  return days ? { ...e, date: addDays(e.date, days), endDate: e.endDate ? addDays(e.endDate, days) : undefined } : e;
}

export function createEvent(p: EventPatch, zone = localZone()): CalEvent {
  const tz = p.allDay ? undefined : zone;
  return clean(snapped({ id: newId(), uid: newUid(), ...fields(p), ...placed(p, tz, zone), tz, rrule: p.rrule || undefined, calId: p.calId }));
}

const moveRecId = (id: string, days: number, target: CalEvent) =>
  addDays(id.slice(0, 10), days) + (isAllDay(target) ? '' : `T${target.time}`);

/** Occurrences changed one by one that the new rule no longer produces become ordinary events. */
function reattach(list: CalEvent[], master: CalEvent): CalEvent[] {
  return list.map((e) => {
    if (e.seriesId !== master.id || !e.recurrenceId || (master.rrule && inSeries(master, e.recurrenceId))) return e;
    return clean({ ...e, seriesId: undefined, recurrenceId: undefined, uid: newUid() });
  });
}

function untilBefore(master: CalEvent, recId: string): string {
  const r = parseRule(master.rrule)!;
  r.count = undefined;
  r.until = isAllDay(master) ? `${addDays(recId, -1)}T23:59` : addMinutes(recId, -1);
  return formatRule(r);
}

const countBefore = (master: CalEvent, recId: string) => {
  let n = 0;
  for (const id of recIds(master, dayNum(recId))) { if (id >= recId) break; n++; }
  return n;
};

export function editOccurrence(events: CalEvent[], occ: Occurrence, p: EventPatch, scope: Scope, zone = localZone()): CalEvent[] {
  const { ev, master, recId } = occ;
  const bump = (e: CalEvent) => ({ ...e, sequence: (e.sequence || 0) + 1 });
  // A whole-day event that gets an hour belongs to the time zone of the computer.
  const tz = p.allDay ? undefined : isAllDay(ev) ? zone : ev.tz;
  let place = placed(p, tz, zone);
  if (!recId) {
    const next = snapped({ ...ev, ...fields(p), ...place, tz, rrule: p.rrule || undefined, calId: p.calId ?? ev.calId });
    return events.map((e) => (e.id === ev.id ? clean(bump(next)) : e));
  }
  if (scope === 'one') {
    if (ev !== master) return events.map((e) => (e.id === ev.id ? clean(bump({ ...ev, ...fields(p), ...place, tz })) : e));
    const { rrule: _r, exdates: _x, rdates: _d, ...rest } = master;
    return [...events, clean(bump({ ...rest, ...fields(p), ...place, tz, id: newId(), seriesId: master.id, recurrenceId: recId }))];
  }
  if (scope === 'following' && !(parseRule(master.rrule) && countBefore(master, recId) > 0)) scope = 'all';
  const same = (a?: string, b?: string) => (a || '') === (b || '');
  if (ev !== master && place.date === ev.date && same(place.time, ev.time) && same(place.endDate, ev.endDate) && same(place.endTime, ev.endTime)) {
    // The hour of an occurrence moved alone is not the hour of the others.
    const gap = master.endDate ? dayNum(master.endDate) - dayNum(master.date) : 0;
    const day = recId.slice(0, 10);
    place = { date: day, time: master.time, allDay: master.allDay, endTime: master.endTime, endDate: gap ? addDays(day, gap) : undefined };
  }
  const days = dayNum(place.date) - dayNum(recId);
  const span = place.endDate ? dayNum(place.endDate) - dayNum(place.date) : 0;

  if (scope === 'all') {
    // The first day moves only by what the user changed, whichever occurrence was open.
    const base = addDays(master.date, days);
    const next = snapped({ ...master, ...fields(p), ...place, tz, date: base, endDate: span ? addDays(base, span) : undefined, rrule: p.rrule || undefined });
    const move = (id: string) => moveRecId(id, days, next);
    next.exdates = p.rrule ? master.exdates?.map(move) : undefined;
    next.rdates = p.rrule ? master.rdates?.map(move) : undefined;
    const list = events.map((e) => (e.id === master.id ? clean(bump(next))
      : e.seriesId === master.id && e.recurrenceId ? { ...e, recurrenceId: move(e.recurrenceId) } : e));
    return reattach(list, next);
  }

  const oldRule = parseRule(master.rrule);
  const newRule = parseRule(p.rrule);
  if (newRule?.count && oldRule?.count === newRule.count) newRule.count = Math.max(1, newRule.count - countBefore(master, recId));
  const next = snapped({
    ...master, ...fields(p), ...place, tz, id: newId(), uid: newUid(), sequence: undefined,
    rrule: newRule ? formatRule(newRule) : undefined, organizer: undefined, partstat: undefined, stamp: undefined
  });
  const later = (id: string) => id >= recId;
  const move = (id: string) => moveRecId(id, days, next);
  next.exdates = newRule ? master.exdates?.filter(later).map(move) : undefined;
  next.rdates = newRule ? master.rdates?.filter(later).map(move) : undefined;
  const kept = clean(bump({
    ...master, rrule: untilBefore(master, recId),
    exdates: master.exdates?.filter((x) => !later(x)), rdates: master.rdates?.filter((x) => !later(x))
  }));
  const list = events
    // The occurrence being edited is now the first one of the new series.
    .filter((e) => !(e.seriesId === master.id && e.recurrenceId === recId))
    .map((e) => (e.id === master.id ? kept
      : e.seriesId === master.id && e.recurrenceId && later(e.recurrenceId)
        ? { ...e, seriesId: next.id, uid: next.uid, recurrenceId: move(e.recurrenceId) } : e));
  return reattach([...list, clean(next)], next);
}

export function deleteOccurrence(events: CalEvent[], occ: Occurrence, scope: Scope): CalEvent[] {
  const { ev, master, recId } = occ;
  if (!recId) return events.filter((e) => e.id !== ev.id);
  if (scope === 'following' && !(parseRule(master.rrule) && countBefore(master, recId) > 0)) scope = 'all';
  if (scope === 'all') return events.filter((e) => e.id !== master.id && e.seriesId !== master.id);
  const sequence = (master.sequence || 0) + 1;
  if (scope === 'one') {
    return events.filter((e) => !(e.seriesId === master.id && e.recurrenceId === recId))
      .map((e) => (e.id === master.id ? { ...e, sequence, exdates: [...new Set([...(e.exdates || []), recId])].sort() } : e));
  }
  return events.filter((e) => !(e.seriesId === master.id && e.recurrenceId && e.recurrenceId >= recId))
    .map((e) => (e.id === master.id ? clean({
      ...e, sequence, rrule: untilBefore(master, recId),
      exdates: e.exdates?.filter((x) => x < recId), rdates: e.rdates?.filter((x) => x < recId)
    }) : e));
}

// --------------------------------------------------------------- texts
const DAY_NAMES = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
const RANKS: Record<string, string> = { 1: 'premier', 2: 'deuxième', 3: 'troisième', 4: 'quatrième', 5: 'cinquième', '-1': 'dernier' };
export const frDay = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });

export function describeRule(rrule: string | undefined, date: string): string {
  if (!rrule) return 'Ne se répète pas';
  const r = parseRule(rrule);
  if (!r) return 'Répétition particulière, affichée à sa première date seulement';
  const n = r.interval;
  let t: string;
  if (r.freq === 'DAILY') t = n > 1 ? `Tous les ${n} jours` : 'Tous les jours';
  else if (r.freq === 'WEEKLY') {
    const list = (r.byDay.length ? r.byDay.map((b) => b.d) : [weekday(dayNum(date))]).sort((a, b) => a - b).map((d) => DAY_NAMES[d]);
    t = `${n > 1 ? `Toutes les ${n} semaines` : 'Toutes les semaines'}, le ${list.length > 1 ? `${list.slice(0, -1).join(', ')} et ${list[list.length - 1]}` : list[0]}`;
  } else {
    const every = r.freq === 'MONTHLY' ? (n > 1 ? `Tous les ${n} mois` : 'Tous les mois') : n > 1 ? `Tous les ${n} ans` : 'Tous les ans';
    const pos = r.byDay.length === 1 ? r.byDay[0].n || r.bySetPos[0] || 0 : 0;
    const dom = r.byMonthDay[0] || Number(date.slice(8, 10));
    const month = r.freq === 'YEARLY' ? ` ${new Date(`${date}T12:00:00`).toLocaleDateString('fr-FR', { month: 'long' })}` : '';
    t = pos ? `${every}, le ${RANKS[pos] || `${pos}e`} ${DAY_NAMES[r.byDay[0].d]}` : dom === -1 ? `${every}, le dernier jour du mois` : `${every}, le ${dom === 1 ? '1er' : dom}${month}`;
    if (!pos && dom > 28 && r.freq === 'MONTHLY') t += ' (les mois plus courts sont sautés)';
    if (!pos && dom === 29 && r.freq === 'YEARLY' && date.slice(5, 7) === '02') t += ' (années bissextiles seulement)';
  }
  if (r.count) t += `, ${r.count} fois`;
  if (r.until) t += `, jusqu’au ${frDay(r.until)}`;
  return t;
}

// ----------------------------------------------------------- reminders
export interface Reminder { key: string; at: number; occ: Occurrence }

/** Reminders to show in the interval ]from, to] (milliseconds). */
export function dueReminders(events: CalEvent[], from: number, to: number, zone = localZone()): Reminder[] {
  const withReminder = events.filter((e) => typeof e.reminder === 'number');
  if (!withReminder.length) return [];
  const ahead = Math.max(...withReminder.map((e) => e.reminder!)) * 60000;
  const list = expandEvents(events, msToZoned(from, zone).slice(0, 10), msToZoned(to + ahead + DAY, zone).slice(0, 10), zone);
  return list.flatMap((occ) => {
    if (typeof occ.ev.reminder !== 'number' || occ.ev.partstat === 'DECLINED') return [];
    // A whole day has no hour: its reminder is counted from 9 in the morning.
    const start = zonedToMs(occ.allDay ? `${occ.start}T09:00` : occ.start, zone);
    const at = start - occ.ev.reminder * 60000;
    return at > from && at <= to ? [{ key: `${occ.ev.id}|${occ.start}`, at, occ }] : [];
  });
}
