import { listen } from '@tauri-apps/api/event';
import { errText, esc, ToolCtx, wt } from '../api';

interface App {
  name: string; path: string; args: string; aumid: string; byId: boolean; title: string; monitor: string; work: number[]; scale: number;
  x: number; y: number; w: number; h: number; minimized: boolean; maximized: boolean; admin: boolean; skip: boolean;
}
interface Space { id: string; name: string; created: number; launched: number; moveExisting: boolean; apps: App[] }
interface State { spaces: Space[]; monitors: { key: string; x: number; y: number; w: number; h: number }[]; busy: boolean }
interface Step { name: string; state: 'wait' | 'ok' | 'warn' | 'error'; note: string }

const MARK: Record<Step['state'], [string, string]> = { wait: ['…', 'En cours'], ok: ['✓', 'En place'], warn: ['⚠️', 'À vérifier'], error: ['✕', 'Non ouverte'] };

export function options(host: HTMLElement, ctx: ToolCtx) {
  host.innerHTML = '<button type="button" class="t-btn t-btn-primary" data-open>Ouvrir les espaces</button>';
  host.querySelector('[data-open]')!.addEventListener('click', () => ctx.call('open').catch((e) => ctx.toast(errText(e))));
}

const when = (s: number) => (s ? new Date(s * 1000).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }) : 'jamais');

/** Small map of the screens with the windows on them. */
export function plan(apps: App[], monitors: State['monitors']): string {
  const shown = apps.filter((a) => !a.skip);
  const screens = monitors.length ? monitors : [{ key: '', x: 0, y: 0, w: 1920, h: 1080 }];
  const x0 = Math.min(...screens.map((m) => m.x)), y0 = Math.min(...screens.map((m) => m.y));
  const w = Math.max(...screens.map((m) => m.x + m.w)) - x0, h = Math.max(...screens.map((m) => m.y + m.h)) - y0;
  const box = (x: number, y: number, bw: number, bh: number, extra: string) => `<rect x="${Math.round(x - x0)}" y="${Math.round(y - y0)}" width="${Math.max(1, Math.round(bw))}" height="${Math.max(1, Math.round(bh))}" vector-effect="non-scaling-stroke" ${extra} />`;
  return `<svg viewBox="0 0 ${w} ${h}" aria-hidden="true" style="width:100%;max-width:220px;max-height:120px;display:block;">${screens.map((m) => box(m.x, m.y, m.w, m.h, 'fill="var(--t-surface-2)" stroke="var(--t-border)"')).join('')}${shown.filter((a) => !a.minimized).map((a) => {
    const m = a.maximized ? monitors.find((s) => s.key === a.monitor) : undefined;
    return m ? box(m.x, m.y, m.w, m.h, 'fill="var(--t-accent)" fill-opacity=".25" stroke="var(--t-accent)"') : box(a.x, a.y, a.w, a.h, 'fill="var(--t-accent)" fill-opacity=".25" stroke="var(--t-accent)"');
  }).join('')}</svg>`;
}

export async function panel(host: HTMLElement, ctx: ToolCtx) {
  let state = await ctx.call<State>('state');
  const guard = async (f: () => Promise<void>) => { try { await f(); } catch (e) { ctx.toast(errText(e)); } };
  const names = (s: Space) => s.apps.filter((a) => !a.skip).map((a) => a.name);

  function list() {
    host.innerHTML = `
      <div class="t-between" style="margin-bottom:12px;"><h3 style="margin:0;">Espaces de travail</h3><button type="button" class="t-btn t-btn-primary" data-capture>Garder les fenêtres ouvertes</button></div>
      <p class="t-muted" style="margin:0 0 12px;">Ouvrez vos applications, placez-les, puis gardez-les dans un espace.</p>
      ${state.spaces.map((s) => `<div class="t-card" data-id="${esc(s.id)}" style="margin-bottom:10px;padding:12px;display:flex;gap:14px;flex-wrap:wrap;align-items:center;">
        <div style="width:200px;">${plan(s.apps, state.monitors)}</div>
        <div style="flex:1;min-width:220px;"><strong style="overflow-wrap:anywhere;">${esc(s.name)}</strong><br /><span class="t-muted">${esc(names(s).join(', '))}</span><br /><span class="t-muted" style="font-size:.78rem;">Dernière ouverture : ${esc(when(s.launched))}</span>
          <div class="t-row" style="margin-top:8px;"><button type="button" class="t-btn t-btn-sm t-btn-primary" data-do="launch">Ouvrir</button><button type="button" class="t-btn t-btn-sm" data-do="edit">Modifier</button><button type="button" class="t-btn t-btn-sm" data-do="shortcut">Raccourci sur le Bureau</button><button type="button" class="t-btn t-btn-sm t-btn-danger" data-do="delete">Supprimer</button></div></div>
      </div>`).join('') || '<div class="t-card"><p class="t-muted" style="margin:0;">Aucun espace pour le moment.</p></div>'}`;
  }

  host.onclick = (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('button');
    if (!t) return;
    if (t.dataset.capture !== undefined) return void guard(capture);
    const s = state.spaces.find((x) => x.id === t.closest<HTMLElement>('[data-id]')?.dataset.id);
    if (!s || !t.dataset.do) return;
    void guard(async () => {
      if (t.dataset.do === 'launch') return launch(s);
      if (t.dataset.do === 'edit') return edit(s);
      if (t.dataset.do === 'shortcut') { ctx.toast(`Raccourci « ${await ctx.call<string>('shortcut', { id: s.id })} » créé.`); return; }
      if (!(await window.confirm(`Supprimer l’espace « ${s.name} » ?`))) return;
      state = await ctx.call<State>('delete', { id: s.id });
      list();
    });
  };

  async function capture() {
    const apps = await ctx.call<App[]>('capture');
    if (!apps.length) { ctx.toast('Aucune fenêtre à garder.'); return; }
    edit({ id: '', name: `Espace ${state.spaces.length + 1}`, created: 0, launched: 0, moveExisting: false, apps });
  }

  function steps(all: Step[]) {
    return all.map((s) => `<div class="t-row" style="margin-bottom:6px;"><span role="img" aria-label="${MARK[s.state][1]}" style="width:22px;text-align:center;">${MARK[s.state][0]}</span><span>${esc(s.name)}</span>${s.note ? `<span class="t-muted">${esc(s.note)}</span>` : ''}</div>`).join('');
  }

  async function launch(s: Space) {
    host.innerHTML = `<div class="t-card"><h3 style="margin:0 0 10px;" id="wsTitle">Ouverture de « ${esc(s.name)} »</h3><div id="wsSteps" role="status"></div><button type="button" class="t-btn" id="wsEnd" style="margin-top:10px;">Arrêter</button></div>`;
    const box = host.querySelector('#wsSteps')!, end = host.querySelector<HTMLButtonElement>('#wsEnd')!;
    let running = true;
    end.addEventListener('click', () => { if (running) { end.disabled = true; void ctx.call('stop'); } else list(); });
    const poll = window.setInterval(() => void ctx.call<Step[]>('status').then((v) => { if (running) box.innerHTML = steps(v); }).catch(() => {}), 500);
    try {
      const done = await ctx.call<Step[]>('launch', { id: s.id });
      running = false;
      box.innerHTML = steps(done);
      host.querySelector('#wsTitle')!.textContent = done.every((x) => x.state === 'ok') ? `« ${s.name} » est ouvert` : `« ${s.name} » : à vérifier`;
    } catch (e) {
      running = false;
      box.textContent = errText(e);
    }
    clearInterval(poll);
    end.disabled = false;
    end.textContent = 'Retour';
    state = await ctx.call<State>('state').catch(() => state);
  }

  function edit(from: Space) {
    const s: Space = structuredClone(from);
    const num = (i: number, k: string, label: string, v: number) => `<label class="t-row">${label} <input class="t-input" type="number" data-a="${i}" data-k="${k}" value="${v}" style="width:84px;" /></label>`;
    const box = (i: number, k: string, label: string, v: boolean, off = false) => `<label class="t-row"><input type="checkbox" data-a="${i}" data-k="${k}" ${v ? 'checked' : ''} ${off ? 'disabled' : ''} /> ${label}</label>`;
    host.innerHTML = `
      <div class="t-row" style="margin-bottom:10px;"><label class="t-row">Nom <input class="t-input" id="wsName" maxlength="80" value="${esc(s.name)}" style="width:260px;" /></label>
        <label class="t-row"><input type="checkbox" id="wsMove" ${s.moveExisting ? 'checked' : ''} /> Utiliser les fenêtres déjà ouvertes</label></div>
      <div id="wsPlan" style="margin-bottom:10px;"></div>
      ${s.apps.map((a, i) => `<div class="t-card" data-app="${i}" style="margin-bottom:8px;padding:10px 12px;">
        <div class="t-between">${box(i, 'on', `<strong>${esc(a.name)}</strong>`, !a.skip)}<button type="button" class="t-btn t-btn-sm t-btn-danger" data-rm="${i}">Retirer</button></div>
        <div class="t-muted" style="font-size:.8rem;overflow-wrap:anywhere;margin:4px 0 8px;" title="${esc(a.path)}">${esc(a.title || a.path)}</div>
        <div class="t-row">${num(i, 'x', 'Gauche', a.x)}${num(i, 'y', 'Haut', a.y)}${num(i, 'w', 'Largeur', a.w)}${num(i, 'h', 'Hauteur', a.h)}
          <label class="t-row">Fenêtre <select class="t-select" data-a="${i}" data-k="show" style="width:auto;"><option value="">Normale</option><option value="max" ${a.maximized ? 'selected' : ''}>Plein écran</option><option value="min" ${a.minimized ? 'selected' : ''}>Réduite</option></select></label></div>
        <div class="t-row" style="margin-top:6px;">${a.byId && !a.aumid.includes('!') ? '' : `<label class="t-row" style="flex:1;min-width:260px;">Paramètres <input class="t-input" data-a="${i}" data-k="args" value="${esc(a.args)}" spellcheck="false" style="flex:1;" /></label>`}
          ${a.byId ? '' : box(i, 'admin', 'Ouvrir en administrateur', a.admin)}</div>
      </div>`).join('')}
      <div class="t-row" style="justify-content:flex-end;position:sticky;bottom:0;padding:8px 0;"><button type="button" class="t-btn" id="wsCancel">Annuler</button><button type="button" class="t-btn t-btn-primary" id="wsSave">Enregistrer</button></div>`;
    const kept = new Set(s.apps.map((_, i) => i));
    const apps = () => s.apps.filter((_, i) => kept.has(i));
    const paint = () => { host.querySelector('#wsPlan')!.innerHTML = plan(apps(), state.monitors); };
    host.onchange = (e) => {
      const el = e.target as HTMLInputElement, a = s.apps[Number(el.dataset.a)], k = el.dataset.k;
      if (el.dataset.a === undefined || !a) return;
      if (k === 'on') a.skip = !el.checked;
      else if (k === 'admin') a.admin = el.checked;
      else if (k === 'args') a.args = el.value;
      else if (k === 'show') { a.maximized = el.value === 'max'; a.minimized = el.value === 'min'; }
      else if (k === 'x' || k === 'y' || k === 'w' || k === 'h') {
        const n = Math.round(Number(el.value));
        if (el.value.trim() && Number.isFinite(n)) a[k] = n; else el.value = String(a[k]);
      }
      paint();
    };
    host.querySelectorAll<HTMLElement>('[data-rm]').forEach((b) => b.addEventListener('click', () => { kept.delete(Number(b.dataset.rm)); host.querySelector(`[data-app="${b.dataset.rm}"]`)?.remove(); paint(); }));
    const back = () => { host.onchange = null; list(); };
    host.querySelector('#wsCancel')!.addEventListener('click', back);
    host.querySelector('#wsSave')!.addEventListener('click', () => void guard(async () => {
      state = await ctx.call<State>('save', { space: { ...s, name: host.querySelector<HTMLInputElement>('#wsName')!.value, moveExisting: host.querySelector<HTMLInputElement>('#wsMove')!.checked, apps: apps() } });
      ctx.toast('Enregistré.');
      back();
    }));
    paint();
  }

  /** The shortcut on the desktop asks to open a space. */
  async function fromShortcut() {
    const sel = await wt.takeSelection(ctx.id);
    if (sel?.verb !== 'launch' || !sel.files[0]) return;
    state = await ctx.call<State>('state');
    const s = state.spaces.find((x) => x.id === sel.files[0]);
    if (s) await launch(s); else ctx.toast('Cet espace n’existe plus.');
  }

  list();
  await listen('wt-selection', () => void guard(fromShortcut));
  await guard(fromShortcut);
}
