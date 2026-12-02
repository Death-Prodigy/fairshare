import { money } from './client-format.js';
import { createExpenseRequest, type ExpenseRequestHelpers } from './expense-request.js';
import { expensePayers } from './expense-payers.js';
import { scanReceipt } from './receipt-client.js';
import { createExpenseFormView } from './expense-view.js';
import { modes } from './expense-split-view.js';
import { split, type Share, type SplitMode, type ExpenseAmounts, type Item, type Conversion } from './ledger.js';

export { expenseList } from './expense-view.js';

export type ExpenseMode = SplitMode | 'itemized';
type Comment = { id: string; creatorId: string; text: string; mentions: string[] };
export type Expense = ExpenseAmounts & { id: string; creatorId: string; title: string; category: string; date: string; mode: ExpenseMode; participants: Share[]; items: Item[]; tax: number; tip: number; discount: number; receiptId: string | null; comments: Comment[]; revision: number; repeat: 'weekly' | 'monthly' | null; currency: string; accounting: ExpenseAmounts & { currency: string }; conversion: Conversion | null };

export type ExpenseFormGroup = {
  id: string;
  members: { id: string; name: string; active: boolean }[];
  defaultSplit: { mode: ExpenseMode; participants: Share[] } | null;
};

type FormHelpers = ExpenseRequestHelpers & {
  dialog: HTMLDialogElement;
  escape: (value: string) => string;
  plainAmount: (value: number, currency?: string) => string;
  currencyOptions: (selected: string) => string;
  today: () => string;
  openDialog: (title: string, content: string) => void;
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

  const { rememberOriginal, readPayers, submit } = createExpenseRequest({ request, minorUnits, render });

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
    rememberOriginal(form, expense);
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
