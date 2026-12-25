/** Crop and straighten: shared geometry, and the window used in Develop. */
import { openPhotoDialog } from './photoDialog';

/** Part of the picture kept, from 0 to 1, in the picture as it is shown (turned and straightened). */
export interface CropRect { x: number; y: number; w: number; h: number }

export const CROP_RATIOS: [string, string][] = [
  ['', 'Libre'], ['orig', 'Proportions d’origine'], ['1:1', 'Carré 1:1'], ['4:5', '4:5'], ['5:4', '5:4'], ['2:3', '2:3'], ['3:2', '3:2 (10×15)'],
  ['3:4', '3:4'], ['4:3', '4:3'], ['9:16', '9:16 (story)'], ['16:9', '16:9 (écran)'], ['210:297', 'A4 portrait'], ['297:210', 'A4 paysage'],
];
export const ratioOptions = () => CROP_RATIOS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');

/** Width divided by height, or 0 when free. */
export function ratioValue(choice: string, w: number, h: number): number {
  if (choice === 'orig') return w / h;
  const [a, b] = choice.split(':').map(Number);
  return a > 0 && b > 0 ? a / b : 0;
}

/** Rectangle drawn from a fixed corner to the pointer, with the wanted proportions, inside w x h. */
export function rectFrom(ax: number, ay: number, x: number, y: number, ratio: number, w: number, h: number): CropRect {
  const dx = Math.max(0, Math.min(w, x)) - ax, dy = Math.max(0, Math.min(h, y)) - ay;
  let rw = Math.abs(dx), rh = Math.abs(dy);
  if (ratio > 0) {
    rw = Math.max(rw, rh * ratio);
    const roomX = dx < 0 ? ax : w - ax, roomY = dy < 0 ? ay : h - ay;
    rw = Math.min(rw, roomX, roomY * ratio);
    rh = rw / ratio;
  }
  return { x: dx < 0 ? ax - rw : ax, y: dy < 0 ? ay - rh : ay, w: rw, h: rh };
}

export function readCrop(raw: any): CropRect | undefined {
  const v = raw && ['x', 'y', 'w', 'h'].map((k) => Number(raw[k]));
  if (!v || v.some((n: number) => !Number.isFinite(n))) return undefined;
  const x = Math.max(0, Math.min(0.99, v[0])), y = Math.max(0, Math.min(0.99, v[1]));
  const w = Math.max(0.01, Math.min(1 - x, v[2])), h = Math.max(0.01, Math.min(1 - y, v[3]));
  return x < 0.0005 && y < 0.0005 && w > 0.999 && h > 0.999 ? undefined : { x, y, w, h };
}

/** The same area once the picture is turned a quarter to the right. */
export const turnCrop = (c: CropRect): CropRect => ({ x: 1 - c.y - c.h, y: c.x, w: c.h, h: c.w });
export const mirrorCrop = (c: CropRect): CropRect => ({ ...c, x: 1 - c.x - c.w });

/** Enlargement needed so that a tilted picture leaves no empty corner. */
export function coverScale(w: number, h: number, deg: number): number {
  const a = Math.abs((deg * Math.PI) / 180), cos = Math.cos(a), sin = Math.sin(a);
  return Math.max((w * cos + h * sin) / w, (w * sin + h * cos) / h);
}

/** `draw(deg)` gives the picture as shown in Develop, straightened by that angle but not cropped. */
export function askCrop(draw: (deg: number) => HTMLCanvasElement, startCrop: CropRect | undefined, startDeg: number): Promise<{ crop: CropRect | undefined; straighten: number } | null> {
  return new Promise((resolve) => {
    let answer: { crop: CropRect | undefined; straighten: number } | null = null;
    const dlg = openPhotoDialog(`
      <h3 style="margin:0 0 8px;font-size:1rem">Recadrer et redresser</h3>
      <canvas data-cv style="display:block;margin:0 auto;max-width:100%;touch-action:none;cursor:crosshair;border-radius:6px"></canvas>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:10px;font-size:0.8rem">
        <label>Redresser <span class="t-mono" data-degv></span><input type="range" data-deg min="-20" max="20" step="0.1" style="width:100%" /></label>
        <label>Proportions<select class="t-select" data-ratio style="width:100%">${ratioOptions()}</select></label>
      </div>
      <div style="display:flex;gap:8px;margin-top:12px;align-items:center">
        <span class="t-mono t-muted" data-size style="font-size:0.76rem;flex:1"></span>
        <button class="t-btn" data-reset>Réinitialiser</button><button class="t-btn" data-cancel>Annuler</button><button class="t-btn t-btn-primary" data-ok>Appliquer</button>
      </div>`, { width: 860, onClose: () => resolve(answer) });
    const cv = dlg.$<HTMLCanvasElement>('[data-cv]'), deg = dlg.$<HTMLInputElement>('[data-deg]'), sel = dlg.$<HTMLSelectElement>('[data-ratio]');
    deg.value = String(startDeg);
    let pic = draw(startDeg);
    const W = pic.width, H = pic.height;
    cv.width = W; cv.height = H;
    let r: CropRect = startCrop ? { x: startCrop.x * W, y: startCrop.y * H, w: startCrop.w * W, h: startCrop.h * H } : { x: 0, y: 0, w: W, h: H };
    const paint = () => {
      dlg.$('[data-degv]').textContent = `${Number(deg.value).toFixed(1)}°`;
      const c = cv.getContext('2d')!;
      c.clearRect(0, 0, W, H); c.drawImage(pic, 0, 0);
      c.fillStyle = 'rgba(0,0,0,0.55)';
      c.fillRect(0, 0, W, r.y); c.fillRect(0, r.y + r.h, W, H - r.y - r.h);
      c.fillRect(0, r.y, r.x, r.h); c.fillRect(r.x + r.w, r.y, W - r.x - r.w, r.h);
      c.strokeStyle = 'rgba(255,255,255,0.45)'; c.lineWidth = 1;
      for (let i = 1; i < 3; i++) {
        c.beginPath(); c.moveTo(r.x + (r.w * i) / 3, r.y); c.lineTo(r.x + (r.w * i) / 3, r.y + r.h); c.stroke();
        c.beginPath(); c.moveTo(r.x, r.y + (r.h * i) / 3); c.lineTo(r.x + r.w, r.y + (r.h * i) / 3); c.stroke();
      }
      c.strokeStyle = '#38bdf8'; c.lineWidth = 2; c.strokeRect(r.x, r.y, r.w, r.h);
      c.fillStyle = '#ffffff';
      for (const [x, y] of corners()) c.fillRect(x - 5, y - 5, 10, 10);
      dlg.$('[data-size]').textContent = `${Math.round((r.w / W) * 100)} % × ${Math.round((r.h / H) * 100)} % de l’image`;
    };
    const corners = () => [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]];
    let grab: { fixed?: number[]; move?: { x: number; y: number; from: CropRect } } | null = null;
    const at = (e: PointerEvent) => { const b = cv.getBoundingClientRect(); return { x: ((e.clientX - b.left) / b.width) * W, y: ((e.clientY - b.top) / b.height) * H }; };
    cv.addEventListener('pointerdown', (e) => {
      const p = at(e), near = corners().findIndex(([x, y]) => Math.hypot(x - p.x, y - p.y) < 16);
      const whole = r.w > W - 1 && r.h > H - 1;
      if (near >= 0) grab = { fixed: corners()[(near + 2) % 4] };
      else if (!whole && p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h) grab = { move: { ...p, from: { ...r } } };
      else grab = { fixed: [Math.max(0, Math.min(W, p.x)), Math.max(0, Math.min(H, p.y))] };
      cv.setPointerCapture?.(e.pointerId);
    });
    cv.addEventListener('pointermove', (e) => {
      if (!grab) return;
      const p = at(e);
      if (grab.move) {
        const { from } = grab.move;
        r = { ...from, x: Math.max(0, Math.min(W - from.w, from.x + p.x - grab.move.x)), y: Math.max(0, Math.min(H - from.h, from.y + p.y - grab.move.y)) };
      } else {
        const next = rectFrom(grab.fixed![0], grab.fixed![1], p.x, p.y, ratioValue(sel.value, W, H), W, H);
        if (next.w > 8 && next.h > 8) r = next;
      }
      paint();
    });
    const release = () => { grab = null; };
    cv.addEventListener('pointerup', release); cv.addEventListener('pointercancel', release);
    sel.addEventListener('change', () => {
      const k = ratioValue(sel.value, W, H);
      if (!k) return;
      // Largest area of that shape around the current centre.
      const cx = r.x + r.w / 2, cy = r.y + r.h / 2, w = Math.min(r.w, r.h * k), h = w / k;
      r = { x: cx - w / 2, y: cy - h / 2, w, h };
      paint();
    });
    let raf = 0;
    deg.addEventListener('input', () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; pic = draw(Number(deg.value)); paint(); }); });
    dlg.$('[data-reset]').addEventListener('click', () => { deg.value = '0'; sel.value = ''; pic = draw(0); r = { x: 0, y: 0, w: W, h: H }; paint(); });
    dlg.$('[data-cancel]').addEventListener('click', () => dlg.close());
    dlg.$('[data-ok]').addEventListener('click', () => {
      answer = { crop: readCrop({ x: r.x / W, y: r.y / H, w: r.w / W, h: r.h / H }), straighten: Number(deg.value) };
      dlg.close();
    });
    paint();
  });
}
