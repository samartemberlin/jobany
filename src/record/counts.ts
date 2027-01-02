// Counts for summary.json and the tables at the end of a run.
import { type JobRow, type ScoreRow, STAGES } from './rows.ts';

type Tally = Record<string, number>;

/** No prototype, so that a search word like "__proto__" is counted too. */
const empty = <T>(): Record<string, T> => Object.create(null);

export const newCounts = () => ({
  stages: Object.fromEntries(STAGES.map((stage) => [stage, 0])) as Tally,
  /** By source and stage. */
  sources: empty<Tally>(),
  /** By search word and stage. */
  queries: empty<Tally>(),
  rules: empty<number>(),
  /** Cards made without a posting text, by source. */
  without_text: empty<number>(),
  /** Cards by score, or `unscored`. */
  scores: empty<number>(),
  /** Cards with an error when scored, unscored or not. */
  score_errors: 0,
});
export type Counts = ReturnType<typeof newCounts>;

function add(tally: Tally, name: string): void {
  tally[name] = (tally[name] ?? 0) + 1;
}

export function countJob(counts: Counts, row: JobRow): void {
  const { stage, query, rule, text } = row;
  const source = row.source ?? 'unknown';
  add(counts.stages, stage);
  counts.sources[source] ??= empty();
  add(counts.sources[source], stage);
  if (query) {
    counts.queries[query] ??= empty();
    add(counts.queries[query], stage);
  }
  if (stage === 'filtered') add(counts.rules, rule ?? 'no rule');
  if (stage === 'card' && !text) add(counts.without_text, source);
}

export function countScore(counts: Counts, row: ScoreRow): void {
  add(counts.scores, row.total === null ? 'unscored' : String(row.total));
  if (row.error) counts.score_errors++;
}

export const sumOf = (tally: Tally): number =>
  Object.values(tally).reduce((sum, n) => sum + n, 0);

export type Table = { title: string; rows: [string, number][] };

/** Jobs by stage and cards by score. A part that only scores has no table of jobs. */
export function tables(counts: Counts, found: number): Table[] {
  const recorded = sumOf(counts.stages);
  const scored = sumOf(counts.scores);
  const result: Table[] = [];
  if (found > 0 || recorded > 0 || scored === 0)
    result.push({
      title: 'Jobs',
      rows: [
        ...Object.entries(counts.stages),
        ['sum', recorded],
        ['found', found],
        ['cards without text', sumOf(counts.without_text)],
      ],
    });
  if (scored > 0) {
    const { unscored = 0, ...scores } = counts.scores;
    result.push({
      title: 'Cards by score',
      rows: [
        ...Object.entries(scores)
          .sort(([a], [b]) => Number(b) - Number(a))
          .map(([score, n]): [string, number] => [`score ${score}`, n]),
        ['unscored', unscored],
        ['sum', scored],
        ['with an error', counts.score_errors],
      ],
    });
  }
  return result;
}
