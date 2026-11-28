import { describe, expect, it } from 'vitest';
import { LIMITS } from '../worker/lib/ratelimit';
import { createSeller, harness, makeLink, pay, signedIn } from './helpers';

async function setup() {
  const h = harness();
  const s = await createSeller();
  const owner = await signedIn(h, s.owner);
  const link = await makeLink(owner, { use_mode: 'multi' });
  return { h, s, owner, link };
}

describe('reporting a link', () => {
  it('holds a link after reports from three different addresses, and says so to the buyer', async () => {
    const { h, link } = await setup();
    const reasons = ['scam', 'wrong_amount', 'not_the_seller'];
    const outs = [];
    for (const [i, reason] of reasons.entries()) {
      outs.push(
        await h.client(`192.0.2.${10 + i}`).post(`/api/pub/links/${link.id}/report`, { reason, note: 'Looks wrong' }),
      );
    }
    expect(outs.map((o) => o.status)).toEqual([201, 201, 201]);
    expect(outs.map((o) => o.body.data.held)).toEqual([false, false, true]);
    const v = (await h.client().get(`/api/pub/links/${link.id}`)).body.data;
    expect(v.availability).toBe('held');
    expect((await pay(h.client(), link.id)).body.error.code).toBe('link_held');
  });

  it('counts one address once, however often it reports', async () => {
    const { h, link } = await setup();
    const c = h.client('192.0.2.20');
    for (let i = 0; i < 4; i++) await c.post(`/api/pub/links/${link.id}/report`, { reason: 'scam' });
    expect((await h.client().get(`/api/pub/links/${link.id}`)).body.data.availability).toBe('ok');
  });

  it('limits how many reports one address can send in an hour', async () => {
    const { h, owner } = await setup();
    const c = h.client('192.0.2.21');
    for (let i = 0; i < LIMITS.reportsPerAddress.max; i++) {
      const l = await makeLink(owner);
      expect((await c.post(`/api/pub/links/${l.id}/report`, { reason: 'other' })).status).toBe(201);
    }
    const l = await makeLink(owner);
    const r = await c.post(`/api/pub/links/${l.id}/report`, { reason: 'other' });
    expect(r.status).toBe(429);
  });

  it('refuses an unknown reason, an over-long note and an unknown link', async () => {
    const { h, link } = await setup();
    const c = h.client('192.0.2.22');
    expect((await c.post(`/api/pub/links/${link.id}/report`, { reason: 'because' })).status).toBe(422);
    expect((await c.post(`/api/pub/links/${link.id}/report`, { reason: 'scam', note: 'x'.repeat(201) })).status).toBe(
      422,
    );
    expect((await c.post(`/api/pub/links/${'0'.repeat(20)}/report`, { reason: 'scam' })).status).toBe(404);
  });

  it('lets only the owner see reports and reinstate, and reviewed reports stop counting', async () => {
    const { h, s, owner, link } = await setup();
    for (const i of [30, 31, 32])
      await h.client(`192.0.2.${i}`).post(`/api/pub/links/${link.id}/report`, { reason: 'scam', note: 'x' });
    expect((await owner.post(`/api/links/${link.id}/enable`)).body.error.code).toBe('link_held'); // switching on is not enough
    const reports = (await owner.get('/api/reports')).body.data;
    expect(reports).toHaveLength(3);
    expect(reports.every((r: any) => r.link_id === link.id && r.reviewed === false)).toBe(true);
    const helper = await signedIn(h, s.assistant, '192.0.2.40');
    expect((await helper.post(`/api/links/${link.id}/reinstate`)).status).toBe(403);
    expect((await owner.post(`/api/links/${link.id}/reinstate`)).body.data.status).toBe('active');
    expect((await owner.post(`/api/links/${link.id}/reinstate`)).body.error.code).toBe('not_held');
    // Two more reports are not enough to hold it again: the first three were reviewed.
    for (const i of [33, 34])
      await h.client(`192.0.2.${i}`).post(`/api/pub/links/${link.id}/report`, { reason: 'scam' });
    expect((await h.client().get(`/api/pub/links/${link.id}`)).body.data.availability).toBe('ok');
    await h.client('192.0.2.35').post(`/api/pub/links/${link.id}/report`, { reason: 'scam' });
    expect((await h.client().get(`/api/pub/links/${link.id}`)).body.data.availability).toBe('held');
  });
});
