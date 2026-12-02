import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import { expensesCsv, matchingExpenses, spendingReport, type Filters } from './report.js';
import { RequestError } from './request-error.js';
import { currency, date, id, label, parse } from './request-validation.js';

type ReadLedger = (group: { id: string; currency: string }, user: string) => Promise<{
  members: Parameters<typeof spendingReport>[2];
  expenses: Parameters<typeof spendingReport>[0];
  repayments: Parameters<typeof spendingReport>[1];
  ledgers: Record<string, { balances: Record<string, number> }>;
}>;

const reportFilters = z.object({
  currency: currency.optional(), category: label.optional(), person: id.optional(),
  from: date.optional(), to: date.optional(), q: z.string().max(120).optional()
});

export function registerReportRoutes(router: Router, readLedger: ReadLedger) {
  async function reportData(req: Request, res: Response) {
    const group = res.locals.group;
    const requested = parse(reportFilters, req.query);
    const filters: Filters = { ...requested, currency: requested.currency ?? group.currency };
    if (filters.from && filters.to && filters.from > filters.to) throw new RequestError(400, 'Choose an end date on or after the start date.');
    const details = await readLedger(group, res.locals.user.id);
    if (filters.person && !details.members.some(member => member.id === filters.person)) {
      throw new RequestError(400, 'Choose a person from this group.');
    }
    return { details, filters, group };
  }

  router.get('/groups/:group/report', async (req, res) => {
    const { details, filters, group } = await reportData(req, res);
    const { expenses, repayments, members, ledgers } = details;
    res.json({ group: { id: group.id, name: group.name }, filters, members, currencies: Object.keys(ledgers).sort(),
      categoryOptions: [...new Set(expenses.map(entry => entry.category))].sort(),
      ...spendingReport(expenses, repayments, members, ledgers[filters.currency]?.balances ?? {}, filters, res.locals.user.id)
    });
  });

  router.get('/groups/:group/expenses.csv', async (req, res) => {
    const { details, filters } = await reportData(req, res);
    res.type('text/csv').attachment('fairshare-expenses.csv')
      .send(expensesCsv(matchingExpenses(details.expenses, filters), details.members));
  });
}
