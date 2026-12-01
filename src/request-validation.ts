import { z } from 'zod';
import { supportedCurrencies } from './ledger.js';
import { RequestError } from './request-error.js';

export const parse = <T>(schema: z.ZodType<T>, value: unknown) => {
  const result = schema.safeParse(value);
  if (!result.success) throw new RequestError(400, 'Check the fields and try again.');
  return result.data;
};

export const id = z.uuid().transform(value => value.toLowerCase());
export const date = z.iso.date().refine(value => !value.startsWith('0000'));
export const currency = z.enum(supportedCurrencies);
export const label = z.string().trim().min(1).max(120);

export const amount = z.number().int().min(0).max(2_147_483_647);
export const positive = amount.min(1);
