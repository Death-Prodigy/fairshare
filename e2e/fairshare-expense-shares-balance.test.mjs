import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { localApp } from '../tests/support/local-app.mjs';

test('fairshare-expense-shares-balance traces saved shares through a repayment and its reversal', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'fairshare-expense-shares-'));
  const app = await localApp(directory);
  try {
    if (!process.env.TARGET_URL) await app.start();
    await promisify(execFile)(process.execPath, ['e2e/browser.mjs', 'expense-shares-balance'], {
      env: { ...process.env, TARGET_URL: process.env.TARGET_URL || app.url }
    });
  } finally {
    await app.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
