// Lab measurements on the mobile profile: 4x CPU slowdown and Slow 4G (1.6 Mbit/s, 150 ms), against the local Worker.
// Reports first-load bytes, LCP, CLS, an INP proxy (the slowest tap-to-next-paint while paying) and the offline reload.
// These are lab numbers on this machine, not field data. Run: npm run measure
import { gzipSync } from 'node:zlib';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

const BASE = 'http://localhost:8791';
const browser = await chromium.launch({
  executablePath: process.env.PW_CHROMIUM || process.env.CHROME_PATH || undefined,
});

async function sellerLink() {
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
  const r = await fetch(`${BASE}/api/links`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRF-Token': csrf },
    body: JSON.stringify({
      client_key: crypto.randomUUID(),
      description: 'Black leather sandals',
      amount_mode: 'fixed',
      unit_amount: 1500,
      use_mode: 'multi',
    }),
  });
  return (await r.json()).data.id;
}

const id = await sellerLink();
const out = { profile: 'mobile: 390x844, 4x CPU, Slow 4G (1.6 Mbit/s down, 750 kbit/s up, 150 ms)', pages: {} };

async function profile(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 150,
    downloadThroughput: (1.6 * 1024 * 1024) / 8,
    uploadThroughput: (750 * 1024) / 8,
  });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  return cdp;
}

for (const [name, path] of [
  ['buyer page /p/<id>', `/p/${id}`],
  ['verify page /verify', '/verify'],
  ['sign-in /', '/'],
]) {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    serviceWorkers: 'block',
    deviceScaleFactor: 2,
  });
  const page = await ctx.newPage();
  const cdp = await profile(page);
  let bytes = 0;
  const reqs = [];
  cdp.on('Network.loadingFinished', (e) => (bytes += e.encodedDataLength));
  page.on('requestfinished', (r) => reqs.push(new URL(r.url()).pathname));
  await page.addInitScript(() => {
    window.__vitals = { lcp: 0, cls: 0, events: [] };
    new PerformanceObserver((l) => l.getEntries().forEach((e) => (window.__vitals.lcp = e.startTime))).observe({
      type: 'largest-contentful-paint',
      buffered: true,
    });
    new PerformanceObserver((l) =>
      l.getEntries().forEach((e) => !e.hadRecentInput && (window.__vitals.cls += e.value)),
    ).observe({ type: 'layout-shift', buffered: true });
    new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__vitals.events.push(e.duration))).observe({
      type: 'event',
      durationThreshold: 16,
      buffered: true,
    });
  });
  const t0 = Date.now();
  await page.goto(`${BASE}${path}`, { waitUntil: 'networkidle' });
  const ready = Date.now() - t0;
  await page.waitForTimeout(500);
  const v = await page.evaluate(() => window.__vitals);
  out.pages[name] = {
    lcp_ms: Math.round(v.lcp),
    cls: Number(v.cls.toFixed(4)),
    transfer_kb_uncompressed_local: Number((bytes / 1024).toFixed(1)),
    requests: reqs.length,
    networkidle_ms: ready,
  };
  if (name.startsWith('buyer')) {
    // INP proxy: type a number and tap Pay with the CPU slowed; the slowest interaction is reported.
    await page.getByLabel('Your M-Pesa number').fill('0733123456');
    await page.getByLabel(/Demo outcome/).selectOption({ label: 'Success' });
    await page.getByRole('button', { name: /^Pay/ }).click();
    await page
      .getByRole('heading', { name: /Check your phone|Sending the request|Confirming/ })
      .waitFor({ timeout: 30000 });
    await page.waitForTimeout(800);
    const ev = await page.evaluate(() => window.__vitals.events);
    out.pages[name].inp_proxy_ms = ev.length ? Math.round(Math.max(...ev)) : 0;
    out.pages[name].interactions_measured = ev.length;
  }
  await ctx.close();
}

// Offline: load once with the service worker, cut the network, reload.
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'allow' });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/p/${id}`);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await ctx.setOffline(true);
  const t0 = Date.now();
  await page.reload();
  await page.getByRole('heading', { level: 1 }).waitFor();
  out.offline_reload = {
    shell_visible_ms: Date.now() - t0,
    offline_notice: await page.getByText('You are offline.').first().isVisible(),
  };
  await ctx.close();
}

// Build sizes (gzipped, as a CDN would send them).
const dir = 'dist/web/assets';
const sizes = {};
for (const f of readdirSync(dir)) sizes[f] = gzipSync(readFileSync(`${dir}/${f}`)).length;
const html = gzipSync(readFileSync('dist/web/index.html')).length;
const js = Object.entries(sizes)
  .filter(([f]) => f.endsWith('.js'))
  .reduce((a, [, n]) => a + n, 0);
const cssBytes = Object.entries(sizes)
  .filter(([f]) => f.endsWith('.css'))
  .reduce((a, [, n]) => a + n, 0);
out.build_gzip_bytes = { shell_js: js, css: cssBytes, html, first_load_total_estimate: js + cssBytes + html };
writeFileSync('docs/evidence/perf.json', `${JSON.stringify(out, null, 2)}\n`);
console.log(JSON.stringify(out, null, 2));
await browser.close();
