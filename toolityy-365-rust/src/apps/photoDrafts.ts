/**
 * Automatic copies of the photo studio, one per document, so that editing a second picture never
 * erases the unsaved work done on the first one.
 */
import { rustApi } from '../api/tauriBridge';

const INDEX_KEY = 'photo_drafts_v1';
/** Single slot used by the versions up to 1.0.37. */
const OLD_KEY = 'autosave_photo_v1';
/** Beyond this number the oldest copies are dropped. */
export const MAX_DRAFTS = 20;

export interface PhotoDraft {
  id: string;
  name: string;
  savedAt: string;
  width: number;
  height: number;
  /** Project file this document was last saved to, if any. */
  projectPath: string | null;
}

const slot = (id: string) => `photo_draft_${id}`;
export const newDraftId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

// The list is read, changed and written back: one change at a time.
let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job);
  queue = run.catch(() => {});
  return run;
}

async function readIndex(): Promise<PhotoDraft[]> {
  const raw = await rustApi.storeGet<unknown>(INDEX_KEY, []);
  const list = (Array.isArray(raw) ? raw : []).filter((d: any): d is PhotoDraft => Boolean(d) && typeof d.id === 'string' && /^\w+$/.test(d.id));
  const old = await rustApi.storeGet<unknown>(OLD_KEY, '');
  if (typeof old !== 'string' || !old.includes('"toolityy-img"')) return list;
  let info: any = {};
  try { info = JSON.parse(old); } catch { /* shown all the same: it may be repaired by hand */ }
  const moved: PhotoDraft = {
    id: newDraftId(), name: String(info.name || 'Montage'), savedAt: String(info.savedAt || new Date().toISOString()),
    width: Number(info.width) || 0, height: Number(info.height) || 0, projectPath: null,
  };
  // The old slot is only emptied once its content is safe elsewhere.
  await rustApi.storeSet(slot(moved.id), old);
  await rustApi.storeSet(INDEX_KEY, [moved, ...list]);
  await rustApi.storeSet(OLD_KEY, '');
  return [moved, ...list];
}

export const listDrafts = () => inTurn(async () => (await readIndex()).sort((a, b) => b.savedAt.localeCompare(a.savedAt)));

export const saveDraft = (draft: PhotoDraft, json: string) => inTurn(async () => {
  await rustApi.storeSet(slot(draft.id), json);
  const list = [draft, ...(await readIndex()).filter((d) => d.id !== draft.id)].sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  await rustApi.storeSet(INDEX_KEY, list.slice(0, MAX_DRAFTS));
  for (const d of list.slice(MAX_DRAFTS)) await rustApi.storeSet(slot(d.id), '');
});

export const readDraft = (id: string) => rustApi.storeGet<string>(slot(id), '');

export const dropDraft = (id: string) => inTurn(async () => {
  const list = await readIndex();
  if (!list.some((d) => d.id === id)) return;
  await rustApi.storeSet(INDEX_KEY, list.filter((d) => d.id !== id));
  await rustApi.storeSet(slot(id), '');
});
