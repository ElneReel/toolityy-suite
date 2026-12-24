import { listen } from '@tauri-apps/api/event';
import { errText, esc, ToolCtx } from '../api';
import { Field, fields, keyHelp, title } from '../fields';

interface Format { name: string; format: string; on: boolean; own: boolean }
interface Written { hex: string; name: string; texts: { name: string; text: string }[]; near: string[] }

const AFTER: [string, string][] = [['editor', 'Copier et ouvrir la fenêtre'], ['close', 'Copier seulement'], ['cancel', 'Annuler']];

export async function options(host: HTMLElement, ctx: ToolCtx) {
  let formats = await ctx.call<Format[]>('formats');
  const list = (): Field[] => [
    { key: 'activation', label: 'Le raccourci', type: 'select', def: 'pick', choices: [['pick', 'Choisit une couleur à l’écran'], ['editor', 'Ouvre la fenêtre des couleurs']] },
    { key: 'copy', label: 'Format copié', type: 'select', def: 'HEX', choices: formats.map((f) => [f.name, f.name]) },
    { key: 'left', label: 'Clic gauche', type: 'select', def: 'editor', choices: AFTER },
    { key: 'middle', label: 'Clic du milieu', type: 'select', def: 'close', choices: AFTER },
    { key: 'right', label: 'Clic droit', type: 'select', def: 'cancel', choices: AFTER },
    { key: 'showName', label: 'Montrer le nom de la couleur', type: 'check', def: false },
    { key: 'crosshair', label: 'Pointeur en croix', type: 'check', def: true },
    { key: 'limit', label: 'Couleurs gardées', type: 'number', def: 20, min: 1, max: 500 }
  ];

  async function paint() {
    host.innerHTML = '<p style="margin:0 0 10px;"><button type="button" class="t-btn t-btn-sm" id="cpOpen">Ouvrir la fenêtre des couleurs</button></p>';
    host.querySelector('#cpOpen')!.addEventListener('click', () => ctx.call('editor').catch((e) => ctx.toast(errText(e))));
    fields(host, ctx, list());
    title(host, 'Formats montrés dans la fenêtre');
    const box = document.createElement('div');
    box.innerHTML = `${formats.map((f, i) => `
      <div class="t-row" data-f="${i}" style="margin-bottom:5px;">
        <label class="t-row" style="min-width:120px;"><input type="checkbox" data-on ${f.on ? 'checked' : ''} /> ${esc(f.name)}</label>
        <input class="t-input" data-text value="${esc(f.format)}" aria-label="Format ${esc(f.name)}" maxlength="200" style="width:250px;" />
        <span class="t-muted" data-show></span>
        ${f.own ? '<button type="button" class="t-btn t-btn-sm" data-del>Supprimer</button>' : ''}
      </div>`).join('')}
      <form class="t-row" id="cpAdd" style="margin-top:8px;">
        <input class="t-input" name="name" placeholder="Nom" aria-label="Nom du nouveau format" maxlength="40" required style="width:120px;" />
        <input class="t-input" name="format" placeholder="couleur(%Re, %Gr, %Bl)" aria-label="Nouveau format" maxlength="200" required style="width:250px;" />
        <button class="t-btn t-btn-sm">Ajouter</button>
      </form>
      <p class="t-muted" style="margin:6px 0 0;">%Re %Gr %Bl : rouge, vert, bleu. %Hu : teinte. %Sl %Ll : saturation et clarté. %Rex : rouge en hexadécimal. %Na : nom.</p>`;
    host.append(box);

    const save = async (next: Format[]) => {
      try {
        await ctx.setOpts({ formats: next.map(({ name, format, on }) => ({ name, format, on })) });
        formats = await ctx.call<Format[]>('formats');
        return true;
      } catch (e) { ctx.toast(errText(e)); return false; }
    };
    box.querySelectorAll<HTMLElement>('[data-f]').forEach((row) => {
      const f = formats[Number(row.dataset.f)], text = row.querySelector('[data-text]') as HTMLInputElement;
      const show = () => ctx.call<string>('preview', { hex: '#FF4500', format: text.value }).then((t) => { row.querySelector('[data-show]')!.textContent = t; }).catch(() => {});
      void show();
      text.addEventListener('input', show);
      const change = () => save(formats.map((x) => (x.name === f.name ? { ...x, format: text.value.trim() || f.format, on: (row.querySelector('[data-on]') as HTMLInputElement).checked } : x)));
      text.addEventListener('change', change);
      row.querySelector('[data-on]')!.addEventListener('change', change);
      row.querySelector('[data-del]')?.addEventListener('click', async () => { if (await save(formats.filter((x) => x.name !== f.name))) void paint(); });
    });
    const form = box.querySelector('#cpAdd') as HTMLFormElement;
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const d = new FormData(form), name = String(d.get('name')).trim(), format = String(d.get('format')).trim();
      if (!name || !format) return;
      if (formats.some((f) => f.name.toLowerCase() === name.toLowerCase())) { ctx.toast('Ce nom est déjà pris.'); return; }
      if (await save([...formats, { name, format, on: true, own: true }])) void paint();
    });
    keyHelp(host, 'Touches pendant le choix', [['Molette', 'Loupe'], ['Flèches', 'Bouger d’un point'], ['Entrée', 'Choisir'], ['Échap', 'Annuler']]);
  }
  await paint();
}

export async function panel(host: HTMLElement, ctx: ToolCtx) {
  let history = await ctx.call<string[]>('history');
  let color = history[0] || '#FF4500';
  host.innerHTML = `
    <div class="t-card" style="margin-bottom:10px;">
      <div class="t-row" style="flex-wrap:nowrap;">
        <input type="color" id="cpColor" aria-label="Couleur" style="width:86px;height:64px;padding:3px;flex:none;" />
        <div style="flex:1;min-width:0;"><strong id="cpName"></strong><div class="t-row" style="margin-top:6px;"><input class="t-input" id="cpHex" aria-label="Code de la couleur" maxlength="7" style="width:105px;" /><button type="button" class="t-btn t-btn-primary t-btn-sm" id="cpPick">Prendre à l’écran</button></div></div>
      </div>
      <div class="t-row" id="cpNear" style="margin-top:10px;" aria-label="Couleurs proches"></div>
    </div>
    <div class="t-card" id="cpTexts" style="margin-bottom:10px;"></div>
    <div class="t-card"><div class="t-between"><strong>Dernières couleurs</strong><span class="t-row"><button type="button" class="t-btn t-btn-sm" id="cpAll">Tout copier</button><button type="button" class="t-btn t-btn-sm" id="cpClear">Tout effacer</button></span></div><div class="t-row" id="cpHistory" style="margin-top:10px;"></div></div>`;
  const $ = <T extends HTMLElement>(s: string) => host.querySelector(s) as T;
  const guard = <A extends unknown[]>(f: (...a: A) => Promise<unknown>) => (...a: A) => { f(...a).catch((e) => ctx.toast(errText(e))); };
  const copy = guard(async (text: string) => { await ctx.call('copy', { text }); ctx.toast(`Copié : ${text.split('\n').length > 1 ? 'toutes les couleurs' : text}`); });
  const swatch = (c: string, label: string) => `<button type="button" data-c="${esc(c)}" title="${esc(label)}" aria-label="${esc(label)}" style="width:34px;height:34px;border-radius:7px;border:1px solid rgba(128,128,128,.5);cursor:pointer;background:${esc(c)};"></button>`;

  function paintHistory() {
    $('#cpHistory').innerHTML = history.map((c) => `<span class="t-row" style="gap:0;">${swatch(c, c)}<button type="button" data-out="${esc(c)}" aria-label="Retirer ${esc(c)}" style="border:0;background:none;color:inherit;cursor:pointer;padding:0 4px;">×</button></span>`).join('') || '<span class="t-muted">Aucune couleur pour le moment.</span>';
    ($('#cpClear') as HTMLButtonElement).disabled = ($('#cpAll') as HTMLButtonElement).disabled = !history.length;
  }
  async function show(c: string) {
    const w = await ctx.call<Written>('write', { hex: c });
    color = w.hex;
    $<HTMLInputElement>('#cpColor').value = w.hex.toLowerCase();
    $<HTMLInputElement>('#cpHex').value = w.hex;
    $('#cpName').textContent = w.name;
    $('#cpNear').innerHTML = w.near.map((n) => swatch(n, `Couleur proche ${n}`)).join('');
    $('#cpTexts').innerHTML = w.texts.map((t) => `<div class="t-between" style="margin-bottom:5px;flex-wrap:nowrap;"><span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"><span class="t-muted" style="display:inline-block;width:74px;">${esc(t.name)}</span> ${esc(t.text)}</span><button type="button" class="t-btn t-btn-sm" data-copy="${esc(t.text)}" aria-label="Copier ${esc(t.name)}">Copier</button></div>`).join('') || '<span class="t-muted">Aucun format choisi dans les réglages.</span>';
  }
  const keep = guard(async (c: string) => { await show(c); history = await ctx.call<string[]>('add', { hex: color }); paintHistory(); });

  $('#cpPick').addEventListener('click', guard(() => ctx.call('pick')));
  $('#cpColor').addEventListener('input', guard(() => show($<HTMLInputElement>('#cpColor').value)));
  $('#cpColor').addEventListener('change', () => keep($<HTMLInputElement>('#cpColor').value));
  $('#cpHex').addEventListener('change', () => keep($<HTMLInputElement>('#cpHex').value));
  $('#cpAll').addEventListener('click', () => copy(history.join('\n')));
  const forget = guard(async (colors: string[]) => { history = await ctx.call<string[]>('forget', { colors }); paintHistory(); });
  $('#cpClear').addEventListener('click', guard(async () => { if (await window.confirm('Effacer toutes les couleurs gardées ?')) forget(history); }));
  host.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button');
    if (b?.dataset.copy) copy(b.dataset.copy);
    else if (b?.dataset.out) forget([b.dataset.out]);
    else if (b?.dataset.c) guard(show)(b.dataset.c);
  });
  const reload = guard(async (c?: string) => { history = await ctx.call<string[]>('history'); paintHistory(); await show(c || color); });
  await listen<string>('wt-color', (e) => reload(e.payload));
  await listen('wt-panel-shown', () => reload());
  paintHistory();
  await show(color);
}
