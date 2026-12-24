// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { $, ctx, env, host, sayNo, sent, set, tick } from './wtFichiers';
vi.mock('@tauri-apps/plugin-dialog', async () => (await import('./wtFichiers')).dialog);
import { options, summary } from '../wintools/tools/registry';

const val = (state: string): any => ({ name: 'n', kind: 'REG_SZ', value: '<v>', delete: false, state, now: null, nowKind: null });
const key = (state: string, values: any[] = []): any => ({ path: 'HKCU\\X', delete: state === 'delete', error: null, state, values });

it('sums up in words', () => {
  expect(summary([key('new', [val('new'), val('changed')]), key('delete')])).toBe('1 ajout, 1 modification, 1 suppression');
  expect(summary([key('same', [val('same')])])).toContain('ne change rien');
});

it('opens, then applies exactly the file that was shown', async () => {
  env.answers = { undoList: [], open: { text: 'T', sha: 's1' }, parse: [key('same', [val('new')])], apply: { undo: ['undo_20260102030405.reg'] } };
  env.picked = 'C:\\a.reg';
  await options(host(), ctx);
  $('[data-open]').click(); await tick();
  expect(host().innerHTML).toContain('&lt;v&gt;');
  sayNo(); $('[data-apply]').click(); await tick();
  expect(sent('apply')).toEqual([]);
  $('[data-apply]').click(); await tick();
  expect(sent('apply')).toEqual([{ path: 'C:\\a.reg', sha: 's1' }]);
  expect($('[data-undo]').textContent).toContain('02/01/2026');
});

it('does not apply unsaved or faulty text', async () => {
  env.answers = { undoList: [], open: { text: 'T', sha: 's1' }, parse: [key('same', [val('error')])], save: { sha: 's2' } };
  env.picked = 'C:\\a.reg';
  await options(host(), ctx);
  $('[data-open]').click(); await tick();
  expect($('[data-apply]').disabled).toBe(true);
  env.answers.parse = [key('same', [val('new')])];
  set('[data-text]', 'U'); await new Promise((r) => setTimeout(r, 330)); await tick();
  expect($('[data-apply]').disabled).toBe(true);
  $('[data-save]').click(); await tick();
  expect(sent('save')).toEqual([{ path: 'C:\\a.reg', text: 'U', sha: 's1' }]);
  expect($('[data-apply]').disabled).toBe(false);
});
