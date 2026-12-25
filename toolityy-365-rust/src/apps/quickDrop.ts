import { getCurrentWebview } from '@tauri-apps/api/webview';
import { QuickDropStatus, rustApi } from '../api/tauriBridge';
import { renderQrToElement } from '../utils/qr';

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m] || m));

function fmtBytes(n: number): string {
  if (!n) return '0 o';
  const u = ['o', 'Ko', 'Mo', 'Go', 'To'];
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
  /** Text being written here, not sent yet: nothing that arrives may erase it. */
  let draft: string | null = null;
  /** Note known when the draft was started. */
  let draftBase = '';

  /** Everything the page shows, except the progress of the files that arrive. */
  const signature = (s: QuickDropStatus | null) => JSON.stringify(s && { ...s, incoming: null });

  function accept(next: QuickDropStatus) {
    const before = status;
    status = next;
    sharedPaths = next.sharedFiles.map((f) => f.path);
    if (before && next.receivedFiles.length && next.receivedFiles[0].path !== before.receivedFiles[0]?.path) {
      showToast(`Fichier reçu : ${next.receivedFiles[0].name}`);
    }
    if (signature(before) !== signature(next)) render();
    else drawIncoming();
  }

  function schedulePoll() {
    if (pollTimer) window.clearTimeout(pollTimer);
    pollTimer = null;
    if (!status?.running) return;
    pollTimer = window.setTimeout(async () => {
      if (root.classList.contains('active')) {
        const next = await rustApi.dropStatus().catch(() => null);
        if (next) accept(next);
      }
      schedulePoll();
    }, status.incoming?.length ? 800 : 2400);
  }

  /** Runs a command that answers with the new state. */
  async function update(call: Promise<QuickDropStatus>, done?: string) {
    try {
      accept(await call);
      if (done) showToast(done);
    } catch (e) { showToast(String(e)); }
    schedulePoll();
  }

  async function share(paths: string[]) {
    const next = Array.from(new Set([...sharedPaths, ...paths]));
    const before = sharedPaths.length;
    await update(rustApi.dropSetFiles(next));
    const added = sharedPaths.length - before;
    showToast(added ? `${added} fichier(s) partagé(s) avec le téléphone.` : 'Aucun nouveau fichier. Les dossiers ne peuvent pas être partagés.');
  }

  function drawIncoming() {
    const box = root.querySelector('#qdIncoming');
    if (!box) return;
    box.innerHTML = (status?.incoming || []).map((f) => `
      <div class="mu-card-box" style="margin-bottom:7px;">
        <div style="font-weight:600;font-size:0.84rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(f.name)}</div>
        <div class="t-bar" style="height:7px;margin:6px 0;"><div style="width:${f.size ? Math.min(100, f.done * 100 / f.size).toFixed(1) : 100}%;background:var(--t-accent);"></div></div>
        <div class="t-muted" style="font-size:0.74rem;">${fmtBytes(f.done)} sur ${fmtBytes(f.size)}</div>
      </div>`).join('');
  }

  function render() {
    const running = Boolean(status?.running);
    const shared = status?.sharedFiles || [];
    const received = status?.receivedFiles || [];
    const phoneNote = draft !== null && status && status.sharedNote !== draftBase && status.sharedNote !== draft ? status.sharedNote : '';
    const old = root.querySelector<HTMLTextAreaElement>('#qdNoteTxt');
    const caret = old && document.activeElement === old ? [old.selectionStart, old.selectionEnd, old.scrollTop] : null;

    root.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:16px;max-width:1080px;">
        <div class="t-card" style="border:2px solid ${running ? 'var(--t-ok)' : 'var(--t-border)'};">
          <div class="t-between" style="margin-bottom:10px;">
            <div>
              <h2 style="margin:0 0 4px;">Toolityy Drop, entre ce PC et votre téléphone</h2>
              <p class="t-muted" style="margin:0;line-height:1.5;">
                Photos, vidéos, documents et liens passent directement par votre Wi-Fi, sans compte, sans câble et sans Internet. À utiliser sur un réseau de confiance : l’échange n’est pas chiffré.
              </p>
            </div>
            <div class="t-row">
              <span class="t365-local-pill" style="${running ? '' : 'color:var(--t-muted);background:var(--t-surface-2);border-color:var(--t-border);'}">${running ? 'Activé' : 'Arrêté'}</span>
              ${running
                ? `<button type="button" class="t-btn t-btn-danger" id="qdStopBtn">Arrêter</button>`
                : `<button type="button" class="t-btn t-btn-primary" id="qdStartBtn">Activer Toolityy Drop</button>`
              }
            </div>
          </div>

          ${running && status ? `
            <div class="t-row" style="align-items:center;gap:18px;margin-top:14px;padding:14px;border-radius:14px;background:var(--t-surface-2);border:1px solid var(--t-border);flex-wrap:wrap;">
              <div id="qdQrBox" style="width:138px;height:138px;background:#ffffff;padding:8px;border-radius:12px;border:1px solid var(--t-border);flex-shrink:0;"></div>
              <div style="flex:1;min-width:240px;display:flex;flex-direction:column;gap:8px;">
                <div style="font-size:0.95rem;font-weight:700;">Scannez ce code avec l’appareil photo du téléphone, connecté au même Wi-Fi.</div>
                <div class="t-row" style="gap:10px;flex-wrap:wrap;">
                  <span class="t-muted">Ou ouvrez</span><code class="t-mono" style="font-weight:700;">http://${esc(status.localIp)}:${status.port}</code>
                  <span style="padding:5px 12px;border-radius:10px;background:rgba(37,99,235,0.12);color:var(--t-accent);font-weight:800;font-family:var(--font-mono);letter-spacing:3px;font-size:1.05rem;">Code : ${esc(status.pin)}</span>
                  <button type="button" class="t-btn t-btn-sm" id="qdCopyUrl">Copier le lien</button>
                </div>
              </div>
            </div>
          ` : ''}
        </div>

        <div class="t-grid-2">
          <!-- PC -> MOBILE -->
          <div class="t-card" style="display:flex;flex-direction:column;gap:12px;">
            <div class="t-between">
              <h3 style="margin:0;">Envoyer vers le téléphone (${shared.length})</h3>
              <button type="button" class="t-btn t-btn-primary t-btn-sm" id="qdAddFiles">Choisir des fichiers</button>
            </div>
            <div style="display:flex;flex-direction:column;gap:6px;max-height:220px;overflow-y:auto;">
              ${!shared.length
                ? '<div class="mu-card-box t-muted" style="text-align:center;padding:16px;">Choisissez des fichiers, ou glissez-les ici.</div>'
                : shared.map((f, idx) => `
                  <div class="mu-card-box t-between">
                    <div style="min-width:0;flex:1;">
                      <div style="font-weight:600;font-size:0.84rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(f.name)}</div>
                      <div class="t-muted" style="font-size:0.74rem;">${fmtBytes(f.size)}</div>
                    </div>
                    <button type="button" class="t-btn t-btn-sm t-btn-danger" data-qd-rm="${idx}" aria-label="Ne plus partager ${esc(f.name)}">✕</button>
                  </div>
                `).join('')
              }
            </div>

            <div style="border-top:1px solid var(--t-border);padding-top:10px;">
              <div class="t-between" style="margin-bottom:6px;">
                <label class="t-label" style="margin:0;" for="qdNoteTxt">Note ou lien</label>
                <div class="t-row">
                  <button type="button" class="t-btn t-btn-sm" id="qdCopyNote">Copier</button>
                  <button type="button" class="t-btn t-btn-primary t-btn-sm" id="qdSendNote">Envoyer au téléphone</button>
                </div>
              </div>
              <textarea class="t-textarea" id="qdNoteTxt" rows="3" placeholder="Écrivez ou collez un texte…">${esc(draft ?? status?.sharedNote ?? '')}</textarea>
              ${phoneNote ? `
                <div class="mu-card-box" style="margin-top:8px;">
                  <div class="t-muted" style="font-size:0.76rem;">Le téléphone a envoyé un autre texte. Le vôtre est gardé ci-dessus.</div>
                  <div style="white-space:pre-wrap;word-break:break-word;max-height:120px;overflow:auto;margin:6px 0;">${esc(phoneNote)}</div>
                  <div class="t-row"><button type="button" class="t-btn t-btn-sm" id="qdCopyPhone">Copier ce texte</button><button type="button" class="t-btn t-btn-sm" id="qdTakePhone">Remplacer le mien</button></div>
                </div>` : ''}
            </div>
          </div>

          <!-- MOBILE -> PC -->
          <div class="t-card" style="display:flex;flex-direction:column;gap:10px;">
            <div class="t-between">
              <h3 style="margin:0;">Reçus du téléphone (${received.length})</h3>
              <button type="button" class="t-btn t-btn-sm" id="qdOpenInbox">Ouvrir le dossier</button>
            </div>
            <div class="t-between" style="gap:8px;font-size:0.8rem;">
              <span class="t-muted" style="min-width:0;word-break:break-all;">Rangés dans ${esc(status?.inboxDir || '')}</span>
              <button type="button" class="t-btn t-btn-sm" id="qdSetInbox" style="white-space:nowrap;">Changer…</button>
            </div>
            <div id="qdIncoming"></div>
            <div style="display:flex;flex-direction:column;gap:7px;max-height:360px;overflow-y:auto;">
              ${!received.length
                ? '<div class="mu-card-box t-muted" style="text-align:center;padding:24px;">Les fichiers envoyés depuis le téléphone apparaîtront ici.</div>'
                : received.map((r, i) => `
                  <div class="mu-card-box t-between" style="gap:8px;">
                    <div style="min-width:0;flex:1;">
                      <div style="font-weight:700;font-size:0.85rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(r.name)}</div>
                      <div class="t-muted" style="font-size:0.74rem;">${fmtBytes(r.size)}, reçu à ${esc(r.receivedAt)}</div>
                    </div>
                    <div class="t-row">
                      <button type="button" class="t-btn t-btn-primary t-btn-sm" data-qd-open="${i}">Ouvrir</button>
                      <button type="button" class="t-btn t-btn-sm" data-qd-show="${i}" title="Montrer dans son dossier">Dossier</button>
                    </div>
                  </div>
                `).join('')
              }
            </div>
          </div>
        </div>
      </div>
    `;
    drawIncoming();
    if (running && status) renderQrToElement(root.querySelector('#qdQrBox'), status.pairUrl, 4);

    const note = root.querySelector('#qdNoteTxt') as HTMLTextAreaElement;
    if (caret) {
      note.focus();
      note.setSelectionRange(caret[0], caret[1]);
      note.scrollTop = caret[2];
    }
    note.addEventListener('input', () => {
      if (draft === null) draftBase = status?.sharedNote || '';
      draft = note.value;
    });
    const on = (id: string, f: () => void) => root.querySelector(`#${id}`)?.addEventListener('click', f);

    on('qdStartBtn', () => void update(rustApi.dropStart(8098)));
    on('qdStopBtn', () => void update(rustApi.dropStop(), 'Toolityy Drop arrêté.'));
    on('qdCopyUrl', async () => {
      if (!status?.pairUrl) return;
      await rustApi.copyText(status.pairUrl);
      showToast('Lien copié. Il contient le code : ne le donnez qu’à vos appareils.');
    });
    on('qdAddFiles', async () => {
      const picked = await rustApi.pickFile(undefined, true);
      if (picked.length) await share(picked);
    });
    on('qdSendNote', () => {
      const text = note.value;
      draft = null;
      void update(rustApi.dropSetNote(text), 'Texte envoyé au téléphone.');
    });
    on('qdCopyNote', async () => { await rustApi.copyText(note.value); showToast('Texte copié.'); });
    on('qdCopyPhone', async () => { await rustApi.copyText(phoneNote); showToast('Texte copié.'); });
    on('qdTakePhone', () => { draft = null; render(); });
    on('qdOpenInbox', async () => { if (!await rustApi.dropOpenInbox()) showToast('Ce dossier est introuvable. Choisissez-en un autre.'); });
    on('qdSetInbox', async () => {
      const dir = await rustApi.pickFolder(status?.inboxDir);
      if (dir) await update(rustApi.dropSetInbox(dir), 'Dossier de réception changé.');
    });
    root.querySelectorAll<HTMLButtonElement>('[data-qd-rm]').forEach((b) =>
      b.addEventListener('click', () => void update(rustApi.dropSetFiles(sharedPaths.filter((_, i) => i !== Number(b.dataset.qdRm)))))
    );
    root.querySelectorAll<HTMLButtonElement>('[data-qd-open]').forEach((b) =>
      b.addEventListener('click', () => { const item = received[Number(b.dataset.qdOpen)]; if (item) void openPath(item.path); })
    );
    root.querySelectorAll<HTMLButtonElement>('[data-qd-show]').forEach((b) =>
      b.addEventListener('click', () => { const item = received[Number(b.dataset.qdShow)]; if (item) void rustApi.showItemInFolder(item.path); })
    );
  }

  try {
    void getCurrentWebview().onDragDropEvent((e) => {
      if (e.payload.type === 'drop' && e.payload.paths.length && root.classList.contains('active')) void share(e.payload.paths);
    }).catch(() => {});
  } catch { /* outside the app */ }

  void update(rustApi.dropStatus());
}
