/** Mouse Without Borders: paired PC, where they are, and what follows the mouse. */
import { errText, esc, ToolCtx } from '../api';

interface Peer { id: string; name: string; addr: string; side: number; allow: boolean; connected: boolean; driving: boolean }
interface State { name: string; addresses: string[]; peers: Peer[]; code: string | null; problem: string }

const SIDES = ['Aucun côté', 'À gauche', 'À droite', 'Au-dessus', 'En dessous'];
const EDGES: [string, string][] = [['always', 'En touchant le bord de l’écran'], ['ctrl', 'En touchant le bord avec Ctrl enfoncé'], ['shift', 'En touchant le bord avec Maj enfoncé'], ['off', 'Jamais']];

export async function options(host: HTMLElement, ctx: ToolCtx) {
  const o = ctx.opts;
  const box = (k: string, on: boolean, t: string) => `<label class="t-row"><input type="checkbox" data-o="${k}" ${on ? 'checked' : ''} /> ${t}</label>`;
  host.innerHTML = `<div style="display:grid;gap:12px;">
    <div data-list></div>
    <div data-pair></div>
    <div data-set style="display:grid;gap:10px;">
      <label class="t-row"><span style="min-width:150px;">Changer de PC</span><select class="t-select" data-o="edge">${EDGES.map(([k, n]) => `<option value="${k}" ${k === (o.edge || 'always') ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      ${box('corners', o.corners !== false, 'Ne pas passer par les coins de l’écran')}
      ${box('games', !!o.games, 'Passer aussi pendant un jeu en plein écran')}
      ${box('clipboard', o.clipboard !== false, 'Ce que je copie suit la souris')}
      ${box('files', o.files !== false, 'Les fichiers copiés aussi')}
      <label class="t-row">Taille maximale des fichiers <input class="t-input" type="number" data-o="maxMb" min="1" max="1000" value="${Number(o.maxMb ?? 100)}" style="width:90px;" /> Mo</label>
    </div></div>`;
  const list = host.querySelector('[data-list]') as HTMLElement, pair = host.querySelector('[data-pair]') as HTMLElement;
  let typing = false;
  let shown = '';

  const act = async (method: string, args: unknown) => { try { await ctx.call(method, args); } catch (e) { ctx.toast(errText(e)); } await refresh(); };

  function paintList(s: State) {
    list.innerHTML = `<p style="margin:0 0 8px;">Ce PC : <strong>${esc(s.name)}</strong> <span class="t-muted">${esc(s.addresses.join(', ') || 'aucun réseau local')}</span></p>
      ${s.problem ? `<p style="margin:0 0 8px;color:#d97706;">${esc(s.problem)}</p>` : ''}
      ${s.peers.map((p) => `<div class="t-between" data-peer="${esc(p.id)}" style="padding:8px 0;border-top:1px solid rgba(128,128,128,.3);">
        <div><strong>${esc(p.name)}</strong> <span class="t-muted" role="status">${p.driving ? 'utilise ce PC en ce moment' : p.connected ? 'connecté' : 'pas connecté'}</span>${p.addr ? `<br /><label class="t-muted">Adresse <input class="t-input" data-addr value="${esc(p.addr)}" maxlength="100" style="width:170px;" /></label>` : ''}</div>
        <div class="t-row"><select class="t-select" data-side aria-label="Place de ${esc(p.name)}">${SIDES.map((n, i) => `<option value="${i}" ${i === p.side ? 'selected' : ''}>${n}</option>`).join('')}</select>
          <label class="t-row"><input type="checkbox" data-allow ${p.allow ? 'checked' : ''} /> Peut utiliser ce PC</label>
          <button type="button" class="t-btn t-btn-sm t-btn-danger" data-forget>Oublier</button></div></div>`).join('')}`;
    list.querySelectorAll<HTMLElement>('[data-peer]').forEach((row) => {
      const p = s.peers.find((x) => x.id === row.dataset.peer)!;
      row.querySelector('[data-side]')!.addEventListener('change', (e) => void act('set', { id: p.id, side: Number((e.target as HTMLSelectElement).value) }));
      row.querySelector('[data-allow]')!.addEventListener('change', (e) => void act('set', { id: p.id, allow: (e.target as HTMLInputElement).checked }));
      row.querySelector('[data-addr]')?.addEventListener('change', (e) => void act('set', { id: p.id, addr: (e.target as HTMLInputElement).value }));
      row.querySelector('[data-forget]')!.addEventListener('click', async () => { if (await window.confirm(`Oublier ${p.name} ? Il faudra un nouveau code pour le relier.`)) await act('forget', { id: p.id }); });
    });
  }

  function paintPair(s: State) {
    if (typing) {
      if (pair.querySelector('form')) return;
      pair.innerHTML = `<form style="display:grid;gap:8px;"><p class="t-muted" style="margin:0;">Sur l’autre PC, choisissez « Afficher un code », puis recopiez ici ce qu’il montre.</p>
        <label>Nom ou adresse de l’autre PC<input class="t-input" name="addr" maxlength="100" required placeholder="192.168.1.20" autocomplete="off" /></label>
        <label>Code<input class="t-input" name="code" maxlength="60" required autocomplete="off" spellcheck="false" style="font-family:monospace;text-transform:uppercase;" /></label>
        <div class="t-row"><button type="submit" class="t-btn t-btn-primary">Relier</button><button type="button" class="t-btn" data-back>Annuler</button></div></form>`;
      const form = pair.querySelector('form')!, go = form.querySelector('[type=submit]') as HTMLButtonElement;
      const field = (n: string) => form.querySelector(`[name=${n}]`) as HTMLInputElement;
      pair.querySelector('[data-back]')!.addEventListener('click', () => { typing = false; void refresh(); });
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        go.disabled = true; go.textContent = 'Connexion…';
        try {
          const name = await ctx.call<string>('pair', { addr: field('addr').value, code: field('code').value });
          typing = false;
          ctx.toast(`${name} est relié. Indiquez de quel côté il se trouve.`);
        } catch (err) { ctx.toast(errText(err)); }
        go.disabled = false; go.textContent = 'Relier';
        await refresh();
      });
      field('addr').focus();
      return;
    }
    pair.innerHTML = s.code
      ? `<div class="t-card" style="padding:12px;"><p style="margin:0 0 6px;">Sur l’autre PC, choisissez « J’ai un code » et tapez :</p>
          <p style="margin:0;">Adresse : <strong>${esc(s.addresses[0] || s.name)}</strong></p>
          <p style="margin:4px 0 8px;font-family:monospace;font-size:1.15rem;user-select:text;overflow-wrap:anywhere;" data-code>${esc(s.code)}</p>
          <p class="t-muted" style="margin:0 0 8px;">Valable 10 minutes, pour un seul PC. Si Windows demande une autorisation réseau, acceptez pour les réseaux privés.</p>
          <button type="button" class="t-btn t-btn-sm" data-cancel>Annuler</button></div>`
      : '<div class="t-row"><button type="button" class="t-btn t-btn-primary" data-show>Afficher un code</button><button type="button" class="t-btn" data-type>J’ai un code</button></div>';
    pair.querySelector('[data-cancel]')?.addEventListener('click', () => void act('cancel', {}));
    pair.querySelector('[data-show]')?.addEventListener('click', () => void act('code', {}));
    pair.querySelector('[data-type]')?.addEventListener('click', () => { typing = true; void refresh(); });
  }

  async function refresh() {
    let s: State;
    try { s = await ctx.call<State>('state'); } catch (e) { list.innerHTML = `<p class="t-muted" style="margin:0;">${esc(errText(e))}</p>`; pair.innerHTML = ''; shown = ''; return; }
    // Unchanged: an open list or a focus is not disturbed.
    const now = JSON.stringify([s, typing]);
    if (now === shown) return;
    shown = now;
    paintList(s);
    paintPair(s);
  }

  host.querySelectorAll<HTMLInputElement>('[data-o]').forEach((c) => c.addEventListener('change', () => {
    let v: unknown = c.type === 'checkbox' ? c.checked : c.value;
    if (c.type === 'number') { v = Math.min(1000, Math.max(1, Math.round(Number(c.value)) || 100)); c.value = String(v); }
    ctx.setOpts({ [c.dataset.o!]: v }).catch((e) => ctx.toast(errText(e)));
  }));
  await refresh();
  // Follows the connections, and the switch of the tool itself.
  const timer = window.setInterval(() => { if (!host.isConnected) clearInterval(timer); else if (!host.hidden) void refresh(); }, 3000);
}
