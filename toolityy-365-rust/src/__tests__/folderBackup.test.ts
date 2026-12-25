// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke, convertFileSrc: (s: string) => s, Channel: class {} }));
vi.mock('../api/tauriBridge', () => ({ rustApi: { pickFolder: vi.fn(), photoOpenFolder: vi.fn() } }));
import { rustApi } from '../api/tauriBridge';
import { frequencyText, mountFolderBackup, sameDisk } from '../apps/folderBackup';

const flush = () => vi.advanceTimersByTimeAsync(0);
const plan = {
  id: 'p1', name: 'Docs', sources: ['C:\\Docs'], dest: 'E:\\', freq: 'daily', time: '12:00', weekday: 0, keep: 30, enabled: true, folder: 'S',
  last: { run: 1, success: 0, retryAt: 0, message: 'm', issues: [{ path: 'C:\\Docs\\<b>', error: 'ouvert' }], issueCount: 1 }, place: 'missing', waiting: true
};
let pane: HTMLElement;
let answers: Record<string, any>;
const calls = (c: string) => invoke.mock.calls.filter((x) => x[0] === c).map((x) => x[1]);
const click = async (s: string) => { (pane.querySelector(s) as HTMLElement).click(); await flush(); };

beforeEach(async () => {
  vi.useFakeTimers();
  answers = { backup_state: { plans: [plan], job: null } };
  invoke.mockReset().mockImplementation(async (c: string, a: any) => (typeof answers[c] === 'function' ? answers[c](a) : answers[c]));
  vi.stubGlobal('confirm', vi.fn(() => true));
  document.body.innerHTML = '<div id="p"></div>';
  pane = document.getElementById('p')!;
  await mountFolderBackup(pane, vi.fn());
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('says that it needs Toolityy open, waits for the disk and lists the problems', () => {
  expect(pane.textContent).toContain('quand Toolityy est ouvert');
  expect(pane.textContent).toContain('En attente du disque');
  expect(pane.textContent).toContain('C:\\Docs\\<b> : ouvert');
});

it('creates a backup and warns about the same disk', async () => {
  await click('[data-a=new]');
  vi.mocked(rustApi.pickFolder).mockResolvedValueOnce('D:\\Photos').mockResolvedValueOnce('D:\\Copie');
  await click('[data-add]');
  await click('[data-dest]');
  expect(pane.textContent).toContain('même disque');
  await click('[data-save]');
  expect(calls('backup_save_plan')[0].plan).toMatchObject({ id: '', name: 'Photos', sources: ['D:\\Photos'], dest: 'D:\\Copie', freq: 'daily', keep: 30, enabled: true });
});

it('asks before replacing when restoring', async () => {
  answers.backup_points = { root: 'R', points: [{ seq: 2, at: 2, done: true, added: 1 }, { seq: 1, at: 1, done: true, added: 1 }] };
  answers.backup_browse = { entries: [{ name: 'a.txt', rel: 'Docs/a.txt', dir: false, size: 1, files: 0, modified: 1 }], total: 1 };
  answers.backup_restore = (a: any) => (a.mode === 'ask'
    ? { conflicts: 1, examples: ['X\\a.txt'], restored: 0, skipped: 0, issues: [], message: '' }
    : { conflicts: 0, examples: [], restored: 1, skipped: 0, issues: [], message: '' });
  await click('[data-restore]');
  await click('[data-n]');
  vi.mocked(rustApi.pickFolder).mockResolvedValueOnce('X');
  await click('[data-go]');
  expect(calls('backup_restore').map((x) => x.mode)).toEqual(['ask']);
  await click('[data-m=both]');
  expect(calls('backup_restore')[1]).toEqual({ root: 'R', seq: 2, items: ['Docs/a.txt'], dest: 'X', mode: 'both' });
  expect(pane.textContent).toContain('1 fichier(s) restauré(s)');
});

it('describes the schedule', () => {
  expect(frequencyText({ freq: 'weekly', weekday: 6, time: '08:30', enabled: true })).toBe('Chaque dimanche à 08:30');
  expect([sameDisk(['c:\\a'], 'C:\\b'), sameDisk(['C:\\a'], '\\\\srv\\b'), sameDisk(['C:\\a'], 'E:\\')]).toEqual([true, false, false]);
});
