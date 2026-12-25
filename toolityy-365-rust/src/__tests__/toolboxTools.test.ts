// @vitest-environment jsdom
// @ts-expect-error the project has no Node type definitions
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => new Proxy({} as Record<string, any>, {
  get(target, key: string) {
    if (!target[key]) target[key] = vi.fn(async () => undefined);
    return target[key];
  }
}));
vi.mock('../api/tauriBridge', () => ({ rustApi: api }));
vi.mock('../apps/pcCare', () => ({ mountCleaner: vi.fn(), mountRecovery: vi.fn(), mountSystemImage: vi.fn() }));
vi.mock('../apps/folderBackup', () => ({ mountFolderBackup: vi.fn() }));

import { extractChecksum, genPassword, mountRustToolbox, parentFolder, removeFromDiskReport, webAddress } from '../apps/toolbox';
import { buildVCard, qrGenerator } from '../utils/qr';

const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
let root: HTMLElement;
let toast: ReturnType<typeof vi.fn>;
const q = <T extends HTMLElement = HTMLElement>(s: string) => root.querySelector(s) as T;
const type = (s: string, v: string) => { q<HTMLInputElement>(s).value = v; q(s).dispatchEvent(new Event('input')); };
const click = async (s: string) => { q(s).click(); await flush(); };
const open = async (tab: string) => { await click(`[data-tb="${tab}"]`); };

const proc = (pid: number, name: string, critical = false) => ({ pid, name, cpu: 1, memoryBytes: 1000, status: 'Run', critical });

beforeEach(async () => {
  vi.useFakeTimers();
  for (const k of Object.keys(api)) api[k].mockReset().mockResolvedValue(undefined);
  api.storeGet.mockResolvedValue([]);
  api.readClipboard.mockResolvedValue('');
  api.getTaskManager.mockResolvedValue({
    hostname: 'pc', platform: 'Windows', cpuModel: 'x', cpuCores: 4, cpuUsagePct: 5, memPct: 10, usedMem: 1, totalMem: 2,
    uptimeSec: 10, processCount: 2, gpus: [], disks: [], processes: [proc(1, 'lsass.exe', true), proc(2, 'notepad.exe')]
  });
  vi.stubGlobal('confirm', vi.fn(() => true));
  HTMLCanvasElement.prototype.getContext = (() => null) as any;
  document.body.innerHTML = '<div id="r" class="active"></div>';
  root = document.getElementById('r')!;
  toast = vi.fn();
  mountRustToolbox(root, { showToast: toast });
  await flush();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('vault', () => {
  const entry = { id: 'v1', title: 'Banque', category: 'Perso', username: 'moi', url: 'https://b.fr', password: 'secret!', notes: 'note' };
  beforeEach(async () => {
    api.vaultHasPin.mockResolvedValue(true);
    api.vaultVerifyPin.mockResolvedValue(true);
    api.vaultList.mockResolvedValue([entry, { ...entry, id: 'v2', title: 'Wifi' }]);
    api.copySecret.mockResolvedValue(30);
    await open('vault');
    type('#vPinInput', '1234');
    await click('#vPinBtn');
  });

  it('copies a password through the private path only', async () => {
    await click('[data-vc-p="v1"]');
    expect(api.copySecret).toHaveBeenCalledWith('secret!');
    expect(api.copyText).not.toHaveBeenCalled();
  });

  it('edits an entry in place and keeps an unknown category', async () => {
    await click('[data-vc-e="v1"]');
    expect(q<HTMLSelectElement>('#vCat').value).toBe('Perso');
    type('#vPass', 'nouveau');
    await click('#vSaveBtn');
    expect(api.vaultSave).toHaveBeenCalledWith({ ...entry, password: 'nouveau' });
    expect(q('#vCancelBtn')).toBeNull();
  });

  it('keeps the form while searching and revealing', async () => {
    type('#vTitle', 'en cours');
    type('#vSearch', 'wifi');
    expect(root.querySelectorAll('[data-vc-p]')).toHaveLength(1);
    await click('[data-vc-eye="v2"]');
    expect(q('#vList').textContent).toContain('secret!');
    expect(q<HTMLInputElement>('#vTitle').value).toBe('en cours');
    vi.advanceTimersByTime(10_000);
    expect(q('#vList').textContent).not.toContain('secret!');
  });

  it('gives the form back after the lock, and typing delays the lock', async () => {
    await click('[data-vc-e="v1"]');
    await vi.advanceTimersByTimeAsync(170_000);
    q<HTMLTextAreaElement>('#vNotes').value = 'en cours';
    q('#vNotes').dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(170_000);
    expect(q('#vNotes')).not.toBeNull();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(q('#vNotes')).toBeNull();
    expect(root.innerHTML).not.toContain('secret!');
    type('#vPinInput', '1234');
    await click('#vPinBtn');
    expect(q<HTMLTextAreaElement>('#vNotes').value).toBe('en cours');
    await click('#vSaveBtn');
    expect(api.vaultSave).toHaveBeenCalledWith({ ...entry, notes: 'en cours' });
  });

  it('shows two-factor codes, copies them privately and never sends an unchanged key', async () => {
    api.vaultList.mockResolvedValue([{ ...entry, has_totp: true }]);
    api.vaultTotpCodes.mockResolvedValue([{ id: 'v1', code: '287082', period: 30, leftMs: 5000 }]);
    await open('vault');
    expect(q('[data-totp="v1"]').textContent).toContain('287 082');
    await click('[data-vc-t="v1"]');
    expect(api.copySecret).toHaveBeenLastCalledWith('287082');
    expect(api.copyText).not.toHaveBeenCalled();
    await click('[data-vc-e="v1"]');
    await click('#vSaveBtn');
    expect('totp' in api.vaultSave.mock.calls[0][0]).toBe(false);
    await click('[data-vc-e="v1"]');
    await click('#vTotpDrop');
    await click('#vSaveBtn');
    expect(api.vaultSave.mock.calls[1][0].totp).toBe('');
    type('#vTitle', 'Neuf'); type('#vPass', 'p'); type('#vTotp', 'GEZD GNBV');
    q<HTMLSelectElement>('#vDigits').value = '8';
    await click('#vSaveBtn');
    expect(api.vaultSave.mock.calls[2][0].totp).toBe('otpauth://totp/Neuf?secret=GEZD%20GNBV&algorithm=SHA1&digits=8&period=30');
  });

  it('opens an address only after showing its domain', async () => {
    vi.mocked(confirm).mockReturnValueOnce(false);
    await click('[data-vc-url="v1"]');
    expect(vi.mocked(confirm).mock.calls[0][0]).toContain('b.fr');
    expect(api.openExternal).not.toHaveBeenCalled();
    await click('[data-vc-url="v1"]');
    expect(api.openExternal).toHaveBeenCalledWith('https://b.fr/');
  });

  it('explains the risk before opening a filled vault nobody can vouch for', async () => {
    await click('#vLockNowBtn');
    api.vaultSetPin.mockRejectedValueOnce('VAULT_NO_PROOF').mockResolvedValue(true);
    await click('#vForgot');
    type('#vPinInput', '5678');
    await click('#vPinBtn');
    expect(vi.mocked(confirm).mock.calls[0][0]).toContain('rien ne permet de vérifier');
    expect(api.vaultSetPin.mock.calls).toEqual([['5678', true], ['5678', true, true]]);
    expect(q('#vTitle')).not.toBeNull();
  });

  it('asks twice for the backup password', async () => {
    await click('#vExp');
    type('#vBkPass', 'motdepasse'); type('#vBkPass2', 'autrechose');
    await click('#vBkGo');
    expect(api.vaultExport).not.toHaveBeenCalled();
    api.saveFilePath.mockResolvedValue('C:\\c.t365enc'); api.vaultExport.mockResolvedValue(2);
    type('#vBkPass2', 'motdepasse');
    await click('#vBkGo');
    expect(api.vaultExport).toHaveBeenCalledWith('C:\\c.t365enc', 'motdepasse');
  });
});

describe('files', () => {
  it('refuses to lock a file when the two passwords differ', async () => {
    api.pickFile.mockResolvedValue(['C:\\a.pdf']); api.saveFilePath.mockResolvedValue('C:\\a.t365enc'); api.encryptDiskFile.mockResolvedValue(10);
    await open('crypto');
    await click('#crPick');
    type('#crPass', 'motdepasse'); type('#crPass2', 'motdepase');
    await click('#crEnc');
    expect(api.encryptDiskFile).not.toHaveBeenCalled();
    type('#crPass2', 'motdepasse');
    await click('#crEnc');
    expect(api.encryptDiskFile).toHaveBeenCalled();
    expect(q('#crSt').textContent).toContain('C:\\a.pdf');
    expect(api.trashItem).not.toHaveBeenCalled();
  });

  it('keeps the copies that could not be removed in the list', async () => {
    const f = (p: string) => ({ path: p, name: p, size: 10 });
    api.pickFolder.mockResolvedValue('C:\\d');
    api.scanDuplicates.mockResolvedValue({ folderPath: 'C:\\d', scannedFiles: 3, totalBytes: 30, reclaimableBytes: 20, elapsedMs: 1, truncated: true, groups: [{ hash: 'h', size: 10, files: [f('a'), f('b'), f('c')] }] });
    api.trashDuplicates.mockResolvedValue({ trashed: ['b'], errors: [{ path: 'c', error: 'verrouillé' }] });
    await open('dups');
    await click('#dupBtn');
    expect(q('#dupOut').textContent).toContain('Analyse partielle');
    await click('#dupCleanAllBtn');
    expect(api.trashDuplicates).toHaveBeenCalledWith([{ keep: 'a', remove: ['b', 'c'] }]);
    expect(root.querySelectorAll('.dup-row')).toHaveLength(2);
    expect(q('#tbPane-dups').textContent).toContain('verrouillé');
  });

  it('asks again before erasing on a disk without a recycle bin', async () => {
    const f = (p: string) => ({ path: p, name: p, size: 10 });
    api.pickFolder.mockResolvedValue('E:\\d');
    api.scanDuplicates.mockResolvedValue({ folderPath: 'E:\\d', scannedFiles: 2, totalBytes: 20, reclaimableBytes: 10, elapsedMs: 1, groups: [{ hash: 'h', size: 10, files: [f('a'), f('b')] }] });
    api.trashDuplicates.mockResolvedValue({ trashed: [], no_bin: ['b'], errors: [] });
    await open('dups');
    await click('#dupBtn');
    vi.mocked(confirm).mockReturnValueOnce(true).mockReturnValueOnce(false);
    await click('#dupCleanAllBtn');
    expect(api.trashDuplicates).toHaveBeenCalledTimes(1);
    expect(vi.mocked(confirm).mock.calls[1][0]).toContain('SUPPRESSION DÉFINITIVE');
    expect(root.querySelectorAll('.dup-row')).toHaveLength(2);
    api.trashItem.mockRejectedValue('SANS_CORBEILLE : x');
    api.erasePermanently.mockResolvedValue({ deleted: 1, errors: [] });
    await click('[data-dt="b"]');
    expect(api.erasePermanently).toHaveBeenCalledWith('b');
  });

  it('leaves unticked files out of a rename', async () => {
    api.pickFolder.mockResolvedValue('C:\\d');
    api.listFolderRename.mockResolvedValue(['a.jpg', 'b.jpg'].map((name) => ({ name, path: 'C:\\d\\' + name, ext: 'jpg', size: 1 })));
    api.executeRename.mockResolvedValue([{ ok: true }]);
    await open('rename');
    await click('#rnPick');
    type('#rnPre', 'x_');
    await click('[data-rn="0"]');
    await click('#rnGo');
    expect(api.executeRename.mock.calls[0][0]).toEqual([{ from: 'C:\\d\\b.jpg', to: 'C:\\d\\x_b.jpg' }]);
  });

  it('shows the state of the copy history and the texts that were cut', async () => {
    api.clipState.mockResolvedValue({ recording: true, items: [{ id: 'c', text: 'abc', pinned: false, at: '2026-01-01', fullLength: 60000 }] });
    await open('clip');
    expect(q('#clList').textContent).toContain('Texte coupé');
    q<HTMLInputElement>('#clOn').checked = false;
    q('#clOn').dispatchEvent(new Event('change'));
    await flush();
    expect(api.clipSetRecording).toHaveBeenCalledWith(false);
    expect(q('#tbPane-clip').textContent).toContain('Enregistrement arrêté');
  });

  it('shows a duplicate scan that fails', async () => {
    api.pickFolder.mockResolvedValue('C:\\Windows'); api.scanDuplicates.mockRejectedValue('refusé');
    await open('dups');
    await click('#dupBtn');
    expect(q('#dupOut').textContent).toContain('refusé');
  });

  it('reports real rename results and can undo them', async () => {
    api.pickFolder.mockResolvedValue('C:\\d');
    api.listFolderRename.mockResolvedValue(['i10.jpg', 'i2.jpg'].map((name) => ({ name, path: 'C:\\d\\' + name, ext: 'jpg', size: 1 })));
    api.executeRename.mockResolvedValue([{ ok: true }, { ok: false, error: 'pris' }]);
    await open('rename');
    await click('#rnPick');
    type('#rnPre', 'x_');
    await click('#rnGo');
    expect(api.executeRename.mock.calls[0][0][0]).toEqual({ from: 'C:\\d\\i2.jpg', to: 'C:\\d\\x_i2.jpg' });
    expect(q('#tbPane-rename').textContent).toContain('1 sur 2');
    expect(q('#tbPane-rename').textContent).toContain('i10.jpg : pris');
    api.executeRename.mockResolvedValue([{ ok: true }]);
    await click('#rnUndo');
    expect(api.executeRename.mock.calls[1][0]).toEqual([{ from: 'C:\\d\\x_i2.jpg', to: 'C:\\d\\i2.jpg' }]);
    expect(q('#rnUndo')).toBeNull();
  });

  it('keeps in the shredder list what could not be destroyed', async () => {
    api.pickFile.mockResolvedValue(['C:\\a', 'C:\\b']);
    api.shredFileSecure.mockImplementation(async (p: string) => { if (p === 'C:\\b') throw 'ouvert'; return true; });
    await open('shred');
    await click('#shPick');
    expect(q<HTMLButtonElement>('#shGo').disabled).toBe(true);
    q<HTMLInputElement>('#shAck').checked = true; q('#shAck').dispatchEvent(new Event('change'));
    await click('#shGo');
    expect(q('#shList').textContent).toContain('C:\\b');
    expect(q('#shList').textContent).not.toContain('C:\\a');
    expect(q('#shSt').textContent).toContain('ouvert');
  });

  it('never calls a file authentic on MD5 alone', async () => {
    const md5 = 'a'.repeat(32);
    api.pickFile.mockResolvedValue(['C:\\a']); api.hashDiskFile.mockResolvedValue({ name: 'a', size: 1, hashes: { md5, sha256: 'b'.repeat(64) } });
    await open('hash');
    await click('#hsPick');
    type('#hsExp', `MD5: ${md5.toUpperCase()}`);
    expect(q('#hsOut').textContent).toContain('peut être imité');
    type('#hsExp', 'abc');
    expect(q('#hsOut').textContent).toContain('non reconnu');
    api.hashDiskFile.mockRejectedValue('occupé');
    await click('#hsPick');
    expect(q('#hsOut').textContent).toContain('occupé');
  });
});

describe('monitor', () => {
  it('protects Windows processes and keeps the search while refreshing', async () => {
    expect(q('[data-kill-pid="1"]')).toBeNull();
    const calls = api.getTaskManager.mock.calls.length;
    q('#tmSearch').focus();
    type('#tmSearch', 'note');
    expect(api.getTaskManager.mock.calls.length).toBe(calls);
    expect(document.activeElement?.id).toBe('tmSearch');
    await vi.advanceTimersByTimeAsync(4000);
    expect(api.getTaskManager.mock.calls.length).toBeGreaterThan(calls);
    expect(q<HTMLInputElement>('#tmSearch').value).toBe('note');
    expect(document.activeElement?.id).toBe('tmSearch');
    await click('[data-kill-pid="2"]');
    expect(api.killProcess).toHaveBeenCalledWith(2, 'notepad.exe');
  });

  it('resumes after the toolbox was off screen', async () => {
    root.classList.remove('active');
    await vi.advanceTimersByTimeAsync(10_000);
    const calls = api.getTaskManager.mock.calls.length;
    root.classList.add('active');
    await vi.advanceTimersByTimeAsync(4000);
    expect(api.getTaskManager.mock.calls.length).toBeGreaterThan(calls);
  });
});

describe('helpers', () => {
  it('updates the disk report after a deletion', () => {
    const r: any = {
      folderPath: 'D:\\', totalBytes: 100, fileCount: 2, byCategory: [],
      topSubfolders: [{ name: 'v', path: 'D:\\v', bytes: 60, pct: 60 }, { name: '(Fichiers à la racine)', path: 'D:\\', bytes: 40, pct: 40 }],
      largestFiles: [{ path: 'D:\\v\\a.mp4', bytes: 50 }, { path: 'D:\\b.iso', bytes: 40 }]
    };
    removeFromDiskReport(r, 'D:\\v\\a.mp4');
    removeFromDiskReport(r, 'D:\\b.iso');
    expect([r.totalBytes, r.fileCount, r.topSubfolders[0].bytes, r.topSubfolders[1].bytes]).toEqual([10, 0, 10, 0]);
  });

  it('makes passwords of the asked kind and refuses odd addresses', () => {
    for (let i = 0; i < 50; i++) {
      expect(genPassword({ length: 20, symbols: false, readable: false })).toMatch(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)[A-Za-z0-9]{20}$/);
      expect(genPassword({ length: 12, symbols: true, readable: true })).toMatch(/^[^0O1Il-]{4}(-[^0O1Il-]{4}){2}$/);
    }
    expect(webAddress('site.fr/login')?.href).toBe('https://site.fr/login');
    expect([webAddress('javascript:alert(1)'), webAddress('file:///c:/a.exe'), webAddress('note libre')]).toEqual([null, null, null]);
  });

  it('finds parent folders and checksums', () => {
    expect(parentFolder('C:\\Users\\x')).toBe('C:\\Users');
    expect(parentFolder('C:\\Users')).toBe('C:\\');
    expect(parentFolder('C:\\')).toBeNull();
    expect(extractChecksum(`${'0a'.repeat(32)}  file.iso`)).toBe('0a'.repeat(32));
    expect(extractChecksum('0a'.repeat(33))).toBe('');
  });

  it('writes accents in UTF-8 and a complete contact card', () => {
    (window as any).qrcode = new Function(readFileSync('public/vendor/qrcode.js', 'utf8') + '\nreturn qrcode;')();
    expect(qrGenerator().stringToBytes('é')).toEqual([0xc3, 0xa9]);
    const qr = qrGenerator()(0, 'M');
    qr.addData('x'.repeat(3000), 'Byte');
    expect(() => qr.make()).toThrow();
    expect(buildVCard('Camille Le Goff; X', '+33 6 12', '').split('\r\n').slice(2, 5))
      .toEqual(['N:X;Camille Le Goff\\;;;;', 'FN:Camille Le Goff\\; X', 'TEL;TYPE=CELL:+33612']);
  });
});
