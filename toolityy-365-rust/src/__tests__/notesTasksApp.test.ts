// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanNoteHtml, dueReminders, listNotes, listTasks, mountNotesTasks, nextDue, noteContent, noteDocument, noteHtml, noteMarkdown, setTaskDone, startTaskReminders, writeNote, type Note, type Task } from '../apps/notesTasksApp';

const N = (id: string, body = '', x: object = {}) => ({ id, title: id, body, updatedAt: '2026-01-01', ...x }) as Note;
const T = (id: string, x: object = {}) => ({ id, title: id, prio: 'med', due: '', done: false, ...x }) as Task;
const wait = (ms = 5) => new Promise((r) => setTimeout(r, ms));
function disk<T>(list: T[]) {
  const s = { list, saves: 0 };
  return { s, io: { load: async () => structuredClone(s.list), save: async (l: T[]) => { s.saves++; s.list = structuredClone(l); } } };
}

describe('notes', () => {
  it('cleans what is dangerous and keeps lists to tick', () => {
    const h = cleanNoteHtml('<h1 onclick="x()">T</h1><script>1</script><img src="https://t/x.gif"><a href="javascript:x">a</a><ul class="t-check z"><li data-done="1">ok</li></ul>');
    expect(h).toBe('<h1>T</h1>a<ul class="t-check"><li data-done="1">ok</li></ul>');
  });
  it('fills the plain text, and follows a text changed by an older version', () => {
    const c = noteContent('<h2>Courses</h2><ul class="t-check"><li data-done="1">Lait</li><li>Pain</li></ul><div><b>Fin</b></div>');
    expect(c.body).toBe('Courses\n☑ Lait\n☐ Pain\nFin');
    const n = N('a', c.body, c);
    expect(noteHtml(n)).toContain('<b>Fin</b>');
    expect(noteHtml({ ...n, body: 'autre' })).toBe('<div>autre</div>');
    expect(noteMarkdown(n)).toBe('# a\n\n## Courses\n\n- [x] Lait\n- [ ] Pain\n\n**Fin**\n');
    expect(noteDocument(N('a', '<x>'))).toContain('&lt;x&gt;');
    expect(noteContent(noteHtml(N('a', 'x\n\n  y'))).body).toBe('x\n\n  y');
  });
  it('sorts, searches, and leaves the bin apart', () => {
    const l = [N('a', 'Été'), N('b', '', { pinned: true }), N('c', 'été', { deletedAt: 'x' })];
    expect(listNotes(l, {}).map((n) => n.id)).toEqual(['b', 'a']);
    expect(listNotes(l, { q: 'ete' }).map((n) => n.id)).toEqual(['a']);
    expect(listNotes(l, { bin: true }).map((n) => n.id)).toEqual(['c']);
  });
  it('keeps both versions when two windows wrote', () => {
    const l = writeNote([N('a', 'ailleurs')], N('a', 'avant'), { body: 'ici' }, 'avant', 'k');
    expect(l.map((n) => [n.id, n.body])).toEqual([['a', 'ici'], ['k', 'ailleurs']]);
    expect(writeNote([N('a', 'avant')], N('a', 'avant'), { body: 'ici' }, 'avant', 'k')).toHaveLength(1);
  });
});

describe('tasks', () => {
  const now = new Date(2026, 0, 31, 10, 0);
  it('repeats', () => {
    expect(nextDue('2026-01-31', 'monthly', '2026-01-31')).toBe('2026-02-28');
    expect(nextDue('2026-02-28', 'monthly', '2026-02-28', 31)).toBe('2026-03-31');
    expect(nextDue('2026-01-30', 'weekdays', '2026-01-30')).toBe('2026-02-02');
    expect(nextDue('2025-01-01', 'daily', '2026-01-31')).toBe('2026-01-31');
    const one = setTaskDone([T('a', { due: '2026-01-31', repeat: 'weekly', subtasks: [{ id: 's', title: 's', done: true }] })], 'a', true, now);
    expect(one.map((t) => [t.id, t.due, t.done])).toEqual([['a_r2026-02-07', '2026-02-07', false], ['a', '2026-01-31', true]]);
    expect(one[0].subtasks![0].done).toBe(false);
    expect(setTaskDone(one, 'a', true, now)).toBe(one);
    expect(setTaskDone(setTaskDone(one, 'a', false, now), 'a', true, now)).toHaveLength(2);
  });
  it('filters and sorts', () => {
    const l = [T('a', { due: '2026-02-20' }), T('b', { due: '2026-01-31', dueTime: '09:00' }), T('c', { prio: 'high' }), T('d', { done: true, due: '2026-01-01' })];
    const ids = (f: any, s: any) => listTasks(l, f, s, now).map((t) => t.id).join('');
    expect([ids('all', 'due'), ids('late', 'due'), ids('today', 'due'), ids('open', 'prio'), ids('done', 'due')]).toEqual(['bacd', 'b', 'b', 'cba', 'd']);
  });
  it('reminds once, even with two windows', async () => {
    expect(dueReminders([T('a', { due: '2026-01-31' }), T('b', { due: '2026-01-31', dueTime: '10:30', reminder: 30 }), T('c', { due: '2026-01-31', dueTime: '10:30', reminder: 10 })], now).map((t) => t.id)).toEqual(['b']);
    const m = disk<Task>([T('a', { due: '2020-01-01', reminder: 0 })]);
    const seen = vi.fn();
    const stop = startTaskReminders(m.io, seen, 10);
    await wait(40);
    const stop2 = startTaskReminders(m.io, seen, 10);
    await wait(40);
    stop(); stop2();
    expect(seen).toHaveBeenCalledTimes(1);
  });
});

describe('page', () => {
  let host: HTMLElement;
  let n: ReturnType<typeof disk<Note>>;
  let t: ReturnType<typeof disk<Task>>;
  const $ = (s: string) => host.querySelector<HTMLInputElement>(s)!;
  const open = async (notes: Note[], tasks: Task[] = []) => {
    n = disk<Note>(notes); t = disk<Task>(tasks);
    host = document.body.appendChild(document.createElement('div'));
    return mountNotesTasks(host, { notes: n.io, tasks: t.io, toast: () => {}, saveFile: async () => {}, openLink: () => {} });
  };
  const change = async (s: string, v: string) => { const e = $(s); e.value = v; e.dispatchEvent(new Event('change', { bubbles: true })); await wait(); };
  const enter = async (s: string, v: string) => { $(s).value = v; $(s).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await wait(); };
  const click = async (s: string) => { $(s).click(); await wait(); };
  beforeEach(() => { document.body.innerHTML = ''; });

  it('opens old notes without writing, then keeps text, title and unknown fields', async () => {
    const c = await open([N('a', 'un\ndeux', { extra: 1 })], [T('t')]);
    expect(n.s.saves + t.s.saves).toBe(0);
    n.s.list.push(N('b', 'autre fenêtre'));
    $('.nt-ed').innerHTML = '<div>un <b>gras</b></div>';
    $('.nt-ed').dispatchEvent(new Event('input', { bubbles: true }));
    expect(c.isUnsaved()).toBe(true);
    await c.flush();
    expect(c.isUnsaved()).toBe(false);
    expect(n.s.list.find((x) => x.id === 'a')).toMatchObject({ title: 'a', body: 'un gras', html: '<div>un <b>gras</b></div>', extra: 1 });
    expect(n.s.list.some((x) => x.id === 'b')).toBe(true);
  });
  it('deletes to the bin and restores', async () => {
    await open([N('a', 'x'), N('b', 'y')]);
    await click('[data-nid="a"]');
    await click('[data-act="delnote"]');
    expect(n.s.list.find((x) => x.id === 'a')!.deletedAt).toBeTruthy();
    await change('[data-book]', 'bin');
    await click('[data-nid="a"]');
    await click('[data-act="restore"]');
    expect(n.s.list.find((x) => x.id === 'a')!.deletedAt).toBeUndefined();
    expect(host.querySelectorAll('[data-nid]')).toHaveLength(2);
  });
  it('adds with Enter, edits, ticks and deletes tasks with undo', async () => {
    await open([], [T('old', { extra: 1 })]);
    await enter('[data-tnew]', 'Pain');
    expect(t.s.list[0]).toMatchObject({ title: 'Pain', prio: 'med', due: '', done: false });
    await click('[data-tid="old"]');
    await change('[data-tf="due"]', '2026-05-01');
    await change('[data-tf="reminder"]', '60');
    await enter('[data-subnew]', 'étape');
    expect(t.s.list[1]).toMatchObject({ id: 'old', due: '2026-05-01', reminder: 60, extra: 1, subtasks: [{ title: 'étape', done: false }] });
    await click('[data-tkt="old"]');
    expect(t.s.list[1].done).toBe(true);
    await click('[data-tkd="old"]');
    expect(t.s.list).toHaveLength(1);
    await click('[data-act="undot"]');
    expect(t.s.list).toHaveLength(2);
  });
});
