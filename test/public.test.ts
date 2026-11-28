import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import type { GatewayClient } from '../worker/gateway/types';
import { SETTLE_MS, createSeller, harness, key, makeLink, newPhone, pay, poll, signedIn } from './helpers';

describe('what the public API gives away and refuses', () => {
  it('sets safe headers on every API response, errors included', async () => {
    const h = harness();
    const c = h.client();
    for (const path of ['/api/health', '/api/app', '/api/pub/links/' + '0'.repeat(20), '/api/nothing']) {
      const r = await c.get(path);
      expect(r.res.headers.get('Cache-Control'), path).toBe('no-store');
      expect(r.res.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(r.res.headers.get('Referrer-Policy')).toBe('no-referrer');
      expect(r.res.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
      expect(r.res.headers.get('Content-Type')).toContain('application/json');
    }
    expect((await c.get('/api/health')).body.data).toEqual({ ok: true, db: true, configured: true });
    expect((await c.get('/api/nothing')).status).toBe(401); // unknown routes do not reveal themselves to a stranger
  });

  it('refuses cross-origin writes on public routes too, and needs no cookie for them', async () => {
    const h = harness();
    const s = await createSeller();
    const owner = await signedIn(h, s.owner);
    const link = await makeLink(owner, { use_mode: 'multi' });
    const buyer = h.client();
    const body = { checkout_key: key(), phone: newPhone() };
    expect((await buyer.post(`/api/pub/links/${link.id}/pay`, body, { Origin: 'https://evil.example' })).status).toBe(
      403,
    );
    expect((await buyer.post(`/api/pub/links/${link.id}/pay`, body, { Origin: 'https://paylink.test' })).status).toBe(
      201,
    );
    expect(buyer.cookies.size).toBe(0);
  });

  it('answers an unexpected failure with a plain message, never a stack, SQL, key or number', async () => {
    const h0 = harness();
    const boom: GatewayClient = {
      ...h0.stub.client,
      createPayment: async () => {
        throw new TypeError('secret sk_live_123 failed for 254712345678 in SELECT * FROM links');
      },
    };
    const h = harness({ gateway: boom });
    const s = await createSeller();
    const owner = await signedIn(h, s.owner);
    const link = await makeLink(owner, { use_mode: 'multi' });
    const r = await pay(h.client(), link.id);
    expect(r.status).toBe(500);
    expect(r.body).toEqual({ error: { code: 'internal_error', message: 'Something went wrong. Try again.' } });
  });

  it('ignores times and amounts the client invents: the server clock and the stored terms decide', async () => {
    const h = harness();
    const s = await createSeller();
    const owner = await signedIn(h, s.owner);
    const link = await makeLink(owner);
    const r = await pay(h.client(), link.id, {
      created_at: 1,
      now: 2,
      day: '1999-01-01',
      amount: 1,
      counted: 1,
      status: 'succeeded',
      list_amount: 1,
    });
    expect(r.status).toBe(201);
    const row = await env.DB.prepare('SELECT created_at, day, amount, status, counted FROM link_payments WHERE id = ?')
      .bind(r.body.data.id)
      .first<any>();
    expect(row).toMatchObject({
      created_at: h.clock.now,
      day: '2026-11-28',
      amount: 1500,
      status: 'pending',
      counted: 0,
    });
  });

  it('shows a buyer only the masked number, the reference and the outcome of their own payment', async () => {
    const h = harness();
    const s = await createSeller();
    const owner = await signedIn(h, s.owner);
    const link = await makeLink(owner, { use_mode: 'multi', internal_ref: 'secret-note' });
    const phone = newPhone();
    const r = await pay(h.client(), link.id, { phone });
    h.advance(SETTLE_MS);
    const v = await poll(h.client('203.0.113.200'), r.body.data.id);
    const text = JSON.stringify(v);
    expect(text).not.toContain(phone);
    expect(text).not.toContain('secret-note');
    for (const hidden of ['phone_hash', 'phone_enc', 'idempotency', 'gateway_payment_id', 'checkout_key', 'seller_id'])
      expect(text).not.toContain(hidden);
    expect(v.phone_masked).toBe(`07** *** ${phone.slice(-3)}`);
  });

  it('refuses a payment id with the wrong shape without a database read, and does not echo it', async () => {
    const c = harness().client();
    for (const id of ['x', 'pay_', 'pay_' + 'g'.repeat(24), 'PAY_' + '0'.repeat(24), '%00', '..%2f..%2fetc']) {
      const r = await c.get(`/api/pub/payments/${id}`);
      expect(r.status, id).toBe(404);
      expect(JSON.stringify(r.body)).not.toContain(id);
    }
  });
});
