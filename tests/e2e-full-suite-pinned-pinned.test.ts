import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { localApp } from './support/local-app.mjs';

test('unit:e2e-full-suite-pinned-pinned retries when a local readiness request never answers', async t => {
  await access('dist/local.js').catch(() => promisify(execFile)('npm', ['run', 'build:local']));
  const directory = await mkdtemp(join(tmpdir(), 'fairshare-readiness-'));
  const app = await localApp(directory);
  const fetch = globalThis.fetch;
  const firstProbe = Promise.withResolvers<AbortSignal | null | undefined>();
  const stalledResponse = Promise.withResolvers<Response>();
  let probes = 0;
  const seam = t.mock.method(globalThis, 'fetch', (...args: Parameters<typeof fetch>) => {
    if (String(args[0]) !== app.url + '/healthz' || ++probes !== 1) return fetch(...args);
    const signal = args[1]?.signal;
    firstProbe.resolve(signal);
    signal?.addEventListener('abort', () => stalledResponse.reject(signal.reason), { once: true });
    return stalledResponse.promise;
  });

  const started = app.start();
  try {
    const signal = await Promise.race([firstProbe.promise, started.then(() => undefined)]);
    assert.ok(signal, 'A stalled readiness request must have an abort signal');
    await started;
    assert.ok(signal.aborted, 'The stalled readiness request must be aborted before retrying');
    assert.ok(probes > 1);
    assert.equal((await fetch(app.url + '/healthz')).status, 200);
  } finally {
    seam.mock.restore();
    stalledResponse.reject(Error('Release the injected request during cleanup'));
    await started.catch(() => {});
    await app.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
