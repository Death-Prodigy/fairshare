import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createWorker } from 'tesseract.js';

const require = createRequire(import.meta.url);
const langPath = join(dirname(require.resolve('@tesseract.js-data/eng')), '4.0.0_best_int');

type Fields = {
  title: string; date: string; total: number; tax: number; tip: number; discount: number;
  items: { title: string; amount: number }[];
};

export async function readReceipt(image: Buffer): Promise<Fields | null> {
  const worker = await createWorker('eng', 1, { langPath, cacheMethod: 'none' });
  try {
    const { data } = await worker.recognize(image);
    if (data.confidence < 40) return null;
    const lines = data.text.split('\n').map(line => line.trim()).filter(Boolean);
    const fields: Fields = { title: '', date: '', total: 0, tax: 0, tip: 0, discount: 0, items: [] };
    for (const line of lines) {
      const date = /\b\d{4}-\d{2}-\d{2}\b/.exec(line);
      if (date) {
        fields.date ||= date[0];
        continue;
      }
      const price = /^(.+?)\s+[$₹€£]?\s*(-?\d[\d,]*\.\d{2})$/.exec(line);
      if (!price) {
        if (!fields.title && /[a-z]/i.test(line)) fields.title = line;
        continue;
      }
      const name = price[1].trim();
      const amount = Math.round(Number(price[2].replaceAll(',', '')) * 100);
      if (!Number.isSafeInteger(amount)) continue;
      if (/^(grand\s+)?total\b/i.test(name) || /^amount due\b/i.test(name)) fields.total = amount;
      else if (/^(sales\s+)?tax\b/i.test(name)) fields.tax = amount;
      else if (/^(tip|gratuity)\b/i.test(name)) fields.tip = amount;
      else if (/^discount\b/i.test(name)) fields.discount = Math.abs(amount);
      else if (!/^(sub\s*total|cash|change|balance)\b/i.test(name) && amount > 0) {
        fields.items.push({ title: name, amount });
      }
    }
    return fields.total > 0 || fields.items.length ? fields : null;
  } finally {
    await worker.terminate();
  }
}
