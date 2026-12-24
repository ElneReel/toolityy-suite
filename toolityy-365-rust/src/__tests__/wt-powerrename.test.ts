// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { $, ctx, env, host, sent, set, tick } from './wtFichiers';
vi.mock('@tauri-apps/api/core', async () => (await import('./wtFichiers')).core);
vi.mock('@tauri-apps/api/event', async () => (await import('./wtFichiers')).events);
vi.mock('@tauri-apps/plugin-dialog', async () => (await import('./wtFichiers')).dialog);
import { panel, remember } from '../wintools/tools/powerrename';

const row = (id: number, name: string, to: string | null, problem: string | null = null) => ({ id, name, folder: false, depth: 0, dir: 'C:\\', new: to, problem });

it('keeps the last ten texts, once each', () => {
  expect(remember(['a', 'b'], 'b')).toEqual(['b', 'a']);
  expect(remember(Array.from({ length: 12 }, (_, i) => `${i}`), 'x').length).toBe(10);
});

it('previews, leaves one out, and renames what was shown', async () => {
  env.selection = { verb: 'inside', files: ['C:\\d'] };
  let version = 0;
  env.answers = { load: { undo: null }, preview: () => ({ version: ++version, total: 2, cut: false, count: 1, problems: 1, shown: 2, rows: [row(0, '<a>', 'b'), row(1, 'c', 'b?', 'Caractère interdit')] }), rename: { done: 1, errors: [], undo: { when: 'x', count: 1 } } };
  await panel(host(), ctx); await tick();
  expect(sent('load')).toEqual([{ paths: ['C:\\d'], inside: true }]);
  set('[name=search]', 'a'); await new Promise((r) => setTimeout(r, 230)); await tick();
  expect(sent('preview').pop().opts).toMatchObject({ search: 'a', regex: false, xmp: false, part: '' });
  expect(host().innerHTML).toContain('&lt;a&gt;');
  expect(host().textContent).toContain('Caractère interdit');
  $('[data-id="1"]').click(); await tick();
  expect(sent('preview').pop().skip).toEqual([1]);
  $('[data-go]').click(); await tick();
  expect(sent('rename')).toEqual([{ version }]);
  expect(sent('setOpts')[0].search).toEqual(['a']);
  expect($('[data-undo]').hidden).toBe(false);
});

it('inserts codes and ticks what they need', async () => {
  await panel(host(), ctx);
  $('[data-code="${start=1}"]').click(); $('[data-code="${ruuidv4}"]').click();
  expect($('[name=replace]').value).toBe('${start=1}${ruuidv4}');
  expect([$('[name=enumerate]').checked, $('[name=random]').checked]).toEqual([true, true]);
});
