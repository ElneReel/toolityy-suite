// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { $, ctx, env, heard, host, sayNo, sent, tick } from './wtFichiers';
vi.mock('@tauri-apps/api/core', async () => (await import('./wtFichiers')).core);
vi.mock('@tauri-apps/api/event', async () => (await import('./wtFichiers')).events);
vi.mock('@tauri-apps/plugin-dialog', async () => (await import('./wtFichiers')).dialog);
import { panel } from '../wintools/tools/locksmith';

const proc = (o: any) => ({ pid: 5, name: 'a.exe', title: '<i>', service: false, path: 'C:\\a.exe', user: null, count: 1, files: ['C:\\a.txt'], canEnd: true, self: false, ...o });

it('lists the programs and stops one only after a yes', async () => {
  env.selection = { files: ['C:\\a.txt'] };
  env.answers.find = [proc({}), proc({ pid: 6, name: 'csrss', title: '', canEnd: false })];
  await panel(host(), ctx); await tick();
  expect(sent('find')).toEqual([{ paths: ['C:\\a.txt'] }]);
  expect(host().querySelectorAll('[data-end]').length).toBe(1);
  expect(host().innerHTML).toContain('&lt;i&gt;');
  sayNo(); $('[data-end]').click(); await tick();
  expect(sent('end')).toEqual([]);
  $('[data-end]').click(); await tick();
  expect(sent('end')).toEqual([{ pid: 5 }]);
  env.selection = { files: ['C:\\b'] };
  heard['wt-selection']({}); await tick();
  expect(sent('find').pop()).toEqual({ paths: ['C:\\b'] });
});
