import { errText, esc, ToolCtx } from '../api';
import { EXCLUDE, Field, form } from '../form';
import { Divider, dividers, drag, FULL, MAX_ZONES, merge, slide, split, Zone } from '../zones';

interface Layout { id: string; name: string; free: boolean; zones: Zone[]; spacing: number; radius: number; key: number | null }
interface Applied { layout: string; count: number; spacing: number; radius: number }
interface Monitor { key: string; name: string; width: number; height: number; scale: number; primary: boolean; applied: Applied }
interface State { monitors: Monitor[]; layouts: Layout[] }

const TEMPLATES: [string, string][] = [['none', 'Aucune zone'], ['columns', 'Colonnes'], ['rows', 'Lignes'], ['grid', 'Grille'], ['priority', 'Zone principale'], ['focus', 'Cascade']];

export const FIELDS: Field[] = [
  { title: 'Avec la souris' },
  { k: 'shift', label: 'Garder Maj enfoncé pour montrer les zones', type: 'check', def: true },
  { k: 'mouseSwitch', label: 'Le clic droit montre ou cache les zones pendant le déplacement', type: 'check', def: false },
  { k: 'middleMany', label: 'Le clic sur la molette choisit plusieurs zones (Ctrl le fait toujours)', type: 'check', def: false, when: (o) => o.mouseSwitch },
  { k: 'wheel', label: 'La molette change de disposition pendant le déplacement', type: 'check', def: false },
  { k: 'allMonitors', label: 'Montrer les zones de tous les écrans', type: 'check', def: false },
  { k: 'span', label: 'Une seule disposition pour tous les écrans réunis', type: 'check', def: false },
  { k: 'rule', label: 'Quand des zones se chevauchent', type: 'select', def: 0, choices: [[0, 'La plus petite'], [1, 'La plus grande'], [2, 'Selon la position'], [3, 'Le centre le plus proche']] },
  { title: 'Avec le clavier' },
  { k: 'arrows', label: 'Win + flèches déplace la fenêtre de zone en zone', type: 'check', def: false },
  { k: 'byPosition', label: 'Aller vers la zone de ce côté (sinon, dans l’ordre des numéros)', type: 'check', def: false, when: (o) => o.arrows },
  { k: 'across', label: 'Passer d’un écran à l’autre', type: 'check', def: false, when: (o) => o.arrows },
  { k: 'quick', label: 'Win + Ctrl + Alt + chiffre change de disposition', type: 'check', def: true },
  { k: 'flash', label: 'Montrer les zones après un changement', type: 'check', def: true },
  { k: 'label', label: 'Montrer le nom de la disposition après un changement', type: 'check', def: true },
  { title: 'Fenêtres' },
  { k: 'followScreen', label: 'Garder les fenêtres dans leur zone quand l’écran change', type: 'check', def: true },
  { k: 'followLayout', label: 'Replacer les fenêtres quand la disposition change', type: 'check', def: false },
  { k: 'lastZone', label: 'Ouvrir chaque application dans sa dernière zone', type: 'check', def: false },
  { k: 'activeMonitor', label: 'Ouvrir les fenêtres sur l’écran où est la souris', type: 'check', def: false },
  { k: 'restoreSize', label: 'Rendre sa taille à une fenêtre qui quitte sa zone', type: 'check', def: false },
  { k: 'clear', label: 'Rendre la fenêtre déplacée transparente', type: 'check', def: false },
  { k: 'square', label: 'Coins carrés dans les zones (Windows 11)', type: 'check', def: false },
  { k: 'popups', label: 'Ranger aussi les petites fenêtres sans titre', type: 'check', def: false },
  { k: 'children', label: 'Ranger aussi les fenêtres ouvertes par une autre', type: 'check', def: false },
  { title: 'Aspect' },
  { k: 'numbers', label: 'Montrer le numéro des zones', type: 'check', def: true },
  { k: 'opacity', label: 'Opacité', type: 'num', def: 50, min: 0, max: 100, unit: '%' },
  { k: 'systemColors', label: 'Utiliser les couleurs de Windows', type: 'check', def: true },
  { k: 'colorOn', label: 'Zone choisie', type: 'color', def: '#008CFF', when: (o) => !o.systemColors },
  { k: 'colorOff', label: 'Autres zones', type: 'color', def: '#AACDFF', when: (o) => !o.systemColors },
  { k: 'colorBorder', label: 'Bord', type: 'color', def: '#FFFFFF', when: (o) => !o.systemColors },
  { k: 'colorText', label: 'Numéro', type: 'color', def: '#000000', when: (o) => !o.systemColors },
  EXCLUDE
];

export function options(host: HTMLElement, ctx: ToolCtx) {
  host.innerHTML = `<div class="t-row" style="margin-bottom:12px;"><button type="button" class="t-btn t-btn-primary" data-edit>Modifier les zones</button>
    <button type="button" class="t-btn" data-forget>Oublier les zones des applications</button></div><div data-form></div>`;
  const run = async (method: string, done = '') => { try { await ctx.call(method); if (done) ctx.toast(done); } catch (e) { ctx.toast(errText(e)); } };
  host.querySelector('[data-edit]')!.addEventListener('click', () => void run('open'));
  host.querySelector('[data-forget]')!.addEventListener('click', () => void run('forget', 'C’est oublié.'));
  form(host.querySelector('[data-form]') as HTMLElement, ctx, FIELDS);
}

const pct = (v: number) => `${v / 100}%`;
const boxStyle = (z: Zone) => `left:${pct(z[0])};top:${pct(z[1])};width:${pct(z[2] - z[0])};height:${pct(z[3] - z[1])};`;

const mini = (zones: Zone[], ratio: number) => `<span aria-hidden="true" style="position:relative;display:block;width:100%;aspect-ratio:${ratio};background:var(--t-surface-2);border:1px solid var(--t-border);border-radius:4px;overflow:hidden;">${zones.map((z) =>
  `<span style="position:absolute;box-sizing:border-box;${boxStyle(z)}background:color-mix(in srgb,var(--t-accent) 30%,transparent);border:1px solid var(--t-accent);"></span>`).join('')}</span>`;

export async function panel(host: HTMLElement, ctx: ToolCtx) {
  let state = await ctx.call<State>('state');
  let monitor = (state.monitors.find((m) => m.primary) || state.monitors[0])?.key || '';
  const mon = () => state.monitors.find((m) => m.key === monitor) || state.monitors[0];
  const size = () => ({ width: mon().width, height: mon().height });
  const template = (kind: string, count: number) => ctx.call<Zone[]>('template', { kind, count, ...size() });
  const guard = async (f: () => Promise<void>) => { try { await f(); } catch (e) { ctx.toast(errText(e)); } };

  async function list(focus = '') {
    if (!mon()) { host.innerHTML = '<div class="t-card"><p class="t-muted" style="margin:0;">Aucun écran trouvé.</p></div>'; return; }
    const m = mon(), a = m.applied, ratio = m.width / m.height, own = state.layouts.some((l) => l.id === a.layout);
    const shapes = await Promise.all(TEMPLATES.map(([k]) => template(k, a.count)));
    const card = (id: string, name: string, zones: Zone[], more = '') => `<div class="t-card" style="padding:8px;${id === a.layout ? 'outline:2px solid var(--t-accent);' : ''}">
      <button type="button" data-use="${esc(id)}" aria-pressed="${id === a.layout}" style="all:unset;cursor:pointer;display:block;width:100%;">${mini(zones, ratio)}<span style="display:block;margin-top:6px;overflow-wrap:anywhere;">${esc(name)}</span></button>${more}</div>`;
    const grid = 'display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px;';
    host.innerHTML = `
      ${state.monitors.length > 1 ? `<div class="t-row" role="group" aria-label="Écran" style="margin-bottom:12px;">${state.monitors.map((x) => `<button type="button" class="t-btn ${x.key === monitor ? 't-btn-primary' : ''}" data-mon="${esc(x.key)}" aria-pressed="${x.key === monitor}">${esc(x.name)} <span style="opacity:.75;">${x.width} × ${x.height}</span></button>`).join('')}</div>` : ''}
      <h3 style="margin:0 0 8px;">Modèles</h3>
      <div style="${grid}">${TEMPLATES.map(([k, n], i) => card(k, n, shapes[i])).join('')}</div>
      <div class="t-row" style="margin:12px 0;">
        ${own || a.layout === 'none' ? '' : `
        <label class="t-row">Zones <input class="t-input" type="number" data-num="count" min="1" max="${MAX_ZONES}" value="${a.count}" style="width:76px;" /></label>
        ${a.layout === 'focus' ? '' : `<label class="t-row">Espace <input class="t-input" type="number" data-num="spacing" min="0" max="200" value="${a.spacing}" style="width:76px;" /></label>`}
        <label class="t-row">Distance pour choisir deux zones <input class="t-input" type="number" data-num="radius" min="0" max="200" value="${a.radius}" style="width:76px;" /></label>
        <button type="button" class="t-btn t-btn-sm" data-custom>Personnaliser</button>`}
        ${state.monitors.length > 1 ? '<button type="button" class="t-btn t-btn-sm" data-all>Utiliser sur tous les écrans</button>' : ''}
      </div>
      <div class="t-between" style="margin:18px 0 8px;"><h3 style="margin:0;">Mes dispositions</h3>
        <span class="t-row"><button type="button" class="t-btn t-btn-sm" data-new="grid">Nouvelle grille</button><button type="button" class="t-btn t-btn-sm" data-new="free">Nouvelles zones libres</button></span></div>
      ${state.layouts.length ? `<div style="${grid}">${state.layouts.map((l) => card(l.id, l.name, l.zones, `
        ${l.key === null ? '' : `<span class="t-muted" style="display:block;font-size:.78rem;">Win + Ctrl + Alt + ${l.key}</span>`}
        <span class="t-row" style="margin-top:6px;"><button type="button" class="t-btn t-btn-sm" data-edit="${esc(l.id)}">Modifier</button><button type="button" class="t-btn t-btn-sm" data-copy="${esc(l.id)}">Copier</button><button type="button" class="t-btn t-btn-sm t-btn-danger" data-del="${esc(l.id)}">Supprimer</button></span>`)).join('')}</div>`
        : '<p class="t-muted" style="margin:0;">Aucune pour le moment.</p>'}`;

    const on = (sel: string, f: (el: HTMLElement) => Promise<void>) => host.querySelectorAll<HTMLElement>(sel).forEach((b) => b.addEventListener('click', () => void guard(() => f(b))));
    const apply = async (patch: Partial<Applied>, everywhere = false) => {
      state = await ctx.call<State>('apply', { monitor, everywhere, applied: { ...a, ...patch } });
    };
    on('[data-mon]', async (b) => { monitor = b.dataset.mon!; await list(`[data-mon="${CSS.escape(monitor)}"]`); });
    on('[data-use]', async (b) => { await apply({ layout: b.dataset.use! }); await list(`[data-use="${CSS.escape(b.dataset.use!)}"]`); });
    on('[data-all]', async () => { await apply({}, true); ctx.toast('Tous les écrans utilisent cette disposition.'); await list('[data-all]'); });
    on('[data-custom]', async () => edit({ id: '', name: `${TEMPLATES.find((t) => t[0] === a.layout)![1]} ${a.count}`, free: a.layout === 'focus', zones: await template(a.layout, a.count), spacing: a.spacing, radius: a.radius, key: null }));
    on('[data-new]', async (b) => edit(b.dataset.new === 'free'
      ? { id: '', name: 'Mes zones', free: true, zones: [[1000, 1000, 6000, 7000]], spacing: 16, radius: 20, key: null }
      : { id: '', name: 'Ma grille', free: false, zones: [[0, 0, 5000, FULL], [5000, 0, FULL, FULL]], spacing: 16, radius: 20, key: null }));
    on('[data-edit]', async (b) => edit(state.layouts.find((l) => l.id === b.dataset.edit)!));
    on('[data-copy]', async (b) => { const l = state.layouts.find((x) => x.id === b.dataset.copy)!; state = await ctx.call<State>('saveLayout', { layout: { ...l, id: '', key: null, name: `${l.name} (copie)`.slice(0, 60) } }); await list(); });
    on('[data-del]', async (b) => {
      const l = state.layouts.find((x) => x.id === b.dataset.del)!;
      if (!(await window.confirm(`Supprimer « ${l.name} » ?`))) return;
      state = await ctx.call<State>('deleteLayout', { id: l.id });
      await list();
    });
    host.querySelectorAll<HTMLInputElement>('[data-num]').forEach((i) => i.addEventListener('change', () => void guard(async () => {
      const n = Math.round(Number(i.value));
      const v = Math.min(Number(i.max), Math.max(Number(i.min), Number.isFinite(n) ? n : 0));
      await apply({ [i.dataset.num!]: v });
      await list(`[data-num="${i.dataset.num}"]`);
    })));
    if (focus) host.querySelector<HTMLElement>(focus)?.focus();
  }

  function edit(from: Layout) {
    const l: Layout = structuredClone(from);
    let picked: number[] = [0];
    const m = mon(), ratio = m.width / m.height;
    host.innerHTML = `
      <div class="t-row" style="margin-bottom:10px;">
        <label class="t-row">Nom <input class="t-input" id="zName" maxlength="60" value="${esc(l.name)}" style="width:200px;" /></label>
        <label class="t-row">Raccourci <select class="t-select" id="zKey" style="width:auto;"><option value="">Aucun</option>${[...Array(10).keys()].map((k) => `<option value="${k}" ${l.key === k ? 'selected' : ''}>Win + Ctrl + Alt + ${k}</option>`).join('')}</select></label>
        ${l.free ? '' : `<label class="t-row">Espace <input class="t-input" id="zSpace" type="number" min="0" max="200" value="${l.spacing}" style="width:76px;" /></label>`}
        <label class="t-row">Distance pour choisir deux zones <input class="t-input" id="zRadius" type="number" min="0" max="200" value="${l.radius}" style="width:76px;" /></label>
      </div>
      <div class="t-row" id="zTools" style="margin-bottom:10px;"></div>
      <div id="zStage" style="position:relative;width:min(100%,calc((100vh - 230px) * ${ratio}));min-width:280px;aspect-ratio:${ratio};background:var(--t-surface-2);border:1px solid var(--t-border);user-select:none;touch-action:none;margin:0 auto;"></div>
      <div class="t-row" style="margin-top:12px;justify-content:flex-end;"><button type="button" class="t-btn" id="zCancel">Annuler</button><button type="button" class="t-btn t-btn-primary" id="zSave">Enregistrer</button></div>`;
    const $ = <T extends HTMLElement>(id: string) => host.querySelector<T>(`#${id}`)!;
    const stage = $('zStage'), tools = $('zTools');
    let lines: Divider[] = [];
    const px = (v: number, side: number) => Math.round((v * side) / FULL);

    /** Buttons and numbers of the chosen zone. */
    function paintTools() {
      const z = l.zones[picked[0]];
      const num = (k: number, t: string, v: number, max: number) => `<label class="t-row">${t} <input class="t-input" type="number" data-z="${k}" min="0" max="${max}" value="${v}" style="width:84px;" /></label>`;
      tools.innerHTML = l.free
        ? `<button type="button" class="t-btn t-btn-sm" data-do="add">Ajouter une zone</button><button type="button" class="t-btn t-btn-sm t-btn-danger" data-do="del" ${z && l.zones.length > 1 ? '' : 'disabled'}>Supprimer la zone</button>${z ? num(0, 'Gauche', px(z[0], m.width), m.width) + num(1, 'Haut', px(z[1], m.height), m.height) + num(2, 'Largeur', px(z[2] - z[0], m.width), m.width) + num(3, 'Hauteur', px(z[3] - z[1], m.height), m.height) : ''}`
        : `<button type="button" class="t-btn t-btn-sm" data-do="x">Couper en deux colonnes</button><button type="button" class="t-btn t-btn-sm" data-do="y">Couper en deux lignes</button><button type="button" class="t-btn t-btn-sm" data-do="merge" ${picked.length > 1 ? '' : 'disabled'}>Réunir</button><span class="t-muted">Ctrl + clic pour choisir plusieurs zones.</span>`;
    }

    function paint(focus = '') {
      lines = l.free ? [] : dividers(l.zones);
      stage.innerHTML = l.zones.map((z, i) => `<div role="button" tabindex="0" data-i="${i}" aria-pressed="${picked.includes(i)}" aria-label="Zone ${i + 1}" style="position:absolute;box-sizing:border-box;${boxStyle(z)}display:flex;align-items:center;justify-content:center;font-size:1.6rem;font-weight:700;cursor:${l.free ? 'move' : 'pointer'};color:var(--t-text);background:color-mix(in srgb,var(--t-accent) ${picked.includes(i) ? 55 : 22}%,transparent);border:1px solid var(--t-accent);">${i + 1}${l.free && picked[0] === i
        ? ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].map((e) => `<span data-edge="${e}" style="position:absolute;width:12px;height:12px;background:var(--t-accent);cursor:${e}-resize;left:${e.includes('w') ? '0' : e.includes('e') ? 'calc(100% - 12px)' : 'calc(50% - 6px)'};top:${e.includes('n') ? '0' : e.includes('s') ? 'calc(100% - 12px)' : 'calc(50% - 6px)'};"></span>`).join('') : ''}</div>`).join('')
        + lines.map((d, i) => `<div role="separator" tabindex="0" data-line="${i}" aria-orientation="${d.axis === 'x' ? 'vertical' : 'horizontal'}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(d.at / 100)}" aria-label="Séparation" style="position:absolute;border-radius:4px;background:var(--t-accent);${d.axis === 'x'
          ? `cursor:col-resize;width:8px;left:calc(${pct(d.at)} - 4px);top:${pct(d.from)};height:${pct(d.to - d.from)};` : `cursor:row-resize;height:8px;top:calc(${pct(d.at)} - 4px);left:${pct(d.from)};width:${pct(d.to - d.from)};`}"></div>`).join('');
      paintTools();
      if (focus) stage.querySelector<HTMLElement>(focus)?.focus();
    }

    function pick(i: number, more: boolean) {
      if (!more || l.free) picked = [i];
      else if (!picked.includes(i)) picked.push(i);
      else if (picked.length > 1) picked = picked.filter((x) => x !== i);
    }

    stage.onpointerdown = (e) => {
      if (e.button) return;
      const t = e.target as HTMLElement, line = t.closest<HTMLElement>('[data-line]'), zone = t.closest<HTMLElement>('[data-i]');
      if (!line && !zone) return;
      e.preventDefault();
      const r = stage.getBoundingClientRect(), start = structuredClone(l.zones), d = line && lines[Number(line.dataset.line)], edge = t.dataset.edge || '';
      const i = Number(zone?.dataset.i);
      if (zone) { pick(i, e.ctrlKey || e.shiftKey); paint(`[data-i="${i}"]`); }
      if (!d && !l.free) return;
      const move = (ev: PointerEvent) => {
        const dx = ((ev.clientX - e.clientX) * FULL) / (r.width || 1), dy = ((ev.clientY - e.clientY) * FULL) / (r.height || 1);
        if (d) l.zones = slide(start, d, d.at + (d.axis === 'x' ? dx : dy));
        else l.zones[i] = drag(start[i], dx, dy, edge);
        paint();
      };
      const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    };

    stage.onkeydown = (e) => {
      const t = e.target as HTMLElement, dir = ({ ArrowLeft: [-100, 0], ArrowRight: [100, 0], ArrowUp: [0, -100], ArrowDown: [0, 100] } as Record<string, [number, number]>)[e.key];
      if (t.dataset.line !== undefined && dir) {
        const n = Number(t.dataset.line), d = lines[n], by = d.axis === 'x' ? dir[0] : dir[1];
        if (!by) return;
        e.preventDefault();
        l.zones = slide(l.zones, d, d.at + by, 0);
        return paint(`[data-line="${n}"]`);
      }
      if (t.dataset.i === undefined) return;
      const i = Number(t.dataset.i);
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(i, e.ctrlKey || e.shiftKey); paint(`[data-i="${i}"]`); }
      if (dir && l.free) { e.preventDefault(); picked = [i]; l.zones[i] = drag(l.zones[i], dir[0], dir[1], e.shiftKey ? (dir[0] ? 'e' : 's') : ''); paint(`[data-i="${i}"]`); }
      if (e.key === 'Delete' && l.free) { picked = [i]; act('del'); }
    };

    function act(what: string) {
      if (what === 'add') {
        if (l.zones.length >= MAX_ZONES) return ctx.toast(`${MAX_ZONES} zones au maximum.`);
        const k = (l.zones.length % 8) * 400;
        l.zones.push([1000 + k, 1000 + k, 5000 + k, 5000 + k]);
        picked = [l.zones.length - 1];
      } else if (what === 'del') {
        if (l.zones.length < 2) return;
        l.zones.splice(picked[0], 1);
        picked = [0];
      } else if (what === 'merge') {
        const at = Math.min(...picked);
        l.zones = merge(l.zones, picked);
        picked = [Math.min(at, l.zones.length - 1)];
      } else {
        const z = split(l.zones, picked[0], what as 'x' | 'y');
        if (!z) return ctx.toast('Cette zone est trop petite pour être coupée.');
        l.zones = z;
        picked = [picked[0]];
      }
      paint();
    }
    tools.onclick = (e) => { const b = (e.target as HTMLElement).closest<HTMLElement>('[data-do]'); if (b) act(b.dataset.do!); };
    tools.onchange = (e) => {
      const el = e.target as HTMLInputElement, k = Number(el.dataset.z), z = l.zones[picked[0]];
      if (el.dataset.z === undefined || !z) return;
      const v = (Number(el.value) * FULL) / (k % 2 ? m.height : m.width);
      if (Number.isFinite(v)) l.zones[picked[0]] = drag(z, [v - z[0], 0, v - (z[2] - z[0]), 0][k], [0, v - z[1], 0, v - (z[3] - z[1])][k], ['', '', 'e', 's'][k]);
      paint();
    };
    $('zCancel').onclick = () => void guard(() => list());
    $('zSave').onclick = () => void guard(async () => {
      const n = (id: string, def: number) => { const el = host.querySelector<HTMLInputElement>(`#${id}`); return el ? Math.min(200, Math.max(0, Math.round(Number(el.value)) || 0)) : def; };
      const key = $<HTMLSelectElement>('zKey').value;
      const fresh = !l.id, old = new Set(state.layouts.map((x) => x.id));
      state = await ctx.call<State>('saveLayout', { layout: { ...l, name: $<HTMLInputElement>('zName').value, key: key === '' ? null : Number(key), spacing: n('zSpace', l.spacing), radius: n('zRadius', l.radius) } });
      // A new layout is used at once on this screen.
      const made = fresh && state.layouts.find((x) => !old.has(x.id));
      if (made) state = await ctx.call<State>('apply', { monitor, everywhere: false, applied: { ...mon().applied, layout: made.id } });
      ctx.toast('Enregistré.');
      await list();
    });
    paint();
  }

  await list();
}
