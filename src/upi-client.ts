import { escape, requiredLabel, validateFormFields } from './client-format.js';
import { repaymentAmount, submitRepayment } from './repayment-client.js';
import { renderUpiHandoff, type UpiHandoffInstructions } from './upi-handoff-client.js';
import type { PaymentMethod } from './upi.js';

export function openUpiForm(
  { from, to, name, amount, date, path }: {
    from: string; to: string; name: string; amount: string; date: string; path: string;
  },
  { openDialog, request, minorUnits, render }: Omit<Parameters<typeof submitRepayment>[3], 'request'> & {
    openDialog: (title: string, content: string) => HTMLDialogElement;
    request: <T>(path: string, method: string, payload: unknown, key?: string) => Promise<T>;
  }
) {
  const dialog = openDialog('Pay with UPI', `
    <form novalidate data-key="${crypto.randomUUID()}">
      <input type="hidden" name="from" value="${from}">
      <input type="hidden" name="to" value="${to}">
      <input type="hidden" name="currency" value="INR">
      <input type="hidden" name="date" value="${date}">
      <p class="payment-summary" data-payee>${escape(name)}</p>
      <label data-upi-amount>${requiredLabel('Repayment amount (INR)')}
        <input name="amount" inputmode="decimal" value="${amount}" required>
      </label>
      <div class="upi-instructions" hidden></div>
      <p class="error" id="upi-error" data-error role="alert" hidden></p>
      <div class="actions">
        <button class="primary">Show payment instructions</button>
        <button type="button" data-action="close-dialog">Cancel</button>
      </div>
    </form>`);
  const form = dialog.querySelector('form')!;
  const payee = form.querySelector<HTMLElement>('[data-payee]')!;
  const amountLabel = form.querySelector<HTMLElement>('[data-upi-amount]')!;
  const amountInput = form.elements.namedItem('amount') as HTMLInputElement;
  const panel = form.querySelector<HTMLElement>('.upi-instructions')!;
  const button = form.querySelector('button')!;
  const error = form.querySelector<HTMLElement>('[data-error]')!;

  function showInstructions(payment: UpiHandoffInstructions) {
    payee.textContent = payment.name + ' · ₹' + payment.amount;
    payee.classList.add('payment-details');
    amountInput.value = payment.amount;
    amountLabel.hidden = true;
    panel.hidden = false;
    renderUpiHandoff(panel, payment, {
      reference: form.dataset.key!.replaceAll('-', ''),
      async onSwitchMethod(method) {
        if (!button.disabled) await loadInstructions(method);
      },
      onChangeAmount() {
        if (button.disabled) return;
        payee.textContent = payment.name;
        payee.classList.remove('payment-details');
        amountLabel.hidden = false;
        amountInput.readOnly = false;
        panel.hidden = true;
        panel.replaceChildren();
        error.hidden = true;
        button.textContent = 'Show payment instructions';
        amountInput.focus();
      }
    });
    button.textContent = "I've paid";
    payee.tabIndex = -1;
    payee.focus();
  }

  async function loadInstructions(method?: PaymentMethod) {
    button.disabled = true;
    error.hidden = true;
    const switchButton = panel.querySelector<HTMLButtonElement>('[data-switch-method]');
    if (switchButton) switchButton.disabled = true;
    try {
      validateFormFields(form);
      const value = repaymentAmount(form, new FormData(form), minorUnits);
      amountInput.readOnly = true;
      const payment = await request<UpiHandoffInstructions | null>(path + '/upi-instructions', 'POST', {
        to, amount: value, currency: 'INR', method
      });
      if (!form.isConnected || !dialog.open) return;
      if (!payment) throw Error(method ? 'Ask ' + name + ' for their current payment details.'
        : 'Ask ' + name + ' for payment details, then use Record payment.');
      showInstructions(payment);
    } catch (reason) {
      error.textContent = (reason as Error).message;
      error.hidden = false;
    } finally {
      if (panel.hidden) amountInput.readOnly = false;
      if (switchButton) switchButton.disabled = false;
      button.disabled = false;
    }
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (button.disabled) return;
    if (panel.hidden) {
      await loadInstructions();
      return;
    }
    button.disabled = true;
    error.hidden = true;
    try {
      await submitRepayment(new FormData(form), path, form, { request, minorUnits, render });
      document.getElementById('settlement-heading')?.focus();
    } catch (reason) {
      error.textContent = (reason as Error).message;
      error.hidden = false;
    } finally {
      button.disabled = false;
    }
  });
}
