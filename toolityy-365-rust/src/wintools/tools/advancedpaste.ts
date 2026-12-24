/** Advanced Paste: choose the shape of what is pasted. */
import { errText, esc, ToolCtx } from '../api';

const FORMATS: Record<string, [string, string]> = {
  plain: ['Texte simple', 'Sans couleur ni mise en forme'], markdown: ['Markdown', 'Garde les titres, listes et tableaux'], json: ['JSON', 'Depuis un tableau, un CSV, un XML ou un INI'], ocr: ['Texte de l’image', 'Lu sur ce PC'],
  txt: ['Fichier .txt', ''], html: ['Fichier .html', ''], png: ['Fichier .png', ''], jpg: ['Fichier .jpg', ''], mp3: ['Son .mp3', 'Converti sur ce PC'], mp4: ['Vidéo .mp4', 'Convertie sur ce PC']
};
interface State { formats: string[]; preview: string | null; image: boolean; files: string[] }

export function options(host: HTMLElement, ctx: ToolCtx) {
  const o = ctx.opts;
  const box = (k: string, on: boolean, t: string) => `<label class="t-row"><input type="checkbox" data-o="${k}" ${on ? 'checked' : ''} /> ${t}</label>`;
  host.innerHTML = `<div style="display:grid;gap:10px;">
    ${box('restore', !!o.restore, 'Remettre ce qui était copié après le collage')}
    ${box('preview', o.preview !== false, 'Montrer ce qui est copié dans la fenêtre')}
    ${box('keep', !!o.keep, 'Laisser la fenêtre ouverte quand je clique ailleurs')}
    ${box('jsonHeader', !!o.jsonHeader, 'JSON : la première ligne d’un tableau donne les noms')}
    <label class="t-row">Qualité des images .jpg <input class="t-input" type="number" data-o="quality" min="1" max="100" value="${Number(o.quality ?? 90)}" style="width:80px;" /></label></div>`;
  host.querySelectorAll<HTMLInputElement>('[data-o]').forEach((c) => c.addEventListener('change', () => {
    let v: unknown = c.checked;
    if (c.type === 'number') { v = Math.min(100, Math.max(1, Math.round(Number(c.value)) || 90)); c.value = String(v); }
    ctx.setOpts({ [c.dataset.o!]: v }).catch((e) => ctx.toast(errText(e)));
  }));
}

export async function panel(host: HTMLElement, ctx: ToolCtx) {
  let formats: string[] = [];
  let busy = false;
  const hide = () => void ctx.call('hide').catch(() => {});
  const paste = async (f?: string) => {
    if (!f || busy) return;
    busy = true;
    try { await ctx.call('paste', { format: f }); } catch (e) { ctx.toast(errText(e)); }
    busy = false;
  };
  async function paint() {
    let s: State;
    try { s = await ctx.call<State>('state'); } catch (e) { host.innerHTML = `<div class="t-card" style="margin:12px;">${esc(errText(e))}</div>`; formats = []; return; }
    formats = s.formats.filter((f) => FORMATS[f]);
    const what = s.preview ? `<div style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:84px;overflow:hidden;">${esc(s.preview)}</div>` : s.files.length ? esc(s.files.join(', ')) : s.image ? 'Une image' : formats.length ? 'Contenu masqué' : 'Rien à coller';
    host.innerHTML = `<div style="padding:12px;display:grid;gap:8px;">
      <div class="t-between"><strong>Coller en…</strong><button type="button" class="t-btn t-btn-sm" data-hide aria-label="Fermer">✕</button></div>
      <div class="t-card t-muted" style="padding:10px;">${what}</div>
      <div role="group" aria-label="Formats" style="display:grid;gap:4px;">${formats.map((f, i) => `<button type="button" class="t-btn" data-f="${f}" style="justify-content:flex-start;text-align:left;"><span class="t-muted" style="width:18px;">${(i + 1) % 10}</span> <span>${FORMATS[f][0]}${FORMATS[f][1] ? ` <span class="t-muted">— ${FORMATS[f][1]}</span>` : ''}</span></button>`).join('')}</div></div>`;
    host.querySelector('[data-hide]')!.addEventListener('click', hide);
    const all = [...host.querySelectorAll<HTMLButtonElement>('[data-f]')];
    all.forEach((b) => b.addEventListener('click', () => void paste(b.dataset.f)));
    (all[0] || host.querySelector<HTMLElement>('[data-hide]'))?.focus();
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); hide(); return; }
    const digit = /^(?:Digit|Numpad)(\d)$/.exec(e.code)?.[1];
    if (digit && !e.ctrlKey && !e.altKey) { e.preventDefault(); void paste(formats[(Number(digit) + 9) % 10]); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const l = [...host.querySelectorAll<HTMLElement>('[data-f]')], i = l.indexOf(document.activeElement as HTMLElement);
      if (l.length) l[(Math.max(i, 0) + (e.key === 'ArrowDown' ? 1 : l.length - 1)) % l.length].focus();
    }
  });
  const { listen } = await import('@tauri-apps/api/event');
  await listen('wt-panel-shown', () => void paint());
  window.addEventListener('blur', () => { if (!ctx.opts.keep) hide(); });
  await paint();
}
