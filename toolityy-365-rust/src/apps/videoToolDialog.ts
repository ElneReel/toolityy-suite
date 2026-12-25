import { rustApi } from '../api/tauriBridge';
import { videoTools } from '../api/videoTools';

export const GPU_KEY = 'video_hw_accel';

/** Whether the user lets the graphics card encode; yes unless switched off. */
export const gpuAllowed = async () => (await rustApi.storeGet<boolean>(GPU_KEY, true).catch(() => true)) !== false;

const TEXT = {
  stabilize: { title: 'Stabiliser une vidéo qui tremble', what: 'Les bords sont légèrement recadrés pour cacher les mouvements.', low: 'Légère', high: 'Forte' },
  denoise: { title: 'Réduire le bruit de fond', what: 'Souffle, ventilateur, ronflement : le bruit régulier est réduit. L’image n’est pas touchée.', low: 'Douce', high: 'Forte' }
};

/** Overlay card shared by the video tools. Returns the card; `close` removes it. */
export function openCard(html: string): { box: HTMLElement; close: () => void } {
  const wrap = document.createElement('div');
  wrap.style.cssText = 'position:fixed;inset:0;z-index:400;background:rgba(15,23,42,0.6);display:flex;align-items:center;justify-content:center;padding:20px';
  const box = document.createElement('div');
  box.className = 't-card';
  box.setAttribute('role', 'dialog');
  box.style.cssText = 'width:100%;max-width:460px;max-height:86vh;overflow:auto;display:flex;flex-direction:column;gap:10px;font-size:0.82rem;background:var(--t-surface);color:var(--t-text)';
  box.innerHTML = html;
  wrap.appendChild(box);
  document.body.appendChild(wrap);
  return { box, close: () => wrap.remove() };
}

/** Asks for a strength, makes a new file and returns its path, or null if cancelled. */
export function runVideoTool(kind: 'stabilize' | 'denoise', inputPath: string, showToast: (m: string) => void): Promise<string | null> {
  return new Promise((resolve) => {
    const t = TEXT[kind];
    const { box, close } = openCard(`
      <strong style="font-size:0.95rem">${t.title}</strong>
      <span class="t-muted">${t.what} Un nouveau fichier est créé à côté de l’original, qui reste intact.</span>
      <label>Force <span class="t-mono" data-v>50</span> <input type="range" min="5" max="100" value="50" step="5" data-strength style="width:100%" /></label>
      <span class="t-muted" style="display:flex;justify-content:space-between"><span>${t.low}</span><span>${t.high}</span></span>
      <div data-work style="display:none"><progress max="100" value="0" style="width:100%"></progress><div class="t-muted" data-msg></div></div>
      <div style="display:flex;gap:8px;justify-content:flex-end">
        <button class="t-btn" data-cancel>Annuler</button>
        <button class="t-btn t-btn-primary" data-go>Lancer</button>
      </div>`);
    const q = <T extends HTMLElement>(s: string) => box.querySelector(s) as T;
    const strength = q<HTMLInputElement>('[data-strength]');
    strength.oninput = () => { q('[data-v]').textContent = strength.value; };
    let running = false, cancelled = false;
    const end = (r: string | null) => { close(); resolve(r); };
    q('[data-cancel]').onclick = () => {
      if (!running) return end(null);
      cancelled = true;
      q('[data-msg]').textContent = 'Annulation…';
      void videoTools.toolCancel().catch(() => {});
    };
    q('[data-go]').onclick = async () => {
      running = true;
      q<HTMLButtonElement>('[data-go]').disabled = true; strength.disabled = true;
      q('[data-work]').style.display = 'block';
      q('[data-msg]').textContent = 'Préparation…';
      const timer = setInterval(async () => {
        const s = await videoTools.toolStatus().catch(() => null);
        if (!s?.running || cancelled) return;
        q<HTMLProgressElement>('progress').value = s.pct;
        q('[data-msg]').textContent = `${s.message} ${Math.round(s.pct)} %`;
      }, 400);
      try {
        if (!(await rustApi.mediaFfmpegStatus())) { q('[data-msg]').textContent = 'Installation du moteur vidéo…'; await rustApi.mediaInstallFfmpeg(); }
        if (cancelled) return end(null);
        end(await videoTools.runTool(kind, inputPath, Number(strength.value), await gpuAllowed()));
      } catch (e: any) {
        const m = String(e?.message || e);
        showToast(cancelled ? 'Traitement annulé. Rien n’a été modifié.' : 'Traitement impossible : ' + (m.includes('FFMPEG_MISSING') ? 'FFmpeg n’est pas installé.' : m));
        end(null);
      } finally { clearInterval(timer); }
    };
  });
}
