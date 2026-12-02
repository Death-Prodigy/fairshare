import { createHash, randomUUID } from 'node:crypto';
import { Router, type Request, type Response, type ErrorRequestHandler } from 'express';
import { write, type Database, type Query } from './database.js';
import { z } from 'zod';
import { registerAccountRoutes, registerPasswordRoutes } from './account-routes.js';
import { transaction } from './database.js';
import { expenseProjection, registerExpenseRoutes } from './expense-routes.js';
import { csvDraft, csvRows } from './report.js';
import { registerReportRoutes } from './report-routes.js';
import { registerSettlementRoutes, repaymentProjection } from './settlement-routes.js';
import { convertAmount, convertExpense, currencyLedgers, ratePattern, supportedCurrencies, type Conversion } from './ledger.js';
import { RequestError } from './request-error.js';
import { registerMembershipRoutes } from './membership-routes.js';
import { currency, date, id, label, parse } from './request-validation.js';
import { runSitesSchedule } from './sites-recurring.js';

const rate = z.string().trim().regex(ratePattern).refine(value => /[1-9]/.test(value));
const groupProjection = 'g.id, g.name, g.currency, g.default_split AS "defaultSplit", m.role';

export type ReceiptStore = {
  upload(group: string, creator: string, mime: string, bytes: Buffer): Promise<{ id: string; fields: unknown }>;
  read(client: Query, group: string, receipt: string, viewer: string): Promise<{ mime: string; image: Buffer } | null>;
};

export function api(db: Database, receipts: ReceiptStore, signIn = registerPasswordRoutes, rateUrl?: string) {
  const router = Router();

  // Browser writes use same-origin JSON. A form or a cross-origin fetch cannot impersonate a session.
  router.use((req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    const origin = req.get('origin');
    if ((origin || db.dialect === 'sqlite') && origin !== req.protocol + '://' + req.get('host')) {
      return res.status(403).json({ error: 'Open Fairshare directly and try again.' });
    }
    if (req.method !== 'DELETE' && !req.is('application/json')) {
      return res.status(415).json({ error: 'Send the request as JSON.' });
    }
    next();
  });

  signIn(router, db);
  registerAccountRoutes(router, db);

  router.get('/groups', async (_req, res) => {
    const { rows } = await db.query(
      `SELECT ${groupProjection} FROM groups g JOIN memberships m ON m.group_id = g.id
       WHERE m.account_id = $1 AND m.active ORDER BY g.created_at DESC, g.id`, [res.locals.user.id]
    );
    res.json(rows);
  });

  router.post('/groups', async (req, res) => {
    const { name } = parse(z.object({ name: label }), req.body);
    const group = await transaction(db, async client => {
      const key = randomUUID();
      const group = await write(client,
        'INSERT INTO groups (name, id) VALUES ($1, $2) RETURNING id, name, currency', [name, key],
        () => ({ id: key, name, currency: 'INR' }));
      await write(client, "INSERT INTO memberships (group_id, account_id, role) VALUES ($1, $2, 'admin')", [
        group.id, res.locals.user.id
      ]);
      return group;
    });
    res.status(201).json(group);
  });

  router.param('group', async (req, res, next, value) => {
    const groupId = parse(id, value);
    const { rows: [group] } = await db.query(
      `SELECT ${groupProjection} FROM groups g JOIN memberships m ON m.group_id = g.id
       WHERE g.id = $1 AND m.account_id = $2 AND m.active`, [groupId, res.locals.user.id]
    );
    if (!group) throw new RequestError(403, 'Join this group to view its expenses.');
    res.locals.group = group;
    next();
  });

  function readLedger(group: { id: string; currency: string }, user: string, includeComments = false) {
    return transaction(db, async client => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await requireActiveGroupMember(client, group.id, user);
      const { rows: members } = await client.query(
        `SELECT a.id, a.name, m.role, m.active FROM memberships m JOIN accounts a ON a.id = m.account_id
         WHERE m.group_id = $1 ORDER BY lower(a.name), a.id`, [group.id]
      );
      const { rows: expenses } = await client.query(
        `SELECT ${expenseProjection} FROM expenses WHERE group_id = $1 AND deleted_at IS NULL
         ORDER BY date DESC, created_at DESC, id`, [group.id]
      );
      const { rows: repayments } = await client.query(
        `SELECT ${repaymentProjection} FROM repayments WHERE group_id = $1 AND deleted_at IS NULL
         ORDER BY date DESC, created_at DESC, id`, [group.id]
      );
      if (includeComments) {
        const { rows: comments } = await client.query(
          `SELECT c.id, c.expense_id AS "expenseId", c.creator_id AS "creatorId", c.text, c.mentions
           FROM comments c JOIN expenses e ON e.id = c.expense_id WHERE e.group_id = $1 AND e.deleted_at IS NULL
           ORDER BY c.created_at, c.id`, [group.id]
        );
        const byExpense = new Map<string, typeof comments>();
        for (const comment of comments) {
          const list = byExpense.get(comment.expenseId) ?? [];
          list.push(comment);
          byExpense.set(comment.expenseId, list);
        }
        const { rows: repeats } = await client.query(
          'SELECT r.expense_id, r.cadence FROM recurring_expenses r JOIN expenses e ON e.id = r.expense_id WHERE e.group_id = $1',
          [group.id]
        );
        const cadence = new Map(repeats.map(repeat => [repeat.expense_id, repeat.cadence]));
        for (const expense of expenses) {
          expense.comments = byExpense.get(expense.id) ?? [];
          expense.repeat = cadence.get(expense.id) ?? null;
        }
      }
      const { rows: conversions } = await client.query<Conversion>(
        `SELECT id, from_currency AS "from", to_currency AS "to", rate, source, date::text
         FROM currency_conversions WHERE group_id = $1 ORDER BY created_at DESC, id`, [group.id]
      );
      const byId = new Map(conversions.map(conversion => [conversion.id, conversion]));
      for (const expense of expenses) {
        const conversion = byId.get(expense.conversionId);
        expense.conversion = conversion ?? null;
        expense.accounting = conversion ? {
          ...convertExpense(expense, conversion.from, conversion.to, conversion.rate), currency: conversion.to
        } : { total: expense.total, payers: expense.payers, allocations: expense.allocations, currency: expense.currency };
      }
      for (const payment of repayments) {
        const conversion = byId.get(payment.conversionId);
        payment.conversion = conversion ?? null;
        payment.accounting = { from: payment.from, to: payment.to,
          amount: conversion ? convertAmount(payment.amount, conversion.from, conversion.to, conversion.rate) : payment.amount,
          currency: conversion?.to ?? payment.currency };
      }
      const ledgers = currencyLedgers(members.map(member => member.id), group.currency,
        expenses.map(expense => expense.accounting), repayments.map(payment => payment.accounting));
      return { members, expenses, repayments, ledgers, conversions, ...ledgers[group.currency] };
    });
  }

  router.get('/groups/:group', async (req, res) => {
    const group = res.locals.group;
    const { expensePage, repaymentPage, entry } = parse(z.object({
      expensePage: z.coerce.number().int().positive().optional(),
      repaymentPage: z.coerce.number().int().positive().optional(), entry: id.optional()
    }), req.query);
    const details = await readLedger(group, res.locals.user.id, true);
    const size = 20;
    const entryIndex = entry ? details.expenses.findIndex(expense => expense.id === entry) : -1;
    function paginate<T>(rows: T[], page?: number) {
      const count = rows.length;
      const total = Math.max(1, Math.ceil(count / size));
      const current = Math.min(page ?? 1, total);
      return { rows: page ? rows.slice((current - 1) * size, current * size) : rows, page: { current, total, count } };
    }
    const expenses = paginate(details.expenses, entryIndex >= 0 ? Math.floor(entryIndex / size) + 1 : expensePage);
    const repayments = paginate(details.repayments, repaymentPage);
    res.json({ ...group, ...details, expenses: expenses.rows, repayments: repayments.rows,
      pages: { expenses: expenses.page, repayments: repayments.page },
      hasRecurring: details.expenses.some(expense => expense.repeat),
      unconvertedCurrencies: [...new Set([...details.expenses, ...details.repayments]
        .filter(entry => !entry.conversion).map(entry => entry.currency))].sort() });
  });

  registerReportRoutes(router, readLedger);

  router.put('/groups/:group/default-split', async (req, res) => {
    const { expenseId } = parse(z.object({ expenseId: id.nullable() }), req.body);
    await manageGroup(res, async (client, groupId) => {
      let value = null;
      if (expenseId) {
        const { rows: [expense] } = await client.query(
          'SELECT mode, participants FROM expenses WHERE group_id = $1 AND id = $2 AND deleted_at IS NULL',
          [groupId, expenseId]
        );
        if (!expense) throw new RequestError(404, 'Choose an expense from this group.');
        value = JSON.stringify(expense);
      }
      await write(client, 'UPDATE groups SET default_split = $2 WHERE id = $1', [groupId, value]);
    });
  });

  function requireAdmin(res: Response) {
    if (res.locals.group.role !== 'admin') throw new RequestError(403, 'Ask a group admin to make this change.');
  }

  async function lockGroup(client: Query, groupId: string) {
    await client.query('SELECT id FROM groups WHERE id = $1 FOR UPDATE', [groupId]);
  }

  async function lockAdmin(client: Query, res: Response) {
    const groupId = res.locals.group.id;
    await lockGroup(client, groupId);
    const { rows: [admin] } = await client.query(
      "SELECT 1 FROM memberships WHERE group_id = $1 AND account_id = $2 AND active AND role = 'admin'",
      [groupId, res.locals.user.id]
    );
    if (!admin) throw new RequestError(403, 'Ask a group admin to make this change.');
    return groupId;
  }

  async function manageGroup(res: Response, change: (client: Query, groupId: string) => Promise<void>) {
    requireAdmin(res);
    await transaction(db, async client => change(client, await lockAdmin(client, res)));
    res.json({ status: 'ok' });
  }

  router.patch('/groups/:group', async (req, res) => {
    const settings = parse(z.object({ name: label, currency: currency.optional() }), req.body);
    await manageGroup(res, async (client, groupId) => {
      await write(client, 'UPDATE groups SET name = $2, currency = COALESCE($3, currency) WHERE id = $1',
        [groupId, settings.name, settings.currency]);
    });
  });

  registerMembershipRoutes(router, db, { requireAdmin, lockAdmin, manageGroup });

  router.post('/groups/:group/receipts', async (req, res) => {
    const { mime, image } = parse(z.object({
      mime: z.enum(['image/png', 'image/jpeg']),
      image: z.string().max(7_000_000).regex(/^[A-Za-z0-9+/]+={0,2}$/)
    }), req.body);
    const bytes = Buffer.from(image, 'base64');
    const signature = mime === 'image/png' ? '89504e470d0a1a0a' : 'ffd8ff';
    if (!bytes.toString('hex', 0, signature.length / 2).startsWith(signature)) {
      throw new RequestError(400, 'Choose a PNG or JPEG receipt.');
    }
    res.status(201).json(await receipts.upload(res.locals.group.id, res.locals.user.id, mime, bytes));
  });

  router.get('/groups/:group/receipts/:receipt', async (req, res) => {
    const receiptId = parse(id, req.params.receipt);
    const receipt = await groupTransaction(res, client =>
      receipts.read(client, res.locals.group.id, receiptId, res.locals.user.id));
    if (!receipt) throw new RequestError(404, 'Open the receipt from its expense.');
    res.type(receipt.mime).send(receipt.image);
  });

  router.post('/groups/:group/expenses/:entry/comments', async (req, res) => {
    const entry = parse(id, req.params.entry);
    const { text, mentions } = parse(z.object({ text: z.string().trim().min(1).max(2000), mentions: z.array(id) }), req.body);
    const user = res.locals.user.id;
    const groupId = res.locals.group.id;
    const targets = [...new Set(mentions)].filter(account => account !== user);
    const comment = await groupTransaction(res, async client => {
      await requireMembers(groupId, mentions, [], client);
      const { rows: [expense] } = await client.query(
        'SELECT id FROM expenses WHERE group_id = $1 AND id = $2 AND deleted_at IS NULL FOR UPDATE', [groupId, entry]);
      if (!expense) throw new RequestError(404, 'Refresh the group to see its current expenses.');
      const key = randomUUID();
      const record = await write(client,
        'INSERT INTO comments (id, expense_id, creator_id, text, mentions) VALUES ($1, $2, $3, $4, $5) RETURNING id, creator_id AS "creatorId", text, mentions',
        [key, entry, user, text, client.dialect === 'sqlite' ? JSON.stringify(targets) : targets],
        () => ({ id: key, creatorId: user, text, mentions: targets }));
      await write(client, client.dialect === 'sqlite'
        ? 'INSERT INTO notifications (account_id, comment_id) SELECT value, $2 FROM json_each($1)'
        : 'INSERT INTO notifications (account_id, comment_id) SELECT unnest($1::uuid[]), $2', [targets, record.id]);
      return record;
    });
    res.status(201).json(comment);
  });

  router.get('/notifications', async (_req, res) => {
    const { rows } = await db.query(
      `SELECT n.id, n.read_at IS NOT NULL AS read, e.id AS "expenseId", e.title,
         e.group_id AS "groupId", a.name AS author
       FROM notifications n JOIN comments c ON c.id = n.comment_id JOIN expenses e ON e.id = c.expense_id
       JOIN memberships m ON m.account_id = n.account_id AND m.group_id = e.group_id AND m.active
       JOIN accounts a ON a.id = c.creator_id
       WHERE n.account_id = $1 AND e.deleted_at IS NULL ORDER BY c.created_at DESC, n.id`,
      [res.locals.user.id]
    );
    res.json(rows);
  });

  router.patch('/notifications/:notification', async (req, res) => {
    await db.query('UPDATE notifications SET read_at = now() WHERE id = $1 AND account_id = $2',
      [parse(id, req.params.notification), res.locals.user.id]);
    res.json({ status: 'ok' });
  });

  const currencyPair = z.object({ from: currency, to: currency });

  router.get('/groups/:group/rates', async (req, res) => {
    const { from, to } = parse(currencyPair, req.query);
    const provider = rateUrl;
    const unavailable = () => new RequestError(503, 'Live rates are unavailable. Enter a rate from your source.');
    if (!provider) throw unavailable();
    try {
      const url = new URL(provider);
      url.searchParams.set('base', from);
      url.searchParams.set('symbols', to);
      const response = await fetch(url, { signal: AbortSignal.timeout(4000) });
      if (!response.ok) throw unavailable();
      const data = await response.json();
      const quote = parse(z.object({ rate, date }), { rate: String(data.rates?.[to]), date: data.date });
      res.json({ ...quote, source: url.hostname });
    } catch {
      throw unavailable();
    }
  });

  router.post('/groups/:group/conversions', async (req, res) => {
    requireAdmin(res);
    const choice = parse(currencyPair.extend({ rate, source: label, date, confirmed: z.literal(true) }), req.body);
    if (choice.from === choice.to) throw new RequestError(400, 'Choose two different currencies.');
    const conversion = await retryWrite(req, res, async client => {
      const groupId = await lockAdmin(client, res);
      const { rows: expenses } = await client.query(
        `SELECT id, total FROM expenses WHERE group_id = $1 AND currency = $2 AND conversion_id IS NULL
         AND deleted_at IS NULL ORDER BY id FOR UPDATE`, [groupId, choice.from]
      );
      const { rows: payments } = await client.query(
        `SELECT id, amount FROM repayments WHERE group_id = $1 AND currency = $2 AND conversion_id IS NULL
         AND deleted_at IS NULL ORDER BY id FOR UPDATE`, [groupId, choice.from]
      );
      if (!expenses.length && !payments.length) throw new RequestError(409, 'Choose a currency with unconverted entries.');
      try {
        for (const expense of expenses) convertAmount(expense.total, choice.from, choice.to, choice.rate);
        for (const payment of payments) convertAmount(payment.amount, choice.from, choice.to, choice.rate);
      } catch (error) {
        throw new RequestError(400, (error as Error).message);
      }
      const key = randomUUID();
      const record = await write(client,
        `INSERT INTO currency_conversions (group_id, creator_id, from_currency, to_currency, rate, source, date, id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [groupId, res.locals.user.id, choice.from, choice.to, choice.rate, choice.source, choice.date, key], () => ({ id: key }));
      await write(client, 'UPDATE expenses SET conversion_id = $1 WHERE id = ANY($2::uuid[])', [record.id, expenses.map(entry => entry.id)]);
      await write(client, 'UPDATE repayments SET conversion_id = $1 WHERE id = ANY($2::uuid[])', [record.id, payments.map(entry => entry.id)]);
      return record;
    });
    res.status(201).json(conversion);
  });

  async function requireMembers(groupId: string, users: string[], historical: string[] = [], client: Query = db, includeDeparted = false) {
    const distinct = [...new Set(users)].filter(user => !historical.includes(user));
    const { rowCount } = await client.query(
      'SELECT account_id FROM memberships WHERE group_id = $1 AND account_id = ANY($2::uuid[]) AND (active OR $3)',
      [groupId, distinct, includeDeparted]
    );
    if (rowCount !== distinct.length) throw new RequestError(400, 'Choose people who are in this group.');
  }

  async function requireActiveGroupMember(client: Query, groupId: string, user: string) {
    // A D1 retry must authorize against the same revision as its data.
    if (client.dialect !== 'sqlite') return;
    const { rowCount } = await client.query(
      'SELECT 1 FROM memberships WHERE group_id = $1 AND account_id = $2 AND active',
      [groupId, user]
    );
    if (!rowCount) throw new RequestError(403, 'Join this group to view its expenses.');
  }

  function groupTransaction<T>(res: Response, work: (client: Query) => Promise<T>) {
    return transaction(db, async client => {
      await requireActiveGroupMember(client, res.locals.group.id, res.locals.user.id);
      return work(client);
    });
  }

  async function retryWrite<T>(req: Request, res: Response, work: (client: Query) => Promise<T>) {
    const header = req.get('idempotency-key');
    const user = res.locals.user.id;
    return groupTransaction(res, async client => {
      if (!header) return work(client);
      const key = parse(id, header);
      const fingerprint = createHash('sha256').update(JSON.stringify([req.method, req.path, req.body])).digest('hex');
      const claim = 'INSERT INTO write_requests (account_id, request_key, fingerprint) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING';
      const fields = [user, key, fingerprint];
      const findPrevious = async () => (await client.query(
        'SELECT fingerprint, response FROM write_requests WHERE account_id = $1 AND request_key = $2', [user, key]
      )).rows[0];
      const previous = client.stage ? await findPrevious()
        : (await client.query(claim, fields)).rowCount ? undefined : await findPrevious();
      if (previous) {
        if (previous.fingerprint !== fingerprint) throw new RequestError(409, 'Start a new entry to save different values.');
        return previous.response as T;
      }
      if (client.stage) await write(client, claim, fields);
      const result = await work(client);
      await write(client,
        'UPDATE write_requests SET response = $3 WHERE account_id = $1 AND request_key = $2',
        [user, key, JSON.stringify(result)]
      );
      return result;
    });
  }

  async function defaultCurrency(client: Query, group: { id: string; currency: string }) {
    if (client.dialect !== 'sqlite') return group.currency;
    const { rows: [current] } = await client.query<{ currency: string }>(
      'SELECT currency FROM groups WHERE id = $1', [group.id]
    );
    return current.currency;
  }

  const { validateExpenseDraft, writeExpense } = registerExpenseRoutes(router, {
    requireMembers, lockGroup, groupTransaction, retryWrite, ownedEntry, defaultCurrency
  });

  async function previewImport(query: Query, group: { id: string }, user: string, csv: string) {
    let source: ReturnType<typeof csvRows>;
    const errors: { row: number; message: string }[] = [];
    const drafts: ReturnType<typeof csvDraft>[] = [];
    try {
      source = csvRows(csv);
      if (!source.length) throw Error('Add at least one expense row.');
    } catch (error) {
      const message = (error as Error).message;
      return { drafts, errors: [{ row: 1, message: message.startsWith('Use ') || message.startsWith('Add ')
        ? message : 'Check the CSV columns and quotes.' }] };
    }
    const { rows: people } = await query.query(
      'SELECT m.account_id AS id, a.name, m.active FROM memberships m JOIN accounts a ON a.id = m.account_id WHERE m.group_id = $1',
      [group.id]
    );
    const active = new Set<string>(people.filter(person => person.active).map(person => person.id));
    for (const [index, row] of source.entries()) {
      try {
        const draft = csvDraft(row, people, supportedCurrencies);
        await validateExpenseDraft(draft, group.id, user, query, active);
        drafts.push(draft);
      } catch (error) {
        if (!(error instanceof RequestError) && 'code' in (error as object)) throw error;
        errors.push({ row: index + 2, message: (error as Error).message });
      }
    }
    return { drafts, errors, active };
  }

  const importData = z.object({ csv: z.string().min(1).max(1_000_000) });

  router.post('/groups/:group/imports/preview', async (req, res) => {
    const { csv } = parse(importData, req.body);
    const { drafts, errors } = await groupTransaction(res, client =>
      previewImport(client, res.locals.group, res.locals.user.id, csv));
    res.json({ errors, rows: drafts.map(({ date, title, category, currency, total }) => ({ date, title, category, currency, total })) });
  });

  router.post('/groups/:group/imports', async (req, res) => {
    const { csv } = parse(importData.extend({ confirmed: z.literal(true) }), req.body);
    const group = res.locals.group;
    const user = res.locals.user.id;
    const result = await retryWrite(req, res, async client => {
      const { drafts, errors, active } = await previewImport(client, group, user, csv);
      if (errors.length) throw new RequestError(400, 'Fix the CSV rows shown in the preview.');
      for (const draft of drafts) await writeExpense(client, group, user, draft, active);
      return { added: drafts.length };
    });
    res.status(201).json(result);
  });

  router.post('/groups/:group/recurring/run', async (req, res) => {
    const today = new Date().toISOString().slice(0, 10);
    const { through = today } = parse(z.object({ through: date.optional() }), req.body);
    if (through > today) throw new RequestError(400, 'Choose today or an earlier date.');
    const count = await groupTransaction(res, async client => {
      await lockGroup(client, res.locals.group.id);
      const { rows: schedules } = await client.query(
        `SELECT r.expense_id, r.next_occurrence, r.cadence, r.anchor FROM recurring_expenses r JOIN expenses e ON e.id = r.expense_id
         WHERE e.group_id = $1 AND e.deleted_at IS NULL ORDER BY r.expense_id FOR UPDATE OF e`, [res.locals.group.id]
      );
      let count = 0;
      for (const schedule of schedules) {
        const expenseId = schedule.expense_id;
        if (client.dialect === 'sqlite') {
          count += await runSitesSchedule(client, expenseId, through, schedule);
          continue;
        }
        const { rows: [result] } = await client.query(
          `WITH dates AS (
             SELECT occurrence, (r.anchor + occurrence * CASE r.cadence
               WHEN 'weekly' THEN interval '1 week' ELSE interval '1 month' END)::date AS date
             FROM recurring_expenses r
             CROSS JOIN LATERAL generate_series(r.next_occurrence,
               CASE r.cadence WHEN 'weekly' THEN ($2::date - r.anchor) / 7
               ELSE (extract(year FROM $2::date) - extract(year FROM r.anchor))::int * 12
                  + (extract(month FROM $2::date) - extract(month FROM r.anchor))::int END) occurrence
             WHERE r.expense_id = $1
           ), entries AS (
             INSERT INTO expenses (group_id, creator_id, title, date, total, mode, payers, participants, allocations, items, tax, tip, discount, currency, category)
             SELECT e.group_id, e.creator_id, e.title, dates.date, e.total, e.mode, e.payers, e.participants, e.allocations,
               e.items, e.tax, e.tip, e.discount, e.currency, e.category FROM expenses e CROSS JOIN dates
             WHERE e.id = $1 AND dates.date <= $2 RETURNING 1
           )
           UPDATE recurring_expenses SET next_occurrence = next_occurrence + (SELECT count(*) FROM entries)
           WHERE expense_id = $1 RETURNING (SELECT count(*)::int FROM entries) AS count`, [expenseId, through]
        );
        count += result.count;
      }
      return count;
    });
    res.json({ added: count });
  });

  router.get('/groups/:group/history', async (req, res) => {
    const { page = 1 } = parse(z.object({ page: z.coerce.number().int().positive().max(2_147_483_647).optional() }), req.query);
    const { rows } = await groupTransaction(res, client => client.query(
      `SELECT h.revision, h.action, h.snapshot - 'group_id' AS snapshot, h.changed_at AS "changedAt"
       FROM expense_history h JOIN expenses e ON e.id = h.expense_id
       WHERE e.group_id = $1 ORDER BY h.changed_at DESC, e.id, h.revision DESC LIMIT 21 OFFSET $2`,
      [res.locals.group.id, (page - 1) * 20]
    ));
    res.json({ entries: rows.slice(0, 20), more: rows.length > 20 });
  });

  router.get('/groups/:group/expenses/:entry/history', async (req, res) => {
    const { rows } = await groupTransaction(res, client => client.query(
      `SELECT h.revision, h.action, h.snapshot - 'group_id' AS snapshot, h.changed_at AS "changedAt"
       FROM expense_history h JOIN expenses e ON e.id = h.expense_id
       WHERE e.id = $1 AND e.group_id = $2 ORDER BY h.revision`, [parse(id, req.params.entry), res.locals.group.id]
    ));
    res.json(rows);
  });

  registerSettlementRoutes(router, { requireMembers, groupTransaction, retryWrite, ownedEntry, defaultCurrency });

  async function ownedEntry(table: 'expenses' | 'repayments', value: string, res: Response, noun: string) {
    const entryId = parse(id, value);
    const { rows: [entry] } = await db.query(
      `SELECT creator_id FROM ${table} WHERE id = $1 AND group_id = $2 AND deleted_at IS NULL`,
      [entryId, res.locals.group.id]
    );
    if (!entry) throw new RequestError(404, 'Refresh the group to see its current ledger.');
    if (entry.creator_id !== res.locals.user.id) throw new RequestError(403, 'Ask the person who recorded this ' + noun + ' to change it.');
    return entryId;
  }

  router.use((_req, res) => res.status(404).json({ error: 'Open a group from your group list.' }));
  return router;
}

export const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof RequestError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  if (error.status === 400 || error.status === 413) {
    res.status(error.status).json({ error: 'Check the fields and try again.' });
    return;
  }
  console.error(error);
  res.status(500).json({ error: 'Try again in a moment.' });
};
