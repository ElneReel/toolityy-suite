// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => null }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
import { keyLabel, keyOf, options, summary } from '../wintools/tools/keyboard';

const tick = () => new Promise((r) => setTimeout(r, 0));
let host: HTMLElement, ctx: any, calls: [string, any][];
const start = async (opts: any = {}) => {
  document.body.innerHTML = '<div id="h"></div>';
  host = document.getElementById('h')!;
  calls = [];
  ctx = {
    id: 'keyboard', opts, toast: vi.fn(), run: vi.fn(async () => {}), setOpts: vi.fn(async (p: any) => { ctx.opts = { ...ctx.opts, ...structuredClone(p) }; }),
    call: async (m: string, a: any) => { calls.push([m, structuredClone(a)]); return m === 'check' ? a.rules.map((r: any) => (r.from.keys ? null : 'Choisissez la touche.')) : m === 'apps' ? ['word.exe'] : m === 'status' ? { paused: false } : null; }
  };
  await options(host, ctx);
  await tick();
};
const press = (el: Element, type: string, code: string, key: string, keyCode = 0) => el.dispatchEvent(new KeyboardEvent(type, { code, key, keyCode, bubbles: true, cancelable: true } as any));
beforeEach(() => { window.confirm = (async () => true) as any; });

it('names keys as the program does', () => {
  const k = (code: string, key: string, keyCode = 0) => keyOf({ code, key, keyCode, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false } as any);
  expect(k('AltRight', 'AltGraph')).toEqual({ mod: 'AltGr', key: '' });
  expect(k('CapsLock', 'CapsLock', 20).key).toBe('CapsLock');
  expect(k('NumpadEnter', 'Enter', 13).key).toBe('NumEnter');
  expect(k('Numpad4', 'ArrowLeft', 37).key).toBe('NumLeft');
  expect(k('Numpad4', '4', 100).key).toBe('Num4');
  expect(k('Slash', 'é', 191).key).toBe('VK191');
  expect(keyLabel('AltGr+VK191')).toBe('AltGr + É');
});

it('describes a line', () => {
  expect(summary({ from: { keys: 'CapsLock' }, to: { kind: 'keys', keys: 'LCtrl' } })).toBe('Verr maj → Ctrl gauche');
  expect(summary({ from: { keys: 'Ctrl+K', then: 'B' }, to: { kind: 'run', path: 'C:\\x\\a.exe' } })).toBe('Ctrl + K puis B → a.exe');
});

it('records a shortcut, then saves it', async () => {
  await start();
  (host.querySelector('[data-add]') as HTMLElement).click();
  const from = () => host.querySelector('[data-rec="from"]') as HTMLButtonElement;
  from().click();
  expect(calls).toContainEqual(['record', { on: true }]);
  press(from(), 'keydown', 'ControlLeft', 'Control', 17);
  press(from(), 'keydown', 'KeyB', 'b', 66);
  await tick(); await tick(); await tick();
  expect(calls).toContainEqual(['record', { on: false }]);
  expect(from().textContent).toBe('Ctrl + B');
  expect(ctx.opts.rules[0].from.keys).toBe('Ctrl+B');
  // A modifier alone, and AltGr with the Ctrl that Windows adds.
  const to = () => host.querySelector('[data-rec="to"]') as HTMLButtonElement;
  to().click();
  press(to(), 'keydown', 'ControlLeft', 'Control', 17); press(to(), 'keydown', 'AltRight', 'AltGraph', 18); press(to(), 'keyup', 'AltRight', 'AltGraph', 18);
  await tick(); await tick(); await tick();
  expect(ctx.opts.rules[0].to.keys).toBe('AltGr');
});

it('changes the action and removes a line after a question', async () => {
  await start({ rules: [{ from: { keys: 'F9' }, to: { kind: 'keys', keys: 'A' } }] });
  (host.querySelector('[data-edit]') as HTMLElement).click();
  const kind = host.querySelector('[data-f="kind"]') as HTMLSelectElement;
  kind.value = 'text'; kind.dispatchEvent(new Event('change')); await tick(); await tick(); await tick();
  expect(host.querySelector('textarea')).toBeTruthy();
  expect(ctx.opts.rules[0].to).toEqual({ kind: 'text' });
  window.confirm = (async () => false) as any;
  (host.querySelector('[data-del]') as HTMLElement).click(); await tick(); await tick();
  expect(ctx.opts.rules).toHaveLength(1);
  window.confirm = (async () => true) as any;
  (host.querySelector('[data-del]') as HTMLElement).click(); await tick(); await tick(); await tick();
  expect(ctx.opts.rules).toHaveLength(0);
});

it('never puts user text in the page as code', async () => {
  await start({ rules: [{ from: { keys: 'F9' }, to: { kind: 'text', text: '<img src=x onerror=1>' }, app: '"><b>' }] });
  (host.querySelector('[data-edit]') as HTMLElement).click();
  expect(host.querySelector('img,b')).toBeNull();
});
