/** Creating and managing links (the seller's side). */
import { checkLinkInput, linkAvailability, type Availability } from '../domain/link-rules';
import { newSignedId } from '../domain/ids';
import { nairobiDate } from '../../shared/time';
import type { Config } from '../env';
import { auditStmt } from '../lib/audit';
import { ApiError } from '../lib/http';
import { countSince, hitStmt, LIMITS } from '../lib/ratelimit';
import type { Auth } from '../types';
import type { LinkRow } from './payments';

export interface LinkCtx {
  db: D1Database;
  cfg: Config;
  now: () => number;
  ipHash: string;
}

export async function createLink(
  ctx: LinkCtx,
  auth: Auth,
  clientKey: string,
  body: Record<string, unknown>,
): Promise<{ link: LinkRow; created: boolean }> {
  const { db, cfg } = ctx;
  const existing = await db
    .prepare('SELECT * FROM links WHERE seller_id = ? AND client_key = ?')
    .bind(auth.seller.id, clientKey)
    .first<LinkRow>();
  if (existing) return { link: existing, created: false };

  const now = ctx.now();
  const checked = checkLinkInput(body, auth.seller.max_link_kes, now);
  if (!checked.ok) throw new ApiError(422, 'validation_error', checked.message, checked.field);
  const { windowMs, max } = LIMITS.linksPerUser;
  const recent = await countSince(db, `link-user:${auth.user.id}`, now - windowMs);
  if (recent.count >= max)
    throw new ApiError(
      429,
      'rate_limited',
      'You are making links very quickly. Wait a few minutes.',
      undefined,
      Math.max(1, Math.ceil(((recent.oldest ?? now) + windowMs - now) / 1000)),
    );

  const t = checked.terms;
  const id = await newSignedId(cfg.signingSecret, 'link');
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO links (id, seller_id, created_by, description, internal_ref, amount_mode, unit_amount, quantity,
             min_amount, max_amount, use_mode, max_uses, expires_at, client_key, day, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          id,
          auth.seller.id,
          auth.user.id,
          t.description,
          t.internal_ref,
          t.amount_mode,
          t.unit_amount,
          t.quantity,
          t.min_amount,
          t.max_amount,
          t.use_mode,
          t.max_uses,
          t.expires_at,
          clientKey,
          nairobiDate(now),
          now,
          now,
        ),
      hitStmt(db, `link-user:${auth.user.id}`, now),
      auditStmt(db, now, {
        sellerId: auth.seller.id,
        actorId: auth.user.id,
        action: 'link_created',
        subject: id,
        detail: { mode: t.amount_mode, use: t.use_mode },
        ipHash: ctx.ipHash,
      }),
    ]);
  } catch (e) {
    const raced = await db
      .prepare('SELECT * FROM links WHERE seller_id = ? AND client_key = ?')
      .bind(auth.seller.id, clientKey)
      .first<LinkRow>();
    if (raced) return { link: raced, created: false };
    throw e;
  }
  return { link: (await db.prepare('SELECT * FROM links WHERE id = ?').bind(id).first<LinkRow>())!, created: true };
}

export interface LinkListRow extends LinkRow {
  collected_kes: number;
  open_count: number;
  attempt_count: number;
}

export async function listLinks(db: D1Database, sellerId: string, limit = 100): Promise<LinkListRow[]> {
  const rows = await db
    .prepare(
      `SELECT l.*,
         COALESCE((SELECT SUM(r.amount) FROM receipts r WHERE r.link_id = l.id), 0) AS collected_kes,
         (SELECT COUNT(*) FROM link_payments p WHERE p.link_id = l.id AND p.status IN ('requesting', 'pending')) AS open_count,
         (SELECT COUNT(*) FROM link_payments p WHERE p.link_id = l.id) AS attempt_count
       FROM links l WHERE l.seller_id = ? ORDER BY l.created_at DESC LIMIT ?`,
    )
    .bind(sellerId, limit)
    .all<LinkListRow>();
  return rows.results;
}

export async function getSellerLink(db: D1Database, sellerId: string, id: string): Promise<LinkRow> {
  const link = await db
    .prepare('SELECT * FROM links WHERE id = ? AND seller_id = ?')
    .bind(id, sellerId)
    .first<LinkRow>();
  if (!link) throw new ApiError(404, 'not_found', 'No such link.');
  return link;
}

export function sellerLinkView(
  l: LinkRow & { collected_kes?: number; open_count?: number; attempt_count?: number },
  now: number,
) {
  const availability: Availability = linkAvailability(l, now, null);
  return {
    id: l.id,
    description: l.description,
    internal_ref: l.internal_ref,
    amount_mode: l.amount_mode,
    unit_amount: l.unit_amount,
    quantity: l.quantity,
    total: l.amount_mode === 'fixed' ? (l.unit_amount ?? 0) * l.quantity : null,
    min_amount: l.min_amount,
    max_amount: l.max_amount,
    use_mode: l.use_mode,
    max_uses: l.max_uses,
    expires_at: l.expires_at ? new Date(l.expires_at).toISOString() : null,
    status: l.status,
    state: availability,
    settled: l.settled === 1,
    paid_count: l.paid_count,
    collected_kes: l.collected_kes ?? null,
    open_count: l.open_count ?? null,
    attempt_count: l.attempt_count ?? null,
    created_at: new Date(l.created_at).toISOString(),
  };
}

/** Switch a link off or on. Anyone signed in may switch off; a held link needs the owner (see reinstateLink). */
export async function setLinkEnabled(ctx: LinkCtx, auth: Auth, link: LinkRow, enabled: boolean): Promise<LinkRow> {
  const { db } = ctx;
  const now = ctx.now();
  if (link.status === 'held')
    throw new ApiError(409, 'link_held', 'This link is under review. The owner can reinstate it.');
  const to = enabled ? 'active' : 'disabled';
  await db.batch([
    db
      .prepare('UPDATE links SET status = ?, updated_at = ? WHERE id = ? AND status <> ?')
      .bind(to, now, link.id, 'held'),
    auditStmt(db, now, {
      sellerId: link.seller_id,
      actorId: auth.user.id,
      action: enabled ? 'link_enabled' : 'link_disabled',
      subject: link.id,
      ipHash: ctx.ipHash,
    }),
  ]);
  return (await db.prepare('SELECT * FROM links WHERE id = ?').bind(link.id).first<LinkRow>())!;
}

/** Owner only: puts a held link back in use and marks its reports as reviewed so they stop counting. */
export async function reinstateLink(ctx: LinkCtx, auth: Auth, link: LinkRow): Promise<LinkRow> {
  const { db } = ctx;
  const now = ctx.now();
  if (link.status !== 'held') throw new ApiError(409, 'not_held', 'This link is not under review.');
  await db.batch([
    db
      .prepare("UPDATE links SET status = 'active', updated_at = ? WHERE id = ? AND status = 'held'")
      .bind(now, link.id),
    db.prepare('UPDATE reports SET reviewed = 1 WHERE link_id = ?').bind(link.id),
    auditStmt(db, now, {
      sellerId: link.seller_id,
      actorId: auth.user.id,
      action: 'link_reinstated',
      subject: link.id,
      ipHash: ctx.ipHash,
    }),
  ]);
  return (await db.prepare('SELECT * FROM links WHERE id = ?').bind(link.id).first<LinkRow>())!;
}
