import { describe, expect, it } from 'vitest';
import {
  addDays, convertWall, createEvent, deleteOccurrence, describeRule, dueReminders, editOccurrence, expandEvents, zonedToMs,
  type CalEvent, type EventPatch, type Occurrence
} from '../apps/calendarModel';
import { applyCancellation, applyInvitation, buildReply, exportIcs, isOutdated, parseIcs, patchIcs, readInvitation, timeZoneComponent, writeComponent } from '../apps/ics';
import { contentHash, emptyState, replaceFeed, syncCalendar, type CalSyncState, type SyncHost, type Transport } from '../apps/calendarSync';

/** What calendar.ts does with its list of deleted events. */
function trackDeletions(states: Record<string, CalSyncState>, before: CalEvent[], after: CalEvent[]): boolean {
  let changed = false;
  const key = (e: CalEvent) => `${e.calId}\n${e.uid}`;
  const old = new Set(before.filter((e) => e.calId && e.uid).map(key));
  const now = new Set(after.filter((e) => e.calId && e.uid).map(key));
  for (const k of new Set([...old, ...now])) {
    const [cal, uid] = k.split('\n');
    const s = states[cal];
    if (!s) continue;
    const listed = s.deleted.includes(uid);
    if (now.has(k) && listed) { s.deleted = s.deleted.filter((u) => u !== uid); changed = true; }
    else if (!now.has(k) && !listed && Object.values(s.resources).some((r) => r.uid === uid)) { s.deleted.push(uid); changed = true; }
  }
  return changed;
}

const Z = 'Europe/Paris';
const ev = (o: Partial<CalEvent>): CalEvent => ({ id: 'a', title: 'Yoga', date: '2026-01-05', time: '10:00', color: '#2563eb', uid: 'u1', ...o });
const days = (e: CalEvent | CalEvent[], from: string, to: string) => expandEvents(Array.isArray(e) ? e : [e], from, to, Z).map((o) => o.start.slice(0, 10));
const occ = (list: CalEvent[], day: string): Occurrence => expandEvents(list, day, day, Z)[0];
const patchOf = (o: Occurrence, p: Partial<EventPatch> = {}): EventPatch => ({
  title: o.ev.title, color: o.ev.color, allDay: o.allDay, start: o.start, end: o.end, rrule: o.master.rrule, reminder: o.ev.reminder, ...p
});

describe('recurrence', () => {
  it('daily, weekly with chosen days, every two weeks', () => {
    expect(days(ev({ rrule: 'FREQ=DAILY;INTERVAL=2;COUNT=3' }), '2026-01-01', '2026-02-01')).toEqual(['2026-01-05', '2026-01-07', '2026-01-09']);
    expect(days(ev({ rrule: 'FREQ=WEEKLY;BYDAY=MO,TH;UNTIL=20260115T235900' }), '2026-01-01', '2026-02-01')).toEqual(['2026-01-05', '2026-01-08', '2026-01-12', '2026-01-15']);
    expect(days(ev({ rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,SU;COUNT=4' }), '2026-01-01', '2026-03-01')).toEqual(['2026-01-05', '2026-01-11', '2026-01-19', '2026-01-25']);
  });
  it('day 31, last day of the month, 29 February', () => {
    expect(days(ev({ date: '2026-01-31', rrule: 'FREQ=MONTHLY' }), '2026-01-01', '2026-06-30')).toEqual(['2026-01-31', '2026-03-31', '2026-05-31']);
    expect(days(ev({ date: '2026-01-31', rrule: 'FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=3' }), '2026-01-01', '2026-12-31')).toEqual(['2026-01-31', '2026-02-28', '2026-03-31']);
    expect(days(ev({ date: '2024-02-29', rrule: 'FREQ=YEARLY' }), '2024-01-01', '2033-01-01')).toEqual(['2024-02-29', '2028-02-29', '2032-02-29']);
    expect(describeRule('FREQ=MONTHLY', '2026-01-31')).toContain('sautés');
  });
  it('second Tuesday, last Friday, BYSETPOS of Outlook', () => {
    expect(days(ev({ date: '2026-01-13', rrule: 'FREQ=MONTHLY;BYDAY=2TU;COUNT=3' }), '2026-01-01', '2026-12-31')).toEqual(['2026-01-13', '2026-02-10', '2026-03-10']);
    expect(days(ev({ date: '2026-01-13', rrule: 'FREQ=MONTHLY;BYDAY=TU;BYSETPOS=2;COUNT=3' }), '2026-01-01', '2026-12-31')).toEqual(['2026-01-13', '2026-02-10', '2026-03-10']);
    expect(days(ev({ date: '2026-01-30', rrule: 'FREQ=MONTHLY;BYDAY=-1FR;COUNT=2' }), '2026-01-01', '2026-12-31')).toEqual(['2026-01-30', '2026-02-27']);
  });
  it('keeps the hour of the clock across daylight saving', () => {
    const list = expandEvents([ev({ date: '2026-03-27', tz: Z, rrule: 'FREQ=DAILY;COUNT=4' })], '2026-03-01', '2026-04-10', Z);
    expect(list.map((o) => o.start.slice(11))).toEqual(['10:00', '10:00', '10:00', '10:00']);
    expect(zonedToMs(list[2].start, Z) - zonedToMs(list[1].start, Z)).toBe(23 * 3600000);
    // 02:30 does not exist on 29 March; 02:30 on 25 October is the first of the two.
    expect(occ([ev({ date: '2026-03-29', time: '02:30', tz: Z })], '2026-03-29').start).toBe('2026-03-29T03:30');
    expect(new Date(zonedToMs('2026-10-25T02:30', Z)).toISOString()).toBe('2026-10-25T00:30:00.000Z');
    // New York changes three weeks earlier than Paris.
    const ny = expandEvents([ev({ date: '2026-03-02', time: '09:00', tz: 'America/New_York', rrule: 'FREQ=WEEKLY;COUNT=5' })], '2026-03-01', '2026-04-10', Z);
    expect(ny.map((o) => o.start.slice(11))).toEqual(['15:00', '14:00', '14:00', '14:00', '15:00']);
  });
  it('events saved by earlier versions are unchanged', () => {
    const old = { id: 'ev_1', title: 'Dentiste', date: '2025-11-03', time: '09:30', color: '#dc2626' };
    const [o] = expandEvents([old], '2025-11-03', '2025-11-03', 'Asia/Tokyo');
    expect([o.start, o.end, o.recId, o.allDay]).toEqual(['2025-11-03T09:30', '2025-11-03T09:30', null, false]);
    expect(expandEvents([{ ...old, time: '' }], '2025-11-03', '2025-11-03', Z)[0].allDay).toBe(true);
  });
  it('shows an event on every day it covers', () => {
    const trip = ev({ allDay: true, time: '', endDate: '2026-01-07' });
    expect(['2026-01-04', '2026-01-05', '2026-01-07', '2026-01-08'].map((d) => days(trip, d, d).length)).toEqual([0, 1, 1, 0]);
  });
  it('an unknown rule is shown once and never altered', () => {
    const e = ev({ rrule: 'FREQ=YEARLY;BYWEEKNO=3' });
    expect(days(e, '2026-01-01', '2030-01-01')).toEqual(['2026-01-05']);
    expect(exportIcs([e])).toContain('RRULE:FREQ=YEARLY;BYWEEKNO=3');
  });
});

describe('editing a series', () => {
  const series = [ev({ tz: Z, endTime: '11:00', rrule: 'FREQ=WEEKLY;COUNT=6' })];
  it('this occurrence', () => {
    const next = editOccurrence(series, occ(series, '2026-01-12'), patchOf(occ(series, '2026-01-12'), { title: 'Annulé ?', start: '2026-01-13T15:00', end: '2026-01-13T16:00' }), 'one', Z);
    expect(days(next, '2026-01-01', '2026-02-28')).toEqual(['2026-01-05', '2026-01-13', '2026-01-19', '2026-01-26', '2026-02-02', '2026-02-09']);
    const del = deleteOccurrence(next, occ(next, '2026-01-13'), 'one');
    expect(days(del, '2026-01-01', '2026-02-28')).toHaveLength(5);
    expect(del).toHaveLength(1);
  });
  it('this one and the following ones', () => {
    const o = occ(series, '2026-01-19');
    const next = editOccurrence(series, o, patchOf(o, { start: '2026-01-19T18:00', end: '2026-01-19T19:00' }), 'following', Z);
    const all = expandEvents(next, '2026-01-01', '2026-12-31', Z);
    expect(all.map((x) => x.start.slice(5))).toEqual(['01-05T10:00', '01-12T10:00', '01-19T18:00', '01-26T18:00', '02-02T18:00', '02-09T18:00']);
    expect(new Set(next.map((e) => e.uid)).size).toBe(2);
    expect(days(deleteOccurrence(series, o, 'following'), '2026-01-01', '2026-12-31')).toEqual(['2026-01-05', '2026-01-12']);
  });
  it('all of them, from a later occurrence, keeps the first day and the exceptions', () => {
    const cut = deleteOccurrence(series, occ(series, '2026-01-12'), 'one');
    const o = occ(cut, '2026-01-26');
    const next = editOccurrence(cut, o, patchOf(o, { start: '2026-01-26T08:00', end: '2026-01-26T09:00' }), 'all', Z);
    expect(expandEvents(next, '2026-01-01', '2026-12-31', Z).map((x) => x.start.slice(5))).toEqual(['01-05T08:00', '01-19T08:00', '01-26T08:00', '02-02T08:00', '02-09T08:00']);
  });
  it('renaming all from an occurrence moved alone does not move the others', () => {
    const o = occ(series, '2026-01-12');
    const moved = editOccurrence(series, o, patchOf(o, { start: '2026-01-14T15:00', end: '2026-01-14T16:00' }), 'one', Z);
    const m = occ(moved, '2026-01-14');
    const next = editOccurrence(moved, m, patchOf(m, { title: 'Pilates' }), 'all', Z);
    expect(expandEvents(next, '2026-01-01', '2026-01-20', Z).map((x) => x.start)).toEqual(['2026-01-05T10:00', '2026-01-14T15:00', '2026-01-19T10:00']);
  });
  it('a weekly event starts on one of its days', () => {
    expect(createEvent({ title: 'x', color: '', allDay: false, start: '2026-01-06T10:00', end: '', rrule: 'FREQ=WEEKLY;BYDAY=TH' }, Z).date).toBe('2026-01-08');
  });
  it('reminders follow each occurrence', () => {
    const list = [ev({ tz: Z, reminder: 30, rrule: 'FREQ=DAILY' })];
    const t = zonedToMs('2026-03-29T09:30', Z);
    expect(dueReminders(list, t - 1000, t, Z).map((r) => r.occ.start)).toEqual(['2026-03-29T10:00']);
    expect(dueReminders(list, t, t + 1000, Z)).toHaveLength(0);
  });
});

describe('.ics files', () => {
  it('gives back what it wrote: rule, exceptions, moved occurrence, special characters', () => {
    const list = [
      ev({ title: 'Réunion ; budget, « été »\nsuite', tz: Z, endTime: '11:30', location: 'Salle 2, étage\\3', reminder: 15, rrule: 'FREQ=WEEKLY;UNTIL=20260430T100000;BYDAY=MO', exdates: ['2026-01-12T10:00'] }),
      ev({ id: 'b', seriesId: 'a', recurrenceId: '2026-01-19T10:00', date: '2026-01-20', tz: Z, title: 'Décalée' })
    ];
    const text = exportIcs(list);
    expect(text).toContain('UNTIL=20260430T080000Z');
    expect(text).toContain('EXDATE;TZID=Europe/Paris:20260112T100000');
    expect(text.split('\r\n').every((l) => new TextEncoder().encode(l).length <= 75)).toBe(true);
    const back = parseIcs(text).events;
    expect(contentHash(back)).toBe(contentHash(list));
    expect(back[1].seriesId).toBe(back[0].id);
  });
  it('whole days, UTC, Outlook zones, durations', () => {
    const p = parseIcs(['BEGIN:VCALENDAR', 'VERSION:2.0',
      'BEGIN:VEVENT', 'UID:1', 'DTSTART;VALUE=DATE:20260501', 'DTEND;VALUE=DATE:20260503', 'SUMMARY:Pont', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:2', 'DTSTART:20260701T080000Z', 'DURATION:PT1H30M', 'SUMMARY;LANGUAGE=fr:Long ', ' titre', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:3', 'DTSTART;TZID="Romance Standard Time":20260701T080000', 'DTEND;TZID="Romance Standard Time":20260701T090000', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:4', 'DTSTART;TZID=Chez moi:20260701T080000', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n'));
    expect(p.events[0]).toMatchObject({ allDay: true, date: '2026-05-01', endDate: '2026-05-02' });
    const o = expandEvents(p.events, '2026-07-01', '2026-07-01', Z);
    expect(o.map((x) => `${x.start.slice(11)}-${x.end.slice(11)}`).sort()).toEqual(['08:00-08:00', '08:00-09:00', '10:00-11:30']);
    expect(p.events[1].title).toBe('Long titre');
    expect(p.unknownZones).toEqual(['Chez moi']);
  });
  it('describes a time zone', () => {
    const t = writeComponent(timeZoneComponent(Z, 2026));
    expect(t).toContain('BYMONTH=3;BYDAY=-1SU');
    expect(t).toContain('BYMONTH=10;BYDAY=-1SU');
    expect(t).toContain('DTSTART:20260329T020000');
    expect(writeComponent(timeZoneComponent('America/New_York', 2026))).toContain('BYMONTH=3;BYDAY=2SU');
  });
  it('a local change keeps what it does not know', () => {
    const base = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:u1\r\nDTSTART;TZID=Europe/Paris:20260105T100000\r\nSUMMARY:Avant\r\nATTENDEE;PARTSTAT=ACCEPTED:mailto:b@ex.fr\r\nX-APPLE-THING;A=1:garde\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n';
    const [e] = parseIcs(base).events;
    const out = patchIcs(base, [{ ...e, title: 'Après' }]);
    expect(out).toContain('SUMMARY:Après');
    expect(out).not.toContain('Avant');
    expect(out).toContain('X-APPLE-THING;A=1:garde');
    expect(out).toContain('DTSTART;TZID=Europe/Paris:20260105T100000');
    expect(out).toContain('ATTENDEE;PARTSTAT=ACCEPTED:mailto:b@ex.fr');
  });
});

describe('invitations', () => {
  const invite = (method: string, extra: string[] = [], seq = 1) => ['BEGIN:VCALENDAR', 'VERSION:2.0', `METHOD:${method}`, 'BEGIN:VEVENT', 'UID:inv-1', `SEQUENCE:${seq}`, `DTSTAMP:2026010${seq}T080000Z`,
    'DTSTART:20260210T090000Z', 'DTEND:20260210T100000Z', 'SUMMARY:Point projet', 'LOCATION:Bureau', 'ORGANIZER;CN="Alice Martin":mailto:alice@ex.fr',
    'ATTENDEE;CN=Bob;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:Bob@ex.fr', 'ATTENDEE;PARTSTAT=ACCEPTED:mailto:c@ex.fr', ...extra, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  it('reads the request and answers for one guest only', () => {
    const inv = readInvitation(invite('REQUEST'))!;
    expect([inv.organizer, inv.organizerName, inv.attendees.length]).toEqual(['alice@ex.fr', 'Alice Martin', 2]);
    const r = buildReply(inv, 'bob@ex.fr', 'Bob', 'ACCEPTED');
    expect(r).toContain('METHOD:REPLY');
    expect(r).toContain('UID:inv-1');
    expect(r).toContain('SEQUENCE:1');
    expect(r.match(/ATTENDEE/g)).toHaveLength(1);
    expect(r).toContain('PARTSTAT=ACCEPTED:mailto:Bob@ex.fr');
  });
  it('adds, updates, refuses and cancels', () => {
    const inv = readInvitation(invite('REQUEST'))!;
    expect(applyInvitation([], inv, 'DECLINED')).toEqual([]);
    const list = applyInvitation([], inv, 'ACCEPTED');
    expect(list).toHaveLength(1);
    const newer = readInvitation(invite('REQUEST', [], 2))!;
    expect(isOutdated(newer, list)).toBe(false);
    const list2 = applyInvitation(list, newer, 'TENTATIVE');
    expect(list2.map((e) => [e.id, e.partstat, e.sequence])).toEqual([[list[0].id, 'TENTATIVE', 2]]);
    expect(isOutdated(inv, list2)).toBe(true);
    expect(applyCancellation(list2, readInvitation(invite('CANCEL', [], 3))!)).toEqual([]);
  });
  it('cancels one occurrence without touching the series', () => {
    const inv = readInvitation(invite('REQUEST', ['RRULE:FREQ=WEEKLY;COUNT=3']))!;
    const list = applyInvitation([], inv, 'ACCEPTED');
    const cut = applyCancellation(list, readInvitation(invite('CANCEL', ['RECURRENCE-ID:20260217T090000Z']))!);
    expect(days(cut, '2026-02-01', '2026-03-31')).toEqual(['2026-02-10', '2026-02-24']);
  });
  it('ignores what is not an invitation', () => {
    expect(readInvitation(invite('PUBLISH'))).toBeNull();
    expect(readInvitation('BEGIN:VCALENDAR\nMETHOD:REQUEST\nEND:VCALENDAR')).toBeNull();
    expect(readInvitation(invite('REQUEST').replace('mailto:alice@ex.fr', 'mailto:a@b,c@d'))).toBeNull();
  });
});

describe('synchronisation', () => {
  function world() {
    const server = new Map<string, { ics: string; etag: string }>();
    let n = 0;
    const store = (href: string, ics: string) => { const etag = `"${++n}"`; server.set(href, { ics, etag }); return etag; };
    const net: Transport & { lost?: boolean } = {
      list: async () => [...server].map(([href, r]) => ({ href, etag: r.etag })),
      get: async (h) => h.filter((x) => server.has(x)).map((x) => ({ href: x, ...server.get(x)! })),
      put: async (href, ics, etag) => {
        const now = server.get(href);
        if (etag === null ? now : now?.etag !== etag) return { status: 'conflict', etag: '' };
        const e = store(href, ics);
        if (net.lost) throw new Error('coupure');
        return { status: 'ok', etag: e };
      },
      del: async (href, etag) => {
        const now = server.get(href);
        if (now && now.etag !== etag) return { status: 'conflict', etag: '' };
        server.delete(href);
        return { status: 'ok', etag: '' };
      },
      hrefFor: (uid) => `/cal/${uid}.ics`
    };
    let list: CalEvent[] = [];
    const state: CalSyncState = emptyState();
    const asked: string[] = [];
    let answer = true;
    const host: SyncHost = {
      events: () => list,
      update: async (f) => { list = f(list); },
      saveState: async () => {},
      confirmMass: async (k, c) => { asked.push(`${k}:${c}`); return answer; }
    };
    return {
      server, store, net, state, asked, refuse: () => { answer = false; },
      get list() { return list; },
      edit(f: (l: CalEvent[]) => CalEvent[]) { const b = list; list = f(list); trackDeletions({ c: state }, b, list); },
      sync: () => syncCalendar('c', true, state, net, host)
    };
  }
  const remote = (uid: string, title: string) => exportIcs([ev({ uid, title, tz: Z })], false);

  it('sends, receives, and does nothing the second time', async () => {
    const w = world();
    w.store('/cal/r.ics', remote('r', 'Là-bas'));
    w.edit((l) => [...l, ev({ id: 'x', uid: 'l', calId: 'c', title: 'Ici' })]);
    expect(await w.sync()).toMatchObject({ received: 1, sent: 1, notes: [], errors: [] });
    expect(w.server.size).toBe(2);
    expect(await w.sync()).toMatchObject({ received: 0, sent: 0, removedHere: 0, removedThere: 0 });
  });
  it('keeps both versions of an event changed on both sides', async () => {
    const w = world();
    w.store('/cal/r.ics', remote('r', 'Base'));
    await w.sync();
    w.edit((l) => l.map((e) => ({ ...e, title: 'Ma version' })));
    w.store('/cal/r.ics', remote('r', 'Autre version'));
    const rep = await w.sync();
    expect(rep.notes).toHaveLength(1);
    expect(w.list.map((e) => [e.title, e.calId])).toEqual([['Autre version', 'c'], ['Ma version (votre version)', undefined]]);
    expect(w.server.get('/cal/r.ics')!.ics).toContain('Autre version');
    expect((await w.sync()).notes).toEqual([]);
  });
  it('a change made elsewhere between reading and sending is not overwritten', async () => {
    const w = world();
    w.store('/cal/r.ics', remote('r', 'Base'));
    await w.sync();
    w.edit((l) => l.map((e) => ({ ...e, title: 'Ma version' })));
    const put = w.net.put;
    w.net.put = async (...a) => { w.net.put = put; w.store('/cal/r.ics', remote('r', 'Juste avant')); return put(...a); };
    await w.sync();
    expect(w.server.get('/cal/r.ics')!.ics).toContain('Juste avant');
    expect(w.list.map((e) => e.title)).toEqual(['Juste avant', 'Ma version (votre version)']);
  });
  it('an answer lost after sending does not create a duplicate', async () => {
    const w = world();
    w.edit(() => [ev({ uid: 'l', calId: 'c' })]);
    w.net.lost = true;
    await expect(w.sync()).rejects.toThrow('coupure');
    w.net.lost = false;
    const rep = await w.sync();
    expect([rep.notes, w.list.length, w.server.size]).toEqual([[], 1, 1]);
  });
  it('deletes there only what the user deleted here', async () => {
    const w = world();
    for (const u of ['a', 'b']) w.store(`/cal/${u}.ics`, remote(u, u));
    await w.sync();
    w.edit((l) => l.filter((e) => e.uid !== 'a'));
    expect((await w.sync()).removedThere).toBe(1);
    expect([...w.server.keys()]).toEqual(['/cal/b.ics']);
  });
  it('an empty local file restores the events instead of deleting them', async () => {
    const w = world();
    for (const u of ['a', 'b', 'd']) w.store(`/cal/${u}.ics`, remote(u, u));
    await w.sync();
    const undo = w.list;
    w.edit(() => []);
    w.state.deleted = [];
    await w.sync();
    expect([w.server.size, w.list.length]).toEqual([3, undo.length]);
  });
  it('deleted here but changed there: comes back', async () => {
    const w = world();
    w.store('/cal/r.ics', remote('r', 'Base'));
    await w.sync();
    w.edit(() => []);
    w.store('/cal/r.ics', remote('r', 'Nouveau lieu'));
    const rep = await w.sync();
    expect(rep.notes[0]).toContain('remis');
    expect([w.list.length, w.server.size]).toEqual([1, 1]);
  });
  it('deleted there: removed here, unless changed here or suspicious', async () => {
    const w = world();
    for (const u of ['a', 'b']) w.store(`/cal/${u}.ics`, remote(u, u));
    await w.sync();
    w.edit((l) => l.map((e) => (e.uid === 'b' ? { ...e, notes: 'à garder' } : e)));
    w.server.clear();
    await w.sync();
    expect(w.list.map((e) => [e.title, e.calId])).toEqual([['b', undefined]]);

    const m = world();
    for (let i = 0; i < 6; i++) m.store(`/cal/${i}.ics`, remote(String(i), String(i)));
    await m.sync();
    m.server.clear();
    m.refuse();
    await m.sync();
    expect([m.asked, m.list.length, m.server.size]).toEqual([['remove-local:6'], 6, 0]);
  });
  it('a read-only calendar is replaced only by a complete one', () => {
    const list = [ev({ id: 'mine' })];
    const a = replaceFeed(list, 'f', remote('z', 'Google'), '#111111');
    expect(replaceFeed(a.events, 'f', remote('z', 'Google 2'), '#111111').events.map((e) => e.title)).toEqual(['Yoga', 'Google 2']);
    expect(() => replaceFeed(list, 'f', '<html>', '#1')).toThrow();
    expect(() => replaceFeed(list, 'f', 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT', '#1')).toThrow();
  });
});

it('helpers', () => {
  expect(addDays('2026-02-28', 1)).toBe('2026-03-01');
  expect(convertWall('2026-07-01T00:30', 'UTC', 'America/New_York')).toBe('2026-06-30T20:30');
});
