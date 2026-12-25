// @vitest-environment jsdom
// Drives the real PDF studio UI with the vendored pdf-lib / pdf.js and checks the
// produced files. jsdom has no canvas: drawing is recorded by a small stub, so
// pixels are NOT checked here, only what is drawn, where, and what the PDF holds.
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
// @ts-expect-error the project has no Node type definitions
import { readFileSync } from 'node:fs';

const read = (p: string) => readFileSync(`public/${p}`, 'utf8') as string;
const latin1 = (b: Uint8Array) => new TextDecoder('latin1').decode(b);
const W = window as any;
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

// ---- canvas stub: records fillRect / fillText with the active transform ----
type M = [number, number, number, number, number, number];
const mul = (a: M, b: M): M => [
  a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3],
  a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]
];
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const JPG = '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';
type Op = { op: string; args: any[]; m: M; style: any; alpha: number };
const encoded: { type: string; w: number; h: number; log: Op[] }[] = [];

function makeCtx(canvas: any) {
  const st = { m: [1, 0, 0, 1, 0, 0] as M, stack: [] as any[] };
  const ctx: any = {
    canvas, log: [] as Op[], font: '10px x', fillStyle: '#000', globalAlpha: 1,
    save() { st.stack.push([st.m, ctx.globalAlpha, ctx.font]); },
    restore() { const s = st.stack.pop(); if (s) [st.m, ctx.globalAlpha, ctx.font] = s; },
    translate(x: number, y: number) { st.m = mul(st.m, [1, 0, 0, 1, x, y]); },
    rotate(a: number) { st.m = mul(st.m, [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0]); },
    measureText: (s: string) => ({ width: String(s).length * parseFloat(/([\d.]+)px/.exec(ctx.font)![1]) * 0.5 }),
    getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4).fill(ctx.log.length ? 255 : 0) }),
    drawImage(src: any, x: number, y: number, w?: number, h?: number) {
      if (!src?.__ctx) return;
      const k: M = [(w ?? src.width) / src.width, 0, 0, (h ?? src.height) / src.height, x, y];
      for (const o of src.__ctx.log) ctx.log.push({ ...o, m: mul(mul(st.m, k), o.m) });
    }
  };
  for (const op of ['fillRect', 'fillText']) {
    ctx[op] = (...args: any[]) => ctx.log.push({ op, args, m: st.m, style: ctx.fillStyle, alpha: ctx.globalAlpha });
  }
  return new Proxy(ctx, { get: (t, k) => (k in t ? t[k] : () => undefined) });
}
/** Device-space box of a recorded fillRect, as fractions of a w x h canvas. */
function boxOf(o: Op, w: number, h: number) {
  const [x, y, rw, rh] = o.args;
  const pts = [[x, y], [x + rw, y], [x, y + rh], [x + rw, y + rh]].map(([a, b]) => [o.m[0] * a + o.m[2] * b + o.m[4], o.m[1] * a + o.m[3] * b + o.m[5]]);
  const xs = pts.map((p) => p[0] / w), ys = pts.map((p) => p[1] / h);
  return { x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys) };
}

let L: any;
let root: HTMLElement;
let toasts: string[];
let saved: { name: string; bytes: Uint8Array }[];
let renders: any[];
let saveResult: boolean | undefined;
const $ = (s: string) => root.querySelector(s) as any;

beforeAll(() => {
  const umd = (file: string) => { const m: any = { exports: {} }; new Function('module', 'exports', read(file))(m, m.exports); return m.exports; };
  L = W.PDFLib = umd('vendor/pdf-lib.min.js');
  (globalThis as any).pdfjsWorker = umd('vendor/pdf.worker.min.js');
  const pdfjs = umd('vendor/pdf.min.js');
  W.JSZip = umd('vendor/jszip.min.js');
  W.pdfjsLib = {
    ...pdfjs, Util: pdfjs.Util, OPS: pdfjs.OPS, GlobalWorkerOptions: pdfjs.GlobalWorkerOptions,
    getDocument(o: any) {
      const task = pdfjs.getDocument({ ...o, verbosity: 0 });
      const promise = task.promise.then((doc: any) => {
        const getPage = doc.getPage.bind(doc);
        doc.getPage = async (n: number) => {
          const pg = await getPage(n);
          pg.render = (r: any) => { renders.push({ page: n, ...r }); return { promise: Promise.resolve(), cancel() {} }; };
          return pg;
        };
        return doc;
      });
      return { promise, set onProgress(_f: any) {} };
    }
  };
  HTMLCanvasElement.prototype.getContext = function (this: any) { return (this.__ctx ||= makeCtx(this)); } as any;
  HTMLCanvasElement.prototype.toDataURL = function (this: any, type = 'image/png') {
    encoded.push({ type, w: this.width, h: this.height, log: [...this.getContext('2d').log] });
    return `data:${type};base64,${type === 'image/jpeg' ? JPG : PNG}`;
  };
  HTMLCanvasElement.prototype.toBlob = function (this: any, cb: any, type = 'image/png') {
    encoded.push({ type, w: this.width, h: this.height, log: [...this.getContext('2d').log] });
    cb(new Blob([Uint8Array.from(atob(PNG), (c) => c.charCodeAt(0))], { type }));
  };
  new Function(read('modules/pdf-text-edit.js'))();
  new Function(read('modules/pdf-sign-ui.js'))();
  new Function(read('modules/pdf-studio.js'))();
});

beforeEach(() => {
  toasts = []; saved = []; renders = []; encoded.length = 0; saveResult = true;
  localStorage.clear();
  document.body.innerHTML = '<section id="v" class="t365-view active"></section>';
  root = document.getElementById('v')!;
  // Asynchronous, like the one the desktop app installs.
  W.confirm = vi.fn(async () => true);
  W.prompt = vi.fn(() => null);
  W.renderPdfStudioPro(root, {
    $: (s: string) => root.querySelector(s) || document.querySelector(s),
    $$: (s: string) => Array.from(root.querySelectorAll(s)),
    showToast: (m: string) => toasts.push(m),
    downloadBlob: async (b: Blob, name: string) => {
      if (saveResult === false) return false;
      const buf: ArrayBuffer = await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result as ArrayBuffer); fr.readAsArrayBuffer(b); });
      saved.push({ name, bytes: new Uint8Array(buf) });
      return saveResult;
    },
    incrementProcessed: () => {},
    bindDropzone: (_z: any, input: any, cb: any) => { input.__open = cb; }
  });
});

const fileOf = (bytes: Uint8Array, name = 'doc.pdf', type = 'application/pdf') =>
  ({ name, type, size: bytes.length, arrayBuffer: async () => bytes.slice().buffer, text: async () => new TextDecoder().decode(bytes) });
const open = (bytes: Uint8Array, name?: string) => $('#psInput').__open([fileOf(bytes, name)]);
async function append(bytes: Uint8Array) {
  const inp = $('#psAppendPdfInput');
  Object.defineProperty(inp, 'files', { value: [fileOf(bytes, 'b.pdf')], configurable: true });
  inp.dispatchEvent(new Event('change'));
  await until(() => toasts.some((t) => /ajoutée/.test(t)));
}
async function until(fn: () => any, ms = 8000) {
  const end = Date.now() + ms;
  while (!fn()) { if (Date.now() > end) throw new Error('timeout; toasts=' + JSON.stringify(toasts)); await tick(5); }
}
async function exportAs(fmt = 'pdf') {
  const n = saved.length;
  $('#psExportFormat').value = fmt;
  $('#psExportPdfBtn').click();
  await until(() => !$('#psExportPdfBtn').disabled);
  return saved.length > n ? saved[saved.length - 1] : null;
}
async function split(range: string, btn = '#psSplitBtn') {
  const n = saved.length;
  $('#psSplitRange').value = range;
  $(btn).click();
  await until(() => !$(btn).disabled);
  return saved.length > n ? saved[saved.length - 1] : null;
}
async function redact(word: string) {
  const n = toasts.length;
  $('#psRedactQuery').value = word;
  $('#psRedactWordBtn').click();
  await until(() => toasts.length > n);
}
/** Everything a reader could dig out: decoded streams + every object as text. */
async function dump(bytes: Uint8Array) {
  const doc = await L.PDFDocument.load(bytes, { updateMetadata: false });
  let out = '';
  for (const [, o] of doc.context.enumerateIndirectObjects()) {
    out += o.toString().slice(0, 20000) + '\n';
    if (o instanceof L.PDFRawStream) { try { out += latin1(L.decodePDFRawStream(o).decode()) + '\n'; } catch { /* image */ } }
  }
  // pdf-lib writes text as hex strings
  return out + out.replace(/<([0-9A-F\s]+)>/gi, (_, h) => latin1(Uint8Array.from(h.replace(/\s/g, '').match(/../g) || [], (x: any) => parseInt(x, 16))).replace(/\0|þÿ/g, ''));
}
async function pdfText(bytes: Uint8Array) {
  const doc = await W.pdfjsLib.getDocument({ data: bytes.slice() }).promise;
  const out: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) out.push((await (await doc.getPage(i)).getTextContent()).items.map((x: any) => x.str).join(' '));
  return out;
}

async function textPdf(pagesText: string[], opt: (doc: any, pages: any[]) => void | Promise<void> = () => {}) {
  const doc = await L.PDFDocument.create();
  const font = await doc.embedFont(L.StandardFonts.Helvetica);
  const pgs = pagesText.map((t) => { const p = doc.addPage([400, 600]); p.drawText(t, { x: 50, y: 500, size: 20, font }); return p; });
  await opt(doc, pgs);
  return doc.save() as Promise<Uint8Array>;
}
function gotoLink(doc: any, from: any, dest: any) {
  const ref = doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [10, 10, 60, 30], Dest: dest }));
  from.node.set(L.PDFName.of('Annots'), doc.context.obj([ref]));
}

describe('redaction', () => {
  it('leaves no trace of a redacted page, even when another page links to it', async () => {
    await open(await textPdf(['Sommaire', 'SECRETDUPONT'], (doc, [a, b]) => gotoLink(doc, a, [b.ref, 'Fit'])));
    await redact('secretdupont');
    const all = await dump((await exportAs())!.bytes);
    expect(all).toContain('Sommaire');
    expect(all).not.toContain('SECRETDUPONT');
  });

  it('drops images only used by the redacted page from shared resources', async () => {
    const bytes = await textPdf(['Public', 'SECRET'], async (doc, [a, b]) => {
      const img = await doc.embedPng(PNG);
      b.drawImage(img, { x: 0, y: 0, width: 50, height: 50 });
      await doc.flush();
      a.node.set(L.PDFName.of('Resources'), b.node.Resources()); // one dict for all pages
    });
    await open(bytes);
    await redact('secret');
    const doc = await L.PDFDocument.load((await exportAs())!.bytes);
    expect(doc.getPage(0).node.Resources().lookup(L.PDFName.of('XObject')).keys()).toHaveLength(0);
  });

  it('is also applied to extracted pages and to text exports', async () => {
    await open(await textPdf(['SECRETDUPONT', 'Libre']));
    await redact('secretdupont');
    expect(await dump((await split('1-2'))!.bytes)).not.toContain('SECRETDUPONT');
    for (const fmt of ['txt', 'csv', 'html', 'rtf']) {
      const txt = new TextDecoder().decode((await exportAs(fmt))!.bytes);
      expect(txt, fmt).not.toContain('SECRETDUPONT');
      expect(txt, fmt).toContain('Libre');
    }
    const zip = await W.JSZip.loadAsync((await exportAs('docx'))!.bytes);
    expect(await zip.file('word/document.xml').async('string')).not.toContain('SECRETDUPONT');
  });

  it('finds a word cut into several runs and covers it on a page turned sideways', async () => {
    const bytes = await textPdf([''], async (doc, [p]) => {
      const font = await doc.embedFont(L.StandardFonts.Helvetica);
      p.drawText('Du', { x: 50, y: 500, size: 20, font });
      p.drawText('pont', { x: 50 + font.widthOfTextAtSize('Du', 20), y: 500, size: 20, font, color: L.rgb(1, 0, 0) });
      p.setRotation(L.degrees(90));
    });
    await open(bytes);
    await redact('dupont');
    await exportAs();
    const jpg = encoded.find((e) => e.type === 'image/jpeg')!;
    // Page turned clockwise: text at 50..110 from the left, 100 from the top,
    // now runs downwards near the right edge.
    expect(jpg.w / jpg.h).toBeCloseTo(600 / 400, 1);
    const black = jpg.log.filter((o) => o.op === 'fillRect' && o.style === '#05080c').map((o) => boxOf(o, jpg.w, jpg.h));
    expect(Math.min(...black.map((b) => b.x1))).toBeLessThan(1 - 100 / 600);
    expect(Math.max(...black.map((b) => b.x2))).toBeGreaterThan(1 - 85 / 600);
    expect(Math.min(...black.map((b) => b.y1))).toBeLessThanOrEqual(50 / 400);
    expect(Math.max(...black.map((b) => b.y2))).toBeGreaterThan(108 / 400);
  });

  it('follows the text when the page is rotated afterwards, and stays opaque', async () => {
    await open(await textPdf(['SECRET']));
    $('#psOpacity').value = '20';
    $('#psOpacity').dispatchEvent(new Event('input'));
    await redact('secret');
    $('[data-menu-act="rotate-page"]').click();
    await tick(50);
    await exportAs();
    const jpg = encoded.filter((e) => e.type === 'image/jpeg').pop()!;
    const o = jpg.log.find((x) => x.style === '#05080c')!;
    const b = boxOf(o, jpg.w, jpg.h);
    expect(o.alpha).toBe(1);
    expect(b.x1).toBeLessThan(1 - 100 / 600);
    expect(b.x2).toBeGreaterThan(1 - 86 / 600);
    expect(b.y1).toBeLessThan(50 / 400);
    expect(b.y2).toBeGreaterThan(130 / 400);
  });

  it('stays aligned when the export changes the paper size', async () => {
    await open(await textPdf(['SECRET']));
    await redact('secret');
    $('#psPageFormat').value = 'a4-land';
    const doc = await L.PDFDocument.load((await exportAs())!.bytes);
    expect(doc.getPage(0).getWidth()).toBeCloseTo(841.89, 1);
    const jpg = encoded.find((e) => e.type === 'image/jpeg')!;
    const b = boxOf(jpg.log.find((x) => x.style === '#05080c')!, jpg.w, jpg.h);
    const s = 595.28 / 600, left = (841.89 - 400 * s) / 2; // content is centred
    expect(b.x1).toBeCloseTo((left + 50 * s) / 841.89, 1);
    expect(b.x1).toBeLessThan((left + 50 * s) / 841.89);
    expect(b.y2).toBeGreaterThan(100 / 600);
  });

  it('warns when redactions are not flattened', async () => {
    await open(await textPdf(['SECRET']));
    $('#psFlattenRedacted').checked = false;
    await redact('secret');
    expect(toasts.pop()).toMatch(/récupérable/);
    await exportAs();
    expect(toasts.pop()).toMatch(/récupérable/);
  });
});

describe('forms', () => {
  const formPdf = (doc: any, [p, p2]: any[]) => {
    const f = doc.getForm();
    const t = f.createTextField('client.nom');
    t.setText('ancien');
    t.addToPage(p, { x: 50, y: 300, width: 200, height: 20 });
    const c = f.createCheckBox('accord');
    c.addToPage(p, { x: 50, y: 250, width: 15, height: 15 });
    const d = f.createDropdown('pays');
    d.addOptions(['France', 'Canada']);
    d.addToPage(p, { x: 50, y: 200, width: 100, height: 20 });
    const r = f.createRadioGroup('choix');
    r.addOptionToPage('oui', p, { x: 50, y: 150, width: 15, height: 15 });
    r.addOptionToPage('non', p, { x: 80, y: 150, width: 15, height: 15 });
    const o = f.createTextField('client.confidentiel');
    o.setText('CODE9999');
    o.addToPage(p2, { x: 50, y: 300, width: 200, height: 20 });
  };
  const fieldInput = (name: string) => [...root.querySelectorAll('#psFormsList .field')].find((x) => x.textContent!.startsWith(name))!.querySelector('input,textarea,select') as any;

  it('lists, fills and keeps the fields interactive', async () => {
    await open(await textPdf(['Un', 'Deux'], formPdf));
    expect($('#psFormsSection').style.display).toBe('flex');
    expect(fieldInput('client.nom').value).toBe('ancien');
    const set = (n: string, v: any, ev = 'input') => { const i = fieldInput(n); if (i.type === 'checkbox') i.checked = v; else i.value = v; i.dispatchEvent(new Event(ev)); };
    set('client.nom', 'Zoé Martin');
    set('accord', true, 'change');
    set('pays', 'Canada', 'change');
    set('choix', fieldInput('choix').options[2].value, 'change');
    const out = (await exportAs())!.bytes;
    const form = (await L.PDFDocument.load(out)).getForm();
    expect(form.getTextField('client.nom').getText()).toBe('Zoé Martin');
    expect(form.getCheckBox('accord').isChecked()).toBe(true);
    expect(form.getDropdown('pays').getSelected()).toEqual(['Canada']);
    expect(form.getRadioGroup('choix').getSelected()).toBe('non');
    expect(form.getTextField('client.confidentiel').getText()).toBe('CODE9999');
    expect(form.getFields()).toHaveLength(5);
    expect(await dump(out)).toMatch(/Zo.{1,2} Martin/); // drawn in the appearance too
    expect(renders.pop().annotationMode ?? 3).toBe(3);
  });

  it('does not carry the fields of pages left out of an extraction', async () => {
    await open(await textPdf(['Un', 'Deux'], formPdf));
    const out = (await split('1'))!.bytes;
    expect(await dump(out)).not.toContain('CODE9999');
    expect((await L.PDFDocument.load(out)).getForm().getFields().map((f: any) => f.getName())).not.toContain('client.confidentiel');
  });

  it('accepts characters outside the standard font without losing the export', async () => {
    await open(await textPdf(['Un', 'Deux'], formPdf));
    const i = fieldInput('client.nom');
    i.value = 'Łukasz ☺';
    i.dispatchEvent(new Event('input'));
    const doc = await L.PDFDocument.load((await exportAs())!.bytes);
    expect(doc.getForm().getTextField('client.nom').getText()).toBe('Łukasz ☺');
    expect(doc.getForm().acroForm.dict.lookup(L.PDFName.of('NeedAppearances'))).toBe(L.PDFBool.True);
  });

  it('keeps both forms when two files with the same field names are merged', async () => {
    const one = await textPdf(['Un', 'Deux'], formPdf);
    await open(one);
    await append(one);
    const names = (await L.PDFDocument.load((await exportAs())!.bytes)).getForm().getFields().map((f: any) => f.getName());
    expect(names).toHaveLength(10);
    expect(new Set(names).size).toBe(10);
  });
});

describe('structure of the exported PDF', () => {
  it('keeps internal links pointing at the exported page', async () => {
    await open(await textPdf(['A', 'B', 'C'], (doc, [a, , c]) => gotoLink(doc, a, [c.ref, 'XYZ', 0, 500, null])));
    const doc = await L.PDFDocument.load((await exportAs())!.bytes);
    const link = doc.getPage(0).node.Annots().lookup(0);
    expect(link.lookup(L.PDFName.of('Dest')).get(0)).toBe(doc.getPage(2).ref);
  });

  it('keeps the links of a duplicated page inside the document', async () => {
    await open(await textPdf(['A', 'B'], (doc, [a, b]) => gotoLink(doc, a, [b.ref, 'Fit'])));
    root.querySelector<HTMLElement>('[data-act="dup"]')!.click();
    const doc = await L.PDFDocument.load((await exportAs())!.bytes);
    for (const i of [0, 1]) expect(doc.getPage(i).node.Annots().lookup(0).lookup(L.PDFName.of('Dest')).get(0)).toBe(doc.getPage(2).ref);
    const pageObjects = doc.context.enumerateIndirectObjects().filter(([, o]: any) => o instanceof L.PDFPageLeaf);
    expect(pageObjects).toHaveLength(3);
  });

  it('keeps bookmarks and attached files', async () => {
    await open(await textPdf(['A', 'B'], async (doc, [, b]) => {
      const ctx = doc.context;
      const root_ = ctx.nextRef(), it1 = ctx.nextRef();
      ctx.assign(it1, ctx.obj({ Title: L.PDFHexString.fromText('Chapitre été'), Parent: root_, Dest: [b.ref, 'Fit'] }));
      ctx.assign(root_, ctx.obj({ Type: 'Outlines', First: it1, Last: it1, Count: 1 }));
      doc.catalog.set(L.PDFName.of('Outlines'), root_);
      await doc.attach(Uint8Array.from('<facture/>', (c) => c.charCodeAt(0)), 'factur-x.xml', { mimeType: 'text/xml' });
    }));
    const out = await W.pdfjsLib.getDocument({ data: (await exportAs())!.bytes }).promise;
    const [bm] = await out.getOutline();
    expect(bm.title).toBe('Chapitre été');
    expect(await out.getPageIndex(bm.dest[0])).toBe(1);
    const att: any = Object.values(await out.getAttachments())[0];
    expect(new TextDecoder().decode(att.content)).toBe('<facture/>');
  });

  it('embeds a shared image once, whatever the number of pages', async () => {
    const bytes = await textPdf(Array(12).fill('x'), async (doc, pgs) => {
      const img = await doc.embedPng(PNG);
      pgs.forEach((p) => p.drawImage(img, { x: 0, y: 0, width: 9, height: 9 }));
    });
    await open(bytes);
    const doc = await L.PDFDocument.load((await exportAs())!.bytes);
    const images = doc.context.enumerateIndirectObjects().filter(([, o]: any) => o instanceof L.PDFRawStream && String(o.dict).includes('/Image') && !String(o.dict).includes('/DeviceGray'));
    expect(images.length).toBe(1);
  });

  it('exports a duplicated page as an independent page', async () => {
    await open(await textPdf(['A']));
    root.querySelector<HTMLElement>('[data-act="dup"]')!.click();
    root.querySelectorAll<HTMLElement>('[data-act="rot"]')[1].click();
    await tick(50);
    const doc = await L.PDFDocument.load((await exportAs())!.bytes);
    expect(doc.getPages().map((p: any) => p.getRotation().angle)).toEqual([0, 90]);
  });

  it('places the overlay on the visible box of a cropped page', async () => {
    await open(await textPdf(['A'], (_d, [p]) => p.setCropBox(100, 150, 200, 300)));
    $('#psInsertDateBtn').click();
    const doc = await L.PDFDocument.load((await exportAs())!.bytes);
    const c = await dump(await doc.save());
    expect(c).toMatch(/1 0 0 1 100 150 cm/);
    expect(c).toMatch(/200 0 0 300 0 0 cm/);
  });

  it('creates links and form fields where they were drawn on a rotated page', async () => {
    await open(await textPdf(['A'], (_d, [p]) => p.setRotation(L.degrees(90))));
    const cv = $('#psOverlayCanvas');
    cv.getBoundingClientRect = () => ({ left: 0, top: 0, width: 600, height: 400 });
    cv.setPointerCapture = () => {};
    const ev = (t: string, x: number, y: number) => { const e: any = new MouseEvent(t, { clientX: x, clientY: y, bubbles: true }); e.pointerId = 1; cv.dispatchEvent(e); };
    const drag = () => { ev('pointerdown', 60, 40); ev('pointermove', 180, 80); ev('pointerup', 180, 80); };
    W.prompt = () => 'https://fr.wikipedia.org/wiki/Test_(film)';
    root.querySelector<HTMLElement>('.pdf-tool-btn[data-mode="link"]')!.click(); drag();
    W.prompt = () => 'Prénom';
    root.querySelector<HTMLElement>('.pdf-tool-btn[data-mode="form-text"]')!.click(); drag();
    const doc = await L.PDFDocument.load((await exportAs())!.bytes);
    const annots = doc.getPage(0).node.Annots();
    // display (60..180, 40..80) on a 600x400 view -> page x = 40..80, y = 60..180
    for (let i = 0; i < 2; i++) {
      const r = annots.lookup(i).lookup(L.PDFName.of('Rect')).asRectangle();
      expect([r.x, r.y, r.width, r.height].map(Math.round)).toEqual([40, 60, 40, 120]);
    }
    expect(doc.getForm().getTextField('Prénom')).toBeTruthy();
    const pj = await W.pdfjsLib.getDocument({ data: saved.pop()!.bytes }).promise;
    const links = (await (await pj.getPage(1)).getAnnotations()).filter((a: any) => a.url);
    expect(links[0].url).toBe('https://fr.wikipedia.org/wiki/Test_(film)');
  });

  it('keeps rotation and links when fitting to another paper', async () => {
    await open(await textPdf(['A', 'B'], (doc, [a, b]) => { a.setRotation(L.degrees(90)); gotoLink(doc, a, [b.ref, 'Fit']); }));
    $('#psPageFormat').value = 'a4';
    const doc = await L.PDFDocument.load((await exportAs())!.bytes);
    const p = doc.getPage(0);
    expect(p.getRotation().angle).toBe(90);
    expect([p.getWidth(), p.getHeight()].map(Math.round)).toEqual([842, 595]); // 595x842 once turned
    const r = p.node.Annots().lookup(0).lookup(L.PDFName.of('Rect')).asRectangle();
    const s = 595.28 / 600;
    expect(r.width).toBeCloseTo(50 * s, 1);
    expect(r.x).toBeCloseTo((841.89 - 400 * s) / 2 + 10 * s, 1);
    expect(await pdfText(saved.pop()!.bytes)).toEqual(['A', 'B']);
  });

  it('crops the side seen by the user on a rotated page', async () => {
    await open(await textPdf(['A'], (_d, [p]) => p.setRotation(L.degrees(90))));
    $('#psCropTop').value = '10';
    const b = (await L.PDFDocument.load((await exportAs())!.bytes)).getPage(0).getCropBox();
    const pt = 10 * 2.83464567;
    expect(b.x).toBeCloseTo(pt, 1);
    expect(b.width).toBeCloseTo(400 - pt, 1);
    expect([b.y, b.height]).toEqual([0, 600]);
  });

  it('purges metadata for real, and only writes what was typed afterwards', async () => {
    await open(await textPdf(['A'], (doc) => { doc.setAuthor('Jean Secret'); doc.setTitle('Titre'); }));
    expect($('#psMetaAuthor').value).toBe('Jean Secret');
    $('#psSanitizeBtn').click();
    let doc = await L.PDFDocument.load((await exportAs())!.bytes, { updateMetadata: false });
    expect(doc.getAuthor()).toBeUndefined();
    expect(doc.getCreationDate()).toBeUndefined();
    expect(doc.getProducer()).toBeUndefined();
    $('#psMetaTitle').value = 'Public';
    $('#psMetaTitle').dispatchEvent(new Event('input'));
    doc = await L.PDFDocument.load((await exportAs())!.bytes, { updateMetadata: false });
    expect(doc.getTitle()).toBe('Public');
    expect(doc.getProducer()).toBeUndefined();
  });

  it('does not leak the previous document properties into the next one', async () => {
    await open(await textPdf(['A'], (doc) => doc.setAuthor('Jean')));
    await open(await textPdf(['B']));
    expect($('#psMetaAuthor').value).toBe('');
  });
});

describe('protected or damaged files', () => {
  it('exports pages pdf-lib cannot read as images and says so', async () => {
    const real = L.PDFDocument.load;
    const bytes = await textPdf(['A', 'B']);
    // What pdf-lib does on an encrypted file.
    L.PDFDocument.load = () => Promise.reject(new L.EncryptedPDFError());
    await open(bytes);
    expect(toasts.pop()).toMatch(/images/);
    const out = await exportAs();
    L.PDFDocument.load = real;
    expect(toasts.pop()).toMatch(/2 page\(s\).*image/);
    expect(encoded.filter((e) => e.type === 'image/jpeg')).toHaveLength(2);
    expect((await L.PDFDocument.load(out!.bytes)).getPageCount()).toBe(2);
  });

  it('refuses garbage and keeps the current document', async () => {
    await open(await textPdf(['A']));
    await open(new TextEncoder().encode('not a pdf'), 'x.pdf');
    expect(toasts.pop()).toMatch(/Impossible/);
    expect(await pdfText((await exportAs())!.bytes)).toEqual(['A']);
  });
});

describe('no data loss, no false success', () => {
  it('asks before replacing an edited document', async () => {
    await open(await textPdf(['A']));
    $('#psInsertDateBtn').click();
    W.confirm = vi.fn(async () => false);
    await open(await textPdf(['B', 'C']));
    expect(W.confirm).toHaveBeenCalledOnce();
    expect($('#psPagesCount').textContent).toBe('Pages (1)');
    document.querySelector<HTMLElement>('[data-gdoc-tpl="letter"]')!.click();
    await tick(30);
    expect($('#psStatusItems').textContent).toBe('1 élément(s)');
  });

  it('says nothing about success when saving is cancelled, and stays "modified"', async () => {
    await open(await textPdf(['A']));
    $('#psInsertDateBtn').click();
    toasts.length = 0;
    saveResult = false;
    await exportAs();
    await split('1');
    expect(toasts.filter((t) => /succès|extraite/.test(t))).toEqual([]);
    W.confirm = vi.fn(async () => false);
    await open(await textPdf(['B']));
    expect(W.confirm).toHaveBeenCalled();
  });

  it('can cancel a running export', async () => {
    await open(await textPdf(Array(6).fill('x')));
    $('#psExportPdfBtn').click();
    $('#psCancelExportBtn').click();
    await until(() => !$('#psExportPdfBtn').disabled);
    expect(saved).toHaveLength(0);
    expect(toasts.pop()).toMatch(/annulée/);
  });

  it('restores a deleted page with Ctrl+Z', async () => {
    await open(await textPdf(['A', 'B']));
    $('#psInsertDateBtn').click();
    root.querySelector<HTMLElement>('[data-act="del"]')!.click();
    expect($('#psPagesCount').textContent).toBe('Pages (1)');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true }));
    expect($('#psPagesCount').textContent).toBe('Pages (2)');
    expect($('#psStatusPage').textContent).toBe('Page 1 / 2');
    await until(() => $('#psStatusItems').textContent === '1 élément(s)');
  });

  it('leaves the keyboard to the other apps when the PDF view is hidden', async () => {
    await open(await textPdf(['A']));
    root.classList.remove('active');
    const ev = new KeyboardEvent('keydown', { key: '-', cancelable: true });
    window.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
  });

  it('keeps the size and colour of a text when only bold is toggled', async () => {
    await open(await textPdf(['A']));
    $('#psInsertDateBtn').click();
    root.querySelector<HTMLElement>('[data-color="#dc2626"]')!.click();
    $('#psSize').value = '40'; $('#psSize').dispatchEvent(new Event('input'));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); // deselect, then change the defaults
    root.querySelector<HTMLElement>('[data-color="#059669"]')!.click();
    $('#psSize').value = '12'; $('#psSize').dispatchEvent(new Event('input'));
    const cv = $('#psOverlayCanvas');
    cv.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 1000 });
    cv.setPointerCapture = () => {};
    const e: any = new MouseEvent('pointerdown', { clientX: 690, clientY: 90 }); e.pointerId = 1;
    cv.dispatchEvent(e);
    $('#psBoldBtn').click();
    expect($('#psSizeVal').textContent).toBe('40');
    await exportAs();
    const t = encoded.filter((x) => x.type === 'image/png').pop()!.log.find((o) => o.op === 'fillText')!;
    expect(t.style).toBe('#dc2626');
  });

  it('reports unknown pages instead of dropping them', async () => {
    await open(await textPdf(['A', 'B']));
    expect(await split('1, 8-9')).toBeNull();
    expect(toasts.pop()).toMatch(/8-9/);
    expect(await pdfText((await split('2-'))!.bytes)).toEqual(['B']);
  });

  it('splits into one PDF per range, or per page', async () => {
    await open(await textPdf(['A', 'B', 'C']));
    let zip = await W.JSZip.loadAsync((await split('1-2, 3', '#psSplitFilesBtn'))!.bytes);
    expect(Object.keys(zip.files)).toEqual(['doc-p1-2.pdf', 'doc-p3.pdf']);
    expect(await pdfText(await zip.file('doc-p1-2.pdf').async('uint8array'))).toEqual(['A', 'B']);
    zip = await W.JSZip.loadAsync((await split('', '#psSplitFilesBtn'))!.bytes);
    expect(Object.keys(zip.files)).toHaveLength(3);
  });
});

describe('other exports', () => {
  it('exports table contents and keeps phone numbers as text in Excel', async () => {
    root.querySelector<HTMLElement>('[data-gdoc-tpl="table"]')!.click();
    await until(() => $('#psStatusItems').textContent === '3 élément(s)');
    const xml = async () => (await W.JSZip.loadAsync((await exportAs('xlsx'))!.bytes)).file('xl/worksheets/sheet1.xml').async('string');
    expect(await xml()).toContain('Ligne 1');
    await open(await textPdf(['0612345678']));
    expect(await xml()).toContain('<t xml:space="preserve">0612345678</t>');
    await open(await textPdf(['1 200,50']));
    expect(await xml()).toContain('<v>1200.50</v>');
  });

  it('writes a presentation with the parts PowerPoint requires', async () => {
    await open(await textPdf(['A', 'B']));
    const zip = await W.JSZip.loadAsync((await exportAs('pptx'))!.bytes);
    const parse = (s: string) => new DOMParser().parseFromString(s, 'application/xml');
    const types = await zip.file('[Content_Types].xml').async('string');
    for (const name of Object.keys(zip.files).filter((n) => /\.(xml|rels)$/.test(n))) {
      expect(parse(await zip.file(name).async('string')).querySelector('parsererror'), name).toBeNull();
    }
    for (const part of [...types.matchAll(/PartName="\/([^"]+)"/g)]) expect(zip.file(part[1]), part[1]).toBeTruthy();
    for (const rels of Object.keys(zip.files).filter((n) => n.endsWith('.rels') && n !== '_rels/.rels')) {
      const dir = rels.replace(/_rels\/[^/]+$/, '');
      for (const m of (await zip.file(rels).async('string')).matchAll(/Target="([^"]+)"/g)) {
        expect(zip.file(new URL(m[1], `http://x/${dir}`).pathname.slice(1)), `${rels} -> ${m[1]}`).toBeTruthy();
      }
    }
  });

  it('prints the watermark on image exports too', async () => {
    await open(await textPdf(['A']));
    $('#psGlobalWm').value = 'CONFIDENTIEL';
    await exportAs('png');
    expect(encoded.pop()!.log.some((o) => o.args[0] === 'CONFIDENTIEL')).toBe(true);
  });

  it('escapes PDF words and file names in the comparison panel', async () => {
    await open(await textPdf(['bonjour']));
    const inp = $('#psComparePdfInput');
    Object.defineProperty(inp, 'files', { value: [fileOf(await textPdf(['<img src=x onerror=1>']), '<b>v2</b>.pdf')], configurable: true });
    inp.dispatchEvent(new Event('change'));
    await until(() => /modifiée/.test($('#psCompareOut').textContent));
    expect($('#psCompareOut').querySelector('img,b')).toBeNull();
    expect($('#psCompareOut').textContent).toContain('onerror');
  });

  it('puts recognized words on their place, except the redacted ones', async () => {
    await open(await textPdf(['']));
    const word = (text: string, x0: number, y0: number) => ({ text, bbox: { x0, y0, x1: x0 + 200, y1: y0 + 40 } });
    W.Tesseract = { recognize: vi.fn(async () => ({ data: { text: 'Bonjour\nSECRET', lines: [{ words: [word('Bonjour', 100, 100)] }, { words: [word('SECRET', 100, 400)] }] } })) };
    $('#psOcrPageBtn').click();
    await until(() => /OCR terminé/.test(toasts.at(-1) || ''));
    expect((await pdfText((await exportAs())!.bytes))[0].split(/\s+/)).toEqual(['Bonjour', 'SECRET']);
    await redact('secret');
    const out = (await exportAs())!.bytes;
    expect((await pdfText(out))[0].trim()).toBe('Bonjour');
    expect(await dump(out)).not.toContain('SECRET');
  });

  it('uses the bundled OCR engine and shows why it failed', async () => {
    await open(await textPdf(['']));
    W.Tesseract = { recognize: vi.fn(() => Promise.reject(new Error('panne'))) };
    $('#psOcrPageBtn').click();
    await until(() => /panne/.test(toasts.at(-1) || ''));
    const options = W.Tesseract.recognize.mock.calls[0][2];
    for (const k of ['workerPath', 'corePath', 'langPath']) expect(options[k]).toContain('/vendor/ocr/');
  });

  it('goes to the next page with a match when searching again', async () => {
    await open(await textPdf(['mot', 'rien', 'mot']));
    $('#psSearchInput').value = 'mot';
    $('#psSearchBtn').click();
    await until(() => /2 trouvé/.test($('#psSearchCount').textContent));
    $('#psSearchBtn').click();
    await until(() => $('#psStatusPage').textContent === 'Page 3 / 3');
  });
});

describe('edit text inside the PDF', () => {
  const rect = () => ({ left: 0, top: 0, right: 400, bottom: 600, width: 400, height: 600, x: 0, y: 0, toJSON: () => '' });
  const pointer = (type: string, x: number, y: number) => Object.assign(new Event(type, { bubbles: true }), { clientX: x, clientY: y, button: 0, pointerId: 1 });
  async function clickAt(x: number, y: number, to = [x, y]) {
    const canvas = Array.from(root.querySelectorAll('canvas')).find((c: any) => c.id === 'psOverlayCanvas') as any;
    canvas.getBoundingClientRect = rect;
    canvas.setPointerCapture = () => {};
    canvas.dispatchEvent(pointer('pointerdown', x, y));
    await tick(60);
    window.dispatchEvent(pointer('pointermove', to[0], to[1]));
    window.dispatchEvent(pointer('pointerup', to[0], to[1]));
    await tick(20);
  }
  const mode = () => $('[data-tool="edit-text"], [data-mode="edit-text"]').click();

  it('replaces the text for good, and undo brings it back', async () => {
    await open(await textPdf(['Cher DUPONT', 'Suite']));
    mode();
    await clickAt(80, 95);
    const input = $('[data-le="text"]');
    expect(input.value).toBe('Cher DUPONT');
    input.value = 'Cher Martin';
    $('[data-le="ok"]').click();
    await until(() => toasts.some((t) => /remplacé dans le PDF/.test(t)));
    let out = (await exportAs())!.bytes;
    expect((await pdfText(out))[0]).toBe('Cher Martin');
    expect(await dump(out)).not.toContain('DUPONT');
    $('#psUndoBtn').click();
    await tick(200);
    out = (await exportAs())!.bytes;
    expect((await pdfText(out))[0]).toBe('Cher DUPONT');
    $('#psRedoBtn').click();
    await tick(200);
    expect((await pdfText((await exportAs())!.bytes))[0]).toBe('Cher Martin');
  });

  it('moves a line by dragging it', async () => {
    await open(await textPdf(['Bouge']));
    mode();
    await clickAt(70, 95, [100, 145]);
    await until(() => toasts.some((t) => /modifié dans le PDF/.test(t)));
    const doc = await W.pdfjsLib.getDocument({ data: (await exportAs())!.bytes.slice() }).promise;
    const it0 = (await (await doc.getPage(1)).getTextContent()).items[0];
    expect(it0.transform[4]).toBeCloseTo(80, 0);
    expect(it0.transform[5]).toBeCloseTo(450, 0);
  });

  it('says so when the old text can only be covered', async () => {
    await open(await textPdf(['Bonjour']));
    mode();
    await clickAt(80, 95);
    $('[data-le="text"]').value = '日本';
    $('[data-le="ok"]').click();
    await until(() => toasts.some((t) => /RESTE dans le PDF/.test(t)));
    expect(await dump((await exportAs())!.bytes)).toContain('Bonjour');
  });

  it('signs the original bytes when nothing was changed', async () => {
    const calls: any[] = [];
    W.__TAURI_INTERNALS__ = { invoke: async (cmd: string, args: any) => { calls.push([cmd, args]); return cmd === 'pdf_sign' ? { pdf: btoa('%PDF'), signer: 'Zoé', selfSigned: false } : []; } };
    try {
      const bytes = await textPdf(['Contrat']);
      await open(bytes);
      const sign = async () => {
        Object.defineProperty($('#psCertFile'), 'files', { value: [new File([new Uint8Array([1])], 'a.p12')], configurable: true });
        $('#psCertFile').files[0].arrayBuffer = async () => new Uint8Array([1]).buffer;
        $('#psCertPwd').value = 'secret';
        const n = saved.length;
        $('#psCertSign').click();
        await until(() => saved.length > n);
        return Uint8Array.from(atob(calls.pop()[1].request.pdf), (c) => c.charCodeAt(0));
      };
      expect(await sign()).toEqual(bytes);
      expect($('#psCertPwd').value).toBe('');
      expect(saved[0].name).toBe('doc-signe.pdf');
      $('#psMetaTitle').value = 'Autre titre';
      expect(await sign()).not.toEqual(bytes);
    } finally { delete W.__TAURI_INTERNALS__; }
  });
});