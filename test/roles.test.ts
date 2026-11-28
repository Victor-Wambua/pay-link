import { describe, expect, it } from 'vitest';
import { SETTLE_MS, createSeller, harness, makeLink, pay, poll, signedIn } from './helpers';

describe('roles are checked on the server for every action', () => {
  it('lets an assistant make, list and switch off links but nothing owner-only', async () => {
    const h = harness();
    const s = await createSeller();
    const owner = await signedIn(h, s.owner);
    const helper = await signedIn(h, s.assistant, '192.0.2.50');
    const link = await makeLink(helper);
    expect((await helper.get('/api/links')).body.data.map((l: any) => l.id)).toContain(link.id);
    expect((await helper.post(`/api/links/${link.id}/disable`)).body.data.status).toBe('disabled');
    expect((await helper.post(`/api/links/${link.id}/enable`)).body.data.status).toBe('active');

    // A payment that needs a decision, a held link, a closed-day request and an export.
    const buyer = h.client('198.51.100.60');
    const multi = await makeLink(owner, { use_mode: 'multi' });
    const id = (await pay(buyer, multi.id, { scenario: 'callback_then_query_disagree' })).body.data.id as string;
    h.advance(SETTLE_MS);
    await poll(buyer, id);
    const forbidden: [string, string, unknown?][] = [
      ['GET', '/api/dashboard'],
      ['GET', '/api/export.csv'],
      ['GET', '/api/reports'],
      ['POST', '/api/day/close', { day: '2026-11-28' }],
      ['POST', `/api/payments/${id}/resolve`, { resolution: 'received', note: 'I saw it' }],
      ['POST', `/api/links/${link.id}/reinstate`],
      ['POST', '/api/demo/sample-links'],
    ];
    const h2 = await signedIn(h, s.assistant, '192.0.2.51');
    for (const [m, p, b] of forbidden) {
      const r = await h2.raw(m, p, b);
      expect(r.status, `${m} ${p}`).toBe(403);
      expect(((await r.json()) as any).error.code).toBe('forbidden');
    }
    // The same calls work for the owner (so the 403 above is the role, not a broken route).
    const o2 = await signedIn(h, s.owner, '192.0.2.52');
    expect((await o2.get('/api/dashboard')).status).toBe(200);
    expect((await o2.raw('GET', '/api/export.csv')).status).toBe(200);
    expect(
      (await o2.post(`/api/payments/${id}/resolve`, { resolution: 'not_received', note: 'Nothing arrived' })).status,
    ).toBe(200);
  });

  it('keeps one seller out of another seller’s links, payments and figures', async () => {
    const h = harness();
    const a = await createSeller();
    const b = await createSeller();
    const ownerA = await signedIn(h, a.owner);
    const ownerB = await signedIn(h, b.owner, '192.0.2.53');
    const link = await makeLink(ownerA, { use_mode: 'multi' });
    const buyer = h.client('198.51.100.61');
    const id = (await pay(buyer, link.id)).body.data.id as string;
    expect((await ownerB.get(`/api/links/${link.id}`)).status).toBe(404);
    expect((await ownerB.get(`/api/payments/${id}`)).status).toBe(404);
    expect((await ownerB.post(`/api/links/${link.id}/disable`)).status).toBe(404);
    expect(
      (await ownerB.post(`/api/payments/${id}/resolve`, { resolution: 'received', note: 'not mine' })).status,
    ).toBe(404);
    expect((await ownerB.get('/api/links')).body.data).toEqual([]);
    expect((await ownerB.get('/api/attention')).body.data).toEqual([]);
    const dash = (await ownerB.get('/api/dashboard')).body.data;
    expect(dash.attempts).toBe(0);
    expect(dash.collected_kes).toBe(0);
  });
});
