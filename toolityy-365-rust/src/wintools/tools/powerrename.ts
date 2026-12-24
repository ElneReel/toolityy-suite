import { open } from '@tauri-apps/plugin-dialog';
import { listen } from '@tauri-apps/api/event';
import { errText, esc, ToolCtx, wt } from '../api';

interface Row { id: number; name: string; folder: boolean; depth: number; dir: string; new: string | null; problem: string | null }
interface Preview { version: number; total: number; cut: boolean; count: number; problems: number; shown: number; rows: Row[] }
interface Undo { when: string; count: number }
interface Done { done: number; errors: string[]; undo: Undo | null }

const FLAGS: [string, string][] = [
  ['regex', 'Expression régulière'], ['matchAll', 'Toutes les occurrences'], ['caseSensitive', 'Respecter les majuscules'],
  ['noFiles', 'Ignorer les fichiers'], ['noFolders', 'Ignorer les dossiers'], ['noSub', 'Ignorer le contenu des dossiers'],
  ['enumerate', 'Numéroter : ${}'], ['random', 'Texte au hasard']
];
const SELECTS: [string, string, [string, string][]][] = [
  ['part', 'Appliquer à', [['', 'Nom et extension'], ['name', 'Nom seulement'], ['ext', 'Extension seulement']]],
  ['case', 'Majuscules', [['', 'Ne pas changer'], ['lower', 'tout en minuscules'], ['upper', 'TOUT EN MAJUSCULES'], ['words', 'Chaque Mot'], ['title', 'Titre anglais']]],
  ['time', 'Date utilisée', [['', 'Création'], ['modified', 'Modification'], ['accessed', 'Dernier accès']]],
  ['xmp', 'Infos des photos', [['', 'Appareil photo (EXIF)'], ['1', 'Logiciel photo (XMP)']]]
];
/** What can be put in the new text. */
const CODES: [string, [string, string][]][] = [
  ['Numéros (cochez « Numéroter »)', [['${}', '0, 1, 2…'], ['${start=1}', '1, 2, 3…'], ['${start=1,padding=3}', '001, 002…'], ['${start=10,increment=10}', '10, 20, 30…']]],
  ['Hasard (cochez « Texte au hasard »)', [['${rstringalnum=9}', '9 lettres et chiffres'], ['${rstringalpha=9}', '9 lettres'], ['${rstringdigit=9}', '9 chiffres'], ['${ruuidv4}', 'identifiant unique']]],
  ['Date et heure', [['$YYYY-$MM-$DD', '2026-12-23'], ['$DDDD', 'jour en lettres'], ['$MMMM', 'mois en lettres'], ['$hh-$mm-$ss', '14-05-09'], ['$HH$tt', '02pm'], ['$fff', 'millièmes']]],
  ['Photos', [['$DATE_TAKEN_YYYY-$DATE_TAKEN_MM-$DATE_TAKEN_DD', 'date de prise de vue'], ['$DATE_TAKEN_HH-$DATE_TAKEN_mm-$DATE_TAKEN_SS', 'heure de prise de vue'], ['$CAMERA_MAKE', 'marque'], ['$CAMERA_MODEL', 'appareil'], ['$LENS', 'objectif'], ['$WIDTH x $HEIGHT', 'taille'], ['$ISO', 'sensibilité'], ['$APERTURE', 'ouverture'], ['$SHUTTER', 'vitesse'], ['$FOCAL', 'focale'], ['$FLASH', 'flash'], ['$AUTHOR', 'auteur'], ['$COPYRIGHT', 'droits'], ['$LATITUDE', 'latitude'], ['$LONGITUDE', 'longitude'], ['$ALTITUDE', 'altitude'], ['$EXPOSURE_BIAS', 'correction'], ['$ORIENTATION', 'orientation'], ['$COLOR_SPACE', 'couleurs']]],
  ['Photos, infos XMP', [['$TITLE', 'titre'], ['$DESCRIPTION', 'description'], ['$SUBJECT', 'mots-clés'], ['$CREATOR', 'créateur'], ['$RIGHTS', 'droits'], ['$CREATOR_TOOL', 'logiciel'], ['$CREATE_DATE_YYYY-$CREATE_DATE_MM-$CREATE_DATE_DD', 'date de création'], ['$CREATE_DATE_HH-$CREATE_DATE_mm-$CREATE_DATE_SS', 'heure de création'], ['$DOCUMENT_ID', 'n° de document'], ['$INSTANCE_ID', 'n° de version'], ['$ORIGINAL_DOCUMENT_ID', 'n° d’origine'], ['$VERSION_ID', 'version']]],
  ['Expression régulière', [['$1', 'premier groupe'], ['$0', 'tout le texte trouvé'], ['$$', 'le signe $']]]
];

export function options(host: HTMLElement, ctx: ToolCtx) {
  host.innerHTML = '<p class="t-muted" style="margin:0 0 12px;">Clic droit sur des fichiers ou des dossiers, puis « Renommer en série… ».</p><div data-main></div>';
  mount(host.querySelector('[data-main]')!, ctx);
}

export async function panel(host: HTMLElement, ctx: ToolCtx) {
  const m = mount(host, ctx);
  const take = async () => { const s = await wt.takeSelection(ctx.id); if (s) await m.load(s.files, s.verb === 'inside'); };
  await listen('wt-selection', () => void take());
  await take();
}

export const remember = (list: unknown, text: string): string[] =>
  text ? [text, ...(Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string' && x !== text) : [])].slice(0, 10) : (list as string[]) || [];

function mount(host: HTMLElement, ctx: ToolCtx) {
  const last = ctx.opts.last || {};
  let history = { search: remember(ctx.opts.search, ''), replace: remember(ctx.opts.replace, '') };
  let skip = new Set<number>(), view: Preview | null = null, run = 0, timer = 0;
  host.innerHTML = `
    <div class="t-row" style="gap:8px;flex-wrap:wrap;"><button type="button" class="t-btn" data-files>Choisir des fichiers…</button><button type="button" class="t-btn" data-dir>Choisir un dossier…</button><button type="button" class="t-btn" data-undo hidden></button></div>
    <div data-form style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:8px;margin-top:10px;">
      <label>Chercher <input class="t-input" name="search" list="wt-pr-s" spellcheck="false" maxlength="1024" /></label>
      <label>Remplacer par <input class="t-input" name="replace" list="wt-pr-r" spellcheck="false" maxlength="1024" /></label></div>
    <datalist id="wt-pr-s"></datalist><datalist id="wt-pr-r"></datalist>
    <div class="t-row" style="gap:6px 14px;flex-wrap:wrap;margin-top:8px;">${FLAGS.map(([k, l]) => `<label class="t-row"><input type="checkbox" name="${k}" ${last[k] ? 'checked' : ''} /> ${esc(l)}</label>`).join('')}</div>
    <div class="t-row" style="gap:6px 14px;flex-wrap:wrap;margin-top:8px;">${SELECTS.map(([k, l, o]) => `<label class="t-row">${esc(l)} <select class="t-select" name="${k}" style="width:auto;">${o.map(([v, t]) => `<option value="${v}" ${String(last[k] || '') === v || (last[k] === true && v) ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`).join('')}</div>
    <details style="margin-top:8px;"><summary>Codes à insérer</summary>${CODES.map(([t, l]) => `<p style="margin:8px 0 4px;"><strong>${esc(t)}</strong></p><div class="t-row" style="flex-wrap:wrap;gap:4px;">${l.map(([c, d]) => `<button type="button" class="t-btn t-btn-sm" data-code="${esc(c)}" title="${esc(d)}">${esc(c)} <span class="t-muted">${esc(d)}</span></button>`).join('')}</div>`).join('')}</details>
    <div class="t-between" style="margin-top:12px;"><span data-state role="status">Choisissez ce que vous voulez renommer.</span><span class="t-row"><label class="t-row"><input type="checkbox" data-only /> Seulement ce qui change</label><button type="button" class="t-btn t-btn-primary" data-go disabled>Renommer</button></span></div>
    <div data-list style="margin-top:8px;overflow:auto;"></div>`;
  const $ = <T extends HTMLElement>(s: string) => host.querySelector(s) as T;
  const field = (n: string) => $<HTMLInputElement>(`[name="${n}"]`);
  const state = (t: string) => { $('[data-state]').textContent = t; };
  const go = $<HTMLButtonElement>('[data-go]'), undoBtn = $<HTMLButtonElement>('[data-undo]');

  const read = () => ({
    search: field('search').value, replace: field('replace').value,
    ...Object.fromEntries(FLAGS.map(([k]) => [k, field(k).checked])),
    ...Object.fromEntries(SELECTS.map(([k]) => [k, k === 'xmp' ? field(k).value === '1' : field(k).value]))
  });
  const lists = () => { $('#wt-pr-s').innerHTML = history.search.map((s) => `<option value="${esc(s)}"></option>`).join(''); $('#wt-pr-r').innerHTML = history.replace.map((s) => `<option value="${esc(s)}"></option>`).join(''); };
  const showUndo = (u: Undo | null) => { undoBtn.hidden = !u; if (u) undoBtn.textContent = `Annuler le renommage du ${u.when} (${u.count})`; };
  let loaded = false;

  async function preview() {
    if (!loaded) return;
    const mine = ++run;
    go.disabled = true;
    try {
      const v = await ctx.call<Preview>('preview', { opts: read(), skip: [...skip], only: $<HTMLInputElement>('[data-only]').checked });
      if (mine !== run) return;
      view = v; paint(v);
    } catch (e) { if (mine === run) { view = null; state(errText(e)); } }
  }

  function paint(v: Preview) {
    state(`${v.total} élément${v.total > 1 ? 's' : ''}, ${v.count} à renommer${v.problems ? `, ${v.problems} avec un problème (ils garderont leur nom)` : ''}${v.cut ? '. La liste est trop longue : seule une partie est prise' : ''}.`);
    go.disabled = !v.count;
    go.textContent = v.count ? `Renommer (${v.count})` : 'Renommer';
    $('[data-list]').innerHTML = v.rows.length ? `<table style="width:100%;border-collapse:collapse;font-size:.85rem;"><thead><tr style="text-align:left;"><th style="width:24px;"></th><th style="width:50%;">Nom actuel</th><th>Nouveau nom</th></tr></thead><tbody>${v.rows.map((r) => `
      <tr style="border-top:1px solid var(--t-border);"><td><input type="checkbox" data-id="${r.id}" ${skip.has(r.id) ? '' : 'checked'} aria-label="Renommer ${esc(r.name)}" /></td><td title="${esc(r.dir)}" style="word-break:break-all;padding-left:${Math.min(r.depth, 10) * 16}px;">${r.folder ? '📁 ' : ''}${esc(r.name)}</td>
      <td style="word-break:break-all;">${r.new === null ? '' : `<span style="${r.problem ? 'text-decoration:line-through;' : 'font-weight:600;'}">${esc(r.new)}</span>${r.problem ? ` <span style="color:#dc2626;">${esc(r.problem)}</span>` : ''}`}</td></tr>`).join('')}</tbody></table>${v.shown > v.rows.length ? `<p class="t-muted">… et ${v.shown - v.rows.length} autres.</p>` : ''}` : '<p class="t-muted">Rien ne change pour le moment.</p>';
    host.querySelectorAll<HTMLInputElement>('[data-id]').forEach((c) => c.addEventListener('change', () => { const id = Number(c.dataset.id); if (c.checked) skip.delete(id); else skip.add(id); void preview(); }));
  }

  async function load(paths: string[], inside = false) {
    state('Lecture des dossiers…');
    try {
      const r = await ctx.call<{ undo: Undo | null }>('load', { paths, inside });
      loaded = true; skip = new Set(); showUndo(r.undo);
      await preview();
    } catch (e) { state(errText(e)); }
  }

  function finished(r: Done, what: string) {
    loaded = false; view = null; go.disabled = true; go.textContent = 'Renommer'; showUndo(r.undo);
    state(`${r.done} élément${r.done > 1 ? 's' : ''} ${what}.${r.errors.length ? ' Certains n’ont pas pu l’être :' : ''}`);
    $('[data-list]').innerHTML = r.errors.length ? `<ul style="word-break:break-all;">${r.errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>` : '';
  }

  go.addEventListener('click', async () => {
    if (!view) return;
    const o = read();
    go.disabled = true;
    state('Renommage…');
    try {
      finished(await ctx.call<Done>('rename', { version: view.version }), 'renommés');
      history = { search: remember(history.search, o.search), replace: remember(history.replace, o.replace) };
      lists();
      const { search: _s, replace: _r, ...rest } = o;
      await ctx.setOpts({ last: rest, search: history.search, replace: history.replace });
    } catch (e) { ctx.toast(errText(e)); await preview(); }
  });
  undoBtn.addEventListener('click', async () => {
    if (!(await window.confirm('Remettre les anciens noms ?'))) return;
    try { finished(await ctx.call<Done>('undo'), 'remis'); } catch (e) { ctx.toast(errText(e)); }
  });
  const pick = async (directory: boolean) => {
    const r = await open({ directory, multiple: true });
    if (r) await load(Array.isArray(r) ? r : [r]);
  };
  $('[data-files]').addEventListener('click', () => void pick(false));
  $('[data-dir]').addEventListener('click', () => void pick(true));
  $('[data-only]').addEventListener('change', () => void preview());
  host.querySelectorAll('[name]').forEach((e) => e.addEventListener('input', () => { clearTimeout(timer); timer = window.setTimeout(() => void preview(), 200); }));
  host.querySelectorAll<HTMLElement>('[data-code]').forEach((b) => b.addEventListener('click', () => {
    const f = field('replace'), at = f.selectionStart ?? f.value.length, c = b.dataset.code!;
    f.setRangeText(c, at, f.selectionEnd ?? at, 'end');
    if (c.startsWith('${r')) field('random').checked = true; else if (c.startsWith('${')) field('enumerate').checked = true;
    f.focus();
    void preview();
  }));
  lists();
  ctx.call<Undo | null>('undoInfo').then(showUndo).catch(() => {});
  return { load };
}
