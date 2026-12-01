import { parse } from 'csv-parse/sync';
import { stringify } from 'csv-stringify/sync';
import { minorDigits, sumAmounts, type ExpenseAmounts, type Share, type Transfer } from './ledger.js';

type Person = { id: string; name: string; active: boolean };
type AccountingExpense = ExpenseAmounts & { currency: string };
export type ReportExpense = { id: string; title: string; date: string; category: string; accounting: AccountingExpense };
type ReportRepayment = { date: string; accounting: Transfer & { currency: string } };
export type Filters = { currency: string; q?: string; category?: string; person?: string; from?: string; to?: string };
type Totals = { paid: number; share: number };
type Bucket = Totals & { name: string };

function inRange(date: string, { from, to }: Filters) {
  return (!from || date >= from) && (!to || date <= to);
}

export function matchingExpenses(expenses: ReportExpense[], filters: Filters) {
  const query = filters.q?.trim().toLowerCase();
  return expenses.filter(entry => entry.accounting.currency === filters.currency && inRange(entry.date, filters) &&
    (!filters.category || entry.category === filters.category) &&
    (!query || entry.title.toLowerCase().includes(query)) &&
    (!filters.person || [...entry.accounting.payers, ...entry.accounting.allocations].some(share => share.user === filters.person)));
}

export function spendingReport(
  expenses: ReportExpense[], repayments: ReportRepayment[], members: Person[],
  balances: Record<string, number>, filters: Filters, viewer: string
) {
  const filtered = matchingExpenses(expenses, { ...filters, person: undefined });
  const perPerson = new Map(members.map(person => [person.id, { ...person, paid: 0, share: 0, sent: 0, received: 0,
    outstanding: balances[person.id] ?? 0 }]));
  const byCategory = new Map<string, Bucket>();
  const byMonth = new Map<string, Bucket>();
  let paid = 0;
  let share = 0;
  let repaid = 0;
  const add = (buckets: Map<string, Bucket>, name: string, amountPaid: number, amountShare: number) => {
    const bucket = buckets.get(name) ?? { name, paid: 0, share: 0 };
    bucket.paid += amountPaid;
    bucket.share += amountShare;
    buckets.set(name, bucket);
  };
  for (const entry of filtered) {
    const { payers, allocations } = entry.accounting;
    for (const allocation of payers) perPerson.get(allocation.user)!.paid += allocation.amount;
    for (const allocation of allocations) perPerson.get(allocation.user)!.share += allocation.amount;
    paid += sumAmounts(payers);
    share += sumAmounts(allocations);
    const selectedPaid = sumAmounts(filters.person ? payers.filter(row => row.user === filters.person) : payers);
    const selectedShare = sumAmounts(filters.person ? allocations.filter(row => row.user === filters.person) : allocations);
    if (selectedPaid || selectedShare || !filters.person) {
      add(byCategory, entry.category, selectedPaid, selectedShare);
      add(byMonth, entry.date.slice(0, 7), selectedPaid, selectedShare);
    }
  }
  for (const entry of repayments) {
    const { from, to, amount, currency } = entry.accounting;
    if (currency !== filters.currency || !inRange(entry.date, filters)) continue;
    perPerson.get(from)!.sent += amount;
    perPerson.get(to)!.received += amount;
    repaid += amount;
  }
  const percent = (value: number, total: number) => total ? value * 100 / total : 0;
  const people = [...perPerson.values()].map(person => ({
    ...person, paidPercent: percent(person.paid, paid), sharePercent: percent(person.share, share)
  })).filter(person => !filters.person || filters.person === person.id);
  const person = filters.person ? people[0] : undefined;
  const entries = matchingExpenses(filtered, filters);
  const groupSpending = entries.reduce((sum, entry) => sum + entry.accounting.total, 0);
  const yourShare = entries.reduce((sum, entry) =>
    sum + (entry.accounting.allocations.find(row => row.user === viewer)?.amount ?? 0), 0);
  return {
    spending: { group: groupSpending, yours: yourShare, percent: groupSpending ? yourShare * 100 / groupSpending : null },
    totalPaid: person?.paid ?? paid, totalShare: person?.share ?? share, repaid: person ? person.sent : repaid,
    outstanding: person?.outstanding ?? Object.values(balances).reduce((total, balance) => total + Math.max(0, balance), 0),
    people, categories: [...byCategory.values()].sort((a, b) => a.name.localeCompare(b.name)),
    months: [...byMonth.values()].sort((a, b) => a.name.localeCompare(b.name)),
    entries: entries.map(({ id, title, category, date, accounting }) => ({
      id, title, category, date, paid: filters.person ? sumAmounts(accounting.payers.filter(row => row.user === filters.person)) : accounting.total,
      share: filters.person ? sumAmounts(accounting.allocations.filter(row => row.user === filters.person)) : accounting.total
    }))
  };
}

const columns = ['date', 'title', 'total', 'currency', 'category', 'payers', 'shares'];
const textAmount = (amount: number, currency: string) => (amount / 10 ** minorDigits(currency)).toFixed(minorDigits(currency));
const safeCell = (value: string) => /^[=+\-@\t\r]/.test(value) ? "'" + value : value;
const readCell = (value: string) => /^'[=+\-@\t\r]/.test(value) ? value.slice(1) : value;

export function expensesCsv(expenses: ReportExpense[], members: Person[]) {
  const nameById = new Map(members.map(person => [person.id, person.name]));
  const countByName = new Map<string, number>();
  for (const { name } of members) countByName.set(name, (countByName.get(name) ?? 0) + 1);
  function people(shares: Share[], currency: string) {
    return JSON.stringify(shares.map(({ user, amount }) => {
      const name = nameById.get(user)!;
      return { person: countByName.get(name) === 1 ? name : user, amount: textAmount(amount, currency) };
    }));
  }
  return stringify(expenses.map(entry => {
    const { total, currency, payers, allocations } = entry.accounting;
    return [entry.date, safeCell(entry.title), textAmount(total, currency), currency, safeCell(entry.category),
      people(payers.filter(payer => payer.amount !== 0), currency), people(allocations, currency)];
  }), { header: true, columns });
}

export function csvRows(input: string): Record<string, string>[] {
  return parse(input, {
    bom: true, skip_empty_lines: true,
    columns: (header: string[]) => {
      if (!columns.every(column => header.includes(column))) throw Error('Use the columns from a Fairshare CSV export.');
      if (header.length !== columns.length) throw Error('Use the columns from a Fairshare CSV export.');
      return header;
    }
  });
}

export function csvDraft(row: Record<string, string>, members: Person[], currencies: string[]) {
  const currency = row.currency.trim().toUpperCase();
  if (!currencies.includes(currency)) throw Error('Choose a valid currency code.');
  const digits = minorDigits(currency);
  function amount(text: unknown) {
    if (typeof text !== 'string') throw Error('Enter a valid amount.');
    const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text.trim());
    const fraction = match?.[3] ?? '';
    if (!match || fraction.length > digits) throw Error('Enter a valid amount.');
    const absolute = Number(match[2]) * 10 ** digits + Number(fraction.padEnd(digits, '0'));
    if (absolute > 2_147_483_647) throw Error('Enter an amount within the ledger limit.');
    return match[1] ? -absolute : absolute;
  }
  function people(text: string) {
    let values: unknown;
    try { values = JSON.parse(text); } catch { throw Error('Use the payer and share format from a Fairshare export.'); }
    if (!Array.isArray(values)) throw Error('Use the payer and share format from a Fairshare export.');
    return values.map(value => {
      const matches = members.filter(member => member.active && (member.id === value?.person || member.name === value?.person));
      if (matches.length !== 1) throw Error('Use a unique active member name for each payer or share.');
      return { user: matches[0].id, amount: amount(value.amount) };
    });
  }
  return { date: row.date, title: readCell(row.title), category: readCell(row.category), total: amount(row.total), currency,
    mode: 'exact', payers: people(row.payers), participants: people(row.shares) };
}
