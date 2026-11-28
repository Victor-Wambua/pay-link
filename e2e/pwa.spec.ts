import { expect, test } from '@playwright/test';
import { makeLink, signIn } from './helpers';

// Service workers are allowed here (the rest of the suite blocks them).
test.use({ serviceWorkers: 'allow' });

test('the app shell works offline after the first load, and says what needs a connection', async ({
  page,
  context,
}) => {
  await signIn(page);
  const url = await makeLink(page, { use: 'multi', description: 'Offline test' });
  const path = new URL(url).pathname;
  await page.goto(path);
  await expect(page.getByLabel('Your M-Pesa number')).toBeVisible();
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  // Reload once so the worker controls the page, then cut the connection.
  await page.reload();
  expect(await page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible(); // the shell opened without a network
  await expect(page.getByText('You are offline.').first()).toBeVisible();
  await context.setOffline(false);
  await page.goto('/verify');
  await expect(page.getByRole('heading', { name: 'Check a receipt' })).toBeVisible();
  // The worker never caches API answers: no /api/ entry is ever in the cache.
  const cached = await page.evaluate(async () => {
    const out: string[] = [];
    for (const k of await caches.keys())
      for (const r of await (await caches.open(k)).keys()) out.push(new URL(r.url).pathname);
    return out;
  });
  expect(cached.some((p) => p.startsWith('/api/'))).toBe(false);
  expect(cached).toContain('/');
});

test('the web app manifest installs as a standalone app with icons', async ({ request }) => {
  const m = await (await request.get('/manifest.webmanifest')).json();
  expect(m).toMatchObject({ name: 'Pay Link', display: 'standalone', start_url: '/', scope: '/' });
  expect(m.icons.some((i: { purpose: string }) => i.purpose === 'maskable')).toBe(true);
  for (const i of m.icons) expect((await request.get(i.src)).status()).toBe(200);
});
