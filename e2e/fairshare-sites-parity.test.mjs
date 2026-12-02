import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { crc32 } from 'node:zlib';
import { chromium } from 'playwright';
import { identity } from '../tests/support/sites-runtime.mjs';
import { serveSites } from '../tests/support/serve-sites.mjs';
import { mockGoogle, servedWorker, siteControl } from '../tests/support/sites-browser.mjs';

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

function pngAtSize(image, size) {
  // Add a valid private ancillary chunk before IEND without changing the pixels.
  const chunk = Buffer.alloc(size - image.length);
  chunk.writeUInt32BE(chunk.length - 12);
  chunk.write('paDd', 4, 'ascii');
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return Buffer.concat([image.subarray(0, -12), chunk, image.subarray(-12)]);
}

test('phone and desktop clients join, correct OCR, share a private receipt and reverse a partial repayment', { timeout: 170_000 }, async () => {
  const deadline = Date.now() + 165_000;
  async function assertScan(page, expected, receipt) {
    // The scan button is enabled again after upload and OCR have settled.
    // Give scans the remaining workload budget, with time for teardown.
    const button = page.getByRole('button', { name: 'Scan receipt' });
    await button.and(page.locator(':enabled')).waitFor({ timeout: Math.max(1, deadline - Date.now()) });
    assert.equal(await page.locator('[data-scan-status]').textContent(), expected, receipt);
  }

  const directory = process.env.TARGET_URL ? null : await mkdtemp(join(tmpdir(), 'fairshare-sites-browser-'));
  const server = directory && await serveSites(directory);
  const namespace = randomUUID();
  let browser;
  try {
    const { origin, checkWorker } = await servedWorker(server?.origin ?? process.env.TARGET_URL);
    const control = (action, data) => siteControl(origin, action, data);
    browser = await chromium.launch({ executablePath: process.env.FAIRSHARE_CHROMIUM, args: ['--ignore-certificate-errors'] });
    async function signIn(name, width, destination, cancelOnce = false) {
      const context = await browser.newContext({ baseURL: origin, viewport: { width, height: 900 }, ignoreHTTPSErrors: true });
      await context.route('**/*', async route => {
        const url = new URL(route.request().url());
        return url.origin === origin ? route.continue() : route.abort();
      });
      await mockGoogle(context, origin, identity(name, namespace), cancelOnce);
      const page = await context.newPage();
      await page.goto(new URL(destination, origin).href);
      await visible(page.getByRole('heading', { name: 'Sign in to Fairshare' }));
      await fits(page);
      assert.equal(await page.getByLabel('Password').count(), 0);
      await page.getByRole('link', { name: 'Continue with Google' }).click();
      return page;
    }

    async function account(name, width, invite = '/', cancelOnce = false) {
      const page = await signIn(name, width, invite, cancelOnce);
      if (cancelOnce) {
        await visible(page.getByText('Google sign-in was canceled.'));
        assert.equal(new URL(page.url()).pathname, new URL(invite).pathname);
        await page.getByRole('link', { name: 'Continue with Google' }).click();
      }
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

    const recovery = await browser.newPage({ viewport: { width: 390, height: 900 } });
    await recovery.goto(origin + '/api/auth/google/callback?state=invalid&code=invalid');
    await visible(recovery.getByText('Google sign-in didn’t finish.'));
    assert.equal(await recovery.getByRole('link', { name: 'Continue with Google' }).count(), 1);
    await recovery.close();

    const owner = await account('Avery', 390);
    await owner.getByLabel('Group name').fill('Sites trip');
    await owner.getByRole('button', { name: 'Create group' }).click();
    await visible(owner.getByRole('heading', { name: 'Sites trip', exact: true }));
    assert.equal(await owner.getByRole('link', { name: 'Groups', exact: true }).count(), 1);
    const group = new URL(owner.url()).pathname;
    const path = '/api' + group;
    await owner.getByRole('link', { name: 'Group settings' }).click();
    await owner.getByRole('button', { name: 'Create invite link' }).click();
    await visible(owner.getByLabel('Invite link'));
    const invite = await owner.getByLabel('Invite link').inputValue();
    const friend = await account('Blair', 390, invite, true);
    const third = await account('Casey', 1280, invite);
    const outsider = await account('Outsider', 1280);
    await visible(friend.getByRole('heading', { name: 'Sites trip', exact: true }));
    await visible(third.getByRole('heading', { name: 'Sites trip', exact: true }));
    assert.equal(await third.getByRole('link', { name: 'Groups', exact: true }).count(), 1);
    await fits(third);
    await owner.goto(origin + group);

    const receiptImage = 'tests/fixtures/market-receipt.png';
    await owner.getByRole('button', { name: 'Add expense', exact: true }).click();
    await disclose(owner, 'More options');
    await disclose(owner, 'Receipt');
    await owner.getByLabel('Receipt image').setInputFiles({
      name: 'invalid.png', mimeType: 'image/png', buffer: Buffer.from('Invalid image')
    });
    await owner.getByRole('button', { name: 'Scan receipt' }).click();
    await assertScan(owner, 'Choose a PNG or JPEG receipt.', 'invalid PNG');
    await owner.getByLabel('Receipt image').setInputFiles(receiptImage);
    await owner.getByRole('button', { name: 'Scan receipt' }).click();
    await assertScan(owner, 'Review the scanned fields before saving.', receiptImage);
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
    const receiptScope = { group: group.split('/').at(-1) };
    assert.equal(await control('receipt-count', receiptScope), 1);
    const before = await ledger(owner);
    assert.equal(before.spending, 1250);
    assert.equal(before.expenses[0].items[0].title, 'Sourdough');
    assert.equal(before.suggestions[0].amount, 1250);
    assert.deepEqual((await ledger(friend)).balances, before.balances);
    assert.deepEqual((await ledger(third)).expenses, before.expenses);
    const expense = 'expense-' + before.expenses[0].id;
    const shared = await signIn('Blair', 390, group + '#' + expense);
    await visible(shared.locator('details[open]').and(shared.locator('[id="' + expense + '"]')));
    assert.equal(new URL(shared.url()).hash, '#' + expense);
    await fits(shared);
    await shared.context().close();
    const artifact = path + '/receipts/' + before.expenses[0].receiptId;
    assert.deepEqual(await (await third.request.get(artifact)).body(), await readFile(receiptImage));
    assert.equal((await outsider.request.get(path)).status(), 403);
    assert.equal((await outsider.request.get(artifact)).status(), 403);
    assert.equal((await fetch(origin + artifact)).status, 401);
    const image = await readFile(receiptImage);
    const upload = bytes => owner.request.post(path + '/receipts', {
      headers: { origin }, data: { mime: 'image/png', image: bytes.toString('base64') }
    });
    const atLimit = pngAtSize(image, 5_250_000);
    const accepted = await upload(atLimit);
    assert.equal(accepted.status(), 201, 'the API accepts a PNG at the existing base64 limit');
    const largeArtifact = path + '/receipts/' + (await accepted.json()).id;
    const downloaded = await owner.request.get(largeArtifact);
    assert.equal(downloaded.status(), 200);
    assert.deepEqual(await downloaded.body(), atLimit);
    assert.equal((await friend.request.get(largeArtifact)).status(), 404);
    const refused = await upload(pngAtSize(image, atLimit.length + 1));
    assert.equal(refused.status(), 400);
    assert.equal(await control('receipt-count', receiptScope), 2);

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
    await third.goto(origin + group + '/reports');
    await disclose(third, 'Breakdowns');
    await visible(third.getByText('Corrected market lunch', { exact: true }));
    await fits(third);
    await friend.getByRole('button', { name: 'Delete repayment' }).click();
    await friend.getByRole('button', { name: 'Confirm deletion' }).click();
    await visible(friend.getByRole('list', { name: 'Suggested repayments' }).getByText('Blair pays Avery ₹12.50'));
    assert.deepEqual((await ledger(owner)).balances, before.balances);

    await control('restart');
    await checkWorker();
    assert.deepEqual((await ledger(friend)).expenses, before.expenses);
    assert.deepEqual(await (await friend.request.get(artifact)).body(), await readFile(receiptImage));
    assert.equal((await outsider.request.get(artifact)).status(), 403);

    await owner.getByRole('button', { name: 'Add expense', exact: true }).click();
    await disclose(owner, 'More options');
    await disclose(owner, 'Receipt');
    await owner.getByLabel('Receipt image').setInputFiles('tests/fixtures/blank-receipt.png');
    await owner.getByRole('button', { name: 'Scan receipt' }).click();
    await assertScan(owner, 'Enter the receipt items by hand.', 'blank receipt');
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
    const jpeg = 'market-receipt.jpg';
    const corpus = [...benchmark.map(({ image }) => ({
      image, url: new URL(image, receipts), mimeType: 'image/png'
    })), { image: jpeg, url: new URL('../tests/fixtures/' + jpeg, import.meta.url), mimeType: 'image/jpeg' }];
    for (const { image, url, mimeType } of corpus) {
      const bytes = await readFile(url);
      const baseline = await readReceipt(bytes);
      if (image === jpeg) {
        assert.deepEqual([baseline?.date, baseline?.total, baseline?.tax, baseline?.tip, baseline?.discount],
          ['2026-11-28', 1250, 75, 100, 100], 'the JPEG covers nonzero receipt adjustments');
      }
      await owner.getByRole('button', { name: 'Add expense', exact: true }).click();
      await disclose(owner, 'More options');
      await disclose(owner, 'Receipt');
      await owner.getByLabel('Receipt image').setInputFiles({ name: image, mimeType, buffer: bytes });
      const dateField = owner.locator('input[name="date"]');
      const originalDate = await dateField.inputValue();
      const originalTitles = await owner.getByLabel('Item name').evaluateAll(inputs => inputs.map(input => input.value));
      const originalAmounts = await owner.getByLabel('Item amount').evaluateAll(inputs =>
        inputs.map(input => Math.round(Number(input.value) * 100)));
      const uploaded = owner.waitForResponse(response =>
        response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/receipts'));
      await owner.getByRole('button', { name: 'Scan receipt' }).click();
      const response = await uploaded;
      assert.equal(response.status(), 201, image);
      const { id } = await response.json();
      await assertScan(owner, baseline ? 'Review the scanned fields before saving.' : 'Enter the receipt items by hand.', image);
      const amount = async name => Math.round(Number(await owner.locator('input[name="' + name + '"]').inputValue()) * 100);
      assert.deepEqual({
        title: await owner.getByLabel('Expense name').inputValue(),
        date: await dateField.inputValue(),
        total: await amount('total'),
        tax: await amount('tax'),
        tip: await amount('tip'),
        discount: await amount('discount')
      }, {
        title: baseline?.title.slice(0, 120) ?? '',
        date: baseline?.date || originalDate,
        total: baseline?.total ?? 0,
        tax: baseline?.tax ?? 0,
        tip: baseline?.tip ?? 0,
        discount: baseline?.discount ?? 0
      }, image);
      assert.deepEqual(await owner.getByLabel('Item name').evaluateAll(inputs => inputs.map(input => input.value)),
        baseline?.items.length ? baseline.items.map(item => item.title) : originalTitles, image);
      assert.deepEqual(await owner.getByLabel('Item amount').evaluateAll(inputs => inputs.map(input => Math.round(Number(input.value) * 100))),
        baseline?.items.length ? baseline.items.map(item => item.amount) : originalAmounts, image);
      const stored = path + '/receipts/' + id;
      assert.deepEqual(await (await owner.request.get(stored)).body(), bytes, image);
      assert.equal((await friend.request.get(stored)).status(), 404);
      await owner.getByRole('button', { name: 'Cancel', exact: true }).click();
    }
  } finally {
    await browser?.close();
    await server?.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  }
});
