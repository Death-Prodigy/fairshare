import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

test('fairshare-mobile exercises the facilitator example at phone width', async () => {
  const tally = await readFile(new URL('../docs/walkthrough-tally.md', import.meta.url), 'utf8');
  assert.ok(tally.match(/^\| R\d+ \|/gm)?.length >= 3, 'Record at least three independent rehearsal rows.');

  execFileSync(process.execPath, ['e2e/browser.mjs', 'mobile'], { stdio: 'inherit' });

  const guide = await readFile(new URL('../docs/walkthrough.md', import.meta.url), 'utf8');
  assert.match(guide, /\[Run locally\]\(\.\.\/README\.md#run-locally\)/);
  assert.match(guide, /Picnic supplies/);
  assert.match(guide, /\| Blaire \| Exact amounts \|/);
});
