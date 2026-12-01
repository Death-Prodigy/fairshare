import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdtemp, readdir, readFile, rm, stat, symlink } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';

test('integration:fairshare-clean-start runs the documented quickstart, checks migrations and serves the built commit in isolated storage', async () => {
  const checkout = await mkdtemp(join(tmpdir(), 'fairshare-quickstart-'));
  try {
    for (const path of ['package.json', 'package-lock.json', 'tsconfig.json', 'src', 'migrations', 'public', 'scripts']) {
      await cp(path, join(checkout, path), { recursive: true });
    }
    await symlink(resolve('node_modules'), join(checkout, 'node_modules'));

    const socket = createServer().listen(0, '127.0.0.1');
    await once(socket, 'listening');
    const { port } = socket.address();
    await new Promise<void>(resolve => socket.close(() => resolve()));
    const base = 'http://127.0.0.1:' + port;
    const data = join(checkout, 'data');
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const env = { ...process.env, FAIRSHARE_BUILD_SHA: sha, FAIRSHARE_TRUST_LOCAL_PROXY: '1', PORT: String(port), FAIRSHARE_HOST: '127.0.0.1',
      FAIRSHARE_DB_PORT: '0', FAIRSHARE_DATA_DIR: data };
    delete env.FAIRSHARE_DATABASE_URL;
    const child = spawn('npm', ['start'], { cwd: checkout, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    const closed = once(child, 'close');
    try {
      let health;
      const deadline = Date.now() + 60_000;
      while (!health && child.exitCode === null && child.signalCode === null && Date.now() < deadline) {
        health = await fetch(base + '/healthz', { signal: AbortSignal.timeout(1000) }).catch(() => null);
        if (!health) await delay(100);
      }
      assert.ok(health, 'npm start did not serve /healthz\n' + output);
      assert.equal(health.status, 200);
      assert.equal(health.headers.get('x-fairshare-commit'), sha);
      assert.deepEqual(await health.json(), { status: 'ok', database: 'ok', commit: sha });
      const connectionString = (await readFile(join(data, 'database-url'), 'utf8')).trim();
      const db = new Pool({ connectionString, connectionTimeoutMillis: 3000 });
      try {
        const expected = (await readdir(join(checkout, 'migrations')))
          .filter(name => /^\d+-.+\.sql$/.test(name)).sort();
        const { rows } = await db.query('SELECT name FROM schema_migrations ORDER BY name');
        assert.deepEqual(rows.map(row => row.name), expected);
      } finally {
        await db.end();
      }

      const page = await fetch(base, { signal: AbortSignal.timeout(3000) });
      assert.equal(page.status, 200);
      assert.match(await page.text(), /<title>Fairshare<\/title>/);
      const script = await fetch(base + '/client.js', { signal: AbortSignal.timeout(3000) });
      assert.equal(script.status, 200);
      await script.arrayBuffer();

      const name = 'Clean start';
      const account = await fetch(base + '/api/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https', Origin: base.replace('http:', 'https:') },
        body: JSON.stringify({ name, email: 'clean-start@example.test', password: 'isolated startup proof', upiId: 'member@fictional', phone: '+12025550101' })
      });
      assert.equal(account.status, 201);
      const cookie = account.headers.get('set-cookie');
      assert.match(cookie, /\bSecure\b/);
      const group = await fetch(base + '/api/groups', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie.split(';')[0] },
        body: JSON.stringify({ name })
      });
      assert.equal(group.status, 201);
      const { id } = await group.json();
      assert.equal((await fetch(base + '/api/groups/' + id)).status, 401);
      const details = await fetch(base + '/api/groups/' + id, { headers: { Cookie: cookie.split(';')[0] } });
      assert.equal((await details.json()).name, name);
    } finally {
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        process.kill(-child.pid, 'SIGINT');
        const forceStop = setTimeout(() => process.kill(-child.pid!, 'SIGKILL'), 5000);
        try {
          await closed;
        } finally {
          clearTimeout(forceStop);
        }
      }
    }
    await assert.rejects(stat(join(data, 'postgres', 'postmaster.pid')), { code: 'ENOENT' });
    await assert.rejects(fetch(base + '/healthz', { signal: AbortSignal.timeout(1000) }));
  } finally {
    await rm(checkout, { recursive: true, force: true });
  }
});
