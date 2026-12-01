export type SqlValue = string | number | null;

export type D1Statement = {
  bind(...values: SqlValue[]): D1Statement;
  all<T>(): Promise<D1Result<T>>;
};

export type D1Result<T> = {
  results: T[];
  meta: { changes: number };
};

export type D1 = {
  prepare(sql: string): D1Statement;
  batch<T>(statements: D1Statement[]): Promise<D1Result<T>[]>;
};

export type ReceiptBucket = {
  put(key: string, bytes: Uint8Array): Promise<unknown>;
  get(key: string): Promise<{ body: ReadableStream<Uint8Array> } | null>;
  delete(key: string): Promise<void>;
};
