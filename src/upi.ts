const androidPackages: ReadonlyMap<string, string> = new Map([
  ['google', 'com.google.android.apps.nbu.paisa.user'],
  ['phonepe', 'com.phonepe.app'],
  ['cred', 'com.dreamplug.androidapp'],
  ['bhim', 'in.org.npci.upiapp']
]);

export const upiIdMaxLength = 100;
export const upiIdFormatError = 'Enter a UPI ID in the format name@provider.';

export function upiId(value: string) {
  return value.length <= upiIdMaxLength
    && /^[a-z0-9][a-z0-9._-]*@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(value);
}

export function upiPayment(id: string, name: string, minor: number, currency: string) {
  if (!upiId(id)) throw Error('Use a valid UPI ID and a positive INR amount.');
  const amount = inrAmount(minor, currency);
  const query = new URLSearchParams({ pa: id, pn: name, am: amount, cu: 'INR', tn: 'Fairshare' });
  return { amount, uri: 'upi://pay?' + query };
}

function inrAmount(minor: number, currency: string) {
  if (currency !== 'INR' || !Number.isSafeInteger(minor) || minor <= 0) {
    throw Error('Use a valid UPI ID and a positive INR amount.');
  }
  return Math.floor(minor / 100) + '.' + String(minor % 100).padStart(2, '0');
}

export const paymentMethods = ['phone', 'upi-id'] as const;
export type PaymentMethod = typeof paymentMethods[number];

export type PaymentInstructions = { name: string; alternate: PaymentMethod | null } & (
  { phone: string; amount: string } | ({ upiId: string } & ReturnType<typeof upiPayment>)
);

export function paymentInstructions(
  { name, upiId: id, phone }: { name: string; upiId: string | null; phone: string | null },
  minor: number,
  currency: string,
  method: PaymentMethod = phone ? 'phone' : 'upi-id'
): PaymentInstructions | null {
  const savedId = id && upiId(id) ? id : null;
  if (method === 'phone') {
    return phone ? { name, phone, amount: inrAmount(minor, currency), alternate: savedId ? 'upi-id' : null } : null;
  }
  return savedId ? { name, upiId: savedId, ...upiPayment(savedId, name, minor, currency), alternate: phone ? 'phone' : null } : null;
}

export function upiAppLink(payment: ReturnType<typeof upiPayment>, platform: string, app: string, reference?: string) {
  if (platform === 'ios' && app === 'google' && reference) {
    return payment.uri.replace('upi://pay', 'gpay://upi/pay') + '&' + new URLSearchParams({ tr: reference });
  }
  if (platform !== 'android') return null;
  if (app === 'any') return payment.uri;
  const target = androidPackages.get(app);
  return target ? payment.uri.replace('upi:', 'intent:') + '#Intent;scheme=upi;package=' + target + ';end' : null;
}
