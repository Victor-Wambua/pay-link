/** Receipts and their verification. A receipt exists only for a counted, gateway-verified payment. */
import { codeFromProof, displayCode, isSignedId, normaliseCode, receiptProof } from '../domain/ids';
import type { Config } from '../env';
import { auditStmt } from '../lib/audit';
import { timingSafeEqual } from '../lib/crypto';
import { ApiError } from '../lib/http';
import { countSince, hitStmt, LIMITS } from '../lib/ratelimit';

interface ReceiptRow {
  id: string;
  payment_id: string;
  link_id: string;
  seller_id: string;
  code: string;
  seller_name: string;
  description: string;
  amount: number;
  mpesa_receipt: string;
  paid_at: number;
  day: string;
  proof: string;
}

export interface ReceiptCtx {
  db: D1Database;
  cfg: Config;
  now: () => number;
  ipHash: string;
}

const NOT_FOUND = () => new ApiError(404, 'not_found', 'No such receipt.');

async function intact(cfg: Config, r: ReceiptRow): Promise<boolean> {
  const proof = await receiptProof(cfg.signingSecret, {
    id: r.id,
    paymentId: r.payment_id,
    linkId: r.link_id,
    sellerId: r.seller_id,
    amount: r.amount,
    mpesaReceipt: r.mpesa_receipt,
    paidAt: r.paid_at,
  });
  return timingSafeEqual(proof, r.proof) && codeFromProof(proof) === r.code;
}

const iso = (ms: number) => new Date(ms).toISOString();

/** The buyer's receipt page. The id in the URL is the capability: 80 random bits plus a signature. */
export async function receiptView(ctx: ReceiptCtx, id: string) {
  const { db, cfg } = ctx;
  if (!(await isSignedId(cfg.signingSecret, 'receipt', id))) throw NOT_FOUND();
  const r = await db.prepare('SELECT * FROM receipts WHERE id = ?').bind(id).first<ReceiptRow>();
  if (!r || !(await intact(cfg, r))) throw NOT_FOUND();
  const p = await db
    .prepare('SELECT phone_masked FROM link_payments WHERE id = ?')
    .bind(r.payment_id)
    .first<{ phone_masked: string | null }>();
  return {
    id: r.id,
    code: displayCode(r.code),
    seller_name: r.seller_name,
    description: r.description,
    amount: r.amount,
    mpesa_receipt: r.mpesa_receipt,
    paid_at: iso(r.paid_at),
    phone_masked: p?.phone_masked ?? null,
    link_id: r.link_id,
  };
}

/**
 * Is this code a genuine paid link? Answers with what the seller needs to decide and nothing about the buyer: no number,
 * not even a masked one. Every lookup counts against the caller's limit, found or not, and "not found" never says how
 * close a guess was.
 */
export async function verifyCode(ctx: ReceiptCtx, raw: string) {
  const { db, cfg } = ctx;
  const now = ctx.now();
  const { windowMs, max } = LIMITS.verifyPerAddress;
  const recent = await countSince(db, `verify:${ctx.ipHash}`, now - windowMs);
  if (recent.count >= max)
    throw new ApiError(
      429,
      'rate_limited',
      'Too many checks from this connection. Wait a few minutes.',
      undefined,
      Math.max(1, Math.ceil(((recent.oldest ?? now) + windowMs - now) / 1000)),
    );
  await hitStmt(db, `verify:${ctx.ipHash}`, now).run();
  const code = normaliseCode(raw);
  const r = code ? await db.prepare('SELECT * FROM receipts WHERE code = ?').bind(code).first<ReceiptRow>() : null;
  if (!r || !(await intact(cfg, r)))
    throw new ApiError(404, 'not_found', 'No paid link has that code. Check it and try again.');
  return {
    genuine: true,
    code: displayCode(r.code),
    seller_name: r.seller_name,
    description: r.description,
    amount: r.amount,
    mpesa_receipt: r.mpesa_receipt,
    paid_at: iso(r.paid_at),
  };
}

/** The buyer deletes their number from the payment behind a receipt. The receipt itself holds no number. */
export async function forgetNumber(ctx: ReceiptCtx, id: string): Promise<{ forgotten: boolean }> {
  const { db, cfg } = ctx;
  if (!(await isSignedId(cfg.signingSecret, 'receipt', id))) throw NOT_FOUND();
  const r = await db.prepare('SELECT * FROM receipts WHERE id = ?').bind(id).first<ReceiptRow>();
  if (!r) throw NOT_FOUND();
  const now = ctx.now();
  const res = await db.batch([
    db
      .prepare(
        `UPDATE link_payments SET phone_hash = NULL, phone_masked = NULL, phone_enc = NULL, buyer_opt_in = 0, updated_at = ?
         WHERE id = ? AND (phone_hash IS NOT NULL OR phone_masked IS NOT NULL OR phone_enc IS NOT NULL OR buyer_opt_in = 1)`,
      )
      .bind(now, r.payment_id),
    auditStmt(db, now, {
      sellerId: r.seller_id,
      actorId: null,
      action: 'number_forgotten',
      subject: r.payment_id,
      ipHash: ctx.ipHash,
    }),
  ]);
  return { forgotten: (res[0]?.meta.changes ?? 0) > 0 };
}
