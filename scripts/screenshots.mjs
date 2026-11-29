// Screenshots of every core flow at every width in light and dark, plus the states, taken from a local run against the
// gateway stub. Run: npm run screenshots   (starts the stub and the Worker itself, see scripts/with-servers.mjs).
// All data is synthetic: the demo seller and made-up 07XX numbers. Nothing here talks to a real gateway.
import { createHmac } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

const BASE = process.env.BASE_URL ?? 'http://localhost:8791';
const OUT = 'docs/screenshots';
const WIDTHS = [320, 360, 390, 412, 768, 1024, 1280, 1440, 1920];
const SCHEMES = ['light', 'dark'];
const heightFor = (w) => (w < 600 ? 844 : w < 1000 ? 1024 : 900);

rmSync(OUT, { recursive: true, force: true });
mkdirSync(`${OUT}/states`, { recursive: true });

const browser = await chromium.launch({
  executablePath: process.env.PW_CHROMIUM || process.env.CHROME_PATH || undefined,
});

// ---------- a small API client for seeding (the seller's session, and anonymous buyers) ----------
let n = 30000000;
const phone = () => `07${String(++n).padStart(8, '0')}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function sellerSession(userId = 'usr_owner', pin = '246810') {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user_id: userId, pin }),
  });
  const body = await r.json();
  if (!r.ok) throw new Error(`login failed: ${JSON.stringify(body)}`);
  const cookie = r.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  return { cookie, csrf: body.data.csrf };
}
async function call(method, path, body, session) {
  const headers = { 'Content-Type': 'application/json' };
  if (session) {
    headers.Cookie = session.cookie;
    if (method !== 'GET') headers['X-CSRF-Token'] = session.csrf;
  }
  const r = await fetch(`${BASE}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
}
const key = () => crypto.randomUUID();

// Runs SQL against the local database the Worker is using (the e2e one).
const d1 = (sql) =>
  execFileSync(
    'npx',
    ['wrangler', 'd1', 'execute', 'DB', '--local', '--persist-to', '.wrangler/e2e', '--command', sql],
    { stdio: 'ignore' },
  );

// Mirrors worker/domain/ids.ts for the local fake SIGNING_SECRET: 80 random bits and a 20-bit HMAC tag, Crockford base32.
const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';
function b32(bytes, chars) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5 && out.length < chars) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  return out.slice(0, chars);
}
function signedLinkId() {
  const secret = 'dev-signing-secret-change-me-0123456789';
  const body = b32(crypto.getRandomValues(new Uint8Array(10)), 16);
  const tag = b32(createHmac('sha256', secret).update(`id:v1:link:${body}`).digest(), 4);
  return body + tag;
}

async function makeLinkApi(s, over) {
  const r = await call(
    'POST',
    '/api/links',
    {
      client_key: key(),
      description: 'Black leather sandals',
      amount_mode: 'fixed',
      unit_amount: 1500,
      use_mode: 'single',
      ...over,
    },
    s,
  );
  if (r.status !== 201) throw new Error(`link: ${JSON.stringify(r.body)}`);
  return r.body.data;
}
async function buyApi(linkId, scenario = 'success', extra = {}) {
  const r = await call('POST', `/api/pub/links/${linkId}/pay`, {
    checkout_key: key(),
    phone: phone(),
    scenario,
    ...extra,
  });
  if (r.status !== 201) throw new Error(`pay: ${JSON.stringify(r.body)}`);
  return r.body.data;
}
async function settle(id, stages = ['paid', 'failed', 'cancelled', 'needs_review', 'timed_out', 'paid_twice']) {
  for (let i = 0; i < 40; i++) {
    const r = await call('GET', `/api/pub/payments/${id}`);
    if (stages.includes(r.body.data.stage)) return r.body.data;
    await sleep(1000);
  }
  throw new Error(`payment ${id} did not settle`);
}

// ---------- page helpers ----------
async function context(width, scheme, extra = {}) {
  return browser.newContext({
    viewport: { width, height: heightFor(width) },
    colorScheme: scheme,
    serviceWorkers: 'block',
    deviceScaleFactor: 1,
    ...extra,
  });
}
async function signIn(page, who = 'Wanjiru', pin = '246810') {
  await page.goto(`${BASE}/`);
  await page.getByRole('radio', { name: new RegExp(who) }).check();
  await page.getByLabel('PIN').fill(pin);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('navigation', { name: 'Main' }).waitFor();
}
async function shot(page, path, opts = {}) {
  // The bottom bar is fixed to the window; in a full-page capture it would float in the middle of the page.
  await page.evaluate(() => {
    const nav = document.querySelector('.nav');
    if (nav) nav.style.position = 'static';
  });
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${OUT}/${path}.png`, fullPage: opts.fullPage ?? true });
}
const state = (page, name, scheme = 'light') => shot(page, `states/${name}-${scheme}`, { fullPage: true });

// ---------- 1. First-use states, before anything exists ----------
{
  const ctx = await context(390, 'light');
  const page = await ctx.newPage();
  await page.goto(`${BASE}/`);
  await page.getByRole('radio', { name: /Wanjiru/ }).waitFor();
  await state(page, 'login');
  await signIn(page);
  await page.goto(`${BASE}/links`);
  await page.getByText('You have not made a link yet.').waitFor();
  await state(page, 'links-empty');
  await page.goto(`${BASE}/payments`);
  await page.getByText('No payments on this day.').waitFor();
  await state(page, 'payments-empty');
  await page.goto(`${BASE}/today`);
  await page.getByRole('heading', { name: 'Collected' }).waitFor();
  await state(page, 'today-empty');
  await page.goto(`${BASE}/links/new`);
  await page.getByRole('button', { name: 'Make the link' }).click();
  await page.getByText('Say what the buyer is paying for.').waitFor();
  await state(page, 'link-new-errors');
  await ctx.close();
}

// ---------- 2. Seed the demo seller's day ----------
const S = await sellerSession();
const linkA = await makeLinkApi(S, {
  description: 'Black leather sandals',
  unit_amount: 1500,
  use_mode: 'single',
  internal_ref: 'Instagram DM',
});
const linkB = await makeLinkApi(S, {
  description: 'Ankara tote bag',
  unit_amount: 800,
  quantity: 2,
  use_mode: 'multi',
});
const linkC = await makeLinkApi(S, {
  description: 'Pay what you like',
  amount_mode: 'open',
  unit_amount: undefined,
  min_amount: 100,
  max_amount: 5000,
  use_mode: 'multi',
});
const linkLong = await makeLinkApi(S, {
  description: 'Set of three handwoven sisal baskets, XL'.slice(0, 40),
  unit_amount: 2400,
  use_mode: 'multi',
});
const urlOf = (l) => `${BASE}/p/${l.id}`;

// The paid payment the matrix reuses (link A is single-use): the buyer opted in so the repeat-buyer table has a row.
const paidPhone = phone();
const payA = await buyApi(linkA.id, 'success', { phone: paidPhone, opt_in: true });
const paidA = await settle(payA.id);
const receipt = (await call('GET', `/api/pub/receipts/${paidA.receipt_id}`)).body.data;

// More outcomes on link B, so Today and Payments are not empty.
const extra = [];
for (const [scenario, opt] of [
  ['success', true],
  ['success', false],
  ['success', false],
  ['cancelled_by_user', false],
  ['insufficient_funds', false],
  ['callback_then_query_disagree', false],
]) {
  extra.push(await buyApi(linkB.id, scenario, { opt_in: opt, phone: opt ? paidPhone : phone() }));
}
for (const p of extra) await settle(p.id);
// A second paid payment from the same opted-in number (needs the first to be settled): a repeat buyer.
const rep = await buyApi(linkC.id, 'success', { amount: 450, opt_in: true, phone: paidPhone });
await settle(rep.id);
const reviewId = extra[5].id;

// A very full list for the "many items" state.
for (let i = 1; i <= 24; i++)
  await makeLinkApi(S, { description: `Order ${i}: kitenge scarf`, unit_amount: 300 + i * 10, use_mode: 'multi' });

// ---------- 3. The matrix: every core flow at every width, light and dark ----------
const urls = {
  login: () => `${BASE}/`,
  pay: () => urlOf(linkC),
  paid: () => urlOf(linkA),
  receipt: () => `${BASE}/r/${paidA.receipt_id}`,
  verify: () => `${BASE}/verify/${encodeURIComponent(receipt.code)}`,
  today: () => `${BASE}/today`,
  links: () => `${BASE}/links`,
  share: () => `${BASE}/links/${linkB.id}`,
  payments: () => `${BASE}/payments`,
};

for (const scheme of SCHEMES) {
  for (const w of WIDTHS) {
    // Anonymous screens: the sign-in, the buyer's form, a paid payment (resumed from storage), the receipt, a verified code.
    for (const name of ['login', 'pay', 'paid', 'receipt', 'verify']) {
      const ctx = await context(w, scheme);
      if (name === 'paid') {
        await ctx.addInitScript(
          ([id, pid]) =>
            localStorage.setItem(
              `pl.pay.${id}`,
              JSON.stringify({ payment_id: pid, checkout_key: 'x', at: Date.now() }),
            ),
          [linkA.id, paidA.id],
        );
      }
      const page = await ctx.newPage();
      await page.goto(urls[name]());
      if (name === 'paid') await page.getByRole('heading', { name: 'Paid', exact: true }).waitFor();
      if (name === 'verify') await page.getByRole('heading', { name: 'Genuine paid link' }).waitFor();
      if (name === 'receipt') await page.locator('.code').waitFor();
      if (name === 'pay') await page.getByLabel('Your M-Pesa number').waitFor();
      if (name === 'login') await page.getByRole('radio', { name: /Wanjiru/ }).waitFor();
      await shot(page, `${name}-${w}-${scheme}`);
      await ctx.close();
    }
    // Seller screens.
    const ctx = await context(w, scheme);
    const page = await ctx.newPage();
    await signIn(page);
    for (const name of ['today', 'links', 'share', 'payments']) {
      await page.goto(urls[name]());
      if (name === 'today') await page.getByRole('heading', { name: 'Collected' }).waitFor();
      if (name === 'links') await page.getByRole('table').waitFor();
      if (name === 'share') await page.getByRole('img', { name: 'QR code for this payment link' }).waitFor();
      if (name === 'payments') await page.getByRole('table').waitFor();
      await shot(page, `${name}-${w}-${scheme}`);
    }
    await ctx.close();
  }
}

// ---------- 4. States at 390 px ----------
const buyerStates = async (scheme) => {
  const ctx = await context(390, scheme);
  const page = await ctx.newPage();
  const s = (name) => state(page, name, scheme);
  const multi = await makeLinkApi(S, { description: 'Ankara tote bag', unit_amount: 800, use_mode: 'multi' });

  await page.goto(urlOf(multi));
  await page.getByLabel('Your M-Pesa number').waitFor();
  await s('pay-form');
  await page.getByRole('button', { name: /^Pay/ }).click();
  await page.getByText('Enter your M-Pesa number.').waitFor();
  await s('pay-form-error');
  await page.getByLabel('Your M-Pesa number').fill(phone());
  await page.getByRole('button', { name: /^Pay/ }).click();
  await page.getByRole('heading', { name: 'Check your phone' }).waitFor();
  await s('waiting');
  await page.getByRole('heading', { name: 'Confirming your payment' }).waitFor({ timeout: 20000 });
  await s('confirming');
  await page.getByRole('heading', { name: 'Paid', exact: true }).waitFor({ timeout: 20000 });
  await s('paid');
  if (scheme === 'dark') {
    await ctx.close();
    return;
  }
  for (const [label, heading, name, timeout] of [
    ['Buyer cancels', 'You cancelled the prompt', 'cancelled', 20000],
    ['Not enough balance', 'The payment did not go through', 'failed', 20000],
    ['No response', 'No response in time', 'timed-out', 30000],
    ['M-Pesa and check disagree', 'We could not confirm this payment', 'needs-review', 20000],
  ]) {
    const l = await makeLinkApi(S, { description: 'Ankara tote bag', unit_amount: 800, use_mode: 'multi' });
    const c2 = await context(390, scheme);
    const p2 = await c2.newPage();
    await p2.goto(urlOf(l));
    await p2.getByLabel('Your M-Pesa number').fill(phone());
    await p2.getByLabel(/Demo outcome/).selectOption({ label });
    await p2.getByRole('button', { name: /^Pay/ }).click();
    await p2.getByRole('heading', { name: heading }).waitFor({ timeout });
    await state(p2, name, scheme);
    await c2.close();
  }
  // The payment service cannot be reached.
  {
    const l = await makeLinkApi(S, { description: 'Ankara tote bag', unit_amount: 800, use_mode: 'multi' });
    const c2 = await context(390, scheme);
    const p2 = await c2.newPage();
    await p2.goto(urlOf(l));
    await p2.getByLabel('Your M-Pesa number').fill(phone());
    await fetch('http://127.0.0.1:8788/__stub/fault?mode=html404', { method: 'POST' });
    await p2.getByRole('button', { name: /^Pay/ }).click();
    await p2.getByRole('heading', { name: 'No answer yet' }).waitFor({ timeout: 15000 });
    await state(p2, 'no-answer', scheme);
    await fetch('http://127.0.0.1:8788/__stub/fault?mode=none', { method: 'POST' });
    await p2.getByRole('button', { name: 'Try now' }).click();
    await p2.getByRole('heading', { name: 'Paid', exact: true }).waitFor({ timeout: 30000 });
    await c2.close();
  }
  // Someone else is paying a single-use link right now, and a link that was already paid.
  {
    const single = await makeLinkApi(S, { description: 'Only one of these', unit_amount: 1500, use_mode: 'single' });
    const first = await buyApi(single.id);
    const c2 = await context(390, scheme);
    const p2 = await c2.newPage();
    await p2.goto(urlOf(single));
    await p2.getByRole('heading', { name: 'Someone is paying this link right now' }).waitFor();
    await state(p2, 'link-claimed', scheme);
    await settle(first.id);
    await p2.reload();
    await p2.getByRole('heading', { name: 'This link has already been paid' }).waitFor();
    await state(p2, 'link-paid', scheme);
    await c2.close();
  }
  // Switched off, on hold, expired, at its limit, not found.
  {
    const off = await makeLinkApi(S, { description: 'Switched off', unit_amount: 500, use_mode: 'multi' });
    await call('POST', `/api/links/${off.id}/disable`, {}, S);
    const limited = await makeLinkApi(S, { description: 'Two only', unit_amount: 500, use_mode: 'multi', max_uses: 2 });
    const l1 = await buyApi(limited.id);
    const l2 = await buyApi(limited.id);
    await settle(l1.id);
    await settle(l2.id);
    const held = await makeLinkApi(S, { description: 'On hold', unit_amount: 500, use_mode: 'multi' });
    // The server's clock decides expiry and a link's terms cannot be edited, so an expired link is written straight
    // into the local database with a correctly signed id; "on hold" is the status a third report would set.
    const expiredId = signedLinkId();
    d1(
      `UPDATE links SET status = 'held' WHERE id = '${held.id}';` +
        `INSERT INTO links (id, seller_id, created_by, description, amount_mode, unit_amount, quantity, use_mode, expires_at, client_key, day, created_at, updated_at)
         VALUES ('${expiredId}', 'seller_demo', 'usr_owner', 'Ran out of time', 'fixed', 500, 1, 'multi', 1000, 'expired-${expiredId}', '2026-01-01', 1000, 1000);`,
    );
    const expired = { id: expiredId };
    for (const [l, name, heading] of [
      [off, 'link-off', 'The seller switched this link off'],
      [limited, 'link-full', 'This link has reached its limit'],
      [held, 'link-held', 'This link is on hold'],
      [expired, 'link-expired', 'This link has expired'],
    ]) {
      const c2 = await context(390, scheme);
      const p2 = await c2.newPage();
      await p2.goto(urlOf(l));
      await p2.getByRole('heading', { name: heading }).waitFor();
      await state(p2, name, scheme);
      await c2.close();
    }
    const c3 = await context(390, scheme);
    const p3 = await c3.newPage();
    await p3.goto(`${BASE}/p/abcdefghjkmnpqrstvwx`);
    await p3.getByRole('heading', { name: 'We could not find this link' }).waitFor();
    await state(p3, 'link-not-found', scheme);
    await p3.goto(`${BASE}/verify/AAAAA-AAAAA`);
    await p3.getByRole('heading', { name: 'No paid link has that code' }).waitFor();
    await state(p3, 'verify-not-found', scheme);
    await c3.close();
  }
  // Offline.
  {
    const c2 = await context(390, scheme);
    const p2 = await c2.newPage();
    await p2.goto(urlOf(linkC));
    await p2.getByLabel('Your M-Pesa number').waitFor();
    await c2.setOffline(true);
    await p2.evaluate(() => window.dispatchEvent(new Event('offline')));
    await p2.getByText('You are offline.').first().waitFor();
    await state(p2, 'offline', scheme);
    await c2.close();
  }
  // Report a link, and the receipt's delete-my-number question.
  {
    const c2 = await context(390, scheme);
    const p2 = await c2.newPage();
    await p2.goto(urlOf(linkC));
    await p2.getByText('Report this link').click();
    await p2.getByRole('radio', { name: 'It looks like a scam' }).check();
    await state(p2, 'report', scheme);
    await p2.goto(`${BASE}/r/${paidA.receipt_id}`);
    await p2.getByRole('button', { name: 'Delete my number' }).click();
    await p2.getByRole('dialog').waitFor();
    await state(p2, 'receipt-forget', scheme);
    await c2.close();
  }
  await ctx.close();
};
await buyerStates('light');
await buyerStates('dark');

// Seller states: the owner's views of things that need a decision, the share screen, a long description and a full list.
{
  const ctx = await context(390, 'light');
  const page = await ctx.newPage();
  await signIn(page);
  await page.goto(`${BASE}/payments/${reviewId}`);
  await page.getByRole('heading', { level: 2, name: 'Decide what to do' }).waitFor();
  await state(page, 'payment-needs-review');
  await page.goto(`${BASE}/links/${linkLong.id}`);
  await page.getByRole('img', { name: 'QR code for this payment link' }).waitFor();
  await state(page, 'link-long-text');
  await page.goto(`${BASE}/links`);
  await page.getByRole('table').waitFor();
  await state(page, 'links-many');
  await page.goto(`${BASE}/payments?day=2026-01-01`);
  await page.getByText('No payments on this day.').waitFor();
  await state(page, 'payments-zero-results');
  await page.goto(`${BASE}/today`);
  await page.getByRole('button', { name: 'Close the day' }).first().click();
  await page.getByRole('dialog').waitFor();
  await state(page, 'close-day-confirm');
  await page.getByRole('dialog').getByRole('button', { name: 'Not yet' }).click();
  await page.getByRole('button', { name: 'Reset demo data' }).click();
  await page.getByRole('dialog').waitFor();
  await state(page, 'reset-demo-confirm');
  await page.getByRole('dialog').getByRole('button', { name: 'Keep the data' }).click();
  await page.getByRole('button', { name: 'Lock' }).click();
  await page.getByRole('heading', { name: 'Locked' }).waitFor();
  await state(page, 'locked');
  await ctx.close();
}

// ---------- 5. Preferences and conditions ----------
{
  // Print: the receipt as it comes off a printer.
  const ctx = await context(800, 'light');
  const page = await ctx.newPage();
  await page.goto(`${BASE}/r/${paidA.receipt_id}`);
  await page.locator('.code').waitFor();
  await page.emulateMedia({ media: 'print' });
  await page.screenshot({ path: `${OUT}/states/receipt-print-light.png`, fullPage: true });
  await ctx.close();
}
{
  // Windows high contrast (forced colors).
  const ctx = await context(390, 'light');
  const page = await ctx.newPage();
  await page.emulateMedia({ forcedColors: 'active' });
  await page.goto(urlOf(linkC));
  await page.getByLabel('Your M-Pesa number').waitFor();
  await state(page, 'pay-forced-colors');
  await ctx.close();
}
{
  // Landscape on a phone.
  const ctx = await browser.newContext({
    viewport: { width: 844, height: 390 },
    serviceWorkers: 'block',
    colorScheme: 'light',
  });
  const page = await ctx.newPage();
  await page.goto(urlOf(linkC));
  await page.getByLabel('Your M-Pesa number').waitFor();
  await state(page, 'pay-landscape');
  await ctx.close();
}
{
  // Text at 200 % (the whole interface grows) on a small phone.
  const ctx = await context(360, 'light', { bypassCSP: true });
  const page = await ctx.newPage();
  await page.goto(urlOf(linkC));
  await page.getByLabel('Your M-Pesa number').waitFor();
  await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  await state(page, 'pay-text-200');
  await ctx.close();
}
{
  // Reduced motion.
  const ctx = await context(390, 'light', { reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  await page.goto(urlOf(linkB));
  await page.getByLabel('Your M-Pesa number').fill(phone());
  await page.getByRole('button', { name: /^Pay/ }).click();
  await page.getByRole('heading', { name: 'Check your phone' }).waitFor();
  await state(page, 'waiting-reduced-motion');
  await ctx.close();
}

await browser.close();

// The sandbox acknowledgement screens come from a second local Worker configured as the sandbox (it never pays).
execFileSync('node', ['scripts/sandbox-ui.mjs'], { stdio: 'inherit' });

// ---------- 6. Manifest of what was written, with sizes ----------
const rows = [];
let biggest = 0;
const walk = (dir) => {
  for (const f of readdirSync(dir).sort()) {
    const p = `${dir}/${f}`;
    if (statSync(p).isDirectory()) walk(p);
    else if (f.endsWith('.png')) {
      const kb = Math.ceil(statSync(p).size / 1024);
      biggest = Math.max(biggest, kb);
      rows.push(`${String(kb).padStart(4)} KB  ${p.replace(`${OUT}/`, '')}`);
    }
  }
};
walk(OUT);
writeFileSync(
  `${OUT}/MANIFEST.txt`,
  `${rows.length} screenshots, largest ${biggest} KB (limit 400 KB)\n${rows.join('\n')}\n`,
);
console.log(`Saved ${rows.length} screenshots to ${OUT}/ (largest ${biggest} KB)`);
