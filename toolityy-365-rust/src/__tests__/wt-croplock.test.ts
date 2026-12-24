// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
import { options } from '../wintools/tools/croplock';
import { change, fake, find, tick } from './wtHarness';

it('keeps its option and closes every crop', async () => {
  const f = fake('croplock', { closeAll: null });
  options(f.host, f.ctx);
  await change('[data-key="onTop"]', false);
  expect(f.ctx.opts).toEqual({ onTop: false });
  find('button').click(); await tick();
  expect(f.calls).toEqual([['closeAll', undefined]]);
});
