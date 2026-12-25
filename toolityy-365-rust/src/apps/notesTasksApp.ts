/**
 * Notes and tasks. `body` always holds the plain text of a note, as in the older
 * versions; the formatted version is beside it, in `html`.
 */
import DOMPurify from 'dompurify';
import { createListStore, newId, norm, type ListIo, type ListStore } from './contactsApp';
import { addStyle, editCore, escHtml as esc, htmlToMarkdown, htmlToPlain, linkRow, safeUrl, textToHtml, toolBtn } from './richMailEditor';

// ---------------------------------------------------------------- notes

export interface Note {
  id: string; title: string; body: string; updatedAt: string;
  html?: string;
  /** Print of the `body` written with `html`: another one means that an older version changed the text. */
  htmlOf?: string;
  notebook?: string; pinned?: boolean; color?: string; createdAt?: string;
  /** In the bin since this date. */
  deletedAt?: string;
  [other: string]: unknown;
}

function print(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return `${s.length}:${h.toString(36)}`;
}

export function cleanNoteHtml(html: string): string {
  const safe = DOMPurify.sanitize(html, {
    ALLOWED_TAGS: ['p', 'div', 'br', 'h1', 'h2', 'h3', 'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'del', 'ul', 'ol', 'li', 'a', 'blockquote', 'hr'],
    ALLOWED_ATTR: ['href', 'class', 'data-done'],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false
  });
  const doc = new DOMParser().parseFromString(safe, 'text/html');
  doc.body.querySelectorAll('*').forEach((el) => {
    if (el.tagName === 'UL' && el.classList.contains('t-check')) el.className = 't-check'; else el.removeAttribute('class');
    if (el.tagName !== 'LI' || !el.parentElement?.classList.contains('t-check')) el.removeAttribute('data-done');
    if (el.tagName === 'A') { const u = safeUrl(el.getAttribute('href') || ''); if (u) el.setAttribute('href', u); else el.replaceWith(...Array.from(el.childNodes)); }
  });
  return doc.body.innerHTML;
}

export const noteHtml = (n: Note): string =>
  typeof n.html === 'string' && n.htmlOf === print(n.body || '') ? cleanNoteHtml(n.html) : textToHtml(n.body || '');

/** Fields to write for a new content. */
export function noteContent(html: string): { html: string; body: string; htmlOf: string } {
  const clean = cleanNoteHtml(html);
  const body = htmlToPlain(clean);
  return { html: clean, body, htmlOf: print(body) };
}

export type NoteSort = 'recent' | 'title' | 'added';
export interface NoteView { q?: string; notebook?: string; bin?: boolean; sort?: NoteSort }
export function listNotes(notes: Note[], v: NoteView): Note[] {
  const words = norm(v.q).split(' ');
  const l = notes.filter((n) => n && n.id && Boolean(n.deletedAt) === Boolean(v.bin) && (v.bin || !v.notebook || n.notebook === v.notebook)
    && (!v.q || (() => { const t = norm(`${n.title} ${n.body} ${n.notebook || ''}`); return words.every((w) => t.includes(w)); })()));
  if (v.sort === 'title') l.sort((a, b) => norm(a.title).localeCompare(norm(b.title), 'fr', { numeric: true }));
  else if (v.sort !== 'added') l.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  return [...l.filter((n) => n.pinned), ...l.filter((n) => !n.pinned)];
}

/**
 * Writes the text of a note. If another window changed it since `from`, its
 * version is kept beside, as another note.
 */
export function writeNote(list: Note[], note: Note, patch: Partial<Note>, from: string, copyId: string): Note[] {
  const cur = list.find((n) => n.id === note.id);
  if (!cur) return [{ ...note, ...patch }, ...list];
  const lost = patch.body !== undefined && cur.body !== from && cur.body !== patch.body && !list.some((n) => n.id === copyId);
  return list.flatMap((n) => (n !== cur ? [n] : [{ ...cur, ...patch }, ...(lost ? [{ ...cur, id: copyId, title: `${cur.title} (autre version)` }] : [])]));
}

export function noteDocument(n: Note): string {
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>${esc(n.title || 'Note')}</title><style>body{font:16px/1.6 'Segoe UI',Arial,sans-serif;color:#1c1917;max-width:760px;margin:32px auto;padding:0 20px;}a{color:#1d4ed8;}ul.t-check{list-style:none;padding-left:0;}ul.t-check>li::before{content:'\\2610\\00a0';}ul.t-check>li[data-done="1"]::before{content:'\\2611\\00a0';}blockquote{margin-left:0;padding-left:14px;border-left:3px solid #d6d0c6;}@media print{body{margin:0 auto;}}</style></head><body><h1>${esc(n.title || 'Sans titre')}</h1>${noteHtml(n)}</body></html>`;
}
export const noteMarkdown = (n: Note) => `# ${n.title || 'Sans titre'}\n\n${htmlToMarkdown(noteHtml(n))}\n`;
export const noteText = (n: Note) => `${n.title || 'Sans titre'}\n\n${n.body || ''}\n`;

// ---------------------------------------------------------------- tasks

export type Repeat = 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'yearly';
export interface SubTask { id: string; title: string; done: boolean }
export interface Task {
  id: string; title: string;
  /** 'med' in the older versions; 'low' and 'high' are added. */
  prio: string;
  /** AAAA-MM-JJ, or empty. */
  due: string;
  done: boolean;
  dueTime?: string; notes?: string; subtasks?: SubTask[];
  repeat?: Repeat;
  /** Day of the month asked for, so that the 31st comes back after February. */
  repeatDay?: number;
  /** Minutes before the due time. Without it, no reminder. */
  reminder?: number;
  /** Reminder already shown, so that a single window shows it, once. */
  remindedFor?: string;
  doneAt?: string; createdAt?: string;
  [other: string]: unknown;
}

const pad = (n: number) => String(n).padStart(2, '0');
export const isoDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dayOf = (iso: string) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); };

/** Next date after `due` that is not already past. */
export function nextDue(due: string, repeat: Repeat, today: string, day = 0): string {
  const start = dayOf(due || today);
  const want = day || start.getDate();
  let d = start;
  for (let i = 1; i < 20000; i++) {
    if (repeat === 'monthly' || repeat === 'yearly') {
      const step = repeat === 'monthly' ? i : i * 12;
      const last = new Date(start.getFullYear(), start.getMonth() + step + 1, 0).getDate();
      d = new Date(start.getFullYear(), start.getMonth() + step, Math.min(want, last));
    } else d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i * (repeat === 'weekly' ? 7 : 1));
    if (repeat === 'weekdays' && (d.getDay() === 0 || d.getDay() === 6)) continue;
    if (isoDay(d) >= today) break;
  }
  return isoDay(d);
}

/** Ticks a task. A repeated one stays in the list as done, and its next date is added. */
export function setTaskDone(list: Task[], id: string, done: boolean, now = new Date()): Task[] {
  const t = list.find((x) => x.id === id);
  if (!t || Boolean(t.done) === done) return list;
  const next: Task = { ...t, done };
  if (!done) { delete next.doneAt; return list.map((x) => (x === t ? next : x)); }
  next.doneAt = now.toISOString();
  if (!t.repeat) return list.map((x) => (x === t ? next : x));
  const day = t.repeatDay || (t.due ? dayOf(t.due).getDate() : now.getDate());
  const due = nextDue(t.due, t.repeat, isoDay(now), day);
  // Same id whatever the window: ticking twice cannot add it twice.
  const nid = `${id.replace(/_r\d{4}-\d\d-\d\d$/, '')}_r${due}`;
  const again: Task = { ...t, id: nid, due, done: false, repeatDay: day, createdAt: now.toISOString() };
  delete again.remindedFor;
  if (t.subtasks) again.subtasks = t.subtasks.map((s) => ({ ...s, done: false }));
  delete next.repeat;
  return list.flatMap((x) => (x === t ? (list.some((y) => y.id === nid) ? [next] : [again, next]) : [x]));
}

export const isLate = (t: Task, now = new Date()) => {
  const today = isoDay(now);
  return !t.done && Boolean(t.due) && (t.due < today || (t.due === today && Boolean(t.dueTime) && t.dueTime! < `${pad(now.getHours())}:${pad(now.getMinutes())}`));
};
export type TaskFilter = 'all' | 'open' | 'today' | 'late' | 'week' | 'done';
export type TaskSort = 'due' | 'prio' | 'title' | 'added';
const RANK: Record<string, number> = { high: 0, med: 1, low: 2 };
const rank = (t: Task) => RANK[t.prio] ?? 1;

export function listTasks(tasks: Task[], filter: TaskFilter, sort: TaskSort, now = new Date()): Task[] {
  const today = isoDay(now);
  const week = isoDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7));
  const l = tasks.filter((t) => t && t.id && (filter === 'all' || (filter === 'done' ? t.done : !t.done)
    && (filter === 'today' ? t.due === today : filter === 'late' ? isLate(t, now) : filter === 'week' ? Boolean(t.due) && t.due <= week : true)));
  const due = (t: Task) => `${t.due || '9999'} ${t.dueTime || '99'}`;
  if (sort === 'due') l.sort((a, b) => due(a).localeCompare(due(b)) || rank(a) - rank(b));
  if (sort === 'prio') l.sort((a, b) => rank(a) - rank(b) || due(a).localeCompare(due(b)));
  if (sort === 'title') l.sort((a, b) => norm(a.title).localeCompare(norm(b.title), 'fr', { numeric: true }));
  return [...l.filter((t) => !t.done), ...l.filter((t) => t.done)];
}

const reminderKey = (t: Task) => `${t.due}T${t.dueTime || ''}|${t.reminder}`;
/** Without a time, the reminder is counted from 9 o'clock. */
export function dueReminders(tasks: Task[], now = new Date()): Task[] {
  return tasks.filter((t) => {
    if (!t || t.done || !t.due || typeof t.reminder !== 'number' || t.remindedFor === reminderKey(t)) return false;
    const [h, m] = (t.dueTime || '09:00').split(':').map(Number);
    const at = dayOf(t.due);
    at.setHours(h, m - t.reminder, 0, 0);
    return now >= at;
  });
}

/**
 * Watches the reminders, even while the notes page is closed. Each one is
 * marked in the list before it is shown: two windows cannot both show it.
 */
export function startTaskReminders(io: ListIo<Task>, onReminder: (t: Task) => void, everyMs = 30000): () => void {
  const store = createListStore<Task>('tasks', io);
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      for (const t of dueReminders(store.items())) {
        const key = reminderKey(t);
        const mine = (x: Task) => x.id === t.id && !x.done && reminderKey(x) === key && x.remindedFor !== key;
        const before = await store.commit((l) => (l.some(mine) ? l.map((x) => (mine(x) ? { ...x, remindedFor: key } : x)) : l));
        if (before?.some(mine)) onReminder(t);
      }
    } finally { busy = false; }
  };
  void store.init().then(tick).catch(() => {});
  store.subscribe(() => void tick());
  const id = setInterval(() => void tick(), everyMs);
  return () => { clearInterval(id); store.destroy(); };
}

// ---------------------------------------------------------------- view

export interface NotesTasksDeps {
  notes: ListIo<Note>;
  tasks: ListIo<Task>;
  toast(msg: string): void;
  saveFile(blob: Blob, name: string): Promise<unknown>;
  openLink(url: string): void;
  /** For reading only. Notes in the bin are left out. */
  onNotesChange?(notes: Note[]): void;
  onTasksChange?(tasks: Task[]): void;
}
export interface NotesTasksController {
  openNote(id: string): void;
  openTask(id: string): void;
  /** Writes what is being typed. To call when the page or the window is left. */
  flush(): Promise<void>;
  isUnsaved(): boolean;
  reload(): Promise<void>;
  destroy(): void;
}

const COLORS: [string, string][] = [['', 'Aucune couleur'], ['#dc2626', 'Rouge'], ['#d97706', 'Orange'], ['#ca8a04', 'Jaune'], ['#16a34a', 'Vert'], ['#2563eb', 'Bleu'], ['#9333ea', 'Violet'], ['#db2777', 'Rose']];
const PRIO: [string, string][] = [['high', 'Haute'], ['med', 'Normale'], ['low', 'Basse']];
const REPEAT: [string, string][] = [['', 'Jamais'], ['daily', 'Tous les jours'], ['weekdays', 'Du lundi au vendredi'], ['weekly', 'Toutes les semaines'], ['monthly', 'Tous les mois'], ['yearly', 'Tous les ans']];
const REMIND: [string, string][] = [['', 'Aucun'], ['0', 'À l’heure prévue'], ['10', '10 minutes avant'], ['30', '30 minutes avant'], ['60', '1 heure avant'], ['1440', '1 jour avant']];
const options = (l: [string, string][], cur = '') => l.map(([v, t]) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(t)}</option>`).join('');
const dayText = (t: Task) => t.due ? dayOf(t.due).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', ...(t.due.slice(0, 4) === String(new Date().getFullYear()) ? {} : { year: 'numeric' }) } as Intl.DateTimeFormatOptions) + (t.dueTime ? ` à ${t.dueTime}` : '') : '';

export async function mountNotesTasks(host: HTMLElement, d: NotesTasksDeps): Promise<NotesTasksController> {
  addStyle('t365-nt-style', `
    .nt-grid{display:grid;grid-template-columns:minmax(0,1.7fr) minmax(290px,1fr);gap:16px;align-items:start;}
    .nt-notes{display:grid;grid-template-columns:190px minmax(0,1fr);gap:12px;margin-top:10px;}
    .nt-list{display:flex;flex-direction:column;gap:5px;max-height:62vh;overflow-y:auto;}
    .nt-item{display:block;width:100%;text-align:left;padding:7px 9px;border:1px solid var(--t-border);border-left-width:4px;border-radius:8px;background:var(--t-surface-2);color:var(--t-text);font:inherit;font-size:.82rem;cursor:pointer;overflow:hidden;}
    .nt-item.active{border-color:var(--t-accent);box-shadow:0 0 0 1px var(--t-accent);} .nt-item span{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .nt-ed{min-height:300px;max-height:56vh;overflow:auto;padding:12px 14px;border:1px solid var(--t-border);border-radius:8px;background:var(--t-surface);color:var(--t-text);line-height:1.55;outline:none;overflow-wrap:anywhere;}
    .nt-ed:focus{border-color:var(--t-accent);} .nt-ed a{color:var(--t-accent);} .nt-ed h1,.nt-ed h2,.nt-ed h3{margin:.5em 0 .3em;line-height:1.3;} .nt-ed p{margin:0 0 .6em;}
    .nt-ed blockquote{margin:0 0 .6em;padding-left:12px;border-left:3px solid var(--t-border);}
    .nt-ed ul.t-check{list-style:none;padding-left:0;} .nt-ed ul.t-check>li{position:relative;padding-left:26px;}
    .nt-ed ul.t-check>li::before{content:'';position:absolute;left:2px;top:.25em;width:14px;height:14px;border:1.5px solid var(--t-muted);border-radius:4px;cursor:pointer;}
    .nt-ed ul.t-check>li[data-done="1"]::before{content:'✓';background:var(--t-ok);border-color:var(--t-ok);color:#fff;font-size:12px;line-height:14px;text-align:center;}
    .nt-ed ul.t-check>li[data-done="1"]{text-decoration:line-through;opacity:.65;}
    .nt-task{display:flex;gap:8px;align-items:flex-start;padding:8px 10px;border:1px solid var(--t-border);border-radius:8px;background:var(--t-surface-2);margin-bottom:6px;}
    .nt-task button.nt-open{flex:1;min-width:0;border:0;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer;padding:0;overflow-wrap:anywhere;} .nt-task.done .nt-t{text-decoration:line-through;opacity:.6;} .nt-late{color:var(--t-danger);font-weight:600;}
    .nt-undo{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;margin:8px 0;border-radius:8px;background:var(--t-surface-2);border:1px solid var(--t-border);font-size:.82rem;}
    .nt-form{padding:10px;border:1px solid var(--t-accent);border-radius:9px;margin-bottom:10px;display:flex;flex-direction:column;gap:8px;} .nt-form label{flex:1;min-width:120px;}
    @media(max-width:1000px){.nt-grid{grid-template-columns:minmax(0,1fr);}} @media(max-width:640px){.nt-notes{grid-template-columns:minmax(0,1fr);}.nt-list{max-height:24vh;}}`);
  const sel = (k: string, label: string, opts: string) => `<select class="t-select" data-${k} aria-label="${label}" style="flex:1;width:auto;min-width:110px;">${opts}</select>`;
  host.innerHTML = `<div class="nt-grid">
    <div class="t-card">
      <div class="t-between"><h3 style="margin:0;">Mes notes (<span data-ncount>0</span>)</h3><button type="button" class="t-btn t-btn-primary t-btn-sm" data-act="newnote">+ Nouvelle note</button></div>
      <div class="t-row" style="margin-top:10px;"><input class="t-input" type="search" data-nq placeholder="Rechercher dans les notes…" aria-label="Rechercher dans les notes" style="flex:2;width:auto;min-width:150px;" />
        ${sel('book', 'Carnet', '')}${sel('nsort', 'Trier les notes', options([['recent', 'Modifiées récemment'], ['title', 'Par titre'], ['added', 'Ordre d’ajout']]))}</div>
      <div data-nundo></div>
      <div class="nt-notes"><div class="nt-list" data-nlist></div><div data-editor></div></div>
    </div>
    <div class="t-card">
      <div class="t-between" style="margin-bottom:8px;"><h3 style="margin:0;">Choses à faire (<span data-tcount></span>)</h3><span class="t-muted" data-pct></span></div>
      <div class="t-bar" style="margin-bottom:10px;"><div data-bar style="width:0;"></div></div>
      <div class="t-row" style="margin-bottom:8px;"><input class="t-input" data-tnew placeholder="Ajouter une tâche, puis Entrée…" aria-label="Nouvelle tâche" style="flex:1;width:auto;min-width:130px;" /><input class="t-input" type="date" data-tdate aria-label="Échéance" style="width:auto;" /><button type="button" class="t-btn t-btn-primary" data-act="addtask" aria-label="Ajouter la tâche">+</button></div>
      <div class="t-row" style="margin-bottom:10px;">${sel('tfilter', 'Afficher', options([['all', 'Toutes'], ['open', 'À faire'], ['today', 'Aujourd’hui'], ['late', 'En retard'], ['week', '7 prochains jours'], ['done', 'Terminées']]))}${sel('tsort', 'Trier les tâches', options([['due', 'Par échéance'], ['prio', 'Par priorité'], ['title', 'Par titre'], ['added', 'Ordre d’ajout']]))}</div>
      <div data-tundo></div><div data-tform></div><div data-tlist></div>
    </div></div>`;
  const $ = <E extends HTMLElement = HTMLInputElement>(s: string) => host.querySelector<E>(s)!;
  const fail = (e: unknown) => d.toast(`Enregistrement impossible, nouvel essai à la prochaine modification : ${String(e)}`);
  const notes = createListStore<Note>('notes', d.notes, fail);
  const tasks = createListStore<Task>('tasks', d.tasks, fail);
  const note = (id: string) => notes.items().find((n) => n?.id === id);
  const task = (id: string) => tasks.items().find((t) => t?.id === id);
  const stamp = () => new Date().toISOString();

  // ---------------------------------------------- notes
  let activeId = '';
  let bin = false;
  let baseBody = '';
  let shownTitle = '';
  let dirty = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let core: ReturnType<typeof editCore> | null = null;
  const undos: Record<'n' | 't', { label: string; run: () => void } | null> = { n: null, t: null };
  const setUndo = (k: 'n' | 't', label: string, run?: () => void) => {
    undos[k] = run ? { label, run } : null;
    $(`[data-${k}undo]`).innerHTML = run ? `<div class="nt-undo" role="status"><span>${esc(label)}</span><button type="button" class="t-btn t-btn-sm" data-act="undo${k}">Annuler</button></div>` : '';
  };
  const patchNote = (id: string, patch: Partial<Note>) => notes.commit((l) => l.map((n) => {
    if (n.id !== id) return n;
    const x: Note = { ...n, ...patch };
    for (const k of Object.keys(patch)) if (patch[k] === undefined) delete x[k];
    return x;
  }));

  async function saveNote(): Promise<void> {
    clearTimeout(timer);
    const n = note(activeId);
    if (!dirty || !n || !core) return;
    dirty = false;
    const title = $('[data-ntitle]').value;
    const c = noteContent($<HTMLElement>('.nt-ed').innerHTML);
    const patch: Partial<Note> = {};
    if (title !== shownTitle) patch.title = title;
    if (c.html !== cleanNoteHtml(noteHtml(n))) Object.assign(patch, c);
    if (!Object.keys(patch).length) return;
    patch.updatedAt = stamp();
    const from = baseBody;
    const copyId = newId('n');
    if (patch.body !== undefined) baseBody = patch.body;
    shownTitle = title;
    const before = await notes.commit((l) => writeNote(l, n, patch, from, copyId));
    const other = before?.find((x) => x.id === n.id);
    if (other && patch.body !== undefined && other.body !== from && other.body !== patch.body) d.toast('Cette note a aussi été modifiée dans une autre fenêtre : les deux versions sont gardées.');
  }
  const typed = () => { dirty = true; clearTimeout(timer); timer = setTimeout(() => void saveNote(), 400); };

  function renderNotes() {
    const all = notes.items().filter((n) => n && n.id);
    const live = all.filter((n) => !n.deletedAt);
    const books = [...new Set(live.map((n) => n.notebook).filter(Boolean) as string[])].sort((a, b) => a.localeCompare(b, 'fr'));
    const s = $<HTMLSelectElement>('[data-book]');
    const html = options([['', 'Tous les carnets'], ...books.map((b) => [`b:${b}`, b] as [string, string]), ['bin', `Corbeille (${all.length - live.length})`]]);
    if (s.dataset.html !== html) { const cur = s.value; s.innerHTML = html; s.dataset.html = html; s.value = cur; if (s.selectedIndex < 0) s.value = ''; }
    bin = s.value === 'bin';
    $('[data-ncount]').textContent = String(live.length);
    const l = listNotes(all, { q: $('[data-nq]').value, notebook: s.value.startsWith('b:') ? s.value.slice(2) : '', bin, sort: $<HTMLSelectElement>('[data-nsort]').value as NoteSort });
    $<HTMLElement>('[data-nlist]').innerHTML = l.map((n) => `<button type="button" class="nt-item ${n.id === activeId ? 'active' : ''}" data-nid="${esc(n.id)}" ${/^#[0-9a-f]{6}$/i.test(n.color || '') ? `style="border-left-color:${n.color};"` : ''}><span><strong>${n.pinned ? '📌 ' : ''}${esc(n.title || 'Sans titre')}</strong></span><span class="t-muted" style="font-size:.74rem;">${esc((n.body || '').replace(/\s+/g, ' ').slice(0, 60)) || '&nbsp;'}</span></button>`).join('')
      + (bin && l.length ? '<button type="button" class="t-btn t-btn-sm t-btn-danger" data-act="emptybin">Vider la corbeille</button>' : '')
      || `<p class="t-muted">${bin ? 'La corbeille est vide.' : live.length ? 'Aucune note ne correspond.' : 'Aucune note.'}</p>`;
    const dl = host.querySelector('#ntBooks');
    if (dl) dl.innerHTML = books.map((b) => `<option value="${esc(b)}">`).join('');
  }

  function showNote(id: string, focus = false) {
    void saveNote();
    core?.destroy();
    core = null;
    dirty = false;
    activeId = id;
    const n = note(id);
    const el = $<HTMLElement>('[data-editor]');
    if (!n) { activeId = ''; el.innerHTML = '<p class="t-muted">Choisissez une note, ou créez-en une.</p>'; return renderNotes(); }
    baseBody = n.body || '';
    shownTitle = n.title || '';
    if (n.deletedAt) {
      el.innerHTML = `<h3 style="margin:0 0 8px;">${esc(n.title || 'Sans titre')}</h3><div class="t-row" style="margin-bottom:8px;"><button type="button" class="t-btn t-btn-sm t-btn-primary" data-act="restore">Restaurer</button><button type="button" class="t-btn t-btn-sm t-btn-danger" data-act="purge">Supprimer définitivement</button></div><div class="nt-ed">${noteHtml(n)}</div>`;
      return renderNotes();
    }
    el.innerHTML = `<div class="t-row" style="margin-bottom:8px;"><input class="t-input" data-ntitle value="${esc(n.title)}" placeholder="Titre" aria-label="Titre de la note" style="flex:1;width:auto;font-weight:700;" /><button type="button" class="t-btn t-btn-sm" data-act="pin" aria-pressed="${Boolean(n.pinned)}">${n.pinned ? 'Détacher' : 'Épingler'}</button><button type="button" class="t-btn t-btn-sm t-btn-danger" data-act="delnote">Supprimer</button></div>
      <div class="t-row" style="gap:4px;margin-bottom:6px;" role="toolbar" aria-label="Mise en forme" data-tools>
        <select class="t-select" data-block aria-label="Style du paragraphe" style="width:auto;padding:4px 6px;font-size:.75rem;"><option value="">Style</option>${options([['h1', 'Grand titre'], ['h2', 'Titre'], ['h3', 'Petit titre'], ['div', 'Texte']])}</select>
        ${toolBtn('bold', '<b>G</b>', 'Gras (Ctrl+B)')}${toolBtn('italic', '<i>I</i>', 'Italique (Ctrl+I)')}${toolBtn('insertUnorderedList', '• Liste', 'Liste à puces')}${toolBtn('insertOrderedList', '1. Liste', 'Liste numérotée')}${toolBtn('check', '☑ Cases', 'Liste à cocher (Ctrl+Entrée pour cocher)')}${toolBtn('link', 'Lien', 'Ajouter un lien (Ctrl+clic pour l’ouvrir)')}</div>
      <div class="t-row" data-link style="display:none;margin-bottom:6px;"></div>
      <div class="nt-ed" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Texte de la note" spellcheck="true">${noteHtml(n)}</div>
      <div class="t-row" style="margin-top:8px;"><datalist id="ntBooks"></datalist><input class="t-input" data-nbook list="ntBooks" value="${esc(n.notebook)}" placeholder="Carnet" aria-label="Carnet" style="flex:1;width:auto;min-width:110px;" />${sel('ncolor', 'Couleur', options(COLORS, n.color || ''))}${sel('nexport', 'Exporter', options([['', 'Exporter…'], ['html', 'Page web (.html)'], ['txt', 'Texte (.txt)'], ['md', 'Markdown (.md)'], ['print', 'Imprimer…']]))}</div>`;
    const ed = $<HTMLElement>('.nt-ed');
    core = editCore(ed);
    const openLink = linkRow($<HTMLElement>('[data-link]'), core, d.toast);
    ed.addEventListener('input', typed);
    $('[data-ntitle]').addEventListener('input', typed);
    ed.addEventListener('paste', (e) => {
      e.preventDefault();
      const dt = (e as ClipboardEvent).clipboardData;
      const h = dt?.getData('text/html');
      const t = dt?.getData('text/plain') || '';
      const clean = h ? cleanNoteHtml(h) : '';
      if (clean.trim()) core?.insert(clean); else if (t) core?.insert(t.includes('\n') ? textToHtml(t) : esc(t));
    });
    ed.addEventListener('drop', (e) => { e.preventDefault(); const t = (e as DragEvent).dataTransfer?.getData('text/plain'); if (t) core?.insert(textToHtml(t)); });
    const tick = (li: Element | null) => { if (!li?.parentElement?.classList.contains('t-check')) return false; if (li.getAttribute('data-done') === '1') li.removeAttribute('data-done'); else li.setAttribute('data-done', '1'); core?.changed(); return true; };
    ed.addEventListener('click', (e) => {
      const t = e.target as HTMLElement;
      const a = t.closest('a');
      if (a && (e.ctrlKey || e.metaKey)) { e.preventDefault(); d.openLink(a.getAttribute('href') || ''); }
      else if (t.tagName === 'LI' && !(e.offsetX > 22)) tick(t);
    });
    ed.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && tick(core?.at('li') || null)) e.preventDefault(); });
    const tools = $<HTMLElement>('[data-tools]');
    tools.addEventListener('mousedown', (e) => { if ((e.target as HTMLElement).closest('[data-cmd]')) e.preventDefault(); });
    tools.addEventListener('click', (e) => {
      const cmd = (e.target as HTMLElement).closest<HTMLElement>('[data-cmd]')?.dataset.cmd;
      if (!cmd || !core) return;
      if (cmd === 'link') return openLink();
      const ul = core.at('ul');
      if (cmd === 'check' || (cmd === 'insertUnorderedList' && ul?.classList.contains('t-check'))) {
        // From one kind of list to the other, else out of the list.
        const want = cmd === 'check';
        if (ul && ul.classList.contains('t-check') !== want) { ul.classList.toggle('t-check', want); return core.changed(); }
        core.exec('insertUnorderedList');
        const made = core.at('ul');
        if (made && want) { made.className = 't-check'; core.changed(); }
        return;
      }
      core.exec(cmd);
    });
    renderNotes();
    if (focus) $('[data-ntitle]').select();
  }

  function printNote(n: Note) {
    const f = document.createElement('iframe');
    f.setAttribute('sandbox', 'allow-same-origin allow-modals');
    f.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0;';
    f.onload = () => { f.contentWindow?.focus(); f.contentWindow?.print(); setTimeout(() => f.remove(), 60000); };
    f.srcdoc = noteDocument(n);
    document.body.appendChild(f);
  }
  async function exportNote(kind: string) {
    await saveNote();
    const n = note(activeId);
    if (!n) return;
    if (kind === 'print') return printNote(n);
    const name = (n.title || 'note').replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'note';
    const text = kind === 'html' ? noteDocument(n) : kind === 'md' ? noteMarkdown(n) : noteText(n).replace(/\n/g, '\r\n');
    await d.saveFile(new Blob([text], { type: `text/${kind === 'html' ? 'html' : kind === 'md' ? 'markdown' : 'plain'};charset=utf-8` }), `${name}.${kind}`);
  }

  // ---------------------------------------------- tasks
  let openTaskId = '';
  function renderTasks() {
    const all = tasks.items().filter((t) => t && t.id);
    const done = all.filter((t) => t.done).length;
    const pct = all.length ? Math.round((done / all.length) * 100) : 0;
    $('[data-tcount]').textContent = `${done}/${all.length}`;
    $('[data-pct]').textContent = `${pct} %`;
    $('[data-bar]').style.width = `${pct}%`;
    const l = listTasks(all, $<HTMLSelectElement>('[data-tfilter]').value as TaskFilter, $<HTMLSelectElement>('[data-tsort]').value as TaskSort);
    $<HTMLElement>('[data-tlist]').innerHTML = l.map((t) => {
      const subs = Array.isArray(t.subtasks) ? t.subtasks : [];
      const info = [t.due ? `<span class="${isLate(t) ? 'nt-late' : ''}">${esc(dayText(t))}</span>` : '', t.prio === 'high' ? '<span class="nt-late">Priorité haute</span>' : t.prio === 'low' ? 'Priorité basse' : '', subs.length ? `${subs.filter((s) => s.done).length}/${subs.length} étapes` : '', t.repeat ? esc(REPEAT.find(([k]) => k === t.repeat)?.[1]) : '', typeof t.reminder === 'number' && !t.done ? 'Rappel' : ''].filter(Boolean).join(' • ');
      return `<div class="nt-task ${t.done ? 'done' : ''}"><input type="checkbox" data-tkt="${esc(t.id)}" ${t.done ? 'checked' : ''} aria-label="Terminée : ${esc(t.title)}" /><button type="button" class="nt-open" data-tid="${esc(t.id)}" title="Modifier"><span class="nt-t">${esc(t.title)}</span>${info ? `<br><span class="t-muted" style="font-size:.75rem;">${info}</span>` : ''}</button><button type="button" class="t-btn t-btn-sm t-btn-danger" data-tkd="${esc(t.id)}" aria-label="Supprimer : ${esc(t.title)}">✕</button></div>`;
    }).join('') || `<p class="t-muted">${all.length ? 'Aucune tâche dans cette vue.' : 'Aucune tâche.'}</p>`;
  }
  function renderTaskForm() {
    const el = $<HTMLElement>('[data-tform]');
    const t = task(openTaskId);
    if (!t) { openTaskId = ''; el.innerHTML = ''; return; }
    const f = (label: string, inner: string) => `<label><span class="t-label">${label}</span>${inner}</label>`;
    el.innerHTML = `<div class="nt-form"><div class="t-between"><strong>Modifier la tâche</strong><button type="button" class="t-btn t-btn-sm" data-act="closetask">Fermer</button></div>
      <input class="t-input" data-tf="title" value="${esc(t.title)}" aria-label="Titre de la tâche" />
      <div class="t-row">${f('Échéance', `<input class="t-input" type="date" data-tf="due" value="${esc(t.due)}" />`)}${f('Heure', `<input class="t-input" type="time" data-tf="dueTime" value="${esc(t.dueTime)}" />`)}${f('Priorité', `<select class="t-select" data-tf="prio">${options(PRIO, RANK[t.prio] === undefined ? 'med' : t.prio)}</select>`)}</div>
      <div class="t-row">${f('Répéter', `<select class="t-select" data-tf="repeat">${options(REPEAT, t.repeat || '')}</select>`)}${f('Rappel', `<select class="t-select" data-tf="reminder">${options(REMIND.some(([v]) => v === String(t.reminder ?? '')) ? REMIND : [...REMIND, [String(t.reminder), `${t.reminder} minutes avant`]], String(t.reminder ?? ''))}</select>`)}</div>
      <div><span class="t-label">Étapes</span>${(t.subtasks || []).map((s) => `<div class="t-row" style="margin-bottom:4px;flex-wrap:nowrap;"><input type="checkbox" data-sub="${esc(s.id)}" ${s.done ? 'checked' : ''} aria-label="Étape terminée" /><input class="t-input" data-subt="${esc(s.id)}" value="${esc(s.title)}" aria-label="Étape" /><button type="button" class="t-btn t-btn-sm" data-subd="${esc(s.id)}" aria-label="Retirer l’étape">✕</button></div>`).join('')}<input class="t-input" data-subnew placeholder="Ajouter une étape, puis Entrée…" aria-label="Nouvelle étape" /></div>
      ${f('Notes', `<textarea class="t-textarea" rows="3" data-tf="notes">${esc(t.notes)}</textarea>`)}</div>`;
  }
  const patchTask = (id: string, fn: (t: Task) => Task) => tasks.commit((l) => (l.some((t) => t.id === id) ? l.map((t) => (t.id === id ? fn(t) : t)) : l));
  function setField(k: string, v: string) {
    if (k === 'title' && !v.trim()) { d.toast('Le titre ne peut pas être vide.'); return renderTaskForm(); }
    const today = isoDay(new Date());
    void patchTask(openTaskId, (t) => {
      const x: Task = { ...t };
      if (k === 'title' || k === 'due' || k === 'prio') x[k] = v.trim();
      else if (k === 'reminder') { if (v === '') delete x.reminder; else x.reminder = Number(v); }
      else if (v) x[k] = v; else delete x[k];
      if (k === 'due' || k === 'repeat') delete x.repeatDay;
      // A time, a repetition or a reminder needs a day.
      if (['dueTime', 'repeat', 'reminder'].includes(k) && v && !x.due) x.due = today;
      return x;
    });
    if (k !== 'title' && k !== 'notes') renderTaskForm();
  }
  function addTask() {
    const title = $('[data-tnew]').value.trim();
    if (!title) return;
    const t: Task = { id: newId('tk'), title, prio: 'med', due: $('[data-tdate]').value, done: false, createdAt: stamp() };
    $('[data-tnew]').value = '';
    void tasks.commit((l) => (l.some((x) => x.id === t.id) ? l : [t, ...l]));
    $('[data-tnew]').focus();
  }
  function addSub() {
    const title = $('[data-subnew]').value.trim();
    if (!title) return;
    const s: SubTask = { id: newId('st'), title, done: false };
    void patchTask(openTaskId, (t) => ({ ...t, subtasks: [...(t.subtasks || []).filter((x) => x.id !== s.id), s] }));
    renderTaskForm();
    $('[data-subnew]').focus();
  }
  const patchSub = (id: string, fn: (s: SubTask) => SubTask[]) => void patchTask(openTaskId, (t) => ({ ...t, subtasks: (t.subtasks || []).flatMap((s) => (s.id === id ? fn(s) : [s])) }));

  // ---------------------------------------------- actions
  async function act(name: string) {
    const id = activeId;
    if (name === 'newnote') {
      const s = $<HTMLSelectElement>('[data-book]');
      const notebook = s.value.startsWith('b:') ? s.value.slice(2) : '';
      if (s.value === 'bin') s.value = '';
      $('[data-nq]').value = '';
      const n: Note = { id: newId('n'), title: 'Nouvelle note', body: '', updatedAt: stamp(), createdAt: stamp(), ...(notebook ? { notebook } : {}) };
      void notes.commit((l) => (l.some((x) => x.id === n.id) ? l : [n, ...l]));
      showNote(n.id, true);
    } else if (name === 'pin') { await saveNote(); const on = !note(id)?.pinned; void patchNote(id, { pinned: on || undefined }); showNote(id); }
    else if (name === 'delnote') {
      await saveNote();
      const n = note(id);
      if (!n) return;
      void patchNote(id, { deletedAt: stamp() });
      setUndo('n', `« ${n.title || 'Sans titre'} » est dans la corbeille.`, () => { void patchNote(id, { deletedAt: undefined }); showNote(id); });
      showNote(listNotes(notes.items(), {})[0]?.id || '');
    } else if (name === 'restore') { void patchNote(id, { deletedAt: undefined }); $<HTMLSelectElement>('[data-book]').value = ''; showNote(id); d.toast('Note restaurée.'); }
    else if (name === 'purge') { if (await window.confirm('Supprimer définitivement cette note ?')) { await notes.commit((l) => l.filter((n) => n.id !== id || !n.deletedAt)); showNote(''); } }
    else if (name === 'emptybin') {
      const ids = notes.items().filter((n) => n.deletedAt).map((n) => n.id);
      if (await window.confirm(`Supprimer définitivement ${ids.length} note(s) de la corbeille ?`)) { setUndo('n', ''); await notes.commit((l) => l.filter((n) => !n.deletedAt || !ids.includes(n.id))); showNote(''); }
    } else if (name === 'undon' || name === 'undot') { const k = name.slice(-1) as 'n' | 't'; const u = undos[k]; setUndo(k, ''); u?.run(); }
    else if (name === 'addtask') addTask();
    else if (name === 'closetask') { openTaskId = ''; renderTaskForm(); }
  }
  const onClick = (e: Event) => {
    const t = e.target as HTMLElement;
    const data = (k: string) => t.closest<HTMLElement>(`[data-${k}]`)?.dataset[k];
    const a = data('act');
    if (a) return void act(a);
    const nid = data('nid');
    if (nid) return showNote(nid);
    const tid = data('tid');
    if (tid) { openTaskId = openTaskId === tid ? '' : tid; return renderTaskForm(); }
    const sub = data('subd');
    if (sub) { patchSub(sub, () => []); return renderTaskForm(); }
    const del = data('tkd');
    if (del) {
      const gone = task(del);
      if (!gone) return;
      if (openTaskId === del) { openTaskId = ''; renderTaskForm(); }
      void tasks.commit((l) => l.filter((x) => x.id !== del));
      setUndo('t', `« ${gone.title} » supprimée.`, () => void tasks.commit((l) => (l.some((x) => x.id === gone.id) ? l : [gone, ...l])));
    }
  };
  const onChange = (e: Event) => {
    const t = e.target as HTMLInputElement;
    const ds = t.dataset;
    if (ds.tkt) { const now = new Date(); void tasks.commit((l) => setTaskDone(l, ds.tkt!, t.checked, now)); if (openTaskId === ds.tkt) renderTaskForm(); }
    else if (ds.tf) setField(ds.tf, t.value);
    else if (ds.sub) patchSub(ds.sub, (s) => [{ ...s, done: t.checked }]);
    else if (ds.subt) { const v = t.value.trim(); if (v) patchSub(ds.subt, (s) => [{ ...s, title: v }]); }
    else if (t.matches('[data-tfilter],[data-tsort]')) renderTasks();
    else if (t.matches('[data-nsort]')) renderNotes();
    else if (t.matches('[data-book]')) {
      renderNotes();
      const cur = note(activeId);
      if (bin !== Boolean(cur?.deletedAt)) showNote(bin ? '' : listNotes(notes.items(), {})[0]?.id || '');
    } else if (t.matches('[data-nbook]')) void patchNote(activeId, { notebook: t.value.trim() || undefined });
    else if (t.matches('[data-ncolor]')) void patchNote(activeId, { color: t.value || undefined });
    else if (t.matches('[data-nexport]')) { const v = t.value; t.value = ''; if (v) void exportNote(v); }
    else if (t.matches('[data-block]')) { const v = t.value; t.value = ''; if (v) core?.exec('formatBlock', v); }
  };
  const onInput = (e: Event) => { if ((e.target as HTMLElement).matches('[data-nq]')) renderNotes(); };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    const t = e.target as HTMLElement;
    if (t.matches('[data-tnew],[data-tdate]')) { e.preventDefault(); addTask(); }
    if (t.matches('[data-subnew]')) { e.preventDefault(); addSub(); }
  };
  host.addEventListener('click', onClick);
  host.addEventListener('change', onChange);
  host.addEventListener('input', onInput);
  host.addEventListener('keydown', onKey);

  notes.subscribe(() => {
    renderNotes();
    // Text changed elsewhere, and nothing being typed here.
    const n = note(activeId);
    if (activeId && !dirty && (!n || (n.body || '') !== baseBody || (core && (n.title || '') !== shownTitle))) showNote(n ? activeId : '');
    d.onNotesChange?.(notes.items().filter((x) => x && !x.deletedAt));
  });
  tasks.subscribe(() => {
    renderTasks();
    if (openTaskId && !task(openTaskId)) renderTaskForm();
    d.onTasksChange?.(tasks.items());
  });
  await Promise.all([notes.init().catch(fail), tasks.init().catch(fail)]);
  if (!activeId) showNote(listNotes(notes.items(), {})[0]?.id || '');

  const settled = async (s: ListStore<any>) => { if (s.hasPending()) await s.reload(); };
  return {
    openNote: (id) => { const s = $<HTMLSelectElement>('[data-book]'); s.value = note(id)?.deletedAt ? 'bin' : ''; showNote(id); },
    openTask: (id) => { openTaskId = id; renderTaskForm(); },
    async flush() { await saveNote(); await settled(notes); await settled(tasks); },
    isUnsaved: () => dirty || notes.hasPending() || tasks.hasPending(),
    reload: async () => { await Promise.all([notes.reload(), tasks.reload()]); },
    destroy() {
      void saveNote();
      core?.destroy();
      notes.destroy();
      tasks.destroy();
      host.removeEventListener('click', onClick);
      host.removeEventListener('change', onChange);
      host.removeEventListener('input', onInput);
      host.removeEventListener('keydown', onKey);
      host.innerHTML = '';
    }
  };
}
