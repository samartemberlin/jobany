// Names and hidden properties of Jobany's files in Drive.
import { createHash } from 'node:crypto';
import { isRunColumn, MONTHS, runColumnName } from '../trello/columns.ts';

export const POSTING_NAME = 'Job posting';
export const REVIEW_NAME = 'AI review';

/** The name as on the card, with "-" for what a file name can't hold. */
export const folderName = (title: string): string =>
  title
    .replace(/\p{Cf}/gu, '')
    .trim()
    .replace(/[/\\\p{Cc}\p{Zl}\p{Zp}]+|^\./gu, '-')
    .toWellFormed() || '-';

/** A name not yet in `taken`: two jobs can have the same card title. */
export function freeName(
  name: string,
  key: string,
  taken: Set<string>,
): string {
  const ends = [key.slice(-6), key].map(
    (end) => `${name} · ${folderName(end)}`,
  );
  return [name, ...ends].find((n) => !taken.has(n)) ?? ends[1]!;
}

/**
 * The month folder ("2027-01") of a run column such as "Jan 05 · 03:10", or null if the name isn't one of a run. The
 * column has no year: it is the last such day, counted from tomorrow because it may already be tomorrow there.
 */
export function monthFolder(column: string, now: Date): string | null {
  if (!isRunColumn(column)) return null;
  const [name = '', day] = column.split(' ');
  const month = String(MONTHS.indexOf(name) + 1).padStart(2, '0');
  const tomorrow = new Date(now.getTime() + 86_400_000).toISOString();
  const year = Number(tomorrow.slice(0, 4));
  return `${`${month}-${day}` <= tomorrow.slice(5, 10) ? year : year - 1}-${month}`;
}

/** "AI review (Jan 05 03:40)" */
export const reviewName = (at: Date, timezone: string): string =>
  `${REVIEW_NAME} (${runColumnName(at, timezone).replace(' · ', ' ')})`;

/** Google's limit for name and value of a property together, in bytes. */
const PROPERTY_MAX = 124;

/** The value as it is stored: a hash if it is too long. */
export function propertyValue(property: string, value: string): string {
  if (Buffer.byteLength(property + value) <= PROPERTY_MAX) return value;
  return `sha256:${createHash('sha256').update(value).digest('hex')}`;
}
