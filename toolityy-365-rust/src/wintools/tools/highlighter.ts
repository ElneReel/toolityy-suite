import type { ToolCtx } from '../api';
import { Field, form } from '../form';

const ripple = (o: Record<string, any>) => o.mode === 'ripple';
const round = (o: Record<string, any>) => o.mode !== 'ripple';

export const FIELDS: Field[] = [
  { k: 'atStart', label: 'Montrer dès que l’outil est actif', type: 'check', def: true },
  { k: 'mode', label: 'Effet', type: 'select', def: 'ripple', choices: [['ripple', 'Onde'], ['circle', 'Cercle'], ['spotlight', 'Projecteur']] },
  { title: 'Couleurs' },
  { k: 'left', label: 'Clic gauche', type: 'color', def: '#BFFF00' },
  { k: 'leftOpacity', label: 'Opacité du clic gauche', type: 'num', def: 65, min: 0, max: 100, unit: '%' },
  { k: 'right', label: 'Clic droit', type: 'color', def: '#00BFFF' },
  { k: 'rightOpacity', label: 'Opacité du clic droit', type: 'num', def: 65, min: 0, max: 100, unit: '%' },
  { k: 'always', label: 'Pointeur sans clic', type: 'color', def: '#FF0000', when: (o) => o.mode === 'circle' },
  { k: 'alwaysOpacity', label: 'Opacité sans clic (0 : rien)', type: 'num', def: 0, min: 0, max: 100, unit: '%', when: (o) => o.mode === 'circle' },
  { k: 'mask', label: 'Autour du projecteur', type: 'color', def: '#000000', when: (o) => o.mode === 'spotlight' },
  { k: 'maskOpacity', label: 'Opacité autour', type: 'num', def: 50, min: 0, max: 100, unit: '%', when: (o) => o.mode === 'spotlight' },
  { title: 'Taille et durée' },
  { k: 'radius', label: 'Rayon', type: 'num', def: 20, min: 5, max: 500, unit: 'pixels', when: round },
  { k: 'delay', label: 'Attente avant de s’effacer', type: 'num', def: 400, min: 0, max: 10000, step: 50, unit: 'ms', when: round },
  { k: 'fade', label: 'Durée de l’effacement', type: 'num', def: 400, min: 0, max: 10000, step: 50, unit: 'ms', when: round },
  { k: 'size', label: 'Taille de l’onde', type: 'num', def: 60, min: 10, max: 400, unit: 'pixels', when: ripple },
  { k: 'strength', label: 'Force de l’onde', type: 'num', def: 70, min: 15, max: 135, unit: '%', when: ripple },
  { k: 'time', label: 'Durée de l’onde', type: 'num', def: 480, min: 60, max: 2000, step: 20, unit: 'ms', when: ripple },
  { k: 'trail', label: 'Trace pendant un glisser', type: 'check', def: true, when: ripple },
  { k: 'cross', label: 'Croix pour le clic droit', type: 'check', def: true, when: ripple }
];

export const options = (host: HTMLElement, ctx: ToolCtx) => form(host, ctx, FIELDS);
