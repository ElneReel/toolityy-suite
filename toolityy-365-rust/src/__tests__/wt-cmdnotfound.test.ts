// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { $, ctx, env, host, sayNo, sent, tick } from './wtFichiers';
import { nextStep, options } from '../wintools/tools/cmdnotfound';

const s = (o: any = {}) => ({ pwsh: true, winget: true, recent: true, active: false, powerToys: false, ours: false, error: null, shell: { version: '7.4.1', module: '', profile: 'C:\\p.ps1' }, ...o });
const ready = { ...s().shell, module: '1.0' };

it('says what is missing, in order', () => {
  expect(nextStep(s({ pwsh: false, shell: null })).button![0]).toBe('installPwsh');
  expect(nextStep(s({ pwsh: false, winget: false, shell: null })).button![0]).toBe('store');
  expect(nextStep(s({ recent: false })).button![0]).toBe('installPwsh');
  expect(nextStep(s({ powerToys: true })).button).toBeUndefined();
  expect(nextStep(s()).button![0]).toBe('install');
  expect(nextStep(s({ active: true, shell: ready })).button).toBeUndefined();
});

it('downloads nothing without a yes', async () => {
  env.answers = { status: s(), install: s({ ours: true, active: true, shell: ready }) };
  await options(host(), ctx);
  sayNo(); $('[data-m=install]').click(); await tick();
  expect(sent('install')).toEqual([]);
  $('[data-m=install]').click(); await tick();
  expect(sent('install').length).toBe(1);
  expect($('[data-m=uninstall]')).toBeTruthy();
});
