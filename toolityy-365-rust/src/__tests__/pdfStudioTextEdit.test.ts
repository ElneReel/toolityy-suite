// @vitest-environment jsdom
// Text replaced inside the PDF: checks what the saved file holds, not pixels.
import { describe, it, expect, beforeAll } from 'vitest';
// @ts-expect-error the project has no Node type definitions
import { readFileSync } from 'node:fs';

const read = (p: string) => readFileSync(`public/${p}`, 'utf8') as string;
const W = window as any;
const latin1 = (b: Uint8Array) => new TextDecoder('latin1').decode(b);
let L: any, T: any, dropUnreachable: any;

beforeAll(async () => {
  const umd = (file: string) => { const m: any = { exports: {} }; new Function('module', 'exports', read(file))(m, m.exports); return m.exports; };
  L = W.PDFLib = umd('vendor/pdf-lib.min.js');
  (globalThis as any).pdfjsWorker = umd('vendor/pdf.worker.min.js');
  W.pdfjsLib = umd('vendor/pdf.min.js');
  new Function(read('modules/pdf-text-edit.js'))();
  new Function(read('modules/pdf-sign-ui.js'))();
  T = W.ToolityyPdfText;
  // The studio drops what is no longer used before it saves: same function here.
  const studio = read('modules/pdf-studio.js').replace(/\r/g, '');
  const at = studio.indexOf('function dropUnreachable');
  dropUnreachable = new Function('return ' + studio.slice(at, studio.indexOf('\n  }\n', at) + 4))();
  await T.prepare();
});

const N = (s: string) => L.PDFName.of(s);
/** One 400x600 page with raw operators. */
async function raw(content: string, opt: (doc: any, page: any, res: any) => void = () => {}) {
  const doc = await L.PDFDocument.create();
  const page = doc.addPage([400, 600]);
  const c = doc.context;
  const helv = c.register(c.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' }));
  const res = c.obj({ Font: { F1: helv } });
  page.node.set(N('Resources'), res);
  page.node.set(N('Contents'), c.register(c.stream(content)));
  opt(doc, page, res);
  return (await L.PDFDocument.load(await doc.save(), { updateMetadata: false }));
}
const lines = (doc: any) => T.analyzePage(doc, doc.getPage(0)).lines;
async function edit(doc: any, find: string, change: any) {
  const all = lines(doc);
  const line = all.findIndex((l: any) => l.text.includes(find));
  if (line < 0) throw new Error('not found in ' + JSON.stringify(all.map((l: any) => l.text)));
  const res = T.applyEdit(doc, 0, { line, old: all[line].text, ...change, text: change.text });
  dropUnreachable(doc.context);
  const bytes = await doc.save({ updateFieldAppearances: false });
  return { res, bytes, ...(await look(bytes)) };
}
async function look(bytes: Uint8Array) {
  const doc = await L.PDFDocument.load(bytes, { updateMetadata: false });
  let dump = '';
  for (const [, o] of doc.context.enumerateIndirectObjects()) {
    dump += o.toString() + '\n';
    if (o instanceof L.PDFRawStream) { try { dump += latin1(L.decodePDFRawStream(o).decode()) + '\n'; } catch { /* binary */ } }
  }
  const flat = (hex: string) => latin1(Uint8Array.from(hex.replace(/\s/g, '').match(/../g) || [], (h) => parseInt(h, 16))).replace(/\0|þÿ/g, '');
  // Hexadecimal strings, also when one word is cut into several of them.
  dump += dump.replace(/<([0-9A-F\s]+)>/gi, (_, h) => flat(h)).replace(/\)\s*-?[\d.]*\s*\(/g, '');
  const pdf = await W.pdfjsLib.getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
  const items = (await (await pdf.getPage(1)).getTextContent()).items.filter((i: any) => i.str.trim());
  return { dump, items, text: items.map((i: any) => i.str).join(' ') };
}

describe('real text replacement', () => {
  it('replaces the text and leaves the rest of the page where it was', async () => {
    const doc = await raw('BT /F1 20 Tf 50 500 Td (Bonjour DUPONT) Tj 0 -40 Td (Autre ligne) Tj ET');
    const r = await edit(doc, 'DUPONT', { text: 'Bonjour Martin' });
    expect(r.res.fallback).toBeFalsy();
    expect(r.dump).not.toContain('DUPONT');
    expect(r.text).toContain('Martin');
    expect(r.text).not.toContain('DUPONT');
    const other = r.items.find((i: any) => i.str.includes('Autre'));
    expect([other.transform[4], other.transform[5]]).toEqual([50, 460]);
  });

  it('handles a word cut over several operators and TJ arrays', async () => {
    const doc = await raw("BT /F1 20 Tf 22 TL 50 500 Td [(Mon) -20 (sieur DU)] TJ (PO) Tj (NT) Tj (suite) ' ET");
    const r = await edit(doc, 'DUPONT', { text: 'Monsieur Roy' });
    expect(r.dump).not.toMatch(/DU|\(PO\)|\(NT\)/);
    expect(r.text.replace(/\s/g, '')).toBe('MonsieurRoysuite');
    expect(r.items.find((i: any) => i.str.includes('suite')).transform[5]).toBe(478);
  });

  it('removes hidden copies: ActualText and page thumbnails data', async () => {
    const doc = await raw('/Span <</ActualText (DUPONT)>> BDC BT /F1 20 Tf 50 500 Td (DUPONT) Tj ET EMC');
    const r = await edit(doc, 'DUPONT', { text: 'Roy' });
    expect(r.dump).not.toContain('DUPONT');
    expect(r.text).toBe('Roy');
  });

  it('uses the glyph codes of a Type0 font, and a standard font when a letter is missing', async () => {
    const cid = (doc: any, _p: any, res: any) => {
      const c = doc.context;
      const letters = 'DUPONTRY';
      const map = [...letters].map((ch, i) => `<${(i + 1).toString(16).padStart(4, '0')}> <${ch.charCodeAt(0).toString(16).padStart(4, '0')}>`).join('\n');
      const uni = c.register(c.stream(`/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /X def /CMapType 2 def\n1 begincodespacerange <0000> <ffff> endcodespacerange\n${letters.length} beginbfchar\n${map}\nendbfchar endcmap end end`));
      const desc = c.register(c.obj({ Type: 'Font', Subtype: 'CIDFontType2', BaseFont: 'ABCDEF+Demo', CIDToGIDMap: 'Identity', DW: 600, FontDescriptor: { Type: 'FontDescriptor', FontName: 'ABCDEF+Demo', Flags: 32, FontBBox: [0, 0, 600, 800], ItalicAngle: 0, Ascent: 800, Descent: 0, CapHeight: 700, StemV: 80 }, CIDSystemInfo: { Registry: L.PDFString.of('Adobe'), Ordering: L.PDFString.of('Identity'), Supplement: 0 } }));
      res.lookup(N('Font')).set(N('F2'), c.register(c.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: 'ABCDEF+Demo', Encoding: 'Identity-H', DescendantFonts: [desc], ToUnicode: uni })));
    };
    const src = 'BT /F2 20 Tf 50 500 Td <000100020003000400050006> Tj ET';
    const same = await edit(await raw(src, cid), 'DUPONT', { text: 'TROY' });
    expect(same.res.fallback).toBeFalsy();
    expect(same.text).toBe('TROY');
    expect(same.dump).not.toContain('000100020003');
    const other = await edit(await raw(src, cid), 'DUPONT', { text: 'Élodie' });
    expect(other.res.fallback).toBeTruthy();
    expect(other.text).toBe('Élodie');
    expect(other.dump).not.toContain('000100020003');
    expect(other.items[0].transform.slice(4)).toEqual([50, 500]);
  });

  it('works in a form, also when another page uses the same one', async () => {
    const doc = await raw('q 1 0 0 1 20 30 cm /X1 Do Q', (d, p, res) => {
      const c = d.context;
      const form = c.register(c.stream('BT /F1 20 Tf 50 400 Td (DUPONT) Tj ET', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 400, 600], Resources: { Font: res.lookup(N('Font')) } }));
      res.set(N('XObject'), c.obj({ X1: form }));
      const q = d.addPage([400, 600]);
      q.node.set(N('Resources'), res);
      q.node.set(N('Contents'), p.node.get(N('Contents')));
    });
    const r = await edit(doc, 'DUPONT', { text: 'Roy' });
    expect(r.text).toBe('Roy');
    expect(r.items[0].transform.slice(4)).toEqual([70, 430]);
    const pdf = await W.pdfjsLib.getDocument({ data: r.bytes.slice(), verbosity: 0 }).promise;
    expect((await (await pdf.getPage(2)).getTextContent()).items[0].str).toBe('DUPONT');
  });

  it('moves, resizes, recolours and deletes, on turned text too', async () => {
    const src = 'BT /F1 20 Tf 0 1 -1 0 100 200 Tm (Tourne) Tj ET BT /F1 12 Tf 50 500 Td (Fixe) Tj ET';
    let r = await edit(await raw(src), 'Tourne', { dx: 15, dy: -30 });
    let it0 = r.items.find((i: any) => i.str === 'Tourne');
    expect(it0.transform[4]).toBeCloseTo(115, 1);
    expect(it0.transform[5]).toBeCloseTo(170, 1);
    r = await edit(await raw(src), 'Tourne', { size: 30, color: [1, 0, 0] });
    it0 = r.items.find((i: any) => i.str === 'Tourne');
    expect(it0.height).toBeCloseTo(30, 1);
    expect(r.dump).toMatch(/1 0 0 rg/);
    r = await edit(await raw(src), 'Tourne', { text: '' });
    expect(r.text).toBe('Fixe');
    expect(r.dump).not.toContain('Tourne');
    expect(r.items[0].transform.slice(4)).toEqual([50, 500]);
  });

  it('gives the same file when the edits are played again (undo)', async () => {
    const src = 'BT /F1 20 Tf 50 500 Td (Bonjour DUPONT) Tj ET';
    const e = { line: 0, old: 'Bonjour DUPONT', text: 'Bonjour Élodie' } as any;
    const a = await raw(src), b = await raw(src);
    T.applyEdit(a, 0, e);
    T.applyEdit(b, 0, e);
    dropUnreachable(a.context);
    dropUnreachable(b.context);
    const [x, y] = [await look(await a.save()), await look(await b.save())];
    expect(x.text).toBe(y.text);
    expect(x.dump).not.toContain('DUPONT');
  });
});

describe('signature report', () => {
  it('says plainly what is and is not checked', () => {
    const d = (o: any) => W.ToolityyPdfSign.describe({ signer: 'Zoé', issuer: 'Zoé', selfSigned: true, date: '', ...o }).join('\n');
    expect(d({ status: 'valide', after: 'aucune' })).toMatch(/^✓ Signature intacte[\s\S]*garantie par personne/);
    expect(d({ status: 'valide', after: 'modifie' })).toMatch(/modifié après/);
    expect(d({ status: 'alteree', after: 'aucune', detail: 'x' })).toMatch(/^✕/);
  });
});
