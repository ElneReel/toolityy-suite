import { errText, esc, ToolCtx } from '../api';

interface Var { name: string; value: string }
interface Change { name: string; value: string | null; expected: string | null }
interface Profile { id: string; name: string; vars: Var[] }
interface View { user: Var[]; machine: Var[]; profiles: Profile[]; applied: string | null; intact: boolean | null; copies: string[]; left?: string[] }
type Scope = 'user' | 'machine';

/** Variables edited as a list, like PowerToys. */
const LISTS = ['PATH', 'PATHEXT', 'PSMODULEPATH', '_NT_ALT_SYMBOL_PATH', '_NT_SYMBOL_PATH', '_NT_SYMCACHE_PATH'];
export const isList = (name: string) => LISTS.includes(name.toUpperCase());

/** What a new program receives: the user wins, but both Path are joined. */
export function merged(machine: Var[], user: Var[]): Var[] {
  const m = new Map(machine.map((v) => [v.name.toLowerCase(), v]));
  for (const u of user) {
    const k = u.name.toLowerCase(), old = m.get(k);
    m.set(k, old && k === 'path' ? { name: old.name, value: [old.value.replace(/;+$/, ''), u.value].filter(Boolean).join(';') } : u);
  }
  return [...m.values()].sort((a, b) => a.name.localeCompare(b.name));
}

const copyDate = (n: string) => `${n.slice(10, 12)}/${n.slice(8, 10)}/${n.slice(4, 8)} à ${n.slice(12, 14)}:${n.slice(14, 16)}`;
const cut = (s: string) => (s.length > 160 ? `${s.slice(0, 160)}…` : s);

export async function options(host: HTMLElement, ctx: ToolCtx) {
  let view: View;
  let query = '';
  host.innerHTML = `
    <input class="t-input" type="search" data-q placeholder="Chercher une variable…" aria-label="Chercher une variable" style="max-width:280px;" />
    <div data-form></div><div data-body></div><p data-state role="status" class="t-muted" style="margin:8px 0 0;"></p>`;
  const $ = <T extends HTMLElement>(s: string, r: HTMLElement = host) => r.querySelector(s) as T;
  const on = (s: string, f: (b: HTMLElement) => unknown) => host.querySelectorAll<HTMLElement>(s).forEach((b) => b.addEventListener('click', () => void f(b)));

  /** Runs an action, shows the new state. True when it worked. */
  async function act(method: string, args: unknown, done?: string, asksAdmin = false): Promise<boolean> {
    $('[data-state]').textContent = asksAdmin ? 'En attente de l’autorisation Windows…' : '';
    try {
      view = await ctx.call<View>(method, args);
      if (done) ctx.toast(view.left?.length ? `${done} Laissées telles quelles, car modifiées depuis : ${view.left.join(', ')}.` : done);
      $('[data-form]').innerHTML = '';
      paint();
      return true;
    } catch (e) { ctx.toast(errText(e)); return false; } finally { $('[data-state]').textContent = ''; }
  }
  const write = (scope: Scope, changes: Change[], done: string) => act('write', { [scope]: changes }, done, scope === 'machine');

  const table = (scope: Scope, list: Var[]) => {
    const hit = list.filter((v) => !query || `${v.name} ${v.value}`.toLowerCase().includes(query));
    return `<div style="overflow:auto;"><table style="width:100%;border-collapse:collapse;font-size:.85rem;"><tbody>${hit.map((v) => `
      <tr style="border-top:1px solid var(--t-border);vertical-align:top;"><td style="padding:5px 10px 5px 0;"><strong>${esc(v.name)}</strong></td><td style="word-break:break-all;">${esc(cut(v.value))}</td>
      <td style="white-space:nowrap;text-align:right;"><button type="button" class="t-btn t-btn-sm" data-edit="${scope}" data-name="${esc(v.name)}">Modifier</button> <button type="button" class="t-btn t-btn-sm t-btn-danger" data-del="${scope}" data-name="${esc(v.name)}">Supprimer</button></td></tr>`).join('')}</tbody></table></div>${hit.length ? '' : '<p class="t-muted">Aucune variable.</p>'}`;
  };

  function paint() {
    $('[data-body]').innerHTML = `
      <div class="t-between" style="margin-top:14px;"><strong>Mes variables</strong><button type="button" class="t-btn t-btn-sm" data-new="user">Ajouter</button></div>${table('user', view.user)}
      <div class="t-between" style="margin-top:14px;"><strong>Variables du PC, pour tous les comptes</strong><button type="button" class="t-btn t-btn-sm" data-new="machine">Ajouter</button></div>${table('machine', view.machine)}
      <div class="t-between" style="margin-top:14px;"><strong>Profils</strong><button type="button" class="t-btn t-btn-sm" data-newprofile>Créer un profil</button></div>
      <p class="t-muted" style="margin:4px 0;">Un profil remplace plusieurs de vos variables d’un coup. Vos valeurs reviennent quand vous l’arrêtez.</p>
      ${view.profiles.map((p) => `<div class="t-between" style="border-top:1px solid var(--t-border);padding:6px 0;"><span><strong>${esc(p.name)}</strong> <span class="t-muted">${esc(p.vars.map((v) => v.name).join(', ') || 'vide')}</span>${view.applied === p.id ? ` <span style="color:${view.intact ? '#059669' : '#d97706'};">${view.intact ? 'Actif' : 'Actif, mais des valeurs ont changé depuis'}</span>` : ''}</span>
        <span class="t-row" style="flex:none;"><button type="button" class="t-btn t-btn-sm ${view.applied === p.id ? '' : 't-btn-primary'}" data-toggle="${esc(p.id)}">${view.applied === p.id ? 'Arrêter' : 'Activer'}</button><button type="button" class="t-btn t-btn-sm" data-editprofile="${esc(p.id)}">Modifier</button><button type="button" class="t-btn t-btn-sm t-btn-danger" data-delprofile="${esc(p.id)}">Supprimer</button></span></div>`).join('')}
      <details style="margin-top:14px;"><summary>Ce que voient les programmes</summary><div style="font-size:.85rem;word-break:break-all;">${merged(view.machine, view.user).map((v) => `<div><strong>${esc(v.name)}</strong> = ${esc(v.value)}</div>`).join('')}</div></details>
      <details style="margin-top:6px;"><summary>Sauvegardes</summary>${view.copies.map((c) => `<div class="t-row" style="margin-top:4px;"><span>${esc(copyDate(c))}</span><button type="button" class="t-btn t-btn-sm" data-copy="${esc(c)}">Revenir à cet état</button></div>`).join('') || '<p class="t-muted">Aucune pour le moment.</p>'}</details>`;

    on('[data-new]', (b) => editVar(b.dataset.new as Scope, null));
    on('[data-edit]', (b) => editVar(b.dataset.edit as Scope, view[b.dataset.edit as Scope].find((v) => v.name === b.dataset.name)!));
    on('[data-del]', async (b) => {
      const scope = b.dataset.del as Scope, v = view[scope].find((x) => x.name === b.dataset.name)!;
      if (await window.confirm(`Supprimer ${v.name} ? Des programmes en ont peut-être besoin.`)) await write(scope, [{ name: v.name, value: null, expected: v.value }], 'Variable supprimée.');
    });
    on('[data-newprofile]', () => editProfile(null));
    on('[data-editprofile]', (b) => editProfile(view.profiles.find((p) => p.id === b.dataset.editprofile)!));
    on('[data-toggle]', (b) => (view.applied === b.dataset.toggle ? act('undoProfile', {}, 'Profil arrêté.') : act('applyProfile', { id: b.dataset.toggle }, 'Profil activé.')));
    on('[data-delprofile]', async (b) => { if (await window.confirm('Supprimer ce profil ?')) await act('deleteProfile', { id: b.dataset.delprofile }, 'Profil supprimé.'); });
    on('[data-copy]', async (b) => {
      try {
        const d = await ctx.call<{ user: Change[]; machine: Change[] }>('compare', { name: b.dataset.copy });
        const all = [...d.user, ...d.machine];
        if (!all.length) return ctx.toast('Rien n’a changé depuis.');
        if (await window.confirm(`Revenir à l’état du ${copyDate(b.dataset.copy!)} ? Variables concernées : ${all.map((c) => c.name).join(', ')}.`)) await act('write', d, 'État repris.', d.machine.length > 0);
      } catch (e) { ctx.toast(errText(e)); }
    });
  }

  /** Text field, or one row per folder for Path and its like. Returns the way to read it. */
  function valueField(box: HTMLElement, name: string, value: string): () => string {
    if (!isList(name)) {
      box.innerHTML = `<label>Valeur <textarea class="t-textarea" rows="2" spellcheck="false" style="width:100%;">${esc(value)}</textarea></label>`;
      return () => $<HTMLTextAreaElement>('textarea', box).value.replace(/[\r\n]+/g, '');
    }
    let rows = value.split(';').filter(Boolean);
    const read = () => { rows = [...box.querySelectorAll<HTMLInputElement>('[data-row]')].map((i) => i.value.trim()); };
    const draw = (focus = -1) => {
      box.innerHTML = `${rows.map((r, i) => `<div class="t-row" style="margin-top:4px;flex-wrap:nowrap;"><input class="t-input" data-row value="${esc(r)}" aria-label="Élément ${i + 1}" spellcheck="false" />
        <button type="button" class="t-btn t-btn-sm" data-up="${i}" aria-label="Monter" ${i ? '' : 'disabled'}>↑</button><button type="button" class="t-btn t-btn-sm" data-down="${i}" aria-label="Descendre" ${i < rows.length - 1 ? '' : 'disabled'}>↓</button><button type="button" class="t-btn t-btn-sm" data-rm="${i}" aria-label="Retirer">✕</button></div>`).join('')}
        <button type="button" class="t-btn t-btn-sm" data-plus style="margin-top:6px;">Ajouter un élément</button>`;
      const move = (a: number, b: number) => { read(); [rows[a], rows[b]] = [rows[b], rows[a]]; draw(b); };
      box.querySelectorAll<HTMLElement>('[data-up]').forEach((b) => b.addEventListener('click', () => move(+b.dataset.up!, +b.dataset.up! - 1)));
      box.querySelectorAll<HTMLElement>('[data-down]').forEach((b) => b.addEventListener('click', () => move(+b.dataset.down!, +b.dataset.down! + 1)));
      box.querySelectorAll<HTMLElement>('[data-rm]').forEach((b) => b.addEventListener('click', () => { read(); rows.splice(+b.dataset.rm!, 1); draw(); }));
      $('[data-plus]', box).addEventListener('click', () => { read(); rows.push(''); draw(rows.length - 1); });
      if (focus >= 0) box.querySelectorAll<HTMLInputElement>('[data-row]')[focus]?.focus();
    };
    draw();
    return () => { read(); return rows.filter(Boolean).join(';'); };
  }

  function openForm(inner: string): HTMLFormElement {
    const f = $('[data-form]');
    f.innerHTML = `<form class="t-card" style="margin-top:10px;">${inner}<div class="t-row" style="margin-top:10px;"><button class="t-btn t-btn-primary">Enregistrer</button><button type="button" class="t-btn" data-cancel>Annuler</button></div></form>`;
    $('[data-cancel]', f).addEventListener('click', () => { f.innerHTML = ''; });
    f.scrollIntoView?.({ block: 'nearest' });
    return $('form', f);
  }

  function editVar(scope: Scope, old: Var | null) {
    const f = openForm(`<strong>${old ? `Modifier ${esc(old.name)}` : scope === 'user' ? 'Nouvelle variable' : 'Nouvelle variable du PC'}</strong><label style="display:block;margin:8px 0;">Nom <input class="t-input" name="name" value="${esc(old?.name)}" required /></label><div data-value></div>`);
    const name = f.elements.namedItem('name') as HTMLInputElement, box = $('[data-value]', f);
    let get = valueField(box, name.value, old?.value || ''), list = isList(name.value);
    name.addEventListener('change', () => { if (isList(name.value) !== list) { get = valueField(box, name.value, get()); list = !list; } });
    name.focus();
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const n = name.value.trim(), renamed = !!old && old.name.toLowerCase() !== n.toLowerCase();
      const there = view[scope].find((v) => v.name.toLowerCase() === n.toLowerCase());
      if (there && (!old || renamed) && !(await window.confirm(`${there.name} existe déjà. Remplacer sa valeur ?`))) return;
      const changes: Change[] = [{ name: n, value: get(), expected: there?.value ?? null }];
      if (renamed) changes.push({ name: old!.name, value: null, expected: old!.value });
      await write(scope, changes, 'Variable enregistrée. Les programmes déjà ouverts la verront à leur prochain démarrage.');
    });
  }

  function editProfile(old: Profile | null) {
    let vars: Var[] = old ? old.vars.map((v) => ({ ...v })) : [{ name: '', value: '' }];
    const f = openForm(`<strong>${old ? 'Modifier le profil' : 'Nouveau profil'}</strong><label style="display:block;margin:8px 0;">Nom <input class="t-input" name="name" value="${esc(old?.name)}" required /></label><div data-vars></div>
      <div class="t-row" style="margin-top:6px;"><button type="button" class="t-btn t-btn-sm" data-more>Ajouter une variable</button><select class="t-select" data-take aria-label="Reprendre une de mes variables" style="width:auto;"><option value="">Reprendre une de mes variables…</option>${view.user.map((v) => `<option>${esc(v.name)}</option>`).join('')}</select></div>`);
    const box = $('[data-vars]', f);
    const read = () => { vars = [...box.querySelectorAll<HTMLElement>('[data-v]')].map((r) => ({ name: $<HTMLInputElement>('[data-n]', r).value.trim(), value: $<HTMLInputElement>('[data-x]', r).value })); };
    const draw = () => {
      box.innerHTML = vars.map((v, i) => `<div class="t-row" data-v style="margin-top:4px;flex-wrap:nowrap;"><input class="t-input" data-n value="${esc(v.name)}" placeholder="Nom" aria-label="Nom" style="max-width:200px;" /><input class="t-input" data-x value="${esc(v.value)}" placeholder="Valeur" aria-label="Valeur" /><button type="button" class="t-btn t-btn-sm" data-rm="${i}" aria-label="Retirer">✕</button></div>`).join('');
      box.querySelectorAll<HTMLElement>('[data-rm]').forEach((b) => b.addEventListener('click', () => { read(); vars.splice(+b.dataset.rm!, 1); draw(); }));
    };
    draw();
    $('[data-more]', f).addEventListener('click', () => { read(); vars.push({ name: '', value: '' }); draw(); });
    $('[data-take]', f).addEventListener('change', (e) => {
      const v = view.user.find((x) => x.name === (e.target as HTMLSelectElement).value);
      if (v) { read(); vars = vars.filter((x) => x.name || x.value); vars.push({ ...v }); draw(); }
      (e.target as HTMLSelectElement).value = '';
    });
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      read();
      const profile: Profile = { id: old?.id || crypto.randomUUID(), name: (f.elements.namedItem('name') as HTMLInputElement).value.trim(), vars: vars.filter((v) => v.name) };
      await act('saveProfile', { profile }, 'Profil enregistré.');
    });
  }

  $('[data-q]').addEventListener('input', (e) => { query = (e.target as HTMLInputElement).value.trim().toLowerCase(); paint(); });
  view = await ctx.call<View>('read');
  paint();
}
