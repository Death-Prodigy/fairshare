import { escape } from './client-format.js';
import { upiAppLink, type PaymentInstructions, type PaymentMethod } from './upi.js';

export type UpiHandoffInstructions = Extract<PaymentInstructions, { phone: string }>
  | (Extract<PaymentInstructions, { upiId: string }> & { qr: string });

const apps = new Map([
  ['any', 'Any UPI app'], ['google', 'Google Pay'], ['phonepe', 'PhonePe'], ['cred', 'CRED'], ['bhim', 'BHIM']
]);

export function renderUpiHandoff(
  panel: HTMLElement, payment: UpiHandoffInstructions,
  { reference, onSwitchMethod, onChangeAmount }: {
    reference: string;
    onSwitchMethod: (method: PaymentMethod) => Promise<void>;
    onChangeAmount: () => void;
  }
) {
  const platform = /Android/i.test(navigator.userAgent) ? 'android'
    : /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
      ? 'ios' : 'desktop';
  const explicit = 'upiId' in payment;
  panel.innerHTML = `
    <p class="upi-id">${escape(explicit ? payment.upiId : payment.phone)}</p>
    ${explicit ? '' : '<p class="hint">Pay by number in your UPI app only if this number is linked to UPI.</p>'}
    ${payment.alternate === 'upi-id' ? '<p class="hint">Number not found in your app?</p>' : ''}
    ${payment.alternate ? `<button type="button" data-switch-method>Use ${explicit ? 'phone' : 'UPI ID'} instead</button>`
      : explicit ? '' : '<p class="hint">This person has no saved UPI ID.</p>'}
    <p class="hint">Check the recipient in your payment app before paying.</p>
    ${explicit ? `${platform === 'desktop' ? '' : `<label>Payment app<select>${[...apps].map(([id, title]) =>
      `<option value="${id}">${title}</option>`).join('')}</select></label>
      <div class="actions" data-upi-launch></div>
      <p class="hint" data-upi-fallback></p>`}
    <details ${platform === 'desktop' ? 'open' : ''}>
      <summary>Scan UPI QR</summary>
      <p class="hint">Scan with a UPI app on another device.</p>
      <canvas class="upi-qr" role="img" aria-label="UPI payment QR"></canvas>
    </details>` : ''}
    <div class="actions">
      <button type="button" data-copy="recipient">Copy ${explicit ? 'UPI ID' : 'phone'}</button>
      <button type="button" data-copy="amount">Copy amount</button>
      <button type="button" data-change-amount>Change amount</button>
    </div>
    <p class="hint" role="status" data-copy-status hidden></p>
    <p class="hint">Record the payment here after you pay. Fairshare cannot verify it with your bank.</p>`;

  const alternate = payment.alternate;
  panel.querySelector('[data-switch-method]')?.addEventListener('click', async () => {
    if (alternate) await onSwitchMethod(alternate);
  });

  const select = panel.querySelector('select');
  const launch = panel.querySelector<HTMLElement>('[data-upi-launch]');
  const fallback = panel.querySelector('[data-upi-fallback]');
  if (explicit && select && launch && fallback) {
    const updateApp = () => {
      const uri = upiAppLink(payment, platform, select.value, reference);
      launch.replaceChildren();
      if (uri) {
        const link = document.createElement('a');
        link.className = 'button';
        link.href = uri;
        link.textContent = select.value === 'any' ? 'Open a UPI app' : 'Open ' + apps.get(select.value);
        launch.append(link);
      }
      fallback.textContent = uri ? 'If the app doesn’t open, scan the QR or copy the details.'
        : 'Copy the UPI ID and amount into your payment app.';
    };
    select.addEventListener('change', updateApp);
    updateApp();
  }

  if (explicit) {
    const canvas = panel.querySelector('canvas')!;
    const size = Math.sqrt(payment.qr.length);
    const scale = 4;
    const margin = 4;
    canvas.width = canvas.height = (size + margin * 2) * scale;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = '#000';
    for (let index = 0; index < payment.qr.length; index++) {
      if (payment.qr[index] === '1') {
        context.fillRect((index % size + margin) * scale, (Math.floor(index / size) + margin) * scale, scale, scale);
      }
    }
  }

  const status = panel.querySelector<HTMLElement>('[data-copy-status]')!;
  for (const copy of panel.querySelectorAll<HTMLButtonElement>('[data-copy]')) {
    copy.addEventListener('click', async () => {
      const recipient = copy.dataset.copy === 'recipient';
      const value = recipient ? (explicit ? payment.upiId : payment.phone) : payment.amount;
      try {
        await navigator.clipboard.writeText(value);
        status.textContent = recipient ? (explicit ? 'UPI ID copied.' : 'Phone copied.') : 'Amount copied.';
      } catch {
        status.textContent = 'Select and copy the payment details above.';
      }
      status.hidden = false;
    });
  }
  panel.querySelector('[data-change-amount]')!.addEventListener('click', onChangeAmount);
}
