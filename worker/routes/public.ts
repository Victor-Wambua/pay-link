/** Public routes: no account, no cookie. The unguessable ids in the URLs are the buyer's capability. */
import { Hono, type Context } from 'hono';
import { isSignedId } from '../domain/ids';
import { linkAvailability } from '../domain/link-rules';
import { ApiError, clientKey, readJson, str } from '../lib/http';
import {
  getLink,
  getPayment,
  isPaymentId,
  progressPayment,
  resendNow,
  startPayment,
  type LinkRow,
  type PayCtx,
} from '../services/payments';
import { forgetNumber, receiptView, verifyCode, type ReceiptCtx } from '../services/receipts';
import { REPORT_REASONS, reportLink, type ReportReason } from '../services/reports';
import { appInfo, publicLinkView, publicPaymentView } from '../services/views';
import type { AppEnv } from '../types';

export function payCtx(c: Context<AppEnv>): PayCtx {
  return {
    db: c.env.DB,
    cfg: c.var.cfg,
    gateway: c.var.deps.gateway(c.var.cfg),
    now: c.var.deps.now,
    ipHash: c.var.ipHash,
  };
}

const receiptCtx = (c: Context<AppEnv>): ReceiptCtx => ({
  db: c.env.DB,
  cfg: c.var.cfg,
  now: c.var.deps.now,
  ipHash: c.var.ipHash,
});

const notFound = (what: string) => new ApiError(404, 'not_found', `No such ${what}.`);

/** A link id is checked against its signature before the database is touched. */
async function loadLink(c: Context<AppEnv>, id: string): Promise<LinkRow> {
  if (!(await isSignedId(c.var.cfg.signingSecret, 'link', id))) throw notFound('link');
  const link = await getLink(c.env.DB, id);
  if (!link) throw notFound('link');
  return link;
}

async function sellerName(db: D1Database, sellerId: string): Promise<string> {
  const s = await db
    .prepare('SELECT display_name FROM sellers WHERE id = ?')
    .bind(sellerId)
    .first<{ display_name: string }>();
  return s?.display_name ?? '';
}

async function paymentFor(c: Context<AppEnv>, id: string, mode: 'poll' | 'resend') {
  if (!isPaymentId(id)) throw notFound('payment');
  const ctx = payCtx(c);
  const p = await getPayment(ctx.db, id);
  if (!p) throw notFound('payment');
  const fresh = mode === 'poll' ? await progressPayment(ctx, p) : await resendNow(ctx, p);
  const link = (await getLink(ctx.db, fresh.link_id))!;
  const receipt =
    fresh.counted === 1
      ? await ctx.db.prepare('SELECT id FROM receipts WHERE payment_id = ?').bind(fresh.id).first<{ id: string }>()
      : null;
  return publicPaymentView(fresh, {
    cfg: ctx.cfg,
    sellerName: await sellerName(ctx.db, fresh.seller_id),
    receiptId: receipt?.id ?? null,
    link,
    now: ctx.now(),
  });
}

export function publicRoutes() {
  const r = new Hono<AppEnv>();

  r.get('/app', (c) => c.json({ data: appInfo(c.var.cfg) }));

  r.get('/pub/links/:id', async (c) => {
    const link = await loadLink(c, c.req.param('id'));
    const now = c.var.deps.now();
    return c.json({
      data: publicLinkView(
        link,
        await sellerName(c.env.DB, link.seller_id),
        c.var.cfg,
        now,
        linkAvailability(link, now, null),
      ),
    });
  });

  r.post('/pub/links/:id/pay', async (c) => {
    const link = await loadLink(c, c.req.param('id'));
    const body = await readJson(c.req.raw);
    const scenario = typeof body.scenario === 'string' && body.scenario ? body.scenario : undefined;
    const { payment, created } = await startPayment(payCtx(c), link, {
      checkout_key: clientKey(body, 'checkout_key'),
      phone: typeof body.phone === 'string' ? body.phone : '',
      amount: body.amount,
      opt_in: body.opt_in === true,
      scenario,
      sandbox_ack: body.sandbox_ack === true,
    });
    const view = await paymentFor(c, payment.id, 'poll');
    return c.json({ data: view }, created ? 201 : 200);
  });

  r.get('/pub/payments/:id', async (c) => c.json({ data: await paymentFor(c, c.req.param('id'), 'poll') }));

  r.post('/pub/payments/:id/resend', async (c) => c.json({ data: await paymentFor(c, c.req.param('id'), 'resend') }));

  r.post('/pub/links/:id/report', async (c) => {
    const link = await loadLink(c, c.req.param('id'));
    const body = await readJson(c.req.raw);
    const reason = str(body, 'reason', { max: 20 });
    if (!(REPORT_REASONS as readonly string[]).includes(reason))
      throw new ApiError(422, 'validation_error', 'Choose one of the reasons.', 'reason');
    const note = str(body, 'note', { optional: true, max: 200 });
    const out = await reportLink(
      {
        db: c.env.DB,
        now: c.var.deps.now,
        ipHash: c.var.ipHash,
        reporterHash: c.var.ipHash,
      },
      link,
      reason as ReportReason,
      note || null,
    );
    return c.json({ data: { reported: true, held: out.held } }, 201);
  });

  r.get('/pub/receipts/:id', async (c) => c.json({ data: await receiptView(receiptCtx(c), c.req.param('id')) }));

  r.post('/pub/receipts/:id/forget', async (c) =>
    c.json({ data: await forgetNumber(receiptCtx(c), c.req.param('id')) }),
  );

  r.get('/pub/verify/:code', async (c) => c.json({ data: await verifyCode(receiptCtx(c), c.req.param('code')) }));

  return r;
}
