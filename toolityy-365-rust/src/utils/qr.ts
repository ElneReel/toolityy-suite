/** The vendored generator, set to UTF-8: its default mangles accents and emoji. */
export function qrGenerator(): any | null {
  const q = (window as any).qrcode;
  if (typeof q !== 'function') return null;
  if (q.stringToBytesFuncs?.['UTF-8']) q.stringToBytes = q.stringToBytesFuncs['UTF-8'];
  return q;
}

const escText = (s: string) => s.replace(/[&<>]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[m] || m));

/** Contact card that strict phones accept: N is mandatory in vCard 3.0. */
export function buildVCard(name: string, phone: string, email: string): string {
  const e = (v: string) => v.replace(/[\\;,]/g, '\\$&').replace(/\r?\n/g, '\\n');
  const words = name.trim().split(/\s+/);
  const last = words.length > 1 ? words.pop()! : '';
  return [
    'BEGIN:VCARD', 'VERSION:3.0', `N:${e(last)};${e(words.join(' '))};;;`, `FN:${e(name.trim())}`,
    phone && `TEL;TYPE=CELL:${phone.replace(/[^\d+*#]/g, '')}`, email && `EMAIL:${email}`, 'END:VCARD'
  ].filter(Boolean).join('\r\n');
}

/**
 * Renders a crisp SVG QR code into the given container using the vendored `qrcode` generator.
 */
export function renderQrToElement(el: HTMLElement | null, text: string, cellSize = 4): boolean {
  if (!el || !text) return false;
  const qrFactory = qrGenerator();
  if (!qrFactory) {
    el.innerHTML = `<div class="t-muted" style="font-size:0.74rem;padding:8px;text-align:center;">QR indisponible<br>${escText(text)}</div>`;
    return false;
  }
  try {
    const qr = qrFactory(0, 'M');
    qr.addData(text);
    qr.make();
    const svg: string = qr.createSvgTag({ cellSize, margin: 6, scalable: true });
    el.innerHTML = svg;
    const svgEl = el.querySelector('svg');
    if (svgEl) {
      svgEl.style.width = '100%';
      svgEl.style.height = '100%';
      svgEl.style.display = 'block';
    }
    return true;
  } catch {
    el.innerHTML = `<div class="t-muted" style="font-size:0.74rem;padding:8px;">${escText(text)}</div>`;
    return false;
  }
}
