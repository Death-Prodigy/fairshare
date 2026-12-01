import assert from 'node:assert/strict';
import { test } from 'node:test';
import { paymentInstructions, upiPayment } from '../src/upi.ts';

test('unit:fairshare-phone-first selects only the requested saved details and defaults to phone', () => {
  const name = 'Test Recipient';
  const phone = '+1 202 555 0101';
  const upiId = 'receiver@fictional';
  const recipient = { name, phone, upiId };
  const byPhone = { name, phone, amount: '11.05', alternate: 'upi-id' };
  const byId = { name, upiId, ...upiPayment(upiId, name, 1105, 'INR'), alternate: 'phone' };
  assert.deepEqual(paymentInstructions(recipient, 1105, 'INR'), byPhone);
  assert.deepEqual(paymentInstructions(recipient, 1105, 'INR', 'upi-id'), byId);
  assert.deepEqual(paymentInstructions(recipient, 1105, 'INR', 'phone'), byPhone);
  assert.deepEqual(paymentInstructions({ ...recipient, upiId: null }, 1105, 'INR'), { ...byPhone, alternate: null });
  assert.deepEqual(paymentInstructions({ ...recipient, phone: null }, 1105, 'INR'), { ...byId, alternate: null });
  assert.equal(paymentInstructions({ ...recipient, phone: null }, 1105, 'INR', 'phone'), null);
  assert.equal(paymentInstructions({ ...recipient, upiId: null }, 1105, 'INR', 'upi-id'), null);
  assert.equal(paymentInstructions({ name, phone: null, upiId: null }, 1105, 'INR'), null);
});
