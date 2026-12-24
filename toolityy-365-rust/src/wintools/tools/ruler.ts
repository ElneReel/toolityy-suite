import { ToolCtx } from '../api';
import { fields, keyHelp } from '../fields';

export function options(host: HTMLElement, ctx: ToolCtx) {
  host.innerHTML = '';
  fields(host, ctx, [
    { key: 'mode', label: 'Au départ', type: 'select', def: 'bounds', choices: [['bounds', 'Zone tracée'], ['cross', 'Largeur et hauteur'], ['horizontal', 'Largeur'], ['vertical', 'Hauteur']] },
    { key: 'unit', label: 'Unité', type: 'select', def: 'px', choices: [['px', 'Pixels'], ['dip', 'Pixels sans l’agrandissement (dip)'], ['mm', 'Millimètres'], ['cm', 'Centimètres'], ['in', 'Pouces']], hint: 'Les millimètres, centimètres et pouces dépendent de la taille annoncée par l’écran.' },
    { key: 'tolerance', label: 'Tolérance des couleurs', type: 'number', def: 30, min: 0, max: 255, hint: 'Plus elle est grande, plus la règle ignore les petites différences.' },
    { key: 'perChannel', label: 'Comparer rouge, vert et bleu séparément', type: 'check', def: false },
    { key: 'feet', label: 'Traits au bout des lignes', type: 'check', def: true },
    { key: 'color', label: 'Couleur des lignes', type: 'color', def: '#ff4500' },
    { key: 'live', label: 'Suivre l’écran en direct', type: 'check', def: false, hint: 'Pour mesurer ce qui bouge. Demande plus de travail à l’ordinateur.' }
  ]);
  keyHelp(host, 'Touches', [['1 à 4', 'Zone, croix, largeur, hauteur'], ['Molette', 'Tolérance'], ['Clic', 'Copier la mesure'], ['Maj', 'Garder plusieurs mesures'], ['Clic droit', 'Effacer, puis fermer'], ['Échap', 'Fermer']]);
}
