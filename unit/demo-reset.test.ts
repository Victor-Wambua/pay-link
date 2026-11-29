import { describe, expect, it } from 'vitest';
import { nightlyResetDue } from '../worker/domain/demo-reset';

describe('nightlyResetDue', () => {
  const noon = Date.parse('2026-11-28T09:00:00Z'); // 12:00 in Nairobi on the 28th

  it('is not due on a deployment the cron job has never looked at: it records today instead of deleting', () => {
    expect(nightlyResetDue(null, noon)).toBe(false);
  });

  it('is not due again on the same Nairobi day, up to the last second before midnight there', () => {
    expect(nightlyResetDue('2026-11-28', noon)).toBe(false);
    expect(nightlyResetDue('2026-11-28', Date.parse('2026-11-28T20:59:59Z'))).toBe(false);
  });

  it('is due from Nairobi midnight, which is 21:00 UTC, not UTC midnight', () => {
    expect(nightlyResetDue('2026-11-28', Date.parse('2026-11-28T21:00:00Z'))).toBe(true);
    expect(nightlyResetDue('2026-11-28', Date.parse('2026-11-28T23:59:00Z'))).toBe(true);
    expect(nightlyResetDue('2026-11-29', Date.parse('2026-11-28T21:30:00Z'))).toBe(false);
  });

  it('catches up after missed days', () => {
    expect(nightlyResetDue('2026-11-20', noon)).toBe(true);
  });
});
