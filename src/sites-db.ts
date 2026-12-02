import type { Database, Query } from './database.js';
import { RequestError } from './request-error.js';
import type { D1, D1Statement, SqlValue } from './sites-types.js';

const jsonColumns = new Set([
  'payers', 'participants', 'allocations', 'items', 'defaultSplit', 'mentions', 'response', 'snapshot'
]);
const booleanColumns = new Set(['active', 'read']);

function decode(row: Record<string, any>) {
  for (const [key, value] of Object.entries(row)) {
    if (value !== null && jsonColumns.has(key)) row[key] = JSON.parse(value);
    if (booleanColumns.has(key)) row[key] = Boolean(value);
  }
  return row;
}

function encode(value: unknown): SqlValue {
  if (value == null) return null;
  if (typeof value === 'string' || typeof value === 'number') return value;
  if (typeof value === 'boolean') return Number(value);
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return JSON.stringify(value);
  throw Error('Unsupported D1 parameter.');
}

function statement(db: D1, sql: string, values: unknown[] = []) {
  const parameters: SqlValue[] = [];
  const prepared = db.prepare(sql.replace(/\$(\d+)/g, (_match, position) => {
    parameters.push(encode(values[Number(position) - 1]));
    return '?';
  }));
  return parameters.length ? prepared.bind(...parameters) : prepared;
}

function translate(sql: string) {
  return sql
    .replace(/ = ANY\((\$\d+)::uuid\[\]\)/g, ' IN (SELECT value FROM json_each($1))')
    .replace(/\s+FOR UPDATE(?: OF \w+)?$/g, '')
    .replace(/::text\b/g, '')
    .replace(/now\(\) \+ interval '7 days'/g, "strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+7 days')")
    .replace(/now\(\)/g, "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')")
    .replace(/h\.snapshot - 'group_id'/g, "json_remove(h.snapshot, '$.group_id')");
}

// D1 has no interactive transactions. The revision checks the reads used to
// plan each write batch. The first guarded update aborts all writes if stale.
const revision = 'SELECT revision FROM fairshare_revision WHERE id = 1';
const advance = `UPDATE fairshare_revision
  SET revision = CASE WHEN revision = $1 THEN revision + 1 ELSE -1 END WHERE id = 1`;

export function sitesDatabase(db: D1): Database {
  const current = async () => (await db.prepare(revision).all<{ revision: number }>()).results[0]?.revision ?? 0;

  function commit(writes: D1Statement[], expected?: number) {
    const guard = expected === undefined
      ? db.prepare('UPDATE fairshare_revision SET revision = revision + 1 WHERE id = 1')
      : statement(db, advance, [expected]);
    return db.batch<Record<string, any>>([
      db.prepare('INSERT OR IGNORE INTO fairshare_revision (id, revision) VALUES (1, 0)'),
      guard,
      ...writes
    ]);
  }

  async function query<T extends Record<string, unknown>>(sql: string, values: unknown[] = []) {
    const translated = translate(sql);
    const prepared = statement(db, translated, values);
    const read = /^SELECT\b/i.test(translated);
    // Standalone sign-in writes touch only sessions and new or expired OAuth
    // tokens. Consuming an active profile is staged with its account write.
    const auth = /^(?:INSERT INTO|DELETE FROM) (?:sessions|oauth_flows|oauth_profiles)\b/i.test(translated);
    const result = read || auth
      ? await prepared.all<Record<string, any>>()
      : (await commit([prepared]))[2];
    const rows = result.results.map(decode) as T[];
    return { rows, rowCount: read ? rows.length : result.meta.changes };
  }

  return {
    query,
    async atomic(work) {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const expected = await current();
        const writes: D1Statement[] = [];
        const client: Query = {
          async query(sql, values) {
            if (/^SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY$/.test(sql)) return { rows: [], rowCount: 0 };
            if (/^SELECT\b/i.test(sql)) return query(sql, values);
            throw Error('Stage D1 transaction writes before committing.');
          },
          stage(sql, values) { writes.push(statement(db, translate(sql), values)); },
          dialect: 'sqlite'
        };
        let result;
        try {
          result = await work(client);
        } catch (error) {
          if (error instanceof RequestError && await current() !== expected) continue;
          throw error;
        }
        if (writes.length) {
          try {
            await commit(writes, expected);
          } catch (error) {
            if (error instanceof Error && error.message.includes('fairshare_current_revision')) continue;
            throw error;
          }
        } else if (await current() !== expected) {
          continue;
        }
        return result;
      }
      throw new RequestError(409, 'Refresh the page and try again.');
    },
    dialect: 'sqlite'
  };
}
