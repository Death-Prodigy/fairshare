import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expenseIcon } from '../src/expense-icons.ts';

test('unit:fairshare-expense-icons prefers a recognized category, then the title', () => {
  assert.equal(expenseIcon(' FOOD & DRINK ', 'Airport taxi'), 'food');
  assert.equal(expenseIcon('Uncategorized', 'Airport taxi'), 'transport');
  assert.equal(expenseIcon('Miscellaneous', 'Wi-Fi bill'), 'utilities');
  assert.equal(expenseIcon('', 'Hotel and flight'), 'travel');
  assert.equal(expenseIcon('', 'Vegas showcase'), 'receipt');
  assert.equal(expenseIcon('', ''), 'receipt');
});

test('unit:fairshare-expense-icons covers common categories and punctuated titles', () => {
  for (const [title, icon] of [
    ['Groceries', 'food'], ['Gas-station', 'fuel'], ['Train tickets', 'transport'],
    ['Flight to Delhi', 'travel'], ['Hotel room', 'lodging'], ['March rent', 'home'],
    ['Electricity bill', 'utilities'], ['Winter jacket', 'clothes'], ['New watch', 'accessories'],
    ['Dentist', 'health'], ['Movie tickets', 'entertainment'], ['Tuition', 'education'],
    ['Birthday gifts', 'gifts'], ['Tennis court', 'sports'], ['House supplies', 'home'],
    ['AUTO fare', 'transport'], ['Rickshaw ride', 'transport'], ['Mobile recharge', 'utilities'],
    ['Masala chai', 'food'], ['Automatic chair', 'receipt']
  ]) assert.equal(expenseIcon('', title), icon, title);
});
