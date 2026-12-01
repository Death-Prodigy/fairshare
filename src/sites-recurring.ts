import { write, type Query } from './database.js';

const day = 86_400_000;
const month = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;

export async function runSitesSchedule(client: Query, expenseId: string, through: string, schedule: {
  next_occurrence: number; cadence: 'weekly' | 'monthly'; anchor: string;
}) {
  const { next_occurrence: first, cadence, anchor } = schedule;
  let last: number;
  if (cadence === 'weekly') {
    last = Math.floor((Date.parse(through) - Date.parse(anchor)) / (7 * day));
  } else {
    last = month(through) - month(anchor);
    const lastOfMonth = new Date(through.slice(0, 7) + '-01T00:00:00Z');
    lastOfMonth.setUTCMonth(lastOfMonth.getUTCMonth() + 1, 0);
    if (Number(through.slice(8)) < Math.min(Number(anchor.slice(8)), lastOfMonth.getUTCDate())) last -= 1;
  }
  if (last < first) return 0;

  const due = cadence === 'weekly' ? "date($4, '+' || (n * 7) || ' days')"
    : `date($4, 'start of month', '+' || n || ' months', '+' || (min(
        CAST(strftime('%d', $4) AS integer),
        CAST(strftime('%d', date($4, 'start of month', '+' || (n + 1) || ' months', '-1 day')) AS integer)
      ) - 1) || ' days')`;
  await write(client,
    `WITH dates(n) AS (SELECT $2 UNION ALL SELECT n + 1 FROM dates WHERE n < $3)
     INSERT INTO expenses (group_id, creator_id, title, date, total, mode, payers, participants, allocations, items, tax, tip, discount, currency, category)
     SELECT e.group_id, e.creator_id, e.title, ${due}, e.total, e.mode, e.payers, e.participants, e.allocations,
       e.items, e.tax, e.tip, e.discount, e.currency, e.category
     FROM expenses e CROSS JOIN dates WHERE e.id = $1`, [expenseId, first, last, anchor]);
  await write(client, 'UPDATE recurring_expenses SET next_occurrence = $2 WHERE expense_id = $1', [expenseId, last + 1]);
  return last - first + 1;
}
