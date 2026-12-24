/** Settings described as a list: each one is shown with its label and saved as soon as it changes. */
import { errText, esc, ToolCtx } from './api';

type Opts = Record<string, any>;
export interface Field {
  /** Name of the option; "timer.minutes" is saved inside "timer". */
  key: string;
  label: string;
  /** 'time' is kept as minutes since midnight. */
  type: 'check' | 'select' | 'number' | 'text' | 'color' | 'time' | 'file';
  def: string | number | boolean;
  choices?: [string | number, string][];
  min?: number; max?: number; step?: number | 'any';
  unit?: string;
  hint?: string;
  /** Extensions, for a file. */
  files?: string[];
  show?: (get: (key: string) => any) => boolean;
}

export const readOpt = (o: Opts, key: string): any => key.split('.').reduce<any>((v, k) => v?.[k], o);
const patch = (o: Opts, key: string, v: unknown): Opts => {
  const [a, b] = key.split('.');
  return b ? { [a]: { ...(o[a] || {}), [b]: v } } : { [a]: v };
};
export const clock = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

export function fields(host: HTMLElement, ctx: ToolCtx, list: Field[], after?: (key: string) => void) {
  const get = (key: string) => readOpt(ctx.opts, key) ?? list.find((f) => f.key === key)?.def;
  const box = document.createElement('div');
  box.style.cssText = 'display:grid;gap:9px;';
  host.append(box);

  const input = (f: Field, id: string) => {
    const v = get(f.key), at = `id="${id}" data-key="${esc(f.key)}"`;
    if (f.type === 'select') return `<select class="t-select" ${at}>${f.choices!.map(([c, t]) => `<option value="${esc(c)}" ${String(c) === String(v) ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
    if (f.type === 'number') return `<input class="t-input" type="number" style="width:110px;" ${at} min="${f.min ?? ''}" max="${f.max ?? ''}" step="${f.step ?? 1}" value="${esc(v)}" />${f.unit ? `<span class="t-muted">${esc(f.unit)}</span>` : ''}`;
    if (f.type === 'time') return `<input class="t-input" type="time" style="width:120px;" ${at} value="${clock(Number(v))}" />`;
    if (f.type === 'color') return `<input type="color" ${at} value="${esc(v)}" style="width:44px;height:30px;padding:2px;" />`;
    return `<input class="t-input" type="text" ${at} value="${esc(v)}" style="width:260px;" />${f.type === 'file' ? `<button type="button" class="t-btn t-btn-sm" data-browse="${esc(f.key)}">Parcourir…</button>` : ''}`;
  };
  box.innerHTML = list.map((f, i) => {
    const id = `wt-${ctx.id}-${i}`, hint = f.hint ? `<div class="t-muted">${esc(f.hint)}</div>` : '';
    return f.type === 'check'
      ? `<div data-field="${esc(f.key)}"><label class="t-row"><input type="checkbox" id="${id}" data-key="${esc(f.key)}" ${get(f.key) ? 'checked' : ''} /> ${esc(f.label)}</label>${hint}</div>`
      : `<div data-field="${esc(f.key)}"><div class="t-row"><label for="${id}" style="min-width:190px;">${esc(f.label)}</label>${input(f, id)}</div>${hint}</div>`;
  }).join('');

  const seen = () => box.querySelectorAll<HTMLElement>('[data-field]').forEach((d) => {
    const f = list.find((x) => x.key === d.dataset.field)!;
    d.hidden = !!f.show && !f.show(get);
  });
  async function save(el: HTMLInputElement) {
    const f = list.find((x) => x.key === el.dataset.key)!;
    let v: unknown = el.value;
    if (f.type === 'check') v = el.checked;
    if (f.type === 'time') { const [h, m] = el.value.split(':').map(Number); v = h * 60 + m; }
    if (f.type === 'number') v = Math.min(f.max ?? Infinity, Math.max(f.min ?? -Infinity, el.valueAsNumber));
    if (f.type === 'select' && typeof f.def === 'number') v = Number(el.value);
    if (typeof v === 'number' && !Number.isFinite(v)) { // emptied: back to what is saved
      const old = get(f.key);
      el.value = f.type === 'time' ? clock(Number(old)) : String(old);
      return;
    }
    if (f.type === 'number') el.value = String(v);
    try { await ctx.setOpts(patch(ctx.opts, f.key, v)); } catch (e) { ctx.toast(errText(e)); }
    seen();
    after?.(f.key);
  }
  box.addEventListener('change', (e) => { const el = e.target as HTMLInputElement; if (el.dataset.key) void save(el); });
  box.addEventListener('click', async (e) => {
    const key = (e.target as HTMLElement).dataset.browse;
    if (!key) return;
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const f = list.find((x) => x.key === key)!;
      const p = await open({ multiple: false, filters: [{ name: f.label, extensions: f.files || [] }] });
      if (typeof p !== 'string') return;
      const el = box.querySelector<HTMLInputElement>(`[data-key="${key}"]`)!;
      el.value = p;
      await save(el);
    } catch (err) { ctx.toast(errText(err)); }
  });
  seen();
  return box;
}

export const title = (host: HTMLElement, text: string) => {
  const h = document.createElement('h4');
  h.style.cssText = 'margin:14px 0 8px;font-size:.9rem;';
  h.textContent = text;
  host.append(h);
};

/** Folded list of keys: [keys, what they do]. */
export const keyHelp = (host: HTMLElement, name: string, rows: [string, string][]) => {
  const d = document.createElement('details');
  d.style.marginTop = '12px';
  d.innerHTML = `<summary style="cursor:pointer;">${esc(name)}</summary><table style="margin-top:6px;font-size:.84rem;border-spacing:0 3px;">${rows.map(([k, t]) => `<tr><td style="padding-right:18px;white-space:nowrap;"><strong>${esc(k)}</strong></td><td class="t-muted">${esc(t)}</td></tr>`).join('')}</table>`;
  host.append(d);
};
