import { execFile } from 'node:child_process';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { localApp } from '../tests/support/local-app.mjs';

const run = promisify(execFile);

test('fairshare-report-route-module serves filtered reports through the app', async () => {
  await access(new URL('../src/report-routes.ts', import.meta.url));

  const scenario = ['e2e/browser.mjs', 'report-route-module'];
  if (process.env.TARGET_URL) {
    await run(process.execPath, scenario);
    return;
  }

  const directory = await mkdtemp(join(tmpdir(), 'fairshare-report-'));
  try {
    const app = await localApp(directory);
    await app.start();
    try {
      await run(process.execPath, scenario, { env: { ...process.env, TARGET_URL: app.url } });
    } finally {
      await app.stop();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
