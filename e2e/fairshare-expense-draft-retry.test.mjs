import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { localApp } from '../tests/support/local-app.mjs';

test('fairshare-expense-draft-retry preserves drafts after failed creates and edits', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'fairshare-draft-retry-'));
  const app = await localApp(directory);
  try {
    if (!process.env.TARGET_URL) {
      await app.start();
      const response = await fetch(new URL('/expense-request.js', app.url));
      assert.equal(response.status, 200, 'The local server serves the extracted expense request module.');
    }
    await promisify(execFile)(process.execPath, ['e2e/browser.mjs', 'expense-draft-retry'], {
      env: { ...process.env, TARGET_URL: process.env.TARGET_URL || app.url }
    });
  } finally {
    await app.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
