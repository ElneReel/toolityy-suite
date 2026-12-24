import { open } from '@tauri-apps/plugin-dialog';
import { listen } from '@tauri-apps/api/event';
import { errText, esc, ToolCtx, wt } from '../api';

interface Proc { pid: number; name: string; title: string; service: boolean; path: string | null; user: string | null; count: number; files: string[]; canEnd: boolean; self: boolean }

export function options(host: HTMLElement, ctx: ToolCtx) {
  host.innerHTML = '<p class="t-muted" style="margin:0 0 12px;">Clic droit sur un fichier ou un dossier, puis « Qui bloque cet élément ? ».</p><div data-main></div>';
  mount(host.querySelector('[data-main]')!, ctx, []);
}

export async function panel(host: HTMLElement, ctx: ToolCtx) {
  const take = async () => (await wt.takeSelection(ctx.id))?.files;
  const m = mount(host, ctx, (await take()) || []);
  await listen('wt-selection', async () => { const f = await take(); if (f) m.set(f); });
}

function mount(host: HTMLElement, ctx: ToolCtx, first: string[]) {
  let paths = first;
  let run = 0;
  host.innerHTML = `
    <div class="t-row" style="gap:8px;flex-wrap:wrap;">
      <button type="button" class="t-btn" data-file>Choisir des fichiers…</button>
      <button type="button" class="t-btn" data-dir>Choisir un dossier…</button>
      <button type="button" class="t-btn" data-again>Chercher à nouveau</button>
    </div>
    <p data-paths class="t-muted" style="word-break:break-all;"></p>
    <div data-list role="status"></div>`;
  const list = host.querySelector('[data-list]') as HTMLElement;

  async function search() {
    host.querySelector('[data-paths]')!.textContent = paths.length > 3 ? `${paths[0]} et ${paths.length - 1} autres` : paths.join('\n');
    (host.querySelector('[data-again]') as HTMLButtonElement).disabled = !paths.length;
    if (!paths.length) { list.innerHTML = ''; return; }
    const mine = ++run;
    list.innerHTML = '<p>Recherche…</p>';
    try {
      const r = await ctx.call<Proc[]>('find', { paths });
      if (mine === run) paint(r);
    } catch (e) { if (mine === run) list.innerHTML = `<p>${esc(errText(e))}</p>`; }
  }

  function paint(r: Proc[]) {
    list.innerHTML = r.length ? r.map((p) => `
      <div class="t-card" style="margin-bottom:8px;padding:12px 14px;">
        <div class="t-between"><div style="min-width:0;"><strong>${esc(p.title || p.name)}</strong> <span class="t-muted">${esc(p.name)} · n° ${p.pid}${p.user ? ` · ${esc(p.user)}` : ''}${p.service ? ' · service Windows' : ''}</span></div>
          ${p.canEnd ? `<button type="button" class="t-btn t-btn-sm t-btn-danger" data-end="${p.pid}">Arrêter</button>` : `<span class="t-muted">${p.self ? 'C’est Toolityy Suite' : 'Protégé par Windows'}</span>`}</div>
        ${p.path ? `<div class="t-muted" style="word-break:break-all;font-size:.8rem;">${esc(p.path)}</div>` : ''}
        <details style="margin-top:6px;"><summary>${p.count > 1 ? `${p.count} éléments utilisés` : '1 élément utilisé'}</summary>
          <ul style="margin:6px 0 0;word-break:break-all;">${p.files.map((f) => `<li>${esc(f)}</li>`).join('')}${p.count > p.files.length ? `<li>… et ${p.count - p.files.length} autres</li>` : ''}</ul></details>
      </div>`).join('') : '<p>Aucun programme trouvé. Un programme ouvert en administrateur peut rester caché.</p>';
    list.querySelectorAll<HTMLButtonElement>('[data-end]').forEach((b) => b.addEventListener('click', async () => {
      const p = r.find((x) => x.pid === Number(b.dataset.end))!;
      if (!(await window.confirm(`Arrêter ${p.title || p.name} ? Ce qui n’est pas enregistré dans ce programme sera perdu.`))) return;
      b.disabled = true;
      try { await ctx.call('end', { pid: p.pid }); ctx.toast('Programme arrêté.'); } catch (e) { ctx.toast(errText(e)); }
      await search();
    }));
  }

  const pick = async (directory: boolean) => {
    const r = await open({ directory, multiple: !directory });
    if (r) { paths = Array.isArray(r) ? r : [r]; await search(); }
  };
  host.querySelector('[data-file]')!.addEventListener('click', () => void pick(false));
  host.querySelector('[data-dir]')!.addEventListener('click', () => void pick(true));
  host.querySelector('[data-again]')!.addEventListener('click', () => void search());
  void search();
  return { set: (p: string[]) => { paths = p; void search(); } };
}
