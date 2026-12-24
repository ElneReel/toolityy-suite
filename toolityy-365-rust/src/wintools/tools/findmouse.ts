import type { ToolCtx } from '../api';
import { EXCLUDE, Field, form, GAMES } from '../form';

export const FIELDS: Field[] = [
  { k: 'how', label: 'Éclairer avec', type: 'select', def: 'left', choices: [['left', 'Ctrl gauche, deux fois'], ['right', 'Ctrl droit, deux fois'], ['shake', 'La souris secouée'], ['shortcut', 'Le raccourci seulement']] },
  { k: 'withWin', label: 'Garder la touche Windows enfoncée', type: 'check', def: false, when: (o) => o.how === 'left' || o.how === 'right' },
  { title: 'Souris secouée', when: (o) => o.how === 'shake' },
  { k: 'shakeDistance', label: 'Distance à parcourir', type: 'num', def: 1000, min: 100, max: 20000, step: 100, unit: 'pixels', when: (o) => o.how === 'shake' },
  { k: 'shakeTime', label: 'En moins de', type: 'num', def: 1000, min: 100, max: 10000, step: 100, unit: 'ms', when: (o) => o.how === 'shake' },
  { k: 'shakeFactor', label: 'Aller-retour nécessaire', type: 'num', def: 400, min: 110, max: 5000, step: 10, unit: '%', when: (o) => o.how === 'shake' },
  { title: 'Aspect' },
  { k: 'radius', label: 'Taille de la lumière', type: 'num', def: 100, min: 5, max: 1000, step: 5, unit: 'pixels' },
  { k: 'zoom', label: 'Taille de départ', type: 'num', def: 9, min: 1, max: 40, unit: 'fois plus grande' },
  { k: 'fade', label: 'Durée de l’effet', type: 'num', def: 500, min: 0, max: 5000, step: 50, unit: 'ms' },
  { k: 'back', label: 'Couleur du fond', type: 'color', def: '#000000' },
  { k: 'backOpacity', label: 'Opacité du fond', type: 'num', def: 50, min: 0, max: 100, unit: '%' },
  { k: 'light', label: 'Couleur de la lumière', type: 'color', def: '#FFFFFF' },
  { k: 'lightOpacity', label: 'Opacité de la lumière', type: 'num', def: 50, min: 0, max: 100, unit: '%' },
  { title: 'Exceptions' },
  GAMES,
  EXCLUDE
];

export const options = (host: HTMLElement, ctx: ToolCtx) => form(host, ctx, FIELDS);
