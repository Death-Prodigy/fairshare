import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { healthy, localApp } from '../tests/support/local-app.mjs';

test('Fairshare shares accessible visual controls across primary routes and real ledger writes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'fairshare-sleek-ui-'));
  const app = await localApp(directory);
  try {
    if (!process.env.TARGET_URL) await app.start();
    else if (!await healthy(process.env.TARGET_URL)) throw Error('The served app did not become healthy.');
    await promisify(execFile)(process.execPath, ['e2e/browser.mjs', 'sleek-ui'], {
      env: { ...process.env, TARGET_URL: process.env.TARGET_URL || app.url }
    });
  } finally {
    await app.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
