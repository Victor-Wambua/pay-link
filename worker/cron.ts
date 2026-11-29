import { loadConfig, type Env } from './env';
import { progressPayment, LATE_WATCH_MS, type PayCtx, type PaymentRow } from './services/payments';
import { maybeNightlyReset } from './services/demo';
import { runRetention } from './services/retention';
import type { Deps } from './types';

/**
 * Runs every minute. Keeps within the free plan's 50 subrequests per invocation by checking at most 25 open payments
 * and 10 recently timed-out ones (a late result can still arrive at the gateway), then applies the retention rules.
 * The buyer's page does not need to be open for a payment to settle.
 */
export async function runCron(env: Env, deps: Deps): Promise<{ checked: number }> {
  const cfg = loadConfig(env);
  if (cfg.problems.length > 0) return { checked: 0 };
  const db = env.DB;
  const now = deps.now();
  const ctx: PayCtx = { db, cfg, gateway: deps.gateway(cfg), now: deps.now, ipHash: 'cron' };
  // The reset comes first, so nothing is checked that it is about to delete.
  // A demo deployment goes back to its seed once per Nairobi day, in the first run after midnight. This is the same
  // every-minute trigger as everything else here: it adds no cron trigger.
  await maybeNightlyReset({ db, cfg, now: deps.now, ipHash: 'cron' });
  const open = await db
    .prepare(
      `SELECT * FROM link_payments WHERE status IN ('requesting', 'pending') AND last_checked_at < ?
       ORDER BY last_checked_at LIMIT 25`,
    )
    .bind(now - 20_000)
    .all<PaymentRow>();
  const late = await db
    .prepare(
      `SELECT * FROM link_payments WHERE status = 'timed_out' AND settled_at > ? AND last_checked_at < ?
       ORDER BY last_checked_at LIMIT 10`,
    )
    .bind(now - LATE_WATCH_MS, now - 60_000)
    .all<PaymentRow>();
  let checked = 0;
  for (const p of [...open.results, ...late.results]) {
    await progressPayment(ctx, p, 20_000);
    checked++;
  }
  await runRetention(db, now);
  return { checked };
}
