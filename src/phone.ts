import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import { z } from 'zod';

const message = 'Enter a valid phone number. Outside India, include + and the country code.';

export const phoneNumber = z.string({ error: message }).max(40, message)
  .transform((value, context) => {
    const phone = /[^0-9+ ().-]/.test(value) ? undefined
      : parsePhoneNumberFromString(value, { defaultCountry: 'IN', extract: false });
    if (phone?.isValid()) return phone.number;
    context.addIssue({ code: 'custom', message });
    return z.NEVER;
  });

export function formatPhone(phone: string) {
  return parsePhoneNumberFromString(phone)!.formatInternational();
}
