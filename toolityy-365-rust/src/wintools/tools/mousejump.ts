import type { ToolCtx } from '../api';
import { Field, form } from '../form';

export const FIELDS: Field[] = [
  { k: 'width', label: 'Largeur maximale', type: 'num', def: 1600, min: 160, max: 10000, step: 10, unit: 'pixels' },
  { k: 'height', label: 'Hauteur maximale', type: 'num', def: 1200, min: 120, max: 10000, step: 10, unit: 'pixels' },
  { k: 'back', label: 'Couleur du fond', type: 'color', def: '#0D57D2' },
  { k: 'border', label: 'Couleur du bord', type: 'color', def: '#0078D7' },
  { k: 'frame', label: 'Cadre des écrans', type: 'color', def: '#222222' },
  { k: 'borderSize', label: 'Épaisseur du bord', type: 'num', def: 6, min: 0, max: 100, unit: 'pixels' },
  { k: 'padding', label: 'Marge intérieure', type: 'num', def: 4, min: 0, max: 100, unit: 'pixels' },
  { k: 'bezel', label: 'Épaisseur du cadre des écrans', type: 'num', def: 6, min: 0, max: 100, unit: 'pixels' },
  { k: 'margin', label: 'Espace entre les écrans', type: 'num', def: 2, min: 0, max: 100, unit: 'pixels' }
];

export const options = (host: HTMLElement, ctx: ToolCtx) => form(host, ctx, FIELDS);
