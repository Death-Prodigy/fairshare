import assert from 'node:assert/strict';
import { test } from 'node:test';
import { paymentInstructions, upiId, upiPayment } from '../src/upi.ts';

test('unit:fairshare-signup-upi validates the full address before payment URI construction', () => {
  for (const value of ['A.1_b-c@new-provider.2', 'a'.repeat(98) + '@b']) {
    assert.equal(upiId(value), true, value);
    assert.equal(new URL(upiPayment(value, 'Receiver', 100, 'INR').uri).searchParams.get('pa'), value);
  }
  for (const value of ['', '@bank', 'name@', 'name@@bank', 'name@bank-', 'name @bank', 'name@bank\n', 'name@bank\r',
    'name@bank\u0000', 'name@bank?am=1', 'name@bank#fragment', '<name>@bank', 'a'.repeat(99) + '@b']) {
    assert.equal(upiId(value), false, JSON.stringify(value));
    assert.throws(() => upiPayment(value, 'Receiver', 100, 'INR'));
  }
});

test('unit:fairshare-signup-upi keeps the phone and manual fallbacks for an older saved address', () => {
  const payee = { name: 'Receiver', upiId: 'name@bank-', phone: '+1 202 555 0101' };
  assert.deepEqual(paymentInstructions(payee, 100, 'INR'), {
    name: 'Receiver', phone: '+1 202 555 0101', amount: '1.00', alternate: null
  });
  assert.equal(paymentInstructions({ ...payee, phone: null }, 100, 'INR'), null);
});
