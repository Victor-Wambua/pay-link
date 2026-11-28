import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { seed } from './seed';
import { signIn } from './helpers';

// Automated WCAG 2.2 AA checks (axe) on every view at 320 and 1440 px, light and dark. Zero serious or critical
// violations are allowed; anything minor is written down in docs/evidence/axe.json. Screen readers are not run here.
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

type Seeded = Awaited<ReturnType<typeof seed>>;
let data: Seeded;
const results: { view: string; width: number; scheme: string; serious: number; minor: string[] }[] = [];

test.beforeAll(async () => {
  data = await seed();
});
test.afterAll(() => {
  mkdirSync('docs/evidence', { recursive: true });
  writeFileSync(
    'docs/evidence/axe.json',
    `${JSON.stringify({ tags: TAGS, runs: results.length, results }, null, 2)}\n`,
  );
});

async function audit(page: Page, view: string, width: number, scheme: string) {
  const r = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const serious = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  results.push({
    view,
    width,
    scheme,
    serious: serious.length,
    minor: r.violations.filter((v) => !serious.includes(v)).map((v) => `${v.id}: ${v.help}`),
  });
  expect(
    serious.map((v) => `${v.id} (${v.nodes.map((n) => n.target.join(' ')).join('; ')})`),
    `${view} ${width} ${scheme}`,
  ).toEqual([]);
}

for (const scheme of ['light', 'dark'] as const) {
  for (const width of [320, 1440]) {
    test(`axe: every view at ${width}px, ${scheme}`, async ({ browser }) => {
      test.setTimeout(240_000);
      const ctx = await browser.newContext({
        viewport: { width, height: width < 600 ? 800 : 900 },
        colorScheme: scheme,
        serviceWorkers: 'block',
      });
      const page = await ctx.newPage();
      const visit = async (view: string, path: string, ready: () => Promise<unknown>) => {
        await page.goto(path);
        await ready();
        await audit(page, view, width, scheme);
      };

      // Buyer and public views.
      await visit('login', '/', () => page.getByRole('radio', { name: /Wanjiru/ }).waitFor());
      await visit('pay-form-fixed', `/p/${data.fixed.id}`, () => page.getByLabel('Your M-Pesa number').waitFor());
      await visit('pay-form-open', `/p/${data.open.id}`, () => page.getByLabel(/Amount to pay/).waitFor());
      await page.getByRole('button', { name: /^Pay/ }).click();
      await page.getByText('Enter an amount.').waitFor();
      await audit(page, 'pay-form-errors', width, scheme);
      await visit('link-claimed-or-paid', `/p/${data.single.id}`, () =>
        page.getByRole('heading', { level: 2 }).first().waitFor(),
      );
      await page.goto('/p/abcdefghjkmnpqrstvwx');
      await page.getByRole('heading', { name: 'We could not find this link' }).waitFor();
      await audit(page, 'link-not-found', width, scheme);
      await visit('receipt', `/r/${data.receipt.id}`, () => page.locator('.code').waitFor());
      await visit('verify-genuine', `/verify/${encodeURIComponent(data.receipt.code)}`, () =>
        page.getByRole('heading', { name: 'Genuine paid link' }).waitFor(),
      );
      await visit('verify-not-found', '/verify/AAAAA-AAAAA', () =>
        page.getByRole('heading', { name: 'No paid link has that code' }).waitFor(),
      );

      // A live payment: waiting, then confirming, then paid.
      await page.goto(`/p/${data.open.id}`);
      await page.getByLabel(/Amount to pay/).fill('300');
      await page.getByLabel('Your M-Pesa number').fill(`0733${String(Date.now()).slice(-6)}`);
      await page.getByRole('button', { name: /^Pay/ }).click();
      await page.getByRole('heading', { name: 'Check your phone' }).waitFor();
      await audit(page, 'status-waiting', width, scheme);
      await page.getByRole('heading', { name: 'Confirming your payment' }).waitFor({ timeout: 20_000 });
      await audit(page, 'status-confirming', width, scheme);
      await page.getByRole('heading', { name: 'Paid', exact: true }).waitFor({ timeout: 25_000 });
      await audit(page, 'status-paid', width, scheme);

      // Seller views.
      await signIn(page);
      await visit('today', '/today', () => page.getByRole('heading', { name: 'Collected' }).waitFor());
      await visit('links', '/links', () => page.getByRole('table').waitFor());
      await visit('link-new', '/links/new', () => page.getByLabel('What is it for').waitFor());
      await page.getByRole('button', { name: 'Make the link' }).click();
      await page.getByText('Say what the buyer is paying for.').waitFor();
      await audit(page, 'link-new-errors', width, scheme);
      await visit('share', `/links/${data.fixed.id}`, () =>
        page.getByRole('img', { name: 'QR code for this payment link' }).waitFor(),
      );
      await visit('payments', '/payments', () => page.getByRole('table').waitFor());
      await visit('payment-detail', `/payments/${data.review.id}`, () =>
        page.getByRole('heading', { level: 2, name: 'Decide what to do' }).waitFor(),
      );
      await page.goto('/today');
      await page.getByRole('button', { name: 'Close the day' }).first().click();
      await page.getByRole('dialog').waitFor();
      await audit(page, 'dialog-close-day', width, scheme);
      await page.getByRole('dialog').getByRole('button', { name: 'Not yet' }).click();
      await page.getByRole('button', { name: 'Lock' }).click();
      await page.getByRole('heading', { name: 'Locked' }).waitFor();
      await audit(page, 'locked', width, scheme);
      await ctx.close();
    });
  }
}
