import { invoke } from '@tauri-apps/api/core';
import { rustApi } from '../api/tauriBridge';
import { wt } from '../wintools/api';

type Freq = 'hourly' | 'daily' | 'weekly' | 'plug';
export interface BackupPlan {
  id: string; name: string; sources: string[]; dest: string; freq: Freq; time: string; weekday: number; keep: number; enabled: boolean;
  folder: string | null;
  last: { run: number; success: number; retryAt: number; message: string; issues: { path: string; error: string }[]; issueCount: number };
  place: 'ready' | 'missing' | 'wrong' | 'unknown';
  waiting: boolean;
}
export interface BackupJob { plan: string; kind: 'backup' | 'restore'; done: number; total: number; bytes: number; totalBytes: number; scanning: boolean; file: string }
interface Entry { name: string; rel: string; dir: boolean; size: number; files: number; modified: number }
interface Restored { conflicts: number; examples: string[]; restored: number; skipped: number; issues: { path: string; error: string }[]; message: string }

export const backupApi = {
  state: () => invoke<{ plans: BackupPlan[]; job: BackupJob | null }>('backup_state'),
  save: (plan: Partial<BackupPlan>) => invoke<string>('backup_save_plan', { plan }),
  remove: (id: string) => invoke<void>('backup_delete_plan', { id }),
  run: (id: string, fresh = false) => invoke<void>('backup_run', { id, fresh }),
  cancel: () => invoke<void>('backup_cancel'),
  points: (from: { id?: string; folder?: string }) => invoke<{ root: string; points: { seq: number; at: number; done: boolean; added: number }[] }>('backup_points', { id: from.id ?? null, folder: from.folder ?? null }),
  browse: (root: string, seq: number, dir: string, query: string) => invoke<{ entries: Entry[]; total: number }>('backup_browse', { root, seq, dir, query }),
  restore: (root: string, seq: number, items: string[], dest: string, mode: 'ask' | 'replace' | 'both' | 'skip') => invoke<Restored>('backup_restore', { root, seq, items, dest, mode })
};

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const DAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
const when = (ms: number) => new Date(ms).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });
function size(n: number): string {
  const u = ['o', 'Ko', 'Mo', 'Go', 'To'];
  let i = 0;
  while (n >= 1024 && i < 4) { n /= 1024; i++; }
  return `${n.toFixed(i ? 1 : 0).replace('.', ',')} ${u[i]}`;
}

export function frequencyText(p: Pick<BackupPlan, 'freq' | 'time' | 'weekday' | 'enabled'>): string {
  if (!p.enabled) return 'Seulement quand vous le demandez';
  if (p.freq === 'hourly') return 'Toutes les heures';
  if (p.freq === 'plug') return 'Quand le disque est branché';
  return p.freq === 'weekly' ? `Chaque ${DAYS[p.weekday]} à ${p.time}` : `Tous les jours à ${p.time}`;
}

const drive = (p: string) => (/^[a-z]:/i.test(p) ? p[0].toUpperCase() : '');
/** A copy on the same disk does not survive the loss of that disk. */
export const sameDisk = (sources: string[], dest: string): boolean => !!drive(dest) && sources.some((s) => drive(s) === drive(dest));

export async function mountFolderBackup(pane: HTMLElement, showToast: (msg: string) => void): Promise<void> {
  let plans: BackupPlan[] = [];
  let job: BackupJob | null = null;
  let editing: Partial<BackupPlan> | null = null;
  let view: { root: string; title: string; seq: number; dir: string; query: string; picked: Set<string>; points: { seq: number; at: number; done: boolean }[] } | null = null;
  let last = '';

  pane.innerHTML = `
    <div class="t-card" style="margin-bottom:14px;">
      <div class="t-between" style="gap:10px;flex-wrap:wrap;">
        <div style="flex:1;min-width:260px;">
          <h3 style="margin:0 0 4px;">🗂️ Sauvegarde automatique de dossiers</h3>
          <p class="t-muted" style="margin:0;">Copie seulement ce qui a changé et garde les anciennes versions, en fichiers normaux lisibles sans Toolityy. Vos dossiers d’origine ne sont jamais modifiés.</p>
        </div>
        <div class="t-row"><button type="button" class="t-btn" data-a="open">♻️ Restaurer depuis un disque</button><button type="button" class="t-btn t-btn-primary" data-a="new">➕ Nouvelle sauvegarde</button></div>
      </div>
      <p style="margin:10px 0 0;font-size:0.82rem;">⏰ Les sauvegardes automatiques ne se font que <strong>quand Toolityy est ouvert</strong>. Un horaire manqué est rattrapé à l’ouverture suivante.</p>
      <div data-bg></div>
    </div>
    <div data-job></div><div data-form></div><div data-list></div><div data-view></div>`;
  const el = <T extends HTMLElement = HTMLElement>(s: string) => pane.querySelector(s) as T;
  const run = async (f: () => Promise<unknown>) => { try { await f(); } catch (e) { showToast(errText(e)); } };

  async function paintBackground() {
    const host = el('[data-bg]');
    try {
      const s = await wt.state();
      if (!s?.available) return;
      host.innerHTML = `<label class="t-row" style="font-size:0.82rem;margin-top:6px;"><input type="checkbox" data-keep ${s.background ? 'checked' : ''} /> Laisser Toolityy dans la zone de notification quand je ferme la fenêtre</label>
        <label class="t-row" style="font-size:0.82rem;margin-top:4px;${s.background ? '' : 'opacity:.55;'}"><input type="checkbox" data-auto ${s.autostart ? 'checked' : ''} ${s.background ? '' : 'disabled'} /> L’ouvrir ainsi avec Windows</label>`;
      host.querySelectorAll('input').forEach((i) => i.addEventListener('change', () => void run(async () => {
        const on = el<HTMLInputElement>('[data-keep]').checked;
        await wt.setGeneral(on, on && el<HTMLInputElement>('[data-auto]').checked);
        await paintBackground();
      })));
    } catch { host.innerHTML = ''; }
  }

  function paintJob() {
    const host = el('[data-job]');
    if (!job) { host.innerHTML = ''; return; }
    const pct = job.totalBytes ? Math.min(100, (job.bytes * 100) / job.totalBytes) : 0;
    host.innerHTML = `<div class="t-card" style="margin-bottom:14px;">
      <div class="t-between"><strong>${job.kind === 'restore' ? 'Restauration' : `Sauvegarde « ${esc(plans.find((p) => p.id === job!.plan)?.name)} »`} en cours</strong><button type="button" class="t-btn t-btn-sm" data-stop>⏹ Annuler</button></div>
      <div class="t-bar" style="margin:8px 0;"><div style="width:${pct}%;"></div></div>
      <div class="t-muted" style="font-size:0.8rem;word-break:break-all;">${job.scanning ? 'Recherche de ce qui a changé…' : `${job.done} fichier(s) sur ${job.total} • ${size(job.bytes)} sur ${size(job.totalBytes)}`}<br>${esc(job.file)}</div></div>`;
    host.querySelector('[data-stop]')!.addEventListener('click', () => void run(() => backupApi.cancel()));
  }

  function status(p: BackupPlan): string {
    if (p.place === 'wrong') return `<div style="color:#d97706;">⚠️ Ce disque n’est pas celui de cette sauvegarde. Rebranchez le bon, ou <button type="button" class="t-btn t-btn-sm" data-fresh="${esc(p.id)}">recommencer à zéro ici</button></div>`;
    if (p.place === 'missing') return `<div style="color:#d97706;">🔌 ${p.waiting ? 'En attente du disque : la copie se fera dès qu’il sera branché.' : 'Disque de sauvegarde non branché.'}</div>`;
    return '';
  }

  function paintList() {
    const host = el('[data-list]');
    host.innerHTML = plans.length ? plans.map((p) => `
      <div class="t-card" style="margin-bottom:12px;">
        <div class="t-between" style="gap:8px;flex-wrap:wrap;">
          <strong>${esc(p.name)}</strong>
          <div class="t-row" style="flex-wrap:wrap;gap:6px;">
            <button type="button" class="t-btn t-btn-sm t-btn-primary" data-run="${esc(p.id)}" ${job ? 'disabled' : ''}>Sauvegarder maintenant</button>
            <button type="button" class="t-btn t-btn-sm" data-restore="${esc(p.id)}">♻️ Restaurer</button>
            <button type="button" class="t-btn t-btn-sm" data-edit="${esc(p.id)}">✏️ Modifier</button>
            <button type="button" class="t-btn t-btn-sm t-btn-danger" data-del="${esc(p.id)}" title="Retirer de cette liste">🗑</button>
          </div>
        </div>
        <div class="t-muted" style="font-size:0.8rem;margin:6px 0;word-break:break-all;">${p.sources.map(esc).join(' • ')}<br>→ ${esc(p.dest)}${p.folder ? `\\${esc(p.folder)}` : ''}<br>${esc(frequencyText(p))} • ${p.keep} dates gardées</div>
        <div style="font-size:0.84rem;">${status(p)}
          <div>${p.last.success ? `✅ Dernière sauvegarde complète : ${when(p.last.success)}` : 'Aucune sauvegarde complète pour l’instant.'}</div>
          ${p.last.message ? `<div class="t-muted">${esc(p.last.message)}</div>` : ''}
          ${p.last.issues.length ? `<details><summary style="color:#d97706;">⚠️ ${p.last.issueCount} élément(s) non copié(s)</summary><div style="max-height:180px;overflow:auto;font-size:0.78rem;word-break:break-all;">${p.last.issues.map((i) => `<div>${esc(i.path)} : ${esc(i.error)}</div>`).join('')}</div></details>` : ''}
        </div>
      </div>`).join('') : editing ? '' : '<div class="t-card t-muted" style="text-align:center;padding:24px;">Aucune sauvegarde pour l’instant.</div>';
    const on = (name: string, f: (p: BackupPlan) => Promise<unknown>) => host.querySelectorAll<HTMLButtonElement>(`[data-${name}]`).forEach((b) =>
      b.addEventListener('click', () => void run(async () => { const p = plans.find((x) => x.id === b.dataset[name]); if (p) await f(p); })));
    on('run', async (p) => { await backupApi.run(p.id); await refresh(); });
    on('fresh', async (p) => {
      if (!await confirm('Recommencer une sauvegarde complète sur le disque branché en ce moment ?\n\nL’ancienne sauvegarde reste intacte sur l’autre disque, mais ne sera plus mise à jour.')) return;
      await backupApi.run(p.id, true);
      await refresh();
    });
    on('edit', async (p) => { editing = { ...p, sources: [...p.sources] }; paintForm(); });
    on('del', async (p) => {
      if (!await confirm(`Retirer « ${p.name} » de cette liste ?\n\nElle ne se fera plus. Les fichiers déjà sauvegardés restent sur le disque.`)) return;
      await backupApi.remove(p.id);
      await refresh();
    });
    on('restore', (p) => openView({ id: p.id }, p.name));
  }

  function readForm() {
    if (!editing) return;
    const v = (s: string) => el<HTMLInputElement>(s).value;
    Object.assign(editing, { name: v('[data-f=name]').trim(), freq: v('[data-f=freq]') as Freq, time: v('[data-f=time]') || '12:00', weekday: Number(v('[data-f=weekday]')), keep: Number(v('[data-f=keep]')) || 30, enabled: el<HTMLInputElement>('[data-f=enabled]').checked });
  }

  function paintForm() {
    const host = el('[data-form]');
    const p = editing;
    if (!p) { host.innerHTML = ''; return; }
    const opt = (v: string | number, t: string, now: unknown) => `<option value="${v}" ${v === now ? 'selected' : ''}>${t}</option>`;
    host.innerHTML = `<div class="t-card" style="margin-bottom:14px;"><h3 style="margin:0 0 10px;">${p.id ? 'Modifier la sauvegarde' : 'Nouvelle sauvegarde'}</h3>
      <div style="display:flex;flex-direction:column;gap:10px;">
        <label class="t-label">Nom<input class="t-input" data-f="name" value="${esc(p.name)}" placeholder="Ex : Mes documents" /></label>
        <div><span class="t-label">Dossiers à sauvegarder</span>${p.sources!.map((s, i) => `<div class="t-between" style="font-size:0.84rem;padding:3px 0;"><span style="word-break:break-all;">📁 ${esc(s)}</span><button type="button" class="t-btn t-btn-sm" data-rm="${i}" aria-label="Retirer">✕</button></div>`).join('')}<button type="button" class="t-btn t-btn-sm" data-add>➕ Ajouter un dossier</button></div>
        <div><span class="t-label">Où les copier (disque externe, autre dossier, réseau)</span><div class="t-row"><span style="flex:1;font-size:0.84rem;word-break:break-all;">${p.dest ? `💽 ${esc(p.dest)}` : '<span class="t-muted">Aucun choix</span>'}</span><button type="button" class="t-btn t-btn-sm" data-dest>Choisir…</button></div>
          ${p.dest && sameDisk(p.sources!, p.dest) ? '<p style="margin:5px 0 0;font-size:0.8rem;color:#d97706;">⚠️ C’est le même disque : si ce disque tombe en panne, la sauvegarde sera perdue aussi.</p>' : ''}</div>
        <div class="t-row" style="flex-wrap:wrap;gap:10px;align-items:flex-end;">
          <label class="t-label">Fréquence<select class="t-select" data-f="freq">${opt('daily', 'Tous les jours', p.freq)}${opt('hourly', 'Toutes les heures', p.freq)}${opt('weekly', 'Toutes les semaines', p.freq)}${opt('plug', 'Quand le disque est branché', p.freq)}</select></label>
          <label class="t-label" data-day>Jour<select class="t-select" data-f="weekday">${DAYS.map((d, i) => opt(i, d, p.weekday)).join('')}</select></label>
          <label class="t-label" data-hour>Heure<input class="t-input" type="time" data-f="time" value="${esc(p.time)}" /></label>
          <label class="t-label" title="Une date est ajoutée seulement quand quelque chose a changé">Dates gardées<input class="t-input" type="number" min="2" max="365" data-f="keep" value="${p.keep}" style="width:90px;" /></label>
        </div>
        <label class="t-row" style="font-size:0.84rem;"><input type="checkbox" data-f="enabled" ${p.enabled ? 'checked' : ''} /> Faire cette sauvegarde automatiquement</label>
        <p class="t-muted" style="margin:0;font-size:0.78rem;">Les copies ne sont pas chiffrées : quiconque a le disque peut les lire. Les fichiers présents seulement en ligne (OneDrive…) et les raccourcis de dossiers ne sont pas copiés.</p>
        <div class="t-row"><button type="button" class="t-btn t-btn-primary" data-save>Enregistrer</button><button type="button" class="t-btn" data-no>Annuler</button></div>
      </div></div>`;
    const sync = () => {
      const f = el<HTMLSelectElement>('[data-f=freq]').value;
      el('[data-day]').style.display = f === 'weekly' ? '' : 'none';
      el('[data-hour]').style.display = f === 'weekly' || f === 'daily' ? '' : 'none';
    };
    sync();
    el('[data-f=freq]').addEventListener('change', sync);
    const pick = async (then: (d: string) => void) => { const d = await rustApi.pickFolder(); if (d) { readForm(); then(d); paintForm(); } };
    el('[data-add]').addEventListener('click', () => void pick((d) => { if (!p.sources!.includes(d)) p.sources!.push(d); if (!p.name) p.name = d.split(/[\\/]/).filter(Boolean).pop() || d; }));
    el('[data-dest]').addEventListener('click', () => void pick((d) => { p.dest = d; }));
    host.querySelectorAll<HTMLButtonElement>('[data-rm]').forEach((b) => b.addEventListener('click', () => { readForm(); p.sources!.splice(Number(b.dataset.rm), 1); paintForm(); }));
    el('[data-no]').addEventListener('click', () => { editing = null; paintForm(); paintList(); });
    el('[data-save]').addEventListener('click', () => void run(async () => {
      readForm();
      const before = plans.find((x) => x.id === p.id);
      if (before?.folder && before.dest !== p.dest && !await confirm('Changer de destination recommence une sauvegarde complète au nouvel endroit. L’ancienne reste où elle est. Continuer ?')) return;
      const { id, name, sources, dest, freq, time, weekday, keep, enabled } = p;
      await backupApi.save({ id: id || '', name, sources, dest, freq, time, weekday, keep, enabled });
      editing = null;
      paintForm();
      await refresh();
      showToast(enabled ? 'Sauvegarde enregistrée. La première copie démarre dès que c’est possible.' : 'Sauvegarde enregistrée.');
    }));
  }

  async function openView(from: { id?: string; folder?: string }, title: string) {
    const { root, points } = await backupApi.points(from);
    if (!points.length) return showToast('Aucune sauvegarde à restaurer pour l’instant.');
    view = { root, title, seq: points[0].seq, dir: '', query: '', picked: new Set(), points };
    await paintView();
    el('[data-view]').scrollIntoView?.({ behavior: 'smooth' });
  }

  async function paintView() {
    const host = el('[data-view]');
    const v = view;
    if (!v) { host.innerHTML = ''; return; }
    const up = v.dir.split('/').slice(0, -1).join('/');
    host.innerHTML = `<div class="t-card"><div class="t-between" style="gap:8px;flex-wrap:wrap;"><h3 style="margin:0;">♻️ Restaurer « ${esc(v.title)} »</h3><button type="button" class="t-btn t-btn-sm" data-close>Fermer</button></div>
      <div class="t-row" style="margin:10px 0;flex-wrap:wrap;"><select class="t-select" data-date aria-label="Date">${v.points.map((x, i) => `<option value="${x.seq}" ${x.seq === v.seq ? 'selected' : ''}>${when(x.at)}${i ? '' : ' (la plus récente)'}${x.done ? '' : ' (interrompue)'}</option>`).join('')}</select>
        <input class="t-input" type="search" data-q value="${esc(v.query)}" placeholder="Chercher un fichier…" style="flex:1;min-width:160px;" /></div>
      <div class="t-row" style="margin-bottom:6px;font-size:0.84rem;">${v.dir && !v.query ? '<button type="button" class="t-btn t-btn-sm" data-up>⬆ Dossier parent</button>' : ''}<strong style="word-break:break-all;">${esc(v.query ? 'Résultats' : v.dir || 'Tous les dossiers')}</strong></div>
      <div data-files style="max-height:340px;overflow:auto;border:1px solid var(--t-border);border-radius:9px;"><div class="t-muted" style="padding:10px;">Lecture…</div></div>
      <div class="t-row" style="margin-top:10px;"><button type="button" class="t-btn t-btn-primary" data-go disabled></button></div><div data-out style="margin-top:8px;font-size:0.84rem;"></div></div>`;
    const sum = () => { const b = el<HTMLButtonElement>('[data-go]'); b.disabled = !v.picked.size; b.textContent = v.picked.size ? `Restaurer ${v.picked.size} élément(s) dans…` : 'Cochez ce qu’il faut restaurer'; };
    sum();
    el('[data-close]').addEventListener('click', () => { view = null; void paintView(); });
    host.querySelector('[data-up]')?.addEventListener('click', () => { v.dir = up; void paintView(); });
    el('[data-date]').addEventListener('change', (e) => { v.seq = Number((e.target as HTMLSelectElement).value); v.dir = ''; v.picked.clear(); void paintView(); });
    el('[data-q]').addEventListener('change', (e) => { v.query = (e.target as HTMLInputElement).value.trim(); void paintView(); });
    el('[data-go]').addEventListener('click', () => void run(() => restore(v)));
    try {
      const l = await backupApi.browse(v.root, v.seq, v.dir, v.query);
      const files = host.querySelector<HTMLElement>('[data-files]');
      if (view !== v || !files) return;
      files.innerHTML = (l.entries.map((e, i) => `<div class="t-row" style="padding:5px 10px;border-bottom:1px solid var(--t-border);font-size:0.83rem;">
        <input type="checkbox" data-n="${i}" aria-label="Choisir ${esc(e.name)}" ${v.picked.has(e.rel) ? 'checked' : ''} />
        ${e.dir ? `<button type="button" data-in="${i}" style="flex:1;text-align:left;border:0;background:none;color:inherit;cursor:pointer;font:inherit;">📁 ${esc(e.name)} <span class="t-muted">(${e.files} fichier(s))</span></button>` : `<span style="flex:1;word-break:break-all;">${esc(e.name)} <span class="t-muted">${when(e.modified)}</span></span>`}
        <span class="t-muted">${size(e.size)}</span></div>`).join('') || '<div class="t-muted" style="padding:10px;">Rien ici.</div>') + (l.total > l.entries.length ? `<div class="t-muted" style="padding:8px 10px;">${l.total - l.entries.length} autres non affichés : utilisez la recherche.</div>` : '');
      files.querySelectorAll<HTMLInputElement>('[data-n]').forEach((c) => c.addEventListener('change', () => { const rel = l.entries[Number(c.dataset.n)].rel; if (c.checked) v.picked.add(rel); else v.picked.delete(rel); sum(); }));
      files.querySelectorAll<HTMLButtonElement>('[data-in]').forEach((b) => b.addEventListener('click', () => { v.dir = l.entries[Number(b.dataset.in)].rel; void paintView(); }));
    } catch (e) {
      const files = host.querySelector('[data-files]');
      if (view === v && files) files.textContent = errText(e);
    }
  }

  async function restore(v: NonNullable<typeof view>) {
    const dest = await rustApi.pickFolder();
    if (!dest) return;
    const out = el('[data-out]');
    out.textContent = 'Restauration en cours…';
    const items = [...v.picked];
    try {
      let r = await backupApi.restore(v.root, v.seq, items, dest, 'ask');
      if (r.conflicts) {
        const mode = await new Promise<'replace' | 'both' | 'skip' | null>((done) => {
          out.innerHTML = `<div style="padding:10px 12px;border:1px solid rgba(245,158,11,0.4);border-radius:9px;"><strong>${r.conflicts} fichier(s) existent déjà dans ce dossier.</strong><div class="t-muted" style="word-break:break-all;">${r.examples.map(esc).join('<br>')}</div>
            <div class="t-row" style="flex-wrap:wrap;margin-top:8px;"><button type="button" class="t-btn t-btn-sm t-btn-primary" data-m="both">Garder les deux</button><button type="button" class="t-btn t-btn-sm" data-m="skip">Ne pas y toucher</button><button type="button" class="t-btn t-btn-sm t-btn-danger" data-m="replace">Les remplacer</button><button type="button" class="t-btn t-btn-sm" data-m="">Annuler</button></div></div>`;
          out.querySelectorAll<HTMLButtonElement>('[data-m]').forEach((b) => b.addEventListener('click', () => done((b.dataset.m || null) as 'both' | null)));
        });
        if (!mode) { out.textContent = 'Rien n’a été restauré.'; return; }
        out.textContent = 'Restauration en cours…';
        r = await backupApi.restore(v.root, v.seq, items, dest, mode);
      }
      out.innerHTML = `<strong>${r.restored} fichier(s) restauré(s)${r.skipped ? `, ${r.skipped} laissé(s) tel(s) quel(s)` : ''}.</strong> ${esc(r.message)}${r.issues.slice(0, 50).map((i) => `<div style="word-break:break-all;">⚠️ ${esc(i.path)} : ${esc(i.error)}</div>`).join('')} <button type="button" class="t-btn t-btn-sm" data-o>Ouvrir le dossier</button>`;
      out.querySelector('[data-o]')!.addEventListener('click', () => void rustApi.photoOpenFolder(dest));
    } catch (e) { out.textContent = errText(e); }
  }

  async function refresh() {
    const s = await backupApi.state();
    if (!s) return;
    const now = JSON.stringify(s.plans) + !!s.job;
    ({ plans, job } = s);
    paintJob();
    // Redrawing would close the details the user is reading.
    if (now !== last) { last = now; paintList(); }
  }

  el('[data-a=new]').addEventListener('click', () => {
    editing = { name: '', sources: [], dest: '', freq: 'daily', time: '12:00', weekday: 0, keep: 30, enabled: true };
    paintForm();
    paintList();
  });
  el('[data-a=open]').addEventListener('click', () => void run(async () => {
    const folder = await rustApi.pickFolder();
    if (folder) await openView({ folder }, folder.split(/[\\/]/).filter(Boolean).pop() || folder);
  }));
  window.setInterval(() => { if (pane.offsetParent !== null) refresh().catch(() => {}); }, 1000);
  void paintBackground();
  await run(refresh);
}
