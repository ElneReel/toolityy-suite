/** "Travailler le morceau": practice tools for musicians, next to the music player. */
import { beatList, type ChordSpan } from './analysis';
import { renderToFile } from './exporter';
import { PracticeEngine } from './practiceEngine';
import type { ClickSound, ListenMode } from './renderer';
import { cleanSong, emptySong, newId, readPeaks, SongLibrary, writePeaks, type Grid, type MusicianStore, type SongData } from './songData';
import { fingerprint, openSource, openUrl } from './source';
import { assign, cleanKeys, commandFor, COMMANDS, defaultKeys, keyId, keyLabel, type Command, type KeyMap } from './shortcuts';
import { sendToStudio, toStudio } from './studio';
import { capoAdvice, capoRoot, chordName, guitarSvg, keyName, midiHz, mod12, nearest, noteName, parseChord, pianoSvg, TUNINGS, type Naming } from './theory';
import { TunerSession } from './tuner';
import { CHORD_H, drawDetail, drawOverview, type Scene } from './waveform';

/** What the practice mode needs from the music player. */
export interface MusicianPlayer {
  /** Song on screen, null when the list is empty. */
  getTrack(): { path: string; title: string } | null;
  /** Element playing it: gives the starting position, and gets the position back on closing. */
  getAudio(): HTMLAudioElement;
  /** Creates the audio graph if needed. `input` is the node before the equaliser. */
  getGraph(): { context: AudioContext; input: AudioNode } | null;
  pause(): void;
  streamUrl(path: string): Promise<string>;
  /** Calls back when another song is chosen, or when the player itself starts. Returns how to stop. */
  onChange(cb: (what: 'track' | 'play') => void): () => void;
  store: MusicianStore;
  /** Asks where to save, writes, and returns the path (null when cancelled). Must refuse `forbidden`. */
  saveFile(blob: Blob, name: string, forbidden: string): Promise<string | null>;
  toast(message: string): void;
  /** Opens the music studio and returns its frame. Without it, the button is hidden. */
  openStudio?(): Promise<HTMLIFrameElement | null> | HTMLIFrameElement | null;
}
export interface MusicianPanel { open(): Promise<void>; close(): void; readonly isOpen: boolean; destroy(): void }

interface Prefs { keys: KeyMap; naming: Naming; a4: number; count: number; countEach: boolean; snap: boolean; clickVol: number; sound: ClickSound; sub: number; preset: string }
const cleanPrefs = (d: any): Prefs => {
  const n = (v: any, x: number, a: number, b: number) => (Number.isFinite(v) ? Math.max(a, Math.min(b, v)) : x);
  return { keys: cleanKeys(d?.keys), naming: d?.naming === 'en' ? 'en' : 'fr', a4: n(d?.a4, 440, 415, 466), count: Math.round(n(d?.count, 0, 0, 2)), countEach: Boolean(d?.countEach), snap: d?.snap !== false, clickVol: n(d?.clickVol, 0.8, 0, 1.5), sound: ['clic', 'bois', 'doux'].includes(d?.sound) ? d.sound : 'clic', sub: Math.round(n(d?.sub, 1, 1, 4)), preset: Object.hasOwn(TUNINGS, d?.preset ?? '') ? d.preset : 'chroma' };
};

const esc = (s: string) => s.replace(/[&<>"']/g, (m) => `&#${m.charCodeAt(0)};`);
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const time = (s: number) => { const t = Math.max(0, s), m = Math.floor(t / 60); return `${m}:${(t - m * 60).toFixed(2).padStart(5, '0').replace('.', ',')}`; };
const pct = (v: number) => `${Math.round(v * 100)} %`;
const signed = (v: number) => (v > 0 ? `+${v}` : `${v}`);

const BANDS: Record<string, [string, [number, number] | null]> = { all: ['Tout', null], bass: ['Basse', [20, 250]], low: ['Bas-médiums', [200, 800]], mid: ['Médiums', [500, 2500]], high: ['Aigus', [2500, 20000]] };
const MODES: [ListenMode, string][] = [['stereo', 'Stéréo'], ['left', 'Gauche seule'], ['right', 'Droite seule'], ['mono', 'Mono'], ['novoice', 'Atténuer la voix (approximatif)']];
const TABS = [['loop', 'Boucles'], ['speed', 'Vitesse et tonalité'], ['tempo', 'Tempo et métronome'], ['marks', 'Repères et notes'], ['chords', 'Accords'], ['listen', 'Écoute'], ['tuner', 'Accordeur'], ['export', 'Exporter'], ['keys', 'Raccourcis et pédale']];

const CSS = `
.mz{pointer-events:auto;display:flex;flex-direction:column;gap:10px;height:100%;min-height:0;overflow:auto;padding:12px;background:var(--t-bg);color:var(--t-text);box-sizing:border-box}
.mz[hidden],.mz [hidden]{display:none!important}
.mz canvas{display:block;width:100%;background:var(--t-surface);border:1px solid var(--t-border);border-radius:8px;box-sizing:border-box;touch-action:none}
.mz-now{display:flex;align-items:center;gap:18px;flex-wrap:wrap}
.mz-now b{font-size:2rem;font-variant-numeric:tabular-nums;line-height:1.1}
.mz-now span{font-size:.78rem;color:var(--t-muted);display:block}
.mz-big{display:grid;grid-template-columns:repeat(auto-fit,minmax(104px,1fr));gap:8px}
.mz-big .t-btn{min-height:60px;font-size:1.05rem;font-weight:600}
.mz .t-btn[aria-pressed=true],.mz .t-btn[aria-selected=true]{outline:2px solid var(--t-accent);outline-offset:-2px;font-weight:700}
.mz .t-btn:focus-visible,.mz input:focus-visible,.mz select:focus-visible{outline:3px solid var(--t-accent);outline-offset:1px}
.mz .t-btn{font-family:inherit}
.mz-tabs{display:flex;gap:6px;flex-wrap:wrap}
.mz-pane{background:var(--t-surface);border:1px solid var(--t-border);border-radius:10px;padding:12px;display:flex;flex-direction:column;gap:12px}
.mz-pane label{font-size:.84rem}.mz-pane input[type=number]{width:84px}.mz-pane input[type=text]{max-width:260px}.mz-pane .t-select{width:auto}
.mz-pane input[type=range]{width:min(320px,100%)}.mz-pane p{margin:0;font-size:.84rem}
.mz-list{display:flex;flex-direction:column;gap:6px;max-height:260px;overflow:auto}
.mz-item{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.mz-needle{position:relative;height:34px;border:1px solid var(--t-border);border-radius:8px;overflow:hidden}
.mz-needle::before{content:'';position:absolute;left:50%;top:0;bottom:0;width:2px;background:var(--t-ok)}
.mz-needle i{position:absolute;top:3px;bottom:3px;width:6px;margin-left:-3px;border-radius:3px;background:var(--t-text);left:50%}
.mz-dia{display:flex;gap:16px;align-items:center;flex-wrap:wrap}`;

const num = (id: string, label: string, min: number, max: number, step: number, v: number) => `<label class="t-row">${label} <input class="t-input" type="number" id="${id}" min="${min}" max="${max}" step="${step}" value="${v}"></label>`;
const btn = (act: string, label: string, title = '') => `<button type="button" class="t-btn" data-act="${act}"${title ? ` title="${title}"` : ''}>${label}</button>`;

const HTML = `
<div class="t-between"><div><strong id="mzTitle">Travailler le morceau</strong><div class="t-muted" id="mzStatus" role="status"></div></div>${btn('close', 'Fermer')}</div>
<div class="mz-now"><div><span>Position</span><b id="mzTime">0:00,00</b></div><div><span>Vitesse</span><b id="mzSpeedNow">100 %</b></div><div><span>Accord (estimation)</span><b id="mzChordNow">–</b></div><div><span>Partie</span><b id="mzPartNow">–</b></div><div><span>Tour de boucle</span><b id="mzLoops">0</b></div></div>
<canvas id="mzOver" style="height:46px" aria-label="Vue d’ensemble du morceau. Cliquez pour vous déplacer."></canvas>
<canvas id="mzDet" style="height:190px" aria-label="Vue agrandie. Cliquez pour vous déplacer, glissez pour choisir une boucle, tirez les bords A et B pour l’ajuster."></canvas>
<div class="mz-big">${btn('restart', '⏮ Début', 'Revenir au début de la boucle ou du morceau')}${btn('play', '▶ Lire')}${btn('slower', '− 5 %', 'Ralentir')}${btn('faster', '+ 5 %', 'Accélérer')}${btn('setA', 'A : début', 'Poser le début de la boucle ici')}${btn('setB', 'B : fin', 'Poser la fin de la boucle ici')}${btn('loop', 'Boucle')}${btn('metro', 'Métronome')}</div>
<div class="t-row">${btn('zoomOut', 'Zoom −')}${btn('zoomIn', 'Zoom +')}${btn('zoomLoop', 'Voir la boucle')}<label class="t-row"><input type="checkbox" id="mzSnap"> Caler sur les temps</label></div>
<div class="mz-tabs" role="tablist">${TABS.map(([k, l]) => `<button type="button" class="t-btn" role="tab" data-tab="${k}">${l}</button>`).join('')}</div>
<section class="mz-pane" data-pane="loop">
  <div class="t-row"><strong id="mzLoopTxt">Aucune boucle</strong></div>
  <div class="t-row">Début A ${btn('aLeft', '◀ 10 ms')}${btn('aRight', '10 ms ▶')} Fin B ${btn('bLeft', '◀ 10 ms')}${btn('bRight', '10 ms ▶')}${btn('loopClear', 'Effacer la boucle')}</div>
  <div class="t-row"><label class="t-row">Décompte <select class="t-select" id="mzCount"><option value="0">Aucun</option><option value="1">1 mesure</option><option value="2">2 mesures</option></select></label><label class="t-row"><input type="checkbox" id="mzCountEach"> Avant chaque tour (sinon la boucle s’enchaîne sans coupure)</label></div>
  <div class="t-row"><input class="t-input" type="text" id="mzLoopName" maxlength="80" placeholder="Nom de la boucle" aria-label="Nom de la boucle">${btn('loopSave', 'Garder cette boucle')}</div>
  <div class="mz-list" id="mzLoopList"></div>
  <strong>Entraînement progressif</strong>
  <div class="t-row">${num('mzTrStart', 'Départ %', 25, 200, 5, 60)}${num('mzTrStep', 'Ajouter %', 1, 50, 1, 5)}${num('mzTrEvery', 'tous les (tours)', 1, 50, 1, 2)}${num('mzTrEnd', 'jusqu’à %', 25, 200, 5, 100)}${btn('train', 'Commencer')}</div>
</section>
<section class="mz-pane" data-pane="speed">
  <label>Vitesse <strong id="mzSpeedTxt"></strong><br><input type="range" id="mzSpeed" min="25" max="200" step="1"></label>
  <div class="t-row">${[25, 50, 60, 70, 75, 80, 90, 100, 125, 150].map((v) => `<button type="button" class="t-btn t-btn-sm" data-speed="${v}">${v} %</button>`).join('')}</div>
  <div class="t-row">Tonalité ${btn('semiDown', '− ½ ton')}<strong id="mzSemi"></strong>${btn('semiUp', '+ ½ ton')}</div>
  <label>Accord fin <strong id="mzCentsTxt"></strong><br><input type="range" id="mzCents" min="-120" max="120" step="1"></label>
  <div class="t-row"><span id="mzTuneTxt"></span>${num('mzTarget', 'L’amener à La =', 415, 466, 1, 440)}${btn('tuneTo', 'Ajuster')}${btn('pitchReset', 'Hauteur d’origine')}</div>
  <p class="t-muted">La vitesse et la hauteur sont indépendantes. Les notes restent justes au ralenti.</p>
</section>
<section class="mz-pane" data-pane="tempo">
  <div class="t-row">${num('mzBpm', 'Tempo du morceau', 20, 400, 0.01, 120)}${btn('half', '÷ 2')}${btn('double', '× 2')}${btn('tap', 'Battre le tempo')}${btn('firstHere', 'Le temps 1 est ici')}</div>
  <div class="t-row">Décaler la grille ${btn('gridLeft', '◀ 5 ms')}${btn('gridRight', '5 ms ▶')}</div>
  <p class="t-muted" id="mzBpmTxt"></p>
  <div class="t-row"><label class="t-row">Tonalité <select class="t-select" id="mzKey"></select></label><span class="t-muted" id="mzKeyTxt"></span>${btn('reanalyse', 'Refaire l’analyse')}</div>
  <strong>Métronome</strong>
  <div class="t-row"><label class="t-row">Temps par mesure <select class="t-select" id="mzBar">${Array.from({ length: 12 }, (_, i) => `<option>${i + 1}</option>`).join('')}</select></label><label class="t-row">Subdivision <select class="t-select" id="mzSub"><option value="1">Aucune</option><option value="2">Croches</option><option value="3">Triolets</option><option value="4">Doubles croches</option></select></label><label class="t-row">Son <select class="t-select" id="mzSound"><option value="clic">Clic</option><option value="bois">Bois</option><option value="doux">Doux</option></select></label></div>
  <label>Volume du métronome<br><input type="range" id="mzClickVol" min="0" max="150"></label>
  <div class="t-row" id="mzAccents"></div>
  <div class="t-row">${num('mzFreeBpm', 'Métronome seul, tempo', 20, 400, 1, 100)}${btn('freeUse', 'Prendre le tempo du morceau')}${btn('free', '▶ Métronome seul')}<strong id="mzBeat" aria-hidden="true"></strong></div>
</section>
<section class="mz-pane" data-pane="marks">
  <div class="t-row">${['Intro', 'Couplet', 'Pré-refrain', 'Refrain', 'Pont', 'Solo', 'Fin'].map((m) => `<button type="button" class="t-btn t-btn-sm" data-mark="${m}">+ ${m}</button>`).join('')}<input class="t-input" type="text" id="mzMarkName" maxlength="80" placeholder="Autre nom" aria-label="Nom du repère">${btn('addMark', 'Ajouter ici')}</div>
  <div class="mz-list" id="mzMarkList"></div>
  <label>Notes sur ce morceau<textarea class="t-textarea" id="mzNotes" rows="5" maxlength="50000"></textarea></label>
</section>
<section class="mz-pane" data-pane="chords">
  <p class="t-muted">Accords estimés par calcul, à vérifier à l’oreille. Seuls les accords majeurs, mineurs et de septième sont proposés ; vous pouvez tout corriger.</p>
  <div class="mz-dia"><b id="mzChName" style="font-size:2rem"></b><div id="mzGuitar"></div><div id="mzPiano"></div></div>
  <div class="t-row"><label class="t-row">Accord à cet endroit <input class="t-input" type="text" id="mzChEdit" maxlength="12" placeholder="Ex. : Lam, Sol7, C, –"></label>${btn('chSet', 'Corriger')}${btn('chSplit', 'Couper ici')}${btn('chMerge', 'Joindre au précédent')}</div>
  <div class="t-row"><label class="t-row">Capo <select class="t-select" id="mzCapo">${Array.from({ length: 12 }, (_, i) => `<option value="${i}">${i ? `Case ${i}` : 'Sans'}</option>`).join('')}</select></label><span class="t-muted" id="mzCapoTxt"></span><label class="t-row">Noms <select class="t-select" id="mzNaming"><option value="fr">Do Ré Mi</option><option value="en">C D E</option></select></label></div>
</section>
<section class="mz-pane" data-pane="listen">
  <div class="t-row" id="mzModes">${MODES.map(([k, l]) => `<button type="button" class="t-btn" data-mode="${k}">${l}</button>`).join('')}</div>
  <p class="t-muted" id="mzModeTxt">« Atténuer la voix » retire ce qui est identique à gauche et à droite. Selon le mixage, la voix baisse beaucoup, un peu, ou pas du tout, et d’autres instruments peuvent disparaître.</p>
  <div class="t-row" id="mzBands">${Object.entries(BANDS).map(([k, [l]]) => `<button type="button" class="t-btn" data-band="${k}">${l}</button>`).join('')}</div>
</section>
<section class="mz-pane" data-pane="tuner">
  <div class="t-row"><label class="t-row">Instrument <select class="t-select" id="mzPreset">${Object.entries(TUNINGS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('')}</select></label>${num('mzA4', 'La de référence (Hz)', 415, 466, 1, 440)}${btn('tuner', 'Utiliser le micro')}</div>
  <div style="text-align:center"><b id="mzNote" style="font-size:3.4rem">–</b><div id="mzNoteTxt" role="status"></div></div>
  <div class="mz-needle" aria-hidden="true"><i id="mzNeedle"></i></div>
  <div class="t-row" id="mzStrings"></div>
  <p class="t-muted">Le micro n’est ouvert que pendant l’accordage. Rien n’est enregistré ni envoyé.</p>
</section>
<section class="mz-pane" data-pane="export">
  <div class="t-row"><label class="t-row">Partie <select class="t-select" id="mzWhat"><option value="loop">La boucle</option><option value="song">Tout le morceau</option></select></label><label class="t-row">Format <select class="t-select" id="mzFmt"><option value="wav">WAV (sans perte)</option><option value="mp3">MP3 256 kb/s</option></select></label><label class="t-row"><input type="checkbox" id="mzExClick"> Avec le métronome</label></div>
  <div class="t-row">${btn('export', 'Enregistrer un nouveau fichier')}${btn('studio', 'Envoyer au studio')}<button type="button" class="t-btn" data-act="cancel" hidden>Annuler</button><progress id="mzProg" max="1" value="0" hidden></progress></div>
  <p class="t-muted">Le fichier reprend la vitesse, la tonalité et les réglages d’écoute choisis ici. L’égaliseur et les effets du lecteur n’y sont pas. Le morceau d’origine n’est jamais modifié.</p>
</section>
<section class="mz-pane" data-pane="keys">
  <p>Une pédale tourne-page envoie en général « Page ↑ » et « Page ↓ ». Pour changer une commande, cliquez sur « Changer » puis appuyez sur la touche ou la pédale (Échap pour annuler).</p>
  <div class="mz-list" id="mzKeys" style="max-height:340px"></div>
  <div class="t-row">${btn('keysReset', 'Remettre les touches d’origine')}</div>
</section>`;

export function mountMusicianPanel(root: HTMLElement, player: MusicianPlayer): MusicianPanel {
  const el = document.createElement('div');
  el.className = 'mz'; el.hidden = true;
  el.innerHTML = `<style>${CSS}</style>${HTML}`;
  root.append(el);
  const $ = <T extends HTMLElement = HTMLInputElement>(id: string) => el.querySelector(`#${id}`) as unknown as T;
  const act = (name: string) => el.querySelector(`[data-act="${name}"]`) as HTMLButtonElement;
  const over = $<HTMLCanvasElement>('mzOver'), det = $<HTMLCanvasElement>('mzDet');

  const lib = new SongLibrary(player.store);
  let prefs = cleanPrefs(null), song: SongData = emptySong('', 0), print = '', path = '', title = '', canSave = false, ready = false;
  let engine: PracticeEngine | null = null, opened = false, run = 0, peaks: Int8Array | null = null, dur = 0;
  let loop: { a: number; b: number } | null = null, loopOn = true, trainer = false, metro = false, freeOn = false;
  let speed = 1, view = { from: 0, len: 10 }, beats: number[] = [], strongAt = 0, accents: number[] = [1, 0.6, 0.6, 0.6];
  let mode: ListenMode = 'stereo', band = 'all', tab = 'loop', capture: Command | null = null, busy = false, stopExport = false, saveTimer = 0, raf = 0, dirty = true, taps: number[] = [], tapWall = 0, markNow = '', chordNow = '';
  let layout: Map<string, string> | undefined;
  (navigator as any).keyboard?.getLayoutMap?.().then((m: Map<string, string>) => { layout = m; if (opened) renderKeys(); }).catch(() => {});

  const now = () => engine?.time ?? 0;
  const semis = () => song.semis + song.cents / 100;
  const status = (m: string) => { $('mzStatus').textContent = m; };
  const visible = () => opened && el.getClientRects().length > 0;

  function save() {
    dirty = true;
    if (!canSave) return;
    const p = print, copy = song;
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => { saveTimer = 0; lib.save(p, copy).catch((e) => player.toast(`Réglages du morceau non enregistrés : ${e?.message || e}`)); }, 400);
  }
  function flush() { if (saveTimer && canSave) { window.clearTimeout(saveTimer); saveTimer = 0; lib.save(print, song).catch((e) => player.toast(`Réglages du morceau non enregistrés : ${e?.message || e}`)); } }
  const savePrefs = () => { player.store.set('musician_prefs', prefs).catch(() => player.toast('Préférences non enregistrées.')); };

  // ---- grid ----
  function applyGrid() {
    const g = song.grid;
    beats = g ? beatList(g, dur) : [];
    strongAt = 0;
    if (g) beats.forEach((t, i) => { if (Math.abs(t - g.first) < Math.abs(beats[strongAt] - g.first)) strongAt = i; });
    const times: number[] = [], levels: number[] = [];
    beats.forEach((t, i) => {
      const next = beats[i + 1] ?? t + (beats[i] - (beats[i - 1] ?? t - 0.5)), level = accents[(((i - strongAt) % song.bar) + song.bar) % song.bar] ?? 0.6;
      if (level) { times.push(t); levels.push(level); }
      for (let k = 1; k < prefs.sub; k++) { times.push(t + ((next - t) * k) / prefs.sub); levels.push(0.3); }
    });
    engine?.setGrid(times, levels);
    engine?.set({ clicksOn: metro, countBar: song.bar, beatFrames: g && engine.info ? (60 / g.bpm) * engine.info.sampleRate : 0, countEach: prefs.countEach ? song.bar * Math.max(1, prefs.count) : 0 });
    dirty = true;
  }
  function near(t: number): number {
    if (!prefs.snap || !beats.length) return t;
    let b = beats[0];
    for (const x of beats) if (Math.abs(x - t) < Math.abs(b - t)) b = x;
    // Close to both ends of the song the grid may stop earlier.
    return Math.abs(b - t) <= (60 / (song.grid?.bpm || 60)) * 0.75 ? b : t;
  }
  function setGrid(g: Grid | null) { song.grid = g; applyGrid(); renderTempo(); save(); }

  // ---- loop, speed ----
  function setLoop(l: { a: number; b: number } | null, on = true) {
    if (l) { let { a, b } = l; if (b < a) [a, b] = [b, a]; a = clamp(a, 0, dur); b = clamp(b, 0, dur); if (b - a < 0.05) { status('Boucle trop courte.'); return; } l = { a, b }; }
    loop = l; loopOn = on;
    engine?.setLoop(l && on ? l : null);
    renderLoop();
  }
  function setSpeed(v: number, keep = true) {
    speed = clamp(Math.round(v * 100) / 100, 0.25, 2);
    if (keep) { song.speed = speed; if (trainer) stopTrainer(); save(); }
    engine?.setSpeed(speed, semis());
    renderSpeed();
  }
  function stopTrainer() { trainer = false; engine?.set({ trainer: null }); act('train').textContent = 'Commencer'; }
  function play(from?: number) {
    if (!engine || !ready) return;
    player.pause();
    const n = song.grid ? song.bar * prefs.count : prefs.count * 4;
    engine.play(n, from);
  }
  const step = () => (song.grid ? 60 / song.grid.bpm : 1);
  const nudge = (edge: 'a' | 'b', by: number) => { if (loop) setLoop({ ...loop, [edge]: loop[edge] + by }, loopOn); };
  function jump(dir: 1 | -1) {
    const t = now(), l = song.markers, m = dir > 0 ? l.find((x) => x.t > t + 0.05) : [...l].reverse().find((x) => x.t < t - 0.6);
    if (m) seek(m.t); else if (dir < 0) seek(0); else status('Pas de repère plus loin.');
  }
  function seek(t: number) {
    if (loop && loopOn && t >= loop.b) { setLoop(loop, false); status('Boucle suspendue : vous êtes sorti du passage.'); }
    engine?.seek(t); show(t); dirty = true;
  }
  function show(t: number) { if (t < view.from || t > view.from + view.len) view.from = clamp(t - view.len * 0.1, 0, Math.max(0, dur - view.len)); }
  function zoom(k: number) { const c = clamp(now(), view.from, view.from + view.len), len = clamp(view.len * k, 1, Math.max(1, dur)); view.from = clamp(c - ((c - view.from) / view.len) * len, 0, Math.max(0, dur - len)); view.len = len; dirty = true; }
  function addMark(name: string) { if (!ready) return; song.markers.push({ id: newId(), name, t: near(now()) }); song.markers.sort((a, b) => a.t - b.t); renderMarks(); save(); }

  function tap() {
    const wall = performance.now(), playing = engine?.state.playing;
    if (wall - tapWall > 2500) taps = [];
    tapWall = wall; taps.push(playing ? now() : wall / 1000);
    if (taps.length > 16) taps.shift();
    if (taps.length < 4) { status(`Encore ${4 - taps.length} appui(s)…`); return; }
    const n = taps.length - 1, mean = (taps[n] - taps[0]) / n;
    if (!(mean > 0.14 && mean < 3)) { taps = []; return; }
    const bpm = Math.round((60 / mean) * 10) / 10, phase = taps.reduce((s, t, i) => s + t - i * mean, 0) / taps.length;
    if (ready) setGrid({ bpm, first: playing ? Math.max(0, phase) : song.grid?.first ?? 0, confidence: 1, manual: true });
    $('mzFreeBpm').value = String(Math.round(bpm)); syncFree();
    status(`Tempo battu : ${bpm} à la noire.`);
  }

  const cmds: Record<Command, () => void> = {
    play: () => { if (engine?.state.playing) engine.pause(); else play(); },
    restart: () => { const a = loop && loopOn ? loop.a : 0; if (engine?.state.playing) seek(a); else { engine?.seek(a); show(a); } dirty = true; },
    setA: () => { const a = near(now()); setLoop({ a, b: loop && loop.b > a + 0.05 ? loop.b : Math.min(dur, a + step() * song.bar) }); },
    setB: () => { const b = near(now()); setLoop({ a: loop && loop.a < b - 0.05 ? loop.a : Math.max(0, b - step() * song.bar), b }); },
    loop: () => { if (loop) setLoop(loop, !loopOn); else cmds.setA(); },
    slower: () => setSpeed(speed - 0.05), faster: () => setSpeed(speed + 0.05),
    back: () => seek(Math.max(0, now() - step())), forward: () => seek(now() + step()),
    aLeft: () => nudge('a', -0.01), aRight: () => nudge('a', 0.01), bLeft: () => nudge('b', -0.01), bRight: () => nudge('b', 0.01),
    prevMark: () => jump(-1), nextMark: () => jump(1), addMark: () => addMark($('mzMarkName').value.trim() || `Repère ${song.markers.length + 1}`),
    metro: () => { metro = !metro; engine?.set({ clicksOn: metro }); if (metro && !song.grid) status('Pas de tempo trouvé : battez-le ou écrivez-le dans « Tempo et métronome ».'); renderButtons(); },
    tap, zoomIn: () => zoom(0.6), zoomOut: () => zoom(1 / 0.6)
  };

  // ---- chords ----
  const chordAt = (t: number) => song.chords.findIndex((c) => t >= c.t && t < c.end);
  const heard = (c: ChordSpan) => (c.root < 0 ? -1 : mod12(c.root + song.semis));
  function editChord(fn: (i: number) => boolean) {
    const i = chordAt(now());
    if (i < 0) { status('Pas d’accord à cet endroit.'); return; }
    if (!fn(i)) return;
    song.chordsEdited = true; chordNow = ''; save(); renderChords();
  }

  // ---- metronome alone ----
  const syncFree = (on?: boolean) => engine?.free({ bpm: clamp(Number($('mzFreeBpm').value) || 100, 20, 400), beats: song.bar, sub: prefs.sub, accents }, on);
  function setFree(on: boolean) { freeOn = on; if (on && engine?.state.playing) engine.pause(); syncFree(on); act('free').textContent = on ? '⏹ Arrêter' : '▶ Métronome seul'; if (!on) $('mzBeat').textContent = ''; }

  // ---- tuner ----
  const tuner = new TunerSession((p) => {
    if (!visible() || tab !== 'tuner') { stopTuner(); return; }
    if (!p) { $('mzNoteTxt').textContent = 'Jouez une note…'; return; }
    const { midi, cents } = nearest(p.hz, prefs.a4, prefs.preset), ok = Math.abs(cents) < 5;
    $('mzNote').textContent = `${noteName(midi, prefs.naming)}${Math.floor(midi / 12) - (prefs.naming === 'fr' ? 2 : 1)}`;
    $('mzNote').style.color = ok ? 'var(--t-ok)' : '';
    $('mzNoteTxt').textContent = `${p.hz.toFixed(1).replace('.', ',')} Hz · ${ok ? 'juste' : `${Math.abs(Math.round(cents))} centièmes trop ${cents < 0 ? 'bas' : 'haut'}`}`;
    $('mzNeedle').style.left = `${50 + clamp(cents, -50, 50)}%`;
  });
  function stopTuner() { tuner.stop(); act('tuner').textContent = 'Utiliser le micro'; $('mzNoteTxt').textContent = ''; $('mzNote').textContent = '–'; }
  async function toggleTuner() {
    if (act('tuner').textContent !== 'Utiliser le micro') return stopTuner();
    if (engine?.state.playing) engine.pause();
    setFree(false);
    act('tuner').textContent = 'Couper le micro';
    try { await tuner.start(); if (!tuner.active) stopTuner(); } catch { stopTuner(); $('mzNoteTxt').textContent = 'Micro absent, déjà utilisé ou refusé.'; }
  }

  // ---- export ----
  async function produce(format: 'wav' | 'mp3', clicks: boolean) {
    const whole = $('mzWhat').value === 'song';
    if (!whole && !loop) throw new Error('posez d’abord une boucle, ou choisissez tout le morceau');
    const src = engine!.source!, from = whole ? 0 : loop!.a, to = whole ? dur : loop!.b, rate = src.info.sampleRate;
    const grid = clicks && beats.length ? { times: Float64Array.from(beats, (t) => t * rate), levels: Float32Array.from(beats, (_, i) => accents[(((i - strongAt) % song.bar) + song.bar) % song.bar] ?? 0.6) } : null;
    const blob = await renderToFile(src, { from, to, speed, semis: semis(), listen: { mode, band: BANDS[band][1] }, format, seamless: !whole, clicks: grid && { grid, sound: prefs.sound, volume: prefs.clickVol } }, (x) => { $<HTMLProgressElement>('mzProg').value = x; }, () => stopExport);
    return { blob, from, to, whole };
  }
  async function job(fn: () => Promise<void>) {
    if (busy || !ready) return;
    busy = true; stopExport = false;
    $('mzProg').hidden = act('cancel').hidden = false; act('export').disabled = act('studio').disabled = true;
    try { await fn(); } catch (e) { const m = (e as Error)?.message || String(e); status(m === 'export annulé' ? 'Export annulé.' : `Export impossible : ${m}.`); }
    busy = false;
    $('mzProg').hidden = act('cancel').hidden = true; act('export').disabled = act('studio').disabled = false;
  }
  const doExport = () => job(async () => {
    const fmt = $('mzFmt').value as 'wav' | 'mp3', src = path, { blob, whole } = await produce(fmt, $('mzExClick').checked);
    const bits = [title, whole ? '' : 'boucle', speed !== 1 ? `${Math.round(speed * 100)} pct` : '', semis() ? `${signed(Math.round(semis() * 100) / 100)} demi-ton` : ''].filter(Boolean).join(' - ');
    const where = await player.saveFile(blob, `${bits.replace(/[\\/:*?"<>|]+/g, '_')}${whole && speed === 1 && !semis() ? ' - copie' : ''}.${fmt}`, src);
    status(where ? `Enregistré : ${where}` : 'Enregistrement annulé.');
  });
  const doStudio = () => job(async () => {
    const { blob, from, to, whole } = await produce('wav', false), frame = await player.openStudio?.();
    if (!frame) throw new Error('le studio ne s’est pas ouvert');
    await sendToStudio(frame, toStudio({ name: title, audio: blob, from, to, speed, semis: semis(), bpm: song.grid && !song.grid.beats ? song.grid.bpm : null, first: beats[strongAt] ?? 0, bar: song.bar, key: song.key, markers: song.markers, chords: song.chords.filter((c) => c.root >= 0).map((c) => ({ t: c.t, end: c.end, name: chordName(heard(c), c.q, 'en') })), loop: !whole }));
    engine?.pause(); status('Envoyé au studio.');
  });

  // ---- display ----
  function renderButtons() {
    act('play').textContent = engine?.state.playing ? (engine.state.waiting ? '… Chargement' : '⏸ Pause') : '▶ Lire';
    act('loop').setAttribute('aria-pressed', String(Boolean(loop && loopOn))); act('metro').setAttribute('aria-pressed', String(metro));
    $('mzLoops').textContent = String(engine?.state.loops ?? 0);
    for (const b of el.querySelectorAll<HTMLElement>('[data-mode]')) b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
    for (const b of el.querySelectorAll<HTMLElement>('[data-band]')) b.setAttribute('aria-pressed', String(b.dataset.band === band));
  }
  function renderSpeed() {
    $('mzSpeedNow').textContent = $('mzSpeedTxt').textContent = pct(speed); $('mzSpeed').value = String(Math.round(speed * 100));
    $('mzSemi').textContent = song.semis ? `${signed(song.semis)} demi-ton${Math.abs(song.semis) > 1 ? 's' : ''}` : 'd’origine';
    $('mzCents').value = String(song.cents); $('mzCentsTxt').textContent = `${signed(song.cents)} centièmes de demi-ton`;
    $('mzTuneTxt').textContent = song.analysed ? `Accordage estimé du morceau : La = ${Math.round(midiHz(69, 440) * 2 ** (song.tuning / 1200))} Hz.` : '';
  }
  function renderLoop() {
    $('mzLoopTxt').textContent = loop ? `A ${time(loop.a)} → B ${time(loop.b)} (${(loop.b - loop.a).toFixed(2).replace('.', ',')} s)${loopOn ? '' : ', suspendue'}` : 'Aucune boucle. Glissez sur la grande forme d’onde pour en choisir une.';
    renderButtons(); dirty = true;
  }
  function renderLoops() {
    $('mzLoopList').innerHTML = song.loops.map((l) => `<div class="mz-item"><button type="button" class="t-btn" data-loop="${esc(l.id)}">${esc(l.name || 'Sans nom')} · ${time(l.a)} → ${time(l.b)}${l.speed ? ` · ${pct(l.speed)}` : ''}</button><button type="button" class="t-btn t-btn-sm" data-loopdel="${esc(l.id)}" aria-label="Supprimer la boucle ${esc(l.name)}">Supprimer</button></div>`).join('');
  }
  function renderMarks() {
    markNow = ''; dirty = true;
    $('mzMarkList').innerHTML = song.markers.map((m) => `<div class="mz-item"><button type="button" class="t-btn" data-go="${esc(m.id)}">${time(m.t)}</button><input class="t-input" type="text" maxlength="80" data-mname="${esc(m.id)}" value="${esc(m.name)}" aria-label="Nom du repère"><button type="button" class="t-btn t-btn-sm" data-mloop="${esc(m.id)}">Boucler cette partie</button><button type="button" class="t-btn t-btn-sm" data-mdel="${esc(m.id)}">Supprimer</button></div>`).join('') || '<p class="t-muted">Aucun repère.</p>';
  }
  function renderTempo() {
    const g = song.grid, sure = (c: number) => (c >= 0.75 ? 'assez sûre' : c >= 0.45 ? 'à vérifier' : 'peu sûre');
    $('mzBpm').value = g ? String(g.bpm) : '';
    $('mzBpmTxt').textContent = !song.analysed ? '' : !g ? 'Aucun tempo régulier trouvé. Battez-le ou écrivez-le.' : g.manual ? 'Tempo corrigé par vous.' : `Estimation ${sure(g.confidence)}${g.beats ? ', tempo qui varie : la grille suit les temps trouvés' : ''}. Le premier temps de la mesure n’est pas deviné : placez-vous dessus et cliquez sur « Le temps 1 est ici ».`;
    const k = song.key, val = k ? `${k.root}${k.minor ? 'm' : ''}` : '';
    $('mzKey').innerHTML = `<option value="">Inconnue</option>${Array.from({ length: 24 }, (_, i) => `<option value="${i % 12}${i > 11 ? 'm' : ''}">${keyName(i % 12, i > 11, prefs.naming)}</option>`).join('')}`;
    $('mzKey').value = val;
    const rel = k && (k.minor ? keyName(k.root + 3, false, prefs.naming) : keyName(k.root + 9, true, prefs.naming));
    $('mzKeyTxt').textContent = k ? `${k.manual ? 'Corrigée par vous.' : `Estimation ${sure(k.confidence)} ; ${rel} utilise les mêmes notes.`}${song.semis ? ` Vous entendez : ${keyName(k.root + song.semis, k.minor, prefs.naming)}.` : ''}` : '';
    $('mzBar').value = String(song.bar); $('mzSub').value = String(prefs.sub); $('mzSound').value = prefs.sound; $('mzClickVol').value = String(Math.round(prefs.clickVol * 100));
    $('mzAccents').innerHTML = `Accents : ${accents.map((a, i) => `<button type="button" class="t-btn t-btn-sm" data-accent="${i}" aria-label="Temps ${i + 1} : ${a >= 1 ? 'fort' : a ? 'normal' : 'muet'}">${i + 1} ${a >= 1 ? '●' : a ? '○' : '–'}</button>`).join('')}`;
  }
  function renderChords() {
    const list = song.chords.filter((c) => c.root >= 0).map((c) => ({ root: heard(c), q: c.q, len: c.end - c.t }));
    $('mzCapo').value = String(song.capo); $('mzNaming').value = prefs.naming;
    const best = list.length ? capoAdvice(list)[0] : null;
    $('mzCapoTxt').textContent = best ? (best.fret ? `Case ${best.fret} : ${Math.round(best.open * 100)} % du morceau en accords faciles.` : 'Le plus facile est sans capo.') : '';
    chordNow = ''; dirty = true;
  }
  function renderKeys() {
    $('mzKeys').innerHTML = (Object.keys(COMMANDS) as Command[]).map((k) => `<div class="mz-item"><span style="min-width:220px">${COMMANDS[k].label}</span><strong>${prefs.keys[k].map((x) => esc(keyLabel(x, layout))).join(' · ') || 'aucune'}</strong><button type="button" class="t-btn t-btn-sm" data-key="${k}">${capture === k ? 'Appuyez…' : 'Changer'}</button></div>`).join('');
  }
  function renderStrings() { $('mzStrings').innerHTML = TUNINGS[prefs.preset].notes.map((n) => `<span class="t-btn t-btn-sm">${noteName(n, prefs.naming)} · ${midiHz(n, prefs.a4).toFixed(1).replace('.', ',')} Hz</span>`).join(''); }
  function renderAll() {
    $('mzSnap').checked = prefs.snap; $('mzCount').value = String(prefs.count); $('mzCountEach').checked = prefs.countEach; $('mzPreset').value = prefs.preset; $('mzA4').value = String(prefs.a4); $('mzNotes').value = song.notes;
    act('studio').hidden = !player.openStudio;
    renderSpeed(); renderLoop(); renderLoops(); renderMarks(); renderTempo(); renderChords(); renderKeys(); renderStrings();
  }
  function openTab(t: string) {
    if (tab === 'tuner' && t !== 'tuner') stopTuner();
    tab = t;
    el.querySelectorAll<HTMLElement>('[data-pane]').forEach((p) => { p.hidden = p.dataset.pane !== t; });
    el.querySelectorAll<HTMLElement>('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === t)));
  }

  const scene = (): Scene => ({ peaks, rate: engine?.info?.sampleRate || 44100, dur, now: now(), from: view.from, len: view.len, loop, loopOn, beats, strong: (i) => (i - strongAt) % song.bar === 0, chords: song.chords.map((c) => ({ t: c.t, end: c.end, name: chordName(heard(c), c.q, prefs.naming) })), markers: song.markers });
  function frame() {
    raf = 0;
    if (!opened) return;
    raf = requestAnimationFrame(frame);
    if (!visible() || (!dirty && !engine?.state.playing)) return;
    dirty = false;
    const t = now();
    if (engine?.state.playing && !dragging) show(t);
    const s = scene();
    drawOverview(over, s); drawDetail(det, s);
    $('mzTime').textContent = time(t);
    const part = [...song.markers].reverse().find((m) => m.t <= t + 0.01)?.name || '–';
    if (part !== markNow) { markNow = part; $('mzPartNow').textContent = part; }
    const c = song.chords[chordAt(t)], id = c ? `${heard(c)}${c.q}|${song.capo}|${prefs.naming}` : '-';
    if (id !== chordNow) {
      chordNow = id;
      const name = c ? chordName(heard(c), c.q, prefs.naming) : '–', root = c ? capoRoot(heard(c), song.capo) : -1;
      $('mzChordNow').textContent = name;
      $('mzChName').textContent = song.capo && root >= 0 ? `${name} → jouez ${chordName(root, c.q, prefs.naming)}` : name;
      $('mzGuitar').innerHTML = root >= 0 ? guitarSvg(root, c.q, chordName(root, c.q, prefs.naming)) : ''; $('mzPiano').innerHTML = c && c.root >= 0 ? pianoSvg(heard(c), c.q, name) : '';
    }
  }

  // ---- loading ----
  async function load() {
    const t = player.getTrack(), me = ++run;
    flush();
    canSave = ready = false; peaks = null; dur = 0; loop = null; beats = []; stopTrainer(); stopExport = true;
    engine?.unload();
    path = t?.path || ''; title = t?.title || ''; song = emptySong(path, 0); speed = 1; metro = false; mode = 'stereo'; band = 'all';
    $('mzTitle').textContent = t ? `Travailler : ${title}` : 'Travailler le morceau'; renderAll();
    if (!t || !engine) { status(t ? '' : 'Choisissez un morceau dans le lecteur. Le métronome seul et l’accordeur marchent déjà.'); return; }
    status('Ouverture du morceau…');
    try {
      const audio = player.getAudio();
      // Just chosen: its length is needed to know how to read it.
      if (!Number.isFinite(audio.duration)) await new Promise<void>((ok) => { const t = window.setTimeout(ok, 3000); audio.addEventListener('loadedmetadata', () => { window.clearTimeout(t); ok(); }, { once: true }); });
      if (me !== run) return;
      const start = audio.currentTime || 0, known = Number.isFinite(audio.duration) ? audio.duration : 0;
      const { size, read } = await openUrl(await player.streamUrl(t.path)), id = await fingerprint(size, read);
      if (me !== run) return;
      let loaded = true;
      const data = await lib.load(t.path, size, id).catch(() => { loaded = false; return cleanSong(null, t.path, size); });
      const cached = await readPeaks(id), src = await openSource(size, read, known);
      if (me !== run) { src.release(); return; }
      print = id; song = data; canSave = loaded;
      if (!loaded) player.toast('Vos réglages pour ce morceau n’ont pas pu être lus : ils ne seront pas modifiés.');
      speed = song.speed; dur = src.info.frames / src.info.sampleRate; view = { from: 0, len: Math.min(dur, 20) }; accents = Array.from({ length: song.bar }, (_, i) => (i ? 0.6 : 1));
      peaks = cached;
      const analyse = !cached || !song.analysed, job = engine.load(src, analyse, (x) => { if (me === run) status(`${analyse ? 'Analyse' : 'Chargement'} : ${pct(x)}`); if (x > 0) dirty = true; });
      engine.setSpeed(speed, semis()); engine.listen({ mode, band: null }); engine.sound(prefs.sound); applyGrid();
      ready = true; seek(start); renderAll(); dirty = true;
      const r = await job;
      if (me !== run) return;
      if (r) { peaks = r.peaks; writePeaks(id, r.peaks); take(r.analysis); }
      status('');
    } catch (e) { if (me === run) status(`Ce morceau ne peut pas être travaillé : ${(e as Error)?.message || e}.`); }
  }
  /** Keeps what the user corrected by hand. */
  function take(a: import('./analysis').Analysis) {
    if (!song.grid?.manual) song.grid = a.tempo;
    if (!song.key?.manual) song.key = a.key;
    if (!song.chordsEdited) song.chords = a.chords;
    song.tuning = a.tuning; song.analysed = true;
    applyGrid(); renderSpeed(); renderTempo(); renderChords(); save();
  }

  // ---- mouse on the waveforms ----
  let dragging = false;
  const X = (c: HTMLCanvasElement, e: PointerEvent) => clamp((e.clientX - c.getBoundingClientRect().left) / c.clientWidth, 0, 1);
  over.addEventListener('pointerdown', (e) => { if (!ready) return; over.setPointerCapture(e.pointerId); seek(X(over, e) * dur); });
  over.addEventListener('pointermove', (e) => { if (ready && e.buttons & 1) seek(X(over, e) * dur); });
  det.addEventListener('pointerdown', (e) => {
    if (!ready || e.button) return;
    det.setPointerCapture(e.pointerId);
    const at = (ev: PointerEvent) => view.from + X(det, ev) * view.len, snap = (ev: PointerEvent) => (ev.altKey ? at(ev) : near(at(ev))), px = view.len / det.clientWidth, t0 = at(e), x0 = e.clientX;
    const edge = loop && e.offsetY > CHORD_H ? (Math.abs(t0 - loop.a) < 9 * px ? 'a' : Math.abs(t0 - loop.b) < 9 * px ? 'b' : null) : null;
    let moved = false;
    const move = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientX - x0) < 5) return;
      moved = dragging = true;
      // Shown while dragging, given to the audio only at the end: the sound does not stutter.
      if (edge && loop) loop = { ...loop, [edge]: clamp(snap(ev), 0, dur) }; else loop = { a: snap(e), b: snap(ev) };
      if (loop && loop.b < loop.a && !edge) loop = { a: loop.b, b: loop.a };
      loopOn = true; renderLoop();
    };
    const before = loop, up = () => {
      det.removeEventListener('pointermove', move); det.removeEventListener('pointerup', up); det.removeEventListener('pointercancel', up);
      dragging = false;
      if (!moved) seek(t0); else if (loop && Math.abs(loop.b - loop.a) >= 0.05) setLoop(loop); else setLoop(before);
    };
    det.addEventListener('pointermove', move); det.addEventListener('pointerup', up); det.addEventListener('pointercancel', up);
  });
  det.addEventListener('wheel', (e) => { if (!ready) return; e.preventDefault(); if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) { view.from = clamp(view.from + ((e.deltaX || e.deltaY) / 600) * view.len, 0, Math.max(0, dur - view.len)); dirty = true; } else zoom(e.deltaY > 0 ? 1.25 : 0.8); }, { passive: false });
  const resize = new ResizeObserver(() => { dirty = true; });
  resize.observe(det);

  // ---- buttons ----
  const more: Record<string, () => void> = {
    close, zoomLoop: () => { if (loop) { const p = (loop.b - loop.a) * 0.1; view.len = clamp(loop.b - loop.a + 2 * p, 1, dur); view.from = clamp(loop.a - p, 0, Math.max(0, dur - view.len)); dirty = true; } },
    loopClear: () => { stopTrainer(); setLoop(null); },
    loopSave: () => { if (!loop) return status('Posez d’abord une boucle.'); song.loops.push({ id: newId(), name: $('mzLoopName').value.trim() || `Boucle ${song.loops.length + 1}`, ...loop, speed }); $('mzLoopName').value = ''; renderLoops(); save(); },
    train: () => {
      if (trainer) return stopTrainer();
      if (!loop) return status('Posez d’abord une boucle.');
      const v = (id: string, d: number, a: number, b: number) => clamp(Number($(id).value) || d, a, b) / 100;
      setSpeed(v('mzTrStart', 60, 25, 200), false); trainer = true; act('train').textContent = 'Arrêter';
      engine?.set({ trainer: { step: v('mzTrStep', 5, 1, 50), every: Math.round(clamp(Number($('mzTrEvery').value) || 1, 1, 50)), target: v('mzTrEnd', 100, 25, 200) } });
      setLoop(loop); engine?.seek(loop.a); if (!engine?.state.playing) play(loop.a);
    },
    semiDown: () => { song.semis = Math.max(-12, song.semis - 1); pitch(); }, semiUp: () => { song.semis = Math.min(12, song.semis + 1); pitch(); },
    pitchReset: () => { song.semis = song.cents = 0; pitch(); },
    tuneTo: () => { song.cents = Math.round(clamp(1200 * Math.log2(clamp(Number($('mzTarget').value) || 440, 415, 466) / 440) - song.tuning, -120, 120)); pitch(); },
    half: () => regrid(0.5), double: () => regrid(2),
    firstHere: () => { if (!song.grid) return status('Indiquez d’abord un tempo.'); const g = song.grid; setGrid({ ...g, first: g.beats ? near(now()) : now(), manual: true }); },
    gridLeft: () => shift(-0.005), gridRight: () => shift(0.005),
    reanalyse: () => { if (!ready) return; song.analysed = false; song.chordsEdited = false; if (song.grid) song.grid.manual = false; if (song.key) song.key.manual = false; const s = song, p = print; if (canSave) lib.save(p, s).then(() => load()).catch(() => load()); else load(); },
    free: () => setFree(!freeOn), freeUse: () => { if (song.grid) { $('mzFreeBpm').value = String(Math.round(song.grid.bpm * speed)); syncFree(); } },
    chSet: () => { const p = parseChord($('mzChEdit').value); if (!p) return status('Accord non reconnu. Exemples : Lam, Sol7, Fa♯m7, C, – (silence).'); editChord((i) => { song.chords[i] = { ...song.chords[i], root: p.root < 0 ? -1 : mod12(p.root - song.semis), q: p.q }; return true; }); },
    chSplit: () => editChord((i) => { const c = song.chords[i], t = near(now()); if (t <= c.t + 0.05 || t >= c.end - 0.05) return false; song.chords.splice(i, 1, { ...c, end: t }, { ...c, t }); return true; }),
    chMerge: () => editChord((i) => { if (!i) return false; song.chords[i - 1].end = song.chords[i].end; song.chords.splice(i, 1); return true; }),
    tuner: () => { toggleTuner(); }, export: () => { doExport(); }, studio: () => { doStudio(); }, cancel: () => { stopExport = true; },
    keysReset: () => { prefs.keys = defaultKeys(); savePrefs(); renderKeys(); }
  };
  function pitch() { engine?.setSpeed(speed, semis()); renderSpeed(); renderTempo(); renderChords(); save(); }
  function shift(by: number) { const g = song.grid; if (g) setGrid({ ...g, first: Math.max(0, g.first + by), manual: true, ...(g.beats ? { beats: g.beats.map((x) => x + by) } : {}) }); }
  function regrid(k: number) {
    const g = song.grid;
    if (!g || g.bpm * k < 20 || g.bpm * k > 400) return;
    const b = g.beats && (k > 1 ? g.beats.flatMap((x, i) => (g.beats![i + 1] === undefined ? [x] : [x, (x + g.beats![i + 1]) / 2])) : g.beats.filter((_, i) => (i - strongAt) % 2 === 0));
    setGrid({ ...g, bpm: Math.round(g.bpm * k * 100) / 100, manual: true, ...(b ? { beats: b } : {}) });
  }

  el.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('button');
    if (!b) return;
    const d = b.dataset, mark = (id?: string) => song.markers.findIndex((m) => m.id === id);
    if (d.tab) openTab(d.tab);
    else if (d.act) (more[d.act] || cmds[d.act as Command])?.();
    else if (d.speed) setSpeed(Number(d.speed) / 100);
    else if (d.mark) addMark(d.mark);
    else if (d.loop) { const l = song.loops.find((x) => x.id === d.loop); if (l) { if (l.speed) setSpeed(l.speed); setLoop(l && { a: l.a, b: l.b }); seek(l.a); } }
    else if (d.loopdel) { song.loops = song.loops.filter((x) => x.id !== d.loopdel); renderLoops(); save(); }
    else if (d.go) seek(song.markers[mark(d.go)]?.t ?? 0);
    else if (d.mdel) { song.markers.splice(mark(d.mdel), 1); renderMarks(); save(); }
    else if (d.mloop) { const i = mark(d.mloop); setLoop({ a: song.markers[i].t, b: song.markers[i + 1]?.t ?? dur }); seek(song.markers[i].t); }
    else if (d.accent) { const i = Number(d.accent), a = accents[i]; accents[i] = a >= 1 ? 0.6 : a ? 0 : 1; applyGrid(); syncFree(); renderTempo(); }
    else if (d.mode || d.band) {
      if (d.mode) mode = d.mode as ListenMode; else band = d.band!;
      if (mode === 'novoice' && engine?.info?.channels === 1) { mode = 'stereo'; status('Ce morceau est en mono : la voix ne peut pas être atténuée ainsi.'); }
      engine?.listen({ mode, band: BANDS[band][1] }); renderButtons();
    } else if (d.key) { capture = d.key as Command; renderKeys(); }
  });
  const onInput = (id: string, ev: 'input' | 'change', fn: (x: HTMLInputElement) => void) => $(id).addEventListener(ev, () => fn($(id)));
  onInput('mzSpeed', 'input', (x) => setSpeed(Number(x.value) / 100));
  onInput('mzCents', 'input', (x) => { song.cents = Number(x.value); engine?.setSpeed(speed, semis()); renderSpeed(); save(); });
  onInput('mzSnap', 'change', (x) => { prefs.snap = x.checked; savePrefs(); });
  onInput('mzCount', 'change', (x) => { prefs.count = Number(x.value); savePrefs(); applyGrid(); });
  onInput('mzCountEach', 'change', (x) => { prefs.countEach = x.checked; savePrefs(); applyGrid(); });
  onInput('mzBpm', 'change', (x) => { const v = Number(x.value); if (v >= 20 && v <= 400) setGrid({ bpm: v, first: song.grid?.first ?? 0, confidence: 1, manual: true }); else renderTempo(); });
  onInput('mzKey', 'change', (x) => { song.key = x.value ? { root: parseInt(x.value, 10), minor: x.value.endsWith('m'), confidence: 1, manual: true } : null; renderTempo(); save(); });
  onInput('mzBar', 'change', (x) => { song.bar = Number(x.value); accents = Array.from({ length: song.bar }, (_, i) => (i ? 0.6 : 1)); applyGrid(); syncFree(); renderTempo(); save(); });
  onInput('mzSub', 'change', (x) => { prefs.sub = Number(x.value); savePrefs(); applyGrid(); syncFree(); });
  onInput('mzSound', 'change', (x) => { prefs.sound = x.value as ClickSound; savePrefs(); engine?.sound(prefs.sound); });
  onInput('mzClickVol', 'input', (x) => { prefs.clickVol = Number(x.value) / 100; if (engine) engine.clickOut.gain.value = prefs.clickVol; });
  onInput('mzClickVol', 'change', savePrefs);
  onInput('mzFreeBpm', 'change', () => syncFree());
  onInput('mzNotes', 'input', (x) => { song.notes = x.value; save(); });
  onInput('mzCapo', 'change', (x) => { song.capo = Number(x.value); renderChords(); save(); });
  onInput('mzNaming', 'change', (x) => { prefs.naming = x.value as Naming; savePrefs(); renderTempo(); renderChords(); renderStrings(); });
  onInput('mzPreset', 'change', (x) => { prefs.preset = x.value; savePrefs(); renderStrings(); });
  onInput('mzA4', 'change', (x) => { prefs.a4 = clamp(Number(x.value) || 440, 415, 466); x.value = String(prefs.a4); savePrefs(); renderStrings(); });
  el.addEventListener('change', (e) => { const i = e.target as HTMLInputElement, m = song.markers.find((x) => x.id === i.dataset?.mname); if (m) { m.name = i.value.trim() || m.name; i.value = m.name; markNow = ''; dirty = true; save(); } });

  // ---- keyboard and pedal ----
  const REPEAT = new Set<Command>(['slower', 'faster', 'back', 'forward', 'aLeft', 'aRight', 'bLeft', 'bRight', 'zoomIn', 'zoomOut']);
  function onKey(e: KeyboardEvent) {
    if (!visible() || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target as HTMLElement, own = t === document.body || el.contains(t);
    if (capture) {
      if (/^(Shift|Control|Alt|Meta)/.test(e.key)) return;
      e.preventDefault(); e.stopPropagation();
      if (e.key !== 'Escape') { const lost = assign(prefs.keys, capture, keyId(e)); savePrefs(); if (lost) status(`Cette touche servait à « ${COMMANDS[lost].label} » : elle a changé de commande.`); }
      capture = null; renderKeys();
      return;
    }
    if (!own || t.matches('textarea,select,input:not([type=range]):not([type=checkbox])')) return;
    if ((t.matches('input[type=range]') && /^(Arrow|Page|Home|End)/.test(e.key)) || (t.matches('button') && e.key === 'Enter')) return;
    const c = commandFor(prefs.keys, keyId(e));
    if (!c) return;
    e.preventDefault(); e.stopPropagation();
    if (!e.repeat || REPEAT.has(c)) cmds[c]();
  }
  // A focused button would also react to the space bar being released.
  const onKeyUp = (e: KeyboardEvent) => { if (visible() && e.code === 'Space' && (e.target as HTMLElement).matches?.('button') && el.contains(e.target as Node) && commandFor(prefs.keys, 'Space')) e.preventDefault(); };
  window.addEventListener('keydown', onKey, true); window.addEventListener('keyup', onKeyUp, true);

  const off = player.onChange((what) => {
    if (!opened) return;
    if (what === 'play') { engine?.pause(); if (freeOn) setFree(false); } else load();
  });

  async function open() {
    if (opened) return;
    opened = true; el.hidden = false; openTab(tab);
    player.pause();
    if (!raf) raf = requestAnimationFrame(frame);
    prefs = cleanPrefs(await player.store.get<unknown>('musician_prefs', null).catch(() => null));
    renderAll();
    if (!engine) {
      const g = player.getGraph();
      if (!g?.context.audioWorklet) { status('Le moteur audio n’est pas disponible sur cet appareil.'); return; }
      try {
        engine = await PracticeEngine.create(g.context, g.input, {
          state: () => { renderButtons(); dirty = true; if (engine && trainer && engine.state.speed !== speed) { speed = engine.state.speed; renderSpeed(); } },
          loop: (_, s) => { if (trainer) { speed = s; renderSpeed(); } },
          beat: (b) => { if (freeOn) $('mzBeat').textContent = String(b + 1); }, error: status
        });
      } catch (e) { status(`Le moteur audio n’a pas démarré : ${(e as Error)?.message || e}`); return; }
      engine.onPeaks = (p) => { peaks = p; dirty = true; };
    }
    engine.clickOut.gain.value = prefs.clickVol; engine.sound(prefs.sound);
    if (opened) await load(); else engine.unload();
  }
  /** Stops everything, frees the memory, and leaves the player where the practice stopped. */
  function close() {
    if (!opened) return;
    const t = now(), same = ready && player.getTrack()?.path === path;
    opened = false; run++; stopExport = true; capture = null;
    flush(); stopTuner(); setFree(false); engine?.pause();
    if (same) try { player.getAudio().currentTime = t; } catch { /* nothing loaded in the player */ }
    window.setTimeout(() => { if (!opened) engine?.unload(); }, 60);
    ready = canSave = false; el.hidden = true;
  }
  openTab(tab);
  return {
    open, close, get isOpen() { return opened; },
    destroy() { close(); off(); resize.disconnect(); window.removeEventListener('keydown', onKey, true); window.removeEventListener('keyup', onKeyUp, true); engine?.destroy(); engine = null; el.remove(); }
  };
}