/** Text layers of the photo studio: what was typed stays with the layer, so that it can be changed. */
import { openPhotoDialog } from './photoDialog';

export type TextStyle = 'gradient' | 'neon' | '3d' | 'outline' | 'solid';
export interface TextProps {
  value: string;
  font: string;
  /** Height of the letters, in pixels of the picture. */
  size: number;
  bold: boolean;
  italic: boolean;
  color: string;
  style: TextStyle;
  /** Centre of the text, in pixels of the layer. */
  x: number;
  y: number;
}

const STYLES: [TextStyle, string][] = [['gradient', 'Dégradé métallique'], ['neon', 'Néon'], ['3d', '3D'], ['outline', 'Contour épais'], ['solid', 'Couleur unie']];
const FONTS = [
  'Segoe UI', 'Arial', 'Arial Black', 'Bahnschrift', 'Calibri', 'Cambria', 'Candara', 'Century Gothic', 'Comic Sans MS', 'Consolas', 'Constantia', 'Corbel',
  'Courier New', 'Franklin Gothic Medium', 'Gabriola', 'Garamond', 'Georgia', 'Helvetica Neue', 'Impact', 'Ink Free', 'Lucida Console', 'Lucida Handwriting',
  'Palatino Linotype', 'Segoe Print', 'Segoe Script', 'Sitka Text', 'Sylfaen', 'Tahoma', 'Times New Roman', 'Trebuchet MS', 'Verdana',
  'Avenir', 'Futura', 'Didot', 'Baskerville', 'Menlo', 'DejaVu Sans', 'Liberation Serif', 'Ubuntu', 'Noto Sans',
];

let installed: string[] | null = null;
/** Fonts of the list present on this computer: a missing one is drawn with the fallback, so it has the same width. */
export function availableFonts(): string[] {
  if (installed) return installed;
  const c = document.createElement('canvas').getContext('2d')!, probe = 'mmmwwwiiil10OQ@';
  const width = (font: string) => { c.font = `72px ${font}`; return c.measureText(probe).width; };
  const mono = width('monospace'), serif = width('serif');
  installed = FONTS.filter((f) => width(`"${f}", monospace`) !== mono || width(`"${f}", serif`) !== serif);
  if (!installed.length) installed = ['Segoe UI', 'Arial'];
  return installed;
}

/** Text read back from a project file, or undefined when it is not usable. */
export function readTextProps(raw: any): TextProps | undefined {
  if (!raw || typeof raw.value !== 'string' || !raw.value.trim()) return undefined;
  const num = (v: unknown, d: number) => (Number.isFinite(Number(v)) ? Number(v) : d);
  return {
    value: raw.value.slice(0, 2000), font: String(raw.font || 'Segoe UI').replace(/["\\;]/g, ''), size: Math.max(4, Math.min(4000, num(raw.size, 72))),
    bold: raw.bold !== false, italic: raw.italic === true, color: /^#[0-9a-f]{6}$/i.test(raw.color) ? raw.color : '#ffffff',
    style: STYLES.some(([s]) => s === raw.style) ? raw.style : 'solid', x: num(raw.x, 0), y: num(raw.y, 0),
  };
}

export function drawText(c: CanvasRenderingContext2D, t: TextProps) {
  const lines = t.value.split('\n'), sz = t.size, step = sz * 1.2;
  c.save();
  c.font = `${t.italic ? 'italic ' : ''}${t.bold ? '900' : '400'} ${sz}px "${t.font}", system-ui, sans-serif`;
  c.textAlign = 'center'; c.textBaseline = 'middle';
  lines.forEach((txt, i) => {
    const cx = t.x, cy = t.y + (i - (lines.length - 1) / 2) * step;
    c.save();
    if (t.style === 'neon') { c.shadowColor = t.color; c.shadowBlur = Math.round(sz * 0.45); c.fillStyle = '#ffffff'; c.fillText(txt, cx, cy); c.strokeStyle = t.color; c.lineWidth = Math.max(2, sz / 24); c.strokeText(txt, cx, cy); }
    else if (t.style === 'gradient') { const g = c.createLinearGradient(cx, cy - sz / 2, cx, cy + sz / 2); g.addColorStop(0, '#ffffff'); g.addColorStop(0.5, t.color); g.addColorStop(1, '#0f172a'); c.shadowColor = 'rgba(0,0,0,0.65)'; c.shadowBlur = 14; c.shadowOffsetY = 5; c.fillStyle = g; c.fillText(txt, cx, cy); }
    else if (t.style === '3d') { c.fillStyle = '#0f172a'; for (let d = Math.max(4, Math.round(sz / 10)); d >= 1; d--) c.fillText(txt, cx + d, cy + d); c.fillStyle = t.color; c.fillText(txt, cx, cy); }
    else if (t.style === 'outline') { c.strokeStyle = '#0f172a'; c.lineWidth = Math.max(6, sz / 6); c.lineJoin = 'round'; c.strokeText(txt, cx, cy); c.fillStyle = t.color; c.fillText(txt, cx, cy); }
    else { c.fillStyle = t.color; c.fillText(txt, cx, cy); }
    c.restore();
  });
  c.restore();
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

/** Asks for the text and its look; `onChange` shows each change at once. Answers null when cancelled. */
export function askText(start: TextProps, title: string, onChange?: (t: TextProps) => void): Promise<TextProps | null> {
  return new Promise((resolve) => {
    let answer: TextProps | null = null;
    const fonts = [...new Set([start.font, ...availableFonts()])];
    const dlg = openPhotoDialog(`
      <h3 style="margin:0 0 8px;font-size:1rem">${title}</h3>
      <textarea class="t-input" data-value rows="3" style="width:100%" placeholder="Votre texte">${esc(start.value)}</textarea>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:8px;font-size:0.8rem">
        <label>Police<select class="t-select" data-font style="width:100%">${fonts.map((f) => `<option value="${esc(f)}" style="font-family:'${esc(f)}'"${f === start.font ? ' selected' : ''}>${esc(f)}</option>`).join('')}</select></label>
        <label>Effet<select class="t-select" data-style style="width:100%">${STYLES.map(([v, l]) => `<option value="${v}"${v === start.style ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
        <label>Taille (pixels de l’image)<input class="t-input" type="number" data-size min="4" max="4000" value="${Math.round(start.size)}" style="width:100%" /></label>
        <label>Couleur<br><input type="color" data-color value="${start.color}" style="width:60px;height:30px" /></label>
        <label><input type="checkbox" data-bold ${start.bold ? 'checked' : ''} /> Gras</label>
        <label><input type="checkbox" data-italic ${start.italic ? 'checked' : ''} /> Italique</label>
      </div>
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px">
        <button class="t-btn" data-cancel>Annuler</button><button class="t-btn t-btn-primary" data-ok>Valider</button>
      </div>`, { width: 460, onClose: () => resolve(answer) });
    // Leaves the picture visible while typing.
    dlg.el.style.background = 'transparent'; dlg.el.style.justifyContent = 'flex-end';
    const read = () => readTextProps({
      ...start, value: dlg.$<HTMLTextAreaElement>('[data-value]').value, font: dlg.$<HTMLSelectElement>('[data-font]').value, style: dlg.$<HTMLSelectElement>('[data-style]').value,
      size: Number(dlg.$<HTMLInputElement>('[data-size]').value) || start.size, color: dlg.$<HTMLInputElement>('[data-color]').value,
      bold: dlg.$<HTMLInputElement>('[data-bold]').checked, italic: dlg.$<HTMLInputElement>('[data-italic]').checked,
    });
    dlg.el.addEventListener('input', () => { const t = read(); if (t) onChange?.(t); });
    dlg.$('[data-cancel]').addEventListener('click', () => dlg.close());
    dlg.$('[data-ok]').addEventListener('click', () => { answer = read() ?? null; dlg.close(); });
    dlg.$<HTMLTextAreaElement>('[data-value]').focus();
  });
}
