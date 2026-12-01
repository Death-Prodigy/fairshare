import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const directory = '.fairshare';
const file = join(directory, 'receipt-correction-tally.json');
const empty = { reviewed: 0, corrected: 0, unreadable: 0, failed: 0 };
const countsAreValid = ({ reviewed, corrected, unreadable, failed }) =>
  [reviewed, corrected, unreadable, failed].every(count => Number.isSafeInteger(count) && count >= 0) &&
  corrected <= reviewed;

async function readTally() {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return empty;
    throw error;
  }
}

async function saveTally(tally) {
  await mkdir(directory, { recursive: true });
  const temporary = join(directory, `receipt-correction-tally-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, JSON.stringify(tally) + '\n');
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function main(args) {
  let tally;
  if (args.length) {
    const [reviewed, corrected, unreadable, failed] = args.map(Number);
    tally = { reviewed, corrected, unreadable, failed };
    if (args.length !== 4 || !args.every(value => /^\d+$/.test(value)) || !countsAreValid(tally)) {
      console.error('Enter four whole counts in this order: reviewed, corrected (at most reviewed), unreadable, failed.');
      process.exitCode = 1;
      return;
    }
    await saveTally(tally);
  } else {
    tally = await readTally();
    if (!countsAreValid(tally)) throw new Error('Invalid tally');
  }

  const { reviewed, corrected, unreadable, failed } = tally;
  console.log(`Receipts reviewed: ${reviewed}`);
  console.log(`Receipts needing correction: ${corrected}`);
  console.log(`Unreadable receipts: ${unreadable}`);
  console.log(`Failed extractions: ${failed}`);
  console.log(reviewed
    ? `Correction rate: ${(100 * corrected / reviewed).toFixed(1)}%`
    : 'No receipts reviewed yet.');
}

const args = process.argv.slice(2);
try {
  await main(args);
} catch {
  console.error(args.length
    ? 'Make .fairshare/receipt-correction-tally.json writable and enter the counts again.'
    : 'Check .fairshare/receipt-correction-tally.json or enter the four counts again.');
  process.exitCode = 1;
}
