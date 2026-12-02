import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { localApp } from './support/local-app.mjs';

test('unit:e2e-fairshare-collaboration-pinned uses the sign-in page while load is pending', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'fairshare-collaboration-'));
  const app = await localApp(directory);
  let visits = 0;
  let imageRequested = false;
  const proxy = createServer((incoming, outgoing) => {
    if (incoming.url === '/pending-image.png') {
      // Leave the image pending through the browser flow, without delaying any app traffic.
      imageRequested = true;
      return;
    }
    const blaireSignIn = incoming.method === 'GET' && incoming.url === '/' && ++visits === 2;
    const upstream = request(new URL(incoming.url!, app.url), {
      method: incoming.method, headers: incoming.headers
    }, async response => {
      if (blaireSignIn) {
        const html = await new Response(response).text();
        delete response.headers['content-length'];
        outgoing.writeHead(response.statusCode!, response.headers);
        outgoing.end(html.replace('</body>', '<img src="/pending-image.png" alt="" hidden></body>'));
      } else {
        outgoing.writeHead(response.statusCode!, response.headers);
        response.pipe(outgoing);
      }
    });
    upstream.on('error', () => outgoing.writeHead(502).end());
    incoming.pipe(upstream);
  });
  try {
    await app.start();
    proxy.listen(0, '127.0.0.1');
    await once(proxy, 'listening');
    const address = proxy.address();
    assert.ok(address && typeof address === 'object');
    await promisify(execFile)(process.execPath, ['e2e/browser.mjs', 'collaboration'], {
      env: { ...process.env, TARGET_URL: 'http://127.0.0.1:' + address.port }
    });
    assert.ok(imageRequested, 'Blaire’s sign-in navigation requested the pending image');
  } finally {
    if (proxy.listening) {
      const closed = once(proxy, 'close');
      proxy.close();
      proxy.closeAllConnections();
      await closed;
    }
    await app.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
