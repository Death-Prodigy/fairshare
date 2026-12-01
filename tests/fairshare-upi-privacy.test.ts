import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { localApp } from './support/local-app.mjs';

test('integration:fairshare-phone-payment preserves private payment details across restore', t =>
  t.test('integration:fairshare-signup-upi', signupUpiPrivacy));

async function signupUpiPrivacy(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'fairshare-upi-privacy-'));
  const app = await localApp(directory);
  const restored = await localApp(join(directory, 'restore-target'));
  const legacy = await localApp(join(directory, 'legacy-target'));
  let base = app.url;
  try {
    await app.start();
    async function api(cookie, path, status, method = 'GET', body?) {
      const response = await fetch(base + '/api' + path, {
        method, headers: { cookie, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      const text = await response.text();
      assert.equal(response.status, status, text);
      return { text, data: response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : null,
        cookie: response.headers.get('set-cookie')?.split(';')[0] };
    }
    const credentials = (name: string) => ({
      name, email: name.toLowerCase() + '@test.invalid', password: 'fairshare test password'
    });
    const vpa = 'receiver@fictional';
    const register = (name: string, phone?: string, upiId = name.toLowerCase() + '@fictional') =>
      api('', '/register', 201, 'POST', { ...credentials(name), phone, upiId });
    for (const upiId of [undefined, null, '', 'name@@provider', 'name@provider\n', 'name@provider?am=1', 'x'.repeat(99) + '@a']) {
      const failed = await api('', '/register', 400, 'POST', { ...credentials('Owner'), phone: '+12025550101', upiId });
      assert.equal(failed.cookie, undefined);
      await api('', '/login', 401, 'POST', credentials('Owner'));
    }
    for (const phone of ['202abc0101', '+1 202 555 0101\n', '+123456789123456789', '+9992025550101']) {
      const failed = await api('', '/register', 400, 'POST', { ...credentials('Owner'), phone, upiId: vpa });
      assert.equal(failed.cookie, undefined);
      await api('', '/login', 401, 'POST', credentials('Owner'));
    }
    const owner = await register('Owner', '+1 (202) 555-0101', vpa);
    assert.equal(owner.data.upiId, undefined);
    assert.equal((await api(owner.cookie, '/me/upi', 200)).data.upiId, vpa);
    for (const [name, phone] of [['Omitted', undefined], ['Empty', '']] as const) {
      const created = await register(name, phone);
      assert.deepEqual((await api(created.cookie, '/me/phone', 200)).data, { phone: null });
    }
    assert.equal(owner.data.phone, undefined);
    assert.deepEqual((await api(owner.cookie, '/me/phone', 200)).data, { phone: '+12025550101' });
    await api('', '/me/phone', 401);
    await api('', '/me/phone', 401, 'PUT', { phone: '+12025550103' });
    const payer = await register('Payer', '+1 (202) 555-0102');
    const { getExampleNumber } = await import('libphonenumber-js');
    const { default: mobileExamples } = await import('libphonenumber-js/examples.mobile.json');
    const indiaExample = getExampleNumber('IN', mobileExamples)!;
    const outsider = await register('Outsider', indiaExample.nationalNumber);
    assert.equal((await api(outsider.cookie, '/me/phone', 200)).data.phone, indiaExample.number);
    await api(payer.cookie, '/me/phone', 400, 'PUT', { phone: '+12025550103', id: owner.data.id });
    assert.equal((await api(payer.cookie, '/me/phone', 200)).data.phone, '+12025550102');
    await api(owner.cookie, '/me/phone', 200, 'PUT', { phone: '' });
    assert.deepEqual((await api(owner.cookie, '/me/phone', 200)).data, { phone: null });
    await api(owner.cookie, '/me/phone', 200, 'PUT', { phone: '+12025550101' });
    const group = '/groups/' + (await api(owner.cookie, '/groups', 201, 'POST', { name: 'Trip' })).data.id;
    const other = '/groups/' + (await api(outsider.cookie, '/groups', 201, 'POST', { name: 'Other' })).data.id;
    const invite = await api(owner.cookie, group + '/invites', 201, 'POST', {});
    await api(payer.cookie, '/join', 200, 'POST', { token: invite.data.token });
    const expense = await api(owner.cookie, group + '/expenses', 201, 'POST', {
      title: 'Tickets', date: '2026-11-30', total: 2000, mode: 'equal',
      payers: [{ user: owner.data.id, amount: 2000 }],
      participants: [{ user: payer.data.id, amount: 1 }]
    });
    const path = group + '/upi-instructions';
    const read = (cookie, recipient = owner.data.id, currency = 'INR', amount = 1105, method?: string) =>
      api(cookie, path, 200, 'POST', { to: recipient, currency, amount, method });
    await api(owner.cookie, '/me/upi', 200, 'PUT', { upiId: null });
    const { alternate: phoneAlternate, ...phoneOnly } = (await read(payer.cookie)).data;
    assert.deepEqual(phoneOnly, { name: 'Owner', phone: '+1 202 555 0101', amount: '11.05' });
    await api('', '/me/upi', 401);
    await api('', '/me/upi', 401, 'PUT', { upiId: vpa });
    await api(owner.cookie, '/me/upi', 400, 'PUT', { upiId: 'me@bank&am=1' });
    await api(owner.cookie, '/me/upi', 200, 'PUT', { upiId: vpa });
    await api(payer.cookie, '/me/upi', 400, 'PUT', { upiId: 'alter@fictional', id: owner.data.id });
    assert.equal((await api(payer.cookie, '/me/upi', 200)).data.upiId, 'payer@fictional');
    assert.equal((await api(owner.cookie, '/me/upi', 200)).data.upiId, vpa);
    await api(owner.cookie, '/me/phone', 200, 'PUT', { phone: '+1 202 555 0103' });
    assert.equal((await api(owner.cookie, '/me/phone', 200)).data.phone, '+12025550103');
    const instructions = { to: owner.data.id, currency: 'INR', amount: 1105 };
    await t.test('integration:fairshare-phone-first returns only the selected saved details to active group members', async () => {
      const byPhone = { name: 'Owner', phone: '+1 202 555 0103', amount: '11.05', alternate: 'upi-id' };
      assert.deepEqual((await read(payer.cookie)).data, byPhone);
      assert.deepEqual((await read(payer.cookie, owner.data.id, 'INR', 1105, 'phone')).data, byPhone);
      const received = (await read(payer.cookie, owner.data.id, 'INR', 1105, 'upi-id')).data;
      assert.equal(received.name, 'Owner');
      assert.equal(received.upiId, vpa);
      assert.equal(received.phone, undefined);
      assert.equal(received.amount, '11.05');
      assert.equal(received.alternate, 'phone');
      assert.equal(new URL(received.uri).searchParams.get('pa'), vpa);
      assert.equal(new URL(received.uri).searchParams.get('am'), '11.05');
      assert.match(received.qr, /^[01]+$/);
      await api(payer.cookie, path, 400, 'POST', { ...instructions, method: 'other' });
      await api(outsider.cookie, path, 403, 'POST', { ...instructions, method: 'upi-id' });
      assert.equal(phoneAlternate, null);
    });
    await api('', path, 401, 'POST', instructions);
    await api(outsider.cookie, path, 403, 'POST', instructions);
    await api(outsider.cookie, other + '/upi-instructions', 400, 'POST', instructions);
    await api(owner.cookie, path, 400, 'POST', instructions);
    await api(payer.cookie, path, 400, 'POST', { ...instructions, currency: 'USD' });
    await api(payer.cookie, path, 400, 'POST', { ...instructions, amount: 0 });
    await api(payer.cookie, path, 400, 'POST', { ...instructions, upiId: 'override@fictional' });
    await api(owner.cookie, group + '/expenses/' + expense.data.id + '/comments', 201, 'POST', {
      text: 'Tickets are booked.', mentions: [payer.data.id]
    });
    for (const surface of ['/me', '/groups', group, group + '/report', group + '/expenses.csv', '/notifications']) {
      const { text } = await api(payer.cookie, surface, 200);
      assert.doesNotMatch(text, /receiver@fictional|\+12025550103|\+1202555010[12]|"phone"/i, surface);
    }
    assert.match((await api(payer.cookie, '/notifications', 200)).text, /Tickets/);
    const publicInvite = await fetch(base + '/invite/' + invite.data.token);
    assert.equal(publicInvite.status, 200);
    assert.doesNotMatch(await publicInvite.text(), /receiver@fictional|\+12025550103|\+1202555010[12]/);
    assert.doesNotMatch((await api(owner.cookie, '/me', 200)).text, /receiver@fictional|\+12025550103|"phone"/);
    await api(payer.cookie, '/me/upi', 200, 'PUT', { upiId: 'payer@fictional' });
    assert.equal((await read(owner.cookie, payer.data.id, 'INR', 1105, 'upi-id')).data.upiId, 'payer@fictional');
    await api(payer.cookie, '/me/upi', 200, 'PUT', { upiId: null });
    assert.equal((await read(owner.cookie, payer.data.id)).data.phone, '+1 202 555 0102');
    await api(owner.cookie, group + '/members/' + payer.data.id, 200, 'DELETE');
    await api(owner.cookie, path, 400, 'POST', { ...instructions, to: payer.data.id });
    await api(payer.cookie, path, 403, 'POST', instructions);
    const replacement = await api(owner.cookie, group + '/invites', 201, 'POST', {});
    await api(payer.cookie, '/join', 200, 'POST', { token: replacement.data.token });

    await api(owner.cookie, '/me/upi', 200, 'PUT', { upiId: 'updated@fictional' });
    await app.stop();
    const archive = join(directory, 'backup.json');
    const runArchive = (action, dataDirectory) => promisify(execFile)(process.execPath, ['dist/local.js', action, archive], {
      env: { ...process.env, FAIRSHARE_DATA_DIR: dataDirectory, FAIRSHARE_DB_PORT: '0' }
    });
    await runArchive('backup', join(directory, 'data'));
    assert.equal((await stat(archive)).mode & 0o777, 0o600);
    await runArchive('restore', join(directory, 'restore-target', 'data'));
    await restored.start();
    base = restored.url;
    const login = (name: string) => api('', '/login', 200, 'POST', {
      email: name + '@test.invalid', password: 'fairshare test password'
    });
    const restoredOmitted = await login('omitted');
    assert.deepEqual((await api(restoredOmitted.cookie, '/me/upi', 200)).data, { upiId: 'omitted@fictional' });
    assert.deepEqual((await api(restoredOmitted.cookie, '/me/phone', 200)).data, { phone: null });
    const restoredOwner = await login('owner');
    const restoredPayer = await login('payer');
    assert.equal((await read(restoredPayer.cookie, owner.data.id, 'INR', 1105, 'upi-id')).data.upiId, 'updated@fictional');
    await api(restoredOwner.cookie, '/me/upi', 200, 'PUT', { upiId: null });
    assert.deepEqual((await read(restoredPayer.cookie)).data,
      { name: 'Owner', phone: '+1 202 555 0103', amount: '11.05', alternate: null });
    assert.deepEqual((await api(restoredPayer.cookie, group, 200)).data.repayments, []);

    // Reproduce the previous archive schema from the real account and ledger writes above.
    const snapshot = JSON.parse(await readFile(archive, 'utf8'));
    assert.equal(snapshot.migrations.pop().name, '009-account-phone.sql');
    for (const account of snapshot.records.accounts) delete account.phone;
    await writeFile(archive, JSON.stringify(snapshot));
    await runArchive('restore', join(directory, 'legacy-target', 'data'));
    await legacy.start();
    base = legacy.url;
    const legacyOwner = await login('owner');
    const legacyPayer = await login('payer');
    assert.deepEqual((await api(legacyOwner.cookie, '/me/phone', 200)).data, { phone: null });
    await t.test('integration:fairshare-phone-first handles restored accounts with only an ID or neither detail', async () => {
      const legacyPayment = (await read(legacyPayer.cookie)).data;
      assert.equal(legacyPayment.upiId, 'updated@fictional');
      assert.equal(legacyPayment.alternate, null);
      assert.equal((await read(legacyPayer.cookie, owner.data.id, 'INR', 1105, 'phone')).data, null);
      assert.equal((await api(legacyPayer.cookie, group, 200)).data.expenses[0].title, 'Tickets');
      await api(legacyOwner.cookie, '/me/upi', 200, 'PUT', { upiId: null });
      assert.equal((await read(legacyPayer.cookie)).data, null);
    });
    assert.deepEqual((await api(legacyPayer.cookie, '/me/upi', 200)).data, { upiId: null });
    await api(legacyPayer.cookie, '/me/upi', 200, 'PUT', { upiId: 'payer@fictional' });
    assert.equal((await read(legacyOwner.cookie, payer.data.id)).data.upiId, 'payer@fictional');
    await api(legacyOwner.cookie, '/me/phone', 200, 'PUT', { phone: '+12025550101' });
    assert.deepEqual((await read(legacyPayer.cookie)).data,
      { name: 'Owner', phone: '+1 202 555 0101', amount: '11.05', alternate: null });
  } finally {
    await app.stop();
    await restored.stop();
    await legacy.stop();
    await rm(directory, { recursive: true, force: true });
  }
}
