/**
 * The payment state machine. Pure functions only; the service applies their results to D1.
 *
 * The rule that matters most: a payment is `succeeded` (shown as Paid, receipt issued) only when the gateway says
 * `succeeded`. A success callback that the gateway has not yet verified with an STK Query is still `pending` at the
 * gateway; here it is `pending` with `confirming = true`, never Paid. `needs_review` is never moved to `succeeded`
 * by this code: a person decides.
 */
import type { GatewayPayment, GatewayResponse, GatewayStatus } from '../gateway/types';

export type PaymentStatus = 'requesting' | GatewayStatus;

/** Settled for good from the buyer's side: nothing more will be asked of the gateway about the payment. */
export const SETTLED: readonly PaymentStatus[] = ['succeeded', 'failed', 'cancelled', 'needs_review'];
export const OPEN: readonly PaymentStatus[] = ['requesting', 'pending'];
export const RETRYABLE: readonly PaymentStatus[] = ['failed', 'cancelled', 'timed_out'];

/** Gateway flags, and flags Pay Link sets itself, that mean a person should look at the payment. */
export const ATTENTION_FLAGS = [
  'late_success',
  'callback_query_mismatch',
  'callback_field_mismatch',
  'unverified_success',
  'push_outcome_unknown',
  'gateway_unreachable',
  'amount_mismatch',
  'reference_mismatch',
  'paid_twice',
  'over_limit',
  'no_receipt',
] as const;

export interface PaymentPatch {
  status: PaymentStatus;
  confirming: boolean;
  gatewayPaymentId: string | null;
  resultDesc: string | null;
  receipt: string | null;
  flags: string[];
  expiresAt: number | null;
  /** Reason code for failures produced here (the gateway refused or limited the request). */
  reason: string | null;
}

export interface Expected {
  amount: number;
  reference: string;
}

/**
 * Maps one gateway answer to the payment's new fields. `null` means "no usable answer: leave the payment alone".
 * An answer whose amount or reference differs from what we asked for is never a success: it needs a person.
 */
export function patchFromResponse(res: GatewayResponse, expected: Expected): PaymentPatch | null {
  switch (res.kind) {
    case 'payment':
      return patchFromPayment(res.payment, expected);
    case 'rejected':
      return {
        status: 'failed',
        confirming: false,
        gatewayPaymentId: null,
        resultDesc: res.message || null,
        receipt: null,
        flags: [],
        expiresAt: null,
        reason: `gateway_${res.code}`,
      };
    case 'rate_limited':
      return {
        status: 'failed',
        confirming: false,
        gatewayPaymentId: null,
        resultDesc: `Try again in ${res.retryAfterSeconds} s.`,
        receipt: null,
        flags: [],
        expiresAt: null,
        reason: 'gateway_rate_limited',
      };
    case 'unavailable':
      return null;
  }
}

export function patchFromPayment(p: GatewayPayment, expected: Expected): PaymentPatch {
  const expires = Date.parse(p.expires_at);
  const flags = p.flags.filter((f) => typeof f === 'string');
  const base = {
    gatewayPaymentId: p.id,
    resultDesc: typeof p.result_desc === 'string' ? p.result_desc : null,
    expiresAt: Number.isFinite(expires) ? expires : null,
    reason: null,
  };
  const mismatch =
    p.amount !== expected.amount ? 'amount_mismatch' : p.reference !== expected.reference ? 'reference_mismatch' : null;
  if (mismatch) {
    return { ...base, status: 'needs_review', confirming: false, receipt: null, flags: [...flags, mismatch] };
  }
  // A late success is never applied automatically: the gateway reports it for review, and so do we.
  if (p.status === 'succeeded' && flags.includes('late_success')) {
    return { ...base, status: 'needs_review', confirming: false, receipt: null, flags };
  }
  // A success with no M-Pesa receipt number cannot be shown or verified, so it is not accepted as one.
  if (p.status === 'succeeded' && !p.mpesa_receipt) {
    return { ...base, status: 'needs_review', confirming: false, receipt: null, flags: [...flags, 'no_receipt'] };
  }
  return {
    ...base,
    status: p.status,
    // The gateway sets the receipt when a success callback arrives but keeps the payment pending until its STK Query
    // agrees. That window is "confirming". It is not a success.
    confirming: p.status === 'pending' && typeof p.mpesa_receipt === 'string' && p.mpesa_receipt !== '',
    // A receipt number is only ever kept for a verified success.
    receipt: p.status === 'succeeded' && p.mpesa_receipt ? p.mpesa_receipt : null,
    flags,
  };
}

/** Whether a stored status may be replaced by a gateway answer's status. Settled results do not go backwards. */
export function acceptsPatch(current: PaymentStatus, next: PaymentStatus): boolean {
  if (current === 'succeeded') return next === 'succeeded';
  if (current === 'failed' || current === 'cancelled') return next === current;
  // timed_out can still turn into a late success (reported as needs_review by the gateway) or stay timed_out.
  if (current === 'timed_out') return next === 'timed_out' || next === 'needs_review' || next === 'succeeded';
  if (current === 'needs_review') return next === 'needs_review';
  // requesting and pending move forward to anything, but never from pending back to requesting.
  return next !== 'requesting' || current === 'requesting';
}

export function mergeFlags(existing: string[], ...more: string[][]): string[] {
  const out = [...existing];
  for (const list of more) for (const f of list) if (!out.includes(f)) out.push(f);
  return out;
}

export function parseFlags(s: string): string[] {
  try {
    const v: unknown = JSON.parse(s);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export interface AttentionInput {
  status: PaymentStatus;
  counted: boolean;
  flags: string[];
  resolved: boolean;
  created_at: number;
  expires_at: number | null;
}

/**
 * Why a payment is on the seller's needs-attention list, as codes the app turns into plain next steps.
 * Empty when nothing needs a person. A resolved payment is off the list.
 */
export function attentionReasons(p: AttentionInput, now: number): string[] {
  if (p.resolved) return [];
  const reasons: string[] = [];
  if (p.status === 'needs_review') reasons.push('needs_review');
  if (p.status === 'succeeded' && !p.counted) reasons.push('paid_twice');
  for (const f of p.flags)
    if ((ATTENTION_FLAGS as readonly string[]).includes(f) && !reasons.includes(f)) reasons.push(f);
  const stuckAfter = (p.expires_at ?? p.created_at + 90_000) + 2 * 60_000;
  if (OPEN.includes(p.status) && now > stuckAfter) reasons.push('stuck');
  return reasons;
}

/** What the buyer's page shows. `paid_twice` and `held_by_seller` are the two stages beyond the raw status. */
export type BuyerStage =
  | 'requesting'
  | 'no_answer'
  | 'pending'
  | 'confirming'
  | 'paid'
  | 'failed'
  | 'cancelled'
  | 'timed_out'
  | 'needs_review'
  | 'paid_twice'
  | 'seller_confirmed';

export function buyerStage(p: {
  status: PaymentStatus;
  confirming: boolean;
  counted: boolean;
  send_failures: number;
  resolution: string | null;
}): BuyerStage {
  if (p.status === 'requesting') return p.send_failures > 0 ? 'no_answer' : 'requesting';
  if (p.status === 'pending') return p.confirming ? 'confirming' : 'pending';
  if (p.status === 'succeeded') return p.counted ? 'paid' : 'paid_twice';
  if (p.status === 'needs_review' && p.resolution === 'received') return 'seller_confirmed';
  return p.status;
}
