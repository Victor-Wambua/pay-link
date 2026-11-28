import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { LATE_GRACE_MS } from '../worker/services/payments';
import { SETTLE_MS, createSeller, harness, makeLink, newPhone, pay, poll, signedIn } from './helpers';

async function setup(opts: Parameters<typeof harness>[0] = {}) {
  const h = harness(opts);
  const s = await createSeller();
  const owner = await signedIn(h, s.owner);
  return { h, s, owner, buyer: (n: number) => h.client(`198.51.100.${n}`) };
}

/** The id of a payment that was started, or an error that says what the refusal was. */
const started = (r: { status: number; body: any }): string => {
  if (r.status !== 201) throw new Error(`expected a new payment, got ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data.id as string;
};

const one = async <T = any>(sql: string, ...args: unknown[]) =>
  (await env.DB.prepare(sql)
    .bind(...args)
    .first<T>())!;

describe('a single-use link cannot be paid twice', () => {
  it('lets exactly one of ten simultaneous buyers start a payment', async () => {
    const { h, owner, buyer } = await setup();
    const link = await makeLink(owner);
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => pay(buyer(10 + i), link.id)));
    const won = results.filter((r) => r.status === 201);
    const lost = results.filter((r) => r.status === 409);
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(9);
    expect(new Set(lost.map((r) => r.body.error.code))).toEqual(new Set(['link_claimed']));
    expect(h.stub.pushes()).toBe(1);
    expect((await one('SELECT COUNT(*) AS n FROM link_payments WHERE link_id = ?', link.id)).n).toBe(1);
    expect((await one('SELECT claim_payment_id AS id FROM links WHERE id = ?', link.id)).id).toBe(won[0]!.body.data.id);
  });

  it('keeps the result the same when it is repeated (the race has no lucky ordering)', async () => {
    for (let round = 0; round < 8; round++) {
      const { h, owner, buyer } = await setup();
      const link = await makeLink(owner);
      const results = await Promise.all(Array.from({ length: 6 }, (_, i) => pay(buyer(20 + i), link.id)));
      expect(results.filter((r) => r.status === 201)).toHaveLength(1);
      expect(h.stub.pushes()).toBe(1);
    }
  });

  it('refuses the link once it is paid, and shows the buyer why', async () => {
    const { h, owner, buyer } = await setup();
    const link = await makeLink(owner);
    const b = buyer(30);
    const id = (await pay(b, link.id)).body.data.id as string;
    expect((await b.get(`/api/pub/links/${link.id}`)).body.data.availability).toBe('claimed');
    h.advance(SETTLE_MS);
    expect((await poll(b, id)).stage).toBe('paid');
    expect((await b.get(`/api/pub/links/${link.id}`)).body.data.availability).toBe('paid');
    const late = await pay(buyer(31), link.id);
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('link_paid');
    expect((await one('SELECT COUNT(*) AS n FROM receipts WHERE link_id = ?', link.id)).n).toBe(1);
  });

  it('counts exactly one success when two payments for the same link settle at the same moment', async () => {
    for (let round = 0; round < 5; round++) {
      const { h, owner, buyer } = await setup();
      const link = await makeLink(owner);
      const a = started(await pay(buyer(40), link.id, { scenario: 'success_slow_confirm' }));
      // Simulate the late grace running out while A's prompt is still open: a second buyer may now start.
      await env.DB.prepare('UPDATE links SET claim_until = ? WHERE id = ?')
        .bind(h.clock.now - 1, link.id)
        .run();
      const b = started(await pay(buyer(41), link.id));
      h.advance(60_000); // both are now verified successes at the gateway
      const [va, vb] = await Promise.all([poll(buyer(40), a), poll(buyer(41), b)]);
      expect([va.stage, vb.stage].sort()).toEqual(['paid', 'paid_twice']);
      const rows = await env.DB.prepare('SELECT id, counted, flags FROM link_payments WHERE link_id = ?')
        .bind(link.id)
        .all<any>();
      expect(rows.results.filter((r) => r.counted === 1)).toHaveLength(1);
      const loser = rows.results.find((r) => r.counted === 0)!;
      expect(JSON.parse(loser.flags)).toContain('paid_twice');
      expect((await one('SELECT COUNT(*) AS n FROM receipts WHERE link_id = ?', link.id)).n).toBe(1);
      expect((await one('SELECT paid_count AS n FROM links WHERE id = ?', link.id)).n).toBe(1);
      // The uncounted one is on the seller's needs-attention list, with no receipt and no "collected" money.
      const att = await owner.get('/api/attention');
      expect(att.body.data.map((p: any) => p.id)).toEqual([loser.id]);
      expect(att.body.data[0].attention).toContain('paid_twice');
    }
  });

  it('flags a late second success without counting it or giving it a receipt', async () => {
    const { h, owner, buyer } = await setup();
    const link = await makeLink(owner);
    const a = started(await pay(buyer(50), link.id, { scenario: 'success_slow_confirm' }));
    await env.DB.prepare('UPDATE links SET claim_until = ? WHERE id = ?')
      .bind(h.clock.now - 1, link.id)
      .run();
    const b = started(await pay(buyer(51), link.id));
    h.advance(SETTLE_MS);
    expect((await poll(buyer(51), b)).stage).toBe('paid'); // B's prompt was approved first
    h.advance(40_000);
    const late = await poll(buyer(50), a); // A's prompt is approved too, long after
    expect(late.stage).toBe('paid_twice');
    expect(late.receipt_id).toBeNull();
    expect((await one('SELECT COUNT(*) AS n FROM receipts WHERE link_id = ?', link.id)).n).toBe(1);
  });

  it('holds the claim for a prompt that timed out, until the late grace has passed', async () => {
    const { h, owner, buyer } = await setup();
    const link = await makeLink(owner);
    const a = (await pay(buyer(60), link.id, { scenario: 'timeout_no_callback' })).body.data.id as string;
    h.advance(95_000);
    expect((await poll(buyer(60), a)).stage).toBe('timed_out');
    const other = await pay(buyer(61), link.id);
    expect(other.body.error.code).toBe('link_claimed');
    const view = (await buyer(61).get(`/api/pub/links/${link.id}`)).body.data;
    expect(view.retry_after).toBeGreaterThan(0);
    h.advance(LATE_GRACE_MS + 60_000);
    expect((await pay(buyer(61), link.id)).status).toBe(201);
  });

  it('lets the same buyer try again straight after a timeout, but not while the first prompt is open', async () => {
    const { h, owner, buyer } = await setup();
    const link = await makeLink(owner);
    const phone = newPhone();
    const first = await pay(buyer(70), link.id, { phone, scenario: 'timeout_no_callback' });
    const parallel = await pay(buyer(70), link.id, { phone });
    expect(parallel.body.error.code).toBe('payment_open');
    h.advance(95_000);
    expect((await poll(buyer(70), first.body.data.id)).stage).toBe('timed_out');
    const retry = await pay(buyer(70), link.id, { phone });
    expect(retry.status).toBe(201);
    expect(h.stub.pushes()).toBe(2);
  });

  it('holds the claim while a payment needs review and releases it only when the owner decides', async () => {
    const { h, s, owner, buyer } = await setup();
    const link = await makeLink(owner);
    const a = (await pay(buyer(80), link.id, { scenario: 'callback_then_query_disagree' })).body.data.id as string;
    h.advance(SETTLE_MS);
    expect((await poll(buyer(80), a)).stage).toBe('needs_review');
    h.advance(24 * 3_600_000); // a day later
    expect((await pay(buyer(81), link.id)).body.error.code).toBe('link_claimed');
    const again = await signedIn(h, s.owner); // the 12-hour session has ended
    const r = await again.post(`/api/payments/${a}/resolve`, {
      resolution: 'not_received',
      note: 'Nothing in my M-Pesa',
    });
    expect(r.status).toBe(200);
    expect((await pay(buyer(81), link.id)).status).toBe(201);
  });

  it('consumes the link when the owner confirms the money arrived, without counting it as verified', async () => {
    const { h, owner, buyer } = await setup();
    const link = await makeLink(owner);
    const a = (await pay(buyer(90), link.id, { scenario: 'callback_then_query_disagree' })).body.data.id as string;
    h.advance(SETTLE_MS);
    await poll(buyer(90), a);
    const r = await owner.post(`/api/payments/${a}/resolve`, { resolution: 'received', note: 'Seen in my statement' });
    expect(r.status).toBe(200);
    expect((await pay(buyer(91), link.id)).body.error.code).toBe('link_paid');
    expect((await one('SELECT COUNT(*) AS n FROM receipts WHERE link_id = ?', link.id)).n).toBe(0);
    expect((await one('SELECT paid_count AS n FROM links WHERE id = ?', link.id)).n).toBe(0);
    expect((await poll(buyer(90), a)).stage).toBe('seller_confirmed');
  });

  it('a multi-use link with a limit counts exactly its limit when more buyers pay at once', async () => {
    const { h, owner, buyer } = await setup();
    const link = await makeLink(owner, { use_mode: 'multi', max_uses: 2 });
    const started = await Promise.all(Array.from({ length: 4 }, (_, i) => pay(buyer(100 + i), link.id)));
    expect(started.every((r) => r.status === 201)).toBe(true);
    h.advance(SETTLE_MS);
    const views = await Promise.all(started.map((r, i) => poll(buyer(100 + i), r.body.data.id)));
    expect(views.map((v) => v.stage).sort()).toEqual(['paid', 'paid', 'paid_twice', 'paid_twice']);
    expect((await one('SELECT COUNT(*) AS n FROM receipts WHERE link_id = ?', link.id)).n).toBe(2);
    expect((await one('SELECT paid_count AS n FROM links WHERE id = ?', link.id)).n).toBe(2);
    const flags = await env.DB.prepare('SELECT flags FROM link_payments WHERE link_id = ? AND counted = 0')
      .bind(link.id)
      .all<any>();
    expect(flags.results.every((r) => JSON.parse(r.flags).includes('over_limit'))).toBe(true);
  });

  it('a multi-use link without a limit takes every payment', async () => {
    const { h, owner, buyer } = await setup();
    const link = await makeLink(owner, { use_mode: 'multi' });
    const started = await Promise.all(Array.from({ length: 5 }, (_, i) => pay(buyer(110 + i), link.id)));
    h.advance(SETTLE_MS);
    await Promise.all(started.map((r, i) => poll(buyer(110 + i), r.body.data.id)));
    expect((await one('SELECT COUNT(*) AS n FROM receipts WHERE link_id = ?', link.id)).n).toBe(5);
    expect((await one('SELECT paid_count AS n FROM links WHERE id = ?', link.id)).n).toBe(5);
  });
});
