// The comment that follows each of Jobany's moves. It explains the move and shows that it wasn't the user's.
import { oneLine } from '../record/log.ts';
import { plain } from '../score/plain.ts';
import { isRunColumn, RUN_COLUMN } from './columns.ts';

export type Marker = { to: string; why: string; from: string };

const WHY_MAX = 400;
const COLUMN = `${RUN_COLUMN}|[^·\\n]+`;
// The whole comment, so a comment that quotes a marker is none.
const MARKER = new RegExp(
  `^jobany: moved to (${COLUMN}) · ([^·\\n]+) · from (${COLUMN})$`,
);

/** "·" separates the parts of a marker, so only the name of a run column may have it. */
const withoutDots = (s: string): string => s.replaceAll('·', '-');

/** A column's name as a marker writes it. */
export function nameInMarker(column: string): string {
  const name = oneLine(column);
  return isRunColumn(name) ? name : withoutDots(name);
}

/** "jobany: moved to Irrelevant · score 2, minimum 3 · from Jan 05 · 03:10". `why` may quote the posting. */
export function moveMarker({ to, why, from }: Marker): string {
  const reason = withoutDots(plain(why, WHY_MAX)) || 'no reason given';
  return `jobany: moved to ${nameInMarker(to)} · ${reason} · from ${nameInMarker(from)}`;
}

export function parseMarker(comment: string): Marker | null {
  const m = MARKER.exec(comment);
  return m && { to: m[1]!, why: m[2]!, from: m[3]! };
}
