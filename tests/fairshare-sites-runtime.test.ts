import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { cookies, identity, sitesRuntime } from './support/sites-runtime.mjs';

test('integration:fairshare-sites-runtime serves its Worker and rejects unsigned application identity', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'fairshare-sites-'));
  t.after(() => rm(directory, { recursive: true }));
  const site = await sitesRuntime(directory);
  t.after(() => site.close());
  const health = await site.dispatch('/healthz');
  assert.equal(health.status, 200);
  assert.equal((await health.json()).database, 'ok');
  assert.equal(health.headers.get('x-fairshare-commit'), (await readFile('dist/build-sha', 'utf8')).trim());
  const home = await site.dispatch('/');
  assert.equal(home.status, 200);
  assert.match(await home.text(), /<html lang="en" data-sites>/);
  assert.match(home.headers.get('content-security-policy')!, /frame-ancestors 'none'/);
  await site.api('GET', '/groups', { status: 401, headers: { 'oai-authenticated-user-id': 'irrelevant' } });
  await site.api('POST', '/login', { body: { email: 'test@example.com', password: 'fixture-only' }, status: 404 });
  await site.api('POST', '/register', { body: {}, status: 404 });

  for (const bad of [
    { issuer: 'https://other.example' }, { aud: 'different-client' }, { expired: true }, { wrongSignature: true },
    { claims: { nonce: 'different-nonce' } }, { claims: { email_verified: false } }
  ]) {
    const { callback, flow } = await site.begin({ ...identity('Rejected Member'), ...bad });
    assert.equal((await site.dispatch(callback, { headers: { cookie: flow } })).status, 400);
    assert.equal((await site.dispatch(callback, { headers: { cookie: flow } })).status, 400);
  }

  const owner = identity('Trip Owner');
  const { callback, flow } = await site.begin(owner, '//external.example');
  assert.equal((await site.dispatch(callback)).status, 400);
  const state = new URL(callback);
  state.searchParams.set('state', 'wrong');
  assert.equal((await site.dispatch(state, { headers: { cookie: flow } })).status, 400);
  const auth = await site.dispatch(callback, { headers: { cookie: flow } });
  assert.equal(auth.status, 303, await auth.text());
  assert.equal(auth.headers.get('location'), '/');
  assert.equal((await site.dispatch(callback, { headers: { cookie: flow } })).status, 400);
  const pending = cookies(auth.headers, '__Secure-fairshare-profile');
  await site.api('GET', '/me', { cookie: pending, status: 401 });
  await site.api('POST', '/auth/profile', { cookie: pending, body: { name: owner.name }, status: 400 });
  await site.api('POST', '/auth/profile', {
    cookie: pending, body: { name: owner.name, upiId: 'owner@upi' }, status: 403,
    headers: { origin: 'https://external.example' }
  });
  const registered = await site.api('POST', '/auth/profile', {
    cookie: pending, body: { name: owner.name, upiId: 'owner@upi' }, status: 201
  });
  const session = cookies(registered.headers, 'fairshare_session');
  assert.match(registered.headers.getSetCookie().find(value => value.startsWith('fairshare_session=')), /HttpOnly; Secure; SameSite=Lax/);
  await site.api('POST', '/auth/profile', { cookie: pending, body: { name: owner.name, upiId: 'owner@upi' }, status: 401 });
  assert.equal((await site.api('GET', '/me/upi', { cookie: session })).data.upiId, 'owner@upi');
  assert.equal((await site.api('GET', '/me/phone', { cookie: session })).data.phone, null);

  // The stable Google subject survives an email change. The same verified email on
  // a different subject cannot open this account or its financial resources.
  const repeat = await site.begin({ ...owner, email: 'renamed@example.com' });
  const accepted = await site.dispatch(repeat.callback, { headers: { cookie: repeat.flow } });
  const nextSession = cookies(accepted.headers, 'fairshare_session');
  assert.equal((await site.api('GET', '/me', { cookie: nextSession })).data.id, registered.data.id);
  const different = await site.begin({ ...owner, sub: 'unlinked-subject' });
  const unlinked = await site.dispatch(different.callback, { headers: { cookie: different.flow } });
  await site.api('POST', '/auth/profile', {
    cookie: cookies(unlinked.headers, '__Secure-fairshare-profile'), body: { name: owner.name, upiId: 'owner@upi' }, status: 409
  });

  await site.api('POST', '/logout', { cookie: session, body: {} });
  await site.api('GET', '/me', { cookie: session, status: 401 });
});

test('integration:fairshare-sites-runtime persists full ledger writes, conversion, recurring entries and reversals', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'fairshare-sites-ledger-'));
  const site = await sitesRuntime(directory);
  try {
    const { api, register } = site;
    const [owner, friend, third, outsider] = await Promise.all([
      register(identity('Ledger Owner'), { name: 'Ledger Owner', upiId: 'ledger@upi', phone: '+12025550101' }),
      register(identity('Ledger Friend')), register(identity('Ledger Third')), register(identity('Ledger Outsider'))
    ]);
    const { data: group } = await api('POST', '/groups', { ...owner, body: { name: 'Ledger trip' }, status: 201 });
    const path = '/groups/' + group.id;
    const { data: invite } = await api('POST', path + '/invites', { ...owner, body: {}, status: 201 });
    for (const person of [friend, third]) await api('POST', '/join', { ...person, body: invite });
    const users = [owner.id, friend.id, third.id];
    const people = (amounts: number[]) => amounts.map((amount, index) => ({ user: users[index], amount }));
    const ledger = async (person = owner, query = '') => (await api('GET', path + query, person)).data;
    const draft = { date: '2024-01-31', total: 1001, category: 'Meals', payers: people([700, 301]) };
    const splits = [
      { mode: 'equal', participants: people([0, 0, 0]) },
      { mode: 'exact', participants: people([250, 250, 501]) },
      { mode: 'percentage', participants: people([3333, 3333, 3334]) },
      { mode: 'shares', participants: people([1, 5, 2]) },
      { mode: 'adjustment', participants: people([10, -10, 0]) },
      { mode: 'itemized', items: [{ title: 'Meal', amount: 990, users }], tax: 13, discount: 2 }
    ];
    const entries = [];
    for (const split of splits) {
      const body = { ...draft, ...split, title: split.mode };
      const { data: entry } = await api('POST', path + '/expenses', { ...owner, body, status: 201 });
      assert.equal(entry.allocations.reduce((sum, share) => sum + share.amount, 0), 1001);
      assert.equal(entry.payers.reduce((sum, share) => sum + share.amount, 0), 1001);
      entries.push(entry);
    }
    await api('GET', path + '/report', { ...outsider, status: 403 });
    await api('GET', path + '/history', { ...outsider, status: 403 });
    await api('GET', path + '/expenses.csv', { ...outsider, status: 403 });
    await api('POST', path + '/expenses', { ...owner, status: 400,
      body: { ...draft, mode: 'exact', title: 'Invalid split', participants: people([499, 500]) } });
    await api('POST', path + '/expenses', { ...owner, status: 400,
      body: { ...draft, mode: 'equal', title: 'Invalid group', participants: [{ user: outsider.id, amount: 0 }] } });
    assert.equal((await ledger()).spending, 6006);

    const key = crypto.randomUUID();
    const body = { ...draft, ...splits[0], title: 'Monthly', repeat: 'monthly' };
    const duplicates = await Promise.all(Array.from({ length: 4 }, () => api('POST', path + '/expenses',
      { ...owner, body, key, status: 201 })));
    const saved = duplicates[0].data;
    assert.ok(duplicates.every(result => result.data.id === saved.id));
    await api('POST', path + '/expenses', { ...owner, body: { ...body, title: 'Changed retry' }, key, status: 409 });
    const catchup = await Promise.all(Array.from({ length: 4 }, () =>
      api('POST', path + '/recurring/run', { ...owner, body: { through: '2024-04-30' } })));
    assert.equal(catchup.reduce((sum, result) => sum + result.data.added, 0), 3);
    assert.deepEqual((await ledger(friend)).expenses.filter(entry => entry.title === 'Monthly').map(entry => entry.date),
      ['2024-04-30', '2024-03-31', '2024-02-29', '2024-01-31']);

    const expensePath = path + '/expenses/' + entries[0].id;
    await api('PATCH', expensePath, { ...friend, body: { ...draft, ...splits[0], title: 'Forbidden', revision: 1 }, status: 403 });
    const edit = { ...draft, ...splits[0], title: 'Corrected', revision: 1 };
    assert.equal((await api('PATCH', expensePath, { ...owner, body: edit })).data.revision, 2);
    await api('PATCH', expensePath, { ...owner, body: edit, status: 409 });
    await api('DELETE', expensePath, owner);
    const history = (await api('GET', expensePath + '/history', friend)).data;
    assert.deepEqual(history.map(({ revision, action }) => [revision, action]), [[1, 'create'], [2, 'edit'], [3, 'delete']]);
    assert.equal(history[1].snapshot.title, 'Corrected');
    assert.ok(history.every(event => !('group_id' in event.snapshot)));

    await api('POST', path + '/expenses/' + saved.id + '/comments', { ...friend,
      body: { text: 'Please check the fare.', mentions: [owner.id] }, status: 201 });
    const notices = (await api('GET', '/notifications', owner)).data;
    assert.equal(notices.length, 1);
    assert.equal(notices[0].read, false);
    await api('PATCH', '/notifications/' + notices[0].id, { ...owner, body: {} });
    assert.equal((await api('GET', '/notifications', owner)).data[0].read, true);

    const repayment = { from: friend.id, to: owner.id, amount: 10, currency: 'USD', date: '2024-03-02' };
    const paymentKey = crypto.randomUUID();
    const payments = await Promise.all(Array.from({ length: 4 }, () => api('POST', path + '/repayments', {
      ...friend, status: 201, key: paymentKey, body: repayment
    })));
    const payment = payments[0];
    assert.ok(payments.every(result => result.data.id === payment.data.id));
    assert.equal((await ledger()).repayments.filter(entry => entry.currency === 'USD').length, 1);
    await api('POST', path + '/repayments', { ...friend, key: paymentKey, body: { ...repayment, amount: 11 }, status: 409 });
    const usd = await api('POST', path + '/expenses', { ...third, status: 201,
      body: { ...draft, ...splits[0], title: 'Overseas', currency: 'USD' } });
    assert.equal((await ledger()).ledgers.USD.spending, 1001);
    await api('POST', path + '/conversions', { ...friend, status: 403,
      body: { from: 'USD', to: 'INR', rate: '2', source: 'Test rate', date: '2024-03-02', confirmed: true } });
    const { data: conversion } = await api('POST', path + '/conversions', { ...owner, status: 201,
      body: { from: 'USD', to: 'INR', rate: '2', source: 'Test rate', date: '2024-03-02', confirmed: true } });
    const converted = await ledger();
    assert.equal(converted.expenses.find(entry => entry.id === usd.data.id).accounting.total, 2002);
    assert.equal(converted.repayments.find(entry => entry.id === payment.data.id).accounting.amount, 20);
    assert.equal(converted.expenses.find(entry => entry.id === usd.data.id).conversion.id, conversion.id);
    const upi = (await api('POST', path + '/upi-instructions', { ...friend,
      body: { to: owner.id, amount: 120, currency: 'INR' } })).data;
    assert.match(JSON.stringify(upi), /202/);

    await api('PUT', path + '/default-split', { ...owner, body: { expenseId: saved.id } });
    assert.deepEqual((await ledger(friend)).defaultSplit, { mode: 'equal', participants: splits[0].participants });
    const report = (await api('GET', path + '/report?category=Meals&from=2024-01-01&to=2024-04-30', friend)).data;
    assert.equal(report.spending.group, converted.spending);
    const { data: csv } = await api('GET', path + '/expenses.csv', owner);
    const [heading, ...lines] = csv.trimEnd().split(/\r?\n/);
    const bulk = [heading, ...Array.from({ length: 10 }, () => lines).flat()].join('\n');
    const { data: preview } = await api('POST', path + '/imports/preview', { ...friend, body: { csv: bulk } });
    assert.equal(preview.errors.length, 0);
    assert.equal(preview.rows.length, lines.length * 10);
    assert.equal((await ledger()).spending, converted.spending);
    await api('POST', path + '/imports', { ...friend, body: { csv: bulk + '\ninvalid,row', confirmed: true }, status: 400 });
    assert.equal((await ledger()).spending, converted.spending);
    const imported = await api('POST', path + '/imports', { ...friend, body: { csv: bulk, confirmed: true }, status: 201 });
    assert.equal(imported.data.added, lines.length * 10);
    const after = await ledger(third, '?expensePage=2');
    assert.equal(after.pages.expenses.count, converted.expenses.length + imported.data.added);
    assert.equal(after.expenses.length, 20);
    assert.equal(after.spending, converted.spending * 11);
    assert.equal(Object.values(after.balances).reduce((total: number, amount) => total + Number(amount), 0), 0);

    const database = await site.getDatabase();
    const expenseCount = () => database.prepare('SELECT COUNT(*) AS count FROM expenses WHERE group_id = ? AND deleted_at IS NULL')
      .bind(group.id).first();
    const auditCount = () => database.prepare('SELECT COUNT(*) AS count FROM expense_history').first();
    assert.equal((await expenseCount()).count, after.pages.expenses.count);

    // A fault in the second expense aborts the real D1 batch after its first INSERT.
    await database.prepare(`CREATE TRIGGER proof_abort_expense BEFORE INSERT ON expenses
      WHEN NEW.title = 'Rollback sentinel' BEGIN SELECT RAISE(ABORT, 'proof expense write failed'); END;`).run();
    const historyBefore = await auditCount();
    const line = lines.find(row => row.includes(',Monthly,'));
    assert.ok(line);
    const rollback = { csv: [heading, line, line.replace(',Monthly,', ',Rollback sentinel,')].join('\n'), confirmed: true };
    const rollbackKey = crypto.randomUUID();
    await api('POST', path + '/imports', { ...friend, body: rollback, key: rollbackKey, status: 500 });
    assert.equal((await expenseCount()).count, after.pages.expenses.count);
    assert.deepEqual(await auditCount(), historyBefore);
    assert.equal(await database.prepare('SELECT request_key FROM write_requests WHERE request_key = ?').bind(rollbackKey).first(), null);

    await database.prepare('DROP TRIGGER proof_abort_expense').run();
    const retried = await api('POST', path + '/imports', { ...friend, body: rollback, key: rollbackKey, status: 201 });
    assert.equal(retried.data.added, 2);
    assert.equal((await expenseCount()).count, after.pages.expenses.count + 2);
    assert.equal((await auditCount()).count, historyBefore.count + 2);
    const restoredBalances = (await ledger()).balances;

    // A metadata write failure never leaves an accessible R2 artifact behind.
    const bucket = await site.getBucket();
    const files = (await bucket.list()).objects.length;
    await database.prepare(`CREATE TRIGGER proof_abort_receipt BEFORE INSERT ON receipts
      BEGIN SELECT RAISE(ABORT, 'proof receipt metadata write failed'); END;`).run();
    const receipt = await readFile('tests/fixtures/market-receipt.png');
    await api('POST', path + '/receipts', {
      ...owner, body: { mime: 'image/png', image: receipt.toString('base64') }, status: 500
    });
    assert.equal((await bucket.list()).objects.length, files);
    await database.prepare('DROP TRIGGER proof_abort_receipt').run();
    await api('DELETE', path + '/members/' + friend.id, owner);
    await api('GET', path, { ...friend, status: 403 });
    await api('POST', '/join', { ...friend, body: invite, status: 404 });
    const newInvite = (await api('POST', path + '/invites', { ...owner, body: {}, status: 201 })).data;
    await api('POST', '/join', { ...friend, body: newInvite });
    await site.restart();
    assert.deepEqual((await ledger(friend, '?expensePage=2')).balances, restoredBalances);
  } finally {
    await site.close();
    await rm(directory, { recursive: true });
  }
});
