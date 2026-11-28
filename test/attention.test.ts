import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { SETTLE_MS, TODAY, createSeller, harness, makeLink, pay, poll, signedIn } from './helpers';

async function review(scenario = 'callback_then_query_disagree') {
  const h = harness();
  const s = await createSeller();
  const owner = await signedIn(h, s.owner);
  const link = await makeLink(owner, { use_mode: 'multi' });
  const buyer = h.client('198.51.100.130');
  const id = (await pay(buyer, link.id, { scenario })).body.data.id as string;
  h.advance(SETTLE_MS);
  await poll(buyer, id);
  return { h, s, owner, buyer, link, id };
}

describe('payments that need a person', () => {
  it('lists a payment under review with its reason, and never counts it as collected', async () => {
    const { owner, id } = await review();
    const att = (await owner.get('/api/attention')).body.data;
    expect(att.map((p: any) => p.id)).toEqual([id]);
    expect(att[0].attention).toContain('needs_review');
    expect(att[0].attention).toContain('callback_query_mismatch');
    const d = (await owner.get(`/api/dashboard?day=${TODAY}`)).body.data;
    expect(d.collected_kes).toBe(0);
    expect(d.attention).toHaveLength(1);
  });

  it('records "money received" as hand-entered: separate, with a note and the person, never verified', async () => {
    const { owner, id, buyer, s } = await review();
    const r = await owner.post(`/api/payments/${id}/resolve`, {
      resolution: 'received',
      note: 'Seen in my M-Pesa statement',
    });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ resolution: 'received', status: 'needs_review', counted: false });
    const d = (await owner.get(`/api/dashboard?day=${TODAY}`)).body.data;
    expect(d.collected_kes).toBe(0);
    expect(d.hand_recorded).toEqual({ count: 1, amount_kes: 1500 });
    expect(d.attention).toEqual([]);
    expect(
      (await env.DB.prepare('SELECT COUNT(*) AS n FROM receipts WHERE seller_id = ?').bind(s.sellerId).first<any>()).n,
    ).toBe(0);
    expect((await poll(buyer, id)).stage).toBe('seller_confirmed');
    const audit = await env.DB.prepare(
      "SELECT actor_id, detail FROM audit_log WHERE action = 'payment_resolved' AND subject = ?",
    )
      .bind(id)
      .first<any>();
    expect(audit.actor_id).toBe(s.owner.id);
    expect(JSON.parse(audit.detail)).toMatchObject({ resolution: 'received', note: 'Seen in my M-Pesa statement' });
  });

  it('can be decided once, and needs a note', async () => {
    const { owner, id } = await review();
    expect(
      (await owner.post(`/api/payments/${id}/resolve`, { resolution: 'received', note: 'x' })).body.error.field,
    ).toBe('note');
    expect((await owner.post(`/api/payments/${id}/resolve`, { resolution: 'received' })).status).toBe(422);
    expect(
      (await owner.post(`/api/payments/${id}/resolve`, { resolution: 'maybe', note: 'unsure about this' })).status,
    ).toBe(422);
    expect(
      (await owner.post(`/api/payments/${id}/resolve`, { resolution: 'acknowledged', note: 'not for this kind' }))
        .status,
    ).toBe(422);
    expect(
      (await owner.post(`/api/payments/${id}/resolve`, { resolution: 'not_received', note: 'Nothing arrived' })).status,
    ).toBe(200);
    expect(
      (await owner.post(`/api/payments/${id}/resolve`, { resolution: 'received', note: 'Changed my mind' })).body.error
        .code,
    ).toBe('already_resolved');
  });

  it('refuses to decide a payment that needs no decision, or a success with the wrong decision', async () => {
    const h = harness();
    const s = await createSeller();
    const owner = await signedIn(h, s.owner);
    const link = await makeLink(owner, { use_mode: 'multi' });
    const buyer = h.client('198.51.100.131');
    const id = (await pay(buyer, link.id)).body.data.id as string;
    h.advance(SETTLE_MS);
    await poll(buyer, id);
    const r = await owner.post(`/api/payments/${id}/resolve`, {
      resolution: 'received',
      note: 'It is verified already',
    });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('not_resolvable');
    expect(
      (
        await owner.post(`/api/payments/${'pay_' + '0'.repeat(24)}/resolve`, {
          resolution: 'received',
          note: 'nothing here',
        })
      ).status,
    ).toBe(404);
  });

  it('never moves a payment under review to paid, however many times the gateway is asked', async () => {
    const { h, buyer, id } = await review();
    for (let i = 0; i < 5; i++) {
      h.advance(20_000);
      expect((await poll(buyer, id)).stage).toBe('needs_review');
    }
    expect(
      await env.DB.prepare('SELECT status, counted FROM link_payments WHERE id = ?').bind(id).first<any>(),
    ).toEqual({ status: 'needs_review', counted: 0 });
  });

  it('lists a payment stuck past its deadline', async () => {
    const h = harness({ faults: true });
    const s = await createSeller();
    const owner = await signedIn(h, s.owner);
    const link = await makeLink(owner, { use_mode: 'multi' });
    await pay(h.client('198.51.100.132'), link.id, { scenario: 'timeout_no_callback' });
    h.advance(10 * 60_000);
    const again = await signedIn(h, s.owner, '192.0.2.70');
    const att = (await again.get('/api/attention')).body.data;
    expect(att).toHaveLength(1);
    expect(att[0].attention).toContain('stuck');
  });
});
