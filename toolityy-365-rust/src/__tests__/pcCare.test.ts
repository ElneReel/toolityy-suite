// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a), convertFileSrc: (s: string) => s }));

import { driveOf, filterFound, mountCleaner, runJob, selectionTotal } from '../apps/pcCare';
import { blockRemoteContent, mailFrameCsp } from '../utils/mailRemoteContent';

const cat = (id: string, extra = {}) => ({ id, group: 'Windows', label: id, hint: '', admin: false, selected: true, blockedBy: null, bytes: 10, files: 1, known: true, ...extra });
const file = (name: string, condition: string) => ({ kind: 'mft' as const, name, folder: 'Photos', size: 1, pos: 1, seq: 1, condition, changed: 0 });
const flush = () => new Promise((r) => setTimeout(r, 0));

// Braces matter: Vitest runs a returned function as clean-up.
beforeEach(() => { invoke.mockReset(); });

describe('pc care', () => {
  it('sums only the selected categories', () => {
    expect(selectionTotal([cat('a'), cat('b')], new Set(['a']))).toEqual({ bytes: 10, files: 1 });
  });

  it('hides overwritten files and searches folders', () => {
    const l = [file('a.jpg', 'good'), file('b.jpg', 'lost')];
    expect(filterFound(l, '', true)).toHaveLength(1);
    expect(filterFound(l, 'photos\\b', false)).toHaveLength(1);
    expect(driveOf('e:\\x')).toBe('E');
    expect(driveOf('\\\\srv\\x')).toBe('');
  });

  it('follows a job to its result and reports its failure', async () => {
    const states = ['running', 'done'];
    invoke.mockImplementation(async (cmd: string) =>
      cmd === 'job_start' ? 'id' : cmd === 'job_status' ? { id: 'id', state: states.shift(), pct: 1, message: '' } : { ok: 1 });
    await expect(runJob('scan', {}, () => {}, 1)).resolves.toEqual({ ok: 1 });
    invoke.mockImplementation(async (cmd: string) => (cmd === 'job_start' ? 'id' : { id: 'id', state: 'error', pct: 1, message: 'Refusé' }));
    await expect(runJob('scan', {}, () => {}, 1)).rejects.toThrow('Refusé');
  });

  it('analyses without deleting, and deletes only after confirmation', async () => {
    invoke.mockImplementation(async (cmd: string) =>
      cmd === 'care_analyze' ? [cat('temp'), cat('cookies:x', { selected: false }), cat('cache:y', { blockedBy: 'Chrome' })] : { bytes: 10, files: 1, skipped: 0, notes: [] });
    const pane = document.createElement('div');
    mountCleaner(pane, () => {});
    (pane.querySelector('[data-go]') as HTMLButtonElement).click();
    await flush();
    const cleaned = () => invoke.mock.calls.filter((c) => c[0] === 'care_clean');
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
    (pane.querySelector('[data-clean]') as HTMLButtonElement).click();
    await flush();
    expect(cleaned()).toHaveLength(0);
    ask.mockReturnValue(true);
    (pane.querySelector('[data-clean]') as HTMLButtonElement).click();
    await flush();
    expect(cleaned()).toEqual([['care_clean', { ids: ['temp'] }]]);
  });
});

describe('reading errors', () => {
  it('are shown instead of an empty list', async () => {
    invoke.mockImplementation(async () => { throw new Error('acces refuse'); });
    const pane = document.createElement('div');
    mountCleaner(pane, () => {});
    (pane.querySelector('[data-v=startup]') as HTMLButtonElement).click();
    await flush();
    expect(pane.textContent).toContain('acces refuse');
  });
});

describe('remote content in mails', () => {
  it('removes every kind of remote load', () => {
    const r = blockRemoteContent(`<style>@import "https://t.co/a.css"; p{background:url(https://t.co/1)}</style>
      <img src=https://t.co/2><img src='//t.co/3'><img src="data:image/png;base64,AA" srcset="https://t.co/4 2x">
      <table background="http://t.co/5"></table><video poster="https://t.co/6"><source src="https://t.co/7"></video>
      <div style="background-image:url('https://t.co/8')">x</div><a href="https://ok.example/">lien</a>`);
    expect(r.html).not.toContain('t.co');
    expect(r.html).toContain('https://ok.example/');
    expect(r.html).toContain('data:image/png');
    expect(r.blocked).toBe(9);
  });

  it('leaves a clean mail alone and enforces the block with a policy', () => {
    expect(blockRemoteContent('<p>Bonjour <b>vous</b></p>')).toEqual({ html: '<p>Bonjour <b>vous</b></p>', blocked: 0 });
    expect(mailFrameCsp(false)).not.toContain('http');
    expect(mailFrameCsp(true)).toContain('https:');
  });
});
