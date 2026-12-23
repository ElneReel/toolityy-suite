// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';

let handler: (e: { preventDefault: () => void }) => Promise<void>;
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ onCloseRequested: async (h: typeof handler) => { handler = h; return () => {}; } })
}));
import { installCloseGuard, mayClose } from '../utils/closeGuard';

const src = (label: string, unsaved: boolean | undefined) => ({ label, isUnsaved: () => unsaved });

it('closes without a question when nothing is unsaved', async () => {
  window.confirm = vi.fn(async () => false) as any;
  expect(await mayClose([src('Documents', false), src('Tableur', undefined)])).toBe(true);
  expect(window.confirm).not.toHaveBeenCalled();
});

it('names what is unsaved, once, and keeps the window when refused', async () => {
  let answer!: (v: boolean) => void;
  window.confirm = vi.fn(() => new Promise<boolean>((r) => { answer = r; })) as any;
  await installCloseGuard([src('Documents', true), src('Tableur', false), src('Diaporama', true)]);
  const first = { preventDefault: vi.fn() }, second = { preventDefault: vi.fn() };
  const p = handler(first);
  await handler(second);
  expect(second.preventDefault).toHaveBeenCalled();
  answer(false);
  await p;
  expect(first.preventDefault).toHaveBeenCalled();
  expect(window.confirm).toHaveBeenCalledOnce();
  const msg = (window.confirm as any).mock.calls[0][0];
  expect(msg).toContain('• Documents\n• Diaporama');
  expect(msg).not.toContain('Tableur');
});

it('never makes the window impossible to close', async () => {
  const broken = { label: 'X', isUnsaved: () => { throw new Error('x'); }, flush: () => { throw new Error('y'); } };
  window.confirm = vi.fn(async () => { throw new Error('dialog'); }) as any;
  expect(await mayClose([broken])).toBe(true);
  expect(await mayClose([broken, src('Documents', true)])).toBe(true);
  expect(window.confirm).toHaveBeenCalledOnce();
});
