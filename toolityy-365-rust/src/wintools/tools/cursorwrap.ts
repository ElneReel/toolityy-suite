import type { ToolCtx } from '../api';
import { Field, form, GAMES } from '../form';

export const FIELDS: Field[] = [
  { k: 'mode', label: 'Bords concernés', type: 'select', def: 0, choices: [[0, 'Tous'], [1, 'Haut et bas'], [2, 'Gauche et droite']] },
  { k: 'when', label: 'Actif', type: 'select', def: 0, choices: [[0, 'Toujours'], [1, 'Avec Ctrl enfoncé'], [2, 'Avec Maj enfoncé']] },
  { k: 'inDrag', label: 'Aussi pendant qu’un bouton de la souris est enfoncé', type: 'check', def: false },
  { k: 'notSingle', label: 'Seulement avec plusieurs écrans', type: 'check', def: false },
  { ...GAMES, def: false } as Field
];

export const options = (host: HTMLElement, ctx: ToolCtx) => form(host, ctx, FIELDS);
