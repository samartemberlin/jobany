// The names of the board's columns.

/** The columns that are always there, left to right. The run columns stand between Rejected and Closed. */
export const COLUMNS = [
  'To apply',
  'Applied',
  'Interview',
  'Rejected',
  'Closed',
  'Irrelevant',
] as const;

// Fixed, because Intl's short months change between versions ("Sept").
export const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(
  ' ',
);

/** What a run column's name looks like, for use inside a larger pattern. */
export const RUN_COLUMN = `(?:${MONTHS.join('|')}) \\d{2} · \\d{2}:\\d{2}(?: · (?:refilter|undo))?`;
const IS_RUN_COLUMN = new RegExp(`^${RUN_COLUMN}$`);

/** "Jan 05 · 03:10", or "Jan 05 · 03:10 · refilter". */
export function runColumnName(
  start: Date,
  timeZone: string,
  suffix?: 'refilter' | 'undo',
): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(start);
  const get = (type: string): string =>
    parts.find((p) => p.type === type)!.value.padStart(2, '0');
  const month = MONTHS[Number(get('month')) - 1]!;
  const name = `${month} ${get('day')} · ${get('hour')}:${get('minute')}`;
  return suffix ? `${name} · ${suffix}` : name;
}

export const isRunColumn = (name: string): boolean => IS_RUN_COLUMN.test(name);
