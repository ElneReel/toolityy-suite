// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
const h = vi.hoisted(() => ({ win: {} as any, screens: [] as any[] }));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => h.win, availableMonitors: async () => h.screens,
  LogicalSize: class { constructor(public width: number, public height: number) {} },
  PhysicalPosition: class { constructor(public x: number, public y: number) {} }
}));
import { effectiveTheme, rememberWindow, themeChoice, themePatch, watchSystemTheme } from '../utils/appearanceSync';

const screen = (x: number, w = 1920, s = 1) => ({ position: { x, y: 0 }, size: { width: w, height: 1080 }, workArea: { position: { x, y: 0 }, size: { width: w, height: 1040 } }, scaleFactor: s });
let on: Record<string, any>;
beforeEach(() => {
  on = {};
  h.screens = [screen(0)];
  h.win = {
    setPosition: vi.fn(), setSize: vi.fn(), maximize: vi.fn(async () => {}), isVisible: async () => true, isMinimized: async () => false, isFullscreen: async () => false, isMaximized: async () => false,
    outerPosition: async () => ({ x: 10, y: 20 }), innerSize: async () => ({ width: 1500, height: 1200 }), scaleFactor: async () => 1.5,
    onResized: async (f: any) => { on.resized = f; return () => {}; }, onMoved: async () => () => {}, onFocusChanged: async (f: any) => { on.focus = f; return () => {}; }
  };
});
const place = (x: object = {}) => ({ x: 100, y: 50, width: 1200, height: 800, maximized: false, ...x });

it('does not change the theme of present users', () => {
  expect(themeChoice({})).toBe('light');
  expect(themeChoice({ dark: true })).toBe('dark');
  expect(themeChoice({ theme: 'girly' })).toBe('girly');
  expect(effectiveTheme({ theme: 'light' }, true)).toBe('light');
  expect(themePatch('system', true)).toEqual({ theme: 'dark', dark: true, followSystem: true });
  expect(themePatch('girly', true)).toEqual({ theme: 'girly', dark: false, followSystem: false });
  expect(effectiveTheme({ theme: 'dark', followSystem: true }, false)).toBe('light');
});
it('follows the computer', () => {
  let fn: any;
  window.matchMedia = (() => ({ matches: false, addEventListener: (_: string, f: any) => { fn = f; }, removeEventListener: () => { fn = null; } })) as any;
  const seen = vi.fn();
  const stop = watchSystemTheme(seen);
  fn({ matches: true });
  expect(seen).toHaveBeenCalledWith(true);
  stop();
  expect(fn).toBeNull();
});
it('puts the window back, but not on a screen that is gone', async () => {
  await rememberWindow({ load: async () => place(), save: async () => {} });
  expect(h.win.setPosition).toHaveBeenCalledWith({ x: 100, y: 50 });
  expect(h.win.setSize).toHaveBeenCalledWith({ width: 1200, height: 800 });
  h.win.setPosition.mockClear();
  await rememberWindow({ load: async () => place({ x: 2500, maximized: true }), save: async () => {} });
  expect(h.win.setPosition).not.toHaveBeenCalled();
  expect(h.win.maximize).toHaveBeenCalledTimes(1);
  await rememberWindow({ load: async () => ({ x: 'a' }), save: async () => {} });
  expect(h.win.setPosition).not.toHaveBeenCalled();
});
it('does not show a hidden window to maximise it', async () => {
  h.win.isVisible = async () => false;
  await rememberWindow({ load: async () => place({ maximized: true }), save: async () => {} });
  expect(h.win.maximize).not.toHaveBeenCalled();
  on.focus({ payload: true });
  expect(h.win.maximize).toHaveBeenCalledTimes(1);
});
it('remembers the place, and the normal size of a maximised window', async () => {
  const save = vi.fn(async () => {});
  await rememberWindow({ load: async () => null, save }, 1);
  on.resized();
  await vi.waitFor(() => expect(save).toHaveBeenLastCalledWith({ x: 10, y: 20, width: 1000, height: 800, maximized: false }));
  h.win.isMaximized = async () => true;
  on.resized();
  await vi.waitFor(() => expect(save).toHaveBeenLastCalledWith({ x: 10, y: 20, width: 1000, height: 800, maximized: true }));
});
