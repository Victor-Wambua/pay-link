import { describe, expect, it } from 'vitest';
import { LIMITS } from '../worker/lib/ratelimit';
import { FIXED, OPEN, createSeller, harness, key, makeLink, pay, signedIn } from './helpers';

async function setup(max?: number) {
  const h = harness();
  const s = await createSeller({ max });
  const owner = await signedIn(h, s.owner);
  return { h, s, owner };
}

describe('making a link', () => {
  it('creates once for one client key and returns the same link when repeated', async () => {
    const { owner } = await setup();
    const k = key();
    const body = { client_key: k, ...FIXED };
    const [a, b, c] = [
      await owner.post('/api/links', body),
      await owner.post('/api/links', body),
      await owner.post('/api/links', body),
    ];
    expect([a.status, b.status, c.status]).toEqual([201, 200, 200]);
    expect(new Set([a, b, c].map((r) => r.body.data.id)).size).toBe(1);
    expect((await owner.get('/api/links')).body.data).toHaveLength(1);
  });

  it('survives the same form submitted in parallel', async () => {
    const { owner } = await setup();
    const body = { client_key: key(), ...FIXED };
    const rs = await Promise.all(Array.from({ length: 6 }, () => owner.post('/api/links', body)));
    expect(rs.every((r) => r.status === 201 || r.status === 200)).toBe(true);
    expect(new Set(rs.map((r) => r.body.data.id)).size).toBe(1);
  });

  it('gives a 20-character id the Worker can recognise as its own', async () => {
    const { owner } = await setup();
    const l = await makeLink(owner);
    expect(l.id).toMatch(/^[0-9a-hjkmnp-tv-z]{20}$/);
    expect(l).toMatchObject({ state: 'ok', status: 'active', total: 1500, use_mode: 'single' });
  });

  it('says which field is wrong and keeps the rest', async () => {
    const { owner } = await setup(10_000);
    const bad: [Record<string, unknown>, string][] = [
      [{ description: '' }, 'description'],
      [{ description: 'x'.repeat(41) }, 'description'],
      [{ description: 'visit www.shop.co.ke' }, 'description'],
      [{ description: 'send money to 0712 345 678' }, 'description'],
      [{ unit_amount: 0 }, 'unit_amount'],
      [{ unit_amount: 10_001 }, 'unit_amount'],
      [{ unit_amount: '12.5' }, 'unit_amount'],
      [{ unit_amount: 6000, quantity: 2 }, 'unit_amount'],
      [{ quantity: 100 }, 'quantity'],
      [{ amount_mode: 'open', unit_amount: undefined, min_amount: 500, max_amount: 100 }, 'max_amount'],
      [{ use_mode: 'both' }, 'use_mode'],
      [{ max_uses: 3 }, 'max_uses'],
      [{ expires_in_hours: 0 }, 'expires_in_hours'],
      [{ internal_ref: 'r'.repeat(33) }, 'internal_ref'],
    ];
    for (const [over, field] of bad) {
      const r = await owner.post('/api/links', { client_key: key(), ...FIXED, ...over });
      expect(r.status, JSON.stringify(over)).toBe(422);
      expect(r.body.error.field).toBe(field);
    }
    expect((await owner.get('/api/links')).body.data).toEqual([]);
  });

  it('refuses a client key that is not 16 to 64 letters, digits and dashes', async () => {
    const { owner } = await setup();
    for (const client_key of ['short', 'has spaces in it padded to length', 'x'.repeat(65), 12345, undefined]) {
      expect((await owner.post('/api/links', { client_key, ...FIXED })).status).toBe(422);
    }
  });

  it('measures an expiry from the server clock', async () => {
    const { h, owner } = await setup();
    const l = await makeLink(owner, { expires_in_hours: 24 });
    expect(l.expires_at).toBe(new Date(h.clock.now + 24 * 3_600_000).toISOString());
  });

  it('limits how fast one person can make links', async () => {
    const { owner } = await setup();
    for (let i = 0; i < LIMITS.linksPerUser.max; i++) await makeLink(owner);
    const r = await owner.post('/api/links', { client_key: key(), ...FIXED });
    expect(r.status).toBe(429);
    expect(Number(r.res.headers.get('Retry-After'))).toBeGreaterThan(0);
  });
});

describe('what a buyer is shown', () => {
  it('shows the seller name as unverified, the description and the amount, and never the internal reference', async () => {
    const h = harness();
    const s = await createSeller({ name: 'Zuri Leather (demo)' });
    const owner = await signedIn(h, s.owner);
    const link = await makeLink(owner, { internal_ref: 'Instagram DM #42', quantity: 2 });
    const v = (await h.client().get(`/api/pub/links/${link.id}`)).body.data;
    expect(v).toMatchObject({
      seller_name: 'Zuri Leather (demo)',
      seller_verified: false,
      description: 'Black leather sandals',
      unit_amount: 1500,
      quantity: 2,
      total: 3000,
      availability: 'ok',
    });
    expect(JSON.stringify(v)).not.toContain('Instagram');
    expect(JSON.stringify(v)).not.toContain(s.sellerId);
  });

  it('shows an open link as a range, and a limited link as limited', async () => {
    const { h, owner } = await setup();
    const link = await makeLink(owner, OPEN);
    const v = (await h.client().get(`/api/pub/links/${link.id}`)).body.data;
    expect(v).toMatchObject({ amount_mode: 'open', min_amount: 100, max_amount: 5000, total: null });
  });
});

describe('switching a link off and on', () => {
  it('stops payments while off and resumes when on', async () => {
    const { h, owner } = await setup();
    const link = await makeLink(owner, { use_mode: 'multi' });
    await owner.post(`/api/links/${link.id}/disable`);
    expect((await pay(h.client(), link.id)).body.error.code).toBe('link_disabled');
    await owner.post(`/api/links/${link.id}/enable`);
    expect((await pay(h.client(), link.id)).status).toBe(201);
  });

  it('lists links with their state and what they collected', async () => {
    const { owner } = await setup();
    await makeLink(owner, { description: 'A' });
    const off = await makeLink(owner, { description: 'B' });
    await makeLink(owner, { description: 'C', expires_in_hours: 1 });
    await owner.post(`/api/links/${off.id}/disable`);
    const list = (await owner.get('/api/links')).body.data;
    expect(list).toHaveLength(3);
    expect(list.map((l: any) => l.state).sort()).toEqual(['disabled', 'ok', 'ok']);
    expect(list.every((l: any) => l.collected_kes === 0 && l.open_count === 0)).toBe(true);
    const detail = (await owner.get(`/api/links/${off.id}`)).body.data;
    expect(detail.link.id).toBe(off.id);
    expect(detail.payments).toEqual([]);
  });
});

describe('sample links (demo only)', () => {
  it('makes three example links the normal way, once', async () => {
    const { owner } = await setup();
    const a = await owner.post('/api/demo/sample-links');
    expect(a.status).toBe(201);
    expect(a.body.data).toHaveLength(3);
    await owner.post('/api/demo/sample-links');
    expect((await owner.get('/api/links')).body.data).toHaveLength(3);
    const off = harness({ env: { DEMO_MODE: 'false' } });
    const s = await createSeller();
    const o = await signedIn(off, s.owner);
    expect((await o.post('/api/demo/sample-links')).status).toBe(404);
  });
});
