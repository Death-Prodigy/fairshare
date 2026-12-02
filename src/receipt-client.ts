import type { Item } from './ledger.js';

import { receiptFieldsFromText, type Fields } from './receipt-fields.js';

type Scan = { id: string; fields: Fields | null };

type OcrWorker = Awaited<ReturnType<typeof import('tesseract.js').createWorker>>;
let ocrWorker: OcrWorker | undefined;
let previousScan = Promise.resolve();

async function startOcr() {
  const modulePath = '/ocr/tesseract.esm.min.js';
  const { default: { createWorker } } = await import(modulePath) as { default: typeof import('tesseract.js') };
  const local = new URL('/ocr/', location.origin).href;
  return new Promise<OcrWorker>((resolve, reject) => {
    // Tesseract reports some language initialization failures through errorHandler only.
    createWorker('eng', 1, {
      langPath: local, workerPath: local + 'worker.min.js', corePath: local + 'tesseract-core-lstm.wasm.js',
      workerBlobURL: false, cacheMethod: 'none', errorHandler: reject
    }).then(resolve, reject);
  });
}

function scanInBrowser(file: File) {
  // Keep the language model loaded between scans in this tab. A user can
  // close the editor while scanning, so serialize work across editors.
  const scan = previousScan.then(async () => {
    try {
      ocrWorker ??= await startOcr();
      const { data } = await ocrWorker.recognize(file);
      return receiptFieldsFromText(data);
    } catch (error) {
      await ocrWorker?.terminate();
      ocrWorker = undefined;
      throw error;
    }
  });
  previousScan = scan.then(() => {}, () => {});
  return scan;
}

export function receiptFields(receiptId?: string | null) {
  return `<details>
  <summary>Receipt</summary>
  <label>Receipt image<input type="file" name="receipt-image" accept="image/png,image/jpeg"></label>
  <input type="hidden" name="receiptId" value="${receiptId ?? ''}">
  <button type="button" data-action="scan-receipt">Scan receipt</button>
  <p class="hint">Fairshare reads the image locally.</p>
  <p role="status" data-scan-status>${receiptId ? 'Receipt attached.' : ''}</p>
</details>`;
}

export async function scanReceipt(button: HTMLButtonElement, groupId: string, {
  upload, plainAmount, itemRow, splitFields
}: {
  upload: (path: string, payload: { mime: string; image: string }) => Promise<Scan>;
  plainAmount: (amount: number) => string;
  itemRow: (item: Item) => string;
  splitFields: (form: HTMLFormElement) => void;
}) {
  const form = button.form!;
  const input = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
  const file = input('receipt-image').files?.[0];
  const status = form.querySelector<HTMLElement>('[data-scan-status]')!;
  if (!file || !['image/png', 'image/jpeg'].includes(file.type) || file.size > 5_000_000) {
    status.textContent = 'Choose a PNG or JPEG up to 5 MB.';
    return;
  }
  const save = form.querySelector<HTMLButtonElement>('button[type="submit"], button.primary')!;
  button.disabled = save.disabled = true;
  status.textContent = 'Scanning receipt…';
  try {
    const image = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1]);
      reader.onerror = () => reject(Error('Choose the image again.'));
      reader.readAsDataURL(file);
    });
    const receipt = await upload('/groups/' + groupId + '/receipts', { mime: file.type, image });
    const { id } = receipt;
    const fields = document.documentElement.hasAttribute('data-sites')
      ? await scanInBrowser(file).catch(() => null) : receipt.fields;
    input('receiptId').value = id;
    input('mode').value = 'itemized';
    if (fields) {
      if (fields.title) input('title').value = fields.title.slice(0, 120);
      if (fields.date) input('date').value = fields.date;
      if (fields.total) input('total').value = plainAmount(fields.total);
      for (const field of ['tax', 'tip', 'discount'] as const) {
        input(field).value = fields[field] ? plainAmount(fields[field]) : '';
      }
      if (fields.items.length) form.querySelector('[data-item-list]')!.innerHTML =
        fields.items.map(item => itemRow({ ...item, users: [] })).join('');
    }
    splitFields(form);
    status.textContent = fields ? 'Review the scanned fields before saving.' : 'Enter the receipt items by hand.';
  } catch (error) {
    status.textContent = (error as Error).message;
  } finally {
    button.disabled = save.disabled = false;
  }
}
