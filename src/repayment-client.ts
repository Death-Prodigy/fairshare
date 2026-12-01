import { formatDate, money, requiredLabel, validateField, validateFormFields } from './client-format.js';
import type { Transfer } from './ledger.js';

type RepaymentMember = { id: string; name: string; active: boolean };

type FormHelpers = {
  escape: (value: string) => string;
  currencyOptions: (selected: string) => string;
  plainAmount: (value: number, currency: string) => string;
  today: () => string;
  minorUnits: (value: string, signed: boolean, currency: string) => number;
  openDialog: (title: string, content: string) => HTMLDialogElement;
};

export function openRepaymentForm(
  members: RepaymentMember[], ledgerCurrency: string, accountId: string,
  { escape, currencyOptions, plainAmount, today, minorUnits, openDialog }: FormHelpers,
  suggestion?: Transfer
) {
  const options = (selected?: string) => members.map(member =>
    `<option value="${member.id}" ${member.id === selected ? 'selected' : ''}>${escape(member.name)}${member.active ? '' : ' (former member)'}</option>`).join('');
  const recipient = `<label>${requiredLabel('Paid to')}<select name="to" aria-label="Paid to" required>
    <option value="">Choose a person</option>${options(suggestion?.to)}</select></label>`;
  const amount = `<label>${requiredLabel('Repayment amount')}
    <input name="amount" inputmode="decimal" value="${suggestion ? plainAmount(suggestion.amount, ledgerCurrency) : ''}" required></label>`;
  const dialog = openDialog(suggestion ? 'Confirm repayment' : 'Record repayment', `
    <form novalidate data-form="repayment" data-key="${crypto.randomUUID()}" ${suggestion ? 'data-suggested' : ''}>
      <p>Record a payment made outside Fairshare.</p>
      ${suggestion ? '<p class="payment-summary" data-payment-summary></p>' : recipient + amount}
      <p class="hint" data-payment-date></p>
      <details class="form-options"><summary>Change details</summary>
        <label>${requiredLabel('Paid by')}<select name="from" aria-label="Paid by" required>${options(suggestion?.from ?? accountId)}</select></label>
        ${suggestion ? recipient + amount : ''}
        <div class="form-pair">
          <label>Repayment currency<select name="currency">${currencyOptions(ledgerCurrency)}</select></label>
          <label>${requiredLabel('Date')}<input type="date" name="date" min="0001-01-01" max="9999-12-31" value="${today()}" required></label>
        </div>
      </details>
      <p id="repayment-error" class="error" data-error role="alert" hidden></p>
      <div class="actions"><button class="primary">${suggestion ? 'Confirm payment' : 'Save repayment'}</button><button type="button" data-action="close-dialog">Cancel</button></div>
    </form>`);
  const form = dialog.querySelector('form')!;
  const update = () => {
    const data = new FormData(form);
    const currency = String(data.get('currency'));
    const dateField = form.elements.namedItem('date') as HTMLInputElement;
    const date = dateField.validity.valid ? dateField.value : '';
    const person = (field: string) => members.find(member => member.id === data.get(field))?.name;
    const payer = person('from');
    const summary = form.querySelector<HTMLElement>('[data-payment-summary]');
    if (summary) {
      try {
        const amount = minorUnits(String(data.get('amount')), false, currency);
        if (!amount || !person('to') || data.get('from') === data.get('to')) throw Error();
        summary.textContent = `${payer} pays ${person('to')} ${money(amount, currency)}`;
      } catch {
        summary.textContent = 'Check payment details.';
      }
    }
    const details = [currency, date && formatDate(date)];
    if (!summary) details.unshift(data.get('from') === accountId ? 'Paid by you' : 'Paid by ' + payer);
    form.querySelector('[data-payment-date]')!.textContent = details.filter(Boolean).join(' · ');
  };
  form.addEventListener('input', update);
  update();
}

export function repaymentAmount(form: HTMLFormElement, data: FormData, minorUnits: FormHelpers['minorUnits']) {
  return validateField(form, 'amount', () => {
    const value = minorUnits(String(data.get('amount')), false, String(data.get('currency')));
    if (!value) throw Error('Enter a positive repayment amount.');
    return value;
  });
}

export async function submitRepayment(
  data: FormData, groupPath: string, form: HTMLFormElement,
  { request, minorUnits, render }: {
    request: (path: string, method: string, payload: unknown, key?: string) => Promise<unknown>;
    minorUnits: (value: string, signed: boolean, currency: string) => number;
    render: () => Promise<void>;
  }
) {
  validateFormFields(form);
  const amount = repaymentAmount(form, data, minorUnits);
  validateField(form, 'to', () => {
    if (data.get('from') === data.get('to')) throw Error('Choose two different people.');
  });
  await request(groupPath + '/repayments', 'POST', { ...Object.fromEntries(data), amount }, form.dataset.key);
  await render();
}
