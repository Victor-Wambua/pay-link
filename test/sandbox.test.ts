import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { SETTLE_MS, createSeller, harness, key, makeLink, newPhone, pay, poll, signedIn } from './helpers';

// The gateway is always the in-memory stub: only the address makes the Worker treat it as the sandbox.
const SANDBOX = { GATEWAY_URL: 'https://gateway-sbx.victorwambua004.workers.dev' };

async function setup() {
  const h = harness({ env: SANDBOX });
  const s = await createSeller();
  const owner = await signedIn(h, s.owner);
  const link = await makeLink(owner, { use_mode: 'multi', unit_amount: 1500 });
  return { h, s, owner, link, buyer: h.client() };
}

describe('the sandbox environment', () => {
  it('tells the buyer page it is the sandbox and offers no demo outcomes', async () => {
    const { buyer, link } = await setup();
    const v = (await buyer.get(`/api/pub/links/${link.id}`)).body.data;
    expect(v).toMatchObject({ sandbox: true, charge_note: 'flat_kes_1' });
    expect(v.app).toMatchObject({ gateway_kind: 'sandbox', scenarios: [] });
  });

  it('refuses to send a prompt without the buyer’s acknowledgement, on the server', async () => {
    const { h, buyer, link } = await setup();
    for (const sandbox_ack of [undefined, false, 'yes', 1]) {
      const r = await pay(buyer, link.id, { scenario: undefined, sandbox_ack });
      expect(r.status).toBe(422);
      expect(r.body.error.code).toBe('ack_required');
    }
    expect(h.stub.pushes()).toBe(0);
  });

  it('charges a flat KES 1 whatever the price, and labels the stand-in', async () => {
    const { h, buyer, link } = await setup();
    const r = await pay(buyer, link.id, { scenario: undefined, sandbox_ack: true, amount: 99999 });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ amount: 1, list_amount: 1500, stand_in: true });
    expect(h.stub.payments()[0]!.amount).toBe(1);
    h.advance(SETTLE_MS * 6);
    const paid = await poll(buyer, r.body.data.id);
    expect(paid.stage).toBe('paid');
    const rc = (await buyer.get(`/api/pub/receipts/${paid.receipt_id}`)).body.data;
    expect(rc.amount).toBe(1);
  });

  it('does not accept a demo scenario, and does not need the acknowledgement again for a replay of the same payment', async () => {
    const { buyer, link } = await setup();
    expect((await pay(buyer, link.id, { sandbox_ack: true, scenario: 'success' })).status).toBe(422);
    const body = { checkout_key: key(), phone: newPhone(), sandbox_ack: true };
    const first = await buyer.post(`/api/pub/links/${link.id}/pay`, body);
    const replay = await buyer.post(`/api/pub/links/${link.id}/pay`, {
      checkout_key: body.checkout_key,
      phone: body.phone,
    });
    expect([first.status, replay.status]).toEqual([201, 200]);
  });

  it('holds a single-use claim for the longer sandbox window', async () => {
    const h = harness({ env: SANDBOX });
    const s = await createSeller();
    const owner = await signedIn(h, s.owner);
    const link = await makeLink(owner);
    await pay(h.client(), link.id, { scenario: undefined, sandbox_ack: true });
    const row = await env.DB.prepare('SELECT claim_until AS u FROM links WHERE id = ?').bind(link.id).first<any>();
    expect(row.u - h.clock.now).toBe(210_000 + 30_000 + 300_000);
  });

  it('is not the mock: the mock charges the real list price and offers outcomes', async () => {
    const h = harness();
    const s = await createSeller();
    const owner = await signedIn(h, s.owner);
    const link = await makeLink(owner, { use_mode: 'multi' });
    const v = (await h.client().get(`/api/pub/links/${link.id}`)).body.data;
    expect(v.sandbox).toBe(false);
    expect(v.app.scenarios).toContain('cancelled_by_user');
    expect((await pay(h.client(), link.id)).body.data).toMatchObject({ amount: 1500, stand_in: false });
  });
});
