import { LanServerStatus, rustApi } from '../api/tauriBridge';
import { renderQrToElement } from '../utils/qr';

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m] || m));

interface SavedLanCfg {
  folders: string[];
  name: string;
  port: number;
}

export function mountMediaServerView(
  root: HTMLElement,
  opts: { showToast: (m: string) => void }
) {
  const { showToast } = opts;
  let cfg: SavedLanCfg = { folders: [], name: 'Toolityy Media Server', port: 8096 };
  let status: LanServerStatus | null = null;

  async function init() {
    const [saved, st] = await Promise.all([
      rustApi.storeGet<SavedLanCfg>('lan_media_cfg', cfg).catch(() => cfg),
      rustApi.lanMediaStatus().catch(() => null)
    ]);
    cfg = {
      folders: Array.isArray(saved?.folders) ? saved.folders : [],
      name: saved?.name || 'Toolityy Media Server',
      port: saved?.port || 8096
    };
    status = st;
    render();
  }

  async function saveCfg() {
    await rustApi.storeSet('lan_media_cfg', cfg).catch((e) => showToast('Réglages non enregistrés : ' + String(e)));
  }

  /** Keeps what was typed: every redraw rebuilds the fields. */
  function readFields() {
    const name = root.querySelector<HTMLInputElement>('#msName');
    const port = Number(root.querySelector<HTMLInputElement>('#msPort')?.value);
    if (name) cfg.name = name.value.trim() || 'Toolityy Media Server';
    if (Number.isInteger(port) && port >= 1 && port <= 65535) cfg.port = port;
  }

  /** Sends the folder list to a running server. */
  async function pushFolders(): Promise<boolean> {
    if (!status?.running) return true;
    try {
      status = await rustApi.lanMediaStart(cfg.folders, status.port, cfg.name);
      return true;
    } catch (e) {
      showToast('Le serveur n’a pas pris en compte ce changement : ' + String(e) + '. Arrêtez-le puis redémarrez-le.');
      return false;
    }
  }

  function render() {
    const running = Boolean(status?.running);
    root.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:16px;max-width:1040px;">
        <!-- HERO / STATUS -->
        <div class="t-card" style="border:2px solid ${running ? 'var(--t-ok)' : 'var(--t-border)'};">
          <div class="t-between" style="margin-bottom:10px;">
            <div>
              <h2 style="margin:0 0 4px;">📺 Serveur Média Maison (TV, Téléphone &amp; Réseau local)</h2>
              <p class="t-muted" style="margin:0;line-height:1.5;">
                Partagez vos dossiers de films, séries, musiques et photos sur votre Wi-Fi (façon Jellyfin / DLNA) — compatible <strong>Smart TV (Samsung, LG, Android TV), VLC, Kodi, Infuse, iPhone, Android et Xbox</strong>.
              </p>
            </div>
            <span class="t365-local-pill" style="${running ? 'color:#059669;border-color:#059669;' : 'color:var(--t-muted);background:var(--t-surface-2);border-color:var(--t-border);'}">
              ${running ? '🟢 EN LIGNE SUR VOTRE WI-FI' : '⚪ ARRÊTÉ'}
            </span>
          </div>

          <div class="t-row" style="gap:10px;margin-top:12px;">
            <div style="flex:1;min-width:200px;">
              <label class="t-label">Nom affiché sur votre TV (DLNA / UPnP)</label>
              <input class="t-input" id="msName" value="${esc(cfg.name)}" placeholder="Ex : Films du Salon" />
            </div>
            <div style="width:120px;">
              <label class="t-label">Port local</label>
              <input class="t-input" id="msPort" type="number" value="${cfg.port}" />
            </div>
            <div style="margin-top:18px;display:flex;gap:8px;">
              ${running
                ? `<button type="button" class="t-btn t-btn-primary" id="msRescanBtn">🔄 Actualiser</button>
                   <button type="button" class="t-btn t-btn-danger" id="msStopBtn">⏹ Arrêter le serveur</button>`
                : `<button type="button" class="t-btn t-btn-primary" id="msStartBtn">▶ Démarrer le serveur maison</button>`
              }
            </div>
          </div>
        </div>

        <div class="t-grid-2">
          <!-- LEFT: SHARED FOLDERS -->
          <div class="t-card" style="display:flex;flex-direction:column;gap:10px;">
            <div class="t-between">
              <h3 style="margin:0;">📁 Dossiers partagés (${cfg.folders.length})</h3>
              <button type="button" class="t-btn t-btn-primary t-btn-sm" id="msAddFolder">+ Ajouter un dossier</button>
            </div>
            <p class="t-muted" style="margin:0;font-size:0.82rem;">
              Sélectionnez vos dossiers de films, musiques ou photos. Seuls ces dossiers sont partagés, sur votre réseau local uniquement. Aucun mot de passe : tout appareil connecté à ce réseau peut les lire, n’activez pas le serveur sur un Wi-Fi public.
            </p>
            <div style="display:flex;flex-direction:column;gap:6px;">
              ${!cfg.folders.length
                ? '<div class="mu-card-box t-muted" style="text-align:center;padding:18px;">Aucun dossier choisi pour le moment.<br>Cliquez sur « + Ajouter un dossier ».</div>'
                : cfg.folders.map((f, idx) => `
                  <div class="mu-card-box t-between">
                    <span class="t-mono" style="font-size:0.78rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;" title="${esc(f)}">📂 ${esc(f)}</span>
                    <button type="button" class="t-btn t-btn-sm t-btn-danger" data-ms-rm="${idx}">✕</button>
                  </div>
                `).join('')
              }
            </div>
            ${status && running ? `
              <div class="t-row" style="margin-top:auto;padding-top:8px;border-top:1px solid var(--t-border);font-size:0.82rem;">
                <span>🎬 <strong>${status.videoCount}</strong> vidéos</span>
                <span>🎵 <strong>${status.audioCount}</strong> musiques</span>
                <span>🖼️ <strong>${status.photoCount}</strong> photos</span>
              </div>
            ` : ''}
          </div>

          <!-- RIGHT: CONNECTION ADDRESSES, QR CODE & TV GUIDE -->
          <div class="t-card" style="display:flex;flex-direction:column;gap:12px;">
            <h3 style="margin:0;">📡 Comment y accéder sur TV &amp; Téléphone</h3>
            ${!running || !status ? `
              <p class="t-muted" style="margin:0;line-height:1.55;">
                Ajoutez au moins un dossier à gauche puis cliquez sur <strong>▶ Démarrer le serveur maison</strong> pour obtenir l’adresse locale, le QR Code et activer la détection automatique DLNA sur votre TV.
              </p>
            ` : `
              <div class="t-row" style="align-items:flex-start;gap:14px;">
                <div id="msQrBox" style="background:#ffffff;padding:8px;border-radius:10px;border:1px solid var(--t-border);flex-shrink:0;"></div>
                <div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:8px;">
                  <div>
                    <div class="t-muted" style="font-size:0.74rem;">Interface Web (TV / Téléphone / Tablette / PC) :</div>
                    <div class="t-row" style="margin-top:3px;">
                      <code class="t-mono" style="font-weight:700;color:var(--t-accent);">${esc(status.webUrl)}</code>
                      <button type="button" class="t-btn t-btn-sm" id="msCopyWeb">📋 Copier</button>
                      <button type="button" class="t-btn t-btn-sm" id="msOpenWeb">🌐 Ouvrir</button>
                    </div>
                  </div>
                  <div>
                    <div class="t-muted" style="font-size:0.74rem;">Lien Playlist M3U (VLC TV, Kodi, Infuse, IPTV) :</div>
                    <div class="t-row" style="margin-top:3px;">
                      <code class="t-mono" style="font-size:0.74rem;">${esc(status.m3uUrl)}</code>
                      <button type="button" class="t-btn t-btn-sm" id="msCopyM3u">📋 Copier</button>
                    </div>
                  </div>
                </div>
              </div>
            `}

            <div class="mu-card-box" style="font-size:0.8rem;line-height:1.55;">
              <strong>📺 Compatible automatiquement avec :</strong><br />
              • <strong>Smart TV (Samsung, LG, Sony, Android TV, Freebox)</strong> : ouvrez <em>Sources / Serveur multimédia (DLNA)</em> → sélectionnez <strong>${esc(cfg.name)}</strong>.<br />
              • <strong>VLC / Kodi / Nova Video Player / Infuse</strong> : allez dans <em>Réseau local (UPnP/DLNA)</em> ou collez le lien <strong>Playlist M3U</strong>.<br />
              • <strong>iPhone, Android, iPad, autre PC</strong> : scannez le <strong>QR Code</strong> ou tapez l’adresse ci-dessus dans le navigateur.
            </div>
          </div>
        </div>
      </div>
    `;

    // Render QR Code if running
    if (running && status) {
      const qrBox = root.querySelector('#msQrBox') as HTMLElement | null;
      if (qrBox) {
        qrBox.style.width = '126px';
        qrBox.style.height = '126px';
        renderQrToElement(qrBox, status.webUrl, 4);
      }
    }

    root.querySelector('#msAddFolder')?.addEventListener('click', async () => {
      const dir = await rustApi.pickFolder();
      if (!dir) return;
      if (!cfg.folders.includes(dir)) {
        readFields();
        cfg.folders.push(dir);
        await saveCfg();
        if (await pushFolders()) showToast('Dossier ajouté au serveur maison !');
        render();
      } else showToast('Ce dossier est déjà partagé.');
    });

    root.querySelectorAll<HTMLButtonElement>('[data-ms-rm]').forEach((b) => {
      b.addEventListener('click', async () => {
        readFields();
        cfg.folders.splice(Number(b.dataset.msRm), 1);
        await saveCfg();
        await pushFolders();
        render();
      });
    });

    let starting = false;
    const startOrRefresh = async () => {
      if (starting) return;
      const port = Number(root.querySelector<HTMLInputElement>('#msPort')!.value || 8096);
      if (!Number.isInteger(port) || port < 1 || port > 65535) return showToast('Port invalide : choisissez un nombre entre 1 et 65535 (8096 par défaut).');
      if (!cfg.folders.length) return showToast('Ajoutez d’abord au moins un dossier à partager !');
      starting = true;
      const wasPort = status?.running ? status.port : 0;
      readFields();
      cfg.port = port;
      await saveCfg();
      try {
        // A running server keeps its port: a new one needs a real restart.
        if (wasPort && wasPort !== port) await rustApi.lanMediaStop();
        status = await rustApi.lanMediaStart(cfg.folders, port, cfg.name);
        const verb = wasPort ? 'actualisé' : 'démarré';
        if (!status.itemCount) showToast(`Serveur ${verb}, mais aucun fichier vidéo, audio ou photo trouvé dans ces dossiers.`);
        else if (status.port !== port) showToast(`Port ${port} déjà utilisé : serveur ${verb} sur ${status.webUrl} (${status.itemCount} fichiers).`);
        else showToast(`Serveur média ${verb} sur ${status.webUrl} (${status.itemCount} fichiers) !`);
      } catch (e) {
        showToast('Erreur serveur réseau : ' + String(e));
        status = await rustApi.lanMediaStatus().catch(() => status);
      }
      starting = false;
      render();
    };

    root.querySelector('#msStartBtn')?.addEventListener('click', startOrRefresh);
    root.querySelector('#msRescanBtn')?.addEventListener('click', startOrRefresh);
    root.querySelector('#msStopBtn')?.addEventListener('click', async () => {
      readFields();
      try {
        status = await rustApi.lanMediaStop();
        showToast('Serveur média arrêté.');
      } catch (e) { showToast('Le serveur n’a pas pu être arrêté : ' + String(e)); }
      render();
    });

    root.querySelector('#msCopyWeb')?.addEventListener('click', async () => {
      if (status) { await rustApi.copyText(status.webUrl); showToast('Adresse Web copiée !'); }
    });
    root.querySelector('#msCopyM3u')?.addEventListener('click', async () => {
      if (status) { await rustApi.copyText(status.m3uUrl); showToast('Lien Playlist M3U copié !'); }
    });
    root.querySelector('#msOpenWeb')?.addEventListener('click', () => {
      if (status) rustApi.openExternal(status.webUrl);
    });
  }

  init();
}
