/* Toolityy Docs — Traitement de texte complet façon Google Docs / Microsoft Word
 * 100 % local, zéro cloud, zéro IA, export vrai .DOCX (OOXML via JSZip), PDF/Impression, HTML, Markdown, TXT.
 */
(() => {
  'use strict';

  const AUTOSAVE_KEY = 'toolityy_office_docs_v1';
  const DRAFT_STORE_KEY = 'docs_draft';
  const PACKAGE_KEY = 'toolityy_office_docs_pkg_v1'; // the opened .docx file, next to its draft
  const PACKAGE_STORE_KEY = 'docs_package';
  const AUTHOR_KEY = 'toolityy_office_author';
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
  const Lay = () => window.t365DocsLayout || null; // paper, book styles, effects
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
  async function imageForWord(img, lineWidth = CONTENT_PX) {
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
      if (/%$/.test(s)) return name === 'width' ? (parseFloat(s) / 100) * lineWidth : 0;
      return (cssPt(s, 11) || 0) / 0.75 || parseFloat(img.getAttribute(name)) || 0;
    };
    let w = dim('width'), h = dim('height');
    if (w && !h) h = (w * natural[1]) / natural[0];
    else if (h && !w) w = (h * natural[0]) / natural[1];
    else if (!w) [w, h] = natural;
    if (w > lineWidth) { h *= lineWidth / w; w = lineWidth; }
    return { b64, ext, natural, cx: Math.max(1, Math.round(w * 9525)), cy: Math.max(1, Math.round(h * 9525)) };
  }

  // ---------------------------------------------------------------------------
  // XML helpers. The original text of every element is kept, so that what was
  // not edited can be written back character for character.
  // ---------------------------------------------------------------------------
  const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const NS_W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const NS_WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
  const NS_W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
  const NS_W15 = 'http://schemas.microsoft.com/office/word/2012/wordml';
  const NS_MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
  const CT_WORD = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';

  const tokens = () => /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<\/[^>]*>|<(?:[^<>"']+|"[^"]*"|'[^']*')*>/g;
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

  // pos: element -> { s, in, out, e }: start, end of the opening tag, start of the closing tag, end.
  function xmlPart(text, path) {
    const xml = text.replace(/^\ufeff/, '');
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error(`document endommagé (${path})`);
    const spans = [];
    const stack = [];
    const re = tokens();
    for (let m; (m = re.exec(xml));) {
      const t = m[0];
      if (t[1] === '!' || t[1] === '?') continue;
      if (t[1] === '/') { const x = stack.pop(); if (x) { x.out = m.index; x.e = re.lastIndex; } continue; }
      const x = { s: m.index, in: re.lastIndex, out: re.lastIndex, e: re.lastIndex };
      spans.push(x);
      if (!t.endsWith('/>')) stack.push(x);
    }
    const all = doc.getElementsByTagName('*');
    if (all.length !== spans.length) throw new Error(`document illisible (${path})`);
    const pos = new Map();
    for (let i = 0; i < spans.length; i++) pos.set(all[i], spans[i]);
    return { path, xml, root: doc.documentElement, pos };
  }

  // Original text of an element, with the prefixes declared by its ancestors below the root.
  function sliceOf(part, el) {
    const p = part.pos.get(el);
    const xml = part.xml.slice(p.s, p.e);
    const own = part.xml.slice(p.s, p.in);
    let add = '';
    for (let a = el.parentElement; a && a !== part.root; a = a.parentElement) {
      for (const at of a.attributes) {
        if (/^xmlns:/.test(at.name) && !own.includes(`${at.name}=`) && !add.includes(`${at.name}=`)) add += ` ${at.name}="${escXml(at.value)}"`;
      }
    }
    return add ? xml.replace(/^<[^\s/>]+/, (m) => m + add) : xml;
  }

  // Direct children of a fragment, without needing its namespaces.
  function splitKids(xml) {
    const out = [];
    const re = tokens();
    let depth = 0, start = 0, name = '';
    for (let m; (m = re.exec(xml));) {
      const t = m[0];
      if (t[1] === '!' || t[1] === '?') continue;
      if (t[1] === '/') { depth--; if (depth === 1) out.push({ name, xml: xml.slice(start, re.lastIndex) }); continue; }
      if (depth === 1) { start = m.index; name = t.match(/^<(?:[^\s/>:]+:)?([^\s/>]+)/)[1]; }
      if (t.endsWith('/>')) { if (depth === 1) out.push({ name, xml: t }); } else depth++;
    }
    return out;
  }

  const applyEdits = (xml, edits) => {
    const out = [];
    let at = 0;
    for (const [s, e, txt] of edits.slice().sort((a, b) => a[0] - b[0] || b[1] - a[1])) {
      if (s < at) continue; // inside a part already replaced
      out.push(xml.slice(at, s), txt);
      at = e;
    }
    return out.join('') + xml.slice(at);
  };

  // Adds elements at the end of the root of a part.
  const insertEnd = (xml, add) => {
    if (!add) return xml;
    const m = xml.match(/<\/[^<>]+>\s*$/);
    if (m) return xml.slice(0, m.index) + add + xml.slice(m.index);
    const root = xml.match(/<([^\s/>?!]+)(?:[^<>"']+|"[^"]*"|'[^']*')*\/>\s*$/);
    return `${xml.slice(0, xml.lastIndexOf('/>'))}>${add}</${root[1]}>`;
  };
  // Declares the missing prefixes on the root; `skip` are those an old program may ignore.
  const ensureNs = (xml, ns, skip) => {
    if (!ns.w14 && /<w14:/.test(xml)) xml = ensureNs(xml, { w14: NS_W14 }, 'w14'); // text effects
    const re = tokens();
    let m;
    while ((m = re.exec(xml)) && /^<[!?]/.test(m[0]));
    if (!m) return xml;
    let tag = m[0];
    const put = (s) => { tag = tag.replace(/\s*\/?>$/, (e) => ` ${s}${e.trim()}`); };
    for (const [p, uri] of Object.entries(ns)) if (!new RegExp(`\\sxmlns:${p}=`).test(tag)) put(`xmlns:${p}="${uri}"`);
    if (skip) {
      if (!/\sxmlns:mc=/.test(tag)) put(`xmlns:mc="${NS_MC}"`);
      const ig = tag.match(/\smc:Ignorable="([^"]*)"/);
      if (!ig) put(`mc:Ignorable="${skip}"`);
      else if (!ig[1].split(/\s+/).includes(skip)) tag = tag.replace(ig[0], ` mc:Ignorable="${`${ig[1]} ${skip}`.trim()}"`);
    }
    return xml.slice(0, m.index) + tag + xml.slice(m.index + m[0].length);
  };

  const hash = (s) => {
    let a = 0xdeadbeef, b = 0x41c6ce57;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      a = Math.imul(a ^ c, 2654435761);
      b = Math.imul(b ^ c, 1597334677);
    }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
    return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
  };

  // The order of these elements is imposed by the format.
  const RPR_ORDER = 'ins del moveFrom moveTo rStyle rFonts b bCs i iCs caps smallCaps strike dstrike outline shadow emboss imprint noProof snapToGrid vanish webHidden color spacing w kern position sz szCs highlight u effect bdr shd fitText vertAlign rtl cs em lang eastAsianLayout specVanish oMath'.split(' ');
  const PPR_ORDER = 'pStyle keepNext keepLines pageBreakBefore framePr widowControl numPr suppressLineNumbers pBdr shd tabs suppressAutoHyphens kinsoku wordWrap overflowPunct topLinePunct autoSpaceDE autoSpaceDN bidi adjustRightInd snapToGrid spacing ind contextualSpacing mirrorIndents suppressOverlap jc textDirection textAlignment textboxTightWrap outlineLvl divId cnfStyle rPr sectPr'.split(' ');
  const SECT_ORDER = 'headerReference footerReference footnotePr endnotePr type pgSz pgMar paperSrc pgBorders lnNumType pgNumType cols formProt vAlign noEndnote titlePg textDirection bidi rtlGutter docGrid printerSettings sectPrChange'.split(' ');
  const SETTINGS_FIRST = 'writeProtection view zoom removePersonalInformation removeDateAndTime doNotDisplayPageBoundaries displayBackgroundShape printPostScriptOverText printFractionalCharacterWidth printFormsData embedTrueTypeFonts embedSystemFonts saveSubsetFonts saveFormsData mirrorMargins'.split(' ');
  // Replaces some properties (empty text: removes them) and keeps the others.
  const patchProps = (tag, xml, patch, order) => {
    const rank = (n) => { const i = order.indexOf(n); return i >= 0 ? i : /Change$/.test(n) ? 999 : 500; };
    const list = splitKids(xml || `<${tag}/>`).filter((k) => !(k.name in patch));
    for (const [name, x] of Object.entries(patch)) if (x) list.push({ name, xml: x });
    // The effects of Word 2010 and later come after all the others.
    const place = (k) => (/^<w1\d\w*:/.test(k.xml) ? 600 : rank(k.name));
    list.sort((a, b) => place(a) - place(b));
    return list.length ? `<${tag}>${list.map((k) => k.xml).join('')}</${tag}>` : '';
  };

  const inert = (html) => { const d = document.implementation.createHTMLDocument(''); d.body.innerHTML = html; return d.body; };
  const freshState = () => ({ comments: [], deleted: [], notes: {}, parts: {}, header: null, footer: null, orient: null, fmt: null, page: null, book: null });
  const TRACK = /^(ins|del|moveTo|moveFrom)$/;

  // ---------------------------------------------------------------------------
  // Reading of the editor: character format, paragraph properties, fingerprint
  // ---------------------------------------------------------------------------
  const alignOf = (el) => ({ center: 'center', right: 'right', end: 'right', justify: 'both', left: 'left' }[(el.style && el.style.textAlign) || (el.getAttribute('align') || '').toLowerCase()] || (el.tagName === 'CENTER' ? 'center' : undefined));
  // The "increase indent" command of browsers makes a borderless quotation.
  const isQuote = (el) => el.tagName === 'BLOCKQUOTE' && !/border[^;]*none/.test(el.getAttribute('style') || '');

  const styled = (node, fmt, pkg) => {
    const f = { ...fmt };
    const tag = node.tagName.toUpperCase();
    const st = node.style || {};
    if (tag === 'B' || tag === 'STRONG' || tag === 'TH') f.bold = true;
    if (tag === 'I' || tag === 'EM') f.italic = true;
    if (tag === 'U') f.underline = true;
    if (tag === 'S' || tag === 'STRIKE' || (tag === 'DEL' && !node.hasAttribute('data-tc'))) f.strike = true;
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
    if (st.letterSpacing) f.track = cssPt(st.letterSpacing, f.size || 11) || undefined;
    const fx = node.getAttribute('data-fx');
    if (fx && Lay() && Lay().fxParse(fx)) f.fx = fx;
    if (st.fontFamily) f.font = firstFont(st.fontFamily) || f.font;
    if (st.verticalAlign === 'super') f.vert = 'superscript';
    if (st.verticalAlign === 'sub') f.vert = 'subscript';
    if (/text-transform\s*:\s*uppercase/.test(node.getAttribute('style') || '')) f.caps = 'caps';
    if (/font-variant[^;]*:\s*small-caps/.test(node.getAttribute('style') || '')) f.caps = 'smallCaps';
    // The background of a block belongs to the block, not to its text.
    if (!node.matches(BLOCK_SEL) && !/^(TD|TH|TR|TBODY|THEAD)$/.test(tag)) f.bg = cssHex(st.backgroundColor) || f.bg;
    if (tag === 'A' && !(pkg && pkg.raw[node.getAttribute('data-w')])) {
      const href = node.getAttribute('href') || '';
      if (/^(https?:|mailto:|tel:)/i.test(href)) f.link = href;
    }
    return f;
  };

  const cellOf = (el, root) => { for (let a = el.parentElement; a && a !== root; a = a.parentElement) if (/^T[DH]$/.test(a.tagName)) return a; return root; };
  const parents = (el, root) => {
    const out = [];
    const top = cellOf(el, root);
    for (let a = el.parentElement; a && a !== top; a = a.parentElement) out.push(a);
    return out;
  };
  // Numbering that a list item already has in the original file: "id:level".
  const listNum = (li, root, pkg) => {
    const lists = [li.parentElement, ...parents(li.parentElement, root)].filter((a) => /^[UO]L$/.test(a.tagName));
    const lvl = Math.min(8, lists.length - 1);
    const kind = li.parentElement.tagName === 'UL' ? 'u' : 'o';
    for (const a of lists) {
      const m = (a.getAttribute('data-n') || '').match(/^([uo])(\w+)$/);
      if (!m || !pkg || !pkg.levels[m[2]]) continue;
      const fmt = pkg.levels[m[2]][lvl].fmt;
      if ((fmt === 'bullet' || fmt === 'none' ? 'u' : 'o') === kind) return `${m[2]}:${lvl}`;
      if (a === li.parentElement) break;
    }
    return null;
  };
  const leafProps = (el, root, pkg) => {
    const chain = [el, ...parents(el, root)];
    const tag = el.tagName;
    const first = (fn) => { for (const a of chain) { const v = fn(a); if (v) return v; } return undefined; };
    return {
      style: /^H[1-6]$/.test(tag) ? tag : chain.some(isQuote) ? 'Q' : '',
      jc: first(alignOf),
      ind: chain.reduce((n, a) => n + (a.tagName === 'LI' || isQuote(a) ? 0 : twips(a.style && a.style.marginLeft)), 0),
      shd: first((a) => cssHex(a.style && a.style.backgroundColor)),
      num: tag === 'LI' ? listNum(el, root, pkg) || 'new' : ''
    };
  };

  // What the user sees and can change in an element. Placeholders count by their key only.
  const sigNode = (node, top) => {
    if (node.nodeType === 3) return escHtml(node.nodeValue || '');
    if (node.nodeType !== 1) return '';
    const k = node.getAttribute('data-k');
    if (k) return `{${k}}`;
    const tag = node.tagName;
    const at = Array.from(node.attributes).filter((a) => !(top && a.name === 'data-b')).map((a) => `${a.name}="${a.value}"`).sort().join(' ');
    let inner = '';
    const ch = Array.from(node.childNodes);
    ch.forEach((c, i) => {
      if (top && tag === 'LI' && /^[UO]L$/.test(c.nodeName)) { if (ch.slice(i + 1).some((x) => !/^[UO]L$/.test(x.nodeName) && x.textContent)) inner += '{L}'; }
      else inner += sigNode(c, false);
    });
    return `<${tag} ${at}>${inner}</${tag}>`;
  };
  const fingerprint = (el, root) => hash(`${parents(el, root).map((a) => `${a.tagName}[${a.tagName === 'LI' ? '' : a.getAttribute('style') || ''}|${a.getAttribute('data-n') || ''}]`).join('>')}#${sigNode(el, true)}`);
  // Reference state of a container, taken from the page just after it was opened.
  function snapshot(pkg, root) {
    for (const el of root.querySelectorAll('[data-b]')) {
      const u = pkg.units[el.getAttribute('data-b')];
      if (!u || u.sig) continue;
      u.sig = fingerprint(el, root);
      u.props = leafProps(el, root, pkg);
    }
    for (const el of root.querySelectorAll('[data-w]')) {
      const w = pkg.raw[el.getAttribute('data-w')];
      if (w && !w.sig) w.sig = hash(sigNode(el, true));
    }
    for (const el of root.querySelectorAll('[data-f]')) {
      const k = pkg.fmts[el.getAttribute('data-f')];
      const leaf = el.closest('[data-b]');
      if (!k || k.f || !leaf) continue;
      const chain = [];
      for (let a = el; a; a = a.parentElement) { chain.unshift(a); if (a === leaf) break; }
      k.f = chain.reduce((f, a) => styled(a, f, pkg), {});
    }
  }

  // ---------------------------------------------------------------------------
  // Page -> .docx. With `opts.pkg` (an opened file) the original package is
  // completed, otherwise a new one is made.
  // Returns the file, the number of images left out, and whether it changed.
  // ---------------------------------------------------------------------------
  const rise = (nums) => { // positions of the longest increasing series
    const tails = [], prev = [];
    nums.forEach((n, i) => {
      let lo = 0, hi = tails.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (nums[tails[mid]] < n) lo = mid + 1; else hi = mid; }
      if (lo < tails.length && nums[tails[lo]] === n) return; // a copy: the first one counts
      prev[i] = lo ? tails[lo - 1] : -1;
      tails[lo] = i;
    });
    const out = new Set();
    for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = prev[i]) out.add(i);
    return out;
  };
  const stripIds = (xml) => xml.replace(/ (?:w14:(?:paraId|textId)|w:rsid\w*)="[^"]*"/g, '');
  const isTbl = (x) => /^<(?:\w+:)?tbl[\s>]/.test(x.xml);
  const DATA_BINDING = /<w(?:15)?:dataBinding\b[^>]*\/>/g;
  const PAGE_BREAK_P = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';

  async function exportRealDocx(title, editorEl, opts = {}) {
    if (!window.JSZip) throw new Error('JSZip missing');
    const pkg = opts.pkg || null;
    const state = { ...freshState(), ...(opts.state || {}) };
    const roots = opts.roots || [editorEl];
    const MAIN = pkg ? pkg.main.path : 'word/document.xml';
    const geo = state.page || (pkg && pkg.page) || null;
    const book = Lay() ? state.book : null;
    const LINE_TWIPS = geo && Lay() ? Lay().tw(geo.w - geo.i - geo.o) : CONTENT_TWIPS;
    const LINE_PX = geo && Lay() ? Lay().px(geo.w - geo.i - geo.o) : CONTENT_PX;
    const zip = pkg ? await window.JSZip.loadAsync(pkg.bytes) : new window.JSZip();
    const extra = {}; // other edited parts: cid -> element
    if (pkg) {
      await pkg.container('b');
      for (const cid of Object.keys({ ...state.notes, ...state.parts })) await pkg.container(cid);
    }
    for (const [cid, html] of Object.entries({ ...state.notes, ...state.parts })) extra[cid] = inert(html);
    if (state.header !== null) extra.newHeader = inert(state.header);
    if (state.footer !== null) extra.newFooter = inert(state.footer);

    // --- additions to the package
    const newRels = {}; // part -> relations to add
    let relNo = pkg ? pkg.lastRel : 0;
    const addRel = (path, type, target, external) => {
      const id = `rTy${++relNo}`;
      (newRels[path] = newRels[path] || []).push(`<Relationship Id="${id}" Type="${/^http/.test(type) ? type : `${NS_R}/${type}`}" Target="${escXml(target)}"${external ? ' TargetMode="External"' : ''}/>`);
      return id;
    };
    const newTypes = [];
    const newExts = {};
    const nums = []; // one entry per new list, so that each one restarts at 1
    const numBase = pkg ? pkg.lastNum : 0;
    const needStyles = new Set();
    const styleFor = (s) => {
      const want = s === 'Q' ? ['quote', 'citation'] : [`heading ${s[1]}`, `titre ${s[1]}`];
      const id = pkg && want.map((n) => pkg.styleByName[n]).find(Boolean);
      if (id) return id;
      needStyles.add(s);
      return s === 'Q' ? 'Quote' : `Heading${s[1]}`;
    };
    let noteNo = 0;
    let annNo = 900000;

    let missing = 0;
    const images = new Map();
    const bySrc = new Map();
    for (const img of [...roots, ...Object.values(extra)].flatMap((r) => Array.from(r.querySelectorAll('img')))) {
      if (pkg && pkg.raw[img.getAttribute('data-k')]) continue;
      const src = `${img.getAttribute('src')}|${img.getAttribute('style')}|${img.getAttribute('width')}|${img.getAttribute('height')}`;
      if (!bySrc.has(src)) {
        const data = await imageForWord(img, LINE_PX);
        if (data) {
          data.n = bySrc.size + 1;
          data.file = `word/media/${pkg ? `toolityy${relNo}_` : 'image'}${data.n}.${data.ext}`;
          data.rel = {};
          zip.file(data.file, data.b64, { base64: true });
          newExts[data.ext] = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp' }[data.ext];
        }
        bySrc.set(src, data);
      }
      const data = bySrc.get(src);
      if (data) images.set(img, data); else missing++;
    }

    // --- table of contents
    const tocNames = new Map();
    const tocOf = (root) => {
      if (!root.querySelector('[data-toc]')) return;
      for (const h of root.querySelectorAll('h1,h2,h3')) {
        if (!h.textContent.trim() || h.closest('[data-toc],[data-tc="del"]')) continue;
        const u = pkg && pkg.units[h.getAttribute('data-b')];
        const old = u && u.xml.match(/w:name="(_Toc\d+)"/);
        const taken = Array.from(tocNames.values());
        tocNames.set(h, old && !taken.includes(old[1]) ? old[1] : `_Toc9${String(tocNames.size + 1).padStart(8, '0')}`);
      }
    };
    const fld = (t, more = '') => `<w:r><w:fldChar w:fldCharType="${t}"${more}/></w:r>`;
    const instr = (t) => `<w:r><w:instrText xml:space="preserve"> ${t} </w:instrText></w:r>`;
    const cleanText = (el) => { const c = el.cloneNode(true); c.querySelectorAll('[data-tc="del"],[data-k],[data-fn]').forEach((x) => x.remove()); return c.textContent.replace(/\s+/g, ' ').trim(); };
    const tocXml = (el, root) => {
      const heads = Array.from(tocNames.keys()).filter((h) => root.contains(h));
      const pages = (el.getAttribute('data-pages') || '').split(',');
      const st = (l) => { const id = pkg && pkg.styleByName[`toc ${l}`]; return id ? `<w:pStyle w:val="${escXml(id)}"/>` : ''; };
      const start = `${fld('begin', ' w:dirty="true"')}${instr('TOC \\o "1-3" \\h \\z \\u')}${fld('separate')}`;
      const lines = heads.map((h, i) => {
        const l = Number(h.tagName[1]);
        const a = tocNames.get(h);
        return `<w:p><w:pPr>${st(l)}<w:tabs><w:tab w:val="right" w:leader="dot" w:pos="${LINE_TWIPS - 10}"/></w:tabs>${l > 1 ? `<w:ind w:left="${(l - 1) * 220}"/>` : ''}</w:pPr>${i ? '' : start}<w:hyperlink w:anchor="${a}" w:history="1"><w:r><w:t xml:space="preserve">${escXml(cleanText(h))}</w:t></w:r><w:r><w:tab/></w:r>${fld('begin')}${instr(`PAGEREF ${a} \\h`)}${fld('separate')}<w:r><w:t>${parseInt(pages[i], 10) || 1}</w:t></w:r>${fld('end')}</w:hyperlink></w:p>`;
      });
      if (!lines.length) lines.push(`<w:p>${start}<w:r><w:t>Aucun titre dans ce document.</w:t></w:r></w:p>`);
      return `<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent><w:p><w:r><w:rPr><w:b/><w:sz w:val="28"/></w:rPr><w:t>Table des matières</w:t></w:r></w:p>${lines.join('')}<w:p>${fld('end')}</w:p></w:sdtContent></w:sdt>`;
    };
    const addBookmark = (xml, name) => {
      if (xml.includes(`w:name="${name}"`)) return xml;
      const id = ++annNo;
      const s = `<w:bookmarkStart w:id="${id}" w:name="${name}"/>`;
      const at = xml.match(/^<w:p(?:\s[^>]*)?>(?:<w:pPr>[\s\S]*?<\/w:pPr>(?!<\/w:pPrChange>)|<w:pPr\/>)?/);
      if (!at || !xml.endsWith('</w:p>')) return xml;
      return `${at[0]}${s}${xml.slice(at[0].length, -6)}<w:bookmarkEnd w:id="${id}"/></w:p>`;
    };

    // --- character properties
    const rPr = (f) => {
      const p = [];
      if (f.font) p.push(`<w:rFonts w:ascii="${escXml(f.font)}" w:hAnsi="${escXml(f.font)}" w:cs="${escXml(f.font)}"/>`);
      if (f.bold !== undefined) p.push(f.bold ? '<w:b/>' : '<w:b w:val="0"/>');
      if (f.italic !== undefined) p.push(f.italic ? '<w:i/>' : '<w:i w:val="0"/>');
      if (f.caps) p.push(`<w:${f.caps}/>`);
      if (f.strike) p.push('<w:strike/>');
      if (f.color || f.link) p.push(`<w:color w:val="${f.color || '0563C1'}"/>`);
      if (f.track) p.push(`<w:spacing w:val="${Math.round(f.track * 20)}"/>`);
      if (f.size) p.push(`<w:sz w:val="${Math.round(f.size * 2)}"/><w:szCs w:val="${Math.round(f.size * 2)}"/>`);
      if (f.underline || f.link) p.push('<w:u w:val="single"/>');
      if (f.bg) p.push(`<w:shd w:val="clear" w:color="auto" w:fill="${f.bg}"/>`);
      if (f.vert) p.push(`<w:vertAlign w:val="${f.vert}"/>`);
      if (f.fx) p.push(Lay().fxXml(f.fx));
      return p.length ? `<w:rPr>${p.join('')}</w:rPr>` : '';
    };
    // Keeps the original properties and changes only what the user changed.
    const runProps = (f, fk) => {
      const o = pkg && pkg.fmts[fk];
      if (!o || !o.f) {
        if (!pkg) return rPr(f);
        const g = { ...f };
        if (g.font === pkg.base.font) delete g.font;
        if (g.size === (pkg.base.size || 10)) delete g.size;
        return rPr(g);
      }
      const p = {};
      const diff = (k) => f[k] !== o.f[k];
      if (diff('font')) p.rFonts = f.font ? `<w:rFonts w:ascii="${escXml(f.font)}" w:hAnsi="${escXml(f.font)}" w:cs="${escXml(f.font)}"/>` : '';
      if (diff('bold')) { p.b = f.bold ? '<w:b/>' : '<w:b w:val="0"/>'; p.bCs = ''; }
      if (diff('italic')) { p.i = f.italic ? '<w:i/>' : '<w:i w:val="0"/>'; p.iCs = ''; }
      if (diff('caps')) { p.caps = f.caps === 'caps' ? '<w:caps/>' : ''; p.smallCaps = f.caps === 'smallCaps' ? '<w:smallCaps/>' : ''; }
      if (diff('strike')) { p.strike = f.strike ? '<w:strike/>' : '<w:strike w:val="0"/>'; p.dstrike = ''; }
      if (diff('color') || diff('link')) p.color = `<w:color w:val="${f.color || (f.link ? '0563C1' : 'auto')}"/>`;
      if (diff('size')) { p.sz = f.size ? `<w:sz w:val="${Math.round(f.size * 2)}"/>` : ''; p.szCs = f.size ? `<w:szCs w:val="${Math.round(f.size * 2)}"/>` : ''; }
      if (diff('underline') || diff('link')) p.u = `<w:u w:val="${f.underline || f.link ? 'single' : 'none'}"/>`;
      if (diff('bg')) { p.highlight = ''; p.shd = `<w:shd w:val="clear" w:color="auto" w:fill="${f.bg || 'auto'}"/>`; }
      if (diff('vert')) p.vertAlign = `<w:vertAlign w:val="${f.vert || 'baseline'}"/>`;
      if (diff('track')) p.spacing = f.track ? `<w:spacing w:val="${Math.round(f.track * 20)}"/>` : '';
      if (diff('fx')) {
        const x = patchProps('w:rPr', o.raw, { ...p, glow: '', shadow: '', textOutline: '', textFill: '' }, RPR_ORDER) || '<w:rPr></w:rPr>';
        return f.fx ? x.replace(/(<w:rPrChange\b[\s\S]*)?<\/w:rPr>$/, (m) => Lay().fxXml(f.fx) + m) : x;
      }
      return Object.keys(p).length ? patchProps('w:rPr', o.raw, p, RPR_ORDER) : o.raw;
    };
    const mark = (name, el, end) => {
      const d = el.getAttribute('data-d') || '';
      return `<w:${name} w:id="${parseInt(el.getAttribute('data-i'), 10) || ++annNo}" w:author="${escXml(el.getAttribute('data-a') || 'Auteur')}"${/^[\dT:.Z+-]+$/.test(d) ? ` w:date="${d}"` : ''}${end}`;
    };

    const BR = '<w:r><w:br/></w:r>';

    // Writes the content of `root`, one container of the part `path`.
    // Each piece: { xml, idx, same }, idx being its place in the original container.
    const writeContainer = (root, cid, path) => {
      const plan = new Map();
      if (pkg) {
        const els = Array.from(root.querySelectorAll('[data-b]')).filter((e) => (pkg.units[e.getAttribute('data-b')] || {}).cid === cid);
        const unit = (e) => pkg.units[e.getAttribute('data-b')];
        const line = rise(els.map((e) => unit(e).n));
        const taken = new Set(Array.from(line).map((i) => unit(els[i])));
        els.forEach((e, i) => {
          const u = unit(e);
          let first = line.has(i);
          if (!first && !taken.has(u)) { first = true; taken.add(u); }
          plan.set(e, { unit: u, first, anchor: line.has(i), same: u.type === 'raw' || (Boolean(u.sig) && fingerprint(e, root) === u.sig) });
        });
      }
      let delDepth = 0;
      const lists = new Map();
      const newNum = (el, env) => {
        if (!lists.has(el)) {
          const ordered = el.tagName === 'OL';
          nums.push({ fmt: ordered ? OL_FORMATS[el.getAttribute('type')] || 'decimal' : 'bullet', start: ordered ? parseInt(el.getAttribute('start'), 10) || 1 : 1 });
          lists.set(el, String(numBase + nums.length));
        }
        return lists.get(el);
      };

      const hyperlink = (href) => `<w:hyperlink r:id="${addRel(path, 'hyperlink', href, true)}">`;

      // Turns the content of an element into paragraphs and tables pushed in out.
      const walkBlocks = (container, fmt, env, out) => {
        let runs = [];
        let atStart = true; // or after a space: HTML shows only one
        let sect = '';
        const wraps = [];
        const push = (xml, f) => {
          if (!f || !f.link) { runs.push(xml); return; }
          // A tracked change cannot contain a link: the link contains it.
          if (wraps.length && wraps.every((x) => x.track)) {
            const open = wraps.map((x) => x.open()).join(''), close = wraps.slice().reverse().map((x) => x.close).join('');
            runs.push(`${close}${hyperlink(f.link)}${open}${xml}${close}</w:hyperlink>${wraps.map((x) => x.open()).join('')}`);
          } else runs.push(`${hyperlink(f.link)}${xml}</w:hyperlink>`);
        };
        const paragraph = (force) => {
          if (runs[runs.length - 1] === BR) runs.pop(); // a last <br> shows nothing
          else if (runs.length <= wraps.length && !force && !sect) return;
          const numbered = env.num && !env.num.used;
          const base = env.base;
          const tcMark = env.mark ? `<w:rPr>${mark(env.mark.getAttribute('data-pm') === 'd' ? 'del' : 'ins', env.mark, '/>')}</w:rPr>` : '';
          let open = '<w:p>', ppr = '';
          if (base) {
            const u = base.unit;
            const old = u.props || {};
            const cur = base.props;
            const patch = { sectPr: sect };
            if (base.first && !base.used) open = u.open;
            else patch.pageBreakBefore = '';
            if (cur.style !== old.style) { patch.pStyle = cur.style ? `<w:pStyle w:val="${escXml(styleFor(cur.style))}"/>` : ''; patch.outlineLvl = ''; }
            if (cur.jc !== old.jc) patch.jc = `<w:jc w:val="${cur.jc || 'left'}"/>`;
            if (cur.ind !== old.ind) patch.ind = `<w:ind w:left="${cur.ind}"/>`;
            if (cur.shd !== old.shd) patch.shd = `<w:shd w:val="clear" w:color="auto" w:fill="${cur.shd || 'auto'}"/>`;
            if (env.num && !numbered) { patch.numPr = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="0"/></w:numPr>'; patch.ind = `<w:ind w:left="${720 * (env.num.lvl + 1)}"/>`; }
            else if (cur.num !== old.num || cur.num === 'new') {
              patch.numPr = env.num ? `<w:numPr><w:ilvl w:val="${env.num.lvl}"/><w:numId w:val="${env.num.id()}"/></w:numPr>` : '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="0"/></w:numPr>';
              if (cur.ind === old.ind) patch.ind = '';
            }
            const kidsOf = splitKids(u.pPr || '<w:pPr/>');
            const oldR = kidsOf.find((k) => k.name === 'rPr');
            if ((oldR && /<w:(ins|del|moveFrom|moveTo)[\s/>]/.test(oldR.xml)) || env.mark) {
              patch.rPr = patchProps('w:rPr', oldR && oldR.xml, { ins: '', del: '', moveFrom: '', moveTo: '', ...(env.mark ? { ins: splitKids(tcMark)[0].xml } : {}) }, RPR_ORDER);
            }
            ppr = patchProps('w:pPr', u.pPr, patch, PPR_ORDER);
            base.used = true;
          } else {
            const p = [];
            if (env.style) p.push(`<w:pStyle w:val="${escXml(styleFor(env.style))}"/>`);
            if (numbered) p.push(`<w:numPr><w:ilvl w:val="${env.num.lvl}"/><w:numId w:val="${env.num.id()}"/></w:numPr>`);
            if (env.shd) p.push(`<w:shd w:val="clear" w:color="auto" w:fill="${env.shd}"/>`);
            if (env.compact) p.push('<w:spacing w:after="0"/>');
            const ind = env.num ? (numbered ? 0 : 720 * (env.num.lvl + 1)) : env.ind;
            if (ind) p.push(`<w:ind w:left="${ind}"/>`);
            if (env.jc) p.push(`<w:jc w:val="${env.jc}"/>`);
            p.push(tcMark, sect);
            ppr = p.some(Boolean) ? `<w:pPr>${p.join('')}</w:pPr>` : '';
          }
          out.push({ xml: `${open}${ppr}${runs.join('')}${wraps.slice().reverse().map((x) => x.close).join('')}</w:p>` });
          runs = wraps.map((x) => x.open());
          sect = '';
          atStart = true;
          if (env.num) env.num.used = true;
        };

        const textRun = (txt, f, fk) => {
          const t = delDepth ? 'delText' : 't';
          const body = txt.split(/([\t\n\u2011\u00ad])/).filter(Boolean).map((s) => ({ '\t': '<w:tab/>', '\n': '<w:br/>', '\u2011': '<w:noBreakHyphen/>', '\u00ad': '<w:softHyphen/>' }[s] || `<w:${t} xml:space="preserve">${escXml(s)}</w:${t}>`)).join('');
          push(`<w:r>${runProps(f, fk)}${body}</w:r>`, f);
        };
        const wrapIn = (open, close, track, node, f, fk) => {
          wraps.push({ open, close, track });
          const first = open();
          runs.push(first);
          for (const ch of node.childNodes) inline(ch, f, fk);
          wraps.pop();
          if (runs[runs.length - 1] === first) runs.pop(); else runs.push(close);
        };

        const inline = (node, f, fk) => {
          if (node.nodeType === 3) {
            let txt = node.nodeValue || '';
            if (!env.pre) {
              txt = txt.replace(/[ \t\r\n\f]+/g, ' ');
              if (atStart) txt = txt.replace(/^ /, '');
            }
            if (!txt) return;
            atStart = !env.pre && txt.endsWith(' ');
            textRun(txt, f, fk);
            return;
          }
          if (node.nodeType !== 1) return;
          const tag = node.tagName.toUpperCase();
          if (/^(SCRIPT|STYLE|TEMPLATE)$/.test(tag)) return;
          const at = (n) => node.getAttribute(n);
          // Placeholders: only the key comes from the page, the XML from the opened file.
          const raw = pkg && pkg.raw[at('data-k')];
          if (raw && raw.path === path) {
            if (raw.kind === 'sect') sect = raw.xml; else runs.push(raw.xml);
            atStart = false;
            return;
          }
          const id = (n) => parseInt(at(n), 10);
          if (node.hasAttribute('data-cs')) { runs.push(`<w:commentRangeStart w:id="${id('data-cs') || 0}"/>`); return; }
          if (node.hasAttribute('data-ce')) { runs.push(`<w:commentRangeEnd w:id="${id('data-ce') || 0}"/>`); return; }
          if (node.hasAttribute('data-cr')) { runs.push(`<w:r><w:commentReference w:id="${id('data-cr') || 0}"/></w:r>`); return; }
          if (/^f\d+$/.test(at('data-fn') || '')) { runs.push(`<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="${at('data-fn').slice(1)}"/></w:r>`); atStart = false; return; }
          if (/^(PAGE|NUMPAGES)$/.test(at('data-pg') || '')) { runs.push(`<w:fldSimple w:instr=" ${at('data-pg')} "><w:r>${runProps(f, fk)}<w:t>1</w:t></w:r></w:fldSimple>`); atStart = false; return; }
          if (node.hasAttribute('data-pb')) { runs.push('<w:r><w:br w:type="page"/></w:r>'); atStart = true; return; }
          if (node.hasAttribute('data-sect') || node.classList.contains('od-inv')) return;
          if (tag === 'BR') { runs.push(BR); atStart = true; return; }
          if (tag === 'IMG') {
            const im = images.get(node);
            if (!im) {
              runs.push(`<w:r><w:t xml:space="preserve">[Image non incluse${node.alt ? ` : ${escXml(node.alt)}` : ''}]</w:t></w:r>`);
            } else {
              const alt = escXml(node.alt || `Image ${im.n}`);
              const rid = im.rel[path] || (im.rel[path] = addRel(path, 'image', /^word\/[^/]+$/.test(path) ? im.file.slice(5) : `/${im.file}`));
              const pid = pkg ? 700000 + (++annNo % 100000) : im.n;
              const full = geo && node.closest('[data-full]');
              const side = !full && /^(left|right)$/.test(at('data-fl') || '') ? at('data-fl') : '';
              let { cx, cy } = im, crop = '';
              if (full) {
                cx = Math.round(geo.w * 36000); cy = Math.round(geo.h * 36000);
                const mine = im.natural[0] / im.natural[1], want = geo.w / geo.h, cutBy = Math.round((1 - (mine > want ? want / mine : mine / want)) * 50000);
                if (cutBy > 0) crop = mine > want ? `<a:srcRect l="${cutBy}" r="${cutBy}"/>` : `<a:srcRect t="${cutBy}" b="${cutBy}"/>`;
              }
              const frame = at('data-fr');
              const shape = { round: 'roundRect', circle: 'ellipse' }[frame] || 'rect';
              const more = frame === 'border' ? '<a:ln w="19050"><a:solidFill><a:srgbClr val="334155"/></a:solidFill></a:ln>' : frame === 'shadow' ? '<a:effectLst><a:outerShdw blurRad="76200" dist="50800" dir="2700000" algn="tl" rotWithShape="0"><a:srgbClr val="000000"><a:alpha val="35000"/></a:srgbClr></a:outerShdw></a:effectLst>' : '';
              const picture = `<wp:docPr id="${pid}" name="Image ${im.n}" descr="${alt}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${pid}" name="Image ${im.n}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rid}"/>${crop}<a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="${shape}">${frame === 'round' ? '<a:avLst><a:gd name="adj" fmla="val 6000"/></a:avLst>' : '<a:avLst/>'}</a:prstGeom>${more}</pic:spPr></pic:pic></a:graphicData></a:graphic>`;
              const extent = `<wp:extent cx="${cx}" cy="${cy}"/>`;
              const anchor = (behind, h, v, wrapXml) => `<wp:anchor distT="0" distB="72000" distL="${side === 'right' ? 144000 : 0}" distR="${side === 'left' ? 144000 : 0}" simplePos="0" relativeHeight="${251658240 + im.n}" behindDoc="${behind}" locked="0" layoutInCell="1" allowOverlap="${behind}"><wp:simplePos x="0" y="0"/>${h}${v}${extent}<wp:effectExtent l="0" t="0" r="0" b="0"/>${wrapXml}${picture}</wp:anchor>`;
              const zero = '<wp:posOffset>0</wp:posOffset>';
              const drawing = full ? anchor(1, `<wp:positionH relativeFrom="page">${zero}</wp:positionH>`, `<wp:positionV relativeFrom="page">${zero}</wp:positionV>`, '<wp:wrapNone/>')
                : side ? anchor(0, `<wp:positionH relativeFrom="column"><wp:align>${side}</wp:align></wp:positionH>`, `<wp:positionV relativeFrom="paragraph">${zero}</wp:positionV>`, '<wp:wrapSquare wrapText="bothSides"/>')
                  : `<wp:inline distT="0" distB="0" distL="0" distR="0">${extent}${picture}</wp:inline>`;
              push(`<w:r><w:drawing>${drawing}</w:drawing></w:r>`, f);
            }
            atStart = false;
            return;
          }
          if (node.matches(BLOCK_SEL) || node.querySelector(BLOCK_SEL)) {
            paragraph(false);
            block(node, f, fk);
            return;
          }
          const next = styled(node, f, pkg);
          const key = pkg && pkg.fmts[at('data-f')] ? at('data-f') : fk;
          const tc = at('data-tc');
          if (TRACK.test(tc || '')) {
            if (tc === 'del') delDepth++;
            wrapIn(() => mark(tc, node, '>'), `</w:${tc}>`, true, node, next, key);
            if (tc === 'del') delDepth--;
            return;
          }
          const w = pkg && pkg.raw[at('data-w')];
          if (w && w.open && w.path === path) {
            let used = false;
            // Word would put the linked value back over the edited text.
            const first = w.sig === hash(sigNode(node, true)) ? w.open : w.open.replace(DATA_BINDING, '');
            wrapIn(() => { const o = used ? first.replace(/<w:id w:val="[^"]*"\/>/, '') : first; used = true; return o; }, w.close, false, node, next, key);
            return;
          }
          for (const ch of node.childNodes) inline(ch, next, key);
        };

        const list = (el, f, lvl) => {
          if (env.num && !env.num.used) paragraph(true);
          const lf = styled(el, f, pkg);
          for (const li of el.children) {
            const tag = li.tagName.toUpperCase();
            if (tag === 'UL' || tag === 'OL') { list(li, lf, Math.min(8, lvl + 1)); continue; }
            const pl = plan.get(li);
            if (pl && pl.same) {
              out.push({ xml: pl.first ? pl.unit.xml : stripIds(pl.unit.xml), idx: pl.anchor ? pl.unit.idx : undefined, owner: pl.unit.owner, same: pl.first });
              for (const c of li.children) if (/^[UO]L$/.test(c.tagName)) list(c, lf, Math.min(8, lvl + 1));
              continue;
            }
            const known = tag === 'LI' && listNum(li, root, pkg);
            const num = { id: () => (known ? known.split(':')[0] : newNum(el)), lvl, used: /list-style[^;]*none/.test(li.getAttribute('style') || '') };
            if (!pkg) newNum(el);
            const before = out.length;
            walkBlocks(li, pl ? styled(li, {}, pkg) : styled(li, lf, pkg), {
              ...env, style: null, num, lvl, pre: li.hasAttribute('data-b'), mark: li.hasAttribute('data-pm') ? li : null,
              base: pl ? { ...pl, props: leafProps(li, root, pkg), used: false } : null
            }, out);
            if (pl && pl.anchor && out[before]) { out[before].idx = pl.unit.idx; out[before].owner = pl.unit.owner; }
          }
        };

        // A known table: only the changed cells are written again.
        const knownTable = (el, u) => {
          const rows = Array.from(el.rows);
          const at = rows.map((r) => u.rows.indexOf(r.getAttribute('data-r')));
          const ok = rows.length && at.every((x, i) => x >= 0 && (!i || x > at[i - 1]))
            && (rows.length === u.rows.length || !u.merged)
            && rows.every((r) => { const c = pkg.rows[r.getAttribute('data-r')].cells; return r.cells.length >= c.length && Array.from(r.cells).filter((x) => x.hasAttribute('data-c')).map((x) => x.getAttribute('data-c')).join() === c.join() && Array.from(r.cells).every((x) => x.hasAttribute('data-c') || !x.textContent.trim()); });
          if (!ok) return null;
          const part = u.part;
          const zero = part.pos.get(u.el).s;
          const edits = [];
          const cut = (e, txt) => { const p = part.pos.get(e); edits.push([p.s - zero, p.e - zero, txt]); };
          u.rows.forEach((k, i) => { if (!at.includes(i)) cut(pkg.rows[k].el, ''); });
          for (const r of rows) {
            const row = pkg.rows[r.getAttribute('data-r')];
            if (row.marks.length && !r.hasAttribute('data-rt')) row.marks.forEach((m) => cut(m, ''));
            for (const td of r.cells) {
              const c = pkg.cells[td.getAttribute('data-c')];
              if (!c) continue;
              const res = cell(td, td.getAttribute('data-c'));
              if (!res.same) edits.push([c.from - zero, c.to - zero, res.xml]);
            }
          }
          const p = part.pos.get(u.el);
          return applyEdits(part.xml.slice(p.s, p.e), edits);
        };
        const cell = (td, key, f = {}) => {
          const cellOut = [];
          walkBlocks(td, styled(td, f, pkg), { jc: alignOf(td), compact: true, lvl: -1 }, cellOut);
          const res = weave(cellOut, key);
          return res;
        };

        const table = (el, f, u) => {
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
            if (m && !widths[x.at]) widths[x.at] = (parseFloat(m[1]) / 100) * LINE_TWIPS;
          }
          const free = widths.filter((w) => !w).length;
          const left = Math.max(0, LINE_TWIPS - widths.reduce((a, b) => a + b, 0));
          const grid2 = widths.map((w) => Math.max(200, Math.round(w || left / free)));
          const bordered = el.hasAttribute('border') || Array.from(el.querySelectorAll('td,th')).some((td) => /border(-(top|left|right|bottom))?\s*:(?!\s*(none|0))/.test(td.getAttribute('style') || ''));
          const side = (n) => `<w:${n} w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>`;
          const borders = bordered ? `<w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(side).join('')}</w:tblBorders>` : '';
          const body = lines.filter((l) => l.length).map((line) => `<w:tr>${line.map((x) => {
            const w = grid2.slice(x.at, x.at + x.span).reduce((a, b) => a + b, 0);
            const span = x.span > 1 ? `<w:gridSpan w:val="${x.span}"/>` : '';
            if (x.cont) return `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${span}<w:vMerge/></w:tcPr><w:p/></w:tc>`;
            const bg = cssHex(x.td.style.backgroundColor) || cssHex(x.tr.style.backgroundColor);
            const key = x.td.getAttribute('data-c');
            const old = pkg && pkg.cells[key];
            const content = cell(x.td, old ? key : null, old ? {} : styled(x.tr, f, pkg)).xml;
            // A cell of the original file keeps its borders, colours and margins.
            const more = old ? splitKids(old.tcPr || '<w:tcPr/>').filter((k) => !/^(tcW|gridSpan|vMerge|hMerge|shd|cnfStyle|tcPrChange|cellIns|cellDel|cellMerge)$/.test(k.name)) : [];
            const bord = more.filter((k) => k.name === 'tcBorders').map((k) => k.xml).join('');
            const rest = more.filter((k) => k.name !== 'tcBorders').map((k) => k.xml).join('');
            return `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${span}${x.open ? '<w:vMerge w:val="restart"/>' : ''}${bord}${bg ? `<w:shd w:val="clear" w:color="auto" w:fill="${bg}"/>` : ''}${rest}</w:tcPr>${content}</w:tc>`;
          }).join('')}</w:tr>`).join('');
          // Two tables in a row would be merged by Word.
          if (!u && out.length && isTbl(out[out.length - 1])) out.push({ xml: '<w:p/>' });
          const pr = (u && u.tblPr) || `<w:tblPr><w:tblW w:w="${grid2.reduce((a, b) => a + b, 0)}" w:type="dxa"/>${borders}<w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr>`;
          out.push({ xml: `<w:tbl>${pr}<w:tblGrid>${grid2.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>${body}</w:tbl>` });
        };

        const pageBreak = () => out.push({ xml: PAGE_BREAK_P });

        const block = (el, f, fk) => {
          const tag = el.tagName.toUpperCase();
          if (el.hasAttribute('data-toc')) { out.push({ xml: tocXml(el, root) }); return; }
          const afterBreak = out.length && out[out.length - 1].xml === PAGE_BREAK_P;
          // This title starts a page by itself: another break would leave a blank page.
          if (tag === 'H1' && book && book.chapter && afterBreak) out.pop();
          if (el.hasAttribute('data-full')) { // a picture that covers its own page
            if (out.length && !afterBreak) pageBreak();
            const at0 = out.length;
            walkBlocks(el, f, { ...env, jc: undefined, ind: undefined }, out);
            const next = el.nextElementSibling;
            if (out.length > at0 && next && !(next.tagName === 'H1' && book && book.chapter)) pageBreak();
            return;
          }
          const pl = plan.get(el);
          const before = out.length;
          const tocName = tocNames.get(el);
          if (pl) {
            const u = pl.unit;
            let xml = pl.same ? u.xml : tag === 'TABLE' && u.type === 'tbl' ? knownTable(el, u) : null;
            if (xml !== null) {
              const keep = pl.same && pl.first;
              if (!pl.first) xml = stripIds(xml);
              const x2 = tocName ? addBookmark(xml, tocName) : xml;
              out.push({ xml: x2, idx: pl.anchor ? u.idx : undefined, owner: u.owner, same: keep && x2 === xml });
              return;
            }
          }
          const css = el.getAttribute('style') || '';
          const known = pl && pl.unit.type === 'p';
          if (/break-before\s*:\s*(always|page)/.test(css) && !(known && /pageBreakBefore/.test(pl.unit.pPr))) pageBreak();
          if (tag === 'TABLE') table(el, styled(el, f, pkg), pl && pl.unit);
          else if (tag === 'UL' || tag === 'OL') list(el, f, env.lvl === undefined ? 0 : Math.min(8, env.lvl + 1));
          else if (tag === 'HR') out.push({ xml: '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="CBD5E1"/></w:pBdr></w:pPr></w:p>' });
          else {
            const empty = !el.textContent.trim() && !el.querySelector('img,table,hr,br,[data-k]');
            const breaks = /break-after\s*:\s*(always|page)/.test(css);
            if (!(empty && breaks)) {
              const next = { ...env, jc: alignOf(el) || env.jc, ind: (env.ind || 0) + (isQuote(el) ? 0 : twips(el.style && el.style.marginLeft)) || undefined };
              if (/^H[1-6]$/.test(tag)) next.style = tag;
              if (isQuote(el)) next.style = 'Q';
              const own = cssHex(el.style && el.style.backgroundColor);
              if (own) next.shd = own;
              if (el.hasAttribute('data-b')) next.pre = true;
              if (el.hasAttribute('data-pm')) next.mark = el;
              if (known) next.base = { ...pl, props: leafProps(el, root, pkg), used: false };
              walkBlocks(el, known ? styled(el, {}, pkg) : styled(el, f, pkg), next, out);
              // An empty paragraph is a blank line that the user wants to keep.
              if (out.length === before && tag === 'P' && !(env.num && !env.num.used)) out.push({ xml: '<w:p/>' });
            }
            if (breaks) pageBreak();
          }
          if (tocName && out[before]) out[before].xml = addBookmark(out[before].xml, tocName);
          if (pl && pl.anchor && out[before]) {
            out[before].idx = pl.unit.idx;
            out[before].owner = pl.unit.owner;
            if (out.length - before > 1) { out[out.length - 1].last = pl.unit.idx; out[out.length - 1].owner = pl.unit.owner; out[before].multi = true; }
          }
          // Drop cap: Word keeps the first letter in a small frame of its own.
          const lines = parseInt(el.getAttribute('data-cap'), 10);
          if (tag === 'P' && lines >= 2 && lines <= 5 && out[before]) {
            let letter = '';
            const rest = out[before].xml.replace(/(<w:t(?: [^>]*)?>)((?:[«“"'’]\s*)?[^\s<&])/, (m, open, l) => { letter = l; return open; });
            const size = (state.book && state.book.body && state.book.size) || 11, high = size * ((state.book && state.book.body && state.book.line) || 1.3) * lines;
            const font = state.book && state.book.body && state.book.font;
            if (letter) {
              out[before].xml = rest;
              out.splice(before, 0, { xml: `<w:p><w:pPr><w:keepNext/><w:framePr w:dropCap="drop" w:lines="${lines}" w:wrap="around" w:vAnchor="text" w:hAnchor="text"/><w:spacing w:before="0" w:after="0" w:line="${Math.round(high * 20)}" w:lineRule="exact"/><w:textAlignment w:val="baseline"/></w:pPr><w:r><w:rPr>${font ? `<w:rFonts w:ascii="${escXml(font)}" w:hAnsi="${escXml(font)}"/>` : ''}<w:position w:val="-${Math.max(2, Math.round(size * 0.5))}"/><w:sz w:val="${Math.round(high * 2.1)}"/></w:rPr><w:t>${letter}</w:t></w:r></w:p>` });
            }
          }
        };

        for (const ch of container.childNodes) inline(ch, fmt);
        if (runs.length || sect || (container.tagName === 'LI' && env.num && !env.num.used)) paragraph(true);
        else if (env.base && !env.base.used && container !== root && /^(P|H[1-6]|DIV)$/.test(container.tagName) && !container.querySelector(BLOCK_SEL)) paragraph(true);
      };

      // Puts back what has no place on the page (bookmarks between paragraphs,
      // content controls...) around the blocks it was next to.
      const weave = (out, owner) => {
        const own = (pkg && pkg.owners[owner]) || null;
        if (own && own.visible.length === out.length && out.every((x, i) => x.same && x.owner === owner && x.idx === own.visible[i])) return { xml: own.region, same: true };
        const hidden = own ? own.hidden : [];
        const res = [];
        let h = 0;
        const put = (t) => {
          if (t.pair !== undefined && t.close) {
            const at = res.map((x) => x.token).lastIndexOf(t.pair);
            if (at === res.length - 1) { res.pop(); return; } // nothing left inside
            // Word would put the linked value back over the edited text.
            if (at >= 0 && res.slice(at).some((x) => x.gen)) res[at].xml = res[at].xml.replace(DATA_BINDING, '');
          }
          res.push({ xml: t.xml, token: t.close ? undefined : t.pair });
        };
        for (const x of out) {
          const mine = own && x.owner === owner;
          if (mine && x.idx !== undefined) while (h < hidden.length && hidden[h].idx < x.idx) put(hidden[h++]);
          res.push({ xml: x.xml, gen: !x.same });
          const end = mine ? (x.last !== undefined ? x.last : x.multi ? undefined : x.idx) : undefined;
          if (end !== undefined) for (let j = end + 1; h < hidden.length && hidden[h].close && hidden[h].idx === j; j++) put(hidden[h++]);
        }
        while (h < hidden.length) put(hidden[h++]);
        if (!out.length || isTbl(out[out.length - 1])) res.push({ xml: '<w:p/>' });
        return { xml: res.map((x) => x.xml).join(''), same: false };
      };

      const out = [];
      walkBlocks(root, {}, {}, out);
      return weave(out, cid);
    };

    // --- main text
    let docXml;
    let changed = true;
    let clones = [];
    roots.forEach(tocOf);
    const pieces = roots.map((r) => writeContainer(r, 'b', MAIN));
    const sectNew = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>';
    const body = pieces.map((p) => p.xml).join(PAGE_BREAK_P);
    if (pkg) {
      const { xml } = pkg.main;
      changed = pieces.length > 1 || !pieces[0].same;
      docXml = changed ? xml.slice(0, pkg.bodyFrom) + body + xml.slice(pkg.bodyTo) : xml;
    } else {
      docXml = `${HEAD}<w:document xmlns:w="${NS_W}" xmlns:r="${NS_R}" xmlns:wp="${NS_WP}"><w:body>${body}${sectNew}</w:body></w:document>`;
    }

    const comments = [...(pkg ? pkg.comments : []), ...state.comments].filter((c) => !state.deleted.includes(c.id));
    if (state.deleted.length || state.comments.length) changed = true;
    if (changed) {
      docXml = ensureNs(docXml, !pkg ? {} : { w: NS_W, ...(/\br:(id|embed)=/.test(body) ? { r: NS_R } : {}), ...(/<wp:/.test(body) ? { wp: NS_WP } : {}) });
      const r = repairBody(docXml, new Set(comments.map((c) => String(c.id))), () => ++noteNo + Math.max(0, ...(pkg ? pkg.noteIds : [0]), ...Object.keys(state.notes).map((k) => parseInt(k.slice(1), 10) || 0)));
      docXml = r.xml;
      clones = r.clones;
    }
    if (state.fmt && /<w:\w+PrChange\b/.test(docXml)) { docXml = settleFormats(docXml, state.fmt); changed = true; }
    if (state.page || book) changed = true;
    if (state.orient && !state.page) {
      const wide = state.orient === 'landscape';
      const turn = (tag) => {
        const g = (n) => parseInt((tag.match(new RegExp(`w:${n}="(\\d+)"`)) || [])[1], 10);
        const a = g('w') || 11906, b = g('h') || 16838;
        const rest = tag.replace(/\sw:(w|h|orient)="[^"]*"/g, '').replace(/^<w:pgSz|\/>$/g, '');
        return `<w:pgSz w:w="${wide ? Math.max(a, b) : Math.min(a, b)}" w:h="${wide ? Math.min(a, b) : Math.max(a, b)}"${wide ? ' w:orient="landscape"' : ''}${rest}/>`;
      };
      docXml = docXml.replace(/<w:pgSz\b[^>]*\/>/g, turn);
      if (!/<w:pgSz\b/.test(docXml)) {
        const pg = turn('<w:pgSz/>');
        docXml = /<w:sectPr\b/.test(docXml) ? docXml.replace(/<w:sectPr\b([^>]*?)(\/?)>/, (m, a, end) => (end ? `<w:sectPr${a}>${pg}</w:sectPr>` : `<w:sectPr${a}>${pg}`)) : docXml.replace('</w:body>', `<w:sectPr>${pg}</w:sectPr></w:body>`);
      }
      changed = true;
    }

    const files = {}; // parts written again
    if (!pkg) {
      const font = escXml(opts.font || 'Calibri');
      files['word/styles.xml'] = `${HEAD}<w:styles xmlns:w="${NS_W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:cs="${font}"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="fr-FR"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="${LINE_SPACING[opts.lineHeight] || 276}" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>${['H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'Q'].map((s) => styleXml(s)).join('')}</w:styles>`;
      zip.file('[Content_Types].xml', `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${CT_WORD}document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${CT_WORD}styles+xml"/><Override PartName="/word/numbering.xml" ContentType="${CT_WORD}numbering+xml"/></Types>`);
      zip.file('_rels/.rels', `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${NS_R}/officeDocument" Target="word/document.xml"/></Relationships>`);
      zip.file('word/_rels/document.xml.rels', `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="sty" Type="${NS_R}/styles" Target="styles.xml"/><Relationship Id="num" Type="${NS_R}/numbering" Target="numbering.xml"/></Relationships>`);
    }
    // Text of a related part of the document, created when it does not exist.
    const mainPart = async (relType, file, type, empty, relUri) => {
      const known = pkg && pkg.partPath(relType);
      if (known && files[known] !== undefined) return known;
      if (known && zip.file(known)) { files[known] = (await zip.file(known).async('string')).replace(/^\ufeff/, ''); return known; }
      const path = `word/${file}`;
      if (files[path] === undefined) {
        files[path] = HEAD + empty;
        if (pkg || !zip.file('word/_rels/document.xml.rels') || !/^(styles|numbering)$/.test(relType)) {
          addRel(MAIN, relUri || relType, MAIN.startsWith('word/') ? file : `/${path}`);
          newTypes.push([`/${path}`, `${CT_WORD}${type}+xml`]);
        }
      }
      return path;
    };
    const ROOT = (n) => `<w:${n} xmlns:w="${NS_W}" xmlns:r="${NS_R}"></w:${n}>`;

    // --- header, footer and notes
    for (const [cid, el] of Object.entries(extra)) {
      if (!pkg || !/^h/.test(cid)) continue;
      const c = await pkg.container(cid);
      const res = writeContainer(el, cid, c.part.path);
      if (res.same) continue;
      const p = c.part.pos.get(c.el);
      files[c.part.path] = ensureNs(c.part.xml.slice(0, p.in) + res.xml + c.part.xml.slice(p.out), { w: NS_W, r: NS_R, wp: NS_WP });
      changed = true;
    }
    for (const kind of ['header', 'footer']) {
      const el = extra[kind === 'header' ? 'newHeader' : 'newFooter'];
      if (!el) continue;
      let n = 1;
      while (zip.file(`word/${kind}T${n}.xml`)) n++;
      const path = `word/${kind}T${n}.xml`;
      const tag = kind === 'header' ? 'hdr' : 'ftr';
      const res = writeContainer(el, `new-${kind}`, path);
      files[path] = `${HEAD}<w:${tag} xmlns:w="${NS_W}" xmlns:r="${NS_R}" xmlns:wp="${NS_WP}">${res.xml}</w:${tag}>`;
      const id = addRel(MAIN, kind, MAIN.startsWith('word/') ? path.slice(5) : `/${path}`);
      newTypes.push([`/${path}`, `${CT_WORD}${kind}+xml`]);
      const ref = `<w:${kind}Reference w:type="default" r:id="${id}"/>`;
      docXml = ensureNs(docXml, { r: NS_R });
      docXml = /<w:sectPr\b/.test(docXml)
        ? docXml.replace(/<w:sectPr\b([^>]*?)(\/?)>/, (m, a, end) => (end ? `<w:sectPr${a}>${ref}</w:sectPr>` : `<w:sectPr${a}>${ref}`))
        : docXml.replace(/<\/w:body>/, `<w:sectPr>${ref}</w:sectPr></w:body>`);
      changed = true;
    }
    const fresh = Object.keys(state.notes).filter((k) => !(pkg && pkg.noteEls[k]));
    for (const [k, kind] of [['f', 'footnote'], ['e', 'endnote']]) {
      const edited = Object.keys(state.notes).filter((x) => x[0] === k);
      const copies = clones.filter((c) => c.kind === kind);
      if (!edited.length && !copies.length) continue;
      const res = {};
      const sep = `<w:${kind} w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:${kind}><w:${kind} w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:${kind}>`;
      const path = await mainPart(`${kind}s`, `${kind}s.xml`, `${kind}s`, ROOT(`${kind}s`).replace('></', `>${sep}</`));
      const num = `<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:${kind}Ref/></w:r>`;
      const edits = [];
      let add = '';
      for (const cid of edited) {
        res[cid] = writeContainer(extra[cid], cid, path);
        if (res[cid].same) continue;
        let x = res[cid].xml;
        if (!new RegExp(`<w:${kind}Ref/>`).test(x)) x = x.replace(/^<w:p(\s[^>]*)?\/>/, '<w:p$1></w:p>').replace(/^<w:p(?:\s[^>]*)?>(?:<w:pPr>[\s\S]*?<\/w:pPr>)?/, (m) => `${m}${num}<w:r><w:t xml:space="preserve"> </w:t></w:r>`);
        if (fresh.includes(cid)) add += `<w:${kind} w:id="${cid.slice(1)}">${x}</w:${kind}>`;
        else { const c = await pkg.container(cid); edits.push([c.from, c.to, x]); }
        changed = true;
      }
      let xml = ensureNs(insertEnd(applyEdits(files[path], edits), add), { w: NS_W, r: NS_R, wp: NS_WP });
      if (copies.length) {
        const part = xmlPart(xml, path);
        const by = {};
        kids(part.root).forEach((e) => { by[attr(e, 'id')] = e; });
        xml = insertEnd(xml, copies.filter((c) => by[c.from]).map((c) => stripIds(sliceOf(part, by[c.from])).replace(/\sw:id="[^"]*"/, ` w:id="${c.to}"`)).join(''));
      }
      files[path] = xml;
    }

    // --- comments
    if (state.comments.length || (pkg && state.deleted.some((id) => pkg.comments.some((c) => c.id === id)))) {
      const path = await mainPart('comments', 'comments.xml', 'comments', ROOT('comments'));
      const part = xmlPart(files[path], path);
      const edits = [];
      const para = {}; // comment -> identifier of its last paragraph
      const hex = (n) => (0x10000000 + (parseInt(hash(`${n}|${title}|${Date.now()}`), 36) % 0x60000000)).toString(16).toUpperCase().slice(0, 8);
      for (const c of kids(part.root, 'comment')) {
        const id = attr(c, 'id');
        const p = part.pos.get(c);
        if (state.deleted.includes(id)) { edits.push([p.s, p.e, '']); continue; }
        const last = kids(c, 'p').pop();
        if (!last || !state.comments.some((x) => x.parent === id)) continue;
        para[id] = attr(last, 'paraId');
        if (!para[id]) {
          para[id] = hex(id);
          const s = part.pos.get(last).s;
          const name = part.xml.slice(s).match(/^<[^\s/>]+/)[0].length;
          edits.push([s + name, s + name, ` w14:paraId="${para[id]}"`]);
        }
      }
      let add = '';
      for (const c of state.comments) {
        if (state.deleted.includes(c.id)) continue;
        para[c.id] = hex(c.id);
        const lines = String(c.text).split(/\r?\n/);
        add += `<w:comment w:id="${parseInt(c.id, 10)}" w:author="${escXml(c.author)}" w:date="${escXml(c.date)}" w:initials="${escXml(c.initials || '')}">${lines.map((l, i) => `<w:p${i === lines.length - 1 ? ` w14:paraId="${para[c.id]}"` : ''}>${i ? '' : '<w:r><w:annotationRef/></w:r>'}<w:r><w:t xml:space="preserve">${escXml(l)}</w:t></w:r></w:p>`).join('')}</w:comment>`;
      }
      files[path] = ensureNs(insertEnd(applyEdits(part.xml, edits), add), { w: NS_W, w14: NS_W14 }, 'w14');
      const replies = state.comments.filter((c) => c.parent && para[c.parent] && para[c.id]);
      if (replies.length) {
        const ex = await mainPart('commentsExtended', 'commentsExtended.xml', 'commentsExtended', `<w15:commentsEx xmlns:w15="${NS_W15}"></w15:commentsEx>`, 'http://schemas.microsoft.com/office/2011/relationships/commentsExtended');
        const line = (id, parent) => `<w15:commentEx w15:paraId="${para[id]}"${parent ? ` w15:paraIdParent="${para[parent]}"` : ''} w15:done="0"/>`;
        let lines2 = '';
        for (const r of replies) {
          if (!files[ex].includes(`paraId="${para[r.parent]}"`) && !lines2.includes(`paraId="${para[r.parent]}"`)) lines2 += line(r.parent);
          lines2 += line(r.id, r.parent);
        }
        files[ex] = ensureNs(insertEnd(files[ex], lines2), { w15: NS_W15 }, 'w15');
      }
    }

    // Nothing was edited: the file is given back as it was.
    if (pkg && !changed && !pkg.template) return { blob: new Blob([pkg.bytes], { type: pkg.mime }), missing: 0, changed: false, ext: pkg.ext };

    // --- paper: size and margins of every section
    if (state.page && Lay()) {
      const g = state.page, t = Lay().tw;
      const size = `<w:pgSz w:w="${t(g.w)}" w:h="${t(g.h)}"${g.w > g.h ? ' w:orient="landscape"' : ''}/>`;
      const edge = Math.round(Math.min(708, t(Math.min(g.t, g.b)) * 0.55));
      const margins = `<w:pgMar w:top="${t(g.t)}" w:right="${t(g.o)}" w:bottom="${t(g.b)}" w:left="${t(g.i)}" w:header="${edge}" w:footer="${edge}" w:gutter="0"/>`;
      if (!/<w:sectPr\b/.test(docXml)) docXml = docXml.replace(/<\/w:body>/, '<w:sectPr></w:sectPr></w:body>');
      const part = xmlPart(docXml, MAIN);
      const list = deep(part.root, 'sectPr').filter((s) => s.parentElement.localName !== 'sectPrChange');
      docXml = applyEdits(docXml, list.map((s, i) => {
        const p = part.pos.get(s);
        const first = i === 0 && g.titlePg && (state.footer !== null || state.header !== null);
        const all = splitKids(part.xml.slice(p.s, p.e)).filter((k) => !/^(pgSz|pgMar)$/.test(k.name) && !(first && k.name === 'titlePg'));
        all.push({ name: 'pgSz', xml: size }, { name: 'pgMar', xml: margins });
        if (first) all.push({ name: 'titlePg', xml: '<w:titlePg/>' });
        const rank = (n) => { const x = SECT_ORDER.indexOf(n); return x < 0 ? 99 : x; };
        all.sort((a, b) => rank(a.name) - rank(b.name));
        return [p.s, p.e, `${part.xml.slice(p.s, p.in).replace(/\s*\/?>$/, '>')}${all.map((k) => k.xml).join('')}</${s.nodeName}>`];
      }));
    }
    const titleIds = book ? [1, 2, 3].map((n) => styleFor(`H${n}`)) : [];

    // --- lists and styles
    if (nums.length || !pkg) {
      const formats = Array.from(new Set(nums.map((n) => n.fmt)));
      const bullets = ['•', '◦', '▪'];
      const absBase = pkg ? pkg.lastAbs + 1 : 0;
      const abs = formats.map((fmt, i) => `<w:abstractNum w:abstractNumId="${absBase + i}"><w:multiLevelType w:val="hybridMultilevel"/>${Array.from({ length: 9 }, (_, l) => `<w:lvl w:ilvl="${l}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${fmt === 'bullet' ? bullets[l % 3] : `%${l + 1}.`}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (l + 1)}" w:hanging="360"/></w:pPr></w:lvl>`).join('')}</w:abstractNum>`).join('');
      const nn = nums.map((n, i) => `<w:num w:numId="${numBase + i + 1}"><w:abstractNumId w:val="${absBase + formats.indexOf(n.fmt)}"/>${n.fmt === 'bullet' ? '' : Array.from({ length: 9 }, (_, l) => `<w:lvlOverride w:ilvl="${l}"><w:startOverride w:val="${n.start}"/></w:lvlOverride>`).join('')}</w:num>`).join('');
      const path = await mainPart('numbering', 'numbering.xml', 'numbering', ROOT('numbering'));
      let xml = files[path];
      const firstNum = xml.search(/<w:(num|numIdMacAtCleanup)[\s/>]/);
      if (firstNum < 0) xml = insertEnd(xml, abs + nn);
      else {
        xml = xml.slice(0, firstNum) + abs + xml.slice(firstNum);
        const end = Math.max(xml.lastIndexOf('</w:num>') + 8, firstNum + abs.length);
        xml = xml.slice(0, end) + nn + xml.slice(end);
      }
      files[path] = ensureNs(xml, { w: NS_W });
    }
    if (pkg && needStyles.size) {
      const path = await mainPart('styles', 'styles.xml', 'styles', ROOT('styles'));
      const add = Array.from(needStyles).filter((s) => !new RegExp(`w:styleId="${s === 'Q' ? 'Quote' : `Heading${s[1]}`}"`).test(files[path])).map((s) => styleXml(s, pkg.normalId)).join('');
      if (add) files[path] = ensureNs(insertEnd(files[path], add), { w: NS_W });
      else delete files[path];
    }

    // --- book: title styles, body text, fonts
    const settings = {};
    if (state.page) settings.mirrorMargins = state.page.mirror ? '<w:mirrorMargins/>' : '';
    if (book) {
      const path = await mainPart('styles', 'styles.xml', 'styles', ROOT('styles'));
      const normal = (pkg && pkg.normalId) || 'Normal';
      const patchStyle = (id, p, r) => {
        const part = xmlPart(files[path], path);
        const s = kids(part.root, 'style').find((x) => attr(x, 'styleId') === id);
        if (!s) return;
        const pPr = kid(s, 'pPr'), rp = kid(s, 'rPr'), end = part.pos.get(s).out;
        const at = (el) => (el ? [part.pos.get(el).s, part.pos.get(el).e] : null);
        const text = (el) => { const x = at(el); return x ? part.xml.slice(x[0], x[1]) : ''; };
        const np = patchProps('w:pPr', text(pPr), p, PPR_ORDER), nr = patchProps('w:rPr', text(rp), r, RPR_ORDER);
        const edits = [];
        if (pPr) edits.push([...at(pPr), np]);
        if (rp) edits.push([...at(rp), (pPr ? '' : np) + nr]);
        else edits.push([end, end, (pPr ? '' : np) + nr]);
        files[path] = applyEdits(part.xml, edits);
      };
      if (book.body) {
        const font = book.font ? { rFonts: `<w:rFonts w:ascii="${escXml(book.font)}" w:hAnsi="${escXml(book.font)}" w:cs="${escXml(book.font)}"/>` } : {};
        patchStyle(normal, {}, { ...font, sz: `<w:sz w:val="${Math.round(book.size * 2)}"/>`, szCs: `<w:szCs w:val="${Math.round(book.size * 2)}"/>` });
        const part = xmlPart(files[path], path);
        files[path] = insertEnd(applyEdits(part.xml, kids(part.root, 'style').filter((s) => /^ToolityyLivre1?$/.test(attr(s, 'styleId') || '')).map((s) => { const x = part.pos.get(s); return [x.s, x.e, '']; })), Lay().bodyStyles(book, normal).join(''));
        const main = xmlPart(docXml, MAIN), edits = [];
        let after = false; // a title or a full page picture was just before
        const visit = (box) => kids(box).forEach((p) => {
          if (p.localName === 'sdt') { if (!deep(p, 'docPartObj').length) visit(kid(p, 'sdtContent')); after = false; return; }
          if (p.localName !== 'p') { if (p.localName === 'tbl') after = false; return; }
          const pPr = kid(p, 'pPr'), st = val(pPr, 'pStyle'), x = main.pos.get(p);
          const title = titleIds.includes(st);
          if (!title && (!st || st === normal || /^ToolityyLivre1?$/.test(st)) && !['numPr', 'framePr', 'jc', 'ind'].some((n) => kid(pPr, n)) && x.in !== x.e && p.textContent.trim()) {
            const patch = { pStyle: `<w:pStyle w:val="ToolityyLivre${(after && book.firstPlain) || (p.previousElementSibling && kid(kid(p.previousElementSibling, 'pPr'), 'framePr')) ? '1' : ''}"/>` };
            if (pPr) { const y = main.pos.get(pPr); edits.push([y.s, y.e, patchProps('w:pPr', main.xml.slice(y.s, y.e), patch, PPR_ORDER)]); }
            else edits.push([x.in, x.in, `<w:pPr>${patch.pStyle}</w:pPr>`]);
          }
          after = title;
        });
        visit(kid(main.root, 'body'));
        docXml = applyEdits(docXml, edits);
      }
      titleIds.forEach((id, i) => { const { p, r } = Lay().titleProps(book, i + 1); if (Object.keys(p).length || Object.keys(r).length) patchStyle(id, p, r); });
      // The fonts of the application travel with the book.
      const names = Array.from(new Set([book.body && book.font, ...[1, 2, 3].map((n) => (Lay().level(book, n) || {}).font)].filter(Boolean)));
      let fontNo = 0;
      for (const name of names) {
        let inner = '', table = '';
        for (const [kind, b64] of Object.entries(Lay().fontFaces(name))) {
          const f = Lay().hideFont(b64);
          if (!f) continue;
          if (!table) table = await mainPart('fontTable', 'fontTable.xml', 'fontTable', ROOT('fonts'));
          let file;
          do file = `toolityy${++fontNo}.odttf`; while (zip.file(`word/fonts/${file}`));
          zip.file(`word/fonts/${file}`, f.bytes);
          newExts.odttf = 'application/vnd.openxmlformats-officedocument.obfuscatedFont';
          inner += `<w:embed${kind} r:id="${addRel(table, 'font', `/word/fonts/${file}`)}" w:fontKey="${f.guid}"/>`;
        }
        if (!inner) continue;
        const order = ['Regular', 'Bold', 'Italic', 'BoldItalic'];
        inner = inner.match(/<[^>]+>/g).sort((a, b) => order.indexOf(a.match(/embed(\w+)/)[1]) - order.indexOf(b.match(/embed(\w+)/)[1])).join('');
        const part = xmlPart(files[table], table);
        const old = kids(part.root, 'font').filter((x) => attr(x, 'name') === name).map((x) => { const y = part.pos.get(x); return [y.s, y.e, '']; });
        files[table] = ensureNs(insertEnd(applyEdits(part.xml, old), `<w:font w:name="${escXml(name)}">${inner}</w:font>`), { w: NS_W, r: NS_R });
        settings.embedTrueTypeFonts = '<w:embedTrueTypeFonts/>';
      }
    }
    if (Object.keys(settings).length) {
      const path = await mainPart('settings', 'settings.xml', 'settings', ROOT('settings'));
      for (const [name, xml] of Object.entries(settings)) {
        const part = xmlPart(files[path], path);
        const all = kids(part.root), old = all.find((x) => x.localName === name);
        if (old) { const y = part.pos.get(old); files[path] = applyEdits(part.xml, [[y.s, y.e, xml]]); continue; }
        if (!xml) continue;
        const prev = all.filter((x) => { const i = SETTINGS_FIRST.indexOf(x.localName); return i >= 0 && i < SETTINGS_FIRST.indexOf(name); }).pop();
        const root = part.pos.get(part.root);
        if (root.in === root.e) files[path] = insertEnd(part.xml, xml);
        else { const at = prev ? part.pos.get(prev).e : root.in; files[path] = applyEdits(part.xml, [[at, at, xml]]); }
      }
    }

    files[MAIN] = docXml;
    for (const [path, xml] of Object.entries(files)) if (/<w14:/.test(xml)) files[path] = ensureNs(xml, { w14: NS_W14 }, 'w14');
    // A damaged file is never written.
    for (const [path, xml] of Object.entries(files)) { xmlPart(xml, path); zip.file(path, xml); }

    // --- relations, types, signature
    for (const [path, list] of Object.entries(newRels)) {
      const name = path.replace(/([^/]+)$/, '_rels/$1.rels');
      const f = zip.file(name);
      const xml = f ? await f.async('string') : `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>`;
      zip.file(name, insertEnd(xml, list.join('')));
    }
    const ctFile = zip.file('[Content_Types].xml');
    let types = ctFile ? await ctFile.async('string') : `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/${MAIN}" ContentType="${CT_WORD}document.main+xml"/></Types>`;
    const exts = Object.entries(newExts).filter(([e]) => !new RegExp(`Extension="${e}"`, 'i').test(types)).map(([e, m]) => `<Default Extension="${e}" ContentType="${m}"/>`).join('');
    if (exts) types = types.replace(/<Types\b[^>]*>/, (m) => m + exts);
    types = insertEnd(types, newTypes.filter(([p]) => !types.includes(`PartName="${p}"`)).map(([p, t]) => `<Override PartName="${p}" ContentType="${t}"/>`).join(''));
    if (pkg && pkg.template) types = types.replace('wordprocessingml.template.main+xml', 'wordprocessingml.document.main+xml').replace('ms-word.template.macroEnabledTemplate.main+xml', 'ms-word.document.macroEnabled.main+xml');
    if (pkg && pkg.signed) {
      Object.keys(zip.files).filter((n) => /^_xmlsignatures\//i.test(n)).forEach((n) => zip.remove(n));
      types = types.replace(/<Override\b[^>]*PartName="\/_xmlsignatures\/[^>]*\/>/gi, '');
      const rr = zip.file('_rels/.rels');
      if (rr) zip.file('_rels/.rels', (await rr.async('string')).replace(/<Relationship\b[^>]*digital-signature[^>]*\/>/g, ''));
    }
    zip.file('[Content_Types].xml', types);
    const mime = pkg ? pkg.mime : `${CT_WORD}document`;
    const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', mimeType: mime });
    return { blob, missing, changed: true, ext: pkg ? pkg.ext : 'docx' };
  }

  const styleXml = (s, normal = 'Normal') => {
    if (s === 'Q') return `<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="${escXml(normal || 'Normal')}"/><w:qFormat/><w:pPr><w:pBdr><w:left w:val="single" w:sz="24" w:space="8" w:color="2563EB"/></w:pBdr><w:ind w:left="360"/></w:pPr><w:rPr><w:color w:val="475569"/></w:rPr></w:style>`;
    const n = Number(s[1]);
    const [size, color] = [[20, '0F172A'], [15, '1E3A8A'], [13, '334155'], [12, '334155'], [11, '334155'], [11, '475569']][n - 1];
    return `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="${escXml(normal || 'Normal')}"/><w:next w:val="${escXml(normal || 'Normal')}"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="80"/><w:outlineLvl w:val="${n - 1}"/></w:pPr><w:rPr><w:b/><w:color w:val="${color}"/><w:sz w:val="${size * 2}"/><w:szCs w:val="${size * 2}"/></w:rPr></w:style>`;
  };

  // After blocks were removed or copied: half fields, half ranges and double
  // identifiers would make Word report a damaged file.
  function repairBody(xml, commentIds, nextNote) {
    const part = xmlPart(xml, 'word/document.xml');
    const edits = [];
    const drop = (el) => { const p = part.pos.get(el); edits.push([p.s, p.e, '']); };
    const refs = new Set(), refSeen = new Set();
    const started = new Map(), ended = new Set(), paras = new Set(), notes = new Set();
    const clones = [];
    const fields = [];
    const all = Array.from(part.pos.keys());
    for (const el of all) if (el.localName === 'commentReference') refs.add(attr(el, 'id'));
    let after = 0; // a fallback repeats on purpose what comes before it
    for (const el of all) {
      const n = el.localName;
      if (part.pos.get(el).s < after) continue;
      if (n === 'Fallback') { after = part.pos.get(el).e; continue; }
      if (n === 'fldChar') {
        const t = attr(el, 'fldCharType');
        const top = fields[fields.length - 1];
        if (t === 'begin') fields.push({ els: [el], sep: false });
        else if (!top) drop(el);
        else if (t === 'separate') { top.sep = true; top.els.push(el); }
        else fields.pop();
      } else if (n === 'instrText') {
        const top = fields[fields.length - 1];
        if (!top) drop(el); else if (!top.sep) top.els.push(el);
      } else if (/(Start|End)$/.test(n) && /^(bookmark|perm|comment|move|customXml)/.test(n)) {
        const id = attr(el, 'id');
        const key = `${n.replace(/(Start|End)$/, '')}|${id}`;
        if (/^comment/.test(n) && (!commentIds.has(id) || !refs.has(id))) { drop(el); continue; }
        if (/Start$/.test(n)) { if (started.has(key)) drop(el); else started.set(key, el); }
        else if (!started.has(key) || ended.has(key)) drop(el);
        else ended.add(key);
      } else if (n === 'commentReference') {
        const id = attr(el, 'id');
        if (!commentIds.has(id) || refSeen.has(id)) drop(el);
        refSeen.add(id);
      } else if (n === 'footnoteReference' || n === 'endnoteReference') {
        const kind = n.replace('Reference', '');
        const id = attr(el, 'id');
        if (notes.has(kind + id)) {
          const to = nextNote();
          clones.push({ kind, from: id, to });
          const p = part.pos.get(el);
          edits.push([p.s, p.e, xml.slice(p.s, p.e).replace(/(\s\w+:id=")[^"]*"/, `$1${to}"`)]);
        }
        notes.add(kind + id);
      } else if (n === 'p') {
        const id = attr(el, 'paraId');
        if (id && paras.has(id)) { const p = part.pos.get(el); const t = xml.slice(p.s, p.in); edits.push([p.s, p.in, t.replace(/\s\w+:(paraId|textId)="[^"]*"/g, '')]); }
        paras.add(id);
      }
    }
    fields.forEach((f) => f.els.forEach(drop));
    started.forEach((el, key) => { if (!ended.has(key)) drop(el); });
    return { xml: edits.length ? applyEdits(xml, edits) : xml, clones };
  }

  // Accepts or rejects the tracked changes of formatting.
  function settleFormats(xml, how) {
    if (how === 'accept') return xml.replace(/<w:(rPrChange|pPrChange|tblPrChange|tblPrExChange|trPrChange|tcPrChange|sectPrChange|tblGridChange|numberingChange)\b(?:[^>]*\/>|[\s\S]*?<\/w:\1>)/g, '');
    for (const names of [['rPrChange'], ['pPrChange', 'tblPrChange', 'trPrChange', 'tcPrChange', 'sectPrChange']]) {
      const part = xmlPart(xml, 'word/document.xml');
      const edits = [];
      for (const el of part.pos.keys()) {
        if (!names.includes(el.localName) || !el.parentElement) continue;
        const pr = el.parentElement;
        const p = part.pos.get(pr);
        const old = el.children[0];
        const keep = kids(pr).filter((k) => (pr.localName === 'pPr' ? /^(rPr|sectPr)$/ : /^(headerReference|footerReference)$/).test(k.localName)).map((k) => sliceOf(part, k)).join('');
        const before = old ? splitKids(sliceOf(part, old)).map((k) => k.xml).join('') : '';
        edits.push([p.s, p.e, `<${pr.nodeName}>${pr.localName === 'sectPr' ? keep + before : before + keep}</${pr.nodeName}>`]);
      }
      xml = applyEdits(xml, edits);
    }
    return xml;
  }

  // ---------------------------------------------------------------------------
  // .docx -> HTML of the editor. What the editor cannot change is shown by a
  // placeholder whose XML stays in memory (`pkg`), never in the page.
  // ---------------------------------------------------------------------------
  const HIGHLIGHTS = { yellow: 'FFFF00', green: '00FF00', cyan: '00FFFF', magenta: 'FF00FF', blue: '0000FF', red: 'FF0000', darkBlue: '000080', darkCyan: '008080', darkGreen: '008000', darkMagenta: '800080', darkRed: '800000', darkYellow: '808000', darkGray: '808080', lightGray: 'C0C0C0', black: '000000' };
  const IMAGE_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp', svg: 'image/svg+xml' };
  const resolvePath = (target, dir) => {
    const out = [];
    for (const s of (target.startsWith('/') ? target.slice(1) : dir + target).split('/')) { if (s === '..') out.pop(); else if (s && s !== '.') out.push(s); }
    return out.join('/');
  };

  async function readRealDocx(buffer, cleaner) {
    if (!window.JSZip) throw new Error('module ZIP absent');
    const bytes = buffer.buffer ? new Uint8Array(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)) : new Uint8Array(buffer.slice(0));
    if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new Error('ce document est protégé par un mot de passe, ou enregistré dans l’ancien format .doc');
    const zip = await window.JSZip.loadAsync(bytes);
    const relsOf = async (path) => {
      const dir = path.replace(/[^/]*$/, '');
      const f = zip.file(`${dir}_rels/${path.slice(dir.length)}.rels`);
      const out = {};
      if (f) kids(xmlPart(await f.async('string'), f.name).root).forEach((r) => {
        const target = attr(r, 'Target') || '';
        const external = attr(r, 'TargetMode') === 'External';
        out[attr(r, 'Id')] = { target, type: attr(r, 'Type') || '', external, path: external ? '' : resolvePath(target, dir) };
      });
      return out;
    };
    const partOf = async (path) => {
      const f = path && zip.file(path);
      return f ? Object.assign(xmlPart(await f.async('string'), path), { rels: await relsOf(path) }) : null;
    };
    const start = Object.values(await relsOf('')).find((r) => /\/officeDocument$/.test(r.type));
    const main = await partOf(start && zip.file(start.path) ? start.path : 'word/document.xml');
    const body = main && kid(main.root, 'body');
    if (!body) throw new Error('ce fichier n’est pas un document Word');
    const partPath = (type) => { const r = Object.values(main.rels).find((x) => x.type.endsWith(`/${type}`) && !x.external); return r ? r.path : zip.file(`word/${type}.xml`) ? `word/${type}.xml` : null; };
    const [stylesPart, numPart, themePart, cmPart, cmExPart, fnPart, enPart] = await Promise.all(['styles', 'numbering', 'theme', 'comments', 'commentsExtended', 'footnotes', 'endnotes'].map((t) => partOf(partPath(t))));
    const stylesEl = stylesPart && stylesPart.root, numEl = numPart && numPart.root, themeEl = themePart && themePart.root;

    const types = zip.file('[Content_Types].xml') ? await zip.file('[Content_Types].xml').async('string') : '';
    const macro = /macroEnabled/i.test((types.match(/ContentType="([^"]*\.main\+xml)"/) || [])[1] || '');
    let lastRel = 0;
    for (const n of Object.keys(zip.files).filter((x) => /\.rels$/.test(x))) for (const m of (await zip.file(n).async('string')).matchAll(/"rTy(\d+)"/g)) lastRel = Math.max(lastRel, Number(m[1]));

    const warnings = [];
    const signed = Object.keys(zip.files).some((n) => /^_xmlsignatures\/./i.test(n));
    if (signed) warnings.push('la signature numérique, qui ne sera plus valable si vous modifiez le document');
    const fonts = [];
    const tag = hash(main.xml);
    const pkg = {
      bytes, main, tag, partPath, signed, lastRel,
      ext: macro ? 'docm' : 'docx', template: /template\.(main|macroEnabledTemplate)/i.test(types),
      mime: macro ? 'application/vnd.ms-word.document.macroEnabled.12' : `${CT_WORD}document`,
      units: {}, raw: {}, fmts: {}, owners: {}, cells: {}, rows: {}, levels: {}, styleByName: {}, noteEls: {}, noteIds: [0],
      clean: cleaner || ((h) => h), snapshot: (el) => snapshot(pkg, el)
    };
    const tail = kids(body).pop();
    pkg.bodyFrom = main.pos.get(body).in;
    pkg.bodyTo = tail && tail.localName === 'sectPr' ? main.pos.get(tail).s : main.pos.get(body).out;
    pkg.fmtChanges = (main.xml.match(/<w:\w+PrChange\b/g) || []).length;

    const themeFont = (kind) => attr(kid(deep(themeEl, /^major/.test(kind) ? 'majorFont' : 'minorFont')[0], 'latin'), 'typeface');
    const readRPr = (pr) => {
      const f = {};
      if (!pr) return f;
      const set = (k, v) => { if (v !== undefined && v !== null && v !== '') f[k] = v; };
      set('bold', on(pr, 'b'));
      set('italic', on(pr, 'i'));
      set('strike', on(pr, 'strike') || on(pr, 'dstrike'));
      set('hidden', on(pr, 'vanish'));
      set('caps', on(pr, 'caps') ? 'caps' : on(pr, 'smallCaps') ? 'smallCaps' : on(pr, 'caps') === false ? false : undefined);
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
      // Effects of Word 2010 and later, when they are of a kind the page can show.
      const w14 = (n) => kids(pr, n).find((k) => k.namespaceURI === NS_W14);
      const rgb = (k) => deep(k, 'srgbClr').map((c) => (attr(c, 'val') || '').toUpperCase()).filter((c) => /^[0-9A-F]{6}$/.test(c));
      const fxFill = w14('textFill'), fxLine = w14('textOutline'), kind = fxFill && kid(fxFill, 'gradFill') ? ['gradient', fxFill] : fxLine && fxFill && kid(fxFill, 'noFill') ? ['hollow', fxLine] : w14('glow') ? ['glow', w14('glow')] : w14('shadow') ? ['shadow', w14('shadow')] : fxLine ? ['outline', fxLine] : null;
      const cs = kind ? rgb(kind[1]) : [];
      if (cs.length && Lay()) f.fx = `${kind[0]}|${cs[0]}|${cs[cs.length - 1]}`;
      return f;
    };

    const styles = {};
    kids(stylesEl, 'style').forEach((s) => {
      styles[attr(s, 'styleId')] = s;
      if (attr(s, 'type') === 'paragraph') pkg.styleByName[(val(s, 'name') || '').toLowerCase()] = attr(s, 'styleId');
    });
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
    pkg.normalId = normalId;
    pkg.base = base;

    const absNums = {};
    const top = (list, name) => Math.max(0, ...list.map((x) => parseInt(attr(x, name), 10) || 0));
    pkg.lastAbs = top(kids(numEl, 'abstractNum'), 'abstractNumId');
    pkg.lastNum = top(kids(numEl, 'num'), 'numId');
    kids(numEl, 'abstractNum').forEach((a) => { absNums[attr(a, 'abstractNumId')] = a; });
    kids(numEl, 'num').forEach((n) => {
      const abs = absNums[val(n, 'abstractNumId')];
      pkg.levels[attr(n, 'numId')] = Array.from({ length: 9 }, (_, l) => {
        const over = kids(n, 'lvlOverride').find((o) => attr(o, 'ilvl') === String(l));
        const lvl = kid(over, 'lvl') || kids(abs, 'lvl').find((x) => attr(x, 'ilvl') === String(l));
        return { fmt: val(lvl, 'numFmt') || 'bullet', start: parseInt(val(over, 'startOverride') || val(lvl, 'start') || '1', 10) };
      });
    });
    const levels = pkg.levels;

    // --- comments, notes, headers
    const paraOwner = {};
    pkg.comments = kids(cmPart && cmPart.root, 'comment').map((c) => {
      kids(c, 'p').forEach((p) => { if (attr(p, 'paraId')) paraOwner[attr(p, 'paraId')] = attr(c, 'id'); });
      return { id: attr(c, 'id'), author: attr(c, 'author') || '', date: attr(c, 'date') || '', text: kids(c, 'p').map((p) => deep(p, 't').map((t) => t.textContent).join('')).join('\n'), parent: null };
    });
    kids(cmExPart && cmExPart.root, 'commentEx').forEach((x) => {
      const c = pkg.comments.find((y) => y.id === paraOwner[attr(x, 'paraId')]);
      const parent = paraOwner[attr(x, 'paraIdParent')];
      if (c && parent && parent !== c.id) c.parent = parent;
    });
    for (const [k, part, name] of [['f', fnPart, 'footnote'], ['e', enPart, 'endnote']]) {
      kids(part && part.root, name).forEach((n) => {
        const id = attr(n, 'id');
        pkg.noteIds.push(parseInt(id, 10) || 0);
        if (!attr(n, 'type') || attr(n, 'type') === 'normal') pkg.noteEls[k + id] = { part, el: n };
      });
    }
    pkg.hf = [];
    const settingsPart = await partOf(partPath('settings'));
    const evenPages = Boolean(settingsPart && on(settingsPart.root, 'evenAndOddHeaders'));
    const sects = deep(main.root, 'sectPr').filter((s) => s.parentElement.localName !== 'sectPrChange');
    sects.forEach((s, i) => kids(s).forEach((r) => {
      const m = r.localName.match(/^(header|footer)Reference$/);
      const rel = m && main.rels[attr(r, 'id')];
      if (!rel || pkg.hf.some((x) => x.path === rel.path)) return;
      const t = attr(r, 'type') || 'default';
      pkg.hf.push({ path: rel.path, kind: m[1], type: t, section: i, active: t === 'default' || (t === 'first' ? on(s, 'titlePg') === true : evenPages), label: `${m[1] === 'header' ? 'En-tête' : 'Pied de page'}${t === 'first' ? ' de la première page' : t === 'even' ? ' des pages paires' : ''}${sects.length > 1 ? ` (section ${i + 1})` : ''}` });
    }));
    pkg.landscape = sects.length > 0 && attr(kid(sects[sects.length - 1], 'pgSz'), 'orient') === 'landscape';
    const lastSect = sects[sects.length - 1], sz = kid(lastSect, 'pgSz'), mar = kid(lastSect, 'pgMar');
    const mmOf = (el, n, d) => { const v = parseInt(attr(el, n), 10); return Number.isFinite(v) ? Math.round((Math.abs(v) / 1440) * 2540) / 100 : d; };
    if (sz && mmOf(sz, 'w', 0) > 40 && mmOf(sz, 'h', 0) > 40) {
      pkg.page = { w: mmOf(sz, 'w'), h: mmOf(sz, 'h'), t: mmOf(mar, 'top', 20), b: mmOf(mar, 'bottom', 20), i: mmOf(mar, 'left', 20) + mmOf(mar, 'gutter', 0), o: mmOf(mar, 'right', 20), mirror: Boolean(settingsPart && on(settingsPart.root, 'mirrorMargins')) };
      if (pkg.page.w - pkg.page.i - pkg.page.o < 20 || pkg.page.h - pkg.page.t - pkg.page.b < 20) pkg.page = null;
    }

    // --- reading of one container
    const readContainer = async (cid, part, root) => {
      const rels = part.rels;
      let n = 0;
      const key = () => `${tag}-${cid}-${++n}`;
      const slice = (el) => sliceOf(part, el);
      const pos = (el) => part.pos.get(el);
      const keepRaw = (o) => { const k = key(); pkg.raw[k] = { ...o, path: part.path }; return k; };
      const chip = (xml, cls, label, title, more = '') => `<span data-k="${keepRaw({ xml })}"${more} contenteditable="false" class="${cls}"${title ? ` title="${escHtml(title)}"` : ''}>${escHtml(label)}</span>`;
      const inv = (xml, more) => chip(xml, 'od-inv', '', 'Repère du fichier d’origine (conservé)', more);

      const loadImage = async (rid, extent) => {
        const r = rels[rid];
        const f = r && !r.external && zip.file(r.path);
        const mime = f && IMAGE_MIME[(r.path.split('.').pop() || '').toLowerCase()];
        if (!mime) return null;
        const w = parseInt(attr(extent, 'cx'), 10) / 9525;
        const box = extent && extent.parentElement.localName === 'anchor' ? extent.parentElement : null;
        const al = box && ['wrapSquare', 'wrapTight', 'wrapThrough'].some((n) => kid(box, n)) ? ((kid(kid(box, 'positionH'), 'align') || {}).textContent || '').trim() : '';
        const side = /^(left|right)$/.test(al) ? al : '';
        return `src="data:${mime};base64,${await f.async('base64')}" style="${w ? `width:${Math.round(Math.min(w, CONTENT_PX))}px;` : ''}max-width:100%;height:auto;${side ? `float:${side};margin:${side === 'left' ? '0 4mm 2mm 0' : '0 0 2mm 4mm'};` : ''}"${side ? ` data-fl="${side}"` : ''}`;
      };

      const fmtKeys = {};
      const wrap = (text, f, raw, ctx) => {
        let out = text;
        const st = [];
        if (f.color) st.push(`color:#${f.color}`);
        if (f.bg) st.push(`background-color:#${f.bg}`);
        if (f.size) st.push(`font-size:${f.size}pt`);
        if (f.font) st.push(`font-family:'${escHtml(f.font.replace(/['";]/g, ''))}', sans-serif`);
        if (f.bold === false) st.push('font-weight:normal');
        if (f.fx) st.push(Lay().fxCss(f.fx));
        if (f.caps) st.push(f.caps === 'caps' ? 'text-transform:uppercase' : 'font-variant:small-caps');
        if (raw || Object.keys(f).some((k) => f[k])) {
          const id = `${raw}|${ctx.sid}|${ctx.link ? 1 : 0}`;
          if (!fmtKeys[id]) { fmtKeys[id] = key(); pkg.fmts[fmtKeys[id]] = { raw }; }
          out = `<span data-f="${fmtKeys[id]}"${f.fx ? ` data-fx="${f.fx}"` : ''}${st.length ? ` style="${st.join(';')}"` : ''}>${out}</span>`;
        }
        if (f.vert) out = f.vert === 'superscript' ? `<sup>${out}</sup>` : `<sub>${out}</sub>`;
        if (f.strike) out = `<s>${out}</s>`;
        if (f.underline) out = `<u>${out}</u>`;
        if (f.italic) out = `<em>${out}</em>`;
        if (f.bold) out = `<strong>${out}</strong>`;
        return out;
      };
      const who = (el) => {
        const d = attr(el, 'date') || '';
        return `data-a="${escHtml(attr(el, 'author') || '')}" data-d="${escHtml(d)}" data-i="${escHtml(attr(el, 'id') || '')}"`;
      };

      // A field written over several runs: begin ... separate ... end.
      const fieldEnd = (list, i) => {
        let depth = 0;
        for (let j = i; j < list.length; j++) {
          const ch = list[j].localName === 'fldChar' ? [list[j]] : deep(list[j], 'fldChar');
          for (const c of ch) { const t = attr(c, 'fldCharType'); if (t === 'begin') depth++; else if (t === 'end' && --depth === 0) return j; }
        }
        return -1;
      };
      const fieldText = (els) => {
        let depth = 0, sep = [], out = '', code = '';
        for (const e of els.flatMap((x) => [x, ...x.getElementsByTagName('*')])) {
          if (e.localName === 'fldChar') { const t = attr(e, 'fldCharType'); if (t === 'begin') { depth++; sep[depth] = false; } else if (t === 'separate') sep[depth] = true; else depth = Math.max(0, depth - 1); }
          else if (e.localName === 'instrText' && depth === 1) code += e.textContent;
          else if (e.localName === 't' && (!depth || sep.slice(1, depth + 1).every(Boolean))) out += e.textContent;
          else if (e.localName === 'tab' && e.parentElement.localName === 'r' && sep[depth]) out += ' ';
        }
        return { code: code.trim(), out };
      };
      const fieldChip = (xml, code, text) => {
        const name = (code.match(/^\w+/) || [''])[0].toUpperCase();
        const page = { PAGE: '#', NUMPAGES: '##' }[name];
        return chip(xml, 'od-field', page || text || `[${name || 'champ'}]`, `Champ automatique ${name} (conservé, mis à jour par Word)`);
      };

      // Content of a paragraph. `ctx.inherit` is the format of its style.
      const inlines = async (el, ctx) => {
        let out = '';
        const list = kids(el);
        for (let i = 0; i < list.length; i++) {
          const c = list[i];
          const begin = c.localName === 'r' && deep(c, 'fldChar').some((x) => attr(x, 'fldCharType') === 'begin');
          if (begin) {
            const j = fieldEnd(list, i);
            if (j >= 0) {
              const span = list.slice(i, j + 1);
              const xml = part.xml.slice(pos(c).s, pos(list[j]).e);
              const { code, out: text } = fieldText(span);
              const sep = span.findIndex((x) => x.localName === 'r' && deep(x, 'fldChar').some((y) => attr(y, 'fldCharType') === 'separate'));
              const href = code.match(/^HYPERLINK\s+"([^"]+)"/i);
              if (href && sep > 0 && sep < span.length - 1 && /^(https?:|mailto:|tel:)/i.test(href[1]) && span.slice(sep + 1, -1).every((x) => !deep(x, 'fldChar').length)) {
                const k = keepRaw({ open: part.xml.slice(pos(c).s, pos(span[sep]).e), close: slice(list[j]) });
                let inner = '';
                for (const x of span.slice(sep + 1, -1)) inner += await inlines({ children: [x] }, { ...ctx, link: true });
                out += `<a href="${escHtml(href[1])}" data-w="${k}">${inner}</a>`;
              } else out += fieldChip(xml, code, text);
              i = j;
              continue;
            }
          }
          switch (c.localName) {
            case 'pPr': case 'proofErr': break;
            case 'r': out += await run(c, ctx); break;
            case 'hyperlink': {
              const inner = await inlines(c, { ...ctx, link: true });
              const r = rels[attr(c, 'id')];
              const k = keepRaw({ open: part.xml.slice(pos(c).s, pos(c).in), close: `</${c.nodeName}>` });
              out += inner ? `<a${r && /^(https?:|mailto:|tel:)/i.test(r.target) ? ` href="${escHtml(r.target)}"` : ''} data-w="${k}">${inner}</a>` : inv(slice(c));
              break;
            }
            case 'ins': case 'moveTo': case 'del': case 'moveFrom': {
              const gone = /^(del|moveFrom)$/.test(c.localName);
              const inner = await inlines(c, ctx);
              out += inner ? `<${gone ? 'del' : 'ins'} data-tc="${c.localName}" ${who(c)}${gone ? ' contenteditable="false"' : ''} title="${escHtml(`${gone ? 'Supprimé' : 'Ajouté'} par ${attr(c, 'author') || '?'}${attr(c, 'date') ? `, le ${attr(c, 'date').slice(0, 10)}` : ''}`)}">${inner}</${gone ? 'del' : 'ins'}>` : inv(slice(c));
              break;
            }
            case 'sdt': case 'smartTag': case 'customXml': case 'dir': case 'bdo': {
              const content = c.localName === 'sdt' ? kid(c, 'sdtContent') : c;
              const inner = content && await inlines(content, ctx);
              if (!inner) { out += inv(slice(c)); break; }
              const firstReal = kids(content).find((x) => !/Pr$/.test(x.localName));
              const from = c.localName === 'sdt' ? pos(content).in : pos(firstReal).s;
              const xml = slice(c);
              const shift = xml.length - (pos(c).e - pos(c).s); // prefixes added at the start
              const k = keepRaw({ open: xml.slice(0, from - pos(c).s + shift), close: part.xml.slice(pos(content).out, pos(c).e) });
              out += `<span data-w="${k}" class="od-sdt">${inner}</span>`;
              break;
            }
            case 'customXmlPr': case 'smartTagPr': break;
            case 'fldSimple': out += fieldChip(slice(c), (attr(c, 'instr') || '').trim(), deep(c, 't').map((t) => t.textContent).join('')); break;
            case 'oMath': case 'oMathPara': out += chip(slice(c), 'od-chip', `∑ ${c.textContent.slice(0, 120)}`, 'Équation (conservée)'); break;
            case 'commentRangeStart': out += inv(slice(c), ` data-cs="${escHtml(attr(c, 'id') || '')}"`); break;
            case 'commentRangeEnd': out += inv(slice(c), ` data-ce="${escHtml(attr(c, 'id') || '')}"`); break;
            default: out += inv(slice(c), /^move/.test(c.localName) ? ' data-mv="1"' : '');
          }
        }
        return out;
      };
      const run = async (r, ctx) => {
        const rp = kid(r, 'rPr');
        const raw = rp ? slice(rp) : '';
        const f = { ...ctx.inherit, ...styleRPr(val(rp, 'rStyle')), ...readRPr(rp) };
        const rawRun = (c) => `<${r.nodeName}>${raw}${slice(c)}</${r.nodeName}>`;
        if (ctx.link) { delete f.color; delete f.underline; }
        if (f.hidden) return chip(slice(r), 'od-chip', 'texte masqué', deep(r, 't').map((t) => t.textContent).join('').slice(0, 200));
        // What the page shows by default does not need to be repeated.
        if (f.font === base.font) delete f.font;
        if (f.size === (base.size || 10)) delete f.size;
        if (f.bold === false && !ctx.heading) delete f.bold;
        if (f.color === '000000') delete f.color;
        if (f.font && !fonts.includes(f.font)) fonts.push(f.font);
        let out = '', text = '';
        const flush = () => { if (text) out += wrap(escHtml(text), f, raw, ctx); text = ''; };
        const put = (html) => { flush(); out += html; };
        const drawing = async (c, shown) => {
          const label = (l, t) => put(chip(rawRun(c), 'od-chip', l, t));
          const box = deep(shown, 'txbxContent')[0];
          if (box) { const t = kids(box).map((p) => deep(p, 't').map((x) => x.textContent).join('')).join(' ').trim(); return label(`▭ Zone de texte : ${t.slice(0, 300)}`, 'Zone de texte (conservée, non modifiable ici)'); }
          const blip = deep(shown, 'blip')[0], vml = deep(shown, 'imagedata')[0];
          if (blip || vml) {
            const src = await loadImage(blip ? attr(blip, 'embed') : attr(vml, 'id'), deep(shown, 'extent')[0]);
            return src ? put(`<img data-k="${keepRaw({ xml: rawRun(c) })}" ${src} />`) : label('🖼 Image', 'Image d’un format non affichable ici (conservée)');
          }
          if (deep(shown, 'chart').length) return label('📊 Graphique', 'Graphique (conservé)');
          if (deep(shown, 'relIds').length) return label('🔀 Schéma SmartArt', 'Schéma (conservé)');
          if (deep(shown, 'OLEObject').length) return label('📎 Objet incorporé', 'Objet incorporé (conservé)');
          return label('◆ Forme', 'Forme (conservée)');
        };
        for (const c of kids(r)) {
          switch (c.localName) {
            case 'rPr': case 'lastRenderedPageBreak': break;
            case 't': case 'delText': text += (/preserve/.test(part.xml.slice(pos(c).s, pos(c).in)) ? c.textContent : c.textContent.trim()).replace(/[\t\r\n]+/g, ' '); break;
            case 'tab': text += '\t'; break;
            case 'noBreakHyphen': text += '\u2011'; break;
            case 'softHyphen': text += '\u00ad'; break;
            case 'cr': put('<br>'); break;
            case 'br': {
              const t = attr(c, 'type');
              if (t === 'page') put(chip(rawRun(c), 'od-line', 'Saut de page', '', ' data-pb="1"'));
              else if (t === 'column' || attr(c, 'clear')) put(chip(rawRun(c), 'od-chip', t === 'column' ? 'Saut de colonne' : '↵', 'Saut (conservé)'));
              else put('<br>');
              break;
            }
            case 'sym': put(chip(rawRun(c), 'od-field', '▪', `Symbole de la police ${attr(c, 'font') || ''} (conservé)`)); break;
            case 'AlternateContent': await drawing(c, kid(c, 'Choice') || kid(c, 'Fallback') || c); break;
            case 'drawing': case 'pict': case 'object': await drawing(c, c); break;
            case 'footnoteReference': case 'endnoteReference': {
              const id = `${c.localName[0]}${attr(c, 'id')}`;
              put(`<sup data-k="${keepRaw({ xml: rawRun(c) })}" data-fn="${escHtml(id)}" contenteditable="false" class="od-note">*</sup>`);
              break;
            }
            case 'footnoteRef': case 'endnoteRef': put(chip(rawRun(c), 'od-note', '*', 'Numéro de la note')); break;
            case 'commentReference': put(`<sup data-k="${keepRaw({ xml: rawRun(c) })}" data-cr="${escHtml(attr(c, 'id') || '')}" contenteditable="false" class="od-cmt" title="Voir le commentaire">💬</sup>`); break;
            default: put(inv(rawRun(c)));
          }
        }
        flush();
        return out;
      };

      // Font and size of the document, repeated on each block of the page.
      const baseCss = (level) => [
        ...(base.font ? [`font-family:'${escHtml(base.font.replace(/['";]/g, ''))}', sans-serif`] : []),
        ...(base.size && base.size !== 11 && !level ? [`font-size:${base.size}pt`] : [])
      ];
      const counters = {};
      const blocks = async (container, owner, inCell) => {
        let html = '';
        let idx = 0;
        const own = pkg.owners[owner] = { hidden: [], visible: [], region: '' };
        const unit = (el, type, more) => {
          const k = key();
          pkg.units[k] = { cid, n, type, xml: slice(el), owner, idx, ...more };
          own.visible.push(idx++);
          return k;
        };
        const hide = (xml, more) => { own.hidden.push({ xml, idx: idx++, ...more }); };
        const open = []; // lists being written, from the outer one to the inner one
        const closeTo = (d) => { while (open.length > d) html += `</li></${open.pop().tag}>`; };

        const paragraph = async (p) => {
          const pPr = kid(p, 'pPr');
          const id = val(pPr, 'pStyle') || normalId;
          const st = chain(id);
          const pick = (name) => kid(pPr, name) || st.map((s) => kid(kid(s, 'pPr'), name)).filter(Boolean).pop() || null;
          const level = headingLevel(id);
          const quote = /quote|citation/i.test(id || '');
          const tagP = part.xml.slice(pos(p).s, pos(p).in);
          const k = unit(p, 'p', { pPr: pPr ? slice(pPr) : '', open: tagP.replace(/\/>$/, '>') });
          const ctx = { inherit: level ? {} : { ...base, ...styleRPr(id) }, heading: level > 0, sid: id };
          let text = await inlines(p, ctx);
          const sect = kid(pPr, 'sectPr');
          if (sect) text += `<span data-k="${keepRaw({ xml: slice(sect), kind: 'sect' })}" data-sect="1" contenteditable="false" class="od-line">Saut de section</span>`;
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
          if (on(pPr, 'pageBreakBefore')) css.push('page-break-before:always', 'border-top:2px dashed #94a3b8');
          const mk = kids(kid(pPr, 'rPr')).find((x) => TRACK.test(x.localName));
          const at = ` data-b="${k}"${css.length ? ` style="${css.join(';')}"` : ''}${mk ? ` data-pm="${/^(del|moveFrom)$/.test(mk.localName) ? 'd' : 'i'}" ${who(mk)}` : ''}`;
          if (listed) {
            const lvl = Math.min(8, parseInt(val(numPr, 'ilvl') || '0', 10) || 0);
            const { fmt, start: from } = levels[numId][lvl];
            const kind = (l) => (/^(bullet|none)$/.test(levels[numId][l].fmt) ? 'ul' : 'ol');
            const ltag = fmt === 'bullet' || fmt === 'none' ? 'ul' : 'ol';
            closeTo(lvl + 1);
            const last = open[lvl];
            if (last && last.tag === ltag && last.numId === numId) html += '</li>';
            else {
              closeTo(lvl);
              const count = (counters[numId] = counters[numId] || []);
              count.length = Math.min(count.length, lvl + 1);
              while (open.length < lvl) { const l = open.length; html += `<${kind(l)} data-n="${kind(l)[0]}${escHtml(numId)}"><li style="list-style:none">`; open.push({ tag: kind(l), numId }); }
              const first = from + (count[lvl] || 0);
              const type = Object.keys(OL_FORMATS).find((x) => OL_FORMATS[x] === fmt);
              html += ltag === 'ul' ? `<ul data-n="u${escHtml(numId)}">` : `<ol data-n="o${escHtml(numId)}"${type && type !== '1' ? ` type="${type}"` : ''}${first > 1 ? ` start="${first}"` : ''}>`;
              open.push({ tag: ltag, numId });
            }
            counters[numId] = counters[numId] || [];
            counters[numId][lvl] = (counters[numId][lvl] || 0) + 1;
            counters[numId].length = lvl + 1;
            html += `<li${at}>${text || '<br>'}`;
            return;
          }
          closeTo(0);
          if (!text && kid(kid(pPr, 'pBdr'), 'bottom')) { html += `<hr data-b="${k}">`; return; }
          if (/^<span data-k="[^"]*" data-pb="1"[^>]*>[^<]*<\/span>$/.test(text)) { html += PAGE_BREAK_HTML.replace('<div', `<div data-b="${k}"`); return; }
          const name = level ? `h${level}` : 'p';
          const one = `<${name}${at}>${text || '<br>'}</${name}>`;
          html += quote ? `<blockquote>${one}</blockquote>` : one;
        };

        const table = async (t) => {
          closeTo(0);
          const tPr = kid(t, 'tblPr');
          const rowKeys = [];
          const k = unit(t, 'tbl', { el: t, part, rows: rowKeys, tblPr: tPr ? slice(tPr) : '', merged: deep(t, 'vMerge').length > 0 });
          const rows = [];
          const openCells = {};
          const hasBorder = (b) => kids(b).some((x) => !/^(nil|none)$/.test(attr(x, 'val') || 'none'));
          const bordered = hasBorder(kid(tPr, 'tblBorders'))
            || chain(val(tPr, 'tblStyle')).some((s) => hasBorder(kid(kid(s, 'tblPr'), 'tblBorders')))
            || deep(t, 'tcBorders').some(hasBorder);
          const trs = kids(t).flatMap((x) => (x.localName === 'tr' ? [x] : x.localName === 'sdt' ? kids(kid(x, 'sdtContent'), 'tr') : []));
          for (const tr of trs) {
            const row = [];
            const rk = key();
            const trPr = kid(tr, 'trPr');
            const marks = kids(trPr).filter((x) => /^(ins|del)$/.test(x.localName));
            const cells = [];
            pkg.rows[rk] = { el: tr, cells, marks };
            rowKeys.push(rk);
            row.at = ` data-r="${rk}"${marks.length ? ` data-rt="${marks.some((m) => m.localName === 'del') ? 'd' : 'i'}" ${who(marks[0])}` : ''}`;
            let col = parseInt(val(trPr, 'gridBefore') || '0', 10) || 0;
            if (col) row.push({ span: col, down: 1, html: '', css: '', at: '' });
            for (const tc of kids(tr).flatMap((x) => (x.localName === 'tc' ? [x] : x.localName === 'sdt' ? kids(kid(x, 'sdtContent'), 'tc') : []))) {
              const pr = kid(tc, 'tcPr');
              const span = parseInt(val(pr, 'gridSpan') || '1', 10) || 1;
              const vm = kid(pr, 'vMerge');
              if (vm && attr(vm, 'val') !== 'restart' && openCells[col]) { openCells[col].down++; col += span; continue; }
              const ck = key();
              cells.push(ck);
              pkg.cells[ck] = { from: pr ? pos(pr).e : pos(tc).in, to: pos(tc).out, tcPr: pr ? slice(pr) : '' };
              const fill = attr(kid(pr, 'shd'), 'fill');
              const cell = { span, down: 1, at: ` data-c="${ck}"`, html: await blocks(tc, ck, true), css: /^[0-9a-f]{6}$/i.test(fill || '') ? `background-color:#${fill.toLowerCase()};` : '' };
              pkg.owners[ck].region = part.xml.slice(pkg.cells[ck].from, pkg.cells[ck].to);
              openCells[col] = vm ? cell : null;
              row.push(cell);
              col += span;
            }
            rows.push(row);
          }
          const border = bordered ? 'border:1px solid #cbd5e1;' : '';
          html += `<table data-b="${k}" style="width:100%;border-collapse:collapse;margin:12px 0;${inCell ? '' : baseCss(0).join(';')}"><tbody>${rows.map((r) => `<tr${r.at}>${r.map((c) => `<td${c.at}${c.span > 1 ? ` colspan="${c.span}"` : ''}${c.down > 1 ? ` rowspan="${c.down}"` : ''} style="${border}padding:6px 8px;vertical-align:top;${c.css}">${c.html}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
        };

        let pairs = 0;
        const visit = async (el) => {
          for (const c of kids(el)) {
            if (c.localName === 'p') await paragraph(c);
            else if (c.localName === 'tbl') await table(c);
            else if (c.localName === 'sdt' || c.localName === 'customXml' || TRACK.test(c.localName)) {
              const content = c.localName === 'sdt' ? kid(c, 'sdtContent') : c;
              const gallery = val(kid(kid(c, 'sdtPr'), 'docPartObj'), 'docPartGallery');
              if (content && (gallery === 'Table of Contents' || /<w:instrText[^>]*>\s*TOC\b/.test(slice(c)))) {
                closeTo(0);
                const lines = deep(content, 'p').map((p) => `<div>${escHtml(fieldText(kids(p)).out)}</div>`).join('');
                html += `<div data-b="${unit(c, 'raw')}" contenteditable="false" class="od-toc" title="Table des matières (menu Insertion pour la refaire)">${lines}</div>`;
                continue;
              }
              const real = kids(content).filter((x) => !/Pr$/.test(x.localName));
              if (!real.length) { hide(slice(c)); continue; }
              const pair = `${owner}/${pairs++}`;
              hide(part.xml.slice(pos(c).s, c.localName === 'sdt' ? pos(content).in : pos(real[0]).s), { pair });
              await visit(content);
              hide(part.xml.slice(pos(content).out, pos(c).e), { pair, close: true });
            } else if (c.localName === 'altChunk' || c.localName === 'oMathPara') {
              closeTo(0);
              html += `<div data-b="${unit(c, 'raw')}" contenteditable="false" class="od-chip">${c.localName === 'altChunk' ? '📎 Contenu incorporé' : `∑ ${escHtml(c.textContent.slice(0, 120))}`}</div>`;
            } else if (!/^(sectPr|tcPr|sdtPr|sdtEndPr|customXmlPr)$/.test(c.localName)) hide(slice(c), { close: /End$/.test(c.localName) });
          }
        };
        await visit(container);
        closeTo(0);
        // A single paragraph fills its cell without the margins of a paragraph.
        const one = inCell && html.match(/^<p( [^>]*)>([\s\S]*)<\/p>$/);
        if (one && !/<\/p>/.test(one[2])) return `<div${one[1]}>${one[2]}</div>`;
        return html;
      };
      const html = pkg.clean(await blocks(root, cid, false)) || '<p><br></p>';
      return { cid, part, el: root, html };
    };

    // b: text; f1, e1: notes; h0: header or footer. Read once, on demand.
    const read = {};
    pkg.container = (cid) => {
      if (!read[cid]) read[cid] = (async () => {
        let part = main, el = body;
        if (cid !== 'b') {
          const note = pkg.noteEls[cid];
          const hf = /^h/.test(cid) && pkg.hf[Number(cid.slice(1))];
          if (!note && !hf) return null;
          part = note ? note.part : await partOf(hf.path);
          if (!part) return null;
          el = note ? note.el : part.root;
        }
        const c = await readContainer(cid, part, el);
        const p = part.pos.get(el);
        c.from = cid === 'b' ? pkg.bodyFrom : p.in;
        c.to = cid === 'b' ? pkg.bodyTo : p.out;
        pkg.owners[cid].region = part.xml.slice(c.from, c.to);
        snapshot(pkg, inert(c.html));
        return c;
      })();
      return read[cid];
    };
    const { html } = await pkg.container('b');
    if (base.font && !fonts.includes(base.font)) fonts.unshift(base.font);
    return { html, warnings, fonts, pkg };
  }

  // ---------------------------------------------------------------------------
  // Tracked changes in the page
  // ---------------------------------------------------------------------------
  const LEAF = 'p,h1,h2,h3,h4,h5,h6,li,[data-b]:not(table):not(td)';
  const unwrap = (el) => { while (el.firstChild) el.parentNode.insertBefore(el.firstChild, el); el.remove(); };
  const fillEmpty = (el) => { if (el && el.isConnected && !el.textContent && !el.querySelector('img,br,table,[data-k],ul,ol')) el.appendChild(document.createElement('br')); };
  const joinNext = (root, el) => {
    if (!el.textContent.trim() && !el.querySelector('img,table,[data-k],ul,ol')) {
      if (root.querySelectorAll(LEAF).length > 1) el.remove(); else fillEmpty(el);
      return;
    }
    const all = Array.from(root.querySelectorAll(LEAF)).filter((x) => !x.contains(el) && !el.contains(x));
    const next = all.find((x) => el.compareDocumentPosition(x) & 4);
    if (!next || next.closest('td') !== el.closest('td') || next.querySelector('ul,ol,table') || el.querySelector('ul,ol') || next.tagName === 'HR' || /^false$/.test(next.getAttribute('contenteditable') || '')) return;
    if (el.lastChild && el.lastChild.nodeName === 'BR') el.lastChild.remove();
    while (next.firstChild) el.appendChild(next.firstChild);
    const list = next.parentElement;
    next.remove();
    if (/^(UL|OL|BLOCKQUOTE)$/.test(list.tagName) && !list.children.length) list.remove();
  };
  const changesOf = (root) => Array.from(root.querySelectorAll('[data-tc],[data-pm],[data-rt]')).filter((el) => !el.hasAttribute('data-tc') || el.textContent || el.querySelector('img,br,[data-k]'));
  // One change; yes: accept it, otherwise reject it.
  function settleChange(root, el, yes) {
    const done = (names) => names.forEach((n) => el.removeAttribute(n));
    if (el.hasAttribute('data-tc')) {
      const added = /^(ins|moveTo)$/.test(el.getAttribute('data-tc'));
      const leaf = el.parentElement.closest(LEAF);
      if (added === yes) unwrap(el); else el.remove();
      fillEmpty(leaf);
      if (leaf) leaf.normalize();
    } else if (el.hasAttribute('data-pm')) {
      const added = el.getAttribute('data-pm') === 'i';
      done(['data-pm', 'data-a', 'data-d', 'data-i']);
      if (added !== yes) joinNext(root, el);
    } else {
      const added = el.getAttribute('data-rt') === 'i';
      if (added === yes) done(['data-rt', 'data-a', 'data-d', 'data-i']);
      else { const t = el.closest('table'); el.remove(); if (t && !t.rows.length) t.remove(); }
    }
  }
  const settleAll = (root, yes) => {
    for (const sel of ['[data-tc]', '[data-pm]', '[data-rt]']) for (const el of Array.from(root.querySelectorAll(sel)).reverse()) if (el.isConnected || root.contains(el)) settleChange(root, el, yes);
    root.querySelectorAll('[data-mv]').forEach((x) => x.remove());
  };
  const stamp = () => `${new Date().toISOString().slice(0, 19)}Z`;
  const tcElement = (kind, author) => {
    const el = document.createElement(kind);
    el.setAttribute('data-tc', kind);
    el.setAttribute('data-a', author);
    el.setAttribute('data-d', stamp());
    if (kind === 'del') el.setAttribute('contenteditable', 'false');
    el.title = `${kind === 'del' ? 'Supprimé' : 'Ajouté'} par ${author}`;
    return el;
  };
  // Marks a range as deleted, or really removes the text that the same author just added.
  function trackDelete(root, range, author) {
    const picked = [];
    const { startContainer: sc, startOffset: so, endContainer: ec, endOffset: eo } = range;
    const startLeaf = (sc.nodeType === 1 ? sc : sc.parentElement).closest(LEAF);
    const endLeaf = (ec.nodeType === 1 ? ec : ec.parentElement).closest(LEAF);
    const walker = document.createTreeWalker(root, 5);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!range.intersectsNode(n)) continue;
      if (n.parentElement.closest('[data-tc="del"],[data-tc="moveFrom"],[data-k],[data-toc]') || (n.nodeType === 1 && !n.matches('img,br,[data-k]'))) continue;
      if (n.nodeType === 1) {
        if (n.matches('.od-inv,[data-cr],[data-sect]')) continue;
        const r = document.createRange();
        r.selectNode(n);
        if (range.compareBoundaryPoints(0, r) <= 0 && range.compareBoundaryPoints(2, r) >= 0 && (n.nodeName !== 'BR' || n.nextSibling)) picked.push(n);
      } else {
        const a = n === sc ? so : 0, b = n === ec ? eo : n.nodeValue.length;
        if (b > a) picked.push([n, a, b]);
      }
    }
    let first = null, last = null;
    for (const p of picked) {
      let n = p;
      if (Array.isArray(p)) { n = p[0]; if (p[2] < n.nodeValue.length) n.splitText(p[2]); if (p[1]) n = n.splitText(p[1]); }
      const mine = n.parentElement.closest('ins[data-tc="ins"]');
      if (mine && mine.getAttribute('data-a') === author) {
        const spot = document.createTextNode('');
        n.replaceWith(spot);
        first = first || spot; last = spot;
        continue;
      }
      const near = (x) => x && x.nodeType === 1 && x.matches('del[data-tc="del"]') && x.getAttribute('data-a') === author;
      let del;
      if (near(n.previousSibling)) { del = n.previousSibling; del.appendChild(n); }
      else if (near(n.nextSibling)) { del = n.nextSibling; del.insertBefore(n, del.firstChild); }
      else { del = tcElement('del', author); n.replaceWith(del); del.appendChild(n); }
      first = first || del; last = del;
    }
    if (startLeaf && endLeaf && startLeaf !== endLeaf) {
      for (const l of Array.from(root.querySelectorAll(LEAF))) {
        if (l === endLeaf || !(l === startLeaf || (startLeaf.compareDocumentPosition(l) & 4 && l.compareDocumentPosition(endLeaf) & 4))) continue;
        if (l.getAttribute('data-pm') === 'i' && l.getAttribute('data-a') === author) { ['data-pm', 'data-a', 'data-d'].forEach((a) => l.removeAttribute(a)); joinNext(root, l); break; }
        l.setAttribute('data-pm', 'd');
        l.setAttribute('data-a', author);
        l.setAttribute('data-d', stamp());
      }
    }
    return { first, last };
  }
  // Adds text at the start of a range, marked as inserted. Returns the text node.
  function trackInsert(range, text, author) {
    let { startContainer: n, startOffset: at } = range;
    const near = (n.nodeType === 1 ? n : n.parentElement);
    const mine = near.closest('ins[data-tc="ins"]');
    if (mine && mine.getAttribute('data-a') === author) {
      if (n.nodeType === 3) { n.insertData(at, text); return { node: n, offset: at + text.length }; }
      const t = document.createTextNode(text);
      n.insertBefore(t, n.childNodes[at] || null);
      return { node: t, offset: text.length };
    }
    // Text just before, typed by the same author.
    const prev = n.nodeType === 1 ? n.childNodes[at - 1] : at === 0 ? n.previousSibling : null;
    if (prev && prev.nodeType === 1 && prev.matches('ins[data-tc="ins"]') && prev.getAttribute('data-a') === author && prev.lastChild && prev.lastChild.nodeType === 3) {
      prev.lastChild.appendData(text);
      return { node: prev.lastChild, offset: prev.lastChild.nodeValue.length };
    }
    const closed = near.closest('[contenteditable="false"]');
    const r = range.cloneRange();
    if (closed && closed.matches('[data-tc],[data-k],[data-fn]')) r.setStartAfter(closed);
    r.collapse(true);
    const ins = tcElement('ins', author);
    ins.appendChild(document.createTextNode(text));
    const leaf = near.closest(LEAF);
    const other = near.closest('ins[data-tc]');
    if (other) { // an insertion cannot contain another one
      r.setEndAfter(other);
      const rest = r.extractContents();
      other.after(ins, rest);
      if (!other.textContent && !other.querySelector('img,br,[data-k]')) other.remove();
    } else r.insertNode(ins);
    if (leaf) leaf.querySelectorAll('br').forEach((b) => { if (leaf.lastChild === b && b.previousSibling === ins) b.remove(); });
    return { node: ins.firstChild, offset: text.length };
  }

  // ---------------------------------------------------------------------------
  // Mail merge: data and fields
  // ---------------------------------------------------------------------------
  function parseCsv(text) {
    const src = text.replace(/^\ufeff/, '');
    const head = src.split(/\r?\n/, 1)[0].replace(/"[^"]*"/g, '');
    const sep = [';', '\t', ','].reduce((a, b) => (head.split(b).length > head.split(a).length ? b : a));
    const rows = [[]];
    let cell = '', quoted = false;
    for (let i = 0; i < src.length; i++) {
      const c = src[i];
      if (quoted) { if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c; }
      else if (c === '"' && !cell) quoted = true;
      else if (c === sep) { rows[rows.length - 1].push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && src[i + 1] === '\n') i++; rows[rows.length - 1].push(cell); cell = ''; rows.push([]); }
      else cell += c;
    }
    rows[rows.length - 1].push(cell);
    return rows;
  }
  // First sheet of a workbook, values only.
  async function parseXlsx(bytes) {
    const zip = await window.JSZip.loadAsync(bytes);
    const get = async (n) => (zip.file(n) ? xmlPart(await zip.file(n).async('string'), n).root : null);
    const book = await get('xl/workbook.xml');
    if (!book) throw new Error('ce fichier n’est pas un classeur Excel');
    const rid = attr(deep(book, 'sheet')[0], 'id');
    const rel = kids(await get('xl/_rels/workbook.xml.rels')).find((r) => attr(r, 'Id') === rid);
    const sheet = await get(rel ? resolvePath(attr(rel, 'Target'), 'xl/') : 'xl/worksheets/sheet1.xml');
    const shared = kids(await get('xl/sharedStrings.xml'), 'si').map((s) => deep(s, 't').filter((t) => t.parentElement.localName !== 'rPh').map((t) => t.textContent).join(''));
    const st = await get('xl/styles.xml');
    const custom = {};
    deep(st, 'numFmt').forEach((f) => { custom[attr(f, 'numFmtId')] = attr(f, 'formatCode') || ''; });
    const dates = kids(kid(st, 'cellXfs')).map((x) => { const n = Number(attr(x, 'numFmtId')); return (n >= 14 && n <= 17) || n === 22 || /[dy]/i.test((custom[n] || '').replace(/"[^"]*"|\[[^\]]*\]/g, '')); });
    return deep(sheet, 'row').map((r) => {
      const row = [];
      for (const c of kids(r, 'c')) {
        const col = Array.from((attr(c, 'r') || '').replace(/\d+/g, '')).reduce((n, l) => n * 26 + l.charCodeAt(0) - 64, 0) - 1;
        const t = attr(c, 't');
        const v = (kid(c, 'v') || {}).textContent || '';
        let s = t === 's' ? shared[Number(v)] || '' : t === 'inlineStr' ? deep(c, 't').map((x) => x.textContent).join('') : t === 'b' ? (v === '1' ? 'Oui' : 'Non') : v;
        if (!t || t === 'n') {
          if (s && dates[Number(attr(c, 's') || 0)]) s = new Date(Math.round((Number(v) - 25569) * 864e5)).toLocaleDateString('fr-FR', { timeZone: 'UTC' });
          else if (/\./.test(s)) s = String(parseFloat(Number(s).toPrecision(12))).replace('.', ',');
        }
        row[col < 0 ? row.length : col] = s;
      }
      return Array.from(row, (x) => x || '');
    });
  }
  const toRecords = (rows) => {
    const full = rows.filter((r) => r.some((c) => c.trim()));
    const fields = (full.shift() || []).map((f, i) => f.trim() || `Colonne ${i + 1}`);
    return { fields, records: full.map((r) => Object.fromEntries(fields.map((f, i) => [f, (r[i] || '').trim()]))) };
  };
  // Copy of the page with the fields of one record. `unknown` receives the names not found.
  function fillFields(root, record, unknown = new Set()) {
    const copy = root.cloneNode(true);
    copy.normalize();
    const by = Object.fromEntries(Object.keys(record).map((k) => [k.toLowerCase(), record[k]]));
    const walker = document.createTreeWalker(copy, 4);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.nodeValue.includes('{{')) continue;
      n.nodeValue = n.nodeValue.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (m, name) => {
        const v = by[name.toLowerCase()];
        if (v === undefined) unknown.add(name);
        return v === undefined ? m : v;
      });
    }
    return copy;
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

  const toBase64 = (bytes) => {
    let out = '';
    for (let i = 0; i < bytes.length; i += 32768) out += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
    return btoa(out);
  };
  const fromBase64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

  const STYLE = `
    .od-col{width:100%;max-width:794px;margin:0 auto}
    .od-col.od-land{max-width:1123px}
    .od-col .office-a4-paper{max-width:none;box-sizing:border-box}
    .od-page [data-b]:not(table){white-space:pre-wrap;tab-size:4}
    .od-page .od-chip,.od-page .od-field{background:#eef2ff;border-radius:4px;color:#3730a3;white-space:normal}
    .od-page .od-chip{display:inline-block;border:1px solid #c7d2fe;padding:0 5px;font-size:.82em}
    .od-page .od-inv::before{content:"\\2060";border-left:1px dotted #a5b4fc}
    .od-page .od-line{display:block;border-top:2px dashed #94a3b8;margin:12px 0;color:#94a3b8;font-size:.7rem;text-align:center}
    .od-page .od-note{color:#2563eb;cursor:pointer}
    .od-page .od-cmt{cursor:pointer;font-size:.7em}
    .od-page ins[data-tc]{color:#15803d;text-decoration:underline;background:#f0fdf4}
    .od-page del[data-tc]{color:#b91c1c;text-decoration:line-through;background:#fef2f2}
    .od-page [data-pm="i"]::after{content:"\\00b6";color:#15803d}
    .od-page [data-pm="d"]::after{content:"\\00b6";color:#b91c1c}
    .od-page [data-rt="i"]{background:#f0fdf4}.od-page [data-rt="d"]{background:#fef2f2;text-decoration:line-through}
    .od-page .od-toc{border:1px dashed #94a3b8;border-radius:6px;padding:10px 14px;margin:12px 0;white-space:normal}
    .od-page .od-toc [data-l]{display:flex;justify-content:space-between;gap:12px}
    .od-page [data-cap]::first-letter{float:left;font-size:3.3em;line-height:.8;padding:.05em .07em 0 0}
    @supports (initial-letter:3){.od-page [data-cap]::first-letter{float:none;font-size:inherit;line-height:inherit;initial-letter:3;padding:0 .08em 0 0}}
    .od-page [data-full]{margin:14px calc(-1*var(--od-o,58px)) 14px calc(-1*var(--od-i,58px))!important;clear:both}
    .od-page [data-full] img{display:block;width:100%!important;aspect-ratio:var(--od-ar,.707);object-fit:cover}
    .od-page h1,.od-page h2,.od-page table{clear:both}
    .od-imgbar{display:none;align-items:center;gap:6px;flex-wrap:wrap;padding:7px 10px;border-radius:10px;background:var(--bg-soft);border:1px solid var(--border);font-size:.78rem}
    .od-imgbar .select{width:auto;padding:4px 6px;font-size:.76rem}
    .od-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px;margin:8px 0}
    .od-grid button{background:#fff;color:#0f172a;border:1px solid var(--border);border-radius:8px;padding:8px;cursor:pointer;min-height:64px;overflow:hidden;font-size:.76rem}
    .od-grid button:hover,.od-grid button.on{outline:2px solid #2563eb}.od-grid img{display:block;max-width:100%;max-height:64px;margin:0 auto 6px}
    .od-form{display:grid;grid-template-columns:1fr 1fr;gap:4px 14px;font-size:.82rem}.od-form .od-all{grid-column:1/-1}
    .od-box .od-form input[type=checkbox]{width:auto;margin:0 7px 0 0}.od-box input[type=color]{height:34px;padding:2px}
    .od-info{background:var(--bg-soft);border:1px solid var(--border);border-radius:8px;padding:9px 11px;font-size:.8rem;margin:6px 0}
    @media (max-width:640px){.od-form{grid-template-columns:1fr}}
    .od-page .od-toc [data-l="2"]{padding-left:16px}.od-page .od-toc [data-l="3"]{padding-left:32px}
    ::highlight(od-comment){background-color:#fde68a}
    .od-notes{background:#fff;color:#0f172a;margin-top:10px;border-radius:4px;padding:14px 58px;font-size:.82rem}
    .od-notes .od-row{display:flex;gap:8px;margin:4px 0}.od-notes .od-rich{flex:1;min-height:1.3em;outline:none;border-bottom:1px dotted #cbd5e1}
    .od-notes p{margin:0}
    @media (min-width:900px){.office-docs-body.od-rev{grid-template-columns:210px minmax(0,1fr) 270px}.office-docs-body.od-noplan{grid-template-columns:minmax(0,1fr)}.office-docs-body.od-noplan.od-rev{grid-template-columns:minmax(0,1fr) 270px}}
    .od-card{border:1px solid var(--border);border-radius:8px;padding:8px;margin-bottom:7px;font-size:.78rem;overflow-wrap:anywhere;white-space:pre-wrap}
    .od-card.od-reply{margin-left:14px}.od-card .od-who{color:var(--text-muted);font-size:.7rem;margin-bottom:3px}
    .od-card .btn{margin:6px 5px 0 0;padding:2px 8px;font-size:.72rem}
    .od-modal{position:fixed;inset:0;background:rgba(15,23,42,.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px}
    .od-box{background:var(--bg-elevated,var(--bg-card,#fff));color:var(--text,inherit);border:1px solid var(--border);border-radius:12px;padding:16px;width:100%;max-width:560px;max-height:90vh;overflow:auto}
    .od-box.od-wide{max-width:880px}.od-box h3{margin:0 0 10px}.od-box .od-foot{display:flex;gap:8px;justify-content:flex-end;margin-top:14px}
    .od-box .od-rich{background:#fff;color:#0f172a;border:1px solid var(--border);border-radius:6px;padding:10px;min-height:70px;outline:none}
    .od-box textarea,.od-box input,.od-box select{width:100%;box-sizing:border-box;margin:4px 0 8px}
  `;

  window.renderOfficeDocsTool = function renderOfficeDocsTool(root, helpers) {
    const { $, $$, showToast, downloadBlob, incrementProcessed } = helpers;
    const panel = root.closest('.workspace-panel');
    if (panel) panel.classList.add('studio-mode');

    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(AUTOSAVE_KEY) || 'null'); } catch {}
    const clean = (html) => (window.DOMPurify ? window.DOMPurify.sanitize(html, {
      USE_PROFILES: { html: true },
      ADD_ATTR: ['target', 'contenteditable'],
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
    // The opened file, and what was edited outside the page (notes, comments, headers...).
    let pkg = null;
    let packageId = (saved && saved.packageId) || '';
    let state = { ...freshState(), ...((saved && saved.state) || {}) };
    let tracking = false;
    let author = '';
    try { author = localStorage.getItem(AUTHOR_KEY) || ''; } catch {}
    let merge = null; // mail merge data

    root.innerHTML = `
      <style>${STYLE}</style>
      <style id="odBookCss"></style>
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
                    <button type="button" class="gdoc-menu-item" data-od-act="import"><span>📂 Importer (.docx, .docm, .html, .rtf, .txt, .md)</span></button>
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
                    <button type="button" class="gdoc-menu-item" data-od-act="image"><span>🖼 Image (puis cliquez dessus pour la régler)</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-act="fullimage"><span>🖼 Image pleine page</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-act="art"><span>✨ Formes, bannières et ornements</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-act="fx"><span>🅰 Effets de texte</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-act="cap"><span>🔠 Lettrine (grande première lettre)</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-act="signs"><span>⁂ Caractères spéciaux</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-act="link"><span>🔗 Lien hypertexte</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-act="checklist"><span>☑ Liste à cocher</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-act="date"><span>📅 Date du jour</span></button>
                    <button type="button" class="gdoc-menu-item" data-cmd="insertHorizontalRule"><span>― Ligne de séparation</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-act="pagebreak"><span>📄 Saut de page</span></button>
                    <div class="gdoc-menu-sep"></div>
                    <button type="button" class="gdoc-menu-item" data-od-act="note"><span>¹ Note de bas de page</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-act="toc"><span>📑 Table des matières</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-act="comment"><span>💬 Commentaire</span></button>
                  </div>
                </div>
                <div class="gdoc-menu">
                  <button type="button" class="gdoc-menu-trigger">Mise en page</button>
                  <div class="gdoc-menu-dropdown">
                    <button type="button" class="gdoc-menu-item" data-od-act="paper"><span>📐 Format du papier et marges</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-act="titles"><span>🎨 Styles de titres</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-act="hf"><span>📰 En-tête, pied de page et numéros</span></button>
                    <div class="gdoc-menu-sep"></div>
                    <button type="button" class="gdoc-menu-item" data-od-act="portrait"><span>▯ Orientation portrait</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-act="landscape"><span>▭ Orientation paysage</span></button>
                  </div>
                </div>
                <div class="gdoc-menu">
                  <button type="button" class="gdoc-menu-trigger">Livre</button>
                  <div class="gdoc-menu-dropdown">
                    <button type="button" class="gdoc-menu-item" data-od-act="booknew"><span>📖 Nouveau livre (gabarits Amazon KDP)</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-act="bookfmt"><span>📐 Mettre ce document au format Amazon KDP</span></button>
                    <div class="gdoc-menu-sep"></div>
                    <button type="button" class="gdoc-menu-item" data-od-act="bookcheck"><span>✓ Vérifier avant l’envoi à Amazon</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-act="bookcover"><span>🎨 Taille et gabarit de la couverture</span></button>
                  </div>
                </div>
                <div class="gdoc-menu">
                  <button type="button" class="gdoc-menu-trigger">Révision</button>
                  <div class="gdoc-menu-dropdown">
                    <button type="button" class="gdoc-menu-item" data-od-act="track"><span>✍ Suivre les modifications : <b id="odTrackLabel">non</b></span></button>
                    <button type="button" class="gdoc-menu-item" data-od-act="review"><span>🗂 Commentaires et modifications</span></button>
                    <div class="gdoc-menu-sep"></div>
                    <button type="button" class="gdoc-menu-item" data-od-act="acceptall"><span>✓ Accepter toutes les modifications</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-act="rejectall"><span>✕ Refuser toutes les modifications</span></button>
                  </div>
                </div>
                <div class="gdoc-menu">
                  <button type="button" class="gdoc-menu-trigger">Publipostage</button>
                  <div class="gdoc-menu-dropdown">
                    <button type="button" class="gdoc-menu-item" data-od-act="mergedata"><span>1. Choisir la liste (.csv ou .xlsx)</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-act="mergefield"><span>2. Insérer un champ</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-act="mergeview"><span>3. Aperçu</span></button>
                    <button type="button" class="gdoc-menu-item" data-od-act="mergemake"><span>4. Créer le document Word</span></button>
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
            <input type="file" id="odImportInput" accept=".docx,.docm,.dotx,.dotm,.html,.htm,.rtf,.txt,.md" style="display:none;" />
            <input type="file" id="odMergeInput" accept=".csv,.txt,.xlsx" style="display:none;" />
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

        <div class="od-imgbar" id="odImgBar">
          <strong>Image</strong>
          <label style="display:flex;align-items:center;gap:6px;">Largeur <input type="range" min="5" max="100" data-im="w" style="width:120px;" /> <span data-im="wl"></span></label>
          <button type="button" class="btn btn-sm" data-im="left">À gauche</button><button type="button" class="btn btn-sm" data-im="center">Centrée</button><button type="button" class="btn btn-sm" data-im="right">À droite</button>
          <select class="select" data-im="fl" title="Texte autour de l’image"><option value="">Texte dessous</option><option value="left">Texte à droite de l’image</option><option value="right">Texte à gauche de l’image</option></select>
          <select class="select" data-im="fr" title="Cadre"><option value="">Sans cadre</option><option value="round">Coins arrondis</option><option value="circle">Ovale</option><option value="border">Bordure</option><option value="shadow">Ombre</option></select>
          <button type="button" class="btn btn-sm" data-im="cap">Légende</button><button type="button" class="btn btn-sm" data-im="full">Pleine page</button><button type="button" class="btn btn-sm" data-im="del">Supprimer</button><button type="button" class="btn btn-sm" data-im="ok">✕</button>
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
            <div class="od-col" id="odCol">
            <div class="office-a4-paper od-page" id="odEditor" contenteditable="true" spellcheck="true">${(saved && saved.html && clean(saved.html)) || TEMPLATES.blank.html}</div>
            <div class="od-notes od-page" id="odNotes" style="display:none;"></div>
            </div>
          </div>

          <aside class="office-docs-outline" id="odReview" style="display:none;">
            <div class="studio-thumbs-head" style="margin-bottom:8px;"><span>Commentaires et modifications</span></div>
            <div id="odReviewList"></div>
          </aside>
        </div>

        <!-- STATUS BAR -->
        <div class="gdoc-statusbar">
          <div class="gdoc-status-group">
            <span id="odWordStats" style="font-family:var(--font-mono);">0 mots • 0 caractères • ~1 min</span>
          </div>
          <div class="gdoc-status-group">
            <button type="button" class="gdoc-tbtn" id="odToggleOutlineBtn" title="Afficher / masquer le plan">◧ Plan</button>
            <button type="button" class="gdoc-tbtn" id="odTrackBtn" title="Suivre les modifications" style="width:auto;padding:0 8px;">✍ Suivi : non</button>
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
      $('#odWordStats', root).textContent = `${words} mots • ${chars} car. • ~${mins} min • ≈ ${pageMap().total} p.`;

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
      const draft = { title: titleInput.value.trim() || 'document', html: editor.innerHTML, dirty, losses, openedTitle, packageId, state };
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
    const refreshNow = () => { clearTimeout(refreshTimer); refreshTimer = null; updateToc(); updateOutlineAndStats(); updateMarks(); saveDraft(); };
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
      pkg = info.pkg || null;
      packageId = pkg ? `${pkg.tag}-${pkg.bytes.length}` : '';
      state = { ...freshState(), ...(info.state || {}) };
      if (!pkg) try { localStorage.removeItem(PACKAGE_KEY); } catch {}
      notesKey = null;
      undoStack.length = redoStack.length = 0;
      applyOrientation();
      refreshNow();
    };

    // The original file is kept with the draft, so that nothing is lost after a restart.
    const keepPackage = async (p) => {
      const data = { id: packageId, b64: toBase64(p.bytes) };
      try {
        if (data.b64.length > 1500000) throw new Error('too big'); // leaves room for the draft
        localStorage.setItem(PACKAGE_KEY, JSON.stringify(data));
      } catch {
        try {
          localStorage.removeItem(PACKAGE_KEY);
          if (!helpers.storeDraft) throw new Error('no store');
          await helpers.storeDraft(PACKAGE_STORE_KEY, data);
        } catch {
          showToast('Le fichier d’origine n’a pas pu être gardé avec le brouillon : enregistrez votre document avant de fermer Toolityy, sinon ses éléments particuliers seront perdus.');
        }
      }
    };
    const restorePackage = async (id) => {
      let data = null;
      try { data = JSON.parse(localStorage.getItem(PACKAGE_KEY) || 'null'); } catch {}
      if (!data || data.id !== id) data = helpers.readDraft ? await Promise.resolve(helpers.readDraft(PACKAGE_STORE_KEY)).catch(() => null) : null;
      if (!data || data.id !== id) return null;
      try { return (await readRealDocx(fromBase64(data.b64), clean)).pkg; } catch { return null; }
    };

    // -----------------------------------------------------------------------
    // Selection, undo of changes made without an editing command, dialogs
    // -----------------------------------------------------------------------
    let lastRange = null;
    const noteRange = () => {
      const sel = window.getSelection();
      if (sel && sel.rangeCount && editor.contains(sel.anchorNode) && editor.contains(sel.focusNode)) lastRange = sel.getRangeAt(0).cloneRange();
    };
    document.addEventListener('selectionchange', noteRange);
    const caret = () => {
      noteRange();
      if (lastRange && editor.contains(lastRange.startContainer)) return lastRange.cloneRange();
      const r = document.createRange();
      r.selectNodeContents(editor.lastElementChild || editor);
      r.collapse(false);
      return r;
    };
    const setCaret = (node, offset) => {
      const r = document.createRange();
      r.setStart(node, offset);
      r.collapse(true);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
      lastRange = r.cloneRange();
    };
    const undoStack = [], redoStack = [];
    let nativeSince = false; // the browser has something more recent to undo
    const caretPath = () => { // child numbers down to the caret
      const r = lastRange;
      if (!r || !editor.contains(r.startContainer)) return null;
      const path = [r.startOffset];
      for (let n = r.startContainer; n !== editor; n = n.parentNode) path.unshift(Array.prototype.indexOf.call(n.parentNode.childNodes, n));
      return path;
    };
    const snap = () => ({ html: editor.innerHTML, state: JSON.stringify(state), path: caretPath() });
    const remember = () => {
      undoStack.push(snap());
      redoStack.length = 0;
      let size = 0;
      for (let i = undoStack.length - 1; i >= 0; i--) { size += undoStack[i].html.length; if (size > 4e7 || undoStack.length - i > 60) { undoStack.splice(0, i); break; } }
      nativeSince = false;
    };
    const manual = (fn) => { remember(); const r = fn(); touched(); return r; };
    const travel = (from, to) => {
      if (!from.length) return false;
      to.push(snap());
      const x = from.pop();
      editor.innerHTML = x.html;
      state = JSON.parse(x.state);
      if (x.path) {
        let n = editor;
        for (const i of x.path.slice(0, -1)) n = n.childNodes[i] || n;
        setCaret(n, Math.min(x.path[x.path.length - 1], (n.nodeType === 3 ? n.nodeValue : n.childNodes).length));
      }
      applyOrientation();
      notesKey = null;
      nativeSince = false;
      touched();
      return true;
    };
    const canNative = () => { try { return document.queryCommandEnabled('undo'); } catch { return false; } };
    const undo = () => { if ((nativeSince && canNative()) || !travel(undoStack, redoStack)) return false; return true; };

    const dialog = (title, build, ok = 'Valider', wide = false) => new Promise((resolve) => {
      const veil = document.createElement('div');
      veil.className = 'od-modal';
      const box = document.createElement('div');
      box.className = `od-box${wide ? ' od-wide' : ''}`;
      const h = document.createElement('h3');
      h.textContent = title;
      const content = document.createElement('div');
      const foot = document.createElement('div');
      foot.className = 'od-foot';
      const close = (v) => { veil.remove(); resolve(v); };
      const button = (label, v, cls = '') => { const b = document.createElement('button'); b.type = 'button'; b.className = `btn btn-sm ${cls}`; b.textContent = label; b.addEventListener('click', () => close(v)); foot.appendChild(b); };
      button('Fermer', false);
      if (ok) button(ok, true, 'btn-primary');
      box.append(h, content, foot);
      veil.appendChild(box);
      veil.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') close(false); });
      $('#odShell', root).appendChild(veil);
      build(content, close);
      const first = content.querySelector('textarea,input,[contenteditable="true"]');
      if (first) first.focus();
    });
    const askAuthor = async () => {
      if (author) return true;
      let input;
      if (!await dialog('Votre nom', (c) => {
        c.innerHTML = '<p>Il sera inscrit dans le document avec vos commentaires et vos modifications.</p><input class="input" maxlength="80" />';
        input = c.querySelector('input');
      })) return false;
      author = input.value.trim() || 'Auteur';
      try { localStorage.setItem(AUTHOR_KEY, author); } catch {}
      return true;
    };

    // -----------------------------------------------------------------------
    // Notes, comments and tracked changes shown around the page
    // -----------------------------------------------------------------------
    let notesKey = null;
    const refs = (sel) => Array.from(editor.querySelectorAll(sel)).filter((x) => !x.closest('[data-toc]'));
    async function renderNotes() {
      const count = { f: 0, e: 0 };
      const order = [];
      for (const x of refs('sup[data-fn]')) {
        const id = x.getAttribute('data-fn');
        let o = order.find((y) => y.id === id);
        if (!o) { o = { id, no: String(++count[id[0]]) }; order.push(o); }
        if (x.textContent !== o.no) x.textContent = o.no;
      }
      const key = order.map((o) => o.id).join();
      if (key === notesKey) return;
      notesKey = key;
      const items = await Promise.all(order.map(async (o) => {
        const c = state.notes[o.id] === undefined && pkg ? await pkg.container(o.id) : null;
        return { ...o, html: state.notes[o.id] !== undefined ? clean(state.notes[o.id]) : c ? c.html : '' };
      }));
      if (key !== notesKey) return;
      const zone = $('#odNotes', root);
      zone.style.display = items.length ? '' : 'none';
      zone.innerHTML = items.length ? '<strong>Notes</strong>' : '';
      for (const it of items) {
        const row = document.createElement('div');
        row.className = 'od-row';
        const no = document.createElement('span');
        no.textContent = `${it.no}${it.id[0] === 'e' ? ' (fin)' : ''}.`;
        const text = document.createElement('div');
        text.className = 'od-rich';
        text.contentEditable = 'true';
        text.setAttribute('data-note', it.id);
        text.innerHTML = it.html;
        text.querySelectorAll('.od-note').forEach((x) => { if (x.textContent !== it.no) x.textContent = it.no; });
        text.addEventListener('input', () => { state.notes[it.id] = text.innerHTML; touched(); });
        row.append(no, text);
        zone.appendChild(row);
      }
    }
    const comments = () => {
      const all = [...(pkg ? pkg.comments : []), ...state.comments].filter((c) => !state.deleted.includes(c.id));
      const order = refs('[data-cr]').map((x) => x.getAttribute('data-cr'));
      return all.filter((c) => order.includes(c.id)).sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    };
    function highlight() {
      if (!window.CSS || !CSS.highlights || !window.Highlight) return;
      const ranges = [];
      for (const c of refs('[data-cs]')) {
        const end = refs('[data-ce]').find((x) => x.getAttribute('data-ce') === c.getAttribute('data-cs'));
        if (!end) continue;
        const r = document.createRange();
        r.setStartAfter(c);
        r.setEndBefore(end);
        ranges.push(r);
      }
      CSS.highlights.set('od-comment', new Highlight(...ranges));
    }
    const reviewOpen = () => $('#odReview', root).style.display !== 'none';
    const showReview = (show) => {
      $('#odReview', root).style.display = show ? '' : 'none';
      root.querySelector('.office-docs-body').classList.toggle('od-rev', show);
      if (show) renderReview();
    };
    const when = (d) => (d ? new Date(d).toLocaleDateString('fr-FR') : '');
    function renderReview() {
      const list = $('#odReviewList', root);
      list.innerHTML = '';
      const card = (who, text, cls, buttons, target) => {
        const d = document.createElement('div');
        d.className = `od-card ${cls}`;
        const w = document.createElement('div');
        w.className = 'od-who';
        w.textContent = who;
        const t = document.createElement('div');
        t.textContent = text;
        t.style.cursor = 'pointer';
        t.addEventListener('click', () => target && target.scrollIntoView && target.scrollIntoView({ behavior: 'smooth', block: 'center' }));
        d.append(w, t);
        for (const [label, fn] of buttons) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'btn btn-sm';
          b.textContent = label;
          b.addEventListener('click', fn);
          d.appendChild(b);
        }
        list.appendChild(d);
        return d;
      };
      const cs = comments();
      const shown = cs.filter((c) => !c.parent || !cs.some((x) => x.id === c.parent));
      for (const c of shown.flatMap((x) => [x, ...cs.filter((y) => y.parent === x.id)])) {
        const reply = !shown.includes(c);
        card(`💬 ${c.author || '?'} ${when(c.date)}`, c.text, reply ? 'od-reply' : '', [...(reply ? [] : [['Répondre', () => addComment(c)]]), ['Supprimer', () => deleteComment(c.id)]],
          refs('[data-cr]').find((x) => x.getAttribute('data-cr') === c.id)).setAttribute('data-comment', c.id);
      }
      const changes = changesOf(editor);
      for (const el of changes.slice(0, 200)) {
        const tc = el.getAttribute('data-tc');
        const added = tc ? /^(ins|moveTo)$/.test(tc) : (el.getAttribute('data-pm') || el.getAttribute('data-rt')) === 'i';
        const what = tc ? el.textContent.slice(0, 160) || 'élément' : el.hasAttribute('data-pm') ? 'Fin de paragraphe' : 'Ligne de tableau';
        const settle = (yes) => () => { manual(() => settleChange(editor, el, yes)); refreshNow(); };
        card(`${added ? '➕ Ajouté' : '➖ Supprimé'} par ${el.getAttribute('data-a') || '?'} ${when(el.getAttribute('data-d'))}`, what, '', [['Accepter', settle(true)], ['Refuser', settle(false)]], el);
      }
      if (changes.length > 200) card('', `… et ${changes.length - 200} autres modifications.`, '', []);
      if (pkg && pkg.fmtChanges && !state.fmt) card('Mise en forme', `${pkg.fmtChanges} changement(s) de mise en forme suivi(s). « Accepter tout » ou « Refuser tout » les règle à l’enregistrement.`, '', []);
      if (!list.children.length) list.textContent = 'Aucun commentaire ni modification suivie.';
    }
    function updateMarks() {
      void renderNotes();
      highlight();
      if (reviewOpen()) renderReview();
    }

    const place = (r, ...els) => { const f = document.createDocumentFragment(); f.append(...els); r.insertNode(f); };
    const tagged = (name, attrs, text = '') => {
      const e = document.createElement(name);
      for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
      e.setAttribute('contenteditable', 'false');
      e.textContent = text;
      return e;
    };
    async function addComment(parent) {
      const range = caret();
      if (!await askAuthor()) return;
      let area;
      if (!await dialog(parent ? 'Répondre au commentaire' : 'Nouveau commentaire', (c) => { c.innerHTML = '<textarea class="input" rows="4"></textarea>'; area = c.querySelector('textarea'); })) return;
      const text = area.value.trim();
      if (!text) return;
      const id = String(Math.max(0, ...[...(pkg ? pkg.comments : []), ...state.comments].map((c) => parseInt(c.id, 10) || 0)) + 1);
      const cs = tagged('span', { 'data-cs': id, class: 'od-inv' }), ce = tagged('span', { 'data-ce': id, class: 'od-inv' }), cr = tagged('sup', { 'data-cr': id, class: 'od-cmt', title: 'Voir le commentaire' }, '💬');
      manual(() => {
        if (parent) {
          const at = (n) => refs(`[${n}]`).find((x) => x.getAttribute(n) === parent.id);
          const end = at('data-cr');
          (at('data-cs') || end).after(cs);
          end.after(ce, cr);
        } else {
          const leaf = (n) => (n.nodeType === 1 ? n : n.parentElement).closest(LEAF);
          const a = leaf(range.startContainer), b = leaf(range.endContainer);
          if (range.endOffset === 0 && a && b && a !== b) range.setEnd(a, a.childNodes.length);
          const end = range.cloneRange();
          end.collapse(false);
          range.collapse(true);
          place(end, ce, cr);
          place(range, cs);
        }
        state.comments.push({ id, author, initials: author.split(/\s+/).map((x) => x[0]).join('').slice(0, 3).toUpperCase(), date: stamp(), text, parent: parent ? parent.id : null });
      });
      refreshNow();
      showReview(true);
    }
    function deleteComment(id) {
      manual(() => {
        const gone = [id, ...comments().filter((c) => c.parent === id).map((c) => c.id)];
        for (const g of gone) {
          for (const n of ['data-cs', 'data-ce', 'data-cr']) editor.querySelectorAll(`[${n}]`).forEach((x) => { if (x.getAttribute(n) === g) x.remove(); });
          if (state.comments.some((c) => c.id === g)) state.comments = state.comments.filter((c) => c.id !== g);
          else state.deleted.push(g);
        }
      });
      refreshNow();
    }

    async function insertNote() {
      const range = caret();
      const id = `f${Math.max(0, ...(pkg ? pkg.noteIds : []), ...Object.keys(state.notes).map((k) => parseInt(k.slice(1), 10) || 0)) + 1}`;
      manual(() => {
        range.collapse(false);
        place(range, tagged('sup', { 'data-fn': id, class: 'od-note' }, '*'));
        state.notes[id] = '<p><br></p>';
      });
      await renderNotes();
      const zone = root.querySelector(`[data-note="${id}"]`);
      if (zone) { zone.focus(); if (zone.scrollIntoView) zone.scrollIntoView({ block: 'center' }); }
    }

    // -----------------------------------------------------------------------
    // Table of contents
    // -----------------------------------------------------------------------
    function updateToc() {
      for (const toc of editor.querySelectorAll('[data-toc]')) {
        const map = pageMap();
        const heads = Array.from(editor.querySelectorAll('h1,h2,h3')).filter((h) => h.textContent.trim() && !h.closest('[data-toc],[data-tc="del"]'));
        const pages = heads.map((h) => map.of(h));
        const box = document.createElement('div');
        const title = document.createElement('strong');
        title.textContent = 'Table des matières';
        box.appendChild(title);
        heads.forEach((h, i) => {
          const line = document.createElement('div');
          line.setAttribute('data-l', h.tagName[1]);
          const c = h.cloneNode(true);
          c.querySelectorAll('[data-k],[data-fn],[data-cr],[data-tc="del"]').forEach((x) => x.remove());
          const a = document.createElement('span'), b = document.createElement('span');
          a.textContent = c.textContent.trim();
          b.textContent = String(pages[i]);
          line.append(a, b);
          box.appendChild(line);
        });
        if (!heads.length) box.append(' : ajoutez des titres (Titre 1, 2 ou 3) pour la remplir.');
        if (toc.innerHTML !== box.innerHTML) toc.innerHTML = box.innerHTML;
        toc.setAttribute('data-pages', pages.join());
      }
    }
    const insertToc = () => {
      manual(() => {
        const toc = tagged('div', { 'data-toc': '1', class: 'od-toc' });
        const old = editor.querySelector('.od-toc');
        if (old) old.replaceWith(toc);
        else {
          let at = caret().startContainer;
          while (at !== editor && at.parentNode !== editor) at = at.parentNode;
          if (at === editor) editor.prepend(toc); else at.before(toc);
        }
      });
      refreshNow();
      showToast('Table des matières ajoutée. Les numéros de page affichés ici sont estimés ; Word les recalcule.');
    };

    // -----------------------------------------------------------------------
    // Page: orientation, header and footer
    // -----------------------------------------------------------------------
    // Paper of the document: chosen here, or the one of the opened file.
    const page = () => {
      if (state.page) return state.page;
      const p = pkg && pkg.page;
      if (p && state.orient && (p.w > p.h) !== (state.orient === 'landscape')) return { ...p, w: p.h, h: p.w };
      return p || null;
    };
    function orientation() { return state.page ? (state.page.w > state.page.h ? 'landscape' : 'portrait') : state.orient || (pkg && pkg.landscape ? 'landscape' : 'portrait'); }
    function applyOrientation() {
      const col = $('#odCol', root), p = Lay() ? page() : null;
      col.classList.toggle('od-land', orientation() === 'landscape');
      col.style.maxWidth = p ? `${p.w}mm` : '';
      editor.style.padding = p ? `${p.t}mm ${p.o}mm ${p.b}mm ${p.i}mm` : '';
      editor.style.minHeight = p ? `${p.h}mm` : '';
      for (const [k, v] of [['--od-i', p && `${p.i}mm`], ['--od-o', p && `${p.o}mm`], ['--od-ar', p && String(p.w / p.h)]]) if (v) col.style.setProperty(k, v); else col.style.removeProperty(k);
      editor.classList.toggle('od-book', Boolean(state.book && Lay()));
      $('#odBookCss', root).textContent = Lay() ? Lay().bookCss(state.book) : '';
    }
    const setOrientation = (o) => {
      if (state.page ? orientation() === o : orientation() === o && !state.orient) return;
      remember();
      if (state.page) state.page = { ...state.page, w: state.page.h, h: state.page.w, kdp: null }; else state.orient = o;
      applyOrientation();
      touched();
      showToast(`Orientation ${o === 'landscape' ? 'paysage' : 'portrait'} pour toutes les pages.`);
    };
    // Estimated page of every block, from the height of the text on the screen.
    function pageMap() {
      const p = Lay() ? page() : null;
      const high = p ? Lay().px(p.h - p.t - p.b) : orientation() === 'landscape' ? 642 : 971;
      const list = Array.from(editor.children), start = new Map();
      const chapter = Boolean(state.book && state.book.chapter);
      let n = 1, y = 0, used = false;
      const turn = () => { n++; y = 0; used = false; };
      list.forEach((el, i) => {
        const next = list[i + 1], full = el.hasAttribute('data-full');
        const h = Math.max(0, (next ? next.offsetTop : el.offsetTop + el.offsetHeight) - el.offsetTop);
        if (used && (full || (chapter && el.tagName === 'H1') || y + Math.min(h, 40) > high)) turn();
        start.set(el, n);
        used = true;
        if (full || /always|page/.test((el.style && (el.style.pageBreakAfter || el.style.breakAfter)) || '')) { turn(); return; }
        y += h;
        const inside = el.querySelectorAll('[data-pb],.od-line').length;
        if (inside) { n += inside; y = 0; }
        while (y > high) { n++; y -= high; }
      });
      return { total: used || n === 1 ? n : n - 1, of: (el) => { let a = el; while (a.parentNode && a.parentNode !== editor) a = a.parentNode; return start.get(a) || 1; } };
    }

    // -----------------------------------------------------------------------
    // Book: Amazon KDP sizes, styles, checks, cover
    // -----------------------------------------------------------------------
    const BOOK_FONTS = ['EB Garamond', 'Crimson Pro', 'Libre Baskerville', 'Merriweather', 'Lora', 'Tinos', 'Georgia', 'Times New Roman', 'Arial', 'Carlito'];
    const needLayout = () => { if (Lay()) return true; showToast('Le module de mise en page n’est pas chargé.'); return false; };
    const optList = (items, now) => items.map(([v, l]) => `<option value="${escHtml(v)}"${String(v) === String(now) ? ' selected' : ''}>${escHtml(l)}</option>`).join('');
    const loadFonts = async () => {
      const names = [state.book && state.book.body && state.book.font, state.book && Lay().level(state.book, 1) && Lay().level(state.book, 1).font].filter(Boolean);
      if (names.length && helpers.useFont) { try { await helpers.useFont(names); } catch {} }
    };
    // o: { kdp, page, book, numbers, strip, start }
    async function applyBook(o) {
      const L = Lay();
      if (o.start) {
        const b = L.BOOKS[o.start];
        loadHtml(b.n, b.html(), { dirty: true });
      } else remember();
      state.page = o.page || L.kdpPage(o.kdp);
      state.orient = null;
      if (o.book) state.book = o.book;
      if (o.strip) {
        editor.querySelectorAll('p [style],p[style],li [style]').forEach((el) => { el.style.fontFamily = ''; el.style.fontSize = ''; el.style.lineHeight = ''; if (!el.getAttribute('style')) el.removeAttribute('style'); });
        editor.querySelectorAll('font').forEach((el) => { el.removeAttribute('face'); el.removeAttribute('size'); });
      }
      const footer = pkg && pkg.hf.some((h) => h.kind === 'footer' && h.type === 'default');
      if (o.numbers && !footer && state.footer === null) state.footer = '<p style="text-align:center;"><span data-pg="PAGE" class="od-field" contenteditable="false">#</span></p>';
      applyOrientation();
      touched();
      refreshNow();
      await loadFonts();
      refreshNow();
    }
    async function bookDialog(fresh) {
      if (!needLayout() || (fresh && !await canReplace())) return;
      const L = Lay(), now = (state.page && state.page.kdp) || {}, was = state.book || {};
      const first = L.BOOKS.roman;
      const kdp = { trim: fresh ? first.trim : now.trim || '6x9', hard: Boolean(now.hard), ink: now.ink || 'cream', pages: fresh ? 200 : Math.max(24, pageMap().total), bleed: Boolean(now.bleed) };
      let f, form = null;
      const read = () => {
        const v = (n) => f(n).value, c = (n) => f(n).checked;
        return {
          start: fresh ? v('start') : '', numbers: c('num'), strip: !fresh && c('strip'),
          kdp: { trim: v('trim'), hard: v('hard') === '1', ink: v('ink'), pages: Math.max(24, Math.min(828, parseInt(v('pages'), 10) || 24)), bleed: c('bleed') },
          book: { body: true, font: v('font'), size: Number(v('size')), line: Number(v('line')), indent: c('indent') ? 5 : 0, after: c('indent') ? 0 : 7, justify: c('justify'), firstPlain: c('plain'), chapter: c('chapter'), titles: v('titles'), accent: L.hex(v('accent')) }
        };
      };
      const ok = await dialog(fresh ? 'Nouveau livre pour Amazon KDP' : 'Mettre au format Amazon KDP', (c) => {
        const box = (n, on2, l) => `<label><input type="checkbox" data-f="${n}"${on2 ? ' checked' : ''} />${l}</label>`;
        c.innerHTML = `<div class="od-form">
          ${fresh ? `<label class="od-all">Modèle<select class="select" data-f="start">${optList(Object.entries(L.BOOKS).map(([k, b]) => [k, b.n]), 'roman')}</select></label>` : ''}
          <label>Format du livre<select class="select" data-f="trim">${optList(L.TRIMS.map((t) => [t.id, L.trimLabel(t)]), kdp.trim)}</select></label>
          <label>Couverture<select class="select" data-f="hard">${optList([['0', 'Souple (broché)'], ['1', 'Rigide (relié)']], kdp.hard ? '1' : '0')}</select></label>
          <label>Encre et papier<select class="select" data-f="ink">${optList(Object.entries(L.INKS), kdp.ink)}</select></label>
          <label>Nombre de pages prévu<input class="input" type="number" min="24" max="828" data-f="pages" value="${kdp.pages}" /></label>
          <div class="od-info od-all" data-f="info"></div>
          <label>Police du texte<select class="select" data-f="font">${optList(BOOK_FONTS.map((x) => [x, x]), was.font || 'EB Garamond')}</select></label>
          <label>Taille du texte<select class="select" data-f="size">${optList([9, 10, 10.5, 11, 11.5, 12, 13, 14, 16, 18, 20, 24].map((x) => [x, `${String(x).replace('.', ',')} points`]), was.size || 11.5)}</select></label>
          <label>Interligne<select class="select" data-f="line">${optList([[1.2, 'Serré'], [1.35, 'Normal'], [1.5, 'Aéré'], [1.8, 'Très aéré']], was.line || 1.35)}</select></label>
          <label>Style des titres<select class="select" data-f="titles">${optList(Object.entries(L.THEMES).map(([k, t]) => [k, t.n]), was.titles || 'roman')}</select></label>
          <label>Couleur des titres<input type="color" class="input" data-f="accent" value="#${L.hex(was.accent)}" /></label><span></span>
          ${box('justify', was.justify !== false, 'Texte justifié')}${box('indent', was.indent !== 0, 'Retrait au début des paragraphes')}
          ${box('plain', was.firstPlain !== false, 'Pas de retrait après un titre')}${box('chapter', was.chapter !== false, 'Chaque Titre 1 commence une page')}
          ${box('num', true, 'Numéros de page')}${box('bleed', kdp.bleed, 'Fond perdu (images jusqu’au bord)')}
          ${fresh ? '' : `<span class="od-all">${box('strip', false, 'Retirer les polices et les tailles posées à la main dans le texte')}</span>`}
        </div>`;
        f = (n) => c.querySelector(`[data-f="${n}"]`);
        const info = () => {
          const k = read().kdp, t = L.trimOf(k.trim), [min, max] = L.pageLimits(t, k.hard, k.ink), p = L.kdpPage(k);
          form = max ? k : null;
          f('info').textContent = max
            ? `Pages acceptées : ${min} à ${max}.${k.pages < min || k.pages > max ? ' Votre nombre de pages est hors limite.' : ''} Marges : ${L.fr(p.i, 1)} mm côté reliure, ${L.fr(p.o, 1)} mm à l’extérieur. Page du fichier : ${L.fr(p.w / 10)} × ${L.fr(p.h / 10)} cm.${k.bleed ? ' Avec le fond perdu, Amazon veut un PDF.' : ''}`
            : 'Amazon ne propose pas cette combinaison de format, de couverture et d’encre.';
        };
        c.addEventListener('change', (e) => {
          if (e.target === f('start')) {
            const b = L.BOOKS[f('start').value];
            f('trim').value = b.trim; f('titles').value = b.titles; f('ink').value = b.ink || 'cream'; f('bleed').checked = Boolean(b.bleed); f('size').value = String(b.size || 11.5);
          }
          info();
        });
        c.addEventListener('input', info);
        info();
      }, fresh ? 'Créer le livre' : 'Appliquer', true);
      if (!ok) return;
      const o = read();
      if (!form) { showToast('Amazon ne propose pas cette combinaison : changez le format, la couverture ou l’encre.'); return; }
      await applyBook(o);
      showToast(`${fresh ? 'Livre créé' : 'Document mis'} au format ${L.trimLabel(L.trimOf(o.kdp.trim))}.`);
    }
    async function paperDialog() {
      if (!needLayout()) return;
      const L = Lay(), p = page() || { w: 210, h: 297, t: 20, b: 20, i: 20, o: 20, mirror: false };
      const cm = (v) => String(Math.round(v * 10) / 100);
      let c0;
      const get = (n) => c0.querySelector(`[data-f="${n}"]`);
      const ok = await dialog('Format du papier et marges', (c) => {
        c0 = c;
        const known = Object.entries(L.PAPERS).find(([, x]) => Math.abs(x[1] - Math.min(p.w, p.h)) < 0.6 && Math.abs(x[2] - Math.max(p.w, p.h)) < 0.6);
        const num = (n, l, v) => `<label>${l} (cm)<input class="input" type="number" step="0.1" min="0" data-f="${n}" value="${cm(v)}" /></label>`;
        c.innerHTML = `<div class="od-form"><label class="od-all">Format<select class="select" data-f="paper">${optList([...Object.entries(L.PAPERS).map(([k, x]) => [k, `${x[0]} — ${L.fr(x[1] / 10, 1)} × ${L.fr(x[2] / 10, 1)} cm`]), ['', 'Personnalisé']], known ? known[0] : '')}</select></label>
          ${num('w', 'Largeur', p.w)}${num('h', 'Hauteur', p.h)}
          <label class="od-all">Marges<select class="select" data-f="mar">${optList([['', 'Personnalisées'], ['1.27', 'Étroites (1,27 cm)'], ['2', 'Moyennes (2 cm)'], ['2.54', 'Normales (2,54 cm)'], ['3.5', 'Larges (3,5 cm)']], '')}</select></label>
          ${num('t', 'Haut', p.t)}${num('b', 'Bas', p.b)}${num('i', 'Gauche ou reliure', p.i)}${num('o', 'Droite ou extérieur', p.o)}
          <label class="od-all"><input type="checkbox" data-f="mirror"${p.mirror ? ' checked' : ''} />Pages en vis-à-vis (livre imprimé recto verso)</label></div>`;
        get('paper').addEventListener('change', () => { const x = L.PAPERS[get('paper').value]; if (x) { get('w').value = cm(x[1]); get('h').value = cm(x[2]); } });
        get('mar').addEventListener('change', () => { const v = get('mar').value; if (v) ['t', 'b', 'i', 'o'].forEach((n) => { get(n).value = v; }); });
      }, 'Appliquer');
      if (!ok) return;
      const v = (n) => Math.round((parseFloat(String(get(n).value).replace(',', '.')) || 0) * 1000) / 100;
      const next = { w: v('w'), h: v('h'), t: v('t'), b: v('b'), i: v('i'), o: v('o'), mirror: get('mirror').checked };
      if (next.w < 50 || next.h < 50 || next.w > 550 || next.h > 550 || next.w - next.i - next.o < 25 || next.h - next.t - next.b < 25) { showToast('Ce format ne laisse pas assez de place au texte.'); return; }
      remember();
      state.page = next; state.orient = null;
      applyOrientation(); touched(); refreshNow();
    }
    async function titlesDialog() {
      if (!needLayout()) return;
      const L = Lay(), was = state.book || {};
      let pick = was.titles || 'moderne', color, chapter;
      const ok = await dialog('Styles de titres', (c) => {
        c.innerHTML = `<div class="od-form"><label>Couleur<input type="color" class="input" value="#${L.hex(was.accent)}" /></label><label style="align-self:center;"><input type="checkbox"${was.chapter ? ' checked' : ''} />Chaque Titre 1 commence une page</label></div><div class="od-grid"></div><p style="font-size:.78rem;">S’applique à tous les Titres 1, 2 et 3 du document.</p>`;
        [color, chapter] = c.querySelectorAll('input');
        const grid = c.querySelector('.od-grid');
        const draw = () => {
          grid.replaceChildren(...Object.entries(L.THEMES).map(([k, t]) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = k === pick ? 'on' : '';
            const x = L.level({ titles: k, accent: color.value }, 1), d = document.createElement('div');
            d.textContent = 'Chapitre 1';
            d.style.cssText = `font-size:17px;color:#${x.color};text-align:${x.jc};font-weight:${x.bold ? 700 : 400};letter-spacing:${x.track / 2}pt;${x.font ? `font-family:'${x.font}',Georgia,serif;` : ''}${x.caps === 'caps' ? 'text-transform:uppercase;font-size:13px;' : x.caps ? 'font-variant:small-caps;' : ''}${x.shade ? `background:#${x.shade};padding:5px 8px;` : ''}${x.top ? `border-top:${x.top}pt solid #${x.line};padding-top:4px;` : ''}${x.bottom ? `border-bottom:${x.bottom}pt solid #${x.line};padding-bottom:4px;` : ''}${x.sides ? `border-left:${x.sides}pt solid #${x.line};border-right:${x.sides}pt solid #${x.line};` : ''}`;
            const s = document.createElement('div');
            s.textContent = t.n; s.style.marginTop = '7px';
            b.append(d, s);
            b.addEventListener('click', () => { pick = k; draw(); });
            return b;
          }));
        };
        color.addEventListener('input', draw);
        draw();
      }, 'Appliquer', true);
      if (!ok) return;
      remember();
      state.book = { ...(state.book || { body: false }), titles: pick, accent: L.hex(color.value), chapter: chapter.checked };
      applyOrientation(); touched();
      await loadFonts();
      refreshNow();
    }
    function bookState() {
      const p = page(), images = [];
      let count = 0;
      editor.querySelectorAll('img').forEach((im) => {
        const full = p && im.closest('[data-full]');
        const wide = (full ? Lay().px(p.w) : im.getBoundingClientRect().width) / 96, high = full ? p.h / 25.4 : 0;
        if (!im.naturalWidth || !wide) return;
        count++;
        const dpi = Math.round(full ? Math.min(im.naturalWidth / wide, im.naturalHeight / high) : im.naturalWidth / wide);
        if (dpi < 295) images.push({ n: count, dpi });
      });
      const sizes = Array.from(editor.querySelectorAll('[style*="font-size"]')).map((x) => cssPt(x.style.fontSize, 11)).filter((x) => x && x < 7);
      return Lay().checkBook(state.page, { pages: pageMap().total, images, count, full: Boolean(editor.querySelector('[data-full]')), small: sizes.length ? Math.min(...sizes) : 0, review: Boolean(changesOf(editor).length || comments().length), todo: /Titre du livre|Prénom Nom|à compléter/.test(editor.textContent) });
    }
    async function checkDialog() {
      if (!needLayout()) return;
      refreshNow();
      await dialog('Vérification avant Amazon', (c) => {
        for (const r of bookState()) {
          const d = document.createElement('div');
          d.className = 'od-info';
          d.textContent = `${r.ok === null ? 'ℹ' : r.ok ? '✓' : '⚠'} ${r.text}`;
          if (r.ok === false) d.style.borderColor = '#d97706';
          c.appendChild(d);
        }
      }, '');
    }
    async function coverDialog() {
      if (!needLayout()) return;
      const L = Lay(), k = (state.page && state.page.kdp) || { trim: '6x9', ink: 'cream', hard: false };
      if (k.hard) { showToast('Pour une couverture rigide, utilisez le calculateur de couverture d’Amazon KDP : il donne la bonne taille.'); return; }
      let c0;
      const get = () => { const v = (n) => c0.querySelector(`[data-f="${n}"]`).value; return { trim: v('trim'), ink: v('ink'), pages: Math.max(24, Math.min(828, parseInt(v('pages'), 10) || 24)) }; };
      const ok = await dialog('Couverture du livre broché', (c) => {
        c0 = c;
        c.innerHTML = `<div class="od-form"><label class="od-all">Format<select class="select" data-f="trim">${optList(L.TRIMS.filter((t) => t.lim).map((t) => [t.id, L.trimLabel(t)]), k.trim)}</select></label><label>Encre et papier<select class="select" data-f="ink">${optList(Object.entries(L.INKS), k.ink)}</select></label><label>Nombre de pages<input class="input" type="number" min="24" max="828" data-f="pages" value="${Math.max(24, pageMap().total)}" /></label></div><div class="od-info"></div><p style="font-size:.78rem;">Le gabarit est une image à 300 points par pouce. Placez-la sous votre dessin (Photo, par exemple), gardez les textes dans la zone blanche, retirez le gabarit, puis envoyez un PDF à Amazon. Dans KDP, comptez les pages du fichier final.</p>`;
        const show = () => { const s = L.coverSize(get()); c.querySelector('.od-info').textContent = `Taille totale : ${L.fr(s.w * 2.54)} × ${L.fr(s.h * 2.54)} cm. Dos : ${L.fr(s.spine * 25.4, 1)} mm. ${s.text ? 'Vous pouvez écrire sur le dos.' : 'Pas de texte sur le dos : il faut au moins 80 pages.'}`; };
        c.addEventListener('input', show);
        show();
      }, 'Enregistrer le gabarit (PNG)');
      if (!ok) return;
      const blob = await L.coverPng(get());
      if (blob) await downloadBlob(blob, 'gabarit-couverture-kdp.png');
    }

    // -----------------------------------------------------------------------
    // Drawings, effects, pictures
    // -----------------------------------------------------------------------
    const topOf = (n) => { let a = n; while (a && a.parentNode && a.parentNode !== editor) a = a.parentNode; return a && a.parentNode === editor ? a : null; };
    const insertBlock = (range, node) => manual(() => {
      const at = topOf(range.startContainer);
      if (at) at.after(node); else editor.appendChild(node);
      if (!node.nextElementSibling) { const p = document.createElement('p'); p.innerHTML = '<br>'; node.after(p); }
      setCaret(node.nextElementSibling, 0);
    });
    let wantFull = false;
    const insertFull = (src) => {
      wantFull = false;
      const p = document.createElement('p');
      p.setAttribute('data-full', '1');
      p.setAttribute('style', 'page-break-before:always;page-break-after:always;margin:0;');
      const im = document.createElement('img');
      im.src = src;
      p.appendChild(im);
      insertBlock(caret(), p);
      if (!(state.page && state.page.kdp && state.page.kdp.bleed)) showToast('Pour un livre Amazon, cochez « Fond perdu » dans le format : l’image ira jusqu’au bord.');
    };
    async function insertArt() {
      if (!needLayout()) return;
      const L = Lay(), range = caret();
      await dialog('Formes, bannières et ornements', (c, close) => {
        c.innerHTML = `<div class="od-form"><label>Couleur<input type="color" class="input" value="#${L.hex(state.book && state.book.accent)}" /></label><label>Deuxième couleur<input type="color" class="input" value="#D97706" /></label><label class="od-all">Texte (bannières, badges, bulles)<input class="input" type="text" maxlength="60" placeholder="Facultatif" /></label></div><div class="od-grid"></div>`;
        const [a, b, t] = c.querySelectorAll('input'), grid = c.querySelector('.od-grid');
        const draw = () => grid.replaceChildren(...Object.entries(L.ART).map(([id, x]) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          const im = document.createElement('img');
          im.alt = ''; im.src = L.svgUrl(L.artSvg(id, a.value, b.value, t.value));
          btn.append(im, x[0]);
          btn.addEventListener('click', async () => {
            try {
              const src = await L.artPng(id, a.value, b.value, t.value);
              close(false);
              const p = document.createElement('p'), pic = document.createElement('img');
              p.style.textAlign = 'center';
              pic.src = src; pic.alt = t.value || x[0]; pic.setAttribute('style', `width:${x[3]}%;height:auto;`);
              p.appendChild(pic);
              insertBlock(range, p);
            } catch (err) { showToast('Ce dessin n’a pas pu être créé : ' + String((err && err.message) || err)); }
          });
          return btn;
        }));
        c.addEventListener('input', draw);
        draw();
      }, '', true);
    }
    async function insertSign() {
      if (!needLayout()) return;
      const range = caret();
      await dialog('Caractères spéciaux', (c, close) => {
        const grid = document.createElement('div');
        grid.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fill,38px);gap:5px;';
        Lay().SIGNS.forEach((s) => {
          const b = document.createElement('button');
          b.type = 'button'; b.className = 'btn btn-sm'; b.style.fontSize = '1.05rem'; b.textContent = s;
          b.addEventListener('click', () => { close(false); if (tracking) typeTracked(range, s); else manual(() => { range.deleteContents(); const t = document.createTextNode(s); range.insertNode(t); setCaret(t, s.length); }); });
          grid.appendChild(b);
        });
        c.appendChild(grid);
      }, '');
    }
    // Puts every piece of text of the selection in a span prepared by fn.
    const wrapText = (range, fn) => {
      const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT, null), list = [];
      for (let n = walker.nextNode(); n; n = walker.nextNode()) if (range.intersectsNode(n) && n.nodeValue.trim() && !n.parentElement.closest('[contenteditable="false"]')) list.push(n);
      const { startContainer: s, startOffset: so, endContainer: e, endOffset: eo } = range;
      let done = 0;
      for (let n of list) {
        const from = n === s ? so : 0, to = n === e ? eo : n.nodeValue.length;
        if (to <= from) continue;
        if (to < n.nodeValue.length) n.splitText(to);
        if (from) n = n.splitText(from);
        const span = document.createElement('span');
        n.replaceWith(span);
        span.appendChild(n);
        fn(span);
        done++;
      }
      return done;
    };
    const clearFx = (range) => editor.querySelectorAll('[data-fx],span[style*="letter-spacing"],span[style*="small-caps"]').forEach((el) => {
      if (!range.intersectsNode(el)) return;
      el.removeAttribute('data-fx');
      ['textShadow', 'webkitTextStroke', 'webkitTextFillColor', 'webkitBackgroundClip', 'backgroundClip', 'backgroundImage', 'letterSpacing', 'fontVariant'].forEach((k) => { el.style[k] = ''; });
    });
    async function textEffects() {
      if (!needLayout()) return;
      const L = Lay(), range = caret();
      if (range.collapsed) { showToast('Sélectionnez d’abord le texte à décorer.'); return; }
      const sample = range.toString().trim().slice(0, 18) || 'Texte';
      await dialog('Effets de texte', (c, close) => {
        c.innerHTML = '<div class="od-form"><label>Couleur<input type="color" class="input" value="#1d4ed8" /></label><label>Deuxième couleur (dégradé)<input type="color" class="input" value="#db2777" /></label></div><div class="od-grid"></div>';
        const [a, b] = c.querySelectorAll('input'), grid = c.querySelector('.od-grid');
        const fx = (k) => `${k}|${L.hex(a.value)}|${L.hex(b.value)}`;
        const kinds = [...Object.entries(L.FX).map(([k, l]) => [l, () => L.fxCss(fx(k)), () => fx(k)]), ['Petites capitales', () => 'font-variant:small-caps'], ['Lettres espacées', () => 'letter-spacing:3pt'], ['Aucun effet', () => '']];
        const draw = () => grid.replaceChildren(...kinds.map(([l, css, key]) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          const s = document.createElement('span'), t = document.createElement('div');
          s.style.cssText = `font-size:22px;font-weight:700;${css()}`; s.textContent = sample;
          t.textContent = l; t.style.marginTop = '6px';
          btn.append(s, t);
          btn.addEventListener('click', () => {
            const style = css(), k = key && key();
            close(false);
            manual(() => {
              if (key || !style) clearFx(range);
              if (style) wrapText(range, (span) => { span.setAttribute('style', style); if (k) span.setAttribute('data-fx', k); });
            });
          });
          return btn;
        }));
        c.addEventListener('input', draw);
        draw();
      }, '', true);
    }
    const dropCap = () => {
      const n = caret().startContainer, p = (n.nodeType === 1 ? n : n.parentElement).closest('p');
      if (!p || !editor.contains(p) || !p.textContent.trim()) { showToast('Placez le curseur dans un paragraphe de texte.'); return; }
      manual(() => { if (p.hasAttribute('data-cap')) p.removeAttribute('data-cap'); else p.setAttribute('data-cap', '3'); });
    };

    // Settings of the picture that was clicked.
    let picked = null, glow = null;
    const bar = $('#odImgBar', root);
    const im = (n) => bar.querySelector(`[data-im="${n}"]`);
    const showWidth = () => { const box = picked.closest('p,div,td,th,li') || editor, w = Math.round((picked.getBoundingClientRect().width / Math.max(1, box.clientWidth)) * 100); im('w').value = String(Math.max(5, Math.min(100, w || 100))); im('wl').textContent = `${im('w').value} %`; };
    const pickImage = (el) => {
      if (glow) glow.cancel();
      glow = null; picked = el;
      bar.style.display = el ? 'flex' : 'none';
      if (!el) return;
      if (el.animate) glow = el.animate([{ outline: '3px solid #2563eb' }, { outline: '3px solid #2563eb' }], { duration: 1000, iterations: Infinity });
      im('fl').value = el.getAttribute('data-fl') || ''; im('fr').value = el.getAttribute('data-fr') || '';
      showWidth();
    };
    editor.addEventListener('click', (e) => { const t = e.target; pickImage(t && t.tagName === 'IMG' && /^(data|blob|https?):/.test(t.getAttribute('src') || '') ? t : null); });
    // A picture of the opened file becomes a new one as soon as it is changed.
    const own = () => { if (!picked || !picked.isConnected) { pickImage(null); return false; } picked.removeAttribute('data-k'); picked.removeAttribute('width'); picked.removeAttribute('height'); return true; };
    let sliding = false;
    im('w').addEventListener('input', () => { if (!picked) return; if (!sliding) { remember(); sliding = true; } if (!own()) return; picked.style.width = `${im('w').value}%`; picked.style.height = 'auto'; im('wl').textContent = `${im('w').value} %`; });
    im('w').addEventListener('change', () => { sliding = false; touched(); });
    ['left', 'center', 'right'].forEach((k) => im(k).addEventListener('click', () => manual(() => {
      if (!own()) return;
      const p = picked.closest('p,div,td,th,li');
      picked.removeAttribute('data-fl'); picked.style.float = ''; picked.style.margin = ''; im('fl').value = '';
      if (p && p !== editor) p.style.textAlign = k;
    })));
    im('fl').addEventListener('change', () => manual(() => {
      if (!own()) return;
      const v = im('fl').value;
      if (v) picked.setAttribute('data-fl', v); else picked.removeAttribute('data-fl');
      picked.style.float = v; picked.style.margin = v ? (v === 'left' ? '0 4mm 2mm 0' : '0 0 2mm 4mm') : '';
      if (v && picked.getBoundingClientRect().width > editor.clientWidth * 0.6) { picked.style.width = '40%'; picked.style.height = 'auto'; }
      // Alone in its paragraph, it goes to the start of the next one so that the text runs beside it.
      const p = picked.closest('p'), next = p && p.nextElementSibling;
      if (v && next && next.tagName === 'P' && !p.textContent.trim() && p.querySelectorAll('img').length === 1) { next.prepend(picked); p.remove(); }
      showWidth();
    }));
    im('fr').addEventListener('change', () => manual(() => {
      if (!own()) return;
      const v = im('fr').value;
      if (v) picked.setAttribute('data-fr', v); else picked.removeAttribute('data-fr');
      picked.style.borderRadius = { round: '6%', circle: '50%' }[v] || ''; picked.style.border = v === 'border' ? '1.5pt solid #334155' : ''; picked.style.boxShadow = v === 'shadow' ? '1.5mm 1.5mm 2.5mm rgba(0,0,0,.35)' : '';
    }));
    im('cap').addEventListener('click', () => {
      if (!picked || !picked.isConnected) return;
      const at = topOf(picked);
      manual(() => { const p = document.createElement('p'); p.style.textAlign = 'center'; p.innerHTML = '<em><span style="font-size:9pt;">Légende de l’image</span></em>'; at.after(p); setCaret(p.querySelector('span').firstChild, 0); });
      editor.focus();
    });
    im('full').addEventListener('click', () => {
      if (!picked || !picked.isConnected) return;
      const src = picked.getAttribute('src'), at = topOf(picked), r = document.createRange();
      r.setStart(at, 0);
      lastRange = r;
      insertFull(src);
      const p = picked.closest('p');
      picked.remove();
      if (p && !p.textContent.trim() && !p.querySelector('img')) p.remove();
      pickImage(null); touched();
    });
    im('del').addEventListener('click', () => { if (picked && picked.isConnected) manual(() => picked.remove()); pickImage(null); });
    im('ok').addEventListener('click', () => pickImage(null));

    async function editHeaders() {
      const list = pkg ? pkg.hf.map((h, i) => ({ id: `h${i}`, label: h.label, active: h.active })).filter((h) => h.active) : [];
      for (const [kind, label] of [['footer', 'Pied de page'], ['header', 'En-tête']]) {
        if (!pkg || !pkg.hf.some((h) => h.kind === kind && h.type === 'default' && h.section === 0)) list.unshift({ id: kind, label: `${label}${pkg && pkg.hf.some((h) => h.kind === kind) ? ' (nouveau, début du document)' : ''}` });
      }
      const html = {}, start = {};
      for (const x of list) {
        const now = /^h\d/.test(x.id) ? state.parts[x.id] : state[x.id];
        const c = now === undefined && /^h\d/.test(x.id) ? await pkg.container(x.id) : null;
        html[x.id] = clean(now || (c && c.html) || '<p><br></p>');
      }
      let current = list[0].id, zone;
      const ok = await dialog('En-tête, pied de page et numéros', (c) => {
        c.innerHTML = `<select class="select">${list.map((x) => `<option value="${x.id}">${escHtml(x.label)}</option>`).join('')}</select>
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;"><button type="button" class="btn btn-sm" data-pg="PAGE">Numéro de page</button><button type="button" class="btn btn-sm" data-pg="NUMPAGES">Nombre de pages</button><button type="button" class="btn btn-sm" data-al="left">À gauche</button><button type="button" class="btn btn-sm" data-al="center">Centré</button><button type="button" class="btn btn-sm" data-al="right">À droite</button></div>
          <div class="od-rich od-page" contenteditable="true"></div>
          <p style="font-size:.76rem;">Visibles dans Word et dans le PDF ; à l’impression depuis Toolityy, seul leur texte est repris.</p>`;
        zone = c.querySelector('.od-rich');
        const show = () => { zone.innerHTML = html[current]; if (start[current] === undefined) start[current] = zone.innerHTML; };
        show();
        c.querySelector('select').addEventListener('change', (e) => { html[current] = zone.innerHTML; current = e.target.value; show(); });
        let spot = null;
        zone.addEventListener('blur', () => { const s2 = window.getSelection(); spot = s2.rangeCount && zone.contains(s2.anchorNode) ? s2.getRangeAt(0).cloneRange() : null; });
        const where = () => { if (spot && zone.contains(spot.startContainer)) return spot; const r = document.createRange(); r.selectNodeContents(zone.lastElementChild || zone); r.collapse(false); return r; };
        c.querySelectorAll('button[data-pg]').forEach((b) => b.addEventListener('click', () => {
          const kind = b.getAttribute('data-pg');
          const r = where();
          const el = tagged('span', { 'data-pg': kind, class: 'od-field', title: b.textContent }, kind === 'PAGE' ? '#' : '##');
          r.insertNode(el);
          if (el.nextSibling && el.nextSibling.nodeName === 'BR') el.nextSibling.remove();
          el.after(document.createTextNode(' '));
          spot = document.createRange(); spot.setStart(el.nextSibling, 1); spot.collapse(true);
        }));
        c.querySelectorAll('[data-al]').forEach((b) => b.addEventListener('click', () => {
          const n = where().startContainer;
          const leaf = (n.nodeType === 1 ? n : n.parentElement).closest('.od-rich p,.od-rich div') || zone.firstElementChild;
          if (leaf) leaf.style.textAlign = b.getAttribute('data-al');
        }));
      }, 'Valider', true);
      if (!ok) return;
      html[current] = zone.innerHTML;
      remember();
      for (const x of list) {
        if (start[x.id] === undefined || html[x.id] === start[x.id]) continue;
        if (/^h\d/.test(x.id)) state.parts[x.id] = html[x.id]; else state[x.id] = html[x.id];
      }
      touched();
    }

    // -----------------------------------------------------------------------
    // "Suivre les modifications"
    // -----------------------------------------------------------------------
    const setTracking = async (onNow) => {
      if (onNow && !await askAuthor()) return;
      tracking = onNow;
      $('#odTrackLabel', root).textContent = tracking ? 'oui' : 'non';
      const b = $('#odTrackBtn', root);
      b.textContent = `✍ Suivi : ${tracking ? 'oui' : 'non'}`;
      b.style.color = tracking ? '#15803d' : '';
      if (tracking) showToast('Suivi activé : le texte ajouté ou supprimé est marqué. La mise en forme n’est pas suivie.');
    };
    let typing = { node: null, at: 0 };
    const typeTracked = (range, text) => {
      // One undo step for a series of letters.
      if (typing.node !== range.startContainer || Date.now() - typing.at > 1500 || nativeSince) remember();
      if (!range.collapsed) { const r = trackDelete(editor, range, author); if (r.last) { range = document.createRange(); range.setStartAfter(r.last); } range.collapse(true); }
      const c = trackInsert(range, text, author);
      typing = { node: c.node, at: Date.now() };
      setCaret(c.node, c.offset);
      touched();
    };
    editor.addEventListener('beforeinput', (e) => {
      if (!tracking || e.isComposing) return;
      const type = e.inputType || '';
      const target = e.getTargetRanges && e.getTargetRanges()[0];
      const range = document.createRange();
      if (target) { range.setStart(target.startContainer, target.startOffset); range.setEnd(target.endContainer, target.endOffset); }
      const at = target ? range : caret();
      if (/^delete/.test(type)) {
        e.preventDefault();
        if (at.collapsed) return;
        remember();
        const { first, last } = trackDelete(editor, at, author);
        const back = /Backward/.test(type);
        const mark = back ? first : last;
        if (mark && mark.isConnected) { const r = document.createRange(); if (back) r.setStartBefore(mark); else r.setStartAfter(mark); setCaret(r.startContainer, r.startOffset); }
        else setCaret(at.startContainer, Math.min(at.startOffset, (at.startContainer.nodeValue || at.startContainer.childNodes).length));
        touched();
      } else if (/^insert(Text|ReplacementText|FromPaste|FromDrop|FromYank)$/.test(type)) {
        const text = e.data !== null && e.data !== undefined ? e.data : e.dataTransfer ? e.dataTransfer.getData('text/plain') : '';
        e.preventDefault();
        if (text) typeTracked(at, text.replace(/\r\n?/g, '\n'));
      } else if (type === 'insertParagraph' && !at.collapsed) {
        remember();
        const { last } = trackDelete(editor, at, author);
        if (last && last.isConnected) { const r = document.createRange(); r.setStartAfter(last); setCaret(r.startContainer, r.startOffset); }
        e.preventDefault();
        document.execCommand('insertParagraph');
      }
    });
    editor.addEventListener('input', (e) => {
      nativeSince = true;
      if (!tracking || e.inputType !== 'insertParagraph') return;
      const n = window.getSelection().anchorNode;
      const leaf = n && (n.nodeType === 1 ? n : n.parentElement).closest(LEAF);
      const before = leaf && leaf.previousElementSibling;
      if (before && before.matches(LEAF)) {
        for (const [k, v] of [['data-pm', 'i'], ['data-a', author], ['data-d', stamp()]]) before.setAttribute(k, v);
      }
    });
    // Accents typed in two steps: the browser writes them, then they are marked.
    editor.addEventListener('compositionstart', () => {
      if (!tracking) return;
      const sel = window.getSelection();
      if (sel.rangeCount && !sel.isCollapsed) { remember(); const { last } = trackDelete(editor, sel.getRangeAt(0), author); if (last && last.isConnected) { const r = document.createRange(); r.setStartAfter(last); setCaret(r.startContainer, r.startOffset); } }
    });
    editor.addEventListener('compositionend', (e) => {
      const text = e.data;
      if (!tracking || !text) return;
      setTimeout(() => {
        const sel = window.getSelection();
        const n = sel.anchorNode, end = sel.anchorOffset;
        if (!n || n.nodeType !== 3 || n.nodeValue.slice(end - text.length, end) !== text) return;
        const mine = n.parentElement.closest('ins[data-tc="ins"]');
        if (mine && mine.getAttribute('data-a') === author) return;
        n.deleteData(end - text.length, text.length);
        const r = document.createRange();
        r.setStart(n, end - text.length);
        const c = trackInsert(r, text, author);
        setCaret(c.node, c.offset);
        touched();
      }, 0);
    });
    const settleEverything = (yes) => {
      if (!changesOf(editor).length && !(pkg && pkg.fmtChanges && !state.fmt)) { showToast('Aucune modification suivie dans ce document.'); return; }
      manual(() => { settleAll(editor, yes); if (pkg && pkg.fmtChanges) state.fmt = yes ? 'accept' : 'reject'; });
      refreshNow();
      showToast(yes ? 'Toutes les modifications sont acceptées.' : 'Toutes les modifications sont refusées.');
    };

    // -----------------------------------------------------------------------
    // Mail merge
    // -----------------------------------------------------------------------
    const loadMerge = async (name, bytes) => {
      try {
        const data = toRecords(/\.xlsx$/i.test(name) ? await parseXlsx(bytes) : parseCsv(decodeText(bytes)));
        if (!data.records.length) throw new Error('il faut une ligne de titres, puis une ligne par destinataire');
        merge = data;
        showToast(`Liste chargée : ${data.records.length} ligne(s), champs ${data.fields.join(', ')}.`);
        return data;
      } catch (err) {
        showToast(`Liste illisible : ${String((err && err.message) || err)}`);
        return null;
      }
    };
    const needMerge = () => { if (!merge) showToast('Choisissez d’abord la liste (menu Publipostage, étape 1).'); return Boolean(merge); };
    const insertField = () => {
      if (!needMerge()) return;
      const range = caret();
      void dialog('Insérer un champ', (c, close) => {
        for (const f of merge.fields) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'btn btn-sm';
          b.style.margin = '3px';
          b.textContent = f;
          b.addEventListener('click', () => {
            close(false);
            if (tracking) { typeTracked(range, `{{${f}}}`); return; }
            manual(() => { range.deleteContents(); const t = document.createTextNode(`{{${f}}}`); range.insertNode(t); setCaret(t, t.nodeValue.length); });
          });
          c.appendChild(b);
        }
      }, '');
    };
    const previewMerge = () => {
      if (!needMerge()) return;
      let i = 0;
      void dialog('Aperçu du publipostage', (c) => {
        c.innerHTML = '<div style="display:flex;gap:8px;align-items:center;margin-bottom:8px;"><button type="button" class="btn btn-sm">◀</button><span></span><button type="button" class="btn btn-sm">▶</button></div><div class="office-a4-paper od-page" style="max-width:none;min-height:200px;"></div>';
        const [prev, next] = c.querySelectorAll('button');
        const show = () => {
          c.querySelector('span').textContent = `${i + 1} / ${merge.records.length}`;
          c.querySelector('.od-page').replaceChildren(...fillFields(editor, merge.records[i]).childNodes);
        };
        prev.addEventListener('click', () => { i = (i + merge.records.length - 1) % merge.records.length; show(); });
        next.addEventListener('click', () => { i = (i + 1) % merge.records.length; show(); });
        show();
      }, '', true);
    };
    const makeMerge = async () => {
      if (!needMerge()) return false;
      if (!/\{\{[^{}]+\}\}/.test(editor.textContent)) { showToast('Aucun champ dans le document : insérez-en un (étape 2).'); return false; }
      const unknown = new Set();
      updateToc();
      const roots = merge.records.map((r) => fillFields(editor, r, unknown));
      if (unknown.size && !await window.confirm(`Champ(s) absent(s) de la liste, laissés tels quels : ${Array.from(unknown).join(', ')}.\n\nContinuer ?`)) return false;
      return doExport('docx', roots);
    };

    editor.addEventListener('input', touched);
    editor.addEventListener('blur', flush);
    editor.addEventListener('click', (e) => {
      const c = e.target.closest && e.target.closest('[data-cr],[data-fn]');
      if (!c) return;
      if (c.hasAttribute('data-cr')) showReview(true);
      const card = c.hasAttribute('data-cr') ? Array.from(root.querySelectorAll('[data-comment]')).find((x) => x.getAttribute('data-comment') === c.getAttribute('data-cr')) : root.querySelector(`[data-note="${c.getAttribute('data-fn')}"]`);
      if (card && card.scrollIntoView) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (card && c.hasAttribute('data-fn')) card.focus();
    });
    titleInput.addEventListener('input', touched);
    $('#odShell', root).addEventListener('keydown', (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey && editor.contains(e.target)) { if (undo()) e.preventDefault(); }
      else if ((k === 'y' || (k === 'z' && e.shiftKey)) && editor.contains(e.target)) { if (redoStack.length && !nativeSince) { e.preventDefault(); travel(redoStack, undoStack); } }
      else if (k === 'p') { e.preventDefault(); printDoc(); }
      else if (k === 'h') { e.preventDefault(); toggleFind(); }
      else if (k === 's') { e.preventDefault(); doExport('docx'); }
    });

    const exec = (cmd, val = null) => {
      if (cmd === 'undo' && undo()) return;
      if (cmd === 'redo' && redoStack.length && !nativeSince) { travel(redoStack, undoStack); return; }
      // Commands do not announce themselves like a key press does.
      if (tracking && cmd === 'insertText') { typeTracked(caret(), val); return; }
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
    $('#odImgBtn', root).addEventListener('click', () => { wantFull = false; $('#odImgInput', root).click(); });
    $('#odImgInput', root).addEventListener('change', (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => (wantFull ? insertFull(String(reader.result)) : exec('insertHTML', `<p><img src="${reader.result}" style="max-width:100%;height:auto;border-radius:6px;" /></p>`));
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
      while ((n = walker.nextNode())) if (!n.parentElement.closest('[contenteditable="false"]')) nodes.push(n);
      if (tracking) remember();
      editor.focus();
      const sel = window.getSelection();
      nodes.forEach((tn) => {
        // From the end, so that the previous positions stay right.
        for (let at = tn.nodeValue.lastIndexOf(q); at >= 0; at = at > 0 ? tn.nodeValue.lastIndexOf(q, at - 1) : -1) {
          const range = document.createRange();
          range.setStart(tn, at);
          range.setEnd(tn, at + q.length);
          count++;
          if (tracking) {
            const { last } = trackDelete(editor, range, author);
            if (rep && last) { const r = document.createRange(); r.setStartAfter(last); trackInsert(r, rep, author); }
            continue;
          }
          sel.removeAllRanges();
          sel.addRange(range);
          // An editing command, unlike a direct change, can be undone (Ctrl+Z).
          const done = document.execCommand && document.execCommand(rep ? 'insertText' : 'delete', false, rep);
          if (!done) tn.nodeValue = tn.nodeValue.slice(0, at) + rep + tn.nodeValue.slice(at + q.length);
        }
      });
      touched();
      showToast(`${count} occurrence(s) remplacée(s).`);
    });

    // Page as a reader sees it: changes accepted, without the marks of the editor.
    const finalView = () => {
      const c = editor.cloneNode(true);
      c.querySelectorAll('[data-tc="del"],[data-tc="moveFrom"],[data-rt="d"],[data-cr],.od-inv').forEach((x) => x.remove());
      c.querySelectorAll('ins[data-tc]').forEach(unwrap);
      c.querySelectorAll('.od-line').forEach((x) => { x.textContent = ''; x.setAttribute('style', 'display:block;page-break-after:always;'); });
      c.querySelectorAll('[data-pm]').forEach((x) => x.removeAttribute('data-pm'));
      c.querySelectorAll('div[style*="page-break-after"]').forEach((x) => { if (!x.textContent.trim() && !x.querySelector('img')) x.setAttribute('style', 'page-break-after:always;'); });
      const notes = root.querySelectorAll('#odNotes .od-row');
      if (notes.length) {
        const box = document.createElement('div');
        box.innerHTML = '<hr>';
        notes.forEach((r) => {
          const p = document.createElement('p');
          const t = r.querySelector('.od-rich').cloneNode(true);
          t.querySelectorAll('.od-note,.od-inv').forEach((x) => x.remove());
          p.textContent = `${r.firstElementChild.textContent} ${t.textContent.trim()}`;
          box.appendChild(p);
        });
        c.append(...box.childNodes);
      }
      return c;
    };

    // Header or footer as the text of a page margin, with the real page numbers.
    const marginText = async (kind) => {
      let html = state[kind];
      if (html === null && pkg) {
        const i = pkg.hf.findIndex((h) => h.kind === kind && h.type === 'default');
        if (i >= 0) html = state.parts[`h${i}`] !== undefined ? state.parts[`h${i}`] : ((await pkg.container(`h${i}`).catch(() => null)) || {}).html;
      }
      if (!html) return '';
      const box = inert(html), out = [];
      const walk = (n) => {
        if (n.nodeType === 3) { const t = n.nodeValue.replace(/\s+/g, ' '); if (t) out.push(`"${t.replace(/[\\"]/g, '\\$&')}"`); return; }
        if (n.nodeType !== 1 || n.classList.contains('od-inv')) return;
        const field = n.getAttribute('data-pg') || (n.classList.contains('od-field') ? { '#': 'PAGE', '##': 'NUMPAGES' }[n.textContent] : '');
        if (field) { out.push(field === 'PAGE' ? 'counter(page)' : 'counter(pages)'); return; }
        n.childNodes.forEach(walk);
      };
      walk(box);
      if (!out.some((x) => !/^"\s*"$/.test(x))) return '';
      const el = box.querySelector('[style*="text-align"],[align]'), side = { center: 'center', right: 'right' }[el && ((el.style && el.style.textAlign) || el.getAttribute('align'))] || 'left';
      return `@${kind === 'header' ? 'top' : 'bottom'}-${side}{content:${out.join(' ')};font-size:9pt;color:#333;}`;
    };
    const pageCss = async () => {
      const p = Lay() ? page() : null;
      const text = (await marginText('header')) + (await marginText('footer'));
      const quiet = '@top-left{content:none}@top-center{content:none}@top-right{content:none}@bottom-left{content:none}@bottom-center{content:none}@bottom-right{content:none}';
      if (!p) return `@page{size:A4${orientation() === 'landscape' ? ' landscape' : ''};margin:20mm;${text}}`;
      return [`@page{size:${p.w}mm ${p.h}mm;margin:${p.t}mm ${p.o}mm ${p.b}mm ${p.i}mm;${text}}`,
        p.mirror ? `@page :left{margin:${p.t}mm ${p.i}mm ${p.b}mm ${p.o}mm;}` : '', p.titlePg && text ? `@page :first{${quiet}}` : '',
        `@page odfull{margin:0;${quiet}}[data-full]{page:odfull;margin:0!important;}[data-full] img{display:block;width:${p.w}mm!important;height:${p.h}mm!important;object-fit:cover;}`].join('');
    };
    // Print / PDF
    const printDoc = async () => {
      const name = titleInput.value.trim() || 'document';
      const p = Lay() ? page() : null, css = await pageCss();
      const fonts = (document.getElementById('t365-dynamic-fonts') || {}).textContent || '';
      const iframe = document.createElement('iframe');
      iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
      document.body.appendChild(iframe);
      const d = iframe.contentWindow.document;
      d.open();
      d.write(`<!DOCTYPE html><html lang="fr"><head><title>${escHtml(name)}</title><style>${fonts}${css}*{-webkit-print-color-adjust:exact;print-color-adjust:exact;}[data-b]:not(table){white-space:pre-wrap;}.od-toc [data-l]{display:flex;justify-content:space-between;}body{margin:0;font-family:Inter,Arial,sans-serif;color:#0f172a;line-height:${editor.style.lineHeight || 1.6};}table{width:100%;border-collapse:collapse;}th,td{border:1px solid #cbd5e1;padding:7px;}img{max-width:100%;}h1,h2,h3{page-break-after:avoid;}p{orphans:2;widows:2;}[data-cap]::first-letter{float:left;font-size:3.3em;line-height:.8;padding:.05em .07em 0 0;}@supports (initial-letter:3){[data-cap]::first-letter{float:none;font-size:inherit;line-height:inherit;initial-letter:3;padding:0 .08em 0 0}}${Lay() ? Lay().bookCss(state.book) : ''}${state.book && state.book.chapter ? 'h1{break-before:page;}' : ''}${state.book && state.book.justify ? 'p{hyphens:auto;}' : ''}</style></head><body class="od-page${state.book ? ' od-book' : ''}">${finalView().innerHTML}</body></html>`);
      d.close();
      if (state.page) showToast(`Dans la fenêtre d’impression, choisissez « Enregistrer au format PDF » : la page de ${Lay().fr(p.w / 10)} × ${Lay().fr(p.h / 10)} cm est déjà réglée.`);
      const go = () => { iframe.contentWindow.focus(); iframe.contentWindow.print(); setTimeout(() => iframe.remove(), 2000); };
      setTimeout(() => { Promise.race([d.fonts ? d.fonts.ready : null, new Promise((r) => setTimeout(r, 4000))]).then(go, go); }, 250);
    };

    const doExport = async (fmt, roots) => {
      const base = (titleInput.value.trim() || 'document').replace(/[^\w\-À-ÿ ]+/g, '_');
      if (fmt === 'pdf') return printDoc();
      if (fmt === 'docx') {
        await ready;
        if (losses.length && !lossesAccepted) {
          if (!await window.confirm(`Le fichier d’origine contient des éléments que Toolityy ne sait pas enregistrer :\n\n• ${losses.join('\n• ')}\n\nIls seront absents du fichier enregistré. Choisissez un autre nom que celui du fichier d’origine pour le garder intact.\n\nContinuer ?`)) return false;
          lossesAccepted = true;
        }
        try {
          updateToc();
          const before = editor.innerHTML;
          const font = firstFont($('#odFontName', root)?.value);
          const { blob, missing, changed, ext } = await exportRealDocx(base, editor, { font: font === 'Inter' ? 'Arial' : font, lineHeight: $('#odLineHeight', root)?.value, pkg, state, roots });
          if (pkg && pkg.signed && changed && !await window.confirm('Ce document porte une signature numérique. Comme il a été modifié, elle ne serait plus valable : elle sera retirée du fichier enregistré.\n\nPour garder l’original signé, choisissez un autre nom.\n\nContinuer ?')) return false;
          const copy = losses.length && titleInput.value.trim() === openedTitle ? ' (copie)' : '';
          const ok = await downloadBlob(blob, `${base}${roots ? '-publipostage' : pkg && pkg.signed && changed && !copy ? ' (copie)' : copy}.${ext}`);
          // false: cancelled or failed, and already reported.
          if (ok === false) return false;
          incrementProcessed(1);
          if (roots) { showToast(`Publipostage : ${roots.length} exemplaire(s) dans un seul document.`); return true; }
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
        const html = `<!DOCTYPE html><html lang="fr"><head><meta charset="UTF-8"><title>${escHtml(base)}</title><style>body{max-width:820px;margin:40px auto;padding:0 20px;font-family:Inter,Arial,sans-serif;color:#0f172a;line-height:1.6;}table{width:100%;border-collapse:collapse;}th,td{border:1px solid #cbd5e1;padding:8px;}[data-b]:not(table){white-space:pre-wrap;}</style></head><body>${finalView().innerHTML}</body></html>`;
        const ok = await downloadBlob(new Blob([html], { type: 'text/html;charset=utf-8' }), `${base}.html`);
        if (ok === false) return false;
        incrementProcessed(1);
        if (ok === undefined) showToast('Page HTML téléchargée !');
      } else if (fmt === 'md') {
        const ok = await downloadBlob(new Blob([htmlToMarkdown(finalView())], { type: 'text/markdown;charset=utf-8' }), `${base}.md`);
        if (ok === false) return false;
        incrementProcessed(1);
        if (ok === undefined) showToast('Fichier Markdown (.md) téléchargé !');
      } else if (fmt === 'txt') {
        // The line breaks of innerText exist only for an element of the page.
        const view = finalView();
        view.removeAttribute('id');
        view.style.cssText = 'position:fixed;left:-9999px;top:0;width:700px;';
        editor.parentElement.appendChild(view);
        const plain = view.innerText || '';
        view.remove();
        const ok = await downloadBlob(new Blob([plain], { type: 'text/plain;charset=utf-8' }), `${base}.txt`);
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
        if (/\.(docx|docm|dotx|dotm)$/i.test(name)) {
          const res = await readRealDocx(bytes, clean);
          loadHtml(title, res.html, { openedTitle: title, pkg: res.pkg });
          void keepPackage(res.pkg);
          showToast(`Document « ${title} » ouvert.${res.pkg.ext === 'docm' ? ' Ses macros sont conservées, mais Toolityy ne les exécute pas.' : ''}${res.warnings.length ? ` Il contient ${res.warnings.join(', ')}.` : ''}`);
          if (changesOf(editor).length || comments().length) showReview(true);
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
      root.querySelector('.office-docs-body').classList.toggle('od-noplan', p.style.display === 'none');
    });
    $('#odTrackBtn', root).addEventListener('click', () => { void setTracking(!tracking); });
    $('#odMergeInput', root).addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      if (f) await loadMerge(f.name, new Uint8Array(await f.arrayBuffer()));
      e.target.value = '';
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
      else if (a === 'image') { wantFull = false; $('#odImgInput', root).click(); }
      else if (a === 'link') insertLink();
      else if (a === 'checklist') insertChecklist();
      else if (a === 'date') exec('insertText', new Date().toLocaleDateString('fr-FR'));
      else if (a === 'note') void insertNote();
      else if (a === 'toc') insertToc();
      else if (a === 'comment') void addComment(null);
      else if (a === 'hf') void editHeaders();
      else if (a === 'fullimage') { wantFull = true; $('#odImgInput', root).click(); }
      else if (a === 'art') void insertArt();
      else if (a === 'fx') void textEffects();
      else if (a === 'cap') dropCap();
      else if (a === 'signs') void insertSign();
      else if (a === 'paper') void paperDialog();
      else if (a === 'titles') void titlesDialog();
      else if (a === 'booknew') void bookDialog(true);
      else if (a === 'bookfmt') void bookDialog(false);
      else if (a === 'bookcheck') void checkDialog();
      else if (a === 'bookcover') void coverDialog();
      else if (a === 'portrait' || a === 'landscape') setOrientation(a);
      else if (a === 'track') void setTracking(!tracking);
      else if (a === 'review') showReview(!reviewOpen());
      else if (a === 'acceptall') settleEverything(true);
      else if (a === 'rejectall') settleEverything(false);
      else if (a === 'mergedata') $('#odMergeInput', root).click();
      else if (a === 'mergefield') insertField();
      else if (a === 'mergeview') previewMerge();
      else if (a === 'mergemake') void makeMerge();
      else if (a === 'pagebreak') exec('insertHTML', '<div style="page-break-after:always;border-top:2px dashed #94a3b8;margin:20px 0;"></div><p></p>');
    }));

    updateOutlineAndStats();
    const ready = (async () => {
      const d = pendingDraft ? await pendingDraft : saved;
      if (!d || typeof d.html !== 'string') return;
      const p = d.packageId ? await restorePackage(d.packageId) : null;
      if (pendingDraft) loadHtml(d.title || 'document', clean(d.html), { ...d, pkg: p });
      else pkg = p;
      if (d.packageId && !p) {
        packageId = '';
        const lost = 'éléments particuliers du fichier d’origine (en-têtes, notes, graphiques…) : ce fichier n’a pas pu être gardé avec le brouillon';
        if (!losses.includes(lost)) losses = [...losses, lost];
        showToast('Brouillon rouvert sans son fichier d’origine : rouvrez plutôt le document Word pour ne rien perdre.');
      }
      applyOrientation();
      updateMarks();
    })().catch(() => {});

    return { importFile, loadHtml, canReplace, flush, isDirty: () => dirty, saveDocx: () => doExport('docx'), ready, loadMerge, makeMerge, applyBook, pages: () => pageMap().total, checkBook: bookState };
  };
  // Used by the tests.
  window.t365DocxIo = { exportRealDocx, readRealDocx, htmlToMarkdown, rtfToText, settleChange, settleAll, trackInsert, trackDelete, parseCsv, parseXlsx, toRecords, fillFields };
})();
