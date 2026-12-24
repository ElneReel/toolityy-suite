/** Keyboard Manager: the list of replaced keys and shortcuts. */
import { rustApi } from '../../api/tauriBridge';
import { comboFromEvent, errText, esc, ToolCtx } from '../api';

interface From { keys: string; then?: string }
interface To { kind: string; keys?: string; text?: string; path?: string; args?: string; dir?: string; admin?: boolean; window?: string; again?: string; url?: string }
export interface Rule { from: From; to: To; app?: string; alone?: boolean; exact?: boolean; on?: boolean }

const MODS: Record<string, string> = { ControlLeft: 'LCtrl', ControlRight: 'RCtrl', ShiftLeft: 'LShift', ShiftRight: 'RShift', AltLeft: 'LAlt', AltRight: 'AltGr', MetaLeft: 'LWin', MetaRight: 'RWin', OSLeft: 'LWin', OSRight: 'RWin' };
const KEYS: Record<string, string> = {
  CapsLock: 'CapsLock', NumLock: 'NumLock', ScrollLock: 'ScrollLock', ContextMenu: 'Apps', NumpadMultiply: 'NumMul', NumpadAdd: 'NumAdd', NumpadSubtract: 'NumSub', NumpadDivide: 'NumDiv', NumpadEnter: 'NumEnter',
  BrowserBack: 'BrowserBack', BrowserForward: 'BrowserForward', BrowserRefresh: 'BrowserRefresh', BrowserStop: 'BrowserStop', BrowserSearch: 'BrowserSearch', BrowserFavorites: 'BrowserFavorites', BrowserHome: 'BrowserHome',
  AudioVolumeMute: 'VolumeMute', AudioVolumeDown: 'VolumeDown', AudioVolumeUp: 'VolumeUp', MediaTrackNext: 'MediaNext', MediaTrackPrevious: 'MediaPrev', MediaStop: 'MediaStop', MediaPlayPause: 'MediaPlay', LaunchMail: 'LaunchMail', LaunchApp1: 'LaunchApp1', LaunchApp2: 'LaunchCalc'
};
const PAD: Record<string, string> = { Insert: 'NumInsert', Delete: 'NumDelete', Home: 'NumHome', End: 'NumEnd', PageUp: 'NumPageUp', PageDown: 'NumPageDown', ArrowLeft: 'NumLeft', ArrowUp: 'NumUp', ArrowRight: 'NumRight', ArrowDown: 'NumDown', Clear: 'NumClear', '.': 'NumDec', ',': 'NumDec' };

const FR: Record<string, string> = {
  LCtrl: 'Ctrl gauche', RCtrl: 'Ctrl droite', Shift: 'Maj', LShift: 'Maj gauche', RShift: 'Maj droite', LAlt: 'Alt gauche', RAlt: 'AltGr', LWin: 'Win gauche', RWin: 'Win droite', Space: 'Espace', Enter: 'Entrée', Esc: 'Échap', Backspace: 'Retour arrière',
  Delete: 'Suppr', Insert: 'Inser', Left: '←', Up: '↑', Right: '→', Down: '↓', Home: 'Début', End: 'Fin', PageUp: 'Page haut', PageDown: 'Page bas', PrintScreen: 'Impr écran', CapsLock: 'Verr maj', NumLock: 'Verr num', ScrollLock: 'Arrêt défil', Apps: 'Menu',
  NumMul: 'Pavé *', NumAdd: 'Pavé +', NumSub: 'Pavé -', NumDec: 'Pavé .', NumDiv: 'Pavé /', NumEnter: 'Pavé Entrée', VolumeMute: 'Muet', VolumeDown: 'Volume -', VolumeUp: 'Volume +', MediaNext: 'Piste suivante', MediaPrev: 'Piste précédente', MediaStop: 'Arrêt', MediaPlay: 'Lecture / pause',
  BrowserBack: 'Page précédente', BrowserForward: 'Page suivante', LaunchMail: 'Courriel', LaunchCalc: 'Calculatrice'
};
/** Characters of the user's keyboard, so that "VK222" reads "è". */
const seen = new Map<string, string>();
export const keyLabel = (keys: string) => keys.split('+').map((k) => FR[k] || (k.startsWith('Num') && k.length === 4 ? `Pavé ${k[3]}` : seen.get(k) || k)).join(' + ');

type Ev = Pick<KeyboardEvent, 'key' | 'code' | 'keyCode' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>;
/** Name of the key alone, or its modifier. */
export function keyOf(e: Ev): { mod: string; key: string } {
  if (MODS[e.code]) return { mod: MODS[e.code], key: '' };
  let key = KEYS[e.code] || (e.code.startsWith('Numpad') ? PAD[e.key] : '') || '';
  if (!key) key = comboFromEvent({ key: e.key, code: e.code, keyCode: e.keyCode, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false });
  if (key.startsWith('VK') && e.key.length === 1 && e.key !== ' ') seen.set(key, e.key.toUpperCase());
  return { mod: '', key };
}

const SENT: [string, string][] = [
  ['VolumeUp', 'Volume +'], ['VolumeDown', 'Volume -'], ['VolumeMute', 'Muet'], ['MediaPlay', 'Lecture / pause'], ['MediaNext', 'Piste suivante'], ['MediaPrev', 'Piste précédente'], ['BrowserBack', 'Page précédente'], ['BrowserForward', 'Page suivante'],
  ['PrintScreen', 'Impr écran'], ['Apps', 'Menu'], ['Win', 'Win'], ['Win+D', 'Bureau (Win + D)'], ['Alt+Tab', 'Alt + Tab'], ['Alt+F4', 'Alt + F4'], ['F13', 'F13'], ['F14', 'F14'], ['F15', 'F15']
];
const KINDS: [string, string][] = [['keys', 'Envoyer une touche ou un raccourci'], ['text', 'Taper un texte'], ['run', 'Ouvrir un programme'], ['url', 'Ouvrir une adresse'], ['off', 'Ne rien faire']];
const choices = (l: [string, string][], v?: string) => l.map(([k, n]) => `<option value="${esc(k)}" ${k === v ? 'selected' : ''}>${esc(n)}</option>`).join('');

export function summary(r: Rule): string {
  const t = r.to;
  const to = t.kind === 'keys' ? keyLabel(t.keys || '?') : t.kind === 'text' ? `« ${(t.text || '').slice(0, 40)} »` : t.kind === 'run' ? (t.path || '?').split('\\').pop()! : t.kind === 'url' ? t.url || '?' : 'rien';
  return `${keyLabel(r.from.keys || '?')}${r.from.then ? ` puis ${keyLabel(r.from.then)}` : ''} → ${to}`;
}

export async function options(host: HTMLElement, ctx: ToolCtx) {
  const rules: Rule[] = structuredClone(ctx.opts.rules || []);
  let edit = -1;
  let errors: (string | null)[] = [];
  let stop: (() => void) | null = null;
  let timer = 0;

  const save = async () => {
    clearTimeout(timer);
    try {
      errors = await ctx.call<(string | null)[]>('check', { rules });
      await ctx.setOpts({ rules });
    } catch (e) { ctx.toast(errText(e)); }
  };
  const showErrors = () => host.querySelectorAll<HTMLElement>('[data-err]').forEach((x) => { x.textContent = errors[+x.dataset.err!] || ''; });
  const later = () => { clearTimeout(timer); timer = window.setTimeout(() => void save().then(showErrors), 500); };

  /** Reads keys until one is complete. Escape is a key like another: a click elsewhere cancels. */
  function record(btn: HTMLButtonElement, single: boolean, done: (keys: string) => void) {
    stop?.();
    const before = btn.textContent;
    const held: string[] = [];
    btn.textContent = 'Tapez les touches…';
    btn.focus();
    void ctx.call('record', { on: true }).catch(() => {});
    const end = (keys: string) => {
      btn.removeEventListener('keydown', down); btn.removeEventListener('keyup', up); btn.removeEventListener('blur', off);
      stop = null;
      void ctx.call('record', { on: false }).catch(() => {});
      if (keys) done(keys); else btn.textContent = before;
    };
    const off = () => end('');
    const down = (e: KeyboardEvent) => {
      e.preventDefault(); e.stopPropagation();
      if (e.repeat) return;
      const k = keyOf(e);
      if (k.mod) {
        // Windows adds a left Ctrl in front of AltGr.
        if (k.mod === 'AltGr' && held[held.length - 1] === 'LCtrl') held.pop();
        if (!held.includes(k.mod)) held.push(k.mod);
        btn.textContent = keyLabel(held.join('+')) + '…';
      } else if (k.key) {
        const mods = held.map((m) => (m === 'AltGr' ? m : m.slice(1)));
        end(single ? k.key : [...new Set(mods), k.key].join('+'));
      }
    };
    const up = (e: KeyboardEvent) => {
      e.preventDefault(); e.stopPropagation();
      const k = keyOf(e);
      if (k.mod && held.length === 1 && held[0] === k.mod && !single) end(k.mod);
      // Windows only announces this key when it goes up.
      else if (e.key === 'PrintScreen') end('PrintScreen');
      else if (held.includes(k.mod)) held.splice(held.indexOf(k.mod), 1);
    };
    btn.addEventListener('keydown', down); btn.addEventListener('keyup', up); btn.addEventListener('blur', off);
    stop = off;
  }

  const editor = (r: Rule) => {
    const t = r.to, combo = r.from.keys.includes('+');
    const head = (s: string) => `<span style="min-width:110px;">${s}</span>`;
    return `<div style="margin:10px 0 4px;display:grid;gap:10px;">
      <div class="t-row">${head('Touche')}<button type="button" class="t-btn t-btn-sm" data-rec="from">${r.from.keys ? esc(keyLabel(r.from.keys)) : 'Choisir…'}</button>
        ${combo ? `<span>puis</span><button type="button" class="t-btn t-btn-sm" data-rec="then">${r.from.then ? esc(keyLabel(r.from.then)) : 'Aucune'}</button>${r.from.then ? '<button type="button" class="t-btn t-btn-sm" data-nothen aria-label="Enlever la deuxième touche">✕</button>' : ''}` : ''}</div>
      ${combo ? `<label class="t-row"><input type="checkbox" data-f="exact" ${r.exact ? 'checked' : ''} /> Seulement sans autre touche Ctrl, Alt, Maj ou Win</label>` : `<label class="t-row"><input type="checkbox" data-f="alone" ${r.alone ? 'checked' : ''} /> Seulement quand elle est tapée seule</label>`}
      <label class="t-row">${head('Action')}<select class="t-select" data-f="kind">${choices(KINDS, t.kind)}</select></label>
      ${t.kind === 'keys' ? `<div class="t-row">${head('Envoyer')}<button type="button" class="t-btn t-btn-sm" data-rec="to">${t.keys ? esc(keyLabel(t.keys)) : 'Choisir…'}</button>
        <select class="t-select" data-f="sent" aria-label="Touches spéciales"><option value="">Touches spéciales…</option>${choices(SENT)}</select></div>` : ''}
      ${t.kind === 'text' ? `<label>Texte<textarea class="t-input" data-f="text" rows="3" maxlength="5000">${esc(t.text)}</textarea></label>` : ''}
      ${t.kind === 'url' ? `<label>Adresse<input class="t-input" data-f="url" value="${esc(t.url)}" placeholder="https://" /></label>` : ''}
      ${t.kind === 'run' ? `<div class="t-row"><input class="t-input" data-f="path" value="${esc(t.path)}" aria-label="Programme ou fichier" placeholder="Programme ou fichier" style="flex:1;" /><button type="button" class="t-btn t-btn-sm" data-browse>Parcourir…</button></div>
        <div class="t-row"><input class="t-input" data-f="args" value="${esc(t.args)}" aria-label="Options de lancement" placeholder="Options de lancement" style="flex:1;" /><input class="t-input" data-f="dir" value="${esc(t.dir)}" aria-label="Dossier de départ" placeholder="Dossier de départ" style="flex:1;" /></div>
        <div class="t-row"><label>Fenêtre <select class="t-select" data-f="window">${choices([['', 'Normale'], ['max', 'Agrandie'], ['min', 'Réduite'], ['hidden', 'Cachée']], t.window || '')}</select></label>
        <label>S’il est déjà ouvert <select class="t-select" data-f="again">${choices([['', 'Le montrer'], ['start', 'L’ouvrir encore'], ['close', 'Le fermer'], ['kill', 'Forcer l’arrêt'], ['nothing', 'Ne rien faire']], t.again || '')}</select></label>
        <label class="t-row"><input type="checkbox" data-f="admin" ${t.admin ? 'checked' : ''} /> En administrateur</label></div>` : ''}
      <label class="t-row">${head('Seulement dans')}<input class="t-input" data-f="app" list="kbApps" value="${esc(r.app)}" placeholder="Toutes les applications" /></label>
      <div class="t-row"><button type="button" class="t-btn t-btn-sm t-btn-primary" data-close>Terminé</button><button type="button" class="t-btn t-btn-sm t-btn-danger" data-del>Supprimer</button></div>
    </div>`;
  };

  function paint() {
    stop?.();
    host.innerHTML = `
      <div data-pause></div>
      ${rules.map((r, i) => `<div data-rule="${i}" style="padding:8px 0;border-bottom:1px solid rgba(128,128,128,.3);">
        <div class="t-between" style="flex-wrap:nowrap;"><label class="t-row" style="min-width:0;"><input type="checkbox" data-on ${r.on !== false ? 'checked' : ''} aria-label="Activer cette ligne" /> <span style="overflow-wrap:anywhere;">${esc(summary(r))}${r.app ? ` <span class="t-muted">(${esc(r.app)})</span>` : ''}</span></label>
        ${edit === i ? '' : '<button type="button" class="t-btn t-btn-sm" data-edit>Modifier</button>'}</div>
        <div data-err="${i}" role="status" style="color:#d97706;font-size:.84rem;">${esc(errors[i] || '')}</div>
        ${edit === i ? editor(r) : ''}</div>`).join('')}
      <datalist id="kbApps"></datalist>
      <div class="t-row" style="margin-top:12px;"><button type="button" class="t-btn t-btn-primary" data-add>Ajouter une touche</button></div>
      <p class="t-muted" style="margin:10px 0 0;">Un problème ? Maintenez Ctrl + Alt + Échap deux secondes : le clavier redevient normal.</p>`;

    host.querySelector('[data-add]')!.addEventListener('click', () => {
      rules.push({ from: { keys: '' }, to: { kind: 'keys', keys: '' } });
      edit = rules.length - 1;
      paint();
      host.querySelector<HTMLElement>(`[data-rule="${edit}"] [data-rec="from"]`)?.focus();
    });
    host.querySelectorAll<HTMLElement>('[data-rule]').forEach((row) => {
      const i = +row.dataset.rule!, r = rules[i];
      row.querySelector('[data-on]')!.addEventListener('change', (e) => { r.on = (e.target as HTMLInputElement).checked; void save().then(showErrors); });
      row.querySelector('[data-edit]')?.addEventListener('click', () => { edit = i; paint(); });
      row.querySelector('[data-close]')?.addEventListener('click', () => { edit = -1; void save().then(paint); });
      row.querySelector('[data-del]')?.addEventListener('click', async () => {
        if (r.from.keys && !(await window.confirm('Supprimer cette touche ?'))) return;
        rules.splice(i, 1); edit = -1; await save(); paint();
      });
      row.querySelectorAll<HTMLButtonElement>('[data-rec]').forEach((b) => b.addEventListener('click', () => record(b, b.dataset.rec === 'then', (k) => {
        if (b.dataset.rec === 'to') r.to.keys = k;
        else if (b.dataset.rec === 'then') r.from.then = k;
        else { r.from.keys = k; if (k.includes('+')) delete r.alone; else { delete r.from.then; delete r.exact; } }
        void save().then(paint);
      })));
      row.querySelector('[data-nothen]')?.addEventListener('click', () => { delete r.from.then; void save().then(paint); });
      row.querySelector('[data-browse]')?.addEventListener('click', async () => {
        const p = await rustApi.pickFile([{ name: 'Programmes', extensions: ['exe', 'lnk', 'bat', 'cmd', 'ps1'] }, { name: 'Tous les fichiers', extensions: ['*'] }]);
        if (p[0]) { r.to.path = p[0]; void save().then(paint); }
      });
      row.querySelectorAll<HTMLInputElement>('[data-f]').forEach((f) => {
        const k = f.dataset.f!;
        f.addEventListener(f.tagName === 'SELECT' || f.type === 'checkbox' ? 'change' : 'input', () => {
          if (k === 'kind') { r.to = { kind: f.value }; void save().then(paint); return; }
          if (k === 'sent') { if (f.value) { r.to.keys = f.value; void save().then(paint); } return; }
          if (k === 'exact' || k === 'alone') r[k] = f.checked;
          else if (k === 'app') r.app = f.value.trim();
          else (r.to as unknown as Record<string, unknown>)[k] = f.type === 'checkbox' ? f.checked : f.value;
          later();
        });
      });
    });
    void pause();
    if (edit >= 0) ctx.call<string[]>('apps').then((l) => { const d = host.querySelector('#kbApps'); if (d) d.innerHTML = l.map((a) => `<option value="${esc(a)}"></option>`).join(''); }).catch(() => {});
  }

  async function pause() {
    const s = await ctx.call<{ paused: boolean }>('status').catch(() => ({ paused: false }));
    const p = host.querySelector('[data-pause]');
    if (!p) return;
    p.innerHTML = s.paused ? '<div class="t-row" style="margin-bottom:10px;"><strong>En pause.</strong> <button type="button" class="t-btn t-btn-sm" data-resume>Reprendre</button></div>' : '';
    p.querySelector('[data-resume]')?.addEventListener('click', () => ctx.run('toggle').then(pause).catch((e) => ctx.toast(errText(e))));
  }

  if (rules.length) errors = await ctx.call<(string | null)[]>('check', { rules }).catch(() => []);
  paint();
  import('@tauri-apps/api/event').then(({ listen }) => listen('wt-keyboard', () => void pause())).then((un) => {
    // The page may be rebuilt: listen only while this one exists.
    const look = window.setInterval(() => { if (!host.isConnected) { un(); clearInterval(look); } }, 5000);
  }).catch(() => {});
}
