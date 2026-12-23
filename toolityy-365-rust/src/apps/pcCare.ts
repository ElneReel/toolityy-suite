import {
  CareCategory, CareReport, FoundFile, ImagePreflight, ImageResult, InstalledProgram, JobKind, JobStatus,
  RecoverResult, RegistryIssue, ScanResult, StartupItem, rustApi
} from '../api/tauriBridge';

type Toast = (msg: string) => void;

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m] || m));

export function fmtSize(n: number): string {
  const u = ['o', 'Ko', 'Mo', 'Go', 'To'];
  let i = 0, v = Math.max(0, n || 0);
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i ? 1 : 0)} ${u[i]}`;
}

export function selectionTotal(cats: CareCategory[], ids: Set<string>): { bytes: number; files: number } {
  return cats.filter((c) => ids.has(c.id)).reduce((a, c) => ({ bytes: a.bytes + c.bytes, files: a.files + c.files }), { bytes: 0, files: 0 });
}

/** Files that cannot be rebuilt are listed but never preselected. */
export const isRecoverable = (f: FoundFile) => f.condition !== 'lost' && f.condition !== 'unsupported';

export function filterFound(items: FoundFile[], query: string, hideLost: boolean): FoundFile[] {
  const q = query.trim().toLowerCase();
  return items.filter((f) => (!hideLost || isRecoverable(f)) && (!q || `${f.folder}\\${f.name}`.toLowerCase().includes(q)));
}

export const driveOf = (path: string) => (/^([a-z]):/i.exec(path)?.[1] || '').toUpperCase();

const CONDITION: Record<string, [string, string]> = {
  good: ['Bon', '#059669'],
  partial: ['Abîmé', '#d97706'],
  lost: ['Écrasé', '#dc2626'],
  unknown: ['Inconnu', '#64748b'],
  unsupported: ['Non géré', '#64748b']
};

/** Starts an administrator job and follows it until it ends. */
export async function runJob<T>(kind: JobKind, payload: unknown, onStatus: (s: JobStatus) => void, pollMs = 800): Promise<T> {
  const id = await rustApi.jobStart(kind, payload);
  let misses = 0;
  for (;;) {
    await new Promise((r) => setTimeout(r, pollMs));
    let s: JobStatus;
    try {
      s = await rustApi.jobStatus(id);
      misses = 0;
    } catch (e) {
      // The file may be in the middle of being replaced.
      if (++misses > 5) throw e;
      continue;
    }
    onStatus(s);
    if (s.state === 'done') return rustApi.jobResult<T>(id);
    if (s.state !== 'running') throw new Error(s.message);
  }
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function progressCard(host: HTMLElement) {
  let jobId = '';
  let cancelling = false;
  host.innerHTML = `
    <div class="t-card" role="status">
      <div class="t-between" style="gap:10px;"><strong data-m>En attente de l’autorisation Windows…</strong><button type="button" class="t-btn t-btn-sm" data-x disabled>Annuler</button></div>
      <div class="t-bar" style="height:8px;margin-top:10px;"><div data-b style="width:3%;background:var(--t-accent);"></div></div>
    </div>`;
  const msg = host.querySelector('[data-m]') as HTMLElement;
  const bar = host.querySelector('[data-b]') as HTMLElement;
  const stop = host.querySelector('[data-x]') as HTMLButtonElement;
  stop.addEventListener('click', () => {
    cancelling = true;
    stop.disabled = true;
    msg.textContent = 'Annulation…';
    void rustApi.jobCancel(jobId);
  });
  return (s: JobStatus) => {
    jobId = s.id;
    if (cancelling) return;
    stop.disabled = false;
    msg.textContent = s.pct >= 0 ? `${s.message} (${s.pct.toFixed(0)} %)` : s.message;
    bar.style.width = `${s.pct >= 0 ? Math.max(3, s.pct) : 100}%`;
    bar.style.opacity = s.pct >= 0 ? '1' : '0.35';
  };
}

// ---------------------------------------------------------------- cleaner

export function mountCleaner(pane: HTMLElement, showToast: Toast) {
  const VIEWS: [string, string, (b: HTMLElement) => void | Promise<void>][] = [
    ['clean', 'Nettoyage', viewClean],
    ['startup', 'Démarrage', viewStartup],
    ['programs', 'Programmes', viewPrograms],
    ['registry', 'Registre', viewRegistry],
    ['wipe', 'Espace libre', viewWipe]
  ];
  pane.innerHTML = `
    <div class="t-row" role="tablist" style="flex-wrap:wrap;margin-bottom:12px;">
      ${VIEWS.map(([id, label]) => `<button type="button" role="tab" class="t-btn t-btn-sm" data-v="${id}">${label}</button>`).join('')}
    </div>
    ${VIEWS.map(([id]) => `<div data-body="${id}" hidden></div>`).join('')}`;
  const opened = new Set<string>();
  const show = (id: string) => {
    pane.querySelectorAll<HTMLButtonElement>('[data-v]').forEach((b) => {
      b.classList.toggle('t-btn-primary', b.dataset.v === id);
      b.setAttribute('aria-selected', String(b.dataset.v === id));
    });
    pane.querySelectorAll<HTMLElement>('[data-body]').forEach((b) => { b.hidden = b.dataset.body !== id; });
    if (!opened.has(id)) {
      opened.add(id);
      const body = pane.querySelector(`[data-body="${id}"]`) as HTMLElement;
      // A failed reading must never look like an empty list; reopening retries.
      Promise.resolve(VIEWS.find((v) => v[0] === id)![2](body)).catch((e) => {
        opened.delete(id);
        body.innerHTML = `<div class="t-card">Lecture impossible : ${esc(errText(e))}</div>`;
      });
    }
  };
  pane.querySelectorAll<HTMLButtonElement>('[data-v]').forEach((b) => b.addEventListener('click', () => show(b.dataset.v!)));
  show('clean');

  function viewClean(body: HTMLElement) {
    body.innerHTML = `
      <div class="t-card">
        <div class="t-between" style="gap:10px;flex-wrap:wrap;">
          <div><h3 style="margin:0 0 4px;">Nettoyer le PC</h3><p class="t-muted" style="margin:0;">L’analyse ne supprime rien. Vous choisissez ensuite quoi effacer.</p></div>
          <button type="button" class="t-btn t-btn-primary" data-go>Analyser</button>
        </div>
      </div>
      <div data-list style="margin-top:12px;"></div>`;
    const list = body.querySelector('[data-list]') as HTMLElement;
    const go = body.querySelector('[data-go]') as HTMLButtonElement;

    const analyze = async (done?: CareReport) => {
      go.disabled = true;
      list.innerHTML = '<div class="t-card t-muted">Analyse en cours…</div>';
      try {
        render(await rustApi.careAnalyze(), done);
      } catch (e) {
        list.innerHTML = `<div class="t-card">${esc(errText(e))}</div>`;
      }
      go.disabled = false;
    };
    go.addEventListener('click', () => void analyze());

    const render = (cats: CareCategory[], done?: CareReport) => {
      const ids = new Set(cats.filter((c) => c.selected && !c.blockedBy).map((c) => c.id));
      const groups = [...new Set(cats.map((c) => c.group))];
      list.innerHTML = `
        ${done ? `<div class="t-card" style="margin-bottom:12px;"><strong>${fmtSize(done.bytes)} libérés</strong> <span class="t-muted">${done.files.toLocaleString('fr-FR')} fichier(s) supprimé(s)${done.skipped ? `, ${done.skipped.toLocaleString('fr-FR')} en cours d’utilisation laissé(s) en place` : ''}.</span>${done.notes.map((n) => `<div class="t-muted">${esc(n)}</div>`).join('')}</div>` : ''}
        ${!cats.length ? '<div class="t-card">Rien à nettoyer.</div>' : `
          ${groups.map((g) => `
            <div class="t-card" style="margin-bottom:10px;">
              <strong style="display:block;margin-bottom:6px;">${esc(g)}</strong>
              ${cats.filter((c) => c.group === g).map((c) => `
                <label class="t-between" style="gap:10px;padding:6px 0;border-top:1px solid var(--t-border);cursor:pointer;">
                  <span style="display:flex;gap:9px;align-items:flex-start;min-width:0;">
                    <input type="checkbox" data-id="${esc(c.id)}" ${ids.has(c.id) ? 'checked' : ''} ${c.blockedBy ? 'disabled' : ''} style="margin-top:3px;" />
                    <span>${esc(c.label)}<span class="t-muted" style="display:block;font-size:0.78rem;">${c.blockedBy ? `Fermez ${esc(c.blockedBy)} puis relancez l’analyse.` : esc(c.hint)}</span></span>
                  </span>
                  <strong style="white-space:nowrap;">${c.known ? fmtSize(c.bytes) : 'Taille inconnue'}</strong>
                </label>`).join('')}
            </div>`).join('')}
          <div class="t-card t-between" style="gap:10px;flex-wrap:wrap;"><span data-sum></span><button type="button" class="t-btn t-btn-danger" data-clean>Nettoyer la sélection</button></div>`}`;
      const btn = list.querySelector('[data-clean]') as HTMLButtonElement | null;
      if (!btn) return;
      const sum = () => {
        const t = selectionTotal(cats, ids);
        (list.querySelector('[data-sum]') as HTMLElement).textContent = `${fmtSize(t.bytes)} sélectionnés (${t.files.toLocaleString('fr-FR')} fichiers)`;
        btn.disabled = !ids.size;
      };
      sum();
      list.querySelectorAll<HTMLInputElement>('[data-id]').forEach((i) => i.addEventListener('change', () => {
        if (i.checked) ids.add(i.dataset.id!); else ids.delete(i.dataset.id!);
        sum();
      }));
      btn.addEventListener('click', async () => {
        const chosen = cats.filter((c) => ids.has(c.id));
        if (!await confirm(`Supprimer définitivement ?\n\n${chosen.map((c) => `• ${c.label}`).join('\n')}`)) return;
        go.disabled = true;
        const total: CareReport = { bytes: 0, files: 0, skipped: 0, notes: [] };
        const add = (r: CareReport) => {
          total.bytes += r.bytes; total.files += r.files; total.skipped += r.skipped; total.notes.push(...r.notes);
        };
        const user = chosen.filter((c) => !c.admin).map((c) => c.id);
        const admin = chosen.filter((c) => c.admin).map((c) => c.id);
        list.innerHTML = '<div class="t-card t-muted">Nettoyage en cours…</div>';
        try {
          if (user.length) add(await rustApi.careClean(user));
        } catch (e) { total.notes.push(errText(e)); }
        if (admin.length) {
          try { add(await runJob<CareReport>('clean', { ids: admin }, progressCard(list))); }
          catch (e) { total.notes.push(`Partie système : ${errText(e)}`); }
        }
        await analyze(total);
      });
    };
  }

  async function viewStartup(body: HTMLElement) {
    const items: StartupItem[] = await rustApi.careStartupList();
    body.innerHTML = `
      <div class="t-card">
        <h3 style="margin:0 0 4px;">Programmes lancés au démarrage</h3>
        <p class="t-muted" style="margin:0 0 8px;">Désactiver n’enlève rien : le même réglage que dans le Gestionnaire des tâches, réversible ici.</p>
        ${!items.length ? '<p>Aucun programme au démarrage.</p>' : items.map((i, n) => `
          <div class="t-between" style="gap:10px;padding:7px 0;border-top:1px solid var(--t-border);">
            <div style="min-width:0;"><strong>${esc(i.name)}</strong>${i.admin ? ' <span class="t-muted" style="font-size:0.75rem;">(tous les utilisateurs)</span>' : ''}
              <div class="t-muted" style="font-size:0.75rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(i.command)}">${esc(i.command)}</div></div>
            <button type="button" class="t-btn t-btn-sm" data-n="${n}" style="white-space:nowrap;">${i.enabled ? 'Désactiver' : 'Activer'}</button>
          </div>`).join('')}
      </div>`;
    body.querySelectorAll<HTMLButtonElement>('[data-n]').forEach((b) => b.addEventListener('click', async () => {
      const i = items[Number(b.dataset.n)];
      b.disabled = true;
      try {
        const next = { ...i, enabled: !i.enabled };
        if (i.admin) await runJob('startup', next, () => {});
        else await rustApi.careStartupSet(i.source, i.name, next.enabled);
        showToast(`${i.name} : ${next.enabled ? 'activé' : 'désactivé'} au prochain démarrage.`);
      } catch (e) { showToast(errText(e)); }
      await viewStartup(body);
    }));
  }

  async function viewPrograms(body: HTMLElement) {
    body.innerHTML = '<div class="t-card t-muted">Lecture de la liste…</div>';
    const all: InstalledProgram[] = await rustApi.carePrograms();
    body.innerHTML = `
      <div class="t-card">
        <div class="t-between" style="gap:10px;flex-wrap:wrap;margin-bottom:8px;">
          <h3 style="margin:0;">Programmes installés (${all.length})</h3>
          <div class="t-row"><input class="t-input" data-q aria-label="Rechercher un programme" placeholder="Rechercher…" style="max-width:220px;" /><button type="button" class="t-btn t-btn-sm" data-r>Actualiser</button></div>
        </div>
        <div data-l style="max-height:58vh;overflow-y:auto;"></div>
      </div>`;
    const q = body.querySelector('[data-q]') as HTMLInputElement;
    const l = body.querySelector('[data-l]') as HTMLElement;
    const draw = () => {
      const rows = all.filter((p) => `${p.name} ${p.publisher}`.toLowerCase().includes(q.value.trim().toLowerCase()));
      l.innerHTML = rows.map((p) => `
        <div class="t-between" style="gap:10px;padding:7px 0;border-top:1px solid var(--t-border);">
          <div style="min-width:0;"><strong>${esc(p.name)}</strong><div class="t-muted" style="font-size:0.75rem;">${esc([p.publisher, p.version, p.size ? fmtSize(p.size) : ''].filter(Boolean).join(' • '))}</div></div>
          <button type="button" class="t-btn t-btn-sm" data-u="${esc(p.id)}">Désinstaller…</button>
        </div>`).join('') || '<p class="t-muted">Aucun résultat.</p>';
    };
    draw();
    q.addEventListener('input', draw);
    body.querySelector('[data-r]')!.addEventListener('click', () => void viewPrograms(body));
    l.addEventListener('click', async (e) => {
      const id = (e.target as HTMLElement).closest<HTMLElement>('[data-u]')?.dataset.u;
      const p = all.find((x) => x.id === id);
      if (!p || !await confirm(`Lancer la désinstallation de « ${p.name} » ?`)) return;
      try {
        await rustApi.careUninstall(p.id);
        showToast('Le programme de désinstallation est lancé. Actualisez la liste ensuite.');
      } catch (err) { showToast(errText(err)); }
    });
  }

  function viewRegistry(body: HTMLElement) {
    const KIND: Record<string, string> = { run: 'Démarrage', apppath: 'Raccourci d’application', uninstall: 'Programme désinstallé', muicache: 'Nom mémorisé' };
    body.innerHTML = `
      <div class="t-card">
        <div class="t-between" style="gap:10px;flex-wrap:wrap;">
          <div><h3 style="margin:0 0 4px;">Restes dans le registre</h3><p class="t-muted" style="margin:0;">Entrées de votre compte qui pointent vers un programme disparu. Cela range, mais n’accélère pas Windows. Une sauvegarde est faite avant toute suppression.</p></div>
          <button type="button" class="t-btn t-btn-primary" data-go>Rechercher</button>
        </div>
        <div data-l style="margin-top:10px;"></div>
      </div>`;
    const l = body.querySelector('[data-l]') as HTMLElement;
    body.querySelector('[data-go]')!.addEventListener('click', async () => {
      let issues: RegistryIssue[];
      try { issues = await rustApi.careRegistryIssues(); }
      catch (e) { l.textContent = `Lecture impossible : ${errText(e)}`; return; }
      l.innerHTML = !issues.length ? '<p>Aucun reste trouvé.</p>' : `
        <div style="max-height:46vh;overflow-y:auto;">${issues.map((i, n) => `
          <label style="display:flex;gap:9px;padding:6px 0;border-top:1px solid var(--t-border);"><input type="checkbox" data-n="${n}" checked /><span style="min-width:0;word-break:break-all;">${esc(KIND[i.kind] || i.kind)}<span class="t-muted" style="display:block;font-size:0.75rem;">${esc(i.missing)}</span></span></label>`).join('')}</div>
        <button type="button" class="t-btn t-btn-danger" data-fix style="margin-top:10px;">Sauvegarder puis supprimer</button>`;
      l.querySelector('[data-fix]')?.addEventListener('click', async () => {
        const chosen = Array.from(l.querySelectorAll<HTMLInputElement>('[data-n]:checked'), (x) => issues[Number(x.dataset.n)]);
        if (!chosen.length || !await confirm(`Supprimer ${chosen.length} entrée(s) du registre ? Une sauvegarde sera créée.`)) return;
        try {
          const [count, folder] = await rustApi.careRegistryFix(chosen);
          l.innerHTML = `<p>${count} entrée(s) supprimée(s).</p>${folder ? `<p class="t-muted" style="word-break:break-all;">Pour revenir en arrière, double-cliquez sur les fichiers de ${esc(folder)}</p><button type="button" class="t-btn t-btn-sm" data-o>Ouvrir la sauvegarde</button>` : ''}`;
          l.querySelector('[data-o]')?.addEventListener('click', () => void rustApi.photoOpenFolder(folder));
        } catch (e) { showToast(errText(e)); }
      });
    });
  }

  async function viewWipe(body: HTMLElement) {
    const info = await rustApi.imagePreflight();
    const drives = [info.systemDrive, ...info.drives.map((d) => d.letter)];
    body.innerHTML = `
      <div class="t-card">
        <h3 style="margin:0 0 4px;">Effacer l’espace libre</h3>
        <p class="t-muted" style="margin:0 0 10px;">Rend les fichiers déjà supprimés irrécupérables. Vos fichiers actuels ne sont pas touchés. Le disque se remplit temporairement et l’opération peut durer des heures. Peu utile sur un SSD, et cela l’use.</p>
        <div class="t-row"><select class="t-select" data-d aria-label="Disque" style="max-width:120px;">${drives.map((d) => `<option>${esc(d)}</option>`).join('')}</select><button type="button" class="t-btn t-btn-danger" data-go ${drives.length ? '' : 'disabled'}>Effacer l’espace libre</button></div>
        <div data-p style="margin-top:12px;"></div>
      </div>`;
    const go = body.querySelector('[data-go]') as HTMLButtonElement;
    go.addEventListener('click', async () => {
      const volume = (body.querySelector('[data-d]') as HTMLSelectElement).value;
      if (!await confirm(`Effacer l’espace libre de ${volume} ? Les fichiers déjà supprimés de ce disque ne pourront plus être récupérés.`)) return;
      const p = body.querySelector('[data-p]') as HTMLElement;
      go.disabled = true;
      try {
        await runJob('wipe', { volume }, progressCard(p));
        p.textContent = 'Espace libre effacé.';
      } catch (e) { p.textContent = errText(e); }
      go.disabled = false;
    });
  }
}

// --------------------------------------------------------------- recovery

const MAX_ROWS = 400;

export async function mountRecovery(pane: HTMLElement, showToast: Toast) {
  let info: ImagePreflight;
  try { info = await rustApi.imagePreflight(); }
  catch (e) { pane.innerHTML = `<div class="t-card">${esc(errText(e))}</div>`; return; }
  const drives = [{ letter: info.systemDrive, label: 'Windows' }, ...info.drives];
  pane.innerHTML = `
    <div class="t-card">
      <h3 style="margin:0 0 4px;">Récupérer des fichiers supprimés</h3>
      <p class="t-muted" style="margin:0 0 10px;"><strong>Résultat non garanti.</strong> Regardez d’abord dans la Corbeille. N’enregistrez plus rien sur le disque concerné : chaque écriture peut écraser un fichier perdu. Sur un SSD, Windows vide souvent les fichiers supprimés aussitôt. Le disque analysé n’est jamais modifié.</p>
      <div class="t-row" style="flex-wrap:wrap;align-items:flex-end;">
        <label>Disque<select class="t-select" data-d>${drives.map((d) => `<option value="${esc(d.letter)}">${esc(d.letter)} ${esc(d.label)}</option>`).join('')}</select></label>
        <label>Type<select class="t-select" data-f><option value="all">Tous</option><option value="photos">Photos</option><option value="videos">Vidéos</option><option value="audio">Musique</option><option value="docs">Documents</option></select></label>
        <label>Méthode<select class="t-select" data-m><option value="quick">Rapide (garde les noms, NTFS)</option><option value="deep">Approfondie (long, sans les noms)</option></select></label>
        <button type="button" class="t-btn t-btn-primary" data-go ${drives.length ? '' : 'disabled'}>Analyser</button>
      </div>
      <p class="t-muted" style="margin:8px 0 0;font-size:0.78rem;">L’analyse approfondie reconnaît JPG, PNG, PDF, MP4/MOV, HEIC, M4A, ZIP et documents Office, s’ils sont d’un seul tenant sur le disque.</p>
    </div>
    <div data-out style="margin-top:12px;"></div>`;
  const out = pane.querySelector('[data-out]') as HTMLElement;
  const go = pane.querySelector('[data-go]') as HTMLButtonElement;
  const val = (s: string) => (pane.querySelector(s) as HTMLSelectElement).value;

  go.addEventListener('click', async () => {
    go.disabled = true;
    try {
      showResults(await runJob<ScanResult>('scan', { volume: val('[data-d]'), deep: val('[data-m]') === 'deep', filter: val('[data-f]') }, progressCard(out)));
    } catch (e) { out.innerHTML = `<div class="t-card">${esc(errText(e))}</div>`; }
    go.disabled = false;
  });

  function showResults(r: ScanResult) {
    const picked = new Set<FoundFile>();
    let shown: FoundFile[] = [];
    out.innerHTML = `
      <div class="t-card">
        <div class="t-between" style="gap:10px;flex-wrap:wrap;margin-bottom:8px;">
          <strong>${r.total.toLocaleString('fr-FR')} fichier(s) trouvé(s)${r.total > r.items.length ? `, les ${r.items.length.toLocaleString('fr-FR')} plus récents gardés` : ''}</strong>
          <div class="t-row" style="flex-wrap:wrap;"><input class="t-input" data-q aria-label="Filtrer" placeholder="Nom ou dossier…" style="max-width:200px;" /><label style="display:flex;gap:6px;align-items:center;"><input type="checkbox" data-h checked /> Masquer les fichiers perdus</label></div>
        </div>
        ${r.partialTable ? '<p class="t-muted">Le catalogue de ce disque est morcelé : la liste est incomplète. Essayez aussi l’analyse approfondie.</p>' : ''}
        <div data-l style="max-height:48vh;overflow-y:auto;"></div>
        <div class="t-between" style="gap:10px;flex-wrap:wrap;margin-top:10px;"><button type="button" class="t-btn t-btn-sm" data-all>Sélectionner les fichiers affichés</button><div class="t-row"><span data-s></span><button type="button" class="t-btn t-btn-primary" data-r disabled>Récupérer vers…</button></div></div>
      </div>
      <div data-p style="margin-top:12px;"></div>`;
    const el = <T extends HTMLElement>(s: string) => out.querySelector(s) as T;
    const sum = () => {
      el('[data-s]').textContent = picked.size ? `${picked.size} fichier(s), ${fmtSize([...picked].reduce((a, f) => a + f.size, 0))}` : '';
      el<HTMLButtonElement>('[data-r]').disabled = !picked.size;
    };
    const draw = () => {
      const rows = filterFound(r.items, el<HTMLInputElement>('[data-q]').value, el<HTMLInputElement>('[data-h]').checked);
      shown = rows.slice(0, MAX_ROWS);
      el('[data-l]').innerHTML = shown.map((f, n) => {
        const [label, color] = CONDITION[f.condition] || CONDITION.unknown;
        return `<label class="t-between" style="gap:10px;padding:6px 0;border-top:1px solid var(--t-border);">
          <span style="display:flex;gap:9px;min-width:0;"><input type="checkbox" data-n="${n}" ${picked.has(f) ? 'checked' : ''} ${f.condition === 'unsupported' ? 'disabled' : ''} /><span style="min-width:0;">${esc(f.name)}<span class="t-muted" style="display:block;font-size:0.75rem;overflow:hidden;text-overflow:ellipsis;">${esc(f.folder)}${f.changed > 0 ? ` • ${new Date(f.changed * 1000).toLocaleString('fr-FR')}` : ''}</span></span></span>
          <span style="white-space:nowrap;">${fmtSize(f.size)} <strong style="color:${color};">${label}</strong></span></label>`;
      }).join('') + (rows.length > MAX_ROWS ? `<p class="t-muted">${(rows.length - MAX_ROWS).toLocaleString('fr-FR')} autres : précisez la recherche.</p>` : rows.length ? '' : '<p class="t-muted">Aucun fichier.</p>');
    };
    draw();
    el('[data-q]').addEventListener('input', draw);
    el('[data-h]').addEventListener('change', draw);
    el('[data-l]').addEventListener('change', (e) => {
      const t = e.target as HTMLInputElement;
      const f = shown[Number(t.dataset.n)];
      if (t.checked) picked.add(f); else picked.delete(f);
      sum();
    });
    el('[data-all]').addEventListener('click', () => { shown.filter(isRecoverable).forEach((f) => picked.add(f)); draw(); sum(); });
    el('[data-r]').addEventListener('click', async () => {
      const dest = await rustApi.pickFolder();
      if (!dest) return;
      if (driveOf(dest) === driveOf(r.volume)) return showToast('Choisissez un dossier sur un autre disque (clé USB, disque externe).');
      const btn = el<HTMLButtonElement>('[data-r]');
      const p = el('[data-p]');
      btn.disabled = true;
      go.disabled = true;
      try {
        const res = await runJob<RecoverResult>('recover', { volume: r.volume, dest, items: [...picked] }, progressCard(p));
        p.innerHTML = `<div class="t-card"><strong>${res.recovered} fichier(s) copié(s), ${fmtSize(res.bytes)}</strong><p class="t-muted" style="margin:4px 0;">Ouvrez-les pour vérifier : un fichier copié peut quand même être abîmé.</p>${res.failed.slice(0, 20).map((f) => `<div class="t-muted">${esc(f.name)} : ${esc(f.error)}</div>`).join('')}<button type="button" class="t-btn t-btn-sm" data-o style="margin-top:8px;">Ouvrir le dossier</button></div>`;
        p.querySelector('[data-o]')!.addEventListener('click', () => void rustApi.photoOpenFolder(dest));
      } catch (e) { p.innerHTML = `<div class="t-card">${esc(errText(e))}</div>`; }
      go.disabled = false;
      sum();
    });
  }
}

// ----------------------------------------------------------- system image

export async function mountSystemImage(pane: HTMLElement, showToast: Toast) {
  let info: ImagePreflight;
  try { info = await rustApi.imagePreflight(); }
  catch (e) { pane.innerHTML = `<div class="t-card">${esc(errText(e))}</div>`; return; }
  const usable = info.drives.filter((d) => d.usable);
  pane.innerHTML = `
    <div class="t-card">
      <h3 style="margin:0 0 4px;">Copier tout le système</h3>
      <p class="t-muted" style="margin:0 0 12px;">Crée une image de Windows avec vos comptes, vos réglages et ce que vous choisissez ci-dessous, plus un script pour la réinstaller depuis une clé USB d’installation de Windows. ${esc(info.systemDrive)} contient ${fmtSize(info.used)} ; prévoyez au moins la moitié sur l’autre disque.</p>
      <div style="display:flex;flex-direction:column;gap:9px;">
        <label style="display:flex;gap:9px;"><input type="checkbox" checked disabled /><span>Windows, comptes et réglages</span></label>
        <label style="display:flex;gap:9px;"><input type="checkbox" data-files checked /><span>Fichiers personnels<span class="t-muted" style="display:block;font-size:0.78rem;">Bureau, Documents, Téléchargements, Images, Musique, Vidéos.</span></span></label>
        <label style="display:flex;gap:9px;"><input type="checkbox" data-progs checked /><span>Logiciels installés (${info.programFolders.length} dossiers)<span class="t-muted" style="display:block;font-size:0.78rem;">Sans eux, leurs raccourcis et leurs services resteront et afficheront des erreurs : il faudra les réinstaller.</span></span></label>
        ${info.rootFolders.length ? `<details><summary>Autres dossiers de ${esc(info.systemDrive)} (${info.rootFolders.length}, tous gardés)</summary>${info.rootFolders.map((f) => `<label style="display:flex;gap:9px;padding:3px 0;"><input type="checkbox" data-root="${esc(f)}" checked />${esc(f)}</label>`).join('')}</details>` : ''}
        <label style="display:flex;gap:9px;"><input type="checkbox" data-max /><span>Compression maximale (plus petit, nettement plus long)</span></label>
      </div>
      <p style="margin:12px 0;padding:10px 12px;border-radius:9px;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.3);font-size:0.84rem;">L’image n’est pas chiffrée : quiconque a le disque peut lire vos données. Les dossiers OneDrive n’y sont pas. Restaurer efface entièrement le disque choisi. Prévu pour ce PC ; sur un autre, l’activation et les pilotes peuvent poser problème.</p>
      ${usable.length ? `<button type="button" class="t-btn t-btn-primary" data-go>Choisir le dossier et créer l’image…</button>` : '<strong>Branchez un disque externe NTFS ou exFAT, puis actualisez.</strong> <button type="button" class="t-btn t-btn-sm" data-again>Actualiser</button>'}
      <div data-p style="margin-top:12px;"></div>
    </div>`;
  pane.querySelector('[data-again]')?.addEventListener('click', () => void mountSystemImage(pane, showToast));
  const go = pane.querySelector('[data-go]') as HTMLButtonElement | null;
  go?.addEventListener('click', async () => {
    const dest = await rustApi.pickFolder();
    if (!dest) return;
    if (driveOf(dest) === driveOf(info.systemDrive)) return showToast('Choisissez un dossier sur un autre disque que celui de Windows.');
    const on = (s: string) => (pane.querySelector(s) as HTMLInputElement).checked;
    const skipRoot = Array.from(pane.querySelectorAll<HTMLInputElement>('[data-root]:not(:checked)'), (i) => i.dataset.root!);
    const p = pane.querySelector('[data-p]') as HTMLElement;
    go.disabled = true;
    try {
      const r = await runJob<ImageResult>('image', { dest, keepFiles: on('[data-files]'), keepPrograms: on('[data-progs]'), skipRoot, maxCompression: on('[data-max]') }, progressCard(p));
      p.innerHTML = `<strong>Image créée : ${fmtSize(r.size)}</strong><p class="t-muted" style="word-break:break-all;">${esc(r.folder)}<br>Lisez LISEZMOI.txt pour la restauration, et gardez une copie séparée de vos fichiers importants tant que vous n’avez pas testé.</p>${r.unsureExclusions ? '<p>Des dossiers à exclure ont un nom accentué : vérifiez la taille de l’image, ils ont pu être copiés quand même.</p>' : ''}<button type="button" class="t-btn t-btn-sm" data-o>Ouvrir le dossier</button>`;
      p.querySelector('[data-o]')!.addEventListener('click', () => void rustApi.photoOpenFolder(r.folder));
    } catch (e) { p.textContent = errText(e); }
    go.disabled = false;
  });
}
