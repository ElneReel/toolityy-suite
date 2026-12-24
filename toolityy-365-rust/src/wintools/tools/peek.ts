import { convertFileSrc } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { open } from '@tauri-apps/plugin-dialog';
import DOMPurify from 'dompurify';
import { errText, esc, ToolCtx } from '../api';

interface Item {
  kind: 'image' | 'video' | 'audio' | 'pdf' | 'archive' | 'markdown' | 'html' | 'text' | 'info' | 'folder' | 'drive';
  name: string; path: string; type: string; size: number; modified: number | null; created: number | null; turn: number;
  src?: string | null; asset?: boolean; data?: string; text?: string; cut?: boolean; ext?: string;
  entries?: [string, number, boolean][]; count?: number;
  label?: string; system?: string; free?: number; total?: number;
}

const CHECKS: [string, string, boolean][] = [
  ['space', 'Ouvrir aussi avec la barre d’espace', false],
  ['alwaysOnTop', 'Garder l’aperçu au-dessus des autres fenêtres', false],
  ['closeOnBlur', 'Fermer l’aperçu quand on clique ailleurs', false],
  ['confirmDelete', 'Demander avant de supprimer', true],
  ['wrap', 'Texte : couper les longues lignes', false]
];

export function size(n: number): string {
  if (n < 1024) return `${n} octet${n > 1 ? 's' : ''}`;
  let u = -1;
  do { n /= 1024; u++; } while (n >= 1024 && u < 4);
  return `${n.toLocaleString('fr-FR', { maximumFractionDigits: n < 10 ? 2 : 1 })} ${['Ko', 'Mo', 'Go', 'To', 'Po'][u]}`;
}

export function options(host: HTMLElement, ctx: ToolCtx) {
  host.innerHTML = `<p class="t-muted" style="margin:0 0 10px;">Choisissez un fichier dans l’Explorateur ou sur le bureau, puis utilisez le raccourci. Les flèches passent au fichier suivant, Entrée ouvre le fichier, Suppr le met à la corbeille, Échap ferme.</p>
    <button type="button" class="t-btn" data-try>Essayer avec un fichier…</button>
    ${CHECKS.map(([k, l, d]) => `<label class="t-row" style="margin-top:8px;"><input type="checkbox" data-o="${k}" ${(ctx.opts[k] ?? d) ? 'checked' : ''} /> ${esc(l)}</label>`).join('')}
    <label class="t-row" style="margin-top:8px;">Taille du texte <input class="t-input" type="number" min="8" max="40" data-font value="${esc(ctx.opts.font ?? 14)}" style="width:80px;" /></label>`;
  host.querySelectorAll<HTMLInputElement>('[data-o]').forEach((c) => c.addEventListener('change', () => void ctx.setOpts({ [c.dataset.o!]: c.checked })));
  host.querySelector<HTMLInputElement>('[data-font]')!.addEventListener('change', (e) => {
    const i = e.target as HTMLInputElement;
    i.value = String(Math.min(40, Math.max(8, Math.round(Number(i.value)) || 14)));
    void ctx.setOpts({ font: Number(i.value) });
  });
  host.querySelector('[data-try]')!.addEventListener('click', async () => {
    const r = await open({ multiple: true });
    if (r) await ctx.call('choose', { paths: Array.isArray(r) ? r : [r] }).catch((e) => ctx.toast(errText(e)));
  });
}

// --- Text ---------------------------------------------------------------

const HASH = ['py', 'sh', 'bash', 'ps1', 'psm1', 'rb', 'yml', 'yaml', 'toml', 'ini', 'cfg', 'conf', 'r', 'pl', 'dockerfile', 'makefile'];
const DASH = ['sql', 'lua', 'hs'];
const MARKUP = ['xml', 'html', 'htm', 'xaml', 'svg', 'csproj', 'vbproj', 'props', 'targets', 'resx', 'config'];
const PLAIN = ['txt', 'log', 'csv', 'tsv', 'nfo', ''];
const WORDS = /^(?:abstract|and|as|async|await|bool|boolean|break|case|catch|char|class|const|continue|def|default|delete|do|double|elif|else|end|enum|export|extends|false|final|finally|float|fn|for|foreach|from|func|function|if|impl|implements|import|in|int|interface|is|let|long|match|mod|mut|namespace|new|nil|none|not|null|or|package|param|private|protected|pub|public|raise|return|select|self|static|string|struct|super|switch|then|this|throw|trait|true|try|type|typeof|undefined|unsafe|use|using|var|void|where|while|with|yield|insert|update|create|table|group|order|by|join|on|set|values|into)$/i;

/** Light colours for code: comments, texts, numbers and common words. */
export function highlight(text: string, ext: string): string {
  if (PLAIN.includes(ext) || text.length > 300_000) return esc(text);
  const c = (color: string, s: string) => `<span style="color:${color};">${esc(s)}</span>`;
  const comment = MARKUP.includes(ext) ? '<!--[\\s\\S]*?-->' : HASH.includes(ext) ? '#[^\\n]*' : DASH.includes(ext) ? '--[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/' : '\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/';
  const re = new RegExp(`(${comment})|("(?:\\\\.|[^"\\\\\\n])*"|'(?:\\\\.|[^'\\\\\\n])*'|\`(?:\\\\.|[^\`\\\\])*\`)|(\\b\\d[\\w.]*\\b)|([A-Za-z_]\\w*)|(<\\/?[A-Za-z][\\w:.-]*)`, 'g');
  let out = '', last = 0;
  for (const m of text.matchAll(re)) {
    out += esc(text.slice(last, m.index));
    out += m[1] ? c('#16a34a', m[1]) : m[2] ? c('#d97706', m[2]) : m[3] ? c('#0891b2', m[3]) : m[5] ? c('#3b82f6', m[5]) : !MARKUP.includes(ext) && WORDS.test(m[4]) ? c('#3b82f6', m[4]) : esc(m[4]);
    last = m.index! + m[0].length;
  }
  return out + esc(text.slice(last));
}

/** Markdown to HTML. Everything is escaped first, and cleaned again before display. */
export function markdown(src: string): string {
  const inline = (s: string) => {
    const codes: string[] = [];
    let t = esc(s.replace(/\u0000/g, '')).replace(/(`+)(.+?)\1/g, (_, _q, c) => `\u0000${codes.push(`<code>${c}</code>`) - 1}\u0000`);
    t = t.replace(/!\[([^\]]*)\]\([^)]*\)/g, '<em>[image : $1]</em>')
      .replace(/\[([^\]]+)\]\(([^)\s]+)[^)]*\)/g, '<span title="$2" style="text-decoration:underline;">$1</span>')
      .replace(/\*\*(.+?)\*\*|__(.+?)__/g, (_, a, b) => `<strong>${a || b}</strong>`)
      .replace(/(^|[^\w*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>').replace(/(^|[^\w])_([^_\s][^_]*)_(?!\w)/g, '$1<em>$2</em>')
      .replace(/~~(.+?)~~/g, '<del>$1</del>');
    return t.replace(/\u0000(\d+)\u0000/g, (_, i) => codes[+i]);
  };
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  const special = /^\s*(#{1,6}\s|```|~~~|>|[-*+]\s|\d+[.)]\s|([-*_]\s*){3,}$)/;
  for (let i = 0; i < lines.length;) {
    const l = lines[i];
    let m: RegExpMatchArray | null;
    if (!l.trim()) i++;
    else if ((m = l.match(/^\s*(```|~~~)\s*(\S*)/))) {
      const code: string[] = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(m[1]); i++) code.push(lines[i]);
      i++;
      out.push(`<pre><code>${highlight(code.join('\n'), m[2].toLowerCase())}</code></pre>`);
    } else if ((m = l.match(/^(#{1,6})\s+(.*?)\s*#*$/))) { out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`); i++; }
    else if (/^\s*([-*_]\s*){3,}$/.test(l)) { out.push('<hr>'); i++; }
    else if (/^\s*>/.test(l)) {
      const q: string[] = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) q.push(lines[i].replace(/^\s*>\s?/, ''));
      out.push(`<blockquote>${markdown(q.join('\n'))}</blockquote>`);
    } else if (l.includes('|') && /^[\s|:-]+$/.test(lines[i + 1] || '') && (lines[i + 1] || '').includes('-')) {
      const cells = (r: string) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => inline(c.trim()));
      out.push(`<table><thead><tr>${cells(l).map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>`);
      for (i += 2; i < lines.length && lines[i].includes('|'); i++) out.push(`<tr>${cells(lines[i]).map((c) => `<td>${c}</td>`).join('')}</tr>`);
      out.push('</tbody></table>');
    } else if ((m = l.match(/^(\s*)([-*+]|\d+[.)])\s/))) {
      const list = (depth: number): string => {
        const tag = /^\s*\d/.test(lines[i]) ? 'ol' : 'ul';
        let h = `<${tag}>`;
        for (let x; i < lines.length && (x = lines[i].match(/^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/)) && x[1].length >= depth;) {
          if (x[1].length > depth + 1) { h += list(x[1].length); continue; }
          i++;
          const box = x[2].match(/^\[([ xX])\]\s+(.*)/);
          h += `<li>${box ? `${box[1] === ' ' ? '☐' : '☑'} ${inline(box[2])}` : inline(x[2])}</li>`;
        }
        return `${h}</${tag}>`;
      };
      out.push(list(m[1].length));
    } else {
      const p = [l];
      for (i++; i < lines.length && lines[i].trim() && !special.test(lines[i]); i++) p.push(lines[i]);
      out.push(`<p>${p.map((x) => inline(x.trim()) + (/ {2}$/.test(x) ? '<br>' : '')).join('\n')}</p>`);
    }
  }
  return out.join('\n');
}

// --- Window -------------------------------------------------------------

export async function panel(host: HTMLElement, ctx: ToolCtx) {
  let files: string[] = [], index = 0, turn = 0, url = '', gone = false, asking = false;
  document.body.style.margin = '0';
  host.style.cssText = 'height:100vh;display:flex;flex-direction:column;padding:0;box-sizing:border-box;';
  host.innerHTML = `
    <div class="t-between" style="padding:8px 12px;gap:8px;flex:none;"><div class="t-row" style="min-width:0;"><button type="button" class="t-btn t-btn-sm" data-prev aria-label="Précédent">←</button><button type="button" class="t-btn t-btn-sm" data-next aria-label="Suivant">→</button><strong data-name style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"></strong><span class="t-muted" data-pos style="flex:none;"></span></div>
      <div class="t-row" style="flex:none;"><button type="button" class="t-btn t-btn-sm" data-open>Ouvrir</button><button type="button" class="t-btn t-btn-sm t-btn-danger" data-del>Supprimer</button></div></div>
    <div data-view tabindex="-1" style="flex:1;min-height:0;overflow:auto;outline:none;"></div><div data-foot class="t-muted" style="padding:6px 12px;font-size:.8rem;flex:none;"></div>`;
  const $ = <T extends HTMLElement>(s: string) => host.querySelector(s) as T;
  const box = $('[data-view]');
  const date = (n: number | null) => (n ? new Date(n).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }) : '');
  const center = (h: string) => `<div style="min-height:100%;display:flex;align-items:center;justify-content:center;padding:12px;box-sizing:border-box;">${h}</div>`;
  const card = (it: Item, src: string | null | undefined, more = '') => center(`<div style="display:flex;gap:24px;align-items:center;flex-wrap:wrap;justify-content:center;">${src ? `<img src="${esc(src)}" alt="" style="max-width:min(320px,60vw);max-height:50vh;" />` : ''}<div><strong style="word-break:break-all;">${esc(it.name)}</strong><div class="t-muted">${esc(it.type)}</div>${more}</div></div>`);
  const close = () => { if (!gone) { gone = true; void getCurrentWindow().destroy(); } };

  function drop() {
    // Stops the sound and frees the file.
    box.querySelectorAll('video,audio').forEach((m) => { (m as HTMLMediaElement).pause(); m.removeAttribute('src'); (m as HTMLMediaElement).load(); });
    if (url) URL.revokeObjectURL(url);
    url = '';
    box.innerHTML = '';
  }

  /** The page cannot show it after all: Windows' own picture. */
  async function fallback(it: Item, mine: number, why = '') {
    const src = await ctx.call<string | null>('thumbnail', { index }).catch(() => null);
    if (mine === turn) box.innerHTML = card(it, src, why ? `<p>${esc(why)}</p>` : '');
  }

  function paint(it: Item, mine: number) {
    const src = it.asset ? convertFileSrc(it.path) : it.src || '';
    const font = Number(ctx.opts.font) || 14;
    if (it.kind === 'image') {
      box.innerHTML = center(`<img src="${esc(src)}" alt="${esc(it.name)}" data-img style="max-width:100%;max-height:calc(100vh - 110px);object-fit:contain;cursor:zoom-in;" />`);
      const img = box.querySelector('img')!;
      img.addEventListener('error', () => void fallback(it, mine));
      img.addEventListener('load', () => { if (mine === turn && img.naturalWidth && it.ext !== 'svg') $('[data-foot]').textContent += ` · ${img.naturalWidth} × ${img.naturalHeight}`; });
      // Click: real size, then back.
      img.addEventListener('click', () => { const real = img.style.maxWidth === 'none'; img.style.maxWidth = real ? '100%' : 'none'; img.style.maxHeight = real ? 'calc(100vh - 110px)' : 'none'; img.style.cursor = real ? 'zoom-in' : 'zoom-out'; });
    } else if (it.kind === 'video' || it.kind === 'audio') {
      box.innerHTML = center(it.kind === 'video' ? `<video src="${esc(src)}" controls autoplay style="max-width:100%;max-height:calc(100vh - 110px);"></video>` : `<div style="text-align:center;"><p><strong>${esc(it.name)}</strong></p><audio src="${esc(src)}" controls autoplay></audio></div>`);
      box.querySelector('video,audio')!.addEventListener('error', () => void fallback(it, mine, 'Ce format ne peut pas être lu ici. Ouvrez-le avec votre lecteur habituel.'));
    } else if (it.kind === 'pdf') {
      const b = Uint8Array.from(atob(it.data!), (c) => c.charCodeAt(0));
      url = URL.createObjectURL(new Blob([b], { type: 'application/pdf' }));
      box.innerHTML = `<iframe src="${url}" title="${esc(it.name)}" style="width:100%;height:100%;border:0;display:block;"></iframe>`;
    } else if (it.kind === 'html') {
      // No script, nothing from the network: only the text and its own styles.
      const f = document.createElement('iframe');
      f.setAttribute('sandbox', '');
      f.title = it.name;
      f.style.cssText = 'width:100%;height:100%;border:0;display:block;background:#fff;';
      f.srcdoc = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">${it.text}`;
      box.append(f);
    } else if (it.kind === 'markdown') {
      box.innerHTML = `<div style="max-width:820px;margin:0 auto;padding:8px 20px 24px;font-size:${font}px;line-height:1.6;overflow-wrap:break-word;">${DOMPurify.sanitize(markdown(it.text!))}</div>`;
    } else if (it.kind === 'text') {
      box.innerHTML = `<pre style="margin:0;padding:8px 14px;font:${font}px/1.5 Consolas,monospace;user-select:text;${ctx.opts.wrap ? 'white-space:pre-wrap;overflow-wrap:anywhere;' : ''}">${highlight(it.text!, it.ext || '')}</pre>`;
    } else if (it.kind === 'archive') {
      const total = it.entries!.reduce((a, e) => a + e[1], 0);
      box.innerHTML = `<div style="padding:8px 14px;"><p>${it.count} élément${it.count! > 1 ? 's' : ''}, ${esc(size(total))} une fois ouvert.</p>${it.entries!.map(([n, s, d]) => `<div class="t-between" style="border-top:1px solid var(--t-border);padding:3px 0;"><span style="word-break:break-all;">${d ? '📁' : '📄'} ${esc(n)}</span><span class="t-muted" style="flex:none;">${d ? '' : esc(size(s))}</span></div>`).join('')}${it.count! > it.entries!.length ? '<p class="t-muted">La suite n’est pas affichée.</p>' : ''}</div>`;
    } else if (it.kind === 'drive') {
      const used = (it.total || 0) - (it.free || 0);
      box.innerHTML = card(it, null, `<p>${esc([it.label, it.system].filter(Boolean).join(' · '))}</p>${it.total ? `<progress max="${it.total}" value="${used}" style="width:260px;"></progress><p>${esc(size(used))} utilisés sur ${esc(size(it.total))}, ${esc(size(it.free || 0))} libres</p>` : ''}`);
    } else if (it.kind === 'folder') {
      box.innerHTML = card(it, null, '<p data-count>Calcul de la taille…</p>');
      ctx.call<[number, number, number] | null>('count', { index, turn: it.turn }).then((r) => {
        if (r && mine === turn) box.querySelector('[data-count]')!.textContent = `${r[0]} fichier${r[0] > 1 ? 's' : ''}, ${r[1]} dossier${r[1] > 1 ? 's' : ''}, ${size(r[2])}`;
      }).catch(() => {});
    } else box.innerHTML = card(it, it.src);
  }

  async function show() {
    const mine = ++turn;
    drop();
    $('[data-pos]').textContent = files.length > 1 ? `${index + 1} / ${files.length}` : '';
    host.querySelectorAll<HTMLButtonElement>('[data-prev],[data-next]').forEach((b) => { b.disabled = files.length < 2; });
    $<HTMLButtonElement>('[data-open]').disabled = $<HTMLButtonElement>('[data-del]').disabled = !files.length;
    $('[data-foot]').textContent = '';
    $('[data-name]').textContent = files.length ? files[index].split('\\').pop() || files[index] : '';
    if (!files.length) { box.innerHTML = center('<p>Rien à afficher.</p>'); return; }
    try {
      const it = await ctx.call<Item>('read', { index });
      if (mine !== turn) return;
      $('[data-name]').textContent = it.name;
      $('[data-foot]').textContent = [it.type, it.kind === 'folder' || it.kind === 'drive' ? '' : size(it.size), it.modified ? `modifié le ${date(it.modified)}` : '', it.cut ? 'seul le début est affiché' : ''].filter(Boolean).join(' · ');
      paint(it, mine);
      // The keys must stay here, not in the iframe.
      box.focus();
    } catch (e) { if (mine === turn) box.innerHTML = center(`<p>${esc(errText(e))}</p>`); }
  }

  const go = (d: number) => { if (files.length > 1) { index = (index + d + files.length) % files.length; void show(); } };
  async function remove() {
    if (!files.length) return;
    const at = index, path = files[at];
    if (asking) return;
    // The question takes the focus: the window must not close for that.
    asking = true;
    const yes = !(ctx.opts.confirmDelete ?? true) || (await window.confirm(`Mettre à la corbeille ${path.split('\\').pop()} ?`));
    asking = false;
    if (!yes || files[index] !== path) return;
    drop();
    try {
      await ctx.call('delete', { index: at });
      files.splice(at, 1);
      index = Math.min(at, Math.max(0, files.length - 1));
      if (!files.length) return close();
    } catch (e) { ctx.toast(errText(e)); }
    await show();
  }
  const start = () => { if (files.length) ctx.call('open', { index }).then(close).catch((e) => ctx.toast(errText(e))); };
  $('[data-prev]').addEventListener('click', () => go(-1));
  $('[data-next]').addEventListener('click', () => go(1));
  $('[data-open]').addEventListener('click', start);
  $('[data-del]').addEventListener('click', () => void remove());
  document.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement;
    const media = t instanceof HTMLMediaElement;
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key === 'Escape') close();
    else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !media) { e.preventDefault(); go(e.key === 'ArrowRight' ? 1 : -1); }
    // In a text, up and down scroll.
    else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !media && box.scrollHeight <= box.clientHeight + 1) { e.preventDefault(); go(e.key === 'ArrowDown' ? 1 : -1); }
    else if (e.key === 'Delete') void remove();
    else if (e.key === 'Enter' && !(t instanceof HTMLButtonElement)) start();
    else if (e.key === ' ' && ctx.opts.space && !(t instanceof HTMLButtonElement) && !media) { e.preventDefault(); close(); }
  });
  async function load() {
    const s = await ctx.call<{ files: string[]; index: number }>('state');
    files = s.files; index = s.index;
    await show();
  }
  if (ctx.opts.closeOnBlur) void getCurrentWindow().onFocusChanged((e) => { if (!e.payload && !asking) close(); });
  await listen('wt-peek', () => void load());
  await load();
}
