// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { $, ctx, env, host, sayNo, sent, set, submit, tick, toasts } from './wtFichiers';
import { isList, merged, options } from '../wintools/tools/envvars';

const v = (name: string, value: string) => ({ name, value });
const view = () => ({ user: [v('Path', 'C:\\u'), v('TOOL', '<1>')], machine: [v('Path', 'C:\\m;'), v('OS', 'x')], profiles: [{ id: 'p', name: 'Travail', vars: [v('A', '1')] }], applied: null, intact: null, copies: ['env_20260102030405.json'] });

it('joins both Path', () => {
  expect(merged(view().machine, view().user).find((x) => x.name === 'Path')!.value).toBe('C:\\m;C:\\u');
  expect(isList('path') && !isList('TOOL')).toBe(true);
});

it('edits Path as a list, for the user only', async () => {
  env.answers = { read: view(), write: view() };
  await options(host(), ctx);
  expect(host().innerHTML).toContain('&lt;1&gt;');
  $('[data-edit=user][data-name=Path]').click();
  $('[data-plus]').click();
  const rows = () => [...host().querySelectorAll<HTMLInputElement>('[data-row]')];
  rows()[1].value = 'D:\\bin';
  $('[data-up="1"]').click();
  expect(rows().map((r) => r.value)).toEqual(['D:\\bin', 'C:\\u']);
  await submit();
  expect(sent('write')).toEqual([{ user: [{ name: 'Path', value: 'D:\\bin;C:\\u', expected: 'C:\\u' }] }]);
});

it('renames in one go and asks before deleting', async () => {
  env.answers = { read: view(), write: view() };
  await options(host(), ctx);
  $('[data-edit=user][data-name=TOOL]').click();
  set('[name=name]', 'TOOL2', 'change');
  await submit();
  expect(sent('write')[0].user).toEqual([{ name: 'TOOL2', value: '<1>', expected: null }, { name: 'TOOL', value: null, expected: '<1>' }]);
  sayNo(); $('[data-del=machine][data-name=OS]').click(); await tick();
  expect(sent('write').length).toBe(1);
});

it('starts and stops a profile', async () => {
  env.answers = { read: view(), applyProfile: { ...view(), applied: 'p', intact: true }, undoProfile: { ...view(), left: ['A'] } };
  await options(host(), ctx);
  $('[data-toggle=p]').click(); await tick();
  expect(host().textContent).toContain('Actif');
  $('[data-toggle=p]').click(); await tick();
  expect(toasts.pop()).toContain(': A.');
});
