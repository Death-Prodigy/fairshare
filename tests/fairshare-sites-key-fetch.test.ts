import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { cookies, identity, sitesRuntime } from './support/sites-runtime.mjs';

test('unit:e2e-fairshare-sites-parity-pinned sign-in reaches Finish your profile when Google\'s key fetch fails once', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'fairshare-key-fetch-'));
  t.after(() => rm(directory, { recursive: true }));
  const site = await sitesRuntime(directory, { certFailures: 1 });
  t.after(() => site.close());

  const { callback, flow } = await site.begin(identity('Avery'));
  const response = await site.dispatch(callback, { headers: { cookie: flow } });
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), '/');
  assert.ok(cookies(response.headers, '__Secure-fairshare-profile'));
});
