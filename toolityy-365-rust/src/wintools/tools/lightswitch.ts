import { errText, esc, ToolCtx, wt } from '../api';
import { clock, fields } from '../fields';

interface State { system: boolean; apps: boolean; sun: { rise: number; set: number } | { always: 'day' | 'night' } | null }

export async function options(host: HTMLElement, ctx: ToolCtx) {
  const profiles = await wt.call<string[]>('powerdisplay', 'profiles').catch(() => [] as string[]);
  // A profile deleted since then stays visible, so that it can be changed.
  const choices = (key: string): [string, string][] => ['', ...new Set([...profiles, ctx.opts[key] || ''])].filter((p, i) => !i || p).map((p) => [p, p || 'Aucun']);
  host.innerHTML = `<div class="t-row" style="margin-bottom:12px;"><button type="button" class="t-btn t-btn-sm" data-to="light">Passer en clair</button><button type="button" class="t-btn t-btn-sm" data-to="dark">Passer en sombre</button><span class="t-muted" id="lsNow" role="status"></span></div>`;
  const now = host.querySelector('#lsNow') as HTMLElement;
  const word = (light: boolean) => (light ? 'clair' : 'sombre');
  const sun = document.createElement('p');
  sun.className = 't-muted';
  sun.style.margin = '10px 0 0';
  async function refresh() {
    try {
      const s = await ctx.call<State>('state');
      now.textContent = s.system === s.apps ? `Windows est en ${word(s.apps)}.` : `Barre des tâches en ${word(s.system)}, applications en ${word(s.apps)}.`;
      sun.hidden = ctx.opts.mode !== 'sun';
      sun.innerHTML = !s.sun ? 'Indiquez votre latitude et votre longitude : une carte en ligne les donne quand on clique sur votre ville. Elles restent sur votre ordinateur.'
        : 'always' in s.sun ? `Aujourd’hui : ${s.sun.always === 'day' ? 'le soleil ne se couche pas' : 'le soleil ne se lève pas'}.`
          : `Aujourd’hui : lever à <strong>${esc(clock(s.sun.rise))}</strong>, coucher à <strong>${esc(clock(s.sun.set))}</strong>.`;
    } catch (e) { ctx.toast(errText(e)); }
  }
  host.querySelectorAll<HTMLElement>('[data-to]').forEach((b) => b.addEventListener('click', async () => {
    try { await ctx.call('set', { light: b.dataset.to === 'light' }); } catch (e) { ctx.toast(errText(e)); }
    await refresh();
  }));
  const mode = (m: string) => (get: (k: string) => any) => get('mode') === m;
  fields(host, ctx, [
    { key: 'mode', label: 'Changer tout seul', type: 'select', def: 'off', choices: [['off', 'Non, seulement à la demande'], ['hours', 'À heures fixes'], ['sun', 'Avec le soleil'], ['night', 'Avec l’éclairage nocturne de Windows']], hint: 'Si vous changez à la main, votre choix reste jusqu’au prochain changement prévu.' },
    { key: 'light', label: 'Clair à partir de', type: 'time', def: 480, show: mode('hours') },
    { key: 'dark', label: 'Sombre à partir de', type: 'time', def: 1200, show: mode('hours') },
    { key: 'lat', label: 'Latitude', type: 'number', def: '', min: -90, max: 90, step: 'any', unit: '° (sud : négatif)', show: mode('sun') },
    { key: 'lon', label: 'Longitude', type: 'number', def: '', min: -180, max: 180, step: 'any', unit: '° (ouest : négatif)', show: mode('sun') },
    { key: 'riseOffset', label: 'Décalage au lever', type: 'number', def: 0, min: -720, max: 720, unit: 'minutes', show: mode('sun') },
    { key: 'setOffset', label: 'Décalage au coucher', type: 'number', def: 0, min: -720, max: 720, unit: 'minutes', show: mode('sun') },
    { key: 'system', label: 'Changer la barre des tâches et le menu Démarrer', type: 'check', def: true },
    { key: 'apps', label: 'Changer les applications', type: 'check', def: true },
    ...(profiles.length || ctx.opts.lightProfile || ctx.opts.darkProfile ? [
      { key: 'lightProfile', label: 'Profil d’écran en clair', type: 'select' as const, def: '', choices: choices('lightProfile') },
      { key: 'darkProfile', label: 'Profil d’écran en sombre', type: 'select' as const, def: '', choices: choices('darkProfile') }
    ] : [])
  ], () => void refresh());
  host.append(sun);
  await refresh();
}
