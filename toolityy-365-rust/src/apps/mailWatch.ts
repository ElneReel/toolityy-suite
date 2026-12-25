/** Really new messages in the inboxes: rules, then notification of the system. */
import { rustApi, type InboxStatus, type MailAccount, type MailMessage } from '../api/tauriBridge';

export interface MailRule {
  id: string;
  field?: 'any' | 'from' | 'subject';
  keyword: string;
  action: 'star' | 'move' | 'category' | 'delete';
  targetFolder?: string;
  targetCategory?: string;
  enabled?: boolean;
  /** Applied to new messages. Without this field: yes, except for moving and deleting. */
  auto?: boolean;
  /** A folder belongs to one account. */
  accountId?: string;
}
export interface WatchPrefs { rules: MailRule[]; categories?: Record<string, string>; notifyMail?: boolean; notifyHide?: boolean }
export interface WatchHost {
  prefs(): WatchPrefs;
  savePrefs(): Promise<unknown>;
  arrived(accountId: string): void;
}

export const catKey = (accountId: string, folder: string, uid: number) => `${accountId}|${folder}|${uid}`;
/** Older versions did not note the folder, and numbers only make sense in a folder. */
export function migrateCategories(old: Record<string, string> | undefined): Record<string, string> {
  return Object.fromEntries(Object.entries(old || {}).map(([k, v]) => [k.includes('|') ? k : k.replace(/^(.*):(\d+)$/, '$1|INBOX|$2'), v]));
}
/** The category follows a message that changes folder. */
export function moveCategories(cats: Record<string, string> | undefined, acc: string, from: string, to: string, uids: [number, number][]): void {
  if (!cats) return;
  for (const [a, b] of uids) {
    const k = catKey(acc, from, a);
    if (cats[k] && b) cats[catKey(acc, to, b)] = cats[k];
    delete cats[k];
  }
}

export const isAuto = (r: MailRule) => r.enabled !== false && (r.auto ?? (r.action === 'star' || r.action === 'category'));
export function matchesRule(r: MailRule, m: MailMessage): boolean {
  const kw = r.keyword.trim().toLowerCase();
  const hay = r.field === 'from' ? m.from : r.field === 'subject' ? m.subject : `${m.from} ${m.subject} ${m.snippet || ''}`;
  return Boolean(kw) && hay.toLowerCase().includes(kw);
}

export interface RuleResult { done: number; gone: number[]; errors: string[] }
/** The first rule that moves or deletes a message wins. Deleting means the trash. */
export async function applyRules(rules: MailRule[], accountId: string, folder: string, list: MailMessage[], prefs: WatchPrefs): Promise<RuleResult> {
  const out: RuleResult = { done: 0, gone: [], errors: [] };
  const moves = new Map<string, number[]>();
  const stars: MailMessage[] = [];
  const touched = new Set<number>();
  for (const m of list) {
    for (const r of rules) {
      if ((r.accountId && r.accountId !== accountId) || !matchesRule(r, m)) continue;
      if (r.action === 'star' && !m.flagged) { stars.push(m); touched.add(m.uid); }
      if (r.action === 'category' && r.targetCategory) { (prefs.categories ||= {})[catKey(accountId, folder, m.uid)] = r.targetCategory; touched.add(m.uid); }
      const dest = r.action === 'delete' ? '\n' : r.action === 'move' && r.targetFolder !== folder ? r.targetFolder : '';
      if (dest) { moves.set(dest, [...(moves.get(dest) || []), m.uid]); touched.add(m.uid); break; }
    }
  }
  try {
    if (stars.length) { await rustApi.mailFlagMany(accountId, folder, stars.map((m) => m.uid), 'flagged', true); stars.forEach((m) => { m.flagged = true; }); }
  } catch (e) { out.errors.push(String(e)); }
  for (const [dest, uids] of moves) {
    try {
      const r = dest === '\n' ? await rustApi.mailDeleteMany(accountId, folder, uids, false) : await rustApi.mailMoveMany(accountId, folder, dest, uids);
      moveCategories(prefs.categories, accountId, folder, r.folder, r.uids);
      out.gone.push(...uids);
    } catch (e) { out.errors.push(String(e)); uids.forEach((u) => touched.delete(u)); }
  }
  out.done = touched.size;
  return out;
}

const KEY = 't365_mail_next';
const next: Record<string, number> = (() => { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; } })();
const senderName = (from: string) => from.match(/^"?([^"<]+?)"?\s*<[^>]+>$/)?.[1] || from.replace(/[<>]/g, '');

export async function checkInbox(acc: MailAccount, h: WatchHost): Promise<InboxStatus> {
  const id = acc.id!;
  const st = await rustApi.mailCheckStatus(id, 'INBOX');
  const known = next[id];
  const store = () => { next[id] = st.uidnext; localStorage.setItem(KEY, JSON.stringify(next)); };
  // First time, or the server has renumbered everything: nothing can be called new.
  if (!known || st.uidnext < known) { store(); return st; }
  if (st.uidnext === known) return st;
  const fresh = (await rustApi.mailFetchMessages(id, 'INBOX', Math.min(100, st.uidnext - known))).filter((m) => m.uid >= known);
  store();
  if (!fresh.length) return st;
  const p = h.prefs();
  const rules = (p.rules || []).filter(isAuto);
  const res = rules.length ? await applyRules(rules, id, 'INBOX', fresh, p) : { done: 0, gone: [], errors: [] };
  if (res.done) await h.savePrefs();
  h.arrived(id);
  const told = fresh.filter((m) => !m.seen && !res.gone.includes(m.uid));
  if (told.length && p.notifyMail !== false) {
    const hidden = p.notifyHide === true;
    const say = (t: string, b: string, target: string) => rustApi.notifyShow(t, b, target).catch(() => {});
    if (hidden || told.length > 3) {
      await say(told.length > 1 ? `${told.length} nouveaux messages` : 'Nouveau message', hidden ? acc.email : told.slice(0, 4).map((m) => senderName(m.from)).join(', '), told.length > 1 ? `mail|${id}|` : `mail|${id}|${told[0].uid}`);
    } else for (const m of told) await say(senderName(m.from), m.subject || '(Sans objet)', `mail|${id}|${m.uid}`);
  }
  return st;
}
