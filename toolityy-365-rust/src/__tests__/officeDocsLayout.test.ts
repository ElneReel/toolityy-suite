// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import DOMPurify from 'dompurify';
// @ts-expect-error -- UMD vendor bundle without .d.ts
import * as JSZipMod from '../../public/vendor/jszip.min.js';
import '../../public/modules/office-docs-layout.js';
import '../../public/modules/office-docs.js';

const w = window as any;
w.JSZip = (JSZipMod as any).default || (JSZipMod as any).JSZip;
w.DOMPurify = DOMPurify;
const io = w.t365DocxIo;
const L = w.t365DocsLayout;

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const toBytes = (b: Blob) => new Promise<Uint8Array>((res) => { const fr = new FileReader(); fr.onload = () => res(new Uint8Array(fr.result as ArrayBuffer)); fr.readAsArrayBuffer(b); });
const el = (html: string) => { const d = document.createElement('div'); d.innerHTML = html; return d; };
const BOOK = { body: true, font: 'EB Garamond', size: 11.5, line: 1.35, indent: 5, after: 0, justify: true, firstPlain: true, chapter: true, titles: 'elegant', accent: '1E3A8A' };

async function save(html: string, state: any, pkg?: any) {
  const page = typeof html === 'string' ? el(html) : html;
  const { blob } = await io.exportRealDocx('t', page, { state, pkg });
  const bytes = await toBytes(blob);
  const zip = await w.JSZip.loadAsync(bytes);
  for (const name of Object.keys(zip.files).filter((n) => /\.(xml|rels)$/.test(n))) {
    const doc = new DOMParser().parseFromString(await zip.file(name).async('string'), 'application/xml');
    expect(doc.getElementsByTagName('parsererror').length, name).toBe(0);
  }
  const read = async (n: string) => (zip.file(n) ? (await zip.file(n).async('string')) as string : '');
  return { bytes, zip, read, xml: await read('word/document.xml') };
}

describe('Amazon KDP figures', () => {
  it('uses the published inside margins and page limits', () => {
    expect([24, 150, 151, 300, 301, 500, 501, 700, 701, 828].map(L.gutterMin)).toEqual([0.375, 0.375, 0.5, 0.5, 0.625, 0.625, 0.75, 0.75, 0.875, 0.875]);
    expect(L.pageLimits(L.trimOf('6x9'), false, 'cream')).toEqual([24, 776]);
    expect(L.pageLimits(L.trimOf('6x9'), false, 'std')).toEqual([72, 600]);
    expect(L.pageLimits(L.trimOf('6x9'), true, 'bw')).toEqual([75, 550]);
    expect(L.pageLimits(L.trimOf('8.27x11.69'), false, 'std')).toEqual([0, 0]);
    expect(L.pageLimits(L.trimOf('5x8'), true, 'bw')).toEqual([0, 0]);
  });

  it('adds the bleed to the page: once in width, twice in height', () => {
    const a = L.kdpPage({ trim: '8.5x8.5', bleed: true, pages: 40 });
    expect([a.w, a.h]).toEqual([L.mm(8.625), L.mm(8.75)]);
    expect(a.o).toBeGreaterThanOrEqual(0.375 * 25.4);
  });

  it('computes the cover, with an even number of pages', () => {
    const s = L.coverSize({ trim: '6x9', ink: 'cream', pages: 199 });
    expect(s.spine).toBeCloseTo(0.5, 6);
    expect(s.w).toBeCloseTo(12.75, 6);
    expect(s.h).toBe(9.25);
    expect(L.coverSize({ trim: '6x9', ink: 'bw', pages: 78 }).text).toBe(false);
  });

  it('reports what Amazon would refuse', () => {
    const page = L.kdpPage({ trim: '6x9', ink: 'cream', pages: 100 });
    const seen = { pages: 400, images: [{ n: 2, dpi: 96 }], count: 2, full: true, small: 6, review: true, todo: true };
    expect(L.checkBook(page, seen).filter((r: any) => r.ok === false).length).toBe(6);
    expect(L.checkBook(page, { pages: 120, images: [], count: 0, full: false, small: 0, review: false, todo: false }).some((r: any) => r.ok === false)).toBe(false);
  });
});

describe('book written as .docx', () => {
  it('writes the size, mirrored margins, styles and chapters', async () => {
    const page = L.kdpPage({ trim: '6x9', ink: 'cream', pages: 200 });
    const { xml, read } = await save('<p>avant</p><div style="page-break-after:always;"></div><h1>Un</h1><p>premier</p><p>second</p><p style="text-align:center;">centré</p>', { page, book: BOOK, footer: '<p style="text-align:center;"><span data-pg="PAGE">#</span></p>' });
    expect(xml).toContain('<w:pgSz w:w="8640" w:h="12960"/>');
    expect(xml).toMatch(/<w:pgMar [^>]*w:left="900"/);
    expect(xml).toMatch(/<w:footerReference[\s\S]*<w:pgSz[\s\S]*<w:pgMar[\s\S]*<w:titlePg\/>/);
    expect(xml).not.toContain('<w:br w:type="page"/>'); // the title starts the page by itself
    expect(xml).toMatch(/ToolityyLivre1"\/><\/w:pPr><w:r><w:t[^>]*>premier/);
    expect(xml).toMatch(/ToolityyLivre"\/><\/w:pPr><w:r><w:t[^>]*>second/);
    expect(xml).not.toMatch(/ToolityyLivre1?"\/><w:jc/);
    expect(await read('word/settings.xml')).toContain('<w:mirrorMargins/>');
    const h1 = (await read('word/styles.xml')).match(/<w:style [^>]*w:styleId="Heading1"[\s\S]*?<\/w:style>/)![0];
    expect(h1).toContain('<w:pageBreakBefore/>');
    expect(h1).toContain('w:color="1E3A8A"');
    expect(h1).toContain('Playfair Display');
  });

  it('reads its own paper again and keeps it', async () => {
    const page = L.kdpPage({ trim: '5x8', pages: 100 });
    const a = await save('<h1>Un</h1><p>texte</p>', { page, book: BOOK });
    const r = await io.readRealDocx(a.bytes);
    expect(r.pkg.page.w).toBeCloseTo(127, 0);
    expect(r.pkg.page.mirror).toBe(true);
    const b = await save(r.html, { page, book: BOOK }, r.pkg);
    expect((await b.read('word/styles.xml')).match(/w:styleId="ToolityyLivre"/g)!.length).toBe(1);
    expect((await b.read('word/settings.xml')).match(/mirrorMargins/g)!.length).toBe(1);
  });

  it('keeps effects, letter spacing and a drop cap', async () => {
    const { xml, bytes } = await save('<p data-cap="3">Bonjour <span data-fx="gradient|1D4ED8|DB2777" style="letter-spacing:3pt">monde</span></p>', {});
    expect(xml).toContain('w:dropCap="drop"');
    expect(xml).toMatch(/<w:t[^>]*>B<\/w:t>[\s\S]*<w:t[^>]*>onjour /);
    expect(xml).toContain('<w:spacing w:val="60"/>');
    expect(xml).toContain('<w14:gradFill>');
    expect(xml).toMatch(/mc:Ignorable="[^"]*w14/);
    expect((await io.readRealDocx(bytes)).html).toContain('data-fx="gradient|1D4ED8|DB2777"');
  });

  it('places pictures beside the text and on a full page', async () => {
    const img = (more: string) => `<img src="data:image/png;base64,${PNG}" style="width:100px" ${more}>`;
    const page = L.kdpPage({ trim: '8.5x8.5', bleed: true, pages: 40 });
    const { xml, bytes } = await save(`<p>${img('data-fl="right" data-fr="round"')}texte</p><p data-full="1">${img('')}</p><p>fin</p>`, { page });
    expect(xml).toContain('<wp:align>right</wp:align>');
    expect(xml).toContain('prst="roundRect"');
    expect(xml).toContain(`<wp:extent cx="${Math.round(page.w * 36000)}" cy="${Math.round(page.h * 36000)}"/>`);
    expect(xml.match(/<w:br w:type="page"\/>/g)!.length).toBe(2);
    expect((await io.readRealDocx(bytes)).html).toContain('data-fl="right"');
  });

  it('writes the fonts of the application in the file', async () => {
    const st = document.createElement('style');
    st.id = 't365-dynamic-fonts';
    st.textContent = `@font-face{font-family:'EB Garamond';font-weight:400;font-style:normal;font-display:swap;src:url('data:font/ttf;base64,${btoa('\x00\x01\x00\x00' + 'x'.repeat(60))}') format('truetype');}\n`;
    document.head.appendChild(st);
    const { zip, read } = await save('<h1>Un</h1><p>a</p>', { page: L.kdpPage({}), book: { ...BOOK, titles: 'roman' } });
    const table = await read('word/fontTable.xml');
    const key = table.match(/<w:embedRegular r:id="[^"]+" w:fontKey="\{([^}]+)\}"/)![1].replace(/-/g, '');
    const file = Object.keys(zip.files).find((n) => n.endsWith('.odttf'))!;
    const data = (await zip.file(file).async('uint8array')) as Uint8Array;
    const mask = key.match(/../g)!.map((x) => parseInt(x, 16)).reverse();
    expect(Array.from(data.slice(0, 4), (b, i) => b ^ mask[i])).toEqual([0, 1, 0, 0]);
    expect(await read('word/settings.xml')).toContain('<w:embedTrueTypeFonts/>');
    expect(await read('[Content_Types].xml')).toContain('odttf');
    st.remove();
  });
});

describe('editor', () => {
  it('shows the menus and lays a new book out', async () => {
    const box = document.createElement('div');
    document.body.appendChild(box);
    const c = w.renderOfficeDocsTool(box, { $: (q: string) => box.querySelector(q), $$: (q: string) => Array.from(box.querySelectorAll(q)), incrementProcessed: () => {}, showToast: () => {}, downloadBlob: async () => {} });
    await new Promise((r) => setTimeout(r, 50));
    for (const a of ['paper', 'titles', 'booknew', 'bookfmt', 'bookcheck', 'bookcover', 'art', 'fx', 'cap', 'signs', 'fullimage']) expect(box.querySelector(`[data-od-act="${a}"]`), a).toBeTruthy();
    const api = c && c.applyBook ? c : Object.values(c || {}).find((x: any) => x && x.applyBook) as any;
    expect(api, 'applyBook').toBeTruthy();
    await api.applyBook({ start: 'roman', kdp: { trim: '5.5x8.5', ink: 'cream', pages: 200 }, book: BOOK, numbers: true });
    const ed = box.querySelector('.od-page') as HTMLElement;
    expect(ed.classList.contains('od-book')).toBe(true);
    expect(ed.querySelectorAll('h1').length).toBeGreaterThanOrEqual(4);
    expect((box.querySelector('#odCol') as HTMLElement).style.maxWidth).toBe('139.7mm');
    expect(box.querySelector('#odBookCss')!.textContent).toContain('EB Garamond');
    expect(api.checkBook().some((r: any) => /texte de modèle/.test(r.text))).toBe(true);
    box.remove();
  });
});
