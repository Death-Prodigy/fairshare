import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { localApp } from '../tests/support/local-app.mjs';

test('fairshare-phone-payment switches between phone copy and explicit UPI handoff', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'fairshare-phone-'));
  const app = await localApp(directory);
  try {
    if (!process.env.TARGET_URL) await app.start();
    const result = await promisify(execFile)(process.execPath, ['e2e/browser.mjs', 'phone-payment'], {
      env: { ...process.env, TARGET_URL: process.env.TARGET_URL || app.url }
    });
    process.stdout.write(result.stdout);
  } finally {
    await app.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
