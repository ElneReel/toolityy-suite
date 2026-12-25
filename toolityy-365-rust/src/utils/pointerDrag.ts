/**
 * Drag and drop with the pointer. On Windows the window handles the files dropped
 * by the user itself, and in exchange the page no longer receives HTML drags.
 */
export interface DragInfo { label: string; target: string }

export function makeDraggable(el: HTMLElement, info: () => DragInfo, onDrop: (target: HTMLElement) => void): void {
  el.addEventListener('pointerdown', (down) => {
    if (down.button !== 0 || down.pointerType === 'touch' || (down.target as HTMLElement).closest('input,select,textarea')) return;
    let ghost: HTMLElement | null = null;
    let over: HTMLElement | null = null;
    let sel = '';
    const light = (t: HTMLElement | null) => {
      if (t === over) return;
      if (over) over.style.outline = '';
      over = t;
      if (over) over.style.outline = '2px dashed var(--t-accent)';
    };
    const move = (e: PointerEvent) => {
      if (!ghost) {
        if (Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < 7) return;
        const i = info();
        sel = i.target;
        ghost = document.createElement('div');
        ghost.textContent = i.label;
        ghost.style.cssText = 'position:fixed;z-index:10070;pointer-events:none;padding:6px 11px;border-radius:8px;background:#1c1917;color:#fff;font-size:.8rem;max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;box-shadow:0 6px 18px rgba(0,0,0,.3);';
        document.body.appendChild(ghost);
        window.getSelection()?.removeAllRanges();
      }
      e.preventDefault();
      ghost.style.left = `${e.clientX + 12}px`;
      ghost.style.top = `${e.clientY + 10}px`;
      const t = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>(sel) || null;
      light(t === el ? null : t);
    };
    const end = (drop: boolean) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', stop);
      window.removeEventListener('keydown', key, true);
      const t = over;
      light(null);
      if (!ghost) return;
      ghost.remove();
      // The click that ends a drag must not open anything.
      const swallow = (e: MouseEvent) => { e.stopPropagation(); e.preventDefault(); };
      window.addEventListener('click', swallow, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener('click', swallow, true), 0);
      if (drop && t) onDrop(t);
    };
    const up = () => end(true);
    const stop = () => end(false);
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && ghost) { e.stopPropagation(); end(false); } };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', stop);
    window.addEventListener('keydown', key, true);
  });
}
