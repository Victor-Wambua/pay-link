import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  buyerAmount,
  checkLinkInput,
  claimHoldMs,
  fixedTotal,
  linkAvailability,
  type LinkState,
  type LinkTerms,
} from '../worker/domain/link-rules';

const NOW = Date.parse('2026-11-28T09:00:00Z');
const valid = {
  description: 'Black leather sandals',
  amount_mode: 'fixed',
  unit_amount: 1500,
  use_mode: 'single',
};

function check(over: Record<string, unknown>, max = 50000) {
  return checkLinkInput({ ...valid, ...over }, max, NOW);
}

describe('checkLinkInput', () => {
  it('accepts a fixed single-use link', () => {
    const r = check({});
    expect(r).toMatchObject({ ok: true });
    if (r.ok) {
      expect(r.terms).toMatchObject({ unit_amount: 1500, quantity: 1, use_mode: 'single', expires_at: null });
      expect(fixedTotal(r.terms)).toBe(1500);
    }
  });

  it('multiplies unit amount by quantity', () => {
    const r = check({ quantity: 3 });
    expect(r.ok && fixedTotal(r.terms)).toBe(4500);
  });

  it('accepts an open multi-use link with a limit and an expiry measured from the server clock', () => {
    const r = check({
      amount_mode: 'open',
      unit_amount: undefined,
      min_amount: 100,
      max_amount: 5000,
      use_mode: 'multi',
      max_uses: 20,
      expires_in_hours: 24,
      internal_ref: ' order 42 ',
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.terms.expires_at).toBe(NOW + 24 * 3_600_000);
      expect(r.terms.internal_ref).toBe('order 42');
      expect(r.terms.unit_amount).toBeNull();
    }
  });

  const rejections: [string, Record<string, unknown>, string][] = [
    ['empty description', { description: '   ' }, 'description'],
    ['missing description', { description: undefined }, 'description'],
    ['non-text description', { description: 42 }, 'description'],
    ['41 characters', { description: 'x'.repeat(41) }, 'description'],
    ['a web address', { description: 'pay at www.example.com' }, 'description'],
    ['a https link', { description: 'see https://x.co' }, 'description'],
    ['a domain', { description: 'shop.co.ke deal' }, 'description'],
    ['a phone number', { description: 'send to 0712 345 678' }, 'description'],
    ['an international number', { description: 'pay +254712345678' }, 'description'],
    ['a control character', { description: 'bad\u0007bell' }, 'description'],
    ['a direction override', { description: 'ab‮cd' }, 'description'],
    ['a long internal ref', { internal_ref: 'r'.repeat(33) }, 'internal_ref'],
    ['an unknown amount mode', { amount_mode: 'free' }, 'amount_mode'],
    ['a zero amount', { unit_amount: 0 }, 'unit_amount'],
    ['a decimal amount', { unit_amount: '12.5' }, 'unit_amount'],
    ['an over-limit amount', { unit_amount: 50001 }, 'unit_amount'],
    ['a total over the limit', { unit_amount: 30000, quantity: 2 }, 'unit_amount'],
    ['quantity 0', { quantity: 0 }, 'quantity'],
    ['quantity 100', { quantity: 100 }, 'quantity'],
    ['an unknown use mode', { use_mode: 'many' }, 'use_mode'],
    ['a limit on a single-use link', { max_uses: 5 }, 'max_uses'],
    ['a limit of 1 on a multi-use link', { use_mode: 'multi', max_uses: 1 }, 'max_uses'],
    ['a limit over 1000', { use_mode: 'multi', max_uses: 1001 }, 'max_uses'],
    ['zero hours of expiry', { expires_in_hours: 0 }, 'expires_in_hours'],
    ['an expiry over 90 days', { expires_in_hours: 24 * 90 + 1 }, 'expires_in_hours'],
  ];
  it.each(rejections)('rejects %s', (_name, over, field) => {
    const r = check(over);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.field).toBe(field);
      expect(r.message.length).toBeGreaterThan(5);
      expect(r.message).not.toMatch(/!/);
    }
  });

  const openOver = { amount_mode: 'open', unit_amount: undefined };
  it.each([
    ['min missing', { ...openOver, max_amount: 500 }, 'min_amount'],
    ['max missing', { ...openOver, min_amount: 100 }, 'max_amount'],
    ['max below min', { ...openOver, min_amount: 500, max_amount: 100 }, 'max_amount'],
    ['max over the limit', { ...openOver, min_amount: 1, max_amount: 60000 }, 'max_amount'],
    ['min over the limit', { ...openOver, min_amount: 60000, max_amount: 60000 }, 'min_amount'],
  ])('rejects an open link with %s', (_name, over, field) => {
    const r = check(over);
    expect(!r.ok && r.field).toBe(field);
  });

  it('never lets a seller set a limit above the gateway cap', () => {
    const r = check({ unit_amount: 150001 }, 999_999);
    expect(!r.ok && r.field).toBe('unit_amount');
    expect(check({ unit_amount: 150000 }, 999_999).ok).toBe(true);
  });

  it('collapses whitespace and normalises the description', () => {
    const r = check({ description: '  Black   leather \n sandals ' });
    expect(r.ok && r.terms.description).toBe('Black leather sandals');
  });

  it('accepts only whole-shilling totals inside the limit (property)', () => {
    fc.assert(
      fc.property(fc.integer({ min: -5, max: 60000 }), fc.integer({ min: 1, max: 99 }), (unit, qty) => {
        const r = check({ unit_amount: unit, quantity: qty });
        expect(r.ok).toBe(unit >= 1 && unit * qty <= 50000);
        if (r.ok) expect(Number.isInteger(fixedTotal(r.terms))).toBe(true);
      }),
    );
  });
});

const base: LinkState = {
  description: 'x',
  internal_ref: null,
  amount_mode: 'fixed',
  unit_amount: 100,
  quantity: 1,
  min_amount: null,
  max_amount: null,
  use_mode: 'single',
  max_uses: null,
  expires_at: null,
  status: 'active',
  settled: 0,
  paid_count: 0,
  claim_payment_id: null,
  claim_phone_hash: null,
  claim_until: null,
};

describe('linkAvailability', () => {
  const cases: [string, Partial<LinkState>, string | null, string][] = [
    ['an untouched link', {}, null, 'ok'],
    ['a disabled link', { status: 'disabled' }, null, 'disabled'],
    ['a held link', { status: 'held' }, null, 'held'],
    ['an expired link', { expires_at: NOW }, null, 'expired'],
    ['a link expiring later', { expires_at: NOW + 1 }, null, 'ok'],
    ['a paid single-use link', { settled: 1 }, null, 'paid'],
    ['a multi-use link under its limit', { use_mode: 'multi', max_uses: 3, paid_count: 2 }, null, 'ok'],
    ['a multi-use link at its limit', { use_mode: 'multi', max_uses: 3, paid_count: 3 }, null, 'limit_reached'],
    ['a multi-use link with no limit', { use_mode: 'multi', paid_count: 5000 }, null, 'ok'],
    [
      'a claim by another buyer',
      { claim_payment_id: 'p', claim_phone_hash: 'a', claim_until: NOW + 1 },
      'b',
      'claimed',
    ],
    [
      'a claim when only viewing',
      { claim_payment_id: 'p', claim_phone_hash: 'a', claim_until: NOW + 1 },
      null,
      'claimed',
    ],
    ['a claim by the same buyer', { claim_payment_id: 'p', claim_phone_hash: 'a', claim_until: NOW + 1 }, 'a', 'ok'],
    ['a lapsed claim', { claim_payment_id: 'p', claim_phone_hash: 'a', claim_until: NOW }, 'b', 'ok'],
    ['a claim with no end time', { claim_payment_id: 'p', claim_phone_hash: 'a', claim_until: null }, 'b', 'ok'],
    ['a multi-use link ignores claims', { use_mode: 'multi', claim_payment_id: 'p', claim_until: NOW + 1 }, 'b', 'ok'],
    ['a disabled link beats expiry', { status: 'disabled', expires_at: NOW - 1 }, null, 'disabled'],
    ['an expired link beats paid', { expires_at: NOW - 1, settled: 1 }, null, 'expired'],
  ];
  it.each(cases)('%s', (_name, over, phone, expected) => {
    expect(linkAvailability({ ...base, ...over }, NOW, phone)).toBe(expected);
  });

  it('is ok only if no blocking condition holds (property)', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<'active' | 'disabled' | 'held'>('active', 'disabled', 'held'),
        fc.constantFrom<'single' | 'multi'>('single', 'multi'),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        (status, use, expired, settled, claimed) => {
          const link: LinkState = {
            ...base,
            status,
            use_mode: use,
            expires_at: expired ? NOW - 1 : NOW + 1000,
            settled: settled ? 1 : 0,
            claim_payment_id: claimed ? 'p' : null,
            claim_phone_hash: 'a',
            claim_until: claimed ? NOW + 1000 : null,
          };
          const ok = linkAvailability(link, NOW, 'b') === 'ok';
          const blocked = status !== 'active' || expired || (use === 'single' && (settled || claimed));
          expect(ok).toBe(!blocked);
        },
      ),
    );
  });
});

describe('buyerAmount', () => {
  const fixed: LinkTerms = { ...base, quantity: 2, unit_amount: 750 };
  const open: LinkTerms = { ...base, amount_mode: 'open', unit_amount: null, min_amount: 100, max_amount: 2000 };

  it('charges a fixed link its total and ignores what the client sends', () => {
    for (const sent of [undefined, 1, 99999, 'free', -4]) {
      expect(buyerAmount(fixed, sent, false)).toEqual({ ok: true, listAmount: 1500, charge: 1500 });
    }
  });

  it('takes an open amount inside the range and refuses the rest with a reason', () => {
    expect(buyerAmount(open, '250', false)).toEqual({ ok: true, listAmount: 250, charge: 250 });
    for (const [sent, text] of [
      ['', 'Enter an amount.'],
      ['12.5', 'whole number'],
      [99, 'KES 100 to KES 2,000'],
      [2001, 'KES 100 to KES 2,000'],
    ] as const) {
      const r = buyerAmount(open, sent, false);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.message).toContain(text);
    }
  });

  it('charges a flat KES 1 in the sandbox and keeps the price as the list amount', () => {
    expect(buyerAmount(fixed, undefined, true)).toEqual({ ok: true, listAmount: 1500, charge: 1 });
    expect(buyerAmount(open, 900, true)).toEqual({ ok: true, listAmount: 900, charge: 1 });
  });

  it('the charge is always a whole number inside 1..150000 (property)', () => {
    fc.assert(
      fc.property(fc.anything(), fc.boolean(), (sent, sandbox) => {
        const r = buyerAmount(open, sent, sandbox);
        if (r.ok) {
          expect(Number.isInteger(r.charge) && r.charge >= 1 && r.charge <= 150000).toBe(true);
          expect(r.listAmount >= 100 && r.listAmount <= 2000).toBe(true);
        }
      }),
    );
  });
});

describe('claimHoldMs', () => {
  it('adds the gateway window, the margin and the late grace', () => {
    expect(claimHoldMs(90_000, 30_000, 300_000)).toBe(420_000);
  });
});
