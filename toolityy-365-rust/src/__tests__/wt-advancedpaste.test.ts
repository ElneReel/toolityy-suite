// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => null }));
let shown: () => void;
vi.mock('@tauri-apps/api/event', () => ({ listen: async (_: string, f: () => void) => { shown = f; return () => {}; } }));
import { options, panel } from '../wintools/tools/advancedpaste';

const tick = () => new Promise((r) => setTimeout(r, 0));
let host: HTMLElement, ctx: any, calls: [string, any][], state: any;
beforeEach(() => {
  document.body.innerHTML = '<div id="h"></div>';
  host = document.getElementById('h')!;
  calls = [];
  state = { formats: ['plain', 'markdown', 'json', 'txt'], preview: '<b>x</b>', image: false, files: [] };
  ctx = { opts: {}, toast: vi.fn(), setOpts: async (p: any) => { ctx.opts = { ...ctx.opts, ...p }; }, call: async (m: string, a: any) => { calls.push([m, a]); return m === 'state' ? state : null; } };
});
const key = (k: string, code: string) => document.dispatchEvent(new KeyboardEvent('keydown', { key: k, code, bubbles: true, cancelable: true }));

it('pastes with a digit, on any keyboard layout', async () => {
  await panel(host, ctx);
  expect(host.querySelectorAll('[data-f]')).toHaveLength(4);
  expect(host.querySelector('b')).toBeNull();
  expect(host.textContent).toContain('<b>x</b>');
  key('"', 'Digit3'); await tick();
  expect(calls).toContainEqual(['paste', { format: 'json' }]);
  key('à', 'Digit0'); await tick();
  expect(calls.filter((c) => c[0] === 'paste')).toHaveLength(1);
});

it('reads the clipboard again each time it opens', async () => {
  await panel(host, ctx);
  state = { formats: [], preview: null, image: false, files: [] };
  shown(); await tick();
  expect(host.textContent).toContain('Rien à coller');
  window.dispatchEvent(new Event('blur'));
  expect(calls[calls.length - 1][0]).toBe('hide');
});

it('keeps the quality between 1 and 100', async () => {
  options(host, ctx);
  const q = host.querySelector('[data-o="quality"]') as HTMLInputElement;
  expect(q.value).toBe('90');
  q.value = '900'; q.dispatchEvent(new Event('change')); await tick();
  expect(ctx.opts.quality).toBe(100);
});
