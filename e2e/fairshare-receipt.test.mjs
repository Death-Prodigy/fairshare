import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { localApp } from '../tests/support/local-app.mjs';

for (const [scenario, timeout] of [['receipt', 90_000], ['receipt-benchmark', 120_000]]) {
  test(`fairshare-${scenario} exercises the expense form`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'fairshare-receipt-'));
    const app = await localApp(directory);
    try {
      await app.start();
      execFileSync(process.execPath, ['e2e/browser.mjs', scenario], {
        env: { ...process.env, TARGET_URL: app.url },
        stdio: 'inherit',
        timeout
      });
    } finally {
      await app.stop();
      await rm(directory, { recursive: true, force: true });
    }
  });
}
