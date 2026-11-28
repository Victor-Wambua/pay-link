/** "Report this link": any buyer can; three distinct reporters put a link on hold until the owner reviews it. */
import { auditStmt } from '../lib/audit';
import { ApiError } from '../lib/http';
import { countSince, hitStmt, LIMITS } from '../lib/ratelimit';
import type { LinkRow } from './payments';

export const REPORT_REASONS = ['scam', 'wrong_amount', 'not_the_seller', 'other'] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];
/** Distinct reporters needed to hold a link. */
export const HOLD_AFTER_REPORTS = 3;

export async function reportLink(
  ctx: { db: D1Database; now: () => number; ipHash: string; reporterHash: string },
  link: LinkRow,
  reason: ReportReason,
  note: string | null,
): Promise<{ held: boolean }> {
  const { db } = ctx;
  const now = ctx.now();
  const { windowMs, max } = LIMITS.reportsPerAddress;
  const recent = await countSince(db, `report:${ctx.ipHash}`, now - windowMs);
  if (recent.count >= max)
    throw new ApiError(
      429,
      'rate_limited',
      'You have sent several reports already. Wait a while.',
      undefined,
      Math.max(1, Math.ceil(((recent.oldest ?? now) + windowMs - now) / 1000)),
    );
  await db.batch([
    hitStmt(db, `report:${ctx.ipHash}`, now),
    // One report per address per link; sending it again changes nothing.
    db
      .prepare(
        'INSERT OR IGNORE INTO reports (link_id, reason, note, reporter_hash, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .bind(link.id, reason, note, ctx.reporterHash, now),
    db
      .prepare(
        `UPDATE links SET status = 'held', updated_at = ?
         WHERE id = ? AND status = 'active'
           AND (SELECT COUNT(*) FROM reports WHERE link_id = ? AND reviewed = 0) >= ?`,
      )
      .bind(now, link.id, link.id, HOLD_AFTER_REPORTS),
    auditStmt(db, now, {
      sellerId: link.seller_id,
      actorId: null,
      action: 'link_reported',
      subject: link.id,
      detail: { reason },
      ipHash: ctx.ipHash,
    }),
  ]);
  const now2 = await db.prepare('SELECT status FROM links WHERE id = ?').bind(link.id).first<{ status: string }>();
  return { held: now2?.status === 'held' };
}

export async function listReports(db: D1Database, sellerId: string) {
  const rows = await db
    .prepare(
      `SELECT r.id, r.link_id, r.reason, r.note, r.created_at, r.reviewed, l.description, l.status AS link_status
       FROM reports r JOIN links l ON l.id = r.link_id WHERE l.seller_id = ? ORDER BY r.created_at DESC LIMIT 100`,
    )
    .bind(sellerId)
    .all<{
      id: number;
      link_id: string;
      reason: string;
      note: string | null;
      created_at: number;
      reviewed: number;
      description: string;
      link_status: string;
    }>();
  return rows.results.map((r) => ({
    id: r.id,
    link_id: r.link_id,
    link_description: r.description,
    link_status: r.link_status,
    reason: r.reason,
    note: r.note,
    reviewed: r.reviewed === 1,
    created_at: new Date(r.created_at).toISOString(),
  }));
}
