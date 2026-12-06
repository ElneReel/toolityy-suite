/**
 * Normalizes a native save-dialog output path so repeated trailing extensions
 * (e.g. "qr.png.png" from Linux GTK save dialogs) are collapsed and missing
 * expected extensions are appended once.
 */
export function normalizeSavePath(outPath: string, expectedExt?: string): string {
  let clean = (outPath || '').trim();
  if (!clean) return clean;
  // Collapse repeated trailing extensions such as .png.png or .pdf.pdf
  clean = clean.replace(/(\.[a-z0-9]{1,8})\1+$/i, '$1');
  const ext = (expectedExt || '').replace(/^\./, '').trim().toLowerCase();
  if (ext && !clean.toLowerCase().endsWith(`.${ext}`)) {
    clean = `${clean}.${ext}`;
  }
  return clean;
}
