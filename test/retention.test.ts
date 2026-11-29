import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { nairobiDate } from '../shared/time';
import { runCron } from '../worker/cron';
import { PHONE_ALL_TTL_MS, PHONE_ENC_TTL_MS, PHONE_HASH_TTL_MS } from '../worker/services/retention';
import { SETTLE_MS, createSeller, harness, makeLink, newPhone, pay, poll, signedIn, type Harness } from './helpers';

async function settled(opt_in: boolean) {
  const h = harness();
  const s = await createSeller();
  const owner = await signedIn(h, s.owner);
  const link = await makeLink(owner, { use_mode: 'multi' });
  const buyer = h.client();
  const id = (await pay(buyer, link.id, { phone: newPhone(), opt_in })).body.data.id as string;
  h.advance(SETTLE_MS);
  await poll(buyer, id);
  return { h, s, owner, link, id };
}

const phoneData = (id: string) =>
  env.DB.prepare('SELECT phone_hash, phone_masked, phone_enc, buyer_opt_in FROM link_payments WHERE id = ?')
    .bind(id)
    .first<any>();

// A demo deployment also resets itself nightly (test/demo-reset.test.ts). These tests are about retention and move the clock
// by days, so each cron run is told it already reset "today"; otherwise the reset would remove the rows under test.
const cron = async (h: Harness) => {
  await env.DB.prepare('UPDATE demo_state SET last_reset_day = ? WHERE id = 1').bind(nairobiDate(h.clock.now)).run();
  return runCron(h.env, h.deps);
};

describe('data retention (run by the cron job)', () => {
  it('drops the encrypted number as soon as the payment settles, and wipes any stragglers after 2 hours', async () => {
    const { id, h } = await settled(false);
    expect((await phoneData(id)).phone_enc).toBeNull();
    // A payment that never settled keeps its encrypted number only for two hours.
    const link2 = await makeLink(await signedIn(h, (await createSeller()).owner), { use_mode: 'multi' });
    const id2 = (await pay(h.client(), link2.id, { scenario: 'timeout_no_callback' })).body.data.id as string;
    expect((await phoneData(id2)).phone_enc).toBeTruthy();
    h.advance(PHONE_ENC_TTL_MS + 1000);
    await cron(h);
    expect((await phoneData(id2)).phone_enc).toBeNull();
  });

  it('clears the number hash after 24 hours unless the buyer opted in', async () => {
    const a = await settled(false);
    const b = await settled(true);
    expect((await phoneData(a.id)).phone_hash).toBeTruthy();
    a.h.advance(PHONE_HASH_TTL_MS - 60_000);
    await cron(a.h);
    expect((await phoneData(a.id)).phone_hash).toBeTruthy(); // not yet
    a.h.advance(120_000);
    await cron(a.h);
    expect((await phoneData(a.id)).phone_hash).toBeNull();
    expect((await phoneData(a.id)).phone_masked).toBeTruthy();
    expect((await phoneData(b.id)).phone_hash).toBeTruthy(); // opted in: kept
  });

  it('clears every trace of the number after 13 months, opted in or not', async () => {
    const { id, h } = await settled(true);
    h.advance(PHONE_ALL_TTL_MS + 1000);
    await cron(h);
    expect(await phoneData(id)).toEqual({ phone_hash: null, phone_masked: null, phone_enc: null, buyer_opt_in: 0 });
    // The money record itself stays.
    const row = await env.DB.prepare('SELECT status, counted, amount FROM link_payments WHERE id = ?')
      .bind(id)
      .first<any>();
    expect(row).toEqual({ status: 'succeeded', counted: 1, amount: 1500 });
  });

  it('forgets the hash a lapsed single-use claim was keyed on, and prunes old counters and sessions', async () => {
    const h = harness();
    const s = await createSeller();
    const owner = await signedIn(h, s.owner);
    const link = await makeLink(owner);
    await pay(h.client(), link.id, { scenario: 'timeout_no_callback' });
    expect(
      (await env.DB.prepare('SELECT claim_phone_hash AS c FROM links WHERE id = ?').bind(link.id).first<any>()).c,
    ).toBeTruthy();
    h.advance(48 * 3_600_000);
    await cron(h);
    expect(
      await env.DB.prepare('SELECT claim_payment_id AS p, claim_phone_hash AS c FROM links WHERE id = ?')
        .bind(link.id)
        .first<any>(),
    ).toEqual({ p: null, c: null });
    expect(
      (
        await env.DB.prepare('SELECT COUNT(*) AS n FROM rate_events WHERE at < ?')
          .bind(h.clock.now - 24 * 3_600_000)
          .first<any>()
      ).n,
    ).toBe(0);
  });

  it('does not touch a claim held for review', async () => {
    const h = harness();
    const s = await createSeller();
    const owner = await signedIn(h, s.owner);
    const link = await makeLink(owner);
    const buyer = h.client();
    const id = (await pay(buyer, link.id, { scenario: 'callback_then_query_disagree' })).body.data.id as string;
    h.advance(SETTLE_MS);
    await poll(buyer, id);
    h.advance(400 * 24 * 3_600_000);
    await cron(h);
    expect(
      (await env.DB.prepare('SELECT claim_payment_id AS p FROM links WHERE id = ?').bind(link.id).first<any>()).p,
    ).toBe(id);
  });
});
