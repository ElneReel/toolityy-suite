// @vitest-environment jsdom
// @ts-ignore: Node module, only used by this test
import { existsSync, readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => null }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
import { Field, form, valuesOf } from '../wintools/form';
import { loadTool, ToolCtx } from '../wintools/api';

const IDS = ['alwaysontop', 'fancyzones', 'grabmove', 'windowhopper', 'findmouse', 'highlighter', 'crosshairs', 'mousejump', 'cursorwrap', 'cursorhide', 'mouselock'];
const rust = (id: string): string => { const d = `src-tauri/src/wintools/tools/${id}`; return readFileSync(existsSync(`${d}.rs`) ? `${d}.rs` : `${d}/mod.rs`, 'utf8'); };
const ctxOf = (opts: any = {}) => {
  const saved: any[] = [];
  const ctx: ToolCtx = { id: 'x', opts, setOpts: async (p) => { saved.push(p); ctx.opts = { ...ctx.opts, ...p }; }, call: vi.fn(async () => null) as any, run: async () => {}, toast: vi.fn() };
  return { ctx, saved };
};
const change = (el: Element, v: string | boolean) => { if (typeof v === 'boolean') (el as HTMLInputElement).checked = v; else (el as HTMLInputElement).value = v; el.dispatchEvent(new Event('change', { bubbles: true })); };

it.each(IDS)('%s: same options, defaults and limits as the program', async (id) => {
  const fields = ((await loadTool(id)) as any).FIELDS as Field[], src = rust(id).split('mod tests')[0];
  const flags = new Map([...src.matchAll(/flag\(\w+, "(\w+)", (\w+)\)/g)].map((m) => [m[1], m[2] === 'true']));
  const nums = new Map([...src.matchAll(/num\(\w+, "(\w+)", ([\d._]+), ([\d._]+), ([\d._]+)\)/g)].map((m) => [m[1], m.slice(2).map((n) => Number(n.replace(/_/g, '')))]));
  const colors = new Map([...src.matchAll(/(?:color_opt\(o, |pick\()"(\w+)", "(#\w+)"/g)].map((m) => [m[1], m[2]]));
  for (const f of fields) {
    if (!('k' in f)) continue;
    expect(src, `${id}.${f.k}`).toContain(`"${f.k}"`);
    if (f.type === 'check') expect(flags.get(f.k), f.k).toBe(f.def);
    if (f.type === 'num' && nums.has(f.k)) expect([f.def, f.min, f.max], f.k).toEqual(nums.get(f.k));
    if (f.type === 'select' && typeof f.def === 'number') expect([f.def, 0, f.choices.length - 1], f.k).toEqual(nums.get(f.k));
    if (f.type === 'color' && colors.has(f.k)) expect(colors.get(f.k), f.k).toBe(f.def);
  }
  for (const k of [...flags.keys(), ...nums.keys(), ...colors.keys()]) expect(fields.some((f) => 'k' in f && f.k === k), `${id}: ${k} has no control`).toBe(true);
});

it.each(IDS)('%s: every control has a label and is safe', async (id) => {
  const host = document.createElement('div'), { ctx } = ctxOf({ exclude: '</textarea><img src=x>' });
  await (await loadTool(id)).options!(host, ctx);
  expect(host.querySelector('img')).toBeNull();
  for (const c of host.querySelectorAll('input,select,textarea')) expect(host.querySelector(`label[for="${c.id}"]`)?.textContent?.trim(), c.id).toBeTruthy();
});

it('saves, keeps numbers in their limits, hides what is not useful and resets', async () => {
  const fields: Field[] = [
    { k: 'a', label: 'A', type: 'check', def: false }, { k: 'n', label: 'N', type: 'num', def: 5, min: 1, max: 9, when: (o) => o.a },
    { k: 's', label: 'S', type: 'select', def: 0, choices: [[0, 'x'], [1, 'y']] }
  ];
  const host = document.createElement('div'), { ctx, saved } = ctxOf();
  form(host, ctx, fields);
  const [a, n] = host.querySelectorAll('input'), row = n.closest<HTMLElement>('[data-f]')!;
  expect(row.hidden).toBe(true);
  change(a, true); await Promise.resolve(); await Promise.resolve();
  expect(row.hidden).toBe(false);
  change(n, '50'); expect(n.value).toBe('9');
  change(n, ''); expect(n.value).toBe('5');
  change(host.querySelector('select')!, '1');
  expect(saved).toEqual([{ a: true }, { n: 9 }, { n: 5 }, { s: 1 }]);
  host.querySelector<HTMLElement>('[data-reset]')!.click(); await new Promise((r) => setTimeout(r));
  expect(ctx.opts).toEqual({ a: false, n: 5, s: 0 });
  expect(host.querySelector('input')!.checked).toBe(false);
  expect(valuesOf(fields, { n: null })).toEqual({ a: false, n: 5, s: 0 });
});

it('puts the pointer back on request', async () => {
  const host = document.createElement('div'), { ctx } = ctxOf();
  await (await loadTool('cursorhide')).options!(host, ctx);
  host.querySelector<HTMLElement>('[data-restore]')!.click(); await new Promise((r) => setTimeout(r));
  expect(ctx.call).toHaveBeenCalledWith('restore');
  expect(ctx.toast).toHaveBeenCalledWith('Pointeur remis.');
});
