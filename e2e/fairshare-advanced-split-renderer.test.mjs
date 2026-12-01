import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { localApp } from '../tests/support/local-app.mjs';

test('fairshare-advanced-split-renderer serves and saves uneven item splits', async () => {
  const view = await readFile(new URL('../src/expense-view.ts', import.meta.url), 'utf8');
  assert.match(view, /from '\.\/expense-split-view\.js'/, 'The expense form imports the extracted split renderer.');
  assert.doesNotMatch(view, /data-change-split|data-item-list/, 'Advanced split markup lives in the dedicated renderer.');
  const directory = await mkdtemp(join(tmpdir(), 'fairshare-advanced-split-'));
  const app = await localApp(directory);
  try {
    if (!process.env.TARGET_URL) await app.start();
    await promisify(execFile)(process.execPath, ['e2e/browser.mjs', 'advanced-split-renderer'], {
      env: { ...process.env, TARGET_URL: process.env.TARGET_URL || app.url }
    });
  } finally {
    await app.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
