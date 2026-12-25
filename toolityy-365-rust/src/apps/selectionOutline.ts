/** Exact outline of a selection, as closed loops of corner points in document pixels. */
import type { SelectionMask } from './gimpEngine';

export type Loop = number[]; // x0, y0, x1, y1…

const DX = [1, 0, -1, 0], DY = [0, 1, 0, -1]; // right, down, left, up

export function traceSelection(mask: SelectionMask): Loop[] {
  const { width: w, height: h, data } = mask, W = w + 1;
  const on = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && data[y * w + x] > 127;
  // For each corner point, the borders leaving it, the selected area always on their right.
  const edges = new Uint8Array(W * (h + 1));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (data[y * w + x] <= 127) continue;
    if (!on(x, y - 1)) edges[y * W + x] |= 1;
    if (!on(x + 1, y)) edges[y * W + x + 1] |= 2;
    if (!on(x, y + 1)) edges[(y + 1) * W + x + 1] |= 4;
    if (!on(x - 1, y)) edges[(y + 1) * W + x] |= 8;
  }
  const loops: Loop[] = [];
  for (let start = 0; start < edges.length; start++) {
    while (edges[start]) {
      let x = start % W, y = (start - x) / W, dir = [1, 2, 4, 8].findIndex((b) => edges[start] & b), last = -1;
      const loop: Loop = [];
      do {
        edges[y * W + x] &= ~(1 << dir);
        if (dir !== last) loop.push(x, y);
        last = dir;
        x += DX[dir]; y += DY[dir];
        const next = edges[y * W + x];
        // Where two areas touch by a corner, turn right: each keeps its own outline.
        dir = [(dir + 1) % 4, dir, (dir + 3) % 4].find((k) => next & (1 << k)) ?? -1;
      } while (dir >= 0);
      loops.push(loop);
    }
  }
  return loops;
}

const cache = new WeakMap<SelectionMask, Loop[]>();

export function drawSelectionOutline(c: CanvasRenderingContext2D, mask: SelectionMask, lineWidth: number) {
  let loops = cache.get(mask);
  if (!loops) { loops = traceSelection(mask); cache.set(mask, loops); }
  c.save();
  c.lineWidth = lineWidth;
  c.beginPath();
  for (const l of loops) {
    c.moveTo(l[0], l[1]);
    for (let i = 2; i < l.length; i += 2) c.lineTo(l[i], l[i + 1]);
    c.closePath();
  }
  c.strokeStyle = '#ffffff'; c.setLineDash([]); c.stroke();
  c.strokeStyle = '#0f172a'; c.setLineDash([lineWidth * 3, lineWidth * 3]); c.stroke();
  c.restore();
}
