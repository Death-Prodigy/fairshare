import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { serveSites } from '../tests/support/serve-sites.mjs';
import { servedWorker } from '../tests/support/sites-browser.mjs';

test('fairshare-mobile-redesign navigates the responsive app and verifies real ledger writes', async () => {
  const directory = process.env.TARGET_URL ? null : await mkdtemp(join(tmpdir(), 'fairshare-redesign-'));
  let server;
  try {
    if (directory) server = await serveSites(directory);
    const { origin } = await servedWorker(server?.origin ?? process.env.TARGET_URL);
    await promisify(execFile)(process.execPath, ['e2e/browser.mjs', 'mobile-redesign'], {
      env: { ...process.env, TARGET_URL: origin }
    });
  } catch (error) {
    if (!error.stderr) throw error;
    throw new Error(error.stderr.trim(), { cause: error });
  } finally {
    await server?.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  }
});
