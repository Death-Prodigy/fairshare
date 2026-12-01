import type { Router } from 'express';
import type { Database } from './database.js';
import { z } from 'zod';
import { hashPassword, signedInAccount, signIn, signOut, verifyPassword } from './auth.js';
import { phoneNumber } from './phone.js';
import { RequestError } from './request-error.js';
import { label, parse } from './request-validation.js';
import { upiId, upiIdFormatError } from './upi.js';

const account = z.object({
  email: z.email().max(254).transform(value => value.toLowerCase()),
  password: z.string().min(1).max(256)
});
const registration = account.extend({ name: label, password: z.string().min(8).max(256) });
const upiAddress = z.string().refine(upiId);

export function parsePhone(value: unknown) {
  if (value === undefined || value === '') return null;
  const result = phoneNumber.safeParse(value);
  if (!result.success) throw new RequestError(400, result.error.issues[0].message);
  return result.data;
}

export function registerPasswordRoutes(router: Router, db: Database) {
  router.post('/register', async (req, res) => {
    const { email, name, password } = parse(registration, req.body);
    const receiver = upiAddress.safeParse(req.body.upiId);
    if (!receiver.success) throw new RequestError(400, upiIdFormatError);
    const phone = parsePhone(req.body.phone);
    const { rows } = await db.query(
      'INSERT INTO accounts (email, name, password_hash, phone, upi_id) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (email) DO NOTHING RETURNING id, email, name',
      [email, name, await hashPassword(password), phone, receiver.data]
    );
    if (!rows[0]) throw new RequestError(409, 'Sign in with this email or choose another.');
    await signIn(db, req, res, rows[0].id);
    res.status(201).json(rows[0]);
  });

  router.post('/login', async (req, res) => {
    const { email, password } = parse(account, req.body);
    const { rows: [user] } = await db.query('SELECT id, name, email, password_hash FROM accounts WHERE email = $1', [email]);
    if (!await verifyPassword(password, user?.password_hash)) throw new RequestError(401, 'Check your email and password.');
    await signIn(db, req, res, user.id);
    res.json({ id: user.id, name: user.name, email: user.email });
  });

}

export function registerAccountRoutes(router: Router, db: Database) {
  router.post('/logout', async (req, res) => {
    await signOut(db, req, res);
    res.json({ status: 'ok' });
  });

  router.use(async (req, res, next) => {
    const user = await signedInAccount(db, req);
    if (!user) throw new RequestError(401, 'Sign in to continue.');
    res.locals.user = user;
    next();
  });

  router.get('/me', (_req, res) => res.json(res.locals.user));

  router.get('/me/phone', async (_req, res) => {
    const { rows: [profile] } = await db.query('SELECT phone FROM accounts WHERE id = $1', [res.locals.user.id]);
    res.json(profile);
  });

  router.put('/me/phone', async (req, res) => {
    const input = parse(z.strictObject({ phone: z.unknown() }), req.body);
    const phone = parsePhone(input.phone);
    await db.query('UPDATE accounts SET phone = $1 WHERE id = $2', [phone, res.locals.user.id]);
    res.json({ phone });
  });

  router.get('/me/upi', async (_req, res) => {
    const { rows: [profile] } = await db.query('SELECT upi_id AS "upiId" FROM accounts WHERE id = $1', [res.locals.user.id]);
    res.json(profile);
  });

  router.put('/me/upi', async (req, res) => {
    const input = z.strictObject({ upiId: upiAddress.nullable() }).safeParse(req.body);
    if (!input.success) throw new RequestError(400, upiIdFormatError);
    const { upiId: receiver } = input.data;
    await db.query('UPDATE accounts SET upi_id = $1 WHERE id = $2', [receiver, res.locals.user.id]);
    res.json({ upiId: receiver });
  });
}
