import { describe, expect, it } from 'vitest';
import { normalizeSavePath } from '../pathFormat';

describe('normalizeSavePath', () => {
  it('collapses repeated trailing extensions such as .png.png', () => {
    expect(normalizeSavePath('/home/user/qr.png.png', 'png')).toBe('/home/user/qr.png');
    expect(normalizeSavePath('C:\\Users\\test\\doc.PDF.pdf', 'pdf')).toBe('C:\\Users\\test\\doc.PDF');
  });

  it('appends expected extension when missing', () => {
    expect(normalizeSavePath('/home/user/qrcode', 'png')).toBe('/home/user/qrcode.png');
    expect(normalizeSavePath('/home/user/qrcode.png', 'png')).toBe('/home/user/qrcode.png');
  });
});
