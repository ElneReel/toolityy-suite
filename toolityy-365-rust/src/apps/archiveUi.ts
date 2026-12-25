/** Windows shared by the explorer page and the right-click panel: progress, password, files in the way. */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { errText, esc } from '../wintools/api';

export interface Report { dest: string; done: number; skipped: number; errors: string[]; moreErrors: number }

/** Error text of a job stopped by the user. */
export const CANCELLED = 'ANNULE';
export const isCancel = (e: unknown) => errText(e) === CANCELLED;

export const fmtSize = (n: number) => {
  let u = 0;
  while (n >= 1024 && u < 4) { n /= 1024; u++; }
  return `${n.toLocaleString('fr-FR', { maximumFractionDigits: u && n < 100 ? 1 : 0 })} ${['octets', 'Ko', 'Mo', 'Go', 'To'][u]}`;
};
export const fmtDate = (ms: number | null | undefined) => (ms == null ? '' : new Date(ms).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }));

const sep = (p: string) => (p.includes('\\') ? '\\' : '/');
export const baseName = (p: string) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;
export const joinPath = (dir: string, name: string) => (/[\\/]$/.test(dir) ? dir : dir + sep(dir)) + name;
/** Folder of a path; the root keeps its separator. */
export function dirName(p: string) {
  const s = p.replace(/[\\/]+$/, ''), i = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
  if (i < 0) return p;
  const d = s.slice(0, i);
  return d === '' || /^[a-z]:$/i.test(d) ? d + s[i] : d;
}
/** "photos.tar.gz" gives "photos". */
export const stem = (name: string) => name.replace(/(\.tar\.[^.]+|\.(?:zip|7z|rar)\.\d{3}|\.part\d+\.rar|\.[^.]+)$/i, '') || name;
export const extOf = (name: string) => (/\.([^.\\/]+)$/.exec(name)?.[1] || '').toLowerCase();

const ARCHIVES = new Set('zip 7z rar tar gz tgz bz2 tbz2 xz txz zst tzst lz tlz lzma cab iso'.split(' '));
/** Opened like a folder with a double click. */
/** Also the parts of an archive cut in several files. */
export const isArchive = (name: string) => ARCHIVES.has(extOf(name)) || /\.(0\d\d|[zr]\d\d)$/i.test(name);

// ---------------------------------------------------------------------------
// Boxes
// ---------------------------------------------------------------------------

const CSS = `
.arc-box{border:1px solid var(--t-border);border-radius:12px;background:var(--card,var(--t-surface));color:var(--t-text);padding:18px 20px;width:min(520px,calc(100vw - 32px));box-sizing:border-box;box-shadow:0 18px 50px rgba(0,0,0,.3)}
.arc-box::backdrop{background:rgba(0,0,0,.35)}
.arc-box h3{margin:0 0 10px;font-size:1rem;overflow-wrap:anywhere}
.arc-box p{margin:0 0 10px;overflow-wrap:anywhere}
.arc-box label{display:block;margin:0 0 10px;font-size:.84rem}
.arc-box label .t-input,.arc-box label .t-select{display:block;width:100%;box-sizing:border-box;margin-top:4px}
.arc-box label.arc-check{display:flex;gap:8px;align-items:center}
.arc-box .t-row:last-child{justify-content:flex-end;margin-top:14px}
.arc-box ul{margin:0 0 10px;padding-left:18px;max-height:240px;overflow:auto;font-size:.82rem;overflow-wrap:anywhere}
.arc-box progress{width:100%;height:10px;accent-color:var(--t-accent)}
.arc-error{color:var(--t-danger)}`;

/** A box over the page. `buttons`: [value, text, class]. Escape is the first button. */
export function box(title: string, body: string, buttons: [string, string, string?][], onButton: (value: string) => void) {
  if (!document.getElementById('arc-css')) document.head.insertAdjacentHTML('beforeend', `<style id="arc-css">${CSS}</style>`);
  const el = document.createElement('dialog');
  el.className = 'arc-box';
  el.innerHTML = `<form><h3>${esc(title)}</h3>${body}<p class="arc-error" data-error role="alert" hidden></p>
    <div class="t-row">${buttons.map(([v, t, c]) => `<button class="t-btn ${c || ''}" value="${v}" type="${c?.includes('primary') ? 'submit' : 'button'}">${esc(t)}</button>`).join('')}</div></form>`;
  el.setAttribute('aria-label', title);
  const form = el.querySelector('form')!;
  form.addEventListener('submit', (e) => { e.preventDefault(); onButton(buttons.find((b) => b[2]?.includes('primary'))?.[0] ?? ''); });
  form.querySelectorAll<HTMLButtonElement>('.t-row:last-child button[type="button"]').forEach((b) => b.addEventListener('click', () => onButton(b.value)));
  el.addEventListener('cancel', (e) => { e.preventDefault(); onButton(buttons[0][0]); });
  // The keys of the page behind must not react.
  el.addEventListener('keydown', (e) => e.stopPropagation());
  document.body.append(el);
  if (el.showModal) el.showModal(); else el.setAttribute('open', '');
  return {
    el,
    values: () => Object.fromEntries([...form.elements].filter((x): x is HTMLInputElement => !!(x as HTMLInputElement).name).map((x) => [x.name, x.type === 'checkbox' ? x.checked : x.value])) as Record<string, any>,
    error: (t: string) => { const p = el.querySelector<HTMLElement>('[data-error]')!; p.textContent = t; p.hidden = !t; },
    close: () => { if (el.close && el.open) el.close(); el.remove(); }
  };
}

/** A box with fields; null when it is closed. `check` gives an error text to stay open. */
export function form(title: string, body: string, ok: string, check: (v: Record<string, any>) => string = () => '', ready: (el: HTMLElement) => void = () => {}): Promise<Record<string, any> | null> {
  return new Promise((done) => {
    const b = box(title, body, [['', 'Annuler'], ['ok', ok, 't-btn-primary']], (v) => {
      const values = b.values(), bad = v ? check(values) : '';
      if (bad) return b.error(bad);
      b.close();
      done(v ? values : null);
    });
    ready(b.el);
    const first = b.el.querySelector<HTMLInputElement>('input,select');
    first?.focus();
    if (first?.type === 'text') first.select();
  });
}

/** Text field for a folder, with the button that lets the user choose it. */
export const folderField = (value: string) => `<label>Dossier<input class="t-input" name="dest" type="text" value="${esc(value)}" spellcheck="false"></label><p><button type="button" class="t-btn t-btn-sm" data-browse>Choisir un dossier…</button></p>`;
export function folderButton(el: HTMLElement) {
  el.querySelector('[data-browse]')!.addEventListener('click', async () => {
    const input = el.querySelector<HTMLInputElement>('[name="dest"]')!;
    const { open } = await import('@tauri-apps/plugin-dialog');
    const d = await open({ directory: true, defaultPath: dirName(input.value) }).catch(() => null);
    if (typeof d === 'string') input.value = d;
  });
}

// ---------------------------------------------------------------------------
// Jobs
// ---------------------------------------------------------------------------

const running = new Map<string, Promise<unknown>>();
export const busy = () => running.size > 0;
/** Stops everything and waits until the temporary files are removed. */
export async function cancelAll() {
  for (const id of running.keys()) void invoke('arc_cancel', { id });
  await Promise.allSettled(running.values());
}

/** Runs a long command, shows its progress and asks its questions. Throws CANCELLED when it was stopped. */
export async function job<T>(title: string, command: string, args: Record<string, unknown>, opt: { quiet?: boolean; onId?: (id: string) => void } = {}): Promise<T> {
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  let progress: ReturnType<typeof box> | null = null, question: ReturnType<typeof box> | null = null;
  let last: any = null, over = false;
  const cancel = () => {
    void invoke('arc_cancel', { id });
    const b = progress?.el.querySelector<HTMLButtonElement>('button');
    if (b) { b.disabled = true; b.textContent = 'Arrêt…'; }
  };
  const paint = () => {
    if (!progress || !last) return;
    const bar = progress.el.querySelector('progress')!;
    if (last.total > 0) { bar.max = last.total; bar.value = Math.min(last.done, last.total); } else bar.removeAttribute('value');
    progress.el.querySelector('[data-name]')!.textContent = last.name || '';
    progress.el.querySelector('[data-count]')!.textContent = last.total > 0 ? `${fmtSize(Math.min(last.done, last.total))} sur ${fmtSize(last.total)}` : last.done > 0 ? fmtSize(last.done) : '';
  };
  const show = () => {
    if (over || progress || opt.quiet) return;
    progress = box(title, '<progress aria-label="Avancement"></progress><p class="t-muted" data-name style="margin-top:8px;"></p><p class="t-muted" data-count></p>', [['', 'Annuler']], cancel);
    paint();
  };
  const answer = (value: unknown) => {
    question?.close();
    question = null;
    void invoke('arc_answer', { id, answer: value });
  };
  const unlisten = await listen<any>('arc-job', ({ payload: p }) => {
    if (p.id !== id || over) return;
    if (p.type === 'progress') { last = p; paint(); } else if (p.type === 'ask') { question?.close(); question = ask(p.ask, answer); }
  });
  // Short jobs do not flash a window.
  const timer = setTimeout(show, 400);
  opt.onId?.(id);
  const work = invoke<T>(command, { id, ...args });
  running.set(id, work.catch(() => {}));
  try {
    return await work;
  } finally {
    over = true;
    clearTimeout(timer);
    running.delete(id);
    unlisten();
    (question as ReturnType<typeof box> | null)?.close();
    (progress as ReturnType<typeof box> | null)?.close();
  }
}

/** Shows a question of a job. `answer(null)` stops the job. */
function ask(q: any, answer: (v: unknown) => void) {
  if (q.kind === 'password') {
    const b = box('Mot de passe', `<p>${q.wrong ? 'Ce mot de passe ne convient pas.' : 'Cette archive est protégée.'} <span class="t-muted">${esc(baseName(q.archive || ''))}</span></p>
      <label>Mot de passe<input class="t-input" name="password" type="password" autocomplete="off"></label>
      <label class="arc-check"><input type="checkbox" data-show> Afficher le mot de passe</label>`, [['', 'Annuler'], ['ok', 'Valider', 't-btn-primary']], (v) => {
      const p = b.values().password;
      if (v && !p) return b.error('Tapez le mot de passe.');
      answer(v ? p : null);
    });
    const input = b.el.querySelector<HTMLInputElement>('[name="password"]')!;
    b.el.querySelector('[data-show]')!.addEventListener('change', (e) => { input.type = (e.target as HTMLInputElement).checked ? 'text' : 'password'; });
    input.focus();
    return b;
  }
  if (q.kind === 'conflict') {
    const line = (label: string, size: number | null, time: number | null) => `<li>${label} : ${[!q.dir && size != null ? fmtSize(size) : '', time != null ? `modifié le ${fmtDate(time)}` : ''].filter(Boolean).map(esc).join(', ') || 'détails inconnus'}</li>`;
    const b: ReturnType<typeof box> = box(`« ${q.name} » existe déjà`, `<p class="t-muted">${esc(dirName(q.path))}</p><ul>${line(q.inside ? 'Dans l’archive' : 'Sur le disque', q.oldSize, q.oldTime)}${q.newSize != null || q.newTime != null ? line('Nouveau', q.newSize, q.newTime) : ''}</ul>
      <label class="arc-check"><input type="checkbox" name="all"> Faire pareil pour les suivants</label>`,
      [['', 'Annuler tout'], ['skip', 'Ignorer'], ...(q.canReplace ? [['replace', q.dir ? 'Fusionner' : 'Remplacer', q.dir ? '' : 't-btn-danger'] as [string, string, string]] : []), ['both', 'Garder les deux', 't-btn-primary']],
      (v) => answer(v ? { choice: v, all: b.values().all } : null));
    return b;
  }
  const what = q.more ? `L’archive a déjà donné ${fmtSize(q.size)}, bien plus que prévu` : `Cette archive contient ${fmtSize(q.size)}${q.files ? ` dans ${q.files.toLocaleString('fr-FR')} éléments` : ''}`;
  return box('Très gros contenu', `<p>${esc(what)}, alors qu’elle pèse ${esc(fmtSize(q.archive))}. Certaines archives sont faites pour remplir un disque : continuez seulement si vous connaissez son origine.</p>`, [['', 'Arrêter', 't-btn-primary'], ['ok', 'Continuer']], (v) => answer(v ? true : false));
}

/** Says how a job ended: a short message, or the list of what went wrong. Resolves when it was read. */
export function showReport(r: Report, text: string, toast: (m: string) => void): Promise<void> {
  if (!r.errors.length) {
    toast(text + (r.skipped ? ` (${r.skipped} ignoré${r.skipped > 1 ? 's' : ''})` : ''));
    return Promise.resolve();
  }
  return new Promise((done) => {
    const n = r.errors.length + r.moreErrors;
    const b = box(n > 1 ? `${n} problèmes` : 'Un problème', `<p>${esc(text)}</p><ul>${r.errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>${r.moreErrors ? `<p class="t-muted">Et ${r.moreErrors} autres.</p>` : ''}`, [['', 'Fermer', 't-btn-primary']], () => { b.close(); done(); });
  });
}

export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('fr-FR')} ${n > 1 ? many : one}`;
