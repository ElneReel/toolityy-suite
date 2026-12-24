import { open, save } from '@tauri-apps/plugin-dialog';
import { errText, esc, ToolCtx } from '../api';

type State = 'same' | 'new' | 'changed' | 'delete' | 'error' | 'unknown';
interface RegValue { name: string; kind: string; value: string; delete: boolean; state: State; now: string | null; nowKind: string | null }
export interface RegKeyView { path: string; delete: boolean; error: string | null; state: State; values: RegValue[] }

const HEADER = 'Windows Registry Editor Version 5.00\r\n\r\n';
const LABEL: Record<State, [string, string]> = {
  same: ['Identique', '#64748b'], new: ['Ajout', '#059669'], changed: ['Modification', '#d97706'],
  delete: ['Suppression', '#dc2626'], error: ['Erreur', '#dc2626'], unknown: ['Lecture refusée', '#64748b']
};
const tag = (s: State) => `<span style="color:${LABEL[s][1]};font-weight:600;">${LABEL[s][0]}</span>`;

export function summary(keys: RegKeyView[]): string {
  const n = { new: 0, changed: 0, delete: 0, error: 0 } as Record<string, number>;
  for (const k of keys) {
    if (k.state in n && (k.delete || k.state === 'error' || !k.values.length)) n[k.state]++;
    for (const v of k.values) if (v.state in n) n[v.state]++;
  }
  const s = (c: number, one: string, many: string) => (c ? `${c} ${c > 1 ? many : one}` : '');
  return [s(n.new, 'ajout', 'ajouts'), s(n.changed, 'modification', 'modifications'), s(n.delete, 'suppression', 'suppressions'), s(n.error, 'erreur', 'erreurs')].filter(Boolean).join(', ') || 'Ce fichier ne change rien sur ce PC.';
}

const undoDate = (n: string) => `${n.slice(11, 13)}/${n.slice(9, 11)}/${n.slice(5, 9)} à ${n.slice(13, 15)}:${n.slice(15, 17)}`;

export async function options(host: HTMLElement, ctx: ToolCtx) {
  let path = '', sha = '', dirty = false, keys: RegKeyView[] = [], run = 0, timer = 0;
  host.innerHTML = `
    <div class="t-row" style="gap:8px;flex-wrap:wrap;">
      <button type="button" class="t-btn t-btn-primary" data-open>Ouvrir un fichier .reg…</button><button type="button" class="t-btn" data-new>Nouveau</button>
      <button type="button" class="t-btn" data-save disabled>Enregistrer</button><button type="button" class="t-btn" data-saveas disabled>Enregistrer sous…</button>
      <button type="button" class="t-btn t-btn-danger" data-apply disabled>Appliquer à ce PC…</button>
    </div>
    <p data-path class="t-muted" style="word-break:break-all;margin:8px 0;"></p>
    <div data-work hidden>
      <p data-sum role="status" style="margin:0 0 8px;font-weight:600;"></p>
      <label class="t-row"><input type="checkbox" data-only /> Montrer seulement ce qui change</label>
      <div data-tree style="margin-top:8px;max-height:440px;overflow:auto;"></div>
      <details style="margin-top:10px;"><summary>Texte du fichier</summary><textarea class="t-textarea" data-text rows="14" spellcheck="false" aria-label="Texte du fichier" style="width:100%;font-family:monospace;font-size:.8rem;margin-top:6px;"></textarea></details>
    </div>
    <details style="margin-top:10px;"><summary>Revenir en arrière</summary><div data-undo></div></details>`;
  const $ = <T extends HTMLElement>(s: string) => host.querySelector(s) as T;
  const text = $<HTMLTextAreaElement>('[data-text]');

  function paintUndo(list: string[]) {
    $('[data-undo]').innerHTML = list.map((n) => `<div class="t-row" style="margin-top:4px;"><span>Avant l’application du ${esc(undoDate(n))}</span><button type="button" class="t-btn t-btn-sm" data-u="${esc(n)}">Remettre</button></div>`).join('') || '<p class="t-muted">Rien pour le moment.</p>';
    $('[data-undo]').querySelectorAll<HTMLElement>('[data-u]').forEach((b) => b.addEventListener('click', () => ctx.call('undo', { name: b.dataset.u }).catch((e) => ctx.toast(errText(e)))));
  }

  function paint() {
    const only = $<HTMLInputElement>('[data-only]').checked, bad = keys.some((k) => k.state === 'error' || k.values.some((v) => v.state === 'error'));
    $('[data-path]').textContent = path ? `${path}${dirty ? ' (modifié)' : ''}` : 'Nouveau fichier';
    $('[data-sum]').textContent = summary(keys);
    $<HTMLButtonElement>('[data-save]').disabled = !path || !dirty;
    $<HTMLButtonElement>('[data-saveas]').disabled = false;
    $<HTMLButtonElement>('[data-apply]').disabled = !path || dirty || bad || !keys.length;
    const list = keys.map((k, i) => ({ k, i, v: k.values.filter((v) => !only || v.state !== 'same') })).filter((x) => !only || x.k.state !== 'same' || x.v.length);
    $('[data-tree]').innerHTML = list.slice(0, 500).map(({ k, i, v }) => `
      <details ${list.length <= 20 ? 'open' : ''} style="border-top:1px solid var(--t-border);padding:6px 0;"><summary style="word-break:break-all;">${esc(k.path)} ${tag(k.state)}${k.error ? ` ${esc(k.error)}` : ''}</summary>
        <button type="button" class="t-btn t-btn-sm" data-goto="${i}" style="margin:4px 0;">Voir dans l’éditeur de Windows</button>
        ${v.length ? `<table style="width:100%;border-collapse:collapse;font-size:.8rem;"><thead><tr style="text-align:left;"><th>Nom</th><th>Type</th><th>Dans le fichier</th><th>Sur ce PC</th><th></th></tr></thead><tbody>${v.slice(0, 500).map((x) => `<tr style="border-top:1px solid var(--t-border);vertical-align:top;"><td>${esc(x.name || '(par défaut)')}</td><td>${esc(x.kind)}</td><td style="white-space:pre-wrap;word-break:break-all;">${x.delete ? '<em>supprimée</em>' : esc(x.value)}</td><td style="white-space:pre-wrap;word-break:break-all;">${x.now === null ? '—' : esc(x.now)}${x.nowKind && x.kind && x.nowKind !== x.kind ? ` <span class="t-muted">(${esc(x.nowKind)})</span>` : ''}</td><td>${tag(x.state)}</td></tr>`).join('')}</tbody></table>${v.length > 500 ? `<p class="t-muted">… et ${v.length - 500} autres valeurs.</p>` : ''}` : ''}</details>`).join('') + (list.length > 500 ? `<p class="t-muted">… et ${list.length - 500} autres clés.</p>` : '');
    $('[data-tree]').querySelectorAll<HTMLElement>('[data-goto]').forEach((b) => b.addEventListener('click', () => ctx.call('goto', { key: keys[Number(b.dataset.goto)].path }).catch((e) => ctx.toast(errText(e)))));
  }

  async function parse() {
    const mine = ++run;
    try {
      const k = await ctx.call<RegKeyView[]>('parse', { text: text.value });
      if (mine !== run) return;
      keys = k; paint();
    } catch (e) { if (mine === run) { keys = []; paint(); $('[data-sum]').textContent = errText(e); } }
  }
  const mayDrop = async () => !dirty || window.confirm('Abandonner vos modifications ?');
  function use(p: string, t: string, s: string, changed: boolean) {
    path = p; sha = s; dirty = changed; text.value = t; $('[data-work]').hidden = false;
    return parse();
  }

  $('[data-open]').addEventListener('click', async () => {
    if (!(await mayDrop())) return;
    const p = await open({ multiple: false, filters: [{ name: 'Registre', extensions: ['reg'] }] });
    if (typeof p !== 'string') return;
    try { const r = await ctx.call<{ text: string; sha: string }>('open', { path: p }); await use(p, r.text, r.sha, false); } catch (e) { ctx.toast(errText(e)); }
  });
  $('[data-new]').addEventListener('click', async () => { if (await mayDrop()) await use('', HEADER, '', true); });
  async function store(p: string, known: string | null) {
    try {
      const r = await ctx.call<{ sha: string }>('save', { path: p, text: text.value, sha: known });
      path = p; sha = r.sha; dirty = false; paint(); ctx.toast('Fichier enregistré.');
    } catch (e) { ctx.toast(errText(e)); }
  }
  $('[data-save]').addEventListener('click', () => void store(path, sha));
  $('[data-saveas]').addEventListener('click', async () => {
    // The Windows dialog itself asks before replacing a file.
    const p = await save({ defaultPath: path || 'registre.reg', filters: [{ name: 'Registre', extensions: ['reg'] }] });
    if (p) await store(p, null);
  });
  $('[data-apply]').addEventListener('click', async () => {
    if (!(await window.confirm(`${summary(keys)}\n\nUne erreur dans le registre peut abîmer Windows. Continuer ? Windows demandera aussi votre accord.`))) return;
    try { paintUndo((await ctx.call<{ undo: string[] }>('apply', { path, sha })).undo); ctx.toast('Répondez à la question de Windows. Une sauvegarde est prête pour revenir en arrière.'); } catch (e) { ctx.toast(errText(e)); }
  });
  $('[data-only]').addEventListener('change', paint);
  text.addEventListener('input', () => { dirty = true; clearTimeout(timer); timer = window.setTimeout(() => void parse(), 300); });
  paintUndo(await ctx.call<string[]>('undoList'));
}
