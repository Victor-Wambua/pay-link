// Looks at the buyer page of a SANDBOX-configured Worker and checks the acknowledgement gate. It starts a second local
// Worker whose GATEWAY_URL is the sandbox gateway's address (so the page behaves as it would there) with the fake local
// secret key, creates a link, and renders the page. It NEVER ticks the acknowledgement and NEVER lets a payment request
// leave: it asserts that submitting without the tick sends nothing. Run: node scripts/sandbox-ui.mjs
import { spawn, execFileSync } from 'node:child_process';
import { chromium } from '@playwright/test';

const PORT = 8792;
const BASE = `http://localhost:${PORT}`;
const persist = '.wrangler/sbx-ui';
execFileSync('node', ['scripts/ensure-dev-vars.mjs'], { stdio: 'ignore' });
const wr = (args) => execFileSync('npx', ['wrangler', ...args], { stdio: 'ignore' });
wr(['d1', 'migrations', 'apply', 'DB', '--local', '--persist-to', persist]);
wr(['d1', 'execute', 'DB', '--local', '--persist-to', persist, '--file', 'seed/demo.sql']);
const server = spawn(
  'npx',
  [
    'wrangler',
    'dev',
    '--port',
    String(PORT),
    '--persist-to',
    persist,
    '--var',
    'GATEWAY_URL:https://gateway-sbx.victorwambua004.workers.dev',
  ],
  { stdio: 'ignore', detached: true },
);
const stop = () => {
  try {
    process.kill(-server.pid, 'SIGTERM');
  } catch {
    // Already gone.
  }
};
try {
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`${BASE}/api/health`)).ok) break;
    } catch {
      // Not up yet.
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  const login = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user_id: 'usr_owner', pin: '246810' }),
  });
  const csrf = (await login.json()).data.csrf;
  const cookie = login.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  const link = (
    await (
      await fetch(`${BASE}/api/links`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRF-Token': csrf },
        body: JSON.stringify({
          client_key: crypto.randomUUID(),
          description: 'Black leather sandals',
          amount_mode: 'fixed',
          unit_amount: 1500,
          use_mode: 'multi',
        }),
      })
    ).json()
  ).data;

  const browser = await chromium.launch({
    executablePath: process.env.PW_CHROMIUM || process.env.CHROME_PATH || undefined,
  });
  const results = [];
  for (const scheme of ['light', 'dark']) {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      colorScheme: scheme,
      serviceWorkers: 'block',
    });
    const page = await ctx.newPage();
    const payRequests = [];
    page.on('request', (r) => r.url().includes('/pay') && payRequests.push(r.url()));
    await page.goto(`${BASE}/p/${link.id}`);
    await page.getByLabel('Your M-Pesa number').waitFor();
    const banner = await page
      .getByText(/Safaricom sandbox\./)
      .first()
      .isVisible();
    const warning = await page.getByText('This sends a real prompt to the number you enter.').isVisible();
    const standIn = await page.getByText('KES 1 stands in for the KES 1,500 price').isVisible();
    const payLabel = (await page.getByRole('button', { name: /^Pay/ }).innerText()).trim();
    const autocomplete = await page.getByLabel('Your M-Pesa number').getAttribute('autocomplete');
    const ticked = await page.getByLabel(/I understand this sends a real prompt/).isChecked();
    await page.getByLabel('Your M-Pesa number').fill('0700000001');
    await page.getByRole('button', { name: /^Pay/ }).click();
    await page.getByText('Tick the box to continue.').waitFor();
    await page.waitForTimeout(500);
    results.push({
      scheme,
      banner,
      warning,
      standIn,
      payLabel,
      autocomplete,
      ticked,
      requestsSentWithoutTick: payRequests.length,
    });
    await page.screenshot({ path: `docs/screenshots/states/sandbox-ack-required-${scheme}.png`, fullPage: true });
    await ctx.close();
  }
  await browser.close();
  console.log(JSON.stringify(results, null, 2));
  const bad = results.some(
    (r) =>
      !r.banner ||
      !r.warning ||
      !r.standIn ||
      r.ticked ||
      r.requestsSentWithoutTick !== 0 ||
      r.autocomplete !== 'off' ||
      r.payLabel !== 'Pay KES 1',
  );
  if (bad) throw new Error('sandbox gate check failed');
} finally {
  stop();
}
