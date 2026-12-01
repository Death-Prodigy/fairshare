import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { localApp } from './support/local-app.mjs';
import { sharing } from './support/sharing.mjs';

test('integration:fairshare-sharing-auth requires proxy trust and preserves local sign-in', { timeout: 45_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'fairshare-sharing-auth-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'cloudflared'), '#!/bin/sh\necho "connector called"\nexit 1\n', { mode: 0o755 });
  const app = await localApp(directory);
  const trustedApp = await localApp(directory, { env: { FAIRSHARE_TRUST_LOCAL_PROXY: '1' } });
  try {
    await app.start();
    const launch = async url => {
      const share = await sharing(directory, url);
      const child = share([], { PATH: directory + ':' + process.env.PATH });
      let output = '';
      for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
      await once(child, 'close');
      return output;
    };
    const untrusted = await launch(app.url);
    assert.match(untrusted, /FAIRSHARE_TRUST_LOCAL_PROXY=1/);
    assert.doesNotMatch(untrusted, /connector called/);
    await app.stop();
    await trustedApp.start();
    assert.match(await launch(trustedApp.url), /connector called/);

    const account = { name: 'Local user', email: 'local@example.test', password: 'fairshare sharing proof', upiId: 'member@fictional', phone: '+12025550101' };
    const post = (path, body, headers = {}) => fetch(trustedApp.url + '/api/' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body)
    });
    assert.equal((await post('register', account)).status, 201);
    const local = await post('login', { email: account.email, password: account.password }, { Origin: trustedApp.url });
    assert.equal(local.status, 200);
    assert.doesNotMatch(local.headers.get('set-cookie')!, /\bSecure\b/);
    const headers = { 'X-Forwarded-Proto': 'https', Origin: trustedApp.url.replace('http:', 'https:') };
    const signup = await post('register', { ...account, email: 'friend@example.test' }, headers);
    const login = await post('login', { email: 'friend@example.test', password: account.password }, headers);
    assert.equal(signup.status, 201);
    assert.equal(login.status, 200);
    for (const response of [signup, login]) {
      const cookie = response.headers.get('set-cookie')!;
      assert.match(cookie, /; HttpOnly\b/);
      assert.match(cookie, /; Secure\b/);
      assert.match(cookie, /; SameSite=Lax\b/);
    }
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    assert.equal((await post('logout', {}, { ...headers, Cookie: cookie })).status, 200);
    assert.equal((await fetch(trustedApp.url + '/api/me', { headers: { Cookie: cookie } })).status, 401);
  } finally {
    await trustedApp.stop();
    await app.stop();
  }
});
