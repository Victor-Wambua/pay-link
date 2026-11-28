import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { codeFromProof, displayCode, newSignedId, receiptProof } from '../worker/domain/ids';
import { LIMITS } from '../worker/lib/ratelimit';
import { NOON, SETTLE_MS, createSeller, harness, makeLink, newPhone, pay, poll, signedIn } from './helpers';

async function paid(h = harness(), over: Record<string, unknown> = {}) {
  const s = await createSeller({ name: 'Zuri Leather (demo)' });
  const owner = await signedIn(h, s.owner);
  const buyer = h.client('198.51.100.30');
  const link = await makeLink(owner, { use_mode: 'multi', description: 'Ankara tote bag', ...over });
  const phone = newPhone();
  const id = (await pay(buyer, link.id, { phone })).body.data.id as string;
  h.advance(SETTLE_MS);
  const v = await poll(buyer, id);
  return { h, s, owner, buyer, link, id, v, phone };
}

describe('receipts', () => {
  it('shows the buyer a receipt with a verify code, the seller name and a masked number', async () => {
    const { buyer, v, phone } = await paid();
    const r = await buyer.get(`/api/pub/receipts/${v.receipt_id}`);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({
      seller_name: 'Zuri Leather (demo)',
      description: 'Ankara tote bag',
      amount: 1500,
      phone_masked: `07** *** ${phone.slice(-3)}`,
    });
    expect(r.body.data.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/);
    expect(r.body.data.mpesa_receipt).toMatch(/^MOCK/);
  });

  it('verifies a code however it is typed, and tells nothing about the buyer', async () => {
    const { buyer, v, phone } = await paid();
    const receipt = (await buyer.get(`/api/pub/receipts/${v.receipt_id}`)).body.data;
    const stranger = harness().client('203.0.113.99');
    const typed = [
      receipt.code,
      receipt.code.toLowerCase(),
      ` ${receipt.code.replace('-', ' ')} `,
      receipt.code.replace('-', ''),
    ];
    for (const code of typed) {
      const r = await buyer.get(`/api/pub/verify/${encodeURIComponent(code)}`);
      expect(r.status, code).toBe(200);
      expect(r.body.data).toMatchObject({ genuine: true, amount: 1500, seller_name: 'Zuri Leather (demo)' });
      const text = JSON.stringify(r.body);
      for (const leak of [phone, phone.slice(-3), 'phone', 'masked', '07**']) expect(text).not.toContain(leak);
    }
    void stranger;
  });

  it('does not verify a wrong or invented code, and does not say how close it was', async () => {
    const { buyer } = await paid();
    const near = (await buyer.get('/api/pub/verify/AAAAA-AAAAA')).body;
    const far = (await buyer.get('/api/pub/verify/ZZZZZ-ZZZZZ')).body;
    const junk = (await buyer.get('/api/pub/verify/not-a-code')).body;
    expect(near).toEqual(far);
    expect(near).toEqual(junk);
    expect(near.error.code).toBe('not_found');
  });

  it('never verifies a payment that did not succeed', async () => {
    const h = harness();
    const s = await createSeller();
    const owner = await signedIn(h, s.owner);
    const buyer = h.client('198.51.100.31');
    const link = await makeLink(owner, { use_mode: 'multi' });
    const id = (await pay(buyer, link.id, { scenario: 'callback_then_query_disagree' })).body.data.id as string;
    h.advance(SETTLE_MS);
    expect((await poll(buyer, id)).stage).toBe('needs_review');
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM receipts').first<any>()).n).toBeGreaterThanOrEqual(0);
    const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM receipts WHERE payment_id = ?').bind(id).first<any>();
    expect(row.n).toBe(0);
  });

  it('refuses a receipt row whose proof does not match its fields', async () => {
    const { h, s, link, v } = await paid();
    // Craft a second counted success and a receipt that carries someone else's proof.
    const rid = await newSignedId(h.env.SIGNING_SECRET!, 'receipt');
    const pid = 'pay_' + '9'.repeat(24);
    await env.DB.prepare(
      `INSERT INTO link_payments (id, link_id, seller_id, reference, checkout_key, request_hash, idempotency_key, amount, list_amount,
         description, single_use, status, counted, mpesa_receipt, day, created_at, updated_at)
       VALUES (?, ?, ?, 'PLFORGED001', 'ck-forged', 'h', 'idem-forged', 99, 99, 'Ankara tote bag', 0, 'succeeded', 1, 'MOCKFORGED', '2026-11-28', ?, ?)`,
    )
      .bind(pid, link.id, s.sellerId, NOON, NOON)
      .run();
    const otherProof = await receiptProof(h.env.SIGNING_SECRET!, {
      id: 'other',
      paymentId: 'x',
      linkId: 'y',
      sellerId: 'z',
      amount: 1,
      mpesaReceipt: 'M',
      paidAt: 1,
    });
    await env.DB.prepare(
      `INSERT INTO receipts (id, payment_id, link_id, seller_id, code, seller_name, description, amount, mpesa_receipt, paid_at, day, proof)
       VALUES (?, ?, ?, ?, ?, 'S', 'Ankara tote bag', 99, 'MOCKFORGED', ?, '2026-11-28', ?)`,
    )
      .bind(rid, pid, link.id, s.sellerId, codeFromProof(otherProof), NOON, otherProof)
      .run();
    const buyer = h.client('198.51.100.32');
    expect((await buyer.get(`/api/pub/receipts/${rid}`)).status).toBe(404);
    expect((await buyer.get(`/api/pub/verify/${displayCode(codeFromProof(otherProof))}`)).status).toBe(404);
    expect((await buyer.get(`/api/pub/receipts/${v.receipt_id}`)).status).toBe(200); // the genuine one is unaffected
  });

  it('rate limits verification by address, found or not', async () => {
    const { h } = await paid();
    const c = h.client('198.51.100.33');
    for (let i = 0; i < LIMITS.verifyPerAddress.max; i++)
      expect((await c.get('/api/pub/verify/AAAAA-AAAAA')).status).toBe(404);
    const blocked = await c.get('/api/pub/verify/AAAAA-AAAAA');
    expect(blocked.status).toBe(429);
    expect(Number(blocked.res.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect((await h.client('198.51.100.34').get('/api/pub/verify/AAAAA-AAAAA')).status).toBe(404); // another address is not affected
  });

  it('lets the buyer delete their number, and the receipt still verifies', async () => {
    const { buyer, v, id } = await paid();
    const before = await env.DB.prepare('SELECT phone_hash, phone_masked, buyer_opt_in FROM link_payments WHERE id = ?')
      .bind(id)
      .first<any>();
    expect(before.phone_masked).toMatch(/^07\*\* \*\*\* \d{3}$/);
    expect((await buyer.post(`/api/pub/receipts/${v.receipt_id}/forget`)).body.data.forgotten).toBe(true);
    const after = await env.DB.prepare(
      'SELECT phone_hash, phone_masked, phone_enc, buyer_opt_in FROM link_payments WHERE id = ?',
    )
      .bind(id)
      .first<any>();
    expect(after).toEqual({ phone_hash: null, phone_masked: null, phone_enc: null, buyer_opt_in: 0 });
    expect((await buyer.post(`/api/pub/receipts/${v.receipt_id}/forget`)).body.data.forgotten).toBe(false);
    const r = await buyer.get(`/api/pub/receipts/${v.receipt_id}`);
    expect(r.body.data.phone_masked).toBeNull();
    expect((await buyer.get(`/api/pub/verify/${r.body.data.code}`)).status).toBe(200);
    expect((await buyer.post('/api/pub/receipts/aaaaaaaaaaaaaaaaaaaa/forget')).status).toBe(404);
  });

  it('keeps the receipt total equal to the sum of counted successful payments', async () => {
    const h = harness();
    const s = await createSeller();
    const owner = await signedIn(h, s.owner);
    const link = await makeLink(owner, { use_mode: 'multi' });
    const scenarios = ['success', 'cancelled_by_user', 'success', 'insufficient_funds', 'success'];
    const ids: string[] = [];
    for (const [i, scenario] of scenarios.entries())
      ids.push((await pay(h.client(`198.51.100.${40 + i}`), link.id, { scenario })).body.data.id);
    h.advance(SETTLE_MS);
    for (const [i, id] of ids.entries()) await poll(h.client(`198.51.100.${40 + i}`), id);
    const receipts = await env.DB.prepare(
      'SELECT COALESCE(SUM(amount),0) AS kes, COUNT(*) AS n FROM receipts WHERE seller_id = ?',
    )
      .bind(s.sellerId)
      .first<any>();
    const counted = await env.DB.prepare(
      'SELECT COALESCE(SUM(amount),0) AS kes, COUNT(*) AS n FROM link_payments WHERE seller_id = ? AND status = ? AND counted = 1',
    )
      .bind(s.sellerId, 'succeeded')
      .first<any>();
    expect(receipts).toEqual(counted);
    expect(receipts).toEqual({ kes: 4500, n: 3 });
  });
});
