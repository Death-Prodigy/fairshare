import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Request, Response } from 'express';
import type { Database } from './database.js';

const derive = promisify(scrypt);
const sessionName = 'fairshare_session';
const sessionLife = 7 * 24 * 60 * 60 * 1000;

export const newToken = () => randomBytes(32).toString('base64url');
export const digest = (token: string) => createHash('sha256').update(token).digest('hex');

export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString('hex');
  const key = await derive(password, salt, 64) as Buffer;
  return 'scrypt$' + salt + '$' + key.toString('hex');
}

export async function verifyPassword(password: string, hash?: string) {
  const [, salt, encoded] = (hash ?? '').split('$');
  const key = await derive(password, salt ?? 'fairshare-missing-account', 64) as Buffer;
  return Boolean(encoded && timingSafeEqual(Buffer.from(encoded, 'hex'), key));
}

function session(req: Request) {
  return (req.headers.cookie ?? '').split(/;\s*/).find(part => part.startsWith(sessionName + '='))?.slice(sessionName.length + 1);
}

const cookieOptions = { httpOnly: true, path: '/', sameSite: 'lax' as const };

export async function signIn(db: Database, req: Request, res: Response, id: string) {
  const token = newToken();
  await db.query('INSERT INTO sessions (digest, account_id, expires_at) VALUES ($1, $2, $3)', [
    digest(token), id, new Date(Date.now() + sessionLife)
  ]);
  res.cookie(sessionName, token, { ...cookieOptions, maxAge: sessionLife, secure: req.secure });
}

export async function signOut(db: Database, req: Request, res: Response) {
  const token = session(req);
  if (token) await db.query('DELETE FROM sessions WHERE digest = $1', [digest(token)]);
  res.clearCookie(sessionName, { ...cookieOptions, secure: req.secure });
}

export async function signedInAccount(db: Database, req: Request) {
  const token = session(req);
  if (!token) return null;
  return (await db.query<{ id: string; name: string; email: string }>(
    `SELECT a.id, a.name, a.email FROM sessions s JOIN accounts a ON a.id = s.account_id
     WHERE s.digest = $1 AND s.expires_at > now()`, [digest(token)]
  )).rows[0] ?? null;
}
