import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { checkWholeKes, formatKes, kesText } from '../shared/money';

describe('checkWholeKes', () => {
  const table: [unknown, number, number, string][] = [
    [1, 1, 100, 'ok'],
    [100, 1, 100, 'ok'],
    ['250', 1, 1000, 'ok'],
    [' 250 ', 1, 1000, 'ok'],
    [0, 1, 100, 'too_small'],
    [101, 1, 100, 'too_large'],
    [1.5, 1, 100, 'not_whole'],
    ['1.5', 1, 100, 'not_whole'],
    ['1,500', 1, 10000, 'not_whole'],
    ['12abc', 1, 100, 'not_whole'],
    ['-5', 1, 100, 'not_whole'],
    [-5, 1, 100, 'too_small'],
    [NaN, 1, 100, 'not_whole'],
    [Infinity, 1, 100, 'not_whole'],
    [1e21, 1, 100, 'not_whole'],
    ['', 1, 100, 'empty'],
    [null, 1, 100, 'empty'],
    [undefined, 1, 100, 'empty'],
    [true, 1, 100, 'not_whole'],
    [{}, 1, 100, 'not_whole'],
  ];
  it.each(table)('%j within %i..%i is %s', (input, min, max, expected) => {
    const r = checkWholeKes(input, min, max);
    expect(r.ok ? 'ok' : r.reason).toBe(expected);
  });

  it('accepts exactly the whole numbers inside the range (property)', () => {
    fc.assert(
      fc.property(fc.integer({ min: -1000, max: 200_000 }), (n) => {
        const r = checkWholeKes(n, 1, 150_000);
        expect(r.ok).toBe(n >= 1 && n <= 150_000);
        if (r.ok) expect(r.amount).toBe(n);
      }),
    );
  });

  it('never accepts a number with a fractional part (property)', () => {
    fc.assert(
      fc.property(fc.double({ noNaN: true, noDefaultInfinity: true }), (x) => {
        fc.pre(!Number.isInteger(x));
        expect(checkWholeKes(x, -1e300, 1e300).ok).toBe(false);
      }),
    );
  });

  it('never accepts a decimal string (property)', () => {
    fc.assert(
      fc.property(fc.nat(100000), fc.nat(99), (a, b) => {
        expect(checkWholeKes(`${a}.${b}`, 0, 1e9).ok).toBe(false);
      }),
    );
  });
});

describe('formatting', () => {
  it('formats with thousands separators and an explicit currency', () => {
    expect(formatKes(1500)).toBe('1,500');
    expect(formatKes(0)).toBe('0');
    expect(kesText(150000)).toBe('KES 150,000');
  });
});
