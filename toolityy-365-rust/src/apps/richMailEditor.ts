/**
 * Small rich text editor for e-mails. What it returns only uses tags and inline
 * styles that mail programs display. Images are returned apart (`cid:`), because
 * Gmail and Outlook do not show images written inside the HTML itself.
 */
import DOMPurify from 'dompurify';

export interface InlineImage { cid: string; name: string; mime: string; base64: string; size: number }
export interface MailBody { html: string; text: string; inlineImages: InlineImage[] }
export interface MailQuote { header?: string; html?: string; text?: string }
export interface RichMailOptions {
  /** Content of a draft: `html` from `getDraft()`, else the plain text of an older draft. */
  html?: string;
  text?: string;
  signatureHtml?: string;
  signatureText?: string;
  quote?: MailQuote;
  plain?: boolean;
  placeholder?: string;
  /** Limits in bytes, after reduction. */
  maxImage?: number;
  maxTotal?: number;
  onChange?: () => void;
  toast?: (msg: string) => void;
}
export interface RichMailEditor {
  getValue(): MailBody;
  /** To store in a draft: images stay inside `html`. */
  getDraft(): { html: string; text: string; plain: boolean };
  /** Text typed by the person, without the signature and the quoted message. */
  ownText(): string;
  isPlain(): boolean;
  setPlain(on: boolean): void;
  addImage(file: Blob, name?: string): Promise<boolean>;
  /** Grows at each change: a draft only needs saving when it has moved. */
  revision(): number;
  focus(): void;
  destroy(): void;
}

export const escHtml = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m] || m));

// ---------------------------------------------------------------- text <-> HTML

export function textToHtml(text: string): string {
  return text.replace(/\r\n?/g, '\n').split('\n').map((l) =>
    `<div>${escHtml(l).replace(/\t/g, '    ').replace(/^ | (?= )/g, '&nbsp;') || '<br>'}</div>`).join('');
}

const BLOCKS = new Set(['ADDRESS', 'ARTICLE', 'CENTER', 'DIV', 'P', 'SECTION', 'H1', 'H2', 'H3', 'H4', 'PRE', 'TBODY', 'THEAD', 'TFOOT', 'TABLE']);

function toLines(root: Node, md: boolean): string[] {
  const out: string[] = [];
  let cur = '';
  const flush = () => {
    const t = cur.replace(/^ +| +$/g, '');
    cur = '';
    if (t) out.push(t);
  };
  const blank = () => { if (out.length && out[out.length - 1] !== '') out.push(''); };
  const wrap = (el: Element, mark: string) => {
    const lines = out.length;
    const at = cur.length;
    walk(el);
    // Over several lines, the marks would not be read as formatting.
    const t = cur.slice(at).trim();
    if (md && t && out.length === lines) cur = cur.slice(0, at) + cur.slice(at).replace(t, () => mark + t + mark);
  };
  const walk = (n: Node) => {
    n.childNodes.forEach((c) => {
      if (c.nodeType === 3) {
        const t = (c.nodeValue || '').replace(/[ \t\r\n]+/g, ' ');
        cur += md ? t.replace(/([\\`*_[\]<>])/g, '\\$1') : t;
        return;
      }
      if (c.nodeType !== 1) return;
      const el = c as HTMLElement;
      const tag = el.tagName;
      if (tag === 'BR') { out.push(cur.trim()); cur = ''; return; }
      if (tag === 'IMG') { const alt = el.getAttribute('alt'); if (alt) cur += `[Image : ${alt}]`; return; }
      if (tag === 'HR') { flush(); if (md) blank(); out.push('----------'); if (md) blank(); return; }
      if (tag === 'B' || tag === 'STRONG') return wrap(el, '**');
      if (tag === 'I' || tag === 'EM') return wrap(el, '*');
      if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') return wrap(el, '~~');
      if (tag === 'A') {
        const href = el.getAttribute('href') || '';
        const label = (el.textContent || '').trim();
        const bare = href.replace(/^mailto:|^tel:/i, '');
        if (!href || !label) walk(el);
        else if (md) cur += `[${label.replace(/([\\[\]])/g, '\\$1')}](${href.replace(/[()\s]/g, encodeURIComponent)})`;
        else cur += label === bare || label === href || bare.replace(/^https?:\/\//, '').replace(/\/$/, '') === label ? label : `${label} (${bare})`;
        return;
      }
      if (tag === 'UL' || tag === 'OL') {
        flush();
        let n2 = Number(el.getAttribute('start')) || 1;
        Array.from(el.children).forEach((li) => {
          const lines = toLines(li, md);
          while (lines.length && !lines[lines.length - 1]) lines.pop();
          if (li.tagName !== 'LI') { lines.forEach((l) => out.push('  ' + l)); return; }
          const done = li.getAttribute('data-done') === '1';
          const mark = el.classList.contains('t-check') ? (md ? `- [${done ? 'x' : ' '}] ` : done ? '☑ ' : '☐ ') : tag === 'OL' ? `${n2++}. ` : '- ';
          const pad = ' '.repeat(md ? (tag === 'OL' ? 3 : 2) : 2);
          (lines.length ? lines : ['']).forEach((l, i) => out.push(i ? (l ? pad + l : '') : mark + l));
        });
        if (md) blank();
        return;
      }
      if (tag === 'BLOCKQUOTE') {
        flush();
        const cited = toLines(el, md);
        while (cited.length && !cited[cited.length - 1].trim()) cited.pop();
        cited.forEach((l) => out.push(l ? `> ${l}` : '>'));
        if (md) blank();
        return;
      }
      if (tag === 'TR') {
        flush();
        if (el.children.length < 2) { Array.from(el.children).forEach((x) => out.push(...toLines(x, md))); return; }
        const row = Array.from(el.children, (x) => toLines(x, md).filter(Boolean).join(' ')).filter(Boolean).join('  ');
        if (row) out.push(row);
        return;
      }
      if (BLOCKS.has(tag)) {
        flush();
        if (el.hasAttribute('data-sig')) out.push('-- ');
        const from = out.length;
        walk(el);
        flush();
        if (md && /^H[1-4]$/.test(tag) && out.length > from) out[from] = `${'#'.repeat(Number(tag[1]))} ${out[from]}`;
        if ((md || tag === 'P') && out.length > from && out[out.length - 1] !== '') out.push('');
        return;
      }
      walk(el);
    });
  };
  walk(root);
  flush();
  return out;
}

const inert = (html: string) => new DOMParser().parseFromString(html, 'text/html');
const joinLines = (l: string[]) => l.join('\n').replace(/\u00a0/g, ' ').replace(/\s+$/, '');

export const htmlToPlain = (html: string): string => joinLines(toLines(inert(html).body, false));
export const htmlToMarkdown = (html: string): string => joinLines(toLines(inert(html).body, true)).replace(/\n{3,}/g, '\n\n');

// ---------------------------------------------------------------- cleaning

const TAGS = ['a', 'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'del', 'p', 'div', 'br', 'span', 'font', 'ul', 'ol', 'li', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'pre', 'code', 'hr', 'img', 'sub', 'sup', 'small', 'center', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th'];
const ATTRS = ['href', 'style', 'src', 'alt', 'width', 'height', 'color', 'face', 'size', 'align', 'valign', 'bgcolor', 'border', 'cellpadding', 'cellspacing', 'colspan', 'rowspan', 'start', 'dir'];
const CSS_TYPED = ['color', 'background-color', 'font-weight', 'font-style', 'text-decoration', 'text-decoration-line', 'font-size', 'text-align'];
const CSS_LAYOUT = [...CSS_TYPED, 'font-family', 'line-height', 'width', 'height', 'max-width', 'vertical-align', 'white-space',
  ...['margin', 'padding'].flatMap((p) => ['top', 'right', 'bottom', 'left'].map((s) => `${p}-${s}`)),
  ...['top', 'right', 'bottom', 'left'].flatMap((s) => ['width', 'style', 'color'].map((k) => `border-${s}-${k}`)), 'border-collapse', 'border-radius'];
export const DATA_IMAGE = /^data:(image\/(?:png|jpeg|gif|webp));base64,([a-z0-9+/=\s]+)$/i;

/** Text copied from a dark page would be invisible on white paper. */
function tooLight(color: string): boolean {
  if (/^white$/i.test(color)) return true;
  const m = color.match(/^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/);
  return Boolean(m && 0.299 * +m[1] + 0.587 * +m[2] + 0.114 * +m[3] > 190);
}

export interface CleanOptions {
  /** `paste` keeps little formatting, `layout` keeps the one of a signature or a received message. */
  mode?: 'paste' | 'typed' | 'layout';
  /** Only for the signature the person chose. */
  remoteImages?: boolean;
  markers?: boolean;
}

export function cleanMailHtml(html: string, o: CleanOptions = {}): { html: string; removedImages: number } {
  const mode = o.mode || 'typed';
  const safe = DOMPurify.sanitize(html, {
    ALLOWED_TAGS: TAGS,
    ALLOWED_ATTR: o.markers ? [...ATTRS, 'data-sig', 'data-quote'] : ATTRS,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false
  });
  // Parsed apart from the page: nothing is loaded from here.
  const doc = inert(safe);
  const props = mode === 'layout' ? CSS_LAYOUT : mode === 'typed' ? CSS_TYPED : CSS_TYPED.filter((p) => p !== 'background-color' && p !== 'font-size');
  let removedImages = 0;
  doc.body.querySelectorAll<HTMLElement>('*').forEach((el) => {
    if (el.hasAttribute('style')) {
      const kept: string[] = [];
      for (const p of props) {
        const v = el.style.getPropertyValue(p).trim();
        if (!v || v === 'initial' || /url\s*\(|expression|var\s*\(|[<>{}\\]/i.test(v)) continue;
        if (mode === 'paste' && p === 'color' && tooLight(v)) continue;
        kept.push(`${p}:${v.replace(/"/g, "'")}`);
      }
      if (kept.length) el.setAttribute('style', kept.join(';')); else el.removeAttribute('style');
    }
    if (mode === 'paste') ['bgcolor', 'color', 'face', 'size'].forEach((a) => el.removeAttribute(a));
    if (el.tagName === 'IMG') {
      const src = (el.getAttribute('src') || '').trim();
      if (!DATA_IMAGE.test(src) && !(o.remoteImages && /^https:\/\//i.test(src))) { el.remove(); removedImages++; }
    } else el.removeAttribute('src');
    if (el.tagName === 'A') {
      const url = safeUrl(el.getAttribute('href') || '');
      if (url) el.setAttribute('href', url); else el.replaceWith(...Array.from(el.childNodes));
    }
  });
  return { html: doc.body.innerHTML, removedImages };
}

/** Address of a link, completed if needed. Empty when it cannot be accepted. */
export function safeUrl(raw: string): string {
  const s = raw.trim();
  if (!s) return '';
  if (/^(https?:\/\/|mailto:|tel:)\S/i.test(s)) return s.replace(/\s/g, '%20');
  if (/^[^\s@:/]+@[^\s@/]+\.[^\s@/]+$/.test(s)) return `mailto:${s}`;
  if (/^[^\s:/@]+\.[a-z]{2,}(?:[/?#:]\S*)?$/i.test(s)) return `https://${s}`;
  return '';
}

// ---------------------------------------------------------------- output

const INLINE: Record<string, string> = {
  p: 'margin:0 0 10px;',
  ul: 'margin:0 0 10px 24px;padding:0;',
  ol: 'margin:0 0 10px 24px;padding:0;',
  h1: 'margin:0 0 10px;font-size:24px;line-height:1.3;',
  h2: 'margin:0 0 10px;font-size:20px;line-height:1.3;',
  h3: 'margin:0 0 8px;font-size:17px;line-height:1.3;',
  blockquote: 'margin:0 0 10px;padding:0 0 0 12px;border-left:2px solid #c8c8c8;color:#555555;'
};

/** Turns the content of the editor (images inside) into what is sent. */
export function buildMailBody(editorHtml: string, cidOf: (dataUri: string) => string): MailBody {
  const clean = cleanMailHtml(editorHtml, { mode: 'layout', markers: true, remoteImages: true }).html;
  const doc = inert(clean);
  const text = joinLines(toLines(doc.body, false));
  const images = new Map<string, InlineImage>();
  doc.body.querySelectorAll<HTMLElement>('*').forEach((el) => {
    const css = INLINE[el.tagName.toLowerCase()];
    if (css) el.setAttribute('style', css + (el.getAttribute('style') || ''));
    el.removeAttribute('data-sig');
    el.removeAttribute('data-quote');
    if (el.tagName !== 'IMG') return;
    const m = (el.getAttribute('src') || '').match(DATA_IMAGE);
    if (!m) return;
    const src = el.getAttribute('src')!;
    const mime = m[1].toLowerCase();
    if (!images.has(src)) {
      const base64 = m[2].replace(/\s/g, '');
      const name = `image${images.size + 1}.${mime === 'image/jpeg' ? 'jpg' : mime.slice(6)}`;
      images.set(src, { cid: cidOf(src), name, mime, base64, size: base64Size(base64) });
    }
    el.setAttribute('src', `cid:${images.get(src)!.cid}`);
    el.setAttribute('style', `max-width:100%;${el.getAttribute('style') || ''}`);
  });
  return {
    html: `<div style="font-family:'Segoe UI',Arial,sans-serif;font-size:15px;line-height:1.5;color:#1c1917;">${doc.body.innerHTML}</div>`,
    text,
    inlineImages: [...images.values()]
  };
}

const base64Size = (b: string) => Math.floor(b.replace(/[=\s]/g, '').length * 3 / 4);
const mb = (n: number) => `${(n / 1048576).toFixed(n % 1048576 ? 1 : 0).replace('.', ',')} Mo`;

function imageType(b: Uint8Array): string {
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif';
  if (b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57 && b[9] === 0x45) return 'image/webp';
  return '';
}

function readAs(blob: Blob, how: 'readAsArrayBuffer' | 'readAsDataURL'): Promise<any> {
  return new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(r.error); r[how](blob); });
}

/** Photos are reduced to 1600 px; WebP is converted, since Outlook does not show it. */
async function reduceImage(blob: Blob, type: string, max: number): Promise<{ blob: Blob; width: number }> {
  if (typeof createImageBitmap !== 'function') return { blob, width: 0 };
  const bmp = await createImageBitmap(blob);
  try {
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    if (type === 'image/gif' || (k === 1 && type !== 'image/webp' && blob.size <= max)) return { blob, width: bmp.width };
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * k));
    c.height = Math.max(1, Math.round(bmp.height * k));
    const g = c.getContext('2d')!;
    const make = (t: string) => new Promise<Blob | null>((ok) => c.toBlob(ok, t, 0.86));
    g.drawImage(bmp, 0, 0, c.width, c.height);
    let out = type === 'image/jpeg' ? await make('image/jpeg') : await make('image/png');
    if (!out || out.size > max) {
      g.globalCompositeOperation = 'destination-over';
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, c.width, c.height);
      out = await make('image/jpeg');
    }
    return { blob: out || blob, width: c.width };
  } finally { bmp.close(); }
}

// ---------------------------------------------------------------- editing helpers (also used by the notes)

export interface EditCore {
  exec(cmd: string, value?: string): void;
  insert(html: string): void;
  /** Element of the current selection, inside the editor. */
  at(selector: string): HTMLElement | null;
  collapsed(): boolean;
  /** To call after a direct change of the content. */
  changed(): void;
  destroy(): void;
}

/** Keeps the selection while a list or a field of the toolbar has the focus. */
export function editCore(ed: HTMLElement): EditCore {
  let range: Range | null = null;
  const keep = () => {
    const s = document.getSelection();
    if (s?.rangeCount && ed.contains(s.anchorNode) && ed.contains(s.focusNode)) range = s.getRangeAt(0).cloneRange();
  };
  document.addEventListener('selectionchange', keep);
  const restore = () => {
    keep();
    ed.focus();
    const s = document.getSelection();
    if (!s) return;
    if (!range || !ed.contains(range.startContainer)) { range = document.createRange(); range.selectNodeContents(ed); range.collapse(false); }
    s.removeAllRanges();
    s.addRange(range);
  };
  const changed = () => { keep(); ed.dispatchEvent(new Event('input', { bubbles: true })); };
  const run = (cmd: string, value?: string) => typeof document.execCommand === 'function' && document.execCommand(cmd, false, value);
  return {
    exec(cmd, value) { restore(); run('styleWithCSS', /Color$/.test(cmd) ? 'true' : 'false'); run(cmd, value); changed(); },
    insert(html) {
      restore();
      if (!run('insertHTML', html) && range) {
        range.deleteContents();
        const frag = range.createContextualFragment(html);
        const last = frag.lastChild;
        range.insertNode(frag);
        if (last) { range.setStartAfter(last); range.collapse(true); const s = document.getSelection(); s?.removeAllRanges(); s?.addRange(range); }
      }
      changed();
    },
    at(selector) {
      const n = document.getSelection()?.anchorNode && ed.contains(document.getSelection()!.anchorNode) ? document.getSelection()!.anchorNode : range?.startContainer;
      const el = (n?.nodeType === 1 ? n : n?.parentElement) as HTMLElement | null | undefined;
      const hit = el?.closest<HTMLElement>(selector) || null;
      return hit && hit !== ed && ed.contains(hit) ? hit : null;
    },
    changed,
    collapsed: () => !range || range.collapsed,
    destroy: () => document.removeEventListener('selectionchange', keep)
  };
}

/** Row where the address of a link is typed. `window.prompt` is not available everywhere. */
export function linkRow(row: HTMLElement, core: EditCore, toast: (m: string) => void): () => void {
  row.innerHTML = `<input class="t-input" type="text" placeholder="Adresse du lien (ex. https://exemple.fr)" aria-label="Adresse du lien" style="flex:1;min-width:140px;" /><button type="button" class="t-btn t-btn-sm t-btn-primary" data-lk="ok">Mettre le lien</button><button type="button" class="t-btn t-btn-sm" data-lk="off">Retirer le lien</button>`;
  const input = row.querySelector('input')!;
  const close = () => { row.style.display = 'none'; };
  const apply = () => {
    const url = safeUrl(input.value);
    if (!url) return toast('Cette adresse de lien n’est pas valable.');
    close();
    if (core.collapsed() && !core.at('a')) core.insert(`<a href="${escHtml(url)}">${escHtml(input.value.trim())}</a>&nbsp;`);
    else if (core.collapsed()) { core.at('a')!.setAttribute('href', url); core.changed(); }
    else core.exec('createLink', url);
  };
  row.addEventListener('click', (e) => {
    const k = (e.target as HTMLElement).closest<HTMLElement>('[data-lk]')?.dataset.lk;
    if (k === 'ok') apply();
    if (k === 'off') { const a = core.at('a'); if (a) { a.replaceWith(...Array.from(a.childNodes)); core.changed(); } else core.exec('unlink'); close(); }
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); apply(); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
  });
  return () => {
    if (row.style.display !== 'none') return close();
    row.style.display = 'flex';
    input.value = core.at('a')?.getAttribute('href') || '';
    input.focus();
  };
}

export function addStyle(id: string, css: string): void {
  if (document.getElementById(id)) return;
  const s = document.createElement('style');
  s.id = id;
  s.textContent = css;
  document.head.appendChild(s);
}

export const toolBtn = (cmd: string, label: string, title: string) =>
  `<button type="button" class="t-btn t-btn-sm" data-cmd="${cmd}" title="${title}" aria-label="${title}">${label}</button>`;

// ---------------------------------------------------------------- component

const COLORS: [string, string][] = [['#1c1917', 'Noir'], ['#78716c', 'Gris'], ['#b91c1c', 'Rouge'], ['#c2410c', 'Orange'], ['#15803d', 'Vert'], ['#1d4ed8', 'Bleu'], ['#7e22ce', 'Violet']];
const MARKS: [string, string][] = [['#fef08a', 'Jaune'], ['#bbf7d0', 'Vert'], ['#bfdbfe', 'Bleu'], ['#fbcfe8', 'Rose'], ['transparent', 'Aucun']];
const SIZES: [string, string][] = [['12px', 'Petit'], ['15px', 'Normal'], ['19px', 'Grand'], ['25px', 'Très grand']];
const opts = (l: [string, string][]) => l.map(([v, t]) => `<option value="${v}">${t}</option>`).join('');

export function createRichMailEditor(host: HTMLElement, o: RichMailOptions = {}): RichMailEditor {
  const maxImage = o.maxImage ?? 3 * 1048576;
  const maxTotal = o.maxTotal ?? 10 * 1048576;
  const toast = o.toast || (() => {});
  addStyle('t365-rme-style', `
    .rme{border:1px solid var(--t-border);border-radius:9px;overflow:hidden;background:var(--t-surface);}
    .rme-bar{display:flex;flex-wrap:wrap;gap:4px;align-items:center;padding:6px;background:var(--t-surface-2);border-bottom:1px solid var(--t-border);}
    .rme-bar .t-select{width:auto;padding:4px 6px;font-size:.75rem;}
    .rme-ed{min-height:190px;max-height:46vh;overflow:auto;padding:12px 14px;background:#fff;color:#1c1917;font:15px/1.5 'Segoe UI',Arial,sans-serif;outline:none;overflow-wrap:anywhere;}
    .rme-ed:focus{box-shadow:inset 0 0 0 2px var(--t-accent);}
    .rme-ed.rme-empty::before{content:attr(data-ph);color:#78716c;float:left;height:0;pointer-events:none;}
    .rme-ed img{max-width:100%;height:auto;} .rme-ed p{margin:0 0 10px;} .rme-ed ul,.rme-ed ol{margin:0 0 10px 24px;padding:0;} .rme-ed a{color:#1d4ed8;}
    .rme-ed blockquote{margin:0 0 10px;padding:0 0 0 12px;border-left:2px solid #c8c8c8;color:#555;}
    .rme-txt{border:0!important;border-radius:0!important;min-height:190px;resize:vertical;}`);

  host.innerHTML = `<div class="rme">
    <div class="rme-bar" role="toolbar" aria-label="Mise en forme">
      <span data-rich style="display:contents;">
        ${toolBtn('bold', '<b>G</b>', 'Gras (Ctrl+B)')}${toolBtn('italic', '<i>I</i>', 'Italique (Ctrl+I)')}${toolBtn('underline', '<u>S</u>', 'Souligné (Ctrl+U)')}
        ${toolBtn('insertUnorderedList', '• Liste', 'Liste à puces')}${toolBtn('insertOrderedList', '1. Liste', 'Liste numérotée')}${toolBtn('quote', '« »', 'Citation')}
        ${toolBtn('link', 'Lien', 'Ajouter un lien')}${toolBtn('image', 'Image', 'Insérer une image')}
        <select class="t-select" data-sel="size" aria-label="Taille du texte"><option value="">Taille</option>${opts(SIZES)}</select>
        <select class="t-select" data-sel="color" aria-label="Couleur du texte"><option value="">Couleur</option>${opts(COLORS)}</select>
        <select class="t-select" data-sel="mark" aria-label="Surlignage"><option value="">Surligner</option>${opts(MARKS)}</select>
        ${toolBtn('removeFormat', 'Effacer', 'Effacer la mise en forme')}
      </span>
      <label style="display:flex;gap:5px;align-items:center;font-size:.76rem;margin-left:auto;cursor:pointer;"><input type="checkbox" data-plain /> Texte simple</label>
    </div>
    <div class="rme-bar" data-link style="display:none;"></div>
    <div class="rme-ed" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Message" spellcheck="true" data-ph="${escHtml(o.placeholder ?? 'Écrivez votre message ici…')}"></div>
    <textarea class="t-textarea rme-txt" aria-label="Message en texte simple" spellcheck="true" style="display:none;"></textarea>
    <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden />
  </div>`;
  const ed = host.querySelector<HTMLElement>('.rme-ed')!;
  const ta = host.querySelector<HTMLTextAreaElement>('.rme-txt')!;
  const file = host.querySelector<HTMLInputElement>('input[type=file]')!;
  const plainBox = host.querySelector<HTMLInputElement>('[data-plain]')!;
  const core = editCore(ed);
  const openLink = linkRow(host.querySelector<HTMLElement>('[data-link]')!, core, toast);
  let plain = false;
  let rev = 0;
  let plainFrom: { text: string; html: string } | null = null;
  const cids = new Map<string, string>();
  const cidOf = (src: string) => {
    if (!cids.has(src)) cids.set(src, `img${cids.size + 1}.${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}@toolityy`);
    return cids.get(src)!;
  };
  const totalImages = () => {
    let n = 0;
    new Set(Array.from(ed.querySelectorAll('img'), (i) => i.getAttribute('src') || '')).forEach((s) => { const m = s.match(DATA_IMAGE); if (m) n += base64Size(m[2]); });
    return n;
  };

  // --- first content
  if (o.html) ed.innerHTML = cleanMailHtml(o.html, { mode: 'layout', markers: true, remoteImages: true }).html;
  else {
    let first = o.text ? textToHtml(o.text) : '<div><br></div>';
    const sig = o.signatureHtml?.trim() ? cleanMailHtml(o.signatureHtml, { mode: 'layout', remoteImages: true }).html
      : o.signatureText?.trim() ? textToHtml(o.signatureText.trim()) : '';
    if (sig) first += `<div><br></div><div data-sig="1">${sig}</div>`;
    if (o.quote && (o.quote.html || o.quote.text)) {
      let q = o.quote.html ? cleanMailHtml(o.quote.html, { mode: 'layout' }).html : textToHtml(o.quote.text!);
      const doc = inert(q);
      let sum = 0;
      doc.querySelectorAll('img').forEach((i) => {
        sum += base64Size((i.getAttribute('src') || '').match(DATA_IMAGE)?.[2] || '');
        if (sum > maxTotal) i.replaceWith('[Image retirée : trop volumineuse]');
      });
      q = doc.body.innerHTML;
      first += `<div><br></div><div data-quote="1">${escHtml(o.quote.header || 'Message précédent :')}</div><blockquote data-quote="1">${q}</blockquote>`;
    }
    ed.innerHTML = first;
  }
  const mark = () => ed.classList.toggle('rme-empty', !(ed.textContent || '').trim() && !ed.querySelector('img,li,blockquote'));
  const touched = () => { rev++; mark(); o.onChange?.(); };
  mark();

  let size = '';
  const convertSize = () => ed.querySelectorAll('font[size="7"]').forEach((f) => {
    const s = document.createElement('span');
    s.style.fontSize = size || '15px';
    s.append(...Array.from(f.childNodes));
    f.replaceWith(s);
    const sel = document.getSelection();
    if (s.lastChild && sel) { const r = document.createRange(); r.selectNodeContents(s); if (core.collapsed()) r.collapse(false); sel.removeAllRanges(); sel.addRange(r); }
  });

  const addImage = async (blob: Blob, name = ''): Promise<boolean> => {
    try {
      const type = imageType(new Uint8Array(await readAs(blob.slice(0, 16), 'readAsArrayBuffer')));
      if (!type) { toast('Seules les images PNG, JPEG, GIF et WebP peuvent être insérées.'); return false; }
      if (blob.size > 40 * 1048576) { toast('Cette image est trop volumineuse.'); return false; }
      const small = await reduceImage(new Blob([blob], { type }), type, maxImage);
      if (small.blob.size > maxImage) { toast(`Cette image dépasse ${mb(maxImage)} : joignez-la plutôt comme fichier.`); return false; }
      if (totalImages() + small.blob.size > maxTotal) { toast(`Les images du message dépasseraient ${mb(maxTotal)}. Joignez-les plutôt comme fichiers.`); return false; }
      const src = String(await readAs(small.blob, 'readAsDataURL'));
      if (!DATA_IMAGE.test(src)) { toast('Cette image n’a pas pu être lue.'); return false; }
      const alt = name.replace(/\.[^.]+$/, '');
      core.insert(`<img src="${src}" alt="${escHtml(alt)}"${small.width ? ` width="${Math.min(560, small.width)}"` : ''}>`);
      return true;
    } catch { toast('Cette image n’a pas pu être lue.'); return false; }
  };
  const addImages = async (files: File[]) => { for (const f of files) await addImage(f, f.name); };

  const take = (dt: DataTransfer | null) => {
    if (!dt) return;
    const html = dt.getData('text/html');
    const text = dt.getData('text/plain');
    const images = Array.from(dt.files || []).filter((f) => f.type.startsWith('image/'));
    // Word and Excel also give a picture of the text: the text is better.
    if (images.length && !text.trim()) { void addImages(images); return; }
    if (html) {
      const c = cleanMailHtml(html, { mode: 'paste' });
      if (c.removedImages) toast('Les images venant d’Internet n’ont pas été collées.');
      const doc = inert(c.html);
      const pasted = Array.from(doc.querySelectorAll('img'));
      const bytes = pasted.map((i) => base64Size(i.getAttribute('src')!.match(DATA_IMAGE)![2]));
      if (bytes.some((b) => b > maxImage) || totalImages() + bytes.reduce((a, b) => a + b, 0) > maxTotal) {
        pasted.forEach((i) => i.remove());
        toast('Les images collées sont trop volumineuses : elles ont été retirées.');
      }
      if (doc.body.innerHTML.trim()) core.insert(doc.body.innerHTML);
    } else if (text) core.insert(text.includes('\n') ? textToHtml(text) : escHtml(text));
  };
  ed.addEventListener('paste', (e) => { e.preventDefault(); take((e as ClipboardEvent).clipboardData); });
  ed.addEventListener('drop', (e) => { e.preventDefault(); take((e as DragEvent).dataTransfer); });
  ed.addEventListener('input', () => { convertSize(); touched(); });
  ta.addEventListener('input', touched);
  file.addEventListener('change', async () => { const l = Array.from(file.files || []); file.value = ''; await addImages(l); });

  const bar = host.querySelector<HTMLElement>('.rme-bar')!;
  bar.addEventListener('mousedown', (e) => { if ((e.target as HTMLElement).closest('[data-cmd]')) e.preventDefault(); });
  bar.addEventListener('click', (e) => {
    const cmd = (e.target as HTMLElement).closest<HTMLElement>('[data-cmd]')?.dataset.cmd;
    if (!cmd) return;
    if (cmd === 'link') openLink();
    else if (cmd === 'image') file.click();
    else if (cmd === 'quote') { if (core.at('blockquote')) core.exec('outdent'); else core.exec('formatBlock', 'blockquote'); }
    else core.exec(cmd);
  });
  bar.addEventListener('change', (e) => {
    const sel = e.target as HTMLSelectElement;
    if (sel === (plainBox as unknown)) return setPlain(plainBox.checked);
    const v = sel.value;
    sel.selectedIndex = 0;
    if (!v) return;
    if (sel.dataset.sel === 'color') core.exec('foreColor', v);
    if (sel.dataset.sel === 'mark') core.exec('hiliteColor', v);
    if (sel.dataset.sel === 'size') { size = v; core.exec('fontSize', '7'); }
  });

  function setPlain(on: boolean) {
    plainBox.checked = on;
    if (on === plain) return;
    plain = on;
    if (on) {
      const text = htmlToPlain(ed.innerHTML);
      plainFrom = { text, html: ed.innerHTML };
      ta.value = text;
    } else {
      // Nothing typed meanwhile: the formatting comes back as it was.
      if (!plainFrom || plainFrom.text !== ta.value) ed.innerHTML = textToHtml(ta.value);
      plainFrom = null;
    }
    ed.style.display = on ? 'none' : '';
    ta.style.display = on ? '' : 'none';
    host.querySelector<HTMLElement>('[data-rich]')!.style.display = on ? 'none' : 'contents';
    host.querySelector<HTMLElement>('[data-link]')!.style.display = 'none';
    touched();
  }
  if (o.plain) { setPlain(true); rev = 0; }

  return {
    getValue: () => plain ? { html: '', text: ta.value, inlineImages: [] } : buildMailBody(ed.innerHTML, cidOf),
    getDraft: () => plain ? { html: '', text: ta.value, plain: true } : { html: ed.innerHTML, text: htmlToPlain(ed.innerHTML), plain: false },
    ownText() {
      if (plain) return ta.value;
      const doc = inert(ed.innerHTML);
      doc.querySelectorAll('[data-sig],[data-quote]').forEach((x) => x.remove());
      return htmlToPlain(doc.body.innerHTML);
    },
    isPlain: () => plain,
    setPlain,
    addImage,
    revision: () => rev,
    focus() { (plain ? ta : ed).focus(); },
    destroy() { core.destroy(); host.innerHTML = ''; }
  };
}
