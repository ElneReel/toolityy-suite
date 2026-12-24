import type { ToolCtx } from '../api';
import { EXCLUDE, Field, form, GAMES } from '../form';

export const FIELDS: Field[] = [
  { k: 'frame', label: 'Entourer la fenêtre épinglée', type: 'check', def: true },
  { k: 'accent', label: 'Utiliser la couleur de Windows', type: 'check', def: true, when: (o) => o.frame },
  { k: 'color', label: 'Couleur du cadre', type: 'color', def: '#0099CC', when: (o) => o.frame && !o.accent },
  { k: 'thickness', label: 'Épaisseur du cadre', type: 'num', def: 4, min: 1, max: 30, unit: 'pixels', when: (o) => o.frame },
  { k: 'opacity', label: 'Opacité du cadre', type: 'num', def: 100, min: 1, max: 100, unit: '%', when: (o) => o.frame },
  { k: 'round', label: 'Coins arrondis (Windows 11)', type: 'check', def: true, when: (o) => o.frame },
  { k: 'sound', label: 'Jouer un son', type: 'check', def: true },
  GAMES,
  EXCLUDE
];

export const options = (host: HTMLElement, ctx: ToolCtx) => form(host, ctx, FIELDS);
