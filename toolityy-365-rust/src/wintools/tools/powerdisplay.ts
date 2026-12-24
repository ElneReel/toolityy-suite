import { listen } from '@tauri-apps/api/event';
import { errText, esc, ToolCtx } from '../api';

interface Level { what: 'brightness' | 'contrast' | 'volume'; value: number; max: number }
interface Display { id: string; name: string; internal: boolean; values: Level[]; input: number | null; inputs: { code: number; name: string }[]; problem: string }
interface List { blocked: boolean; screens: Display[] }

const NAMES = { brightness: 'Luminosité', contrast: 'Contraste', volume: 'Volume' };

export function options(host: HTMLElement, ctx: ToolCtx) {
  host.innerHTML = `<p style="margin:0 0 10px;"><button type="button" class="t-btn t-btn-sm">Ouvrir les réglages des écrans</button></p>
    <p class="t-muted" style="margin:0;">Pour un écran externe, « DDC/CI » doit être activé dans le menu de l’écran. Pour un portable, seule la luminosité se règle.</p>`;
  host.querySelector('button')!.addEventListener('click', () => ctx.call('panel').catch((e) => ctx.toast(errText(e))));
}

export async function panel(host: HTMLElement, ctx: ToolCtx) {
  host.innerHTML = `
    <div class="t-between" style="margin-bottom:10px;"><label class="t-row"><input type="checkbox" id="pdLink" ${ctx.opts.linked ? 'checked' : ''} /> Même luminosité partout</label><button type="button" class="t-btn t-btn-sm" id="pdAgain">Actualiser</button></div>
    <div id="pdList" aria-live="polite"></div>
    <div class="t-card" id="pdProfiles"></div>`;
  const box = host.querySelector('#pdList') as HTMLElement, foot = host.querySelector('#pdProfiles') as HTMLElement;
  const link = host.querySelector('#pdLink') as HTMLInputElement, again = host.querySelector('#pdAgain') as HTMLButtonElement;
  const fail = (e: unknown) => ctx.toast(errText(e));
  let screens: Display[] = [];

  // A screen is slow: only the last wanted value is sent, one question at a time.
  const wanted = new Map<string, () => Promise<unknown>>();
  let sending = false;
  async function send(key: string, f: () => Promise<unknown>) {
    wanted.set(key, f);
    if (sending) return;
    sending = true;
    for (let n = wanted.entries().next(); !n.done; n = wanted.entries().next()) {
      const [k, go] = n.value;
      wanted.delete(k);
      try { await go(); } catch (e) { fail(e); }
    }
    sending = false;
  }

  function paint(l: List) {
    screens = l.screens;
    link.closest('label')!.hidden = screens.filter((s) => s.values.some((v) => v.what === 'brightness')).length < 2;
    if (l.blocked) {
      box.innerHTML = `<div class="t-card" style="margin-bottom:10px;"><strong>La dernière recherche ne s’est pas terminée</strong><p class="t-muted">Le programme ou l’ordinateur s’est arrêté pendant qu’il interrogeait les écrans. Certains écrans bloquent l’ordinateur à ce moment-là. Enregistrez votre travail avant de réessayer.</p><button type="button" class="t-btn" id="pdAllow">Réessayer</button></div>`;
      box.querySelector('#pdAllow')!.addEventListener('click', () => load('allow'));
      return;
    }
    box.innerHTML = screens.map((s, i) => `
      <div class="t-card" data-i="${i}" style="margin-bottom:10px;"><strong>${esc(s.name)}</strong>
        ${s.problem ? `<p class="t-muted" style="margin:6px 0 0;">${esc(s.problem)}</p>` : ''}
        ${s.values.map((v) => `<div class="t-row" style="flex-wrap:nowrap;margin-top:8px;"><label for="pd-${i}-${v.what}" style="width:86px;">${NAMES[v.what]}</label><input type="range" id="pd-${i}-${v.what}" data-what="${v.what}" min="0" max="${v.max}" value="${v.value}" style="flex:1;min-width:0;" /><output for="pd-${i}-${v.what}" style="width:44px;text-align:right;">${Math.round(v.value * 100 / v.max)} %</output></div>`).join('')}
        ${s.inputs.length ? `<div class="t-row" style="margin-top:8px;"><label for="pd-${i}-input" style="width:86px;">Entrée</label><select class="t-select" id="pd-${i}-input" data-input>${s.input === null ? '<option value="">Inconnue</option>' : ''}${s.inputs.map((n) => `<option value="${n.code}" ${n.code === s.input ? 'selected' : ''}>${esc(n.name)}</option>`).join('')}</select></div>` : ''}
      </div>`).join('') || '<div class="t-card" style="margin-bottom:10px;">Aucun écran trouvé.</div>';
  }

  async function load(method = 'list') {
    again.disabled = true;
    if (!screens.length) box.innerHTML = '<p class="t-muted">Recherche des écrans…</p>';
    try { paint(await ctx.call<List>(method)); } catch (e) { fail(e); }
    again.disabled = false;
  }

  function move(el: HTMLInputElement, value: number) {
    const s = screens[Number(el.closest<HTMLElement>('[data-i]')!.dataset.i)], what = el.dataset.what!, max = Number(el.max);
    el.value = String(value);
    (el.nextElementSibling as HTMLElement).textContent = `${Math.round(value * 100 / max)} %`;
    void send(`${s.id}/${what}`, () => ctx.call('set', { id: s.id, what, value }));
  }
  box.addEventListener('input', (e) => {
    const el = e.target as HTMLInputElement;
    if (!el.dataset.what) return;
    move(el, Number(el.value));
    if (link.checked && el.dataset.what === 'brightness') {
      const part = Number(el.value) / Number(el.max);
      box.querySelectorAll<HTMLInputElement>('[data-what="brightness"]').forEach((o) => { if (o !== el) move(o, Math.round(part * Number(o.max))); });
    }
  });
  box.addEventListener('change', async (e) => {
    const el = e.target as HTMLSelectElement;
    if (el.dataset.input === undefined) return;
    const s = screens[Number(el.closest<HTMLElement>('[data-i]')!.dataset.i)], code = Number(el.value);
    const name = s.inputs.find((n) => n.code === code)?.name;
    if (!name) return;
    try {
      if (await window.confirm(`Passer « ${s.name} » sur ${name} ? L’écran peut devenir noir : il faudra alors ses boutons pour revenir.`)) {
        await ctx.call('set', { id: s.id, what: 'input', value: code });
        s.input = code;
      }
    } catch (err) { fail(err); }
    el.value = String(s.input ?? '');
  });

  function paintProfiles(names: string[]) {
    foot.innerHTML = `<strong>Profils</strong>
      ${names.length ? names.map((n) => `<div class="t-between" style="margin-top:8px;"><span>${esc(n)}</span><span class="t-row"><button type="button" class="t-btn t-btn-sm" data-use="${esc(n)}">Appliquer</button><button type="button" class="t-btn t-btn-sm" data-del="${esc(n)}" aria-label="Supprimer ${esc(n)}">Supprimer</button></span></div>`).join('') : '<p class="t-muted" style="margin:6px 0 0;">Gardez les réglages actuels sous un nom, pour les retrouver d’un clic.</p>'}
      <form class="t-row" style="margin-top:10px;"><input class="t-input" name="name" maxlength="60" required placeholder="Nom du profil" aria-label="Nom du profil" style="flex:1;" /><button class="t-btn t-btn-sm">Enregistrer</button></form>`;
    const form = foot.querySelector('form')!;
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = String(new FormData(form).get('name')).trim();
      if (!name) return;
      try {
        if (names.includes(name) && !(await window.confirm(`Remplacer le profil « ${name} » ?`))) return;
        paintProfiles(await ctx.call<string[]>('saveProfile', { name }));
      } catch (err) { fail(err); }
    });
  }
  foot.addEventListener('click', async (e) => {
    const { use, del } = (e.target as HTMLElement).dataset;
    try {
      if (use) { await ctx.call('applyProfile', { name: use }); await load(); }
      if (del && await window.confirm(`Supprimer le profil « ${del} » ?`)) paintProfiles(await ctx.call<string[]>('deleteProfile', { name: del }));
    } catch (err) { fail(err); }
  });

  link.addEventListener('change', () => ctx.setOpts({ linked: link.checked }).catch(fail));
  again.addEventListener('click', () => load());
  await listen('wt-panel-shown', () => load());
  paintProfiles(await ctx.call<string[]>('profiles'));
  await load();
}
