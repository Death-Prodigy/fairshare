import { test } from 'node:test';
import assert from 'node:assert/strict';
import { itemizedSplit, split, ledger, currencyLedgers } from '../src/ledger.ts';

const amounts = (a, b, c) => [{ user: 'a', amount: a }, { user: 'b', amount: b }, { user: 'c', amount: c }];

function checkStandardSplits() {
  assert.deepEqual(split(10000, 'equal', amounts(1, 1, 1).reverse()), amounts(3334, 3333, 3333));
  assert.deepEqual(split(10000, 'exact', amounts(1000, 2000, 7000)), amounts(1000, 2000, 7000));
  assert.deepEqual(split(10000, 'percentage', amounts(5500, 4500, 0)), amounts(5500, 4500, 0));
  assert.deepEqual(split(10000, 'shares', amounts(2, 1, 1)), amounts(5000, 2500, 2500));
  assert.throws(() => split(10000, 'exact', amounts(1, 2, 3)));
  assert.throws(() => split(10000, 'percentage', amounts(5500, 4501, 0)));
  assert.throws(() => split(10000, 'shares', amounts(0, 0, 0)));
  assert.throws(() => split(10000, 'equal', [{ user: 'a', amount: 1 }, { user: 'a', amount: 1 }]));
}

test('unit:fairshare-splits allocates INR 100 deterministically, independent of input order', checkStandardSplits);

test('unit:fairshare-split-conservation conserves minor units in every split mode', () => {
  const total = 1001;
  const cases = {
    equal: () => split(total, 'equal', amounts(0, 0, 0)),
    exact: () => split(total, 'exact', amounts(127, 339, 535)),
    percentage: () => split(total, 'percentage', amounts(3333, 3333, 3334)),
    shares: () => split(total, 'shares', amounts(2, 3, 4)),
    adjustment: () => split(total, 'adjustment', amounts(11, -6, 2)),
    itemized: () => itemizedSplit(total, [
      { title: 'Main', amount: 601, users: ['a', 'b'] },
      { title: 'Side', amount: 299, users: ['b', 'c'] }
    ], 73, 52, 24)
  };
  for (const [mode, allocate] of Object.entries(cases)) {
    const shares = allocate();
    assert.ok(shares.every(({ amount }) => Number.isInteger(amount)), `${mode}: whole minor units`);
    assert.equal(shares.reduce((sum, { amount }) => sum + amount, 0), total, `${mode}: conserved total`);
  }
});

test('unit:fairshare-balances simplifies the A/B/C cycle and excludes partial repayments from spending', () => {
  const expense = (from, to, amount) => ({
    total: amount, payers: [{ user: to, amount }], allocations: [{ user: from, amount }]
  });
  const entries = [expense('a', 'b', 2000), expense('b', 'c', 1000), expense('c', 'a', 1000)];
  const members = ['a', 'b', 'c'];
  const initial = ledger(members, entries, []);
  assert.deepEqual(initial.balances, { a: -1000, b: 1000, c: 0 });
  assert.deepEqual(initial.suggestions, [{ from: 'a', to: 'b', amount: 1000 }]);
  const partial = ledger(members, entries, [{ from: 'a', to: 'b', amount: 400 }]);
  assert.deepEqual(partial.balances, { a: -600, b: 600, c: 0 });
  assert.deepEqual(partial.suggestions, [{ from: 'a', to: 'b', amount: 600 }]);
  assert.equal(partial.spending, 4000);
});

test('unit:fairshare-balances conserves each member across a full generated ledger', () => {
  const members = Array.from({ length: 31 }, (_, i) => String(i));
  const entries = Array.from({ length: 1200 }, (_, i) => ({
    total: i + 1,
    payers: [{ user: members[i % 31], amount: i + 1 }],
    allocations: split(i + 1, 'equal', [3, 7, 11].map(offset => ({ user: members[(i + offset) % 31], amount: 1 })))
  }));
  const result = ledger(members, entries, []);
  const remaining = { ...result.balances };
  for (const { from, to, amount } of result.suggestions) {
    assert.ok(amount > 0);
    remaining[from] += amount;
    remaining[to] -= amount;
  }
  assert.ok(Object.values(remaining).every(amount => amount === 0));
  assert.equal(result.spending, 1200 * 1201 / 2);
});

test('unit:fairshare-debt-conservation conserves randomized ledger balances for active and former members', () => {
  const members = Array.from({ length: 31 }, (_, i) => String(i));
  let seed = 317;
  const random = (max) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % max;
  };
  const entries = Array.from({ length: 1200 }, () => {
    const total = 1 + random(15000);
    const users = [...new Set([random(31), random(31), random(31)].map(index => members[index]))];
    return {
      total,
      payers: [{ user: members[random(31)], amount: total }],
      allocations: split(total, 'shares', users.map(user => ({ user, amount: 1 + random(8) })))
    };
  });
  const result = ledger(members.slice(0, 24), entries, []);
  assert.equal(Object.keys(result.balances).length, members.length);
  assert.ok(Object.values(result.balances).every(Number.isSafeInteger));
  const remaining = { ...result.balances };
  for (const { from, to, amount } of result.suggestions) {
    assert.ok(amount > 0);
    remaining[from] += amount;
    remaining[to] -= amount;
  }
  assert.ok(Object.values(remaining).every(amount => amount === 0));
  assert.equal(result.spending, entries.reduce((total, entry) => total + entry.total, 0));
});

test('unit:fairshare-allocation conserves standard splits, adjustments and refund reversals', async () => {
  checkStandardSplits();
  assert.deepEqual(split(100, 'adjustment', amounts(3, -1, 0)), amounts(36, 32, 32));
  assert.deepEqual(split(-100, 'equal', amounts(1, 1, 1)), amounts(-34, -33, -33));
  assert.deepEqual(split(-100, 'exact', amounts(-30, -30, -40)), amounts(-30, -30, -40));
  assert.throws(() => split(100, 'adjustment', amounts(101, 0, 0)));
  assert.throws(() => split(100, 'adjustment', amounts(-60, 0, 0)));
  const { validateExpenseSplit } = await import('../src/expense-split.ts');
  const draft = {
    total: 100, mode: 'shares', payers: [{ user: 'a', amount: 100 }],
    participants: amounts(1, 1, 1).reverse(), items: [], tax: 0, tip: 0, discount: 0
  };
  assert.deepEqual(validateExpenseSplit(draft), amounts(34, 33, 33));
  assert.throws(() => validateExpenseSplit({ ...draft, mode: 'exact' }),
    { status: 400, message: 'Exact shares must add up to the total.' });
});

test('unit:fairshare-group-net-settlement clears the three-person cycle in its own currency', () => {
  const charge = (from, to, total, currency) => ({
    total, currency, payers: [{ user: to, amount: total }], allocations: [{ user: from, amount: total }]
  });
  const expenses = [
    charge('a', 'b', 2000, 'INR'), charge('b', 'c', 1000, 'INR'),
    charge('c', 'a', 1000, 'INR'), charge('b', 'a', 1000, 'USD')
  ];
  const calculate = repayments => currencyLedgers(['a', 'b', 'c'], 'INR', expenses, repayments);
  const before = calculate([]);
  const payment = { from: 'a', to: 'b', amount: 1000 };
  assert.deepEqual(before.INR, { balances: { a: -1000, b: 1000, c: 0 }, spending: 4000, suggestions: [payment] });
  const after = calculate([{ ...payment, currency: 'INR' }]);
  assert.deepEqual(after.INR, { balances: { a: 0, b: 0, c: 0 }, spending: 4000, suggestions: [] });
  assert.deepEqual(after.USD.suggestions, [{ from: 'b', to: 'a', amount: 1000 }]);
  assert.deepEqual(after.USD, before.USD);
  assert.deepEqual(calculate([]), before);
});
