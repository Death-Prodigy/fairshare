import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { localApp } from '../tests/support/local-app.mjs';

const run = promisify(execFile);

test('fairshare-reporting renders, filters and imports through the app', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'fairshare-report-view-'));
  try {
    const app = await localApp(directory);
    try {
      await app.start();
      await run(process.execPath, ['e2e/browser.mjs', 'reporting'], {
        env: { ...process.env, TARGET_URL: app.url }
      });
    } finally {
      await app.stop();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('fairshare-mobile-complete renders the full report after restart', async () => {
  await run(process.execPath, ['e2e/browser.mjs', 'mobile-complete']);
});
