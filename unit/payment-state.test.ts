import { describe, expect, it } from 'vitest';
import type { GatewayPayment, GatewayResponse } from '../worker/gateway/types';
import {
  acceptsPatch,
  attentionReasons,
  buyerStage,
  mergeFlags,
  OPEN,
  parseFlags,
  patchFromPayment,
  patchFromResponse,
  RETRYABLE,
  SETTLED,
  type PaymentStatus,
} from '../worker/domain/payment-state';

const expected = { amount: 1500, reference: 'PL0123456789' };
const pay = (over: Partial<GatewayPayment> = {}): GatewayPayment => ({
  id: 'pay_gw1',
  reference: expected.reference,
  amount: expected.amount,
  currency: 'KES',
  phone_masked: '2547****678',
  status: 'pending',
  created_at: '2026-11-28T09:00:00.000Z',
  updated_at: '2026-11-28T09:00:00.000Z',
  expires_at: '2026-11-28T09:01:30.000Z',
  flags: [],
  ...over,
});

describe('patchFromPayment', () => {
  it('reads a plain pending payment', () => {
    const p = patchFromPayment(pay(), expected);
    expect(p).toMatchObject({ status: 'pending', confirming: false, receipt: null, gatewayPaymentId: 'pay_gw1' });
    expect(p.expiresAt).toBe(Date.parse('2026-11-28T09:01:30.000Z'));
  });

  it('is "confirming", not paid, while the gateway holds a receipt it has not verified', () => {
    const p = patchFromPayment(pay({ mpesa_receipt: 'MOCKABC123' }), expected);
    expect(p.status).toBe('pending');
    expect(p.confirming).toBe(true);
    expect(p.receipt).toBeNull();
  });

  it('keeps a receipt number only for a verified success', () => {
    const ok = patchFromPayment(
      pay({ status: 'succeeded', mpesa_receipt: 'MOCKABC123', result_desc: 'done' }),
      expected,
    );
    expect(ok).toMatchObject({ status: 'succeeded', receipt: 'MOCKABC123', confirming: false, resultDesc: 'done' });
    const review = patchFromPayment(pay({ status: 'needs_review', mpesa_receipt: 'MOCKABC123' }), expected);
    expect(review.receipt).toBeNull();
  });

  it('sends a different amount to review, whatever the status says', () => {
    for (const status of ['succeeded', 'pending', 'failed'] as const) {
      const p = patchFromPayment(pay({ status, amount: 1, mpesa_receipt: 'MOCKABC123' }), expected);
      expect(p.status).toBe('needs_review');
      expect(p.flags).toContain('amount_mismatch');
      expect(p.receipt).toBeNull();
    }
  });

  it('sends a different reference to review', () => {
    const p = patchFromPayment(pay({ status: 'succeeded', reference: 'PLsomething' }), expected);
    expect(p).toMatchObject({ status: 'needs_review', receipt: null });
    expect(p.flags).toContain('reference_mismatch');
  });

  it('does not accept a success that has no receipt number', () => {
    const p = patchFromPayment(pay({ status: 'succeeded' }), expected);
    expect(p).toMatchObject({ status: 'needs_review', receipt: null });
    expect(p.flags).toContain('no_receipt');
  });

  it('never applies a success that the gateway flags as late', () => {
    const p = patchFromPayment(
      pay({ status: 'succeeded', mpesa_receipt: 'MOCKABC123', flags: ['late_success'] }),
      expected,
    );
    expect(p).toMatchObject({ status: 'needs_review', receipt: null });
    expect(p.flags).toEqual(['late_success']);
  });

  it('copies gateway flags and ignores odd values', () => {
    const p = patchFromPayment(pay({ flags: ['late_success', 7 as unknown as string] }), expected);
    expect(p.flags).toEqual(['late_success']);
  });

  it('tolerates an unreadable deadline', () => {
    expect(patchFromPayment(pay({ expires_at: 'soon' }), expected).expiresAt).toBeNull();
  });
});

describe('patchFromResponse', () => {
  it('maps a payment answer', () => {
    const r: GatewayResponse = { kind: 'payment', httpStatus: 202, payment: pay() };
    expect(patchFromResponse(r, expected)?.status).toBe('pending');
  });
  it('treats a refusal as failed with a reason and no payment', () => {
    const p = patchFromResponse(
      { kind: 'rejected', httpStatus: 422, code: 'validation_error', message: 'bad' },
      expected,
    );
    expect(p).toMatchObject({ status: 'failed', reason: 'gateway_validation_error', gatewayPaymentId: null });
  });
  it('treats a rate limit as failed with a retry hint', () => {
    const p = patchFromResponse({ kind: 'rate_limited', retryAfterSeconds: 12, message: '' }, expected);
    expect(p).toMatchObject({ status: 'failed', reason: 'gateway_rate_limited', resultDesc: 'Try again in 12 s.' });
  });
  it('leaves the payment alone when the gateway gave no usable answer', () => {
    expect(patchFromResponse({ kind: 'unavailable', reason: 'network' }, expected)).toBeNull();
  });
});

describe('acceptsPatch (exhaustive over every pair)', () => {
  const all: PaymentStatus[] = [
    'requesting',
    'pending',
    'succeeded',
    'failed',
    'cancelled',
    'timed_out',
    'needs_review',
  ];

  it('never moves a succeeded payment anywhere else', () => {
    for (const next of all) expect(acceptsPatch('succeeded', next)).toBe(next === 'succeeded');
  });

  it('never turns a failed or cancelled payment into a success', () => {
    for (const cur of ['failed', 'cancelled'] as const)
      for (const next of all) expect(acceptsPatch(cur, next)).toBe(next === cur);
  });

  it('never moves needs_review to succeeded: a person decides', () => {
    for (const next of all) expect(acceptsPatch('needs_review', next)).toBe(next === 'needs_review');
  });

  it('lets timed_out stay, or become a late result', () => {
    expect(all.filter((n) => acceptsPatch('timed_out', n))).toEqual(['succeeded', 'timed_out', 'needs_review']);
  });

  it('lets open payments move forward but never back to requesting from pending', () => {
    expect(acceptsPatch('pending', 'requesting')).toBe(false);
    expect(acceptsPatch('requesting', 'requesting')).toBe(true);
    for (const next of all.filter((n) => n !== 'requesting')) {
      expect(acceptsPatch('requesting', next)).toBe(true);
      expect(acceptsPatch('pending', next)).toBe(true);
    }
  });

  it('keeps the status groups consistent', () => {
    expect(OPEN).toEqual(['requesting', 'pending']);
    expect(RETRYABLE).not.toContain('needs_review');
    expect(SETTLED).toContain('succeeded');
  });
});

describe('flags', () => {
  it('merges without duplicates and keeps order', () => {
    expect(mergeFlags(['a'], ['b', 'a'], ['c'])).toEqual(['a', 'b', 'c']);
  });
  it('parses stored flags defensively', () => {
    expect(parseFlags('["a","b"]')).toEqual(['a', 'b']);
    expect(parseFlags('{"a":1}')).toEqual([]);
    expect(parseFlags('not json')).toEqual([]);
    expect(parseFlags('[1,"a"]')).toEqual(['a']);
  });
});

describe('buyerStage', () => {
  const base = {
    status: 'pending' as PaymentStatus,
    confirming: false,
    counted: false,
    send_failures: 0,
    resolution: null,
  };
  it.each([
    [{ status: 'requesting' }, 'requesting'],
    [{ status: 'requesting', send_failures: 2 }, 'no_answer'],
    [{ status: 'pending' }, 'pending'],
    [{ status: 'pending', confirming: true }, 'confirming'],
    [{ status: 'succeeded', counted: true }, 'paid'],
    [{ status: 'succeeded', counted: false }, 'paid_twice'],
    [{ status: 'failed' }, 'failed'],
    [{ status: 'cancelled' }, 'cancelled'],
    [{ status: 'timed_out' }, 'timed_out'],
    [{ status: 'needs_review' }, 'needs_review'],
    [{ status: 'needs_review', resolution: 'received' }, 'seller_confirmed'],
    [{ status: 'needs_review', resolution: 'not_received' }, 'needs_review'],
  ] as const)('%j is %s', (over, stage) => {
    expect(buyerStage({ ...base, ...over })).toBe(stage);
  });
});

describe('attentionReasons', () => {
  const now = Date.parse('2026-11-28T10:00:00Z');
  const p = (over = {}) => ({
    status: 'pending' as PaymentStatus,
    counted: false,
    flags: [] as string[],
    resolved: false,
    created_at: now - 10_000,
    expires_at: now + 60_000,
    ...over,
  });
  it('is empty for a healthy open payment', () => expect(attentionReasons(p(), now)).toEqual([]));
  it('lists needs_review and its flags once each', () => {
    expect(
      attentionReasons(p({ status: 'needs_review', flags: ['late_success', 'late_success', 'settled_by_query'] }), now),
    ).toEqual(['needs_review', 'late_success']);
  });
  it('lists a second success on a single-use link', () => {
    expect(attentionReasons(p({ status: 'succeeded', counted: false }), now)).toEqual(['paid_twice']);
    expect(attentionReasons(p({ status: 'succeeded', counted: true }), now)).toEqual([]);
  });
  it('lists a payment stuck two minutes past its deadline, and one with no deadline', () => {
    expect(attentionReasons(p({ expires_at: now - 3 * 60_000 }), now)).toEqual(['stuck']);
    expect(attentionReasons(p({ expires_at: null, created_at: now - 4 * 60_000 }), now)).toEqual(['stuck']);
    expect(attentionReasons(p({ expires_at: now - 60_000 }), now)).toEqual([]);
  });
  it('is empty once a person has resolved it', () => {
    expect(attentionReasons(p({ status: 'needs_review', resolved: true }), now)).toEqual([]);
  });
});
