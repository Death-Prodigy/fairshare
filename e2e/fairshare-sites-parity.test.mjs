import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { identity, sitesRuntime } from '../tests/support/sites-runtime.mjs';

function visible(locator) {
  return locator.waitFor({ state: 'visible', timeout: 15_000 });
}

async function disclose(page, name) {
  const summary = page.locator('summary:visible').and(page.getByText(name, { exact: true }));
  if (await summary.evaluate(element => !element.parentElement.open)) await summary.click();
}

async function fits(page) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    'Fairshare fits viewport ' + page.viewportSize().width);
}

test('phone and desktop clients join, correct OCR, share a private receipt and reverse a partial repayment', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'fairshare-sites-browser-'));
  const site = await sitesRuntime(directory, { browser: true });
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.FAIRSHARE_CHROMIUM, args: ['--ignore-certificate-errors'] });
    async function account(name, width, invite = '/') {
      const context = await browser.newContext({ baseURL: site.origin, viewport: { width, height: 900 }, ignoreHTTPSErrors: true });
      await context.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.origin !== site.origin) return route.abort();
        if (url.pathname !== '/api/auth/google') return route.continue();
        const authorization = await route.fetch({ maxRedirects: 0 });
        assert.equal(authorization.status(), 302);
        const callback = site.googleCallback(authorization.headers().location, identity(name));
        return route.fulfill({
          response: authorization,
          headers: { ...authorization.headers(), location: callback.href }
        });
      });
      const page = await context.newPage();
      await page.goto(new URL(invite, site.origin).href);
      await visible(page.getByRole('heading', { name: 'Sign in to Fairshare' }));
      await fits(page);
      assert.equal(await page.getByLabel('Password').count(), 0);
      await page.getByRole('link', { name: 'Continue with Google' }).click();
      await visible(page.getByRole('heading', { name: 'Finish your profile' }));
      assert.equal(await page.getByLabel('Display name').inputValue(), name);
      assert.equal(await page.getByLabel('Phone number').getAttribute('required'), null);
      await page.getByLabel('UPI ID').fill(name.toLowerCase() + '@fictional');
      if (name === 'Avery') await page.getByLabel('Phone number').fill('+12025550101');
      await page.getByRole('button', { name: 'Save profile' }).click();
      if (invite === '/') {
        await visible(page.getByRole('heading', { name: 'Your groups' }));
      } else {
        await visible(page.getByRole('heading', { name: 'Group invitation' }));
        await page.getByRole('button', { name: 'Join group' }).click();
      }
      await fits(page);
      return page;
    }

    const owner = await account('Avery', 390);
    await owner.getByLabel('Group name').fill('Sites trip');
    await owner.getByRole('button', { name: 'Create group' }).click();
    await visible(owner.getByRole('heading', { name: 'Sites trip', exact: true }));
    const group = new URL(owner.url()).pathname;
    const path = '/api' + group;
    await owner.getByRole('link', { name: 'Group settings' }).click();
    await owner.getByRole('button', { name: 'Create invite link' }).click();
    await visible(owner.getByLabel('Invite link'));
    const invite = await owner.getByLabel('Invite link').inputValue();
    const friend = await account('Blair', 390, invite);
    const third = await account('Casey', 1280, invite);
    const outsider = await account('Outsider', 1280);
    await visible(friend.getByRole('heading', { name: 'Sites trip', exact: true }));
    await visible(third.getByRole('heading', { name: 'Sites trip', exact: true }));
    await owner.goto(site.origin + group);

    const receiptImage = 'tests/fixtures/market-receipt.png';
    await owner.getByRole('button', { name: 'Add expense', exact: true }).click();
    await disclose(owner, 'More options');
    await disclose(owner, 'Receipt');
    await owner.getByLabel('Receipt image').setInputFiles({
      name: 'invalid.png', mimeType: 'image/png', buffer: Buffer.from('Invalid image')
    });
    await owner.getByRole('button', { name: 'Scan receipt' }).click();
    await visible(owner.getByText('Choose a PNG or JPEG receipt.'));
    await owner.getByLabel('Receipt image').setInputFiles(receiptImage);
    await owner.getByRole('button', { name: 'Scan receipt' }).click();
    await visible(owner.getByText('Review the scanned fields before saving.'));
    assert.equal(await owner.getByLabel('Total amount').inputValue(), '12.50');
    await owner.getByLabel('Expense name').fill('Corrected market lunch');
    const items = owner.getByRole('group', { name: 'Item', exact: true });
    assert.equal(await items.count(), 2);
    await items.first().getByLabel('Item name').fill('Sourdough');
    for (const item of await items.all()) await item.getByLabel('Blair', { exact: true }).check();
    await fits(owner);
    await owner.getByRole('button', { name: 'Save expense' }).click();
    await visible(owner.getByText('Corrected market lunch', { exact: true }));

    const ledger = async page => {
      const response = await page.request.get(path);
      assert.equal(response.status(), 200);
      return response.json();
    };
    const bucket = await site.getBucket();
    assert.equal((await bucket.list()).objects.length, 1);
    const before = await ledger(owner);
    assert.equal(before.spending, 1250);
    assert.equal(before.expenses[0].items[0].title, 'Sourdough');
    assert.equal(before.suggestions[0].amount, 1250);
    assert.deepEqual((await ledger(friend)).balances, before.balances);
    assert.deepEqual((await ledger(third)).expenses, before.expenses);
    const artifact = path + '/receipts/' + before.expenses[0].receiptId;
    assert.deepEqual(await (await third.request.get(artifact)).body(), await readFile(receiptImage));
    assert.equal((await outsider.request.get(path)).status(), 403);
    assert.equal((await outsider.request.get(artifact)).status(), 403);
    assert.equal((await site.dispatch(artifact)).status, 401);
    const oversized = Buffer.alloc(5_000_001);
    (await readFile(receiptImage)).copy(oversized);
    const refused = await owner.request.post(path + '/receipts', {
      headers: { origin: site.origin }, data: { mime: 'image/png', image: oversized.toString('base64') }
    });
    assert.equal(refused.status(), 413);
    assert.equal((await bucket.list()).objects.length, 1);

    await friend.reload();
    await friend.getByRole('link', { name: 'Settle up', exact: true }).click();
    await friend.getByRole('button', { name: 'Record repayment', exact: true }).click();
    await disclose(friend, 'Change details');
    await friend.getByLabel('Paid by', { exact: true }).selectOption({ label: 'Blair' });
    await friend.getByLabel('Paid to', { exact: true }).selectOption({ label: 'Avery' });
    await friend.getByLabel('Repayment amount').fill('4');
    await fits(friend);
    await friend.getByRole('button', { name: 'Save repayment' }).click();
    await visible(friend.getByRole('list', { name: 'Suggested repayments' }).getByText('Blair pays Avery ₹8.50'));
    const paid = await ledger(owner);
    assert.equal(paid.spending, before.spending);
    assert.equal(paid.repayments[0].amount, 400);
    const report = await (await third.request.get(path + '/report')).json();
    assert.equal(report.spending.group, 1250);
    assert.equal(report.repaid, 400);
    assert.equal(report.outstanding, 850);
    await third.goto(site.origin + group + '/reports');
    await disclose(third, 'Breakdowns');
    await visible(third.getByText('Corrected market lunch', { exact: true }));
    await fits(third);
    await friend.getByRole('button', { name: 'Delete repayment' }).click();
    await friend.getByRole('button', { name: 'Confirm deletion' }).click();
    await visible(friend.getByRole('list', { name: 'Suggested repayments' }).getByText('Blair pays Avery ₹12.50'));
    assert.deepEqual((await ledger(owner)).balances, before.balances);

    await site.restart();
    assert.deepEqual((await ledger(friend)).expenses, before.expenses);
    assert.deepEqual(await (await friend.request.get(artifact)).body(), await readFile(receiptImage));
    assert.equal((await outsider.request.get(artifact)).status(), 403);

    await owner.getByRole('button', { name: 'Add expense', exact: true }).click();
    await disclose(owner, 'More options');
    await disclose(owner, 'Receipt');
    await owner.getByLabel('Receipt image').setInputFiles('tests/fixtures/blank-receipt.png');
    await owner.getByRole('button', { name: 'Scan receipt' }).click();
    await visible(owner.getByText('Enter the receipt items by hand.'));
    await owner.getByLabel('Expense name').fill('Manual parking');
    await owner.getByLabel('Total amount').fill('5');
    await owner.getByLabel('Item name').fill('Parking');
    await owner.getByLabel('Item amount').fill('5');
    await owner.getByRole('group', { name: 'Item', exact: true }).getByLabel('Avery').check();
    await owner.getByRole('button', { name: 'Save expense' }).click();
    await visible(owner.getByText('Manual parking', { exact: true }));
    assert.equal((await ledger(friend)).spending, 1750);

    const localReceiptModule = new URL('../dist/receipt.js', import.meta.url);
    const { readReceipt } = await import(localReceiptModule.href);
    const receipts = new URL('./fixtures/receipts/', import.meta.url);
    const benchmark = JSON.parse(await readFile(new URL('expected.json', receipts), 'utf8'));
    for (const { image } of benchmark) {
      const bytes = await readFile(new URL(image, receipts));
      const baseline = await readReceipt(bytes);
      await owner.getByRole('button', { name: 'Add expense', exact: true }).click();
      await disclose(owner, 'More options');
      await disclose(owner, 'Receipt');
      await owner.getByLabel('Receipt image').setInputFiles({ name: image, mimeType: 'image/png', buffer: bytes });
      const uploaded = owner.waitForResponse(response =>
        response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/receipts'));
      await owner.getByRole('button', { name: 'Scan receipt' }).click();
      const response = await uploaded;
      assert.equal(response.status(), 201, image);
      const { id } = await response.json();
      await visible(owner.getByText(baseline ? 'Review the scanned fields before saving.' : 'Enter the receipt items by hand.'));
      if (baseline?.title) assert.equal(await owner.getByLabel('Expense name').inputValue(), baseline.title.slice(0, 120), image);
      if (baseline?.total) assert.equal(Math.round(Number(await owner.getByLabel('Total amount').inputValue()) * 100), baseline.total, image);
      if (baseline?.items.length) {
        assert.deepEqual(await owner.getByLabel('Item name').evaluateAll(inputs => inputs.map(input => input.value)),
          baseline.items.map(item => item.title), image);
        assert.deepEqual(await owner.getByLabel('Item amount').evaluateAll(inputs => inputs.map(input => Math.round(Number(input.value) * 100))),
          baseline.items.map(item => item.amount), image);
      }
      const stored = path + '/receipts/' + id;
      assert.deepEqual(await (await owner.request.get(stored)).body(), bytes, image);
      assert.equal((await friend.request.get(stored)).status(), 404);
      await owner.getByRole('button', { name: 'Cancel', exact: true }).click();
    }
  } finally {
    await browser?.close();
    await site.close();
    await rm(directory, { recursive: true });
  }
});
