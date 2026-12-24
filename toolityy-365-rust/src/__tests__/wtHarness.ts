/** What the tool pages receive, without the program behind. */
import { ToolCtx } from '../wintools/api';

export function fake(id: string, answers: Record<string, unknown> = {}, opts: Record<string, any> = {}) {
  document.body.innerHTML = '<div id="h"></div>';
  const calls: [string, any][] = [], toasts: string[] = [];
  const ctx: ToolCtx = {
    id, opts,
    setOpts: async (p) => { ctx.opts = { ...ctx.opts, ...p }; },
    call: async (m: string, a?: any) => {
      calls.push([m, a]);
      const r = answers[m];
      if (r instanceof Error) throw r.message;
      return (typeof r === 'function' ? r(a) : r) as any;
    },
    run: async () => {},
    toast: (m) => { toasts.push(m); }
  };
  return { host: document.getElementById('h')!, ctx, calls, toasts };
}
export const tick = () => new Promise((r) => setTimeout(r, 0));
export const find = <T extends HTMLElement = HTMLInputElement>(s: string) => document.querySelector(s) as T;
export async function change(s: string, value: string | boolean) {
  const el = find(s);
  if (typeof value === 'boolean') el.checked = value; else el.value = value;
  el.dispatchEvent(new Event('change', { bubbles: true }));
  await tick();
}
