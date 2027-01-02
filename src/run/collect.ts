// From the search to the jobs that pass the filters, with their texts. Every other job found gets its record row here;
// the row of a job that passed is written by whoever makes its card.
import type { Config } from '../config/schema.ts';
import { judge, type Verdict } from '../filter/judge.ts';
import { placeFinder } from '../filter/places.ts';
import { fetchJd } from '../pipeline/jd.ts';
import type { Job } from '../pipeline/keys.ts';
import type { CallOpts, LlmConfig } from '../pipeline/llm.ts';
import type { SourceError } from '../pipeline/sources/types.ts';
import type { RecordWriter } from '../record/record.ts';
import { rowOf } from '../record/rows.ts';
import { asOnCard, FIELD_MAX } from '../trello/card-text.ts';
import { type ScanOutput, scanAll, splitDuplicates } from './scan.ts';
import { buildScanPlan, type Search } from './sources-plan.ts';
import { fetchTexts, isLinkedin } from './texts.ts';
import { translateTitles } from './translate.ts';

export type PassedJob = {
  /** As its card will show it. Holds the only copy of the text: delete `job.jd` once the card is made. */
  job: Job;
  verdict: Verdict;
  /** The listed place that keeps the job, for its card: "Berlin" of "Hamburg; Berlin". */
  place: string | null;
  text: 'ok' | 'missing';
  /** Why the text is missing, for the record. */
  textError?: string;
  titleEn?: string;
};

export type Outcome = {
  /** The key of every job found = known + filtered + duplicates + passed. */
  found: string[];
  /** Rows that were a job already found. */
  repeats: number;
  known: number;
  filtered: number;
  duplicates: number;
  passed: number;
  /** Jobs dropped, by rule and then by its phrase, which is '' if a list was searched in vain. */
  rules: Map<string, Map<string, number>>;
  sourceErrors: SourceError[];
  /** LinkedIn searches, as the search gave them back. */
  unreached: ScanOutput['unreached'];
  /** Jobs that passed without a text. */
  withoutText: { linkedin: number; other: number };
  /** Per step. */
  seconds: Record<'search' | 'texts' | 'translate', number>;
};

export type CollectDeps = {
  llm: LlmConfig;
  runImpl?: CallOpts['runImpl'];
  scan?: typeof scanAll;
  fetchJd?: typeof fetchJd;
  graceMs?: number;
};

// A short piece cut out of a page keeps the whole page in memory; a copy doesn't.
const copy = (job: Job): Job => structuredClone(job);

export async function collect(o: {
  config: Pick<Config, 'sources' | 'filters'>;
  /** Keys of all cards on the board. */
  known: Set<string>;
  /** Searches the last run didn't reach. */
  first: Search[];
  /** Epoch ms. Each step has its own, so a search that takes all its time leaves the texts theirs. */
  deadlines: { search: number; texts: number };
  deps: CollectDeps;
  record: RecordWriter;
}): Promise<{ passed: PassedJob[]; outcome: Outcome }> {
  const { config, deadlines, deps, record } = o;
  const { graceMs } = deps;
  const log = (s: string) => record.log.line(s);
  const onRaw = (name: string, body: string) => record.raw(name, body);

  const seconds: Outcome['seconds'] = { search: 0, texts: 0, translate: 0 };
  async function timed<T>(
    step: keyof typeof seconds,
    run: () => Promise<T>,
  ): Promise<T> {
    const start = Date.now();
    const result = await run();
    seconds[step] = Math.round((Date.now() - start) / 1000);
    return result;
  }

  const findPlace = placeFinder(config.filters.places);
  const rules: Outcome['rules'] = new Map();
  let filtered = 0;
  /** The verdict if the job is kept; a dropped one is recorded. */
  function check(job: Job, error: string | null = null): Verdict | null {
    const verdict = judge(job, config.filters);
    const { rule, evidence, why } = verdict;
    if (rule === null) return verdict;
    filtered++;
    const phrases = rules.get(rule) ?? new Map<string, number>();
    const phrase = evidence?.phrase ?? '';
    rules.set(rule, phrases.set(phrase, (phrases.get(phrase) ?? 0) + 1));
    record.job(rowOf(job, 'filtered', { rule, evidence, error }), why);
    return null;
  }

  const scan = deps.scan ?? scanAll;
  const { jobs, repeats, errors, unreached } = await timed('search', () =>
    scan(buildScanPlan(config.sources, o.first), {
      deadline: deadlines.search,
      log,
      onRaw,
      graceMs,
    }),
  );
  const found = jobs.map((job) => job.key);
  const candidates: Job[] = [];
  let known = 0;
  // Emptied on the way, so the pages behind the rows can go.
  for (const row of jobs.splice(0)) {
    const job = copy(asOnCard(row));
    if (o.known.has(job.key)) {
      known++;
      record.job(rowOf(job, 'known'));
    } else if (check(job)) candidates.push(job);
  }
  log(
    `filters: ${found.length} found, ${known} known, ${filtered} filtered, ${candidates.length} left; loading their texts`,
  );

  const kept = new Map<string, PassedJob>();
  await timed('texts', () =>
    fetchTexts(
      candidates,
      {
        deadline: deadlines.texts,
        log,
        onRaw,
        fetchJd: deps.fetchJd ?? fetchJd,
        graceMs,
      },
      (row, posting, error) => {
        // Not its `source`: that says how the text was read, not where the job is from.
        const { employment_type, deadline, posted, location } =
          posting?.meta ?? {};
        const job = copy(
          asOnCard({
            ...row,
            jd: posting?.jd || row.jd,
            employment_type: employment_type || row.employment_type,
            deadline: deadline || row.deadline,
            posted: posted || row.posted,
            location: row.location || location,
          }),
        );
        const textError = job.jd
          ? null
          : `posting text: ${error ?? 'it is empty'}`;
        const verdict = check(job, textError);
        if (!verdict) return;
        // The card cuts a very long list of places: the one that counts must be in what stays.
        const place = findPlace(job.location ?? '');
        if (place && (job.location?.length ?? 0) > FIELD_MAX)
          job.location = `${place}; ${job.location}`;
        kept.set(job.key, {
          job,
          verdict,
          place,
          text: textError ? 'missing' : 'ok',
          ...(textError ? { textError } : {}),
        });
      },
    ),
  );

  // In the order they were found, not in which their texts came.
  const inOrder = candidates.flatMap(({ key }) => kept.get(key) ?? []);
  // Of two links to one job, the one with a text stays.
  const { duplicates, sameAs } = splitDuplicates(
    (['ok', 'missing'] as const).flatMap((text) =>
      inOrder.filter((p) => p.text === text).map((p) => p.job),
    ),
  );
  for (const job of duplicates) {
    const { verdict, textError = null } = kept.get(job.key)!;
    record.job(
      rowOf(job, 'duplicate', {
        evidence: [sameAs.get(job.key)!],
        profile: verdict.profile,
        error: textError,
      }),
    );
    kept.delete(job.key);
  }
  const passed = inOrder.filter((p) => kept.has(p.job.key));

  const english = await timed('translate', () =>
    translateTitles(
      passed.map((p) => p.job),
      { config: deps.llm, log, onRaw, runImpl: deps.runImpl },
    ),
  );
  for (const p of passed) {
    const titleEn = english.get(p.job.key);
    if (titleEn) p.titleEn = titleEn;
  }

  const missing = passed.filter((p) => p.text === 'missing');
  const linkedin = missing.filter((p) => isLinkedin(p.job)).length;
  const withoutText = { linkedin, other: missing.length - linkedin };
  log(
    `jobs: ${found.length} found = ${known} known + ${filtered} filtered + ${duplicates.length} duplicates + ${passed.length} passed`,
  );
  log(
    `without text: ${linkedin} from LinkedIn, ${withoutText.other} from other sources`,
  );
  return {
    passed,
    outcome: {
      found,
      repeats,
      known,
      filtered,
      duplicates: duplicates.length,
      passed: passed.length,
      rules,
      sourceErrors: errors,
      unreached,
      withoutText,
      seconds,
    },
  };
}
