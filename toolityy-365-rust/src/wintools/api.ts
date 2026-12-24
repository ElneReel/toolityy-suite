/// <reference types="vite/client" />
import { invoke } from '@tauri-apps/api/core';

export interface ToolHotkey { action: string; keys: string; default: string; taken: boolean; duplicateOf: string | null }
export interface ToolState { id: string; enabled: boolean; hotkeys: ToolHotkey[]; opts: Record<string, unknown> | null }
export interface WinToolsState {
  available: boolean; background: boolean; autostart: boolean; powerToys: boolean;
  /** False when another copy of the program runs the tools. */
  running: boolean;
  tools: ToolState[];
}
export interface Selection { tool: string; verb: string; files: string[] }
export interface ToolConfig { enabled: boolean; hotkeys: Record<string, string>; opts: Record<string, unknown> | null }

export const wt = {
  state: () => invoke<WinToolsState>('wt_state'),
  setTool: (id: string, config: ToolConfig) => invoke<WinToolsState>('wt_set_tool', { id, config }),
  setGeneral: (background: boolean, autostart: boolean) => invoke<WinToolsState>('wt_set_general', { background, autostart }),
  run: (id: string, action: string) => invoke<void>('wt_run', { id, action }),
  call: <T = unknown>(tool: string, method: string, args: unknown = {}) => invoke<T>('wt_call', { tool, method, args }),
  keepRunning: () => invoke<boolean>('wt_keep_running'),
  quit: () => invoke<void>('wt_quit'),
  /** Files chosen in the Explorer for this tool, once. */
  takeSelection: (tool: string) => invoke<Selection | null>('wt_take_selection', { tool })
};

export const configOf = (t: ToolState): ToolConfig => ({
  enabled: t.enabled,
  hotkeys: Object.fromEntries(t.hotkeys.filter((h) => h.keys !== h.default).map((h) => [h.action, h.keys])),
  opts: t.opts
});

/** What a tool page receives. */
export interface ToolCtx {
  id: string;
  /** Saved options, never null. */
  opts: Record<string, any>;
  /** Saves some options; the running tool follows at once. */
  setOpts: (patch: Record<string, unknown>) => Promise<void>;
  call: <T = unknown>(method: string, args?: unknown) => Promise<T>;
  run: (action: string) => Promise<void>;
  toast: (msg: string) => void;
}

/** A file src/wintools/tools/<id>.ts may export any of these. */
export interface ToolModule {
  /** Settings shown when the tool is unfolded. */
  options?: (host: HTMLElement, ctx: ToolCtx) => void | Promise<void>;
  /** Content of its own window: panel.html?tool=<id>. */
  panel?: (host: HTMLElement, ctx: ToolCtx) => void | Promise<void>;
}

const modules = import.meta.glob<ToolModule>('./tools/*.ts');
export const loadTool = async (id: string): Promise<ToolModule> => (await modules[`./tools/${id}.ts`]?.()) ?? {};

export const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m] || m));

export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const NAMES: Record<string, string> = {
  Space: 'Space', Enter: 'Enter', Tab: 'Tab', Escape: 'Esc', Backspace: 'Backspace', Insert: 'Insert', Delete: 'Delete', Home: 'Home', End: 'End',
  PageUp: 'PageUp', PageDown: 'PageDown', ArrowLeft: 'Left', ArrowUp: 'Up', ArrowRight: 'Right', ArrowDown: 'Down', PrintScreen: 'PrintScreen', Pause: 'Pause'
};

/** "Win+Alt+C" from a key press, '' while only modifiers are held. Follows the Rust names in hotkey.rs. */
export function comboFromEvent(e: Pick<KeyboardEvent, 'key' | 'code' | 'keyCode' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>): string {
  if (['Meta', 'OS', 'Control', 'Alt', 'AltGraph', 'Shift'].includes(e.key)) return '';
  let key = NAMES[e.code] || NAMES[e.key] || '';
  if (!key && /^Numpad\d$/.test(e.code)) key = 'Num' + e.code.slice(6);
  if (!key && /^F\d{1,2}$/.test(e.key)) key = e.key;
  // keyCode is the Windows key code: it follows the keyboard layout, unlike `code`.
  if (!key && ((e.keyCode >= 48 && e.keyCode <= 57) || (e.keyCode >= 65 && e.keyCode <= 90))) key = String.fromCharCode(e.keyCode);
  if (!key && e.keyCode > 0 && e.keyCode < 255) key = `VK${e.keyCode}`;
  if (!key) return '';
  return [e.metaKey && 'Win', e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', key].filter(Boolean).join('+');
}
