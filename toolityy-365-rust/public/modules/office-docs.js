/* Toolityy Docs — Traitement de texte complet façon Google Docs / Microsoft Word
 * 100 % local, zéro cloud, zéro IA, export vrai .DOCX (OOXML via JSZip), PDF/Impression, HTML, Markdown, TXT.
 */
(() => {
  'use strict';

  const AUTOSAVE_KEY = 'toolityy_office_docs_v1';
  const DRAFT_STORE_KEY = 'docs_draft';
  const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[m]));
  const TEMPLATES = {
    blank: {
      name: 'document-sans-titre',
      html: '<h1>Nouveau document</h1><p>Commencez à rédiger votre texte ici… Utilisez la barre d’outils façon Google Docs ci-dessus pour ajouter des titres, tableaux, images, listes à cocher et exporter en <strong>Word (.docx)</strong> ou <strong>PDF</strong>.</p>'
    },
    letter: {
      name: 'lettre-officielle',
      html: `<p><strong>Prénom NOM</strong><br>12 Rue de la Liberté, 75001 Paris<br>contact@exemple.com • 06 00 00 00 00</p>
        <p style="text-align:right;">À l’attention de <strong>Direction / Destinataire</strong><br>Société Exemple<br>Le ${new Date().toLocaleDateString('fr-FR')}</p>
        <h2>Objet : Demande / Candidature officielle</h2>
        <p>Madame, Monsieur,</p>
        <p>Je me permets de vous adresser ce courrier afin de vous présenter ma demande. Ce modèle est entièrement personnalisable : vous pouvez ajuster la mise en forme, insérer votre signature en image et exporter directement au format Word (.docx) ou PDF imprimable.</p>
        <p>Je reste à votre entière disposition pour tout complément d’information et vous prie d’agréer, Madame, Monsieur, l’expression de mes salutations distinguées.</p>
        <p style="text-align:right;"><strong>Prénom NOM</strong></p>`
    },
    report: {
      name: 'rapport-professionnel',
      html: `<h1>Rapport de Projet — Synthèse 2026</h1>
        <p><em>Auteur : Votre Nom • Date : ${new Date().toLocaleDateString('fr-FR')}</em></p>
        <hr>
        <h2>1. Résumé exécutif</h2>
        <p>Ce document présente les objectifs principaux, les résultats mesurés et le plan d’action pour le trimestre à venir.</p>
        <h2>2. Indicateurs clés</h2>
        <table style="width:100%;border-collapse:collapse;margin:12px 0;">
          <thead><tr style="background:#1d4ed8;color:#ffffff;"><th style="border:1px solid #cbd5e1;padding:8px;text-align:left;">Indicateur</th><th style="border:1px solid #cbd5e1;padding:8px;text-align:left;">Objectif</th><th style="border:1px solid #cbd5e1;padding:8px;text-align:left;">Réalisé</th></tr></thead>
          <tbody>
            <tr><td style="border:1px solid #cbd5e1;padding:8px;">Satisfaction client</td><td style="border:1px solid #cbd5e1;padding:8px;">95 %</td><td style="border:1px solid #cbd5e1;padding:8px;">98 %</td></tr>
            <tr><td style="border:1px solid #cbd5e1;padding:8px;">Délai de livraison</td><td style="border:1px solid #cbd5e1;padding:8px;">48 h</td><td style="border:1px solid #cbd5e1;padding:8px;">24 h</td></tr>
          </tbody>
        </table>
        <h2>3. Prochaines étapes</h2>
        <ul><li>Valider le budget final avec l’équipe</li><li>Déployer la nouvelle version produit</li><li>Organiser le bilan mensuel</li></ul>`
    },
    meeting: {
      name: 'compte-rendu-reunion',
      html: `<h1>Compte-rendu de réunion</h1>
        <p><strong>Date :</strong> ${new Date().toLocaleDateString('fr-FR')} &nbsp;|&nbsp; <strong>Participants :</strong> Alice, Karim, Sophie</p>
        <h2>Ordre du jour</h2>
        <ol><li>Point d’avancement hebdomadaire</li><li>Validation du planning</li><li>Actions à mener</li></ol>
        <h2>Décisions &amp; Actions</h2>
        <ul><li>☐ Finaliser la maquette (Responsable : Alice)</li><li>☐ Préparer le devis client (Responsable : Karim)</li><li>☑ Mettre à jour le dossier partagé (Terminé)</li></ul>`
    },
    contract: {
      name: 'contrat-prestation',
      html: `<h1 style="text-align:center;">CONTRAT DE PRESTATION DE SERVICES</h1>
        <p><strong>Entre les soussignés :</strong></p>
        <p><strong>Le Prestataire :</strong> [Nom / Société], domicilié à [Adresse].</p>
        <p><strong>Le Client :</strong> [Nom / Société], domicilié à [Adresse].</p>
        <h2>Article 1 — Objet</h2>
        <p>Le présent contrat définit les conditions dans lesquelles le Prestataire s’engage à réaliser la mission décrite ci-après pour le compte du Client.</p>
        <h2>Article 2 — Rémunération &amp; Délais</h2>
        <p>Le montant forfaitaire convenu est fixé à <strong>[Montant €]</strong>, payable selon l’échéancier validé entre les parties.</p>
        <h2>Article 3 — Signatures</h2>
        <table style="width:100%;border-collapse:collapse;margin-top:16px;">
          <tr><td style="border:1px solid #cbd5e1;padding:18px;width:50%;"><strong>Pour le Prestataire :</strong><br><br>Date et signature :</td><td style="border:1px solid #cbd5e1;padding:18px;width:50%;"><strong>Pour le Client :</strong><br><br>Date et signature :</td></tr>
        </table>`
    }
  };

  // Control characters and lone surrogates make Word refuse the whole file.
  const escXml = (s) => String(s ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff]/g, (m) => (m.length === 2 ? m : ''))
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  // ---------------------------------------------------------------------------
  // CSS values -> Word values
  // ---------------------------------------------------------------------------
  const NAMED_COLORS = { black: '000000', white: 'FFFFFF', red: 'FF0000', green: '008000', blue: '0000FF', yellow: 'FFFF00', gray: '808080', grey: '808080', orange: 'FFA500', purple: '800080', navy: '000080', maroon: '800000', teal: '008080', silver: 'C0C0C0', cyan: '00FFFF', magenta: 'FF00FF' };
  const cssHex = (v) => {
    const s = String(v || '').trim().toLowerCase();
    let m = s.match(/^#([0-9a-f]{3,8})$/);
    if (m) return (m[1].length < 6 ? Array.from(m[1].slice(0, 3)).map((c) => c + c).join('') : m[1].slice(0, 6)).toUpperCase();
    m = s.match(/^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:[\s,/]+([\d.]+))?/);
    if (m) return m[4] !== undefined && parseFloat(m[4]) === 0 ? null : [m[1], m[2], m[3]].map((n) => Math.min(255, Number(n)).toString(16).padStart(2, '0')).join('').toUpperCase();
    return NAMED_COLORS[s] || null;
  };
  const FONT_TAG_SIZES = { 1: 8, 2: 10, 3: 12, 4: 14, 5: 18, 6: 24, 7: 32 };
  const cssPt = (v, parentPt) => {
    const m = String(v || '').trim().match(/^([\d.]+)\s*(pt|px|em|rem|%)$/i);
    if (!m) return null;
    const n = parseFloat(m[1]);
    const pt = { pt: n, px: n * 0.75, em: n * parentPt, rem: n * 12, '%': (n / 100) * parentPt }[m[2].toLowerCase()];
    return pt > 0 ? Math.round(pt * 2) / 2 : null;
  };
  const twips = (v) => { const pt = cssPt(v, 11); return pt ? Math.round(pt * 20) : 0; };
  const firstFont = (v) => String(v || '').split(',')[0].replace(/['"]/g, '').trim();

  const BLOCK_SEL = 'p,div,h1,h2,h3,h4,h5,h6,ul,ol,li,table,blockquote,hr,pre,section,article,header,footer,main,aside,figure,address,center,dl,dt,dd';
  const PAGE_BREAK_HTML = '<div style="page-break-after:always;border-top:2px dashed #94a3b8;margin:20px 0;"></div>';
  const CONTENT_TWIPS = 9638; // A4 minus 20 mm margins
  const CONTENT_PX = 642;
  const LINE_SPACING = { 1.35: 276, 1.6: 360, 2: 480 };
  const OL_FORMATS = { 1: 'decimal', a: 'lowerLetter', A: 'upperLetter', i: 'lowerRoman', I: 'upperRoman' };

  // Width and height written in the header of a PNG, GIF or JPEG.
  function imageSize(b) {
    if (b[0] === 0x89) return [(b[18] << 8) | b[19], (b[22] << 8) | b[23]];
    if (b[0] === 0x47) return [b[6] | (b[7] << 8), b[8] | (b[9] << 8)];
    if (b[0] === 0xff) {
      for (let i = 2; i + 9 < b.length;) {
        if (b[i] !== 0xff) return null;
        const k = b[i + 1];
        if (k >= 0xc0 && k <= 0xcf && k !== 0xc4 && k !== 0xc8 && k !== 0xcc) return [(b[i + 7] << 8) | b[i + 8], (b[i + 5] << 8) | b[i + 6]];
        i += 2 + ((b[i + 2] << 8) | b[i + 3]);
      }
    }
    return null;
  }

  // Bytes of an image Word can show; other formats are redrawn as PNG.
  async function imageForWord(img) {
    const m = String(img.getAttribute('src') || '').match(/^data:image\/(png|jpe?g|gif|bmp);base64,([\s\S]+)$/i);
    let b64 = m && m[2], ext = m && m[1].toLowerCase().replace('jpeg', 'jpg');
    if (!m) {
      try {
        if (!img.complete && img.decode) await img.decode();
        const c = document.createElement('canvas');
        c.width = img.naturalWidth; c.height = img.naturalHeight;
        if (!c.width || !c.height) return null;
        c.getContext('2d').drawImage(img, 0, 0);
        b64 = c.toDataURL('image/png').split(',')[1];
        ext = 'png';
      } catch { return null; }
    }
    if (!b64) return null;
    let head = [];
    try { head = Uint8Array.from(atob(b64.slice(0, 400000).replace(/\s/g, '').slice(0, 399996)), (c) => c.charCodeAt(0)); } catch { return null; }
    const natural = imageSize(head) || [img.naturalWidth || 320, img.naturalHeight || 240];
    const dim = (name) => {
      const s = (img.style && img.style[name]) || '';
      if (/%$/.test(s)) return name === 'width' ? (parseFloat(s) / 100) * CONTENT_PX : 0;
      return (cssPt(s, 11) || 0) / 0.75 || parseFloat(img.getAttribute(name)) || 0;
    };
    let w = dim('width'), h = dim('height');
    if (w && !h) h = (w * natural[1]) / natural[0];
    else if (h && !w) w = (h * natural[0]) / natural[1];
    else if (!w) [w, h] = natural;
    if (w > CONTENT_PX) { h *= CONTENT_PX / w; w = CONTENT_PX; }
    return { b64, ext, cx: Math.max(1, Math.round(w * 9525)), cy: Math.max(1, Math.round(h * 9525)) };
  }

  // Convert editor DOM into real Microsoft Word OOXML (.docx) using JSZip!
  // Returns the file and the number of images that could not be included.
  async function exportRealDocx(title, editorEl, opts = {}) {
    if (!window.JSZip) throw new Error('JSZip missing');
    const zip = new window.JSZip();
    const rels = [];
    const nums = []; // one entry per list, so that each one restarts at 1
    const images = new Map();
    let missing = 0;
    for (const img of editorEl.querySelectorAll('img')) {
      const data = await imageForWord(img);
      if (!data) { missing++; continue; }
      const n = images.size + 1;
      zip.file(`word/media/image${n}.${data.ext}`, data.b64, { base64: true });
      rels.push(`<Relationship Id="img${n}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${n}.${data.ext}"/>`);
      images.set(img, { ...data, n });
    }

    const styled = (node, fmt) => {
      const f = { ...fmt };
      const tag = node.tagName.toUpperCase();
      const st = node.style || {};
      if (tag === 'B' || tag === 'STRONG' || tag === 'TH') f.bold = true;
      if (tag === 'I' || tag === 'EM') f.italic = true;
      if (tag === 'U') f.underline = true;
      if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') f.strike = true;
      if (tag === 'SUP') f.vert = 'superscript';
      if (tag === 'SUB') f.vert = 'subscript';
      if (tag === 'MARK') f.bg = 'FFFF00';
      if (tag === 'FONT') {
        f.color = cssHex(node.getAttribute('color')) || f.color;
        f.size = FONT_TAG_SIZES[node.getAttribute('size')] || f.size;
        f.font = firstFont(node.getAttribute('face')) || f.font;
      }
      if (st.fontWeight) f.bold = st.fontWeight === 'bold' || parseInt(st.fontWeight, 10) >= 600;
      if (st.fontStyle) f.italic = st.fontStyle !== 'normal';
      const deco = `${st.textDecoration || ''} ${st.textDecorationLine || ''}`;
      if (/underline/.test(deco)) f.underline = true;
      if (/line-through/.test(deco)) f.strike = true;
      if (st.color) f.color = cssHex(st.color) || f.color;
      if (st.fontSize) f.size = cssPt(st.fontSize, f.size || 11) || f.size;
      if (st.fontFamily) f.font = firstFont(st.fontFamily) || f.font;
      if (st.verticalAlign === 'super') f.vert = 'superscript';
      if (st.verticalAlign === 'sub') f.vert = 'subscript';
      // The background of a block belongs to the block, not to its text.
      if (!node.matches(BLOCK_SEL) && !/^(TD|TH|TR|TBODY|THEAD)$/.test(tag)) f.bg = cssHex(st.backgroundColor) || f.bg;
      if (tag === 'A') {
        const href = node.getAttribute('href') || '';
        if (/^(https?:|mailto:|tel:)/i.test(href)) f.link = href;
      }
      return f;
    };

    // The order of these elements is imposed by the format.
    const rPr = (f) => {
      const p = [];
      if (f.font) p.push(`<w:rFonts w:ascii="${escXml(f.font)}" w:hAnsi="${escXml(f.font)}" w:cs="${escXml(f.font)}"/>`);
      if (f.bold !== undefined) p.push(f.bold ? '<w:b/>' : '<w:b w:val="0"/>');
      if (f.italic !== undefined) p.push(f.italic ? '<w:i/>' : '<w:i w:val="0"/>');
      if (f.strike) p.push('<w:strike/>');
      if (f.color || f.link) p.push(`<w:color w:val="${f.color || '0563C1'}"/>`);
      if (f.size) p.push(`<w:sz w:val="${Math.round(f.size * 2)}"/><w:szCs w:val="${Math.round(f.size * 2)}"/>`);
      if (f.underline || f.link) p.push('<w:u w:val="single"/>');
      if (f.bg) p.push(`<w:shd w:val="clear" w:color="auto" w:fill="${f.bg}"/>`);
      if (f.vert) p.push(`<w:vertAlign w:val="${f.vert}"/>`);
      return p.length ? `<w:rPr>${p.join('')}</w:rPr>` : '';
    };
    const withLink = (xml, f) => {
      if (!f.link) return xml;
      const id = `lnk${rels.length + 1}`;
      rels.push(`<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${escXml(f.link)}" TargetMode="External"/>`);
      return `<w:hyperlink r:id="${id}">${xml}</w:hyperlink>`;
    };
    const BR = '<w:r><w:br/></w:r>';

    // Turns the content of an element into paragraphs and tables pushed in out.
    const walkBlocks = (container, fmt, env, out) => {
      let runs = [];
      let atStart = true; // or after a space: HTML shows only one
      const paragraph = (force) => {
        if (runs[runs.length - 1] === BR) runs.pop(); // a last <br> shows nothing
        else if (!runs.length && !force) return;
        const p = [];
        if (env.style) p.push(`<w:pStyle w:val="${env.style}"/>`);
        const numbered = env.num && !env.num.used;
        if (numbered) p.push(`<w:numPr><w:ilvl w:val="${env.num.lvl}"/><w:numId w:val="${env.num.id}"/></w:numPr>`);
        if (env.shd) p.push(`<w:shd w:val="clear" w:color="auto" w:fill="${env.shd}"/>`);
        if (env.compact) p.push('<w:spacing w:after="0"/>');
        const ind = env.num ? (numbered ? 0 : 720 * (env.num.lvl + 1)) : env.ind;
        if (ind) p.push(`<w:ind w:left="${ind}"/>`);
        if (env.jc) p.push(`<w:jc w:val="${env.jc}"/>`);
        out.push(`<w:p>${p.length ? `<w:pPr>${p.join('')}</w:pPr>` : ''}${runs.join('')}</w:p>`);
        runs = [];
        atStart = true;
        if (env.num) env.num.used = true;
      };

      const inline = (node, f) => {
        if (node.nodeType === 3) {
          let txt = (node.nodeValue || '').replace(/[ \t\r\n\f]+/g, ' ');
          if (atStart) txt = txt.replace(/^ /, '');
          if (!txt) return;
          atStart = txt.endsWith(' ');
          runs.push(withLink(`<w:r>${rPr(f)}<w:t xml:space="preserve">${escXml(txt)}</w:t></w:r>`, f));
          return;
        }
        if (node.nodeType !== 1) return;
        const tag = node.tagName.toUpperCase();
        if (/^(SCRIPT|STYLE|TEMPLATE)$/.test(tag)) return;
        if (tag === 'BR') { runs.push(BR); atStart = true; return; }
        if (tag === 'IMG') {
          const im = images.get(node);
          if (!im) {
            runs.push(`<w:r><w:t xml:space="preserve">[Image non incluse${node.alt ? ` : ${escXml(node.alt)}` : ''}]</w:t></w:r>`);
          } else {
            const alt = escXml(node.alt || `Image ${im.n}`);
            runs.push(withLink(`<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${im.cx}" cy="${im.cy}"/><wp:docPr id="${im.n}" name="Image ${im.n}" descr="${alt}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${im.n}" name="Image ${im.n}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="img${im.n}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${im.cx}" cy="${im.cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`, f));
          }
          atStart = false;
          return;
        }
        if (node.matches(BLOCK_SEL) || node.querySelector(BLOCK_SEL)) {
          paragraph(false);
          block(node, f);
          return;
        }
        const next = styled(node, f);
        for (const ch of node.childNodes) inline(ch, next);
      };

      const list = (el, f, lvl) => {
        if (env.num && !env.num.used) paragraph(true);
        const ordered = el.tagName.toUpperCase() === 'OL';
        nums.push({ fmt: ordered ? OL_FORMATS[el.getAttribute('type')] || 'decimal' : 'bullet', start: ordered ? parseInt(el.getAttribute('start'), 10) || 1 : 1 });
        const id = nums.length;
        const lf = styled(el, f);
        for (const li of el.children) {
          const tag = li.tagName.toUpperCase();
          if (tag === 'UL' || tag === 'OL') { list(li, lf, Math.min(8, lvl + 1)); continue; }
          walkBlocks(li, styled(li, lf), { ...env, style: null, num: { id, lvl, used: /list-style[^;]*none/.test(li.getAttribute('style') || '') }, lvl }, out);
        }
      };

      const table = (el, f) => {
        const rows = Array.from(el.rows || el.querySelectorAll('tr'));
        const grid = []; // cells still open from the rows above, by column
        const lines = [];
        let cols = 0;
        for (const tr of rows) {
          const line = [];
          let c = 0;
          const spans = () => { while (grid[c] && grid[c].left > 0) { const g = grid[c]; g.left--; line.push({ cont: true, span: g.span, at: c }); c += g.span; } };
          for (const td of tr.cells || tr.children) {
            spans();
            const span = Math.max(1, Math.min(60, parseInt(td.getAttribute('colspan'), 10) || 1));
            const down = Math.max(1, parseInt(td.getAttribute('rowspan'), 10) || 1);
            line.push({ td, tr, span, at: c, open: down > 1 });
            for (let k = 0; k < span; k++) grid[c + k] = { left: k ? 0 : down - 1, span };
            c += span;
          }
          spans();
          cols = Math.max(cols, c);
          lines.push(line);
        }
        if (!cols) return;
        const widths = Array(cols).fill(0);
        for (const line of lines) for (const x of line) {
          const m = x.td && x.span === 1 && String(x.td.style.width || x.td.getAttribute('width') || '').match(/^([\d.]+)%$/);
          if (m && !widths[x.at]) widths[x.at] = (parseFloat(m[1]) / 100) * CONTENT_TWIPS;
        }
        const free = widths.filter((w) => !w).length;
        const left = Math.max(0, CONTENT_TWIPS - widths.reduce((a, b) => a + b, 0));
        const grid2 = widths.map((w) => Math.max(200, Math.round(w || left / free)));
        const bordered = el.hasAttribute('border') || Array.from(el.querySelectorAll('td,th')).some((td) => /border(-(top|left|right|bottom))?\s*:(?!\s*(none|0))/.test(td.getAttribute('style') || ''));
        const side = (n) => `<w:${n} w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>`;
        const borders = bordered ? `<w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(side).join('')}</w:tblBorders>` : '';
        const body = lines.filter((l) => l.length).map((line) => `<w:tr>${line.map((x) => {
          const w = grid2.slice(x.at, x.at + x.span).reduce((a, b) => a + b, 0);
          const span = x.span > 1 ? `<w:gridSpan w:val="${x.span}"/>` : '';
          if (x.cont) return `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${span}<w:vMerge/></w:tcPr><w:p/></w:tc>`;
          const bg = cssHex(x.td.style.backgroundColor) || cssHex(x.tr.style.backgroundColor);
          const cellOut = [];
          walkBlocks(x.td, styled(x.td, styled(x.tr, f)), { jc: alignOf(x.td), compact: true, lvl: -1 }, cellOut);
          if (!cellOut.length || cellOut[cellOut.length - 1].startsWith('<w:tbl>')) cellOut.push('<w:p/>');
          return `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${span}${x.open ? '<w:vMerge w:val="restart"/>' : ''}${bg ? `<w:shd w:val="clear" w:color="auto" w:fill="${bg}"/>` : ''}</w:tcPr>${cellOut.join('')}</w:tc>`;
        }).join('')}</w:tr>`).join('');
        // Two tables in a row would be merged by Word.
        if (out.length && out[out.length - 1].startsWith('<w:tbl>')) out.push('<w:p/>');
        out.push(`<w:tbl><w:tblPr><w:tblW w:w="${grid2.reduce((a, b) => a + b, 0)}" w:type="dxa"/>${borders}<w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${grid2.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>${body}</w:tbl>`);
      };

      const pageBreak = () => out.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');

      const block = (el, f) => {
        const tag = el.tagName.toUpperCase();
        const css = el.getAttribute('style') || '';
        if (/break-before\s*:\s*(always|page)/.test(css)) pageBreak();
        if (tag === 'TABLE') table(el, styled(el, f));
        else if (tag === 'UL' || tag === 'OL') list(el, f, env.lvl === undefined ? 0 : Math.min(8, env.lvl + 1));
        else if (tag === 'HR') out.push('<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="CBD5E1"/></w:pBdr></w:pPr></w:p>');
        else {
          const empty = !el.textContent.trim() && !el.querySelector('img,table,hr,br');
          const breaks = /break-after\s*:\s*(always|page)/.test(css);
          if (!(empty && breaks)) {
            const next = { ...env, jc: alignOf(el) || env.jc, ind: (env.ind || 0) + twips(el.style && el.style.marginLeft) || undefined };
            if (/^H[1-6]$/.test(tag)) next.style = `Heading${tag[1]}`;
            if (tag === 'BLOCKQUOTE') next.style = 'Quote';
            const own = cssHex(el.style && el.style.backgroundColor);
            if (own) next.shd = own;
            const before = out.length;
            walkBlocks(el, styled(el, f), next, out);
            // An empty paragraph is a blank line that the user wants to keep.
            if (out.length === before && tag === 'P' && !(env.num && !env.num.used)) out.push('<w:p/>');
          }
          if (breaks) pageBreak();
        }
      };

      for (const ch of container.childNodes) inline(ch, fmt);
      if (runs.length || (container.tagName === 'LI' && env.num && !env.num.used)) paragraph(true);
    };
    const alignOf = (el) => ({ center: 'center', right: 'right', end: 'right', justify: 'both', left: 'left' }[(el.style && el.style.textAlign) || (el.getAttribute('align') || '').toLowerCase()] || (el.tagName === 'CENTER' ? 'center' : undefined));

    const body = [];
    walkBlocks(editorEl, {}, {}, body);
    if (!body.length || body[body.length - 1].startsWith('<w:tbl>')) body.push('<w:p/>');

    const font = escXml(opts.font || 'Calibri');
    const heading = (n, size, color) => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="80"/><w:outlineLvl w:val="${n - 1}"/></w:pPr><w:rPr><w:b/><w:color w:val="${color}"/><w:sz w:val="${size * 2}"/><w:szCs w:val="${size * 2}"/></w:rPr></w:style>`;
    const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
    const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
    const styles = `${HEAD}<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:cs="${font}"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="fr-FR"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="${LINE_SPACING[opts.lineHeight] || 276}" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>${heading(1, 20, '0F172A')}${heading(2, 15, '1E3A8A')}${heading(3, 13, '334155')}${heading(4, 12, '334155')}${heading(5, 11, '334155')}${heading(6, 11, '475569')}<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:pBdr><w:left w:val="single" w:sz="24" w:space="8" w:color="2563EB"/></w:pBdr><w:ind w:left="360"/></w:pPr><w:rPr><w:color w:val="475569"/></w:rPr></w:style></w:styles>`;
    const formats = Array.from(new Set(nums.map((n) => n.fmt)));
    const bullets = ['•', '◦', '▪'];
    const numbering = `${HEAD}<w:numbering ${NS}>${formats.map((fmt, i) => `<w:abstractNum w:abstractNumId="${i}"><w:multiLevelType w:val="hybridMultilevel"/>${Array.from({ length: 9 }, (_, l) => `<w:lvl w:ilvl="${l}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${fmt === 'bullet' ? bullets[l % 3] : `%${l + 1}.`}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (l + 1)}" w:hanging="360"/></w:pPr></w:lvl>`).join('')}</w:abstractNum>`).join('')}${nums.map((n, i) => `<w:num w:numId="${i + 1}"><w:abstractNumId w:val="${formats.indexOf(n.fmt)}"/>${n.fmt === 'bullet' ? '' : Array.from({ length: 9 }, (_, l) => `<w:lvlOverride w:ilvl="${l}"><w:startOverride w:val="${n.start}"/></w:lvlOverride>`).join('')}</w:num>`).join('')}</w:numbering>`;

    const part = (name, type) => `<Override PartName="/word/${name}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${type}+xml"/>`;
    const rel = (id, type) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${type}.xml"/>`;
    const RELS = 'xmlns="http://schemas.openxmlformats.org/package/2006/relationships"';
    zip.file('[Content_Types].xml', `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/><Default Extension="gif" ContentType="image/gif"/><Default Extension="bmp" ContentType="image/bmp"/>${part('document', 'document.main')}${part('styles', 'styles')}${part('numbering', 'numbering')}</Types>`);
    zip.file('_rels/.rels', `${HEAD}<Relationships ${RELS}><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`);
    zip.file('word/document.xml', `${HEAD}<w:document ${NS} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>${body.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`);
    zip.file('word/styles.xml', styles);
    zip.file('word/numbering.xml', numbering);
    zip.file('word/_rels/document.xml.rels', `${HEAD}<Relationships ${RELS}>${rel('sty', 'styles')}${rel('num', 'numbering')}${rels.join('')}</Relationships>`);
    const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
    return { blob, missing };
  }

  // ---------------------------------------------------------------------------
  // .docx -> HTML of the editor. Everything the editor cannot hold is listed in
  // `warnings`, because it will be absent from the file saved afterwards.
  // ---------------------------------------------------------------------------
  const HIGHLIGHTS = { yellow: 'FFFF00', green: '00FF00', cyan: '00FFFF', magenta: 'FF00FF', blue: '0000FF', red: 'FF0000', darkBlue: '000080', darkCyan: '008080', darkGreen: '008000', darkMagenta: '800080', darkRed: '800000', darkYellow: '808000', darkGray: '808080', lightGray: 'C0C0C0', black: '000000' };
  const IMAGE_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp', svg: 'image/svg+xml' };

  async function readRealDocx(buffer) {
    if (!window.JSZip) throw new Error('module ZIP absent');
    const head = new Uint8Array(buffer.buffer ? buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + 4) : buffer.slice(0, 4));
    if (head[0] === 0xd0 && head[1] === 0xcf) throw new Error('ce document est protégé par un mot de passe, ou enregistré dans l’ancien format .doc');
    const zip = await window.JSZip.loadAsync(buffer);
    const parse = async (name) => {
      const f = zip.file(name);
      if (!f) return null;
      const doc = new DOMParser().parseFromString(await f.async('string'), 'application/xml');
      if (doc.getElementsByTagName('parsererror').length) throw new Error(`document endommagé (${name})`);
      return doc.documentElement;
    };
    const root = await parse('word/document.xml');
    if (!root) throw new Error('ce fichier n’est pas un document Word');
    const [stylesEl, numEl, relsEl, themeEl] = await Promise.all(['word/styles.xml', 'word/numbering.xml', 'word/_rels/document.xml.rels', 'word/theme/theme1.xml'].map(parse));

    const warnings = [];
    const warn = (w) => { if (!warnings.includes(w)) warnings.push(w); };
    const fonts = [];
    const kids = (el, name) => (el ? Array.from(el.children).filter((c) => !name || c.localName === name) : []);
    const kid = (el, name) => kids(el, name)[0] || null;
    const deep = (el, name) => (el ? Array.from(el.getElementsByTagNameNS('*', name)) : []);
    const attr = (el, name) => {
      if (!el) return null;
      for (const a of el.attributes) if (a.localName === name) return a.value;
      return null;
    };
    const val = (el, name) => attr(kid(el, name), 'val');
    const on = (el, name) => {
      const k = kid(el, name);
      return k ? !/^(0|false|off|none)$/.test(attr(k, 'val') || '1') : undefined;
    };

    const rels = {};
    kids(relsEl).forEach((r) => { rels[attr(r, 'Id')] = { target: attr(r, 'Target') || '', type: attr(r, 'Type') || '', external: attr(r, 'TargetMode') === 'External' }; });

    const themeFont = (kind) => attr(kid(deep(themeEl, /^major/.test(kind) ? 'majorFont' : 'minorFont')[0], 'latin'), 'typeface');
    const readRPr = (pr) => {
      const f = {};
      if (!pr) return f;
      const set = (k, v) => { if (v !== undefined && v !== null && v !== '') f[k] = v; };
      set('bold', on(pr, 'b'));
      set('italic', on(pr, 'i'));
      set('strike', on(pr, 'strike') || on(pr, 'dstrike'));
      set('hidden', on(pr, 'vanish'));
      set('caps', on(pr, 'caps'));
      const u = kid(pr, 'u');
      if (u) f.underline = attr(u, 'val') !== 'none';
      const color = val(pr, 'color');
      if (/^[0-9a-f]{6}$/i.test(color || '')) f.color = color.toLowerCase();
      const sz = parseFloat(val(pr, 'sz'));
      if (sz) f.size = sz / 2;
      const rf = kid(pr, 'rFonts');
      const theme = attr(rf, 'asciiTheme');
      set('font', attr(rf, 'ascii') || (theme && themeFont(theme)) || attr(rf, 'hAnsi'));
      const fill = attr(kid(pr, 'shd'), 'fill');
      if (/^[0-9a-f]{6}$/i.test(fill || '')) f.bg = fill.toLowerCase();
      if (HIGHLIGHTS[val(pr, 'highlight')]) f.bg = HIGHLIGHTS[val(pr, 'highlight')].toLowerCase();
      const v = val(pr, 'vertAlign');
      if (v) f.vert = v === 'baseline' ? undefined : v;
      return f;
    };

    const styles = {};
    kids(stylesEl, 'style').forEach((s) => { styles[attr(s, 'styleId')] = s; });
    const chain = (id) => {
      const out = [];
      while (id && styles[id] && !out.includes(styles[id])) { out.unshift(styles[id]); id = val(styles[id], 'basedOn'); }
      return out;
    };
    const styleRPr = (id) => Object.assign({}, ...chain(id).map((s) => readRPr(kid(s, 'rPr'))));
    const headingLevel = (id) => {
      const name = `${(styles[id] && val(styles[id], 'name')) || ''}|${id || ''}`;
      const m = name.match(/(?:heading|titre) ?([1-6])/i);
      if (m) return Number(m[1]);
      return /^(title|titre)\||\|(title|titre)$/i.test(name) ? 1 : 0;
    };
    const normalId = Object.keys(styles).find((id) => attr(styles[id], 'type') === 'paragraph' && /^(1|true)$/.test(attr(styles[id], 'default') || ''));
    const base = { ...readRPr(kid(kid(kid(stylesEl, 'docDefaults'), 'rPrDefault'), 'rPr')), ...styleRPr(normalId) };

    const levels = {};
    const absNums = {};
    kids(numEl, 'abstractNum').forEach((a) => { absNums[attr(a, 'abstractNumId')] = a; });
    kids(numEl, 'num').forEach((n) => {
      const abs = absNums[val(n, 'abstractNumId')];
      levels[attr(n, 'numId')] = Array.from({ length: 9 }, (_, l) => {
        const over = kids(n, 'lvlOverride').find((o) => attr(o, 'ilvl') === String(l));
        const lvl = kid(over, 'lvl') || kids(abs, 'lvl').find((x) => attr(x, 'ilvl') === String(l));
        return { fmt: val(lvl, 'numFmt') || 'bullet', start: parseInt(val(over, 'startOverride') || val(lvl, 'start') || '1', 10) };
      });
    });

    const loadImage = async (rid, extent) => {
      const r = rels[rid];
      if (!r || r.external) { warn('images liées à un autre fichier'); return '[Image liée]'; }
      const path = r.target.startsWith('/') ? r.target.slice(1) : `word/${r.target}`.replace(/[^/]+\/\.\.\//g, '');
      const f = zip.file(path);
      const mime = IMAGE_MIME[(path.split('.').pop() || '').toLowerCase()];
      if (!f || !mime) { warn('images dans un format non pris en charge (EMF, WMF, TIFF…)'); return '[Image non affichable]'; }
      const w = parseInt(attr(extent, 'cx'), 10) / 9525;
      return `<img src="data:${mime};base64,${await f.async('base64')}" style="${w ? `width:${Math.round(Math.min(w, CONTENT_PX))}px;` : ''}max-width:100%;height:auto;" />`;
    };

    const wrap = (text, f) => {
      let out = text;
      const st = [];
      if (f.color) st.push(`color:#${f.color}`);
      if (f.bg) st.push(`background-color:#${f.bg}`);
      if (f.size) st.push(`font-size:${f.size}pt`);
      if (f.font) st.push(`font-family:'${escHtml(f.font.replace(/['";]/g, ''))}', sans-serif`);
      if (f.bold === false) st.push('font-weight:normal');
      if (st.length) out = `<span style="${st.join(';')}">${out}</span>`;
      if (f.vert) out = f.vert === 'superscript' ? `<sup>${out}</sup>` : `<sub>${out}</sub>`;
      if (f.strike) out = `<s>${out}</s>`;
      if (f.underline) out = `<u>${out}</u>`;
      if (f.italic) out = `<em>${out}</em>`;
      if (f.bold) out = `<strong>${out}</strong>`;
      return out;
    };

    const PB = '\u0000PB\u0000';
    // Content of a paragraph. `ctx.inherit` is the format of its style.
    const inlines = async (el, ctx) => {
      let out = '';
      for (const n of kids(el)) {
        switch (n.localName) {
          case 'r': out += await run(n, ctx); break;
          case 'hyperlink': {
            const inner = await inlines(n, { ...ctx, link: true });
            const r = rels[attr(n, 'id')];
            out += r && /^(https?:|mailto:|tel:)/i.test(r.target) ? `<a href="${escHtml(r.target)}">${inner}</a>` : inner;
            break;
          }
          case 'ins': case 'moveTo': warn('suivi des modifications (les ajouts sont acceptés)'); out += await inlines(n, ctx); break;
          case 'del': case 'moveFrom': warn('suivi des modifications (les ajouts sont acceptés)'); break;
          case 'sdt': out += await inlines(kid(n, 'sdtContent'), ctx); break;
          case 'smartTag': case 'customXml': out += await inlines(n, ctx); break;
          case 'fldSimple': warn('champs automatiques (figés en texte)'); out += await inlines(n, ctx); break;
          case 'oMath': case 'oMathPara': warn('équations (gardées en texte simple)'); out += escHtml(n.textContent); break;
          default:
        }
      }
      return out;
    };
    const run = async (r, ctx) => {
      const rp = kid(r, 'rPr');
      const f = { ...ctx.inherit, ...styleRPr(val(rp, 'rStyle')), ...readRPr(rp) };
      if (ctx.link) { delete f.color; delete f.underline; }
      if (f.hidden) { warn('texte masqué'); return ''; }
      // What the page shows by default does not need to be repeated.
      if (f.font === base.font) delete f.font;
      if (f.size === (base.size || 10)) delete f.size;
      if (f.bold === false && !ctx.heading) delete f.bold;
      if (f.color === '000000') delete f.color;
      if (f.font && !fonts.includes(f.font)) fonts.push(f.font);
      let out = '';
      const parts = async (el) => {
        for (const n of kids(el)) {
          switch (n.localName) {
            case 't': out += wrap(escHtml(f.caps ? n.textContent.toUpperCase() : n.textContent).replace(/ (?= )/g, '&nbsp;'), f); break;
            case 'tab': case 'ptab': out += '&emsp;'; break;
            case 'br': out += attr(n, 'type') === 'page' ? PB : '<br>'; break;
            case 'cr': out += '<br>'; break;
            case 'noBreakHyphen': out += '\u2011'; break;
            case 'sym': warn('symboles de polices spéciales'); out += '▪'; break;
            case 'AlternateContent': await parts(kid(n, 'Choice') || kid(n, 'Fallback')); break;
            case 'drawing': case 'pict': case 'object': {
              const boxes = deep(n, 'txbxContent').filter((b, i, all) => !all.some((o) => o !== b && o.contains(b)));
              if (boxes.length) {
                warn('zones de texte et formes (seul le texte est gardé)');
                for (const b of boxes) ctx.after.push(await blocks(b));
                break;
              }
              const blip = deep(n, 'blip')[0];
              const vml = deep(n, 'imagedata')[0];
              if (blip) out += await loadImage(attr(blip, 'embed') || attr(blip, 'link'), deep(n, 'extent')[0]);
              else if (vml) out += await loadImage(attr(vml, 'id'), null);
              else warn('graphiques, schémas, formes et objets incorporés');
              break;
            }
            case 'footnoteReference': case 'endnoteReference': warn('notes de bas de page'); break;
            case 'commentReference': warn('commentaires'); break;
            case 'instrText': if (!/HYPERLINK/.test(n.textContent)) warn('champs automatiques (figés en texte)'); break;
            default:
          }
        }
      };
      await parts(r);
      return out;
    };

    // Font and size of the document, repeated on each block of the page.
    const baseCss = (level) => [
      ...(base.font ? [`font-family:'${escHtml(base.font.replace(/['";]/g, ''))}', sans-serif`] : []),
      ...(base.size && base.size !== 11 && !level ? [`font-size:${base.size}pt`] : [])
    ];
    const counters = {};
    const blocks = async (container, inCell) => {
      let html = '';
      const open = []; // lists being written, from the outer one to the inner one
      const closeTo = (d) => { while (open.length > d) html += `</li></${open.pop().tag}>`; };
      const paragraphs = [];

      const paragraph = async (p) => {
        const pPr = kid(p, 'pPr');
        const id = val(pPr, 'pStyle') || normalId;
        const st = chain(id);
        const pick = (name) => kid(pPr, name) || st.map((s) => kid(kid(s, 'pPr'), name)).filter(Boolean).pop() || null;
        const level = headingLevel(id);
        const quote = /quote|citation/i.test(id || '');
        const ctx = { inherit: level ? {} : { ...base, ...styleRPr(id) }, heading: level > 0, after: [] };
        const content = await inlines(p, ctx);
        const css = [];
        const jc = { center: 'center', right: 'right', end: 'right', both: 'justify' }[attr(pick('jc'), 'val')];
        if (jc) css.push(`text-align:${jc}`);
        const numPr = pick('numPr');
        const numId = val(numPr, 'numId');
        const listed = numId && numId !== '0' && levels[numId] && !level;
        const ind = parseInt(attr(pick('ind'), 'left') || attr(pick('ind'), 'start'), 10);
        if (!listed && !quote && ind > 0) css.push(`margin-left:${ind / 20}pt`);
        const fill = attr(pick('shd'), 'fill');
        if (/^[0-9a-f]{6}$/i.test(fill || '')) css.push(`background-color:#${fill.toLowerCase()}`);
        if (!inCell) css.push(...baseCss(level));
        const style = css.length ? ` style="${css.join(';')}"` : '';
        if (attr(kid(pPr, 'pageBreakBefore'), 'val') !== '0' && kid(pPr, 'pageBreakBefore')) { closeTo(0); html += PAGE_BREAK_HTML; }

        const bits = content.split(PB);
        for (let i = 0; i < bits.length; i++) {
          if (i) { closeTo(0); html += PAGE_BREAK_HTML; }
          const text = bits[i];
          if (!text && bits.length > 1) continue;
          if (listed && !i) {
            const lvl = Math.min(8, parseInt(val(numPr, 'ilvl') || '0', 10) || 0);
            const { fmt, start } = levels[numId][lvl];
            const tag = fmt === 'bullet' || fmt === 'none' ? 'ul' : 'ol';
            closeTo(lvl + 1);
            const top = open[lvl];
            if (top && top.tag === tag && top.numId === numId) html += '</li>';
            else {
              closeTo(lvl);
              const count = (counters[numId] = counters[numId] || []);
              count.length = Math.min(count.length, lvl + 1);
              while (open.length < lvl) { html += '<ul><li style="list-style:none">'; open.push({ tag: 'ul', numId }); }
              const first = start + (count[lvl] || 0);
              const type = Object.keys(OL_FORMATS).find((k) => OL_FORMATS[k] === fmt);
              html += tag === 'ul' ? '<ul>' : `<ol${type && type !== '1' ? ` type="${type}"` : ''}${first > 1 ? ` start="${first}"` : ''}>`;
              open.push({ tag, numId });
            }
            counters[numId] = counters[numId] || [];
            counters[numId][lvl] = (counters[numId][lvl] || 0) + 1;
            counters[numId].length = lvl + 1;
            html += `<li${style}>${text}`;
            continue;
          }
          closeTo(0);
          if (!text && kid(kid(pPr, 'pBdr'), 'bottom')) { html += '<hr>'; continue; }
          const tag = level ? `h${level}` : 'p';
          paragraphs.push(text);
          const one = `<${tag}${style}>${text || '<br>'}</${tag}>`;
          html += quote ? `<blockquote>${one}</blockquote>` : one;
        }
        if (ctx.after.length) { closeTo(0); html += ctx.after.join(''); }
        const sect = kid(pPr, 'sectPr');
        if (sect) { section(sect); if (val(sect, 'type') !== 'continuous') { closeTo(0); html += PAGE_BREAK_HTML; } }
      };

      const table = async (t) => {
        closeTo(0);
        const rows = [];
        const openCells = {};
        const tPr = kid(t, 'tblPr');
        const hasBorder = (b) => kids(b).some((x) => !/^(nil|none)$/.test(attr(x, 'val') || 'none'));
        const bordered = hasBorder(kid(tPr, 'tblBorders'))
          || chain(val(tPr, 'tblStyle')).some((s) => hasBorder(kid(kid(s, 'tblPr'), 'tblBorders')))
          || deep(t, 'tcBorders').some(hasBorder);
        const trs = kids(t).flatMap((x) => (x.localName === 'tr' ? [x] : x.localName === 'sdt' ? kids(kid(x, 'sdtContent'), 'tr') : []));
        for (const tr of trs) {
          const row = [];
          let col = parseInt(val(kid(tr, 'trPr'), 'gridBefore') || '0', 10) || 0;
          if (col) row.push({ span: col, down: 1, html: '', css: '' });
          for (const tc of kids(tr).flatMap((x) => (x.localName === 'tc' ? [x] : x.localName === 'sdt' ? kids(kid(x, 'sdtContent'), 'tc') : []))) {
            const pr = kid(tc, 'tcPr');
            const span = parseInt(val(pr, 'gridSpan') || '1', 10) || 1;
            const vm = kid(pr, 'vMerge');
            if (vm && attr(vm, 'val') !== 'restart' && openCells[col]) { openCells[col].down++; col += span; continue; }
            const fill = attr(kid(pr, 'shd'), 'fill');
            const cell = { span, down: 1, html: await blocks(tc, true), css: /^[0-9a-f]{6}$/i.test(fill || '') ? `background-color:#${fill.toLowerCase()};` : '' };
            openCells[col] = vm ? cell : null;
            row.push(cell);
            col += span;
          }
          rows.push(row);
        }
        const border = bordered ? 'border:1px solid #cbd5e1;' : '';
        html += `<table style="width:100%;border-collapse:collapse;margin:12px 0;${inCell ? '' : baseCss(0).join(';')}"><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td${c.span > 1 ? ` colspan="${c.span}"` : ''}${c.down > 1 ? ` rowspan="${c.down}"` : ''} style="${border}padding:6px 8px;vertical-align:top;${c.css}">${c.html}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
      };

      const visit = async (el) => {
        for (const n of kids(el)) {
          if (n.localName === 'p') await paragraph(n);
          else if (n.localName === 'tbl') await table(n);
          else if (n.localName === 'sdt') await visit(kid(n, 'sdtContent'));
          else if (n.localName === 'ins' || n.localName === 'customXml') await visit(n);
          else if (n.localName === 'sectPr') section(n);
          else if (n.localName === 'altChunk') warn('contenu incorporé (altChunk)');
        }
      };
      await visit(container);
      closeTo(0);
      // A single paragraph fills its cell without the margins of a paragraph.
      const one = inCell && html.match(/^<p( style="[^"]*")?>([\s\S]*)<\/p>$/);
      if (one && !/<\/p>/.test(one[2])) return one[1] ? `<div${one[1]}>${one[2]}</div>` : one[2];
      return html;
    };
    const section = (s) => {
      if (parseInt(attr(kid(s, 'cols'), 'num'), 10) > 1) warn('texte en colonnes');
      if (attr(kid(s, 'pgSz'), 'orient') === 'landscape') warn('orientation paysage');
    };

    for (const r of Object.values(rels)) {
      if (!/\/(header|footer)$/.test(r.type)) continue;
      const part = await parse(`word/${r.target}`.replace('word//word/', 'word/'));
      if (part && (part.textContent.trim() || deep(part, 'blip').length)) warn('en-têtes et pieds de page');
    }
    if (zip.file('word/vbaProject.bin')) warn('macros');

    const html = await blocks(kid(root, 'body'));
    if (base.font && !fonts.includes(base.font)) fonts.unshift(base.font);
    return { html: html || '<p><br></p>', warnings, fonts };
  }

  // Windows programs still write text files in the old Windows encoding.
  function decodeText(bytes) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { return new TextDecoder('windows-1252').decode(bytes); }
  }

  // Text of an .rtf file, without its formatting.
  function rtfToText(src) {
    const SKIP = /^(fonttbl|colortbl|stylesheet|info|pict|object|header[lrf]?|footer[lrf]?|listtable|listoverridetable|generator|themedata|datastore|latentstyles|rsidtbl|xmlnstbl)$/;
    const cp = new TextDecoder('windows-1252');
    const stack = [];
    let skip = false, uc = 1, drop = 0, out = '';
    const put = (s) => { if (drop > 0) drop--; else if (!skip) out += s; };
    const re = /\\([a-z]+)(-?\d+)? ?|\\'([0-9a-f]{2})|\\([^a-z])|([{}])|\r?\n|([^\\{}\r\n]+)/gi;
    for (let m; (m = re.exec(src));) {
      if (m[5] === '{') stack.push([skip, uc]);
      else if (m[5] === '}') { [skip, uc] = stack.pop() || [false, 1]; drop = 0; }
      else if (m[3]) put(cp.decode(new Uint8Array([parseInt(m[3], 16)])));
      else if (m[4]) { if (m[4] === '*') skip = true; else if (m[4] === '~') put('\u00a0'); else if ('\\{}'.includes(m[4])) put(m[4]); }
      else if (m[6]) { const s = m[6].slice(drop); drop = Math.max(0, drop - m[6].length); if (!skip) out += s; }
      else if (m[1]) {
        const w = m[1];
        if (SKIP.test(w)) skip = true;
        else if (w === 'par' || w === 'sect' || w === 'page' || w === 'row') put('\n\n');
        else if (w === 'line') put('\n');
        else if (w === 'tab' || w === 'cell') put('\t');
        else if (w === 'uc') uc = Number(m[2]);
        else if (w === 'u') { drop = 0; put(String.fromCharCode((Number(m[2]) + 65536) % 65536)); drop = uc; }
        else if (w === 'emdash') put('—');
        else if (w === 'endash') put('–');
        else if (/^[lr]quote$/.test(w)) put('’');
        else if (w === 'ldblquote') put('“');
        else if (w === 'rdblquote') put('”');
        else if (w === 'bullet') put('•');
      }
    }
    return out.trim();
  }

  function htmlToMarkdown(el) {
    const walk = (node) => {
      if (node.nodeType === 3) return node.nodeValue || '';
      if (node.nodeType !== 1) return '';
      const t = node.tagName.toUpperCase();
      const inner = Array.from(node.childNodes).map(walk).join('');
      if (t === 'H1') return `# ${inner.trim()}\n\n`;
      if (t === 'H2') return `## ${inner.trim()}\n\n`;
      if (t === 'H3') return `### ${inner.trim()}\n\n`;
      if (t === 'STRONG' || t === 'B') return `**${inner}**`;
      if (t === 'EM' || t === 'I') return `*${inner}*`;
      if (t === 'U') return `<u>${inner}</u>`;
      if (t === 'S' || t === 'STRIKE') return `~~${inner}~~`;
      if (t === 'BR') return '\n';
      if (t === 'HR') return '\n---\n\n';
      if (t === 'LI') {
        const ol = node.parentElement && node.parentElement.tagName === 'OL';
        const mark = ol ? `${Array.from(node.parentElement.children).indexOf(node) + 1}. ` : '- ';
        return `${mark}${inner.trim().replace(/\n/g, '\n   ')}\n`;
      }
      if (t === 'A' && node.getAttribute('href')) return `[${inner}](${node.getAttribute('href')})`;
      if (t === 'IMG') return `![${node.getAttribute('alt') || 'image'}](${node.getAttribute('src') || ''})`;
      if (t === 'TABLE') {
        const rows = Array.from(node.rows).map((r) => Array.from(r.cells).map((c) => walk(c).trim().replace(/\s*\n+\s*/g, ' ').replace(/\|/g, '\\|')));
        const cols = Math.max(1, ...rows.map((r) => r.length));
        const line = (r) => `| ${Array.from({ length: cols }, (_, i) => r[i] || '').join(' | ')} |\n`;
        return `\n${line(rows[0] || [])}|${' --- |'.repeat(cols)}\n${rows.slice(1).map(line).join('')}\n`;
      }
      if (t === 'UL' || t === 'OL') return `\n${inner}\n`;
      if (t === 'BLOCKQUOTE') return `> ${inner.trim()}\n\n`;
      if (t === 'P' || t === 'DIV') return `${inner.trim()}\n\n`;
      return inner;
    };
    return walk(el).replace(/\n{3,}/g, '\n\n').trim();
  }

  window.renderOfficeDocsTool = function renderOfficeDocsTool(root, helpers) {
    const { $, $$, showToast, downloadBlob, incrementProcessed } = helpers;
    const panel = root.closest('.workspace-panel');
    if (panel) panel.classList.add('studio-mode');

    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(AUTOSAVE_KEY) || 'null'); } catch {}
    const clean = (html) => (window.DOMPurify ? window.DOMPurify.sanitize(html, {
      USE_PROFILES: { html: true },
      ADD_ATTR: ['target'],
      FORBID_TAGS: ['style', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'select', 'svg', 'math']
    }) : '');
    // A draft too big for the page storage is in the application folder.
    const pendingDraft = saved && saved.inStore && helpers.readDraft ? helpers.readDraft(DRAFT_STORE_KEY) : null;
    if (saved && saved.inStore) saved = null;
    let dirty = saved ? (saved.dirty !== undefined ? Boolean(saved.dirty) : saved.html !== TEMPLATES.blank.html) : false;
    // What the opened file contained and a save would lose.
    let losses = (saved && saved.losses) || [];
    let openedTitle = (saved && saved.openedTitle) || '';
    let lossesAccepted = false;

    root.innerHTML = `
      <div id="odShell" class="studio-shell gdoc-studio">
        <!-- HEADER -->
        <div class="gdoc-header">
          <div class="gdoc-header-left">
            <div class="gdoc-logo-badge" style="background:linear-gradient(135deg,#2563eb,#0ea5e9);">DOC</div>
            <div class="gdoc-title-block">
              <div class="gdoc-title-row">
                <input type="text" class="gdoc-doc-name" id="odDocTitle" value="${escHtml((saved && saved.title) || 'document-sans-titre')}" aria-label="Nom du document" />
                <span class="gdoc-saved-pill" id="odSaveState">✓ Enregistré localement</span>
              </div>
              <div class="gdoc-menubar" id="odMenuBar">
                <div class="gdoc-menu">
                  <button type="button" class="gdoc-menu-trigger">Fichier</button>
                  <div class="gdoc-menu-dropdown">
                    <button type="button" class="gdoc-menu-item" data-od-tpl="blank"><span>📄 Nouveau document vierge</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-act="import"><span>📂 Importer (.docx, .html, .rtf, .txt, .md)</span></button>
                    <div class="gdoc-menu-sep"></div>
                    <button type="button" class="gdoc-menu-item" data-od-exp="docx"><span>📘 Télécharger Word (.docx)</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-exp="pdf"><span>📕 Exporter / Imprimer PDF</span><kbd>Ctrl+P</kbd></button>
                    <button type="button" class="gdoc-menu-item" data-od-exp="html"><span>🌐 Page Web (.html)</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-exp="md"><span>📝 Markdown (.md)</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-exp="txt"><span>📃 Texte brut (.txt)</span></button>
                  </div>
                </div>
                <div class="gdoc-menu">
                  <button type="button" class="gdoc-menu-trigger">Édition</button>
                  <div class="gdoc-menu-dropdown">
                    <button type="button" class="gdoc-menu-item" data-cmd="undo"><span>↶ Annuler</span><kbd>Ctrl+Z</kbd></button>
                    <button type="button" class="gdoc-menu-item" data-cmd="redo"><span>↷ Rétablir</span><kbd>Ctrl+Y</kbd></button>
                    <div class="gdoc-menu-sep"></div>
                    <button type="button" class="gdoc-menu-item" data-od-act="find"><span>🔍 Rechercher &amp; Remplacer</span><kbd>Ctrl+H</kbd></button>
                    <button type="button" class="gdoc-menu-item" data-cmd="removeFormat"><span>🧹 Effacer la mise en forme</span></button>
                  </div>
                </div>
                <div class="gdoc-menu">
                  <button type="button" class="gdoc-menu-trigger">Insertion</button>
                  <div class="gdoc-menu-dropdown">
                    <button type="button" class="gdoc-menu-item" data-od-act="table"><span>▦ Tableau (colonnes × lignes)</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-act="image"><span>🖼 Image locale</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-act="link"><span>🔗 Lien hypertexte</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-act="checklist"><span>☑ Liste à cocher</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-act="date"><span>📅 Date du jour</span></button>
                    <button type="button" class="gdoc-menu-item" data-cmd="insertHorizontalRule"><span>― Ligne de séparation</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-act="pagebreak"><span>📄 Saut de page</span></button>
                  </div>
                </div>
                <div class="gdoc-menu">
                  <button type="button" class="gdoc-menu-trigger">Modèles</button>
                  <div class="gdoc-menu-dropdown">
                    <button type="button" class="gdoc-menu-item" data-od-act="gallery"><span>📚 Galerie complète (CV, Classiques &amp; SoutienCitoyen)</span></button>
                    <div class="gdoc-menu-sep"></div>
                    <button type="button" class="gdoc-menu-item" data-od-tpl="blank"><span>📄 Document vierge</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-tpl="letter"><span>✉️ Lettre officielle</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-tpl="report"><span>📊 Rapport professionnel</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-tpl="meeting"><span>📝 Compte-rendu de réunion</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-tpl="contract"><span>⚖️ Contrat de prestation</span></button>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div class="gdoc-header-actions">
            <input type="file" id="odImportInput" accept=".docx,.html,.htm,.rtf,.txt,.md" style="display:none;" />
            <input type="file" id="odImgInput" accept="image/*" style="display:none;" />
            <button type="button" class="btn btn-sm" id="odGalleryBtn">📚 Modèles &amp; CV</button>
            <button type="button" class="btn btn-sm" id="odImportBtn">📂 Ouvrir</button>
            <button type="button" class="btn btn-sm" id="odPrintBtn">🖨 PDF / Imprimer</button>
            <button type="button" class="btn btn-sm" id="odFullBtn">⛶ Plein écran</button>
            <button type="button" class="btn btn-sm btn-primary" id="odExportDocxBtn">⬇ Word (.docx)</button>
          </div>
        </div>

        <!-- GOOGLE DOCS FORMATTING TOOLBAR -->
        <div class="gdoc-toolbar">
          <button type="button" class="gdoc-tbtn" data-cmd="undo" title="Annuler">↶</button>
          <button type="button" class="gdoc-tbtn" data-cmd="redo" title="Rétablir">↷</button>
          <span class="pdf-toolbar-sep"></span>
          <select class="select" id="odBlockFmt" style="width:auto;padding:4px 7px;font-size:0.76rem;" title="Style de paragraphe">
            <option value="P">Texte normal</option>
            <option value="H1">Titre 1</option>
            <option value="H2">Titre 2</option>
            <option value="H3">Titre 3</option>
            <option value="BLOCKQUOTE">Citation</option>
          </select>
          <select class="select" id="odFontName" style="width:auto;max-width:130px;padding:4px 7px;font-size:0.76rem;" title="Police">
            <option value="Inter, Segoe UI, sans-serif">Inter / Sans</option>
            <option value="Arial, Helvetica, sans-serif">Arial</option>
            <option value="Georgia, serif">Georgia</option>
            <option value="Times New Roman, serif">Times New Roman</option>
            <option value="Verdana, sans-serif">Verdana</option>
            <option value="JetBrains Mono, monospace">Monospace</option>
          </select>
          <select class="select" id="odFontSize" style="width:auto;padding:4px 6px;font-size:0.76rem;" title="Taille">
            <option value="2">10</option>
            <option value="3" selected>12</option>
            <option value="4">14</option>
            <option value="5">18</option>
            <option value="6">24</option>
            <option value="7">32</option>
          </select>
          <span class="pdf-toolbar-sep"></span>
          <button type="button" class="gdoc-tbtn" data-cmd="bold" title="Gras"><strong>G</strong></button>
          <button type="button" class="gdoc-tbtn" data-cmd="italic" title="Italique"><em>I</em></button>
          <button type="button" class="gdoc-tbtn" data-cmd="underline" title="Souligné"><u>S</u></button>
          <button type="button" class="gdoc-tbtn" data-cmd="strikeThrough" title="Barré"><s>B</s></button>
          <input type="color" id="odForeColor" value="#0f172a" title="Couleur du texte" style="width:24px;height:24px;border:1px solid var(--border);border-radius:6px;background:none;cursor:pointer;padding:1px;" />
          <input type="color" id="odHiliteColor" value="#fef08a" title="Couleur de surlignage" style="width:24px;height:24px;border:1px solid var(--border);border-radius:6px;background:none;cursor:pointer;padding:1px;" />
          <span class="pdf-toolbar-sep"></span>
          <button type="button" class="gdoc-tbtn" data-cmd="justifyLeft" title="Aligner à gauche">⫷</button>
          <button type="button" class="gdoc-tbtn" data-cmd="justifyCenter" title="Centrer">⫹</button>
          <button type="button" class="gdoc-tbtn" data-cmd="justifyRight" title="Aligner à droite">⫸</button>
          <button type="button" class="gdoc-tbtn" data-cmd="justifyFull" title="Justifier">☰</button>
          <span class="pdf-toolbar-sep"></span>
          <button type="button" class="gdoc-tbtn" data-cmd="insertUnorderedList" title="Liste à puces">•≡</button>
          <button type="button" class="gdoc-tbtn" data-cmd="insertOrderedList" title="Liste numérotée">1≡</button>
          <button type="button" class="gdoc-tbtn" id="odChecklistBtn" title="Liste à cocher">☑</button>
          <button type="button" class="gdoc-tbtn" data-cmd="outdent" title="Diminuer le retrait">⇤</button>
          <button type="button" class="gdoc-tbtn" data-cmd="indent" title="Augmenter le retrait">⇥</button>
          <span class="pdf-toolbar-sep"></span>
          <button type="button" class="gdoc-tbtn" id="odTableBtn" title="Insérer un tableau">▦</button>
          <button type="button" class="gdoc-tbtn" id="odImgBtn" title="Insérer une image">🖼</button>
          <button type="button" class="gdoc-tbtn" id="odLinkBtn" title="Insérer un lien">🔗</button>
          <button type="button" class="gdoc-tbtn" id="odFindToggleBtn" title="Rechercher & Remplacer">🔍</button>
          <select class="select" id="odLineHeight" style="width:auto;padding:4px 6px;font-size:0.74rem;margin-left:auto;" title="Interligne">
            <option value="1.35">Interligne 1.15</option>
            <option value="1.6" selected>Interligne 1.5</option>
            <option value="2.0">Interligne 2.0</option>
          </select>
        </div>

        <!-- FIND & REPLACE BAR -->
        <div id="odFindBar" style="display:none;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 12px;border-radius:10px;background:var(--bg-soft);border:1px solid var(--border);">
          <input class="input" id="odFindInput" placeholder="Rechercher…" style="max-width:200px;padding:5px 9px;font-size:0.82rem;" />
          <input class="input" id="odReplaceInput" placeholder="Remplacer par…" style="max-width:200px;padding:5px 9px;font-size:0.82rem;" />
          <button type="button" class="btn btn-sm btn-primary" id="odReplaceAllBtn">Remplacer tout</button>
          <button type="button" class="btn btn-sm" id="odFindCloseBtn">✕</button>
        </div>

        <!-- BODY: LEFT OUTLINE + CENTER A4 PAPER -->
        <div class="office-docs-body">
          <aside class="office-docs-outline" id="odOutlinePane">
            <div class="studio-thumbs-head" style="margin-bottom:8px;">
              <span>Plan du document</span>
            </div>
            <div id="odOutlineList" style="display:flex;flex-direction:column;gap:4px;font-size:0.8rem;"></div>
          </aside>

          <div class="office-docs-desk">
            <div class="office-a4-paper" id="odEditor" contenteditable="true" spellcheck="true">${(saved && saved.html && clean(saved.html)) || TEMPLATES.blank.html}</div>
          </div>
        </div>

        <!-- STATUS BAR -->
        <div class="gdoc-statusbar">
          <div class="gdoc-status-group">
            <span id="odWordStats" style="font-family:var(--font-mono);">0 mots • 0 caractères • ~1 min</span>
          </div>
          <div class="gdoc-status-group">
            <button type="button" class="gdoc-tbtn" id="odToggleOutlineBtn" title="Afficher / masquer le plan">◧ Plan</button>
            <span style="color:#10b981;font-weight:600;">🛡️ 100 % Local • 0 o envoyé</span>
          </div>
        </div>
      </div>
    `;

    const editor = $('#odEditor', root);
    const titleInput = $('#odDocTitle', root);

    function updateOutlineAndStats() {
      const txt = (editor.innerText || '').trim();
      const words = txt ? txt.split(/\s+/).filter(Boolean).length : 0;
      const chars = txt.length;
      const mins = Math.max(1, Math.ceil(words / 200));
      $('#odWordStats', root).textContent = `${words} mots • ${chars} car. • ~${mins} min`;

      const list = $('#odOutlineList', root);
      list.innerHTML = '';
      const heads = editor.querySelectorAll('h1, h2, h3');
      if (!heads.length) {
        list.innerHTML = '<div style="color:var(--text-muted);font-size:0.76rem;">Ajoutez un Titre 1 ou 2 pour créer le sommaire automatique.</div>';
      } else {
        heads.forEach((h) => {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'gdoc-menu-item';
          const pad = h.tagName === 'H1' ? 6 : h.tagName === 'H2' ? 16 : 26;
          b.style.paddingLeft = `${pad}px`;
          b.style.fontWeight = h.tagName === 'H1' ? '700' : '500';
          b.textContent = (h.textContent || 'Titre').slice(0, 42);
          b.addEventListener('click', () => h.scrollIntoView({ behavior: 'smooth', block: 'center' }));
          list.appendChild(b);
        });
      }

    }

    const saveState = (msg, ok) => {
      const pill = $('#odSaveState', root);
      pill.textContent = msg;
      pill.style.color = ok ? '' : '#dc2626';
    };
    let draftWarned = false;
    function saveDraft() {
      const draft = { title: titleInput.value.trim() || 'document', html: editor.innerHTML, dirty, losses, openedTitle };
      try {
        localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(draft));
        saveState('✓ Enregistré localement', true);
      } catch {
        // Too big for the page storage, usually because of the images.
        Promise.resolve(helpers.storeDraft ? helpers.storeDraft(DRAFT_STORE_KEY, draft) : Promise.reject(new Error('no store')))
          .then(() => { localStorage.setItem(AUTOSAVE_KEY, '{"inStore":true}'); saveState('✓ Enregistré localement', true); })
          .catch(() => {
            saveState('⚠ Brouillon non sauvegardé', false);
            if (!draftWarned) showToast('Ce document est trop volumineux pour la sauvegarde automatique : enregistrez-le en .docx.');
            draftWarned = true;
          });
      }
    }

    // Counting words and saving at every key press froze long documents.
    let refreshTimer = null;
    const refreshNow = () => { clearTimeout(refreshTimer); refreshTimer = null; updateOutlineAndStats(); saveDraft(); };
    const refreshSoon = () => { clearTimeout(refreshTimer); refreshTimer = setTimeout(refreshNow, 300); };
    const flush = () => { if (refreshTimer) refreshNow(); };
    const touched = () => { dirty = true; refreshSoon(); };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });

    // window.confirm is asynchronous in the packaged application.
    const canReplace = async () => !dirty || await window.confirm(`Le document « ${titleInput.value.trim() || 'document'} » contient des modifications non enregistrées dans un fichier.\n\nLe remplacer quand même ?`);
    const loadHtml = (title, html, info = {}) => {
      titleInput.value = title;
      editor.innerHTML = html;
      dirty = Boolean(info.dirty);
      losses = info.losses || [];
      openedTitle = info.openedTitle || '';
      lossesAccepted = false;
      refreshNow();
    };

    editor.addEventListener('input', touched);
    editor.addEventListener('blur', flush);
    titleInput.addEventListener('input', touched);
    $('#odShell', root).addEventListener('keydown', (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'p') { e.preventDefault(); printDoc(); }
      else if (k === 'h') { e.preventDefault(); toggleFind(); }
      else if (k === 's') { e.preventDefault(); doExport('docx'); }
    });

    const exec = (cmd, val = null) => {
      editor.focus();
      document.execCommand(cmd, false, val);
      touched();
    };

    $$('[data-cmd]', root).forEach((btn) => {
      btn.addEventListener('click', () => exec(btn.dataset.cmd));
    });
    $('#odBlockFmt', root).addEventListener('change', (e) => exec('formatBlock', e.target.value));
    $('#odFontName', root).addEventListener('change', (e) => exec('fontName', e.target.value));
    $('#odFontSize', root).addEventListener('change', (e) => exec('fontSize', e.target.value));
    $('#odForeColor', root).addEventListener('input', (e) => exec('foreColor', e.target.value));
    $('#odHiliteColor', root).addEventListener('input', (e) => exec('hiliteColor', e.target.value));
    $('#odLineHeight', root).addEventListener('change', (e) => { editor.style.lineHeight = e.target.value; });

    const insertTable = () => {
      const rStr = window.prompt('Nombre de lignes (ex: 4) :', '4');
      if (!rStr) return;
      const cStr = window.prompt('Nombre de colonnes (ex: 3) :', '3');
      if (!cStr) return;
      const rows = Math.max(2, Math.min(20, parseInt(rStr, 10) || 4));
      const cols = Math.max(2, Math.min(10, parseInt(cStr, 10) || 3));
      let html = '<table style="width:100%;border-collapse:collapse;margin:12px 0;"><thead><tr style="background:#1d4ed8;color:#fff;">';
      for (let c = 0; c < cols; c++) html += `<th style="border:1px solid #cbd5e1;padding:8px;text-align:left;">Colonne ${c + 1}</th>`;
      html += '</tr></thead><tbody>';
      for (let r = 1; r < rows; r++) {
        html += '<tr>';
        for (let c = 0; c < cols; c++) html += '<td style="border:1px solid #cbd5e1;padding:8px;">&nbsp;</td>';
        html += '</tr>';
      }
      html += '</tbody></table><p></p>';
      exec('insertHTML', html);
    };

    const insertLink = () => {
      const u = window.prompt('URL du lien :', 'https://');
      if (u && u.trim()) exec('createLink', /^https?:\/\/|^mailto:/i.test(u.trim()) ? u.trim() : `https://${u.trim()}`);
    };

    const insertChecklist = () => {
      exec('insertHTML', '<ul><li>☐ Élément à faire</li><li>☐ Deuxième étape</li></ul>');
    };

    $('#odTableBtn', root).addEventListener('click', insertTable);
    $('#odLinkBtn', root).addEventListener('click', insertLink);
    $('#odChecklistBtn', root).addEventListener('click', insertChecklist);
    $('#odImgBtn', root).addEventListener('click', () => $('#odImgInput', root).click());
    $('#odImgInput', root).addEventListener('change', (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => exec('insertHTML', `<p><img src="${reader.result}" style="max-width:100%;height:auto;border-radius:6px;" /></p>`);
      reader.readAsDataURL(f);
      e.target.value = '';
    });

    // Find & Replace
    const toggleFind = () => {
      const fb = $('#odFindBar', root);
      fb.style.display = fb.style.display === 'none' ? 'flex' : 'none';
      if (fb.style.display === 'flex') $('#odFindInput', root).focus();
    };
    $('#odFindToggleBtn', root).addEventListener('click', toggleFind);
    $('#odFindCloseBtn', root).addEventListener('click', () => { $('#odFindBar', root).style.display = 'none'; });
    $('#odReplaceAllBtn', root).addEventListener('click', () => {
      const q = $('#odFindInput', root).value;
      const rep = $('#odReplaceInput', root).value;
      if (!q) return;
      const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT, null);
      let n, count = 0;
      const nodes = [];
      while ((n = walker.nextNode())) nodes.push(n);
      editor.focus();
      const sel = window.getSelection();
      nodes.forEach((tn) => {
        // From the end, so that the previous positions stay right.
        for (let at = tn.nodeValue.lastIndexOf(q); at >= 0; at = at > 0 ? tn.nodeValue.lastIndexOf(q, at - 1) : -1) {
          const range = document.createRange();
          range.setStart(tn, at);
          range.setEnd(tn, at + q.length);
          sel.removeAllRanges();
          sel.addRange(range);
          // An editing command, unlike a direct change, can be undone (Ctrl+Z).
          const done = document.execCommand && document.execCommand(rep ? 'insertText' : 'delete', false, rep);
          if (!done) tn.nodeValue = tn.nodeValue.slice(0, at) + rep + tn.nodeValue.slice(at + q.length);
          count++;
        }
      });
      touched();
      showToast(`${count} occurrence(s) remplacée(s).`);
    });

    // Print / PDF
    const printDoc = () => {
      const name = titleInput.value.trim() || 'document';
      const iframe = document.createElement('iframe');
      iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
      document.body.appendChild(iframe);
      const d = iframe.contentWindow.document;
      d.open();
      d.write(`<!DOCTYPE html><html><head><title>${escHtml(name)}</title><style>@page{size:A4;margin:20mm;}body{font-family:Inter,Arial,sans-serif;color:#0f172a;line-height:${editor.style.lineHeight || 1.6};}table{width:100%;border-collapse:collapse;}th,td{border:1px solid #cbd5e1;padding:7px;}img{max-width:100%;}h1,h2,h3{page-break-after:avoid;}</style></head><body>${editor.innerHTML}</body></html>`);
      d.close();
      setTimeout(() => { iframe.contentWindow.focus(); iframe.contentWindow.print(); setTimeout(() => iframe.remove(), 2000); }, 250);
    };

    const doExport = async (fmt) => {
      const base = (titleInput.value.trim() || 'document').replace(/[^\w\-À-ÿ ]+/g, '_');
      if (fmt === 'pdf') return printDoc();
      if (fmt === 'docx') {
        if (losses.length && !lossesAccepted) {
          if (!await window.confirm(`Le fichier d’origine contient des éléments que Toolityy ne sait pas enregistrer :\n\n• ${losses.join('\n• ')}\n\nIls seront absents du fichier enregistré. Choisissez un autre nom que celui du fichier d’origine pour le garder intact.\n\nContinuer ?`)) return false;
          lossesAccepted = true;
        }
        try {
          const before = editor.innerHTML;
          const font = firstFont($('#odFontName', root)?.value);
          const { blob, missing } = await exportRealDocx(base, editor, { font: font === 'Inter' ? 'Arial' : font, lineHeight: $('#odLineHeight', root)?.value });
          const copy = losses.length && titleInput.value.trim() === openedTitle ? ' (copie)' : '';
          const ok = await downloadBlob(blob, `${base}${copy}.docx`);
          // false: cancelled or failed, and already reported.
          if (ok === false) return false;
          incrementProcessed(1);
          if (editor.innerHTML === before) dirty = false;
          refreshNow();
          if (missing) showToast(`Document enregistré, mais ${missing} image(s) d’un format inconnu ou d’un site web n’ont pas pu être incluses.`);
          else if (ok === undefined) showToast('Document Word (.docx) téléchargé !');
          return true;
        } catch (err) {
          console.error(err);
          showToast('Erreur export .docx : ' + String(err));
          return false;
        }
      } else if (fmt === 'html') {
        const html = `<!DOCTYPE html><html lang="fr"><head><meta charset="UTF-8"><title>${escHtml(base)}</title><style>body{max-width:820px;margin:40px auto;padding:0 20px;font-family:Inter,Arial,sans-serif;color:#0f172a;line-height:1.6;}table{width:100%;border-collapse:collapse;}th,td{border:1px solid #cbd5e1;padding:8px;}</style></head><body>${editor.innerHTML}</body></html>`;
        const ok = await downloadBlob(new Blob([html], { type: 'text/html;charset=utf-8' }), `${base}.html`);
        if (ok === false) return false;
        incrementProcessed(1);
        if (ok === undefined) showToast('Page HTML téléchargée !');
      } else if (fmt === 'md') {
        const ok = await downloadBlob(new Blob([htmlToMarkdown(editor)], { type: 'text/markdown;charset=utf-8' }), `${base}.md`);
        if (ok === false) return false;
        incrementProcessed(1);
        if (ok === undefined) showToast('Fichier Markdown (.md) téléchargé !');
      } else if (fmt === 'txt') {
        const ok = await downloadBlob(new Blob([editor.innerText || ''], { type: 'text/plain;charset=utf-8' }), `${base}.txt`);
        if (ok === false) return false;
        incrementProcessed(1);
        if (ok === undefined) showToast('Fichier Texte (.txt) téléchargé !');
      }
    };

    $('#odExportDocxBtn', root).addEventListener('click', () => doExport('docx'));
    $('#odPrintBtn', root).addEventListener('click', printDoc);

    // Import .docx / .html / .txt / .md
    $('#odImportBtn', root).addEventListener('click', () => $('#odImportInput', root).click());
    const importFile = async (name, bytes) => {
      await ready;
      if (!await canReplace()) return null;
      const title = name.replace(/\.[^.]+$/, '');
      try {
        if (/\.docx$/i.test(name)) {
          const res = await readRealDocx(bytes);
          loadHtml(title, clean(res.html) || '<p><br></p>', { losses: res.warnings, openedTitle: title });
          showToast(res.warnings.length
            ? `Document « ${title} » ouvert. Non pris en charge et perdus à l’enregistrement : ${res.warnings.join(', ')}.`
            : `Document « ${title} » ouvert !`);
          return res;
        }
        let txt = decodeText(bytes);
        if (/\.html?$/i.test(name)) {
          const html = clean(txt);
          if (!html.trim() && txt.trim()) throw new Error('page vide ou illisible');
          loadHtml(title, html || '<p><br></p>');
        } else {
          if (/^\{\\rtf/.test(txt)) txt = rtfToText(txt);
          loadHtml(title, txt.replace(/\r\n?/g, '\n').split(/\n{2,}/).map((p) => `<p>${escHtml(p).replace(/\n/g, '<br>') || '<br>'}</p>`).join(''));
        }
        showToast(/\.rtf$/i.test(name) ? 'Texte du document .rtf importé, sans sa mise en forme.' : 'Document importé localement !');
        return { fonts: [], warnings: [] };
      } catch (err) {
        console.error(err);
        showToast('Impossible de lire ce fichier : ' + String((err && err.message) || err));
        return null;
      }
    };
    $('#odImportInput', root).addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      await importFile(f.name, new Uint8Array(await f.arrayBuffer()));
      e.target.value = '';
    });
    // Fullscreen & outline toggle
    $('#odFullBtn', root).addEventListener('click', () => {
      const shell = $('#odShell', root);
      const on = shell.classList.toggle('is-fullscreen');
      document.body.style.overflow = on ? 'hidden' : '';
      $('#odFullBtn', root).textContent = on ? '✕ Quitter plein écran' : '⛶ Plein écran';
    });
    $('#odToggleOutlineBtn', root).addEventListener('click', () => {
      const p = $('#odOutlinePane', root);
      p.style.display = p.style.display === 'none' ? 'flex' : 'none';
    });

    // Menus
    const closeMenus = () => $$('#odMenuBar .gdoc-menu.open', root).forEach((m) => m.classList.remove('open'));
    $$('#odMenuBar .gdoc-menu-trigger', root).forEach((tr) => {
      tr.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const m = tr.closest('.gdoc-menu');
        const was = m.classList.contains('open');
        closeMenus();
        if (!was) m.classList.add('open');
      });
    });
    document.addEventListener('click', closeMenus);

    $$('[data-od-tpl]', root).forEach((b) => {
      b.addEventListener('click', async () => {
        const t = TEMPLATES[b.dataset.odTpl];
        if (!t) return;
        closeMenus();
        if (!await canReplace()) return;
        loadHtml(t.name, t.html);
        showToast('Modèle chargé !');
      });
    });
    $('#odGalleryBtn', root)?.addEventListener('click', () => {
      if (typeof window.t365OpenDocTemplates === 'function') window.t365OpenDocTemplates();
    });
    $$('[data-od-exp]', root).forEach((b) => b.addEventListener('click', () => { closeMenus(); doExport(b.dataset.odExp); }));
    $$('[data-od-act]', root).forEach((b) => b.addEventListener('click', () => {
      closeMenus();
      const a = b.dataset.odAct;
      if (a === 'gallery') { if (typeof window.t365OpenDocTemplates === 'function') window.t365OpenDocTemplates(); }
      else if (a === 'import') $('#odImportInput', root).click();
      else if (a === 'find') toggleFind();
      else if (a === 'table') insertTable();
      else if (a === 'image') $('#odImgInput', root).click();
      else if (a === 'link') insertLink();
      else if (a === 'checklist') insertChecklist();
      else if (a === 'date') exec('insertText', new Date().toLocaleDateString('fr-FR'));
      else if (a === 'pagebreak') exec('insertHTML', '<div style="page-break-after:always;border-top:2px dashed #94a3b8;margin:20px 0;"></div><p></p>');
    }));

    updateOutlineAndStats();
    const ready = Promise.resolve(pendingDraft).then((d) => {
      if (d && typeof d.html === 'string') loadHtml(d.title || 'document', clean(d.html), d);
    }).catch(() => {});

    return { importFile, loadHtml, canReplace, flush, isDirty: () => dirty, saveDocx: () => doExport('docx'), ready };
  };
  // Used by the tests.
  window.t365DocxIo = { exportRealDocx, readRealDocx, htmlToMarkdown, rtfToText };
})();
