import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import type { GatewayClient } from '../worker/gateway/types';
import { giveUpAfterMs, resendBackoffMs } from '../worker/services/payments';
import { loadConfig } from '../worker/env';
import { SETTLE_MS, createSeller, harness, makeLink, newPhone, pay, poll, signedIn, type Fault } from './helpers';

async function setup() {
  const h = harness({ faults: true });
  const s = await createSeller();
  const owner = await signedIn(h, s.owner);
  const buyer = h.client('198.51.100.20');
  const link = await makeLink(owner, { use_mode: 'multi' });
  return { h, s, owner, buyer, link };
}

const row = (id: string) =>
  env.DB.prepare('SELECT status, send_failures, reason, flags FROM link_payments WHERE id = ?').bind(id).first<any>();

describe('the gateway cannot be reached when the buyer taps Pay', () => {
  it.each<Fault>(['network', 'timeout', 'html404', 'html502', 'http503'])(
    'on %s the payment is stored, the buyer sees "no answer yet", and the re-send is the same request',
    async (fault) => {
      const { h, buyer, link } = await setup();
      h.net.fault = fault;
      const r = await pay(buyer, link.id);
      expect(r.status).toBe(201); // the payment is stored before the gateway is called
      const id = r.body.data.id as string;
      expect(r.body.data.stage).toBe('no_answer');
      expect(r.body.data.delivery.unclear_answers).toBe(1);
      expect(h.stub.pushes()).toBe(0);

      h.net.fault = 'none';
      h.advance(2500); // past the first back-off
      const v = await poll(buyer, id);
      expect(v.stage).toBe('pending');
      expect(h.stub.pushes()).toBe(1);
      expect(new Set(h.net.state.createKeys).size).toBe(1); // every send used the same Idempotency-Key
      h.advance(SETTLE_MS);
      expect((await poll(buyer, id)).stage).toBe('paid');
    },
  );

  it('never sends a second prompt when the answer to the first was lost', async () => {
    const { h, buyer, link } = await setup();
    h.net.fault = 'lost_after_create';
    const id = (await pay(buyer, link.id)).body.data.id as string;
    expect(h.stub.pushes()).toBe(1); // the gateway made the payment; we never saw the answer
    h.net.fault = 'none';
    h.advance(2500);
    const v = await poll(buyer, id);
    expect(v.stage).toBe('pending');
    expect(h.stub.pushes()).toBe(1);
    expect(h.net.state.createCalls).toBe(2);
    expect(new Set(h.net.state.createKeys).size).toBe(1);
  });

  it('waits between re-sends: 2 s, 4 s, 8 s, then every 15 s', async () => {
    expect([0, 1, 2, 3, 4, 5, 9].map(resendBackoffMs)).toEqual([0, 2000, 4000, 8000, 15000, 15000, 15000]);
    const { h, buyer, link } = await setup();
    h.net.fault = 'network';
    const id = (await pay(buyer, link.id)).body.data.id as string;
    const before = h.net.state.createCalls;
    h.advance(1500);
    await poll(buyer, id);
    expect(h.net.state.createCalls).toBe(before); // inside the 2 s back-off: no call
    h.advance(1000);
    await poll(buyer, id);
    expect(h.net.state.createCalls).toBe(before + 1);
    h.advance(3000);
    await poll(buyer, id);
    expect(h.net.state.createCalls).toBe(before + 1); // the next wait is 4 s
  });

  it('"Retry now" skips the wait but is still the same request', async () => {
    const { h, buyer, link } = await setup();
    h.net.fault = 'network';
    const id = (await pay(buyer, link.id)).body.data.id as string;
    await poll(buyer, id);
    h.net.fault = 'none';
    h.advance(1000);
    const r = await buyer.post(`/api/pub/payments/${id}/resend`);
    expect(r.body.data.stage).toBe('pending');
    expect(new Set(h.net.state.createKeys).size).toBe(1);
    expect(h.stub.pushes()).toBe(1);
  });

  it('after the window it needs a person: never "failed", and nothing is sent again', async () => {
    const { h, s, buyer, link } = await setup();
    h.net.fault = 'network';
    const id = (await pay(buyer, link.id)).body.data.id as string;
    h.advance(giveUpAfterMs(loadConfig(h.env)) + 1000);
    const v = await poll(buyer, id);
    expect(v.stage).toBe('needs_review');
    expect(v.reason).toBe('gateway_unreachable');
    const calls = h.net.state.createCalls;
    h.net.fault = 'none';
    for (let i = 0; i < 5; i++) {
      h.advance(20_000);
      await poll(buyer, id);
    }
    expect(h.net.state.createCalls).toBe(calls); // not re-sent after giving up
    expect(h.stub.pushes()).toBe(0);
    expect((await row(id)).status).toBe('needs_review');
    const att = await (await signedIn(h, s.owner)).get('/api/attention'); // the owner's session went idle meanwhile
    expect(att.body.data.map((p: any) => p.id)).toContain(id);
    expect(att.body.data.find((p: any) => p.id === id).attention).toContain('gateway_unreachable');
  });

  it('a single-use link stays held after an unknown outcome until the owner decides', async () => {
    const h = harness({ faults: true });
    const s = await createSeller();
    const owner = await signedIn(h, s.owner);
    const link = await makeLink(owner); // single-use
    h.net.fault = 'network';
    const id = (await pay(h.client('198.51.100.21'), link.id)).body.data.id as string;
    h.advance(giveUpAfterMs(loadConfig(h.env)) + 1000);
    await poll(h.client('198.51.100.21'), id);
    h.net.fault = 'none';
    const other = await pay(h.client('198.51.100.22'), link.id);
    expect(other.body.error.code).toBe('link_claimed');
    const again = await signedIn(h, s.owner);
    expect(
      (await again.post(`/api/payments/${id}/resolve`, { resolution: 'not_received', note: 'No prompt was sent' }))
        .status,
    ).toBe(200);
    expect((await pay(h.client('198.51.100.22'), link.id)).status).toBe(201);
  });

  it('a rate limit on a re-send says nothing about the first request and is not a failure', async () => {
    const h0 = harness();
    let creates = 0;
    const limited: GatewayClient = {
      ...h0.stub.client,
      createPayment: async () => {
        creates++;
        if (creates === 1) return { kind: 'unavailable', reason: 'network' };
        return { kind: 'rate_limited', retryAfterSeconds: 30, message: 'slow down' };
      },
    };
    const h = harness({ gateway: limited });
    const s = await createSeller();
    const owner = await signedIn(h, s.owner);
    const buyer = h.client('198.51.100.23');
    const link = await makeLink(owner, { use_mode: 'multi' });
    const id = (await pay(buyer, link.id)).body.data.id as string;
    h.advance(2500);
    const v = await poll(buyer, id);
    expect(v.stage).toBe('no_answer');
    expect((await row(id)).status).toBe('requesting');
  });

  it('a gateway that refuses the request fails the payment with a reason and frees the link', async () => {
    const h0 = harness();
    const refusing: GatewayClient = {
      ...h0.stub.client,
      createPayment: async () => ({
        kind: 'rejected',
        httpStatus: 422,
        code: 'amount_exceeds_key_cap',
        message: 'Too much.',
      }),
    };
    const h = harness({ gateway: refusing });
    const s = await createSeller();
    const owner = await signedIn(h, s.owner);
    const buyer = h.client('198.51.100.24');
    const link = await makeLink(owner);
    const r = await pay(buyer, link.id);
    expect(r.body.data.stage).toBe('failed');
    expect(r.body.data.reason).toBe('gateway_amount_exceeds_key_cap');
    expect((await pay(h.client('198.51.100.25'), link.id)).status).toBe(201); // not held
  });

  it('keeps no secret, number or key in what it logs when the gateway is unavailable', async () => {
    const { h, buyer, link } = await setup();
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const phone = '0712987654';
    h.net.fault = 'html404';
    await pay(buyer, link.id, { phone });
    const text = spy.mock.calls.flat().join(' ');
    spy.mockRestore();
    expect(text).toContain('gateway unavailable');
    for (const secret of ['sk_test_fake', phone, '712987654', 'Bearer']) expect(text).not.toContain(secret);
    void newPhone;
  });
});
