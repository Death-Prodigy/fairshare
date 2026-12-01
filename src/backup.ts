import { readFile, writeFile } from 'node:fs/promises';
import { connect, migrate, transaction } from './db.js';

const tables = ['accounts', 'groups', 'memberships', 'invites', 'receipts', 'currency_conversions', 'expenses', 'repayments', 'comments', 'notifications', 'expense_history', 'write_requests', 'recurring_expenses'] as const;

export async function archive(databaseUrl: string | undefined, action: string, file: string) {
  const db = connect(databaseUrl);
  try {
    await migrate(db);
    if (action === 'backup') {
      const snapshot = await transaction(db, async client => {
        await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const migrations = (await client.query('SELECT name FROM schema_migrations ORDER BY name')).rows;
        const records: Record<string, unknown[]> = {};
        for (const table of tables) {
          records[table] = (await client.query('SELECT to_jsonb(entry) AS data FROM ' + table + ' entry')).rows.map(row => row.data);
        }
        return { migrations, records };
      });
      await writeFile(file, JSON.stringify(snapshot), { mode: 0o600, flag: 'wx' });
    } else {
      const snapshot = JSON.parse(await readFile(file, 'utf8'));
      await transaction(db, async client => {
        await client.query('LOCK TABLE ' + tables.join(', ') + ' IN ACCESS EXCLUSIVE MODE');
        const migrations = (await client.query('SELECT name FROM schema_migrations ORDER BY name')).rows;
        const recorded = JSON.stringify(snapshot?.migrations);
        // Nullable account fields can be absent from older archives.
        const nullableAccountMigrations = new Set(['008-account-upi.sql', '009-account-phone.sql']);
        const compatible = migrations.slice();
        while (compatible.length && nullableAccountMigrations.has(compatible.at(-1)!.name) &&
          JSON.stringify(compatible) !== recorded) compatible.pop();
        if (JSON.stringify(compatible) !== recorded ||
          !tables.every(table => Array.isArray(snapshot?.records?.[table]))) {
          throw Error('Use a Fairshare backup made with the same app version.');
        }
        await client.query('ALTER TABLE expenses DISABLE TRIGGER USER');
        for (const table of tables) {
          if ((await client.query('SELECT 1 FROM ' + table + ' LIMIT 1')).rowCount) {
            throw Error('Restore into empty Fairshare storage.');
          }
          await client.query('INSERT INTO ' + table + ' SELECT * FROM json_populate_recordset(NULL::' +
            table + ', $1)', [JSON.stringify(snapshot.records[table])]);
        }
        await client.query('ALTER TABLE expenses ENABLE TRIGGER USER');
      });
    }
  } finally {
    await db.end();
  }
}
