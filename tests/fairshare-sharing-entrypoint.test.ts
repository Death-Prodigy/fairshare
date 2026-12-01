import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { sharing } from './support/sharing.mjs';

test('integration:fairshare-sharing-entrypoint routes only the VM app and reports startup errors', { timeout: 30_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'fairshare-sharing-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let ready = true;
  const server = createServer((req, res) => {
    if (ready) res.setHeader('X-Fairshare-Commit', 'test-build');
    res.statusCode = req.url === '/healthz' ? 200 : 400;
    res.end();
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const start = await sharing(directory, 'http://127.0.0.1:' + address.port);
  const bin = join(directory, 'cloudflared');
  const calls = join(directory, 'calls');
  await writeFile(bin, `#!/bin/sh
printf '%s\\n' "$@" >> '${calls}'
echo 'cloudflared fixture startup failed' >&2
exit 12
`, { mode: 0o755 });

  async function run(args = [], path = directory + ':' + process.env.PATH) {
    const child = start(args, { PATH: path, TUNNEL_URL: 'http://127.0.0.1:4310' });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
    const [code] = await once(child, 'close');
    assert.notEqual(code, 0);
    return output;
  }

  for (const origin of ['http://127.0.0.1:4310', 'http://127.0.0.1:43912', 'https://example.test', 'http://127.0.0.1:34449/healthz']) {
    assert.match(await run([origin]), /Use http:\/\/127\.0\.0\.1:34449/);
  }
  assert.match(await run(['http://127.0.0.1:34449', '--url', 'http://127.0.0.1:4310']), /Use http:\/\/127\.0\.0\.1:34449/);
  ready = false;
  assert.match(await run(), /Start Fairshare/);
  await assert.rejects(readFile(calls), { code: 'ENOENT' });
  ready = true;

  assert.match(await run(), /cloudflared fixture startup failed/);
  const args = (await readFile(calls, 'utf8')).trim().split('\n');
  assert.deepEqual(args, ['tunnel', '--config', 'scripts/cloudflared-quick.yml', '--no-autoupdate', '--url', 'http://127.0.0.1:34449']);
});
