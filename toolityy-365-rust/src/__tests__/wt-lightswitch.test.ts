// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => ['Soir'] }));
import { options } from '../wintools/tools/lightswitch';
import { change, fake, find, tick } from './wtHarness';

it('shows the settings of the chosen schedule only', async () => {
  const f = fake('lightswitch', { state: (): any => ({ system: true, apps: false, sun: f.ctx.opts.lat ? { rise: 347, set: 1318 } : null }), set: null });
  await options(f.host, f.ctx);
  expect(find('#lsNow').textContent).toBe('Barre des tâches en clair, applications en sombre.');
  const shown = () => ['light', 'lat'].map((k) => !find(`[data-field="${k}"]`).hidden);
  expect(shown()).toEqual([false, false]);
  await change('[data-key="mode"]', 'hours');
  expect(shown()).toEqual([true, false]);
  expect(find('[data-key="light"]').value).toBe('08:00');
  await change('[data-key="dark"]', '21:30');
  expect(f.ctx.opts.dark).toBe(1290);
  await change('[data-key="mode"]', 'sun');
  expect(f.host.textContent).toContain('Indiquez votre latitude');
  await change('[data-key="lat"]', '48.8566');
  await tick();
  expect(f.host.textContent).toContain('lever à 05:47, coucher à 21:58');
  await change('[data-key="darkProfile"]', 'Soir');
  expect(f.ctx.opts).toEqual({ mode: 'sun', dark: 1290, lat: 48.8566, darkProfile: 'Soir' });
  find('[data-to="dark"]').click(); await tick();
  expect(f.calls).toContainEqual(['set', { light: false }]);
});
