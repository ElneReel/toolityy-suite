// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  calcSheetRust: vi.fn(), saveFilePath: vi.fn(), writeXlsxRust: vi.fn(), readXlsxRust: vi.fn(), checkXlsxRust: vi.fn(), editXlsxRust: vi.fn(),
  forgetXlsxRust: vi.fn(async () => undefined), storeSet: vi.fn(), storeGet: vi.fn()
}));
vi.mock('../api/tauriBridge', () => ({ rustApi: api }));
vi.mock('../api/fonts', () => ({ populateFontSelect: () => Promise.resolve() }));

import { mountRustSheets } from '../apps/sheets';
import { chartSvg, ticks } from '../apps/sheetsChart';
import { chartFrom, condStyles, emptyExtras, filteredRows, pivotCells, regionAround, splitSheetRef, toBox, Values } from '../apps/sheetsModel';

const values = (cells: Record<string, string>): Values => {
  const v: Values = { text: {}, num: {}, dates: {} };
  for (const [k, t] of Object.entries(cells)) { v.text[k] = t; if (/^-?\d+(,\d+)?$/.test(t)) v.num[k] = Number(t.replace(',', '.')); }
  return v;
};
const table = { A1: 'Ville', B1: 'Mois', C1: 'Ventes', A2: 'Lyon', B2: 'Mars', C2: '10', A3: 'Brest', B3: 'Mai', C3: '5', A4: 'Lyon', B4: 'Mai', C4: '7' };

describe('model', () => {
  it('summarises rows and columns', () => {
    const p = { sheet: 'S', range: 'A1:C4', rows: ['Ville'], cols: ['Mois'], value: 'Ventes', how: 'sum' };
    expect(pivotCells(p, values(table))).toEqual({
      A1: 'Ville', B1: 'Mai', C1: 'Mars', D1: 'Total (Somme de Ventes)', A2: 'Brest', B2: '5', D2: '5', A3: 'Lyon', B3: '7', C3: '10', D3: '17', A4: 'Total général', B4: '12', C4: '10', D4: '22'
    });
    expect(pivotCells({ ...p, cols: [], how: 'avg' }, values(table)).B3).toBe('8,5');
    expect(() => pivotCells({ ...p, rows: ['Pays'] }, values(table))).toThrow('Pays');
  });

  it('finds tables, references, rows to hide and colours', () => {
    expect(regionAround(table, 'B3')).toEqual(toBox('A1:C4'));
    expect(splitSheetRef("'L''été'!$B$2:$B$4")).toEqual({ sheet: 'L’été'.replace('’', "'"), box: toBox('B2:B4') });
    const v = values(table);
    expect(filteredRows({ range: 'A1:C4', keep: { 0: ['Lyon'] }, other: false }, (k) => v.text[k] ?? '')).toEqual([3]);
    const color = condStyles([{ range: 'C2:C4', kind: 'gt', a: '6', b: '', fill: '#ffc7ce', font: '#9c0006', src: 0 }], v);
    expect([color('C2', 2, 2), color('C3', 3, 2)]).toEqual(['background:#ffc7ce;color:#9c0006;', '']);
  });

  it('builds and draws charts from a range', () => {
    const v = values({ A1: 'Mois', B1: 'A', C1: 'B', A2: 'Janvier', B2: '1', C2: '-2', A3: 'Février', B3: '3', C3: '4' });
    const ch = chartFrom('Ma feuille', toBox('A1:C3')!, v, 'column', 'Test <b>');
    expect(ch.series[1]).toEqual({ name: "'Ma feuille'!$C$1", cat: "'Ma feuille'!$A$2:$A$3", val: "'Ma feuille'!$C$2:$C$3" });
    for (const kind of ['column', 'bar', 'line', 'pie', 'scatter']) {
      const svg = chartSvg({ ...ch, kind }, () => v);
      expect(svg).not.toMatch(/NaN|Infinity|undefined|<b>/);
      expect(svg).toContain('<title>');
    }
    expect(ticks(0, 10)).toEqual([0, 2, 4, 6, 8, 10]);
  });
});

describe('opened workbook', () => {
  const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  let root: HTMLElement, toasts: string[];
  const q = <T extends HTMLElement>(s: string) => root.querySelector(s) as T;
  const open = async (macros = false) => {
    document.body.innerHTML = '<div id="r"></div>';
    root = document.getElementById('r')!;
    toasts = [];
    const ctrl = mountRustSheets(root, { showToast: (m) => toasts.push(m) });
    await flush();
    api.readXlsxRust.mockResolvedValue({ title: 'v', sheets: [{ name: 'S', cells: { ...table }, origin: 'xl/worksheets/sheet1.xml', extras: emptyExtras() }], warnings: ['graphiques'], notes: [], names: { Taux: '=S!$C$2' }, source: 'abc', macros });
    await ctrl.openXlsxPath('C:/v.xlsx');
    await flush();
  };
  const click = async (s: string) => { q(s).click(); await flush(); };

  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    api.calcSheetRust.mockImplementation(async (cells: Record<string, string>) => {
      const v = values(Object.fromEntries(Object.entries(cells).filter(([k]) => /^[A-Z]+\d+$/.test(k))));
      return { values: v.text, numeric: v.num, dates: {}, evaluated_count: 1, elapsed_us: 1 };
    });
    window.confirm = vi.fn(async () => true) as any;
  });

  it('saves from the original, without warning about losses', async () => {
    await open(true);
    api.checkXlsxRust.mockResolvedValue([]);
    api.saveFilePath.mockResolvedValue('C:/v.xlsm');
    await click('#rsSaveBtn');
    expect(window.confirm).not.toHaveBeenCalled();
    expect(api.saveFilePath.mock.calls[0][0]).toBe('v.xlsm');
    expect(api.writeXlsxRust).toHaveBeenCalledWith('C:/v.xlsm', expect.any(Array), 'abc', []);
  });

  it('warns and writes the workbook again when the copy is gone', async () => {
    await open();
    api.checkXlsxRust.mockRejectedValue('ORIGINAL_ABSENT');
    api.saveFilePath.mockResolvedValue('C:/w.xlsx');
    await click('#rsSaveBtn');
    expect(vi.mocked(window.confirm).mock.calls[0][0]).toContain('graphiques');
    expect(api.writeXlsxRust).toHaveBeenCalledWith('C:/w.xlsx', expect.any(Array));
  });

  it('moves the references through the Rust side, and can undo it', async () => {
    await open();
    api.editXlsxRust.mockImplementation(async (b: any) => ({ ...b, sheets: [{ ...b.sheets[0], cells: { A2: 'moved' } }], ops: [{ part: 'x', rows: true, at: 1, n: 1, del: false }] }));
    const sel = q<HTMLSelectElement>('#rsStructSel');
    sel.value = 'insr';
    sel.dispatchEvent(new Event('change'));
    await flush();
    expect(api.editXlsxRust.mock.calls[0][1]).toEqual({ kind: 'shift', sheet: 0, rows: true, at: 1, n: 1, del: false });
    expect(q('[data-cell="A2"]').textContent).toBe('moved');
    await click('#rsUndoBtn');
    expect(q('[data-cell="A2"]').textContent).toBe('Lyon');
  });

  it('sorts, filters, draws a chart and creates a summary', async () => {
    await open();
    await click('[data-cell="C3"]');
    await click('[data-panel="sort"]');
    await click('#rsPanelOk');
    expect(['C2', 'C3', 'C4', 'A2'].map((k) => q(`[data-cell="${k}"]`).textContent)).toEqual(['5', '7', '10', 'Brest']);
    await click('[data-cell="A2"]');
    await click('[data-panel="filter"]');
    q<HTMLInputElement>('[data-v="Brest"]').checked = false;
    await click('#rsPanelOk');
    expect(q('[data-cell="A2"]')).toBeNull();
    expect(q('[data-cell="A3"]').textContent).toBe('Lyon');
    await click('[data-panel="chart"]');
    q<HTMLInputElement>('#rsRange').value = 'B1:C4';
    await click('#rsPanelOk');
    expect(q('#rsChartBox svg')).not.toBeNull();
    await click('[data-panel="pivot"]');
    await click('#rsPanelOk');
    expect(toasts[toasts.length - 1]).toContain('Tableau croisé créé');
    expect(q('[data-cell="B4"]').textContent).toBe('22');
  });
});
