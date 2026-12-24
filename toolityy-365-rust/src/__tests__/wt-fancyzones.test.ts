// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => null }));
import { panel } from '../wintools/tools/fancyzones';
import { dividers, drag, FULL, merge, slide, split, Zone } from '../wintools/zones';

const area = (z: Zone[]) => z.reduce((a, r) => a + (r[2] - r[0]) * (r[3] - r[1]), 0);
const four: Zone[] = [[0, 0, 5000, 5000], [5000, 0, FULL, 5000], [0, 5000, 5000, FULL], [5000, 5000, FULL, FULL]];

it('cuts and joins tiles without a hole', () => {
  const two = split([[0, 0, FULL, FULL]], 0, 'x')!;
  expect(two).toEqual([[0, 0, 5000, FULL], [5000, 0, FULL, FULL]]);
  expect(split([[0, 0, 700, FULL]], 0, 'x')).toBeNull();
  const three = split(two, 1, 'y')!;
  expect(area(three)).toBe(FULL * FULL);
  expect(merge(three, [0, 1])).toEqual([[0, 0, FULL, FULL]]); // the third one is needed
  expect(merge(three, [1, 2])).toEqual(two);
  expect(merge(three, [1])).toBe(three);
});

it('moves lines in one piece', () => {
  // Each line of a 2 × 2 grid is cut by the other one.
  expect(dividers(four).map((d) => [d.axis, d.from, d.to])).toEqual([['x', 0, 5000], ['x', 5000, FULL], ['y', 0, 5000], ['y', 5000, FULL]]);
  const uneven: Zone[] = [[0, 0, 5000, FULL], [5000, 0, FULL, 3000], [5000, 3000, FULL, FULL]];
  const [v, h] = dividers(uneven);
  expect([v.before, v.after, h.axis]).toEqual([[0], [1, 2], 'y']);
  const moved = slide(uneven, v, 7000);
  expect(moved.map((z) => z[0])).toEqual([0, 7000, 7000]);
  expect(area(moved)).toBe(FULL * FULL);
  expect(slide(uneven, v, 99999)[0][2]).toBe(v.max);
  // Close to the other half, it lines up with it.
  const top = slide(four, dividers(four)[0], 6000);
  expect(slide(top, dividers(top).find((d) => d.at === 6000)!, 5040)).toEqual(four);
});

it('keeps free zones on the screen', () => {
  expect(drag([1000, 1000, 3000, 3000], -5000, 9000, '')).toEqual([0, 8000, 2000, FULL]);
  expect(drag([1000, 1000, 3000, 3000], 9000, -9000, 'ne')).toEqual([1000, 0, FULL, 3000]);
  expect(drag([1000, 1000, 3000, 3000], 9000, 0, 'w')).toEqual([2600, 1000, 3000, 3000]);
});

let calls: [string, any][], state: any;
const ctx: any = {
  id: 'fancyzones', opts: {}, toast: vi.fn(), call: async (m: string, a: any) => {
    calls.push([m, a]);
    if (m === 'template') return [[0, 0, 5000, FULL], [5000, 0, FULL, FULL]];
    if (m === 'apply') state.monitors.forEach((x: any) => { if (a.everywhere || x.key === a.monitor) x.applied = a.applied; });
    if (m === 'saveLayout') { const l = { ...a.layout, id: a.layout.id || 'new' }; state.layouts = [...state.layouts.filter((x: any) => x.id !== l.id), l]; }
    if (m === 'deleteLayout') state.layouts = state.layouts.filter((x: any) => x.id !== a.id);
    return structuredClone(state);
  }
};
const applied = { layout: 'priority', count: 3, spacing: 16, radius: 20 };
const tick = () => new Promise((r) => setTimeout(r, 0));
const $ = <T extends HTMLElement>(s: string) => document.querySelector<T>(s)!;
const last = (m: string) => calls.filter((c) => c[0] === m).pop()?.[1];
const key = (s: string, k: string, more = {}) => $(s).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more }));

beforeEach(async () => {
  calls = [];
  (globalThis as any).CSS ??= { escape: (s: string) => s };
  state = {
    monitors: [{ key: 'A', name: 'Écran 1', width: 1920, height: 1040, scale: 1, primary: true, applied }, { key: 'B', name: '<b>2</b>', width: 1280, height: 984, scale: 1.25, primary: false, applied }],
    layouts: [{ id: 'l1', name: '<img src=x>', free: false, zones: four, spacing: 8, radius: 20, key: 2 }]
  };
  document.body.innerHTML = '<div id="h"></div>';
  await panel($('#h'), ctx);
});

it('applies a layout to the chosen screen, or to all', async () => {
  expect(document.querySelector('img, h3 b')).toBeNull();
  $('[data-mon="B"]').click(); await tick();
  $('[data-use="columns"]').click(); await tick();
  expect(last('apply')).toEqual({ monitor: 'B', everywhere: false, applied: { ...applied, layout: 'columns' } });
  const n = $<HTMLInputElement>('[data-num="count"]');
  n.value = '99'; n.dispatchEvent(new Event('change')); await tick();
  expect(last('apply').applied.count).toBe(40);
  $('[data-all]').click(); await tick();
  expect(last('apply')).toMatchObject({ everywhere: true, applied: { layout: 'columns' } });
});

it('edits a grid with the keyboard and uses the new layout at once', async () => {
  $('[data-custom]').click(); await tick();
  key('[data-line="0"]', 'ArrowRight');
  expect($('[data-line="0"]').getAttribute('aria-valuenow')).toBe('51');
  $('[data-do="y"]').click();
  expect(document.querySelectorAll('[data-i]')).toHaveLength(3);
  $<HTMLInputElement>('#zName').value = 'À moi'; $<HTMLSelectElement>('#zKey').value = '4';
  $('#zSave').click(); await tick(); await tick();
  expect(last('saveLayout').layout).toMatchObject({ id: '', name: 'À moi', key: 4, free: false, spacing: 16, zones: [[0, 0, 5100, 5000], [0, 5000, 5100, FULL], [5100, 0, FULL, FULL]] });
  expect(last('apply').applied.layout).toBe('new');
});

it('joins the zones chosen with Ctrl', async () => {
  $('[data-edit="l1"]').click(); await tick();
  expect($<HTMLButtonElement>('[data-do="merge"]').disabled).toBe(true);
  key('[data-i="1"]', 'Enter', { ctrlKey: true });
  $('[data-do="merge"]').click();
  expect(document.querySelectorAll('[data-i]')).toHaveLength(3);
  $('#zCancel').click(); await tick();
  expect(last('saveLayout')).toBeUndefined();
});

it('moves free zones by pointer, keys and numbers', async () => {
  $('[data-new="free"]').click(); await tick();
  key('[data-i="0"]', 'ArrowLeft'); key('[data-i="0"]', 'ArrowDown', { shiftKey: true });
  const w = $<HTMLInputElement>('[data-z="2"]'); w.value = '960'; w.dispatchEvent(new Event('change', { bubbles: true }));
  $('#zStage').getBoundingClientRect = () => ({ width: 1000, height: 500 }) as DOMRect;
  $('[data-i="0"]').dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 0, clientY: 0 }));
  window.dispatchEvent(new MouseEvent('pointermove', { clientX: 100, clientY: 50 }));
  window.dispatchEvent(new MouseEvent('pointerup'));
  window.dispatchEvent(new MouseEvent('pointermove', { clientX: 900, clientY: 50 }));
  $('[data-do="add"]').click();
  $('#zSave').click(); await tick();
  expect(last('saveLayout').layout).toMatchObject({ free: true, zones: [[1900, 2000, 6900, 8100], [1400, 1400, 5400, 5400]] });
});

it('asks before it deletes', async () => {
  window.confirm = vi.fn(async () => false) as any;
  $('[data-del="l1"]').click(); await tick();
  expect(last('deleteLayout')).toBeUndefined();
  window.confirm = vi.fn(async () => true) as any;
  $('[data-del="l1"]').click(); await tick(); await tick();
  expect(last('deleteLayout')).toEqual({ id: 'l1' });
  expect(document.body.textContent).toContain('Aucune pour le moment');
});
