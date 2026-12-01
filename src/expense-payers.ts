import type { Share } from './ledger.js';

export function expensePayers(total: number, payers: Share[], creator?: string): Share[] {
  if (!Number.isSafeInteger(total) || !total) throw Error('Enter a nonzero total.');
  if (payers.some(({ amount }) => !Number.isSafeInteger(amount) || Math.sign(amount) !== Math.sign(total))) {
    throw Error('Use payer amounts with the same sign as the total.');
  }
  if (new Set(payers.map(({ user }) => user)).size !== payers.length) {
    throw Error('Enter one amount per payer.');
  }
  const paid = payers.reduce((sum, { amount }) => sum + BigInt(amount), 0n);
  if (paid === BigInt(total)) return payers;
  if (!creator) throw Error('Payer amounts must add up to the total.');
  if (paid * BigInt(Math.sign(total)) > BigInt(Math.abs(total))) {
    throw Error('Payer amounts cannot exceed the total.');
  }
  const remainder = Number(BigInt(total) - paid);
  return payers.some(({ user }) => user === creator)
    ? payers.map(payer => payer.user === creator ? { user: creator, amount: payer.amount + remainder } : payer)
    : [...payers, { user: creator, amount: remainder }];
}
