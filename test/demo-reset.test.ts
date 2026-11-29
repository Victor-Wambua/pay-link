import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { runCron } from '../worker/cron';
import { SETTLE_MS, TODAY, createSeller, harness, makeLink, pay, poll, signedIn, type Harness } from './helpers';

const OWNER = { id: 'usr_owner', pin: '246810' };
const ASSISTANT = { id: 'usr_assistant', pin: '135792' };

const resets = () => n("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'demo_reset'");
const n = async (sql: string, ...args: unknown[]) =>
  (await env.DB.prepare(sql)
    .bind(...args)
    .first<{ n: number }>())!.n;

/** Some history on the demo seller: a link named "test", a paid payment with a receipt, a report and a closed day. */
async function history(h: Harness) {
  const owner = await signedIn(h, OWNER);
  const link = await makeLink(owner, { use_mode: 'multi', description: 'test' });
  const buyer = h.client();
  const paidId = (await pay(buyer, link.id)).body.data.id as string;
  h.advance(SETTLE_MS);
  const paid = await poll(buyer, paidId);
  const receiptId = paid.receipt_id as string;
  const code = (await buyer.get(`/api/pub/receipts/${receiptId}`)).body.data.code as string;
  await h.client('192.0.2.140').post(`/api/pub/links/${link.id}/report`, { reason: 'other' });
  const closer = await signedIn(h, OWNER, '192.0.2.141'); // any visitor who signs in as the demo owner can do this
  expect((await closer.post('/api/day/close', { day: TODAY })).status).toBe(200);
  return { owner: closer, link, paidId, receiptId, code };
}

describe('resetting the demo (the owner asks)', () => {
  it('deletes what visitors made, reopens a closed day, and puts the sample links back', async () => {
    const h = harness();
    const s = await history(h);
    // A payment still waiting for its buyer is removed too.
    const waitingId = (await pay(h.client(), s.link.id)).body.data.id as string;
    expect(await n('SELECT COUNT(*) AS n FROM day_closes')).toBe(1);
    const auditBefore = await n('SELECT COUNT(*) AS n FROM audit_log');

    const res = await s.owner.post('/api/demo/reset', { confirm: true });
    expect(res.status).toBe(200);
    expect(res.body.data.sample_links).toBe(3);
    expect(res.body.data.removed).toMatchObject({ links: 1, payments: 2, receipts: 1, day_closes: 1, reports: 1 });

    // Everything visitors made is gone; only the three sample links remain.
    for (const t of ['receipts', 'link_payments', 'reports', 'day_closes'])
      expect(await n(`SELECT COUNT(*) AS n FROM ${t}`), t).toBe(0);
    const links = (await s.owner.get('/api/links')).body.data as { id: string; description: string }[];
    expect(links.map((l) => l.description).sort()).toEqual([
      'Ankara tote bag',
      'Black leather sandals',
      'Pay what you like',
    ]);
    expect(links.map((l) => l.id)).not.toContain(s.link.id);

    // Old public ids no longer answer and the old receipt code no longer verifies.
    for (const path of [
      `/api/pub/links/${s.link.id}`,
      `/api/pub/payments/${s.paidId}`,
      `/api/pub/payments/${waitingId}`,
      `/api/pub/receipts/${s.receiptId}`,
      `/api/pub/verify/${encodeURIComponent(s.code)}`,
    ])
      expect((await h.client().get(path)).status, path).toBe(404);

    // The closed day is open again and can be closed afresh.
    const dash = (await s.owner.get(`/api/dashboard?day=${TODAY}`)).body.data;
    expect(dash.close).toEqual({ closed: false });
    expect(dash.collected_kes).toBe(0);
    expect((await s.owner.post('/api/day/close', { day: TODAY })).status).toBe(200);

    // The audit log kept everything and gained one entry that says who, how and how much.
    expect(await n('SELECT COUNT(*) AS n FROM audit_log')).toBeGreaterThan(auditBefore);
    expect(await n("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'payment_succeeded'")).toBe(1);
    const entry = await env.DB.prepare("SELECT actor_id, detail FROM audit_log WHERE action = 'demo_reset'").first<{
      actor_id: string;
      detail: string;
    }>();
    expect(entry!.actor_id).toBe('usr_owner');
    expect(JSON.parse(entry!.detail)).toMatchObject({ trigger: 'manual', removed: { receipts: 1, links: 1 } });
  });

  it('works again afterwards: a buyer can pay a fresh sample link', async () => {
    const h = harness();
    const owner = await signedIn(h, OWNER);
    await owner.post('/api/demo/reset', { confirm: true });
    const links = (await owner.get('/api/links')).body.data as { id: string; description: string }[];
    const sandals = links.find((l) => l.description === 'Black leather sandals')!;
    const buyer = h.client();
    const id = (await pay(buyer, sandals.id)).body.data.id as string;
    h.advance(SETTLE_MS);
    expect((await poll(buyer, id)).stage).toBe('paid');
  });

  it('is for the owner only, needs a confirmation, and does nothing outside demo mode', async () => {
    const h = harness();
    const owner = await signedIn(h, OWNER);
    const link = await makeLink(owner, { description: 'Keep me' });
    const assistant = await signedIn(h, ASSISTANT, '192.0.2.150');
    const stranger = h.client('192.0.2.151');
    expect((await assistant.post('/api/demo/reset', { confirm: true })).status).toBe(403);
    expect((await stranger.post('/api/demo/reset', { confirm: true })).status).toBe(401);
    expect((await owner.post('/api/demo/reset', {})).status).toBe(422);
    expect((await owner.post('/api/demo/reset', { confirm: 'yes' })).status).toBe(422);
    const noCsrf = await signedIn(h, OWNER, '192.0.2.152');
    noCsrf.csrf = '';
    expect((await noCsrf.post('/api/demo/reset', { confirm: true })).body.error.code).toBe('csrf');
    expect((await h.client().get(`/api/pub/links/${link.id}`)).status).toBe(200); // still there

    // A deployment that is not a demo cannot be reset by anyone, owner or not.
    const real = harness({ env: { DEMO_MODE: 'false' } });
    const s = await createSeller();
    const realOwner = await signedIn(real, s.owner);
    const realLink = await makeLink(realOwner, { description: 'Real' });
    const r = await realOwner.post('/api/demo/reset', { confirm: true });
    expect(r.status).toBe(404);
    expect((await real.client().get(`/api/pub/links/${realLink.id}`)).status).toBe(200);
    expect(
      await n("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'demo_reset' AND seller_id = ?", s.sellerId),
    ).toBe(0);
  });

  it('restores the seller, clears lockouts and counters, and keeps the PINs working', async () => {
    const h = harness();
    const owner = await signedIn(h, OWNER);
    await env.DB.prepare(
      "UPDATE sellers SET display_name = 'Someone Else', max_link_kes = 5 WHERE id = 'seller_demo'",
    ).run();
    await env.DB.prepare("UPDATE users SET failed_count = 3, locked_until = ? WHERE id = 'usr_assistant'")
      .bind(h.clock.now + 600_000)
      .run();
    expect((await owner.post('/api/demo/reset', { confirm: true })).status).toBe(200);
    const seller = await env.DB.prepare(
      "SELECT display_name, max_link_kes FROM sellers WHERE id = 'seller_demo'",
    ).first<any>();
    expect(seller).toEqual({ display_name: 'Zuri Leather (demo)', max_link_kes: 50000 });
    expect(await n('SELECT COUNT(*) AS n FROM users WHERE failed_count <> 0 OR locked_until <> 0')).toBe(0);
    // Only the counters made by re-creating the sample links remain: no payment, sign-in or report counters.
    expect(await n("SELECT COUNT(*) AS n FROM rate_events WHERE bucket NOT LIKE 'link-user:%'")).toBe(0);
    expect((await h.client('192.0.2.153').login(ASSISTANT.id, ASSISTANT.pin)).status).toBe(200);
  });

  it('is all or nothing: if any step fails, nothing is deleted and the flag stays down', async () => {
    const h = harness();
    const owner = await signedIn(h, OWNER);
    const link = await makeLink(owner, { description: 'Survives a failed reset' });
    await env.DB.exec("CREATE TRIGGER test_boom BEFORE DELETE ON day_closes BEGIN SELECT RAISE(ABORT, 'boom'); END");
    await env.DB.prepare(
      "INSERT INTO day_closes (seller_id, day, closed_by, closed_at, summary) VALUES ('seller_demo', '2026-01-01', 'usr_owner', 1, '{}')",
    ).run();
    const resetsBefore = await resets();
    const failed = await owner.post('/api/demo/reset', { confirm: true });
    expect(failed.status).toBe(500);
    await env.DB.exec('DROP TRIGGER test_boom');
    expect(await n('SELECT COUNT(*) AS n FROM links WHERE id = ?', link.id)).toBe(1);
    expect(await n('SELECT resetting AS n FROM demo_state WHERE id = 1')).toBe(0);
    expect(await resets()).toBe(resetsBefore);
  });
});

describe('the guard that makes a reset possible does not weaken anything else', () => {
  it('is down at rest, and without it receipts, payments, links and day closes still cannot be deleted', async () => {
    const h = harness();
    const owner = await signedIn(h, OWNER);
    const link = await makeLink(owner, { use_mode: 'multi' });
    const buyer = h.client();
    const id = (await pay(buyer, link.id)).body.data.id as string;
    h.advance(SETTLE_MS);
    await poll(buyer, id);
    await env.DB.prepare(
      "INSERT INTO day_closes (seller_id, day, closed_by, closed_at, summary) VALUES ('seller_demo', '2026-01-02', 'usr_owner', 1, '{}')",
    ).run();
    expect(await n('SELECT resetting AS n FROM demo_state WHERE id = 1')).toBe(0);
    for (const sql of [
      'DELETE FROM receipts',
      'DELETE FROM link_payments',
      'DELETE FROM links',
      'DELETE FROM day_closes',
    ]) {
      await expect(env.DB.prepare(sql).run(), sql).rejects.toThrow(/cannot be deleted|immutable/);
    }
    expect(await n('SELECT COUNT(*) AS n FROM receipts')).toBeGreaterThanOrEqual(1);
    await expect(env.DB.prepare('DELETE FROM audit_log').run()).rejects.toThrow(/append-only/);
  });
});

describe('the nightly reset (the every-minute cron job, at Nairobi midnight)', () => {
  it('runs once per Nairobi day, in the first run after midnight, and not before', async () => {
    await env.DB.prepare('UPDATE demo_state SET last_reset_day = NULL WHERE id = 1').run();
    const base = await resets();
    const h = harness({ start: Date.parse('2026-11-28T09:00:00Z') });
    // The first run on a deployment the cron job has not seen records today and deletes nothing.
    const early = await makeLink(await signedIn(h, OWNER, '192.0.2.159'), { description: 'Before the first run' });
    await runCron(h.env, h.deps);
    expect(await resets()).toBe(base);
    expect((await h.client().get(`/api/pub/links/${early.id}`)).status).toBe(200);
    expect((await env.DB.prepare('SELECT last_reset_day AS d FROM demo_state WHERE id = 1').first<any>()).d).toBe(
      '2026-11-28',
    );
    const marker = await makeLink(await signedIn(h, OWNER, '192.0.2.160'), { description: 'Made during the day' });

    // Later the same Nairobi day, including the last minute before midnight: nothing is reset.
    h.clock.now = Date.parse('2026-11-28T20:59:00Z');
    await runCron(h.env, h.deps);
    expect((await h.client().get(`/api/pub/links/${marker.id}`)).status).toBe(200);
    expect(await resets()).toBe(base);

    // Nairobi midnight (21:00 UTC): the next cron run resets, as the system, with no actor.
    h.clock.now = Date.parse('2026-11-28T21:00:30Z');
    await runCron(h.env, h.deps);
    expect((await h.client().get(`/api/pub/links/${marker.id}`)).status).toBe(404);
    expect(await resets()).toBe(base + 1);
    const entry = await env.DB.prepare(
      "SELECT actor_id, detail FROM audit_log WHERE action = 'demo_reset' ORDER BY id DESC LIMIT 1",
    ).first<any>();
    expect(entry.actor_id).toBeNull();
    expect(JSON.parse(entry.detail)).toMatchObject({ trigger: 'nightly' });
    expect(await n('SELECT COUNT(*) AS n FROM links')).toBe(3);

    // The runs after that, the same night, do nothing.
    h.clock.now = Date.parse('2026-11-28T21:05:00Z');
    await runCron(h.env, h.deps);
    expect(await resets()).toBe(base + 1);
  });

  it('reopens a day that a visitor closed, and removes receipts made after the seed', async () => {
    const h = harness({ start: Date.parse('2026-11-29T09:00:00Z') });
    await env.DB.prepare("UPDATE demo_state SET last_reset_day = '2026-11-29' WHERE id = 1").run();
    const owner = await signedIn(h, OWNER);
    const link = await makeLink(owner, { use_mode: 'multi' });
    const buyer = h.client();
    const id = (await pay(buyer, link.id)).body.data.id as string;
    h.advance(SETTLE_MS);
    expect((await poll(buyer, id)).stage).toBe('paid');
    expect((await owner.post('/api/day/close', { day: '2026-11-29' })).status).toBe(200); // any visitor could do this
    expect(await n('SELECT COUNT(*) AS n FROM day_closes')).toBe(1);
    expect(await n('SELECT COUNT(*) AS n FROM receipts')).toBe(1);

    h.clock.now = Date.parse('2026-11-29T21:00:10Z'); // Nairobi midnight into the 30th
    await runCron(h.env, h.deps);
    expect(await n('SELECT COUNT(*) AS n FROM day_closes')).toBe(0);
    expect(await n('SELECT COUNT(*) AS n FROM receipts')).toBe(0);
    const again = await signedIn(h, OWNER, '192.0.2.161');
    expect((await again.get('/api/dashboard?day=2026-11-29')).body.data.close).toEqual({ closed: false });
    expect((await again.post('/api/day/close', { day: '2026-11-29' })).status).toBe(200); // can be closed again
  });

  it('never runs on a deployment that is not a demo', async () => {
    const h = harness({ env: { DEMO_MODE: 'false' } });
    const s = await createSeller();
    const owner = await signedIn(h, s.owner);
    const link = await makeLink(owner, { description: 'Real link' });
    await runCron(h.env, h.deps);
    h.clock.now += 3 * 86_400_000;
    await runCron(h.env, h.deps);
    expect((await h.client().get(`/api/pub/links/${link.id}`)).status).toBe(200);
  });
});
