/** The seller's routes. Every one is behind `requireAuth`; owner-only actions also check the role here, on the server. */
import { Hono, type Context } from 'hono';
import { requireOwner } from '../auth';
import { ApiError, clientKey, readJson, str } from '../lib/http';
import { isValidDate } from '../../shared/time';
import {
  createLink,
  getSellerLink,
  listLinks,
  reinstateLink,
  sellerLinkView,
  setLinkEnabled,
  type LinkCtx,
} from '../services/links';
import { closeDay, dashboard, exportCsvFor, attentionList, paymentViews, requireDay } from '../services/insights';
import { checkNote, getPayment, resolvePayment, type PaymentRow, type Resolution } from '../services/payments';
import { listReports } from '../services/reports';
import { resetDemo, seedSampleLinks } from '../services/demo';
import type { AppEnv } from '../types';
import { payCtx } from './public';

const linkCtx = (c: Context<AppEnv>): LinkCtx => ({
  db: c.env.DB,
  cfg: c.var.cfg,
  now: c.var.deps.now,
  ipHash: c.var.ipHash,
});

const STATUSES = ['requesting', 'pending', 'succeeded', 'failed', 'cancelled', 'timed_out', 'needs_review'];

export function sellerRoutes() {
  const r = new Hono<AppEnv>();

  r.post('/links', async (c) => {
    const body = await readJson(c.req.raw);
    const { link, created } = await createLink(linkCtx(c), c.var.auth, clientKey(body, 'client_key'), body);
    return c.json({ data: sellerLinkView(link, c.var.deps.now()) }, created ? 201 : 200);
  });

  r.get('/links', async (c) => {
    const now = c.var.deps.now();
    const rows = await listLinks(c.env.DB, c.var.auth.seller.id);
    return c.json({ data: rows.map((l) => sellerLinkView(l, now)) });
  });

  r.get('/links/:id', async (c) => {
    const now = c.var.deps.now();
    const link = await getSellerLink(c.env.DB, c.var.auth.seller.id, c.req.param('id'));
    const rows = (await listLinks(c.env.DB, c.var.auth.seller.id, 500)).find((l) => l.id === link.id) ?? link;
    const payments = await c.env.DB.prepare(
      'SELECT * FROM link_payments WHERE link_id = ? ORDER BY created_at DESC LIMIT 50',
    )
      .bind(link.id)
      .all<PaymentRow>();
    return c.json({
      data: { link: sellerLinkView(rows, now), payments: await paymentViews(c.env.DB, payments.results, now) },
    });
  });

  r.post('/links/:id/disable', async (c) => {
    const link = await getSellerLink(c.env.DB, c.var.auth.seller.id, c.req.param('id'));
    return c.json({
      data: sellerLinkView(await setLinkEnabled(linkCtx(c), c.var.auth, link, false), c.var.deps.now()),
    });
  });

  r.post('/links/:id/enable', async (c) => {
    const link = await getSellerLink(c.env.DB, c.var.auth.seller.id, c.req.param('id'));
    return c.json({ data: sellerLinkView(await setLinkEnabled(linkCtx(c), c.var.auth, link, true), c.var.deps.now()) });
  });

  r.post('/links/:id/reinstate', requireOwner, async (c) => {
    const link = await getSellerLink(c.env.DB, c.var.auth.seller.id, c.req.param('id'));
    return c.json({ data: sellerLinkView(await reinstateLink(linkCtx(c), c.var.auth, link), c.var.deps.now()) });
  });

  /** Demo only: three example links, made through the normal path so they follow every rule. */
  r.post('/demo/sample-links', requireOwner, async (c) => {
    if (!c.var.cfg.demoMode) throw new ApiError(404, 'not_found', 'Sample links are only available in demo mode.');
    return c.json({ data: await seedSampleLinks(linkCtx(c), c.var.auth) }, 201);
  });

  /**
   * Demo only, owner only: puts the demo back to its seed (see worker/services/demo.ts). The body must say `confirm: true`:
   * a stray call cannot wipe the demo.
   */
  r.post('/demo/reset', requireOwner, async (c) => {
    if (!c.var.cfg.demoMode) throw new ApiError(404, 'not_found', 'Resetting is only available in demo mode.');
    const body = await readJson(c.req.raw);
    if (body.confirm !== true)
      throw new ApiError(422, 'validation_error', 'Confirm that you want to reset the demo.', 'confirm');
    const out = await resetDemo({ ...linkCtx(c) }, c.var.auth.user.id, 'manual');
    return c.json({ data: out });
  });

  r.get('/payments', async (c) => {
    const { auth, deps } = c.var;
    const now = deps.now();
    const day = requireDay(c.req.query('day'), now);
    const status = c.req.query('status');
    const where = ['seller_id = ?', 'day = ?'];
    const args: unknown[] = [auth.seller.id, day];
    if (status) {
      const list = status.split(',').filter((x) => STATUSES.includes(x));
      if (list.length === 0) throw new ApiError(400, 'validation_error', 'Unknown status.', 'status');
      where.push(`status IN (${list.map(() => '?').join(',')})`);
      args.push(...list);
    }
    const rows = await c.env.DB.prepare(
      `SELECT * FROM link_payments WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT 300`,
    )
      .bind(...args)
      .all<PaymentRow>();
    return c.json({ data: await paymentViews(c.env.DB, rows.results, now) });
  });

  r.get('/payments/:id', async (c) => {
    const p = await getPayment(c.env.DB, c.req.param('id'));
    if (!p || p.seller_id !== c.var.auth.seller.id) throw new ApiError(404, 'not_found', 'No such payment.');
    const [view] = await paymentViews(c.env.DB, [p], c.var.deps.now());
    return c.json({ data: view });
  });

  r.get('/attention', async (c) => {
    return c.json({ data: await attentionList(c.env.DB, c.var.auth.seller.id, c.var.deps.now()) });
  });

  r.post('/payments/:id/resolve', requireOwner, async (c) => {
    const p = await getPayment(c.env.DB, c.req.param('id'));
    if (!p || p.seller_id !== c.var.auth.seller.id) throw new ApiError(404, 'not_found', 'No such payment.');
    const body = await readJson(c.req.raw);
    const resolution = str(body, 'resolution', { max: 20 });
    if (!['received', 'not_received', 'acknowledged'].includes(resolution))
      throw new ApiError(422, 'validation_error', 'Choose a decision.', 'resolution');
    const next = await resolvePayment(payCtx(c), c.var.auth, p, resolution as Resolution, checkNote(body.note));
    const [view] = await paymentViews(c.env.DB, [next], c.var.deps.now());
    return c.json({ data: view });
  });

  r.get('/dashboard', requireOwner, async (c) => {
    const day = requireDay(c.req.query('day'), c.var.deps.now());
    return c.json({
      data: await dashboard({ db: c.env.DB, now: c.var.deps.now, ipHash: c.var.ipHash }, c.var.auth, day),
    });
  });

  r.post('/day/close', requireOwner, async (c) => {
    const body = await readJson(c.req.raw);
    const day = typeof body.day === 'string' ? body.day : '';
    if (!isValidDate(day)) throw new ApiError(422, 'validation_error', 'day must be YYYY-MM-DD.', 'day');
    const ctx = { db: c.env.DB, now: c.var.deps.now, ipHash: c.var.ipHash };
    await closeDay(ctx, c.var.auth, day);
    return c.json({ data: await dashboard(ctx, c.var.auth, day) });
  });

  r.get('/export.csv', requireOwner, async (c) => {
    const day = requireDay(c.req.query('day'), c.var.deps.now());
    const csv = await exportCsvFor({ db: c.env.DB, now: c.var.deps.now, ipHash: c.var.ipHash }, c.var.auth, day);
    return new Response(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="pay-link-${day}.csv"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  r.get('/reports', requireOwner, async (c) => c.json({ data: await listReports(c.env.DB, c.var.auth.seller.id) }));

  return r;
}
