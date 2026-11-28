/**
 * Data retention, run by the cron job. Personal data is cleared on a schedule; the payment rows themselves are money
 * records and stay.
 *   - the encrypted copy of a number: 2 hours at most (it exists only so a lost create can be re-sent);
 *   - the keyed number hash: 24 hours, unless the buyer ticked the opt-in to be recognised as a repeat buyer;
 *   - the hash and the masked copy of every number: 13 months (an assumption, see docs/PRODUCT.md).
 */
const HOUR = 3_600_000;
export const PHONE_ENC_TTL_MS = 2 * HOUR;
export const PHONE_HASH_TTL_MS = 24 * HOUR;
export const PHONE_ALL_TTL_MS = 396 * 24 * HOUR;

export async function runRetention(db: D1Database, now: number): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM rate_events WHERE at < ?').bind(now - 24 * HOUR),
    db.prepare('DELETE FROM sessions WHERE expires_at < ? OR revoked_at < ?').bind(now - 24 * HOUR, now - 24 * HOUR),
    // A lapsed single-use claim no longer needs the number hash it was keyed on.
    db
      .prepare(
        `UPDATE links SET claim_payment_id = NULL, claim_phone_hash = NULL, claim_until = NULL
         WHERE claim_until IS NOT NULL AND claim_until < ?`,
      )
      .bind(now),
    db
      .prepare(
        `UPDATE link_payments SET phone_enc = NULL
         WHERE phone_enc IS NOT NULL AND (status NOT IN ('requesting', 'pending') OR created_at < ?)`,
      )
      .bind(now - PHONE_ENC_TTL_MS),
    db
      .prepare(
        `UPDATE link_payments SET phone_hash = NULL
         WHERE phone_hash IS NOT NULL AND buyer_opt_in = 0 AND status NOT IN ('requesting', 'pending') AND created_at < ?`,
      )
      .bind(now - PHONE_HASH_TTL_MS),
    db
      .prepare(
        `UPDATE link_payments SET phone_hash = NULL, phone_masked = NULL, buyer_opt_in = 0
         WHERE (phone_hash IS NOT NULL OR phone_masked IS NOT NULL) AND created_at < ?`,
      )
      .bind(now - PHONE_ALL_TTL_MS),
  ]);
}
