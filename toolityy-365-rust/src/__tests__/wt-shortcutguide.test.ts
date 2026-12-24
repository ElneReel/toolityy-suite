// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
const destroy = vi.hoisted(() => vi.fn());
const tool = (id: string, enabled: boolean, taken = false) => ({ id, enabled, opts: null, hotkeys: [{ action: 'pick', keys: 'Win+Alt+C', default: '', taken, duplicateOf: null }] });
let tools: any[] = [];
vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => ({ tools }) }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ destroy }) }));
import { GUIDE, options, panel } from '../wintools/tools/shortcutguide';
import { change, fake, find } from './wtHarness';
beforeEach(() => { destroy.mockClear(); tools = [tool('colorpicker', true), tool('ruler', false), tool('peek', true, true)]; });

it('lists each shortcut once per group, without empty text', () => {
  for (const g of GUIDE) {
    expect(new Set(g.rows.map((r) => r[0])).size).toBe(g.rows.length);
    expect(g.rows.every((r) => r[0] && r[1])).toBe(true);
  }
});

it('shows our own shortcuts that work, and finds without accents', async () => {
  const f = fake('shortcutguide');
  await panel(f.host);
  const own = find('section');
  expect(own.textContent).toContain('Win + Alt + C');
  expect(own.querySelectorAll('[data-row]').length).toBe(1);
  const q = find('#sgQ');
  q.value = 'presse-papiers HISTO'; q.dispatchEvent(new Event('input'));
  const seen = [...document.querySelectorAll<HTMLElement>('[data-row]')].filter((r) => r.style.display !== 'none');
  expect(seen.map((r) => r.querySelector('kbd')!.textContent)).toEqual(['Win + V']);
  q.value = 'zzz'; q.dispatchEvent(new Event('input'));
  expect(find('#sgNone').hidden).toBe(false);
});

it('closes with Escape, right click and the button', async () => {
  await panel(fake('shortcutguide').host);
  for (const act of [
    () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })),
    () => document.dispatchEvent(new Event('contextmenu', { cancelable: true })),
    () => find('#sgX').click()
  ]) {
    destroy.mockClear();
    act();
    expect(destroy).toHaveBeenCalled();
  }
});

it('shows the delay only with the long press', async () => {
  const f = fake('shortcutguide');
  options(f.host, f.ctx);
  expect(find('[data-field="delay"]').hidden).toBe(true);
  await change('[data-key="hold"]', true);
  expect(find('[data-field="delay"]').hidden).toBe(false);
});
