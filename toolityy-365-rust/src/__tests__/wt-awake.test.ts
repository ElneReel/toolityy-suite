// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { $, ctx, env, host, sent, set, tick } from './wtFichiers';
import { localInput, options, statusText } from '../wintools/tools/awake';

it('shows the state in words', () => {
  expect(statusText(null)).toContain('peut se mettre en veille');
  expect(statusText({ on: true, until: null, process: true })).toContain('programme choisi');
  expect(statusText({ on: true, until: Date.UTC(2030, 5, 2, 12), process: false })).toContain('2030');
  expect(new Date(localInput(1e12)).getTime()).toBe(Math.floor(1e12 / 60000) * 60000);
});

it('saves a duration, and refuses an empty one', async () => {
  env.answers.status = { on: true, until: null, process: false };
  await options(host(), ctx);
  set('[data-mode]', 'timed', 'change'); await tick();
  set('[data-h]', '0'); set('[data-m]', '0');
  $('[data-go]').click(); await tick();
  expect(sent('setOpts')).toEqual([]);
  set('[data-h]', '1'); set('[data-m]', '30');
  $('[data-go]').click(); await tick();
  expect(sent('setOpts')[0]).toMatchObject({ mode: 'timed', minutes: 90, display: false, displayOffLocked: true });
});

it('follows a program', async () => {
  env.answers.programs = [{ pid: 7, start: '12', name: 'a.exe', title: '<b>x</b>' }];
  await options(host(), ctx);
  set('[data-mode]', 'process', 'change'); await tick();
  expect($('[data-pid]').innerHTML).toContain('&lt;b&gt;');
  $('[data-go]').click(); await tick();
  expect(sent('setOpts')[0]).toMatchObject({ mode: 'process', pid: 7, pidStart: '12' });
});
