import type { ToolCtx } from '../api';
import { Field, form } from '../form';

export const FIELDS: Field[] = [
  { k: 'atStart', label: 'Montrer dès que l’outil est actif', type: 'check', def: true },
  { k: 'lines', label: 'Lignes', type: 'select', def: 0, choices: [[0, 'Les deux'], [1, 'Verticale'], [2, 'Horizontale']] },
  { k: 'color', label: 'Couleur', type: 'color', def: '#FF0000' },
  { k: 'opacity', label: 'Opacité', type: 'num', def: 75, min: 1, max: 100, unit: '%' },
  { k: 'thickness', label: 'Épaisseur', type: 'num', def: 5, min: 1, max: 50, unit: 'pixels' },
  { k: 'radius', label: 'Vide autour du pointeur', type: 'num', def: 20, min: 0, max: 500, unit: 'pixels' },
  { k: 'border', label: 'Couleur du contour', type: 'color', def: '#FFFFFF' },
  { k: 'borderSize', label: 'Épaisseur du contour', type: 'num', def: 1, min: 0, max: 50, unit: 'pixels' },
  { k: 'fixed', label: 'Lignes courtes', type: 'check', def: false },
  { k: 'length', label: 'Longueur', type: 'num', def: 100, min: 1, max: 10000, unit: 'pixels', when: (o) => o.fixed },
  { k: 'autoHide', label: 'Cacher quand le pointeur est caché', type: 'check', def: false },
  { title: 'Glisser et cliquer sans la souris' },
  { k: 'fast', label: 'Vitesse rapide', type: 'num', def: 25, min: 5, max: 60 },
  { k: 'slow', label: 'Vitesse lente', type: 'num', def: 5, min: 5, max: 60 }
];

export const options = (host: HTMLElement, ctx: ToolCtx) => form(host, ctx, FIELDS);
