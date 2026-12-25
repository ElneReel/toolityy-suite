import { rustApi } from '../api/tauriBridge';
import { videoTools, type RecBackend } from '../api/videoTools';
import { openCard } from './videoToolDialog';

interface Options { mic: boolean; system: boolean; fps: number; countdown: number; window: string }
interface Session { id: string; stop: () => Promise<void>; onEnded: (cb: (why: string) => void) => void }

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const errText = (e: any) => { const m = String(e?.message || e); return m.includes('FFMPEG_MISSING') ? 'FFmpeg n’est pas installé.' : m; };
export const clock = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** Container and codec by what is filmed. A window may change size while filmed: H.264 cannot follow, VP8 can. */
export function pickMime(surface: string | undefined, supported: (m: string) => boolean): { mime: string; ext: 'mkv' | 'webm' } {
  if (surface === 'monitor') {
    const h264 = ['video/x-matroska;codecs=avc1,opus', 'video/x-matroska;codecs=avc1'].find(supported);
    if (h264) return { mime: h264, ext: 'mkv' };
  }
  return { mime: ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm'].find(supported) || 'video/webm', ext: 'webm' };
}

/** Writes the pieces one after the other; the first error is kept and told once. */
export function createWriter(append: (b: Uint8Array) => Promise<void>, onError: (e: unknown) => void) {
  let queue: Promise<void> = Promise.resolve(), failed = false;
  return {
    push(b: Blob | null) {
      queue = queue.then(async () => {
        if (failed) return;
        try { await append(b ? new Uint8Array(await b.arrayBuffer()) : new Uint8Array()); } catch (e) { failed = true; onError(e); }
      });
    },
    done: () => queue
  };
}

/** Web capture: the system picker has already been accepted by the user in `display`. */
async function startWeb(display: MediaStream, opt: Options): Promise<Session> {
  const streams = [display];
  let ac: AudioContext | null = null;
  const release = () => { for (const s of streams) s.getTracks().forEach((t) => t.stop()); void ac?.close().catch(() => {}); };
  try {
    const out = new MediaStream(display.getVideoTracks());
    if (opt.mic) streams.push(await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: true } }));
    const sounds = streams.filter((s) => s.getAudioTracks().length);
    if (sounds.length) {
      ac = new AudioContext();
      const dest = ac.createMediaStreamDestination();
      for (const s of sounds) ac.createMediaStreamSource(new MediaStream(s.getAudioTracks())).connect(dest);
      out.addTrack(dest.stream.getAudioTracks()[0]);
    }
    const track = display.getVideoTracks()[0], set = track.getSettings() as MediaTrackSettings & { displaySurface?: string };
    const { mime, ext } = pickMime(set.displaySurface, (m) => MediaRecorder.isTypeSupported(m));
    const pixels = (set.width || 1920) * (set.height || 1080);
    const id = await videoTools.recBegin(ext);
    let ended: (why: string) => void = () => {};
    const writer = createWriter((b) => videoTools.recAppend(id, b), (e) => ended(`L’enregistrement s’est arrêté : ${errText(e)}`));
    const rec = new MediaRecorder(out, { mimeType: mime, videoBitsPerSecond: Math.round(Math.min(40e6, Math.max(6e6, pixels * opt.fps * 0.2))) });
    rec.ondataavailable = (e) => { if (e.data.size) writer.push(e.data); };
    const stopped = new Promise<void>((r) => { rec.onstop = () => r(); });
    rec.onerror = () => ended('L’enregistrement s’est arrêté : erreur du système.');
    track.addEventListener('ended', () => ended(''));
    rec.start(1000);
    // Says "still here" even when nothing moves on the screen.
    const beat = setInterval(() => writer.push(null), 3000);
    return {
      id, onEnded: (cb) => { ended = cb; },
      stop: async () => {
        clearInterval(beat);
        if (rec.state !== 'inactive') { rec.stop(); await stopped; }
        await writer.done();
        release();
      }
    };
  } catch (e) { release(); throw e; }
}

async function startNative(opt: Options): Promise<Session> {
  const id = await videoTools.recStartNative({ window: opt.window, fps: opt.fps, mic: opt.mic, systemSound: opt.system });
  let ended: (why: string) => void = () => {};
  const watch = setInterval(async () => { if (!(await videoTools.recRunning().catch(() => true))) { clearInterval(watch); ended('La capture s’est arrêtée d’elle-même.'); } }, 1500);
  return { id, onEnded: (cb) => { ended = cb; }, stop: async () => { clearInterval(watch); } };
}

let busy = false;

/** Opens the recording window. Nothing is filmed before the user presses « Démarrer ». */
export async function openScreenRecorder(host: { showToast: (m: string) => void; openInEditor: (path: string) => Promise<void> }): Promise<void> {
  const { showToast } = host;
  if (busy) return showToast('Un enregistrement est déjà en cours.');
  let backend: RecBackend;
  try { backend = await videoTools.recBackend(); } catch (e) { return showToast('Enregistrement indisponible : ' + errText(e)); }
  if (backend.kind === 'web' && !navigator.mediaDevices?.getDisplayMedia) backend = { ...backend, kind: 'none', message: 'Ce système ne permet pas de filmer l’écran. Mettez à jour Microsoft Edge WebView2.' };
  const pending = await videoTools.recPending().catch(() => []);
  const none = backend.kind === 'none';
  const { box, close } = openCard(`
    <strong style="font-size:0.95rem">Enregistrer l’écran</strong>
    <span class="t-muted">${esc(backend.message)}</span>
    ${pending.length ? `<div class="t-card" style="padding:8px;display:flex;flex-direction:column;gap:6px"><strong>Enregistrements interrompus</strong>${pending.map((p) => `
      <div style="display:flex;gap:6px;align-items:center" data-pending="${esc(p.id)}"><span style="flex:1">${esc(new Date(p.modifiedMs).toLocaleString('fr-CA', { dateStyle: 'medium', timeStyle: 'short' }))} · ${Math.max(1, Math.round(p.size / 1e6))} Mo</span>
      <button class="t-btn" data-recover>Récupérer</button><button class="t-btn" data-discard>Supprimer</button></div>`).join('')}</div>` : ''}
    <div style="display:${none ? 'none' : 'flex'};flex-direction:column;gap:8px">
      ${backend.windows.length ? `<label>Filmer <select class="t-select" data-window style="width:100%"><option value="">L’écran entier</option>${backend.windows.map((w) => `<option value="${esc(w.id)}">${esc(w.title)}</option>`).join('')}</select></label>` : ''}
      ${backend.mic ? '<label style="display:flex;gap:6px;align-items:center"><input type="checkbox" data-mic /> Enregistrer mon micro</label>' : ''}
      ${backend.systemSound ? '<label style="display:flex;gap:6px;align-items:center"><input type="checkbox" data-system checked /> Enregistrer le son de l’ordinateur</label>' : ''}
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
        <label>Compte à rebours <select class="t-select" data-count style="width:100%"><option value="0">Aucun</option><option value="3" selected>3 secondes</option><option value="5">5 secondes</option><option value="10">10 secondes</option></select></label>
        <label>Fluidité <select class="t-select" data-fps style="width:100%"><option value="30">30 images/s</option><option value="60">60 images/s</option><option value="15">15 images/s (léger)</option></select></label>
      </div>
    </div>
    <div style="display:flex;gap:8px;justify-content:flex-end"><button class="t-btn" data-close>Fermer</button>${none ? '' : '<button class="t-btn t-btn-primary" data-start>Démarrer</button>'}</div>`);
  const q = <T extends HTMLElement>(s: string) => box.querySelector(s) as T | null;
  q('[data-close]')!.onclick = close;

  box.querySelectorAll<HTMLElement>('[data-pending]').forEach((row) => {
    const id = row.dataset.pending!;
    (row.querySelector('[data-recover]') as HTMLElement).onclick = async () => {
      try { const path = await videoTools.recStop(id); close(); showResult(path, host); } catch (e) { showToast('Récupération impossible : ' + errText(e)); }
    };
    (row.querySelector('[data-discard]') as HTMLElement).onclick = async () => {
      if (!(await confirm('Supprimer définitivement cet enregistrement ?'))) return;
      await videoTools.recDiscard(id).then(() => row.remove(), (e) => showToast(errText(e)));
    };
  });

  const start = q<HTMLButtonElement>('[data-start]');
  if (start) start.onclick = async () => {
    if (busy) return;
    const opt: Options = {
      mic: Boolean(q<HTMLInputElement>('[data-mic]')?.checked), system: Boolean(q<HTMLInputElement>('[data-system]')?.checked),
      fps: Number(q<HTMLSelectElement>('[data-fps]')!.value), countdown: Number(q<HTMLSelectElement>('[data-count]')!.value), window: q<HTMLSelectElement>('[data-window]')?.value || ''
    };
    busy = true; start.disabled = true;
    let display: MediaStream | null = null;
    const giveUp = (m: string) => { display?.getTracks().forEach((t) => t.stop()); busy = false; start.disabled = false; if (m) showToast(m); };
    try {
      if (backend.kind === 'web') {
        // Must directly follow the click: the system refuses it otherwise.
        display = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: opt.fps, max: opt.fps } }, audio: opt.system });
        if (opt.system && !display.getAudioTracks().length) showToast('Le son de l’ordinateur n’est pas partagé : cochez « Partager l’audio » et choisissez un écran entier.');
      } else if (!(await rustApi.mediaFfmpegStatus())) await rustApi.mediaInstallFfmpeg();
    } catch (e: any) { return giveUp(e?.name === 'NotAllowedError' ? 'Enregistrement annulé.' : 'Enregistrement impossible : ' + errText(e)); }
    close();
    const badge = createBadge();
    try {
      if (!(await badge.countdown(opt.countdown))) { badge.remove(); return giveUp('Enregistrement annulé.'); }
      const session = display ? await startWeb(display, opt) : await startNative(opt);
      await new Promise<void>((resolve) => {
        let done = false;
        const finish = async (why: string) => {
          if (done) return;
          done = true;
          window.removeEventListener('pagehide', leave);
          badge.saving();
          if (why) showToast(why);
          try { await session.stop(); showResult(await videoTools.recStop(session.id), host); }
          catch (e) { showToast(`Enregistrement non terminé : ${errText(e)} Vous pourrez le récupérer dans « Écran ».`); }
          resolve();
        };
        // Closing the app: what is already written can be recovered at the next start.
        const leave = () => { void session.stop(); };
        window.addEventListener('pagehide', leave);
        session.onEnded((why) => { void finish(why); });
        badge.recording(() => { void finish(''); });
      });
    } catch (e) { showToast('Enregistrement impossible : ' + errText(e)); }
    display?.getTracks().forEach((t) => t.stop());
    badge.remove();
    busy = false;
  };
}

/** Always visible, on every screen of the app: red dot, time and stop button. */
function createBadge() {
  const el = document.createElement('div');
  el.id = 'recBadge';
  el.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:500;display:flex;gap:10px;align-items:center;padding:8px 14px;border-radius:999px;background:#7f1d1d;color:#fff;font-weight:700;font-size:0.85rem;box-shadow:0 8px 24px rgba(0,0,0,0.4)';
  el.innerHTML = '<span style="width:11px;height:11px;border-radius:50%;background:#ef4444"></span><span data-t role="status"></span><button class="t-btn" data-stop></button>';
  document.body.appendChild(el);
  const text = el.querySelector('[data-t]') as HTMLElement, btn = el.querySelector('[data-stop]') as HTMLButtonElement;
  let timer: any = null;
  return {
    remove() { clearInterval(timer); el.remove(); },
    countdown(sec: number): Promise<boolean> {
      if (!sec) return Promise.resolve(true);
      return new Promise((res) => {
        let left = sec;
        const show = () => { text.textContent = `L’enregistrement commence dans ${left} s`; };
        btn.textContent = 'Annuler';
        const end = (ok: boolean) => { clearInterval(timer); res(ok); };
        btn.onclick = () => end(false);
        show();
        timer = setInterval(() => { if (--left <= 0) end(true); else show(); }, 1000);
      });
    },
    recording(onStop: () => void) {
      const t0 = Date.now(), show = () => { text.textContent = `Enregistrement en cours · ${clock((Date.now() - t0) / 1000)}`; };
      btn.textContent = 'Arrêter'; btn.onclick = onStop;
      show(); clearInterval(timer); timer = setInterval(show, 500);
    },
    saving() { clearInterval(timer); text.textContent = 'Enregistrement du fichier…'; btn.style.display = 'none'; }
  };
}

function showResult(path: string, host: { showToast: (m: string) => void; openInEditor: (path: string) => Promise<void> }) {
  const { box, close } = openCard(`<strong style="font-size:0.95rem">Enregistrement terminé</strong><span style="overflow-wrap:anywhere">${esc(path)}</span>
    <div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap"><button class="t-btn" data-close>Fermer</button><button class="t-btn" data-folder>Afficher dans le dossier</button><button class="t-btn t-btn-primary" data-edit>Ouvrir dans le montage</button></div>`);
  const on = (s: string, fn: () => void) => { (box.querySelector(s) as HTMLElement).onclick = fn; };
  on('[data-close]', close);
  on('[data-folder]', () => { void rustApi.photoOpenFolder(path.slice(0, Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/')))).catch((e) => host.showToast(errText(e))); });
  on('[data-edit]', () => { close(); void host.openInEditor(path); });
}
