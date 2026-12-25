/** Draws the charts of a sheet as SVG, on a white background like Excel. */
import { idxToCol, numText, SheetChart, splitSheetRef, Values } from './sheetsModel';

const COLORS = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
const W = 560, H = 300, INK = '#191919', SOFT = '#666666', GRID = '#e4e4e4';
const MAX_POINTS = 400;

const esc = (s: string) => s.replace(/[&<>"']/g, (m) => `&#${m.charCodeAt(0)};`);
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const show = (n: number) => n.toLocaleString('fr-FR', { maximumFractionDigits: 2 });

/** Round graduations that contain the values. */
export function ticks(lo: number, hi: number, count = 5): number[] {
  if (!(hi > lo)) { hi = lo + 1; }
  const raw = (hi - lo) / count, p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw * 0.999) ?? 10 * p;
  const out: number[] = [];
  for (let i = Math.floor(lo / step + 1e-9); ; i++) { out.push(parseFloat((i * step).toPrecision(12))); if (i * step >= hi - step * 1e-9) return out; }
}

interface Line { name: string; cats: string[]; xs: (number | undefined)[]; ys: (number | undefined)[] }

export function chartData(ch: SheetChart, values: (sheet: string) => Values | undefined): { lines: Line[]; cutAt: number } {
  let longest = 0;
  const read = (ref: string) => {
    const p = ref ? splitSheetRef(ref) : null;
    const v = p && values(p.sheet);
    if (!p || !v) return [];
    const keys: string[] = [];
    longest = Math.max(longest, (p.box.r2 - p.box.r1 + 1) * (p.box.c2 - p.box.c1 + 1));
    for (let r = p.box.r1; r <= p.box.r2 && keys.length < MAX_POINTS; r++) for (let c = p.box.c1; c <= p.box.c2 && keys.length < MAX_POINTS; c++) keys.push(`${idxToCol(c)}${r}`);
    return keys.map((k) => ({ t: v.text[k] ?? '', n: v.num[k] ?? v.dates[k] }));
  };
  const lines = ch.series.map((s, i) => {
    const cats = read(s.cat), ys = read(s.val);
    return { name: read(s.name)[0]?.t || `Série ${i + 1}`, cats: ys.map((_, j) => cats[j]?.t || (cats.length ? '' : String(j + 1))), xs: ys.map((_, j) => (cats.some((c) => c.n !== undefined) ? cats[j]?.n : j + 1)), ys: ys.map((y) => y.n) };
  });
  return { lines, cutAt: longest > MAX_POINTS ? MAX_POINTS : 0 };
}

/** Bar whose far end is rounded and whose base stays square. */
function bar(x: number, y: number, w: number, h: number, side: 'up' | 'down' | 'right' | 'left'): string {
  const r = Math.min(4, w / 2, h / 2);
  const at = { up: `M${x},${y + h}v${-(h - r)}q0,${-r} ${r},${-r}h${w - 2 * r}q${r},0 ${r},${r}v${h - r}z`, down: `M${x},${y}v${h - r}q0,${r} ${r},${r}h${w - 2 * r}q${r},0 ${r},${-r}v${-(h - r)}z`,
    right: `M${x},${y}h${w - r}q${r},0 ${r},${r}v${h - 2 * r}q0,${r} ${-r},${r}h${-(w - r)}z`, left: `M${x + w},${y}h${-(w - r)}q${-r},0 ${-r},${r}v${h - 2 * r}q0,${r} ${r},${r}h${w - r}z` };
  return at[side];
}

export function chartSvg(ch: SheetChart, values: (sheet: string) => Values | undefined): string {
  const { lines, cutAt } = chartData(ch, values);
  const note = (msg: string) => `<div style="padding:24px;color:${SOFT};background:#fff;">${esc(msg)}</div>`;
  if (ch.kind === 'other') return note('Ce type de graphique est conservé dans le fichier, mais Toolityy ne le dessine pas.');
  const all = lines.flatMap((l) => l.ys).filter((y): y is number => y !== undefined);
  if (!all.length) return note('Ce graphique ne trouve pas de nombres dans sa plage.');
  const color = (i: number) => COLORS[i % COLORS.length];
  const tip = (l: Line, j: number) => `<title>${esc([l.cats[j], l.name].filter(Boolean).join(' - '))} : ${show(l.ys[j]!)}</title>`;
  const text = (x: number, y: number, s: string, anchor = 'middle', fill = SOFT, extra = '') => `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="${anchor}" fill="${fill}" font-size="11"${extra}>${esc(s)}</text>`;
  let body = '';
  let legend = lines.length > 1 ? lines.map((l) => l.name) : [];

  if (ch.kind === 'pie') {
    const l = lines[0];
    let parts = l.ys.map((y, j) => ({ name: l.cats[j], y: Math.abs(y ?? 0) })).filter((p) => p.y > 0);
    // Beyond eight parts, the smallest are shown together.
    if (parts.length > 8) { parts = [...parts].sort((a, b) => b.y - a.y); parts = [...parts.slice(0, 7), { name: 'Autres', y: parts.slice(7).reduce((s, p) => s + p.y, 0) }]; }
    const sum = parts.reduce((s, p) => s + p.y, 0);
    const [cx, cy, r] = [W / 2, 158, 98];
    let a = -Math.PI / 2;
    parts.forEach((p, i) => {
      const part = p.y / sum, z = a + part * 2 * Math.PI, m = (a + z) / 2;
      const at = (t: number, d: number) => `${(cx + d * Math.cos(t)).toFixed(2)},${(cy + d * Math.sin(t)).toFixed(2)}`;
      const tt = `<title>${esc(p.name)} : ${show(p.y)} (${show(part * 100)} %)</title>`;
      body += part > 0.9999 ? `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${color(i)}">${tt}</circle>` : `<path d="M${cx},${cy}L${at(a, r)}A${r},${r} 0 ${part > 0.5 ? 1 : 0} 1 ${at(z, r)}Z" fill="${color(i)}" stroke="#fff" stroke-width="2">${tt}</path>`;
      if (part >= 0.04) body += text(cx + (r + 18) * Math.cos(m), cy + 4 + (r + 14) * Math.sin(m), `${Math.round(part * 100)} %`, 'middle', INK);
      a = z;
    });
    legend = parts.map((p) => p.name || '(vide)');
  } else {
    const flat = ch.kind === 'bar', scatter = ch.kind === 'scatter', bars = flat || ch.kind === 'column';
    const n = Math.max(...lines.map((l) => l.ys.length));
    const names = lines[0].cats;
    // A bar starts from zero; the other marks may use the whole height.
    const lo = Math.min(...all), hi = Math.max(...all);
    const ys = ticks(bars || lo > 0 && lo < hi * 0.6 ? Math.min(0, lo) : lo, bars ? Math.max(0, hi) : hi);
    const [y0, y1] = [ys[0], ys[ys.length - 1]];
    const left = flat ? 16 + Math.min(120, 6 * Math.max(...names.map((c) => cut(c, 18).length), 1)) : 16 + 6.5 * Math.max(...ys.map((t) => show(t).length));
    const box = { x: left, y: 40, w: W - left - 16, h: H - 40 - 60 };
    const val = (y: number) => (flat ? box.x + ((y - y0) / (y1 - y0)) * box.w : box.y + box.h - ((y - y0) / (y1 - y0)) * box.h);
    for (const t of ys) {
      const p = val(t);
      body += flat ? `<path d="M${p},${box.y}v${box.h}" stroke="${GRID}"/>` + text(p, box.y + box.h + 16, show(t)) : `<path d="M${box.x},${p}h${box.w}" stroke="${GRID}"/>` + text(box.x - 6, p + 4, show(t), 'end');
    }
    if (scatter) {
      const xs = lines.flatMap((l) => l.xs).filter((x): x is number => x !== undefined);
      const tx = ticks(Math.min(...xs), Math.max(...xs));
      const px = (x: number) => box.x + ((x - tx[0]) / (tx[tx.length - 1] - tx[0])) * box.w;
      for (const t of tx) body += text(px(t), box.y + box.h + 16, show(t));
      lines.forEach((l, i) => l.ys.forEach((y, j) => {
        if (y === undefined || l.xs[j] === undefined) return;
        body += `<circle cx="${px(l.xs[j]!).toFixed(1)}" cy="${val(y).toFixed(1)}" r="4.5" fill="${color(i)}" stroke="#fff" stroke-width="1.5"><title>${esc(l.name)} : ${show(l.xs[j]!)} ; ${show(y)}</title></circle>`;
      }));
    } else {
      const slot = (flat ? box.h : box.w) / n;
      const every = Math.max(1, Math.ceil((flat ? 14 : 56) / slot));
      for (let j = 0; j < n; j += every) {
        const m = (j + 0.5) * slot;
        body += flat ? text(box.x - 6, box.y + m + 4, cut(names[j] ?? '', 18), 'end') : text(box.x + m, box.y + box.h + 16, cut(names[j] ?? '', Math.max(4, Math.floor((slot * every) / 6.2))));
      }
      if (bars) {
        const each = Math.min(34, Math.max(1, (slot * 0.72) / lines.length)), gap = each > 5 ? 2 : 0;
        lines.forEach((l, i) => l.ys.forEach((y, j) => {
          if (!y) return;
          const at = (j + 0.5) * slot + (i - lines.length / 2) * each + gap / 2, zero = val(0), end = val(y), long = Math.max(0.5, Math.abs(end - zero));
          const d = flat ? bar(Math.min(zero, end), box.y + at, long, each - gap, y > 0 ? 'right' : 'left') : bar(box.x + at, Math.min(zero, end), each - gap, long, y > 0 ? 'up' : 'down');
          body += `<path d="${d}" fill="${color(i)}">${tip(l, j)}</path>`;
        }));
        body += flat ? `<path d="M${val(0)},${box.y}v${box.h}" stroke="${SOFT}"/>` : `<path d="M${box.x},${val(0)}h${box.w}" stroke="${SOFT}"/>`;
      } else {
        lines.forEach((l, i) => {
          let d = '', open = false, dots = '';
          l.ys.forEach((y, j) => {
            if (y === undefined) { open = false; return; }
            const [px, py] = [(box.x + (j + 0.5) * slot).toFixed(1), val(y).toFixed(1)];
            d += `${open ? 'L' : 'M'}${px},${py}`;
            open = true;
            // The target of the pointer is larger than the mark.
            dots += `<g>${n <= 40 ? `<circle cx="${px}" cy="${py}" r="4" fill="${color(i)}" stroke="#fff" stroke-width="1.5"/>` : ''}<circle cx="${px}" cy="${py}" r="10" fill="transparent"/>${tip(l, j)}</g>`;
          });
          body += `<path d="${d}" fill="none" stroke="${color(i)}" stroke-width="2" stroke-linejoin="round"/>${dots}`;
        });
      }
    }
  }
  if (legend.length) {
    const room = Math.floor((W - 24) / Math.min(4, legend.length));
    legend.slice(0, 8).forEach((t, i) => {
      const x = 12 + (i % 4) * room, y = H - 24 + Math.floor(i / 4) * 16;
      body += `<rect x="${x}" y="${y - 9}" width="10" height="10" rx="2" fill="${color(i)}"/>` + text(x + 15, y, cut(t, Math.floor(room / 6.5) - 2), 'start', INK);
    });
  }
  const title = ch.title ? text(W / 2, 22, cut(ch.title, 70), 'middle', INK, ' style="font-size:14px"') : '';
  return `<svg viewBox="0 0 ${W} ${H + (legend.length > 4 ? 14 : 0)}" role="img" aria-label="${esc(ch.title || 'Graphique')}" style="width:100%;display:block;background:#fff;font-family:'Segoe UI',sans-serif;">${title}${body}</svg>${cutAt ? note(`Seuls les ${numText(cutAt)} premiers points sont dessinés ici.`) : ''}`;
}
