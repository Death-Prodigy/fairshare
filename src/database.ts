export type Query = {
  dialect?: 'sqlite';
  stage?(sql: string, values?: unknown[]): void;
  query<T extends Record<string, unknown> = any>(sql: string, values?: any[]): Promise<{
    rows: T[];
    rowCount: number | null;
  }>;
};

export type Database = Query & (
  { connect(): Promise<Query & { release(): void }> }
  | { atomic<T>(work: (client: Query) => Promise<T>): Promise<T> }
);

export async function transaction<T>(db: Database, work: (client: Query) => Promise<T>) {
  if ('atomic' in db) return db.atomic(work);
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

// D1 commits writes as a single batch after the transaction's reads. Callers that
// need a result before commit provide the row implied by their validated inputs.
export async function write<T>(client: Query, sql: string, values: unknown[], preview?: () => T): Promise<T> {
  if (client.stage) {
    client.stage(sql.replace(/\s+RETURNING\b[\s\S]*$/i, ''), values);
    return preview?.() as T;
  }
  const { rows } = await client.query(sql, values);
  return rows[0];
}
