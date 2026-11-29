import { expect, test } from '@playwright/test';
import { buyerContext, makeLink, payAs, phone, signIn } from './helpers';

test('the owner can reset the demo from Today, with a confirm step', async ({ page, browser }) => {
  await signIn(page);
  const url = await makeLink(page, { description: 'Reset me', use: 'multi', amount: '320' });
  const bp = await (await buyerContext(browser)).newPage();
  await bp.goto(url);
  await payAs(bp, phone());
  await expect(bp.getByRole('heading', { name: 'Paid', exact: true })).toBeVisible({ timeout: 25_000 });

  await page.getByRole('link', { name: 'Today' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Demo data' })).toBeVisible();
  await page.getByRole('button', { name: 'Reset demo data' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('It cannot be undone');
  await page.screenshot({ path: 'docs/screenshots/states/reset-demo-confirm-light.png', fullPage: true });

  // Escape closes the dialog and nothing happens.
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.getByText('The demo is back to its starting data')).toHaveCount(0);

  await page.getByRole('button', { name: 'Reset demo data' }).click();
  await dialog.getByRole('button', { name: 'Yes, reset the demo' }).click();
  await expect(page.getByText('The demo is back to its starting data').first()).toBeVisible();
  await expect(page.locator('.ledger')).toContainText('0');

  // What visitors made is gone; the three sample links are back, and the old buyer page no longer exists.
  await page.getByRole('link', { name: 'Links' }).click();
  await expect(page.getByRole('table').getByText('Black leather sandals')).toBeVisible();
  await expect(page.getByRole('table').getByText('Ankara tote bag')).toBeVisible();
  await expect(page.getByRole('table').getByText('Reset me')).toHaveCount(0);
  await bp.reload();
  await expect(bp.getByRole('heading', { name: 'We could not find this link' })).toBeVisible();
});

test('an assistant has no reset control', async ({ page }) => {
  await signIn(page, 'Kamau');
  await page.goto('/today');
  await expect(page.getByRole('heading', { level: 1, name: 'Links' })).toBeVisible(); // sent away from Today
  await expect(page.getByRole('button', { name: 'Reset demo data' })).toHaveCount(0);
});
