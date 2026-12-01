import type { Request, Response, Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { expensePayers } from './expense-payers.js';
import { validateExpenseSplit } from './expense-split.js';
import { convertAmount, type Share } from './ledger.js';
import { RequestError } from './request-error.js';
import { amount, currency, date, id, label, parse, positive } from './request-validation.js';

type ExpenseRouteDependencies = {
  requireMembers: (groupId: string, users: string[], historical: string[], client: pg.Pool | pg.PoolClient) => Promise<void>;
  lockGroup: (client: pg.PoolClient, groupId: string) => Promise<void>;
  retryWrite: <T>(req: Request, res: Response, work: (client: pg.PoolClient) => Promise<T>) => Promise<T>;
  ownedEntry: (table: 'expenses', value: string, res: Response, noun: string) => Promise<string>;
};

const signedAmount = z.number().int().min(-2_147_483_647).max(2_147_483_647);
const share = z.object({ user: id, amount: signedAmount });
const expenseSchema = z.object({
  title: label, date, category: label.default('Uncategorized'), total: signedAmount.refine(value => value !== 0),
  mode: z.enum(['equal', 'exact', 'percentage', 'shares', 'adjustment', 'itemized']),
  payers: z.array(share).default([]), participants: z.array(share).default([]),
  items: z.array(z.object({ title: label, amount: positive, users: z.array(id).min(1) })).default([]),
  tax: amount.default(0), tip: amount.default(0), discount: amount.default(0), receiptId: id.nullable().default(null),
  currency: currency.optional(), repeat: z.enum(['weekly', 'monthly']).nullable().optional()
});

export const expenseProjection = `id, creator_id AS "creatorId", title, category, date::text, total, mode, revision, currency, conversion_id AS "conversionId",
  payers, participants, allocations, items, tax, tip, discount, receipt_id AS "receiptId"`;

export function registerExpenseRoutes(router: Router, db: pg.Pool, {
  requireMembers, lockGroup, retryWrite, ownedEntry
}: ExpenseRouteDependencies) {
  async function validateExpense(draft: z.infer<typeof expenseSchema>, groupId: string, user: string, previous: string[], previousReceipt: string | undefined, client: pg.Pool | pg.PoolClient) {
    const allocations = validateExpenseSplit(draft);

    await requireMembers(groupId, [...draft.payers, ...allocations].map(entry => entry.user), previous, client);
    if (draft.receiptId && draft.receiptId !== previousReceipt) {
      const { rowCount } = await client.query(
        'SELECT id FROM receipts WHERE group_id = $1 AND id = $2 AND creator_id = $3', [groupId, draft.receiptId, user]
      );
      if (!rowCount) throw new RequestError(400, 'Upload a receipt for this group.');
    }
    return [draft.title, draft.date, draft.total, draft.mode, JSON.stringify(draft.payers),
      JSON.stringify(draft.participants), JSON.stringify(allocations), JSON.stringify(draft.items), draft.tax, draft.tip, draft.discount, draft.receiptId, draft.category];
  }

  async function writeExpense(client: pg.PoolClient, group: { id: string; currency: string }, user: string, body: unknown) {
    const draft = parse(expenseSchema, body);
    const { repeat, currency } = draft;
    try {
      draft.payers = expensePayers(draft.total, draft.payers, user);
    } catch (error) {
      throw new RequestError(400, (error as Error).message);
    }
    if (repeat) await lockGroup(client, group.id);
    const values = await validateExpense(draft, group.id, user, [], undefined, client);
    const { rows: [expense] } = await client.query(
      `INSERT INTO expenses (group_id, creator_id, title, date, total, mode, payers, participants, allocations,
         items, tax, tip, discount, receipt_id, category, currency)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
       RETURNING ${expenseProjection}`, [group.id, user, ...values, currency ?? group.currency]
    );
    if (repeat) await client.query(
      'INSERT INTO recurring_expenses (expense_id, cadence, anchor) VALUES ($1, $2, $3)',
      [expense.id, repeat, expense.date]
    );
    return expense;
  }

  router.post('/groups/:group/expenses', async (req, res) => {
    const expense = await retryWrite(req, res, client => writeExpense(client, res.locals.group, res.locals.user.id, req.body));
    res.status(201).json(expense);
  });

  router.param('expense', async (_req, res, next, value) => {
    res.locals.expense = await ownedEntry('expenses', value, res, 'expense');
    next();
  });

  router.patch('/groups/:group/expenses/:expense', async (req, res) => {
    const expense = await retryWrite(req, res, async client => {
      await lockGroup(client, res.locals.group.id);
      const { rows: [current] } = await client.query(
        'SELECT payers, allocations, receipt_id, revision, currency, conversion_id FROM expenses WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
        [res.locals.expense]
      );
      if (!current) throw new RequestError(404, 'Refresh the group to see its current expenses.');
      const draft = parse(expenseSchema.extend({ revision: positive }), req.body);
      const { revision, repeat, currency, total } = draft;
      if (revision !== current.revision) throw new RequestError(409, 'Refresh the group before editing this expense.');
      if (current.conversion_id) {
        if (currency && currency !== current.currency) throw new RequestError(400, 'Keep the original currency for this converted expense.');
        const { rows: [conversion] } = await client.query(
          'SELECT from_currency, to_currency, rate FROM currency_conversions WHERE id = $1', [current.conversion_id]
        );
        try {
          convertAmount(total, conversion.from_currency, conversion.to_currency, conversion.rate);
        } catch (error) {
          throw new RequestError(400, (error as Error).message);
        }
      }
      const previous = [...current.payers, ...current.allocations].map((entry: Share) => entry.user);
      const values = await validateExpense(draft, res.locals.group.id, res.locals.user.id, previous, current.receipt_id, client);
      const { rows: [expense] } = await client.query(
        `UPDATE expenses SET title = $2, date = $3, total = $4, mode = $5, payers = $6, participants = $7,
           allocations = $8, items = $9, tax = $10, tip = $11, discount = $12, receipt_id = $13, category = $14, currency = COALESCE($15, currency)
         WHERE id = $1 RETURNING ${expenseProjection}`, [res.locals.expense, ...values, currency]
      );
      if (repeat === null) await client.query('DELETE FROM recurring_expenses WHERE expense_id = $1', [expense.id]);
      return expense;
    });
    res.json(expense);
  });

  router.delete('/groups/:group/expenses/:expense', async (_req, res) => {
    await db.query('UPDATE expenses SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL', [res.locals.expense]);
    res.json({ status: 'ok' });
  });

  return {
    validateExpenseDraft: (body: unknown, groupId: string, user: string, client: pg.Pool | pg.PoolClient) =>
      validateExpense(parse(expenseSchema, body), groupId, user, [], undefined, client),
    writeExpense
  };
}
