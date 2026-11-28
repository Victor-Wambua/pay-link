import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { runCron } from '../worker/cron';
import {
  FIXED,
  OPEN,
  SETTLE_MS,
  createSeller,
  harness,
  key,
  makeLink,
  newPhone,
  pay,
  poll,
  signedIn,
  type Harness,
} from './helpers';

async function setup(opts: Parameters<typeof harness>[0] = {}, seller?: Awaited<ReturnType<typeof createSeller>>) {
  const h = harness(opts);
  const s = seller ?? (await createSeller());
  const owner = await signedIn(h, s.owner.pin ? s.owner : s.owner);
  const buyer = h.client('198.51.100.7');
  return { h, s, owner, buyer };
}

const count = async (sql: string, ...args: unknown[]) =>
  (await env.DB.prepare(sql)
    .bind(...args)
    .first<{ n: number }>())!.n;

describe('a buyer pays a link', () => {
  it('goes from waiting to confirming to paid, and only then has a receipt', async () => {
    const { h, owner, buyer } = await setup();
    const link = await makeLink(owner);
    const r = await pay(buyer, link.id);
    expect(r.status).toBe(201);
    const id = r.body.data.id as string;
    expect(r.body.data).toMatchObject({
      stage: 'pending',
      receipt_id: null,
      amount: 1500,
      description: 'Black leather sandals',
    });

    h.advance(3500); // the gateway has the callback but has not verified it
    const confirming = await poll(buyer, id);
    expect(confirming.stage).toBe('confirming');
    expect(confirming.receipt_id).toBeNull();
    expect(confirming.mpesa_receipt).toBeNull();
    expect(await count('SELECT COUNT(*) AS n FROM receipts WHERE payment_id = ?', id)).toBe(0);

    h.advance(2500);
    const paid = await poll(buyer, id);
    expect(paid.stage).toBe('paid');
    expect(paid.receipt_id).toMatch(/^[0-9a-hjkmnp-tv-z]{20}$/);
    expect(paid.mpesa_receipt).toMatch(/^MOCK/);
    expect(await count('SELECT COUNT(*) AS n FROM receipts WHERE payment_id = ?', id)).toBe(1);
    expect(h.stub.pushes()).toBe(1);
  });

  it('applies the same success twice and keeps one receipt', async () => {
    const { h, owner, buyer } = await setup();
    const link = await makeLink(owner, { use_mode: 'multi' });
    const id = (await pay(buyer, link.id)).body.data.id as string;
    h.advance(SETTLE_MS);
    await poll(buyer, id);
    h.advance(2000);
    await poll(buyer, id);
    h.advance(2000);
    await poll(buyer, id);
    expect(await count('SELECT COUNT(*) AS n FROM receipts WHERE payment_id = ?', id)).toBe(1);
    expect(await count('SELECT paid_count AS n FROM links WHERE id = ?', link.id)).toBe(1);
    expect(
      await count("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'payment_succeeded' AND subject = ?", id),
    ).toBe(1);
  });

  it('polls the gateway at most about once a second per payment', async () => {
    const h = harness({ faults: true });
    const s = await createSeller();
    const owner = await signedIn(h, s.owner);
    const buyer = h.client('198.51.100.8');
    const link = await makeLink(owner);
    const id = (await pay(buyer, link.id)).body.data.id as string;
    const before = h.net.state.calls;
    for (let i = 0; i < 20; i++) await poll(buyer, id); // clock does not move: all inside one second
    expect(h.net.state.calls - before).toBeLessThanOrEqual(1);
    h.advance(1500);
    await poll(buyer, id);
    expect(h.net.state.calls - before).toBeLessThanOrEqual(2);
  });

  it('settles with nobody watching: the cron job applies the result', async () => {
    const { h, owner, buyer } = await setup();
    const link = await makeLink(owner);
    const id = (await pay(buyer, link.id)).body.data.id as string;
    h.advance(SETTLE_MS + 30_000); // the buyer closed the page
    const out = await runCron(h.env, h.deps);
    expect(out.checked).toBeGreaterThanOrEqual(1);
    const row = await env.DB.prepare('SELECT status, counted FROM link_payments WHERE id = ?').bind(id).first<any>();
    expect(row).toMatchObject({ status: 'succeeded', counted: 1 });
  });
});

describe('double submit and tampering', () => {
  it('returns the same payment for the same checkout key and sends one prompt', async () => {
    const { h, owner, buyer } = await setup();
    const link = await makeLink(owner);
    const body = { checkout_key: key(), phone: '0712000111', scenario: 'success' };
    const first = await buyer.post(`/api/pub/links/${link.id}/pay`, body);
    const second = await buyer.post(`/api/pub/links/${link.id}/pay`, body);
    const third = await buyer.post(`/api/pub/links/${link.id}/pay`, body);
    expect([first.status, second.status, third.status]).toEqual([201, 200, 200]);
    expect(new Set([first, second, third].map((r) => r.body.data.id)).size).toBe(1);
    expect(h.stub.pushes()).toBe(1);
  });

  it('survives a burst of identical submissions in parallel', async () => {
    const { h, owner, buyer } = await setup();
    const link = await makeLink(owner);
    const body = { checkout_key: key(), phone: '0712000222', scenario: 'success' };
    const results = await Promise.all(
      Array.from({ length: 8 }, () => buyer.post(`/api/pub/links/${link.id}/pay`, body)),
    );
    expect(results.every((r) => r.status === 201 || r.status === 200)).toBe(true);
    expect(new Set(results.map((r) => r.body.data.id)).size).toBe(1);
    expect(await count('SELECT COUNT(*) AS n FROM link_payments WHERE link_id = ?', link.id)).toBe(1);
    expect(h.stub.pushes()).toBe(1);
  });

  it('refuses the same key with a different number or amount', async () => {
    const { owner, buyer } = await setup();
    const link = await makeLink(owner, OPEN);
    const k = key();
    const a = await buyer.post(`/api/pub/links/${link.id}/pay`, { checkout_key: k, phone: '0712000333', amount: 500 });
    expect(a.status).toBe(201);
    const b = await buyer.post(`/api/pub/links/${link.id}/pay`, { checkout_key: k, phone: '0712000333', amount: 600 });
    expect(b.status).toBe(409);
    expect(b.body.error.code).toBe('idempotency_conflict');
    const c = await buyer.post(`/api/pub/links/${link.id}/pay`, { checkout_key: k, phone: '0712000444', amount: 500 });
    expect(c.status).toBe(409);
  });

  it('ignores any amount the client sends for a fixed link', async () => {
    const { h, owner, buyer } = await setup();
    const link = await makeLink(owner, { quantity: 2 });
    const r = await pay(buyer, link.id, { amount: 1 });
    expect(r.status).toBe(201);
    expect(r.body.data.amount).toBe(3000);
    expect(h.stub.payments()[0]!.amount).toBe(3000);
  });

  it('takes an open amount inside the range only, whole shillings only', async () => {
    const { owner, buyer } = await setup();
    const link = await makeLink(owner, OPEN);
    for (const amount of [99, 5001, 0, -5, 12.5, '12.5', '1,000', 'abc', null, undefined, 1e12]) {
      const r = await pay(buyer, link.id, { amount });
      expect(r.status, JSON.stringify(amount)).toBe(422);
      expect(r.body.error.field).toBe('amount');
    }
    const ok = await pay(buyer, link.id, { amount: 100 });
    expect(ok.body.data.amount).toBe(100);
    const top = await pay(buyer, link.id, { amount: '5000' });
    expect(top.body.data.amount).toBe(5000);
  });

  it('refuses a number that is not a Safaricom number, and says which field', async () => {
    const { owner, buyer } = await setup();
    const link = await makeLink(owner);
    for (const phone of ['', '12345', '0812345678', '+255712345678', 'hello']) {
      const r = await pay(buyer, link.id, { phone });
      expect(r.status).toBe(422);
      expect(r.body.error.field).toBe('phone');
    }
  });

  it('refuses a body that is not JSON, not an object, or too large', async () => {
    const { owner, buyer } = await setup();
    const link = await makeLink(owner);
    expect((await buyer.post(`/api/pub/links/${link.id}/pay`, '{nope')).status).toBe(400);
    expect((await buyer.post(`/api/pub/links/${link.id}/pay`, '[1,2]')).status).toBe(400);
    const big = await buyer.post(`/api/pub/links/${link.id}/pay`, JSON.stringify({ x: 'y'.repeat(9000) }));
    expect(big.status).toBe(413);
    expect((await buyer.post(`/api/pub/links/${link.id}/pay`, { phone: '0712000555' })).status).toBe(422); // no key
  });
});

describe('what the gateway says is the truth', () => {
  async function run(scenario: string, link: Record<string, unknown> = { use_mode: 'multi' }) {
    const { h, owner, buyer } = await setup();
    const l = await makeLink(owner, link);
    const id = (await pay(buyer, l.id, { scenario })).body.data.id as string;
    h.advance(SETTLE_MS);
    await poll(buyer, id);
    h.advance(2000);
    const view = await poll(buyer, id);
    return { h, owner, buyer, l, id, view };
  }

  it.each([
    ['insufficient_funds', 'failed'],
    ['wrong_pin', 'failed'],
    ['cancelled_by_user', 'cancelled'],
    ['callback_then_query_disagree', 'needs_review'],
  ])('%s becomes %s and never paid', async (scenario, stage) => {
    const { view, id } = await run(scenario);
    expect(view.stage).toBe(stage);
    expect(view.receipt_id).toBeNull();
    expect(await count('SELECT COUNT(*) AS n FROM receipts WHERE payment_id = ?', id)).toBe(0);
  });

  it('a prompt nobody answers times out and offers a retry', async () => {
    const { h, buyer, id } = await run('timeout_no_callback');
    h.advance(90_000);
    const v = await poll(buyer, id);
    expect(v.stage).toBe('timed_out');
    expect(v.can_retry).toBe(true);
  });

  it('a late success goes to review: it is never applied automatically', async () => {
    const { h, buyer, id } = await run('late_success');
    h.advance(95_000);
    expect((await poll(buyer, id)).stage).toBe('timed_out');
    h.advance(20_000);
    const v = await poll(buyer, id);
    expect(v.stage).toBe('needs_review');
    expect(v.receipt_id).toBeNull();
    expect(await count('SELECT COUNT(*) AS n FROM receipts WHERE payment_id = ?', id)).toBe(0);
    expect(await count('SELECT counted AS n FROM link_payments WHERE id = ?', id)).toBe(0);
  });

  it('a duplicate callback produces one payment and one receipt', async () => {
    const { view, id } = await run('duplicate_callback');
    expect(view.stage).toBe('paid');
    expect(await count('SELECT COUNT(*) AS n FROM receipts WHERE payment_id = ?', id)).toBe(1);
  });

  it('a gateway amount that differs from what was asked goes to review, never to paid', async () => {
    const h = harness();
    const base = h.stub.client;
    // A gateway double that reports KES 1 for whatever was charged.
    const tampering = {
      ...base,
      getPayment: async (id: string) => {
        const r = await base.getPayment(id);
        return r.kind === 'payment' ? { ...r, payment: { ...r.payment, amount: 1 } } : r;
      },
    };
    const h2 = harness({ gateway: tampering });
    const s = await createSeller();
    const owner = await signedIn(h2, s.owner);
    const buyer = h2.client('198.51.100.9');
    const link = await makeLink(owner);
    const id = (await pay(buyer, link.id)).body.data.id as string;
    h2.advance(SETTLE_MS);
    const v = await poll(buyer, id);
    expect(v.stage).toBe('needs_review');
    const row = await env.DB.prepare('SELECT flags, counted FROM link_payments WHERE id = ?').bind(id).first<any>();
    expect(JSON.parse(row.flags)).toContain('amount_mismatch');
    expect(row.counted).toBe(0);
    expect(await count('SELECT COUNT(*) AS n FROM receipts WHERE payment_id = ?', id)).toBe(0);
    void h;
  });

  it('a failure releases a single-use claim at once; a timeout keeps it for the late grace', async () => {
    const a = await run('cancelled_by_user', { use_mode: 'single' });
    const again = await pay(a.buyer, a.l.id, { scenario: 'success' }); // someone else, straight away
    expect(again.status).toBe(201);

    const b = await run('timeout_no_callback', { use_mode: 'single' });
    b.h.advance(95_000);
    expect((await poll(b.buyer, b.id)).stage).toBe('timed_out');
    const blocked = await pay(b.buyer, b.l.id);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('link_claimed');
  });

  it('stores nothing a receipt needs until the gateway has said succeeded', async () => {
    const { h, owner, buyer } = await setup();
    const link = await makeLink(owner);
    const id = (await pay(buyer, link.id)).body.data.id as string;
    for (const ms of [500, 2000, 1000]) {
      h.advance(ms);
      const v = await poll(buyer, id);
      expect(v.stage).not.toBe('paid');
      expect(await count('SELECT COUNT(*) AS n FROM receipts WHERE payment_id = ?', id)).toBe(0);
    }
  });
});

describe('refusals', () => {
  it.each([
    ['unknown id', 'abcdefghjkmnpqrstvwx'],
    ['a forged id', '0'.repeat(20)],
    ['a short id', 'abc'],
  ])('%s is a plain not found, for every route', async (_n, id) => {
    const buyer = harness().client();
    for (const path of [`/api/pub/links/${id}`, `/api/pub/payments/${id}`, `/api/pub/receipts/${id}`]) {
      const r = await buyer.get(path);
      expect(r.status).toBe(404);
      expect(Object.keys(r.body.error).sort()).toEqual(['code', 'message']);
    }
    expect((await buyer.post(`/api/pub/links/${id}/pay`, { checkout_key: key(), phone: newPhone() })).status).toBe(404);
  });

  it('refuses a link that is expired, switched off, or at its limit, with a reason', async () => {
    const { h, owner, buyer } = await setup();
    const expiring = await makeLink(owner, { expires_in_hours: 1 });
    const off = await makeLink(owner);
    await owner.post(`/api/links/${off.id}/disable`);
    h.advance(3_600_000);
    const e = await pay(buyer, expiring.id);
    expect(e.status).toBe(409);
    expect(e.body.error.code).toBe('link_expired');
    const d = await pay(buyer, off.id);
    expect(d.body.error.code).toBe('link_disabled');
    expect((await buyer.get(`/api/pub/links/${expiring.id}`)).body.data.availability).toBe('expired');
  });

  it('a link that expires while a payment is open still lets that payment settle', async () => {
    const { h, owner, buyer } = await setup();
    const link = await makeLink(owner, { expires_in_hours: 1, use_mode: 'multi' });
    h.advance(3_600_000 - 2000);
    const id = (await pay(buyer, link.id)).body.data.id as string;
    h.advance(SETTLE_MS + 1000); // past expiry now
    expect((await poll(buyer, id)).stage).toBe('paid');
  });

  it('stops a multi-use link at its limit', async () => {
    const { h, owner, buyer } = await setup();
    const link = await makeLink(owner, { use_mode: 'multi', max_uses: 2 });
    for (let i = 0; i < 2; i++) {
      const id = (await pay(buyer, link.id)).body.data.id as string;
      h.advance(SETTLE_MS);
      expect((await poll(buyer, id)).stage).toBe('paid');
    }
    const third = await pay(buyer, link.id);
    expect(third.body.error.code).toBe('link_limit_reached');
  });

  it('refuses a second open payment from the same number on the same link', async () => {
    const { owner, buyer } = await setup();
    const link = await makeLink(owner, { use_mode: 'multi' });
    const phone = '0712000666';
    expect((await pay(buyer, link.id, { phone })).status).toBe(201);
    const again = await pay(buyer, link.id, { phone });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('payment_open');
  });
});

describe('scenarios are demo only', () => {
  it('refuses a scenario outside demo mode or an unknown scenario', async () => {
    const h = harness({ env: { DEMO_MODE: 'false' } });
    const s = await createSeller();
    const owner = await signedIn(h, s.owner);
    const link = await makeLink(owner);
    const buyer = h.client();
    const r = await pay(buyer, link.id, { scenario: 'success' });
    expect(r.status).toBe(422);
    const h2 = harness();
    const owner2 = await signedIn(h2, (await createSeller()).owner);
    const link2 = await makeLink(owner2);
    expect((await pay(h2.client(), link2.id, { scenario: 'made_up' })).status).toBe(422);
    void FIXED;
  });
});

export type { Harness };
