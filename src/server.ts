import express from 'express';
import type { AddressInfo } from 'node:net';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { connect, migrate } from './db.js';
import { api, handleError } from './api.js';
import { receiptStore } from './receipt-store.js';
import { readReceipt } from './receipt.js';

export async function start(databaseUrl?: string) {
  const db = connect(databaseUrl);
  try {
    await migrate(db);
    const app = express();
    const sha = (await readFile(new URL('./build-sha', import.meta.url), 'utf8')).trim();
    if (process.env.FAIRSHARE_TRUST_LOCAL_PROXY === '1') app.set('trust proxy', 'loopback');
    app.disable('x-powered-by');
    app.use((_req, res, next) => {
      res.set({
        'Content-Security-Policy': "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
        'Referrer-Policy': 'no-referrer',
        'X-Fairshare-Commit': sha,
        'X-Content-Type-Options': 'nosniff'
      });
      next();
    });
    app.get('/healthz', async (_req, res) => {
      try {
        await db.query('SELECT 1 FROM schema_migrations LIMIT 1');
        res.json({ status: 'ok', database: 'ok', commit: sha });
      } catch {
        res.status(503).json({ status: 'unavailable', database: 'unavailable' });
      }
    });
    app.post('/api/groups/:group/receipts', express.json({ limit: '7mb' }));
    app.post(['/api/groups/:group/imports', '/api/groups/:group/imports/preview'], express.json({ limit: '2mb' }));
    app.use('/api', (_req, res, next) => {
      res.set('Cache-Control', 'no-store');
      next();
    }, express.json(), api(db, receiptStore(db, readReceipt), undefined, process.env.FAIRSHARE_RATE_URL));
    const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
    app.use(express.static(publicDir, { index: false }));
    const clientDir = fileURLToPath(new URL('./', import.meta.url));
    app.get('/client.js', (_req, res) => res.sendFile('client.js', { root: clientDir }));
    app.get('/report-client.js', (_req, res) => res.sendFile('report-client.js', { root: clientDir }));
    app.get('/client-format.js', (_req, res) => res.sendFile('client-format.js', { root: clientDir }));
    app.get('/expense-payers.js', (_req, res) => res.sendFile('expense-payers.js', { root: clientDir }));
    for (const module of ['ledger', 'debt-simplification', 'currency-conversion', 'upi', 'upi-client', 'upi-handoff-client']) {
      app.get('/' + module + '.js', (_req, res) => res.sendFile(module + '.js', { root: clientDir }));
    }
    app.get('/expense-client.js', (_req, res) => res.sendFile('expense-client.js', { root: clientDir }));
    app.get('/expense-request.js', (_req, res) => res.sendFile('expense-request.js', { root: clientDir }));
    app.get('/expense-view.js', (_req, res) => res.sendFile('expense-view.js', { root: clientDir }));
    app.get('/receipt-fields.js', (_req, res) => res.sendFile('receipt-fields.js', { root: clientDir }));
    app.get('/expense-split-view.js', (_req, res) => res.sendFile('expense-split-view.js', { root: clientDir }));
    app.get('/expense-icons.js', (_req, res) => res.sendFile('expense-icons.js', { root: clientDir }));
    app.get('/receipt-client.js', (_req, res) => res.sendFile('receipt-client.js', { root: clientDir }));
    app.get('/repayment-client.js', (_req, res) => res.sendFile('repayment-client.js', { root: clientDir }));
    app.get('/membership-client.js', (_req, res) => res.sendFile('membership-client.js', { root: clientDir }));
    app.get(['/', '/activity', '/account', '/groups/:id', '/groups/:id/reports',
      '/groups/:id/balances', '/groups/:id/settle', '/groups/:id/settings', '/invite/:token'], (_req, res) => res.sendFile('index.html', { root: publicDir }));
    app.use(handleError);
    const port = Number(process.env.PORT || 43911);
    const host = process.env.FAIRSHARE_HOST || '127.0.0.1';
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
      const listener = app.listen(port, host, (error?: Error) => error ? reject(error) : resolve(listener));
    });
    console.log('Fairshare listening on http://' + host + ':' + (server.address() as AddressInfo).port);
    return async () => {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      await db.end();
    };
  } catch (error) {
    await db.end();
    throw error;
  }
}

export function onStop(close: () => Promise<void>) {
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    try {
      await close();
    } catch (error) {
      console.error(error);
      process.exitCode = 1;
    }
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  onStop(await start());
}
