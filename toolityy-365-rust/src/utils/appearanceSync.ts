/**
 * Light/dark theme that follows the computer, and place of the main window.
 * Only the core window API is used, no plugin. Moving and resizing need
 * core:window:allow-set-position, allow-set-size and allow-maximize.
 */
import { availableMonitors, getCurrentWindow, LogicalSize, PhysicalPosition } from '@tauri-apps/api/window';
import type { SuiteThemeMode } from './girlyIcons';

// ---------------------------------------------------------------- theme

export type ThemeChoice = SuiteThemeMode | 'system';
/** `theme` and `dark` always hold a real theme, so that an older version can read them. */
export interface ThemeSettings { theme?: SuiteThemeMode; dark?: boolean; followSystem?: boolean }

const darkQuery = () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null);
export const systemIsDark = (): boolean => Boolean(darkQuery()?.matches);

/** What is ticked in the settings. Without `followSystem`, the present choice is unchanged. */
export function themeChoice(s: ThemeSettings): ThemeChoice {
  if (s.followSystem === true) return 'system';
  return s.theme === 'light' || s.theme === 'dark' || s.theme === 'girly' ? s.theme : s.dark ? 'dark' : 'light';
}

export function effectiveTheme(s: ThemeSettings, dark = systemIsDark()): SuiteThemeMode {
  const c = themeChoice(s);
  return c === 'system' ? (dark ? 'dark' : 'light') : c;
}

/** Fields to write in the settings for a choice. */
export function themePatch(choice: ThemeChoice, dark = systemIsDark()): Required<ThemeSettings> {
  const theme: SuiteThemeMode = choice === 'system' ? (dark ? 'dark' : 'light') : choice;
  return { theme, dark: theme === 'dark', followSystem: choice === 'system' };
}

/** Calls back each time the computer changes. Returns the function that stops it. */
export function watchSystemTheme(onChange: (dark: boolean) => void): () => void {
  const q = darkQuery();
  if (!q) return () => {};
  const fn = (e: MediaQueryListEvent) => onChange(e.matches);
  q.addEventListener('change', fn);
  return () => q.removeEventListener('change', fn);
}

// ---------------------------------------------------------------- window

/** Position in real pixels, size in logical ones: it stays right on a screen with another zoom. */
export interface WindowPlace { x: number; y: number; width: number; height: number; maximized: boolean }
export interface ScreenArea { x: number; y: number; width: number; height: number; scale: number }

/** A part of the title bar wide enough to be grabbed must be on a screen. */
export function screenFor(p: WindowPlace, screens: ScreenArea[]): ScreenArea | null {
  return screens.find((s) => {
    const seen = Math.min(p.x + p.width * s.scale, s.x + s.width) - Math.max(p.x, s.x);
    return seen >= 160 && p.y >= s.y - 10 && p.y <= s.y + s.height - 60;
  }) || null;
}

const isPlace = (v: any): v is WindowPlace =>
  Boolean(v) && ['x', 'y', 'width', 'height'].every((k) => Number.isFinite(v[k])) && v.width >= 200 && v.height >= 150;

export interface WindowStore {
  load(): Promise<unknown>;
  save(place: WindowPlace): Promise<unknown>;
}

/** Puts the window back where it was, then remembers its place. For the main window only. */
export async function rememberWindow(store: WindowStore, delayMs = 600): Promise<() => void> {
  const win = getCurrentWindow();
  const saved = await store.load().catch(() => null);
  let last: WindowPlace | null = isPlace(saved) ? { x: saved.x, y: saved.y, width: saved.width, height: saved.height, maximized: Boolean(saved.maximized) } : null;
  const stops: (() => void)[] = [];

  if (last) {
    try {
      const screens = (await availableMonitors()).map((m) => {
        const area = m.workArea?.size?.width ? m.workArea : { position: m.position, size: m.size };
        return { x: area.position.x, y: area.position.y, width: area.size.width, height: area.size.height, scale: m.scaleFactor || 1 };
      });
      const s = screenFor(last, screens);
      if (s) {
        await win.setPosition(new PhysicalPosition(Math.round(last.x), Math.round(last.y)));
        await win.setSize(new LogicalSize(Math.round(Math.min(last.width, s.width / s.scale)), Math.round(Math.min(last.height, s.height / s.scale))));
      }
      if (last.maximized) {
        // Maximising a hidden window (start near the clock) would show it.
        if (await win.isVisible()) await win.maximize();
        else {
          let done = false;
          stops.push(await win.onFocusChanged((e) => { if (e.payload && !done) { done = true; void win.maximize().catch(() => {}); } }));
        }
      }
    } catch (err) { console.warn('Window place not restored:', err); }
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const note = async () => {
    try {
      if (await win.isMinimized() || await win.isFullscreen() || !await win.isVisible()) return;
      const maximized = await win.isMaximized();
      let next: WindowPlace;
      if (maximized && last) next = { ...last, maximized };
      else {
        const [pos, size, scale] = await Promise.all([win.outerPosition(), win.innerSize(), win.scaleFactor()]);
        next = { x: pos.x, y: pos.y, width: Math.round(size.width / scale), height: Math.round(size.height / scale), maximized };
      }
      if (JSON.stringify(next) === JSON.stringify(last)) return;
      await store.save(next);
      last = next;
    } catch (err) { console.warn('Window place not saved:', err); }
  };
  const later = () => { clearTimeout(timer); timer = setTimeout(() => void note(), delayMs); };
  stops.push(await win.onResized(later), await win.onMoved(later));
  return () => { clearTimeout(timer); stops.forEach((s) => s()); };
}
