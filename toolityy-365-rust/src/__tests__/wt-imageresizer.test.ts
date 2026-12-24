// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { $, ctx, env, host, sayNo, sent, set, tick } from './wtFichiers';
vi.mock('@tauri-apps/api/core', async () => (await import('./wtFichiers')).core);
vi.mock('@tauri-apps/api/event', async () => (await import('./wtFichiers')).events);
vi.mock('@tauri-apps/plugin-dialog', async () => (await import('./wtFichiers')).dialog);
import { describe as say, options, panel, SIZES } from '../wintools/tools/imageresizer';

it('describes sizes', () => {
  expect(say(SIZES[0])).toBe('Ajuster : 854 × 480 pixels');
  expect(say({ name: '', fit: 'fill', width: 50, height: 3, unit: '%' })).toBe('Remplir et couper : 50 %');
  expect(say({ name: '', fit: 'stretch', width: 0, height: 3, unit: 'cm' })).toBe('Étirer : auto × 3 cm');
});

it('resizes with the chosen size, and asks before replacing', async () => {
  env.selection = { files: ['C:\\a.png', 'C:\\b.png'] };
  env.answers = { preview: { from: [10, 20], to: [5, 10] }, resize: { done: 1, errors: [{ file: '<b>', error: 'x' }], stopped: false } };
  await panel(host(), ctx); await tick();
  expect($('[data-state]').textContent).toContain('10 × 20 → 5 × 10');
  $('input[value="1"]').click(); await tick();
  $('[data-o=replace]').click(); await tick();
  sayNo(); $('[data-go]').click(); await tick();
  expect(sent('resize')).toEqual([]);
  $('[data-go]').click(); await tick();
  expect(sent('resize')[0]).toMatchObject({ files: ['C:\\a.png', 'C:\\b.png'], size: { name: 'Moyenne', width: 1366 }, opts: { replace: true, quality: 90, fileName: '%1 (%2)' } });
  expect($('[data-errors]').innerHTML).toContain('&lt;b&gt;');
});

it('edits the list of sizes', async () => {
  options(host(), ctx); await tick();
  $('[data-add]').click(); await tick();
  expect(sent('setOpts').pop().sizes.length).toBe(5);
  set('[data-o=quality]', '500', 'change'); await tick();
  expect(sent('setOpts').pop()).toEqual({ quality: 100 });
});
