import { ClipState, DiskSpaceReport, DupScanResult, FolderFileEntry, TaskManagerSnapshot, VaultEntry, VaultImportReport, VaultTotpCode, rustApi } from '../api/tauriBridge';
import { auditVaultPasswords } from '../utils/securityAudit';
import { buildVCard, qrGenerator } from '../utils/qr';
import { mountFolderBackup } from './folderBackup';
import { mountCleaner, mountRecovery, mountSystemImage } from './pcCare';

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

/** Removes a trashed file from the disk report without reading the whole folder again. */
export function removeFromDiskReport(r: DiskSpaceReport, path: string): void {
  const f = r.largestFiles.find((x) => x.path === path);
  if (!f) return;
  r.largestFiles = r.largestFiles.filter((x) => x !== f);
  r.totalBytes = Math.max(0, r.totalBytes - f.bytes);
  r.fileCount = Math.max(0, r.fileCount - 1);
  const rest = path.slice(r.folderPath.length).replace(/^[\\/]+/, '');
  const sep = rest.search(/[\\/]/);
  const sub = sep < 0
    ? r.topSubfolders.find((x) => x.path === r.folderPath)
    : r.topSubfolders.find((x) => x.name === rest.slice(0, sep) && x.path !== r.folderPath);
  if (sub) sub.bytes = Math.max(0, sub.bytes - f.bytes);
  const pct = (b: number) => (b * 100) / Math.max(1, r.totalBytes);
  r.topSubfolders.forEach((x) => { x.pct = pct(x.bytes); });
}

/** Parent folder, or null at the root of a drive. */
export function parentFolder(p: string): string | null {
  const clean = p.replace(/[\\/]+$/, '');
  const i = Math.max(clean.lastIndexOf('\\'), clean.lastIndexOf('/'));
  if (i < 0) return null;
  const up = clean.slice(0, i);
  if (/^[A-Za-z]:$/.test(up)) return up + '\\';
  return up || (clean.startsWith('/') ? '/' : null);
}

/** Finds a checksum in pasted text such as `SHA256: ab12…` or `ab12…  file.iso`. */
export function extractChecksum(text: string): string {
  const found = text.toLowerCase().match(/(?<![0-9a-f])(?:[0-9a-f]{128}|[0-9a-f]{64}|[0-9a-f]{40}|[0-9a-f]{32})(?![0-9a-f])/);
  return found ? found[0] : '';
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

export interface PasswordOptions { length: number; symbols: boolean; readable: boolean }

/** Random password with at least one character of each kind. "Readable": no look-alikes, groups of four. */
export function genPassword({ length, symbols, readable }: PasswordOptions): string {
  const kinds = readable
    ? ['abcdefghjkmnpqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789']
    : ['abcdefghijklmnopqrstuvwxyz', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', '0123456789'];
  if (symbols) kinds.push('!@#$%&*_+=?');
  const below = (n: number) => {
    const one = new Uint32Array(1), limit = Math.floor(2 ** 32 / n) * n;
    do crypto.getRandomValues(one); while (one[0] >= limit);
    return one[0] % n;
  };
  const all = kinds.join('');
  const out = Array.from({ length }, (_, i) => { const from = kinds[i] ?? all; return from[below(from.length)]; });
  for (let i = out.length - 1; i > 0; i--) { const j = below(i + 1); [out[i], out[j]] = [out[j], out[i]]; }
  const text = out.join('');
  return readable ? text.match(/.{1,4}/g)!.join('-') : text;
}

/** Web address that may be opened, or null. */
export function webAddress(text: string): URL | null {
  const t = text.trim();
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`);
    return /^https?:$/.test(u.protocol) && u.hostname.includes('.') ? u : null;
  } catch { return null; }
}
export function mountRustToolbox(root: HTMLElement, studioHelpers: any): ToolboxController {
  const { showToast } = studioHelpers;
  let activeTab = 'vault';
  let cryptoFile = '';
  let dupResult: DupScanResult | null = null;
  let renameFolder = '';
  let renameFiles: FolderFileEntry[] = [];
  /** Paths the user unticked. */
  const renameSkip = new Set<string>();
  let clip: ClipState = { recording: true, items: [] };
  const clipOpened = new Set<string>();
  let diskReport: DiskSpaceReport | null = null;
  let diskScanning = false;
  let shredList: { path: string; dir: boolean }[] = [];
  let shredding = false;
  let exifMounted = false;
  const careMounted = new Set<string>();
  let idPhotoMounted = false;
  let tmTimer: number | null = null;
  let tmPaused = false;
  let tmSort: 'mem' | 'cpu' | 'name' = 'mem';
  let tmQuery = '';
  let tmCpuHist: number[] = [];
  let tmRamHist: number[] = [];
  let tmGpuState: 'loading' | 'done' = 'loading';
  let tmGpuBusy = false;
  let tmTicks = 0;
  let tmCachedGpus: { name: string; usagePct?: number | null; vramUsedMb?: number | null; vramTotalMb?: number | null; tempC?: number | null }[] = [];

  root.innerHTML = `
    <div class="tb-tabs">
      <button type="button" class="tb-tab active" data-tb="sysmon">📊 Moniteur PC</button>
      <button type="button" class="tb-tab" data-tb="clean">🧽 Nettoyeur</button>
      <button type="button" class="tb-tab" data-tb="recover">♻️ Récupération</button>
      <button type="button" class="tb-tab" data-tb="sysimage">💿 Copie du système</button>
      <button type="button" class="tb-tab" data-tb="backup">🗂️ Sauvegarde</button>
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
      <button type="button" class="tb-tab" data-tb="idphoto">🆔 Photo d’identité</button>
    </div>
    <div id="tbPane-sysmon" class="tb-pane"></div>
    <div id="tbPane-clean" class="tb-pane" style="display:none;"></div>
    <div id="tbPane-recover" class="tb-pane" style="display:none;"></div>
    <div id="tbPane-sysimage" class="tb-pane" style="display:none;"></div>
    <div id="tbPane-backup" class="tb-pane" style="display:none;"></div>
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

  // The texts are recorded by the Rust side, even when this page is closed.
  setInterval(async () => {
    if (activeTab !== 'clip' || !root.classList.contains('active')) return;
    try {
      const now = await rustApi.clipState();
      if (now && JSON.stringify(now) !== JSON.stringify(clip)) { clip = now; paintClip(); }
    } catch {}
  }, 2000);

  /** Recycle bin first; a disk without one asks again before erasing for good. Null: refused by the user. */
  async function trashFile(path: string): Promise<'bin' | 'erased' | null> {
    try {
      await rustApi.trashItem(path);
      return 'bin';
    } catch (e) {
      if (!String(e).includes('SANS_CORBEILLE')) throw e;
    }
    if (!await confirm(`SUPPRESSION DÉFINITIVE\n\nCe disque n’a pas de Corbeille (clé USB, réseau) ou le fichier est trop gros pour elle. Vous ne pourrez pas le récupérer :\n${path}\n\nLe supprimer quand même ?`)) return null;
    const r = await rustApi.erasePermanently(path);
    if (r.errors.length) throw r.errors[0];
    return 'erased';
  }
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
    // Mounted once: a running job must survive a change of tab.
    const mountCare = { clean: mountCleaner, recover: mountRecovery, sysimage: mountSystemImage, backup: mountFolderBackup }[tab];
    if (mountCare && !careMounted.has(tab)) {
      careMounted.add(tab);
      void mountCare($(`#tbPane-${tab}`), showToast);
    }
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
  let editing: VaultEntry | null = null;
  let revealTimer: number | undefined;

  /** What is being typed, kept in memory only: a lock or a refresh must not lose it. */
  let draft: { id?: string; values: Record<string, string>; dropTotp: boolean } | null = null;
  let dropTotp = false;
  const FORM = ['#vTitle', '#vCat', '#vUser', '#vPass', '#vUrl', '#vNotes', '#vTotp', '#vAlgo', '#vDigits', '#vPeriod'];
  const genOpts: PasswordOptions = { length: 16, symbols: true, readable: false };
  let codes: (VaultTotpCode & { until: number })[] = [];
  let codeTimer: number | undefined;
  let lastTouch = 0;

  function keepDraft() {
    const pane = $('#tbPane-vault');
    if (!pane.querySelector('#vTitle')) return;
    draft = { id: editing?.id, dropTotp, values: Object.fromEntries(FORM.map((s) => [s, (pane.querySelector(s) as HTMLInputElement).value])) };
  }

  function lockVault(msg: string) {
    vaultUnlocked = false;
    revealedId = '';
    editing = null;
    codes = [];
    window.clearTimeout(vaultLockTimer);
    window.clearInterval(codeTimer);
    void rustApi.vaultLock();
    $('#tbPane-vault').innerHTML = '';
    if (activeTab === 'vault') void renderVault('');
    showToast(msg + (draft ? ' Votre saisie est gardée : elle reviendra quand vous l’ouvrirez.' : ''));
  }

  function touchVaultActivity() {
    window.clearTimeout(vaultLockTimer);
    if (!vaultUnlocked) return;
    // The real lock is on the Rust side: it must know that someone is there.
    if (Date.now() - lastTouch > 20_000) { lastTouch = Date.now(); void rustApi.vaultTouch()?.catch(() => {}); }
    vaultLockTimer = window.setTimeout(() => lockVault('🔒 Coffre de mots de passe verrouillé automatiquement (inactivité).'), 3 * 60 * 1000);
  }

  $('#tbPane-vault').addEventListener('input', (e) => {
    touchVaultActivity();
    if (vaultUnlocked && FORM.includes('#' + (e.target as HTMLElement).id)) keepDraft();
  });
  $('#tbPane-vault').addEventListener('keydown', touchVaultActivity);

  async function loadCodes() {
    const list = (await rustApi.vaultTotpCodes()) || [];
    codes = list.map((c) => ({ ...c, until: Date.now() + c.leftMs }));
  }

  function paintCodes() {
    const pane = $('#tbPane-vault');
    pane.querySelectorAll<HTMLElement>('[data-totp]').forEach((el) => {
      const c = codes.find((x) => x.id === el.dataset.totp);
      const left = c ? Math.max(0, Math.ceil((c.until - Date.now()) / 1000)) : 0;
      el.querySelector('[data-code]')!.textContent = c ? `${c.code.slice(0, c.code.length / 2)} ${c.code.slice(c.code.length / 2)}` : '••• •••';
      el.querySelector('[data-left]')!.textContent = c ? `${left} s` : '';
      (el.querySelector('[data-bar]') as HTMLElement).style.width = c ? `${Math.min(100, (left * 100) / c.period)}%` : '0';
    });
    const clock = pane.querySelector('#vClock');
    if (clock) clock.textContent = new Date().toLocaleTimeString('fr-FR');
  }

  function watchCodes(wanted: boolean) {
    window.clearInterval(codeTimer);
    if (!wanted) return;
    let busy = false;
    const refresh = async () => {
      if (busy) return;
      busy = true;
      try { await loadCodes(); } catch { codes = []; }
      busy = false;
      paintCodes();
    };
    void refresh();
    codeTimer = window.setInterval(() => {
      if (activeTab !== 'vault' || !root.classList.contains('active')) return;
      if (codes.some((c) => c.until <= Date.now())) void refresh();
      else paintCodes();
    }, 1000);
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
            ${hasPin ? '<button type="button" class="t-btn t-btn-sm" id="vForgot" style="margin-top:10px;">Code oublié ?</button><p class="t-muted" id="vForgotTxt" style="display:none;font-size:0.78rem;margin:8px 0 0;">Entrez ci-dessus un nouveau code. Windows vous demandera ensuite de confirmer votre identité.</p>' : ''}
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
      let forgotten = false;
      pane.querySelector('#vForgot')?.addEventListener('click', () => {
        forgotten = true;
        const inp = pane.querySelector('#vPinInput') as HTMLInputElement;
        inp.value = '';
        inp.placeholder = 'Nouveau code…';
        inp.focus();
        pane.querySelector('#vPinBtn')!.textContent = 'Choisir ce code';
        (pane.querySelector('#vForgotTxt') as HTMLElement).style.display = 'block';
      });
      const submitPin = async () => {
        const pin = (pane.querySelector('#vPinInput') as HTMLInputElement).value.trim();
        if (pin.length < 4) return showToast('Entrez au moins 4 caractères.');
        try {
          if (hasPin && !forgotten) {
            const ok = await rustApi.vaultVerifyPin(pin);
            if (!ok) return showToast('❌ Code PIN incorrect.');
          } else {
            try {
              await rustApi.vaultSetPin(pin, forgotten);
            } catch (e) {
              if (!String(e).includes('VAULT_NO_PROOF')) throw e;
              if (!await confirm('Ce coffre contient déjà des mots de passe, mais votre compte Windows n’a ni mot de passe ni Windows Hello : rien ne permet de vérifier que c’est bien vous.\n\nToute personne utilisant cette session peut donc faire la même chose. Choisir un code maintenant protégera le coffre ; ajoutez aussi un mot de passe à votre compte Windows.\n\nEnregistrer ce code et ouvrir le coffre ?')) return;
              await rustApi.vaultSetPin(pin, forgotten, true);
            }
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
    let items: Awaited<ReturnType<typeof rustApi.vaultList>>;
    try {
      items = await rustApi.vaultList();
    } catch (e) {
      if (String(e).includes('VAULT_LOCKED')) {
        vaultUnlocked = false;
        return renderVault('');
      }
      pane.innerHTML = `<div class="t-card">⚠️ ${esc(String(e))}</div>`;
      return;
    }
    // A pending "hide again" timer belongs to the previous list.
    window.clearTimeout(revealTimer);
    revealedId = '';
    const [hasPin, bin] = await Promise.all([rustApi.vaultHasPin().catch(() => false), rustApi.vaultBin().then((l) => l || [], () => [] as VaultEntry[])]);
    if (!vaultUnlocked) return;
    if (draft) { editing = items.find((x) => x.id === draft!.id) || null; dropTotp = draft.dropTotp; } else dropTotp = false;
    const hasCodes = items.some((x) => x.has_totp);
    const health = auditVaultPasswords(items.filter((x) => !x.unreadable));
    const filteredItems = (q: string) => q ? items.filter((x) => `${x.title} ${x.username} ${x.category}`.toLowerCase().includes(q.toLowerCase())) : items;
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
          <button type="button" class="t-btn t-btn-sm" id="vPinChange">🔢 ${hasPin ? 'Changer' : 'Créer'} le code</button>
          <button type="button" class="t-btn t-btn-sm" id="vLockNowBtn">🔒 Verrouiller maintenant</button>
        </div>
      </div>
      <div class="t-card" id="vPinForm" style="display:none;margin-bottom:12px;">
        <div class="t-row" style="gap:8px;flex-wrap:wrap;">
          ${hasPin ? '<input class="t-input" type="password" id="vPinOld" placeholder="Code actuel (vide : Windows Hello)" style="flex:1;" />' : ''}
          <input class="t-input" type="password" id="vPinNew" placeholder="Nouveau code (4 caractères ou plus)" style="flex:1;" />
          <input class="t-input" type="password" id="vPinNew2" placeholder="Répéter le nouveau code" style="flex:1;" />
          <button type="button" class="t-btn t-btn-primary" id="vPinSave">Enregistrer</button>
        </div>
      </div>
      <div class="t-grid-2">
        <div class="t-card">
          <h3 style="margin:0 0 6px;">${editing ? '✏️ Modifier « ' + esc(editing.title) + ' »' : '🔐 Carnet de mots de passe sécurisé'}</h3>
          <p class="t-muted" style="margin:0 0 12px;">Noms, identifiants, mots de passe et notes sont chiffrés sur cet ordinateur.</p>
          <div style="display:flex;flex-direction:column;gap:9px;">
            <div><label class="t-label">Nom du site ou service</label><input class="t-input" id="vTitle" placeholder="Ex : Impôts, Banque, Wi-Fi de la maison…" /></div>
            <div class="t-row">
              <div style="flex:1;"><label class="t-label">Catégorie</label><select class="t-select" id="vCat"><option>Site Web</option><option>Messagerie</option><option>Banque</option><option>Administration</option><option>Wi-Fi</option><option>Autre</option></select></div>
              <div style="flex:1;"><label class="t-label">Identifiant ou e-mail</label><input class="t-input" id="vUser" /></div>
            </div>
            <div><label class="t-label">Mot de passe</label><div class="t-row"><input class="t-input" id="vPass" type="password" style="flex:1;" /><button type="button" class="t-btn t-btn-sm" id="vGenBtn">🎲 Générer</button></div>
              <div class="t-row t-muted" style="gap:12px;flex-wrap:wrap;font-size:0.78rem;margin-top:5px;">
                <label>Longueur <strong id="vGenN">${genOpts.length}</strong> <input type="range" id="vGenLen" min="8" max="64" value="${genOpts.length}" style="vertical-align:middle;width:110px;" /></label>
                <label><input type="checkbox" id="vGenSym" ${genOpts.symbols ? 'checked' : ''} /> Symboles</label>
                <label title="Sans caractères qui se ressemblent (0 et O, 1 et l), par groupes de quatre"><input type="checkbox" id="vGenRead" ${genOpts.readable ? 'checked' : ''} /> Facile à lire</label>
              </div></div>
            <div><label class="t-label">Adresse du site (facultatif)</label><input class="t-input" id="vUrl" placeholder="https://…" /></div>
            <div><label class="t-label">Notes personnelles</label><textarea class="t-textarea" id="vNotes" rows="2" placeholder="Numéro client, question secrète…"></textarea></div>
            <div>
              <label class="t-label">Code à deux facteurs (facultatif)</label>
              <div class="t-row" id="vTotpHas" style="display:none;margin-bottom:5px;font-size:0.82rem;">✅ Déjà enregistré <button type="button" class="t-btn t-btn-sm" id="vTotpDrop">Retirer</button></div>
              <div class="t-row" style="flex-wrap:wrap;"><input class="t-input" id="vTotp" type="password" autocomplete="off" placeholder="Clé ou lien otpauth:// donné par le site" style="flex:1;min-width:180px;" />
                <button type="button" class="t-btn t-btn-sm" id="vQrFile" title="Lire une image PNG, JPEG ou BMP du QR code">📷 Image du QR code</button>
                <button type="button" class="t-btn t-btn-sm" id="vQrClip" title="Faites d’abord une capture avec Windows + Maj + S">📋 Capture copiée</button></div>
              <details style="font-size:0.78rem;margin-top:4px;"><summary>Réglages d’une clé tapée à la main (rarement utiles)</summary>
                <div class="t-row" style="margin-top:5px;"><select class="t-select" id="vAlgo" aria-label="Type"><option value="SHA1">SHA-1 (habituel)</option><option value="SHA256">SHA-256</option><option value="SHA512">SHA-512</option></select>
                  <select class="t-select" id="vDigits" aria-label="Chiffres"><option value="6">6 chiffres</option><option value="8">8 chiffres</option></select>
                  <label>Change toutes les <input class="t-input" id="vPeriod" type="number" min="1" max="86400" value="30" style="width:80px;" /> s</label></div></details>
              <p class="t-muted" style="margin:4px 0 0;font-size:0.76rem;">Garder mots de passe et codes ensemble est pratique, mais les sépare moins.</p>
            </div>
            <button type="button" class="t-btn t-btn-primary" id="vSaveBtn">${editing ? '🔒 Enregistrer les modifications' : '🔒 Enregistrer dans mon carnet'}</button>
            ${editing ? '<button type="button" class="t-btn" id="vCancelBtn">Annuler la modification</button>' : ''}
          </div>
        </div>
        <div class="t-card">
          <div class="t-between" style="margin-bottom:10px;">
            <h3 style="margin:0;">Mes codes enregistrés (${items.length})</h3>
            <input class="t-input" id="vSearch" value="${esc(q)}" placeholder="Rechercher…" style="max-width:180px;padding:5px 9px;" />
          </div>
          <div id="vList" style="display:flex;flex-direction:column;gap:8px;max-height:460px;overflow-y:auto;">
          </div>
          ${hasCodes ? '<p class="t-muted" style="margin:8px 0 0;font-size:0.76rem;">🕒 Les codes suivent l’heure de ce PC : <strong id="vClock"></strong>. Si un site les refuse, activez « Régler l’heure automatiquement » dans Windows.</p>' : ''}
          ${bin.length ? `<details id="vBin" style="margin-top:10px;"><summary>🗑 Accès supprimés (${bin.length})</summary>
            ${bin.map((x) => `<div class="t-between" style="padding:5px 0;border-top:1px solid var(--t-border);font-size:0.82rem;gap:6px;"><span>${esc(x.title)} <span class="t-muted">${esc(x.username)}</span></span><span class="t-row" style="gap:4px;"><button type="button" class="t-btn t-btn-sm" data-vb-r="${esc(x.id || '')}">Remettre</button><button type="button" class="t-btn t-btn-sm t-btn-danger" data-vb-d="${esc(x.id || '')}">Effacer</button></span></div>`).join('')}
            <button type="button" class="t-btn t-btn-sm t-btn-danger" id="vBinEmpty" style="margin-top:6px;">Tout effacer définitivement</button></details>` : ''}
          <div style="border-top:1px solid var(--t-border);margin-top:12px;padding-top:10px;">
            <div class="t-row" style="flex-wrap:wrap;gap:6px;">
              <button type="button" class="t-btn t-btn-sm" id="vExp">⬇ Sauvegarde chiffrée</button>
              <button type="button" class="t-btn t-btn-sm" id="vImp">⬆ Restaurer</button>
              <button type="button" class="t-btn t-btn-sm" id="vCsv">⬆ Importer de Chrome, Edge, Firefox ou Bitwarden (CSV)</button>
            </div>
            <div id="vBkForm" style="display:none;margin-top:8px;">
              <div class="t-row" style="gap:6px;flex-wrap:wrap;">
                <input class="t-input" id="vBkPass" type="password" placeholder="Mot de passe de la sauvegarde" style="flex:1;" />
                <input class="t-input" id="vBkPass2" type="password" placeholder="Répéter" style="flex:1;" />
                <button type="button" class="t-btn t-btn-sm t-btn-primary" id="vBkGo"></button>
              </div>
              <p class="t-muted" style="margin:6px 0 0;font-size:0.76rem;">Sans ce mot de passe, la sauvegarde ne pourra jamais être ouverte.</p>
            </div>
          </div>
        </div>
      </div>
    `;
    const vaultError = (e: unknown) => showToast(String(e).includes('VAULT_LOCKED') ? 'Coffre verrouillé : rouvrez-le puis recommencez.' : String(e));
    const val = (s: string) => (pane.querySelector(s) as HTMLInputElement | null)?.value ?? '';
    pane.querySelector('#vLockNowBtn')?.addEventListener('click', () => lockVault('🔒 Coffre verrouillé.'));
    pane.querySelector('#vPinChange')?.addEventListener('click', () => {
      const f = pane.querySelector('#vPinForm') as HTMLElement;
      f.style.display = f.style.display === 'none' ? 'block' : 'none';
      f.querySelector('input')?.focus();
    });
    pane.querySelector('#vPinSave')?.addEventListener('click', async () => {
      if (val('#vPinNew').trim().length < 4) return showToast('Entrez au moins 4 caractères.');
      if (val('#vPinNew') !== val('#vPinNew2')) return showToast('Les deux nouveaux codes sont différents.');
      try {
        await rustApi.vaultChangePin(val('#vPinOld'), val('#vPinNew'));
        showToast('🔐 Nouveau code enregistré.');
        renderVault(q);
      } catch (e) { vaultError(e); }
    });
    pane.querySelector('#vGenBtn')?.addEventListener('click', () => {
      const inp = pane.querySelector('#vPass') as HTMLInputElement;
      inp.type = 'text';
      inp.value = genPassword(genOpts);
      keepDraft();
    });
    pane.querySelector('#vGenLen')?.addEventListener('input', () => { genOpts.length = Number(val('#vGenLen')); pane.querySelector('#vGenN')!.textContent = val('#vGenLen'); });
    pane.querySelector('#vGenSym')?.addEventListener('change', (e) => { genOpts.symbols = (e.target as HTMLInputElement).checked; });
    pane.querySelector('#vGenRead')?.addEventListener('change', (e) => { genOpts.readable = (e.target as HTMLInputElement).checked; });
    const showTotp = () => { (pane.querySelector('#vTotpHas') as HTMLElement).style.display = editing?.has_totp && !dropTotp ? '' : 'none'; };
    pane.querySelector('#vTotpDrop')?.addEventListener('click', () => {
      dropTotp = true;
      showTotp();
      keepDraft();
      showToast('Le code à deux facteurs sera retiré quand vous enregistrerez.');
    });
    const readQr = async (path?: string) => {
      touchVaultActivity();
      try {
        const link = await rustApi.vaultReadQr(path);
        (pane.querySelector('#vTotp') as HTMLInputElement).value = link;
        const u = new URL(link), name = decodeURIComponent(u.pathname.replace(/^\/+(totp\/)?/, ''));
        const [site, who] = name.includes(':') ? [name.slice(0, name.indexOf(':')), name.slice(name.indexOf(':') + 1)] : [u.searchParams.get('issuer') || name, name];
        const fill = (s: string, v: string) => { const i = pane.querySelector(s) as HTMLInputElement; if (!i.value) i.value = v.trim(); };
        fill('#vTitle', site);
        fill('#vUser', who);
        keepDraft();
        showToast('QR code lu : vérifiez puis enregistrez.');
      } catch (e) { vaultError(e); }
    };
    pane.querySelector('#vQrFile')?.addEventListener('click', async () => {
      const p = await rustApi.pickFile([{ name: 'Image du QR code', extensions: ['png', 'jpg', 'jpeg', 'bmp'] }]);
      if (p?.[0]) await readQr(p[0]);
    });
    pane.querySelector('#vQrClip')?.addEventListener('click', () => void readQr());
    /** Undefined: the code already saved does not change. */
    const totpToSave = (): string | undefined => {
      const typed = val('#vTotp').trim();
      if (!typed) return dropTotp ? '' : undefined;
      if (/^otpauth/i.test(typed)) return typed;
      return `otpauth://totp/${encodeURIComponent(val('#vTitle').trim())}?secret=${encodeURIComponent(typed)}&algorithm=${val('#vAlgo')}&digits=${val('#vDigits')}&period=${val('#vPeriod') || 30}`;
    };
    pane.querySelectorAll<HTMLButtonElement>('[data-vb-r]').forEach((b) => b.addEventListener('click', async () => {
      try { await rustApi.vaultRestore(b.dataset.vbR!); showToast('Accès remis dans le coffre.'); } catch (e) { vaultError(e); }
      renderVault(q);
    }));
    const purge = async (id?: string) => {
      if (!await confirm(id ? 'Effacer définitivement cet accès ? Il sera impossible de le retrouver.' : `Effacer définitivement ces ${bin.length} accès ? Il sera impossible de les retrouver.`)) return;
      try { await rustApi.vaultPurge(id); } catch (e) { vaultError(e); }
      renderVault(q);
    };
    pane.querySelectorAll<HTMLButtonElement>('[data-vb-d]').forEach((b) => b.addEventListener('click', () => void purge(b.dataset.vbD)));
    pane.querySelector('#vBinEmpty')?.addEventListener('click', () => void purge());    pane.querySelector('#vSearch')?.addEventListener('input', (e) => { touchVaultActivity(); q = (e.target as HTMLInputElement).value; paintList(); });
    pane.querySelector('#vSaveBtn')?.addEventListener('click', async () => {
      touchVaultActivity();
      const title = (pane.querySelector('#vTitle') as HTMLInputElement).value.trim();
      const password = (pane.querySelector('#vPass') as HTMLInputElement).value;
      if (!title || !password) return showToast('Indiquez un nom et un mot de passe.');
      const totp = totpToSave();
      try {
        await rustApi.vaultSave({
          ...(editing?.id ? { id: editing.id } : {}),
          ...(totp === undefined ? {} : { totp }),
          title, password,
          category: (pane.querySelector('#vCat') as HTMLSelectElement).value,
          username: (pane.querySelector('#vUser') as HTMLInputElement).value.trim(),
          url: (pane.querySelector('#vUrl') as HTMLInputElement).value.trim(),
          notes: (pane.querySelector('#vNotes') as HTMLTextAreaElement).value.trim()
        });
      } catch (e) {
        return showToast(String(e).includes('VAULT_LOCKED') ? 'Coffre verrouillé : rouvrez-le puis enregistrez à nouveau.' : String(e));
      }
      showToast(editing ? 'Modifications enregistrées.' : 'Mot de passe enregistré en sécurité !');
      editing = null;
      draft = null;
      renderVault(q);
    });
    const paintList = () => {
    const filtered = filteredItems(q);
    pane.querySelector('#vList')!.innerHTML = `
            ${!filtered.length ? `<p class="t-muted">${items.length ? 'Aucun résultat pour cette recherche.' : 'Aucun mot de passe enregistré pour l’instant.'}</p>` : filtered.map((e) => {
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
                    ${e.unreadable ? `<div class="t-row" style="gap:4px;"><span class="t-muted" style="font-size:0.76rem;">⚠️ Ne peut pas être déchiffrée</span><button type="button" class="t-btn t-btn-sm t-btn-danger" data-vc-d="${esc(eid)}">🗑</button></div>` : `<div class="t-row" style="gap:4px;">
                      <button type="button" class="t-btn t-btn-sm" data-vc-eye="${esc(e.id || '')}" title="Afficher le mot de passe 10 secondes">${isRev ? '🙈 Masquer' : '👁️ Voir'}</button>
                      <button type="button" class="t-btn t-btn-sm" data-vc-u="${esc(e.id || '')}">👤 ID</button>
                      <button type="button" class="t-btn t-btn-sm t-btn-primary" data-vc-p="${esc(e.id || '')}">🔑 Copier</button>
                      <button type="button" class="t-btn t-btn-sm" data-vc-e="${esc(e.id || '')}" title="Modifier">✏️</button>
                      <button type="button" class="t-btn t-btn-sm t-btn-danger" data-vc-d="${esc(e.id || '')}">🗑</button>
                    </div>`}
                  </div>
                  <div class="t-muted" style="font-size:0.78rem;margin-top:4px;">${esc(e.username || '—')} • ${esc(e.category)}${!e.url ? '' : webAddress(e.url) ? ` • <button type="button" data-vc-url="${esc(eid)}" title="Ouvrir ce site" style="border:0;background:none;padding:0;color:var(--t-accent);text-decoration:underline;cursor:pointer;font:inherit;word-break:break-all;">${esc(e.url)}</button>` : ` • ${esc(e.url)}`}</div>
                  ${e.has_totp ? `<div data-totp="${esc(eid)}" class="t-row" style="gap:8px;margin-top:6px;"><strong data-code style="font-family:var(--font-mono);font-size:1.05rem;letter-spacing:1px;">••• •••</strong><div class="t-bar" style="height:5px;width:60px;"><div data-bar style="width:0;"></div></div><span data-left class="t-muted" style="font-size:0.76rem;min-width:30px;"></span><button type="button" class="t-btn t-btn-sm" data-vc-t="${esc(eid)}">Copier le code</button></div>` : ''}
                  ${isRev && e.notes ? `<div class="t-muted" style="font-size:0.78rem;margin-top:4px;white-space:pre-wrap;">${esc(e.notes)}</div>` : ''}
                  ${isRev ? `<div style="margin-top:6px;padding:5px 9px;border-radius:6px;background:rgba(37,99,235,0.1);font-family:var(--font-mono);font-size:0.84rem;user-select:all;">${esc(e.password)}</div>` : ''}
                </div>
              `;
            }).join('')}
    `;
    pane.querySelectorAll<HTMLButtonElement>('[data-vc-eye]').forEach((b) => b.addEventListener('click', () => {
      touchVaultActivity();
      const id = b.dataset.vcEye || '';
      revealedId = revealedId === id ? '' : id;
      window.clearTimeout(revealTimer);
      if (revealedId) {
        revealTimer = window.setTimeout(() => { revealedId = ''; if (vaultUnlocked) paintList(); }, 10000);
      }
      paintList();
    }));
    pane.querySelectorAll<HTMLButtonElement>('[data-vc-u]').forEach((b) => b.addEventListener('click', () => {
      touchVaultActivity();
      const it = items.find((x) => x.id === b.dataset.vcU);
            // Kept out of the copy history like everything that comes from the vault.
      if (it?.username) rustApi.copySecret(it.username).then((sec) => showToast(`Identifiant copié : il sera effacé du presse-papiers dans ${sec} secondes.`)).catch((e) => showToast('Copie impossible : ' + String(e)));
    }));
    pane.querySelectorAll<HTMLButtonElement>('[data-vc-t]').forEach((b) => b.addEventListener('click', async () => {
      touchVaultActivity();
      try {
        await loadCodes();
        paintCodes();
        const c = codes.find((x) => x.id === b.dataset.vcT);
        if (!c) return showToast('Ce code n’est pas disponible.');
        await rustApi.copySecret(c.code);
        showToast(`Code copié : valable encore ${Math.max(1, Math.ceil(c.leftMs / 1000))} s.`);
      } catch (e) { vaultError(e); }
    }));
    pane.querySelectorAll<HTMLButtonElement>('[data-vc-url]').forEach((b) => b.addEventListener('click', async () => {
      touchVaultActivity();
      const u = webAddress(items.find((x) => x.id === b.dataset.vcUrl)?.url || '');
      if (u && await confirm(`Ouvrir ce site dans votre navigateur ?\n\n${u.hostname}${u.protocol === 'http:' ? '\n\n⚠️ Cette adresse n’est pas sécurisée (http).' : ''}`)) await rustApi.openExternal(u.href).catch((e) => showToast(String(e)));
    }));
    pane.querySelectorAll<HTMLButtonElement>('[data-vc-p]').forEach((b) => b.addEventListener('click', () => {
      touchVaultActivity();
      const it = items.find((x) => x.id === b.dataset.vcP);
      if (!it) return;
      rustApi.copySecret(it.password)
        .then((sec) => showToast(`Mot de passe copié : il sera effacé du presse-papiers dans ${sec} secondes.`))
        .catch((e) => showToast('Copie impossible : ' + String(e)));
    }));
    pane.querySelectorAll<HTMLButtonElement>('[data-vc-d]').forEach((b) => b.addEventListener('click', async () => {
      touchVaultActivity();
      if (!await confirm('Supprimer cet accès ? Vous pourrez le remettre depuis « Accès supprimés ».')) return;
      try { await rustApi.vaultDelete(b.dataset.vcD || ''); if (editing?.id === b.dataset.vcD) { editing = null; draft = null; } } catch (e) { showToast(String(e).includes('VAULT_LOCKED') ? 'Coffre verrouillé : rien n’a été supprimé.' : String(e)); }
      renderVault(q);
    }));
    pane.querySelectorAll<HTMLButtonElement>('[data-vc-e]').forEach((b) => b.addEventListener('click', () => {
      editing = items.find((x) => x.id === b.dataset.vcE) || null;
      draft = null;
      renderVault(q);
    }));
    paintCodes();
    };
    paintList();
    watchCodes(hasCodes);
    showTotp();

    if (editing) {
      const set = (id: string, v: string) => { (pane.querySelector(id) as HTMLInputElement).value = v || ''; };
      const cat = pane.querySelector('#vCat') as HTMLSelectElement;
      if (editing.category && !Array.from(cat.options).some((o) => o.value === editing!.category)) cat.add(new Option(editing.category));
      set('#vTitle', editing.title); set('#vCat', editing.category); set('#vUser', editing.username);
      set('#vPass', editing.password); set('#vUrl', editing.url); set('#vNotes', editing.notes);
      pane.querySelector('#vCancelBtn')?.addEventListener('click', () => { editing = null; draft = null; renderVault(q); });
    }
    if (draft) {
      for (const [s, v] of Object.entries(draft.values)) {
        const el = pane.querySelector(s) as HTMLInputElement | HTMLSelectElement;
        if (el instanceof HTMLSelectElement && v && !Array.from(el.options).some((o) => o.value === v)) el.add(new Option(v));
        el.value = v;
      }
    }

    const importDone = (r: VaultImportReport) => {
      showToast(`${r.added} accès ajouté(s)${r.already_there ? ` • ${r.already_there} déjà présent(s)` : ''}${r.completed ? ` • ${r.completed} complété(s) par leur code à deux facteurs` : ''}${r.ignored ? ` • ${r.ignored} ligne(s) sans mot de passe ignorée(s)` : ''}`);
      renderVault('');
    };
    const bkForm = pane.querySelector('#vBkForm') as HTMLElement;
    const bk1 = pane.querySelector('#vBkPass') as HTMLInputElement;
    const bk2 = pane.querySelector('#vBkPass2') as HTMLInputElement;
    const bkGo = pane.querySelector('#vBkGo') as HTMLButtonElement;
    let bkMode: 'exp' | 'imp' = 'exp';
    const openBk = (mode: 'exp' | 'imp') => {
      bkMode = mode;
      bkForm.style.display = 'block';
      bk2.style.display = mode === 'exp' ? '' : 'none';
      bkGo.textContent = mode === 'exp' ? 'Enregistrer la sauvegarde…' : 'Choisir la sauvegarde…';
      bk1.value = bk2.value = '';
      bk1.focus();
    };
    pane.querySelector('#vExp')?.addEventListener('click', () => openBk('exp'));
    pane.querySelector('#vImp')?.addEventListener('click', () => openBk('imp'));
    bkGo.addEventListener('click', async () => {
      const filter = [{ name: 'Coffre Toolityy chiffré', extensions: ['t365enc'] }];
      if (bkMode === 'exp' && bk1.value.length < 8) return showToast('Choisissez un mot de passe d’au moins 8 caractères.');
      if (bkMode === 'exp' && bk1.value !== bk2.value) return showToast('Les deux mots de passe sont différents.');
      if (!bk1.value) return showToast('Entrez le mot de passe de la sauvegarde.');
      bkGo.disabled = true;
      try {
        if (bkMode === 'exp') {
          const out = await rustApi.saveFilePath(`Coffre-Toolityy-${new Date().toISOString().slice(0, 10)}.t365enc`, filter);
          if (!out) return;
          const n = await rustApi.vaultExport(out, bk1.value);
          showToast(`Sauvegarde chiffrée enregistrée (${n} accès).`);
          bkForm.style.display = 'none';
        } else {
          const p = await rustApi.pickFile(filter);
          if (p[0]) importDone(await rustApi.vaultImportBackup(p[0], bk1.value));
        }
      } catch (e) { vaultError(e); } finally { bkGo.disabled = false; }
    });
    pane.querySelector('#vCsv')?.addEventListener('click', async () => {
      const p = await rustApi.pickFile([{ name: 'Mots de passe exportés', extensions: ['csv'] }]);
      if (!p[0]) return;
      try {
        importDone(await rustApi.vaultImportCsv(p[0]));
        if (await confirm(`Ce fichier contient vos mots de passe en clair :\n${p[0]}\n\nLe mettre à la Corbeille maintenant ? Pensez ensuite à la vider.`)) await trashFile(p[0]);
      } catch (e) { vaultError(e); }
    });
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
          <input class="t-input" id="crPass2" type="password" placeholder="Répéter le mot de passe (pour verrouiller)" />
          <p class="t-muted" style="margin:0;font-size:0.78rem;">⚠️ Un mot de passe oublié ne peut pas être retrouvé : le fichier protégé serait perdu.</p>
          <div class="t-row">
            <button type="button" class="t-btn t-btn-primary" id="crEnc">🔒 Verrouiller ce fichier</button>
            <button type="button" class="t-btn" id="crDec">🔓 Déverrouiller ce fichier</button>
          </div>
          <div id="crSt" class="t-muted"></div>
        </div>
      </div>
    `;
    const busy = (on: boolean, msg?: string) => {
      ['#crEnc', '#crDec', '#crPick'].forEach((x) => { (pane.querySelector(x) as HTMLButtonElement).disabled = on; });
      if (msg) pane.querySelector('#crSt')!.textContent = msg;
    };
    pane.querySelector('#crPick')?.addEventListener('click', async () => {
      const p = await rustApi.pickFile();
      if (p[0]) { cryptoFile = p[0]; (pane.querySelector('#crFile') as HTMLInputElement).value = cryptoFile; }
    });
    pane.querySelector('#crEye')?.addEventListener('click', () => {
      const inp = pane.querySelector('#crPass') as HTMLInputElement;
      inp.type = inp.type === 'password' ? 'text' : 'password';
      (pane.querySelector('#crPass2') as HTMLInputElement).type = inp.type;
    });
    pane.querySelector('#crEnc')?.addEventListener('click', async () => {
      const f = (pane.querySelector('#crFile') as HTMLInputElement).value;
      const pw = (pane.querySelector('#crPass') as HTMLInputElement).value;
      if (!f || pw.length < 8) return showToast('Choisissez un fichier et un mot de passe d’au moins 8 caractères.');
      if (pw !== (pane.querySelector('#crPass2') as HTMLInputElement).value) return showToast('Les deux mots de passe sont différents.');
      const out = await rustApi.saveFilePath(`${f}.t365enc`, [{ name: 'Fichier protégé Toolityy', extensions: ['t365enc'] }]);
      if (!out) return;
      busy(true, '⏳ Protection et vérification en cours…');
      try {
        const sz = await rustApi.encryptDiskFile(f, out, pw);
        pane.querySelector('#crSt')!.innerHTML = `✅ Fichier verrouillé, relu et vérifié (${fmtBytes(sz)}).<br>⚠️ L’original, lui, n’est pas protégé et se trouve toujours ici : ${esc(f)}<br><button type="button" class="t-btn t-btn-sm" id="crTrash" style="margin-top:6px;">🗑 Mettre l’original à la Corbeille</button>`;
        pane.querySelector('#crTrash')?.addEventListener('click', async (ev) => {
          const b = ev.currentTarget as HTMLButtonElement;
          b.disabled = true;
          try { const how = await trashFile(f); if (how) b.textContent = how === 'bin' ? 'Original à la Corbeille : videz-la pour qu’il ne soit plus lisible.' : 'Original supprimé.'; else b.disabled = false; }
          catch (e) { b.disabled = false; showToast('Erreur : ' + String(e)); }
        });
        showToast('Fichier protégé avec succès !');
      } catch (e) { pane.querySelector('#crSt')!.textContent = '❌ ' + String(e); } finally { busy(false); }
    });
    pane.querySelector('#crDec')?.addEventListener('click', async () => {
      const f = (pane.querySelector('#crFile') as HTMLInputElement).value;
      const pw = (pane.querySelector('#crPass') as HTMLInputElement).value;
      if (!f || !pw) return showToast('Sélectionnez le fichier protégé et entrez votre mot de passe.');
      const out = await rustApi.saveFilePath(f.replace(/\.t365enc$/i, ''));
      if (!out) return;
      busy(true, '⏳ Déverrouillage en cours…');
      try {
        const sz = await rustApi.decryptDiskFile(f, out, pw);
        pane.querySelector('#crSt')!.textContent = `✅ Fichier déverrouillé (${fmtBytes(sz)}).`;
        showToast('Fichier restauré avec succès !');
      } catch (e) { pane.querySelector('#crSt')!.textContent = '❌ ' + String(e); } finally { busy(false); }
    });
  }

  let dupLastCleanedBanner = '';

  /** Trashes the copies of the given groups and keeps in the list whatever could not be removed. */
  async function cleanDupGroups(indexes: number[]) {
    if (!dupResult) return;
    const groups = indexes.map((i) => dupResult!.groups[i]).filter((g) => g && g.files.length > 1);
    const report = await rustApi.trashDuplicates(groups.map((g) => ({ keep: g.files[0].path, remove: g.files.slice(1).map((f) => f.path) })));
    const noBin = new Set(report.no_bin || []);
    let erased = 0;
    if (noBin.size && await confirm(`SUPPRESSION DÉFINITIVE\n\n${noBin.size} copie(s) sont sur un disque sans Corbeille (clé USB, réseau) ou trop grosses pour elle. Vous ne pourrez pas les récupérer :\n${[...noBin].slice(0, 5).join('\n')}${noBin.size > 5 ? '\n…' : ''}\n\nLes supprimer quand même ? L’original de chaque groupe est gardé.`)) {
      const more = await rustApi.trashDuplicates(groups.map((g) => ({ keep: g.files[0].path, remove: g.files.slice(1).map((f) => f.path).filter((p) => noBin.has(p)) })).filter((g) => g.remove.length), true);
      erased = more.trashed.length;
      report.trashed.push(...more.trashed);
      report.errors.push(...more.errors);
    } else noBin.forEach((path) => report.errors.push({ path, error: 'pas de Corbeille sur ce disque' }));
    const done = new Set(report.trashed);
    const bytes = groups.reduce((n, g) => n + g.files.filter((f) => done.has(f.path)).reduce((m, f) => m + (f.size ?? g.size), 0), 0);
    removeTrashedFromDupResult(dupResult, done);
    dupLastCleanedBanner = `${done.size} copie(s) retirée(s) (${fmtBytes(bytes)})${done.size > erased ? `, dont ${done.size - erased} à la Corbeille : la place sera libérée quand vous la viderez` : ''}${erased ? `, ${erased} supprimée(s) définitivement` : ''}. Les originaux sont conservés.`
      + (report.errors.length ? ` ⚠️ ${report.errors.length} copie(s) non supprimée(s), toujours dans la liste : ${report.errors[0].error}` : '');
    showToast(report.errors.length ? `${done.size} copie(s) supprimée(s), ${report.errors.length} en échec.` : `${done.size} copie(s) supprimée(s).`);
    renderDups();
  }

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
      const btn = pane.querySelector('#dupBtn') as HTMLButtonElement;
      btn.disabled = true;
      pane.querySelector('#dupOut')!.textContent = '⏳ Recherche des doublons en cours…';
      dupResult = null;
      try {
        dupResult = await rustApi.scanDuplicates(dir, rec);
        renderDups();
      } catch (e) {
        btn.disabled = false;
        pane.querySelector('#dupOut')!.textContent = '⚠️ ' + String(e);
      }
    });

    // Global 1-click: Delete ALL duplicates across ALL groups while keeping [Original] (index 0)
    pane.querySelector<HTMLButtonElement>('#dupCleanAllBtn')?.addEventListener('click', async (ev) => {
      if (!dupResult) return;
      const btn = ev.currentTarget as HTMLButtonElement;
      const toDelete = collectDuplicatesKeepingOriginal(dupResult);
      if (!toDelete.length) return;
      const savedBytes = dupResult.reclaimableBytes;
      const keptCount = dupResult.groups.length;
      if (!await confirm(`Supprimer les ${toDelete.length} fichier(s) en double (${fmtBytes(savedBytes)}) vers la Corbeille ?\n\n✅ L'original [🟢 Original] de chaque groupe (${keptCount} fichier(s)) sera conservé intact.`)) {
        return;
      }
      btn.disabled = true;
      btn.textContent = `⏳ Nettoyage de ${toDelete.length} doublon(s)…`;
      try {
        await cleanDupGroups(dupResult.groups.map((_, i) => i));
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
      if (!await confirm(`Envoyer les ${toDelete.length} copie(s) de ce groupe (${fmtBytes(groupSaved)}) dans la Corbeille en gardant :\n🟢 ${g.files[0].path} ?`)) {
        return;
      }
      b.disabled = true;
      try {
        await cleanDupGroups([gi]);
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
      if (!await confirm(msg)) return;
      b.disabled = true;
      try {
        const how = await trashFile(p);
        if (!how) { b.disabled = false; return; }
        if (dupResult) removeTrashedFromDupResult(dupResult, new Set([p]));
        showToast(how === 'bin' ? 'Fichier envoyé dans la Corbeille.' : 'Fichier supprimé définitivement.');
        renderDups();
      } catch (e) {
        b.disabled = false;
        showToast('Erreur : ' + String(e));
      }
    }));
  }

  function renderDupHtml(r: DupScanResult): string {
    const notes = [
      r.truncated ? `⚠️ Analyse partielle : arrêt après ${r.scannedFiles.toLocaleString('fr-FR')} fichiers. Choisissez un dossier plus petit pour tout voir.` : '',
      r.cloudOnlyFiles ? `☁️ ${r.cloudOnlyFiles} fichier(s) présents seulement en ligne non comparés, pour ne pas les télécharger.` : '',
      r.skippedFolders ? `🛡️ ${r.skippedFolders} dossier(s) de programmes ignorés : les fichiers identiques y sont normaux.` : '',
      r.groups.length > 250 ? `Les 250 plus gros groupes sont affichés, sur ${r.groups.length}. « Supprimer tous les doublons » agit sur tous les groupes.` : ''
    ].filter(Boolean).map((n) => `<p class="t-muted" style="margin:0 0 8px;font-size:0.8rem;">${n}</p>`).join('');
    if (!r.groups.length) return `<p style="color:var(--t-ok);font-weight:700;">✅ Aucun fichier en double (${r.scannedFiles} fichiers vérifiés).</p>${notes}`;
    const totalDupCount = r.groups.reduce((acc, g) => acc + Math.max(0, g.files.length - 1), 0);
    return `${notes}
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

  let renameUndo: { from: string; to: string }[] = [];
  let renameNote = '';

  async function loadRenameFiles() {
    try {
      const list = await rustApi.listFolderRename(renameFolder, '');
      renameSkip.clear();
      // IMG_2 before IMG_10, so that automatic numbers follow the order people see.
      renameFiles = list.sort((a, b) => a.name.localeCompare(b.name, 'fr', { numeric: true }));
      renameNote = '';
    } catch (e) {
      renameFiles = [];
      renameNote = '⚠️ Dossier illisible : ' + String(e);
    }
  }

  async function applyRename(list: { from: string; to: string }[], undoing: boolean) {
    const res = await rustApi.executeRename(list);
    const done = list.filter((_, i) => res[i]?.ok);
    const failed = list.map((x, i) => ({ x, r: res[i] })).filter(({ r }) => !r?.ok);
    renameUndo = undoing ? [] : done.map(({ from, to }) => ({ from: to, to: from }));
    await loadRenameFiles();
    const base = (p: string) => p.split(/[\\/]/).pop() || p;
    renameNote = `${undoing ? '↩ Noms rétablis' : '✅ Renommés'} : ${done.length} sur ${list.length}.`
      + failed.slice(0, 10).map(({ x, r }) => `\n❌ ${base(x.from)} : ${r?.error || 'échec'}`).join('')
      + (failed.length > 10 ? `\n… et ${failed.length - 10} autre(s) échec(s).` : '');
    showToast(failed.length ? `${done.length} fichier(s) renommé(s), ${failed.length} en échec.` : `${done.length} fichier(s) renommé(s).`);
    renderRename();
  }

  function renderRename() {
    const pane = $('#tbPane-rename');
    pane.innerHTML = `
      <div class="t-card">
        <div class="t-between" style="margin-bottom:10px;">
          <h3 style="margin:0;">🏷️ Renommer plusieurs fichiers en une fois</h3>
          <button type="button" class="t-btn t-btn-primary" id="rnPick">📂 Choisir un dossier</button>
        </div>
        <div class="t-muted" style="margin-bottom:10px;">Décochez les fichiers à laisser tels quels. Les fichiers cachés et système ne sont jamais proposés.<br>${renameFolder ? 'Dossier choisi : ' + esc(renameFolder) : 'Aucun dossier sélectionné.'}</div>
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
        ${renameNote ? `<div style="white-space:pre-wrap;font-size:0.82rem;margin-bottom:10px;">${esc(renameNote)}</div>` : ''}
        ${renameUndo.length ? `<button type="button" class="t-btn t-btn-sm" id="rnUndo" style="margin-bottom:10px;">↩ Annuler le dernier renommage (${renameUndo.length})</button>` : ''}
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
      ops = renameFiles.filter((f) => !renameSkip.has(f.path)).map((f, i) => {
        const dot = f.name.lastIndexOf('.');
        let stem = dot > 0 ? f.name.slice(0, dot) : f.name;
        const ext = dot > 0 ? f.name.slice(dot) : '';
        if (fnd) stem = stem.split(fnd).join(rep);
        const nn = (num ? `${pre}${String(i + 1).padStart(3, '0')}_${stem}${suf}` : `${pre}${stem}${suf}`) + ext;
        const dir = f.path.slice(0, f.path.length - f.name.length);
        return { from: f.path, to: dir + nn, o: f.name, n: nn };
      });
      const next = new Map(ops.map((x) => [x.from, x.n]));
      const host = pane.querySelector('#rnPrev') as HTMLElement;
      const top = host.scrollTop;
      host.innerHTML = !renameFiles.length
        ? '<div style="padding:12px;" class="t-muted">Choisissez un dossier pour voir l’aperçu avant renommage.</div>'
        : `<div style="padding:6px 9px;"><label><input type="checkbox" id="rnAll" ${renameSkip.size ? '' : 'checked'} /> Tous (${ops.length} sur ${renameFiles.length} cochés)</label></div>
          <table style="width:100%;border-collapse:collapse;font-size:0.81rem;">${renameFiles.slice(0, 1000).map((f, i) => `<tr style="border-top:1px solid var(--t-border);"><td style="padding:5px 0 5px 9px;width:20px;"><input type="checkbox" data-rn="${i}" aria-label="Renommer ${esc(f.name)}" ${next.has(f.path) ? 'checked' : ''} /></td><td style="padding:5px 9px;">${esc(f.name)}</td><td style="padding:5px 9px;font-weight:700;color:var(--t-accent);">${next.has(f.path) ? esc(next.get(f.path)!) : '<span class="t-muted">inchangé</span>'}</td></tr>`).join('')}</table>${renameFiles.length > 1000 ? `<div style="padding:8px 9px;" class="t-muted">… et ${renameFiles.length - 1000} autre(s) fichier(s) non affiché(s), renommés eux aussi s’ils sont cochés.</div>` : ''}`;
      host.scrollTop = top;
      host.querySelector('#rnAll')?.addEventListener('change', (e) => {
        renameSkip.clear();
        if (!(e.target as HTMLInputElement).checked) renameFiles.forEach((f) => renameSkip.add(f.path));
        upd();
      });
      host.querySelectorAll<HTMLInputElement>('[data-rn]').forEach((c) => c.addEventListener('change', () => {
        const p = renameFiles[Number(c.dataset.rn)].path;
        if (c.checked) renameSkip.delete(p); else renameSkip.add(p);
        upd();
      }));
    }    pane.querySelector('#rnPick')?.addEventListener('click', async () => {
      const d = await rustApi.pickFolder();
      if (!d) return;
      renameFolder = d;
      renameUndo = [];
      await loadRenameFiles();
      renderRename();
    });
    ['#rnPre', '#rnSuf', '#rnFnd', '#rnRep', '#rnNum'].forEach((s) => pane.querySelector(s)?.addEventListener('input', upd));
    pane.querySelector('#rnGo')?.addEventListener('click', async () => {
      const ch = ops.filter((x) => x.from !== x.to);
      if (!ch.length || !await confirm(`Renommer ${ch.length} fichier(s) ?`)) return;
      try { await applyRename(ch.map(({ from, to }) => ({ from, to })), false); } catch (e) { showToast('Erreur : ' + String(e)); }
    });
    pane.querySelector('#rnUndo')?.addEventListener('click', async () => {
      try { await applyRename(renameUndo, true); } catch (e) { showToast('Erreur : ' + String(e)); }
    });
    upd();
  }

  function renderHash() {
    const pane = $('#tbPane-hash');
    pane.innerHTML = `
      <div class="t-card" style="max-width:820px;">
        <h3 style="margin:0 0 8px;">🔎 Vérifier l’authenticité d’un fichier</h3>
        <p class="t-muted" style="margin:0 0 12px;">Permet de vérifier qu’un fichier téléchargé n’a pas été modifié en comparant son empreinte numérique avec celle publiée par l’éditeur, sur son site officiel.</p>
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
      const typed = (pane.querySelector('#hsExp') as HTMLInputElement).value.trim();
      const exp = extractChecksum(typed);
      const matched = exp ? Object.entries(last.hashes).find(([, v]) => v === exp)?.[0] : null;
      pane.querySelector('#hsOut')!.innerHTML = `
        <div style="margin-bottom:8px;"><strong>${esc(last.name)}</strong> (${fmtBytes(last.size)})
          ${!typed ? '' : !exp ? '<strong style="color:var(--t-danger);margin-left:8px;">⚠️ Code non reconnu : collez un code MD5, SHA-1, SHA-256 ou SHA-512 complet.</strong>'
            : !matched ? '<strong style="color:var(--t-danger);margin-left:8px;">❌ CODE DIFFÉRENT : ne l’ouvrez pas, téléchargez-le de nouveau.</strong>'
            : matched === 'md5' || matched === 'sha1' ? `<strong style="color:#d97706;margin-left:8px;">🟠 Code identique (${matched.toUpperCase()}) : téléchargement complet, mais ce type de code peut être imité.</strong>`
            : `<strong style="color:var(--t-ok);margin-left:8px;">✅ Fichier identique à celui de ce code (${matched.toUpperCase()})</strong>`}
        </div>
        ${['sha256', 'sha512', 'sha1', 'md5'].filter((a) => last!.hashes[a]).map((a) => [a, last!.hashes[a]]).map(([a, v]) => `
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
      last = null;
      try {
        last = await rustApi.hashDiskFile(p[0]);
        show();
      } catch (e) {
        pane.querySelector('#hsOut')!.textContent = '❌ Lecture impossible : ' + String(e);
      }
    });
    pane.querySelector('#hsExp')?.addEventListener('input', show);
  }

  async function runDiskScan(dir: string) {
    if (diskScanning) return;
    diskScanning = true;
    renderDiskRadar();
    const poll = window.setInterval(() => {
      rustApi.spaceProgress().then(([files, bytes]) => {
        const el = root.querySelector('#dkProg');
        if (el) el.textContent = `${files.toLocaleString('fr-FR')} fichiers • ${fmtBytes(bytes)}`;
      }).catch(() => {});
    }, 400);
    try {
      diskReport = await rustApi.analyzeDiskSpace(dir);
    } catch (e) {
      showToast(String(e).includes('ANALYSE_ANNULEE') ? 'Analyse annulée.' : 'Erreur d’analyse : ' + String(e));
    } finally {
      window.clearInterval(poll);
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
        ${diskScanning ? '<div style="padding:28px;text-align:center;" class="t-muted">⏳ Analyse en cours des fichiers et sous-dossiers…<div id="dkProg" style="margin:8px 0;"></div><button type="button" class="t-btn t-btn-sm" id="dkStop">⏹ Annuler</button></div>' : !diskReport ? `
          <div class="mu-card-box t-muted" style="padding:24px;text-align:center;">
            Cliquez sur <strong>📂 Analyser un dossier…</strong> (Téléchargements, Vidéos, Disque D:\\) pour repérer les dossiers et fichiers les plus lourds.
          </div>
        ` : `
          <div style="padding:10px 14px;border-radius:10px;background:var(--t-surface-2);border:1px solid var(--t-border);margin-bottom:14px;" class="t-between">
            <div>
              ${parentFolder(diskReport.folderPath) ? '<button type="button" class="t-btn t-btn-sm" id="dkUp" title="Analyser le dossier parent">⬆ Dossier parent</button>' : ''}
              <strong>📁 ${esc(diskReport.folderPath)}</strong>
              <span class="t-muted" style="margin-left:8px;">${diskReport.fileCount.toLocaleString('fr-FR')} fichiers • ${diskReport.dirCount.toLocaleString('fr-FR')} dossiers • ${diskReport.elapsedMs} ms${diskReport.unreadable ? ` • ⚠️ ${diskReport.unreadable} élément(s) illisible(s) : total minimum` : ''}</span>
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
    if (diskScanning) pane.querySelectorAll<HTMLButtonElement>('#dkPickBtn, #dkDocsBtn').forEach((b) => { b.disabled = true; });
    pane.querySelector('#dkStop')?.addEventListener('click', () => { void rustApi.spaceCancel(); });
    pane.querySelector('#dkUp')?.addEventListener('click', () => { const up = diskReport && parentFolder(diskReport.folderPath); if (up) void runDiskScan(up); });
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
        if (!p || !await confirm(`Envoyer ce fichier dans la Corbeille Windows ?\n${p}`)) return;
        let how: 'bin' | 'erased' | null;
        try {
          how = await trashFile(p);
          if (!how) return;
        } catch (e) {
          return showToast('Erreur : ' + String(e));
        }
        showToast(how === 'bin' ? 'Fichier envoyé dans la Corbeille.' : 'Fichier supprimé définitivement.');
        if (diskReport) removeFromDiskReport(diskReport, p);
        renderDiskRadar();
      })
    );
  }

  function renderShredder() {
    const pane = $('#tbPane-shred');
    // A running job must survive a change of tab.
    if (shredding) return;
    pane.innerHTML = `
      <div class="t-card" style="max-width:780px;border:1.5px solid rgba(220,38,38,0.35);">
        <h3 style="margin:0 0 6px;color:var(--t-danger);">🔥 Broyeur de fichiers (effacement 3 passes)</h3>
        <p class="t-muted" style="margin:0 0 8px;line-height:1.5;">
          Une suppression classique laisse le fichier récupérable. Le broyeur réécrit <strong>3 fois</strong> son contenu avant de le supprimer, sans passer par la Corbeille.
        </p>
        <p style="margin:0 0 12px;line-height:1.5;font-size:0.82rem;padding:8px 11px;border-radius:8px;background:rgba(217,119,6,0.13);border:1px solid rgba(217,119,6,0.32);">
          <strong>Efficace sur un disque dur classique. Non garanti sur un SSD ou une clé USB</strong> : ces supports écrivent ailleurs que sur l’ancienne copie. Pour eux, chiffrez le disque (BitLocker). Les copies en ligne, les sauvegardes et les versions précédentes de Windows ne sont pas effacées non plus.
        </p>
        <div style="display:flex;flex-direction:column;gap:12px;">
          <div class="t-row">
            <button type="button" class="t-btn" id="shPick">📄 Ajouter des fichiers</button>
            <button type="button" class="t-btn" id="shPickDir">📂 Ajouter un dossier entier</button>
            <button type="button" class="t-btn t-btn-sm" id="shClear">Vider la liste</button>
          </div>
          <div id="shList" style="max-height:200px;overflow-y:auto;font-size:0.8rem;"></div>
          <label style="display:flex;align-items:center;gap:8px;font-size:0.84rem;color:var(--t-danger);font-weight:600;cursor:pointer;">
            <input type="checkbox" id="shAck" />
            Je comprends que ces éléments seront supprimés sans passer par la Corbeille et que je ne pourrai pas les récupérer.
          </label>
          <div class="t-row">
            <button type="button" class="t-btn t-btn-danger" id="shGo" disabled>🔥 Broyer définitivement (3 passes)</button>
          </div>
          <div id="shSt" class="t-muted" style="white-space:pre-wrap;"></div>
        </div>
      </div>
    `;
    const ack = pane.querySelector('#shAck') as HTMLInputElement;
    const go = pane.querySelector('#shGo') as HTMLButtonElement;
    const status = pane.querySelector('#shSt') as HTMLElement;
    const sync = () => {
      go.disabled = shredding || !ack.checked || !shredList.length;
      pane.querySelectorAll<HTMLButtonElement>('#shPick, #shPickDir, #shClear').forEach((b) => { b.disabled = shredding; });
      pane.querySelector('#shList')!.innerHTML = shredList.length
        ? shredList.map((x) => `<div style="padding:3px 0;border-bottom:1px solid var(--t-border);">${x.dir ? '📂 <strong>Dossier entier</strong> ' : '📄 '}${esc(x.path)}</div>`).join('')
        : '<span class="t-muted">Aucun élément choisi.</span>';
    };
    const add = (paths: string[], dir: boolean) => {
      for (const path of paths) if (!shredList.some((x) => x.path === path)) shredList.push({ path, dir });
      ack.checked = false;
      sync();
    };
    ack.addEventListener('change', sync);
    pane.querySelector('#shPick')?.addEventListener('click', async () => add(await rustApi.pickFile(undefined, true), false));
    pane.querySelector('#shPickDir')?.addEventListener('click', async () => { const d = await rustApi.pickFolder(); if (d) add([d], true); });
    pane.querySelector('#shClear')?.addEventListener('click', () => { shredList = []; ack.checked = false; sync(); });
    go.addEventListener('click', async () => {
      if (shredding || !shredList.length || !ack.checked) return;
      const names = shredList.slice(0, 8).map((x) => `${x.dir ? 'DOSSIER ENTIER ' : ''}${x.path}`).join('\n');
      if (!await confirm(`DERNIÈRE CONFIRMATION : détruire ces ${shredList.length} élément(s) ?\n\n${names}${shredList.length > 8 ? '\n…' : ''}`)) return;
      shredding = true;
      sync();
      let files = 0;
      const errors: string[] = [];
      const left: typeof shredList = [];
      for (const [i, x] of shredList.entries()) {
        status.textContent = `⏳ Effacement ${i + 1} / ${shredList.length} : ${x.path}`;
        try {
          if (x.dir) {
            const r = await rustApi.shredFolderSecure(x.path);
            files += r.files;
            if (r.errors.length) { left.push(x); r.errors.forEach((e) => errors.push(`${e.path} : ${e.error}`)); }
          } else {
            await rustApi.shredFileSecure(x.path);
            files++;
          }
        } catch (e) {
          left.push(x);
          errors.push(`${x.path} : ${String(e)}`);
        }
      }
      shredList = left;
      shredding = false;
      ack.checked = false;
      status.textContent = `${files} fichier(s) broyé(s).` + (errors.length ? `\n❌ ${errors.length} échec(s) :\n${errors.slice(0, 10).join('\n')}` : '');
      showToast(errors.length ? `${files} fichier(s) broyé(s), ${errors.length} en échec.` : `${files} fichier(s) broyé(s).`);
      sync();
    });
    sync();
  }

  async function renderClip() {
    try { clip = (await rustApi.clipState()) || clip; } catch (e) { showToast(String(e)); }
    if (activeTab === 'clip') paintClip();
  }

  function paintClip() {
    const pane = $('#tbPane-clip');
    const scroll = pane.querySelector('#clList')?.scrollTop ?? 0;
    pane.innerHTML = `
      <div class="t-card">
        <div class="t-between" style="margin-bottom:10px;">
          <div>
            <h3 style="margin:0 0 4px;">📋 Historique des textes copiés (${clip.items.length})</h3>
            <p class="t-muted" style="margin:0;">Tout texte copié est gardé ici tant que Toolityy est ouvert, même sur un autre écran : les 50 derniers, plus ceux que vous gardez. Ce qui vient du coffre ou d’un gestionnaire de mots de passe n’y entre pas. L’historique est chiffré sur ce PC.</p>
          </div>
          <button type="button" class="t-btn t-btn-sm t-btn-danger" id="clClr">🧹 Nettoyer</button>
        </div>
        <label style="display:flex;gap:8px;align-items:center;margin-bottom:10px;font-weight:600;"><input type="checkbox" id="clOn" ${clip.recording ? 'checked' : ''} /> ${clip.recording ? '🟢 Enregistrement actif' : '⚪ Enregistrement arrêté : rien de nouveau n’est gardé'}</label>
        <div id="clList" style="display:flex;flex-direction:column;gap:8px;max-height:460px;overflow-y:auto;">
          ${!clip.items.length ? '<p class="t-muted">Copiez un texte (Ctrl+C) et il apparaîtra automatiquement ici.</p>' : clip.items.map((it) => {
            const long = it.text.length > 400 || it.text.split('\n').length > 5, open = clipOpened.has(it.id);
            return `
            <div style="border:1px solid ${it.pinned ? 'var(--t-accent)' : 'var(--t-border)'};border-radius:9px;padding:9px 12px;background:var(--t-surface-2);">
              <div class="t-between" style="margin-bottom:4px;">
                <span class="t-muted" style="font-size:0.75rem;">${it.pinned ? '📌 Épinglé • ' : ''}${new Date(it.at).toLocaleString('fr-FR')}</span>
                <div class="t-row">
                  <button type="button" class="t-btn t-btn-sm t-btn-danger" data-cp-d="${esc(it.id)}" title="Effacer ce texte">🗑</button>
                  <button type="button" class="t-btn t-btn-sm" data-cp-p="${esc(it.id)}">${it.pinned ? 'Détacher' : '📌 Garder'}</button>
                  <button type="button" class="t-btn t-btn-sm t-btn-primary" data-cp-c="${esc(it.id)}">📋 Recopier</button>
                </div>
              </div>
              <pre style="margin:0;white-space:pre-wrap;font-family:inherit;font-size:0.83rem;${long && !open ? 'max-height:95px;overflow:hidden;' : ''}">${esc(open ? it.text : it.text.slice(0, 2000))}</pre>
              ${long ? `<button type="button" class="t-btn t-btn-sm" data-cp-o="${esc(it.id)}" style="margin-top:5px;">${open ? 'Réduire' : 'Afficher tout'}</button>` : ''}
              ${it.fullLength ? `<div style="font-size:0.76rem;margin-top:5px;color:#d97706;">✂️ Texte coupé : seuls les ${it.text.length.toLocaleString('fr-FR')} premiers caractères sur ${it.fullLength.toLocaleString('fr-FR')} sont gardés.</div>` : ''}
            </div>`;
          }).join('')}
        </div>
      </div>
    `;
    pane.querySelector('#clList')!.scrollTop = scroll;
    const change = async (action: 'pin' | 'unpin' | 'delete' | 'clear', id?: string) => {
      try { clip = await rustApi.clipChange(action, id); paintClip(); } catch (e) { showToast(String(e)); }
    };
    pane.querySelector('#clOn')?.addEventListener('change', async (e) => {
      const on = (e.target as HTMLInputElement).checked;
      try { await rustApi.clipSetRecording(on); clip = { ...clip, recording: on }; } catch (err) { showToast(String(err)); }
      paintClip();
    });
    pane.querySelector('#clClr')?.addEventListener('click', () => void change('clear'));
    pane.querySelectorAll<HTMLButtonElement>('[data-cp-d]').forEach((b) => b.addEventListener('click', () => void change('delete', b.dataset.cpD)));
    pane.querySelectorAll<HTMLButtonElement>('[data-cp-p]').forEach((b) => b.addEventListener('click', () => void change(clip.items.find((x) => x.id === b.dataset.cpP)?.pinned ? 'unpin' : 'pin', b.dataset.cpP)));
    pane.querySelectorAll<HTMLButtonElement>('[data-cp-o]').forEach((b) => b.addEventListener('click', () => {
      const id = b.dataset.cpO!;
      if (!clipOpened.delete(id)) clipOpened.add(id);
      paintClip();
    }));
    pane.querySelectorAll<HTMLButtonElement>('[data-cp-c]').forEach((b) => b.addEventListener('click', () => {
      const it = clip.items.find((x) => x.id === b.dataset.cpC);
      if (it) { rustApi.copyText(it.text); showToast(it.fullLength ? 'Texte recopié, sans la partie coupée.' : 'Texte recopié !'); }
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
        return ssid ? `WIFI:T:${sec};S:${ssid};${sec === 'nopass' ? '' : `P:${pass};`};` : '';
      }
      if (qrMode === 'vcard') {
        const n = pane.querySelector<HTMLInputElement>('#qrVcName')?.value.trim() || '';
        const tel = pane.querySelector<HTMLInputElement>('#qrVcPhone')?.value.trim() || '';
        const em = pane.querySelector<HTMLInputElement>('#qrVcEmail')?.value.trim() || '';
        return n || tel || em ? buildVCard(n, tel, em) : '';
      }
      return pane.querySelector<HTMLTextAreaElement>('#qrTextInp')?.value.trim() || '';
    };
    let qrProblem = '';

    const buildQrMatrix = () => {
      const payload = getQrPayload();
      const fg = pane.querySelector<HTMLInputElement>('#qrFgCol')?.value || '#1c1917';
      const bg = pane.querySelector<HTMLInputElement>('#qrBgCol')?.value || '#ffffff';
      const qrFactory = qrGenerator();
      qrProblem = !qrFactory ? 'Moteur QR indisponible.' : !payload ? 'Remplissez les champs pour créer le QR code.' : '';
      if (qrProblem) return null;
      const qr = qrFactory(0, 'M');
      try {
        qr.addData(payload, 'Byte');
        qr.make();
      } catch {
        qrProblem = 'Texte trop long pour un QR code (environ 2 300 caractères au maximum).';
        return null;
      }
      return { payload, fg, bg, qr, count: qr.getModuleCount() as number };
    };

    const drawQrOnCanvas = (targetCanvas: HTMLCanvasElement, sizePx: number) => {
      const matrix = buildQrMatrix();
      const bg = matrix?.bg || (pane.querySelector<HTMLInputElement>('#qrBgCol')?.value || '#ffffff');
      targetCanvas.width = sizePx;
      targetCanvas.height = sizePx;
      const ctx = targetCanvas.getContext('2d')!;
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, sizePx, sizePx);

      if (!matrix) {
        return null;
      }

      const count = matrix.count;
      // The standard asks for a blank margin of four modules.
      const pad = Math.ceil((sizePx * 4) / (count + 8));
      const inner = sizePx - pad * 2;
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
      if (note) note.textContent = info ? info.payload.slice(0, 140) + (info.payload.length > 140 ? '…' : '') : '⚠️ ' + qrProblem;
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
      if (!info) { showToast(qrProblem); return; }
      const blob = await new Promise<Blob | null>((res) => out.toBlob(res, 'image/png'));
      if (blob) await studioHelpers.downloadBlob(blob, `qrcode-toolityy-${sz}px.png`);
    });

    pane.querySelector('#qrDlSvgBtn')?.addEventListener('click', async () => {
      const sz = Number(pane.querySelector<HTMLSelectElement>('#qrSizeSel')?.value || 512);
      const matrix = buildQrMatrix();
      if (!matrix) { showToast(qrProblem); return; }
      const margin = 4;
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

  let tmLast: TaskManagerSnapshot | null = null;
  let tmSeq = 0;

  /** Slower than the rest: read apart, one at a time. */
  async function readGpus() {
    if (tmGpuBusy) return;
    tmGpuBusy = true;
    try { tmCachedGpus = (await rustApi.getGpus()) || []; } catch { tmCachedGpus = []; }
    tmGpuBusy = false;
    tmGpuState = 'done';
    if (activeTab === 'sysmon' && document.activeElement?.id !== 'tmSortSel') paintSysMon();
  }

  async function renderSysMon(fetchGpu = true) {
    const pane = $('#tbPane-sysmon');
    const seq = ++tmSeq;
    if (tmTimer) { window.clearTimeout(tmTimer); tmTimer = null; }
    if (!pane.innerHTML.trim()) {
      pane.innerHTML = '<div class="t-card" style="padding:22px;text-align:center;"><strong>📊 Chargement du Moniteur PC…</strong><p class="t-muted" style="margin:6px 0 0;">Lecture des capteurs CPU, RAM, disques et processus en cours…</p></div>';
    }
    try {
      const s = await rustApi.getTaskManager(false);
      if (seq !== tmSeq) return;
      tmLast = s;
      // About every twelve seconds while the page is on screen.
      if (fetchGpu || ++tmTicks % 4 === 0) void readGpus();
      tmCpuHist.push(Number.isFinite(Number(s?.cpuUsagePct)) ? Number(s.cpuUsagePct) : 0);
      if (tmCpuHist.length > 36) tmCpuHist.shift();
      tmRamHist.push(Number.isFinite(Number(s?.memPct)) ? Number(s.memPct) : 0);
      if (tmRamHist.length > 36) tmRamHist.shift();
      // Redrawing would close the list the user has just opened.
      if (document.activeElement?.id !== 'tmSortSel') paintSysMon();
    } catch (err) {
      if (seq !== tmSeq) return;
      pane.innerHTML = `<div class="t-card">Erreur moniteur : ${esc(String(err))}</div>`;
    }

    if (!tmPaused && activeTab === 'sysmon') {
      const nextDelay = tmCpuHist.length < 2 ? 650 : 3000;
      const tick = () => {
        if (activeTab !== 'sysmon' || tmPaused) return;
        // Off screen: keep the timer, skip the reading.
        if (root.classList.contains('active')) void renderSysMon(false);
        else tmTimer = window.setTimeout(tick, 3000);
      };
      tmTimer = window.setTimeout(tick, nextDelay);
    }
  }

  function paintSysMon() {
    const s = tmLast;
    if (!s) return;
    const pane = $('#tbPane-sysmon');
    const scroll = pane.querySelector('#tmScroll')?.scrollTop ?? 0;
    const search = pane.querySelector<HTMLInputElement>('#tmSearch');
    const caret = search && document.activeElement === search ? [search.selectionStart ?? 0, search.selectionEnd ?? 0] : null;
      const cpuPct = Number.isFinite(Number(s?.cpuUsagePct)) ? Number(s.cpuUsagePct) : 0;
      const memPct = Number.isFinite(Number(s?.memPct)) ? Number(s.memPct) : 0;
      const sDisks = Array.isArray(s?.disks) ? s.disks : [];
      const sProcs = Array.isArray(s?.processes) ? s.processes : [];
      const gpus = tmCachedGpus;

      let procs = sProcs.filter((p) => !tmQuery || (p.name || '').toLowerCase().includes(tmQuery.toLowerCase()) || String(p.pid).includes(tmQuery));
      if (tmSort === 'cpu') procs.sort((a, b) => (Number(b.cpu) || 0) - (Number(a.cpu) || 0));
      else if (tmSort === 'name') procs.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
      else procs.sort((a, b) => (Number(b.memoryBytes) || 0) - (Number(a.memoryBytes) || 0));

      const gpuCardHtml = gpus.length
        ? gpus.map((g) => `
            <div style="margin-bottom:6px;">
              <div class="t-between">
                <strong style="font-size:0.83rem;">🎮 ${esc(g.name)}</strong>
                <span style="font-weight:700;color:var(--t-accent);">${g.usagePct != null ? `${g.usagePct.toFixed(0)} %` : ''}${g.tempC != null ? ` • ${g.tempC}°C` : ''}</span>
              </div>
              ${g.usagePct != null ? `<div class="t-bar" style="margin:4px 0;"><div style="width:${Math.min(100, g.usagePct)}%;background:linear-gradient(90deg,#7c3aed,#ec4899);"></div></div>` : ''}
              <div class="t-muted" style="font-size:0.74rem;">
                ${g.vramUsedMb != null && g.vramTotalMb != null
                  ? `Mémoire vidéo : ${g.vramUsedMb} Mo / ${g.vramTotalMb} Mo`
                  : g.vramTotalMb != null ? `Mémoire vidéo : ${g.vramTotalMb} Mo` : 'Carte graphique détectée'}
              </div>
            </div>
          `).join('')
        : `<div class="t-muted">${tmGpuState === 'loading' ? 'Lecture de la carte graphique…' : 'Aucune carte graphique détectée'}</div>`;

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
              ${sDisks.map((d) => `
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
          <div id="tmScroll" style="max-height:360px;overflow-y:auto;border:1px solid var(--t-border);border-radius:9px;">
            ${procs.length > 200 ? `<div class="t-muted" style="padding:6px 10px;font-size:0.78rem;">Les 200 premiers sur ${procs.length} sont affichés : utilisez la recherche pour trouver les autres.</div>` : ''}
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
                ${procs.slice(0, 200).map((p) => `
                  <tr style="border-bottom:1px solid var(--t-border);">
                    <td style="padding:6px 10px;font-weight:600;">${esc(p.name)}</td>
                    <td style="padding:6px 10px;text-align:right;" class="t-mono t-muted">${p.pid}</td>
                    <td style="padding:6px 10px;text-align:right;color:${(Number(p.cpu) || 0) > 25 ? 'var(--t-danger)' : 'inherit'};font-weight:${(Number(p.cpu) || 0) > 10 ? '700' : '400'};">${(Number(p.cpu) || 0).toFixed(1)} %</td>
                    <td style="padding:6px 10px;text-align:right;" class="t-mono">${fmtBytes(p.memoryBytes)}</td>
                    <td style="padding:6px 10px;text-align:right;">
                      ${p.critical ? '<span class="t-muted" title="L’arrêter ferait planter l’ordinateur">🛡️ Système</span>' : `<button type="button" class="t-btn t-btn-sm t-btn-danger" data-kill-pid="${p.pid}" data-kill-name="${esc(p.name)}">⛔ Terminer</button>`}
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      `;

      const list = pane.querySelector('#tmScroll');
      if (list) list.scrollTop = scroll;
      if (caret) {
        const inp = pane.querySelector<HTMLInputElement>('#tmSearch');
        inp?.focus();
        inp?.setSelectionRange(caret[0], caret[1]);
      }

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
        paintSysMon();
      });
      pane.querySelector('#tmSortSel')?.addEventListener('change', (e) => { tmSort = (e.target as HTMLSelectElement).value as any; paintSysMon(); });
      pane.querySelector('#tmSortSel')?.addEventListener('blur', () => window.setTimeout(paintSysMon, 0));
      pane.querySelectorAll<HTMLButtonElement>('[data-kill-pid]').forEach((b) => {
        b.addEventListener('click', async () => {
          const pid = Number(b.dataset.killPid);
          const pname = b.dataset.killName || String(pid);
          if (!await confirm(`Voulez-vous vraiment arrêter « ${pname} » (PID ${pid}) ?\nTout travail non enregistré dans ce programme sera perdu.`)) return;
          try {
            await rustApi.killProcess(pid, pname);
            showToast(`Programme « ${pname} » arrêté.`);
            renderSysMon(false);
          } catch (err) {
            showToast('Impossible d’arrêter ce programme : ' + String(err));
          }
        });
      });
  }

  switchTab('sysmon');
  return {
    openTab: (tab, fp) => {
      if (fp && tab === 'crypto') cryptoFile = fp;
      switchTab(tab);
      if (fp && tab === 'exif') void rustApi.readFileDirect(fp).then((d) => {
        if (!d.base64) throw new Error('fichier trop volumineux (plus de 80 Mo).');
        const file = new File([Uint8Array.from(atob(d.base64), (c) => c.charCodeAt(0))], d.name);
        (window as any).__TOOLITYY_PHOTO__ = { tab, file, mode: 'edit' };
        window.dispatchEvent(new CustomEvent('toolityy:photo'));
      }).catch((e) => showToast('Ce fichier n’a pas pu être ouvert : ' + String(e?.message || e)));
    }
  };
}
