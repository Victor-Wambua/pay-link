import { expect, test } from '@playwright/test';
import { buyerContext, fault, makeLink, payAs, phone, signIn, stats } from './helpers';

test.describe('the core flows, in a real browser', () => {
  test('a seller makes a link, a buyer pays it, and the receipt verifies', async ({ page, browser }) => {
    await signIn(page);
    const url = await makeLink(page);

    // The share screen: a QR code, the link, a copy button and a WhatsApp link with the message typed in.
    await expect(page.getByRole('img', { name: 'QR code for this payment link' })).toBeVisible();
    const wa = await page.getByRole('link', { name: 'Share on WhatsApp' }).getAttribute('href');
    expect(wa).toMatch(/^https:\/\/wa\.me\/\?text=/);
    expect(decodeURIComponent(wa!)).toContain(url);
    expect(decodeURIComponent(wa!)).toContain('KES 1,500');

    const buyer = await buyerContext(browser);
    const bp = await buyer.newPage();
    await bp.goto(url);
    await expect(bp.getByText('Zuri Leather (demo)')).toBeVisible();
    await expect(bp.getByText('Unverified seller.')).toBeVisible();
    await expect(bp.getByRole('heading', { level: 1, name: 'Black leather sandals' })).toBeVisible();
    await expect(bp.locator('.tag-price')).toContainText('1,500');
    await payAs(bp, phone());

    await expect(bp.getByRole('heading', { name: 'Check your phone' })).toBeVisible();
    // "Confirming" comes before "Paid", and "Paid" never appears early.
    await expect(bp.getByRole('heading', { name: 'Confirming your payment' })).toBeVisible({ timeout: 15_000 });
    await expect(bp.getByRole('heading', { name: 'Paid', exact: true })).toHaveCount(0);
    await expect(bp.getByRole('heading', { name: 'Paid', exact: true })).toBeVisible({ timeout: 20_000 });

    await bp.getByRole('link', { name: 'Open your receipt' }).click();
    await expect(bp.getByRole('heading', { level: 1, name: 'Receipt' })).toBeVisible();
    const code = (await bp.locator('.code').innerText()).trim();
    expect(code).toMatch(/^[0-9A-Z]{5}-[0-9A-Z]{5}$/);

    // The seller checks the code on the verify page, and sees no buyer number.
    await page.getByRole('link', { name: 'Check a receipt' }).click();
    await page.getByLabel('Verify code').fill(code.toLowerCase());
    await page.getByRole('button', { name: 'Check the code' }).click();
    await expect(page.getByRole('heading', { name: 'Genuine paid link' })).toBeVisible();
    await expect(page.getByText('Black leather sandals')).toBeVisible();
    await expect(page.locator('main')).not.toContainText('07**');

    await page.getByLabel('Verify code').fill('AAAAA-AAAAA');
    await page.getByRole('button', { name: 'Check the code' }).click();
    await expect(page.getByRole('heading', { name: 'No paid link has that code' })).toBeVisible();
    await buyer.close();
  });

  test('a single-use link cannot be paid twice, even by two buyers at once', async ({ page, browser }) => {
    await signIn(page);
    const url = await makeLink(page, { description: 'Only one of these' });
    const a = await (await buyerContext(browser)).newPage();
    const b = await (await buyerContext(browser)).newPage();
    await a.goto(url);
    await b.goto(url);
    await a.getByLabel('Your M-Pesa number').fill(phone());
    await b.getByLabel('Your M-Pesa number').fill(phone());
    await Promise.all([
      a.getByRole('button', { name: /^Pay/ }).click(),
      b.getByRole('button', { name: /^Pay/ }).click(),
    ]);
    const waiting = (p: typeof a) => p.getByRole('heading', { name: 'Check your phone' });
    const refused = (p: typeof a) => p.getByRole('heading', { name: 'Someone is paying this link right now' });
    // Each buyer sees exactly one of the two outcomes: the prompt, or "someone else is paying".
    await expect(waiting(a).or(refused(a))).toBeVisible();
    await expect(waiting(b).or(refused(b))).toBeVisible();
    const aWon = (await waiting(a).count()) === 1;
    const bWon = (await waiting(b).count()) === 1;
    expect(Number(aWon) + Number(bWon)).toBe(1);
    const winner = aWon ? a : b;
    const loser = aWon ? b : a;
    await expect(refused(loser)).toBeVisible();
    await expect(winner.getByRole('heading', { name: 'Paid', exact: true })).toBeVisible({ timeout: 25_000 });
    // After it is paid, a third buyer is told so.
    const c = await (await buyerContext(browser)).newPage();
    await c.goto(url);
    await expect(c.getByRole('heading', { name: 'This link has already been paid' })).toBeVisible();
    await expect(c.getByLabel('Your M-Pesa number')).toHaveCount(0);
  });

  test('a reload in the middle of a payment shows the same payment and sends no second prompt', async ({
    browser,
    page,
  }) => {
    await signIn(page);
    const url = await makeLink(page, { description: 'Reload test', use: 'multi' });
    const before = (await stats()).pushes;
    const bp = await (await buyerContext(browser)).newPage();
    await bp.goto(url);
    await payAs(bp, phone());
    await expect(bp.getByRole('heading', { name: 'Check your phone' })).toBeVisible();
    await bp.reload();
    await expect(bp.getByRole('heading', { name: /Check your phone|Confirming your payment|^Paid$/ })).toBeVisible();
    await expect(bp.getByLabel('Your M-Pesa number')).toHaveCount(0);
    expect((await stats()).pushes - before).toBe(1);
    await expect(bp.getByRole('heading', { name: 'Paid', exact: true })).toBeVisible({ timeout: 25_000 });
  });

  test('the buyer who cancels can try again; a failure never says paid', async ({ page, browser }) => {
    await signIn(page);
    const url = await makeLink(page, { description: 'Cancel test' });
    const bp = await (await buyerContext(browser)).newPage();
    await bp.goto(url);
    await payAs(bp, phone(), { scenario: 'Buyer cancels' });
    await expect(bp.getByRole('heading', { name: 'You cancelled the prompt' })).toBeVisible({ timeout: 15_000 });
    await expect(bp.getByText('You have not been charged')).toBeVisible();
    await bp.getByRole('button', { name: 'Try again' }).click();
    await expect(bp.getByLabel('Your M-Pesa number')).toBeVisible();
    await expect(bp.getByLabel('Your M-Pesa number')).not.toHaveValue('');
    await bp.getByRole('button', { name: /^Pay/ }).click();
    await expect(bp.getByRole('heading', { name: 'Paid', exact: true })).toBeVisible({ timeout: 25_000 });
  });

  test('when the payment service cannot be reached the buyer is told, nothing is lost, and it recovers', async ({
    page,
    browser,
  }) => {
    await signIn(page);
    const url = await makeLink(page, { description: 'Outage test', use: 'multi' });
    const bp = await (await buyerContext(browser)).newPage();
    await bp.goto(url);
    await fault('html404');
    try {
      await payAs(bp, phone());
      await expect(bp.getByRole('heading', { name: 'No answer yet' })).toBeVisible({ timeout: 10_000 });
      await expect(bp.getByText('you have not been charged')).toBeVisible();
    } finally {
      await fault('none');
    }
    await bp.getByRole('button', { name: 'Try now' }).click();
    await expect(bp.getByRole('heading', { name: /Check your phone|Confirming your payment/ })).toBeVisible({
      timeout: 15_000,
    });
    await expect(bp.getByRole('heading', { name: 'Paid', exact: true })).toBeVisible({ timeout: 25_000 });
  });

  test('a payment that needs review is never shown as paid, and the owner can decide it', async ({ page, browser }) => {
    await signIn(page);
    const url = await makeLink(page, { description: 'Review test', use: 'multi' });
    const bp = await (await buyerContext(browser)).newPage();
    await bp.goto(url);
    await payAs(bp, phone(), { scenario: 'M-Pesa and check disagree' });
    await expect(bp.getByRole('heading', { name: 'We could not confirm this payment' })).toBeVisible({
      timeout: 15_000,
    });
    await expect(bp.getByText('Do not pay again.')).toBeVisible();
    const ref = (await bp.locator('.ref').innerText()).trim();
    expect(ref).toMatch(/^PL[0-9A-Z]{10}$/);

    await page.getByRole('link', { name: 'Today' }).click();
    const item = page.locator('.notice-warn', { hasText: 'Review test' });
    await expect(item).toContainText('could not confirm');
    await item.getByRole('link').first().click();
    await expect(page.getByText(ref)).toBeVisible();
    await page.getByRole('radio', { name: /Not received/ }).check();
    await page.getByLabel('Note').fill('Nothing in my M-Pesa messages');
    await page.getByRole('button', { name: 'Save decision' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Save decision' }).click();
    await expect(page.getByText('Not received: Nothing in my M-Pesa messages')).toBeVisible();
  });

  test('the owner sees the day, and can close it', async ({ page, browser }) => {
    await signIn(page);
    const url = await makeLink(page, { description: 'Day test', use: 'multi', amount: '250' });
    const bp = await (await buyerContext(browser)).newPage();
    await bp.goto(url);
    await payAs(bp, phone());
    await expect(bp.getByRole('heading', { name: 'Paid', exact: true })).toBeVisible({ timeout: 25_000 });
    await page.getByRole('link', { name: 'Today' }).click();
    await expect(page.getByRole('heading', { level: 2, name: 'Collected' })).toBeVisible();
    await expect(page.locator('.ledger')).toContainText('KES');
    // All browsers share one demo database in a run, so another project may already have closed today.
    const closed = page.getByText(/Closed by Wanjiru/);
    if ((await closed.count()) === 0) {
      await page.getByRole('button', { name: 'Close the day' }).first().click();
      await page.getByRole('dialog').getByRole('button', { name: 'Yes, close the day' }).click();
    }
    await expect(closed).toBeVisible();
  });

  test('an assistant sees links and payments but not the owner’s figures', async ({ page }) => {
    await signIn(page, 'Kamau');
    await expect(page.getByRole('link', { name: 'Today' })).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1, name: 'Links' })).toBeVisible();
    await page.goto('/today');
    await expect(page.getByRole('heading', { level: 1, name: 'Links' })).toBeVisible();
  });
});
