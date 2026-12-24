// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { $, ctx, destroyed, env, host, sayNo, sent, tick } from './wtFichiers';
vi.mock('@tauri-apps/api/core', async () => (await import('./wtFichiers')).core);
vi.mock('@tauri-apps/api/event', async () => (await import('./wtFichiers')).events);
vi.mock('@tauri-apps/api/window', async () => (await import('./wtFichiers')).windows);
vi.mock('@tauri-apps/plugin-dialog', async () => (await import('./wtFichiers')).dialog);
import { highlight, markdown, panel, size } from '../wintools/tools/peek';

const item = (o: any) => ({ name: 'n', path: 'C:\\n', type: 'T', size: 2048, modified: null, created: null, turn: 1, ...o });
const press = (key: string) => document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

it('writes sizes, code and Markdown safely', () => {
  expect([size(1), size(1536)]).toEqual(['1 octet', '1,5 Ko']);
  expect(highlight('if (a) "<b>" // x', 'js')).toContain('&lt;b&gt;');
  expect(highlight('<b>', 'txt')).toBe('&lt;b&gt;');
  const h = markdown('# T *a*\n\n- x\n  - y\n- [x] z\n\n|a|b|\n|-|-|\n|1|2|\n\n```js\n<script>\n```\n> q\n\n[l](javascript:alert(1)) `**c**` <img onerror=1>');
  expect(h).toContain('<h1>T <em>a</em></h1>');
  expect(h).toContain('<ul><li>x</li><ul><li>y</li></ul><li>☑ z</li></ul>');
  expect(h).toContain('<td>2</td>');
  expect(h).toContain('<blockquote>');
  expect(h).toContain('<code>**c**</code>');
  expect(h).not.toMatch(/<script|<img|href=/);
  // A long line without an end must not freeze the page.
  const t = Date.now(); markdown('*'.repeat(5000) + '\n' + '['.repeat(5000)); highlight('"'.repeat(5000), 'js');
  expect(Date.now() - t).toBeLessThan(2000);
});

it('goes through the files, deletes one and closes', async () => {
  const kinds = [{ kind: 'text', text: '<x>', ext: 'txt' }, { kind: 'image', asset: true, path: 'C:\\b.png' }, { kind: 'html', text: '<script>1</script>' }];
  env.answers = { state: { files: ['C:\\a.txt', 'C:\\b.png', 'C:\\c.html'], index: 0 }, read: ({ index }: any) => item(kinds[index]) };
  await panel(host(), ctx); await tick();
  expect($('pre').innerHTML).toBe('&lt;x&gt;');
  press('ArrowRight'); await tick();
  expect($('[data-img]').getAttribute('src')).toBe('asset://C:\\b.png');
  press('ArrowRight'); await tick();
  const f = $<HTMLIFrameElement>('iframe');
  expect([f.getAttribute('sandbox'), f.srcdoc.includes("default-src 'none'")]).toEqual(['', true]);
  press('ArrowRight'); await tick();
  expect($('[data-pos]').textContent).toBe('1 / 3');
  sayNo(); press('Delete'); await tick();
  expect(sent('delete')).toEqual([]);
  press('Delete'); await tick();
  expect(sent('delete')).toEqual([{ index: 0 }]);
  expect($('[data-pos]').textContent).toBe('1 / 2');
  destroyed.mockClear();
  press('Escape');
  expect(destroyed).toHaveBeenCalled();
});
