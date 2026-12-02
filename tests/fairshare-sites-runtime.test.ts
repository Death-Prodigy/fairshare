import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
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

  async function rejected(response, location = '/?sign-in=failed') {
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('location'), location);
    assert.equal(response.headers.getSetCookie().some(cookie => cookie.startsWith('fairshare_session=')), false);
  }

  for (const bad of [
    { issuer: 'https://other.example' }, { aud: 'different-client' }, { expired: true }, { wrongSignature: true },
    { claims: { nonce: 'different-nonce' } }, { claims: { email_verified: false } }
  ]) {
    const { callback, flow } = await site.begin({ ...identity('Rejected Member'), ...bad });
    await rejected(await site.dispatch(callback, { headers: { cookie: flow } }));
    await rejected(await site.dispatch(callback, { headers: { cookie: flow } }));
  }

  const owner = identity('Trip Owner');
  const cancel = await site.begin(owner, '/invite/receipt-trip?source=share');
  cancel.callback.searchParams.delete('code');
  cancel.callback.searchParams.set('error', 'access_denied');
  await rejected(await site.dispatch(cancel.callback));
  const canceled = await site.dispatch(cancel.callback, { headers: { cookie: cancel.flow } });
  assert.equal(canceled.status, 303);
  assert.equal(canceled.headers.get('location'), '/invite/receipt-trip?source=share&sign-in=canceled');
  await rejected(await site.dispatch(cancel.callback, { headers: { cookie: cancel.flow } }));
  const invite = '/invite/receipt-trip?source=share';
  const failed = await site.begin({ ...owner, wrongSignature: true }, invite);
  await rejected(await site.dispatch(failed.callback, { headers: { cookie: failed.flow } }), invite + '&sign-in=failed');
  const expired = await site.begin(owner, invite);
  const database = await site.getDatabase();
  await database.prepare("UPDATE oauth_flows SET expires_at = '2000-01-01T00:00:00.000Z' WHERE return_path = ?")
    .bind(invite).run();
  await rejected(await site.dispatch(expired.callback, { headers: { cookie: expired.flow } }));
  for (const error of [undefined, 'temporarily_unavailable', 'access_denied']) {
    const malicious = await site.begin({ ...owner, wrongSignature: true }, '/invite/..//external.example');
    if (error) {
      malicious.callback.searchParams.delete('code');
      malicious.callback.searchParams.set('error', error);
    }
    await rejected(await site.dispatch(malicious.callback, { headers: { cookie: malicious.flow } }),
      '/?sign-in=' + (error === 'access_denied' ? 'canceled' : 'failed'));
  }
  const { callback, flow } = await site.begin(owner, '//external.example');
  await rejected(await site.dispatch(callback));
  const state = new URL(callback);
  state.searchParams.set('state', 'wrong');
  await rejected(await site.dispatch(state, { headers: { cookie: flow } }));
  const auth = await site.dispatch(callback, { headers: { cookie: flow } });
  assert.equal(auth.status, 303, await auth.text());
  assert.equal(auth.headers.get('location'), '/');
  await rejected(await site.dispatch(callback, { headers: { cookie: flow } }));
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
  const site = await sitesRuntime(directory, {
    async beforeBatch(statements) {
      if (statements.some(sql => sql.startsWith('INSERT INTO accounts'))) {
        await site.begin(identity('Other visitor'));
      }
    }
  });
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
    const blank = await readFile('tests/fixtures/blank-receipt.png');
    const [scanned, unreadable] = await Promise.all([receipt, blank].map(image =>
      api('POST', path + '/receipts', {
        ...owner, body: { mime: 'image/png', image: image.toString('base64') }, status: 201
      })));
    assert.notEqual(scanned.data.id, unreadable.data.id);
    for (const [upload, bytes] of [[scanned, receipt], [unreadable, blank]] as const) {
      assert.deepEqual((await api('GET', path + '/receipts/' + upload.data.id, owner)).data, bytes);
    }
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

test('integration:fairshare-sites-runtime denies an in-flight repayment after its creator is removed', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'fairshare-repayment-race-'));
  const reachedBatch = Promise.withResolvers<void>();
  const resumeBatch = Promise.withResolvers<void>();
  let batches = 0;
  const site = await sitesRuntime(directory, { async beforeBatch(queries: string[]) {
    if (!queries.some(sql => sql?.startsWith('INSERT INTO repayments'))) return;
    if (++batches !== 1) return;
    reachedBatch.resolve();
    await resumeBatch.promise;
  } });

  try {
    const { api, register } = site;
    const [owner, member] = await Promise.all([register(identity('Owner')), register(identity('Member'))]);
    const { data: group } = await api('POST', '/groups', { ...owner, body: { name: 'Repayment race' }, status: 201 });
    const path = '/groups/' + group.id;
    const { data: invite } = await api('POST', path + '/invites', { ...owner, body: {}, status: 201 });
    await api('POST', '/join', { ...member, body: invite });
    await api('POST', path + '/expenses', { ...owner, status: 201, body: {
      title: 'Shared lunch', date: '2024-03-01', total: 600, mode: 'equal',
      payers: [{ user: owner.id, amount: 600 }],
      participants: [owner, member].map(person => ({ user: person.id, amount: 0 }))
    } });
    const { data: before } = await api('GET', path, owner);
    assert.equal(before.balances[member.id], -300);
    const key = randomUUID();
    const body = { from: member.id, to: owner.id, amount: 100, date: '2024-03-02' };
    const repayment = api('POST', path + '/repayments', { ...member, key, body, status: 403 });

    try {
      await Promise.race([reachedBatch.promise, repayment]);
      await api('DELETE', path + '/members/' + member.id, owner);
    } finally {
      resumeBatch.resolve();
      await repayment;
    }

    assert.equal(batches, 1, 'the retry did not stage a repayment after removal');
    const { data: after } = await api('GET', path, owner);
    assert.deepEqual(after.repayments, before.repayments);
    assert.deepEqual(after.balances, before.balances);
    const database = await site.getDatabase();
    assert.deepEqual((await database.prepare('SELECT request_key FROM write_requests WHERE request_key = ?').bind(key).all()).results, []);

    // An active member can still record a repayment for a departed participant.
    const { data: recorded } = await api('POST', path + '/repayments', { ...owner, body, status: 201 });
    assert.equal((await api('GET', path, owner)).data.balances[member.id], -200);
    await api('DELETE', path + '/repayments/' + recorded.id, owner);
    assert.deepEqual((await api('GET', path, owner)).data.balances, before.balances);
  } finally {
    await site.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('integration:fairshare-sites-runtime rejects revoked comment, recurring and delete writes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'fairshare-membership-races-'));
  let pause: { prefix: string; batches: number; reached: () => void; resume: Promise<void> } | undefined;
  const site = await sitesRuntime(directory, { async beforeBatch(queries: string[]) {
    const gate = pause;
    if (!gate || !queries.some(sql => sql?.startsWith(gate.prefix))) return;
    if (++gate.batches === 1) {
      gate.reached();
      await gate.resume;
    }
  } });

  try {
    const { api, register } = site;
    const [owner, member] = await Promise.all([register(identity('Owner')), register(identity('Member'))]);
    const expenseDraft = (payer: string) => ({
      title: 'Shared lunch', date: '2024-03-01', total: 600, mode: 'equal',
      payers: [{ user: payer, amount: 600 }],
      participants: [{ user: payer, amount: 0 }]
    });
    for (const scenario of [
      { name: 'comment', prefix: 'INSERT INTO comments' },
      { name: 'mention', prefix: 'INSERT INTO comments' },
      { name: 'recurring', prefix: 'UPDATE recurring_expenses SET next_occurrence' },
      { name: 'expense', prefix: 'UPDATE expenses SET deleted_at' },
      { name: 'repayment', prefix: 'UPDATE repayments SET deleted_at' }
    ]) {
      const { data: group } = await api('POST', '/groups', { ...owner, body: { name: scenario.name }, status: 201 });
      const path = '/groups/' + group.id;
      const { data: invite } = await api('POST', path + '/invites', { ...owner, body: {}, status: 201 });
      await api('POST', '/join', { ...member, body: invite });
      const creator = scenario.name === 'recurring' ? owner : member;
      const { data: expense } = await api('POST', path + '/expenses', { ...creator, status: 201,
        body: { ...expenseDraft(creator.id), ...(scenario.name === 'recurring' ? { repeat: 'weekly' } : {}) } });
      const { data: payment } = await api('POST', path + '/repayments', { ...member, status: 201,
        body: { from: member.id, to: owner.id, amount: 100, date: '2024-03-02' } });
      const expensePath = path + '/expenses/' + expense.id;
      const paymentPath = path + '/repayments/' + payment.id;
      const comment = { text: 'Please check this', mentions: [owner.id] };
      const through = { through: '2024-03-08' };
      const { data: before } = await api('GET', path, owner);
      const database = await site.getDatabase();
      const schedule = () => database.prepare('SELECT next_occurrence FROM recurring_expenses WHERE expense_id = ?')
        .bind(expense.id).all().then(result => result.results);
      const beforeSchedule = await schedule();
      const notifications = () => database.prepare('SELECT id FROM notifications ORDER BY id').all().then(result => result.results);
      const beforeNotifications = await notifications();
      const reached = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      pause = { prefix: scenario.prefix, batches: 0, reached: reached.resolve, resume: resume.promise };
      const pending = scenario.name === 'comment' ? api('POST', expensePath + '/comments', { ...member, body: comment, status: 403 })
        : scenario.name === 'mention' ? api('POST', expensePath + '/comments', {
          ...owner, body: { ...comment, mentions: [member.id] }, status: 400
        })
        : scenario.name === 'recurring' ? api('POST', path + '/recurring/run', { ...member, body: through, status: 403 })
        : api('DELETE', scenario.name === 'expense' ? expensePath : paymentPath, { ...member, status: 403 });
      try {
        await Promise.race([reached.promise, pending]);
        await api('DELETE', path + '/members/' + member.id, owner);
      } finally {
        resume.resolve();
        await pending;
      }
      assert.equal(pause.batches, 1, scenario.name + ' did not stage a write on retry');
      pause = undefined;
      const { data: after } = await api('GET', path, owner);
      assert.deepEqual(after.expenses, before.expenses, scenario.name);
      assert.deepEqual(after.repayments, before.repayments, scenario.name);
      assert.deepEqual(after.balances, before.balances, scenario.name);
      assert.deepEqual(await schedule(), beforeSchedule, scenario.name);
      assert.deepEqual(await notifications(), beforeNotifications, scenario.name);

      // Rejoining restores the same member's ability to perform the operation.
      const { data: freshInvite } = await api('POST', path + '/invites', { ...owner, body: {}, status: 201 });
      await api('POST', '/join', { ...member, body: freshInvite });
      if (scenario.name === 'comment' || scenario.name === 'mention') {
        const user = scenario.name === 'comment' ? member : owner;
        const recipient = scenario.name === 'comment' ? owner : member;
        const recorded = await api('POST', expensePath + '/comments', {
          ...user, body: { ...comment, mentions: [recipient.id] }, status: 201
        });
        assert.deepEqual(recorded.data.mentions, [recipient.id]);
        const inbox = (await api('GET', '/notifications', recipient)).data;
        assert.equal(inbox.filter(entry => entry.expenseId === expense.id).length, 1);
      } else if (scenario.name === 'recurring') {
        const run = await api('POST', path + '/recurring/run', { ...member, body: through });
        assert.equal(run.data.added, 1);
        assert.equal((await api('POST', path + '/recurring/run', { ...member, body: through })).data.added, 0);
      } else {
        await api('DELETE', scenario.name === 'expense' ? expensePath : paymentPath, member);
        const { data: changed } = await api('GET', path, owner);
        assert.equal(scenario.name === 'expense' ? changed.expenses.length : changed.repayments.length, 0);
      }
    }
  } finally {
    await site.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('integration:fairshare-sites-runtime withholds ledger snapshots after concurrent revocation', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'fairshare-read-races-'));
  let pause: { attempts: number; reached: () => void; resume: Promise<void> } | undefined;
  const site = await sitesRuntime(directory, { async beforeRead(sql: string) {
    const gate = pause;
    if (!gate || !sql.startsWith('SELECT a.id, a.name, m.role, m.active FROM memberships')) return;
    if (++gate.attempts === 1) {
      gate.reached();
      await gate.resume;
    }
  } });

  try {
    const { api, register } = site;
    const [owner, member] = await Promise.all([register(identity('Owner')), register(identity('Member'))]);
    for (const suffix of ['', '/report', '/expenses.csv']) {
      const { data: group } = await api('POST', '/groups', { ...owner, body: { name: 'Private ledger' }, status: 201 });
      const path = '/groups/' + group.id;
      const { data: invite } = await api('POST', path + '/invites', { ...owner, body: {}, status: 201 });
      await api('POST', '/join', { ...member, body: invite });
      const reached = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      pause = { attempts: 0, reached: reached.resolve, resume: resume.promise };
      const pending = api('GET', path + suffix, { ...member, status: 403 });
      const title = 'Expense added after access was revoked';
      try {
        await Promise.race([reached.promise, pending]);
        await api('DELETE', path + '/members/' + member.id, owner);
        await api('POST', path + '/expenses', { ...owner, status: 201, body: {
          title, date: '2024-03-01', total: 600, mode: 'equal',
          payers: [{ user: owner.id, amount: 600 }],
          participants: [{ user: owner.id, amount: 0 }]
        } });
      } finally {
        resume.resolve();
        const refused = await pending;
        assert.deepEqual(refused.data, { error: 'Join this group to view its expenses.' });
        assert.equal(refused.headers.get('content-disposition'), null);
      }
      assert.equal(pause.attempts, 1, suffix || 'ledger');
      pause = undefined;
      const available = await api('GET', path + suffix, owner);
      assert.match(JSON.stringify(available.data), /Expense added after access was revoked/);
    }
  } finally {
    await site.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('integration:fairshare-sites-runtime withholds history, receipt bytes, payment details and import preview after revocation', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'fairshare-private-read-races-'));
  let pause: { prefix: string; reached: () => void; resume: Promise<void> } | undefined;
  async function intercept(prefix: string) {
    const gate = pause;
    if (!gate || !prefix.startsWith(gate.prefix)) return;
    gate.reached();
    await gate.resume;
  }
  const site = await sitesRuntime(directory, {
    beforeRead: intercept,
    beforeReceiptRead: () => intercept('R2')
  });
  try {
    const { api, register } = site;
    const [owner, member] = await Promise.all([
      register(identity('Owner'), { name: 'Owner', upiId: 'owner@upi', phone: '+12025550101' }),
      register(identity('Member'))
    ]);
    for (const route of ['group history', 'expense history', 'creator receipt', 'attached receipt', 'payment', 'import preview']) {
      await t.test(route, async () => {
        const { data: group } = await api('POST', '/groups', { ...owner, status: 201, body: { name: route } });
        const path = '/groups/' + group.id;
        const { data: invite } = await api('POST', path + '/invites', { ...owner, body: {}, status: 201 });
        await api('POST', '/join', { ...member, body: invite });
        const bytes = await readFile('tests/fixtures/market-receipt.png');
        const receiptCreator = route === 'creator receipt' ? member : owner;
        const { data: receipt } = await api('POST', path + '/receipts', {
          ...receiptCreator, status: 201, body: { mime: 'image/png', image: bytes.toString('base64') }
        });
        const draft = {
          title: 'Before removal', date: '2024-03-01', total: 600, mode: 'equal',
          receiptId: route === 'creator receipt' ? null : receipt.id,
          payers: [{ user: receiptCreator.id, amount: 600 }],
          participants: [{ user: receiptCreator.id, amount: 0 }]
        };
        const { data: expense } = await api('POST', path + '/expenses', { ...receiptCreator, status: 201, body: draft });
        const expensePath = path + '/expenses/' + expense.id;
        const payment = route === 'payment';
        const history = route.endsWith('history');
        const preview = route === 'import preview';
        const endpoint = payment ? path + '/upi-instructions' : preview ? path + '/imports/preview'
          : route === 'group history' ? path + '/history' : history ? expensePath + '/history' : path + '/receipts/' + receipt.id;
        const body = payment ? { to: owner.id, amount: 100, currency: 'INR' }
          : preview ? { csv: (await api('GET', path + '/expenses.csv', owner)).data } : undefined;
        const method = payment || preview ? 'POST' : 'GET';
        await api(method, endpoint, { ...member, body });
        const reached = Promise.withResolvers<void>();
        const resume = Promise.withResolvers<void>();
        pause = { prefix: payment ? 'SELECT a.name, a.upi_id' : history ? 'SELECT h.revision'
          : preview ? 'SELECT m.account_id AS id, a.name, m.active' : 'R2',
          reached: reached.resolve, resume: resume.promise };
        const pending = api(method, endpoint, { ...member, body, status: 403 });
        try {
          await Promise.race([reached.promise, pending]);
          await api('DELETE', path + '/members/' + member.id, owner);
          if (history) await api('PATCH', expensePath, { ...owner, body: {
            ...draft, title: 'Private revision after removal', revision: expense.revision
          } });
        } finally {
          pause = undefined;
          resume.resolve();
          const denied = await pending;
          assert.deepEqual(denied.data, { error: 'Join this group to view its expenses.' });
        }
        if (history) {
          assert.match(JSON.stringify((await api('GET', endpoint, owner)).data), /Private revision after removal/);
        }
      });
    }
  } finally {
    await site.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('integration:fairshare-sites-runtime uses the new default currency when a financial write retries', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'fairshare-currency-retries-'));
  let pause: { prefix: string; attempts: number; reached: () => void; resume: Promise<void> } | undefined;
  const site = await sitesRuntime(directory, { async beforeBatch(queries: string[]) {
    const gate = pause;
    if (gate && queries.some(sql => sql?.startsWith(gate.prefix)) && ++gate.attempts === 1) {
      gate.reached();
      await gate.resume;
    }
  } });

  try {
    const { api, register } = site;
    const [owner, member] = await Promise.all([register(identity('Owner')), register(identity('Member'))]);
    for (const kind of ['expenses', 'repayments']) {
      await t.test(kind, async () => {
        const { data: group } = await api('POST', '/groups', { ...owner, status: 201, body: { name: kind } });
        const path = '/groups/' + group.id;
        const { data: invite } = await api('POST', path + '/invites', { ...owner, body: {}, status: 201 });
        await api('POST', '/join', { ...member, body: invite });
        const body = kind === 'expenses' ? {
          title: 'Shared lunch', date: '2024-03-01', total: 600, mode: 'equal',
          payers: [{ user: owner.id, amount: 600 }],
          participants: [owner, member].map(person => ({ user: person.id, amount: 0 }))
        } : { from: owner.id, to: member.id, amount: 100, date: '2024-03-02' };
        const reached = Promise.withResolvers<void>();
        const resume = Promise.withResolvers<void>();
        pause = { prefix: 'INSERT INTO ' + kind, attempts: 0, reached: reached.resolve, resume: resume.promise };
        const key = randomUUID();
        const pending = api('POST', path + '/' + kind, { ...owner, body, key, status: 201 });
        try {
          await Promise.race([reached.promise, pending]);
          await api('PATCH', path, { ...owner, body: { name: kind, currency: 'USD' } });
        } finally {
          resume.resolve();
        }
        const recorded = await pending;
        assert.equal(pause.attempts, 2);
        pause = undefined;
        assert.equal(recorded.data.currency, 'USD');
        const replay = await api('POST', path + '/' + kind, { ...owner, body, key, status: 201 });
        assert.deepEqual(replay.data, recorded.data);
        const { data: ledger } = await api('GET', path, member);
        assert.deepEqual(ledger[kind].map(entry => [entry.id, entry.currency]), [[recorded.data.id, 'USD']]);
      });
    }
  } finally {
    await site.close();
    await rm(directory, { recursive: true, force: true });
  }
});
