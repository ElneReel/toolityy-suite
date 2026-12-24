import { errText, ToolCtx } from '../api';
import { Field, form } from '../form';

export const FIELDS: Field[] = [
  { k: 'typing', label: 'Cacher quand je tape', type: 'check', def: true },
  { k: 'idle', label: 'Cacher quand la souris ne bouge plus', type: 'check', def: false },
  { k: 'seconds', label: 'Après', type: 'num', def: 5, min: 1, max: 60, unit: 'secondes', when: (o) => o.idle }
];

export function options(host: HTMLElement, ctx: ToolCtx) {
  host.innerHTML = '<div data-form></div><button type="button" class="t-btn t-btn-sm" data-restore style="margin-top:10px;">Le pointeur a disparu ? Le remettre</button>';
  form(host.querySelector('[data-form]') as HTMLElement, ctx, FIELDS);
  host.querySelector('[data-restore]')!.addEventListener('click', async () => {
    try { await ctx.call('restore'); ctx.toast('Pointeur remis.'); } catch (e) { ctx.toast(errText(e)); }
  });
}
