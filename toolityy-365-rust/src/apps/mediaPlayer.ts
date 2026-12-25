import { FolderFileEntry, rustApi, SubtitleSearchHit } from '../api/tauriBridge';
import { MediaTracks, videoTools } from '../api/videoTools';
import { MIN_DURATION, resumeStore } from './resumeStore';

export interface MediaPlayerController {
  openMediaPath: (filePath: string, refreshFolder?: boolean, startAtSec?: number) => Promise<void>;
}

const esc = (s: string) =>
  String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m] || m));

function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

interface SubCue { start: number; end: number; text: string; }

export function parseSrtOrVtt(raw: string): SubCue[] {
  const cues: SubCue[] = [];
  const norm = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const blocks = norm.split(/\n[ \t]*\n/);
  const toSec = (t: string): number => {
    const clean = t.trim().replace(',', '.');
    const parts = clean.split(':').map(Number);
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return 0;
  };
  for (const blk of blocks) {
    const lines = blk.trim().split('\n');
    const timeIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeIdx < 0) continue;
    const [a, b] = lines[timeIdx].split('-->');
    const start = toSec(a);
    const end = toSec((b || '').trim().split(/\s+/)[0]);
    const text = lines.slice(timeIdx + 1).join('\n').replace(/<[^>]+>|\{\\[^}]*\}/g, '').trim();
    if (text && end > start) cues.push({ start, end, text });
  }
  return cues;
}

/** Subtitle file of a video: same name, optionally followed by a language ("Film.fr.srt"). */
export function findSubtitle<T extends { name: string }>(mediaName: string, subs: T[]): T | undefined {
  const stem = mediaName.replace(/\.[^.]+$/, '').toLowerCase();
  const base = (s: T) => s.name.replace(/\.[^.]+$/, '').toLowerCase();
  // "Film 1" must not pick up "Film 10" or "Film 1 bis".
  return subs.find((s) => base(s) === stem) || subs.find((s) => base(s).startsWith(stem) && /^[._\-([]/.test(base(s).slice(stem.length)));
}

/** Order of episodes as people number them: "2" before "10". */
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'fr', { numeric: true, sensitivity: 'base' });

const EQ_BANDS = [
  { freq: 60, label: '60 Hz' },
  { freq: 250, label: '250 Hz' },
  { freq: 1000, label: '1 kHz' },
  { freq: 4000, label: '4 kHz' },
  { freq: 8000, label: '8 kHz' },
  { freq: 16000, label: '16 kHz' }
];

const EQ_PRESETS: Record<string, number[]> = {
  flat: [0, 0, 0, 0, 0, 0],
  cinema: [5, 3, 0, 2, 4, 3],
  voice: [-2, 1, 5, 4, 1, -1],
  bass: [7, 5, 1, 0, 0, 0],
  classic: [3, 2, 0, 1, 3, 4],
  rock: [5, 2, -1, 3, 5, 4]
};

/** Settings found again at the next start. */
interface PlayerSettings { vol: number; muted: boolean; eq: number[]; preset: string; shuffle: boolean; loop: 'none' | 'one' | 'all'; subSize: number; subColor: string }
const SETTINGS_KEY = 'media_settings';

/** HLS (.m3u8) is read by some web engines only: ask instead of promising. */
const readsHls = () => Boolean(document.createElement('video').canPlayType?.('application/vnd.apple.mpegurl'));

export function mountMediaPlayer(
  root: HTMLElement,
  opts: { showToast: (m: string) => void; downloadBlob: (b: Blob, n: string) => Promise<void> }
): MediaPlayerController {
  const { showToast, downloadBlob } = opts;

  let currentPath: string | null = null;
  let currentName = '';
  let playlist: FolderFileEntry[] = [];
  let playIdx = -1;
  let isAudioOnly = false;
  let loopMode: 'none' | 'one' | 'all' = 'none';
  let shuffle = false;
  let loopA: number | null = null;
  let loopB: number | null = null;

  // Video retouch state
  let vBri = 100, vCon = 100, vSat = 100, vSepia = 0, vGray = 0, vRot = 0, vFlipH = false, vAspect = 'contain';

  // Subtitles state
  let cues: SubCue[] = [];
  let subOffsetSec = 0;
  let subFontSize = 24;
  let subColor = '#ffffff';
  let subEnabled = true;
  let searchHits: SubtitleSearchHit[] = [];

  // Web Audio API (200% boost + 6-band EQ + Spectrum visualizer)
  let audioCtx: AudioContext | null = null;
  let gainNode: GainNode | null = null;
  let eqFilters: BiquadFilterNode[] = [];
  let analyser: AnalyserNode | null = null;
  let audioConnected = false;

  // Recorder for saving retouched video clip
  let recorder: MediaRecorder | null = null;
  let recChunks: Blob[] = [];
  let recRaf = 0;

  const hls = readsHls();

  root.innerHTML = `
    <div class="mp-shell" id="mpShell">
      <div class="mp-topbar">
        <button type="button" class="t-btn t-btn-primary t-btn-sm" id="mpOpenBtn">📂 Ouvrir vidéo / musique</button>
        <button type="button" class="t-btn t-btn-sm" id="mpAddPlBtn">+ Ajouter à la liste</button>
        <button type="button" class="t-btn t-btn-sm" id="mpStreamBtn" title="Ouvrir un flux réseau (HTTP, HTTPS${hls ? ', HLS .m3u8' : ''}, radio MP3/AAC…)">📡 Flux réseau</button>
        <span id="mpTitleLabel" style="font-weight:700;font-size:0.86rem;color:var(--t-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:340px;">Aucun média chargé</span>
        <div class="t-row" style="margin-left:auto;">
          <button type="button" class="t-btn t-btn-sm" id="mpFixCodecBtn" title="Si le son ou l’image ne s’affiche pas, convertir automatiquement pour une lecture parfaite">🔧 Pas de son / image ?</button>
          <button type="button" class="t-btn t-btn-sm" id="mpSnapBtn" title="Prendre une photo de l’image actuelle">📸 Capture photo</button>
          <button type="button" class="t-btn t-btn-sm" id="mpRecBtn" title="Enregistrer un extrait vidéo avec vos retouches">⏺ Enregistrer extrait</button>
          <button type="button" class="t-btn t-btn-sm" id="mpPipBtn" title="Fenêtre flottante">🗗 Mini-lecteur</button>
          <button type="button" class="t-btn t-btn-sm" id="mpFullBtn" title="Plein écran (F)">⛶ Plein écran</button>
        </div>
      </div>

      <div id="mpCodecBanner" style="display:none;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:8px 14px;background:rgba(217,119,6,0.22);border-bottom:1px solid rgba(245,158,11,0.45);color:#fef3c7;font-size:0.82rem;">
        <span id="mpCodecMsg">⚠️ Cette vidéo utilise un format audio ou image particulier (MKV, AC3, H.265, AVI…).</span>
        <div class="t-row">
          <button type="button" class="t-btn t-btn-primary t-btn-sm" id="mpAutoFixFast">🔧 Réparer le son (rapide)</button>
          <button type="button" class="t-btn t-btn-sm" id="mpAutoFixFull">🎬 Réparer image + son (complet)</button>
        </div>
      </div>

      <div id="mpResumeBar" style="display:none;align-items:center;gap:10px;flex-wrap:wrap;padding:6px 14px;font-size:0.82rem;">
        <span id="mpResumeMsg"></span>
        <button type="button" class="t-btn t-btn-sm" id="mpRestart">Recommencer du début</button>
        <button type="button" class="t-btn t-btn-sm" id="mpResumeClose" title="Fermer" aria-label="Fermer">✕</button>
      </div>

      <div class="mp-main">
        <!-- VIDEO / AUDIO STAGE -->
        <div class="mp-stage" id="mpStage">
          <div id="mpEmpty" style="text-align:center;max-width:520px;padding:28px;">
            <div style="font-size:3.2rem;margin-bottom:10px;">🎬</div>
            <h2 style="margin:0 0 8px;color:#fff;">Lecteur Vidéo &amp; Flux Réseau</h2>
            <p style="color:#94a3b8;font-size:0.88rem;line-height:1.5;margin:0 0 18px;">
              Lisez vos films, séries et musiques (MP4, MKV, WebM, MOV, AVI, MP3, FLAC, WAV…) ou ouvrez un flux réseau direct (HTTP/HTTPS${hls ? ', HLS' : ''}, radio Web), avec sous-titres automatiques, son jusqu’à 200 % et retouche en direct. MKV, AVI, HEVC et WMA demandent un moteur vidéo, téléchargé une seule fois (Internet nécessaire).
            </p>
            <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;margin-bottom:16px;">
              <button type="button" class="t-btn t-btn-primary" id="mpEmptyOpen">📂 Ouvrir une vidéo ou musique</button>
            </div>
            <div style="display:flex;gap:8px;max-width:480px;margin:0 auto;">
              <input type="url" id="mpStreamUrlInput" class="t-input" placeholder="Ouvrir un flux réseau (https://… .mp4${hls ? ', .m3u8' : ''}, radio…)" style="flex:1;background:rgba(15,23,42,0.85);color:#fff;border-color:#334155;" />
              <button type="button" class="t-btn t-btn-sm" id="mpStreamUrlGo">📡 Lire le flux</button>
            </div>
          </div>

          <video id="mpVideo" style="display:none;width:100%;height:100%;object-fit:contain;" crossorigin="anonymous"></video>
          <video id="mpRadio" style="display:none;width:100%;height:100%;object-fit:contain;"></video>
          <canvas id="mpAudioViz" width="840" height="320" style="display:none;width:90%;max-width:840px;height:300px;border-radius:14px;background:#090d16;border:1px solid #1e293b;"></canvas>
          <div id="mpSubOverlay" class="mp-sub-overlay" style="display:none;"></div>
        </div>

        <!-- RIGHT SIDEBAR (TABS: PLAYLIST / SOUS-TITRES AUTO / RETOUCHE VIDÉO / SON & ÉGALISEUR) -->
        <aside class="mp-side">
          <div class="mp-side-tabs">
            <button type="button" class="mp-stab active" data-mst="playlist">📜 Liste</button>
            <button type="button" class="mp-stab" data-mst="subs">💬 Sous-titres</button>
            <button type="button" class="mp-stab" data-mst="video">🎨 Retouche</button>
            <button type="button" class="mp-stab" data-mst="audio">🎚️ Son / EQ</button>
          </div>

          <!-- TAB 1: PLAYLIST -->
          <div class="mp-spane" id="mpPane-playlist">
            <div class="t-row" style="margin-bottom:8px;">
              <button type="button" class="t-btn t-btn-sm" id="mpShufBtn">🔀 Aléatoire : Non</button>
              <button type="button" class="t-btn t-btn-sm" id="mpLoopBtn">🔁 Boucle : Non</button>
            </div>
            <div class="mu-card-box" style="margin-bottom:8px;">
              <div class="t-muted" style="font-size:0.74rem;margin-bottom:5px;">Répéter un passage (Boucle A → B)</div>
              <div class="t-row">
                <button type="button" class="t-btn t-btn-sm" id="mpSetA">Début A</button>
                <button type="button" class="t-btn t-btn-sm" id="mpSetB">Fin B</button>
                <button type="button" class="t-btn t-btn-sm" id="mpClrAB">Effacer</button>
              </div>
              <div id="mpABLabel" style="font-size:0.72rem;color:var(--t-accent);margin-top:4px;"></div>
            </div>
            <div id="mpPlaylistItems" style="display:flex;flex-direction:column;gap:5px;"></div>
            <div class="mu-card-box" style="margin-top:10px;">
              <label style="display:flex;gap:8px;align-items:center;font-size:0.78rem;"><input type="checkbox" id="mpResumeOn" checked /> Reprendre les vidéos où je les ai laissées</label>
              <div class="t-muted" style="font-size:0.72rem;margin:4px 0 6px;">Les positions restent sur cet ordinateur.</div>
              <button type="button" class="t-btn t-btn-sm" id="mpResumeClear">Effacer les positions</button>
            </div>
          </div>

          <!-- TAB 2: SUBTITLES + AUTO ONLINE SEARCH -->
          <div class="mp-spane" id="mpPane-subs" style="display:none;">
            <div id="mpSubTrackBox" style="display:none;margin-bottom:10px;">
              <label class="t-label" for="mpSubTrack">Sous-titres contenus dans la vidéo</label>
              <select class="t-select" id="mpSubTrack"></select>
            </div>
            <div style="font-size:0.76rem;font-weight:700;color:var(--t-accent);margin-bottom:6px;">🔍 RECHERCHE AUTOMATIQUE EN LIGNE</div>
            <input class="t-input" id="mpSubQuery" placeholder="Titre du film ou de la série…" style="margin-bottom:6px;" />
            <div class="t-row" style="margin-bottom:8px;">
              <select class="t-select" id="mpSubLang" style="flex:1;">
                <option value="fre">🇫🇷 Français</option>
                <option value="eng">🇬🇧 Anglais</option>
                <option value="spa">🇪🇸 Espagnol</option>
                <option value="ger">🇩🇪 Allemand</option>
                <option value="ita">🇮🇹 Italien</option>
                <option value="por">🇵🇹 Portugais</option>
                <option value="ara">🇸🇦 Arabe</option>
              </select>
              <button type="button" class="t-btn t-btn-primary t-btn-sm" id="mpSubSearchBtn">🔍 Chercher</button>
            </div>
            <div id="mpSubResults" style="display:flex;flex-direction:column;gap:5px;max-height:190px;overflow-y:auto;margin-bottom:10px;"></div>

            <div style="border-top:1px solid var(--t-border);padding-top:8px;">
              <div class="t-row" style="margin-bottom:8px;">
                <button type="button" class="t-btn t-btn-sm" id="mpSubLoadBtn">📂 Charger un .srt / .vtt</button>
                <label style="font-size:0.78rem;"><input type="checkbox" id="mpSubToggle" checked /> Afficher</label>
              </div>
              <div style="font-size:0.76rem;margin-bottom:4px;">Synchronisation : <strong id="mpSubOffLbl">0.0 s</strong></div>
              <div class="t-row" style="margin-bottom:8px;">
                <button type="button" class="t-btn t-btn-sm" id="mpSubMinus">−0.5 s</button>
                <button type="button" class="t-btn t-btn-sm" id="mpSubZero">0</button>
                <button type="button" class="t-btn t-btn-sm" id="mpSubPlus">+0.5 s</button>
              </div>
              <label class="t-label">Taille (<span id="mpSubSzLbl">24</span> px)</label>
              <input type="range" id="mpSubSize" min="14" max="48" value="24" style="width:100%;" />
              <div class="t-row" style="margin-top:6px;">
                <span style="font-size:0.76rem;">Couleur :</span>
                <button type="button" class="t-btn t-btn-sm" data-subc="#ffffff">Blanc</button>
                <button type="button" class="t-btn t-btn-sm" data-subc="#fde047">Jaune</button>
                <button type="button" class="t-btn t-btn-sm" data-subc="#38bdf8">Bleu</button>
              </div>
            </div>
          </div>

          <!-- TAB 3: LIVE VIDEO RETOUCH -->
          <div class="mp-spane" id="mpPane-video" style="display:none;">
            <div style="font-size:0.76rem;font-weight:700;color:var(--t-accent);margin-bottom:8px;">🎨 RETOUCHE VIDÉO EN DIRECT</div>
            <label class="t-label">Luminosité (<span id="mvBriV">100</span>%)</label>
            <input type="range" id="mvBri" min="30" max="200" value="100" style="width:100%;" />
            <label class="t-label" style="margin-top:5px;">Contraste (<span id="mvConV">100</span>%)</label>
            <input type="range" id="mvCon" min="30" max="200" value="100" style="width:100%;" />
            <label class="t-label" style="margin-top:5px;">Couleurs / Saturation (<span id="mvSatV">100</span>%)</label>
            <input type="range" id="mvSat" min="0" max="220" value="100" style="width:100%;" />
            <label class="t-label" style="margin-top:5px;">Chaleur / Sépia (<span id="mvSepV">0</span>%)</label>
            <input type="range" id="mvSep" min="0" max="100" value="0" style="width:100%;" />
            <label style="display:flex;gap:8px;align-items:center;margin:8px 0;font-size:0.8rem;"><input type="checkbox" id="mvGray" /> Mode Noir &amp; Blanc</label>

            <div class="t-row" style="margin-bottom:8px;">
              <button type="button" class="t-btn t-btn-sm" id="mvRotBtn">↻ Pivoter 90°</button>
              <button type="button" class="t-btn t-btn-sm" id="mvFlipBtn">⇄ Miroir</button>
            </div>
            <label class="t-label">Format d’affichage</label>
            <select class="t-select" id="mvAsp" style="margin-bottom:8px;">
              <option value="contain">Automatique (sans couper)</option>
              <option value="cover">Remplir tout l’écran</option>
              <option value="fill">Étirer plein cadre</option>
            </select>
            <button type="button" class="t-btn t-btn-sm" id="mvReset" style="width:100%;">↺ Réinitialiser les réglages</button>
          </div>

          <!-- TAB 4: AUDIO BOOST 200% + 6-BAND EQUALIZER -->
          <div class="mp-spane" id="mpPane-audio" style="display:none;">
            <div id="mpAudTrackBox" style="display:none;margin-bottom:10px;">
              <label class="t-label" for="mpAudTrack">Piste audio (langue)</label>
              <select class="t-select" id="mpAudTrack"></select>
            </div>
            <div style="font-size:0.76rem;font-weight:700;color:var(--t-accent);margin-bottom:6px;">🔊 AMPLIFICATEUR &amp; ÉGALISEUR</div>
            <label class="t-label">Volume amplifié (<span id="maBoostV">100</span>% — jusqu’à 200 %)</label>
            <input type="range" id="maBoost" min="0" max="200" value="100" style="width:100%;margin-bottom:10px;" />

            <label class="t-label">Ambiance sonore</label>
            <select class="t-select" id="maPreset" style="margin-bottom:10px;">
              <option value="flat">Normal (Plat)</option>
              <option value="cinema">Cinéma</option>
              <option value="voice">Voix claires (Dialogues)</option>
              <option value="bass">Basses renforcées</option>
              <option value="classic">Classique</option>
              <option value="rock">Rock / Dynamique</option>
            </select>

            <div id="maEqSliders" style="display:flex;flex-direction:column;gap:6px;">
              ${EQ_BANDS.map((b, i) => `
                <div style="display:flex;align-items:center;gap:8px;font-size:0.74rem;">
                  <span style="width:48px;flex-shrink:0;color:var(--t-muted);">${b.label}</span>
                  <input type="range" data-eq="${i}" min="-12" max="12" value="0" style="flex:1;min-width:0;" />
                  <span id="eqVal${i}" class="mu-eq-val" style="width:46px;">0 dB</span>
                </div>
              `).join('')}
            </div>
          </div>
        </aside>
      </div>

      <!-- BOTTOM VLC-STYLE CONTROL BAR -->
      <div class="mp-controls">
        <div class="t-row" style="width:100%;margin-bottom:6px;">
          <span id="mpCurTime" class="t-mono" style="min-width:54px;">00:00</span>
          <input type="range" id="mpSeek" min="0" max="1000" value="0" style="flex:1;cursor:pointer;" />
          <span id="mpDurTime" class="t-mono" style="min-width:54px;text-align:right;">00:00</span>
        </div>
        <div class="t-between" style="width:100%;">
          <div class="t-row">
            <button type="button" class="t-btn t-btn-sm" id="mpPrevBtn" title="Précédent">⏮</button>
            <button type="button" class="t-btn t-btn-sm" id="mpBack10" title="Reculer 10s">⏪ 10s</button>
            <button type="button" class="t-btn t-btn-primary t-btn-sm" id="mpPlayBtn" style="min-width:86px;">▶ Lire</button>
            <button type="button" class="t-btn t-btn-sm" id="mpFwd10" title="Avancer 10s">10s ⏩</button>
            <button type="button" class="t-btn t-btn-sm" id="mpFrameBtn" title="Image suivante (E)">⏭ 1 img</button>
            <button type="button" class="t-btn t-btn-sm" id="mpNextBtn" title="Suivant">⏭</button>
          </div>
          <div class="t-row">
            <label style="font-size:0.75rem;color:var(--t-muted);">Vitesse :</label>
            <select class="t-select" id="mpSpeed" style="width:auto;padding:3px 7px;font-size:0.76rem;">
              <option value="0.25">0.25×</option><option value="0.5">0.5×</option><option value="0.75">0.75×</option>
              <option value="1" selected>1× (Normal)</option><option value="1.25">1.25×</option>
              <option value="1.5">1.5×</option><option value="2">2×</option><option value="3">3×</option>
            </select>
            <button type="button" class="t-btn t-btn-sm" id="mpMuteBtn" title="Couper ou remettre le son (M)">🔊</button>
            <input type="range" id="mpVol" min="0" max="200" value="100" style="width:105px;" title="Volume jusqu'à 200 % (flèches haut et bas)" />
            <span id="mpVolLbl" style="font-size:0.74rem;min-width:36px;">100%</span>
          </div>
        </div>
      </div>
    </div>
  `;

  const $ = <T extends HTMLElement>(s: string) => root.querySelector(s) as T;
  const video = $<HTMLVideoElement>('#mpVideo');
  const vizCanvas = $<HTMLCanvasElement>('#mpAudioViz');
  // Plain player for streams that refuse cross-origin reading: it never goes through the
  // equalizer, which would mute them.
  const radio = $<HTMLVideoElement>('#mpRadio');
  let radioOn = false;
  const player = () => (radioOn ? radio : video);
  function stopRadio() {
    if (!radioOn) return;
    radioOn = false;
    radio.pause();
    radio.removeAttribute('src');
    radio.load();
    radio.style.display = 'none';
  }
  const subOverlay = $('#mpSubOverlay');

  function initWebAudio() {
    if (audioConnected) return;
    try {
      audioCtx = new AudioContext();
      const src = audioCtx.createMediaElementSource(video);
      gainNode = audioCtx.createGain();
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 128;

      let prev: AudioNode = src;
      eqFilters = EQ_BANDS.map((b) => {
        const f = audioCtx!.createBiquadFilter();
        f.type = 'peaking';
        f.frequency.value = b.freq;
        f.Q.value = 1.1;
        f.gain.value = 0;
        prev.connect(f);
        prev = f;
        return f;
      });
      prev.connect(gainNode);
      gainNode.connect(analyser);
      analyser.connect(audioCtx.destination);
      audioConnected = true;
      eqFilters.forEach((flt, i) => { flt.gain.value = Number(root.querySelector<HTMLInputElement>(`[data-eq="${i}"]`)?.value) || 0; });
      setVolumePct(Number($<HTMLInputElement>('#mpVol').value));
      startSpectrum();
    } catch {
      if (!audioConnected) { audioCtx?.close().catch(() => {}); audioCtx = null; gainNode = null; analyser = null; eqFilters = []; }
    }
  }

  let spectrumRunning = false;
  let spectrumData: Uint8Array<ArrayBuffer> | null = null;

  function startSpectrum() {
    if (spectrumRunning) return;
    spectrumRunning = true;
    requestAnimationFrame(drawAudioSpectrum);
  }

  function drawAudioSpectrum() {
    // The loop only lives while audio is actually playing on screen:
    // previously it rescheduled itself at 60 fps for the whole session,
    // even during video playback or while the view was hidden.
    if (!isAudioOnly || !analyser || video.paused || !root.classList.contains('active')) { spectrumRunning = false; return; }
    requestAnimationFrame(drawAudioSpectrum);
    const ctx = vizCanvas.getContext('2d');
    if (!ctx) return;
    if (!spectrumData || spectrumData.length !== analyser.frequencyBinCount) spectrumData = new Uint8Array(analyser.frequencyBinCount);
    const data = spectrumData;
    analyser.getByteFrequencyData(data);
    ctx.fillStyle = '#090d16';
    ctx.fillRect(0, 0, vizCanvas.width, vizCanvas.height);
    const barW = (vizCanvas.width - 40) / data.length;
    for (let i = 0; i < data.length; i++) {
      const h = (data[i] / 255) * (vizCanvas.height - 60);
      const grad = ctx.createLinearGradient(0, vizCanvas.height, 0, vizCanvas.height - h);
      grad.addColorStop(0, '#2563eb');
      grad.addColorStop(1, '#38bdf8');
      ctx.fillStyle = grad;
      ctx.fillRect(20 + i * barW, vizCanvas.height - 25 - h, barW - 3, h);
    }
    ctx.fillStyle = '#cbd5e1';
    ctx.font = 'bold 16px Segoe UI';
    ctx.fillText(`🎵 ${currentName}`, 22, 32);
  }

  function applyVideoFilters() {
    video.style.filter = `brightness(${vBri}%) contrast(${vCon}%) saturate(${vSat}%) sepia(${vSepia}%) grayscale(${vGray}%)`;
    video.style.transform = `rotate(${vRot}deg) scaleX(${vFlipH ? -1 : 1})`;
    video.style.objectFit = vAspect;
  }

  function setVolumePct(pct: number) {
    const clamped = Math.max(0, Math.min(200, pct));
    $<HTMLInputElement>('#mpVol').value = String(clamped);
    $<HTMLInputElement>('#maBoost').value = String(clamped);
    $('#mpVolLbl').textContent = `${clamped}%`;
    $('#maBoostV').textContent = `${clamped}`;
    if (gainNode) {
      video.volume = 1;
      gainNode.gain.value = clamped / 100;
    } else {
      video.volume = Math.min(1, clamped / 100);
    }
    radio.volume = Math.min(1, clamped / 100);
    $('#mpMuteBtn').textContent = clamped === 0 || video.muted ? '🔇' : (clamped > 100 ? '📢' : '🔊');
  }

  // ---- Settings kept from one time to the next ----
  let settingsTouched = false;
  let settingsTimer = 0;
  function saveSettings() {
    settingsTouched = true;
    window.clearTimeout(settingsTimer);
    settingsTimer = window.setTimeout(() => {
      const s: PlayerSettings = {
        vol: Number($<HTMLInputElement>('#mpVol').value), muted: video.muted,
        eq: EQ_BANDS.map((_, i) => Number(root.querySelector<HTMLInputElement>(`[data-eq="${i}"]`)?.value) || 0),
        preset: $<HTMLSelectElement>('#maPreset').value, shuffle, loop: loopMode, subSize: subFontSize, subColor
      };
      rustApi.storeSet(SETTINGS_KEY, s).catch(() => {});
    }, 400);
  }
  function setEq(i: number, g: number) {
    const sl = root.querySelector<HTMLInputElement>(`[data-eq="${i}"]`);
    if (sl) sl.value = String(g);
    const lbl = root.querySelector(`#eqVal${i}`);
    if (lbl) lbl.textContent = `${g > 0 ? '+' : ''}${g} dB`;
    if (eqFilters[i]) eqFilters[i].gain.value = g;
  }
  function showModes() {
    $('#mpShufBtn').textContent = `🔀 Aléatoire : ${shuffle ? 'Oui' : 'Non'}`;
    $('#mpLoopBtn').textContent = `🔁 Boucle : ${loopMode === 'none' ? 'Non' : loopMode === 'all' ? 'Liste' : '1 piste'}`;
  }
  function setMuted(m: boolean) {
    video.muted = m; radio.muted = m;
    setVolumePct(Number($<HTMLInputElement>('#mpVol').value));
  }
  async function loadSettings() {
    const s = await rustApi.storeGet<Partial<PlayerSettings> | null>(SETTINGS_KEY, null).catch(() => null);
    if (!s || settingsTouched) return;
    const num = (v: unknown, min: number, max: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : d);
    if (Array.isArray(s.eq)) EQ_BANDS.forEach((_, i) => setEq(i, num(s.eq![i], -12, 12, 0)));
    if (s.preset && s.preset in EQ_PRESETS) $<HTMLSelectElement>('#maPreset').value = s.preset;
    shuffle = s.shuffle === true;
    if (s.loop === 'one' || s.loop === 'all') loopMode = s.loop;
    subFontSize = num(s.subSize, 14, 48, 24);
    $<HTMLInputElement>('#mpSubSize').value = String(subFontSize);
    $('#mpSubSzLbl').textContent = String(subFontSize);
    if (/^#[0-9a-f]{6}$/i.test(String(s.subColor))) subColor = String(s.subColor);
    showModes();
    setVolumePct(num(s.vol, 0, 200, 100));
    setMuted(s.muted === true);
  }

  // ---- Resume a video where it was left ----
  let srcSeq = -1; // opening whose file is really in the player
  let lastSaved = 0;
  function savePosition() {
    if (!currentPath || isAudioOnly || srcSeq !== openSeq) return;
    lastSaved = Date.now();
    void resumeStore.save(currentPath, getCurrentTimeSec(), getTotalDurationSec());
  }
  const hideResume = () => { $('#mpResumeBar').style.display = 'none'; };

  // ---- Audio and subtitle tracks held in the file ----
  let audioTrack = 0;
  let naturalMode: 'direct' | 'audio' | 'full' = 'direct';
  const trackName = (tr: { lang: string; title: string; codec: string }, i: number) => {
    let lang = '';
    try { lang = tr.lang && tr.lang !== 'und' ? new Intl.DisplayNames(['fr'], { type: 'language' }).of(tr.lang) || tr.lang : ''; } catch { lang = tr.lang; }
    return [`${i + 1}. ${lang || 'Langue inconnue'}`, tr.title].filter(Boolean).join(' – ');
  };
  async function loadTracks(filePath: string, seq: number) {
    const tr: MediaTracks | null = await videoTools.tracks(filePath).catch(() => null);
    if (seq !== openSeq || !tr) return;
    if (tr.audio?.length > 1) {
      $('#mpAudTrack').innerHTML = tr.audio.map((a, i) => `<option value="${a.index}">${esc(trackName(a, i))}</option>`).join('');
      $('#mpAudTrackBox').style.display = 'block';
    }
    if (tr.subs?.length) {
      $('#mpSubTrack').innerHTML = '<option value="">Aucun</option>' + tr.subs.map((s, i) => `<option value="${s.index}"${s.text ? '' : ' disabled'}>${esc(trackName(s, i))}${s.text ? '' : ' (en images : non lisible)'}</option>`).join('');
      $('#mpSubTrackBox').style.display = 'block';
    }
  }

  function renderPlaylist() {
    const box = $('#mpPlaylistItems');
    if (!playlist.length) {
      box.innerHTML = '<p class="t-muted" style="color:#94a3b8;">Ouvrez un fichier vidéo ou audio pour remplir automatiquement la liste.</p>';
      return;
    }
    box.innerHTML = playlist.map((f, idx) => `
      <button type="button" class="mp-pl-item ${idx === playIdx ? 'active' : ''}" data-pl-i="${idx}" title="${esc(f.name)}">
        ${idx === playIdx ? '▶ ' : `${idx + 1}. `}${esc(f.name)}
      </button>
    `).join('');
    box.querySelectorAll<HTMLButtonElement>('[data-pl-i]').forEach((b) => {
      b.addEventListener('click', () => {
        const i = Number(b.dataset.plI);
        if (playlist[i]) openMediaPath(playlist[i].path, false);
      });
    });
  }

  function cleanMovieQuery(name: string): string {
    return name
      .replace(/\.[^.]+$/, '')
      .replace(/[\._-]+/g, ' ')
      .replace(/\b(1080p|720p|2160p|4k|x264|x265|hevc|bluray|webrip|web-dl|french|truefrench|vostfr|multi|aac|dts|hdrip)\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  let isFixingCodec = false;
  let playbackMode: 'direct' | 'audio' | 'full' = 'direct';
  let liveBaseOffsetSec = 0;
  let probedDurationSec = 0;
  let userSeeking = false;
  let openSeq = 0;
  let streamUrl = '';
  let shuffleDone = new Set<string>();

  // Loading a source resets the speed to the default one: the selector would lie.
  function applySpeed() {
    const v = Number($<HTMLSelectElement>('#mpSpeed').value) || 1;
    for (const el of [video, radio]) { el.defaultPlaybackRate = v; el.playbackRate = v; }
  }

  function setSubOffset(sec: number) {
    subOffsetSec = sec;
    $('#mpSubOffLbl').textContent = `${sec.toFixed(1)} s`;
  }

  function syncPlayBtn() { $('#mpPlayBtn').textContent = player().paused ? '▶ Lire' : '⏸ Pause'; }

  /** Next entry of the list, or -1 at the end. In shuffle each file is played once per round. */
  function nextIndex(manual: boolean): number {
    if (!playlist.length) return -1;
    if (shuffle && playlist.length > 1) {
      const pool = (all: boolean) => playlist.map((_, i) => i).filter((i) => i !== playIdx && (all || !shuffleDone.has(playlist[i].path)));
      let left = pool(false);
      if (!left.length) {
        if (loopMode !== 'all' && !manual) return -1;
        shuffleDone = new Set();
        left = pool(true);
      }
      return left[Math.floor(Math.random() * left.length)];
    }
    if (playIdx + 1 < playlist.length) return playIdx + 1;
    return loopMode === 'all' || manual ? 0 : -1;
  }

  function getCurrentTimeSec(): number {
    const at = player().currentTime;
    const raw = Number.isFinite(at) ? at : 0;
    return playbackMode === 'direct' ? raw : liveBaseOffsetSec + raw;
  }

  function getTotalDurationSec(): number {
    if (probedDurationSec > 0) return probedDurationSec;
    const d = player().duration;
    return Number.isFinite(d) && d > 0 ? d : 0;
  }

  let liveSeq = 0;
  async function startLiveStream(mode: 'audio' | 'full', atSec: number) {
    if (!currentPath) return;
    playbackMode = mode;
    liveBaseOffsetSec = Math.max(0, atSec);
    const seq = openSeq;
    const live = ++liveSeq;
    const path = currentPath;
    const liveUrl = `${await rustApi.mediaLiveUrl(path, liveBaseOffsetSec, mode)}&a=${audioTrack}&cb=${Date.now()}`;
    if (seq !== openSeq || live !== liveSeq) return; // another file or position was asked meanwhile
    // The copied picture starts on the key image before the requested time: without the real
    // start, the clock and the subtitles would be ahead by several seconds.
    if (mode === 'audio' && !isAudioOnly && liveBaseOffsetSec > 0.1) {
      const asked = liveBaseOffsetSec;
      void videoTools.liveStart(path, asked).then((real) => {
        if (seq === openSeq && live === liveSeq && Number.isFinite(real) && real !== null) liveBaseOffsetSec = real;
      }).catch(() => {});
    }
    video.pause();
    video.removeAttribute('src');
    video.load();
    video.src = liveUrl;
    srcSeq = seq;
    video.load();
    applySpeed();
    initWebAudio();
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    video.play().catch(syncPlayBtn);
  }

  async function seekToSec(targetSec: number) {
    const d = getTotalDurationSec();
    const clamped = Math.max(0, d > 0 ? Math.min(d, targetSec) : targetSec);
    if (playbackMode === 'direct') {
      player().currentTime = clamped;
    } else {
      await startLiveStream(playbackMode, clamped);
    }
  }

  async function fixVideoCompatibility(forceFullVideo: boolean) {
    if (!currentPath || isFixingCodec) return;
    isFixingCodec = true;
    const seq = openSeq;
    const banner = $('#mpCodecBanner');
    const msgEl = $('#mpCodecMsg');
    banner.style.display = 'flex';
    try {
      const hasFfmpeg = await rustApi.mediaFfmpegStatus();
      if (!hasFfmpeg) {
        msgEl.textContent = '⬇️ Téléchargement du moteur vidéo universel (une seule fois, connexion Internet nécessaire)…';
        showToast('Téléchargement du moteur vidéo universel…');
        await rustApi.mediaInstallFfmpeg();
      }
      if (seq !== openSeq) return;
      const mode: 'audio' | 'full' = forceFullVideo ? 'full' : 'audio';
      const resumeAt = getCurrentTimeSec();
      await startLiveStream(mode, resumeAt);
      banner.style.display = 'none';
      showToast(forceFullVideo ? '🎬 Lecture universelle image + son démarrée en direct !' : '🔊 Lecture universelle audio démarrée en direct !');
    } catch (err) {
      msgEl.textContent = `⚠️ Impossible de décoder automatiquement : ${String(err)}`;
      showToast('Erreur : ' + String(err));
    } finally {
      isFixingCodec = false;
    }
  }

  $('#mpFixCodecBtn').addEventListener('click', () => {
    if (!currentPath) return showToast('Ouvrez d’abord une vidéo.');
    const banner = $('#mpCodecBanner');
    $('#mpCodecMsg').textContent = '🔧 Lecture en direct instantanée : choisissez « Réparer le son » ou « Réparer image + son » sans aucune attente.';
    banner.style.display = banner.style.display === 'flex' ? 'none' : 'flex';
  });
  $('#mpAutoFixFast').addEventListener('click', () => fixVideoCompatibility(false));
  $('#mpAutoFixFull').addEventListener('click', () => fixVideoCompatibility(true));

  async function openMediaPath(filePath: string, refreshFolder = true, startAtSec = 0) {
    savePosition(); // of the video being left
    const seq = ++openSeq;
    liveSeq++;
    stopRecording(); // the clip belongs to the file being left
    stopRadio();
    hideResume();
    audioTrack = 0;
    $('#mpAudTrackBox').style.display = 'none';
    $('#mpSubTrackBox').style.display = 'none';
    video.pause();
    currentPath = filePath;
    streamUrl = '';
    currentName = filePath.split(/[\\/]/).pop() || filePath;
    isAudioOnly = /\.(mp3|wav|flac|ogg|m4a|aac|opus|wma)$/i.test(currentName);
    cues = []; // the previous film's subtitles
    setSubOffset(0);
    shuffleDone.add(filePath);
    if (!video.hasAttribute('crossorigin')) video.crossOrigin = 'anonymous';
    loopA = null; loopB = null; $('#mpABLabel').textContent = '';
    $('#mpCodecBanner').style.display = 'none';
    playbackMode = 'direct';
    liveBaseOffsetSec = 0;
    probedDurationSec = 0;

    $('#mpEmpty').style.display = 'none';
    video.style.display = isAudioOnly ? 'none' : 'block';
    vizCanvas.style.display = isAudioOnly ? 'block' : 'none';
    $('#mpTitleLabel').textContent = currentName;
    $<HTMLInputElement>('#mpSubQuery').value = cleanMovieQuery(currentName);

    // Smart instant codec detection (50ms) -> auto-selects direct stream or zero-wait live FFmpeg stream!
    let probe = await rustApi.mediaProbe(filePath).catch(() => null);
    if (seq !== openSeq) return;
    if (probe && probe.recommendedMode !== 'direct' && !probe.ffmpegReady) {
      showToast('⬇️ Ce format demande le moteur vidéo universel : téléchargement unique, connexion Internet nécessaire…');
      try {
        await rustApi.mediaInstallFfmpeg();
        probe = await rustApi.mediaProbe(filePath).catch(() => probe);
      } catch (err) { showToast(`Moteur vidéo non installé : ${String(err)}`); }
      if (seq !== openSeq) return;
    }

    if (probe && probe.durationSec > 0) {
      probedDurationSec = probe.durationSec;
      $('#mpDurTime').textContent = fmtTime(probedDurationSec);
    }

    if (!startAtSec && !isAudioOnly && !(probedDurationSec > 0 && probedDurationSec < MIN_DURATION)) {
      const at = await resumeStore.get(filePath);
      if (seq !== openSeq) return;
      if (at > 0 && !(probedDurationSec > 0 && at >= probedDurationSec - 5)) {
        startAtSec = at;
        $('#mpResumeMsg').textContent = `Reprise à ${fmtTime(at)}`;
        $('#mpResumeBar').style.display = 'flex';
        window.setTimeout(() => { if (seq === openSeq) hideResume(); }, 15000);
      }
    }
    naturalMode = probe && probe.ffmpegReady ? probe.recommendedMode as typeof naturalMode : 'direct';

    if (probe && probe.ffmpegReady && probe.recommendedMode !== 'direct') {
      await startLiveStream(probe.recommendedMode, startAtSec || 0);
    } else {
      playbackMode = 'direct';
      const url = await rustApi.mediaStreamUrl(filePath);
      if (seq !== openSeq) return;
      video.src = url;
      srcSeq = seq;
      applySpeed();
      if (startAtSec > 0.2) {
        video.addEventListener('loadedmetadata', () => { if (seq === openSeq) video.currentTime = startAtSec; }, { once: true });
      }
      initWebAudio();
      if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
      video.play().catch(syncPlayBtn);
    }

    if (!isAudioOnly) void loadTracks(filePath, seq);
    const sibs = await rustApi.listSiblingMedia(filePath).catch(() => null);
    if (seq !== openSeq) return;
    if (refreshFolder) {
      const files = [...(sibs?.files || [])];
      // The folder listing skips some formats (WMA, FLV, TS…): keep the opened file in its own list.
      if (!files.some((x) => x.path === filePath)) files.push({ path: filePath, name: currentName, ext: '', size: 0 });
      playlist = files.sort(byName);
      shuffleDone = new Set([filePath]);
    }
    playIdx = playlist.findIndex((x) => x.path === filePath);
    renderPlaylist();

    // Auto-load matching .srt / .vtt subtitle in the same folder!
    const matchSub = findSubtitle(currentName, sibs?.subtitles || []);
    if (!matchSub) return;
    try {
      const found = parseSrtOrVtt(await rustApi.readTextFile(matchSub.path));
      if (seq !== openSeq || !found.length || cues.length) return;
      cues = found;
      showToast(`Sous-titres détectés automatiquement : ${matchSub.name}`);
    } catch {}
  }

  // Side tab switcher
  root.querySelectorAll<HTMLButtonElement>('.mp-stab').forEach((b) => {
    b.addEventListener('click', () => {
      const t = b.dataset.mst || 'playlist';
      root.querySelectorAll('.mp-stab').forEach((x) => x.classList.toggle('active', x === b));
      root.querySelectorAll<HTMLElement>('.mp-spane').forEach((p) => { p.style.display = p.id === `mpPane-${t}` ? 'block' : 'none'; });
    });
  });

  // Off once the mini-player has been closed, until playback starts again.
  let miniOn = false;

  function emitVideoMiniState(active = true) {
    window.dispatchEvent(new CustomEvent('t365-nowplaying', {
      detail: {
        source: 'media',
        active: active && Boolean((currentPath || streamUrl) && player().src),
        title: currentName || '',
        cover: '',
        playing: !player().paused,
        cur: getCurrentTimeSec(),
        dur: getTotalDurationSec()
      }
    }));
  }

  window.addEventListener('t365-miniplayer-cmd', (e: Event) => {
    const d = (e as CustomEvent).detail;
    if (!d || d.source !== 'media') return;
    if (d.cmd === 'toggle') $('#mpPlayBtn').click();
    else if (d.cmd === 'prev') $('#mpPrevBtn').click();
    else if (d.cmd === 'next') $('#mpNextBtn').click();
    else if (d.cmd === 'detach') {
      const at = getCurrentTimeSec();
      player().pause();
      miniOn = false;
      emitVideoMiniState(false);
      if (!currentPath) return showToast('Un flux réseau ne peut pas être détaché dans une fenêtre.');
      rustApi.openAppWindow('media', currentName || 'Lecteur Vidéo', currentPath, at, true)
        .catch((err) => showToast(`Fenêtre non ouverte : ${String(err)}`));
    }
    else if (d.cmd === 'stop') { player().pause(); miniOn = false; emitVideoMiniState(false); }
  });

  // Playback events
  video.addEventListener('timeupdate', () => {
    const t = getCurrentTimeSec();
    const d = getTotalDurationSec();
    if (!userSeeking) {
      $('#mpCurTime').textContent = fmtTime(t);
      $('#mpDurTime').textContent = fmtTime(d);
      if (d > 0) $<HTMLInputElement>('#mpSeek').value = String(Math.min(1000, Math.round((t / d) * 1000)));
    }
    if (!video.paused && Date.now() - lastSaved > 5000) savePosition();
    // pause() also fires this event: it must not bring a closed mini-player back.
    if (miniOn) emitVideoMiniState(true);
    if (loopA !== null && loopB !== null && loopB > loopA && t >= loopB && !video.paused) {
      seekToSec(loopA);
    }
    // Render active subtitle cue
    if (subEnabled && cues.length) {
      const adj = t - subOffsetSec;
      const hit = cues.find((c) => adj >= c.start && adj <= c.end);
      if (hit) {
        subOverlay.style.display = 'block';
        subOverlay.style.fontSize = `${subFontSize}px`;
        subOverlay.style.color = subColor;
        subOverlay.textContent = hit.text;
      } else {
        subOverlay.style.display = 'none';
      }
    } else {
      subOverlay.style.display = 'none';
    }
  });

  video.addEventListener('ended', () => {
    stopRecording();
    if (currentPath && !isAudioOnly && srcSeq === openSeq) void resumeStore.forget(currentPath);
    const abLoop = loopA !== null && loopB !== null && loopB > loopA;
    if (abLoop || loopMode === 'one') {
      // A live stream only holds what follows its starting point: ask for it again.
      seekToSec(abLoop ? loopA! : 0).then(() => video.play()).catch(syncPlayBtn);
      return;
    }
    const nxt = currentPath ? nextIndex(false) : -1;
    if (nxt >= 0) openMediaPath(playlist[nxt].path, false);
    else syncPlayBtn();
  });
  video.addEventListener('play', () => { miniOn = true; syncPlayBtn(); });
  video.addEventListener('pause', () => { syncPlayBtn(); if (!video.ended) savePosition(); });
  window.addEventListener('pagehide', savePosition);
  radio.addEventListener('play', () => { miniOn = true; syncPlayBtn(); });
  radio.addEventListener('pause', syncPlayBtn);
  radio.addEventListener('ended', syncPlayBtn);
  radio.addEventListener('timeupdate', () => {
    if (!radioOn) return;
    const [now, d] = [getCurrentTimeSec(), getTotalDurationSec()];
    if (!userSeeking) {
      $('#mpCurTime').textContent = fmtTime(now);
      $('#mpDurTime').textContent = d > 0 ? fmtTime(d) : 'En direct';
      if (d > 0) $<HTMLInputElement>('#mpSeek').value = String(Math.round((now / d) * 1000));
    }
    if (miniOn) emitVideoMiniState(true);
  });
  radio.addEventListener('error', () => { if (radioOn && radio.src) streamFailed(); });

  video.addEventListener('loadedmetadata', () => {
    if (!isAudioOnly && video.videoWidth === 0 && currentPath && playbackMode !== 'full') {
      fixVideoCompatibility(true);
    }
  });

  video.addEventListener('error', () => {
    if (!currentPath) {
      if (streamUrl && video.src) onStreamError();
      return;
    }
    if (playbackMode !== 'full') {
      fixVideoCompatibility(true);
    } else {
      $('#mpCodecMsg').textContent = '⚠️ Ce fichier vidéo semble endommagé ou illisible.';
      $('#mpCodecBanner').style.display = 'flex';
    }
  });

  // Buttons wiring
  async function pickMedia(addOnly = false) {
    const picked = await rustApi.pickFile(
      [{ name: 'Vidéos & Musiques (tous formats)', extensions: ['mp4', 'mkv', 'webm', 'avi', 'mov', 'm4v', 'wmv', 'flv', 'ts', 'm2ts', 'mpg', 'mpeg', 'vob', '3gp', 'ogv', 'mp3', 'wav', 'flac', 'ogg', 'm4a', 'aac', 'opus', 'wma'] }],
      true
    );
    if (!picked.length) return;
    const items = picked.map((p) => ({ path: p, name: p.split(/[\\/]/).pop() || p, ext: '', size: 0 }));
    if (addOnly && playlist.length) {
      const known = new Set(playlist.map((x) => x.path));
      const added = items.filter((x) => !known.has(x.path));
      playlist = playlist.concat(added);
      renderPlaylist();
      showToast(added.length ? `${added.length} fichier(s) ajouté(s) à la liste.` : 'Ces fichiers sont déjà dans la liste.');
    } else if (picked.length > 1) {
      // Several files chosen: play exactly those, not the whole folder of the first one.
      playlist = items;
      shuffleDone = new Set();
      await openMediaPath(picked[0], false);
    } else {
      await openMediaPath(picked[0], true);
    }
  }

  $('#mpOpenBtn').addEventListener('click', () => pickMedia(false));
  $('#mpEmptyOpen').addEventListener('click', () => pickMedia(false));
  $('#mpAddPlBtn').addEventListener('click', () => pickMedia(true));
  function openNetworkStream(rawUrl: string) {
    const clean = rawUrl.trim();
    if (!/^https?:\/\//i.test(clean)) {
      showToast('Veuillez saisir une URL de flux valide (http:// ou https://).');
      return;
    }
    const audioStream = /\.(mp3|aac|ogg|opus|flac|wav|m4a)(\?|$)/i.test(clean);
    if (/\.m3u8(\?|$)/i.test(clean) && !hls) {
      showToast('Les flux HLS (.m3u8) ne sont pas lus par ce système. Essayez l’adresse directe du flux (MP3, AAC, MP4).');
      return;
    }
    savePosition();
    openSeq++; liveSeq++;
    stopRecording();
    stopRadio();
    hideResume();
    $('#mpAudTrackBox').style.display = 'none';
    $('#mpSubTrackBox').style.display = 'none';
    video.pause();
    currentPath = null;
    streamUrl = clean;
    playIdx = -1;
    playbackMode = 'direct'; liveBaseOffsetSec = 0; probedDurationSec = 0;
    loopA = null; loopB = null; $('#mpABLabel').textContent = '';
    cues = []; setSubOffset(0);
    $('#mpCodecBanner').style.display = 'none';
    currentName = clean.split('/').pop()?.split('?')[0] || clean;
    isAudioOnly = audioStream;
    $('#mpEmpty').style.display = 'none';
    video.style.display = audioStream ? 'none' : 'block';
    ($('#mpAudioViz') as HTMLElement).style.display = audioStream ? 'block' : 'none';
    $('#mpTitleLabel').textContent = `📡 ${currentName}`;
    renderPlaylist();
    video.crossOrigin = 'anonymous';
    showToast(`📡 Connexion au flux : ${currentName}…`);
    playStream();
  }

  function playStream() {
    video.src = streamUrl;
    applySpeed();
    video.play().catch(syncPlayBtn);
  }

  function onStreamError() {
    // Most web radios do not allow cross-origin reading. They still play in the plain
    // player, whose sound does not go through the equalizer (it would be muted).
    video.pause();
    video.removeAttribute('src');
    video.load();
    video.style.display = 'none';
    radioOn = true;
    radio.style.display = isAudioOnly ? 'none' : 'block';
    radio.src = streamUrl;
    applySpeed();
    setMuted(video.muted);
    radio.play().catch(syncPlayBtn);
  }

  function streamFailed() {
    syncPlayBtn();
    showToast('Flux illisible : adresse incorrecte, serveur injoignable ou format non pris en charge.');
  }

  $('#mpStreamBtn').addEventListener('click', () => {
    const url = window.prompt(`URL du flux réseau (HTTP/HTTPS, MP4, WebM${hls ? ', HLS' : ''}, radio MP3/AAC…) :`, 'https://');
    if (url && url.trim() !== 'https://') openNetworkStream(url);
  });
  $('#mpStreamUrlGo').addEventListener('click', () => {
    const raw = $<HTMLInputElement>('#mpStreamUrlInput').value.trim();
    if (raw) openNetworkStream(raw);
  });
  $('#mpStreamUrlInput').addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Enter') ($('#mpStreamUrlGo') as HTMLButtonElement).click();
  });

  function togglePlay() {
    const el = player();
    if (!el.src) return;
    if (el.paused) el.play().catch(() => { showToast('Lecture impossible pour ce média.'); syncPlayBtn(); });
    else el.pause();
  }
  $('#mpPlayBtn').addEventListener('click', togglePlay);
  video.addEventListener('play', () => startSpectrum());
  // Restart the spectrum when the view becomes visible again mid-playback.
  new MutationObserver(() => { if (root.classList.contains('active')) startSpectrum(); })
    .observe(root, { attributes: true, attributeFilter: ['class'] });

  video.addEventListener('click', togglePlay);
  radio.addEventListener('click', togglePlay);
  $('#mpBack10').addEventListener('click', () => { seekToSec(getCurrentTimeSec() - 10); });
  $('#mpFwd10').addEventListener('click', () => { seekToSec(getCurrentTimeSec() + 10); });
  $('#mpFrameBtn').addEventListener('click', () => { video.pause(); video.currentTime += 1 / 30; });
  $('#mpPrevBtn').addEventListener('click', () => { if (playlist.length > 1) openMediaPath(playlist[playIdx > 0 ? playIdx - 1 : playlist.length - 1].path, false); });
  $('#mpNextBtn').addEventListener('click', () => { const n = playlist.length > 1 ? nextIndex(true) : -1; if (n >= 0) openMediaPath(playlist[n].path, false); });

  const seekEl = $<HTMLInputElement>('#mpSeek');
  seekEl.addEventListener('pointerdown', () => { userSeeking = true; });
  seekEl.addEventListener('mousedown', () => { userSeeking = true; });
  seekEl.addEventListener('input', () => {
    const d = getTotalDurationSec();
    if (d <= 0) return;
    const target = (Number(seekEl.value) / 1000) * d;
    $('#mpCurTime').textContent = fmtTime(target);
    if (playbackMode === 'direct') {
      player().currentTime = target;
    }
  });
  seekEl.addEventListener('change', async () => {
    const d = getTotalDurationSec();
    userSeeking = false;
    if (d > 0) {
      await seekToSec((Number(seekEl.value) / 1000) * d);
    }
  });
  window.addEventListener('pointerup', () => { userSeeking = false; });
  $('#mpSpeed').addEventListener('change', applySpeed);
  $('#mpVol').addEventListener('input', (e) => { setVolumePct(Number((e.target as HTMLInputElement).value)); saveSettings(); });
  $('#maBoost').addEventListener('input', (e) => { setVolumePct(Number((e.target as HTMLInputElement).value)); saveSettings(); });
  $('#mpMuteBtn').addEventListener('click', () => { setMuted(!video.muted); saveSettings(); });

  $('#mpShufBtn').addEventListener('click', () => {
    shuffle = !shuffle;
    shuffleDone = new Set(currentPath ? [currentPath] : []);
    showModes(); saveSettings();
  });
  $('#mpLoopBtn').addEventListener('click', () => {
    loopMode = loopMode === 'none' ? 'all' : (loopMode === 'all' ? 'one' : 'none');
    showModes(); saveSettings();
  });
  function showLoop() {
    // In converted playback video.currentTime starts at 0 after each seek: use the real position.
    if (loopB !== null && loopA === null) loopA = 0;
    if (loopA !== null && loopB !== null && loopB < loopA) [loopA, loopB] = [loopB, loopA];
    $('#mpABLabel').textContent = `A: ${fmtTime(loopA ?? 0)}${loopB !== null ? ` → B: ${fmtTime(loopB)}` : ''}`;
  }
  $('#mpSetA').addEventListener('click', () => { loopA = getCurrentTimeSec(); showLoop(); });
  $('#mpSetB').addEventListener('click', () => { loopB = getCurrentTimeSec(); showLoop(); });
  $('#mpClrAB').addEventListener('click', () => { loopA = null; loopB = null; $('#mpABLabel').textContent = ''; });

  // Subtitles Search Online + Load + Sync
  $('#mpSubSearchBtn').addEventListener('click', async () => {
    const q = $<HTMLInputElement>('#mpSubQuery').value.trim();
    const lang = $<HTMLSelectElement>('#mpSubLang').value;
    const box = $('#mpSubResults');
    if (!q && !currentPath) return showToast('Entrez le titre de votre film ou ouvrez une vidéo.');
    box.innerHTML = '<div style="font-size:0.78rem;color:#94a3b8;">⏳ Recherche de sous-titres gratuits…</div>';
    try {
      searchHits = await rustApi.searchSubtitles(q, lang, currentPath || undefined);
      if (!searchHits.length) {
        box.innerHTML = '<div style="font-size:0.78rem;color:#f87171;">Aucun sous-titre trouvé pour ce titre. Essayez un titre plus court (ex: nom du film sans année).</div>';
        return;
      }
      box.innerHTML = searchHits.map((h, i) => `
        <div style="padding:7px 9px;border-radius:8px;background:#0f172a;border:1px solid #334155;font-size:0.76rem;">
          <div style="font-weight:700;color:#f8fafc;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(h.fileName)}">${esc(h.fileName)}</div>
          <div class="t-between" style="margin-top:4px;">
            <span style="color:#94a3b8;">${esc(h.language)} • Note ${esc(h.rating)}</span>
            <button type="button" class="t-btn t-btn-primary t-btn-sm" data-sub-dl="${i}">⬇ Activer</button>
          </div>
        </div>
      `).join('');
      box.querySelectorAll<HTMLButtonElement>('[data-sub-dl]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const hit = searchHits[Number(btn.dataset.subDl)];
          if (!hit) return;
          btn.textContent = '⏳…';
          try {
            const seq = openSeq;
            const dl = await rustApi.downloadSubtitle(hit.downloadUrl, currentPath, lang);
            if (seq !== openSeq) return; // another film was opened meanwhile
            const found = parseSrtOrVtt(dl.content);
            if (!found.length) throw 'ce fichier ne contient aucune réplique lisible.';
            cues = found;
            subEnabled = true;
            $<HTMLInputElement>('#mpSubToggle').checked = true;
            showToast(`✅ Sous-titres téléchargés et activés (${cues.length} répliques) !`);
            btn.textContent = '✓ Actif';
          } catch (err) {
            showToast('Erreur téléchargement sous-titres : ' + String(err));
            btn.textContent = 'Réessayer';
          }
        });
      });
    } catch (err) {
      box.innerHTML = `<div style="font-size:0.78rem;color:#f87171;">❌ ${esc(String(err))}</div>`;
    }
  });

  $('#mpSubLoadBtn').addEventListener('click', async () => {
    const p = await rustApi.pickFile([{ name: 'Sous-titres (.srt, .vtt)', extensions: ['srt', 'vtt'] }]);
    if (!p[0]) return;
    let found: SubCue[] = [];
    try { found = parseSrtOrVtt(await rustApi.readTextFile(p[0])); }
    catch (err) { return showToast('Fichier illisible : ' + String(err)); }
    if (!found.length) return showToast('Aucune réplique trouvée dans ce fichier de sous-titres.');
    cues = found;
    subEnabled = true;
    $<HTMLInputElement>('#mpSubToggle').checked = true;
    showToast(`Sous-titres chargés (${cues.length} répliques).`);
  });
  $('#mpSubToggle').addEventListener('change', (e) => { subEnabled = (e.target as HTMLInputElement).checked; });
  $('#mpSubMinus').addEventListener('click', () => setSubOffset(subOffsetSec - 0.5));
  $('#mpSubZero').addEventListener('click', () => setSubOffset(0));
  $('#mpSubPlus').addEventListener('click', () => setSubOffset(subOffsetSec + 0.5));
  $('#mpSubSize').addEventListener('input', (e) => { subFontSize = Number((e.target as HTMLInputElement).value); $('#mpSubSzLbl').textContent = String(subFontSize); saveSettings(); });
  root.querySelectorAll<HTMLButtonElement>('[data-subc]').forEach((b) => b.addEventListener('click', () => { subColor = b.dataset.subc || '#ffffff'; saveSettings(); }));

  // Live Video Retouch wiring
  $('#mvBri').addEventListener('input', (e) => { vBri = Number((e.target as HTMLInputElement).value); $('#mvBriV').textContent = String(vBri); applyVideoFilters(); });
  $('#mvCon').addEventListener('input', (e) => { vCon = Number((e.target as HTMLInputElement).value); $('#mvConV').textContent = String(vCon); applyVideoFilters(); });
  $('#mvSat').addEventListener('input', (e) => { vSat = Number((e.target as HTMLInputElement).value); $('#mvSatV').textContent = String(vSat); applyVideoFilters(); });
  $('#mvSep').addEventListener('input', (e) => { vSepia = Number((e.target as HTMLInputElement).value); $('#mvSepV').textContent = String(vSepia); applyVideoFilters(); });
  $('#mvGray').addEventListener('change', (e) => { vGray = (e.target as HTMLInputElement).checked ? 100 : 0; applyVideoFilters(); });
  $('#mvRotBtn').addEventListener('click', () => { vRot = (vRot + 90) % 360; applyVideoFilters(); });
  $('#mvFlipBtn').addEventListener('click', () => { vFlipH = !vFlipH; applyVideoFilters(); });
  $('#mvAsp').addEventListener('change', (e) => { vAspect = (e.target as HTMLSelectElement).value; applyVideoFilters(); });
  $('#mvReset').addEventListener('click', () => {
    vBri = 100; vCon = 100; vSat = 100; vSepia = 0; vGray = 0; vRot = 0; vFlipH = false; vAspect = 'contain';
    $<HTMLInputElement>('#mvBri').value = '100'; $('#mvBriV').textContent = '100';
    $<HTMLInputElement>('#mvCon').value = '100'; $('#mvConV').textContent = '100';
    $<HTMLInputElement>('#mvSat').value = '100'; $('#mvSatV').textContent = '100';
    $<HTMLInputElement>('#mvSep').value = '0'; $('#mvSepV').textContent = '0';
    $<HTMLInputElement>('#mvGray').checked = false;
    $<HTMLSelectElement>('#mvAsp').value = 'contain';
    applyVideoFilters();
  });

  // EQ wiring
  $('#maPreset').addEventListener('change', (e) => {
    const vals = EQ_PRESETS[(e.target as HTMLSelectElement).value] || EQ_PRESETS.flat;
    vals.forEach((g, i) => setEq(i, g));
    saveSettings();
  });
  root.querySelectorAll<HTMLInputElement>('[data-eq]').forEach((sl) => {
    sl.addEventListener('input', () => { setEq(Number(sl.dataset.eq), Number(sl.value)); saveSettings(); });
  });

  // Resume
  $('#mpRestart').addEventListener('click', () => {
    hideResume();
    if (!currentPath) return;
    void resumeStore.forget(currentPath);
    void seekToSec(0);
  });
  $('#mpResumeClose').addEventListener('click', hideResume);
  $('#mpResumeOn').addEventListener('change', (e) => {
    const on = (e.target as HTMLInputElement).checked;
    resumeStore.setOn(on).then(() => showToast(on ? 'Les vidéos reprendront où vous les avez laissées.' : 'Reprise désactivée : plus aucune position n’est enregistrée.'))
      .catch((err) => showToast('Réglage non enregistré : ' + String(err)));
  });
  $('#mpResumeClear').addEventListener('click', () => {
    resumeStore.clear().then(() => { hideResume(); showToast('Toutes les positions ont été effacées.'); }).catch((err) => showToast('Effacement impossible : ' + String(err)));
  });
  resumeStore.isOn().then((on) => { $<HTMLInputElement>('#mpResumeOn').checked = on; }).catch(() => {});

  // Tracks of the file
  $('#mpAudTrack').addEventListener('change', async (e) => {
    if (!currentPath) return;
    const at = getCurrentTimeSec();
    audioTrack = Number((e.target as HTMLSelectElement).value) || 0;
    await startLiveStream(naturalMode === 'full' || playbackMode === 'full' ? 'full' : 'audio', at);
  });
  $('#mpSubTrack').addEventListener('change', async (e) => {
    const sel = e.target as HTMLSelectElement;
    if (!sel.value) { cues = []; return; }
    if (!currentPath) return;
    const seq = openSeq;
    const asked = sel.value;
    showToast('Lecture des sous-titres de la vidéo… (plus long pour un gros fichier)');
    try {
      const found = parseSrtOrVtt(await videoTools.extractSubtitle(currentPath, Number(asked)));
      if (seq !== openSeq || sel.value !== asked) return;
      if (!found.length) throw 'cette piste ne contient aucune réplique lisible.';
      cues = found;
      subEnabled = true;
      $<HTMLInputElement>('#mpSubToggle').checked = true;
      showToast(`Sous-titres affichés (${found.length} répliques).`);
    } catch (err) {
      if (seq !== openSeq) return;
      sel.value = '';
      showToast('Sous-titres non lus : ' + String(err));
    }
  });

  /** Draws the current frame as displayed: colours, rotation and mirror included. */
  function drawRetouched(c: HTMLCanvasElement, width: number) {
    const h = Math.round((width / video.videoWidth) * video.videoHeight);
    const turned = vRot % 180 !== 0;
    const [cw, ch] = turned ? [h, width] : [width, h];
    if (c.width !== cw || c.height !== ch) { c.width = cw; c.height = ch; }
    const cx = c.getContext('2d')!;
    cx.filter = `brightness(${vBri}%) contrast(${vCon}%) saturate(${vSat}%) sepia(${vSepia}%) grayscale(${vGray}%)`;
    cx.setTransform(1, 0, 0, 1, cw / 2, ch / 2);
    cx.rotate((vRot * Math.PI) / 180);
    cx.scale(vFlipH ? -1 : 1, 1);
    cx.drawImage(video, -width / 2, -h / 2, width, h);
  }

  function stopRecording() { if (recorder && recorder.state !== 'inactive') recorder.stop(); }

  // Capture photo HD from current video frame
  $('#mpSnapBtn').addEventListener('click', () => {
    if (!video.videoWidth) return showToast('Ouvrez d’abord une vidéo.');
    const c = document.createElement('canvas');
    drawRetouched(c, video.videoWidth);
    const name = `capture-${fmtTime(getCurrentTimeSec()).replace(/:/g, '-')}.png`;
    try {
      c.toBlob((b) => {
        if (b) downloadBlob(b, name).catch((err) => showToast('Capture non enregistrée : ' + String(err)));
        else showToast('Capture impossible pour cette vidéo.');
      }, 'image/png');
    } catch { showToast('Capture impossible : le serveur de ce flux l’interdit.'); }
  });

  // Export retouched video clip directly from player!
  $('#mpRecBtn').addEventListener('click', () => {
    if (!video.videoWidth) return showToast('Ouvrez d’abord une vidéo.');
    if (recorder && recorder.state !== 'inactive') return stopRecording();
    const c = document.createElement('canvas');
    const width = Math.min(1280, video.videoWidth);
    let audioTap: MediaStreamAudioDestinationNode | null = null;
    let stream: MediaStream | null = null;
    const release = () => {
      cancelAnimationFrame(recRaf);
      if (audioTap) { try { gainNode?.disconnect(audioTap); } catch {} }
      stream?.getTracks().forEach((tr) => tr.stop());
      recorder = null;
      $('#mpRecBtn').textContent = '⏺ Enregistrer extrait';
    };
    try {
      const drawLoop = () => {
        if (video.videoWidth) drawRetouched(c, width);
        recRaf = requestAnimationFrame(drawLoop);
      };
      drawLoop();
      stream = c.captureStream(30);
      if (audioCtx && gainNode) {
        // Sound as heard: volume boost and equalizer included.
        audioTap = audioCtx.createMediaStreamDestination();
        gainNode.connect(audioTap);
        audioTap.stream.getAudioTracks().forEach((tr) => stream!.addTrack(tr));
      } else {
        (video as any).captureStream?.().getAudioTracks().forEach((tr: MediaStreamTrack) => stream!.addTrack(tr));
      }
      const clipName = `${currentName.replace(/\.[^.]+$/, '')}-extrait.webm`;
      recChunks = [];
      recorder = new MediaRecorder(stream, { mimeType: 'video/webm' });
      recorder.ondataavailable = (ev) => { if (ev.data.size) recChunks.push(ev.data); };
      recorder.onstop = () => {
        const blob = new Blob(recChunks, { type: 'video/webm' });
        release();
        if (!blob.size) return showToast('Extrait vide : rien n’a été enregistré.');
        downloadBlob(blob, clipName).catch((err) => showToast('Extrait non enregistré : ' + String(err)));
      };
      recorder.start(1000);
    } catch (err) {
      release();
      return showToast('Enregistrement impossible pour cette vidéo : ' + String((err as Error)?.message || err));
    }
    if (video.paused) video.play().catch(syncPlayBtn);
    $('#mpRecBtn').textContent = '⏹ Arrêter & sauvegarder';
    showToast('Enregistrement de l’extrait retouché démarré… Cliquez à nouveau pour sauvegarder.');
  });

  $('#mpPipBtn').addEventListener('click', async () => {
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else if (player().requestPictureInPicture) await player().requestPictureInPicture();
    } catch { showToast('Mini-lecteur indisponible pour ce média.'); }
  });
  $('#mpFullBtn').addEventListener('click', () => {
    const sh = $('#mpShell');
    if (document.fullscreenElement) document.exitFullscreen();
    else sh.requestFullscreen?.();
  });

  // Keyboard shortcuts (VLC style)
  window.addEventListener('keydown', (e) => {
    if (!root.classList.contains('active')) return;
    if (e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); if (player().src) seekToSec(getCurrentTimeSec() + 5); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); if (player().src) seekToSec(getCurrentTimeSec() - 5); }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      setVolumePct(Number($<HTMLInputElement>('#mpVol').value) + (e.key === 'ArrowUp' ? 5 : -5));
      saveSettings();
    }
    else if ((e.key === 'm' || e.key === 'M') && !e.ctrlKey && !e.metaKey) { $('#mpMuteBtn').click(); }
    else if (e.key === 'f' || e.key === 'F') { $('#mpFullBtn').click(); }
    else if (e.key === 'e' || e.key === 'E') { $('#mpFrameBtn').click(); }
  });

  void loadSettings();

  return { openMediaPath: (p, refreshFolder = true, startAtSec = 0) => openMediaPath(p, refreshFolder, startAtSec) };
}
