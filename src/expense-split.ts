import { itemizedSplit, split, type Item, type Share, type SplitMode } from './ledger.ts';
import { expensePayers } from './expense-payers.ts';
import { RequestError } from './request-error.ts';

type ExpenseSplit = {
  total: number;
  mode: SplitMode | 'itemized';
  payers: Share[];
  participants: Share[];
  items: Item[];
  tax: number;
  tip: number;
  discount: number;
};

export function validateExpenseSplit({ total, mode, payers, participants, items, tax, tip, discount }: ExpenseSplit): Share[] {
  try {
    expensePayers(total, payers);
    return mode === 'itemized'
      ? itemizedSplit(total, items, tax, tip, discount)
      : split(total, mode, participants);
  } catch (error) {
    throw new RequestError(400, (error as Error).message);
  }
}
