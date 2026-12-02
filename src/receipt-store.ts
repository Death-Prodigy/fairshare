import { randomUUID } from 'node:crypto';
import type { ReceiptStore } from './api.js';
import type { Database } from './database.js';
import { RequestError } from './request-error.js';
import type { ReceiptBucket } from './sites-types.js';

export function receiptStore(db: Database, scan: (image: Buffer) => Promise<unknown>): ReceiptStore {
  return {
    async upload(group, creator, mime, image) {
      const fields = await scan(image).catch(error => {
        console.error('Receipt scan:', error.message);
        return null;
      });
      const { rows: [receipt] } = await db.query(
        'INSERT INTO receipts (group_id, creator_id, mime, image) VALUES ($1, $2, $3, $4) RETURNING id',
        [group, creator, mime, image]);
      return { id: receipt.id, fields };
    },
    async read(client, group, receipt, viewer) {
      return (await client.query(visibleReceipt('r.mime, r.image'), [group, receipt, viewer])).rows[0] ?? null;
    }
  };
}

function visibleReceipt(columns: string) {
  return `SELECT ${columns} FROM receipts r WHERE r.group_id = $1 AND r.id = $2 AND
    (r.creator_id = $3 OR EXISTS (SELECT 1 FROM expenses e WHERE e.receipt_id = r.id AND e.deleted_at IS NULL))`;
}

export function sitesReceipts(db: Database, bucket: ReceiptBucket): ReceiptStore {
  return {
    async upload(group, creator, mime, image) {
      const id = randomUUID();
      const key = group + '/' + id;
      await bucket.put(key, image);
      try {
        const { rowCount } = await db.query(
          `INSERT INTO receipts (id, group_id, creator_id, mime)
           SELECT $1, $2, $3, $4 FROM memberships
           WHERE group_id = $2 AND account_id = $3 AND active`, [id, group, creator, mime]);
        if (!rowCount) throw new RequestError(403, 'Join this group to upload receipts.');
      } catch (error) {
        // Keep the file if D1 cannot confirm whether it committed the metadata.
        const result = await db.query('SELECT id FROM receipts WHERE id = $1', [id]).catch(() => null);
        if (result?.rowCount === 0) await bucket.delete(key);
        throw error;
      }
      return { id, fields: null };
    },
    async read(client, group, receipt, viewer) {
      const { rows: [record] } = await client.query(visibleReceipt('r.mime'), [group, receipt, viewer]);
      if (!record) return null;
      const file = await bucket.get(group + '/' + receipt);
      return file ? { mime: record.mime, image: Buffer.from(await new Response(file.body).arrayBuffer()) } : null;
    }
  };
}
