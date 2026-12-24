import { getCurrentWindow } from '@tauri-apps/api/window';

export interface UnsavedSource {
  label: string;
  isUnsaved: () => boolean | undefined;
  /** Writes the draft that is waiting for its delay. */
  flush?: () => void;
}

/** Answers false when the user wants to keep the window. An error always lets it close. */
export async function mayClose(sources: UnsavedSource[]): Promise<boolean> {
  const unsaved: string[] = [];
  for (const s of sources) {
    try { s.flush?.(); } catch { /* the other applications still have to be checked */ }
    try { if (s.isUnsaved()) unsaved.push(s.label); } catch { /* same */ }
  }
  if (!unsaved.length) return true;
  try {
    return await window.confirm(`Modifications non enregistrées dans un fichier :\n\n• ${unsaved.join('\n• ')}\n\nFermer quand même ?`);
  } catch {
    return true;
  }
}

/** Tauri closes the window itself (destroy) once the listener has answered. */
/** `keepRunning` hides the window instead of closing it when it answers true. */
export async function installCloseGuard(sources: UnsavedSource[], keepRunning?: () => Promise<boolean>): Promise<void> {
  let asking = false;
  await getCurrentWindow().onCloseRequested(async (event) => {
    if (asking) return event.preventDefault();
    asking = true;
    try {
      if (!await mayClose(sources)) event.preventDefault();
      else if (keepRunning && await keepRunning().catch(() => false)) event.preventDefault();
    } finally {
      asking = false;
    }
  });
}