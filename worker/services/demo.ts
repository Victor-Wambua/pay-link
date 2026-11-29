/**
 * Demo data: the sample links and the reset that puts a demo deployment back to its seed.
 *
 * A reset is only possible when DEMO_MODE is "true". It deletes every link, payment, receipt, report and day close,
 * clears the rate-limit counters and any PIN lockouts, restores the seller's name and limit, and then makes the sample
 * links again. The audit log is never touched: it stays append-only and gets one more entry. Receipts, payments, links
 * and day closes are undeletable by trigger, so the deletes run inside ONE database batch that raises a flag the
 * triggers honour (migrations/0002_demo_reset.sql). The batch is a transaction: if any part fails, nothing is deleted
 * and the flag never stays raised.
 */
import { nairobiDate } from '../../shared/time';
import { nightlyResetDue } from '../domain/demo-reset';
import type { Config } from '../env';
import { auditStmt } from '../lib/audit';
import { ApiError } from '../lib/http';
import type { Auth, SellerRow, UserRow } from '../types';
import { createLink, sellerLinkView, type LinkCtx } from './links';

export const SEED_SELLER_ID = 'seller_demo';
export const SEED_OWNER_ID = 'usr_owner';
export const SEED_DISPLAY_NAME = 'Zuri Leather (demo)';
export const SEED_MAX_LINK_KES = 50_000;

export const SAMPLE_LINKS: Record<string, unknown>[] = [
  {
    description: 'Black leather sandals',
    amount_mode: 'fixed',
    unit_amount: 1500,
    use_mode: 'single',
    internal_ref: 'Instagram DM',
  },
  {
    description: 'Ankara tote bag',
    amount_mode: 'fixed',
    unit_amount: 800,
    quantity: 2,
    use_mode: 'multi',
    max_uses: 10,
  },
  { description: 'Pay what you like', amount_mode: 'open', min_amount: 100, max_amount: 5000, use_mode: 'multi' },
];

export interface DemoCtx extends LinkCtx {
  cfg: Config;
}

/** Makes the three sample links through the normal path, so they follow every rule. Safe to repeat: the keys are fixed. */
export async function seedSampleLinks(ctx: LinkCtx, auth: Auth) {
  const out = [];
  for (const [i, s] of SAMPLE_LINKS.entries()) {
    const { link } = await createLink(ctx, auth, `sample-${auth.seller.id}-${i}`.padEnd(16, '0'), s);
    out.push(sellerLinkView(link, ctx.now()));
  }
  return out;
}

async function seedAuth(db: D1Database): Promise<Auth | null> {
  const user = await db
    .prepare('SELECT * FROM users WHERE id = ? AND seller_id = ?')
    .bind(SEED_OWNER_ID, SEED_SELLER_ID)
    .first<UserRow>();
  const seller = await db.prepare('SELECT * FROM sellers WHERE id = ?').bind(SEED_SELLER_ID).first<SellerRow>();
  return user && seller ? { sessionId: 'demo-reset', user, seller } : null;
}

const count = async (db: D1Database, table: string): Promise<number> =>
  (await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;

export interface ResetResult {
  removed: { links: number; payments: number; receipts: number; day_closes: number; reports: number };
  sample_links: number;
}

/** Puts the demo back to its seed. `actorId` is the owner who asked, or null for the nightly run. */
export async function resetDemo(
  ctx: DemoCtx,
  actorId: string | null,
  trigger: 'manual' | 'nightly',
): Promise<ResetResult> {
  const { db, cfg } = ctx;
  if (!cfg.demoMode) throw new ApiError(404, 'not_found', 'Resetting is only available in demo mode.');
  const now = ctx.now();
  const removed = {
    links: await count(db, 'links'),
    payments: await count(db, 'link_payments'),
    receipts: await count(db, 'receipts'),
    day_closes: await count(db, 'day_closes'),
    reports: await count(db, 'reports'),
  };
  await db.batch([
    db.prepare('UPDATE demo_state SET resetting = 1 WHERE id = 1'),
    // Children before parents: the foreign keys are enforced.
    db.prepare('DELETE FROM receipts'),
    db.prepare('DELETE FROM link_payments'),
    db.prepare('DELETE FROM reports'),
    db.prepare('DELETE FROM links'),
    db.prepare('DELETE FROM day_closes'),
    db.prepare('DELETE FROM rate_events'),
    db.prepare('UPDATE users SET failed_count = 0, locked_until = 0'),
    db
      .prepare('UPDATE sellers SET display_name = ?, max_link_kes = ? WHERE id = ?')
      .bind(SEED_DISPLAY_NAME, SEED_MAX_LINK_KES, SEED_SELLER_ID),
    db.prepare('UPDATE demo_state SET resetting = 0, last_reset_day = ? WHERE id = 1').bind(nairobiDate(now)),
    auditStmt(db, now, {
      sellerId: SEED_SELLER_ID,
      actorId,
      action: 'demo_reset',
      subject: SEED_SELLER_ID,
      detail: { trigger, removed },
      ipHash: ctx.ipHash,
    }),
  ]);
  const auth = await seedAuth(db);
  const samples = auth ? await seedSampleLinks(ctx, auth) : [];
  return { removed, sample_links: samples.length };
}

/** Called by the cron job: resets once per Nairobi day, in the first run after Nairobi midnight. Demo mode only. */
export async function maybeNightlyReset(ctx: DemoCtx): Promise<boolean> {
  if (!ctx.cfg.demoMode) return false;
  const row = await ctx.db
    .prepare('SELECT last_reset_day FROM demo_state WHERE id = 1')
    .first<{ last_reset_day: string | null }>();
  if (!row) return false;
  if (row.last_reset_day === null) {
    // First look: record today. Nothing is deleted (see nightlyResetDue).
    await ctx.db.prepare('UPDATE demo_state SET last_reset_day = ? WHERE id = 1').bind(nairobiDate(ctx.now())).run();
    return false;
  }
  if (!nightlyResetDue(row.last_reset_day, ctx.now())) return false;
  await resetDemo(ctx, null, 'nightly');
  return true;
}
