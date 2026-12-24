// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
import { options } from '../wintools/tools/textextract';
import { change, fake, find } from './wtHarness';

it('offers the installed languages', async () => {
  const f = fake('textextract', { languages: { all: [{ tag: 'fr-CA', name: 'français (Canada)' }], auto: 'fr-CA' } });
  await options(f.host, f.ctx);
  expect(find('[data-key="lang"]').textContent).toContain('Automatique (français (Canada))');
  await change('[data-key="lang"]', 'fr-CA');
  await change('[data-key="mode"]', 'table');
  expect(f.ctx.opts).toEqual({ lang: 'fr-CA', mode: 'table' });
});

it('explains what to do without any language', async () => {
  const f = fake('textextract', { languages: { all: [], auto: null } });
  await options(f.host, f.ctx);
  expect(f.host.textContent).toContain('Aucune langue de lecture');
});
