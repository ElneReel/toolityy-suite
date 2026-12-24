/** The launcher: one box, one list. */
import { invoke } from '@tauri-apps/api/core';
import { errText, esc, ToolCtx, wt } from '../api';
import { GROUPS } from '../catalog';

export interface Hit { id: string; kind: string; title: string; sub: string; data: string; ask: string }
interface Copied { id: string; text: string; pinned?: boolean }

const ICONS: Record<string, string> = { app: '🗔', window: '🪟', file: '📄', folder: '📁', url: '🌐', cmd: '💻', sys: '⚙️', reg: '🧱', copy: '🧮', paste: '📋', tool: '🧰', classic: '⚙️', service: '🔩', fill: '🔖', info: 'ℹ️' };
const PREFIXES: [string, string][] = [
  ['.', 'Applications'], ['?', 'Fichiers'], ['<', 'Fenêtres ouvertes'], ['=', 'Calcul'], ['%%', 'Conversions'], ['$', 'Paramètres Windows'], ['>', 'Commande'], ['!!', 'Textes copiés'], ['@', 'Outils Toolityy'],
  [')', 'Heures et dates'], ['#', 'Identifiants, empreintes, Base64'], ['!', 'Services'], [':', 'Registre'], ['??', 'Web'], ['//', 'Adresse web'], ['C:\\', 'Dossiers']
];
const PARTS: [string, string][] = [['apps', 'Applications'], ['files', 'Fichiers'], ['windows', 'Fenêtres ouvertes'], ['settings', 'Paramètres Windows'], ['system', 'Éteindre, verrouiller…'], ['tools', 'Outils Toolityy'], ['calc', 'Calculs et conversions'], ['web', 'Recherche sur le web']];
const ENGINES: [string, string][] = [['google', 'Google'], ['duckduckgo', 'DuckDuckGo'], ['bing', 'Bing'], ['qwant', 'Qwant'], ['ecosia', 'Ecosia'], ['startpage', 'Startpage']];

const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** What can be done with a line; Enter does the first one. */
export function actionsOf(h: Hit): [string, string][] {
  switch (h.kind) {
    case 'app': return [['open', 'Ouvrir'], ['admin', 'En administrateur'], ['folder', 'Dossier']];
    case 'classic': return [['open', 'Ouvrir'], ['admin', 'En administrateur']];
    case 'file': return [['open', 'Ouvrir'], ['folder', 'Dossier'], ['copy', 'Copier le chemin']];
    case 'folder': return [['open', 'Ouvrir'], ['copy', 'Copier le chemin']];
    case 'window': return [['open', 'Afficher'], ['close', 'Fermer la fenêtre']];
    case 'url': return [['open', 'Ouvrir'], ['copy', 'Copier l’adresse']];
    case 'cmd': return [['open', 'Exécuter'], ['admin', 'En administrateur']];
    case 'reg': return [['open', 'Ouvrir dans l’Éditeur du registre'], ['copy', 'Copier le chemin']];
    case 'service': return [['open', 'Ouvrir les services'], ['copy', 'Copier le nom']];
    case 'copy': return [['copy', 'Copier']];
    case 'paste': return [['open', 'Coller'], ['copy', 'Copier']];
    case 'fill': return [['open', 'Continuer']];
    case 'info': return [];
    default: return [['open', 'Ouvrir']];
  }
}

/** Texts copied before, kept by the clipboard history of the application. */
export function copied(list: Copied[], q: string): Hit[] {
  const w = plain(q).split(/\s+/).filter(Boolean);
  return list.filter((c) => c && typeof c.text === 'string' && w.every((x) => plain(c.text).includes(x))).slice(0, 40)
    .map((c) => ({ id: '', kind: 'paste', title: c.text.trim().replace(/\s+/g, ' ').slice(0, 120) || '(espaces)', sub: c.pinned ? 'Texte épinglé' : 'Texte copié', data: c.text, ask: '' }));
}

/** Files come later than the rest: they go under the best answers, above the web search, once. */
export function merge(fast: Hit[], files: Hit[]): Hit[] {
  const known = new Set(fast.map((h) => h.data.toLowerCase()));
  const extra = files.filter((f) => !known.has(f.data.toLowerCase()));
  const last = fast[fast.length - 1];
  return last?.kind === 'url' && !last.id ? [...fast.slice(0, -1), ...extra, last] : [...fast, ...extra];
}

export async function panel(host: HTMLElement, ctx: ToolCtx) {
  let hits: Hit[] = [], at = 0, turn = 0, asking = false, timer = 0;
  const icons = new Map<string, string | null>();
  host.innerHTML = `<div style="display:flex;flex-direction:column;height:100vh;box-sizing:border-box;padding:12px;gap:8px;">
    <input class="t-input" id="lq" type="text" role="combobox" aria-expanded="true" aria-controls="ll" aria-label="Que cherchez-vous ?" placeholder="Que cherchez-vous ?" autocomplete="off" spellcheck="false" style="font-size:1.15rem;padding:10px 12px;" />
    <div id="ll" role="listbox" aria-label="Résultats" style="flex:1;overflow:auto;"></div>
    <div id="la" class="t-row" style="min-height:30px;font-size:.8rem;"></div></div>`;
  const q = host.querySelector('#lq') as HTMLInputElement, list = host.querySelector('#ll') as HTMLElement, foot = host.querySelector('#la') as HTMLElement;
  const hide = () => void ctx.call('hide').catch(() => {});

  function select(i: number, scroll = true) {
    at = Math.max(0, Math.min(hits.length - 1, i));
    list.querySelectorAll<HTMLElement>('[data-i]').forEach((r) => {
      const on = +r.dataset.i! === at;
      r.setAttribute('aria-selected', String(on));
      r.style.background = on ? 'rgba(59,130,246,.18)' : '';
      if (on && scroll) r.scrollIntoView?.({ block: 'nearest' });
    });
    q.setAttribute('aria-activedescendant', hits.length ? `lh${at}` : '');
    const h = hits[at], keys: Record<string, string> = { admin: 'Ctrl + Maj + Entrée', folder: 'Ctrl + Maj + E', copy: 'Ctrl + C', close: 'Ctrl + F4' };
    foot.innerHTML = h ? actionsOf(h).map(([a, t], n) => `<button type="button" class="t-btn t-btn-sm" data-a="${a}">${t}${n ? ` <span class="t-muted">${keys[a] || ''}</span>` : ''}</button>`).join('') : '';
    foot.querySelectorAll<HTMLElement>('[data-a]').forEach((b) => b.addEventListener('click', () => void act(b.dataset.a!)));
  }

  function paint(keep = false) {
    const same = keep ? hits.length && chosen : undefined;
    if (!hits.length && !q.value.trim()) {
      list.innerHTML = `<div class="t-muted" style="padding:8px;display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:4px;">${PREFIXES.map(([p, t]) => `<button type="button" class="t-btn t-btn-sm" data-p="${esc(p)}" style="justify-content:flex-start;"><strong style="min-width:26px;">${esc(p)}</strong> ${esc(t)}</button>`).join('')}</div>`;
      list.querySelectorAll<HTMLElement>('[data-p]').forEach((b) => b.addEventListener('click', () => { q.value = b.dataset.p!; q.focus(); void ask(); }));
    } else {
      list.innerHTML = hits.map((h, i) => `<div role="option" id="lh${i}" data-i="${i}" style="display:flex;gap:10px;align-items:center;padding:7px 10px;border-radius:8px;cursor:pointer;">
        <span data-icon="${i}" aria-hidden="true" style="width:26px;height:26px;text-align:center;flex:none;font-size:1.1rem;">${ICONS[h.kind] || '•'}</span>
        <span style="min-width:0;flex:1;"><span style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(h.title)}</span><span class="t-muted" style="display:block;font-size:.78rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(h.sub)}</span></span></div>`).join('') || '<div class="t-muted" style="padding:12px;">Aucun résultat</div>';
      list.querySelectorAll<HTMLElement>('[data-i]').forEach((r) => r.addEventListener('click', () => { select(+r.dataset.i!, false); void act(); }));
    }
    select(same ? Math.max(0, hits.findIndex((h) => h.kind === same.kind && h.data === same.data)) : 0);
    void drawIcons(turn);
  }
  /** Line chosen before the files arrived. */
  let chosen: Hit | undefined;

  async function drawIcons(mine: number) {
    for (let i = 0; i < Math.min(hits.length, 40); i++) {
      const h = hits[i];
      if (!['app', 'file', 'folder'].includes(h.kind)) continue;
      const k = `${h.kind}|${h.data}`;
      if (!icons.has(k)) icons.set(k, await ctx.call<string | null>('icon', { kind: h.kind, data: h.data }).catch(() => null));
      if (mine !== turn) return;
      const src = icons.get(k), box = list.querySelector(`[data-icon="${i}"]`);
      if (src && box) box.innerHTML = `<img src="${esc(src)}" alt="" width="26" height="26" />`;
    }
    if (icons.size > 1000) icons.clear();
  }

  async function ask() {
    const mine = ++turn, text = q.value;
    clearTimeout(timer);
    try {
      if (text.trimStart().startsWith('!!')) {
        const l = await invoke<Copied[]>('store_get', { key: 'clipboard', fallback: [] });
        if (mine === turn) { hits = copied(Array.isArray(l) ? l : [], text.trim().slice(2)); paint(); }
        return;
      }
      const fast = await ctx.call<Hit[]>('query', { text });
      if (mine !== turn) return;
      hits = fast;
      paint();
      // The disk is asked once the typing pauses.
      timer = window.setTimeout(async () => {
        const files = await ctx.call<Hit[]>('files', { text }).catch(() => []);
        if (mine === turn && files.length) { chosen = hits[at]; hits = merge(fast, files); paint(at > 0); }
      }, 120);
    } catch (e) { if (mine === turn) { hits = []; paint(); ctx.toast(errText(e)); } }
  }

  async function act(how?: string) {
    const h = hits[at];
    if (!h) return;
    const can = actionsOf(h);
    const a = how || can[0]?.[0];
    if (!a || !can.some((c) => c[0] === a)) return;
    if (h.kind === 'fill') { q.value = h.data; q.focus(); return void ask(); }
    try {
      if (h.ask) {
        asking = true;
        const ok = await window.confirm(h.ask);
        asking = false;
        if (!ok) return q.focus();
      }
      await ctx.call('run', { id: h.id, kind: h.kind, data: h.data, how: a });
      if (a === 'close') window.setTimeout(() => void ask(), 300);
    } catch (e) { asking = false; ctx.toast(errText(e)); }
  }

  q.addEventListener('input', () => void ask());
  document.addEventListener('keydown', (e) => {
    const move: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 };
    const key = e.key.toLowerCase();
    if (e.key === 'Escape') { e.preventDefault(); if (q.value) { q.value = ''; void ask(); } else hide(); }
    else if (move[e.key]) { e.preventDefault(); const n = at + move[e.key]; select(Math.abs(move[e.key]) === 1 && hits.length ? (n + hits.length) % hits.length : n); }
    else if (e.key === 'Enter' && (e.target === q || (e.ctrlKey && e.shiftKey))) { e.preventDefault(); void act(e.ctrlKey && e.shiftKey ? 'admin' : undefined); }
    else if (e.key === 'Tab' && !e.shiftKey && e.target === q && ['folder', 'reg'].includes(hits[at]?.kind)) { e.preventDefault(); q.value = `${hits[at].kind === 'reg' ? ':' : ''}${hits[at].data.replace(/\\?$/, '\\')}`; void ask(); }
    else if (e.ctrlKey && e.shiftKey && key === 'e') { e.preventDefault(); void act('folder'); }
    else if (e.ctrlKey && !e.shiftKey && key === 'c' && q.selectionStart === q.selectionEnd) { e.preventDefault(); void act('copy'); }
    else if (e.ctrlKey && e.key === 'F4') { e.preventDefault(); void act('close'); }
  });
  window.addEventListener('blur', () => { if (!asking) hide(); });

  const tools = async () => {
    const on = new Set((await wt.state()).tools.filter((t) => t.enabled).map((t) => t.id));
    const l = GROUPS.flatMap((g) => g.tools).filter((t) => on.has(t.id) && t.id !== 'launcher').flatMap((t) => Object.entries(t.actions || {}).map(([a, n]) => [`${t.id}/${a}`, `${t.name} : ${n}`]));
    await ctx.call('tools', { tools: [['main/open', 'Ouvrir Toolityy Suite'], ...l] });
  };
  const { listen } = await import('@tauri-apps/api/event');
  await listen('wt-panel-shown', () => { q.value = ''; q.focus(); void tools().catch(() => {}); void ask(); });
  q.focus();
  await tools().catch(() => {});
  await ask();
}

export function options(host: HTMLElement, ctx: ToolCtx) {
  const o = ctx.opts;
  const off = new Set<string>(Array.isArray(o.off) ? o.off : []);
  const bookmarks: { name: string; target: string }[] = structuredClone(o.bookmarks || []), snippets: { name: string; text: string }[] = structuredClone(o.snippets || []);
  const choices = (l: [string, string][], v: string) => l.map(([k, n]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${n}</option>`).join('');
  const set = (p: Record<string, unknown>) => ctx.setOpts(p).catch((e) => ctx.toast(errText(e)));
  const del = (t: string) => `<button type="button" class="t-btn t-btn-sm" data-del aria-label="${t}">✕</button>`;
  function paint() {
    host.innerHTML = `<div style="display:grid;gap:12px;">
      <fieldset style="border:0;padding:0;margin:0;"><legend>Chercher dans</legend><div style="columns:200px;">${PARTS.map(([k, n]) => `<label class="t-row"><input type="checkbox" data-part="${k}" ${off.has(k) ? '' : 'checked'} /> ${n}</label>`).join('')}</div></fieldset>
      <label class="t-row"><span style="min-width:140px;">Moteur de recherche</span><select class="t-select" data-o="engine">${choices(ENGINES, ctx.opts.engine || 'google')}</select></label>
      <label class="t-row"><span style="min-width:140px;">Commandes avec</span><select class="t-select" data-o="shell">${choices([['cmd', 'Invite de commandes'], ['powershell', 'PowerShell']], ctx.opts.shell || 'cmd')}</select></label>
      <label class="t-row"><input type="checkbox" data-o="keepOpen" ${ctx.opts.keepOpen === false ? '' : 'checked'} /> Garder la fenêtre de commande ouverte</label>
      <div><strong>Favoris</strong> <span class="t-muted">Adresse, fichier ou dossier. Mettez {mots} dans l’adresse pour y ajouter ce que vous tapez.</span>
        ${bookmarks.map((b, i) => `<div class="t-row" style="margin-top:6px;" data-b="${i}"><input class="t-input" data-k="name" value="${esc(b.name)}" placeholder="Nom" aria-label="Nom du favori" style="width:150px;" /><input class="t-input" data-k="target" value="${esc(b.target)}" placeholder="https://… ou C:\\…" aria-label="Adresse du favori" style="flex:1;" />${del('Supprimer ce favori')}</div>`).join('')}
        <div style="margin-top:6px;"><button type="button" class="t-btn t-btn-sm" data-add="b">Ajouter un favori</button></div></div>
      <div><strong>Textes à coller</strong>
        ${snippets.map((b, i) => `<div class="t-row" style="margin-top:6px;align-items:flex-start;" data-s="${i}"><input class="t-input" data-k="name" value="${esc(b.name)}" placeholder="Nom" aria-label="Nom du texte" style="width:150px;" /><textarea class="t-input" data-k="text" rows="2" placeholder="Texte" aria-label="Texte à coller" style="flex:1;">${esc(b.text)}</textarea>${del('Supprimer ce texte')}</div>`).join('')}
        <div style="margin-top:6px;"><button type="button" class="t-btn t-btn-sm" data-add="s">Ajouter un texte</button></div></div>
      <div><button type="button" class="t-btn t-btn-sm" data-forget>Oublier ce que j’ai ouvert</button></div></div>`;
    host.querySelectorAll<HTMLInputElement>('[data-part]').forEach((c) => c.addEventListener('change', () => { if (c.checked) off.delete(c.dataset.part!); else off.add(c.dataset.part!); void set({ off: [...off] }); }));
    host.querySelectorAll<HTMLInputElement>('[data-o]').forEach((c) => c.addEventListener('change', () => void set({ [c.dataset.o!]: c.type === 'checkbox' ? c.checked : c.value })));
    const rows = (sel: string, l: Record<string, string>[], key: string) => host.querySelectorAll<HTMLElement>(`[data-${sel}]`).forEach((r) => {
      const i = Number(r.dataset[sel]);
      r.querySelectorAll<HTMLInputElement>('[data-k]').forEach((c) => c.addEventListener('change', () => { l[i][c.dataset.k!] = c.value; void set({ [key]: structuredClone(l) }); }));
      r.querySelector('[data-del]')!.addEventListener('click', async () => {
        if (Object.values(l[i]).some(Boolean) && !(await window.confirm('Supprimer cette ligne ?'))) return;
        l.splice(i, 1); await set({ [key]: structuredClone(l) }); paint();
      });
    });
    rows('b', bookmarks, 'bookmarks');
    rows('s', snippets, 'snippets');
    host.querySelectorAll<HTMLElement>('[data-add]').forEach((b) => b.addEventListener('click', () => {
      const k = b.dataset.add!;
      if (k === 'b') bookmarks.push({ name: '', target: '' }); else snippets.push({ name: '', text: '' });
      paint();
      const l = host.querySelectorAll<HTMLElement>(`[data-${k}] [data-k="name"]`);
      l[l.length - 1]?.focus();
    }));
    host.querySelector('[data-forget]')!.addEventListener('click', async () => {
      if (!(await window.confirm('Oublier ce que vous avez ouvert ?'))) return;
      ctx.call('forget').then(() => ctx.toast('C’est oublié.'), (e) => ctx.toast(errText(e)));
    });
  }
  paint();
}
