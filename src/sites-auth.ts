import { createHash, randomUUID } from 'node:crypto';
import type { Request, Response, Router } from 'express';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { z } from 'zod';
import { parsePhone } from './account-routes.js';
import { digest, newToken, signIn } from './auth.js';
import { transaction, write, type Database } from './database.js';
import { RequestError } from './request-error.js';
import { label, parse } from './request-validation.js';
import { upiId, upiIdFormatError } from './upi.js';

export type GoogleSettings = {
  FAIRSHARE_ORIGIN?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
};

const issuer = 'https://accounts.google.com';
const tokenEndpoint = 'https://oauth2.googleapis.com/token';
const jwks = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
const cookieOptions = { httpOnly: true, sameSite: 'lax' as const, path: '/api/auth/', secure: true };
const flowCookie = '__Secure-fairshare-flow';
const profileCookie = '__Secure-fairshare-profile';
const lifetime = 10 * 60 * 1000;
const tokenPattern = /^[\w-]{43}$/;
const expiry = () => new Date(Date.now() + lifetime).toISOString();

function cookie(req: Request, name: string) {
  const value = (req.get('cookie') ?? '').split(/;\s*/).find(part => part.startsWith(name + '='))?.slice(name.length + 1);
  return value && tokenPattern.test(value) ? value : '';
}

const returnOrigin = 'https://fairshare.invalid';

function path(value: unknown) {
  const returnPath = /^\/(?!\/)[\w/-]*(?:\?[^#\\\r\n]*)?(?:#expense-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})?$/i;
  if (typeof value !== 'string' || !returnPath.test(value)) return '/';
  const destination = new URL(value, returnOrigin);
  // The normalized pathname will be emitted as a relative Location header.
  if (destination.origin !== returnOrigin || destination.pathname.startsWith('//')
    || destination.pathname !== value.split(/[?#]/, 1)[0]) return '/';
  return destination.pathname + destination.search + destination.hash;
}

function retrySignIn(res: Response, returnPath: unknown, reason: 'canceled' | 'failed' = 'failed') {
  const destination = new URL(path(returnPath), returnOrigin);
  destination.searchParams.set('sign-in', reason);
  res.redirect(303, destination.pathname + destination.search + destination.hash);
}

function credentials(settings: GoogleSettings) {
  const { FAIRSHARE_ORIGIN: origin, GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret } = settings;
  if (!origin || !URL.canParse(origin) || new URL(origin).protocol !== 'https:' || new URL(origin).origin !== origin || !clientId || !clientSecret) {
    throw new RequestError(503, 'Google sign-in is unavailable. Try again later.');
  }
  return { clientId, clientSecret, callback: origin + '/api/auth/google/callback' };
}

const oauthProfile = z.object({ sub: z.string().min(1).max(255), email: z.email().max(254),
  email_verified: z.literal(true), name: label.optional() });

export function googleRoutes(settings: GoogleSettings) {
  return (router: Router, db: Database) => {
    router.get('/auth/google', async (req, res) => {
      const { clientId, callback } = credentials(settings);
      const state = newToken();
      const verifier = newToken();
      const nonce = newToken();
      const expires = expiry();
      await db.query("DELETE FROM oauth_flows WHERE expires_at <= now()");
      await db.query(
        'INSERT INTO oauth_flows (digest, nonce, verifier, return_path, expires_at) VALUES ($1, $2, $3, $4, $5)',
        [digest(state), nonce, verifier, path(req.query.returnTo), expires]);
      res.cookie(flowCookie, state, { ...cookieOptions, maxAge: lifetime });
      const query = new URLSearchParams({
        client_id: clientId, redirect_uri: callback, response_type: 'code', scope: 'openid email profile',
        state, nonce, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256'
      });
      res.redirect(issuer + '/o/oauth2/v2/auth?' + query);
    });

    router.get('/auth/google/callback', async (req, res) => {
      const { state, code, error: googleError } = req.query;
      if (typeof state !== 'string' || !tokenPattern.test(state) || state !== cookie(req, flowCookie)) {
        return retrySignIn(res, '/');
      }
      const { rows: [flow] } = await db.query(
        'DELETE FROM oauth_flows WHERE digest = $1 AND expires_at > now() RETURNING nonce, verifier, return_path', [digest(state)]);
      res.clearCookie(flowCookie, cookieOptions);
      if (!flow) return retrySignIn(res, '/');
      if (googleError !== undefined || typeof code !== 'string') {
        return retrySignIn(res, flow.return_path, googleError === 'access_denied' && code === undefined ? 'canceled' : 'failed');
      }

      let identity: z.infer<typeof oauthProfile>;
      try {
        const { clientId, clientSecret, callback } = credentials(settings);
        const response = await fetch(tokenEndpoint, {
          method: 'POST', body: new URLSearchParams({
            grant_type: 'authorization_code', code, redirect_uri: callback, client_id: clientId,
            client_secret: clientSecret, code_verifier: flow.verifier
          }),
          signal: AbortSignal.timeout(8000)
        });
        if (!response.ok) return retrySignIn(res, flow.return_path);
        const { id_token } = await response.json() as { id_token: string };
        const verify = () => jwtVerify(id_token, jwks, {
          algorithms: ['RS256'], issuer: [issuer, 'accounts.google.com'], audience: clientId,
          requiredClaims: ['exp', 'iat', 'sub', 'nonce']
        });
        // Google's key endpoint can fail transiently; one retry keeps the sign-in from being lost.
        const { payload } = await verify().catch(verify);
        if (payload.nonce !== flow.nonce || (payload.azp !== undefined && payload.azp !== clientId)
          || (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== clientId)) {
          return retrySignIn(res, flow.return_path);
        }
        identity = oauthProfile.parse(payload);
      } catch {
        return retrySignIn(res, flow.return_path);
      }
      const { rows: [account] } = await db.query('SELECT id FROM accounts WHERE google_sub = $1', [identity.sub]);
      if (account) {
        await signIn(db, req, res, account.id);
      } else {
        const token = newToken();
        const email = identity.email.toLowerCase();
        await db.query('DELETE FROM oauth_profiles WHERE expires_at <= now()');
        await db.query('INSERT INTO oauth_profiles (digest, google_sub, email, name, expires_at) VALUES ($1, $2, $3, $4, $5)',
          [digest(token), identity.sub, email, identity.name ?? '', expiry()]);
        res.cookie(profileCookie, token, { ...cookieOptions, maxAge: lifetime });
      }
      res.redirect(303, path(flow.return_path));
    });

    router.get('/auth/profile', async (req, res) => {
      const { rows: [profile] } = await db.query('SELECT name FROM oauth_profiles WHERE digest = $1 AND expires_at > now()',
        [digest(cookie(req, profileCookie))]);
      res.json(profile ?? null);
    });

    router.post('/auth/profile', async (req, res) => {
      const { name, upiId: receiver, phone } = parse(z.object({
        name: label, upiId: z.string().refine(upiId, upiIdFormatError), phone: z.unknown().optional()
      }), req.body);
      const normalizedPhone = parsePhone(phone);
      const key = digest(cookie(req, profileCookie));
      const accountId = await transaction(db, async client => {
        const { rows: [profile] } = await client.query(
          'SELECT google_sub, email FROM oauth_profiles WHERE digest = $1 AND expires_at > now()', [key]);
        if (!profile) throw new RequestError(401, 'Sign in with Google to finish your account.');
        const { rows: [existing] } = await client.query('SELECT id FROM accounts WHERE google_sub = $1', [profile.google_sub]);
        if (existing) {
          await write(client, 'DELETE FROM oauth_profiles WHERE digest = $1', [key]);
          return existing.id;
        }
        const { rowCount } = await client.query('SELECT id FROM accounts WHERE email = $1', [profile.email]);
        if (rowCount) throw new RequestError(409, 'Ask the organizer to link your existing Fairshare account.');
        const id = randomUUID();
        await write(client, 'INSERT INTO accounts (id, google_sub, email, name, upi_id, phone) VALUES ($1, $2, $3, $4, $5, $6)',
          [id, profile.google_sub, profile.email, name, receiver, normalizedPhone]);
        await write(client, 'DELETE FROM oauth_profiles WHERE digest = $1', [key]);
        return id;
      });
      await signIn(db, req, res, accountId);
      res.clearCookie(profileCookie, cookieOptions);
      res.status(201).json({ id: accountId });
    });

    router.post(['/login', '/register'], (_req, res) => res.status(404).json({ error: 'Continue with Google to sign in.' }));
  };
}
