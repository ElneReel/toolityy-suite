// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import DOMPurify from 'dompurify';
// @ts-expect-error -- UMD vendor bundle without .d.ts
import * as JSZipMod from '../../public/vendor/jszip.min.js';
import '../../public/modules/office-docs.js';

const w = window as any;
w.JSZip = (JSZipMod as any).default || (JSZipMod as any).JSZip;
w.DOMPurify = DOMPurify;
const io = w.t365DocxIo;

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const toBytes = (b: Blob) => new Promise<Uint8Array>((res) => {
  const fr = new FileReader();
  fr.onload = () => res(new Uint8Array(fr.result as ArrayBuffer));
  fr.readAsArrayBuffer(b);
});
const el = (html: string) => { const d = document.createElement('div'); d.innerHTML = html; return d; };
async function exportDocx(html: string, opts = {}) {
  const { blob, missing } = await io.exportRealDocx('t', el(html), opts);
  const bytes = await toBytes(blob);
  const zip = await w.JSZip.loadAsync(bytes);
  for (const name of Object.keys(zip.files).filter((n) => /\.(xml|rels)$/.test(n))) {
    const doc = new DOMParser().parseFromString(await zip.file(name).async('string'), 'application/xml');
    expect(doc.getElementsByTagName('parsererror').length, name).toBe(0);
  }
  return { bytes, missing, xml: (await zip.file('word/document.xml').async('string')) as string, zip };
}
const roundTrip = async (html: string) => el((await io.readRealDocx((await exportDocx(html)).bytes)).html);
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
async function docx(body: string, extra: Record<string, string> = {}) {
  const z = new w.JSZip();
  z.file('word/document.xml', `<w:document ${W} xmlns:r="r" xmlns:a="a" xmlns:mc="mc" xmlns:wps="wps"><w:body>${body}</w:body></w:document>`);
  for (const [k, v] of Object.entries(extra)) z.file(k, v);
  return z.generateAsync({ type: 'uint8array' });
}

describe('.docx export', () => {
  it('keeps formatting made with the toolbar', async () => {
    const { xml } = await exportDocx('<p>a <font color="#ff0000" size="5" face="Georgia, serif">rouge</font><span style="background-color: rgb(254, 240, 138);">jaune</span><u>s</u><sup>2</sup></p>');
    expect(xml).toContain('<w:rFonts w:ascii="Georgia" w:hAnsi="Georgia" w:cs="Georgia"/><w:color w:val="FF0000"/><w:sz w:val="36"/><w:szCs w:val="36"/>');
    expect(xml).toContain('w:fill="FEF08A"');
    expect(xml).toContain('<w:vertAlign w:val="superscript"/>');
  });

  it('puts every block in its own paragraph, even nested in div', async () => {
    const { xml } = await exportDocx('<div><h1>Titre</h1><p>un</p>\n  <div>deux<div>trois</div></div></div>');
    const texts = xml.split('<w:p>').slice(1).map((p) => p.replace(/<w:sectPr[\s\S]*/, '').replace(/<[^>]+>/g, ''));
    expect(texts).toEqual(['Titre', 'un', 'deux', 'trois']);
    expect(xml).toContain('<w:pStyle w:val="Heading1"/>');
  });

  it('includes images, and says when one is missing', async () => {
    const ok = await exportDocx(`<p>x<img src="data:image/png;base64,${PNG}" style="width:100px"></p>`);
    expect(ok.missing).toBe(0);
    expect(ok.xml).toContain('<wp:extent cx="952500" cy="952500"/>');
    expect(ok.zip.file('word/media/image1.png')).toBeTruthy();
    const ko = await exportDocx('<p><img src="https://exemple.fr/a.png" alt="logo"></p>');
    expect(ko.missing).toBe(1);
    expect(ko.xml).toContain('[Image non incluse : logo]');
  });

  it('removes characters that XML forbids', async () => {
    const { xml } = await exportDocx('<p>a\u0001\u000bb \ud83d\ude00 \ud800 &lt;&amp;</p>');
    expect(xml).toContain('ab \ud83d\ude00  &lt;&amp;'.replace('  ', ' ').slice(0, 5));
    expect(xml).not.toMatch(/[\u0000-\u0008\u000b]/);
  });

  it('writes merged cells and always ends a cell with a paragraph', async () => {
    const { xml } = await exportDocx('<table><tr><td rowspan="2" style="border:1px solid #000">a</td><td colspan="2">b</td></tr><tr><td>c</td><td><table><tr><td>in</td></tr></table></td></tr></table>');
    expect(xml).toContain('<w:gridSpan w:val="2"/>');
    expect(xml).toContain('<w:vMerge w:val="restart"/>');
    expect(xml).toContain('<w:vMerge/>');
    expect(xml).toMatch(/<\/w:tbl><w:p\/><\/w:tc>/);
    expect(xml).toMatch(/<\/w:tbl><w:p\/><w:sectPr>/);
  });
});

describe('.docx round trip', () => {
  it('keeps headings, styles, links, lists, tables and images', async () => {
    const d = await roundTrip(`<h2>Titre</h2><p style="text-align:center">un <strong>gras</strong> <em>ital</em> <a href="https://a.fr/?x=1&amp;y=2">lien</a></p>
      <ul><li>a<ul><li>b</li></ul></li><li>c</li></ul><ol><li>x</li><li>y</li></ol><ol start="4"><li>z</li></ol>
      <table><tbody><tr><td colspan="2" style="border:1px solid #000;background-color:#ff0000">fus</td></tr><tr><td rowspan="2">1</td><td>2</td></tr><tr><td>3</td></tr></tbody></table>
      <p><br></p><blockquote>cit</blockquote><p><img src="data:image/png;base64,${PNG}"></p>`);
    expect(d.querySelector('h2')!.textContent).toBe('Titre');
    expect(d.querySelector('p')!.style.textAlign).toBe('center');
    expect(d.querySelector('p')!.textContent).toBe('un gras ital lien');
    expect(d.querySelector('strong')!.textContent).toBe('gras');
    expect(d.querySelector('a')!.getAttribute('href')).toBe('https://a.fr/?x=1&y=2');
    expect(d.querySelectorAll('ul')).toHaveLength(2);
    expect(d.querySelector('ul ul li')!.textContent).toBe('b');
    expect(d.querySelectorAll('ol')).toHaveLength(2);
    expect(d.querySelectorAll('ol')[1].getAttribute('start')).toBe('4');
    const t = d.querySelector('table')!;
    expect(t.rows[0].cells[0].colSpan).toBe(2);
    expect(t.rows[0].cells[0].getAttribute('style')).toContain('background-color:#ff0000');
    expect(t.rows[1].cells[0].rowSpan).toBe(2);
    expect(t.textContent).toBe('fus123');
    expect(d.querySelector('blockquote')!.textContent).toBe('cit');
    expect(d.querySelector('img')!.getAttribute('src')).toBe(`data:image/png;base64,${PNG}`);
  });

  it('is stable: a second save gives the same document', async () => {
    const html = '<h1>T</h1><p>a <b>b</b> c</p><ul><li>x</li><li><p>y</p><p>suite</p></li></ul><table><tr><td style="border:1px solid #000">q</td></tr></table><p>fin</p>';
    const one = await exportDocx(html);
    const two = await exportDocx((await io.readRealDocx(one.bytes)).html);
    expect(two.xml.replace(/<w:rFonts[^>]*>/g, '').replace(/<w:rPr><\/w:rPr>/g, '')).toBe(one.xml);
  });
});

describe('.docx import', () => {
  it('shows what cannot be edited, and announces no loss', async () => {
    const bytes = await docx(
      '<w:p><w:r><w:t>texte</w:t><w:footnoteReference w:id="1"/></w:r><w:ins><w:r><w:t> ajout</w:t></w:r></w:ins><w:del><w:r><w:delText>retrait</w:delText></w:r></w:del></w:p>' +
      '<w:p><w:r><mc:AlternateContent><mc:Choice><w:drawing><wps:txbx><w:txbxContent><w:p><w:r><w:t>boite</w:t></w:r></w:p></w:txbxContent></wps:txbx></w:drawing></mc:Choice><mc:Fallback><w:pict><w:txbxContent><w:p><w:r><w:t>boite</w:t></w:r></w:p></w:txbxContent></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>',
      {
        'word/_rels/document.xml.rels': '<Relationships><Relationship Id="h" Type="x/header" Target="header1.xml"/></Relationships>',
        'word/header1.xml': `<w:hdr ${W}><w:p><w:r><w:t>Société</w:t></w:r></w:p></w:hdr>`
      });
    const r = await io.readRealDocx(bytes);
    const d = el(r.html);
    expect(d.querySelector('sup[data-fn="f1"]')!.getAttribute('contenteditable')).toBe('false');
    expect(d.querySelector('ins')!.textContent).toBe('ajout');
    expect(d.querySelector('del')!.textContent).toBe('retrait');
    expect(d.textContent!.match(/boite/g)).toHaveLength(1);
    expect(d.innerHTML).not.toContain('w:');
    expect(r.warnings).toEqual([]);
  });

  it('refuses damaged or protected files', async () => {
    await expect(io.readRealDocx(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1]))).rejects.toThrow('mot de passe');
    await expect(io.readRealDocx(await docx('<w:p>'))).rejects.toThrow('endommagé');
  });

  it('reads the text of an .rtf file', () => {
    expect(io.rtfToText('{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}\\f0 Caf\\\'e9 \\u8364?5\\par {\\b gras} fin\\par}')).toBe('Café €5\n\ngras fin');
  });

  it('exports tables and numbered lists to Markdown', () => {
    expect(io.htmlToMarkdown(el('<ol><li>a</li><li>b</li></ol><table><tr><th>x|</th><th>y</th></tr><tr><td>1</td><td>2</td></tr></table>')))
      .toBe('1. a\n2. b\n\n| x\\| | y |\n| --- | --- |\n| 1 | 2 |');
  });
});

describe('Unsaved work', () => {
  const KEY = 'toolityy_office_docs_v1';
  let toasts: string[];
  let downloadBlob: any;
  let extra: any;
  const mount = () => {
    document.body.innerHTML = '<div id="r"></div>';
    const root = document.getElementById('r')!;
    toasts = [];
    const ctrl = w.renderOfficeDocsTool(root, {
      $: (s: string) => root.querySelector(s), $$: (s: string) => Array.from(root.querySelectorAll(s)),
      showToast: (m: string) => toasts.push(m), downloadBlob, incrementProcessed: () => {}, ...extra
    });
    const editor = root.querySelector('#odEditor') as HTMLElement;
    const write = (html: string) => { editor.innerHTML = html; editor.dispatchEvent(new Event('input', { bubbles: true })); };
    return { ctrl, root, editor, write };
  };
  beforeEach(() => {
    localStorage.clear();
    downloadBlob = vi.fn(async () => true);
    extra = {};
    window.confirm = vi.fn(async () => false) as any;
    (document as any).execCommand = undefined;
  });

  it('is kept after a restart and protected from a template or another file', async () => {
    const a = mount();
    a.write('<p>mon texte</p>');
    a.ctrl.flush();
    const b = mount();
    expect(b.editor.textContent).toBe('mon texte');
    expect(b.ctrl.isDirty()).toBe(true);
    (b.root.querySelector('[data-od-tpl="letter"]') as HTMLElement).click();
    await new Promise((r) => setTimeout(r, 0));
    expect(await b.ctrl.importFile('x.txt', new TextEncoder().encode('autre'))).toBeNull();
    expect(b.editor.textContent).toBe('mon texte');
    expect(window.confirm).toHaveBeenCalledTimes(2);
  });

  it('stays unsaved when the save is cancelled, and becomes saved otherwise', async () => {
    const a = mount();
    a.write('<p>x</p>');
    downloadBlob.mockResolvedValue(false);
    expect(await a.ctrl.saveDocx()).toBe(false);
    expect(a.ctrl.isDirty()).toBe(true);
    downloadBlob.mockResolvedValue(true);
    expect(await a.ctrl.saveDocx()).toBe(true);
    expect(a.ctrl.isDirty()).toBe(false);
  });

  it('warns before saving a document whose content was reduced', async () => {
    const a = mount();
    a.ctrl.loadHtml('contrat', '<p>t</p>', { losses: ['images'], openedTitle: 'contrat' });
    expect(await a.ctrl.saveDocx()).toBe(false);
    expect(downloadBlob).not.toHaveBeenCalled();
    (window.confirm as any).mockResolvedValue(true);
    await a.ctrl.saveDocx();
    expect(downloadBlob.mock.calls[0][1]).toBe('contrat (copie).docx');
  });

  const saved = async (n = 0) => {
    const [blob, name] = downloadBlob.mock.calls[n];
    const zip = await w.JSZip.loadAsync(await toBytes(blob));
    return { name, zip, xml: (await zip.file('word/document.xml').async('string')) as string };
  };
  const PARA = '<w:p><w:pPr><w:keepLines/></w:pPr><w:r><w:t>un</w:t></w:r></w:p>';
  const type = (a: any, from: string, to: string) => {
    const walker = document.createTreeWalker(a.editor, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.nodeValue === from) { n.nodeValue = to; break; }
    a.editor.dispatchEvent(new Event('input', { bubbles: true }));
  };

  it('keeps the opened file with the draft, so that a restart loses nothing', async () => {
    const a = mount();
    await a.ctrl.importFile('contrat.docx', await docx(`${PARA}<w:p><w:r><w:object/></w:r><w:r><w:t>deux</w:t></w:r></w:p>`, { 'word/theme/x.xml': '<x/>' }));
    type(a, 'deux', 'DEUX');
    a.ctrl.flush();
    const b = mount();
    await b.ctrl.saveDocx();
    const s = await saved();
    expect(s.name).toBe('contrat.docx');
    expect(s.xml).toContain(`${PARA}<w:p><w:r><w:object/></w:r>`);
    expect(s.xml).toContain('DEUX');
    expect(s.zip.file('word/theme/x.xml')).toBeTruthy();
  });

  it('says so when the opened file cannot be kept with the draft', async () => {
    const real = Storage.prototype.setItem;
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k, v) { if (k.includes('pkg')) throw new Error('quota'); real.call(this, k, v); });
    const a = mount();
    await a.ctrl.importFile('c.docx', await docx(PARA));
    await new Promise((r) => setTimeout(r, 0));
    expect(toasts.join()).toContain('n’a pas pu être gardé');
    const b = mount();
    await b.ctrl.ready;
    expect(toasts.join()).toContain('sans son fichier d’origine');
    expect(await b.ctrl.saveDocx()).toBe(false);
    spy.mockRestore();
  });

  it('asks before removing a signature, only when the document changed', async () => {
    const a = mount();
    await a.ctrl.importFile('s.docm', await docx(PARA, { '_xmlsignatures/sig1.xml': '<s/>', '[Content_Types].xml': '<Types><Override PartName="/word/document.xml" ContentType="application/vnd.ms-word.document.macroEnabled.main+xml"/></Types>' }));
    expect(await a.ctrl.saveDocx()).toBe(true);
    expect((await saved()).name).toBe('s.docm');
    type(a, 'un', 'UN');
    expect(await a.ctrl.saveDocx()).toBe(false);
    expect((window.confirm as any).mock.calls[0][0]).toContain('signature');
    a.ctrl.flush();
  });

  it('adds a comment, a note, a header and a table of contents from the menus', async () => {
    localStorage.setItem('toolityy_office_author', 'Moi');
    const a = mount();
    a.write('<h1>Titre</h1><p>corps</p>');
    const act = (n: string) => (a.root.querySelector(`[data-od-act="${n}"]`) as HTMLElement).click();
    const wait = () => new Promise((r) => setTimeout(r, 5));
    const ok = () => (a.root.querySelector('.od-foot .btn-primary') as HTMLElement).click();
    act('comment'); await wait();
    a.root.querySelector('textarea')!.value = 'à voir';
    ok(); await wait();
    act('note'); await wait();
    const note = a.root.querySelector('[data-note]') as HTMLElement;
    note.innerHTML = '<p>ma note</p>';
    note.dispatchEvent(new Event('input'));
    act('hf'); await wait();
    (a.root.querySelector('.od-box .od-rich') as HTMLElement).innerHTML = '<p>Société</p>';
    ok(); await wait();
    act('toc');
    act('landscape');
    act('review'); act('review');
    expect(a.root.querySelector('#odReviewList')!.textContent).toContain('à voir');
    expect(await a.ctrl.saveDocx()).toBe(true);
    const s = await saved();
    const r = await io.readRealDocx(await toBytes(downloadBlob.mock.calls[0][0]));
    expect(r.pkg.comments).toMatchObject([{ author: 'Moi', text: 'à voir' }]);
    expect((await r.pkg.container('f1')).html).toContain('ma note');
    expect(r.pkg.hf.map((h: any) => h.kind)).toEqual(['header']);
    expect((await r.pkg.container('h0')).html).toContain('Société');
    expect(r.pkg.landscape).toBe(true);
    expect(s.xml).toContain('TOC \\o');
  });

  it('makes a mail merge from a list', async () => {
    const a = mount();
    a.write('<p>Bonjour {{Nom}}</p>');
    await a.ctrl.loadMerge('l.csv', new TextEncoder().encode('Nom\nLéa\nTom\n'));
    expect(await a.ctrl.makeMerge()).toBe(true);
    const s = await saved();
    expect(s.name).toMatch(/-publipostage\.docx$/);
    expect(s.xml).toMatch(/Bonjour Léa.*w:type="page".*Bonjour Tom/);
    expect(a.editor.textContent).toContain('{{Nom}}');
    a.ctrl.flush();
  });

  it('keeps the previous document when the new one cannot be read', async () => {
    const a = mount();
    const before = a.editor.innerHTML;
    await a.ctrl.importFile('casse.docx', new Uint8Array([1, 2, 3]));
    expect(a.editor.innerHTML).toBe(before);
    expect((a.root.querySelector('#odDocTitle') as HTMLInputElement).value).not.toBe('casse');
    expect(toasts[0]).toContain('Impossible');
  });

  it('uses the application folder, or says so, when the draft is too big', async () => {
    const real = Storage.prototype.setItem;
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k, v) {
      if (v.length > 300) throw new Error('quota');
      real.call(this, k, v);
    });
    const big = `<p>${'x'.repeat(400)}</p>`;
    let stored: any;
    extra = { storeDraft: async (_: string, d: any) => { stored = d; }, readDraft: async () => stored };
    const a = mount();
    a.write(big);
    a.ctrl.flush();
    await new Promise((r) => setTimeout(r, 0));
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ inStore: true });
    const b = mount();
    await b.ctrl.ready;
    expect(b.editor.innerHTML).toBe(big);
    extra = {};
    const c = mount();
    c.write(big);
    c.ctrl.flush();
    await new Promise((r) => setTimeout(r, 0));
    expect(c.root.querySelector('#odSaveState')!.textContent).toContain('non sauvegardé');
    spy.mockRestore();
  });

  it('cleans an imported web page and reads old encodings', async () => {
    const a = mount();
    await a.ctrl.importFile('p.html', new TextEncoder().encode('<p onclick="x()">ok<script>1</script><img src=x onerror=y></p>'));
    expect(a.editor.innerHTML).toBe('<p>ok<img src="x"></p>');
    await a.ctrl.importFile('n.txt', new Uint8Array([0x63, 0x61, 0x66, 0xe9, 13, 10, 13, 10, 0x62]));
    expect(a.editor.innerHTML).toBe('<p>café</p><p>b</p>');
  });

  it('replaces every occurrence', () => {
    const a = mount();
    a.write('<p>aa b aa</p><p>aa</p>');
    (a.root.querySelector('#odFindInput') as HTMLInputElement).value = 'aa';
    (a.root.querySelector('#odReplaceInput') as HTMLInputElement).value = 'aab';
    (a.root.querySelector('#odReplaceAllBtn') as HTMLElement).click();
    expect(a.editor.textContent).toBe('aab b aabaab');
    expect(toasts[0]).toContain('3 occurrence');
  });
});
