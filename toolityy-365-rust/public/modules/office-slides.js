/* Toolityy Slides — Créateur de présentations complet façon PowerPoint / Google Slides
 * 100 % local, 16:9 cinéma, 6 thèmes pro, drag & drop + redimensionnement, images, formes, mode Diaporama plein écran,
 * export vrai PowerPoint .PPTX (OOXML via JSZip), PDF 16:9 HD (PDFLib) & Images PNG (.ZIP).
 */
(() => {
  'use strict';

  const AUTOSAVE_KEY = 'toolityy_office_slides_v1';
  const DRAFT_STORE_KEY = 'slides_draft';
  const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[m]));
  // Control characters and lone surrogates make PowerPoint refuse the whole file.
  const escXml = (s) => String(s ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff]/g, (m) => (m.length === 2 ? m : ''))
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const uid = () => 'sl_' + Math.random().toString(36).slice(2, 9);

  const THEMES = {
    dark:    { name: 'Sombre Moderne',  bg: '#0f172a', bg2: '#1e293b', text: '#f8fafc', muted: '#94a3b8', accent: '#38bdf8' },
    blue:    { name: 'Business Bleu',   bg: '#ffffff', bg2: '#eff6ff', text: '#0f172a', muted: '#475569', accent: '#2563eb' },
    minimal: { name: 'Minimaliste',     bg: '#fafafa', bg2: '#f1f5f9', text: '#111827', muted: '#64748b', accent: '#4f46e5' },
    emerald: { name: 'Émeraude Pro',    bg: '#064e3b', bg2: '#065f46', text: '#ecfdf5', muted: '#a7f3d0', accent: '#34d399' },
    cyber:   { name: 'Néon Cyber',      bg: '#09090b', bg2: '#18181b', text: '#fafafa', muted: '#a1a1aa', accent: '#a855f7' },
    cream:   { name: 'Éditorial Crème', bg: '#fffbeb', bg2: '#fef3c7', text: '#1c1917', muted: '#57534e', accent: '#d97706' },
    pink:    { name: 'Pastel Girly 🎀', bg: '#fff5fa', bg2: '#fce7f3', text: '#4a1230', muted: '#9d4e78', accent: '#ec4899' }
  };

  function makeDeckTemplate(kind) {
    const mk = (th, titleText, subText, sls) => {
      const t = THEMES[th] || THEMES.blue;
      return {
        theme: th,
        slides: [
          {
            id: uid(), notes: '',
            items: [
              { id: uid(), type: 'shape', x: 0.06, y: 0.24, w: 0.09, h: 0.014, bg: t.accent, radius: 8 },
              { id: uid(), type: 'text', x: 0.06, y: 0.30, w: 0.88, h: 0.22, text: titleText, size: 44, bold: true, color: t.text, align: 'left' },
              { id: uid(), type: 'text', x: 0.06, y: 0.54, w: 0.80, h: 0.16, text: subText, size: 22, bold: false, color: t.muted, align: 'left' }
            ]
          },
          ...sls.map((s) => s(t))
        ]
      };
    };
    if (kind === 'expose') {
      return {
        title: 'expose-scolaire-universitaire',
        ...mk('minimal', 'Titre de votre Exposé / Soutenance', 'Nom Prénom • Classe / Filière • Date 2026', [
          (t) => ({ id: uid(), notes: '', items: [
            { id: uid(), type: 'text', x: 0.06, y: 0.08, w: 0.88, h: 0.12, text: 'Sommaire de la présentation', size: 34, bold: true, color: t.text, align: 'left' },
            { id: uid(), type: 'text', x: 0.06, y: 0.26, w: 0.88, h: 0.60, text: '1. Introduction & Problématique\n2. Analyse & Exemples concrets\n3. Résultats clés\n4. Conclusion & Ouverture', size: 24, bold: false, color: t.text, align: 'left' }
          ]}),
          (t) => makeSlide('two-col', 'minimal'),
          (t) => ({ id: uid(), notes: '', items: [
            { id: uid(), type: 'text', x: 0.08, y: 0.30, w: 0.84, h: 0.18, text: 'Merci pour votre attention !', size: 44, bold: true, color: t.accent, align: 'center' },
            { id: uid(), type: 'text', x: 0.14, y: 0.54, w: 0.72, h: 0.14, text: 'Questions & échanges avec le jury', size: 22, bold: false, color: t.muted, align: 'center' }
          ]})
        ])
      };
    }
    if (kind === 'pitch') {
      return {
        title: 'pitch-projet-startup',
        ...mk('cyber', 'Votre Projet en Une Phrase Forte', 'Le problème résolu & votre proposition de valeur unique', [
          (t) => ({ id: uid(), notes: '', items: [
            { id: uid(), type: 'text', x: 0.06, y: 0.08, w: 0.88, h: 0.12, text: 'Le Problème & Notre Solution', size: 34, bold: true, color: t.text, align: 'left' },
            { id: uid(), type: 'shape', x: 0.06, y: 0.24, w: 0.42, h: 0.64, bg: t.bg2, radius: 14 },
            { id: uid(), type: 'text', x: 0.09, y: 0.29, w: 0.36, h: 0.52, text: 'Problème actuel\n\n• Solutions complexes\n• Coûts élevés\n• Perte de temps', size: 20, bold: false, color: t.text, align: 'left' },
            { id: uid(), type: 'shape', x: 0.52, y: 0.24, w: 0.42, h: 0.64, bg: t.bg2, radius: 14 },
            { id: uid(), type: 'text', x: 0.55, y: 0.29, w: 0.36, h: 0.52, text: 'Notre Solution\n\n• Simple et rapide\n• 100 % accessible\n• Résultats mesurables', size: 20, bold: false, color: t.accent, align: 'left' }
          ]}),
          () => makeSlide('kpi', 'cyber')
        ])
      };
    }
    if (kind === 'portfolio') {
      return {
        title: 'portfolio-creatif',
        ...mk('pink', 'Portfolio Créatif & Réalisations', 'Direction artistique • Projets sélectionnés • Contact', [
          () => makeSlide('two-col', 'pink'),
          () => makeSlide('kpi', 'pink')
        ])
      };
    }
    return {
      title: 'presentation-entreprise',
      ...mk('blue', 'Bilan & Stratégie Entreprise 2026', 'Présentation officielle • Équipe & Objectifs', [
        () => makeSlide('content', 'blue'),
        () => makeSlide('two-col', 'blue'),
        () => makeSlide('kpi', 'blue')
      ])
    };
  }

  function makeSlide(layout, themeKey) {
    const t = THEMES[themeKey] || THEMES.dark;
    if (layout === 'title') {
      return {
        id: uid(), notes: '',
        items: [
          { id: uid(), type: 'shape', x: 0.06, y: 0.24, w: 0.08, h: 0.012, bg: t.accent, radius: 8 },
          { id: uid(), type: 'text', x: 0.06, y: 0.29, w: 0.88, h: 0.22, text: 'Titre de votre Présentation', size: 46, bold: true, color: t.text, align: 'left' },
          { id: uid(), type: 'text', x: 0.06, y: 0.54, w: 0.78, h: 0.16, text: 'Sous-titre, date ou nom de l’intervenant — 100 % créé hors-ligne sur Toolityy', size: 22, bold: false, color: t.muted, align: 'left' }
        ]
      };
    }
    if (layout === 'two-col') {
      return {
        id: uid(), notes: '',
        items: [
          { id: uid(), type: 'text', x: 0.06, y: 0.07, w: 0.88, h: 0.12, text: 'Comparaison en 2 colonnes', size: 32, bold: true, color: t.text, align: 'left' },
          { id: uid(), type: 'shape', x: 0.06, y: 0.23, w: 0.42, h: 0.66, bg: t.bg2, radius: 14 },
          { id: uid(), type: 'text', x: 0.09, y: 0.28, w: 0.36, h: 0.56, text: 'Colonne A\n\n• Point clé 1\n• Point clé 2\n• Avantage principal', size: 20, bold: false, color: t.text, align: 'left' },
          { id: uid(), type: 'shape', x: 0.52, y: 0.23, w: 0.42, h: 0.66, bg: t.bg2, radius: 14 },
          { id: uid(), type: 'text', x: 0.55, y: 0.28, w: 0.36, h: 0.56, text: 'Colonne B\n\n• Résultat mesuré\n• Prochaine étape\n• Objectif 2026', size: 20, bold: false, color: t.text, align: 'left' }
        ]
      };
    }
    if (layout === 'kpi') {
      return {
        id: uid(), notes: '',
        items: [
          { id: uid(), type: 'text', x: 0.08, y: 0.18, w: 0.84, h: 0.24, text: '100 %', size: 92, bold: true, color: t.accent, align: 'center' },
          { id: uid(), type: 'text', x: 0.12, y: 0.49, w: 0.76, h: 0.14, text: 'Chiffre clé ou citation marquante', size: 30, bold: true, color: t.text, align: 'center' },
          { id: uid(), type: 'text', x: 0.16, y: 0.66, w: 0.68, h: 0.14, text: 'Double-cliquez sur n’importe quel texte pour le modifier instantanément.', size: 19, bold: false, color: t.muted, align: 'center' }
        ]
      };
    }
    return {
      id: uid(), notes: '',
      items: [
        { id: uid(), type: 'text', x: 0.06, y: 0.08, w: 0.88, h: 0.13, text: 'Titre de la diapositive', size: 34, bold: true, color: t.text, align: 'left' },
        { id: uid(), type: 'shape', x: 0.06, y: 0.22, w: 0.12, h: 0.008, bg: t.accent, radius: 4 },
        { id: uid(), type: 'text', x: 0.06, y: 0.28, w: 0.88, h: 0.58, text: '• Premier point important à présenter\n• Deuxième idée avec données concrètes\n• Troisième point et conclusion claire', size: 23, bold: false, color: t.text, align: 'left' }
      ]
    };
  }

  function renderSlideToCanvas(slide, themeKey, canvas, font) {
    const t = THEMES[themeKey] || THEMES.dark;
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, t.bg);
    grad.addColorStop(1, t.bg2);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    const drawRoundRect = (x, y, rw, rh, rad) => {
      const r = Math.min(rad, rw / 2, rh / 2);
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + rw, y, x + rw, y + rh, r);
      ctx.arcTo(x + rw, y + rh, x, y + rh, r);
      ctx.arcTo(x, y + rh, x, y, r);
      ctx.arcTo(x, y, x + rw, y, r);
      ctx.closePath();
    };

    for (const it of slide.items) {
      const ix = it.x * w, iy = it.y * h, iw = it.w * w, ih = it.h * h;
      ctx.save();
      if (it.type === 'shape') {
        ctx.fillStyle = it.bg || t.accent;
        drawRoundRect(ix, iy, iw, ih, (it.radius ?? 8) * (w / 960));
        ctx.fill();
      } else if (it.type === 'image' && it._img) {
        // The whole image, centred in its frame, as on the editing page.
        const k = Math.min(iw / (it._img.naturalWidth || iw), ih / (it._img.naturalHeight || ih));
        const dw = (it._img.naturalWidth || iw) * k, dh = (it._img.naturalHeight || ih) * k;
        ctx.drawImage(it._img, ix + (iw - dw) / 2, iy + (ih - dh) / 2, dw, dh);
      } else if (it.type === 'text') {
        const px = Math.max(10, Math.round((it.size || 24) * (w / 960)));
        ctx.font = `${it.italic ? 'italic ' : ''}${it.bold ? '700 ' : '500 '}${px}px ${font ? `"${font.replace(/["\\]/g, '')}", ` : ''}"Inter", "Segoe UI", sans-serif`;
        ctx.fillStyle = it.color || t.text;
        ctx.textBaseline = 'top';
        ctx.textAlign = it.align || 'left';
        const anchorX = it.align === 'center' ? ix + iw / 2 : (it.align === 'right' ? ix + iw : ix);
        const paras = String(it.text || '').split('\n');
        let curY = iy;
        for (const para of paras) {
          const words = para.split(' ');
          let line = '';
          for (const word of words) {
            const test = line ? `${line} ${word}` : word;
            if (ctx.measureText(test).width > iw && line) {
              ctx.fillText(line, anchorX, curY);
              line = word;
              curY += px * 1.3;
            } else line = test;
          }
          ctx.fillText(line, anchorX, curY);
          curY += px * 1.35;
        }
      }
      ctx.restore();
    }
  }

  // Export real PowerPoint OOXML (.pptx) using JSZip!
  // PowerPoint only opens a file that has a master, a layout and a theme, even
  // when no slide uses their content.
  async function exportRealPptx(deck) {
    if (!window.JSZip) throw new Error('JSZip missing');
    const zip = new window.JSZip();
    const t = THEMES[deck.theme] || THEMES.dark;
    const hexClean = (h) => {
      const s = String(h || '').trim();
      const rgb = s.match(/^rgba?\((\d+)[\s,]+(\d+)[\s,]+(\d+)/);
      if (rgb) return rgb.slice(1, 4).map((n) => Math.min(255, Number(n)).toString(16).padStart(2, '0')).join('').toUpperCase();
      const m = s.match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i);
      if (!m) return '0F172A';
      return (m[1].length === 3 ? Array.from(m[1]).map((c) => c + c).join('') : m[1]).toUpperCase();
    };
    const W_EMU = 9144000; // 10 inches (16:9)
    const H_EMU = 5143500; // 5.625 inches
    const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
    const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
    const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
    const rels = (list) => `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${REL}${type}" Target="${target}"/>`).join('')}</Relationships>`;
    const GROUP = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
    const xfrm = (b) => `<a:xfrm><a:off x="${b.x}" y="${b.y}"/><a:ext cx="${b.cx}" cy="${b.cy}"/></a:xfrm>`;
    const face = deck.font ? `<a:latin typeface="${escXml(deck.font)}"/>` : '';

    const overrides = [];
    const presRels = [];
    const sldIds = [];
    let media = 0;
    let missing = 0;
    const hasNotes = deck.slides.some((s) => String(s.notes || '').trim());

    for (let idx = 0; idx < deck.slides.length; idx++) {
      const sl = deck.slides[idx];
      const n = idx + 1;
      const shapes = [];
      const slideRels = [['rIdLayout', 'slideLayout', '../slideLayouts/slideLayout1.xml']];
      let spId = 2;
      for (const it of sl.items) {
        const box = { x: Math.round(it.x * W_EMU), y: Math.round(it.y * H_EMU), cx: Math.round(it.w * W_EMU), cy: Math.round(it.h * H_EMU) };
        if (it.type === 'shape') {
          const radius = Math.min(50000, Math.round(((it.radius ?? 8) * 9525 * 100000) / Math.max(1, Math.min(box.cx, box.cy))));
          shapes.push(`<p:sp><p:nvSpPr><p:cNvPr id="${spId++}" name="Forme"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(box)}<a:prstGeom prst="${radius ? 'roundRect' : 'rect'}"><a:avLst>${radius ? `<a:gd name="adj" fmla="val ${radius}"/>` : ''}</a:avLst></a:prstGeom><a:solidFill><a:srgbClr val="${hexClean(it.bg || t.accent)}"/></a:solidFill></p:spPr></p:sp>`);
        } else if (it.type === 'image') {
          const img = await imageForPptx(it);
          if (!img) { missing++; continue; }
          media++;
          zip.file(`ppt/media/image${media}.${img.ext}`, img.b64, { base64: true });
          slideRels.push([`rIdImg${media}`, 'image', `../media/image${media}.${img.ext}`]);
          // Same as on screen: the whole image, centred in its frame.
          if (img.w && img.h) {
            const k = Math.min(box.cx / img.w, box.cy / img.h);
            const cx = Math.max(1, Math.round(img.w * k)), cy = Math.max(1, Math.round(img.h * k));
            Object.assign(box, { x: Math.round(box.x + (box.cx - cx) / 2), y: Math.round(box.y + (box.cy - cy) / 2), cx, cy });
          }
          shapes.push(`<p:pic><p:nvPicPr><p:cNvPr id="${spId++}" name="Image ${media}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rIdImg${media}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm(box)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`);
        } else if (it.type === 'text') {
          const sz = Math.max(100, Math.min(400000, Math.round((it.size || 24) * 75))); // hundredths of pt
          const al = it.align === 'center' ? 'ctr' : (it.align === 'right' ? 'r' : 'l');
          const paras = String(it.text || '').split('\n').map((ln) =>
            `<a:p><a:pPr algn="${al}"/><a:r><a:rPr lang="fr-FR" sz="${sz}" b="${it.bold ? 1 : 0}" i="${it.italic ? 1 : 0}"><a:solidFill><a:srgbClr val="${hexClean(it.color || t.text)}"/></a:solidFill>${face}</a:rPr><a:t>${escXml(ln)}</a:t></a:r></a:p>`
          ).join('');
          shapes.push(`<p:sp><p:nvSpPr><p:cNvPr id="${spId++}" name="Texte"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(box)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0"/><a:lstStyle/>${paras}</p:txBody></p:sp>`);
        }
      }

      const notes = String(sl.notes || '').trim();
      if (notes) {
        slideRels.push(['rIdNotes', 'notesSlide', `../notesSlides/notesSlide${n}.xml`]);
        zip.file(`ppt/notesSlides/notesSlide${n}.xml`, `${HEAD}<p:notes ${NS}><p:cSld><p:spTree>${GROUP}<p:sp><p:nvSpPr><p:cNvPr id="2" name="Diapositive"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${notes.split('\n').map((ln) => `<a:p><a:r><a:rPr lang="fr-FR"/><a:t>${escXml(ln)}</a:t></a:r></a:p>`).join('')}</p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`);
        zip.file(`ppt/notesSlides/_rels/notesSlide${n}.xml.rels`, rels([['rId1', 'notesMaster', '../notesMasters/notesMaster1.xml'], ['rId2', 'slide', `../slides/slide${n}.xml`]]));
        overrides.push([`notesSlides/notesSlide${n}`, 'presentationml.notesSlide']);
      }
      zip.file(`ppt/slides/slide${n}.xml`, `${HEAD}<p:sld ${NS}><p:cSld><p:bg><p:bgPr><a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:srgbClr val="${hexClean(t.bg)}"/></a:gs><a:gs pos="100000"><a:srgbClr val="${hexClean(t.bg2)}"/></a:gs></a:gsLst><a:lin ang="2700000" scaled="1"/></a:gradFill><a:effectLst/></p:bgPr></p:bg><p:spTree>${GROUP}${shapes.join('')}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`);
      zip.file(`ppt/slides/_rels/slide${n}.xml.rels`, rels(slideRels));
      overrides.push([`slides/slide${n}`, 'presentationml.slide']);
      presRels.push([`rId${n}`, 'slide', `slides/slide${n}.xml`]);
      sldIds.push(`<p:sldId id="${255 + n}" r:id="rId${n}"/>`);
    }

    const clr = (name, hex) => `<a:${name}><a:srgbClr val="${hexClean(hex)}"/></a:${name}>`;
    const line = '<a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>';
    const solid = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
    const fontSet = `<a:latin typeface="${escXml(deck.font || 'Calibri')}"/><a:ea typeface=""/><a:cs typeface=""/>`;
    const themeXml = `${HEAD}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Toolityy"><a:themeElements><a:clrScheme name="Toolityy">${clr('dk1', '#000000')}${clr('lt1', '#ffffff')}${clr('dk2', t.text)}${clr('lt2', t.bg2)}${clr('accent1', t.accent)}${clr('accent2', '#4f46e5')}${clr('accent3', '#059669')}${clr('accent4', '#d97706')}${clr('accent5', '#dc2626')}${clr('accent6', '#0891b2')}${clr('hlink', '#2563eb')}${clr('folHlink', '#7c3aed')}</a:clrScheme><a:fontScheme name="Toolityy"><a:majorFont>${fontSet}</a:majorFont><a:minorFont>${fontSet}</a:minorFont></a:fontScheme><a:fmtScheme name="Toolityy"><a:fillStyleLst>${solid.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${line.repeat(3)}</a:lnStyleLst><a:effectStyleLst>${'<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${solid.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
    const CLR_MAP = '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>';
    const BG = '<p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>';
    zip.file('ppt/theme/theme1.xml', themeXml);
    zip.file('ppt/slideMasters/slideMaster1.xml', `${HEAD}<p:sldMaster ${NS}><p:cSld>${BG}<p:spTree>${GROUP}</p:spTree></p:cSld>${CLR_MAP}<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>`);
    zip.file('ppt/slideMasters/_rels/slideMaster1.xml.rels', rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'theme', '../theme/theme1.xml']]));
    zip.file('ppt/slideLayouts/slideLayout1.xml', `${HEAD}<p:sldLayout ${NS} type="blank" preserve="1"><p:cSld name="Vide"><p:spTree>${GROUP}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`);
    zip.file('ppt/slideLayouts/_rels/slideLayout1.xml.rels', rels([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']]));
    overrides.push(['slideMasters/slideMaster1', 'presentationml.slideMaster'], ['slideLayouts/slideLayout1', 'presentationml.slideLayout'], ['theme/theme1', 'theme']);
    presRels.push(['rIdMaster', 'slideMaster', 'slideMasters/slideMaster1.xml'], ['rIdTheme', 'theme', 'theme/theme1.xml']);
    if (hasNotes) {
      zip.file('ppt/theme/theme2.xml', themeXml);
      const ph = (id, name, type, b, body) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="${type}" idx="${id}"/></p:nvPr></p:nvSpPr><p:spPr>${xfrm(b)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>${body}</p:sp>`;
      zip.file('ppt/notesMasters/notesMaster1.xml', `${HEAD}<p:notesMaster ${NS}><p:cSld>${BG}<p:spTree>${GROUP}${ph(2, 'Diapositive', 'sldImg', { x: 685800, y: 1143000, cx: 5486400, cy: 3086100 }, '')}${ph(3, 'Notes', 'body', { x: 685800, y: 4400550, cx: 5486400, cy: 3600450 }, '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="fr-FR"/></a:p></p:txBody>')}</p:spTree></p:cSld>${CLR_MAP}</p:notesMaster>`);
      zip.file('ppt/notesMasters/_rels/notesMaster1.xml.rels', rels([['rId1', 'theme', '../theme/theme2.xml']]));
      overrides.push(['notesMasters/notesMaster1', 'presentationml.notesMaster'], ['theme/theme2', 'theme']);
      presRels.push(['rIdNotesMaster', 'notesMaster', 'notesMasters/notesMaster1.xml']);
    }

    zip.file('[Content_Types].xml', `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/><Default Extension="gif" ContentType="image/gif"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>${overrides.map(([p, ct]) => `<Override PartName="/ppt/${p}.xml" ContentType="application/vnd.openxmlformats-officedocument.${ct}+xml"/>`).join('')}</Types>`);
    zip.file('_rels/.rels', rels([['rId1', 'officeDocument', 'ppt/presentation.xml']]));
    zip.file('ppt/presentation.xml', `${HEAD}<p:presentation ${NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rIdMaster"/></p:sldMasterIdLst>${hasNotes ? '<p:notesMasterIdLst><p:notesMasterId r:id="rIdNotesMaster"/></p:notesMasterIdLst>' : ''}<p:sldIdLst>${sldIds.join('')}</p:sldIdLst><p:sldSz cx="${W_EMU}" cy="${H_EMU}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`);
    zip.file('ppt/_rels/presentation.xml.rels', rels(presRels));
    const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' });
    return { blob, missing };
  }

  // Image bytes PowerPoint can show; other formats are redrawn as PNG.
  async function imageForPptx(it) {
    const im = it._img;
    const w = im && im.naturalWidth, h = im && im.naturalHeight;
    const m = String(it.src || '').match(/^data:image\/(png|jpe?g|gif);base64,([\s\S]+)$/i);
    if (m) return { ext: m[1].toLowerCase().replace('jpeg', 'jpg'), b64: m[2], w, h };
    try {
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      if (!w || !h) return null;
      c.getContext('2d').drawImage(im, 0, 0);
      return { ext: 'png', b64: c.toDataURL('image/png').split(',')[1], w, h };
    } catch { return null; }
  }

  // ---------------------------------------------------------------------------
  // .pptx -> deck of the editor: positions, colours, images and notes. What the
  // editor cannot hold is listed in `warnings`.
  // ---------------------------------------------------------------------------
  const IMAGE_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml' };
  async function readRealPptx(buffer) {
    if (!window.JSZip) throw new Error('module ZIP absent');
    const head = new Uint8Array(buffer.buffer ? buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + 4) : buffer.slice(0, 4));
    if (head[0] === 0xd0 && head[1] === 0xcf) throw new Error('cette présentation est protégée par un mot de passe, ou enregistrée dans l’ancien format .ppt');
    const zip = await window.JSZip.loadAsync(buffer);
    const cache = {};
    const parse = async (name) => {
      if (name in cache) return cache[name];
      const f = name && zip.file(name);
      if (!f) return (cache[name] = null);
      const doc = new DOMParser().parseFromString(await f.async('string'), 'application/xml');
      if (doc.getElementsByTagName('parsererror').length) throw new Error(`présentation endommagée (${name})`);
      return (cache[name] = doc.documentElement);
    };
    const attr = (el, name) => {
      if (!el) return null;
      for (const a of el.attributes) if (a.localName === name) return a.value;
      return null;
    };
    const num = (el, name) => parseInt(attr(el, name), 10) || 0;
    const kids = (el, name) => (el ? Array.from(el.children).filter((c) => !name || c.localName === name) : []);
    const kid = (el, ...path) => path.reduce((e, n) => kids(e, n)[0] || null, el);
    const deep = (el, name) => (el ? Array.from(el.getElementsByTagNameNS('*', name)) : []);
    const relsOf = async (part) => {
      const dir = part.slice(0, part.lastIndexOf('/'));
      const root = await parse(`${dir}/_rels/${part.slice(dir.length + 1)}.rels`);
      const out = {};
      kids(root).forEach((r) => {
        const target = attr(r, 'Target') || '';
        const path = [];
        (target.startsWith('/') ? target.slice(1) : `${dir}/${target}`).split('/').forEach((s) => { if (s === '..') path.pop(); else if (s !== '.') path.push(s); });
        out[attr(r, 'Id')] = { type: (attr(r, 'Type') || '').split('/').pop(), path: path.join('/'), external: attr(r, 'TargetMode') === 'External' };
      });
      return out;
    };
    const linked = (rels, type) => (Object.values(rels).find((r) => r.type === type) || {}).path;

    const warnings = [];
    const warn = (s) => { if (!warnings.includes(s)) warnings.push(s); };
    const fonts = [];
    const pres = await parse('ppt/presentation.xml');
    if (!pres) throw new Error('ce fichier n’est pas une présentation PowerPoint');
    const presRels = await relsOf('ppt/presentation.xml');
    const W = num(kid(pres, 'sldSz'), 'cx') || 12192000, H = num(kid(pres, 'sldSz'), 'cy') || 6858000;
    if (Math.abs(W / H - 16 / 9) > 0.02) warn('format de page différent du 16:9 (les blocs sont étirés)');

    const slides = [];
    for (const ref of kids(kid(pres, 'sldIdLst'), 'sldId')) {
      // A slide id has two attributes named "id": the relationship is the one with a namespace.
      const rid = Array.from(ref.attributes).filter((a) => a.localName === 'id' && a.name !== 'id').map((a) => a.value)[0];
      const path = presRels[rid] && presRels[rid].path;
      const sld = path && (await parse(path));
      if (!sld) throw new Error(`diapositive ${slides.length + 1} introuvable`);
      const rels = await relsOf(path);
      const layoutPath = linked(rels, 'slideLayout');
      const layout = await parse(layoutPath);
      const masterPath = layoutPath && linked(await relsOf(layoutPath), 'slideMaster');
      const master = await parse(masterPath);
      const theme = await parse(masterPath && linked(await relsOf(masterPath), 'theme'));
      const scheme = {};
      kids(kid(theme, 'themeElements', 'clrScheme')).forEach((c) => { scheme[c.localName] = attr(kid(c), 'lastClr') || attr(kid(c, 'srgbClr'), 'val'); });
      const map = { bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2' };
      Array.from((kid(master, 'clrMap') || { attributes: [] }).attributes).forEach((a) => { map[a.localName] = a.value; });
      const color = (fill) => {
        const c = kids(fill).find((x) => /Clr$/.test(x.localName));
        if (!c) return null;
        let hex = c.localName === 'srgbClr' ? attr(c, 'val') : c.localName === 'sysClr' ? attr(c, 'lastClr') : c.localName === 'schemeClr' ? scheme[map[attr(c, 'val')] || attr(c, 'val')] : null;
        if (!/^[0-9a-f]{6}$/i.test(hex || '')) return null;
        const mod = num(kid(c, 'lumMod'), 'val') || 100000, off = num(kid(c, 'lumOff'), 'val');
        if (mod !== 100000 || off) hex = [0, 2, 4].map((i) => Math.min(255, Math.round((parseInt(hex.slice(i, i + 2), 16) * mod + 255 * off) / 100000)).toString(16).padStart(2, '0')).join('');
        return `#${hex.toLowerCase()}`;
      };
      const solid = (pr) => {
        const s = kid(pr, 'solidFill');
        if (s) return color(s);
        const g = kid(pr, 'gradFill', 'gsLst', 'gs');
        return g ? color(g) : null;
      };

      const items = [];
      const picture = async (blip, relMap, box) => {
        const r = relMap[attr(blip, 'embed')];
        const f = r && !r.external && zip.file(r.path);
        const mime = r && IMAGE_MIME[r.path.split('.').pop().toLowerCase()];
        if (!f || !mime) { warn('images liées ou dans un format non pris en charge'); return; }
        items.push({ id: uid(), type: 'image', ...box, src: `data:${mime};base64,${await f.async('base64')}` });
      };

      // Background: a block that fills the slide, first in the list.
      for (const [root, relPath] of [[sld, path], [layout, layoutPath], [master, masterPath]]) {
        const bg = kid(root, 'cSld', 'bg');
        if (!bg) continue;
        const full = { x: 0, y: 0, w: 1, h: 1 };
        const blip = deep(bg, 'blip')[0];
        if (blip) await picture(blip, await relsOf(relPath), full);
        else {
          const c = solid(kid(bg, 'bgPr')) || color(kid(bg, 'bgRef'));
          if (c && c !== '#ffffff') items.push({ id: uid(), type: 'shape', ...full, bg: c, radius: 0 });
        }
        break;
      }

      const phOf = (sp) => deep(kid(sp, 'nvSpPr') || kid(sp, 'nvPicPr'), 'ph')[0] || null;
      const inherited = (ph) => {
        if (!ph) return [];
        const type = attr(ph, 'type') || 'body', idx = attr(ph, 'idx');
        const same = (t) => t === type || (/itle$/.test(t) && /itle$/.test(type) && t !== 'subTitle' && type !== 'subTitle');
        return [layout, master].map((root) => {
          const all = kids(kid(root, 'cSld', 'spTree'), 'sp').map((sp) => [sp, phOf(sp)]).filter((x) => x[1]);
          const hit = (idx && all.find(([, p]) => attr(p, 'idx') === idx)) || all.find(([, p]) => same(attr(p, 'type') || 'body'))
            || (type === 'subTitle' && all.find(([, p]) => (attr(p, 'type') || 'body') === 'body'));
          return hit ? hit[0] : null;
        }).filter(Boolean);
      };
      const boxOf = (x, tr) => {
        const off = kid(x, 'off'), ext = kid(x, 'ext');
        if (!off || !ext) return null;
        return {
          x: (tr.ox + num(off, 'x') * tr.sx) / W, y: (tr.oy + num(off, 'y') * tr.sy) / H,
          w: Math.max(0.01, (num(ext, 'cx') * tr.sx) / W), h: Math.max(0.005, (num(ext, 'cy') * tr.sy) / H)
        };
      };

      const text = (sp, box, parents, isTitle) => {
        const body = kid(sp, 'txBody');
        const paras = kids(body, 'p');
        const runs = deep(body, 'r');
        if (!paras.some((p) => p.textContent.trim())) return;
        const main = runs.reduce((a, r) => (!a || (kid(r, 't') || {}).textContent?.length > a.textContent.length ? r : a), null);
        const rp = kid(main, 'rPr');
        const lists = [body, ...parents.map((p) => kid(p, 'txBody'))].map((b) => kid(b, 'lstStyle', 'lvl1pPr'));
        lists.push(kid(master, 'txStyles', isTitle ? 'titleStyle' : phOf(sp) ? 'bodyStyle' : 'otherStyle', 'lvl1pPr'));
        const defs = [rp, ...lists.map((l) => kid(l, 'defRPr'))];
        const first = (get) => { for (const d of defs) { const v = d && get(d); if (v !== null && v !== undefined && v !== '') return v; } return null; };
        const scale = (num(kid(body, 'bodyPr', 'normAutofit'), 'fontScale') || 100000) / 100000;
        const pt = (Number(first((d) => attr(d, 'sz'))) || (isTitle ? 4400 : 1800)) / 100 * scale;
        const face = first((d) => attr(kid(d, 'latin'), 'typeface'));
        if (face && !face.startsWith('+') && !fonts.includes(face)) fonts.push(face);
        const algn = kids(paras[0], 'pPr').map((p) => attr(p, 'algn'))[0] || lists.map((l) => attr(l, 'algn')).find(Boolean);
        const styles = new Set(runs.map((r) => [attr(kid(r, 'rPr'), 'sz'), attr(kid(r, 'rPr'), 'b'), attr(kid(r, 'rPr'), 'i'), color(kid(kid(r, 'rPr'), 'solidFill'))].join()));
        if (styles.size > 1) warn('plusieurs styles dans un même bloc de texte (un seul est gardé)');
        const bulleted = !isTitle && lists.some((l) => kid(l, 'buChar') || kid(l, 'buAutoNum'));
        let count = 0;
        const lines = paras.map((p) => {
          const line = kids(p).map((c) => (c.localName === 'br' ? '\n' : c.localName === 'r' || c.localName === 'fld' ? (kid(c, 't') || {}).textContent || '' : '')).join('');
          const pp = kid(p, 'pPr');
          if (!line.trim()) return line;
          const indent = '   '.repeat(num(pp, 'lvl'));
          if (kid(pp, 'buAutoNum')) return `${indent}${++count}. ${line}`;
          if (kid(pp, 'buChar') || (bulleted && !kid(pp, 'buNone'))) return `${indent}• ${line}`;
          return line;
        });
        const pr = kid(body, 'bodyPr');
        const inset = (n, d) => (attr(pr, n) === null ? d : num(pr, n));
        const [l, t2, r, b] = [inset('lIns', 91440), inset('tIns', 45720), inset('rIns', 91440), inset('bIns', 45720)];
        const inner = { x: box.x + l / W, y: box.y + t2 / H, w: Math.max(0.02, box.w - (l + r) / W), h: Math.max(0.02, box.h - (t2 + b) / H) };
        items.push({
          id: uid(), type: 'text', ...inner, text: lines.join('\n'),
          // Sizes of the editor are pixels on a page 960 pixels wide.
          size: Math.max(6, Math.round(((pt * 12700) / W) * 960)),
          bold: first((d) => attr(d, 'b')) === '1', italic: first((d) => attr(d, 'i')) === '1',
          color: first((d) => solid(d)) || (scheme[map.tx1] ? `#${scheme[map.tx1].toLowerCase()}` : '#0f172a'),
          align: { ctr: 'center', r: 'right' }[algn] || 'left'
        });
      };

      const walk = async (tree, tr) => {
        for (const el of kids(tree)) {
          switch (el.localName) {
            case 'sp': case 'cxnSp': {
              const ph = phOf(el);
              const type = ph && attr(ph, 'type');
              if (/^(dt|ftr|sldNum)$/.test(type || '')) { warn('date, pied de page et numéro automatiques'); break; }
              const parents = inherited(ph);
              const pr = kid(el, 'spPr');
              const box = boxOf(kid(pr, 'xfrm'), tr) || parents.map((p) => boxOf(kid(p, 'spPr', 'xfrm'), { ox: 0, oy: 0, sx: 1, sy: 1 })).find(Boolean)
                || (/itle/.test(type || '') ? { x: 0.06, y: 0.08, w: 0.88, h: 0.16 } : { x: 0.06, y: 0.28, w: 0.88, h: 0.62 });
              if (attr(kid(pr, 'xfrm'), 'rot') && num(kid(pr, 'xfrm'), 'rot')) warn('rotations');
              const geom = attr(kid(pr, 'prstGeom'), 'prst') || (kid(pr, 'custGeom') ? 'custom' : 'rect');
              const blip = kid(pr, 'blipFill', 'blip');
              const fill = solid(pr);
              const styleFill = kid(el, 'style', 'fillRef') && attr(kid(el, 'style', 'fillRef'), 'idx') !== '0' && !kid(pr, 'noFill') ? color(kid(el, 'style', 'fillRef')) : null;
              if (blip) await picture(blip, rels, box);
              else if (fill || styleFill) {
                if (!/^(rect|roundRect|round2SameRect)$/.test(geom)) warn('formes autres que les rectangles');
                const min = Math.min(box.w * 960, box.h * 540);
                items.push({ id: uid(), type: 'shape', ...box, bg: fill || styleFill, radius: geom === 'ellipse' ? Math.round(min / 2) : geom === 'roundRect' ? Math.round(min * 0.16667) : 0 });
              } else if (el.localName === 'cxnSp') warn('traits et connecteurs');
              text(el, box, parents, /^(title|ctrTitle)$/.test(type || ''));
              break;
            }
            case 'pic': {
              if (deep(kid(el, 'nvPicPr'), 'videoFile').length || deep(kid(el, 'nvPicPr'), 'audioFile').length) warn('vidéos et sons (seule l’image est gardée)');
              const box = boxOf(kid(el, 'spPr', 'xfrm'), tr) || inherited(phOf(el)).map((p) => boxOf(kid(p, 'spPr', 'xfrm'), { ox: 0, oy: 0, sx: 1, sy: 1 })).find(Boolean);
              if (kid(el, 'blipFill', 'srcRect') && kid(el, 'blipFill', 'srcRect').attributes.length) warn('recadrage des images');
              if (box) await picture(kid(el, 'blipFill', 'blip'), rels, box);
              break;
            }
            case 'grpSp': {
              const x = kid(el, 'grpSpPr', 'xfrm');
              const off = kid(x, 'off'), ext = kid(x, 'ext'), co = kid(x, 'chOff'), ce = kid(x, 'chExt');
              const sx = num(ce, 'cx') ? num(ext, 'cx') / num(ce, 'cx') : 1, sy = num(ce, 'cy') ? num(ext, 'cy') / num(ce, 'cy') : 1;
              await walk(el, { ox: tr.ox + (num(off, 'x') - num(co, 'x') * sx) * tr.sx, oy: tr.oy + (num(off, 'y') - num(co, 'y') * sy) * tr.sy, sx: tr.sx * sx, sy: tr.sy * sy });
              break;
            }
            case 'graphicFrame': {
              const tbl = deep(el, 'tbl')[0];
              const box = boxOf(kid(el, 'xfrm'), tr) || { x: 0.06, y: 0.28, w: 0.88, h: 0.62 };
              if (!tbl) { warn('graphiques, schémas SmartArt et objets incorporés'); break; }
              warn('tableaux (gardés en texte simple)');
              const rows = kids(tbl, 'tr').map((r) => kids(r, 'tc').map((c) => deep(c, 't').map((x) => x.textContent).join('')).join('  |  '));
              items.push({ id: uid(), type: 'text', ...box, text: rows.join('\n'), size: 18, bold: false, color: scheme[map.tx1] ? `#${scheme[map.tx1].toLowerCase()}` : '#0f172a', align: 'left' });
              break;
            }
            case 'AlternateContent': await walk(kid(el, 'Fallback') || kid(el, 'Choice'), tr); break;
            default:
          }
        }
      };
      // Logos and shapes drawn on the layout itself.
      for (const [root, relPath] of [[master, masterPath], [layout, layoutPath]]) {
        for (const pic of kids(kid(root, 'cSld', 'spTree'), 'pic')) {
          const box = boxOf(kid(pic, 'spPr', 'xfrm'), { ox: 0, oy: 0, sx: 1, sy: 1 });
          if (box && !phOf(pic)) await picture(kid(pic, 'blipFill', 'blip'), await relsOf(relPath), box);
        }
        if (kids(kid(root, 'cSld', 'spTree'), 'sp').some((s) => !phOf(s))) warn('décorations du masque');
      }
      await walk(kid(sld, 'cSld', 'spTree'), { ox: 0, oy: 0, sx: 1, sy: 1 });
      if (kid(sld, 'timing')) warn('animations');
      if (kid(sld, 'transition') || deep(sld, 'transition').length) warn('transitions');
      if (linked(rels, 'comments')) warn('commentaires');
      if (attr(sld, 'show') === '0') warn('diapositives masquées (elles seront visibles)');

      const notesEl = await parse(linked(rels, 'notesSlide'));
      const notesSp = kids(kid(notesEl, 'cSld', 'spTree'), 'sp').find((sp) => attr(phOf(sp), 'type') === 'body');
      const notes = kids(kid(notesSp, 'txBody'), 'p').map((p) => deep(p, 't').map((x) => x.textContent).join('')).join('\n').trim();
      slides.push({ id: uid(), notes, items });
    }
    if (!slides.length) slides.push({ id: uid(), notes: '', items: [] });
    return { deck: { theme: 'blue', slides }, warnings, fonts };
  }

  window.renderOfficeSlidesTool = function renderOfficeSlidesTool(root, helpers) {
    const { $, $$, showToast, downloadBlob, incrementProcessed } = helpers;
    const panel = root.closest('.workspace-panel');
    if (panel) panel.classList.add('studio-mode');

    let deck = null;
    try { deck = JSON.parse(localStorage.getItem(AUTOSAVE_KEY) || 'null'); } catch {}
    const starter = {
      title: 'presentation-2026',
      theme: 'dark',
      slides: [makeSlide('title', 'dark'), makeSlide('content', 'dark'), makeSlide('two-col', 'dark'), makeSlide('kpi', 'dark')]
    };
    // A draft too big for the page storage is in the application folder.
    const pendingDraft = deck && deck.inStore && helpers.readDraft ? helpers.readDraft(DRAFT_STORE_KEY) : null;
    const texts = (d) => JSON.stringify(d.slides.map((s) => s.items.map((it) => it.text || it.type)));
    const isDraft = (d) => Boolean(d && Array.isArray(d.slides) && d.slides.length);
    if (!isDraft(deck)) deck = starter;
    // deck.losses: what the opened file contained and a save would lose.
    let dirty = deck.dirty !== undefined ? Boolean(deck.dirty) : texts(deck) !== texts(starter);
    delete deck.dirty;
    let lossesAccepted = false;

    let activeIdx = 0;
    let selectedItemId = null;

    // Rehydrate saved data-URL images
    let imagesReady = Promise.resolve();
    const hydrateImages = () => {
      const waiting = [];
      deck.slides.forEach((sl) => sl.items.forEach((it) => {
        if (it.type === 'image' && it.src && !it._img) {
          waiting.push(new Promise((done) => {
            const im = new Image();
            im.onload = () => { it._img = im; done(); };
            im.onerror = done;
            im.src = it.src;
          }));
        }
      }));
      if (waiting.length) imagesReady = Promise.all(waiting).then(() => { lastSnap = snapshot(); renderThumbs(); });
    };

    root.innerHTML = `
      <div id="oslShell" class="studio-shell gdoc-studio">
        <div class="gdoc-header">
          <div class="gdoc-header-left">
            <div class="gdoc-logo-badge" style="background:linear-gradient(135deg,#ea580c,#f59e0b);">PPT</div>
            <div class="gdoc-title-block">
              <div class="gdoc-title-row">
                <input type="text" class="gdoc-doc-name" id="oslTitle" value="${escHtml(deck.title || 'presentation')}" aria-label="Nom de la présentation" />
                <span class="gdoc-saved-pill" id="oslSaveState">✓ 16:9 Cinéma • Hors-ligne</span>
              </div>
              <div class="gdoc-menubar" id="oslMenuBar">
                <div class="gdoc-menu">
                  <button type="button" class="gdoc-menu-trigger">Diapositive</button>
                  <div class="gdoc-menu-dropdown">
                    <button type="button" class="gdoc-menu-item" data-osl-add="title"><span>🎬 + Slide Titre principal</span></button>
                    <button type="button" class="gdoc-menu-item" data-osl-add="content"><span>📝 + Slide Titre &amp; Liste</span></button>
                    <button type="button" class="gdoc-menu-item" data-osl-add="two-col"><span>▥ + Slide 2 Colonnes</span></button>
                    <button type="button" class="gdoc-menu-item" data-osl-add="kpi"><span>✨ + Slide Chiffre clé / Citation</span></button>
                  </div>
                </div>
                <div class="gdoc-menu">
                  <button type="button" class="gdoc-menu-trigger">Modèles</button>
                  <div class="gdoc-menu-dropdown">
                    <button type="button" class="gdoc-menu-item" data-osl-deck="entreprise"><span>🏢 Présentation Entreprise</span></button>
                    <button type="button" class="gdoc-menu-item" data-osl-deck="expose"><span>🎓 Exposé Scolaire / Mémoire</span></button>
                    <button type="button" class="gdoc-menu-item" data-osl-deck="pitch"><span>🚀 Pitch Projet / Startup</span></button>
                    <button type="button" class="gdoc-menu-item" data-osl-deck="portfolio"><span>🎀 Portfolio Créatif Pastel</span></button>
                  </div>
                </div>
                <div class="gdoc-menu">
                  <button type="button" class="gdoc-menu-trigger">Thème</button>
                  <div class="gdoc-menu-dropdown">
                    ${Object.entries(THEMES).map(([k, th]) => `<button type="button" class="gdoc-menu-item" data-osl-theme="${k}"><span>🎨 ${th.name}</span></button>`).join('')}
                  </div>
                </div>
                <div class="gdoc-menu">
                  <button type="button" class="gdoc-menu-trigger">Exporter</button>
                  <div class="gdoc-menu-dropdown">
                    <button type="button" class="gdoc-menu-item" data-osl-exp="pptx"><span>📙 PowerPoint (.pptx)</span></button>
                    <button type="button" class="gdoc-menu-item" data-osl-exp="pdf"><span>📕 PDF Présentation 16:9 HD</span></button>
                    <button type="button" class="gdoc-menu-item" data-osl-exp="zip"><span>🖼 Toutes les slides PNG (.zip)</span></button>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div class="gdoc-header-actions">
            <input type="file" id="oslImgInput" accept="image/*" style="display:none;" />
            <button type="button" class="btn btn-sm btn-primary" id="oslPresentBtn">▶ Présenter</button>
            <button type="button" class="btn btn-sm" id="oslExportPdfBtn">📕 PDF</button>
            <button type="button" class="btn btn-sm" id="oslExportPptxBtn">⬇ PowerPoint (.pptx)</button>
          </div>
        </div>

        <!-- TOOLBAR -->
        <div class="gdoc-toolbar">
          <button type="button" class="gdoc-tbtn" id="oslUndoBtn" title="Annuler (Ctrl+Z)">↶</button>
          <button type="button" class="gdoc-tbtn" id="oslRedoBtn" title="Rétablir (Ctrl+Y)">↷</button>
          <span class="pdf-toolbar-sep"></span>
          <button type="button" class="gdoc-tbtn" id="oslAddTextBtn">+ Zone texte</button>
          <button type="button" class="gdoc-tbtn" id="oslAddImgBtn">🖼 + Image</button>
          <button type="button" class="gdoc-tbtn" id="oslAddShapeBtn">▢ + Forme</button>
          <span class="pdf-toolbar-sep"></span>
          <button type="button" class="gdoc-tbtn" id="oslBoldBtn"><strong>G</strong></button>
          <button type="button" class="gdoc-tbtn" id="oslItalicBtn"><em>I</em></button>
          <button type="button" class="gdoc-tbtn" id="oslSizeMinus">A−</button>
          <button type="button" class="gdoc-tbtn" id="oslSizePlus">A+</button>
          <input type="color" id="oslColor" value="#ffffff" title="Couleur texte / forme" style="width:24px;height:24px;border:1px solid var(--border);border-radius:6px;background:none;cursor:pointer;padding:1px;" />
          <button type="button" class="gdoc-tbtn" data-osl-al="left">⫷</button>
          <button type="button" class="gdoc-tbtn" data-osl-al="center">⫹</button>
          <button type="button" class="gdoc-tbtn" data-osl-al="right">⫸</button>
          <span class="pdf-toolbar-sep"></span>
          <select class="select" id="oslThemeSel" style="width:auto;padding:4px 7px;font-size:0.76rem;">
            ${Object.entries(THEMES).map(([k, th]) => `<option value="${k}" ${k === deck.theme ? 'selected' : ''}>🎨 ${th.name}</option>`).join('')}
          </select>
          <button type="button" class="gdoc-tbtn" id="oslDupItemBtn" style="margin-left:auto;">⧉ Dupliquer</button>
          <button type="button" class="gdoc-tbtn" id="oslDelItemBtn" style="color:#ef4444;">🗑 Supprimer</button>
        </div>

        <!-- 2-PANE BODY -->
        <div class="office-slides-body">
          <aside class="office-slides-list">
            <div class="studio-thumbs-head" style="margin-bottom:8px;">
              <span id="oslCount">Slides (4)</span>
              <button type="button" class="thumb-mini-btn" id="oslAddSlideBtn" title="Ajouter une diapositive">+</button>
            </div>
            <div id="oslThumbs" style="display:flex;flex-direction:column;gap:8px;"></div>
          </aside>

          <div class="office-slides-main">
            <div class="office-slide-stage" id="oslStage"></div>
            <textarea class="textarea" id="oslNotes" rows="2" placeholder="Notes du présentateur pour cette diapositive…" style="font-size:0.82rem;margin-top:8px;"></textarea>
          </div>
        </div>

        <div class="gdoc-statusbar">
          <div class="gdoc-status-group">
            <strong id="oslStatusSlide" style="font-family:var(--font-mono);color:var(--text);">Diapositive 1 / 4</strong>
            <span>• Double-cliquez un bloc pour modifier le texte</span>
          </div>
          <div class="gdoc-status-group">
            <span style="color:#10b981;font-weight:600;">🛡️ 100 % Local • 0 o envoyé</span>
          </div>
        </div>
      </div>
    `;

    const curSlide = () => deck.slides[activeIdx] || deck.slides[0];
    const plain = () => ({ ...deck, slides: deck.slides.map((s) => ({ ...s, items: s.items.map(({ _img, ...rest }) => rest) })) });
    const snapshot = () => ({ ...deck, slides: deck.slides.map((s) => ({ ...s, items: s.items.map((it) => ({ ...it })) })) });
    // Images are compared by length: reading them again at each key press is too slow.
    const keyOf = () => JSON.stringify(deck, (k, v) => (k === '_img' ? undefined : k === 'src' ? v.length : v));
    let lastSnap = snapshot(), lastKey = keyOf(), lastEdit = 0;
    let undoStack = [], redoStack = [];

    let draftWarned = false;
    let draftTimer = null;
    const saveState = (msg, ok) => { const p = $('#oslSaveState', root); p.textContent = msg; p.style.color = ok ? '' : '#dc2626'; };
    const saveDraft = () => {
      clearTimeout(draftTimer);
      draftTimer = null;
      const draft = { ...plain(), dirty };
      const okText = '✓ 16:9 Cinéma • Hors-ligne';
      try {
        localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(draft));
        saveState(okText, true);
      } catch {
        // Too big for the page storage, usually because of the images.
        Promise.resolve(helpers.storeDraft ? helpers.storeDraft(DRAFT_STORE_KEY, draft) : Promise.reject(new Error('no store')))
          .then(() => { localStorage.setItem(AUTOSAVE_KEY, '{"inStore":true}'); saveState(okText, true); })
          .catch(() => {
            saveState('⚠ Brouillon non sauvegardé', false);
            if (!draftWarned) showToast('Cette présentation est trop volumineuse pour la sauvegarde automatique : enregistrez-la en .pptx.');
            draftWarned = true;
          });
      }
    };
    const flush = () => { if (draftTimer) saveDraft(); };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });

    // Records a change, if there is one. Typing is grouped in a single undo step.
    const saveLocal = (typing) => {
      deck.title = $('#oslTitle', root).value.trim() || 'presentation';
      const key = keyOf();
      if (key === lastKey) return;
      const now = Date.now();
      if (typing !== true || now - lastEdit > 800) undoStack.push(lastSnap);
      if (undoStack.length > 100) undoStack.shift();
      lastEdit = typing === true ? now : 0;
      redoStack = [];
      lastSnap = snapshot();
      lastKey = key;
      dirty = true;
      clearTimeout(draftTimer);
      draftTimer = setTimeout(saveDraft, 300);
    };
    const show = (next) => {
      deck = next;
      activeIdx = Math.min(activeIdx, deck.slides.length - 1);
      selectedItemId = null;
      lastSnap = snapshot();
      lastKey = keyOf();
      lastEdit = 0;
      $('#oslTitle', root).value = deck.title;
      $('#oslThemeSel', root).value = deck.theme;
      renderStage();
      renderThumbs();
      hydrateImages();
      saveDraft();
    };
    const travel = (from, to) => {
      saveLocal();
      const next = from.pop();
      if (!next) return;
      to.push(lastSnap);
      dirty = true;
      show(next);
    };
    const undo = () => travel(undoStack, redoStack);
    const redo = () => travel(redoStack, undoStack);

    // window.confirm is asynchronous in the packaged application.
    const canReplace = async () => !dirty || await window.confirm(`La présentation « ${deck.title || 'presentation'} » contient des modifications non enregistrées dans un fichier.\n\nLa remplacer quand même ?`);
    const loadDeck = (next) => {
      saveLocal();
      undoStack.push(lastSnap);
      redoStack = [];
      dirty = false;
      lossesAccepted = false;
      activeIdx = 0;
      show(next);
    };
    function renderThumbs() {
      const box = $('#oslThumbs', root);
      box.innerHTML = '';
      $('#oslCount', root).textContent = `Slides (${deck.slides.length})`;
      $('#oslStatusSlide', root).textContent = `Diapositive ${activeIdx + 1} / ${deck.slides.length}`;

      deck.slides.forEach((sl, i) => {
        const card = document.createElement('div');
        card.className = `thumb-card ${i === activeIdx ? 'active' : ''}`;
        const c = document.createElement('canvas');
        c.width = 240; c.height = 135;
        renderSlideToCanvas(sl, deck.theme, c, deck.font);
        card.appendChild(c);
        const ft = document.createElement('div');
        ft.className = 'thumb-footer';
        ft.innerHTML = `<span>${i + 1}</span><div class="thumb-actions"><button type="button" class="thumb-mini-btn" data-a="dup" title="Dupliquer">⧉</button><button type="button" class="thumb-mini-btn" data-a="del" title="Supprimer">✕</button></div>`;
        card.appendChild(ft);
        card.addEventListener('click', (e) => {
          if (e.target.closest('button')) return;
          activeIdx = i; selectedItemId = null; renderAll();
        });
        ft.querySelector('[data-a="dup"]').addEventListener('click', () => {
          const copy = { id: uid(), notes: sl.notes, items: sl.items.map((x) => ({ ...x, id: uid() })) };
          deck.slides.splice(i + 1, 0, copy);
          activeIdx = i + 1;
          renderAll();
        });
        ft.querySelector('[data-a="del"]').addEventListener('click', () => {
          if (deck.slides.length <= 1) return;
          deck.slides.splice(i, 1);
          activeIdx = Math.min(activeIdx, deck.slides.length - 1);
          selectedItemId = null;
          renderAll();
        });
        box.appendChild(card);
      });
    }

    function renderStage() {
      const stage = $('#oslStage', root);
      const sl = curSlide();
      const t = THEMES[deck.theme] || THEMES.dark;
      stage.style.background = `linear-gradient(135deg, ${t.bg}, ${t.bg2})`;
      stage.style.fontFamily = deck.font ? `'${deck.font.replace(/['\\]/g, '')}', sans-serif` : '';
      stage.innerHTML = '';
      $('#oslNotes', root).value = sl.notes || '';

      sl.items.forEach((it) => {
        const el = document.createElement('div');
        el.className = `osl-item ${it.id === selectedItemId ? 'selected' : ''}`;
        el.style.left = `${it.x * 100}%`;
        el.style.top = `${it.y * 100}%`;
        el.style.width = `${it.w * 100}%`;
        el.style.height = `${it.h * 100}%`;

        if (it.type === 'shape') {
          el.style.background = it.bg || t.accent;
          el.style.borderRadius = `${it.radius ?? 8}px`;
        } else if (it.type === 'image') {
          const img = document.createElement('img');
          img.src = it.src;
          img.style.cssText = 'width:100%;height:100%;object-fit:contain;pointer-events:none;';
          el.appendChild(img);
        } else if (it.type === 'text') {
          const div = document.createElement('div');
          div.className = 'osl-text-content';
          div.style.cssText = `width:100%;height:100%;color:${it.color || t.text};font-size:clamp(10px,${((it.size || 24) / 9.6).toFixed(2)}cqw,72px);font-weight:${it.bold ? 700 : 500};font-style:${it.italic ? 'italic' : 'normal'};text-align:${it.align || 'left'};white-space:pre-wrap;line-height:1.28;outline:none;overflow:hidden;`;
          div.textContent = it.text || '';
          el.appendChild(div);
          el.addEventListener('dblclick', (e) => {
            e.stopPropagation();
            div.contentEditable = 'true';
            div.focus();
            const read = () => { it.text = (div.innerText ?? div.textContent).replace(/\u00a0/g, ' '); saveLocal(true); };
            const finish = () => {
              div.removeEventListener('input', read);
              div.contentEditable = 'false';
              read();
              renderThumbs();
            };
            div.addEventListener('input', read);
            div.addEventListener('blur', finish, { once: true });
          });
        }

        // Dragging on stage
        el.addEventListener('pointerdown', (e) => {
          if (e.target.isContentEditable) return;
          e.stopPropagation();
          // Rebuilding the page here would lose the double-click that edits a text.
          select(it.id, el);
          let moved = false;
          const isResize = e.target.classList.contains('osl-resize-handle');
          const rect = stage.getBoundingClientRect();
          const sx = e.clientX, sy = e.clientY;
          const ox = it.x, oy = it.y, ow = it.w, oh = it.h;
          const onMove = (ev) => {
            moved = true;
            const dx = (ev.clientX - sx) / Math.max(1, rect.width);
            const dy = (ev.clientY - sy) / Math.max(1, rect.height);
            if (isResize) {
              it.w = Math.max(0.06, Math.min(1 - ox, ow + dx));
              it.h = Math.max(0.04, Math.min(1 - oy, oh + dy));
            } else {
              it.x = Math.max(0, Math.min(1 - it.w, ox + dx));
              it.y = Math.max(0, Math.min(1 - it.h, oy + dy));
            }
            el.style.left = `${it.x * 100}%`;
            el.style.top = `${it.y * 100}%`;
            el.style.width = `${it.w * 100}%`;
            el.style.height = `${it.h * 100}%`;
          };
          const onUp = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            if (moved) renderAll();
          };
          window.addEventListener('pointermove', onMove);
          window.addEventListener('pointerup', onUp);
        });

        stage.appendChild(el);
        if (it.id === selectedItemId) select(it.id, el);
      });
    }

    function select(id, el) {
      selectedItemId = id;
      const stage = $('#oslStage', root);
      stage.querySelectorAll('.osl-item.selected').forEach((x) => { if (x !== el) x.classList.remove('selected'); });
      stage.querySelectorAll('.osl-resize-handle').forEach((x) => { if (x.parentElement !== el) x.remove(); });
      el.classList.add('selected');
      if (el.querySelector('.osl-resize-handle')) return;
      const handle = document.createElement('div');
      handle.className = 'osl-resize-handle';
      el.appendChild(handle);
    }

    function renderAll() {
      saveLocal();
      renderStage();
      renderThumbs();
    }

    $('#oslStage', root).addEventListener('pointerdown', () => {
      selectedItemId = null;
      renderStage();
    });
    $('#oslNotes', root).addEventListener('input', (e) => { curSlide().notes = e.target.value; saveLocal(true); });
    $('#oslTitle', root).addEventListener('input', () => saveLocal(true));
    $('#oslUndoBtn', root).addEventListener('click', undo);
    $('#oslRedoBtn', root).addEventListener('click', redo);
    document.addEventListener('keydown', (e) => {
      const view = root.closest('.t365-view');
      if (!root.isConnected || (view && !view.classList.contains('active'))) return;
      if (document.querySelector('.osl-presenter-overlay')) return;
      // A field or a text being edited has its own undo.
      if (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName || '')) return;
      const k = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && !e.altKey && k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
      else if ((e.ctrlKey || e.metaKey) && !e.altKey && k === 'y') { e.preventDefault(); redo(); }
      else if (e.key === 'Delete' && selectedItemId) { e.preventDefault(); $('#oslDelItemBtn', root).click(); }
    });

    const getSelItem = () => curSlide().items.find((x) => x.id === selectedItemId) || null;

    $('#oslAddTextBtn', root).addEventListener('click', () => {
      const t = THEMES[deck.theme] || THEMES.dark;
      const it = { id: uid(), type: 'text', x: 0.14, y: 0.36, w: 0.52, h: 0.16, text: 'Nouvelle zone de texte (double-clic)', size: 24, bold: false, color: t.text, align: 'left' };
      curSlide().items.push(it);
      selectedItemId = it.id;
      renderAll();
    });
    $('#oslAddShapeBtn', root).addEventListener('click', () => {
      const t = THEMES[deck.theme] || THEMES.dark;
      const it = { id: uid(), type: 'shape', x: 0.35, y: 0.35, w: 0.28, h: 0.22, bg: t.accent, radius: 14 };
      curSlide().items.push(it);
      selectedItemId = it.id;
      renderAll();
    });
    $('#oslAddImgBtn', root).addEventListener('click', () => $('#oslImgInput', root).click());
    $('#oslImgInput', root).addEventListener('change', (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => {
        const im = new Image();
        im.onload = () => {
          const it = { id: uid(), type: 'image', x: 0.28, y: 0.22, w: 0.44, h: 0.52, src: reader.result, _img: im };
          curSlide().items.push(it);
          selectedItemId = it.id;
          renderAll();
        };
        im.onerror = () => showToast('Cette image ne peut pas être lue.');
        im.src = reader.result;
      };
      reader.readAsDataURL(f);
      e.target.value = '';
    });

    $('#oslBoldBtn', root).addEventListener('click', () => { const it = getSelItem(); if (it && it.type === 'text') { it.bold = !it.bold; renderAll(); } });
    $('#oslItalicBtn', root).addEventListener('click', () => { const it = getSelItem(); if (it && it.type === 'text') { it.italic = !it.italic; renderAll(); } });
    $('#oslSizeMinus', root).addEventListener('click', () => { const it = getSelItem(); if (it && it.type === 'text') { it.size = Math.max(12, (it.size || 24) - 4); renderAll(); } });
    $('#oslSizePlus', root).addEventListener('click', () => { const it = getSelItem(); if (it && it.type === 'text') { it.size = Math.min(96, (it.size || 24) + 4); renderAll(); } });
    $('#oslColor', root).addEventListener('input', (e) => {
      const it = getSelItem();
      if (!it) return;
      if (it.type === 'text') it.color = e.target.value;
      else if (it.type === 'shape') it.bg = e.target.value;
      saveLocal(true);
      renderAll();
    });
    $$('[data-osl-al]', root).forEach((b) => b.addEventListener('click', () => {
      const it = getSelItem();
      if (it && it.type === 'text') { it.align = b.dataset.oslAl; renderAll(); }
    }));
    $('#oslDupItemBtn', root).addEventListener('click', () => {
      const it = getSelItem();
      if (!it) return;
      const copy = { ...it, id: uid(), x: Math.min(0.85, it.x + 0.03), y: Math.min(0.85, it.y + 0.03) };
      curSlide().items.push(copy);
      selectedItemId = copy.id;
      renderAll();
    });
    $('#oslDelItemBtn', root).addEventListener('click', () => {
      if (!selectedItemId) return;
      curSlide().items = curSlide().items.filter((x) => x.id !== selectedItemId);
      selectedItemId = null;
      renderAll();
    });

    const applyTheme = (key) => {
      if (!THEMES[key]) return;
      const oldT = THEMES[deck.theme] || THEMES.dark;
      const newT = THEMES[key];
      deck.theme = key;
      $('#oslThemeSel', root).value = key;
      deck.slides.forEach((sl) => sl.items.forEach((it) => {
        if (it.type === 'text') {
          if (it.color === oldT.text) it.color = newT.text;
          else if (it.color === oldT.muted) it.color = newT.muted;
          else if (it.color === oldT.accent) it.color = newT.accent;
        } else if (it.type === 'shape') {
          if (it.bg === oldT.accent) it.bg = newT.accent;
          else if (it.bg === oldT.bg2) it.bg = newT.bg2;
        }
      }));
      renderAll();
    };
    $('#oslThemeSel', root).addEventListener('change', (e) => applyTheme(e.target.value));
    $('#oslAddSlideBtn', root).addEventListener('click', () => {
      deck.slides.push(makeSlide('content', deck.theme));
      activeIdx = deck.slides.length - 1;
      selectedItemId = null;
      renderAll();
    });

    // Fullscreen Slideshow Presenter Mode!
    function launchPresenter() {
      let idx = activeIdx;
      const overlay = document.createElement('div');
      overlay.className = 'osl-presenter-overlay';
      const canvas = document.createElement('canvas');
      canvas.width = 1920; canvas.height = 1080;
      canvas.style.cssText = 'max-width:100vw;max-height:92vh;aspect-ratio:16/9;box-shadow:0 24px 80px rgba(0,0,0,0.65);border-radius:8px;';
      const hud = document.createElement('div');
      hud.style.cssText = 'position:fixed;bottom:16px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:12px;background:rgba(15,23,42,0.86);color:#fff;padding:8px 16px;border-radius:999px;font-size:0.85rem;border:1px solid rgba(255,255,255,0.18);';
      hud.innerHTML = `<button type="button" class="btn btn-sm" id="prPrev">◀</button><span id="prNum" style="font-family:var(--font-mono);"></span><button type="button" class="btn btn-sm" id="prNext">▶</button><button type="button" class="btn btn-sm btn-danger" id="prExit">✕ Quitter</button>`;
      overlay.append(canvas, hud);
      document.body.appendChild(overlay);

      const draw = () => {
        renderSlideToCanvas(deck.slides[idx], deck.theme, canvas, deck.font);
        hud.querySelector('#prNum').textContent = `${idx + 1} / ${deck.slides.length}`;
      };
      const close = () => { window.removeEventListener('keydown', onKey); overlay.remove(); };
      const next = () => { if (idx < deck.slides.length - 1) { idx++; draw(); } };
      const prev = () => { if (idx > 0) { idx--; draw(); } };
      const onKey = (e) => {
        if (e.key === 'Escape') close();
        else if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'Enter') { e.preventDefault(); next(); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); prev(); }
      };
      hud.querySelector('#prPrev').addEventListener('click', prev);
      hud.querySelector('#prNext').addEventListener('click', next);
      hud.querySelector('#prExit').addEventListener('click', close);
      window.addEventListener('keydown', onKey);
      draw();
    }
    $('#oslPresentBtn', root).addEventListener('click', launchPresenter);

    // Exports: .pptx / PDF 16:9 / PNG .zip
    const exportAs = async (fmt) => {
      const base = (deck.title || 'presentation').replace(/[^\w\-À-ÿ ]+/g, '_');
      // false: cancelled or failed, and already reported to the user.
      const save = async (blob, name, count, msg) => {
        const ok = await downloadBlob(blob, name);
        if (ok === false) return false;
        incrementProcessed(count);
        if (ok === undefined) showToast(msg);
        return true;
      };
      await imagesReady;
      if (fmt === 'pptx') {
        const losses = deck.losses || [];
        if (losses.length && !lossesAccepted) {
          if (!await window.confirm(`Le fichier d’origine contient des éléments que Toolityy ne sait pas enregistrer :\n\n• ${losses.join('\n• ')}\n\nIls seront absents du fichier enregistré. Choisissez un autre nom que celui du fichier d’origine pour le garder intact.\n\nContinuer ?`)) return false;
          lossesAccepted = true;
        }
        const key = lastKey;
        const { blob, missing } = await exportRealPptx(deck);
        const copy = losses.length && deck.title === deck.openedTitle ? ' (copie)' : '';
        if (!await save(blob, `${base}${copy}.pptx`, 1, 'Présentation PowerPoint (.pptx) téléchargée !')) return false;
        if (key === lastKey) dirty = false;
        saveDraft();
        if (missing) showToast(`Présentation enregistrée, mais ${missing} image(s) illisible(s) n’ont pas pu être incluses.`);
        return true;
      }
      if (fmt === 'pdf') {
        if (!window.PDFLib) { showToast('Module PDF en cours de chargement…'); return false; }
        const doc = await window.PDFLib.PDFDocument.create();
        const c = document.createElement('canvas');
        c.width = 1600; c.height = 900;
        for (const sl of deck.slides) {
          renderSlideToCanvas(sl, deck.theme, c, deck.font);
          const emb = await doc.embedPng(c.toDataURL('image/png'));
          const p = doc.addPage([960, 540]);
          p.drawImage(emb, { x: 0, y: 0, width: 960, height: 540 });
        }
        return save(new Blob([await doc.save()], { type: 'application/pdf' }), `${base}.pdf`, 1, 'Présentation PDF 16:9 téléchargée !');
      }
      if (!window.JSZip) { showToast('Module ZIP en cours de chargement…'); return false; }
      const zip = new window.JSZip();
      const c = document.createElement('canvas');
      c.width = 1600; c.height = 900;
      for (let i = 0; i < deck.slides.length; i++) {
        renderSlideToCanvas(deck.slides[i], deck.theme, c, deck.font);
        zip.file(`slide-${i + 1}.png`, await new Promise((res) => c.toBlob(res, 'image/png')));
      }
      return save(await zip.generateAsync({ type: 'blob' }), `${base}-slides.zip`, deck.slides.length, 'Images PNG des slides téléchargées (.zip) !');
    };
    const doExport = (fmt) => exportAs(fmt).catch((err) => {
      console.error(err);
      showToast('Erreur lors de l’export : ' + String((err && err.message) || err));
      return false;
    });
    $('#oslExportPptxBtn', root).addEventListener('click', () => doExport('pptx'));
    $('#oslExportPdfBtn', root).addEventListener('click', () => doExport('pdf'));

    // Menus
    const closeMenus = () => $$('#oslMenuBar .gdoc-menu.open', root).forEach((m) => m.classList.remove('open'));
    $$('#oslMenuBar .gdoc-menu-trigger', root).forEach((tr) => tr.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const m = tr.closest('.gdoc-menu');
      const was = m.classList.contains('open');
      closeMenus();
      if (!was) m.classList.add('open');
    }));
    document.addEventListener('click', closeMenus);
    $$('[data-osl-add]', root).forEach((b) => b.addEventListener('click', () => {
      closeMenus();
      deck.slides.push(makeSlide(b.dataset.oslAdd, deck.theme));
      activeIdx = deck.slides.length - 1;
      selectedItemId = null;
      renderAll();
    }));
    $$('[data-osl-deck]', root).forEach((b) => b.addEventListener('click', async () => {
      closeMenus();
      if (!await canReplace()) return;
      const tpl = makeDeckTemplate(b.dataset.oslDeck);
      loadDeck({ title: tpl.title, theme: tpl.theme, slides: tpl.slides });
      showToast('Modèle de présentation chargé !');
    }));
    $$('[data-osl-theme]', root).forEach((b) => b.addEventListener('click', () => { closeMenus(); applyTheme(b.dataset.oslTheme); }));
    $$('[data-osl-exp]', root).forEach((b) => b.addEventListener('click', () => { closeMenus(); doExport(b.dataset.oslExp); }));

    renderStage();
    renderThumbs();
    hydrateImages();
    const ready = Promise.resolve(pendingDraft).then((d) => {
      if (!isDraft(d)) return;
      const { dirty: wasDirty, ...rest } = d;
      show(rest);
      dirty = wasDirty !== false;
    }).catch(() => {});

    const openPptx = async (bytes, name) => {
      await ready;
      if (!await canReplace()) return null;
      const title = name.replace(/\.[^.]+$/, '');
      try {
        const res = await readRealPptx(bytes);
        loadDeck({ title, openedTitle: title, losses: res.warnings, ...res.deck });
        showToast(`Diaporama « ${title} » ouvert (${res.deck.slides.length} pages)${res.warnings.length ? `. Non pris en charge et perdus à l’enregistrement : ${res.warnings.join(', ')}.` : ' !'}`);
        return res;
      } catch (err) {
        console.error(err);
        showToast('Impossible d’ouvrir cette présentation : ' + String((err && err.message) || err));
        return null;
      }
    };

    return {
      openPptx, loadDeck, canReplace, flush, undo, redo, ready,
      isDirty: () => dirty,
      savePptx: () => doExport('pptx'),
      getFont: () => deck.font || '',
      setFont: (font) => { deck.font = font; renderAll(); }
    };
  };
  // Used by the tests.
  window.t365PptxIo = { exportRealPptx, readRealPptx };
})();
