// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';

const clip = [{ id: '1', text: 'Été à Québec', pinned: true }, { id: '2', text: 'autre' }];
vi.mock('@tauri-apps/api/core', () => ({ invoke: async (c: string) => (c === 'store_get' ? clip : c === 'wt_state' ? { tools: [{ id: 'colorpicker', enabled: true }, { id: 'launcher', enabled: true }, { id: 'ruler', enabled: false }] } : null) }));
let shown: () => void;
vi.mock('@tauri-apps/api/event', () => ({ listen: async (_: string, f: () => void) => { shown = f; return () => {}; } }));
import { actionsOf, copied, Hit, merge, options, panel } from '../wintools/tools/launcher';

const hit = (kind: string, title: string, more: Partial<Hit> = {}): Hit => ({ id: `${kind}:${title}`, kind, title, sub: '', data: title, ask: '', ...more });
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
let host: HTMLElement, ctx: any, calls: [string, any][], answers: Record<string, Hit[]>, files: Hit[], slow: Record<string, number>;
const listeners: [EventTarget, string, any][] = [];
beforeEach(() => {
  // The page lives alone in its window: listeners of the test before must go.
  for (const [o, t, f] of listeners.splice(0)) o.removeEventListener(t, f);
  vi.restoreAllMocks();
  for (const o of [document, window]) {
    const add = o.addEventListener.bind(o) as any;
    vi.spyOn(o, 'addEventListener').mockImplementation(((t: string, f: any, x: any) => { listeners.push([o, t, f]); add(t, f, x); }) as any);
  }
  document.body.innerHTML = '<div id="h"></div>';
  host = document.getElementById('h')!;
  calls = []; files = []; slow = {};
  answers = { '': [], wo: [hit('app', 'Word'), hit('app', 'WordPad'), hit('url', 'Chercher', { id: '' })] };
  ctx = { opts: {}, toast: vi.fn(), setOpts: async (p: any) => { ctx.opts = { ...ctx.opts, ...p }; }, call: async (m: string, a: any) => {
    calls.push([m, a]);
    if (m === 'query') { if (slow[a.text]) await tick(slow[a.text]); return answers[a.text] || []; }
    return m === 'files' ? files : null;
  } };
});
const q = () => host.querySelector('#lq') as HTMLInputElement;
const type = async (t: string) => { q().value = t; q().dispatchEvent(new Event('input')); await tick(); await tick(); };
const key = (k: string, more: any = {}) => q().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more }));
const titles = () => [...host.querySelectorAll('[role=option]')].map((r) => r.children[1].children[0].textContent);

it('opens the chosen line with the keyboard', async () => {
  await panel(host, ctx);
  expect(host.textContent).toContain('Paramètres Windows');
  expect(calls.find((c) => c[0] === 'tools')![1].tools).toEqual([['main/open', 'Ouvrir Toolityy Suite'], ['colorpicker/pick', 'Pipette à couleurs : Choisir une couleur']]);
  await type('wo');
  key('ArrowDown'); key('Enter'); await tick();
  expect(calls).toContainEqual(['run', { id: 'app:WordPad', kind: 'app', data: 'WordPad', how: 'open' }]);
  key('ArrowUp'); key('Enter', { ctrlKey: true, shiftKey: true }); await tick();
  expect(calls).toContainEqual(['run', { id: 'app:Word', kind: 'app', data: 'Word', how: 'admin' }]);
});

it('adds the files without moving the chosen line', async () => {
  files = [hit('file', 'C:\\wo.txt', { title: 'wo.txt', data: 'C:\\wo.txt' })];
  await panel(host, ctx);
  await type('wo');
  key('ArrowDown');
  await tick(200);
  expect(titles()).toEqual(['Word', 'WordPad', 'wo.txt', 'Chercher']);
  expect(host.querySelector('[aria-selected=true]')!.textContent).toContain('WordPad');
});

it('ignores an answer that comes too late', async () => {
  answers.w = [hit('app', 'Vieux')]; slow.w = 60;
  await panel(host, ctx);
  void type('w'); await type('wo');
  await tick(100);
  expect(titles()).toEqual(['Word', 'WordPad', 'Chercher']);
});

it('asks before turning the PC off, and stays when the answer is no', async () => {
  answers.et = [hit('sys', 'Éteindre', { ask: 'Éteindre le PC maintenant ?' })];
  await panel(host, ctx);
  await type('et');
  let asked = 0;
  window.confirm = (async () => { asked++; window.dispatchEvent(new Event('blur')); return false; }) as any;
  key('Enter'); await tick();
  expect(asked).toBe(1);
  expect(calls.some((c) => c[0] === 'run' || c[0] === 'hide')).toBe(false);
  window.confirm = (async () => true) as any;
  key('Enter'); await tick();
  expect(calls.some((c) => c[0] === 'run')).toBe(true);
});

it('clears, then hides with Escape, and starts empty next time', async () => {
  await panel(host, ctx);
  await type('wo');
  key('Escape'); await tick();
  expect(q().value).toBe('');
  expect(calls.some((c) => c[0] === 'hide')).toBe(false);
  key('Escape'); await tick();
  expect(calls.some((c) => c[0] === 'hide')).toBe(true);
  q().value = 'x'; shown(); await tick();
  expect(q().value).toBe('');
});

it('finds copied texts without accents', async () => {
  expect(copied(clip, 'quebec ete')[0]).toMatchObject({ kind: 'paste', data: 'Été à Québec', sub: 'Texte épinglé' });
  expect(copied([null as any, { id: 'x' } as any], '')).toEqual([]);
  await panel(host, ctx);
  await type('!! autre');
  expect(titles()).toEqual(['autre']);
});

it('goes into a folder with Tab', async () => {
  answers['C:\\U'] = [hit('folder', 'Users', { data: 'C:\\Users' })];
  await panel(host, ctx);
  await type('C:\\U');
  key('Tab'); await tick();
  expect(q().value).toBe('C:\\Users\\');
});

it('merges without a double and offers only real actions', () => {
  expect(merge([hit('file', 'a')], [hit('file', 'A'), hit('file', 'b')]).map((h) => h.title)).toEqual(['a', 'b']);
  expect(actionsOf(hit('info', 'x'))).toEqual([]);
  expect(actionsOf(hit('window', 'x')).map((a) => a[0])).toEqual(['open', 'close']);
});

it('saves bookmarks and shows them as text', async () => {
  ctx.opts = { bookmarks: [{ name: '<b>', target: 'x' }] };
  options(host, ctx);
  expect(host.querySelector('[data-b] b')).toBeNull();
  (host.querySelector('[data-add="s"]') as HTMLElement).click();
  const t = host.querySelector('[data-s] textarea') as HTMLTextAreaElement;
  t.value = 'Bonjour'; t.dispatchEvent(new Event('change')); await tick();
  expect(ctx.opts.snippets).toEqual([{ name: '', text: 'Bonjour' }]);
  const part = host.querySelector('[data-part="web"]') as HTMLInputElement;
  part.checked = false; part.dispatchEvent(new Event('change')); await tick();
  expect(ctx.opts.off).toEqual(['web']);
});
