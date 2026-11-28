import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { NOON, createSeller } from './helpers';

/** The database refuses what the application code is also written to avoid. These go straight at the tables. */
const db = () => env.DB;
let n = 0;

async function seedLink(over: Record<string, unknown> = {}) {
  const s = await createSeller();
  const uid = (await db()
    .prepare('SELECT id FROM users WHERE seller_id = ? LIMIT 1')
    .bind(s.sellerId)
    .first<{ id: string }>())!.id;
  n++;
  const row = {
    id: `link${Date.now()}${n}`,
    description: 'Thing',
    amount_mode: 'fixed',
    unit_amount: 100,
    quantity: 1,
    use_mode: 'single',
    ...over,
  };
  await db()
    .prepare(
      `INSERT INTO links (id, seller_id, created_by, description, amount_mode, unit_amount, quantity, use_mode, max_uses, client_key, day, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '2026-11-28', ?, ?)`,
    )
    .bind(
      row.id,
      s.sellerId,
      uid,
      row.description,
      row.amount_mode,
      row.unit_amount,
      row.quantity,
      row.use_mode,
      (over.max_uses as number | undefined) ?? null,
      `k${n}${Date.now()}`,
      NOON,
      NOON,
    )
    .run();
  return { ...s, linkId: row.id, userId: uid };
}

async function seedPayment(
  l: { linkId: string; sellerId: string },
  over: { status?: string; counted?: number; single?: number; amount?: number } = {},
) {
  n++;
  const id = `pay_${String(n).padStart(24, '0')}`;
  await db()
    .prepare(
      `INSERT INTO link_payments (id, link_id, seller_id, reference, checkout_key, request_hash, idempotency_key, amount, list_amount,
         description, single_use, status, counted, mpesa_receipt, day, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'h', ?, ?, ?, 'Thing', ?, ?, ?, 'MOCKX', '2026-11-28', ?, ?)`,
    )
    .bind(
      id,
      l.linkId,
      l.sellerId,
      `PL${String(n).padStart(10, '0')}`,
      `ck${n}`,
      `idem-${id}`,
      over.amount ?? 100,
      over.amount ?? 100,
      over.single ?? 1,
      over.status ?? 'succeeded',
      over.counted ?? 1,
      NOON,
      NOON,
    )
    .run();
  return id;
}

const refuses = async (p: Promise<unknown>, text: RegExp) => {
  await expect(p).rejects.toThrow(text);
};

describe('constraints and triggers', () => {
  it('allows at most one counted success on a single-use link, whatever the code does', async () => {
    const l = await seedLink();
    await seedPayment(l, { counted: 1 });
    await refuses(seedPayment(l, { counted: 1 }), /UNIQUE|constraint/i);
    await seedPayment(l, { counted: 0 }); // an uncounted success is fine
  });

  it('allows several counted successes on a multi-use link', async () => {
    const l = await seedLink({ use_mode: 'multi' });
    await seedPayment(l, { counted: 1, single: 0 });
    await seedPayment(l, { counted: 1, single: 0 });
  });

  it('refuses counted = 1 on a payment that has not succeeded', async () => {
    const l = await seedLink();
    await refuses(seedPayment(l, { status: 'pending', counted: 1 }), /CHECK|constraint/i);
  });

  it('refuses a receipt unless a counted, succeeded payment of the same amount stands behind it', async () => {
    const l = await seedLink();
    const insert = (paymentId: string, amount: number) =>
      db()
        .prepare(
          `INSERT INTO receipts (id, payment_id, link_id, seller_id, code, seller_name, description, amount, mpesa_receipt, paid_at, day, proof)
           VALUES (?, ?, ?, ?, ?, 'S', 'Thing', ?, 'MOCKX', ?, '2026-11-28', 'p')`,
        )
        .bind(`r${paymentId}`, paymentId, l.linkId, l.sellerId, `c${paymentId}`.slice(0, 10), amount, NOON)
        .run();
    const pending = await seedPayment(l, { status: 'pending', counted: 0 });
    const uncounted = await seedPayment(l, { status: 'succeeded', counted: 0 });
    const good = await seedPayment(l, { status: 'succeeded', counted: 1, amount: 100 });
    await refuses(insert(pending, 100), /needs a counted succeeded payment/);
    await refuses(insert(uncounted, 100), /needs a counted succeeded payment/);
    await refuses(insert(good, 101), /needs a counted succeeded payment/);
    await insert(good, 100);
  });

  it('makes receipts, the audit log and day closes unchangeable', async () => {
    const l = await seedLink();
    const p = await seedPayment(l);
    await db()
      .prepare(
        `INSERT INTO receipts (id, payment_id, link_id, seller_id, code, seller_name, description, amount, mpesa_receipt, paid_at, day, proof)
         VALUES ('rid1', ?, ?, ?, 'code000001', 'S', 'Thing', 100, 'MOCKX', ?, '2026-11-28', 'p')`,
      )
      .bind(p, l.linkId, l.sellerId, NOON)
      .run();
    await refuses(db().prepare("UPDATE receipts SET amount = 1 WHERE id = 'rid1'").run(), /immutable/);
    await refuses(db().prepare("DELETE FROM receipts WHERE id = 'rid1'").run(), /immutable/);

    await db().prepare("INSERT INTO audit_log (at, action) VALUES (1, 'x')").run();
    await refuses(db().prepare("UPDATE audit_log SET action = 'y'").run(), /append-only/);
    await refuses(db().prepare('DELETE FROM audit_log').run(), /append-only/);

    await db()
      .prepare(
        "INSERT INTO day_closes (seller_id, day, closed_by, closed_at, summary) VALUES (?, '2026-01-01', ?, 1, '{}')",
      )
      .bind(l.sellerId, l.userId)
      .run();
    await refuses(
      db().prepare('UPDATE day_closes SET summary = \'{"x":1}\' WHERE seller_id = ?').bind(l.sellerId).run(),
      /frozen/,
    );
    await refuses(
      db().prepare('DELETE FROM day_closes WHERE seller_id = ?').bind(l.sellerId).run(),
      /cannot be deleted/,
    );
  });

  it('freezes a payment’s identity and amount, and never lets a success go backwards', async () => {
    const l = await seedLink();
    const p = await seedPayment(l, { status: 'pending', counted: 0 });
    await refuses(db().prepare('UPDATE link_payments SET amount = 1 WHERE id = ?').bind(p).run(), /cannot be changed/);
    await refuses(
      db().prepare("UPDATE link_payments SET link_id = 'other' WHERE id = ?").bind(p).run(),
      /cannot be changed|FOREIGN/i,
    );
    await db()
      .prepare("UPDATE link_payments SET status = 'succeeded', counted = 1, mpesa_receipt = 'MOCKY' WHERE id = ?")
      .bind(p)
      .run();
    await refuses(db().prepare("UPDATE link_payments SET status = 'failed' WHERE id = ?").bind(p).run(), /final/);
    await refuses(db().prepare('UPDATE link_payments SET counted = 0 WHERE id = ?').bind(p).run(), /final/);
    await refuses(db().prepare("UPDATE link_payments SET mpesa_receipt = 'OTHER' WHERE id = ?").bind(p).run(), /final/);
    await refuses(db().prepare('DELETE FROM link_payments WHERE id = ?').bind(p).run(), /cannot be deleted/);
  });

  it('freezes a link’s price terms and refuses to delete a link', async () => {
    const l = await seedLink();
    await refuses(
      db().prepare('UPDATE links SET unit_amount = 1 WHERE id = ?').bind(l.linkId).run(),
      /terms cannot be changed/,
    );
    await refuses(
      db().prepare("UPDATE links SET description = 'x' WHERE id = ?").bind(l.linkId).run(),
      /terms cannot be changed/,
    );
    await refuses(
      db().prepare('UPDATE links SET expires_at = 5 WHERE id = ?').bind(l.linkId).run(),
      /terms cannot be changed/,
    );
    await db().prepare("UPDATE links SET status = 'disabled' WHERE id = ?").bind(l.linkId).run(); // allowed
    await refuses(db().prepare('DELETE FROM links WHERE id = ?').bind(l.linkId).run(), /cannot be deleted/);
  });

  it('refuses inconsistent link terms', async () => {
    await refuses(seedLink({ amount_mode: 'open', unit_amount: null }), /CHECK|constraint/i); // open needs min and max
    await refuses(seedLink({ unit_amount: 0 }), /CHECK|constraint/i);
    await refuses(seedLink({ unit_amount: 150001 }), /CHECK|constraint/i);
    await refuses(seedLink({ quantity: 100 }), /CHECK|constraint/i);
    await refuses(seedLink({ description: '' }), /CHECK|constraint/i);
    await refuses(seedLink({ description: 'x'.repeat(41) }), /CHECK|constraint/i);
    await refuses(seedLink({ use_mode: 'single', max_uses: 5 }), /CHECK|constraint/i); // a limit belongs to multi-use links
  });

  it('refuses a payment amount outside 1..150000', async () => {
    const l = await seedLink();
    await refuses(seedPayment(l, { amount: 0 }), /CHECK|constraint/i);
    await refuses(seedPayment(l, { amount: 150001 }), /CHECK|constraint/i);
  });
});
