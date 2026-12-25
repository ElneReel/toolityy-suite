/**
 * Sending with a delay to change one's mind, scheduled sending, and the outbox.
 * The messages are kept and sent by the program itself (mail_queue.rs).
 */
import { listen } from '@tauri-apps/api/event';
import { isTauriRuntime, rustApi, type MailPayload, type MailQueueItem } from '../api/tauriBridge';
import { showUndoBar, type UndoBar } from '../utils/undoBar';
import { escHtml as esc } from './richMailEditor';

/** Message kept by the older versions after a failure. */
export interface OldOutboxItem extends MailPayload { id: string; accountId: string; status: string; lastError: string; createdAt: string }

export interface QueueHost {
  openModal(html: string): HTMLElement;
  closeModal(): void;
  showToast(msg: string): void;
  undoSeconds(): number;
  /** Saves the message as a draft, then opens it. */
  takeBack(item: MailQueueItem): Promise<void>;
  /** An account that exists for this message, or '' when there is none. */
  accountFor(id: string): string;
  accountName(id: string): string;
  oldItems(): OldOutboxItem[];
  dropOld(id: string): Promise<void>;
  changed(): void;
  sent(): void;
  mainWindow: boolean;
  isVisible(): boolean;
}

let h: QueueHost;
let items: MailQueueItem[] = [];
let started = false;
const bars = new Map<string, UndoBar>();
const undone = new Map<string, () => void>();
const TO_DECIDE = ['overdue', 'unknown', 'failed', 'held'];
const when = (ms: number) => new Date(ms).toLocaleString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export const queueCount = () => items.length + h.oldItems().length;
export const queueNeedsAnswer = () => items.some((i) => TO_DECIDE.includes(i.state)) || h.oldItems().length > 0;

async function refresh(): Promise<void> {
  const late = new Set(items.filter((i) => i.state === 'overdue').map((i) => i.id));
  const first = !started;
  started = true;
  try { items = await rustApi.mailqList(); } catch { return; }
  const now = items.find((i) => i.state === 'overdue' && !late.has(i.id));
  if (now && h.mainWindow && !first) void rustApi.notifyShow('Un message n’est pas parti à l’heure prévue', now.payload.subject, 'outbox').catch(() => {});
  h.changed();
  if (document.getElementById('mqBox')) openOutbox();
}

/** Puts a message in the outbox. Throws, with a clear sentence, when it cannot be sent as it is. */
export async function sendMail(accountId: string, payload: MailPayload, o: { at?: number; onUndone?: () => void } = {}): Promise<void> {
  const it = await rustApi.mailqAdd(accountId, payload, h.undoSeconds() * 1000, o.at);
  if (o.onUndone) undone.set(it.id, o.onUndone);
  await refresh();
  if (it.kind === 'later') { h.showToast(`Envoi prévu ${when(it.sendAt)}. Toolityy doit être ouvert à ce moment-là.`); return; }
  const ms = it.sendAt - Date.now();
  if (ms > 500) bars.set(it.id, showUndoBar((s) => (s ? `Message envoyé dans ${s} s` : 'Envoi…'), 'Annuler l’envoi', () => void takeBack(it.id), ms));
}

async function takeBack(id: string): Promise<void> {
  try {
    const it = await rustApi.mailqHold(id);
    // The answer to an invitation is not a message one rewrites.
    if (it.payload.calendar) { undone.get(id)?.(); h.showToast('La réponse n’a pas été envoyée.'); } else await h.takeBack(it);
    undone.delete(id);
    await rustApi.mailqRemove(id);
  } catch (e) { h.showToast(String(e)); }
  await refresh();
}

/** Asked before the program stops. */
export async function mayQuitWithQueue(): Promise<boolean> {
  const list = await rustApi.mailqList().catch(() => items);
  const soon = list.filter((i) => i.state === 'sending' || (i.state === 'scheduled' && i.kind === 'undo')).length;
  const later = list.filter((i) => i.state === 'scheduled' && i.kind === 'later');
  if (!soon && !later.length) return true;
  const next = later.length ? Math.min(...later.map((i) => i.sendAt)) : 0;
  return Boolean(await confirm([
    soon ? `${soon} message(s) sont en train de partir.` : '',
    later.length ? `${later.length} message(s) programmé(s), le prochain ${when(next)}. Ils ne partiront pas si Toolityy est fermé.` : '',
    'Rien ne sera perdu : au prochain démarrage, Toolityy vous demandera quoi faire.\n\nFermer quand même ?'
  ].filter(Boolean).join('\n\n')));
}

const STATE: Record<string, string> = {
  sending: 'Envoi en cours…', failed: 'Pas envoyé', unknown: 'Peut-être déjà envoyé', overdue: 'Heure dépassée, pas envoyé', held: 'Repris, pas envoyé'
};
const HELP: Record<string, string> = {
  unknown: 'L’envoi a été interrompu et Toolityy ne sait pas si ce message est parti. Regardez vos messages envoyés avant de le renvoyer.',
  overdue: 'Toolityy était fermé, ou l’ordinateur en veille, à l’heure prévue.'
};

export function openOutbox(): void {
  const old = h.oldItems();
  const box = h.openModal(`<div id="mqBox">
    <div class="t-between" style="margin-bottom:8px;"><h3 style="margin:0;">Boîte d’envoi (${items.length + old.length})</h3><button type="button" class="t-btn t-btn-sm" data-x aria-label="Fermer">✕</button></div>
    <p class="t-muted" style="font-size:.8rem;margin:0 0 10px;">Les messages programmés partent seulement si Toolityy est ouvert (même réduit près de l’horloge) et l’ordinateur allumé.</p>
    <div style="display:flex;flex-direction:column;gap:8px;max-height:58vh;overflow-y:auto;">
    ${items.map((i) => `<div style="padding:10px 12px;border:1px solid var(--t-border);border-radius:9px;">
        <strong>${esc(i.payload.subject || '(Sans objet)')}</strong>
        <div class="t-muted" style="font-size:.78rem;">À : ${esc(i.payload.to)} • ${esc(h.accountName(i.accountId))}${i.files.length ? ` • ${i.files.length} pièce(s) jointe(s)` : ''}</div>
        <div style="font-size:.82rem;margin:4px 0;color:${TO_DECIDE.includes(i.state) ? 'var(--t-danger)' : 'inherit'};">${STATE[i.state] || (i.kind === 'undo' ? 'Part dans un instant' : `Prévu ${when(i.sendAt)}`)}${i.lastError ? ` : ${esc(i.lastError)}` : ''}</div>
        ${HELP[i.state] ? `<div class="t-muted" style="font-size:.78rem;margin-bottom:4px;">${HELP[i.state]}</div>` : ''}
        ${i.state === 'sending' ? '' : `<div class="t-row" style="flex-wrap:wrap;">
          <button type="button" class="t-btn t-btn-sm" data-now="${i.id}">${i.state === 'unknown' ? 'Envoyer encore une fois' : 'Envoyer maintenant'}</button>
          <button type="button" class="t-btn t-btn-sm" data-plan="${i.id}">Choisir une heure…</button>
          ${i.payload.calendar ? '' : `<button type="button" class="t-btn t-btn-sm" data-back="${i.id}">Modifier</button>`}
          <button type="button" class="t-btn t-btn-sm t-btn-danger" data-rm="${i.id}">${i.state === 'unknown' ? 'Il est parti, retirer' : 'Supprimer'}</button></div>`}
      </div>`).join('')}
    ${old.map((o) => `<div style="padding:10px 12px;border:1px solid var(--t-border);border-radius:9px;">
        <strong>${esc(o.subject || '(Sans objet)')}</strong>
        <div class="t-muted" style="font-size:.78rem;">À : ${esc(o.to)} • échec du ${new Date(o.createdAt).toLocaleString('fr-FR')}</div>
        <div class="t-row" style="margin-top:5px;"><button type="button" class="t-btn t-btn-sm" data-old="${esc(o.id)}">Réessayer</button><button type="button" class="t-btn t-btn-sm t-btn-danger" data-oldrm="${esc(o.id)}">Supprimer</button></div>
      </div>`).join('')}
    ${items.length + old.length ? '' : '<p class="t-muted" style="text-align:center;padding:20px;">Aucun message en attente.</p>'}
    </div></div>`);
  const on = (attr: string, fn: (id: string) => Promise<unknown> | void) => box.querySelectorAll<HTMLButtonElement>(`[data-${attr}]`).forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    try { await fn(b.getAttribute(`data-${attr}`)!); } catch (e) { h.showToast(String(e)); }
    if (attr !== 'x' && attr !== 'plan') await refresh();
  }));
  on('x', () => h.closeModal());
  on('now', (id) => rustApi.mailqReschedule(id, Date.now()));
  on('back', async (id) => { h.closeModal(); await takeBack(id); });
  on('rm', async (id) => { if (await confirm('Retirer définitivement ce message de la boîte d’envoi ?')) await rustApi.mailqRemove(id); });
  on('plan', async (id) => {
    const t = await askTime();
    if (t) await rustApi.mailqReschedule(id, t).catch((e) => h.showToast(String(e)));
    openOutbox();
  });
  on('old', async (id) => {
    const o = old.find((x) => x.id === id)!;
    const acc = h.accountFor(o.accountId);
    if (!acc) throw new Error('Ajoutez d’abord un compte e-mail.');
    const { id: _i, accountId: _a, status: _s, lastError: _l, createdAt: _c, ...payload } = o;
    await rustApi.mailqAdd(acc, payload, 0);
    await h.dropOld(id);
  });
  on('oldrm', async (id) => { if (await confirm('Supprimer définitivement ce message ?')) await h.dropOld(id); });
}

const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

/** Shown over the window being written, which must not be closed. */
export function askTime(): Promise<number | null> {
  return new Promise((done) => {
    const back = document.createElement('div');
    back.style.cssText = 'position:fixed;inset:0;z-index:10060;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;';
    const at = (days: number, hour: number) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(hour, 0, 0, 0); return d; };
    const monday = at((8 - new Date().getDay()) % 7 || 7, 8);
    const quick: [string, Date][] = [['Dans 1 heure', new Date(Date.now() + 3600000)], ['Ce soir, 18 h', at(0, 18)], ['Demain, 8 h', at(1, 8)], ['Lundi, 8 h', monday]];
    back.innerHTML = `<div class="t-card" role="dialog" aria-modal="true" aria-label="Envoyer plus tard" style="width:min(420px,92vw);">
      <h3 style="margin:0 0 10px;">Envoyer plus tard</h3>
      <div class="t-row" style="flex-wrap:wrap;margin-bottom:10px;">${quick.filter(([, d]) => d.getTime() > Date.now() + 60000).map(([l, d]) => `<button type="button" class="t-btn t-btn-sm" data-q="${d.getTime()}">${l}</button>`).join('')}</div>
      <input class="t-input" type="datetime-local" aria-label="Date et heure" value="${local(at(1, 8))}" min="${local(new Date())}"/>
      <p class="t-muted" style="font-size:.8rem;">Toolityy doit être ouvert et l’ordinateur allumé à cette heure. Sinon, il vous demandera quoi faire au prochain démarrage.</p>
      <div class="t-row" style="justify-content:flex-end;"><button type="button" class="t-btn" data-q="">Annuler</button><button type="button" class="t-btn t-btn-primary" data-ok>Programmer</button></div></div>`;
    document.body.appendChild(back);
    const inp = back.querySelector('input')!;
    const end = (t: number | null) => { window.removeEventListener('keydown', key, true); back.remove(); done(t); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); end(null); } };
    window.addEventListener('keydown', key, true);
    back.querySelectorAll<HTMLElement>('[data-q]').forEach((b) => b.addEventListener('click', () => end(Number(b.dataset.q) || null)));
    back.querySelector('[data-ok]')!.addEventListener('click', () => {
      const t = new Date(inp.value).getTime();
      if (!(t > Date.now())) { h.showToast('Choisissez une heure à venir.'); return; }
      end(t);
    });
    inp.focus();
  });
}

export async function initMailQueue(host: QueueHost): Promise<void> {
  h = host;
  if (!isTauriRuntime()) return;
  await listen('mailq-changed', () => void refresh());
  await listen<{ id: string; subject: string; sent: boolean; state: string; error: string; note: string | null }>('mailq-done', async ({ payload: p }) => {
    bars.get(p.id)?.close();
    bars.delete(p.id);
    undone.delete(p.id);
    if (!h.mainWindow && !h.isVisible()) return;
    if (p.sent) {
      h.showToast(`Message envoyé : ${p.subject}${p.note ? ` (${p.note})` : ''}`);
      h.sent();
    } else {
      h.showToast(p.state === 'unknown' ? 'L’envoi a été interrompu : voyez la boîte d’envoi.' : 'Message non envoyé : il est gardé dans la boîte d’envoi.');
      if (h.mainWindow) void rustApi.notifyShow('Message non envoyé', p.subject, 'outbox').catch(() => {});
    }
  });
  await refresh();
  if (h.mainWindow) {
    // Left over from the last time: the user decides.
    window.setTimeout(async () => { await refresh(); if (items.some((i) => TO_DECIDE.includes(i.state)) && !document.querySelector('#t365ModalBox > *')) openOutbox(); }, 3500);
  }
}
