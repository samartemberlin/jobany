// One night's search: every source side by side, every job found handed over.
import { safeFetchLike } from '../net/safe-fetch.ts';
import type { FetchLike } from '../pipeline/jd.ts';
import { type Job, jobKey, norm } from '../pipeline/keys.ts';
import { hasRemoteMark, markRemote, placeKey } from '../pipeline/place.ts';
import { fetchArbeitsagentur } from '../pipeline/sources/arbeitsagentur.ts';
import { fetchLinkedinSearch } from '../pipeline/sources/linkedin.ts';
import { fetchPageSources } from '../pipeline/sources/pages.ts';
import { fetchRssSources } from '../pipeline/sources/rss.ts';
import {
  type ScanRow,
  type SourceError,
  type SourceResult,
  type Unreached,
  whyUnreached,
} from '../pipeline/sources/types.ts';
import { runCareerOps } from './career-ops.ts';
import type { ScanPlan } from './sources-plan.ts';

const MAX_FETCH_BYTES = 10_000_000;
/** Every source stops itself at the deadline and hands over what it has; one that doesn't is given up this much later. */
const GRACE_MS = 10_000;

export type ScanDeps = {
  /** Epoch ms. */
  deadline: number;
  log: (s: string) => void;
  onRaw?: (name: string, body: string) => void;
  graceMs?: number;
  careerOps?: typeof runCareerOps;
  rss?: typeof fetchRssSources;
  pages?: typeof fetchPageSources;
  arbeitsagentur?: typeof fetchArbeitsagentur;
  linkedin?: typeof fetchLinkedinSearch;
};

export type ScanOutput = {
  /** One per key. */
  jobs: Job[];
  /** Rows that were a job already in `jobs`. Rows with an address = jobs + repeats. */
  repeats: number;
  bySource: Record<string, number>;
  errors: SourceError[];
  unreached: Unreached[];
};

/** The same fetch, but every request ends at the deadline, so a source returns with what it has. */
export function fetchUntil(deadline: number, fetchImpl: FetchLike): FetchLike {
  return async (url, init) => {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error('no time left');
    const signals = [AbortSignal.timeout(left), init?.signal ?? []].flat();
    return fetchImpl(url, { ...init, signal: AbortSignal.any(signals) });
  };
}

/** Waits for a source, but not past `at`. */
export async function giveUpAt<T>(
  at: number,
  run: () => Promise<T>,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error('still running after the deadline, given up')),
      at - Date.now(),
    );
  });
  try {
    return await Promise.race([run(), late]);
  } finally {
    clearTimeout(timer);
  }
}

const FILLED = [
  'company',
  'location',
  'posted',
  'deadline',
  'employment_type',
  'jd',
] as const;

/** One job per key: the first row stays, a later one fills in what it lacks, and remote in one is remote. */
function mergeRows(rows: ScanRow[]): Job[] {
  const jobs = new Map<string, Job>();
  for (const row of rows) {
    const key = jobKey(row.url);
    const job = jobs.get(key);
    if (!job) {
      jobs.set(key, { ...row, key });
      continue;
    }
    for (const field of FILLED) {
      if (!job[field] && row[field]) job[field] = row[field];
    }
    if (hasRemoteMark(row.location)) job.location = markRemote(job.location);
  }
  return [...jobs.values()];
}

export async function scanAll(
  plan: ScanPlan,
  deps: ScanDeps,
): Promise<ScanOutput> {
  const {
    deadline,
    log,
    onRaw,
    graceMs = GRACE_MS,
    careerOps = runCareerOps,
    rss = fetchRssSources,
    pages = fetchPageSources,
    arbeitsagentur = fetchArbeitsagentur,
    linkedin = fetchLinkedinSearch,
  } = deps;
  const safeFetch = fetchUntil(
    deadline,
    safeFetchLike({ maxBytes: MAX_FETCH_BYTES }, log),
  );
  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) =>
      setTimeout(resolve, Math.min(ms, Math.max(0, deadline - Date.now()))),
    );
  // Stays complete unless LinkedIn answers with its own list.
  let unreached = plan.linkedin.map(
    (search): Unreached => ({ ...search, why: 'no time', tries: 0 }),
  );

  const sources: [string, boolean, () => Promise<SourceResult>][] = [
    [
      'career-ops',
      plan.portals.tracked_companies.length + plan.portals.job_boards.length >
        0,
      () => careerOps(plan.portals, { deadline, log, onRaw }),
    ],
    [
      'RSS',
      plan.rss.length > 0,
      () => rss(plan.rss, { fetchImpl: safeFetch, log, onRaw }),
    ],
    [
      'pages',
      plan.pages.length > 0,
      () => pages(plan.pages, { fetchImpl: safeFetch, sleep, log, onRaw }),
    ],
    [
      'Arbeitsagentur',
      plan.arbeitsagentur.length > 0,
      async () => {
        const all: SourceResult = Object.assign([], { errors: [] });
        const fetchImpl = fetchUntil(deadline, fetch as FetchLike);
        // One after the other: never two requests at once to this host.
        for (const search of plan.arbeitsagentur) {
          const opts = { fetchImpl, sleep, log, onRaw };
          const found = await arbeitsagentur(search, opts);
          all.push(...found);
          all.errors.push(...found.errors);
        }
        return all;
      },
    ],
    [
      'LinkedIn',
      plan.linkedin.length > 0,
      async () => {
        const found = await linkedin(
          {
            searches: plan.linkedin.map(({ query, ...where }) => ({
              ...where,
              queries: [query],
            })),
            max_total_minutes: (deadline - Date.now()) / 60_000,
          },
          { log, onRaw },
        );
        unreached = found.unreached;
        if (!found.length && !found.errors.length && !unreached.length) {
          found.errors.push({
            company: 'LinkedIn',
            error: 'no jobs from any search',
          });
        }
        return found;
      },
    ],
  ];

  if (plan.off.length) log(`switched off: ${plan.off.join(', ')}`);
  const rows: ScanRow[] = [];
  const errors: SourceError[] = [];
  const results = await Promise.all(
    sources
      .filter(([, wanted]) => wanted)
      .map(async ([name, , run]) => {
        try {
          const found = await giveUpAt(deadline + graceMs, async () => run());
          log(`${name}: ${found.length} found, ${found.errors.length} errors`);
          return found;
        } catch (e) {
          const error = e instanceof Error ? e.message : String(e);
          return Object.assign([], { errors: [{ company: name, error }] });
        }
      }),
  );
  for (const found of results) {
    rows.push(...found);
    errors.push(...found.errors);
  }

  const withUrl = rows.filter((r) => r.url);
  for (const r of rows.filter((r) => !r.url)) {
    errors.push({
      company: r.company || r.source || 'unknown',
      error: `a job without an address: "${r.title}"`,
    });
  }
  const jobs = mergeRows(withUrl);
  const repeats = withUrl.length - jobs.length;
  const bySource: Record<string, number> = {};
  for (const { source = 'unknown' } of jobs) {
    bySource[source] = (bySource[source] ?? 0) + 1;
  }

  for (const e of errors) log(`ERROR ${e.company}: ${e.error}`);
  for (const s of unreached) {
    log(
      `not reached: LinkedIn "${s.query}" @ ${s.location}${s.remote ? ', remote' : ''}: ${whyUnreached(s)}`,
    );
  }
  log(
    `search: ${rows.length} found = ${jobs.length} jobs + ${repeats} repeats + ${rows.length - withUrl.length} without an address`,
  );
  return { jobs, repeats, bySource, errors, unreached };
}

// "(m/w/d)", "(f/m/x)" and the like at the end. One letter alone is no such ending: "Developer (C)".
const GENDER_ENDING = /\(\s*[mwfdx*](\s*[/|*:,_]\s*[mwfdx*])+\s*\)$/;

const titleKey = (title: string): string =>
  title
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(GENDER_ENDING, '')
    .trim();

/**
 * The same job under two links: same company, title and place. Meant for jobs that passed the filters.
 * A company, title or place that is unknown, or a company that `norm` can't read, never makes a duplicate.
 */
export function splitDuplicates(jobs: Job[]): {
  unique: Job[];
  duplicates: Job[];
  /** Key of a duplicate → key of the same job in `unique`. */
  sameAs: Map<string, string>;
} {
  const seen = new Map<string, string>();
  const sameAs = new Map<string, string>();
  const unique: Job[] = [];
  const duplicates: Job[] = [];
  for (const job of jobs) {
    const facts = [
      norm(job.company),
      titleKey(job.title),
      placeKey(job.location),
    ];
    const print = facts.join('\n');
    const first = facts.every(Boolean) ? seen.get(print) : undefined;
    if (first !== undefined) {
      duplicates.push(job);
      sameAs.set(job.key, first);
      continue;
    }
    unique.push(job);
    seen.set(print, job.key);
  }
  return { unique, duplicates, sameAs };
}
