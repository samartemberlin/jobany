// The rows of a record, and the log line each of them makes.
import type { Verdict } from '../filter/judge.ts';
import type { Job } from '../pipeline/keys.ts';
import { oneLine, type RunLog } from './log.ts';

export const STAGES = [
  'known',
  'duplicate',
  'filtered',
  'card',
  'card_failed',
  'over_limit',
] as const;
export type Stage = (typeof STAGES)[number];

/** A line of jobs.jsonl: one job found and what became of it. */
export type JobRow = {
  key: string;
  url: string;
  title: string;
  company: string;
  location: string | null;
  posted: string | null;
  deadline: string | null;
  source: string | null;
  query: string | null;
  text: string | null;
  employment_type: string | null;
  stage: Stage;
  rule: string | null;
  /** For a card what spoke for it (`passed` of the verdict), for a duplicate the other key of the same job. */
  evidence: Verdict['evidence'] | string[];
  profile: string | null;
  card_url: string | null;
  drive_url: string | null;
  error: string | null;
};

/** The row of a job; what is left out of `more` is null. */
export const rowOf = (
  job: Job,
  stage: Stage,
  more: Partial<JobRow> = {},
): JobRow => ({
  key: job.key,
  url: job.url,
  title: job.title,
  company: job.company,
  location: job.location ?? null,
  posted: job.posted ?? null,
  deadline: job.deadline ?? null,
  source: job.source ?? null,
  query: job.query ?? null,
  text: job.jd ?? null,
  employment_type: job.employment_type ?? null,
  stage,
  rule: null,
  evidence: null,
  profile: null,
  card_url: null,
  drive_url: null,
  error: null,
  ...more,
});

/** A line of scores.jsonl: one card. */
export type ScoreRow = {
  key: string;
  title: string;
  company: string;
  url: string;
  card_url: string;
  fit: number | null;
  reason: string | null;
  gap: string | null;
  points: { id: string; value: number; quote: string }[];
  /** Null if the card stays unscored; `error` says why. */
  total: number | null;
  minimum: number;
  previous_score: number | null;
  moved_to: string | null;
  prompt_version: string;
  model: string;
  tokens: number;
  seconds: number;
  error: string | null;
};

/** A line of moves.json. `planned` is written before the move, `done` or `skipped` after it. */
export type MoveRow = {
  cardId: string;
  key: string;
  kind: 'out' | 'back' | 'add';
  from: string | null;
  to: string;
  state: 'planned' | 'done' | 'skipped';
  why: string;
};

function dropReason({ rule, evidence }: JobRow): string {
  if (!evidence || Array.isArray(evidence)) return rule ?? 'no rule';
  return `${rule} ${evidence.field} "${oneLine(evidence.matched)}"`;
}

function cardDetail(row: JobRow): string {
  const passed = Array.isArray(row.evidence) ? row.evidence : [];
  const title = passed.find((p) => p.startsWith('title '))?.slice(6);
  return [
    row.profile && oneLine(`profile ${row.profile} ${title ?? ''}`),
    row.drive_url ? 'drive ok' : 'no drive folder',
    !row.text && 'no text',
  ]
    .filter(Boolean)
    .join(' · ');
}

export function logJob(log: RunLog, row: JobRow): void {
  const name = oneLine(`${row.company} — ${row.title}`);
  const error = oneLine(row.error);
  switch (row.stage) {
    case 'known':
      log.decision('KNOWN', row.key, name);
      break;
    case 'duplicate': {
      const same = Array.isArray(row.evidence) ? row.evidence.join(', ') : '';
      log.decision(
        'DUPLICATE',
        row.key,
        name,
        same && `same as ${oneLine(same)}`,
      );
      break;
    }
    case 'filtered':
      log.decision('FILTERED', row.key, name, dropReason(row));
      break;
    case 'card':
      log.decision('CARD', row.key, name, cardDetail(row));
      break;
    case 'over_limit':
      log.decision('OVER_LIMIT', row.key, name, 'no card, too many in one run');
      break;
    case 'card_failed':
      log.decision('ERROR', row.key, `no card: ${error || 'unknown reason'}`);
      return;
  }
  if (!error) return;
  const without = row.stage === 'card' && !row.text;
  log.decision(
    'ERROR',
    row.key,
    without ? `${error} · card made without text` : error,
  );
}

const signed = (n: number): string => (n < 0 ? `−${-n}` : `+${n}`);

export function logScore(log: RunLog, row: ScoreRow): void {
  const error = oneLine(row.error);
  if (row.total === null) {
    log.decision('ERROR', row.key, `not scored: ${error || 'unknown reason'}`);
    return;
  }
  const points = row.points.map((p) => `${p.id} ${signed(p.value)}  `).join('');
  log.decision(
    'SCORED',
    row.key,
    `fit ${row.fit}  ${points}= ${row.total}`,
    `minimum ${row.minimum} · ${row.moved_to ? `to ${oneLine(row.moved_to)}` : 'stays'}`,
  );
  if (error) log.decision('ERROR', row.key, error);
}

export function logMove(log: RunLog, row: MoveRow): void {
  if (row.state === 'planned') return;
  log.decision(
    row.state === 'done' ? 'MOVED' : 'SKIPPED',
    row.key,
    `→ ${oneLine(row.to)}`,
    oneLine(row.why),
  );
}
