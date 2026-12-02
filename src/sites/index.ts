import { env } from 'cloudflare:workers';
import { httpServerHandler } from 'cloudflare:node';
import express from 'express';
import { api, handleError } from '../api.js';
import { sitesReceipts } from '../receipt-store.js';
import { googleRoutes, type GoogleSettings } from '../sites-auth.js';
import { sitesDatabase } from '../sites-db.js';
import type { D1, ReceiptBucket } from '../sites-types.js';

declare const FAIRSHARE_COMMIT: string;
declare const FAIRSHARE_ASSETS: Record<string, [string, string]>;

type Environment = GoogleSettings & { DB: D1; RECEIPTS: ReceiptBucket; FAIRSHARE_RATE_URL?: string };
const settings = env as Environment;
const db = sitesDatabase(settings.DB);
const app = express();

app.disable('x-powered-by');
app.set('trust proxy', true);
app.get('/healthz', async (_req, res) => {
  res.set('X-Fairshare-Runtime', 'sites-worker');
  try {
    await db.query('SELECT 1 FROM fairshare_revision LIMIT 1');
    res.json({ status: 'ok', database: 'ok', commit: FAIRSHARE_COMMIT });
  } catch {
    res.status(503).json({ status: 'unavailable', database: 'unavailable' });
  }
});

app.post('/api/groups/:group/receipts', express.json({ limit: '7mb' }));
app.post(['/api/groups/:group/imports', '/api/groups/:group/imports/preview'], express.json({ limit: '2mb' }));
app.use('/api', express.json(), api(db, sitesReceipts(db, settings.RECEIPTS), googleRoutes(settings), settings.FAIRSHARE_RATE_URL));
app.use(handleError);

const port = 3000;
app.listen(port);
const http = httpServerHandler({ port });
const page = /^\/(?:activity|account|groups\/[^/]+(?:\/(?:reports|balances|settle|settings))?|invite\/[^/]+)?$/;

export default {
  async fetch(request: Request) {
    const url = new URL(request.url);
    const path = url.pathname;
    let response: Response;
    if (path === '/healthz' || path === '/api' || path.startsWith('/api/')) {
      const headers = new Headers(request.headers);
      for (const header of ['forwarded', 'x-forwarded-host', 'x-forwarded-for', 'x-forwarded-proto']) headers.delete(header);
      headers.set('x-forwarded-proto', url.protocol.slice(0, -1));
      headers.set('host', url.host);
      response = await http.fetch(new Request(request, { headers }));
    } else {
      const asset = Object.hasOwn(FAIRSHARE_ASSETS, path) ? FAIRSHARE_ASSETS[path] : page.test(path) ? FAIRSHARE_ASSETS['/index.html'] : undefined;
      if (asset && (request.method === 'GET' || request.method === 'HEAD')) {
        const [type, bytes] = asset;
        response = new Response(request.method === 'HEAD' ? null : Buffer.from(bytes, 'base64'), { headers: { 'Content-Type': type } });
      } else {
        response = new Response('Open Fairshare from its home page.', { status: 404 });
      }
    }
    const headers = new Headers(response.headers);
    headers.set('Content-Security-Policy', "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    headers.set('Referrer-Policy', 'no-referrer');
    headers.set('X-Fairshare-Commit', FAIRSHARE_COMMIT);
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Cache-Control', path.startsWith('/ocr/') ? 'public, max-age=86400' : 'no-store');
    return new Response(response.body, { headers, status: response.status, statusText: response.statusText });
  }
};
