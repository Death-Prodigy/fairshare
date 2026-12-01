import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { join } from 'node:path';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { Miniflare, Response } from 'miniflare';

const clientId = 'fairshare-isolated.apps.googleusercontent.com';
const clientSecret = 'isolated-test-client-secret';
const issuer = 'https://accounts.google.com';
const kid = 'fairshare-test-key';

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

export async function sitesRuntime(directory, { browser = false } = {}) {
  const key = await generateKeyPair('RS256', { extractable: true });
  const otherKey = await generateKeyPair('RS256');
  const publicKey = { ...await exportJWK(key.publicKey), kid, alg: 'RS256', use: 'sig' };
  const codes = new Map();
  const port = browser ? await freePort() : 0;
  const origin = browser ? 'https://127.0.0.1:' + port : 'https://fairshare.example';
  const settings = {
    modules: true, scriptPath: 'dist/server/index.js',
    compatibilityDate: '2026-05-15', compatibilityFlags: ['nodejs_compat'],
    host: '127.0.0.1', port, https: browser,
    bindings: { GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret, FAIRSHARE_ORIGIN: origin },
    d1Databases: ['DB'], d1Persist: join(directory, 'd1'),
    r2Buckets: ['RECEIPTS'], r2Persist: join(directory, 'r2'),
    outboundService: async request => {
      if (request.url === 'https://www.googleapis.com/oauth2/v3/certs') {
        return Response.json({ keys: [publicKey] });
      }
      assert.equal(request.url, 'https://oauth2.googleapis.com/token');
      assert.equal(request.method, 'POST');
      const form = new URLSearchParams(await request.text());
      assert.equal(form.get('client_id'), clientId);
      assert.equal(form.get('client_secret'), clientSecret);
      assert.equal(form.get('redirect_uri'), origin + '/api/auth/google/callback');
      assert.equal(form.get('grant_type'), 'authorization_code');
      const code = form.get('code');
      const flow = codes.get(code);
      assert.ok(flow, 'Google authorization code was issued');
      codes.delete(code);
      const challenge = createHash('sha256').update(form.get('code_verifier')).digest('base64url');
      assert.equal(challenge, flow.challenge);
      const claims = {
        nonce: flow.nonce, email: flow.identity.email, email_verified: true,
        name: flow.identity.name, sub: flow.identity.sub, ...flow.identity.claims
      };
      const jwt = await new SignJWT(claims)
        .setProtectedHeader({ alg: 'RS256', kid })
        .setIssuer(flow.identity.issuer ?? issuer)
        .setAudience(flow.identity.aud ?? clientId)
        .setIssuedAt()
        .setExpirationTime(flow.identity.expired ? '1 second ago' : '5 minutes')
        .sign(flow.identity.wrongSignature ? otherKey.privateKey : key.privateKey);
      return Response.json({ id_token: jwt });
    }
  };
  let runtime = new Miniflare(settings);
  const database = await runtime.getD1Database('DB');
  await database.batch((await readFile('drizzle/0000_fairshare.sql', 'utf8'))
    .split('--> statement-breakpoint').map(sql => database.prepare(sql.trim())));

  function googleCallback(location, identity) {
    const url = new URL(location);
    assert.equal(url.origin, issuer);
    assert.equal(url.pathname, '/o/oauth2/v2/auth');
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(url.searchParams.get('redirect_uri'), origin + '/api/auth/google/callback');
    assert.equal(url.searchParams.get('scope'), 'openid email profile');
    const code = randomUUID();
    codes.set(code, {
      identity,
      challenge: url.searchParams.get('code_challenge'),
      nonce: url.searchParams.get('nonce')
    });
    const callback = new URL(url.searchParams.get('redirect_uri'));
    callback.searchParams.set('state', url.searchParams.get('state'));
    callback.searchParams.set('code', code);
    return callback;
  }

  function dispatch(path, options = {}) {
    return runtime.dispatchFetch(new URL(path, origin), { redirect: 'manual', ...options });
  }

  async function api(method, path, { cookie, body, key, status = 200, headers } = {}) {
    const response = await dispatch('/api' + path, {
      method, headers: {
        ...(method === 'GET' ? {} : { origin }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(cookie ? { cookie } : {}), ...(key ? { 'idempotency-key': key } : {}), ...headers
      }, body: body === undefined ? undefined : JSON.stringify(body)
    });
    const type = response.headers.get('content-type');
    const data = type?.includes('application/json') ? await response.json()
      : type?.startsWith('image/') ? Buffer.from(await response.arrayBuffer()) : await response.text();
    assert.equal(response.status, status, method + ' ' + path + ' ' + JSON.stringify(data));
    return { data, headers: response.headers };
  }

  async function begin(identity, returnTo = '/') {
    const start = await dispatch('/api/auth/google?returnTo=' + encodeURIComponent(returnTo));
    assert.equal(start.status, 302);
    const flow = cookies(start.headers, '__Secure-fairshare-flow');
    assert.match(start.headers.get('set-cookie'), /HttpOnly; Secure; SameSite=Lax/);
    const callback = googleCallback(start.headers.get('location'), identity);
    return { callback, flow };
  }

  async function register(identity, profile = { name: identity.name, upiId: 'fairshare@upi' }) {
    const { callback, flow } = await begin(identity);
    const authorized = await dispatch(callback, { headers: { cookie: flow } });
    assert.equal(authorized.status, 303, await authorized.text());
    const pending = cookies(authorized.headers, '__Secure-fairshare-profile');
    const result = await api('POST', '/auth/profile', { cookie: pending, body: profile, status: 201 });
    const cookie = cookies(result.headers, 'fairshare_session');
    return { id: result.data.id, cookie };
  }

  return {
    origin, dispatch, api, begin, googleCallback, register,
    getDatabase: () => runtime.getD1Database('DB'),
    getBucket: () => runtime.getR2Bucket('RECEIPTS'),
    async restart() {
      await runtime.dispose();
      runtime = new Miniflare(settings);
      await runtime.ready;
    },
    close: () => runtime.dispose()
  };
}

export function identity(name) {
  const slug = name.toLowerCase().replaceAll(' ', '-');
  return { name, sub: 'google-fixture-' + slug, email: slug + '@example.com' };
}

export function cookies(headers, name) {
  const cookie = headers.getSetCookie().find(value => value.startsWith(name + '='));
  assert.ok(cookie, 'Missing ' + name + ' cookie');
  return cookie.split(';')[0];
}
