import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';

export async function servedWorker(target) {
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const check = async origin => {
    const response = await fetch(origin + '/healthz');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: 'ok', database: 'ok', commit: sha });
    return response.headers;
  };
  let origin = new URL(target).origin;
  if ((await check(origin)).get('x-fairshare-runtime') !== 'sites-worker') {
    // The single-target pass serves the local app and a companion Worker.
    origin = (await readFile('dist/sites-target-' + new URL(origin).port, 'utf8')).trim();
  }
  const checkWorker = async () => {
    const headers = await check(origin);
    assert.equal(headers.get('x-fairshare-runtime'), 'sites-worker');
    assert.equal(headers.get('x-fairshare-commit'), sha);
  };
  await checkWorker();
  return { origin, checkWorker };
}

export async function siteControl(origin, action, data) {
  const response = await fetch(origin + '/__sites_test/' + action, {
    method: 'POST', body: JSON.stringify(data ?? {})
  });
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
}

export async function mockGoogle(context, origin, account, cancelOnce = false) {
  await context.route(origin + '/api/auth/google?*', async route => {
    const authorization = await route.fetch({ maxRedirects: 0 });
    assert.equal(authorization.status(), 302);
    const callback = new URL(await siteControl(origin, 'google', {
      location: authorization.headers().location, identity: account
    }));
    if (cancelOnce) {
      callback.searchParams.delete('code');
      callback.searchParams.set('error', 'access_denied');
      cancelOnce = false;
    }
    return route.fulfill({
      response: authorization,
      headers: { ...authorization.headers(), location: callback.href }
    });
  });
}
