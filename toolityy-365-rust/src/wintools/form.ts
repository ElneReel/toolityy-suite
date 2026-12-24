/** Settings of a tool from a simple list, saved as soon as they change. */
import { errText, esc, ToolCtx } from './api';

type Opts = Record<string, any>;
interface Base { k: string; label: string; /** Shown only when this is true. */ when?: (o: Opts) => boolean }
export type Field =
  | { title: string; when?: (o: Opts) => boolean }
  | (Base & { type: 'check'; def: boolean })
  | (Base & { type: 'num'; def: number; min: number; max: number; step?: number; unit?: string })
  | (Base & { type: 'color'; def: string })
  | (Base & { type: 'select'; def: string | number; choices: [string | number, string][] })
  | (Base & { type: 'lines'; def: string; hint: string });

/** Fields several tools share. */
export const EXCLUDE: Field = { k: 'exclude', label: 'Applications à ignorer', type: 'lines', def: '', hint: 'Un nom par ligne, par exemple notepad.exe' };
export const GAMES: Field = { k: 'notInGames', label: 'Ne rien faire pendant un jeu en plein écran', type: 'check', def: true };

/** Values in force: the user's, else the defaults. */
export function valuesOf(fields: Field[], opts: Opts): Opts {
  const o: Opts = { ...opts };
  for (const f of fields) if ('k' in f && (o[f.k] === undefined || o[f.k] === null)) o[f.k] = f.def;
  return o;
}

function control(f: Exclude<Field, { title: string }>, v: any, id: string): string {
  const label = `<span style="min-width:210px;display:inline-block;">${esc(f.label)}</span>`;
  switch (f.type) {
    case 'check': return `<label class="t-row" for="${id}"><input type="checkbox" id="${id}" ${v ? 'checked' : ''} /> ${esc(f.label)}</label>`;
    case 'num': return `<label class="t-row" for="${id}">${label} <input class="t-input" type="number" id="${id}" value="${esc(v)}" min="${f.min}" max="${f.max}" step="${f.step ?? 1}" style="width:96px;" />${f.unit ? ` <span class="t-muted">${esc(f.unit)}</span>` : ''}</label>`;
    case 'color': return `<label class="t-row" for="${id}">${label} <input type="color" id="${id}" value="${esc(v)}" /></label>`;
    case 'select': return `<label class="t-row" for="${id}">${label} <select class="t-select" id="${id}" style="width:auto;max-width:100%;">${f.choices.map(([c, t]) => `<option value="${esc(c)}" ${String(c) === String(v) ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`;
    case 'lines': return `<label for="${id}" style="display:block;margin-bottom:4px;">${esc(f.label)}</label><textarea class="t-input" id="${id}" rows="3" placeholder="${esc(f.hint)}" spellcheck="false" style="width:100%;max-width:420px;height:auto;">${esc(v)}</textarea>`;
  }
}

let next = 0;

export function form(host: HTMLElement, ctx: ToolCtx, fields: Field[]): void {
  const base = `wtf${++next}`;
  const show = () => {
    const o = valuesOf(fields, ctx.opts);
    host.querySelectorAll<HTMLElement>('[data-f]').forEach((d) => { const w = fields[Number(d.dataset.f)].when; d.hidden = !!w && !w(o); });
  };
  const draw = () => {
    const o = valuesOf(fields, ctx.opts);
    host.innerHTML = fields.map((f, i) => ('k' in f
      ? `<div data-f="${i}" style="margin-bottom:8px;">${control(f, o[f.k], `${base}_${i}`)}</div>`
      : `<h5 data-f="${i}" style="margin:14px 0 8px;font-size:.9rem;">${esc(f.title)}</h5>`)).join('') + '<button type="button" class="t-btn t-btn-sm" data-reset>Réglages d’origine</button>';
    show();
  };
  const save = async (patch: Opts) => {
    try { await ctx.setOpts(patch); } catch (e) { ctx.toast(errText(e)); }
    show();
  };
  host.onchange = (e) => {
    const el = e.target as HTMLInputElement, d = el.closest<HTMLElement>('[data-f]');
    const f = d && fields[Number(d.dataset.f)];
    if (!f || !('k' in f)) return;
    let v: unknown = el.value;
    if (f.type === 'check') v = el.checked;
    if (f.type === 'num') {
      const n = Number(el.value);
      v = el.value.trim() && Number.isFinite(n) ? Math.min(f.max, Math.max(f.min, n)) : f.def;
      el.value = String(v);
    }
    if (f.type === 'select' && typeof f.def === 'number') v = Number(el.value);
    void save({ [f.k]: v });
  };
  host.onclick = (e) => {
    if (!(e.target as HTMLElement).closest('[data-reset]')) return;
    void save(Object.fromEntries(fields.flatMap((f) => ('k' in f ? [[f.k, f.def]] : [])))).then(draw);
  };
  draw();
}
