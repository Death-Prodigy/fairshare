import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createWorker } from 'tesseract.js';
import { receiptFieldsFromText, type Fields } from './receipt-fields.js';

const require = createRequire(import.meta.url);
const langPath = join(dirname(require.resolve('@tesseract.js-data/eng')), '4.0.0_best_int');

export async function readReceipt(image: Buffer): Promise<Fields | null> {
  const worker = await createWorker('eng', 1, { langPath, cacheMethod: 'none' });
  try {
    const { data } = await worker.recognize(image);
    return receiptFieldsFromText(data);
  } finally {
    await worker.terminate();
  }
}
