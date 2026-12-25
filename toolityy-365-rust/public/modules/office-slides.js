/* Toolityy Slides — Créateur de présentations complet façon PowerPoint / Google Slides
 * 100 % local, 16:9 cinéma, 6 thèmes pro, drag & drop + redimensionnement, images, formes, mode Diaporama plein écran,
 * export vrai PowerPoint .PPTX (OOXML via JSZip), PDF 16:9 HD (PDFLib) & Images PNG (.ZIP).
 * Un .pptx ouvert est enregistré à partir du fichier d'origine : seul ce qui a été modifié ici change.
 */
(() => {
  'use strict';

  const AUTOSAVE_KEY = 'toolityy_office_slides_v1';
  const DRAFT_STORE_KEY = 'slides_draft';
  const PACKAGE_STORE_KEY = 'slides_package';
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

  // ---------------------------------------------------------------------------
  // Drawing on a canvas: thumbnails, presentation mode, PDF and PNG.
  // ---------------------------------------------------------------------------
  // Outlines of the usual PowerPoint shapes, as fractions of their frame.
  const POLYGONS = {
    triangle: [[0.5, 0], [1, 1], [0, 1]],
    rtTriangle: [[0, 0], [1, 1], [0, 1]],
    diamond: [[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]],
    parallelogram: [[0.25, 0], [1, 0], [0.75, 1], [0, 1]],
    trapezoid: [[0.25, 0], [0.75, 0], [1, 1], [0, 1]],
    hexagon: [[0.25, 0], [0.75, 0], [1, 0.5], [0.75, 1], [0.25, 1], [0, 0.5]],
    pentagon: [[0.5, 0], [1, 0.38], [0.81, 1], [0.19, 1], [0, 0.38]],
    homePlate: [[0, 0], [0.75, 0], [1, 0.5], [0.75, 1], [0, 1]],
    chevron: [[0, 0], [0.7, 0], [1, 0.5], [0.7, 1], [0, 1], [0.3, 0.5]],
    rightArrow: [[0, 0.25], [0.6, 0.25], [0.6, 0], [1, 0.5], [0.6, 1], [0.6, 0.75], [0, 0.75]],
    leftArrow: [[1, 0.25], [0.4, 0.25], [0.4, 0], [0, 0.5], [0.4, 1], [0.4, 0.75], [1, 0.75]],
    upArrow: [[0.25, 1], [0.25, 0.4], [0, 0.4], [0.5, 0], [1, 0.4], [0.75, 0.4], [0.75, 1]],
    downArrow: [[0.25, 0], [0.25, 0.6], [0, 0.6], [0.5, 1], [1, 0.6], [0.75, 0.6], [0.75, 0]],
    star5: [[0.5, 0], [0.62, 0.38], [1, 0.38], [0.69, 0.62], [0.81, 1], [0.5, 0.77], [0.19, 1], [0.31, 0.62], [0, 0.38], [0.38, 0.38]]
  };
  const CHART_COLORS = ['#2563eb', '#f59e0b', '#10b981', '#ef4444', '#8b5cf6', '#0891b2'];
  const ratioOf = (deck) => (deck && deck.ratio) || 16 / 9;
  const luminance = (hex) => { const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || ''); return m ? (parseInt(m[1], 16) * 0.3 + parseInt(m[2], 16) * 0.59 + parseInt(m[3], 16) * 0.11) / 255 : 1; };

  function drawText(ctx, str, b, o) {
    ctx.font = `${o.italic ? 'italic ' : ''}${o.bold ? '700 ' : '500 '}${o.px}px ${o.font ? `"${String(o.font).replace(/["\\]/g, '')}", ` : ''}"Inter", "Segoe UI", sans-serif`;
    ctx.fillStyle = o.color;
    ctx.textBaseline = 'top';
    ctx.textAlign = o.align || 'left';
    const anchorX = o.align === 'center' ? b.x + b.w / 2 : (o.align === 'right' ? b.x + b.w : b.x);
    const lines = [];
    for (const para of String(str || '').split('\n')) {
      let line = '';
      for (const word of para.split(' ')) {
        const test = line ? `${line} ${word}` : word;
        if (ctx.measureText(test).width > b.w && line) { lines.push([line, 1.3]); line = word; } else line = test;
      }
      lines.push([line, 1.35]);
    }
    const total = lines.reduce((n, l) => n + l[1] * o.px, 0);
    let y = b.y + (o.valign === 'middle' ? Math.max(0, (b.h - total) / 2) : o.valign === 'bottom' ? Math.max(0, b.h - total) : 0);
    for (const [line, step] of lines) { ctx.fillText(line, anchorX, y); y += step * o.px; }
  }

  function drawChart(ctx, ch, b, ink) {
    const colors = ch.colors || CHART_COLORS;
    const fs = Math.max(7, Math.min(b.w / 26, b.h / 15));
    const font = (bold, k = 1) => { ctx.font = `${bold ? '700' : '500'} ${fs * k}px "Inter", "Segoe UI", sans-serif`; };
    ctx.textBaseline = 'middle';
    ctx.fillStyle = ink;
    let top = b.y + fs * 0.6;
    if (ch.title) { font(true, 1.25); ctx.textAlign = 'center'; ctx.fillText(ch.title, b.x + b.w / 2, top + fs * 0.6); top += fs * 2; }
    const pie = ch.kind === 'pie';
    const keys = pie ? ch.cats : ch.series.map((s) => s.name);
    font(false, 0.9);
    ctx.textAlign = 'left';
    let lx = b.x + fs;
    const ly = b.y + b.h - fs;
    keys.forEach((k, i) => {
      ctx.fillStyle = colors[i % colors.length];
      ctx.fillRect(lx, ly - fs * 0.35, fs * 0.7, fs * 0.7);
      ctx.fillStyle = ink;
      ctx.fillText(k || '', lx + fs, ly);
      lx += fs * 2.2 + ctx.measureText(k || '').width;
    });
    const bottom = b.y + b.h - fs * 2.2;
    if (pie) {
      const vals = ((ch.series[0] || {}).vals || []).map((v) => Math.max(0, Number(v) || 0));
      const sum = vals.reduce((a, v) => a + v, 0) || 1;
      const r = Math.max(1, Math.min(b.w, bottom - top) / 2 - fs * 0.3), cx = b.x + b.w / 2, cy = (top + bottom) / 2;
      let a = -Math.PI / 2;
      vals.forEach((v, i) => {
        const e = a + (v / sum) * Math.PI * 2;
        ctx.fillStyle = colors[i % colors.length];
        ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, r, a, e); ctx.closePath(); ctx.fill();
        a = e;
      });
      return;
    }
    const all = ch.series.flatMap((s) => s.vals.map((v) => Number(v) || 0));
    const lo = Math.min(0, ...all), hi = Math.max(0, ...all);
    const step = (() => { const raw = (hi - lo || 1) / 4, p = 10 ** Math.floor(Math.log10(raw)); return [1, 2, 2.5, 5, 10].map((k) => k * p).find((k) => k >= raw) || raw; })();
    const min = Math.floor(lo / step) * step, max = Math.max(min + step, Math.ceil(hi / step) * step);
    const left = b.x + fs * 3.4, right = b.x + b.w - fs, base = bottom - fs * 1.6;
    const yOf = (v) => base - ((v - min) / (max - min)) * (base - top);
    ctx.lineWidth = Math.max(1, fs / 14);
    ctx.textAlign = 'right';
    for (let v = min; v <= max + step / 2; v += step) {
      ctx.strokeStyle = 'rgba(128,128,128,0.35)';
      ctx.beginPath(); ctx.moveTo(left, yOf(v)); ctx.lineTo(right, yOf(v)); ctx.stroke();
      ctx.fillStyle = ink;
      ctx.fillText(String(Number(v.toPrecision(6))), left - fs * 0.4, yOf(v));
    }
    const slot = (right - left) / Math.max(1, ch.cats.length);
    ctx.textAlign = 'center';
    ch.cats.forEach((c, i) => ctx.fillText(c || '', left + slot * (i + 0.5), base + fs));
    ch.series.forEach((s, k) => {
      ctx.fillStyle = ctx.strokeStyle = colors[k % colors.length];
      if (ch.kind === 'line') {
        ctx.lineWidth = Math.max(1.5, fs / 5);
        ctx.beginPath();
        ch.cats.forEach((_, i) => { const x = left + slot * (i + 0.5), y = yOf(Number(s.vals[i]) || 0); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
        ctx.stroke();
      } else {
        const bw = (slot * 0.7) / ch.series.length;
        ch.cats.forEach((_, i) => { const y = yOf(Number(s.vals[i]) || 0), y0 = yOf(0); ctx.fillRect(left + slot * (i + 0.15) + bw * k, Math.min(y, y0), bw, Math.abs(y - y0)); });
      }
    });
  }

  function drawItem(ctx, it, b, env) {
    const { k, t, font } = env;
    const alpha = ctx.globalAlpha;
    ctx.save();
    if (it.rot) {
      ctx.translate(b.x + b.w / 2, b.y + b.h / 2);
      ctx.rotate((it.rot * Math.PI) / 180);
      ctx.translate(-b.x - b.w / 2, -b.y - b.h / 2);
    }
    const outline = () => {
      ctx.beginPath();
      if (POLYGONS[it.geom]) POLYGONS[it.geom].forEach(([px, py], i) => (i ? ctx.lineTo(b.x + px * b.w, b.y + py * b.h) : ctx.moveTo(b.x + px * b.w, b.y + py * b.h)));
      else if (it.geom === 'ellipse') ctx.ellipse(b.x + b.w / 2, b.y + b.h / 2, b.w / 2, b.h / 2, 0, 0, Math.PI * 2);
      else {
        const r = Math.min((it.radius ?? (it.type === 'shape' ? 8 : 0)) * k, b.w / 2, b.h / 2);
        ctx.moveTo(b.x + r, b.y);
        ctx.arcTo(b.x + b.w, b.y, b.x + b.w, b.y + b.h, r);
        ctx.arcTo(b.x + b.w, b.y + b.h, b.x, b.y + b.h, r);
        ctx.arcTo(b.x, b.y + b.h, b.x, b.y, r);
        ctx.arcTo(b.x, b.y, b.x + b.w, b.y, r);
      }
      ctx.closePath();
    };
    if (it.geom === 'line') {
      ctx.strokeStyle = it.bg || t.accent;
      ctx.lineWidth = Math.max(1, (it.lw || 1) * k);
      ctx.beginPath();
      ctx.moveTo(b.x, it.flip ? b.y + b.h : b.y);
      ctx.lineTo(b.x + b.w, it.flip ? b.y : b.y + b.h);
      ctx.stroke();
      ctx.restore();
      return;
    }
    if (it.type === 'shape' || it.type === 'text') {
      const fill = it.bg || (it.type === 'shape' && !it.o ? t.accent : '');
      if (fill && fill !== 'transparent') {
        ctx.fillStyle = fill;
        if (it.bg2) {
          const a = (((it.ang ?? 135) - 90) * Math.PI) / 180, dx = (Math.cos(a) * b.w) / 2, dy = (Math.sin(a) * b.h) / 2;
          const g = ctx.createLinearGradient(b.x + b.w / 2 - dx, b.y + b.h / 2 - dy, b.x + b.w / 2 + dx, b.y + b.h / 2 + dy);
          g.addColorStop(0, it.bg); g.addColorStop(1, it.bg2);
          ctx.fillStyle = g;
        }
        ctx.globalAlpha = alpha * (it.bgA ?? 1);
        outline();
        ctx.fill();
        ctx.globalAlpha = alpha;
      }
    }
    if (it._img && it.type !== 'chart') {
      const nw = it._img.naturalWidth || b.w, nh = it._img.naturalHeight || b.h;
      if (it.fit === 'fill' || it.type !== 'image') {
        const [l, tp, r, bt] = it.crop || [0, 0, 0, 0];
        ctx.drawImage(it._img, nw * l, nh * tp, Math.max(1, nw * (1 - l - r)), Math.max(1, nh * (1 - tp - bt)), b.x, b.y, b.w, b.h);
      } else {
        // The whole image, centred in its frame, as on the editing page.
        const s = Math.min(b.w / nw, b.h / nh);
        ctx.drawImage(it._img, b.x + (b.w - nw * s) / 2, b.y + (b.h - nh * s) / 2, nw * s, nh * s);
      }
    }
    if (it.line) {
      ctx.strokeStyle = it.line;
      ctx.lineWidth = Math.max(1, (it.lw || 1) * k);
      outline();
      ctx.stroke();
    }
    if (it.type === 'text') {
      const p = (it.pad || [0, 0, 0, 0]).map((v) => v * k);
      drawText(ctx, it.text, { x: b.x + p[0], y: b.y + p[1], w: b.w - p[0] - p[2], h: b.h - p[1] - p[3] },
        { px: Math.max(it.o ? 2 : 10, Math.round((it.size || 24) * k)), font: it.font || font, bold: it.bold, italic: it.italic, color: it.color || t.text, align: it.align, valign: it.valign });
    } else if (it.type === 'chart') {
      drawChart(ctx, it.chart, b, it.ink || t.text);
    } else if (it.type === 'table') {
      let y = b.y;
      for (const row of it.table.rows) {
        let x = b.x;
        row.cells.forEach((c, i) => {
          const w = it.table.cols.slice(i, i + (c.span || 1)).reduce((a, v) => a + v, 0) * b.w, h = row.h * b.h;
          if (!c.skip) {
            if (c.bg) { ctx.fillStyle = c.bg; ctx.fillRect(x, y, w, h); }
            ctx.strokeStyle = 'rgba(128,128,128,0.6)';
            ctx.lineWidth = Math.max(1, k);
            ctx.strokeRect(x, y, w, h);
            drawText(ctx, c.t, { x: x + 6 * k, y: y + 4 * k, w: w - 12 * k, h: h - 8 * k }, { px: Math.max(2, Math.round(c.size * k)), font: it.font || font, bold: c.bold, color: c.color, align: c.align });
          }
          x += (it.table.cols[i] || 0) * b.w;
        });
        y += row.h * b.h;
      }
    } else if (it.type === 'object') {
      if (it.children) it.children.forEach((c) => drawItem(ctx, c, { x: b.x + c.x * b.w, y: b.y + c.y * b.h, w: c.w * b.w, h: c.h * b.h }, env));
      else if (!it._img) {
        ctx.fillStyle = 'rgba(148,163,184,0.18)';
        ctx.fillRect(b.x, b.y, b.w, b.h);
        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = Math.max(1, k);
        ctx.strokeRect(b.x, b.y, b.w, b.h);
        drawText(ctx, it.label, b, { px: Math.max(6, Math.round(16 * k)), color: '#64748b', align: 'center', valign: 'middle' });
      }
    }
    ctx.restore();
  }

  // fx(item): how an item is shown during an animation ({ hide }, { alpha } or { dy }).
  function renderSlideToCanvas(slide, themeKey, canvas, font, fx) {
    const t = THEMES[themeKey] || THEMES.dark;
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, t.bg);
    grad.addColorStop(1, t.bg2);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    const env = { k: w / 960, t, font };
    for (const it of [...(slide.back || []), ...slide.items]) {
      const state = (fx && fx(it)) || {};
      if (state.hide) continue;
      ctx.save();
      if (state.alpha !== undefined) ctx.globalAlpha = state.alpha;
      drawItem(ctx, it, { x: it.x * w, y: (it.y + (state.dy || 0)) * h, w: it.w * w, h: it.h * h }, env);
      ctx.restore();
    }
  }

  // ---------------------------------------------------------------------------
  // PowerPoint packages: shared tools
  // ---------------------------------------------------------------------------
  const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const OX = 'http://schemas.openxmlformats.org/';
  const NS = `xmlns:a="${OX}drawingml/2006/main" xmlns:r="${OX}officeDocument/2006/relationships" xmlns:p="${OX}presentationml/2006/main"`;
  const REL = `${OX}officeDocument/2006/relationships/`;
  const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
  const P14 = 'http://schemas.microsoft.com/office/powerpoint/2010/main';
  const CT = 'application/vnd.openxmlformats-officedocument.';
  const GROUP = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
  const CLR_MAP = '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>';
  const BG = '<p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>';
  const PPTX_MIME = `${CT}presentationml.presentation`;
  const relsXml = (list) => `${HEAD}<Relationships xmlns="${OX}package/2006/relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${REL}${type}" Target="${target}"/>`).join('')}</Relationships>`;
  const xfrmXml = (b) => `<a:xfrm><a:off x="${b.x}" y="${b.y}"/><a:ext cx="${b.cx}" cy="${b.cy}"/></a:xfrm>`;
  const hexClean = (h) => {
    const s = String(h || '').trim();
    const rgb = s.match(/^rgba?\((\d+)[\s,]+(\d+)[\s,]+(\d+)/);
    if (rgb) return rgb.slice(1, 4).map((n) => Math.min(255, Number(n)).toString(16).padStart(2, '0')).join('').toUpperCase();
    const m = s.match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (!m) return '0F172A';
    return (m[1].length === 3 ? Array.from(m[1]).map((c) => c + c).join('') : m[1]).toUpperCase();
  };
  const cleanText = (s) => String(s ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff]/g, (m) => (m.length === 2 ? m : ''));

  const attr = (el, name) => {
    if (!el) return null;
    for (const a of el.attributes) if (a.localName === name) return a.value;
    return null;
  };
  // Relationship ids: attributes of the "r" namespace, whatever their name.
  const relAttrs = (el) => Array.from(el.attributes).filter((a) => /relationships$/.test(a.namespaceURI || ''));
  const num = (el, name) => parseInt(attr(el, name), 10) || 0;
  const kids = (el, name) => (el ? Array.from(el.children).filter((c) => !name || c.localName === name) : []);
  const kid = (el, ...path) => path.reduce((e, n) => kids(e, n)[0] || null, el);
  const deep = (el, name) => (el ? Array.from(el.getElementsByTagNameNS('*', name)) : []);
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

  const relsName = (part) => { const i = part.lastIndexOf('/') + 1; return `${part.slice(0, i)}_rels/${part.slice(i)}.rels`; };
  const resolvePath = (part, target) => {
    const dir = part.slice(0, part.lastIndexOf('/') + 1);
    const path = [];
    (target.startsWith('/') ? target.slice(1) : dir + target).split('/').forEach((s) => { if (s === '..') path.pop(); else if (s && s !== '.') path.push(s); });
    return path.join('/');
  };
  const relativePath = (part, target) => {
    const a = part.split('/').slice(0, -1), b = target.split('/');
    while (a.length && a[0] === b[0]) { a.shift(); b.shift(); }
    return '../'.repeat(a.length) + b.join('/');
  };

  async function openPackage(bytes) {
    if (!window.JSZip) throw new Error('module ZIP absent');
    const zip = await window.JSZip.loadAsync(bytes);
    const docs = {};
    const doc = async (name) => {
      if (!name) return null;
      if (name in docs) return docs[name];
      const f = zip.file(name);
      if (!f) return null;
      const d = new DOMParser().parseFromString(await f.async('string'), 'application/xml');
      if (d.getElementsByTagName('parsererror').length) throw new Error(`présentation endommagée (${name})`);
      return (docs[name] = d);
    };
    const root = async (name) => { const d = await doc(name); return d && d.documentElement; };
    const relsOf = async (part) => {
      const out = {};
      kids(await root(relsName(part))).forEach((el) => {
        const external = attr(el, 'TargetMode') === 'External';
        const target = attr(el, 'Target') || '';
        out[attr(el, 'Id')] = { el, external, target, type: (attr(el, 'Type') || '').split('/').pop(), path: external ? '' : resolvePath(part, target.split('#')[0]) };
      });
      return out;
    };
    const main = Object.values(await relsOf('')).find((r) => r.type === 'officeDocument');
    return { zip, docs, doc, root, relsOf, presPath: main && zip.file(main.path) ? main.path : 'ppt/presentation.xml' };
  }
  const linked = (rels, type) => (Object.values(rels).find((r) => r.type === type && !r.external) || {}).path;

  // Original files of the opened presentations; a deck only holds their key.
  const packages = new Map();
  const toBase64 = (bytes) => {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const fromBase64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

  // ---------------------------------------------------------------------------
  // Pieces of XML written both in new files and in opened ones
  // ---------------------------------------------------------------------------
  const TRANSITIONS = { fade: 'Fondu', push: 'Pousser', wipe: 'Balayer' };
  const TRANSITION_XML = { fade: '<p:fade/>', push: '<p:push dir="l"/>', wipe: '<p:wipe dir="l"/>' };
  function transitionXml(tr, kept = '') {
    if (!tr || !TRANSITION_XML[tr.type]) return kept ? `<p:transition${kept}/>` : '';
    const dur = Math.max(50, Math.min(10000, Math.round(tr.dur || 700)));
    const spd = dur <= 500 ? 'fast' : dur <= 1000 ? 'med' : 'slow';
    const inner = TRANSITION_XML[tr.type];
    return `<mc:AlternateContent xmlns:mc="${MC}"><mc:Choice xmlns:p14="${P14}" Requires="p14"><p:transition spd="${spd}" p14:dur="${dur}"${kept}>${inner}</p:transition></mc:Choice><mc:Fallback><p:transition spd="${spd}"${kept}>${inner}</p:transition></mc:Fallback></mc:AlternateContent>`;
  }

  const EFFECTS = { appear: 'Apparaître', fade: 'Fondu', fly: 'Arriver du bas' };
  const EFFECT_ID = { appear: 1, fade: 10, fly: 2 };
  // Animations grouped by click, with the moment each one starts.
  function timeline(items) {
    const list = items.filter((it) => it.anim && EFFECT_ID[it.anim.fx]).sort((a, b) => a.anim.n - b.anim.n);
    const groups = [];
    let begin = 0, end = 0;
    list.forEach((it, i) => {
      const { start } = it.anim;
      if (!i || start === 'click') { groups.push({ auto: start !== 'click', rows: [], total: 0 }); begin = end = 0; }
      const g = groups[groups.length - 1];
      const dur = it.anim.fx === 'appear' ? 1 : it.anim.dur || 500;
      if (start === 'after') begin = end;
      end = Math.max(end, begin + dur);
      g.total = end;
      g.rows.push({ it, at: begin, dur, start, fx: it.anim.fx });
    });
    return groups;
  }
  // info(item) -> { sid, sp, bg }
  function timingXml(items, info) {
    const groups = timeline(items);
    if (!groups.length) return '';
    let id = 2;
    const cond = (d) => `<p:stCondLst><p:cond delay="${d}"/></p:stCondLst>`;
    const build = [];
    const effect = (row) => {
      const { sid, sp, bg } = info(row.it);
      const tgt = `<p:tgtEl><p:spTgt spid="${sid}"/></p:tgtEl>`;
      if (sp) build.push(`<p:bldP spid="${sid}" grpId="0"${bg ? ' animBg="1"' : ''}/>`);
      const names = (n) => `<p:attrNameLst><p:attrName>${n}</p:attrName></p:attrNameLst>`;
      const move = (n, from) => `<p:anim calcmode="lin" valueType="num"><p:cBhvr additive="base"><p:cTn id="${++id}" dur="${row.dur}" fill="hold"/>${tgt}${names(n)}</p:cBhvr><p:tavLst><p:tav tm="0"><p:val><p:strVal val="${from}"/></p:val></p:tav><p:tav tm="100000"><p:val><p:strVal val="#${n}"/></p:val></p:tav></p:tavLst></p:anim>`;
      return `<p:par><p:cTn id="${++id}" presetID="${EFFECT_ID[row.fx]}" presetClass="entr" presetSubtype="${row.fx === 'fly' ? 4 : 0}" fill="hold"${sp ? ' grpId="0"' : ''} nodeType="${row.start}Effect">${cond(0)}<p:childTnLst>`
        + `<p:set><p:cBhvr><p:cTn id="${++id}" dur="1" fill="hold">${cond(0)}</p:cTn>${tgt}${names('style.visibility')}</p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set>`
        + (row.fx === 'fade' ? `<p:animEffect transition="in" filter="fade"><p:cBhvr><p:cTn id="${++id}" dur="${row.dur}"/>${tgt}</p:cBhvr></p:animEffect>` : '')
        + (row.fx === 'fly' ? move('ppt_x', '#ppt_x') + move('ppt_y', '1+#ppt_h/2') : '')
        + '</p:childTnLst></p:cTn></p:par>';
    };
    const body = groups.map((g) => {
      const outer = ++id;
      const parts = [];
      g.rows.forEach((row, i) => { if (!i || row.start === 'after') parts.push([]); parts[parts.length - 1].push(row); });
      const inner = parts.map((rows) => { const n = ++id; return `<p:par><p:cTn id="${n}" fill="hold">${cond(rows[0].at)}<p:childTnLst>${rows.map(effect).join('')}</p:childTnLst></p:cTn></p:par>`; }).join('');
      return `<p:par><p:cTn id="${outer}" fill="hold"><p:stCondLst><p:cond delay="indefinite"/>${g.auto ? '<p:cond evt="onBegin" delay="0"><p:tn val="2"/></p:cond>' : ''}</p:stCondLst><p:childTnLst>${inner}</p:childTnLst></p:cTn></p:par>`;
    }).join('');
    const nav = (n, e) => `<p:${n}><p:cond evt="${e}" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:${n}>`;
    return `<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst><p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>${body}</p:childTnLst></p:cTn>${nav('prevCondLst', 'onPrev')}${nav('nextCondLst', 'onNext')}</p:seq></p:childTnLst></p:cTn></p:par></p:tnLst>${build.length ? `<p:bldLst>${build.join('')}</p:bldLst>` : ''}</p:timing>`;
  }

  // Chart part and the small Excel workbook PowerPoint opens with "Modifier les données".
  async function chartParts(ch) {
    const col = (i) => String.fromCharCode(65 + i);
    const n = ch.cats.length;
    const colors = ch.colors || CHART_COLORS;
    const val = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    const str = (f, list) => `<c:strRef><c:f>${f}</c:f><c:strCache><c:ptCount val="${list.length}"/>${list.map((s, i) => `<c:pt idx="${i}"><c:v>${escXml(s)}</c:v></c:pt>`).join('')}</c:strCache></c:strRef>`;
    const fill = (i) => `<a:solidFill><a:srgbClr val="${hexClean(colors[i % colors.length])}"/></a:solidFill>`;
    const series = (ch.kind === 'pie' ? ch.series.slice(0, 1) : ch.series).map((s, i) => `<c:ser><c:idx val="${i}"/><c:order val="${i}"/><c:tx>${str(`Feuil1!$${col(i + 1)}$1`, [s.name])}</c:tx>`
      + (ch.kind === 'line' ? `<c:spPr><a:ln w="28575" cap="rnd">${fill(i)}<a:round/></a:ln></c:spPr><c:marker><c:symbol val="none"/></c:marker>` : ch.kind === 'bar' ? `<c:spPr>${fill(i)}</c:spPr><c:invertIfNegative val="0"/>` : ch.cats.map((_, k) => `<c:dPt><c:idx val="${k}"/><c:bubble3D val="0"/><c:spPr>${fill(k)}</c:spPr></c:dPt>`).join(''))
      + `<c:cat>${str(`Feuil1!$A$2:$A$${n + 1}`, ch.cats)}</c:cat><c:val><c:numRef><c:f>Feuil1!$${col(i + 1)}$2:$${col(i + 1)}$${n + 1}</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${n}"/>${ch.cats.map((_, k) => `<c:pt idx="${k}"><c:v>${val(s.vals[k])}</c:v></c:pt>`).join('')}</c:numCache></c:numRef></c:val>${ch.kind === 'line' ? '<c:smooth val="0"/>' : ''}</c:ser>`).join('');
    const axes = '<c:catAx><c:axId val="111111111"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="low"/><c:crossAx val="222222222"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx><c:valAx><c:axId val="222222222"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:majorGridlines><c:spPr><a:ln w="9525"><a:solidFill><a:srgbClr val="BFBFBF"/></a:solidFill></a:ln></c:spPr></c:majorGridlines><c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:crossAx val="111111111"/><c:crosses val="autoZero"/><c:crossBetween val="between"/></c:valAx>';
    const ids = '<c:axId val="111111111"/><c:axId val="222222222"/>';
    const plot = ch.kind === 'pie' ? `<c:pieChart><c:varyColors val="1"/>${series}<c:firstSliceAng val="0"/></c:pieChart>`
      : ch.kind === 'line' ? `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${series}<c:marker val="1"/>${ids}</c:lineChart>${axes}`
        : `<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="0"/>${series}<c:gapWidth val="60"/>${ids}</c:barChart>${axes}`;
    const ink = hexClean(ch.ink || '#334155');
    const xml = `${HEAD}<c:chartSpace xmlns:c="${OX}drawingml/2006/chart" xmlns:a="${OX}drawingml/2006/main" xmlns:r="${OX}officeDocument/2006/relationships"><c:date1904 val="0"/><c:roundedCorners val="0"/><c:chart>${ch.title ? `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1600" b="1"/></a:pPr><a:r><a:rPr lang="fr-FR" sz="1600" b="1"/><a:t>${escXml(ch.title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>` : ''}<c:autoTitleDeleted val="${ch.title ? 0 : 1}"/><c:plotArea><c:layout/>${plot}</c:plotArea><c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend><c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart><c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1200"><a:solidFill><a:srgbClr val="${ink}"/></a:solidFill></a:defRPr></a:pPr><a:endParaRPr lang="fr-FR"/></a:p></c:txPr><c:externalData r:id="rId1"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>`;
    const x = new window.JSZip();
    const MAIN = `xmlns="${OX}spreadsheetml/2006/main"`;
    const text = (ref, s) => `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escXml(s)}</t></is></c>`;
    x.file('[Content_Types].xml', `${HEAD}<Types xmlns="${OX}package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${CT}spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${CT}spreadsheetml.worksheet+xml"/></Types>`);
    x.file('_rels/.rels', relsXml([['rId1', 'officeDocument', 'xl/workbook.xml']]));
    x.file('xl/workbook.xml', `${HEAD}<workbook ${MAIN} xmlns:r="${OX}officeDocument/2006/relationships"><sheets><sheet name="Feuil1" sheetId="1" r:id="rId1"/></sheets></workbook>`);
    x.file('xl/_rels/workbook.xml.rels', relsXml([['rId1', 'worksheet', 'worksheets/sheet1.xml']]));
    x.file('xl/worksheets/sheet1.xml', `${HEAD}<worksheet ${MAIN}><sheetData><row r="1">${text('A1', '')}${ch.series.map((s, i) => text(`${col(i + 1)}1`, s.name)).join('')}</row>${ch.cats.map((c, k) => `<row r="${k + 2}">${text(`A${k + 2}`, c)}${ch.series.map((s, i) => `<c r="${col(i + 1)}${k + 2}"><v>${val(s.vals[k])}</v></c>`).join('')}</row>`).join('')}</sheetData></worksheet>`);
    return { xml, xlsx: await x.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }) };
  }

  // XML of an item of the editor. c: { W, H, t, font, id(), image(img), chart(ch) }.
  async function itemXml(it, c) {
    const box = { x: Math.round(it.x * c.W), y: Math.round(it.y * c.H), cx: Math.max(0, Math.round(it.w * c.W)), cy: Math.max(0, Math.round(it.h * c.H)) };
    const px = c.W / 960;
    const fillXml = (hex) => `<a:solidFill><a:srgbClr val="${hexClean(hex)}">${it.bgA !== undefined && it.bgA < 1 ? `<a:alpha val="${Math.round(it.bgA * 100000)}"/>` : ''}</a:srgbClr></a:solidFill>`;
    const geomXml = () => {
      if (POLYGONS[it.geom] || it.geom === 'ellipse') return `<a:prstGeom prst="${it.geom}"><a:avLst/></a:prstGeom>`;
      const radius = Math.min(50000, Math.round(((it.radius ?? (it.type === 'shape' ? 8 : 0)) * px * 100000) / Math.max(1, Math.min(box.cx, box.cy))));
      return `<a:prstGeom prst="${radius ? 'roundRect' : 'rect'}"><a:avLst>${radius ? `<a:gd name="adj" fmla="val ${radius}"/>` : ''}</a:avLst></a:prstGeom>`;
    };
    if (it.type === 'shape') {
      if (it.geom === 'line') return `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="${c.id()}" name="Trait"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr>${xfrmXml(box).replace('<a:xfrm', `<a:xfrm${it.flip ? ' flipV="1"' : ''}`)}<a:prstGeom prst="line"><a:avLst/></a:prstGeom><a:ln w="${Math.round((it.lw || 1) * px)}">${fillXml(it.bg || c.t.accent)}</a:ln></p:spPr></p:cxnSp>`;
      return `<p:sp><p:nvSpPr><p:cNvPr id="${c.id()}" name="Forme"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xfrmXml(box)}${geomXml()}${it.bg === 'transparent' ? '<a:noFill/>' : fillXml(it.bg || c.t.accent)}</p:spPr></p:sp>`;
    }
    if (it.type === 'image') {
      const img = await imageForPptx(it);
      if (!img) return null;
      const rid = await c.image(img);
      // Same as on screen: the whole image, centred in its frame.
      if (img.w && img.h && it.fit !== 'fill') {
        const k = Math.min(box.cx / img.w, box.cy / img.h);
        const cx = Math.max(1, Math.round(img.w * k)), cy = Math.max(1, Math.round(img.h * k));
        Object.assign(box, { x: Math.round(box.x + (box.cx - cx) / 2), y: Math.round(box.y + (box.cy - cy) / 2), cx, cy });
      }
      const id = c.id();
      return `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Image ${id}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrmXml(box)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
    }
    if (it.type === 'chart') {
      const rid = await c.chart({ ...it.chart, ink: it.chart.ink || it.ink || c.t.text });
      return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${c.id()}" name="Graphique Toolityy"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>${xfrmXml(box).replace(/a:xfrm/g, 'p:xfrm')}<a:graphic><a:graphicData uri="${OX}drawingml/2006/chart"><c:chart xmlns:c="${OX}drawingml/2006/chart" r:id="${rid}"/></a:graphicData></a:graphic></p:graphicFrame>`;
    }
    if (it.type === 'text') {
      const sz = Math.max(100, Math.min(400000, Math.round(((it.size || 24) * px) / 127))); // hundredths of pt
      const al = it.align === 'center' ? 'ctr' : (it.align === 'right' ? 'r' : 'l');
      const font = it.font || c.font;
      const face = font ? `<a:latin typeface="${escXml(font)}"/>` : '';
      const paras = String(it.text || '').split('\n').map((ln) =>
        `<a:p><a:pPr algn="${al}"/><a:r><a:rPr lang="fr-FR" sz="${sz}" b="${it.bold ? 1 : 0}" i="${it.italic ? 1 : 0}"><a:solidFill><a:srgbClr val="${hexClean(it.color || c.t.text)}"/></a:solidFill>${face}</a:rPr><a:t>${escXml(ln)}</a:t></a:r></a:p>`
      ).join('');
      const [l, t, r, b] = (it.pad || [0, 0, 0, 0]).map((v) => Math.round(v * px));
      const anchor = it.valign === 'middle' ? ' anchor="ctr"' : it.valign === 'bottom' ? ' anchor="b"' : '';
      return `<p:sp><p:nvSpPr><p:cNvPr id="${c.id()}" name="Texte"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${xfrmXml(box)}${geomXml()}${it.bg ? fillXml(it.bg) : '<a:noFill/>'}</p:spPr><p:txBody><a:bodyPr wrap="square" lIns="${l}" tIns="${t}" rIns="${r}" bIns="${b}"${anchor}/><a:lstStyle/>${paras}</p:txBody></p:sp>`;
    }
    return null;
  }

  const themeBgXml = (t) => `<p:bg><p:bgPr><a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:srgbClr val="${hexClean(t.bg)}"/></a:gs><a:gs pos="100000"><a:srgbClr val="${hexClean(t.bg2)}"/></a:gs></a:gsLst><a:lin ang="2700000" scaled="1"/></a:gradFill><a:effectLst/></p:bgPr></p:bg>`;
  const notesBodyXml = (notes) => `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${notes.split('\n').map((ln) => `<a:p><a:r><a:rPr lang="fr-FR"/><a:t>${escXml(ln)}</a:t></a:r></a:p>`).join('')}</p:txBody></p:sp>`;
  const notesXml = (notes, ns = NS) => `${HEAD}<p:notes ${ns}><p:cSld><p:spTree>${GROUP}<p:sp><p:nvSpPr><p:cNvPr id="2" name="Diapositive"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp>${notesBodyXml(notes)}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`;
  const notesMasterXml = (ns = NS) => {
    const ph = (id, name, type, b, body) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="${type}" idx="${id}"/></p:nvPr></p:nvSpPr><p:spPr>${xfrmXml(b)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>${body}</p:sp>`;
    return `${HEAD}<p:notesMaster ${ns}><p:cSld>${BG}<p:spTree>${GROUP}${ph(2, 'Diapositive', 'sldImg', { x: 685800, y: 1143000, cx: 5486400, cy: 3086100 }, '')}${ph(3, 'Notes', 'body', { x: 685800, y: 4400550, cx: 5486400, cy: 3600450 }, '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="fr-FR"/></a:p></p:txBody>')}</p:spTree></p:cSld>${CLR_MAP}</p:notesMaster>`;
  };

  // ---------------------------------------------------------------------------
  // New .pptx, for a presentation created here.
  // PowerPoint only opens a file that has a master, a layout and a theme, even
  // when no slide uses their content.
  // ---------------------------------------------------------------------------
  async function exportRealPptx(deck) {
    if (!window.JSZip) throw new Error('JSZip missing');
    const zip = new window.JSZip();
    const t = THEMES[deck.theme] || THEMES.dark;
    const W = 9144000; // 10 inches
    const H = Math.round(W / ratioOf(deck));
    const overrides = [];
    const presRels = [];
    const sldIds = [];
    let media = 0, charts = 0, missing = 0;
    const hasNotes = deck.slides.some((s) => String(s.notes || '').trim());

    for (let idx = 0; idx < deck.slides.length; idx++) {
      const sl = deck.slides[idx];
      const n = idx + 1;
      const shapes = [];
      const slideRels = [['rIdLayout', 'slideLayout', '../slideLayouts/slideLayout1.xml']];
      const info = new Map();
      let spId = 2;
      const c = {
        W, H, t, font: deck.font, id: () => spId++,
        image: async (img) => {
          media++;
          zip.file(`ppt/media/image${media}.${img.ext}`, img.b64, { base64: true });
          slideRels.push([`rIdImg${media}`, 'image', `../media/image${media}.${img.ext}`]);
          return `rIdImg${media}`;
        },
        chart: async (ch) => {
          charts++;
          const parts = await chartParts(ch);
          zip.file(`ppt/charts/chart${charts}.xml`, parts.xml);
          zip.file(`ppt/embeddings/Microsoft_Excel_Sheet${charts}.xlsx`, parts.xlsx);
          zip.file(`ppt/charts/_rels/chart${charts}.xml.rels`, relsXml([['rId1', 'package', `../embeddings/Microsoft_Excel_Sheet${charts}.xlsx`]]));
          overrides.push([`charts/chart${charts}`, 'drawingml.chart']);
          slideRels.push([`rIdChart${charts}`, 'chart', `../charts/chart${charts}.xml`]);
          return `rIdChart${charts}`;
        }
      };
      for (const it of [...(sl.back || []), ...sl.items]) {
        const sid = spId;
        const xml = await itemXml(it, c);
        if (!xml) { missing++; continue; }
        shapes.push(xml);
        info.set(it, { sid, sp: xml.startsWith('<p:sp>'), bg: it.type === 'shape' || Boolean(it.bg) });
      }

      const notes = String(sl.notes || '').trim();
      if (notes) {
        slideRels.push(['rIdNotes', 'notesSlide', `../notesSlides/notesSlide${n}.xml`]);
        zip.file(`ppt/notesSlides/notesSlide${n}.xml`, notesXml(notes));
        zip.file(`ppt/notesSlides/_rels/notesSlide${n}.xml.rels`, relsXml([['rId1', 'notesMaster', '../notesMasters/notesMaster1.xml'], ['rId2', 'slide', `../slides/slide${n}.xml`]]));
        overrides.push([`notesSlides/notesSlide${n}`, 'presentationml.notesSlide']);
      }
      zip.file(`ppt/slides/slide${n}.xml`, `${HEAD}<p:sld ${NS}><p:cSld>${themeBgXml(t)}<p:spTree>${GROUP}${shapes.join('')}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>${transitionXml(sl.transition)}${timingXml(sl.items.filter((it) => info.has(it)), (it) => info.get(it))}</p:sld>`);
      zip.file(`ppt/slides/_rels/slide${n}.xml.rels`, relsXml(slideRels));
      overrides.push([`slides/slide${n}`, 'presentationml.slide']);
      presRels.push([`rId${n}`, 'slide', `slides/slide${n}.xml`]);
      sldIds.push(`<p:sldId id="${255 + n}" r:id="rId${n}"/>`);
    }

    const clr = (name, hex) => `<a:${name}><a:srgbClr val="${hexClean(hex)}"/></a:${name}>`;
    const line = '<a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>';
    const solid = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
    const fontSet = `<a:latin typeface="${escXml(deck.font || 'Calibri')}"/><a:ea typeface=""/><a:cs typeface=""/>`;
    const themeXml = `${HEAD}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Toolityy"><a:themeElements><a:clrScheme name="Toolityy">${clr('dk1', '#000000')}${clr('lt1', '#ffffff')}${clr('dk2', t.text)}${clr('lt2', t.bg2)}${clr('accent1', t.accent)}${clr('accent2', '#4f46e5')}${clr('accent3', '#059669')}${clr('accent4', '#d97706')}${clr('accent5', '#dc2626')}${clr('accent6', '#0891b2')}${clr('hlink', '#2563eb')}${clr('folHlink', '#7c3aed')}</a:clrScheme><a:fontScheme name="Toolityy"><a:majorFont>${fontSet}</a:majorFont><a:minorFont>${fontSet}</a:minorFont></a:fontScheme><a:fmtScheme name="Toolityy"><a:fillStyleLst>${solid.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${line.repeat(3)}</a:lnStyleLst><a:effectStyleLst>${'<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${solid.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
    zip.file('ppt/theme/theme1.xml', themeXml);
    zip.file('ppt/slideMasters/slideMaster1.xml', `${HEAD}<p:sldMaster ${NS}><p:cSld>${BG}<p:spTree>${GROUP}</p:spTree></p:cSld>${CLR_MAP}<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>`);
    zip.file('ppt/slideMasters/_rels/slideMaster1.xml.rels', relsXml([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'theme', '../theme/theme1.xml']]));
    zip.file('ppt/slideLayouts/slideLayout1.xml', `${HEAD}<p:sldLayout ${NS} type="blank" preserve="1"><p:cSld name="Vide"><p:spTree>${GROUP}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`);
    zip.file('ppt/slideLayouts/_rels/slideLayout1.xml.rels', relsXml([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']]));
    overrides.push(['slideMasters/slideMaster1', 'presentationml.slideMaster'], ['slideLayouts/slideLayout1', 'presentationml.slideLayout'], ['theme/theme1', 'theme']);
    presRels.push(['rIdMaster', 'slideMaster', 'slideMasters/slideMaster1.xml'], ['rIdTheme', 'theme', 'theme/theme1.xml']);
    if (hasNotes) {
      zip.file('ppt/theme/theme2.xml', themeXml);
      zip.file('ppt/notesMasters/notesMaster1.xml', notesMasterXml());
      zip.file('ppt/notesMasters/_rels/notesMaster1.xml.rels', relsXml([['rId1', 'theme', '../theme/theme2.xml']]));
      overrides.push(['notesMasters/notesMaster1', 'presentationml.notesMaster'], ['theme/theme2', 'theme']);
      presRels.push(['rIdNotesMaster', 'notesMaster', 'notesMasters/notesMaster1.xml']);
    }

    zip.file('[Content_Types].xml', `${HEAD}<Types xmlns="${OX}package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/><Default Extension="gif" ContentType="image/gif"/>${charts ? `<Default Extension="xlsx" ContentType="${CT}spreadsheetml.sheet"/>` : ''}<Override PartName="/ppt/presentation.xml" ContentType="${PPTX_MIME}.main+xml"/>${overrides.map(([p, ct]) => `<Override PartName="/ppt/${p}.xml" ContentType="${CT}${ct}+xml"/>`).join('')}</Types>`);
    zip.file('_rels/.rels', relsXml([['rId1', 'officeDocument', 'ppt/presentation.xml']]));
    zip.file('ppt/presentation.xml', `${HEAD}<p:presentation ${NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rIdMaster"/></p:sldMasterIdLst>${hasNotes ? '<p:notesMasterIdLst><p:notesMasterId r:id="rIdNotesMaster"/></p:notesMasterIdLst>' : ''}<p:sldIdLst>${sldIds.join('')}</p:sldIdLst><p:sldSz cx="${W}" cy="${H}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`);
    zip.file('ppt/_rels/presentation.xml.rels', relsXml(presRels));
    const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', mimeType: PPTX_MIME });
    return { blob, missing, ext: 'pptx', changed: true };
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
  // .pptx -> deck of the editor. Each item keeps where it comes from in `o`:
  // n = position in its parent, v = values at opening. The original file stays
  // in `packages`; saving changes only what differs from `o.v`.
  // ---------------------------------------------------------------------------
  const IMAGE_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml' };
  const KEYS = ['x', 'y', 'w', 'h', 'text', 'size', 'bold', 'italic', 'color', 'align', 'bg', 'font', 'anim', 'chart', 'table'];
  const valuesOf = (it) => { const v = {}; KEYS.forEach((k) => { if (it[k] !== undefined) v[k] = it[k]; }); return JSON.parse(JSON.stringify(v)); };
  const isChanged = (it) => KEYS.some((k) => k !== 'anim' && !same(it[k], it.o.v[k])) || Boolean(it.o.img && !it.part) || (it.children || []).some((c) => c.o && isChanged(c));

  // Paragraphs as shown in the editor. Bullets are written as text.
  function readLines(body, bulleted) {
    let count = 0;
    return kids(body, 'p').map((p) => {
      const text = kids(p).map((c) => (c.localName === 'br' ? '\n' : c.localName === 'r' || c.localName === 'fld' ? (kid(c, 't') || {}).textContent || '' : '')).join('');
      const pp = kid(p, 'pPr');
      const list = kid(pp, 'buAutoNum') ? 'num' : kid(pp, 'buChar') || (bulleted && !kid(pp, 'buNone')) ? 'char' : '';
      const indent = '   '.repeat(num(pp, 'lvl'));
      const prefix = !text.trim() || !list ? '' : list === 'num' ? `${indent}${++count}. ` : `${indent}• `;
      return { p, text, prefix, list };
    });
  }
  const linesText = (lines) => lines.map((l) => l.prefix + l.text).join('\n');

  // Simple entrance animations -> [{ sid, fx, start, dur }]; null when there is anything else.
  function readAnims(timing) {
    const out = [];
    const top = kids(kid(timing, 'tnLst', 'par', 'cTn', 'childTnLst'));
    if (!top.length) return out;
    if (top.length > 1 || attr(kid(top[0], 'cTn'), 'nodeType') !== 'mainSeq') return null;
    const inner = (el) => kids(kid(el, 'cTn', 'childTnLst'));
    for (const click of inner(top[0])) for (const group of inner(click)) for (const el of inner(group)) {
      const c = kid(el, 'cTn');
      const fx = Object.keys(EFFECT_ID).find((k) => String(EFFECT_ID[k]) === attr(c, 'presetID'));
      const start = (/^(click|with|after)Effect$/.exec(attr(c, 'nodeType') || '') || [])[1];
      const targets = deep(el, 'spTgt');
      const sid = attr(targets[0], 'spid');
      if (el.localName !== 'par' || attr(c, 'presetClass') !== 'entr' || !fx || !start || !sid || out.some((x) => x.sid === sid)
        || targets.some((t) => t.children.length || attr(t, 'spid') !== sid) || deep(el, 'par').length
        || Array.from(c.attributes).some((a) => !/^(id|presetID|presetClass|presetSubtype|fill|grpId|nodeType)$/.test(a.localName))
        || (attr(c, 'presetSubtype') || '0') !== (fx === 'fly' ? '4' : '0')
        || kids(c).some((k) => !/^(stCondLst|childTnLst)$/.test(k.localName))
        || kids(kid(c, 'stCondLst')).some((k) => attr(k, 'delay') !== '0')) return null;
      out.push({ sid, fx, start, dur: Math.max(...deep(el, 'cTn').map((x) => num(x, 'dur'))) });
    }
    if (kids(kid(timing, 'bldLst')).some((b) => b.localName !== 'bldP' || (attr(b, 'build') || 'whole') !== 'whole')) return null;
    return out;
  }
  const timingsOf = (sld) => kids(sld).filter((e) => e.localName === 'timing' || (e.localName === 'AlternateContent' && deep(e, 'timing').length));
  const transitionsOf = (sld) => kids(sld).filter((e) => e.localName === 'transition' || (e.localName === 'AlternateContent' && deep(e, 'transition').length));
  function readTransition(sld) {
    const holder = transitionsOf(sld)[0];
    const tr = holder && (holder.localName === 'transition' ? holder : deep(holder, 'transition')[0]);
    const kind = kids(tr).find((c) => !/^(sndAc|extLst)$/.test(c.localName));
    if (!kind) return undefined;
    return { type: TRANSITIONS[kind.localName] ? kind.localName : 'other', dur: num(tr, 'dur') || { slow: 1000, med: 750 }[attr(tr, 'spd')] || 500 };
  }

  async function readRealPptx(buffer) {
    if (!window.JSZip) throw new Error('module ZIP absent');
    const bytes = ArrayBuffer.isView(buffer) ? new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength) : new Uint8Array(buffer);
    if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new Error('cette présentation est protégée par un mot de passe, ou enregistrée dans l’ancien format .ppt');
    const { zip, root, relsOf, presPath } = await openPackage(bytes);
    const warnings = [];
    const fonts = [];
    const pres = await root(presPath);
    if (!pres || pres.localName !== 'presentation') throw new Error('ce fichier n’est pas une présentation PowerPoint');
    if (Object.keys(zip.files).some((n) => /^_xmlsignatures\//i.test(n))) warnings.push('signature numérique (elle ne sera plus valable après une modification)');
    const presRels = await relsOf(presPath);
    const W = num(kid(pres, 'sldSz'), 'cx') || 12192000, H = num(kid(pres, 'sldSz'), 'cy') || 6858000;
    const PX = 960 / W; // the editor counts in pixels on a page 960 pixels wide
    const media = {};
    const backs = {};

    // Everything needed to read the shapes of a part (slide, layout or master).
    const reader = async (part, layoutPath, masterPath) => {
      const rels = await relsOf(part);
      const layout = await root(layoutPath), master = await root(masterPath);
      const theme = await root(masterPath && linked(await relsOf(masterPath), 'theme'));
      const scheme = {};
      kids(kid(theme, 'themeElements', 'clrScheme')).forEach((c) => { scheme[c.localName] = attr(kid(c), 'lastClr') || attr(kid(c, 'srgbClr'), 'val'); });
      const map = { bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2' };
      Array.from((kid(master, 'clrMap') || { attributes: [] }).attributes).forEach((a) => { map[a.localName] = a.value; });
      const themeFont = (face) => { const m = /^\+(mj|mn)-lt$/.exec(face || ''); return m ? attr(kid(theme, 'themeElements', 'fontScheme', m[1] === 'mj' ? 'majorFont' : 'minorFont', 'latin'), 'typeface') : face; };
      const clrEl = (fill) => kids(fill).find((x) => /Clr$/.test(x.localName));
      const color = (fill) => {
        const c = clrEl(fill);
        if (!c) return null;
        let hex = c.localName === 'srgbClr' ? attr(c, 'val') : c.localName === 'sysClr' ? attr(c, 'lastClr') : c.localName === 'schemeClr' ? scheme[map[attr(c, 'val')] || attr(c, 'val')]
          : c.localName === 'prstClr' ? { black: '000000', white: 'ffffff', red: 'ff0000', blue: '0000ff', green: '008000', yellow: 'ffff00' }[attr(c, 'val')] : null;
        if (!/^[0-9a-f]{6}$/i.test(hex || '')) return null;
        const mod = ((num(kid(c, 'lumMod'), 'val') || 100000) * (num(kid(c, 'shade'), 'val') || 100000)) / 100000, off = num(kid(c, 'lumOff'), 'val');
        if (mod !== 100000 || off) hex = [0, 2, 4].map((i) => Math.min(255, Math.round((parseInt(hex.slice(i, i + 2), 16) * mod + 255 * off) / 100000)).toString(16).padStart(2, '0')).join('');
        return `#${hex.toLowerCase()}`;
      };
      const solid = (pr) => {
        const s = kid(pr, 'solidFill');
        if (s) return color(s);
        const g = kid(pr, 'gradFill', 'gsLst', 'gs');
        return g ? color(g) : null;
      };
      // Colours of a fill, as properties of an item.
      const fillOf = (pr) => {
        const bg = solid(pr);
        if (!bg) return null;
        const g = kid(pr, 'gradFill');
        const stops = kids(kid(g, 'gsLst'), 'gs');
        const alpha = kid(clrEl(kid(pr, 'solidFill')), 'alpha');
        return { bg, ...(alpha ? { bgA: num(alpha, 'val') / 100000 } : {}), ...(stops.length > 1 ? { bg2: color(stops[stops.length - 1]) || bg, ang: num(kid(g, 'lin'), 'ang') / 60000 + 90 } : {}) };
      };
      const picture = async (blip) => {
        const r = rels[attr(blip, 'embed')];
        const f = r && !r.external && zip.file(r.path);
        const mime = r && IMAGE_MIME[r.path.split('.').pop().toLowerCase()];
        if (!f || !mime) return null;
        if (!media[r.path]) media[r.path] = `data:${mime};base64,${await f.async('base64')}`;
        return { src: media[r.path], part: r.path };
      };
      const phOf = (sp) => deep(kid(sp, 'nvSpPr') || kid(sp, 'nvPicPr') || kid(sp, 'nvGraphicFramePr'), 'ph')[0] || null;
      const inherited = (ph) => {
        if (!ph) return [];
        const type = attr(ph, 'type') || 'body', idx = attr(ph, 'idx');
        const alike = (t) => t === type || (/itle$/.test(t) && /itle$/.test(type) && t !== 'subTitle' && type !== 'subTitle');
        return [layout, master].map((r) => {
          const all = kids(kid(r, 'cSld', 'spTree'), 'sp').map((sp) => [sp, phOf(sp)]).filter((x) => x[1]);
          const hit = (idx && all.find(([, p]) => attr(p, 'idx') === idx)) || all.find(([, p]) => alike(attr(p, 'type') || 'body'))
            || (type === 'subTitle' && all.find(([, p]) => (attr(p, 'type') || 'body') === 'body'));
          return hit ? hit[0] : null;
        }).filter(Boolean);
      };
      // tr: origin and size of the parent, in its own units; ax/ay: its size on the slide.
      const TOP = { ox: 0, oy: 0, w: W, h: H, ax: 1, ay: 1 };
      const boxOf = (x, tr, thin) => {
        const off = kid(x, 'off'), ext = kid(x, 'ext');
        if (!off || !ext) return null;
        return {
          x: (num(off, 'x') - tr.ox) / tr.w, y: (num(off, 'y') - tr.oy) / tr.h,
          w: Math.max(thin ? 0 : 0.01, num(ext, 'cx') / tr.w), h: Math.max(thin ? 0 : 0.005, num(ext, 'cy') / tr.h)
        };
      };

      const textOf = (el, parents, isTitle) => {
        const body = kid(el, 'txBody');
        const paras = kids(body, 'p');
        const runs = [...deep(body, 'r'), ...deep(body, 'fld')];
        const main = runs.reduce((a, r) => (!a || (kid(r, 't') || { textContent: '' }).textContent.length > (kid(a, 't') || { textContent: '' }).textContent.length ? r : a), null);
        const lists = [body, ...parents.map((p) => kid(p, 'txBody'))].map((b) => kid(b, 'lstStyle', 'lvl1pPr'));
        lists.push(kid(master, 'txStyles', isTitle ? 'titleStyle' : phOf(el) ? 'bodyStyle' : 'otherStyle', 'lvl1pPr'));
        const defs = [kid(main, 'rPr') || kid(paras[0], 'endParaRPr'), ...lists.map((l) => kid(l, 'defRPr'))];
        const first = (get, from = defs) => { for (const d of from) { const v = d && get(d); if (v !== null && v !== undefined && v !== '') return v; } return null; };
        const pt = (Number(first((d) => attr(d, 'sz'))) || (isTitle ? 4400 : 1800)) / 100;
        const scale = (num(kid(body, 'bodyPr', 'normAutofit'), 'fontScale') || 100000) / 100000;
        const face = first((d) => attr(kid(d, 'latin'), 'typeface'));
        if (face && !face.startsWith('+') && !fonts.includes(face)) fonts.push(face);
        const algn = kids(paras[0], 'pPr').map((p) => attr(p, 'algn'))[0] || lists.map((l) => attr(l, 'algn')).find(Boolean);
        const bulleted = !isTitle && lists.some((l) => kid(l, 'buChar') || kid(l, 'buAutoNum'));
        const prs = [body, ...parents.map((p) => kid(p, 'txBody'))].map((b) => kid(b, 'bodyPr'));
        const inset = (n, d) => { const p = prs.find((x) => attr(x, n) !== null); return Math.round((p ? num(p, n) : d) * PX * 100) / 100; };
        const pad = [inset('lIns', 91440), inset('tIns', 45720), inset('rIns', 91440), inset('bIns', 45720)];
        const anchor = prs.map((p) => attr(p, 'anchor')).find(Boolean);
        const font = themeFont(face || (isTitle ? '+mj-lt' : '+mn-lt'));
        return {
          text: linesText(readLines(body, bulleted)),
          size: Math.max(6, Math.round(pt * scale * 12700 * PX)),
          bold: first((d) => attr(d, 'b')) === '1', italic: first((d) => attr(d, 'i')) === '1',
          color: first(solid, defs.slice(0, 2)) || color(kid(el, 'style', 'fontRef')) || first(solid) || (scheme[map.tx1] ? `#${scheme[map.tx1].toLowerCase()}` : '#0f172a'),
          align: { ctr: 'center', r: 'right' }[algn] || 'left',
          ...(font ? { font } : {}),
          ...(pad.some(Boolean) ? { pad } : {}),
          ...(anchor === 'ctr' ? { valign: 'middle' } : anchor === 'b' ? { valign: 'bottom' } : {}),
          ...(deep(body, 'fld').length ? { locked: true } : {}),
          o: { pt, ...(bulleted ? { bu: true } : {}) }
        };
      };

      const chartOf = async (rid) => {
        const space = rels[rid] && !rels[rid].external && (await root(rels[rid].path));
        const plots = kids(kid(space, 'chart', 'plotArea')).filter((e) => /Chart$/.test(e.localName));
        const p = plots[0];
        const kind = p && { barChart: 'bar', lineChart: 'line', pieChart: 'pie' }[p.localName];
        if (!kind || plots.length > 1 || attr(kid(p, 'barDir'), 'val') === 'bar' || /tacked/.test(attr(kid(p, 'grouping'), 'val') || '')) return null;
        const pts = (ref) => { const out = []; deep(ref, 'pt').forEach((x) => { out[num(x, 'idx')] = (kid(x, 'v') || {}).textContent || ''; }); return Array.from(out, (v) => v || ''); };
        const sers = kids(p, 'ser');
        const cats = pts(kid(sers[0], 'cat'));
        const series = sers.map((s, i) => ({ name: pts(kid(s, 'tx'))[0] || `Série ${i + 1}`, vals: pts(kid(s, 'val')).map(Number) }));
        const n = Math.max(cats.length, ...series.map((s) => s.vals.length));
        if (!series.length || !n || n > 60 || series.length > 12) return null;
        while (cats.length < n) cats.push(String(cats.length + 1));
        const accents = [1, 2, 3, 4, 5, 6].map((i) => scheme[`accent${i}`]).map((c, i) => (c ? `#${c.toLowerCase()}` : CHART_COLORS[i]));
        const own = kind === 'pie' ? kids(sers[0], 'dPt') : sers;
        const count = kind === 'pie' ? n : series.length;
        const colors = Array.from({ length: Math.max(count, 1) }, (_, i) => (own[i] && (solid(kid(own[i], 'spPr')) || solid(kid(own[i], 'spPr', 'ln')))) || accents[i % 6]);
        return { kind, title: deep(kid(space, 'chart', 'title'), 't').map((x) => x.textContent).join(''), cats, series, colors };
      };

      const toItem = async (el, n, tr) => {
        const finish = (it, extra) => {
          const { o, ...rest } = it;
          const out = { id: uid(), ...rest };
          out.o = { n, ...o, ...extra };
          out.o.v = valuesOf(out);
          return out;
        };
        const fallbackBox = { x: 0.06, y: 0.28, w: 0.88, h: 0.62 };
        const object = (kind, label, box, more) => finish({ type: 'object', kind, label, ...(box || fallbackBox), ...more });
        switch (el.localName) {
          case 'sp': case 'cxnSp': {
            const ph = phOf(el);
            const type = (ph && attr(ph, 'type')) || '';
            const parents = inherited(ph);
            const pr = kid(el, 'spPr');
            const own = kid(pr, 'xfrm');
            const geom = attr(kid(pr, 'prstGeom'), 'prst') || (kid(pr, 'custGeom') ? 'custom' : el.localName === 'cxnSp' ? 'line' : 'rect');
            const isLine = /^(line|straightConnector1|bentConnector\d|curvedConnector\d)$/.test(geom);
            const box = boxOf(own, tr, isLine) || parents.map((p) => boxOf(kid(p, 'spPr', 'xfrm'), TOP)).find(Boolean)
              || (/itle/.test(type) ? { x: 0.06, y: 0.08, w: 0.88, h: 0.16 } : fallbackBox);
            const rot = num(own, 'rot') / 60000;
            const styled = (name) => { const r = kid(el, 'style', name); return r && attr(r, 'idx') !== '0' ? color(r) : null; };
            const ln = kid(pr, 'ln');
            const line = kid(ln, 'noFill') ? null : solid(ln) || styled('lnRef');
            const lw = line ? { lw: Math.max(0.5, (num(ln, 'w') || 9525) * PX) } : {};
            const base = { ...box, ...(rot ? { rot } : {}) };
            if (isLine) return finish({ type: 'shape', ...base, geom: 'line', bg: line || '#64748b', ...lw, ...((attr(own, 'flipV') === '1') !== (attr(own, 'flipH') === '1') ? { flip: true } : {}) });
            const layoutFill = parents.map((p) => fillOf(kid(p, 'spPr'))).find(Boolean);
            const themed = styled('fillRef');
            const fill = kid(pr, 'noFill') ? null : fillOf(pr) || (themed && { bg: themed }) || layoutFill;
            const min = Math.min(box.w * tr.ax * 960, (box.h * tr.ay * 960 * H) / W);
            const adj = /val (\d+)/.exec(attr(deep(kid(pr, 'prstGeom'), 'gd')[0], 'fmla') || '');
            const look = {
              ...(POLYGONS[geom] || geom === 'ellipse' ? { geom } : {}),
              radius: geom === 'roundRect' ? Math.round((min * (adj ? Number(adj[1]) : 16667)) / 100000) : 0,
              ...(line ? { line, ...lw } : {})
            };
            const pic = kid(pr, 'blipFill') ? await picture(kid(pr, 'blipFill', 'blip')) : null;
            const hasText = kids(kid(el, 'txBody'), 'p').some((p) => p.textContent.trim());
            if (!hasText && !ph && (fill || line || pic)) return finish({ type: 'shape', ...base, bg: 'transparent', ...fill, ...look, ...pic });
            const hint = { title: 'Titre', ctrTitle: 'Titre', subTitle: 'Sous-titre', pic: 'Emplacement d’image', chart: 'Emplacement de graphique', tbl: 'Emplacement de tableau', media: 'Emplacement de média', dgm: 'Emplacement de schéma' }[type] || 'Texte';
            return finish({
              type: 'text', ...base, ...fill, ...look, ...pic, ...textOf(el, parents, /^(title|ctrTitle)$/.test(type)),
              ...(hasText ? {} : { hint, ...(/^(pic|chart|tbl|media|dgm)$/.test(type) ? { locked: true } : {}) }),
              ...(/^(dt|ftr|sldNum)$/.test(type) ? { foot: true } : {})
            });
          }
          case 'pic': {
            const own = kid(el, 'spPr', 'xfrm');
            const box = boxOf(own, tr) || inherited(phOf(el)).map((p) => boxOf(kid(p, 'spPr', 'xfrm'), TOP)).find(Boolean) || fallbackBox;
            const rot = num(own, 'rot') / 60000;
            const pic = await picture(kid(el, 'blipFill', 'blip'));
            const src = kid(el, 'blipFill', 'srcRect');
            const crop = ['l', 't', 'r', 'b'].map((k) => num(src, k) / 100000);
            const look = { fit: 'fill', ...pic, ...(rot ? { rot } : {}), ...(crop.some(Boolean) ? { crop } : {}) };
            const nv = kid(el, 'nvPicPr');
            if (deep(nv, 'videoFile').length || deep(nv, 'audioFile').length || deep(nv, 'wavAudioFile').length || deep(nv, 'media').length) return object('media', deep(nv, 'audioFile').length || deep(nv, 'wavAudioFile').length ? 'Son' : 'Vidéo', box, look);
            return pic ? finish({ type: 'image', ...box, ...look }, { img: true }) : object('image', 'Image (format non affichable ici)', box);
          }
          case 'grpSp': {
            const x = kid(el, 'grpSpPr', 'xfrm');
            const co = kid(x, 'chOff'), ce = kid(x, 'chExt');
            const box = boxOf(x, tr) || { x: 0, y: 0, w: 1, h: 1 };
            const inner = { ox: num(co, 'x'), oy: num(co, 'y'), w: num(ce, 'cx') || num(kid(x, 'ext'), 'cx') || W, h: num(ce, 'cy') || num(kid(x, 'ext'), 'cy') || H, ax: tr.ax * box.w, ay: tr.ay * box.h };
            const children = [];
            for (const [i, c] of kids(el).entries()) { const it = await toItem(c, i, inner); if (it) children.push(it); }
            const rot = num(x, 'rot') / 60000;
            return object('group', 'Groupe', box, { children, ...(rot ? { rot } : {}) });
          }
          case 'graphicFrame': {
            const box = boxOf(kid(el, 'xfrm'), tr);
            const tbl = deep(el, 'tbl')[0];
            if (tbl) {
              const widths = kids(kid(tbl, 'tblGrid'), 'gridCol').map((c) => num(c, 'w')), rows = kids(tbl, 'tr');
              const sumW = widths.reduce((a, b) => a + b, 0) || 1, sumH = rows.reduce((a, r) => a + num(r, 'h'), 0);
              return finish({
                type: 'table', ...(box || fallbackBox), table: {
                  cols: widths.map((w) => w / sumW),
                  rows: rows.map((r) => ({
                    h: sumH ? num(r, 'h') / sumH : 1 / rows.length,
                    cells: kids(r, 'tc').map((c) => {
                      const t = textOf(c, [], false);
                      const bg = solid(kid(c, 'tcPr'));
                      return { t: linesText(readLines(kid(c, 'txBody'))), size: t.size, bold: t.bold, color: t.color, align: t.align, ...(bg ? { bg } : {}), ...(num(c, 'gridSpan') > 1 ? { span: num(c, 'gridSpan') } : {}), ...(attr(c, 'hMerge') === '1' || attr(c, 'vMerge') === '1' ? { skip: true } : {}) };
                    })
                  }))
                }
              });
            }
            const ref = deep(el, 'chart')[0];
            if (ref) {
              const chart = await chartOf(attr(ref, 'id'));
              const mine = /^Graphique Toolityy/.test(attr(kid(el, 'nvGraphicFramePr', 'cNvPr'), 'name') || '');
              const ink = scheme[map.tx1] ? `#${scheme[map.tx1].toLowerCase()}` : '#334155';
              const own = chart && deep(kid(await root(rels[attr(ref, 'id')].path), 'txPr'), 'defRPr')[0];
              return chart ? finish({ type: 'chart', ...(box || fallbackBox), chart, ink: solid(own) || ink, ...(mine ? { mine } : {}) }) : object('chart', 'Graphique', box);
            }
            if (deep(el, 'relIds').length) return object('smartart', 'Schéma SmartArt', box);
            const pic = deep(el, 'blip')[0] && (await picture(deep(el, 'blip')[0]));
            return object('ole', 'Objet incorporé', box, pic ? { ...pic, fit: 'fill' } : {});
          }
          case 'contentPart': return object('ink', 'Écriture manuscrite', boxOf(kid(el, 'xfrm'), tr));
          case 'AlternateContent': {
            const wanted = kid(kid(el, 'Choice')), other = kid(kid(el, 'Fallback'));
            const seen = wanted && (await toItem(wanted, 0, tr));
            const spare = other && (await toItem(other, 0, tr));
            const ref = seen || spare;
            if (!ref) return null;
            const isNew = /chartex/i.test(attr(deep(el, 'graphicData')[0], 'uri') || '');
            const label = isNew ? 'Graphique' : wanted && wanted.localName === 'sp' ? 'Équation ou forme spéciale' : ref.label || 'Objet PowerPoint';
            const shown = !isNew && [spare, seen].find((i) => i && (i.type !== 'object' || i.src || i.children));
            const strip = ({ o, ...i }) => ({ ...i, locked: true, ...(i.children ? { children: i.children.map(strip) } : {}) });
            return object('special', label, { x: ref.x, y: ref.y, w: ref.w, h: ref.h }, shown ? { children: [{ ...strip(shown), x: 0, y: 0, w: 1, h: 1 }] } : {});
          }
          default: return null;
        }
      };
      return { rels, toItem, phOf, TOP, fillOf, color, picture };
    };

    // What is behind the slide: background and drawings of the master and the layout. Not editable.
    const backOf = async (sld, path, layoutPath, masterPath, own) => {
      const parts = [[sld, path], [await root(layoutPath), layoutPath], [await root(masterPath), masterPath]];
      const back = [];
      const full = { x: 0, y: 0, w: 1, h: 1 };
      let fill = { bg: '#ffffff' };
      for (const [r, part] of parts) {
        const bg = kid(r, 'cSld', 'bg');
        if (!bg) continue;
        const rd = part === path ? own : await reader(part, layoutPath, masterPath);
        const blip = deep(bg, 'blip')[0];
        const pic = blip && (await rd.picture(blip));
        if (pic) back.push({ id: uid(), type: 'image', ...full, fit: 'fill', ...pic });
        else { const c = rd.color(kid(bg, 'bgRef')); fill = rd.fillOf(kid(bg, 'bgPr')) || (c ? { bg: c } : fill); }
        break;
      }
      back.unshift({ id: uid(), type: 'shape', ...full, ...fill, radius: 0 });
      const [, lay, mas] = parts;
      const hides = (r) => attr(r, 'showMasterSp') === '0';
      if (hides(sld)) return back;
      for (const [r, part] of [...(hides(lay[0]) ? [] : [mas]), lay]) {
        if (!r) continue;
        const rd = await reader(part, layoutPath, masterPath);
        for (const [n, el] of kids(kid(r, 'cSld', 'spTree')).entries()) {
          if (rd.phOf(el)) continue;
          const it = await rd.toItem(el, n, rd.TOP);
          if (it) { const strip = ({ o, ...i }) => ({ ...i, ...(i.children ? { children: i.children.map(strip) } : {}) }); back.push(strip(it)); }
        }
      }
      return back;
    };

    const slides = [];
    for (const ref of kids(kid(pres, 'sldIdLst'), 'sldId')) {
      const rid = (relAttrs(ref)[0] || {}).value;
      const path = presRels[rid] && presRels[rid].path;
      const sld = await root(path);
      if (!sld) throw new Error(`diapositive ${slides.length + 1} introuvable`);
      const rels = await relsOf(path);
      const layoutPath = linked(rels, 'slideLayout');
      const masterPath = layoutPath && linked(await relsOf(layoutPath), 'slideMaster');
      const rd = await reader(path, layoutPath, masterPath);
      const plain = !kid(sld, 'cSld', 'bg') && attr(sld, 'showMasterSp') !== '0';
      const back = (plain && backs[layoutPath]) || (await backOf(sld, path, layoutPath, masterPath, rd));
      if (plain) backs[layoutPath] = back;

      const items = [];
      const bySid = {};
      for (const [n, el] of kids(kid(sld, 'cSld', 'spTree')).entries()) {
        const it = await rd.toItem(el, n, rd.TOP);
        if (!it) continue;
        items.push(it);
        const nv = deep(el, 'cNvPr')[0];
        if (nv) bySid[attr(nv, 'id')] = it;
      }
      const timing = timingsOf(sld);
      const anims = timing.length === 1 && timing[0].localName === 'timing' ? readAnims(timing[0]) : timing.length ? null : [];
      const complex = !anims || anims.some((a) => !bySid[a.sid]);
      if (!complex) anims.forEach((a, n) => { const it = bySid[a.sid]; it.anim = { fx: a.fx, start: a.start, dur: a.dur, n }; it.o.v.anim = { ...it.anim }; });

      const transition = readTransition(sld);
      const notesEl = await root(linked(rels, 'notesSlide'));
      const notesSp = kids(kid(notesEl, 'cSld', 'spTree'), 'sp').find((sp) => attr(rd.phOf(sp), 'type') === 'body');
      const notes = linesText(readLines(kid(notesSp, 'txBody'))).trim();
      slides.push({
        id: uid(), notes, items, back,
        ...(transition ? { transition } : {}), ...(complex ? { complex: true } : {}), ...(attr(sld, 'show') === '0' ? { hidden: true } : {}),
        o: { part: path, ns: items.map((it) => it.o.n), notes, ...(transition ? { tr: { ...transition } } : {}), ...(complex ? { complex: true } : {}) }
      });
    }
    const pkg = uid();
    packages.set(pkg, bytes);
    if (!slides.length) slides.push({ id: uid(), notes: '', items: [], back: [{ id: uid(), type: 'shape', x: 0, y: 0, w: 1, h: 1, bg: '#ffffff', radius: 0 }] });
    return { deck: { theme: 'blue', pkg, ratio: W / H, slides }, warnings, fonts };
  }

  // Images left out of a draft are read again from the original file.
  const eachItem = (deck, fn) => {
    const walk = (list) => (list || []).forEach((it) => { fn(it); walk(it.children); });
    deck.slides.forEach((s) => { walk(s.back); walk(s.items); });
  };
  async function refillImages(deck) {
    const { zip } = await openPackage(packages.get(deck.pkg));
    const todo = {};
    eachItem(deck, (it) => { if (it.part && !it.src) (todo[it.part] = todo[it.part] || []).push(it); });
    for (const part of Object.keys(todo)) {
      const f = zip.file(part);
      const src = f ? `data:${IMAGE_MIME[part.split('.').pop().toLowerCase()]};base64,${await f.async('base64')}` : '';
      todo[part].forEach((it) => { it.src = src; });
    }
  }

  // ---------------------------------------------------------------------------
  // Changes inside the original XML
  // ---------------------------------------------------------------------------
  const FILLS = ['noFill', 'solidFill', 'gradFill', 'blipFill', 'pattFill', 'grpFill'];
  const ORDER = {
    rPr: ['ln', ...FILLS, 'effectLst', 'effectDag', 'highlight', 'uLnTx', 'uLn', 'uFillTx', 'uFill', 'latin', 'ea', 'cs', 'sym', 'hlinkClick', 'hlinkMouseOver', 'rtl', 'extLst'],
    pPr: ['lnSpc', 'spcBef', 'spcAft', 'buClrTx', 'buClr', 'buSzTx', 'buSzPct', 'buSzPts', 'buFontTx', 'buFont', 'buNone', 'buAutoNum', 'buChar', 'buBlip', 'tabLst', 'defRPr', 'extLst'],
    spPr: ['xfrm', 'custGeom', 'prstGeom', ...FILLS, 'ln', 'effectLst', 'effectDag', 'scene3d', 'sp3d', 'extLst'],
    ln: [...FILLS, 'prstDash', 'custDash', 'round', 'bevel', 'miter', 'headEnd', 'tailEnd', 'extLst']
  };
  const put = (parent, node, order) => {
    const at = order.indexOf(node.localName);
    parent.insertBefore(node, kids(parent).find((c) => order.indexOf(c.localName) > at) || null);
    return node;
  };
  // Element of the same family as `near` (same namespace and prefix).
  const make = (near, name, attrs = {}) => {
    const el = near.ownerDocument.createElementNS(near.namespaceURI, (near.prefix ? `${near.prefix}:` : '') + name);
    Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
    return el;
  };
  const nbsp = (s) => s.replace(/\u00a0/g, ' ');

  function setRunText(run, text) {
    let last = run;
    text.split('\n').forEach((piece, i) => {
      let el = run;
      if (i) {
        const br = make(run, 'br');
        const pr = kid(run, 'rPr');
        if (pr) br.appendChild(pr.cloneNode(true));
        el = run.cloneNode(true);
        last.after(br, el);
        last = el;
      }
      let t = kid(el, 't');
      if (!t) t = el.appendChild(make(el, 't'));
      t.textContent = piece;
    });
  }

  // New text of a paragraph: only the runs touched by the change are rewritten.
  function setPara(p, next) {
    const segs = kids(p).filter((c) => /^(r|br|fld)$/.test(c.localName)).map((el) => ({ el, s: el.localName === 'br' ? '\n' : (kid(el, 't') || {}).textContent || '' }));
    const old = segs.map((g) => g.s).join('');
    if (nbsp(old) === nbsp(next)) return;
    const eq = (a, b) => a === b || (a === '\u00a0' && b === ' ');
    let from = 0, tail = 0;
    while (from < Math.min(old.length, next.length) && eq(old[from], next[from])) from++;
    while (tail < Math.min(old.length, next.length) - from && eq(old[old.length - 1 - tail], next[next.length - 1 - tail])) tail++;
    const to = old.length - tail, added = next.slice(from, next.length - tail);
    let pos = 0;
    segs.forEach((g) => { g.a = pos; pos += g.s.length; g.b = pos; });
    const runs = segs.filter((g) => g.el.localName === 'r');
    let target = runs.find((g) => g.b > from && g.a < to) || runs.find((g) => g.a < from && g.b >= from) || runs.find((g) => g.a === from) || null;
    if (!target && added) {
      const near = segs.find((g) => g.b >= from) || segs[segs.length - 1];
      const run = make(p, 'r');
      const end = kid(p, 'endParaRPr');
      const pr = near && kid(near.el, 'rPr');
      const rp = make(p, 'rPr');
      Array.from(((pr || end) || rp).attributes).forEach((x) => rp.setAttribute(x.name, x.value));
      kids(pr || end).forEach((c) => rp.appendChild(c.cloneNode(true)));
      run.appendChild(rp);
      const before = segs.find((g) => g.a >= from);
      p.insertBefore(run, before ? before.el : end);
      target = { el: run, s: null, a: from, b: from };
      segs.push(target);
    }
    let spare = null;
    segs.forEach((g) => {
      const s = g.s || '', cut = (v) => Math.max(0, Math.min(s.length, v - g.a));
      const text = s.slice(0, cut(from)) + (g === target ? added : '') + s.slice(cut(to));
      if (text === g.s) return;
      if (!text) { spare = spare || kid(g.el, 'rPr'); g.el.remove(); } else if (g.el.localName === 'fld') kid(g.el, 't').textContent = text;
      else if (g.el.localName === 'r') setRunText(g.el, text);
    });
    // An empty paragraph keeps the size and colour of what it contained.
    if (spare && !kid(p, 'endParaRPr') && !kids(p).some((c) => /^(r|br|fld)$/.test(c.localName))) {
      const end = make(p, 'endParaRPr');
      Array.from(spare.attributes).forEach((x) => end.setAttribute(x.name, x.value));
      kids(spare).forEach((c) => end.appendChild(c.cloneNode(true)));
      p.appendChild(end);
    }
  }

  function setText(body, text, bulleted) {
    const old = readLines(body, bulleted);
    const lines = cleanText(text).split('\n');
    const alike = (l, at) => { const ls = (l.prefix + l.text).split('\n'); return at >= 0 && ls.every((s, k) => at + k < lines.length && nbsp(s) === nbsp(lines[at + k])) ? ls.length : 0; };
    const size = (l) => l.text.split('\n').length;
    let a = 0, i = 0, b = old.length, j = lines.length;
    while (a < b) { const n = alike(old[a], i); if (!n) break; i += n; a++; }
    while (b > a && j - size(old[b - 1]) >= i && alike(old[b - 1], j - size(old[b - 1]))) { b--; j -= size(old[b]); }
    const mid = lines.slice(i, j), olds = old.slice(a, b);
    const next = old[b] ? old[b].p : null;
    const model = olds[olds.length - 1] || old[a - 1] || old[b];
    const spare = model && model.p.cloneNode(true);
    const write = (p, list, s) => {
      const mark = list && /^\s*(?:•|\d+\.) /.exec(s);
      if (list && !mark && s.trim()) {
        let pr = kid(p, 'pPr');
        if (!pr) { pr = make(p, 'pPr'); p.insertBefore(pr, p.firstChild); }
        kids(pr).filter((c) => /^(buNone|buAutoNum|buChar|buBlip)$/.test(c.localName)).forEach((c) => c.remove());
        put(pr, make(pr, 'buNone'), ORDER.pPr);
      }
      setPara(p, mark ? s.slice(mark[0].length) : s);
    };
    olds.forEach((l) => { if (mid.length) write(l.p, l.list, mid.splice(0, size(l)).join('\n')); else l.p.remove(); });
    mid.forEach((s) => {
      const p = spare ? spare.cloneNode(true) : body.ownerDocument.createElementNS(kids(body)[0] ? kids(body)[0].namespaceURI : `${OX}drawingml/2006/main`, 'a:p');
      body.insertBefore(p, next);
      write(p, model && model.list, s);
    });
    if (!kids(body, 'p').length && spare) { setPara(spare, ''); body.appendChild(spare); }
    return kids(body, 'p').length;
  }

  function setFill(pr, hex, order) {
    const old = kids(pr).find((c) => FILLS.includes(c.localName));
    const alpha = deep(kid(pr, 'solidFill'), 'alpha')[0];
    const near = pr.namespaceURI.includes('drawingml') ? pr : kids(pr).find((c) => c.namespaceURI.includes('drawingml'));
    const a = (name) => (near ? make(near, name) : pr.ownerDocument.createElementNS(pr.namespaceURI.replace('presentationml', 'drawingml'), `a:${name}`));
    const fill = a('solidFill'), c = a('srgbClr');
    c.setAttribute('val', hexClean(hex));
    if (alpha) c.appendChild(alpha.cloneNode(true));
    fill.appendChild(c);
    if (old) old.remove();
    put(pr, fill, order);
  }

  function setTextStyle(body, it, v, pt) {
    const props = [];
    ['r', 'fld', 'br'].forEach((n) => deep(body, n).forEach((r) => {
      let pr = kid(r, 'rPr');
      if (!pr) { pr = make(r, 'rPr'); r.insertBefore(pr, r.firstChild); }
      props.push(pr);
    }));
    kids(body, 'p').forEach((p) => {
      let end = kid(p, 'endParaRPr');
      if (!end && !kid(p, 'r')) end = p.appendChild(make(p, 'endParaRPr'));
      if (end) props.push(end);
      if (it.align !== v.align) {
        let pp = kid(p, 'pPr');
        if (!pp) { pp = make(p, 'pPr'); p.insertBefore(pp, p.firstChild); }
        pp.setAttribute('algn', { center: 'ctr', right: 'r' }[it.align] || 'l');
      }
    });
    const k = it.size / v.size;
    props.forEach((pr) => {
      if (it.size !== v.size) pr.setAttribute('sz', String(Math.max(100, Math.min(400000, Math.round(((Number(attr(pr, 'sz')) || pt * 100) * k) / 50) * 50))));
      if (it.bold !== v.bold) pr.setAttribute('b', it.bold ? '1' : '0');
      if (it.italic !== v.italic) pr.setAttribute('i', it.italic ? '1' : '0');
      if (it.color !== v.color) setFill(pr, it.color, ORDER.rPr);
    });
  }
  function setFont(el, font) {
    ['rPr', 'endParaRPr'].forEach((n) => deep(el, n).forEach((pr) => {
      const old = kid(pr, 'latin');
      if (old) old.remove();
      put(pr, make(pr, 'latin', { typeface: font }), ORDER.rPr);
    }));
  }

  // Removes the animations of shapes (or paragraphs) that no longer exist.
  function cleanTiming(holder, gone, paras) {
    const timing = holder.localName === 'timing' ? holder : null;
    const drop = (el) => {
      while (el) {
        const list = el.parentNode;
        el.remove();
        if (!list || !/TnLst$|^tnLst$/.test(list.localName || '') || list.children.length) return;
        if (list.localName !== 'childTnLst') { list.remove(); return; }
        el = list.parentNode.parentNode;
      }
    };
    deep(holder, 'spTgt').forEach((t) => {
      if (!holder.contains(t)) return;
      const sid = attr(t, 'spid'), rg = kid(t, 'txEl', 'pRg'), max = paras.get(sid);
      const lost = gone.has(sid) || (rg && max !== undefined && num(rg, 'st') >= max);
      if (!lost) { if (rg && max !== undefined && num(rg, 'end') >= max) rg.setAttribute('end', String(max - 1)); return; }
      let n = t;
      while (n && n !== holder && !/^(par|seq|excl|video|audio)$/.test(n.localName)) n = n.parentNode;
      if (n && n !== holder) drop(n);
    });
    deep(holder, 'bldLst').forEach((list) => {
      const left = new Set(deep(list.parentNode, 'spTgt').map((t) => attr(t, 'spid')));
      kids(list).forEach((b) => { if (gone.has(attr(b, 'spid')) || (paras.has(attr(b, 'spid')) && !left.has(attr(b, 'spid')))) b.remove(); });
      if (!list.children.length) list.remove();
    });
    if (!deep(holder, 'tnLst').length && (timing || !deep(holder, 'spTgt').length)) holder.remove();
  }

  // ---------------------------------------------------------------------------
  // Saving an opened .pptx: the original file, with only the changes made here.
  // ---------------------------------------------------------------------------
  // Parts that a copied slide uses together with the original one.
  const SHARED = /^(image|media|video|audio|slideLayout|slideMaster|notesMaster|theme|hyperlink|slide|font)$/;
  async function patchPptx(deck) {
    const bytes = packages.get(deck.pkg);
    const { zip, docs, doc, root, relsOf, presPath } = await openPackage(bytes);
    const dirty = new Set();
    const created = new Set();
    const t = THEMES[deck.theme] || THEMES.blue;
    let missing = 0;
    const pres = await root(presPath);
    const strict = pres.namespaceURI.includes('purl.oclc.org');
    const fix = (s) => (strict ? s.replace(/http:\/\/schemas\.openxmlformats\.org\/(officeDocument\/2006|drawingml\/2006|presentationml\/2006)\//g, (_, f) => `http://purl.oclc.org/ooxml/${f.split('/')[0]}/`) : s);
    const W = num(kid(pres, 'sldSz'), 'cx') || 12192000, H = num(kid(pres, 'sldSz'), 'cy') || 6858000;
    const types = await root('[Content_Types].xml');
    const mainType = attr(kids(types, 'Override').find((e) => attr(e, 'PartName') === `/${presPath}`), 'ContentType') || '';
    const ext = /macroEnabled/i.test(mainType) ? (/slideshow/i.test(mainType) ? 'ppsm' : /template/i.test(mainType) ? 'potm' : 'pptm') : /slideshow/i.test(mainType) ? 'ppsx' : /template/i.test(mainType) ? 'potx' : 'pptx';

    const parseXml = (xml) => new DOMParser().parseFromString(xml, 'application/xml');
    const fragment = (owner, xml) => { const d = parseXml(fix(`<x ${NS}>${xml}</x>`)); return Array.from(d.documentElement.childNodes).map((n) => owner.importNode(n, true)); };
    const addPart = (name, data, type) => { zip.file(name, data); created.add(name); if (type) setType(name, type); return name; };
    const typeOf = (name) => attr(kids(types, 'Override').find((e) => attr(e, 'PartName') === `/${name}`), 'ContentType');
    const setType = (name, type) => { types.appendChild(make(types, 'Override', { PartName: `/${name}`, ContentType: type })); dirty.add('[Content_Types].xml'); };
    const setExt = (e, type) => {
      if (kids(types, 'Default').some((d) => (attr(d, 'Extension') || '').toLowerCase() === e)) return;
      types.insertBefore(make(types, 'Default', { Extension: e, ContentType: type }), types.firstChild);
      dirty.add('[Content_Types].xml');
    };
    const freeName = (path) => {
      const [, stem, , e] = /^(.*?)(\d*)(\.[^./]+)$/.exec(path) || [null, path, '', ''];
      let n = 1;
      while (zip.file(`${stem}${n}${e}`)) n++;
      return `${stem}${n}${e}`;
    };
    const addRel = async (part, type, target) => {
      const name = relsName(part);
      if (!(await doc(name))) { docs[name] = parseXml(relsXml([])); zip.file(name, relsXml([])); }
      const el = docs[name].documentElement;
      const used = new Set(kids(el).map((r) => attr(r, 'Id')));
      let n = 1;
      while (used.has(`rId${n}`)) n++;
      el.appendChild(make(el, 'Relationship', { Id: `rId${n}`, Type: fix(REL) + type, Target: relativePath(part, target) }));
      dirty.add(name);
      return `rId${n}`;
    };
    const dropRel = async (part, id) => { const r = (await relsOf(part))[id]; if (r) { r.el.remove(); dirty.add(relsName(part)); } };

    // Copy of a part and of what belongs to it alone (chart, workbook, SmartArt…).
    const copyPart = async (path, slide, skip) => {
      if (slide.made.has(path)) return slide.made.get(path);
      const to = freeName(path);
      slide.made.set(path, to);
      const type = typeOf(path);
      if (!slide.to) slide.to = to;
      addPart(to, await zip.file(path).async('uint8array'), type);
      const rels = await doc(relsName(path));
      if (!rels) return to;
      const copy = parseXml(new XMLSerializer().serializeToString(rels));
      const list = await relsOf(path);
      for (const el of kids(copy.documentElement)) {
        const r = list[attr(el, 'Id')];
        if (r.external) continue;
        if (/omment/.test(r.type) || (skip && skip.test(r.type)) || (!SHARED.test(r.type) && !zip.file(r.path))) el.remove();
        else if (r.type === 'slide' ? r.path === slide.from : !SHARED.test(r.type)) el.setAttribute('Target', relativePath(to, r.type === 'slide' ? slide.to : await copyPart(r.path, slide)));
      }
      const name = relsName(to);
      docs[name] = copy;
      zip.file(name, '');
      dirty.add(name);
      return to;
    };

    // Parts that can be reached from the start of the package.
    const reach = async () => {
      const seen = new Set();
      const todo = [''];
      while (todo.length) {
        for (const r of Object.values(await relsOf(todo.pop()))) {
          if (!r.external && r.path && !seen.has(r.path) && zip.file(r.path)) { seen.add(r.path); todo.push(r.path); }
        }
      }
      return seen;
    };
    const before = await reach();

    const imagePart = async (part, img) => {
      setExt(img.ext, img.ext === 'jpg' ? 'image/jpeg' : `image/${img.ext}`);
      const name = freeName(`ppt/media/image1.${img.ext}`);
      addPart(name, fromBase64(img.b64.replace(/\s/g, '')));
      return addRel(part, 'image', name);
    };
    const chartPart = async (part, ch) => {
      const { xml, xlsx } = await chartParts(ch);
      setExt('xlsx', `${CT}spreadsheetml.sheet`);
      const name = addPart(freeName('ppt/charts/chart1.xml'), fix(xml), `${CT}drawingml.chart+xml`);
      const book = addPart(freeName('ppt/embeddings/Microsoft_Excel_Sheet1.xlsx'), xlsx);
      await addRel(name, 'package', book);
      return addRel(part, 'chart', name);
    };

    const patchSlide = async (part, sl) => {
      const o = sl.o || { ns: [], notes: '' };
      const count = {};
      sl.items.forEach((it) => { if (it.o) count[it.o.n] = (count[it.o.n] || 0) + 1; });
      const removed = o.ns.filter((n) => !count[n]);
      const newAnims = Boolean(o.complex) !== Boolean(sl.complex) || sl.items.some((it) => (it.o ? !same(it.anim, it.o.v.anim) : it.anim));
      const newTr = !same(sl.transition, o.tr);
      if (removed.length || newAnims || newTr || sl.items.some((it) => !it.o || count[it.o.n] > 1 || isChanged(it))) {
        const sld = await root(part);
        const owner = sld.ownerDocument;
        const tree = kid(sld, 'cSld', 'spTree');
        const els = kids(tree);
        const end = kid(tree, 'extLst');
        let last = Math.max(1, ...deep(sld, 'cNvPr').map((e) => num(e, 'id')));
        const oldRids = new Set();
        const rids = (el) => [el, ...deep(el, '*')].flatMap(relAttrs).map((x) => x.value);
        const gone = new Set();
        const paras = new Map();
        const where = new Map();
        const taken = new Set();

        // Copies are made before anything changes in the original shape.
        for (const it of sl.items) {
          if (!it.o || !els[it.o.n]) continue;
          if (!taken.has(it.o.n)) { taken.add(it.o.n); where.set(it, els[it.o.n]); continue; }
          const el = els[it.o.n].cloneNode(true);
          deep(el, 'cNvPr').forEach((e) => e.setAttribute('id', String(++last)));
          const list = await relsOf(part);
          for (const x of [el, ...deep(el, '*')].flatMap(relAttrs)) {
            const r = list[x.value];
            if (!r || r.external || SHARED.test(r.type)) continue;
            const slide = { from: part, to: part, made: new Map() };
            const copy = await copyPart(r.path, slide);
            x.value = await addRel(part, r.type, copy);
            if (r.type !== 'diagramData') continue;
            // SmartArt names its drawing by the relationship id, inside the data.
            const xml = await zip.file(copy).async('string');
            const m = /(<[\w:]*dataModelExt[^>]*\brelId=")([^"]+)"/.exec(xml);
            if (m && list[m[2]]) zip.file(copy, xml.replace(m[0], `${m[1]}${await addRel(part, 'diagramDrawing', await copyPart(list[m[2]].path, slide))}"`));
          }
          where.set(it, el);
        }

        const patchItem = async (el, it) => {
          const v = it.o.v;
          const forms = el.localName === 'AlternateContent' ? kids(el).flatMap((b) => kids(b)) : [el];
          if (['x', 'y', 'w', 'h'].some((k) => it[k] !== v[k])) {
            for (const f of forms) {
              const pr = kid(f, 'grpSpPr') || kid(f, 'spPr') || f;
              let x = kid(pr, 'xfrm');
              if (!x) {
                [x] = fragment(owner, `<a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/>${f.localName === 'grpSp' ? `<a:chOff x="0" y="0"/><a:chExt cx="${W}" cy="${H}"/>` : ''}</a:xfrm>`);
                pr.insertBefore(x, pr.firstChild);
                Object.assign(v, { x: NaN, w: NaN, y: NaN, h: NaN });
              }
              const off = kid(x, 'off'), size = kid(x, 'ext');
              if (it.x !== v.x) off.setAttribute('x', String(Math.round(it.x * W)));
              if (it.y !== v.y) off.setAttribute('y', String(Math.round(it.y * H)));
              if (it.w !== v.w) size.setAttribute('cx', String(Math.max(0, Math.round(it.w * W))));
              if (it.h !== v.h) size.setAttribute('cy', String(Math.max(0, Math.round(it.h * H))));
            }
          }
          if (it.type === 'text') {
            let body = kid(el, 'txBody');
            if (!body && (it.text || '') !== (v.text || '')) {
              [body] = fragment(owner, '<p:txBody><a:bodyPr/><a:lstStyle/><a:p/></p:txBody>');
              el.insertBefore(body, kid(el, 'extLst'));
            }
            if (body) {
              if (it.text !== v.text) paras.set(attr(deep(el, 'cNvPr')[0], 'id'), setText(body, it.text, it.o.bu));
              if (['size', 'bold', 'italic', 'color', 'align'].some((k) => it[k] !== v[k])) setTextStyle(body, it, v, it.o.pt);
            }
          }
          if (it.type === 'table') it.table.rows.forEach((row, y) => row.cells.forEach((c, x) => {
            if (c.t === v.table.rows[y].cells[x].t) return;
            const tc = kids(kids(deep(el, 'tbl')[0], 'tr')[y], 'tc')[x];
            setText(kid(tc, 'txBody'), c.t);
          }));
          if (it.font !== v.font && it.font && /^(text|table)$/.test(it.type)) setFont(el, it.font);
          if (it.type === 'shape' && it.bg !== v.bg) {
            const pr = kid(el, 'spPr');
            if (it.geom === 'line') {
              const ln = kid(pr, 'ln') || put(pr, fragment(owner, '<a:ln w="9525"/>')[0], ORDER.spPr);
              setFill(ln, it.bg, ORDER.ln);
            } else setFill(pr, it.bg, ORDER.spPr);
          }
          if (it.o.img && !it.part) {
            const img = await imageForPptx(it);
            const fill = kid(el, 'blipFill');
            if (!img) missing++;
            else {
              rids(fill).forEach((r) => oldRids.add(r));
              const [blip] = fragment(owner, `<a:blip r:embed="${await imagePart(part, img)}"/>`);
              kid(fill, 'blip').replaceWith(blip);
              const crop = kid(fill, 'srcRect');
              if (crop) crop.remove();
            }
          }
          if (it.type === 'chart' && !same(it.chart, v.chart)) {
            const ref = relAttrs(deep(el, 'chart')[0])[0];
            oldRids.add(ref.value);
            ref.value = await chartPart(part, { ...it.chart, ink: it.ink });
            deep(el, 'cNvPr')[0].setAttribute('name', 'Graphique Toolityy');
          }
          const inside = kids(el);
          for (const c of it.children || []) if (c.o && isChanged(c)) await patchItem(inside[c.o.n], c);
        };

        const ctx = { W, H, t, font: deck.font, id: () => ++last, image: (img) => imagePart(part, img), chart: (ch) => chartPart(part, ch) };
        for (const it of sl.items) {
          const el = where.get(it);
          if (el) {
            if (!el.parentNode) tree.insertBefore(el, end);
            if (isChanged(it)) await patchItem(el, { ...it, o: { ...it.o, v: { ...it.o.v } } });
            continue;
          }
          const xml = await itemXml(it, ctx);
          if (!xml) { missing++; continue; }
          const [node] = fragment(owner, xml);
          tree.insertBefore(node, end);
          where.set(it, node);
        }

        for (const n of removed) {
          const el = els[n];
          if (!el) continue;
          deep(el, 'cNvPr').forEach((e) => gone.add(attr(e, 'id')));
          rids(el).forEach((r) => oldRids.add(r));
          el.remove();
        }
        ['stCxn', 'endCxn'].forEach((n) => deep(tree, n).forEach((e) => { if (gone.has(attr(e, 'id'))) e.remove(); }));

        const after = (...names) => kids(sld).find((e) => names.includes(e.localName) || (names.includes('timing') && e.localName === 'AlternateContent' && deep(e, 'timing').length)) || null;
        // Animations: rewritten only if they were changed here.
        const kept = sl.items.every((it) => (it.o ? same(it.anim, it.o.v.anim) : !it.anim)) && Boolean(o.complex) === Boolean(sl.complex);
        if (!kept) {
          timingsOf(sld).forEach((e) => e.remove());
          const xml = timingXml(sl.items.filter((it) => where.has(it)), (it) => { const el = where.get(it); return { sid: attr(deep(el, 'cNvPr')[0], 'id'), sp: el.localName === 'sp', bg: it.type === 'shape' || Boolean(it.bg) }; });
          if (xml) sld.insertBefore(fragment(owner, xml)[0], after('extLst'));
        } else if (gone.size || paras.size) timingsOf(sld).forEach((e) => cleanTiming(e, gone, paras));
        if (newTr) {
          const olds = transitionsOf(sld);
          const oldEl = olds[0] && (olds[0].localName === 'transition' ? olds[0] : deep(olds[0], 'transition')[0]);
          const keep = ['advClick', 'advTm'].map((k) => (attr(oldEl, k) !== null ? ` ${k}="${escXml(attr(oldEl, k))}"` : '')).join('');
          olds.forEach((e) => { rids(e).forEach((r) => oldRids.add(r)); e.remove(); });
          const xml = transitionXml(sl.transition, keep);
          if (xml) sld.insertBefore(fragment(owner, xml)[0], after('timing', 'extLst'));
        }
        if (o.fresh) sld.removeAttribute('show');
        dirty.add(part);
        const text = new XMLSerializer().serializeToString(sld);
        for (const r of oldRids) if (!text.includes(`"${r}"`)) await dropRel(part, r);
      }

      const notes = String(sl.notes || '').trim();
      if (notes === (o.notes || '')) return;
      const path = linked(await relsOf(part), 'notesSlide');
      if (path) {
        const el = await root(path);
        const tree = kid(el, 'cSld', 'spTree');
        const sp = kids(tree, 'sp').find((s) => attr(deep(kid(s, 'nvSpPr'), 'ph')[0], 'type') === 'body');
        const body = kid(sp, 'txBody');
        if (body) setText(body, notes);
        else {
          if (sp) sp.remove();
          const [node] = fragment(el.ownerDocument, notesBodyXml(cleanText(notes)));
          deep(node, 'cNvPr')[0].setAttribute('id', String(Math.max(1, ...deep(el, 'cNvPr').map((e) => num(e, 'id'))) + 1));
          tree.insertBefore(node, kid(tree, 'extLst'));
        }
        dirty.add(path);
        return;
      }
      const presRels = await relsOf(presPath);
      let master = linked(presRels, 'notesMaster');
      if (!master) {
        const theme = linked(await relsOf(linked(presRels, 'slideMaster')), 'theme');
        master = addPart('ppt/notesMasters/notesMaster1.xml', notesMasterXml(fix(NS)), `${CT}presentationml.notesMaster+xml`);
        await addRel(master, 'theme', await copyPart(theme, { from: '', to: '-', made: new Map() }));
        const rid = await addRel(presPath, 'notesMaster', master);
        kid(pres, 'sldMasterIdLst').after(fragment(pres.ownerDocument, `<p:notesMasterIdLst><p:notesMasterId r:id="${rid}"/></p:notesMasterIdLst>`)[0]);
        dirty.add(presPath);
      }
      const name = addPart(freeName('ppt/notesSlides/notesSlide1.xml'), notesXml(notes, fix(NS)), `${CT}presentationml.notesSlide+xml`);
      await addRel(name, 'notesMaster', master);
      await addRel(name, 'slide', part);
      await addRel(part, 'notesSlide', name);
    };

    // Which part each slide is written to. Copies are made from the untouched originals.
    const presRels = await relsOf(presPath);
    const originals = kids(kid(pres, 'sldIdLst'), 'sldId').map((el) => ({ el, id: el.getAttribute('id'), part: (presRels[(relAttrs(el)[0] || {}).value] || {}).path }));
    const parts = [];
    for (const sl of deck.slides) {
      const from = sl.o && originals.some((x) => x.part === sl.o.part) ? sl.o.part : null;
      if (from && !sl.o.fresh && !parts.includes(from)) { parts.push(from); continue; }
      if (from) {
        const to = await copyPart(from, { from, made: new Map() }, sl.o.fresh ? /^notesSlide$/ : null);
        const id = deep(await root(to), 'creationId').find((e) => e.namespaceURI === P14);
        if (id) { id.setAttribute('val', String(Math.floor(Math.random() * 4294967295))); dirty.add(to); }
        parts.push(to);
      } else {
        const to = addPart(freeName('ppt/slides/slide1.xml'), fix(`${HEAD}<p:sld ${NS}><p:cSld><p:spTree>${GROUP}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`), `${CT}presentationml.slide+xml`);
        await addRel(to, 'slideLayout', linked(await relsOf(linked(presRels, 'slideMaster')), 'slideLayout'));
        parts.push(to);
      }
    }
    for (let i = 0; i < parts.length; i++) await patchSlide(parts[i], deck.slides[i]);

    const wasEmpty = !originals.length && deck.slides.length === 1 && !deck.slides[0].items.length && !deck.slides[0].notes;
    const lost = new Set(originals.map((x) => x.part).filter((p) => !parts.includes(p)));
    if (!wasEmpty && !same(parts, originals.map((x) => x.part))) {
      // Links, custom shows and views that lead to a deleted slide.
      if (lost.size) for (const part of before) {
        if (lost.has(part)) continue;
        for (const [id, r] of Object.entries(await relsOf(part))) {
          if (r.type !== 'slide' || !lost.has(r.path)) continue;
          const el = await root(part);
          deep(el, '*').filter((e) => relAttrs(e).some((x) => x.value === id)).forEach((e) => e.remove());
          dirty.add(part);
          await dropRel(part, id);
        }
      }
      let list = kid(pres, 'sldIdLst');
      if (!list) {
        [list] = fragment(pres.ownerDocument, '<p:sldIdLst/>');
        (kid(pres, 'handoutMasterIdLst') || kid(pres, 'notesMasterIdLst') || kid(pres, 'sldMasterIdLst')).after(list);
      }
      let max = Math.max(255, ...originals.map((x) => Number(x.id) || 0));
      const ids = [];
      for (const part of parts) {
        const had = originals.find((x) => x.part === part);
        const node = had ? had.el : fragment(pres.ownerDocument, `<p:sldId id="${++max}" r:id="${await addRel(presPath, 'slide', part)}"/>`)[0];
        list.appendChild(node);
        ids.push(node.getAttribute('id'));
      }
      // Sections follow the order of the slides: each slide keeps its section when possible.
      const sections = kids(deep(pres, 'sectionLst')[0], 'section');
      if (sections.length) {
        const home = ids.map((id) => sections.findIndex((s) => deep(s, 'sldId').some((e) => attr(e, 'id') === id)));
        const cost = [];
        home.forEach((h, i) => {
          let best = null;
          cost.push(sections.map((_, s) => {
            const here = i ? cost[i - 1][s].c : 0;
            if (!best || here < best.c) best = { c: here, s };
            return { c: best.c + (h >= 0 && h !== s ? 1 : 0), from: best.s };
          }));
        });
        const chosen = [];
        let s = 0;
        cost[cost.length - 1].forEach((c, k) => { if (c.c < cost[cost.length - 1][s].c) s = k; });
        for (let i = ids.length - 1; i >= 0; i--) { chosen[i] = s; s = cost[i][s].from; }
        sections.forEach((sec, k) => {
          let box = kid(sec, 'sldIdLst');
          if (!box) { box = make(sec, 'sldIdLst'); sec.insertBefore(box, sec.firstChild); }
          kids(box).forEach((e) => e.remove());
          ids.forEach((id, i) => { if (chosen[i] === k) box.appendChild(make(sec, 'sldId', { id })); });
        });
      }
      dirty.add(presPath);

      const appPath = linked(await relsOf(''), 'extended-properties');
      const app = await root(appPath);
      if (app) {
        const set = (n, v) => { const e = kid(app, n); if (e) e.textContent = String(v); };
        set('Slides', parts.length);
        set('HiddenSlides', deck.slides.filter((x) => x.hidden).length);
        set('Notes', deck.slides.filter((x) => String(x.notes || '').trim()).length);
        const pairs = deep(kid(app, 'HeadingPairs'), 'i4'), titles = kid(app, 'TitlesOfParts', 'vector');
        const n = pairs[pairs.length - 1];
        if (n && titles && Number(n.textContent) === originals.length) {
          kids(titles).slice(-originals.length || titles.children.length).forEach((e) => e.remove());
          deck.slides.forEach((x) => { const e = titles.namespaceURI ? make(titles, 'lpstr') : null; e.textContent = cleanText(((x.items.find((i) => i.type === 'text' && i.text) || {}).text || 'Diapositive').split('\n')[0]); titles.appendChild(e); });
          titles.setAttribute('size', String(titles.children.length));
          n.textContent = String(parts.length);
        }
        dirty.add(appPath);
      }
    }

    const mime = mainType.replace(/\.main\+xml$/, '') || PPTX_MIME;
    if (!dirty.size && !created.size) return { blob: new Blob([bytes], { type: mime }), missing, ext, changed: false };

    // A signature is no longer valid once the file has changed.
    for (const [id, r] of Object.entries(await relsOf(''))) if (/digital-signature/.test(attr(r.el, 'Type') || '')) await dropRel('', id);
    const now = await reach();
    for (const part of [...before, ...created]) {
      if (now.has(part)) continue;
      const over = kids(types, 'Override').find((e) => attr(e, 'PartName') === `/${part}`);
      if (over) { over.remove(); dirty.add('[Content_Types].xml'); }
      [part, relsName(part)].forEach((n) => { zip.remove(n); dirty.delete(n); });
    }
    for (const name of dirty) zip.file(name, HEAD + new XMLSerializer().serializeToString(docs[name].documentElement));
    return { blob: await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', mimeType: mime }), missing, ext, changed: true };
  }

  const buildPptx = (deck) => (deck.pkg && packages.has(deck.pkg) ? patchPptx(deck) : exportRealPptx(deck));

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
      eachItem(deck, (it) => {
        if (!it.src || it._img) return;
        waiting.push(new Promise((done) => {
          const im = new Image();
          im.onload = () => { it._img = im; done(); };
          im.onerror = done;
          im.src = it.src;
        }));
      });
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
          <button type="button" class="gdoc-tbtn" id="oslAddChartBtn">📊 + Graphique</button>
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

        <div class="gdoc-toolbar" style="font-size:0.76rem;">
          <label>Transition de la page
            <select class="select" id="oslTransition" style="width:auto;padding:4px 7px;font-size:0.76rem;">
              <option value="">Aucune</option>
              ${Object.entries(TRANSITIONS).map(([k, n]) => `<option value="${k}">${n}</option>`).join('')}
              <option value="other" hidden>Celle du fichier d’origine</option>
            </select>
          </label>
          <label>Durée (s)
            <input type="number" id="oslTransitionDur" class="input" min="0.1" max="10" step="0.1" value="0.7" style="width:62px;padding:4px 6px;font-size:0.76rem;" />
          </label>
          <button type="button" class="gdoc-tbtn" id="oslTransitionAll">Appliquer à toutes les pages</button>
          <span class="pdf-toolbar-sep"></span>
          <label>Animation du bloc
            <select class="select" id="oslAnim" style="width:auto;padding:4px 7px;font-size:0.76rem;" disabled>
              <option value="">Aucune</option>
              ${Object.entries(EFFECTS).map(([k, n]) => `<option value="${k}">${n}</option>`).join('')}
            </select>
          </label>
          <select class="select" id="oslAnimStart" title="Départ de l’animation" style="width:auto;padding:4px 7px;font-size:0.76rem;" disabled>
            <option value="click">Au clic</option>
            <option value="after">Après la précédente</option>
            <option value="with">Avec la précédente</option>
          </select>
          <span id="oslAnimInfo" class="t-muted"></span>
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
    // Images that come from the opened file are not repeated in the draft.
    let storedPkg = null, packageFailed;
    const plainItem = ({ _img, ...it }) => {
      if (it.part && deck.pkg && storedPkg === deck.pkg) delete it.src;
      return it.children ? { ...it, children: it.children.map(plainItem) } : it;
    };
    const plain = () => ({ ...deck, slides: deck.slides.map((s) => ({ ...s, items: s.items.map(plainItem), ...(s.back ? { back: s.back.map(plainItem) } : {}) })) });
    const copyItem = (it) => (it.children ? { ...it, children: it.children.map(copyItem) } : { ...it });
    const snapshot = () => ({ ...deck, slides: deck.slides.map((s) => ({ ...s, items: s.items.map(copyItem) })) });
    // Images are compared by length: reading them again at each key press is too slow.
    const keyOf = () => JSON.stringify(deck, (k, v) => (k === '_img' || k === 'back' || k === 'o' ? undefined : k === 'src' ? v.length : v));
    let lastSnap = snapshot(), lastKey = keyOf(), lastEdit = 0;
    let undoStack = [], redoStack = [];

    let draftWarned = false;
    let draftTimer = null;
    const saveState = (msg, ok) => { const p = $('#oslSaveState', root); p.textContent = msg; p.style.color = ok ? '' : '#dc2626'; };
    // The opened file is kept once, beside the draft, which changes all the time.
    const storePackage = async () => {
      const id = deck.pkg || null;
      if (storedPkg === id || packageFailed === id || (id && !packages.has(id))) return;
      storedPkg = id;
      const value = id && { id, data: toBase64(packages.get(id)) };
      try {
        if (helpers.storeDraft) await helpers.storeDraft(PACKAGE_STORE_KEY, value);
        else if (value) localStorage.setItem(PACKAGE_STORE_KEY, JSON.stringify(value));
        else localStorage.removeItem(PACKAGE_STORE_KEY);
      } catch {
        if (storedPkg === id) storedPkg = null;
        packageFailed = id;
        if (id) showToast('Le fichier d’origine est trop volumineux pour la sauvegarde automatique : enregistrez la présentation avant de fermer Toolityy, sinon sa mise en page d’origine sera perdue.');
        saveDraft();
      }
    };
    const saveDraft = () => {
      clearTimeout(draftTimer);
      draftTimer = null;
      void storePackage();
      const draft = { ...plain(), dirty };
      const okText = deck.pkg ? '✓ Fichier d’origine conservé • Hors-ligne' : '✓ 16:9 Cinéma • Hors-ligne';
      try {
        localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(draft));
        saveState(okText, true);
      } catch {
        // Too big for the page storage, usually because of the images.
        Promise.resolve(helpers.storeDraft ? helpers.storeDraft(DRAFT_STORE_KEY, draft) : Promise.reject(new Error('no store')))
          .then(() => {
            localStorage.setItem(AUTOSAVE_KEY, '{"inStore":true}');
            saveState(okText, true);
          })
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
        c.width = 240; c.height = Math.round(240 / ratioOf(deck));
        renderSlideToCanvas(sl, deck.theme, c, deck.font);
        card.appendChild(c);
        const ft = document.createElement('div');
        ft.className = 'thumb-footer';
        ft.innerHTML = `<span>${i + 1}${sl.hidden ? ' (masquée)' : ''}</span><div class="thumb-actions"><button type="button" class="thumb-mini-btn" data-a="up" title="Monter">↑</button><button type="button" class="thumb-mini-btn" data-a="down" title="Descendre">↓</button><button type="button" class="thumb-mini-btn" data-a="dup" title="Dupliquer">⧉</button><button type="button" class="thumb-mini-btn" data-a="del" title="Supprimer">✕</button></div>`;
        card.appendChild(ft);
        card.addEventListener('click', (e) => {
          if (e.target.closest('button')) return;
          activeIdx = i; selectedItemId = null; renderAll();
        });
        ft.querySelector('[data-a="dup"]').addEventListener('click', () => {
          const copy = { ...sl, id: uid(), items: sl.items.map((x) => ({ ...copyItem(x), id: uid() })) };
          deck.slides.splice(i + 1, 0, copy);
          activeIdx = i + 1;
          renderAll();
        });
        const shift = (by) => {
          const to = i + by;
          if (to < 0 || to >= deck.slides.length) return;
          deck.slides.splice(to, 0, deck.slides.splice(i, 1)[0]);
          activeIdx = to;
          selectedItemId = null;
          renderAll();
        };
        ft.querySelector('[data-a="up"]').addEventListener('click', () => shift(-1));
        ft.querySelector('[data-a="down"]').addEventListener('click', () => shift(1));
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

    // Double-click editing of a text zone. set(text) is called while typing.
    function makeEditable(el, div, before, set) {
      el.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        if (div.isContentEditable) return;
        if (div.dataset.hint) { div.textContent = ''; delete div.dataset.hint; div.style.opacity = ''; }
        div.contentEditable = 'true';
        div.focus();
        const read = () => {
          const value = (div.innerText ?? div.textContent).replace(/\u00a0/g, ' ');
          // Non-breaking spaces of the file are kept when nothing was typed.
          if (value !== String(before() || '').replace(/\u00a0/g, ' ')) set(value);
          saveLocal(true);
        };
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

    // An item of the page. sl is given only for what can be edited.
    function itemElement(it, sl) {
      const t = THEMES[deck.theme] || THEMES.dark;
      const imported = Boolean(it.o || !sl || it.part);
      const el = document.createElement('div');
      el.className = 'osl-item';
      el.style.left = `${it.x * 100}%`;
      el.style.top = `${it.y * 100}%`;
      el.style.width = `${it.w * 100}%`;
      el.style.height = `${it.h * 100}%`;
      if (it.rot) el.style.transform = `rotate(${it.rot}deg)`;
      if (imported) el.style.padding = '0';
      const cq = (px) => `${(px / 9.6).toFixed(3)}cqw`;
      const layer = (css, tag = 'div') => { const d = document.createElement(tag); d.style.cssText = `position:absolute;inset:0;pointer-events:none;${css}`; el.appendChild(d); return d; };
      const textCss = (o, min) => `color:${o.color || t.text};font-size:clamp(${min}px,${((o.size || 24) / 9.6).toFixed(2)}cqw,${imported ? 400 : 72}px);font-weight:${o.bold ? 700 : 500};font-style:${o.italic ? 'italic' : 'normal'};text-align:${o.align || 'left'};white-space:pre-wrap;line-height:1.28;outline:none;overflow:hidden;`;

      if (it.geom === 'line') {
        el.style.minHeight = '8px';
        const y = it.flip ? ['100%', '0'] : ['0', '100%'];
        el.innerHTML = `<svg style="position:absolute;inset:0;width:100%;height:100%;overflow:visible;pointer-events:none;"><line x1="0" y1="${y[0]}" x2="100%" y2="${y[1]}" stroke="${escHtml(it.bg || t.accent)}" style="stroke-width:${cq(it.lw || 1)}"/></svg>`;
        return el;
      }
      if (it.type === 'shape' && !imported) {
        el.style.background = it.bg || t.accent;
        el.style.borderRadius = `${it.radius ?? 8}px`;
      } else if (it.type === 'shape' || it.type === 'text') {
        const fill = it.bg2 ? `linear-gradient(${it.ang ?? 135}deg,${it.bg},${it.bg2})` : it.bg;
        const poly = POLYGONS[it.geom];
        const round = it.geom === 'ellipse' ? '50%' : cq(it.radius || 0);
        if (fill) layer(`background:${fill};opacity:${it.bgA ?? 1};border-radius:${round};${poly ? `clip-path:polygon(${poly.map(([x, y]) => `${x * 100}% ${y * 100}%`).join(',')});` : ''}`);
        if (it.line && !poly) layer(`border:${cq(it.lw || 1)} solid ${it.line};border-radius:${round};box-sizing:border-box;`);
      }
      if (it.src) {
        const [l, tp, r, b] = it.crop || [0, 0, 0, 0];
        const box = it.crop ? layer('overflow:hidden;') : el;
        const img = document.createElement('img');
        img.src = it.src;
        img.style.cssText = it.crop
          ? `position:absolute;max-width:none;width:${100 / (1 - l - r)}%;height:${100 / (1 - tp - b)}%;left:${(-100 * l) / (1 - l - r)}%;top:${(-100 * tp) / (1 - tp - b)}%;pointer-events:none;`
          : `${it.type === 'text' ? 'position:absolute;inset:0;' : ''}width:100%;height:100%;object-fit:${it.type === 'image' && it.fit !== 'fill' ? 'contain' : 'fill'};pointer-events:none;`;
        box.appendChild(img);
      }
      if (it.type === 'image' && sl && (!it.o || it.o.img)) {
        el.title = 'Double-cliquez pour remplacer l’image';
        el.addEventListener('dblclick', (e) => { e.stopPropagation(); replacing = it.id; $('#oslImgInput', root).click(); });
      } else if (it.type === 'text') {
        const div = document.createElement('div');
        div.className = 'osl-text-content';
        div.style.cssText = `position:relative;width:100%;${it.valign ? 'max-height:100%;' : 'height:100%;'}box-sizing:border-box;${textCss(it, imported ? 4 : 10)}`;
        if (it.pad) div.style.padding = it.pad.map((_, i) => cq(it.pad[[1, 2, 3, 0][i]])).join(' ');
        if (it.font) div.style.fontFamily = `'${it.font.replace(/['\\]/g, '')}', sans-serif`;
        if (it.valign) { el.style.display = 'flex'; el.style.flexDirection = 'column'; el.style.justifyContent = it.valign === 'middle' ? 'center' : 'flex-end'; }
        div.textContent = it.text || '';
        if (!it.text && it.hint && sl) { div.textContent = it.hint; div.dataset.hint = '1'; div.style.opacity = '0.45'; layer('border:1px dashed #94a3b8;'); }
        el.appendChild(div);
        if (sl && !it.locked) makeEditable(el, div, () => it.text, (v) => { it.text = v; });
        else if (it.locked) el.title = 'Contenu automatique : déplaçable, non modifiable ici';
      } else if (it.type === 'chart') {
        const c = layer('width:100%;height:100%;', 'canvas');
        c.width = Math.max(40, Math.round(1200 * it.w)); c.height = Math.max(40, Math.round((1200 / ratioOf(deck)) * it.h));
        drawChart(c.getContext('2d'), it.chart, { x: 0, y: 0, w: c.width, h: c.height }, it.ink || t.text);
        if (sl) { el.title = 'Double-cliquez pour modifier le graphique'; el.addEventListener('dblclick', (e) => { e.stopPropagation(); editChart(it); }); }
      } else if (it.type === 'table') {
        const grid = layer(`pointer-events:auto;display:grid;grid-template-columns:${it.table.cols.map((c) => `${c}fr`).join(' ')};grid-template-rows:${it.table.rows.map((r) => `${r.h}fr`).join(' ')};`);
        it.table.rows.forEach((row, y) => row.cells.forEach((c, x) => {
          if (c.skip) return;
          const d = document.createElement('div');
          d.style.cssText = `grid-row:${y + 1};grid-column:${x + 1} / span ${c.span || 1};border:1px solid rgba(128,128,128,0.6);box-sizing:border-box;padding:${cq(4)} ${cq(6)};min-height:0;${c.bg ? `background:${c.bg};` : ''}${textCss(c, 4)}`;
          d.textContent = c.t;
          grid.appendChild(d);
          if (sl) makeEditable(d, d, () => it.table.rows[y].cells[x].t, (v) => {
            it.table = { ...it.table, rows: it.table.rows.map((r, i) => (i === y ? { ...r, cells: r.cells.map((k, j) => (j === x ? { ...k, t: v } : k)) } : r)) };
          });
        }));
      } else if (it.type === 'object') {
        el.title = `${it.label} : conservé tel quel, déplaçable et redimensionnable`;
        if (it.children) it.children.forEach((c) => { const x = itemElement(c, sl && c.o ? sl : null); x.style.cursor = 'inherit'; el.appendChild(x); });
        else {
          const d = layer(it.src ? 'display:flex;align-items:flex-end;' : 'display:flex;align-items:center;justify-content:center;background:rgba(148,163,184,0.18);border:1px dashed #94a3b8;');
          d.innerHTML = `<span style="background:rgba(15,23,42,0.75);color:#fff;border-radius:4px;padding:2px 6px;font-size:11px;">${escHtml(it.label)}</span>`;
        }
      }
      return el;
    }

    function renderStage() {
      const stage = $('#oslStage', root);
      const sl = curSlide();
      const t = THEMES[deck.theme] || THEMES.dark;
      stage.style.background = `linear-gradient(135deg, ${t.bg}, ${t.bg2})`;
      stage.style.fontFamily = deck.font ? `'${deck.font.replace(/['\\]/g, '')}', sans-serif` : '';
      stage.style.aspectRatio = String(ratioOf(deck));
      stage.innerHTML = '';
      $('#oslNotes', root).value = sl.notes || '';
      showMotion();
      (sl.back || []).forEach((it) => { const el = itemElement(it); el.style.pointerEvents = 'none'; el.style.cursor = 'default'; stage.appendChild(el); });

      sl.items.forEach((it) => {
        const el = itemElement(it, sl);
        if (it.id === selectedItemId) el.classList.add('selected');

        // Dragging on stage
        el.addEventListener('pointerdown', (e) => {
          e.stopPropagation();
          if (e.target.isContentEditable) return;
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
              it.w = Math.max(Math.min(0.06, ow), Math.min(Math.max(1 - ox, ow), ow + dx));
              it.h = Math.max(Math.min(0.04, oh), Math.min(Math.max(1 - oy, oh), oh + dy));
            } else {
              it.x = Math.max(Math.min(0, ox), Math.min(Math.max(1 - it.w, ox), ox + dx));
              it.y = Math.max(Math.min(0, oy), Math.min(Math.max(1 - it.h, oy), oy + dy));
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
      showMotion();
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
    let replacing = null;
    $('#oslAddImgBtn', root).addEventListener('click', () => { replacing = null; $('#oslImgInput', root).click(); });
    $('#oslImgInput', root).addEventListener('change', (e) => {
      const f = e.target.files?.[0];
      const target = replacing;
      replacing = null;
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => {
        const im = new Image();
        im.onload = () => {
          const old = target && curSlide().items.find((x) => x.id === target);
          if (old) {
            // Same place; the frame takes the proportions of the new image.
            if (old.fit === 'fill') {
              const r = ratioOf(deck), k = Math.min((old.w * r) / im.naturalWidth, old.h / im.naturalHeight);
              const nw = (im.naturalWidth * k) / r, nh = im.naturalHeight * k;
              if (nw > 0 && nh > 0) Object.assign(old, { x: old.x + (old.w - nw) / 2, y: old.y + (old.h - nh) / 2, w: nw, h: nh });
            }
            delete old.part;
            delete old.crop;
            Object.assign(old, { src: reader.result, _img: im });
            renderAll();
            return;
          }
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
    $('#oslSizeMinus', root).addEventListener('click', () => { const it = getSelItem(); if (it && it.type === 'text') { it.size = Math.max(Math.min(12, it.size || 24), (it.size || 24) - 4); renderAll(); } });
    $('#oslSizePlus', root).addEventListener('click', () => { const it = getSelItem(); if (it && it.type === 'text') { it.size = Math.min(Math.max(96, it.size || 24), (it.size || 24) + 4); renderAll(); } });
    $('#oslColor', root).addEventListener('input', (e) => {
      const it = getSelItem();
      if (!it) return;
      if (it.type === 'text') it.color = e.target.value;
      else if (it.type === 'shape') { it.bg = e.target.value; delete it.bg2; }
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
      const copy = { ...copyItem(it), id: uid(), x: Math.min(0.85, it.x + 0.03), y: Math.min(0.85, it.y + 0.03) };
      delete copy.anim;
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
      if (deck.pkg) {
        $('#oslThemeSel', root).value = deck.theme;
        showToast('Cette présentation garde le thème de son fichier d’origine.');
        return;
      }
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
    const addSlide = (layout) => {
      const from = curSlide();
      if (deck.pkg) {
        // Same background and master as the page being shown.
        const back = from.back || [];
        const sl = makeSlide(layout, luminance((back[0] || {}).bg) < 0.45 ? 'dark' : 'blue');
        sl.back = back;
        if (from.o) {
          sl.o = { part: from.o.part, ns: from.o.ns, notes: '', fresh: true, tr: from.o.tr, complex: from.o.complex };
          sl.items = [...from.items.filter((it) => it.foot && it.o).map((it) => ({ ...copyItem(it), id: uid(), anim: undefined })), ...sl.items];
        }
        deck.slides.push(sl);
      } else deck.slides.push(makeSlide(layout, deck.theme));
      activeIdx = deck.slides.length - 1;
      selectedItemId = null;
      renderAll();
    };
    $('#oslAddSlideBtn', root).addEventListener('click', () => addSlide('content'));

    // Transition of the page and animation of the selected item.
    function showMotion() {
      const sl = curSlide(), it = getSelItem();
      const tr = sl.transition;
      $('#oslTransition', root).value = tr ? tr.type : '';
      $('#oslTransitionDur', root).value = tr ? Math.round(tr.dur / 10) / 100 : 0.7;
      $('#oslTransitionDur', root).disabled = !tr || tr.type === 'other';
      const anim = it && it.anim;
      $('#oslAnim', root).disabled = !it;
      $('#oslAnim', root).value = anim ? anim.fx : '';
      $('#oslAnimStart', root).disabled = !anim;
      $('#oslAnimStart', root).value = anim ? anim.start : 'click';
      const count = sl.items.filter((x) => x.anim).length;
      $('#oslAnimInfo', root).textContent = sl.complex ? 'Animations avancées du fichier conservées' : anim ? `Ordre : ${sl.items.filter((x) => x.anim && x.anim.n <= anim.n).length} / ${count}` : count ? `${count} bloc(s) animé(s)` : '';
    }
    const readTransitionUi = () => {
      const type = $('#oslTransition', root).value;
      if (type === 'other') return curSlide().transition;
      const s = Number($('#oslTransitionDur', root).value);
      return type ? { type, dur: Math.round(Math.max(0.1, Math.min(10, s || 0.7)) * 1000) } : undefined;
    };
    ['#oslTransition', '#oslTransitionDur'].forEach((id) => $(id, root).addEventListener('change', () => { curSlide().transition = readTransitionUi(); renderAll(); }));
    $('#oslTransitionAll', root).addEventListener('click', () => {
      const tr = readTransitionUi();
      if (tr && tr.type === 'other') { showToast('Choisissez d’abord Fondu, Pousser, Balayer ou Aucune.'); return; }
      deck.slides.forEach((sl) => { sl.transition = tr && { ...tr }; });
      renderAll();
      showToast('Transition appliquée à toutes les pages.');
    });
    const setAnim = async () => {
      const it = getSelItem(), sl = curSlide();
      if (!it) return;
      const fx = $('#oslAnim', root).value, start = $('#oslAnimStart', root).value;
      if (sl.complex) {
        if (!await window.confirm('Cette page contient des animations avancées créées dans PowerPoint.\n\nLes remplacer par des animations simples ? Elles seront supprimées de cette page.')) { showMotion(); return; }
        delete sl.complex;
      }
      if (!fx) delete it.anim;
      else it.anim = { fx, start, dur: fx === 'appear' ? 1 : (it.anim && it.anim.dur > 1 && it.anim.dur) || 500, n: it.anim ? it.anim.n : Math.max(-1, ...sl.items.map((x) => (x.anim ? x.anim.n : -1))) + 1 };
      renderAll();
    };
    ['#oslAnim', '#oslAnimStart'].forEach((id) => $(id, root).addEventListener('change', setAnim));

    // Small table: one row per category, one column per series.
    async function editChart(it) {
      if (it && it.o && !it.mine && same(it.chart, it.o.v.chart)
        && !await window.confirm('Ce graphique vient du fichier d’origine. Si vous le modifiez ici, sa mise en forme PowerPoint sera remplacée par celle de Toolityy.\n\nContinuer ?')) return;
      const ch = JSON.parse(JSON.stringify(it ? it.chart : { kind: 'bar', title: 'Titre du graphique', cats: ['Janvier', 'Février', 'Mars'], series: [{ name: 'Série 1', vals: [12, 19, 15] }, { name: 'Série 2', vals: [8, 11, 17] }] }));
      const box = document.createElement('div');
      box.className = 'osl-presenter-overlay osl-chart-editor';
      box.style.background = 'rgba(2,6,23,0.6)';
      const cell = 'padding:4px 6px;font-size:0.8rem;width:110px;';
      const draw = () => {
        const pie = ch.kind === 'pie';
        const cols = pie ? ch.series.slice(0, 1) : ch.series;
        box.innerHTML = `<div role="dialog" aria-label="Graphique" style="background:var(--bg,#fff);color:var(--text,#0f172a);border-radius:12px;padding:18px;max-width:92vw;max-height:86vh;overflow:auto;display:flex;flex-direction:column;gap:10px;">
          <strong>Graphique</strong>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <select class="select" data-k="kind" style="width:auto;">${[['bar', 'Barres'], ['line', 'Courbes'], ['pie', 'Secteurs']].map(([k, n]) => `<option value="${k}" ${ch.kind === k ? 'selected' : ''}>${n}</option>`).join('')}</select>
            <input class="input" data-k="title" placeholder="Titre" value="${escHtml(ch.title)}" style="flex:1;" />
          </div>
          <table><thead><tr><th></th>${cols.map((s, j) => `<th><input class="input" data-s="${j}" aria-label="Nom de la série ${j + 1}" value="${escHtml(s.name)}" style="${cell}" /></th>`).join('')}</tr></thead>
          <tbody>${ch.cats.map((c, i) => `<tr><td><input class="input" data-c="${i}" aria-label="Catégorie ${i + 1}" value="${escHtml(c)}" style="${cell}" /></td>${cols.map((s, j) => `<td><input class="input" inputmode="decimal" data-v="${i},${j}" aria-label="Valeur" value="${escHtml(String(s.vals[i] ?? 0).replace('.', ','))}" style="${cell}" /></td>`).join('')}</tr>`).join('')}</tbody></table>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn btn-sm" data-do="row">+ Ligne</button><button type="button" class="btn btn-sm" data-do="unrow">− Ligne</button>
            ${pie ? '' : '<button type="button" class="btn btn-sm" data-do="col">+ Série</button><button type="button" class="btn btn-sm" data-do="uncol">− Série</button>'}
            <span style="flex:1;"></span>
            <button type="button" class="btn btn-sm" data-do="cancel">Annuler</button><button type="button" class="btn btn-sm btn-primary" data-do="ok">Valider</button>
          </div></div>`;
      };
      const read = () => {
        box.querySelectorAll('input').forEach((x) => {
          if (x.dataset.k) ch.title = x.value;
          else if (x.dataset.s) ch.series[x.dataset.s].name = x.value;
          else if (x.dataset.c) ch.cats[x.dataset.c] = x.value;
          else if (x.dataset.v) { const [i, j] = x.dataset.v.split(','); ch.series[j].vals[i] = Number(x.value.replace(/\s/g, '').replace(',', '.')) || 0; }
        });
        ch.kind = box.querySelector('select').value;
      };
      box.addEventListener('change', (e) => { if (e.target.tagName === 'SELECT') { read(); draw(); } });
      box.addEventListener('keydown', (e) => { if (e.key === 'Escape') box.remove(); });
      box.addEventListener('click', (e) => {
        const act = e.target.dataset && e.target.dataset.do;
        if (!act) return;
        read();
        if (act === 'row' && ch.cats.length < 60) { ch.cats.push(`Ligne ${ch.cats.length + 1}`); ch.series.forEach((s) => s.vals.push(0)); }
        if (act === 'unrow' && ch.cats.length > 1) { ch.cats.pop(); ch.series.forEach((s) => { s.vals.length = ch.cats.length; }); }
        if (act === 'col' && ch.series.length < 12) ch.series.push({ name: `Série ${ch.series.length + 1}`, vals: ch.cats.map(() => 0) });
        if (act === 'uncol' && ch.series.length > 1) ch.series.pop();
        if (act === 'cancel') { box.remove(); return; }
        if (act !== 'ok') { draw(); return; }
        box.remove();
        if (it) { it.chart = ch; selectedItemId = it.id; } else {
          const back = curSlide().back;
          const ink = back ? (luminance(back[0].bg) < 0.45 ? '#f8fafc' : '#0f172a') : (THEMES[deck.theme] || THEMES.dark).text;
          const item = { id: uid(), type: 'chart', x: 0.2, y: 0.24, w: 0.6, h: 0.6, chart: ch, ink };
          curSlide().items.push(item);
          selectedItemId = item.id;
        }
        renderAll();
      });
      draw();
      document.body.appendChild(box);
      box.querySelector('[data-k="title"]').focus();
    }
    $('#oslAddChartBtn', root).addEventListener('click', () => editChart(null));

    // Fullscreen Slideshow Presenter Mode!
    function launchPresenter() {
      let idx = activeIdx;
      const overlay = document.createElement('div');
      overlay.className = 'osl-presenter-overlay';
      const canvas = document.createElement('canvas');
      canvas.width = 1920; canvas.height = Math.round(1920 / ratioOf(deck));
      canvas.style.cssText = `max-width:100vw;max-height:92vh;aspect-ratio:${ratioOf(deck)};box-shadow:0 24px 80px rgba(0,0,0,0.65);border-radius:8px;`;
      const hud = document.createElement('div');
      hud.style.cssText = 'position:fixed;bottom:16px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:12px;background:rgba(15,23,42,0.86);color:#fff;padding:8px 16px;border-radius:999px;font-size:0.85rem;border:1px solid rgba(255,255,255,0.18);';
      hud.innerHTML = `<button type="button" class="btn btn-sm" id="prPrev">◀</button><span id="prNum" style="font-family:var(--font-mono);"></span><button type="button" class="btn btn-sm" id="prNext">▶</button><button type="button" class="btn btn-sm btn-danger" id="prExit">✕ Quitter</button>`;
      overlay.append(canvas, hud);
      document.body.appendChild(overlay);

      const frame = window.requestAnimationFrame ? (f) => window.requestAnimationFrame(f) : (f) => setTimeout(f, 16);
      let groups = [], played = 0, running = null;
      // progress(row): 0 to 1 for the animations being played.
      const paint = (progress) => {
        const waiting = new Map();
        groups.forEach((g, i) => { if (i >= played) g.rows.forEach((r) => waiting.set(r.it, progress && i === played ? progress(r) : 0)); });
        const fx = {};
        groups.forEach((g) => g.rows.forEach((r) => { fx[r.it.id] = r.fx; }));
        renderSlideToCanvas(deck.slides[idx], deck.theme, canvas, deck.font, (it) => {
          if (!waiting.has(it)) return null;
          const p = waiting.get(it);
          if (p >= 1) return null;
          if (p <= 0) return { hide: true };
          return fx[it.id] === 'fade' ? { alpha: p } : fx[it.id] === 'fly' ? { dy: (1 - p) * (1 - it.y) } : null;
        });
      };
      // Calls step(ms) until the end; a click meanwhile goes straight to the end.
      const run = (total, step, done) => {
        const start = Date.now();
        const me = running = { finish: () => { running = null; done(); } };
        const loop = () => {
          if (running !== me) return;
          const ms = Date.now() - start;
          if (ms >= total) { me.finish(); return; }
          step(ms);
          frame(loop);
        };
        loop();
      };
      const play = () => {
        const g = groups[played];
        run(g.total, (ms) => paint((r) => (ms - r.at) / r.dur), () => { played++; paint(); });
      };
      const draw = (forward) => {
        const sl = deck.slides[idx];
        groups = forward ? timeline(sl.items) : [];
        played = 0;
        hud.querySelector('#prNum').textContent = `${idx + 1} / ${deck.slides.length}`;
        const ready = () => { paint(); if (groups[0] && groups[0].auto) play(); };
        const tr = sl.transition;
        if (!forward || !tr || !TRANSITIONS[tr.type]) { ready(); return; }
        const copyOf = () => { const c = document.createElement('canvas'); c.width = canvas.width; c.height = canvas.height; c.getContext('2d').drawImage(canvas, 0, 0); return c; };
        const old = copyOf();
        paint();
        const next = copyOf();
        const ctx = canvas.getContext('2d'), w = canvas.width, h = canvas.height;
        run(tr.dur, (ms) => {
          const p = ms / tr.dur;
          ctx.save();
          if (tr.type === 'push') { ctx.drawImage(old, -w * p, 0); ctx.drawImage(next, w * (1 - p), 0); } else {
            ctx.drawImage(old, 0, 0);
            if (tr.type === 'fade') ctx.globalAlpha = p;
            else { ctx.beginPath(); ctx.rect(w * (1 - p), 0, w * p, h); ctx.clip(); }
            ctx.drawImage(next, 0, 0);
          }
          ctx.restore();
        }, ready);
      };
      const close = () => { running = null; window.removeEventListener('keydown', onKey); overlay.remove(); };
      // Pages hidden in PowerPoint are skipped.
      const step = (by) => { let i = idx + by; while (deck.slides[i] && deck.slides[i].hidden) i += by; return i; };
      const next = () => {
        if (running) { running.finish(); return; }
        if (played < groups.length) { play(); return; }
        const i = step(1);
        if (deck.slides[i]) { idx = i; draw(true); }
      };
      const prev = () => { running = null; const i = step(-1); if (deck.slides[i]) { idx = i; draw(false); } };
      canvas.addEventListener('click', next);
      const onKey = (e) => {
        if (e.key === 'Escape') close();
        else if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'Enter') { e.preventDefault(); next(); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); prev(); }
      };
      hud.querySelector('#prPrev').addEventListener('click', prev);
      hud.querySelector('#prNext').addEventListener('click', next);
      hud.querySelector('#prExit').addEventListener('click', close);
      window.addEventListener('keydown', onKey);
      draw(true);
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
        await ready;
        const losses = deck.losses || [];
        const key = lastKey;
        const { blob, missing, ext, changed } = await buildPptx(deck);
        if (changed && losses.length && !lossesAccepted) {
          if (!await window.confirm(`Le fichier d’origine contient des éléments que Toolityy ne sait pas enregistrer :\n\n• ${losses.join('\n• ')}\n\nIls seront absents du fichier enregistré. Choisissez un autre nom que celui du fichier d’origine pour le garder intact.\n\nContinuer ?`)) return false;
          lossesAccepted = true;
        }
        const copy = changed && losses.length && deck.title === deck.openedTitle ? ' (copie)' : '';
        if (!await save(blob, `${base}${copy}.${ext}`, 1, `Présentation PowerPoint (.${ext}) téléchargée !`)) return false;
        if (key === lastKey) dirty = false;
        saveDraft();
        if (missing) showToast(`Présentation enregistrée, mais ${missing} image(s) illisible(s) n’ont pas pu être incluses.`);
        return true;
      }
      if (fmt === 'pdf') {
        if (!window.PDFLib) { showToast('Module PDF en cours de chargement…'); return false; }
        const doc = await window.PDFLib.PDFDocument.create();
        const c = document.createElement('canvas');
        c.width = 1600; c.height = Math.round(1600 / ratioOf(deck));
        for (const sl of deck.slides) {
          renderSlideToCanvas(sl, deck.theme, c, deck.font);
          const emb = await doc.embedPng(c.toDataURL('image/png'));
          const height = 960 / ratioOf(deck);
          const p = doc.addPage([960, height]);
          p.drawImage(emb, { x: 0, y: 0, width: 960, height });
        }
        return save(new Blob([await doc.save()], { type: 'application/pdf' }), `${base}.pdf`, 1, 'Présentation PDF 16:9 téléchargée !');
      }
      if (!window.JSZip) { showToast('Module ZIP en cours de chargement…'); return false; }
      const zip = new window.JSZip();
      const c = document.createElement('canvas');
      c.width = 1600; c.height = Math.round(1600 / ratioOf(deck));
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
      addSlide(b.dataset.oslAdd);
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
    // The draft of an opened file needs that file again.
    const reopen = async (draft, wasDirty) => {
      if (draft.pkg && !packages.has(draft.pkg)) {
        let kept = null;
        try { kept = helpers.readDraft ? await helpers.readDraft(PACKAGE_STORE_KEY) : JSON.parse(localStorage.getItem(PACKAGE_STORE_KEY) || 'null'); } catch {}
        try {
          if (!kept || kept.id !== draft.pkg) throw new Error('package');
          packages.set(draft.pkg, fromBase64(kept.data));
          storedPkg = draft.pkg;
        } catch {
          delete draft.pkg;
          draft.losses = ['mise en page, animations et objets PowerPoint du fichier d’origine (ce fichier n’a pas pu être gardé avec le brouillon : rouvrez-le si possible)'];
          showToast('Le fichier d’origine de ce brouillon n’a pas été retrouvé : seuls les textes, formes et images sont disponibles. Rouvrez le fichier .pptx si possible.');
        }
      }
      if (draft.pkg) await refillImages(draft);
      show(draft);
      dirty = wasDirty;
    };
    const ready = (async () => {
      const d = await pendingDraft;
      if (isDraft(d)) { const { dirty: wasDirty, ...rest } = d; await reopen(rest, wasDirty !== false); } else if (deck.pkg) await reopen(plain(), dirty);
    })().catch((err) => console.error(err));

    const openPptx = async (bytes, name) => {
      await ready;
      if (!await canReplace()) return null;
      const title = name.replace(/\.[^.]+$/, '');
      try {
        const res = await readRealPptx(bytes);
        loadDeck({ title, openedTitle: title, losses: res.warnings, ...res.deck });
        showToast(`Diaporama « ${title} » ouvert (${res.deck.slides.length} pages)${res.warnings.length ? `. Perdu à l’enregistrement : ${res.warnings.join(', ')}.` : ' !'}`);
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
      setFont: (font) => {
        deck.font = font;
        const apply = (it) => { if (it.o && /^(text|table)$/.test(it.type)) it.font = font; (it.children || []).forEach(apply); };
        deck.slides.forEach((sl) => sl.items.forEach(apply));
        renderAll();
      }
    };
  };
  // Used by the tests.
  window.t365PptxIo = { exportRealPptx, readRealPptx, buildPptx };
})();
