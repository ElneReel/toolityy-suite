// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => null }));
import { options } from '../wintools/tools/mouseshare';

const tick = () => new Promise((r) => setTimeout(r, 0));
let host: HTMLElement, ctx: any, calls: [string, any][], state: any;
beforeEach(() => {
  document.body.innerHTML = '<div id="h"></div>';
  host = document.getElementById('h')!;
  calls = [];
  state = { name: 'BUREAU', addresses: ['192.168.1.5'], peers: [{ id: 'k1', name: '<b>Salon</b>', addr: '', side: 2, allow: true, connected: true, driving: false }], code: null, problem: '' };
  ctx = { opts: {}, toast: vi.fn(), setOpts: async (p: any) => { ctx.opts = { ...ctx.opts, ...p }; }, call: async (m: string, a: any) => {
    calls.push([m, a]);
    if (m === 'state') { if (!state) throw new Error('Activez d’abord cet outil.'); return structuredClone(state); }
    if (m === 'code') state.code = 'ABCDE-12345';
    if (m === 'pair') { if (a.code !== 'BON') throw new Error('Ce code n’est pas le bon.'); return 'Portable'; }
    return null;
  } };
});
afterEach(() => { document.body.innerHTML = ''; });
const click = async (s: string) => { (host.querySelector(s) as HTMLElement).click(); await tick(); await tick(); await tick(); };

it('says when the tool is off', async () => {
  state = null;
  await options(host, ctx);
  expect(host.textContent).toContain('Activez d’abord cet outil.');
  expect(host.querySelector('[data-show]')).toBeNull();
});

it('shows who is connected, and moves or forgets a PC', async () => {
  await options(host, ctx);
  expect(host.querySelector('b')).toBeNull();
  expect(host.textContent).toContain('connecté');
  const side = host.querySelector('[data-side]') as HTMLSelectElement;
  side.value = '1'; side.dispatchEvent(new Event('change')); await tick();
  expect(calls).toContainEqual(['set', { id: 'k1', side: 1 }]);
  const allow = host.querySelector('[data-allow]') as HTMLInputElement;
  allow.checked = false; allow.dispatchEvent(new Event('change')); await tick();
  expect(calls).toContainEqual(['set', { id: 'k1', allow: false }]);
  window.confirm = (async () => false) as any;
  await click('[data-forget]');
  expect(calls.some((c) => c[0] === 'forget')).toBe(false);
  window.confirm = (async () => true) as any;
  await click('[data-forget]');
  expect(calls).toContainEqual(['forget', { id: 'k1' }]);
});

it('shows a code, then its cancel button', async () => {
  await options(host, ctx);
  await click('[data-show]');
  expect(host.querySelector('[data-code]')!.textContent).toBe('ABCDE-12345');
  await click('[data-cancel]');
  expect(calls).toContainEqual(['cancel', {}]);
});

it('keeps what was typed when the code is wrong', async () => {
  await options(host, ctx);
  await click('[data-type]');
  const f = (n: string) => host.querySelector(`[name=${n}]`) as HTMLInputElement;
  f('addr').value = 'pc-2'; f('code').value = 'FAUX';
  const send = async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true })); await tick(); await tick(); await tick(); };
  await send();
  expect(ctx.toast).toHaveBeenCalledWith('Ce code n’est pas le bon.');
  expect(f('addr').value).toBe('pc-2');
  f('code').value = 'BON';
  await send();
  expect(host.querySelector('form')).toBeNull();
});
