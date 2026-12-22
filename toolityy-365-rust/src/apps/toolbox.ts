import { DiskSpaceReport, DupScanResult, FolderFileEntry, rustApi } from '../api/tauriBridge';
import { auditVaultPasswords } from '../utils/securityAudit';

export interface ToolboxController {
  openTab: (tab: string, filePath?: string) => void;
}

/**
 * Returns every duplicate file path across all groups while strictly preserving
 * index 0 (`[Original]`) of each group.
 */
export function collectDuplicatesKeepingOriginal(r: DupScanResult | null | undefined, groupIndex?: number): string[] {
  if (!r || !Array.isArray(r.groups)) return [];
  const targetGroups = typeof groupIndex === 'number' ? (r.groups[groupIndex] ? [r.groups[groupIndex]] : []) : r.groups;
  const out: string[] = [];
  for (const g of targetGroups) {
    if (!g || !Array.isArray(g.files) || g.files.length < 2) continue;
    for (let i = 1; i < g.files.length; i++) {
      if (g.files[i]?.path) out.push(g.files[i].path);
    }
  }
  return out;
}

/**
 * Moves the chosen file inside a group to index 0 so it becomes the `[Original]`
 * preserved during bulk duplicate cleanup.
 */
export function promoteDupOriginal(r: DupScanResult, groupIndex: number, fileIndex: number): void {
  const g = r.groups[groupIndex];
  if (!g || fileIndex <= 0 || fileIndex >= g.files.length) return;
  const [picked] = g.files.splice(fileIndex, 1);
  g.files.unshift(picked);
}

/**
 * Removes trashed file paths from `DupScanResult`, drops groups reduced below 2 files,
 * and recalculates `reclaimableBytes`.
 */
export function removeTrashedFromDupResult(r: DupScanResult, trashedPaths: Set<string>): void {
  let reclaimable = 0;
  r.groups = r.groups.filter((g) => {
    g.files = g.files.filter((f) => !trashedPaths.has(f.path));
    if (g.files.length < 2) return false;
    const unitSize = g.files[0]?.size ?? g.size ?? 0;
    g.size = unitSize;
    reclaimable += unitSize * (g.files.length - 1);
    return true;
  });
  r.reclaimableBytes = reclaimable;
}

const esc = (s: string) =>
  String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m] || m));

function fmtBytes(n: number): string {
  if (!n) return '0 o';
  const u = ['o', 'Ko', 'Mo', 'Go', 'To'];
  let i = 0, v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i ? 1 : 0)} ${u[i]}`;
}

function genPassword(len = 16): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%&*-_';
  const arr = new Uint32Array(len);
  crypto.getRandomValues(arr);
  return Array.from(arr, (n) => chars[n % chars.length]).join('');
}

export function mountRustToolbox(root: HTMLElement, studioHelpers: any): ToolboxController {
  const { showToast } = studioHelpers;
  let activeTab = 'vault';
  let cryptoFile = '';
  let dupResult: DupScanResult | null = null;
  let renameFolder = '';
  let renameFiles: FolderFileEntry[] = [];
  let clipHistory: { id: string; text: string; pinned: boolean; at: string }[] = [];
  let lastClipSeen = '';
  let diskReport: DiskSpaceReport | null = null;
  let diskScanning = false;
  let shredFile = '';
  let exifMounted = false;
  let idPhotoMounted = false;
  let tmTimer: number | null = null;
  let tmPaused = false;
  let tmSort: 'mem' | 'cpu' | 'name' = 'mem';
  let tmQuery = '';
  let tmCpuHist: number[] = [];
  let tmRamHist: number[] = [];
  let tmCachedGpus: { name: string; usagePct?: number | null; vramUsedMb?: number | null; vramTotalMb?: number | null; tempC?: number | null }[] = [];

  root.innerHTML = `
    <div class="tb-tabs">
      <button type="button" class="tb-tab active" data-tb="sysmon">📊 Moniteur PC</button>
      <button type="button" class="tb-tab" data-tb="vault">🔐 Mots de passe</button>
      <button type="button" class="tb-tab" data-tb="crypto">🛡️ Protéger un fichier</button>
      <button type="button" class="tb-tab" data-tb="dups">👯 Doublons</button>
      <button type="button" class="tb-tab" data-tb="disk">💾 Radar Disque</button>
      <button type="button" class="tb-tab" data-tb="shred">🔥 Broyeur Secret</button>
      <button type="button" class="tb-tab" data-tb="rename">🏷️ Renommer</button>
      <button type="button" class="tb-tab" data-tb="hash">🔎 Vérifier un fichier</button>
      <button type="button" class="tb-tab" data-tb="clip">📋 Copier-coller</button>
      <button type="button" class="tb-tab" data-tb="qrcode">📱 QR Code Libre</button>
      <button type="button" class="tb-tab" data-tb="exif">🧹 Infos photo / vidéo</button>
      <button type="button" class="tb-tab" data-tb="idphoto">🪪 Photo d’identité</button>
    </div>
    <div id="tbPane-sysmon" class="tb-pane"></div>
    <div id="tbPane-vault" class="tb-pane" style="display:none;"></div>
    <div id="tbPane-crypto" class="tb-pane" style="display:none;"></div>
    <div id="tbPane-dups" class="tb-pane" style="display:none;"></div>
    <div id="tbPane-disk" class="tb-pane" style="display:none;"></div>
    <div id="tbPane-shred" class="tb-pane" style="display:none;"></div>
    <div id="tbPane-rename" class="tb-pane" style="display:none;"></div>
    <div id="tbPane-hash" class="tb-pane" style="display:none;"></div>
    <div id="tbPane-clip" class="tb-pane" style="display:none;"></div>
    <div id="tbPane-qrcode" class="tb-pane" style="display:none;"></div>
    <div id="tbPane-exif" class="tb-pane" style="display:none;"></div>
    <div id="tbPane-idphoto" class="tb-pane" style="display:none;"></div>
  `;

  const $ = <T extends HTMLElement>(s: string) => root.querySelector(s) as T;

  rustApi.storeGet<typeof clipHistory>('clipboard', []).then((list) => {
    clipHistory = Array.isArray(list) ? list : [];
  });
  setInterval(async () => {
    // Views stay mounted for the whole session: skip the Rust clipboard poll
    // entirely while the toolbox is not on screen (same convention as QuickDrop).
    if (!root.classList.contains('active')) return;
    try {
      const txt = await rustApi.readClipboard();
      if (!txt || txt === lastClipSeen || !txt.trim()) return;
      lastClipSeen = txt;
      const idx = clipHistory.findIndex((x) => x.text === txt);
      let pinned = false;
      if (idx >= 0) { pinned = clipHistory[idx].pinned; clipHistory.splice(idx, 1); }
      clipHistory.unshift({ id: 'c_' + Date.now(), text: txt.slice(0, 12000), pinned, at: new Date().toISOString() });
      const pins = clipHistory.filter((x) => x.pinned);
      const rest = clipHistory.filter((x) => !x.pinned).slice(0, 50);
      clipHistory = [...pins, ...rest];
      await rustApi.storeSet('clipboard', clipHistory);
      if (activeTab === 'clip') renderClip();
    } catch {}
  }, 2000);

  function switchTab(tab: string) {
    activeTab = tab;
    root.querySelectorAll<HTMLButtonElement>('.tb-tab').forEach((b) => b.classList.toggle('active', b.dataset.tb === tab));
    root.querySelectorAll<HTMLElement>('.tb-pane').forEach((p) => { p.style.display = p.id === `tbPane-${tab}` ? 'block' : 'none'; });
    if (tab === 'vault') renderVault();
    if (tab === 'crypto') renderCrypto();
    if (tab === 'dups') renderDups();
    if (tab === 'disk') renderDiskRadar();
    if (tab === 'shred') renderShredder();
    if (tab === 'rename') renderRename();
    if (tab === 'hash') renderHash();
    if (tab === 'clip') renderClip();
    if (tab === 'qrcode') renderQrStudio();
    if (tab === 'sysmon') renderSysMon();
    if (tab === 'exif' && !exifMounted) {
      exifMounted = true;
      const p = $('#tbPane-exif');
      if ((window as any).renderExifStudio) (window as any).renderExifStudio(p, studioHelpers);
    }
    if (tab === 'idphoto' && !idPhotoMounted) {
      idPhotoMounted = true;
      const p = $('#tbPane-idphoto');
      if ((window as any).renderIdPhotoStudio) (window as any).renderIdPhotoStudio(p, studioHelpers);
    }
  }

  root.querySelectorAll<HTMLButtonElement>('.tb-tab').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tb || 'vault')));

  let vaultUnlocked = false;
  let vaultLockTimer: number | undefined;
  let revealedId = '';
  let revealTimer: number | undefined;

  function touchVaultActivity() {
    window.clearTimeout(vaultLockTimer);
    if (!vaultUnlocked) return;
    vaultLockTimer = window.setTimeout(() => {
      vaultUnlocked = false;
      revealedId = '';
      if (activeTab === 'vault') renderVault('');
      showToast('🔒 Coffre de mots de passe verrouillé automatiquement (inactivité).');
    }, 3 * 60 * 1000);
  }

  async function renderVault(q = '') {
    const pane = $('#tbPane-vault');
    if (!vaultUnlocked) {
      const hasPin = await rustApi.vaultHasPin().catch(() => false);
      pane.innerHTML = `
        <div class="t-card" style="max-width:520px;margin:28px auto;text-align:center;padding:30px 26px;">
          <div style="width:58px;height:58px;margin:0 auto 14px;border-radius:16px;background:linear-gradient(135deg,#2563eb,#4f46e5);color:#fff;display:flex;align-items:center;justify-content:center;box-shadow:0 10px 24px rgba(37,99,235,0.28);">
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/><circle cx="12" cy="16" r="1.5"/></svg>
          </div>
          <h2 style="margin:0 0 8px;">Coffre de mots de passe verrouillé</h2>
          <p class="t-muted" style="font-size:0.86rem;line-height:1.5;margin:0 0 20px;">
            Pour protéger vos accès, l’affichage et la copie des mots de passe demandent votre authentification <strong>Windows Hello</strong> (Empreinte, Visage, Code PIN ou Mot de passe Windows) ou votre code PIN maître.
          </p>
          <button type="button" class="t-btn t-btn-primary" id="vUnlockHello" style="width:100%;padding:11px;font-size:0.9rem;margin-bottom:14px;">
            🔐 Déverrouiller avec Windows Hello (PIN / Empreinte / Visage)
          </button>
          <div style="border-top:1px solid var(--t-border);padding-top:14px;margin-top:4px;">
            <div class="t-muted" style="font-size:0.78rem;margin-bottom:8px;">
              ${hasPin ? 'Ou entrez votre code PIN maître Toolityy :' : 'Pas de Windows Hello ? Définissez un code PIN maître (4+ caractères) :'}
            </div>
            <div class="t-row" style="gap:8px;">
              <input type="password" class="t-input" id="vPinInput" placeholder="${hasPin ? 'Code PIN maître…' : 'Choisir un nouveau code PIN…'}" style="flex:1;" />
              <button type="button" class="t-btn" id="vPinBtn">${hasPin ? 'Déverrouiller' : 'Créer PIN & Ouvrir'}</button>
            </div>
          </div>
        </div>
      `;
      pane.querySelector('#vUnlockHello')?.addEventListener('click', async () => {
        try {
          const ok = await rustApi.vaultAuthenticate('Déverrouiller votre coffre de mots de passe Toolityy Suite');
          if (ok) {
            vaultUnlocked = true;
            touchVaultActivity();
            showToast('🔓 Coffre déverrouillé !');
            renderVault('');
          } else {
            showToast('Authentification annulée ou refusée.');
          }
        } catch (err) {
          if (String(err).includes('HELLO_NOT_CONFIGURED')) {
            showToast('Windows Hello n’est pas configuré sur cet ordinateur : utilisez le code PIN maître ci-dessous.');
            (pane.querySelector('#vPinInput') as HTMLInputElement)?.focus();
          } else {
            showToast('Impossible de vérifier Windows Hello : ' + String(err));
          }
        }
      });
      const submitPin = async () => {
        const pin = (pane.querySelector('#vPinInput') as HTMLInputElement).value.trim();
        if (pin.length < 4) return showToast('Entrez au moins 4 caractères.');
        try {
          if (hasPin) {
            const ok = await rustApi.vaultVerifyPin(pin);
            if (!ok) return showToast('❌ Code PIN incorrect.');
          } else {
            await rustApi.vaultSetPin(pin);
            showToast('🔐 Code PIN maître enregistré !');
          }
          vaultUnlocked = true;
          touchVaultActivity();
          renderVault('');
        } catch (e) {
          showToast(String(e));
        }
      };
      pane.querySelector('#vPinBtn')?.addEventListener('click', submitPin);
      pane.querySelector('#vPinInput')?.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter') submitPin(); });
      return;
    }

    touchVaultActivity();
    const items = await rustApi.vaultList();
    const health = auditVaultPasswords(items);
    const filtered = q ? items.filter((x) => `${x.title} ${x.username} ${x.category}`.toLowerCase().includes(q.toLowerCase())) : items;
    const scoreColor = health.score >= 80 ? '#059669' : health.score >= 55 ? '#d97706' : '#dc2626';
    pane.innerHTML = `
      <div class="t-between" style="margin-bottom:12px;padding:8px 14px;border-radius:10px;background:rgba(16,185,129,0.1);border:1px solid rgba(16,185,129,0.25);gap:8px;flex-wrap:wrap;">
        <span style="font-size:0.8rem;font-weight:600;color:#059669;">🔓 Coffre déverrouillé • Verrouillage automatique après 3 min d’inactivité</span>
        <div class="t-row" style="gap:8px;">
          ${items.length ? `
            <span style="font-size:0.77rem;font-weight:700;padding:3px 9px;border-radius:99px;background:var(--t-surface);border:1px solid var(--t-border);color:${scoreColor};">
              🛡️ Santé : ${health.score} % • ${health.strongCount}/${health.total} forts${health.reusedIds.length ? ` • ⚠️ ${health.reusedIds.length} réutilisé(s)` : ''}
            </span>
          ` : ''}
          <button type="button" class="t-btn t-btn-sm" id="vLockNowBtn">🔒 Verrouiller maintenant</button>
        </div>
      </div>
      <div class="t-grid-2">
        <div class="t-card">
          <h3 style="margin:0 0 6px;">🔐 Carnet de mots de passe sécurisé</h3>
          <p class="t-muted" style="margin:0 0 12px;">Gardez vos codes et accès en lieu sûr, chiffrés localement via Windows DPAPI.</p>
          <div style="display:flex;flex-direction:column;gap:9px;">
            <div><label class="t-label">Nom du site ou service</label><input class="t-input" id="vTitle" placeholder="Ex : Impôts, Banque, Wi-Fi de la maison…" /></div>
            <div class="t-row">
              <div style="flex:1;"><label class="t-label">Catégorie</label><select class="t-select" id="vCat"><option>Site Web</option><option>Messagerie</option><option>Banque</option><option>Administration</option><option>Wi-Fi</option><option>Autre</option></select></div>
              <div style="flex:1;"><label class="t-label">Identifiant ou e-mail</label><input class="t-input" id="vUser" /></div>
            </div>
            <div><label class="t-label">Mot de passe</label><div class="t-row"><input class="t-input" id="vPass" type="password" style="flex:1;" /><button type="button" class="t-btn t-btn-sm" id="vGenBtn">🎲 Générer</button></div></div>
            <div><label class="t-label">Adresse du site (facultatif)</label><input class="t-input" id="vUrl" placeholder="https://…" /></div>
            <div><label class="t-label">Notes personnelles</label><textarea class="t-textarea" id="vNotes" rows="2" placeholder="Numéro client, question secrète…"></textarea></div>
            <button type="button" class="t-btn t-btn-primary" id="vSaveBtn">🔒 Enregistrer dans mon carnet</button>
          </div>
        </div>
        <div class="t-card">
          <div class="t-between" style="margin-bottom:10px;">
            <h3 style="margin:0;">Mes codes enregistrés (${items.length})</h3>
            <input class="t-input" id="vSearch" value="${esc(q)}" placeholder="Rechercher…" style="max-width:180px;padding:5px 9px;" />
          </div>
          <div style="display:flex;flex-direction:column;gap:8px;max-height:460px;overflow-y:auto;">
            ${!filtered.length ? '<p class="t-muted">Aucun mot de passe enregistré pour l’instant.</p>' : filtered.map((e) => {
              const eid = e.id || '';
              const isRev = revealedId === eid;
              const isWeak = health.weakIds.includes(eid);
              const isReused = health.reusedIds.includes(eid);
              return `
                <div style="border:1px solid var(--t-border);border-radius:10px;padding:10px 12px;background:var(--t-surface-2);">
                  <div class="t-between" style="gap:6px;flex-wrap:wrap;">
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                      <strong>${esc(e.title)}</strong>
                      ${isWeak ? '<span style="font-size:0.68rem;padding:1px 6px;border-radius:99px;background:rgba(217,119,6,0.16);color:#d97706;font-weight:700;">Faible</span>' : ''}
                      ${isReused ? '<span style="font-size:0.68rem;padding:1px 6px;border-radius:99px;background:rgba(220,38,38,0.15);color:#dc2626;font-weight:700;">Réutilisé</span>' : ''}
                    </div>
                    <div class="t-row" style="gap:4px;">
                      <button type="button" class="t-btn t-btn-sm" data-vc-eye="${esc(e.id || '')}" title="Afficher le mot de passe 10 secondes">${isRev ? '🙈 Masquer' : '👁️ Voir'}</button>
                      <button type="button" class="t-btn t-btn-sm" data-vc-u="${esc(e.id || '')}">👤 ID</button>
                      <button type="button" class="t-btn t-btn-sm t-btn-primary" data-vc-p="${esc(e.id || '')}">🔑 Copier</button>
                      <button type="button" class="t-btn t-btn-sm t-btn-danger" data-vc-d="${esc(e.id || '')}">🗑</button>
                    </div>
                  </div>
                  <div class="t-muted" style="font-size:0.78rem;margin-top:4px;">${esc(e.username || '—')} • ${esc(e.category)}</div>
                  ${isRev ? `<div style="margin-top:6px;padding:5px 9px;border-radius:6px;background:rgba(37,99,235,0.1);font-family:var(--font-mono);font-size:0.84rem;user-select:all;">${esc(e.password)}</div>` : ''}
                </div>
              `;
            }).join('')}
          </div>
        </div>
      </div>
    `;
    pane.querySelector('#vLockNowBtn')?.addEventListener('click', () => {
      vaultUnlocked = false;
      revealedId = '';
      window.clearTimeout(vaultLockTimer);
      renderVault('');
      showToast('🔒 Coffre verrouillé.');
    });
    pane.querySelector('#vGenBtn')?.addEventListener('click', () => {
      const inp = pane.querySelector('#vPass') as HTMLInputElement;
      inp.type = 'text';
      inp.value = genPassword(16);
    });
    pane.querySelector('#vSearch')?.addEventListener('input', (e) => renderVault((e.target as HTMLInputElement).value));
    pane.querySelector('#vSaveBtn')?.addEventListener('click', async () => {
      touchVaultActivity();
      const title = (pane.querySelector('#vTitle') as HTMLInputElement).value.trim();
      const password = (pane.querySelector('#vPass') as HTMLInputElement).value;
      if (!title || !password) return showToast('Indiquez un nom et un mot de passe.');
      await rustApi.vaultSave({
        title, password,
        category: (pane.querySelector('#vCat') as HTMLSelectElement).value,
        username: (pane.querySelector('#vUser') as HTMLInputElement).value.trim(),
        url: (pane.querySelector('#vUrl') as HTMLInputElement).value.trim(),
        notes: (pane.querySelector('#vNotes') as HTMLTextAreaElement).value.trim()
      });
      showToast('Mot de passe enregistré en sécurité !');
      renderVault('');
    });
    pane.querySelectorAll<HTMLButtonElement>('[data-vc-eye]').forEach((b) => b.addEventListener('click', () => {
      touchVaultActivity();
      const id = b.dataset.vcEye || '';
      revealedId = revealedId === id ? '' : id;
      window.clearTimeout(revealTimer);
      if (revealedId) {
        revealTimer = window.setTimeout(() => { revealedId = ''; if (activeTab === 'vault' && vaultUnlocked) renderVault(q); }, 10000);
      }
      renderVault(q);
    }));
    pane.querySelectorAll<HTMLButtonElement>('[data-vc-u]').forEach((b) => b.addEventListener('click', () => {
      touchVaultActivity();
      const it = items.find((x) => x.id === b.dataset.vcU);
      if (it) { rustApi.copyText(it.username); showToast('Identifiant copié !'); }
    }));
    pane.querySelectorAll<HTMLButtonElement>('[data-vc-p]').forEach((b) => b.addEventListener('click', () => {
      touchVaultActivity();
      const it = items.find((x) => x.id === b.dataset.vcP);
      if (it) { rustApi.copyText(it.password); showToast('Mot de passe copié !'); }
    }));
    pane.querySelectorAll<HTMLButtonElement>('[data-vc-d]').forEach((b) => b.addEventListener('click', async () => {
      touchVaultActivity();
      if (!confirm('Supprimer définitivement cet accès ?')) return;
      await rustApi.vaultDelete(b.dataset.vcD || '');
      renderVault(q);
    }));
  }

  function renderCrypto() {
    const pane = $('#tbPane-crypto');
    pane.innerHTML = `
      <div class="t-card" style="max-width:780px;">
        <h3 style="margin:0 0 6px;">🛡️ Verrouiller ou déverrouiller un fichier par mot de passe</h3>
        <p class="t-muted" style="margin:0 0 12px;">Protégez un document personnel (impôts, facture, photos privées…) avec un mot de passe avant de le stocker ou de l’envoyer.</p>
        <div style="display:flex;flex-direction:column;gap:11px;">
          <div class="t-row">
            <input class="t-input" id="crFile" value="${esc(cryptoFile)}" readonly placeholder="Choisissez un fichier sur votre ordinateur…" style="flex:1;" />
            <button type="button" class="t-btn" id="crPick">📂 Choisir un fichier</button>
          </div>
          <div class="t-row">
            <input class="t-input" id="crPass" type="password" placeholder="Mot de passe de protection" style="flex:1;" />
            <button type="button" class="t-btn t-btn-sm" id="crEye">👁 Afficher</button>
          </div>
          <div class="t-row">
            <button type="button" class="t-btn t-btn-primary" id="crEnc">🔒 Verrouiller ce fichier</button>
            <button type="button" class="t-btn" id="crDec">🔓 Déverrouiller ce fichier</button>
          </div>
          <div id="crSt" class="t-muted"></div>
        </div>
      </div>
    `;
    pane.querySelector('#crPick')?.addEventListener('click', async () => {
      const p = await rustApi.pickFile();
      if (p[0]) { cryptoFile = p[0]; (pane.querySelector('#crFile') as HTMLInputElement).value = cryptoFile; }
    });
    pane.querySelector('#crEye')?.addEventListener('click', () => {
      const inp = pane.querySelector('#crPass') as HTMLInputElement;
      inp.type = inp.type === 'password' ? 'text' : 'password';
    });
    pane.querySelector('#crEnc')?.addEventListener('click', async () => {
      const f = (pane.querySelector('#crFile') as HTMLInputElement).value;
      const pw = (pane.querySelector('#crPass') as HTMLInputElement).value;
      if (!f || pw.length < 4) return showToast('Choisissez un fichier et un mot de passe d’au moins 4 caractères.');
      const out = await rustApi.saveFilePath(`${f}.t365enc`, [{ name: 'Fichier protégé Toolityy', extensions: ['t365enc'] }]);
      if (!out) return;
      try {
        const sz = await rustApi.encryptDiskFile(f, out, pw);
        pane.querySelector('#crSt')!.textContent = `✅ Fichier verrouillé et enregistré (${fmtBytes(sz)}).`;
        showToast('Fichier protégé avec succès !');
      } catch (e) { pane.querySelector('#crSt')!.textContent = '❌ ' + String(e); }
    });
    pane.querySelector('#crDec')?.addEventListener('click', async () => {
      const f = (pane.querySelector('#crFile') as HTMLInputElement).value;
      const pw = (pane.querySelector('#crPass') as HTMLInputElement).value;
      if (!f || !pw) return showToast('Sélectionnez le fichier protégé et entrez votre mot de passe.');
      const out = await rustApi.saveFilePath(f.replace(/\.t365enc$/i, ''));
      if (!out) return;
      try {
        const sz = await rustApi.decryptDiskFile(f, out, pw);
        pane.querySelector('#crSt')!.textContent = `✅ Fichier déverrouillé (${fmtBytes(sz)}).`;
        showToast('Fichier restauré avec succès !');
      } catch (e) { pane.querySelector('#crSt')!.textContent = '❌ ' + String(e); }
    });
  }

  let dupLastCleanedBanner = '';

  function renderDups() {
    const pane = $('#tbPane-dups');
    pane.innerHTML = `
      <div class="t-card">
        <div class="t-between" style="margin-bottom:12px;flex-wrap:wrap;gap:8px;">
          <div>
            <h3 style="margin:0 0 4px;">👯 Trouver et nettoyer les fichiers en double</h3>
            <p class="t-muted" style="margin:0;">Repère les photos, vidéos ou documents copiés plusieurs fois pour libérer de la place. Les copies supprimées vont dans la Corbeille.</p>
          </div>
          <div class="t-row" style="flex-wrap:wrap;gap:8px;">
            <label style="font-size:0.82rem;"><input type="checkbox" id="dupRec" checked /> Inclure les sous-dossiers</label>
            <button type="button" class="t-btn t-btn-primary" id="dupBtn">📂 Choisir un dossier à analyser</button>
          </div>
        </div>
        ${dupLastCleanedBanner ? `<div style="padding:10px 12px;border-radius:9px;background:rgba(16,185,129,0.14);border:1px solid rgba(16,185,129,0.35);color:var(--t-ok);font-weight:600;font-size:0.84rem;margin-bottom:10px;">${esc(dupLastCleanedBanner)}</div>` : ''}
        <div id="dupOut">${dupResult ? renderDupHtml(dupResult) : '<p class="t-muted">Choisissez par exemple votre dossier Téléchargements ou Images.</p>'}</div>
      </div>
    `;
    pane.querySelector('#dupBtn')?.addEventListener('click', async () => {
      const dir = await rustApi.pickFolder();
      if (!dir) return;
      const rec = (pane.querySelector('#dupRec') as HTMLInputElement).checked;
      dupLastCleanedBanner = '';
      pane.querySelector('#dupOut')!.textContent = '⏳ Recherche des doublons en cours…';
      dupResult = await rustApi.scanDuplicates(dir, rec);
      renderDups();
    });

    // Global 1-click: Delete ALL duplicates across ALL groups while keeping [Original] (index 0)
    pane.querySelector<HTMLButtonElement>('#dupCleanAllBtn')?.addEventListener('click', async (ev) => {
      if (!dupResult) return;
      const btn = ev.currentTarget as HTMLButtonElement;
      const toDelete = collectDuplicatesKeepingOriginal(dupResult);
      if (!toDelete.length) return;
      const savedBytes = dupResult.reclaimableBytes;
      const keptCount = dupResult.groups.length;
      if (!confirm(`Supprimer les ${toDelete.length} fichier(s) en double (${fmtBytes(savedBytes)}) vers la Corbeille ?\n\n✅ L'original [🟢 Original] de chaque groupe (${keptCount} fichier(s)) sera conservé intact.`)) {
        return;
      }
      btn.disabled = true;
      btn.textContent = `⏳ Nettoyage de ${toDelete.length} doublon(s)…`;
      try {
        const count = await rustApi.trashItems(toDelete);
        removeTrashedFromDupResult(dupResult, new Set(toDelete));
        dupLastCleanedBanner = `✅ ${count} doublon(s) envoyé(s) à la Corbeille (${fmtBytes(savedBytes)} libérés) — les ${keptCount} originaux ont été conservés !`;
        showToast(`${count} doublons supprimés (${fmtBytes(savedBytes)} libérés) !`);
        renderDups();
      } catch (e) {
        btn.disabled = false;
        btn.textContent = `🗑 Supprimer tous les doublons (garder les originaux)`;
        showToast('Erreur : ' + String(e));
      }
    });

    // Per-group 1-click: Delete duplicates of a single group while keeping its [Original]
    pane.querySelectorAll<HTMLButtonElement>('[data-dg-clean]').forEach((b) => b.addEventListener('click', async () => {
      if (!dupResult) return;
      const gi = Number(b.dataset.dgClean);
      const g = dupResult.groups[gi];
      if (!g) return;
      const toDelete = collectDuplicatesKeepingOriginal(dupResult, gi);
      if (!toDelete.length) return;
      const groupSaved = (g.files[0]?.size ?? g.size) * toDelete.length;
      if (!confirm(`Envoyer les ${toDelete.length} copie(s) de ce groupe (${fmtBytes(groupSaved)}) dans la Corbeille en gardant :\n🟢 ${g.files[0].path} ?`)) {
        return;
      }
      b.disabled = true;
      try {
        const count = await rustApi.trashItems(toDelete);
        removeTrashedFromDupResult(dupResult, new Set(toDelete));
        showToast(`${count} copie(s) envoyée(s) à la Corbeille (${fmtBytes(groupSaved)} libérés).`);
        renderDups();
      } catch (e) {
        b.disabled = false;
        showToast('Erreur : ' + String(e));
      }
    }));

    // Promote a specific copy to [Original] before cleaning
    pane.querySelectorAll<HTMLButtonElement>('[data-dp-keep]').forEach((b) => b.addEventListener('click', () => {
      if (!dupResult) return;
      const [giStr, fiStr] = (b.dataset.dpKeep || '').split(':');
      promoteDupOriginal(dupResult, Number(giStr), Number(fiStr));
      showToast('Fichier défini comme Original à conserver.');
      renderDups();
    }));

    // Reveal file in system file manager
    pane.querySelectorAll<HTMLButtonElement>('[data-dp-open]').forEach((b) => b.addEventListener('click', () => {
      const p = b.dataset.dpOpen || '';
      if (p) rustApi.showItemInFolder(p);
    }));

    // Single file trash button
    pane.querySelectorAll<HTMLButtonElement>('[data-dt]').forEach((b) => b.addEventListener('click', async () => {
      const p = b.dataset.dt || '';
      const isOrig = b.dataset.dtOrig === '1';
      const msg = isOrig
        ? `Attention : ce fichier est marqué [Original].\nLe mettre quand même dans la Corbeille ?\n${p}`
        : `Mettre cette copie en double dans la Corbeille ?\n${p}`;
      if (!confirm(msg)) return;
      b.disabled = true;
      try {
        await rustApi.trashItem(p);
        if (dupResult) removeTrashedFromDupResult(dupResult, new Set([p]));
        showToast('Fichier envoyé dans la Corbeille.');
        renderDups();
      } catch (e) {
        b.disabled = false;
        showToast('Erreur : ' + String(e));
      }
    }));
  }

  function renderDupHtml(r: DupScanResult): string {
    if (!r.groups.length) return `<p style="color:var(--t-ok);font-weight:700;">✅ Aucun fichier en double restant (${r.scannedFiles} fichiers vérifiés) !</p>`;
    const totalDupCount = r.groups.reduce((acc, g) => acc + Math.max(0, g.files.length - 1), 0);
    return `
      <div class="t-between" style="padding:10px 14px;border-radius:9px;background:rgba(217,119,6,0.13);border:1px solid rgba(217,119,6,0.32);margin-bottom:12px;font-size:0.85rem;flex-wrap:wrap;gap:10px;">
        <div>
          <strong>${r.groups.length} groupe(s) de doublons</strong> (${totalDupCount} copie(s) en trop sur ${r.scannedFiles} fichiers) — Espace récupérable : <strong style="color:var(--t-danger);">${fmtBytes(r.reclaimableBytes)}</strong>
        </div>
        <button type="button" class="t-btn t-btn-danger" id="dupCleanAllBtn" style="font-weight:700;">
          🗑 Supprimer tous les doublons (${totalDupCount} • +${fmtBytes(r.reclaimableBytes)}) — Garder les originaux
        </button>
      </div>
      <div style="display:flex;flex-direction:column;gap:8px;max-height:460px;overflow-y:auto;">
        ${r.groups.slice(0, 250).map((g, gi) => {
          const unitSize = g.files[0]?.size ?? g.size ?? 0;
          const groupReclaim = unitSize * Math.max(0, g.files.length - 1);
          const extraCount = Math.max(0, g.files.length - 1);
          return `
          <div style="border:1px solid var(--t-border);border-radius:9px;padding:9px 12px;background:var(--t-surface-2);">
            <div class="t-between" style="margin-bottom:6px;flex-wrap:wrap;gap:6px;">
              <strong style="font-size:0.84rem;">
                ${g.files.length} copies identiques • Taille du fichier : <span style="color:var(--t-accent, #38bdf8);">${fmtBytes(unitSize)}</span> • Récupérable : <span style="color:var(--t-danger);">${fmtBytes(groupReclaim)}</span>
              </strong>
              <button type="button" class="t-btn t-btn-sm t-btn-danger" data-dg-clean="${gi}" title="Supprimer uniquement les ${extraCount} doublon(s) de ce groupe et garder l'original">
                🗑 Supprimer ${extraCount > 1 ? `les ${extraCount} doublons` : 'le doublon'} (garder l'original)
              </button>
            </div>
            ${g.files.map((f, i) => {
              const fSize = fmtBytes(f.size ?? unitSize);
              return `
              <div class="dup-row t-between" style="padding:5px 0;border-top:1px solid var(--t-border);font-size:0.8rem;gap:10px;">
                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1;" title="${esc(f.path)}">
                  ${i === 0 ? '🟢 <strong>[Original]</strong> ' : '🟠 [Double] '}${esc(f.path)}
                </span>
                <div class="t-row" style="gap:6px;flex-shrink:0;">
                  <span style="font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:0.76rem;font-weight:700;padding:2px 8px;border-radius:6px;background:rgba(148,163,184,0.14);border:1px solid var(--t-border);white-space:nowrap;" title="Taille exacte du fichier (${(f.size ?? unitSize).toLocaleString('fr-FR')} octets)">
                    ${fSize}
                  </span>
                  <button type="button" class="t-btn t-btn-sm" data-dp-open="${esc(f.path)}" title="Afficher dans le dossier">📂</button>
                  ${i > 0 ? `<button type="button" class="t-btn t-btn-sm" data-dp-keep="${gi}:${i}" title="Garder cette copie comme Original">⭐ Garder</button>` : ''}
                  <button type="button" class="t-btn t-btn-sm t-btn-danger" data-dt="${esc(f.path)}" data-dt-orig="${i === 0 ? '1' : '0'}">🗑 Corbeille</button>
                </div>
              </div>
              `;
            }).join('')}
          </div>
          `;
        }).join('')}
      </div>
    `;
  }

  function renderRename() {
    const pane = $('#tbPane-rename');
    pane.innerHTML = `
      <div class="t-card">
        <div class="t-between" style="margin-bottom:10px;">
          <h3 style="margin:0;">🏷️ Renommer plusieurs fichiers en une fois</h3>
          <button type="button" class="t-btn t-btn-primary" id="rnPick">📂 Choisir un dossier</button>
        </div>
        <div class="t-muted" style="margin-bottom:10px;">${renameFolder ? 'Dossier choisi : ' + esc(renameFolder) : 'Aucun dossier sélectionné.'}</div>
        <div class="t-grid-4" style="margin-bottom:10px;">
          <div><label class="t-label">Ajouter au début</label><input class="t-input" id="rnPre" placeholder="Ex : Vacances_" /></div>
          <div><label class="t-label">Ajouter à la fin</label><input class="t-input" id="rnSuf" placeholder="Ex : _2026" /></div>
          <div><label class="t-label">Texte à remplacer</label><input class="t-input" id="rnFnd" /></div>
          <div><label class="t-label">Nouveau texte</label><input class="t-input" id="rnRep" /></div>
        </div>
        <div class="t-row" style="margin-bottom:10px;">
          <label style="font-size:0.82rem;"><input type="checkbox" id="rnNum" /> Numéroter automatiquement (001, 002…)</label>
          <button type="button" class="t-btn t-btn-primary" id="rnGo" style="margin-left:auto;">✅ Appliquer les nouveaux noms</button>
        </div>
        <div id="rnPrev" style="max-height:330px;overflow-y:auto;border:1px solid var(--t-border);border-radius:9px;"></div>
      </div>
    `;
    let ops: { from: string; to: string; o: string; n: string }[] = [];
    function upd() {
      const pre = (pane.querySelector('#rnPre') as HTMLInputElement).value;
      const suf = (pane.querySelector('#rnSuf') as HTMLInputElement).value;
      const fnd = (pane.querySelector('#rnFnd') as HTMLInputElement).value;
      const rep = (pane.querySelector('#rnRep') as HTMLInputElement).value;
      const num = (pane.querySelector('#rnNum') as HTMLInputElement).checked;
      ops = renameFiles.map((f, i) => {
        const dot = f.name.lastIndexOf('.');
        let stem = dot > 0 ? f.name.slice(0, dot) : f.name;
        const ext = dot > 0 ? f.name.slice(dot) : '';
        if (fnd) stem = stem.split(fnd).join(rep);
        const nn = (num ? `${pre}${String(i + 1).padStart(3, '0')}_${stem}${suf}` : `${pre}${stem}${suf}`) + ext;
        const dir = f.path.slice(0, f.path.length - f.name.length);
        return { from: f.path, to: dir + nn, o: f.name, n: nn };
      });
      pane.querySelector('#rnPrev')!.innerHTML = !ops.length
        ? '<div style="padding:12px;" class="t-muted">Choisissez un dossier pour voir l’aperçu avant renommage.</div>'
        : `<table style="width:100%;border-collapse:collapse;font-size:0.81rem;">${ops.slice(0, 150).map((x) => `<tr style="border-bottom:1px solid var(--t-border);"><td style="padding:5px 9px;">${esc(x.o)}</td><td style="padding:5px 9px;font-weight:700;color:var(--t-accent);">${esc(x.n)}</td></tr>`).join('')}</table>`;
    }
    pane.querySelector('#rnPick')?.addEventListener('click', async () => {
      const d = await rustApi.pickFolder();
      if (!d) return;
      renameFolder = d;
      renameFiles = await rustApi.listFolderRename(d, '');
      renderRename();
    });
    ['#rnPre', '#rnSuf', '#rnFnd', '#rnRep', '#rnNum'].forEach((s) => pane.querySelector(s)?.addEventListener('input', upd));
    pane.querySelector('#rnGo')?.addEventListener('click', async () => {
      const ch = ops.filter((x) => x.from !== x.to);
      if (!ch.length || !confirm(`Renommer ${ch.length} fichier(s) ?`)) return;
      await rustApi.executeRename(ch.map(({ from, to }) => ({ from, to })));
      showToast(`${ch.length} fichier(s) renommé(s) !`);
      renameFiles = await rustApi.listFolderRename(renameFolder, '');
      renderRename();
    });
    upd();
  }

  function renderHash() {
    const pane = $('#tbPane-hash');
    pane.innerHTML = `
      <div class="t-card" style="max-width:820px;">
        <h3 style="margin:0 0 8px;">🔎 Vérifier l’authenticité d’un fichier</h3>
        <p class="t-muted" style="margin:0 0 12px;">Permet de vérifier qu’un fichier téléchargé n’a pas été modifié en comparant son empreinte numérique.</p>
        <div class="t-row" style="margin-bottom:12px;">
          <button type="button" class="t-btn t-btn-primary" id="hsPick">📂 Choisir un fichier</button>
          <input class="t-input" id="hsExp" placeholder="Coller ici le code de vérification (facultatif)…" style="flex:1;" />
        </div>
        <div id="hsOut" class="t-muted">Aucun fichier vérifié.</div>
      </div>
    `;
    let last: { name: string; size: number; hashes: Record<string, string> } | null = null;
    function show() {
      if (!last) return;
      const exp = (pane.querySelector('#hsExp') as HTMLInputElement).value.trim().toLowerCase();
      const matched = exp ? Object.entries(last.hashes).find(([, v]) => v === exp)?.[0] : null;
      pane.querySelector('#hsOut')!.innerHTML = `
        <div style="margin-bottom:8px;"><strong>${esc(last.name)}</strong> (${fmtBytes(last.size)})
          ${exp ? (matched ? `<strong style="color:var(--t-ok);margin-left:8px;">✅ FICHIER AUTHENTIQUE (${matched.toUpperCase()})</strong>` : `<strong style="color:var(--t-danger);margin-left:8px;">❌ CODE DIFFÉRENT</strong>`) : ''}
        </div>
        ${Object.entries(last.hashes).map(([a, v]) => `
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;padding:6px 10px;border-radius:8px;background:var(--t-surface-2);border:1px solid var(--t-border);">
            <strong style="width:65px;font-size:0.75rem;">${a.toUpperCase()}</strong>
            <code class="t-mono" style="flex:1;word-break:break-all;">${v}</code>
            <button type="button" class="t-btn t-btn-sm" data-ch="${v}">Copier</button>
          </div>
        `).join('')}
      `;
      pane.querySelectorAll<HTMLButtonElement>('[data-ch]').forEach((b) => b.addEventListener('click', () => { rustApi.copyText(b.dataset.ch || ''); showToast('Copié !'); }));
    }
    pane.querySelector('#hsPick')?.addEventListener('click', async () => {
      const p = await rustApi.pickFile();
      if (!p[0]) return;
      pane.querySelector('#hsOut')!.textContent = '⏳ Vérification en cours…';
      last = await rustApi.hashDiskFile(p[0]);
      show();
    });
    pane.querySelector('#hsExp')?.addEventListener('input', show);
  }

  async function runDiskScan(dir: string) {
    diskScanning = true;
    renderDiskRadar();
    try {
      diskReport = await rustApi.analyzeDiskSpace(dir);
    } catch (e) {
      showToast('Erreur d’analyse : ' + String(e));
    } finally {
      diskScanning = false;
      renderDiskRadar();
    }
  }

  function renderDiskRadar() {
    const pane = $('#tbPane-disk');
    const CAT_COLORS = ['#2563eb', '#7c3aed', '#06b6d4', '#10b981', '#f59e0b', '#ec4899', '#64748b'];
    pane.innerHTML = `
      <div class="t-card">
        <div class="t-between" style="margin-bottom:12px;">
          <div>
            <h3 style="margin:0 0 4px;">💾 Radar d’Espace Disque Ultra-Rapide</h3>
            <p class="t-muted" style="margin:0;">Visualisez instantanément quels dossiers, vidéos ou gros fichiers prennent de la place sur votre disque.</p>
          </div>
          <div class="t-row">
            <button type="button" class="t-btn t-btn-sm" id="dkDocsBtn">📄 Documents</button>
            <button type="button" class="t-btn t-btn-primary" id="dkPickBtn">📂 Analyser un dossier…</button>
          </div>
        </div>
        ${diskScanning ? '<div style="padding:28px;text-align:center;" class="t-muted">⏳ Analyse en cours des fichiers et sous-dossiers…</div>' : !diskReport ? `
          <div class="mu-card-box t-muted" style="padding:24px;text-align:center;">
            Cliquez sur <strong>📂 Analyser un dossier…</strong> (Téléchargements, Vidéos, Disque D:\\) pour repérer les dossiers et fichiers les plus lourds.
          </div>
        ` : `
          <div style="padding:10px 14px;border-radius:10px;background:var(--t-surface-2);border:1px solid var(--t-border);margin-bottom:14px;" class="t-between">
            <div>
              <strong>📁 ${esc(diskReport.folderPath)}</strong>
              <span class="t-muted" style="margin-left:8px;">${diskReport.fileCount.toLocaleString('fr-FR')} fichiers • ${diskReport.dirCount.toLocaleString('fr-FR')} dossiers • ${diskReport.elapsedMs} ms</span>
            </div>
            <strong style="font-size:1.1rem;color:var(--t-accent);">${fmtBytes(diskReport.totalBytes)}</strong>
          </div>

          <div class="t-grid-2" style="margin-bottom:14px;">
            <div class="mu-card-box">
              <strong style="display:block;margin-bottom:8px;">📊 Répartition par type</strong>
              ${diskReport.byCategory.map((c, idx) => `
                <div style="margin-bottom:7px;font-size:0.8rem;">
                  <div class="t-between"><span>${esc(c.category)} (${c.count})</span><strong>${fmtBytes(c.bytes)} (${c.pct.toFixed(1)} %)</strong></div>
                  <div class="t-bar" style="height:6px;margin-top:3px;"><div style="width:${Math.max(2, c.pct)}%;background:${CAT_COLORS[idx % CAT_COLORS.length]};"></div></div>
                </div>
              `).join('')}
            </div>

            <div class="mu-card-box">
              <strong style="display:block;margin-bottom:8px;">📁 Sous-dossiers les plus lourds (cliquer pour explorer)</strong>
              <div style="display:flex;flex-direction:column;gap:5px;max-height:240px;overflow-y:auto;">
                ${diskReport.topSubfolders.map((sf) => `
                  <button type="button" class="t-btn t-btn-sm" data-dk-sub="${esc(sf.path)}" style="justify-content:space-between;width:100%;">
                    <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">📂 ${esc(sf.name)}</span>
                    <span class="t-mono">${fmtBytes(sf.bytes)} (${sf.pct.toFixed(0)}%)</span>
                  </button>
                `).join('')}
              </div>
            </div>
          </div>

          <div>
            <strong style="display:block;margin-bottom:8px;">🐘 Top ${diskReport.largestFiles.length} fichiers les plus volumineux</strong>
            <div style="max-height:260px;overflow-y:auto;border:1px solid var(--t-border);border-radius:9px;">
              ${diskReport.largestFiles.map((lf) => `
                <div class="t-between" style="padding:7px 10px;border-bottom:1px solid var(--t-border);font-size:0.8rem;">
                  <div style="min-width:0;flex:1;">
                    <div style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${esc(lf.path)}">${esc(lf.name)}</div>
                    <div class="t-muted" style="font-size:0.72rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(lf.path)}</div>
                  </div>
                  <div class="t-row" style="flex-shrink:0;">
                    <strong class="t-mono">${fmtBytes(lf.bytes)}</strong>
                    <button type="button" class="t-btn t-btn-sm" data-dk-show="${esc(lf.path)}" title="Ouvrir l’emplacement">📂</button>
                    <button type="button" class="t-btn t-btn-sm t-btn-danger" data-dk-trash="${esc(lf.path)}" title="Mettre à la Corbeille">🗑</button>
                  </div>
                </div>
              `).join('')}
            </div>
          </div>
        `}
      </div>
    `;
    pane.querySelector('#dkPickBtn')?.addEventListener('click', async () => {
      const dir = await rustApi.pickFolder();
      if (dir) await runDiskScan(dir);
    });
    pane.querySelector('#dkDocsBtn')?.addEventListener('click', async () => {
      const info = await rustApi.getSystemInfo();
      if (info.documentsDir) await runDiskScan(info.documentsDir);
    });
    pane.querySelectorAll<HTMLButtonElement>('[data-dk-sub]').forEach((b) =>
      b.addEventListener('click', async () => {
        const sub = b.dataset.dkSub || '';
        if (sub && sub !== diskReport?.folderPath) await runDiskScan(sub);
      })
    );
    pane.querySelectorAll<HTMLButtonElement>('[data-dk-show]').forEach((b) =>
      b.addEventListener('click', () => rustApi.showItemInFolder(b.dataset.dkShow || ''))
    );
    pane.querySelectorAll<HTMLButtonElement>('[data-dk-trash]').forEach((b) =>
      b.addEventListener('click', async () => {
        const p = b.dataset.dkTrash || '';
        if (!p || !confirm(`Envoyer ce fichier dans la Corbeille Windows ?\n${p}`)) return;
        await rustApi.trashItem(p);
        showToast('Fichier envoyé dans la Corbeille.');
        if (diskReport) await runDiskScan(diskReport.folderPath);
      })
    );
  }

  function renderShredder() {
    const pane = $('#tbPane-shred');
    pane.innerHTML = `
      <div class="t-card" style="max-width:780px;border:1.5px solid rgba(220,38,38,0.35);">
        <h3 style="margin:0 0 6px;color:var(--t-danger);">🔥 Broyeur Cryptographique de Fichiers (Effacement 3 passes)</h3>
        <p class="t-muted" style="margin:0 0 12px;line-height:1.5;">
          Une suppression classique laisse le fichier récupérable sur le disque. Le broyeur Toolityy réécrit <strong>3 fois</strong> l’intégralité du fichier (zéros, uns, puis octets aléatoires cryptographiques) avant de le détruire — <strong>action irréversible</strong>.
        </p>
        <div style="display:flex;flex-direction:column;gap:12px;">
          <div class="t-row">
            <input class="t-input" id="shFile" value="${esc(shredFile)}" readonly placeholder="Sélectionnez le fichier sensible à détruire définitivement…" style="flex:1;" />
            <button type="button" class="t-btn" id="shPick">📂 Choisir un fichier</button>
          </div>
          <label style="display:flex;align-items:center;gap:8px;font-size:0.84rem;color:var(--t-danger);font-weight:600;cursor:pointer;">
            <input type="checkbox" id="shAck" />
            Je comprends que ce fichier sera détruit définitivement et ne pourra jamais être récupéré (ni dans la Corbeille).
          </label>
          <div class="t-row">
            <button type="button" class="t-btn t-btn-danger" id="shGo" disabled>🔥 Broyer définitivement (3 passes)</button>
          </div>
          <div id="shSt" class="t-muted"></div>
        </div>
      </div>
    `;
    const ack = pane.querySelector('#shAck') as HTMLInputElement;
    const go = pane.querySelector('#shGo') as HTMLButtonElement;
    const syncBtn = () => { go.disabled = !(ack.checked && Boolean(shredFile)); };
    ack.addEventListener('change', syncBtn);
    pane.querySelector('#shPick')?.addEventListener('click', async () => {
      const p = await rustApi.pickFile();
      if (p[0]) {
        shredFile = p[0];
        (pane.querySelector('#shFile') as HTMLInputElement).value = shredFile;
        syncBtn();
      }
    });
    go.addEventListener('click', async () => {
      if (!shredFile || !ack.checked) return;
      if (!confirm(`DERNIÈRE CONFIRMATION : détruire irréversiblement « ${shredFile} » ?`)) return;
      pane.querySelector('#shSt')!.textContent = '⏳ Écrasement 3 passes en cours…';
      go.disabled = true;
      try {
        await rustApi.shredFileSecure(shredFile);
        pane.querySelector('#shSt')!.innerHTML = '<span style="color:var(--t-ok);font-weight:700;">✅ Fichier broyé et détruit irréversiblement (3 passes).</span>';
        showToast('🔥 Fichier détruit définitivement !');
        shredFile = '';
        (pane.querySelector('#shFile') as HTMLInputElement).value = '';
        ack.checked = false;
      } catch (e) {
        pane.querySelector('#shSt')!.innerHTML = `<span style="color:var(--t-danger);">❌ ${esc(String(e))}</span>`;
      } finally {
        syncBtn();
      }
    });
  }

  function renderClip() {
    const pane = $('#tbPane-clip');
    pane.innerHTML = `
      <div class="t-card">
        <div class="t-between" style="margin-bottom:10px;">
          <div>
            <h3 style="margin:0 0 4px;">📋 Historique des textes copiés (${clipHistory.length})</h3>
            <p class="t-muted" style="margin:0;">Retrouvez facilement tout texte copié récemment et épinglez vos textes favoris (adresse, numéro de téléphone, formule de politesse…).</p>
          </div>
          <button type="button" class="t-btn t-btn-sm t-btn-danger" id="clClr">🧹 Nettoyer</button>
        </div>
        <div style="display:flex;flex-direction:column;gap:8px;max-height:460px;overflow-y:auto;">
          ${!clipHistory.length ? '<p class="t-muted">Copiez un texte (Ctrl+C) et il apparaîtra automatiquement ici.</p>' : clipHistory.map((it) => `
            <div style="border:1px solid ${it.pinned ? 'var(--t-accent)' : 'var(--t-border)'};border-radius:9px;padding:9px 12px;background:var(--t-surface-2);">
              <div class="t-between" style="margin-bottom:4px;">
                <span class="t-muted" style="font-size:0.75rem;">${it.pinned ? '📌 Épinglé • ' : ''}${new Date(it.at).toLocaleString('fr-FR')}</span>
                <div class="t-row">
                  <button type="button" class="t-btn t-btn-sm" data-cp-p="${esc(it.id)}">${it.pinned ? 'Détacher' : '📌 Garder'}</button>
                  <button type="button" class="t-btn t-btn-sm t-btn-primary" data-cp-c="${esc(it.id)}">📋 Recopier</button>
                </div>
              </div>
              <pre style="margin:0;white-space:pre-wrap;font-family:inherit;font-size:0.83rem;max-height:95px;overflow:hidden;">${esc(it.text)}</pre>
            </div>
          `).join('')}
        </div>
      </div>
    `;
    pane.querySelector('#clClr')?.addEventListener('click', async () => {
      clipHistory = clipHistory.filter((x) => x.pinned);
      await rustApi.storeSet('clipboard', clipHistory);
      renderClip();
    });
    pane.querySelectorAll<HTMLButtonElement>('[data-cp-p]').forEach((b) => b.addEventListener('click', async () => {
      clipHistory = clipHistory.map((x) => (x.id === b.dataset.cpP ? { ...x, pinned: !x.pinned } : x));
      await rustApi.storeSet('clipboard', clipHistory);
      renderClip();
    }));
    pane.querySelectorAll<HTMLButtonElement>('[data-cp-c]').forEach((b) => b.addEventListener('click', () => {
      const it = clipHistory.find((x) => x.id === b.dataset.cpC);
      if (it) { lastClipSeen = it.text; rustApi.copyText(it.text); showToast('Texte recopié !'); }
    }));
  }

  function renderQrStudio() {
    const pane = $('#tbPane-qrcode');
    if (pane.dataset.mounted === '1') return;
    pane.dataset.mounted = '1';
    pane.innerHTML = `
      <div class="t-grid-2">
        <div class="t-card" style="display:flex;flex-direction:column;gap:10px;">
          <h3 style="margin:0;">📱 Générateur de QR Code Libre (Sans expiration)</h3>
          <p class="t-muted" style="margin:0;font-size:0.8rem;">Créez des QR codes permanents 100 % hors-ligne pour un site web, un texte libre, un accès Wi-Fi invité ou une carte de visite vCard.</p>
          <div class="t-row" style="gap:6px;">
            <button type="button" class="t-btn t-btn-sm t-btn-primary" data-qrmode="text">🔗 Lien / Texte</button>
            <button type="button" class="t-btn t-btn-sm" data-qrmode="wifi">📶 Wi-Fi Invité</button>
            <button type="button" class="t-btn t-btn-sm" data-qrmode="vcard">👤 Contact vCard</button>
          </div>

          <div id="qrFieldsText">
            <label class="t-label">URL ou texte à encoder</label>
            <textarea class="t-input" id="qrTextInp" rows="3" placeholder="https://toolityy.com">https://toolityy.com</textarea>
          </div>

          <div id="qrFieldsWifi" style="display:none;flex-direction:column;gap:8px;">
            <label class="t-label">Nom du réseau Wi-Fi (SSID)<input class="t-input" id="qrWifiSsid" placeholder="Mon_Wifi_Maison" /></label>
            <label class="t-label">Mot de passe Wi-Fi<input class="t-input" id="qrWifiPass" placeholder="MotDePasse123" /></label>
            <label class="t-label">Sécurité
              <select class="t-select" id="qrWifiSec"><option value="WPA">WPA / WPA2 / WPA3</option><option value="WEP">WEP</option><option value="nopass">Ouvert (sans mot de passe)</option></select>
            </label>
          </div>

          <div id="qrFieldsVcard" style="display:none;flex-direction:column;gap:8px;">
            <label class="t-label">Nom complet<input class="t-input" id="qrVcName" placeholder="Camille Martin" /></label>
            <label class="t-label">Téléphone<input class="t-input" id="qrVcPhone" placeholder="+33 6 12 34 56 78" /></label>
            <label class="t-label">E-mail<input class="t-input" id="qrVcEmail" placeholder="contact@exemple.fr" /></label>
          </div>

          <div class="t-row" style="gap:10px;flex-wrap:wrap;">
            <label style="font-size:0.78rem;display:flex;align-items:center;gap:6px;">Couleur <input type="color" id="qrFgCol" value="#1c1917" /></label>
            <label style="font-size:0.78rem;display:flex;align-items:center;gap:6px;">Fond <input type="color" id="qrBgCol" value="#ffffff" /></label>
            <label style="font-size:0.78rem;display:flex;align-items:center;gap:6px;">Taille
              <select class="t-select" id="qrSizeSel" style="width:auto;padding:3px 7px;">
                <option value="256">256 px</option>
                <option value="512" selected>512 px (HD)</option>
                <option value="1024">1024 px (Impression)</option>
              </select>
            </label>
          </div>

          <div class="t-row" style="gap:8px;margin-top:4px;">
            <button type="button" class="t-btn t-btn-primary" id="qrDlPngBtn">⬇ Exporter PNG HD</button>
            <button type="button" class="t-btn" id="qrDlSvgBtn">⬇ Exporter SVG</button>
            <button type="button" class="t-btn" id="qrCopyPayloadBtn">📋 Copier le contenu</button>
          </div>
        </div>

        <div class="t-card" style="display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;">
          <div id="qrPreviewWrap" style="padding:18px;border-radius:14px;background:#ffffff;border:1px solid var(--t-border);box-shadow:0 8px 24px rgba(0,0,0,0.08);">
            <canvas id="qrPreviewCanvas" width="260" height="260" style="display:block;width:240px;height:240px;"></canvas>
          </div>
          <div id="qrPreviewNote" class="t-mono t-muted" style="font-size:0.74rem;max-width:340px;text-align:center;word-break:break-all;"></div>
        </div>
      </div>
    `;

    let qrMode: 'text' | 'wifi' | 'vcard' = 'text';

    const getQrPayload = (): string => {
      if (qrMode === 'wifi') {
        const ssid = (pane.querySelector<HTMLInputElement>('#qrWifiSsid')?.value || '').replace(/([\\;,:"])/g, '\\$1');
        const pass = (pane.querySelector<HTMLInputElement>('#qrWifiPass')?.value || '').replace(/([\\;,:"])/g, '\\$1');
        const sec = pane.querySelector<HTMLSelectElement>('#qrWifiSec')?.value || 'WPA';
        return `WIFI:T:${sec};S:${ssid};P:${pass};;`;
      }
      if (qrMode === 'vcard') {
        const n = pane.querySelector<HTMLInputElement>('#qrVcName')?.value.trim() || '';
        const tel = pane.querySelector<HTMLInputElement>('#qrVcPhone')?.value.trim() || '';
        const em = pane.querySelector<HTMLInputElement>('#qrVcEmail')?.value.trim() || '';
        return `BEGIN:VCARD\nVERSION:3.0\nFN:${n}\nTEL:${tel}\nEMAIL:${em}\nEND:VCARD`;
      }
      return pane.querySelector<HTMLTextAreaElement>('#qrTextInp')?.value.trim() || 'https://toolityy.com';
    };

    const buildQrMatrix = () => {
      const payload = getQrPayload();
      const fg = pane.querySelector<HTMLInputElement>('#qrFgCol')?.value || '#1c1917';
      const bg = pane.querySelector<HTMLInputElement>('#qrBgCol')?.value || '#ffffff';
      const qrFactory = (window as any).qrcode;
      if (typeof qrFactory !== 'function') {
        return null;
      }
      const qr = qrFactory(0, 'M');
      qr.addData(payload || 'https://toolityy.com', 'Byte');
      qr.make();
      return { payload, fg, bg, qr, count: qr.getModuleCount() as number };
    };

    const drawQrOnCanvas = (targetCanvas: HTMLCanvasElement, sizePx: number) => {
      const matrix = buildQrMatrix();
      const fg = matrix?.fg || (pane.querySelector<HTMLInputElement>('#qrFgCol')?.value || '#1c1917');
      const bg = matrix?.bg || (pane.querySelector<HTMLInputElement>('#qrBgCol')?.value || '#ffffff');
      targetCanvas.width = sizePx;
      targetCanvas.height = sizePx;
      const ctx = targetCanvas.getContext('2d')!;
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, sizePx, sizePx);

      if (!matrix) {
        ctx.fillStyle = fg;
        ctx.font = '14px sans-serif';
        ctx.fillText('Moteur QR indisponible', 20, sizePx / 2);
        return null;
      }

      const pad = Math.round(sizePx * 0.06);
      const inner = sizePx - pad * 2;
      const count = matrix.count;
      ctx.fillStyle = matrix.fg;
      for (let r = 0; r < count; r++) {
        for (let c = 0; c < count; c++) {
          if (!matrix.qr.isDark(r, c)) continue;
          const x0 = pad + Math.floor((c * inner) / count);
          const y0 = pad + Math.floor((r * inner) / count);
          const x1 = pad + Math.floor(((c + 1) * inner) / count);
          const y1 = pad + Math.floor(((r + 1) * inner) / count);
          ctx.fillRect(x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0));
        }
      }
      return matrix;
    };

    const refreshPreview = () => {
      const cv = pane.querySelector<HTMLCanvasElement>('#qrPreviewCanvas');
      if (!cv) return;
      const info = drawQrOnCanvas(cv, 260);
      const wrap = pane.querySelector<HTMLElement>('#qrPreviewWrap');
      if (wrap && info) wrap.style.background = info.bg;
      const note = pane.querySelector<HTMLElement>('#qrPreviewNote');
      if (note && info) note.textContent = info.payload.slice(0, 140) + (info.payload.length > 140 ? '…' : '');
    };

    pane.querySelectorAll<HTMLButtonElement>('[data-qrmode]').forEach((b) => {
      b.addEventListener('click', () => {
        qrMode = (b.dataset.qrmode || 'text') as any;
        pane.querySelectorAll('[data-qrmode]').forEach((x) => x.classList.toggle('t-btn-primary', x === b));
        pane.querySelector<HTMLElement>('#qrFieldsText')!.style.display = qrMode === 'text' ? 'block' : 'none';
        pane.querySelector<HTMLElement>('#qrFieldsWifi')!.style.display = qrMode === 'wifi' ? 'flex' : 'none';
        pane.querySelector<HTMLElement>('#qrFieldsVcard')!.style.display = qrMode === 'vcard' ? 'flex' : 'none';
        refreshPreview();
      });
    });

    pane.querySelectorAll('input, textarea, select').forEach((el) => el.addEventListener('input', refreshPreview));

    pane.querySelector('#qrDlPngBtn')?.addEventListener('click', async () => {
      const sz = Number(pane.querySelector<HTMLSelectElement>('#qrSizeSel')?.value || 512);
      const out = document.createElement('canvas');
      const info = drawQrOnCanvas(out, sz);
      if (!info) { showToast('Moteur QR indisponible.'); return; }
      const blob = await new Promise<Blob | null>((res) => out.toBlob(res, 'image/png'));
      if (blob) await studioHelpers.downloadBlob(blob, `qrcode-toolityy-${sz}px.png`);
    });

    pane.querySelector('#qrDlSvgBtn')?.addEventListener('click', async () => {
      const sz = Number(pane.querySelector<HTMLSelectElement>('#qrSizeSel')?.value || 512);
      const matrix = buildQrMatrix();
      if (!matrix) { showToast('Moteur QR indisponible.'); return; }
      const margin = 2;
      const vb = matrix.count + margin * 2;
      const rects: string[] = [];
      for (let r = 0; r < matrix.count; r++) {
        for (let c = 0; c < matrix.count; c++) {
          if (matrix.qr.isDark(r, c)) {
            rects.push(`<rect x="${c + margin}" y="${r + margin}" width="1" height="1"/>`);
          }
        }
      }
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${sz}" height="${sz}" viewBox="0 0 ${vb} ${vb}" shape-rendering="crispEdges"><rect width="${vb}" height="${vb}" fill="${esc(matrix.bg)}"/><g fill="${esc(matrix.fg)}">${rects.join('')}</g></svg>`;
      await studioHelpers.downloadBlob(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), 'qrcode-toolityy.svg');
    });

    pane.querySelector('#qrCopyPayloadBtn')?.addEventListener('click', async () => {
      const txt = getQrPayload();
      await rustApi.copyText(txt).catch(() => navigator.clipboard?.writeText(txt));
      showToast('Contenu du QR code copié !');
    });

    refreshPreview();
  }

  async function renderSysMon(fetchGpu = true) {
    const pane = $('#tbPane-sysmon');
    if (tmTimer) { window.clearTimeout(tmTimer); tmTimer = null; }
    if (!pane.innerHTML.trim()) {
      pane.innerHTML = '<div class="t-card" style="padding:22px;text-align:center;"><strong>📊 Chargement du Moniteur PC…</strong><p class="t-muted" style="margin:6px 0 0;">Lecture des capteurs CPU, RAM, disques et processus en cours…</p></div>';
    }
    try {
      const s = await rustApi.getTaskManager(fetchGpu);
      const cpuPct = Number.isFinite(Number(s?.cpuUsagePct)) ? Number(s.cpuUsagePct) : 0;
      const memPct = Number.isFinite(Number(s?.memPct)) ? Number(s.memPct) : 0;
      const sGpus = Array.isArray(s?.gpus) ? s.gpus : [];
      const sDisks = Array.isArray(s?.disks) ? s.disks : [];
      const sProcs = Array.isArray(s?.processes) ? s.processes : [];
      if (fetchGpu && sGpus.length) tmCachedGpus = sGpus;
      const gpus = sGpus.length ? sGpus : tmCachedGpus;
      tmCpuHist.push(cpuPct);
      if (tmCpuHist.length > 36) tmCpuHist.shift();
      tmRamHist.push(memPct);
      if (tmRamHist.length > 36) tmRamHist.shift();

      let procs = sProcs.filter((p) => !tmQuery || (p.name || '').toLowerCase().includes(tmQuery.toLowerCase()) || String(p.pid).includes(tmQuery));
      if (tmSort === 'cpu') procs.sort((a, b) => (Number(b.cpu) || 0) - (Number(a.cpu) || 0));
      else if (tmSort === 'name') procs.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
      else procs.sort((a, b) => (Number(b.memoryBytes) || 0) - (Number(a.memoryBytes) || 0));

      const gpuCardHtml = gpus.length
        ? gpus.map((g) => `
            <div style="margin-bottom:6px;">
              <div class="t-between">
                <strong style="font-size:0.83rem;">🎮 ${esc(g.name)}</strong>
                <span style="font-weight:700;color:var(--t-accent);">${g.usagePct != null ? `${g.usagePct.toFixed(0)} %` : 'Active'}${g.tempC != null ? ` • ${g.tempC}°C` : ''}</span>
              </div>
              ${g.usagePct != null ? `<div class="t-bar" style="margin:4px 0;"><div style="width:${Math.min(100, g.usagePct)}%;background:linear-gradient(90deg,#7c3aed,#ec4899);"></div></div>` : ''}
              <div class="t-muted" style="font-size:0.74rem;">
                ${g.vramUsedMb != null && g.vramTotalMb != null
                  ? `Mémoire vidéo : ${g.vramUsedMb} Mo / ${g.vramTotalMb} Mo`
                  : g.vramTotalMb != null ? `Mémoire vidéo : ${g.vramTotalMb} Mo` : 'Carte graphique détectée'}
              </div>
            </div>
          `).join('')
        : '<div class="t-muted">Carte graphique intégrée active</div>';

      pane.innerHTML = `
        <div class="t-between" style="margin-bottom:12px;">
          <div>
            <h3 style="margin:0;">📊 Moniteur PC &amp; Gestionnaire des tâches (${esc(s.hostname)})</h3>
            <div class="t-muted" style="font-size:0.78rem;">${esc(s.platform)} • Allumé depuis ${Math.floor(s.uptimeSec / 3600)} h ${Math.floor((s.uptimeSec % 3600) / 60)} min • ${s.processCount} programmes actifs</div>
          </div>
          <div class="t-row">
            <button type="button" class="t-btn t-btn-sm" id="tmPauseBtn">${tmPaused ? '▶ Reprendre' : '⏸ Pause'}</button>
            <button type="button" class="t-btn t-btn-primary t-btn-sm" id="tmRefBtn">🔄 Actualiser tout</button>
          </div>
        </div>

        <div class="t-grid-3" style="margin-bottom:14px;">
          <!-- CPU -->
          <div class="t-card">
            <div class="t-between" style="margin-bottom:6px;">
              <strong>⚡ Processeur (CPU)</strong>
              <strong style="font-size:1.15rem;color:var(--t-accent);">${cpuPct.toFixed(1)} %</strong>
            </div>
            <div class="t-bar" style="margin-bottom:6px;"><div style="width:${Math.min(100, cpuPct)}%;"></div></div>
            <div class="t-muted" style="font-size:0.75rem;margin-bottom:6px;">${esc(s.cpuModel)} • ${s.cpuCores} cœurs${s.cpuFreqMhz ? ` • ${(s.cpuFreqMhz / 1000).toFixed(2)} GHz` : ''}</div>
            <canvas id="tmCpuChart" width="260" height="58" style="width:100%;height:58px;border-radius:6px;background:var(--t-surface-2);border:1px solid var(--t-border);"></canvas>
          </div>

          <!-- RAM -->
          <div class="t-card">
            <div class="t-between" style="margin-bottom:6px;">
              <strong>🧠 Mémoire (RAM)</strong>
              <strong style="font-size:1.15rem;color:#059669;">${memPct} %</strong>
            </div>
            <div class="t-bar" style="margin-bottom:6px;"><div style="width:${memPct}%;background:linear-gradient(90deg,#059669,#34d399);"></div></div>
            <div class="t-muted" style="font-size:0.75rem;margin-bottom:6px;">Utilisée : ${fmtBytes(s.usedMem)} / ${fmtBytes(s.totalMem)} (${fmtBytes(Math.max(0, s.totalMem - s.usedMem))} libre)</div>
            <canvas id="tmRamChart" width="260" height="58" style="width:100%;height:58px;border-radius:6px;background:var(--t-surface-2);border:1px solid var(--t-border);"></canvas>
          </div>

          <!-- GPU & DISKS -->
          <div class="t-card">
            <div style="margin-bottom:8px;">${gpuCardHtml}</div>
            <div style="border-top:1px solid var(--t-border);padding-top:7px;">
              <strong style="font-size:0.8rem;display:block;margin-bottom:5px;">💾 Disques</strong>
              ${sDisks.slice(0, 3).map((d) => `
                <div style="font-size:0.75rem;margin-bottom:5px;">
                  <div class="t-between"><span>${esc(d.mount)} ${esc(d.name)}</span><span>${fmtBytes(d.availBytes)} libres / ${fmtBytes(d.totalBytes)}</span></div>
                  <div class="t-bar" style="height:6px;margin-top:2px;"><div style="width:${d.usedPct}%;background:${d.usedPct > 88 ? '#dc2626' : '#f59e0b'};"></div></div>
                </div>
              `).join('')}
            </div>
          </div>
        </div>

        <!-- PROCESSES / TASK MANAGER TABLE -->
        <div class="t-card">
          <div class="t-between" style="margin-bottom:10px;">
            <strong style="font-size:0.95rem;">⚙️ Programmes &amp; processus en cours (${procs.length})</strong>
            <div class="t-row">
              <input class="t-input" id="tmSearch" value="${esc(tmQuery)}" placeholder="Rechercher un programme…" style="max-width:210px;padding:5px 9px;" />
              <select class="t-select" id="tmSortSel" style="width:auto;padding:5px 9px;">
                <option value="mem" ${tmSort === 'mem' ? 'selected' : ''}>Trier par Mémoire (RAM)</option>
                <option value="cpu" ${tmSort === 'cpu' ? 'selected' : ''}>Trier par Processeur (CPU)</option>
                <option value="name" ${tmSort === 'name' ? 'selected' : ''}>Trier par Nom (A → Z)</option>
              </select>
            </div>
          </div>
          <div style="max-height:360px;overflow-y:auto;border:1px solid var(--t-border);border-radius:9px;">
            <table style="width:100%;border-collapse:collapse;font-size:0.82rem;">
              <thead>
                <tr style="background:var(--t-surface-2);border-bottom:1px solid var(--t-border);position:sticky;top:0;">
                  <th style="padding:7px 10px;text-align:left;">Programme</th>
                  <th style="padding:7px 10px;text-align:right;">PID</th>
                  <th style="padding:7px 10px;text-align:right;">CPU</th>
                  <th style="padding:7px 10px;text-align:right;">Mémoire (RAM)</th>
                  <th style="padding:7px 10px;text-align:right;">Action</th>
                </tr>
              </thead>
              <tbody>
                ${procs.slice(0, 70).map((p) => `
                  <tr style="border-bottom:1px solid var(--t-border);">
                    <td style="padding:6px 10px;font-weight:600;">${esc(p.name)}</td>
                    <td style="padding:6px 10px;text-align:right;" class="t-mono t-muted">${p.pid}</td>
                    <td style="padding:6px 10px;text-align:right;color:${(Number(p.cpu) || 0) > 25 ? 'var(--t-danger)' : 'inherit'};font-weight:${(Number(p.cpu) || 0) > 10 ? '700' : '400'};">${(Number(p.cpu) || 0).toFixed(1)} %</td>
                    <td style="padding:6px 10px;text-align:right;" class="t-mono">${fmtBytes(p.memoryBytes)}</td>
                    <td style="padding:6px 10px;text-align:right;">
                      <button type="button" class="t-btn t-btn-sm t-btn-danger" data-kill-pid="${p.pid}" data-kill-name="${esc(p.name)}">⛔ Terminer</button>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      `;

      // Draw mini sparkline charts for CPU & RAM (render immediately even on 1st sample)
      const drawSpark = (id: string, data: number[], stroke: string, fill: string) => {
        const cv = pane.querySelector<HTMLCanvasElement>(id);
        const cx = cv?.getContext('2d');
        if (!cv || !cx || data.length === 0) return;
        cx.clearRect(0, 0, cv.width, cv.height);
        const pts = data.length === 1 ? [data[0], data[0]] : data;
        cx.beginPath();
        pts.forEach((val, idx) => {
          const x = (idx / (pts.length - 1)) * cv.width;
          const y = cv.height - (Math.min(100, Math.max(0, val)) / 100) * (cv.height - 8) - 4;
          if (idx === 0) cx.moveTo(x, y); else cx.lineTo(x, y);
        });
        cx.strokeStyle = stroke;
        cx.lineWidth = 2;
        cx.stroke();
        cx.lineTo(cv.width, cv.height);
        cx.lineTo(0, cv.height);
        cx.closePath();
        cx.fillStyle = fill;
        cx.fill();
      };
      drawSpark('#tmCpuChart', tmCpuHist, '#2563eb', 'rgba(37,99,235,0.16)');
      drawSpark('#tmRamChart', tmRamHist, '#059669', 'rgba(5,150,105,0.16)');

      pane.querySelector('#tmPauseBtn')?.addEventListener('click', () => { tmPaused = !tmPaused; renderSysMon(false); });
      pane.querySelector('#tmRefBtn')?.addEventListener('click', () => renderSysMon(true));
      pane.querySelector('#tmSearch')?.addEventListener('input', (e) => {
        tmQuery = (e.target as HTMLInputElement).value;
        renderSysMon(false);
        const inp = pane.querySelector<HTMLInputElement>('#tmSearch');
        if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
      });
      pane.querySelector('#tmSortSel')?.addEventListener('change', (e) => { tmSort = (e.target as HTMLSelectElement).value as any; renderSysMon(false); });
      pane.querySelectorAll<HTMLButtonElement>('[data-kill-pid]').forEach((b) => {
        b.addEventListener('click', async () => {
          const pid = Number(b.dataset.killPid);
          const pname = b.dataset.killName || String(pid);
          if (!confirm(`Voulez-vous vraiment arrêter « ${pname} » (PID ${pid}) ?\nTout travail non enregistré dans ce programme sera perdu.`)) return;
          try {
            await rustApi.killProcess(pid);
            showToast(`Programme « ${pname} » arrêté.`);
            renderSysMon(false);
          } catch (err) {
            showToast('Impossible d’arrêter ce programme : ' + String(err));
          }
        });
      });
    } catch (err) {
      pane.innerHTML = `<div class="t-card">Erreur moniteur : ${esc(String(err))}</div>`;
    }

    if (!tmPaused && activeTab === 'sysmon') {
      const nextDelay = tmCpuHist.length < 2 ? 650 : 3000;
      tmTimer = window.setTimeout(() => {
        if (activeTab === 'sysmon' && root.classList.contains('active') && !tmPaused) {
          renderSysMon(false);
        }
      }, nextDelay);
    }
  }

  switchTab('sysmon');
  return {
    openTab: (tab, fp) => { if (fp && tab === 'crypto') cryptoFile = fp; switchTab(tab); }
  };
}
