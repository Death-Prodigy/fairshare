import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localApp } from '../tests/support/local-app.mjs';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { scoreReceipts } from './receipt-benchmark.mjs';
import { withSharingProxy } from './sharing-proxy.mjs';

let target = process.env.TARGET_URL ?? 'http://127.0.0.1:43911';
const scenario = process.argv[2];
const suffix = randomUUID().slice(0, 12);
const password = 'Fairshare browser password';
const browser = await chromium.launch({ executablePath: process.env.FAIRSHARE_CHROMIUM });

async function visible(locator) {
  await locator.waitFor({ state: 'visible', timeout: 8000 });
}

function reportRow(page, label) {
  const summary = page.getByRole('region', { name: 'Totals summary', exact: true });
  return summary.getByRole('group')
    .filter({ has: page.getByText(label, { exact: true }) });
}

async function sharePercentage(page, percentage, scope) {
  const share = reportRow(page, 'Your share');
  await visible(share.getByText(percentage, { exact: true }));
  assert.equal((await share.ariaSnapshot()).split(percentage).length - 1, 1);
  const captionId = await share.getAttribute('aria-describedby');
  assert.ok(captionId);
  const caption = page.locator('#' + captionId);
  await visible(caption);
  assert.equal(await caption.textContent(), scope);
}

async function register(name, width = 1280, displayName = name, userAgent) {
  const context = await browser.newContext({
    userAgent, viewport: { width, height: 900 }, ignoreHTTPSErrors: scenario === 'sharing',
    hasTouch: scenario === 'sleek-ui' && width < 600
  });
  if (['upi-handoff', 'phone-payment', 'phone-first', 'signup-upi', 'sleek-ui'].includes(scenario)) {
    await context.addInitScript(() => {
      window.upiLaunches = [];
      // Cancel custom-protocol links before Chromium can dispatch them.
      window.addEventListener('click', event => {
        const link = event.target.closest('a');
        if (link && /^(intent:|upi:|gpay:)/i.test(link.href)) {
          event.preventDefault();
          window.upiLaunches.push(link.href);
        }
      }, true);
    });
  }
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const email = name.toLowerCase() + suffix + '@test.invalid';
  await page.goto(target, { waitUntil: 'domcontentloaded' });
  await visible(page.getByRole('heading', { name: 'Sign in to Fairshare' }));
  await fit(page);
  if (scenario === 'mobile-redesign' && await page.locator('html[data-sites]').count()) {
    const { mockGoogle } = await import('../tests/support/sites-browser.mjs');
    const { identity } = await import('../tests/support/sites-runtime.mjs');
    await mockGoogle(context, new URL(target).origin, identity(displayName, suffix));
    await page.getByRole('link', { name: 'Continue with Google' }).click();
    await visible(page.getByRole('heading', { name: 'Finish your profile' }));
    await fit(page);
    await page.getByLabel('Display name').fill(displayName);
    await page.getByLabel('UPI ID').fill(name.toLowerCase() + '@fictional');
    await page.getByLabel('Phone number').fill('+1 (202) 555-0101');
    await page.getByRole('button', { name: 'Save profile' }).click();
    await visible(page.getByRole('heading', { name: 'Your groups' }));
    return { page, email };
  }
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await fit(page);
  await page.getByLabel('Display name').fill(displayName);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  const phone = page.getByRole('textbox', { name: 'Phone number' });
  const upi = page.getByRole('textbox', { name: 'UPI ID', exact: true });
  if (scenario === 'signup-upi' && name === 'Owner') {
    const submit = page.getByRole('button', { name: 'Register', exact: true });
    const error = page.locator('#signup-upi-error');
    assert.equal(await phone.evaluate(input => input.required || !!input.labels[0].querySelector('.required-mark')), false);
    for (const field of [page.getByLabel('Display name'), page.getByLabel('Email'), page.getByLabel('Password'), upi]) {
      assert.ok(await field.evaluate(input => input.required &&
        [...input.labels].some(label => {
          const marker = label.querySelector('.required-mark');
          return marker?.textContent === '*' && marker.getAttribute('aria-hidden') === 'true' &&
            marker.getBoundingClientRect().width > 0;
        })), 'Each required signup field has a visible marker hidden from assistive technology');
    }
    assert.match(await upi.getAttribute('aria-describedby'), /signup-upi-error/);
    assert.match(await page.locator('#signup-upi-help').textContent(), /name@provider/);
    assert.equal(await error.textContent(), '');
    await page.getByLabel('Display name').fill('');
    await submit.click();
    assert.equal(await page.locator(':focus').getAttribute('name'), 'name');
    await page.getByLabel('Display name').fill(displayName);
    await submit.click();
    assert.equal(await page.locator(':focus').getAttribute('name'), 'upiId');
    await visible(error);
    await upi.fill('owner@@fictional');
    await phone.focus();
    assert.equal(await upi.getAttribute('aria-invalid'), 'true');
    assert.match(await error.textContent(), /name@provider/);
    await upi.fill('owner@fictional');
    assert.equal(await upi.getAttribute('aria-invalid'), null);
    assert.equal(await error.textContent(), '');
    assert.equal(await page.getByLabel('Email').inputValue(), email);
    await fit(page);
  } else {
    await upi.fill(name.toLowerCase() + '@fictional');
  }
  if (!(scenario === 'signup-upi' && name === 'Owner')) await phone.fill('+1 (202) 555-0101');
  await page.getByRole('button', { name: 'Register', exact: true }).click();
  await visible(page.getByRole('heading', { name: 'Your groups' }));
  return { page, email };
}

async function group(page, name) {
  await page.getByLabel('Group name').fill(name);
  await page.getByRole('button', { name: 'Create group' }).click();
  await visible(page.getByRole('heading', { name, exact: true }));
  await fit(page);
  return page.url();
}

async function settings(page) {
  await page.getByRole('link', { name: 'Group settings' }).click();
  await visible(page.getByRole('heading', { name: 'Group settings' }));
}

async function backToGroup(page) {
  await page.getByRole('link', { name: /^Back to / }).click();
  await visible(page.getByRole('region', { name: 'Expenses' }));
}

async function settle(page) {
  await page.getByRole('link', { name: 'Settle up', exact: true }).click();
  await visible(page.getByRole('heading', { name: 'Settle up', exact: true }));
}

async function expenseDetails(page, title) {
  await page.getByLabel('Details for ' + title, { exact: true }).click();
}

async function disclose(page, title) {
  const summary = page.locator('summary:visible').and(page.getByText(title, { exact: true }));
  if (await summary.evaluate(element => !element.parentElement.open)) await summary.click();
}

async function invite(owner, friend, name) {
  if (!new URL(owner.url()).pathname.endsWith('/settings')) await settings(owner);
  await owner.getByRole('button', { name: 'Create invite link' }).click();
  const field = owner.getByLabel('Invite link');
  await visible(field);
  const url = await field.inputValue();
  await friend.goto(url, { waitUntil: 'domcontentloaded' });
  await visible(friend.getByRole('heading', { name: 'Group invitation' }));
  await fit(friend);
  await friend.getByRole('button', { name: 'Join group' }).click();
  await visible(friend.getByRole('heading', { name, exact: true }));
  await backToGroup(owner);
  await visible(owner.getByRole('heading', { name, exact: true }));
  return url;
}

async function expense(page, { title, total, payer, participant, mode = 'equal', edit = false, currency, category, date }) {
  if (!edit) await page.getByRole('button', { name: 'Add expense', exact: true }).click();
  await visible(page.getByRole('dialog'));
  await fit(page);
  await page.getByLabel('Expense name').fill(title);
  await disclose(page, 'Change expense details');
  if (currency) await page.getByLabel('Expense currency').selectOption(currency);
  if (category) {
    await disclose(page, 'More options');
    await page.getByLabel('Category', { exact: true }).fill(category);
  }
  if (date) await page.getByLabel(/^Date\b/).fill(date);
  await page.getByLabel('Total amount').fill(total);
  await disclose(page, 'Change split');
  await page.getByLabel('Split method').selectOption(mode);
  const payerDetails = page.getByRole('dialog').locator('[data-payers]');
  if (Object.keys(payer).length && await payerDetails.getAttribute('open') === null) {
    await payerDetails.locator('summary').click();
  }
  for (const [name, amount] of Object.entries(payer)) await page.getByLabel('Paid by ' + name, { exact: true }).fill(amount);
  for (const checkbox of await page.getByRole('dialog').locator('[name^="included:"]').all()) {
    const name = (await checkbox.getAttribute('aria-label')).slice('Include '.length);
    await checkbox.setChecked(Object.hasOwn(participant, name));
    if (participant[name]) await page.getByLabel('Share for ' + name + ' (', { exact: false }).fill(participant[name]);
  }
  await page.getByRole('button', { name: 'Save expense' }).click();
}

async function expenseModuleLoaded(page) {
  const loaded = await page.evaluate(() => performance.getEntriesByType('resource')
    .some(entry => new URL(entry.name).pathname === '/expense-client.js' && entry.responseStatus === 200));
  assert.ok(loaded, 'The group screen loads the extracted expense form module.');
}

async function fit(page) {
  assert.ok(await page.evaluate(() => {
    const main = document.querySelector('main');
    return document.documentElement.scrollWidth <= innerWidth && main.scrollWidth <= main.clientWidth;
  }), 'page has horizontal overflow');
  assert.ok(await page.locator('dialog[open]').evaluateAll(dialogs => dialogs.every(dialog => {
    const { left, right } = dialog.getBoundingClientRect();
    return left >= 0 && right <= innerWidth && dialog.scrollWidth <= dialog.clientWidth;
  })), 'dialog has horizontal overflow');
}

async function accountFlow() {
  const { page: owner } = await register('Alice');
  const { page: member, email } = await register('Blaire', 390);
  const { page: outsider } = await register('Casey');
  const url = await group(owner, 'Weekend');
  await outsider.goto(url);
  await visible(outsider.getByText('Join this group to view its expenses.'));
  const forbidden = await outsider.request.get(url.replace('/groups/', '/api/groups/'));
  assert.equal(forbidden.status(), 403);
  await invite(owner, member, 'Weekend');
  await member.getByRole('link', { name: 'Account' }).click();
  await member.getByRole('button', { name: 'Sign out' }).click();
  await visible(member.getByRole('button', { name: 'Create account' }));
  await member.getByLabel('Email').fill(email);
  await member.getByLabel('Password').fill(password);
  await member.getByRole('button', { name: 'Sign in', exact: true }).click();
  await visible(member.getByRole('heading', { name: 'Your groups' }));
  await expense(owner, { title: 'Tickets', total: '100', payer: { Alice: '100' }, participant: { Blaire: '' } });
  await visible(owner.getByText('Tickets', { exact: true }));
  await settings(owner);
  await owner.getByRole('button', { name: 'Create invite link' }).click();
  const link = owner.getByLabel('Invite link');
  await visible(link);
  const revokedUrl = await link.inputValue();
  const loaded = await owner.evaluate(() => performance.getEntriesByType('resource')
    .some(entry => new URL(entry.name).pathname === '/membership-client.js' && entry.responseStatus === 200));
  assert.ok(loaded, 'The group screen loads the extracted membership module.');
  await owner.getByRole('button', { name: 'Revoke all links' }).click();
  await visible(owner.getByText('Invite links revoked.'));
  await outsider.goto(revokedUrl);
  await outsider.getByRole('button', { name: 'Join group' }).click();
  await visible(outsider.getByText('Ask a group admin for a new invite link.'));
  await member.goto(url);
  await visible(member.getByText('Tickets', { exact: true }));
}

async function sharingFlow() {
  await withSharingProxy(async address => {
    target = address;
    const { page: owner } = await register('Alice');
    const { page: friend, email } = await register('Blaire', 390);
    const { page: outsider } = await register('Casey');
    async function sessionCookie(page) {
      const cookie = (await page.context().cookies()).find(record => record.name === 'fairshare_session');
      assert.ok(cookie);
      assert.equal(cookie.secure, true);
      assert.equal(cookie.httpOnly, true);
      assert.equal(cookie.sameSite, 'Lax');
      return cookie.value;
    }
    const signupCookie = await sessionCookie(friend);
    const groupUrl = await group(owner, 'Shared weekend');
    const inviteUrl = await invite(owner, friend, 'Shared weekend');
    assert.equal(new URL(inviteUrl).origin, address);
    await friend.getByRole('link', { name: 'Account' }).click();
    await friend.getByRole('button', { name: 'Sign out' }).click();
    await visible(friend.getByRole('heading', { name: 'Sign in to Fairshare' }));
    const staleSession = await friend.request.get(new URL('/api/me', target).href, { headers: { Cookie: 'fairshare_session=' + signupCookie } });
    assert.equal(staleSession.status(), 401);
    await friend.getByLabel('Email').fill(email);
    await friend.getByLabel('Password').fill(password);
    await friend.getByRole('button', { name: 'Sign in', exact: true }).click();
    await visible(friend.getByRole('heading', { name: 'Your groups' }));
    assert.notEqual(await sessionCookie(friend), signupCookie);

    const ledgerUrl = groupUrl.replace('/groups/', '/api/groups/');
    const image = await readFile('tests/fixtures/market-receipt.png');
    const scan = await owner.request.post(ledgerUrl + '/receipts', {
      data: { mime: 'image/png', image: image.toString('base64') }
    });
    assert.equal(scan.status(), 201);
    const { id: receiptId } = await scan.json();
    const ownerAccount = await (await owner.request.get(new URL('/api/me', target).href)).json();
    const friendAccount = await (await friend.request.get(new URL('/api/me', target).href)).json();
    const recorded = await owner.request.post(ledgerUrl + '/expenses', {
      data: {
        title: 'Weekend train', date: '2026-11-30', total: 2500, mode: 'equal', receiptId,
        payers: [{ user: ownerAccount.id, amount: 2500 }],
        participants: [{ user: ownerAccount.id, amount: 1 }, { user: friendAccount.id, amount: 1 }]
      }
    });
    assert.equal(recorded.status(), 201);
    const expenseUrl = ledgerUrl + '/expenses/' + (await recorded.json()).id;
    await friend.goto(groupUrl);
    await visible(friend.getByText('Weekend train', { exact: true }));
    await fit(friend);
    const receiptUrl = ledgerUrl + '/receipts/' + receiptId;
    const receipt = await friend.request.get(receiptUrl);
    assert.equal(receipt.status(), 200);
    assert.deepEqual(await receipt.body(), image);

    const anonymous = await browser.newContext({ ignoreHTTPSErrors: true });
    for (const url of [ledgerUrl, expenseUrl + '/history', receiptUrl]) {
      assert.equal((await anonymous.request.get(url)).status(), 401);
      assert.equal((await outsider.request.get(url)).status(), 403);
    }
    await anonymous.close();
    assert.equal((await friend.request.delete(expenseUrl)).status(), 403);
    assert.equal((await owner.request.delete(expenseUrl)).status(), 200);
    assert.equal((await friend.request.get(receiptUrl)).status(), 404);
    assert.deepEqual((await (await friend.request.get(ledgerUrl)).json()).expenses, []);
  });
}

async function sharedLedgerFlow() {
  const { page: owner } = await register('Alice');
  const { page: creator } = await register('Blaire');
  const { page: member } = await register('Casey');
  const { page: outsider } = await register('Drew');
  const name = 'Shared trip';
  const url = await group(owner, name);
  const ledgerUrl = url.replace('/groups/', '/api/groups/');
  await invite(owner, creator, name);
  await invite(owner, member, name);
  await creator.goto(url);

  const saved = creator.waitForResponse(response =>
    response.url() === ledgerUrl + '/expenses' && response.request().method() === 'POST');
  await expense(creator, {
    title: 'Train tickets', total: '60', payer: { Blaire: '60' },
    participant: { Alice: '10', Blaire: '20', Casey: '30' }, mode: 'exact'
  });
  const created = await saved;
  assert.equal(created.status(), 201);
  const { id, allocations } = await created.json();
  assert.ok(id);
  await visible(creator.getByText('Train tickets', { exact: true }));

  for (const page of [owner, creator, member]) {
    const response = await page.request.get(ledgerUrl);
    assert.equal(response.status(), 200);
    const { expenses, members } = await response.json();
    assert.equal(expenses.length, 1);
    const [entry] = expenses;
    assert.equal(entry.id, id);
    assert.equal(entry.total, 6000);
    assert.deepEqual(entry.allocations, [
      { user: members.find(member => member.name === 'Alice').id, amount: 1000 },
      { user: members.find(member => member.name === 'Blaire').id, amount: 2000 },
      { user: members.find(member => member.name === 'Casey').id, amount: 3000 }
    ].sort((a, b) => a.user.localeCompare(b.user)));
    assert.deepEqual(entry.allocations, allocations);
  }

  const forbidden = await outsider.request.get(ledgerUrl);
  assert.ok([403, 404].includes(forbidden.status()), 'outsider must be denied access to the ledger');
  const error = await forbidden.json();
  assert.deepEqual(Object.keys(error), ['error']);
  assert.ok(error.error && typeof error.error === 'string');
  assert.ok(!error.error.includes(id) && !error.error.includes('Train tickets'));

  await expenseDetails(creator, 'Train tickets');
  await creator.getByRole('button', { name: 'Delete Train tickets' }).click();
  await creator.getByRole('button', { name: 'Delete expense', exact: true }).click();
  await visible(creator.getByText('No expenses yet.'));
  const afterDeletion = await owner.request.get(ledgerUrl);
  assert.equal(afterDeletion.status(), 200);
  assert.deepEqual((await afterDeletion.json()).expenses, []);
}

async function ledgerResumeFlow() {
  const { page: alice } = await register('Alice', 390);
  const { page: blaire } = await register('Blaire');
  const url = await group(alice, 'Weekend trip');
  await invite(alice, blaire, 'Weekend trip');

  // Headless Chromium keeps tabs visible. Drive the visibility event on the loaded app.
  const visibility = state => alice.evaluate(state => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
  const balance = alice.getByRole('region', { name: 'Your balance' });
  const title = alice.getByLabel('Expense name');
  const amount = alice.getByLabel('Total amount');
  await alice.getByRole('button', { name: 'Add expense', exact: true }).click();
  await title.fill('Unfinished breakfast');
  await amount.fill('12.50');
  await visibility('hidden');

  await expense(blaire, {
    title: 'Train tickets', total: '60', payer: { Blaire: '60' }, participant: { Alice: '', Blaire: '' }
  });
  await visible(blaire.getByText('Train tickets', { exact: true }));
  await settle(blaire);
  const suggestions = blaire.getByRole('list', { name: 'Suggested repayments' });
  await visible(suggestions.getByText('Alice pays Blaire ₹30.00'));
  await blaire.getByRole('button', { name: 'Record payment', exact: true }).click();
  await disclose(blaire, 'Change details');
  await blaire.getByLabel('Repayment amount').fill('10');
  await blaire.getByRole('button', { name: 'Confirm payment' }).click();
  await visible(suggestions.getByText('Alice pays Blaire ₹20.00'));

  const ledgerPath = new URL(url).pathname.replace('/groups/', '/api/groups/');
  const ledgerRequest = request => new URL(request.url()).pathname === ledgerPath;
  const routePattern = '**' + ledgerPath + '?*';
  const fail = route => route.abort('failed');
  await alice.route(routePattern, fail);
  const failed = alice.waitForEvent('requestfailed', { predicate: ledgerRequest, timeout: 8000 });
  await visibility('visible');
  await failed;
  await visible(balance.getByText('All settled up'));
  assert.equal(await title.inputValue(), 'Unfinished breakfast');
  await amount.fill('13.50');
  await alice.unroute(routePattern, fail);

  await visibility('hidden');
  await visibility('visible');
  await visible(balance.getByText('₹20.00'));
  assert.equal(alice.url(), url);
  assert.equal(await title.inputValue(), 'Unfinished breakfast');
  assert.equal(await amount.inputValue(), '13.50');
  await fit(alice);
  await alice.getByRole('button', { name: 'Cancel', exact: true }).click();
  await visible(alice.getByText('Train tickets', { exact: true }));
  await settle(alice);
  await visible(alice.getByText('Alice paid Blaire', { exact: true }));

  await visibility('hidden');
  await blaire.getByRole('button', { name: 'Delete repayment' }).click();
  await blaire.getByRole('button', { name: 'Confirm deletion' }).click();
  await visible(suggestions.getByText('Alice pays Blaire ₹30.00'));
  await visibility('visible');
  await visible(alice.getByText('Alice pays Blaire ₹30.00'));
  assert.equal(alice.url(), url + '/settle');
  assert.equal(await alice.getByText('Alice paid Blaire', { exact: true }).count(), 0);
}

async function expenseFlow() {
  const { page: owner } = await register('Alice');
  const { page: creator } = await register('Blaire');
  const url = await group(owner, 'Dinner trip');
  await invite(owner, creator, 'Dinner trip');
  const draft = { title: 'Dinner', total: '100', payer: { Alice: '65', Blaire: '35' }, participant: { Blaire: '100' }, mode: 'exact' };
  await expense(creator, { ...draft, payer: { Alice: '66', Blaire: '35' } });
  await visible(creator.getByText('Payer amounts cannot exceed the total.'));
  await creator.getByLabel('Paid by Alice', { exact: true }).fill('65');
  await creator.getByRole('button', { name: 'Save expense' }).click();
  await visible(creator.getByText('Dinner', { exact: true }));
  await owner.goto(url);
  await visible(owner.getByText('Dinner', { exact: true }));
  await expenseDetails(owner, 'Dinner');
  assert.equal(await owner.getByRole('button', { name: 'Edit Dinner' }).count(), 0);
  await expenseDetails(creator, 'Dinner');
  await creator.getByRole('button', { name: 'Edit Dinner' }).click();
  await expense(creator, { ...draft, title: 'Supper', participant: { Blaire: '99' }, edit: true });
  await visible(creator.getByRole('alert').getByText('Exact shares must add up to the total.'));
  const path = url.replace('/groups/', '/api/groups/');
  const ledger = await owner.request.get(path);
  const { expenses: [unchanged] } = await ledger.json();
  assert.equal(unchanged.title, 'Dinner');
  assert.equal(unchanged.allocations[0].amount, 10000);
  const rejected = await creator.request.patch(path + '/expenses/' + unchanged.id, {
    data: { ...unchanged, title: 'Supper', participants: [{ ...unchanged.participants[0], amount: 9900 }] }
  });
  assert.equal(rejected.status(), 400);
  assert.deepEqual(await rejected.json(), { error: 'Exact shares must add up to the total.' });
  const afterRejection = await owner.request.get(path);
  assert.deepEqual((await afterRejection.json()).expenses, [unchanged]);
  await creator.getByLabel('Share for Blaire (INR)', { exact: true }).fill('100');
  await creator.getByRole('button', { name: 'Save expense' }).click();
  await visible(creator.getByText('Supper', { exact: true }));
  await expenseDetails(creator, 'Supper');
  await creator.getByRole('button', { name: 'Delete Supper' }).click();
  await creator.getByRole('button', { name: 'Delete expense', exact: true }).click();
  await visible(creator.getByText('No expenses yet.'));
  for (const [mode, title, aliceShare, blaireShare] of [
    ['percentage', 'Percentage split', '55', '45'],
    ['shares', 'Weighted split', '2', '1']
  ]) {
    await expense(creator, { ...draft, mode, title, participant: { Alice: aliceShare, Blaire: blaireShare } });
    await visible(creator.getByText(title, { exact: true }));
  }
  const response = await owner.request.get(url.replace('/groups/', '/api/groups/'));
  assert.equal(response.status(), 200);
  const { expenses, members } = await response.json();
  const weighted = expenses.find(entry => entry.title === 'Weighted split');
  assert.ok(weighted, 'The weighted split is visible in the shared ledger.');
  assert.equal(weighted.total, 10000);
  assert.deepEqual(Object.fromEntries(weighted.allocations.map(({ user, amount }) => [user, amount])), {
    [members.find(member => member.name === 'Alice').id]: 6667,
    [members.find(member => member.name === 'Blaire').id]: 3333
  });
  await expense(creator, { ...draft, title: 'Refund', total: '-100', payer: { Alice: '-65', Blaire: '-35' },
    participant: { Blaire: '-100' } });
  await visible(creator.getByText('Refund', { exact: true }));
  await disclose(creator, 'Ledger details');
  await visible(creator.locator('.ledger-details').getByText('₹100.00', { exact: true }));
  await expense(creator, { ...draft, title: 'Adjusted split', mode: 'adjustment',
    participant: { Alice: '10', Blaire: '-10' } });
  await visible(creator.getByText('Adjusted split', { exact: true }));
  const updatedLedger = await owner.request.get(url.replace('/groups/', '/api/groups/'));
  const adjusted = (await updatedLedger.json()).expenses.find(entry => entry.title === 'Adjusted split');
  assert.deepEqual(Object.fromEntries(adjusted.allocations.map(({ user, amount }) => [user, amount])), {
    [members.find(member => member.name === 'Alice').id]: 6000,
    [members.find(member => member.name === 'Blaire').id]: 4000
  });
  await expenseModuleLoaded(creator);
}

async function essentialInputsFlow() {
  const { page: alice } = await register('Alice', 390);
  const { page: blaire } = await register('Blaire');
  const { page: casey } = await register('Casey');
  const url = await group(alice, 'Essential inputs');
  await invite(alice, blaire, 'Essential inputs');
  await invite(alice, casey, 'Essential inputs');
  const path = url.replace('/groups/', '/api/groups/');
  const ledger = async (page = alice) => {
    const response = await page.request.get(path);
    assert.equal(response.status(), 200);
    return response.json();
  };
  const dialog = alice.getByRole('dialog');
  const openExpense = async () => {
    await alice.getByRole('button', { name: 'Add expense', exact: true }).click();
    await fit(alice);
  };
  const visibleFields = () => dialog.locator('input:visible, select:visible, textarea:visible')
    .evaluateAll(fields => fields.map(field => field.name.split(':')[0]));
  const actionsFit = async () => {
    for (const width of [390, 1280]) {
      await alice.setViewportSize({ width, height: 900 });
      await fit(alice);
      assert.ok(await dialog.locator('.actions button').evaluateAll(buttons => buttons.every(button => {
        const { left, top, width, height, bottom } = button.getBoundingClientRect();
        const hit = document.elementFromPoint(left + width / 2, top + height / 2);
        return height >= 44 && top >= 0 && bottom <= innerHeight && button.contains(hit);
      })));
    }
    await alice.setViewportSize({ width: 390, height: 900 });
  };
  const localDate = await alice.evaluate(() => new Date().toLocaleDateString('sv-SE'));
  const folder = process.env.FAIRSHARE_SCREENSHOTS;
  const capture = async name => {
    if (!folder) return;
    await mkdir(folder, { recursive: true });
    await alice.screenshot({ path: join(folder, name + '-390.png') });
  };
  await openExpense();
  assert.deepEqual(await visibleFields(), ['title', 'total', 'date', 'included', 'included', 'included']);
  await visible(dialog.getByText('Paid by you · Split equally with 3 people', { exact: true }));
  assert.equal(await dialog.locator('.required-mark:visible').count(), 3);
  await actionsFit();
  await capture('expense-default');
  await dialog.getByLabel('Expense name').fill('Museum');
  await dialog.getByLabel('Total amount').fill('30.01');
  await dialog.getByRole('button', { name: 'Save expense' }).click();
  await visible(alice.getByText('Museum', { exact: true }));
  const { members, expenses: [saved] } = await ledger(blaire);
  const ids = Object.fromEntries(members.map(({ name, id }) => [name, id]));
  assert.equal(saved.creatorId, ids.Alice);
  assert.equal(saved.currency, 'INR');
  assert.equal(saved.date, localDate);
  assert.equal(saved.mode, 'equal');
  assert.deepEqual(saved.payers, [{ user: ids.Alice, amount: 3001 }]);
  assert.deepEqual(saved.allocations.map(entry => entry.user).sort(), Object.values(ids).sort());
  assert.deepEqual(saved.allocations.map(entry => entry.amount).sort(), [1000, 1000, 1001]);
  await expenseDetails(alice, 'Museum');
  await alice.getByRole('button', { name: 'Delete Museum' }).click();
  await dialog.getByRole('button', { name: 'Delete expense' }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual((await ledger(casey)).expenses, []);

  await openExpense();
  await dialog.getByLabel('Expense name').fill('Shared dinner');
  await dialog.getByLabel('Total amount').fill('25');
  await disclose(alice, 'More options');
  await dialog.getByLabel('Category').fill('Meals');
  await dialog.getByLabel('Repeat').selectOption('monthly');
  await disclose(alice, 'Receipt');
  await dialog.getByLabel('Receipt image').setInputFiles('tests/fixtures/blank-receipt.png');
  await dialog.getByRole('button', { name: 'Scan receipt' }).click();
  await visible(dialog.getByText('Enter the receipt items by hand.'));
  await disclose(alice, 'Change expense details');
  await dialog.getByLabel('Expense currency').selectOption('USD');
  const date = dialog.getByLabel(/^Date\b/);
  await date.fill('');
  await disclose(alice, 'Change split');
  await dialog.getByLabel('Split method').selectOption('exact');
  await dialog.getByLabel('Include Casey').uncheck();
  await dialog.getByLabel(/Share for Alice/).fill('15');
  await dialog.getByLabel(/Share for Blaire/).fill('10');
  await disclose(alice, 'Payers');
  const paid = dialog.getByLabel('Paid by Blaire');
  await paid.fill('12.345');
  const change = dialog.getByText('Change expense details', { exact: true });
  const save = dialog.getByRole('button', { name: 'Save expense' });
  await change.click();
  await save.click();
  await visible(dialog.getByRole('alert'));
  assert.equal(await date.getAttribute('aria-invalid'), 'true');
  assert.ok(await date.evaluate(field => field === document.activeElement));
  await date.fill('2026-10-19');
  await save.click();
  await visible(dialog.getByRole('alert').getByText('Enter amounts with up to 2 decimal places.'));
  assert.equal(await paid.getAttribute('aria-invalid'), 'true');
  assert.ok(await paid.evaluate(field => field === document.activeElement));
  assert.deepEqual((await ledger()).expenses, []);
  await paid.fill('12');
  await change.click();
  await save.click();
  await visible(alice.getByText('Shared dinner', { exact: true }));
  const [advanced] = (await ledger(casey)).expenses;
  assert.equal(advanced.currency, 'USD');
  assert.equal(advanced.date, '2026-10-19');
  assert.equal(advanced.category, 'Meals');
  assert.equal(advanced.repeat, 'monthly');
  assert.equal(advanced.mode, 'exact');
  assert.deepEqual(Object.fromEntries(advanced.payers.map(({ user, amount }) => [user, amount])),
    { [ids.Alice]: 1300, [ids.Blaire]: 1200 });
  assert.deepEqual(Object.fromEntries(advanced.allocations.map(({ user, amount }) => [user, amount])),
    { [ids.Alice]: 1500, [ids.Blaire]: 1000 });
  assert.ok(advanced.receiptId);
  const receipt = await blaire.request.get(path + '/receipts/' + advanced.receiptId);
  assert.equal(receipt.status(), 200);
  assert.deepEqual(await receipt.body(), await readFile('tests/fixtures/blank-receipt.png'));

  await expenseDetails(alice, 'Shared dinner');
  await alice.getByRole('button', { name: 'Edit Shared dinner' }).click();
  assert.deepEqual(await visibleFields(), ['title', 'total', 'date', 'included', 'share', 'included', 'share', 'included']);
  await dialog.getByLabel('Expense name').fill('Dinner at the market');
  await save.click();
  await visible(alice.getByText('Dinner at the market', { exact: true }));
  const [renamed] = (await ledger(casey)).expenses;
  assert.deepEqual(renamed, { ...advanced, title: 'Dinner at the market', revision: advanced.revision + 1 });
  await expenseDetails(alice, 'Dinner at the market');
  await alice.getByRole('button', { name: 'Delete Dinner at the market' }).click();
  await dialog.getByRole('button', { name: 'Delete expense' }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual((await ledger(casey)).expenses, []);

  for (const [page, title, person, total] of [
    [blaire, 'Lunch', 'Alice', '20'], [casey, 'Parking', 'Blaire', '10'], [alice, 'Snacks', 'Casey', '10']
  ]) {
    await page.goto(url);
    await expense(page, { title, total, payer: {}, participant: { [person]: '' } });
    await visible(page.getByText(title, { exact: true }));
  }
  await settle(alice);
  const suggestions = alice.getByRole('list', { name: 'Suggested repayments' });
  await visible(suggestions.getByText('Alice pays Blaire ₹10.00', { exact: true }));
  assert.equal(await suggestions.getByRole('listitem').count(), 1);
  const record = suggestions.getByRole('button', { name: 'Record payment' });
  await record.click();
  assert.deepEqual(await visibleFields(), []);
  await visible(dialog.getByText('Alice pays Blaire ₹10.00', { exact: true }));
  assert.equal(await dialog.locator('.required-mark:visible').count(), 0);
  await actionsFit();
  await capture('settlement-confirm');
  assert.deepEqual((await ledger()).repayments, []);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  assert.deepEqual((await ledger()).repayments, []);
  await record.click();
  await disclose(alice, 'Change details');
  const amount = dialog.getByLabel('Repayment amount');
  await amount.fill('0');
  await dialog.locator('summary').click();
  await dialog.getByRole('button', { name: 'Confirm payment' }).click();
  await visible(dialog.getByRole('alert'));
  await visible(amount);
  assert.equal(await amount.getAttribute('aria-invalid'), 'true');
  assert.ok(await amount.evaluate(field => field === document.activeElement));
  assert.deepEqual((await ledger()).repayments, []);
  await amount.fill('4');
  await dialog.getByRole('button', { name: 'Confirm payment' }).click();
  await dialog.waitFor({ state: 'hidden' });
  await visible(suggestions.getByText('Alice pays Blaire ₹6.00', { exact: true }));
  assert.equal((await ledger()).repayments[0].amount, 400);

  await alice.getByRole('button', { name: 'Record repayment' }).click();
  assert.deepEqual(await visibleFields(), ['to', 'amount']);
  await dialog.getByLabel('Paid to').selectOption(ids.Blaire);
  await dialog.getByLabel('Repayment amount').fill('6');
  await dialog.getByRole('button', { name: 'Save repayment' }).click();
  await visible(alice.getByText('Everyone is settled up.'));
  const settled = await ledger(casey);
  assert.deepEqual(settled.repayments.map(({ from, to, amount, date, currency }) => [from, to, amount, date, currency]).sort((a, b) => a[2] - b[2]),
    [[ids.Alice, ids.Blaire, 400, localDate, 'INR'], [ids.Alice, ids.Blaire, 600, localDate, 'INR']]);
  assert.equal(settled.ledgers.INR.spending, 4000);
  assert.deepEqual(Object.values(settled.ledgers.INR.balances), [0, 0, 0]);
  const deleteRepayment = alice.getByRole('button', { name: 'Delete repayment' });
  for (const remaining of [1, 0]) {
    await deleteRepayment.first().click();
    await dialog.getByRole('button', { name: 'Confirm deletion' }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal((await ledger()).repayments.length, remaining);
  }
  await visible(suggestions.getByText('Alice pays Blaire ₹10.00', { exact: true }));
  await record.click();
  await dialog.getByRole('button', { name: 'Confirm payment' }).click();
  await visible(alice.getByText('Everyone is settled up.'));
  const final = await ledger(blaire);
  assert.deepEqual(final.repayments.map(({ from, to, amount }) => [from, to, amount]), [[ids.Alice, ids.Blaire, 1000]]);
  assert.deepEqual(final.ledgers.INR, settled.ledgers.INR);

  await backToGroup(alice);
  await expense(alice, { title: 'Shared taxi', total: '15', payer: {}, participant: { Alice: '2', Blaire: '1' }, mode: 'shares' });
  await visible(alice.getByText('Shared taxi', { exact: true }));
  await expenseDetails(alice, 'Shared taxi');
  await alice.getByRole('button', { name: 'Use this split by default' }).click();
  await visible(alice.getByText('Default split saved.'));
  await openExpense();
  assert.deepEqual(await visibleFields(), ['title', 'total', 'date', 'included', 'share', 'included', 'share', 'included']);
  await dialog.getByLabel('Expense name').fill('Airport taxi');
  await dialog.getByLabel('Total amount').fill('18');
  await save.click();
  await visible(alice.getByText('Airport taxi', { exact: true }));
  const taxi = (await ledger(casey)).expenses.find(entry => entry.title === 'Airport taxi');
  assert.equal(taxi.mode, 'shares');
  assert.deepEqual(Object.fromEntries(taxi.allocations.map(({ user, amount }) => [user, amount])),
    { [ids.Alice]: 1200, [ids.Blaire]: 600 });

}

async function expenseIconsFlow() {
  const { page } = await register('Alice', 390);
  const { page: friend } = await register('Blaire', 375);
  const url = await group(page, 'Trip expenses');
  await invite(page, friend, 'Trip expenses');
  const ledger = async () => {
    const response = await friend.request.get(url.replace('/groups/', '/api/groups/'));
    assert.equal(response.status(), 200);
    return response.json();
  };
  const summary = title => page.getByLabel('Details for ' + title, { exact: true });
  const dialog = page.getByRole('dialog');
  const cases = [
    ['Airport taxi', 'Food & Drink', 'food'],
    ['Train tickets', undefined, 'transport'],
    ['Wi-Fi bill', 'Miscellaneous', 'utilities'],
    ['Vegas showcase', undefined, 'receipt'],
    ['Hotel room', undefined, 'lodging']
  ];
  await page.getByRole('button', { name: 'Add expense', exact: true }).click();
  await dialog.getByLabel('Expense name').fill('Invalid taxi');
  await dialog.getByRole('button', { name: 'Save expense' }).click();
  await visible(dialog.getByRole('alert'));
  assert.deepEqual((await ledger()).expenses, []);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();

  for (const [title, category] of cases) {
    await expense(page, { title, category, total: '19.99', payer: {}, participant: { Alice: '', Blaire: '' } });
    await visible(summary(title));
  }
  const { expenses } = await ledger();
  assert.equal(expenses.length, cases.length);
  for (const [title, category] of cases) {
    const entry = expenses.find(entry => entry.title === title);
    assert.equal(entry.category, category ?? 'Uncategorized');
    assert.equal(entry.total, 1999);
  }

  for (const width of [375, 390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.reload();
    for (const [title, , kind] of cases) {
      const row = summary(title);
      const icon = row.locator('.expense-icon.icon-' + kind);
      await visible(icon);
      assert.equal(await icon.getAttribute('aria-hidden'), 'true');
      await visible(icon.locator('svg path').first());
      await visible(row.getByText(/paid.*19\.99/));
      await visible(row.getByText('You lent'));
      assert.ok((await row.boundingBox()).height >= 44);
    }
    await fit(page);
    const row = summary('Airport taxi');
    await page.keyboard.press('Tab');
    await row.focus();
    assert.equal(await row.evaluate(el => getComputedStyle(el).outlineStyle), 'solid');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    assert.notEqual(await row.evaluate(el => getComputedStyle(el).transitionDuration), '0s');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await row.evaluate(el => getComputedStyle(el).transitionDuration), '0s');
    if (process.env.FAIRSHARE_SCREENSHOTS) {
      await mkdir(process.env.FAIRSHARE_SCREENSHOTS, { recursive: true });
      await page.screenshot({ path: join(process.env.FAIRSHARE_SCREENSHOTS, 'expense-icons-' + width + '.png') });
    }
    await page.keyboard.press('Enter');
    await visible(page.getByRole('button', { name: 'Edit Airport taxi' }));
    await fit(page);
  }
  const original = expenses.find(entry => entry.title === 'Airport taxi');
  await page.getByRole('button', { name: 'Edit Airport taxi' }).click();
  await disclose(page, 'More options');
  await dialog.getByLabel('Category', { exact: true }).fill('');
  await dialog.getByRole('button', { name: 'Save expense' }).click();
  await visible(summary('Airport taxi').locator('.icon-transport'));
  const edited = (await ledger()).expenses.find(entry => entry.id === original.id);
  assert.equal(edited.category, 'Uncategorized');
  for (const field of ['total', 'allocations', 'payers']) assert.deepEqual(edited[field], original[field]);
  if (await page.getByRole('button', { name: 'Delete Airport taxi' }).isHidden()) await summary('Airport taxi').click();
  await page.getByRole('button', { name: 'Delete Airport taxi' }).click();
  await dialog.getByRole('button', { name: 'Delete expense', exact: true }).click();
  await summary('Airport taxi').waitFor({ state: 'detached' });
  assert.deepEqual((await ledger()).expenses.map(entry => entry.id).sort(),
    expenses.filter(entry => entry.id !== original.id).map(entry => entry.id).sort());
}

async function advancedSplitRendererFlow() {
  const { page } = await register('Alice', 390);
  const { page: friend } = await register('Blaire');
  const name = 'Uneven weekend';
  const url = await group(page, name);
  await invite(page, friend, name);
  const ledger = async () => {
    const response = await friend.request.get(url.replace('/groups/', '/api/groups/'));
    assert.equal(response.status(), 200);
    return response.json();
  };

  assert.ok(await page.evaluate(() => performance.getEntriesByType('resource')
    .some(entry => new URL(entry.name).pathname === '/expense-split-view.js' && entry.responseStatus === 200)),
  'The browser loads the dedicated split renderer.');

  const title = 'Picnic groceries';
  const entry = page.getByRole('dialog');
  const mode = entry.getByLabel('Split method');
  const rows = entry.getByRole('group', { name: 'Item', exact: true });
  const save = () => entry.getByRole('button', { name: 'Save expense' }).click();
  await page.getByRole('button', { name: 'Add expense', exact: true }).click();
  await visible(entry.getByLabel(/^Date\b/));
  for (const person of ['Alice', 'Blaire']) {
    const participant = entry.getByRole('checkbox', { name: 'Include ' + person });
    await visible(participant);
    assert.ok(await participant.isChecked());
  }
  assert.ok(await mode.isHidden());
  await disclose(page, 'Change split');
  assert.equal(await mode.inputValue(), 'equal');
  await mode.selectOption({ label: 'Items' });
  await entry.getByLabel('Expense name').fill(title);
  await entry.getByLabel('Total amount').fill('30');
  await rows.first().getByLabel('Item name').fill('Bread');
  await rows.first().getByLabel('Item amount').fill('10');
  await save();
  await visible(entry.getByRole('alert').getByText('Choose who shares this item.'));
  assert.deepEqual((await ledger()).expenses, []);

  await rows.first().getByRole('checkbox', { name: 'Alice' }).check();
  await entry.getByRole('button', { name: 'Add item' }).click();
  await rows.last().getByRole('button', { name: 'Remove item' }).click();
  assert.equal(await rows.count(), 1);
  await entry.getByRole('button', { name: 'Add item' }).click();
  await rows.last().getByLabel('Item name').fill('Fruit');
  await rows.last().getByLabel('Item amount').fill('20');
  await rows.last().getByRole('checkbox', { name: 'Blaire' }).check();
  await fit(page);
  await save();
  await visible(page.getByLabel('Details for ' + title));

  const { members, expenses } = await ledger();
  assert.equal(expenses.length, 1);
  const names = Object.fromEntries(members.map(({ id, name }) => [id, name]));
  assert.equal(expenses[0].mode, 'itemized');
  assert.deepEqual(Object.fromEntries(expenses[0].allocations.map(({ user, amount }) => [names[user], amount])),
    { Alice: 1000, Blaire: 2000 });

  await page.reload();
  await expenseDetails(page, title);
  const split = page.locator('.expense-details dt').getByText('Saved shares', { exact: true }).locator('xpath=following-sibling::dd[1]');
  await visible(split.getByText('Alice · 10.00 INR', { exact: true }));
  await visible(split.getByText('Blaire · 20.00 INR', { exact: true }));
  await page.getByRole('button', { name: 'Edit ' + title }).click();
  await disclose(page, 'Change split');
  assert.equal(await mode.inputValue(), 'itemized');
  assert.deepEqual(await rows.getByLabel('Item name').evaluateAll(inputs => inputs.map(input => input.value)), ['Bread', 'Fruit']);
  assert.deepEqual(await rows.getByLabel('Item amount').evaluateAll(inputs => inputs.map(input => Number(input.value))), [10, 20]);
  assert.ok(await rows.first().getByRole('checkbox', { name: 'Alice' }).isChecked());
  assert.ok(await rows.last().getByRole('checkbox', { name: 'Blaire' }).isChecked());
  await fit(page);
  await entry.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Delete ' + title }).click();
  await page.getByRole('button', { name: 'Delete expense', exact: true }).click();
  await visible(page.getByText('No expenses yet.'));
  assert.deepEqual((await ledger()).expenses, []);
}

async function expenseContextFlow() {
  const { page } = await register('Alice', 390);
  const { page: friend } = await register('Blaire');
  const { page: third } = await register('Casey');
  const name = 'Weekend away';
  const url = await group(page, name);
  await invite(page, friend, name);
  await invite(page, third, name);
  const ledger = async () => {
    const response = await friend.request.get(url.replace('/groups/', '/api/groups/'));
    assert.equal(response.status(), 200);
    return response.json();
  };
  const entry = page.getByRole('dialog');
  const add = () => page.getByRole('button', { name: 'Add expense', exact: true }).click();
  const save = () => entry.getByRole('button', { name: 'Save expense' }).click();
  const title = entry.getByLabel('Expense name');
  const total = entry.getByLabel('Total amount');
  const date = entry.getByLabel(/^Date\b/);
  const split = entry.getByLabel('Split method');
  const include = name => entry.getByRole('checkbox', { name: 'Include ' + name });
  const people = ['Alice', 'Blaire', 'Casey'];
  await add();
  await visible(date);
  const today = await page.evaluate(() => new Date().toLocaleDateString('sv-SE'));
  assert.equal(await date.inputValue(), today);
  assert.equal(await entry.locator('[data-expense-date], time').count(), 0);
  assert.equal(await entry.locator('details[open]').count(), 0);
  await visible(entry.getByText('Paid by you · Split equally with 3 people'));
  assert.ok(await split.isHidden());
  for (const person of people) {
    await visible(include(person));
    assert.ok(await include(person).isChecked());
  }
  await fit(page);
  if (process.env.FAIRSHARE_SCREENSHOTS) {
    await mkdir(process.env.FAIRSHARE_SCREENSHOTS, { recursive: true });
    await page.screenshot({ path: join(process.env.FAIRSHARE_SCREENSHOTS, 'expense-context-390.png') });
  }
  await title.fill('Train tickets');
  await total.fill('30.01');
  await save();
  await visible(page.getByText('Train tickets', { exact: true }));
  const { members, expenses: [first] } = await ledger();
  const ids = Object.fromEntries(members.map(({ name, id }) => [name, id]));
  assert.equal(first.date, today);
  assert.equal(first.mode, 'equal');
  assert.equal(first.creatorId, ids.Alice);
  assert.deepEqual(first.payers, [{ user: ids.Alice, amount: 3001 }]);
  assert.deepEqual(first.allocations.map(share => share.user).sort(), Object.values(ids).sort());
  assert.deepEqual(first.allocations.map(share => share.amount).sort(), [1000, 1000, 1001]);
  await expenseDetails(page, 'Train tickets');
  const details = page.locator('details[open]').filter({ has: page.getByLabel('Details for Train tickets') });
  await visible(details.getByText('Saved shares', { exact: true }));
  for (const { user, amount } of first.allocations) {
    const person = members.find(member => member.id === user);
    await visible(details.getByText(`${person.name} · ${(amount / 100).toFixed(2)} INR`, { exact: true }));
  }
  await fit(page);

  await add();
  await title.fill('Coffee');
  await total.fill('12');
  await date.fill('2026-10-19');
  for (const person of people) await include(person).uncheck();
  await save();
  await visible(entry.getByRole('alert').getByText('Choose at least one participant.'));
  assert.equal(await include('Alice').getAttribute('aria-invalid'), 'true');
  assert.equal(await entry.locator('details[open]').count(), 0);
  assert.deepEqual((await ledger()).expenses, [first]);
  await include('Blaire').check();
  await save();
  await visible(page.getByText('Coffee', { exact: true }));
  let coffee = (await ledger()).expenses.find(expense => expense.title === 'Coffee');
  assert.equal(coffee.date, '2026-10-19');
  assert.deepEqual(coffee.allocations, [{ user: ids.Blaire, amount: 1200 }]);

  for (const [mode, values, amounts] of [
    ['percentage', ['25', '75'], [300, 900]],
    ['shares', ['1', '2'], [400, 800]],
    ['exact', ['5', '7'], [500, 700]]
  ]) {
    await expenseDetails(page, 'Coffee');
    await page.getByRole('button', { name: 'Edit Coffee' }).click();
    assert.equal(await date.inputValue(), coffee.date);
    assert.ok(await include('Blaire').isChecked());
    assert.ok(await split.isHidden());
    await include('Alice').check();
    await disclose(page, 'Change split');
    await split.selectOption(mode);
    await entry.locator('summary').filter({ hasText: /^Change split$/ }).click();
    assert.ok(await split.isHidden());
    for (const [index, person] of people.slice(0, 2).entries()) {
      await entry.getByLabel(new RegExp('Share for ' + person)).fill(values[index]);
    }
    await save();
    await entry.waitFor({ state: 'hidden' });
    const edited = (await ledger()).expenses.find(expense => expense.id === coffee.id);
    assert.equal(edited.mode, mode);
    assert.equal(edited.date, coffee.date);
    assert.deepEqual(edited.payers, coffee.payers);
    assert.deepEqual(Object.fromEntries(edited.allocations.map(({ user, amount }) => [user, amount])),
      { [ids.Alice]: amounts[0], [ids.Blaire]: amounts[1] });
    coffee = edited;
  }

  for (const width of [375, 390, 1280]) {
    const height = width === 1280 ? 900 : 460;
    await page.setViewportSize({ width, height });
    await add();
    await total.focus();
    await fit(page);
    for (const button of await entry.locator('.actions button').all()) {
      assert.ok(await button.evaluate(element => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return height >= 44 && y >= 0 && y + height <= innerHeight &&
          element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      }));
    }
    await title.fill('Discarded draft');
    await entry.getByRole('button', { name: 'Cancel', exact: true }).click();
  }
  await expenseDetails(page, 'Coffee');
  await page.getByRole('button', { name: 'Delete Coffee' }).click();
  await entry.getByRole('button', { name: 'Delete expense' }).click();
  await entry.waitFor({ state: 'hidden' });
  assert.deepEqual((await ledger()).expenses, [first]);

  await page.getByRole('link', { name: 'Totals', exact: true }).click();
  await visible(reportRow(page, 'Group spending').getByText('₹30.01', { exact: true }));
  await disclose(page, 'Breakdowns');
  const matching = page.getByRole('table', { name: 'Matching expenses' });
  assert.equal(await matching.getByRole('row').count(), 2);
  for (const width of [375, 390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await fit(page);
  }
  await matching.getByRole('link', { name: 'Train tickets' }).click();
  await visible(page.getByRole('button', { name: 'Edit Train tickets' }));
}

async function expenseFeedbackFlow() {
  const { page: alice } = await register('Alice', 390);
  const { page: blaire } = await register('Blaire');
  const { page: casey } = await register('Casey');
  const url = await group(alice, 'Expense feedback');
  await invite(alice, blaire, 'Expense feedback');
  await invite(alice, casey, 'Expense feedback');
  const path = url.replace('/groups/', '/api/groups/');
  const ledger = async (page = alice) => {
    const response = await page.request.get(path);
    assert.equal(response.status(), 200);
    return response.json();
  };
  const open = async page => {
    await page.getByRole('button', { name: 'Add expense', exact: true }).click();
    await fit(page);
  };
  const save = page => page.getByRole('button', { name: 'Save expense' }).click();
  const include = (page, name) => page.getByLabel('Include ' + name, { exact: true });
  const amount = (page, name) => page.locator('[name^="share:"]').and(page.getByLabel(new RegExp('Share for ' + name)));
  await open(alice);
  const dialog = alice.getByRole('dialog');
  assert.ok(await dialog.getByLabel('Split method').isHidden());
  assert.equal(await dialog.getByLabel('Split method').inputValue(), 'equal');
  for (const member of ['Alice', 'Blaire', 'Casey']) {
    await visible(include(alice, member));
    assert.ok(await include(alice, member).isChecked());
    assert.ok(await amount(alice, member).isHidden());
  }
  const requiredLabelsFit = async fields => {
    for (const width of [390, 1280]) {
      await alice.setViewportSize({ width, height: 900 });
      await fit(alice);
      for (const field of fields) {
        const control = dialog.locator('[name="' + field + '"]');
        assert.equal(await control.getAttribute('required'), '');
        const marker = await control.evaluate(element => {
          const label = element.labels[0];
          const mark = label.querySelector('.required-mark');
          if (!mark) return null;
          const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
          let caption;
          for (let node = walker.nextNode(); node && !mark.contains(node); node = walker.nextNode()) {
            if (node.textContent.trim()) caption = node;
          }
          const lastCharacter = caption.textContent.trimEnd().length - 1;
          const range = new Range();
          range.setStart(caption, lastCharacter);
          range.setEnd(caption, lastCharacter + 1);
          const text = range.getBoundingClientRect();
          const star = mark.getBoundingClientRect();
          const sameLine = star.left >= text.right && star.bottom > text.top && star.top < text.bottom;
          return [mark.textContent, getComputedStyle(mark).color, mark.getAttribute('aria-hidden'), sameLine];
        });
        assert.deepEqual(marker, ['*', 'rgb(255, 171, 153)', 'true', true], field + ' at ' + width + ' px');
      }
    }
    await alice.setViewportSize({ width: 390, height: 900 });
  };
  await requiredLabelsFit(['title', 'total', 'date']);
  await disclose(alice, 'Change split');
  await dialog.getByLabel('Split method').selectOption('itemized');
  await requiredLabelsFit(['item-title', 'item-amount']);
  await dialog.getByLabel('Split method').selectOption('equal');
  await dialog.getByText('Change split', { exact: true }).click();
  assert.equal(await dialog.locator('[name="category"]').getAttribute('required'), null);
  assert.ok(await dialog.getByLabel('Paid by Alice').isHidden());
  assert.ok(await dialog.getByLabel('Repeat', { exact: true }).isHidden());
  assert.ok(await dialog.getByLabel('Receipt image').isHidden());
  await disclose(alice, 'Change expense details');
  await disclose(alice, 'Payers');
  assert.equal(await dialog.getByLabel('Paid by Alice').getAttribute('required'), null);
  await dialog.getByLabel('Expense name').fill('Shared ride');
  await dialog.getByLabel('Total amount').fill('20.01');
  await include(alice, 'Casey').uncheck();
  await visible(dialog.getByText('You pay ₹20.01', { exact: true }));
  await dialog.getByLabel('Paid by Blaire').fill('5');
  await visible(dialog.getByText('Blaire pays ₹5.00 · You pay ₹15.01', { exact: true }));
  await dialog.getByLabel('Paid by Blaire').clear();
  await dialog.getByText('Change expense details', { exact: true }).click();
  await include(alice, 'Alice').uncheck();
  await include(alice, 'Blaire').uncheck();
  await save(alice);
  await visible(dialog.getByRole('alert').getByText('Choose at least one participant.'));
  assert.deepEqual((await ledger()).expenses, []);
  await include(alice, 'Alice').check();
  await include(alice, 'Blaire').check();
  await save(alice);
  await visible(alice.getByText('Shared ride', { exact: true }));
  const { members, expenses: [ride] } = await ledger(blaire);
  const ids = Object.fromEntries(members.map(({ name, id }) => [name, id]));
  assert.deepEqual(ride.payers, [{ user: ids.Alice, amount: 2001 }]);
  assert.deepEqual(ride.allocations.map(({ user }) => user).sort(), [ids.Alice, ids.Blaire].sort());
  assert.deepEqual(ride.allocations.map(({ amount }) => amount).sort(), [1000, 1001]);

  for (const [mode, label, invalid, values, error, expected] of [
    ['percentage', 'Percentage', '59', ['60', '40'], 'Percentages must add up to 100%.', [600, 400]],
    ['shares', 'Units', '0', ['2', '1'], 'Enter positive whole shares.', [667, 333]],
    ['exact', 'Exact amounts', '5', ['6', '4'], 'Exact shares must add up to the total.', [600, 400]]
  ]) {
    await open(alice);
    await dialog.getByLabel('Expense name').fill(label);
    await dialog.getByLabel('Total amount').fill('10');
    await disclose(alice, 'Change split');
    await dialog.getByLabel('Split method').selectOption({ label });
    await include(alice, 'Casey').uncheck();
    assert.ok(await amount(alice, 'Casey').isHidden());
    await requiredLabelsFit([await amount(alice, 'Alice').getAttribute('name')]);
    await amount(alice, 'Alice').fill(invalid);
    await amount(alice, 'Blaire').fill(values[1]);
    await save(alice);
    await visible(dialog.getByRole('alert').getByText(error, { exact: true }));
    assert.ok(!(await ledger()).expenses.some(entry => entry.title === label));
    await amount(alice, 'Alice').fill(values[0]);
    await fit(alice);
    await save(alice);
    await visible(alice.getByRole('list', { name: 'Expenses' }).getByText(label, { exact: true }));
    const entry = (await ledger(casey)).expenses.find(entry => entry.title === label);
    assert.equal(entry.mode, mode);
    assert.deepEqual(entry.payers, [{ user: ids.Alice, amount: 1000 }]);
    assert.deepEqual(Object.fromEntries(entry.allocations.map(({ user, amount }) => [user, amount])),
      { [ids.Alice]: expected[0], [ids.Blaire]: expected[1] });
  }
  for (const title of ['Shared ride', 'Percentage', 'Units', 'Exact amounts']) {
    await expenseDetails(alice, title);
    await alice.getByRole('button', { name: 'Delete ' + title, exact: true }).click();
    await alice.getByRole('button', { name: 'Delete expense', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    await alice.locator('ul[aria-label="Expenses"]').getByText(title, { exact: true }).waitFor({ state: 'detached' });
  }
  for (const [page, title, member, total, currency] of [
    [blaire, 'Lunch', 'Alice', '20', 'INR'], [casey, 'Parking', 'Blaire', '10', 'INR'],
    [alice, 'Snacks', 'Casey', '10', 'INR'], [alice, 'Cab', 'Blaire', '7', 'USD']
  ]) {
    await page.goto(url);
    await open(page);
    const form = page.getByRole('dialog');
    await form.getByLabel('Expense name').fill(title);
    await disclose(page, 'Change expense details');
    await form.getByLabel('Expense currency').selectOption(currency);
    await form.getByLabel('Total amount').fill(total);
    for (const name of ['Alice', 'Blaire', 'Casey']) if (name !== member) await include(page, name).uncheck();
    await save(page);
    await visible(page.getByText(title, { exact: true }));
  }
  await settle(alice);
  const suggestions = alice.getByRole('list', { name: 'Suggested repayments' });
  await visible(suggestions.getByText('Alice pays Blaire ₹10.00', { exact: true }));
  assert.equal(await suggestions.getByRole('listitem').count(), 1);
  const before = await ledger();
  assert.deepEqual(before.repayments, []);
  await suggestions.getByRole('button', { name: 'Record payment' }).click();
  await visible(dialog.getByText('Alice pays Blaire ₹10.00', { exact: true }));
  assert.ok(await dialog.getByLabel('Repayment amount').isHidden());
  await disclose(alice, 'Change details');
  assert.equal(await dialog.getByLabel('Paid by', { exact: true }).inputValue(), ids.Alice);
  assert.equal(await dialog.getByLabel('Paid to', { exact: true }).inputValue(), ids.Blaire);
  assert.equal(await dialog.getByLabel('Repayment currency').inputValue(), 'INR');
  assert.equal(await dialog.getByLabel('Repayment amount').inputValue(), '10.00');
  assert.deepEqual((await ledger()).repayments, []);
  await dialog.getByRole('button', { name: 'Confirm payment' }).click();
  await visible(alice.getByText('Everyone is settled up.'));
  const settled = await ledger(blaire);
  assert.equal(settled.repayments.length, 1);
  assert.deepEqual(settled.ledgers.INR.balances, { [ids.Alice]: 0, [ids.Blaire]: 0, [ids.Casey]: 0 });
  assert.equal(settled.ledgers.INR.spending, 4000);
  assert.deepEqual(settled.ledgers.USD, before.ledgers.USD);
  await alice.getByLabel('Balance currency').selectOption('USD');
  await visible(suggestions.getByText(/Blaire pays Alice.*7\.00/));
  const deleteRepayment = alice.getByRole('button', { name: 'Delete repayment' });
  await deleteRepayment.click();
  await alice.getByRole('button', { name: 'Confirm deletion' }).click();
  await deleteRepayment.waitFor({ state: 'detached' });
  await alice.getByRole('combobox', { name: 'Balance currency' }).selectOption('INR');
  await visible(suggestions.getByText('Alice pays Blaire ₹10.00', { exact: true }));
  assert.deepEqual((await ledger(casey)).repayments, []);
  await fit(alice);
}

async function expenseDraftRetryFlow() {
  const { page: alice } = await register('Alice', 390);
  const { page: blaire } = await register('Blaire');
  const { page: casey } = await register('Casey');
  const url = await group(alice, 'Expense draft retry');
  await invite(alice, blaire, 'Expense draft retry');
  await invite(alice, casey, 'Expense draft retry');
  const path = url.replace('/groups/', '/api/groups/');
  const ledger = async () => {
    const response = await blaire.request.get(path);
    assert.equal(response.status(), 200);
    return response.json();
  };
  const { members } = await ledger();
  const ids = Object.fromEntries(members.map(({ name, id }) => [name, id]));
  const dialog = alice.getByRole('dialog');
  const save = dialog.getByRole('button', { name: 'Save expense', exact: true });
  let expenseId;

  for (const [edit, title, total, payer, participant, message] of [
    [false, 'Dinner', '20.01', { Alice: '15.01', Blaire: '5' }, { Alice: '12.01', Blaire: '8' },
      'Try saving the expense again.'],
    [true, 'Dinner corrected', '22.03', { Alice: '16.02', Blaire: '6.01' }, { Alice: '13.02', Casey: '9.01' },
      'Open a new tab to sign in, then try saving again.']
  ]) {
    const before = (await ledger()).expenses;
    if (edit) {
      await expenseDetails(alice, 'Dinner');
      await alice.getByRole('button', { name: 'Edit Dinner', exact: true }).click();
    }
    const savePath = path + '/expenses' + (edit ? '/' + expenseId : '');
    let failed;
    await alice.route(savePath, async route => {
      failed = route.request();
      await route.fulfill(edit ? { status: 401, json: { error: 'Sign in to continue.' } }
        : { status: 503, contentType: 'text/html', body: '<h1>Service unavailable</h1>' });
    }, { times: 1 });

    await expense(alice, { title, total, payer, participant, edit, mode: 'exact', category: 'Food', date: '2026-11-29' });
    const alert = dialog.getByRole('alert');
    await visible(alert.getByText(message, { exact: true }));
    assert.equal(await save.evaluate(button => button.parentElement.previousElementSibling?.id), await alert.getAttribute('id'));
    assert.ok(await save.isEnabled());
    for (const [name, value] of Object.entries({ title, total, category: 'Food', mode: 'exact' })) {
      assert.equal(await dialog.locator('[name="' + name + '"]').inputValue(), value);
    }
    assert.equal(await dialog.getByLabel(/^Date\b/).inputValue(), '2026-11-29');
    for (const name of ['Alice', 'Blaire', 'Casey']) {
      assert.equal(await dialog.getByLabel('Paid by ' + name, { exact: true }).inputValue(), payer[name] ?? '');
      assert.equal(await dialog.getByLabel('Include ' + name, { exact: true }).isChecked(), Object.hasOwn(participant, name));
      const share = dialog.locator('[data-share="Share for ' + name + '"]');
      assert.equal(await share.isVisible(), Object.hasOwn(participant, name));
      if (Object.hasOwn(participant, name)) assert.equal(await share.inputValue(), participant[name]);
    }
    await fit(alice);
    assert.deepEqual((await ledger()).expenses, before);
    assert.ok(failed);
    const key = failed.headers()['idempotency-key'];
    assert.ok(key);
    assert.equal(failed.method(), edit ? 'PATCH' : 'POST');
    assert.equal(await dialog.locator('form').getAttribute('data-key'), key);
    await alice.route(savePath, async route => {
      assert.equal(route.request().method(), failed.method());
      assert.equal(route.request().headers()['idempotency-key'], key);
      assert.deepEqual(route.request().postDataJSON(), failed.postDataJSON());
      const response = await route.fetch();
      assert.ok(response.ok());
      assert.ok(await dialog.isVisible());
      assert.equal(await dialog.getByLabel('Expense name').inputValue(), title);
      await route.fulfill({ response });
    }, { times: 1 });
    await save.click();
    await dialog.waitFor({ state: 'hidden' });
    await visible(alice.getByRole('list', { name: 'Expenses' }).getByText(title, { exact: true }));
    const { expenses } = await ledger();
    assert.equal(expenses.length, 1);
    const [entry] = expenses;
    if (edit) assert.equal(entry.id, expenseId);
    expenseId = entry.id;
    assert.equal(entry.title, title);
    assert.equal(entry.total, edit ? 2203 : 2001);
    assert.equal(entry.mode, 'exact');
    assert.deepEqual(Object.fromEntries(entry.payers.map(({ user, amount }) => [user, amount])),
      { [ids.Alice]: edit ? 1602 : 1501, [ids.Blaire]: edit ? 601 : 500 });
    assert.deepEqual(Object.fromEntries(entry.allocations.map(({ user, amount }) => [user, amount])),
      edit ? { [ids.Alice]: 1302, [ids.Casey]: 901 } : { [ids.Alice]: 1201, [ids.Blaire]: 800 });
    await alice.setViewportSize({ width: 1280, height: 900 });
  }

  await alice.getByRole('button', { name: 'Add expense', exact: true }).click();
  assert.equal(await dialog.getByLabel('Expense name').inputValue(), '');
  assert.equal(await dialog.getByLabel('Total amount').inputValue(), '');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();

  await expenseDetails(alice, 'Dinner corrected');
  await alice.getByRole('button', { name: 'Delete Dinner corrected', exact: true }).click();
  await dialog.getByRole('button', { name: 'Delete expense', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual((await ledger()).expenses, []);
  await fit(alice);
}

async function collaborationFlow() {
  const { page: alice } = await register('Alice');
  const { page: blaire } = await register('Blaire', 390);
  const { page: casey } = await register('Casey');
  const { page: outsider } = await register('Dana');
  const url = await group(alice, 'Shared trip');
  await invite(alice, blaire, 'Shared trip');
  await invite(alice, casey, 'Shared trip');
  await expense(alice, { title: 'Bus', total: '20', payer: { Alice: '20' }, participant: { Casey: '' } });
  await visible(alice.getByText('Bus', { exact: true }));
  await casey.goto(url);
  await expenseDetails(casey, 'Bus');
  await casey.getByLabel('Comment').fill('Please check the fare.');
  await casey.getByText('Mention someone', { exact: true }).click();
  await casey.getByLabel('Mention Blaire').check();
  await casey.getByRole('button', { name: 'Post comment' }).click();
  await visible(casey.getByText('Please check the fare.', { exact: true }));
  await blaire.getByRole('link', { name: 'Activity' }).click();
  await visible(blaire.getByText('Casey mentioned you on Bus'));
  await fit(blaire);
  await blaire.getByRole('button', { name: 'Open expense' }).click();
  await visible(blaire.getByText('Please check the fare.', { exact: true }));
  await alice.reload();
  await expenseDetails(alice, 'Bus');
  await visible(alice.getByText('Please check the fare.', { exact: true }));
  await outsider.goto(url);
  await visible(outsider.getByText('Join this group to view its expenses.'));
  assert.equal((await outsider.request.post(url.replace('/groups/', '/api/groups/') + '/invites', { data: {} })).status(), 403);
}

async function receiptFlow() {
  const { page: alice } = await register('Alice', 390);
  await group(alice, 'Receipt trip');
  assert.ok(await alice.evaluate(() => performance.getEntriesByName(
    new URL('/receipt-client.js', location.href).href
  ).length), 'The expense screen loads its receipt client module');
  await alice.getByRole('button', { name: 'Add expense', exact: true }).click();
  await disclose(alice, 'More options');
  await disclose(alice, 'Receipt');
  await alice.getByRole('button', { name: 'Scan receipt' }).click();
  await visible(alice.getByText('Choose a PNG or JPEG up to 5 MB.'));
  await alice.getByLabel('Receipt image').setInputFiles({
    name: 'invalid.png', mimeType: 'image/png', buffer: Buffer.from('Invalid image')
  });
  await alice.getByRole('button', { name: 'Scan receipt' }).click();
  await visible(alice.getByText('Choose a PNG or JPEG receipt.'));
  await alice.getByLabel('Receipt image').setInputFiles('tests/fixtures/market-receipt.png');
  await alice.getByRole('button', { name: 'Scan receipt' }).click();
  await visible(alice.getByText('Review the scanned fields before saving.'));
  assert.equal(await alice.getByLabel('Total amount').inputValue(), '12.50');
  await alice.getByLabel('Expense name').fill('Market lunch');
  await alice.getByLabel(/^Date\b/).fill('2025-01-14');
  await disclose(alice, 'Change expense details');
  await disclose(alice, 'Payers');
  await alice.getByLabel('Paid by Alice').fill('12.50');
  const items = alice.getByRole('group', { name: 'Item', exact: true });
  assert.equal(await items.count(), 2);
  await items.first().getByLabel('Item name').fill('Sourdough');
  await alice.getByRole('button', { name: 'Add item' }).click();
  assert.equal(await items.count(), 3);
  await items.last().getByRole('button', { name: 'Remove item' }).click();
  assert.equal(await items.count(), 2);
  for (const item of await items.all()) await item.getByLabel('Alice', { exact: true }).check();
  await fit(alice);
  await alice.getByRole('button', { name: 'Save expense' }).click();
  await visible(alice.getByText('Market lunch', { exact: true }));
  await expenseDetails(alice, 'Market lunch');
  const attachment = alice.getByRole('link', { name: 'View receipt' });
  await visible(attachment);
  const receiptUrl = new URL(await attachment.getAttribute('href'), target).href;
  assert.equal((await alice.request.get(receiptUrl)).status(), 200);
  assert.equal((await fetch(receiptUrl)).status, 401);
  await alice.getByRole('button', { name: 'Edit Market lunch' }).click();
  await disclose(alice, 'Change split');
  await visible(alice.getByLabel('Item name').first());
  assert.equal(await alice.getByLabel('Item name').first().inputValue(), 'Sourdough');
  assert.equal(await alice.getByLabel(/^Date\b/).inputValue(), '2025-01-14');
  assert.equal(await items.first().getByLabel('Alice', { exact: true }).isChecked(), true);
  await alice.getByRole('button', { name: 'Cancel', exact: true }).click();
  await alice.getByRole('button', { name: 'Add expense', exact: true }).click();
  await disclose(alice, 'More options');
  await disclose(alice, 'Receipt');
  await alice.getByLabel('Receipt image').setInputFiles('tests/fixtures/blank-receipt.png');
  await alice.getByRole('button', { name: 'Scan receipt' }).click();
  await visible(alice.getByText('Enter the receipt items by hand.'));
  await visible(alice.getByLabel('Item name'));
  await alice.getByLabel('Expense name').fill('Manual lunch');
  await alice.getByLabel('Total amount').fill('5.00');
  await disclose(alice, 'Change expense details');
  await disclose(alice, 'Payers');
  await alice.getByLabel('Paid by Alice').fill('5.00');
  await alice.getByLabel('Item name').fill('Soup');
  await alice.getByLabel('Item amount').fill('5.00');
  await items.getByLabel('Alice', { exact: true }).check();
  await fit(alice);
  await alice.getByRole('button', { name: 'Save expense' }).click();
  await visible(alice.getByText('Manual lunch', { exact: true }));
  await expenseDetails(alice, 'Manual lunch');
  await alice.getByRole('button', { name: 'Edit Manual lunch' }).click();
  assert.equal(await alice.getByLabel('Item name').inputValue(), 'Soup');
  await disclose(alice, 'More options');
  await disclose(alice, 'Receipt');
  await visible(alice.getByText('Receipt attached.'));
}

async function receiptBenchmarkFlow() {
  const fixtures = new URL('./fixtures/receipts/', import.meta.url);
  const expected = JSON.parse(await readFile(new URL('expected.json', fixtures), 'utf8'));
  const health = await fetch(target + '/healthz');
  assert.equal(health.status, 200);
  const { commit } = await health.json();
  assert.match(commit, /^[a-f0-9]{40}([a-f0-9]{24})?$/);

  const { page } = await register('Benchmark', 390);
  await group(page, 'Receipt benchmark');
  const scans = [];
  for (const receipt of expected) {
    await page.getByRole('button', { name: 'Add expense', exact: true }).click();
    await disclose(page, 'More options');
    await disclose(page, 'Receipt');
    const bytes = await readFile(new URL(receipt.image, fixtures));
    await page.getByLabel('Receipt image').setInputFiles({
      name: receipt.image, mimeType: 'image/png', buffer: bytes
    });
    const responsePromise = page.waitForResponse(response =>
      response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/receipts'));
    await page.getByRole('button', { name: 'Scan receipt' }).click();
    const response = await responsePromise;
    assert.equal(response.status(), 201, receipt.image);
    assert.equal(response.headers()['x-fairshare-commit'], commit, receipt.image);
    const { id, fields: extracted } = await response.json();
    assert.ok(extracted === null || Array.isArray(extracted?.items), receipt.image);
    await visible(page.getByText(extracted === null
      ? 'Enter the receipt items by hand.' : 'Review the scanned fields before saving.'));
    const attachment = await page.request.get(response.url() + '/' + id);
    assert.equal(attachment.status(), 200, receipt.image);
    assert.deepEqual(await attachment.body(), bytes, receipt.image);
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    scans.push({ expected: receipt, extracted });
  }
  console.log(JSON.stringify({ commit, ...scoreReceipts(scans) }));
}

async function currencyFlow(checkDetails = false) {
  const { page: alice } = await register('Alice', 390);
  const { page: blaire } = await register('Blaire', checkDetails ? 390 : 1280);
  const url = await group(alice, 'Currency trip');
  await invite(alice, blaire, 'Currency trip');
  const draft = { title: 'Euro ride', total: '10.01', payer: { Alice: '10.01' }, participant: { Blaire: '' }, currency: 'EUR' };
  await expense(alice, draft);
  await visible(alice.getByText('Euro ride', { exact: true }));
  if (checkDetails) {
    await blaire.goto(url);
    await expenseDetails(blaire, draft.title);
    await visible(blaire.getByText('Blaire · 10.01 EUR', { exact: true }));
    assert.equal(await blaire.getByText(/Original amount|Converted amount|Exchange rate/).count(), 0);
    await fit(blaire);
  }
  await settle(alice);
  await alice.getByLabel('Balance currency').selectOption('EUR');
  await visible(alice.getByRole('list', { name: 'Suggested repayments' }).getByText(/Blaire pays Alice.*10.01/));
  const ledgerUrl = url.replace('/groups/', '/api/groups/');
  const conversionsUrl = ledgerUrl + '/conversions';
  const choice = { from: 'EUR', to: 'INR', rate: '90.125', source: 'Exchange receipt', date: '2026-11-30', confirmed: true };
  const overflow = await alice.request.post(conversionsUrl, { data: { ...choice, rate: '999999999' } });
  assert.equal(overflow.status(), 400);
  assert.deepEqual(await overflow.json(), { error: 'The converted amount exceeds the ledger limit.' });
  const unchanged = await (await alice.request.get(ledgerUrl)).json();
  assert.deepEqual(unchanged.conversions, []);
  assert.equal(unchanged.ledgers.EUR.spending, 1001);
  await disclose(alice, 'More actions');
  await alice.getByRole('button', { name: 'Convert currency' }).click();
  await alice.getByLabel('From currency').selectOption('EUR');
  await alice.getByRole('dialog', { name: 'Convert currency' }).getByLabel('To currency').selectOption('INR');
  await alice.getByRole('button', { name: 'Get live rate' }).click();
  await visible(alice.getByText('Live rates are unavailable. Enter a rate from your source.'));
  await alice.getByLabel('Exchange rate').fill('90.125');
  await alice.getByLabel('Rate source').fill('Exchange receipt');
  await alice.getByLabel('Rate date').fill('2026-11-30');
  await alice.getByRole('button', { name: 'Preview conversion' }).click();
  await visible(alice.getByText(/Review the conversion/));
  await fit(alice);
  await alice.getByRole('button', { name: 'Confirm conversion' }).click();
  await visible(alice.getByRole('list', { name: 'Suggested repayments' }).getByText('Blaire pays Alice ₹902.15'));
  await blaire.goto(url);
  await expenseDetails(blaire, 'Euro ride');
  await visible(blaire.getByText('Blaire · 10.01 EUR', { exact: true }));
  await visible(blaire.getByText(/Original amount.*10.01/));
  await visible(blaire.getByText(/Exchange receipt.*90.125/));
  if (checkDetails) {
    await visible(blaire.getByText('Converted amount 902.15 INR', { exact: true }));
    await visible(blaire.getByText('Original amount 10.01 EUR', { exact: true }));
    await visible(blaire.getByText('Exchange receipt · Exchange rate 1 EUR = 90.125 INR · 30 Nov 2026', { exact: true }));
    await fit(blaire);
  }

  await backToGroup(alice);
  await expense(alice, { ...draft, title: 'Euro refund', total: '-10.01', payer: { Alice: '-10.01' } });
  await visible(alice.getByText('Euro refund', { exact: true }));
  const refundConversion = await alice.request.post(conversionsUrl, { data: choice });
  assert.equal(refundConversion.status(), 201);
  const settled = await (await blaire.request.get(ledgerUrl)).json();
  assert.equal(settled.ledgers.INR.spending, 0);
  assert.deepEqual(settled.ledgers.INR.suggestions, []);
  if (checkDetails) {
    await blaire.goto(url);
    await expenseDetails(blaire, 'Euro refund');
    await visible(blaire.getByText('Original amount -10.01 EUR', { exact: true }));
    await visible(blaire.getByText('Converted amount -902.15 INR', { exact: true }));
    await fit(blaire);
  }
}

async function reportingFlow() {
  const { page: alice } = await register('Alice');
  const { page: blaire } = await register('Blaire', 390);
  const url = await group(alice, 'Report trip');
  await invite(alice, blaire, 'Report trip');
  await expense(alice, { title: 'Lunch', total: '20', category: 'Meals', payer: { Alice: '20' }, participant: { Blaire: '' } });
  await visible(alice.getByText('Lunch', { exact: true }));
  await expenseDetails(alice, 'Lunch');
  await alice.getByRole('button', { name: 'Use this split by default' }).click();
  await visible(alice.getByText('Default split saved.'));
  await blaire.goto(url);
  await blaire.getByRole('button', { name: 'Add expense', exact: true }).click();
  assert.ok(await blaire.getByLabel('Include Blaire').isChecked());
  assert.ok(!await blaire.getByLabel('Include Alice').isChecked());
  await blaire.getByRole('button', { name: 'Cancel', exact: true }).click();
  await blaire.getByRole('link', { name: 'Totals' }).click();
  await visible(blaire.getByRole('heading', { name: 'Totals' }));
  assert.ok(await blaire.evaluate(() => performance.getEntriesByType('resource')
    .some(entry => new URL(entry.name).pathname === '/report-client.js' && entry.responseStatus === 200)),
  'The app serves the extracted report view module.');
  await fit(blaire);
  await disclose(blaire, 'Filters');
  await blaire.getByLabel('Person').selectOption({ label: 'Blaire' });
  await blaire.getByRole('combobox', { name: /Category/ }).selectOption('Meals');
  await blaire.getByLabel('Search expenses').fill('Lunch');
  await blaire.getByRole('button', { name: 'Apply filters' }).click();
  await blaire.waitForURL(/person=/);
  await disclose(blaire, 'Breakdowns');
  const people = blaire.getByRole('table', { name: 'People' });
  await visible(people.getByText('Blaire', { exact: true }));
  await visible(people.getByText('100%', { exact: true }));
  assert.equal(await people.getByText('Alice', { exact: true }).count(), 0);
  const paidAndShare = people.getByRole('row').filter({ has: blaire.getByRole('rowheader', { name: /^Blaire/ }) });
  await visible(paidAndShare.getByRole('cell', { name: /^₹0\.00/ }));
  await visible(paidAndShare.getByRole('cell', { name: /^₹20\.00/ }));
  assert.equal(await blaire.getByRole('region', { name: 'Report totals' }).count(), 0);
  const summary = blaire.getByRole('region', { name: 'Totals summary', exact: true });
  const spendingScope = 'INR · All time · Full cost of matching expenses Blaire paid toward or shared · Category: Meals · Title contains “Lunch”';
  await visible(summary.getByText(spendingScope, { exact: true }));
  await visible(summary.getByText('INR · All time · Sent by Blaire', { exact: true }));
  await visible(summary.getByText('INR · Current · Blaire', { exact: true }));
  await sharePercentage(blaire, '100% of spending on matching expenses', spendingScope);
  const primaryRows = ['Group spending', 'Recorded repayments', 'Amount owed'];
  await blaire.setViewportSize({ width: 1280, height: 900 });
  await fit(blaire);
  const desktopRows = await Promise.all(primaryRows.map(label => reportRow(blaire, label).boundingBox()));
  assert.ok(desktopRows.every(row => row.y === desktopRows[0].y));
  assert.ok(desktopRows[0].x < desktopRows[1].x && desktopRows[1].x < desktopRows[2].x);
  await blaire.setViewportSize({ width: 390, height: 900 });
  await fit(blaire);
  const mobileRows = await Promise.all(primaryRows.map(label => reportRow(blaire, label).boundingBox()));
  assert.ok(mobileRows.every(row => row.x === mobileRows[0].x));
  assert.ok(mobileRows[0].y < mobileRows[1].y && mobileRows[1].y < mobileRows[2].y);
  await visible(blaire.getByRole('table', { name: 'Categories' }).getByRole('rowheader', { name: 'Meals' }));
  assert.equal(await blaire.getByRole('table', { name: 'Months' }).locator('meter[value="2000"]').count(), 1);
  await blaire.getByLabel('From date').fill('2026-10-31');
  await blaire.getByLabel('To date').fill('2026-10-01');
  await blaire.getByRole('button', { name: 'Apply filters' }).click();
  await visible(blaire.getByRole('alert').getByText('Choose an end date on or after the start date.'));
  await blaire.getByLabel('From date').fill('');
  await blaire.getByLabel('To date').fill('');
  await blaire.getByLabel('Search expenses').fill('No such expense');
  await blaire.getByRole('button', { name: 'Apply filters' }).click();
  await blaire.waitForURL(/No\+such\+expense/);
  await blaire.locator('summary').filter({ hasText: /^Filters$/ }).click();
  assert.ok(await blaire.getByLabel('Search expenses').isHidden());
  const emptyShare = reportRow(blaire, 'Your share');
  await visible(emptyShare.getByText('₹0.00', { exact: true }));
  const sharedScope = 'INR · All time · Full cost of matching expenses Blaire paid toward or shared · Category: Meals · Title contains “No such expense”';
  const caption = summary.getByText(sharedScope, { exact: true });
  await visible(caption);
  const captionId = await caption.getAttribute('id');
  assert.ok(captionId);
  assert.equal(await emptyShare.getAttribute('aria-describedby'), captionId);
  assert.equal(await caption.count(), 1);
  assert.equal(await emptyShare.locator('small').count(), 0);
  assert.equal(await emptyShare.locator('.spending-ring').count(), 0);
  await disclose(blaire, 'Breakdowns');
  await visible(blaire.getByText('No matching expenses.').last());
  await blaire.goBack();
  await visible(blaire.locator('input[name=q][value=Lunch]'));
  await disclose(blaire, 'Breakdowns');
  await visible(blaire.getByRole('table', { name: 'Matching expenses' }).getByRole('link', { name: 'Lunch' }));
  await disclose(blaire, 'More actions');
  const csvLink = blaire.getByRole('link', { name: 'Export CSV' });
  const csv = await (await blaire.request.get(new URL(await csvLink.getAttribute('href'), target).href)).text();
  assert.match(csv, /Lunch/);
  await blaire.getByRole('button', { name: 'Import CSV' }).click();
  await blaire.getByLabel('CSV data').fill(csv);
  await blaire.getByRole('button', { name: 'Preview import' }).click();
  await visible(blaire.getByText('1 expense ready to import.'));
  await fit(blaire);
  await blaire.getByRole('button', { name: 'Confirm import' }).click();
  await visible(blaire.getByText('Imported 1 expense.'));
  await alice.goto(url);
  await alice.getByText('Lunch', { exact: true }).first().waitFor();
  assert.equal(await alice.getByText('Lunch', { exact: true }).count(), 2);
}

async function reportSettlementTotalsFlow() {
  const { page: alice } = await register('Alice');
  const { page: blaire } = await register('Blaire', 390);
  const url = await group(alice, 'Settlement report');
  await invite(alice, blaire, 'Settlement report');
  await expense(alice, { title: 'Cab', total: '100', category: 'Transit', date: '2026-10-12',
    payer: { Alice: '100' }, mode: 'exact', participant: { Alice: '60', Blaire: '40' } });
  await visible(alice.getByText('Cab', { exact: true }));
  await blaire.goto(url);

  async function openReport() {
    await blaire.getByRole('link', { name: 'Totals', exact: true }).click();
    await visible(blaire.getByRole('heading', { name: 'Totals' }));
  }
  async function total(label, amount, scope) {
    const row = reportRow(blaire, label);
    await visible(row.getByText(amount, { exact: true }));
    await visible(row.getByText(scope, { exact: true }));
    await visible(blaire.getByRole('region', { name: 'Totals summary', exact: true })
      .getByRole('group', { name: label + ' ' + scope, exact: true }));
  }

  await openReport();
  await total('Group spending', '₹100.00', 'INR · All time · All expenses');
  await total('Recorded repayments', '₹0.00', 'INR · All time · Whole group');
  await total('Outstanding debt', '₹40.00', 'INR · Current · Whole group');
  await disclose(blaire, 'Breakdowns');
  const people = blaire.getByRole('table', { name: 'People' });
  const aliceTotals = people.getByRole('row').filter({ has: blaire.getByRole('rowheader', { name: /^Alice/ }) });
  await visible(aliceTotals.getByRole('cell', { name: /^₹100\.00/ }));
  await visible(aliceTotals.getByRole('cell', { name: /^₹60\.00/ }));
  assert.equal(await blaire.getByRole('region', { name: 'Report totals' }).count(), 0);
  for (const width of [390, 1280]) {
    await blaire.setViewportSize({ width, height: 900 });
    await fit(blaire);
  }
  await blaire.setViewportSize({ width: 390, height: 900 });
  await backToGroup(blaire);
  await settle(blaire);
  await blaire.getByRole('button', { name: 'Record payment', exact: true }).click();
  await disclose(blaire, 'Change details');
  const confirm = blaire.getByRole('button', { name: 'Confirm payment', exact: true });
  await blaire.getByLabel('Repayment amount').fill('0');
  await confirm.click();
  await visible(blaire.getByRole('alert').getByText('Enter a positive repayment amount.'));
  await blaire.getByLabel('Repayment amount').fill('15');
  await blaire.getByRole('dialog', { name: 'Confirm repayment' }).getByLabel(/^Date\b/).fill('2026-11-01');
  await confirm.click();
  await visible(blaire.getByText('Blaire paid Alice', { exact: true }));

  await backToGroup(blaire);
  await openReport();
  await total('Group spending', '₹100.00', 'INR · All time · All expenses');
  await total('Recorded repayments', '₹15.00', 'INR · All time · Whole group');
  await total('Outstanding debt', '₹25.00', 'INR · Current · Whole group');
  async function applyAndCloseFilters() {
    const previousUrl = blaire.url();
    await blaire.getByRole('button', { name: 'Apply filters' }).click();
    await blaire.waitForURL(url => url.href !== previousUrl);
    await blaire.locator('summary').filter({ hasText: /^Filters$/ }).click();
    assert.ok(await blaire.getByLabel('Search expenses').isHidden());
  }

  await disclose(blaire, 'Filters');
  await blaire.getByRole('combobox', { name: /^Category/ }).selectOption('Transit');
  await applyAndCloseFilters();
  await total('Group spending', '₹100.00', 'INR · All time · Category: Transit');
  await total('Recorded repayments', '₹15.00', 'INR · All time · Whole group');
  await total('Outstanding debt', '₹25.00', 'INR · Current · Whole group');
  await sharePercentage(blaire, '40% of spending on matching expenses', 'INR · All time · Category: Transit');

  await disclose(blaire, 'Filters');
  await blaire.getByRole('combobox', { name: /^Category/ }).selectOption('');
  await blaire.getByLabel('Search expenses').fill('Transit');
  await applyAndCloseFilters();
  await total('Group spending', '₹0.00', 'INR · All time · Title contains “Transit”');
  await total('Recorded repayments', '₹15.00', 'INR · All time · Whole group');
  await total('Outstanding debt', '₹25.00', 'INR · Current · Whole group');

  await disclose(blaire, 'Filters');
  await blaire.getByLabel('Search expenses').fill('Cab');
  await blaire.getByRole('combobox', { name: /^Category/ }).selectOption('Transit');
  await blaire.getByLabel('From date').fill('2026-10-01');
  await blaire.getByLabel('To date').fill('2026-10-31');
  await applyAndCloseFilters();
  await total('Group spending', '₹100.00', 'INR · October 2026 · Category: Transit · Title contains “Cab”');
  await total('Recorded repayments', '₹0.00', 'INR · October 2026 · Whole group');
  await sharePercentage(blaire, '40% of spending on matching expenses',
    'INR · October 2026 · Category: Transit · Title contains “Cab”');
  await total('Outstanding debt', '₹25.00', 'INR · Current · Whole group');
  await fit(blaire);
  await blaire.setViewportSize({ width: 1280, height: 900 });
  await fit(blaire);

  await backToGroup(blaire);
  await expense(blaire, { title: 'Museum', total: '8', payer: {}, participant: { Blaire: '' }, currency: 'USD' });
  await visible(blaire.getByText('Museum', { exact: true }));
  await openReport();
  await total('Group spending', '₹100.00', 'INR · All time · All expenses');
  await total('Recorded repayments', '₹15.00', 'INR · All time · Whole group');
  await total('Outstanding debt', '₹25.00', 'INR · Current · Whole group');
  const reportCurrency = blaire.getByRole('combobox', { name: 'Report currency', exact: true });
  await reportCurrency.selectOption('USD');
  await total('Group spending', '$8.00', 'USD · All time · All expenses');
  await total('Recorded repayments', '$0.00', 'USD · All time · Whole group');
  await total('Outstanding debt', '$0.00', 'USD · Current · Whole group');

  await backToGroup(blaire);
  await settle(blaire);
  await blaire.getByRole('button', { name: 'Delete repayment' }).click();
  await blaire.getByRole('button', { name: 'Confirm deletion' }).click();
  await visible(blaire.getByText('Blaire pays Alice ₹40.00'));
  await backToGroup(blaire);
  await openReport();
  await total('Group spending', '₹100.00', 'INR · All time · All expenses');
  await total('Recorded repayments', '₹0.00', 'INR · All time · Whole group');
  await total('Outstanding debt', '₹40.00', 'INR · Current · Whole group');
}

async function reportRouteModuleFlow() {
  const { page: alice } = await register('Alice');
  const { page: blaire } = await register('Blaire', 390);
  const { page: outsider } = await register('Casey');
  const url = await group(alice, 'Filtered trip');
  await invite(alice, blaire, 'Filtered trip');
  for (const [title, total, category, date] of [
    ['Market lunch', '20', 'Meals', '2026-10-12'],
    ['Market bus', '8', 'Transit', '2026-10-13'],
    ['Market breakfast', '5', 'Meals', '2026-09-30'],
    ['Dinner', '7', 'Meals', '2026-10-14']
  ]) {
    await expense(alice, { title, total, category, date, payer: { Alice: total }, participant: { Blaire: '' } });
    await visible(alice.getByText(title, { exact: true }));
  }
  await settle(alice);
  for (const [amount, date] of [['4', '2026-10-15'], ['2', '2026-11-01']]) {
    await alice.getByRole('button', { name: 'Record repayment', exact: true }).click();
    await disclose(alice, 'Change details');
    await alice.getByLabel('Paid by', { exact: true }).selectOption({ label: 'Blaire' });
    await alice.getByLabel('Paid to', { exact: true }).selectOption({ label: 'Alice' });
    await alice.getByLabel('Repayment amount').fill(amount);
    await alice.getByLabel(/^Date\b/).fill(date);
    await alice.getByRole('button', { name: 'Save repayment' }).click();
    await alice.getByRole('dialog').waitFor({ state: 'hidden' });
  }

  await blaire.goto(url);
  await blaire.getByRole('link', { name: 'Totals' }).click();
  await visible(blaire.getByRole('heading', { name: 'Totals' }));
  await fit(blaire);
  await disclose(blaire, 'Filters');
  const [person] = await blaire.getByLabel('Person').selectOption({ label: 'Blaire' });
  await blaire.getByRole('combobox', { name: /^Category/ }).selectOption('Meals');
  await blaire.getByLabel('Search expenses').fill('Market');
  await blaire.getByLabel('From date').fill('2026-10-31');
  await blaire.getByLabel('To date').fill('2026-10-01');
  const reportPath = '/api' + new URL(url).pathname + '/report';
  const apply = async () => {
    const response = blaire.waitForResponse(result => new URL(result.url()).pathname === reportPath);
    await blaire.getByRole('button', { name: 'Apply filters' }).click();
    return response;
  };
  const invalid = await apply();
  assert.equal(invalid.status(), 400);
  await visible(blaire.getByRole('alert').getByText('Choose an end date on or after the start date.'));
  await blaire.getByLabel('From date').fill('2026-10-01');
  await blaire.getByLabel('To date').fill('2026-10-31');
  const response = await apply();
  assert.equal(response.status(), 200);
  const { filters, totalPaid, totalShare, repaid, outstanding, entries, categories, months } = await response.json();
  assert.deepEqual(filters, { currency: 'INR', person, category: 'Meals', q: 'Market',
    from: '2026-10-01', to: '2026-10-31' });
  assert.deepEqual({ totalPaid, totalShare, repaid, outstanding }, {
    totalPaid: 0, totalShare: 2000, repaid: 400, outstanding: -3400
  });
  assert.deepEqual(entries.map(({ title, paid, share }) => ({ title, paid, share })),
    [{ title: 'Market lunch', paid: 0, share: 2000 }]);
  assert.deepEqual(categories, [{ name: 'Meals', paid: 0, share: 2000 }]);
  assert.deepEqual(months, [{ name: '2026-10', paid: 0, share: 2000 }]);
  await disclose(blaire, 'Breakdowns');
  await visible(blaire.getByRole('table', { name: 'Matching expenses' }).getByRole('link', { name: 'Market lunch' }));
  await fit(blaire);
  await blaire.setViewportSize({ width: 1280, height: 900 });
  await fit(blaire);

  await disclose(blaire, 'More actions');
  const csvLink = blaire.getByRole('link', { name: 'Export CSV' });
  const csvUrl = new URL(await csvLink.getAttribute('href'), target).href;
  const csv = await blaire.request.get(csvUrl);
  assert.equal(csv.status(), 200);
  assert.match(csv.headers()['content-type'], /^text\/csv/);
  assert.match(csv.headers()['content-disposition'], /attachment;.*fairshare-expenses\.csv/);
  const rows = (await csv.text()).trimEnd().split('\n');
  assert.equal(rows.length, 2);
  assert.match(rows[1], /^2026-10-12,Market lunch,20\.00,INR,Meals,/);
  for (const endpoint of [response.url(), csvUrl]) {
    const denied = await outsider.request.get(endpoint);
    assert.equal(denied.status(), 403);
    assert.deepEqual(await denied.json(), { error: 'Join this group to view its expenses.' });
  }

  await alice.getByRole('listitem').filter({ hasText: 'Blaire paid Alice' })
    .filter({ hasText: '₹4.00' }).getByRole('button', { name: 'Delete repayment' }).click();
  await alice.getByRole('button', { name: 'Confirm deletion' }).click();
  await visible(alice.getByText('Blaire pays Alice ₹38.00'));
  const restored = await blaire.request.get(response.url());
  assert.equal(restored.status(), 200);
  const after = await restored.json();
  assert.deepEqual({ totalShare: after.totalShare, repaid: after.repaid, outstanding: after.outstanding },
    { totalShare: 2000, repaid: 0, outstanding: -3800 });
}

async function rolesFlow() {
  const { page: owner } = await register('Alice');
  const { page: member } = await register('Blaire', 390);
  const { page: guest } = await register('Casey');
  const url = await group(owner, 'Weekend');
  await invite(owner, member, 'Weekend');
  assert.equal(await member.getByText('Group settings', { exact: true }).count(), 0);
  assert.equal(await member.getByRole('button', { name: 'Create invite link' }).count(), 0);
  const preferences = owner.getByRole('region', { name: 'Group preferences' });
  await settings(owner);
  await preferences.getByLabel('Group name').fill('Spring weekend');
  await preferences.getByRole('button', { name: 'Save group settings' }).click();
  await visible(owner.getByRole('link', { name: 'Back to Spring weekend' }));
  await owner.getByRole('button', { name: 'Make Blaire admin' }).click();
  await visible(owner.getByRole('button', { name: 'Make Blaire member' }));
  await member.goto(url);
  const oldInvite = await invite(member, guest, 'Spring weekend');
  await settings(member);
  await fit(member);
  await member.getByRole('button', { name: 'Remove Alice' }).click();
  await fit(member);
  await member.getByRole('button', { name: 'Cancel', exact: true }).click();
  await visible(member.getByRole('button', { name: 'Remove Alice' }));
  await member.getByRole('button', { name: 'Remove Alice' }).click();
  await member.getByRole('button', { name: 'Confirm removal' }).click();
  await visible(member.getByText('Alice removed.'));
  await member.getByRole('button', { name: 'Make Blaire member' }).click();
  await visible(member.getByRole('alert').filter({ hasText: 'Make another member an admin first.' }));
  await owner.goto(url);
  await visible(owner.getByText('Join this group to view its expenses.'));
  await owner.goto(oldInvite);
  await owner.getByRole('button', { name: 'Join group' }).click();
  await visible(owner.getByText('Ask a group admin for a new invite link.'));
  await invite(member, owner, 'Spring weekend');
  assert.equal(await owner.getByRole('button', { name: 'Create invite link' }).count(), 0);
}

async function memberRemovalBalanceFlow() {
  const { page: alice } = await register('Alice', 390);
  const { page: blaire } = await register('Blaire');
  const { page: casey } = await register('Casey');
  const url = await group(alice, 'Weekend balances');
  const path = url.replace('/groups/', '/api/groups/');
  const ledger = async () => {
    const response = await alice.request.get(path);
    assert.equal(response.status(), 200);
    return response.json();
  };
  await invite(alice, blaire, 'Weekend balances');
  await invite(alice, casey, 'Weekend balances');

  for (const [title, total, payer, participant, currency] of [
    ['Train', '12.34', 'Alice', 'Blaire', 'INR'],
    ['Taxi', '4.56', 'Blaire', 'Alice', 'USD'],
    ['Lunch', '8', 'Alice', 'Casey', 'INR']
  ]) {
    await expense(alice, { title, total, payer: { [payer]: total }, participant: { [participant]: '' }, currency });
    await visible(alice.getByText(title, { exact: true }));
  }
  await settle(alice);
  await alice.getByRole('listitem').filter({ hasText: 'Casey pays Alice ₹8.00' })
    .getByRole('button', { name: 'Record payment', exact: true }).click();
  await alice.getByRole('button', { name: 'Confirm payment' }).click();
  await visible(alice.getByText('Casey paid Alice', { exact: true }));
  const before = await ledger();
  const memberId = name => before.members.find(member => member.name === name).id;
  assert.equal(before.ledgers.INR.balances[memberId('Casey')], 0);
  assert.deepEqual(before.repayments.map(({ amount, currency }) => [amount, currency]), [[800, 'INR']]);

  await backToGroup(alice);
  await settings(alice);
  const openRemoval = async name => {
    await alice.getByRole('button', { name: 'Remove ' + name, exact: true }).click();
    const dialog = alice.getByRole('dialog', { name: 'Remove ' + name });
    await fit(alice);
    return dialog;
  };
  for (const width of [390, 1280]) {
    await alice.setViewportSize({ width, height: 900 });
    const dialog = await openRemoval('Blaire');
    await visible(dialog.getByText('Blaire owes ₹12.34 (INR).', { exact: true }));
    await visible(dialog.getByText('Blaire is owed $4.56 (USD).', { exact: true }));
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await dialog.waitFor({ state: 'hidden' });
    await visible(alice.getByRole('button', { name: 'Remove Blaire', exact: true }));
    const afterCancel = await ledger();
    assert.deepEqual(afterCancel.members, before.members);
    assert.deepEqual(afterCancel.ledgers, before.ledgers);
  }

  const settled = await openRemoval('Casey');
  assert.equal(await settled.getByText(/Casey owes|Casey is owed|outstanding balance/i).count(), 0);
  await settled.getByRole('button', { name: 'Confirm removal' }).click();
  await visible(alice.getByText('Casey removed.'));
  const unsettled = await openRemoval('Blaire');
  await unsettled.getByRole('button', { name: 'Confirm removal' }).click();
  await visible(alice.getByText('Blaire removed.'));

  const lastAdmin = await openRemoval('Alice');
  await lastAdmin.getByRole('button', { name: 'Confirm removal' }).click();
  await visible(lastAdmin.getByRole('alert').filter({ hasText: 'Make another member an admin first.' }));
  await lastAdmin.getByRole('button', { name: 'Cancel' }).click();
  const after = await ledger();
  assert.deepEqual(after.members.filter(member => member.active).map(member => member.name), ['Alice']);
  assert.deepEqual(after.ledgers, before.ledgers);
  assert.deepEqual(after.expenses, before.expenses);
  assert.deepEqual(after.repayments, before.repayments);
}

async function upiHandoffFlow() {
  const { default: jsQR } = await import('jsqr');
  const { PNG } = await import('pngjs');
  const { page: owner } = await register('Owner', 1280, 'A & B');
  const { page: payer } = await register('Payer', scenario === 'phone-payment' ? 375 : 390, 'Payer', 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/131.0 Mobile Safari/537.36');
  const { page: iphone } = await register('Iphone', 390, 'Iphone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile Safari/604.1');
  const name = 'UPI trip';
  const url = await group(owner, name);
  await invite(owner, payer, name);
  await invite(owner, iphone, name);
  await expense(owner, { title: 'Tickets', total: '30.03', payer: { 'A & B': '30.03' }, mode: 'exact', participant: { Payer: '15.02', Iphone: '15.01' } });
  await visible(owner.getByText('Tickets', { exact: true }));
  await expense(owner, { title: 'Cab', total: '4', payer: { 'A & B': '4' }, participant: { Payer: '' }, currency: 'USD' });
  await visible(owner.getByText('Cab', { exact: true }));
  const ledger = async () => {
    const response = await payer.request.get(url.replace('/groups/', '/api/groups/'));
    assert.equal(response.status(), 200);
    return response.json();
  };

  await settle(payer);
  await settle(iphone);
  const instructions = page => page.getByRole('dialog').getByRole('button', { name: 'Show payment instructions' });
  const start = async page => {
    await page.getByRole('button', { name: 'Pay with UPI', exact: true }).click();
    await visible(instructions(page));
  };
  await start(payer);
  await payer.getByLabel('Repayment amount').fill('0');
  await instructions(payer).click();
  await visible(payer.getByRole('alert').getByText('Enter a positive repayment amount.'));
  await payer.getByLabel('Repayment amount').fill('15.02');
  await instructions(payer).click();
  await visible(payer.getByText('+1 202 555 0101', { exact: true }));
  await visible(payer.getByText('A & B · ₹15.02', { exact: true }));
  if (scenario === 'upi-handoff') {
    assert.ok(await payer.evaluate(() => performance.getEntriesByName(
      new URL('/upi-handoff-client.js', location.href).href
    ).some(entry => entry.initiatorType === 'script')), 'The browser loads the dedicated UPI handoff module');
  }
  await visible(payer.getByText(/only if this number is linked to UPI/i));
  assert.equal(await payer.getByRole('dialog').locator('canvas, a[href], select').count(), 0);
  await payer.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await payer.getByRole('button', { name: 'Copy phone' }).click();
  assert.equal(await payer.evaluate(() => navigator.clipboard.readText()), '+1 202 555 0101');
  await payer.getByRole('button', { name: 'Copy amount' }).click();
  assert.equal(await payer.evaluate(() => navigator.clipboard.readText()), '15.02');
  await fit(payer);
  if (scenario === 'phone-payment' && process.env.FAIRSHARE_SCREENSHOTS) {
    await mkdir(process.env.FAIRSHARE_SCREENSHOTS, { recursive: true });
    await payer.screenshot({ path: join(process.env.FAIRSHARE_SCREENSHOTS, 'phone-payment-375.png') });
  }
  assert.deepEqual((await ledger()).repayments, []);
  await payer.getByRole('button', { name: 'Cancel', exact: true }).click();

  await owner.getByRole('link', { name: 'Account', exact: true }).click();
  const upiField = owner.getByRole('textbox', { name: /UPI ID/ });
  await upiField.fill('receiver@fictional&am=1');
  await owner.getByRole('button', { name: 'Save UPI ID' }).click();
  await visible(owner.getByRole('alert').getByText('Enter a UPI ID in the format name@provider.'));
  await upiField.fill('receiver@fictional');
  await owner.getByRole('button', { name: 'Save UPI ID' }).click();
  await visible(owner.getByText('UPI ID saved.'));
  const phoneField = owner.getByRole('textbox', { name: 'Phone number' });
  assert.equal(await phoneField.inputValue(), '+12025550101');
  await phoneField.fill('+1 202 555 0103');
  await owner.getByRole('button', { name: 'Save phone' }).click();
  await visible(owner.getByText('Phone saved.'));
  await owner.reload();
  await visible(phoneField);
  assert.equal(await phoneField.inputValue(), '+12025550103');
  assert.equal(await upiField.inputValue(), 'receiver@fictional');
  await fit(owner);

  const initial = await ledger();
  await start(payer);
  await payer.getByLabel('Repayment amount').fill('10.01');
  await instructions(payer).click();
  const useId = page => page.getByRole('button', { name: 'Use UPI ID instead' });
  const usePhone = page => page.getByRole('button', { name: 'Use phone instead' });
  const assertPhoneFirst = async (page, amount) => {
    await visible(page.getByText('+1 202 555 0103', { exact: true }));
    await visible(page.getByText('A & B · ₹' + amount, { exact: true }));
    assert.equal(await page.getByRole('dialog').locator('canvas, a[href], select').count(), 0);
    assert.equal(await page.getByText('receiver@fictional', { exact: true }).count(), 0);
    await fit(page);
  };
  const checkClipboard = async (page, label, value, detail) => {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    const copy = page.getByRole('button', { name: label, exact: true });
    await copy.click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), value);
    await page.evaluate(() => {
      Object.defineProperty(navigator.clipboard, 'writeText', {
        configurable: true, value: () => Promise.reject(new DOMException('Clipboard denied', 'NotAllowedError'))
      });
    });
    try {
      await copy.click();
      await visible(page.getByText('Select and copy the payment details above.'));
      const text = page.getByText(detail, { exact: true });
      assert.equal(await text.evaluate(element => getComputedStyle(element).userSelect), 'text');
      await fit(page);
    } finally {
      await page.evaluate(() => Reflect.deleteProperty(navigator.clipboard, 'writeText'));
    }
  };
  const screenshot = async (page, name) => {
    if (scenario !== 'phone-first' || !process.env.FAIRSHARE_SCREENSHOTS) return;
    await mkdir(process.env.FAIRSHARE_SCREENSHOTS, { recursive: true });
    await page.screenshot({ path: join(process.env.FAIRSHARE_SCREENSHOTS, name + '.png') });
  };
  await assertPhoneFirst(payer, '10.01');
  if (scenario === 'phone-first') {
    await payer.setViewportSize({ width: 375, height: 900 });
    await checkClipboard(payer, 'Copy phone', '+1 202 555 0103', '+1 202 555 0103');
    await screenshot(payer, 'phone-first-375');
    await payer.setViewportSize({ width: 390, height: 900 });
    await checkClipboard(payer, 'Copy amount', '10.01', 'A & B · ₹10.01');
    await screenshot(payer, 'phone-first-390');
  }
  await useId(payer).click();
  await visible(payer.getByText('receiver@fictional', { exact: true }));
  await visible(payer.getByText('A & B · ₹10.01', { exact: true }));
  await usePhone(payer).click();
  await assertPhoneFirst(payer, '10.01');
  assert.deepEqual((await ledger()).ledgers, initial.ledgers);
  assert.deepEqual((await ledger()).repayments, []);
  await useId(payer).click();
  const choose = page => page.getByLabel('Payment app');
  const open = page => page.getByRole('link', { name: /^Open / });
  const packages = {
    google: 'com.google.android.apps.nbu.paisa.user', phonepe: 'com.phonepe.app',
    cred: 'com.dreamplug.androidapp', bhim: 'in.org.npci.upiapp'
  };
  await visible(choose(payer));
  assert.equal(await payer.getByRole('button', { name: 'Copy phone' }).count(), 0);
  assert.deepEqual(await payer.evaluate(() => window.upiLaunches), []);
  for (const [app, target] of Object.entries(packages)) {
    await choose(payer).selectOption(app);
    await open(payer).click();
    assert.match(await payer.evaluate(() => window.upiLaunches.at(-1)),
      new RegExp('#Intent;scheme=upi;package=' + target.replaceAll('.', '\\.') + ';end$'));
  }
  await choose(payer).selectOption('any');
  await open(payer).click();
  const uri = await payer.evaluate(() => window.upiLaunches.at(-1));
  const query = new URL(uri).searchParams;
  assert.deepEqual(Object.fromEntries(query), {
    pa: 'receiver@fictional', pn: 'A & B', am: '10.01', cu: 'INR', tn: 'Fairshare'
  });
  assert.equal(await payer.evaluate(() => window.upiLaunches.length), 5);
  await fit(payer);

  await start(iphone);
  await instructions(iphone).click();
  await assertPhoneFirst(iphone, '15.01');
  await useId(iphone).click();
  await choose(iphone).selectOption('google');
  await open(iphone).click();
  const gpay = new URL(await iphone.evaluate(() => window.upiLaunches.at(-1)));
  assert.equal(gpay.protocol, 'gpay:');
  assert.equal(gpay.searchParams.get('pa'), 'receiver@fictional');
  assert.equal(gpay.searchParams.get('am'), '15.01');
  assert.ok(gpay.searchParams.get('tr'));
  await usePhone(iphone).click();
  await assertPhoneFirst(iphone, '15.01');
  await useId(iphone).click();
  await choose(iphone).selectOption('google');
  await open(iphone).click();
  const relaunched = new URL(await iphone.evaluate(() => window.upiLaunches.at(-1)));
  assert.equal(relaunched.searchParams.get('tr'), gpay.searchParams.get('tr'));
  for (const app of ['phonepe', 'cred', 'bhim', 'any']) {
    await choose(iphone).selectOption(app);
    assert.equal(await open(iphone).count(), 0);
  }
  await visible(iphone.getByText('Copy the UPI ID and amount into your payment app.'));
  await iphone.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await iphone.getByRole('button', { name: 'Copy UPI ID' }).click();
  assert.equal(await iphone.evaluate(() => navigator.clipboard.readText()), 'receiver@fictional');
  await iphone.getByRole('button', { name: 'Copy amount' }).click();
  assert.equal(await iphone.evaluate(() => navigator.clipboard.readText()), '15.01');
  await fit(iphone);
  await iphone.getByRole('button', { name: 'Cancel', exact: true }).click();

  // A desktop session has the same ledger and the exact same QR payload.
  const desktop = await payer.context().newPage();
  await desktop.setViewportSize({ width: 1280, height: 900 });
  // Override the Android user agent before any app code runs.
  await desktop.addInitScript(() => Object.defineProperty(navigator, 'userAgent', { value: 'Desktop Chromium' }));
  await desktop.goto(url + '/settle?status=SUCCESS');
  assert.deepEqual((await ledger()).repayments, []);
  await start(desktop);
  await desktop.getByLabel('Repayment amount').fill('10.01');
  await instructions(desktop).click();
  await assertPhoneFirst(desktop, '10.01');
  await useId(desktop).click();
  const qr = desktop.getByRole('img', { name: /UPI payment QR/ });
  await visible(qr);
  assert.equal(await open(desktop).count(), 0);
  const png = PNG.sync.read(await qr.screenshot());
  assert.equal(jsQR(new Uint8ClampedArray(png.data), png.width, png.height).data, uri);
  if (scenario === 'phone-first') {
    await checkClipboard(desktop, 'Copy UPI ID', 'receiver@fictional', 'receiver@fictional');
    await screenshot(desktop, 'upi-id-1280');
  }
  await fit(desktop);
  if (scenario === 'upi-handoff' && process.env.FAIRSHARE_SCREENSHOTS) {
    await mkdir(process.env.FAIRSHARE_SCREENSHOTS, { recursive: true });
    await desktop.screenshot({ path: join(process.env.FAIRSHARE_SCREENSHOTS, 'upi-1280.png') });
    await payer.screenshot({ path: join(process.env.FAIRSHARE_SCREENSHOTS, 'upi-390.png') });
  }
  await desktop.getByRole('button', { name: 'Cancel', exact: true }).click();
  await payer.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  assert.deepEqual((await ledger()).ledgers, initial.ledgers);
  assert.deepEqual((await ledger()).repayments, []);

  const confirmation = payer.getByRole('button', { name: "I've paid", exact: true });
  let confirmationRequests = 0;
  await payer.route('**/api/groups/*/repayments', async route => {
    assert.equal(route.request().method(), 'POST');
    confirmationRequests++;
    const original = await route.fetch();
    const retry = await route.fetch();
    assert.equal(original.status(), 201);
    assert.equal(retry.status(), 201);
    assert.deepEqual(await retry.json(), await original.json());
    await route.fulfill({ response: original });
  });
  await confirmation.evaluate(button => { button.click(); button.click(); });
  await visible(payer.getByText('Payer pays A & B ₹5.01'));
  assert.equal(confirmationRequests, 1);
  await payer.unroute('**/api/groups/*/repayments');
  const saved = await ledger();
  assert.equal(saved.repayments.length, 1);
  assert.equal(saved.repayments[0].amount, 1001);
  assert.equal(saved.ledgers.INR.spending, initial.ledgers.INR.spending);
  await payer.getByRole('button', { name: 'Delete repayment' }).click();
  await payer.getByRole('button', { name: 'Confirm deletion' }).click();
  await visible(payer.getByText('Payer pays A & B ₹15.02'));
  assert.deepEqual((await ledger()).ledgers, initial.ledgers);

  await payer.getByRole('combobox', { name: 'Balance currency' }).selectOption('USD');
  await visible(payer.getByText('UPI is available for INR repayments.'));
  assert.equal(await payer.getByRole('button', { name: 'Pay with UPI', exact: true }).count(), 0);
  await payer.getByRole('button', { name: 'Record payment', exact: true }).click();
  await payer.getByRole('button', { name: 'Confirm payment', exact: true }).click();
  await visible(payer.getByText('Everyone is settled up.'));
  assert.equal((await ledger()).repayments[0].currency, 'USD');
  assert.deepEqual((await ledger()).ledgers.INR, initial.ledgers.INR);
  await payer.getByRole('link', { name: 'Account', exact: true }).click();
  await visible(payer.getByRole('heading', { name: 'Receive UPI payments' }));
  await fit(payer);
  await upiField.fill('');
  await owner.getByRole('button', { name: 'Save UPI ID' }).click();
  await visible(owner.getByText('UPI ID removed.'));
  await owner.reload();
  await visible(upiField);
  assert.equal(await upiField.inputValue(), '');
  await desktop.reload();
  await start(desktop);
  await instructions(desktop).click();
  await visible(desktop.getByText('+1 202 555 0103', { exact: true }));
  assert.equal(await desktop.getByRole('dialog').locator('canvas, a[href], select').count(), 0);
  await fit(desktop);
  await visible(desktop.getByText('This person has no saved UPI ID.'));
  assert.equal(await useId(desktop).count(), 0);
  if (scenario === 'phone-payment' && process.env.FAIRSHARE_SCREENSHOTS) {
    await desktop.screenshot({ path: join(process.env.FAIRSHARE_SCREENSHOTS, 'phone-payment-1280.png') });
  }
  assert.equal((await ledger()).repayments.length, 1);
  await desktop.getByRole('button', { name: 'Change amount' }).click();
  assert.equal(await desktop.getByRole('button', { name: "I've paid", exact: true }).count(), 0);
  await desktop.getByLabel('Repayment amount').fill('12.34');
  await instructions(desktop).click();
  await visible(desktop.getByText('A & B · ₹12.34', { exact: true }));
  assert.equal((await ledger()).repayments.length, 1);
  await desktop.getByRole('button', { name: "I've paid", exact: true }).click();
  await desktop.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.deepEqual((await ledger()).repayments.filter(repayment => repayment.currency === 'INR')
    .map(repayment => repayment.amount), [1234]);
  console.log('Payment-app navigation intercepted. Physical-device and bank verification unperformed.');
}

async function signupUpiFlow() {
  const { page: owner, email } = await register('Owner', 390);
  const { page: payer } = await register('Payer');
  const name = 'Signup payments';
  const url = await group(owner, name);
  await invite(owner, payer, name);
  await expense(owner, { title: 'Tickets', total: '20', payer: { Owner: '20' }, participant: { Payer: '' } });
  await owner.getByRole('link', { name: 'Account', exact: true }).click();
  const phone = owner.getByLabel(/Phone number/);
  await visible(phone);
  assert.equal(await phone.inputValue(), '');
  assert.equal(await owner.getByLabel(/UPI ID/).inputValue(), 'owner@fictional');
  await phone.fill('+1 202 555 0103');
  await owner.getByRole('button', { name: 'Save phone' }).click();
  await visible(owner.getByText('Phone saved.'));
  await phone.fill('');
  await owner.getByRole('button', { name: 'Save phone' }).click();
  await visible(owner.getByText('Phone removed.'));
  await owner.reload();
  await visible(phone);
  assert.equal(await phone.inputValue(), '');
  await fit(owner);
  await settle(payer);
  await payer.getByRole('button', { name: 'Pay with UPI', exact: true }).click();
  await payer.getByRole('button', { name: 'Show payment instructions' }).click();
  await visible(payer.getByText('owner@fictional', { exact: true }));
  assert.equal(await payer.getByRole('button', { name: 'Use phone instead' }).count(), 0);
  const ledger = async () => (await payer.request.get(url.replace('/groups/', '/api/groups/'))).json();
  assert.deepEqual((await ledger()).repayments, []);
  await payer.getByRole('button', { name: "I've paid", exact: true }).click();
  await visible(payer.getByText('Everyone is settled up.'));
  assert.equal((await ledger()).repayments[0].amount, 2000);
  await payer.getByRole('button', { name: 'Delete repayment' }).click();
  await payer.getByRole('button', { name: 'Confirm deletion' }).click();
  await visible(payer.getByText('Payer pays Owner ₹20.00'));
  assert.deepEqual((await ledger()).repayments, []);
  assert.deepEqual(await payer.evaluate(() => window.upiLaunches), []);
  await fit(payer);

  // An existing account can sign in and keep its ledger with neither payment detail.
  const upi = owner.getByRole('textbox', { name: /UPI ID/ });
  await upi.fill('');
  await owner.getByRole('button', { name: 'Save UPI ID' }).click();
  await visible(owner.getByText('UPI ID removed.'));
  await owner.getByRole('button', { name: 'Sign out' }).click();
  await visible(owner.getByRole('heading', { name: 'Sign in to Fairshare' }));
  await owner.getByLabel('Email').fill(email);
  await owner.getByLabel('Password').fill(password);
  await owner.getByRole('button', { name: 'Sign in' }).click();
  await owner.getByRole('link', { name }).click();
  await visible(owner.getByText('Tickets', { exact: true }));
  await owner.getByRole('link', { name: 'Account', exact: true }).click();
  await visible(owner.getByText('Add the UPI ID from your payment app to receive payments by ID.'));
  await upi.fill('owner@fictional');
  await owner.getByRole('button', { name: 'Save UPI ID' }).click();
  await visible(owner.getByText('UPI ID saved.'));
  await owner.reload();
  await visible(upi);
  assert.equal(await upi.inputValue(), 'owner@fictional');
  await fit(owner);
}

async function expenseSharesBalanceFlow() {
  const { page: owner } = await register('Alice');
  const { page: member } = await register('Blaire', 390);
  const { page: outsider } = await register('Casey');
  const name = 'Weekend balances';
  const url = await group(owner, name);
  await invite(owner, member, name);

  const title = 'Cab ride';
  await expense(owner, { title, total: '100', payer: { Alice: '100' }, mode: 'exact',
    participant: { Alice: '60', Blaire: '40' } });
  await visible(owner.getByText(title, { exact: true }));
  await expense(owner, { title: 'Parking', total: '10', payer: { Alice: '10' },
    participant: { Blaire: '' } });
  await visible(owner.getByText('Parking', { exact: true }));

  const balanceUrl = url + '/balances';
  await outsider.goto(balanceUrl);
  await visible(outsider.getByRole('heading', { name: 'Group unavailable' }));
  assert.equal((await outsider.request.get(url.replace('/groups/', '/api/groups/'))).status(), 403);

  await member.goto(url);
  const balance = member.getByRole('list', { name: 'Member balances' }).getByRole('listitem')
    .filter({ hasText: 'Blaire' });
  async function openBalancesFromExpense(page) {
    await expenseDetails(page, title);
    const detail = page.locator('details[open]').filter({ has: page.getByLabel('Details for ' + title) });
    await visible(detail.getByText('Saved shares', { exact: true }));
    await visible(detail.getByText('Alice · 60.00 INR', { exact: true }));
    await visible(detail.getByText('Blaire · 40.00 INR', { exact: true }));
    await fit(page);

    const link = detail.getByRole('link', { name: 'View group balances', exact: true });
    assert.equal(await link.getAttribute('href'), new URL(balanceUrl).pathname);
    await link.click();
    await visible(page.getByRole('heading', { name: 'Group balances', exact: true }));
    assert.equal(page.url(), balanceUrl);
    await fit(page);
  }

  await openBalancesFromExpense(owner);
  await openBalancesFromExpense(member);
  await visible(balance.getByText('owes ₹50.00', { exact: true }));
  await member.getByRole('button', { name: 'Record payment', exact: true }).click();
  await disclose(member, 'Change details');
  const amount = member.getByLabel('Repayment amount');
  const confirm = member.getByRole('button', { name: 'Confirm payment', exact: true });
  await amount.fill('0');
  await confirm.click();
  await visible(member.getByRole('alert').getByText('Enter a positive repayment amount.'));
  await amount.fill('15');
  await fit(member);
  await confirm.click();
  await visible(balance.getByText('owes ₹35.00', { exact: true }));
  await visible(member.getByText('Blaire paid Alice', { exact: true }));
  await backToGroup(member);
  await openBalancesFromExpense(member);
  await visible(balance.getByText('owes ₹35.00', { exact: true }));

  await member.getByRole('button', { name: 'Delete repayment' }).click();
  await member.getByRole('button', { name: 'Confirm deletion' }).click();
  await visible(balance.getByText('owes ₹50.00', { exact: true }));
  await backToGroup(member);
  await openBalancesFromExpense(member);
  await visible(balance.getByText('owes ₹50.00', { exact: true }));
}

async function settlementFlow(includeFormerMember = false) {
  const { page: alice } = await register('Alice');
  const { page: blaire } = await register('Blaire');
  const { page: casey } = await register('Casey');
  const url = await group(alice, 'Debt cycle');
  const path = url.replace('/groups/', '/api/groups/');
  const ledger = async () => (await alice.request.get(path)).json();
  await invite(alice, blaire, 'Debt cycle');
  await invite(alice, casey, 'Debt cycle');
  for (const [title, from, to, total] of [
    ['Lunch', 'Alice', 'Blaire', '20'],
    ['Parking', 'Blaire', 'Casey', '10'],
    ['Snacks', 'Casey', 'Alice', '10']
  ]) {
    await expense(alice, { title, total, payer: { [to]: total }, participant: { [from]: '' } });
    await visible(alice.getByText(title, { exact: true }));
  }
  await settle(alice);
  const suggestions = alice.getByRole('list', { name: 'Suggested repayments' });
  await visible(suggestions.getByText('Alice pays Blaire ₹10.00'));
  assert.equal(await suggestions.getByRole('listitem').count(), 1);
  await alice.getByRole('button', { name: 'Record repayment', exact: true }).click();
  await disclose(alice, 'Change details');
  await fit(alice);
  await alice.getByLabel('Paid by', { exact: true }).selectOption({ label: 'Alice' });
  await alice.getByLabel('Paid to', { exact: true }).selectOption({ label: 'Blaire' });
  await alice.getByLabel('Repayment amount').fill('4');
  await alice.getByRole('button', { name: 'Save repayment' }).click();
  await visible(suggestions.getByText('Alice pays Blaire ₹6.00'));
  const { repayments } = await ledger();
  assert.deepEqual(repayments.map(({ amount, currency }) => [amount, currency]), [[400, 'INR']]);
  const repaymentPath = path + '/repayments/' + repayments[0].id;
  assert.equal((await blaire.request.delete(repaymentPath)).status(), 403);
  assert.deepEqual((await ledger()).repayments, repayments);
  await backToGroup(alice);
  await disclose(alice, 'Ledger details');
  await visible(alice.locator('.ledger-details').getByText('₹40.00', { exact: true }));
  await settle(alice);
  await alice.getByRole('button', { name: 'Delete repayment' }).click();
  await alice.getByRole('button', { name: 'Confirm deletion' }).click();
  await visible(suggestions.getByText('Alice pays Blaire ₹10.00'));
  assert.deepEqual((await ledger()).repayments, []);
  if (!includeFormerMember) {
    assert.ok(await alice.evaluate(() => performance.getEntriesByName(
      new URL('/repayment-client.js', location.href).href, 'resource').length > 0),
    'the group screen loaded the repayment module');
  }
  if (includeFormerMember) {
    await backToGroup(alice);
    await settings(alice);
    await alice.getByRole('button', { name: 'Remove Blaire' }).click();
    await alice.getByRole('button', { name: 'Confirm removal' }).click();
    await visible(alice.getByText('Blaire removed.'));
    await backToGroup(alice);
    await settle(alice);
    await visible(suggestions.getByText('Alice pays Blaire ₹10.00'));
    await alice.getByRole('button', { name: 'Record repayment', exact: true }).click();
    await disclose(alice, 'Change details');
    await alice.getByLabel('Paid by', { exact: true }).selectOption({ label: 'Alice' });
    await alice.getByLabel('Paid to', { exact: true }).selectOption({ label: 'Blaire (former member)' });
    await alice.getByLabel('Repayment amount').fill('3');
    await alice.getByRole('button', { name: 'Save repayment' }).click();
    await visible(suggestions.getByText('Alice pays Blaire ₹7.00'));
  }
}

async function mobileFlow() {
  const { page: alice } = await register('Alice', 390);
  const { page: blaire } = await register('Blaire', 390);
  const groupName = 'A long group name for the weekend away';
  const url = await group(alice, groupName);
  await invite(alice, blaire, groupName);
  await fit(blaire);

  const booking = { title: 'Picnic supplies', total: '120', payer: { Alice: '120' },
    participant: { Alice: '80', Blaire: '40' }, mode: 'exact' };
  await expense(blaire, { ...booking, payer: { Alice: '121' } });
  await visible(blaire.getByText('Payer amounts cannot exceed the total.'));
  await blaire.getByLabel('Paid by Alice', { exact: true }).fill('120');
  await blaire.getByRole('button', { name: 'Save expense' }).click();
  await visible(blaire.getByText(booking.title, { exact: true }));

  const spending = blaire.locator('.ledger-details');
  const debt = blaire.getByRole('region', { name: 'Your balance' });
  await disclose(blaire, 'Ledger details');
  await visible(spending.getByText('₹120.00', { exact: true }));
  await visible(debt.getByText('₹40.00', { exact: true }));
  const entry = blaire.getByRole('region', { name: 'Expenses' }).getByRole('listitem')
    .filter({ hasText: booking.title });
  await visible(entry.getByText('Alice paid · ₹120.00', { exact: true }));
  await expenseDetails(blaire, booking.title);
  await visible(entry.getByText('Alice · ₹120.00'));
  await visible(entry.getByText('Blaire · 40.00 INR', { exact: true }));
  await settle(blaire);
  await visible(blaire.getByText('Blaire pays Alice ₹40.00'));
  await fit(blaire);

  await blaire.getByRole('button', { name: 'Record repayment', exact: true }).click();
  await disclose(blaire, 'Change details');
  const dialog = blaire.getByRole('dialog', { name: 'Record repayment' });
  await visible(dialog);
  await fit(blaire);
  await dialog.getByLabel('Paid by', { exact: true }).selectOption({ label: 'Blaire' });
  await dialog.getByLabel('Paid to', { exact: true }).selectOption({ label: 'Blaire' });
  const amount = dialog.getByLabel('Repayment amount');
  assert.equal(await dialog.getByLabel('Repayment currency').inputValue(), 'INR');
  assert.ok(await dialog.getByLabel(/^Date\b/).inputValue());
  await amount.fill('2.105');
  await dialog.getByRole('button', { name: 'Save repayment' }).click();
  await visible(dialog.getByRole('alert').getByText('Enter amounts with up to 2 decimal places.'));
  await fit(blaire);
  await amount.fill('2.10');
  await dialog.getByRole('button', { name: 'Save repayment' }).click();
  await visible(dialog.getByRole('alert').getByText('Choose two different people.'));
  await dialog.getByLabel('Paid to', { exact: true }).selectOption({ label: 'Alice' });
  await dialog.getByRole('button', { name: 'Save repayment' }).click();

  const repayment = blaire.getByRole('listitem').filter({ hasText: 'Blaire paid Alice' });
  await visible(repayment.getByText('₹2.10', { exact: true }));
  await backToGroup(blaire);
  await disclose(blaire, 'Ledger details');
  await visible(entry.getByText('Alice paid · ₹120.00', { exact: true }));
  await visible(debt.getByText('₹37.90', { exact: true }));
  await visible(spending.getByText('₹120.00', { exact: true }));
  await fit(blaire);

  await alice.goto(url);
  await visible(alice.getByText('Picnic supplies', { exact: true }));
  await visible(alice.getByText('You get back'));
  await settle(alice);
  await visible(alice.getByText('Blaire paid Alice', { exact: true }));

  await settle(blaire);
  await repayment.getByRole('button', { name: 'Delete repayment' }).click();
  await blaire.getByRole('button', { name: 'Confirm deletion' }).click();
  await repayment.waitFor({ state: 'detached' });
  await backToGroup(blaire);
  await disclose(blaire, 'Ledger details');
  await visible(debt.getByText('₹40.00', { exact: true }));
  await visible(spending.getByText('₹120.00', { exact: true }));

  await expenseDetails(blaire, booking.title);
  await blaire.getByRole('button', { name: 'Edit Picnic supplies' }).click();
  await fit(blaire);
  await blaire.setViewportSize({ width: 1280, height: 900 });
  await fit(blaire);
  await blaire.setViewportSize({ width: 390, height: 900 });
  await blaire.getByRole('button', { name: 'Cancel', exact: true }).click();
  await backToGroup(alice);
  await expenseDetails(alice, booking.title);
  assert.equal(await alice.getByRole('button', { name: 'Edit Picnic supplies' }).count(), 0);
  await blaire.getByRole('button', { name: 'Edit Picnic supplies' }).click();
  const edit = blaire.getByRole('dialog', { name: 'Edit expense' });
  assert.equal(await edit.getByLabel('Expense name').inputValue(), booking.title);
  assert.equal(await edit.getByLabel('Split method').inputValue(), 'exact');
  await edit.getByLabel('Expense name').fill('Updated picnic supplies');
  await disclose(blaire, 'Change expense details');
  await disclose(blaire, 'Payers');
  await edit.getByLabel('Paid by Alice').fill('121');
  await edit.getByRole('button', { name: 'Save expense' }).click();
  await visible(edit.getByRole('alert'));
  await alice.reload();
  await visible(alice.getByText(booking.title, { exact: true }));
  await edit.getByLabel('Paid by Alice').fill('120');
  await edit.getByRole('button', { name: 'Save expense' }).click();
  await visible(blaire.getByText('Updated picnic supplies', { exact: true }));
  await alice.reload();
  await visible(alice.getByText('Updated picnic supplies', { exact: true }));
  await expenseDetails(blaire, 'Updated picnic supplies');
  await blaire.getByRole('button', { name: 'Delete Updated picnic supplies' }).click();
  await blaire.getByRole('button', { name: 'Delete expense', exact: true }).click();
  await visible(blaire.getByText('No expenses yet.'));
  await visible(blaire.getByText('All settled up'));
  await alice.reload();
  await visible(alice.getByText('No expenses yet.'));
  await expenseModuleLoaded(blaire);
  assert.ok(await blaire.evaluate(() => performance.getEntriesByType('resource')
    .some(entry => new URL(entry.name).pathname === '/expense-view.js' && entry.responseStatus === 200)),
  'The group screen loads the extracted expense list and edit view.');
}

async function mobileCompleteFlow() {
  const scratch = await mkdtemp(join(tmpdir(), 'fairshare-mobile-'));
  const app = await localApp(scratch);
  target = app.url;
  try {
    await app.start();
    const { page: alice } = await register('Alice', 390);
    const { page: blaire } = await register('Blaire', 390);
    const url = await group(alice, 'Mobile trip');
    await invite(alice, blaire, 'Mobile trip');
    await expense(alice, { title: 'Mobile train', total: '48', payer: { Alice: '48' }, participant: { Blaire: '' } });
    await visible(alice.getByText('Mobile train', { exact: true }));
    await expenseDetails(alice, 'Mobile train');
    await alice.getByRole('button', { name: 'Edit Mobile train' }).click();
    await disclose(alice, 'More options');
    await disclose(alice, 'Receipt');
    await alice.getByLabel('Receipt image').setInputFiles('tests/fixtures/blank-receipt.png');
    await alice.getByRole('button', { name: 'Scan receipt' }).click();
    await visible(alice.getByText('Enter the receipt items by hand.'));
    await alice.getByLabel('Item name').fill('Train');
    await alice.getByLabel('Item amount').fill('48');
    await alice.getByRole('group', { name: 'Item', exact: true }).getByLabel('Blaire', { exact: true }).check();
    await fit(alice);
    await alice.getByRole('button', { name: 'Save expense' }).click();
    await alice.getByRole('dialog').waitFor({ state: 'hidden' });
    await alice.goto(url);
    await expenseDetails(alice, 'Mobile train');
    const receipt = new URL(await alice.getByRole('link', { name: 'View receipt' }).getAttribute('href'), url).href;
    await blaire.goto(url);
    await settle(blaire);
    await blaire.getByRole('button', { name: 'Record repayment', exact: true }).click();
    await disclose(blaire, 'Change details');
    await blaire.getByLabel('Paid by', { exact: true }).selectOption({ label: 'Blaire' });
    await blaire.getByLabel('Paid to', { exact: true }).selectOption({ label: 'Alice' });
    await blaire.getByLabel('Repayment amount').fill('6');
    await fit(blaire);
    await blaire.getByRole('button', { name: 'Save repayment' }).click();
    await visible(blaire.getByRole('list', { name: 'Suggested repayments' }).getByText('Blaire pays Alice ₹42.00'));
    const apiPath = url.replace('/groups/', '/api/groups/');
    const invites = await alice.request.post(apiPath + '/invites', { data: {} });
    const { token } = await invites.json();
    for (let batch = 0; batch < 6; batch++) {
      await Promise.all(Array.from({ length: 9 }, async (_, index) => {
        const guest = await browser.newContext();
        try {
          const ordinal = batch * 9 + index;
          const create = await guest.request.post(target + '/api/register', { data: {
            name: 'Traveler ' + ordinal, email: 'traveler' + ordinal + '@trip.test', password, upiId: 'traveler@fictional', phone: '+12025550101'
          } });
          assert.equal(create.status(), 201);
          assert.equal((await guest.request.post(target + '/api/join', { data: { token } })).status(), 200);
        } finally {
          await guest.close();
        }
      }));
    }
    const ownerId = (await (await alice.request.get(target + '/api/me')).json()).id;
    for (let batch = 0; batch < 10; batch++) {
      await Promise.all(Array.from({ length: 12 }, async (_, index) => {
        const row = batch * 12 + index;
        const response = await alice.request.post(apiPath + '/expenses', { data: {
          title: 'Fare ' + row, date: '2026-11-30', total: 100, mode: 'equal',
          payers: [{ user: ownerId, amount: 100 }], participants: [{ user: ownerId, amount: 1 }]
        } });
        assert.equal(response.status(), 201);
      }));
    }
    const full = await (await alice.request.get(apiPath)).json();
    assert.equal(full.members.length, 56);
    assert.equal(full.expenses.length, 121);
    assert.equal(full.spending, 16800);
    const imageBefore = await (await alice.request.get(receipt)).body();
    await app.stop();
    await app.start();
    for (const page of [alice, blaire]) {
      await page.goto(url);
      await settle(page);
      await visible(page.getByRole('list', { name: 'Suggested repayments' }).getByText('Blaire pays Alice ₹42.00'));
      await backToGroup(page);
      await disclose(page, 'Ledger details');
      await visible(page.getByText('₹168.00', { exact: true }));
      await visible(page.getByText('Page 1 of 7', { exact: true }));
      const first = await page.getByRole('list', { name: 'Expenses' }).getByRole('listitem').count();
      assert.equal(first, 20);
      await page.getByRole('button', { name: 'Next expenses page' }).click();
      await visible(page.getByText('Page 2 of 7', { exact: true }));
      await fit(page);
      const protectedReceipt = await page.request.get(receipt);
      assert.equal(protectedReceipt.status(), 200);
      assert.deepEqual(await protectedReceipt.body(), imageBefore);
    }
    await blaire.getByRole('link', { name: 'Totals' }).click();
    await visible(blaire.getByRole('heading', { name: 'Totals' }));
    await disclose(blaire, 'Breakdowns');
    await visible(reportRow(blaire, 'Group spending').getByText('₹168.00', { exact: true }));
    const people = blaire.getByRole('table', { name: 'People' });
    const aliceRow = people.getByRole('row').filter({ has: blaire.getByRole('rowheader', { name: /^Alice/ }) });
    const blaireRow = people.getByRole('row').filter({ has: blaire.getByRole('rowheader', { name: /^Blaire/ }) });
    await visible(aliceRow.getByRole('cell', { name: /^₹168\.00/ }));
    await visible(aliceRow.getByRole('cell', { name: /^₹120\.00/ }));
    await visible(blaireRow.getByRole('cell', { name: /^₹48\.00/ }));
    await visible(reportRow(blaire, 'Recorded repayments').getByText('₹6.00', { exact: true }));
    await visible(reportRow(blaire, 'Outstanding debt').getByText('₹42.00', { exact: true }));
    const matching = blaire.getByRole('table', { name: 'Matching expenses' });
    assert.equal(await matching.getByRole('link').count(), 121);
    await fit(blaire);
    await matching.getByRole('link', { name: 'Mobile train' }).click();
    await visible(blaire.getByRole('link', { name: 'View receipt' }));
    assert.equal((await fetch(receipt)).status, 401);
  } finally {
    await app.stop();
    await rm(scratch, { recursive: true });
  }
}

async function mobileRedesignFlow(screenshots = process.env.FAIRSHARE_SCREENSHOTS) {
  const { page: alice } = await register('Avery', 390);
  const { page: blaire } = await register('Blair', 390);
  const { page: casey } = await register('Charlie', 390);
  const longName = 'Jamie Alexandria Constantinopoulos';
  const { page: outsider } = await register('Jamie', 390, longName);
  const nav = alice.getByRole('navigation', { name: 'Main navigation' });
  await nav.getByRole('link', { name: 'Activity' }).click();
  await visible(alice.getByRole('heading', { name: 'Activity' }));
  await nav.getByRole('link', { name: 'Account' }).click();
  await visible(alice.getByRole('heading', { name: 'Account' }));
  await nav.getByRole('link', { name: 'Groups' }).click();
  await visible(alice.getByRole('heading', { name: 'Your groups' }));
  for (const width of [320, 375, 390, 430, 1280]) {
    await alice.setViewportSize({ width, height: 900 });
    await fit(alice);
    for (const item of await nav.getByRole('link').all()) {
      const bounds = await item.boundingBox();
      assert.ok(bounds.width >= 44 && bounds.height >= 44);
    }
  }
  await alice.setViewportSize({ width: 390, height: 900 });
  const url = await group(alice, 'Coastal weekend');
  await outsider.goto(url + '/balances', { waitUntil: 'domcontentloaded' });
  await visible(outsider.getByRole('alert').getByText('Join this group to view its expenses.'));
  await invite(alice, blaire, 'Coastal weekend');
  await invite(alice, casey, 'Coastal weekend');
  await expense(alice, { title: 'Pier tickets', total: '10', payer: {}, participant: { Charlie: '' }, date: '2026-10-18' });
  await expense(alice, { title: 'Market lunch', total: '20', payer: { Blair: '20' }, participant: { Avery: '' }, category: 'Meals', date: '2026-10-19' });
  await expense(alice, { title: 'Harbor ferry', total: '10', payer: { Charlie: '10' }, participant: { Blair: '' }, category: 'Transit', date: '2026-10-19' });
  for (const width of [320, 375, 390, 430, 1280]) {
    await alice.setViewportSize({ width, height: 900 });
    await fit(alice);
    await visible(alice.getByText('You owe', { exact: true }));
    assert.equal(await alice.locator('.expense-date').count(), 2);
  }
  const folder = screenshots ?? join(tmpdir(), 'fairshare-mobile-redesign-' + suffix);
  await mkdir(folder, { recursive: true });
  for (const width of [390, 1280]) {
    await alice.setViewportSize({ width, height: 900 });
    const capture = async name => {
      await fit(alice);
      await alice.screenshot({ path: join(folder, name + '-' + width + '.png'), animations: 'disabled' });
    };
    await capture('group-feed');
    await alice.getByRole('link', { name: 'Balances', exact: true }).click();
    await visible(alice.getByRole('heading', { name: 'Group balances' }));
    await visible(alice.getByText('owes ₹10.00'));
    await visible(alice.getByText('gets back ₹10.00'));
    await capture('balances');
    const suggestions = alice.getByRole('list', { name: 'Suggested repayments' });
    await visible(suggestions);
    assert.equal(await suggestions.getByRole('listitem').count(), 1);
    await visible(suggestions.getByText('Avery pays Blair ₹10.00'));
    await alice.getByRole('link', { name: 'Back to Coastal weekend' }).click();
    await alice.getByRole('link', { name: 'Totals', exact: true }).click();
    await visible(alice.getByRole('heading', { name: 'Totals' }));
    await sharePercentage(alice, '50% of group spending', 'INR · All time · All expenses');
    await visible(reportRow(alice, 'Group spending').getByText('₹40.00', { exact: true }));
    await visible(reportRow(alice, 'Your share').getByText('₹20.00', { exact: true }));
    assert.ok(await alice.getByLabel('Search expenses').isHidden());
    await capture('totals');
    await alice.getByRole('link', { name: 'Back to Coastal weekend' }).click();
    await alice.getByRole('button', { name: 'Add expense', exact: true }).click();
    await visible(alice.getByRole('dialog', { name: 'Add expense' }));
    const entry = alice.getByRole('dialog', { name: 'Add expense' });
    assert.deepEqual(await entry.locator('input:visible, select:visible').evaluateAll(fields => fields.map(field => field.name.split(':')[0])),
      ['title', 'total', 'date', 'included', 'included', 'included']);
    await capture('expense-entry');
    await alice.getByRole('button', { name: 'Cancel', exact: true }).click();
  }
  const path = url.replace('/groups/', '/api/groups/');
  const ledger = async () => (await alice.request.get(path)).json();
  await alice.getByRole('link', { name: 'Settle up', exact: true }).click();
  await alice.getByRole('button', { name: 'Record payment' }).click();
  const confirmation = alice.getByRole('dialog', { name: 'Confirm repayment' });
  assert.equal(await confirmation.locator('input:visible, select:visible').count(), 0);
  await visible(confirmation.getByText('Avery pays Blair ₹10.00', { exact: true }));
  await fit(alice);
  assert.equal((await ledger()).repayments.length, 0);
  await alice.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.equal((await ledger()).repayments.length, 0);
  await alice.getByRole('button', { name: 'Record payment' }).click();
  const [result] = await Promise.all([
    alice.waitForResponse(response => response.url() === path + '/repayments' && response.request().method() === 'POST'),
    alice.getByRole('button', { name: 'Confirm payment' }).click()
  ]);
  assert.equal(result.status(), 201, await result.text());
  await visible(alice.getByText('Everyone is settled up.'));
  assert.equal((await ledger()).repayments.length, 1);
  await alice.getByRole('button', { name: 'Delete repayment' }).click();
  await alice.getByRole('button', { name: 'Confirm deletion' }).click();
  await visible(alice.getByText('Avery pays Blair ₹10.00'));
  assert.equal((await ledger()).repayments.length, 0);
  await backToGroup(alice);
  await expenseDetails(alice, 'Market lunch');
  await alice.getByRole('button', { name: 'View history' }).click();
  await visible(alice.getByRole('dialog').getByText('Added · Market lunch'));
  await alice.getByRole('button', { name: 'Close', exact: true }).click();
  await blaire.goto(url, { waitUntil: 'domcontentloaded' });
  await expenseDetails(blaire, 'Market lunch');
  assert.equal(await blaire.getByRole('button', { name: 'Edit Market lunch' }).count(), 0);
  await blaire.getByRole('textbox', { name: 'Comment', exact: true }).fill('Lunch receipt is in the group chat.');
  await disclose(blaire, 'Mention someone');
  await blaire.getByRole('checkbox', { name: 'Mention Charlie' }).check();
  await blaire.getByRole('button', { name: 'Post comment' }).click();
  await visible(blaire.getByText('Lunch receipt is in the group chat.'));
  await casey.getByRole('link', { name: 'Activity' }).click();
  await visible(casey.getByText('Blair mentioned you on Market lunch'));
  await casey.getByRole('button', { name: 'Open expense' }).click();
  await visible(casey.getByText('Lunch receipt is in the group chat.'));
  await casey.reload();
  await visible(casey.getByText('Lunch receipt is in the group chat.'));
  await casey.goBack();
  await visible(casey.getByRole('heading', { name: 'Activity' }));
  await casey.goForward();
  await visible(casey.getByText('Lunch receipt is in the group chat.'));

  await alice.getByRole('button', { name: 'Add expense', exact: true }).click();
  const receiptForm = alice.getByRole('dialog', { name: 'Add expense' });
  await visible(receiptForm);
  await alice.keyboard.press('Tab');
  assert.ok(await receiptForm.getByLabel('Expense name').evaluate(input =>
    document.activeElement === input && getComputedStyle(input).outlineStyle === 'solid'));
  await disclose(alice, 'More options');
  await disclose(alice, 'Receipt');
  await receiptForm.getByLabel('Receipt image').setInputFiles('tests/fixtures/blank-receipt.png');
  await receiptForm.getByRole('button', { name: 'Scan receipt' }).click();
  await visible(receiptForm.getByText('Enter the receipt items by hand.'));
  await receiptForm.getByLabel('Expense name').fill('Parking receipt');
  await receiptForm.getByLabel('Total amount').fill('5');
  await receiptForm.getByLabel('Item name').fill('Parking');
  await receiptForm.getByLabel('Item amount').fill('5');
  await receiptForm.getByRole('group', { name: 'Item', exact: true }).getByLabel('Avery').check();
  await receiptForm.getByRole('button', { name: 'Save expense' }).click();
  await expenseDetails(alice, 'Parking receipt');
  const receipt = new URL(await alice.getByRole('link', { name: 'View receipt' }).getAttribute('href'), url);
  assert.deepEqual(await (await alice.request.get(receipt.href)).body(), await readFile('tests/fixtures/blank-receipt.png'));
  assert.equal((await outsider.request.get(receipt.href)).status(), 403);

  await invite(alice, outsider, 'Coastal weekend');
  assert.deepEqual(await (await outsider.request.get(receipt.href)).body(), await readFile('tests/fixtures/blank-receipt.png'));
  await expense(alice, { title: 'Villa deposit', total: '21474836.47', payer: {}, participant: { [longName]: '' }, currency: 'USD' });
  await visible(alice.getByText('Villa deposit', { exact: true }));
  await alice.getByRole('link', { name: 'Balances', exact: true }).click();
  await visible(alice.getByRole('heading', { name: 'Group balances' }));
  await alice.getByLabel('Balance currency').selectOption('USD');
  const memberRow = alice.getByRole('list', { name: 'Member balances' }).getByRole('listitem').filter({ hasText: longName });
  const name = memberRow.getByText(longName);
  const debt = memberRow.locator('span').last();
  const deposit = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'USD' }).format(21474836.47);
  assert.equal((await debt.textContent()).replace(/\s+/g, ' ').trim(), 'owes ' + deposit);
  for (const width of [320, 375, 390, 430]) {
    await alice.setViewportSize({ width, height: 900 });
    await fit(alice);
    const nameBox = await name.boundingBox();
    const debtBox = await debt.boundingBox();
    assert.ok(nameBox.x + nameBox.width <= debtBox.x && debtBox.x + debtBox.width <= width);
  }
  await backToGroup(alice);
  await alice.getByRole('link', { name: 'Totals', exact: true }).click();
  await alice.getByRole('combobox', { name: 'Report currency', exact: true }).selectOption('USD');
  await visible(reportRow(alice, 'Group spending').getByText(deposit, { exact: true }));
  await visible(reportRow(alice, 'Outstanding debt').getByText(deposit, { exact: true }));
  await visible(reportRow(alice, 'Outstanding debt').getByText('USD · Current · Whole group', { exact: true }));
  const reportPeriod = alice.getByRole('navigation', { name: 'Report period', exact: true });
  await visible(reportPeriod);
  assert.equal(await reportPeriod.getAttribute('aria-description'),
    'Applies to spending and recorded repayments. Outstanding debt is current.');
  await reportPeriod.getByRole('link', { name: 'This month' }).click();
  const previous = reportPeriod.getByRole('link', { name: 'Previous month' });
  await visible(previous);
  const monthUrl = alice.url();
  await previous.click();
  await alice.getByRole('link', { name: 'Next month' }).click();
  await alice.waitForURL(monthUrl);
  await alice.getByRole('link', { name: 'All time' }).click();
  await visible(reportRow(alice, 'Group spending').getByText(deposit, { exact: true }));

  const avery = (await ledger()).members.find(member => member.name === 'Avery').id;
  for (let index = 0; index < 17; index++) {
    const result = await alice.request.post(path + '/expenses', { headers: { origin: new URL(url).origin }, data: {
      title: 'Beach fare ' + (index + 1), date: '2026-10-18', mode: 'equal', total: 100,
      participants: [{ user: avery, amount: 1 }]
    } });
    assert.equal(result.status(), 201);
  }
  await backToGroup(alice);
  const expenses = alice.getByRole('list', { name: 'Expenses' });
  assert.equal(await expenses.getByRole('listitem').count(), 20);
  const add = alice.getByRole('button', { name: 'Add expense', exact: true });
  const buttonTop = (await add.boundingBox()).y;
  const nextPage = alice.getByRole('button', { name: 'Next expenses page' });
  await nextPage.scrollIntoViewIfNeeded();
  const pageControl = await nextPage.boundingBox();
  assert.ok((await alice.locator('main').evaluate(el => el.scrollTop)) > 300);
  assert.equal((await add.boundingBox()).y, buttonTop);
  assert.ok(pageControl.y + pageControl.height <= buttonTop);
  await add.click();
  await visible(alice.getByRole('dialog', { name: 'Add expense' }));
  await fit(alice);
  await alice.getByRole('button', { name: 'Cancel', exact: true }).click();
  await nextPage.click();
  await visible(alice.getByText('Page 2 of 2'));
  assert.equal(await expenses.getByRole('listitem').count(), 2);
  await fit(alice);
}

async function sleekUiFlow() {
  const evidence = [];
  const folder = process.env.FAIRSHARE_SCREENSHOTS;
  if (folder) await mkdir(folder, { recursive: true });
  const capture = async (page, route, width) => {
    await fit(page);
    if (folder && width !== 375) {
      await page.screenshot({ path: join(folder, route + '-' + width + '.png'), animations: 'disabled' });
    }
    const unmarked = await page.locator(':is(input, select, textarea):required:visible').evaluateAll(fields =>
      fields.filter(field => ![...field.labels].some(label => {
        const marker = label.querySelector('.required-mark');
        return marker?.textContent === '*' && marker.getAttribute('aria-hidden') === 'true' &&
          marker.getBoundingClientRect().width > 0;
      })).map(field => field.name));
    assert.deepEqual(unmarked, [], 'Visible required fields have a marker on ' + route);
    const view = await page.evaluate(() => {
      const main = document.querySelector('main');
      const panel = main.querySelector('.panel, .group-cover');
      const heading = main.querySelector('h1');
      const control = panel?.querySelector('input, button, a.button');
      return {
        font: getComputedStyle(heading).fontFamily,
        surface: panel && getComputedStyle(panel).backgroundColor,
        controlBorder: control && getComputedStyle(control).borderColor,
        foreground: getComputedStyle(main).color,
        background: getComputedStyle(document.documentElement).backgroundColor
      };
    });
    return view;
  };
  const contrast = (first, second) => {
    const luminance = color => color.match(/\d+/g).slice(0, 3).map(Number)
      .map(value => value / 255)
      .map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
      .reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0);
    const a = luminance(first);
    const b = luminance(second);
    return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
  };

  const { page } = await register('Nina', 390);
  const { page: friend } = await register('Remy', 390);
  const name = 'Alpine weekend';
  const url = await group(page, name);
  const inviteUrl = await invite(page, friend, name);
  await expense(page, { title: 'Rail tickets', total: '36', payer: {}, participant: { Remy: '' }, date: '2026-11-28' });
  await visible(page.getByText('Rail tickets'));
  const guest = await browser.newPage();
  guest.setDefaultTimeout(8000);
  await guest.goto(target, { waitUntil: 'domcontentloaded' });
  for (const width of [375, 390, 1280]) {
    await guest.setViewportSize({ width, height: 900 });
    await page.setViewportSize({ width, height: 900 });
    await visible(guest.getByRole('heading', { name: 'Sign in to Fairshare' }));
    evidence.push(await capture(guest, 'sign-in', width));
    await guest.getByRole('button', { name: 'Create account', exact: true }).click();
    evidence.push(await capture(guest, 'signup', width));
    await guest.getByRole('button', { name: 'Back to sign in' }).click();

    for (const [route, href, heading] of [
      ['groups', '/', 'Your groups'], ['feed', url, name], ['balances', url + '/balances', 'Group balances'],
      ['settlement', url + '/settle', 'Settle up'], ['totals', url + '/reports', 'Totals'],
      ['settings', url + '/settings', 'Group settings'], ['account', '/account', 'Account'],
      ['activity', '/activity', 'Activity'], ['invite', inviteUrl, 'Group invitation']
    ]) {
      await page.goto(new URL(href, target).href, { waitUntil: 'domcontentloaded' });
      await visible(page.getByRole('heading', { name: heading, exact: true }));
      evidence.push(await capture(page, route, width));
      for (const link of await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link').all()) {
        const bounds = await link.boundingBox();
        assert.ok(bounds.width >= 44 && bounds.height >= 44);
      }
    }

    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await visible(page.getByText('Rail tickets'));
    await expenseDetails(page, 'Rail tickets');
    await capture(page, 'expense-detail', width);
    await page.getByRole('button', { name: 'Add expense', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Add expense' });
    await visible(dialog);
    await capture(page, 'expense-entry', width);
    if (width < 600) await page.setViewportSize({ width, height: 360 });
    const title = dialog.getByLabel('Expense name');
    await title.focus();
    await page.keyboard.press('Tab');
    const total = dialog.getByLabel('Total amount');
    assert.ok(await total.evaluate(element => element === document.activeElement));
    const focus = await total.evaluate(element => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return {
        style: style.outlineStyle, color: style.outlineColor, field: style.backgroundColor,
        visible: element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
      };
    });
    assert.equal(focus.style, 'solid');
    assert.ok(focus.visible && contrast(focus.color, focus.field) >= 3);
    const save = dialog.getByRole('button', { name: 'Save expense' });
    const bounds = await save.boundingBox();
    assert.ok(bounds.width >= 44 && bounds.height >= 44);
    await save.scrollIntoViewIfNeeded();
    assert.ok(await save.evaluate(element => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    }));
    await page.keyboard.press('Escape');
    await visible(page.getByRole('button', { name: 'Add expense', exact: true }).and(page.locator(':focus')));
    await page.setViewportSize({ width, height: 900 });

    await friend.setViewportSize({ width, height: 900 });
    await friend.goto(url + '/settle', { waitUntil: 'domcontentloaded' });
    await friend.getByRole('button', { name: 'Pay with UPI' }).click();
    await visible(friend.getByRole('dialog'));
    await capture(friend, 'payment', width);
    if (width < 600) await friend.setViewportSize({ width, height: 360 });
    const payment = friend.getByRole('dialog', { name: 'Pay with UPI' });
    await payment.getByRole('button', { name: 'Show payment instructions' }).click();
    await visible(payment.getByRole('button', { name: 'Use UPI ID instead' }));
    const paid = payment.getByRole('button', { name: "I've paid" });
    await paid.scrollIntoViewIfNeeded();
    assert.ok(await paid.evaluate(element => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return width >= 44 && height >= 44 &&
        element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    }));
    await friend.keyboard.press('Escape');
    assert.equal((await (await friend.request.get(url.replace('/groups/', '/api/groups/'))).json()).repayments.length, 0);
  }
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await visible(page.getByText('Rail tickets'));
  assert.equal(await page.locator('#account-menu a svg[aria-hidden="true"]').count(), 3,
    'Each named navigation link uses a decorative SVG from the shared stroke set');
  assert.ok(evidence.every(view => view.font === evidence[0].font &&
    contrast(view.foreground, view.background) >= 4.5));
  assert.ok(contrast(evidence[0].controlBorder, evidence[0].surface) >= 3, 'Form field boundary contrast');
  const control = page.getByRole('button', { name: 'Add expense', exact: true });
  const buttonColors = locator => locator.evaluate(element => {
    const style = getComputedStyle(element);
    return { text: style.color, fill: style.backgroundColor, border: style.borderColor };
  });
  const primary = await buttonColors(control);
  const secondary = await buttonColors(page.getByRole('link', { name: 'Balances', exact: true }));
  assert.notEqual(primary.fill, secondary.fill);
  assert.ok(contrast(primary.text, primary.fill) >= 4.5);
  assert.ok(contrast(secondary.text, secondary.fill) >= 4.5);
  assert.ok(contrast(secondary.border, secondary.fill) >= 3);
  const transition = () => control.evaluate(element => parseFloat(getComputedStyle(element).transitionDuration));
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  assert.ok(await transition() > 0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await transition(), 0);
  await mobileRedesignFlow(folder && join(folder, 'ledger-workload'));
}

async function completeFlow() {
  const response = await fetch(new URL('/healthz', target));
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  assert.equal(response.headers.get('x-fairshare-commit'), head);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'ok', database: 'ok', commit: head });
  const { page } = await register('Alice', 1280);
  await group(page, 'Complete local ledger');
  await expense(page, { title: 'Local breakfast', total: '9.25', payer: { Alice: '9.25' }, participant: { Alice: '' } });
  await visible(page.getByText('Local breakfast', { exact: true }));
  await fit(page);
  await page.getByRole('link', { name: 'Totals' }).click();
  await disclose(page, 'Breakdowns');
  await visible(page.getByRole('table', { name: 'People' }));
  await fit(page);
}

async function appFlow() {
  const response = await fetch(new URL('/healthz', target));
  assert.equal(response.status, 200);
  const { status, database } = await response.json();
  assert.equal(status, 'ok');
  assert.equal(database, 'ok');
  const { page } = await register('Alice');
  await group(page, 'First trip');
  await visible(page.getByText('No expenses yet.'));
  await fit(page);
}

try {
  await ({
    app: appFlow,
    'accounts-groups': accountFlow,
    'shared-ledger': sharedLedgerFlow,
    'ledger-resume': ledgerResumeFlow,
    expense: expenseFlow,
    'expense-feedback': expenseFeedbackFlow,
    'expense-draft-retry': expenseDraftRetryFlow,
    'expense-context': expenseContextFlow,
    'expense-shares-balance': expenseSharesBalanceFlow,
    'advanced-split-renderer': advancedSplitRendererFlow,
    'expense-icons': expenseIconsFlow,
    'essential-inputs': essentialInputsFlow,
    settlement: settlementFlow,
    "upi-handoff": upiHandoffFlow,
    "phone-first": upiHandoffFlow,
    "signup-upi": signupUpiFlow,
    "phone-payment": upiHandoffFlow,
    debt: () => settlementFlow(true),
    roles: rolesFlow,
    'member-removal-balance': memberRemovalBalanceFlow,
    collaboration: collaborationFlow,
    receipt: receiptFlow,
    'receipt-benchmark': receiptBenchmarkFlow,
    sharing: sharingFlow,
    currency: currencyFlow,
    'expense-conversion-detail': () => currencyFlow(true),
    reporting: reportingFlow,
    'report-settlement-totals': reportSettlementTotalsFlow,
    'report-route-module': reportRouteModuleFlow,
    mobile: mobileFlow,
    'mobile-complete': mobileCompleteFlow,
    'mobile-redesign': mobileRedesignFlow,
    'sleek-ui': sleekUiFlow,
    complete: completeFlow
  })[scenario]();
} finally {
  await browser.close();
}
