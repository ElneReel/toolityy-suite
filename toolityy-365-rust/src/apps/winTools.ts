import { GROUPS, toolText } from '../wintools/catalog';
import { comboFromEvent, configOf, errText, esc, loadTool, ToolCtx, ToolState, WinToolsState, wt } from '../wintools/api';

type Toast = (msg: string) => void;

export interface WinToolsController { open: (toolId: string) => void }

const KEY_FR: Record<string, string> = { Shift: 'Maj', Space: 'Espace', Enter: 'Entrée', Esc: 'Échap', Delete: 'Suppr', Insert: 'Inser', Left: '←', Up: '↑', Right: '→', Down: '↓', Home: 'Début', End: 'Fin' };
export const showKeys = (k: string) => k.split('+').map((p) => KEY_FR[p] || p).join(' + ');

/** Why a shortcut does not work, or ''. */
export function keyProblem(t: ToolState, h: ToolState['hotkeys'][number]): string {
  if (h.duplicateOf) return `Déjà utilisé par « ${toolText(h.duplicateOf)?.name || h.duplicateOf} »`;
  return t.enabled && h.taken ? 'Déjà pris par Windows ou un autre logiciel' : '';
}

export function toolCtx(t: ToolState, toast: Toast, onState: (s: WinToolsState) => void): ToolCtx {
  const ctx: ToolCtx = {
    id: t.id,
    opts: { ...(t.opts || {}) },
    call: (method, args) => wt.call(t.id, method, args),
    run: (action) => wt.run(t.id, action),
    toast,
    setOpts: async (patch) => {
      ctx.opts = { ...ctx.opts, ...patch };
      const now = (await wt.state()).tools.find((x) => x.id === t.id) || t;
      onState(await wt.setTool(t.id, { ...configOf(now), opts: ctx.opts }));
    }
  };
  return ctx;
}

export async function mountWinTools(root: HTMLElement, toast: Toast): Promise<WinToolsController> {
  let state = await wt.state();
  let query = '';
  const opened = new Set<string>();
  const get = (id: string) => state.tools.find((t) => t.id === id);

  if (!state.available) {
    root.innerHTML = '<div class="t-card"><h3 style="margin:0 0 6px;">Outils Windows</h3><p class="t-muted" style="margin:0;">Ces outils sont disponibles sur Windows uniquement.</p></div>';
    return { open: () => {} };
  }

  root.innerHTML = `
    <div class="t-card" style="margin-bottom:14px;">
      <div class="t-between">
        <div><h3 style="margin:0 0 4px;">Outils Windows</h3><p class="t-muted" style="margin:0;">Ils marchent partout dans Windows. Activez seulement ceux qui vous servent.</p></div>
        <input class="t-input" type="search" id="wtQ" placeholder="Chercher un outil…" aria-label="Chercher un outil" style="max-width:240px;" />
      </div>
      <div id="wtGeneral" style="margin-top:12px;"></div>
    </div>
    <div id="wtList"></div>`;
  const list = root.querySelector('#wtList') as HTMLElement;

  function paintGeneral() {
    const host = root.querySelector('#wtGeneral') as HTMLElement;
    const on = state.tools.some((t) => t.enabled);
    host.innerHTML = `
      <label class="t-row"><input type="checkbox" id="wtBg" ${state.background ? 'checked' : ''} /> Garder les outils actifs quand je ferme la fenêtre (icône près de l’horloge)</label>
      <label class="t-row" style="margin-top:6px;${state.background ? '' : 'opacity:.55;'}"><input type="checkbox" id="wtAuto" ${state.autostart ? 'checked' : ''} ${state.background ? '' : 'disabled'} /> Les démarrer avec Windows</label>
      ${state.powerToys && on ? '<p class="t-muted" style="margin:10px 0 0;">⚠️ PowerToys est ouvert. Si le même outil est actif des deux côtés, l’action se fera deux fois : coupez-en un.</p>' : ''}
      ${state.running ? '' : '<p class="t-muted" style="margin:10px 0 0;">⚠️ Une autre copie de Toolityy Suite gère déjà les outils. Fermez-la pour les utiliser ici.</p>'}`;
    const save = async () => {
      const bg = (host.querySelector('#wtBg') as HTMLInputElement).checked, auto = (host.querySelector('#wtAuto') as HTMLInputElement).checked;
      try { state = await wt.setGeneral(bg, bg && auto); } catch (e) { toast(errText(e)); }
      paintGeneral();
    };
    host.querySelectorAll('input').forEach((i) => i.addEventListener('change', save));
  }

  /** Refreshes the switches and shortcuts without closing what is unfolded. */
  function onState(s: WinToolsState) {
    state = s;
    paintGeneral();
    list.querySelectorAll<HTMLElement>('[data-tool]').forEach((card) => paintHead(card));
  }

  async function save(t: ToolState, change: Partial<ReturnType<typeof configOf>>) {
    try { onState(await wt.setTool(t.id, { ...configOf(t), ...change })); } catch (e) { toast(errText(e)); onState(await wt.state()); }
  }

  function paintHead(card: HTMLElement) {
    const id = card.dataset.tool!, t = get(id), x = toolText(id)!;
    if (!t) return;
    const open = opened.has(id);
    const head = card.querySelector('[data-head]') as HTMLElement;
    head.innerHTML = `
      <div class="t-between" style="flex-wrap:nowrap;">
        <button type="button" data-fold aria-expanded="${open}" style="all:unset;cursor:pointer;display:flex;gap:12px;align-items:center;flex:1;min-width:0;">
          <span aria-hidden="true" style="font-size:1.25rem;width:28px;text-align:center;">${x.icon}</span>
          <span style="min-width:0;"><strong>${esc(x.name)}</strong><br /><span class="t-muted">${esc(x.desc)}</span></span>
        </button>
        ${x.pageOnly ? '<button type="button" class="t-btn t-btn-sm" data-fold2>Ouvrir</button>' : `<label class="t-row" style="flex:none;"><input type="checkbox" data-on ${t.enabled ? 'checked' : ''} aria-label="Activer ${esc(x.name)}" /> ${t.enabled ? 'Actif' : 'Coupé'}</label>`}
      </div>
      ${t.hotkeys.map((h) => {
        const p = keyProblem(t, h);
        return `<div class="t-row" style="margin:8px 0 0 40px;font-size:.84rem;" data-key="${h.action}">
          <span class="t-muted" style="min-width:150px;">${esc(x.actions?.[h.action] || h.action)}</span>
          <button type="button" class="t-btn t-btn-sm" data-set title="Changer le raccourci">${h.keys ? esc(showKeys(h.keys)) : 'Aucun raccourci'}</button>
          ${t.enabled ? '<button type="button" class="t-btn t-btn-sm" data-run>Essayer</button>' : ''}
          ${p ? `<span style="color:#d97706;">${esc(p)}</span>` : ''}
        </div>`;
      }).join('')}`;
    head.querySelectorAll('[data-fold],[data-fold2]').forEach((b) => b.addEventListener('click', () => fold(card)));
    head.querySelector('[data-on]')?.addEventListener('change', (e) => void save(get(id)!, { enabled: (e.target as HTMLInputElement).checked }));
    head.querySelectorAll<HTMLElement>('[data-key]').forEach((row) => {
      const action = row.dataset.key!;
      row.querySelector('[data-run]')?.addEventListener('click', () => wt.run(id, action).catch((e) => toast(errText(e))));
      row.querySelector('[data-set]')!.addEventListener('click', (e) => record(e.currentTarget as HTMLButtonElement, id, action));
    });
  }

  /** The next key press becomes the shortcut. Escape cancels, Delete removes it. */
  function record(btn: HTMLButtonElement, id: string, action: string) {
    btn.textContent = 'Tapez les touches… (Suppr : aucun)';
    btn.focus();
    const done = (keys: string | null) => {
      btn.removeEventListener('keydown', onKey);
      btn.removeEventListener('blur', onBlur);
      const t = get(id)!;
      if (keys === null) return paintHead(btn.closest('[data-tool]') as HTMLElement);
      void save(t, { hotkeys: { ...configOf(t).hotkeys, [action]: keys } });
    };
    const onBlur = () => done(null);
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const bare = !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey;
      if (bare && e.key === 'Escape') return done(null);
      if (bare && (e.key === 'Delete' || e.key === 'Backspace')) return done('');
      const k = comboFromEvent(e);
      if (!k) return;
      if (/^(Shift\+)?(?!F\d|PrintScreen)[^+]+$/.test(k)) { btn.textContent = 'Ajoutez Win, Ctrl ou Alt…'; return; }
      done(k);
    };
    btn.addEventListener('keydown', onKey);
    btn.addEventListener('blur', onBlur);
  }

  async function fold(card: HTMLElement, force = false) {
    const id = card.dataset.tool!, body = card.querySelector('[data-body]') as HTMLElement;
    if (opened.has(id) && !force) { opened.delete(id); body.hidden = true; paintHead(card); return; }
    opened.add(id);
    paintHead(card);
    body.hidden = false;
    if (body.dataset.ready) return;
    body.dataset.ready = '1';
    try {
      const m = await loadTool(id);
      if (m.options) await m.options(body, toolCtx(get(id)!, toast, onState));
      else body.innerHTML = '<p class="t-muted" style="margin:0;">Aucun autre réglage.</p>';
    } catch (e) {
      delete body.dataset.ready;
      body.innerHTML = `<p class="t-muted" style="margin:0;">Impossible d’ouvrir cet outil : ${esc(errText(e))}</p>`;
    }
  }

  const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  list.innerHTML = GROUPS.map((g) => `<section data-group><h4 style="margin:18px 0 8px;">${esc(g.name)}</h4>${g.tools.filter((x) => get(x.id)).map((x) => `
    <div class="t-card" data-tool="${x.id}" style="margin-bottom:8px;padding:12px 14px;"><div data-head></div><div data-body hidden style="margin:12px 0 0 40px;"></div></div>`).join('')}</section>`).join('');
  list.querySelectorAll<HTMLElement>('[data-tool]').forEach((c) => paintHead(c));
  paintGeneral();
  root.querySelector('#wtQ')!.addEventListener('input', (e) => {
    query = plain((e.target as HTMLInputElement).value.trim());
    list.querySelectorAll<HTMLElement>('[data-group]').forEach((g) => {
      let any = false;
      g.querySelectorAll<HTMLElement>('[data-tool]').forEach((c) => {
        const x = toolText(c.dataset.tool!)!;
        const hit = !query || plain(`${x.name} ${x.desc}`).includes(query);
        c.hidden = !hit;
        any ||= hit;
      });
      g.hidden = !any;
    });
  });

  return {
    open: (id) => {
      const card = list.querySelector<HTMLElement>(`[data-tool="${CSS.escape(id)}"]`);
      if (!card) return;
      void fold(card, true);
      card.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
  };
}
