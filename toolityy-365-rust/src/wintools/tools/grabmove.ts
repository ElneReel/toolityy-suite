import type { ToolCtx } from '../api';
import { EXCLUDE, Field, form, GAMES } from '../form';

export const FIELDS: Field[] = [
  { k: 'key', label: 'Touche à garder enfoncée', type: 'select', def: 'alt', choices: [['alt', 'Alt'], ['win', 'Windows']] },
  { k: 'resize', label: 'Clic droit : changer la taille', type: 'check', def: true },
  { k: 'showSize', label: 'Afficher la position et la taille', type: 'check', def: false },
  GAMES,
  EXCLUDE,
  { ...EXCLUDE, k: 'excludeFront', label: 'Ne rien faire quand cette application est devant' } as Field
];

export const options = (host: HTMLElement, ctx: ToolCtx) => form(host, ctx, FIELDS);
