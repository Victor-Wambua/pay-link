/** What leaves the server: shapes for the buyer's page and the seller's app. Never a full number, key or hash. */
import { buyerStage, attentionReasons, parseFlags, RETRYABLE } from '../domain/payment-state';
import { fixedTotal, linkAvailability, type Availability } from '../domain/link-rules';
import type { Config } from '../env';
import { MOCK_SCENARIOS, STUB_ONLY_SCENARIOS } from '../gateway/types';
import { giveUpAfterMs, type LinkRow, type PaymentRow } from './payments';

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

export function appInfo(cfg: Config) {
  return {
    demo: cfg.demoMode,
    gateway_kind: cfg.gatewayKind,
    idle_lock_seconds: cfg.idleLockMs / 1000,
    scenarios:
      cfg.demoMode && cfg.gatewayKind === 'mock'
        ? cfg.localGateway
          ? [...MOCK_SCENARIOS, ...STUB_ONLY_SCENARIOS]
          : MOCK_SCENARIOS
        : [],
  };
}

/** The public face of a link: what a buyer is shown before paying. The internal reference is never included. */
export function publicLinkView(
  link: LinkRow,
  sellerName: string,
  cfg: Config,
  now: number,
  availability: Availability,
) {
  const sandbox = cfg.gatewayKind === 'sandbox';
  return {
    id: link.id,
    seller_name: sellerName,
    seller_verified: false,
    description: link.description,
    amount_mode: link.amount_mode,
    unit_amount: link.unit_amount,
    quantity: link.quantity,
    total: link.amount_mode === 'fixed' ? fixedTotal(link) : null,
    min_amount: link.min_amount,
    max_amount: link.max_amount,
    use_mode: link.use_mode,
    expires_at: iso(link.expires_at),
    availability,
    // For a link someone else is paying: when their hold ends at the latest.
    retry_after:
      availability === 'claimed' && link.claim_until ? Math.max(1, Math.ceil((link.claim_until - now) / 1000)) : null,
    // The sandbox charges a flat KES 1 whatever the price says, and needs the buyer's acknowledgement first.
    sandbox,
    charge_note: sandbox ? 'flat_kes_1' : null,
    app: appInfo(cfg),
    server_now: new Date(now).toISOString(),
  };
}

export function publicPaymentView(
  p: PaymentRow,
  ctx: { cfg: Config; sellerName: string; receiptId: string | null; link: LinkRow; now: number },
) {
  const { cfg, now } = ctx;
  const stage = buyerStage({
    status: p.status,
    confirming: p.confirming === 1,
    counted: p.counted === 1,
    send_failures: p.send_failures,
    resolution: p.resolution,
  });
  return {
    id: p.id,
    link_id: p.link_id,
    stage,
    seller_name: ctx.sellerName,
    description: p.description,
    amount: p.amount,
    list_amount: p.list_amount,
    stand_in: p.list_amount !== p.amount,
    phone_masked: p.phone_masked,
    reference: p.reference,
    result_desc: p.result_desc,
    reason: p.reason,
    // Only a counted, verified success has a receipt.
    receipt_id: stage === 'paid' ? ctx.receiptId : null,
    mpesa_receipt: stage === 'paid' ? p.mpesa_receipt : null,
    can_retry: RETRYABLE.includes(p.status) && linkAvailability(ctx.link, now, p.phone_hash) === 'ok',
    expires_at: iso(p.expires_at),
    delivery:
      p.status === 'requesting'
        ? {
            unclear_answers: p.send_failures,
            give_up_at: new Date(p.created_at + giveUpAfterMs(cfg)).toISOString(),
          }
        : null,
    created_at: iso(p.created_at),
    server_now: new Date(now).toISOString(),
  };
}

/** The seller's view of a payment: more detail, still only the masked number. */
export function sellerPaymentView(
  p: PaymentRow,
  ctx: { linkDescription: string; internalRef: string | null; receiptCode: string | null; now: number },
) {
  const flags = parseFlags(p.flags);
  return {
    id: p.id,
    link_id: p.link_id,
    link_description: ctx.linkDescription,
    internal_ref: ctx.internalRef,
    reference: p.reference,
    amount: p.amount,
    list_amount: p.list_amount,
    phone_masked: p.phone_masked,
    status: p.status,
    confirming: p.confirming === 1,
    counted: p.counted === 1,
    flags,
    reason: p.reason,
    result_desc: p.result_desc,
    mpesa_receipt: p.status === 'succeeded' ? p.mpesa_receipt : null,
    receipt_code: ctx.receiptCode,
    resolution: p.resolution,
    resolution_note: p.resolution_note,
    resolved_at: iso(p.resolved_at),
    opted_in: p.buyer_opt_in === 1,
    attention: attentionReasons(
      {
        status: p.status,
        counted: p.counted === 1,
        flags,
        resolved: p.resolution !== null,
        created_at: p.created_at,
        expires_at: p.expires_at,
      },
      ctx.now,
    ),
    created_at: iso(p.created_at),
    settled_at: iso(p.settled_at),
    day: p.day,
  };
}
