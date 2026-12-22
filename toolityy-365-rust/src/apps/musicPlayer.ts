import { rustApi } from '../api/tauriBridge';

export interface MusicPlayerController {
  openAudioPath: (filePath: string) => Promise<void>;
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
}

interface MusicTrackItem {
  path: string;
  name: string;
  ext: string;
  size: number;
}

const AUDIO_EXTS = ['mp3', 'flac', 'wav', 'ogg', 'm4a', 'aac', 'opus', 'wma'];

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

export function mountMusicPlayer(
  root: HTMLElement,
  opts: { showToast: (m: string) => void; openInToolbox: (tab: string) => void }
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
  let sleepEndTs = 0;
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
          <button type="button" class="t-btn t-btn-sm" id="muBypassBtn" title="Couper tout traitement DSP pour une écoute Bit-Perfect">✨ Puriste : DSP actif</button>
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
                <strong>0 s</strong> = Enchaînement <em>Gapless</em> sans coupure (idéal albums live / concerts).<br>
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
        </aside>
      </div>
    </div>
  `;

  const $ = <T extends HTMLElement>(s: string) => root.querySelector(s) as T;
  const vizCanvas = $<HTMLCanvasElement>('#muVizCanvas');

  // Load persisted track metadata (covers, titles, favorites)
  rustApi.storeGet<Record<string, MusicTrackMeta>>('music_meta', {}).then((m) => {
    if (m && typeof m === 'object') metaMap = m;
    renderTrackList();
    updateNowPlayingCard();
  }).catch(() => {});

  function saveMeta() {
    rustApi.storeSet('music_meta', metaMap).catch(() => {});
  }

  function initAudioGraph() {
    if (audioReady) return;
    try {
      audioCtx = new AudioContext();
      const srcA = audioCtx.createMediaElementSource(deckA);
      const srcB = audioCtx.createMediaElementSource(deckB);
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
    } catch {}
  }

  function applyDspSettings() {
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
    masterGain.gain.value = masterVolPct / 100;
    [deckA, deckB].forEach((d) => {
      d.playbackRate = playbackSpeed;
      (d as any).preservesPitch = preservePitch;
    });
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
    const cleanTitle = meta.title || tr.name.replace(/\.[^.]+$/, '');
    $('#muTitle').textContent = cleanTitle;
    $('#muArtist').textContent = [meta.artist || 'Artiste inconnu', meta.album || ''].filter(Boolean).join(' • ');
    const extUpper = (tr.name.split('.').pop() || 'AUDIO').toUpperCase();
    $('#muTrackExt').textContent = extUpper;
    $('#muFormatPill').style.display = 'inline-flex';
    $('#muFormatPill').textContent = `${extUpper} • ${puristBypass ? 'PURISTE BIT-PERFECT' : 'EQ 10 BANDES'}`;
    $('#muFavBtn').textContent = meta.favorite ? '❤️ Favori' : '🤍 Favori';

    if (meta.coverDataUrl) {
      coverBox.innerHTML = `<img src="${meta.coverDataUrl}" alt="Pochette" style="width:100%;height:100%;object-fit:cover;border-radius:inherit;" />`;
    } else {
      coverBox.innerHTML = '🎵';
    }
    const playing = !getActiveAudio().paused;
    coverBox.classList.toggle('spinning', playing && vinylSpin);
  }

  function renderTrackList() {
    const list = $('#muTrackList');
    const filtered = playlist
      .map((t, idx) => ({ t, idx, meta: metaMap[t.path] || {} }))
      .filter(({ t, meta }) => {
        if (onlyFavs && !meta.favorite) return false;
        if (searchQ && !`${t.name} ${meta.title || ''} ${meta.artist || ''} ${meta.album || ''}`.toLowerCase().includes(searchQ.toLowerCase())) return false;
        return true;
      });
    $('#muLibCount').textContent = `${filtered.length} piste${filtered.length > 1 ? 's' : ''}`;
    if (!filtered.length) {
      list.innerHTML = '<p class="t-muted" style="color:#94a3b8;font-size:0.78rem;">Cliquez sur « Ouvrir musiques » pour charger vos fichiers FLAC, WAV, MP3…</p>';
      return;
    }
    list.innerHTML = filtered.map(({ t, idx, meta }) => `
      <button type="button" class="mp-pl-item ${idx === currentIdx ? 'active' : ''}" data-midx="${idx}" title="${esc(t.name)}">
        ${idx === currentIdx ? '▶ ' : ''}${meta.favorite ? '❤️ ' : ''}${esc(meta.title || t.name.replace(/\.[^.]+$/, ''))}
      </button>
    `).join('');
    list.querySelectorAll<HTMLButtonElement>('[data-midx]').forEach((b) => {
      b.addEventListener('click', () => playIndex(Number(b.dataset.midx), crossfadeSec > 0));
    });
  }

  async function playIndex(idx: number, useCrossfade: boolean) {
    if (idx < 0 || idx >= playlist.length) return;
    initAudioGraph();
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});

    const tr = playlist[idx];
    const url = await rustApi.mediaStreamUrl(tr.path);
    currentIdx = idx;
    loopA = null; loopB = null;
    crossfadingNow = false;

    const curAudio = getActiveAudio();
    const nxtAudio = getInactiveAudio();
    const curGain = activeDeck === 'A' ? deckAGain : deckBGain;
    const nxtGain = activeDeck === 'A' ? deckBGain : deckAGain;

    if (useCrossfade && crossfadeSec > 0 && !curAudio.paused && audioCtx && curGain && nxtGain) {
      crossfadingNow = true;
      nxtAudio.src = url;
      nxtAudio.currentTime = 0;
      nxtAudio.playbackRate = playbackSpeed;
      (nxtAudio as any).preservesPitch = preservePitch;
      await nxtAudio.play().catch(() => {});

      const now = audioCtx.currentTime;
      const dur = crossfadeSec;
      curGain.gain.cancelScheduledValues(now);
      nxtGain.gain.cancelScheduledValues(now);
      curGain.gain.setValueAtTime(curGain.gain.value, now);
      nxtGain.gain.setValueAtTime(0.0001, now);

      if (transitionCurve === 'smooth') {
        curGain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
        nxtGain.gain.exponentialRampToValueAtTime(1.0, now + dur);
      } else {
        curGain.gain.linearRampToValueAtTime(0, now + dur);
        nxtGain.gain.linearRampToValueAtTime(1, now + dur);
      }

      const oldAudio = curAudio;
      activeDeck = activeDeck === 'A' ? 'B' : 'A';
      window.setTimeout(() => {
        oldAudio.pause();
        oldAudio.currentTime = 0;
        crossfadingNow = false;
      }, dur * 1000 + 80);
    } else {
      curAudio.pause();
      nxtAudio.pause();
      curAudio.src = url;
      curAudio.currentTime = 0;
      curAudio.playbackRate = playbackSpeed;
      (curAudio as any).preservesPitch = preservePitch;
      if (audioCtx && curGain && nxtGain) {
        const now = audioCtx.currentTime;
        curGain.gain.cancelScheduledValues(now);
        nxtGain.gain.cancelScheduledValues(now);
        curGain.gain.setValueAtTime(1, now);
        nxtGain.gain.setValueAtTime(0, now);
      }
      await curAudio.play().catch(() => {});
    }

    $('#muPlayBtn').textContent = '⏸ Pause';
    renderTrackList();
    updateNowPlayingCard();
  }

  function nextIndex(): number {
    if (!playlist.length) return -1;
    if (repeatMode === 'one') return currentIdx;
    if (shuffle && playlist.length > 1) {
      let n = currentIdx;
      while (n === currentIdx) n = Math.floor(Math.random() * playlist.length);
      return n;
    }
    if (currentIdx + 1 < playlist.length) return currentIdx + 1;
    return repeatMode === 'all' ? 0 : -1;
  }

  function emitMiniState(active = true) {
    const tr = playlist[currentIdx];
    const a = getActiveAudio();
    const meta = tr ? (metaMap[tr.path] || {}) : {};
    window.dispatchEvent(new CustomEvent('t365-nowplaying', {
      detail: {
        source: 'music',
        active: active && Boolean(tr && a.src),
        title: tr ? (meta.title || tr.name.replace(/\.[^.]+$/, '')) : '',
        cover: meta.coverDataUrl || '',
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
      deckA.pause(); deckB.pause();
      $('#muPlayBtn').textContent = '▶ Lire';
      updateNowPlayingCard();
      emitMiniState(false);
      rustApi.openAppWindow('music', tr ? tr.name : 'Musique Hi-Fi', tr ? tr.path : null, at, true).catch(() => {});
    }
    else if (d.cmd === 'stop') { deckA.pause(); deckB.pause(); $('#muPlayBtn').textContent = '▶ Lire'; updateNowPlayingCard(); emitMiniState(false); }
  });

  function bindDeckEvents(deck: HTMLAudioElement, tag: 'A' | 'B') {
    deck.addEventListener('play', () => startVisualizer());
    deck.addEventListener('timeupdate', () => {
      if (activeDeck !== tag) return;
      const t = deck.currentTime;
      const d = deck.duration || 0;
      $('#muCurTime').textContent = fmtTime(t);
      $('#muDurTime').textContent = fmtTime(d);
      if (d > 0) $<HTMLInputElement>('#muSeek').value = String(Math.round((t / d) * 1000));
      emitMiniState(true);
      if (loopA !== null && loopB !== null && loopB > loopA && t >= loopB) {
        deck.currentTime = loopA;
        return;
      }
      // Trigger seamless crossfade before track end!
      if (!crossfadingNow && crossfadeSec > 0 && d > crossfadeSec + 2 && (d - t) <= crossfadeSec) {
        const nxt = nextIndex();
        if (nxt >= 0) playIndex(nxt, true);
      }
    });
    deck.addEventListener('ended', () => {
      if (activeDeck !== tag || crossfadingNow) return;
      const nxt = nextIndex();
      if (nxt >= 0) playIndex(nxt, false);
      else { $('#muPlayBtn').textContent = '▶ Lire'; updateNowPlayingCard(); }
    });
  }
  bindDeckEvents(deckA, 'A');
  bindDeckEvents(deckB, 'B');

  // Restart the visualizer when the view becomes visible again mid-playback.
  new MutationObserver(() => { if (root.classList.contains('active')) startVisualizer(); })
    .observe(root, { attributes: true, attributeFilter: ['class'] });

  async function openAudioPath(filePath: string) {
    try {
      const sibs = await rustApi.listSiblingMedia(filePath);
      const audioFiles = (sibs.files || []).filter((f) => AUDIO_EXTS.includes((f.name.split('.').pop() || '').toLowerCase()));
      if (audioFiles.length) {
        playlist = audioFiles;
        const idx = playlist.findIndex((x) => x.path === filePath);
        await playIndex(idx >= 0 ? idx : 0, false);
        return;
      }
    } catch {}
    const name = filePath.split(/[\\/]/).pop() || filePath;
    if (!playlist.some((x) => x.path === filePath)) {
      playlist.push({ path: filePath, name, ext: (name.split('.').pop() || '').toLowerCase(), size: 0 });
    }
    await playIndex(playlist.findIndex((x) => x.path === filePath), false);
  }

  // UI EVENTS
  $('#muOpenBtn').addEventListener('click', async () => {
    const picked = await rustApi.pickFile([{ name: 'Fichiers Audio Hi-Fi', extensions: AUDIO_EXTS }], true);
    if (!picked.length) return;
    if (picked.length === 1) {
      await openAudioPath(picked[0]);
    } else {
      playlist = picked.map((p) => {
        const name = p.split(/[\\/]/).pop() || p;
        return { path: p, name, ext: (name.split('.').pop() || '').toLowerCase(), size: 0 };
      });
      await playIndex(0, false);
    }
  });

  $('#muAddFolderBtn').addEventListener('click', async () => {
    const dir = await rustApi.pickFolder();
    if (!dir) return;
    const files = await rustApi.listFolderRename(dir, '');
    const audioFiles = files.filter((f) => AUDIO_EXTS.includes(f.ext.toLowerCase()));
    if (!audioFiles.length) return showToast('Aucun fichier audio trouvé dans ce dossier.');
    for (const f of audioFiles) {
      if (!playlist.some((x) => x.path === f.path)) playlist.push(f);
    }
    renderTrackList();
    showToast(`${audioFiles.length} piste(s) ajoutée(s) !`);
    if (currentIdx < 0) await playIndex(0, false);
  });

  $('#muPlayBtn').addEventListener('click', () => {
    const a = getActiveAudio();
    if (!a.src && playlist.length) { playIndex(0, false); return; }
    if (!a.src) return;
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    if (a.paused) { a.play(); $('#muPlayBtn').textContent = '⏸ Pause'; }
    else { a.pause(); $('#muPlayBtn').textContent = '▶ Lire'; }
    updateNowPlayingCard();
  });
  $('#muPrevBtn').addEventListener('click', () => {
    const a = getActiveAudio();
    if (a.currentTime > 3) { a.currentTime = 0; return; }
    if (playlist.length) playIndex((currentIdx - 1 + playlist.length) % playlist.length, crossfadeSec > 0);
  });
  $('#muNextBtn').addEventListener('click', () => {
    const nxt = nextIndex();
    if (nxt >= 0) playIndex(nxt, crossfadeSec > 0);
  });
  $('#muSeek').addEventListener('input', (e) => {
    const a = getActiveAudio();
    if (a.duration) a.currentTime = (Number((e.target as HTMLInputElement).value) / 1000) * a.duration;
  });
  $('#muVol').addEventListener('input', (e) => {
    masterVolPct = Number((e.target as HTMLInputElement).value);
    $('#muVolLbl').textContent = `${masterVolPct}%`;
    applyDspSettings();
  });
  $('#muShufBtn').addEventListener('click', () => {
    shuffle = !shuffle;
    $('#muShufBtn').style.borderColor = shuffle ? '#38bdf8' : '';
    showToast(shuffle ? 'Lecture aléatoire activée.' : 'Lecture aléatoire désactivée.');
  });
  $('#muRepBtn').addEventListener('click', () => {
    repeatMode = repeatMode === 'all' ? 'one' : (repeatMode === 'one' ? 'off' : 'all');
    $('#muRepBtn').textContent = repeatMode === 'all' ? '🔁 Tous' : (repeatMode === 'one' ? '🔂 1 piste' : '➡️ Off');
  });
  $('#muABBtn').addEventListener('click', () => {
    const t = getActiveAudio().currentTime;
    if (loopA === null) { loopA = t; showToast(`Début boucle A : ${fmtTime(t)}`); }
    else if (loopB === null) { loopB = t; showToast(`Boucle A→B active : ${fmtTime(loopA)} → ${fmtTime(loopB)}`); }
    else { loopA = null; loopB = null; showToast('Boucle A→B effacée.'); }
  });

  // Cover & Metadata editing
  $('#muPickCoverBtn').addEventListener('click', async () => {
    const tr = playlist[currentIdx];
    if (!tr) return showToast('Ouvrez d’abord une musique.');
    const picked = await rustApi.pickFile([{ name: 'Pochette (JPG, PNG, WebP)', extensions: ['jpg', 'jpeg', 'png', 'webp'] }]);
    if (!picked[0]) return;
    const f = await rustApi.readFileDirect(picked[0]);
    const ext = (f.name.split('.').pop() || 'png').toLowerCase();
    const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
    const dataUrl = `data:${mime};base64,${f.base64}`;
    metaMap[tr.path] = { ...(metaMap[tr.path] || {}), coverDataUrl: dataUrl };
    saveMeta();
    updateNowPlayingCard();
    showToast('Pochette d’album enregistrée !');
  });

  $('#muFavBtn').addEventListener('click', () => {
    const tr = playlist[currentIdx];
    if (!tr) return;
    const cur = metaMap[tr.path] || {};
    metaMap[tr.path] = { ...cur, favorite: !cur.favorite };
    saveMeta();
    updateNowPlayingCard();
    renderTrackList();
  });

  $('#muEditMetaBtn').addEventListener('click', () => {
    const tr = playlist[currentIdx];
    if (!tr) return;
    const cur = metaMap[tr.path] || {};
    const title = prompt('Titre de la piste :', cur.title || tr.name.replace(/\.[^.]+$/, ''));
    if (title === null) return;
    const artist = prompt('Artiste :', cur.artist || '') ?? cur.artist;
    const album = prompt('Album :', cur.album || '') ?? cur.album;
    metaMap[tr.path] = { ...cur, title: title.trim(), artist: (artist || '').trim(), album: (album || '').trim() };
    saveMeta();
    updateNowPlayingCard();
    renderTrackList();
  });

  $('#muSearch').addEventListener('input', (e) => { searchQ = (e.target as HTMLInputElement).value; renderTrackList(); });
  $('#muFavFilter').addEventListener('click', () => { onlyFavs = !onlyFavs; $('#muFavFilter').style.borderColor = onlyFavs ? '#ef4444' : ''; renderTrackList(); });
  $('#muClearPl').addEventListener('click', () => { playlist = []; currentIdx = -1; deckA.pause(); deckB.pause(); renderTrackList(); updateNowPlayingCard(); });
  $('#muSpinChk').addEventListener('change', (e) => { vinylSpin = (e.target as HTMLInputElement).checked; updateNowPlayingCard(); });
  $('#muId3Btn').addEventListener('click', () => openInToolbox('exif'));

  // Visualizer tabs
  root.querySelectorAll<HTMLButtonElement>('[data-viz]').forEach((b) => {
    b.addEventListener('click', () => { vizMode = (b.dataset.viz || 'spectrum') as any; });
  });

  // Right rack tabs
  root.querySelectorAll<HTMLButtonElement>('.ps-tab[data-mtab]').forEach((b) => {
    b.addEventListener('click', () => {
      const t = b.dataset.mtab || 'eq';
      root.querySelectorAll('.ps-tab[data-mtab]').forEach((x) => x.classList.toggle('active', x === b));
      (['eq', 'trans', 'dsp'] as const).forEach((p) => { $(`#muPane-${p}`).style.display = p === t ? 'flex' : 'none'; });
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
  });
  root.querySelectorAll<HTMLInputElement>('[data-meq]').forEach((inp) => {
    inp.addEventListener('input', () => {
      const i = Number(inp.dataset.meq);
      eqGains[i] = Number(inp.value);
      $(`#meqV${i}`).textContent = fmtDb(eqGains[i]);
      applyDspSettings();
    });
  });
  $('#muPreamp').addEventListener('input', (e) => {
    preampDb = Number((e.target as HTMLInputElement).value);
    $('#muPreampV').textContent = fmtDb(preampDb);
    applyDspSettings();
  });
  $('#muEqReset').addEventListener('click', () => {
    eqGains = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    preampDb = 0;
    $<HTMLInputElement>('#muPreamp').value = '0';
    $('#muPreampV').textContent = '0.0 dB';
    $<HTMLSelectElement>('#muEqPreset').value = 'flat';
    syncEqSliders();
  });

  // Transitions & Crossfade wiring
  $('#muXfRange').addEventListener('input', (e) => {
    crossfadeSec = Number((e.target as HTMLInputElement).value);
    $('#muXfLbl').textContent = crossfadeSec === 0 ? '0 s (Gapless)' : `${crossfadeSec} s`;
  });
  $('#muXfCurve').addEventListener('change', (e) => { transitionCurve = (e.target as HTMLSelectElement).value as any; });
  $('#muTestFadeBtn').addEventListener('click', () => {
    const nxt = nextIndex();
    if (nxt < 0) return showToast('Chargez au moins 2 pistes pour tester la transition.');
    playIndex(nxt, true);
  });

  // DSP Pro wiring
  $('#muBal').addEventListener('input', (e) => {
    balanceVal = Number((e.target as HTMLInputElement).value);
    $('#muBalLbl').textContent = balanceVal === 0 ? 'Centre' : (balanceVal < 0 ? `Gauche ${Math.abs(balanceVal)}%` : `Droite ${balanceVal}%`);
    applyDspSettings();
  });
  $('#muRev').addEventListener('input', (e) => {
    reverbMix = Number((e.target as HTMLInputElement).value);
    $('#muRevLbl').textContent = String(reverbMix);
    applyDspSettings();
  });
  $('#muSpd').addEventListener('input', (e) => {
    playbackSpeed = Number((e.target as HTMLInputElement).value) / 100;
    $('#muSpdLbl').textContent = `${playbackSpeed.toFixed(2)}×`;
    applyDspSettings();
  });
  $('#muPitchChk').addEventListener('change', (e) => { preservePitch = (e.target as HTMLInputElement).checked; applyDspSettings(); });
  $('#muCompChk').addEventListener('change', (e) => { compressorOn = (e.target as HTMLInputElement).checked; applyDspSettings(); });
  $('#muDspReset').addEventListener('click', () => {
    balanceVal = 0; reverbMix = 0; playbackSpeed = 1; preservePitch = true; compressorOn = false;
    $<HTMLInputElement>('#muBal').value = '0'; $('#muBalLbl').textContent = 'Centre';
    $<HTMLInputElement>('#muRev').value = '0'; $('#muRevLbl').textContent = '0';
    $<HTMLInputElement>('#muSpd').value = '100'; $('#muSpdLbl').textContent = '1.00×';
    $<HTMLInputElement>('#muPitchChk').checked = true;
    $<HTMLInputElement>('#muCompChk').checked = false;
    applyDspSettings();
  });

  // Purist Bypass toggle
  $('#muBypassBtn').addEventListener('click', () => {
    puristBypass = !puristBypass;
    $('#muBypassBtn').textContent = puristBypass ? '💎 Mode Puriste : BIT-PERFECT' : '✨ Puriste : DSP actif';
    $('#muBypassBtn').style.borderColor = puristBypass ? '#10b981' : '';
    applyDspSettings();
    updateNowPlayingCard();
    showToast(puristBypass ? 'Mode Puriste activé : signal audio 100 % brut sans traitement.' : 'Égaliseur et effets DSP réactivés.');
  });

  // Sleep timer
  $('#muSleepSel').addEventListener('change', (e) => {
    if (sleepTimerId) { window.clearTimeout(sleepTimerId); sleepTimerId = null; }
    const mins = Number((e.target as HTMLSelectElement).value);
    if (mins <= 0) { showToast('Minuterie de sommeil désactivée.'); return; }
    sleepEndTs = Date.now() + mins * 60 * 1000;
    showToast(`La musique s’arrêtera en douceur dans ${mins} minutes.`);
    sleepTimerId = window.setTimeout(() => {
      if (Date.now() >= sleepEndTs - 500) {
        deckA.pause(); deckB.pause();
        $('#muPlayBtn').textContent = '▶ Lire';
        $<HTMLSelectElement>('#muSleepSel').value = '0';
        updateNowPlayingCard();
        showToast('⏱ Minuterie terminée — lecture mise en pause.');
      }
    }, mins * 60 * 1000);
  });

  return { openAudioPath };
}
