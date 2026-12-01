import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { PNG } from 'pngjs';

const directory = new URL('./fixtures/receipts/', import.meta.url);

function checkValue(value, validate) {
  if (value === 'unavailable' || value === 'unreadable') return;
  assert.ok(validate(value), `Invalid expected value: ${JSON.stringify(value)}`);
}

const text = value => typeof value === 'string' && value.trim().length > 0;

test('every real receipt image has source terms and explicit scoring values', () => {
  const receipts = JSON.parse(readFileSync(new URL('expected.json', directory), 'utf8'));
  assert.ok(receipts.length >= 5);
  assert.deepEqual(
    receipts.map(receipt => receipt.image).sort(),
    readdirSync(directory).filter(file => file.endsWith('.png')).sort(),
  );
  assert.equal(new Set(receipts.map(receipt => receipt.source.url)).size, receipts.length);

  let unreadable = false;
  for (const { image, source, merchant, date, currency, total, lineItems } of receipts) {
    const bytes = readFileSync(new URL(image, directory));
    const decoded = PNG.sync.read(bytes);
    assert.ok(decoded.width > 0 && decoded.height > 0, image);
    for (let offset = 8; offset < bytes.length;) {
      const size = bytes.readUInt32BE(offset);
      const type = bytes.toString('ascii', offset + 4, offset + 8);
      assert.ok(['IHDR', 'IDAT', 'IEND'].includes(type), `${image}: unexpected PNG chunk ${type}`);
      offset += size + 12;
    }

    assert.equal(new URL(source.url).protocol, 'https:');
    assert.ok(text(source.author));
    assert.equal(source.license, 'https://creativecommons.org/licenses/by-sa/4.0/');
    assert.ok(text(source.edits));
    checkValue(merchant, text);
    checkValue(date, value => /^\d{4}-\d{2}-\d{2}$/.test(value) &&
      new Date(value).toISOString().slice(0, 10) === value);
    checkValue(currency, value => /^[A-Z]{3}$/.test(value));
    checkValue(total, Number.isSafeInteger);
    checkValue(lineItems, items => {
      if (!Array.isArray(items) || items.length === 0) return false;
      for (const { description, amount } of items) {
        checkValue(description, text);
        checkValue(amount, Number.isSafeInteger);
        unreadable ||= [description, amount].includes('unreadable');
      }
      return true;
    });
    unreadable ||= [merchant, date, currency, total, lineItems].includes('unreadable');
  }
  assert.ok(unreadable, 'Expected at least one explicitly unreadable value');
});
