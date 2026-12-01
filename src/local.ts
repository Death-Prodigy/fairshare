import { createServer, type AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { ensureLocalIdentity } from './local-identity.js';
import { onStop, start } from './server.js';
import { archive } from './backup.js';

const [action, file] = process.argv.slice(2);
if (action && (!['backup', 'restore'].includes(action) || !file)) {
  throw Error('Use npm run start:local -- backup FILE or restore FILE.');
}

if (process.env.FAIRSHARE_DATABASE_URL) {
  if (action) await archive(undefined, action, file);
  else onStop(await start());
} else {
  const dir = resolve(process.env.FAIRSHARE_DATA_DIR || '.fairshare');
  const data = resolve(dir, 'postgres');
  const credentials = resolve(dir, 'database-url');
  const requestedPort = Number(process.env.FAIRSHARE_DB_PORT || 43912);
  const port = requestedPort || await new Promise<number>((resolvePort, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolvePort(port));
    });
  });
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await ensureLocalIdentity(dir);
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  let url = await readFile(credentials, 'utf8').then(value => new URL(value.trim())).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!url) {
    const password = randomBytes(24).toString('hex');
    await writeFile(credentials, 'postgres://fairshare:' + password + '@127.0.0.1:' + port + '/postgres\n', { mode: 0o600, flag: 'wx' });
    url = new URL((await readFile(credentials, 'utf8')).trim());
  }
  url.port = String(port);
  const pg = new EmbeddedPostgres({
    databaseDir: data, port, user: url.username, password: url.password,
    authMethod: 'scram-sha-256',
    initdbFlags: ['--no-instructions', '--encoding=UTF8'],
    postgresFlags: ['-h', '127.0.0.1', '-k', ''],
    onLog: message => {
      if (/FATAL|PANIC|ERROR/.test(message)) console.error(message.trim());
    }
  });
  const initialized = await stat(resolve(data, 'PG_VERSION')).then(() => true, error => {
    if (error.code !== 'ENOENT') throw error;
    return false;
  });
  if (!initialized && action === 'backup') throw Error('Choose an existing Fairshare data directory.');
  if (!initialized) await pg.initialise();
  await pg.start();
  if (action) {
    try {
      await archive(url.href, action, file);
    } finally {
      await pg.stop();
    }
  } else try {
    const close = await start(url.href);
    onStop(async () => {
      try {
        await close();
      } finally {
        await pg.stop();
      }
    });
  } catch (error) {
    await pg.stop();
    throw error;
  }
}
