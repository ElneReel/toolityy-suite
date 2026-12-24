import { errText, esc, ToolCtx } from '../api';

export interface Entry { address: string; hosts: string; comment: string; active: boolean }
export type Line = Entry | { raw: string };
interface View { lines: Line[]; sha: string; readOnly: boolean; utf8: boolean; path: string; backups: string[] }

const LOOPBACK = ['0.0.0.0', '::', '::0', '0:0:0:0:0:0:0:0', '127.0.0.1', '::1', '0:0:0:0:0:0:0:1'];
const MAX_HOSTS = 9;
const SHOWN = 300;
export const isEntry = (l: Line): l is Entry => 'address' in l;
const family = (a: string) => (a.includes(':') ? 6 : 4);

/** Entries that repeat a name, or that could share a line with another. Same rules as PowerToys. */
export function duplicates(list: Entry[], loopback: boolean): Set<Entry> {
  const names = new Map<string, Entry[]>(), room = new Map<string, Entry[]>();
  const add = (m: Map<string, Entry[]>, k: string, e: Entry) => { const l = m.get(k); if (l) { if (!l.includes(e)) l.push(e); } else m.set(k, [e]); };
  for (const e of list) {
    const hosts = e.hosts.toLowerCase().split(/\s+/);
    for (const h of new Set(hosts)) add(names, `${family(e.address)} ${h}`, e);
    if (hosts.length < MAX_HOSTS) add(room, e.address.toLowerCase(), e);
  }
  const out = new Set<Entry>();
  for (const l of [...names.values(), ...room.values()]) if (l.length > 1) l.forEach((e) => { if (loopback || !LOOPBACK.includes(e.address)) out.add(e); });
  return out;
}

/** Puts the other lines back: at their place when nobody touched them, else together. */
export function withRaw(lines: Line[], text: string, original: string, bottom: boolean): Line[] {
  if (text === original) return lines;
  const raw = text.replace(/\s+$/, '').split('\n').map((r) => ({ raw: r.replace(/\s+$/, '') })).filter((r, _i, a) => a.length > 1 || r.raw);
  const entries = lines.filter(isEntry);
  return bottom ? [...entries, ...raw] : [...raw, ...entries];
}

const rawText = (lines: Line[]) => lines.filter((l) => !isEntry(l)).map((l) => (l as { raw: string }).raw).join('\n');
const backupDate = (n: string) => `${n.slice(12, 14)}/${n.slice(10, 12)}/${n.slice(6, 10)} à ${n.slice(14, 16)}:${n.slice(16, 18)}`;

export async function options(host: HTMLElement, ctx: ToolCtx) {
  let view: View, lines: Line[] = [], raw = '', dirty = false, busy = false;
  let edited: Entry | 'new' | null = null;
  let query = '';
  const pings = new Map<string, string>();

  host.innerHTML = `
    <div class="t-row" style="gap:8px;flex-wrap:wrap;">
      <button type="button" class="t-btn" data-add>Ajouter une adresse</button>
      <input class="t-input" type="search" data-q placeholder="Chercher…" aria-label="Chercher dans le fichier" style="max-width:200px;" />
      <button type="button" class="t-btn" data-reload>Recharger</button>
      <button type="button" class="t-btn" data-folder>Ouvrir le dossier</button>
    </div>
    <div data-form></div>
    <div data-table style="overflow:auto;margin-top:10px;"></div>
    <details style="margin-top:10px;"><summary>Autres lignes du fichier</summary>
      <textarea class="t-textarea" data-raw rows="8" spellcheck="false" aria-label="Autres lignes du fichier" style="width:100%;font-family:monospace;margin-top:6px;"></textarea>
      <label class="t-row"><input type="checkbox" data-bottom ${ctx.opts.bottom ? 'checked' : ''} /> Si je les modifie, les placer à la fin du fichier</label></details>
    <details style="margin-top:6px;"><summary>Sauvegardes</summary><div data-backups style="margin-top:6px;"></div></details>
    <label class="t-row" style="margin-top:8px;"><input type="checkbox" data-loop ${ctx.opts.loopbackDuplicates ? 'checked' : ''} /> Signaler aussi les doublons vers ce PC (127.0.0.1, 0.0.0.0…)</label>
    <div class="t-row" style="margin-top:12px;gap:8px;"><button type="button" class="t-btn t-btn-primary" data-save>Enregistrer</button><span class="t-muted" data-state role="status"></span></div>`;
  const $ = <T extends HTMLElement>(s: string) => host.querySelector(s) as T;

  async function load() {
    view = await ctx.call<View>('read');
    use(view.lines, false);
    $('[data-backups]').innerHTML = view.backups.length
      ? view.backups.map((b) => `<div class="t-row"><span>${esc(backupDate(b))}</span><button type="button" class="t-btn t-btn-sm" data-restore="${esc(b)}">Reprendre</button></div>`).join('')
      : '<p class="t-muted" style="margin:0;">Aucune pour le moment.</p>';
    host.querySelectorAll<HTMLElement>('[data-restore]').forEach((b) => b.addEventListener('click', async () => {
      try { use(await ctx.call<Line[]>('backup', { name: b.dataset.restore }), true); ctx.toast('Sauvegarde reprise. Vérifiez, puis enregistrez.'); } catch (e) { ctx.toast(errText(e)); }
    }));
  }
  function use(l: Line[], changed: boolean) {
    lines = l; raw = rawText(l); dirty = changed; edited = null;
    $<HTMLTextAreaElement>('[data-raw]').value = raw;
    paint();
  }
  function paintState() {
    $<HTMLButtonElement>('[data-save]').disabled = !dirty || busy;
    $('[data-state]').textContent = busy ? 'En attente de l’autorisation Windows…' : dirty ? 'Modifications à enregistrer.' : view?.readOnly ? 'Le fichier est en lecture seule.' : '';
  }

  function paint() {
    const all = lines.filter(isEntry), dup = duplicates(all, $<HTMLInputElement>('[data-loop]').checked);
    const hit = all.filter((e) => !query || `${e.address} ${e.hosts} ${e.comment}`.toLowerCase().includes(query));
    $('[data-table]').innerHTML = hit.length ? `<table style="width:100%;border-collapse:collapse;font-size:.85rem;"><thead><tr style="text-align:left;"><th>Active</th><th>Adresse</th><th>Sites</th><th>Commentaire</th><th></th></tr></thead><tbody>
      ${hit.slice(0, SHOWN).map((e) => `<tr data-i="${lines.indexOf(e)}" style="border-top:1px solid var(--t-border);">
        <td><input type="checkbox" data-act ${e.active ? 'checked' : ''} aria-label="Activer ${esc(e.hosts)}" /></td>
        <td>${esc(e.address)} ${esc(pings.get(e.address) || '')}</td><td style="word-break:break-word;">${esc(e.hosts)}${dup.has(e) ? ' <span style="color:#d97706;">doublon</span>' : ''}</td><td>${esc(e.comment)}</td>
        <td style="white-space:nowrap;text-align:right;"><button type="button" class="t-btn t-btn-sm" data-ping title="Vérifier que cette adresse répond">Tester</button> <button type="button" class="t-btn t-btn-sm" data-edit>Modifier</button> <button type="button" class="t-btn t-btn-sm t-btn-danger" data-del>Supprimer</button></td></tr>`).join('')}</tbody></table>
      ${hit.length > SHOWN ? `<p class="t-muted">… et ${hit.length - SHOWN} autres. Cherchez pour les voir.</p>` : ''}` : '<p class="t-muted">Aucune adresse.</p>';
    $('[data-table]').querySelectorAll<HTMLElement>('[data-i]').forEach((row) => {
      const e = lines[Number(row.dataset.i)] as Entry;
      row.querySelector('[data-act]')!.addEventListener('change', (x) => { e.active = (x.target as HTMLInputElement).checked; dirty = true; paintState(); });
      row.querySelector('[data-edit]')!.addEventListener('click', () => { edited = e; form(); });
      row.querySelector('[data-del]')!.addEventListener('click', () => { lines = lines.filter((l) => l !== e); dirty = true; paint(); });
      row.querySelector('[data-ping]')!.addEventListener('click', async () => {
        pings.set(e.address, '…'); paint();
        const ok = await ctx.call<boolean>('ping', { address: e.address }).catch(() => false);
        pings.set(e.address, ok ? '✅' : '❌ sans réponse'); paint();
      });
    });
    if (!edited) $('[data-form]').innerHTML = '';
    paintState();
  }

  function form() {
    const e = edited === 'new' ? { address: '', hosts: '', comment: '', active: true } : edited!;
    const f = $('[data-form]');
    f.innerHTML = `<form class="t-card" style="margin-top:10px;"><div class="t-row" style="gap:10px;flex-wrap:wrap;align-items:end;">
      <label>Adresse IP <input class="t-input" name="address" value="${esc(e.address)}" placeholder="127.0.0.1" required /></label>
      <label style="flex:1;">Sites, séparés par un espace <input class="t-input" name="hosts" value="${esc(e.hosts)}" placeholder="exemple.fr www.exemple.fr" required /></label>
      <label>Commentaire <input class="t-input" name="comment" value="${esc(e.comment)}" /></label>
      <button class="t-btn t-btn-primary">Valider</button><button type="button" class="t-btn" data-cancel>Annuler</button></div></form>`;
    const box = f.querySelector('form')!, v = (n: string) => (box.elements.namedItem(n) as HTMLInputElement).value.trim();
    (box.elements.namedItem('address') as HTMLElement).focus();
    f.querySelector('[data-cancel]')!.addEventListener('click', () => { edited = null; paint(); });
    box.addEventListener('submit', async (x) => {
      x.preventDefault();
      const hosts = v('hosts').split(/\s+/).filter(Boolean);
      const c = await ctx.call<{ address: boolean; hosts: boolean }>('check', { address: v('address'), hosts: hosts.join(' ') });
      if (!c.address) return ctx.toast('Cette adresse IP n’est pas valable.');
      if (!c.hosts) return ctx.toast('Un des noms de site n’est pas valable.');
      // Windows reads 9 names per line: the others get their own line.
      const parts: Entry[] = [];
      for (let i = 0; i < hosts.length; i += MAX_HOSTS) parts.push({ address: v('address'), hosts: hosts.slice(i, i + MAX_HOSTS).join(' '), comment: v('comment'), active: e.active });
      const at = edited === 'new' ? -1 : lines.indexOf(edited as Line);
      if (at < 0) lines.push(...parts); else lines.splice(at, 1, ...parts);
      edited = null; dirty = true; paint();
    });
  }

  $('[data-add]').addEventListener('click', () => { edited = 'new'; form(); });
  $('[data-q]').addEventListener('input', (e) => { query = (e.target as HTMLInputElement).value.trim().toLowerCase(); paint(); });
  $('[data-raw]').addEventListener('input', () => { dirty = true; paintState(); });
  $('[data-loop]').addEventListener('change', async (e) => { paint(); await ctx.setOpts({ loopbackDuplicates: (e.target as HTMLInputElement).checked }); });
  $('[data-bottom]').addEventListener('change', (e) => void ctx.setOpts({ bottom: (e.target as HTMLInputElement).checked }));
  $('[data-folder]').addEventListener('click', () => ctx.call('folder').catch((e) => ctx.toast(errText(e))));
  $('[data-reload]').addEventListener('click', async () => {
    if (dirty && !(await window.confirm('Abandonner vos modifications ?'))) return;
    load().catch((e) => ctx.toast(errText(e)));
  });
  $('[data-save]').addEventListener('click', async () => {
    let unlock = false;
    if (view.readOnly) {
      if (!(await window.confirm('Ce fichier est en lecture seule. Le modifier quand même ?'))) return;
      unlock = true;
    }
    const all = withRaw(lines, $<HTMLTextAreaElement>('[data-raw]').value, raw, $<HTMLInputElement>('[data-bottom]').checked);
    busy = true; paintState();
    try {
      await ctx.call('save', { lines: all, expected: view.sha, unlock });
      busy = false;
      await load();
      ctx.toast('Fichier hosts enregistré. L’ancien est dans les sauvegardes.');
    } catch (e) { busy = false; paintState(); ctx.toast(errText(e)); }
  });
  await load();
}
