(() => {
  'use strict';

  const SIG_STORAGE_KEY = 'antireseau_saved_signature_v1';

  const STAMPS = [
    { label: 'APPROUVÉ', color: '#059669' },
    { label: 'CONFIDENTIEL', color: '#dc2626' },
    { label: 'PAYÉ', color: '#1d4ed8' },
    { label: 'URGENT', color: '#ea580c' },
    { label: 'BROUILLON', color: '#475569' },
    { label: 'COPIE CONFORME', color: '#0f766e' }
  ];

  const HIGHLIGHT_COLORS = [
    { name: 'Jaune', value: 'rgba(250, 204, 21, 0.42)', hex: '#facc15' },
    { name: 'Vert', value: 'rgba(52, 211, 153, 0.38)', hex: '#34d399' },
    { name: 'Rose', value: 'rgba(244, 114, 182, 0.38)', hex: '#f472b6' },
    { name: 'Cyan', value: 'rgba(34, 211, 238, 0.36)', hex: '#22d3ee' }
  ];

  function uid() {
    return 'it_' + Math.random().toString(36).slice(2, 10);
  }

  function loadImg(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    });
  }

  function cloneItems(items) {
    return items.map((it) => ({
      ...it,
      points: it.points ? it.points.map((p) => ({ ...p })) : undefined,
      rows: it.rows ? it.rows.map((r) => [...r]) : undefined
    }));
  }

  window.renderPdfStudioPro = function renderPdfStudioPro(root, helpers) {
    const { $, $$, showToast, downloadBlob, incrementProcessed, bindDropzone } = helpers;

    if (window.pdfjsLib) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.min.js';
    }

    const panel = root.closest('.workspace-panel');
    if (panel) panel.classList.add('studio-mode');

    root.innerHTML = `
      <div id="psUploadWrap">
        <div class="dropzone" id="psDrop" style="padding:44px 24px;">
          <input type="file" id="psInput" accept="application/pdf,image/*,.txt,.md" multiple />
          <div class="dropzone-title" style="font-size:1.18rem;">Ouvrir un PDF, des Images ou du Texte dans le Studio Pro</div>
          <div class="dropzone-sub">Interface façon Google Docs + puissance Adobe Pro : édition texte, tableaux, paraphe multi-pages, AcroForm, liens, OCR local, biffure 200 DPI, Bates &amp; 11 formats d’export — 100 % hors-ligne</div>
        </div>

        <div class="gdoc-templates-wrap">
          <div class="gdoc-templates-title">Démarrer un nouveau document (Modèles prêts à l’emploi)</div>
          <div class="gdoc-templates-grid">
            <button type="button" class="gdoc-tpl-card" id="psCreateBlankBtn">
              <div class="gdoc-tpl-icon">📄</div>
              <strong>Document vierge (A4)</strong>
              <span>Page blanche prête à rédiger</span>
            </button>
            <button type="button" class="gdoc-tpl-card" data-gdoc-tpl="letter">
              <div class="gdoc-tpl-icon">✉️</div>
              <strong>Lettre officielle</strong>
              <span>En-tête, objet, date &amp; signature</span>
            </button>
            <button type="button" class="gdoc-tpl-card" data-gdoc-tpl="contract">
              <div class="gdoc-tpl-icon">⚖️</div>
              <strong>Contrat / Accord</strong>
              <span>Articles, parties &amp; zones signature</span>
            </button>
            <button type="button" class="gdoc-tpl-card" data-gdoc-tpl="notes">
              <div class="gdoc-tpl-icon">📝</div>
              <strong>Compte-rendu ligné</strong>
              <span>Page lignée structurée</span>
            </button>
            <button type="button" class="gdoc-tpl-card" data-gdoc-tpl="table">
              <div class="gdoc-tpl-icon">📊</div>
              <strong>Tableau / Budget</strong>
              <span>Grille éditable 4×5 pro</span>
            </button>
            <button type="button" class="gdoc-tpl-card" id="psPasteClipBtn">
              <div class="gdoc-tpl-icon">📋</div>
              <strong>Depuis le Presse-papiers</strong>
              <span>Coller image ou texte</span>
            </button>
          </div>
        </div>
      </div>

      <div id="psStudio" class="studio-shell gdoc-studio" style="display:none;">
        <!-- GOOGLE DOCS TOP HEADER (DOC NAME + MENUBAR + PRIMARY ACTIONS) -->
        <div class="gdoc-header">
          <div class="gdoc-header-left">
            <div class="gdoc-logo-badge" aria-hidden="true">PDF</div>
            <div class="gdoc-title-block">
              <div class="gdoc-title-row">
                <input type="text" class="gdoc-doc-name" id="psDocNameInput" value="nouveau-document" title="Renommer le document" aria-label="Nom du document" />
                <span class="gdoc-saved-pill">✓ 100 % Local • Hors-ligne</span>
              </div>
              <div class="gdoc-menubar" id="psMenuBar" role="menubar">
                <div class="gdoc-menu">
                  <button type="button" class="gdoc-menu-trigger">Fichier</button>
                  <div class="gdoc-menu-dropdown">
                    <button type="button" class="gdoc-menu-item" data-menu-act="new-blank"><span>📄 Nouveau PDF vierge (A4)</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="open-new"><span>📂 Ouvrir un autre fichier…</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="insert-files"><span>➕ Insérer PDF / Images / Texte…</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="paste-page"><span>📋 Coller depuis le presse-papiers</span></button>
                    <div class="gdoc-menu-sep"></div>
                    <button type="button" class="gdoc-menu-item" data-menu-act="print"><span>🖨 Imprimer le document</span><kbd>Ctrl+P</kbd></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="export-pdf"><span>⬇ Exporter en PDF (.pdf)</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="export-docx"><span>📝 Exporter en Word (.docx)</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="export-xlsx"><span>📊 Exporter en Excel (.xlsx)</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="export-pptx"><span>📽️ Exporter en PowerPoint (.pptx)</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="export-zip"><span>🖼 Exporter toutes pages (.zip PNG)</span></button>
                  </div>
                </div>
                <div class="gdoc-menu">
                  <button type="button" class="gdoc-menu-trigger">Édition</button>
                  <div class="gdoc-menu-dropdown">
                    <button type="button" class="gdoc-menu-item" data-menu-act="undo"><span>↶ Annuler</span><kbd>Ctrl+Z</kbd></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="redo"><span>↷ Rétablir</span><kbd>Ctrl+Y</kbd></button>
                    <div class="gdoc-menu-sep"></div>
                    <button type="button" class="gdoc-menu-item" data-menu-act="dup-item"><span>⧉ Dupliquer la sélection</span><kbd>Ctrl+D</kbd></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="del-item"><span>🗑 Supprimer la sélection</span><kbd>Suppr</kbd></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="bring-front"><span>⬆ Mettre au premier plan</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="send-back"><span>⬇ Mettre à l’arrière-plan</span></button>
                    <div class="gdoc-menu-sep"></div>
                    <button type="button" class="gdoc-menu-item" data-menu-act="focus-search"><span>🔍 Rechercher dans le PDF</span><kbd>Ctrl+F</kbd></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="clear-page"><span>🧹 Effacer les annotations de cette page</span></button>
                  </div>
                </div>
                <div class="gdoc-menu">
                  <button type="button" class="gdoc-menu-trigger">Affichage</button>
                  <div class="gdoc-menu-dropdown">
                    <button type="button" class="gdoc-menu-item" data-menu-act="fullscreen"><span>⛶ Mode Plein écran</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="zoom-fit"><span>↔ Ajuster à la largeur</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="zoom-100"><span>🔎 Zoom 100 %</span></button>
                    <div class="gdoc-menu-sep"></div>
                    <button type="button" class="gdoc-menu-item" data-menu-act="toggle-rulers"><span>📏 Afficher / masquer les règles cm</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="toggle-grid"><span>⊞ Afficher / masquer la grille mm</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="toggle-left"><span>◧ Panneau Pages (gauche)</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="toggle-right"><span>◨ Panneau Inspecteur Pro (droite)</span></button>
                  </div>
                </div>
                <div class="gdoc-menu">
                  <button type="button" class="gdoc-menu-trigger">Insertion</button>
                  <div class="gdoc-menu-dropdown">
                    <button type="button" class="gdoc-menu-item" data-menu-act="mode-text"><span>T Zone de texte</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="mode-edit-text"><span>✏ Modifier un texte existant</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="insert-table"><span>▦ Tableau éditable (3×4)</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="insert-chart"><span>📊 Graphique (Barres / Courbe / Camembert)</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="insert-date"><span>📅 Date du jour</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="mode-sig"><span>✍ Signature manuscrite</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="paraphe-all"><span>✒️ Paraphe sur toutes les pages</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="mode-image"><span>🖼 Image / Logo</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="mode-stamp"><span>🏷 Tampon dynamique</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="mode-link"><span>🔗 Lien hypertexte cliquable</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="mode-note"><span>📝 Note / Commentaire</span></button>
                    <div class="gdoc-menu-sep"></div>
                    <button type="button" class="gdoc-menu-item" data-menu-act="add-page-blank"><span>📄 Ajouter page blanche</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="add-page-lined"><span>📃 Ajouter page lignée</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="add-page-grid"><span>⊞ Ajouter page quadrillée</span></button>
                  </div>
                </div>
                <div class="gdoc-menu">
                  <button type="button" class="gdoc-menu-trigger">Format</button>
                  <div class="gdoc-menu-dropdown">
                    <button type="button" class="gdoc-menu-item" data-menu-act="fmt-bold"><span><strong>G</strong> Gras</span><kbd>Ctrl+B</kbd></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="fmt-italic"><span><em>I</em> Italique</span><kbd>Ctrl+I</kbd></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="fmt-underline"><span><u>S</u> Souligné</span><kbd>Ctrl+U</kbd></button>
                    <div class="gdoc-menu-sep"></div>
                    <button type="button" class="gdoc-menu-item" data-menu-act="align-left"><span>⫷ Aligner à gauche</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="align-center"><span>⫹ Centrer le texte</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="align-right"><span>⫸ Aligner à droite</span></button>
                    <div class="gdoc-menu-sep"></div>
                    <button type="button" class="gdoc-menu-item" data-menu-act="center-h"><span>⇔ Centrer l’élément sur la page</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="rotate-page"><span>↻ Pivoter cette page (+90°)</span></button>
                  </div>
                </div>
                <div class="gdoc-menu">
                  <button type="button" class="gdoc-menu-trigger">Outils Pro</button>
                  <div class="gdoc-menu-dropdown">
                    <button type="button" class="gdoc-menu-item" data-menu-act="tab-pro-ocr"><span>🔍 OCR Local (Scan → Texte)</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="tab-pro"><span>✂ Fractionner / Extraire pages</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="tab-pro"><span>⚖ Comparer avec une v2 (Diff PDF)</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="tab-doc"><span>🔢 En-têtes, Pieds &amp; Numérotation Bates</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="tab-doc"><span>📎 Pièces jointes &amp; Recadrage CropBox</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="tab-pro"><span>🩺 Contrôle Preflight &amp; Prépresse</span></button>
                  </div>
                </div>
                <div class="gdoc-menu">
                  <button type="button" class="gdoc-menu-trigger">Sécurité</button>
                  <div class="gdoc-menu-dropdown">
                    <button type="button" class="gdoc-menu-item" data-menu-act="tab-sec"><span>■ Biffure permanente par mot-clé</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="redact-emails"><span>📧 Biffer tous les e-mails</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="redact-phones"><span>📞 Biffer tous les téléphones</span></button>
                    <div class="gdoc-menu-sep"></div>
                    <button type="button" class="gdoc-menu-item" data-menu-act="tab-doc"><span>💧 Ajouter un filigrane global</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="sanitize"><span>🧹 Purger toutes les métadonnées (Sanitize)</span></button>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div class="gdoc-header-actions">
            <button type="button" class="btn btn-sm" id="psOpenNewBtn" title="Ouvrir un autre PDF">📂 Ouvrir</button>
            <label class="btn btn-sm" style="cursor:pointer;" title="Insérer des PDF, images ou fichiers texte">
              + Insérer
              <input type="file" id="psAppendPdfInput" accept="application/pdf,image/*,.txt" multiple style="display:none;" />
            </label>
            <button type="button" class="btn btn-sm" id="psPastePageBtn" title="Coller une image ou du texte du presse-papiers comme nouvelle page">📋 Coller</button>
            <button type="button" class="btn btn-sm" id="psPrintBtn" title="Imprimer le document (Ctrl+P)">🖨 Imprimer</button>
            <button type="button" class="btn btn-sm" id="psFullscreenBtn" title="Mode Plein écran façon Google Docs">⛶ Plein écran</button>
            <button type="button" class="btn btn-sm btn-primary" id="psExportPdfBtn">⬇ Exporter</button>
          </div>
        </div>

        <!-- GOOGLE DOCS PILL FORMATTING TOOLBAR -->
        <div class="gdoc-toolbar">
          <button type="button" class="gdoc-tbtn" id="psUndoBtn" title="Annuler (Ctrl+Z)" disabled>↶</button>
          <button type="button" class="gdoc-tbtn" id="psRedoBtn" title="Rétablir (Ctrl+Y)" disabled>↷</button>
          <span class="pdf-toolbar-sep"></span>
          <button type="button" class="gdoc-tbtn" id="psZoomOut" title="Dézoomer">−</button>
          <span id="psZoomLabel" style="font-family:var(--font-mono); font-size:0.76rem; min-width:40px; text-align:center; font-weight:700;">100%</span>
          <button type="button" class="gdoc-tbtn" id="psZoomIn" title="Zoomer">+</button>
          <button type="button" class="gdoc-tbtn" id="psZoomFitBtn" title="Ajuster à la largeur">↔</button>
          <span class="pdf-toolbar-sep"></span>
          <select id="psTopFont" class="select" title="Police" style="width:auto;max-width:142px;padding:4px 7px;font-size:0.76rem;">
            <option value='"Inter", "Segoe UI", sans-serif'>Inter / Sans</option>
            <option value='Arial, Helvetica, sans-serif'>Arial / Helvetica</option>
            <option value='Georgia, "Times New Roman", serif'>Georgia / Serif</option>
            <option value='"Times New Roman", Times, serif'>Times New Roman</option>
            <option value='"JetBrains Mono", Consolas, monospace'>JetBrains Mono</option>
            <option value='"Segoe Script", "Brush Script MT", cursive'>Cursive / Manuscrit</option>
          </select>
          <div class="gdoc-size-stepper" title="Taille du texte">
            <button type="button" id="psSizeDecBtn">−</button>
            <span id="psTopSizeVal">18</span>
            <button type="button" id="psSizeIncBtn">+</button>
          </div>
          <span class="pdf-toolbar-sep"></span>
          <button type="button" class="gdoc-tbtn" id="psTopBoldBtn" title="Gras (Ctrl+B)"><strong>G</strong></button>
          <button type="button" class="gdoc-tbtn" id="psTopItalicBtn" title="Italique (Ctrl+I)"><em>I</em></button>
          <button type="button" class="gdoc-tbtn" id="psTopUnderlineBtn" title="Souligné (Ctrl+U)"><u>S</u></button>
          <button type="button" class="gdoc-tbtn" id="psTopTextBgBtn" title="Fond blanc opaque sous le texte">▭</button>
          <input type="color" id="psTopColor" value="#111827" style="width:24px;height:24px;border:1px solid var(--border);border-radius:6px;background:none;cursor:pointer;padding:1px;" title="Couleur du texte / tracé" />
          <span class="pdf-toolbar-sep"></span>
          <button type="button" class="gdoc-tbtn active" data-talign="left" title="Aligner à gauche">⫷</button>
          <button type="button" class="gdoc-tbtn" data-talign="center" title="Centrer">⫹</button>
          <button type="button" class="gdoc-tbtn" data-talign="right" title="Aligner à droite">⫸</button>
          <span class="pdf-toolbar-sep"></span>
          <button type="button" class="gdoc-tbtn" id="psGridToggleBtn" title="Afficher / masquer la grille & repères mm">⊞ Grille</button>
          <div class="search-bar-inline" style="margin-left:auto;">
            <input class="input" id="psSearchInput" placeholder="Rechercher texte…" style="max-width:138px;padding:4px 8px;font-size:0.76rem;" />
            <button type="button" class="gdoc-tbtn" id="psSearchBtn" title="Rechercher">🔍</button>
            <span id="psSearchCount" style="font-family:var(--font-mono); font-size:0.72rem; color:var(--text-muted);"></span>
          </div>
          <select id="psPageFormat" class="select" title="Format de page PDF" style="width:auto;padding:4px 7px;font-size:0.76rem;">
            <option value="orig">Format d’origine</option>
            <option value="a4">A4 Portrait</option>
            <option value="a4-land">A4 Paysage</option>
            <option value="letter">US Letter</option>
            <option value="a3">A3 Portrait</option>
            <option value="a5">A5 Portrait</option>
          </select>
          <select id="psExportFormat" class="select" title="Format d’exportation" style="width:auto;padding:4px 7px;font-size:0.76rem;">
            <option value="pdf">PDF (.pdf)</option>
            <option value="docx">Word natif (.docx)</option>
            <option value="xlsx">Excel natif (.xlsx)</option>
            <option value="pptx">PowerPoint (.pptx)</option>
            <option value="csv">Tableur CSV (.csv)</option>
            <option value="html">Page Web (.html)</option>
            <option value="rtf">Texte enrichi (.rtf)</option>
            <option value="txt">Texte brut (.txt)</option>
            <option value="zip-png">Toutes pages (.zip PNG)</option>
            <option value="extract-images">Images intégrées (.zip)</option>
            <option value="png">Page en PNG HD</option>
            <option value="jpg">Page en JPEG</option>
            <option value="webp">Page en WebP</option>
          </select>
        </div>

        <!-- ADOBE PRO TOOLS BAR -->
        <div class="studio-tools-bar" id="psToolsBar">
          <button type="button" class="pdf-tool-btn active" data-mode="select" title="Sélectionner, déplacer, redimensionner">✥ Sélection</button>
          <button type="button" class="pdf-tool-btn" data-mode="edit-text" title="Cliquez sur un texte existant du PDF pour le remplacer">✏ Modifier texte</button>
          <button type="button" class="pdf-tool-btn" data-mode="text" title="Cliquez sur la page pour écrire ou utilisez + Zone de texte">T Texte</button>
          <button type="button" class="pdf-tool-btn" id="psQuickTextBoxBtn" title="Ajouter tout de suite une zone de texte au centre de la page">+ Zone texte</button>
          <button type="button" class="pdf-tool-btn" data-mode="table" title="Insérer un tableau éditable (colonnes × lignes)">▦ Tableau</button>
          <button type="button" class="pdf-tool-btn" id="psInsertChartBtn" title="Créer un graphique (Barres, Courbe, Camembert) sur le PDF">📊 Graphique</button>
          <button type="button" class="pdf-tool-btn" data-mode="sig" title="Signer à la main, taper ou importer">✍ Signature</button>
          <button type="button" class="pdf-tool-btn" id="psParapheAllBtn" title="Poser vos initiales / paraphe en bas de toutes les pages">✒️ Paraphe</button>
          <button type="button" class="pdf-tool-btn" id="psInsertDateBtn" title="Insérer la date du jour sur la page">📅 Date</button>
          <button type="button" class="pdf-tool-btn" data-mode="image" title="Insérer une image ou un logo">🖼 Image</button>
          <button type="button" class="pdf-tool-btn" data-mode="stamp" title="Tampon pro avec date et heure">🏷 Tampon</button>
          <button type="button" class="pdf-tool-btn" data-mode="check" title="Case cochée ✓">✓ Coche</button>
          <button type="button" class="pdf-tool-btn" data-mode="whiteout" title="Correcteur blanc">▭ Correcteur</button>
          <button type="button" class="pdf-tool-btn" data-mode="blackout" title="Biffure noire définitive">■ Biffer</button>
          <button type="button" class="pdf-tool-btn" data-mode="highlight" title="Surligner">🖍 Surligner</button>
          <button type="button" class="pdf-tool-btn" data-mode="shape" title="Rectangle, cercle, flèche, ligne">▢ Forme</button>
          <button type="button" class="pdf-tool-btn" data-mode="draw" title="Stylo à main levée">✎ Stylo</button>
          <button type="button" class="pdf-tool-btn" data-mode="note" title="Note / Commentaire">📝 Note</button>
          <button type="button" class="pdf-tool-btn" data-mode="link" title="Dessiner un lien hypertexte cliquable (URL) dans le PDF">🔗 Lien</button>
          <button type="button" class="pdf-tool-btn" data-mode="measure" title="Mesurer une distance en mm / cm / pouces sur le document">📏 Mesure</button>
          <button type="button" class="pdf-tool-btn" data-mode="form-text" title="Créer un vrai champ texte interactif AcroForm remplissable">⌨ Champ Form.</button>
          <button type="button" class="pdf-tool-btn" data-mode="form-check" title="Créer une vraie case à cocher interactive AcroForm">☑ Case Form.</button>
          <input type="file" id="psInsertImgInput" accept="image/*" style="display:none;" />
        </div>

        <!-- SIGNATURE DRAWER (collapsible) -->
        <div class="sig-drawer" id="psSigDrawer" style="display:none;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px; flex-wrap:wrap; gap:8px;">
            <div class="tabs" style="margin-bottom:0;">
              <button type="button" class="tab-btn active" data-stab="draw">Dessiner</button>
              <button type="button" class="tab-btn" data-stab="type">Taper</button>
              <button type="button" class="tab-btn" data-stab="upload">Importer PNG</button>
            </div>
            <div style="display:flex; gap:8px;">
              <button type="button" class="btn btn-sm" id="psSigClear">Effacer</button>
              <button type="button" class="btn btn-sm btn-primary" id="psSigApply">Valider & Placer</button>
              <button type="button" class="btn btn-sm" id="psSigClose">✕</button>
            </div>
          </div>
          <div id="psSigDrawPane">
            <canvas id="psSigPad" class="sig-pad-canvas" width="920" height="280"></canvas>
          </div>
          <div id="psSigTypePane" style="display:none;">
            <input class="input" id="psSigTypeInput" placeholder="Tapez votre nom complet…" value="Camille Martin" style="max-width:340px; margin-bottom:10px;" />
            <canvas id="psSigTypePreview" class="sig-pad-canvas" width="920" height="220"></canvas>
          </div>
          <div id="psSigUploadPane" style="display:none;">
            <input type="file" id="psSigFileInput" accept="image/*" class="input" style="max-width:340px;" />
          </div>
        </div>

        <!-- MOBILE PANE SWITCHER -->
        <div class="studio-mobile-tabs" id="psMobileTabs">
          <button type="button" class="tab-btn active" data-mpane="editor">📄 Éditeur</button>
          <button type="button" class="tab-btn" data-mpane="pages">📑 Pages</button>
          <button type="button" class="tab-btn" data-mpane="props">⚙ Pro / Options</button>
        </div>

        <!-- 3-PANE STUDIO BODY -->
        <div class="studio-body" id="psStudioBody" data-mobile-pane="editor">
          <!-- LEFT: PAGE THUMBNAILS -->
          <aside class="studio-thumbs">
            <div class="studio-thumbs-head">
              <span id="psPagesCount">Pages (1)</span>
              <div style="display:flex;gap:4px;align-items:center;">
                <select id="psNewPageStyle" class="select" title="Type de page à ajouter" style="padding:2px 4px;font-size:0.68rem;width:auto;">
                  <option value="blank">Blanche</option>
                  <option value="lined">Lignée</option>
                  <option value="grid">Quadrillée</option>
                  <option value="dots">Points</option>
                </select>
                <button type="button" class="thumb-mini-btn" id="psAddBlankPage" title="Ajouter une nouvelle page">+</button>
              </div>
            </div>
            <div id="psThumbsList" style="display:flex; flex-direction:column; gap:10px;"></div>
          </aside>

          <!-- CENTER: MAIN VIEWPORT WITH GOOGLE DOCS RULERS -->
          <div class="studio-viewport" id="psViewport">
            <div class="gdoc-stage-shell">
              <div class="gdoc-ruler-h-wrap" id="psRulerHWrap">
                <div class="gdoc-ruler-corner" title="Règles en cm"></div>
                <canvas id="psRulerH" class="gdoc-ruler-h" height="20"></canvas>
              </div>
              <div class="gdoc-canvas-row">
                <canvas id="psRulerV" class="gdoc-ruler-v" width="20"></canvas>
                <div class="pdf-canvas-wrap" id="psCanvasWrap">
                  <canvas id="psBaseCanvas"></canvas>
                  <canvas id="psOverlayCanvas" class="overlay-canvas"></canvas>
                </div>
              </div>
            </div>
          </div>

          <!-- RIGHT: ADOBE PRO 4-TAB INSPECTOR -->
          <aside class="studio-inspector">
            <div class="tabs" style="margin-bottom:2px; width:100%; display:grid; grid-template-columns:repeat(4,1fr); gap:2px;">
              <button type="button" class="tab-btn active" data-itab="props" style="padding:6px 2px;font-size:0.74rem;">Style</button>
              <button type="button" class="tab-btn" data-itab="doc" style="padding:6px 2px;font-size:0.74rem;">Mise en p.</button>
              <button type="button" class="tab-btn" data-itab="sec" style="padding:6px 2px;font-size:0.74rem;">Sécurité</button>
              <button type="button" class="tab-btn" data-itab="pro" style="padding:6px 2px;font-size:0.74rem;">Pro</button>
            </div>

            <!-- TAB 1: PROPERTIES -->
            <div id="psInspectorProps" style="display:flex; flex-direction:column; gap:14px;">
              <div class="inspector-section" id="psHintBox">
                <div class="inspector-title">Outil actif</div>
                <div id="psToolHint" style="font-size:0.82rem; color:var(--text-muted);">
                  Cliquez sur un élément pour le déplacer ou le redimensionner. Double-cliquez un texte ou tableau pour le modifier.
                </div>
              </div>

              <div class="inspector-section">
                <div class="inspector-title">Style &amp; Couleur</div>
                <div style="display:flex; gap:7px; align-items:center; flex-wrap:wrap;">
                  <button type="button" class="color-swatch active" data-color="#111827" style="background:#111827;" title="Noir"></button>
                  <button type="button" class="color-swatch" data-color="#1d4ed8" style="background:#1d4ed8;" title="Bleu"></button>
                  <button type="button" class="color-swatch" data-color="#dc2626" style="background:#dc2626;" title="Rouge"></button>
                  <button type="button" class="color-swatch" data-color="#059669" style="background:#059669;" title="Vert"></button>
                  <button type="button" class="color-swatch" data-color="#ea580c" style="background:#ea580c;" title="Orange"></button>
                  <input type="color" id="psCustomColor" value="#111827" style="width:26px; height:26px; border:none; background:none; cursor:pointer;" title="Couleur personnalisée" />
                </div>

                <div class="field">
                  <label>Police</label>
                  <select class="select" id="psFontFamily" style="padding:7px 10px; font-size:0.84rem;">
                    <option value='"Inter", "Segoe UI", sans-serif'>Inter / Sans-Serif</option>
                    <option value='Arial, Helvetica, sans-serif'>Arial / Helvetica</option>
                    <option value='Georgia, "Times New Roman", serif'>Georgia / Serif</option>
                    <option value='"Times New Roman", Times, serif'>Times New Roman</option>
                    <option value='"JetBrains Mono", Consolas, monospace'>JetBrains Mono (Code)</option>
                    <option value='"Segoe Script", "Brush Script MT", cursive'>Cursive / Manuscrit</option>
                  </select>
                </div>

                <div style="display:flex; gap:5px;">
                  <button type="button" class="btn btn-sm" id="psBoldBtn" style="flex:1;" title="Gras"><strong>G</strong></button>
                  <button type="button" class="btn btn-sm" id="psItalicBtn" style="flex:1;" title="Italique"><em>I</em></button>
                  <button type="button" class="btn btn-sm" id="psUnderlineBtn" style="flex:1;" title="Souligné"><u>S</u></button>
                  <button type="button" class="btn btn-sm" id="psTextBgBtn" style="flex:1;" title="Fond blanc opaque sous le texte">Fond</button>
                </div>

                <div style="display:flex; gap:5px;">
                  <button type="button" class="btn btn-sm btn-primary" data-align="left" style="flex:1;" title="Aligner à gauche">⫷</button>
                  <button type="button" class="btn btn-sm" data-align="center" style="flex:1;" title="Centrer">⫹</button>
                  <button type="button" class="btn btn-sm" data-align="right" style="flex:1;" title="Aligner à droite">⫸</button>
                </div>

                <div class="field">
                  <label>Taille / Épaisseur <span class="val" id="psSizeVal">18</span></label>
                  <input type="range" id="psSize" min="8" max="64" value="18" />
                </div>

                <div class="field">
                  <label>Opacité <span class="val" id="psOpacityVal">100%</span></label>
                  <input type="range" id="psOpacity" min="15" max="100" value="100" />
                </div>

                <div class="field">
                  <label>Rotation élément <span class="val" id="psItemRotVal">0°</span></label>
                  <input type="range" id="psItemRot" min="-180" max="180" step="1" value="0" />
                </div>

                <div class="field">
                  <label>Échelle Règle (plans / mesures)</label>
                  <select class="select" id="psMeasureScale" style="padding:6px 8px; font-size:0.8rem;">
                    <option value="1">1:1 (mm réels page)</option>
                    <option value="10">1:10 (cm)</option>
                    <option value="50">1:50 (plan archi)</option>
                    <option value="100">1:100 (mètres)</option>
                  </select>
                </div>
              </div>

              <div class="inspector-section" id="psShapeOpts" style="display:none;">
                <div class="inspector-title">Type de forme</div>
                <select class="select" id="psShapeKind" style="padding:7px 10px; font-size:0.84rem;">
                  <option value="rect">Rectangle</option>
                  <option value="ellipse">Cercle / Ellipse</option>
                  <option value="arrow">Flèche</option>
                  <option value="line">Ligne droite</option>
                </select>
                <label style="display:flex; align-items:center; justify-content:space-between; font-size:0.82rem; color:var(--text-muted);">
                  <span>Remplir la forme</span>
                  <input type="checkbox" id="psShapeFill" />
                </label>
              </div>

              <div class="inspector-section" id="psHighlightOpts" style="display:none;">
                <div class="inspector-title">Couleur surligneur</div>
                <div style="display:flex; gap:8px;">
                  ${HIGHLIGHT_COLORS.map((c, i) => `<button type="button" class="color-swatch ${i === 0 ? 'active' : ''}" data-hl="${c.value}" style="background:${c.hex};" title="${c.name}"></button>`).join('')}
                </div>
              </div>

              <div class="inspector-section" id="psStampOpts" style="display:none;">
                <div class="inspector-title">Tampons Dynamiques</div>
                <input class="input" id="psStampAuthor" placeholder="Nom sur tampon (optionnel)" style="padding:6px 8px;font-size:0.8rem;margin-bottom:6px;" />
                <div class="stamp-grid" id="psStampGrid">
                  ${STAMPS.map((s, i) => `<button type="button" class="stamp-btn ${i === 0 ? 'active' : ''}" data-stamp="${s.label}" data-scolor="${s.color}">${s.label}</button>`).join('')}
                </div>
              </div>

              <div class="inspector-section" id="psSelectedActions" style="display:none;">
                <div class="inspector-title">Élément sélectionné</div>
                <div style="display:grid; grid-template-columns:1fr 1fr; gap:6px;">
                  <button type="button" class="btn btn-sm" id="psBringFrontBtn" title="Mettre au premier plan">⬆ Devant</button>
                  <button type="button" class="btn btn-sm" id="psSendBackBtn" title="Mettre à l’arrière-plan">⬇ Derrière</button>
                  <button type="button" class="btn btn-sm" id="psCenterHBtn" title="Centrer horizontalement">⇔ Centrer H</button>
                  <button type="button" class="btn btn-sm" id="psCenterVBtn" title="Centrer verticalement">⇕ Centrer V</button>
                  <button type="button" class="btn btn-sm" id="psDupItemBtn">⧉ Dupliquer</button>
                  <button type="button" class="btn btn-sm btn-danger" id="psDelItemBtn">🗑 Supprimer</button>
                </div>
                <button type="button" class="btn btn-sm btn-primary" id="psEditTableBtn" style="display:none;margin-top:4px;">▦ Éditer les cellules du tableau</button>
              </div>
            </div>

            <!-- TAB 2: DOCUMENT, HEADERS, BATES, CROPBOX & ATTACHMENTS -->
            <div id="psInspectorDoc" style="display:none; flex-direction:column; gap:12px;">
              <div class="inspector-section">
                <div class="inspector-title">En-tête, Pied de page &amp; Numéros</div>
                <select class="select" id="psPageNumbers" style="padding:6px 8px; font-size:0.82rem;">
                  <option value="none">Numérotation : Aucune</option>
                  <option value="br">Bas droite (Page 1 / N)</option>
                  <option value="bc">Bas centré (Page 1 / N)</option>
                  <option value="tr">Haut droite (Page 1 / N)</option>
                </select>
                <input class="input" id="psHeaderTxt" placeholder="En-tête (ex: Confidentiel • {date})" style="padding:6px 8px; font-size:0.8rem;" />
                <input class="input" id="psFooterTxt" placeholder="Pied de page (ex: {page}/{total})" style="padding:6px 8px; font-size:0.8rem;" />
              </div>

              <div class="inspector-section">
                <div class="inspector-title">Numérotation Bates (Juridique)</div>
                <div style="display:grid;grid-template-columns:1fr 74px;gap:6px;">
                  <input class="input" id="psBatesPrefix" placeholder="Préfixe (ex: EX-)" style="padding:6px 8px; font-size:0.8rem;" />
                  <input class="input" id="psBatesStart" type="number" min="1" value="1" title="Numéro de départ" style="padding:6px 8px; font-size:0.8rem;" />
                </div>
              </div>

              <div class="inspector-section">
                <div class="inspector-title">Filigrane global</div>
                <input class="input" id="psGlobalWm" placeholder="Ex: CONFIDENTIEL (optionnel)" style="padding:6px 8px; font-size:0.82rem;" />
              </div>

              <div class="inspector-section">
                <div class="inspector-title">Recadrer marges (CropBox mm)</div>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
                  <input class="input" id="psCropTop" type="number" min="0" max="80" value="0" placeholder="Haut mm" title="Rogner Haut (mm)" style="padding:5px 7px;font-size:0.78rem;" />
                  <input class="input" id="psCropBottom" type="number" min="0" max="80" value="0" placeholder="Bas mm" title="Rogner Bas (mm)" style="padding:5px 7px;font-size:0.78rem;" />
                  <input class="input" id="psCropLeft" type="number" min="0" max="80" value="0" placeholder="Gauche mm" title="Rogner Gauche (mm)" style="padding:5px 7px;font-size:0.78rem;" />
                  <input class="input" id="psCropRight" type="number" min="0" max="80" value="0" placeholder="Droite mm" title="Rogner Droite (mm)" style="padding:5px 7px;font-size:0.78rem;" />
                </div>
              </div>

              <div class="inspector-section">
                <div class="inspector-title">Pièces jointes intégrées au PDF</div>
                <label class="btn btn-sm" style="cursor:pointer;text-align:center;">
                  📎 Joindre un fichier (ZIP, Excel, etc.)
                  <input type="file" id="psAttachInput" multiple style="display:none;" />
                </label>
                <div id="psAttachList" style="font-size:0.76rem;color:var(--text-muted);display:flex;flex-direction:column;gap:4px;"></div>
              </div>

              <div class="inspector-section">
                <div class="inspector-title">Métadonnées PDF</div>
                <input class="input" id="psMetaTitle" placeholder="Titre du document" style="padding:6px 8px; font-size:0.8rem;" />
                <input class="input" id="psMetaAuthor" placeholder="Auteur" style="padding:6px 8px; font-size:0.8rem;" />
                <input class="input" id="psMetaSubject" placeholder="Sujet / Mots-clés" style="padding:6px 8px; font-size:0.8rem;" />
              </div>

              <div class="inspector-section" id="psFormsSection" style="display:none;">
                <div class="inspector-title">Champs formulaire détectés</div>
                <div id="psFormsList" style="display:flex; flex-direction:column; gap:8px;"></div>
              </div>
            </div>

            <!-- TAB 3: SECURITY, PERMANENT REDACTION & SANITIZE -->
            <div id="psInspectorSec" style="display:none; flex-direction:column; gap:12px;">
              <div class="inspector-section">
                <div class="inspector-title">Biffure Permanente par Mot-Clé</div>
                <input class="input" id="psRedactQuery" placeholder="Mot ou motif à biffer partout…" style="padding:6px 8px; font-size:0.8rem;" />
                <div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:4px;">
                  <button type="button" class="btn btn-sm" id="psRedactWordBtn" style="flex:1;">■ Biffer ce mot</button>
                  <button type="button" class="btn btn-sm" id="psRedactEmailsBtn" title="Biffer tous les e-mails détectés">📧 E-mails</button>
                  <button type="button" class="btn btn-sm" id="psRedactPhonesBtn" title="Biffer les numéros de téléphone">📞 Tél.</button>
                </div>
                <label style="display:flex;align-items:center;gap:7px;font-size:0.78rem;color:var(--text-muted);margin-top:6px;cursor:pointer;">
                  <input type="checkbox" id="psFlattenRedacted" checked />
                  <span>Détruire physiquement le texte sous les zones biffées (aplatissement 200 DPI)</span>
                </label>
              </div>

              <div class="inspector-section">
                <div class="inspector-title">Assainissement (Sanitize)</div>
                <p style="font-size:0.76rem;color:var(--text-muted);margin:0;">Purge auteur, logiciel, dates, sujet et métadonnées cachées avant partage externe.</p>
                <button type="button" class="btn btn-sm btn-danger" id="psSanitizeBtn">🧹 Purger toutes les métadonnées</button>
              </div>
            </div>

            <!-- TAB 4: PRO TOOLS (OCR, SPLIT, COMPARE, COMMENTS, PREFLIGHT, PREPRESS) -->
            <div id="psInspectorPro" style="display:none; flex-direction:column; gap:12px;">
              <div class="inspector-section">
                <div class="inspector-title">OCR Local (Scan → Texte)</div>
                <button type="button" class="btn btn-sm btn-primary" id="psOcrPageBtn">🔍 Lancer OCR sur cette page</button>
                <textarea class="textarea" id="psOcrOut" rows="3" placeholder="Le texte reconnu du scan apparaîtra ici…" style="display:none;font-size:0.78rem;margin-top:6px;"></textarea>
              </div>

              <div class="inspector-section">
                <div class="inspector-title">Extraire / Fractionner pages</div>
                <div style="display:flex;gap:6px;">
                  <input class="input" id="psSplitRange" placeholder="Ex: 1-3, 5" style="padding:6px 8px;font-size:0.8rem;flex:1;" />
                  <button type="button" class="btn btn-sm" id="psSplitBtn">✂ Extraire</button>
                </div>
              </div>

              <div class="inspector-section">
                <div class="inspector-title">Comparer avec une v2 (Diff PDF)</div>
                <label class="btn btn-sm" style="cursor:pointer;text-align:center;">
                  ⚖ Choisir le PDF v2 à comparer
                  <input type="file" id="psComparePdfInput" accept="application/pdf" style="display:none;" />
                </label>
                <div id="psCompareOut" style="font-size:0.76rem;max-height:140px;overflow:auto;display:none;background:var(--bg-soft);padding:8px;border-radius:8px;"></div>
              </div>

              <div class="inspector-section">
                <div class="inspector-title">Prépresse, Optimisation &amp; Preflight</div>
                <select class="select" id="psOptimizeMode" style="padding:6px 8px;font-size:0.8rem;">
                  <option value="vector">Qualité Vectorielle native</option>
                  <option value="web150">Optimisé Web (150 DPI)</option>
                  <option value="mail100">Ultra-léger E-mail (100 DPI)</option>
                  <option value="gray">Imprimante Niveaux de gris</option>
                  <option value="scan-enhance">Amélioration Scan (Contraste + Blanc)</option>
                </select>
                <label style="display:flex;align-items:center;gap:7px;font-size:0.78rem;color:var(--text-muted);cursor:pointer;">
                  <input type="checkbox" id="psCropMarks" />
                  <span>Ajouter traits de coupe imprimerie (Crop Marks)</span>
                </label>
                <button type="button" class="btn btn-sm" id="psPreflightBtn">🩺 Contrôle en amont (Preflight)</button>
                <div id="psPreflightOut" style="font-size:0.75rem;color:var(--text-muted);display:none;background:var(--bg-soft);padding:8px;border-radius:8px;white-space:pre-line;"></div>
              </div>

              <div class="inspector-section">
                <div class="inspector-title">Commentaires &amp; Annotations</div>
                <div id="psCommentsList" style="font-size:0.76rem;color:var(--text-muted);max-height:110px;overflow:auto;">Aucune annotation.</div>
                <button type="button" class="btn btn-sm" id="psExportCommentsBtn">📋 Exporter récapitulatif (.TXT)</button>
              </div>
            </div>
          </aside>
        </div>

        <!-- GOOGLE DOCS / ACROBAT STATUS BAR -->
        <div class="gdoc-statusbar" id="psStatusBar">
          <div class="gdoc-status-group">
            <button type="button" class="thumb-mini-btn" id="psPrevPageBtn" title="Page précédente">◀</button>
            <strong id="psStatusPage" style="font-family:var(--font-mono);color:var(--text);">Page 1 / 1</strong>
            <button type="button" class="thumb-mini-btn" id="psNextPageBtn" title="Page suivante">▶</button>
            <span class="pdf-toolbar-sep"></span>
            <span id="psStatusDims" style="font-family:var(--font-mono);">210 × 297 mm</span>
            <span class="pdf-toolbar-sep"></span>
            <span id="psStatusItems">0 élément(s)</span>
          </div>
          <div class="gdoc-status-group">
            <button type="button" class="gdoc-tbtn" id="psToggleLeftBtn" title="Afficher / masquer le panneau Pages">◧</button>
            <button type="button" class="gdoc-tbtn" id="psToggleRightBtn" title="Afficher / masquer l’Inspecteur Pro">◨</button>
            <span style="color:#10b981;font-weight:600;">🛡️ 100 % Local • 0 o envoyé</span>
          </div>
        </div>
      </div>
    `;

    // =======================================================================
    // STUDIO STATE
    // =======================================================================
    // Each source PDF loaded is stored in sources[] so merging multiple PDFs works seamlessly!
    let sources = []; // [{ bytes: Uint8Array, pdfJsDoc }]
    let pages = []; // [{ id, sourceIdx, origIndex, extraRot, blankA4, pageStyle, items: [], undoStack: [], redoStack: [] }]
    let activePageIdx = 0;
    let zoom = 1.0;
    let baseName = 'document';

    let mode = 'select';
    let styleState = {
      color: '#111827',
      fontFamily: '"Inter", "Segoe UI", sans-serif',
      bold: false,
      italic: false,
      underline: false,
      align: 'left',
      rotDeg: 0,
      textBg: false,
      size: 18,
      opacity: 1,
      shapeKind: 'rect',
      shapeFill: false,
      highlightColor: HIGHLIGHT_COLORS[0].value,
      stampLabel: STAMPS[0].label,
      stampColor: STAMPS[0].color
    };

    let selectedId = null;
    let savedSigImg = null;
    let savedSigRatio = 3;
    let pendingInsertImg = null;
    let currentPageTextBoxes = []; // [{ str, x, y, w, h, fontSizeNorm }]
    let searchMatches = []; // [{ pageIdx, boxes: [...] }]
    let activeSearchIdx = -1;
    let showGrid = false;
    let showRulers = true;
    let attachments = []; // [{ id, name, type, bytes }]
    let sanitized = false;
    let currentPagePt = { w: 595.28, h: 841.89 };

    const MM_PER_PT = 0.35277778;
    const PT_PER_MM = 2.83464567;

    const baseCanvas = $('#psBaseCanvas', root);
    const baseCtx = baseCanvas.getContext('2d');
    const overlayCanvas = $('#psOverlayCanvas', root);
    const overlayCtx = overlayCanvas.getContext('2d');
    const canvasWrap = $('#psCanvasWrap', root);

    // Load previously saved signature if any
    const cachedSig = localStorage.getItem(SIG_STORAGE_KEY);
    if (cachedSig) {
      loadImg(cachedSig).then((img) => {
        savedSigImg = img;
        savedSigRatio = img.naturalWidth / Math.max(1, img.naturalHeight);
      }).catch(() => {});
    }

    function curPage() {
      if (!pages.length) return null;
      activePageIdx = Math.max(0, Math.min(activePageIdx, pages.length - 1));
      return pages[activePageIdx];
    }

    function pushUndo(p) {
      p.undoStack.push(cloneItems(p.items));
      if (p.undoStack.length > 35) p.undoStack.shift();
      p.redoStack = [];
      updateUndoRedoUI();
    }

    function updateUndoRedoUI() {
      const p = curPage();
      $('#psUndoBtn', root).disabled = !p || p.undoStack.length === 0;
      $('#psRedoBtn', root).disabled = !p || p.redoStack.length === 0;
    }

    // =======================================================================
    // ANNOTATION RENDERER (USED FOR BOTH LIVE PREVIEW & 2X HD PDF EXPORT)
    // =======================================================================
    function getItemBounds(it, w, h, ctx) {
      if (it.type === 'text') {
        const px = Math.max(10, Math.round(it.sizeNorm * w));
        ctx.save();
        ctx.font = `${it.italic ? 'italic ' : ''}${it.bold ? '700 ' : '500 '}${px}px ${it.fontFamily || '"Inter", sans-serif'}`;
        const lines = (it.text || '').split('\n');
        let maxW = 40;
        for (const l of lines) maxW = Math.max(maxW, ctx.measureText(l).width);
        ctx.restore();
        const pad = 4;
        return { x: it.x * w - pad, y: it.y * h - pad, w: maxW + pad * 2, h: lines.length * px * 1.25 + pad * 2 };
      }
      if (it.type === 'check') {
        const px = Math.max(14, Math.round(it.sizeNorm * w));
        return { x: it.x * w - px * 0.6, y: it.y * h - px * 0.6, w: px * 1.2, h: px * 1.2 };
      }
      if (it.type === 'draw' && it.points?.length) {
        let minX = 1, minY = 1, maxX = 0, maxY = 0;
        for (const p of it.points) {
          if (p.x < minX) minX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.x > maxX) maxX = p.x;
          if (p.y > maxY) maxY = p.y;
        }
        return { x: minX * w - 6, y: minY * h - 6, w: (maxX - minX) * w + 12, h: (maxY - minY) * h + 12 };
      }
      const x = Math.min(it.x, it.x + (it.w || 0)) * w;
      const y = Math.min(it.y, it.y + (it.h || 0)) * h;
      const bw = Math.max(14, Math.abs(it.w || 0.1) * w);
      const bh = Math.max(14, Math.abs(it.h || 0.05) * h);
      return { x, y, w: bw, h: bh };
    }

    function formatMeasureLabel(it, pagePt) {
      const pw = (pagePt && pagePt.w) || currentPagePt.w || 595.28;
      const ph = (pagePt && pagePt.h) || currentPagePt.h || 841.89;
      const dxPt = (it.w || 0) * pw;
      const dyPt = (it.h || 0) * ph;
      const distMm = Math.hypot(dxPt, dyPt) * MM_PER_PT;
      const scaleMult = Number(it.scale || 1);
      const realMm = distMm * scaleMult;
      if (realMm >= 1000) return `${(realMm / 1000).toFixed(2)} m (1:${scaleMult})`;
      if (scaleMult > 1 || realMm >= 100) return `${(realMm / 10).toFixed(1)} cm${scaleMult > 1 ? ` (1:${scaleMult})` : ` (${(distMm / 25.4).toFixed(2)} in)`}`;
      return `${realMm.toFixed(1)} mm (${(distMm / 25.4).toFixed(2)} in)`;
    }

    function drawAnnotations(ctx, items, w, h, opts = {}) {
      const { previewItem = null, selId = null, searchBoxes = [], forExport = false, pagePt = currentPagePt } = opts;
      ctx.clearRect(0, 0, w, h);

      // Millimeter alignment grid & rulers (preview only)
      if (showGrid && !forExport) {
        ctx.save();
        const pw = (pagePt && pagePt.w) || 595.28;
        const ph = (pagePt && pagePt.h) || 841.89;
        const stepX = (10 * PT_PER_MM / pw) * w; // 10 mm
        const stepY = (10 * PT_PER_MM / ph) * h;
        ctx.strokeStyle = 'rgba(59, 130, 246, 0.16)';
        ctx.lineWidth = 1;
        for (let x = stepX; x < w; x += stepX) {
          ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
        }
        for (let y = stepY; y < h; y += stepY) {
          ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
        }
        // Top & left mm ruler bars
        ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
        ctx.fillRect(0, 0, w, 16);
        ctx.fillRect(0, 0, 18, h);
        ctx.fillStyle = '#e2e8f0';
        ctx.font = '600 9px "JetBrains Mono", monospace';
        ctx.textBaseline = 'top';
        ctx.textAlign = 'left';
        let cm = 1;
        for (let x = stepX; x < w - 12; x += stepX, cm++) {
          ctx.fillRect(x, 10, 1, 6);
          if (cm % 2 === 0) ctx.fillText(`${cm}`, x + 2, 2);
        }
        cm = 1;
        for (let y = stepY; y < h - 10; y += stepY, cm++) {
          ctx.fillRect(12, y, 6, 1);
          if (cm % 2 === 0) ctx.fillText(`${cm}`, 2, y + 2);
        }
        ctx.restore();
      }

      // Draw search highlights first
      if (searchBoxes.length) {
        ctx.save();
        ctx.fillStyle = 'rgba(34, 211, 238, 0.35)';
        ctx.strokeStyle = '#06b6d4';
        ctx.lineWidth = 2;
        for (const b of searchBoxes) {
          ctx.fillRect(b.x * w, b.y * h, b.w * w, b.h * h);
          ctx.strokeRect(b.x * w, b.y * h, b.w * w, b.h * h);
        }
        ctx.restore();
      }

      const list = previewItem ? [...items, previewItem] : items;
      for (const it of list) {
        ctx.save();
        ctx.globalAlpha = it.opacity ?? 1;

        // Free rotation around element center for rotatable items
        if (it.rotDeg && it.type !== 'draw' && it.type !== 'stamp') {
          const bRot = getItemBounds(it, w, h, ctx);
          ctx.translate(bRot.x + bRot.w / 2, bRot.y + bRot.h / 2);
          ctx.rotate((it.rotDeg * Math.PI) / 180);
          ctx.translate(-(bRot.x + bRot.w / 2), -(bRot.y + bRot.h / 2));
        }

        if (it.type === 'whiteout') {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(it.x * w, it.y * h, it.w * w, it.h * h);
        } else if (it.type === 'blackout') {
          ctx.fillStyle = '#05080c';
          ctx.fillRect(it.x * w, it.y * h, it.w * w, it.h * h);
        } else if (it.type === 'highlight') {
          ctx.fillStyle = it.hlColor || 'rgba(250, 204, 21, 0.42)';
          ctx.fillRect(it.x * w, it.y * h, it.w * w, it.h * h);
        } else if (it.type === 'text') {
          const px = Math.max(10, Math.round(it.sizeNorm * w));
          ctx.font = `${it.italic ? 'italic ' : ''}${it.bold ? '700 ' : '500 '}${px}px ${it.fontFamily || '"Inter", sans-serif'}`;
          ctx.textBaseline = 'top';
          const lines = (it.text || '').split('\n');
          let maxW = 20;
          for (const l of lines) maxW = Math.max(maxW, ctx.measureText(l).width);
          if (it.textBg) {
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(it.x * w - 3, it.y * h - 2, maxW + 6, lines.length * px * 1.25 + 4);
          }
          ctx.fillStyle = it.color || '#111827';
          const align = it.align || 'left';
          lines.forEach((line, idx) => {
            const lw = ctx.measureText(line).width;
            const lx = align === 'center' ? (it.x * w + (maxW - lw) / 2) : (align === 'right' ? (it.x * w + maxW - lw) : it.x * w);
            const ly = it.y * h + idx * px * 1.25;
            ctx.fillText(line, lx, ly);
            if (it.underline && lw > 0) {
              ctx.fillRect(lx, ly + px * 1.03, lw, Math.max(1.2, px * 0.08));
            }
          });
        } else if (it.type === 'table') {
          const tx = it.x * w, ty = it.y * h, tw = it.w * w, th = it.h * h;
          const rows = it.rows && it.rows.length ? it.rows : [['Col 1', 'Col 2'], ['', '']];
          const rCount = rows.length;
          const cCount = Math.max(1, rows[0].length);
          const cw = tw / cCount;
          const rh = th / rCount;
          const headerBg = it.headerBg || it.color || '#1d4ed8';
          // White sheet background
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(tx, ty, tw, th);
          // Header row fill
          ctx.fillStyle = headerBg;
          ctx.fillRect(tx, ty, tw, rh);
          // Alternating subtle row zebra
          ctx.fillStyle = 'rgba(148, 163, 184, 0.09)';
          for (let r = 2; r < rCount; r += 2) ctx.fillRect(tx, ty + r * rh, tw, rh);
          // Grid borders
          ctx.strokeStyle = 'rgba(100, 116, 139, 0.55)';
          ctx.lineWidth = Math.max(1, w * 0.0014);
          ctx.strokeRect(tx, ty, tw, th);
          for (let r = 1; r < rCount; r++) {
            ctx.beginPath(); ctx.moveTo(tx, ty + r * rh); ctx.lineTo(tx + tw, ty + r * rh); ctx.stroke();
          }
          for (let c = 1; c < cCount; c++) {
            ctx.beginPath(); ctx.moveTo(tx + c * cw, ty); ctx.lineTo(tx + c * cw, ty + th); ctx.stroke();
          }
          // Cell text
          const px = Math.max(9, Math.min(Math.round(rh * 0.42), Math.round((it.sizeNorm || 0.017) * w)));
          ctx.textBaseline = 'middle';
          ctx.textAlign = 'left';
          for (let r = 0; r < rCount; r++) {
            ctx.font = `${r === 0 ? '700 ' : '500 '}${px}px ${it.fontFamily || '"Inter", sans-serif'}`;
            ctx.fillStyle = r === 0 ? '#ffffff' : '#0f172a';
            for (let c = 0; c < cCount; c++) {
              const cellTxt = String((rows[r] && rows[r][c]) || '');
              if (!cellTxt) continue;
              ctx.save();
              ctx.beginPath();
              ctx.rect(tx + c * cw + 4, ty + r * rh + 1, Math.max(4, cw - 8), Math.max(4, rh - 2));
              ctx.clip();
              ctx.fillText(cellTxt, tx + c * cw + 6, ty + r * rh + rh / 2);
              ctx.restore();
            }
          }
        } else if (it.type === 'chart') {
          const cx = it.x * w, cy = it.y * h, cw = it.w * w, ch = it.h * h;
          ctx.fillStyle = '#ffffff';
          ctx.strokeStyle = 'rgba(148,163,184,0.6)';
          ctx.lineWidth = Math.max(1, w * 0.0014);
          ctx.fillRect(cx, cy, cw, ch);
          ctx.strokeRect(cx, cy, cw, ch);
          const pts = (it.data && it.data.length) ? it.data : [{ label: 'A', val: 40 }, { label: 'B', val: 75 }, { label: 'C', val: 55 }];
          const palette = ['#2563eb', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#06b6d4', '#ec4899'];
          const titlePx = Math.max(11, Math.round(ch * 0.085));
          ctx.fillStyle = '#0f172a';
          ctx.font = `700 ${titlePx}px "Inter", sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          ctx.fillText(it.title || 'Graphique', cx + cw / 2, cy + ch * 0.04);

          const padT = ch * 0.19, padB = ch * 0.18, padL = cw * 0.12, padR = cw * 0.06;
          const plotX = cx + padL, plotY = cy + padT, plotW = Math.max(20, cw - padL - padR), plotH = Math.max(20, ch - padT - padB);
          const maxV = Math.max(1, ...pts.map((d) => Number(d.val) || 0));
          const lblPx = Math.max(8, Math.round(ch * 0.055));

          if (it.chartType === 'pie') {
            const total = pts.reduce((a, b) => a + Math.max(0, Number(b.val) || 0), 0) || 1;
            const r = Math.min(plotW * 0.34, plotH * 0.46);
            const px0 = cx + cw * 0.34, py0 = plotY + plotH * 0.5;
            let ang = -Math.PI / 2;
            pts.forEach((d, i) => {
              const v = Math.max(0, Number(d.val) || 0);
              const slice = (v / total) * Math.PI * 2;
              ctx.beginPath();
              ctx.moveTo(px0, py0);
              ctx.arc(px0, py0, r, ang, ang + slice);
              ctx.closePath();
              ctx.fillStyle = palette[i % palette.length];
              ctx.fill();
              ang += slice;
              // Legend on right
              const ly = plotY + i * (lblPx * 1.65);
              ctx.fillRect(cx + cw * 0.64, ly + 1, lblPx, lblPx);
              ctx.fillStyle = '#334155';
              ctx.font = `600 ${lblPx}px "Inter", sans-serif`;
              ctx.textAlign = 'left';
              ctx.textBaseline = 'top';
              ctx.fillText(`${d.label}: ${v}`, cx + cw * 0.64 + lblPx + 5, ly);
            });
          } else {
            // Axes + horizontal grid
            ctx.strokeStyle = 'rgba(148,163,184,0.35)';
            ctx.lineWidth = 1;
            for (let g = 0; g <= 4; g++) {
              const gy = plotY + (plotH * g) / 4;
              ctx.beginPath(); ctx.moveTo(plotX, gy); ctx.lineTo(plotX + plotW, gy); ctx.stroke();
              ctx.fillStyle = '#64748b';
              ctx.font = `500 ${Math.max(8, lblPx - 1)}px "JetBrains Mono", monospace`;
              ctx.textAlign = 'right';
              ctx.textBaseline = 'middle';
              ctx.fillText(String(Math.round(maxV * (1 - g / 4))), plotX - 5, gy);
            }
            const step = plotW / pts.length;
            if (it.chartType === 'line') {
              ctx.strokeStyle = '#2563eb';
              ctx.lineWidth = Math.max(2, cw * 0.006);
              ctx.beginPath();
              pts.forEach((d, i) => {
                const vx = plotX + step * (i + 0.5);
                const vy = plotY + plotH - ((Number(d.val) || 0) / maxV) * plotH;
                if (i === 0) ctx.moveTo(vx, vy); else ctx.lineTo(vx, vy);
              });
              ctx.stroke();
              pts.forEach((d, i) => {
                const vx = plotX + step * (i + 0.5);
                const vy = plotY + plotH - ((Number(d.val) || 0) / maxV) * plotH;
                ctx.fillStyle = palette[i % palette.length];
                ctx.beginPath(); ctx.arc(vx, vy, Math.max(3, cw * 0.011), 0, Math.PI * 2); ctx.fill();
                ctx.fillStyle = '#334155';
                ctx.font = `600 ${lblPx}px "Inter", sans-serif`;
                ctx.textAlign = 'center';
                ctx.textBaseline = 'top';
                ctx.fillText(String(d.label || '').slice(0, 10), vx, plotY + plotH + 5);
              });
            } else {
              // Bar chart
              const bw = step * 0.58;
              pts.forEach((d, i) => {
                const bh = ((Number(d.val) || 0) / maxV) * plotH;
                const bx = plotX + step * i + (step - bw) / 2;
                const by = plotY + plotH - bh;
                ctx.fillStyle = palette[i % palette.length];
                ctx.fillRect(bx, by, bw, bh);
                ctx.fillStyle = '#0f172a';
                ctx.font = `700 ${Math.max(8, lblPx - 1)}px "JetBrains Mono", monospace`;
                ctx.textAlign = 'center';
                ctx.textBaseline = 'bottom';
                ctx.fillText(String(d.val), bx + bw / 2, by - 2);
                ctx.fillStyle = '#334155';
                ctx.font = `600 ${lblPx}px "Inter", sans-serif`;
                ctx.textBaseline = 'top';
                ctx.fillText(String(d.label || '').slice(0, 10), bx + bw / 2, plotY + plotH + 5);
              });
            }
          }
        } else if (it.type === 'check') {
          const px = Math.max(14, Math.round(it.sizeNorm * w));
          ctx.fillStyle = it.color || '#111827';
          ctx.font = `700 ${px}px "Segoe UI Symbol", "Inter", sans-serif`;
          ctx.textBaseline = 'middle';
          ctx.textAlign = 'center';
          ctx.fillText('✓', it.x * w, it.y * h);
        } else if ((it.type === 'sig' || it.type === 'image') && it.img) {
          ctx.drawImage(it.img, it.x * w, it.y * h, it.w * w, it.h * h);
        } else if (it.type === 'stamp') {
          const sx = it.x * w, sy = it.y * h, sw = it.w * w, sh = it.h * h;
          ctx.translate(sx + sw / 2, sy + sh / 2);
          ctx.rotate(-0.08);
          ctx.strokeStyle = it.color || '#dc2626';
          ctx.lineWidth = Math.max(2, sw * 0.022);
          ctx.strokeRect(-sw / 2, -sh / 2, sw, sh);
          ctx.strokeRect(-sw / 2 + 4, -sh / 2 + 4, sw - 8, sh - 8);
          ctx.fillStyle = it.color || '#dc2626';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.font = `800 ${Math.max(10, Math.round(sh * 0.34))}px "Space Grotesk", "Inter", sans-serif`;
          ctx.fillText(it.label || 'APPROUVÉ', 0, -sh * 0.14);
          ctx.font = `600 ${Math.max(8, Math.round(sh * 0.18))}px "JetBrains Mono", monospace`;
          const sub = it.author ? `${it.author} • ${it.date || ''}` : (it.date || '');
          ctx.fillText(sub, 0, sh * 0.24);
        } else if (it.type === 'note') {
          const nx = it.x * w, ny = it.y * h, nw = it.w * w, nh = it.h * h;
          ctx.fillStyle = '#fef08a';
          ctx.strokeStyle = '#ca8a04';
          ctx.lineWidth = 1.5;
          ctx.fillRect(nx, ny, nw, nh);
          ctx.strokeRect(nx, ny, nw, nh);
          ctx.fillStyle = '#422006';
          const px = Math.max(10, Math.round(w * 0.015));
          ctx.font = `600 ${px}px "Inter", sans-serif`;
          ctx.textBaseline = 'top';
          const words = (it.text || 'Note').split(' ');
          let line = '', ly = ny + 8;
          for (const word of words) {
            const test = line ? `${line} ${word}` : word;
            if (ctx.measureText(test).width > nw - 14 && line) {
              ctx.fillText(line, nx + 7, ly);
              line = word;
              ly += px * 1.25;
            } else {
              line = test;
            }
          }
          if (line) ctx.fillText(line, nx + 7, ly);
        } else if (it.type === 'link') {
          if (!forExport) {
            const lx = it.x * w, ly = it.y * h, lw = it.w * w, lh = it.h * h;
            ctx.fillStyle = 'rgba(14, 165, 233, 0.14)';
            ctx.strokeStyle = '#0284c7';
            ctx.lineWidth = 1.8;
            ctx.setLineDash([5, 3]);
            ctx.fillRect(lx, ly, lw, lh);
            ctx.strokeRect(lx, ly, lw, lh);
            ctx.setLineDash([]);
            ctx.fillStyle = '#0369a1';
            ctx.font = `700 ${Math.max(9, Math.round(w * 0.013))}px "Inter", sans-serif`;
            ctx.textBaseline = 'top';
            ctx.fillText(`🔗 ${(it.url || 'https://...').slice(0, 32)}`, lx + 4, ly + 3);
          }
        } else if (it.type === 'measure') {
          const x1 = it.x * w, y1 = it.y * h, x2 = (it.x + it.w) * w, y2 = (it.y + it.h) * h;
          const ang = Math.atan2(y2 - y1, x2 - x1);
          const tick = Math.max(6, w * 0.009);
          ctx.strokeStyle = it.color || '#2563eb';
          ctx.lineWidth = Math.max(1.8, w * 0.0024);
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          // End perpendicular ticks
          const px = -Math.sin(ang) * tick, py = Math.cos(ang) * tick;
          ctx.moveTo(x1 - px, y1 - py); ctx.lineTo(x1 + px, y1 + py);
          ctx.moveTo(x2 - px, y2 - py); ctx.lineTo(x2 + px, y2 + py);
          ctx.stroke();
          // Distance pill
          const label = formatMeasureLabel(it, pagePt);
          const fpx = Math.max(10, Math.round(w * 0.0145));
          ctx.font = `700 ${fpx}px "JetBrains Mono", monospace`;
          const tw = ctx.measureText(label).width;
          const mx = (x1 + x2) / 2, my = (y1 + y2) / 2 - fpx * 0.9;
          ctx.fillStyle = '#1e3a8a';
          ctx.fillRect(mx - tw / 2 - 6, my - fpx * 0.65, tw + 12, fpx * 1.35);
          ctx.fillStyle = '#ffffff';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, mx, my);
        } else if (it.type === 'form-text') {
          if (!forExport) {
            const fx = it.x * w, fy = it.y * h, fw = it.w * w, fh = it.h * h;
            ctx.fillStyle = 'rgba(99, 102, 241, 0.14)';
            ctx.strokeStyle = '#4f46e5';
            ctx.lineWidth = 1.6;
            ctx.setLineDash([4, 3]);
            ctx.fillRect(fx, fy, fw, fh);
            ctx.strokeRect(fx, fy, fw, fh);
            ctx.setLineDash([]);
            ctx.fillStyle = '#3730a3';
            ctx.font = `600 ${Math.max(9, Math.round(Math.min(fh * 0.55, w * 0.014)))}px "Inter", sans-serif`;
            ctx.textBaseline = 'middle';
            ctx.fillText(`⌨ ${it.fieldName || 'champ_texte'}`, fx + 5, fy + fh / 2);
          }
        } else if (it.type === 'form-check') {
          if (!forExport) {
            const fx = it.x * w, fy = it.y * h, fw = it.w * w, fh = it.h * h;
            ctx.fillStyle = 'rgba(99, 102, 241, 0.18)';
            ctx.strokeStyle = '#4f46e5';
            ctx.lineWidth = 1.8;
            ctx.fillRect(fx, fy, fw, fh);
            ctx.strokeRect(fx, fy, fw, fh);
            ctx.fillStyle = '#3730a3';
            ctx.font = `700 ${Math.max(10, Math.round(fh * 0.75))}px "Inter", sans-serif`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('☑', fx + fw / 2, fy + fh / 2);
          }
        } else if (it.type === 'shape') {
          const sx = it.x * w, sy = it.y * h, sw = it.w * w, sh = it.h * h;
          ctx.strokeStyle = it.color || '#111827';
          ctx.fillStyle = it.color || '#111827';
          ctx.lineWidth = Math.max(1.5, (it.strokeNorm || 0.003) * w);
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          if (it.shapeKind === 'rect') {
            if (it.fill) { ctx.globalAlpha = (it.opacity ?? 1) * 0.22; ctx.fillRect(sx, sy, sw, sh); ctx.globalAlpha = it.opacity ?? 1; }
            ctx.strokeRect(sx, sy, sw, sh);
          } else if (it.shapeKind === 'ellipse') {
            ctx.beginPath();
            ctx.ellipse(sx + sw / 2, sy + sh / 2, Math.abs(sw / 2), Math.abs(sh / 2), 0, 0, Math.PI * 2);
            if (it.fill) { ctx.globalAlpha = (it.opacity ?? 1) * 0.22; ctx.fill(); ctx.globalAlpha = it.opacity ?? 1; }
            ctx.stroke();
          } else if (it.shapeKind === 'line' || it.shapeKind === 'arrow') {
            const x1 = sx, y1 = sy, x2 = sx + sw, y2 = sy + sh;
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.stroke();
            if (it.shapeKind === 'arrow') {
              const ang = Math.atan2(y2 - y1, x2 - x1);
              const head = Math.max(10, ctx.lineWidth * 4.2);
              ctx.beginPath();
              ctx.moveTo(x2, y2);
              ctx.lineTo(x2 - head * Math.cos(ang - 0.45), y2 - head * Math.sin(ang - 0.45));
              ctx.moveTo(x2, y2);
              ctx.lineTo(x2 - head * Math.cos(ang + 0.45), y2 - head * Math.sin(ang + 0.45));
              ctx.stroke();
            }
          }
        } else if (it.type === 'draw' && it.points?.length > 1) {
          ctx.strokeStyle = it.color || '#111827';
          ctx.lineWidth = Math.max(1.5, (it.widthNorm || 0.003) * w);
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.beginPath();
          ctx.moveTo(it.points[0].x * w, it.points[0].y * h);
          for (let i = 1; i < it.points.length; i++) {
            ctx.lineTo(it.points[i].x * w, it.points[i].y * h);
          }
          ctx.stroke();
        }
        ctx.restore();

        // Draw selection bounding box + resize handle
        if (selId && it.id === selId) {
          const b = getItemBounds(it, w, h, ctx);
          ctx.save();
          ctx.strokeStyle = '#10b981';
          ctx.lineWidth = 2;
          ctx.setLineDash([6, 4]);
          ctx.strokeRect(b.x, b.y, b.w, b.h);
          ctx.setLineDash([]);
          if (it.type !== 'draw' && it.type !== 'check') {
            ctx.fillStyle = '#10b981';
            ctx.fillRect(b.x + b.w - 6, b.y + b.h - 6, 12, 12);
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 1.5;
            ctx.strokeRect(b.x + b.w - 6, b.y + b.h - 6, 12, 12);
          }
          ctx.restore();
        }
      }
    }

    function refreshCommentsList() {
      const box = $('#psCommentsList', root);
      if (!box) return;
      const rows = [];
      pages.forEach((pg, pi) => {
        pg.items.forEach((it) => {
          if (it.type === 'note') rows.push({ page: pi, label: `📝 P.${pi + 1}: ${it.text || 'Note'}` });
          else if (it.type === 'stamp') rows.push({ page: pi, label: `🏷 P.${pi + 1}: ${it.label}${it.author ? ` (${it.author})` : ''}` });
          else if (it.type === 'blackout') rows.push({ page: pi, label: `■ P.${pi + 1}: Zone biffée` });
          else if (it.type === 'link') rows.push({ page: pi, label: `🔗 P.${pi + 1}: ${it.url}` });
          else if (it.type === 'form-text') rows.push({ page: pi, label: `⌨ P.${pi + 1}: Champ "${it.fieldName}"` });
          else if (it.type === 'form-check') rows.push({ page: pi, label: `☑ P.${pi + 1}: Case "${it.fieldName}"` });
          else if (it.type === 'measure') rows.push({ page: pi, label: `📏 P.${pi + 1}: ${formatMeasureLabel(it, currentPagePt)}` });
        });
      });
      if (!rows.length) {
        box.textContent = 'Aucune annotation.';
        return;
      }
      box.innerHTML = '';
      rows.forEach((r) => {
        const el = document.createElement('div');
        el.style.cssText = 'padding:4px 6px;border-radius:6px;cursor:pointer;border-bottom:1px solid var(--border);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
        el.textContent = r.label;
        el.title = r.label;
        el.addEventListener('click', () => {
          activePageIdx = r.page;
          renderThumbnails();
          renderActivePage();
        });
        box.appendChild(el);
      });
    }

    function drawPagePattern(ctx, w, h, pageStyle) {
      if (!pageStyle || pageStyle === 'blank') return;
      ctx.save();
      const step = Math.max(14, Math.round((w / 210) * (pageStyle === 'lined' ? 8 : 5)));
      if (pageStyle === 'lined') {
        ctx.strokeStyle = 'rgba(59, 130, 246, 0.22)';
        ctx.lineWidth = Math.max(1, w * 0.001);
        for (let y = Math.round(h * 0.09); y < h - step; y += step) {
          ctx.beginPath(); ctx.moveTo(w * 0.06, y); ctx.lineTo(w * 0.94, y); ctx.stroke();
        }
        ctx.strokeStyle = 'rgba(239, 68, 68, 0.28)';
        ctx.beginPath(); ctx.moveTo(w * 0.13, 0); ctx.lineTo(w * 0.13, h); ctx.stroke();
      } else if (pageStyle === 'grid') {
        ctx.strokeStyle = 'rgba(100, 116, 139, 0.18)';
        ctx.lineWidth = Math.max(0.8, w * 0.0008);
        for (let x = step; x < w; x += step) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
        for (let y = step; y < h; y += step) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
      } else if (pageStyle === 'dots') {
        ctx.fillStyle = 'rgba(100, 116, 139, 0.34)';
        const r = Math.max(1, w * 0.0012);
        for (let y = step; y < h; y += step) {
          for (let x = step; x < w; x += step) {
            ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
          }
        }
      }
      ctx.restore();
    }

    function drawRulers(w, h) {
      const hWrap = $('#psRulerHWrap', root);
      const rH = $('#psRulerH', root);
      const rV = $('#psRulerV', root);
      if (!rH || !rV || !hWrap) return;
      hWrap.style.display = showRulers ? 'flex' : 'none';
      rV.style.display = showRulers ? 'block' : 'none';
      if (!showRulers) return;
      const pwMm = currentPagePt.w * MM_PER_PT;
      const phMm = currentPagePt.h * MM_PER_PT;
      const pxPerMmX = w / Math.max(1, pwMm);
      const pxPerMmY = h / Math.max(1, phMm);

      rH.width = w; rH.height = 20;
      const hCtx = rH.getContext('2d');
      hCtx.clearRect(0, 0, w, 20);
      hCtx.fillStyle = '#64748b';
      hCtx.font = '600 9px "JetBrains Mono", monospace';
      hCtx.textBaseline = 'top';
      for (let mm = 0; mm <= Math.floor(pwMm); mm += 5) {
        const x = Math.round(mm * pxPerMmX) + 0.5;
        const isCm = mm % 10 === 0;
        hCtx.fillRect(x, isCm ? 10 : 14, 1, isCm ? 10 : 6);
        if (isCm && mm > 0) hCtx.fillText(String(mm / 10), x + 2, 2);
      }

      rV.width = 20; rV.height = h;
      const vCtx = rV.getContext('2d');
      vCtx.clearRect(0, 0, 20, h);
      vCtx.fillStyle = '#64748b';
      vCtx.font = '600 8px "JetBrains Mono", monospace';
      vCtx.textBaseline = 'top';
      for (let mm = 0; mm <= Math.floor(phMm); mm += 5) {
        const y = Math.round(mm * pxPerMmY) + 0.5;
        const isCm = mm % 10 === 0;
        vCtx.fillRect(isCm ? 10 : 14, y, isCm ? 10 : 6, 1);
        if (isCm && mm > 0 && (mm / 10) % 2 === 0) vCtx.fillText(String(mm / 10), 2, y + 2);
      }
    }

    function updateStatusBar() {
      const p = curPage();
      const sp = $('#psStatusPage', root);
      const sd = $('#psStatusDims', root);
      const si = $('#psStatusItems', root);
      if (sp) sp.textContent = `Page ${activePageIdx + 1} / ${Math.max(1, pages.length)}`;
      if (sd) sd.textContent = `${Math.round(currentPagePt.w * MM_PER_PT)} × ${Math.round(currentPagePt.h * MM_PER_PT)} mm`;
      if (si) si.textContent = `${p ? p.items.length : 0} élément(s)`;
    }

    function redrawOverlay(previewItem = null) {
      const p = curPage();
      if (!p) return;
      const matchForPage = searchMatches.find((m) => m.pageIdx === activePageIdx);
      drawAnnotations(overlayCtx, p.items, overlayCanvas.width, overlayCanvas.height, {
        previewItem,
        selId: selectedId,
        searchBoxes: matchForPage ? matchForPage.boxes : [],
        forExport: false,
        pagePt: currentPagePt
      });
      $('#psSelectedActions', root).style.display = selectedId ? 'flex' : 'none';
      const selIt = selectedId ? p.items.find((x) => x.id === selectedId) : null;
      const editTblBtn = $('#psEditTableBtn', root);
      if (editTblBtn) editTblBtn.style.display = (selIt && selIt.type === 'table') ? 'block' : 'none';
      const rotSlider = $('#psItemRot', root);
      const rotVal = $('#psItemRotVal', root);
      if (selIt && rotSlider && rotVal) {
        rotSlider.value = selIt.rotDeg || 0;
        rotVal.textContent = `${selIt.rotDeg || 0}°`;
      }
      updateStatusBar();
      if (!previewItem) refreshCommentsList();
    }

    // =======================================================================
    // PAGE RENDERING + TEXT LAYER EXTRACTION (FOR CLICK-TO-EDIT EXISTING TEXT)
    // =======================================================================
    // Render pipeline state: a sequence token + the in-flight pdf.js task let
    // us cancel superseded renders (fast page flips / zoom clicks used to run
    // overlapping renders on the same canvas and throw or paint torn pages).
    let pageRenderSeq = 0;
    let pageRenderTask = null;

    async function renderActivePage() {
      const p = curPage();
      if (!p) return;
      const seq = ++pageRenderSeq;
      if (pageRenderTask) { try { pageRenderTask.cancel(); } catch {} pageRenderTask = null; }
      updateUndoRedoUI();
      currentPageTextBoxes = [];
      // HiDPI: paint the page bitmap at devicePixelRatio (capped at 2 so a
      // large page at 220% zoom cannot allocate an enormous canvas), while
      // the CSS size and the overlay/annotation space stay in CSS pixels.
      const renderDpr = Math.min(window.devicePixelRatio || 1, 2);

      if (p.blankA4) {
        currentPagePt = { w: 595.28, h: 841.89 };
        const w = Math.round(794 * zoom);
        const h = Math.round(1123 * zoom);
        baseCanvas.width = Math.round(w * renderDpr);
        baseCanvas.height = Math.round(h * renderDpr);
        baseCanvas.style.width = `${w}px`;
        baseCanvas.style.height = `${h}px`;
        overlayCanvas.width = w;
        overlayCanvas.height = h;
        baseCtx.fillStyle = '#ffffff';
        baseCtx.fillRect(0, 0, baseCanvas.width, baseCanvas.height);
        drawPagePattern(baseCtx, baseCanvas.width, baseCanvas.height, p.pageStyle);
        drawRulers(w, h);
        redrawOverlay();
        return;
      }

      const src = sources[p.sourceIdx];
      const pdfPage = await src.pdfJsDoc.getPage(p.origIndex + 1);
      if (seq !== pageRenderSeq) return;
      const rot = (pdfPage.rotate + p.extraRot) % 360;
      const baseVp = pdfPage.getViewport({ scale: 1, rotation: rot });
      currentPagePt = { w: baseVp.width, h: baseVp.height };
      const fitScale = (780 / baseVp.width) * zoom;
      const vp = pdfPage.getViewport({ scale: fitScale, rotation: rot });
      const renderVp = renderDpr !== 1
        ? pdfPage.getViewport({ scale: fitScale * renderDpr, rotation: rot })
        : vp;

      baseCanvas.width = Math.round(renderVp.width);
      baseCanvas.height = Math.round(renderVp.height);
      baseCanvas.style.width = `${Math.round(vp.width)}px`;
      baseCanvas.style.height = `${Math.round(vp.height)}px`;
      overlayCanvas.width = Math.round(vp.width);
      overlayCanvas.height = Math.round(vp.height);

      pageRenderTask = pdfPage.render({ canvasContext: baseCtx, viewport: renderVp });
      try {
        await pageRenderTask.promise;
      } catch (err) {
        if (err && err.name === 'RenderingCancelledException') return;
        throw err;
      } finally {
        if (seq === pageRenderSeq) pageRenderTask = null;
      }
      if (seq !== pageRenderSeq) return;

      // Extract text bounding boxes for "Edit existing PDF text" & search
      try {
        const tc = await pdfPage.getTextContent();
        currentPageTextBoxes = tc.items
          .filter((item) => item.str && item.str.trim())
          .map((item) => {
            const tx = window.pdfjsLib.Util.transform(vp.transform, item.transform);
            const fontH = Math.hypot(tx[2], tx[3]) || 12;
            const boxW = (item.width || 10) * fitScale;
            return {
              str: item.str,
              x: Math.max(0, tx[4] / vp.width),
              y: Math.max(0, (tx[5] - fontH * 0.88) / vp.height),
              w: Math.min(1, Math.max(0.02, boxW / vp.width)),
              h: Math.min(1, Math.max(0.014, (fontH * 1.15) / vp.height)),
              fontSizeNorm: fontH / vp.width
            };
          });
      } catch {
        currentPageTextBoxes = [];
      }

      drawRulers(Math.round(vp.width), Math.round(vp.height));
      redrawOverlay();
    }

    // Thumbnails are painted lazily: a 200-page PDF used to trigger 200
    // getPage+render jobs on every reorder / rotate / search. Now a page's
    // miniature is rendered only when its card approaches the viewport, and
    // a rebuild invalidates the previous run's pending renders.
    let thumbObserver = null;
    let thumbRunSeq = 0;

    async function renderThumbnails() {
      const runSeq = ++thumbRunSeq;
      if (thumbObserver) { thumbObserver.disconnect(); thumbObserver = null; }
      const list = $('#psThumbsList', root);
      list.innerHTML = '';
      $('#psPagesCount', root).textContent = `Pages (${pages.length})`;
      const paintThumb = (tc, pg) => {
        if (runSeq !== thumbRunSeq || !tc.isConnected) return;
        const tctx = tc.getContext('2d');
        if (pg.blankA4) {
          tctx.fillStyle = '#ffffff';
          tctx.fillRect(0, 0, tc.width, tc.height);
          return;
        }
        const srcT = sources[pg.sourceIdx];
        if (!srcT) return;
        srcT.pdfJsDoc.getPage(pg.origIndex + 1).then((pdfPage) => {
          if (runSeq !== thumbRunSeq || !tc.isConnected) return;
          const rot = (pdfPage.rotate + pg.extraRot) % 360;
          const vp0 = pdfPage.getViewport({ scale: 1, rotation: rot });
          const sc = 115 / vp0.width;
          const vp = pdfPage.getViewport({ scale: sc, rotation: rot });
          tc.width = Math.round(vp.width);
          tc.height = Math.round(vp.height);
          pdfPage.render({ canvasContext: tctx, viewport: vp });
        }).catch(() => {});
      };
      if ('IntersectionObserver' in window) {
        thumbObserver = new IntersectionObserver((entries) => {
          entries.forEach((en) => {
            if (en.isIntersecting && en.target._paintThumb) {
              en.target._paintThumb();
              thumbObserver.unobserve(en.target);
            }
          });
        }, { root: list, rootMargin: '300px 0px' });
      }

      for (let i = 0; i < pages.length; i++) {
        const p = pages[i];
        const card = document.createElement('div');
        card.className = `thumb-card ${i === activePageIdx ? 'active' : ''}`;
        card.innerHTML = `
          <canvas width="110" height="155"></canvas>
          <div class="thumb-footer">
            <span>${i + 1}</span>
            <div class="thumb-actions">
              <button type="button" class="thumb-mini-btn" data-act="up" title="Monter">↑</button>
              <button type="button" class="thumb-mini-btn" data-act="down" title="Descendre">↓</button>
              <button type="button" class="thumb-mini-btn" data-act="rot" title="Tourner 90°">↻</button>
              <button type="button" class="thumb-mini-btn" data-act="dup" title="Dupliquer">⧉</button>
              <button type="button" class="thumb-mini-btn" data-act="del" title="Supprimer">✕</button>
            </div>
          </div>
        `;
        card.addEventListener('click', (e) => {
          if (e.target.closest('.thumb-mini-btn')) return;
          activePageIdx = i;
          selectedId = null;
          $$('.thumb-card', list).forEach((c, idx) => c.classList.toggle('active', idx === i));
          renderActivePage();
        });

        card.querySelector('[data-act="up"]').addEventListener('click', () => {
          if (i === 0) return;
          [pages[i - 1], pages[i]] = [pages[i], pages[i - 1]];
          if (activePageIdx === i) activePageIdx = i - 1;
          renderThumbnails();
          renderActivePage();
        });
        card.querySelector('[data-act="down"]').addEventListener('click', () => {
          if (i >= pages.length - 1) return;
          [pages[i + 1], pages[i]] = [pages[i], pages[i + 1]];
          if (activePageIdx === i) activePageIdx = i + 1;
          renderThumbnails();
          renderActivePage();
        });
        card.querySelector('[data-act="rot"]').addEventListener('click', () => {
          p.extraRot = (p.extraRot + 90) % 360;
          renderThumbnails();
          if (activePageIdx === i) renderActivePage();
        });
        card.querySelector('[data-act="dup"]').addEventListener('click', () => {
          pages.splice(i + 1, 0, {
            ...p,
            id: uid(),
            items: cloneItems(p.items),
            undoStack: [],
            redoStack: []
          });
          renderThumbnails();
          showToast('Page dupliquée.');
        });
        card.querySelector('[data-act="del"]').addEventListener('click', () => {
          if (pages.length <= 1) return showToast('Impossible de supprimer la dernière page.');
          pages.splice(i, 1);
          activePageIdx = Math.min(activePageIdx, pages.length - 1);
          renderThumbnails();
          renderActivePage();
        });

        list.appendChild(card);

        // Paint the miniature only when the card nears the viewport
        // (immediately when IntersectionObserver is unavailable).
        const tc = card.querySelector('canvas');
        tc._paintThumb = () => paintThumb(tc, p);
        if (thumbObserver) thumbObserver.observe(tc);
        else tc._paintThumb();
      }
    }

    // =======================================================================
    // INLINE TEXT EDITOR POPUP (DIRECTLY ON THE PDF CANVAS — ZERO INSTANT-BLUR!)
    // =======================================================================
    function openInlineTextEditor(normX, normY, initialText, onCommit, fontPx = 18) {
      const existing = $('.inline-text-editor-wrap', canvasWrap);
      if (existing) existing.remove();

      const wrap = document.createElement('div');
      wrap.className = 'inline-text-editor-wrap';
      wrap.style.cssText = `position:absolute;z-index:40;left:${Math.min(72, Math.max(2, normX * 100))}%;top:${Math.min(86, Math.max(2, normY * 100))}%;display:flex;flex-direction:column;gap:4px;`;

      const input = document.createElement('textarea');
      input.className = 'inline-text-editor';
      input.style.position = 'static';
      input.rows = Math.max(2, (initialText || '').split('\n').length);
      input.cols = 26;
      input.value = initialText || '';
      input.placeholder = 'Tapez votre texte ici…';
      input.style.fontSize = `${Math.max(13, Math.round(fontPx))}px`;
      input.style.color = styleState.color;
      input.style.fontFamily = styleState.fontFamily;
      input.style.fontWeight = styleState.bold ? '700' : '500';
      input.style.fontStyle = styleState.italic ? 'italic' : 'normal';
      input.style.textDecoration = styleState.underline ? 'underline' : 'none';

      const bar = document.createElement('div');
      bar.style.cssText = 'display:flex;gap:4px;';
      const okBtn = document.createElement('button');
      okBtn.type = 'button';
      okBtn.className = 'btn btn-sm btn-primary';
      okBtn.textContent = '✓ Valider';
      okBtn.style.cssText = 'padding:3px 9px;font-size:0.74rem;';
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'btn btn-sm';
      cancelBtn.textContent = '✕';
      cancelBtn.style.cssText = 'padding:3px 8px;font-size:0.74rem;';
      bar.append(okBtn, cancelBtn);
      wrap.append(input, bar);
      canvasWrap.appendChild(wrap);

      const openedAt = Date.now();
      requestAnimationFrame(() => {
        input.focus();
        if (initialText) input.select();
      });

      let done = false;
      const finish = (save) => {
        if (done) return;
        done = true;
        const val = input.value;
        wrap.remove();
        if (save && val.trim()) onCommit(val);
      };

      wrap.addEventListener('pointerdown', (ev) => ev.stopPropagation());
      okBtn.addEventListener('mousedown', (ev) => { ev.preventDefault(); finish(true); });
      cancelBtn.addEventListener('mousedown', (ev) => { ev.preventDefault(); finish(false); });

      input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if ((e.key === 'Enter' && (e.ctrlKey || e.metaKey)) || (e.key === 'Enter' && !e.shiftKey)) {
          e.preventDefault();
          finish(true);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          finish(false);
        }
      });
      input.addEventListener('blur', () => {
        if (Date.now() - openedAt < 350) {
          setTimeout(() => { if (!done && input.isConnected) input.focus(); }, 20);
          return;
        }
        setTimeout(() => {
          if (!done && !wrap.contains(document.activeElement)) finish(true);
        }, 120);
      });
    }

    // =======================================================================
    // CANVAS POINTER INTERACTIONS (SELECT / RESIZE / EDIT TEXT / DRAW / ETC.)
    // =======================================================================
    let pointerActive = false;
    let dragMode = null; // 'move' | 'resize' | 'draft'
    let dragStart = null;
    let dragTarget = null;
    let dragOrigin = null;
    let draftItem = null;

    function getNorm(e) {
      const r = overlayCanvas.getBoundingClientRect();
      return {
        x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
        y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height))
      };
    }

    function hitTest(p, nx, ny) {
      const w = overlayCanvas.width;
      const h = overlayCanvas.height;
      for (let i = p.items.length - 1; i >= 0; i--) {
        const it = p.items[i];
        const b = getItemBounds(it, w, h, overlayCtx);
        const px = nx * w, py = ny * h;
        // Check resize handle first if selected
        if (it.id === selectedId && it.type !== 'draw' && it.type !== 'check') {
          if (Math.abs(px - (b.x + b.w)) <= 12 && Math.abs(py - (b.y + b.h)) <= 12) {
            return { item: it, handle: 'resize' };
          }
        }
        if (px >= b.x - 4 && px <= b.x + b.w + 4 && py >= b.y - 4 && py <= b.y + b.h + 4) {
          return { item: it, handle: 'move' };
        }
      }
      return null;
    }

    overlayCanvas.addEventListener('dblclick', (e) => {
      const p = curPage();
      if (!p) return;
      const pt = getNorm(e);
      const hit = hitTest(p, pt.x, pt.y);
      if (!hit) return;
      const it = hit.item;
      if (it.type === 'text' || it.type === 'note') {
        openInlineTextEditor(it.x, it.y, it.text, (newVal) => {
          pushUndo(p);
          it.text = newVal;
          redrawOverlay();
        }, (it.sizeNorm || 0.022) * overlayCanvas.getBoundingClientRect().width);
      } else if (it.type === 'link') {
        const nextUrl = window.prompt('Modifier l’URL du lien hypertexte :', it.url || 'https://');
        if (nextUrl && nextUrl.trim()) {
          pushUndo(p);
          it.url = /^https?:\/\/|^mailto:/i.test(nextUrl.trim()) ? nextUrl.trim() : `https://${nextUrl.trim()}`;
          redrawOverlay();
        }
      } else if (it.type === 'form-text' || it.type === 'form-check') {
        const nextName = window.prompt('Renommer ce champ AcroForm :', it.fieldName || 'champ');
        if (nextName && nextName.trim()) {
          pushUndo(p);
          it.fieldName = nextName.trim();
          redrawOverlay();
        }
      } else if (it.type === 'table') {
        openTableEditorModal(it);
      } else if (it.type === 'chart') {
        openChartEditorModal(it);
      }
    });

    overlayCanvas.addEventListener('pointerdown', (e) => {
      const p = curPage();
      if (!p) return;
      const pt = getNorm(e);

      // 1. SELECT / MOVE / RESIZE
      if (mode === 'select') {
        const hit = hitTest(p, pt.x, pt.y);
        if (hit) {
          selectedId = hit.item.id;
          dragTarget = hit.item;
          dragMode = hit.handle;
          dragStart = pt;
          dragOrigin = {
            x: hit.item.x,
            y: hit.item.y,
            w: hit.item.w,
            h: hit.item.h,
            sizeNorm: hit.item.sizeNorm,
            points: hit.item.points ? hit.item.points.map((q) => ({ ...q })) : null
          };
          pointerActive = true;
          overlayCanvas.setPointerCapture(e.pointerId);
          pushUndo(p);
          redrawOverlay();
        } else {
          selectedId = null;
          redrawOverlay();
        }
        return;
      }

      // 2. EDIT EXISTING PDF TEXT (ADOBE PRO MAGIC!)
      if (mode === 'edit-text') {
        e.preventDefault();
        const box = currentPageTextBoxes.find(
          (b) => pt.x >= b.x - 0.006 && pt.x <= b.x + b.w + 0.008 && pt.y >= b.y - 0.006 && pt.y <= b.y + b.h + 0.008
        );
        if (!box) {
          return showToast('Cliquez directement sur un mot du PDF pour le modifier.');
        }
        const dispW = overlayCanvas.getBoundingClientRect().width;
        openInlineTextEditor(box.x, box.y, box.str, (newVal) => {
          pushUndo(p);
          // Place whiteout precisely over old text + new text on top
          p.items.push({ id: uid(), type: 'whiteout', x: box.x - 0.003, y: box.y - 0.002, w: box.w + 0.008, h: box.h + 0.004, opacity: 1 });
          const newItem = {
            id: uid(),
            type: 'text',
            x: box.x,
            y: box.y,
            text: newVal,
            sizeNorm: box.fontSizeNorm,
            color: styleState.color,
            fontFamily: styleState.fontFamily,
            bold: styleState.bold,
            italic: styleState.italic,
            underline: styleState.underline,
            align: styleState.align,
            rotDeg: 0,
            textBg: false,
            opacity: 1
          };
          p.items.push(newItem);
          selectedId = newItem.id;
          redrawOverlay();
          showToast('Texte remplacé ! Passez en mode Sélection pour l’ajuster si besoin.');
        }, box.fontSizeNorm * dispW);
        return;
      }

      // 3. NEW TEXT
      if (mode === 'text') {
        e.preventDefault();
        const dispW = overlayCanvas.getBoundingClientRect().width;
        const sizeNorm = styleState.size / 780;
        openInlineTextEditor(pt.x, pt.y, '', (val) => {
          pushUndo(p);
          const item = {
            id: uid(),
            type: 'text',
            x: pt.x,
            y: pt.y,
            text: val,
            sizeNorm,
            color: styleState.color,
            fontFamily: styleState.fontFamily,
            bold: styleState.bold,
            italic: styleState.italic,
            underline: styleState.underline,
            align: styleState.align,
            rotDeg: 0,
            textBg: styleState.textBg,
            opacity: styleState.opacity
          };
          p.items.push(item);
          selectedId = item.id;
          setMode('select');
          redrawOverlay();
        }, sizeNorm * dispW);
        return;
      }

      // 3b. EDITABLE TABLE (GOOGLE DOCS STYLE)
      if (mode === 'table') {
        pushUndo(p);
        const tw = 0.72, th = 0.22;
        const item = {
          id: uid(),
          type: 'table',
          x: Math.max(0.05, Math.min(1 - tw - 0.05, pt.x - tw / 2)),
          y: Math.max(0.05, Math.min(1 - th - 0.05, pt.y)),
          w: tw,
          h: th,
          headerBg: styleState.color === '#111827' ? '#1d4ed8' : styleState.color,
          fontFamily: styleState.fontFamily,
          sizeNorm: 0.017,
          opacity: 1,
          rows: [
            ['Désignation', 'Quantité', 'Montant'],
            ['Élément 1', '1', '100 €'],
            ['Élément 2', '2', '200 €'],
            ['Total', '3', '300 €']
          ]
        };
        p.items.push(item);
        selectedId = item.id;
        setMode('select');
        redrawOverlay();
        openTableEditorModal(item);
        return;
      }

      // 4. CHECKMARK
      if (mode === 'check') {
        pushUndo(p);
        const item = { id: uid(), type: 'check', x: pt.x, y: pt.y, sizeNorm: (styleState.size + 6) / 780, color: styleState.color, opacity: styleState.opacity };
        p.items.push(item);
        selectedId = item.id;
        redrawOverlay();
        return;
      }

      // 5. SIGNATURE
      if (mode === 'sig') {
        if (!savedSigImg) {
          $('#psSigDrawer', root).style.display = 'block';
          return showToast('Créez d’abord votre signature dans le panneau ci-dessus.');
        }
        pushUndo(p);
        const sigW = Math.min(0.45, Math.max(0.12, (styleState.size / 18) * 0.22));
        const sigH = (sigW * (overlayCanvas.width / overlayCanvas.height)) / savedSigRatio;
        const item = { id: uid(), type: 'sig', x: pt.x - sigW / 2, y: pt.y - sigH / 2, w: sigW, h: sigH, img: savedSigImg, opacity: styleState.opacity };
        p.items.push(item);
        selectedId = item.id;
        setMode('select');
        redrawOverlay();
        return;
      }

      // 6. IMAGE
      if (mode === 'image') {
        if (!pendingInsertImg) {
          $('#psInsertImgInput', root).click();
          return;
        }
        pushUndo(p);
        const ratio = pendingInsertImg.naturalWidth / Math.max(1, pendingInsertImg.naturalHeight);
        const iw = 0.28;
        const ih = (iw * (overlayCanvas.width / overlayCanvas.height)) / ratio;
        const item = { id: uid(), type: 'image', x: pt.x - iw / 2, y: pt.y - ih / 2, w: iw, h: ih, img: pendingInsertImg, opacity: styleState.opacity };
        p.items.push(item);
        selectedId = item.id;
        setMode('select');
        redrawOverlay();
        return;
      }

      // 7. STAMP (Dynamic with author + date/time)
      if (mode === 'stamp') {
        pushUndo(p);
        const sw = 0.28, sh = 0.09;
        const now = new Date();
        const stampAuthor = ($('#psStampAuthor', root)?.value || '').trim();
        const item = {
          id: uid(),
          type: 'stamp',
          x: pt.x - sw / 2,
          y: pt.y - sh / 2,
          w: sw,
          h: sh,
          label: styleState.stampLabel,
          color: styleState.stampColor,
          author: stampAuthor,
          date: `${now.toLocaleDateString('fr-FR')} ${now.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`,
          opacity: 0.88
        };
        p.items.push(item);
        selectedId = item.id;
        setMode('select');
        redrawOverlay();
        return;
      }

      // 8. NOTE
      if (mode === 'note') {
        openInlineTextEditor(pt.x, pt.y, '', (val) => {
          pushUndo(p);
          const item = { id: uid(), type: 'note', x: pt.x, y: pt.y, w: 0.22, h: 0.11, text: val, opacity: 0.96 };
          p.items.push(item);
          selectedId = item.id;
          redrawOverlay();
        }, 14);
        return;
      }

      // 8b. INTERACTIVE ACROFORM CHECKBOX (click to place)
      if (mode === 'form-check') {
        const fname = window.prompt('Nom de la case à cocher AcroForm :', `case_${p.items.length + 1}`);
        if (fname === null) return;
        pushUndo(p);
        const szW = 0.028;
        const szH = szW * (overlayCanvas.width / Math.max(1, overlayCanvas.height));
        const item = {
          id: uid(),
          type: 'form-check',
          fieldName: fname.trim() || `case_${p.items.length + 1}`,
          x: pt.x - szW / 2,
          y: pt.y - szH / 2,
          w: szW,
          h: szH,
          opacity: 1
        };
        p.items.push(item);
        selectedId = item.id;
        redrawOverlay();
        showToast('Case à cocher AcroForm interactive ajoutée !');
        return;
      }

      // 9. DRAG-DRAWN TOOLS (whiteout, blackout, highlight, shape, draw, link, measure, form-text)
      pointerActive = true;
      dragMode = 'draft';
      dragStart = pt;
      overlayCanvas.setPointerCapture(e.pointerId);
      if (mode === 'draw') {
        draftItem = { id: uid(), type: 'draw', points: [pt], widthNorm: Math.max(1.5, styleState.size / 6) / 780, color: styleState.color, opacity: styleState.opacity };
      } else if (mode === 'shape') {
        draftItem = {
          id: uid(),
          type: 'shape',
          shapeKind: styleState.shapeKind,
          fill: styleState.shapeFill,
          color: styleState.color,
          strokeNorm: Math.max(1.5, styleState.size / 6) / 780,
          opacity: styleState.opacity,
          x: pt.x,
          y: pt.y,
          w: 0,
          h: 0
        };
      } else if (mode === 'measure') {
        draftItem = {
          id: uid(),
          type: 'measure',
          color: '#2563eb',
          scale: Number($('#psMeasureScale', root)?.value || 1),
          opacity: 1,
          x: pt.x,
          y: pt.y,
          w: 0,
          h: 0
        };
      } else if (mode === 'link') {
        draftItem = { id: uid(), type: 'link', url: 'https://', opacity: 1, x: pt.x, y: pt.y, w: 0, h: 0 };
      } else if (mode === 'form-text') {
        draftItem = { id: uid(), type: 'form-text', fieldName: `champ_${p.items.length + 1}`, opacity: 1, x: pt.x, y: pt.y, w: 0, h: 0 };
      } else {
        draftItem = {
          id: uid(),
          type: mode,
          hlColor: styleState.highlightColor,
          opacity: mode === 'highlight' ? 1 : styleState.opacity,
          x: pt.x,
          y: pt.y,
          w: 0,
          h: 0
        };
      }
    });

    overlayCanvas.addEventListener('pointermove', (e) => {
      if (!pointerActive) return;
      const pt = getNorm(e);

      if (dragMode === 'move' && dragTarget) {
        const dx = pt.x - dragStart.x;
        const dy = pt.y - dragStart.y;
        if (dragTarget.type === 'draw' && dragOrigin.points) {
          dragTarget.points = dragOrigin.points.map((q) => ({ x: q.x + dx, y: q.y + dy }));
        } else {
          dragTarget.x = dragOrigin.x + dx;
          dragTarget.y = dragOrigin.y + dy;
        }
        redrawOverlay();
        return;
      }

      if (dragMode === 'resize' && dragTarget) {
        const dx = pt.x - dragStart.x;
        const dy = pt.y - dragStart.y;
        if (dragTarget.type === 'text') {
          dragTarget.sizeNorm = Math.max(0.012, Math.min(0.12, dragOrigin.sizeNorm + dy * 0.5));
        } else if (dragTarget.type === 'measure') {
          dragTarget.w = dragOrigin.w + dx;
          dragTarget.h = dragOrigin.h + dy;
        } else {
          dragTarget.w = Math.max(0.02, dragOrigin.w + dx);
          dragTarget.h = Math.max(0.015, dragOrigin.h + dy);
        }
        redrawOverlay();
        return;
      }

      if (dragMode === 'draft' && draftItem) {
        if (draftItem.type === 'draw') {
          draftItem.points.push(pt);
        } else if (draftItem.type === 'measure' || (draftItem.type === 'shape' && (draftItem.shapeKind === 'line' || draftItem.shapeKind === 'arrow'))) {
          draftItem.x = dragStart.x;
          draftItem.y = dragStart.y;
          draftItem.w = pt.x - dragStart.x;
          draftItem.h = pt.y - dragStart.y;
        } else {
          draftItem.x = Math.min(dragStart.x, pt.x);
          draftItem.y = Math.min(dragStart.y, pt.y);
          draftItem.w = Math.abs(pt.x - dragStart.x);
          draftItem.h = Math.abs(pt.y - dragStart.y);
        }
        redrawOverlay(draftItem);
      }
    });

    overlayCanvas.addEventListener('pointerup', () => {
      if (!pointerActive) return;
      pointerActive = false;
      const p = curPage();
      if (dragMode === 'draft' && draftItem && p) {
        const valid = draftItem.type === 'draw'
          ? draftItem.points.length > 1
          : (Math.abs(draftItem.w) > 0.005 || Math.abs(draftItem.h) > 0.005);
        if (valid) {
          let keep = true;
          if (draftItem.type === 'link') {
            const url = window.prompt('Adresse URL du lien hypertexte cliquable :', 'https://toolityy.com');
            if (!url || !url.trim()) keep = false;
            else draftItem.url = /^https?:\/\/|^mailto:/i.test(url.trim()) ? url.trim() : `https://${url.trim()}`;
          } else if (draftItem.type === 'form-text') {
            const fname = window.prompt('Nom du champ texte AcroForm :', draftItem.fieldName);
            if (fname === null) keep = false;
            else draftItem.fieldName = fname.trim() || draftItem.fieldName;
          }
          if (keep) {
            pushUndo(p);
            p.items.push(draftItem);
            selectedId = draftItem.id;
            if (draftItem.type === 'link') showToast('Lien hypertexte cliquable ajouté au PDF !');
            if (draftItem.type === 'form-text') showToast('Champ texte AcroForm interactif créé !');
          }
        }
        draftItem = null;
        redrawOverlay();
      }
      dragMode = null;
      dragTarget = null;
    });

    // =======================================================================
    // MODE & INSPECTOR BINDINGS
    // =======================================================================
    const HINTS = {
      select: 'Cliquez un élément pour le déplacer ou tirez son coin vert pour le redimensionner. Double-clic sur un texte pour éditer.',
      'edit-text': 'Cliquez directement sur n’importe quel mot existant du PDF pour le remplacer sur place.',
      text: 'Cliquez n’importe où sur la page pour écrire un nouveau bloc de texte.',
      sig: 'Validez votre signature ci-dessus, puis cliquez sur la page PDF pour la poser.',
      image: 'Importez une image/logo puis cliquez sur la page pour la placer.',
      stamp: 'Choisissez un tampon à droite (et un nom optionnel) puis cliquez sur la page.',
      check: 'Cliquez sur une case à cocher du PDF pour poser une coche ✓.',
      whiteout: 'Glissez un rectangle blanc pour effacer du texte existant.',
      blackout: 'Glissez un rectangle noir pour caviarder définitivement une information.',
      highlight: 'Glissez sur une ligne pour la surligner.',
      shape: 'Choisissez le type de forme à droite puis glissez sur la page.',
      draw: 'Dessinez librement au stylo sur la page.',
      note: 'Cliquez sur la page pour coller un post-it annoté.',
      link: 'Glissez une zone sur la page puis entrez une URL pour créer un vrai lien cliquable dans le PDF.',
      measure: 'Glissez entre deux points pour mesurer en mm/cm/m (réglez l’échelle 1:1 à 1:100 à droite).',
      'form-text': 'Glissez un rectangle pour créer un vrai champ texte AcroForm remplissable.',
      'form-check': 'Cliquez sur la page pour créer une vraie case à cocher interactive AcroForm.',
      table: 'Cliquez sur la page pour insérer un tableau éditable (double-clic pour modifier les cellules).'
    };

    function setMode(newMode) {
      if (!newMode) return;
      mode = newMode;
      $$('#psToolsBar .pdf-tool-btn[data-mode]', root).forEach((b) => b.classList.toggle('active', b.dataset.mode === newMode));
      $('#psToolHint', root).textContent = HINTS[newMode] || '';
      $('#psSigDrawer', root).style.display = newMode === 'sig' ? 'block' : 'none';
      $('#psShapeOpts', root).style.display = newMode === 'shape' ? 'flex' : 'none';
      $('#psHighlightOpts', root).style.display = newMode === 'highlight' ? 'flex' : 'none';
      $('#psStampOpts', root).style.display = newMode === 'stamp' ? 'flex' : 'none';
      overlayCanvas.style.cursor = newMode === 'select' ? 'default' : (newMode === 'text' || newMode === 'edit-text') ? 'text' : 'crosshair';
      if (newMode === 'image' && !pendingInsertImg) {
        $('#psInsertImgInput', root).click();
      }
    }

    $$('#psToolsBar .pdf-tool-btn[data-mode]', root).forEach((btn) => {
      btn.addEventListener('click', () => setMode(btn.dataset.mode));
    });

    // Mobile pane switcher (Éditeur / Pages / Options)
    $$('#psMobileTabs .tab-btn', root).forEach((btn) => {
      btn.addEventListener('click', () => {
        $$('#psMobileTabs .tab-btn', root).forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        $('#psStudioBody', root).dataset.mobilePane = btn.dataset.mpane;
      });
    });

    // 4-Tab Pro Inspector
    $$('.studio-inspector .tab-btn', root).forEach((btn) => {
      btn.addEventListener('click', () => {
        $$('.studio-inspector .tab-btn', root).forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        const t = btn.dataset.itab;
        $('#psInspectorProps', root).style.display = t === 'props' ? 'flex' : 'none';
        $('#psInspectorDoc', root).style.display = t === 'doc' ? 'flex' : 'none';
        $('#psInspectorSec', root).style.display = t === 'sec' ? 'flex' : 'none';
        $('#psInspectorPro', root).style.display = t === 'pro' ? 'flex' : 'none';
        if (t === 'pro') refreshCommentsList();
      });
    });

    // Grid & mm rulers toggle
    $('#psGridToggleBtn', root).addEventListener('click', (e) => {
      showGrid = !showGrid;
      e.currentTarget.classList.toggle('btn-primary', showGrid);
      redrawOverlay();
    });

    // Measure scale update for selected measure item
    $('#psMeasureScale', root).addEventListener('change', (e) => {
      const p = curPage();
      if (!p || !selectedId) return;
      const it = p.items.find((x) => x.id === selectedId);
      if (it && it.type === 'measure') {
        it.scale = Number(e.target.value || 1);
        redrawOverlay();
      }
    });

    // Color swatches & Google Docs <-> Inspector sync
    function syncFormatButtonsUI() {
      const b1 = $('#psBoldBtn', root), b2 = $('#psTopBoldBtn', root);
      const i1 = $('#psItalicBtn', root), i2 = $('#psTopItalicBtn', root);
      const u1 = $('#psUnderlineBtn', root), u2 = $('#psTopUnderlineBtn', root);
      const bg1 = $('#psTextBgBtn', root), bg2 = $('#psTopTextBgBtn', root);
      if (b1) b1.classList.toggle('btn-primary', styleState.bold);
      if (b2) b2.classList.toggle('active', styleState.bold);
      if (i1) i1.classList.toggle('btn-primary', styleState.italic);
      if (i2) i2.classList.toggle('active', styleState.italic);
      if (u1) u1.classList.toggle('btn-primary', styleState.underline);
      if (u2) u2.classList.toggle('active', styleState.underline);
      if (bg1) bg1.classList.toggle('btn-primary', styleState.textBg);
      if (bg2) bg2.classList.toggle('active', styleState.textBg);
      $$('[data-align]', root).forEach((b) => b.classList.toggle('btn-primary', b.dataset.align === styleState.align));
      $$('[data-talign]', root).forEach((b) => b.classList.toggle('active', b.dataset.talign === styleState.align));
      const f1 = $('#psFontFamily', root), f2 = $('#psTopFont', root);
      if (f1 && f1.value !== styleState.fontFamily) f1.value = styleState.fontFamily;
      if (f2 && f2.value !== styleState.fontFamily) f2.value = styleState.fontFamily;
      const sz = $('#psSize', root), sv = $('#psSizeVal', root), tsv = $('#psTopSizeVal', root);
      if (sz) sz.value = styleState.size;
      if (sv) sv.textContent = styleState.size;
      if (tsv) tsv.textContent = styleState.size;
      const c1 = $('#psCustomColor', root), c2 = $('#psTopColor', root);
      if (c1) c1.value = styleState.color;
      if (c2) c2.value = styleState.color;
    }

    function applyStyleToSelected() {
      const p = curPage();
      if (!p || !selectedId) return;
      const it = p.items.find((x) => x.id === selectedId);
      if (!it) return;
      it.color = styleState.color;
      it.opacity = styleState.opacity;
      if (it.type === 'text') {
        it.fontFamily = styleState.fontFamily;
        it.bold = styleState.bold;
        it.italic = styleState.italic;
        it.underline = styleState.underline;
        it.align = styleState.align;
        it.textBg = styleState.textBg;
        it.sizeNorm = styleState.size / 780;
      } else if (it.type === 'table') {
        it.headerBg = styleState.color;
        it.fontFamily = styleState.fontFamily;
      }
      redrawOverlay();
    }

    $$('#psInspectorProps .color-swatch[data-color]', root).forEach((sw) => {
      sw.addEventListener('click', () => {
        $$('#psInspectorProps .color-swatch[data-color]', root).forEach((s) => s.classList.remove('active'));
        sw.classList.add('active');
        styleState.color = sw.dataset.color;
        syncFormatButtonsUI();
        applyStyleToSelected();
      });
    });

    $('#psCustomColor', root).addEventListener('input', (e) => {
      styleState.color = e.target.value;
      syncFormatButtonsUI();
      applyStyleToSelected();
    });
    $('#psTopColor', root).addEventListener('input', (e) => {
      styleState.color = e.target.value;
      syncFormatButtonsUI();
      applyStyleToSelected();
    });

    const toggleBold = () => { styleState.bold = !styleState.bold; syncFormatButtonsUI(); applyStyleToSelected(); };
    const toggleItalic = () => { styleState.italic = !styleState.italic; syncFormatButtonsUI(); applyStyleToSelected(); };
    const toggleUnderline = () => { styleState.underline = !styleState.underline; syncFormatButtonsUI(); applyStyleToSelected(); };
    const toggleTextBg = () => { styleState.textBg = !styleState.textBg; syncFormatButtonsUI(); applyStyleToSelected(); };
    const setAlign = (al) => { styleState.align = al; syncFormatButtonsUI(); applyStyleToSelected(); };
    const setFontSize = (next) => { styleState.size = Math.max(8, Math.min(64, next)); syncFormatButtonsUI(); applyStyleToSelected(); };

    $('#psFontFamily', root).addEventListener('change', (e) => { styleState.fontFamily = e.target.value; syncFormatButtonsUI(); applyStyleToSelected(); });
    $('#psTopFont', root).addEventListener('change', (e) => { styleState.fontFamily = e.target.value; syncFormatButtonsUI(); applyStyleToSelected(); });
    $('#psBoldBtn', root).addEventListener('click', toggleBold);
    $('#psTopBoldBtn', root).addEventListener('click', toggleBold);
    $('#psItalicBtn', root).addEventListener('click', toggleItalic);
    $('#psTopItalicBtn', root).addEventListener('click', toggleItalic);
    $('#psUnderlineBtn', root).addEventListener('click', toggleUnderline);
    $('#psTopUnderlineBtn', root).addEventListener('click', toggleUnderline);
    $('#psTextBgBtn', root).addEventListener('click', toggleTextBg);
    $('#psTopTextBgBtn', root).addEventListener('click', toggleTextBg);
    $$('[data-align]', root).forEach((b) => b.addEventListener('click', () => setAlign(b.dataset.align)));
    $$('[data-talign]', root).forEach((b) => b.addEventListener('click', () => setAlign(b.dataset.talign)));
    $('#psSize', root).addEventListener('input', (e) => setFontSize(parseInt(e.target.value, 10)));
    $('#psSizeDecBtn', root).addEventListener('click', () => setFontSize(styleState.size - 2));
    $('#psSizeIncBtn', root).addEventListener('click', () => setFontSize(styleState.size + 2));
    $('#psOpacity', root).addEventListener('input', (e) => { styleState.opacity = parseInt(e.target.value, 10) / 100; $('#psOpacityVal', root).textContent = `${e.target.value}%`; applyStyleToSelected(); });
    $('#psItemRot', root).addEventListener('input', (e) => {
      const deg = parseInt(e.target.value, 10) || 0;
      $('#psItemRotVal', root).textContent = `${deg}°`;
      const p = curPage();
      if (!p || !selectedId) return;
      const it = p.items.find((x) => x.id === selectedId);
      if (it) { it.rotDeg = deg; redrawOverlay(); }
    });
    $('#psShapeKind', root).addEventListener('change', (e) => { styleState.shapeKind = e.target.value; });
    $('#psShapeFill', root).addEventListener('change', (e) => { styleState.shapeFill = e.target.checked; });

    $$('#psHighlightOpts .color-swatch', root).forEach((sw) => {
      sw.addEventListener('click', () => {
        $$('#psHighlightOpts .color-swatch', root).forEach((s) => s.classList.remove('active'));
        sw.classList.add('active');
        styleState.highlightColor = sw.dataset.hl;
      });
    });

    $$('#psStampGrid .stamp-btn', root).forEach((btn) => {
      btn.addEventListener('click', () => {
        $$('#psStampGrid .stamp-btn', root).forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        styleState.stampLabel = btn.dataset.stamp;
        styleState.stampColor = btn.dataset.scolor;
      });
    });

    // Selected item duplicate / delete
    function deleteSelectedItem() {
      const p = curPage();
      if (!p || !selectedId) return;
      const idx = p.items.findIndex((x) => x.id === selectedId);
      if (idx === -1) return;
      pushUndo(p);
      p.items.splice(idx, 1);
      selectedId = null;
      redrawOverlay();
    }

    $('#psDelItemBtn', root).addEventListener('click', deleteSelectedItem);
    $('#psDupItemBtn', root).addEventListener('click', () => {
      const p = curPage();
      if (!p || !selectedId) return;
      const orig = p.items.find((x) => x.id === selectedId);
      if (!orig) return;
      pushUndo(p);
      const copy = { ...orig, id: uid(), x: (orig.x || 0) + 0.025, y: (orig.y || 0) + 0.025 };
      if (orig.points) copy.points = orig.points.map((q) => ({ x: q.x + 0.025, y: q.y + 0.025 }));
      p.items.push(copy);
      selectedId = copy.id;
      redrawOverlay();
    });

    // Image upload for insert — places IMMEDIATELY on the page (1-click UX!)
    $('#psInsertImgInput', root).addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      const url = URL.createObjectURL(f);
      pendingInsertImg = await loadImg(url);
      URL.revokeObjectURL(url);
      const p = curPage();
      if (p) {
        pushUndo(p);
        const ratio = pendingInsertImg.naturalWidth / Math.max(1, pendingInsertImg.naturalHeight);
        const iw = 0.36;
        const ih = Math.min(0.55, (iw * (overlayCanvas.width / Math.max(1, overlayCanvas.height))) / ratio);
        const item = { id: uid(), type: 'image', x: (1 - iw) / 2, y: 0.25, w: iw, h: ih, img: pendingInsertImg, opacity: 1 };
        p.items.push(item);
        selectedId = item.id;
        pendingInsertImg = null;
        setMode('select');
        redrawOverlay();
        showToast('Image insérée ! Glissez-la ou tirez le coin vert pour la redimensionner.');
      }
      e.target.value = '';
    });

    // =======================================================================
    // SIGNATURE PAD (DRAW / TYPE / UPLOAD)
    // =======================================================================
    let sigTab = 'draw';
    const sigPad = $('#psSigPad', root);
    const sigCtx = sigPad.getContext('2d');
    const sigTypeCanvas = $('#psSigTypePreview', root);
    const sigTypeCtx = sigTypeCanvas.getContext('2d');
    let sigDrawing = false;

    function renderTypedSig() {
      const txt = $('#psSigTypeInput', root).value || 'Signature';
      sigTypeCtx.clearRect(0, 0, sigTypeCanvas.width, sigTypeCanvas.height);
      sigTypeCtx.fillStyle = styleState.color;
      sigTypeCtx.font = 'italic 600 92px "Brush Script MT", "Segoe Script", Georgia, serif';
      sigTypeCtx.textAlign = 'center';
      sigTypeCtx.textBaseline = 'middle';
      sigTypeCtx.fillText(txt, sigTypeCanvas.width / 2, sigTypeCanvas.height / 2);
    }

    $$('#psSigDrawer .tab-btn', root).forEach((btn) => {
      btn.addEventListener('click', () => {
        $$('#psSigDrawer .tab-btn', root).forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        sigTab = btn.dataset.stab;
        $('#psSigDrawPane', root).style.display = sigTab === 'draw' ? 'block' : 'none';
        $('#psSigTypePane', root).style.display = sigTab === 'type' ? 'block' : 'none';
        $('#psSigUploadPane', root).style.display = sigTab === 'upload' ? 'block' : 'none';
        if (sigTab === 'type') renderTypedSig();
      });
    });

    $('#psSigTypeInput', root).addEventListener('input', renderTypedSig);

    sigPad.addEventListener('pointerdown', (e) => {
      sigPad.setPointerCapture(e.pointerId);
      sigDrawing = true;
      const r = sigPad.getBoundingClientRect();
      sigCtx.strokeStyle = styleState.color;
      sigCtx.lineWidth = 5;
      sigCtx.lineCap = 'round';
      sigCtx.lineJoin = 'round';
      sigCtx.beginPath();
      sigCtx.moveTo(((e.clientX - r.left) / r.width) * sigPad.width, ((e.clientY - r.top) / r.height) * sigPad.height);
    });
    sigPad.addEventListener('pointermove', (e) => {
      if (!sigDrawing) return;
      const r = sigPad.getBoundingClientRect();
      sigCtx.lineTo(((e.clientX - r.left) / r.width) * sigPad.width, ((e.clientY - r.top) / r.height) * sigPad.height);
      sigCtx.stroke();
    });
    sigPad.addEventListener('pointerup', () => { sigDrawing = false; });

    $('#psSigClear', root).addEventListener('click', () => sigCtx.clearRect(0, 0, sigPad.width, sigPad.height));
    $('#psSigClose', root).addEventListener('click', () => { $('#psSigDrawer', root).style.display = 'none'; });

    function cropCanvasToDataUrl(canvasEl) {
      const ctx = canvasEl.getContext('2d');
      const d = ctx.getImageData(0, 0, canvasEl.width, canvasEl.height).data;
      let minX = canvasEl.width, minY = canvasEl.height, maxX = 0, maxY = 0;
      for (let y = 0; y < canvasEl.height; y++) {
        for (let x = 0; x < canvasEl.width; x++) {
          if (d[(y * canvasEl.width + x) * 4 + 3] > 10) {
            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX <= minX || maxY <= minY) return null;
      const pad = 10;
      const cw = Math.min(canvasEl.width, maxX - minX + pad * 2);
      const ch = Math.min(canvasEl.height, maxY - minY + pad * 2);
      const out = document.createElement('canvas');
      out.width = cw;
      out.height = ch;
      out.getContext('2d').drawImage(canvasEl, Math.max(0, minX - pad), Math.max(0, minY - pad), cw, ch, 0, 0, cw, ch);
      return out.toDataURL('image/png');
    }

    $('#psSigApply', root).addEventListener('click', async () => {
      let dataUrl = null;
      if (sigTab === 'draw') dataUrl = cropCanvasToDataUrl(sigPad);
      else if (sigTab === 'type') { renderTypedSig(); dataUrl = cropCanvasToDataUrl(sigTypeCanvas); }
      else {
        const f = $('#psSigFileInput', root).files?.[0];
        if (f) {
          dataUrl = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(f); });
        }
      }
      if (!dataUrl) return showToast('Créez ou importez une signature d’abord.');
      savedSigImg = await loadImg(dataUrl);
      savedSigRatio = savedSigImg.naturalWidth / Math.max(1, savedSigImg.naturalHeight);
      try { localStorage.setItem(SIG_STORAGE_KEY, dataUrl); } catch {}
      $('#psSigDrawer', root).style.display = 'none';
      showToast('Signature enregistrée ! Cliquez sur la page PDF pour la poser.');
    });

    // =======================================================================
    // UNDO / REDO / ZOOM / KEYBOARD SHORTCUTS / SEARCH
    // =======================================================================
    function doUndo() {
      const p = curPage();
      if (!p || !p.undoStack.length) return;
      p.redoStack.push(cloneItems(p.items));
      p.items = p.undoStack.pop();
      selectedId = null;
      updateUndoRedoUI();
      redrawOverlay();
    }

    function doRedo() {
      const p = curPage();
      if (!p || !p.redoStack.length) return;
      p.undoStack.push(cloneItems(p.items));
      p.items = p.redoStack.pop();
      selectedId = null;
      updateUndoRedoUI();
      redrawOverlay();
    }

    $('#psUndoBtn', root).addEventListener('click', doUndo);
    $('#psRedoBtn', root).addEventListener('click', doRedo);

    $('#psZoomIn', root).addEventListener('click', () => {
      zoom = Math.min(2.2, +(zoom + 0.15).toFixed(2));
      $('#psZoomLabel', root).textContent = `${Math.round(zoom * 100)}%`;
      renderActivePage();
    });
    $('#psZoomOut', root).addEventListener('click', () => {
      zoom = Math.max(0.55, +(zoom - 0.15).toFixed(2));
      $('#psZoomLabel', root).textContent = `${Math.round(zoom * 100)}%`;
      renderActivePage();
    });

    // =======================================================================
    // GOOGLE DOCS × ADOBE PRO FEATURES (TABLES, MENUS, FULLSCREEN, PRINT, TEMPLATES, PARAPHE, LAYERS)
    // =======================================================================
    function openTableEditorModal(item) {
      if (!item || item.type !== 'table') return;
      const p = curPage();
      const backdrop = document.createElement('div');
      backdrop.className = 'gdoc-modal-backdrop';
      let rows = (item.rows || [['Col 1', 'Col 2'], ['', '']]).map((r) => [...r]);
      let headerBg = item.headerBg || '#1d4ed8';

      const renderModal = () => {
        const cCount = rows[0] ? rows[0].length : 2;
        backdrop.innerHTML = `
          <div class="gdoc-modal-card">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
              <strong style="font-size:1rem;">▦ Éditeur de tableau</strong>
              <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                <label style="font-size:0.78rem;display:flex;align-items:center;gap:5px;">
                  <span>En-tête :</span>
                  <input type="color" id="gdocTblColor" value="${escapeHtml(headerBg)}" style="width:26px;height:24px;border:none;background:none;cursor:pointer;" />
                </label>
                <button type="button" class="btn btn-sm" id="gdocTblAddRow">+ Ligne</button>
                <button type="button" class="btn btn-sm" id="gdocTblDelRow">− Ligne</button>
                <button type="button" class="btn btn-sm" id="gdocTblAddCol">+ Col.</button>
                <button type="button" class="btn btn-sm" id="gdocTblDelCol">− Col.</button>
              </div>
            </div>
            <table class="gdoc-table-grid-edit">
              <tbody>
                ${rows.map((row, ri) => `<tr>${row.map((val, ci) => `<td><input type="text" data-r="${ri}" data-c="${ci}" value="${escapeHtml(val)}" style="${ri === 0 ? 'font-weight:700;' : ''}" /></td>`).join('')}</tr>`).join('')}
              </tbody>
            </table>
            <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px;">
              <button type="button" class="btn btn-sm" id="gdocTblCancel">Annuler</button>
              <button type="button" class="btn btn-sm btn-primary" id="gdocTblApply">✓ Appliquer au PDF</button>
            </div>
          </div>
        `;
        backdrop.querySelectorAll('input[data-r]').forEach((inp) => {
          inp.addEventListener('input', () => {
            rows[Number(inp.dataset.r)][Number(inp.dataset.c)] = inp.value;
          });
        });
        backdrop.querySelector('#gdocTblColor').addEventListener('input', (e) => { headerBg = e.target.value; });
        backdrop.querySelector('#gdocTblAddRow').addEventListener('click', () => {
          if (rows.length >= 16) return;
          rows.push(new Array(cCount).fill(''));
          renderModal();
        });
        backdrop.querySelector('#gdocTblDelRow').addEventListener('click', () => {
          if (rows.length <= 2) return;
          rows.pop();
          renderModal();
        });
        backdrop.querySelector('#gdocTblAddCol').addEventListener('click', () => {
          if (cCount >= 8) return;
          rows.forEach((r, idx) => r.push(idx === 0 ? `Col ${cCount + 1}` : ''));
          renderModal();
        });
        backdrop.querySelector('#gdocTblDelCol').addEventListener('click', () => {
          if (cCount <= 2) return;
          rows.forEach((r) => r.pop());
          renderModal();
        });
        backdrop.querySelector('#gdocTblCancel').addEventListener('click', () => backdrop.remove());
        backdrop.querySelector('#gdocTblApply').addEventListener('click', () => {
          if (p) pushUndo(p);
          item.rows = rows.map((r) => [...r]);
          item.headerBg = headerBg;
          item.h = Math.max(0.08, Math.min(0.75, rows.length * 0.048));
          backdrop.remove();
          redrawOverlay();
          showToast('Tableau mis à jour !');
        });
      };
      backdrop.addEventListener('click', (e) => { if (e.target === backdrop) backdrop.remove(); });
      renderModal();
      document.body.appendChild(backdrop);
    }

    function bringSelectedToFront() {
      const p = curPage();
      if (!p || !selectedId) return;
      const idx = p.items.findIndex((x) => x.id === selectedId);
      if (idx < 0 || idx === p.items.length - 1) return;
      pushUndo(p);
      const [it] = p.items.splice(idx, 1);
      p.items.push(it);
      redrawOverlay();
    }

    function sendSelectedToBack() {
      const p = curPage();
      if (!p || !selectedId) return;
      const idx = p.items.findIndex((x) => x.id === selectedId);
      if (idx <= 0) return;
      pushUndo(p);
      const [it] = p.items.splice(idx, 1);
      p.items.unshift(it);
      redrawOverlay();
    }

    function centerSelected(axis) {
      const p = curPage();
      if (!p || !selectedId) return;
      const it = p.items.find((x) => x.id === selectedId);
      if (!it || it.type === 'draw') return;
      pushUndo(p);
      const b = getItemBounds(it, overlayCanvas.width, overlayCanvas.height, overlayCtx);
      const normW = b.w / Math.max(1, overlayCanvas.width);
      const normH = b.h / Math.max(1, overlayCanvas.height);
      if (axis === 'h') it.x = Math.max(0.02, (1 - normW) / 2);
      if (axis === 'v') it.y = Math.max(0.02, (1 - normH) / 2);
      redrawOverlay();
    }

    function insertTodayDate() {
      const p = curPage();
      if (!p) return;
      pushUndo(p);
      const lang = (window.__AR_LANG__ || document.documentElement.lang || 'fr');
      let dateStr;
      try { dateStr = new Date().toLocaleDateString(lang); } catch { dateStr = new Date().toLocaleDateString('fr-FR'); }
      const item = {
        id: uid(),
        type: 'text',
        x: 0.68,
        y: 0.08,
        text: dateStr,
        sizeNorm: styleState.size / 780,
        color: styleState.color,
        fontFamily: styleState.fontFamily,
        bold: styleState.bold,
        italic: styleState.italic,
        underline: styleState.underline,
        align: 'left',
        rotDeg: 0,
        textBg: true,
        opacity: 1
      };
      p.items.push(item);
      selectedId = item.id;
      setMode('select');
      redrawOverlay();
      showToast('Date du jour insérée ! Déplacez-la où vous voulez.');
    }

    function parapheAllPages() {
      if (!pages.length) return;
      const initials = window.prompt('Initiales / Paraphe à apposer en bas de chaque page :', 'J.D.');
      if (!initials || !initials.trim()) return;
      const txt = initials.trim();
      pages.forEach((pg) => {
        pushUndo(pg);
        pg.items.push({
          id: uid(),
          type: 'text',
          x: 0.84,
          y: 0.92,
          text: txt,
          sizeNorm: 20 / 780,
          color: '#1d4ed8',
          fontFamily: '"Segoe Script", "Brush Script MT", cursive',
          bold: true,
          italic: true,
          underline: false,
          align: 'right',
          rotDeg: -6,
          textBg: false,
          opacity: 0.92
        });
      });
      redrawOverlay();
      showToast(`Paraphe "${txt}" apposé sur ${pages.length} page(s) !`);
    }

    function toggleFullscreen() {
      const shell = $('#psStudio', root);
      const btn = $('#psFullscreenBtn', root);
      if (!shell) return;
      const on = shell.classList.toggle('is-fullscreen');
      document.body.style.overflow = on ? 'hidden' : '';
      if (btn) btn.textContent = on ? '✕ Quitter plein écran' : '⛶ Plein écran';
      setTimeout(() => renderActivePage(), 60);
    }

    function fitZoomToViewport() {
      const vpEl = $('#psViewport', root);
      if (!vpEl) return;
      const avail = Math.max(320, vpEl.clientWidth - (showRulers ? 76 : 44));
      zoom = Math.max(0.55, Math.min(1.85, +(avail / 780).toFixed(2)));
      $('#psZoomLabel', root).textContent = `${Math.round(zoom * 100)}%`;
      renderActivePage();
    }

    async function printDocument() {
      if (!pages.length) return;
      showToast('Préparation de l’impression haute définition…');
      const imgs = [];
      for (let i = 0; i < pages.length; i++) {
        const p = pages[i];
        const c = document.createElement('canvas');
        if (p.blankA4) {
          c.width = 1190; c.height = 1684;
          const ctx = c.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, c.width, c.height);
          drawPagePattern(ctx, c.width, c.height, p.pageStyle);
        } else {
          const pdfPage = await sources[p.sourceIdx].pdfJsDoc.getPage(p.origIndex + 1);
          const rot = (pdfPage.rotate + p.extraRot) % 360;
          const vp = pdfPage.getViewport({ scale: 2, rotation: rot });
          c.width = Math.round(vp.width); c.height = Math.round(vp.height);
          await pdfPage.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
        }
        const ann = document.createElement('canvas');
        ann.width = c.width; ann.height = c.height;
        drawAnnotations(ann.getContext('2d'), p.items, ann.width, ann.height, { forExport: true, pagePt: currentPagePt });
        c.getContext('2d').drawImage(ann, 0, 0);
        imgs.push(c.toDataURL('image/png'));
      }
      const iframe = document.createElement('iframe');
      iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
      document.body.appendChild(iframe);
      const doc = iframe.contentWindow.document;
      doc.open();
      doc.write(`<!DOCTYPE html><html><head><title>${escapeHtml(baseName)}</title><style>@page{margin:0;}body{margin:0;}img{display:block;width:100%;page-break-after:always;}</style></head><body>${imgs.map((s) => `<img src="${s}" />`).join('')}</body></html>`);
      doc.close();
      setTimeout(() => {
        iframe.contentWindow.focus();
        iframe.contentWindow.print();
        setTimeout(() => iframe.remove(), 2000);
      }, 350);
    }

    async function createFromTemplate(tplKey) {
      const doc = await window.PDFLib.PDFDocument.create();
      doc.addPage([595.28, 841.89]);
      const bytes = await doc.save();
      const names = { letter: 'lettre-officielle.pdf', contract: 'contrat-accord.pdf', notes: 'compte-rendu.pdf', table: 'tableau-budget.pdf' };
      await loadPdfBuffer(bytes.buffer, names[tplKey] || 'document.pdf', false);
      const p = curPage();
      if (!p) return;
      p.blankA4 = true;
      const today = new Date().toLocaleDateString('fr-FR');
      const mkTxt = (x, y, text, size, opts = {}) => ({
        id: uid(), type: 'text', x, y, text, sizeNorm: size / 780,
        color: opts.color || '#0f172a', fontFamily: opts.font || '"Inter", "Segoe UI", sans-serif',
        bold: !!opts.bold, italic: !!opts.italic, underline: !!opts.underline,
        align: opts.align || 'left', rotDeg: 0, textBg: false, opacity: 1
      });
      if (tplKey === 'letter') {
        p.items.push(
          mkTxt(0.08, 0.07, 'Prénom NOM\n12 Rue de la Liberté, 75001 Paris\ncontact@exemple.com', 14),
          mkTxt(0.58, 0.14, `Destinataire / Société\nAdresse du destinataire\nLe ${today}`, 14),
          mkTxt(0.08, 0.27, 'Objet : Lettre officielle — À compléter', 17, { bold: true, underline: true, color: '#1d4ed8' }),
          mkTxt(0.08, 0.34, 'Madame, Monsieur,\n\nDouble-cliquez sur ce bloc pour rédiger votre lettre officielle.\nVous pouvez modifier la police, la taille, l’alignement et ajouter\nvotre signature manuscrite en un clic.\n\nJe vous prie d’agréer, Madame, Monsieur, mes salutations distinguées.', 15),
          mkTxt(0.62, 0.72, 'Signature :', 14, { bold: true })
        );
      } else if (tplKey === 'contract') {
        p.items.push(
          mkTxt(0.18, 0.06, 'CONTRAT DE PRESTATION / ACCORD', 22, { bold: true, color: '#1d4ed8' }),
          mkTxt(0.08, 0.14, `Date : ${today} — Entre les soussignés :\n• Partie A : [Nom / Société A]\n• Partie B : [Nom / Société B]`, 14),
          mkTxt(0.08, 0.26, 'Article 1 — Objet de l’accord', 15, { bold: true, underline: true }),
          mkTxt(0.08, 0.30, 'Double-cliquez pour détailler les prestations, délais et engagements convenus.', 13),
          {
            id: uid(), type: 'table', x: 0.08, y: 0.38, w: 0.84, h: 0.19, headerBg: '#1e3a8a',
            fontFamily: '"Inter", "Segoe UI", sans-serif', sizeNorm: 0.016, opacity: 1,
            rows: [['Prestation / Lot', 'Échéance', 'Montant TTC'], ['Phase 1 — Conception', '15 jours', '1 200 €'], ['Phase 2 — Livraison', '30 jours', '1 800 €'], ['Total convenu', '', '3 000 €']]
          },
          mkTxt(0.08, 0.72, 'Bon pour accord — Partie A :', 14, { bold: true }),
          mkTxt(0.55, 0.72, 'Bon pour accord — Partie B :', 14, { bold: true })
        );
      } else if (tplKey === 'notes') {
        p.pageStyle = 'lined';
        p.items.push(
          mkTxt(0.15, 0.04, `Compte-rendu de réunion — ${today}`, 20, { bold: true, color: '#1d4ed8' }),
          mkTxt(0.15, 0.11, 'Participants : …\n\n1. Points abordés :\n- …\n\n2. Décisions & prochaines étapes :\n- …', 15)
        );
      } else if (tplKey === 'table') {
        p.items.push(
          mkTxt(0.08, 0.07, `Tableau Récapitulatif / Budget — ${today}`, 21, { bold: true, color: '#0f172a' }),
          {
            id: uid(), type: 'table', x: 0.08, y: 0.15, w: 0.84, h: 0.28, headerBg: '#059669',
            fontFamily: '"Inter", "Segoe UI", sans-serif', sizeNorm: 0.017, opacity: 1,
            rows: [
              ['Poste / Désignation', 'Catégorie', 'Quantité', 'Total'],
              ['Ligne 1', 'Général', '1', '250 €'],
              ['Ligne 2', 'Service', '2', '500 €'],
              ['Ligne 3', 'Option', '1', '150 €'],
              ['TOTAL', '', '4', '900 €']
            ]
          },
          mkTxt(0.08, 0.47, 'Astuce : double-cliquez sur le tableau ci-dessus pour modifier toutes les cellules, ajouter des lignes ou des colonnes.', 12, { italic: true, color: '#64748b' })
        );
      }
      renderThumbnails();
      renderActivePage();
    }

    // Bind new Google Docs × Adobe Pro controls
    $$('[data-gdoc-tpl]', root).forEach((btn) => {
      btn.addEventListener('click', () => createFromTemplate(btn.dataset.gdocTpl));
    });

    $('#psDocNameInput', root).addEventListener('input', (e) => {
      const clean = e.target.value.trim().replace(/\.pdf$/i, '');
      if (clean) baseName = clean;
    });

    $('#psBringFrontBtn', root).addEventListener('click', bringSelectedToFront);
    $('#psSendBackBtn', root).addEventListener('click', sendSelectedToBack);
    $('#psCenterHBtn', root).addEventListener('click', () => centerSelected('h'));
    $('#psCenterVBtn', root).addEventListener('click', () => centerSelected('v'));
    $('#psEditTableBtn', root).addEventListener('click', () => {
      const p = curPage();
      const it = p && selectedId ? p.items.find((x) => x.id === selectedId) : null;
      if (it && it.type === 'table') openTableEditorModal(it);
    });
    function openChartEditorModal(existingItem = null) {
      const p = curPage();
      if (!p) return;
      const backdrop = document.createElement('div');
      backdrop.className = 'gdoc-modal-backdrop';
      let chartType = existingItem ? existingItem.chartType : 'bar';
      let title = existingItem ? existingItem.title : 'Ventes mensuelles 2026';
      let data = existingItem && existingItem.data
        ? existingItem.data.map((d) => ({ ...d }))
        : [{ label: 'Jan', val: 45 }, { label: 'Fév', val: 72 }, { label: 'Mar', val: 64 }, { label: 'Avr', val: 95 }];

      const render = () => {
        backdrop.innerHTML = `
          <div class="gdoc-modal-card">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
              <strong style="font-size:1rem;">📊 Créateur de Graphique</strong>
              <div style="display:flex;gap:6px;">
                <select id="gdocChType" class="select" style="width:auto;padding:5px 8px;font-size:0.8rem;">
                  <option value="bar" ${chartType === 'bar' ? 'selected' : ''}>Histogramme (Barres)</option>
                  <option value="line" ${chartType === 'line' ? 'selected' : ''}>Courbe (Ligne)</option>
                  <option value="pie" ${chartType === 'pie' ? 'selected' : ''}>Camembert (Secteurs)</option>
                </select>
                <button type="button" class="btn btn-sm" id="gdocChAdd">+ Donnée</button>
              </div>
            </div>
            <div class="field" style="margin-bottom:10px;">
              <label>Titre du graphique</label>
              <input class="input" id="gdocChTitle" value="${escapeHtml(title)}" />
            </div>
            <div style="display:flex;flex-direction:column;gap:6px;max-height:240px;overflow:auto;">
              ${data.map((d, i) => `
                <div style="display:grid;grid-template-columns:1fr 110px 34px;gap:6px;">
                  <input class="input" data-ci="${i}" data-ck="label" value="${escapeHtml(d.label)}" placeholder="Étiquette" style="padding:5px 8px;font-size:0.82rem;" />
                  <input class="input" type="number" data-ci="${i}" data-ck="val" value="${escapeHtml(d.val)}" placeholder="Valeur" style="padding:5px 8px;font-size:0.82rem;" />
                  <button type="button" class="btn btn-sm btn-danger" data-cdel="${i}">✕</button>
                </div>
              `).join('')}
            </div>
            <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px;">
              <button type="button" class="btn btn-sm" id="gdocChCancel">Annuler</button>
              <button type="button" class="btn btn-sm btn-primary" id="gdocChApply">✓ Insérer le graphique</button>
            </div>
          </div>
        `;
        backdrop.querySelector('#gdocChType').addEventListener('change', (e) => { chartType = e.target.value; });
        backdrop.querySelector('#gdocChTitle').addEventListener('input', (e) => { title = e.target.value; });
        backdrop.querySelectorAll('input[data-ci]').forEach((inp) => {
          inp.addEventListener('input', () => {
            const idx = Number(inp.dataset.ci);
            data[idx][inp.dataset.ck] = inp.dataset.ck === 'val' ? Number(inp.value) : inp.value;
          });
        });
        backdrop.querySelectorAll('button[data-cdel]').forEach((btn) => {
          btn.addEventListener('click', () => {
            if (data.length <= 2) return;
            data.splice(Number(btn.dataset.cdel), 1);
            render();
          });
        });
        backdrop.querySelector('#gdocChAdd').addEventListener('click', () => {
          if (data.length >= 12) return;
          data.push({ label: `Cat ${data.length + 1}`, val: 50 });
          render();
        });
        backdrop.querySelector('#gdocChCancel').addEventListener('click', () => backdrop.remove());
        backdrop.querySelector('#gdocChApply').addEventListener('click', () => {
          pushUndo(p);
          if (existingItem) {
            existingItem.chartType = chartType;
            existingItem.title = title;
            existingItem.data = data.map((d) => ({ ...d }));
          } else {
            const it = {
              id: uid(), type: 'chart', chartType, title,
              data: data.map((d) => ({ ...d })),
              x: 0.12, y: 0.22, w: 0.76, h: 0.34, opacity: 1
            };
            p.items.push(it);
            selectedId = it.id;
          }
          setMode('select');
          backdrop.remove();
          redrawOverlay();
          showToast('Graphique inséré ! Double-cliquez dessus pour modifier les valeurs.');
        });
      };
      backdrop.addEventListener('click', (e) => { if (e.target === backdrop) backdrop.remove(); });
      render();
      document.body.appendChild(backdrop);
    }

    $('#psInsertChartBtn', root).addEventListener('click', () => openChartEditorModal(null));
    $('#psQuickTextBoxBtn', root).addEventListener('click', () => {
      const p = curPage();
      if (!p) return;
      const dispW = overlayCanvas.getBoundingClientRect().width || 700;
      const sizeNorm = styleState.size / 780;
      openInlineTextEditor(0.12, 0.15, '', (val) => {
        pushUndo(p);
        const item = {
          id: uid(), type: 'text', x: 0.12, y: 0.15, text: val, sizeNorm,
          color: styleState.color, fontFamily: styleState.fontFamily,
          bold: styleState.bold, italic: styleState.italic, underline: styleState.underline,
          align: styleState.align, rotDeg: 0, textBg: styleState.textBg, opacity: styleState.opacity
        };
        p.items.push(item);
        selectedId = item.id;
        setMode('select');
        redrawOverlay();
      }, sizeNorm * dispW);
    });

    $('#psInsertDateBtn', root).addEventListener('click', insertTodayDate);
    $('#psParapheAllBtn', root).addEventListener('click', parapheAllPages);
    $('#psFullscreenBtn', root).addEventListener('click', toggleFullscreen);
    $('#psPrintBtn', root).addEventListener('click', printDocument);
    $('#psZoomFitBtn', root).addEventListener('click', fitZoomToViewport);

    $('#psPrevPageBtn', root).addEventListener('click', () => {
      if (activePageIdx > 0) { activePageIdx--; selectedId = null; renderThumbnails(); renderActivePage(); }
    });
    $('#psNextPageBtn', root).addEventListener('click', () => {
      if (activePageIdx < pages.length - 1) { activePageIdx++; selectedId = null; renderThumbnails(); renderActivePage(); }
    });
    $('#psToggleLeftBtn', root).addEventListener('click', () => {
      $('#psStudioBody', root).classList.toggle('hide-left');
    });
    $('#psToggleRightBtn', root).addEventListener('click', () => {
      $('#psStudioBody', root).classList.toggle('hide-right');
    });

    // Google Docs Dropdown Menu Bar logic
    const closeAllMenus = () => $$('#psMenuBar .gdoc-menu.open', root).forEach((m) => m.classList.remove('open'));
    $$('#psMenuBar .gdoc-menu-trigger', root).forEach((trig) => {
      trig.addEventListener('click', (e) => {
        e.stopPropagation();
        const menu = trig.closest('.gdoc-menu');
        const wasOpen = menu.classList.contains('open');
        closeAllMenus();
        if (!wasOpen) menu.classList.add('open');
      });
    });
    const onDocClickCloseMenus = () => closeAllMenus();
    document.addEventListener('click', onDocClickCloseMenus);

    const openInspectorTab = (tabName) => {
      const b = root.querySelector(`.studio-inspector .tab-btn[data-itab="${tabName}"]`);
      if (b) b.click();
      $('#psStudioBody', root).classList.remove('hide-right');
    };

    $$('#psMenuBar .gdoc-menu-item[data-menu-act]', root).forEach((item) => {
      item.addEventListener('click', () => {
        const act = item.dataset.menuAct;
        closeAllMenus();
        if (act === 'new-blank') $('#psCreateBlankBtn', root).click();
        else if (act === 'open-new') $('#psOpenNewBtn', root).click();
        else if (act === 'insert-files') $('#psAppendPdfInput', root).click();
        else if (act === 'paste-page') $('#psPastePageBtn', root).click();
        else if (act === 'print') printDocument();
        else if (act === 'export-pdf') { $('#psExportFormat', root).value = 'pdf'; $('#psExportPdfBtn', root).click(); }
        else if (act === 'export-docx') { $('#psExportFormat', root).value = 'docx'; $('#psExportPdfBtn', root).click(); }
        else if (act === 'export-xlsx') { $('#psExportFormat', root).value = 'xlsx'; $('#psExportPdfBtn', root).click(); }
        else if (act === 'export-pptx') { $('#psExportFormat', root).value = 'pptx'; $('#psExportPdfBtn', root).click(); }
        else if (act === 'export-zip') { $('#psExportFormat', root).value = 'zip-png'; $('#psExportPdfBtn', root).click(); }
        else if (act === 'undo') doUndo();
        else if (act === 'redo') doRedo();
        else if (act === 'dup-item') $('#psDupItemBtn', root).click();
        else if (act === 'del-item') deleteSelectedItem();
        else if (act === 'bring-front') bringSelectedToFront();
        else if (act === 'send-back') sendSelectedToBack();
        else if (act === 'focus-search') { const s = $('#psSearchInput', root); if (s) { s.focus(); s.select(); } }
        else if (act === 'clear-page') {
          const p = curPage();
          if (p && p.items.length) { pushUndo(p); p.items = []; selectedId = null; redrawOverlay(); showToast('Annotations de la page effacées.'); }
        }
        else if (act === 'fullscreen') toggleFullscreen();
        else if (act === 'zoom-fit') fitZoomToViewport();
        else if (act === 'zoom-100') { zoom = 1.0; $('#psZoomLabel', root).textContent = '100%'; renderActivePage(); }
        else if (act === 'toggle-rulers') { showRulers = !showRulers; drawRulers(overlayCanvas.width, overlayCanvas.height); }
        else if (act === 'toggle-grid') $('#psGridToggleBtn', root).click();
        else if (act === 'toggle-left') $('#psStudioBody', root).classList.toggle('hide-left');
        else if (act === 'toggle-right') $('#psStudioBody', root).classList.toggle('hide-right');
        else if (act.startsWith('mode-')) setMode(act.slice(5));
        else if (act === 'insert-table') setMode('table');
        else if (act === 'insert-chart') openChartEditorModal(null);
        else if (act === 'insert-date') insertTodayDate();
        else if (act === 'paraphe-all') parapheAllPages();
        else if (act === 'add-page-blank') addStyledBlankPage('blank');
        else if (act === 'add-page-lined') addStyledBlankPage('lined');
        else if (act === 'add-page-grid') addStyledBlankPage('grid');
        else if (act === 'fmt-bold') toggleBold();
        else if (act === 'fmt-italic') toggleItalic();
        else if (act === 'fmt-underline') toggleUnderline();
        else if (act === 'align-left') setAlign('left');
        else if (act === 'align-center') setAlign('center');
        else if (act === 'align-right') setAlign('right');
        else if (act === 'center-h') centerSelected('h');
        else if (act === 'rotate-page') {
          const p = curPage();
          if (p) { p.extraRot = (p.extraRot + 90) % 360; renderThumbnails(); renderActivePage(); }
        }
        else if (act === 'tab-pro-ocr') { openInspectorTab('pro'); $('#psOcrPageBtn', root).click(); }
        else if (act === 'tab-pro') openInspectorTab('pro');
        else if (act === 'tab-doc') openInspectorTab('doc');
        else if (act === 'tab-sec') openInspectorTab('sec');
        else if (act === 'redact-emails') { openInspectorTab('sec'); $('#psRedactEmailsBtn', root).click(); }
        else if (act === 'redact-phones') { openInspectorTab('sec'); $('#psRedactPhonesBtn', root).click(); }
        else if (act === 'sanitize') { openInspectorTab('sec'); $('#psSanitizeBtn', root).click(); }
      });
    });

    const onKeyDown = (e) => {
      if (!root.isConnected) {
        window.removeEventListener('keydown', onKeyDown);
        document.removeEventListener('click', onDocClickCloseMenus);
        document.body.style.overflow = '';
        return;
      }
      const key = e.key.toLowerCase();
      if (e.key === 'Escape') {
        closeAllMenus();
        const shell = $('#psStudio', root);
        if (shell && shell.classList.contains('is-fullscreen')) {
          toggleFullscreen();
          return;
        }
        if (selectedId) { selectedId = null; redrawOverlay(); }
        return;
      }
      if (document.activeElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;
      if ((e.ctrlKey || e.metaKey) && key === 's') {
        // Ctrl+S exports the document instead of saving the web page.
        e.preventDefault();
        const expBtn = $('#psExportPdfBtn', root);
        const studioEl = $('#psStudio', root);
        if (expBtn && studioEl && studioEl.style.display !== 'none') expBtn.click();
      }
      else if ((e.ctrlKey || e.metaKey) && key === 'z') { e.preventDefault(); doUndo(); }
      else if ((e.ctrlKey || e.metaKey) && key === 'y') { e.preventDefault(); doRedo(); }
      else if ((e.ctrlKey || e.metaKey) && key === 'b') { e.preventDefault(); toggleBold(); }
      else if ((e.ctrlKey || e.metaKey) && key === 'i') { e.preventDefault(); toggleItalic(); }
      else if ((e.ctrlKey || e.metaKey) && key === 'u') { e.preventDefault(); toggleUnderline(); }
      else if ((e.ctrlKey || e.metaKey) && key === 'd' && selectedId) { e.preventDefault(); $('#psDupItemBtn', root).click(); }
      else if ((e.ctrlKey || e.metaKey) && key === 'f') { e.preventDefault(); const s = $('#psSearchInput', root); if (s) { s.focus(); s.select(); } }
      else if ((e.ctrlKey || e.metaKey) && key === 'p') { e.preventDefault(); printDocument(); }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) { e.preventDefault(); deleteSelectedItem(); }
      else if (key === '+' || key === '=') { e.preventDefault(); $('#psZoomIn', root).click(); }
      else if (key === '-') { e.preventDefault(); $('#psZoomOut', root).click(); }
      else if (selectedId && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
        const p = curPage();
        const it = p ? p.items.find((x) => x.id === selectedId) : null;
        if (it && it.type !== 'draw') {
          e.preventDefault();
          const step = e.shiftKey ? 0.015 : 0.003;
          if (e.key === 'ArrowLeft') it.x = Math.max(0, it.x - step);
          if (e.key === 'ArrowRight') it.x = Math.min(0.98, it.x + step);
          if (e.key === 'ArrowUp') it.y = Math.max(0, it.y - step);
          if (e.key === 'ArrowDown') it.y = Math.min(0.98, it.y + step);
          redrawOverlay();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);

    // Full-document text search
    async function runSearch() {
      const q = $('#psSearchInput', root).value.trim().toLowerCase();
      searchMatches = [];
      activeSearchIdx = -1;
      if (!q) {
        $('#psSearchCount', root).textContent = '';
        redrawOverlay();
        return;
      }
      for (let i = 0; i < pages.length; i++) {
        const p = pages[i];
        if (p.blankA4) continue;
        const pdfPage = await sources[p.sourceIdx].pdfJsDoc.getPage(p.origIndex + 1);
        const rot = (pdfPage.rotate + p.extraRot) % 360;
        const vp = pdfPage.getViewport({ scale: 1, rotation: rot });
        const tc = await pdfPage.getTextContent();
        const boxes = [];
        for (const item of tc.items) {
          if (item.str && item.str.toLowerCase().includes(q)) {
            const tx = window.pdfjsLib.Util.transform(vp.transform, item.transform);
            const fh = Math.hypot(tx[2], tx[3]) || 12;
            boxes.push({
              x: Math.max(0, tx[4] / vp.width),
              y: Math.max(0, (tx[5] - fh * 0.9) / vp.height),
              w: Math.max(0.02, (item.width || 10) / vp.width),
              h: Math.max(0.015, (fh * 1.15) / vp.height)
            });
          }
        }
        if (boxes.length) searchMatches.push({ pageIdx: i, boxes });
      }
      if (!searchMatches.length) {
        $('#psSearchCount', root).textContent = '0 résultat';
        redrawOverlay();
        return;
      }
      activeSearchIdx = 0;
      const totalHits = searchMatches.reduce((a, m) => a + m.boxes.length, 0);
      $('#psSearchCount', root).textContent = `${totalHits} trouvé(s)`;
      activePageIdx = searchMatches[0].pageIdx;
      renderThumbnails();
      renderActivePage();
    }

    $('#psSearchBtn', root).addEventListener('click', runSearch);
    $('#psSearchInput', root).addEventListener('keydown', (e) => { if (e.key === 'Enter') runSearch(); });

    // =======================================================================
    // LOAD / CREATE / MERGE PDF + ACROFORM DETECTION
    // =======================================================================
    let formValues = {}; // fieldName -> string | boolean

    async function inspectPdfMetadataAndForms(bytes) {
      try {
        const doc = await window.PDFLib.PDFDocument.load(bytes);
        $('#psMetaTitle', root).value = doc.getTitle() || '';
        $('#psMetaAuthor', root).value = doc.getAuthor() || '';
        $('#psMetaSubject', root).value = doc.getSubject() || '';

        const form = doc.getForm();
        const fields = form.getFields();
        const list = $('#psFormsList', root);
        list.innerHTML = '';
        formValues = {};

        if (fields.length > 0) {
          $('#psFormsSection', root).style.display = 'flex';
          fields.forEach((f) => {
            const name = f.getName();
            const typeName = f.constructor.name;
            const wrap = document.createElement('div');
            wrap.className = 'field';
            if (typeName === 'PDFCheckBox') {
              const checked = f.isChecked();
              formValues[name] = checked;
              wrap.innerHTML = `<label style="font-size:0.78rem;"><span>${escapeHtml(name)}</span><input type="checkbox" ${checked ? 'checked' : ''} /></label>`;
              wrap.querySelector('input').addEventListener('change', (e) => { formValues[name] = e.target.checked; });
            } else if (typeName === 'PDFTextField') {
              const val = f.getText() || '';
              formValues[name] = val;
              wrap.innerHTML = `<label style="font-size:0.78rem;">${escapeHtml(name)}</label><input class="input" style="padding:6px 8px; font-size:0.8rem;" value="${escapeHtml(val)}" />`;
              wrap.querySelector('input').addEventListener('input', (e) => { formValues[name] = e.target.value; });
            } else {
              return;
            }
            list.appendChild(wrap);
          });
        } else {
          $('#psFormsSection', root).style.display = 'none';
        }
      } catch {
        $('#psFormsSection', root).style.display = 'none';
      }
    }

    async function loadPdfBuffer(buf, name, append = false) {
      const bytes = new Uint8Array(buf.slice(0));
      let pdfJsDoc;
      // Surface download/parse progress on the dropzone for large PDFs
      // (pdf.js reports bytes loaded; total is known from the buffer size).
      const dropSub = $('#psDrop .dropzone-sub', root);
      const dropSubOrig = dropSub ? dropSub.textContent : '';
      const onLoadProgress = ({ loaded, total }) => {
        if (dropSub && total > 0) {
          dropSub.textContent = `Chargement du PDF… ${Math.min(100, Math.round((loaded / total) * 100))} % (${(total / 1048576).toFixed(1)} Mo)`;
        }
      };
      const openTask = (data, password) => {
        const task = window.pdfjsLib.getDocument(password ? { data, password } : { data });
        task.onProgress = onLoadProgress;
        return task;
      };
      try {
        pdfJsDoc = await openTask(buf.slice(0)).promise;
      } catch (err) {
        if (err && (err.name === 'PasswordException' || /password/i.test(err.message || ''))) {
          const pwd = window.prompt('Ce PDF est protégé par mot de passe. Entrez le mot de passe pour l’ouvrir :');
          if (pwd === null) { if (dropSub) dropSub.textContent = dropSubOrig; return; }
          pdfJsDoc = await openTask(buf.slice(0), pwd).promise;
        } else {
          if (dropSub) dropSub.textContent = dropSubOrig;
          throw err;
        }
      }
      if (dropSub) dropSub.textContent = dropSubOrig;
      const srcIdx = append ? sources.length : 0;

      if (!append) {
        // Free the previous document's pdf.js worker memory (parsed pages,
        // fonts and image caches) instead of leaking it on every new file.
        for (const oldSrc of sources) {
          if (oldSrc.pdfJsDoc) { try { await oldSrc.pdfJsDoc.destroy(); } catch {} }
        }
        sources = [{ bytes, pdfJsDoc }];
        pages = [];
        activePageIdx = 0;
        selectedId = null;
        attachments = [];
        sanitized = false;
        renderAttachmentsList();
        const ocrOut = $('#psOcrOut', root);
        const cmpOut = $('#psCompareOut', root);
        const preOut = $('#psPreflightOut', root);
        if (ocrOut) { ocrOut.value = ''; ocrOut.style.display = 'none'; }
        if (cmpOut) { cmpOut.innerHTML = ''; cmpOut.style.display = 'none'; }
        if (preOut) { preOut.textContent = ''; preOut.style.display = 'none'; }
        baseName = name.replace(/\.pdf$/i, '');
        const docNameEl = $('#psDocNameInput', root);
        if (docNameEl) docNameEl.value = baseName;
        await inspectPdfMetadataAndForms(bytes);
      } else {
        sources.push({ bytes, pdfJsDoc });
      }

      for (let i = 0; i < pdfJsDoc.numPages; i++) {
        pages.push({ id: uid(), sourceIdx: srcIdx, origIndex: i, extraRot: 0, blankA4: false, items: [], undoStack: [], redoStack: [] });
      }

      $('#psUploadWrap', root).style.display = 'none';
      $('#psStudio', root).style.display = 'flex';
      await renderThumbnails();
      await renderActivePage();
      showToast(append ? `${pdfJsDoc.numPages} page(s) ajoutée(s) au document.` : `Studio PDF prêt (${pdfJsDoc.numPages} page${pdfJsDoc.numPages > 1 ? 's' : ''}).`);
    }

    // =======================================================================
    // UNIVERSAL IMPORT: PDF + IMAGES + TXT/MD + CLIPBOARD (BATCH SUPPORT)
    // =======================================================================
    async function imageBlobToPdfBytes(blob) {
      const url = URL.createObjectURL(blob);
      try {
        const img = await loadImg(url);
        const c = document.createElement('canvas');
        c.width = img.naturalWidth || 1200;
        c.height = img.naturalHeight || 900;
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0);
        const jpgData = c.toDataURL('image/jpeg', 0.93);
        const doc = await window.PDFLib.PDFDocument.create();
        const embedded = await doc.embedJpg(jpgData);
        const maxW = 595.28;
        const scale = embedded.width > maxW ? (maxW / embedded.width) : 1;
        const pw = embedded.width * scale;
        const ph = embedded.height * scale;
        const pg = doc.addPage([pw, ph]);
        pg.drawImage(embedded, { x: 0, y: 0, width: pw, height: ph });
        return await doc.save();
      } finally {
        URL.revokeObjectURL(url);
      }
    }

    async function textToPdfBytes(text) {
      const doc = await window.PDFLib.PDFDocument.create();
      const cw = 1190, ch = 1684; // A4 @ 144 DPI
      const margin = 84;
      const lineH = 34;
      const maxWidth = cw - margin * 2;
      const tmp = document.createElement('canvas');
      tmp.width = cw;
      tmp.height = ch;
      const tctx = tmp.getContext('2d');
      tctx.font = '400 22px "Inter", "Segoe UI", sans-serif';

      const wrappedLines = [];
      for (const rawLine of String(text || '').replace(/\r\n/g, '\n').split('\n')) {
        if (!rawLine.trim()) {
          wrappedLines.push('');
          continue;
        }
        const words = rawLine.split(' ');
        let cur = '';
        for (const w of words) {
          const test = cur ? `${cur} ${w}` : w;
          if (tctx.measureText(test).width > maxWidth && cur) {
            wrappedLines.push(cur);
            cur = w;
          } else {
            cur = test;
          }
        }
        if (cur) wrappedLines.push(cur);
      }

      const linesPerPage = Math.max(1, Math.floor((ch - margin * 2) / lineH));
      for (let start = 0; start < Math.max(1, wrappedLines.length); start += linesPerPage) {
        tctx.fillStyle = '#ffffff';
        tctx.fillRect(0, 0, cw, ch);
        tctx.fillStyle = '#111827';
        tctx.font = '400 22px "Inter", "Segoe UI", sans-serif';
        tctx.textBaseline = 'top';
        const slice = wrappedLines.slice(start, start + linesPerPage);
        slice.forEach((ln, idx) => {
          tctx.fillText(ln, margin, margin + idx * lineH);
        });
        const jpg = tmp.toDataURL('image/jpeg', 0.92);
        const emb = await doc.embedJpg(jpg);
        const pg = doc.addPage([595.28, 841.89]);
        pg.drawImage(emb, { x: 0, y: 0, width: 595.28, height: 841.89 });
      }
      return await doc.save();
    }

    async function loadFilesIntoStudio(fileList, append = false) {
      const arr = Array.from(fileList || []);
      if (!arr.length) return;
      let loadedCount = 0;
      for (let i = 0; i < arr.length; i++) {
        const f = arr[i];
        const isAppend = append || loadedCount > 0;
        try {
          if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) {
            await loadPdfBuffer(await f.arrayBuffer(), f.name, isAppend);
            loadedCount++;
          } else if (f.type.startsWith('image/') || /\.(png|jpe?g|webp|bmp|gif)$/i.test(f.name)) {
            const pdfBytes = await imageBlobToPdfBytes(f);
            await loadPdfBuffer(pdfBytes.buffer, f.name.replace(/\.[^.]+$/, '.pdf'), isAppend);
            loadedCount++;
          } else if (f.type.startsWith('text/') || /\.(txt|md|csv|json|log)$/i.test(f.name)) {
            const txt = await f.text();
            const pdfBytes = await textToPdfBytes(txt);
            await loadPdfBuffer(pdfBytes.buffer, f.name.replace(/\.[^.]+$/, '.pdf'), isAppend);
            loadedCount++;
          } else {
            showToast(`Format non supporté pour l’aperçu : ${f.name}`);
          }
        } catch (err) {
          console.error(err);
          showToast(`Impossible d’importer ${f.name}.`);
        }
      }
    }

    async function importFromClipboard(append = false) {
      try {
        if (navigator.clipboard && typeof navigator.clipboard.read === 'function') {
          const items = await navigator.clipboard.read();
          for (const item of items) {
            const imgType = item.types.find((t) => t.startsWith('image/'));
            if (imgType) {
              const blob = await item.getType(imgType);
              const bytes = await imageBlobToPdfBytes(blob);
              await loadPdfBuffer(bytes.buffer, 'capture-presse-papiers.pdf', append);
              return showToast('Image du presse-papiers convertie en page PDF !');
            }
            if (item.types.includes('text/plain')) {
              const txt = await (await item.getType('text/plain')).text();
              if (txt && txt.trim()) {
                const bytes = await textToPdfBytes(txt);
                await loadPdfBuffer(bytes.buffer, 'texte-presse-papiers.pdf', append);
                return showToast('Texte du presse-papiers converti en page PDF !');
              }
            }
          }
        }
        if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
          const txt = await navigator.clipboard.readText();
          if (txt && txt.trim()) {
            const bytes = await textToPdfBytes(txt);
            await loadPdfBuffer(bytes.buffer, 'texte-presse-papiers.pdf', append);
            return showToast('Texte du presse-papiers converti en page PDF !');
          }
        }
      } catch {
        // Fallback prompt if browser denied clipboard permission
      }
      const manual = window.prompt('Collez votre texte ici (Ctrl+V) pour créer une page PDF :');
      if (manual && manual.trim()) {
        const bytes = await textToPdfBytes(manual);
        await loadPdfBuffer(bytes.buffer, 'texte-colle.pdf', append);
        showToast('Page créée depuis votre texte collé !');
      }
    }

    bindDropzone($('#psDrop', root), $('#psInput', root), async (files) => {
      await loadFilesIntoStudio(files, false);
    });

    $('#psCreateBlankBtn', root).addEventListener('click', async () => {
      const doc = await window.PDFLib.PDFDocument.create();
      doc.addPage([595.28, 841.89]);
      const bytes = await doc.save();
      await loadPdfBuffer(bytes.buffer, 'nouveau-document.pdf', false);
    });

    $('#psPasteClipBtn', root).addEventListener('click', () => importFromClipboard(false));
    $('#psPastePageBtn', root).addEventListener('click', () => importFromClipboard(true));

    function addStyledBlankPage(pageStyle = 'blank', silent = false) {
      pages.push({ id: uid(), sourceIdx: -1, origIndex: -1, extraRot: 0, blankA4: true, pageStyle, items: [], undoStack: [], redoStack: [] });
      activePageIdx = pages.length - 1;
      renderThumbnails();
      renderActivePage();
      if (!silent) showToast('Nouvelle page A4 ajoutée.');
    }

    $('#psAddBlankPage', root).addEventListener('click', () => {
      const ps = ($('#psNewPageStyle', root)?.value) || 'blank';
      addStyledBlankPage(ps);
    });

    $('#psOpenNewBtn', root).addEventListener('click', () => {
      $('#psStudio', root).style.display = 'none';
      $('#psUploadWrap', root).style.display = 'block';
    });

    $('#psAppendPdfInput', root).addEventListener('change', async (e) => {
      if (e.target.files?.length) {
        await loadFilesIntoStudio(e.target.files, true);
      }
      e.target.value = '';
    });

    // =======================================================================
    // EMBEDDED ATTACHMENTS (PDF CONTAINER)
    // =======================================================================
    function renderAttachmentsList() {
      const list = $('#psAttachList', root);
      if (!list) return;
      list.innerHTML = '';
      if (!attachments.length) return;
      attachments.forEach((att) => {
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;background:var(--bg-soft);padding:4px 7px;border-radius:6px;';
        const kb = Math.max(1, Math.round(att.bytes.length / 1024));
        row.innerHTML = `<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">📎 ${escapeHtml(att.name)} (${kb} Ko)</span><button type="button" class="thumb-mini-btn" title="Retirer">✕</button>`;
        row.querySelector('button').addEventListener('click', () => {
          attachments = attachments.filter((a) => a.id !== att.id);
          renderAttachmentsList();
        });
        list.appendChild(row);
      });
    }

    $('#psAttachInput', root).addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      for (const f of files) {
        const bytes = new Uint8Array(await f.arrayBuffer());
        attachments.push({ id: uid(), name: f.name, type: f.type || 'application/octet-stream', bytes });
      }
      renderAttachmentsList();
      if (files.length) showToast(`${files.length} pièce(s) jointe(s) intégrée(s) au conteneur PDF.`);
      e.target.value = '';
    });

    // =======================================================================
    // TAB 3: SECURITY — PERMANENT KEYWORD / EMAIL / PHONE REDACTION & SANITIZE
    // =======================================================================
    async function autoRedactByMatcher(matcherFn, label) {
      let totalHits = 0;
      let pagesHit = 0;
      for (let i = 0; i < pages.length; i++) {
        const p = pages[i];
        if (p.blankA4 || !sources[p.sourceIdx]) continue;
        const pdfPage = await sources[p.sourceIdx].pdfJsDoc.getPage(p.origIndex + 1);
        const rot = (pdfPage.rotate + p.extraRot) % 360;
        const vp = pdfPage.getViewport({ scale: 1, rotation: rot });
        const tc = await pdfPage.getTextContent();
        let hitOnPage = 0;
        for (const item of tc.items) {
          if (item.str && matcherFn(item.str)) {
            if (hitOnPage === 0) pushUndo(p);
            const tx = window.pdfjsLib.Util.transform(vp.transform, item.transform);
            const fh = Math.hypot(tx[2], tx[3]) || 12;
            p.items.push({
              id: uid(),
              type: 'blackout',
              x: Math.max(0, tx[4] / vp.width - 0.003),
              y: Math.max(0, (tx[5] - fh * 0.92) / vp.height - 0.002),
              w: Math.min(1, Math.max(0.02, (item.width || 10) / vp.width) + 0.006),
              h: Math.min(1, Math.max(0.015, (fh * 1.18) / vp.height) + 0.004),
              opacity: 1
            });
            hitOnPage++;
            totalHits++;
          }
        }
        if (hitOnPage > 0) pagesHit++;
      }
      redrawOverlay();
      if (!totalHits) return showToast(`Aucune occurrence trouvée pour ${label}.`);
      showToast(`${totalHits} zone(s) biffée(s) sur ${pagesHit} page(s) ! L’aplatissement 200 DPI détruira le texte à l’export.`);
    }

    $('#psRedactWordBtn', root).addEventListener('click', async () => {
      const q = $('#psRedactQuery', root).value.trim().toLowerCase();
      if (!q) return showToast('Entrez un mot ou motif à biffer.');
      await autoRedactByMatcher((s) => s.toLowerCase().includes(q), `"${q}"`);
    });

    $('#psRedactEmailsBtn', root).addEventListener('click', async () => {
      const re = /[\w.+-]+@[\w-]+\.[a-z]{2,}/i;
      await autoRedactByMatcher((s) => re.test(s), 'les adresses e-mail');
    });

    $('#psRedactPhonesBtn', root).addEventListener('click', async () => {
      const re = /(?:\+?\d[\s.-]?){8,14}/;
      await autoRedactByMatcher((s) => re.test(s), 'les numéros de téléphone');
    });

    $('#psSanitizeBtn', root).addEventListener('click', () => {
      $('#psMetaTitle', root).value = '';
      $('#psMetaAuthor', root).value = '';
      $('#psMetaSubject', root).value = '';
      sanitized = true;
      showToast('Assainissement activé : toutes les métadonnées cachées seront purgées à l’export.');
    });

    ['#psMetaTitle', '#psMetaAuthor', '#psMetaSubject'].forEach((sel) => {
      $(sel, root).addEventListener('input', () => { sanitized = false; });
    });

    // =======================================================================
    // TAB 4: PRO TOOLS (OCR LOCAL, SPLIT, COMPARE V2, PREFLIGHT, COMMENTS)
    // =======================================================================
    $('#psOcrPageBtn', root).addEventListener('click', async () => {
      const p = curPage();
      if (!p) return;
      if (!window.Tesseract) return showToast('Moteur OCR Tesseract non chargé.');
      const btn = $('#psOcrPageBtn', root);
      const out = $('#psOcrOut', root);
      btn.disabled = true;
      btn.textContent = '⏳ OCR en cours (local)…';
      try {
        const res = await window.Tesseract.recognize(baseCanvas, 'fra+eng');
        const text = (res?.data?.text || '').trim();
        p.ocrText = text;
        out.value = text || '(Aucun texte détecté sur cette page)';
        out.style.display = 'block';
        showToast('OCR terminé ! Une couche texte invisible sera aussi intégrée à l’export PDF.');
      } catch (err) {
        console.error(err);
        showToast('Erreur OCR sur cette page.');
      } finally {
        btn.disabled = false;
        btn.textContent = '🔍 Lancer OCR sur cette page';
      }
    });

    function parsePageRange(spec, maxPages) {
      const set = new Set();
      for (const part of String(spec || '').split(',')) {
        const trimmed = part.trim();
        if (!trimmed) continue;
        if (trimmed.includes('-')) {
          const [aRaw, bRaw] = trimmed.split('-');
          const a = Math.max(1, parseInt(aRaw, 10) || 1);
          const b = Math.min(maxPages, parseInt(bRaw, 10) || maxPages);
          for (let n = Math.min(a, b); n <= Math.max(a, b); n++) set.add(n - 1);
        } else {
          const n = parseInt(trimmed, 10);
          if (n >= 1 && n <= maxPages) set.add(n - 1);
        }
      }
      return Array.from(set).sort((a, b) => a - b);
    }

    $('#psSplitBtn', root).addEventListener('click', async () => {
      const idxs = parsePageRange($('#psSplitRange', root).value, pages.length);
      if (!idxs.length) return showToast(`Plage invalide (1 à ${pages.length}). Ex: 1-3, 5`);
      try {
        const splitDoc = await window.PDFLib.PDFDocument.create();
        const loaded = {};
        for (const idx of idxs) {
          const p = pages[idx];
          if (p.blankA4) {
            splitDoc.addPage([595.28, 841.89]);
          } else {
            if (!loaded[p.sourceIdx]) {
              loaded[p.sourceIdx] = await window.PDFLib.PDFDocument.load(sources[p.sourceIdx].bytes, { ignoreEncryption: true });
            }
            const [copied] = await splitDoc.copyPages(loaded[p.sourceIdx], [p.origIndex]);
            const rot = ((copied.getRotation().angle || 0) + p.extraRot) % 360;
            if (p.extraRot) copied.setRotation(window.PDFLib.degrees(rot));
            splitDoc.addPage(copied);
          }
        }
        const bytes = await splitDoc.save();
        downloadBlob(new Blob([bytes], { type: 'application/pdf' }), `${baseName}-extrait.pdf`);
        incrementProcessed(1);
        showToast(`${idxs.length} page(s) extraite(s) dans ${baseName}-extrait.pdf !`);
      } catch (err) {
        console.error(err);
        showToast('Erreur lors de l’extraction des pages.');
      }
    });

    async function extractAllTextLinesFromStudio() {
      const perPage = [];
      for (let i = 0; i < pages.length; i++) {
        const p = pages[i];
        let txt = '';
        if (!p.blankA4 && sources[p.sourceIdx]) {
          const pg = await sources[p.sourceIdx].pdfJsDoc.getPage(p.origIndex + 1);
          const tc = await pg.getTextContent();
          txt = tc.items.map((it) => it.str).join(' ');
        }
        if (!txt.trim() && p.ocrText) txt = p.ocrText;
        const added = p.items.filter((it) => it.type === 'text').map((it) => it.text).join(' ');
        perPage.push(`${txt} ${added}`.replace(/\s+/g, ' ').trim());
      }
      return perPage;
    }

    $('#psComparePdfInput', root).addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      const out = $('#psCompareOut', root);
      out.style.display = 'block';
      out.textContent = 'Comparaison en cours…';
      try {
        const buf = await f.arrayBuffer();
        const v2Doc = await window.pdfjsLib.getDocument({ data: buf }).promise;
        const v1Pages = await extractAllTextLinesFromStudio();
        const v2Pages = [];
        for (let i = 1; i <= v2Doc.numPages; i++) {
          const pg = await v2Doc.getPage(i);
          const tc = await pg.getTextContent();
          v2Pages.push(tc.items.map((it) => it.str).join(' ').replace(/\s+/g, ' ').trim());
        }
        const maxP = Math.max(v1Pages.length, v2Pages.length);
        let diffs = 0;
        const html = [`<div style="font-weight:700;margin-bottom:6px;">v1 (${v1Pages.length} p.) vs ${f.name} (${v2Pages.length} p.)</div>`];
        for (let i = 0; i < maxP; i++) {
          const a = v1Pages[i] || '';
          const b = v2Pages[i] || '';
          if (a === b) continue;
          diffs++;
          const wordsA = new Set(a.split(' ').filter(Boolean));
          const wordsB = new Set(b.split(' ').filter(Boolean));
          const removed = [...wordsA].filter((w) => !wordsB.has(w)).slice(0, 18);
          const added = [...wordsB].filter((w) => !wordsA.has(w)).slice(0, 18);
          html.push(`<div style="margin-bottom:6px;border-top:1px solid var(--border);padding-top:4px;"><strong>Page ${i + 1} modifiée</strong>`);
          if (removed.length) html.push(`<div style="color:#ef4444;">− ${removed.join(' ')}</div>`);
          if (added.length) html.push(`<div style="color:#10b981;">+ ${added.join(' ')}</div>`);
          html.push('</div>');
        }
        if (diffs === 0) {
          out.innerHTML = '<div style="color:#10b981;font-weight:700;">✓ Aucune différence textuelle détectée entre les deux PDF.</div>';
        } else {
          out.innerHTML = html.join('');
        }
        try { await v2Doc.destroy(); } catch {}
      } catch (err) {
        console.error(err);
        out.textContent = 'Impossible de comparer ce PDF v2.';
      }
      e.target.value = '';
    });

    $('#psPreflightBtn', root).addEventListener('click', async () => {
      const out = $('#psPreflightOut', root);
      out.style.display = 'block';
      out.textContent = 'Analyse Preflight en cours…';
      try {
        const formats = new Set();
        let scannedPages = 0;
        let totalChars = 0;
        let totalItems = 0;
        let totalRedacts = 0;
        let totalFormsCreated = 0;
        let totalLinks = 0;

        for (let i = 0; i < pages.length; i++) {
          const p = pages[i];
          totalItems += p.items.length;
          totalRedacts += p.items.filter((x) => x.type === 'blackout').length;
          totalFormsCreated += p.items.filter((x) => x.type === 'form-text' || x.type === 'form-check').length;
          totalLinks += p.items.filter((x) => x.type === 'link').length;

          if (p.blankA4) {
            formats.add('210×297 mm (A4)');
          } else {
            const pg = await sources[p.sourceIdx].pdfJsDoc.getPage(p.origIndex + 1);
            const rot = (pg.rotate + p.extraRot) % 360;
            const vp = pg.getViewport({ scale: 1, rotation: rot });
            const wMm = Math.round(vp.width * MM_PER_PT);
            const hMm = Math.round(vp.height * MM_PER_PT);
            formats.add(`${wMm}×${hMm} mm`);
            const tc = await pg.getTextContent();
            const len = tc.items.reduce((acc, it) => acc + (it.str || '').trim().length, 0);
            totalChars += len;
            if (len < 15 && !p.ocrText) scannedPages++;
          }
        }
        const totalSrcKb = Math.round(sources.reduce((a, s) => a + (s.bytes?.length || 0), 0) / 1024);
        const existingForms = Object.keys(formValues).length;
        const lines = [
          `📄 Pages : ${pages.length} (${totalSrcKb} Ko source)`,
          `📐 Formats : ${[...formats].join(', ')}`,
          formats.size > 1 ? `⚠ Formats hétérogènes (utilisez A4 dans le ruban pour uniformiser)` : `✓ Format de page homogène`,
          `🔤 Texte natif : ${totalChars} caractères` + (scannedPages ? ` • ⚠ ${scannedPages} page(s) scannée(s) sans texte (lancez OCR)` : ' • ✓ Consultable'),
          `⌨ Formulaires AcroForm : ${existingForms} détecté(s) + ${totalFormsCreated} créé(s)`,
          `🔗 Liens : ${totalLinks} • 📎 Pièces jointes : ${attachments.length}`,
          `■ Biffures : ${totalRedacts}` + (totalRedacts ? ($('#psFlattenRedacted', root).checked ? ' (✓ Aplatissement 200 DPI actif)' : ' (⚠ Activez aplatissement !)') : ''),
          `🧹 Métadonnées : ${sanitized ? '✓ Assainies (0 trace)' : 'Conservées / éditables'}`,
          `🖨 Traits de coupe : ${$('#psCropMarks', root).checked ? '✓ Activés' : 'Désactivés'}`
        ];
        out.textContent = lines.join('\n');
      } catch (err) {
        console.error(err);
        out.textContent = 'Erreur Preflight.';
      }
    });

    $('#psExportCommentsBtn', root).addEventListener('click', () => {
      const outLines = [`=== RÉCAPITULATIF DES ANNOTATIONS — ${baseName} ===`, `Exporté le ${new Date().toLocaleString('fr-FR')}`, ''];
      let count = 0;
      pages.forEach((pg, pi) => {
        pg.items.forEach((it) => {
          if (it.type === 'note') { outLines.push(`[Page ${pi + 1}] NOTE : ${it.text}`); count++; }
          else if (it.type === 'stamp') { outLines.push(`[Page ${pi + 1}] TAMPON : ${it.label} (${it.author ? `${it.author} - ` : ''}${it.date || ''})`); count++; }
          else if (it.type === 'blackout') { outLines.push(`[Page ${pi + 1}] BIFFURE PERMANENTE`); count++; }
          else if (it.type === 'link') { outLines.push(`[Page ${pi + 1}] LIEN : ${it.url}`); count++; }
          else if (it.type === 'form-text') { outLines.push(`[Page ${pi + 1}] CHAMP TEXTE ACROFORM : ${it.fieldName}`); count++; }
          else if (it.type === 'form-check') { outLines.push(`[Page ${pi + 1}] CASE À COCHER ACROFORM : ${it.fieldName}`); count++; }
          else if (it.type === 'measure') { outLines.push(`[Page ${pi + 1}] MESURE : ${formatMeasureLabel(it, currentPagePt)}`); count++; }
        });
      });
      if (!count) return showToast('Aucune annotation à exporter.');
      downloadBlob(new Blob([outLines.join('\n')], { type: 'text/plain;charset=utf-8' }), `${baseName}-commentaires.txt`);
      incrementProcessed(1);
      showToast(`${count} annotation(s) exportée(s) en .TXT !`);
    });

    // =======================================================================
    // EXPORT MULTI-FORMATS ADOBE PRO (11 FORMATS + PREPRESS + ACROFORMS + LINKS)
    // =======================================================================
    const PAPER_SIZES = {
      a4: [595.28, 841.89],
      'a4-land': [841.89, 595.28],
      letter: [612, 792],
      a3: [841.89, 1190.55],
      a5: [419.53, 595.28]
    };

    function exportCurrentCanvasImage(mime, ext, label) {
      const p = curPage();
      const c = document.createElement('canvas');
      c.width = baseCanvas.width;
      c.height = baseCanvas.height;
      const ctx = c.getContext('2d');
      if (mime === 'image/jpeg') {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, c.width, c.height);
      }
      ctx.drawImage(baseCanvas, 0, 0);
      if (p) {
        const ann = document.createElement('canvas');
        ann.width = c.width;
        ann.height = c.height;
        drawAnnotations(ann.getContext('2d'), p.items, c.width, c.height, { forExport: true, pagePt: currentPagePt });
        ctx.drawImage(ann, 0, 0);
      }
      c.toBlob((blob) => {
        if (!blob) return;
        downloadBlob(blob, `${baseName}-page-${activePageIdx + 1}.${ext}`);
        incrementProcessed(1);
        showToast(`Page ${activePageIdx + 1} exportée en ${label}.`);
      }, mime, 0.92);
    }

    function escapeHtml(s) {
      return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    function toRtfUnicode(str) {
      let out = '';
      for (const ch of String(str || '')) {
        const code = ch.charCodeAt(0);
        if (ch === '\\' || ch === '{' || ch === '}') out += `\\${ch}`;
        else if (ch === '\n') out += '\\par\n';
        else if (code < 128) out += ch;
        else out += `\\u${code}?`;
      }
      return out;
    }

    function expandTemplate(tpl, pageNum, totalPages) {
      const d = new Date().toLocaleDateString('fr-FR');
      return String(tpl || '')
        .replace(/\{page\}/gi, String(pageNum))
        .replace(/\{total\}/gi, String(totalPages))
        .replace(/\{date\}/gi, d);
    }

    function applyPageDecorations(annCtx, w, h, pageIdx, totalPages, cfg) {
      const { globalWm, pageNumMode, headerTxt, footerTxt, batesPrefix, batesStart, cropMarks } = cfg;
      const pad = Math.round(w * 0.04);

      if (globalWm) {
        annCtx.save();
        annCtx.globalAlpha = 0.16;
        annCtx.fillStyle = '#1e293b';
        annCtx.font = `700 ${Math.round(w * 0.065)}px "Space Grotesk", sans-serif`;
        annCtx.textAlign = 'center';
        annCtx.textBaseline = 'middle';
        annCtx.translate(w / 2, h / 2);
        annCtx.rotate(-Math.PI / 5);
        annCtx.fillText(globalWm, 0, 0);
        annCtx.restore();
      }

      if (headerTxt) {
        annCtx.save();
        annCtx.fillStyle = '#334155';
        annCtx.font = `600 ${Math.round(w * 0.016)}px "Inter", sans-serif`;
        annCtx.textAlign = 'center';
        annCtx.textBaseline = 'top';
        annCtx.fillText(expandTemplate(headerTxt, pageIdx + 1, totalPages), w / 2, pad * 0.55);
        annCtx.restore();
      }

      if (footerTxt) {
        annCtx.save();
        annCtx.fillStyle = '#334155';
        annCtx.font = `600 ${Math.round(w * 0.016)}px "Inter", sans-serif`;
        annCtx.textAlign = 'center';
        annCtx.textBaseline = 'bottom';
        annCtx.fillText(expandTemplate(footerTxt, pageIdx + 1, totalPages), w / 2, h - pad * 0.45);
        annCtx.restore();
      }

      if (batesPrefix) {
        const batesNum = String(batesStart + pageIdx).padStart(6, '0');
        annCtx.save();
        annCtx.fillStyle = '#0f172a';
        annCtx.font = `700 ${Math.round(w * 0.017)}px "JetBrains Mono", monospace`;
        annCtx.textAlign = 'left';
        annCtx.textBaseline = 'bottom';
        annCtx.fillText(`${batesPrefix}${batesNum}`, pad, h - pad * 0.45);
        annCtx.restore();
      }

      if (pageNumMode !== 'none') {
        annCtx.save();
        annCtx.fillStyle = '#334155';
        annCtx.font = `600 ${Math.round(w * 0.017)}px "Inter", sans-serif`;
        const label = `Page ${pageIdx + 1} / ${totalPages}`;
        if (pageNumMode === 'br') {
          annCtx.textAlign = 'right';
          annCtx.fillText(label, w - pad, h - pad * 0.65);
        } else if (pageNumMode === 'bc') {
          annCtx.textAlign = 'center';
          annCtx.fillText(label, w / 2, h - pad * 0.65);
        } else if (pageNumMode === 'tr') {
          annCtx.textAlign = 'right';
          annCtx.fillText(label, w - pad, pad * 0.9);
        }
        annCtx.restore();
      }

      if (cropMarks) {
        annCtx.save();
        annCtx.strokeStyle = '#000000';
        annCtx.lineWidth = Math.max(1.5, w * 0.0014);
        const m = Math.round(w * 0.028);
        const len = Math.round(w * 0.022);
        const corners = [
          [m, m, -1, -1],
          [w - m, m, 1, -1],
          [m, h - m, -1, 1],
          [w - m, h - m, 1, 1]
        ];
        for (const [cx, cy, dx, dy] of corners) {
          annCtx.beginPath();
          annCtx.moveTo(cx + dx * 3, cy); annCtx.lineTo(cx + dx * len, cy);
          annCtx.moveTo(cx, cy + dy * 3); annCtx.lineTo(cx, cy + dy * len);
          annCtx.stroke();
        }
        annCtx.restore();
      }
    }

    function applyPixelFilter(canvasEl, modeName) {
      const ctx = canvasEl.getContext('2d');
      const imgData = ctx.getImageData(0, 0, canvasEl.width, canvasEl.height);
      const d = imgData.data;
      if (modeName === 'gray') {
        for (let k = 0; k < d.length; k += 4) {
          const g = Math.round(0.299 * d[k] + 0.587 * d[k + 1] + 0.114 * d[k + 2]);
          d[k] = d[k + 1] = d[k + 2] = g;
        }
      } else if (modeName === 'scan-enhance') {
        for (let k = 0; k < d.length; k += 4) {
          const lum = 0.299 * d[k] + 0.587 * d[k + 1] + 0.114 * d[k + 2];
          if (lum > 212) {
            d[k] = d[k + 1] = d[k + 2] = 255; // clean white paper background
          } else {
            // boost ink contrast
            d[k] = Math.max(0, Math.min(255, Math.round((d[k] - 128) * 1.32 + 118)));
            d[k + 1] = Math.max(0, Math.min(255, Math.round((d[k + 1] - 128) * 1.32 + 118)));
            d[k + 2] = Math.max(0, Math.min(255, Math.round((d[k + 2] - 128) * 1.32 + 118)));
          }
        }
      }
      ctx.putImageData(imgData, 0, 0);
    }

    async function extractStructuredRowsFromPage(p) {
      if (p.blankA4 || !sources[p.sourceIdx]) return p.ocrText ? [p.ocrText.split('\n')] : [];
      const pg = await sources[p.sourceIdx].pdfJsDoc.getPage(p.origIndex + 1);
      const tc = await pg.getTextContent();
      const rowsMap = new Map();
      for (const it of tc.items) {
        if (!it.str || !it.str.trim()) continue;
        const y = Math.round((it.transform?.[5] || 0) / 6) * 6;
        const x = it.transform?.[4] || 0;
        if (!rowsMap.has(y)) rowsMap.set(y, []);
        rowsMap.get(y).push({ x, str: it.str.trim() });
      }
      return Array.from(rowsMap.entries())
        .sort((a, b) => b[0] - a[0])
        .map(([, cells]) => cells.sort((a, b) => a.x - b.x).map((c) => c.str));
    }

    $('#psExportPdfBtn', root).addEventListener('click', async () => {
      const expFmt = $('#psExportFormat', root).value;
      if (expFmt === 'png') return exportCurrentCanvasImage('image/png', 'png', 'PNG HD');
      if (expFmt === 'jpg') return exportCurrentCanvasImage('image/jpeg', 'jpg', 'JPEG');
      if (expFmt === 'webp') return exportCurrentCanvasImage('image/webp', 'webp', 'WebP');

      const btn = $('#psExportPdfBtn', root);
      btn.disabled = true;
      btn.textContent = 'Exportation…';

      try {
        // TEXT / HTML / NATIVE WORD (.docx) / NATIVE EXCEL (.xlsx) / CSV / RTF EXPORTS
        if (['txt', 'html', 'docx', 'xlsx', 'csv', 'rtf'].includes(expFmt)) {
          const xmlEsc = (s) => String(s ?? '')
            .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&apos;');

          const pagesText = [];
          const pagesRows = [];
          const allCsvRows = [];
          for (let i = 0; i < pages.length; i++) {
            const rows = await extractStructuredRowsFromPage(pages[i]);
            const extraTexts = pages[i].items.filter((x) => x.type === 'text').map((x) => x.text).filter(Boolean);
            const finalRows = rows.length ? rows.slice() : (pages[i].ocrText ? pages[i].ocrText.split('\n').map((l) => [l]) : []);
            extraTexts.forEach((et) => finalRows.push([et]));
            pagesRows.push(finalRows);

            const joined = rows.map((r) => r.join(' ')).join('\n') || pages[i].ocrText || '';
            pagesText.push([joined, extraTexts.join('\n')].filter(Boolean).join('\n'));
            if (expFmt === 'csv') {
              if (i > 0) allCsvRows.push([]);
              allCsvRows.push([`--- Page ${i + 1} ---`]);
              finalRows.forEach((r) => allCsvRows.push(r));
            }
          }

          if (expFmt === 'txt') {
            const txtOut = pagesText.map((t, i) => `--- Page ${i + 1} ---\n${t}`).join('\n\n');
            downloadBlob(new Blob([txtOut.trim() || '(Aucun texte détecté)'], { type: 'text/plain;charset=utf-8' }), `${baseName}.txt`);
            incrementProcessed(1);
            return showToast('Document exporté en .TXT !');
          }

          if (expFmt === 'csv') {
            const csv = '\uFEFF' + allCsvRows
              .map((row) => row.map((cell) => `"${String(cell || '').replace(/"/g, '""')}"`).join(';'))
              .join('\r\n');
            downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `${baseName}.csv`);
            incrementProcessed(1);
            return showToast('Tableaux & lignes exportés en CSV (compatible Excel) !');
          }

          if (expFmt === 'xlsx') {
            if (!window.JSZip) throw new Error('JSZip non disponible');
            const zip = new window.JSZip();
            const colLetter = (n) => {
              let s = '', x = n + 1;
              while (x > 0) { const m = (x - 1) % 26; s = String.fromCharCode(65 + m) + s; x = Math.floor((x - 1) / 26); }
              return s;
            };
            const sheetEntries = [];
            const sheetRels = [];
            const contentOverrides = [];

            for (let pi = 0; pi < pagesRows.length; pi++) {
              const sIdx = pi + 1;
              const rows = pagesRows[pi].length ? pagesRows[pi] : [['(Page sans texte détecté — essayez l’OCR local)']];
              const rowXml = rows.map((row, ri) => {
                const cellsXml = row.map((rawVal, ci) => {
                  const val = String(rawVal ?? '').trim();
                  const ref = `${colLetter(ci)}${ri + 1}`;
                  const numCandidate = val.replace(/\s/g, '').replace(',', '.');
                  if (val && /^-?\d+(\.\d+)?$/.test(numCandidate) && Number.isFinite(Number(numCandidate))) {
                    return `<c r="${ref}" t="n"><v>${numCandidate}</v></c>`;
                  }
                  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(val)}</t></is></c>`;
                }).join('');
                return `<row r="${ri + 1}">${cellsXml}</row>`;
              }).join('');
              const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowXml}</sheetData></worksheet>`;
              zip.file(`xl/worksheets/sheet${sIdx}.xml`, sheetXml);
              sheetEntries.push(`<sheet name="Page ${sIdx}" sheetId="${sIdx}" r:id="rId${sIdx}"/>`);
              sheetRels.push(`<Relationship Id="rId${sIdx}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${sIdx}.xml"/>`);
              contentOverrides.push(`<Override PartName="/xl/worksheets/sheet${sIdx}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`);
            }

            zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${contentOverrides.join('')}</Types>`);
            zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
            zip.file('xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetEntries.join('')}</sheets></workbook>`);
            zip.file('xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheetRels.join('')}</Relationships>`);

            const xlsxBlob = await zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
            downloadBlob(xlsxBlob, `${baseName}.xlsx`);
            incrementProcessed(1);
            return showToast('Classeur Excel natif (.XLSX) généré 100 % en local !');
          }

          if (expFmt === 'docx') {
            if (!window.JSZip) throw new Error('JSZip non disponible');
            const zip = new window.JSZip();
            const bodyParts = [];
            for (let pi = 0; pi < pagesRows.length; pi++) {
              if (pi > 0) bodyParts.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
              const rows = pagesRows[pi];
              let ri = 0;
              while (ri < rows.length) {
                const row = rows[ri];
                if (row.length >= 2) {
                  // Group consecutive multi-column rows into a real Word table (<w:tbl>)
                  const tblRows = [];
                  let maxCols = 0;
                  while (ri < rows.length && rows[ri].length >= 2) {
                    maxCols = Math.max(maxCols, rows[ri].length);
                    tblRows.push(rows[ri]);
                    ri++;
                  }
                  const trXml = tblRows.map((r) => {
                    const cells = [];
                    for (let c = 0; c < maxCols; c++) {
                      cells.push(`<w:tc><w:p><w:r><w:t xml:space="preserve">${xmlEsc(r[c] || '')}</w:t></w:r></w:p></w:tc>`);
                    }
                    return `<w:tr>${cells.join('')}</w:tr>`;
                  }).join('');
                  bodyParts.push(`<w:tbl><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:color="CBD5E1"/><w:bottom w:val="single" w:sz="4" w:color="CBD5E1"/><w:left w:val="single" w:sz="4" w:color="CBD5E1"/><w:right w:val="single" w:sz="4" w:color="CBD5E1"/><w:insideH w:val="single" w:sz="4" w:color="E2E8F0"/><w:insideV w:val="single" w:sz="4" w:color="E2E8F0"/></w:tblBorders></w:tblPr>${trXml}</w:tbl>`);
                } else {
                  const line = String(row[0] || '').trim();
                  const isHeading = line.length > 0 && line.length <= 72 && (line === line.toUpperCase() || /^(\d+[\.\)]\s+|CHAPITRE|ARTICLE|TITRE)/i.test(line));
                  if (isHeading) {
                    bodyParts.push(`<w:p><w:r><w:rPr><w:b/><w:sz w:val="26"/></w:rPr><w:t xml:space="preserve">${xmlEsc(line)}</w:t></w:r></w:p>`);
                  } else {
                    bodyParts.push(`<w:p><w:r><w:t xml:space="preserve">${xmlEsc(line)}</w:t></w:r></w:p>`);
                  }
                  ri++;
                }
              }
            }
            const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${bodyParts.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr></w:body></w:document>`;
            zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`);
            zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`);
            zip.file('word/document.xml', docXml);
            const docxBlob = await zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
            downloadBlob(docxBlob, `${baseName}.docx`);
            incrementProcessed(1);
            return showToast('Document Microsoft Word natif (.DOCX) généré 100 % en local !');
          }

          if (expFmt === 'rtf') {
            const rtfBody = pagesText
              .map((t, i) => `{\\b Page ${i + 1}}\\par\n${toRtfUnicode(t)}\\par\\page\n`)
              .join('');
            const rtf = `{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Arial;}}\\f0\\fs22\n${rtfBody}}`;
            downloadBlob(new Blob([rtf], { type: 'application/rtf' }), `${baseName}.rtf`);
            incrementProcessed(1);
            return showToast('Document exporté en Texte enrichi (.RTF) !');
          }

          const htmlBody = pagesText
            .map((t, i) => `<section style="page-break-after:always;margin-bottom:24px;"><h2 style="font-size:13pt;color:#334155;">Page ${i + 1}</h2>${t.split('\n').map((l) => `<p style="margin:4px 0;">${escapeHtml(l)}</p>`).join('')}</section>`)
            .join('');
          const fullHtml = `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><title>${escapeHtml(baseName)}</title><style>body{font-family:Calibri,Arial,sans-serif;line-height:1.5;max-width:820px;margin:24px auto;color:#111827;}</style></head><body>${htmlBody}</body></html>`;

          if (expFmt === 'html') {
            downloadBlob(new Blob([fullHtml], { type: 'text/html;charset=utf-8' }), `${baseName}.html`);
            incrementProcessed(1);
            return showToast('Document exporté en page Web (.HTML) !');
          }
        }

        // NATIVE POWERPOINT (.pptx) — 1 HD SLIDE PER PDF PAGE
        if (expFmt === 'pptx') {
          if (!window.JSZip) throw new Error('JSZip non disponible');
          const zip = new window.JSZip();
          const slideOverrides = [];
          const presRels = [];
          const sldIdLst = [];
          const slideW = 12192000; // 16:9 widescreen EMU
          const slideH = 6858000;

          for (let i = 0; i < pages.length; i++) {
            const p = pages[i];
            const c = document.createElement('canvas');
            let pagePt = { w: 595.28, h: 841.89 };
            if (p.blankA4) {
              c.width = 1190;
              c.height = 1684;
              const ctx = c.getContext('2d');
              ctx.fillStyle = '#ffffff';
              ctx.fillRect(0, 0, c.width, c.height);
            } else {
              const pg = await sources[p.sourceIdx].pdfJsDoc.getPage(p.origIndex + 1);
              const rot = (pg.rotate + p.extraRot) % 360;
              const vp0 = pg.getViewport({ scale: 1, rotation: rot });
              pagePt = { w: vp0.width, h: vp0.height };
              const vp = pg.getViewport({ scale: 1.6, rotation: rot });
              c.width = Math.round(vp.width);
              c.height = Math.round(vp.height);
              await pg.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
            }
            const ann = document.createElement('canvas');
            ann.width = c.width;
            ann.height = c.height;
            drawAnnotations(ann.getContext('2d'), p.items, c.width, c.height, { forExport: true, pagePt });
            c.getContext('2d').drawImage(ann, 0, 0);
            const jpgBlob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.90));
            const sIdx = i + 1;
            zip.file(`ppt/media/slide${sIdx}.jpg`, jpgBlob);

            const aspect = c.width / Math.max(1, c.height);
            let cxEmu = slideW, cyEmu = Math.round(slideW / aspect);
            if (cyEmu > slideH) { cyEmu = slideH; cxEmu = Math.round(slideH * aspect); }
            const offX = Math.round((slideW - cxEmu) / 2);
            const offY = Math.round((slideH - cyEmu) / 2);

            const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:pic><p:nvPicPr><p:cNvPr id="2" name="Page ${sIdx}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${offX}" y="${offY}"/><a:ext cx="${cxEmu}" cy="${cyEmu}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic></p:spTree></p:cSld></p:sld>`;
            zip.file(`ppt/slides/slide${sIdx}.xml`, slideXml);
            zip.file(`ppt/slides/_rels/slide${sIdx}.xml.rels`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/slide${sIdx}.jpg"/></Relationships>`);
            slideOverrides.push(`<Override PartName="/ppt/slides/slide${sIdx}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`);
            presRels.push(`<Relationship Id="rId${sIdx}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${sIdx}.xml"/>`);
            sldIdLst.push(`<p:sldId id="${255 + sIdx}" r:id="rId${sIdx}"/>`);
          }

          zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpg" ContentType="image/jpeg"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>${slideOverrides.join('')}</Types>`);
          zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`);
          zip.file('ppt/presentation.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldIdLst>${sldIdLst.join('')}</p:sldIdLst><p:sldSz cx="${slideW}" cy="${slideH}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`);
          zip.file('ppt/_rels/presentation.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRels.join('')}</Relationships>`);

          const pptxBlob = await zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' });
          downloadBlob(pptxBlob, `${baseName}.pptx`);
          incrementProcessed(1);
          return showToast('Présentation PowerPoint native (.PPTX) générée 100 % en local !');
        }

        // ALL PAGES -> ZIP OF HD PNGs
        if (expFmt === 'zip-png') {
          if (!window.JSZip) throw new Error('JSZip non disponible');
          const zip = new window.JSZip();
          for (let i = 0; i < pages.length; i++) {
            const p = pages[i];
            const c = document.createElement('canvas');
            let pagePt = { w: 595.28, h: 841.89 };
            if (p.blankA4) {
              c.width = 1190;
              c.height = 1684;
              const ctx = c.getContext('2d');
              ctx.fillStyle = '#ffffff';
              ctx.fillRect(0, 0, c.width, c.height);
            } else {
              const pg = await sources[p.sourceIdx].pdfJsDoc.getPage(p.origIndex + 1);
              const rot = (pg.rotate + p.extraRot) % 360;
              const vp0 = pg.getViewport({ scale: 1, rotation: rot });
              pagePt = { w: vp0.width, h: vp0.height };
              const vp = pg.getViewport({ scale: 2, rotation: rot });
              c.width = Math.round(vp.width);
              c.height = Math.round(vp.height);
              await pg.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
            }
            const ann = document.createElement('canvas');
            ann.width = c.width;
            ann.height = c.height;
            drawAnnotations(ann.getContext('2d'), p.items, c.width, c.height, { forExport: true, pagePt });
            c.getContext('2d').drawImage(ann, 0, 0);
            const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
            zip.file(`${baseName}-page-${String(i + 1).padStart(3, '0')}.png`, blob);
          }
          const zipBlob = await zip.generateAsync({ type: 'blob' });
          downloadBlob(zipBlob, `${baseName}-pages-png.zip`);
          incrementProcessed(pages.length);
          return showToast(`${pages.length} page(s) exportée(s) en archive .ZIP PNG !`);
        }

        // EXTRACT ALL EMBEDDED IMAGES -> ZIP
        if (expFmt === 'extract-images') {
          if (!window.JSZip) throw new Error('JSZip non disponible');
          const zip = new window.JSZip();
          const OPS = window.pdfjsLib.OPS;
          let imgIdx = 0;
          const seenNames = new Set();
          for (let i = 0; i < pages.length; i++) {
            const p = pages[i];
            if (p.blankA4 || !sources[p.sourceIdx]) continue;
            const pg = await sources[p.sourceIdx].pdfJsDoc.getPage(p.origIndex + 1);
            // Force rendering on offscreen tiny canvas so pdf.js populates pg.objs
            const vp = pg.getViewport({ scale: 0.25 });
            const off = document.createElement('canvas');
            off.width = Math.max(1, Math.round(vp.width));
            off.height = Math.max(1, Math.round(vp.height));
            await pg.render({ canvasContext: off.getContext('2d'), viewport: vp }).promise;
            const opList = await pg.getOperatorList();
            for (let k = 0; k < opList.fnArray.length; k++) {
              const fn = opList.fnArray[k];
              if (fn === OPS.paintImageXObject || fn === OPS.paintJpegXObject) {
                const objName = opList.argsArray[k]?.[0];
                if (!objName || seenNames.has(`${p.sourceIdx}_${objName}`)) continue;
                seenNames.add(`${p.sourceIdx}_${objName}`);
                try {
                  const obj = pg.objs.get(objName);
                  if (!obj || !obj.width || !obj.height) continue;
                  const ic = document.createElement('canvas');
                  ic.width = obj.width;
                  ic.height = obj.height;
                  const ictx = ic.getContext('2d');
                  if (obj.bitmap) {
                    ictx.drawImage(obj.bitmap, 0, 0);
                  } else if (obj.data) {
                    const idata = ictx.createImageData(obj.width, obj.height);
                    if (obj.data.length === obj.width * obj.height * 4) {
                      idata.data.set(obj.data);
                    } else if (obj.data.length === obj.width * obj.height * 3) {
                      for (let a = 0, b = 0; a < obj.data.length; a += 3, b += 4) {
                        idata.data[b] = obj.data[a];
                        idata.data[b + 1] = obj.data[a + 1];
                        idata.data[b + 2] = obj.data[a + 2];
                        idata.data[b + 3] = 255;
                      }
                    } else {
                      continue;
                    }
                    ictx.putImageData(idata, 0, 0);
                  } else {
                    continue;
                  }
                  const blob = await new Promise((res) => ic.toBlob(res, 'image/png'));
                  if (blob) {
                    imgIdx++;
                    zip.file(`image-${String(imgIdx).padStart(3, '0')}-p${i + 1}.png`, blob);
                  }
                } catch {}
              }
            }
          }
          if (imgIdx === 0) return showToast('Aucune image intégrée détectée dans ce PDF.');
          const zipBlob = await zip.generateAsync({ type: 'blob' });
          downloadBlob(zipBlob, `${baseName}-images.zip`);
          incrementProcessed(imgIdx);
          return showToast(`${imgIdx} image(s) intégrée(s) extraite(s) en .ZIP !`);
        }

        // ===================================================================
        // FULL ADOBE ACROBAT PRO PDF EXPORT
        // ===================================================================
        const loadedSrcDocs = [];
        for (let s = 0; s < sources.length; s++) {
          const d = await window.PDFLib.PDFDocument.load(sources[s].bytes, { ignoreEncryption: true });
          if (s === 0 && Object.keys(formValues).length) {
            try {
              const form = d.getForm();
              for (const [fname, fval] of Object.entries(formValues)) {
                const field = form.getField(fname);
                if (field.constructor.name === 'PDFCheckBox') {
                  fval ? field.check() : field.uncheck();
                } else if (field.constructor.name === 'PDFTextField') {
                  field.setText(String(fval));
                }
              }
            } catch {}
          }
          loadedSrcDocs.push(d);
        }

        const outDoc = await window.PDFLib.PDFDocument.create();
        const decorCfg = {
          pageNumMode: $('#psPageNumbers', root).value,
          globalWm: $('#psGlobalWm', root).value.trim(),
          headerTxt: $('#psHeaderTxt', root).value.trim(),
          footerTxt: $('#psFooterTxt', root).value.trim(),
          batesPrefix: $('#psBatesPrefix', root).value.trim(),
          batesStart: Math.max(1, parseInt($('#psBatesStart', root).value, 10) || 1),
          cropMarks: $('#psCropMarks', root).checked
        };
        const targetPaper = PAPER_SIZES[$('#psPageFormat', root).value] || null;
        const optMode = $('#psOptimizeMode', root).value;
        const flattenRedacted = $('#psFlattenRedacted', root).checked;
        const cropTopMm = Math.max(0, Number($('#psCropTop', root).value || 0));
        const cropBottomMm = Math.max(0, Number($('#psCropBottom', root).value || 0));
        const cropLeftMm = Math.max(0, Number($('#psCropLeft', root).value || 0));
        const cropRightMm = Math.max(0, Number($('#psCropRight', root).value || 0));
        const hasDecor = decorCfg.pageNumMode !== 'none' || !!decorCfg.globalWm || !!decorCfg.headerTxt || !!decorCfg.footerTxt || !!decorCfg.batesPrefix || decorCfg.cropMarks;

        const outForm = outDoc.getForm();
        const usedFieldNames = new Set();
        let ocrFont = null;

        for (let i = 0; i < pages.length; i++) {
          const p = pages[i];
          const hasBlackout = p.items.some((it) => it.type === 'blackout');
          const shouldRasterize = (flattenRedacted && hasBlackout) || optMode !== 'vector';

          let outPage;
          let totalRot = 0;
          let dispW = 595.28;
          let dispH = 841.89;

          if (shouldRasterize) {
            // PHYSICAL RASTERIZATION (destroys text under blackouts / optimizes DPI / grayscale / scan-enhance)
            const targetDpi = optMode === 'mail100' ? 100 : optMode === 'web150' ? 150 : 200;
            const scaleDpi = targetDpi / 72;
            const rCanvas = document.createElement('canvas');

            if (p.blankA4) {
              const baseSize = targetPaper || [595.28, 841.89];
              dispW = baseSize[0];
              dispH = baseSize[1];
              rCanvas.width = Math.round(dispW * scaleDpi);
              rCanvas.height = Math.round(dispH * scaleDpi);
              const rctx = rCanvas.getContext('2d');
              rctx.fillStyle = '#ffffff';
              rctx.fillRect(0, 0, rCanvas.width, rCanvas.height);
            } else {
              const pdfPage = await sources[p.sourceIdx].pdfJsDoc.getPage(p.origIndex + 1);
              const rot = (pdfPage.rotate + p.extraRot) % 360;
              const vp1 = pdfPage.getViewport({ scale: 1, rotation: rot });
              dispW = targetPaper ? targetPaper[0] : vp1.width;
              dispH = targetPaper ? targetPaper[1] : vp1.height;
              const renderScale = (dispW / vp1.width) * scaleDpi;
              const vp = pdfPage.getViewport({ scale: renderScale, rotation: rot });
              rCanvas.width = Math.round(dispW * scaleDpi);
              rCanvas.height = Math.round(dispH * scaleDpi);
              const rctx = rCanvas.getContext('2d');
              rctx.fillStyle = '#ffffff';
              rctx.fillRect(0, 0, rCanvas.width, rCanvas.height);
              const tmp = document.createElement('canvas');
              tmp.width = Math.round(vp.width);
              tmp.height = Math.round(vp.height);
              await pdfPage.render({ canvasContext: tmp.getContext('2d'), viewport: vp }).promise;
              const fit = Math.min(rCanvas.width / tmp.width, rCanvas.height / tmp.height);
              const dw = tmp.width * fit;
              const dh = tmp.height * fit;
              rctx.drawImage(tmp, (rCanvas.width - dw) / 2, (rCanvas.height - dh) / 2, dw, dh);
            }

            if (optMode === 'gray' || optMode === 'scan-enhance') {
              applyPixelFilter(rCanvas, optMode);
            }

            // Burn annotations & decorations directly onto rasterized page
            const annCanvas = document.createElement('canvas');
            annCanvas.width = rCanvas.width;
            annCanvas.height = rCanvas.height;
            const annCtx = annCanvas.getContext('2d');
            drawAnnotations(annCtx, p.items, annCanvas.width, annCanvas.height, { forExport: true, pagePt: { w: dispW, h: dispH } });
            applyPageDecorations(annCtx, annCanvas.width, annCanvas.height, i, pages.length, decorCfg);
            rCanvas.getContext('2d').drawImage(annCanvas, 0, 0);

            const q = optMode === 'mail100' ? 0.72 : optMode === 'web150' ? 0.82 : 0.88;
            const jpgEmb = await outDoc.embedJpg(rCanvas.toDataURL('image/jpeg', q));
            outPage = outDoc.addPage([dispW, dispH]);
            outPage.drawImage(jpgEmb, { x: 0, y: 0, width: dispW, height: dispH });
            totalRot = 0;
          } else {
            // NATIVE VECTOR MODE
            if (p.blankA4) {
              outPage = outDoc.addPage(targetPaper || [595.28, 841.89]);
              totalRot = p.extraRot % 360;
              if (totalRot) outPage.setRotation(window.PDFLib.degrees(totalRot));
            } else {
              const [copied] = await outDoc.copyPages(loadedSrcDocs[p.sourceIdx], [p.origIndex]);
              const origRot = copied.getRotation().angle || 0;
              totalRot = (origRot + p.extraRot) % 360;
              if (p.extraRot) copied.setRotation(window.PDFLib.degrees(totalRot));
              if (targetPaper) {
                const embedded = await outDoc.embedPage(copied);
                const [tw, th] = targetPaper;
                outPage = outDoc.addPage([tw, th]);
                const scale = Math.min(tw / embedded.width, th / embedded.height);
                const dw = embedded.width * scale;
                const dh = embedded.height * scale;
                outPage.drawPage(embedded, { x: (tw - dw) / 2, y: (th - dh) / 2, width: dw, height: dh });
                totalRot = 0;
              } else {
                outPage = outDoc.addPage(copied);
              }
            }

            const { width: pw, height: ph } = outPage.getSize();
            const swapped = totalRot === 90 || totalRot === 270;
            dispW = swapped ? ph : pw;
            dispH = swapped ? pw : ph;

            const hasVisualItems = p.items.some((it) => !['link', 'form-text', 'form-check'].includes(it.type));
            const hasPattern = p.blankA4 && p.pageStyle && p.pageStyle !== 'blank';
            if (hasVisualItems || hasDecor || hasPattern) {
              const scale = 2;
              const annCanvas = document.createElement('canvas');
              annCanvas.width = Math.round(dispW * scale);
              annCanvas.height = Math.round(dispH * scale);
              const annCtx = annCanvas.getContext('2d');
              if (hasPattern) drawPagePattern(annCtx, annCanvas.width, annCanvas.height, p.pageStyle);
              drawAnnotations(annCtx, p.items, annCanvas.width, annCanvas.height, { forExport: true, pagePt: { w: dispW, h: dispH } });
              applyPageDecorations(annCtx, annCanvas.width, annCanvas.height, i, pages.length, decorCfg);

              let finalCanvas = annCanvas;
              if (totalRot !== 0) {
                const rotCanvas = document.createElement('canvas');
                rotCanvas.width = Math.round(pw * scale);
                rotCanvas.height = Math.round(ph * scale);
                const rctx = rotCanvas.getContext('2d');
                rctx.translate(rotCanvas.width / 2, rotCanvas.height / 2);
                rctx.rotate((-totalRot * Math.PI) / 180);
                rctx.drawImage(annCanvas, -annCanvas.width / 2, -annCanvas.height / 2);
                finalCanvas = rotCanvas;
              }
              const pngImg = await outDoc.embedPng(finalCanvas.toDataURL('image/png'));
              outPage.drawImage(pngImg, { x: 0, y: 0, width: pw, height: ph });
            }
          }

          // REAL INTERACTIVE ACROFORMS & CLICKABLE PDF /LINK ANNOTATIONS
          const { width: pageW, height: pageH } = outPage.getSize();
          for (const it of p.items) {
            if (it.type === 'form-text') {
              let fname = (it.fieldName || `champ_${i + 1}`).replace(/[^\w.-]/g, '_');
              while (usedFieldNames.has(fname)) fname += `_${Math.random().toString(36).slice(2, 5)}`;
              usedFieldNames.add(fname);
              const tf = outForm.createTextField(fname);
              tf.addToPage(outPage, {
                x: it.x * pageW,
                y: Math.max(0, (1 - (it.y + it.h)) * pageH),
                width: Math.max(24, it.w * pageW),
                height: Math.max(14, it.h * pageH)
              });
            } else if (it.type === 'form-check') {
              let fname = (it.fieldName || `case_${i + 1}`).replace(/[^\w.-]/g, '_');
              while (usedFieldNames.has(fname)) fname += `_${Math.random().toString(36).slice(2, 5)}`;
              usedFieldNames.add(fname);
              const cb = outForm.createCheckBox(fname);
              cb.addToPage(outPage, {
                x: it.x * pageW,
                y: Math.max(0, (1 - (it.y + it.h)) * pageH),
                width: Math.max(12, it.w * pageW),
                height: Math.max(12, it.h * pageH)
              });
            } else if (it.type === 'link' && it.url) {
              const x1 = it.x * pageW;
              const y1 = Math.max(0, (1 - (it.y + it.h)) * pageH);
              const x2 = (it.x + it.w) * pageW;
              const y2 = Math.min(pageH, (1 - it.y) * pageH);
              const linkRef = outDoc.context.register(
                outDoc.context.obj({
                  Type: 'Annot',
                  Subtype: 'Link',
                  Rect: [x1, y1, x2, y2],
                  Border: [0, 0, 0],
                  A: {
                    Type: 'Action',
                    S: 'URI',
                    URI: window.PDFLib.PDFString.of(it.url)
                  }
                })
              );
              const annotsKey = window.PDFLib.PDFName.of('Annots');
              let annots = outPage.node.lookupMaybe(annotsKey, window.PDFLib.PDFArray);
              if (!annots) {
                annots = outDoc.context.obj([]);
                outPage.node.set(annotsKey, annots);
              }
              annots.push(linkRef);
            }
          }

          // INVISIBLE SEARCHABLE OCR LAYER (if OCR was run on this page)
          if (p.ocrText && p.ocrText.trim()) {
            try {
              if (!ocrFont) ocrFont = await outDoc.embedStandardFont(window.PDFLib.StandardFonts.Helvetica);
              const safeOcr = p.ocrText.replace(/[^\x20-\x7E\xA0-\xFF\n]/g, ' ').split('\n').slice(0, 60);
              safeOcr.forEach((ln, idx) => {
                if (!ln.trim()) return;
                outPage.drawText(ln.slice(0, 140), {
                  x: 24,
                  y: Math.max(16, pageH - 28 - idx * 12),
                  size: 8,
                  font: ocrFont,
                  opacity: 0.001
                });
              });
            } catch {}
          }

          // REAL CROPBOX MARGIN TRIMMING (mm -> pt)
          if (cropTopMm || cropBottomMm || cropLeftMm || cropRightMm) {
            const mb = outPage.getMediaBox();
            const lPt = cropLeftMm * PT_PER_MM;
            const rPt = cropRightMm * PT_PER_MM;
            const tPt = cropTopMm * PT_PER_MM;
            const bPt = cropBottomMm * PT_PER_MM;
            const newW = Math.max(72, mb.width - lPt - rPt);
            const newH = Math.max(72, mb.height - tPt - bPt);
            outPage.setCropBox(mb.x + lPt, mb.y + bPt, newW, newH);
          }
        }

        // EMBEDDED ATTACHMENTS
        for (const att of attachments) {
          try {
            await outDoc.attach(att.bytes, att.name, {
              mimeType: att.type || 'application/octet-stream',
              description: 'Pièce jointe intégrée via Toolityy Studio PDF'
            });
          } catch {}
        }

        // METADATA OR FULL SANITIZE
        if (sanitized) {
          outDoc.setTitle('');
          outDoc.setAuthor('');
          outDoc.setSubject('');
          outDoc.setKeywords([]);
          outDoc.setCreator('');
          outDoc.setProducer('');
        } else {
          const title = $('#psMetaTitle', root).value.trim();
          const author = $('#psMetaAuthor', root).value.trim();
          const subject = $('#psMetaSubject', root).value.trim();
          if (title) outDoc.setTitle(title);
          if (author) outDoc.setAuthor(author);
          if (subject) outDoc.setSubject(subject);
          outDoc.setProducer('toolityy.com Studio PDF Pro Hors-Ligne');
        }

        const bytes = await outDoc.save();
        downloadBlob(new Blob([bytes], { type: 'application/pdf' }), `${baseName}-pro.pdf`);
        incrementProcessed(1);
        showToast('PDF Pro exporté avec succès (0 octet envoyé) !');
      } catch (err) {
        console.error(err);
        showToast('Erreur lors de l’exportation.');
      } finally {
        btn.disabled = false;
        btn.textContent = '⬇ Exporter';
      }
    });
  };
})();
