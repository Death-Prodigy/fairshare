import { randomUUID } from 'node:crypto';
import type { Request, Response, Router } from 'express';
import { write, type Query } from './database.js';
import QRCode from 'qrcode';
import { z } from 'zod';
import { formatPhone } from './phone.js';
import { RequestError } from './request-error.js';
import { currency, date, id, parse, positive } from './request-validation.js';
import { paymentInstructions, paymentMethods } from './upi.js';

type SettlementRouteDependencies = {
  requireMembers: (groupId: string, users: string[], historical: string[], client: Query, includeDeparted: boolean) => Promise<void>;
  groupTransaction: <T>(res: Response, work: (client: Query) => Promise<T>) => Promise<T>;
  retryWrite: <T>(req: Request, res: Response, work: (client: Query) => Promise<T>) => Promise<T>;
  ownedEntry: (table: 'repayments', value: string, res: Response, noun: string) => Promise<string>;
  defaultCurrency: (client: Query, group: { id: string; currency: string }) => Promise<string>;
};

const repayment = z.object({ from: id, to: id, amount: positive, date, currency: currency.optional() });

export const repaymentProjection = `id, creator_id AS "creatorId", from_id AS "from", to_id AS "to", amount, currency, conversion_id AS "conversionId", date::text`;

export function registerSettlementRoutes(router: Router, {
  requireMembers, groupTransaction, retryWrite, ownedEntry, defaultCurrency
}: SettlementRouteDependencies) {
  router.post('/groups/:group/upi-instructions', async (req, res) => {
    const instruction = parse(z.strictObject({ to: id, amount: positive, currency, method: z.enum(paymentMethods).optional() }), req.body);
    if (instruction.currency !== 'INR') throw new RequestError(400, 'Choose an INR repayment to use UPI.');
    if (instruction.to === res.locals.user.id) throw new RequestError(400, 'Choose another person to pay.');
    const { rows: [payee] } = await groupTransaction(res, client => client.query<{ name: string; upiId: string | null; phone: string | null }>(
      `SELECT a.name, a.upi_id AS "upiId", a.phone FROM memberships m JOIN accounts a ON a.id = m.account_id
       WHERE m.group_id = $1 AND m.account_id = $2 AND m.active`,
      [res.locals.group.id, instruction.to]
    ));
    if (!payee) throw new RequestError(400, 'Choose someone who is currently in this group.');
    const phone = payee.phone ? formatPhone(payee.phone) : null;
    const payment = paymentInstructions({ ...payee, phone }, instruction.amount, instruction.currency, instruction.method);
    if (!payment || !('uri' in payment)) return res.json(payment);
    const { modules } = QRCode.create(payment.uri);
    res.json({ ...payment, qr: modules.data.join('') });
  });

  router.post('/groups/:group/repayments', async (req, res) => {
    const { from, to, amount, date, currency } = parse(repayment, req.body);
    if (from === to) throw new RequestError(400, 'Choose two different people.');
    const groupId = res.locals.group.id;
    const row = await retryWrite(req, res, async client => {
      await requireMembers(groupId, [from, to], [], client, true);
      const key = randomUUID();
      const entryCurrency = currency ?? await defaultCurrency(client, res.locals.group);
      return write(client,
        `INSERT INTO repayments (group_id, creator_id, from_id, to_id, amount, date, currency, id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${repaymentProjection}`,
        [groupId, res.locals.user.id, from, to, amount, date, entryCurrency, key],
        () => ({ id: key, creatorId: res.locals.user.id, from, to, amount, currency: entryCurrency, date, conversionId: null })
      );
    });
    res.status(201).json(row);
  });

  router.param('repayment', async (_req, res, next, value) => {
    res.locals.repayment = await ownedEntry('repayments', value, res, 'repayment');
    next();
  });

  router.delete('/groups/:group/repayments/:repayment', async (_req, res) => {
    await groupTransaction(res, client => write(client,
      'UPDATE repayments SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL', [res.locals.repayment]));
    res.json({ status: 'ok' });
  });
}
