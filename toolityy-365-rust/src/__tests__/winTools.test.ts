// @vitest-environment jsdom
// @ts-ignore: Node module, only used by this test
import { readFileSync } from 'node:fs';
import { beforeEach, expect, it, vi } from 'vitest';

const calls: [string, any][] = [];
let state: any;
vi.mock('@tauri-apps/api/core', () => ({ invoke: async (c: string, a: any) => {
  calls.push([c, a]);
  if (c === 'wt_set_tool') { const t = state.tools.find((x: any) => x.id === a.id); t.enabled = a.config.enabled; t.opts = a.config.opts; t.hotkeys.forEach((h: any) => { h.keys = a.config.hotkeys[h.action] ?? h.default; }); }
  if (c === 'wt_set_general') Object.assign(state, a);
  return structuredClone(state);
} }));
import { mountWinTools, showKeys, toolCtx } from '../apps/winTools';
import { comboFromEvent, wt } from '../wintools/api';
import { GROUPS } from '../wintools/catalog';

const rust: string = readFileSync('src-tauri/src/wintools/tools/mod.rs', 'utf8');
const infos = [...rust.matchAll(/^    (\w+) \[(.*)\];$/gm)].map((m) => ({ id: m[1], hotkeys: [...m[2].matchAll(/\("(\w+)", "([^"]*)"\)/g)].map((k) => ({ action: k[1], keys: k[2], default: k[2], taken: false, duplicateOf: null })) }));
beforeEach(() => { calls.length = 0; state = { available: true, background: false, autostart: false, powerToys: false, running: true, tools: infos.map((i) => ({ ...structuredClone(i), enabled: false, opts: null })) }; document.body.innerHTML = '<div id="r"></div>'; });
const mount = () => mountWinTools(document.getElementById('r')!, () => {});
const tick = () => new Promise((r) => setTimeout(r, 0));
const key = (k: any) => ({ key: '', code: '', keyCode: 0, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...k });

it('has a text for every tool and every action of the program', () => {
  const texts = GROUPS.flatMap((g) => g.tools);
  expect(texts.map((t) => t.id).sort()).toEqual(infos.map((i) => i.id).sort());
  for (const i of infos) expect(Object.keys(texts.find((t) => t.id === i.id)!.actions || {}).sort()).toEqual(i.hotkeys.map((h) => h.action).sort());
});

it('reads shortcuts from the keyboard', () => {
  expect(comboFromEvent(key({ key: 'c', code: 'KeyC', keyCode: 67, metaKey: true, altKey: true }))).toBe('Win+Alt+C');
  expect(comboFromEvent(key({ key: 'Alt', altKey: true }))).toBe('');
  expect(comboFromEvent(key({ key: 'a', code: 'KeyQ', keyCode: 65, ctrlKey: true }))).toBe('Ctrl+A'); // AZERTY
  expect(comboFromEvent(key({ key: 'é', code: 'Slash', keyCode: 191, ctrlKey: true }))).toBe('Ctrl+VK191');
  expect(showKeys('Win+Shift+Space')).toBe('Win + Maj + Espace');
});

it('switches a tool on and keeps its options', async () => {
  state.tools.find((t: any) => t.id === 'awake').opts = { minutes: 5 };
  await mount();
  const card = document.querySelector('[data-tool="awake"]')!;
  const box = card.querySelector('[data-on]') as HTMLInputElement;
  box.checked = true; box.dispatchEvent(new Event('change')); await tick(); await tick();
  expect(calls.find((c) => c[0] === 'wt_set_tool')![1]).toEqual({ id: 'awake', config: { enabled: true, hotkeys: {}, opts: { minutes: 5 } } });
  expect(card.textContent).toContain('Actif');
});

it('records, refuses and removes a shortcut', async () => {
  await mount();
  const btn = () => document.querySelector('[data-tool="colorpicker"] [data-set]') as HTMLButtonElement;
  btn().click();
  btn().dispatchEvent(new KeyboardEvent('keydown', { key: 'c', code: 'KeyC', keyCode: 67 } as any));
  expect(btn().textContent).toContain('Ajoutez');
  btn().dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', keyCode: 75, ctrlKey: true } as any)); await tick(); await tick();
  expect(btn().textContent).toBe('Ctrl + K');
  btn().click(); btn().dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', code: 'Delete' })); await tick(); await tick();
  expect(btn().textContent).toBe('Aucun raccourci');
});

it('shows conflicts and the PowerToys warning only when they matter', async () => {
  const t = state.tools.find((x: any) => x.id === 'colorpicker'); state.powerToys = true; t.hotkeys[0].taken = true;
  await mount();
  expect(document.body.textContent).not.toContain('PowerToys est ouvert');
  expect(document.body.textContent).not.toContain('Déjà pris');
  t.enabled = true; await mount();
  expect(document.body.textContent).toContain('PowerToys est ouvert');
  expect(document.body.textContent).toContain('Déjà pris');
});

it('saves options without losing what changed elsewhere', async () => {
  const t = structuredClone(state.tools.find((x: any) => x.id === 'awake'));
  state.tools.find((x: any) => x.id === 'awake').enabled = true;
  const ctx = toolCtx(t, () => {}, () => {});
  await ctx.setOpts({ a: 1 }); await ctx.setOpts({ b: 2 });
  expect((await wt.state()).tools.find((x) => x.id === 'awake')).toMatchObject({ enabled: true, opts: { a: 1, b: 2 } });
});

it('finds a tool without accents', async () => {
  await mount();
  const q = document.getElementById('wtQ') as HTMLInputElement; q.value = 'REGLE'; q.dispatchEvent(new Event('input'));
  expect([...document.querySelectorAll<HTMLElement>('[data-tool]')].filter((c) => !c.hidden).map((c) => c.dataset.tool)).toContain('ruler');
  expect(document.querySelector<HTMLElement>('[data-tool="awake"]')!.hidden).toBe(true);
});
