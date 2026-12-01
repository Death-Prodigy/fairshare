import { sumAmounts, type ExpenseAmounts, type Share } from './ledger.ts';

export const supportedCurrencies = Intl.supportedValuesOf('currency');

export function minorDigits(currency: string) {
  return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits!;
}

export const ratePattern = /^\d{1,9}(?:\.\d{1,12})?$/;

function conversionRatio(from: string, to: string, rate: string) {
  if (!ratePattern.test(rate)) throw Error('Enter a positive decimal exchange rate.');
  const [whole, fraction = ''] = rate.split('.');
  const numerator = BigInt(whole + fraction) * 10n ** BigInt(minorDigits(to));
  if (!numerator) throw Error('Enter a positive decimal exchange rate.');
  return { numerator, denominator: 10n ** BigInt(fraction.length + minorDigits(from)) };
}

function convertedTotal(amount: number, numerator: bigint, denominator: bigint) {
  const scaled = BigInt(Math.abs(amount)) * numerator;
  const rounded = (scaled + denominator / 2n) / denominator;
  if (rounded > 2_147_483_647n) throw Error('The converted amount exceeds the ledger limit.');
  return Number(rounded);
}

export function convertAmount(amount: number, from: string, to: string, rate: string) {
  const { numerator, denominator } = conversionRatio(from, to, rate);
  return Math.sign(amount) * convertedTotal(amount, numerator, denominator) || 0;
}

export function convertExpense(expense: ExpenseAmounts, from: string, to: string, rate: string): ExpenseAmounts {
  const { numerator, denominator } = conversionRatio(from, to, rate);
  const absolute = convertedTotal(expense.total, numerator, denominator);
  const sign = Math.sign(expense.total);
  function convertShares(shares: Share[]) {
    const converted = shares.map(({ user, amount }) => {
      const scaled = BigInt(Math.abs(amount)) * numerator;
      return { user, amount: Number(scaled / denominator), remainder: scaled % denominator };
    });
    let units = absolute - sumAmounts(converted);
    converted.sort((a, b) => a.remainder === b.remainder ? a.user.localeCompare(b.user) : a.remainder > b.remainder ? -1 : 1);
    for (const share of converted) if (units-- > 0) share.amount++;
    return converted.sort((a, b) => a.user.localeCompare(b.user))
      .map(({ user, amount }) => ({ user, amount: sign * amount || 0 }));
  }
  return { total: sign * absolute || 0, payers: convertShares(expense.payers), allocations: convertShares(expense.allocations) };
}

export type Conversion = { id: string; from: string; to: string; rate: string; source: string; date: string };
