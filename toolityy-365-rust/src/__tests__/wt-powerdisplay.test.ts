// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
import { panel } from '../wintools/tools/powerdisplay';
import { change, fake, find, tick } from './wtHarness';

const screen = (id: string, max: number, more = {}) => ({ id, name: `Écran ${id}`, internal: false, values: [{ what: 'brightness', value: max / 2, max }], input: 17, inputs: [{ code: 17, name: 'HDMI 1' }, { code: 15, name: 'DisplayPort 1' }], problem: '', ...more });
const two = () => ({ blocked: false, screens: [screen('a', 100), screen('b', 50)] });
beforeEach(() => { vi.stubGlobal('confirm', async () => true); });
const slide = (s: string, v: string) => { const el = find(s); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };

it('moves every screen together and sends only the last value', async () => {
  const sent: any[] = [];
  let free = () => {};
  const f = fake('powerdisplay', { list: two, profiles: [], set: (a: any) => { sent.push(a); return new Promise<void>((r) => { free = r; }); } });
  await panel(f.host, f.ctx);
  await change('#pdLink', true);
  expect(f.ctx.opts).toEqual({ linked: true });
  for (const v of ['60', '70', '80']) slide('#pd-0-brightness', v);
  expect(find('#pd-1-brightness').value).toBe('40');
  for (let i = 0; i < 4; i++) { free(); await tick(); }
  expect(sent.length).toBe(3); // 60 was already on its way, then one question per screen
  expect(sent).toContainEqual({ id: 'a', what: 'brightness', value: 80 });
  expect(sent).toContainEqual({ id: 'b', what: 'brightness', value: 40 });
});

it('asks before changing the input, and goes back when refused', async () => {
  const f = fake('powerdisplay', { list: two, profiles: [], set: null });
  await panel(f.host, f.ctx);
  vi.stubGlobal('confirm', async () => false);
  await change('#pd-0-input', '15');
  expect(find('#pd-0-input').value).toBe('17');
  expect(f.calls.some((c) => c[0] === 'set')).toBe(false);
  vi.stubGlobal('confirm', async () => true);
  await change('#pd-0-input', '15');
  expect(f.calls).toContainEqual(['set', { id: 'a', what: 'input', value: 15 }]);
});

it('searches again only when the user agrees after a crash', async () => {
  const f = fake('powerdisplay', { list: { blocked: true, screens: [] }, allow: two, profiles: [] });
  await panel(f.host, f.ctx);
  expect(f.host.textContent).toContain('ne s’est pas terminée');
  find('#pdAllow').click(); await tick();
  expect(f.host.textContent).toContain('Écran b');
});

it('saves, applies and deletes a profile, and explains a silent screen', async () => {
  let names: string[] = [];
  const f = fake('powerdisplay', { list: { blocked: false, screens: [screen('a', 100, { values: [], inputs: [], problem: 'Muet' })] }, profiles: () => names, saveProfile: (a: any) => (names = [a.name]), deleteProfile: () => (names = []), applyProfile: null });
  await panel(f.host, f.ctx);
  expect(f.host.textContent).toContain('Muet');
  find('#pdProfiles [name="name"]').value = 'Soir <1>';
  find('#pdProfiles form').dispatchEvent(new Event('submit', { cancelable: true })); await tick();
  find('[data-use]').click(); await tick();
  expect(f.calls).toContainEqual(['applyProfile', { name: 'Soir <1>' }]);
  find('[data-del]').click(); await tick();
  expect(names).toEqual([]);
});
