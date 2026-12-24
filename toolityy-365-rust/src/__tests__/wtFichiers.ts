/** Fake program for the page tests of the file tools. */
import { beforeEach, vi } from 'vitest';

export const env = { answers: {} as Record<string, any>, opts: {} as Record<string, any>, picked: null as any, selection: null as any };
export const calls: [string, any][] = [];
export const toasts: string[] = [];
export const heard: Record<string, (e: any) => void> = {};
export const destroyed = vi.fn();

export const dialog = { open: async () => env.picked, save: async () => env.picked };
export const events = { listen: async (n: string, f: any) => { heard[n] = f; return () => {}; } };
export const windows = { getCurrentWindow: () => ({ destroy: destroyed, onFocusChanged: async () => () => {} }) };
export const core = {
  convertFileSrc: (p: string) => `asset://${p}`,
  invoke: async (c: string) => { if (c !== 'wt_take_selection') return null; const s = env.selection; env.selection = null; return s; }
};

export const ctx: any = {
  id: 'x', get opts() { return env.opts; }, toast: (m: string) => { toasts.push(m); }, run: async () => {},
  setOpts: async (p: any) => { calls.push(['setOpts', p]); Object.assign(env.opts, p); },
  call: async (m: string, a: any) => {
    calls.push([m, structuredClone(a)]);
    const r = env.answers[m], v = typeof r === 'function' ? r(a) : r;
    if (v instanceof Error) throw v;
    return structuredClone(v ?? null);
  }
};
export const host = () => document.getElementById('r')!;
export const $ = <T extends HTMLElement = HTMLInputElement>(s: string) => host().querySelector(s) as T;
export const tick = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0)); };
export const set = (s: string, v: string, ev = 'input') => { $(s).value = v; $(s).dispatchEvent(new Event(ev, { bubbles: true })); };
export const submit = async () => { $('form').dispatchEvent(new Event('submit', { cancelable: true })); await tick(); };
export const sent = (m: string) => calls.filter((c) => c[0] === m).map((c) => c[1]);
export const sayNo = () => { (window.confirm as any).mockReturnValueOnce(false); };

beforeEach(() => {
  calls.length = toasts.length = 0;
  env.answers = {}; env.opts = {}; env.picked = env.selection = null;
  destroyed.mockClear();
  document.body.innerHTML = '<div id="r"></div>';
  window.confirm = vi.fn(() => true);
});
