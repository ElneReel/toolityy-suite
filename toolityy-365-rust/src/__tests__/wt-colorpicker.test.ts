// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
const heard: Record<string, (e: any) => void> = {};
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async (n: string, f: any) => { heard[n] = f; return () => {}; } }));
import { options, panel } from '../wintools/tools/colorpicker';
import { change, fake, find, tick } from './wtHarness';

const written = (a: any) => ({ hex: a.hex.toUpperCase(), name: 'Rouge <vif>', texts: [{ name: 'HEX', text: 'ff0000' }], near: ['#110000', '#220000', '#330000', '#440000'] });

it('shows, copies and forgets colours', async () => {
  let kept = ['#FF0000', '#00FF00'];
  const f = fake('colorpicker', { history: () => kept, write: written, forget: (a: any) => (kept = kept.filter((c) => !a.colors.includes(c))), add: (a: any) => (kept = [a.hex, ...kept]) });
  await panel(f.host, f.ctx);
  expect(find('#cpName').textContent).toBe('Rouge <vif>');
  find('[data-copy]').click(); await tick();
  expect(f.calls).toContainEqual(['copy', { text: 'ff0000' }]);
  find('[data-out="#00FF00"]').click(); await tick();
  expect(kept).toEqual(['#FF0000']);
  await change('#cpHex', '#0000ff'); await tick();
  expect(kept[0]).toBe('#0000FF');
  heard['wt-color']({ payload: '#123456' }); await tick(); await tick();
  expect(find('#cpHex').value).toBe('#123456');
  vi.stubGlobal('confirm', async () => false);
  find('#cpClear').click(); await tick();
  expect(kept.length).toBe(2);
});

it('adds an own format, and refuses a name already used', async () => {
  const base = { name: 'HEX', format: '%Rex', on: true };
  const f = fake('colorpicker', { preview: 'ff', formats: (): any => (f.ctx.opts.formats || [base]).map((x: any) => ({ ...x, own: x.name !== 'HEX' })) });
  await options(f.host, f.ctx);
  const add = async (name: string) => {
    find('#cpAdd [name="name"]').value = name;
    find('#cpAdd [name="format"]').value = 'c(%Re)';
    find('#cpAdd').dispatchEvent(new Event('submit', { cancelable: true }));
    await tick(); await tick();
  };
  await add('hex');
  expect(f.toasts).toEqual(['Ce nom est déjà pris.']);
  await add('Mon code');
  expect(f.ctx.opts.formats[1]).toEqual({ name: 'Mon code', format: 'c(%Re)', on: true });
  expect(find('[data-key="copy"]').textContent).toContain('Mon code');
  find('[data-del]').click(); await tick(); await tick();
  expect(f.ctx.opts.formats.length).toBe(1);
});
