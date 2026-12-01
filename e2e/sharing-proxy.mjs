import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { localApp } from '../tests/support/local-app.mjs';
import { sharing } from '../tests/support/sharing.mjs';

export async function withSharingProxy(run) {
  const directory = await mkdtemp(join(tmpdir(), 'fairshare-https-'));
  const app = await localApp(directory, { env: { FAIRSHARE_TRUST_LOCAL_PROXY: '1' } });
  let child;
  let closed;
  try {
    await app.start();
    const key = join(directory, 'key.pem');
    const cert = join(directory, 'cert.pem');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=127.0.0.1', '-keyout', key, '-out', cert], { stdio: 'ignore' });
    await writeFile(join(directory, 'cloudflared'), `#!/usr/bin/env node
const { readFileSync } = require('node:fs');
const { request } = require('node:http');
const { createServer } = require('node:https');
const server = createServer({
  key: readFileSync(${JSON.stringify(key)}),
  cert: readFileSync(${JSON.stringify(cert)})
}, (incoming, outgoing) => {
  const origin = request(new URL(${JSON.stringify(app.url)}), {
    path: incoming.url, method: incoming.method,
    headers: { ...incoming.headers, 'x-forwarded-proto': 'https' }
  }, response => {
    outgoing.writeHead(response.statusCode, response.headers);
    response.pipe(outgoing);
  });
  origin.on('error', () => { outgoing.writeHead(502); outgoing.end(); });
  incoming.pipe(origin);
});
server.listen(0, '127.0.0.1', () => console.log('https://127.0.0.1:' + server.address().port));
`, { mode: 0o755 });
    const start = await sharing(directory, app.url);
    child = start([], { PATH: directory + ':' + process.env.PATH });
    closed = once(child, 'close');
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
    for (let attempt = 0; attempt < 100; attempt++) {
      const address = output.match(/^https:\/\/127\.0\.0\.1:\d+$/m);
      if (address) {
        await run(address[0]);
        return;
      }
      if (child.exitCode !== null || child.signalCode !== null) break;
      await delay(100);
    }
    throw Error('Sharing proxy did not start. ' + output);
  } finally {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      process.kill(-child.pid, 'SIGTERM');
    }
    await closed;
    await app.stop();
    await rm(directory, { recursive: true, force: true });
  }
}
