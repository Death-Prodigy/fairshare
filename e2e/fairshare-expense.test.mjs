import { execFileSync } from 'node:child_process';
import { access } from 'node:fs/promises';
import { test } from 'node:test';

test('expense mutations have a dedicated router registrar', async () => {
  await access(new URL('../src/expense-routes.ts', import.meta.url));
});

test('fairshare-expense exercises the shared expense form', () => {
  execFileSync(process.execPath, ['e2e/browser.mjs', 'expense'], { stdio: 'inherit' });
});
