// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
let selection: any = null, onSelection = () => {};
vi.mock('@tauri-apps/api/core', () => ({ invoke: async (c: string) => { const s = c === 'wt_take_selection' ? selection : null; selection = null; return s; } }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async (_: string, f: () => void) => { onSelection = f; return () => {}; } }));
import { panel, plan } from '../wintools/tools/workspaces';

const app = (o: any = {}) => ({ name: 'Bloc-notes', path: 'C:\\n.exe', args: '', aumid: '', byId: false, title: '<img src=x>', monitor: 'M', work: [0, 0, 1920, 1040], scale: 1, x: 10, y: 20, w: 800, h: 600, minimized: false, maximized: false, admin: false, skip: false, ...o });
let calls: [string, any][], state: any, result: any;
const ctx: any = {
  id: 'workspaces', opts: {}, toast: vi.fn(), call: async (m: string, a: any) => {
    calls.push([m, a]);
    if (m === 'capture') return [app(), app({ name: 'Store', byId: true, aumid: 'X!App' }), app({ name: 'Web', byId: true, aumid: 'Chrome._crx_a' })];
    if (m === 'launch') return result;
    if (m === 'shortcut') return 'Travail';
    if (m === 'save') state.spaces = [{ ...a.space, id: a.space.id || 'n' }];
    if (m === 'delete') state.spaces = [];
    return structuredClone(state);
  }
};
const tick = () => new Promise((r) => setTimeout(r, 0));
const $ = <T extends HTMLElement>(s: string) => document.querySelector<T>(s)!;
const last = (m: string) => calls.filter((c) => c[0] === m).pop()?.[1];
const set = (s: string, v: string | boolean) => { const el = $<HTMLInputElement>(s); if (typeof v === 'boolean') el.checked = v; else el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); };
const mount = async () => { document.body.innerHTML = '<div id="h"></div>'; await panel($('#h'), ctx); };

beforeEach(() => {
  calls = []; selection = null; ctx.toast.mockClear();
  result = [{ name: 'Bloc-notes', state: 'ok', note: '' }];
  state = { busy: false, monitors: [{ key: 'M', x: -1920, y: 0, w: 1920, h: 1080 }], spaces: [{ id: 's1', name: 'Travail', created: 1, launched: 0, moveExisting: false, apps: [app()] }] };
});

it('keeps open windows, with the changes made before saving', async () => {
  await mount();
  $('[data-capture]').click(); await tick();
  expect(document.querySelector('img')).toBeNull();
  // Arguments only where Windows accepts them.
  expect([0, 1, 2].map((i) => !!document.querySelector(`[data-a="${i}"][data-k="args"]`))).toEqual([true, true, false]);
  expect([0, 1].map((i) => !!document.querySelector(`[data-a="${i}"][data-k="admin"]`))).toEqual([true, false]);
  set('[data-a="0"][data-k="args"]', '"C:\\a b.txt"'); set('[data-a="0"][data-k="x"]', '-300'); set('[data-a="0"][data-k="w"]', ''); set('[data-a="0"][data-k="show"]', 'max'); set('[data-a="1"][data-k="on"]', false);
  $('[data-rm="2"]').click();
  $<HTMLInputElement>('#wsName').value = 'Matin'; $<HTMLInputElement>('#wsMove').checked = true;
  $('#wsSave').click(); await tick();
  const s = last('save').space;
  expect(s).toMatchObject({ id: '', name: 'Matin', moveExisting: true });
  expect(s.apps).toHaveLength(2);
  expect(s.apps[0]).toMatchObject({ args: '"C:\\a b.txt"', x: -300, w: 800, maximized: true, minimized: false });
  expect(s.apps[1].skip).toBe(true);
  expect(document.body.textContent).toContain('Matin');
});

it('opens a space and says what went wrong', async () => {
  result = [{ name: 'A', state: 'ok', note: '' }, { name: 'B', state: 'error', note: 'Programme introuvable.' }];
  await mount();
  $('[data-do="launch"]').click(); await tick(); await tick();
  expect(last('launch')).toEqual({ id: 's1' });
  expect($('#wsTitle').textContent).toContain('à vérifier');
  expect($('#wsSteps').textContent).toContain('Programme introuvable.');
  $('#wsEnd').click();
  expect(last('stop')).toBeUndefined();
  expect(document.querySelector('[data-capture]')).not.toBeNull();
});

it('follows the shortcut of the desktop', async () => {
  selection = { tool: 'workspaces', verb: 'launch', files: ['s1'] };
  await mount(); await tick();
  expect(last('launch')).toEqual({ id: 's1' });
  selection = { tool: 'workspaces', verb: 'launch', files: ['gone'] };
  onSelection(); await tick();
  expect(ctx.toast).toHaveBeenCalledWith('Cet espace n’existe plus.');
});

it('makes a shortcut and asks before it deletes', async () => {
  await mount();
  $('[data-do="shortcut"]').click(); await tick();
  expect(ctx.toast).toHaveBeenCalledWith('Raccourci « Travail » créé.');
  window.confirm = vi.fn(async () => false) as any;
  $('[data-do="delete"]').click(); await tick();
  expect(last('delete')).toBeUndefined();
  window.confirm = vi.fn(async () => true) as any;
  $('[data-do="delete"]').click(); await tick();
  expect(last('delete')).toEqual({ id: 's1' });
});

it('draws screens on the left of the main one', () => {
  const svg = plan([app({ x: -1900, y: 40 }), app({ maximized: true }), app({ minimized: true }), app({ skip: true })] as any, state.monitors);
  expect(svg).toContain('viewBox="0 0 1920 1080"');
  expect(svg).toContain('x="20" y="40" width="800"');
  expect(svg.match(/<rect/g)).toHaveLength(3);
});
