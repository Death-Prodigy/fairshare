const normalize = value => typeof value === 'string'
  ? value.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ')
  : value;

export function scoreReceipts(scans) {
  const fields = Object.fromEntries(
    ['merchant', 'date', 'currency', 'total', 'item description', 'item amount'].map(field =>
      [field, { corrections: 0, scored: 0, unreadable: 0, unavailable: 0 }])
  );
  const receipts = scans.map(({ expected, extracted }) => {
    const differences = [];
    const unscored = [];
    let scored = 0;
    function compare(field, want, got, row) {
      const tally = fields[field];
      if (want === 'unreadable' || want === 'unavailable') {
        tally[want]++;
        unscored.push({ field, row, status: want });
        return;
      }

      tally.scored++;
      scored++;
      const matches = field === 'merchant' || field === 'item description'
        ? normalize(want) === normalize(got) : want === got;
      if (matches) return;
      tally.corrections++;
      differences.push({ field, row, expected: want, extracted: got ?? null });
    }
    compare('merchant', expected.merchant, extracted?.title || undefined);
    compare('date', expected.date, extracted?.date || undefined);
    compare('currency', expected.currency, extracted?.currency);
    compare('total', expected.total, extracted?.total || undefined);

    const items = extracted?.items ?? [];
    if (Array.isArray(expected.lineItems)) {
      for (const [index, item] of expected.lineItems.entries()) {
        compare('item description', item.description, items[index]?.title, index + 1);
        compare('item amount', item.amount, items[index]?.amount, index + 1);
      }
    } else {
      unscored.push({ field: 'line items', status: expected.lineItems });
    }
    const extraRows = Array.isArray(expected.lineItems) ? items.slice(expected.lineItems.length) : [];
    return { image: expected.image, extracted, differences, unscored, extraRows, scored,
      needsCorrection: differences.length > 0 || extraRows.length > 0 };
  });
  const scoredReceipts = receipts.filter(receipt => receipt.scored > 0);
  return {
    receiptsNeedingCorrection: scoredReceipts.filter(receipt => receipt.needsCorrection).length,
    receiptsScored: scoredReceipts.length,
    extractionFailures: receipts.filter(receipt => receipt.extracted === null).map(receipt => receipt.image),
    fields,
    receipts
  };
}
