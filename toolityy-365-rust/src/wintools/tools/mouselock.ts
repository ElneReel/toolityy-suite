import type { ToolCtx } from '../api';
import { Field, form } from '../form';

export const FIELDS: Field[] = [
  { title: 'Boutons à garder enfoncés' },
  { k: 'left', label: 'Bouton gauche', type: 'check', def: false },
  { k: 'right', label: 'Bouton droit', type: 'check', def: true },
  { k: 'middle', label: 'Molette', type: 'check', def: false },
  { title: 'Déclenchement' },
  { k: 'hold', label: 'Durée d’appui', type: 'num', def: 1200, min: 200, max: 60000, step: 100, unit: 'ms' },
  { k: 'slack', label: 'Mouvement toléré pendant l’appui', type: 'num', def: 5, min: 0, max: 10000, unit: 'pixels' }
];

export const options = (host: HTMLElement, ctx: ToolCtx) => form(host, ctx, FIELDS);
