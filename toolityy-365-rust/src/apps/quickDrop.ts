import { QuickDropStatus, rustApi } from '../api/tauriBridge';
import { renderQrToElement } from '../utils/qr';

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m] || m));

function fmtBytes(n: number): string {
  if (!n) return '0 o';
  const u = ['o', 'Ko', 'Mo', 'Go'];
  let i = 0, v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i ? 1 : 0)} ${u[i]}`;
}

/**
 * Mounts the Toolityy Drop (PC <-> Phone Wi-Fi Bridge) view.
 */
export function mountQuickDropView(
  root: HTMLElement,
  opts: { showToast: (m: string) => void; openPath: (path: string) => Promise<void> }
) {
  const { showToast, openPath } = opts;
  let status: QuickDropStatus | null = null;
  let sharedPaths: string[] = [];
  let pollTimer: number | null = null;
  let lastCount = 0;

  async function refresh(renderNow = true) {
    try {
      const next = await rustApi.dropStatus();
      if (status && next.receivedFiles.length > lastCount) {
        showToast(`📲 Nouveau fichier reçu du téléphone : ${next.receivedFiles[0]?.name || ''}`);
      }
      lastCount = next.receivedFiles.length;
      status = next;
      sharedPaths = next.sharedFiles.map((f) => f.path);
      if (renderNow) render();
    } catch {}
  }

  function schedulePoll() {
    if (pollTimer) {
      window.clearTimeout(pollTimer);
      pollTimer = null;
    }
    if (status?.running) {
      pollTimer = window.setTimeout(async () => {
        if (root.classList.contains('active') && status?.running) {
          const prevNote = status.sharedNote;
          const prevRec = status.receivedFiles.length;
          const next = await rustApi.dropStatus().catch(() => null);
          if (next) {
            const changed = next.receivedFiles.length !== prevRec || next.sharedNote !== prevNote;
            if (next.receivedFiles.length > prevRec) {
              showToast(`📲 Fichier reçu : ${next.receivedFiles[0]?.name || ''}`);
            }
            status = next;
            lastCount = next.receivedFiles.length;
            if (changed) render();
          }
        }
        schedulePoll();
      }, 2400);
    }
  }

  function render() {
    const running = Boolean(status?.running);
    const shared = status?.sharedFiles || [];
    const received = status?.receivedFiles || [];

    root.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:16px;max-width:1080px;">
        <div class="t-card" style="border:2px solid ${running ? 'var(--t-ok)' : 'var(--t-border)'};">
          <div class="t-between" style="margin-bottom:10px;">
            <div>
              <h2 style="margin:0 0 4px;">📲 Toolityy Drop — Pont Wi-Fi PC ↔ Téléphone sans fil ni câble</h2>
              <p class="t-muted" style="margin:0;line-height:1.5;">
                Envoyez des photos, vidéos, PDF ou liens entre votre <strong>iPhone / Android</strong> et cet ordinateur sur votre Wi-Fi local — <strong>aucun compte, aucun câble, 0 octet sur Internet</strong>.
              </p>
            </div>
            <div class="t-row">
              <span class="t365-local-pill" style="${running ? '' : 'color:var(--t-muted);background:var(--t-surface-2);border-color:var(--t-border);'}">
                ${running ? `🟢 ACTIF • PIN ${esc(status?.pin || '')}` : '⚪ EN VEILLE'}
              </span>
              ${running
                ? `<button type="button" class="t-btn t-btn-danger" id="qdStopBtn">⏹ Fermer le pont</button>`
                : `<button type="button" class="t-btn t-btn-primary" id="qdStartBtn">▶ Activer Toolityy Drop</button>`
              }
            </div>
          </div>

          ${running && status ? `
            <div class="t-row" style="align-items:center;gap:18px;margin-top:14px;padding:14px;border-radius:14px;background:var(--t-surface-2);border:1px solid var(--t-border);flex-wrap:wrap;">
              <div id="qdQrBox" style="width:138px;height:138px;background:#ffffff;padding:8px;border-radius:12px;border:1px solid var(--t-border);flex-shrink:0;"></div>
              <div style="flex:1;min-width:240px;display:flex;flex-direction:column;gap:8px;">
                <div style="font-size:0.95rem;font-weight:700;">1. Scannez ce QR Code avec l’appareil photo de votre téléphone</div>
                <div class="t-row" style="gap:10px;flex-wrap:wrap;">
                  <span style="padding:5px 12px;border-radius:10px;background:rgba(37,99,235,0.12);color:var(--t-accent);font-weight:800;font-family:var(--font-mono);letter-spacing:3px;font-size:1.05rem;">PIN : ${esc(status.pin)}</span>
                  <code class="t-mono" style="font-weight:700;">${esc(status.pairUrl)}</code>
                  <button type="button" class="t-btn t-btn-sm" id="qdCopyUrl">📋 Copier le lien</button>
                </div>
                <div class="t-muted" style="font-size:0.8rem;">
                  2. Sur votre téléphone, sélectionnez vos photos/fichiers pour les recevoir ici dans <strong>${esc(status.inboxDir)}</strong>, ou téléchargez les fichiers partagés ci-dessous.
                </div>
              </div>
            </div>
          ` : ''}
        </div>

        <div class="t-grid-2">
          <!-- PC -> MOBILE -->
          <div class="t-card" style="display:flex;flex-direction:column;gap:12px;">
            <div class="t-between">
              <h3 style="margin:0;">📤 Envoyer vers le téléphone (${shared.length})</h3>
              <button type="button" class="t-btn t-btn-primary t-btn-sm" id="qdAddFiles">+ Choisir des fichiers</button>
            </div>
            <div style="display:flex;flex-direction:column;gap:6px;max-height:220px;overflow-y:auto;">
              ${!shared.length
                ? '<div class="mu-card-box t-muted" style="text-align:center;padding:16px;">Aucun fichier partagé. Cliquez sur « + Choisir des fichiers » pour les rendre téléchargeables sur votre téléphone.</div>'
                : shared.map((f, idx) => `
                  <div class="mu-card-box t-between">
                    <div style="min-width:0;flex:1;">
                      <div style="font-weight:600;font-size:0.84rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">📄 ${esc(f.name)}</div>
                      <div class="t-muted" style="font-size:0.74rem;">${fmtBytes(f.size)}</div>
                    </div>
                    <button type="button" class="t-btn t-btn-sm t-btn-danger" data-qd-rm="${idx}">✕</button>
                  </div>
                `).join('')
              }
            </div>

            <div style="border-top:1px solid var(--t-border);padding-top:10px;">
              <div class="t-between" style="margin-bottom:6px;">
                <label class="t-label" style="margin:0;">📋 Note / Lien instantané PC ↔ Téléphone</label>
                <div class="t-row">
                  <button type="button" class="t-btn t-btn-sm" id="qdCopyNote">📋 Copier</button>
                  <button type="button" class="t-btn t-btn-primary t-btn-sm" id="qdSendNote">Envoyer au mobile</button>
                </div>
              </div>
              <textarea class="t-textarea" id="qdNoteTxt" rows="3" placeholder="Collez un lien ou texte à afficher sur le téléphone…">${esc(status?.sharedNote || '')}</textarea>
            </div>
          </div>

          <!-- MOBILE -> PC -->
          <div class="t-card" style="display:flex;flex-direction:column;gap:10px;">
            <div class="t-between">
              <h3 style="margin:0;">📥 Reçus du téléphone (${received.length})</h3>
              <button type="button" class="t-btn t-btn-sm" id="qdOpenInbox">📁 Ouvrir le dossier</button>
            </div>
            <div style="display:flex;flex-direction:column;gap:7px;max-height:360px;overflow-y:auto;">
              ${!received.length
                ? '<div class="mu-card-box t-muted" style="text-align:center;padding:24px;">Les photos et documents envoyés depuis votre téléphone apparaîtront ici automatiquement en temps réel.</div>'
                : received.map((r, i) => `
                  <div class="mu-card-box t-between" style="gap:8px;">
                    <div style="min-width:0;flex:1;">
                      <div style="font-weight:700;font-size:0.85rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">✅ ${esc(r.name)}</div>
                      <div class="t-muted" style="font-size:0.74rem;">${fmtBytes(r.size)} • reçu à ${esc(r.receivedAt)}</div>
                    </div>
                    <div class="t-row">
                      <button type="button" class="t-btn t-btn-primary t-btn-sm" data-qd-open="${i}">▶ Ouvrir</button>
                      <button type="button" class="t-btn t-btn-sm" data-qd-show="${i}" title="Ouvrir le dossier dans l’explorateur de fichiers">📂</button>
                    </div>
                  </div>
                `).join('')
              }
            </div>
          </div>
        </div>
      </div>
    `;

    if (running && status) {
      renderQrToElement(root.querySelector('#qdQrBox'), status.pairUrl, 4);
    }

    root.querySelector('#qdStartBtn')?.addEventListener('click', async () => {
      try {
        status = await rustApi.dropStart(8098);
        showToast(`📲 Toolityy Drop prêt ! Code PIN : ${status.pin}`);
        render();
        schedulePoll();
      } catch (err) {
        showToast(String(err));
      }
    });

    root.querySelector('#qdStopBtn')?.addEventListener('click', async () => {
      status = await rustApi.dropStop();
      schedulePoll();
      showToast('Toolityy Drop mis en veille.');
      render();
    });

    root.querySelector('#qdCopyUrl')?.addEventListener('click', async () => {
      if (!status?.pairUrl) return;
      await rustApi.copyText(status.pairUrl);
      showToast('Lien de connexion copié !');
    });

    root.querySelector('#qdAddFiles')?.addEventListener('click', async () => {
      const picked = await rustApi.pickFile(undefined, true);
      if (!picked.length) return;
      sharedPaths = Array.from(new Set([...sharedPaths, ...picked]));
      status = await rustApi.dropSetFiles(sharedPaths);
      showToast(`${picked.length} fichier(s) partagé(s) avec le téléphone !`);
      render();
    });

    root.querySelectorAll<HTMLButtonElement>('[data-qd-rm]').forEach((b) =>
      b.addEventListener('click', async () => {
        const idx = Number(b.dataset.qdRm);
        sharedPaths.splice(idx, 1);
        status = await rustApi.dropSetFiles(sharedPaths);
        render();
      })
    );

    root.querySelector('#qdSendNote')?.addEventListener('click', async () => {
      const note = (root.querySelector('#qdNoteTxt') as HTMLTextAreaElement).value;
      status = await rustApi.dropSetNote(note);
      showToast('📋 Note mise à jour sur le téléphone !');
    });

    root.querySelector('#qdCopyNote')?.addEventListener('click', async () => {
      const note = (root.querySelector('#qdNoteTxt') as HTMLTextAreaElement).value;
      await rustApi.copyText(note);
      showToast('Note copiée dans le presse-papiers !');
    });

    root.querySelector('#qdOpenInbox')?.addEventListener('click', () => rustApi.dropOpenInbox());

    root.querySelectorAll<HTMLButtonElement>('[data-qd-open]').forEach((b) =>
      b.addEventListener('click', async () => {
        const item = received[Number(b.dataset.qdOpen)];
        if (item) await openPath(item.path);
      })
    );

    root.querySelectorAll<HTMLButtonElement>('[data-qd-show]').forEach((b) =>
      b.addEventListener('click', () => {
        const item = received[Number(b.dataset.qdShow)];
        if (item) rustApi.showItemInFolder(item.path);
      })
    );
  }

  refresh(true).then(schedulePoll);
}
