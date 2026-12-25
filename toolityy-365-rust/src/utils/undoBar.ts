/** Bars at the bottom of the window, with one button and a delay (undo). */
export interface UndoBar { close(): void }

let host: HTMLElement | null = null;

export function showUndoBar(text: (secondsLeft: number) => string, action: string, onAction: () => void, ms = 10000): UndoBar {
  if (!host?.isConnected) {
    host = document.createElement('div');
    host.setAttribute('role', 'status');
    host.style.cssText = 'position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:10050;display:flex;flex-direction:column;gap:8px;align-items:center;max-width:92vw;';
    document.body.appendChild(host);
  }
  const row = document.createElement('div');
  row.style.cssText = 'display:flex;align-items:center;gap:14px;padding:10px 14px;border-radius:10px;background:#1c1917;color:#fff;box-shadow:0 8px 26px rgba(0,0,0,.28);font-size:.86rem;';
  const label = document.createElement('span');
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = action;
  btn.style.cssText = 'border:1px solid rgba(255,255,255,.5);background:transparent;color:#fff;border-radius:7px;padding:5px 12px;font:inherit;font-weight:700;cursor:pointer;';
  row.append(label, btn);
  host.appendChild(row);
  const end = Date.now() + ms;
  const draw = () => { label.textContent = text(Math.max(0, Math.ceil((end - Date.now()) / 1000))); };
  const close = () => { window.clearInterval(timer); row.remove(); };
  const timer = window.setInterval(() => { if (Date.now() >= end) close(); else draw(); }, 250);
  draw();
  btn.addEventListener('click', () => { close(); onAction(); });
  return { close };
}
