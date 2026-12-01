import type { Share, Transfer } from './ledger.ts';

export function simplifyDebt(balances: ReadonlyMap<string, number>): Transfer[] {
  const byAmount = (a: Share, b: Share) => b.amount - a.amount || a.user.localeCompare(b.user);
  const debtors: Share[] = [];
  const creditors: Share[] = [];
  for (const [user, amount] of balances) {
    if (amount < 0) debtors.push({ user, amount: -amount });
    if (amount > 0) creditors.push({ user, amount });
  }
  debtors.sort(byAmount);
  creditors.sort(byAmount);
  const suggestions: Transfer[] = [];
  let debtorIndex = 0;
  let creditorIndex = 0;
  while (debtorIndex < debtors.length && creditorIndex < creditors.length) {
    const debtor = debtors[debtorIndex];
    const creditor = creditors[creditorIndex];
    const amount = Math.min(debtor.amount, creditor.amount);
    suggestions.push({ from: debtor.user, to: creditor.user, amount });
    debtor.amount -= amount;
    creditor.amount -= amount;
    if (!debtor.amount) debtorIndex++;
    if (!creditor.amount) creditorIndex++;
  }
  return suggestions;
}
