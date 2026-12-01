import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pg, { type PoolClient } from 'pg';

export function connect(databaseUrl = process.env.FAIRSHARE_DATABASE_URL) {
  if (!databaseUrl) throw Error('Set FAIRSHARE_DATABASE_URL or use npm start.');
  const db = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 3000 });
  db.on('error', error => console.error('PostgreSQL connection:', error.message));
  return db;
}

export async function transaction<T>(db: pg.Pool, work: (client: PoolClient) => Promise<T>) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function migrate(db: pg.Pool) {
  const folder = new URL('../migrations/', import.meta.url);
  const migrations = (await readdir(folder)).filter(file => /^\d+-.+\.sql$/.test(file)).sort();
  await transaction(db, async client => {
    await client.query('SELECT pg_advisory_xact_lock(43911)');
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)');
    const applied = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map(row => row.name));
    for (const name of migrations) {
      if (applied.has(name)) continue;
      await client.query(await readFile(fileURLToPath(new URL(name, folder)), 'utf8'));
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const db = connect();
  try {
    await migrate(db);
    console.log('Fairshare migrations applied');
  } finally {
    await db.end();
  }
}
