import { getCurrentWindow } from '@tauri-apps/api/window';
import { esc, ToolCtx, wt } from '../api';
import { toolText } from '../catalog';
import { fields } from '../fields';
import { showKeys } from '../../apps/winTools';

/** [keys, what they do]. "11": Windows 11 only. */
type Row = [string, string, '11'?];
export const GUIDE: { name: string; rows: Row[] }[] = [
  { name: 'Touche Windows', rows: [
    ['Win', 'Ouvrir le menu Démarrer'], ['Win + A', 'Paramètres rapides (centre de notifications dans Windows 10)'], ['Win + B', 'Aller aux icônes près de l’horloge'], ['Win + D', 'Montrer ou cacher le bureau'],
    ['Win + E', 'Ouvrir l’Explorateur de fichiers'], ['Win + G', 'Barre de jeux'], ['Win + H', 'Dictée vocale'], ['Win + I', 'Paramètres'], ['Win + K', 'Diffuser l’écran (Cast)'],
    ['Win + L', 'Verrouiller l’ordinateur'], ['Win + N', 'Notifications et calendrier', '11'], ['Win + P', 'Choisir comment utiliser un second écran'], ['Win + R', 'Exécuter'], ['Win + S', 'Rechercher'],
    ['Win + U', 'Accessibilité'], ['Win + V', 'Historique du presse-papiers'], ['Win + W', 'Widgets', '11'], ['Win + X', 'Menu des outils système'], ['Win + ;', 'Émojis et symboles'],
    ['Win + Pause', 'Informations sur l’ordinateur'], ['Win + Espace', 'Changer la langue du clavier'], ['Win + Ctrl + Espace', 'Revenir à la langue du clavier précédente'], ['Win + O', 'Bloquer la rotation de l’écran'],
    ['Win + F', 'Envoyer un avis à Microsoft'], ['Win + J', 'Aller au conseil de Windows affiché'], ['Win + /', 'Reconversion de la saisie (langues d’Asie)'], ['Win + Alt + D', 'Date et heure'], ['Win + Ctrl + F', 'Chercher un ordinateur du réseau'], ['Win + Ctrl + Q', 'Assistance rapide'],
    ['Win + Ctrl + Maj + B', 'Relancer l’affichage quand l’écran reste noir']
  ] },
  { name: 'Fenêtres', rows: [
    ['Win + ↑', 'Agrandir la fenêtre'], ['Win + ↓', 'Rétablir, puis réduire la fenêtre'], ['Win + ← →', 'Ranger la fenêtre sur un côté'], ['Win + Maj + ← →', 'Envoyer la fenêtre sur l’autre écran'],
    ['Win + Maj + ↑', 'Étirer la fenêtre en hauteur'], ['Win + Maj + ↓', 'Rendre sa hauteur à la fenêtre'], ['Win + M', 'Réduire toutes les fenêtres'], ['Win + Maj + M', 'Rétablir les fenêtres réduites'], ['Win + Début', 'Réduire toutes les autres fenêtres'],
    ['Win + ,', 'Voir le bureau un instant'], ['Win + Z', 'Dispositions de fenêtres', '11'], ['Alt + Tab', 'Passer d’une fenêtre à l’autre'], ['Ctrl + Alt + Tab', 'Voir les fenêtres et choisir avec les flèches'], ['Alt + Échap', 'Fenêtre suivante, dans l’ordre d’ouverture'],
    ['Alt + F4', 'Fermer la fenêtre ; sur le bureau, éteindre l’ordinateur'], ['Alt + Espace', 'Menu de la fenêtre'], ['Ctrl + Maj + Échap', 'Gestionnaire des tâches']
  ] },
  { name: 'Barre des tâches', rows: [
    ['Win + 1 à 9', 'Ouvrir l’application à cette place'], ['Win + Maj + 1 à 9', 'Ouvrir une nouvelle fenêtre de cette application'], ['Win + Ctrl + 1 à 9', 'Revenir à sa dernière fenêtre utilisée'], ['Win + Alt + 1 à 9', 'Ouvrir sa liste de fichiers récents'],
    ['Win + Ctrl + Maj + 1 à 9', 'L’ouvrir en administrateur'], ['Win + T', 'Passer d’une application à l’autre dans la barre']
  ] },
  { name: 'Bureaux virtuels', rows: [
    ['Win + Tab', 'Voir les fenêtres et les bureaux'], ['Win + Ctrl + D', 'Ajouter un bureau'], ['Win + Ctrl + ← →', 'Changer de bureau'], ['Win + Ctrl + F4', 'Fermer le bureau en cours']
  ] },
  { name: 'Captures d’écran', rows: [
    ['Win + Maj + S', 'Capturer une partie de l’écran'], ['Win + Impr. écran', 'Enregistrer l’écran dans Images'], ['Impr. écran', 'Copier l’écran'], ['Alt + Impr. écran', 'Copier la fenêtre'], ['Win + Alt + R', 'Filmer la fenêtre avec la barre de jeux']
  ] },
  { name: 'Texte et presse-papiers', rows: [
    ['Ctrl + C', 'Copier'], ['Ctrl + X', 'Couper'], ['Ctrl + V', 'Coller'], ['Maj + Inser', 'Coller'], ['Ctrl + Z', 'Annuler'], ['Ctrl + Y', 'Rétablir'], ['Ctrl + A', 'Tout sélectionner'], ['Ctrl + F', 'Chercher dans la page ou le document'],
    ['Ctrl + S', 'Enregistrer'], ['Ctrl + P', 'Imprimer'], ['Ctrl + ← →', 'Aller d’un mot à l’autre'], ['Ctrl + Maj + ← →', 'Sélectionner mot par mot'], ['Maj + flèches', 'Sélectionner'], ['Début, Fin', 'Début ou fin de la ligne'], ['Ctrl + Début, Ctrl + Fin', 'Début ou fin du document'],
    ['Ctrl + Retour arrière', 'Effacer le mot précédent'], ['Alt + F8', 'Montrer le mot de passe tapé à l’ouverture de session']
  ] },
  { name: 'Explorateur de fichiers', rows: [
    ['Ctrl + N', 'Nouvelle fenêtre'], ['Ctrl + T', 'Nouvel onglet', '11'], ['Ctrl + W', 'Fermer la fenêtre ou l’onglet'], ['Ctrl + Maj + N', 'Nouveau dossier'], ['F2', 'Renommer'], ['F3', 'Rechercher'], ['F4, Alt + D', 'Aller à la barre d’adresse'], ['F5', 'Actualiser'], ['F11', 'Plein écran'],
    ['Alt + ← →', 'Dossier précédent ou suivant'], ['Alt + ↑', 'Dossier du dessus'], ['Alt + Entrée', 'Propriétés'], ['Alt + P', 'Volet d’aperçu'], ['Ctrl + Maj + 1 à 8', 'Changer l’affichage des fichiers'], ['Suppr', 'Mettre à la corbeille'], ['Maj + Suppr', 'Supprimer sans passer par la corbeille'], ['Maj + F10', 'Menu du clic droit']
  ] },
  { name: 'Loupe et narrateur', rows: [
    ['Win + +', 'Ouvrir la Loupe et agrandir'], ['Win + -', 'Réduire l’agrandissement'], ['Win + Échap', 'Fermer la Loupe'], ['Win + Ctrl + Entrée', 'Ouvrir ou fermer le narrateur'], ['Win + Ctrl + C', 'Filtres de couleur, s’ils sont permis dans les paramètres']
  ] }
];

const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export function options(host: HTMLElement, ctx: ToolCtx) {
  host.innerHTML = '';
  fields(host, ctx, [
    { key: 'hold', label: 'Ouvrir aussi en gardant la touche Windows appuyée', type: 'check', def: false },
    { key: 'delay', label: 'Durée de l’appui', type: 'number', def: 900, min: 300, max: 5000, step: 100, unit: 'millisecondes', show: (get) => !!get('hold') }
  ]);
}

export async function panel(host: HTMLElement) {
  host.innerHTML = `
    <div class="t-between" style="position:sticky;top:0;padding-bottom:10px;"><strong style="font-size:1.05rem;">Raccourcis de Windows</strong><span class="t-row"><input class="t-input" type="search" id="sgQ" placeholder="Chercher…" aria-label="Chercher un raccourci" style="width:240px;" /><button type="button" class="t-btn t-btn-sm" id="sgX">Fermer</button></span></div>
    <div id="sgList" style="columns:3 280px;column-gap:12px;"></div>
    <p class="t-muted" id="sgNone" hidden>Aucun raccourci trouvé.</p>`;
  const list = host.querySelector('#sgList') as HTMLElement, q = host.querySelector('#sgQ') as HTMLInputElement;
  const close = () => { void getCurrentWindow().destroy(); };

  async function paint() {
    const tools = (await wt.state()).tools.filter((t) => t.enabled);
    const own: Row[] = tools.flatMap((t) => t.hotkeys.filter((h) => h.keys && !h.taken).map((h): Row => [showKeys(h.keys), `${toolText(t.id)?.name || t.id} : ${(toolText(t.id)?.actions?.[h.action] || h.action).toLowerCase()}`]));
    list.innerHTML = [...(own.length ? [{ name: 'Vos outils Toolityy', rows: own }] : []), ...GUIDE].map((g) => `
      <section class="t-card" style="break-inside:avoid;margin-bottom:12px;padding:12px 14px;"><h4 style="margin:0 0 8px;">${esc(g.name)}</h4>
        ${g.rows.map(([k, t, w]) => `<div data-row style="display:flex;gap:10px;justify-content:space-between;font-size:.82rem;margin-bottom:5px;"><span>${esc(t)}${w ? ' <span class="t-muted">(Windows 11)</span>' : ''}</span><kbd style="flex:none;font:inherit;font-weight:600;">${esc(k)}</kbd></div>`).join('')}
      </section>`).join('');
    filter();
  }
  function filter() {
    const words = plain(q.value).split(/\s+/).filter(Boolean);
    list.querySelectorAll<HTMLElement>('section').forEach((s) => {
      let any = false;
      s.querySelectorAll<HTMLElement>('[data-row]').forEach((r) => {
        const text = plain(r.textContent || ''), ok = words.every((w) => text.includes(w));
        r.style.display = ok ? 'flex' : 'none';
        any ||= ok;
      });
      s.hidden = !any;
    });
    (host.querySelector('#sgNone') as HTMLElement).hidden = [...list.children].some((s) => !(s as HTMLElement).hidden);
  }
  q.addEventListener('input', filter);
  host.querySelector('#sgX')!.addEventListener('click', close);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } });
  document.addEventListener('contextmenu', (e) => { e.preventDefault(); close(); });
  await paint();
  q.focus();
}
