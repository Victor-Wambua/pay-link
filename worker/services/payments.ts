/**
 * Payments: starting one for a link, following it at the gateway, and settling it.
 *
 * Four rules shape this file (each has tests, see docs/THREATS.md):
 *  1. The payment row, its gateway Idempotency-Key and (for a single-use link) the claim on the link are written in
 *     ONE D1 batch before the gateway is called. A double tap, a reload or a retried request can only find that row.
 *  2. A payment is `succeeded`, and a receipt exists, only when the gateway says `succeeded`. A gateway success that
 *     disagrees with what was asked for (amount, reference) goes to `needs_review`. `needs_review` is never moved
 *     to `succeeded` by this code.
 *  3. Whether a success counts towards a link's limits is decided inside the same SQL statement that records it, so
 *     two successes racing for a single-use link cannot both count. A partial unique index backs this up.
 *  4. When the gateway gives no clear answer to a create, the create is re-sent with the same key and body. After the
 *     window the payment is `needs_review` (outcome unknown), never "failed" and never re-sent again.
 */
import { buyerAmount, claimHoldMs, linkAvailability, type Availability, type LinkState } from '../domain/link-rules';
import {
  acceptsPatch,
  mergeFlags,
  OPEN,
  parseFlags,
  patchFromResponse,
  RETRYABLE,
  type PaymentPatch,
  type PaymentStatus,
} from '../domain/payment-state';
import { base32, codeFromProof, newSignedId, receiptProof } from '../domain/ids';
import { maskPhone, normalisePhone } from '../../shared/phone';
import { nairobiDate } from '../../shared/time';
import type { Config } from '../env';
import { MOCK_SCENARIOS, STUB_ONLY_SCENARIOS, type GatewayClient, type GatewayResponse } from '../gateway/types';
import { auditStmt } from '../lib/audit';
import { canonicalJson, decryptText, encryptText, hashPhone, randomBytes, randomId, sha256Hex } from '../lib/crypto';
import { ApiError } from '../lib/http';
import { countSince, hitStmt, LIMITS } from '../lib/ratelimit';
import type { Auth } from '../types';

export interface LinkRow extends LinkState {
  id: string;
  seller_id: string;
  created_by: string;
  client_key: string;
  day: string;
  created_at: number;
  updated_at: number;
}

export interface PaymentRow {
  id: string;
  link_id: string;
  seller_id: string;
  reference: string;
  checkout_key: string;
  request_hash: string;
  idempotency_key: string;
  amount: number;
  list_amount: number;
  description: string;
  single_use: number;
  phone_hash: string | null;
  phone_masked: string | null;
  phone_enc: string | null;
  buyer_opt_in: number;
  scenario: string | null;
  status: PaymentStatus;
  confirming: number;
  reason: string | null;
  result_desc: string | null;
  flags: string;
  gateway_payment_id: string | null;
  mpesa_receipt: string | null;
  counted: number;
  resolution: 'received' | 'not_received' | 'acknowledged' | null;
  resolution_note: string | null;
  resolved_by: string | null;
  resolved_at: number | null;
  expires_at: number | null;
  last_checked_at: number;
  send_failures: number;
  version: number;
  apply_token: string | null;
  day: string;
  created_at: number;
  updated_at: number;
  settled_at: number | null;
}

export interface PayCtx {
  db: D1Database;
  cfg: Config;
  gateway: GatewayClient;
  now: () => number;
  ipHash: string;
}

/** How often a status poll may ask the gateway about one payment (the gateway suggests about once a second). */
export const POLL_MIN_INTERVAL_MS = 1000;
/** After the deadline, ask the gateway to run its STK Query now (it limits this to once per 5 s). */
const REFRESH_AFTER_DEADLINE_MS = 3000;
/** Extra time on top of the gateway's window before an unanswered create is given up. */
export const UNREACHABLE_MARGIN_MS = 30_000;
/** A timed-out prompt can still be approved late: its single-use claim is kept this much longer. */
export const LATE_GRACE_MS = 5 * 60_000;
/** How long a timed-out payment keeps being checked for a late result. */
export const LATE_WATCH_MS = 30 * 60_000;
/** A claim with no end time: held until a person resolves the payment. */
export const HELD_FOR_REVIEW = Number.MAX_SAFE_INTEGER;

export function giveUpAfterMs(cfg: Config): number {
  return cfg.gatewayWindowMs + UNREACHABLE_MARGIN_MS;
}

/** Wait before the next re-send of an unanswered create: 2 s, 4 s, 8 s, then every 15 s. */
export function resendBackoffMs(failures: number): number {
  if (failures <= 0) return 0;
  return Math.min(2000 * 2 ** (failures - 1), 15_000);
}

const PAY_ID = /^pay_[0-9a-f]{24}$/;
export const isPaymentId = (id: string): boolean => PAY_ID.test(id);

export async function getLink(db: D1Database, id: string): Promise<LinkRow | null> {
  return db.prepare('SELECT * FROM links WHERE id = ?').bind(id).first<LinkRow>();
}

export async function getPayment(db: D1Database, id: string): Promise<PaymentRow | null> {
  return db.prepare('SELECT * FROM link_payments WHERE id = ?').bind(id).first<PaymentRow>();
}

const NOT_AVAILABLE: Record<Exclude<Availability, 'ok'>, string> = {
  disabled: 'The seller has switched this link off.',
  held: 'This link is under review and cannot be paid right now.',
  expired: 'This link has expired. Ask the seller for a new one.',
  paid: 'This link has already been paid.',
  limit_reached: 'This link has reached its limit of payments.',
  claimed: 'Someone else is paying this link right now. Try again in a few minutes.',
};

export function availabilityError(a: Exclude<Availability, 'ok'>): ApiError {
  return new ApiError(409, `link_${a}`, NOT_AVAILABLE[a]);
}

export interface StartInput {
  checkout_key: string;
  phone: string;
  amount?: unknown;
  opt_in?: boolean;
  scenario?: string;
  sandbox_ack?: boolean;
}

function newReference(): string {
  return `PL${base32(randomBytes(7), 10).toUpperCase()}`;
}

/**
 * Starts a payment for a link. Returns the stored payment and whether this call created it (false for a replay of the
 * same checkout key). `link` has already passed the id signature check.
 */
export async function startPayment(
  ctx: PayCtx,
  link: LinkRow,
  input: StartInput,
): Promise<{ payment: PaymentRow; created: boolean }> {
  const { db, cfg } = ctx;
  const sandbox = cfg.gatewayKind === 'sandbox';

  const phone = normalisePhone(input.phone);
  if (!phone)
    throw new ApiError(
      422,
      'validation_error',
      'Enter a Safaricom number: 07XXXXXXXX, 01XXXXXXXX or 2547XXXXXXXX.',
      'phone',
    );
  const amount = buyerAmount(link, input.amount, sandbox);
  if (!amount.ok) throw new ApiError(422, 'validation_error', amount.message, amount.field);

  let scenario: string | null = null;
  if (input.scenario) {
    const allowed: readonly string[] = cfg.localGateway ? [...MOCK_SCENARIOS, ...STUB_ONLY_SCENARIOS] : MOCK_SCENARIOS;
    if (!cfg.demoMode || cfg.gatewayKind !== 'mock' || !allowed.includes(input.scenario))
      throw new ApiError(422, 'validation_error', 'Scenarios are only available in demo mode.', 'scenario');
    scenario = input.scenario;
  }

  const phoneHash = await hashPhone(cfg.dataSecret, phone);
  const requestHash = await sha256Hex(
    canonicalJson({ charge: amount.charge, list: amount.listAmount, phoneHash, scenario }),
  );

  const existing = await db
    .prepare('SELECT * FROM link_payments WHERE link_id = ? AND checkout_key = ?')
    .bind(link.id, input.checkout_key)
    .first<PaymentRow>();
  if (existing) return replay(ctx, existing, requestHash);

  if (sandbox && input.sandbox_ack !== true)
    throw new ApiError(
      422,
      'ack_required',
      'Confirm that you understand this sends a real prompt before continuing.',
      'sandbox_ack',
    );

  const now = ctx.now();
  const availability = linkAvailability(link, now, phoneHash);
  if (availability !== 'ok') throw availabilityError(availability);
  await assertPaymentRate(ctx, link.id, phoneHash);

  const paymentId = randomId('pay', 12);
  const idemKey = crypto.randomUUID();
  const phoneEnc = await encryptText(cfg.dataSecret, phone, `pay:${paymentId}`);
  const single = link.use_mode === 'single';
  const claimUntil = now + claimHoldMs(cfg.gatewayWindowMs, UNREACHABLE_MARGIN_MS, LATE_GRACE_MS);

  const stmts: D1PreparedStatement[] = [];
  if (single) {
    stmts.push(
      db
        .prepare(
          `UPDATE links SET claim_payment_id = ?, claim_phone_hash = ?, claim_until = ?, updated_at = ?
           WHERE id = ? AND status = 'active' AND settled = 0 AND (expires_at IS NULL OR expires_at > ?)
             AND (claim_payment_id IS NULL OR claim_until IS NULL OR claim_until <= ?
                  OR (claim_phone_hash = ? AND NOT EXISTS
                      (SELECT 1 FROM link_payments c WHERE c.id = links.claim_payment_id AND c.status IN ('requesting', 'pending'))))
             AND NOT EXISTS
                 (SELECT 1 FROM link_payments o WHERE o.link_id = links.id AND o.phone_hash = ? AND o.status IN ('requesting', 'pending'))`,
        )
        .bind(paymentId, phoneHash, claimUntil, now, link.id, now, now, phoneHash, phoneHash),
    );
  }
  const insertAt = stmts.length;
  stmts.push(
    db
      .prepare(
        `INSERT INTO link_payments (id, link_id, seller_id, reference, checkout_key, request_hash, idempotency_key, amount,
           list_amount, description, single_use, phone_hash, phone_masked, phone_enc, buyer_opt_in, scenario, status, day,
           created_at, updated_at)
         SELECT ?, l.id, l.seller_id, ?, ?, ?, ?, ?, ?, l.description, CASE WHEN l.use_mode = 'single' THEN 1 ELSE 0 END,
           ?, ?, ?, ?, ?, 'requesting', ?, ?, ?
         FROM links l
         WHERE l.id = ? AND l.status = 'active' AND (l.expires_at IS NULL OR l.expires_at > ?)
           AND ((l.use_mode = 'single' AND l.claim_payment_id = ?)
                OR (l.use_mode = 'multi' AND (l.max_uses IS NULL OR l.paid_count < l.max_uses)))
           AND NOT EXISTS
               (SELECT 1 FROM link_payments o WHERE o.link_id = l.id AND o.phone_hash = ? AND o.status IN ('requesting', 'pending'))`,
      )
      .bind(
        paymentId,
        newReference(),
        input.checkout_key,
        requestHash,
        idemKey,
        amount.charge,
        amount.listAmount,
        phoneHash,
        maskPhone(phone),
        phoneEnc,
        input.opt_in === true ? 1 : 0,
        scenario,
        nairobiDate(now),
        now,
        now,
        link.id,
        now,
        paymentId,
        phoneHash,
      ),
  );
  if (single) {
    // If the payment was not written (a guard refused it), do not leave the claim behind.
    stmts.push(
      db
        .prepare(
          `UPDATE links SET claim_payment_id = NULL, claim_phone_hash = NULL, claim_until = NULL
           WHERE id = ? AND claim_payment_id = ? AND NOT EXISTS (SELECT 1 FROM link_payments WHERE id = ?)`,
        )
        .bind(link.id, paymentId, paymentId),
    );
  }
  stmts.push(
    hitStmt(db, `pay-address:${ctx.ipHash}`, now),
    hitStmt(db, `pay-link:${link.id}`, now),
    hitStmt(db, `pay-phone:${phoneHash}`, now),
    auditStmt(
      db,
      now,
      {
        sellerId: link.seller_id,
        actorId: null,
        action: 'payment_created',
        subject: paymentId,
        detail: { link: link.id, amount: amount.charge, ...(scenario ? { scenario } : {}) },
        ipHash: ctx.ipHash,
      },
      { sql: 'EXISTS (SELECT 1 FROM link_payments WHERE id = ?)', args: [paymentId] },
    ),
  );

  let results: D1Result[];
  try {
    results = await db.batch(stmts);
  } catch (e) {
    // Lost a race with the same checkout key: the other request's payment stands.
    const raced = await db
      .prepare('SELECT * FROM link_payments WHERE link_id = ? AND checkout_key = ?')
      .bind(link.id, input.checkout_key)
      .first<PaymentRow>();
    if (raced) return replay(ctx, raced, requestHash);
    throw e;
  }
  if ((results[insertAt]?.meta.changes ?? 0) === 0) {
    // The same submission may have been written by a parallel request a moment ago: that payment stands.
    const raced = await db
      .prepare('SELECT * FROM link_payments WHERE link_id = ? AND checkout_key = ?')
      .bind(link.id, input.checkout_key)
      .first<PaymentRow>();
    if (raced) return replay(ctx, raced, requestHash);
    const fresh = await getLink(db, link.id);
    const why = fresh ? linkAvailability(fresh, ctx.now(), phoneHash) : 'disabled';
    if (why !== 'ok') throw availabilityError(why);
    throw new ApiError(409, 'payment_open', 'A payment request for this link is already waiting for your phone.');
  }
  const payment = (await getPayment(db, paymentId))!;
  await sendCreate(ctx, payment, phone);
  return { payment: (await getPayment(db, paymentId))!, created: true };
}

async function replay(
  ctx: PayCtx,
  payment: PaymentRow,
  requestHash: string,
): Promise<{ payment: PaymentRow; created: boolean }> {
  if (payment.request_hash !== requestHash) {
    throw new ApiError(
      409,
      'idempotency_conflict',
      'This payment was already started with a different number or amount. Start again.',
    );
  }
  return { payment: await progressPayment(ctx, payment), created: false };
}

async function assertPaymentRate(ctx: PayCtx, linkId: string, phoneHash: string): Promise<void> {
  const now = ctx.now();
  const checks: [string, { max: number; windowMs: number }, string][] = [
    [`pay-link:${linkId}`, LIMITS.paymentsPerLink, 'Too many payment attempts on this link. Wait a few minutes.'],
    [
      `pay-phone:${phoneHash}`,
      LIMITS.paymentsPerPhone,
      'Too many payment requests to this number. Wait a few minutes.',
    ],
    [
      `pay-address:${ctx.ipHash}`,
      LIMITS.paymentsPerAddress,
      'Too many payment attempts from this connection. Wait a few minutes.',
    ],
  ];
  const counts = await Promise.all(checks.map(([bucket, l]) => countSince(ctx.db, bucket, now - l.windowMs)));
  for (const [i, [, l, message]] of checks.entries()) {
    const c = counts[i]!;
    if (c.count >= l.max) {
      const retryAfter = Math.max(1, Math.ceil(((c.oldest ?? now) + l.windowMs - now) / 1000));
      throw new ApiError(429, 'rate_limited', message, undefined, retryAfter);
    }
  }
}

function createBody(p: PaymentRow, phone: string) {
  return {
    amount: p.amount,
    phone,
    reference: p.reference,
    description: p.description,
    ...(p.scenario ? { scenario: p.scenario } : {}),
  };
}

/** Sends (or re-sends, with the same Idempotency-Key and body) the create request for a payment. */
async function sendCreate(ctx: PayCtx, payment: PaymentRow, phone: string): Promise<void> {
  await ctx.db.prepare('UPDATE link_payments SET last_checked_at = ? WHERE id = ?').bind(ctx.now(), payment.id).run();
  const res = await ctx.gateway.createPayment(createBody(payment, phone), payment.idempotency_key);
  if (res.kind === 'unavailable') await noteUnclearAnswer(ctx, payment.id);
  await applyResponse(ctx, payment.id, res);
}

/** Records that a create request got no clear answer, for the back-off. The outcome is unknown, never a failure. */
async function noteUnclearAnswer(ctx: PayCtx, paymentId: string): Promise<void> {
  await ctx.db
    .prepare('UPDATE link_payments SET send_failures = send_failures + 1, last_checked_at = ? WHERE id = ?')
    .bind(ctx.now(), paymentId)
    .run();
}

/**
 * The create got no clear answer for the whole window plus margin. We cannot know whether a prompt was sent, so the
 * payment needs a person. It is never shown as failed or as not charged, and nothing is re-sent after this, so a
 * prompt cannot appear after the buyer has been told to check.
 */
async function giveUpOnCreate(ctx: PayCtx, payment: PaymentRow): Promise<void> {
  const { db } = ctx;
  const now = ctx.now();
  const token = randomId('tok', 8);
  const flags = mergeFlags(parseFlags(payment.flags), ['gateway_unreachable']);
  await db.batch([
    db
      .prepare(
        `UPDATE link_payments SET status = 'needs_review', confirming = 0, flags = ?, reason = 'gateway_unreachable',
           phone_enc = NULL, settled_at = ?, version = version + 1, updated_at = ?, apply_token = ?
         WHERE id = ? AND version = ? AND status = 'requesting'`,
      )
      .bind(JSON.stringify(flags), now, now, token, payment.id, payment.version),
    holdClaimStmt(db, payment.id, token),
    auditStmt(
      db,
      now,
      {
        sellerId: payment.seller_id,
        actorId: null,
        action: 'payment_status',
        subject: payment.id,
        detail: {
          from: 'requesting',
          to: 'needs_review',
          reason: 'gateway_unreachable',
          unclear_answers: payment.send_failures,
        },
      },
      { sql: 'EXISTS (SELECT 1 FROM link_payments WHERE id = ? AND apply_token = ?)', args: [payment.id, token] },
    ),
  ]);
}

const CLAIM_APPLIED = 'EXISTS (SELECT 1 FROM link_payments WHERE id = ? AND apply_token = ?)';

/** A payment that needs a person keeps its single-use claim until the person decides. */
function holdClaimStmt(db: D1Database, paymentId: string, token: string): D1PreparedStatement {
  return db
    .prepare(`UPDATE links SET claim_until = ? WHERE claim_payment_id = ? AND ${CLAIM_APPLIED}`)
    .bind(HELD_FOR_REVIEW, paymentId, paymentId, token);
}

function releaseClaimStmt(db: D1Database, paymentId: string, token: string): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE links SET claim_payment_id = NULL, claim_phone_hash = NULL, claim_until = NULL
       WHERE claim_payment_id = ? AND ${CLAIM_APPLIED}`,
    )
    .bind(paymentId, paymentId, token);
}

/** Applies a gateway answer to a payment. Safe to call repeatedly with the same answer. */
export async function applyResponse(ctx: PayCtx, paymentId: string, res: GatewayResponse): Promise<void> {
  const pay = await getPayment(ctx.db, paymentId);
  if (!pay) return;
  const patch = patchFromResponse(res, { amount: pay.amount, reference: pay.reference });
  if (!patch) return; // No usable answer: the outcome is unknown, so nothing changes. The next poll asks again.
  await applyPatch(ctx, paymentId, patch);
}

async function applyPatch(ctx: PayCtx, paymentId: string, patch: PaymentPatch, tries = 0): Promise<void> {
  const { db } = ctx;
  const now = ctx.now();
  const pay = await getPayment(db, paymentId);
  if (!pay || pay.status === 'succeeded') return;
  if (!acceptsPatch(pay.status, patch.status)) return;

  const oldFlags = parseFlags(pay.flags);
  const flags = mergeFlags(oldFlags, patch.flags);
  const confirming = patch.status === 'pending' && patch.confirming ? 1 : 0;
  const statusChanged = pay.status !== patch.status;
  const unchanged =
    !statusChanged &&
    confirming === pay.confirming &&
    flags.length === oldFlags.length &&
    (patch.gatewayPaymentId === null || patch.gatewayPaymentId === pay.gateway_payment_id) &&
    (patch.expiresAt === null || patch.expiresAt === pay.expires_at);
  if (unchanged) return;

  const token = randomId('tok', 8);
  if (patch.status === 'succeeded') {
    await settleSuccess(ctx, pay, patch, flags, token, tries);
    return;
  }

  const open = OPEN.includes(patch.status);
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE link_payments SET status = ?, confirming = ?, reason = COALESCE(?, reason), result_desc = ?, flags = ?,
           gateway_payment_id = COALESCE(?, gateway_payment_id), expires_at = COALESCE(?, expires_at),
           settled_at = CASE WHEN ? THEN ? ELSE settled_at END, phone_enc = CASE WHEN ? THEN phone_enc ELSE NULL END,
           version = version + 1, updated_at = ?, apply_token = ?
         WHERE id = ? AND version = ?`,
      )
      .bind(
        patch.status,
        confirming,
        patch.reason,
        patch.resultDesc,
        JSON.stringify(flags),
        patch.gatewayPaymentId,
        patch.expiresAt,
        statusChanged && !open ? 1 : 0,
        now,
        open ? 1 : 0,
        now,
        token,
        pay.id,
        pay.version,
      ),
  ];
  if (patch.status === 'failed' || patch.status === 'cancelled') stmts.push(releaseClaimStmt(db, pay.id, token));
  if (patch.status === 'needs_review') stmts.push(holdClaimStmt(db, pay.id, token));
  if (statusChanged) {
    stmts.push(
      auditStmt(
        db,
        now,
        {
          sellerId: pay.seller_id,
          actorId: null,
          action: 'payment_status',
          subject: pay.id,
          detail: {
            from: pay.status,
            to: patch.status,
            ...(patch.flags.length ? { flags: patch.flags } : {}),
            ...(patch.reason ? { reason: patch.reason } : {}),
          },
        },
        { sql: CLAIM_APPLIED, args: [pay.id, token] },
      ),
    );
  }
  const results = await db.batch(stmts);
  if ((results[0]?.meta.changes ?? 0) === 0 && tries < 2) {
    // The payment changed under us (another poll or the cron job). Recompute from fresh rows.
    await applyPatch(ctx, paymentId, patch, tries + 1);
  }
}

/**
 * Records a verified success. One transaction: the payment becomes succeeded, whether it counts is decided against
 * the link's limits in that same statement, and only a counted success gets a receipt and consumes a place.
 */
async function settleSuccess(
  ctx: PayCtx,
  pay: PaymentRow,
  patch: PaymentPatch,
  flags: string[],
  token: string,
  tries: number,
): Promise<void> {
  const { db, cfg } = ctx;
  const now = ctx.now();
  const receiptId = await newSignedId(cfg.signingSecret, 'receipt');
  const fields = {
    id: receiptId,
    paymentId: pay.id,
    linkId: pay.link_id,
    sellerId: pay.seller_id,
    amount: pay.amount,
    mpesaReceipt: patch.receipt ?? '',
    paidAt: now,
  };
  const proof = await receiptProof(cfg.signingSecret, fields);
  const seller = await db
    .prepare('SELECT display_name FROM sellers WHERE id = ?')
    .bind(pay.seller_id)
    .first<{ display_name: string }>();

  const results = await db.batch([
    db
      .prepare(
        `UPDATE link_payments SET status = 'succeeded', confirming = 0, mpesa_receipt = ?, result_desc = ?, flags = ?,
           gateway_payment_id = COALESCE(?, gateway_payment_id), settled_at = ?, phone_enc = NULL,
           counted = CASE WHEN (
             SELECT CASE WHEN l.use_mode = 'single' THEN l.settled = 0
                         ELSE (l.max_uses IS NULL OR l.paid_count < l.max_uses) END
             FROM links l WHERE l.id = link_payments.link_id) THEN 1 ELSE 0 END,
           version = version + 1, updated_at = ?, apply_token = ?
         WHERE id = ? AND version = ? AND status <> 'succeeded'`,
      )
      .bind(
        patch.receipt,
        patch.resultDesc,
        JSON.stringify(flags),
        patch.gatewayPaymentId,
        now,
        now,
        token,
        pay.id,
        pay.version,
      ),
    // A success that did not count is flagged for a person: a second success on a single-use link, or one past a limit.
    db
      .prepare(
        `UPDATE link_payments SET flags = json_insert(flags, '$[#]', CASE WHEN single_use = 1 THEN 'paid_twice' ELSE 'over_limit' END)
         WHERE id = ? AND apply_token = ? AND counted = 0`,
      )
      .bind(pay.id, token),
    db
      .prepare(
        `INSERT INTO receipts (id, payment_id, link_id, seller_id, code, seller_name, description, amount, mpesa_receipt,
           paid_at, day, proof)
         SELECT ?, p.id, p.link_id, p.seller_id, ?, ?, p.description, p.amount, p.mpesa_receipt, ?, ?, ?
         FROM link_payments p WHERE p.id = ? AND p.apply_token = ? AND p.counted = 1`,
      )
      .bind(receiptId, codeFromProof(proof), seller?.display_name ?? '', now, nairobiDate(now), proof, pay.id, token),
    db
      .prepare(
        `UPDATE links SET paid_count = paid_count + 1,
           settled = CASE WHEN use_mode = 'single' THEN 1 ELSE settled END,
           claim_payment_id = CASE WHEN use_mode = 'single' THEN NULL ELSE claim_payment_id END,
           claim_phone_hash = CASE WHEN use_mode = 'single' THEN NULL ELSE claim_phone_hash END,
           claim_until = CASE WHEN use_mode = 'single' THEN NULL ELSE claim_until END,
           updated_at = ?
         WHERE id = ? AND EXISTS (SELECT 1 FROM link_payments WHERE id = ? AND apply_token = ? AND counted = 1)`,
      )
      .bind(now, pay.link_id, pay.id, token),
    auditStmt(
      db,
      now,
      {
        sellerId: pay.seller_id,
        actorId: null,
        action: 'payment_succeeded',
        subject: pay.id,
        detail: { amount: pay.amount, link: pay.link_id },
      },
      { sql: CLAIM_APPLIED, args: [pay.id, token] },
    ),
    auditStmt(
      db,
      now,
      {
        sellerId: pay.seller_id,
        actorId: null,
        action: 'payment_not_counted',
        subject: pay.id,
        detail: { amount: pay.amount, link: pay.link_id },
      },
      {
        sql: 'EXISTS (SELECT 1 FROM link_payments WHERE id = ? AND apply_token = ? AND counted = 0)',
        args: [pay.id, token],
      },
    ),
  ]);
  if ((results[0]?.meta.changes ?? 0) === 0 && tries < 2) await applyPatch(ctx, pay.id, { ...patch }, tries + 1);
}

/**
 * Brings a payment up to date with the gateway if it is still open (or timed out recently and a late result may
 * arrive). Called by status polls (at most once a second per payment) and by the cron job.
 */
export async function progressPayment(
  ctx: PayCtx,
  payment: PaymentRow,
  minIntervalMs = POLL_MIN_INTERVAL_MS,
  opts: { skipBackoff?: boolean } = {},
): Promise<PaymentRow> {
  const open = payment.status === 'requesting' || payment.status === 'pending';
  const lateCheck = payment.status === 'timed_out' && ctx.now() - (payment.settled_at ?? 0) < LATE_WATCH_MS;
  if (!open && !lateCheck) return payment;
  const now = ctx.now();
  const unanswered = payment.status === 'requesting' || !payment.gateway_payment_id;
  let waitMs = minIntervalMs;
  if (unanswered) {
    if (now - payment.created_at >= giveUpAfterMs(ctx.cfg)) {
      await giveUpOnCreate(ctx, payment);
      return (await getPayment(ctx.db, payment.id)) ?? payment;
    }
    if (!opts.skipBackoff) waitMs = Math.max(waitMs, resendBackoffMs(payment.send_failures));
  }
  // Claim the check so concurrent polls do not all call the gateway.
  const claim = await ctx.db
    .prepare(
      'UPDATE link_payments SET last_checked_at = ? WHERE id = ? AND last_checked_at = ? AND ? - last_checked_at >= ?',
    )
    .bind(now, payment.id, payment.last_checked_at, now, waitMs)
    .run();
  if (claim.meta.changes === 0) return (await getPayment(ctx.db, payment.id)) ?? payment;

  if (unanswered) {
    // The create's outcome is unknown. Re-send it with the same Idempotency-Key and body: the gateway returns the
    // existing payment if it made one, and creates it otherwise. Never a second prompt.
    if (!payment.phone_enc) return payment;
    const phone = await decryptText(ctx.cfg.dataSecret, payment.phone_enc, `pay:${payment.id}`);
    const res = await ctx.gateway.createPayment(createBody(payment, phone), payment.idempotency_key);
    // A 429 on a re-send says nothing about the original request, which may have created the payment.
    if (res.kind === 'rate_limited') return payment;
    if (res.kind === 'unavailable') await noteUnclearAnswer(ctx, payment.id);
    await applyResponse(ctx, payment.id, res);
    return (await getPayment(ctx.db, payment.id)) ?? payment;
  }
  const pastDeadline = payment.expires_at !== null && now > payment.expires_at + REFRESH_AFTER_DEADLINE_MS;
  const res =
    payment.status === 'pending' && pastDeadline
      ? await ctx.gateway.refreshPayment(payment.gateway_payment_id!)
      : await ctx.gateway.getPayment(payment.gateway_payment_id!);
  if (res.kind === 'rate_limited' || res.kind === 'rejected') return payment; // keep the last known state
  await applyResponse(ctx, payment.id, res);
  return (await getPayment(ctx.db, payment.id)) ?? payment;
}

/** "Retry now" for a payment whose create the gateway has not clearly answered. Same request, same key. */
export async function resendNow(ctx: PayCtx, payment: PaymentRow): Promise<PaymentRow> {
  if (payment.status !== 'requesting') return progressPayment(ctx, payment);
  return progressPayment(ctx, payment, 0, { skipBackoff: true });
}

export const canRetry = (status: PaymentStatus): boolean => RETRYABLE.includes(status);

export type Resolution = 'received' | 'not_received' | 'acknowledged';

/**
 * A person's decision on a payment that needs one. Owner only (checked by the route). The decision is recorded with a
 * note and the actor and never counts towards verified totals: money is "collected" only when the gateway said so.
 *  - needs_review: `received` (the seller saw the money in M-Pesa; a single-use link is then consumed) or
 *    `not_received` (the link is released).
 *  - succeeded but not counted (a second payment on a single-use link): `acknowledged`.
 */
export async function resolvePayment(
  ctx: PayCtx,
  auth: Auth,
  payment: PaymentRow,
  resolution: Resolution,
  note: string,
): Promise<PaymentRow> {
  const { db } = ctx;
  const now = ctx.now();
  const needsReview = payment.status === 'needs_review';
  const paidTwice = payment.status === 'succeeded' && payment.counted === 0;
  if (payment.resolution !== null)
    throw new ApiError(409, 'already_resolved', 'This payment has already been dealt with.');
  if (!(needsReview || paidTwice)) throw new ApiError(409, 'not_resolvable', 'This payment does not need a decision.');
  if ((needsReview && resolution === 'acknowledged') || (paidTwice && resolution !== 'acknowledged'))
    throw new ApiError(422, 'validation_error', 'That decision does not fit this payment.', 'resolution');

  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE link_payments SET resolution = ?, resolution_note = ?, resolved_by = ?, resolved_at = ?, updated_at = ?,
           version = version + 1
         WHERE id = ? AND resolution IS NULL`,
      )
      .bind(resolution, note, auth.user.id, now, now, payment.id),
  ];
  const resolved = `EXISTS (SELECT 1 FROM link_payments WHERE id = ? AND resolution = ? AND resolved_at = ?)`;
  if (resolution === 'received') {
    // The seller says the money arrived: a single-use link is consumed, but nothing is counted as verified.
    stmts.push(
      db
        .prepare(
          `UPDATE links SET settled = CASE WHEN use_mode = 'single' THEN 1 ELSE settled END,
             claim_payment_id = NULL, claim_phone_hash = NULL, claim_until = NULL, updated_at = ?
           WHERE id = ? AND ${resolved}`,
        )
        .bind(now, payment.link_id, payment.id, resolution, now),
    );
  } else if (resolution === 'not_received') {
    stmts.push(
      db
        .prepare(
          `UPDATE links SET claim_payment_id = NULL, claim_phone_hash = NULL, claim_until = NULL, updated_at = ?
           WHERE id = ? AND claim_payment_id = ? AND ${resolved}`,
        )
        .bind(now, payment.link_id, payment.id, payment.id, resolution, now),
    );
  }
  stmts.push(
    auditStmt(
      db,
      now,
      {
        sellerId: payment.seller_id,
        actorId: auth.user.id,
        action: 'payment_resolved',
        subject: payment.id,
        detail: { resolution, note, status: payment.status, amount: payment.amount },
        ipHash: ctx.ipHash,
      },
      { sql: resolved, args: [payment.id, resolution, now] },
    ),
  );
  const results = await db.batch(stmts);
  if ((results[0]?.meta.changes ?? 0) === 0)
    throw new ApiError(409, 'already_resolved', 'This payment has already been dealt with.');
  return (await getPayment(db, payment.id))!;
}

/** Validates the note a person must give with a resolution. */
export function checkNote(raw: unknown): string {
  const t = typeof raw === 'string' ? raw.trim() : '';
  if (t.length < 3 || t.length > 120)
    throw new ApiError(422, 'validation_error', 'Add a short note (3 to 120 characters).', 'note');
  return t;
}
