import { Hono } from 'hono';
import { checkPin, clearCookies, loadSession, login, requireAuth } from '../auth';
import { DEMO_PINS } from '../demo';
import { auditStmt } from '../lib/audit';
import { randomId, timingSafeEqual } from '../lib/crypto';
import { ApiError, readJson, str } from '../lib/http';
import { hashPin, isValidPin, isWeakPin } from '../lib/pin';
import { appInfo } from '../services/views';
import type { AppEnv, SellerRow, UserRow } from '../types';

function publicUser(u: UserRow) {
  return { id: u.id, name: u.name, role: u.role };
}

function publicSeller(s: SellerRow) {
  return { id: s.id, display_name: s.display_name, max_link_kes: s.max_link_kes };
}

export function authRoutes() {
  const r = new Hono<AppEnv>();

  /** Everything the app needs on start: settings, the sign-in list, and the current user if signed in. */
  r.get('/session', async (c) => {
    const { cfg } = c.var;
    const db = c.env.DB;
    const seller = await db.prepare('SELECT * FROM sellers ORDER BY created_at LIMIT 1').first<SellerRow>();
    const users = seller
      ? (
          await db
            .prepare('SELECT id, name, role FROM users WHERE seller_id = ? AND active = 1 ORDER BY role DESC, name')
            .bind(seller.id)
            .all<Pick<UserRow, 'id' | 'name' | 'role'>>()
        ).results
      : [];
    const state = await loadSession(c);
    return c.json({
      data: {
        app: {
          ...appInfo(cfg),
          needs_setup: !seller,
          setup_available: !seller && cfg.setupToken !== null,
        },
        seller: seller ? { display_name: seller.display_name } : null,
        login_users: users.map((u) => ({
          id: u.id,
          name: u.name,
          role: u.role,
          ...(cfg.demoMode && DEMO_PINS[u.id] ? { demo_pin: DEMO_PINS[u.id] } : {}),
        })),
        session: state
          ? {
              locked: state.locked,
              user: publicUser(state.auth.user),
              seller: state.locked ? null : publicSeller(state.auth.seller),
            }
          : null,
      },
    });
  });

  r.post('/setup', async (c) => {
    const { cfg, deps } = c.var;
    const db = c.env.DB;
    const body = await readJson(c.req.raw);
    if (!cfg.setupToken) throw new ApiError(404, 'not_found', 'Setup is not enabled on this deployment.');
    const existing = await db.prepare('SELECT id FROM sellers LIMIT 1').first();
    if (existing) throw new ApiError(409, 'already_set_up', 'This deployment already has a seller.');
    const token = str(body, 'setup_token', { max: 200 });
    if (!timingSafeEqual(token, cfg.setupToken)) throw new ApiError(403, 'bad_setup_token', 'The setup code is wrong.');
    const displayName = str(body, 'display_name', { min: 2, max: 40 });
    const ownerName = str(body, 'owner_name', { max: 40 });
    const pin = body.pin;
    if (!isValidPin(pin) || isWeakPin(pin))
      throw new ApiError(422, 'validation_error', 'Choose a 6-digit PIN that is not a simple pattern.', 'pin');
    const now = deps.now();
    const h = await hashPin(cfg.pinPepper, pin);
    const sellerId = randomId('seller');
    const userId = randomId('usr');
    await db.batch([
      db
        .prepare('INSERT INTO sellers (id, display_name, created_at) VALUES (?, ?, ?)')
        .bind(sellerId, displayName, now),
      db
        .prepare(
          "INSERT INTO users (id, seller_id, name, role, pin_hash, pin_salt, pin_iterations, created_at) VALUES (?, ?, ?, 'owner', ?, ?, ?, ?)",
        )
        .bind(userId, sellerId, ownerName, h.hash, h.salt, h.iterations, now),
      auditStmt(db, now, {
        sellerId,
        actorId: userId,
        action: 'seller_created',
        subject: sellerId,
        ipHash: c.var.ipHash,
      }),
    ]);
    return c.json({ data: { ok: true } }, 201);
  });

  r.post('/auth/login', async (c) => {
    const body = await readJson(c.req.raw);
    const userId = str(body, 'user_id', { max: 64 });
    const { user, csrf } = await login(c, userId, typeof body.pin === 'string' ? body.pin : '');
    const seller = await c.env.DB.prepare('SELECT * FROM sellers WHERE id = ?').bind(user.seller_id).first<SellerRow>();
    return c.json({ data: { user: publicUser(user), seller: seller ? publicSeller(seller) : null, csrf } });
  });

  r.post('/auth/unlock', requireAuth, async (c) => {
    const body = await readJson(c.req.raw);
    const pin = typeof body.pin === 'string' ? body.pin : '';
    if (!isValidPin(pin)) throw new ApiError(422, 'validation_error', 'PIN must be 6 digits.', 'pin');
    const { auth } = c.var;
    const db = c.env.DB;
    try {
      await checkPin(c, auth.user, pin, 'unlock');
    } catch (e) {
      // A lockout on the lock screen also ends the session: someone else may be trying PINs.
      if (e instanceof ApiError && e.code === 'locked') {
        await db
          .prepare('UPDATE sessions SET revoked_at = ? WHERE id = ?')
          .bind(c.var.deps.now(), auth.sessionId)
          .run();
        clearCookies(c);
      }
      throw e;
    }
    const now = c.var.deps.now();
    await db.batch([
      db.prepare('UPDATE sessions SET last_active_at = ? WHERE id = ?').bind(now, auth.sessionId),
      auditStmt(db, now, {
        sellerId: auth.seller.id,
        actorId: auth.user.id,
        action: 'unlock',
        subject: auth.user.id,
        ipHash: c.var.ipHash,
      }),
    ]);
    return c.json({ data: { user: publicUser(auth.user), seller: publicSeller(auth.seller) } });
  });

  /** Locks now (the "Lock" button). The next call needs the PIN. */
  r.post('/auth/lock', requireAuth, async (c) => {
    await c.env.DB.prepare('UPDATE sessions SET last_active_at = 0 WHERE id = ?').bind(c.var.auth.sessionId).run();
    return c.json({ data: { locked: true } });
  });

  r.post('/auth/logout', requireAuth, async (c) => {
    const { auth, deps } = c.var;
    const db = c.env.DB;
    const now = deps.now();
    await db.batch([
      db.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ?').bind(now, auth.sessionId),
      auditStmt(db, now, {
        sellerId: auth.seller.id,
        actorId: auth.user.id,
        action: 'logout',
        subject: auth.user.id,
        ipHash: c.var.ipHash,
      }),
    ]);
    clearCookies(c);
    return c.json({ data: { ok: true } });
  });

  return r;
}
