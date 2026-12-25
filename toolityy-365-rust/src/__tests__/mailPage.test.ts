// @vitest-environment jsdom
// @ts-expect-error: no Node types in this project
import { readFileSync } from 'node:fs';
import { beforeAll, expect, it, vi } from 'vitest';

/** The whole page with a false native side: no network, no account. */
const calls: [string, any][] = [];
const store: Record<string, any> = {
  mail_prefs: { addSigNew: true, confirmDelete: false, categories: { 'a1:2': 'work' }, rules: [], delegates: [], autoCheckSec: 0 },
  calendar: [{ id: 'e1', title: 'Dentiste', date: '2027-01-05', time: '10:00', color: '#f00' }]
};
const account = (id: string) => ({ id, name: id, email: `${id}@ex.fr`, provider: 'custom', imapHost: 'h', imapPort: 993, imapSecure: true, smtpHost: 'h', smtpPort: 465, smtpSecure: true, signature: `Signé ${id}`, signatureHtml: '' });
const mail = (uid: number) => ({ uid, folder: 'INBOX', seen: true, flagged: false, from: 'Léa <lea@ex.fr>', to: '"Nom, Moi" <a1@ex.fr>, Bob <bob@ex.fr>', cc: '', subject: `Sujet ${uid}`, date: '2026-12-01T10:00:00Z', snippet: '', html: '', text: 'Bonjour', hasAttachments: false, attachments: [], messageId: `<m${uid}@ex.fr>`, references: '', calendar: '', replyTo: '' });

const native: Record<string, (a: any) => unknown> = {
  store_get: (a) => store[a.key] ?? a.fallback,
  store_set: (a) => { store[a.key] = JSON.parse(JSON.stringify(a.value)); return true; },
  mail_get_accounts: () => [account('a1'), account('a2')],
  mail_list_folders: () => [{ path: 'INBOX', name: 'Réception', specialUse: '\\Inbox' }, { path: 'Trash', name: 'Corbeille', specialUse: '\\Trash' }],
  mail_fetch_messages: () => [mail(3), mail(2), mail(1)],
  mail_fetch_body: (a) => mail(a.uid),
  mail_delete_many: (a) => ({ folder: 'Trash', uids: a.uids.map((u: number) => [u, u + 100]), permanent: false }),
  mail_move_many: (a) => ({ folder: a.dest, uids: a.uids.map((u: number) => [u, u - 100]), permanent: false }),
  mailq_list: () => [],
  mailq_add: (a) => ({ id: 'q1', accountId: a.accountId, payload: a.payload, kind: 'undo', state: 'scheduled', sendAt: Date.now() + 10000, createdAt: Date.now(), lastError: '', files: [] })
};
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const last = (cmd: string) => calls.filter((c) => c[0] === cmd).pop()?.[1];
const until = (f: () => unknown) => vi.waitFor(() => { if (!f()) throw new Error('waiting: ' + f); }, { timeout: 8000 });

beforeAll(async () => {
  document.documentElement.innerHTML = readFileSync('index.html', 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
  Object.assign(window, {
    matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {} }),
    __TAURI_INTERNALS__: {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main', windowLabel: 'main' } },
      transformCallback: () => 1, unregisterCallback() {}, convertFileSrc: (p: string) => p,
      invoke: async (cmd: string, a: any) => { calls.push([cmd, a]); return native[cmd] ? native[cmd](a) : /version/.test(cmd) ? { versions: [] } : /list|recent|support|catalog/i.test(cmd) ? [] : /^sys_.*(info|monitor|stat)/.test(cmd) ? { platform: 'windows' } : null; }
    }
  });
  Object.assign(globalThis, { fetch: async () => ({ ok: false }), confirm: async () => true });
  await import('../main');
  await until(() => $('[data-app="mail"]') && calls.some((c) => c[0] === 'mailq_list'));
  $('.t365-nav-btn[data-app="mail"]').click();
  await until(() => document.querySelectorAll('[data-mkey]').length === 3);
}, 60000);

it('selects several messages, moves them to the bin and brings them back', async () => {
  const at = (n: number) => document.querySelectorAll<HTMLElement>('[data-mkey]')[n];
  at(0).dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
  at(1).dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
  expect($('#mBulk').textContent).toContain('2 choisis');
  $('[data-bulk="delete"]').click();
  await until(() => document.querySelectorAll('[data-mkey]').length === 1);
  expect(last('mail_delete_many')).toMatchObject({ uids: [3, 2], permanent: false });
  [...document.querySelectorAll('button')].filter((b) => b.textContent === 'Annuler').pop()!.click();
  await until(() => last('mail_move_many'));
  expect(last('mail_move_many')).toMatchObject({ uids: [103, 102] });
  await until(() => document.querySelectorAll('[data-mkey]').length === 3);
  expect(store.mail_prefs.categories).toEqual({ 'a1|INBOX|2': 'work' });
});

it('answers everybody but oneself, inside the conversation', async () => {
  document.querySelectorAll<HTMLElement>('[data-mkey]')[0].click();
  await until(() => $('#mRepAll'));
  $('#mRepAll').click();
  await until(() => $('#mcTo'));
  expect($<HTMLInputElement>('#mcTo').value).toContain('lea@ex.fr');
  expect($<HTMLInputElement>('#mcCc').value).toBe('Bob <bob@ex.fr>');
  // The signature and the sender follow the account.
  const from = $<HTMLSelectElement>('#mcFrom');
  from.value = 'a2|';
  from.dispatchEvent(new Event('change'));
  $('#mcSend').click();
  await until(() => last('mailq_add'));
  expect(last('mailq_add')).toMatchObject({ accountId: 'a2', payload: { inReplyTo: '<m3@ex.fr>', references: '<m3@ex.fr>', subject: 'Re: Sujet 3' } });
});

it('shows the calendar and finds an event from the palette', async () => {
  $('.t365-nav-btn[data-app="calendar"]').click();
  await until(() => $('#view-calendar').textContent!.length > 20);
  for (const p of ['contacts', 'notes']) {
    $(`.t365-nav-btn[data-app="${p}"]`).click();
    await until(() => $('#view-' + p).textContent!.length > 60);
  }
  $('.t365-nav-btn[data-app="settings"]').click();
  await until(() => $('#sBkpImp'));
  $('.t365-nav-btn[data-app="home"]').click();
  await until(() => $('#view-home').textContent!.includes('Fichiers et archives'));
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
  await until(() => document.querySelector('input[placeholder*="rendez-vous"]'));
  const box = $<HTMLInputElement>('input[placeholder*="rendez-vous"]');
  box.value = 'dentiste janv';
  box.dispatchEvent(new Event('input', { bubbles: true }));
  await until(() => document.body.textContent!.includes('Dentiste —'));
}, 20000);
