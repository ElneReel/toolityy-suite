// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { cleanMailHtml, createRichMailEditor, htmlToMarkdown, htmlToPlain, safeUrl, textToHtml } from '../apps/richMailEditor';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
let host: HTMLElement;
beforeEach(() => { document.body.innerHTML = '<div id="h"></div>'; host = document.getElementById('h')!; });
const paste = (html: string, text = '') => {
  const e: any = new Event('paste', { cancelable: true });
  e.clipboardData = { getData: (t: string) => (t === 'text/html' ? html : text), files: [] };
  host.querySelector('.rme-ed')!.dispatchEvent(e);
};

it('cleans scripts, remote images and styles that load something', () => {
  const r = cleanMailHtml(`<p onclick="x" style="color:red;background:url(https://t/a);position:fixed">a<script>1</script><img src="https://t/p.gif"><img src="cid:x"><img src="${PNG}"><img src="data:image/svg+xml;base64,AA=="></p><a href="javascript:1">b</a><iframe src="//t"></iframe>`);
  expect(r.removedImages).toBe(3);
  expect(r.html).toContain(PNG);
  expect(r.html).toContain('color:red');
  expect(r.html).not.toMatch(/script|onclick|https|position|svg|iframe|<a/);
  expect(cleanMailHtml('<span style="color:#fff">x</span>', { mode: 'paste' }).html).toBe('<span>x</span>');
});
it('converts to text and Markdown', () => {
  expect(htmlToPlain(textToHtml('a <b>\n\n  c'))).toBe('a <b>\n\n  c');
  const h = '<div>Bonjour <b>vous</b>,</div><ol><li>un</li><li>deux</li></ol><blockquote><div>cité</div></blockquote><a href="https://ex.fr/a">ici</a>';
  expect(htmlToPlain(h)).toBe('Bonjour vous,\n1. un\n2. deux\n> cité\nici (https://ex.fr/a)');
  expect(htmlToMarkdown(h)).toBe('Bonjour **vous**,\n\n1. un\n2. deux\n\n> cité\n\n[ici](https://ex.fr/a)');
  expect(htmlToPlain('<div>a <b>x<br>y</b></div>')).toBe('a x\ny');
});
it('checks links', () => {
  expect([safeUrl('exemple.fr/x'), safeUrl('a@b.fr'), safeUrl('javascript:alert(1)'), safeUrl('data:text/html,x')]).toEqual(['https://exemple.fr/x', 'mailto:a@b.fr', '', '']);
});
it('returns HTML, text and images apart, with the signature and the quote', () => {
  const ed = createRichMailEditor(host, { text: 'Salut', signatureHtml: `<b>Moi</b><img src="${PNG}">`, quote: { header: 'X a écrit :', html: '<p>avant</p><img src="https://t/p.gif">' } });
  const v = ed.getValue();
  expect(v.inlineImages).toHaveLength(1);
  expect(v.inlineImages[0]).toMatchObject({ mime: 'image/png', name: 'image1.png', base64: 'iVBORw0KGgo=', size: 8 });
  expect(v.html).toContain(`cid:${v.inlineImages[0].cid}`);
  expect(v.html).not.toMatch(/data:|data-|https:\/\/t/);
  expect(v.html).toContain('border-left:2px solid');
  expect(v.text).toBe('Salut\n\n-- \nMoi\n\nX a écrit :\n> avant');
  expect(ed.ownText()).toBe('Salut');
  expect(ed.getValue().inlineImages[0].cid).toBe(v.inlineImages[0].cid);
  const draft = ed.getDraft();
  ed.destroy();
  const again = createRichMailEditor(host, { html: draft.html });
  expect(again.ownText()).toBe('Salut');
  expect(again.getValue().inlineImages).toHaveLength(1);
});
it('switches to plain text and back without losing the formatting', () => {
  const ed = createRichMailEditor(host, { html: '<div>a <b>b</b></div>' });
  ed.setPlain(true);
  expect(ed.getValue()).toEqual({ html: '', text: 'a b', inlineImages: [] });
  ed.setPlain(false);
  expect(ed.getValue().html).toContain('<b>b</b>');
  ed.setPlain(true);
  host.querySelector('textarea')!.value = 'autre';
  ed.setPlain(false);
  expect(ed.getValue().text).toBe('autre');
});
it('pastes cleaned content and limits images', async () => {
  const toast = vi.fn();
  const ed = createRichMailEditor(host, { toast, maxImage: 50 });
  paste('<b>ok</b><img src="https://t/p.gif"><script>1</script>');
  expect(ed.getValue().text.trim()).toBe('ok');
  expect(toast).toHaveBeenCalledTimes(1);
  const png = (n: number) => new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, ...new Array(n).fill(0)])], { type: 'image/png' });
  expect(await ed.addImage(new Blob(['<svg/>'], { type: 'image/png' }))).toBe(false);
  expect(await ed.addImage(png(100))).toBe(false);
  expect(await ed.addImage(png(10), 'photo.png')).toBe(true);
  expect(ed.getValue().inlineImages[0].size).toBe(14);
  expect(ed.revision()).toBe(2);
});
