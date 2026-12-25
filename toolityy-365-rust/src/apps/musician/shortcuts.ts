/** Keyboard and foot-pedal commands (pedals send Page Up / Page Down or arrow keys). */
export type Command = 'play' | 'restart' | 'setA' | 'setB' | 'loop' | 'slower' | 'faster' | 'back' | 'forward' | 'aLeft' | 'aRight' | 'bLeft' | 'bRight' | 'prevMark' | 'nextMark' | 'addMark' | 'metro' | 'tap' | 'zoomIn' | 'zoomOut';
export const COMMANDS: Record<Command, { label: string; keys: string[] }> = {
  play: { label: 'Lecture / pause', keys: ['Space', 'PageDown'] },
  restart: { label: 'Revenir au début de la boucle', keys: ['Enter', 'PageUp'] },
  setA: { label: 'Poser le début (A) ici', keys: ['KeyA'] },
  setB: { label: 'Poser la fin (B) ici', keys: ['KeyB'] },
  loop: { label: 'Boucle oui / non', keys: ['KeyL'] },
  slower: { label: 'Ralentir de 5 %', keys: ['Minus', 'NumpadSubtract'] },
  faster: { label: 'Accélérer de 5 %', keys: ['Equal', 'NumpadAdd'] },
  back: { label: 'Reculer d’un temps', keys: ['ArrowLeft'] },
  forward: { label: 'Avancer d’un temps', keys: ['ArrowRight'] },
  aLeft: { label: 'Début A plus tôt', keys: ['Comma'] },
  aRight: { label: 'Début A plus tard', keys: ['Period'] },
  bLeft: { label: 'Fin B plus tôt', keys: ['Shift+Comma'] },
  bRight: { label: 'Fin B plus tard', keys: ['Shift+Period'] },
  prevMark: { label: 'Repère précédent', keys: ['ArrowUp'] },
  nextMark: { label: 'Repère suivant', keys: ['ArrowDown'] },
  addMark: { label: 'Ajouter un repère ici', keys: ['KeyR'] },
  metro: { label: 'Métronome oui / non', keys: ['KeyM'] },
  tap: { label: 'Battre le tempo', keys: ['KeyT'] },
  zoomIn: { label: 'Zoom avant', keys: ['KeyX'] },
  zoomOut: { label: 'Zoom arrière', keys: ['KeyW'] }
};
export type KeyMap = Record<Command, string[]>;
export const defaultKeys = (): KeyMap => Object.fromEntries(Object.entries(COMMANDS).map(([k, v]) => [k, [...v.keys]])) as KeyMap;

export function cleanKeys(d: any): KeyMap {
  const m = defaultKeys();
  if (d && typeof d === 'object') for (const k of Object.keys(m) as Command[]) if (Array.isArray(d[k])) m[k] = d[k].filter((x: unknown) => typeof x === 'string' && x.length < 40).slice(0, 4);
  return m;
}
export const keyId = (e: { code: string; key: string; shiftKey: boolean }) => (e.shiftKey ? 'Shift+' : '') + (e.code || e.key);
export function commandFor(map: KeyMap, id: string): Command | null {
  for (const k of Object.keys(map) as Command[]) if (map[k].includes(id)) return k;
  return null;
}
/** Gives a key to a command and takes it from any other. Returns the one that lost it. */
export function assign(map: KeyMap, cmd: Command, id: string): Command | null {
  const old = commandFor(map, id);
  if (old) map[old] = map[old].filter((x) => x !== id);
  map[cmd] = [...map[cmd].filter((x) => x !== id), id].slice(-3);
  return old && old !== cmd ? old : null;
}
const NAMES: Record<string, string> = { Space: 'Espace', PageDown: 'Page ↓ (pédale)', PageUp: 'Page ↑ (pédale)', Enter: 'Entrée', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Minus: '- (ou touche à gauche du =)', Equal: '=', NumpadSubtract: 'Pavé −', NumpadAdd: 'Pavé +', Comma: ', (touche)', Period: '. (touche)' };
/** `layout` gives the letter printed on the key (AZERTY…), when the browser knows it. */
export function keyLabel(id: string, layout?: Map<string, string>): string {
  const shift = id.startsWith('Shift+'), c = shift ? id.slice(6) : id;
  return (shift ? 'Maj + ' : '') + (layout?.get(c)?.toUpperCase() || NAMES[c] || c.replace(/^Key|^Digit/, ''));
}