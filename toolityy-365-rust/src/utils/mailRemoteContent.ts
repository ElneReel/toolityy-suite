/**
 * Remote content in e-mails (images, backgrounds, media) tells the sender that
 * the message was opened. The DOM pass removes it and counts it; the CSP of
 * the reader frame is what guarantees nothing is loaded.
 */
const REMOTE = /^\s*(?:https?:)?\/\//i;
const REMOTE_CSS = /url\(\s*(["']?)\s*(?:https?:)?\/\/[^)]*\)/gi;
const REMOTE_IMPORT = /@import[^;]*;?/gi;

export function mailFrameCsp(allowRemote: boolean): string {
  const img = allowRemote ? 'data: blob: https:; upgrade-insecure-requests' : 'data: blob:';
  return `default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src ${img}`;
}

export function blockRemoteContent(html: string): { html: string; blocked: number } {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  let blocked = 0;
  const cleanCss = (css: string) =>
    css.replace(REMOTE_IMPORT, () => { blocked++; return ''; }).replace(REMOTE_CSS, () => { blocked++; return 'none'; });

  doc.querySelectorAll<HTMLElement>('*').forEach((el) => {
    let hit = false;
    for (const name of ['src', 'poster', 'background', 'data', 'xlink:href']) {
      if (REMOTE.test(el.getAttribute(name) || '')) { el.removeAttribute(name); hit = true; }
    }
    if (el.tagName.toLowerCase() === 'image' && REMOTE.test(el.getAttribute('href') || '')) { el.removeAttribute('href'); hit = true; }
    if ((el.getAttribute('srcset') || '').split(',').some((s) => REMOTE.test(s))) { el.removeAttribute('srcset'); hit = true; }
    if (hit) blocked++;
    const style = el.getAttribute('style');
    if (style) {
      const next = cleanCss(style);
      if (next !== style) el.setAttribute('style', next);
    }
    if (el.tagName === 'STYLE' && el.textContent) el.textContent = cleanCss(el.textContent);
    if (hit && el.tagName === 'IMG' && !el.getAttribute('src')) {
      const note = doc.createElement('span');
      note.setAttribute('style', 'color:#64748b;font-size:12px;');
      note.textContent = '[Image distante masquée]';
      el.replaceWith(note);
    }
  });
  const styles = Array.from(doc.head.querySelectorAll('style'), (s) => s.outerHTML).join('');
  return { html: styles + doc.body.innerHTML, blocked };
}
