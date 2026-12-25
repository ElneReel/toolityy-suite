import { isTauriRuntime, rustApi } from '../api/tauriBridge';

/** Files dropped on the window by the system, given to the right part of the page. */
export interface FileDropHost {
  /** Pages that already listen to these drops themselves. */
  ignore(): boolean;
  overlay(on: boolean): void;
  /** Message being written, if any. */
  attach(): ((paths: string[]) => void) | null;
  open(path: string): Promise<void>;
  showToast(msg: string): void;
}

/** Areas that wait for an ordinary drop of the page. */
const ZONES = '[data-dropzone], .rme-ed, iframe[src*="daw"]';

async function asFiles(paths: string[]): Promise<{ data: DataTransfer; big: string[] }> {
  const data = new DataTransfer();
  const big: string[] = [];
  for (const p of paths) {
    const f = await rustApi.readFileDirect(p);
    if (!f.base64 && f.size) { big.push(f.name); continue; }
    data.items.add(new File([Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0))], f.name));
  }
  return { data, big };
}

export function bindFileDrops(h: FileDropHost): void {
  if (!isTauriRuntime()) return;
  const drop = async (paths: string[], x: number, y: number) => {
    const zone = document.elementFromPoint(x, y)?.closest<HTMLElement>(ZONES);
    const attach = h.attach();
    if (attach && !zone) return attach(paths);
    if (!zone) { for (const p of paths) await h.open(p); return; }
    const { data, big } = await asFiles(paths);
    if (big.length) h.showToast(`Trop volumineux pour cette page (plus de 80 Mo) : ${big.join(', ')}`);
    if (!data.files.length) return;
    let target: EventTarget = zone;
    let cx = x, cy = y;
    if (zone instanceof HTMLIFrameElement) {
      const r = zone.getBoundingClientRect();
      cx -= r.left;
      cy -= r.top;
      target = zone.contentDocument?.elementFromPoint(cx, cy) || zone.contentDocument || zone;
    }
    const Ev = (zone instanceof HTMLIFrameElement && (zone.contentWindow as (Window & typeof globalThis) | null)?.DragEvent) || DragEvent;
    target.dispatchEvent(new Ev('drop', { bubbles: true, cancelable: true, dataTransfer: data, clientX: cx, clientY: cy }));
  };
  import('@tauri-apps/api/webview').then((w) => w.getCurrentWebview().onDragDropEvent(({ payload: p }) => {
    if (h.ignore()) return;
    if (p.type === 'enter') { if (p.paths.length) h.overlay(true); } else if (p.type === 'leave') h.overlay(false);
    else if (p.type === 'drop') {
      h.overlay(false);
      if (p.paths.length) void drop(p.paths, p.position.x / devicePixelRatio, p.position.y / devicePixelRatio).catch((e) => h.showToast(String(e)));
    }
  })).catch(() => {});
}
