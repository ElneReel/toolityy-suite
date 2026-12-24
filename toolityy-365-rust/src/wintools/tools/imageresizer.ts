import { open } from '@tauri-apps/plugin-dialog';
import { listen } from '@tauri-apps/api/event';
import { errText, esc, ToolCtx, wt } from '../api';

export interface Size { name: string; fit: 'fit' | 'fill' | 'stretch'; width: number; height: number; unit: 'px' | 'cm' | 'in' | '%' }

export const SIZES: Size[] = [
  { name: 'Petite', fit: 'fit', width: 854, height: 480, unit: 'px' },
  { name: 'Moyenne', fit: 'fit', width: 1366, height: 768, unit: 'px' },
  { name: 'Grande', fit: 'fit', width: 1920, height: 1080, unit: 'px' },
  { name: 'Téléphone', fit: 'fit', width: 320, height: 568, unit: 'px' }
];
const CUSTOM: Size = { name: 'Personnalisée', fit: 'fit', width: 1024, height: 640, unit: 'px' };
const DEFAULTS = { shrinkOnly: false, ignoreOrientation: true, removeMetadata: false, replace: false, keepDate: false, quality: 90, fileName: '%1 (%2)', fallback: 'jpg', pngInterlace: '', tiff: '' };
const FITS = [['fit', 'Ajuster'], ['fill', 'Remplir et couper'], ['stretch', 'Étirer']];
const UNITS = [['px', 'pixels'], ['cm', 'cm'], ['in', 'pouces'], ['%', '%']];
const EXT = ['jpg', 'jpeg', 'jpe', 'jfif', 'png', 'bmp', 'dib', 'rle', 'gif', 'tif', 'tiff', 'jxr', 'wdp', 'webp', 'heic'];

const select = (name: string, label: string, list: string[][], v: string) => `<select class="t-select" name="${name}" aria-label="${esc(label)}" style="width:auto;">${list.map(([k, t]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
/** Only the width counts in percent, unless the image is stretched. */
const oneNumber = (s: Size) => s.unit === '%' && s.fit !== 'stretch';
export const describe = (s: Size) => `${FITS.find((f) => f[0] === s.fit)![1]} : ${oneNumber(s) ? `${s.width} %` : `${s.width || 'auto'} × ${s.height || 'auto'} ${UNITS.find((u) => u[0] === s.unit)![1]}`}`;

const sizeFields = (s: Size) => `${select('fit', 'Façon de remplir', FITS, s.fit)}
  <input class="t-input" name="width" type="number" min="0" max="100000" step="any" value="${s.width}" aria-label="Largeur (0 : automatique)" style="width:90px;" /><span data-x ${oneNumber(s) ? 'hidden' : ''}>×</span>
  <input class="t-input" name="height" type="number" min="0" max="100000" step="any" value="${s.height}" aria-label="Hauteur (0 : automatique)" style="width:90px;" ${oneNumber(s) ? 'hidden' : ''} />${select('unit', 'Unité', UNITS, s.unit)}`;

function readSize(r: HTMLElement, name: string): Size {
  const v = (n: string) => (r.querySelector(`[name="${n}"]`) as HTMLInputElement).value;
  const num = (n: string) => Math.max(0, Number(v(n)) || 0);
  const s = { name, fit: v('fit') as Size['fit'], width: num('width'), height: num('height'), unit: v('unit') as Size['unit'] };
  (r.querySelector('[name="height"]') as HTMLElement).hidden = (r.querySelector('[data-x]') as HTMLElement).hidden = oneNumber(s);
  return s;
}

const sizesOf = (ctx: ToolCtx): Size[] => (Array.isArray(ctx.opts.sizes) && ctx.opts.sizes.length ? ctx.opts.sizes : SIZES).map((s: Size) => ({ ...s }));
const optsOf = (ctx: ToolCtx) => Object.fromEntries(Object.entries(DEFAULTS).map(([k, v]) => [k, ctx.opts[k] ?? v]));

export function options(host: HTMLElement, ctx: ToolCtx) {
  let sizes = sizesOf(ctx);
  host.innerHTML = `<p class="t-muted" style="margin:0 0 12px;">Clic droit sur des images, puis « Redimensionner les images… ».</p><div data-main></div>
    <details style="margin-top:14px;"><summary>Tailles proposées</summary><div data-sizes></div><div class="t-row" style="margin-top:6px;"><button type="button" class="t-btn t-btn-sm" data-add>Ajouter une taille</button><button type="button" class="t-btn t-btn-sm" data-reset>Tailles de départ</button></div></details>
    <details style="margin-top:8px;"><summary>Réglages des fichiers</summary><div style="display:grid;gap:8px;margin-top:8px;">
      <label>Nom des nouvelles images <input class="t-input" data-o="fileName" value="${esc(optsOf(ctx).fileName)}" spellcheck="false" /></label>
      <span class="t-muted">%1 : nom de l’image, %2 : nom de la taille, %3 et %4 : taille choisie, %5 et %6 : taille obtenue. Une barre \\ crée un dossier.</span>
      <label class="t-row">Qualité JPEG <input class="t-input" type="number" min="1" max="100" data-o="quality" value="${esc(optsOf(ctx).quality)}" style="width:90px;" /></label>
      <label class="t-row">Affichage progressif des PNG <select class="t-select" data-o="pngInterlace" style="width:auto;"><option value="">Automatique</option><option value="on">Oui</option><option value="off">Non</option></select></label>
      <label class="t-row">Compression TIFF <select class="t-select" data-o="tiff" style="width:auto;"><option value="">Automatique</option><option value="1">Aucune</option><option value="2">CCITT3</option><option value="3">CCITT4</option><option value="4">LZW</option><option value="5">RLE</option><option value="6">ZIP</option></select></label>
      <label class="t-row">Si Windows ne sait pas écrire le format d’origine <select class="t-select" data-o="fallback" style="width:auto;">${['jpg', 'png', 'bmp', 'tiff', 'gif', 'jxr'].map((f) => `<option value="${f}">${f.toUpperCase()}</option>`).join('')}</select></label>
      <label class="t-row"><input type="checkbox" data-o="keepDate" /> Garder la date de l’image d’origine</label></div></details>`;
  const box = host.querySelector('[data-sizes]') as HTMLElement, main = host.querySelector('[data-main]') as HTMLElement;
  const save = async () => { await ctx.setOpts({ sizes }); m.refresh(); };
  function paint() {
    box.innerHTML = sizes.map((s, i) => `<div class="t-row" data-i="${i}" style="margin-top:6px;flex-wrap:wrap;"><input class="t-input" name="name" value="${esc(s.name)}" aria-label="Nom" maxlength="60" style="width:140px;" />${sizeFields(s)}<button type="button" class="t-btn t-btn-sm" data-del aria-label="Retirer ${esc(s.name)}" ${sizes.length > 1 ? '' : 'disabled'}>✕</button></div>`).join('');
    box.querySelectorAll<HTMLElement>('[data-i]').forEach((r) => {
      const i = Number(r.dataset.i);
      r.addEventListener('change', () => { sizes[i] = readSize(r, (r.querySelector('[name="name"]') as HTMLInputElement).value.trim() || 'Taille'); void save(); });
      r.querySelector('[data-del]')!.addEventListener('click', () => { sizes.splice(i, 1); paint(); void save(); });
    });
  }
  host.querySelector('[data-add]')!.addEventListener('click', () => { sizes.push({ ...CUSTOM, name: `Taille ${sizes.length + 1}` }); paint(); void save(); });
  host.querySelector('[data-reset]')!.addEventListener('click', () => { sizes = SIZES.map((s) => ({ ...s })); paint(); void save(); });
  host.querySelectorAll<HTMLInputElement>('[data-o]').forEach((e) => {
    const k = e.dataset.o!, v = optsOf(ctx)[k];
    if (e.type === 'checkbox') e.checked = !!v; else e.value = String(v);
    e.addEventListener('change', () => {
      if (k === 'quality') e.value = String(Math.min(100, Math.max(1, Math.round(Number(e.value)) || 90)));
      if (k === 'fileName') e.value = e.value.trim() || DEFAULTS.fileName;
      void ctx.setOpts({ [k]: e.type === 'checkbox' ? e.checked : k === 'quality' ? Number(e.value) : e.value });
    });
  });
  const m = mount(main, ctx, []);
  paint();
}

export async function panel(host: HTMLElement, ctx: ToolCtx) {
  const take = async () => (await wt.takeSelection(ctx.id))?.files;
  const m = mount(host, ctx, (await take()) || []);
  await listen('wt-selection', async () => { const f = await take(); if (f) m.set(f); });
}

function mount(host: HTMLElement, ctx: ToolCtx, first: string[]) {
  let files = first, run = 0, busy = false;
  const custom: Size = { ...CUSTOM, ...(ctx.opts.custom || {}), name: CUSTOM.name };
  host.innerHTML = `
    <div class="t-row" style="flex-wrap:wrap;"><button type="button" class="t-btn" data-pick>Choisir des images…</button><span data-count class="t-muted"></span></div>
    <div data-sizes role="radiogroup" aria-label="Taille" style="display:grid;gap:6px;margin:12px 0;"></div>
    <div data-custom class="t-row" style="flex-wrap:wrap;margin-bottom:10px;" hidden>${sizeFields(custom)}</div>
    ${[['shrinkOnly', 'Réduire seulement, ne jamais agrandir'], ['ignoreOrientation', 'Tourner la taille pour les images en hauteur'], ['replace', 'Remplacer les images (les originaux vont à la corbeille)'], ['removeMetadata', 'Retirer les informations cachées : lieu, appareil, auteur…']].map(([k, l]) => `<label class="t-row" style="margin-top:4px;"><input type="checkbox" data-o="${k}" ${optsOf(ctx)[k] ? 'checked' : ''} /> ${esc(l)}</label>`).join('')}
    <div class="t-row" style="margin-top:12px;"><button type="button" class="t-btn t-btn-primary" data-go disabled>Redimensionner</button><button type="button" class="t-btn" data-stop hidden>Arrêter</button><span data-state role="status"></span></div>
    <progress data-bar hidden style="width:100%;margin-top:8px;"></progress><div data-errors style="margin-top:8px;"></div>`;
  const $ = <T extends HTMLElement>(s: string) => host.querySelector(s) as T;
  const go = $<HTMLButtonElement>('[data-go]'), state = $('[data-state]'), group = `wt-size-${Math.random().toString(36).slice(2)}`;
  let sizes: Size[] = [], chosen = 0;
  const size = () => (chosen < sizes.length ? sizes[chosen] : readSize($('[data-custom]'), CUSTOM.name));
  const opts = () => ({ ...optsOf(ctx), ...Object.fromEntries([...host.querySelectorAll<HTMLInputElement>('[data-o]')].map((c) => [c.dataset.o!, c.checked])) });

  function refresh() {
    sizes = sizesOf(ctx);
    chosen = Math.min(Number.isInteger(ctx.opts.selected) ? ctx.opts.selected : 0, sizes.length);
    $('[data-sizes]').innerHTML = [...sizes, custom].map((s, i) => `<label class="t-row"><input type="radio" name="${group}" value="${i}" ${i === chosen ? 'checked' : ''} /> <strong>${esc(s.name)}</strong> <span class="t-muted">${i < sizes.length ? esc(describe(s)) : ''}</span></label>`).join('');
    $('[data-custom]').hidden = chosen < sizes.length;
    host.querySelectorAll<HTMLInputElement>(`[name="${group}"]`).forEach((r) => r.addEventListener('change', () => { chosen = Number(r.value); $('[data-custom]').hidden = chosen < sizes.length; void ctx.setOpts({ selected: chosen }); void preview(); }));
    void preview();
  }

  async function preview() {
    $('[data-count]').textContent = files.length ? `${files.length} image${files.length > 1 ? 's' : ''}` : 'Aucune image choisie.';
    go.disabled = busy || !files.length;
    if (busy || !files.length) return;
    const mine = ++run;
    try {
      const r = await ctx.call<{ from: number[]; to: number[] }>('preview', { files: [files[0]], size: size(), opts: opts() });
      if (mine === run && !busy) state.textContent = `${files.length > 1 ? 'Première image' : 'Image'} : ${r.from.join(' × ')} → ${r.to.join(' × ')}`;
    } catch (e) { if (mine === run && !busy) state.textContent = errText(e); }
  }

  go.addEventListener('click', async () => {
    const o = opts(), bar = $<HTMLProgressElement>('[data-bar]');
    if (o.replace && !(await window.confirm(`Remplacer ${files.length > 1 ? `${files.length} images` : 'cette image'} ? Les originaux iront à la corbeille.`))) return;
    busy = true; go.disabled = true; $('[data-errors]').innerHTML = ''; state.textContent = 'En cours…';
    bar.hidden = $('[data-stop]').hidden = false; bar.max = files.length; bar.value = 0;
    const off = await listen<{ done: number }>('wt-imageresizer', (e) => { bar.value = e.payload.done; });
    try {
      const r = await ctx.call<{ done: number; errors: { file: string; error: string }[]; stopped: boolean }>('resize', { files, size: size(), opts: o });
      state.textContent = `${r.done} image${r.done > 1 ? 's' : ''} terminée${r.done > 1 ? 's' : ''}${r.stopped ? ', arrêté' : ''}.`;
      if (r.errors.length) $('[data-errors]').innerHTML = `<strong>Problèmes :</strong><ul style="word-break:break-all;">${r.errors.map((e) => `<li>${esc(e.file)} : ${esc(e.error)}</li>`).join('')}</ul>`;
    } catch (e) { state.textContent = errText(e); } finally {
      off(); busy = false; go.disabled = !files.length; bar.hidden = $('[data-stop]').hidden = true;
    }
  });
  $('[data-stop]').addEventListener('click', () => void ctx.call('stop'));
  $('[data-pick]').addEventListener('click', async () => {
    const r = await open({ multiple: true, filters: [{ name: 'Images', extensions: EXT }] });
    if (r) { files = Array.isArray(r) ? r : [r]; await preview(); }
  });
  $('[data-custom]').addEventListener('change', () => { void ctx.setOpts({ custom: size() }); void preview(); });
  host.querySelectorAll<HTMLInputElement>('[data-o]').forEach((c) => c.addEventListener('change', () => { void ctx.setOpts({ [c.dataset.o!]: c.checked }); void preview(); }));
  refresh();
  return { set: (f: string[]) => { files = f; void preview(); }, refresh };
}
