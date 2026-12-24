// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
import { options } from '../wintools/tools/ruler';
import { change, fake, find } from './wtHarness';

it('starts with the PowerToys values and keeps the changes', async () => {
  const f = fake('ruler');
  options(f.host, f.ctx);
  expect([find('[data-key="tolerance"]').value, find('[data-key="color"]').value, find('[data-key="feet"]').checked]).toEqual(['30', '#ff4500', true]);
  await change('[data-key="unit"]', 'cm');
  await change('[data-key="tolerance"]', '-4');
  expect(f.ctx.opts).toEqual({ unit: 'cm', tolerance: 0 });
});
