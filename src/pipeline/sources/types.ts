import type { Job } from '../keys.ts';

/** A posting as a source reports it; the run derives the key. */
export type ScanRow = Omit<Job, 'key'>;
/** A LinkedIn search that didn't bring all it could. */
export type Unreached = {
  location: string;
  query: string;
  remote?: boolean;
  why: 'blocked' | 'no time' | 'unreadable';
  /** Requests made for the page that failed. */
  tries: number;
};
/** "blocked after 9 tries" */
export const whyUnreached = ({
  why,
  tries,
}: Pick<Unreached, 'why' | 'tries'>): string =>
  why === 'blocked'
    ? `blocked after ${tries} ${tries === 1 ? 'try' : 'tries'}`
    : why;

export type SourceError = { company: string; error: string };
/** The rows found, plus what failed: one broken source never stops the others. */
export type SourceResult = ScanRow[] & { errors: SourceError[] };
