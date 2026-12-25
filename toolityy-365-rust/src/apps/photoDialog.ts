/** Small window over the photo app. While one is open, the shortcuts of the app are paused. */
export interface PhotoDialog {
  el: HTMLElement;
  $: <T extends HTMLElement>(sel: string) => T;
  close(): void;
}

export const isPhotoDialogOpen = () => Boolean(document.querySelector('.ph-dialog'));

export function openPhotoDialog(html: string, opts: { width?: number; onClose?: () => void } = {}): PhotoDialog {
  const back = document.createElement('div');
  back.className = 'lr-modal-backdrop ph-dialog';
  back.innerHTML = `<div class="lr-modal t-card" role="dialog" aria-modal="true" style="max-width:${opts.width || 520}px;max-height:94vh;overflow:auto">${html}</div>`;
  document.body.appendChild(back);
  let open = true;
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); close(); } };
  function close() {
    if (!open) return;
    open = false;
    window.removeEventListener('keydown', onKey);
    back.remove();
    opts.onClose?.();
  }
  window.addEventListener('keydown', onKey);
  return { el: back, $: <T extends HTMLElement>(sel: string) => back.querySelector(sel) as T, close };
}
