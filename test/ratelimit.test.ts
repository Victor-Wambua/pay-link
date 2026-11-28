import { describe, expect, it } from 'vitest';
import { LIMITS } from '../worker/lib/ratelimit';
import { createSeller, harness, makeLink, newPhone, pay, signedIn } from './helpers';

async function setup() {
  const h = harness();
  const s = await createSeller();
  const owner = await signedIn(h, s.owner);
  return { h, s, owner };
}

describe('rate limits on payment attempts', () => {
  it('limits requests to one number, whichever address or link they come from, and the window slides', async () => {
    const { h, owner } = await setup();
    const phone = newPhone();
    for (let i = 0; i < LIMITS.paymentsPerPhone.max; i++) {
      const link = await makeLink(owner, { use_mode: 'multi' });
      const r = await pay(h.client(), link.id, { phone, scenario: 'cancelled_by_user' });
      expect(r.status).toBe(201);
      h.advance(7000); // the previous prompt is answered
      await h.client().get(`/api/pub/payments/${r.body.data.id}`);
    }
    const last = await makeLink(owner, { use_mode: 'multi' });
    const blocked = await pay(h.client(), last.id, { phone });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.res.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect((await pay(h.client(), last.id, { phone: newPhone() })).status).toBe(201); // another number is fine
    h.advance(11 * 60_000);
    expect((await pay(h.client(), last.id, { phone })).status).toBe(201);
  });

  it('limits attempts on one link however many numbers and addresses try it', async () => {
    const { h, owner } = await setup();
    const link = await makeLink(owner, { use_mode: 'multi' });
    for (let i = 0; i < LIMITS.paymentsPerLink.max; i++) expect((await pay(h.client(), link.id)).status).toBe(201);
    const blocked = await pay(h.client(), link.id);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.message).toContain('this link');
    const other = await makeLink(owner, { use_mode: 'multi' });
    expect((await pay(h.client(), other.id)).status).toBe(201); // another link is not affected
  });

  it('limits one address, however many links and numbers it tries', async () => {
    const { h, owner } = await setup();
    const ip = '192.0.2.200';
    const links = [];
    for (let i = 0; i < 6; i++) links.push(await makeLink(owner, { use_mode: 'multi' }));
    let ok = 0;
    for (let i = 0; i < LIMITS.paymentsPerAddress.max; i++) {
      const r = await pay(h.client(ip), links[i % 6]!.id);
      if (r.status === 201) ok++;
    }
    expect(ok).toBe(LIMITS.paymentsPerAddress.max);
    const blocked = await pay(h.client(ip), links[0]!.id);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.message).toContain('this connection');
    expect((await pay(h.client('192.0.2.201'), links[1]!.id)).status).toBe(201); // a different address is fine
  });
});
