import { CloudDrive, CloudEntry, rustApi } from '../api/tauriBridge';
import { fmtDate, isCancel, job } from './archiveUi';

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m] || m));

function fmtBytes(n: number): string {
  if (!n) return '—';
  const u = ['o', 'Ko', 'Mo', 'Go'];
  let i = 0, v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i ? 1 : 0)} ${u[i]}`;
}

function iconForEntry(e: CloudEntry): string {
  if (e.isDir) return '📁';
  const ext = e.ext.toLowerCase();
  if (ext === 'pdf') return '📕';
  if (/^(docx?|rtf|txt|md)$/.test(ext)) return '📝';
  if (/^(xlsx?|csv|tsv)$/.test(ext)) return '📊';
  if (/^(pptx?)$/.test(ext)) return '📽️';
  if (/^(png|jpe?g|webp|gif|bmp|svg|avif)$/.test(ext)) return '🖼️';
  if (/^(mp4|mkv|webm|avi|mov|m4v|wmv|flv|ts)$/.test(ext)) return '🎬';
  if (/^(mp3|flac|wav|ogg|m4a|aac|opus|wma)$/.test(ext)) return '🎵';
  if (/^(zip|rar|7z|tar|gz)$/.test(ext)) return '🗜️';
  return '📄';
}

interface CustomCloudFolder {
  id: string;
  name: string;
  path: string;
}

export function mountCloudDrive(
  root: HTMLElement,
  opts: { showToast: (m: string) => void; openPath: (p: string) => Promise<void>; /** Explorer of the suite, where files can be copied, renamed and deleted. */ openInExplorer?: (p: string) => unknown }
) {
  const { showToast, openPath } = opts;
  let detectedDrives: CloudDrive[] = [];
  let customFolders: CustomCloudFolder[] = [];
  let activeRootPath = '';
  let activeDriveName = '';
  let currentDir = '';
  let entries: CloudEntry[] = [];
  let searchQ = '';
  /** Why the folder could not be read. */
  let readError = '', drivesError = '';
  /** Results of a search in the folders below. */
  let results: { query: string; more: boolean } | null = null;
  let turn = 0;

  async function loadAllDrives() {
    const [d, custom] = await Promise.all([
      rustApi.cloudListDrives().then((x) => { drivesError = ''; return x; }).catch((e) => { drivesError = String(e); return []; }),
      rustApi.storeGet<CustomCloudFolder[]>('cloud_custom_folders', []).catch(() => [])
    ]);
    detectedDrives = d || [];
    customFolders = Array.isArray(custom) ? custom : [];
    if (!currentDir) {
      const first = detectedDrives.find((x) => x.connected) || (customFolders[0] ? { path: customFolders[0].path, name: customFolders[0].name } : null);
      if (first) {
        activeRootPath = first.path;
        activeDriveName = first.name;
        await openDir(first.path);
        return;
      }
      render();
    } else await openDir(currentDir);
  }

  async function openDir(dirPath: string) {
    const t = ++turn;
    let list: CloudEntry[] = [], error = '';
    try {
      list = await rustApi.cloudListDir(dirPath);
    } catch (e) {
      error = String(e);
    }
    // Another folder was opened meanwhile.
    if (t !== turn) return;
    [currentDir, entries, readError, results] = [dirPath, list, error, null];
    render();
  }

  async function searchBelow() {
    const query = searchQ.trim(), dir = currentDir;
    if (!query) return;
    try {
      const r = await job<{ entries: { name: string; path: string; dir: boolean; size: number; mtime: number | null }[]; more: boolean }>('Recherche', 'exp_search', { path: dir, query, hidden: false });
      if (dir !== currentDir) return;
      entries = r.entries.map((e) => ({ name: e.name, path: e.path, isDir: e.dir, size: e.size, ext: e.dir ? '' : (/\.([^.]+)$/.exec(e.name)?.[1] || '').toLowerCase(), modified: fmtDate(e.mtime) }) as CloudEntry);
      results = { query, more: r.more };
      searchQ = '';
      render();
    } catch (e) {
      if (!isCancel(e)) showToast(String(e));
    }
  }

  function parentDirOf(p: string): string {
    const clean = p.replace(/[\\/]+$/, '');
    const idx = Math.max(clean.lastIndexOf('\\'), clean.lastIndexOf('/'));
    if (idx <= 2) return clean;
    return clean.slice(0, idx);
  }

  function render() {
    const filtered = entries.filter((e) => !searchQ || e.name.toLowerCase().includes(searchQ.toLowerCase()));
    const canGoUp = currentDir && activeRootPath && currentDir.replace(/[\\/]+$/, '').toLowerCase() !== activeRootPath.replace(/[\\/]+$/, '').toLowerCase();

    root.innerHTML = `
      <div style="display:grid;grid-template-columns:270px minmax(0,1fr);gap:14px;height:100%;min-height:0;">
        <!-- LEFT SIDEBAR: CLOUD PROVIDERS -->
        <aside class="t-card" style="display:flex;flex-direction:column;gap:10px;overflow-y:auto;">
          <div class="t-between">
            <h3 style="margin:0;font-size:0.95rem;">☁️ Mes Clouds</h3>
            <button type="button" class="t-btn t-btn-sm" id="clRefreshBtn" title="Actualiser">🔄</button>
          </div>
          <p class="t-muted" style="margin:0;font-size:0.78rem;line-height:1.4;">
            Accédez directement à vos dossiers synchronisés OneDrive, Google Drive, Dropbox, iCloud, Nextcloud ou tout autre cloud.
          </p>

          <div style="display:flex;flex-direction:column;gap:6px;">
            ${detectedDrives.map((d) => `
              <div class="mu-card-box" style="display:flex;flex-direction:column;gap:5px;${d.connected && activeRootPath === d.path ? 'border-color:var(--t-accent);' : ''}">
                <div class="t-between">
                  <strong style="font-size:0.84rem;">${d.icon} ${esc(d.name)}</strong>
                  <span style="font-size:0.68rem;font-weight:700;color:${d.connected ? 'var(--t-ok)' : 'var(--t-muted)'};">${d.connected ? '● Connecté' : 'Web'}</span>
                </div>
                <div class="t-row" style="gap:5px;">
                  ${d.connected
                    ? `<button type="button" class="t-btn t-btn-primary t-btn-sm" data-cl-open="${esc(d.path)}" data-cl-name="${esc(d.name)}" style="flex:1;">📂 Parcourir</button>`
                    : `<button type="button" class="t-btn t-btn-primary t-btn-sm" data-cl-embed-id="${esc(d.id)}" data-cl-embed-name="${esc(d.name)}" data-cl-embed-url="${esc(d.webUrl)}" style="flex:1;">☁️ Ouvrir dans Toolityy</button>`
                  }
                  <button type="button" class="t-btn t-btn-sm" data-cl-embed-id="${esc(d.id)}" data-cl-embed-name="${esc(d.name)}" data-cl-embed-url="${esc(d.webUrl)}" title="Ouvrir ${esc(d.name)} dans une fenêtre intégrée Toolityy Suite">🔲</button>
                </div>
              </div>
            `).join('')}

            ${customFolders.map((c) => `
              <div class="mu-card-box" style="display:flex;align-items:center;gap:6px;${activeRootPath === c.path ? 'border-color:var(--t-accent);' : ''}">
                <button type="button" class="t-btn t-btn-sm" data-cl-open="${esc(c.path)}" data-cl-name="${esc(c.name)}" style="flex:1;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">☁️ ${esc(c.name)}</button>
                <button type="button" class="t-btn t-btn-sm t-btn-danger" data-cl-rm="${esc(c.id)}" title="Retirer">✕</button>
              </div>
            `).join('')}
            ${drivesError ? `<p style="margin:0;font-size:0.8rem;">Les clouds de ce PC n’ont pas pu être cherchés : ${esc(drivesError)}</p>` : ''}
          </div>

          <button type="button" class="t-btn t-btn-primary" id="clAddCustomBtn" style="margin-top:auto;">+ Lier un dossier Cloud / Réseau</button>
        </aside>

        <!-- RIGHT: CLOUD FILE EXPLORER -->
        <section class="t-card" style="display:flex;flex-direction:column;min-height:0;overflow:hidden;">
          ${!currentDir ? `
            <div style="margin:auto;text-align:center;max-width:460px;padding:30px;">
              <div style="font-size:3rem;margin-bottom:10px;">☁️</div>
              <h2 style="margin:0 0 8px;">Vos fichiers Cloud au même endroit</h2>
              <p class="t-muted" style="line-height:1.5;margin:0 0 18px;">
                Si vous utilisez OneDrive, Google Drive, Dropbox ou iCloud sur ce PC, ils apparaissent à gauche. Vous pouvez aussi lier n’importe quel dossier synchronisé ou ouvrir leur site web en 1 clic.
              </p>
              <button type="button" class="t-btn t-btn-primary" id="clEmptyAdd">+ Lier un dossier Cloud</button>
            </div>
          ` : `
            <div class="t-between" style="margin-bottom:10px;padding-bottom:10px;border-bottom:1px solid var(--t-border);">
              <div class="t-row" style="min-width:0;flex:1;">
                ${canGoUp ? '<button type="button" class="t-btn t-btn-sm" id="clUpBtn">⬆ Retour</button>' : ''}
                <strong style="font-size:0.9rem;">${esc(activeDriveName)}</strong>
                <span class="t-muted t-mono" style="font-size:0.74rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(currentDir)}</span>
              </div>
              <div class="t-row">
                <input class="t-input" id="clSearch" value="${esc(searchQ)}" placeholder="Filtrer, Entrée : sous-dossiers" title="Entrée cherche aussi dans les sous-dossiers" aria-label="Filtrer" style="width:220px;padding:5px 9px;font-size:0.8rem;" />
                ${opts.openInExplorer ? '<button type="button" class="t-btn t-btn-sm" id="clExplorerBtn" title="Copier, renommer, supprimer">Gérer les fichiers</button>' : ''}
                <button type="button" class="t-btn t-btn-sm" id="clOpenWinBtn" title="Ouvrir ce dossier dans Windows">Dossier</button>
              </div>
            </div>

            <div style="flex:1;overflow-y:auto;display:flex;flex-direction:column;gap:4px;">
              ${results ? `<div class="t-row" style="padding:4px 8px;"><span class="t-muted">${entries.length} résultat${entries.length > 1 ? 's' : ''} pour « ${esc(results.query)} »${results.more ? ', les premiers seulement' : ''}</span><button type="button" class="t-btn t-btn-sm" id="clEndSearch">Revenir au dossier</button></div>` : ''}
              ${readError ? `<div style="padding:16px;" role="alert"><strong>Ce dossier n’a pas pu être lu.</strong><p class="t-muted">${esc(readError)}</p><p class="t-muted">Vérifiez que le disque est branché ou que le programme du cloud est connecté.</p><button type="button" class="t-btn t-btn-sm" id="clRetry">Réessayer</button></div>`
                : !filtered.length ? `<p class="t-muted" style="padding:16px;">${results || searchQ ? 'Aucun fichier trouvé.' : 'Ce dossier est vide.'}</p>` : filtered.map((e) => `
                <div class="ps-layer-row" data-cl-item="${esc(e.path)}" data-cl-dir="${e.isDir ? '1' : '0'}" style="padding:8px 11px;">
                  <span style="font-size:1.15rem;">${iconForEntry(e)}</span>
                  <span style="flex:1;font-weight:${e.isDir ? '700' : '500'};overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(e.name)}</span>
                  <span class="t-muted" style="font-size:0.74rem;min-width:74px;text-align:right;">${fmtBytes(e.size)}</span>
                  <span class="t-muted" style="font-size:0.72rem;min-width:110px;text-align:right;">${esc(e.modified)}</span>
                </div>
              `).join('')}
            </div>
          `}
        </section>
      </div>
    `;

    root.querySelector('#clRefreshBtn')?.addEventListener('click', loadAllDrives);
    const addCustom = async () => {
      const dir = await rustApi.pickFolder();
      if (!dir) return;
      const name = dir.split(/[\\/]/).filter(Boolean).pop() || 'Mon Cloud';
      customFolders.push({ id: 'cf_' + Date.now(), name, path: dir });
      await rustApi.storeSet('cloud_custom_folders', customFolders);
      activeRootPath = dir;
      activeDriveName = name;
      showToast(`Dossier « ${name} » lié à Mes Clouds !`);
      await openDir(dir);
    };
    root.querySelector('#clAddCustomBtn')?.addEventListener('click', addCustom);
    root.querySelector('#clEmptyAdd')?.addEventListener('click', addCustom);

    root.querySelectorAll<HTMLButtonElement>('[data-cl-open]').forEach((b) => {
      b.addEventListener('click', () => {
        activeRootPath = b.dataset.clOpen || '';
        activeDriveName = b.dataset.clName || 'Cloud';
        searchQ = '';
        openDir(activeRootPath);
      });
    });
    root.querySelectorAll<HTMLButtonElement>('[data-cl-embed-url]').forEach((b) => {
      b.addEventListener('click', async () => {
        const id = b.dataset.clEmbedId || 'cloud';
        const name = b.dataset.clEmbedName || 'Cloud';
        const url = b.dataset.clEmbedUrl || '';
        if (!url) return;
        try {
          await rustApi.cloudOpenEmbedded(id, name, url);
        } catch (err) {
          showToast('Erreur ouverture Cloud : ' + String(err));
        }
      });
    });
    root.querySelectorAll<HTMLButtonElement>('[data-cl-rm]').forEach((b) => {
      b.addEventListener('click', async () => {
        customFolders = customFolders.filter((x) => x.id !== b.dataset.clRm);
        await rustApi.storeSet('cloud_custom_folders', customFolders);
        render();
      });
    });

    root.querySelector('#clUpBtn')?.addEventListener('click', () => openDir(parentDirOf(currentDir)));
    root.querySelector('#clOpenWinBtn')?.addEventListener('click', () => { if (currentDir) rustApi.photoOpenFolder(currentDir).catch((e) => showToast(String(e))); });
    root.querySelector('#clExplorerBtn')?.addEventListener('click', () => void opts.openInExplorer?.(currentDir));
    root.querySelector('#clRetry')?.addEventListener('click', () => void openDir(currentDir));
    root.querySelector('#clEndSearch')?.addEventListener('click', () => void openDir(currentDir));
    root.querySelector('#clSearch')?.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter') void searchBelow(); });
    root.querySelector('#clSearch')?.addEventListener('input', (e) => {
      searchQ = (e.target as HTMLInputElement).value;
      render();
      const inp = root.querySelector('#clSearch') as HTMLInputElement | null;
      if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
    });

    root.querySelectorAll<HTMLElement>('[data-cl-item]').forEach((row) => {
      row.addEventListener('click', async () => {
        const p = row.dataset.clItem || '';
        if (row.dataset.clDir === '1') {
          searchQ = '';
          await openDir(p);
        } else {
          await openPath(p);
        }
      });
    });
  }

  loadAllDrives();
}
