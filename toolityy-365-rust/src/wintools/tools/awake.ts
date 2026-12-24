import { errText, esc, ToolCtx } from '../api';

interface Status { on: boolean; until: number | null; process: boolean }
interface Program { pid: number; start: string; name: string; title: string }

const pad = (n: number) => String(n).padStart(2, '0');
/** Value of a datetime-local field, in local time. */
export const localInput = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export function statusText(s: Status | null): string {
  if (!s?.on) return 'Le PC peut se mettre en veille.';
  if (s.until) return `Le PC reste éveillé jusqu’au ${new Date(s.until).toLocaleString('fr', { dateStyle: 'long', timeStyle: 'short' })}.`;
  return s.process ? 'Le PC reste éveillé tant que le programme choisi est ouvert.' : 'Le PC reste éveillé.';
}

export async function options(host: HTMLElement, ctx: ToolCtx) {
  const o = ctx.opts;
  const minutes = Number(o.minutes) || 60;
  host.innerHTML = `
    <p data-status role="status" style="margin:0 0 10px;"></p>
    <div class="t-row" style="gap:10px;flex-wrap:wrap;">
      <label>Durée <select class="t-select" data-mode style="width:auto;">
        <option value="always">Sans limite</option><option value="timed">Pendant un temps</option>
        <option value="until">Jusqu’à une date</option><option value="process">Tant qu’un programme est ouvert</option>
      </select></label>
      <span data-for="timed"><label>Heures <input class="t-input" type="number" min="0" max="720" data-h value="${Math.floor(minutes / 60)}" style="width:80px;" /></label>
        <label>Minutes <input class="t-input" type="number" min="0" max="59" data-m value="${minutes % 60}" style="width:80px;" /></label></span>
      <label data-for="until">Date <input class="t-input" type="datetime-local" data-until value="${localInput(Number(o.until) > Date.now() ? Number(o.until) : Date.now() + 3600_000)}" style="width:auto;" /></label>
      <label data-for="process">Programme <select class="t-select" data-pid style="width:auto;max-width:320px;"></select></label>
    </div>
    <label class="t-row" style="margin-top:10px;"><input type="checkbox" data-display ${o.display ? 'checked' : ''} /> Garder aussi l’écran allumé</label>
    <label class="t-row" data-locked-row style="margin-top:6px;"><input type="checkbox" data-locked ${o.displayOffLocked === false ? '' : 'checked'} /> L’écran peut s’éteindre quand la session est verrouillée</label>
    <button type="button" class="t-btn t-btn-primary" data-go style="margin-top:12px;">Appliquer</button>`;
  const $ = <T extends HTMLElement>(s: string) => host.querySelector(s) as T;
  const mode = $<HTMLSelectElement>('[data-mode]');
  mode.value = ['timed', 'until', 'process'].includes(o.mode) ? o.mode : 'always';
  let programs: Program[] = [];

  async function show() {
    host.querySelectorAll<HTMLElement>('[data-for]').forEach((e) => { e.hidden = e.dataset.for !== mode.value; });
    $('[data-locked-row]').hidden = !$<HTMLInputElement>('[data-display]').checked;
    if (mode.value === 'process') {
      try { programs = await ctx.call<Program[]>('programs'); } catch (e) { ctx.toast(errText(e)); }
      $('[data-pid]').innerHTML = programs.map((p) => `<option value="${p.pid}" ${p.pid === o.pid ? 'selected' : ''}>${esc(p.title)} (${esc(p.name)})</option>`).join('');
    }
  }
  const refresh = async () => { $('[data-status]').textContent = statusText(await ctx.call<Status | null>('status').catch(() => null)); };

  mode.addEventListener('change', () => void show());
  $('[data-display]').addEventListener('change', () => void show());
  $('[data-go]').addEventListener('click', async () => {
    // The time makes each click a new start, even with the same choices.
    const patch: Record<string, unknown> = { mode: mode.value, startedAt: Date.now(), display: $<HTMLInputElement>('[data-display]').checked, displayOffLocked: $<HTMLInputElement>('[data-locked]').checked };
    if (mode.value === 'timed') {
      patch.minutes = Math.round(Number($<HTMLInputElement>('[data-h]').value) * 60 + Number($<HTMLInputElement>('[data-m]').value));
      if (!(Number(patch.minutes) > 0)) return ctx.toast('Indiquez une durée.');
    } else if (mode.value === 'until') {
      patch.until = new Date($<HTMLInputElement>('[data-until]').value).getTime();
      if (!(Number(patch.until) > Date.now())) return ctx.toast('Choisissez une date à venir.');
    } else if (mode.value === 'process') {
      const p = programs.find((x) => x.pid === Number($<HTMLSelectElement>('[data-pid]').value));
      if (!p) return ctx.toast('Choisissez un programme.');
      patch.pid = p.pid; patch.pidStart = p.start;
    }
    try { await ctx.setOpts(patch); } catch (e) { ctx.toast(errText(e)); }
    await refresh();
    const s = await ctx.call<Status | null>('status').catch(() => null);
    ctx.toast(s?.on ? 'C’est appliqué.' : 'Réglage gardé. Activez l’outil pour l’utiliser.');
  });
  const timer = window.setInterval(() => { if (!host.isConnected) clearInterval(timer); else if (!host.hidden) void refresh(); }, 5000);
  await show();
  await refresh();
}
