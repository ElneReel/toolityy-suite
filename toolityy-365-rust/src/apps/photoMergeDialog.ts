/** Window that merges several photos: exposures of one scene (HDR) or overlapping views (panorama). */
import { rustApi, type PhotoMergeResult } from '../api/tauriBridge';
import { openPhotoDialog } from './photoDialog';

const esc = (s: string) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const nameOf = (p: string) => p.split(/[\\/]/).pop() || p;
const LIMITS = { hdr: 9, panorama: 12 };

export function openMergeDialog(kind: 'hdr' | 'panorama', paths: string[], showToast: (m: string) => void, onDone: (r: PhotoMergeResult) => void, onOpen: (path: string) => void) {
  const max = LIMITS[kind];
  if (paths.length < 2 || paths.length > max) {
    return showToast(kind === 'hdr'
      ? `Sélectionnez de 2 à ${max} photos de la même scène, prises avec des expositions différentes (Ctrl + clic).`
      : `Sélectionnez de 2 à ${max} photos qui se chevauchent (Ctrl + clic).`);
  }
  let outDir = '', job = '', closed = false;
  const dlg = openPhotoDialog(`
    <h3 style="margin:0 0 6px;font-size:1rem">${kind === 'hdr' ? 'Fusion HDR' : 'Panorama'}</h3>
    <div class="t-muted" style="font-size:0.78rem">${kind === 'hdr'
      ? 'Réunit les zones bien exposées de chaque photo. Les prises à main levée sont alignées.'
      : 'Assemble des photos qui se chevauchent d’environ un tiers, dans n’importe quel ordre.'} Vos photos ne sont jamais modifiées.</div>
    <div class="t-mono" style="font-size:0.76rem;margin:8px 0;max-height:110px;overflow:auto">${paths.map((p) => esc(nameOf(p))).join('<br>')}</div>
    <div data-opts style="display:flex;flex-direction:column;gap:7px;font-size:0.82rem">
      ${kind === 'hdr' ? '<label><input type="checkbox" data-ghost checked /> Réduire les fantômes (personnes ou objets qui ont bougé)</label>' : '<label><input type="checkbox" data-crop checked /> Rogner les bords vides</label>'}
      <label>Format <select class="t-select" data-fmt><option value="jpg">JPG</option><option value="png">PNG (sans perte)</option></select></label>
      <div>Enregistrer dans : <span class="t-mono" data-dir>le dossier de la première photo</span> <button class="t-btn t-btn-sm" data-pick>Changer…</button></div>
    </div>
    <div data-run style="display:none;margin-top:12px"><div data-step style="font-size:0.8rem"></div><progress data-bar max="100" value="0" style="width:100%"></progress></div>
    <div data-result style="margin-top:12px;font-size:0.82rem"></div>
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px">
      <button class="t-btn" data-close>Annuler</button><button class="t-btn t-btn-primary" data-go>${kind === 'hdr' ? 'Fusionner' : 'Assembler'}</button>
    </div>`, { width: 620, onClose: () => { closed = true; if (job) void rustApi.photoMergeCancel(job); } });
  const go = dlg.$<HTMLButtonElement>('[data-go]'), result = dlg.$('[data-result]');
  dlg.$('[data-pick]').addEventListener('click', async () => {
    const d = await rustApi.pickFolder();
    if (d) { outDir = d; dlg.$('[data-dir]').textContent = d; }
  });
  dlg.$('[data-close]').addEventListener('click', () => dlg.close());
  go.addEventListener('click', async () => {
    job = `m${Date.now()}`;
    go.disabled = true; result.textContent = '';
    dlg.$('[data-opts]').style.display = 'none'; dlg.$('[data-run]').style.display = 'block';
    try {
      const r = await rustApi.photoMerge({
        job, kind, paths, outDir, format: dlg.$<HTMLSelectElement>('[data-fmt]').value as 'jpg' | 'png',
        deghost: dlg.el.querySelector<HTMLInputElement>('[data-ghost]')?.checked ?? false,
        autoCrop: dlg.el.querySelector<HTMLInputElement>('[data-crop]')?.checked ?? false,
      }, (p) => { dlg.$('[data-step]').textContent = p.text; dlg.$<HTMLProgressElement>('[data-bar]').value = p.pct; });
      job = '';
      onDone(r);
      if (closed) return showToast(`Enregistré : ${nameOf(r.path)}`);
      result.innerHTML = `
        ${r.preview ? `<img src="${esc(r.preview)}" alt="" style="max-width:100%;max-height:320px;border-radius:6px;display:block;margin:0 auto 8px" />` : ''}
        <strong>${esc(nameOf(r.path))}</strong> — ${r.width} × ${r.height} px
        ${r.notes.length ? `<ul style="margin:6px 0 0;padding-left:18px">${r.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
        <div style="display:flex;gap:8px;margin-top:8px"><button class="t-btn t-btn-primary" data-open>Ouvrir la photo</button><button class="t-btn" data-show>Afficher le dossier</button></div>`;
      go.style.display = 'none'; dlg.$('[data-close]').textContent = 'Fermer';
      dlg.$('[data-open]').addEventListener('click', () => { dlg.close(); onOpen(r.path); });
      dlg.$('[data-show]').addEventListener('click', () => void rustApi.showItemInFolder(r.path));
    } catch (e: any) {
      job = '';
      if (closed) return;
      result.innerHTML = `<div style="color:#ef4444">${esc(String(e?.message || e))}</div>`;
      dlg.$('[data-opts]').style.display = 'flex';
      go.disabled = false;
    } finally {
      dlg.$('[data-run]').style.display = 'none';
    }
  });
}
