/**
 * Page layout of the Documents editor: paper sizes, Amazon KDP books, title
 * styles, text effects, ornaments, checks before publishing, cover size.
 * Loaded before office-docs.js, which owns the page and the .docx file.
 */
(() => {
  'use strict';

  const IN = 25.4;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  const mm = (inches) => Math.round(inches * IN * 100) / 100;
  const tw = (v) => Math.round((v / IN) * 1440); // mm -> twentieths of a point
  const px = (v) => (v / IN) * 96;
  const fr = (n, d = 2) => Number(n.toFixed(d)).toString().replace('.', ',');
  const hex = (c) => (/^#?[0-9a-f]{6}$/i.test(c || '') ? c.replace('#', '').toUpperCase() : '1E3A8A');

  // -------------------------------------------------------------------------
  // Amazon KDP. Figures of the official help pages, read on 25 December 2026:
  // kdp.amazon.com/en_US/help/topic/GVBQ3CMEQW3W2VL6 (sizes, margins, bleed)
  // kdp.amazon.com/en_US/help/topic/G201857950 (submission, spine width)
  // -------------------------------------------------------------------------
  const INKS = { bw: 'Noir, papier blanc', cream: 'Noir, papier crème', gw: 'Noir, papier journal', std: 'Couleur standard', prem: 'Couleur premium' };
  const LIMITS = { // most pages, by ink
    a: { bw: 828, cream: 776, gw: 812, std: 600, prem: 828 }, b: { bw: 800, cream: 750, gw: 784, std: 600, prem: 800 },
    c: { bw: 590, cream: 550, gw: 578, std: 600, prem: 590 }, d: { bw: 780, cream: 730, gw: 764, std: 0, prem: 590 }
  };
  // [width, height, paperback limits, hardcover]
  const TRIMS = [[5, 8, 'a'], [5.06, 7.81, 'a'], [5.25, 8, 'a'], [5.5, 8.5, 'a', 1], [6, 9, 'a', 1], [6.14, 9.21, 'a', 1], [6.69, 9.61, 'a'], [7, 10, 'a', 1], [7.44, 9.69, 'a'], [7.5, 9.25, 'a'], [8, 10, 'a'], [8.25, 6, 'b'], [8.25, 8.25, 'b'], [8.25, 11, '', 1], [8.5, 8.5, 'c'], [8.5, 11, 'c'], [8.27, 11.69, 'd']]
    .map(([w, h, lim, hard]) => ({ id: `${w}x${h}`, w, h, lim, hard: Boolean(hard) }));
  const trimOf = (id) => TRIMS.find((t) => t.id === id) || TRIMS[4];
  const trimLabel = (t) => `${fr(t.w)} × ${fr(t.h)} po — ${fr(t.w * 2.54, 1)} × ${fr(t.h * 2.54, 1)} cm${t.id === '6x9' ? ' (le plus courant)' : ''}`;
  const BLEED = 0.125;
  const SPINE = { bw: 0.002252, cream: 0.0025, gw: 0.00235, std: 0.002252, prem: 0.002347 }; // inches per page
  const gutterMin = (pages) => (pages <= 150 ? 0.375 : pages <= 300 ? 0.5 : pages <= 500 ? 0.625 : pages <= 700 ? 0.75 : 0.875);
  const pageLimits = (t, hard, ink) => (hard ? (t.hard && ink !== 'gw' && ink !== 'std' ? [75, 550] : [0, 0]) : t.lim && LIMITS[t.lim][ink] ? [ink === 'std' ? 72 : 24, LIMITS[t.lim][ink]] : [0, 0]);

  /** Page of a KDP book, in millimetres. A little more margin than the least allowed: it reads better. */
  function kdpPage({ trim = '6x9', hard = false, ink = 'cream', pages = 150, bleed = false } = {}) {
    const t = trimOf(trim), more = bleed ? BLEED : 0;
    return {
      w: mm(t.w + more), h: mm(t.h + 2 * more), t: mm(0.65 + more), b: mm(0.7 + more), i: mm(gutterMin(pages) + 0.125), o: mm(0.5 + more),
      mirror: true, titlePg: true, kdp: { trim: t.id, hard, ink, pages, bleed }
    };
  }
  /** Outside cover of a paperback, in inches: back, spine, front, and bleed all around. */
  function coverSize({ trim, ink, pages }) {
    const t = trimOf(trim), even = pages + (pages % 2), spine = even * SPINE[ink];
    return { w: 2 * BLEED + 2 * t.w + spine, h: 2 * BLEED + t.h, spine, trim: t, pages: even, text: even > 79 };
  }

  const PAPERS = { a4: ['A4', 210, 297], a5: ['A5', 148, 210], a6: ['A6', 105, 148], b5: ['B5', 176, 250], letter: ['Lettre US', 215.9, 279.4], legal: ['Légal US', 215.9, 355.6], square: ['Carré 21 cm', 210, 210], poche: ['Poche 11 × 18 cm', 110, 180] };

  // -------------------------------------------------------------------------
  // Title styles and body of a book. One description, written both as CSS for
  // the page and as Word properties for the file.
  // -------------------------------------------------------------------------
  const ACCENT = 'accent';
  const THEMES = {
    roman: { n: 'Roman classique', h: [{ jc: 'center', size: 20, caps: 'smallCaps', track: 1.5, color: '1A1A1A', before: 72, after: 36, bold: false }, { jc: 'center', size: 14, italic: true, bold: false, color: '1A1A1A', before: 20, after: 10 }, { jc: 'left', size: 12, italic: true, color: '333333', before: 14, after: 6 }] },
    elegant: { n: 'Élégant, filets', h: [{ jc: 'center', size: 26, bold: false, font: 'Playfair Display', color: ACCENT, top: 0.75, bottom: 0.75, before: 60, after: 32 }, { jc: 'center', size: 15, bold: false, font: 'Playfair Display', color: ACCENT, before: 20, after: 10 }, { jc: 'left', size: 12, italic: true, color: '444444', before: 14, after: 6 }] },
    moderne: { n: 'Moderne, souligné', h: [{ jc: 'left', size: 26, bold: true, color: ACCENT, bottom: 2.25, before: 36, after: 22 }, { jc: 'left', size: 16, bold: true, color: ACCENT, before: 20, after: 8 }, { jc: 'left', size: 13, bold: true, color: '334155', before: 14, after: 6 }] },
    bandeau: { n: 'Bandeau de couleur', h: [{ jc: 'left', size: 22, bold: true, color: 'FFFFFF', shade: ACCENT, before: 24, after: 20 }, { jc: 'left', size: 15, bold: true, color: ACCENT, bottom: 1, before: 18, after: 8 }, { jc: 'left', size: 12, bold: true, color: '334155', before: 12, after: 6 }] },
    encadre: { n: 'Encadré', h: [{ jc: 'center', size: 20, bold: true, color: ACCENT, top: 1.5, bottom: 1.5, sides: 1.5, before: 48, after: 26 }, { jc: 'left', size: 15, bold: true, color: ACCENT, left: 3, before: 18, after: 8 }, { jc: 'left', size: 12, bold: true, color: '334155', before: 12, after: 6 }] },
    lettres: { n: 'Grandes lettres espacées', h: [{ jc: 'center', size: 18, bold: false, caps: 'caps', track: 5, color: '1A1A1A', before: 84, after: 42 }, { jc: 'center', size: 12, bold: false, caps: 'caps', track: 3, color: '1A1A1A', before: 20, after: 10 }, { jc: 'left', size: 12, italic: true, color: '333333', before: 14, after: 6 }] },
    minimal: { n: 'Sobre', h: [{ jc: 'left', size: 24, bold: false, color: '111111', before: 48, after: 24 }, { jc: 'left', size: 15, bold: true, color: '111111', before: 18, after: 8 }, { jc: 'left', size: 12, bold: true, color: '333333', before: 12, after: 6 }] }
  };
  const level = (book, n) => {
    const t = THEMES[book.titles] && THEMES[book.titles].h[n - 1];
    if (!t) return null;
    const a = hex(book.accent);
    return { ...t, color: t.color === ACCENT ? a : t.color, shade: t.shade && a, line: a, track: t.track || 0 };
  };
  const SIDES = (t) => [['top', t.top || t.sides], ['left', t.left || t.sides], ['bottom', t.bottom || t.sides], ['right', t.sides]].filter(([, v]) => v);

  function bookCss(book) {
    if (!book) return '';
    const out = [];
    if (book.body) {
      out.push(`.od-book.od-page{${book.font ? `font-family:'${book.font.replace(/['"\\<>{};]/g, '')}',Georgia,serif;` : ''}font-size:${book.size}pt;line-height:${book.line};color:#111;}`);
      out.push(`.od-book.od-page>p{margin:0 0 ${book.after}pt;}`);
      out.push(`.od-book.od-page>p:not([style*="text-align"]):not([data-cap]){text-indent:${book.indent}mm;${book.justify ? 'text-align:justify;' : ''}}`);
      if (book.justify) out.push('.od-book.od-page>p[data-cap]:not([style*="text-align"]){text-align:justify;}');
      if (book.firstPlain) out.push('.od-book.od-page>h1+p,.od-book.od-page>h2+p,.od-book.od-page>h3+p,.od-book.od-page>.od-full+p{text-indent:0!important;}');
    }
    for (const n of [1, 2, 3]) {
      const t = level(book, n);
      if (!t) continue;
      const b = SIDES(t).map(([k, v]) => `border-${k}:${v}pt solid #${t.line};padding-${k}:${/top|bottom/.test(k) ? 6 : 8}pt;`).join('');
      out.push(`.od-book.od-page h${n}{text-align:${t.jc};font-size:${t.size}pt;line-height:1.25;color:#${t.color};margin:${t.before}pt 0 ${t.after}pt;font-weight:${t.bold ? 700 : 400};font-style:${t.italic ? 'italic' : 'normal'};${t.font ? `font-family:'${t.font}',Georgia,serif;` : ''}${t.caps === 'caps' ? 'text-transform:uppercase;' : t.caps ? 'font-variant:small-caps;' : ''}letter-spacing:${t.track}pt;${b}${t.shade ? `background:#${t.shade};padding:9pt 12pt;` : ''}}`);
    }
    return out.join('\n');
  }

  /** Word properties of a title: { pPr, rPr }, by element name. */
  function titleProps(book, n) {
    const t = level(book, n);
    const p = {}, r = {};
    if (n === 1 && book.chapter) p.pageBreakBefore = '<w:pageBreakBefore/>';
    if (!t) return { p, r };
    p.keepNext = '<w:keepNext/>';
    const b = SIDES(t).map(([k, v]) => `<w:${k} w:val="single" w:sz="${Math.round(v * 8)}" w:space="${/top|bottom/.test(k) ? 6 : 8}" w:color="${t.line}"/>`).join('');
    p.pBdr = b ? `<w:pBdr>${b}</w:pBdr>` : '';
    p.shd = t.shade ? `<w:shd w:val="clear" w:color="auto" w:fill="${t.shade}"/>` : '';
    p.spacing = `<w:spacing w:before="${t.before * 20}" w:after="${t.after * 20}" w:line="300" w:lineRule="auto"/>`;
    p.ind = '<w:ind w:left="0" w:firstLine="0"/>';
    p.jc = `<w:jc w:val="${t.jc}"/>`;
    const font = t.font || (book.body && book.font);
    if (font) r.rFonts = `<w:rFonts w:ascii="${esc(font)}" w:hAnsi="${esc(font)}" w:cs="${esc(font)}"/>`;
    r.b = t.bold ? '<w:b/>' : '<w:b w:val="0"/>'; r.bCs = '';
    r.i = t.italic ? '<w:i/>' : '<w:i w:val="0"/>'; r.iCs = '';
    r.caps = t.caps === 'caps' ? '<w:caps/>' : ''; r.smallCaps = t.caps === 'smallCaps' ? '<w:smallCaps/>' : '';
    r.color = `<w:color w:val="${t.color}"/>`;
    r.spacing = t.track ? `<w:spacing w:val="${Math.round(t.track * 20)}"/>` : '';
    r.sz = `<w:sz w:val="${t.size * 2}"/>`; r.szCs = `<w:szCs w:val="${t.size * 2}"/>`;
    return { p, r };
  }
  /** The two paragraph styles of the body: with and without a first line indent. */
  const bodyStyles = (book, normal) => [['ToolityyLivre', 'Livre - texte', book.indent], ['ToolityyLivre1', 'Livre - premier paragraphe', 0]].map(([id, name, ind]) => `<w:style w:type="paragraph" w:customStyle="1" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="${esc(normal)}"/><w:qFormat/><w:pPr><w:widowControl/><w:spacing w:before="0" w:after="${Math.round(book.after * 20)}" w:line="${Math.round(book.line * 240 / 1.17)}" w:lineRule="auto"/><w:ind w:firstLine="${tw(ind)}"/>${book.justify ? '<w:jc w:val="both"/>' : ''}</w:pPr><w:rPr>${book.font ? `<w:rFonts w:ascii="${esc(book.font)}" w:hAnsi="${esc(book.font)}" w:cs="${esc(book.font)}"/>` : ''}<w:sz w:val="${Math.round(book.size * 2)}"/><w:szCs w:val="${Math.round(book.size * 2)}"/></w:rPr></w:style>`);

  // -------------------------------------------------------------------------
  // Fonts of the application written inside the file, so that Amazon and other
  // computers print the same letters. The format asks to mix the first bytes.
  // -------------------------------------------------------------------------
  function fontFaces(name) {
    const css = (document.getElementById('t365-dynamic-fonts') || {}).textContent || '';
    const out = {};
    for (const m of css.matchAll(/@font-face\{font-family:'((?:[^'\\]|\\.)*)';font-weight:(\w+);font-style:(\w+);[^}]*?base64,([A-Za-z0-9+/=]+)'\)/g)) {
      if (m[1].replace(/\\'/g, "'").toLowerCase() !== name.toLowerCase()) continue;
      const bold = m[2] === 'bold' || parseInt(m[2], 10) >= 600, it = m[3] === 'italic';
      const kind = bold ? (it ? 'BoldItalic' : 'Bold') : it ? 'Italic' : 'Regular';
      if (!out[kind]) out[kind] = m[4];
    }
    return out;
  }
  function hideFont(b64) {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    if (![0x00010000, 0x74727565, 0x4f54544f].includes(((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0)) return null;
    const key = crypto.getRandomValues(new Uint8Array(16));
    const h = Array.from(key, (k) => k.toString(16).padStart(2, '0').toUpperCase()).join('');
    for (let i = 0; i < 32; i++) bytes[i] ^= key[15 - (i % 16)];
    return { bytes, guid: `{${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}}` };
  }

  // -------------------------------------------------------------------------
  // Text effects: `data-fx` on a span, "kind|colour|colour"
  // -------------------------------------------------------------------------
  const FX = { shadow: 'Ombre', glow: 'Lueur', outline: 'Contour', hollow: 'Lettres creuses', gradient: 'Dégradé' };
  const fxParse = (v) => { const m = String(v || '').match(/^(shadow|glow|outline|hollow|gradient)\|([0-9A-F]{6})\|([0-9A-F]{6})$/); return m && { kind: m[1], a: m[2], b: m[3] }; };
  function fxCss(v) {
    const f = fxParse(v);
    if (!f) return '';
    if (f.kind === 'shadow') return `text-shadow:.06em .06em .09em #${f.a}`;
    if (f.kind === 'glow') return `text-shadow:0 0 .2em #${f.a},0 0 .35em #${f.a}`;
    if (f.kind === 'outline') return `-webkit-text-stroke:.03em #${f.a}`;
    if (f.kind === 'hollow') return `-webkit-text-stroke:.035em #${f.a};-webkit-text-fill-color:transparent`;
    return `color:#${f.a};background-image:linear-gradient(90deg,#${f.a},#${f.b});-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent`;
  }
  const W14 = (n, inner, at = '') => `<w14:${n}${at}>${inner}</w14:${n}>`;
  const clr = (c, alpha) => (alpha ? `<w14:srgbClr w14:val="${c}"><w14:alpha w14:val="${alpha}"/></w14:srgbClr>` : `<w14:srgbClr w14:val="${c}"/>`);
  function fxXml(v) {
    const f = fxParse(v);
    if (!f) return '';
    if (f.kind === 'shadow') return W14('shadow', clr(f.a, 40000), ' w14:blurRad="38100" w14:dist="38100" w14:dir="2700000" w14:sx="100000" w14:sy="100000" w14:kx="0" w14:ky="0" w14:algn="tl"');
    if (f.kind === 'glow') return W14('glow', clr(f.a, 45000), ' w14:rad="101600"');
    if (f.kind === 'gradient') return W14('textFill', W14('gradFill', `${W14('gsLst', W14('gs', clr(f.a), ' w14:pos="0"') + W14('gs', clr(f.b), ' w14:pos="100000"'))}<w14:lin w14:ang="0" w14:scaled="0"/>`));
    const line = W14('textOutline', `${W14('solidFill', clr(f.a))}<w14:prstDash w14:val="solid"/><w14:round/>`, ' w14:w="9525" w14:cap="flat" w14:cmpd="sng" w14:algn="ctr"');
    return f.kind === 'hollow' ? line + W14('textFill', '<w14:noFill/>') : line;
  }

  // -------------------------------------------------------------------------
  // Drawings: made as SVG, then placed as sharp pictures (Word, PDF, print)
  // -------------------------------------------------------------------------
  const poly = (n, r1, r2, cx, cy) => Array.from({ length: n * 2 }, (_, i) => { const a = (Math.PI * i) / n - Math.PI / 2, r = i % 2 ? r2 : r1; return `${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`; }).join(' ');
  const label = (t, x, y, w, size, c) => { const s = String(t || '').slice(0, 60); return s ? `<text x="${x}" y="${y}" fill="${c}" font-family="Georgia,serif" font-weight="700" font-size="${Math.min(size, (w * 1.75) / Math.max(1, s.length))}" text-anchor="middle" dominant-baseline="central">${esc(s)}</text>` : ''; };
  // name: [label, width, height, share of the line in %, drawing(colour, second colour, text), takes a text]
  const ART = {
    filet: ['Filet et losange', 600, 40, 60, (a, b) => `<path d="M10 20H270M330 20H590" stroke="${a}" stroke-width="2"/><path d="M300 6l14 14-14 14-14-14z" fill="${b}"/>`],
    double: ['Double filet', 600, 40, 60, (a) => `<path d="M10 16H590" stroke="${a}" stroke-width="4"/><path d="M10 25H590" stroke="${a}" stroke-width="1.5"/>`],
    points: ['Trois points', 300, 40, 25, (a, b) => `<circle cx="100" cy="20" r="7" fill="${a}"/><circle cx="150" cy="20" r="9" fill="${b}"/><circle cx="200" cy="20" r="7" fill="${a}"/>`],
    etoiles: ['Étoiles', 300, 50, 25, (a, b) => `<polygon points="${poly(5, 14, 6, 90, 25)}" fill="${a}"/><polygon points="${poly(5, 20, 8, 150, 25)}" fill="${b}"/><polygon points="${poly(5, 14, 6, 210, 25)}" fill="${a}"/>`],
    volute: ['Volutes', 600, 80, 50, (a, b) => `<g fill="none" stroke="${a}" stroke-width="3" stroke-linecap="round"><path d="M290 40C250 0 200 10 200 40s40 30 40 8-26-16-24-2M200 40C150 70 90 60 30 40"/><path d="M310 40c40-40 90-30 90 0s-40 30-40 8 26-16 24-2M400 40c50 30 110 20 170 0"/></g><circle cx="300" cy="40" r="7" fill="${b}"/>`],
    feuilles: ['Feuillage', 600, 80, 50, (a, b) => `<path d="M40 40H560" stroke="${a}" stroke-width="2.5"/>${[90, 160, 230, 370, 440, 510].map((x, i) => { const d = i < 3 ? 1 : -1; return `<path d="M${x} 40q${26 * d} -30 ${52 * d} -26q${-10 * d} 26 ${-52 * d} 26M${x} 40q${26 * d} 30 ${52 * d} 26q${-10 * d} -26 ${-52 * d} -26" fill="${a}"/>`; }).join('')}<circle cx="300" cy="40" r="10" fill="${b}"/>`],
    vague: ['Vague', 600, 40, 60, (a) => `<path d="M10 20${'q15 -24 30 0t30 0'.repeat(9)}" fill="none" stroke="${a}" stroke-width="3" transform="translate(20)"/>`],
    ruban: ['Ruban avec texte', 600, 130, 80, (a, b, t) => `<path d="M10 45h110v70H10l28-35zM590 45H480v70h110l-28-35z" fill="${b}"/><path d="M70 15h460v80H70z" fill="${a}"/>${label(t || 'Votre titre', 300, 56, 420, 44, '#fff')}`, 1],
    bandeau: ['Bandeau avec texte', 600, 110, 100, (a, b, t) => `<rect width="600" height="110" rx="14" fill="${a}"/><rect x="8" y="8" width="584" height="94" rx="9" fill="none" stroke="${b}" stroke-width="3"/>${label(t || 'Votre titre', 300, 56, 520, 46, '#fff')}`, 1],
    cadre: ['Cadre orné avec texte', 600, 240, 80, (a, b, t) => `<rect x="12" y="12" width="576" height="216" fill="none" stroke="${a}" stroke-width="5"/><rect x="26" y="26" width="548" height="188" fill="none" stroke="${b}" stroke-width="2"/>${[[12, 12], [588, 12], [12, 228], [588, 228]].map(([x, y]) => `<rect x="${x - 10}" y="${y - 10}" width="20" height="20" fill="${a}" transform="rotate(45 ${x} ${y})"/>`).join('')}${label(t || 'Votre texte', 300, 121, 480, 52, a)}`, 1],
    badge: ['Badge avec texte', 300, 300, 28, (a, b, t) => `<polygon points="${poly(16, 145, 128, 150, 150)}" fill="${a}"/><circle cx="150" cy="150" r="108" fill="none" stroke="${b}" stroke-width="4"/>${label(t || 'Nouveau', 150, 152, 185, 48, '#fff')}`, 1],
    bulle: ['Bulle avec texte', 420, 260, 45, (a, b, t) => `<path d="M40 15h340a28 28 0 0128 28v120a28 28 0 01-28 28H170l-70 56 14-56H40a28 28 0 01-28-28V43a28 28 0 0128-28z" fill="#fff" stroke="${a}" stroke-width="6"/>${label(t || 'Bonjour !', 210, 104, 350, 50, b)}`, 1],
    rectangle: ['Rectangle', 400, 220, 45, (a, b, t) => `<rect x="5" y="5" width="390" height="210" rx="16" fill="${a}" stroke="${b}" stroke-width="8"/>${label(t, 200, 112, 330, 52, '#fff')}`, 1],
    cercle: ['Cercle', 300, 300, 28, (a, b, t) => `<circle cx="150" cy="150" r="140" fill="${a}" stroke="${b}" stroke-width="8"/>${label(t, 150, 152, 210, 56, '#fff')}`, 1],
    etoile: ['Étoile', 300, 300, 28, (a) => `<polygon points="${poly(5, 145, 58, 150, 160)}" fill="${a}"/>`],
    coeur: ['Cœur', 300, 280, 25, (a) => `<path d="M150 265C-40 140 20 15 90 15c35 0 52 22 60 42 8-20 25-42 60-42 70 0 130 125-60 250z" fill="${a}"/>`],
    fleche: ['Flèche', 400, 180, 35, (a, b, t) => `<path d="M10 55h240V10l140 80-140 80v-45H10z" fill="${a}"/>${label(t, 150, 91, 250, 40, '#fff')}`, 1]
  };
  const artSvg = (id, a, b, text) => { const [, w, h, , draw] = ART[id]; return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">${draw(a, b, text)}</svg>`; };
  const svgUrl = (svg) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  function artPng(id, a, b, text) {
    const [, w, h] = ART[id], k = 4;
    return new Promise((res, rej) => {
      const im = new Image();
      im.onload = () => {
        const c = document.createElement('canvas');
        c.width = w * k; c.height = h * k;
        c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
        res(c.toDataURL('image/png'));
      };
      im.onerror = () => rej(new Error('dessin illisible'));
      im.src = svgUrl(artSvg(id, a, b, text).replace(/ width="\d+" height="\d+">/, ` width="${w * k}" height="${h * k}">`));
    });
  }
  const SIGNS = '« » — – … ’ “ ” • · † ‡ § ¶ © ® ™ ° № ± × ÷ ≈ ≠ ≤ ≥ ∞ √ ½ ¼ ¾ € £ ¥ $ ← ↑ → ↓ ↔ ⇒ ★ ☆ ✦ ✧ ❖ ◆ ◇ ■ □ ● ○ ▲ ▼ ♠ ♥ ♦ ♣ ♪ ♫ ☀ ☁ ☂ ✓ ✗ ✉ ☎ ✂ ❧ ☙ ⁂ À É È Ê Ç Œ œ Æ æ'.split(' ');

  // -------------------------------------------------------------------------
  // Books ready to fill. Titles 1 start a page by themselves.
  // -------------------------------------------------------------------------
  const brk = '<div style="page-break-after:always;border-top:2px dashed #94a3b8;margin:20px 0;"></div>';
  const C = 'style="text-align:center;"';
  const front = (sub) => `<p ${C}><br></p><p ${C}><br></p><p ${C}><span style="font-size:30pt;">Titre du livre</span></p><p ${C}><em>${sub}</em></p><p ${C}><br></p><p ${C}><span style="font-size:15pt;">Prénom Nom</span></p>${brk}
    <p style="text-align:left;"><span style="font-size:9pt;">© ${new Date().getFullYear()} Prénom Nom. Tous droits réservés.</span></p><p style="text-align:left;"><span style="font-size:9pt;">Aucune partie de ce livre ne peut être reproduite sans l’autorisation écrite de l’auteur, sauf pour de courtes citations.</span></p><p style="text-align:left;"><span style="font-size:9pt;">ISBN : à compléter</span></p>${brk}`;
  const toc = '<div data-toc="1" class="od-toc"></div>';
  const BOOKS = {
    roman: { n: 'Roman', trim: '5.5x8.5', titles: 'roman', html: () => `${front('Roman')}<p ${C}><em>À ceux qui liront ces pages.</em></p>${toc}<h1>Chapitre 1</h1><p data-cap="3">Écrivez ici le début de votre histoire. La première lettre est agrandie, le texte est justifié et chaque chapitre commence sur une nouvelle page.</p><p>Chaque nouveau paragraphe commence par un petit retrait, comme dans un livre imprimé.</p><p ${C}>⁂</p><p>Trois astérisques séparent deux scènes.</p><h1>Chapitre 2</h1><p>La suite de votre histoire…</p><h1>Remerciements</h1><p>Merci à…</p><h1>À propos de l’auteur</h1><p>Quelques lignes pour vous présenter.</p>` },
    guide: { n: 'Guide pratique', trim: '6x9', titles: 'moderne', html: () => `${front('Le guide pratique')}${toc}<h1>Introduction</h1><p>À qui s’adresse ce livre, et ce que le lecteur saura faire à la fin.</p><h1>1. Bien commencer</h1><h2>L’essentiel</h2><p>Expliquez une idée à la fois.</p><ul><li>Premier conseil</li><li>Deuxième conseil</li></ul><h2>Étape par étape</h2><ol><li>Préparez le matériel.</li><li>Suivez les étapes.</li></ol><blockquote>À retenir : une phrase importante.</blockquote><h1>2. Aller plus loin</h1><p>Votre texte…</p><h1>Conclusion</h1><p>Votre texte…</p>` },
    poesie: { n: 'Poésie', trim: '5x8', titles: 'lettres', html: () => `${front('Poèmes')}${toc}<h1>Premier poème</h1><p ${C}>Un premier vers<br>Un deuxième vers<br>Un troisième vers</p><h1>Deuxième poème</h1><p ${C}>Un premier vers<br>Un deuxième vers</p>` },
    enfant: { n: 'Livre illustré pour enfants', trim: '8.5x8.5', titles: 'elegant', bleed: true, ink: 'prem', size: 18, html: () => `${front('Une histoire illustrée')}<p ${C}><em>Placez une image pleine page : menu Insertion.</em></p>${brk}<p ${C}>Il était une fois…</p>${brk}<p ${C}><em>Deuxième image.</em></p>${brk}<p ${C}>La suite de l’histoire.</p>` },
    cuisine: { n: 'Livre de recettes', trim: '7x10', titles: 'bandeau', ink: 'prem', html: () => `${front('Mes recettes')}${toc}<h1>Entrées</h1><h2>Nom de la recette</h2><p style="text-align:left;"><strong>Pour 4 personnes</strong> • Préparation : 20 min • Cuisson : 30 min</p><h3>Ingrédients</h3><ul><li>200 g de…</li><li>2 cuillères de…</li></ul><h3>Préparation</h3><ol><li>Préchauffez le four à 180 °C.</li><li>Mélangez…</li></ol><h1>Desserts</h1><h2>Nom de la recette</h2><p>…</p>` }
  };

  // -------------------------------------------------------------------------
  // Checks before sending a book to Amazon. `x`: what was seen on the page.
  // -------------------------------------------------------------------------
  function checkBook(page, x) {
    const out = [];
    const add = (ok, text) => out.push({ ok, text });
    const k = page && page.kdp;
    if (!k) { add(false, 'Ce document n’a pas de format Amazon. Choisissez-en un : menu Livre, « Format Amazon KDP ».'); return out; }
    const t = trimOf(k.trim), [min, max] = pageLimits(t, k.hard, k.ink), pages = x.pages + (x.pages % 2);
    add(Boolean(max), max ? `Format ${trimLabel(t)}, ${k.hard ? 'relié' : 'broché'}, ${INKS[k.ink].toLowerCase()}.` : `Amazon ne propose pas ${INKS[k.ink].toLowerCase()} pour ce format en ${k.hard ? 'relié' : 'broché'}.`);
    if (max) add(pages >= min && pages <= max, `Environ ${pages} pages (de ${min} à ${max} acceptées). Ce nombre est une estimation.`);
    const need = gutterMin(pages), out0 = (k.bleed ? 0.375 : 0.25) * IN;
    add(page.i >= need * IN - 0.1, `Marge intérieure : ${fr(page.i, 1)} mm, minimum ${fr(need * IN, 1)} mm pour ce nombre de pages.${page.i >= need * IN - 0.1 ? '' : ' Choisissez à nouveau le format avec le bon nombre de pages.'}`);
    add(Math.min(page.t, page.b, page.o) >= out0 - 0.1, `Autres marges : minimum ${fr(out0, 1)} mm.`);
    for (const m of x.images) add(false, `Image ${m.n} : environ ${m.dpi} points par pouce, Amazon en demande 300. Réduisez-la ou prenez une image plus grande.`);
    if (x.count && !x.images.length) add(true, `${x.count} image(s) assez nettes (300 points par pouce ou plus).`);
    if (x.full && !k.bleed) add(false, 'Une image va jusqu’au bord de la page : cochez « Fond perdu » dans le format.');
    if (x.small) add(false, `Un texte fait ${fr(x.small, 1)} points : le minimum est 7.`);
    if (x.review) add(false, 'Il reste des commentaires ou des modifications suivies : réglez-les avant l’envoi.');
    if (x.todo) add(false, 'Il reste du texte de modèle à remplacer (« Titre du livre », « Prénom Nom », « à compléter »).');
    add(null, k.bleed ? 'Avec le fond perdu, envoyez un PDF : bouton « PDF / Imprimer », puis « Enregistrer au format PDF ».' : 'Envoyez le fichier Word (.docx) ou un PDF : Amazon accepte les deux.');
    add(null, 'Contrôlez toujours le résultat dans l’aperçu en ligne de KDP avant de publier.');
    return out;
  }

  /** Cover guide at 300 dots per inch: zones to keep free, spine, barcode. */
  function coverPng(o) {
    const s = coverSize(o), k = 300, c = document.createElement('canvas');
    c.width = Math.round(s.w * k); c.height = Math.round(s.h * k);
    const g = c.getContext('2d'), X = (v) => v * k;
    const back = BLEED + s.trim.w, front0 = back + s.spine;
    g.fillStyle = '#fecaca'; g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = '#ffffff'; g.fillRect(X(0.25 + BLEED), X(0.25 + BLEED), c.width - X(0.5 + 2 * BLEED), c.height - X(0.5 + 2 * BLEED));
    g.fillStyle = '#dbeafe'; g.fillRect(X(back), 0, X(s.spine), c.height);
    g.fillStyle = '#fef9c3'; g.fillRect(X(back - 0.25 - 2), X(s.h - BLEED - 0.25 - 1.2), X(2), X(1.2));
    g.strokeStyle = '#dc2626'; g.lineWidth = 3; g.strokeRect(X(BLEED), X(BLEED), c.width - X(2 * BLEED), c.height - X(2 * BLEED));
    g.fillStyle = '#334155'; g.textAlign = 'center'; g.font = '700 90px Arial';
    g.fillText('4e de couverture', X(BLEED + s.trim.w / 2), c.height / 2);
    g.fillText('Couverture', X(front0 + s.trim.w / 2), c.height / 2);
    g.font = '40px Arial'; g.fillText('Code-barres', X(back - 1.25), X(s.h - BLEED - 0.8));
    return new Promise((res) => c.toBlob(res, 'image/png'));
  }

  window.t365DocsLayout = { esc, mm, tw, px, fr, hex, IN, INKS, TRIMS, trimOf, trimLabel, pageLimits, gutterMin, kdpPage, coverSize, coverPng, PAPERS, THEMES, bookCss, titleProps, bodyStyles, fontFaces, hideFont, FX, fxParse, fxCss, fxXml, ART, artSvg, svgUrl, artPng, SIGNS, BOOKS, checkBook, level };
})();
