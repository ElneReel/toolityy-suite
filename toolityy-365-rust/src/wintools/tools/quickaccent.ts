/** Quick Accent: which letters give which accents, and how. */
import { errText, esc, ToolCtx } from '../api';

export const NAMES: Record<string, string> = {
  BE: 'Biélorusse (latin)', BE_CYRL: 'Biélorusse (cyrillique)', BG: 'Bulgare', CA: 'Catalan', CRH: 'Tatar de Crimée', CY: 'Gallois', CZ: 'Tchèque', DE: 'Allemand', DK: 'Danois', EL: 'Grec', EPO: 'Espéranto', EST: 'Estonien', FI: 'Finnois', FR: 'Français',
  GA: 'Irlandais', GD: 'Gaélique écossais', HE: 'Hébreu', HR: 'Croate', HU: 'Hongrois', IS: 'Islandais', IT: 'Italien', KU: 'Kurde', LT: 'Lituanien', MI: 'Maori', MK: 'Macédonien', MT: 'Maltais', NL: 'Néerlandais', NO: 'Norvégien', PI: 'Pinyin (chinois)', PJT: 'Proto-japonais',
  PL: 'Polonais', PT: 'Portugais', RO: 'Roumain', SK: 'Slovaque', SL: 'Slovène', SP: 'Espagnol', SR: 'Serbe (latin)', SR_CYRL: 'Serbe (cyrillique)', SV: 'Suédois', TK: 'Turc', VI: 'Vietnamien',
  CUR: 'Monnaies', GRC: 'Grec ancien', IPA: 'Alphabet phonétique', PIE: 'Proto-indo-européen', ROM: 'Romanisation', SPECIAL: 'Symboles'
};
const POS: [string, string][] = [['top', 'En haut'], ['top-left', 'En haut à gauche'], ['top-right', 'En haut à droite'], ['center', 'Au centre'], ['left', 'À gauche'], ['right', 'À droite'], ['bottom', 'En bas'], ['bottom-left', 'En bas à gauche'], ['bottom-right', 'En bas à droite']];
const MODES: [string, string][] = [['both', 'La lettre + Espace ou une flèche'], ['space', 'La lettre + Espace'], ['arrows', 'La lettre + une flèche'], ['hold', 'Garder la lettre enfoncée']];

export async function options(host: HTMLElement, ctx: ToolCtx) {
  const o = ctx.opts;
  const langs: string[] = Array.isArray(o.langs) && o.langs.length ? [...o.langs] : ['FR'];
  const all = await ctx.call<{ id: string; symbols: boolean }[]>('languages');
  const name = (id: string) => NAMES[id] || id;
  all.sort((a, b) => Number(a.symbols) - Number(b.symbols) || name(a.id).localeCompare(name(b.id), 'fr'));
  const choices = (l: [string, string][], v: string) => l.map(([k, n]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${n}</option>`).join('');
  const box = (k: string, on: boolean, t: string) => `<label class="t-row"><input type="checkbox" data-o="${k}" ${on ? 'checked' : ''} /> ${t}</label>`;
  const mode = o.mode || 'both';

  host.innerHTML = `<div style="display:grid;gap:12px;">
    <label class="t-row"><span style="min-width:130px;">Pour ouvrir</span><select class="t-select" data-o="mode">${choices(MODES, mode)}</select></label>
    <label class="t-row"><span style="min-width:130px;">Attente</span><input class="t-input" type="number" data-o="wait" min="100" max="3000" step="50" value="${Number(mode === 'hold' ? o.hold ?? 500 : o.delay ?? 300)}" style="width:100px;" /> <span class="t-muted">millisecondes</span></label>
    <label class="t-row"><span style="min-width:130px;">Emplacement</span><select class="t-select" data-o="position">${choices(POS, o.position || 'top')}</select></label>
    ${box('byUse', !!o.byUse, 'Les accents les plus utilisés en premier')}
    ${box('fromLeft', !!o.fromLeft, 'Toujours commencer par la gauche')}
    ${box('names', !!o.names, 'Afficher le nom du caractère (en anglais)')}
    ${box('games', !!o.games, 'Aussi dans les jeux en plein écran')}
    <details><summary>Langues : <span data-langs></span></summary><div style="columns:200px;margin-top:8px;">${all.map((l) => `<label class="t-row"><input type="checkbox" data-lang="${esc(l.id)}" ${langs.includes(l.id) ? 'checked' : ''} /> ${esc(name(l.id))}</label>`).join('')}</div></details>
    <div data-preview class="t-muted" style="line-height:1.8;overflow-wrap:anywhere;"></div>
    <label>Ne pas utiliser dans ces programmes (un par ligne)<textarea class="t-input" data-o="excluded" rows="3" placeholder="notepad.exe">${esc(o.excluded || '')}</textarea></label>
    ${o.byUse ? '<div><button type="button" class="t-btn t-btn-sm" data-forget>Oublier les accents utilisés</button></div>' : ''}
  </div>`;

  const set = (p: Record<string, unknown>) => ctx.setOpts(p).catch((e) => ctx.toast(errText(e)));
  async function preview() {
    (host.querySelector('[data-langs]') as HTMLElement).textContent = langs.map(name).join(', ');
    const l = await ctx.call<[string, string[]][]>('preview', { langs });
    (host.querySelector('[data-preview]') as HTMLElement).innerHTML = l.map(([k, c]) => `<strong>${esc(k)}</strong> ${c.map(esc).join(' ')}`).join(' &nbsp; ');
  }
  host.querySelectorAll<HTMLInputElement>('[data-lang]').forEach((c) => c.addEventListener('change', () => {
    const id = c.dataset.lang!;
    if (c.checked) langs.push(id); else langs.splice(langs.indexOf(id), 1);
    if (!langs.length) { langs.push(id); c.checked = true; return; }
    void set({ langs: [...langs] });
    void preview();
  }));
  host.querySelectorAll<HTMLInputElement>('[data-o]').forEach((c) => c.addEventListener('change', async () => {
    const k = c.dataset.o!;
    if (k === 'wait') {
      const n = Math.min(3000, Math.max(100, Math.round(Number(c.value)) || 300));
      c.value = String(n);
      await set({ [mode === 'hold' ? 'hold' : 'delay']: n });
      return;
    }
    await set({ [k]: c.type === 'checkbox' ? c.checked : c.value });
    if (k === 'mode' || k === 'byUse') await options(host, ctx);
  }));
  host.querySelector('[data-forget]')?.addEventListener('click', async () => {
    if (!(await window.confirm('Oublier les accents utilisés ?'))) return;
    await ctx.call('forget').then(() => ctx.toast('C’est oublié.'), (e) => ctx.toast(errText(e)));
  });
  await preview();
}
