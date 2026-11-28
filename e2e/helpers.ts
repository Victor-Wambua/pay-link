import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';

export const STUB = 'http://127.0.0.1:8788';

export async function stats(): Promise<{ pushes: number; payments: number }> {
  const r = await fetch(`${STUB}/__stub/stats`);
  return ((await r.json()) as { data: { pushes: number; payments: number } }).data;
}

export async function fault(mode: 'none' | 'html404' | 'http503' | 'drop'): Promise<void> {
  await fetch(`${STUB}/__stub/fault?mode=${mode}`, { method: 'POST' });
}

/** A fresh synthetic number each time: the per-number limit would otherwise stop a long run. */
let n = 20000000;
export const phone = () => `07${String(++n).padStart(8, '0')}`;

export async function signIn(page: Page, who: 'Wanjiru' | 'Kamau' = 'Wanjiru') {
  await page.goto('/');
  await page.getByRole('radio', { name: new RegExp(who) }).check();
  await page.getByLabel('PIN').fill(who === 'Wanjiru' ? '246810' : '135792');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
}

export interface NewLink {
  description?: string;
  amount?: string;
  use?: 'single' | 'multi';
  open?: { min: string; max: string };
  quantity?: string;
  expiry?: string;
}

/** Makes a link through the form and returns its public URL. */
export async function makeLink(page: Page, o: NewLink = {}): Promise<string> {
  await page.goto('/links/new');
  await page.getByLabel('What is it for').fill(o.description ?? 'Black leather sandals');
  if (o.open) {
    await page.getByRole('radio', { name: 'The buyer chooses' }).check();
    await page.getByLabel('Lowest amount (KES)').fill(o.open.min);
    await page.getByLabel('Highest amount (KES)').fill(o.open.max);
  } else {
    await page.getByLabel('Amount (KES)').fill(o.amount ?? '1500');
    if (o.quantity) await page.getByLabel(/Quantity/).fill(o.quantity);
  }
  await page.getByRole('radio', { name: new RegExp(o.use === 'multi' ? 'Many times' : 'Once') }).check();
  if (o.expiry) await page.getByLabel('Expires').selectOption(o.expiry);
  await page.getByRole('button', { name: 'Make the link' }).click();
  await expect(page.getByRole('heading', { level: 1, name: o.description ?? 'Black leather sandals' })).toBeVisible();
  const url = (await page.locator('.urlbox').innerText()).trim();
  expect(url).toMatch(/\/p\/[0-9a-z]{20}$/);
  return url;
}

export async function buyerContext(
  browser: Browser,
  opts: { width?: number; height?: number } = {},
): Promise<BrowserContext> {
  return browser.newContext({
    viewport: { width: opts.width ?? 390, height: opts.height ?? 844 },
    serviceWorkers: 'block',
  });
}

export async function payAs(page: Page, number: string, opts: { scenario?: string; amount?: string } = {}) {
  if (opts.amount) await page.getByLabel(/Amount to pay/).fill(opts.amount);
  await page.getByLabel('Your M-Pesa number').fill(number);
  if (opts.scenario) await page.getByLabel(/Demo outcome/).selectOption({ label: opts.scenario });
  await page.getByRole('button', { name: /^Pay/ }).click();
}
