import { money, revealFieldError, validateField, validateFormFields } from './client-format.js';
import { expensePayers } from './expense-payers.js';
import { scanReceipt } from './receipt-client.js';
import { createExpenseFormView } from './expense-view.js';
import { modes } from './expense-split-view.js';
import { split, itemizedSplit, type Share, type SplitMode, type ExpenseAmounts, type Item, type Conversion } from './ledger.js';

export { expenseList } from './expense-view.js';

export type ExpenseMode = SplitMode | 'itemized';
type Comment = { id: string; creatorId: string; text: string; mentions: string[] };
export type Expense = ExpenseAmounts & { id: string; creatorId: string; title: string; category: string; date: string; mode: ExpenseMode; participants: Share[]; items: Item[]; tax: number; tip: number; discount: number; receiptId: string | null; comments: Comment[]; revision: number; repeat: 'weekly' | 'monthly' | null; currency: string; accounting: ExpenseAmounts & { currency: string }; conversion: Conversion | null };

export type ExpenseFormGroup = {
  id: string;
  members: { id: string; name: string; active: boolean }[];
  defaultSplit: { mode: ExpenseMode; participants: Share[] } | null;
};

type FormHelpers = {
  dialog: HTMLDialogElement;
  escape: (value: string) => string;
  plainAmount: (value: number, currency?: string) => string;
  currencyOptions: (selected: string) => string;
  today: () => string;
  openDialog: (title: string, content: string) => void;
  request: <T>(path: string, method: string, payload: unknown, key?: string) => Promise<T>;
  minorUnits: (value: string, signed: boolean, currency: string) => number;
  render: () => Promise<void>;
};

function splitFields(form: HTMLFormElement) {
  const data = new FormData(form);
  const mode = data.get('mode') as ExpenseMode;
  const currency = String(data.get('currency'));
  const itemized = mode === 'itemized';
  const items = form.querySelector<HTMLFieldSetElement>('[data-items]')!;
  const participants = form.querySelector<HTMLFieldSetElement>('[data-participants]')!;
  items.hidden = items.disabled = !itemized;
  participants.hidden = participants.disabled = itemized;
  const hint = form.querySelector<HTMLElement>('#split-hint')!;
  hint.hidden = mode === 'equal';
  hint.textContent = {
    equal: '',
    exact: 'Choose participants and enter the amount each owes.',
    percentage: 'Choose participants and enter percentages that add up to 100%.',
    shares: 'Choose participants and enter positive whole units, such as 2 and 1.',
    adjustment: 'Enter how much each share should increase or decrease.',
    itemized: ''
  }[mode];
  for (const input of form.querySelectorAll<HTMLInputElement>('[data-share]')) {
    input.hidden = itemized || mode === 'equal' || !data.has('included:' + input.name.slice(6));
    const field = input.closest('label')!;
    field.hidden = input.hidden;
    input.disabled = input.hidden;
    input.required = !input.hidden;
    const unit = mode === 'percentage' ? '%' : mode === 'shares' ? 'Units' : currency;
    field.querySelector('[data-share-unit]')!.textContent = unit;
    input.setAttribute('aria-label', input.dataset.share + ' (' + unit + ')');
    input.inputMode = mode === 'shares' ? 'numeric' : 'decimal';
  }
}

export function createExpenseForm({
  dialog, escape, plainAmount, currencyOptions, today, openDialog, request, minorUnits, render
}: FormHelpers) {
  const { itemRow, renderExpenseForm } = createExpenseFormView({ escape, plainAmount, currencyOptions, today });

  let original: { expense: Expense; fields: string } | undefined;

  function expenseFields(data: FormData) {
    return JSON.stringify([...data].filter(([name]) => name !== 'title' && name !== 'receipt-image'));
  }

  function open(group: ExpenseFormGroup, ledgerCurrency: string, creator: string, expense?: Expense) {
    openDialog(expense ? 'Edit expense' : 'Add expense', renderExpenseForm(group, ledgerCurrency, expense));
    const form = dialog.querySelector('form')!;
    const mode = form.elements.namedItem('mode') as HTMLSelectElement;
    const savedMode = mode.value;
    const fixedSplit = !expense && (savedMode === 'exact' || savedMode === 'adjustment') ? group.defaultSplit : null;
    let splitChanged = false;
    const update = () => {
      const data = new FormData(form);
      if (fixedSplit && !splitChanged) {
        mode.value = savedMode;
        const total = String(data.get('total')).trim();
        if (total) {
          try {
            const currency = String(data.get('currency'));
            if (currency !== ledgerCurrency) {
              mode.value = 'equal';
            } else {
              split(minorUnits(total, true, currency), savedMode as SplitMode, fixedSplit.participants);
            }
          } catch {
            mode.value = 'equal';
          }
        }
      }
      splitFields(form);
      updateSummary(form, group, creator, Boolean(expense));
    };
    form.addEventListener('input', event => {
      const { name } = event.target as HTMLInputElement;
      if (name === 'mode' || name.startsWith('included:') || name.startsWith('share:')) splitChanged = true;
      if (['mode', 'total', 'currency'].includes(name) || name.startsWith('paid:') || name.startsWith('included:')) update();
    });
    form.addEventListener('receipt-scanned', () => {
      splitChanged = true;
      update();
      form.querySelector<HTMLDetailsElement>('[data-change-split]')!.open = true;
    });
    update();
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

  function updateSummary(element: HTMLFormElement, group: ExpenseFormGroup, creator: string, edit: boolean) {
    const data = new FormData(element);
    const currency = String(data.get('currency'));
    element.querySelector('#expense-currency-note')!.textContent = currency;
    const mode = data.get('mode') as ExpenseMode;
    const count = group.members.filter(member => data.has('included:' + member.id)).length;
    const splitText = mode === 'equal' ? count ? `Split equally with ${count} ${count === 1 ? 'person' : 'people'}` : 'No participants'
      : mode === 'itemized' ? 'Split by item' : `${modes[mode]} split with ${count} ${count === 1 ? 'person' : 'people'}`;
    const summary = element.querySelector<HTMLElement>('[data-expense-summary]')!;
    const payment = element.querySelector<HTMLElement>('[data-payer-summary]')!;
    let payerText = edit ? 'Check payers' : 'Paid by you';
    payment.hidden = true;
    try {
      const total = String(data.get('total')).trim();
      const entered = readPayers(data, group, currency);
      if (total) {
        const value = minorUnits(total, true, currency);
        const payers = expensePayers(value, entered, edit ? undefined : creator);
        const name = (id: string) => id === creator ? 'you' : group.members.find(member => member.id === id)!.name;
        const action = value < 0 ? 'Refund to' : 'Paid by';
        payerText = `${action} ${payers.length === 1 ? name(payers[0].user) : payers.length + ' people'}`;
        payment.textContent = payers.map(({ user, amount }) => {
          const verb = amount < 0 ? 'receive' : 'pay';
          return (user === creator ? 'You' : name(user)) + ' ' + verb + (user === creator ? '' : 's') + ' ' + money(Math.abs(amount), currency);
        }).join(' · ');
        payment.hidden = false;
      }
    } catch {
      payerText = 'Check payers';
    }
    summary.textContent = payerText + ' · ' + splitText;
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

  function scan(button: HTMLButtonElement, group: ExpenseFormGroup) {
    return scanReceipt(button, group.id, {
      upload: (path, payload) => request(path, 'POST', payload),
      plainAmount,
      itemRow: item => itemRow(group, item),
      splitFields: form => form.dispatchEvent(new Event('receipt-scanned'))
    });
  }

  function addItem(group: ExpenseFormGroup) {
    dialog.querySelector('[data-item-list]')!.insertAdjacentHTML('beforeend', itemRow(group));
    [...dialog.querySelectorAll<HTMLInputElement>('[name="item-title"]')].at(-1)?.focus();
  }

  function removeItem(target: HTMLElement) {
    target.closest('[data-item]')!.remove();
    dialog.querySelector<HTMLButtonElement>('[data-action="add-item"]')!.focus();
  }

  return { open, submit, scan, addItem, removeItem };
}
