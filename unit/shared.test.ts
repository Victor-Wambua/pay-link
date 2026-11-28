import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { checkPhoneInput, groupPartial, groupPhone, maskPhone, normalisePhone } from '../shared/phone';
import {
  addDays,
  daysBetween,
  isValidDate,
  nairobiDate,
  nairobiDayBounds,
  nairobiHour,
  nairobiTime,
} from '../shared/time';

describe('phone', () => {
  it.each([
    ['0712345678', '254712345678'],
    ['0112345678', '254112345678'],
    ['+254712345678', '254712345678'],
    ['254 712-345-678', '254712345678'],
    ['254112345678', '254112345678'],
  ])('normalises %s', (input, out) => expect(normalisePhone(input)).toBe(out));

  it.each(['', '0812345678', '071234567', '07123456789', 'abc', '+255712345678', '07123 4567x'])(
    'refuses %s',
    (input) => expect(normalisePhone(input)).toBeNull(),
  );

  it('masks all but the first digit after the prefix and the last three', () => {
    expect(maskPhone('254712345678')).toBe('07** *** 678');
    expect(groupPhone('254712345678')).toBe('0712 345 678');
  });

  it('never reveals the middle digits in the mask (property)', () => {
    fc.assert(
      fc.property(fc.constantFrom('7', '1'), fc.stringMatching(/^\d{8}$/), (lead, rest) => {
        const m = maskPhone(`254${lead}${rest}`);
        expect(m).toBe(`0${lead}** *** ${rest.slice(-3)}`);
        expect(m).not.toContain(rest.slice(0, 4));
      }),
    );
  });

  it('describes input as it is typed', () => {
    expect(checkPhoneInput('')).toEqual({ state: 'empty' });
    expect(checkPhoneInput('0')).toEqual({ state: 'partial', hint: 'start' });
    expect(checkPhoneInput('0712')).toEqual({ state: 'partial', hint: 'more' });
    expect(checkPhoneInput('0712345678')).toEqual({ state: 'valid', normalised: '254712345678' });
    expect(checkPhoneInput('0812')).toEqual({ state: 'invalid', hint: 'start' });
    expect(checkPhoneInput('07123456789')).toEqual({ state: 'invalid', hint: 'length' });
    expect(checkPhoneInput('2547123')).toEqual({ state: 'partial', hint: 'more' });
  });

  it('groups partial input for display', () => {
    expect(groupPartial('0712345')).toBe('0712 345');
    expect(groupPartial('254712345678')).toBe('254 712 345 678');
  });
});

describe('time (Africa/Nairobi, UTC+03:00 all year)', () => {
  it('changes day at Nairobi midnight, not UTC midnight', () => {
    expect(nairobiDate(Date.parse('2026-11-28T20:59:59Z'))).toBe('2026-11-28');
    expect(nairobiDate(Date.parse('2026-11-28T21:00:00Z'))).toBe('2026-11-29');
    expect(nairobiHour(Date.parse('2026-11-28T21:00:00Z'))).toBe(0);
    expect(nairobiTime(Date.parse('2026-11-28T09:05:00Z'))).toBe('12:05');
  });

  it('gives day bounds that are 24 hours and contain every instant of the day (property)', () => {
    fc.assert(
      fc.property(fc.integer({ min: Date.parse('2020-01-01'), max: Date.parse('2035-01-01') }), (ms) => {
        const day = nairobiDate(ms);
        const { start, end } = nairobiDayBounds(day);
        expect(end - start).toBe(86_400_000);
        expect(ms >= start && ms < end).toBe(true);
        expect(nairobiDate(start)).toBe(day);
        expect(nairobiDate(end)).toBe(addDays(day, 1));
      }),
    );
  });

  it('validates dates and counts days', () => {
    expect(isValidDate('2026-02-29')).toBe(false);
    expect(isValidDate('2028-02-29')).toBe(true);
    expect(isValidDate('26-11-28')).toBe(false);
    expect(() => nairobiDayBounds('nope')).toThrow();
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(daysBetween('2026-11-01', '2026-11-30')).toBe(30);
  });
});
