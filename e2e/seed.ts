/** Seeds the local demo seller through the real API, so end-to-end checks have something on every screen. */
const BASE = 'http://localhost:8791';
const key = () => crypto.randomUUID();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let n = 40000000;
const phone = () => `07${String(++n).padStart(8, '0')}`;

type Session = { cookie: string; csrf: string };

export async function sellerSession(userId = 'usr_owner', pin = '246810'): Promise<Session> {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user_id: userId, pin }),
  });
  const body = (await r.json()) as { data: { csrf: string } };
  return {
    cookie: r.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; '),
    csrf: body.data.csrf,
  };
}

export async function call(method: string, path: string, body?: unknown, s?: Session) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (s) {
    headers.Cookie = s.cookie;
    if (method !== 'GET') headers['X-CSRF-Token'] = s.csrf;
  }
  const r = await fetch(`${BASE}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
}

export async function seed() {
  const s = await sellerSession();
  const link = async (over: Record<string, unknown>) =>
    (
      await call(
        'POST',
        '/api/links',
        {
          client_key: key(),
          description: 'Black leather sandals',
          amount_mode: 'fixed',
          unit_amount: 1500,
          use_mode: 'multi',
          ...over,
        },
        s,
      )
    ).body.data as { id: string };
  const buy = async (linkId: string, scenario = 'success', extra: Record<string, unknown> = {}) =>
    (await call('POST', `/api/pub/links/${linkId}/pay`, { checkout_key: key(), phone: phone(), scenario, ...extra }))
      .body.data as {
      id: string;
    };
  const settle = async (id: string) => {
    for (let i = 0; i < 30; i++) {
      const p = (await call('GET', `/api/pub/payments/${id}`)).body.data as {
        stage: string;
        receipt_id: string | null;
      };
      if (['paid', 'failed', 'cancelled', 'needs_review', 'timed_out'].includes(p.stage)) return p;
      await sleep(1000);
    }
    throw new Error('did not settle');
  };
  const fixed = await link({});
  const single = await link({ use_mode: 'single', description: 'Only one of these' });
  const open = await link({
    amount_mode: 'open',
    unit_amount: undefined,
    min_amount: 100,
    max_amount: 5000,
    description: 'Pay what you like',
  });
  const paid = await buy(fixed.id);
  const review = await buy(fixed.id, 'callback_then_query_disagree');
  const singlePay = await buy(single.id);
  const [paidDone] = await Promise.all([settle(paid.id), settle(review.id), settle(singlePay.id)]);
  const receipt = (await call('GET', `/api/pub/receipts/${paidDone.receipt_id}`)).body.data as { code: string };
  return { fixed, single, open, paid, review, receipt: { id: paidDone.receipt_id as string, code: receipt.code } };
}
