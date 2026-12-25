/** Perspective correction: a four-sided area of the picture becomes a straight rectangle. */
import { openPhotoDialog } from './photoDialog';

export interface Pt { x: number; y: number }
/** Top left, top right, bottom right, bottom left, in pixels of the picture. */
export type Quad = [Pt, Pt, Pt, Pt];

export const fullQuad = (w: number, h: number): Quad => [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];

/** Sliders from -100 to 100. Only insets the corners, so that no empty area ever appears. */
export function keystone(q: Quad, vertical: number, horizontal: number): Quad {
  const mix = (a: Pt, b: Pt, t: number): Pt => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  const [tl, tr, br, bl] = q;
  const v = Math.max(-1, Math.min(1, vertical / 100)) * 0.3, h = Math.max(-1, Math.min(1, horizontal / 100)) * 0.3;
  let out: Quad = v >= 0 ? [mix(tl, tr, v), mix(tr, tl, v), br, bl] : [tl, tr, mix(br, bl, -v), mix(bl, br, -v)];
  const [a, b, c, d] = out;
  out = h >= 0 ? [mix(a, d, h), b, c, mix(d, a, h)] : [a, mix(b, c, -h), mix(c, b, -h), d];
  return out;
}

/** False when the corners cross each other or almost line up: there is nothing to straighten. */
export function isUsableQuad(q: Quad): boolean {
  let area = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
    if ((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) <= 0) return false;
    if (Math.hypot(b.x - a.x, b.y - a.y) < 8) return false;
    area += a.x * b.y - b.x * a.y;
  }
  return area / 2 > 256;
}

/** Longest opposite sides, so that no detail is lost, within about the size of the original. */
export function outputSize(q: Quad, maxPixels = Infinity): { w: number; h: number } {
  const d = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
  let w = Math.max(d(q[0], q[1]), d(q[3], q[2])), h = Math.max(d(q[0], q[3]), d(q[1], q[2]));
  const k = Math.min(1, Math.sqrt(maxPixels / (w * h)));
  w *= k; h *= k;
  return { w: Math.max(1, Math.round(w)), h: Math.max(1, Math.round(h)) };
}

/** Matrix from the rectangle 0,0,w,h to the four corners (Heckbert's closed form). */
export function rectToQuad(q: Quad, w: number, h: number): number[] {
  const [p0, p1, p2, p3] = q;
  const sx = p0.x - p1.x + p2.x - p3.x, sy = p0.y - p1.y + p2.y - p3.y;
  const dx1 = p1.x - p2.x, dx2 = p3.x - p2.x, dy1 = p1.y - p2.y, dy2 = p3.y - p2.y;
  const det = dx1 * dy2 - dx2 * dy1;
  const g = (sx * dy2 - dx2 * sy) / det, i = (dx1 * sy - sx * dy1) / det;
  return [
    (p1.x - p0.x + g * p1.x) / w, (p3.x - p0.x + i * p3.x) / h, p0.x,
    (p1.y - p0.y + g * p1.y) / w, (p3.y - p0.y + i * p3.y) / h, p0.y,
    g / w, i / h, 1,
  ];
}

interface Pixels { data: Uint8ClampedArray; width: number; height: number }

/** Rows y0 to y1 of the result, read from the picture with a bicubic filter. */
export function warpRows(src: Pixels, dst: Pixels, m: number[], y0: number, y1: number) {
  const { data: s, width: sw, height: sh } = src, { data: d, width: dw } = dst;
  const wx = new Float64Array(4), wy = new Float64Array(4);
  const weights = (t: number, w: Float64Array) => {
    w[0] = ((-0.5 * t + 1) * t - 0.5) * t; w[1] = (1.5 * t - 2.5) * t * t + 1;
    w[2] = ((-1.5 * t + 2) * t + 0.5) * t; w[3] = (0.5 * t - 0.5) * t * t;
  };
  for (let y = y0; y < y1; y++) {
    for (let x = 0; x < dw; x++) {
      const X = x + 0.5, Y = y + 0.5, z = m[6] * X + m[7] * Y + m[8];
      const u = (m[0] * X + m[1] * Y + m[2]) / z - 0.5, v = (m[3] * X + m[4] * Y + m[5]) / z - 0.5;
      const ix = Math.floor(u), iy = Math.floor(v);
      weights(u - ix, wx); weights(v - iy, wy);
      let r = 0, g = 0, b = 0, a = 0;
      for (let j = 0; j < 4; j++) {
        const row = Math.max(0, Math.min(sh - 1, iy - 1 + j)) * sw;
        for (let i = 0; i < 4; i++) {
          const k = (row + Math.max(0, Math.min(sw - 1, ix - 1 + i))) * 4;
          // Colours count according to their opacity: a transparent pixel must not darken its neighbours.
          const w = wx[i] * wy[j] * s[k + 3];
          r += w * s[k]; g += w * s[k + 1]; b += w * s[k + 2]; a += w;
        }
      }
      const o = (y * dw + x) * 4;
      if (a > 0.5) { d[o] = r / a; d[o + 1] = g / a; d[o + 2] = b / a; d[o + 3] = a; }
      else d[o + 3] = 0;
    }
  }
}

const yieldToUi = () => new Promise<void>((r) => setTimeout(r));

/** Full resolution correction, in slices so that the window keeps answering. */
export async function warpCanvas(src: HTMLCanvasElement, q: Quad, onProgress?: (share: number) => void, stopped = () => false): Promise<HTMLCanvasElement | null> {
  const { w, h } = outputSize(q, src.width * src.height * 1.5);
  const from = src.getContext('2d')!.getImageData(0, 0, src.width, src.height);
  const out = document.createElement('canvas'); out.width = w; out.height = h;
  const to = new ImageData(new Uint8ClampedArray(w * h * 4), w, h), m = rectToQuad(q, w, h);
  let last = performance.now();
  for (let y = 0; y < h; y += 16) {
    warpRows(from, to, m, y, Math.min(h, y + 16));
    if (performance.now() - last > 40) {
      onProgress?.(y / h);
      await yieldToUi();
      if (stopped()) return null;
      last = performance.now();
    }
  }
  out.getContext('2d')!.putImageData(to, 0, 0);
  return out;
}

/** Lets the user place the corners. Answers null when cancelled. */
export function askPerspective(picture: HTMLCanvasElement): Promise<Quad | null> {
  return new Promise((resolve) => {
    let answer: Quad | null = null;
    const k = Math.min(1, 640 / picture.width, 460 / picture.height);
    const sw = Math.max(1, Math.round(picture.width * k)), sh = Math.max(1, Math.round(picture.height * k));
    const dlg = openPhotoDialog(`
      <h3 style="margin:0 0 6px;font-size:1rem">Corriger la perspective</h3>
      <div class="t-muted" style="font-size:0.78rem;margin-bottom:8px">Placez les quatre coins sur les coins d’une façade, d’un tableau ou d’un document, ou utilisez les curseurs. Le résultat s’affiche à droite.</div>
      <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:flex-start;justify-content:center">
        <canvas data-src style="touch-action:none;cursor:crosshair;max-width:100%;border-radius:6px"></canvas>
        <canvas data-out style="max-width:320px;max-height:460px;border-radius:6px"></canvas>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:10px;font-size:0.78rem">
        <label>Verticale <span class="t-mono" data-vv>0</span><input type="range" data-v min="-100" max="100" value="0" style="width:100%" /></label>
        <label>Horizontale <span class="t-mono" data-hv>0</span><input type="range" data-h min="-100" max="100" value="0" style="width:100%" /></label>
      </div>
      <div style="display:flex;gap:8px;margin-top:12px;align-items:center">
        <span class="t-muted" data-msg style="font-size:0.76rem;flex:1"></span>
        <button class="t-btn" data-reset>Réinitialiser</button>
        <button class="t-btn" data-cancel>Annuler</button>
        <button class="t-btn t-btn-primary" data-ok>Appliquer</button>
      </div>`, { width: 1060, onClose: () => resolve(answer) });
    const cv = dlg.$<HTMLCanvasElement>('[data-src]'), pv = dlg.$<HTMLCanvasElement>('[data-out]');
    cv.width = sw; cv.height = sh;
    const small = document.createElement('canvas'); small.width = sw; small.height = sh;
    const smallCtx = small.getContext('2d')!; smallCtx.imageSmoothingQuality = 'high';
    smallCtx.drawImage(picture, 0, 0, sw, sh);
    const smallData = smallCtx.getImageData(0, 0, sw, sh);
    let base = fullQuad(sw, sh), held = -1;
    const vs = dlg.$<HTMLInputElement>('[data-v]'), hs = dlg.$<HTMLInputElement>('[data-h]');
    const current = () => keystone(base, Number(vs.value), Number(hs.value));

    const draw = () => {
      dlg.$('[data-vv]').textContent = vs.value; dlg.$('[data-hv]').textContent = hs.value;
      const q = current(), c = cv.getContext('2d')!, usable = isUsableQuad(q);
      c.clearRect(0, 0, sw, sh); c.drawImage(small, 0, 0);
      c.lineWidth = 2; c.strokeStyle = usable ? '#38bdf8' : '#ef4444'; c.fillStyle = '#ffffff';
      c.beginPath(); q.forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y))); c.closePath(); c.stroke();
      for (const p of q) { c.beginPath(); c.arc(p.x, p.y, 7, 0, Math.PI * 2); c.fill(); c.stroke(); }
      dlg.$<HTMLButtonElement>('[data-ok]').disabled = !usable;
      dlg.$('[data-msg]').textContent = usable ? '' : 'Les coins se croisent : écartez-les.';
      if (!usable) return;
      const { w, h } = outputSize(q, 160_000);
      pv.width = w; pv.height = h;
      const to = new ImageData(new Uint8ClampedArray(w * h * 4), w, h);
      warpRows(smallData, to, rectToQuad(q, w, h), 0, h);
      pv.getContext('2d')!.putImageData(to, 0, 0);
    };
    let raf = 0;
    const later = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; draw(); }); };

    const at = (e: PointerEvent): Pt => {
      const r = cv.getBoundingClientRect();
      return { x: Math.max(0, Math.min(sw, ((e.clientX - r.left) / r.width) * sw)), y: Math.max(0, Math.min(sh, ((e.clientY - r.top) / r.height) * sh)) };
    };
    cv.addEventListener('pointerdown', (e) => {
      const p = at(e), q = current();
      const dist = q.map((c) => Math.hypot(c.x - p.x, c.y - p.y));
      held = dist.indexOf(Math.min(...dist));
      // The corners take over from the sliders.
      base = q; vs.value = '0'; hs.value = '0';
      base[held] = p;
      cv.setPointerCapture?.(e.pointerId);
      later();
    });
    cv.addEventListener('pointermove', (e) => { if (held >= 0) { base[held] = at(e); later(); } });
    const release = () => { held = -1; };
    cv.addEventListener('pointerup', release); cv.addEventListener('pointercancel', release);
    vs.addEventListener('input', later); hs.addEventListener('input', later);
    dlg.$('[data-reset]').addEventListener('click', () => { base = fullQuad(sw, sh); vs.value = '0'; hs.value = '0'; draw(); });
    dlg.$('[data-cancel]').addEventListener('click', () => dlg.close());
    dlg.$('[data-ok]').addEventListener('click', () => {
      const q = current();
      if (!isUsableQuad(q)) return;
      answer = q.map((p) => ({ x: (p.x * picture.width) / sw, y: (p.y * picture.height) / sh })) as Quad;
      dlg.close();
    });
    draw();
  });
}
