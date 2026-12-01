import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as ledger from '../src/ledger.ts';

test('unit:fairshare-currency converts minor units at exact rates and gives rounding residuals to deterministic shares', () => {
  const { convertExpense, convertAmount } = ledger;
  const expense = {
    total: 101, payers: [{ user: 'b', amount: 50 }, { user: 'a', amount: 51 }],
    allocations: [{ user: 'c', amount: 33 }, { user: 'b', amount: 34 }, { user: 'a', amount: 34 }]
  };
  assert.equal(convertAmount(101, 'USD', 'JPY', '150.12345'), 152);
  assert.equal(convertAmount(-1, 'JPY', 'USD', '0.015'), -2);
  assert.equal(convertAmount(1, 'USD', 'JPY', '0.001'), 0);
  assert.throws(() => convertAmount(100, 'USD', 'EUR', '0'));
  const result = convertExpense(expense, 'USD', 'JPY', '150.12345');
  assert.equal(result.total, 152);
  assert.deepEqual(result.payers, [{ user: 'a', amount: 77 }, { user: 'b', amount: 75 }]);
  assert.deepEqual(result.allocations, [{ user: 'a', amount: 51 }, { user: 'b', amount: 51 }, { user: 'c', amount: 50 }]);
  const reverse = shares => shares.map(share => ({ ...share, amount: -share.amount }));
  assert.deepEqual(convertExpense({
    total: -expense.total, payers: reverse(expense.payers), allocations: reverse(expense.allocations)
  }, 'USD', 'JPY', '150.12345'), { total: -152, payers: reverse(result.payers), allocations: reverse(result.allocations) });
});

test('unit:fairshare-currency re-exports the extracted conversion functions through the ledger', async () => {
  const conversion = await import('../src/currency-conversion.ts');
  assert.equal(ledger.convertAmount, conversion.convertAmount);
  assert.equal(ledger.convertExpense, conversion.convertExpense);
});
