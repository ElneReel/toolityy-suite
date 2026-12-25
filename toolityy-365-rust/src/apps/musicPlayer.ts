import { rustApi } from '../api/tauriBridge';
import { videoTools } from '../api/videoTools';
import { mountLyrics } from './lyrics';
import { groupTracks, moveItem, NamedList, playlistStore, TrackInfo } from './musicLibrary';

/** What a panel needs to work with the track being played. */
export interface MusicPractice {
  /** Playing element. Two of them take turns: ask again after each track change. */
  audio: () => HTMLAudioElement;
  /** Audio context, started on first use; null when the audio engine is unavailable. */
  context: () => AudioContext | null;
  /** Source node of the playing element. */
  source: () => MediaElementAudioSourceNode | null;
  /** Node both elements go through, before the equalizer. */
  bus: () => AudioNode | null;
  current: () => { path: string; title: string; artist: string } | null;
  play: () => void;
  pause: () => void;
  seek: (sec: number) => void;
  speed: () => number;
  setSpeed: (v: number, keepPitch?: boolean) => void;
  /** Called with the new track, or null when there is none. Returns the way to stop. */
  onTrackChange: (cb: (path: string | null) => void) => () => void;
}

export interface MusicPlayerController {
  openAudioPath: (filePath: string, startAtSec?: number) => Promise<void>;
  practice: MusicPractice;
}

const esc = (s: string) =>
  String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m] || m));

function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

interface MusicTrackMeta {
  title?: string;
  artist?: string;
  album?: string;
  coverDataUrl?: string;
  favorite?: boolean;
  /** Lyrics file chosen by hand, and its shift in seconds. */
  lrcPath?: string;
  lyricOffset?: number;
}

interface MusicTrackItem {
  path: string;
  name: string;
  ext: string;
  size: number;
}

const AUDIO_EXTS = ['mp3', 'flac', 'wav', 'ogg', 'm4a', 'aac', 'opus', 'wma'];

/** Formats the web engine does not read: played from a converted copy. */
const NEEDS_COPY = /\.wma$/i;

/** Settings found again at the next start. The speed is not: a forgotten one would be a surprise. */
interface MusicSettings { vol: number; eq: number[]; preset: string; preamp: number; xf: number; curve: 'linear' | 'smooth'; repeat: 'off' | 'all' | 'one'; shuffle: boolean; bal: number; rev: number; comp: boolean; viz: string; view: string }

const EQ10_BANDS = [
  { freq: 32, label: '32' },
  { freq: 64, label: '64' },
  { freq: 125, label: '125' },
  { freq: 250, label: '250' },
  { freq: 500, label: '500' },
  { freq: 1000, label: '1k' },
  { freq: 2000, label: '2k' },
  { freq: 4000, label: '4k' },
  { freq: 8000, label: '8k' },
  { freq: 16000, label: '16k' }
];

const EQ10_PRESETS: Record<string, { label: string; gains: number[] }> = {
  flat:     { label: 'Neutre / Puriste', gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  hifi:     { label: 'Hi-Fi Chaleureux', gains: [3, 2, 1, 0, -1, 0, 1, 2, 3, 2] },
  studio:   { label: 'Studio Monitoring', gains: [1, 0, 0, 0, 0, 0, 1, 2, 1, 1] },
  bass:     { label: 'Basses profondes', gains: [7, 6, 4, 2, 0, 0, 0, 1, 1, 0] },
  vocal:    { label: 'Voix & Acoustique', gains: [-2, -1, 0, 2, 4, 4, 3, 1, 0, -1] },
  classic:  { label: 'Classique', gains: [3, 2, 1, 0, 0, 0, 1, 2, 3, 4] },
  jazz:     { label: 'Jazz / Club', gains: [3, 2, 1, 2, -1, -1, 0, 2, 3, 3] },
  rock:     { label: 'Rock / Live', gains: [5, 4, 2, 0, -1, 1, 3, 4, 4, 3] },
  electro:  { label: 'Électro / Bass', gains: [6, 5, 2, 0, -2, 1, 3, 4, 5, 4] },
  night:    { label: 'Nuit / Écoute douce', gains: [-3, -2, 0, 1, 2, 2, 1, 0, -2, -4] }
};

function createImpulseResponse(ctx: AudioContext, durationSec = 2.1, decay = 2.6): AudioBuffer {
  const rate = ctx.sampleRate;
  const len = Math.floor(rate * durationSec);
  const buf = ctx.createBuffer(2, len, rate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
    }
  }
  return buf;
}

/** Level (0..1) of a deck at position x (0..1) of a fade. "smooth" keeps the total power constant. */
export function fadeLevel(x: number, curve: 'linear' | 'smooth', dir: 'in' | 'out'): number {
  const p = dir === 'in' ? x : 1 - x;
  return curve === 'smooth' ? Math.sin((p * Math.PI) / 2) : p;
}

/** File name order as people number tracks: "2 - x" before "10 - x". */
export function byName(a: { name: string }, b: { name: string }): number {
  return a.name.localeCompare(b.name, 'fr', { numeric: true, sensitivity: 'base' });
}

/** Covers all live in one settings file, rewritten at each change: keep them small. */
function shrinkCover(dataUrl: string, max = 600): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onerror = () => reject(new Error('image'));
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight, 1));
      if (k === 1 && dataUrl.length < 400_000) return resolve(dataUrl);
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * k));
      c.height = Math.max(1, Math.round(img.naturalHeight * k));
      const cx = c.getContext('2d');
      if (!cx) return resolve(dataUrl);
      cx.drawImage(img, 0, 0, c.width, c.height);
      resolve(c.toDataURL('image/webp', 0.9));
    };
    img.src = dataUrl;
  });
}

export function mountMusicPlayer(
  root: HTMLElement,
  opts: { showToast: (m: string) => void; openInToolbox: (tab: string, filePath?: string) => void }
): MusicPlayerController {
  const { showToast, openInToolbox } = opts;

  let playlist: MusicTrackItem[] = [];
  let currentIdx = -1;
  let metaMap: Record<string, MusicTrackMeta> = {};
  let onlyFavs = false;
  let searchQ = '';

  // Transition & Playback settings
  let crossfadeSec = 3; // 0 = Gapless / coupure nette, 1..12 = fondu enchaîné
  let transitionCurve: 'linear' | 'smooth' = 'smooth';
  let shuffle = false;
  let repeatMode: 'off' | 'all' | 'one' = 'all';
  let loopA: number | null = null;
  let loopB: number | null = null;
  let sleepTimerId: number | null = null;
  let crossfadingNow = false;
  let vinylSpin = true;

  // DSP state
  let puristBypass = false;
  let preampDb = 0;
  let masterVolPct = 100;
  let balanceVal = 0;
  let reverbMix = 0;
  let compressorOn = false;
  let playbackSpeed = 1;
  let preservePitch = true;
  let vizMode: 'spectrum' | 'wave' | 'vu' = 'spectrum';
  let eqGains = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

  // Dual-deck Web Audio engine (Deck A & Deck B for seamless Crossfade / Gapless)
  const deckA = new Audio();
  const deckB = new Audio();
  deckA.crossOrigin = 'anonymous';
  deckB.crossOrigin = 'anonymous';
  let activeDeck: 'A' | 'B' = 'A';

  let audioCtx: AudioContext | null = null;
  let deckAGain: GainNode | null = null;
  let deckBGain: GainNode | null = null;
  let preampNode: GainNode | null = null;
  let eqNodes: BiquadFilterNode[] = [];
  let compNode: DynamicsCompressorNode | null = null;
  let dryGain: GainNode | null = null;
  let wetGain: GainNode | null = null;
  let panNode: StereoPannerNode | null = null;
  let masterGain: GainNode | null = null;
  let analyserL: AnalyserNode | null = null;
  let analyserR: AnalyserNode | null = null;
  let analyserMain: AnalyserNode | null = null;
  let peakHold = new Float32Array(64);
  let audioReady = false;

  const getActiveAudio = () => (activeDeck === 'A' ? deckA : deckB);
  const getInactiveAudio = () => (activeDeck === 'A' ? deckB : deckA);

  root.innerHTML = `
    <div class="mu-shell" id="muShell">
      <!-- TOP BAR -->
      <div class="mp-topbar">
        <button type="button" class="t-btn t-btn-primary t-btn-sm" id="muOpenBtn">📂 Ouvrir musiques</button>
        <button type="button" class="t-btn t-btn-sm" id="muAddFolderBtn">📁 Ajouter un dossier</button>
        <span id="muFormatPill" class="t365-local-pill" style="display:none;">FLAC • HI-FI</span>
        <div class="t-row" style="margin-left:auto;">
          <button type="button" class="t-btn t-btn-sm" id="muBypassBtn" title="Couper l’égaliseur, les effets et la vitesse (le volume reste actif)">✨ Puriste : DSP actif</button>
          <select class="t-select" id="muSleepSel" style="width:auto;padding:4px 8px;font-size:0.76rem;" title="Minuterie de sommeil">
            <option value="0">⏱ Minuterie : Off</option>
            <option value="15">⏱ Arrêt dans 15 min</option>
            <option value="30">⏱ Arrêt dans 30 min</option>
            <option value="60">⏱ Arrêt dans 60 min</option>
          </select>
          <button type="button" class="t-btn t-btn-sm" id="muId3Btn" title="Modifier les tags ID3 du fichier">🏷️ Tags ID3</button>
        </div>
      </div>

      <!-- MAIN 3-COLUMN AUDIOPHILE WORKSPACE -->
      <div class="mu-main">
        <!-- LEFT: LIBRARY & PLAYLIST -->
        <aside class="mu-lib">
          <div class="t-row" style="margin-bottom:8px;">
            <input class="t-input" id="muSearch" placeholder="🔍 Filtrer pistes…" style="flex:1;font-size:0.8rem;" />
            <button type="button" class="t-btn t-btn-sm" id="muFavFilter" title="Afficher uniquement les favoris">❤️</button>
          </div>
          <div class="t-row" style="margin-bottom:6px;gap:5px;">
            <select class="t-select" id="muView" style="flex:1;min-width:0;font-size:0.76rem;padding:4px 6px;" title="Classer les pistes">
              <option value="list">Liste</option><option value="artist">Par artiste</option><option value="album">Par album</option>
            </select>
            <select class="t-select" id="muPlSel" style="flex:1;min-width:0;font-size:0.76rem;padding:4px 6px;" title="Mes listes enregistrées"></select>
            <button type="button" class="t-btn t-btn-sm" id="muPlSave" title="Enregistrer la liste sous un nom" aria-label="Enregistrer la liste sous un nom">💾</button>
            <button type="button" class="t-btn t-btn-sm" id="muPlDel" title="Supprimer une liste enregistrée" aria-label="Supprimer une liste enregistrée">🗑</button>
          </div>
          <div id="muUndoBar" class="mu-card-box" style="display:none;align-items:center;gap:8px;margin-bottom:6px;font-size:0.76rem;">
            <span id="muUndoMsg" style="flex:1;"></span>
            <button type="button" class="t-btn t-btn-primary t-btn-sm" id="muUndoBtn">Annuler</button>
          </div>
          <div class="t-between" style="font-size:0.74rem;color:var(--t-muted);margin-bottom:6px;">
            <span id="muLibCount">0 piste</span>
            <button type="button" class="t-btn t-btn-sm" id="muClearPl" style="padding:2px 7px;font-size:0.7rem;">Vider</button>
          </div>
          <div id="muTrackList" style="flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:4px;"></div>
        </aside>

        <!-- CENTER: ALBUM ART + METADATA + HIGH-RES VISUALIZER -->
        <section class="mu-center">
          <div class="mu-deck-card">
            <div class="mu-cover-wrap" id="muCoverWrap">
              <div class="mu-cover" id="muCoverBox">🎵</div>
              <button type="button" class="t-btn t-btn-sm" id="muPickCoverBtn" style="margin-top:8px;">🖼️ Ajouter / Changer pochette</button>
            </div>
            <div class="mu-track-info">
              <div class="t-row" style="margin-bottom:4px;">
                <span id="muTrackExt" style="font-size:0.7rem;font-weight:800;padding:2px 7px;border-radius:6px;background:rgba(37,99,235,0.14);color:var(--t-accent);">HI-FI</span>
                <button type="button" class="t-btn t-btn-sm" id="muFavBtn" style="padding:2px 8px;">🤍 Favori</button>
                <button type="button" class="t-btn t-btn-sm" id="muEditMetaBtn" style="padding:2px 8px;">✏️ Infos</button>
              </div>
              <h2 id="muTitle" style="margin:0 0 4px;font-size:1.35rem;color:var(--t-text);">Aucune musique chargée</h2>
              <div id="muArtist" style="color:var(--t-muted);font-size:0.9rem;margin-bottom:10px;">Ouvrez un fichier FLAC, WAV, MP3, OGG ou M4A</div>
              <div class="t-row" style="gap:6px;">
                <button type="button" class="t-btn t-btn-sm" data-viz="spectrum">📊 Spectre</button>
                <button type="button" class="t-btn t-btn-sm" data-viz="wave">〰️ Oscilloscope</button>
                <button type="button" class="t-btn t-btn-sm" data-viz="vu">🎚️ VU-Mètre L/R</button>
                <label style="font-size:0.74rem;color:var(--t-muted);margin-left:auto;display:flex;align-items:center;gap:4px;"><input type="checkbox" id="muSpinChk" checked /> Vinyle</label>
              </div>
            </div>
          </div>

          <canvas id="muVizCanvas" width="900" height="220" style="width:100%;height:200px;border-radius:12px;background:#070b14;border:1px solid var(--t-border);"></canvas>

          <!-- TRANSPORT BAR -->
          <div class="mu-transport">
            <div class="t-row" style="width:100%;margin-bottom:8px;">
              <span id="muCurTime" class="t-mono" style="min-width:48px;">00:00</span>
              <input type="range" id="muSeek" min="0" max="1000" value="0" style="flex:1;cursor:pointer;" />
              <span id="muDurTime" class="t-mono" style="min-width:48px;text-align:right;">00:00</span>
            </div>
            <div class="t-between" style="width:100%;">
              <div class="t-row">
                <button type="button" class="t-btn t-btn-sm" id="muShufBtn" title="Lecture aléatoire">🔀</button>
                <button type="button" class="t-btn t-btn-sm" id="muPrevBtn" title="Piste précédente">⏮</button>
                <button type="button" class="t-btn t-btn-primary" id="muPlayBtn" style="min-width:96px;">▶ Lire</button>
                <button type="button" class="t-btn t-btn-sm" id="muNextBtn" title="Piste suivante">⏭</button>
                <button type="button" class="t-btn t-btn-sm" id="muRepBtn" title="Mode répétition">🔁 Tous</button>
                <button type="button" class="t-btn t-btn-sm" id="muABBtn" title="Boucle sur un passage A → B">A↔B</button>
                <button type="button" class="t-btn t-btn-sm" id="muPracticeBtn" title="Ralentir, boucler, trouver les accords, changer de tonalité, s’accorder">🎸 Travailler le morceau</button>
              </div>
              <div class="t-row">
                <span style="font-size:0.78rem;">🔊</span>
                <input type="range" id="muVol" min="0" max="200" value="100" style="width:110px;" title="Amplificateur jusqu’à 200 %" />
                <span id="muVolLbl" class="mu-eq-val" style="width:44px;">100%</span>
              </div>
            </div>
          </div>
        </section>

        <!-- RIGHT: 10-BAND PARAMETRIC EQ + TRANSITIONS + AUDIOPHILE DSP -->
        <aside class="mu-rack">
          <div class="ps-tabs">
            <button type="button" class="ps-tab active" data-mtab="eq">🎚️ EQ 10b</button>
            <button type="button" class="ps-tab" data-mtab="trans">🔀 Transitions</button>
            <button type="button" class="ps-tab" data-mtab="dsp">🎛️ DSP Pro</button>
            <button type="button" class="ps-tab" data-mtab="lyrics">📝 Paroles</button>
          </div>

          <!-- TAB 1: 10-BAND AUDIOPHILE EQUALIZER -->
          <div id="muPane-eq" style="display:flex;flex-direction:column;gap:8px;">
            <select class="t-select" id="muEqPreset" style="font-size:0.8rem;">
              ${Object.entries(EQ10_PRESETS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('')}
            </select>
            <div class="mu-card-box" style="display:flex;align-items:center;gap:8px;font-size:0.76rem;">
              <span style="color:var(--t-accent);font-weight:700;flex-shrink:0;">Préampli</span>
              <input type="range" id="muPreamp" min="-12" max="12" step="0.5" value="0" style="flex:1;min-width:0;" />
              <span id="muPreampV" class="mu-eq-val">0.0 dB</span>
            </div>
            <div style="display:flex;flex-direction:column;gap:6px;">
              ${EQ10_BANDS.map((b, i) => `
                <div style="display:flex;align-items:center;gap:7px;">
                  <span class="mu-eq-freq">${b.label}</span>
                  <input type="range" data-meq="${i}" min="-12" max="12" step="0.5" value="0" style="flex:1;min-width:0;" />
                  <span id="meqV${i}" class="mu-eq-val">0.0 dB</span>
                </div>
              `).join('')}
            </div>
            <button type="button" class="t-btn t-btn-sm" id="muEqReset">↺ Remettre à plat (0 dB)</button>
          </div>

          <!-- TAB 2: TRANSITIONS & CROSSFADE -->
          <div id="muPane-trans" style="display:none;flex-direction:column;gap:10px;">
            <div class="mu-card-box">
              <div style="font-size:0.76rem;font-weight:700;color:var(--t-accent);margin-bottom:6px;">🔀 FONDU ENCHAÎNÉ (CROSSFADE)</div>
              <label class="t-label">Durée de transition : <strong id="muXfLbl">3 s</strong></label>
              <input type="range" id="muXfRange" min="0" max="12" step="0.5" value="3" style="width:100%;" />
              <div class="t-muted" style="font-size:0.74rem;margin-top:5px;">
                <strong>0 s</strong> = Enchaînement direct, sans fondu (piste suivante préchargée ; une très courte coupure reste possible).<br>
                <strong>2–6 s</strong> = Transition fluide façon DJ / radio entre les chansons.
              </div>
            </div>
            <div>
              <label class="t-label">Courbe de fondu</label>
              <select class="t-select" id="muXfCurve">
                <option value="smooth" selected>Douce (Puissance constante — recommandée)</option>
                <option value="linear">Linéaire (Classique)</option>
              </select>
            </div>
            <button type="button" class="t-btn t-btn-primary t-btn-sm" id="muTestFadeBtn">⏭ Tester la transition maintenant</button>
          </div>

          <!-- TAB 3: AUDIOPHILE DSP (BALANCE, COMPRESSOR, REVERB, SPEED/PITCH) -->
          <div id="muPane-dsp" style="display:none;flex-direction:column;gap:10px;">
            <div>
              <label class="t-label">Balance Stéréo (<span id="muBalLbl">Centre</span>)</label>
              <input type="range" id="muBal" min="-100" max="100" value="0" style="width:100%;" />
            </div>
            <div>
              <label class="t-label">Réverbération Salle de concert (<span id="muRevLbl">0</span>%)</label>
              <input type="range" id="muRev" min="0" max="60" value="0" style="width:100%;" />
            </div>
            <div>
              <label class="t-label">Vitesse / Tempo (<span id="muSpdLbl">1.00×</span>)</label>
              <input type="range" id="muSpd" min="50" max="200" value="100" style="width:100%;" />
              <label style="display:flex;align-items:center;gap:6px;margin-top:5px;font-size:0.78rem;">
                <input type="checkbox" id="muPitchChk" checked /> Conserver la tonalité (décocher pour effet Vinyle / Slowed)
              </label>
            </div>
            <label class="mu-card-box" style="display:flex;align-items:center;gap:8px;font-size:0.8rem;">
              <input type="checkbox" id="muCompChk" /> Normaliseur / Limiteur doux (évite les écarts de volume)
            </label>
            <button type="button" class="t-btn t-btn-sm" id="muDspReset">↺ Réinitialiser le DSP</button>
          </div>

          <!-- TAB 4: LYRICS -->
          <div id="muPane-lyrics" style="display:none;flex-direction:column;gap:8px;min-height:0;"></div>
        </aside>
      </div>
    </div>
  `;

  const $ = <T extends HTMLElement>(s: string) => root.querySelector(s) as T;
  const vizCanvas = $<HTMLCanvasElement>('#muVizCanvas');
  const seekTo = (sec: number) => {
    const a = getActiveAudio();
    if (a.src) a.currentTime = Math.max(0, sec);
    else if (playlist[currentIdx]) playIndex(currentIdx, false, sec);
  };
  const lyrics = mountLyrics($('#muPane-lyrics'), { seek: seekTo, showToast, save: (path, x) => { void updateMeta(path, x); } });

  // Load persisted track metadata (covers, titles, favorites)
  rustApi.storeGet<Record<string, MusicTrackMeta>>('music_meta', {}).then((m) => {
    if (m && typeof m === 'object') metaMap = m;
    renderTrackList();
    updateNowPlayingCard();
    const tr = playlist[currentIdx];
    if (tr && (metaMap[tr.path]?.lrcPath || metaMap[tr.path]?.lyricOffset)) void lyrics.load(tr.path, metaMap[tr.path]);
  }).catch(() => {});

  // Saves one track at a time on top of what is stored: writing the whole in-memory
  // map erased the entries of another window, or everything if loading had failed.
  let metaQueue: Promise<unknown> = Promise.resolve();
  function updateMeta(path: string, patch: MusicTrackMeta): Promise<boolean> {
    metaMap[path] = { ...(metaMap[path] || {}), ...patch };
    const job = metaQueue.then(async () => {
      try {
        const stored = await rustApi.storeGet<Record<string, MusicTrackMeta>>('music_meta', {});
        const all = stored && typeof stored === 'object' ? stored : {};
        all[path] = { ...(all[path] || {}), ...patch };
        await rustApi.storeSet('music_meta', all);
        return true;
      } catch (err) {
        showToast(`Modification non enregistrée : ${String(err)}`);
        return false;
      }
    });
    metaQueue = job;
    return job;
  }

  // ---- Tags and covers held in the files. What was typed in Toolityy comes first. ----
  const tags = new Map<string, TrackInfo>();
  const covers = new Map<string, string>();
  let tagJob = false;
  function info(path: string, name: string): TrackInfo {
    const m = metaMap[path] || {}, g = tags.get(path);
    return { title: m.title || g?.title || name.replace(/\.[^.]+$/, ''), artist: m.artist || g?.artist || '', album: m.album || g?.album || '', track: g?.track || 0 };
  }
  const coverOf = (path: string) => metaMap[path]?.coverDataUrl || covers.get(path) || '';
  async function readTags(paths: string[]) {
    const got = await videoTools.readTags(paths).catch(() => null);
    const none: TrackInfo = { title: '', artist: '', album: '', track: 0 };
    paths.forEach((x) => { if (!tags.has(x)) tags.set(x, none); });
    if (Array.isArray(got)) got.forEach((x) => tags.set(x.path, { title: x.title || '', artist: x.artist || '', album: x.album || '', track: Number(x.track) || 0 }));
    return Boolean(got?.length);
  }
  /** Reads what is missing, a few files at a time, without blocking the list. */
  async function loadTags() {
    if (tagJob) return;
    tagJob = true;
    try {
      for (;;) {
        const todo = playlist.filter((x) => !tags.has(x.path)).slice(0, 150).map((x) => x.path);
        if (!todo.length) break;
        if (await readTags(todo)) { renderTrackList(); updateNowPlayingCard(); }
      }
    } finally { tagJob = false; }
  }
  /** Tags again (they may have been edited since) and cover of the track being opened. */
  async function loadTrackDetails(path: string) {
    if (await readTags([path])) { renderTrackList(); updateNowPlayingCard(); }
    if (coverOf(path)) return;
    const raw = await videoTools.cover(path).catch(() => null);
    if (!raw) return;
    const small = await shrinkCover(raw).catch(() => '');
    if (!small) return;
    covers.set(path, small);
    if (covers.size > 30) covers.delete(covers.keys().next().value!);
    if (playlist[currentIdx]?.path === path) updateNowPlayingCard();
  }

  // ---- Settings ----
  let settingsTouched = false;
  let settingsTimer: number | undefined;
  function saveSettings() {
    settingsTouched = true;
    window.clearTimeout(settingsTimer);
    settingsTimer = window.setTimeout(() => {
      const s: MusicSettings = { vol: masterVolPct, eq: eqGains, preset: $<HTMLSelectElement>('#muEqPreset').value, preamp: preampDb, xf: crossfadeSec, curve: transitionCurve, repeat: repeatMode, shuffle, bal: balanceVal, rev: reverbMix, comp: compressorOn, viz: vizMode, view };
      rustApi.storeSet('music_settings', s).catch(() => {});
    }, 400);
  }
  function showModes() {
    $('#muShufBtn').style.borderColor = shuffle ? '#38bdf8' : '';
    $('#muRepBtn').textContent = repeatMode === 'all' ? '🔁 Tous' : (repeatMode === 'one' ? '🔂 1 piste' : '➡️ Off');
    $('#muVolLbl').textContent = `${masterVolPct}%`;
    $('#muXfLbl').textContent = crossfadeSec === 0 ? '0 s (direct)' : `${crossfadeSec} s`;
    $('#muBalLbl').textContent = balanceVal === 0 ? 'Centre' : (balanceVal < 0 ? `Gauche ${Math.abs(balanceVal)}%` : `Droite ${balanceVal}%`);
    $('#muRevLbl').textContent = String(reverbMix);
    $('#muPreampV').textContent = fmtDb(preampDb);
  }
  async function loadSettings() {
    const s = await rustApi.storeGet<Partial<MusicSettings> | null>('music_settings', null).catch(() => null);
    if (!s || typeof s !== 'object' || settingsTouched) return;
    const num = (v: unknown, min: number, max: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : d);
    const put = (sel: string, v: string | number) => { $<HTMLInputElement>(sel).value = String(v); };
    masterVolPct = num(s.vol, 0, 200, 100); put('#muVol', masterVolPct);
    if (Array.isArray(s.eq)) eqGains = EQ10_BANDS.map((_, i) => num(s.eq![i], -12, 12, 0));
    if (s.preset && s.preset in EQ10_PRESETS) put('#muEqPreset', s.preset);
    preampDb = num(s.preamp, -12, 12, 0); put('#muPreamp', preampDb);
    crossfadeSec = num(s.xf, 0, 12, 3); put('#muXfRange', crossfadeSec);
    if (s.curve === 'linear') { transitionCurve = 'linear'; put('#muXfCurve', 'linear'); }
    if (s.repeat === 'one' || s.repeat === 'off') repeatMode = s.repeat;
    shuffle = s.shuffle === true;
    balanceVal = num(s.bal, -100, 100, 0); put('#muBal', balanceVal);
    reverbMix = num(s.rev, 0, 60, 0); put('#muRev', reverbMix);
    compressorOn = s.comp === true; $<HTMLInputElement>('#muCompChk').checked = compressorOn;
    if (s.viz === 'wave' || s.viz === 'vu') vizMode = s.viz;
    if (s.view === 'artist' || s.view === 'album') { view = s.view; put('#muView', view); }
    resetPlan();
    showModes();
    syncEqSliders();
    renderTrackList();
  }

  let srcA: MediaElementAudioSourceNode | null = null, srcB: MediaElementAudioSourceNode | null = null;
  let audioFailed = false;
  function initAudioGraph() {
    if (audioReady || audioFailed) return;
    try {
      audioCtx = new AudioContext();
      srcA = audioCtx.createMediaElementSource(deckA);
      srcB = audioCtx.createMediaElementSource(deckB);
      deckAGain = audioCtx.createGain();
      deckBGain = audioCtx.createGain();
      deckAGain.gain.value = 1;
      deckBGain.gain.value = 0;

      preampNode = audioCtx.createGain();
      eqNodes = EQ10_BANDS.map((b) => {
        const f = audioCtx!.createBiquadFilter();
        f.type = 'peaking';
        f.frequency.value = b.freq;
        f.Q.value = 1.4;
        f.gain.value = 0;
        return f;
      });

      compNode = audioCtx.createDynamicsCompressor();
      compNode.threshold.value = -18;
      compNode.ratio.value = 4;

      const convolver = audioCtx.createConvolver();
      convolver.buffer = createImpulseResponse(audioCtx);
      dryGain = audioCtx.createGain();
      wetGain = audioCtx.createGain();
      dryGain.gain.value = 1;
      wetGain.gain.value = 0;

      panNode = audioCtx.createStereoPanner();
      masterGain = audioCtx.createGain();

      analyserMain = audioCtx.createAnalyser();
      analyserMain.fftSize = 256;
      const splitter = audioCtx.createChannelSplitter(2);
      analyserL = audioCtx.createAnalyser();
      analyserR = audioCtx.createAnalyser();
      analyserL.fftSize = 128;
      analyserR.fftSize = 128;

      srcA.connect(deckAGain);
      srcB.connect(deckBGain);
      deckAGain.connect(preampNode);
      deckBGain.connect(preampNode);

      let prev: AudioNode = preampNode;
      for (const f of eqNodes) {
        prev.connect(f);
        prev = f;
      }
      prev.connect(compNode);
      compNode.connect(dryGain);
      compNode.connect(convolver);
      convolver.connect(wetGain);

      dryGain.connect(panNode);
      wetGain.connect(panNode);
      panNode.connect(masterGain);
      masterGain.connect(analyserMain);
      analyserMain.connect(audioCtx.destination);
      masterGain.connect(splitter);
      splitter.connect(analyserL, 0);
      splitter.connect(analyserR, 1);

      audioReady = true;
      applyDspSettings();
      startVisualizer();
    } catch {
      audioFailed = true;
      audioCtx?.close().catch(() => {});
      audioCtx = null;
      showToast('Moteur audio indisponible : égaliseur, effets et fondus désactivés.');
      applyDspSettings();
    }
  }

  function applyRate(d: HTMLAudioElement) {
    d.playbackRate = puristBypass ? 1 : playbackSpeed;
    (d as any).preservesPitch = preservePitch;
  }

  function applyDspSettings() {
    [deckA, deckB].forEach((d) => { applyRate(d); if (audioFailed) d.volume = Math.min(1, masterVolPct / 100); });
    if (!audioCtx || !preampNode || !masterGain || !panNode || !dryGain || !wetGain || !compNode) return;
    if (puristBypass) {
      preampNode.gain.value = 1;
      eqNodes.forEach((n) => { n.gain.value = 0; });
      panNode.pan.value = 0;
      dryGain.gain.value = 1;
      wetGain.gain.value = 0;
      compNode.ratio.value = 1;
    } else {
      preampNode.gain.value = Math.pow(10, preampDb / 20);
      eqNodes.forEach((n, i) => { n.gain.value = eqGains[i] || 0; });
      panNode.pan.value = balanceVal / 100;
      const w = reverbMix / 100;
      dryGain.gain.value = 1 - w * 0.45;
      wetGain.gain.value = w;
      compNode.ratio.value = compressorOn ? 6 : 1;
    }
    masterGain.gain.cancelScheduledValues(0); // a sleep-timer fade may be running
    masterGain.gain.value = masterVolPct / 100;
  }

  let vizRunning = false;
  let vizFreqBuf: Uint8Array<ArrayBuffer> | null = null;
  let vizTimeBuf: Uint8Array<ArrayBuffer> | null = null;

  function vizBuf(cur: Uint8Array<ArrayBuffer> | null, size: number): Uint8Array<ArrayBuffer> {
    return cur && cur.length === size ? cur : new Uint8Array(size);
  }

  function startVisualizer() {
    if (vizRunning) return;
    vizRunning = true;
    requestAnimationFrame(drawVisualizer);
  }

  function drawVisualizer() {
    // The loop only lives while a deck is actually playing and the view is on
    // screen: previously it rescheduled and redrew at 60 fps for the whole
    // session, even paused and hidden, allocating fresh buffers every frame.
    const anyPlaying = !deckA.paused || !deckB.paused;
    if (!anyPlaying || !root.classList.contains('active')) { vizRunning = false; return; }
    requestAnimationFrame(drawVisualizer);
    const ctx = vizCanvas.getContext('2d');
    if (!ctx || !analyserMain) return;
    const w = vizCanvas.width, h = vizCanvas.height;
    ctx.fillStyle = '#070b14';
    ctx.fillRect(0, 0, w, h);

    if (vizMode === 'spectrum') {
      const bins = vizBuf(vizFreqBuf, analyserMain.frequencyBinCount);
      vizFreqBuf = bins;
      analyserMain.getByteFrequencyData(bins);
      const bars = 64;
      const bw = (w - 32) / bars;
      for (let i = 0; i < bars; i++) {
        const val = bins[i] / 255;
        const bh = val * (h - 36);
        if (bh > peakHold[i]) peakHold[i] = bh;
        else peakHold[i] = Math.max(0, peakHold[i] - 1.3);
        const grad = ctx.createLinearGradient(0, h, 0, h - bh);
        grad.addColorStop(0, '#2563eb');
        grad.addColorStop(0.6, '#06b6d4');
        grad.addColorStop(1, '#c084fc');
        ctx.fillStyle = grad;
        ctx.fillRect(16 + i * bw, h - 18 - bh, bw - 3, bh);
        ctx.fillStyle = '#f8fafc';
        ctx.fillRect(16 + i * bw, h - 22 - peakHold[i], bw - 3, 2.5);
      }
    } else if (vizMode === 'wave') {
      const td = vizBuf(vizTimeBuf, analyserMain.fftSize);
      vizTimeBuf = td;
      analyserMain.getByteTimeDomainData(td);
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      for (let i = 0; i < td.length; i++) {
        const x = (i / (td.length - 1)) * w;
        const y = (td[i] / 255) * h;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
    } else if (vizMode === 'vu' && analyserL && analyserR) {
      const rms = (an: AnalyserNode) => {
        const buf = vizBuf(vizTimeBuf, an.fftSize);
        vizTimeBuf = buf;
        an.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
        return Math.min(1, Math.sqrt(sum / buf.length) * 2.6);
      };
      const lvlL = rms(analyserL), lvlR = rms(analyserR);
      const drawBar = (y: number, lbl: string, lvl: number) => {
        ctx.fillStyle = '#94a3b8';
        ctx.font = 'bold 16px Segoe UI';
        ctx.fillText(lbl, 24, y + 26);
        ctx.fillStyle = '#1e293b';
        ctx.fillRect(64, y, w - 96, 36);
        const grad = ctx.createLinearGradient(64, 0, w - 32, 0);
        grad.addColorStop(0, '#10b981');
        grad.addColorStop(0.75, '#f59e0b');
        grad.addColorStop(1, '#ef4444');
        ctx.fillStyle = grad;
        ctx.fillRect(64, y, (w - 96) * lvl, 36);
      };
      drawBar(54, 'L', lvlL);
      drawBar(124, 'R', lvlR);
    }
  }

  function updateNowPlayingCard() {
    const tr = playlist[currentIdx];
    const coverBox = $('#muCoverBox');
    if (!tr) {
      $('#muTitle').textContent = 'Aucune musique chargée';
      $('#muArtist').textContent = 'Ouvrez un fichier FLAC, WAV, MP3, OGG ou M4A';
      coverBox.innerHTML = '🎵';
      coverBox.classList.remove('spinning');
      return;
    }
    const meta = metaMap[tr.path] || {};
    const it = info(tr.path, tr.name);
    $('#muTitle').textContent = it.title;
    $('#muArtist').textContent = [it.artist || 'Artiste inconnu', it.album].filter(Boolean).join(' • ');
    const extUpper = (tr.name.split('.').pop() || 'AUDIO').toUpperCase();
    $('#muTrackExt').textContent = extUpper;
    $('#muFormatPill').style.display = 'inline-flex';
    $('#muFormatPill').textContent = `${extUpper} • ${puristBypass ? 'SANS EFFETS' : 'EQ 10 BANDES'}`;
    $('#muFavBtn').textContent = meta.favorite ? '❤️ Favori' : '🤍 Favori';

    if (coverOf(tr.path)) {
      coverBox.innerHTML = `<img src="${esc(coverOf(tr.path))}" alt="Pochette" style="width:100%;height:100%;object-fit:cover;border-radius:inherit;" />`;
    } else {
      coverBox.innerHTML = '🎵';
    }
    const playing = !getActiveAudio().paused;
    coverBox.classList.toggle('spinning', playing && vinylSpin);
  }

  function visibleTracks() {
    const q = searchQ.toLowerCase();
    return playlist
      .map((t, idx) => ({ t, idx, meta: metaMap[t.path] || {}, info: info(t.path, t.name) }))
      .filter(({ t, meta, info: it }) => {
        if (onlyFavs && !meta.favorite) return false;
        if (q && !`${t.name} ${it.title} ${it.artist} ${it.album}`.toLowerCase().includes(q)) return false;
        return true;
      });
  }

  // Very large libraries are shown in slices: thousands of rows froze the view.
  const LIST_SLICE = 400;
  let listMax = LIST_SLICE;
  let view = 'list';
  let openGroup = '';
  let groups: ReturnType<typeof groupTracks> = [];

  function renderTrackList() {
    const list = $('#muTrackList');
    const filtered = visibleTracks();
    $('#muLibCount').textContent = `${filtered.length} piste${filtered.length > 1 ? 's' : ''}`;
    if (!filtered.length) {
      list.innerHTML = `<p class="t-muted" style="color:#94a3b8;font-size:0.78rem;">${playlist.length
        ? 'Aucune piste ne correspond à ce filtre.'
        : 'Cliquez sur « Ouvrir musiques » pour charger vos fichiers FLAC, WAV, MP3…'}</p>`;
      return;
    }
    void loadTags();
    const byIdx = new Map(filtered.map((x) => [x.idx, x]));
    const row = (idx: number, tools: boolean) => {
      const { t, meta, info: it } = byIdx.get(idx)!;
      return `<div class="t-row" data-row="${idx}" style="gap:3px;flex-wrap:nowrap;">
        ${tools ? '<span data-grip title="Glisser pour déplacer (ou Alt + flèches)" style="cursor:grab;touch-action:none;color:var(--t-muted);padding:0 2px;">⠿</span>' : ''}
        <button type="button" class="mp-pl-item ${idx === currentIdx ? 'active' : ''}" data-midx="${idx}" title="${esc(t.name)}" style="flex:1;min-width:0;">
          ${idx === currentIdx ? '▶ ' : ''}${meta.favorite ? '❤️ ' : ''}${esc(it.title)}${it.artist && view !== 'artist' ? `<small style="color:var(--t-muted);"> · ${esc(it.artist)}</small>` : ''}
        </button>
        <button type="button" class="t-btn t-btn-sm" data-mdel="${idx}" title="Retirer de la liste" aria-label="Retirer de la liste" style="padding:2px 6px;">✕</button>
      </div>`;
    };
    if (view !== 'list') {
      groups = groupTracks(filtered, view === 'artist' ? 'artist' : 'album');
      list.innerHTML = groups.map((g, i) => `
        <div class="t-row" style="gap:3px;flex-wrap:nowrap;">
          <button type="button" class="mp-pl-item" data-group="${i}" aria-expanded="${g.key === openGroup}" style="flex:1;min-width:0;">${g.key === openGroup ? '▾' : '▸'} <strong>${esc(g.title)}</strong> <small style="color:var(--t-muted);">${esc(g.sub)}</small></button>
          <button type="button" class="t-btn t-btn-sm" data-gplay="${i}" title="Lire seulement ce groupe" aria-label="Lire seulement ce groupe">▶</button>
        </div>${g.key === openGroup ? g.idx.slice(0, 1000).map((idx) => row(idx, false)).join('') : ''}`).join('');
      return;
    }
    const max = Math.max(listMax, filtered.findIndex((x) => x.idx === currentIdx) + 20);
    list.innerHTML = filtered.slice(0, max).map((x) => row(x.idx, true)).join('')
      + (filtered.length > max ? `<button type="button" class="t-btn t-btn-sm" data-mmore>Afficher plus (${filtered.length - max} restantes)</button>` : '');
  }
  const trackList = $('#muTrackList');
  trackList.addEventListener('click', (e) => {
    const el = e.target as HTMLElement;
    if (el.closest('[data-mmore]')) { listMax += LIST_SLICE; renderTrackList(); return; }
    const del = el.closest<HTMLElement>('[data-mdel]');
    if (del) return removeTrack(Number(del.dataset.mdel));
    const head = el.closest<HTMLElement>('[data-group]');
    if (head) { const k = groups[Number(head.dataset.group)]?.key ?? ''; openGroup = openGroup === k ? '\u0000' : k; renderTrackList(); return; }
    const all = el.closest<HTMLElement>('[data-gplay]');
    if (all) {
      const g = groups[Number(all.dataset.gplay)];
      if (g) { setScope(g.idx); openGroup = g.key; playIndex(g.idx[0], crossfadeSec > 0); }
      return;
    }
    const b = el.closest<HTMLElement>('[data-midx]');
    if (!b) return;
    const idx = Number(b.dataset.midx);
    setScope(view === 'list' ? null : groups.find((g) => g.idx.includes(idx))?.idx || null);
    playIndex(idx, crossfadeSec > 0);
  });
  trackList.addEventListener('keydown', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-midx]');
    if (!b) return;
    const idx = Number(b.dataset.midx);
    if (e.key === 'Delete') { e.preventDefault(); removeTrack(idx); }
    else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && view === 'list') {
      e.preventDefault();
      const to = idx + (e.key === 'ArrowUp' ? -1 : 1);
      moveTrack(idx, to);
      root.querySelector<HTMLElement>(`[data-midx="${to}"]`)?.focus();
    }
  });
  // Dragging a row by its handle.
  trackList.addEventListener('pointerdown', (e) => {
    const grip = (e.target as HTMLElement).closest<HTMLElement>('[data-grip]');
    if (!grip || e.button !== 0) return;
    e.preventDefault();
    const from = Number(grip.closest<HTMLElement>('[data-row]')!.dataset.row);
    let over: HTMLElement | null = null;
    const move = (m: PointerEvent) => {
      const box = trackList.getBoundingClientRect();
      if (m.clientY < box.top + 24) trackList.scrollTop -= 12; else if (m.clientY > box.bottom - 24) trackList.scrollTop += 12;
      if (over) over.style.boxShadow = '';
      over = document.elementFromPoint(m.clientX, m.clientY)?.closest<HTMLElement>('[data-row]') || null;
      if (over) over.style.boxShadow = `0 ${Number(over.dataset.row) > from ? 2 : -2}px 0 var(--t-accent)`;
    };
    const stop = (u: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
      if (over) over.style.boxShadow = '';
      if (u.type === 'pointerup' && over && root.contains(over)) moveTrack(from, Number(over.dataset.row));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  });

  // ---- Changes to the list, all reversible ----
  let undoState: { playlist: MusicTrackItem[]; path: string; at: number; playing: boolean } | null = null;
  let undoTimer: number | undefined;
  function hideUndo() { undoState = null; window.clearTimeout(undoTimer); $('#muUndoBar').style.display = 'none'; }
  /** Call before the change. */
  function keepForUndo(message: string) {
    if (!playlist.length) return;
    const a = getActiveAudio();
    undoState = { playlist: [...playlist], path: playlist[currentIdx]?.path || '', at: a.src ? a.currentTime || 0 : resumeAt, playing: !a.paused };
    $('#muUndoMsg').textContent = message;
    $('#muUndoBar').style.display = 'flex';
    window.clearTimeout(undoTimer);
    undoTimer = window.setTimeout(hideUndo, 60_000);
  }
  function unloadDecks() {
    playSeq++; // drops a track still being opened
    loopA = null; loopB = null;
    pausePlayback();
    [deckA, deckB].forEach((d) => { d.removeAttribute('src'); d.load(); });
    miniOn = false;
    emitMiniState(false);
    $('#muCurTime').textContent = '00:00'; $('#muDurTime').textContent = '00:00';
    $<HTMLInputElement>('#muSeek').value = '0';
  }
  function replaceList(items: MusicTrackItem[], index = -1, at = 0) {
    playlist = items; currentIdx = index; resumeAt = at; listMax = LIST_SLICE;
    shuffleDone = new Set(); shuffleBack = [];
    scope = null;
    resetPlan();
    unloadDecks();
    trackChanged();
    renderTrackList();
    syncPlayState();
    saveSession();
  }
  $('#muUndoBtn').addEventListener('click', () => {
    const u = undoState;
    if (!u) return;
    hideUndo();
    const idx = u.playlist.findIndex((x) => x.path === u.path);
    if (idx >= 0 && playlist[currentIdx]?.path === u.path) {
      // Same track still loaded: only the list comes back, the music goes on.
      playlist = u.playlist; currentIdx = idx; resetPlan(); renderTrackList(); saveSession();
      return;
    }
    replaceList(u.playlist, idx, idx >= 0 ? u.at : 0);
    if (u.playing && idx >= 0) playIndex(idx, false, u.at);
  });
  function moveTrack(from: number, to: number) {
    if (from === to || to < 0 || to >= playlist.length || !playlist[from]) return;
    hideUndo();
    const r = moveItem(playlist, from, to, currentIdx);
    playlist = r.list; currentIdx = r.current;
    resetPlan(); renderTrackList(); saveSession();
  }
  function removeTrack(idx: number) {
    const tr = playlist[idx];
    if (!tr) return;
    const was = !getActiveAudio().paused;
    keepForUndo(`« ${info(tr.path, tr.name).title} » retirée.`);
    if (idx !== currentIdx) {
      playlist.splice(idx, 1);
      if (idx < currentIdx) currentIdx--;
      resetPlan(); renderTrackList(); saveSession();
      return;
    }
    const rest = playlist.filter((_, i) => i !== idx);
    replaceList(rest, rest.length ? Math.min(idx, rest.length - 1) : -1);
    if (was && rest.length) playIndex(currentIdx, false);
  }

  // ---- Named playlists ----
  let lists: NamedList[] = [];
  let listName = '';
  function renderLists() {
    $('#muPlSel').innerHTML = `<option value="">${lists.length ? 'Mes listes…' : 'Aucune liste enregistrée'}</option>` + lists.map((l) => `<option value="${esc(l.id)}">${esc(l.name)} (${l.items.length})</option>`).join('');
  }
  renderLists();
  playlistStore.list().then((l) => { lists = l; renderLists(); }).catch(() => {});
  $('#muPlSel').addEventListener('change', (e) => {
    const l = lists.find((x) => x.id === (e.target as HTMLSelectElement).value);
    if (!l) return;
    keepForUndo(`Liste « ${l.name} » ouverte à la place de l’ancienne.`);
    listName = l.name;
    replaceList(l.items.map((x) => ({ ...x })), l.items.length ? 0 : -1);
    showToast(`Liste « ${l.name} » : ${l.items.length} piste(s).`);
  });
  $('#muPlSave').addEventListener('click', async () => {
    if (!playlist.length) return showToast('La liste est vide.');
    const name = (window.prompt('Nom de la liste :', listName) || '').trim().slice(0, 80);
    if (!name) return;
    if (lists.some((l) => l.name.toLowerCase() === name.toLowerCase()) && !(await window.confirm(`Remplacer la liste « ${name} » par la liste actuelle ?`))) return;
    try { lists = await playlistStore.save(name, playlist); listName = name; renderLists(); showToast(`Liste « ${name} » enregistrée.`); }
    catch (err) { showToast(`Liste non enregistrée : ${String(err)}`); }
  });
  $('#muPlDel').addEventListener('click', async () => {
    const id = $<HTMLSelectElement>('#muPlSel').value;
    const l = lists.find((x) => x.id === id);
    if (!l) return showToast('Choisissez d’abord une liste enregistrée.');
    if (!(await window.confirm(`Supprimer la liste « ${l.name} » ? Les fichiers de musique ne sont pas touchés.`))) return;
    try { lists = await playlistStore.remove(id); renderLists(); showToast('Liste supprimée.'); }
    catch (err) { showToast(`Suppression impossible : ${String(err)}`); }
  });
  $('#muView').addEventListener('change', (e) => { view = (e.target as HTMLSelectElement).value; openGroup = '\u0000'; renderTrackList(); saveSettings(); });

  // ---- Remembered list (main window only: a detached player has its own) ----
  const isMainWindow = !(window as any).__T365_LAUNCH__?.app;
  let sessionTimer: number | undefined;
  let resumeAt = 0;

  function saveSession() {
    if (!isMainWindow) return;
    window.clearTimeout(sessionTimer);
    sessionTimer = window.setTimeout(() => {
      const a = getActiveAudio();
      rustApi.storeSet('music_session', { playlist, index: currentIdx, at: a.src ? a.currentTime || 0 : resumeAt }).catch(() => {});
    }, 400);
  }

  // The position has its own small entry: the whole list is not rewritten every few seconds.
  let posSaved = 0;
  function savePosition() {
    const tr = playlist[currentIdx], a = getActiveAudio();
    if (!isMainWindow || !tr || !a.src) return;
    posSaved = Date.now();
    rustApi.storeSet('music_position', { path: tr.path, at: a.currentTime || 0 }).catch(() => {});
  }
  window.addEventListener('pagehide', savePosition);

  if (isMainWindow) {
    rustApi.storeGet<{ playlist?: MusicTrackItem[]; index?: number; at?: number } | null>('music_session', null).then(async (s) => {
      const pos = await rustApi.storeGet<{ path?: string; at?: number } | null>('music_position', null).catch(() => null);
      const items = Array.isArray(s?.playlist) ? s!.playlist.filter((t) => t && typeof t.path === 'string' && typeof t.name === 'string') : [];
      if (!items.length || playlist.length || playSeq) return; // the user was faster
      playlist = items;
      currentIdx = Number.isInteger(s!.index) && s!.index! >= 0 && s!.index! < items.length ? s!.index! : -1;
      resumeAt = currentIdx >= 0 ? Number(pos?.path === items[currentIdx].path ? pos!.at : s!.at) || 0 : 0;
      trackChanged();
      renderTrackList();
      updateNowPlayingCard();
    }).catch(() => {});
  }

  // ---- Deck switching ----
  let playSeq = 0;
  let fadeTimer: number | null = null;
  let failStreak = 0;
  let plannedNext: number | null = null;
  let preloadPath: string | null = null;
  let preloadReady = false;
  let shuffleDone = new Set<string>();
  let shuffleBack: string[] = [];

  // Playing one artist or album: only these tracks follow each other.
  let scope: string[] | null = null;
  function setScope(idx: number[] | null) { scope = idx ? idx.map((i) => playlist[i].path) : null; resetPlan(); }
  function order(): number[] {
    if (!scope) return playlist.map((_, i) => i);
    const at = new Map(playlist.map((x, i) => [x.path, i]));
    const o = scope.map((x) => at.get(x) ?? -1).filter((i) => i >= 0);
    if (o.includes(currentIdx)) return o;
    scope = null;
    return order();
  }

  const trackListeners = new Set<(path: string | null) => void>();
  function trackChanged() {
    const tr = playlist[currentIdx];
    void lyrics.load(tr?.path || '', tr ? metaMap[tr.path] : undefined);
    if (tr) void loadTrackDetails(tr.path);
    trackListeners.forEach((cb) => { try { cb(tr?.path || null); } catch (err) { console.error(err); } });
  }

  /** File the engine can read: WMA is converted once, in the cache. */
  async function playablePath(path: string): Promise<string> {
    if (!NEEDS_COPY.test(path)) return path;
    if (!(await rustApi.mediaFfmpegStatus().catch(() => null))) {
      showToast('Ce format demande le moteur vidéo : téléchargement unique, connexion Internet nécessaire…');
      await rustApi.mediaInstallFfmpeg();
    }
    showToast('Préparation du fichier WMA…');
    return (await videoTools.playable(path)) || path;
  }

  /** Forget the chosen next track: the list or the play order has changed. */
  function resetPlan() { plannedNext = null; preloadPath = null; preloadReady = false; }

  function setDeckLevels() {
    if (!audioCtx || !deckAGain || !deckBGain) return;
    const now = audioCtx.currentTime;
    [deckAGain, deckBGain].forEach((g, i) => {
      g.gain.cancelScheduledValues(now);
      g.gain.setValueAtTime((i === 0) === (activeDeck === 'A') ? 1 : 0, now);
    });
  }

  /** Ends a fade at once: outgoing track stopped, current one at full level. */
  function endFade() {
    if (fadeTimer !== null) { window.clearTimeout(fadeTimer); fadeTimer = null; }
    crossfadingNow = false;
    getInactiveAudio().pause();
    setDeckLevels();
  }

  function rampDeck(node: GainNode, dir: 'in' | 'out', now: number, dur: number) {
    node.gain.cancelScheduledValues(now);
    node.gain.setValueAtTime(fadeLevel(0, transitionCurve, dir), now);
    for (let i = 1; i <= 32; i++) node.gain.linearRampToValueAtTime(fadeLevel(i / 32, transitionCurve, dir), now + (dur * i) / 32);
  }

  function pausePlayback() {
    endFade();
    getActiveAudio().pause();
    syncPlayState();
  }

  function syncPlayState() {
    $('#muPlayBtn').textContent = getActiveAudio().paused ? '▶ Lire' : '⏸ Pause';
    updateNowPlayingCard();
  }

  async function playIndex(idx: number, useCrossfade: boolean, startAt = 0, goingBack = false) {
    if (idx < 0 || idx >= playlist.length) return;
    const seq = ++playSeq;
    initAudioGraph();
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});

    const tr = playlist[idx];
    const preloaded = preloadReady && preloadPath === tr.path;
    let url = '';
    if (!preloaded) {
      try {
        const real = await playablePath(tr.path);
        if (seq !== playSeq) return;
        url = await rustApi.mediaStreamUrl(real);
      } catch (err) {
        if (seq === playSeq) { crossfadingNow = false; showToast(`Impossible d’ouvrir « ${tr.name} » : ${String(err)}`); }
        return;
      }
      if (seq !== playSeq) return; // another track was chosen meanwhile
    }

    endFade();
    const previous = playlist[currentIdx];
    // The list may have changed while the file was being prepared.
    idx = playlist.indexOf(tr);
    if (idx < 0) return;
    if (previous && previous !== tr && !goingBack) { shuffleBack.push(previous.path); if (shuffleBack.length > 500) shuffleBack.shift(); }
    shuffleDone.add(tr.path);
    currentIdx = idx;
    resumeAt = 0;
    loopA = null; loopB = null;
    resetPlan();

    const fade = useCrossfade && crossfadeSec > 0 && !getActiveAudio().paused && Boolean(audioCtx && deckAGain && deckBGain);
    if (fade || preloaded) activeDeck = activeDeck === 'A' ? 'B' : 'A';
    const deck = getActiveAudio();
    const old = getInactiveAudio();
    if (fade) crossfadingNow = true;
    else { old.pause(); setDeckLevels(); }
    if (!preloaded) {
      deck.src = url;
      deck.currentTime = 0;
      if (startAt > 0.2) deck.addEventListener('loadedmetadata', () => { if (seq === playSeq) deck.currentTime = startAt; }, { once: true });
    }
    applyRate(deck);
    renderTrackList();
    updateNowPlayingCard();
    trackChanged();
    saveSession();

    try {
      await deck.play();
    } catch {
      // Unreadable files are reported by the "error" event; anything else just leaves it paused.
      if (seq === playSeq) { endFade(); syncPlayState(); }
      return;
    }
    if (seq !== playSeq) return;
    if (fade && !deck.paused) {
      const now = audioCtx!.currentTime;
      const dur = crossfadeSec;
      rampDeck((activeDeck === 'A' ? deckBGain : deckAGain)!, 'out', now, dur);
      rampDeck((activeDeck === 'A' ? deckAGain : deckBGain)!, 'in', now, dur);
      fadeTimer = window.setTimeout(() => {
        fadeTimer = null;
        crossfadingNow = false;
        old.pause();
        old.currentTime = 0;
      }, dur * 1000 + 80);
    }
    syncPlayState();
  }

  /** manual = the user pressed "next": it must leave the track even when it is repeated. */
  function nextIndex(manual = false): number {
    if (!playlist.length) return -1;
    if (repeatMode === 'one' && !manual) return currentIdx;
    if (plannedNext !== null && plannedNext < playlist.length) return plannedNext;
    let n = -1;
    const seqIdx = order();
    const here = seqIdx.indexOf(currentIdx);
    if (shuffle && seqIdx.length > 1) {
      const pool = (all: boolean) => seqIdx.filter((i) => i !== currentIdx && (all || !shuffleDone.has(playlist[i].path)));
      let left = pool(false);
      if (!left.length) {
        if (repeatMode === 'off' && !manual) return -1; // everything has been played once
        shuffleDone = new Set();
        left = pool(true);
      }
      n = left[Math.floor(Math.random() * left.length)];
    } else if (here + 1 < seqIdx.length) n = seqIdx[here + 1];
    else if (repeatMode !== 'off') n = seqIdx[0];
    if (n >= 0) plannedNext = n;
    return n;
  }

  // Without a crossfade the next file is loaded ahead of time in the idle deck.
  async function preloadNext() {
    const nxt = nextIndex();
    if (nxt < 0 || nxt === currentIdx || NEEDS_COPY.test(playlist[nxt].path)) return;
    const path = playlist[nxt].path;
    const deck = getInactiveAudio();
    preloadPath = path;
    const url = await rustApi.mediaStreamUrl(path).catch(() => '');
    if (!url || preloadPath !== path || deck !== getInactiveAudio() || crossfadingNow) return;
    deck.preload = 'auto';
    deck.src = url;
    deck.load();
    preloadReady = true;
  }

  function onTrackError() {
    const tr = playlist[currentIdx];
    if (!tr) return;
    showToast(`« ${tr.name} » ne peut pas être lu : fichier absent, abîmé ou format non pris en charge. Essayez de l’ouvrir dans le Lecteur Vidéo.`);
    failStreak++;
    syncPlayState();
    const nxt = failStreak < playlist.length && repeatMode !== 'one' ? nextIndex() : -1;
    const seq = playSeq;
    if (nxt >= 0) window.setTimeout(() => { if (seq === playSeq) playIndex(nxt, false); }, 1500);
  }

  // Off once the mini-player has been closed, until playback starts again.
  let miniOn = false;

  function emitMiniState(active = true) {
    const tr = playlist[currentIdx];
    const a = getActiveAudio();
    window.dispatchEvent(new CustomEvent('t365-nowplaying', {
      detail: {
        source: 'music',
        active: active && Boolean(tr && a.src),
        title: tr ? info(tr.path, tr.name).title : '',
        cover: tr ? coverOf(tr.path) : '',
        playing: !a.paused,
        cur: a.currentTime || 0,
        dur: a.duration || 0
      }
    }));
  }

  window.addEventListener('t365-miniplayer-cmd', (e: Event) => {
    const d = (e as CustomEvent).detail;
    if (!d || d.source !== 'music') return;
    if (d.cmd === 'toggle') $('#muPlayBtn').click();
    else if (d.cmd === 'prev') $('#muPrevBtn').click();
    else if (d.cmd === 'next') $('#muNextBtn').click();
    else if (d.cmd === 'detach') {
      const tr = playlist[currentIdx];
      const at = getActiveAudio().currentTime || 0;
      pausePlayback();
      miniOn = false;
      emitMiniState(false);
      rustApi.openAppWindow('music', tr ? tr.name : 'Musique Hi-Fi', tr ? tr.path : null, at, true)
        .catch((err) => showToast(`Fenêtre non ouverte : ${String(err)}`));
    }
    else if (d.cmd === 'stop') { pausePlayback(); miniOn = false; emitMiniState(false); }
  });

  function bindDeckEvents(deck: HTMLAudioElement, tag: 'A' | 'B') {
    deck.addEventListener('play', () => { startVisualizer(); if (activeDeck === tag) { miniOn = true; syncPlayState(); } });
    deck.addEventListener('playing', () => { if (activeDeck === tag) failStreak = 0; });
    deck.addEventListener('pause', () => { if (activeDeck === tag) { syncPlayState(); saveSession(); savePosition(); } });
    deck.addEventListener('error', () => {
      if (activeDeck === tag) { if (deck.src) onTrackError(); }
      else preloadReady = false;
    });
    deck.addEventListener('timeupdate', () => {
      if (activeDeck !== tag) return;
      const t = deck.currentTime;
      const d = deck.duration || 0;
      $('#muCurTime').textContent = fmtTime(t);
      $('#muDurTime').textContent = fmtTime(d);
      if (d > 0) $<HTMLInputElement>('#muSeek').value = String(Math.round((t / d) * 1000));
      // pause() also fires this event: it must not bring a closed mini-player back.
      if (miniOn) emitMiniState(true);
      lyrics.tick(t);
      if (!deck.paused && Date.now() - posSaved > 10_000) savePosition();
      if (loopA !== null && loopB !== null) {
        if (t >= loopB) deck.currentTime = loopA;
        return; // a looped passage never runs into the next track
      }
      if (deck.paused || crossfadingNow) return;
      const left = (d - t) / (deck.playbackRate || 1);
      if (crossfadeSec > 0) {
        // Trigger seamless crossfade before track end!
        if (d > crossfadeSec + 2 && left <= crossfadeSec) {
          const nxt = nextIndex();
          if (nxt >= 0) { crossfadingNow = true; playIndex(nxt, true); }
        }
      } else if (d > 0 && left < 10 && preloadPath === null) preloadNext();
    });
    deck.addEventListener('ended', () => {
      if (activeDeck !== tag) return;
      if (loopA !== null && loopB !== null) { deck.currentTime = loopA; deck.play().catch(() => {}); return; }
      const nxt = nextIndex();
      if (nxt >= 0) playIndex(nxt, false);
      else syncPlayState();
    });
  }
  bindDeckEvents(deckA, 'A');
  bindDeckEvents(deckB, 'B');

  // Restart the visualizer when the view becomes visible again mid-playback.
  new MutationObserver(() => { if (root.classList.contains('active')) startVisualizer(); })
    .observe(root, { attributes: true, attributeFilter: ['class'] });

  const toItem = (p: string): MusicTrackItem => {
    const name = p.split(/[\\/]/).pop() || p;
    return { path: p, name, ext: (name.split('.').pop() || '').toLowerCase(), size: 0 };
  };

  let launchTimeUsed = false;
  async function openAudioPath(filePath: string, startAtSec = 0) {
    // A window detached from the mini-player resumes where the music was.
    const launch = (window as any).__T365_LAUNCH__ as { media?: string; t?: number } | undefined;
    if (!startAtSec && !launchTimeUsed && launch?.media === filePath) { startAtSec = Number(launch.t) || 0; launchTimeUsed = true; }

    let idx = playlist.findIndex((x) => x.path === filePath);
    if (idx < 0) {
      try {
        const sibs = await rustApi.listSiblingMedia(filePath);
        const audioFiles = (sibs.files || []).filter((f) => AUDIO_EXTS.includes((f.name.split('.').pop() || '').toLowerCase()));
        if (audioFiles.length) {
          // The folder listing skips some formats (WMA): never play a neighbour instead.
          if (!audioFiles.some((x) => x.path === filePath)) audioFiles.push(toItem(filePath));
          if (playlist.length > 1) keepForUndo('Liste remplacée par le dossier de ce fichier.');
          scope = null;
          playlist = audioFiles.sort(byName);
          shuffleDone = new Set(); shuffleBack = [];
          currentIdx = -1;
        }
      } catch {}
      idx = playlist.findIndex((x) => x.path === filePath);
      if (idx < 0) { playlist.push(toItem(filePath)); idx = playlist.length - 1; }
      resetPlan();
    }
    await playIndex(idx, false, startAtSec);
  }

  // UI EVENTS
  $('#muOpenBtn').addEventListener('click', async () => {
    const picked = await rustApi.pickFile([{ name: 'Fichiers Audio Hi-Fi', extensions: AUDIO_EXTS }], true);
    if (!picked.length) return;
    if (picked.length === 1) {
      await openAudioPath(picked[0]);
    } else {
      if (playlist.length > 1) keepForUndo('Liste remplacée par les fichiers choisis.');
      scope = null;
      playlist = picked.map(toItem);
      shuffleDone = new Set(); shuffleBack = [];
      currentIdx = -1;
      resetPlan();
      await playIndex(0, false);
    }
  });

  $('#muAddFolderBtn').addEventListener('click', async () => {
    const dir = await rustApi.pickFolder();
    if (!dir) return;
    let files: MusicTrackItem[];
    try {
      const found = await videoTools.scanFolder(dir, AUDIO_EXTS);
      files = Array.isArray(found) ? found.map(toItem) : await rustApi.listFolderRename(dir, '');
    } catch (err) { return showToast(`Dossier illisible : ${String(err)}`); }
    const audioFiles = files.filter((f) => AUDIO_EXTS.includes(f.ext.toLowerCase())).sort((a, b) => a.path.localeCompare(b.path, 'fr', { numeric: true, sensitivity: 'base' }));
    if (!audioFiles.length) return showToast('Aucun fichier audio dans ce dossier ni dans ses sous-dossiers.');
    const known = new Set(playlist.map((x) => x.path));
    const added = audioFiles.filter((f) => !known.has(f.path));
    playlist = playlist.concat(added);
    resetPlan();
    renderTrackList();
    saveSession();
    showToast(added.length ? `${added.length} piste(s) ajoutée(s), sous-dossiers compris.` : 'Toutes les pistes de ce dossier sont déjà dans la liste.');
    if (currentIdx < 0) await playIndex(0, false);
  });

  $('#muPlayBtn').addEventListener('click', () => {
    const a = getActiveAudio();
    if (!a.src) { if (playlist.length) playIndex(Math.max(0, currentIdx), false, resumeAt); return; }
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    if (a.paused) a.play().catch(() => { showToast('Lecture impossible pour cette piste.'); syncPlayState(); });
    else pausePlayback();
  });
  $('#muPrevBtn').addEventListener('click', () => {
    const a = getActiveAudio();
    if (a.currentTime > 3) { a.currentTime = 0; return; }
    if (!playlist.length) return;
    while (shuffle && shuffleBack.length) {
      const back = shuffleBack.pop();
      const i = playlist.findIndex((x) => x.path === back);
      if (i >= 0) { playIndex(i, crossfadeSec > 0, 0, true); return; }
    }
    const o = order(), i = o.indexOf(currentIdx);
    playIndex(i > 0 ? o[i - 1] : o[o.length - 1], crossfadeSec > 0, 0, true);
  });
  $('#muNextBtn').addEventListener('click', () => {
    const nxt = nextIndex(true);
    if (nxt >= 0) playIndex(nxt, crossfadeSec > 0);
    else if (playlist.length) showToast('Fin de la liste.');
  });
  $('#muSeek').addEventListener('input', (e) => {
    const a = getActiveAudio();
    if (a.duration) a.currentTime = (Number((e.target as HTMLInputElement).value) / 1000) * a.duration;
  });
  $('#muVol').addEventListener('input', (e) => {
    masterVolPct = Number((e.target as HTMLInputElement).value);
    $('#muVolLbl').textContent = `${masterVolPct}%`;
    applyDspSettings();
    saveSettings();
  });
  $('#muShufBtn').addEventListener('click', () => {
    shuffle = !shuffle;
    shuffleDone = new Set(playlist[currentIdx] ? [playlist[currentIdx].path] : []);
    shuffleBack = [];
    resetPlan();
    showModes(); saveSettings();
    showToast(shuffle ? 'Lecture aléatoire activée.' : 'Lecture aléatoire désactivée.');
  });
  $('#muRepBtn').addEventListener('click', () => {
    repeatMode = repeatMode === 'all' ? 'one' : (repeatMode === 'one' ? 'off' : 'all');
    resetPlan();
    showModes(); saveSettings();
  });
  $('#muABBtn').addEventListener('click', () => {
    const t = getActiveAudio().currentTime;
    if (loopA === null) { loopA = t; showToast(`Début boucle A : ${fmtTime(t)}`); }
    else if (loopB === null) {
      if (Math.abs(t - loopA) < 0.5) return showToast('Passage trop court : avancez dans la piste avant de poser le point B.');
      [loopA, loopB] = t > loopA ? [loopA, t] : [t, loopA];
      showToast(`Boucle A→B active : ${fmtTime(loopA)} → ${fmtTime(loopB)}`);
    }
    else { loopA = null; loopB = null; showToast('Boucle A→B effacée.'); }
  });

  // Cover & Metadata editing
  $('#muPickCoverBtn').addEventListener('click', async () => {
    const tr = playlist[currentIdx];
    if (!tr) return showToast('Ouvrez d’abord une musique.');
    const picked = await rustApi.pickFile([{ name: 'Pochette (JPG, PNG, WebP)', extensions: ['jpg', 'jpeg', 'png', 'webp'] }]);
    if (!picked[0]) return;
    let dataUrl: string;
    try {
      const f = await rustApi.readFileDirect(picked[0]);
      const ext = (f.name.split('.').pop() || 'png').toLowerCase();
      const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
      dataUrl = await shrinkCover(`data:${mime};base64,${f.base64}`);
    } catch { return showToast('Cette image ne peut pas être lue.'); }
    const ok = await updateMeta(tr.path, { coverDataUrl: dataUrl });
    updateNowPlayingCard();
    if (ok) showToast('Pochette d’album enregistrée !');
  });

  $('#muFavBtn').addEventListener('click', () => {
    const tr = playlist[currentIdx];
    if (!tr) return;
    updateMeta(tr.path, { favorite: !metaMap[tr.path]?.favorite });
    updateNowPlayingCard();
    renderTrackList();
  });

  $('#muEditMetaBtn').addEventListener('click', async () => {
    const tr = playlist[currentIdx];
    if (!tr) return;
    const cur = metaMap[tr.path] || {};
    const title = prompt('Titre de la piste :', cur.title || tr.name.replace(/\.[^.]+$/, ''));
    if (title === null) return;
    const artist = prompt('Artiste :', cur.artist || '') ?? cur.artist;
    const album = prompt('Album :', cur.album || '') ?? cur.album;
    const saved = updateMeta(tr.path, { title: title.trim(), artist: (artist || '').trim(), album: (album || '').trim() });
    updateNowPlayingCard();
    renderTrackList();
    if (await saved) showToast('Infos enregistrées dans Toolityy. Le fichier lui-même se modifie avec « Tags ID3 ».');
  });

  let searchTimer: number | undefined;
  $('#muSearch').addEventListener('input', (e) => {
    searchQ = (e.target as HTMLInputElement).value;
    listMax = LIST_SLICE;
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(renderTrackList, 120);
  });
  $('#muFavFilter').addEventListener('click', () => { onlyFavs = !onlyFavs; $('#muFavFilter').style.borderColor = onlyFavs ? '#ef4444' : ''; renderTrackList(); });
  $('#muClearPl').addEventListener('click', () => {
    if (!playlist.length) return;
    keepForUndo(`Liste vidée (${playlist.length} piste${playlist.length > 1 ? 's' : ''}).`);
    replaceList([]);
  });
  $('#muSpinChk').addEventListener('change', (e) => { vinylSpin = (e.target as HTMLInputElement).checked; updateNowPlayingCard(); });
  $('#muId3Btn').addEventListener('click', () => openInToolbox('exif', playlist[currentIdx]?.path));

  // Visualizer tabs
  root.querySelectorAll<HTMLButtonElement>('[data-viz]').forEach((b) => {
    b.addEventListener('click', () => { vizMode = (b.dataset.viz || 'spectrum') as any; saveSettings(); });
  });

  // Right rack tabs
  root.querySelectorAll<HTMLButtonElement>('.ps-tab[data-mtab]').forEach((b) => {
    b.addEventListener('click', () => {
      const t = b.dataset.mtab || 'eq';
      root.querySelectorAll('.ps-tab[data-mtab]').forEach((x) => x.classList.toggle('active', x === b));
      (['eq', 'trans', 'dsp', 'lyrics'] as const).forEach((p) => { $(`#muPane-${p}`).style.display = p === t ? 'flex' : 'none'; });
    });
  });

  // 10-band EQ wiring
  function fmtDb(v: number): string {
    return `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`;
  }
  function syncEqSliders() {
    root.querySelectorAll<HTMLInputElement>('[data-meq]').forEach((inp) => {
      const i = Number(inp.dataset.meq);
      inp.value = String(eqGains[i]);
      $(`#meqV${i}`).textContent = fmtDb(eqGains[i]);
    });
    applyDspSettings();
  }
  $('#muEqPreset').addEventListener('change', (e) => {
    const p = EQ10_PRESETS[(e.target as HTMLSelectElement).value];
    if (!p) return;
    eqGains = [...p.gains];
    syncEqSliders();
    saveSettings();
  });
  root.querySelectorAll<HTMLInputElement>('[data-meq]').forEach((inp) => {
    inp.addEventListener('input', () => {
      const i = Number(inp.dataset.meq);
      eqGains[i] = Number(inp.value);
      $(`#meqV${i}`).textContent = fmtDb(eqGains[i]);
      applyDspSettings();
      saveSettings();
    });
  });
  $('#muPreamp').addEventListener('input', (e) => {
    preampDb = Number((e.target as HTMLInputElement).value);
    $('#muPreampV').textContent = fmtDb(preampDb);
    applyDspSettings();
    saveSettings();
  });
  $('#muEqReset').addEventListener('click', () => {
    eqGains = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    preampDb = 0;
    $<HTMLInputElement>('#muPreamp').value = '0';
    $('#muPreampV').textContent = '0.0 dB';
    $<HTMLSelectElement>('#muEqPreset').value = 'flat';
    syncEqSliders();
    saveSettings();
  });

  // Transitions & Crossfade wiring
  $('#muXfRange').addEventListener('input', (e) => {
    crossfadeSec = Number((e.target as HTMLInputElement).value);
    resetPlan();
    $('#muXfLbl').textContent = crossfadeSec === 0 ? '0 s (direct)' : `${crossfadeSec} s`;
    saveSettings();
  });
  $('#muXfCurve').addEventListener('change', (e) => { transitionCurve = (e.target as HTMLSelectElement).value as any; saveSettings(); });
  $('#muTestFadeBtn').addEventListener('click', () => {
    if (playlist.length < 2) return showToast('Chargez au moins 2 pistes pour tester la transition.');
    if (crossfadeSec > 0 && getActiveAudio().paused) return showToast('Lancez d’abord la lecture : le fondu mélange la piste en cours et la suivante.');
    const nxt = nextIndex(true);
    if (nxt < 0) return showToast('Fin de la liste : aucune piste suivante.');
    playIndex(nxt, true);
  });

  // DSP Pro wiring
  $('#muBal').addEventListener('input', (e) => {
    balanceVal = Number((e.target as HTMLInputElement).value);
    $('#muBalLbl').textContent = balanceVal === 0 ? 'Centre' : (balanceVal < 0 ? `Gauche ${Math.abs(balanceVal)}%` : `Droite ${balanceVal}%`);
    applyDspSettings();
    saveSettings();
  });
  $('#muRev').addEventListener('input', (e) => {
    reverbMix = Number((e.target as HTMLInputElement).value);
    $('#muRevLbl').textContent = String(reverbMix);
    applyDspSettings();
    saveSettings();
  });
  $('#muSpd').addEventListener('input', (e) => {
    playbackSpeed = Number((e.target as HTMLInputElement).value) / 100;
    $('#muSpdLbl').textContent = `${playbackSpeed.toFixed(2)}×`;
    applyDspSettings();
  });
  $('#muPitchChk').addEventListener('change', (e) => { preservePitch = (e.target as HTMLInputElement).checked; applyDspSettings(); });
  $('#muCompChk').addEventListener('change', (e) => { compressorOn = (e.target as HTMLInputElement).checked; applyDspSettings(); saveSettings(); });
  $('#muDspReset').addEventListener('click', () => {
    balanceVal = 0; reverbMix = 0; playbackSpeed = 1; preservePitch = true; compressorOn = false;
    $<HTMLInputElement>('#muBal').value = '0'; $('#muBalLbl').textContent = 'Centre';
    $<HTMLInputElement>('#muRev').value = '0'; $('#muRevLbl').textContent = '0';
    $<HTMLInputElement>('#muSpd').value = '100'; $('#muSpdLbl').textContent = '1.00×';
    $<HTMLInputElement>('#muPitchChk').checked = true;
    $<HTMLInputElement>('#muCompChk').checked = false;
    applyDspSettings();
    saveSettings();
  });

  // Purist Bypass toggle
  $('#muBypassBtn').addEventListener('click', () => {
    puristBypass = !puristBypass;
    $('#muBypassBtn').textContent = puristBypass ? '💎 Mode Puriste : sans effets' : '✨ Puriste : DSP actif';
    $('#muBypassBtn').style.borderColor = puristBypass ? '#10b981' : '';
    applyDspSettings();
    updateNowPlayingCard();
    showToast(puristBypass ? 'Mode Puriste activé : égaliseur, effets et vitesse coupés (le volume reste actif).' : 'Égaliseur et effets DSP réactivés.');
  });

  // Sleep timer
  $('#muSleepSel').addEventListener('change', (e) => {
    if (sleepTimerId) { window.clearTimeout(sleepTimerId); sleepTimerId = null; }
    applyDspSettings(); // gives the volume back if the final fade had started
    const mins = Number((e.target as HTMLSelectElement).value);
    if (mins <= 0) { showToast('Minuterie de sommeil désactivée.'); return; }
    showToast(`La musique s’arrêtera en douceur dans ${mins} minutes.`);
    const FADE_SEC = 8;
    const finish = () => {
      sleepTimerId = null;
      pausePlayback();
      applyDspSettings();
      $<HTMLSelectElement>('#muSleepSel').value = '0';
      showToast('⏱ Minuterie terminée — lecture mise en pause.');
    };
    sleepTimerId = window.setTimeout(() => {
      if (!masterGain || !audioCtx || getActiveAudio().paused) return finish();
      const now = audioCtx.currentTime;
      masterGain.gain.cancelScheduledValues(now);
      masterGain.gain.setValueAtTime(masterVolPct / 100, now);
      masterGain.gain.linearRampToValueAtTime(0, now + FADE_SEC);
      sleepTimerId = window.setTimeout(finish, FADE_SEC * 1000);
    }, mins * 60 * 1000 - FADE_SEC * 1000);
  });

  void loadSettings();

  const practice: MusicPractice = {
    audio: getActiveAudio,
    context: () => { initAudioGraph(); return audioCtx; },
    source: () => { initAudioGraph(); return activeDeck === 'A' ? srcA : srcB; },
    bus: () => { initAudioGraph(); return preampNode; },
    current: () => { const tr = playlist[currentIdx]; if (!tr) return null; const it = info(tr.path, tr.name); return { path: tr.path, title: it.title, artist: it.artist }; },
    play: () => { if (getActiveAudio().paused) $('#muPlayBtn').click(); },
    pause: pausePlayback,
    seek: seekTo,
    speed: () => playbackSpeed,
    setSpeed: (v, keepPitch = preservePitch) => {
      playbackSpeed = Math.max(0.25, Math.min(4, v));
      preservePitch = keepPitch;
      $<HTMLInputElement>('#muSpd').value = String(Math.round(playbackSpeed * 100));
      $('#muSpdLbl').textContent = `${playbackSpeed.toFixed(2)}×`;
      $<HTMLInputElement>('#muPitchChk').checked = keepPitch;
      applyDspSettings();
    },
    onTrackChange: (cb) => { trackListeners.add(cb); return () => { trackListeners.delete(cb); }; }
  };
  return { openAudioPath, practice };
}
