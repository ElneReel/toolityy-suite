/** Names and texts of the Windows tools. Shortcuts and defaults live in src-tauri/src/wintools/tools/mod.rs. */

export interface ToolText {
  id: string;
  icon: string;
  name: string;
  desc: string;
  /** Labels of the actions that can have a shortcut. */
  actions?: Record<string, string>;
  /** Used from its own page only: it has nothing to switch on. */
  pageOnly?: boolean;
}

export const GROUPS: { id: string; name: string; tools: ToolText[] }[] = [
  {
    id: 'screen', name: 'Écran et texte', tools: [
      { id: 'colorpicker', icon: '🎨', name: 'Pipette à couleurs', desc: 'Prend la couleur de n’importe quel point de l’écran et copie son code.', actions: { pick: 'Choisir une couleur' } },
      { id: 'textextract', icon: '🔤', name: 'Extracteur de texte', desc: 'Entourez une zone de l’écran : le texte qu’elle contient est copié.', actions: { capture: 'Entourer une zone' } },
      { id: 'ruler', icon: '📏', name: 'Règle d’écran', desc: 'Mesure les distances et les zones en pixels.', actions: { measure: 'Mesurer' } },
      { id: 'zoomit', icon: '🔍', name: 'Zoom et dessin', desc: 'Agrandit l’écran, dessine dessus et affiche un minuteur, pour vos présentations.', actions: { zoom: 'Zoomer', draw: 'Dessiner', live: 'Zoomer sans figer l’écran', timer: 'Minuteur de pause' } },
      { id: 'croplock', icon: '✂️', name: 'Rogner et verrouiller', desc: 'Garde sous les yeux une partie d’une autre fenêtre.', actions: { thumbnail: 'Créer une vignette', screenshot: 'Garder une image fixe' } },
      { id: 'powerdisplay', icon: '🖥️', name: 'Réglage des écrans', desc: 'Luminosité et contraste de chaque écran, sans toucher à ses boutons.', actions: { panel: 'Ouvrir les réglages' } },
      { id: 'lightswitch', icon: '🌓', name: 'Clair ou sombre', desc: 'Passe Windows en clair ou en sombre, à la demande ou selon l’heure.', actions: { toggle: 'Changer maintenant' } },
      { id: 'shortcutguide', icon: '⌨️', name: 'Guide des raccourcis', desc: 'Affiche les raccourcis de la touche Windows.', actions: { show: 'Afficher le guide' } }
    ]
  },
  {
    id: 'windows', name: 'Fenêtres', tools: [
      { id: 'alwaysontop', icon: '📌', name: 'Toujours devant', desc: 'Garde une fenêtre au-dessus des autres, avec un cadre de couleur.', actions: { pin: 'Épingler la fenêtre', more: 'Plus opaque', less: 'Plus transparente' } },
      { id: 'fancyzones', icon: '🔲', name: 'Zones de fenêtres', desc: 'Range les fenêtres dans des zones que vous dessinez.', actions: { editor: 'Modifier les zones', nextTab: 'Fenêtre suivante de la zone', prevTab: 'Fenêtre précédente de la zone', nextLayout: 'Disposition suivante', rotate: 'Fenêtres vers l’autre écran' } },
      { id: 'workspaces', icon: '🗂️', name: 'Espaces de travail', desc: 'Rouvre un groupe d’applications, chacune à sa place.', actions: { editor: 'Ouvrir les espaces' } },
      { id: 'grabmove', icon: '✊', name: 'Saisir et déplacer', desc: 'Déplace ou agrandit une fenêtre depuis n’importe quel endroit, avec une touche et la souris.' },
      { id: 'windowhopper', icon: '🔁', name: 'Fenêtre suivante', desc: 'Passe d’une fenêtre à l’autre dans la même application.', actions: { next: 'Fenêtre suivante', prev: 'Fenêtre précédente' } }
    ]
  },
  {
    id: 'mouse', name: 'Souris', tools: [
      { id: 'findmouse', icon: '🔦', name: 'Trouver la souris', desc: 'Éclaire le pointeur quand vous le cherchez.', actions: { find: 'Éclairer le pointeur' } },
      { id: 'highlighter', icon: '🟡', name: 'Clics en couleur', desc: 'Montre chaque clic, pour les démonstrations.', actions: { toggle: 'Montrer ou cacher' } },
      { id: 'crosshairs', icon: '➕', name: 'Croix de visée', desc: 'Trace deux lignes qui suivent le pointeur.', actions: { toggle: 'Montrer ou cacher', glide: 'Glisser et cliquer sans la souris' } },
      { id: 'mousejump', icon: '🦘', name: 'Saut de souris', desc: 'Envoie le pointeur loin d’un clic sur une miniature de vos écrans.', actions: { jump: 'Ouvrir la miniature' } },
      { id: 'cursorwrap', icon: '🔄', name: 'Bord à bord', desc: 'Le pointeur qui sort d’un côté revient de l’autre.', actions: { toggle: 'Activer ou suspendre' } },
      { id: 'cursorhide', icon: '🙈', name: 'Cacher le pointeur', desc: 'Cache le pointeur pendant que vous tapez.' },
      { id: 'mouselock', icon: '🔒', name: 'Clic maintenu', desc: 'Garde un bouton de la souris enfoncé sans effort.' }
    ]
  },
  {
    id: 'files', name: 'Fichiers', tools: [
      { id: 'peek', icon: '👁️', name: 'Aperçu rapide', desc: 'Montre le fichier choisi dans l’Explorateur sans ouvrir de logiciel.', actions: { open: 'Voir le fichier choisi' } },
      { id: 'archives', icon: '🗜️', name: 'Archives au clic droit', desc: 'Ajoute « Ouvrir avec Toolityy », « Extraire ici » et « Compresser en ZIP » au clic droit de l’Explorateur.' },
      { id: 'powerrename', icon: '🏷️', name: 'Renommer en lot', desc: 'Cherche et remplace dans les noms de fichiers, avec aperçu, depuis le clic droit.' },
      { id: 'imageresizer', icon: '🖼️', name: 'Redimensionner des images', desc: 'Change la taille de plusieurs images depuis le clic droit.' },
      { id: 'locksmith', icon: '🔓', name: 'Qui bloque ce fichier ?', desc: 'Trouve le programme qui empêche de supprimer un fichier ou un dossier.' },
      { id: 'newplus', icon: '📄', name: 'Nouveau à partir d’un modèle', desc: 'Ajoute vos modèles au clic droit des dossiers.' }
    ]
  },
  {
    id: 'system', name: 'Système', tools: [
      { id: 'awake', icon: '☕', name: 'Garder éveillé', desc: 'Empêche le PC de se mettre en veille, toujours ou pour un temps choisi.', actions: { toggle: 'Activer ou arrêter' } },
      { id: 'hosts', icon: '🌐', name: 'Fichier hosts', desc: 'Ajoute, coupe ou supprime des adresses, avec une sauvegarde avant chaque changement.', pageOnly: true },
      { id: 'envvars', icon: '🧩', name: 'Variables d’environnement', desc: 'Modifie les variables et crée des profils à activer d’un clic.', pageOnly: true },
      { id: 'registry', icon: '🧱', name: 'Aperçu du registre', desc: 'Montre ce que contient un fichier .reg avant de l’appliquer.', pageOnly: true },
      { id: 'cmdnotfound', icon: '💻', name: 'Commande introuvable', desc: 'Dans PowerShell 7, propose le logiciel à installer quand une commande manque.' }
    ]
  },
  {
    id: 'input', name: 'Clavier et recherche', tools: [
      { id: 'launcher', icon: '🚀', name: 'Lanceur', desc: 'Ouvre une application, un fichier ou un calcul depuis n’importe où.', actions: { open: 'Ouvrir le lanceur' } },
      { id: 'advancedpaste', icon: '📋', name: 'Collage avancé', desc: 'Colle en texte simple, en Markdown, en JSON ou dans un fichier.', actions: { plain: 'Coller en texte simple', panel: 'Choisir le format', markdown: 'Coller en Markdown', json: 'Coller en JSON', ocr: 'Coller le texte d’une image' } },
      { id: 'quickaccent', icon: 'é', name: 'Accents rapides', desc: 'Maintenez une lettre et une touche pour choisir un accent.' },
      { id: 'keyboard', icon: '🎹', name: 'Touches personnalisées', desc: 'Remplace une touche ou un raccourci par un autre.', actions: { toggle: 'Activer ou suspendre' } },
      { id: 'mouseshare', icon: '🖱️', name: 'Une souris pour plusieurs PC', desc: 'Partage la souris et le clavier entre des PC du même réseau.', actions: { back: 'Ramener la souris ici', edges: 'Passage par les bords : activer ou suspendre' } }
    ]
  }
];

export const toolText = (id: string): ToolText | undefined => GROUPS.flatMap((g) => g.tools).find((t) => t.id === id);
