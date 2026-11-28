/** Sliding-window counters in D1. Small numbers per bucket; old rows are pruned by the cron job. */
export function hitStmt(db: D1Database, bucket: string, at: number): D1PreparedStatement {
  return db.prepare('INSERT INTO rate_events (bucket, at) VALUES (?, ?)').bind(bucket, at);
}

export async function countSince(
  db: D1Database,
  bucket: string,
  since: number,
): Promise<{ count: number; oldest: number | null }> {
  const row = await db
    .prepare('SELECT COUNT(*) AS n, MIN(at) AS oldest FROM rate_events WHERE bucket = ? AND at >= ?')
    .bind(bucket, since)
    .first<{ n: number; oldest: number | null }>();
  return { count: row?.n ?? 0, oldest: row?.oldest ?? null };
}

const MIN = 60_000;

/**
 * Limits at three levels so that evading one does not lift the others. Mobile carriers put many people behind one
 * address, so the per-address payment limit is generous; the per-link and per-number limits are the tight ones.
 */
export const LIMITS = {
  /** Failed logins per address before refusing further tries for the window. */
  loginFailuresPerAddress: { max: 20, windowMs: 15 * MIN },
  /** Links created per signed-in user. */
  linksPerUser: { max: 60, windowMs: 10 * MIN },
  /** Payment attempts started from one address. */
  paymentsPerAddress: { max: 60, windowMs: 10 * MIN },
  /** Payment attempts on one link. */
  paymentsPerLink: { max: 12, windowMs: 10 * MIN },
  /** Payment requests per buyer number (the gateway's default is 5 per 10 minutes). */
  paymentsPerPhone: { max: 5, windowMs: 10 * MIN },
  /** Verify-code lookups per address. */
  verifyPerAddress: { max: 30, windowMs: 10 * MIN },
  /** Link reports per address. */
  reportsPerAddress: { max: 5, windowMs: 60 * MIN },
  /** Consecutive wrong PINs before a user is locked out. */
  userFailuresBeforeLock: 5,
};

/** Back-off after a lockout: 30 s, then doubling with each further failure, capped at one hour. */
export function lockoutMs(failedCount: number): number {
  if (failedCount < LIMITS.userFailuresBeforeLock) return 0;
  const steps = failedCount - LIMITS.userFailuresBeforeLock;
  return Math.min(30_000 * 2 ** steps, 60 * 60_000);
}
