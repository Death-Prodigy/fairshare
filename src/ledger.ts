import { simplifyDebt } from './debt-simplification.ts';

export { convertAmount, convertExpense, minorDigits, ratePattern, supportedCurrencies, type Conversion } from './currency-conversion.ts';

export type Share = { user: string; amount: number };
export type SplitMode = 'equal' | 'exact' | 'percentage' | 'shares' | 'adjustment';
export type Transfer = { from: string; to: string; amount: number };
export type ExpenseAmounts = { total: number; payers: Share[]; allocations: Share[] };

export function sumAmounts(shares: Share[]) {
  return shares.reduce((total, share) => total + share.amount, 0);
}

export function split(total: number, mode: SplitMode, participants: Share[]): Share[] {
  if (!Number.isSafeInteger(total) || !total) throw Error('Enter a nonzero total.');
  if (total < 0) {
    const inputs = mode === 'exact' || mode === 'adjustment'
      ? participants.map(({ user, amount }) => ({ user, amount: -amount }))
      : participants;
    return split(-total, mode, inputs).map(({ user, amount }) => ({ user, amount: -amount || 0 }));
  }
  if (!participants.length) throw Error('Choose at least one participant.');
  if (new Set(participants.map(({ user }) => user)).size !== participants.length) {
    throw Error('Choose each participant once.');
  }
  const sorted = participants.toSorted((a, b) => a.user < b.user ? -1 : a.user > b.user ? 1 : 0);
  if (sorted.some(({ amount }) => !Number.isSafeInteger(amount) || (mode !== 'adjustment' && amount < 0))) {
    throw Error('Enter valid split values.');
  }
  const entered = sorted.reduce((sum, { amount }) => sum + BigInt(amount), 0n);
  if (mode === 'adjustment') {
    const base = BigInt(total) - entered;
    if (base < 0n || base > BigInt(Number.MAX_SAFE_INTEGER)) throw Error('Check the total adjustments.');
    const adjusted = base ? split(Number(base), 'equal', sorted.map(({ user }) => ({ user, amount: 0 })))
      : sorted.map(({ user }) => ({ user, amount: 0 }));
    for (const [index, share] of adjusted.entries()) {
      share.amount += sorted[index].amount;
      if (share.amount < 0) throw Error('Adjustments cannot leave a negative share.');
    }
    return adjusted;
  }
  if (mode === 'exact') {
    if (entered !== BigInt(total)) throw Error('Exact shares must add up to the total.');
    return sorted;
  }
  if (mode === 'percentage' && entered !== 10000n) throw Error('Percentages must add up to 100%.');
  if (mode === 'shares' && sorted.some(({ amount }) => amount < 1)) throw Error('Enter positive whole shares.');
  const divisor = mode === 'equal' ? BigInt(sorted.length) : entered;
  const ranked = sorted.map(({ user, amount }, order) => {
    const numerator = BigInt(total) * (mode === 'equal' ? 1n : BigInt(amount));
    return { user, amount: Number(numerator / divisor), remainder: numerator % divisor, order };
  }).sort((a, b) => a.remainder === b.remainder ? a.order - b.order : a.remainder > b.remainder ? -1 : 1);
  const missing = total - sumAmounts(ranked);
  for (let i = 0; i < missing; i++) ranked[i].amount++;
  return ranked.sort((a, b) => a.order - b.order).map(({ user, amount }) => ({ user, amount }));
}

export type Item = { title: string; amount: number; users: string[] };

export function itemizedSplit(total: number, items: Item[], tax: number, tip: number, discount: number): Share[] {
  const amounts = new Map<string, number>();
  for (const item of items) {
    for (const { user, amount } of split(item.amount, 'equal', item.users.map(user => ({ user, amount: 0 })))) {
      amounts.set(user, (amounts.get(user) ?? 0) + amount);
    }
  }
  const base = [...amounts].map(([user, amount]) => ({ user, amount }));
  const subtotal = sumAmounts(base);
  const extra = tax + tip - discount;
  if (!subtotal || Math.abs(total) !== subtotal + extra) throw Error('Items and charges must add up to the total.');
  const charges = extra ? new Map(split(extra, 'shares', base.filter(share => share.amount > 0))
    .map(({ user, amount }) => [user, amount])) : new Map<string, number>();
  return base.sort((a, b) => a.user.localeCompare(b.user)).map(({ user, amount }) => ({
    user, amount: Math.sign(total) * (amount + (charges.get(user) ?? 0)) || 0
  }));
}

export function ledger(members: string[], expenses: ExpenseAmounts[], repayments: Transfer[]) {
  const balances = new Map(members.map(user => [user, 0]));
  const add = (user: string, amount: number) => balances.set(user, (balances.get(user) ?? 0) + amount);
  let spending = 0;
  for (const expense of expenses) {
    spending += expense.total;
    for (const { user, amount } of expense.payers) add(user, amount);
    for (const { user, amount } of expense.allocations) add(user, -amount);
  }
  for (const { from, to, amount } of repayments) {
    add(from, amount);
    add(to, -amount);
  }
  return { balances: Object.fromEntries(balances), spending, suggestions: simplifyDebt(balances) };
}

export function currencyLedgers(
  members: string[], base: string,
  expenses: (ExpenseAmounts & { currency: string })[], repayments: (Transfer & { currency: string })[]
) {
  const currencies = [...new Set([base, ...expenses.map(entry => entry.currency), ...repayments.map(entry => entry.currency)])];
  return Object.fromEntries(currencies.map(currency => [
    currency, ledger(members, expenses.filter(entry => entry.currency === currency), repayments.filter(entry => entry.currency === currency))
  ]));
}
