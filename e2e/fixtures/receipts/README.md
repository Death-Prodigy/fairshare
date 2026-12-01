# Receipt correction benchmark

Each PNG is an anonymized photograph of a real transaction. The source, photographer, redistribution license and changes are recorded alongside the labels in [expected.json](expected.json). The modified photographs are redistributed under CC BY-SA 4.0.

## Reproduce the baseline

From the repository root, install dependencies and Chromium, then run the two
browser flows against isolated local Fairshare instances:

```sh
npm ci
npx playwright install chromium --only-shell
npm run build
npm run test:affected -- e2e/fairshare-receipt.test.mjs e2e/receipt-benchmark.test.mjs
```

The benchmark emits a JSON report with the served commit, unedited extraction
results and comparisons to [expected.json](expected.json). To emit only the
report against an already running local app, run
`node e2e/browser.mjs receipt-benchmark` with `TARGET_URL` set to its origin
(default `http://127.0.0.1:43911`). The browser opens a fresh expense form for
each image and uses **Scan receipt**. The report scores the OCR response before
the expense form applies its defaults or the user makes manual edits.

## Baseline

Measured on Fairshare commit `9e4df51ccc6fb3b9336bfcf9956e6fb5a385bd36` with
the bundled English Tesseract model (`eng`, `4.0.0_best_int`, worker mode
`1`). **5 of 5 receipts needed correction.** Item descriptions and amounts
required the most corrections by count, at **16 of 16 each**. There were
**4 extraction failures in 5 attempts**. A failed extraction contributes
one correction for each readable expected field. The OCR response has no
currency field, so all three readable currencies required manual entry.

| Field | Corrections / scored | Unreadable label | Unavailable label |
| --- | ---: | ---: | ---: |
| Item description | 16 / 16 | 0 | 0 |
| Item amount | 16 / 16 | 0 | 0 |
| Merchant | 5 / 5 | 0 | 0 |
| Total | 5 / 5 | 0 | 0 |
| Date | 4 / 4 | 1 | 0 |
| Currency | 3 / 3 | 1 | 1 |
| **Total** | **49 / 49** | **2** | **1** |

For failed extractions, every readable value in the linked fixture labels
was missing from the response. Rows are numbered in verified printed order.

| Fixture | Field differences | Corrections / scored | Excluded labels |
| --- | --- | ---: | --- |
| Alves | Extraction failed. Missing merchant, date, total and descriptions and amounts for rows 1–6. | 15 / 15 | Currency unreadable |
| Bon Bini | Extraction failed. Missing merchant, total and descriptions and amounts for rows 1–2. | 6 / 6 | Date unreadable, currency unavailable |
| Combi | Extraction failed. Missing merchant, date, currency, total and the description and amount for row 1. | 6 / 6 | None |
| Oude | Merchant `real` was extracted as `J`. Date `2019-12-12`, currency `EUR` and total `1389` were missing. All six item rows differed as shown below. | 16 / 16 | None |
| Spar | Extraction failed. Missing merchant, date, currency, total and the description and amount for row 1. | 6 / 6 | None |

For Oude, the raw response had an empty date and zero for total, tax, tip and
discount. The scanner left the date and total unfilled by OCR. Amounts below
are minor units. The positional comparison found no rows beyond the six
expected positions.

| Row | Verified description and amount | Extracted description and amount |
| ---: | --- | --- |
| 1 | `RI GULASCH A.D.KEU` · 827 | `i SUMME EUR` · 1389 |
| 2 | `MERLOT GRAND SUD V` · 139 | `RUCKGELD EUR` · 111 |
| 3 | `KARTOFFELN LOSE` · 170 | `ERNI0% 0,82 11568` · 1280 |
| 4 | `TIP KAFFEEWEISSER` · 75 | Missing |
| 5 | `rBIO ITAL.KRAEUT 5` · 79 | Missing |
| 6 | `CREME FRAICHE 30%` · 99 | Missing |

## Scoring

1. Run the receipt extraction entry point once per PNG using the same app revision and OCR configuration. Save the unedited results and record the revision and configuration. Use only the fixture pixels as input.
2. Compare merchant and visible item descriptions after Unicode NFKC normalization, case folding, trimming and collapsing whitespace. Preserve punctuation, digits and printed abbreviations. Compare the transaction date in ISO YYYY-MM-DD form, currency as a three-letter ISO 4217 code, and the final printed total and item amounts as integers in the currency's minor unit. For a receipt with unreadable or unavailable currency, interpret amounts using the decimal precision printed on the receipt. Resolve separators from the receipt's printed format.
3. Match line items in printed order, preserving duplicates. Compare the description and the extended amount for each merchandise row. Exclude payment, tender, change, tax and subtotal summaries. An extra row, a missing readable row, or a mismatch on any readable field requires a correction. An extraction failure counts as a correction when the fixture has a readable expected field.
4. Record `unreadable` for visible values whose content cannot be established from the fixture, and `unavailable` for absent or cropped values. Tally those two statuses separately by field. Exclude each such value from mismatch comparisons, retaining any readable fields in the same row. Do not substitute information from the source page or guess an omitted value.
5. Report **receipts needing at least one correction / total receipts scored**. Count each receipt with a readable expected value once in the denominator, and each receipt with one or more corrections once in the numerator. Keep per-receipt results with the field mismatches and both status tallies so another run can be compared directly.

Bon Bini prints `06/03/2019` without enough context to resolve month and day
from the fixture. It also omits a currency marker. Alves prints `FL`, which
does not identify a unique ISO currency from the fixture alone. The Combi and
real receipts retain their original creases.

## Tally voluntary reviews after the first verified deploy

Open `/healthz` on the deployed Fairshare release. Check that `status` and
`database` are both `ok`, and that `commit` matches the verified release SHA.
Use that release's **Scan receipt** action for the voluntary review.

Count each receipt once across the review, including when someone retries a scan.
Use one of these outcomes for each receipt:

- **Reviewed.** The extraction succeeded and the receipt was readable enough to check.
  Count it as corrected if any extracted field needed a manual edit or entry,
  even if several fields changed.
- **Unreadable.** The source receipt was too hard to read to check the extraction.
- **Failed.** The source receipt was readable but the scan returned no extraction.

The correction rate divides corrected receipts by reviewed receipts. Unreadable
receipts and failed extractions have separate totals outside that rate.

From the repository root, enter the four totals as reviewed, corrected, unreadable
and failed. This fictional example records one corrected receipt out of three
reviewed, with one unreadable receipt and one failed extraction.

```sh
node scripts/receipt-correction-tally.mjs 3 1 1 1
```

Each write replaces the previous totals. Enter updated totals for the whole
review to revise them, or enter four zeros to clear the counts. Use a fresh tally
for a different release. Run the command with no arguments to show the saved
totals. The tally stores only the four counts in the ignored local file
`.fairshare/receipt-correction-tally.json` and makes no network calls.
