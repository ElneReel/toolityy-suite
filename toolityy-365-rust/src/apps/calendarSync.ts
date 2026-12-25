// Two-way synchronisation of one CalDAV calendar. The network is behind
// `Transport`, so that the decisions below can be tested without a server.
import { newId, newUid, type CalEvent } from './calendarModel';
import { exportIcs, parseIcs, patchIcs } from './ics';

export interface RemoteItem { href: string; etag: string }
export interface RemoteResource extends RemoteItem { ics: string }
export interface PutResult { status: 'ok' | 'conflict' | 'refused'; etag: string; message?: string }

export interface Transport {
  list(): Promise<RemoteItem[]>;
  get(hrefs: string[]): Promise<RemoteResource[]>;
  /** `etag` null: only if nothing has this address yet. */
  put(href: string, ics: string, etag: string | null): Promise<PutResult>;
  /** Only if the version on the server is still `etag`. */
  del(href: string, etag: string): Promise<PutResult>;
  hrefFor(uid: string): string;
}

export interface SyncedResource { etag: string; uid: string; hash: string; ics: string }
export interface CalSyncState {
  resources: Record<string, SyncedResource>;
  /** Events the user deleted here. Without this proof nothing is deleted on the server. */
  deleted: string[];
}
export const emptyState = (): CalSyncState => ({ resources: {}, deleted: [] });

export interface SyncHost {
  events(): CalEvent[];
  /** Reads the latest list, changes it and saves it, in one go. */
  update(change: (list: CalEvent[]) => CalEvent[]): Promise<void>;
  saveState(state: CalSyncState): Promise<void>;
  confirmMass(kind: 'remove-local' | 'send', count: number): Promise<boolean>;
}

export interface SyncReport {
  received: number;
  sent: number;
  removedHere: number;
  removedThere: number;
  /** One plain sentence for each decision the user must know about. */
  notes: string[];
  errors: string[];
}

const KEYS: (keyof CalEvent)[] = ['title', 'date', 'time', 'endDate', 'endTime', 'allDay', 'tz', 'location', 'notes', 'rrule', 'exdates', 'rdates', 'recurrenceId', 'reminder'];

/** Same text for the same content, whatever the identifiers and the colour. */
export function contentHash(group: CalEvent[]): string {
  return JSON.stringify(group
    .map((e) => KEYS.map((k) => { const v = e[k]; return v === undefined || v === '' || v === false || (Array.isArray(v) && !v.length) ? null : v; }))
    .sort((a, b) => String(a[12] ?? '').localeCompare(String(b[12] ?? ''))));
}

const label = (g: CalEvent[]) => `« ${(g.find((e) => !e.recurrenceId) ?? g[0])?.title || 'Sans titre'} »`;

export async function syncCalendar(calId: string, writable: boolean, state: CalSyncState, net: Transport, host: SyncHost, color = '#0891b2'): Promise<SyncReport> {
  const rep: SyncReport = { received: 0, sent: 0, removedHere: 0, removedThere: 0, notes: [], errors: [] };
  const groupIn = (list: CalEvent[], uid: string) => list.filter((e) => e.calId === calId && e.uid === uid);
  const isDeleted = (uid: string) => state.deleted.includes(uid);
  const forget = (uid: string) => { state.deleted = state.deleted.filter((u) => u !== uid); };

  /** Turns the local version into an ordinary event of this computer: nothing the user wrote is lost. */
  const keepCopy = (list: CalEvent[], group: CalEvent[], suffix: string): CalEvent[] => {
    const uid = newUid();
    const ids = new Map(group.map((e) => [e.id, newId()]));
    return [...list, ...group.map((e) => ({
      ...e, id: ids.get(e.id)!, uid, seriesId: e.seriesId ? ids.get(e.seriesId) : undefined, calId: undefined, title: `${e.title}${suffix}`
    }))];
  };

  /** Brings one version of the server here. */
  const receive = async (r: RemoteResource): Promise<void> => {
    const parsed = parseIcs(r.ics, color);
    const uid = parsed.events[0]?.uid;
    if (!uid) {
      if (!/BEGIN:V(TODO|JOURNAL|FREEBUSY)/i.test(r.ics)) rep.errors.push('Un événement du serveur est illisible : il a été ignoré, sans être modifié.');
      return;
    }
    const remote = parsed.events.filter((e) => e.uid === uid);
    const remoteHash = contentHash(remote);
    const prev = state.resources[r.href];
    let note = '';
    let got = false;
    await host.update((list) => {
      const local = groupIn(list, uid);
      const localHash = local.length ? contentHash(local) : '';
      if (local.length && localHash === remoteHash) return list;
      const byRec = new Map(local.map((e) => [e.recurrenceId || '', e]));
      const ids = new Map(remote.map((e) => [e.id, byRec.get(e.recurrenceId || '')?.id || e.id]));
      const incoming = remote.map((e) => {
        const was = byRec.get(e.recurrenceId || '');
        return { ...e, id: ids.get(e.id)!, seriesId: e.seriesId ? ids.get(e.seriesId) : undefined, calId, color: was?.color || color, partstat: was?.partstat, stamp: was?.stamp };
      });
      const gone = new Set(local.map((e) => e.id));
      let next = [...list.filter((e) => !gone.has(e.id)), ...incoming];
      if (local.length && localHash !== prev?.hash) {
        next = keepCopy(next, local, ' (votre version)');
        note = `${label(remote)} a été modifié ici et ailleurs. Les deux versions sont gardées : la vôtre porte la mention « votre version » et reste sur cet ordinateur.`;
      } else if (!local.length && isDeleted(uid)) {
        note = `${label(remote)} avait été supprimé ici, mais modifié ailleurs entre-temps : il a été remis dans l’agenda.`;
      }
      got = true;
      return next;
    });
    forget(uid);
    state.resources[r.href] = { etag: r.etag, uid, hash: remoteHash, ics: r.ics };
    await host.saveState(state);
    if (got) rep.received++;
    if (note) rep.notes.push(note);
  };

  // ------------------------------------------------ what changed there
  const remote = await net.list();
  const present = new Map(remote.map((r) => [r.href, r.etag]));
  const here = host.events();
  const wanted = remote.filter((r) => {
    const s = state.resources[r.href];
    if (!s || !r.etag || s.etag !== r.etag) return true;
    // Missing here without having been deleted by the user (restored backup, damaged file): taken again.
    return !groupIn(here, s.uid).length && !isDeleted(s.uid);
  }).map((r) => r.href);
  if (wanted.length) for (const r of await net.get(wanted)) await receive(r);

  const vanished = Object.keys(state.resources).filter((h) => !present.has(h));
  const known = Object.keys(state.resources).length;
  const many = vanished.length >= 5 && vanished.length * 2 >= known;
  if (vanished.length && (!many || await host.confirmMass('remove-local', vanished.length))) {
    for (const href of vanished) {
      const s = state.resources[href];
      let note = '';
      let removed = false;
      await host.update((list) => {
        const local = groupIn(list, s.uid);
        if (!local.length) return list;
        const ids = new Set(local.map((e) => e.id));
        const rest = list.filter((e) => !ids.has(e.id));
        if (contentHash(local) === s.hash) { removed = true; return rest; }
        note = `${label(local)} a été supprimé sur le serveur, mais vous l’aviez modifié ici : il est gardé sur cet ordinateur seulement.`;
        return keepCopy(rest, local, '');
      });
      if (removed) rep.removedHere++;
      if (note) rep.notes.push(note);
      forget(s.uid);
      delete state.resources[href];
      await host.saveState(state);
    }
  } else if (vanished.length) {
    rep.notes.push(`${vanished.length} événements absents du serveur ont été gardés ici. Rien n’a été envoyé.`);
    return rep;
  }
  if (!writable) return rep;

  // ------------------------------------------------- what changed here
  /** The server has another version: look at it before deciding anything. */
  const changedThere = async (href: string, name: string) => {
    const [now] = await net.get([href]);
    if (now && now.etag !== state.resources[href]?.etag) return receive(now);
    rep.errors.push(`${name} : le serveur a refusé la modification. Votre version reste ici.`);
  };

  for (const uid of [...state.deleted]) {
    const entry = Object.entries(state.resources).find(([, s]) => s.uid === uid);
    if (!entry || groupIn(host.events(), uid).length) { forget(uid); await host.saveState(state); continue; }
    const [href, s] = entry;
    const res = await net.del(href, s.etag);
    if (res.status === 'ok') {
      rep.removedThere++;
      forget(uid);
      delete state.resources[href];
      await host.saveState(state);
    } else if (res.status === 'conflict') await changedThere(href, 'Suppression');
    else rep.errors.push(`Suppression refusée par le serveur. ${res.message || ''}`.trim());
  }

  const uids = [...new Set(host.events().filter((e) => e.calId === calId && e.uid).map((e) => e.uid!))];
  const hrefOf = new Map(Object.entries(state.resources).map(([h, s]) => [s.uid, h]));
  const toSend = uids.filter((uid) => {
    const h = hrefOf.get(uid);
    return !h || state.resources[h].hash !== contentHash(groupIn(host.events(), uid));
  });
  const replacing = toSend.filter((u) => hrefOf.has(u)).length;
  if (replacing >= 10 && replacing * 3 >= hrefOf.size && !await host.confirmMass('send', replacing)) {
    rep.notes.push(`${replacing} événements modifiés ici n’ont pas été envoyés, comme demandé.`);
    return rep;
  }
  for (const uid of toSend) {
    const group = groupIn(host.events(), uid);
    if (!group.length) continue;
    const known = hrefOf.get(uid);
    const href = known ?? net.hrefFor(uid);
    const hash = contentHash(group);
    const ics = known ? patchIcs(state.resources[known].ics, group) : exportIcs(group, false);
    const res = await net.put(href, ics, known ? state.resources[known].etag : null);
    if (res.status === 'ok') {
      rep.sent++;
      // The version sent is the reference, even if the event was edited again meanwhile.
      state.resources[href] = { etag: res.etag, uid, hash, ics };
      await host.saveState(state);
      if (!res.etag) {
        const [now] = await net.get([href]);
        // Without the version number, the next change could not be protected.
        if (now) { state.resources[href].etag = now.etag; await receive(now); }
      }
    } else if (res.status === 'conflict') await changedThere(href, label(group));
    else rep.errors.push(`${label(group)} n’a pas été accepté par le serveur. ${res.message || ''}`.trim());
  }
  return rep;
}

/** Replaces the content of a read-only calendar. Throws when the text is not a complete calendar. */
export function replaceFeed(list: CalEvent[], feedId: string, ics: string, color: string): { events: CalEvent[]; count: number; unknownZones: string[] } {
  const p = parseIcs(ics, color);
  if (!p.isCalendar || !/END:VCALENDAR\s*$/i.test(ics)) throw new Error('Cette adresse ne donne pas un calendrier complet. Rien n’a été changé.');
  const ids = new Map(p.events.map((e) => [e.id, `${feedId}|${e.uid}|${e.recurrenceId || ''}`]));
  const fresh = p.events.map((e) => ({ ...e, id: ids.get(e.id)!, seriesId: e.seriesId ? ids.get(e.seriesId) : undefined, calId: feedId, color }));
  return { events: [...list.filter((e) => e.calId !== feedId), ...fresh], count: fresh.length, unknownZones: p.unknownZones };
}
