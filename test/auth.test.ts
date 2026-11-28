import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { LIMITS } from '../worker/lib/ratelimit';
import { createSeller, harness, makeLink, signedIn } from './helpers';

async function setup(opts: Parameters<typeof harness>[0] = {}) {
  const h = harness(opts);
  const s = await createSeller();
  return { h, s };
}

describe('signing in', () => {
  it('signs in with the right PIN and sets safe cookies', async () => {
    const { h, s } = await setup();
    const c = h.client();
    const r = await c.post('/api/auth/login', { user_id: s.owner.id, pin: s.owner.pin });
    expect(r.status).toBe(200);
    expect(r.body.data.user).toEqual({ id: s.owner.id, name: 'Owner', role: 'owner' });
    const cookies = r.res.headers.getSetCookie();
    const session = cookies.find((x) => x.startsWith('pl_session='))!;
    expect(session).toMatch(/HttpOnly/i);
    expect(session).toMatch(/Secure/i);
    expect(session).toMatch(/SameSite=Strict/i);
    const csrf = cookies.find((x) => x.startsWith('pl_csrf='))!;
    expect(csrf).toMatch(/Secure/i);
    expect(csrf).toMatch(/SameSite=Strict/i);
    expect(r.body.data.csrf).toBeTruthy();
  });

  it('drops the Secure flag only over plain http (a local run), never on https', async () => {
    const { h, s } = await setup();
    const res = await h.app.request(
      'http://localhost:8790/api/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '100.64.200.1' },
        body: JSON.stringify({ user_id: s.owner.id, pin: s.owner.pin }),
      },
      h.env,
    );
    expect(res.status).toBe(200);
    const cookies = res.headers.getSetCookie();
    expect(cookies.length).toBe(2);
    for (const c of cookies) {
      expect(c).not.toMatch(/Secure/i);
      expect(c).toMatch(/SameSite=Strict/i);
    }
  });

  it('says how many tries are left, then locks the person out with a back-off', async () => {
    const { h, s } = await setup();
    const c = h.client();
    const first = await c.post('/api/auth/login', { user_id: s.owner.id, pin: '111222' });
    expect(first.status).toBe(401);
    expect(first.body.error.message).toContain('4 tries left');
    for (let i = 0; i < 3; i++) await c.post('/api/auth/login', { user_id: s.owner.id, pin: '111222' });
    const fifth = await c.post('/api/auth/login', { user_id: s.owner.id, pin: '111222' });
    expect(fifth.status).toBe(429);
    expect(fifth.body.error.code).toBe('locked');
    expect(Number(fifth.res.headers.get('Retry-After'))).toBe(30);
    // The right PIN is refused while locked out.
    expect((await c.post('/api/auth/login', { user_id: s.owner.id, pin: s.owner.pin })).status).toBe(429);
    h.advance(31_000);
    expect((await c.post('/api/auth/login', { user_id: s.owner.id, pin: s.owner.pin })).status).toBe(200);
  });

  it('doubles the wait with each further miss, up to an hour', async () => {
    const { h, s } = await setup();
    const c = h.client();
    const waits: number[] = [];
    for (let i = 0; i < 9; i++) {
      const r = await c.post('/api/auth/login', { user_id: s.owner.id, pin: '111222' });
      if (r.status === 429) {
        waits.push(Number(r.res.headers.get('Retry-After')));
        h.advance(Number(r.res.headers.get('Retry-After')) * 1000 + 1);
      }
    }
    expect(waits).toEqual([30, 60, 120, 240, 480]);
  });

  it('refuses an address after too many failed sign-ins, whoever they were for', async () => {
    const { h, s } = await setup();
    const c = h.client('192.0.2.77');
    for (let i = 0; i < LIMITS.loginFailuresPerAddress.max; i++)
      await c.post('/api/auth/login', { user_id: `nobody-${i}`, pin: '111222' });
    const r = await c.post('/api/auth/login', { user_id: s.owner.id, pin: s.owner.pin });
    expect(r.status).toBe(429);
    expect(r.body.error.code).toBe('rate_limited');
    expect(
      (await h.client('192.0.2.78').post('/api/auth/login', { user_id: s.owner.id, pin: s.owner.pin })).status,
    ).toBe(200);
  });

  it('does not say whether the name or the PIN was wrong', async () => {
    const { h, s } = await setup();
    const c = h.client();
    const noUser = await c.post('/api/auth/login', { user_id: 'nobody', pin: '482913' });
    expect(noUser.status).toBe(401);
    expect(noUser.body.error.message).toBe('Wrong name or PIN.');
    expect((await c.post('/api/auth/login', { user_id: s.owner.id, pin: '12' })).status).toBe(422);
    expect((await c.post('/api/auth/login', { user_id: s.owner.id, pin: 123456 as never })).status).toBe(422);
  });

  it('accepts the published demo PIN only in demo mode, and stores a hash of it', async () => {
    const on = harness();
    expect((await on.client().post('/api/auth/login', { user_id: 'usr_owner', pin: '000000' })).status).toBe(401);
    const ok = await on.client('192.0.2.90').post('/api/auth/login', { user_id: 'usr_owner', pin: '246810' });
    expect(ok.status).toBe(200);
    const row = await env.DB.prepare('SELECT pin_hash, pin_salt, pin_iterations FROM users WHERE id = ?')
      .bind('usr_owner')
      .first<any>();
    expect(row.pin_hash).toBeTruthy();
    expect(row.pin_hash).not.toContain('246810');
    expect(row.pin_iterations).toBe(20000);
    const session = await on.client().get('/api/session');
    expect(session.body.data.login_users.find((u: any) => u.id === 'usr_owner').demo_pin).toBe('246810');
    const off = harness({ env: { DEMO_MODE: 'false' } });
    const s2 = await off.client().get('/api/session');
    expect(s2.body.data.login_users.every((u: any) => !('demo_pin' in u))).toBe(true);
    expect(
      (await off.client('192.0.2.91').post('/api/auth/login', { user_id: 'usr_assistant', pin: '135792' })).status,
    ).toBe(401);
  });
});

describe('sessions', () => {
  it('needs a session for every seller route', async () => {
    const { h } = await setup();
    const c = h.client();
    for (const [m, p] of [
      ['GET', '/api/links'],
      ['GET', '/api/payments'],
      ['GET', '/api/dashboard'],
      ['GET', '/api/export.csv'],
      ['GET', '/api/attention'],
      ['POST', '/api/links'],
      ['POST', '/api/day/close'],
    ] as const) {
      const r = await c.json(m, p, m === 'POST' ? {} : undefined);
      expect(r.status, `${m} ${p}`).toBe(401);
    }
  });

  it('refuses a state change without the CSRF token, with a wrong one, or from another origin', async () => {
    const { h, s } = await setup();
    const c = await signedIn(h, s.owner);
    const body = {
      client_key: 'k'.repeat(20),
      description: 'x',
      amount_mode: 'fixed',
      unit_amount: 100,
      use_mode: 'single',
    };
    const good = c.csrf;
    c.csrf = '';
    expect((await c.post('/api/links', body)).body.error.code).toBe('csrf');
    c.csrf = 'wrong';
    expect((await c.post('/api/links', body)).status).toBe(403);
    c.csrf = good;
    const cross = await c.post('/api/links', body, { Origin: 'https://evil.example' });
    expect(cross.status).toBe(403);
    expect(cross.body.error.code).toBe('bad_origin');
    expect((await c.post('/api/links', body, { Origin: 'https://paylink.test' })).status).toBe(201);
  });

  it('locks after inactivity, unlocks with the PIN, and a lockout there ends the session', async () => {
    const { h, s } = await setup();
    const c = await signedIn(h, s.owner);
    expect((await c.get('/api/links')).status).toBe(200);
    h.advance(181_000);
    const locked = await c.get('/api/links');
    expect(locked.status).toBe(423);
    expect(locked.body.error.code).toBe('locked_session');
    expect((await c.post('/api/auth/unlock', { pin: '111222' })).status).toBe(401);
    expect((await c.post('/api/auth/unlock', { pin: s.owner.pin })).status).toBe(200);
    expect((await c.get('/api/links')).status).toBe(200);
    h.advance(181_000);
    let last = 0;
    for (let i = 0; i < 5; i++) last = (await c.post('/api/auth/unlock', { pin: '111222' })).status;
    expect(last).toBe(429);
    expect((await c.get('/api/links')).status).toBe(401); // the session was ended
  });

  it('does not count status polls as activity', async () => {
    const { h, s } = await setup();
    const c = await signedIn(h, s.owner);
    h.advance(100_000);
    await c.get('/api/links', { 'X-Background': '1' });
    h.advance(100_000);
    expect((await c.get('/api/links')).status).toBe(423);
  });

  it('locks on request, ends after 12 hours, and signing out revokes the session', async () => {
    const { h, s } = await setup();
    const c = await signedIn(h, s.owner);
    expect((await c.post('/api/auth/lock')).status).toBe(200);
    expect((await c.get('/api/links')).status).toBe(423);
    expect((await c.post('/api/auth/unlock', { pin: s.owner.pin })).status).toBe(200);
    const cookie = [...c.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    expect((await c.post('/api/auth/logout')).status).toBe(200);
    const replay = await h.client().get('/api/links', { Cookie: cookie });
    expect(replay.status).toBe(401);
    const d = await signedIn(h, s.owner);
    h.advance(12 * 3_600_000 + 1000);
    expect((await d.get('/api/links')).status).toBe(401);
  });

  it('refuses a tampered or foreign session cookie', async () => {
    const { h, s } = await setup();
    const c = await signedIn(h, s.owner);
    const value = c.cookies.get('pl_session')!;
    const [sid, sig] = value.split('.');
    for (const bad of [`${sid}.${'0'.repeat(sig!.length)}`, `${'a'.repeat(48)}.${sig}`, sid!, 'junk', '']) {
      const r = await h.client().get('/api/links', { Cookie: `pl_session=${bad}` });
      expect(r.status, bad).toBe(401);
    }
  });

  it('does not accept an unconfigured deployment', async () => {
    const h = harness({ env: { SIGNING_SECRET: 'short' } });
    const r = await h.client().get('/api/session');
    expect(r.status).toBe(503);
    expect(r.body.error.code).toBe('not_configured');
    expect((await h.client().get('/api/health')).body.data.configured).toBe(false);
  });

  it('treats a blank or whitespace-only secret as not configured, and trims a pasted newline', async () => {
    for (const blank of ['', '   ', '\n']) {
      const h = harness({ env: { GATEWAY_SECRET_KEY: blank } });
      const r = await h.client().get('/api/session');
      expect(r.status, JSON.stringify(blank)).toBe(503);
    }
    for (const malformed of ['two words here', 'line one\nline two', 'x'.repeat(201)]) {
      const h = harness({ env: { GATEWAY_SECRET_KEY: malformed } });
      expect((await h.client().get('/api/session')).status, malformed.slice(0, 12)).toBe(503);
    }
    const h = harness({ env: { GATEWAY_SECRET_KEY: 'sk_test_fake_gateway_key\n' } });
    expect((await h.client().get('/api/session')).status).toBe(200);
  });

  it('refuses setup when it is not enabled or the deployment already has a seller', async () => {
    const off = harness({ env: { SETUP_TOKEN: undefined } });
    expect((await off.client().post('/api/setup', { setup_token: 'x' })).status).toBe(404);
    const h = harness();
    const r = await h.client().post('/api/setup', {
      setup_token: 'test-setup-token-0123456789',
      display_name: 'Shop',
      owner_name: 'Me',
      pin: '482913',
    });
    expect(r.status).toBe(409);
    void makeLink;
  });
});
