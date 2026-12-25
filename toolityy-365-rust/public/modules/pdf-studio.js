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

  // =======================================================================
  // PAGE GEOMETRY
  // Items live in "display space": normalized 0..1, origin at the top-left of
  // the page as shown (cropped + rotated). PDF space is the unrotated page box.
  // =======================================================================
  function normRot(r) {
    return ((Math.round((Number(r) || 0) / 90) * 90) % 360 + 360) % 360;
  }

  // Visible box of a pdf-lib page: CropBox clipped to MediaBox, as pdf.js shows it.
  function pageViewBox(page) {
    const norm = (b) => ({
      x: Math.min(b.x, b.x + b.width), y: Math.min(b.y, b.y + b.height),
      width: Math.abs(b.width), height: Math.abs(b.height)
    });
    const m = norm(page.getMediaBox());
    let c = m;
    try { c = norm(page.getCropBox()); } catch {}
    const x = Math.max(m.x, c.x);
    const y = Math.max(m.y, c.y);
    const width = Math.min(m.x + m.width, c.x + c.width) - x;
    const height = Math.min(m.y + m.height, c.y + c.height) - y;
    return width > 0 && height > 0 ? { x, y, width, height } : m;
  }

  function displayPointToPage(u, v, rot, box) {
    const [fx, fy] = rot === 90 ? [v, u] : rot === 180 ? [1 - u, v] : rot === 270 ? [1 - v, 1 - u] : [u, 1 - v];
    return { x: box.x + fx * box.width, y: box.y + fy * box.height };
  }

  function displayRectToPage(r, rot, box) {
    const a = displayPointToPage(r.x, r.y, rot, box);
    const b = displayPointToPage(r.x + r.w, r.y + r.h, rot, box);
    return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
  }

  // Normalized bounding box of an item, its own rotation included.
  function itemCoverBox(it, W, H) {
    const w = Math.abs(it.w || 0) * W;
    const h = Math.abs(it.h || 0) * H;
    const cx = (it.x + (it.w || 0) / 2) * W;
    const cy = (it.y + (it.h || 0) / 2) * H;
    const a = ((it.rotDeg || 0) * Math.PI) / 180;
    const bw = Math.abs(Math.cos(a)) * w + Math.abs(Math.sin(a)) * h;
    const bh = Math.abs(Math.sin(a)) * w + Math.abs(Math.cos(a)) * h;
    return { x: (cx - bw / 2) / W, y: (cy - bh / 2) / H, w: bw / W, h: bh / H };
  }

  // How a text box is hidden by the masks above it: 'redacted' | 'masked' | ''.
  function hiddenBy(box, masks) {
    let state = '';
    for (const m of masks) {
      const ox = Math.min(box.x + box.w, m.x + m.w) - Math.max(box.x, m.x);
      const oy = Math.min(box.y + box.h, m.y + m.h) - Math.max(box.y, m.y);
      if (ox <= 0 || oy <= 0) continue;
      // A redaction touching a run hides the whole run: glyph positions inside
      // it are unknown, so keeping a part could leak the redacted word.
      if (m.type === 'blackout' && oy >= box.h * 0.25) return 'redacted';
      if (m.type === 'whiteout' && ox * oy >= box.w * box.h * 0.5) state = 'masked';
    }
    return state;
  }

  function normalizeUrl(raw) {
    const u = String(raw || '').trim();
    return /^(https?:\/\/|ftp:\/\/|mailto:|tel:)/i.test(u) ? u : `https://${u}`;
  }

  // pdf.js text item -> normalized display box, whatever the text direction.
  function textItemBox(item, vp) {
    const tx = window.pdfjsLib.Util.transform(vp.transform, item.transform);
    const fh = Math.hypot(tx[2], tx[3]) || 12;
    const bl = Math.hypot(tx[0], tx[1]) || 1;
    const len = (item.width || 10) * vp.scale;
    const ux = (tx[0] / bl) * len;
    const uy = (tx[1] / bl) * len;
    const xs = [], ys = [];
    for (const k of [-0.27, 0.9]) {
      xs.push(tx[4] + tx[2] * k, tx[4] + tx[2] * k + ux);
      ys.push(tx[5] + tx[3] * k, tx[5] + tx[3] * k + uy);
    }
    const x1 = Math.max(0, Math.min(...xs) / vp.width);
    const y1 = Math.max(0, Math.min(...ys) / vp.height);
    return {
      str: item.str,
      eol: !!item.hasEOL,
      x: x1,
      y: y1,
      w: Math.min(1, Math.max(0.004, Math.max(...xs) / vp.width - x1)),
      h: Math.min(1, Math.max(0.004, Math.max(...ys) / vp.height - y1)),
      fontSizeNorm: fh / vp.width
    };
  }

  // =======================================================================
  // PDF-LIB OUTPUT HELPERS
  // =======================================================================
  function eachPageDict(page, fn) {
    const L = window.PDFLib;
    const annots = page.node.Annots();
    if (!annots) return;
    for (let i = annots.size() - 1; i >= 0; i--) {
      const d = annots.lookup(i);
      if (d instanceof L.PDFDict) fn(d, annots.get(i), i, annots);
    }
  }

  // Some producers share one Resources dict between all pages: keeping it whole
  // would carry the images of removed / redacted pages into the output.
  function pruneUnusedXObjects(doc, page) {
    const L = window.PDFLib;
    const N = (s) => L.PDFName.of(s);
    const res = page.node.Resources();
    const xobj = res && res.lookup(N('XObject'));
    if (!(xobj instanceof L.PDFDict) || !xobj.keys().length) return;
    const contents = page.node.Contents();
    const streams = contents instanceof L.PDFArray
      ? Array.from({ length: contents.size() }, (_, i) => contents.lookup(i))
      : [contents].filter(Boolean);
    const used = new Set();
    const collect = (st) => {
      if (!(st instanceof L.PDFRawStream)) return false;
      const bytes = L.decodePDFRawStream(st).decode();
      let txt = '';
      for (let i = 0; i < bytes.length; i += 32768) txt += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
      for (const m of txt.matchAll(/\/([^\s/<>[\](){}%]+)/g)) used.add(m[1].replace(/#([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))));
      return true;
    };
    try {
      if (!streams.every(collect)) return;
      const keep = xobj.keys().filter((k) => used.has(k.decodeText()));
      // Old-style forms without own Resources read the page's: leave those alone.
      for (const k of keep) {
        const x = xobj.lookup(k);
        if (x instanceof L.PDFStream && x.dict.lookup(N('Subtype')) === N('Form') && !x.dict.has(N('Resources'))) return;
      }
      if (keep.length === xobj.keys().length) return;
      const newX = doc.context.obj({});
      keep.forEach((k) => newX.set(k, xobj.get(k)));
      const newRes = res.clone(doc.context);
      newRes.set(N('XObject'), newX);
      page.node.set(N('Resources'), newRes);
    } catch {}
  }

  // Like PDFDocument.copyPages(), which copies a page again each time a link or a
  // widget points at it. Here the new references are known from the start, so they
  // lead to the real page. pageRefs remembers them between two calls.
  async function copyPagesLinked(outDoc, srcDoc, idxs, pageRefs) {
    const L = window.PDFLib;
    await srcDoc.flush();
    const srcPages = srcDoc.getPages();
    const copier = L.PDFObjectCopier.for(srcDoc.context, outDoc.context);
    const refs = idxs.map(() => outDoc.context.nextRef());
    pageRefs.forEach((ref, i) => copier.traversedObjects.set(srcPages[i].ref, ref));
    idxs.forEach((i, k) => {
      copier.traversedObjects.set(srcPages[i].ref, refs[k]);
      if (!pageRefs.has(i)) pageRefs.set(i, refs[k]);
    });
    return idxs.map((i, k) => {
      const node = copier.copy(srcPages[i].node);
      outDoc.context.assign(refs[k], node);
      return L.PDFPage.of(node, refs[k], outDoc);
    });
  }

  // pdf-lib writes every object it holds, referenced or not: drop the orphans
  // (widgets of redacted pages, replaced resources...) so nothing leaks.
  function dropUnreachable(ctx) {
    const L = window.PDFLib;
    const seen = new Set();
    const stack = [ctx.trailerInfo.Root, ctx.trailerInfo.Info];
    while (stack.length) {
      const o = stack.pop();
      if (o instanceof L.PDFRef) {
        if (seen.has(o)) continue;
        seen.add(o);
        stack.push(ctx.lookup(o));
      } else if (o instanceof L.PDFDict) {
        for (const [, v] of o.entries()) stack.push(v);
      } else if (o instanceof L.PDFArray) {
        for (let i = 0; i < o.size(); i++) stack.push(o.get(i));
      } else if (o instanceof L.PDFStream) {
        stack.push(o.dict);
      }
    }
    for (const [ref] of ctx.enumerateIndirectObjects()) if (!seen.has(ref)) ctx.delete(ref);
  }

  // Page widgets are copied without the document's AcroForm: register their root
  // fields again, otherwise the exported form can no longer be filled in.
  function rebuildAcroForm(outDoc, srcDocs, usedNames) {
    const L = window.PDFLib;
    const N = (s) => L.PDFName.of(s);
    const ctx = outDoc.context;
    const kept = new Set();
    const roots = new Set();
    let signatures = 0;
    for (const page of outDoc.getPages()) {
      eachPageDict(page, (d, ref) => {
        if (d.lookup(N('Subtype')) !== N('Widget') || !(ref instanceof L.PDFRef)) return;
        let ft = null, cur = d, rootRef = ref;
        for (let depth = 0; cur && depth < 40; depth++) {
          ft = ft || cur.lookup(N('FT'));
          const parent = cur.get(N('Parent'));
          if (!(parent instanceof L.PDFRef) || !(ctx.lookup(parent) instanceof L.PDFDict)) break;
          rootRef = parent;
          cur = ctx.lookup(parent);
        }
        if (ft === N('Sig')) {
          // A rewritten file cannot keep a valid digital signature.
          if (d.has(N('V')) || cur.has(N('V'))) signatures++;
          d.delete(N('V'));
          return;
        }
        if (!ft) return;
        kept.add(ref);
        roots.add(rootRef);
      });
    }
    if (!roots.size) return signatures;

    const prune = (ref) => {
      const d = ctx.lookup(ref);
      if (!(d instanceof L.PDFDict)) return false;
      const kids = d.lookup(N('Kids'));
      if (!(kids instanceof L.PDFArray)) return kept.has(ref);
      for (let i = kids.size() - 1; i >= 0; i--) if (!prune(kids.get(i))) kids.remove(i);
      return kids.size() > 0;
    };
    const form = outDoc.getForm().acroForm;
    for (const ref of roots) {
      prune(ref);
      const d = ctx.lookup(ref);
      const t = d.lookup(N('T'));
      const base = t && t.decodeText ? t.decodeText() : 'champ';
      let name = base;
      for (let k = 2; usedNames.has(name); k++) name = `${base}_${k}`;
      if (name !== base || !t) d.set(N('T'), L.PDFHexString.fromText(name));
      usedNames.add(name);
      form.addField(ref);
    }
    // Default resources (fonts) and appearance used by the fields.
    for (const src of srcDocs) {
      const af = src.catalog.lookup(N('AcroForm'));
      if (!(af instanceof L.PDFDict)) continue;
      const copier = L.PDFObjectCopier.for(src.context, ctx);
      for (const key of ['DA', 'Q', 'NeedAppearances']) {
        const v = af.lookup(N(key));
        if (v && !form.dict.has(N(key))) form.dict.set(N(key), copier.copy(v));
      }
      const dr = af.lookup(N('DR'));
      if (!(dr instanceof L.PDFDict)) continue;
      const newDr = copier.copy(dr);
      const curDr = form.dict.lookup(N('DR'));
      if (!(curDr instanceof L.PDFDict)) { form.dict.set(N('DR'), newDr); continue; }
      const from = newDr.lookup(N('Font'));
      if (!(from instanceof L.PDFDict)) continue;
      const to = curDr.lookup(N('Font'));
      if (!(to instanceof L.PDFDict)) { curDr.set(N('Font'), from); continue; }
      for (const [k, v] of from.entries()) if (!to.has(k)) to.set(k, v);
    }
    return signatures;
  }

  // Fit a page into a paper size by changing its frame, not by redrawing it:
  // rotation, links and form fields survive.
  function fitPageToPaper(page, rot, paper) {
    const L = window.PDFLib;
    const N = (s) => L.PDFName.of(s);
    const box = pageViewBox(page);
    const swapped = rot === 90 || rot === 270;
    const frameW = swapped ? paper[1] : paper[0];
    const frameH = swapped ? paper[0] : paper[1];
    const s = Math.min(frameW / box.width, frameH / box.height);
    const tx = (frameW - box.width * s) / 2 - box.x * s;
    const ty = (frameH - box.height * s) / 2 - box.y * s;
    const ctx = page.doc.context;
    page.node.normalize();
    page.node.wrapContentStreams(
      ctx.register(ctx.contentStream([
        L.pushGraphicsState(),
        L.concatTransformationMatrix(s, 0, 0, s, tx, ty),
        L.rectangle(box.x, box.y, box.width, box.height),
        L.clip(),
        L.endPath()
      ])),
      ctx.register(ctx.contentStream([L.popGraphicsState()]))
    );
    const mapPairs = (arr) => {
      for (let i = 0; i < arr.size(); i++) {
        const v = arr.lookup(i);
        if (v instanceof L.PDFArray) mapPairs(v);
        else if (v instanceof L.PDFNumber) arr.set(i, L.PDFNumber.of(v.asNumber() * s + (i % 2 ? ty : tx)));
      }
    };
    eachPageDict(page, (d) => {
      for (const key of ['Rect', 'QuadPoints', 'Vertices', 'L', 'InkList', 'CL']) {
        const arr = d.lookup(N(key));
        if (arr instanceof L.PDFArray) mapPairs(arr);
      }
    });
    page.setMediaBox(0, 0, frameW, frameH);
    page.setCropBox(0, 0, frameW, frameH);
    ['BleedBox', 'TrimBox', 'ArtBox'].forEach((k) => page.node.delete(N(k)));
  }

  function sanitizeOutput(outDoc) {
    const L = window.PDFLib;
    const N = (s) => L.PDFName.of(s);
    const ctx = outDoc.context;
    ctx.trailerInfo.Info = undefined;
    const clean = (o) => {
      if (o instanceof L.PDFStream) o = o.dict;
      if (o instanceof L.PDFArray) { for (let i = 0; i < o.size(); i++) clean(o.get(i)); return; }
      if (!(o instanceof L.PDFDict)) return;
      ['Metadata', 'PieceInfo', 'LastModified'].forEach((k) => o.delete(N(k)));
      const sub = o.lookup(N('Subtype'));
      if (o.has(N('Rect')) && sub && sub !== N('Widget')) ['T', 'M', 'CreationDate', 'NM'].forEach((k) => o.delete(N(k)));
      for (const [, v] of o.entries()) if (!(v instanceof L.PDFRef)) clean(v);
    };
    for (const [, obj] of ctx.enumerateIndirectObjects()) clean(obj);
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
        <button type="button" class="btn btn-sm" id="psBackToDocBtn" style="display:none;margin-bottom:10px;">↩ Revenir au document en cours</button>
        <div class="dropzone" id="psDrop" style="padding:44px 24px;">
          <input type="file" id="psInput" accept="application/pdf,image/*,.txt,.md" multiple />
          <div class="dropzone-title" style="font-size:1.18rem;">Ouvrir un PDF, des Images ou du Texte dans le Studio Pro</div>
          <div class="dropzone-sub">Interface façon Google Docs + puissance Adobe Pro : édition texte, tableaux, paraphe multi-pages, AcroForm, liens, biffure 200 DPI, Bates &amp; exports multi-formats — vos fichiers restent sur cet appareil</div>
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
                    <button type="button" class="gdoc-menu-item" data-menu-act="tab-pro-ocr"><span>🔍 OCR (Scan → Texte)</span></button>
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
                    <div class="gdoc-menu-sep"></div>
                    <button type="button" class="gdoc-menu-item" data-menu-act="cert-sign"><span>✍ Signer avec un certificat</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="cert-verify"><span>✓ Vérifier les signatures</span></button>
                    <button type="button" class="gdoc-menu-item" data-menu-act="cert-lock"><span>🔒 Protéger par mot de passe</span></button>
                    <div class="gdoc-menu-sep"></div>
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
            <button type="button" class="btn btn-sm" id="psCancelExportBtn" style="display:none;">✕ Annuler</button>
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
          <button type="button" class="pdf-tool-btn" data-mode="edit-text" title="Cliquez sur une ligne du PDF pour la modifier, glissez-la pour la déplacer">✏ Modifier texte</button>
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
          <button type="button" class="pdf-tool-btn" data-mode="whiteout" title="Correcteur blanc : masque le contenu sans le retirer du fichier (pour supprimer, utilisez Biffer)">▭ Correcteur</button>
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
                <p style="font-size:0.76rem;color:var(--text-muted);margin:0;">Purge auteur, logiciel, dates, sujet, métadonnées XMP et auteurs des annotations avant partage externe. Les pièces jointes et le contenu des images sont conservés.</p>
                <button type="button" class="btn btn-sm btn-danger" id="psSanitizeBtn">🧹 Purger toutes les métadonnées</button>
              </div>
              <div id="psCertBox" style="display:flex;flex-direction:column;gap:12px;"></div>
            </div>

            <!-- TAB 4: PRO TOOLS (OCR, SPLIT, COMPARE, COMMENTS, PREFLIGHT, PREPRESS) -->
            <div id="psInspectorPro" style="display:none; flex-direction:column; gap:12px;">
              <div class="inspector-section">
                <div class="inspector-title">OCR (Scan → Texte)</div>
                <button type="button" class="btn btn-sm btn-primary" id="psOcrPageBtn">🔍 Lancer OCR sur cette page</button>
                <p style="font-size:0.74rem;color:var(--text-muted);margin:4px 0 0;">Lecture faite sur votre appareil, en français et en anglais : vos pages ne sont pas envoyées.</p>
                <textarea class="textarea" id="psOcrOut" rows="3" placeholder="Le texte reconnu du scan apparaîtra ici…" style="display:none;font-size:0.78rem;margin-top:6px;"></textarea>
              </div>

              <div class="inspector-section">
                <div class="inspector-title">Extraire / Fractionner pages</div>
                <div style="display:flex;gap:6px;">
                  <input class="input" id="psSplitRange" placeholder="Ex: 1-3, 5" style="padding:6px 8px;font-size:0.8rem;flex:1;" />
                  <button type="button" class="btn btn-sm" id="psSplitBtn">✂ Extraire</button>
                </div>
                <button type="button" class="btn btn-sm" id="psSplitFilesBtn" title="Crée un PDF par plage séparée par une virgule, ou un PDF par page si le champ est vide">🗂 Fractionner : un PDF par plage (.zip)</button>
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
    let dirty = false; // changes not exported yet
    let lastDeleted = null; // { page, idx } — last removed page, restored by Ctrl+Z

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

    // Text changed inside the PDF itself, kept with the source page it belongs to.
    const pageEdits = (p) => (p.blankA4 ? undefined : (sources[p.sourceIdx].edits || {})[p.origIndex]);
    const snapshot = (p) => Object.assign(cloneItems(p.items), { edits: pageEdits(p) });

    let signedWarned = false;
    function pushUndo(p) {
      if (!signedWarned && sources.some((s) => s.signed)) {
        signedWarned = true;
        setTimeout(() => showToast('Attention : ce PDF est signé par certificat. Le modifier annule la signature, qui sera retirée à l’export.'), 0);
      }
      p.undoStack.push(snapshot(p));
      if (p.undoStack.length > 35) p.undoStack.shift();
      p.redoStack = [];
      dirty = true;
      lastDeleted = null;
      lastStyleEdit = { key: '', at: 0 };
      updateUndoRedoUI();
    }

    // Sliders and colour pickers fire many events: one undo step per gesture.
    let lastStyleEdit = { key: '', at: 0 };
    function pushUndoOnce(p, key) {
      const now = Date.now();
      if (lastStyleEdit.key !== key || now - lastStyleEdit.at > 900) pushUndo(p);
      lastStyleEdit = { key, at: now };
    }

    // =======================================================================
    // SHARED PAGE ACCESS (SIZE, TEXT, OFFSCREEN RENDER)
    // =======================================================================
    function blankSize(p) {
      return p.extraRot % 180 ? { w: 841.89, h: 595.28 } : { w: 595.28, h: 841.89 };
    }

    function pageRotation(pdfPage, p) {
      return normRot(pdfPage.rotate + p.extraRot);
    }

    async function pageDisplaySize(p) {
      if (p.blankA4) return blankSize(p);
      const pdfPage = await sources[p.sourceIdx].pdfJsDoc.getPage(p.origIndex + 1);
      const vp = pdfPage.getViewport({ scale: 1, rotation: pageRotation(pdfPage, p) });
      return { w: vp.width, h: vp.height };
    }

    // Text runs in display space; recognized words when the page has no real text.
    async function getPageTextItems(p) {
      let list = [];
      if (!p.blankA4 && sources[p.sourceIdx]) {
        const pdfPage = await sources[p.sourceIdx].pdfJsDoc.getPage(p.origIndex + 1);
        const vp = pdfPage.getViewport({ scale: 1, rotation: pageRotation(pdfPage, p) });
        const tc = await pdfPage.getTextContent();
        for (const item of tc.items) {
          if (item.str) list.push(textItemBox(item, vp));
          else if (item.hasEOL && list.length) list[list.length - 1].eol = true;
        }
      }
      if (!list.some((t) => t.str.trim())) list = (p.ocrWords || []).map((w) => ({ ...w, ocr: true }));
      return list;
    }

    function masksAbove(p, fromIdx, W, H) {
      return p.items.slice(fromIdx)
        .filter((it) => it.type === 'blackout' || it.type === 'whiteout')
        .map((it) => ({ type: it.type, ...itemCoverBox(it, W, H) }));
    }

    // What a reader of the page can still see: redacted runs become a black bar,
    // runs under the white corrector are dropped. Used by every text export.
    async function getVisibleTextItems(p) {
      const { w, h } = await pageDisplaySize(p);
      const masks = masksAbove(p, 0, w, h);
      const out = [];
      for (const t of await getPageTextItems(p)) {
        const hid = t.str.trim() ? hiddenBy(t, masks) : '';
        if (hid === 'redacted') out.push({ ...t, str: '█████', hidden: true });
        else if (!hid) out.push(t);
      }
      return out;
    }

    // Text typed by the user (blocks, tables, charts), one array per row.
    async function getAddedRows(p) {
      const { w, h } = await pageDisplaySize(p);
      const W = 780, H = (780 * h) / w;
      const rows = [];
      p.items.forEach((it, idx) => {
        if (!['text', 'table', 'chart'].includes(it.type)) return;
        const b = getItemBounds(it, W, H, overlayCtx);
        const box = { x: b.x / W, y: b.y / H, w: b.w / W, h: b.h / H };
        if (hiddenBy(box, masksAbove(p, idx + 1, w, h))) return;
        if (it.type === 'text') String(it.text || '').split('\n').forEach((l) => { if (l.trim()) rows.push([l]); });
        else if (it.type === 'table') (it.rows || []).forEach((r) => rows.push(r.map((c) => String(c ?? ''))));
        else {
          if (it.title) rows.push([it.title]);
          (it.data || []).forEach((d) => rows.push([String(d.label ?? ''), String(d.val ?? '')]));
        }
      });
      return rows;
    }

    // Fields edited in the panel are painted through pdf.js's annotation storage.
    function renderOptionsFor(p) {
      return p.sourceIdx === 0 && formDirty.size ? { annotationMode: 3 } : {};
    }

    function newCanvas(w, h) {
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(w));
      c.height = Math.max(1, Math.round(h));
      return c;
    }
    // Large bitmaps are only freed at the next GC unless they are shrunk.
    const freeCanvas = (c) => { c.width = 0; c.height = 0; };

    async function renderPageToCanvas(p, scale, { annotate = true, filter = '', decor = null, pageIdx = 0 } = {}) {
      const { w, h } = await pageDisplaySize(p);
      // Stay below the browser canvas limits (posters, plans): a too large
      // canvas is silently blank.
      const k = Math.min(scale, 16000 / Math.max(w, h), Math.sqrt(1.2e8 / (w * h)));
      const c = newCanvas(w * k, h * k);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, c.width, c.height);
      if (p.blankA4) {
        drawPagePattern(ctx, c.width, c.height, p.pageStyle);
      } else {
        const pdfPage = await sources[p.sourceIdx].pdfJsDoc.getPage(p.origIndex + 1);
        const vp = pdfPage.getViewport({ scale: k, rotation: pageRotation(pdfPage, p) });
        await pdfPage.render({ canvasContext: ctx, viewport: vp, ...renderOptionsFor(p) }).promise;
        try { pdfPage.cleanup(); } catch {}
      }
      if (filter) applyPixelFilter(c, filter);
      if ((annotate && p.items.length) || decor) {
        const ann = newCanvas(c.width, c.height);
        const actx = ann.getContext('2d');
        if (annotate) drawAnnotations(actx, p.items, ann.width, ann.height, { forExport: true, pagePt: { w, h } });
        if (decor) applyPageDecorations(actx, ann.width, ann.height, pageIdx, pages.length, decor);
        ctx.drawImage(ann, 0, 0);
        freeCanvas(ann);
      }
      return c;
    }

    // Quarter turn of the page contents (items, history, OCR words) so that every
    // mark, redactions first, stays on what it covers.
    function rotateItemsCw(items, W, H) {
      return items.map((it) => {
        const n = { ...it };
        if (it.pagePt) n.pagePt = { w: it.pagePt.h, h: it.pagePt.w };
        for (const k of ['sizeNorm', 'strokeNorm', 'widthNorm']) if (it[k]) n[k] = (it[k] * W) / H;
        if (it.type === 'draw') {
          n.points = (it.points || []).map((q) => ({ x: 1 - q.y, y: q.x }));
        } else if (it.type === 'measure' || (it.type === 'shape' && (it.shapeKind === 'line' || it.shapeKind === 'arrow'))) {
          Object.assign(n, { x: 1 - it.y, y: it.x, w: -it.h, h: it.w });
        } else if (['whiteout', 'blackout', 'highlight', 'link', 'form-text', 'form-check', 'shape'].includes(it.type)) {
          Object.assign(n, { x: 1 - it.y - it.h, y: it.x, w: it.h, h: it.w });
        } else {
          const b = getItemBounds(it, W, H, overlayCtx);
          const cx = 1 - (b.y + b.h / 2) / H;
          const cy = (b.x + b.w / 2) / W;
          if (it.type === 'text' || it.type === 'check') {
            n.x = cx + (it.x * W - (b.x + b.w / 2)) / H;
            n.y = cy + (it.y * H - (b.y + b.h / 2)) / W;
          } else {
            n.w = (it.w * W) / H;
            n.h = (it.h * H) / W;
            n.x = cx - n.w / 2;
            n.y = cy - n.h / 2;
          }
          if (it.type !== 'stamp' && it.type !== 'note') {
            const r = (it.rotDeg || 0) + 90;
            n.rotDeg = r > 180 ? r - 360 : r;
          }
        }
        return n;
      });
    }

    const rotateWordsCw = (words) => words.map((q) => ({ ...q, x: 1 - q.y - q.h, y: q.x, w: q.h, h: q.w }));

    async function rotatePageCw(p) {
      const { w, h } = await pageDisplaySize(p);
      const W = 780, H = (780 * h) / w;
      p.items = rotateItemsCw(p.items, W, H);
      const turn = (s) => Object.assign(rotateItemsCw(s, W, H), { edits: s.edits });
      p.undoStack = p.undoStack.map(turn);
      p.redoStack = p.redoStack.map(turn);
      if (p.ocrWords) p.ocrWords = rotateWordsCw(p.ocrWords);
      p.extraRot = (p.extraRot + 90) % 360;
      dirty = true;
      searchMatches = [];
      renderThumbnails();
      if (curPage() === p) await renderActivePage();
    }

    // Reorder / delete / insert while keeping the same page on screen.
    function changePages(fn) {
      const active = pages[activePageIdx];
      fn();
      const idx = pages.indexOf(active);
      activePageIdx = idx >= 0 ? idx : Math.min(activePageIdx, pages.length - 1);
      dirty = true;
      lastDeleted = null;
      searchMatches = []; // they are stored by page number
      renderThumbnails();
      renderActivePage();
    }

    // Save through the host. It returns false when the user cancels or the write
    // fails, and true once it has already announced where the file went.
    async function deliver(blob, fileName, msg, { count = 1, notice = '' } = {}) {
      const res = await downloadBlob(blob, fileName);
      if (res === false) return false;
      incrementProcessed(count);
      if (notice) showToast(`${msg} ${notice}`);
      else if (res !== true) showToast(msg);
      return true;
    }

    // Name typed by the user -> usable file name.
    const fileBase = () => baseName.replace(/[\\/:*?"<>|\x00-\x1f]+/g, '-').trim() || 'document';

    // Long jobs: visible progress, cancel button, and regular breaks for the UI.
    let currentJob = null;
    function startJob() {
      currentJob = { cancelled: false, last: Date.now() };
      $('#psCancelExportBtn', root).style.display = '';
      return currentJob;
    }
    function endJob() {
      currentJob = null;
      $('#psCancelExportBtn', root).style.display = 'none';
    }
    async function jobStep(job, i, n) {
      if (!job) return;
      if (n > 1) $('#psExportPdfBtn', root).textContent = `Exportation… ${i + 1}/${n}`;
      if (Date.now() - job.last > 40) {
        await new Promise((r) => setTimeout(r, 0));
        job.last = Date.now();
      }
      if (job.cancelled) throw Object.assign(new Error('cancelled'), { name: 'JobCancelled' });
    }

    function updateUndoRedoUI() {
      const p = curPage();
      $('#psUndoBtn', root).disabled = !p || (p.undoStack.length === 0 && !lastDeleted);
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
      const pt = it.pagePt || pagePt || currentPagePt; // measured on its own page
      const pw = pt.w || 595.28;
      const ph = pt.h || 841.89;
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
        // Masks are always opaque: a translucent redaction would stay readable.
        ctx.globalAlpha = (it.type === 'blackout' || it.type === 'whiteout') ? 1 : (it.opacity ?? 1);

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
              // Shrink long values instead of cutting them off.
              const need = ctx.measureText(cellTxt).width;
              const room = Math.max(4, cw - 12);
              if (need > room) ctx.font = ctx.font.replace(/[\d.]+px/, `${Math.max(4, Math.floor((px * room) / need * 10) / 10)}px`);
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
        currentPagePt = blankSize(p);
        const w = Math.round((p.extraRot % 180 ? 1123 : 794) * zoom);
        const h = Math.round((p.extraRot % 180 ? 794 : 1123) * zoom);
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
      const rot = pageRotation(pdfPage, p);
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

      pageRenderTask = pdfPage.render({ canvasContext: baseCtx, viewport: renderVp, ...renderOptionsFor(p) });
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
          .map((item) => textItemBox(item, vp));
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
          if (pg.extraRot % 180) { tc.width = 155; tc.height = 110; }
          tctx.fillStyle = '#ffffff';
          tctx.fillRect(0, 0, tc.width, tc.height);
          return;
        }
        const srcT = sources[pg.sourceIdx];
        if (!srcT) return;
        srcT.pdfJsDoc.getPage(pg.origIndex + 1).then((pdfPage) => {
          if (runSeq !== thumbRunSeq || !tc.isConnected) return;
          const rot = pageRotation(pdfPage, pg);
          const vp0 = pdfPage.getViewport({ scale: 1, rotation: rot });
          const sc = 115 / vp0.width;
          const vp = pdfPage.getViewport({ scale: sc, rotation: rot });
          tc.width = Math.round(vp.width);
          tc.height = Math.round(vp.height);
          return pdfPage.render({ canvasContext: tctx, viewport: vp }).promise;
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
        }, { root: list.closest('.studio-thumbs'), rootMargin: '300px 0px' }); // the scrolling ancestor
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
          changePages(() => { [pages[i - 1], pages[i]] = [pages[i], pages[i - 1]]; });
        });
        card.querySelector('[data-act="down"]').addEventListener('click', () => {
          if (i >= pages.length - 1) return;
          changePages(() => { [pages[i + 1], pages[i]] = [pages[i], pages[i + 1]]; });
        });
        card.querySelector('[data-act="rot"]').addEventListener('click', () => rotatePageCw(p));
        card.querySelector('[data-act="dup"]').addEventListener('click', () => {
          changePages(() => pages.splice(i + 1, 0, {
            ...p,
            id: uid(),
            items: cloneItems(p.items),
            undoStack: [],
            redoStack: []
          }));
          showToast('Page dupliquée.');
        });
        card.querySelector('[data-act="del"]').addEventListener('click', () => {
          if (pages.length <= 1) return showToast('Impossible de supprimer la dernière page.');
          if (activePageIdx === i) selectedId = null;
          changePages(() => pages.splice(i, 1));
          lastDeleted = { page: p, idx: i };
          updateUndoRedoUI();
          showToast(`Page ${i + 1} supprimée. Ctrl+Z pour la rétablir.`);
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
    // EDIT EXISTING TEXT: REPLACED INSIDE THE PDF (pdf-text-edit.js)
    // =======================================================================
    const siblings = {};
    function loadSibling(file, name) {
      if (window[name]) return Promise.resolve(window[name]);
      siblings[file] = siblings[file] || new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = `./modules/${file}`;
        s.onload = () => resolve(window[name]);
        s.onerror = () => { delete siblings[file]; reject(new Error(`${file} introuvable`)); };
        document.head.appendChild(s);
      });
      return siblings[file];
    }

    let textBusy = false; // the PDF is being written again

    async function textContext(p) {
      const src = sources[p.sourceIdx];
      if (p.blankA4 || !src || src.rasterOnly) return null;
      const T = await loadSibling('pdf-text-edit.js', 'ToolityyPdfText');
      await T.prepare();
      if (!src.work) src.work = await window.PDFLib.PDFDocument.load(src.bytes, { updateMetadata: false });
      const page = src.work.getPage(p.origIndex);
      const box = pageViewBox(page);
      const rot = normRot(page.getRotation().angle + p.extraRot);
      const toDisplay = (q) => {
        const fx = (q.x - box.x) / box.width, fy = (q.y - box.y) / box.height;
        const [x, y] = rot === 90 ? [fy, fx] : rot === 180 ? [1 - fx, fy] : rot === 270 ? [1 - fy, 1 - fx] : [fx, 1 - fy];
        return { x, y };
      };
      return { T, src, lines: T.analyzePage(src.work, page).lines, toPage: (q) => displayPointToPage(q.x, q.y, rot, box), toDisplay };
    }

    // The edited PDF becomes the source: screen, search and every export follow it.
    async function publishSource(src, doc) {
      dropUnreachable(doc.context);
      const bytes = await doc.save({ updateFieldAppearances: false });
      const old = src.pdfJsDoc;
      const next = await window.pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
      // Values typed in the form panel live in the previous pdf.js document.
      for (const [k, v] of Object.entries((old.annotationStorage && old.annotationStorage.getAll && old.annotationStorage.getAll()) || {})) next.annotationStorage.setValue(k, v);
      Object.assign(src, { bytes, pdfJsDoc: next, work: doc });
      searchMatches = [];
      $('#psSearchCount', root).textContent = '';
      renderThumbnails();
      await renderActivePage();
      try { await old.destroy(); } catch {}
    }

    async function applyLineEdit(p, edit) {
      const { T, src } = await textContext(p);
      const res = T.applyEdit(src.work, p.origIndex, edit); // throws before changing anything
      if (res.unchanged) return res;
      const before = src.edits;
      src.base = src.base || src.bytes;
      pushUndo(p);
      src.edits = { ...before, [p.origIndex]: [...((before || {})[p.origIndex] || []), edit] };
      try {
        await publishSource(src, src.work);
      } catch (err) {
        src.edits = before;
        src.work = null;
        p.undoStack.pop();
        updateUndoRedoUI();
        throw err;
      }
      return res;
    }

    // Undo / redo: start again from the original file with the edits that remain.
    async function restoreEdits(p, edits) {
      if (p.blankA4 || pageEdits(p) === edits) return;
      const src = sources[p.sourceIdx];
      textBusy = true;
      try {
        const T = await loadSibling('pdf-text-edit.js', 'ToolityyPdfText');
        src.edits = { ...src.edits, [p.origIndex]: edits };
        const doc = await window.PDFLib.PDFDocument.load(src.base, { updateMetadata: false });
        for (const [i, list] of Object.entries(src.edits)) for (const e of list || []) T.applyEdit(doc, Number(i), e);
        await publishSource(src, doc);
      } catch (err) {
        console.error(err);
        showToast('Cette étape n’a pas pu être annulée ou rétablie.');
      } finally {
        textBusy = false;
      }
    }

    // Old method, when the text cannot be reached safely: covered, not removed.
    function coverText(p, box, newVal, why) {
      pushUndo(p);
      p.items.push({ id: uid(), type: 'whiteout', x: box.x - 0.003, y: box.y - 0.002, w: box.w + 0.008, h: box.h + 0.004, opacity: 1 });
      if (newVal) {
        const item = {
          id: uid(), type: 'text', x: box.x, y: box.y, text: newVal, sizeNorm: box.fontSizeNorm, color: styleState.color,
          fontFamily: styleState.fontFamily, bold: styleState.bold, italic: styleState.italic, underline: styleState.underline,
          align: styleState.align, rotDeg: 0, textBg: false, opacity: 1
        };
        p.items.push(item);
        selectedId = item.id;
      }
      redrawOverlay();
      showToast(`⚠ Remplacement direct impossible (${why}). L’ancien texte est caché mais RESTE dans le PDF : pour une donnée sensible, utilisez Biffer.`);
    }

    async function startLineEdit(p, pt, e) {
      if (textBusy) return showToast('Modification précédente en cours…');
      const from = { x: e.clientX, y: e.clientY };
      const released = new Promise((resolve) => window.addEventListener('pointerup', resolve, { once: true }));
      let ctx = null;
      try { ctx = await textContext(p); } catch (err) { console.warn('text edit', err); }
      if (curPage() !== p || mode !== 'edit-text') return;
      const at = ctx && ctx.toPage(pt);
      const idx = ctx ? ctx.T.hitLine(ctx.lines, at.x, at.y) : -1;
      const line = idx >= 0 ? ctx.lines[idx] : null;
      let box = currentPageTextBoxes.find((b) => pt.x >= b.x - 0.006 && pt.x <= b.x + b.w + 0.008 && pt.y >= b.y - 0.006 && pt.y <= b.y + b.h + 0.008);
      if (!line && !box) return showToast('Cliquez directement sur un texte du PDF pour le modifier.');
      const quad = (dx = 0, dy = 0) => ctx.T.lineQuad(line).map((q) => ctx.toDisplay({ x: q.x + dx, y: q.y + dy }));
      if (line) {
        const q = quad();
        const xs = q.map((c) => c.x), ys = q.map((c) => c.y);
        const lineBox = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys), fontSizeNorm: line.size / currentPagePt.w, str: line.text };
        if (line.editable || !box) box = lineBox;
      }
      const dispW = overlayCanvas.getBoundingClientRect().width;
      if (!line || !line.editable) {
        const why = line ? line.reason : 'texte introuvable dans la page';
        showToast(`Ce texte ne peut pas être remplacé directement (${why}) : il sera seulement caché.`);
        return openInlineTextEditor(box.x, box.y, box.str, (v) => coverText(p, box, v, why), box.fontSizeNorm * dispW);
      }

      // Dragging moves the line, a simple click opens the editor.
      const shift = (ev) => {
        const r = overlayCanvas.getBoundingClientRect();
        const to = ctx.toPage({ x: pt.x + (ev.clientX - from.x) / r.width, y: pt.y + (ev.clientY - from.y) / r.height });
        return Math.hypot(ev.clientX - from.x, ev.clientY - from.y) > 6 ? { dx: to.x - at.x, dy: to.y - at.y } : null;
      };
      const frame = (d = {}) => {
        redrawOverlay();
        const q = quad(d.dx, d.dy);
        overlayCtx.save();
        overlayCtx.strokeStyle = '#2563eb';
        overlayCtx.setLineDash([5, 4]);
        overlayCtx.beginPath();
        q.forEach((c, i) => overlayCtx[i ? 'lineTo' : 'moveTo'](c.x * overlayCanvas.width, c.y * overlayCanvas.height));
        overlayCtx.closePath();
        overlayCtx.stroke();
        overlayCtx.restore();
      };
      const onMove = (ev) => frame(shift(ev) || {});
      frame();
      window.addEventListener('pointermove', onMove);
      const up = await released;
      window.removeEventListener('pointermove', onMove);
      if (curPage() !== p) return;
      const commit = async (change) => {
        if (textBusy) return;
        textBusy = true;
        overlayCanvas.style.cursor = 'progress';
        try {
          const res = await applyLineEdit(p, { line: idx, old: line.text, ...change });
          redrawOverlay();
          if (res.unchanged) return;
          showToast((change.text === '' ? 'Texte supprimé du PDF.' : change.text !== undefined && change.text !== line.text ? 'Texte remplacé dans le PDF : l’ancien n’y est plus.' : 'Texte modifié dans le PDF.')
            + (res.fallback ? ' La police d’origine n’a pas toutes ces lettres : une police proche est utilisée.' : '')
            + (res.overflow ? ' ⚠ Le nouveau texte dépasse sa place : vérifiez la fin de la ligne.' : ''));
        } catch (err) {
          redrawOverlay();
          if (!(err instanceof ctx.T.CannotEdit)) console.error(err);
          const why = err instanceof ctx.T.CannotEdit ? err.message : 'PDF inhabituel';
          if (change.text === undefined || change.text === line.text) showToast(`Modification impossible : ${why}.`);
          else coverText(p, box, change.text, why);
        } finally {
          textBusy = false;
          overlayCanvas.style.cursor = 'text';
        }
      };
      const moved = shift(up);
      if (moved) return commit(moved);
      openLineEditor(box, line, commit);
    }

    function openLineEditor(box, line, commit) {
      const existing = $('.inline-text-editor-wrap', canvasWrap);
      if (existing) existing.remove();
      const hex = (c) => `#${c.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('')}`;
      const size = Math.round(line.size * 10) / 10;
      const color = line.rgb ? hex(line.rgb) : '#000000';
      const wrap = document.createElement('div');
      wrap.className = 'inline-text-editor-wrap';
      wrap.style.cssText = `position:absolute;z-index:40;left:${Math.min(55, Math.max(2, box.x * 100))}%;top:${Math.min(86, Math.max(2, (box.y + box.h) * 100 + 0.5))}%;display:flex;flex-direction:column;gap:5px;width:min(420px,44%);min-width:250px;background:var(--bg-soft,#fff);border:1px solid var(--border);border-radius:8px;padding:8px;box-shadow:0 6px 20px rgba(0,0,0,.18);`;
      wrap.innerHTML = `
        <input class="input" data-le="text" aria-label="Texte de la ligne" style="padding:6px 8px;" />
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;font-size:0.76rem;">
          <label style="display:flex;gap:4px;align-items:center;">Taille <input class="input" data-le="size" type="number" min="1" max="400" step="0.5" style="width:68px;padding:3px 5px;" /></label>
          <label style="display:flex;gap:4px;align-items:center;">Couleur <input data-le="color" type="color" style="width:28px;height:24px;padding:0;" /></label>
          <button type="button" class="btn btn-sm btn-danger" data-le="del" title="Supprimer cette ligne du PDF">Supprimer</button>
          <span style="flex:1;"></span>
          <button type="button" class="btn btn-sm" data-le="no">Annuler</button>
          <button type="button" class="btn btn-sm btn-primary" data-le="ok">Valider</button>
        </div>`;
      const el = (k) => wrap.querySelector(`[data-le="${k}"]`);
      el('text').value = line.text;
      el('size').value = size;
      el('color').value = color;
      canvasWrap.appendChild(wrap);
      const close = () => { wrap.remove(); redrawOverlay(); };
      const save = () => {
        const change = {};
        if (el('text').value !== line.text) change.text = el('text').value.trim() ? el('text').value : '';
        const s = Number(el('size').value);
        if (s > 0 && s !== size) change.size = s;
        if (el('color').value !== color) change.color = el('color').value.slice(1).match(/../g).map((h) => parseInt(h, 16) / 255);
        close();
        if (Object.keys(change).length) commit(change);
      };
      el('ok').addEventListener('click', save);
      el('no').addEventListener('click', close);
      el('del').addEventListener('click', () => { close(); commit({ text: '' }); });
      wrap.addEventListener('pointerdown', (ev) => ev.stopPropagation());
      wrap.addEventListener('keydown', (ev) => {
        ev.stopPropagation();
        if (ev.key === 'Enter' && ev.target.tagName !== 'BUTTON') { ev.preventDefault(); save(); }
        else if (ev.key === 'Escape') { ev.preventDefault(); close(); }
      });
      el('text').focus();
      el('text').select();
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
    let dragMoved = false;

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
          it.url = normalizeUrl(nextUrl);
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
          syncStyleFromItem(hit.item);
          dragMoved = false;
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
        startLineEdit(p, pt, e);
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
          pagePt: { ...currentPagePt },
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

      // One undo step per real move; a simple click must not touch the history.
      if ((dragMode === 'move' || dragMode === 'resize') && dragTarget && !dragMoved) {
        if (pt.x === dragStart.x && pt.y === dragStart.y) return;
        dragMoved = true;
        const pg = curPage();
        if (pg) pushUndo(pg);
      }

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
        } else if (dragTarget.type === 'measure' || dragTarget.shapeKind === 'line' || dragTarget.shapeKind === 'arrow') {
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

    overlayCanvas.addEventListener('pointercancel', () => {
      pointerActive = false;
      dragMode = null;
      dragTarget = null;
      draftItem = null;
      redrawOverlay();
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
            else draftItem.url = normalizeUrl(url);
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
      'edit-text': 'Cliquez sur une ligne du PDF pour changer son texte, sa taille ou sa couleur, ou la supprimer ; glissez-la pour la déplacer. L’ancien texte est vraiment retiré du PDF ; si ce n’est pas possible, un message vous le dit.',
      text: 'Cliquez n’importe où sur la page pour écrire un nouveau bloc de texte.',
      sig: 'Validez votre signature ci-dessus, puis cliquez sur la page PDF pour la poser.',
      image: 'Importez une image/logo puis cliquez sur la page pour la placer.',
      stamp: 'Choisissez un tampon à droite (et un nom optionnel) puis cliquez sur la page.',
      check: 'Cliquez sur une case à cocher du PDF pour poser une coche ✓.',
      whiteout: 'Glissez un rectangle blanc pour masquer du texte existant. Il reste dans le fichier : pour le supprimer vraiment, utilisez Biffer.',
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
      if (newMode === 'edit-text') loadSibling('pdf-text-edit.js', 'ToolityyPdfText').catch(() => {});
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
        pushUndo(p);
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

    // Show the selected text's own style in the toolbar, so that a toggle acts
    // on what is displayed instead of on the last style used elsewhere.
    function syncStyleFromItem(it) {
      if (it.type !== 'text') return;
      Object.assign(styleState, {
        color: it.color || '#111827',
        fontFamily: it.fontFamily || styleState.fontFamily,
        bold: !!it.bold,
        italic: !!it.italic,
        underline: !!it.underline,
        align: it.align || 'left',
        textBg: !!it.textBg,
        size: Math.max(8, Math.min(64, Math.round((it.sizeNorm || 18 / 780) * 780)))
      });
      syncFormatButtonsUI();
    }

    // Only the property just changed is applied: the rest of the item's style stays.
    function applyStyleToSelected(prop) {
      const p = curPage();
      if (!p || !selectedId) return;
      const it = p.items.find((x) => x.id === selectedId);
      if (!it) return;
      const isText = it.type === 'text';
      if (prop !== 'color' && prop !== 'opacity' && !isText && !(prop === 'fontFamily' && it.type === 'table')) return;
      pushUndoOnce(p, `${it.id}:${prop}`);
      if (prop === 'size') it.sizeNorm = styleState.size / 780;
      else if (prop === 'color' && it.type === 'table') it.headerBg = styleState.color;
      else it[prop] = styleState[prop];
      redrawOverlay();
    }

    $$('#psInspectorProps .color-swatch[data-color]', root).forEach((sw) => {
      sw.addEventListener('click', () => {
        $$('#psInspectorProps .color-swatch[data-color]', root).forEach((s) => s.classList.remove('active'));
        sw.classList.add('active');
        styleState.color = sw.dataset.color;
        syncFormatButtonsUI();
        applyStyleToSelected('color');
      });
    });

    $('#psCustomColor', root).addEventListener('input', (e) => {
      styleState.color = e.target.value;
      syncFormatButtonsUI();
      applyStyleToSelected('color');
    });
    $('#psTopColor', root).addEventListener('input', (e) => {
      styleState.color = e.target.value;
      syncFormatButtonsUI();
      applyStyleToSelected('color');
    });

    const toggleBold = () => { styleState.bold = !styleState.bold; syncFormatButtonsUI(); applyStyleToSelected('bold'); };
    const toggleItalic = () => { styleState.italic = !styleState.italic; syncFormatButtonsUI(); applyStyleToSelected('italic'); };
    const toggleUnderline = () => { styleState.underline = !styleState.underline; syncFormatButtonsUI(); applyStyleToSelected('underline'); };
    const toggleTextBg = () => { styleState.textBg = !styleState.textBg; syncFormatButtonsUI(); applyStyleToSelected('textBg'); };
    const setAlign = (al) => { styleState.align = al; syncFormatButtonsUI(); applyStyleToSelected('align'); };
    const setFontSize = (next) => { styleState.size = Math.max(8, Math.min(64, next)); syncFormatButtonsUI(); applyStyleToSelected('size'); };

    $('#psFontFamily', root).addEventListener('change', (e) => { styleState.fontFamily = e.target.value; syncFormatButtonsUI(); applyStyleToSelected('fontFamily'); });
    $('#psTopFont', root).addEventListener('change', (e) => { styleState.fontFamily = e.target.value; syncFormatButtonsUI(); applyStyleToSelected('fontFamily'); });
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
    $('#psOpacity', root).addEventListener('input', (e) => { styleState.opacity = parseInt(e.target.value, 10) / 100; $('#psOpacityVal', root).textContent = `${e.target.value}%`; applyStyleToSelected('opacity'); });
    $('#psItemRot', root).addEventListener('input', (e) => {
      const deg = parseInt(e.target.value, 10) || 0;
      $('#psItemRotVal', root).textContent = `${deg}°`;
      const p = curPage();
      if (!p || !selectedId) return;
      const it = p.items.find((x) => x.id === selectedId);
      if (it) { pushUndoOnce(p, `${it.id}:rot`); it.rotDeg = deg; redrawOverlay(); }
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
      e.target.value = '';
      const url = URL.createObjectURL(f);
      try {
        pendingInsertImg = await loadImg(url);
      } catch {
        return showToast(`Image illisible ou format non pris en charge : ${f.name}`);
      } finally {
        URL.revokeObjectURL(url);
      }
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
      let sigImg;
      try { sigImg = await loadImg(dataUrl); } catch { return showToast('Image de signature illisible.'); }
      savedSigImg = sigImg;
      savedSigRatio = savedSigImg.naturalWidth / Math.max(1, savedSigImg.naturalHeight);
      let stored = true;
      try { localStorage.setItem(SIG_STORAGE_KEY, dataUrl); } catch { stored = false; }
      $('#psSigDrawer', root).style.display = 'none';
      showToast(stored
        ? 'Signature enregistrée ! Cliquez sur la page PDF pour la poser.'
        : 'Signature prête : cliquez sur la page pour la poser. Image trop lourde pour être mémorisée : elle sera à réimporter la prochaine fois.');
    });

    // =======================================================================
    // UNDO / REDO / ZOOM / KEYBOARD SHORTCUTS / SEARCH
    // =======================================================================
    function doUndo() {
      if (textBusy) return;
      if (lastDeleted) {
        const { page, idx } = lastDeleted;
        changePages(() => pages.splice(Math.min(idx, pages.length), 0, page));
        activePageIdx = pages.indexOf(page);
        renderThumbnails();
        renderActivePage();
        return showToast('Page rétablie.');
      }
      const p = curPage();
      if (!p || !p.undoStack.length) return;
      p.redoStack.push(snapshot(p));
      p.items = p.undoStack.pop();
      selectedId = null;
      updateUndoRedoUI();
      redrawOverlay();
      restoreEdits(p, p.items.edits);
    }

    function doRedo() {
      const p = curPage();
      if (!p || !p.redoStack.length || textBusy) return;
      p.undoStack.push(snapshot(p));
      p.items = p.redoStack.pop();
      selectedId = null;
      updateUndoRedoUI();
      redrawOverlay();
      restoreEdits(p, p.items.edits);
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

    let printing = false;
    async function printDocument() {
      if (!pages.length || printing) return;
      printing = true;
      const urls = [];
      let iframe = null;
      const cleanUp = () => {
        urls.forEach((u) => URL.revokeObjectURL(u));
        if (iframe) iframe.remove();
        iframe = null;
      };
      try {
        const cfg = readDecorCfg();
        for (let i = 0; i < pages.length; i++) {
          showToast(`Préparation de l’impression… page ${i + 1}/${pages.length}`);
          const c = await renderPageToCanvas(pages[i], 2, { decor: cfg.active ? cfg : null, pageIdx: i });
          const blob = await canvasBlob(c, 'image/png');
          freeCanvas(c);
          urls.push(URL.createObjectURL(blob));
        }
        iframe = document.createElement('iframe');
        iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
        document.body.appendChild(iframe);
        const win = iframe.contentWindow;
        const doc = win.document;
        doc.open();
        doc.write(`<!DOCTYPE html><html><head><title>${escapeHtml(baseName)}</title><style>@page{margin:0;}body{margin:0;}img{display:block;width:100%;height:99.8vh;object-fit:contain;break-after:page;}img:last-child{break-after:auto;}</style></head><body>${urls.map((s) => `<img src="${s}" />`).join('')}</body></html>`);
        doc.close();
        // Printing before the images are decoded gives blank sheets.
        await Promise.all(Array.from(doc.images).map((im) => (im.complete ? null : new Promise((r) => { im.onload = im.onerror = r; }))));
        win.addEventListener('afterprint', () => setTimeout(cleanUp, 500));
        win.focus();
        win.print();
        setTimeout(cleanUp, 120000);
      } catch (err) {
        console.error(err);
        cleanUp();
        showToast('Impossible de préparer l’impression de ce document.');
      } finally {
        printing = false;
      }
    }

    // Painted parts of a transparent canvas, cut at the large empty gaps: encoding
    // a whole page for a page number takes most of the export time.
    function paintedBands(c) {
      const w = c.width, h = c.height;
      const px = new Uint32Array(c.getContext('2d').getImageData(0, 0, w, h).data.buffer);
      const bands = [];
      let cur = null;
      for (let y = 0; y < h; y++) {
        const row = y * w;
        let a = 0;
        while (a < w && !px[row + a]) a++;
        if (a === w) continue;
        let b = w - 1;
        while (!px[row + b]) b--;
        if (!cur || y - cur.y2 > 60) bands.push(cur = { x1: a, x2: b, y1: y, y2: y });
        cur.x1 = Math.min(cur.x1, a);
        cur.x2 = Math.max(cur.x2, b);
        cur.y2 = y;
      }
      return bands.map((r) => ({ x: r.x1, y: r.y1, w: r.x2 - r.x1 + 1, h: r.y2 - r.y1 + 1 }));
    }

    function canvasBlob(c, mime, quality) {
      return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('canvas encode failed'))), mime, quality));
    }

    async function createFromTemplate(tplKey) {
      const doc = await window.PDFLib.PDFDocument.create();
      doc.addPage([595.28, 841.89]);
      const bytes = await doc.save();
      const names = { letter: 'lettre-officielle.pdf', contract: 'contrat-accord.pdf', notes: 'compte-rendu.pdf', table: 'tableau-budget.pdf' };
      if (!await loadPdfBuffer(bytes.buffer, names[tplKey] || 'document.pdf', false)) return;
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
          if (p) rotatePageCw(p);
        }
        else if (act === 'tab-pro-ocr') { openInspectorTab('pro'); $('#psOcrPageBtn', root).click(); }
        else if (act === 'tab-pro') openInspectorTab('pro');
        else if (act === 'tab-doc') openInspectorTab('doc');
        else if (act === 'tab-sec') openInspectorTab('sec');
        else if (act === 'redact-emails') { openInspectorTab('sec'); $('#psRedactEmailsBtn', root).click(); }
        else if (act === 'redact-phones') { openInspectorTab('sec'); $('#psRedactPhonesBtn', root).click(); }
        else if (act === 'sanitize') { openInspectorTab('sec'); $('#psSanitizeBtn', root).click(); }
        else if (act.startsWith('cert-')) {
          openInspectorTab('sec');
          const el = $({ 'cert-sign': '#psCertFile', 'cert-verify': '#psCertVerify', 'cert-lock': '#psLockPwd' }[act], root);
          if (!el) return;
          if (el.scrollIntoView) el.scrollIntoView({ block: 'center' });
          if (act === 'cert-verify') el.click(); else el.focus();
        }
      });
    });

    const onKeyDown = (e) => {
      if (!root.isConnected) {
        window.removeEventListener('keydown', onKeyDown);
        document.removeEventListener('click', onDocClickCloseMenus);
        document.body.style.overflow = '';
        return;
      }
      // This listener outlives the view: leave the other apps' keys alone.
      const view = root.closest('.t365-view');
      if ((view && !view.classList.contains('active')) || $('#psStudio', root).style.display === 'none') return;
      if (e.defaultPrevented || document.querySelector('.gdoc-modal-backdrop')) return;
      if (e.target && e.target.isContentEditable) return;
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
          pushUndoOnce(p, `${it.id}:nudge`);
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
    let lastQuery = '';
    async function runSearch() {
      const q = $('#psSearchInput', root).value.trim().toLowerCase();
      const count = $('#psSearchCount', root);
      // Same query again: go to the next page with a match.
      if (q && q === lastQuery && searchMatches.length) {
        activeSearchIdx = (activeSearchIdx + 1) % searchMatches.length;
      } else {
        searchMatches = [];
        activeSearchIdx = -1;
        lastQuery = q;
        if (!q) {
          count.textContent = '';
          redrawOverlay();
          return;
        }
        let noText = 0;
        const found = [];
        for (let i = 0; i < pages.length; i++) {
          const p = pages[i];
          if (pages.length > 20) count.textContent = `${i + 1}/${pages.length}…`;
          const items = await getPageTextItems(p);
          if (lastQuery !== q) return; // superseded by another search
          if (!p.blankA4 && !items.length) noText++;
          const boxes = findTextRuns(items, keywordRegex(q));
          if (boxes.length) found.push({ pageIdx: i, boxes });
        }
        searchMatches = found;
        if (!searchMatches.length) {
          count.textContent = noText ? `0 résultat (${noText} p. sans texte)` : '0 résultat';
          redrawOverlay();
          return;
        }
        activeSearchIdx = 0;
      }
      const totalHits = searchMatches.reduce((a, m) => a + m.boxes.length, 0);
      count.textContent = `${totalHits} trouvé(s) · p. ${searchMatches[activeSearchIdx].pageIdx + 1}`;
      activePageIdx = searchMatches[activeSearchIdx].pageIdx;
      selectedId = null;
      renderThumbnails();
      renderActivePage();
    }

    // Words are matched across the runs a PDF is cut into ("Du" + "pont").
    function keywordRegex(q) {
      return new RegExp(q.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'), 'gi');
    }

    function findTextRuns(items, re) {
      let text = '';
      const spans = items.map((t) => {
        const s = text.length;
        text += t.str;
        const e = text.length;
        text += t.eol ? '\n' : (t.ocr ? ' ' : '');
        return { s, e, t };
      });
      const hits = new Set();
      for (const m of text.matchAll(re)) {
        if (!m[0]) continue;
        const from = m.index, to = m.index + m[0].length;
        spans.forEach((sp) => { if (sp.e > from && sp.s < to && sp.t.str.trim()) hits.add(sp.t); });
      }
      return [...hits];
    }

    $('#psSearchBtn', root).addEventListener('click', runSearch);
    $('#psSearchInput', root).addEventListener('keydown', (e) => { if (e.key === 'Enter') runSearch(); });

    // =======================================================================
    // LOAD / CREATE / MERGE PDF + ACROFORM DETECTION
    // =======================================================================
    let formValues = {}; // fieldName -> string | boolean (first document)
    let formDirty = new Set(); // names of the fields changed in the panel

    async function inspectPdfMetadataAndForms(src) {
      // Never keep the previous document's values: they would be exported.
      const metaInputs = { Title: '#psMetaTitle', Author: '#psMetaAuthor', Subject: '#psMetaSubject' };
      Object.values(metaInputs).forEach((sel) => { $(sel, root).value = ''; });
      const list = $('#psFormsList', root);
      list.innerHTML = '';
      $('#psFormsSection', root).style.display = 'none';
      formValues = {};
      formDirty = new Set();
      try {
        const { info } = await src.pdfJsDoc.getMetadata();
        for (const [k, sel] of Object.entries(metaInputs)) if (info && typeof info[k] === 'string') $(sel, root).value = info[k];
      } catch {}
      try {
        const fields = await src.pdfJsDoc.getFieldObjects();
        for (const [name, widgets] of Object.entries(fields || {})) {
          const node = buildFormFieldRow(name, widgets.filter((w) => w.type), src);
          if (node) list.appendChild(node);
        }
      } catch (err) {
        console.warn('PDF form fields unreadable', err);
      }
      if (list.children.length) $('#psFormsSection', root).style.display = 'flex';
    }

    let formPreviewTimer = 0;
    function buildFormFieldRow(name, widgets, src) {
      const w = widgets[0];
      if (!w || !['text', 'checkbox', 'radiobutton', 'combobox', 'listbox'].includes(w.type)) return null;
      const locked = w.editable === false ? 'disabled' : '';
      const label = `<label style="font-size:0.78rem;">${escapeHtml(name)}</label>`;
      const css = 'style="padding:6px 8px; font-size:0.8rem;"';
      const on = (v) => (v == null || v === 'Off' ? '' : String(v));
      const wrap = document.createElement('div');
      wrap.className = 'field';
      let read;
      if (w.type === 'checkbox') {
        formValues[name] = widgets.some((x) => on(x.value) && on(x.value) === on(x.exportValues));
        wrap.innerHTML = `<label style="font-size:0.78rem;"><span>${escapeHtml(name)}</span><input type="checkbox" ${formValues[name] ? 'checked' : ''} ${locked} /></label>`;
        read = (el) => el.checked;
      } else if (w.type === 'text') {
        formValues[name] = String(w.value ?? '');
        const max = w.charLimit > 0 ? `maxlength="${Number(w.charLimit)}"` : '';
        wrap.innerHTML = label + (w.multiline
          ? `<textarea class="textarea" rows="3" ${css} ${max} ${locked}></textarea>`
          : `<input class="input" ${css} ${max} ${locked} />`);
        wrap.querySelector('input,textarea').value = formValues[name];
        read = (el) => el.value;
      } else {
        const opts = w.type === 'radiobutton'
          ? widgets.map((x) => ({ value: on(x.exportValues), text: on(x.exportValues) }))
          : (w.items || []).map((x) => ({ value: String(x.exportValue ?? x.displayValue ?? ''), text: String(x.displayValue ?? x.exportValue ?? '') }));
        formValues[name] = on(Array.isArray(w.value) ? w.value[0] : w.value);
        wrap.innerHTML = `${label}<select class="select" ${css} ${locked}><option value="">—</option>${opts.map((o) => `<option value="${escapeHtml(o.value)}">${escapeHtml(o.text)}</option>`).join('')}</select>`;
        wrap.querySelector('select').value = formValues[name];
        read = (el) => el.value;
      }
      const input = wrap.querySelector('input,textarea,select');
      input.addEventListener(input.matches('select,[type="checkbox"]') ? 'change' : 'input', () => {
        const val = read(input);
        formValues[name] = val;
        formDirty.add(name);
        dirty = true;
        widgets.forEach((x) => src.pdfJsDoc.annotationStorage.setValue(x.id, {
          value: x.type === 'radiobutton' ? on(x.exportValues) === val : val
        }));
        clearTimeout(formPreviewTimer);
        formPreviewTimer = setTimeout(renderActivePage, 350);
      });
      return wrap;
    }

    // Write the panel values into a pdf-lib copy of the first document.
    function applyFormValues(doc, notices) {
      const L = window.PDFLib;
      const form = doc.getForm();
      const failed = [];
      let needViewer = false;
      for (const name of formDirty) {
        const val = formValues[name];
        try {
          const field = form.getField(name);
          if (field instanceof L.PDFCheckBox) {
            if (val) field.check(); else field.uncheck();
          } else if (field instanceof L.PDFRadioGroup) {
            if (val) field.acroField.setValue(L.PDFName.of(val)); else field.clear();
          } else {
            const isText = field instanceof L.PDFTextField;
            const show = () => {
              try {
                field.updateAppearances(form.getDefaultFont());
              } catch {
                // Characters outside the standard font: let the reader draw them.
                field.acroField.getWidgets().forEach((wd) => wd.dict.delete(L.PDFName.of('AP')));
                needViewer = true;
              }
            };
            if (isText) {
              field.setText(val || undefined);
              show();
            } else if (!val) {
              field.clear();
              show();
            } else {
              const opt = field.acroField.getOptions().find((o) => o.value.decodeText() === val);
              if (opt && opt.display) field.select(opt.display.decodeText()); else field.select(val);
              show();
              if (opt) field.acroField.dict.set(L.PDFName.of('V'), opt.value);
            }
          }
        } catch (err) {
          console.error(err);
          failed.push(name);
        }
      }
      if (needViewer) form.acroForm.dict.set(L.PDFName.of('NeedAppearances'), L.PDFBool.True);
      if (failed.length) notices.push(`⚠ Champs non enregistrés : ${failed.join(', ')}.`);
    }

    const openedState = () => JSON.stringify([attachments.map((a) => a.id), ...['#psMetaTitle', '#psMetaAuthor', '#psMetaSubject'].map((s) => $(s, root).value)]);
    // Nothing changed since the file was opened: its own bytes can be used as they are.
    function isUntouched() {
      const s = sources[0];
      return sources.length === 1 && pages.length === s.pdfJsDoc.numPages
        && pages.every((p, i) => !p.blankA4 && p.origIndex === i && !p.extraRot && !p.items.length && !(p.ocrWords && p.ocrWords.length))
        && !formDirty.size && !sanitized && s.opened === openedState() && !Object.values(s.edits || {}).some((l) => l && l.length)
        && $('#psPageFormat', root).value === 'orig' && $('#psOptimizeMode', root).value === 'vector' && !readDecorCfg().active
        && ['Top', 'Right', 'Bottom', 'Left'].every((k) => !(Number($(`#psCrop${k}`, root).value) > 0));
    }

    loadSibling('pdf-sign-ui.js', 'ToolityyPdfSign').then((S) => S.mount($('#psCertBox', root), {
      showToast,
      deliver: (blob, name, msg) => deliver(blob, name, msg, { notice: ' ' }),
      fileBase,
      pageNumber: () => activePageIdx + 1,
      savedSignature: () => {
        if (!savedSigImg) return null;
        const c = newCanvas(savedSigImg.naturalWidth || 600, savedSigImg.naturalHeight || 200);
        c.getContext('2d').drawImage(savedSigImg, 0, 0, c.width, c.height);
        return c.toDataURL('image/png').split(',')[1];
      },
      async currentPdf(original = false) {
        if (!pages.length) { showToast('Ouvrez d’abord un PDF.'); return null; }
        const src = sources[0];
        const changed = !src || !isUntouched();
        if (src && (original || !changed)) return { bytes: src.base || src.bytes, signed: !!src.signed, changed };
        // Same choices as the ordinary export, including the warnings.
        const notices = [];
        const bytes = await buildPdfBytes(pages.map((_, i) => i), { notices });
        const warn = notices.filter((n) => n.includes('⚠') && !/signature/.test(n));
        if (warn.length && !(await window.confirm(`${warn.join('\n')}\nContinuer ?`))) return null;
        return { bytes, signed: sources.some((s) => s.signed), changed };
      }
    })).catch((err) => console.warn(err));

    let askingReplace = false;
    // Resolves to false when nothing was loaded (password or confirmation refused).
    async function loadPdfBuffer(buf, name, append = false) {
      if (!append && dirty && pages.length) {
        if (askingReplace) return false;
        askingReplace = true;
        try {
          // The desktop app makes this box asynchronous.
          if (!(await window.confirm('Le document en cours contient des modifications non exportées. Ouvrir un autre document et les perdre ?'))) return false;
        } finally {
          askingReplace = false;
        }
      }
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
        // No eval: a crafted font could otherwise run code (CVE-2024-4367).
        const opts = { data, isEvalSupported: false };
        if (password) opts.password = password;
        const task = window.pdfjsLib.getDocument(opts);
        task.onProgress = onLoadProgress;
        return task;
      };
      try {
        let pwd = '';
        while (!pdfJsDoc) {
          try {
            pdfJsDoc = await openTask(buf.slice(0), pwd).promise;
          } catch (err) {
            if (!err || (err.name !== 'PasswordException' && !/password/i.test(err.message || ''))) throw err;
            const answer = window.prompt(pwd
              ? 'Mot de passe incorrect. Réessayez :'
              : 'Ce PDF est protégé par mot de passe. Entrez le mot de passe pour l’ouvrir :');
            if (!answer) return false;
            pwd = answer;
          }
        }
      } finally {
        if (dropSub) dropSub.textContent = dropSubOrig;
      }
      const source = { bytes, pdfJsDoc, rasterOnly: false };
      // pdf-lib cannot decrypt, nor repair what pdf.js repairs: copying such
      // pages would export blank sheets, so they go out as images.
      try {
        const probe = await window.PDFLib.PDFDocument.load(bytes, { updateMetadata: false });
        source.rasterOnly = probe.getPageCount() !== pdfJsDoc.numPages;
        source.signed = probe.context.enumerateIndirectObjects().some(([, o]) => o instanceof window.PDFLib.PDFDict && o.has(window.PDFLib.PDFName.of('ByteRange')) && o.has(window.PDFLib.PDFName.of('Contents')));
      } catch {
        source.rasterOnly = true;
      }
      const srcIdx = append ? sources.length : 0;

      if (!append) {
        // Free the previous document's pdf.js worker memory (parsed pages,
        // fonts and image caches) instead of leaking it on every new file.
        for (const oldSrc of sources) {
          if (oldSrc.pdfJsDoc) { try { await oldSrc.pdfJsDoc.destroy(); } catch {} }
        }
        sources = [source];
        signedWarned = false;
        pages = [];
        activePageIdx = 0;
        selectedId = null;
        dirty = false;
        lastDeleted = null;
        searchMatches = [];
        $('#psSearchCount', root).textContent = '';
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
        await inspectPdfMetadataAndForms(source);
      } else {
        sources.push(source);
        dirty = true;
      }
      // Files already attached to the PDF would otherwise vanish on export.
      try {
        const embedded = Object.values((await pdfJsDoc.getAttachments()) || {});
        embedded.forEach((a) => attachments.push({ id: uid(), name: a.filename || 'piece-jointe', type: 'application/octet-stream', bytes: new Uint8Array(a.content) }));
        if (embedded.length) renderAttachmentsList();
      } catch {}
      if (!append) source.opened = openedState();

      for (let i = 0; i < pdfJsDoc.numPages; i++) {
        pages.push({ id: uid(), sourceIdx: srcIdx, origIndex: i, extraRot: 0, blankA4: false, items: [], undoStack: [], redoStack: [] });
      }

      $('#psUploadWrap', root).style.display = 'none';
      $('#psStudio', root).style.display = 'flex';
      await renderThumbnails();
      await renderActivePage();
      const msg = append ? `${pdfJsDoc.numPages} page(s) ajoutée(s) au document.` : `Studio PDF prêt (${pdfJsDoc.numPages} page${pdfJsDoc.numPages > 1 ? 's' : ''}).`;
      showToast(source.signed ? `${msg} Il est signé par certificat : le modifier annulera la signature.` : source.rasterOnly ? `${msg} Fichier protégé ou endommagé : ses pages seront exportées en images.` : msg);
      return true;
    }

    // =======================================================================
    // UNIVERSAL IMPORT: PDF + IMAGES + TXT/MD + CLIPBOARD (BATCH SUPPORT)
    // =======================================================================
    async function imageBlobToPdfBytes(blob) {
      const url = URL.createObjectURL(blob);
      try {
        const img = await loadImg(url);
        const c = document.createElement('canvas');
        const iw = img.naturalWidth || 1200;
        const ih = img.naturalHeight || 900;
        const fit = Math.min(1, 16000 / Math.max(iw, ih), Math.sqrt(1.2e8 / (iw * ih)));
        c.width = Math.max(1, Math.round(iw * fit));
        c.height = Math.max(1, Math.round(ih * fit));
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0, c.width, c.height);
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
        const words = rawLine.replace(/\t/g, '    ').split(' ');
        let cur = '';
        for (let w of words) {
          // A single word wider than the page (URL, code) is cut into lines.
          while (w.length > 1 && tctx.measureText(w).width > maxWidth) {
            if (cur) { wrappedLines.push(cur); cur = ''; }
            let n = Math.max(1, Math.floor((w.length * maxWidth) / tctx.measureText(w).width));
            while (n > 1 && tctx.measureText(w.slice(0, n)).width > maxWidth) n--;
            wrappedLines.push(w.slice(0, n));
            w = w.slice(n);
          }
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
            if (!await loadPdfBuffer(await f.arrayBuffer(), f.name, isAppend)) { if (!isAppend && dirty) return; continue; }
            loadedCount++;
          } else if (f.type.startsWith('image/') || /\.(png|jpe?g|webp|bmp|gif)$/i.test(f.name)) {
            const pdfBytes = await imageBlobToPdfBytes(f);
            if (!await loadPdfBuffer(pdfBytes.buffer, f.name.replace(/\.[^.]+$/, '.pdf'), isAppend)) return;
            loadedCount++;
          } else if (f.type.startsWith('text/') || /\.(txt|md|csv|json|log)$/i.test(f.name)) {
            const txt = await f.text();
            const pdfBytes = await textToPdfBytes(txt);
            if (!await loadPdfBuffer(pdfBytes.buffer, f.name.replace(/\.[^.]+$/, '.pdf'), isAppend)) return;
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
              if (!await loadPdfBuffer(bytes.buffer, 'capture-presse-papiers.pdf', append)) return;
              return showToast('Image du presse-papiers convertie en page PDF !');
            }
            if (item.types.includes('text/plain')) {
              const txt = await (await item.getType('text/plain')).text();
              if (txt && txt.trim()) {
                const bytes = await textToPdfBytes(txt);
                if (!await loadPdfBuffer(bytes.buffer, 'texte-presse-papiers.pdf', append)) return;
                return showToast('Texte du presse-papiers converti en page PDF !');
              }
            }
          }
        }
        if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
          const txt = await navigator.clipboard.readText();
          if (txt && txt.trim()) {
            const bytes = await textToPdfBytes(txt);
            if (!await loadPdfBuffer(bytes.buffer, 'texte-presse-papiers.pdf', append)) return;
            return showToast('Texte du presse-papiers converti en page PDF !');
          }
        }
      } catch {
        // Fallback prompt if browser denied clipboard permission
      }
      const manual = window.prompt('Collez votre texte ici (Ctrl+V) pour créer une page PDF :');
      if (manual && manual.trim()) {
        const bytes = await textToPdfBytes(manual);
        if (!await loadPdfBuffer(bytes.buffer, 'texte-colle.pdf', append)) return;
        showToast('Page créée depuis votre texte collé !');
      }
    }

    bindDropzone($('#psDrop', root), $('#psInput', root), async (files) => {
      // Reset first, or picking the same file again would not fire "change".
      $('#psInput', root).value = '';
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
      dirty = true;
      lastDeleted = null;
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
      $('#psBackToDocBtn', root).style.display = pages.length ? '' : 'none';
    });
    $('#psBackToDocBtn', root).addEventListener('click', () => {
      $('#psUploadWrap', root).style.display = 'none';
      $('#psStudio', root).style.display = 'flex';
      renderActivePage();
    });

    $('#psAppendPdfInput', root).addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      e.target.value = '';
      if (files.length) await loadFilesIntoStudio(files, true);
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
        dirty = true;
      }
      renderAttachmentsList();
      if (files.length) showToast(`${files.length} pièce(s) jointe(s) intégrée(s) au conteneur PDF.`);
      e.target.value = '';
    });

    // =======================================================================
    // TAB 3: SECURITY — PERMANENT KEYWORD / EMAIL / PHONE REDACTION & SANITIZE
    // =======================================================================
    async function autoRedactByMatcher(re, label) {
      let totalHits = 0;
      let pagesHit = 0;
      let unread = 0;
      for (let i = 0; i < pages.length; i++) {
        const p = pages[i];
        const { w, h } = await pageDisplaySize(p);
        const W = 780, H = (780 * h) / w;
        const items = await getPageTextItems(p);
        if (!p.blankA4 && !items.length) unread++;
        const boxes = findTextRuns(items, re);
        // Text added in the studio counts too.
        const matches = (s) => { re.lastIndex = 0; return re.test(String(s ?? '')); };
        p.items.forEach((it) => {
          if ((it.type === 'text' || it.type === 'note') && matches(it.text)) {
            const b = getItemBounds(it, W, H, overlayCtx);
            boxes.push(itemCoverBox({ x: b.x / W, y: b.y / H, w: b.w / W, h: b.h / H, rotDeg: it.rotDeg }, w, h));
          } else if (it.type === 'table' && it.rows) {
            const cw = it.w / Math.max(1, it.rows[0].length), rh = it.h / it.rows.length;
            it.rows.forEach((row, r) => row.forEach((cell, c) => {
              if (matches(cell)) boxes.push({ x: it.x + c * cw, y: it.y + r * rh, w: cw, h: rh });
            }));
          } else if (it.type === 'chart' && [it.title, ...(it.data || []).map((d) => d.label)].some(matches)) {
            boxes.push({ x: it.x, y: it.y, w: it.w, h: it.h });
          }
        });
        const masks = p.items.filter((it) => it.type === 'blackout').map((it) => itemCoverBox(it, w, h));
        const fresh = boxes.filter((b) => !masks.some((m) => m.x <= b.x && m.y <= b.y && m.x + m.w >= b.x + b.w && m.y + m.h >= b.y + b.h));
        if (!fresh.length) continue;
        pushUndo(p);
        fresh.forEach((b) => p.items.push({
          id: uid(),
          type: 'blackout',
          x: b.x - 0.003,
          y: b.y - 0.002,
          w: b.w + 0.006,
          h: b.h + 0.004,
          opacity: 1
        }));
        totalHits += fresh.length;
        pagesHit++;
      }
      redrawOverlay();
      const warn = unread ? ` ⚠ ${unread} page(s) sans texte lisible (scan) non analysée(s) : vérifiez-les à la main.` : '';
      if (!totalHits) return showToast(`Aucune nouvelle occurrence trouvée pour ${label}.${warn}`);
      const flat = $('#psFlattenRedacted', root).checked;
      showToast(`${totalHits} zone(s) biffée(s) sur ${pagesHit} page(s). ${flat ? 'Le texte sera détruit à l’export.' : '⚠ L’aplatissement est désactivé : le texte restera récupérable dans le PDF exporté.'}${warn}`);
    }

    $('#psRedactWordBtn', root).addEventListener('click', async () => {
      const q = $('#psRedactQuery', root).value.trim().toLowerCase();
      if (!q) return showToast('Entrez un mot ou motif à biffer.');
      await autoRedactByMatcher(keywordRegex(q), `"${q}"`);
    });

    $('#psRedactEmailsBtn', root).addEventListener('click', async () => {
      await autoRedactByMatcher(/[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}/gi, 'les adresses e-mail');
    });

    $('#psRedactPhonesBtn', root).addEventListener('click', async () => {
      await autoRedactByMatcher(/(?:\+?\(?\d\)?[^\S\n]?[.\-/]?[^\S\n]?){8,15}/g, 'les numéros de téléphone');
    });

    $('#psSanitizeBtn', root).addEventListener('click', () => {
      $('#psMetaTitle', root).value = '';
      $('#psMetaAuthor', root).value = '';
      $('#psMetaSubject', root).value = '';
      sanitized = true;
      dirty = true;
      const kept = attachments.length ? ` ${attachments.length} pièce(s) jointe(s) conservée(s) : retirez-les dans « Mise en p. » si besoin.` : '';
      showToast(`Assainissement activé : les métadonnées seront purgées à l’export.${kept}`);
    });

    // A title typed after the purge is written alone; the purge itself stays on.
    ['#psMetaTitle', '#psMetaAuthor', '#psMetaSubject'].forEach((sel) => {
      $(sel, root).addEventListener('input', () => { dirty = true; });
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
      btn.textContent = '⏳ OCR en cours…';
      let scan = null;
      try {
        // Recognize the page itself at 200 DPI, not the on-screen zoom level.
        const ocrDir = new URL('/vendor/ocr/', document.baseURI).href;
        const rotAtStart = p.extraRot;
        scan = await renderPageToCanvas(p, 200 / 72, { annotate: false });
        const res = await window.Tesseract.recognize(scan, 'fra+eng', {
          // Engine and languages ship with the app: nothing is downloaded.
          workerPath: ocrDir + 'worker.min.js', corePath: ocrDir, langPath: ocrDir,
          workerBlobURL: false, cacheMethod: 'none'
        });
        const text = (res?.data?.text || '').trim();
        const lines = res?.data?.lines || [];
        let words = lines.flatMap((l) => (l.words || []).map((wd, i, all) => ({
          str: wd.text,
          x: wd.bbox.x0 / scan.width,
          y: wd.bbox.y0 / scan.height,
          w: (wd.bbox.x1 - wd.bbox.x0) / scan.width,
          h: (wd.bbox.y1 - wd.bbox.y0) / scan.height,
          eol: i === all.length - 1
        })));
        for (let r = rotAtStart; r !== p.extraRot; r = (r + 90) % 360) words = rotateWordsCw(words);
        p.ocrWords = words;
        p.ocrText = text;
        out.value = text || '(Aucun texte détecté sur cette page)';
        out.style.display = 'block';
        showToast(text ? 'OCR terminé ! Le texte reconnu sera intégré à l’export PDF (sauf sous les biffures).' : 'OCR terminé : aucun texte reconnu sur cette page.');
      } catch (err) {
        console.error(err);
        const msg = 'La lecture du texte a échoué : ' + (err?.message || err);
        out.value = msg;
        out.style.display = 'block';
        showToast(msg);
      } finally {
        if (scan) freeCanvas(scan);
        btn.disabled = false;
        btn.textContent = '🔍 Lancer OCR sur cette page';
      }
    });

    // "1-3, 5" -> [{ label, idxs }]. Parts that do not exist are reported, not guessed.
    function parsePageRanges(spec, maxPages) {
      const parts = [];
      const bad = [];
      for (const part of String(spec || '').split(/[,;]/)) {
        const t = part.trim();
        if (!t) continue;
        const m = t.match(/^(\d+)?\s*([-–])?\s*(\d+)?$/);
        if (!m || (!m[1] && !m[3])) { bad.push(t); continue; }
        const a = m[1] ? Number(m[1]) : 1;
        const b = m[2] ? (m[3] ? Number(m[3]) : maxPages) : a;
        const lo = Math.min(a, b), hi = Math.max(a, b);
        if (lo < 1 || hi > maxPages) { bad.push(t); continue; }
        parts.push({ label: lo === hi ? `${lo}` : `${lo}-${hi}`, idxs: Array.from({ length: hi - lo + 1 }, (_, k) => lo - 1 + k) });
      }
      return { parts, bad };
    }

    // Shared frame of the split / extract jobs.
    async function runSplitJob(btn, fn) {
      if (currentJob) return showToast('Une exportation est déjà en cours.');
      const { parts, bad } = parsePageRanges($('#psSplitRange', root).value, pages.length);
      if (bad.length) return showToast(`Plage invalide : ${bad.join(', ')} (le document a ${pages.length} page(s)). Ex : 1-3, 5`);
      btn.disabled = true;
      const job = startJob();
      const notices = [];
      try {
        await fn(parts, job, notices);
      } catch (err) {
        if (err && err.name === 'JobCancelled') return showToast('Extraction annulée.');
        console.error(err);
        showToast('Erreur lors de l’extraction des pages.');
      } finally {
        btn.disabled = false;
        $('#psExportPdfBtn', root).textContent = '⬇ Exporter';
        endJob();
      }
    }

    $('#psSplitBtn', root).addEventListener('click', () => runSplitJob($('#psSplitBtn', root), async (parts, job, notices) => {
      if (!parts.length) return showToast(`Indiquez les pages à extraire (1 à ${pages.length}). Ex : 1-3, 5`);
      const idxs = [...new Set(parts.flatMap((x) => x.idxs))].sort((a, b) => a - b);
      const bytes = await buildPdfBytes(idxs, { extract: true, job, notices });
      await deliver(new Blob([bytes], { type: 'application/pdf' }), `${fileBase()}-extrait.pdf`,
        `${idxs.length} page(s) extraite(s), annotations comprises.`, { notice: notices.join(' ') });
    }));

    $('#psSplitFilesBtn', root).addEventListener('click', () => runSplitJob($('#psSplitFilesBtn', root), async (parts, job, notices) => {
      const list = parts.length ? parts : pages.map((_, i) => ({ label: `${i + 1}`, idxs: [i] }));
      const zip = new window.JSZip();
      const used = new Set();
      for (const [n, { label, idxs }] of list.entries()) {
        await jobStep(job, n, list.length);
        let name = `${fileBase()}-p${label}.pdf`;
        for (let k = 2; used.has(name); k++) name = `${fileBase()}-p${label}_${k}.pdf`;
        used.add(name);
        zip.file(name, await buildPdfBytes(idxs, { extract: true, job, notices }));
      }
      const blob = await zip.generateAsync({ type: 'blob' });
      await deliver(blob, `${fileBase()}-fractionne.zip`, `${list.length} PDF créés.`, { notice: [...new Set(notices)].join(' ') });
    }));

    async function extractAllTextLinesFromStudio() {
      const perPage = [];
      for (let i = 0; i < pages.length; i++) {
        const p = pages[i];
        const txt = (await getVisibleTextItems(p)).map((it) => it.str).join(' ');
        const added = (await getAddedRows(p)).map((r) => r.join(' ')).join(' ');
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
        const v2Doc = await window.pdfjsLib.getDocument({ data: buf, isEvalSupported: false }).promise;
        const v1Pages = await extractAllTextLinesFromStudio();
        const v2Pages = [];
        for (let i = 1; i <= v2Doc.numPages; i++) {
          const pg = await v2Doc.getPage(i);
          const tc = await pg.getTextContent();
          v2Pages.push(tc.items.map((it) => it.str).join(' ').replace(/\s+/g, ' ').trim());
        }
        const maxP = Math.max(v1Pages.length, v2Pages.length);
        let diffs = 0;
        const html = [`<div style="font-weight:700;margin-bottom:6px;">v1 (${v1Pages.length} p.) vs ${escapeHtml(f.name)} (${v2Pages.length} p.)</div>`];
        const wordList = (ws) => escapeHtml(ws.slice(0, 18).join(' ')) + (ws.length > 18 ? ` … (+${ws.length - 18})` : '');
        for (let i = 0; i < maxP; i++) {
          const a = v1Pages[i] || '';
          const b = v2Pages[i] || '';
          if (a === b) continue;
          diffs++;
          const wordsA = new Set(a.split(' ').filter(Boolean));
          const wordsB = new Set(b.split(' ').filter(Boolean));
          const removed = [...wordsA].filter((w) => !wordsB.has(w));
          const added = [...wordsB].filter((w) => !wordsA.has(w));
          html.push(`<div style="margin-bottom:6px;border-top:1px solid var(--border);padding-top:4px;"><strong>Page ${i + 1} modifiée</strong>`);
          if (removed.length) html.push(`<div style="color:#ef4444;">− ${wordList(removed)}</div>`);
          if (added.length) html.push(`<div style="color:#10b981;">+ ${wordList(added)}</div>`);
          if (!removed.length && !added.length) html.push('<div>Mêmes mots, ordre ou répétitions différents.</div>');
          html.push('</div>');
        }
        if (!v1Pages.some(Boolean) && !v2Pages.some(Boolean)) {
          out.textContent = '⚠ Aucun des deux PDF ne contient de texte (scans ?) : comparaison impossible.';
        } else if (diffs === 0) {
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
            const vp = pg.getViewport({ scale: 1, rotation: pageRotation(pg, p) });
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
          ...(sources.some((s) => s.rasterOnly) ? ['⚠ Fichier protégé ou endommagé : pages exportées en images'] : []),
          `🧹 Métadonnées : ${sanitized ? '✓ Purgées à l’export' : 'Titre, auteur et sujet conservés'}`,
          `🖨 Traits de coupe : ${$('#psCropMarks', root).checked ? '✓ Activés' : 'Désactivés'}`
        ];
        out.textContent = lines.join('\n');
      } catch (err) {
        console.error(err);
        out.textContent = 'Erreur Preflight.';
      }
    });

    $('#psExportCommentsBtn', root).addEventListener('click', async () => {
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
      await deliver(new Blob([outLines.join('\n')], { type: 'text/plain;charset=utf-8' }), `${fileBase()}-commentaires.txt`, `${count} annotation(s) exportée(s) en .TXT !`);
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

    async function exportCurrentPageImage(mime, ext, label) {
      const idx = activePageIdx;
      const cfg = readDecorCfg();
      // Rendered at 200 DPI: the on-screen canvas depends on the zoom.
      const c = await renderPageToCanvas(pages[idx], 200 / 72, { decor: cfg.active ? cfg : null, pageIdx: idx });
      const blob = await canvasBlob(c, mime, 0.92);
      freeCanvas(c);
      await deliver(blob, `${fileBase()}-page-${idx + 1}.${ext}`, `Page ${idx + 1} exportée en ${label}.`);
    }

    function readDecorCfg() {
      const val = (sel) => $(sel, root).value.trim();
      const cfg = {
        pageNumMode: $('#psPageNumbers', root).value,
        globalWm: val('#psGlobalWm'),
        headerTxt: val('#psHeaderTxt'),
        footerTxt: val('#psFooterTxt'),
        batesPrefix: val('#psBatesPrefix'),
        batesStart: Math.max(1, parseInt($('#psBatesStart', root).value, 10) || 1),
        cropMarks: $('#psCropMarks', root).checked
      };
      cfg.active = cfg.pageNumMode !== 'none' || !!cfg.globalWm || !!cfg.headerTxt || !!cfg.footerTxt || !!cfg.batesPrefix || cfg.cropMarks;
      return cfg;
    }

    function escapeHtml(s) {
      const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
      return String(s ?? '').replace(/[&<>"']/g, (c) => map[c]);
    }

    function toRtfUnicode(str) {
      let out = '';
      // UTF-16 units, signed: an emoji takes two \u groups in RTF.
      for (const ch of String(str || '').split('')) {
        const code = ch.charCodeAt(0);
        if (ch === '\\' || ch === '{' || ch === '}') out += `\\${ch}`;
        else if (ch === '\n') out += '\\par\n';
        else if (code < 128) out += ch;
        else out += `\\u${code > 32767 ? code - 65536 : code}?`;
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
      const { h } = await pageDisplaySize(p);
      const items = (await getVisibleTextItems(p))
        .filter((t) => t.str.trim())
        .map((t) => ({ ...t, cy: (t.y + t.h / 2) * h }))
        .sort((a, b) => a.cy - b.cy);
      const rows = [];
      let rowY = -1e9;
      for (const t of items) {
        if (t.cy - rowY > Math.max(3, t.h * h * 0.35)) { rows.push([]); rowY = t.cy; }
        rows[rows.length - 1].push(t);
      }
      return rows.map((cells) => {
        cells.sort((a, b) => a.x - b.x);
        // Recognized words are single words, not table cells.
        if (cells[0].ocr) return [cells.map((c) => c.str).join(' ')];
        return cells.map((c) => c.str.trim());
      });
    }

    $('#psExportPdfBtn', root).addEventListener('click', async () => {
      const expFmt = $('#psExportFormat', root).value;
      if (!pages.length) return;
      if (currentJob) return showToast('Une exportation est déjà en cours.');

      const btn = $('#psExportPdfBtn', root);
      btn.disabled = true;
      btn.textContent = 'Exportation…';
      const job = startJob();

      try {
        if (expFmt === 'png') return await exportCurrentPageImage('image/png', 'png', 'PNG HD');
        if (expFmt === 'jpg') return await exportCurrentPageImage('image/jpeg', 'jpg', 'JPEG');
        if (expFmt === 'webp') return await exportCurrentPageImage('image/webp', 'webp', 'WebP');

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
            await jobStep(job, i, pages.length);
            const finalRows = [...await extractStructuredRowsFromPage(pages[i]), ...await getAddedRows(pages[i])];
            pagesRows.push(finalRows);
            pagesText.push(finalRows.map((r) => r.join(' ')).join('\n'));
            if (expFmt === 'csv') {
              if (i > 0) allCsvRows.push([]);
              allCsvRows.push([`--- Page ${i + 1} ---`]);
              finalRows.forEach((r) => allCsvRows.push(r));
            }
          }

          if (expFmt === 'txt') {
            const txtOut = pagesText.map((t, i) => `--- Page ${i + 1} ---\n${t}`).join('\n\n');
            return await deliver(new Blob([txtOut.trim() || '(Aucun texte détecté)'], { type: 'text/plain;charset=utf-8' }), `${fileBase()}.txt`, 'Document exporté en .TXT !');
          }

          if (expFmt === 'csv') {
            const csv = '\uFEFF' + allCsvRows
              .map((row) => row.map((cell) => `"${String(cell || '').replace(/"/g, '""')}"`).join(';'))
              .join('\r\n');
            return await deliver(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `${fileBase()}.csv`, 'Tableaux & lignes exportés en CSV (compatible Excel) !');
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
                  // Phone numbers, codes and account numbers must stay text:
                  // Excel would drop leading zeros and digits beyond the 15th.
                  if (/^-?(0|[1-9]\d*|[1-9]\d{0,2}(\s\d{3})+)([.,]\d+)?$/.test(val) && numCandidate.replace(/\D/g, '').length <= 15) {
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
            return await deliver(xlsxBlob, `${fileBase()}.xlsx`, 'Classeur Excel natif (.XLSX) généré 100 % en local !');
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
                  bodyParts.push(`<w:tbl><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:color="CBD5E1"/><w:bottom w:val="single" w:sz="4" w:color="CBD5E1"/><w:left w:val="single" w:sz="4" w:color="CBD5E1"/><w:right w:val="single" w:sz="4" w:color="CBD5E1"/><w:insideH w:val="single" w:sz="4" w:color="E2E8F0"/><w:insideV w:val="single" w:sz="4" w:color="E2E8F0"/></w:tblBorders></w:tblPr><w:tblGrid>${'<w:gridCol/>'.repeat(maxCols)}</w:tblGrid>${trXml}</w:tbl><w:p/>`);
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
            return await deliver(docxBlob, `${fileBase()}.docx`, 'Document Microsoft Word natif (.DOCX) généré 100 % en local !');
          }

          if (expFmt === 'rtf') {
            const rtfBody = pagesText
              .map((t, i) => `{\\b Page ${i + 1}}\\par\n${toRtfUnicode(t)}\\par\\page\n`)
              .join('');
            const rtf = `{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Arial;}}\\f0\\fs22\n${rtfBody}}`;
            return await deliver(new Blob([rtf], { type: 'application/rtf' }), `${fileBase()}.rtf`, 'Document exporté en Texte enrichi (.RTF) !');
          }

          const htmlBody = pagesText
            .map((t, i) => `<section style="page-break-after:always;margin-bottom:24px;"><h2 style="font-size:13pt;color:#334155;">Page ${i + 1}</h2>${t.split('\n').map((l) => `<p style="margin:4px 0;">${escapeHtml(l)}</p>`).join('')}</section>`)
            .join('');
          const fullHtml = `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><title>${escapeHtml(baseName)}</title><style>body{font-family:Calibri,Arial,sans-serif;line-height:1.5;max-width:820px;margin:24px auto;color:#111827;}</style></head><body>${htmlBody}</body></html>`;

          if (expFmt === 'html') {
            return await deliver(new Blob([fullHtml], { type: 'text/html;charset=utf-8' }), `${fileBase()}.html`, 'Document exporté en page Web (.HTML) !');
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
          const decorCfg = readDecorCfg();

          for (let i = 0; i < pages.length; i++) {
            await jobStep(job, i, pages.length);
            const c = await renderPageToCanvas(pages[i], 1.6, { decor: decorCfg.active ? decorCfg : null, pageIdx: i });
            const jpgBlob = await canvasBlob(c, 'image/jpeg', 0.90);
            const sIdx = i + 1;
            zip.file(`ppt/media/slide${sIdx}.jpg`, jpgBlob);

            const aspect = c.width / Math.max(1, c.height);
            let cxEmu = slideW, cyEmu = Math.round(slideW / aspect);
            if (cyEmu > slideH) { cyEmu = slideH; cxEmu = Math.round(slideH * aspect); }
            const offX = Math.round((slideW - cxEmu) / 2);
            const offY = Math.round((slideH - cyEmu) / 2);
            freeCanvas(c);

            const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:pic><p:nvPicPr><p:cNvPr id="2" name="Page ${sIdx}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${offX}" y="${offY}"/><a:ext cx="${cxEmu}" cy="${cyEmu}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic></p:spTree></p:cSld></p:sld>`;
            zip.file(`ppt/slides/slide${sIdx}.xml`, slideXml);
            zip.file(`ppt/slides/_rels/slide${sIdx}.xml.rels`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/slide${sIdx}.jpg"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>`);
            slideOverrides.push(`<Override PartName="/ppt/slides/slide${sIdx}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`);
            presRels.push(`<Relationship Id="rId${sIdx}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${sIdx}.xml"/>`);
            sldIdLst.push(`<p:sldId id="${255 + sIdx}" r:id="rId${sIdx}"/>`);
          }

          zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpg" ContentType="image/jpeg"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>${slideOverrides.join('')}</Types>`);
          addPptxSkeleton(zip, pages.length + 1, presRels);
          zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`);
          zip.file('ppt/presentation.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId${pages.length + 1}"/></p:sldMasterIdLst><p:sldIdLst>${sldIdLst.join('')}</p:sldIdLst><p:sldSz cx="${slideW}" cy="${slideH}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`);
          zip.file('ppt/_rels/presentation.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRels.join('')}</Relationships>`);

          const pptxBlob = await zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' });
          return await deliver(pptxBlob, `${fileBase()}.pptx`, 'Présentation PowerPoint (.PPTX) générée : une image par page.');
        }

        // ALL PAGES -> ZIP OF HD PNGs
        if (expFmt === 'zip-png') {
          if (!window.JSZip) throw new Error('JSZip non disponible');
          const zip = new window.JSZip();
          const decorCfg = readDecorCfg();
          for (let i = 0; i < pages.length; i++) {
            await jobStep(job, i, pages.length);
            const c = await renderPageToCanvas(pages[i], 2, { decor: decorCfg.active ? decorCfg : null, pageIdx: i });
            const blob = await canvasBlob(c, 'image/png');
            freeCanvas(c);
            zip.file(`${fileBase()}-page-${String(i + 1).padStart(3, '0')}.png`, blob);
          }
          const zipBlob = await zip.generateAsync({ type: 'blob' });
          return await deliver(zipBlob, `${fileBase()}-pages-png.zip`, `${pages.length} page(s) exportée(s) en archive .ZIP PNG !`, { count: pages.length });
        }

        // EXTRACT ALL EMBEDDED IMAGES -> ZIP
        if (expFmt === 'extract-images') {
          if (!window.JSZip) throw new Error('JSZip non disponible');
          const zip = new window.JSZip();
          const OPS = window.pdfjsLib.OPS;
          let imgIdx = 0;
          let skipped = 0;
          const seenNames = new Set();
          for (let i = 0; i < pages.length; i++) {
            const p = pages[i];
            if (p.blankA4 || !sources[p.sourceIdx]) continue;
            await jobStep(job, i, pages.length);
            // The original images still hold what was redacted on the page.
            if (p.items.some((it) => it.type === 'blackout')) { skipped++; continue; }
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
                  // Images shared by several pages live in commonObjs ("g_…").
                  const obj = (String(objName).startsWith('g_') ? pg.commonObjs : pg.objs).get(objName);
                  if (!obj || !obj.width || !obj.height) continue;
                  const ic = document.createElement('canvas');
                  ic.width = obj.width;
                  ic.height = obj.height;
                  const ictx = ic.getContext('2d');
                  if (obj.bitmap) {
                    ictx.drawImage(obj.bitmap, 0, 0);
                  } else if (obj.data) {
                    const idata = ictx.createImageData(obj.width, obj.height);
                    const oneBitRow = (obj.width + 7) >> 3;
                    if (obj.data.length === oneBitRow * obj.height) {
                      // 1 bit per pixel: usual for scanned or faxed pages
                      for (let y = 0, b = 0; y < obj.height; y++) {
                        for (let x = 0; x < obj.width; x++, b += 4) {
                          const v = (obj.data[y * oneBitRow + (x >> 3)] >> (7 - (x & 7))) & 1 ? 255 : 0;
                          idata.data[b] = idata.data[b + 1] = idata.data[b + 2] = v;
                          idata.data[b + 3] = 255;
                        }
                      }
                    } else if (obj.data.length === obj.width * obj.height * 4) {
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
          const notice = skipped ? `${skipped} page(s) biffée(s) ignorée(s) : leurs images d’origine contiennent les données masquées.` : '';
          if (imgIdx === 0) return showToast(`Aucune image intégrée à extraire. ${notice}`.trim());
          const zipBlob = await zip.generateAsync({ type: 'blob' });
          return await deliver(zipBlob, `${fileBase()}-images.zip`, `${imgIdx} image(s) intégrée(s) extraite(s) en .ZIP !`, { count: imgIdx, notice });
        }

        const notices = [];
        const bytes = await buildPdfBytes(pages.map((_, i) => i), { job, notices });
        if (await deliver(new Blob([bytes], { type: 'application/pdf' }), `${fileBase()}-pro.pdf`, 'PDF exporté avec succès.', { notice: notices.join(' ') })) dirty = false;
      } catch (err) {
        if (err && err.name === 'JobCancelled') return showToast('Exportation annulée.');
        console.error(err);
        showToast('Erreur lors de l’exportation : aucun fichier créé.');
      } finally {
        btn.disabled = false;
        btn.textContent = '⬇ Exporter';
        endJob();
      }
    });

    $('#psCancelExportBtn', root).addEventListener('click', () => { if (currentJob) currentJob.cancelled = true; });

    // PowerPoint refuses a presentation without master, layout and theme.
    function addPptxSkeleton(zip, masterRelNum, presRels) {
      const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
      const ns = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
      const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
      const relsOf = (list) => `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${rel}/${type}" Target="${target}"/>`).join('')}</Relationships>`;
      const tree = '<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree>';
      const srgb = (name, val) => `<a:${name}><a:srgbClr val="${val}"/></a:${name}>`;
      const font = (name) => `<a:${name}><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:${name}>`;
      const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
      zip.file('ppt/slideMasters/slideMaster1.xml', `${head}<p:sldMaster ${ns}><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>${tree}</p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`);
      zip.file('ppt/slideMasters/_rels/slideMaster1.xml.rels', relsOf([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'theme', '../theme/theme1.xml']]));
      zip.file('ppt/slideLayouts/slideLayout1.xml', `${head}<p:sldLayout ${ns} type="blank"><p:cSld name="Vide">${tree}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`);
      zip.file('ppt/slideLayouts/_rels/slideLayout1.xml.rels', relsOf([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']]));
      zip.file('ppt/theme/theme1.xml', `${head}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Toolityy"><a:themeElements><a:clrScheme name="Toolityy">${srgb('dk1', '000000')}${srgb('lt1', 'FFFFFF')}${srgb('dk2', '1F2937')}${srgb('lt2', 'E5E7EB')}${srgb('accent1', '2563EB')}${srgb('accent2', '10B981')}${srgb('accent3', 'F59E0B')}${srgb('accent4', 'EF4444')}${srgb('accent5', '8B5CF6')}${srgb('accent6', '06B6D4')}${srgb('hlink', '1D4ED8')}${srgb('folHlink', '7C3AED')}</a:clrScheme><a:fontScheme name="Toolityy">${font('majorFont')}${font('minorFont')}</a:fontScheme><a:fmtScheme name="Toolityy"><a:fillStyleLst>${fill.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${`<a:ln w="9525">${fill}</a:ln>`.repeat(3)}</a:lnStyleLst><a:effectStyleLst>${'<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${fill.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`);
      presRels.push(`<Relationship Id="rId${masterRelNum}" Type="${rel}/slideMaster" Target="slideMasters/slideMaster1.xml"/>`);
    }

    // =======================================================================
    // PDF BUILDER (FULL EXPORT, EXTRACTION AND SPLIT ALL GO THROUGH HERE)
    // =======================================================================
    // Load a source for copying: form values written, links resolved, and every
    // page that must not travel (removed or redacted) taken out of reach.
    async function openSourceForCopy(s, usedIdx, notices) {
      const L = window.PDFLib;
      const N = (x) => L.PDFName.of(x);
      const src = sources[s];
      const doc = await L.PDFDocument.load(src.bytes, { updateMetadata: false });
      if (s === 0 && formDirty.size) applyFormValues(doc, notices);
      const srcPages = doc.getPages();
      const usedRefs = new Set([...usedIdx].map((i) => srcPages[i].ref));
      for (const i of usedIdx) {
        const links = [];
        eachPageDict(srcPages[i], (d, ref, k, annots) => {
          if (d.lookup(N('Subtype')) !== N('Link')) return;
          const act = d.lookup(N('A'));
          const dest = d.lookup(N('Dest'))
            || (act instanceof L.PDFDict && act.lookup(N('S')) === N('GoTo') ? act.lookup(N('D')) : null);
          if (dest) links.push({ d, k, annots, dest });
        });
        // Links are listed last to first, so removing one keeps the others' index.
        for (const { d, k, annots, dest: raw } of links) {
          let dest = raw;
          if (!(dest instanceof L.PDFArray) && dest.decodeText) {
            const found = await src.pdfJsDoc.getDestination(dest.decodeText()).catch(() => null);
            dest = found ? explicitDest(doc.context, found, L.PDFRef.of(found[0].num, found[0].gen)) : null;
          }
          if (dest && usedRefs.has(dest.get(0))) {
            d.set(N('Dest'), dest);
            d.delete(N('A'));
          } else {
            annots.remove(k);
          }
        }
        if (usedIdx.size < srcPages.length) pruneUnusedXObjects(doc, srcPages[i]);
      }
      srcPages.forEach((pg, i) => { if (!usedIdx.has(i)) doc.context.assign(pg.ref, L.PDFNull); });
      return doc;
    }

    // pdf.js explicit destination -> pdf-lib array pointing at pageRef.
    function explicitDest(ctx, dest, pageRef) {
      return ctx.obj([pageRef, (dest[1] && dest[1].name) || 'XYZ', ...dest.slice(2).map((v) => (typeof v === 'number' ? v : null))]);
    }

    async function copyBookmarks(outDoc, plan, keepPosition) {
      const ctx = outDoc.context;
      const target = new Map();
      for (const x of plan) {
        const key = `${x.p.sourceIdx}:${x.p.origIndex}`;
        if (!x.p.blankA4 && !x.redacted && !target.has(key)) target.set(key, x);
      }
      const collect = async (s, nodes) => {
        const pdf = sources[s].pdfJsDoc;
        const out = [];
        for (const n of nodes || []) {
          let hit = null, dest = null;
          try {
            dest = typeof n.dest === 'string' ? await pdf.getDestination(n.dest) : n.dest;
            if (Array.isArray(dest)) {
              const idx = typeof dest[0] === 'number' ? dest[0] : await pdf.getPageIndex(dest[0]);
              hit = target.get(`${s}:${idx}`) || null;
            }
          } catch {}
          const kids = await collect(s, n.items);
          if (hit || kids.length) out.push({ title: n.title || '', hit, dest, kids });
        }
        return out;
      };
      const roots = [];
      for (const s of new Set(plan.map((x) => x.p.sourceIdx))) {
        if (!sources[s]) continue;
        try { roots.push(...await collect(s, await sources[s].pdfJsDoc.getOutline())); } catch {}
      }
      if (!roots.length) return;
      const write = (nodes, parent) => {
        const refs = nodes.map(() => ctx.nextRef());
        nodes.forEach((n, i) => {
          const d = ctx.obj({ Title: window.PDFLib.PDFHexString.fromText(n.title), Parent: parent });
          const set = (k, v) => d.set(window.PDFLib.PDFName.of(k), v);
          if (i > 0) set('Prev', refs[i - 1]);
          if (i < refs.length - 1) set('Next', refs[i + 1]);
          if (n.hit) {
            const ref = n.hit.outPage.ref;
            set('Dest', keepPosition && !n.hit.raster ? explicitDest(ctx, n.dest, ref) : ctx.obj([ref, 'XYZ', null, null, null]));
          }
          if (n.kids.length) {
            const kidRefs = write(n.kids, refs[i]);
            set('First', kidRefs[0]);
            set('Last', kidRefs[kidRefs.length - 1]);
            set('Count', ctx.obj(-n.kids.length));
          }
          ctx.assign(refs[i], d);
        });
        return refs;
      };
      const rootRef = ctx.nextRef();
      const refs = write(roots, rootRef);
      ctx.assign(rootRef, ctx.obj({ Type: 'Outlines', First: refs[0], Last: refs[refs.length - 1], Count: refs.length }));
      outDoc.catalog.set(window.PDFLib.PDFName.of('Outlines'), rootRef);
    }

    async function buildPdfBytes(pageIdxs, { extract = false, job = null, notices = [] } = {}) {
      const L = window.PDFLib;
      const N = (x) => L.PDFName.of(x);
      const outDoc = await L.PDFDocument.create();
      const decorCfg = readDecorCfg();
      const targetPaper = PAPER_SIZES[$('#psPageFormat', root).value] || null;
      const optMode = $('#psOptimizeMode', root).value;
      const flattenRedacted = $('#psFlattenRedacted', root).checked;
      const cropMm = (sel) => Math.max(0, Number($(sel, root).value || 0)) * PT_PER_MM;
      const crop = { t: cropMm('#psCropTop'), r: cropMm('#psCropRight'), b: cropMm('#psCropBottom'), l: cropMm('#psCropLeft') };

      const plan = pageIdxs.map((i) => {
        const p = pages[i];
        const redacted = p.items.some((it) => it.type === 'blackout');
        const locked = !p.blankA4 && sources[p.sourceIdx].rasterOnly;
        return { i, p, redacted, locked, raster: (flattenRedacted && redacted) || optMode !== 'vector' || locked };
      });

      // One copy per source file: page by page, each copy would embed the
      // shared fonts and images again. A page used twice needs its own copy.
      const srcDocs = [];
      for (const s of new Set(plan.filter((x) => !x.raster && !x.p.blankA4).map((x) => x.p.sourceIdx))) {
        const mine = plan.filter((x) => !x.raster && !x.p.blankA4 && x.p.sourceIdx === s);
        try {
          const doc = await openSourceForCopy(s, new Set(mine.map((x) => x.p.origIndex)), notices);
          const pageRefs = new Map();
          let left = mine;
          while (left.length) {
            const seen = new Set();
            const round = left.filter((x) => !seen.has(x.p.origIndex) && seen.add(x.p.origIndex));
            left = left.filter((x) => !round.includes(x));
            const copies = await copyPagesLinked(outDoc, doc, round.map((x) => x.p.origIndex), pageRefs);
            round.forEach((x, k) => { x.copied = copies[k]; });
          }
          srcDocs.push(doc);
        } catch (err) {
          console.error(err);
          mine.forEach((x) => { x.raster = true; x.locked = true; });
        }
      }

      const overlayImages = new Map(); // same header or watermark on every page: stored once
      let cropTooBig = false;
      for (let n = 0; n < plan.length; n++) {
        const x = plan[n];
        const { p, i } = x;
        await jobStep(job, n, plan.length);
        const size = await pageDisplaySize(p); // page as shown, before any paper change
        const paper = targetPaper || [size.w, size.h];
        const fit = Math.min(paper[0] / size.w, paper[1] / size.h);
        // Where the page content sits on the output page, in display points.
        const area = { w: size.w * fit, h: size.h * fit };
        area.x = (paper[0] - area.w) / 2;
        area.y = (paper[1] - area.h) / 2;
        const [dispW, dispH] = paper;
        let outPage, rot = 0, box;

        if (x.raster) {
          // PHYSICAL RASTERIZATION (destroys text under blackouts / optimizes DPI / grayscale / scan-enhance)
          const dpi = optMode === 'mail100' ? 100 : optMode === 'web150' ? 150 : 200;
          let c = await renderPageToCanvas(p, (fit * dpi) / 72, { filter: optMode === 'gray' || optMode === 'scan-enhance' ? optMode : '' });
          if (targetPaper || decorCfg.active) {
            const k = c.width / area.w;
            const full = newCanvas(dispW * k, dispH * k);
            const fctx = full.getContext('2d');
            fctx.fillStyle = '#ffffff';
            fctx.fillRect(0, 0, full.width, full.height);
            fctx.drawImage(c, area.x * k, area.y * k, area.w * k, area.h * k);
            freeCanvas(c);
            if (decorCfg.active) applyPageDecorations(fctx, full.width, full.height, i, pages.length, decorCfg);
            c = full;
          }
          const q = optMode === 'mail100' ? 0.72 : optMode === 'web150' ? 0.82 : 0.88;
          const jpgEmb = await outDoc.embedJpg(c.toDataURL('image/jpeg', q));
          freeCanvas(c);
          outPage = outDoc.addPage([dispW, dispH]);
          outPage.drawImage(jpgEmb, { x: 0, y: 0, width: dispW, height: dispH });
          box = { x: 0, y: 0, width: dispW, height: dispH };
        } else {
          // NATIVE VECTOR MODE
          if (p.blankA4) {
            outPage = outDoc.addPage([dispW, dispH]);
          } else {
            outPage = outDoc.addPage(x.copied);
            rot = normRot(outPage.getRotation().angle + p.extraRot);
            if (p.extraRot) outPage.setRotation(L.degrees(rot));
            if (targetPaper) fitPageToPaper(outPage, rot, targetPaper);
          }
          box = pageViewBox(outPage);

          const hasVisualItems = p.items.some((it) => !['link', 'form-text', 'form-check'].includes(it.type));
          const hasPattern = p.blankA4 && p.pageStyle && p.pageStyle !== 'blank';
          if (hasVisualItems || decorCfg.active || hasPattern) {
            const scale = Math.min(2, 16000 / Math.max(dispW, dispH), Math.sqrt(1.2e8 / (dispW * dispH)));
            const annCanvas = newCanvas(dispW * scale, dispH * scale);
            const annCtx = annCanvas.getContext('2d');
            annCtx.save();
            annCtx.translate(area.x * scale, area.y * scale);
            if (hasPattern) drawPagePattern(annCtx, area.w * scale, area.h * scale, p.pageStyle);
            // drawAnnotations() clears its area first: paint it on its own layer.
            const layer = newCanvas(area.w * scale, area.h * scale);
            drawAnnotations(layer.getContext('2d'), p.items, layer.width, layer.height, { forExport: true, pagePt: size });
            annCtx.drawImage(layer, 0, 0, area.w * scale, area.h * scale);
            freeCanvas(layer);
            annCtx.restore();
            if (decorCfg.active) applyPageDecorations(annCtx, annCanvas.width, annCanvas.height, i, pages.length, decorCfg);

            let finalCanvas = annCanvas;
            if (rot !== 0) {
              const rotCanvas = newCanvas(box.width * scale, box.height * scale);
              const rctx = rotCanvas.getContext('2d');
              rctx.translate(rotCanvas.width / 2, rotCanvas.height / 2);
              rctx.rotate((-rot * Math.PI) / 180);
              rctx.drawImage(annCanvas, -annCanvas.width / 2, -annCanvas.height / 2);
              finalCanvas = rotCanvas;
            }
            const kx = box.width / finalCanvas.width, ky = box.height / finalCanvas.height;
            for (const b of paintedBands(finalCanvas)) {
              const part = newCanvas(b.w, b.h);
              part.getContext('2d').drawImage(finalCanvas, -b.x, -b.y);
              const url = part.toDataURL('image/png');
              freeCanvas(part);
              let img = overlayImages.get(url);
              if (!img) {
                img = await outDoc.embedPng(url);
                if (url.length < 500000) overlayImages.set(url, img);
              }
              outPage.drawImage(img, { x: box.x + b.x * kx, y: box.y + box.height - (b.y + b.h) * ky, width: b.w * kx, height: b.h * ky });
            }
            freeCanvas(annCanvas);
            freeCanvas(finalCanvas);
          }
        }
        Object.assign(x, { outPage, rot, box });
        // Display-normalized rect of the page content -> output page points.
        x.toPage = (r) => displayRectToPage({
          x: (area.x + r.x * area.w) / dispW, y: (area.y + r.y * area.h) / dispH,
          w: (r.w * area.w) / dispW, h: (r.h * area.h) / dispH
        }, rot, box);
      }

      overlayImages.clear();
      const usedFieldNames = new Set();
      const signatures = rebuildAcroForm(outDoc, srcDocs, usedFieldNames);

      let ocrFont = null;
      for (const x of plan) {
        const { p, i, outPage, rot } = x;

        // REAL INTERACTIVE ACROFORMS & CLICKABLE PDF /LINK ANNOTATIONS
        for (const it of p.items) {
          if (it.type === 'form-text' || it.type === 'form-check') {
            const isText = it.type === 'form-text';
            const outForm = outDoc.getForm();
            const r = x.toPage(it);
            const minW = isText ? 24 : 12, minH = isText ? 14 : 12;
            const swapped = rot === 90 || rot === 270;
            const rect = { ...r, width: Math.max(swapped ? minH : minW, r.width), height: Math.max(swapped ? minW : minH, r.height) };
            // A dot would create a field hierarchy that can clash with existing names.
            let fname = (it.fieldName || `${isText ? 'champ' : 'case'}_${i + 1}`).replace(/[^\p{L}\p{N}_-]/gu, '_');
            const base = fname;
            for (let k = 2; usedFieldNames.has(fname); k++) fname = `${base}_${k}`;
            usedFieldNames.add(fname);
            const field = isText ? outForm.createTextField(fname) : outForm.createCheckBox(fname);
            field.addToPage(outPage, { ...rect, rotate: L.degrees(rot) });
            if (rot) {
              // addToPage() turns the rectangle around its corner: put it back.
              field.acroField.getWidgets()[0].setRectangle(rect);
              if (isText) field.updateAppearances(outForm.getDefaultFont()); else field.updateAppearances();
            }
          } else if (it.type === 'link' && it.url) {
            const r = x.toPage(it);
            let href = it.url;
            try { href = new URL(it.url).href; } catch {}
            const linkRef = outDoc.context.register(
              outDoc.context.obj({
                Type: 'Annot',
                Subtype: 'Link',
                Rect: [r.x, r.y, r.x + r.width, r.y + r.height],
                Border: [0, 0, 0],
                A: {
                  Type: 'Action',
                  S: 'URI',
                  URI: L.PDFString.of(href.replace(/[\\()]/g, '\\$&'))
                }
              })
            );
            let annots = outPage.node.lookupMaybe(N('Annots'), L.PDFArray);
            if (!annots) {
              annots = outDoc.context.obj([]);
              outPage.node.set(N('Annots'), annots);
            }
            annots.push(linkRef);
          }
        }

        // INVISIBLE SEARCHABLE OCR LAYER: each word on its place, never under a mask
        if (p.ocrWords && p.ocrWords.length) {
          const words = (await getVisibleTextItems(p)).filter((t) => t.ocr && !t.hidden);
          if (words.length && !ocrFont) ocrFont = await outDoc.embedFont(L.StandardFonts.Helvetica);
          for (const t of words) {
            const str = t.str.replace(/[^\x20-\x7E\xA0-\xFFŒœŠšŽžŸƒ–—‘’‚“”„†‡•…‰‹›€™]/g, ' ').trim();
            if (!str) continue;
            const r = x.toPage(t);
            const turned = rot === 90 || rot === 270;
            const len = turned ? r.height : r.width;
            const base = x.toPage({ x: t.x, y: t.y + t.h * 0.8, w: 0, h: 0 });
            outPage.drawText(str, {
              x: base.x,
              y: base.y,
              size: Math.max(1, Math.min(len / ocrFont.widthOfTextAtSize(str, 1), (turned ? r.width : r.height) * 1.6)),
              font: ocrFont,
              rotate: L.degrees(rot),
              opacity: 0.001
            });
          }
        }

        // REAL CROPBOX MARGIN TRIMMING (sides of the page as shown, mm -> pt)
        if (crop.t || crop.r || crop.b || crop.l) {
          const { t, r, b, l } = crop;
          const side = rot === 90 ? { l: t, t: r, r: b, b: l }
            : rot === 180 ? { b: t, l: r, t: b, r: l }
              : rot === 270 ? { r: t, b: r, l: b, t: l } : { t, r, b, l };
          const newW = x.box.width - side.l - side.r;
          const newH = x.box.height - side.t - side.b;
          if (newW >= 36 && newH >= 36) outPage.setCropBox(x.box.x + side.l, x.box.y + side.b, newW, newH);
          else cropTooBig = true;
        }
      }

      await copyBookmarks(outDoc, plan, !targetPaper);

      // EMBEDDED ATTACHMENTS
      if (!extract) {
        const failed = [];
        for (const att of attachments) {
          try {
            await outDoc.attach(att.bytes, att.name, {
              mimeType: att.type || 'application/octet-stream',
              description: 'Pièce jointe intégrée via Toolityy Studio PDF'
            });
          } catch (err) {
            console.error(err);
            failed.push(att.name);
          }
        }
        if (failed.length) notices.push(`⚠ Pièces jointes non ajoutées : ${failed.join(', ')}.`);
      }

      // METADATA OR FULL SANITIZE
      await outDoc.flush(); // fonts, images and attachments become real objects
      if (sanitized) sanitizeOutput(outDoc);
      if (!extract) {
        const title = $('#psMetaTitle', root).value.trim();
        const author = $('#psMetaAuthor', root).value.trim();
        const subject = $('#psMetaSubject', root).value.trim();
        if (title) outDoc.setTitle(title);
        if (author) outDoc.setAuthor(author);
        if (subject) outDoc.setSubject(subject);
        if (!sanitized) outDoc.setProducer('toolityy.com Studio PDF Pro Hors-Ligne');
      }

      if (!flattenRedacted && plan.some((x) => x.redacted)) notices.push('⚠ Biffures non aplaties : le texte masqué reste récupérable.');
      const lockedCount = plan.filter((x) => x.locked).length;
      if (lockedCount) notices.push(`${lockedCount} page(s) d’un fichier protégé ou endommagé exportée(s) en image.`);
      if (signatures) notices.push(`⚠ ${signatures} signature(s) numérique(s) retirée(s) : elles ne sont plus valides après modification.`);
      if (cropTooBig) notices.push('⚠ Recadrage ignoré : marges trop grandes pour la page.');

      dropUnreachable(outDoc.context);
      return outDoc.save({ updateFieldAppearances: false });
    }

    return { hasUnsavedChanges: () => dirty && pages.length > 0 };
  };
})();
