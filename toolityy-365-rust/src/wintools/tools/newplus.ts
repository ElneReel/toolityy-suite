import { open } from '@tauri-apps/plugin-dialog';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { listen } from '@tauri-apps/api/event';
import { errText, esc, ToolCtx, wt } from '../api';

interface Template { name: string; title: string; dir: boolean }
interface List { folder: string; templates: Template[]; max: number; error: string | null }

const CHECKS: [string, string, boolean][] = [
  ['hideExtension', 'Cacher l’extension dans le menu', true],
  ['hideDigits', 'Retirer les numéros au début du nom (ils servent à choisir l’ordre)', true],
  ['variables', 'Remplacer les codes du nom : $YYYY, $MM, $DD, $hh, $mm, %USERNAME%, $PARENT_FOLDER_NAME', false],
  ['hideWindowsNew', 'Cacher le menu « Nouveau » de Windows', false]
];

export async function options(host: HTMLElement, ctx: ToolCtx) {
  host.innerHTML = `
    <p class="t-muted" style="margin:0 0 10px;">Clic droit dans un dossier ou sur le bureau, puis « Nouveau depuis un modèle ». Un modèle est un fichier ou un dossier que vous rangez dans le dossier des modèles.</p>
    <div class="t-row" style="gap:8px;flex-wrap:wrap;"><button type="button" class="t-btn" data-open>Ouvrir le dossier des modèles</button><button type="button" class="t-btn" data-add>Ajouter un fichier…</button><button type="button" class="t-btn" data-adddir>Ajouter un dossier…</button></div>
    <div data-list style="margin:10px 0;"></div>
    <div class="t-row" style="flex-wrap:wrap;"><span class="t-muted" data-folder style="word-break:break-all;"></span><button type="button" class="t-btn t-btn-sm" data-change>Changer de dossier…</button><button type="button" class="t-btn t-btn-sm" data-default>Dossier de départ</button></div>
    ${CHECKS.map(([k, l, d]) => `<label class="t-row" style="margin-top:8px;"><input type="checkbox" data-opt="${k}" ${(ctx.opts[k] ?? d) ? 'checked' : ''} /> ${esc(l)}</label>`).join('')}`;
  const $ = <T extends HTMLElement>(s: string) => host.querySelector(s) as T;
  const safely = (f: () => Promise<unknown>) => () => void f().catch((e) => ctx.toast(errText(e)));
  async function paint() {
    const l = await ctx.call<List>('list');
    $('[data-folder]').textContent = l.folder;
    $('[data-default]').hidden = !ctx.opts.folder;
    $('[data-list]').innerHTML = (l.templates.map((t) => `<div>${t.dir ? '📁' : '📄'} ${esc(t.title)}</div>`).join('') || '<p class="t-muted">Aucun modèle.</p>')
      + (l.templates.length > l.max ? `<p class="t-muted">Windows affiche les ${l.max} premiers dans le menu ; les autres sont dans « Tous les modèles… ».</p>` : '');
  }
  const add = (directory: boolean) => safely(async () => {
    const r = await open({ directory, multiple: true });
    if (r) { await ctx.call('add', { paths: Array.isArray(r) ? r : [r] }); await paint(); }
  });
  $('[data-open]').addEventListener('click', safely(() => ctx.call('folder')));
  $('[data-add]').addEventListener('click', add(false));
  $('[data-adddir]').addEventListener('click', add(true));
  $('[data-change]').addEventListener('click', safely(async () => { const d = await open({ directory: true }); if (typeof d === 'string') { await ctx.setOpts({ folder: d }); await paint(); } }));
  $('[data-default]').addEventListener('click', safely(async () => { await ctx.setOpts({ folder: '' }); await paint(); }));
  host.querySelectorAll<HTMLInputElement>('[data-opt]').forEach((c) => c.addEventListener('change', safely(async () => { await ctx.setOpts({ [c.dataset.opt!]: c.checked }); await paint(); })));
  await paint();
}

/** Opened by "Tous les modèles…", or when a click in the menu failed. */
export async function panel(host: HTMLElement, ctx: ToolCtx) {
  let dir = '';
  async function show() {
    dir = (await wt.takeSelection(ctx.id))?.files[0] || dir;
    const l = await ctx.call<List>('list');
    host.innerHTML = `<h2 style="margin:0 0 6px;">Nouveau depuis un modèle</h2><p class="t-muted" style="word-break:break-all;">Dans ${esc(dir)}</p>${l.error ? `<p role="alert" style="color:#dc2626;">${esc(l.error)}</p>` : ''}
      <div style="display:grid;gap:6px;">${l.templates.map((t, i) => `<button type="button" class="t-btn" data-i="${i}" style="text-align:left;">${t.dir ? '📁' : '📄'} ${esc(t.title)}</button>`).join('') || '<p>Aucun modèle.</p>'}</div>`;
    host.querySelectorAll<HTMLButtonElement>('[data-i]').forEach((b) => b.addEventListener('click', async () => {
      b.disabled = true;
      try { await ctx.call('create', { name: l.templates[Number(b.dataset.i)].name, dir }); await getCurrentWindow().destroy(); } catch (e) { b.disabled = false; ctx.toast(errText(e)); }
    }));
    host.querySelector<HTMLButtonElement>('[data-i]')?.focus();
  }
  await listen('wt-selection', () => void show());
  await show();
}
