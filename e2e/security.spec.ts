import { expect, test } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { buyerContext, makeLink, payAs, phone, signIn } from './helpers';

mkdirSync('docs/evidence', { recursive: true });

test('security headers, cookie flags and the Content-Security-Policy', async ({ page, request }) => {
  await signIn(page);
  const url = await makeLink(page, { use: 'multi' });
  const lines: string[] = [];
  for (const path of ['/', new URL(url).pathname, '/verify', '/r/0000000000000000000x', '/api/health']) {
    const r = await request.get(path);
    lines.push(`GET ${path}  -> ${r.status()}`);
    for (const h of [
      'content-security-policy',
      'x-content-type-options',
      'x-frame-options',
      'referrer-policy',
      'permissions-policy',
      'strict-transport-security',
      'x-robots-tag',
      'cache-control',
    ]) {
      const v = r.headers()[h];
      if (v) lines.push(`  ${h}: ${v}`);
    }
    lines.push('');
    expect(r.headers()['content-security-policy'], path).toContain("default-src 'none'");
    expect(r.headers()['x-content-type-options'], path).toBe('nosniff');
    if (!path.startsWith('/api')) {
      const csp = r.headers()['content-security-policy']!;
      expect(csp).toContain("script-src 'self'");
      expect(csp).not.toMatch(/unsafe-inline|unsafe-eval|\*/);
      expect(csp).toContain("frame-ancestors 'none'");
      expect(r.headers()['x-frame-options']).toBe('DENY');
      expect(r.headers()['referrer-policy']).toBe('no-referrer');
      expect(r.headers()['permissions-policy']).toContain('camera=()');
      expect(r.headers()['strict-transport-security']).toContain('max-age=');
    }
    if (path.startsWith('/p/') || path.startsWith('/r/')) expect(r.headers()['x-robots-tag']).toContain('noindex');
  }
  const login = await request.post('/api/auth/login', { data: { user_id: 'usr_assistant', pin: '135792' } });
  const cookies = login
    .headersArray()
    .filter((h) => h.name.toLowerCase() === 'set-cookie')
    .map((h) => h.value);
  lines.push('POST /api/auth/login  Set-Cookie (values removed):');
  for (const c of cookies) lines.push(`  ${c.replace(/=[^;]+/, '=<value>')}`);
  const session = cookies.find((c) => c.startsWith('pl_session='))!;
  expect(session).toMatch(/HttpOnly/i);
  // Over plain http (this local run) the Secure flag is dropped on purpose; on https it is always set (test/auth.test.ts).
  expect(session).not.toMatch(/Secure/i);
  expect(session).toMatch(/SameSite=Strict/i);
  writeFileSync('docs/evidence/headers.txt', `${lines.join('\n')}\n`);
});

test('no third-party request, no console error and no CSP violation across the core flow', async ({
  page,
  browser,
}) => {
  const hosts = new Map<string, number>();
  const problems: string[] = [];
  const watch = (p: typeof page) => {
    p.on('request', (r) => {
      const u = new URL(r.url());
      if (u.protocol === 'data:' || u.protocol === 'blob:') return;
      hosts.set(u.host, (hosts.get(u.host) ?? 0) + 1);
    });
    p.on('console', (m) => {
      // Playwright blocks service workers in this suite on purpose (e2e/pwa.spec.ts covers them), and says so.
      if ((m.type() === 'error' || m.type() === 'warning') && !m.text().includes('Service Worker registration blocked'))
        problems.push(`${m.type()}: ${m.text()}`);
    });
    p.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  };
  watch(page);
  await signIn(page);
  const url = await makeLink(page, { use: 'multi', description: 'Hosts test' });
  const bp = await (await buyerContext(browser)).newPage();
  watch(bp);
  await bp.goto(url);
  await payAs(bp, phone());
  await expect(bp.getByRole('heading', { name: 'Paid', exact: true })).toBeVisible({ timeout: 25_000 });
  await bp.getByRole('link', { name: 'Open your receipt' }).click();
  await expect(bp.locator('.code')).toBeVisible();
  await bp.goto('/verify');
  await page.goto('/today');
  await expect(page.getByRole('heading', { name: 'Collected' })).toBeVisible();
  const list = [...hosts].map(([h, n]) => `${h}  ${n} requests`).join('\n');
  writeFileSync(
    'docs/evidence/request-hosts.txt',
    `Hosts contacted by the browser across sign-in, link creation, a buyer payment, the receipt, verification and Today:\n${list}\n`,
  );
  // The only host is the app's own origin. The gateway stub is reached by the Worker, never by the browser.
  expect([...hosts.keys()]).toEqual(['localhost:8791']);
  expect(problems).toEqual([]);
});

test('a buyer can pay using the keyboard alone', async ({ page, browser }) => {
  await signIn(page);
  const url = await makeLink(page, { use: 'multi', description: 'Keyboard test' });
  const bp = await (await buyerContext(browser)).newPage();
  await bp.goto(url);
  await bp.getByLabel('Your M-Pesa number').waitFor();
  const order: string[] = [];
  for (let i = 0; i < 12; i++) {
    await bp.keyboard.press('Tab');
    const label = await bp.evaluate(() => {
      const a = document.activeElement as HTMLElement | null;
      return a ? `${a.tagName.toLowerCase()}#${a.id || a.textContent?.trim().slice(0, 20)}` : 'none';
    });
    order.push(label);
    if (label === 'input#phone') break;
  }
  expect(order[0]).toMatch(/Skip to main content/);
  expect(order.at(-1)).toBe('input#phone');
  // The focus ring is visible on the focused control.
  const outline = await bp.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle);
  expect(outline).not.toBe('none');
  await bp.keyboard.type(phone());
  await bp.keyboard.press('Tab'); // scenario select (demo)
  await bp.keyboard.press('Tab'); // opt-in checkbox
  await bp.keyboard.press('Tab'); // Pay
  await bp.keyboard.press('Enter');
  await expect(bp.getByRole('heading', { name: 'Check your phone' })).toBeVisible();
  // Focus moved to the status heading so a screen reader announces it.
  expect(await bp.evaluate(() => document.activeElement?.id)).toBe('status-h');
  await expect(bp.getByRole('heading', { name: 'Paid', exact: true })).toBeVisible({ timeout: 25_000 });
  writeFileSync(
    'docs/evidence/keyboard-order.txt',
    `Tab order from the top of the buyer page to the number field:\n${order.join('\n')}\n`,
  );
});

test('the seller can sign in and make a link using the keyboard alone', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('radio', { name: /Wanjiru/ }).waitFor();
  await page.keyboard.press('Tab'); // skip link
  await page.keyboard.press('Tab'); // brand
  await page.keyboard.press('Tab'); // first radio (the checked one)
  expect(await page.evaluate(() => (document.activeElement as HTMLInputElement).type)).toBe('radio');
  await page.keyboard.press('ArrowDown'); // arrows move within the group
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement?.id)).toBe('pin');
  await page.keyboard.type('246810');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
});
