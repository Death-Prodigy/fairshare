import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('the local receipt tally records and reopens aggregate counts', () => {
  const directory = mkdtempSync(join(tmpdir(), 'fairshare-tally-'));
  try {
    const entrypoint = fileURLToPath(new URL('../scripts/receipt-correction-tally.mjs', import.meta.url));
    const tally = (...args) => spawnSync(process.execPath, [entrypoint, ...args],
      { cwd: directory, encoding: 'utf8' });
    const report = (...args) => {
      const result = tally(...args);
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    const empty = [
      'Receipts reviewed: 0',
      'Receipts needing correction: 0',
      'Unreadable receipts: 0',
      'Failed extractions: 0',
      'No receipts reviewed yet.'
    ].join('\n');
    assert.equal(report(), empty);

    // Fictional review: one receipt had the merchant, date and total corrected.
    // Two receipts needed no changes, one was unreadable and one scan failed.
    const recorded = [
      'Receipts reviewed: 3',
      'Receipts needing correction: 1',
      'Unreadable receipts: 1',
      'Failed extractions: 1',
      'Correction rate: 33.3%'
    ].join('\n');
    assert.equal(report('3', '1', '1', '1'), recorded);
    assert.equal(report(), recorded);
    const stored = join(directory, '.fairshare', 'receipt-correction-tally.json');
    assert.deepEqual(JSON.parse(readFileSync(stored, 'utf8')),
      { reviewed: 3, corrected: 1, unreadable: 1, failed: 1 });

    for (const args of [['3', '4', '0', '0'], ['3', '1', '-1', '0'], ['3', '1', '0', 'private text']]) {
      const invalid = tally(...args);
      assert.equal(invalid.status, 1);
      assert.match(invalid.stderr, /Enter four whole counts/);
      assert.equal(report(), recorded);
    }

    const failedOnly = empty.replace('Failed extractions: 0', 'Failed extractions: 1');
    assert.equal(report('0', '0', '0', '1'), failedOnly);
    assert.equal(report(), failedOnly);
    assert.equal(report('0', '0', '0', '0'), empty);
    assert.equal(report(), empty);

    rmSync(stored);
    mkdirSync(stored);
    const writeFailure = tally('3', '1', '1', '1');
    assert.equal(writeFailure.status, 1);
    assert.match(writeFailure.stderr, /Make .*receipt-correction-tally.json writable/);
    assert.equal(writeFailure.stdout, '');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
