import { execFileSync } from 'node:child_process';
import { test } from 'node:test';

for (const scenario of ['accounts-groups', 'roles', 'member-removal-balance']) {
  test('fairshare-' + scenario, () => {
    execFileSync(process.execPath, ['e2e/browser.mjs', scenario], { stdio: 'inherit' });
  });
}
