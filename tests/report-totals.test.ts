import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as report from '../src/report.ts';
import * as totals from '../src/report-totals.ts';

test('unit:fairshare-report-totals exposes the aggregation module through the report API', () => {
  assert.equal(report.matchingExpenses, totals.matchingExpenses);
  assert.equal(report.spendingReport, totals.spendingReport);
});
