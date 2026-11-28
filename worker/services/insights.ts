/** The owner's figures, the needs-attention list, the day close and the CSV export. */
import { displayCode } from '../domain/ids';
import { attentionReasons, parseFlags } from '../domain/payment-state';
import { countOutcomes, csvExport, repeatBuyers, successRate, type ExportRow } from '../domain/insights';
import { addDays, isValidDate, nairobiDate, nairobiDayBounds } from '../../shared/time';
import { auditStmt } from '../lib/audit';
import { ApiError } from '../lib/http';
import type { Auth } from '../types';
import { listLinks, sellerLinkView } from './links';
import type { PaymentRow } from './payments';
import { sellerPaymentView } from './views';

interface Ctx {
  db: D1Database;
  now: () => number;
  ipHash: string;
}

const DAY_MS = 86_400_000;

export function requireDay(raw: string | undefined, now: number): string {
  const day = raw ?? nairobiDate(now);
  if (!isValidDate(day)) throw new ApiError(400, 'validation_error', 'day must be YYYY-MM-DD.', 'day');
  return day;
}

async function money(db: D1Database, sellerId: string, day: string) {
  const r = await db
    .prepare('SELECT COALESCE(SUM(amount), 0) AS kes, COUNT(*) AS n FROM receipts WHERE seller_id = ? AND day = ?')
    .bind(sellerId, day)
    .first<{ kes: number; n: number }>();
  return { collected_kes: r?.kes ?? 0, paid_count: r?.n ?? 0 };
}

async function receiptCodes(db: D1Database, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .prepare(`SELECT payment_id, code FROM receipts WHERE payment_id IN (${ids.map(() => '?').join(',')})`)
    .bind(...ids)
    .all<{ payment_id: string; code: string }>();
  return new Map(rows.results.map((r) => [r.payment_id, r.code]));
}

type LinkInfo = Map<string, { description: string; internal_ref: string | null }>;

async function linkInfo(db: D1Database, ids: string[]): Promise<LinkInfo> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = await db
    .prepare(`SELECT id, description, internal_ref FROM links WHERE id IN (${unique.map(() => '?').join(',')})`)
    .bind(...unique)
    .all<{ id: string; description: string; internal_ref: string | null }>();
  return new Map(rows.results.map((r) => [r.id, r]));
}

export async function paymentViews(db: D1Database, rows: PaymentRow[], now: number) {
  const [codes, links] = await Promise.all([
    receiptCodes(
      db,
      rows.filter((r) => r.counted === 1).map((r) => r.id),
    ),
    linkInfo(
      db,
      rows.map((r) => r.link_id),
    ),
  ]);
  return rows.map((p) =>
    sellerPaymentView(p, {
      linkDescription: links.get(p.link_id)?.description ?? p.description,
      internalRef: links.get(p.link_id)?.internal_ref ?? null,
      receiptCode: codes.has(p.id) ? displayCode(codes.get(p.id)!) : null,
      now,
    }),
  );
}

/** Everything that needs a person, across all days, oldest first. */
export async function attentionList(db: D1Database, sellerId: string, now: number) {
  const rows = await db
    .prepare(
      `SELECT * FROM link_payments
       WHERE seller_id = ? AND resolution IS NULL
         AND (status = 'needs_review' OR (status = 'succeeded' AND counted = 0) OR status IN ('requesting', 'pending')
              OR flags <> '[]')
       ORDER BY created_at DESC LIMIT 100`,
    )
    .bind(sellerId)
    .all<PaymentRow>();
  const needing = rows.results.filter(
    (p) =>
      attentionReasons(
        {
          status: p.status,
          counted: p.counted === 1,
          flags: parseFlags(p.flags),
          resolved: false,
          created_at: p.created_at,
          expires_at: p.expires_at,
        },
        now,
      ).length > 0,
  );
  return paymentViews(db, needing, now);
}

export async function dashboard(ctx: Ctx, auth: Auth, day: string) {
  const { db } = ctx;
  const now = ctx.now();
  const sellerId = auth.seller.id;
  const { start, end } = nairobiDayBounds(day);
  const [paid, outcomesRows, hand, recent, yesterday, attention, repeat, links, closeRow] = await Promise.all([
    money(db, sellerId, day),
    db
      .prepare('SELECT status, counted FROM link_payments WHERE seller_id = ? AND day = ?')
      .bind(sellerId, day)
      .all<{ status: string; counted: number }>(),
    db
      .prepare(
        `SELECT COALESCE(SUM(amount), 0) AS kes, COUNT(*) AS n FROM link_payments
         WHERE seller_id = ? AND resolution = 'received' AND resolved_at >= ? AND resolved_at < ?`,
      )
      .bind(sellerId, start, end)
      .first<{ kes: number; n: number }>(),
    db
      .prepare('SELECT * FROM link_payments WHERE seller_id = ? AND day = ? ORDER BY created_at DESC LIMIT 25')
      .bind(sellerId, day)
      .all<PaymentRow>(),
    money(db, sellerId, addDays(day, -1)),
    attentionList(db, sellerId, now),
    db
      .prepare(
        `SELECT phone_masked, phone_hash, amount FROM link_payments
         WHERE seller_id = ? AND counted = 1 AND buyer_opt_in = 1 AND phone_hash IS NOT NULL AND created_at > ?`,
      )
      .bind(sellerId, now - 90 * DAY_MS)
      .all<{ phone_masked: string | null; phone_hash: string | null; amount: number }>(),
    listLinks(db, sellerId),
    db
      .prepare('SELECT * FROM day_closes WHERE seller_id = ? AND day = ?')
      .bind(sellerId, day)
      .first<{ closed_by: string; closed_at: number; summary: string }>(),
  ]);
  const outcomes = countOutcomes(outcomesRows.results);
  const rate = successRate(outcomes);

  let close: unknown = { closed: false };
  if (closeRow) {
    const after = await db
      .prepare(
        'SELECT COALESCE(SUM(amount), 0) AS kes, COUNT(*) AS n FROM receipts WHERE seller_id = ? AND day = ? AND paid_at > ?',
      )
      .bind(sellerId, day, closeRow.closed_at)
      .first<{ kes: number; n: number }>();
    const by = await db
      .prepare('SELECT name FROM users WHERE id = ?')
      .bind(closeRow.closed_by)
      .first<{ name: string }>();
    close = {
      closed: true,
      closed_at: new Date(closeRow.closed_at).toISOString(),
      closed_by_name: by?.name ?? 'Unknown',
      summary: JSON.parse(closeRow.summary) as unknown,
      after_close: { collected_kes: after?.kes ?? 0, paid_count: after?.n ?? 0 },
    };
  }

  const linkViews = links.map((l) => sellerLinkView(l, now));
  return {
    day,
    is_today: day === nairobiDate(now),
    generated_at: new Date(now).toISOString(),
    collected_kes: paid.collected_kes,
    paid_count: paid.paid_count,
    average_kes: paid.paid_count ? Math.round(paid.collected_kes / paid.paid_count) : null,
    yesterday_kes: yesterday.collected_kes,
    attempts: outcomesRows.results.length,
    success: rate,
    outcomes,
    hand_recorded: { count: hand?.n ?? 0, amount_kes: hand?.kes ?? 0 },
    attention,
    recent: await paymentViews(db, recent.results, now),
    repeat_buyers: repeatBuyers(repeat.results),
    links: {
      active: linkViews.filter((l) => l.state === 'ok' || l.state === 'claimed').length,
      paid: linkViews.filter((l) => l.state === 'paid' || l.state === 'limit_reached').length,
      expired: linkViews.filter((l) => l.state === 'expired').length,
      off: linkViews.filter((l) => l.state === 'disabled' || l.state === 'held').length,
    },
    close,
  };
}

/**
 * Closes a day: freezes that day's figures in an immutable row. The money figures are computed from the receipts
 * inside the same statement that inserts the row, so the frozen total equals the receipts at that instant. Closing
 * twice returns the first close. A payment that succeeds afterwards is shown as "after close"; the frozen row never
 * changes.
 */
export async function closeDay(ctx: Ctx, auth: Auth, day: string): Promise<void> {
  const { db } = ctx;
  const now = ctx.now();
  if (day > nairobiDate(now))
    throw new ApiError(422, 'validation_error', 'You cannot close a day that has not happened.', 'day');
  const waiting = await db
    .prepare(
      "SELECT COUNT(*) AS n FROM link_payments WHERE seller_id = ? AND day = ? AND status IN ('requesting', 'pending')",
    )
    .bind(auth.seller.id, day)
    .first<{ n: number }>();
  if ((waiting?.n ?? 0) > 0)
    throw new ApiError(
      409,
      'payments_waiting',
      `${waiting!.n} ${waiting!.n === 1 ? 'payment is' : 'payments are'} still waiting for a buyer. Close the day when they have finished.`,
    );
  const outcomes = await db
    .prepare('SELECT status, counted FROM link_payments WHERE seller_id = ? AND day = ?')
    .bind(auth.seller.id, day)
    .all<{ status: string; counted: number }>();
  const counts = countOutcomes(outcomes.results);
  const attention = (await attentionList(db, auth.seller.id, now)).length;
  const rate = successRate(counts);
  const base = JSON.stringify({
    requested_count: outcomes.results.length,
    success_percent: rate.percent,
    outcomes: counts,
    attention_count: attention,
  });
  await db.batch([
    db
      .prepare(
        `INSERT INTO day_closes (seller_id, day, closed_by, closed_at, summary)
         SELECT ?, ?, ?, ?, json_set(?, '$.collected_kes', COALESCE(SUM(amount), 0), '$.paid_count', COUNT(*))
         FROM receipts WHERE seller_id = ? AND day = ?
         ON CONFLICT (seller_id, day) DO NOTHING`,
      )
      .bind(auth.seller.id, day, auth.user.id, now, base, auth.seller.id, day),
    auditStmt(
      db,
      now,
      { sellerId: auth.seller.id, actorId: auth.user.id, action: 'day_closed', subject: day, ipHash: ctx.ipHash },
      {
        sql: 'EXISTS (SELECT 1 FROM day_closes WHERE seller_id = ? AND day = ? AND closed_at = ? AND closed_by = ?)',
        args: [auth.seller.id, day, now, auth.user.id],
      },
    ),
  ]);
}

export async function exportCsvFor(ctx: Ctx, auth: Auth, day: string): Promise<string> {
  const { db } = ctx;
  const rows = await db
    .prepare(
      `SELECT p.created_at, p.settled_at, l.description AS link_description, l.internal_ref, p.amount, p.status, p.counted,
         p.phone_masked, p.mpesa_receipt, r.code AS receipt_code, p.resolution
       FROM link_payments p JOIN links l ON l.id = p.link_id LEFT JOIN receipts r ON r.payment_id = p.id
       WHERE p.seller_id = ? AND p.day = ? ORDER BY p.created_at`,
    )
    .bind(auth.seller.id, day)
    .all<ExportRow>();
  await auditStmt(ctx.db, ctx.now(), {
    sellerId: auth.seller.id,
    actorId: auth.user.id,
    action: 'export',
    subject: day,
    detail: { rows: rows.results.length },
    ipHash: ctx.ipHash,
  }).run();
  return csvExport(
    rows.results.map((r) => ({ ...r, receipt_code: r.receipt_code ? displayCode(r.receipt_code) : null })),
  );
}
