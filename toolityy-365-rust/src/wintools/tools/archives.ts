/** Archives in the right-click menu: options, and the window that does the work. */
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { invoke } from '@tauri-apps/api/core';
import { baseName, busy, cancelAll, count, dirName, folderButton, folderField, form, isCancel, job, joinPath, Report, showReport, stem } from '../../apps/archiveUi';
import type { ExplorerController } from '../../apps/explorer';
import { errText, esc, Selection, ToolCtx, wt } from '../api';

export async function options(host: HTMLElement, ctx: ToolCtx) {
  const s = await ctx.call<{ installed: boolean; extensions: string[] }>('status');
  host.innerHTML = `<p class="t-muted" style="margin:0 0 10px;">${s.installed ? 'Le menu du clic droit est en place.' : 'Activez l’outil pour ajouter le menu du clic droit.'} Sur Windows 11, il se trouve dans « Afficher plus d’options ».</p>
    <label class="t-row" style="font-size:.86rem;"><input type="checkbox" data-own ${ctx.opts.ownFolder ? 'checked' : ''}> « Extraire ici » : ranger dans un nouveau dossier quand l’archive contient plusieurs éléments</label>
    <p class="t-muted" style="margin:10px 0 0;font-size:.82rem;">« Ouvrir » et « Extraire » : ${esc(s.extensions.map((x) => x.slice(1)).join(', '))}. « Compresser en ZIP » : tous les fichiers et dossiers.</p>`;
  host.querySelector('[data-own]')!.addEventListener('change', async (e) => {
    const box = e.target as HTMLInputElement;
    try { await ctx.setOpts({ ownFolder: box.checked }); } catch (x) { box.checked = !box.checked; ctx.toast(errText(x)); }
  });
}

/** Runs one choice of the menu. Null when the user gave up. */
async function work({ verb, files }: Selection, ctx: ToolCtx): Promise<Report | null> {
  const total: Report = { dest: '', done: 0, skipped: 0, errors: [], moreErrors: 0 };
  const add = (r: Report) => { total.dest = r.dest; total.done += r.done; total.skipped += r.skipped; total.moreErrors += r.moreErrors; total.errors.push(...r.errors); };
  if (verb === 'zip') {
    const dir = dirName(files[0]);
    const one = files.length === 1 && (await invoke<{ kind: string }>('exp_resolve', { path: files[0] }));
    const name = one ? (one.kind === 'dir' ? baseName(files[0]) : stem(baseName(files[0]))) : baseName(dir).replace(/[:\\/]/g, '') || 'Archive';
    add(await job<Report>('Compression', 'arc_create', { req: { files, out: joinPath(dir, `${name}.zip`), format: 'zip', password: null, level: 5, hideNames: false } }));
    return total;
  }
  let dest = '';
  const one = files.length === 1;
  if (verb === 'to') {
    const v = await form(one ? `Extraire « ${baseName(files[0])} »` : `Extraire ${files.length} archives`, folderField(one ? joinPath(dirName(files[0]), stem(baseName(files[0]))) : dirName(files[0])) + (one ? '' : '<p class="t-muted">Chaque archive aura son propre dossier.</p>'), 'Extraire', (x) => (x.dest.trim() ? '' : 'Choisissez un dossier.'), folderButton);
    if (!v) return null;
    dest = v.dest.trim();
  }
  for (const f of files) {
    try {
      const to = verb === 'here' ? dirName(f) : one ? dest : joinPath(dest, stem(baseName(f)));
      add(await job<Report>(`Extraction de « ${baseName(f)} »`, 'arc_extract', { req: { archive: f, dest: to, password: null, select: [], base: '', ownFolder: verb === 'here' && !!ctx.opts.ownFolder } }));
    } catch (e) {
      if (isCancel(e)) return null;
      total.errors.push(`${baseName(f)} : ${errText(e)}`);
    }
  }
  return total;
}

export async function panel(host: HTMLElement, ctx: ToolCtx) {
  const win = getCurrentWindow();
  let explorer: ExplorerController | null = null, active = false, again = false;
  host.innerHTML = '<p class="t-muted">Préparation…</p>';

  async function next() {
    if (active) { again = true; return; }
    active = true;
    try {
      for (;;) {
        again = false;
        const s = await wt.takeSelection('archives');
        if (!s?.files.length) { if (again) continue; break; }
        await one(s);
      }
    } finally { active = false; }
    // Nothing left to read: the window was only there for the progress.
    if (!explorer) await win.destroy();
  }

  async function one(s: Selection) {
    if (s.verb === 'open') {
      if (!explorer) {
        const { mountExplorer } = await import('../../apps/explorer');
        // This small window has no editor: files go to their usual program.
        explorer = await mountExplorer(host, { showToast: ctx.toast, openFile: (path) => invoke('exp_open', { path, confirmed: false }) });
      }
      explorer.open(s.files[0]);
      if (s.files.length > 1) ctx.toast('Une seule archive s’ouvre à la fois : voici la première.');
      return;
    }
    if (!explorer) host.innerHTML = `<p class="t-muted">${s.verb === 'zip' ? 'Compression' : 'Extraction'} : ${esc(s.files.length === 1 ? baseName(s.files[0]) : count(s.files.length, 'élément'))}</p>`;
    try {
      const r = await work(s, ctx);
      if (r) await showReport(r, s.verb === 'zip' ? `« ${baseName(r.dest)} » est prêt.` : `${count(r.done, 'fichier extrait', 'fichiers extraits')}.`, ctx.toast);
    } catch (e) {
      if (!isCancel(e)) await showReport({ dest: '', done: 0, skipped: 0, errors: [errText(e)], moreErrors: 0 }, s.verb === 'zip' ? 'La compression n’a pas pu se terminer.' : 'L’extraction n’a pas pu se terminer.', ctx.toast);
    }
  }

  await win.onCloseRequested(async (e) => {
    if (!busy()) return;
    e.preventDefault();
    if (await window.confirm('Une opération est en cours. L’arrêter et fermer ?')) { await cancelAll(); await win.destroy(); }
  });
  await listen('wt-selection', () => void next());
  await next();
}
