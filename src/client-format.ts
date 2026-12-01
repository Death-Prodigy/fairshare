const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escape = (value: string) => value.replace(/[&<>"']/g, character => entities[character]);
const currencies = Intl.supportedValuesOf('currency');
const currencyFormat = (currency: string) => new Intl.NumberFormat('en-IN', { style: 'currency', currency });
export const digits = (currency: string) => currencyFormat(currency).resolvedOptions().maximumFractionDigits!;
export const money = (value: number, currency = 'INR') => currencyFormat(currency).format(value / 10 ** digits(currency));
export const plainAmount = (value: number, currency = 'INR') => (value / 10 ** digits(currency)).toFixed(digits(currency));
export const currencyOptions = (selected: string, choices = currencies) => choices.map(code =>
  `<option value="${code}" ${code === selected ? 'selected' : ''}>${code}</option>`).join('');
export const formatDate = (date: string) => new Intl.DateTimeFormat('en-IN', {
  day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC'
}).format(new Date(date));

export const requiredMark = '<span class="required-mark" aria-hidden="true">*</span>';

export const requiredLabel = (caption: string) => `<span>${caption}&nbsp;${requiredMark}</span>`;

export function revealFieldError(form: HTMLFormElement, field: HTMLElement, message: string): never {
  for (let parent = field.parentElement; parent && parent !== form; parent = parent.parentElement) {
    if (parent instanceof HTMLDetailsElement) parent.open = true;
  }
  const alert = form.querySelector('[data-error]')!;
  (field.closest('label') ?? field).before(alert);
  field.setAttribute('aria-invalid', 'true');
  field.setAttribute('aria-errormessage', alert.id);
  field.focus();
  throw Error(message);
}

export function validateField<T>(form: HTMLFormElement, name: string, read: () => T): T {
  try {
    return read();
  } catch (error) {
    return revealFieldError(form, form.elements.namedItem(name) as HTMLElement, (error as Error).message);
  }
}

export function validateFormFields(form: HTMLFormElement) {
  form.querySelector('.actions')!.before(form.querySelector('[data-error]')!);
  for (const field of form.querySelectorAll('[aria-invalid]')) {
    field.removeAttribute('aria-invalid');
    field.removeAttribute('aria-errormessage');
  }
  const invalid = form.querySelector<HTMLInputElement>('input:invalid, select:invalid');
  if (invalid) revealFieldError(form, invalid, invalid.validationMessage);
}
