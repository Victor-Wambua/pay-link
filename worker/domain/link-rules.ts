/**
 * Rules for payment links: what a link may contain, what the buyer is charged, and whether a link can be paid now.
 * Pure functions: no I/O, no clock (the caller passes `now`).
 */
import { checkWholeKes, GATEWAY_MAX_KES, SANDBOX_CHARGE_KES } from '../../shared/money';

export const DESCRIPTION_MAX = 40;
export const INTERNAL_REF_MAX = 32;
export const MAX_QUANTITY = 99;
export const MAX_EXPIRY_HOURS = 24 * 90;

export type LinkField =
  | 'description'
  | 'internal_ref'
  | 'amount_mode'
  | 'unit_amount'
  | 'quantity'
  | 'min_amount'
  | 'max_amount'
  | 'use_mode'
  | 'max_uses'
  | 'expires_in_hours';

export interface LinkTerms {
  description: string;
  internal_ref: string | null;
  amount_mode: 'fixed' | 'open';
  unit_amount: number | null;
  quantity: number;
  min_amount: number | null;
  max_amount: number | null;
  use_mode: 'single' | 'multi';
  max_uses: number | null;
  expires_at: number | null;
}

export type LinkCheck = { ok: true; terms: LinkTerms } | { ok: false; field: LinkField; message: string };

const bad = (field: LinkField, message: string): LinkCheck => ({ ok: false, field, message });

// A description is shown to a buyer, so it must not be a way to smuggle in a second site or a phone number to pay.
const LOOKS_LIKE_LINK = /(https?:|www\.|\b[a-z0-9-]{2,}\.(com|co|ke|link|me|ly|app|io|net|org|info|xyz|tk)\b|\/\/)/i;
// Control characters and invisible format characters (zero-width spaces, direction overrides).
const CONTROL_CHARS = /[\p{Cc}\p{Cf}]/u;
// Checked on the text with spaces and hyphens removed, so "send to 0712 345 678" and "sendto0712345678" both match.
const LOOKS_LIKE_NUMBER_TO_PAY = /(?<!\d)(?:\+?254|0)[17]\d{8}(?!\d)/;

function text(value: unknown): string | null {
  return typeof value === 'string' ? value.normalize('NFC').trim().replace(/\s+/g, ' ') : null;
}

/**
 * Checks what a seller typed when making a link. `maxLinkKes` is the seller's own limit (at most the gateway's).
 * `expires_in_hours` is relative so the server's clock decides the moment, never the device's.
 */
export function checkLinkInput(input: Record<string, unknown>, maxLinkKes: number, now: number): LinkCheck {
  const cap = Math.min(maxLinkKes, GATEWAY_MAX_KES);

  const description = text(input.description);
  if (!description) return bad('description', 'Say what the buyer is paying for.');
  if (description.length > DESCRIPTION_MAX) return bad('description', `Use ${DESCRIPTION_MAX} characters or fewer.`);
  if (CONTROL_CHARS.test(description)) return bad('description', 'Use plain letters, digits and punctuation.');
  if (LOOKS_LIKE_LINK.test(description)) return bad('description', 'Leave web addresses out of the description.');
  if (LOOKS_LIKE_NUMBER_TO_PAY.test(description.replace(/[\s-]/g, '')))
    return bad('description', 'Leave phone numbers out of the description.');

  let internalRef: string | null = null;
  if (input.internal_ref !== undefined && input.internal_ref !== null && input.internal_ref !== '') {
    internalRef = text(input.internal_ref);
    if (!internalRef || internalRef.length > INTERNAL_REF_MAX || CONTROL_CHARS.test(internalRef))
      return bad('internal_ref', `Use ${INTERNAL_REF_MAX} characters or fewer.`);
  }

  const mode = input.amount_mode;
  if (mode !== 'fixed' && mode !== 'open') return bad('amount_mode', 'Choose a fixed amount or let the buyer choose.');

  let unit: number | null = null;
  let quantity = 1;
  let min: number | null = null;
  let max: number | null = null;
  if (mode === 'fixed') {
    const a = checkWholeKes(input.unit_amount, 1, cap);
    if (!a.ok) return bad('unit_amount', amountMessage(a.reason, 1, cap));
    unit = a.amount;
    if (input.quantity !== undefined && input.quantity !== null && input.quantity !== '') {
      const q = checkWholeKes(input.quantity, 1, MAX_QUANTITY);
      if (!q.ok) return bad('quantity', `Quantity is a whole number from 1 to ${MAX_QUANTITY}.`);
      quantity = q.amount;
    }
    if (unit * quantity > cap)
      return bad('unit_amount', `The total, ${unit * quantity}, is over your limit of ${cap}.`);
  } else {
    const lo = checkWholeKes(input.min_amount, 1, cap);
    if (!lo.ok) return bad('min_amount', amountMessage(lo.reason, 1, cap));
    const hi = checkWholeKes(input.max_amount, 1, cap);
    if (!hi.ok) return bad('max_amount', amountMessage(hi.reason, 1, cap));
    if (lo.amount > hi.amount) return bad('max_amount', 'The maximum must be at least the minimum.');
    min = lo.amount;
    max = hi.amount;
  }

  const use = input.use_mode;
  if (use !== 'single' && use !== 'multi') return bad('use_mode', 'Choose single-use or multi-use.');
  let maxUses: number | null = null;
  if (input.max_uses !== undefined && input.max_uses !== null && input.max_uses !== '') {
    if (use === 'single') return bad('max_uses', 'A single-use link is already limited to one payment.');
    const m = checkWholeKes(input.max_uses, 2, 1000);
    if (!m.ok) return bad('max_uses', 'The limit is a whole number from 2 to 1,000.');
    maxUses = m.amount;
  }

  let expiresAt: number | null = null;
  if (input.expires_in_hours !== undefined && input.expires_in_hours !== null && input.expires_in_hours !== '') {
    const h = checkWholeKes(input.expires_in_hours, 1, MAX_EXPIRY_HOURS);
    if (!h.ok) return bad('expires_in_hours', 'Expiry is a whole number of hours, from 1 to 2,160.');
    expiresAt = now + h.amount * 3_600_000;
  }

  return {
    ok: true,
    terms: {
      description,
      internal_ref: internalRef,
      amount_mode: mode,
      unit_amount: unit,
      quantity,
      min_amount: min,
      max_amount: max,
      use_mode: use,
      max_uses: maxUses,
      expires_at: expiresAt,
    },
  };
}

function amountMessage(reason: 'empty' | 'not_whole' | 'too_small' | 'too_large', min: number, max: number): string {
  if (reason === 'too_large') return `The most you can ask for is KES ${max.toLocaleString('en-KE')}.`;
  if (reason === 'too_small') return `The least is KES ${min}.`;
  return 'Enter a whole number of shillings, with no decimals or commas.';
}

/** The price of a fixed link: unit amount times quantity. */
export function fixedTotal(terms: Pick<LinkTerms, 'unit_amount' | 'quantity'>): number {
  return (terms.unit_amount ?? 0) * terms.quantity;
}

export interface LinkState extends LinkTerms {
  status: 'active' | 'disabled' | 'held';
  settled: number;
  paid_count: number;
  claim_payment_id: string | null;
  claim_phone_hash: string | null;
  claim_until: number | null;
}

export type Availability = 'ok' | 'disabled' | 'held' | 'expired' | 'paid' | 'limit_reached' | 'claimed';

/**
 * Can this link be paid right now? `phoneHash` is the person asking (null when only displaying the link): a buyer
 * who already holds the claim may start a new attempt, anyone else waits.
 */
export function linkAvailability(link: LinkState, now: number, phoneHash: string | null = null): Availability {
  if (link.status === 'disabled') return 'disabled';
  if (link.status === 'held') return 'held';
  if (link.expires_at !== null && link.expires_at <= now) return 'expired';
  if (link.use_mode === 'single' && link.settled === 1) return 'paid';
  if (link.use_mode === 'multi' && link.max_uses !== null && link.paid_count >= link.max_uses) return 'limit_reached';
  if (link.use_mode === 'single' && link.claim_payment_id !== null && (link.claim_until ?? 0) > now) {
    const mine = phoneHash !== null && link.claim_phone_hash === phoneHash;
    if (!mine) return 'claimed';
  }
  return 'ok';
}

export type BuyerAmount =
  { ok: true; listAmount: number; charge: number } | { ok: false; field: 'amount'; message: string };

/**
 * What a buyer will be charged. A fixed link ignores any amount the client sends. An open link takes a whole-shilling
 * amount inside the seller's range. In the sandbox environment the charge is a flat KES 1 and the list amount is
 * only what the charge stands in for.
 */
export function buyerAmount(link: LinkTerms, requested: unknown, sandbox: boolean): BuyerAmount {
  let listAmount: number;
  if (link.amount_mode === 'fixed') {
    listAmount = fixedTotal(link);
  } else {
    const a = checkWholeKes(requested, link.min_amount ?? 1, link.max_amount ?? 1);
    if (!a.ok) {
      const min = (link.min_amount ?? 1).toLocaleString('en-KE');
      const max = (link.max_amount ?? 1).toLocaleString('en-KE');
      const message =
        a.reason === 'empty'
          ? 'Enter an amount.'
          : a.reason === 'not_whole'
            ? 'Enter a whole number of shillings, with no decimals or commas.'
            : `This seller accepts KES ${min} to KES ${max}.`;
      return { ok: false, field: 'amount', message };
    }
    listAmount = a.amount;
  }
  return { ok: true, listAmount, charge: sandbox ? SANDBOX_CHARGE_KES : listAmount };
}

/** How long a single-use claim is held for one attempt before other buyers may try. */
export function claimHoldMs(gatewayWindowMs: number, unreachableMarginMs: number, lateGraceMs: number): number {
  return gatewayWindowMs + unreachableMarginMs + lateGraceMs;
}
