import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as upi from '../src/upi.ts';

test('unit:fairshare-phone-payment uses the exact saved ID when selected and otherwise returns phone copy details only', () => {
  const name = 'Test Recipient';
  const phone = '+1 202 555 0101';
  const id = 'receiver@fictional';
  const explicit = upi.paymentInstructions({ name, phone, upiId: id }, 1105, 'INR', 'upi-id');
  assert.deepEqual(explicit, { name, upiId: id, ...upi.upiPayment(id, name, 1105, 'INR'), alternate: 'phone' });
  assert.deepEqual(upi.paymentInstructions({ name, phone, upiId: null }, 1105, 'INR'),
    { name, phone: '+1 202 555 0101', amount: '11.05', alternate: null });
  assert.equal(upi.paymentInstructions({ name, phone: null, upiId: null }, 1105, 'INR'), null);
  assert.throws(() => upi.upiPayment('+12025550101', name, 1105, 'INR'));
});
