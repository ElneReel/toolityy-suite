// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  calcSheetRust: vi.fn(),
  saveFilePath: vi.fn(),
  writeXlsxRust: vi.fn(),
  readXlsxRust: vi.fn(),
  writeBase64File: vi.fn(),
  pickFile: vi.fn(),
  readFileDirect: vi.fn(),
  storeSet: vi.fn(),
  storeGet: vi.fn()
}));
vi.mock('../api/tauriBridge', () => ({ rustApi: api }));
vi.mock('../api/fonts', () => ({ populateFontSelect: () => Promise.resolve() }));

import { csvField, decodeText, formatNumber, mountRustSheets, parseCsv, shiftFormula } from '../apps/sheets';

const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
const DRAFT = 'toolityy_rust_sheets_v1';

let toasts: string[];
let root: HTMLElement;
async function mount() {
  document.body.innerHTML = '<div id="r"></div>';
  root = document.getElementById('r')!;
  toasts = [];
  const ctrl = mountRustSheets(root, { showToast: (m) => toasts.push(m) });
  await flush();
  return ctrl;
}
const q = <T extends HTMLElement>(s: string) => root.querySelector(s) as T;
const cell = (k: string) => q(`[data-cell="${k}"]`);
function type(k: string, v: string) {
  cell(k).click();
  const inp = q<HTMLInputElement>('#rsFormulaInput');
  inp.focus();
  inp.value = v;
  inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
}
const key = (k: string, extra: KeyboardEventInit = {}) => q('#rsGridWrap').dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...extra }));

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  vi.useRealTimers();
  // Plain echo: numbers are numbers, everything else is shown as typed.
  api.calcSheetRust.mockImplementation(async (cells: Record<string, string>) => {
    const values: Record<string, string> = {};
    const numeric: Record<string, number> = {};
    for (const [k, v] of Object.entries(cells)) {
      if (k.includes('!')) continue;
      values[k] = v.replace(/^'/, '');
      if (/^-?\d+(,\d+)?$/.test(v)) numeric[k] = parseFloat(v.replace(',', '.'));
    }
    return { values, numeric, evaluated_count: Object.keys(values).length, elapsed_us: 1 };
  });
  window.confirm = vi.fn(async () => true) as any;
});

describe('CSV', () => {
  it('reads quotes, separators and line breaks inside quotes', () => {
    expect(parseCsv('a;"b;c";"d ""e"""\r\n"ligne 1\nligne 2";2')).toEqual([['a', 'b;c', 'd "e"'], ['ligne 1\nligne 2', '2']]);
    expect(parseCsv('nom,montant\n"Dupont, Jean","1;2"')).toEqual([['nom', 'montant'], ['Dupont, Jean', '1;2']]);
    expect(parseCsv('a\tb\n1\t2')[1]).toEqual(['1', '2']);
    expect(parseCsv('sep=|\na|b')).toEqual([['a', 'b']]);
  });

  it('reads the old Windows encoding and the UTF-8 mark', () => {
    expect(decodeText(new Uint8Array([0x63, 0x61, 0x66, 0xe9]))).toBe('café');
    expect(decodeText(new TextEncoder().encode('café'))).toBe('café');
  });

  it('neutralises formulas but keeps numbers and phones', () => {
    expect(csvField('=1+1', false)).toBe('"\'=1+1"');
    expect(csvField('-2+3+cmd|\' /C calc\'!A0', false)).toMatch(/^"'-2/);
    expect(csvField('-12,5', true)).toBe('"-12,5"');
    expect(csvField('+33 6 12 34', false)).toBe('"+33 6 12 34"');
  });
});

describe('Formats and copied formulas', () => {
  it('shows numbers with the format of the opened file', () => {
    expect(formatNumber(0.2, '0%')).toBe('20 %');
    expect(formatNumber(1234.5, '#,##0.00\\ "€"')!.replace(/\s/g, ' ')).toBe('1 234,50 €');
    expect(formatNumber(0.5, 'h:mm')).toBe('12:00');
    expect(formatNumber(1, 'dd/mm/yyyy')).toBeNull();
  });

  it('moves only the relative references', () => {
    expect(shiftFormula('=A1+$B$1+B$2&"A1"&LOG10(C3)+\'Ma A1\'!D4', 1, 1)).toBe('=B2+$B$1+C$2&"A1"&LOG10(D4)+\'Ma A1\'!E5');
    expect(shiftFormula('=A1', -1, 0)).toBe('=#REF!');
  });
});

describe('Workbook', () => {
  it('restores unsaved work after a restart', async () => {
    await mount();
    type('A10', 'mon travail');
    await flush();
    window.dispatchEvent(new Event('pagehide'));
    await mount();
    expect(cell('A10').textContent).toBe('mon travail');
  });

  it('asks before another file replaces unsaved work', async () => {
    const ctrl = await mount();
    type('A10', 'mon travail');
    await flush();
    (window.confirm as any).mockResolvedValue(false);
    await ctrl.openXlsxPath('C:/x.xlsx');
    await ctrl.openCsvText('x.csv', 'a;b');
    expect(api.readXlsxRust).not.toHaveBeenCalled();
    expect(cell('A10').textContent).toBe('mon travail');
  });

  it('undoes and redoes edits, a deletion and a template', async () => {
    await mount();
    type('B2', '999');
    await flush();
    expect(cell('B2').textContent).toBe('999');
    cell('B2').click();
    key('Delete');
    await flush();
    expect(cell('B2').textContent).toBe('');
    key('z', { ctrlKey: true });
    await flush();
    expect(cell('B2').textContent).toBe('999');
    key('z', { ctrlKey: true });
    await flush();
    expect(cell('B2').textContent).toBe('420');
    key('y', { ctrlKey: true });
    await flush();
    expect(cell('B2').textContent).toBe('999');
    const tpl = q<HTMLSelectElement>('#rsTplSel');
    tpl.value = 'facture';
    tpl.dispatchEvent(new Event('change'));
    await flush();
    expect(cell('A1').textContent).toBe('Article / Prestation');
    q('#rsUndoBtn').click();
    await flush();
    expect(cell('B2').textContent).toBe('999');
  });

  it('keeps every row and column of a CSV, and shows them by page', async () => {
    const ctrl = await mount();
    const csv = Array.from({ length: 1000 }, (_, i) => Array.from({ length: 20 }, (_, c) => `r${i + 1}c${c + 1}`).join(';')).join('\n');
    await ctrl.openCsvText('gros.csv', csv);
    expect(cell('T1').textContent).toBe('r1c20');
    expect(q('#rsPagerText').textContent).toContain('sur 1005');
    q('#rsPageNext').click();
    expect(cell('A201').textContent).toBe('r201c1');
    expect(cell('A1')).toBeNull();
    api.saveFilePath.mockResolvedValue('C:/g.xlsx');
    api.writeXlsxRust.mockResolvedValue(1);
    q('#rsSaveBtn').click();
    await flush();
    expect(Object.keys(api.writeXlsxRust.mock.calls[0][1][0].cells)).toHaveLength(20000);
  });

  it('exports the whole used area as CSV and reports a failure', async () => {
    const ctrl = await mount();
    await ctrl.openCsvText('t.csv', Array.from({ length: 60 }, (_, i) => `été ${i + 1};1,5`).join('\n'));
    api.saveFilePath.mockResolvedValue('C:/t.csv');
    api.writeBase64File.mockResolvedValue(1);
    q('#rsExportCsv').click();
    await flush();
    const bytes = Uint8Array.from(atob(api.writeBase64File.mock.calls[0][1]), (c) => c.charCodeAt(0));
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const lines = new TextDecoder().decode(bytes).split('\r\n');
    expect(lines).toHaveLength(60);
    expect(lines[59]).toBe('"été 60";"1,5"');
    api.writeBase64File.mockRejectedValue('disque plein');
    q('#rsExportCsv').click();
    await flush();
    expect(toasts[toasts.length - 1]).toContain('disque plein');
  });

  it('shows a formula coming from a CSV instead of running it', async () => {
    const ctrl = await mount();
    await ctrl.openCsvText('x.csv', '=1+1;="0612"');
    const sent = api.calcSheetRust.mock.calls[api.calcSheetRust.mock.calls.length - 1][0];
    expect(sent).toEqual({ A1: "'=1+1", B1: "'0612" });
  });

  it('warns about what a save would lose and proposes another name', async () => {
    const ctrl = await mount();
    const sheet = { name: 'F', cells: { A1: '1' }, formats: { A1: '0%' }, merges: ['A1:B1'], widths: [] };
    api.readXlsxRust.mockResolvedValue({ title: 'ventes', sheets: [sheet], warnings: ['graphiques'] });
    await ctrl.openXlsxPath('C:/ventes.xlsx');
    expect(cell('A1').textContent).toBe('100 %');
    expect(toasts[0]).toContain('graphiques');
    (window.confirm as any).mockResolvedValue(false);
    q('#rsSaveBtn').click();
    await flush();
    expect((window.confirm as any).mock.calls[0][0]).toContain('graphiques');
    expect(api.saveFilePath).not.toHaveBeenCalled();
    (window.confirm as any).mockResolvedValue(true);
    api.saveFilePath.mockResolvedValue('C:/ventes (copie).xlsx');
    api.writeXlsxRust.mockResolvedValue(1);
    q('#rsSaveBtn').click();
    await flush();
    expect(api.saveFilePath.mock.calls[0][0]).toBe('ventes (copie).xlsx');
    expect(api.writeXlsxRust.mock.calls[0][1][0]).toMatchObject({ formats: { A1: '0%' }, merges: ['A1:B1'] });
  });

  it('stays unsaved when writing fails', async () => {
    const ctrl = await mount();
    type('A10', 'x');
    await flush();
    api.saveFilePath.mockResolvedValue('C:/a.xlsx');
    api.writeXlsxRust.mockRejectedValue('fichier ouvert dans Excel');
    q('#rsSaveBtn').click();
    await flush();
    expect(toasts[toasts.length - 1]).toContain('Impossible');
    (window.confirm as any).mockResolvedValue(false);
    await ctrl.openCsvText('x.csv', 'a');
    expect(window.confirm).toHaveBeenCalled();
  });

  it('falls back to the application folder when the draft is too big', async () => {
    await mount();
    const real = Storage.prototype.setItem;
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k, v) {
      if (v.length > 200) throw new Error('quota');
      real.call(this, k, v);
    });
    api.storeSet.mockResolvedValue(true);
    type('A10', 'gros');
    await flush();
    window.dispatchEvent(new Event('pagehide'));
    await flush();
    spy.mockRestore();
    expect(JSON.parse(localStorage.getItem(DRAFT)!)).toEqual({ inStore: true });
    api.storeGet.mockResolvedValue(api.storeSet.mock.calls[api.storeSet.mock.calls.length - 1][1]);
    await mount();
    expect(cell('A10').textContent).toBe('gros');
  });

  it('gives a new sheet a name that is not taken, and sends the other sheets for links', async () => {
    const ctrl = await mount();
    api.readXlsxRust.mockResolvedValue({ title: 't', sheets: [{ name: 'Feuille 2', cells: { A1: '=Autre!B1' } }, { name: 'Autre', cells: { B1: '5' } }], warnings: [] });
    await ctrl.openXlsxPath('C:/t.xlsx');
    expect(api.calcSheetRust.mock.calls[api.calcSheetRust.mock.calls.length - 1][0]['Autre!B1']).toBe('5');
    q('#rsAddSheetBtn').click();
    q('#rsAddSheetBtn').click();
    await flush();
    expect([...root.querySelectorAll('[data-sh-idx]')].map((b) => b.textContent)).toEqual(['Feuille 2', 'Autre', 'Feuille 3', 'Feuille 4']);
  });
});
