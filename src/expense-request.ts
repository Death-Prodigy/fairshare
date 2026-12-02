import { revealFieldError, validateField, validateFormFields } from './client-format.js';
import type { Expense, ExpenseFormGroup, ExpenseMode } from './expense-client.js';
import { expensePayers } from './expense-payers.js';
import { itemizedSplit, split, type Share, type SplitMode } from './ledger.js';

export type ExpenseRequestHelpers = {
  request: <T>(path: string, method: string, payload: unknown, key?: string) => Promise<T>;
  minorUnits: (value: string, signed: boolean, currency: string) => number;
  render: () => Promise<void>;
};

export function createExpenseRequest({ request, minorUnits, render }: ExpenseRequestHelpers) {
  let original: { expense: Expense; fields: string } | undefined;

  function expenseFields(data: FormData) {
    return JSON.stringify([...data].filter(([name]) => name !== 'title' && name !== 'receipt-image'));
  }

  function rememberOriginal(form: HTMLFormElement, expense?: Expense) {
    original = expense ? { expense, fields: expenseFields(new FormData(form)) } : undefined;
  }

  function readPayers(data: FormData, group: ExpenseFormGroup, currency: string, form?: HTMLFormElement): Share[] {
    return group.members.flatMap(({ id: user }) => {
      const name = 'paid:' + user;
      const paid = String(data.get(name) ?? '').trim();
      if (!paid) return [];
      const read = () => minorUnits(paid, true, currency);
      const amount = form ? validateField(form, name, read) : read();
      return amount ? [{ user, amount }] : [];
    });
  }

  function expensePayload(data: FormData, group: ExpenseFormGroup, form: HTMLFormElement, creator: string) {
    const title = validateField(form, 'title', () => {
      const value = String(data.get('title')).trim();
      if (!value) throw Error('Enter an expense name.');
      return value;
    });
    if (original && original.fields === expenseFields(data)) {
      const { category, date, total, currency, mode, payers, participants, receiptId, items, tax, tip, discount, revision, repeat } = original.expense;
      return { title, category, date, total, currency, mode, payers, participants, receiptId, items, tax, tip, discount, revision, repeat };
    }
    const mode = data.get('mode') as ExpenseMode;
    const currency = String(data.get('currency'));
    const readAmount = (name: string, signed = false, unit = currency, value = String(data.get(name))) =>
      validateField(form, name, () => minorUnits(value, signed, unit));
    const total = validateField(form, 'total', () => {
      const value = minorUnits(String(data.get('total')), true, currency);
      if (!value) throw Error('Enter a nonzero total.');
      return value;
    });
    const payers = readPayers(data, group, currency, form);
    const payer = payers.find(({ amount }) => Math.sign(amount) !== Math.sign(total)) ?? payers[0];
    const payerField = payer ? 'paid:' + payer.user : form.querySelector<HTMLInputElement>('[name^="paid:"]')!.name;
    validateField(form, payerField, () => expensePayers(total, payers, form.dataset.id ? undefined : creator));
    const participants: Share[] = [];
    for (const { id: user } of group.members) {
      if (!data.has('included:' + user)) continue;
      const name = 'share:' + user;
      const share = String(data.get(name)).trim();
      const amount = mode === 'equal' ? 1 : mode === 'shares' ? validateField(form, name, () => {
        if (!/^\d+$/.test(share) || !Number(share) || Number(share) > 2_147_483_647) throw Error('Enter positive whole shares.');
        return Number(share);
      }) : readAmount(name, mode !== 'percentage', mode === 'percentage' ? 'INR' : currency);
      participants.push({ user, amount });
    }
    const itemization = mode === 'itemized' ? {
      items: [...form.querySelectorAll('[data-item]')].map(row => {
        const title = row.querySelector<HTMLInputElement>('[name="item-title"]')!;
        const amount = row.querySelector<HTMLInputElement>('[name="item-amount"]')!;
        const users = [...row.querySelectorAll<HTMLInputElement>('[name="item-user"]:checked')].map(input => input.value);
        if (!title.value.trim()) revealFieldError(form, title, 'Enter an item name.');
        if (!users.length) revealFieldError(form, row.querySelector('[name="item-user"]')!, 'Choose who shares this item.');
        let value: number;
        try {
          value = minorUnits(amount.value, false, currency);
          if (!value) throw Error('Enter a positive item amount.');
        } catch (error) {
          revealFieldError(form, amount, (error as Error).message);
        }
        return { title: title.value.trim(), users, amount: value };
      }),
      tax: readAmount('tax', false, currency, String(data.get('tax') || '0')),
      tip: readAmount('tip', false, currency, String(data.get('tip') || '0')),
      discount: readAmount('discount', false, currency, String(data.get('discount') || '0'))
    } : null;
    const firstParticipant = form.querySelector<HTMLInputElement>('[name^="included:"]');
    const splitField = participants.length && mode !== 'equal' ? 'share:' + participants[0].user
      : itemization ? 'mode' : firstParticipant?.name ?? 'mode';
    validateField(form, splitField, () => itemization
      ? itemizedSplit(total, itemization.items, itemization.tax, itemization.tip, itemization.discount)
      : split(total, mode as SplitMode, participants));
    return { title, category: String(data.get('category')).trim() || undefined, date: data.get('date'), total, currency,
      mode, payers, participants, receiptId: data.get('receiptId') || null, ...itemization,
      revision: data.has('revision') ? Number(data.get('revision')) : undefined,
      repeat: data.has('repeat') ? data.get('repeat') || null : undefined };
  }

  async function submit(data: FormData, group: ExpenseFormGroup, form: HTMLFormElement, creator: string) {
    validateFormFields(form);
    const id = form.dataset.id;
    const path = '/groups/' + group.id + '/expenses';
    await request(path + (id ? '/' + id : ''), id ? 'PATCH' : 'POST', expensePayload(data, group, form, creator), form.dataset.key);
    await render();
  }

  return { rememberOriginal, readPayers, submit };
}
