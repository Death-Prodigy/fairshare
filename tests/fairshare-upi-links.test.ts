import assert from 'node:assert/strict';
import { test } from 'node:test';
import { upiId, upiPayment, upiAppLink } from '../src/upi.ts';

test('unit:fairshare-upi-links encodes a single exact INR instruction for every Android app', () => {
  const payment = upiPayment('friend.1@fictional', 'A & B # ₹', 1001, 'INR');
  assert.equal(payment.amount, '10.01');
  assert.equal(payment.uri, 'upi://pay?pa=friend.1%40fictional&pn=A+%26+B+%23+%E2%82%B9&am=10.01&cu=INR&tn=Fairshare');
  assert.equal(upiAppLink(payment, 'android', 'any'), payment.uri);
  for (const [app, target] of Object.entries({
    google: 'com.google.android.apps.nbu.paisa.user', phonepe: 'com.phonepe.app',
    cred: 'com.dreamplug.androidapp', bhim: 'in.org.npci.upiapp'
  })) {
    assert.equal(upiAppLink(payment, 'android', app),
      payment.uri.replace('upi:', 'intent:') + '#Intent;scheme=upi;package=' + target + ';end');
    assert.equal(upiAppLink(payment, 'desktop', app), null);
    assert.equal(upiAppLink(payment, 'ios', app, 'local-reference'), app === 'google'
      ? payment.uri.replace('upi://pay', 'gpay://upi/pay') + '&tr=local-reference' : null);
  }
  assert.equal(upiAppLink(payment, 'android', '__proto__'), null);
  assert.equal(upiAppLink(payment, 'android', 'unknown'), null);
  assert.equal(upiAppLink(payment, 'ios', 'any'), null);
  assert.equal(upiPayment('a@b', 'A', 1, 'INR').amount, '0.01');
  assert.equal(upiPayment('a@b', 'A', 100, 'INR').amount, '1.00');
});

test('unit:fairshare-upi-links rejects invalid receivers and amounts', () => {
  for (const id of ['', 'a', 'a@@b', 'a@b&am=1', 'a@b\n', 'a%00@b', 'a@b#Intent', 'a'.repeat(255) + '@b']) {
    assert.equal(upiId(id), false, JSON.stringify(id));
    assert.throws(() => upiPayment(id, 'A', 100, 'INR'));
  }
  for (const amount of [0, -1, 1.2, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => upiPayment('a@b', 'A', amount, 'INR'));
  }
  assert.throws(() => upiPayment('a@b', 'A', 100, 'USD'));
});
