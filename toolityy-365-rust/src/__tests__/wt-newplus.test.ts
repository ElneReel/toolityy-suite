// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { $, ctx, destroyed, env, host, sent, tick } from './wtFichiers';
vi.mock('@tauri-apps/api/core', async () => (await import('./wtFichiers')).core);
vi.mock('@tauri-apps/api/event', async () => (await import('./wtFichiers')).events);
vi.mock('@tauri-apps/api/window', async () => (await import('./wtFichiers')).windows);
vi.mock('@tauri-apps/plugin-dialog', async () => (await import('./wtFichiers')).dialog);
import { options, panel } from '../wintools/tools/newplus';

const list = (n: number, error: string | null = null) => ({ folder: 'C:\\m', templates: Array.from({ length: n }, (_, i) => ({ name: `${i}.txt`, title: `<${i}>`, dir: false })), max: 14, error });

it('adds a template and saves the options', async () => {
  env.answers = { list: list(15) };
  await options(host(), ctx);
  expect(host().textContent).toContain('14 premiers');
  env.picked = 'C:\\x.docx';
  $('[data-add]').click(); await tick();
  expect(sent('add')).toEqual([{ paths: ['C:\\x.docx'] }]);
  $('[data-opt=variables]').click(); await tick();
  expect(sent('setOpts')).toEqual([{ variables: true }]);
});

it('creates in the folder of the click, then closes', async () => {
  env.selection = { files: ['C:\\here'] };
  env.answers = { list: list(2, 'Ce modèle n’existe plus.') };
  await panel(host(), ctx); await tick();
  expect(host().textContent).toContain('n’existe plus');
  $('[data-i="1"]').click(); await tick();
  expect(sent('create')).toEqual([{ name: '1.txt', dir: 'C:\\here' }]);
  expect(destroyed).toHaveBeenCalled();
});
