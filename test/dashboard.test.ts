import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { NOON, SETTLE_MS, TODAY, createSeller, harness, makeLink, newPhone, pay, poll, signedIn } from './helpers';

/** A seller with a mix of outcomes today: 3 paid (KES 1,500 each), 1 cancelled, 1 failed, 1 needs review. */
async function busyDay() {
  const h = harness();
  const s = await createSeller();
  const owner = await signedIn(h, s.owner);
  const link = await makeLink(owner, {
    use_mode: 'multi',
    description: 'Black leather sandals',
    internal_ref: '=HYPERLINK("x")',
  });
  const scenarios = [
    'success',
    'success',
    'cancelled_by_user',
    'success',
    'insufficient_funds',
    'callback_then_query_disagree',
  ];
  const repeat = newPhone(); // the first two buyers are the same person, who opted in to being recognised
  const ids: { id: string; ip: string }[] = [];
  for (const [i, scenario] of scenarios.entries()) {
    const ip = `198.51.100.${70 + i}`;
    if (i === 1) {
      h.advance(SETTLE_MS); // the first prompt settles before the same number pays again
      for (const { id, ip } of ids) await poll(h.client(ip), id);
    }
    const r = await pay(h.client(ip), link.id, { scenario, opt_in: i < 2, phone: i < 2 ? repeat : newPhone() });
    if (r.status !== 201) throw new Error(JSON.stringify(r.body));
    ids.push({ id: r.body.data.id, ip });
  }
  h.advance(SETTLE_MS);
  for (const { id, ip } of ids) await poll(h.client(ip), id);
  return { h, s, link, ids, repeat, owner: await signedIn(h, s.owner, '192.0.2.61') };
}

describe('the owner’s figures', () => {
  it('shows collected money equal to the sum of the receipts, and the outcomes beside it', async () => {
    const { owner, s } = await busyDay();
    const d = (await owner.get(`/api/dashboard?day=${TODAY}`)).body.data;
    expect(d.collected_kes).toBe(4500);
    expect(d.paid_count).toBe(3);
    expect(d.average_kes).toBe(1500);
    expect(d.outcomes).toEqual({ paid: 3, cancelled: 1, failed: 1, timed_out: 0, needs_review: 1, waiting: 0 });
    expect(d.success).toEqual({ paid: 3, settled: 6, percent: 50 });
    expect(d.attempts).toBe(6);
    const sum = await env.DB.prepare(
      'SELECT COALESCE(SUM(amount),0) AS n FROM receipts WHERE seller_id = ? AND day = ?',
    )
      .bind(s.sellerId, TODAY)
      .first<any>();
    expect(d.collected_kes).toBe(sum.n);
    expect(d.recent).toHaveLength(6);
    expect(d.links).toEqual({ active: 1, paid: 0, expired: 0, off: 0 });
  });

  it('counts a payment still waiting as waiting, not as a failure', async () => {
    const h = harness();
    const s = await createSeller();
    const owner = await signedIn(h, s.owner);
    const link = await makeLink(owner, { use_mode: 'multi' });
    await pay(h.client('198.51.100.80'), link.id);
    const d = (await owner.get(`/api/dashboard?day=${TODAY}`)).body.data;
    expect(d.outcomes.waiting).toBe(1);
    expect(d.success.percent).toBeNull();
  });

  it('lists a repeat buyer only if the buyer opted in', async () => {
    const { owner, repeat } = await busyDay();
    const d = (await owner.get(`/api/dashboard?day=${TODAY}`)).body.data;
    expect(d.repeat_buyers).toEqual([{ phone_masked: `07** *** ${repeat.slice(-3)}`, count: 2, total_kes: 3000 }]);
  });

  it('never lists a repeat buyer who did not opt in', async () => {
    const h = harness();
    const s = await createSeller();
    const owner = await signedIn(h, s.owner);
    const link = await makeLink(owner, { use_mode: 'multi' });
    const same = newPhone();
    for (let i = 0; i < 3; i++) {
      const id = (await pay(h.client(`198.51.100.${90 + i}`), link.id, { phone: same, opt_in: false })).body.data.id;
      h.advance(SETTLE_MS);
      await poll(h.client(`198.51.100.${90 + i}`), id);
    }
    const d = (await signedIn(h, s.owner, '192.0.2.62').then((c) => c.get(`/api/dashboard?day=${TODAY}`))).body.data;
    expect(d.paid_count).toBe(3);
    expect(d.repeat_buyers).toEqual([]);
  });

  it('puts the day boundary at Nairobi midnight, not UTC midnight', async () => {
    const h = harness({ start: Date.parse('2026-11-28T20:59:57Z') }); // 23:59 in Nairobi
    const s = await createSeller();
    const owner = await signedIn(h, s.owner);
    const link = await makeLink(owner, { use_mode: 'multi' });
    const a = (await pay(h.client('198.51.100.100'), link.id)).body.data.id;
    h.advance(SETTLE_MS); // 00:00:06 in Nairobi: the next day
    await poll(h.client('198.51.100.100'), a);
    const before = (await signedIn(h, s.owner, '192.0.2.63').then((c) => c.get('/api/dashboard?day=2026-11-28'))).body
      .data;
    const after = (await signedIn(h, s.owner, '192.0.2.64').then((c) => c.get('/api/dashboard?day=2026-11-29'))).body
      .data;
    expect(before.attempts).toBe(1); // created on the 28th
    expect(before.collected_kes).toBe(0); // paid on the 29th
    expect(after.collected_kes).toBe(1500);
  });

  it('refuses a day that is not a date', async () => {
    const { owner } = await busyDay();
    expect((await owner.get('/api/dashboard?day=yesterday')).status).toBe(400);
    expect((await owner.get('/api/payments?day=2026-02-30')).status).toBe(400);
    expect((await owner.get(`/api/payments?day=${TODAY}&status=bogus`)).status).toBe(400);
  });

  it('filters the payment list by outcome', async () => {
    const { owner } = await busyDay();
    const paid = (await owner.get(`/api/payments?day=${TODAY}&status=succeeded`)).body.data;
    expect(paid).toHaveLength(3);
    expect(paid.every((p: any) => p.receipt_code && p.counted)).toBe(true);
    const both = (await owner.get(`/api/payments?day=${TODAY}&status=cancelled,failed`)).body.data;
    expect(both.map((p: any) => p.status).sort()).toEqual(['cancelled', 'failed']);
  });
});

describe('closing the day', () => {
  it('freezes the day’s figures, and a later payment shows as after the close', async () => {
    const { h, s, link, owner } = await busyDay();
    const closed = (await owner.post('/api/day/close', { day: TODAY })).body.data;
    expect(closed.close.closed).toBe(true);
    expect(closed.close.summary).toMatchObject({
      collected_kes: 4500,
      paid_count: 3,
      requested_count: 6,
      attention_count: 1,
    });
    expect(closed.close.after_close).toEqual({ collected_kes: 0, paid_count: 0 });

    h.advance(60_000);
    const late = (await pay(h.client('198.51.100.110'), link.id)).body.data.id;
    h.advance(SETTLE_MS);
    await poll(h.client('198.51.100.110'), late);
    const again = await signedIn(h, s.owner, '192.0.2.65');
    const d = (await again.get(`/api/dashboard?day=${TODAY}`)).body.data;
    expect(d.collected_kes).toBe(6000); // live
    expect(d.close.summary.collected_kes).toBe(4500); // frozen
    expect(d.close.after_close).toEqual({ collected_kes: 1500, paid_count: 1 });
  });

  it('closes once: closing again returns the first close and changes nothing', async () => {
    const { h, s, owner } = await busyDay();
    const a = (await owner.post('/api/day/close', { day: TODAY })).body.data.close;
    h.advance(10_000);
    const again = await signedIn(h, s.owner, '192.0.2.66');
    const b = (await again.post('/api/day/close', { day: TODAY })).body.data.close;
    expect(b.closed_at).toBe(a.closed_at);
    expect(
      (await env.DB.prepare('SELECT COUNT(*) AS n FROM day_closes WHERE seller_id = ?').bind(s.sellerId).first<any>())
        .n,
    ).toBe(1);
  });

  it('refuses while payments are still waiting, and for a day that has not happened', async () => {
    const h = harness();
    const s = await createSeller();
    const owner = await signedIn(h, s.owner);
    const link = await makeLink(owner, { use_mode: 'multi' });
    await pay(h.client('198.51.100.120'), link.id);
    const r = await owner.post('/api/day/close', { day: TODAY });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('payments_waiting');
    expect(r.body.error.message).toContain('1 payment is still waiting');
    expect((await owner.post('/api/day/close', { day: '2027-01-01' })).status).toBe(422);
    expect((await owner.post('/api/day/close', { day: 'soon' })).status).toBe(422);
  });

  it('freezes the money figures from the receipts in the same statement that stores the close', async () => {
    const { h, s, owner } = await busyDay();
    await owner.post('/api/day/close', { day: TODAY });
    const row = await env.DB.prepare('SELECT summary, closed_at FROM day_closes WHERE seller_id = ?')
      .bind(s.sellerId)
      .first<any>();
    const sum = JSON.parse(row.summary);
    const live = await env.DB.prepare(
      'SELECT SUM(amount) AS kes, COUNT(*) AS n FROM receipts WHERE seller_id = ? AND day = ? AND paid_at <= ?',
    )
      .bind(s.sellerId, TODAY, row.closed_at)
      .first<any>();
    expect({ kes: sum.collected_kes, n: sum.paid_count }).toEqual(live);
    expect(row.closed_at).toBe(h.clock.now);
    void NOON;
  });
});

describe('the CSV export', () => {
  it('has a masked number per payment, no full numbers, and defuses formulas', async () => {
    const { owner, s } = await busyDay();
    const res = await owner.raw('GET', `/api/export.csv?day=${TODAY}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/csv');
    expect(res.headers.get('Content-Disposition')).toContain(`pay-link-${TODAY}.csv`);
    const text = await res.text();
    const lines = text.trim().split('\r\n');
    expect(lines[0]).toBe(
      'date,time_nairobi,link,internal_ref,amount_kes,outcome,buyer_number_masked,mpesa_receipt,verify_code,resolution',
    );
    expect(lines).toHaveLength(7);
    expect(text).not.toMatch(/07\d{8}/);
    expect(text).not.toMatch(/2547\d{8}/);
    expect(text).toContain("'=HYPERLINK");
    expect(lines.filter((l) => l.includes(',succeeded,'))).toHaveLength(3);
    for (const l of lines.filter((x) => x.includes(',succeeded,')))
      expect(l).toMatch(/,MOCK[0-9A-Z]+,[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5},/);
    const audit = await env.DB.prepare("SELECT detail FROM audit_log WHERE seller_id = ? AND action = 'export'")
      .bind(s.sellerId)
      .first<any>();
    expect(JSON.parse(audit.detail)).toEqual({ rows: 6 });
  });
});
