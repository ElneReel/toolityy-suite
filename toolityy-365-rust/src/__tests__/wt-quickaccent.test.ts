// @vitest-environment jsdom
// @ts-ignore: Node module, only used by this test
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => null }));
import { NAMES, options } from '../wintools/tools/quickaccent';

const table: string = readFileSync('src-tauri/src/wintools/tools/quickaccent/chars.txt', 'utf8');
const langs = [...table.matchAll(/^@(\S+) (.)/gm)].map((m) => ({ id: m[1], symbols: m[2] === '*' }));
const tick = () => new Promise((r) => setTimeout(r, 0));

it('has a French name for every language', () => {
  expect(langs.length).toBeGreaterThan(40);
  expect(Object.keys(NAMES).sort()).toEqual(langs.map((l) => l.id).sort());
});

it('keeps at least one language and follows the mode', async () => {
  document.body.innerHTML = '<div id="h"></div>';
  const host = document.getElementById('h')!;
  const ctx: any = { opts: {}, toast: vi.fn(), setOpts: async (p: any) => { ctx.opts = { ...ctx.opts, ...p }; }, call: async (m: string) => (m === 'languages' ? langs.map((l) => ({ ...l })) : [['E', ['é', 'è']]]) };
  await options(host, ctx);
  const box = (id: string) => host.querySelector(`[data-lang="${id}"]`) as HTMLInputElement;
  expect(box('FR').checked).toBe(true);
  expect(host.querySelector('[data-preview]')!.textContent).toContain('é è');
  box('FR').checked = false; box('FR').dispatchEvent(new Event('change')); await tick();
  expect(box('FR').checked).toBe(true);
  box('SP').checked = true; box('SP').dispatchEvent(new Event('change')); await tick();
  expect(ctx.opts.langs).toEqual(['FR', 'SP']);
  const mode = host.querySelector('[data-o="mode"]') as HTMLSelectElement;
  mode.value = 'hold'; mode.dispatchEvent(new Event('change')); await tick(); await tick(); await tick();
  const wait = host.querySelector('[data-o="wait"]') as HTMLInputElement;
  expect(wait.value).toBe('500');
  wait.value = '99999'; wait.dispatchEvent(new Event('change')); await tick();
  expect(ctx.opts.hold).toBe(3000);
});
