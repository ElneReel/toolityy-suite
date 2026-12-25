// Real text editing: the glyphs are changed inside the page content stream, so the
// old text is no longer in the file. Works on a pdf-lib document, without drawing.
(() => {
  'use strict';

  const LIB = () => window.PDFLib;
  const N = (s) => LIB().PDFName.of(s);

  // =======================================================================
  // CHARACTER TABLES
  // =======================================================================
  const table = (label) => {
    const dec = new TextDecoder(label);
    return Array.from({ length: 256 }, (_, i) => (i < 32 ? '' : dec.decode(Uint8Array.of(i))));
  };
  const WIN = table('windows-1252');
  const MAC = table('macintosh');
  const STD = WIN.map((c, i) => (i < 127 ? c : ''));
  STD[0x27] = '’';
  STD[0x60] = '‘';
  // StandardEncoding, upper half.
  const STD_HIGH = {
    0xa1: '¡¢£⁄¥ƒ§¤\'“«‹›ﬁﬂ', 0xb1: '–†‡·', 0xb6: '¶•‚„”»…‰', 0xbf: '¿', 0xc1: '`´ˆ˜¯˘˙¨', 0xca: '˚¸', 0xcd: '˝˛ˇ—',
    0xe1: 'Æ', 0xe3: 'ª', 0xe8: 'ŁØŒº', 0xf1: 'æ', 0xf5: 'ı', 0xf8: 'łøœß'
  };
  for (const [k, s] of Object.entries(STD_HIGH)) [...s].forEach((c, i) => { STD[Number(k) + i] = c; });

  const GLYPHS = {};
  const names = (list, chars) => { const cs = [...chars]; list.split(' ').forEach((n, i) => { GLYPHS[n] = cs[i]; }); };
  for (const r of ['AZ', 'az']) for (let c = r.charCodeAt(0); c <= r.charCodeAt(1); c++) GLYPHS[String.fromCharCode(c)] = String.fromCharCode(c);
  names('exclam quotedbl numbersign dollar percent ampersand quotesingle parenleft parenright asterisk plus comma hyphen period slash zero one two three four five six seven eight nine colon semicolon less equal greater question at bracketleft backslash bracketright asciicircum underscore grave braceleft bar braceright asciitilde',
    '!"#$%&\'()*+,-./0123456789:;<=>?@[\\]^_`{|}~');
  names('exclamdown cent sterling currency yen brokenbar section dieresis copyright ordfeminine guillemotleft logicalnot registered macron degree plusminus twosuperior threesuperior acute mu paragraph periodcentered cedilla onesuperior ordmasculine guillemotright onequarter onehalf threequarters questiondown Agrave Aacute Acircumflex Atilde Adieresis Aring AE Ccedilla Egrave Eacute Ecircumflex Edieresis Igrave Iacute Icircumflex Idieresis Eth Ntilde Ograve Oacute Ocircumflex Otilde Odieresis multiply Oslash Ugrave Uacute Ucircumflex Udieresis Yacute Thorn germandbls agrave aacute acircumflex atilde adieresis aring ae ccedilla egrave eacute ecircumflex edieresis igrave iacute icircumflex idieresis eth ntilde ograve oacute ocircumflex otilde odieresis divide oslash ugrave uacute ucircumflex udieresis yacute thorn ydieresis',
    '¡¢£¤¥¦§¨©ª«¬®¯°±²³´µ¶·¸¹º»¼½¾¿ÀÁÂÃÄÅÆÇÈÉÊËÌÍÎÏÐÑÒÓÔÕÖ×ØÙÚÛÜÝÞßàáâãäåæçèéêëìíîïðñòóôõö÷øùúûüýþÿ');
  names('Euro quotesinglbase florin quotedblbase ellipsis dagger daggerdbl circumflex perthousand Scaron guilsinglleft OE Zcaron quoteleft quoteright quotedblleft quotedblright bullet endash emdash tilde trademark scaron guilsinglright oe zcaron Ydieresis fi fl ff ffi ffl Lslash lslash dotlessi fraction minus nbspace sfthyphen middot breve dotaccent ring hungarumlaut ogonek caron',
    '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸﬁﬂﬀﬃﬄŁłı⁄−\u00a0\u00ad·˘˙˚˝˛ˇ');
  GLYPHS.space = ' ';
  const LIGA = { 'ﬁ': 'fi', 'ﬂ': 'fl', 'ﬀ': 'ff', 'ﬃ': 'ffi', 'ﬄ': 'ffl', '\u00a0': ' ' };
  const plain = (s) => s.replace(/[ﬁﬂﬀﬃﬄ\u00a0]/g, (c) => LIGA[c]);

  function glyphToUnicode(name) {
    if (GLYPHS[name]) return GLYPHS[name];
    const base = name.split('.')[0];
    if (GLYPHS[base]) return GLYPHS[base];
    let m = /^uni((?:[0-9A-F]{4})+)$/.exec(base);
    if (m) return m[1].match(/.{4}/g).map((h) => String.fromCharCode(parseInt(h, 16))).join('');
    m = /^u([0-9A-F]{4,6})$/.exec(base);
    if (m) { const cp = parseInt(m[1], 16); return cp <= 0x10ffff ? String.fromCodePoint(cp) : ''; }
    if (base.includes('_')) { const p = base.split('_').map((x) => GLYPHS[x] || ''); return p.every(Boolean) ? p.join('') : ''; }
    return '';
  }

  // =======================================================================
  // CONTENT STREAM PARSER
  // =======================================================================
  const WS = new Set([0, 9, 10, 12, 13, 32]);
  const DELIM = new Set([...'()<>[]{}/%'].map((c) => c.charCodeAt(0)));
  const latin = (b, s = 0, e = b.length) => { let r = ''; for (let i = s; i < e; i += 8192) r += String.fromCharCode.apply(null, b.subarray(i, Math.min(e, i + 8192))); return r; };
  const toBytes = (s) => { const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return b; };
  const hexOf = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

  function parseContent(b) {
    let p = 0;
    const EOF = {};
    const skip = () => {
      for (;;) {
        while (p < b.length && WS.has(b[p])) p++;
        if (b[p] !== 0x25) return;
        while (p < b.length && b[p] !== 10 && b[p] !== 13) p++;
      }
    };
    const word = () => { const s = p; while (p < b.length && !WS.has(b[p]) && !DELIM.has(b[p])) p++; return latin(b, s, p); };
    const value = () => {
      skip();
      if (p >= b.length) return EOF;
      const c = b[p];
      if (c === 0x2f) { // name
        p++;
        const raw = word();
        return { name: raw.replace(/#([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), raw };
      }
      if (c === 0x28) { // (string)
        const out = [];
        let depth = 1;
        p++;
        while (p < b.length) {
          let x = b[p++];
          if (x === 0x28) depth++;
          else if (x === 0x29) { if (--depth === 0) break; }
          else if (x === 13) { if (b[p] === 10) p++; x = 10; }
          else if (x === 0x5c) {
            x = b[p++];
            const esc = { 0x6e: 10, 0x72: 13, 0x74: 9, 0x62: 8, 0x66: 12 }[x];
            if (esc !== undefined) x = esc;
            else if (x === 13) { if (b[p] === 10) p++; continue; }
            else if (x === 10) continue;
            else if (x >= 0x30 && x <= 0x37) {
              let v = x - 0x30;
              for (let k = 0; k < 2 && b[p] >= 0x30 && b[p] <= 0x37; k++) v = v * 8 + b[p++] - 0x30;
              x = v & 255;
            }
          }
          out.push(x);
        }
        return { str: Uint8Array.from(out) };
      }
      if (c === 0x3c && b[p + 1] === 0x3c) { // dictionary, with the place of each entry
        p += 2;
        const dict = [];
        for (;;) {
          skip();
          if (p >= b.length) return EOF;
          if (b[p] === 0x3e) { p += 2; return { dict }; }
          const start = p;
          const key = value();
          const val = value();
          if (key === EOF || val === EOF) return EOF;
          dict.push({ key: key.name, val, start, end: p });
        }
      }
      if (c === 0x3c) { // <hex>
        p++;
        let h = '';
        while (p < b.length && b[p] !== 0x3e) { const ch = String.fromCharCode(b[p++]); if (/[0-9a-f]/i.test(ch)) h += ch; }
        p++;
        if (h.length % 2) h += '0';
        return { str: Uint8Array.from(h.match(/../g) || [], (x) => parseInt(x, 16)) };
      }
      if (c === 0x5b) { // [array]
        p++;
        const arr = [];
        for (;;) {
          skip();
          if (p >= b.length) return EOF;
          if (b[p] === 0x5d) { p++; return arr; }
          const v = value();
          if (v === EOF) return EOF;
          arr.push(v);
        }
      }
      if (DELIM.has(c)) { p++; return { junk: true }; }
      const w = word();
      return /^[+-]*\d*\.?\d*(-\d*)?$/.test(w) && /\d/.test(w) ? parseFloat(w.replace(/^[+-]*(?=[+-])/, '')) || 0 : { op: w };
    };

    const ops = [];
    let args = [], start = -1;
    for (;;) {
      skip();
      const at = p;
      const v = value();
      if (v === EOF) return ops;
      if (start < 0) start = at;
      if (!v.op) { args.push(v); continue; }
      if (v.op === 'BI') {
        // Inline image: its raw data ends at an EI followed by ordinary text.
        while (p < b.length && !(b[p] === 0x49 && b[p + 1] === 0x44 && WS.has(b[p - 1]) && WS.has(b[p + 2]))) p++;
        p += 3;
        for (; p < b.length; p++) {
          if (b[p] !== 0x45 || b[p + 1] !== 0x49 || !WS.has(b[p - 1]) || (p + 2 < b.length && !WS.has(b[p + 2]))) continue;
          if (b.subarray(p + 2, p + 14).every((x) => WS.has(x) ? x !== 0 : x > 32 && x < 127)) break;
        }
        p += 2;
      }
      ops.push({ op: v.op, args, start, end: p });
      args = [];
      start = -1;
    }
  }

  // =======================================================================
  // FONTS
  // =======================================================================
  const STD_WIDTHS = {}; // standard font -> char -> width (1/1000)
  async function prepare() {
    if (STD_WIDTHS.Helvetica) return;
    const L = LIB();
    const doc = await L.PDFDocument.create();
    const all = {};
    for (const name of Object.values(L.StandardFonts)) {
      if (/Symbol|Zapf/.test(name)) continue;
      const f = await doc.embedFont(name);
      all[name] = {};
      for (const c of WIN) if (c) { try { all[name][c] = f.widthOfTextAtSize(c, 1000); } catch {} }
    }
    Object.assign(STD_WIDTHS, all);
  }

  // Closest of the 12 standard text fonts.
  function standardFontFor(name, flags = 0) {
    const n = name.replace(/^[A-Z]{6}\+/, '');
    const bold = /bold|black|heavy|demi|semibd|\bbd/i.test(n) || (flags & 0x40000) !== 0;
    const italic = /ital|obli/i.test(n) || (flags & 64) !== 0;
    if (/cour|mono|consol|typewriter|cmtt/i.test(n) || flags & 1) return `Courier${bold || italic ? '-' : ''}${bold ? 'Bold' : ''}${italic ? 'Oblique' : ''}`;
    const sans = /arial|helvet|sans|calibri|verdana|tahoma|segoe|roboto|inter|open|lato/i.test(n);
    if (!sans && (/times|serif|roman|georgia|garamond|cambria|book|palat|minion|cmr|cmb|cmti/i.test(n) || flags & 2)) return `Times-${bold ? 'Bold' : ''}${italic ? 'Italic' : ''}${bold || italic ? '' : 'Roman'}`;
    return `Helvetica${bold || italic ? '-' : ''}${bold ? 'Bold' : ''}${italic ? 'Oblique' : ''}`;
  }

  const streamBytes = (st) => LIB().decodePDFRawStream(st).decode();

  function parseToUnicode(bytes) {
    const map = new Map();
    const txt = latin(bytes).replace(/%[^\r\n]*/g, '');
    const uni = (h) => {
      const x = h.replace(/\s/g, '');
      if (x.length <= 2) return String.fromCharCode(parseInt(x, 16) || 0);
      return (x.match(/.{4}/g) || []).map((q) => String.fromCharCode(parseInt(q, 16))).join('');
    };
    const code = (h) => parseInt(h.replace(/\s/g, ''), 16);
    for (const m of txt.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
      for (const q of m[1].matchAll(/<([^>]*)>\s*<([^>]*)>/g)) map.set(code(q[1]), uni(q[2]));
    }
    for (const m of txt.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
      for (const q of m[1].matchAll(/<([^>]*)>\s*<([^>]*)>\s*(?:<([^>]*)>|\[([^\]]*)\])/g)) {
        const a = code(q[1]), z = Math.min(code(q[2]), a + 65535);
        if (q[4] !== undefined) {
          [...q[4].matchAll(/<([^>]*)>/g)].forEach((h, i) => { if (a + i <= z) map.set(a + i, uni(h[1])); });
        } else {
          const u = uni(q[3]);
          const last = u.charCodeAt(u.length - 1);
          for (let c = a; c <= z; c++) map.set(c, u.slice(0, -1) + String.fromCharCode(last + c - a));
        }
      }
    }
    return map;
  }

  // Which glyphs of an embedded TrueType font really have an outline.
  function trueTypeInfo(b) {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const t = {};
    for (let i = 0; i < v.getUint16(4); i++) t[latin(b, 12 + i * 16, 16 + i * 16)] = v.getUint32(12 + i * 16 + 8);
    if (!t.loca || !t.head || !t.maxp) return null;
    const long = v.getInt16(t.head + 50) === 1;
    const count = v.getUint16(t.maxp + 4);
    const at = (g) => (long ? v.getUint32(t.loca + g * 4) : v.getUint16(t.loca + g * 2));
    const subs = [];
    if (t.cmap) {
      for (let i = 0; i < v.getUint16(t.cmap + 2); i++) {
        subs.push({ id: `${v.getUint16(t.cmap + 4 + i * 8)},${v.getUint16(t.cmap + 6 + i * 8)}`, o: t.cmap + v.getUint32(t.cmap + 8 + i * 8) });
      }
    }
    const lookup = (id, c) => {
      const s = subs.find((x) => x.id === id);
      if (!s) return 0;
      const o = s.o, fmt = v.getUint16(o);
      if (fmt === 0) return c < 256 ? b[o + 6 + c] : 0;
      if (fmt === 6) { const f = v.getUint16(o + 6); return c >= f && c < f + v.getUint16(o + 8) ? v.getUint16(o + 10 + (c - f) * 2) : 0; }
      if (fmt === 4) {
        const n = v.getUint16(o + 6);
        for (let i = 0; i < n; i += 2) {
          if (c > v.getUint16(o + 14 + i)) continue;
          const st = v.getUint16(o + 16 + n + i);
          if (c < st) return 0;
          const d = v.getUint16(o + 16 + 2 * n + i), ro = v.getUint16(o + 16 + 3 * n + i);
          if (!ro) return (c + d) & 65535;
          const g = v.getUint16(o + 16 + 3 * n + i + ro + (c - st) * 2);
          return g ? (g + d) & 65535 : 0;
        }
      }
      if (fmt === 12) {
        for (let i = 0; i < v.getUint32(o + 12); i++) {
          const q = o + 16 + i * 12;
          if (c >= v.getUint32(q) && c <= v.getUint32(q + 4)) return v.getUint32(q + 8) + c - v.getUint32(q);
        }
      }
      return 0;
    };
    return { drawn: (g) => { try { return g > 0 && g < count && at(g + 1) > at(g); } catch { return false; } }, lookup };
  }

  const num = (o, d = 0) => (o instanceof LIB().PDFNumber ? o.asNumber() : d);
  const nameOf = (o) => (o instanceof LIB().PDFName ? o.decodeText() : '');

  function loadFont(dict) {
    const L = LIB();
    const get = (d, k) => d.lookup(N(k));
    const sub = nameOf(get(dict, 'Subtype'));
    const f = { used: new Set(), ok: true, wide: false, unit: 0.001, name: nameOf(get(dict, 'BaseFont')) };
    const tu = get(dict, 'ToUnicode');
    let uni = null;
    if (tu instanceof L.PDFRawStream) { try { uni = parseToUnicode(streamBytes(tu)); } catch {} }
    let desc = get(dict, 'FontDescriptor');
    let tt = null, gidOf = null;

    if (sub === 'Type0') {
      const d = get(dict, 'DescendantFonts')?.lookup(0);
      // Other CMaps (CJK, vertical) are left alone.
      if (nameOf(get(dict, 'Encoding')) !== 'Identity-H' || !(d instanceof L.PDFDict)) return { ...f, ok: false };
      f.wide = true;
      desc = get(d, 'FontDescriptor');
      const dw = num(get(d, 'DW'), 1000), w = get(d, 'W'), widths = new Map();
      for (let i = 0; w instanceof L.PDFArray && i < w.size();) {
        const a = num(w.lookup(i)), n = w.lookup(i + 1);
        if (n instanceof L.PDFArray) { for (let k = 0; k < n.size(); k++) widths.set(a + k, num(n.lookup(k))); i += 2; }
        else { for (let c = a; c <= Math.min(num(n), a + 65535); c++) widths.set(c, num(w.lookup(i + 2))); i += 3; }
      }
      f.width = (c) => widths.get(c) ?? dw;
      f.unicode = (c) => uni?.get(c) || '\ufffd';
      const map = get(d, 'CIDToGIDMap');
      if (map instanceof L.PDFRawStream) { const m = streamBytes(map); gidOf = (c) => ((m[c * 2] || 0) << 8) | (m[c * 2 + 1] || 0); }
      else gidOf = (c) => c;
    } else {
      const enc = get(dict, 'Encoding');
      const baseName = nameOf(enc instanceof L.PDFDict ? get(enc, 'BaseEncoding') : enc);
      const embedded = desc instanceof L.PDFDict && ['FontFile', 'FontFile2', 'FontFile3'].some((k) => desc.has(N(k)));
      const flags = desc instanceof L.PDFDict ? num(get(desc, 'Flags')) : 0;
      const symbolic = (flags & 4) !== 0;
      const known = !embedded && /symbol|zapf|wingding|dingbat/i.test(f.name) ? null : { WinAnsiEncoding: WIN, MacRomanEncoding: MAC }[baseName] || (embedded && symbolic && !enc ? null : STD);
      const codes = known ? [...known] : Array(256).fill('');
      if (enc instanceof L.PDFDict) {
        const diff = get(enc, 'Differences');
        for (let i = 0, c = 0; diff instanceof L.PDFArray && i < diff.size(); i++) {
          const x = diff.lookup(i);
          if (x instanceof L.PDFNumber) c = x.asNumber(); else codes[c++] = glyphToUnicode(nameOf(x));
        }
      }
      f.unicode = (c) => uni?.get(c) || codes[c] || '\ufffd';
      const ws = get(dict, 'Widths'), first = num(get(dict, 'FirstChar'));
      if (ws instanceof L.PDFArray) {
        const missing = desc instanceof L.PDFDict ? num(get(desc, 'MissingWidth')) : 0;
        f.width = (c) => (c >= first && c < first + ws.size() ? num(ws.lookup(c - first)) : missing);
      } else {
        if (!known) return { ...f, ok: false };
        const m = STD_WIDTHS[standardFontFor(f.name)];
        f.width = (c) => m[codes[c]] ?? 0;
      }
      if (sub === 'Type3') {
        const fm = get(dict, 'FontMatrix');
        f.unit = fm instanceof L.PDFArray ? Math.abs(num(fm.lookup(0), 0.001)) : 0.001;
        f.type3 = true;
      }
      gidOf = (c) => (symbolic
        ? tt.lookup('3,0', 0xf000 + c) || tt.lookup('3,0', c) || tt.lookup('1,0', c)
        : tt.lookup('3,1', (codes[c] || '').codePointAt(0) || 0));
    }

    const flags = desc instanceof L.PDFDict ? num(get(desc, 'Flags')) : 0;
    f.standard = standardFontFor(f.name, flags);
    f.embedded = f.type3 || (desc instanceof L.PDFDict && ['FontFile', 'FontFile2', 'FontFile3'].some((k) => desc.has(N(k))));
    const file = desc instanceof L.PDFDict && get(desc, 'FontFile2');
    let reverse = null;
    // Code of a character this font can really draw, or -1.
    f.codeFor = (ch) => {
      if (!reverse) {
        reverse = new Map();
        const add = (c) => { const u = f.unicode(c); if (u && u !== '\ufffd') { if (!reverse.has(u)) reverse.set(u, []); reverse.get(u).push(c); } };
        if (f.wide) { if (uni) for (const c of uni.keys()) add(c); } else for (let c = 0; c < 256; c++) add(c);
        if (file instanceof L.PDFRawStream) { try { tt = trueTypeInfo(streamBytes(file)); } catch { tt = null; } }
      }
      const list = reverse.get(ch) || [];
      if (!f.embedded) return list[0] ?? -1;
      const seen = list.find((c) => f.used.has(c));
      if (seen !== undefined) return seen;
      // A subset font declares letters whose drawing was left out.
      const has = (c) => { try { return ch !== ' ' && tt.drawn(gidOf(c)); } catch { return false; } };
      return (tt && list.find((c) => f.width(c) > 0 && has(c))) ?? -1;
    };
    return f;
  }

  // =======================================================================
  // INTERPRETER: every glyph with its place on the page
  // =======================================================================
  const mul = (a, b) => [ // a applied first
    a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2],
    a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]
  ];
  const at = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  const ID = [1, 0, 0, 1, 0, 0];

  function pageContentBytes(page) {
    const L = LIB();
    const c = page.node.Contents();
    const list = c instanceof L.PDFArray ? Array.from({ length: c.size() }, (_, i) => c.lookup(i)) : [c].filter(Boolean);
    const parts = list.map((st) => {
      if (st instanceof L.PDFRawStream) return streamBytes(st);
      if (st instanceof L.PDFContentStream) return st.getUnencodedContents();
      throw new Error('contenu de page illisible');
    });
    const out = new Uint8Array(parts.reduce((a, b) => a + b.length + 1, 0));
    let o = 0;
    for (const b of parts) { out.set(b, o); o += b.length; out[o++] = 10; }
    return out;
  }

  const fontCaches = new WeakMap(); // document -> font dictionary -> font

  function walkPage(doc, page) {
    const L = LIB();
    if (!fontCaches.has(doc)) fontCaches.set(doc, new Map());
    const fonts = fontCaches.get(doc);
    const fontOf = (res, name) => {
      const list = res?.lookup(N('Font'));
      const d = list instanceof L.PDFDict ? list.lookup(N(name)) : null;
      return d instanceof L.PDFDict ? fontFromDict(d) : null;
    };
    const fontFromDict = (d) => {
      if (!fonts.has(d)) { let f; try { f = loadFont(d); } catch { f = { ok: false, used: new Set() }; } fonts.set(d, f); }
      return fonts.get(d);
    };
    const glyphs = [], nodes = [];

    const run = (node, st0, depth) => {
      nodes.push(node);
      let st = { ...st0 };
      const stack = [];
      let tm = ID, tlm = ID, box = null, clipNext = false;
      const marks = [];
      const point = (x, y) => {
        const [a, b] = at(st.ctm, x, y);
        box = box ? [Math.min(box[0], a), Math.min(box[1], b), Math.max(box[2], a), Math.max(box[3], b)] : [a, b, a, b];
      };
      const nextLine = (x, y) => { tlm = mul([1, 0, 0, 1, x, y], tlm); tm = tlm; };

      const show = (op, parts) => {
        const f = st.font;
        const M = mul(tm, st.ctm);
        const rec = { st, M, glyphs: [], marks: [...node.marks, ...marks], node, op };
        op.show = rec;
        let x = 0;
        if (f?.ok && st.size) {
          const U = [M[0], M[1]], V = [M[2], M[3]];
          const ul = Math.hypot(...U), vl = Math.hypot(...V);
          const dir = [U[0] / ul, U[1] / ul];
          for (const part of parts) {
            if (typeof part === 'number') { x -= (part / 1000) * st.size * st.th; continue; }
            if (!part.str) continue;
            const step = f.wide ? 2 : 1;
            for (let i = 0; i + step <= part.str.length; i += step) {
              const code = f.wide ? (part.str[i] << 8) | part.str[i + 1] : part.str[i];
              const w = f.width(code) * f.unit * st.size * st.th;
              const full = w + (st.tc + (!f.wide && code === 32 ? st.tw : 0)) * st.th;
              const [px, py] = at(M, x, st.ts);
              f.used.add(code);
              const g = {
                rec, code, hex: hexOf(part.str.subarray(i, i + step)), u: plain(f.unicode(code)),
                x: px, y: py, dir, em: vl * Math.abs(st.size), a: px * dir[0] + py * dir[1], q: py * dir[0] - px * dir[1],
                adv: w * ul, full: full * ul, tr: st.tr
              };
              rec.glyphs.push(g);
              if (ul > 0 && vl > 0) glyphs.push(g);
              x += full;
            }
          }
        } else rec.lost = true;
        rec.end = x;
        tm = mul([1, 0, 0, 1, x, 0], tm);
      };

      node.ops.forEach((op, idx) => {
        const a = op.args;
        const n = (i) => (typeof a[i] === 'number' ? a[i] : 0);
        op.idx = idx;
        switch (op.op) {
          case 'q': stack.push(st); st = { ...st }; break;
          case 'Q': if (stack.length) st = stack.pop(); break;
          case 'cm': st = { ...st, ctm: mul([n(0), n(1), n(2), n(3), n(4), n(5)], st.ctm) }; break;
          case 'BT': tm = tlm = ID; break;
          case 'Tf': st = { ...st, font: fontOf(node.res, a[0]?.name || ''), fontRaw: a[0]?.raw || '', size: n(1) }; break;
          case 'Tc': st = { ...st, tc: n(0) }; break;
          case 'Tw': st = { ...st, tw: n(0) }; break;
          case 'Tz': st = { ...st, th: n(0) / 100 }; break;
          case 'TL': st = { ...st, tl: n(0) }; break;
          case 'Ts': st = { ...st, ts: n(0) }; break;
          case 'Tr': st = { ...st, tr: n(0) }; break;
          case 'Td': nextLine(n(0), n(1)); break;
          case 'TD': st = { ...st, tl: -n(1) }; nextLine(n(0), n(1)); break;
          case 'Tm': tlm = tm = [n(0), n(1), n(2), n(3), n(4), n(5)]; break;
          case 'T*': nextLine(0, -st.tl); break;
          case 'Tj': show(op, [a[0] || {}]); break;
          case 'TJ': show(op, Array.isArray(a[0]) ? a[0] : []); break;
          case '\'': nextLine(0, -st.tl); show(op, [a[0] || {}]); break;
          case '"': st = { ...st, tw: n(0), tc: n(1) }; nextLine(0, -st.tl); show(op, [a[2] || {}]); break;
          case 'gs': {
            const list = node.res?.lookup(N('ExtGState'));
            const d = list instanceof L.PDFDict ? list.lookup(N(a[0]?.name || '')) : null;
            const f = d instanceof L.PDFDict ? d.lookup(N('Font')) : null;
            if (f instanceof L.PDFArray && f.lookup(0) instanceof L.PDFDict) st = { ...st, font: fontFromDict(f.lookup(0)), fontRaw: '', size: num(f.lookup(1)) };
            break;
          }
          case 'g': case 'rg': case 'k':
            st = { ...st, fill: { raw: latin(node.bytes, op.start, op.end), rgb: a.every((v) => typeof v === 'number') ? toRgb(op.op, a) : null } };
            break;
          case 'cs': st = { ...st, fill: { raw: latin(node.bytes, op.start, op.end), cs: latin(node.bytes, op.start, op.end), node } }; break;
          case 'sc': case 'scn': {
            const cs = st.fill.cs || '';
            st = { ...st, fill: { raw: `${cs} ${latin(node.bytes, op.start, op.end)}`, cs, node, rgb: cs ? null : st.fill.rgb } };
            break;
          }
          case 'BMC': marks.push(null); break;
          case 'BDC': marks.push({ node, op }); break;
          case 'EMC': marks.pop(); break;
          case 're': point(n(0), n(1)); point(n(0) + n(2), n(1)); point(n(0), n(1) + n(3)); point(n(0) + n(2), n(1) + n(3)); break;
          case 'm': case 'l': point(n(0), n(1)); break;
          case 'c': point(n(0), n(1)); point(n(2), n(3)); point(n(4), n(5)); break;
          case 'v': case 'y': point(n(0), n(1)); point(n(2), n(3)); break;
          case 'W': case 'W*': clipNext = true; break;
          case 'n': case 'f': case 'F': case 'f*': case 'S': case 's': case 'B': case 'B*': case 'b': case 'b*':
            if (clipNext && box) {
              const c = st.clip;
              st = { ...st, clip: c ? [Math.max(c[0], box[0]), Math.max(c[1], box[1]), Math.min(c[2], box[2]), Math.min(c[3], box[3])] : box };
            }
            box = null;
            clipNext = false;
            break;
          case 'Do': {
            const list = node.res?.lookup(N('XObject'));
            const key = N(a[0]?.name || '');
            const x = list instanceof L.PDFDict ? list.lookup(key) : null;
            if (!(x instanceof L.PDFRawStream) || x.dict.lookup(N('Subtype')) !== N('Form') || depth > 8) break;
            const m = x.dict.lookup(N('Matrix'));
            const own = x.dict.lookup(N('Resources'));
            const bytes = streamBytes(x);
            run({
              page, parent: node, at: op, ref: list.get(key), stream: x, bytes, ops: parseContent(bytes),
              res: own instanceof L.PDFDict ? own : node.res, marks: [...node.marks, ...marks]
            }, { ...st, ctm: m instanceof L.PDFArray ? mul(Array.from({ length: 6 }, (_, i) => num(m.lookup(i))), st.ctm) : st.ctm }, depth + 1);
            break;
          }
          default:
        }
      });
    };
    const bytes = pageContentBytes(page);
    run({ page, bytes, ops: parseContent(bytes), res: page.node.Resources(), marks: [] },
      { ctm: ID, font: null, fontRaw: '', size: 0, tc: 0, tw: 0, th: 1, tl: 0, ts: 0, tr: 0, fill: { raw: '0 g', rgb: [0, 0, 0] }, clip: null }, 0);
    return { glyphs, nodes };
  }

  function toRgb(op, a) {
    if (op === 'g') return [a[0], a[0], a[0]];
    if (op === 'rg') return a.slice(0, 3);
    return [0, 1, 2].map((i) => (1 - Math.min(1, a[i])) * (1 - Math.min(1, a[3])));
  }

  // =======================================================================
  // LINES
  // =======================================================================
  const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/;

  function analyzePage(doc, page) {
    const { glyphs, nodes } = walkPage(doc, page);
    const rows = new Map(); // one entry per baseline; neighbours are tried for rounding
    const lines = [];
    for (const g of glyphs) {
      const ang = Math.round(Math.atan2(g.dir[1], g.dir[0]) * 100);
      const slot = Math.round(g.q / 2);
      let row = null;
      for (const d of [0, -1, 1, -2, 2]) {
        const r = rows.get(`${ang}:${slot + d}:${g.tr === 3}`);
        if (r && Math.abs(r.q - g.q) <= 0.22 * Math.min(r.em, g.em)) { row = r; break; }
      }
      if (!row) {
        row = { q: g.q, em: g.em, list: [] };
        let key = `${ang}:${slot}:${g.tr === 3}`;
        while (rows.has(key)) key += '+';
        rows.set(key, row);
      }
      row.list.push(g);
    }
    for (const { list } of rows.values()) {
      list.forEach((g, i) => { g.order = i; });
      list.sort((a, b) => a.a - b.a || a.order - b.order);
      let line = null, end = 0;
      for (const g of list) {
        // The same letter drawn again on itself (false bold, shadow).
        const twin = line && line.units.slice(-3).find((x) => x.g && x.g.u === g.u && g.u.trim() && Math.abs(x.g.a - g.a) < 0.12 * g.em);
        if (twin) { twin.twins.push(g); continue; }
        const gap = line ? g.a - end : 0;
        if (!line || gap > 1.1 * g.em || gap < -0.7 * g.em) {
          line = { units: [], q: g.q };
          lines.push(line);
        } else if (gap > 0.18 * g.em && !/\s$/.test(line.units[line.units.length - 1].text) && !/^\s/.test(g.u)) {
          line.units.push({ g: null, text: ' ', a0: end, a1: g.a, twins: [] });
        }
        line.units.push({ g, text: g.u, a0: g.a, a1: g.a + g.full, twins: [] });
        end = g.a + g.full;
      }
    }
    const out = lines.filter((l) => l.units.some((u) => u.text.trim())).map((l) => {
      const real = l.units.filter((u) => u.g);
      const g = (real.find((u) => u.text.trim()) || real[0]).g;
      const text = l.units.map((u) => u.text).join('');
      const last = real[real.length - 1].g;
      let reason = '';
      if (real.some((u) => u.g.tr === 3)) reason = 'texte invisible posé sur une image (scan reconnu)';
      else if (real.some((u) => u.g.tr >= 4)) reason = 'texte utilisé comme découpe';
      else if (RTL.test(text)) reason = 'écriture de droite à gauche';
      else if (!text.replace(/[\s\ufffd]/g, '')) reason = 'police sans correspondance avec des lettres';
      else if (real.some((u) => !u.g.rec.st.fontRaw || u.g.rec.lost)) reason = 'police non reconnue';
      return {
        ...l, text, reason, editable: !reason, dir: g.dir, em: Math.max(...real.map((u) => u.g.em)),
        a0: real[0].g.a, a1: last.a + last.adv, size: g.em, rgb: g.rec.st.fill.rgb || null, font: g.rec.st.font
      };
    });
    return { lines: out, nodes };
  }

  // Corners of a line in page points: start and end, bottom then top.
  function lineQuad(l, pad = 0) {
    const pt = (a, q) => ({ x: a * l.dir[0] - q * l.dir[1], y: a * l.dir[1] + q * l.dir[0] });
    return [pt(l.a0 - pad, l.q - 0.27 * l.em - pad), pt(l.a1 + pad, l.q - 0.27 * l.em - pad), pt(l.a1 + pad, l.q + 0.92 * l.em + pad), pt(l.a0 - pad, l.q + 0.92 * l.em + pad)];
  }

  function hitLine(lines, x, y, pad = 3) {
    let best = -1, bestD = Infinity;
    lines.forEach((l, i) => {
      const a = x * l.dir[0] + y * l.dir[1], q = y * l.dir[0] - x * l.dir[1];
      const da = Math.max(l.a0 - a, 0, a - l.a1), dq = Math.max(l.q - 0.27 * l.em - q, 0, q - l.q - 0.92 * l.em);
      const d = Math.hypot(da, dq) + Math.abs(q - l.q - 0.3 * l.em) * 0.001;
      if (da <= pad && dq <= pad && d < bestD) { best = i; bestD = d; }
    });
    return best;
  }

  // =======================================================================
  // EDITING
  // =======================================================================
  const fmt = (v) => { const s = (Math.abs(v) < 5e-5 ? 0 : v).toFixed(4); return s.replace(/\.?0+$/, ''); };

  // Characters -> [{ hex, w }] in the font of the page; null when one is missing.
  function encodeOwn(font, chars) {
    const out = [];
    for (const ch of chars) {
      const c = font.codeFor(ch);
      if (c >= 0) out.push({ hex: c.toString(16).padStart(font.wide ? 4 : 2, '0'), w: font.width(c) * font.unit, space: !font.wide && c === 32 });
      else if (ch === ' ') out.push({ hex: '', w: 0.26 }); // many subsets have no space: leave a gap
      else return null;
    }
    return out;
  }
  function encodeStandard(std, chars) {
    const out = [];
    for (const ch of chars) {
      const c = WIN.indexOf(ch);
      if (c < 0 || STD_WIDTHS[std][ch] === undefined) return null;
      out.push({ hex: c.toString(16).padStart(2, '0'), w: STD_WIDTHS[std][ch] / 1000, space: c === 32 });
    }
    return out;
  }

  class CannotEdit extends Error {}

  /**
   * edit: { line, old, text?, size?, color?: [r,g,b], dx?, dy? } ; text '' deletes the line.
   * dx / dy are page points. Returns { fallback, overflow }.
   */
  function applyEdit(doc, pageIndex, edit) {
    const L = LIB();
    const page = doc.getPage(pageIndex);
    const { lines, nodes } = analyzePage(doc, page);
    const line = lines[edit.line];
    if (!line || line.text !== edit.old) throw new CannotEdit('le texte a changé entre-temps');
    if (!line.editable) throw new CannotEdit(line.reason);
    const units = line.units;
    const text = edit.text === undefined ? line.text : edit.text.replace(/[\r\n\t]+/g, ' ').normalize('NFC');
    const k = edit.size ? edit.size / line.size : 1;
    if (!(k > 0.02 && k < 60)) throw new CannotEdit('taille refusée');
    const dx = edit.dx || 0, dy = edit.dy || 0;

    // ---- what changes: units [i, j) are replaced by `mid`
    let i = 0, j = units.length, from = 0, to = text.length;
    if (text) {
      while (i < j && text.startsWith(units[i].text, from) && from + units[i].text.length <= to) from += units[i++].text.length;
      while (j > i && units[j - 1].text.length <= to - from && text.slice(from, to).endsWith(units[j - 1].text)) to -= units[--j].text.length;
    }
    let mid = text.slice(from, to);
    const styleUnit = () => units.slice(i, j).find((u) => u.g) || units.slice(0, i).reverse().find((u) => u.g) || units.slice(i).find((u) => u.g);
    let ref = styleUnit();
    let codes = [], std = '';
    if (mid) {
      if (mid.includes('\ufffd')) throw new CannotEdit('caractère illisible dans ce texte');
      const own = () => encodeOwn(ref.g.rec.st.font, mid);
      codes = edit.std ? null : edit.own || own();
      if (!codes && !edit.std && ref.g.rec.st.font.embedded) {
        // The letter may be used elsewhere in the document with this font.
        const end = Date.now() + 700;
        for (let p = 0; p < doc.getPageCount() && !codes && Date.now() < end; p++) {
          if (p !== pageIndex) { try { walkPage(doc, doc.getPage(p)); codes = own(); } catch {} }
        }
      }
      if (codes) edit.own = codes; // same choice when the edit is applied again
      if (!codes) {
        // One word, one font: replace the whole word.
        while (i > 0 && !/\s/.test(units[i - 1].text) && units[i - 1].text !== '\ufffd' && !/^\s/.test(mid)) mid = units[--i].text + mid;
        while (j < units.length && !/\s/.test(units[j].text) && units[j].text !== '\ufffd' && !/\s$/.test(mid)) mid += units[j++].text;
        ref = styleUnit();
        std = ref.g.rec.st.font.standard;
        codes = encodeStandard(std, mid);
        if (!codes) throw new CannotEdit('la police du document et les polices standard n’ont pas certains de ces caractères');
        if (ref.g.rec.st.font.type3) throw new CannotEdit('police dessinée, sans équivalent standard');
        edit.std = true;
      }
    }

    // ---- new positions, along the line, in page points
    const st = ref.g.rec.st;
    const ul = Math.hypot(ref.g.rec.M[0], ref.g.rec.M[1]);
    const advance = (c, size) => (c.w * size + st.tc + (c.space ? st.tw : 0)) * st.th;
    const wNew = codes.reduce((s, c) => s + advance(c, st.size), 0) * ul;
    const start = i < units.length ? units[i].a0 : units[units.length - 1].a1;
    const delta = wNew - (j > i ? units[j - 1].a1 - units[i].a0 : 0);
    const place = (a) => line.a0 + (a - line.a0) * k;

    const plan = new Map(); // glyph -> null (removed) or new position
    units.forEach((u, n) => {
      if (!u.g) return;
      for (const g of [u.g, ...u.twins]) plan.set(g, n >= i && n < j ? null : place(g.a + (n >= j ? delta : 0)));
    });
    const same = k === 1 && !edit.color && !dx && !dy;
    const touched = new Set();
    for (const [g, a] of plan) if (a === null || !same || Math.abs(a - g.a) > 1e-6) touched.add(g.rec);
    if (codes.length) touched.add(ref.g.rec);
    if (!touched.size) return { fallback: false, overflow: false, unchanged: true };

    for (const rec of touched) {
      const f = rec.st.fill;
      if (edit.color && f.cs && f.node !== rec.node) throw new CannotEdit('couleur héritée impossible à changer');
      if (!rec.st.fontRaw || rec.lost) throw new CannotEdit('police non reconnue');
    }

    // ---- write the show operators again
    const splices = new Map(); // node -> [{ start, end, text }]
    const cut = (node, s, e, t) => { if (!splices.has(node)) splices.set(node, []); if (!splices.get(node).some((x) => x.start === s)) splices.get(node).push({ start: s, end: e, text: t }); };
    const needFont = new Map(); // node -> resource name
    const freeName = (node, kind, base) => {
      const d = node.res?.lookup(N(kind));
      let n = 1;
      while (d instanceof L.PDFDict && d.has(N(base + n))) n++;
      return base + n;
    };

    for (const rec of touched) {
      const { st: S, M, node, op } = rec;
      const u = Math.hypot(M[0], M[1]);
      const det = M[0] * M[3] - M[1] * M[2];
      const shiftX = det ? (dx * M[3] - dy * M[2]) / det : 0; // page move -> text space
      const shiftY = det ? (dy * M[0] - dx * M[1]) / det : 0;
      const o = at(M, 0, S.ts);
      const origin = o[0] * line.dir[0] + o[1] * line.dir[1];
      let out = '', arr = '', pen = 0;
      const cur = { font: S.fontRaw, size: S.size, rise: S.ts, color: false };
      const flush = () => { if (arr) out += `[${arr}] TJ `; arr = ''; };
      const style = (font, size, rise, color) => {
        if (font !== cur.font || size !== cur.size) { flush(); out += `/${font} ${fmt(size)} Tf `; }
        if (rise !== cur.rise) { flush(); out += `${fmt(rise)} Ts `; }
        if (color !== cur.color) { flush(); out += color ? `${edit.color.map(fmt).join(' ')} rg ` : `${S.fill.raw} `; }
        Object.assign(cur, { font, size, rise, color });
      };
      const moveTo = (x) => {
        const n = (-(x - pen) * 1000) / (cur.size * S.th);
        if (Math.abs(n) < 0.05) return;
        arr += `${fmt(n)} `;
        pen = x;
      };
      const put = (hex, adv) => { arr = arr.endsWith('>') ? `${arr.slice(0, -1)}${hex}>` : `${arr}<${hex}>`; pen += adv; };
      const lineStyle = (font) => style(font, S.size * k, S.ts + shiftY, !!edit.color);
      const insert = () => {
        let x = (place(start) - origin) / u + shiftX;
        if (std && !needFont.has(node)) needFont.set(node, freeName(node, 'Font', 'TtyF'));
        lineStyle(std ? needFont.get(node) : S.fontRaw);
        for (const c of codes) {
          const adv = advance(c, S.size * k);
          if (c.hex) { moveTo(x); put(c.hex, adv); }
          x += adv;
        }
      };

      if (op.op === '\'') out += 'T* ';
      if (op.op === '"') out += `${fmt(S.tw)} Tw ${fmt(S.tc)} Tc T* `;
      const isRef = codes.length && rec === ref.g.rec;
      const before = isRef && units.indexOf(ref) >= i;
      for (const g of rec.glyphs) {
        if (isRef && before && g === ref.g) insert();
        const w = rec.st.font.width(g.code) * rec.st.font.unit;
        const space = !rec.st.font.wide && g.code === 32;
        if (!plan.has(g)) {
          style(S.fontRaw, S.size, S.ts, false);
          moveTo((g.a - origin) / u);
          put(g.hex, (w * S.size + S.tc + (space ? S.tw : 0)) * S.th);
        } else if (plan.get(g) !== null) {
          lineStyle(S.fontRaw);
          moveTo((plan.get(g) - origin) / u + shiftX);
          put(g.hex, (w * S.size * k + S.tc + (space ? S.tw : 0)) * S.th);
        }
        if (isRef && !before && g === ref.g) insert();
      }
      style(S.fontRaw, S.size, S.ts, false);
      moveTo(rec.end);
      flush();
      cut(node, op.start, op.end, ` ${out}`);

      // The old words may also be written in the marks read by copy / speech tools.
      for (const m of rec.marks) {
        if (!m) continue;
        const props = m.op.args[1];
        if (props?.dict) props.dict.filter((e) => ['ActualText', 'Alt', 'E'].includes(e.key)).forEach((e) => cut(m.node, e.start, e.end, ''));
        else if (props?.name) {
          const d = m.node.res?.lookup(N('Properties'))?.lookup?.(N(props.name));
          if (d instanceof L.PDFDict) ['ActualText', 'Alt', 'E'].forEach((x) => d.delete(N(x)));
        }
      }
    }

    writeNodes(doc, page, nodes, splices, needFont, std);

    // ---- does the new line leave its area or run into its neighbour?
    const end = place(units.length && j < units.length ? line.a1 + delta : start + wNew);
    const ex = { x: end * line.dir[0] - line.q * line.dir[1] + dx, y: end * line.dir[1] + line.q * line.dir[0] + dy };
    const mb = page.getMediaBox();
    const c = st.clip || [-Infinity, -Infinity, Infinity, Infinity];
    const oldEnd = line.a1;
    const overflow = text !== '' && (ex.x < Math.max(c[0], mb.x) - 1 || ex.x > Math.min(c[2], mb.x + mb.width) + 1 || ex.y < Math.max(c[1], mb.y) - 1 || ex.y > Math.min(c[3], mb.y + mb.height) + 1
      || (!dx && !dy && end > oldEnd + 0.5 && lines.some((l) => l !== line && l.dir[0] * line.dir[0] + l.dir[1] * line.dir[1] > 0.999 && Math.abs(l.q - line.q) < 0.5 * line.em && l.a0 > oldEnd - 0.5 && l.a0 < end)));
    return { fallback: !!std, overflow };
  }

  // Own copy of a resource list, so that other pages sharing it are not changed.
  function ownList(doc, res, kind) {
    const L = LIB();
    const old = res.lookup(N(kind));
    const list = old instanceof L.PDFDict ? old.clone(doc.context) : doc.context.obj({});
    res.set(N(kind), list);
    return list;
  }

  // Is this form still drawn by a page other than `page`?
  function drawnElsewhere(doc, page, ref) {
    const L = LIB();
    const uses = (res, bytes, seen) => {
      const x = res?.lookup(N('XObject'));
      if (!(x instanceof L.PDFDict)) return false;
      const txt = latin(bytes);
      return x.entries().some(([key, val]) => {
        if (!txt.includes(key.toString())) return false;
        if (val === ref) return true;
        const st = x.lookup(key);
        if (!(st instanceof L.PDFRawStream) || seen.has(st) || st.dict.lookup(N('Subtype')) !== N('Form')) return false;
        seen.add(st);
        const own = st.dict.lookup(N('Resources'));
        return uses(own instanceof L.PDFDict ? own : res, streamBytes(st), seen);
      });
    };
    return doc.getPages().some((pg) => {
      if (pg.ref === page.ref) return false;
      try { return uses(pg.node.Resources(), pageContentBytes(pg), new Set()); } catch { return true; }
    });
  }

  function writeNodes(doc, page, nodes, splices, needFont, std) {
    const L = LIB();
    const ctx = doc.context;
    const hidden = ['PieceInfo', 'Metadata', 'LastModified', 'Thumb']; // private copies of the old content
    // Children first: a form that must be copied changes its parent.
    for (const node of [...nodes].reverse()) {
      if (!splices.has(node) && !needFont.has(node) && !node.newX) continue;
      let txt = latin(node.bytes);
      for (const s of (splices.get(node) || []).sort((a, b) => b.start - a.start)) txt = txt.slice(0, s.start) + s.text + txt.slice(s.end);
      const bytes = toBytes(txt);
      let res = node.res;
      if (needFont.has(node) || node.newX) {
        res = (node.res || ctx.obj({})).clone(ctx);
        if (needFont.has(node)) {
          ownList(doc, res, 'Font').set(N(needFont.get(node)), ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: std, Encoding: 'WinAnsiEncoding' })));
        }
        if (node.newX) {
          const list = ownList(doc, res, 'XObject');
          for (const [name, ref, oldName] of node.newX) {
            list.set(N(name), ref);
            if (!node.ops.some((o) => o.op === 'Do' && o.args[0]?.name === oldName && !o.moved)) list.delete(N(oldName));
          }
        }
      }
      if (!node.parent) {
        if (res !== node.res) page.node.set(N('Resources'), res);
        page.node.set(N('Contents'), ctx.register(ctx.flateStream(bytes)));
        hidden.forEach((h) => page.node.delete(N(h)));
        continue;
      }
      const dict = node.stream.dict.clone(ctx);
      ['Filter', 'DecodeParms', 'Length', 'F', 'DL', ...hidden].forEach((h) => dict.delete(N(h)));
      if (res !== node.res || !dict.has(N('Resources'))) dict.set(N('Resources'), res);
      const packed = ctx.flateStream(bytes);
      for (const [key, v] of packed.dict.entries()) dict.set(key, v);
      const form = L.PDFRawStream.of(dict, packed.contents);
      const alone = node.ref instanceof L.PDFRef && nodes.filter((n) => n.ref === node.ref).length === 1 && !drawnElsewhere(doc, page, node.ref);
      if (alone) { ctx.assign(node.ref, form); continue; }
      const up = node.parent;
      const d = up.res?.lookup(N('XObject'));
      let n = 1;
      const taken = new Set((up.newX || []).map((q) => q[0]));
      while ((d instanceof L.PDFDict && d.has(N(`TtyX${n}`))) || taken.has(`TtyX${n}`)) n++;
      (up.newX ||= []).push([`TtyX${n}`, ctx.register(form), node.at.args[0].name]);
      node.at.moved = true;
      if (!splices.has(up)) splices.set(up, []);
      splices.get(up).push({ start: node.at.start, end: node.at.end, text: ` /TtyX${n} Do ` });
    }
  }

  window.ToolityyPdfText = { prepare, analyzePage, lineQuad, hitLine, applyEdit, CannotEdit };
})();
