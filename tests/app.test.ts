import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import { Client } from 'pg';

const password = 'fairshare test password';
let directory, child, base, pgPort, databaseUrl;

async function freePort() {
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  return port;
}

async function start() {
  // Preserve the explicitly selected NSS fixture when reproducing anonymous trial users locally.
  const identity = process.env.FAIRSHARE_NSS_WRAPPER ? Object.fromEntries(
    ['FAIRSHARE_NSS_WRAPPER', 'LD_PRELOAD', 'NSS_WRAPPER_PASSWD', 'NSS_WRAPPER_GROUP']
      .map(name => [name, process.env[name]])
  ) : {};
  child = spawn(process.execPath, ['dist/local.js'], {
    env: { ...identity, PATH: process.env.PATH, TMPDIR: tmpdir(), LANG: 'C.UTF-8', PORT: '0', FAIRSHARE_DB_PORT: String(pgPort), FAIRSHARE_DATA_DIR: directory },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stderr.on('data', chunk => { output += chunk; });
  const lines = createInterface({ input: child.stdout });
  const deadline = setTimeout(() => lines.close(), 15_000);
  try {
    for await (const line of lines) {
      const listening = /^Fairshare listening on (http:\/\/127\.0\.0\.1:[1-9]\d*)$/.exec(line);
      if (!listening) continue;
      base = listening[1];
      const response = await fetch(base + '/healthz', { signal: AbortSignal.timeout(3000) });
      assert.equal(response.status, 200);
      return;
    }
    throw Error('Fairshare did not become healthy: ' + output);
  } finally {
    clearTimeout(deadline);
    lines.close();
    child.stdout.resume();
  }
}

async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill();
  await exited;
}

before(async () => {
  await access('dist/local.js').catch(() => promisify(execFile)('npm', ['run', 'build']));
  directory = await mkdtemp(join(tmpdir(), 'fairshare-'));
  pgPort = await freePort();
  await start();
  databaseUrl = (await readFile(join(directory, 'database-url'), 'utf8')).trim();
});

after(async () => {
  await stop();
  if (directory) await rm(directory, { recursive: true });
});

async function queryDatabase(text, values) {
  // Close the verification connection before a later test stops PostgreSQL.
  const client = new Client({ connectionString: databaseUrl });
  try {
    await client.connect();
    return await client.query(text, values);
  } finally {
    await client.end();
  }
}

async function api(method, path, body, cookie, status = 200, requestKey) {
  const headers = requestKey ? { 'Idempotency-Key': requestKey } : {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  const response = await fetch(base + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body)
  });
  const data = await response.json();
  assert.equal(response.status, status, JSON.stringify(data));
  const setCookie = response.headers.get('set-cookie');
  return { data, cookie: setCookie?.split(';')[0], setCookie };
}

async function register(name) {
  const email = name.toLowerCase().replaceAll(' ', '.') + '@test.invalid';
  const result = await api('POST', '/api/register', { name, email, password, upiId: 'member@fictional', phone: '+12025550101' }, undefined, 201);
  return { ...result, email, id: result.data.id };
}

async function group(owner, name) {
  const { data } = await api('POST', '/api/groups', { name }, owner.cookie, 201);
  return '/api/groups/' + data.id;
}

async function joinGroup(path, owner, member) {
  const { data } = await api('POST', path + '/invites', {}, owner.cookie, 201);
  await api('POST', '/api/join', { token: data.token }, member.cookie);
}

const expense = (payer, participant) => ({
  title: 'Train', date: '2026-11-30', total: 10000, mode: 'equal',
  payers: [{ user: payer.id, amount: 10000 }], participants: [{ user: participant.id, amount: 1 }]
});

test('fairshare-debt-module preserves each member balance from the app ledger', async () => {
  const owner = await register('Debt Module Owner');
  const friend = await register('Debt Module Friend');
  const guest = await register('Debt Module Guest');
  const path = await group(owner, 'Uneven debt');
  await joinGroup(path, owner, friend);
  await joinGroup(path, owner, guest);

  await api('POST', path + '/expenses', {
    ...expense(owner, friend), total: 1001, mode: 'exact',
    payers: [{ user: owner.id, amount: 1001 }],
    participants: [{ user: friend.id, amount: 667 }, { user: guest.id, amount: 334 }]
  }, owner.cookie, 201);
  await api('POST', path + '/expenses', {
    ...expense(friend, guest), total: 113, payers: [{ user: friend.id, amount: 113 }]
  }, friend.cookie, 201);

  const balances = { [owner.id]: 1001, [friend.id]: -554, [guest.id]: -447 };
  const suggestions = [
    { from: friend.id, to: owner.id, amount: 554 },
    { from: guest.id, to: owner.id, amount: 447 }
  ];
  async function assertLedger(cookie, expectedBalances, expectedSuggestions) {
    const { data } = await api('GET', path, undefined, cookie);
    assert.deepEqual(data.balances, expectedBalances);
    assert.deepEqual(data.suggestions, expectedSuggestions);
    assert.equal(data.spending, 1114);
    return data;
  }
  const initial = await assertLedger(guest.cookie, balances, suggestions);
  const payment = { from: friend.id, to: owner.id, amount: 43, date: '2026-11-30' };
  await api('POST', path + '/repayments', { ...payment, to: friend.id }, friend.cookie, 400);
  await assertLedger(owner.cookie, balances, suggestions);
  const { data: repayment } = await api('POST', path + '/repayments', payment, friend.cookie, 201);
  await assertLedger(owner.cookie, { ...balances, [owner.id]: 958, [friend.id]: -511 },
    [{ ...suggestions[0], amount: 511 }, suggestions[1]]);
  await api('DELETE', path + '/repayments/' + repayment.id, undefined, friend.cookie);
  await assertLedger(guest.cookie, balances, suggestions);

  const { simplifyDebt } = await import('../src/debt-simplification.ts');
  const simplified = simplifyDebt(new Map(Object.entries(initial.balances).reverse()));
  assert.deepEqual(simplified, initial.suggestions);
  for (const transfers of [simplified, initial.suggestions]) {
    const net = Object.fromEntries(initial.members.map(({ id }) => [id, 0]));
    for (const { from, to, amount } of transfers) {
      net[from] -= amount;
      net[to] += amount;
    }
    assert.deepEqual(net, initial.balances);
  }
});

test('integration:fairshare-persistence HTTP writes reach PostgreSQL and appear in the ledger', async () => {
  const owner = await register('Persistence Owner');
  const path = await group(owner, 'Persistence trip');
  const { data } = await api('POST', path + '/expenses', expense(owner, owner), owner.cookie, 201);
  assert.equal((await api('GET', path, undefined, owner.cookie)).data.spending, 10000);
  const row = (await queryDatabase('SELECT title, total, creator_id FROM expenses WHERE id = $1', [data.id])).rows[0];
  assert.deepEqual(row, { title: 'Train', total: 10000, creator_id: owner.id });
});

test('fairshare-account-routes checks membership, password storage and server sessions', async () => {
  await access(new URL('../src/account-routes.ts', import.meta.url));
  const draft = {
    name: 'Authorization Owner', email: 'AUTHORIZATION.OWNER@test.invalid', password, upiId: 'member@fictional', phone: 'invalid'
  };
  await api('POST', '/api/register', draft, undefined, 400);
  const owner = await register('Authorization Owner');
  await api('POST', '/api/register', { ...draft, phone: '+12025550101' }, undefined, 409);
  assert.match(owner.setCookie, /; Max-Age=604800(?:;|$)/i);
  assert.match(owner.setCookie, /; Path=\/(?:;|$)/i);
  assert.match(owner.setCookie, /; HttpOnly(?:;|$)/i);
  assert.match(owner.setCookie, /; SameSite=Lax(?:;|$)/i);
  assert.equal(owner.setCookie.split('; ').includes('Secure'), false);
  assert.deepEqual((await api('GET', '/api/me', undefined, owner.cookie)).data, owner.data);
  await api('PUT', '/api/me/phone', { phone: 'invalid' }, owner.cookie, 400);
  assert.deepEqual((await api('GET', '/api/me/phone', undefined, owner.cookie)).data, { phone: '+12025550101' });
  await api('PUT', '/api/me/phone', { phone: '+1 (202) 555-0102' }, owner.cookie);
  assert.deepEqual((await api('GET', '/api/me/phone', undefined, owner.cookie)).data, { phone: '+12025550102' });
  const friend = await register('Authorization Friend');
  const outsider = await register('Authorization Outsider');
  const path = await group(owner, 'Shared trip');
  await api('GET', path, undefined, outsider.cookie, 403);
  await api('POST', path + '/expenses', expense(outsider, outsider), outsider.cookie, 403);
  await api('GET', path, undefined, 'fairshare_session=forged', 401);
  await api('POST', '/api/login', { email: friend.email, password: 'wrong password' }, undefined, 401);
  const signin = await api('POST', '/api/login', { email: friend.email, password });
  await joinGroup(path, owner, friend);
  await api('POST', path + '/expenses', expense(owner, friend), owner.cookie, 201);
  assert.equal((await api('GET', path, undefined, signin.cookie)).data.expenses[0].title, 'Train');
  const hash = (await queryDatabase('SELECT password_hash FROM accounts WHERE id = $1', [friend.id])).rows[0].password_hash;
  assert.match(hash, /^scrypt\$/);
  assert.ok(!hash.includes(password));
  const logout = await api('POST', '/api/logout', {}, signin.cookie);
  assert.deepEqual(logout.data, { status: 'ok' });
  assert.equal(logout.cookie, 'fairshare_session=');
  await api('GET', '/api/me', undefined, signin.cookie, 401);
  await api('GET', path, undefined, signin.cookie, 401);
});

test('integration:fairshare-expense-permissions forbids edits and deletes by an admin and by a separate payer', async () => {
  const admin = await register('Expense Admin');
  const creator = await register('Expense Creator');
  const payer = await register('Expense Payer');
  const path = await group(admin, 'Permission trip');
  await joinGroup(path, admin, creator);
  await joinGroup(path, admin, payer);
  const draft = expense(payer, creator);
  await api('POST', path + '/expenses', { ...draft, total: 9999 }, creator.cookie, 400);
  assert.equal((await api('GET', path, undefined, admin.cookie)).data.expenses.length, 0);
  const { data } = await api('POST', path + '/expenses', draft, creator.cookie, 201);
  const entry = path + '/expenses/' + data.id;
  for (const other of [admin, payer]) {
    await api('PATCH', entry, { ...draft, title: 'Unauthorized' }, other.cookie, 403);
    await api('DELETE', entry, undefined, other.cookie, 403);
  }
  await api('PATCH', entry, { ...draft, revision: data.revision, title: 'Updated', total: 4000, payers: [{ user: payer.id, amount: 4000 }] }, creator.cookie);
  const updated = (await api('GET', path, undefined, admin.cookie)).data;
  assert.equal(updated.expenses[0].creatorId, creator.id);
  assert.equal(updated.expenses[0].title, 'Updated');
  assert.equal(updated.balances[creator.id], -4000);
  assert.equal(updated.balances[payer.id], 4000);
  assert.equal(updated.balances[admin.id], 0);
  await api('DELETE', entry, undefined, creator.cookie);
  const removed = (await api('GET', path, undefined, admin.cookie)).data;
  assert.equal(removed.expenses.length, 0);
  assert.equal(removed.balances[creator.id], 0);
});

test('integration:fairshare-permissions enforces creator and admin roles while preserving removed-member balances', async () => {
  const admin = await register('Roles Admin');
  const creator = await register('Roles Creator');
  const payer = await register('Roles Payer');
  const path = await group(admin, 'Permission trip');
  await joinGroup(path, admin, creator);
  await joinGroup(path, admin, payer);
  const draft = expense(payer, creator);
  await api('POST', path + '/expenses', { ...draft, total: 9999 }, creator.cookie, 400);
  assert.equal((await api('GET', path, undefined, admin.cookie)).data.expenses.length, 0);
  const { data } = await api('POST', path + '/expenses', draft, creator.cookie, 201);
  const entry = path + '/expenses/' + data.id;
  for (const other of [admin, payer]) {
    await api('PATCH', entry, { ...draft, title: 'Unauthorized' }, other.cookie, 403);
    await api('DELETE', entry, undefined, other.cookie, 403);
  }
  await api('PATCH', entry, { ...draft, revision: data.revision, title: 'Updated', total: 4000, payers: [{ user: payer.id, amount: 4000 }] }, creator.cookie);
  const updated = (await api('GET', path, undefined, admin.cookie)).data;
  assert.equal(updated.expenses[0].creatorId, creator.id);
  assert.equal(updated.expenses[0].title, 'Updated');
  assert.equal(updated.balances[creator.id], -4000);
  assert.equal(updated.balances[payer.id], 4000);
  assert.equal(updated.balances[admin.id], 0);
  await api('PATCH', path, { name: 'Renamed trip' }, payer.cookie, 403);
  await api('PATCH', path, { name: 'Renamed trip' }, admin.cookie);
  await api('DELETE', path + '/members/' + admin.id, undefined, admin.cookie, 409);
  await api('PATCH', path + '/members/' + creator.id, { role: 'admin' }, admin.cookie);
  await api('DELETE', path + '/members/' + payer.id, undefined, creator.cookie);
  await api('GET', path, undefined, payer.cookie, 403);
  const historical = (await api('GET', path, undefined, creator.cookie)).data;
  assert.equal(historical.name, 'Renamed trip');
  assert.deepEqual(historical.balances, updated.balances);
  await api('PATCH', entry, { ...draft, revision: updated.expenses[0].revision, title: 'Historical payer' }, creator.cookie);
  const { data: repayment } = await api('POST', path + '/repayments', {
    from: creator.id, to: payer.id, amount: 500, date: draft.date
  }, creator.cookie, 201);
  assert.equal((await api('GET', path, undefined, creator.cookie)).data.balances[payer.id], 9500);
  await api('DELETE', path + '/repayments/' + repayment.id, undefined, creator.cookie);
  await api('DELETE', entry, undefined, creator.cookie);
  const removed = (await api('GET', path, undefined, admin.cookie)).data;
  assert.equal(removed.expenses.length, 0);
  assert.equal(removed.balances[creator.id], 0);
});

test('integration:fairshare-membership-admin restricts invitations and removals to active admins', async () => {
  const owner = await register('Membership Owner');
  const member = await register('Membership Member');
  const target = await register('Membership Target');
  const guest = await register('Membership Guest');
  const path = await group(owner, 'Membership trip');
  const groupId = path.split('/').at(-1);
  await joinGroup(path, owner, member);
  await joinGroup(path, owner, target);
  await api('POST', path + '/expenses', expense(owner, target), owner.cookie, 201);

  const details = async (user) => (await api('GET', path, undefined, user.cookie)).data;
  const invites = async () => (await queryDatabase(
    'SELECT digest FROM invites WHERE group_id = $1 ORDER BY digest', [groupId]
  )).rows;
  const before = await details(member);
  assert.equal(before.role, 'member');
  const originalInvites = await invites();
  const targetPath = path + '/members/' + target.id;
  await api('POST', path + '/invites', {}, member.cookie, 403);
  await api('DELETE', targetPath, undefined, member.cookie, 403);
  assert.deepEqual(await invites(), originalInvites);
  assert.deepEqual((await details(target)).members, before.members);

  const ownerPath = path + '/members/' + owner.id;
  await api('DELETE', ownerPath, undefined, owner.cookie, 409);
  await api('PATCH', ownerPath, { role: 'member' }, owner.cookie, 409);
  assert.equal((await details(owner)).role, 'admin');
  await api('PATCH', path + '/members/' + member.id, { role: 'admin' }, owner.cookie);
  assert.equal((await details(member)).role, 'admin');
  const { data: { token } } = await api('POST', path + '/invites', {}, member.cookie, 201);
  assert.equal((await invites()).length, originalInvites.length + 1);
  await api('POST', '/api/join', { token }, guest.cookie);
  assert.equal((await details(guest)).role, 'member');

  await api('DELETE', targetPath, undefined, member.cookie);
  await api('GET', path, undefined, target.cookie, 403);
  await api('POST', '/api/join', { token }, target.cookie, 404);
  assert.deepEqual(await invites(), []);
  const after = await details(member);
  assert.equal(after.members.find(person => person.id === target.id).active, false);
  assert.deepEqual(after.expenses, before.expenses);
  assert.equal(after.balances[target.id], before.balances[target.id]);
});

test('integration:fairshare-restart restores real accounts, groups, sessions, ledger and receipts after a process restart', async () => {
  const owner = await register('Restart Owner');
  const member = await register('Restart Member');
  const path = await group(owner, 'Restart trip');
  await joinGroup(path, owner, member);
  const fixture = 'market-receipt.png';
  const receipt = await scan(path, owner, fixture);
  const { data: entry } = await api('POST', path + '/expenses', {
    ...expense(owner, owner), receiptId: receipt.id
  }, owner.cookie, 201);
  await stop();
  await start();
  const { data } = await api('GET', path, undefined, owner.cookie);
  assert.equal(data.spending, 10000);
  assert.equal(data.expenses[0].title, 'Train');
  await api('POST', '/api/login', { email: owner.email, password });

  const receiptPath = base + path + '/receipts/' + receipt.id;
  assert.equal((await fetch(receiptPath)).status, 401);
  const image = await fetch(receiptPath, { headers: { cookie: member.cookie } });
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), await readFile(new URL('./fixtures/' + fixture, import.meta.url)));
  assert.equal(data.expenses[0].id, entry.id);
  assert.equal(data.expenses[0].receiptId, receipt.id);
  await api('DELETE', path + '/expenses/' + entry.id, undefined, owner.cookie);
  assert.equal((await fetch(receiptPath, { headers: { cookie: member.cookie } })).status, 404);
});

test('integration:fairshare-itemization applies charges, discounts and refunds to real multi-payer expenses', async () => {
  const owner = await register('Item Owner');
  const friend = await register('Item Friend');
  const path = await group(owner, 'Item trip');
  await joinGroup(path, owner, friend);
  const draft = {
    ...expense(owner, friend), total: 106, mode: 'itemized',
    payers: [{ user: owner.id, amount: 100 }, { user: friend.id, amount: 6 }],
    participants: [],
    items: [{ title: 'Soup', amount: 30, users: [owner.id] }, { title: 'Rice', amount: 70, users: [friend.id] }],
    tax: 10, tip: 5, discount: 9
  };
  await api('POST', path + '/expenses', { ...draft, discount: 8 }, owner.cookie, 400);
  const { data: entry } = await api('POST', path + '/expenses', draft, owner.cookie, 201);
  assert.deepEqual(Object.fromEntries(entry.allocations.map(({ user, amount }) => [user, amount])), {
    [owner.id]: 32, [friend.id]: 74
  });
  assert.deepEqual(entry.items, draft.items);
  const refund = { ...draft, title: 'Refund', total: -106,
    payers: draft.payers.map(payer => ({ ...payer, amount: -payer.amount })) };
  await api('POST', path + '/expenses', refund, friend.cookie, 201);
  const { data: restored } = await api('GET', path, undefined, owner.cookie);
  assert.equal(restored.spending, 0);
  assert.deepEqual(restored.balances, { [owner.id]: 0, [friend.id]: 0 });
});

test('integration:fairshare-backup-restore restores an uneven expense and partial repayment into empty storage', async () => {
  const owner = await register('Backup Owner');
  const friend = await register('Backup Friend');
  const path = await group(owner, 'Backup trip');
  await joinGroup(path, owner, friend);
  const receipt = await scan(path, owner, 'market-receipt.png');
  await api('POST', path + '/expenses', {
    ...expense(owner, friend), mode: 'exact', receiptId: receipt.id,
    participants: [{ user: owner.id, amount: 3456 }, { user: friend.id, amount: 6544 }]
  }, owner.cookie, 201);
  await api('POST', path + '/repayments', {
    from: friend.id, to: owner.id, amount: 1500, date: '2026-11-30'
  }, friend.cookie, 201);
  const { data: source } = await api('GET', path, undefined, owner.cookie);
  assert.equal(source.balances[friend.id], -5044);
  const sourceDirectory = directory;
  const destination = await mkdtemp(join(tmpdir(), 'fairshare-restore-'));
  const archive = join(destination, 'backup.json');
  async function command(action, env = {}) {
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    return promisify(execFile)(process.execPath, ['dist/local.js', action, archive], { timeout: 3000, env: {
      ...process.env, FAIRSHARE_DATA_DIR: directory, FAIRSHARE_DB_PORT: String(pgPort), ...env
    } });
  }
  try {
    // Back up the running isolated PostgreSQL instead of booting and stopping another one.
    await command('backup', { FAIRSHARE_DATABASE_URL: databaseUrl });
    await stop();
    directory = join(destination, 'restored');
    await command('restore');
    await assert.rejects(command('restore'), /empty/i);
    await start();
    await api('GET', path, undefined, owner.cookie, 401);
    const restoredSession = await api('POST', '/api/login', { email: owner.email, password });
    const { data: restored } = await api('GET', path, undefined, restoredSession.cookie);
    const image = await fetch(base + path + '/receipts/' + receipt.id, { headers: { cookie: restoredSession.cookie } });
    assert.equal(image.status, 200);
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), await readFile(new URL('./fixtures/market-receipt.png', import.meta.url)));
    for (const field of ['expenses', 'repayments', 'balances', 'suggestions', 'spending']) {
      assert.deepEqual(restored[field], source[field]);
    }
  } finally {
    await stop();
    directory = sourceDirectory;
    await rm(destination, { recursive: true });
    await start();
  }
});

async function scan(path, user, filename, status = 201) {
  const image = await readFile(new URL('./fixtures/' + filename, import.meta.url));
  return (await api('POST', path + '/receipts', { mime: 'image/png', image: image.toString('base64') }, user.cookie, status)).data;
}

test('integration:fairshare-receipt-ocr extracts editable line items and accepts manual entry when text is unreadable', async () => {
  const owner = await register('Receipt Owner');
  const path = await group(owner, 'Receipt trip');
  const first = await scan(path, owner, 'market-receipt.png');
  assert.equal(first.fields.title.toUpperCase(), 'PINE STREET MARKET');
  assert.equal(first.fields.date, '2026-11-28');
  assert.equal(first.fields.total, 1250);
  assert.equal(first.fields.tax, 75);
  assert.deepEqual(first.fields.items.map(item => item.amount), [425, 750]);
  const second = await scan(path, owner, 'cafe-receipt.png');
  assert.equal(second.fields.total, 850);
  assert.equal(second.fields.items.length, 2);
  const blank = await scan(path, owner, 'blank-receipt.png');
  assert.equal(blank.fields, null);
  const item = { title: 'Corrected bread', amount: 426, users: [owner.id] };
  const saved = (await api('POST', path + '/expenses', {
    ...expense(owner, owner), total: 426, payers: [{ user: owner.id, amount: 426 }],
    mode: 'itemized', items: [item], receiptId: blank.id
  }, owner.cookie, 201)).data;
  assert.deepEqual(saved.items, [item]);
  assert.equal(saved.receiptId, blank.id);
});

test('integration:fairshare-access-control protects shared conversations, invitations and receipts', async () => {
  const owner = await register('Shared Owner');
  const friend = await register('Shared Friend');
  const third = await register('Shared Third');
  const outsider = await register('Shared Outsider');
  const path = await group(owner, 'Shared ledger');
  await joinGroup(path, owner, friend);
  await joinGroup(path, owner, third);
  const receipt = await scan(path, third, 'blank-receipt.png');
  const { data: entry } = await api('POST', path + '/expenses', {
    ...expense(third, friend), receiptId: receipt.id
  }, third.cookie, 201);
  const comments = path + '/expenses/' + entry.id + '/comments';
  await api('POST', comments, { text: 'Check this fare', mentions: [outsider.id] }, third.cookie, 400);
  await api('POST', comments, { text: 'Check this fare', mentions: [friend.id] }, third.cookie, 201);
  const inbox = (await api('GET', '/api/notifications', undefined, friend.cookie)).data;
  assert.equal(inbox[0].expenseId, entry.id);
  await api('PATCH', '/api/notifications/' + inbox[0].id, {}, friend.cookie);
  assert.ok((await api('GET', '/api/notifications', undefined, friend.cookie)).data[0].read);
  for (const user of [owner, friend, third]) {
    const details = (await api('GET', path, undefined, user.cookie)).data;
    assert.equal(details.expenses[0].comments[0].text, 'Check this fare');
    const image = await fetch(base + path + '/receipts/' + receipt.id, { headers: { cookie: user.cookie } });
    assert.equal(image.status, 200);
    assert.equal(image.headers.get('content-type'), 'image/png');
    const { readFile } = await import('node:fs/promises');
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), await readFile(new URL('./fixtures/blank-receipt.png', import.meta.url)));
  }
  await api('GET', path, undefined, outsider.cookie, 403);
  await api('GET', path + '/receipts/' + receipt.id, undefined, outsider.cookie, 403);
  await api('POST', path + '/invites', {}, outsider.cookie, 403);
  await api('POST', comments, { text: 'Denied', mentions: [] }, outsider.cookie, 403);
});

test('integration:fairshare-ledger-integrity deduplicates concurrent writes and preserves versioned changes and reversals', async () => {
  const { randomUUID } = await import('node:crypto');
  const owner = await register('Audit Owner');
  const friend = await register('Audit Friend');
  const path = await group(owner, 'Audit trip');
  await joinGroup(path, owner, friend);
  const original = expense(owner, friend);
  const key = randomUUID();
  const copies = await Promise.all(Array.from({ length: 8 }, () =>
    api('POST', path + '/expenses', original, owner.cookie, 201, key)));
  const [{ data: entry }] = copies;
  assert.ok(copies.every(copy => copy.data.id === entry.id));
  await api('POST', path + '/expenses', { ...original, title: 'Different' }, owner.cookie, 409, key);
  const entryPath = path + '/expenses/' + entry.id;
  const target = base + entryPath;
  const revisions = await Promise.all(['First edit', 'Second edit'].map(title => fetch(target, {
    method: 'PATCH', headers: { 'content-type': 'application/json', cookie: owner.cookie },
    body: JSON.stringify({ ...original, title, revision: entry.revision, total: 4000, payers: [{ user: owner.id, amount: 4000 }] })
  })));
  assert.deepEqual(revisions.map(response => response.status).sort(), [200, 409]);
  const successful = await revisions.find(response => response.ok).json();
  const refund = await api('POST', path + '/expenses', {
    ...original, title: 'Partial refund', total: -1000, payers: [{ user: owner.id, amount: -1000 }]
  }, owner.cookie, 201);
  const payment = { from: friend.id, to: owner.id, amount: 600, date: original.date };
  const paymentKey = randomUUID();
  const [first, second] = await Promise.all(Array.from({ length: 2 }, () =>
    api('POST', path + '/repayments', payment, friend.cookie, 201, paymentKey)));
  assert.equal(first.data.id, second.data.id);
  const { data: after } = await api('GET', path, undefined, friend.cookie);
  assert.equal(after.spending, 3000);
  assert.equal(after.expenses.length, 2);
  assert.equal(after.balances[friend.id], -2400);
  const { data: report } = await api('GET', path + '/report', undefined, friend.cookie);
  assert.equal(report.totalPaid, 3000);
  assert.equal(report.repaid, 600);
  assert.equal(report.outstanding, 2400);
  await api('DELETE', path + '/repayments/' + first.data.id, undefined, friend.cookie);
  await api('DELETE', entryPath, undefined, owner.cookie);
  await api('DELETE', path + '/expenses/' + refund.data.id, undefined, owner.cookie);
  const { data: zero } = await api('GET', path, undefined, friend.cookie);
  assert.equal(zero.spending, 0);
  assert.equal(zero.balances[friend.id], 0);
  const { data: history } = await api('GET', entryPath + '/history', undefined, friend.cookie);
  assert.deepEqual(history.map(event => [event.action, event.snapshot.title, event.snapshot.total]),
    [['create', 'Train', 10000], ['edit', successful.title, 4000], ['delete', successful.title, 4000]]);
  const { data: groupHistory } = await api('GET', path + '/history', undefined, friend.cookie);
  assert.equal(groupHistory.entries.length, 5);
  assert.ok(groupHistory.entries.some(event => event.action === 'delete' && event.snapshot.title === successful.title));
});

test('integration:fairshare-recurring catches up monthly entries once and keeps the original day after February', async () => {
  const owner = await register('Recurring Owner');
  const friend = await register('Recurring Friend');
  const path = await group(owner, 'Recurring trip');
  await joinGroup(path, owner, friend);
  const { data: original } = await api('POST', path + '/expenses', {
    ...expense(owner, friend), date: '2024-01-31', repeat: 'monthly'
  }, owner.cookie, 201);
  const request = { through: '2024-04-30' };
  await Promise.all(Array.from({ length: 5 }, () => api('POST', path + '/recurring/run', request, owner.cookie)));
  const { data: ran } = await api('GET', path, undefined, friend.cookie);
  assert.deepEqual(ran.expenses.map(entry => entry.date), ['2024-04-30', '2024-03-31', '2024-02-29', '2024-01-31']);
  assert.equal(ran.spending, 40000);
  await api('DELETE', path + '/expenses/' + original.id, undefined, owner.cookie);
  await api('POST', path + '/recurring/run', { through: '2024-07-31' }, owner.cookie);
  const { data: cancelled } = await api('GET', path, undefined, owner.cookie);
  assert.equal(cancelled.spending, 30000);
  assert.equal(cancelled.balances[friend.id], -30000);
  await api('POST', path + '/expenses', {
    ...expense(owner, friend), title: 'Weekly tickets', date: '2024-01-01', repeat: 'weekly'
  }, owner.cookie, 201);
  await api('DELETE', path + '/members/' + friend.id, undefined, owner.cookie);
  const { data: departed } = await api('POST', path + '/recurring/run', { through: '2024-02-01' }, owner.cookie);
  assert.equal(departed.added, 0);
  assert.equal((await api('GET', path, undefined, owner.cookie)).data.balances[friend.id], -40000);
});

test('conversion leaves currencies separate until confirmation and retains original expenses and repayments', async () => {
  const owner = await register('Currency Owner');
  const friend = await register('Currency Friend');
  const path = await group(owner, 'Currency trip');
  await joinGroup(path, owner, friend);
  await api('POST', path + '/expenses', expense(owner, friend), owner.cookie, 201);
  const { data: euro } = await api('POST', path + '/expenses', {
    ...expense(owner, friend), currency: 'EUR', title: 'Euro train'
  }, owner.cookie, 201);
  await api('POST', path + '/repayments', {
    from: friend.id, to: owner.id, amount: 1000, currency: 'EUR', date: '2026-11-30'
  }, friend.cookie, 201);
  const { data: separate } = await api('GET', path, undefined, owner.cookie);
  assert.equal(separate.ledgers.EUR.spending, 10000);
  assert.equal(separate.ledgers.EUR.balances[friend.id], -9000);
  assert.equal(separate.ledgers.INR.spending, 10000);
  await api('GET', path + '/rates?from=EUR&to=INR', undefined, owner.cookie, 503);
  const conversion = { from: 'EUR', to: 'INR', rate: '2.3456', source: 'Trip receipt', date: '2026-11-30' };
  await api('POST', path + '/conversions', { ...conversion, confirmed: false }, owner.cookie, 400);
  await api('POST', path + '/conversions', { ...conversion, confirmed: true }, friend.cookie, 403);
  await api('POST', path + '/conversions', { ...conversion, confirmed: true }, owner.cookie, 201);
  await api('POST', path + '/conversions', { ...conversion, confirmed: true }, owner.cookie, 409);
  const { data: merged } = await api('GET', path, undefined, friend.cookie);
  assert.equal(merged.ledgers.EUR, undefined);
  assert.equal(merged.ledgers.INR.spending, 33456);
  assert.equal(merged.ledgers.INR.balances[friend.id], -31110);
  const converted = merged.expenses.find(entry => entry.id === euro.id);
  assert.equal(converted.currency, 'EUR');
  assert.equal(converted.total, 10000);
  assert.equal(converted.accounting.total, 23456);
  assert.equal(converted.conversion.rate, '2.3456');
  assert.equal(converted.conversion.source, 'Trip receipt');
  assert.equal(converted.conversion.date, '2026-11-30');
});

test('integration:fairshare-reporting distinguishes shares and payments using filters, CSV preview and group defaults', async () => {
  const owner = await register('Report Owner');
  const friend = await register('Report Friend');
  const path = await group(owner, 'Report trip');
  await joinGroup(path, owner, friend);
  const draft = {
    ...expense(owner, friend), date: '2026-10-22', total: 1000, mode: 'exact', category: 'Meals',
    payers: [{ user: owner.id, amount: 900 }, { user: friend.id, amount: 100 }],
    participants: [{ user: owner.id, amount: 200 }, { user: friend.id, amount: 800 }]
  };
  const { data: meal } = await api('POST', path + '/expenses', { ...draft, title: 'Market, lunch' }, owner.cookie, 201);
  await api('POST', path + '/expenses', { ...draft, title: 'Rail', category: 'Transit', date: '2026-11-10' }, owner.cookie, 201);
  await api('POST', path + '/repayments', { from: friend.id, to: owner.id, amount: 300, date: '2026-10-24' }, friend.cookie, 201);
  const filters = '?category=Meals&from=2026-10-01&to=2026-10-31&q=market';
  const { data: report } = await api('GET', path + '/report' + filters, undefined, friend.cookie);
  assert.equal(report.totalPaid, 1000);
  assert.equal(report.totalShare, 1000);
  assert.equal(report.repaid, 300);
  assert.equal(report.people.find(row => row.id === friend.id).outstanding, -1100);
  assert.deepEqual(report.people.map(row => [row.paid, row.share, row.paidPercent, row.sharePercent]), [[100, 800, 10, 80], [900, 200, 90, 20]]);
  assert.deepEqual(report.months.map(row => [row.name, row.paid]), [['2026-10', 1000]]);
  const { data: personal } = await api('GET', path + '/report' + filters + '&person=' + friend.id, undefined, owner.cookie);
  assert.equal(personal.totalPaid, 100);
  assert.equal(personal.totalShare, 800);
  const { data: empty } = await api('GET', path + '/report?q=no-match', undefined, owner.cookie);
  assert.ok(empty.people.every(row => row.paidPercent === 0 && row.sharePercent === 0));
  await api('PUT', path + '/default-split', { expenseId: meal.id }, friend.cookie, 403);
  await api('PUT', path + '/default-split', { expenseId: meal.id }, owner.cookie);
  const { data: before } = await api('GET', path, undefined, friend.cookie);
  assert.deepEqual(before.defaultSplit, { mode: 'exact', participants: draft.participants });
  const csvResponse = await fetch(base + path + '/expenses.csv' + filters, { headers: { cookie: owner.cookie } });
  assert.equal(csvResponse.status, 200);
  const csv = await csvResponse.text();
  assert.match(csv, /"Market, lunch"/);
  assert.doesNotMatch(csv, /Rail/);
  const { data: preview } = await api('POST', path + '/imports/preview', { csv }, friend.cookie);
  assert.equal(preview.rows[0].title, 'Market, lunch');
  assert.equal(preview.errors.length, 0);
  assert.equal((await api('GET', path, undefined, owner.cookie)).data.spending, before.spending);
  const { data: invalid } = await api('POST', path + '/imports/preview', { csv: csv.replace('10.00', 'not an amount') }, friend.cookie);
  assert.equal(invalid.errors.length, 1);
  await api('POST', path + '/imports', { csv, confirmed: false }, friend.cookie, 400);
  await api('POST', path + '/imports', { csv, confirmed: true }, friend.cookie, 201);
  assert.equal((await api('GET', path, undefined, owner.cookie)).data.spending, 3000);
  await api('POST', path + '/expenses', { ...draft, title: 'Zero report charge' }, owner.cookie, 201);
  await api('POST', path + '/expenses', { ...draft, title: 'Zero report refund', total: -1000,
    payers: [{ user: friend.id, amount: -1000 }],
    participants: [{ user: owner.id, amount: -1000 }] }, owner.cookie, 201);
  const { data: zero } = await api('GET', path + '/report?q=Zero+report', undefined, owner.cookie);
  assert.equal(zero.totalPaid, 0);
  assert.equal(zero.totalShare, 0);
  assert.ok(zero.people.some(row => row.paid !== 0 && row.share !== 0));
  assert.ok(zero.people.every(row => row.paidPercent === 0 && row.sharePercent === 0));
});

test('integration:fairshare-default-payer uses the authenticated creator and persists exact contributions', async () => {
  const creator = await register('Default Payer Creator');
  const friend = await register('Default Payer Friend');
  const path = await group(creator, 'Default payers');
  await joinGroup(path, creator, friend);
  const { payers: _, ...draft } = expense(friend, friend);
  const create = { ...draft, total: 10001, creatorId: friend.id };
  const at = path + '/expenses';
  const key = crypto.randomUUID();
  const { data: first } = await api('POST', at, create, creator.cookie, 201, key);
  assert.equal(first.creatorId, creator.id);
  assert.deepEqual(first.payers, [{ user: creator.id, amount: 10001 }]);
  assert.deepEqual((await api('POST', at, create, creator.cookie, 201, key)).data, first);

  for (const [total, payers, expected] of [
    [10001, [], [{ user: creator.id, amount: 10001 }]],
    [10001, [{ user: friend.id, amount: 4000 }], [{ user: friend.id, amount: 4000 }, { user: creator.id, amount: 6001 }]],
    [10001, [{ user: friend.id, amount: 4000 }, { user: creator.id, amount: 2000 }], [{ user: friend.id, amount: 4000 }, { user: creator.id, amount: 6001 }]],
    [10001, [{ user: friend.id, amount: 10001 }], [{ user: friend.id, amount: 10001 }]],
    [-10001, [{ user: friend.id, amount: -4000 }], [{ user: friend.id, amount: -4000 }, { user: creator.id, amount: -6001 }]]
  ] as const) {
    const { data } = await api('POST', at, { ...create, total, payers }, creator.cookie, 201);
    assert.deepEqual(data.payers, expected);
    assert.equal(data.allocations[0].amount, total);
  }
  const { data: rejected } = await api('POST', at, {
    ...create, payers: [{ user: friend.id, amount: 10002 }]
  }, creator.cookie, 400);
  assert.match(rejected.error, /exceed/);
  await api('POST', at, { ...create, total: -10001, payers: [{ user: friend.id, amount: 1 }] }, creator.cookie, 400);
  const entry = at + '/' + first.id;
  await api('PATCH', entry, { ...create, payers: [], revision: first.revision }, creator.cookie, 400);
  const { data: edited } = await api('PATCH', entry, {
    ...create, title: 'Corrected train', payers: first.payers, revision: first.revision
  }, creator.cookie);
  assert.deepEqual(edited.payers, first.payers);
  const { data: before } = await api('GET', path, undefined, friend.cookie);
  assert.equal(before.expenses.length, 6);
  assert.equal(before.spending, 40004);
  assert.equal(before.balances[creator.id], 26003);
  await api('DELETE', entry, undefined, creator.cookie);
  const { data: after } = await api('GET', path, undefined, friend.cookie);
  assert.equal(after.expenses.length, 5);
  assert.equal(after.spending, 30003);
  assert.equal(after.balances[creator.id], 16002);
});

test('integration:fairshare-mobile-report-totals separates signed allocations from repayments and currencies', async () => {
  const owner = await register('Totals Owner');
  const friend = await register('Totals Friend');
  const path = await group(owner, 'Totals trip');
  await joinGroup(path, owner, friend);
  const draft = { ...expense(owner, friend), date: '2026-10-22', mode: 'exact' };
  async function charge(title, total, share, currency = 'INR') {
    await api('POST', path + '/expenses', { ...draft, title, total, currency,
      payers: [{ user: owner.id, amount: total }],
      participants: [{ user: friend.id, amount: share }, { user: owner.id, amount: total - share }]
    }, owner.cookie, 201);
  }
  async function summary(query, expected) {
    const { data } = await api('GET', path + '/report?' + query, undefined, friend.cookie);
    assert.deepEqual(data.spending, expected);
  }
  await charge('Market', 1001, 801);
  await charge('Market refund', -201, -201);
  await charge('Dollar fare', 900, 300, 'USD');
  const expected = { group: 800, yours: 600, percent: 75 };
  await summary('', expected);
  await api('POST', path + '/repayments', { from: friend.id, to: owner.id, amount: 300, date: '2026-10-24' }, friend.cookie, 201);
  await summary('', expected);
  await summary('currency=USD', { group: 900, yours: 300, percent: 100 / 3 });
  await summary('from=2026-11-01', { group: 0, yours: 0, percent: null });
  await summary('q=refund', { group: -201, yours: -201, percent: 100 });
  await summary('person=' + owner.id, expected);
  await charge('Full refund', -800, -500);
  await summary('', { group: 0, yours: 100, percent: null });
});
