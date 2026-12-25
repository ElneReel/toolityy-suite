/** Crop, fonts, .cube filters and ripple delete of the video editor. */

export interface Crop { l: number; t: number; r: number; b: number }

/** Clip properties added after the first project format; absent from older projects. */
export interface ClipExtras {
  /** Cut from each side of the source, in %. */
  crop?: Crop;
  fontFamily?: string;
  /** Key of a filter in the project's `customLuts`. */
  cubeId?: string;
}

export interface CubeLut { name: string; size: number; /** RGB bytes, red changing first. */ data: Uint8Array }

export const TEXT_FONTS = [
  'Segoe UI', 'Arial', 'Arial Black', 'Bahnschrift', 'Calibri', 'Cambria', 'Comic Sans MS', 'Consolas', 'Courier New',
  'Georgia', 'Impact', 'Segoe Print', 'Segoe Script', 'Tahoma', 'Times New Roman', 'Trebuchet MS', 'Verdana'
];

export function fontCss(family: string | undefined): string {
  const safe = (family || '').replace(/["\\;{}]/g, '').trim();
  return `${safe ? `"${safe}", ` : ''}"Segoe UI", system-ui, sans-serif`;
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** Valid crop, or undefined when nothing is cut. At least a tenth of the picture stays. */
export function cleanCrop(c: Partial<Crop> | undefined): Crop | undefined {
  const n = (v: unknown) => clamp(Number(v) || 0, 0, 90);
  const l = n(c?.l), t = n(c?.t), r = Math.min(n(c?.r), 90 - l), b = Math.min(n(c?.b), 90 - t);
  return l || t || r || b ? { l, t, r, b } : undefined;
}

/** Part of the source to draw, in source pixels. */
export function cropRect(w: number, h: number, c: Crop | undefined) {
  if (!c) return { x: 0, y: 0, w, h };
  return { x: (w * c.l) / 100, y: (h * c.t) / 100, w: Math.max(1, (w * (100 - c.l - c.r)) / 100), h: Math.max(1, (h * (100 - c.t - c.b)) / 100) };
}

/** Removes a clip and pulls back what follows it on the same track. */
export function rippleRemove<T extends { id: string; track: string; startSec: number; durationSec: number }>(clips: T[], id: string): T[] {
  const gone = clips.find((c) => c.id === id);
  if (!gone) return clips;
  const rest = clips.filter((c) => c !== gone), end = gone.startSec + gone.durationSec;
  // What overlaps the removed clip stays; the gap closed is only the empty part.
  const from = Math.max(gone.startSec, ...rest.filter((c) => c.track === gone.track && c.startSec < end - 0.01).map((c) => Math.min(end, c.startSec + c.durationSec)));
  for (const c of rest) if (c.track === gone.track && c.startSec >= end - 0.01) c.startSec = Math.max(0, Math.round((c.startSec - (end - from)) * 1000) / 1000);
  return rest;
}

/** Reads a 3D .cube filter. */
export function parseCube(text: string, name = 'Filtre'): CubeLut {
  let size = 0, title = '';
  const min = [0, 0, 0], max = [1, 1, 1], values: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [k, ...rest] = line.split(/\s+/);
    if (k === 'TITLE') title = line.slice(5).trim().replace(/^"|"$/g, '');
    else if (k === 'LUT_1D_SIZE') throw new Error('filtre « 1D » : seuls les filtres 3D (LUT_3D_SIZE) sont acceptés.');
    else if (k === 'LUT_3D_SIZE') size = Number(rest[0]);
    else if (k === 'DOMAIN_MIN' || k === 'DOMAIN_MAX') rest.slice(0, 3).forEach((v, i) => { (k === 'DOMAIN_MIN' ? min : max)[i] = Number(v); });
    else if (/^[-+.\d]/.test(k)) for (const v of [k, rest[0], rest[1]]) values.push(Number(v));
  }
  if (!Number.isInteger(size) || size < 2 || size > 65) throw new Error('ce fichier n’est pas un filtre .cube 3D valide.');
  if (min.some((v) => Math.abs(v) > 0.001) || max.some((v) => Math.abs(v - 1) > 0.001)) throw new Error('ce filtre est prévu pour des images HDR ou LOG étendues, non prises en charge.');
  if (values.length !== size ** 3 * 3 || values.some((v) => !Number.isFinite(v))) throw new Error('filtre .cube incomplet ou endommagé.');
  return { name: (title || name).slice(0, 60), size, data: Uint8Array.from(values, (v) => Math.round(clamp(v, 0, 1) * 255)) };
}

/** Colour after the filter, 0 to 255, between the points of the grid. */
export function sampleCube(lut: CubeLut, r: number, g: number, b: number): [number, number, number] {
  const n = lut.size, p = [r, g, b].map((v) => (clamp(v, 0, 255) / 255) * (n - 1));
  const lo = p.map((v) => Math.min(n - 2, Math.floor(v))), f = p.map((v, i) => v - lo[i]);
  const out: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < 8; i++) {
    const c = [i & 1, (i >> 1) & 1, i >> 2];
    const w = c.reduce((m, bit, k) => m * (bit ? f[k] : 1 - f[k]), 1);
    if (!w) continue;
    const at = 3 * (lo[0] + c[0] + n * (lo[1] + c[1] + n * (lo[2] + c[2])));
    for (let k = 0; k < 3; k++) out[k] += w * lut.data[at + k];
  }
  return out;
}

const bytesToB64 = (u: Uint8Array) => { let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); };

export function lutsToJson(luts: Map<string, CubeLut>, used: Set<string | undefined>) {
  return Object.fromEntries([...luts].filter(([id]) => used.has(id)).map(([id, l]) => [id, { name: l.name, size: l.size, data: bytesToB64(l.data) }]));
}

/** Puts back what the shared project reader does not know. `clips` are in the order of the file. */
export function restoreExtras(rawJson: string, clips: (ClipExtras & object)[]): Map<string, CubeLut> {
  const luts = new Map<string, CubeLut>();
  let obj: any;
  try { obj = JSON.parse(rawJson); } catch { return luts; }
  for (const [id, l] of Object.entries<any>(obj?.customLuts || {})) {
    try {
      const data = Uint8Array.from(atob(l.data), (c) => c.charCodeAt(0)), size = Number(l.size);
      if (Number.isInteger(size) && size >= 2 && size <= 65 && data.length === size ** 3 * 3) luts.set(id, { name: String(l.name || 'Filtre'), size, data });
    } catch { /* damaged filter: the clip keeps its own colours */ }
  }
  const raws = (Array.isArray(obj?.clips) ? obj.clips : []).filter((c: any) => c && typeof c === 'object');
  clips.forEach((c, i) => {
    const r = raws[i]; if (!r) return;
    const crop = cleanCrop(r.crop);
    if (crop) c.crop = crop;
    if (typeof r.fontFamily === 'string' && r.fontFamily) c.fontFamily = r.fontFamily.slice(0, 80);
    if (typeof r.cubeId === 'string' && luts.has(r.cubeId)) c.cubeId = r.cubeId;
  });
  return luts;
}

type Drawable = HTMLVideoElement | HTMLImageElement | HTMLCanvasElement;

/** Applies .cube filters on the graphics card, or slowly on the processor when WebGL2 is missing. */
export function createCubeRenderer() {
  let gl: WebGL2RenderingContext | null | undefined;
  let glCanvas: HTMLCanvasElement, maxSize = 4096;
  let locSize: WebGLUniformLocation | null = null;
  const textures = new Map<CubeLut, WebGLTexture>();
  const flat = document.createElement('canvas');

  function init(): WebGL2RenderingContext | null {
    glCanvas = document.createElement('canvas');
    const g = glCanvas.getContext('webgl2', { premultipliedAlpha: true, preserveDrawingBuffer: true }) as WebGL2RenderingContext | null;
    if (!g || typeof g.texImage3D !== 'function' || !g.createShader(g.VERTEX_SHADER)) return null;
    const shader = (type: number, src: string) => { const s = g.createShader(type)!; g.shaderSource(s, src); g.compileShader(s); return s; };
    const prog = g.createProgram()!;
    g.attachShader(prog, shader(g.VERTEX_SHADER, `#version 300 es
      out vec2 uv;
      void main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); uv = vec2(p.x, 1.0 - p.y); gl_Position = vec4(p * 2.0 - 1.0, 0, 1); }`));
    g.attachShader(prog, shader(g.FRAGMENT_SHADER, `#version 300 es
      precision highp float; precision highp sampler3D;
      in vec2 uv; out vec4 o; uniform sampler2D img; uniform sampler3D lut; uniform float n;
      void main() { vec4 c = texture(img, uv); o = vec4(texture(lut, c.rgb * (n - 1.0) / n + 0.5 / n).rgb * c.a, c.a); }`));
    g.linkProgram(prog);
    if (!g.getProgramParameter(prog, g.LINK_STATUS)) return null;
    g.useProgram(prog);
    g.uniform1i(g.getUniformLocation(prog, 'img'), 0); g.uniform1i(g.getUniformLocation(prog, 'lut'), 1);
    locSize = g.getUniformLocation(prog, 'n');
    g.bindVertexArray(g.createVertexArray());
    g.activeTexture(g.TEXTURE0); g.bindTexture(g.TEXTURE_2D, g.createTexture());
    for (const [k, v] of [[g.TEXTURE_MIN_FILTER, g.LINEAR], [g.TEXTURE_MAG_FILTER, g.LINEAR], [g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE], [g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE]]) g.texParameteri(g.TEXTURE_2D, k, v);
    g.pixelStorei(g.UNPACK_ALIGNMENT, 1);
    maxSize = g.getParameter(g.MAX_TEXTURE_SIZE) || 4096;
    return g;
  }

  function lutTexture(g: WebGL2RenderingContext, lut: CubeLut) {
    g.activeTexture(g.TEXTURE1);
    let t = textures.get(lut);
    if (t) { g.bindTexture(g.TEXTURE_3D, t); return; }
    t = g.createTexture()!;
    textures.set(lut, t);
    g.bindTexture(g.TEXTURE_3D, t);
    for (const [k, v] of [[g.TEXTURE_MIN_FILTER, g.LINEAR], [g.TEXTURE_MAG_FILTER, g.LINEAR], [g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE], [g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE], [g.TEXTURE_WRAP_R, g.CLAMP_TO_EDGE]]) g.texParameteri(g.TEXTURE_3D, k, v);
    g.texImage3D(g.TEXTURE_3D, 0, g.RGB8, lut.size, lut.size, lut.size, 0, g.RGB, g.UNSIGNED_BYTE, lut.data);
  }

  /** The picture with its new colours, same size as the source; the source itself if nothing works. */
  return function apply(src: Drawable, w: number, h: number, lut: CubeLut): Drawable {
    try {
      if (gl === undefined || gl?.isContextLost()) { textures.clear(); gl = init(); }
      if (gl && w <= maxSize && h <= maxSize) {
        if (glCanvas.width !== w || glCanvas.height !== h) { glCanvas.width = w; glCanvas.height = h; }
        gl.viewport(0, 0, w, h);
        lutTexture(gl, lut);
        gl.activeTexture(gl.TEXTURE0);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
        gl.uniform1f(locSize, lut.size);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        return glCanvas;
      }
      const k = Math.min(1, Math.sqrt((640 * 360) / (w * h))), cw = Math.max(1, Math.round(w * k)), ch = Math.max(1, Math.round(h * k));
      flat.width = cw; flat.height = ch;
      const c = flat.getContext('2d', { willReadFrequently: true })!;
      c.drawImage(src, 0, 0, cw, ch);
      const img = c.getImageData(0, 0, cw, ch), d = img.data;
      for (let i = 0; i < d.length; i += 4) { const o = sampleCube(lut, d[i], d[i + 1], d[i + 2]); d[i] = o[0]; d[i + 1] = o[1]; d[i + 2] = o[2]; }
      c.putImageData(img, 0, 0);
      return flat;
    } catch { return src; }
  };
}
