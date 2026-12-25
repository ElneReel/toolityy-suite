/** Card shown above a message that carries a meeting invitation. */
import type { MailAccount, MailMessage } from '../api/tauriBridge';
import { calendarEvents, changeEvents, showDay } from './calendar';
import { addDays, describeRule, expandEvents } from './calendarModel';
import { applyCancellation, applyInvitation, buildReply, isOutdated, readInvitation, type Answer, type Invitation } from './ics';
import { sendMail } from './mailQueue';
import { escHtml as esc } from './richMailEditor';

export interface InvitationDeps {
  accounts: MailAccount[];
  accountId: string;
  showToast(msg: string): void;
  openCalendar(): void;
}

const LABEL: Record<Answer, string> = { ACCEPTED: 'Accepté', TENTATIVE: 'Peut-être', DECLINED: 'Refusé' };
const address = (s: string) => (s.match(/<([^<>]+)>\s*$/)?.[1] ?? s).trim().toLowerCase();

function whenText(inv: Invitation): string {
  const e = inv.main;
  // The first day can be the one before or after, seen from here.
  const o = expandEvents(inv.events, addDays(e.date, -1), addDays(e.date, 1)).find((x) => x.ev.id === e.id);
  const day = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  if (!o) return `${day(e.date)}${e.time ? `, ${e.time}` : ''}`;
  if (o.allDay) return o.end > o.start ? `du ${day(o.start)} au ${day(o.end)}` : `${day(o.start)}, toute la journée`;
  return `${day(o.start)}, ${o.start.slice(11, 16)}${o.end > o.start ? ` – ${o.end.slice(0, 10) !== o.start.slice(0, 10) ? `${day(o.end)}, ` : ''}${o.end.slice(11, 16)}` : ''}`;
}

export function mountInvitation(box: HTMLElement, msg: MailMessage, d: InvitationDeps): void {
  const inv = msg.calendar ? readInvitation(msg.calendar) : null;
  if (!inv) { box.style.display = 'none'; return; }
  // The guest is one of our addresses; failing that, the account that received the message.
  const invited = inv.attendees.map((a) => a.email.toLowerCase());
  const acc = d.accounts.find((a) => a.id === d.accountId && invited.includes(a.email.toLowerCase()))
    || d.accounts.find((a) => invited.includes(a.email.toLowerCase())) || d.accounts.find((a) => a.id === d.accountId);
  const listed = Boolean(acc && invited.includes(acc.email.toLowerCase()));
  const known = calendarEvents().filter((e) => e.uid === inv.main.uid);
  const answered = known.find((e) => (e.recurrenceId || '') === (inv.main.recurrenceId || ''))?.partstat as Answer | undefined;
  const old = isOutdated(inv, calendarEvents());
  const cancel = inv.method === 'CANCEL';
  const warn = [
    old ? 'Ce message est ancien : une version plus récente est déjà dans votre calendrier.' : '',
    address(msg.from) !== inv.organizer.toLowerCase() ? `Ce message vient de ${address(msg.from)}, mais l’organisateur indiqué est ${inv.organizer}. En cas de doute, vérifiez avant de répondre.` : '',
    !cancel && !listed ? 'Votre adresse n’est pas dans la liste des invités (invitation transférée ?).' : '',
    inv.unknownZones.length ? `Fuseau horaire inconnu (${inv.unknownZones.join(', ')}) : vérifiez l’heure.` : ''
  ].filter(Boolean);
  box.style.cssText = 'display:block;margin-top:10px;padding:12px 14px;border:1px solid var(--t-border);border-left:4px solid var(--t-accent);border-radius:9px;background:var(--t-surface-2);';
  box.innerHTML = `
    <strong>${cancel ? 'Rendez-vous annulé' : 'Invitation'} : ${esc(inv.main.title || 'Sans titre')}</strong>
    <div style="font-size:.86rem;margin-top:5px;line-height:1.6;">
      <div>${esc(whenText(inv))}</div>
      ${inv.main.rrule ? `<div>${esc(describeRule(inv.main.rrule, inv.main.date))}</div>` : ''}
      ${inv.main.location ? `<div>Lieu : ${esc(inv.main.location)}</div>` : ''}
      <div>Organisé par : ${esc(inv.organizerName ? `${inv.organizerName} (${inv.organizer})` : inv.organizer)}${inv.attendees.length ? ` • ${inv.attendees.length} invité(s)` : ''}</div>
    </div>
    ${warn.map((w) => `<div style="font-size:.8rem;color:var(--t-danger);margin-top:5px;">${esc(w)}</div>`).join('')}
    ${answered && !cancel ? `<div class="t-muted" style="font-size:.8rem;margin-top:5px;">Votre réponse : ${LABEL[answered] || esc(answered)}</div>` : ''}
    <div class="t-row" style="margin-top:9px;flex-wrap:wrap;">
      ${cancel ? (known.length ? '<button type="button" class="t-btn t-btn-sm t-btn-primary" data-a="CANCEL">Retirer de mon calendrier</button>' : '<span class="t-muted" style="font-size:.82rem;">Ce rendez-vous n’est pas dans votre calendrier.</span>')
        : (['ACCEPTED', 'TENTATIVE', 'DECLINED'] as const).map((a) => `<button type="button" class="t-btn t-btn-sm ${a === 'ACCEPTED' ? 't-btn-primary' : ''}" data-a="${a}" ${old ? 'disabled' : ''}>${{ ACCEPTED: 'Accepter', TENTATIVE: 'Peut-être', DECLINED: 'Refuser' }[a]}</button>`).join('')}
      ${known.length ? '<button type="button" class="t-btn t-btn-sm" data-a="SHOW">Voir dans le calendrier</button>' : ''}
    </div>
    ${cancel || !acc ? '' : `<div class="t-muted" style="font-size:.76rem;margin-top:6px;">Votre réponse sera envoyée à ${esc(inv.organizer)} depuis ${esc(acc.email)}, et le rendez-vous ajouté à votre calendrier.</div>`}`;
  box.querySelectorAll<HTMLButtonElement>('[data-a]').forEach((b) => b.addEventListener('click', async () => {
    const what = b.dataset.a!;
    if (what === 'SHOW') { d.openCalendar(); showDay(known[0].date); return; }
    box.querySelectorAll('button').forEach((x) => { (x as HTMLButtonElement).disabled = true; });
    try {
      if (what === 'CANCEL') {
        if (await changeEvents((l) => applyCancellation(l, inv))) d.showToast('Rendez-vous retiré du calendrier.');
      } else if (!acc?.id) {
        throw new Error('Ajoutez d’abord le compte e-mail qui a reçu cette invitation.');
      } else {
        const answer = what as Answer;
        let undo: (() => Promise<void>) | null = null;
        let cancelled = false;
        // The answer is safely kept before the calendar changes.
        await sendMail(acc.id, {
          to: inv.organizer, subject: `${LABEL[answer]} : ${inv.main.title || 'Rendez-vous'}`,
          text: `${acc.name || acc.email} a répondu « ${LABEL[answer]} » à l’invitation « ${inv.main.title || 'Rendez-vous'} » (${whenText(inv)}).`,
          calendar: buildReply(inv, acc.email, acc.name === acc.email ? '' : acc.name, answer), calendarMethod: 'REPLY', inReplyTo: msg.messageId, references: msg.references
        }, { onUndone: () => { cancelled = true; void undo?.().then(() => mountInvitation(box, msg, d)); } });
        undo = await changeEvents((l) => applyInvitation(l, inv, answer));
        if (cancelled) await undo?.();
      }
    } catch (e) { d.showToast(e instanceof Error ? e.message : String(e)); }
    if (box.isConnected) mountInvitation(box, msg, d);
  }));
}
