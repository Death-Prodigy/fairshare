import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { sitesRuntime } from './sites-runtime.mjs';

export async function serveSites(directory, port = 0) {
  const listener = createServer();
  listener.listen(port, '127.0.0.1');
  await once(listener, 'listening');
  const origin = 'http://127.0.0.1:' + listener.address().port;
  const siteReady = sitesRuntime(directory, { origin });

  // Mainworks supplies an HTTP loopback target. Forward application requests
  // to the built Worker and keep fixture controls outside its production code.
  listener.on('request', async (request, response) => {
    try {
      const site = await siteReady;
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const path = request.url;
      if (request.method === 'POST' && path.startsWith('/__sites_test/')) {
        let result;
        switch (path) {
          case '/__sites_test/google': {
            const flow = JSON.parse(body);
            result = site.googleCallback(flow.location, flow.identity).href;
            break;
          }
          case '/__sites_test/receipt-count': {
            const { group } = JSON.parse(body);
            result = (await (await site.getBucket()).list({ prefix: group + '/' })).objects.length;
            break;
          }
          case '/__sites_test/restart':
            await site.restart();
            result = true;
            break;
          default:
            response.writeHead(404).end();
            return;
        }
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result));
        return;
      }
      const worker = await site.dispatch(path, { method: request.method, headers: request.headers, body });
      const headers = Object.fromEntries(worker.headers);
      if (worker.headers.has('set-cookie')) headers['set-cookie'] = worker.headers.getSetCookie();
      response.writeHead(worker.status, headers).end(Buffer.from(await worker.arrayBuffer()));
    } catch (error) {
      console.error(error);
      response.writeHead(500).end('Worker test target failed.');
    }
  });

  const site = await siteReady.catch(error => {
    listener.close();
    throw error;
  });
  return {
    origin,
    async close() {
      await new Promise(resolve => {
        listener.close(resolve);
        listener.closeAllConnections();
      });
      await site.close();
    }
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 43911);
  const alongsideLocal = process.argv[2] === '--with-local';
  const directory = await mkdtemp(join(tmpdir(), 'fairshare-sites-serve-'));
  const targetFile = 'dist/sites-target-' + port;
  let server;
  try {
    server = await serveSites(directory, alongsideLocal ? 0 : port);
    if (alongsideLocal) {
      await writeFile(targetFile, server.origin);
      const child = spawn(process.execPath, ['dist/local.js'], {
        stdio: 'inherit',
        env: { ...process.env, PORT: String(port), FAIRSHARE_DB_PORT: '0' }
      });
      for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => child.kill(signal));
      const [code] = await once(child, 'exit');
      process.exitCode = code ?? 0;
    } else {
      await Promise.race(['SIGINT', 'SIGTERM'].map(signal => once(process, signal)));
    }
  } finally {
    await server?.close();
    if (alongsideLocal && server) await rm(targetFile, { force: true });
    await rm(directory, { recursive: true, force: true });
  }
}
