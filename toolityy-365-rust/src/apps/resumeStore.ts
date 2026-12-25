import { rustApi } from '../api/tauriBridge';

/** Where each video was left. Kept on this computer only. */
export interface ResumeData { on: boolean; items: Record<string, { t: number; d: number; at: number }> }

const KEY = 'media_resume';
const MAX = 300;
/** Shorter videos and the first seconds are not worth resuming. */
export const MIN_DURATION = 60;
const MIN_POSITION = 10;

/** Close enough to the end to count as watched: credits, not a scene. */
export const isFinished = (t: number, d: number) => d - t < Math.max(15, Math.min(d * 0.05, 120));

/** Null: nothing to change (too early, too short). */
export function withPosition(data: ResumeData, path: string, t: number, d: number, now = Date.now()): ResumeData | null {
  if (!data.on || !(d >= MIN_DURATION) || !(t > MIN_POSITION)) return null;
  const items = { ...data.items };
  if (isFinished(t, d)) delete items[path];
  else items[path] = { t: Math.round(t * 10) / 10, d: Math.round(d), at: now };
  const keys = Object.keys(items);
  if (keys.length > MAX) keys.sort((a, b) => items[a].at - items[b].at).slice(0, keys.length - MAX).forEach((k) => delete items[k]);
  return { on: true, items };
}

async function load(): Promise<ResumeData> {
  const raw = await rustApi.storeGet<ResumeData | null>(KEY, null).catch(() => null);
  return { on: raw?.on !== false, items: raw?.items && typeof raw.items === 'object' ? raw.items : {} };
}

// One change at a time, always from what is stored: another window may be playing too.
let queue: Promise<unknown> = Promise.resolve();
function change(fn: (d: ResumeData) => ResumeData | null): Promise<void> {
  const run = queue.then(async () => {
    const next = fn(await load());
    if (next) await rustApi.storeSet(KEY, next);
  });
  queue = run.catch(() => {});
  return run;
}

export const resumeStore = {
  isOn: async () => (await load()).on,
  /** Position to resume from, 0 when there is none. */
  get: async (path: string): Promise<number> => {
    const d = await load();
    const it = d.items[path];
    return d.on && it && Number.isFinite(it.t) && it.t > MIN_POSITION ? it.t : 0;
  },
  save: (path: string, t: number, d: number) => change((data) => withPosition(data, path, t, d)).catch(() => {}),
  forget: (path: string) => change((data) => {
    if (!(path in data.items)) return null;
    const items = { ...data.items };
    delete items[path];
    return { ...data, items };
  }).catch(() => {}),
  /** Switching off also stops using what is stored; it is kept until cleared. */
  setOn: (on: boolean) => change((data) => ({ ...data, on })),
  clear: () => change((data) => ({ ...data, items: {} }))
};
