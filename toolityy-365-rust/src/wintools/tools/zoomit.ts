import { errText, ToolCtx } from '../api';
import { fields, keyHelp, readOpt, title } from '../fields';

const COLORS: [string, string][] = [['#ff0000', 'Rouge'], ['#00ff00', 'Vert'], ['#0000ff', 'Bleu'], ['#ffff00', 'Jaune'], ['#ff8000', 'Orange'], ['#ff80ff', 'Rose'], ['#ffffff', 'Blanc'], ['#000000', 'Noir']];

export function options(host: HTMLElement, ctx: ToolCtx) {
  host.innerHTML = '';
  title(host, 'Zoom et dessin');
  fields(host, ctx, [
    { key: 'level', label: 'Agrandissement', type: 'select', def: 3, choices: [[0, '1,25 fois'], [1, '1,5 fois'], [2, '1,75 fois'], [3, '2 fois'], [4, '3 fois'], [5, '4 fois']] },
    { key: 'animate', label: 'Zoom progressif', type: 'check', def: true },
    { key: 'smooth', label: 'Adoucir l’image agrandie', type: 'check', def: true },
    { key: 'color', label: 'Couleur du crayon', type: 'select', def: '#ff0000', choices: COLORS },
    { key: 'width', label: 'Épaisseur du crayon', type: 'number', def: 5, min: 2, max: 40, unit: 'px' },
    { key: 'fontScale', label: 'Taille du texte', type: 'select', def: 10, choices: [[6, 'Très grande'], [10, 'Grande'], [18, 'Moyenne'], [30, 'Petite']] },
    { key: 'bar', label: 'Montrer les boutons de dessin', type: 'check', def: true }
  ]);
  title(host, 'Minuteur de pause');
  const image = (get: (k: string) => any) => get('timer.back') === 'image';
  fields(host, ctx, [
    { key: 'timer.minutes', label: 'Durée', type: 'number', def: 10, min: 1, max: 99, unit: 'minutes' },
    { key: 'timer.color', label: 'Couleur', type: 'select', def: '#ff0000', choices: COLORS },
    { key: 'timer.place', label: 'Place', type: 'select', def: 4, choices: [[0, 'En haut à gauche'], [1, 'En haut'], [2, 'En haut à droite'], [3, 'À gauche'], [4, 'Au centre'], [5, 'À droite'], [6, 'En bas à gauche'], [7, 'En bas'], [8, 'En bas à droite']] },
    { key: 'timer.back', label: 'Fond', type: 'select', def: 'black', choices: [['black', 'Noir'], ['white', 'Blanc'], ['desktop', 'L’écran, assombri'], ['image', 'Une image']] },
    { key: 'timer.image', label: 'Image', type: 'file', def: '', files: ['png', 'jpg', 'jpeg', 'bmp', 'tif', 'tiff'], show: image },
    { key: 'timer.stretch', label: 'Remplir tout l’écran avec l’image', type: 'check', def: false, show: image },
    { key: 'timer.opacity', label: 'Opacité', type: 'number', def: 100, min: 10, max: 100, unit: '%', show: (get) => get('timer.back') !== 'desktop' },
    { key: 'timer.allScreens', label: 'Couvrir tous les écrans', type: 'check', def: false },
    { key: 'timer.expired', label: 'Montrer le temps passé après la fin', type: 'check', def: true },
    { key: 'timer.sound', label: 'Son à la fin', type: 'check', def: false },
    { key: 'timer.soundFile', label: 'Fichier son', type: 'file', def: '', files: ['wav'], hint: 'Vide : le son de Windows.', show: (get) => !!get('timer.sound') },
    { key: 'timer.lock', label: 'Verrouiller l’ordinateur à la fin', type: 'check', def: false }
  ], (key) => {
    const path = readOpt(ctx.opts, 'timer.image');
    if (key === 'timer.image' && path) ctx.call('checkImage', { path }).catch((e) => ctx.toast(errText(e)));
  });
  keyHelp(host, 'Touches du zoom et du dessin', [
    ['Souris, molette', 'Se déplacer, agrandir'], ['Clic', 'Commencer à dessiner'], ['Clic droit', 'Revenir au zoom, puis fermer'], ['Échap', 'Fermer'],
    ['Maj', 'Ligne droite'], ['Ctrl', 'Cadre'], ['Tab', 'Ellipse'], ['Ctrl + Maj', 'Flèche'],
    ['R, G, B, Y, O, P, W, K', 'Rouge, vert, bleu, jaune, orange, rose, blanc, noir'], ['Maj + couleur', 'Surligneur'], ['X, Maj + X', 'Flou, flou fort'],
    ['Ctrl + molette', 'Épaisseur'], ['T, Maj + T', 'Écrire, écrire aligné à droite'], ['Ctrl + W, Ctrl + K', 'Tableau blanc, tableau noir'],
    ['Ctrl + Z, E', 'Annuler, tout effacer'], ['Espace', 'Pointeur au centre'], ['H', 'Cacher les boutons'],
    ['Ctrl + C, Ctrl + S', 'Copier, enregistrer dans Images\\Toolityy'], ['Ctrl + Maj + C ou S', 'Une partie seulement']
  ]);
  keyHelp(host, 'Touches du zoom sans figer', [['Ctrl + ↑ ↓', 'Agrandir, réduire'], ['Échap ou le raccourci', 'Arrêter']]);
  keyHelp(host, 'Touches du minuteur', [['↑ ↓ ou molette', 'Une minute de plus ou de moins'], ['← →', 'Dix secondes de moins ou de plus'], ['Ctrl + K, Ctrl + W', 'Fond noir, fond blanc'], ['Échap ou clic droit', 'Fermer']]);
}
