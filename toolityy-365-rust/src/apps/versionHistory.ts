import { rustApi, type VersionList } from '../api/tauriBridge';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const size = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} Ko` : `${(n / 1048576).toFixed(1).replace('.', ',')} Mo`);

/** Card of the settings: previous versions of the documents, by document. */
export async function mountVersionHistory(root: HTMLElement, opts: { showToast: (m: string) => void; openPath: (p: string) => Promise<void> }) {
  let list: VersionList;
  try { list = await rustApi.versionsList(); } catch (e) { root.textContent = `Historique des versions indisponible : ${String(e)}`; return; }
  const refresh = () => mountVersionHistory(root, opts);
  const groups = new Map<string, VersionList['versions']>();
  for (const x of list.versions) groups.set(x.path, [...(groups.get(x.path) || []), x]);

  root.innerHTML = `
    <h3 style="margin:0 0 8px;">🕘 Historique des versions</h3>
    <p class="t-muted" style="margin:0 0 10px;line-height:1.5;">Quand vous enregistrez par-dessus un document, Toolityy garde l’ancien (20 versions par document, sur cet ordinateur seulement). Le Broyeur Secret efface aussi ces versions.</p>
    <label style="display:flex;gap:8px;align-items:center;margin-bottom:10px;font-size:0.86rem;"><input type="checkbox" data-v="on" ${list.enabled ? 'checked' : ''} /> Garder les anciennes versions</label>
    ${groups.size ? '' : '<p class="t-muted" style="margin:0;">Aucune ancienne version pour l’instant.</p>'}
    <div style="max-height:380px;overflow:auto;">${Array.from(groups).map(([path, items]) => `
      <details style="margin-bottom:6px;"><summary style="cursor:pointer;" title="${esc(path)}"><strong>${esc(items[0].name)}</strong> <span class="t-muted">— ${items.length} version${items.length > 1 ? 's' : ''}</span></summary>
        <div class="t-muted" style="font-size:0.76rem;margin:4px 0;word-break:break-all;">${esc(path)}</div>
        ${items.map((x) => `<div class="t-between" style="padding:5px 0;border-top:1px solid var(--t-border);gap:8px;">
          <span>${new Date(x.savedAt).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })} <span class="t-muted">• ${size(x.size)}</span></span>
          <span class="t-row" style="gap:6px;"><button type="button" class="t-btn t-btn-sm" data-v="copy" data-id="${esc(x.id)}">Enregistrer une copie</button><button type="button" class="t-btn t-btn-sm t-btn-primary" data-v="back" data-id="${esc(x.id)}">Revenir à cette version</button></span>
        </div>`).join('')}
      </details>`).join('')}</div>
    ${groups.size ? `<button type="button" class="t-btn t-btn-sm" data-v="clear" style="margin-top:8px;">Tout effacer (${size(list.total)})</button>` : ''}`;

  const find = (el: HTMLElement) => list.versions.find((x) => x.id === el.dataset.id)!;
  const on = (name: string, ev: string, fn: (el: HTMLElement) => Promise<void>) =>
    root.querySelectorAll<HTMLButtonElement>(`[data-v="${name}"]`).forEach((el) => el.addEventListener(ev, async () => {
      el.disabled = true;
      try { await fn(el); } catch (err) { opts.showToast(String(err)); } finally { el.disabled = false; }
    }));

  on('on', 'change', async (el) => {
    list.enabled = (el as HTMLInputElement).checked;
    await rustApi.versionsSetEnabled(list.enabled);
  });
  on('copy', 'click', async (el) => {
    const x = find(el);
    const dot = x.name.lastIndexOf('.');
    const ext = x.name.slice(dot + 1);
    const day = new Date(x.savedAt).toLocaleDateString('fr-CA');
    const dest = await rustApi.saveFilePath(`${x.name.slice(0, dot)} (version du ${day}).${ext}`, [{ name: `Fichier .${ext.toUpperCase()}`, extensions: [ext] }]);
    if (!dest) return;
    await rustApi.versionsRestore(x.id, dest);
    opts.showToast('Copie enregistrée !');
  });
  on('back', 'click', async (el) => {
    const x = find(el);
    // window.confirm is asynchronous in the packaged application.
    if (!await window.confirm(`Remplacer « ${x.name} » par sa version du ${new Date(x.savedAt).toLocaleString('fr-FR')} ?\n\nLe contenu actuel ${list.enabled ? 'sera gardé dans l’historique' : 'sera perdu, car l’historique est désactivé'}.`)) return;
    const path = await rustApi.versionsRestore(x.id);
    opts.showToast('Ancienne version remise en place.');
    await refresh();
    await opts.openPath(path);
  });
  on('clear', 'click', async () => {
    if (!await window.confirm('Effacer toutes les anciennes versions ? Vos documents actuels ne changent pas, mais vous ne pourrez plus revenir en arrière.')) return;
    await rustApi.versionsClear();
    await refresh();
  });
}
