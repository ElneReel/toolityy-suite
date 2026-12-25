// Reading and writing of .ics texts (RFC 5545) and of invitations (RFC 5546).
import {
  addDays, addMinutes, convertWall, dayIso, dayNum, isAllDay, isKnownZone, msToZoned, newId, newUid, parseRule, formatRule, weekday, zoneOffset, DAY_CODES,
  type CalEvent
} from './calendarModel';

export interface Prop { name: string; params: Record<string, string>; value: string }
export interface Comp { name: string; props: Prop[]; children: Comp[] }

// ------------------------------------------------------------- syntax
function parseLine(line: string): Prop | null {
  let quoted = false;
  let colon = -1;
  const cuts: number[] = [];
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') quoted = !quoted;
    else if (!quoted && c === ';') cuts.push(i);
    else if (!quoted && c === ':') { colon = i; break; }
  }
  if (colon < 1) return null;
  const bits: string[] = [];
  let from = 0;
  for (const c of [...cuts, colon]) { bits.push(line.slice(from, c)); from = c + 1; }
  const params: Record<string, string> = {};
  for (const b of bits.slice(1)) {
    const eq = b.indexOf('=');
    if (eq > 0) params[b.slice(0, eq).toUpperCase()] = b.slice(eq + 1);
  }
  // "group.SUMMARY" is written by some programs.
  return { name: bits[0].toUpperCase().replace(/^.*\./, ''), params, value: line.slice(colon + 1) };
}

export function parseComponents(text: string): Comp {
  const root: Comp = { name: '', props: [], children: [] };
  const stack = [root];
  for (const line of text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n')) {
    if (!line.trim()) continue;
    const p = parseLine(line);
    if (!p) continue;
    if (p.name === 'BEGIN') {
      const c: Comp = { name: p.value.trim().toUpperCase(), props: [], children: [] };
      stack[stack.length - 1].children.push(c);
      stack.push(c);
    } else if (p.name === 'END') {
      if (stack.length > 1 && stack[stack.length - 1].name === p.value.trim().toUpperCase()) stack.pop();
    } else stack[stack.length - 1].props.push(p);
  }
  return root;
}

/** Lines of 75 bytes at most, never cutting a character. */
function fold(line: string): string {
  const enc = new TextEncoder();
  let out = '', size = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (size + n > 74) { out += '\r\n '; size = 1; }
    out += ch;
    size += n;
  }
  return out;
}

export function writeComponent(c: Comp): string {
  const lines = [`BEGIN:${c.name}`];
  for (const p of c.props) lines.push(fold(`${p.name}${Object.entries(p.params).map(([k, v]) => `;${k}=${v}`).join('')}:${p.value}`));
  return [...lines, ...c.children.map(writeComponent), `END:${c.name}`].join('\r\n');
}

const escText = (s: string) => s.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/([;,])/g, '\\$1');
const unescText = (s: string) => s.replace(/\\([\\;,nN])/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c));
const get = (c: Comp, name: string) => c.props.find((p) => p.name === name);
const val = (c: Comp, name: string) => get(c, name)?.value.trim() ?? '';
const textOf = (c: Comp, name: string) => unescText(val(c, name));
export const mailOf = (p?: Prop) => (p?.value || '').trim().replace(/^mailto:/i, '');
const unquote = (s = '') => s.replace(/^"|"$/g, '');

// --------------------------------------------------------- time zones
/** Names used by Outlook and Exchange. */
const WINDOWS_ZONES: Record<string, string> = {
  'romance standard time': 'Europe/Paris', 'w. europe standard time': 'Europe/Berlin', 'central europe standard time': 'Europe/Budapest',
  'central european standard time': 'Europe/Warsaw', 'gmt standard time': 'Europe/London', 'greenwich standard time': 'Atlantic/Reykjavik',
  'e. europe standard time': 'Europe/Chisinau', 'fle standard time': 'Europe/Kiev', 'gtb standard time': 'Europe/Bucharest',
  'russian standard time': 'Europe/Moscow', 'turkey standard time': 'Europe/Istanbul', 'eastern standard time': 'America/New_York',
  'central standard time': 'America/Chicago', 'mountain standard time': 'America/Denver', 'us mountain standard time': 'America/Phoenix',
  'pacific standard time': 'America/Los_Angeles', 'atlantic standard time': 'America/Halifax', 'newfoundland standard time': 'America/St_Johns',
  'canada central standard time': 'America/Regina', 'alaskan standard time': 'America/Anchorage', 'hawaiian standard time': 'Pacific/Honolulu',
  'e. south america standard time': 'America/Sao_Paulo', 'argentina standard time': 'America/Buenos_Aires', 'sa pacific standard time': 'America/Bogota',
  'morocco standard time': 'Africa/Casablanca', 'w. central africa standard time': 'Africa/Lagos', 'egypt standard time': 'Africa/Cairo',
  'south africa standard time': 'Africa/Johannesburg', 'israel standard time': 'Asia/Jerusalem', 'arab standard time': 'Asia/Riyadh',
  'arabian standard time': 'Asia/Dubai', 'india standard time': 'Asia/Kolkata', 'se asia standard time': 'Asia/Bangkok',
  'china standard time': 'Asia/Shanghai', 'singapore standard time': 'Asia/Singapore', 'tokyo standard time': 'Asia/Tokyo',
  'korea standard time': 'Asia/Seoul', 'aus eastern standard time': 'Australia/Sydney', 'new zealand standard time': 'Pacific/Auckland',
  utc: 'UTC', gmt: 'UTC', 'coordinated universal time': 'UTC', 'etc/utc': 'UTC'
};

const offsetMs = (s: string) => {
  const m = s.match(/^([+-])(\d{2})(\d{2})/);
  return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) * 60000 : NaN;
};

/** null when the zone cannot be identified: the hour is then kept as written, and reported. */
function resolveZone(tzid: string, cal: Comp): string | null {
  const id = unquote(tzid).trim();
  const known = WINDOWS_ZONES[id.toLowerCase()];
  if (known) return known;
  if (isKnownZone(id)) return id;
  const tail = id.match(/([A-Za-z_]+\/[A-Za-z_]+(?:\/[A-Za-z_]+)?)$/)?.[1];
  if (tail && isKnownZone(tail)) return tail;
  // A made-up name: look for a zone with the same winter and summer offsets.
  const z = cal.children.find((c) => c.name === 'VTIMEZONE' && val(c, 'TZID') === id);
  if (!z) return null;
  const std = z.children.filter((c) => c.name === 'STANDARD').pop();
  const dst = z.children.filter((c) => c.name === 'DAYLIGHT').pop();
  const a = offsetMs(val(std ?? dst ?? z, 'TZOFFSETTO'));
  const b = dst ? offsetMs(val(dst, 'TZOFFSETTO')) : a;
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  const y = new Date().getUTCFullYear();
  const month = dst ? Number(val(dst, 'RRULE').match(/BYMONTH=(\d+)/)?.[1] || val(dst, 'DTSTART').slice(4, 6)) : 0;
  for (const tz of Object.values(WINDOWS_ZONES)) {
    const jan = zoneOffset(Date.UTC(y, 0, 5), tz), jul = zoneOffset(Date.UTC(y, 6, 5), tz);
    if (Math.min(jan, jul) !== Math.min(a, b) || Math.max(jan, jul) !== Math.max(a, b)) continue;
    if (!dst) return tz;
    const t = transitions(tz, y).find((x) => x.to > x.from);
    if (t && Number(msToZoned(t.at - 1, tz).slice(5, 7)) === month) return tz;
  }
  return null;
}

function transitions(tz: string, year: number): { at: number; from: number; to: number }[] {
  const out: { at: number; from: number; to: number }[] = [];
  let t = Date.UTC(year, 0, 1);
  let off = zoneOffset(t, tz);
  for (let d = 1; d <= 366; d++) {
    const next = t + 86400000;
    const o = zoneOffset(next, tz);
    if (o !== off) {
      let lo = t, hi = next;
      while (hi - lo > 60000) { const mid = lo + Math.floor((hi - lo) / 120000) * 60000; if (zoneOffset(mid, tz) === off) lo = mid; else hi = mid; }
      out.push({ at: hi, from: off, to: o });
      off = o;
    }
    t = next;
  }
  return out;
}

const fmtOffset = (ms: number) => {
  const m = Math.abs(Math.round(ms / 60000));
  return `${ms < 0 ? '-' : '+'}${String(Math.floor(m / 60)).padStart(2, '0')}${String(m % 60).padStart(2, '0')}`;
};
const prop = (name: string, value: string, params: Record<string, string> = {}): Prop => ({ name, params, value });
const basic = (wall: string) => (wall.length > 10 ? `${wall.replace(/[-:]/g, '')}00` : wall.replace(/-/g, ''));

export function timeZoneComponent(tz: string, year: number): Comp {
  const list = transitions(tz, year);
  const children: Comp[] = list.map((t) => {
    // Clock before the change; its place in the month is checked on the following years.
    const wall = (x: { at: number }) => addMinutes(msToZoned(x.at - 60000, tz), 1);
    const w = wall(t);
    const place = (iso: string) => {
      const n = dayNum(iso), dom = Number(iso.slice(8, 10));
      const len = new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), 0)).getUTCDate();
      return { month: Number(iso.slice(5, 7)), day: DAY_CODES[weekday(n)], nth: Math.ceil(dom / 7), isLast: dom + 7 > len };
    };
    const seen = [0, 1, 2, 3, 4].map((i) => transitions(tz, year + i).find((x) => (x.to > x.from) === (t.to > t.from))).filter(Boolean).map((x) => place(wall(x!)));
    const p = seen[0];
    const nth = seen.every((s) => s.isLast) ? -1 : seen.every((s) => s.nth === p.nth) ? p.nth : 0;
    const regular = nth && seen.every((s) => s.month === p.month && s.day === p.day);
    return {
      name: t.to > t.from ? 'DAYLIGHT' : 'STANDARD', children: [],
      props: [prop('DTSTART', basic(w)), prop('TZOFFSETFROM', fmtOffset(t.from)), prop('TZOFFSETTO', fmtOffset(t.to)),
        ...(regular ? [prop('RRULE', `FREQ=YEARLY;BYMONTH=${p.month};BYDAY=${nth}${p.day}`)] : [])]
    };
  });
  if (!children.length) {
    const o = fmtOffset(zoneOffset(Date.UTC(year, 0, 1), tz));
    children.push({ name: 'STANDARD', props: [prop('DTSTART', '19700101T000000'), prop('TZOFFSETFROM', o), prop('TZOFFSETTO', o)], children: [] });
  }
  return { name: 'VTIMEZONE', props: [prop('TZID', tz)], children };
}

// ------------------------------------------------------------ reading
interface When { wall: string; allDay: boolean; tz?: string; unknownZone?: string }

function readWhen(value: string, params: Record<string, string>, cal: Comp): When | null {
  const m = value.trim().match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
  if (!m) return null;
  const day = `${m[1]}-${m[2]}-${m[3]}`;
  if (dayIso(dayNum(day)) !== day) return null;
  if (!m[4]) return { wall: day, allDay: true };
  const wall = `${day}T${m[4]}:${m[5]}`;
  if (m[7]) return { wall, allDay: false, tz: 'UTC' };
  if (!params.TZID) return { wall, allDay: false };
  const tz = resolveZone(params.TZID, cal);
  return tz ? { wall, allDay: false, tz } : { wall, allDay: false, unknownZone: unquote(params.TZID) };
}

function durationMinutes(v: string): number | null {
  const m = v.trim().match(/^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  if (!m) return null;
  const n = (i: number) => Number(m[i] || 0);
  return (m[1] === '-' ? -1 : 1) * (n(2) * 10080 + n(3) * 1440 + n(4) * 60 + n(5) + Math.round(n(6) / 60));
}

/** In the zone and form (day or hour) of the event. */
const aligned = (w: When, ev: CalEvent) =>
  isAllDay(ev) ? w.wall.slice(0, 10) : w.allDay ? `${w.wall}T${ev.time}` : w.tz && ev.tz && w.tz !== ev.tz ? convertWall(w.wall, w.tz, ev.tz) : w.wall;

const listOf = (c: Comp, name: string, cal: Comp, ev: CalEvent) =>
  [...new Set(c.props.filter((p) => p.name === name).flatMap((p) => p.value.split(',').map((v) => readWhen(v.split('/')[0], p.params, cal)))
    .filter((w): w is When => Boolean(w)).map((w) => aligned(w, ev)))].sort();

export interface ParsedIcs {
  isCalendar: boolean;
  method: string;
  /** Exceptions are linked to their series through `seriesId`. */
  events: CalEvent[];
  /** Same order as `events`. */
  comps: Comp[];
  unreadable: number;
  unknownZones: string[];
}

export function parseIcs(text: string, color = '#2563eb'): ParsedIcs {
  const root = parseComponents(text);
  const cals = root.children.filter((c) => c.name === 'VCALENDAR');
  const out: ParsedIcs = { isCalendar: cals.length > 0, method: cals.length ? val(cals[0], 'METHOD').toUpperCase() : '', events: [], comps: [], unreadable: 0, unknownZones: [] };
  const zones = new Set<string>();
  for (const cal of cals) {
    const list = cal.children.filter((c) => c.name === 'VEVENT').map((c) => ({ c, ev: null as CalEvent | null }));
    // Series first, so that the exceptions find their time zone.
    list.sort((a, b) => Number(Boolean(get(a.c, 'RECURRENCE-ID'))) - Number(Boolean(get(b.c, 'RECURRENCE-ID'))));
    const masters = new Map<string, CalEvent>();
    for (const item of list) {
      const { c } = item;
      const ds = get(c, 'DTSTART');
      const s = ds && readWhen(ds.value, ds.params, cal);
      if (!s) { out.unreadable++; continue; }
      if (s.unknownZone) zones.add(s.unknownZone);
      const ev: CalEvent = {
        id: newId(), title: textOf(c, 'SUMMARY') || 'Rendez-vous', color: /^#[0-9a-f]{6}$/i.test(val(c, 'X-TOOLITYY-COLOR')) ? val(c, 'X-TOOLITYY-COLOR') : color,
        date: s.wall.slice(0, 10), time: s.allDay ? '' : s.wall.slice(11), uid: val(c, 'UID') || newUid()
      };
      if (s.allDay) ev.allDay = true;
      if (s.tz) ev.tz = s.tz;
      const de = get(c, 'DTEND');
      const e = de && readWhen(de.value, de.params, cal);
      const dur = val(c, 'DURATION') ? durationMinutes(val(c, 'DURATION')) : null;
      if (s.allDay) {
        // The end written in the file is the day after the last one.
        const last = e ? addDays(e.wall, -1) : dur ? addDays(ev.date, Math.ceil(dur / 1440) - 1) : ev.date;
        if (last > ev.date) ev.endDate = last;
      } else {
        const end = e ? aligned(e, ev) : dur && dur > 0 ? addMinutes(s.wall, dur) : '';
        if (end && end > s.wall) {
          ev.endTime = end.slice(11);
          if (end.slice(0, 10) !== ev.date) ev.endDate = end.slice(0, 10);
        }
      }
      if (textOf(c, 'LOCATION')) ev.location = textOf(c, 'LOCATION');
      if (textOf(c, 'DESCRIPTION')) ev.notes = textOf(c, 'DESCRIPTION');
      if (Number(val(c, 'SEQUENCE'))) ev.sequence = Number(val(c, 'SEQUENCE'));
      if (get(c, 'ORGANIZER')) ev.organizer = mailOf(get(c, 'ORGANIZER'));
      const alarm = readAlarm(c);
      if (alarm !== undefined) ev.reminder = alarm;
      const rule = val(c, 'RRULE');
      if (rule) {
        ev.rrule = rule;
        const u = rule.match(/UNTIL=(\d{8}T\d{6}Z)/i);
        // UNTIL is written in universal time: brought back to the clock of the event.
        if (u && !s.allDay && s.tz && s.tz !== 'UTC') {
          const w = convertWall(`${u[1].slice(0, 4)}-${u[1].slice(4, 6)}-${u[1].slice(6, 8)}T${u[1].slice(9, 11)}:${u[1].slice(11, 13)}`, 'UTC', s.tz);
          ev.rrule = rule.replace(u[1], basic(w));
        } else if (u) ev.rrule = rule.replace(u[1], u[1].slice(0, -1));
        const parsed = parseRule(ev.rrule);
        if (parsed) ev.rrule = formatRule(parsed);
      }
      const ex = listOf(c, 'EXDATE', cal, ev);
      const rd = listOf(c, 'RDATE', cal, ev);
      if (ex.length) ev.exdates = ex;
      if (rd.length) ev.rdates = rd;
      const ri = get(c, 'RECURRENCE-ID');
      const r = ri && readWhen(ri.value, ri.params, cal);
      if (r) {
        const m = masters.get(ev.uid!);
        ev.recurrenceId = aligned(r, m ?? ev);
        if (m) ev.seriesId = m.id;
      } else masters.set(ev.uid!, ev);
      item.ev = ev;
      out.events.push(ev);
      out.comps.push(c);
    }
  }
  // A cancelled occurrence is an exception of its series; a cancelled event is not shown.
  if (out.method !== 'CANCEL') {
    const byId = new Map(out.events.map((e) => [e.id, e]));
    const keep = out.events.map((e, i) => {
      if (val(out.comps[i], 'STATUS').toUpperCase() !== 'CANCELLED') return true;
      const m = e.seriesId ? byId.get(e.seriesId) : undefined;
      if (m && e.recurrenceId) m.exdates = [...new Set([...(m.exdates || []), e.recurrenceId])].sort();
      return false;
    });
    out.events = out.events.filter((_, i) => keep[i]);
    out.comps = out.comps.filter((_, i) => keep[i]);
  }
  out.unknownZones = [...zones];
  return out;
}

function readAlarm(c: Comp): number | undefined {
  const list = c.children.filter((a) => a.name === 'VALARM' && val(a, 'ACTION').toUpperCase() !== 'NONE').flatMap((a) => {
    const t = get(a, 'TRIGGER');
    if (!t || t.params.VALUE === 'DATE-TIME' || (t.params.RELATED || '').toUpperCase() === 'END') return [];
    const m = durationMinutes(t.value);
    return m !== null && m <= 0 ? [-m || 0] : [];
  });
  return list.length ? Math.min(...list) : undefined;
}

// ------------------------------------------------------------ writing
const utcStamp = (d = new Date()) => `${d.toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`;

function whenProp(name: string, wall: string, ev: CalEvent): Prop {
  if (wall.length === 10) return prop(name, basic(wall), { VALUE: 'DATE' });
  if (ev.tz === 'UTC') return prop(name, `${basic(wall)}Z`);
  return prop(name, basic(wall), ev.tz ? { TZID: ev.tz } : {});
}

function ruleValue(ev: CalEvent): string {
  const r = parseRule(ev.rrule);
  if (!r) return ev.rrule || '';
  const until = r.until;
  r.until = undefined;
  const parts = formatRule(r).split(';');
  if (until) {
    const v = isAllDay(ev) ? basic(until.slice(0, 10)) : ev.tz ? `${basic(ev.tz === 'UTC' ? until : convertWall(until, ev.tz, 'UTC'))}Z` : basic(until);
    parts.splice(1, 0, `UNTIL=${v}`);
  }
  return parts.join(';');
}

const GROUPS = {
  title: ['SUMMARY'], when: ['DTSTART', 'DTEND', 'DURATION'], rule: ['RRULE'], exdates: ['EXDATE'], rdates: ['RDATE'],
  location: ['LOCATION'], notes: ['DESCRIPTION'], recurrenceId: ['RECURRENCE-ID']
} as const;
type Group = keyof typeof GROUPS;

/** Properties of one group; `series` gives its zone to the identifier of an exception. */
function groupProps(g: Group, ev: CalEvent, series: CalEvent): Prop[] {
  switch (g) {
    case 'title': return [prop('SUMMARY', escText(ev.title))];
    case 'when': {
      if (isAllDay(ev)) return [whenProp('DTSTART', ev.date, ev), whenProp('DTEND', addDays(ev.endDate && ev.endDate > ev.date ? ev.endDate : ev.date, 1), ev)];
      const out = [whenProp('DTSTART', `${ev.date}T${ev.time}`, ev)];
      if (ev.endTime) out.push(whenProp('DTEND', `${ev.endDate || ev.date}T${ev.endTime}`, ev));
      return out;
    }
    case 'rule': return ev.rrule ? [prop('RRULE', ruleValue(ev))] : [];
    case 'exdates': return (ev.exdates || []).map((d) => whenProp('EXDATE', d, ev));
    case 'rdates': return (ev.rdates || []).map((d) => whenProp('RDATE', d, ev));
    case 'location': return ev.location ? [prop('LOCATION', escText(ev.location))] : [];
    case 'notes': return ev.notes ? [prop('DESCRIPTION', escText(ev.notes))] : [];
    case 'recurrenceId': return ev.recurrenceId ? [whenProp('RECURRENCE-ID', ev.recurrenceId, series)] : [];
  }
}

const alarmOf = (ev: CalEvent): Comp[] => (typeof ev.reminder === 'number' ? [{
  name: 'VALARM', children: [],
  props: [prop('ACTION', 'DISPLAY'), prop('DESCRIPTION', escText(ev.title)), prop('TRIGGER', ev.reminder ? `-PT${ev.reminder}M` : 'PT0M')]
}] : []);

function freshEvent(ev: CalEvent, series: CalEvent, withColor: boolean): Comp {
  return {
    name: 'VEVENT', children: alarmOf(ev),
    props: [prop('UID', series.uid || ev.uid || newUid()), prop('DTSTAMP', utcStamp()), ...(ev.sequence ? [prop('SEQUENCE', String(ev.sequence))] : []),
      ...(Object.keys(GROUPS) as Group[]).flatMap((g) => groupProps(g, ev, series)),
      ...(withColor ? [prop('X-TOOLITYY-COLOR', ev.color)] : [])]
  };
}

function zonesFor(events: CalEvent[]): Comp[] {
  const years = new Map<string, number>();
  for (const e of events) if (e.tz && e.tz !== 'UTC' && !isAllDay(e)) years.set(e.tz, Math.min(years.get(e.tz) ?? 9999, Number(e.date.slice(0, 4))));
  return [...years].map(([tz, y]) => timeZoneComponent(tz, y));
}

const envelope = (children: Comp[], method?: string): Comp => ({
  name: 'VCALENDAR', children,
  props: [prop('VERSION', '2.0'), prop('PRODID', '-//Toolityy//Toolityy Suite//FR'), prop('CALSCALE', 'GREGORIAN'), ...(method ? [prop('METHOD', method)] : [])]
});

const seriesOf = (e: CalEvent, byId: Map<string, CalEvent>) => (e.seriesId && byId.get(e.seriesId)) || e;

export function exportIcs(events: CalEvent[], withColor = true): string {
  const byId = new Map(events.map((e) => [e.id, e]));
  return `${writeComponent(envelope([...zonesFor(events), ...events.map((e) => freshEvent(e, seriesOf(e, byId), withColor))]))}\r\n`;
}

/**
 * Writes the changes of an event in the text received from the server: guests,
 * attachments and everything this program does not know are left as they are.
 */
export function patchIcs(base: string, events: CalEvent[]): string {
  const root = parseComponents(base);
  const cal = root.children.find((c) => c.name === 'VCALENDAR');
  if (!cal) return exportIcs(events, false);
  const old = parseIcs(base);
  const byId = new Map(events.map((e) => [e.id, e]));
  const nodes = cal.children.filter((c) => c.name === 'VEVENT');
  const keyOf = (c: Comp) => {
    const u = val(c, 'UID'), r = get(c, 'RECURRENCE-ID');
    return `${u}|${r ? `${r.params.TZID || ''}${r.value.trim()}` : ''}`;
  };
  const nodeByKey = new Map(nodes.map((c) => [keyOf(c), c]));
  const oldByRec = new Map(old.events.map((e, i) => [e.recurrenceId || '', { ev: e, node: nodeByKey.get(keyOf(old.comps[i])) }]));
  const masterNode = oldByRec.get('')?.node;
  const oldIds = new Map(old.events.map((e) => [e.id, e]));
  const vevents = events.map((ev) => {
    const series = seriesOf(ev, byId);
    const hit = oldByRec.get(ev.recurrenceId || '');
    if (!hit?.node) {
      const c = freshEvent(ev, series, false);
      const people = (masterNode?.props || []).filter((p) => p.name === 'ORGANIZER' || p.name === 'ATTENDEE');
      return { ...c, props: [...c.props, ...people] };
    }
    const { ev: was, node } = hit;
    const wasSeries = seriesOf(was, oldIds);
    let props = [...node.props];
    let changed = false;
    for (const g of Object.keys(GROUPS) as Group[]) {
      const now = groupProps(g, ev, series);
      if (JSON.stringify(now) === JSON.stringify(groupProps(g, was, wasSeries))) continue;
      const names = GROUPS[g] as readonly string[];
      props = [...props.filter((p) => !names.includes(p.name)), ...now];
      changed = true;
    }
    let children = node.children;
    if (ev.reminder !== was.reminder) { children = [...children.filter((c) => c.name !== 'VALARM'), ...alarmOf(ev)]; changed = true; }
    if (changed) {
      const seq = Math.max(ev.sequence || 0, (was.sequence || 0) + 1);
      props = [...props.filter((p) => !['SEQUENCE', 'DTSTAMP', 'LAST-MODIFIED'].includes(p.name)), prop('SEQUENCE', String(seq)), prop('DTSTAMP', utcStamp()), prop('LAST-MODIFIED', utcStamp())];
    }
    return { ...node, props, children };
  });
  const rest = cal.children.filter((c) => c.name !== 'VEVENT');
  const have = new Set(rest.filter((c) => c.name === 'VTIMEZONE').map((c) => val(c, 'TZID')));
  const zones = zonesFor(events).filter((z) => !have.has(val(z, 'TZID')));
  return `${writeComponent({ ...cal, props: cal.props.filter((p) => p.name !== 'METHOD'), children: [...rest, ...zones, ...vevents] })}\r\n`;
}

// -------------------------------------------------------- invitations
export type Answer = 'ACCEPTED' | 'TENTATIVE' | 'DECLINED';

export interface Invitation {
  method: 'REQUEST' | 'CANCEL';
  events: CalEvent[];
  main: CalEvent;
  organizer: string;
  organizerName: string;
  attendees: { email: string; name: string; partstat: string }[];
  stamp: string;
  unknownZones: string[];
  comps: Comp[];
}

const isAddress = (s: string) => /^[^\s<>,;"]+@[^\s<>,;"]+$/.test(s);

/** null when the text is not a request or a cancellation one can answer. */
export function readInvitation(ics: string): Invitation | null {
  const p = parseIcs(ics);
  if ((p.method !== 'REQUEST' && p.method !== 'CANCEL') || !p.events.length) return null;
  const main = p.events[0];
  // One message, one event: anything else would be answered for the wrong one.
  if (p.events.some((e) => e.uid !== main.uid) || !val(p.comps[0], 'UID')) return null;
  const org = get(p.comps[0], 'ORGANIZER');
  const organizer = mailOf(org);
  if (!isAddress(organizer)) return null;
  return {
    method: p.method, events: p.events, main, organizer, organizerName: unquote(org?.params.CN), unknownZones: p.unknownZones, comps: p.comps,
    stamp: val(p.comps[0], 'DTSTAMP'),
    attendees: p.comps[0].props.filter((x) => x.name === 'ATTENDEE').map((x) => ({ email: mailOf(x), name: unquote(x.params.CN), partstat: (x.params.PARTSTAT || 'NEEDS-ACTION').toUpperCase() }))
  };
}

/** The answer describes one guest only, and names the exact version answered (RFC 5546, 3.2.3). */
export function buildReply(inv: Invitation, email: string, name: string, answer: Answer): string {
  if (!isAddress(email)) throw new Error('Adresse invalide.');
  const people = inv.comps[0].props.filter((x) => x.name === 'ATTENDEE');
  const mine = people.find((x) => mailOf(x).toLowerCase() === email.toLowerCase());
  const cn = (unquote(mine?.params.CN) || name).replace(/["\r\n]/g, '');
  const attendee = prop('ATTENDEE', `mailto:${mine ? mailOf(mine) : email}`, { ...(cn ? { CN: `"${cn}"` } : {}), PARTSTAT: answer });
  const copy = (c: Comp, names: string[]) => names.flatMap((n) => { const x = get(c, n); return x ? [x] : []; });
  const events: Comp[] = inv.comps.map((c) => ({
    name: 'VEVENT', children: [],
    props: [...copy(c, ['UID', 'SEQUENCE', 'RECURRENCE-ID', 'ORGANIZER']), attendee, prop('DTSTAMP', utcStamp()), ...copy(c, ['DTSTART', 'DTEND', 'DURATION', 'RRULE', 'SUMMARY', 'LOCATION'])]
  }));
  return `${writeComponent(envelope([...zonesFor(inv.events), ...events], 'REPLY'))}\r\n`;
}

/** True when this message is older than the version already in the calendar. */
export function isOutdated(inv: Invitation, events: CalEvent[]): boolean {
  const known = events.filter((e) => e.uid === inv.main.uid && (e.recurrenceId || '') === (inv.main.recurrenceId || '') && e.stamp);
  return known.some((e) => (e.sequence || 0) > (inv.main.sequence || 0) || ((e.sequence || 0) === (inv.main.sequence || 0) && e.stamp! > inv.stamp));
}

/** Puts the answer in the calendar. A refusal only updates an event already there. */
export function applyInvitation(events: CalEvent[], inv: Invitation, answer: Answer): CalEvent[] {
  const mine = events.filter((e) => e.uid === inv.main.uid);
  if (answer === 'DECLINED' && !mine.length) return events;
  const master = mine.find((e) => !e.recurrenceId);
  const idMap = new Map<string, string>();
  for (const e of inv.events) {
    const same = mine.find((x) => (x.recurrenceId || '') === (e.recurrenceId || ''));
    idMap.set(e.id, same?.id || e.id);
  }
  const fresh = inv.events.map((e): CalEvent => {
    const was = mine.find((x) => x.id === idMap.get(e.id));
    return {
      ...e, id: idMap.get(e.id)!, partstat: answer, stamp: inv.stamp, color: was?.color || e.color,
      reminder: was?.reminder ?? e.reminder ?? 15, calId: was?.calId ?? master?.calId,
      seriesId: e.seriesId ? idMap.get(e.seriesId) : e.recurrenceId ? master?.id : undefined
    };
  });
  const ids = new Set(fresh.map((e) => e.id));
  // A new version of the whole series replaces its exceptions; a single occurrence replaces only itself.
  const whole = inv.events.some((e) => !e.recurrenceId);
  return [...events.filter((e) => !ids.has(e.id) && !(whole && e.uid === inv.main.uid)), ...fresh];
}

/** Only after the user agreed to it. */
export function applyCancellation(events: CalEvent[], inv: Invitation): CalEvent[] {
  if (inv.events.some((e) => !e.recurrenceId)) return events.filter((e) => e.uid !== inv.main.uid);
  const ids = new Set(inv.events.map((e) => e.recurrenceId!));
  return events
    .filter((e) => !(e.uid === inv.main.uid && e.recurrenceId && ids.has(e.recurrenceId)))
    .map((e) => (e.uid === inv.main.uid && !e.recurrenceId ? { ...e, exdates: [...new Set([...(e.exdates || []), ...ids])].sort() } : e));
}
