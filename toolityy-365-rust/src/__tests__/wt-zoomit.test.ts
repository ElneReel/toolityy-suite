// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: async () => 'C:\\a.png' }));
import { options } from '../wintools/tools/zoomit';
import { change, fake, find, tick } from './wtHarness';

it('saves zoom and timer options without mixing them', async () => {
  const f = fake('zoomit', {}, { timer: { minutes: 5 } });
  options(f.host, f.ctx);
  expect(find('[data-key="timer.minutes"]').value).toBe('5');
  await change('[data-key="level"]', '4');
  await change('[data-key="timer.lock"]', true);
  await change('[data-key="width"]', '900');
  expect(f.ctx.opts).toEqual({ level: 4, width: 40, timer: { minutes: 5, lock: true } });
  await change('[data-key="width"]', '');
  expect(find('[data-key="width"]').value).toBe('40');
});

it('shows the picture settings only when they are used, and checks the file', async () => {
  const f = fake('zoomit', { checkImage: new Error('Image illisible') });
  options(f.host, f.ctx);
  const row = find('[data-field="timer.image"]');
  expect(row.hidden).toBe(true);
  await change('[data-key="timer.back"]', 'image');
  expect(row.hidden).toBe(false);
  find('[data-browse="timer.image"]').click();
  await vi.waitFor(() => expect(f.toasts).toEqual(['Image illisible']));
  await tick();
  expect(f.ctx.opts.timer).toEqual({ back: 'image', image: 'C:\\a.png' });
});
