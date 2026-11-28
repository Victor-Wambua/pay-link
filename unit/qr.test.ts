import jsQR from 'jsqr';
import { describe, expect, it } from 'vitest';
import { qrMatrix, qrPath } from '../shared/qr';

/** Draws the matrix into RGBA pixels the way a screen would, `scale` pixels per module. */
function pixels(matrix: boolean[][], scale: number) {
  const size = matrix.length * scale;
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dark = matrix[Math.floor(y / scale)]![Math.floor(x / scale)]!;
      const i = (y * size + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = dark ? 0 : 255;
      data[i + 3] = 255;
    }
  }
  return { data, width: size, height: size };
}

const decode = (text: string, scale: number) => {
  const { data, width, height } = pixels(qrMatrix(text), scale);
  return jsQR(data, width, height)?.data ?? null;
};

describe('the QR code is scannable', () => {
  const link = 'https://pay-link.example.workers.dev/p/k7m29qxd4h8r3t5wb6zf';
  const verify = 'https://pay-link.example.workers.dev/verify/K7M29-QXD4H';

  it.each([2, 3, 4, 8])('decodes a payment link at %i pixels per module', (scale) => {
    expect(decode(link, scale)).toBe(link);
  });

  it('decodes a verify link, a long link and a link with a message in it', () => {
    expect(decode(verify, 3)).toBe(verify);
    const long = `https://pay-link.example.workers.dev/p/${'a'.repeat(20)}?utm=${'x'.repeat(80)}`;
    expect(decode(long, 4)).toBe(long);
  });

  it('keeps a payment link in a small code (at most version 5, 37 modules plus the quiet zone)', () => {
    expect(qrMatrix(link).length).toBeLessThanOrEqual(37 + 8);
  });

  it('survives a scuffed corner, as error correction M promises', () => {
    const m = qrMatrix(link).map((r) => [...r]);
    for (let y = 30; y < 34; y++) for (let x = 30; x < 34; x++) m[y]![x] = !m[y]![x];
    const { data, width, height } = pixels(m, 4);
    expect(jsQR(data, width, height)?.data).toBe(link);
  });

  it('turns the matrix into a compact SVG path', () => {
    const m = qrMatrix(link);
    const { d, size } = qrPath(m);
    expect(size).toBe(m.length);
    expect(d.startsWith('M')).toBe(true);
    expect(d.length).toBeLessThan(6000);
    expect(qrPath([[false, false]]).d).toBe('');
    expect(qrPath([[true, true, false, true]]).d).toBe('M0 0h2v1h-2zM3 0h1v1h-1z');
  });
});
