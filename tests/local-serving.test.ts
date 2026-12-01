import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

test('Mainworks local serving starts Fairshare and its health reports the running commit', async () => {
  const config = JSON.parse(await readFile('graphyard.json', 'utf8'));
  assert.equal(config.delivery.mode, 'local');
  assert.equal(config.delivery.cases['fairshare-local-serving'], 'fairshare');
  const application = config.delivery.applications.find(app => app.id === 'fairshare');
  assert.ok(application);
  const healthPath = new URL(config.e2e.serve.url).pathname;
  assert.equal(application.versionPath, healthPath);
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: application.directory, encoding: 'utf8' }).trim();
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise<void>(resolve => socket.close(() => resolve()));
  const healthUrl = new URL(application.versionPath, 'http://127.0.0.1:' + port);
  const checkout = await mkdtemp(join(tmpdir(), 'fairshare-serving-'));
  try {
    for (const path of ['package.json', 'tsconfig.json', 'src', 'migrations', 'public', 'scripts']) {
      await cp(resolve(application.directory, path), join(checkout, path), { recursive: true });
    }
    await symlink(resolve(application.directory, 'node_modules'), join(checkout, 'node_modules'));
    const env = {
      ...process.env,
      FAIRSHARE_BUILD_SHA: commit,
      FAIRSHARE_DATA_DIR: join(checkout, 'data'),
      PORT: String(port)
    };
    delete env.FAIRSHARE_DATABASE_URL;
    const child = spawn('sh', ['-c', application.start], { cwd: checkout, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const closed = once(child, 'close');
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    try {
      let health;
      const deadline = Date.now() + 30_000;
      while (!health && child.exitCode === null && Date.now() < deadline) {
        health = await fetch(healthUrl, { signal: AbortSignal.timeout(1000) }).catch(() => null);
        if (!health) await delay(100);
      }
      assert.ok(health, 'Configured start did not serve health\n' + output);
      assert.equal(health.status, 200);
      assert.deepEqual(await health.json(), { status: 'ok', database: 'ok', commit });

      const account = await fetch(new URL('/api/register', healthUrl), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Serving proof', email: 'serving@test.invalid', password: 'fairshare local proof', upiId: 'member@fictional', phone: '+12025550101' })
      });
      assert.equal(account.status, 201);
      const cookie = account.headers.get('set-cookie')?.split(';')[0];
      assert.ok(cookie);
      const session = { headers: { cookie } };
      const me = new URL('/api/me', healthUrl);
      const signedIn = await fetch(me, session);
      assert.equal(signedIn.status, 200);
      assert.equal((await signedIn.json()).id, (await account.json()).id);
      assert.equal((await fetch(new URL('/api/logout', healthUrl), {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: '{}'
      })).status, 200);
      assert.equal((await fetch(me, session)).status, 401);
    } finally {
      child.kill('SIGTERM');
      const forceStop = setTimeout(() => child.kill('SIGKILL'), 5000);
      try {
        await closed;
      } finally {
        clearTimeout(forceStop);
      }
    }
    await assert.rejects(fetch(healthUrl, { signal: AbortSignal.timeout(1000) }));
  } finally {
    await rm(checkout, { recursive: true, force: true });
  }
});
