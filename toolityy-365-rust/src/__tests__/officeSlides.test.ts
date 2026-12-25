// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error -- UMD vendor bundle without .d.ts
import * as JSZipMod from '../../public/vendor/jszip.min.js';
import '../../public/modules/office-slides.js';

const w = window as any;
w.JSZip = (JSZipMod as any).default || (JSZipMod as any).JSZip;
const io = w.t365PptxIo;
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

// jsdom has neither canvas drawing nor image decoding.
const ctx = new Proxy({}, { get: (_t, k) => (k === 'measureText' ? () => ({ width: 1 }) : () => ({ addColorStop: () => {} })), set: () => true });
HTMLCanvasElement.prototype.getContext = (() => ctx) as any;
Object.defineProperty(HTMLImageElement.prototype, 'src', { configurable: true, set() { setTimeout(() => this.onload?.()); } });

const toBytes = (b: Blob) => new Promise<Uint8Array>((res) => {
  const fr = new FileReader();
  fr.onload = () => res(new Uint8Array(fr.result as ArrayBuffer));
  fr.readAsArrayBuffer(b);
});
const text = (over = {}) => ({ id: 'a', type: 'text', x: 0.1, y: 0.2, w: 0.5, h: 0.3, text: 'Un\nDeux', size: 24, bold: true, italic: false, color: '#abc', align: 'center', ...over });
async function exportDeck(deck: any) {
  const { blob, missing } = await io.exportRealPptx(deck);
  const bytes = await toBytes(blob);
  const zip = await w.JSZip.loadAsync(bytes);
  const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir);
  const types = await zip.file('[Content_Types].xml').async('string');
  for (const n of names) {
    if (!/\.(xml|rels)$/.test(n)) continue;
    const xml = await zip.file(n).async('string');
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    expect(doc.getElementsByTagName('parsererror').length, n).toBe(0);
    if (n.endsWith('.rels')) {
      // Every relationship points to a part that exists.
      const dir = n.replace(/_rels\/[^/]+$/, '');
      for (const r of Array.from(doc.getElementsByTagName('Relationship'))) {
        const target = new URL(r.getAttribute('Target')!, `http://x/${dir}`).pathname.slice(1);
        expect(names, `${n} -> ${target}`).toContain(target);
      }
    } else if (n.startsWith('ppt/')) expect(types).toContain(`PartName="/${n}"`);
  }
  return { bytes, missing, zip };
}

describe('.pptx', () => {
  it('keeps texts, shapes, images, notes and order in a round trip', async () => {
    const deck = {
      title: 't', theme: 'dark', font: 'Georgia',
      slides: Array.from({ length: 11 }, (_, i) => ({ id: `s${i}`, notes: i === 0 ? 'note 1\nnote 2' : '', items: [text({ text: `Page ${i + 1}\nx & <y>\u0001` })] }))
    } as any;
    deck.slides[0].items.push({ id: 'b', type: 'shape', x: 0, y: 0, w: 0.5, h: 0.5, bg: '#ff0000', radius: 0 });
    deck.slides[0].items.push({ id: 'c', type: 'image', x: 0, y: 0, w: 0.5, h: 0.5, src: PNG, _img: { naturalWidth: 100, naturalHeight: 100 } });
    const { bytes, missing } = await exportDeck(deck);
    expect(missing).toBe(0);
    const r = await io.readRealPptx(bytes);
    expect(r.warnings).toEqual([]);
    expect(r.fonts).toEqual(['Georgia']);
    expect(r.deck.slides).toHaveLength(11);
    expect(r.deck.slides[9].items.find((x: any) => x.type === 'text').text).toBe('Page 10\nx & <y>');
    expect(r.deck.slides[0].notes).toBe('note 1\nnote 2');
    const items = r.deck.slides[0].items;
    // The background is behind the slide, not among its blocks.
    expect(r.deck.slides[0].back[0]).toMatchObject({ type: 'shape', x: 0, y: 0, w: 1, h: 1, bg: '#0f172a', bg2: '#1e293b' });
    const t = items.find((x: any) => x.type === 'text');
    expect(t).toMatchObject({ size: 24, bold: true, color: '#aabbcc', align: 'center' });
    expect(t.x).toBeCloseTo(0.1, 4);
    expect(t.h).toBeCloseTo(0.3, 4);
    expect(items[1]).toMatchObject({ type: 'shape', bg: '#ff0000', radius: 0 });
    // A square image in a 16:9 frame is not stretched.
    const im = items.find((x: any) => x.type === 'image');
    expect(im.src).toBe(PNG);
    expect((im.w * 16) / (im.h * 9)).toBeCloseTo(1, 3);
  });

  it('refuses a damaged or protected file', async () => {
    await expect(io.readRealPptx(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]))).rejects.toThrow('mot de passe');
    const z = new w.JSZip();
    z.file('a.txt', 'x');
    await expect(io.readRealPptx(await z.generateAsync({ type: 'uint8array' }))).rejects.toThrow('pas une présentation');
  });

  it('finds the position of placeholders in the layout and loses nothing', async () => {
    const { zip } = await exportDeck({ title: 't', theme: 'blue', slides: [{ id: 's', notes: '', items: [text()] }] });
    const layout = await zip.file('ppt/slideLayouts/slideLayout1.xml').async('string');
    zip.file('ppt/slideLayouts/slideLayout1.xml', layout.replace('</p:grpSpPr>', '</p:grpSpPr><p:sp><p:nvSpPr><p:cNvPr id="2" name=""/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="914400" y="514350"/><a:ext cx="4572000" cy="1028700"/></a:xfrm></p:spPr></p:sp>'));
    const slide = await zip.file('ppt/slides/slide1.xml').async('string');
    zip.file('ppt/slides/slide1.xml', slide.replace('</p:spTree>', '<p:sp><p:nvSpPr><p:cNvPr id="9" name=""/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr lIns="0" tIns="0" rIns="0" bIns="0"/><a:p><a:r><a:t>Mon titre</a:t></a:r></a:p></p:txBody></p:sp><p:graphicFrame/></p:spTree>').replace('</p:sld>', '<p:timing/></p:sld>'));
    const r = await io.readRealPptx(await zip.generateAsync({ type: 'uint8array' }));
    const title = r.deck.slides[0].items.find((x: any) => x.text === 'Mon titre');
    expect(title.x).toBeCloseTo(0.1, 4);
    expect(title.w).toBeCloseTo(0.5, 4);
    expect(r.warnings).toEqual([]);
    expect(r.deck.slides[0].items.map((x: any) => x.label).filter(Boolean)).toEqual(['Objet incorporé']);
  });
});

describe('Unsaved work', () => {
  const KEY = 'toolityy_office_slides_v1';
  let toasts: string[], downloadBlob: any, extra: any;
  const mount = () => {
    document.body.innerHTML = '<div id="r"></div>';
    const root = document.getElementById('r')!;
    toasts = [];
    const ctrl = w.renderOfficeSlidesTool(root, {
      $: (s: string) => root.querySelector(s), $$: (s: string) => Array.from(root.querySelectorAll(s)),
      showToast: (m: string) => toasts.push(m), downloadBlob, incrementProcessed: () => {}, ...extra
    });
    const click = (s: string) => (root.querySelector(s) as HTMLElement).click();
    return { ctrl, root, click, count: () => root.querySelectorAll('.thumb-card').length };
  };
  const tick = () => new Promise((r) => setTimeout(r, 5));
  beforeEach(() => {
    localStorage.clear();
    extra = {};
    downloadBlob = vi.fn(async () => true);
    window.confirm = vi.fn(async () => false) as any;
  });

  it('is kept after a restart and protected from a template or another file', async () => {
    const a = mount();
    expect(a.ctrl.isDirty()).toBe(false);
    a.click('#oslAddSlideBtn');
    a.ctrl.flush();
    const b = mount();
    expect(b.count()).toBe(5);
    expect(b.ctrl.isDirty()).toBe(true);
    b.click('[data-osl-deck="pitch"]');
    await tick();
    expect(await b.ctrl.openPptx(new Uint8Array(4), 'x.pptx')).toBeNull();
    expect(b.count()).toBe(5);
    expect(window.confirm).toHaveBeenCalledTimes(2);
  });

  it('undoes and redoes, templates included', async () => {
    const a = mount();
    a.click('#oslAddSlideBtn');
    a.click('#oslAddTextBtn');
    expect(a.root.querySelectorAll('.osl-item')).toHaveLength(4);
    a.click('#oslUndoBtn');
    expect(a.root.querySelectorAll('.osl-item')).toHaveLength(3);
    a.click('#oslUndoBtn');
    expect(a.count()).toBe(4);
    a.click('#oslRedoBtn');
    expect(a.count()).toBe(5);
    window.confirm = vi.fn(async () => true) as any;
    a.click('[data-osl-deck="portfolio"]');
    await tick();
    expect(a.count()).toBe(3);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
    expect(a.count()).toBe(5);
  });

  it('keeps text while it is being typed', () => {
    const a = mount();
    const item = a.root.querySelectorAll('.osl-item')[1];
    item.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    window.dispatchEvent(new MouseEvent('pointerup'));
    expect(a.root.querySelectorAll('.osl-item')[1]).toBe(item); // not rebuilt between the two clicks
    item.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const div = item.querySelector('.osl-text-content')!;
    div.textContent = 'Frappe en cours';
    div.dispatchEvent(new Event('input', { bubbles: true }));
    a.ctrl.flush();
    expect(localStorage.getItem(KEY)).toContain('Frappe en cours');
  });

  it('stays unsaved when the save is cancelled or fails', async () => {
    const a = mount();
    a.click('#oslAddSlideBtn');
    downloadBlob.mockResolvedValue(false);
    expect(await a.ctrl.savePptx()).toBe(false);
    downloadBlob.mockRejectedValue(new Error('disque plein'));
    expect(await a.ctrl.savePptx()).toBe(false);
    expect(toasts).toEqual(['Erreur lors de l’export : disque plein']);
    expect(a.ctrl.isDirty()).toBe(true);
    downloadBlob.mockResolvedValue(true);
    expect(await a.ctrl.savePptx()).toBe(true);
    expect(a.ctrl.isDirty()).toBe(false);
  });

  it('warns before saving a reduced presentation', async () => {
    const a = mount();
    a.ctrl.loadDeck({ title: 'cours', openedTitle: 'cours', losses: ['animations'], theme: 'blue', slides: [{ id: 's', notes: '', items: [] }] });
    expect(await a.ctrl.savePptx()).toBe(false);
    expect(downloadBlob).not.toHaveBeenCalled();
    window.confirm = vi.fn(async () => true) as any;
    await a.ctrl.savePptx();
    expect(downloadBlob.mock.calls[0][1]).toBe('cours (copie).pptx');
  });

  it('uses the application folder when the draft is too big', async () => {
    const real = Storage.prototype.setItem;
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k, v) {
      if (v.length > 100) throw new Error('quota');
      real.call(this, k, v);
    });
    let stored: any;
    extra = { storeDraft: async (_: string, d: any) => { stored = JSON.parse(JSON.stringify(d)); }, readDraft: async () => stored };
    const a = mount();
    a.click('#oslAddSlideBtn');
    a.ctrl.flush();
    await tick();
    const b = mount();
    await b.ctrl.ready;
    expect(b.count()).toBe(5);
    expect(b.ctrl.isDirty()).toBe(true);
    spy.mockRestore();
  });
});
