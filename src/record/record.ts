// What a run fetched and decided, as files that become artifacts of the user's private repo.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RESERVED_IDS } from '../config/schema.ts';
import { type Unreached, whyUnreached } from '../pipeline/sources/types.ts';
import { countJob, countScore, newCounts, sumOf, tables } from './counts.ts';
import { Dropped } from './dropped.ts';
import {
  copyConfig,
  createWriter,
  folderBytes,
  uniqueNames,
  type Writer,
} from './files.ts';
import { createLog, oneLine, type RunLog } from './log.ts';
import { droppedPage, plain, tablePage } from './page.ts';
import { createRedact, redactAll } from './redact.ts';
import {
  type JobRow,
  logJob,
  logMove,
  logScore,
  type MoveRow,
  type ScoreRow,
} from './rows.ts';

export type Start = {
  workflow: string;
  inputs: Record<string, string>;
  config_commit: string;
  code_commit: string;
  /** Cards on the board. */
  cards: number;
};

/** A search that wasn't reached. */
export type Missed = {
  source: string;
  query: string;
  place: string;
  remote?: boolean;
  why: Unreached['why'];
  tries: number;
  /** In how many runs in a row, this one included. */
  times: number;
};

export type Summary = {
  /** The key of every job found. Each needs exactly one row. */
  found: string[];
  /** Per step. */
  seconds: Record<string, number>;
  /** Per source. */
  retries: Record<string, number>;
  blocks: Record<string, number>;
  missed: Missed[];
  /** What a person should do. */
  todo: string[];
  /** Why the run stopped early. */
  error: string | null;
};

export type RecordWriter = {
  /** Logs the start line; the commits are saved in summary.json. */
  start(start: Start): void;
  /** These three write the row and its log line. `why` is the verdict's. */
  job(row: JobRow, why?: string | null): void;
  score(row: ScoreRow): void;
  move(row: MoveRow): void;
  raw(name: string, body: string): void;
  log: RunLog;
  /**
   * Call it also after a crash. `bytes` is without the last lines of the log, which name the size. `page` is Markdown for GitHub's run
   * page.
   */
  finish(summary: Summary): Promise<{ bytes: number; page: string }>;
};

/** GitHub Free includes 500 MB of artifacts for private repos. */
const LIMIT_MB = 400;
const RECORD_DAYS = 90;
const RAW_DAYS = 14;

/** These have no `why`. */
const builtIn = new Set<string | null>(RESERVED_IDS);

const mb = (bytes: number): string => `${(bytes / 1e6).toFixed(1)} MB`;

/** What to say if 90 days of runs like this one need more than 400 MB, else null. `raw` is deleted after 14 days. */
export function storageWarning(record: number, raw: number): string | null {
  const total = record * RECORD_DAYS + raw * RAW_DAYS;
  if (total <= LIMIT_MB * 1e6) return null;
  return `WARNING: ${RECORD_DAYS} days of runs like this one need ${mb(total)} before zipping (record ${mb(record)} for ${RECORD_DAYS} days, raw ${mb(raw)} for ${RAW_DAYS}), more than ${LIMIT_MB} MB`;
}

/** Each job needs exactly one row. Logs which have none, several, or were never found, and returns how many. */
function checkOutcomes(
  found: Set<string>,
  outcomes: Map<string, string[]>,
  log: RunLog,
): { missing: number; repeated: number; unknown: number } {
  const result = { missing: 0, repeated: 0, unknown: 0 };
  for (const key of found) {
    if (outcomes.has(key)) continue;
    result.missing++;
    log.decision('ERROR', key, 'job without a record');
  }
  for (const [key, stages] of outcomes) {
    if (stages.length > 1) {
      result.repeated++;
      const text = `job recorded ${stages.length} times: ${stages.join(', ')}`;
      log.decision('ERROR', key, text);
    }
    if (!found.has(key)) {
      result.unknown++;
      log.decision('ERROR', key, 'job recorded but not among those found');
    }
  }
  return result;
}

function missedText(missed: Missed): string {
  const { query, place, remote, times } = missed;
  const where = oneLine(place) + (remote ? ', remote' : '');
  const again = times >= 3 ? ` · missed ${times} times in a row` : '';
  return `"${oneLine(query)}" · ${where} · ${whyUnreached(missed)}${again}`;
}

const pairs = (o: Record<string, string | number>): string =>
  Object.entries(o)
    .map(([name, value]) => `${name} ${value}`)
    .join(', ') || 'none';

/** Rows are written at once, so a run that is killed leaves everything but dropped.json and summary.json. */
export function openRecord(o: {
  dir: string;
  /** `ingest` or `score`, with `-2` for a repeat. */
  part: string;
  configDir: string;
  secrets: string[];
  now?: () => Date;
  print?: (line: string) => void;
}): RecordWriter {
  const { now = () => new Date(), print = console.log } = o;
  const redact = createRedact(o.secrets);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(o.part))
    throw new Error('a part has only small letters, digits and "-"');
  const recordDir = join(o.dir, `record-${o.part}`);
  const rawDir = join(o.dir, `raw-${o.part}`);
  mkdirSync(o.dir, { recursive: true });
  // These throw if the folder is there: a record is never overwritten.
  mkdirSync(recordDir);
  mkdirSync(rawDir);

  const writer: Writer = createWriter(recordDir, (name, reason) =>
    log.decision('ERROR', name, `not saved: ${reason}`),
  );
  const { attempt } = writer;
  const append = (name: string, row: unknown) =>
    writer.append(name, () => JSON.stringify(row));
  const save = (name: string, value: unknown) =>
    attempt(name, () =>
      writeFileSync(
        join(recordDir, name),
        `${JSON.stringify(redactAll(value, redact), null, 1)}\n`,
      ),
    );
  const log = createLog({
    redact,
    now,
    write(line) {
      print(line);
      writer.append('log.txt', () => line);
    },
  });

  const started = now();
  let start: Start | null = null;
  const rawName = uniqueNames();
  const outcomes = new Map<string, string[]>();
  const scored = new Set<string>();
  let scoredAgain = 0;
  const counts = newCounts();
  const dropped = new Dropped();

  attempt('jobs.jsonl', () => writeFileSync(join(recordDir, 'jobs.jsonl'), ''));
  log.line(
    `record of "${o.part}", ${started.toISOString().slice(0, 10)}, times in UTC`,
  );
  copyConfig(o.configDir, recordDir, redact, log, writer);

  return {
    log,
    start(given) {
      start = given;
      log.line(
        oneLine(
          `start: ${given.workflow} · inputs: ${pairs(given.inputs)} · config ${given.config_commit} · code ${given.code_commit} · ${given.cards} cards on the board`,
        ),
      );
    },
    job(given, why = null) {
      const row = redactAll(given, redact);
      countJob(counts, row);
      // A copy, as a short piece cut out of a long text keeps all of that text in memory.
      const kept: JobRow = JSON.parse(JSON.stringify({ ...row, text: null }));
      const key: string = JSON.parse(JSON.stringify(given.key));
      outcomes.set(key, [...(outcomes.get(key) ?? []), kept.stage]);
      if (row.stage === 'filtered') dropped.add(kept, why);
      append('jobs.jsonl', row);
      logJob(log, row);
      if (row.stage === 'filtered' && !why && !builtIn.has(row.rule))
        log.decision('ERROR', row.key, `no "why" for the rule ${row.rule}`);
    },
    score(given) {
      const row = redactAll(given, redact);
      countScore(counts, row);
      append('scores.jsonl', row);
      logScore(log, row);
      if (scored.has(given.key)) {
        scoredAgain++;
        log.decision('ERROR', given.key, 'score recorded twice');
      }
      scored.add(given.key);
    },
    move(given) {
      const row = redactAll(given, redact);
      append('moves.json', row);
      logMove(log, row);
    },
    raw(name, body) {
      // One name for all of them: on a full disk each would fail.
      attempt(`raw-${o.part}`, () =>
        writeFileSync(join(rawDir, rawName(redact(name))), redact(body), {
          flag: 'wx',
        }),
      );
    },
    async finish(summary) {
      const { found: keys, ...rest } = summary;
      const found = new Set(keys);
      const { missing, repeated, unknown } = checkOutcomes(
        found,
        outcomes,
        log,
      );
      for (const m of summary.missed)
        log.decision('MISSED', m.source, missedText(m));

      const problems: string[] = [];
      if (summary.error)
        problems.push(`stopped early: ${oneLine(summary.error)}`);
      if (missing + repeated + unknown > 0) {
        const sum = sumOf(counts.stages);
        problems.push(
          `the counts don't add up: ${found.size} jobs found, ${sum} recorded, difference ${sum - found.size}; ${missing} without a record, ${repeated} recorded more than once, ${unknown} not among those found`,
        );
      }
      if (scoredAgain > 0)
        problems.push(`scores recorded more than once: ${scoredAgain}`);
      // Asked again after each file, as writing one may add to it.
      const allProblems = () => {
        const failures = writer.failures();
        return failures
          ? [...problems, `the record is incomplete: ${failures}`]
          : problems;
      };

      const groups = dropped.groups();
      save('dropped.json', groups);
      save('summary.json', {
        part: o.part,
        started: started.toISOString(),
        finished: now().toISOString(),
        start,
        found: found.size,
        ...counts,
        ...rest,
        problems: allProblems(),
      });

      const atEnd = tables(counts, found.size);
      for (const { rows } of atEnd)
        for (const [name, n] of rows)
          log.line(`${name.padEnd(18)}${String(n).padStart(6)}`);
      for (const p of allProblems()) log.decision('ERROR', o.part, p);
      log.line(`seconds: ${pairs(summary.seconds)}`);
      log.line(
        `retries: ${pairs(summary.retries)} · blocks: ${pairs(summary.blocks)}`,
      );
      for (const t of summary.todo) log.line(`to do: ${oneLine(t)}`);

      const size = attempt('size', () => folderBytes(recordDir)) ?? 0;
      const rawSize = attempt('size', () => folderBytes(rawDir)) ?? 0;
      log.line(`size: record ${mb(size)}, raw ${mb(rawSize)}`);
      const warning = storageWarning(size, rawSize);
      if (warning) log.line(warning);

      const page = [
        ...allProblems().map((p) => `**${plain(redact(p), 1000)}**`),
        ...summary.todo.map((t) => `To do: ${plain(redact(t), 1000)}`),
        ...atEnd.map(tablePage),
        groups.length > 0 ? '### Dropped by the filters' : '',
        droppedPage(groups.map((g) => redactAll(g, redact))),
      ];
      return {
        bytes: size + rawSize,
        page: page.filter(Boolean).join('\n\n'),
      };
    },
  };
}
