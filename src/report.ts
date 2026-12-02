import { parse } from 'csv-parse/sync';
import { stringify } from 'csv-stringify/sync';
import { minorDigits, type Share } from './ledger.ts';
import type { Person, ReportExpense } from './report-totals.ts';

export { matchingExpenses, spendingReport, type Filters, type ReportExpense } from './report-totals.ts';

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
