/** Files and archives: an archive opens like a folder, even inside another one. */
import { invoke } from '@tauri-apps/api/core';
import { errText, esc } from '../wintools/api';
import { baseName, box, count, dirName, extOf, fmtDate, fmtSize, folderButton, folderField, form, isArchive, isCancel, job, joinPath, Report, showReport, stem } from './archiveUi';

export interface ExplorerController { open: (path: string) => void }
export interface ExplorerHelpers { showToast: (msg: string) => void; openFile: (path: string) => Promise<void> }

interface Entry { path: string; dir: boolean; size: number; unknown?: boolean; mtime: number | null; encrypted?: boolean; refused?: boolean; link?: { soft?: string; hard?: string } }
export interface Item { name: string; path: string; dir: boolean; size: number; mtime: number | null; hidden?: boolean; link?: unknown; unknown?: boolean; encrypted?: boolean; refused?: boolean }
interface Arc { file: string; name: string; entries: Entry[]; password: string | null; format: string; warning: string | null }
/** A folder, or a place in the last archive of the chain. */
type Loc = { dir: string } | { chain: Arc[]; inner: string };
type Clip = { files: string[]; cut: boolean } | { arc: Arc; select: string[]; base: string };

/** Opened by the program itself; everything else goes to the default program. */
const KNOWN = new Set(('docx xlsx csv tsv pptx pdf png jpg jpeg webp gif bmp svg ico avif tif tiff tga cr2 cr3 nef arw dng raf orf rw2 pef srw ' +
  'mp4 mkv webm avi mov m4v wmv flv ts m2ts mpg mpeg ogv mp3 wav flac ogg m4a aac opus wma txt md html htm rtf eml ics vcf t365enc').split(' '));
/** Really ZIP files, opened as such on request only. */
const ZIP_BASED = new Set('docx xlsx pptx odt ods odp epub jar apk war xpi vsix cbz cbr nupkg whl'.split(' '));
/** Bigger files would fill the memory of the page. */
const MAX_OPEN = 300 * 1024 * 1024;

const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** Content of one folder of an archive. Many archives do not list their folders. */
export function folderOf(entries: Entry[], inner: string): Item[] {
  const out = new Map<string, Item>(), base = inner ? inner + '/' : '';
  for (const e of entries) {
    if (!e.path.startsWith(base) || e.path === inner || !e.path) continue;
    const rest = e.path.slice(base.length), cut = rest.indexOf('/');
    const name = cut < 0 ? rest : rest.slice(0, cut);
    if (!name) continue;
    if (cut < 0 && !e.dir) { out.set('f' + name, { ...e, name }); continue; }
    const d = out.get('d' + name) ?? { name, path: base + name, dir: true, size: 0, mtime: null };
    if (cut < 0) { d.mtime = e.mtime; d.refused = e.refused; } else if (!e.dir) d.size += e.size;
    out.set('d' + name, d);
  }
  return [...out.values()];
}

export type SortKey = 'name' | 'ext' | 'size' | 'mtime';
export function sortItems(items: Item[], key: SortKey, up: boolean): Item[] {
  const byName = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' }).compare;
  const value = (a: Item, b: Item) => key === 'size' ? a.size - b.size : key === 'mtime' ? (a.mtime ?? 0) - (b.mtime ?? 0) : key === 'ext' ? byName(extOf(a.name), extOf(b.name)) : 0;
  // Folders always come first.
  return [...items].sort((a, b) => Number(b.dir) - Number(a.dir) || (value(a, b) || byName(a.name, b.name)) * (up ? 1 : -1));
}

const CSS = `
.exp{display:flex;flex-direction:column;gap:8px;height:calc(100vh - 110px);min-height:420px;outline:none}
.exp-main{display:flex;gap:10px;flex:1;min-height:0}
.exp-places{width:190px;flex:none;overflow:auto;padding:8px}
.exp-places button{display:block;width:100%;text-align:left;border:0;background:none;color:inherit;font:inherit;font-size:.83rem;padding:6px 8px;border-radius:6px;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.exp-places button:hover,.exp-places button[aria-current="true"]{background:var(--bg-soft)}
.exp-list{flex:1;min-width:0;overflow:auto;padding:0;outline-offset:-2px;user-select:none}
.exp-row{display:grid;grid-template-columns:minmax(140px,1fr) 70px 90px 125px;gap:8px;padding:5px 12px;font-size:.83rem;align-items:center;cursor:default}
.exp-row>*{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.exp-row small{opacity:.7}
.exp-head{position:sticky;top:0;background:var(--card);border-bottom:1px solid var(--t-border);z-index:1}
.exp-head button{border:0;background:none;color:var(--t-muted);font:inherit;font-weight:600;text-align:left;padding:0;cursor:pointer}
.exp-row[role=option]:hover{background:var(--bg-soft)}
.exp-row[aria-selected=true]{background:color-mix(in srgb,var(--t-accent) 24%,transparent)}
.exp-row.cur{box-shadow:inset 0 0 0 1px var(--t-accent)}
.exp-row.cutting,.exp-row.hid{opacity:.55}
.exp-prev{width:300px;flex:none;overflow:auto;padding:12px}
.exp-prev img{max-width:100%}
.exp-prev pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:.76rem;margin:8px 0 0}
.exp-menu{position:fixed;z-index:60;background:var(--card);border:1px solid var(--t-border);border-radius:8px;box-shadow:0 10px 30px rgba(0,0,0,.25);padding:4px;min-width:210px}
.exp-menu button{display:block;width:100%;text-align:left;border:0;background:none;color:inherit;font:inherit;font-size:.83rem;padding:7px 10px;border-radius:5px;cursor:pointer}
.exp-menu button:hover,.exp-menu button:focus{background:var(--bg-soft);outline:none}
.exp .t-btn:disabled{opacity:.45;cursor:default}
.exp-list{container-type:inline-size}
@container(max-width:480px){.exp-row{grid-template-columns:minmax(0,1fr) 85px}.exp-row>:nth-child(2),.exp-row>:nth-child(4){display:none}}
@media(max-width:820px){.exp-places{display:none}.exp-prev{width:220px}}`;

export async function mountExplorer(root: HTMLElement, h: ExplorerHelpers): Promise<ExplorerController> {
  const toast = h.showToast;
  let loc: Loc | null = null, back: Loc[] = [], forward: Loc[] = [];
  let all: Item[] = [], rows: Item[] = [], found: { query: string; items: Item[]; more: boolean } | null = null;
  let sort: SortKey = 'name', up = true, hidden = false, preview = false, clip: Clip | null = null;
  const selected = new Set<string>();
  let cursor = 0, anchor = 0, shown = 0, turn = 0, previewId = '', previewTimer = 0;

  root.innerHTML = `<style>${CSS}</style><div class="exp">
    <div class="t-row" style="flex-wrap:nowrap;">
      <button class="t-btn t-btn-sm" data-do="back" aria-label="Précédent" title="Précédent (Alt + Gauche)">←</button>
      <button class="t-btn t-btn-sm" data-do="forward" aria-label="Suivant" title="Suivant (Alt + Droite)">→</button>
      <button class="t-btn t-btn-sm" data-do="up" aria-label="Dossier parent" title="Dossier parent (Retour arrière)">↑</button>
      <button class="t-btn t-btn-sm" data-do="refresh" aria-label="Actualiser" title="Actualiser (F5)">⟳</button>
      <input class="t-input" data-address aria-label="Adresse" spellcheck="false" style="flex:1;min-width:0;">
      <input class="t-input" data-search type="search" aria-label="Chercher dans ce dossier" placeholder="Chercher ici" style="width:170px;">
    </div>
    <div class="t-between"><div class="t-row" data-tools></div><div class="t-row">
      <label class="t-row" style="font-size:.8rem;gap:5px;"><input type="checkbox" data-hidden> Fichiers cachés</label>
      <label class="t-row" style="font-size:.8rem;gap:5px;"><input type="checkbox" data-preview> Aperçu</label></div></div>
    <div class="exp-main">
      <nav class="t-card exp-places" aria-label="Emplacements"></nav>
      <div class="t-card exp-list" tabindex="0" role="listbox" aria-multiselectable="true" aria-label="Fichiers"></div>
      <aside class="t-card exp-prev" aria-label="Aperçu" hidden></aside>
    </div>
    <div class="t-muted" data-status role="status" style="font-size:.8rem;"></div></div>`;
  const $ = <T extends HTMLElement>(s: string) => root.querySelector<T>(s)!;
  const page = $('.exp'), list = $('.exp-list'), address = $<HTMLInputElement>('[data-address]'), search = $<HTMLInputElement>('[data-search]'), side = $('.exp-prev');

  const inArc = () => (loc && 'chain' in loc ? loc : null);
  const arc = () => { const l = inArc(); return l ? l.chain[l.chain.length - 1] : null; };
  const here = () => (loc && 'dir' in loc ? loc.dir : null);
  const picked = () => rows.filter((r) => selected.has(r.path));
  /** Folder on the disk that holds what is shown. */
  const outside = () => { const l = inArc(); return l ? dirName(l.chain[0].name) : here() ?? ''; };
  const addressOf = (l: Loc) => {
    if ('dir' in l) return l.dir;
    const s = l.chain[0].name.includes('\\') ? '\\' : '/';
    return [...l.chain.map((a) => a.name), ...(l.inner ? [l.inner] : [])].map((p, i) => (i ? p.replace(/\//g, s) : p)).join(s);
  };
  const fail = (e: unknown) => { if (!isCancel(e)) toast(errText(e)); };
  const guard = (f: () => Promise<unknown> | unknown) => async () => { try { await f(); } catch (e) { fail(e); } };

  // -------------------------------------------------------------------------
  // Going somewhere
  // -------------------------------------------------------------------------

  async function show(l: Loc, keep?: string[]) {
    const t = ++turn;
    const items = 'dir' in l ? (await invoke<{ entries: Item[] }>('exp_list', { path: l.dir })).entries : folderOf(l.chain[l.chain.length - 1].entries, l.inner);
    if (t !== turn) return false;
    loc = l;
    all = items;
    found = null;
    search.value = '';
    address.value = addressOf(l);
    selected.clear();
    keep?.forEach((p) => selected.add(p));
    render();
    const i = keep?.length ? rows.findIndex((r) => selected.has(r.path)) : 0;
    cursor = anchor = Math.max(0, i);
    if (keep?.length) reveal(); else list.scrollTop = 0;
    paint();
    return true;
  }
  async function go(l: Loc, keep?: string[]) {
    const old = loc;
    if (!(await show(l, keep))) return;
    if (old && addressOf(old) !== addressOf(l)) { back.push(old); forward = []; if (back.length > 100) back.shift(); }
    paint();
  }
  const reload = async (keep?: string[]) => { if (loc) await show(loc, keep); };
  async function history(from: Loc[], to: Loc[]) {
    const l = from[from.length - 1];
    if (!l || !loc) return;
    const old = loc;
    if (await show(l)) { from.pop(); to.push(old); paint(); }
  }
  async function goUp() {
    if (!loc) return;
    if ('dir' in loc) {
      const p = dirName(loc.dir);
      return p !== loc.dir ? go({ dir: p }, [loc.dir]) : undefined;
    }
    const { chain, inner } = loc;
    if (inner) return go({ chain, inner: inner.includes('/') ? inner.slice(0, inner.lastIndexOf('/')) : '' }, [inner]);
    if (chain.length === 1) return go({ dir: outside() }, [chain[0].name]);
    const name = chain[chain.length - 1].name;
    return go({ chain: chain.slice(0, -1), inner: name.includes('/') ? name.slice(0, name.lastIndexOf('/')) : '' }, [name]);
  }

  /** `name`: path on the disk, or in the archive that contains it. */
  async function readArc(file: string, name: string): Promise<Arc> {
    const r = await job<{ listing: { format: string; entries: Entry[]; warning: string | null }; password: string | null }>(`Lecture de « ${baseName(name)} »`, 'arc_list', { path: file, password: null });
    if (r.listing.warning) toast(r.listing.warning);
    return { file, name, entries: r.listing.entries, password: r.password, format: r.listing.format, warning: r.listing.warning };
  }
  async function openArchive(file: string, inner = '') {
    await enter([await readArc(file, file)], inner);
  }
  /** Goes to a place of the last archive, through the archives met on the way. */
  async function enter(chain: Arc[], inner: string): Promise<void> {
    const a = chain[chain.length - 1];
    inner = inner.replace(/^\/+|\/+$/g, '');
    const nested = a.entries.find((e) => !e.dir && isArchive(e.path) && (inner === e.path || inner.startsWith(e.path + '/')));
    if (nested) return openNested(chain, nested.path, inner.slice(nested.path.length));
    if (inner && !a.entries.some((e) => e.path.startsWith(inner + '/') || (e.dir && e.path === inner))) throw new Error('Ce dossier n’existe pas dans l’archive.');
    await go({ chain, inner });
  }
  async function openNested(chain: Arc[], path: string, inner = '') {
    const a = chain[chain.length - 1];
    const file = await job<string>(`Ouverture de « ${baseName(path)} »`, 'arc_open_entry', { archive: a.file, entry: path, password: a.password, nested: true });
    await enter([...chain, await readArc(file, path)], inner);
  }
  async function openPath(text: string) {
    const r = await invoke<{ kind: string; path: string; inner: string }>('exp_resolve', { path: text });
    if (r.kind === 'dir') return go({ dir: r.path });
    if (r.inner || isArchive(r.path)) return openArchive(r.path, r.inner);
    await go({ dir: dirName(r.path) }, [r.path]);
    await openFile(r.path, all.find((i) => i.path === r.path)?.size ?? 0);
  }

  async function openFile(path: string, size: number) {
    if (KNOWN.has(extOf(path)) && size <= MAX_OPEN) return h.openFile(path);
    try {
      await invoke('exp_open', { path, confirmed: false });
    } catch (e) {
      if (errText(e) !== 'CONFIRM') throw e;
      if (await window.confirm(`« ${baseName(path)} » est un programme ou peut lancer des commandes. Il vient d’une archive : ouvrez-le seulement si vous connaissez son origine.\n\nL’ouvrir ?`)) await invoke('exp_open', { path, confirmed: true });
    }
  }
  async function openItem(i: Item, asArchive = false) {
    const l = inArc();
    if (i.dir) return l ? enter(l.chain, i.path) : go({ dir: i.path });
    if (i.refused) throw new Error('Cet élément est refusé par sécurité.');
    if (!l) return asArchive || isArchive(i.name) ? openArchive(i.path) : openFile(i.path, i.size);
    if (i.link) throw new Error('C’est un raccourci : extrayez l’archive pour l’utiliser.');
    if (asArchive || isArchive(i.name)) return openNested(l.chain, i.path);
    const a = arc()!;
    await openFile(await job<string>(`Ouverture de « ${i.name} »`, 'arc_open_entry', { archive: a.file, entry: i.path, password: a.password, nested: false }), i.size);
  }

  // -------------------------------------------------------------------------
  // Actions
  // -------------------------------------------------------------------------

  async function doSearch() {
    const query = search.value.trim();
    if (!loc) return;
    if (!query) { found = null; render(); return; }
    const a = arc(), l = loc;
    let r: { entries: Item[]; more: boolean };
    if (a) {
      const words = plain(query).split(/\s+/), base = inArc()!.inner;
      const hits = a.entries.filter((e) => (!base || e.path.startsWith(base + '/')) && words.every((w) => plain(baseName(e.path)).includes(w)));
      r = { entries: hits.slice(0, 2000).map((e) => ({ ...e, name: baseName(e.path) })), more: hits.length > 2000 };
    } else r = await job('Recherche', 'exp_search', { path: here(), query, hidden });
    if (l !== loc) return;
    found = { query, items: r.entries, more: r.more };
    selected.clear();
    cursor = anchor = 0;
    render();
  }

  async function extract(selection: Item[]) {
    const a = arc();
    if (a) {
      const l = inArc()!, top = stem(baseName(l.chain[l.chain.length - 1].name));
      const v = await form(selection.length ? `Extraire ${count(selection.length, 'élément')}` : 'Tout extraire', `${folderField(joinPath(outside(), top))}
        <label class="arc-check"><input type="checkbox" name="go" checked> Ouvrir le dossier ensuite</label>`, 'Extraire', (x) => (x.dest.trim() ? '' : 'Choisissez un dossier.'), folderButton);
      if (!v) return;
      const r = await job<Report>('Extraction', 'arc_extract', { req: { archive: a.file, dest: v.dest.trim(), password: a.password, select: selection.map((i) => i.path), base: selection.length && !found ? l.inner : '', ownFolder: false } });
      await showReport(r, `${count(r.done, 'fichier extrait', 'fichiers extraits')}.`, toast);
      if (v.go) await go({ dir: r.dest });
      return;
    }
    const one = selection.length === 1;
    const v = await form(one ? `Extraire « ${selection[0].name} »` : `Extraire ${count(selection.length, 'archive')}`, folderField(one ? joinPath(dirName(selection[0].path), stem(selection[0].name)) : outside()) + (one ? '' : '<p class="t-muted">Chaque archive aura son propre dossier.</p>'), 'Extraire', (x) => (x.dest.trim() ? '' : 'Choisissez un dossier.'), folderButton);
    if (!v) return;
    const total: Report = { dest: '', done: 0, skipped: 0, errors: [], moreErrors: 0 };
    for (const i of selection) {
      try {
        const dest = one ? v.dest.trim() : joinPath(v.dest.trim(), stem(i.name));
        const r = await job<Report>(`Extraction de « ${i.name} »`, 'arc_extract', { req: { archive: i.path, dest, password: null, select: [], base: '', ownFolder: false } });
        total.done += r.done; total.skipped += r.skipped; total.moreErrors += r.moreErrors; total.errors.push(...r.errors);
      } catch (e) {
        if (isCancel(e)) break;
        total.errors.push(`${i.name} : ${errText(e)}`);
      }
    }
    await reload();
    await showReport(total, `${count(total.done, 'fichier extrait', 'fichiers extraits')}.`, toast);
  }

  async function test(files: { name: string; file: string; password: string | null }[]) {
    for (const f of files) {
      const r = await job<Report>(`Vérification de « ${f.name} »`, 'arc_test', { path: f.file, password: f.password });
      await showReport(r, r.errors.length ? `« ${f.name} » a des erreurs.` : `« ${f.name} » est en bon état : ${count(r.done, 'fichier vérifié', 'fichiers vérifiés')}.`, toast);
    }
  }

  async function compress(items: Item[]) {
    const dir = here()!;
    const name = items.length === 1 ? (items[0].dir ? items[0].name : stem(items[0].name)) : baseName(dir).replace(/[:\\/]/g, '') || 'Archive';
    const v = await form(`Compresser ${items.length === 1 ? `« ${items[0].name} »` : count(items.length, 'élément')}`, `
      <label>Nom<input class="t-input" name="name" type="text" value="${esc(name)}"></label>
      <label>Type<select class="t-select" name="format"><option value="zip">ZIP (s’ouvre partout)</option><option value="7z">7z (plus petit)</option></select></label>
      <label>Compression<select class="t-select" name="level"><option value="1">Rapide</option><option value="5" selected>Normale</option><option value="9">Maximale (plus lente)</option></select></label>
      <label>Mot de passe (facultatif)<input class="t-input" name="password" type="password" autocomplete="new-password"></label>
      <label>Le même mot de passe<input class="t-input" name="again" type="password" autocomplete="new-password"></label>
      <label class="arc-check"><input type="checkbox" name="hideNames" disabled> Cacher aussi les noms des fichiers (7z)</label>
      <p class="t-muted">Sans le mot de passe, personne ne pourra récupérer le contenu. L’Explorateur de Windows n’ouvre pas les ZIP protégés de cette façon.</p>`, 'Compresser', (x) => {
      if (!x.name.trim()) return 'Donnez un nom.';
      if (/[\\/:*?"<>|]/.test(x.name)) return 'Ce nom contient un signe interdit : \\ / : * ? " < > |';
      return x.password !== x.again ? 'Les deux mots de passe sont différents.' : '';
    }, (el) => {
      const f = el.querySelector<HTMLSelectElement>('[name="format"]')!, box = el.querySelector<HTMLInputElement>('[name="hideNames"]')!;
      f.addEventListener('change', () => { box.disabled = f.value !== '7z'; if (box.disabled) box.checked = false; });
    });
    if (!v) return;
    const ext = '.' + v.format, file = v.name.trim().toLowerCase().endsWith(ext) ? v.name.trim() : v.name.trim() + ext;
    const r = await job<Report>('Compression', 'arc_create', { req: { files: items.map((i) => i.path), out: joinPath(dir, file), format: v.format, password: v.password || null, level: Number(v.level), hideNames: v.hideNames } });
    await reload([r.dest]);
    await showReport(r, `« ${baseName(r.dest)} » est prêt.`, toast);
  }

  async function paste() {
    const dir = here();
    if (!clip || !dir) return;
    const c = clip;
    if ('arc' in c) {
      const r = await job<Report>('Extraction', 'arc_extract', { req: { archive: c.arc.file, dest: dir, password: c.arc.password, select: c.select, base: c.base, ownFolder: false } });
      await reload();
      return showReport(r, `${count(r.done, 'fichier extrait', 'fichiers extraits')}.`, toast);
    }
    await transfer(c.files, c.cut);
    if (c.cut) clip = null;
    paint();
  }
  async function transfer(files: string[], cut: boolean) {
    const r = await job<Report>(cut ? 'Déplacement' : 'Copie', 'exp_transfer', { files, dest: here(), cut });
    await reload(files.map((f) => joinPath(here()!, baseName(f))));
    await showReport(r, `${count(r.done, 'élément')} ${cut ? 'déplacé' : 'copié'}${r.done > 1 ? 's' : ''}.`, toast);
  }

  async function remove(items: Item[]) {
    const what = items.length === 1 ? `« ${items[0].name} »` : `${items.length} éléments`;
    if (!(await window.confirm(`Mettre ${what} à la corbeille ?`))) return;
    type R = { deleted: number; noBin: string[]; errors: string[] };
    const r = await invoke<R>('exp_delete', { paths: items.map((i) => i.path), permanent: false });
    if (r.noBin.length && (await window.confirm(`La corbeille ne peut pas recevoir ${r.noBin.length === 1 ? `« ${baseName(r.noBin[0])} »` : `${r.noBin.length} éléments`}. Supprimer définitivement ? Il sera impossible de revenir en arrière.`))) {
      const p = await invoke<R>('exp_delete', { paths: r.noBin, permanent: true });
      r.deleted += p.deleted;
      r.errors.push(...p.errors);
    }
    await reload();
    if (r.deleted || r.errors.length) await showReport({ dest: '', done: r.deleted, skipped: 0, errors: r.errors, moreErrors: 0 }, `${count(r.deleted, 'élément supprimé', 'éléments supprimés')}.`, toast);
  }

  async function rename(i: Item) {
    const v = await form('Renommer', `<label>Nouveau nom<input class="t-input" name="name" type="text" value="${esc(i.name)}"></label>`, 'Renommer', (x) => (x.name.trim() ? '' : 'Donnez un nom.'),
      // The ending stays out of the selection, once the box has selected everything.
      (el) => setTimeout(() => el.querySelector<HTMLInputElement>('input')?.setSelectionRange(0, i.dir ? i.name.length : stem(i.name).length)));
    if (v) await reload([await invoke<string>('exp_rename', { path: i.path, name: v.name })]);
  }

  async function mkdir() {
    const v = await form('Nouveau dossier', '<label>Nom<input class="t-input" name="name" type="text" value="Nouveau dossier"></label>', 'Créer', (x) => (x.name.trim() ? '' : 'Donnez un nom.'));
    if (v) await reload([await invoke<string>('exp_mkdir', { path: here(), name: v.name })]);
  }

  async function properties(items: Item[]) {
    const line = (k: string, v: string) => (v ? `<p><b>${k}</b> : ${esc(v)}</p>` : '');
    const a = arc();
    let body: string;
    if (a) {
      const under = items.length ? a.entries.filter((e) => items.some((i) => e.path === i.path || e.path.startsWith(i.path + '/'))) : a.entries;
      const files = under.filter((e) => !e.dir);
      body = line('Archive', `${a.format}, ${baseName(a.name)}`) + line('Contenu', `${count(files.length, 'fichier')}, ${fmtSize(files.reduce((n, e) => n + e.size, 0))}`)
        + (items.length === 1 ? line('Modifié le', fmtDate(items[0].mtime)) : '') + line('Protégé', files.some((e) => e.encrypted) ? 'oui, par un mot de passe' : '') + line('Attention', a.warning ?? '');
    } else {
      const r = await job<any>('Calcul de la taille', 'exp_properties', { paths: items.length ? items.map((i) => i.path) : [here()] }), i = r.item;
      body = line('Emplacement', i ? dirName(i.path) : outside()) + line('Taille', `${fmtSize(r.size)} (${r.size.toLocaleString('fr-FR')} octets)`)
        + (!i || i.dir ? line('Contenu', `${count(r.files, 'fichier')}, ${count(r.folders, 'dossier')}`) : '') + (i ? line('Modifié le', fmtDate(i.mtime)) + line('Créé le', fmtDate(i.created)) + line('Raccourci vers', i.target ?? '')
        + line('Lecture seule', i.readOnly && !i.dir ? 'oui' : '') + line('Origine', i.fromInternet ? 'vient d’Internet' : '') : '') + line('Illisibles', r.denied ? String(r.denied) : '');
    }
    const b = box(items.length === 1 ? items[0].name : items.length ? count(items.length, 'élément') : baseName(a?.name ?? here() ?? ''), body, [['', 'Fermer', 't-btn-primary']], () => { b.close(); list.focus(); });
  }

  interface Action { text: string; keys?: string; bar?: boolean; primary?: boolean; on: () => boolean; run: () => unknown }
  const one = () => { const p = picked(); return p.length === 1 ? p[0] : null; };
  const archives = () => { const p = picked(); return !!here() && p.length > 0 && p.every((i) => !i.dir && isArchive(i.name)); };
  const setClip = (cut: boolean) => {
    const a = arc(), p = picked();
    clip = a ? { arc: a, select: p.map((i) => i.path), base: found ? '' : inArc()!.inner } : { files: p.map((i) => i.path), cut };
    toast(`${count(p.length, 'élément')} ${cut ? 'à déplacer' : 'copié'}${p.length > 1 && !cut ? 's' : ''} : collez dans un autre dossier.`);
    render();
  };
  const ACTIONS: Record<string, Action> = {
    open: { text: 'Ouvrir', keys: 'Entrée', on: () => !!one(), run: () => openItem(one()!) },
    asArchive: { text: 'Ouvrir comme une archive', on: () => !!one() && !one()!.dir && ZIP_BASED.has(extOf(one()!.name)), run: () => openItem(one()!, true) },
    extractAll: { text: 'Tout extraire…', bar: true, primary: true, on: () => !!arc(), run: () => extract([]) },
    extract: { text: 'Extraire…', bar: true, on: () => (arc() ? picked().length > 0 : archives()), run: () => extract(picked()) },
    test: { text: 'Vérifier l’archive', bar: true, on: () => !!arc() || archives(), run: () => { const a = arc(); return test(a ? [{ name: baseName(a.name), file: a.file, password: a.password }] : picked().map((i) => ({ name: i.name, file: i.path, password: null }))); } },
    compress: { text: 'Compresser…', bar: true, on: () => !!here() && picked().length > 0, run: () => compress(picked()) },
    mkdir: { text: 'Nouveau dossier…', bar: true, on: () => !!here() && !found, run: mkdir },
    copy: { text: 'Copier', keys: 'Ctrl + C', bar: true, on: () => picked().length > 0, run: () => setClip(false) },
    cut: { text: 'Couper', keys: 'Ctrl + X', bar: true, on: () => !!here() && picked().length > 0, run: () => setClip(true) },
    paste: { text: 'Coller', keys: 'Ctrl + V', bar: true, on: () => !!here() && !!clip && !found, run: paste },
    rename: { text: 'Renommer…', keys: 'F2', bar: true, on: () => !!here() && !!one(), run: () => rename(one()!) },
    remove: { text: 'Supprimer', keys: 'Suppr', bar: true, on: () => !!here() && picked().length > 0, run: () => remove(picked()) },
    properties: { text: 'Propriétés', keys: 'Alt + Entrée', bar: true, on: () => !!loc, run: () => properties(picked()) }
  };
  const act = (k: string) => { if (ACTIONS[k].on()) void guard(ACTIONS[k].run as () => unknown)(); };

  // -------------------------------------------------------------------------
  // Drawing
  // -------------------------------------------------------------------------

  const icon = (i: Item) => (i.dir ? '📁' : isArchive(i.name) ? '🗜️' : '📄');
  function rowHtml(i: Item, n: number) {
    const cutting = clip && 'files' in clip && clip.cut && clip.files.includes(i.path);
    const notes = [i.encrypted && '🔒', i.link && '↪', i.refused && '⛔'].filter(Boolean).join(' ');
    const title = i.refused ? 'Refusé par sécurité : son nom sort du dossier, ou ce n’est pas un fichier.' : found ? i.path : i.name;
    return `<div class="exp-row${cutting ? ' cutting' : ''}${i.hidden ? ' hid' : ''}" role="option" id="exp-${n}" data-n="${n}" title="${esc(title)}"><span>${icon(i)} ${esc(i.name)} ${notes}${found ? ` <small>${esc(dirName(i.path) === i.path ? '' : dirName(i.path))}</small>` : ''}</span>
      <span class="t-muted">${esc(i.dir ? '' : extOf(i.name))}</span><span class="t-muted">${i.unknown ? '' : i.dir && !i.size ? '' : fmtSize(i.size)}</span><span class="t-muted">${fmtDate(i.mtime)}</span></div>`;
  }
  /** Draws the rows little by little: a folder can hold many thousands of them. */
  function more(upTo = shown + 300) {
    const end = Math.min(rows.length, Math.max(upTo, 300));
    if (end <= shown) return;
    list.insertAdjacentHTML('beforeend', rows.slice(shown, end).map((r, i) => rowHtml(r, shown + i)).join(''));
    shown = end;
  }
  function render() {
    rows = sortItems((found?.items ?? all).filter((i) => hidden || !i.hidden), sort, up);
    for (const p of [...selected]) if (!rows.some((r) => r.path === p)) selected.delete(p);
    cursor = Math.min(cursor, Math.max(0, rows.length - 1));
    const head = (k: SortKey, t: string) => `<button data-sort="${k}" aria-label="Trier par ${t.toLowerCase()}">${t}${sort === k ? (up ? ' ▲' : ' ▼') : ''}</button>`;
    list.innerHTML = `<div class="exp-row exp-head">${head('name', 'Nom')}${head('ext', 'Type')}${head('size', 'Taille')}${head('mtime', 'Modifié')}</div>${rows.length ? '' : `<p class="t-muted" style="padding:14px;margin:0;">${found ? 'Aucun résultat.' : 'Ce dossier est vide.'}</p>`}`;
    shown = 0;
    more();
    paint();
  }
  function reveal() {
    if (!rows.length) return;
    more(cursor + 50);
    list.querySelector(`#exp-${cursor}`)?.scrollIntoView?.({ block: 'nearest' });
  }
  /** Selection, buttons and the line at the bottom. */
  function paint() {
    list.querySelectorAll<HTMLElement>('[data-n]').forEach((el) => {
      const n = Number(el.dataset.n);
      el.setAttribute('aria-selected', String(selected.has(rows[n].path)));
      el.classList.toggle('cur', n === cursor);
    });
    if (rows.length) list.setAttribute('aria-activedescendant', `exp-${cursor}`); else list.removeAttribute('aria-activedescendant');
    $('[data-tools]').innerHTML = Object.entries(ACTIONS).filter(([, a]) => a.bar && a.on()).map(([k, a]) => `<button class="t-btn t-btn-sm ${a.primary ? 't-btn-primary' : ''}" data-act="${k}"${a.keys ? ` title="${a.keys}"` : ''}>${a.text}</button>`).join('');
    $<HTMLButtonElement>('[data-do="back"]').disabled = !back.length;
    $<HTMLButtonElement>('[data-do="forward"]').disabled = !forward.length;
    const p = picked(), size = p.reduce((n, i) => n + i.size, 0);
    $('[data-status]').textContent = (found ? `${count(rows.length, 'résultat')} pour « ${found.query} »${found.more ? ' (les premiers seulement)' : ''}` : count(rows.length, 'élément')) + (p.length ? ` · ${count(p.length, 'sélectionné')}${size ? `, ${fmtSize(size)}` : ''}` : '') + (arc()?.warning ? ` · ${arc()!.warning}` : '');
    $('.exp-places').querySelectorAll('button').forEach((b) => b.setAttribute('aria-current', String(b.dataset.path === here())));
    clearTimeout(previewTimer);
    if (preview) previewTimer = window.setTimeout(() => void showPreview(), 250);
  }

  async function showPreview() {
    const i = one(), a = arc();
    if (previewId) void invoke('arc_cancel', { id: previewId });
    previewId = '';
    if (!i || i.dir) { side.innerHTML = '<p class="t-muted">Choisissez un fichier.</p>'; return; }
    const head = `<b style="overflow-wrap:anywhere;">${esc(i.name)}</b><p class="t-muted">${i.unknown ? '' : fmtSize(i.size)}</p>`;
    if (i.link || i.refused || (a && i.encrypted && !a.password)) { side.innerHTML = head + `<p class="t-muted">${i.encrypted ? 'Protégé par un mot de passe.' : 'Pas d’aperçu.'}</p>`; return; }
    let id = '';
    side.innerHTML = head + '<p class="t-muted">Lecture…</p>';
    try {
      const r = await job<any>('Aperçu', 'arc_preview', { archive: a?.file ?? null, path: i.path, password: a?.password ?? null }, { quiet: true, onId: (x) => { id = previewId = x; } });
      if (id !== previewId) return;
      side.innerHTML = head + (r.kind === 'image' ? `<img alt="${esc(i.name)}" src="data:${r.mime};base64,${r.data}">` : r.kind === 'text' ? `<pre>${esc(r.text)}</pre>${r.cut ? '<p class="t-muted">Début du fichier seulement.</p>' : ''}` : '<p class="t-muted">Pas d’aperçu pour ce fichier.</p>');
    } catch (e) {
      if (id === previewId && !isCancel(e)) side.innerHTML = head + `<p class="t-muted">${esc(errText(e))}</p>`;
    } finally {
      if (id === previewId) previewId = '';
    }
  }

  function menu(x: number, y: number) {
    document.querySelector('.exp-menu')?.remove();
    const m = document.createElement('div');
    m.className = 'exp-menu';
    m.setAttribute('role', 'menu');
    m.innerHTML = Object.entries(ACTIONS).filter(([, a]) => a.on()).map(([k, a]) => `<button role="menuitem" data-act="${k}">${a.text}</button>`).join('');
    document.body.append(m);
    m.style.left = `${Math.max(4, Math.min(x, innerWidth - m.offsetWidth - 8))}px`;
    m.style.top = `${Math.max(4, Math.min(y, innerHeight - m.offsetHeight - 8))}px`;
    const close = () => { m.remove(); removeEventListener('pointerdown', away, true); };
    const away = (e: Event) => { if (!m.contains(e.target as Node)) close(); };
    addEventListener('pointerdown', away, true);
    m.addEventListener('click', (e) => { const k = (e.target as HTMLElement).dataset.act; if (k) { close(); list.focus(); act(k); } });
    m.addEventListener('keydown', (e) => {
      const b = [...m.querySelectorAll('button')], i = b.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); close(); list.focus(); }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); b[(i + (e.key === 'ArrowDown' ? 1 : b.length - 1)) % b.length].focus(); }
    });
    m.querySelector('button')?.focus();
  }

  // -------------------------------------------------------------------------
  // Mouse and keyboard
  // -------------------------------------------------------------------------

  function choose(n: number, range: boolean, toggle: boolean) {
    if (!rows[n]) return;
    if (range) {
      if (!toggle) selected.clear();
      for (let i = Math.min(anchor, n); i <= Math.max(anchor, n); i++) selected.add(rows[i].path);
    } else {
      if (!toggle) selected.clear();
      const p = rows[n].path;
      if (toggle && selected.has(p)) selected.delete(p); else selected.add(p);
      anchor = n;
    }
    cursor = n;
    reveal();
    paint();
  }
  const rowAt = (e: Event) => { const el = (e.target as HTMLElement).closest<HTMLElement>('[data-n]'); return el ? Number(el.dataset.n) : -1; };
  list.addEventListener('click', (e) => {
    const key = (e.target as HTMLElement).closest<HTMLElement>('[data-sort]')?.dataset.sort as SortKey | undefined;
    if (key) { up = sort === key ? !up : key === 'name' || key === 'ext'; sort = key; return render(); }
    const n = rowAt(e);
    if (n >= 0) choose(n, e.shiftKey, e.ctrlKey || e.metaKey); else { selected.clear(); paint(); }
  });
  list.addEventListener('dblclick', (e) => { const n = rowAt(e); if (n >= 0) void guard(() => openItem(rows[n]))(); });
  list.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const n = rowAt(e);
    if (n < 0) selected.clear(); else if (!selected.has(rows[n].path)) choose(n, false, false);
    paint();
    const r = list.getBoundingClientRect();
    menu(e.clientX || r.left + 40, e.clientY || r.top + 60);
  });
  list.addEventListener('scroll', () => { if (list.scrollTop + list.clientHeight > list.scrollHeight - 600) { const n = shown; more(); if (shown > n) paint(); } });

  let typed = '', typedAt = 0;
  list.addEventListener('keydown', (e) => {
    const step: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: 15, PageUp: -15, Home: -1e9, End: 1e9 };
    if (e.key in step && !e.altKey) {
      e.preventDefault();
      const n = Math.max(0, Math.min(rows.length - 1, selected.size || Math.abs(step[e.key]) > 1 ? cursor + step[e.key] : cursor));
      if (e.ctrlKey && !e.shiftKey) { cursor = n; reveal(); paint(); } else choose(n, e.shiftKey, false);
    } else if (e.key === ' ') { e.preventDefault(); choose(cursor, false, true); }
    else if (e.key === 'Enter' && !e.altKey) { e.preventDefault(); act('open'); }
    else if (e.key === 'Escape') { selected.clear(); paint(); }
    else if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
      typed = e.timeStamp - typedAt < 900 ? typed + e.key : e.key;
      typedAt = e.timeStamp;
      const n = rows.findIndex((_, i) => plain(rows[(i + cursor + (typed.length === 1 ? 1 : 0)) % rows.length].name).startsWith(plain(typed)));
      if (n >= 0) choose((n + cursor + (typed.length === 1 ? 1 : 0)) % rows.length, false, false);
    }
  });
  page.addEventListener('keydown', (e) => {
    const field = (e.target as HTMLElement).matches('input:not([type=checkbox])'), ctrl = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
    const run = (f: () => unknown) => { e.preventDefault(); void guard(f)(); };
    if (e.altKey && k === 'arrowleft') return run(() => history(back, forward));
    if (e.altKey && k === 'arrowright') return run(() => history(forward, back));
    if (k === 'f5') return run(() => reload());
    if (ctrl && k === 'f') return run(() => search.focus());
    if (field) return;
    if (e.altKey && k === 'enter') return run(() => act('properties'));
    if (k === 'backspace') return run(goUp);
    if (k === 'f2') return run(() => act('rename'));
    if (k === 'delete') return run(() => act('remove'));
    if (ctrl && k === 'a') return run(() => { rows.forEach((r) => selected.add(r.path)); paint(); });
    if (ctrl && 'cxv'.includes(k)) return run(() => act({ c: 'copy', x: 'cut', v: 'paste' }[k]!));
  });
  address.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') void guard(async () => { await openPath(address.value); list.focus(); })();
    if (e.key === 'Escape' && loc) { address.value = addressOf(loc); list.focus(); }
  });
  address.addEventListener('focus', () => address.select());
  search.addEventListener('keydown', (e) => { if (e.key === 'Enter') void guard(doSearch)(); });
  // The cross of the field empties it.
  search.addEventListener('input', () => { if (!search.value && found) void guard(doSearch)(); });
  $('[data-hidden]').addEventListener('change', (e) => { hidden = (e.target as HTMLInputElement).checked; render(); });
  $('[data-preview]').addEventListener('change', (e) => { preview = (e.target as HTMLInputElement).checked; side.hidden = !preview; paint(); });
  page.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-do],[data-act],[data-path]');
    if (!b) return;
    if (b.dataset.act) return act(b.dataset.act);
    if (b.dataset.path) return void guard(() => go({ dir: b.dataset.path! }))();
    void guard({ back: () => history(back, forward), forward: () => history(forward, back), up: goUp, refresh: async () => { await places(); await reload(); } }[b.dataset.do!]!)();
  });

  /** Files dropped from Windows: copied here, or opened when it is one archive or folder. */
  async function dropped(files: string[]) {
    if (!files.length || !root.offsetParent || document.querySelector('.arc-box')) return;
    const name = files.length === 1 ? `« ${baseName(files[0])} »` : `${files.length} éléments`;
    const single = files.length === 1 && (await invoke<{ kind: string; path: string }>('exp_resolve', { path: files[0] }));
    const canOpen = single && (single.kind === 'dir' || isArchive(single.path));
    const dir = here();
    if (!dir || dirName(files[0]) === dir) { if (canOpen) await openPath(files[0]); else if (!dir) toast('Ouvrez un dossier pour y copier des fichiers. Une archive ne peut pas être modifiée ici.'); return; }
    const choice = await new Promise<string>((done) => { const b = box(`Que faire de ${name} ?`, `<p class="t-muted">Dossier affiché : ${esc(dir)}</p>`, [['', 'Annuler'], ...(canOpen ? [['open', 'Ouvrir'] as [string, string]] : []), ['copy', 'Copier ici', 't-btn-primary']], (v) => { b.close(); done(v); }); });
    if (choice === 'open') await openPath(files[0]);
    if (choice === 'copy') await transfer(files, false);
  }
  import('@tauri-apps/api/webview').then((w) => w.getCurrentWebview().onDragDropEvent((e) => { if (e.payload.type === 'drop') { const p = e.payload.paths; void guard(() => dropped(p))(); } })).catch(() => {});

  let first = '';
  async function places() {
    const l = await invoke<{ name: string; path: string; drive?: boolean; free?: number; total?: number }[]>('exp_places');
    first = l.find((p) => !p.drive)?.path ?? l[0]?.path ?? '';
    $('.exp-places').innerHTML = l.map((p) => `<button data-path="${esc(p.path)}" title="${esc(p.path)}">${p.drive ? '💽' : '📁'} ${esc(p.name)}${p.total ? `<br><small class="t-muted">${esc(fmtSize(p.free ?? 0))} libres</small>` : ''}</button>`).join('');
  }
  render();
  await places().catch(fail);
  // `open` may be called right after: the last place asked wins.
  if (first) void guard(() => go({ dir: first }))();
  return { open: (path) => void guard(() => openPath(path))() };
}
