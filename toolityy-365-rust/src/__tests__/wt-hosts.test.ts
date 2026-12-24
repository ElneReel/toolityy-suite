// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { $, ctx, env, host, sent, set, submit, tick } from './wtFichiers';
import { duplicates, options, withRaw } from '../wintools/tools/hosts';

const e = (address: string, hosts: string) => ({ address, hosts, comment: '', active: true });

it('finds duplicates', () => {
  const l = [e('1.1.1.1', 'a.fr b.fr'), e('2.2.2.2', 'B.FR'), e('::2', 'a.fr'), e('127.0.0.1', 'x'), e('127.0.0.1', 'x')];
  expect([...duplicates(l, false)]).toEqual([l[0], l[1]]);
  expect(duplicates(l, true).size).toBe(4);
});

it('keeps the other lines in place unless they were edited', () => {
  const l = [{ raw: '# a' }, e('1.1.1.1', 'a'), { raw: '# b' }];
  expect(withRaw(l, '# a\n# b', '# a\n# b', false)).toBe(l);
  expect(withRaw(l, '# c', '# a\n# b', true)).toEqual([l[1], { raw: '# c' }]);
});

it('adds an address on several lines and saves with the fingerprint', async () => {
  env.answers = { read: { lines: [{ raw: '# x' }], sha: 's', readOnly: false, utf8: true, path: 'p', backups: ['hosts_20260102030405'] }, check: { address: true, hosts: true } };
  await options(host(), ctx);
  expect(host().textContent).toContain('02/01/2026');
  $('[data-add]').click();
  set('[name=address]', '10.0.0.1');
  set('[name=hosts]', Array.from({ length: 10 }, (_, i) => `h${i}`).join(' '));
  await submit();
  expect(host().querySelectorAll('[data-i]').length).toBe(2);
  $('[data-save]').click(); await tick();
  const s = sent('save')[0];
  expect([s.expected, s.unlock, s.lines.length, s.lines[2].hosts]).toEqual(['s', false, 3, 'h9']);
});
