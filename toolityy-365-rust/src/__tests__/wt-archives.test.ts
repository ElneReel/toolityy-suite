// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ calls: [] as [string, any][], reply: {} as Record<string, (a: any) => any>, listeners: new Map<string, (e: any) => void>(), win: { closed: 0, onClose: null as any } }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: async (c: string, a: any) => { h.calls.push([c, a]); return h.reply[c]?.(a); } }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async (n: string, f: any) => { h.listeners.set(n, f); return () => h.listeners.delete(n); } }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ destroy: async () => { h.win.closed++; }, onCloseRequested: async (f: any) => { h.win.onClose = f; } }) }));
vi.mock('@tauri-apps/api/webview', () => ({ getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }) }));

import { baseName, dirName, fmtSize, isArchive, job, joinPath, stem } from '../apps/archiveUi';
import { folderOf, mountExplorer, sortItems } from '../apps/explorer';
import { options, panel } from '../wintools/tools/archives';

const { calls, reply } = h;
const tick = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const report = (x = {}) => ({ dest: 'C:\\d', done: 1, skipped: 0, errors: [], moreErrors: 0, ...x });
const file = (name: string, x = {}) => ({ name, path: `C:\\d\\${name}`, dir: false, size: 3, mtime: 1e12, hidden: false, link: false, ...x });
const entry = (path: string, x = {}) => ({ path, dir: false, size: 5, mtime: 1e12, ...x });
const last = (c: string) => calls.filter((x) => x[0] === c).pop()?.[1];
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent!.trim().startsWith(text))!;
const toasts: string[] = [], opened: string[] = [];
let root: HTMLElement;

beforeEach(() => {
  calls.length = toasts.length = opened.length = 0;
  h.listeners.clear();
  h.win.closed = 0;
  document.body.innerHTML = '<div id="r"></div>';
  root = document.getElementById('r')!;
  for (const k of Object.keys(reply)) delete reply[k];
  Object.assign(reply, {
    exp_places: () => [{ name: 'Documents', path: 'C:\\d' }, { name: 'Disque (C:)', path: 'C:\\', drive: true, total: 10, free: 5 }],
    exp_list: () => ({ entries: [file('b10.txt'), file('b2.txt'), file('sous', { dir: true, size: 0 }), file('a.zip'), file('secret', { hidden: true })] }),
    arc_list: () => ({ listing: { format: 'zip', entries: [entry('dossier/x.txt'), entry('dossier/interne.zip'), entry('setup.exe'), entry('__/mal', { refused: true })], warning: null, archiveSize: 9 }, password: null }),
    exp_resolve: (a: any) => ({ kind: 'dir', path: a.path, inner: '' })
  });
});
const mount = async () => { const c = await mountExplorer(root, { showToast: (m) => toasts.push(m), openFile: async (p) => { opened.push(p); } }); await tick(); return c; };
const names = () => [...root.querySelectorAll('[role=option] > span:first-child')].map((x) => x.textContent!.replace(/^\S+ /, '').trim());
const row = (name: string) => [...root.querySelectorAll<HTMLElement>('[role=option]')].find((x) => x.textContent!.includes(name))!;
const press = (key: string, x = {}) => root.querySelector('.exp-list')!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...x }));

it('cuts paths like Windows and like the others', () => {
  expect([dirName('C:\\a\\b.zip'), dirName('C:\\a'), dirName('C:\\'), dirName('/a'), dirName('/a/b/')]).toEqual(['C:\\a', 'C:\\', 'C:\\', '/', '/a']);
  expect([joinPath('C:\\', 'a'), joinPath('C:\\a', 'b'), joinPath('/a', 'b')]).toEqual(['C:\\a', 'C:\\a\\b', '/a/b']);
  expect([stem('a.tar.gz'), stem('a.part1.rar'), stem('a.b.zip'), stem('.x'), baseName('C:\\a\\')]).toEqual(['a', 'a', 'a.b', '.x', 'a']);
  expect([isArchive('A.ZIP'), isArchive('x.tar.gz'), isArchive('x.docx')]).toEqual([true, true, false]);
  expect(fmtSize(1536)).toBe('1,5 Ko');
});

it('makes folders from an archive that does not list them', () => {
  const e = [entry('a/b/c.txt'), entry('a/d.txt'), entry('ab.txt'), { ...entry('a'), dir: true, size: 0 }];
  expect(folderOf(e, '').map((i) => [i.name, i.dir, i.size])).toEqual([['a', true, 10], ['ab.txt', false, 5]]);
  expect(folderOf(e, 'a').map((i) => i.path)).toEqual(['a/b', 'a/d.txt']);
  expect(sortItems(folderOf(e, ''), 'size', true)[0].name).toBe('a');
});

it('lists a folder, sorts it and hides hidden files', async () => {
  await mount();
  expect(names()).toEqual(['sous', 'a.zip', 'b2.txt', 'b10.txt']);
  (root.querySelector('[data-sort=name]') as HTMLElement).click();
  expect(names()).toEqual(['sous', 'b10.txt', 'b2.txt', 'a.zip']);
  const box = root.querySelector<HTMLInputElement>('[data-hidden]')!;
  box.checked = true; box.dispatchEvent(new Event('change'));
  expect(names()).toContain('secret');
});

it('selects with the keyboard and the mouse', async () => {
  await mount();
  press('ArrowDown'); press('ArrowDown', { shiftKey: true });
  expect(root.querySelectorAll('[aria-selected=true]').length).toBe(2);
  row('b10').dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
  expect(root.querySelectorAll('[aria-selected=true]').length).toBe(3);
  press('a', { ctrlKey: true });
  expect(root.querySelector('[data-status]')!.textContent).toContain('4 sélectionnés');
  press('Escape');
  expect(root.querySelectorAll('[aria-selected=true]').length).toBe(0);
});

it('opens an archive like a folder, then one inside it, and comes back', async () => {
  reply.arc_open_entry = (a) => `C:\\tmp\\${a.entry.split('/').pop()}`;
  await mount();
  row('a.zip').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); await tick();
  expect(names()).toEqual(['__', 'dossier', 'setup.exe']);
  row('dossier').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); await tick();
  const address = root.querySelector<HTMLInputElement>('[data-address]')!;
  expect(address.value).toBe('C:\\d\\a.zip\\dossier');
  row('interne').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); await tick();
  expect(last('arc_open_entry')).toMatchObject({ archive: 'C:\\d\\a.zip', entry: 'dossier/interne.zip', nested: true });
  expect(last('arc_list').path).toBe('C:\\tmp\\interne.zip');
  expect(address.value).toBe('C:\\d\\a.zip\\dossier\\interne.zip');
  press('Backspace'); await tick();
  expect(address.value).toBe('C:\\d\\a.zip\\dossier');
  press('Backspace'); await tick(); press('Backspace'); await tick();
  expect(address.value).toBe('C:\\d');
  press('ArrowLeft', { altKey: true }); await tick();
  expect(address.value).toBe('C:\\d\\a.zip');
});

it('asks before starting a program that comes out of an archive', async () => {
  reply.arc_open_entry = () => 'C:\\tmp\\setup.exe';
  reply.exp_open = (a) => { if (!a.confirmed) throw 'CONFIRM'; };
  const c = await mount();
  reply.exp_resolve = () => ({ kind: 'file', path: 'C:\\d\\a.zip', inner: '' });
  c.open('C:\\d\\a.zip'); await tick();
  window.confirm = vi.fn(async () => false) as any;
  row('setup').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); await tick();
  expect(calls.filter((x) => x[0] === 'exp_open').map((x) => x[1].confirmed)).toEqual([false]);
  window.confirm = vi.fn(async () => true) as any;
  row('setup').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); await tick();
  expect(last('exp_open').confirmed).toBe(true);
});

it('extracts a selection from the folder shown', async () => {
  reply.arc_extract = () => report({ dest: 'C:\\d\\a' });
  await mount();
  row('a.zip').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); await tick();
  row('dossier').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); await tick();
  row('x.txt').click();
  button('Extraire…').click(); await tick();
  expect(document.querySelector<HTMLInputElement>('[name=dest]')!.value).toBe('C:\\d\\a');
  document.querySelector('.arc-box form')!.dispatchEvent(new Event('submit', { cancelable: true })); await tick();
  expect(last('arc_extract').req).toMatchObject({ archive: 'C:\\d\\a.zip', dest: 'C:\\d\\a', select: ['dossier/x.txt'], base: 'dossier' });
  expect(toasts.join()).toContain('1 fichier extrait');
});

it('refuses two different passwords, then compresses', async () => {
  reply.arc_create = () => report({ dest: 'C:\\d\\sous.7z' });
  await mount();
  row('sous').click();
  button('Compresser').click(); await tick();
  const f = (n: string) => document.querySelector<HTMLInputElement>(`[name=${n}]`)!;
  const submit = async () => { document.querySelector('.arc-box form')!.dispatchEvent(new Event('submit', { cancelable: true })); await tick(); };
  expect(f('name').value).toBe('sous');
  f('format').value = '7z'; f('format').dispatchEvent(new Event('change'));
  f('password').value = 'a'; await submit();
  expect(document.querySelector('[data-error]')!.textContent).toContain('différents');
  f('again').value = 'a'; f('hideNames').checked = true; await submit();
  expect(last('arc_create').req).toEqual({ files: ['C:\\d\\sous'], out: 'C:\\d\\sous.7z', format: '7z', password: 'a', level: 5, hideNames: true });
});

it('uses the recycle bin and asks again before erasing for good', async () => {
  reply.exp_delete = (a) => (a.permanent ? { deleted: 1, noBin: [], errors: [] } : { deleted: 0, noBin: a.paths, errors: [] });
  await mount();
  row('b2').click();
  window.confirm = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false) as any;
  press('Delete'); await tick();
  expect(calls.filter((x) => x[0] === 'exp_delete').map((x) => x[1].permanent)).toEqual([false]);
  row('b2').click();
  window.confirm = vi.fn().mockResolvedValue(true) as any;
  press('Delete'); await tick();
  expect(last('exp_delete')).toEqual({ paths: ['C:\\d\\b2.txt'], permanent: true });
});

it('copies, cuts and pastes', async () => {
  reply.exp_transfer = () => report();
  await mount();
  row('b2').click(); press('x', { ctrlKey: true }); press('v', { ctrlKey: true }); await tick();
  expect(last('exp_transfer')).toMatchObject({ files: ['C:\\d\\b2.txt'], dest: 'C:\\d', cut: true });
});

it('pastes what another program copied, and takes it back', async () => {
  reply.exp_transfer = () => report();
  reply.exp_clip_read = () => ({ files: ['D:\\x.txt'], cut: false, seq: 4 });
  reply.exp_undo_label = () => 'copie';
  reply.exp_undo = () => report({ done: 1 });
  await mount();
  row('b2').click(); press('c', { ctrlKey: true });
  expect(last('exp_clip_write')).toEqual({ files: ['C:\\d\\b2.txt'], cut: false });
  press('v', { ctrlKey: true }); await tick();
  expect(last('exp_transfer')).toMatchObject({ files: ['D:\\x.txt'], cut: false });
  button('Annuler : copie').click(); await tick();
  expect(toasts.join()).toContain('Action annulée');
});

it('changes a ZIP but not an archive inside it', async () => {
  reply.arc_open_entry = () => 'C:\\tmp\\interne.zip';
  reply.arc_edit = () => report({ done: 2 });
  reply.exp_clip_read = () => ({ files: ['D:\\x.txt'], cut: true, seq: 1 });
  window.confirm = vi.fn(async () => true) as any;
  await mount();
  row('a.zip').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); await tick();
  row('dossier').click(); press('Delete'); await tick();
  expect(last('arc_edit').req).toMatchObject({ archive: 'C:\\d\\a.zip', add: [], delete: ['dossier'] });
  row('dossier').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); await tick();
  press('v', { ctrlKey: true }); await tick();
  expect(last('arc_edit').req).toMatchObject({ add: ['D:\\x.txt'], into: 'dossier', delete: [] });
  row('interne').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); await tick();
  expect(button('Ajouter des fichiers')).toBeUndefined();
});

it('searches by type and size without a word, and keeps favourites', async () => {
  reply.exp_search = () => ({ entries: [file('gros.mp4')], more: false });
  await mount();
  const f = (k: string, v: string) => { const s = root.querySelector<HTMLSelectElement>(`[data-f=${k}]`)!; s.value = v; s.dispatchEvent(new Event('change')); };
  f('kind', 'video'); f('size', '1048576-'); await tick();
  expect(last('exp_search').filter).toMatchObject({ min: 1048576, exts: expect.arrayContaining(['mp4']) });
  expect(names()[0]).toContain('gros.mp4');
  press('F5'); await tick();
  row('sous').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  button('Ajouter aux favoris').click(); await tick();
  expect(last('store_set')).toEqual({ key: 'exp_favorites', value: ['C:\\d\\sous'] });
});

it('says that a cloud folder cannot be read instead of calling it empty', async () => {
  reply.cloud_list_drives = () => [{ id: 'x', name: 'Drive', path: 'G:\\', connected: true, icon: '', webUrl: '' }];
  reply.cloud_list_dir = () => { throw 'introuvable'; };
  const { mountCloudDrive } = await import('../apps/cloudDrive');
  const go = vi.fn();
  mountCloudDrive(root, { showToast: () => {}, openPath: async () => {}, openInExplorer: go }); await tick();
  expect(root.textContent).toContain('n’a pas pu être lu');
  expect(root.textContent).not.toContain('Ce dossier est vide');
  root.querySelector<HTMLElement>('#clExplorerBtn')!.click();
  expect(go).toHaveBeenCalledWith('G:\\');
});

it('escapes names that look like a page', async () => {
  reply.exp_list = () => ({ entries: [file('<img src=x onerror=1>.txt')] });
  await mount();
  expect(root.querySelector('.exp-list img')).toBeNull();
  row('onerror').click(); press('F2'); await tick();
  expect(document.querySelector<HTMLInputElement>('.arc-box [name=name]')!.value).toBe('<img src=x onerror=1>.txt');
});

it('answers the questions of a job', async () => {
  let end = (_: any) => {};
  reply.x = () => new Promise((r) => { end = r; });
  const p = job<string>('T', 'x', {});
  await tick();
  const { id } = last('x');
  const ask = (q: any) => h.listeners.get('arc-job')!({ payload: { id, type: 'ask', ask: q } });
  ask({ kind: 'password', archive: 'C:\\a.zip', wrong: false });
  document.querySelector<HTMLInputElement>('[name=password]')!.value = 'mot';
  button('Valider').click();
  await tick();
  expect(last('arc_answer')).toEqual({ id, answer: 'mot' });
  ask({ kind: 'conflict', path: 'C:\\d\\a.txt', name: 'a.txt', dir: false, canReplace: true, oldSize: 1, oldTime: 1e12, newSize: 2, newTime: null });
  document.querySelector<HTMLInputElement>('[name=all]')!.checked = true;
  button('Remplacer').click();
  expect(last('arc_answer').answer).toEqual({ choice: 'replace', all: true });
  ask({ kind: 'conflict', path: 'C:\\d\\a', name: 'a', dir: true, canReplace: false, oldSize: 1, oldTime: 1, newSize: null, newTime: null });
  expect(button('Fusionner')).toBeUndefined();
  button('Annuler tout').click();
  expect(last('arc_answer').answer).toBeNull();
  ask({ kind: 'size', size: 5e12, files: 3, archive: 1000 });
  button('Arrêter').click(); await tick();
  expect(last('arc_answer').answer).toBe(false);
  end('ok');
  expect(await p).toBe('ok');
  expect(document.querySelector('.arc-box')).toBeNull();
});

const ctx = (opts = {}) => ({ id: 'archives', opts, setOpts: vi.fn(async () => {}), call: vi.fn(async () => ({ installed: true, extensions: ['.zip'] })), run: vi.fn(), toast: (m: string) => toasts.push(m) }) as any;
const select = (...all: any[]) => { reply.wt_take_selection = () => all.shift() ?? null; };

it('keeps the option of the tool', async () => {
  const c = ctx();
  await options(root, c);
  const box = root.querySelector<HTMLInputElement>('[data-own]')!;
  expect(box.checked).toBe(false);
  box.checked = true; box.dispatchEvent(new Event('change'));
  expect(c.setOpts).toHaveBeenCalledWith({ ownFolder: true });
});

it('extracts here, one archive after the other, then closes', async () => {
  reply.arc_extract = () => report();
  select({ tool: 'archives', verb: 'here', files: ['C:\\d\\a.zip', 'C:\\e\\b.zip'] });
  await panel(root, ctx({ ownFolder: true }));
  expect(calls.filter((c) => c[0] === 'arc_extract').map((c) => [c[1].req.archive, c[1].req.dest, c[1].req.ownFolder])).toEqual([['C:\\d\\a.zip', 'C:\\d', true], ['C:\\e\\b.zip', 'C:\\e', true]]);
  expect(h.win.closed).toBe(1);
});

it('compresses the whole selection in one archive', async () => {
  reply.arc_create = () => report({ dest: 'C:\\photos\\photos.zip' });
  select({ tool: 'archives', verb: 'zip', files: ['C:\\photos\\a.jpg', 'C:\\photos\\b'] });
  await panel(root, ctx());
  expect(calls.filter((c) => c[0] === 'arc_create').length).toBe(1);
  expect(last('arc_create').req).toMatchObject({ files: ['C:\\photos\\a.jpg', 'C:\\photos\\b'], out: 'C:\\photos\\photos.zip' });
});

it('stays open to show the errors, and closes when the user stops', async () => {
  reply.arc_extract = () => report({ errors: ['a.txt : contenu abîmé'] });
  select({ tool: 'archives', verb: 'here', files: ['C:\\d\\a.zip'] });
  const p = panel(root, ctx());
  await tick();
  expect(document.querySelector('.arc-box')!.textContent).toContain('contenu abîmé');
  expect(h.win.closed).toBe(0);
  button('Fermer').click(); await p;
  expect(h.win.closed).toBe(1);
  reply.arc_extract = () => { throw 'ANNULE'; };
  select({ tool: 'archives', verb: 'here', files: ['C:\\d\\a.zip'] });
  await panel(root, ctx());
  expect([h.win.closed, document.querySelector('.arc-box')]).toEqual([2, null]);
});

it('opens the explorer page at the archive and stays there', async () => {
  reply.exp_resolve = (a) => ({ kind: 'file', path: a.path, inner: '' });
  select({ tool: 'archives', verb: 'open', files: ['C:\\d\\a.zip'] });
  await panel(root, ctx()); await tick();
  expect(root.querySelector<HTMLInputElement>('[data-address]')!.value).toBe('C:\\d\\a.zip');
  expect(h.win.closed).toBe(0);
});
