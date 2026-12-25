/**
 * Calendar page: month, week and day, form, import/export, reminders and online
 * calendars. The dates themselves are computed in calendarModel.ts.
 */
import { rustApi, type CalAccount, type CalRemote } from '../api/tauriBridge';
import { showUndoBar } from '../utils/undoBar';
import {
  addDays, addMinutes, coversDay, createEvent, dayNum, deleteOccurrence, describeRule, dueReminders, editOccurrence, expandEvents, formatRule,
  frDay, localIso, localWall, minutesBetween, newUid, parseRule, weekday, type CalEvent, type EventPatch, type Occurrence, type Rule, type Scope
} from './calendarModel';
import { emptyState, replaceFeed, syncCalendar, type CalSyncState } from './calendarSync';
import { createListStore, storeIo } from './contactsApp';
import { exportIcs, parseIcs } from './ics';
import { addStyle, escHtml as esc } from './richMailEditor';

export interface CalendarHost {
  openModal(html: string): HTMLElement;
  closeModal(): void;
  showToast(msg: string): void;
  save(blob: Blob, name: string): Promise<unknown>;
  /** Only one window reminds and synchronises. */
  mainWindow: boolean;
  isVisible(): boolean;
  /** The home page also shows the day. */
  changed(): void;
}
interface OnlineCal {
  id: string; kind: 'caldav' | 'feed'; accountId: string; url: string; name: string; color: string; writable: boolean;
  lastOk?: number; error?: string;
}

let h: CalendarHost;
const store = createListStore<CalEvent>('calendar', storeIo('calendar', rustApi.storeGet, rustApi.storeSet), (e) => h?.showToast('Le calendrier n’a pas pu être enregistré : ' + String(e)));
const onlineStore = createListStore<OnlineCal>('calendars_online', storeIo('calendars_online', rustApi.storeGet, rustApi.storeSet));
/** Events deleted by the user in a synchronised calendar: `calendar|uid`. */
const deletedStore = createListStore<{ id: string }>('calendar_deleted', storeIo('calendar_deleted', rustApi.storeGet, rustApi.storeSet));

const view = { mode: (localStorage.getItem('t365_cal_mode') || 'month') as 'month' | 'week' | 'day', day: localIso() };
const COLORS: [string, string][] = [['#2563eb', 'Général'], ['#059669', 'Famille / Perso'], ['#dc2626', 'Important'], ['#7c3aed', 'Travail'], ['#d97706', 'Santé'], ['#475569', 'Autre']];
const DAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
const RANK = ['', 'premier', 'deuxième', 'troisième', 'quatrième'];

export const calendarEvents = () => store.items();
export const todayOccurrences = () => { const d = localIso(); return expandEvents(store.items(), d, d); };
export const occurrenceTime = (o: Occurrence) => (o.allDay ? 'Journée' : o.start.slice(11, 16));

// --------------------------------------------------------------- changes
/** Rows of `after` that differ, by identifier. */
export function diffEvents(before: CalEvent[], after: CalEvent[]): { ids: Set<string>; rows: CalEvent[]; old: CalEvent[] } {
  const was = new Map(before.map((e) => [e.id, JSON.stringify(e)]));
  const rows = after.filter((e) => was.get(e.id) !== JSON.stringify(e));
  const now = new Set(after.map((e) => e.id));
  const ids = new Set([...rows.map((e) => e.id), ...before.filter((e) => !now.has(e.id)).map((e) => e.id)]);
  return { ids, rows, old: before.filter((e) => ids.has(e.id)) };
}

/** A series and its exceptions share their identity and their calendar. */
function tidy(list: CalEvent[], uid: string): CalEvent[] {
  const byId = new Map(list.map((e) => [e.id, e]));
  return list.map((e) => {
    const m = e.seriesId ? byId.get(e.seriesId) : undefined;
    if (!m) return e;
    const u = m.uid || (m.calId ? uid : undefined);
    return e.calId === m.calId && (e.uid === u || !u) ? e : { ...e, calId: m.calId, uid: u ?? e.uid };
  }).map((e) => (e.calId && !e.uid ? { ...e, uid } : e));
}

async function putRows(ids: Set<string>, rows: CalEvent[]): Promise<boolean> {
  if (!ids.size) return true;
  return (await store.commit((l) => [...l.filter((e) => !ids.has(e.id)), ...rows])) !== null;
}

/** Saves a change made by the user. Returns the function that undoes it. */
export async function changeEvents(fn: (list: CalEvent[]) => CalEvent[]): Promise<(() => Promise<void>) | null> {
  const before = store.items();
  const after = tidy(fn(before), newUid());
  const d = diffEvents(before, after);
  const keys = (l: CalEvent[]) => new Set(l.filter((e) => e.calId && e.uid).map((e) => `${e.calId}|${e.uid}`));
  const had = keys(before), has = keys(after);
  const gone = [...had].filter((k) => !has.has(k)), back = [...has].filter((k) => !had.has(k));
  const mark = (add: string[], drop: string[]) => (add.length || drop.length
    ? deletedStore.commit((l) => [...l.filter((x) => !add.includes(x.id) && !drop.includes(x.id)), ...add.map((id) => ({ id }))]) : null);
  if (!await putRows(d.ids, d.rows)) return null;
  await mark(gone, back);
  return async () => { await putRows(d.ids, d.old); await mark(back, gone); };
}

async function changeWithUndo(fn: (list: CalEvent[]) => CalEvent[], text: string): Promise<void> {
  const undo = await changeEvents(fn);
  if (undo) showUndoBar(() => text, 'Annuler', () => void undo());
}

// --------------------------------------------------------------- the page
const frMonth = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
const frLong = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const monday = (iso: string) => addDays(iso, -weekday(dayNum(iso)));
function addMonths(iso: string, n: number): string {
  const d = new Date(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1 + n, 1, 12);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(last, Number(iso.slice(8, 10))));
  return localIso(d);
}
const onlineOf = (e: CalEvent) => (e.calId ? onlineStore.items().find((c) => c.id === e.calId) : undefined);
const readOnly = (e: CalEvent) => { const c = onlineOf(e); return Boolean(c && !c.writable); };
const faded = (o: Occurrence) => (o.ev.partstat === 'DECLINED' ? 'opacity:.55;text-decoration:line-through;' : '');
const hint = (o: Occurrence) => [o.ev.title, o.allDay ? 'Toute la journée' : `${o.start.slice(11, 16)}${o.end > o.start ? ` – ${o.end.slice(11, 16)}` : ''}`, o.ev.location, onlineOf(o.ev)?.name].filter(Boolean).join('\n');

/** Side by side when they overlap. */
export function columns(list: Occurrence[]): { o: Occurrence; col: number; of: number }[] {
  const out: { o: Occurrence; col: number; of: number }[] = [];
  let group: { o: Occurrence; col: number; of: number }[] = [];
  let ends: string[] = [];
  const close = () => { for (const g of group) g.of = ends.length; out.push(...group); group = []; ends = []; };
  for (const o of list) {
    const end = minutesBetween(o.start, o.end) < 30 ? addMinutes(o.start, 30) : o.end;
    if (ends.length && ends.every((x) => x <= o.start)) close();
    let col = ends.findIndex((x) => x <= o.start);
    if (col < 0) { col = ends.length; ends.push(end); } else ends[col] = end;
    group.push({ o, col, of: 1 });
  }
  close();
  return out;
}

const HOUR = 44;
let shown: Occurrence[] = [];

function pill(o: Occurrence, iso: string): string {
  const time = o.allDay ? '' : o.start.slice(0, 10) === iso ? o.start.slice(11, 16) + ' ' : '… ';
  return `<button type="button" class="cal-ev-pill cal-pill" data-occ="${shown.indexOf(o)}" title="${esc(hint(o))}" style="background:${esc(o.ev.color)};${faded(o)}">${time}${esc(o.ev.title || 'Sans titre')}</button>`;
}

function monthHtml(): string {
  const first = `${view.day.slice(0, 8)}01`;
  const from = monday(first), to = addDays(from, 41);
  shown = expandEvents(store.items(), from, to);
  const today = localIso();
  return `<div class="cal-grid">${DAYS.map((d) => `<div class="cal-head-cell">${d.slice(0, 3)}</div>`).join('')}</div>
    <div class="cal-grid">${Array.from({ length: 42 }, (_, i) => addDays(from, i)).map((iso) => {
      const l = shown.filter((o) => coversDay(o, iso));
      const max = l.length > 3 ? 2 : 3;
      return `<div class="cal-cell ${iso.slice(0, 7) === first.slice(0, 7) ? '' : 'dim'} ${iso === today ? 'today' : ''} ${iso === view.day ? 'selected' : ''}" data-cd="${iso}">
        <div style="font-size:.78rem;font-weight:700;">${Number(iso.slice(8))}</div>
        ${l.slice(0, max).map((o) => pill(o, iso)).join('')}
        ${l.length > max ? `<button type="button" class="cal-more" data-more="${iso}">+${l.length - max} autre${l.length - max > 1 ? 's' : ''}</button>` : ''}
      </div>`;
    }).join('')}</div>`;
}

function hoursHtml(days: string[]): string {
  shown = expandEvents(store.items(), days[0], days[days.length - 1]);
  const today = localIso();
  const cols = `52px repeat(${days.length},minmax(0,1fr))`;
  const allDay = days.map((d) => shown.filter((o) => coversDay(o, d) && (o.allDay || (o.start.slice(0, 10) < d && o.end.slice(0, 10) > d))));
  return `<div style="display:grid;grid-template-columns:${cols};border-bottom:1px solid var(--t-border);">
      <div></div>${days.map((d, i) => `<div class="cal-hd ${d === today ? 'today' : ''}" data-day="${d}"><strong>${new Date(`${d}T12:00:00`).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric' })}</strong>${allDay[i].map((o) => pill(o, d)).join('')}</div>`).join('')}
    </div>
    <div class="cal-hours" id="cHours"><div style="display:grid;grid-template-columns:${cols};position:relative;height:${24 * HOUR}px;">
      <div>${Array.from({ length: 24 }, (_, i) => `<div class="cal-hour">${i ? `${i} h` : ''}</div>`).join('')}</div>
      ${days.map((d) => {
        const list = shown.filter((o) => coversDay(o, d) && !allDay[days.indexOf(d)].includes(o))
          .map((o) => ({ ...o, start: o.start.slice(0, 10) < d ? `${d}T00:00` : o.start, end: o.end.slice(0, 10) > d ? `${addDays(d, 1)}T00:00` : o.end, ref: o }));
        const now = d === today ? minutesBetween(`${d}T00:00`, localWall()) : -1;
        return `<div class="cal-col" data-col="${d}">${columns(list).map(({ o, col, of }) => {
          const top = minutesBetween(`${d}T00:00`, o.start) / 60 * HOUR;
          const size = Math.max(22, minutesBetween(o.start, o.end) / 60 * HOUR - 2);
          return `<button type="button" class="cal-block" data-occ="${shown.indexOf((o as typeof o & { ref: Occurrence }).ref)}" title="${esc(hint((o as typeof o & { ref: Occurrence }).ref))}" style="top:${top}px;height:${size}px;left:${col / of * 100}%;width:calc(${100 / of}% - 3px);background:${esc(o.ev.color)};${faded(o)}"><strong>${o.start.slice(11, 16)}</strong> ${esc(o.ev.title || 'Sans titre')}${o.ev.location ? `<br><span>${esc(o.ev.location)}</span>` : ''}</button>`;
        }).join('')}${now >= 0 ? `<div class="cal-now" style="top:${now / 60 * HOUR}px;"></div>` : ''}</div>`;
      }).join('')}
    </div></div>`;
}

function dayListHtml(): string {
  const l = expandEvents(store.items(), view.day, view.day);
  const base = shown.length;
  shown.push(...l);
  return l.length ? l.map((o, i) => `<button type="button" class="cal-line" data-occ="${base + i}" style="border-left-color:${esc(o.ev.color)};${faded(o)}">
      <strong>${o.allDay ? 'Toute la journée' : `${o.start.slice(0, 10) < view.day ? '…' : o.start.slice(11, 16)}${o.end > o.start ? ` – ${o.end.slice(0, 10) > view.day ? '…' : o.end.slice(11, 16)}` : ''}`}</strong> ${esc(o.ev.title || 'Sans titre')}
      ${o.recId ? '<span title="Se répète"> ↻</span>' : ''}${o.ev.location ? `<div class="t-muted">${esc(o.ev.location)}</div>` : ''}${o.ev.notes ? `<div class="t-muted cal-notes">${esc(o.ev.notes)}</div>` : ''}
    </button>`).join('') : '<p class="t-muted">Aucun rendez-vous ce jour.</p>';
}

export function renderCalendarView(): void {
  const v = document.getElementById('view-calendar')!;
  addStyle('t365-cal-style', `
    .cal-wrap{display:grid;grid-template-columns:minmax(0,1fr) 300px;gap:16px;align-items:start;}
    .cal-pill{border:0;display:block;width:100%;text-align:left;font-family:inherit;cursor:pointer;margin-top:2px;}
    .cal-more{border:0;background:transparent;color:var(--t-accent);font:inherit;font-size:.7rem;font-weight:700;text-align:left;cursor:pointer;padding:0;}
    .cal-hd{padding:6px 4px;font-size:.78rem;text-align:center;border-left:1px solid var(--t-border);cursor:pointer;min-width:0;} .cal-hd.today strong{color:var(--t-accent);}
    .cal-hours{max-height:62vh;overflow-y:auto;} .cal-hour{height:${HOUR}px;font-size:.7rem;color:var(--t-muted);text-align:right;padding-right:6px;}
    .cal-col{position:relative;border-left:1px solid var(--t-border);cursor:pointer;background:repeating-linear-gradient(to bottom,transparent 0 ${HOUR - 1}px,var(--t-border) ${HOUR - 1}px ${HOUR}px);}
    .cal-block{position:absolute;border:0;border-radius:6px;color:#fff;font:inherit;font-size:.72rem;text-align:left;vertical-align:top;padding:2px 5px;overflow:hidden;cursor:pointer;display:block;line-height:1.3;}
    .cal-now{position:absolute;left:0;right:0;border-top:2px solid #dc2626;pointer-events:none;}
    .cal-line{display:block;width:100%;text-align:left;font:inherit;font-size:.84rem;color:var(--t-text);padding:8px 10px;border:0;border-left:4px solid;background:var(--t-surface-2);border-radius:8px;margin-bottom:6px;cursor:pointer;overflow-wrap:anywhere;}
    .cal-notes{white-space:pre-line;max-height:4.2em;overflow:hidden;font-size:.78rem;}
    @media(max-width:900px){.cal-wrap{grid-template-columns:minmax(0,1fr);}}`);
  const from = monday(view.day);
  const title = view.mode === 'month' ? frMonth(view.day) : view.mode === 'day' ? frLong(view.day)
    : `${new Date(`${from}T12:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })} – ${frDay(addDays(from, 6))}`;
  const main = view.mode === 'month' ? monthHtml() : hoursHtml(view.mode === 'week' ? Array.from({ length: 7 }, (_, i) => addDays(from, i)) : [view.day]);
  const online = onlineStore.items();
  const bad = online.filter((c) => c.error);
  const scroll = v.querySelector('#cHours')?.scrollTop;
  v.innerHTML = `<div class="cal-wrap">
      <div class="t-card">
        <div class="t-between" style="margin-bottom:12px;gap:8px;flex-wrap:wrap;">
          <div class="t-row">
            <button type="button" class="t-btn t-btn-sm" data-go="-1" aria-label="Précédent">◀</button>
            <button type="button" class="t-btn t-btn-sm" data-go="0">Aujourd’hui</button>
            <button type="button" class="t-btn t-btn-sm" data-go="1" aria-label="Suivant">▶</button>
            <strong>${esc(title.charAt(0).toUpperCase() + title.slice(1))}</strong>
          </div>
          <div class="t-row">
            ${([['month', 'Mois'], ['week', 'Semaine'], ['day', 'Jour']] as const).map(([k, l]) => `<button type="button" class="t-btn t-btn-sm ${view.mode === k ? 't-btn-primary' : ''}" data-mode="${k}">${l}</button>`).join('')}
          </div>
        </div>
        ${main}
      </div>
      <div class="t-card">
        <h3 style="margin:0 0 10px;">${esc(frLong(view.day))}</h3>
        <button type="button" class="t-btn t-btn-primary" id="cNew" style="width:100%;margin-bottom:12px;">+ Nouveau rendez-vous</button>
        ${dayListHtml()}
        <div style="border-top:1px solid var(--t-border);margin-top:14px;padding-top:12px;display:flex;flex-direction:column;gap:6px;">
          <button type="button" class="t-btn t-btn-sm" id="cOnline">Agendas en ligne${online.length ? ` (${online.length})` : ' : iCloud, CalDAV, Google…'}</button>
          ${bad.length ? `<div style="color:var(--t-danger);font-size:.76rem;">${bad.map((c) => `${esc(c.name)} : ${esc(c.error)}`).join('<br>')}</div>` : ''}
          <div class="t-row"><button type="button" class="t-btn t-btn-sm" id="cImp" style="flex:1;">Importer (.ics)</button><button type="button" class="t-btn t-btn-sm" id="cExp" style="flex:1;">Exporter (.ics)</button></div>
        </div>
      </div>
    </div>`;
  const hours = v.querySelector('#cHours');
  if (hours) hours.scrollTop = scroll ?? 7 * HOUR;
  const on = (sel: string, fn: (el: HTMLElement, e: MouseEvent) => void) => v.querySelectorAll<HTMLElement>(sel).forEach((el) => el.addEventListener('click', (e) => { e.stopPropagation(); fn(el, e); }));
  on('[data-go]', (el) => {
    const n = Number(el.dataset.go);
    view.day = !n ? localIso() : view.mode === 'month' ? addMonths(view.day, n) : addDays(view.day, view.mode === 'week' ? n * 7 : n);
    renderCalendarView();
  });
  on('[data-mode]', (el) => { view.mode = el.dataset.mode as typeof view.mode; localStorage.setItem('t365_cal_mode', view.mode); renderCalendarView(); });
  on('[data-occ]', (el) => { const o = shown[Number(el.dataset.occ)]; if (o) openEvent(o); });
  on('[data-more]', (el) => { view.day = el.dataset.more!; renderCalendarView(); });
  on('[data-day]', (el) => { view.day = el.dataset.day!; view.mode = 'day'; renderCalendarView(); });
  on('[data-cd]', (el) => { view.day = el.dataset.cd!; renderCalendarView(); });
  v.querySelectorAll<HTMLElement>('[data-cd]').forEach((el) => el.addEventListener('dblclick', () => openEvent(null, `${el.dataset.cd}T10:00`)));
  on('[data-col]', (el, e) => {
    const half = Math.floor((e.clientY - el.getBoundingClientRect().top) / HOUR * 2) * 30;
    openEvent(null, addMinutes(`${el.dataset.col}T00:00`, Math.min(23 * 60 + 30, Math.max(0, half))));
  });
  on('#cNew', () => openEvent(null, nextHour(view.day)));
  on('#cOnline', () => void openOnline());
  on('#cImp', async () => {
    const p = await rustApi.pickFile([{ name: 'Calendrier (.ics)', extensions: ['ics'] }]);
    if (p[0]) await importIcsText(await rustApi.readTextFile(p[0]));
  });
  on('#cExp', () => {
    if (!store.items().length) return h.showToast('Le calendrier est vide.');
    void h.save(new Blob([exportIcs(store.items())], { type: 'text/calendar' }), 'calendrier-toolityy.ics');
  });
}

const nextHour = (day: string) => (day === localIso() ? `${addMinutes(localWall(), 60).slice(0, 13)}:00` : `${day}T10:00`);
export function showDay(iso: string): void { view.day = iso; if (view.mode === 'month') view.mode = 'day'; renderCalendarView(); }

export async function importIcsText(text: string): Promise<void> {
  const p = parseIcs(text);
  if (!p.isCalendar) return h.showToast('Ce fichier n’est pas un calendrier (.ics).');
  const key = (e: CalEvent) => `${e.uid}|${e.recurrenceId || ''}`;
  const same = (e: CalEvent) => `${e.title}|${e.date}|${e.time}`;
  const have = store.items();
  const uids = new Set(have.filter((e) => e.uid).map(key));
  // Events of the older versions had no identifier.
  const plain = new Set(have.filter((e) => !e.uid).map(same));
  const skip = new Set(p.events.filter((e) => uids.has(key(e)) || plain.has(same(e))).map((e) => e.id));
  const fresh = p.events.filter((e) => !skip.has(e.id) && !(e.seriesId && skip.has(e.seriesId)));
  const parts = [`${fresh.length} rendez-vous importé${fresh.length > 1 ? 's' : ''}`];
  const known = p.events.length - fresh.length;
  if (known) parts.push(`${known} déjà présent${known > 1 ? 's' : ''}`);
  if (p.unreadable) parts.push(`${p.unreadable} illisible${p.unreadable > 1 ? 's' : ''}`);
  if (p.unknownZones.length) parts.push(`fuseau inconnu, à vérifier : ${p.unknownZones.join(', ')}`);
  if (!fresh.length) return h.showToast(parts.join(' • '));
  view.day = fresh[0].date;
  await changeWithUndo((l) => [...l, ...fresh], parts.join(' • '));
}

// --------------------------------------------------------------- the form
type RuleKind = '' | Rule['freq'] | 'keep';
export interface RuleForm { kind: RuleKind; interval: number; days: number[]; monthly: 'day' | 'last' | 'rank' | 'lastWeekday'; end: 'never' | 'until' | 'count'; until: string; count: number }

export function buildRule(f: RuleForm, date: string, original?: string): string | undefined {
  if (f.kind === '') return undefined;
  if (f.kind === 'keep') return original;
  const r: Rule = { freq: f.kind, interval: Math.max(1, Math.min(999, Math.round(f.interval) || 1)), byDay: [], byMonthDay: [], byMonth: [], bySetPos: [], wkst: 0 };
  const d = weekday(dayNum(date)), day = Number(date.slice(8, 10));
  if (f.kind === 'WEEKLY') r.byDay = (f.days.length ? [...f.days].sort((a, b) => a - b) : [d]).map((x) => ({ n: 0, d: x }));
  if (f.kind === 'MONTHLY') {
    if (f.monthly === 'last') r.byMonthDay = [-1];
    else if (f.monthly === 'rank') r.byDay = [{ n: Math.min(4, Math.ceil(day / 7)), d }];
    else if (f.monthly === 'lastWeekday') r.byDay = [{ n: -1, d }];
  }
  if (f.end === 'count') r.count = Math.max(1, Math.min(9999, Math.round(f.count) || 1));
  if (f.end === 'until' && f.until) r.until = `${f.until < date ? date : f.until}T23:59`;
  return formatRule(r);
}

export function readRule(rrule: string | undefined, date: string): RuleForm {
  const f: RuleForm = { kind: '', interval: 1, days: [weekday(dayNum(date))], monthly: 'day', end: 'never', until: addMonths(date, 3), count: 10 };
  if (!rrule) return f;
  const r = parseRule(rrule);
  if (!r) return { ...f, kind: 'keep' };
  f.kind = r.freq; f.interval = r.interval;
  if (r.freq === 'WEEKLY' && r.byDay.length) f.days = r.byDay.map((x) => x.d);
  if (r.freq === 'MONTHLY') f.monthly = r.byMonthDay[0] === -1 ? 'last' : r.byDay[0]?.n === -1 ? 'lastWeekday' : r.byDay[0]?.n ? 'rank' : 'day';
  if (r.count) { f.end = 'count'; f.count = r.count; }
  if (r.until) { f.end = 'until'; f.until = r.until.slice(0, 10); }
  // A rule from another program that this form cannot show must not be simplified without a word.
  const plain = (x: Rule) => { const c = { ...x, until: x.until?.slice(0, 10), wkst: 0, byDay: [...x.byDay].sort((a, b) => a.d - b.d) };
    if (c.freq === 'WEEKLY' && !c.byDay.length) c.byDay = [{ n: 0, d: weekday(dayNum(date)) }];
    if (c.freq === 'MONTHLY' && c.byMonthDay.length === 1 && c.byMonthDay[0] === Number(date.slice(8, 10))) c.byMonthDay = [];
    if (c.freq === 'YEARLY' && c.byMonth.length === 1 && c.byMonth[0] === Number(date.slice(5, 7)) && !c.byDay.length && (!c.byMonthDay.length || c.byMonthDay[0] === Number(date.slice(8, 10)))) { c.byMonth = []; c.byMonthDay = []; }
    return JSON.stringify(c); };
  const same = parseRule(buildRule(f, date));
  return same && plain(same) === plain(r) && (r.wkst === 0 || r.interval === 1) ? f : { ...f, kind: 'keep' };
}

const REMINDERS: [string, string][] = [['', 'Aucun rappel'], ['0', 'À l’heure du début'], ['5', '5 minutes avant'], ['15', '15 minutes avant'], ['30', '30 minutes avant'], ['60', '1 heure avant'], ['120', '2 heures avant'], ['1440', '1 jour avant'], ['2880', '2 jours avant'], ['10080', '1 semaine avant']];
const delay = (n: number) => (n % 1440 === 0 && n ? `${n / 1440} jour(s) avant` : n % 60 === 0 && n ? `${n / 60} h avant` : n >= 0 ? `${n} minutes avant` : `${-n} minutes après le début`);

export function openEvent(occ: Occurrence | null, start = nextHour(view.day)): void {
  const ev = occ?.ev, master = occ?.master;
  const locked = Boolean(ev && readOnly(ev));
  const cal = ev ? onlineOf(ev) : undefined;
  const s = occ ? occ.start : start;
  const e = occ ? occ.end : addMinutes(start, 60);
  const allDay = Boolean(occ?.allDay);
  const startTime = allDay ? '10:00' : s.slice(11, 16);
  const rule = readRule(master?.rrule, master?.date || s.slice(0, 10));
  if (rule.kind === '') rule.days = [weekday(dayNum(s.slice(0, 10)))];
  const targets = onlineStore.items().filter((c) => c.writable);
  const reminder = ev ? (typeof ev.reminder === 'number' ? String(ev.reminder) : '') : '15';
  const color = ev?.color || COLORS[0][0];
  const opt = (v: string, l: string, cur: string) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(l)}</option>`;
  const box = h.openModal(`
    <div class="t-between" style="margin-bottom:12px;"><h3 style="margin:0;">${!occ ? 'Nouveau rendez-vous' : locked ? 'Rendez-vous (lecture seule)' : 'Modifier le rendez-vous'}</h3><button type="button" class="t-btn t-btn-sm" id="ceX" aria-label="Fermer">✕</button></div>
    ${locked ? `<p class="t-muted">Cet événement vient de l’agenda « ${esc(cal?.name)} », que Toolityy ne peut que lire. Modifiez-le dans l’agenda d’origine.</p>` : ''}
    <fieldset ${locked ? 'disabled' : ''} style="border:0;padding:0;margin:0;display:flex;flex-direction:column;gap:10px;">
      <input class="t-input" id="ceT" value="${esc(ev?.title || '')}" placeholder="Titre" aria-label="Titre" />
      <label style="display:flex;gap:8px;align-items:center;"><input type="checkbox" id="ceA" ${allDay ? 'checked' : ''}/> Toute la journée</label>
      <div class="t-grid-2">
        <div><span class="t-label">Début</span><div class="t-row" style="flex-wrap:nowrap;"><input class="t-input" type="date" id="ceD1" value="${s.slice(0, 10)}" aria-label="Date de début"/><input class="t-input" type="time" id="ceH1" value="${startTime}" aria-label="Heure de début"/></div></div>
        <div><span class="t-label">Fin</span><div class="t-row" style="flex-wrap:nowrap;"><input class="t-input" type="date" id="ceD2" value="${e.slice(0, 10)}" aria-label="Date de fin"/><input class="t-input" type="time" id="ceH2" value="${allDay ? '11:00' : e.slice(11, 16)}" aria-label="Heure de fin"/></div></div>
      </div>
      <input class="t-input" id="ceL" value="${esc(ev?.location || '')}" placeholder="Lieu (facultatif)" aria-label="Lieu" />
      <textarea class="t-textarea" id="ceN" rows="3" placeholder="Notes (facultatif)" aria-label="Notes">${esc(ev?.notes || '')}</textarea>
      <div class="t-grid-2">
        <div><label class="t-label" for="ceR">Rappel</label><select class="t-select" id="ceR">${REMINDERS.map(([v, l]) => opt(v, l, reminder)).join('')}${REMINDERS.some(([v]) => v === reminder) ? '' : opt(reminder, delay(Number(reminder)), reminder)}</select></div>
        <div><label class="t-label" for="ceC">Couleur</label><select class="t-select" id="ceC">${COLORS.map(([v, l]) => opt(v, l, color)).join('')}${COLORS.some(([v]) => v === color) ? '' : opt(color, 'Couleur de l’agenda', color)}</select></div>
      </div>
      ${targets.length ? `<div><label class="t-label" for="ceK">Agenda</label><select class="t-select" id="ceK"><option value="">Sur cet ordinateur seulement</option>${targets.map((c) => opt(c.id, `${c.name} (synchronisé)`, ev?.calId || '')).join('')}</select></div>` : ''}
      <div><label class="t-label" for="ceF">Répétition</label><select class="t-select" id="ceF">${([['', 'Ne se répète pas'], ['DAILY', 'Tous les jours'], ['WEEKLY', 'Chaque semaine'], ['MONTHLY', 'Chaque mois'], ['YEARLY', 'Chaque année']] as const).map(([v, l]) => opt(v, l, rule.kind)).join('')}${rule.kind === 'keep' ? opt('keep', `Garder : ${describeRule(master!.rrule, master!.date)}`, 'keep') : ''}</select></div>
      <div id="ceRule" style="padding:10px;border:1px solid var(--t-border);border-radius:9px;display:flex;flex-direction:column;gap:8px;">
        <label>Tous les <input class="t-input" type="number" id="ceI" min="1" max="999" value="${rule.interval}" style="width:70px;display:inline-block;"/> <span id="ceU"></span></label>
        <div id="ceDays" class="t-row" style="gap:10px;flex-wrap:wrap;">${DAYS.map((d, i) => `<label style="display:flex;gap:4px;"><input type="checkbox" value="${i}" ${rule.days.includes(i) ? 'checked' : ''}/>${d.slice(0, 3)}.</label>`).join('')}</div>
        <select class="t-select" id="ceM" aria-label="Jour du mois"></select>
        <div class="t-row" style="flex-wrap:wrap;">
          <select class="t-select" id="ceE" style="width:auto;" aria-label="Fin de la répétition">${opt('never', 'Sans fin', rule.end)}${opt('until', 'Jusqu’au', rule.end)}${opt('count', 'Nombre de fois', rule.end)}</select>
          <input class="t-input" type="date" id="ceV" value="${rule.until}" style="width:auto;" aria-label="Dernière date"/>
          <input class="t-input" type="number" id="ceO" min="1" max="9999" value="${rule.count}" style="width:90px;" aria-label="Nombre de fois"/>
        </div>
      </div>
      <div id="ceSum" class="t-muted" style="font-size:.8rem;"></div>
      ${ev?.organizer ? `<p class="t-muted" style="margin:0;font-size:.8rem;">Invitation de ${esc(ev.organizer)}. ${cal ? 'Cet événement est synchronisé : une modification ou une suppression peut être annoncée aux invités par votre serveur.' : 'Vos changements restent sur cet ordinateur : l’organisateur n’est pas prévenu.'}</p>` : ''}
    </fieldset>
    <div id="ceErr" role="alert" style="color:var(--t-danger);font-size:.82rem;margin-top:8px;"></div>
    <div class="t-between" style="margin-top:12px;">
      <div>${occ && !locked ? '<button type="button" class="t-btn t-btn-danger" id="ceDel">Supprimer</button>' : ''}</div>
      <div class="t-row"><button type="button" class="t-btn" id="ceNo">${locked ? 'Fermer' : 'Annuler'}</button>${locked ? '<button type="button" class="t-btn" id="ceCopy">Copier dans mon agenda</button>' : '<button type="button" class="t-btn t-btn-primary" id="ceOk">Enregistrer</button>'}</div>
    </div>`);
  const $ = <T extends HTMLElement = HTMLInputElement>(id: string) => box.querySelector(`#${id}`) as T;
  const formRule = (): RuleForm => ({
    kind: $<HTMLSelectElement>('ceF').value as RuleKind, interval: Number($('ceI').value),
    days: [...box.querySelectorAll<HTMLInputElement>('#ceDays input:checked')].map((x) => Number(x.value)),
    monthly: ($<HTMLSelectElement>('ceM').value || rule.monthly) as RuleForm['monthly'],
    end: $<HTMLSelectElement>('ceE').value as RuleForm['end'], until: $('ceV').value, count: Number($('ceO').value)
  });
  let monthDay = '';
  let last = s.slice(0, 10);
  const draw = () => {
    const day = $('ceD1').value || last;
    // Moving the start moves the end, and the day of a simple weekly repetition.
    if (day !== last) {
      if ($('ceD2').value) $('ceD2').value = addDays($('ceD2').value, dayNum(day) - dayNum(last));
      const boxes = [...box.querySelectorAll<HTMLInputElement>('#ceDays input')];
      const on = boxes.filter((b) => b.checked);
      if (on.length === 1 && Number(on[0].value) === weekday(dayNum(last))) { on[0].checked = false; boxes[weekday(dayNum(day))].checked = true; }
      last = day;
    }
    const f = formRule();
    $('ceH1').style.display = $('ceH2').style.display = $('ceA').checked ? 'none' : '';
    $('ceRule').style.display = f.kind && f.kind !== 'keep' ? 'flex' : 'none';
    $('ceU').textContent = { DAILY: 'jour(s)', WEEKLY: 'semaine(s)', MONTHLY: 'mois', YEARLY: 'an(s)' }[f.kind as Rule['freq']] || '';
    $('ceDays').style.display = f.kind === 'WEEKLY' ? 'flex' : 'none';
    const m = $<HTMLSelectElement>('ceM');
    m.style.display = f.kind === 'MONTHLY' ? '' : 'none';
    if (monthDay !== day) {
      monthDay = day;
      const n = Number(day.slice(8)), w = DAYS[weekday(dayNum(day))], lastDay = addDays(day, 1).slice(8) === '01', lastW = addDays(day, 7).slice(5, 7) !== day.slice(5, 7);
      m.innerHTML = opt('day', `Le ${n === 1 ? '1er' : n} du mois${n > 28 ? ' (mois plus courts sautés)' : ''}`, f.monthly)
        + (lastDay || f.monthly === 'last' ? opt('last', 'Le dernier jour du mois', f.monthly) : '')
        + (n <= 28 ? opt('rank', `Le ${RANK[Math.ceil(n / 7)]} ${w} du mois`, f.monthly) : '')
        + (lastW || f.monthly === 'lastWeekday' ? opt('lastWeekday', `Le dernier ${w} du mois`, f.monthly) : '');
    }
    $('ceV').style.display = f.end === 'until' ? '' : 'none';
    $('ceO').style.display = f.end === 'count' ? '' : 'none';
    const r = buildRule(formRule(), day, master?.rrule);
    $('ceSum').textContent = r ? describeRule(r, day) : '';
  };
  box.querySelectorAll('input,select').forEach((x) => x.addEventListener('change', draw));
  draw();
  if (!occ) $('ceT').focus();
  $('ceX').addEventListener('click', () => h.closeModal());
  $('ceNo').addEventListener('click', () => h.closeModal());
  const read = (): EventPatch | string => {
    const all = $('ceA').checked, d1 = $('ceD1').value, d2 = $('ceD2').value || d1;
    const title = $('ceT').value.trim();
    if (!title) return 'Donnez un titre à ce rendez-vous.';
    if (!d1 || (!all && !$('ceH1').value)) return 'Indiquez la date et l’heure du début.';
    const start2 = all ? d1 : `${d1}T${$('ceH1').value}`, end2 = all ? d2 : `${d2}T${$('ceH2').value || $('ceH1').value}`;
    if (end2 < start2) return 'La fin est avant le début.';
    const rem = $<HTMLSelectElement>('ceR').value;
    return {
      title, color: $<HTMLSelectElement>('ceC').value, allDay: all, start: start2, end: end2, rrule: buildRule(formRule(), d1, master?.rrule),
      location: $('ceL').value.trim(), notes: $<HTMLTextAreaElement>('ceN').value.trim(), reminder: rem === '' ? undefined : Number(rem),
      calId: (box.querySelector('#ceK') as HTMLSelectElement | null)?.value || undefined
    };
  };
  box.querySelector('#ceCopy')?.addEventListener('click', async () => {
    const p = read();
    if (typeof p === 'string') return;
    h.closeModal();
    await changeWithUndo((l) => [...l, createEvent({ ...p, rrule: occ!.master.rrule, calId: undefined })], 'Copié sur cet ordinateur');
  });
  box.querySelector('#ceOk')?.addEventListener('click', async () => {
    const p = read();
    if (typeof p === 'string') { $('ceErr').textContent = p; return; }
    if (!occ) {
      const made = createEvent(p);
      view.day = made.date;
      h.closeModal();
      await changeEvents((l) => [...l, made]);
      return;
    }
    // A new rule only makes sense for the whole series or for what follows.
    const ruleMoved = (p.rrule || '') !== (buildRule(rule, master!.date, master!.rrule) || '') || (p.calId || '') !== (master!.calId || '');
    const scope = occ.recId ? await askScope('Modifier', occ, ruleMoved) : 'all';
    h.closeModal();
    if (!scope) return;
    if (!ruleMoved) p.rrule = master!.rrule;
    await changeWithUndo((l) => {
      const next = editOccurrence(l, occ, p, scope);
      return scope === 'one' ? next : next.map((x) => (x.id === master!.id && scope === 'all' ? { ...x, calId: p.calId } : x));
    }, 'Rendez-vous modifié');
  });
  box.querySelector('#ceDel')?.addEventListener('click', async () => {
    const scope = occ!.recId ? await askScope('Supprimer', occ!, false) : 'all';
    h.closeModal();
    if (scope) await changeWithUndo((l) => deleteOccurrence(l, occ!, scope), `« ${ev!.title || 'Sans titre'} » supprimé`);
  });
}

function askScope(verb: string, occ: Occurrence, notOne: boolean): Promise<Scope | null> {
  return new Promise((done) => {
    const box = h.openModal(`
      <h3 style="margin:0 0 8px;">${verb} un rendez-vous qui se répète</h3>
      <p class="t-muted" style="margin:0 0 12px;">${esc(occ.ev.title)} — ${esc(frLong(occ.start.slice(0, 10)))}</p>
      <div style="display:flex;flex-direction:column;gap:8px;">
        ${notOne ? '' : '<button type="button" class="t-btn" data-s="one">Seulement ce rendez-vous</button>'}
        <button type="button" class="t-btn" data-s="following">Celui-ci et les suivants</button>
        <button type="button" class="t-btn" data-s="all">Toute la série</button>
        <button type="button" class="t-btn" data-s="">Annuler</button>
      </div>`);
    box.querySelectorAll<HTMLElement>('[data-s]').forEach((b) => b.addEventListener('click', () => done((b.dataset.s || null) as Scope | null)));
  });
}

// --------------------------------------------------------------- reminders
async function checkReminders(): Promise<void> {
  const now = Date.now();
  const last = Number(localStorage.getItem('t365_cal_checked')) || now;
  localStorage.setItem('t365_cal_checked', String(now));
  const due = dueReminders(store.items(), Math.max(last, now - 86400000), now);
  // After a long stop, one message instead of a wall of notifications.
  if (due.length > 3) {
    const text = due.slice(0, 5).map((r) => `${occurrenceTime(r.occ)} ${r.occ.ev.title}`).join(', ');
    return tell(`${due.length} rappels`, text, due[0].occ.start.slice(0, 10));
  }
  for (const { occ } of due) {
    const day = occ.start.slice(0, 10);
    const when = `${day === localIso() ? 'Aujourd’hui' : day === addDays(localIso(), 1) ? 'Demain' : frLong(day)}${occ.allDay ? '' : ` à ${occ.start.slice(11, 16)}`}`;
    await tell(occ.ev.title || 'Rendez-vous', `${when}${occ.ev.location ? ` • ${occ.ev.location}` : ''}`, day);
  }
}
async function tell(title: string, body: string, day: string): Promise<void> {
  try { await rustApi.notifyShow(title, body, `calendar|${day}`); } catch { h.showToast(`Rappel : ${title} — ${body}`); }
}

// --------------------------------------------------------------- online
let syncing = false;
let syncTimer: number | undefined;
let quiet = 0;
const stateKey = (id: string) => `calsync_${id}`;

/** Changes that come from a server: they are not sent back nor marked as deleted. */
async function received(fn: (list: CalEvent[]) => CalEvent[]): Promise<void> {
  quiet++;
  try {
    await store.reload();
    const before = store.items();
    const d = diffEvents(before, fn(before));
    if (!await putRows(d.ids, d.rows)) throw new Error('le calendrier n’a pas pu être enregistré');
  } finally { quiet--; }
}

async function syncOne(c: OnlineCal, notes: string[]): Promise<void> {
  if (c.kind === 'feed') {
    const text = await rustApi.calFeedRead(c.accountId);
    let zones: string[] = [];
    await received((l) => { const r = replaceFeed(l, c.id, text, c.color); zones = r.unknownZones; return r.events; });
    if (zones.length) notes.push(`${c.name} : fuseau inconnu, heures à vérifier (${zones.join(', ')}).`);
    return;
  }
  const saved = await rustApi.storeGet<CalSyncState | null>(stateKey(c.id), null);
  const state: CalSyncState = saved?.resources ? { resources: saved.resources, deleted: [] } : emptyState();
  await deletedStore.reload();
  const marks = deletedStore.items().filter((x) => x.id.startsWith(`${c.id}|`)).map((x) => x.id);
  state.deleted = marks.map((k) => k.slice(c.id.length + 1));
  const base = c.url.endsWith('/') ? c.url : `${c.url}/`;
  const rep = await syncCalendar(c.id, c.writable, state, {
    list: () => rustApi.calList(c.accountId, c.url),
    get: (hrefs) => rustApi.calGet(c.accountId, c.url, hrefs),
    put: (href, ics, etag) => rustApi.calPut(c.accountId, c.url, href, ics, etag),
    del: (href, etag) => rustApi.calDelete(c.accountId, c.url, href, etag),
    hrefFor: (uid) => `${base}${/^[\w.@-]{1,120}$/.test(uid) ? encodeURIComponent(uid) : newUid().replace('@', '-')}.ics`
  }, {
    events: () => store.items(),
    update: received,
    saveState: async (s) => { if (await rustApi.storeSet(stateKey(c.id), { resources: s.resources, deleted: [] }) === false) throw new Error('l’état de la synchronisation n’a pas pu être enregistré'); },
    confirmMass: async (kind, n) => Boolean(await confirm(kind === 'send'
      ? `Toolityy s’apprête à remplacer ${n} événements dans l’agenda en ligne « ${c.name} ». Continuer ?`
      : `${n} événements ont disparu de l’agenda en ligne « ${c.name} ». Les supprimer aussi ici ?`))
  }, c.color);
  const done = marks.filter((k) => !state.deleted.includes(k.slice(c.id.length + 1)));
  if (done.length) await deletedStore.commit((l) => l.filter((x) => !done.includes(x.id)));
  notes.push(...rep.notes.map((n) => `${c.name} : ${n}`));
  if (rep.errors.length) throw new Error(rep.errors[0] + (rep.errors.length > 1 ? ` (et ${rep.errors.length - 1} autre(s))` : ''));
}

export async function syncAll(manual = false): Promise<void> {
  if (!h.mainWindow) { if (manual) h.showToast('La synchronisation se fait dans la fenêtre principale.'); return; }
  if (syncing || !onlineStore.items().length) return;
  syncing = true;
  const notes: string[] = [];
  try {
    for (const c of onlineStore.items()) {
      let error = '';
      try { await syncOne(c, notes); } catch (e) { error = e instanceof Error ? e.message : String(e); }
      await onlineStore.commit((l) => l.map((x) => (x.id === c.id ? { ...x, error: error || undefined, lastOk: error ? x.lastOk : Date.now() } : x)));
    }
    if (notes.length) h.openModal(`<h3 style="margin:0 0 10px;">Synchronisation des agendas</h3><ul>${notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>`);
    else if (manual) h.showToast(onlineStore.items().some((c) => c.error) ? 'Un agenda n’a pas pu être synchronisé.' : 'Agendas à jour.');
  } finally { syncing = false; }
}
function syncSoon(): void {
  if (!h.mainWindow || quiet || !onlineStore.items().some((c) => c.writable)) return;
  window.clearTimeout(syncTimer);
  syncTimer = window.setTimeout(() => void syncAll(), 15000);
}

async function openOnline(): Promise<void> {
  let accounts: CalAccount[] = [];
  let problem = '';
  try { accounts = await rustApi.calAccounts(); } catch (e) { problem = String(e); }
  const cals = onlineStore.items();
  const box = h.openModal(`
    <div class="t-between" style="margin-bottom:10px;"><h3 style="margin:0;">Agendas en ligne</h3><button type="button" class="t-btn t-btn-sm" id="oX" aria-label="Fermer">✕</button></div>
    ${problem ? `<p style="color:var(--t-danger);">${esc(problem)}</p>` : ''}
    ${accounts.map((a) => `<div class="t-card" style="padding:10px 12px;margin-bottom:8px;">
      <div class="t-between"><strong>${esc(a.label)}</strong><button type="button" class="t-btn t-btn-sm t-btn-danger" data-rm="${esc(a.id)}">Retirer</button></div>
      <div class="t-muted" style="font-size:.78rem;">${esc(a.host)}${a.user ? ` • ${esc(a.user)}` : ''} • ${a.kind === 'feed' ? 'lecture seule' : 'dans les deux sens'}</div>
      ${cals.filter((c) => c.accountId === a.id).map((c) => `<div style="font-size:.84rem;margin-top:5px;"><span style="display:inline-block;width:10px;height:10px;border-radius:3px;background:${esc(c.color)};"></span> ${esc(c.name)}${c.writable || a.kind === 'feed' ? '' : ' (lecture seule)'} <span class="t-muted">— ${c.error ? esc(c.error) : c.lastOk ? `à jour le ${new Date(c.lastOk).toLocaleString('fr-FR')}` : 'pas encore synchronisé'}</span></div>`).join('')}
      ${a.kind === 'caldav' ? `<button type="button" class="t-btn t-btn-sm" data-pick="${esc(a.id)}" style="margin-top:7px;">Choisir les agendas…</button>` : ''}
    </div>`).join('') || '<p class="t-muted">Aucun agenda en ligne pour l’instant.</p>'}
    <div class="t-row" style="flex-wrap:wrap;margin-top:10px;">
      <button type="button" class="t-btn" data-add="icloud">+ iCloud</button>
      <button type="button" class="t-btn" data-add="caldav">+ Autre agenda (CalDAV)</button>
      <button type="button" class="t-btn" data-add="google">+ Google (lecture seule)</button>
      ${cals.length ? '<button type="button" class="t-btn t-btn-primary" id="oSync">Synchroniser maintenant</button>' : ''}
    </div>
    <p class="t-muted" style="font-size:.78rem;margin:10px 0 0;">La synchronisation se fait quand Toolityy est ouvert, toutes les 10 minutes. Si un événement a été modifié des deux côtés, les deux versions sont gardées.</p>`);
  box.querySelector('#oX')!.addEventListener('click', () => h.closeModal());
  box.querySelector('#oSync')?.addEventListener('click', () => { h.closeModal(); h.showToast('Synchronisation…'); void syncAll(true); });
  box.querySelectorAll<HTMLElement>('[data-add]').forEach((b) => b.addEventListener('click', () => openAdd(b.dataset.add as 'icloud')));
  box.querySelectorAll<HTMLElement>('[data-pick]').forEach((b) => b.addEventListener('click', async () => {
    (b as HTMLButtonElement).disabled = true;
    try { openPick(b.dataset.pick!, await rustApi.calAccountCalendars(b.dataset.pick!)); } catch (e) { h.showToast(String(e)); (b as HTMLButtonElement).disabled = false; }
  }));
  box.querySelectorAll<HTMLElement>('[data-rm]').forEach((b) => b.addEventListener('click', () => removeAccount(b.dataset.rm!)));
}

async function detach(ids: string[], keep: boolean): Promise<void> {
  await onlineStore.commit((l) => l.filter((c) => !ids.includes(c.id)));
  await deletedStore.commit((l) => l.filter((x) => !ids.some((id) => x.id.startsWith(`${id}|`))));
  await received((l) => (keep ? l.map((e) => (e.calId && ids.includes(e.calId) ? { ...e, calId: undefined } : e)) : l.filter((e) => !e.calId || !ids.includes(e.calId))));
  for (const id of ids) await rustApi.storeSet(stateKey(id), null).catch(() => false);
}

function removeAccount(id: string): void {
  const ids = onlineStore.items().filter((c) => c.accountId === id).map((c) => c.id);
  const n = store.items().filter((e) => e.calId && ids.includes(e.calId)).length;
  const box = h.openModal(`<h3 style="margin:0 0 8px;">Retirer cet agenda en ligne ?</h3>
    <p>Rien n’est supprimé sur le serveur.${n ? ` ${n} événement(s) viennent de cet agenda.` : ''}</p>
    <div style="display:flex;flex-direction:column;gap:8px;">
      ${n ? '<button type="button" class="t-btn" data-k="1">Retirer, et garder une copie des événements ici</button>' : ''}
      <button type="button" class="t-btn" data-k="0">Retirer${n ? ', avec ses événements' : ''}</button><button type="button" class="t-btn" data-k="">Annuler</button></div>`);
  box.querySelectorAll<HTMLElement>('[data-k]').forEach((b) => b.addEventListener('click', async () => {
    if (b.dataset.k) {
      try { await detach(ids, b.dataset.k === '1'); await rustApi.calAccountRemove(id); } catch (e) { h.showToast(String(e)); }
    }
    void openOnline();
  }));
}

function openAdd(kind: 'icloud' | 'caldav' | 'google'): void {
  const box = h.openModal(`<h3 style="margin:0 0 8px;">${kind === 'icloud' ? 'Agenda iCloud' : kind === 'google' ? 'Google Agenda, en lecture seule' : 'Agenda CalDAV'}</h3>
    ${kind === 'icloud' ? '<p class="t-muted">Apple demande un mot de passe pour application, et non votre mot de passe habituel. Il se crée sur <strong>account.apple.com</strong>, rubrique « Connexion et sécurité », puis « Mots de passe pour application ».</p>'
      : kind === 'google' ? '<p class="t-muted">Toolityy affiche vos rendez-vous Google mais <strong>ne peut pas les modifier</strong> : Google réserve cela aux applications qu’il a validées. Dans Google Agenda, sur ordinateur : Paramètres, choisissez l’agenda, « Intégrer l’agenda », puis copiez « <strong>Adresse secrète au format iCal</strong> ». Ne la donnez à personne : elle permet de lire tout l’agenda.</p>'
        : '<p class="t-muted">Nextcloud, Fastmail, Synology, Infomaniak… L’adresse CalDAV est indiquée par votre fournisseur. Connexion sécurisée (https) obligatoire.</p>'}
    <div style="display:flex;flex-direction:column;gap:8px;">
      <input class="t-input" id="aL" placeholder="Nom affiché" aria-label="Nom affiché" value="${kind === 'icloud' ? 'iCloud' : kind === 'google' ? 'Google Agenda' : ''}"/>
      ${kind === 'icloud' ? '' : `<input class="t-input" id="aU" placeholder="${kind === 'google' ? 'https://calendar.google.com/calendar/ical/…/basic.ics' : 'https://…'}" aria-label="Adresse"/>`}
      ${kind === 'google' ? '' : `<input class="t-input" id="aN" placeholder="${kind === 'icloud' ? 'Identifiant Apple (adresse e-mail)' : 'Identifiant'}" aria-label="Identifiant" autocomplete="off"/><input class="t-input" id="aP" type="password" placeholder="${kind === 'icloud' ? 'Mot de passe pour application' : 'Mot de passe'}" aria-label="Mot de passe" autocomplete="off"/>`}
    </div>
    <div id="aE" role="alert" style="color:var(--t-danger);font-size:.82rem;margin-top:8px;"></div>
    <div class="t-row" style="justify-content:flex-end;margin-top:10px;"><button type="button" class="t-btn" id="aNo">Retour</button><button type="button" class="t-btn t-btn-primary" id="aOk">Vérifier et ajouter</button></div>`);
  const val = (id: string) => (box.querySelector(`#${id}`) as HTMLInputElement | null)?.value.trim() || '';
  box.querySelector('#aNo')!.addEventListener('click', () => void openOnline());
  const ok = box.querySelector('#aOk') as HTMLButtonElement;
  ok.addEventListener('click', async () => {
    const err = box.querySelector('#aE')!;
    err.textContent = '';
    ok.disabled = true;
    ok.textContent = 'Vérification…';
    try {
      if (kind === 'google') {
        const label = val('aL') || 'Google Agenda';
        const [id] = await rustApi.calFeedAdd(label, val('aU'));
        await onlineStore.commit((l) => [...l, { id: `${id}_0`, kind: 'feed', accountId: id, url: '', name: label, color: '#0891b2', writable: false }]);
        h.closeModal();
        await syncAll(true);
      } else {
        const [id, list] = await rustApi.calAccountAdd(val('aL') || val('aN'), kind === 'icloud' ? 'https://caldav.icloud.com' : val('aU'), val('aN'), val('aP'));
        openPick(id, list);
      }
    } catch (e) {
      if (!ok.isConnected) return h.showToast(String(e));
      err.textContent = String(e);
      ok.disabled = false;
      ok.textContent = 'Vérifier et ajouter';
    }
  });
}

function openPick(accountId: string, list: CalRemote[]): void {
  const have = onlineStore.items().filter((c) => c.accountId === accountId);
  const box = h.openModal(`<h3 style="margin:0 0 8px;">Quels agendas afficher ?</h3>
    ${list.map((c, i) => `<label style="display:flex;gap:8px;align-items:center;padding:6px 0;"><input type="checkbox" data-i="${i}" ${!have.length || have.some((x) => x.url === c.url) ? 'checked' : ''}/> <span style="width:11px;height:11px;border-radius:3px;background:${esc(c.color)};"></span> ${esc(c.name)}${c.writable ? '' : ' <span class="t-muted">(lecture seule)</span>'}</label>`).join('')}
    <div class="t-row" style="justify-content:flex-end;margin-top:10px;"><button type="button" class="t-btn t-btn-primary" id="pOk">Valider</button></div>`);
  box.querySelector('#pOk')!.addEventListener('click', async () => {
    const on = [...box.querySelectorAll<HTMLInputElement>('[data-i]:checked')].map((x) => list[Number(x.dataset.i)]);
    const gone = have.filter((c) => !on.some((x) => x.url === c.url)).map((c) => c.id);
    if (gone.length && !await confirm('Les événements des agendas décochés seront retirés de cet ordinateur (pas du serveur). Continuer ?')) return;
    h.closeModal();
    if (gone.length) await detach(gone, false);
    const fresh = on.filter((c) => !have.some((x) => x.url === c.url)).map((c, i) => ({ id: `${accountId}_${Date.now().toString(36)}${i}`, kind: 'caldav' as const, accountId, ...c }));
    await onlineStore.commit((l) => [...l, ...fresh]);
    await syncAll(true);
  });
}

// --------------------------------------------------------------- start
export async function initCalendar(host: CalendarHost): Promise<void> {
  h = host;
  await Promise.all([store.init(), onlineStore.init(), deletedStore.init()].map((p) => p.catch(() => {})));
  store.subscribe(() => { if (h.isVisible()) renderCalendarView(); h.changed(); syncSoon(); });
  onlineStore.subscribe(() => { if (h.isVisible()) renderCalendarView(); });
  if (!h.mainWindow) return;
  window.setTimeout(() => void checkReminders(), 4000);
  window.setInterval(() => void checkReminders(), 30000);
  window.setTimeout(() => void syncAll(), 10000);
  window.setInterval(() => void syncAll(), 10 * 60000);
}
export const reloadCalendar = () => Promise.all([store.reload(), onlineStore.reload(), deletedStore.reload()]);
