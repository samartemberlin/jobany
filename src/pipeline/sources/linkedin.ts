// LinkedIn via the public *guest* endpoints (no login, no account involved), ported from the
// legacy pipeline. Automated access is against LinkedIn's terms of service; the volume is therefore
// deliberately small: a couple of pages per query, a pause between requests, descriptions only for
// jobs that survived the filters. On a block (429/999) a few quick retries (seconds apart) are tried
// first, then growing waits; if a description is permanently blocked that job stays without text
// and the next description is still tried.
import { emitRaw } from '../emit-raw.ts';
import { decodeEntities, htmlToText } from '../html.ts';
import type { FetchLike } from '../jd.ts';
import { markRemote } from '../place.ts';
import type { ScanRow, SourceError, SourceResult, Unreached } from './types.ts';

const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const SEARCH =
  'https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search';
const POSTING = 'https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/';
const sleepMs = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

export const LINKEDIN_PACE = {
  recencyDays: 3,
  pages: 2,
  quickRetries: 4,
  waitsMin: [2, 5, 10, 20, 30] as number[],
  delaySeconds: 15,
  jitter: 0.5,
};

export class LinkedInBlocked extends Error {}

/** Thrown when a request cannot proceed because the deadline has been reached. */
export class OutOfTimeError extends Error {}

// ---- per-run stats ----------------------------------------------------------

export type LinkedInRunStats = {
  requests: number;
  blocks: number;
  /** URL-level requests (not HTTP calls) that encountered at least one block. */
  blockedRequests: number;
  /** Count of URL sequences cleared by a quick retry, keyed by which attempt number cleared it. */
  clearsByAttempt: Record<number, number>;
  longWaits: number;
  quickSleepMs: number;
  longSleepMs: number;
  /** URL sequences that threw LinkedInBlocked (never recovered). */
  failed: number;
  /** Description fetches blocked by rate limit. */
  failedDescriptions: number;
  /** Description fetches that ran out of time. */
  timedOutDescriptions: number;
  searchStopped: string;
};

const liStats: LinkedInRunStats = {
  requests: 0,
  blocks: 0,
  blockedRequests: 0,
  clearsByAttempt: {},
  longWaits: 0,
  quickSleepMs: 0,
  longSleepMs: 0,
  failed: 0,
  failedDescriptions: 0,
  timedOutDescriptions: 0,
  searchStopped: '',
};

export function linkedinStats(): LinkedInRunStats {
  return { ...liStats, clearsByAttempt: { ...liStats.clearsByAttempt } };
}

export function resetLinkedinStats(): void {
  Object.assign(liStats, {
    requests: 0,
    blocks: 0,
    blockedRequests: 0,
    clearsByAttempt: {},
    longWaits: 0,
    quickSleepMs: 0,
    longSleepMs: 0,
    failed: 0,
    failedDescriptions: 0,
    timedOutDescriptions: 0,
    searchStopped: '',
  });
  lastRequest = 0;
  queue = Promise.resolve();
}

/** One-line summary of this run's LinkedIn HTTP activity; empty string when LinkedIn was not used. */
export function linkedinReportLine(): string {
  const searchStr = liStats.searchStopped
    ? `stopped: ${liStats.searchStopped}`
    : 'ok';
  const descParts: string[] = [];
  if (liStats.failedDescriptions > 0)
    descParts.push(`${liStats.failedDescriptions} blocked`);
  if (liStats.timedOutDescriptions > 0)
    descParts.push(`${liStats.timedOutDescriptions} out of time`);
  const descStr = descParts.length > 0 ? descParts.join(', ') : 'ok';
  if (liStats.requests === 0) {
    if (!liStats.searchStopped && descParts.length === 0) return '';
    return `linkedin: search: ${searchStr}, descriptions: ${descStr}`;
  }
  const clearedTotal = Object.values(liStats.clearsByAttempt).reduce(
    (a, b) => a + b,
    0,
  );
  const clearedStr =
    clearedTotal > 0
      ? ` (${clearedTotal} cleared by quick retry: ${Object.entries(
          liStats.clearsByAttempt,
        )
          .sort(([a], [b]) => Number(a) - Number(b))
          .map(([n, c]) => `${c}@${n}`)
          .join(', ')})`
      : '';
  const blocksStr =
    liStats.blocks > 0
      ? `${liStats.blocks} blocked answers on ${liStats.blockedRequests} requests${clearedStr}`
      : '0 blocked answers';
  const longStr =
    liStats.longWaits > 0
      ? `, ${liStats.longWaits} long waits (${(liStats.longSleepMs / 60000).toFixed(1)} min)`
      : '';
  return `linkedin: ${liStats.requests} requests, ${blocksStr}${longStr}, quick-retry sleep ${(liStats.quickSleepMs / 60000).toFixed(1)} min, ${liStats.failed} failed, search: ${searchStr}, descriptions: ${descStr}`;
}

// ---- pace state (shared across all LinkedIn requests in a process) ----------

let lastRequest = 0;
let queue: Promise<void> = Promise.resolve();

// ---- HTML parsing -----------------------------------------------------------

const fieldRe = (re: RegExp, card: string): string => {
  const m = re.exec(card);
  return m
    ? decodeEntities(m[1]!.replace(/<[^>]+>/g, ' '))
        .replace(/\s+/g, ' ')
        .trim()
    : '';
};

export type SearchCard = {
  id: string;
  title: string;
  company: string;
  location: string;
  posted: string;
  url: string;
};

const CARD = /<li>\s*(?=<div class="base-card)/;

/** Nothing found looks like this: `<!DOCTYPE html> <!---->`. */
const isEmptyAnswer = (html: string): boolean =>
  /^\s*(?:<!doctype[^<>]*>\s*)?(?:<!--[^<>]*-->\s*)*$/i.test(html);

/** Split a guest-search response into postings. Pure: tests feed it saved HTML. */
export function parseCards(html: string): SearchCard[] {
  const out: SearchCard[] = [];
  for (const card of html.split(CARD).slice(1)) {
    const id = /data-entity-urn="urn:li:jobPosting:(\d+)"/.exec(card)?.[1];
    const title = fieldRe(
      /class="base-search-card__title"[^>]*>([\s\S]*?)<\/h3>/,
      card,
    );
    if (!id || !title) continue;
    out.push({
      id,
      title,
      company: fieldRe(
        /class="base-search-card__subtitle"[^>]*>([\s\S]*?)<\/h4>/,
        card,
      ),
      location: fieldRe(
        /class="job-search-card__location"[^>]*>([\s\S]*?)<\/span>/,
        card,
      ),
      posted: /datetime="(\d{4}-\d{2}-\d{2})/.exec(card)?.[1] ?? '',
      url: `https://www.linkedin.com/jobs/view/${id}/`,
    });
  }
  return out;
}

/** Text of the description block of a guest job page; '' if the page has none (e.g. a block page). */
export function parseJobPosting(html: string): string {
  const start = /<div class="show-more-less-html__markup[^"]*"[^>]*>/.exec(
    html,
  );
  if (!start) return '';
  let depth = 1;
  const tag = /<(\/?)div\b/gi;
  tag.lastIndex = start.index + start[0].length;
  let end = html.length;
  // biome-ignore lint/suspicious/noAssignInExpressions: idiomatic regex iteration
  for (let m: RegExpExecArray | null; (m = tag.exec(html)); ) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) {
      end = m.index;
      break;
    }
  }
  return htmlToText(html.slice(start.index + start[0].length, end));
}

// ---- core request with patience (internal) ----------------------------------

type PatientOpts = {
  fetchImpl: FetchLike;
  sleep: (ms: number) => Promise<void>;
  deadline?: number;
  random?: () => number;
  log?: (msg: string) => void;
  onRaw?: (name: string, body: string) => void;
  parts?: string[];
};

async function rawGet(url: string, opts: PatientOpts): Promise<string> {
  const {
    fetchImpl,
    deadline = Infinity,
    log = (): void => {},
    onRaw,
    parts = [],
  } = opts;
  const timeLeft = Math.max(1, deadline - Date.now());
  const timeoutMs = Math.min(25000, timeLeft);
  const res = await fetchImpl(url, {
    headers: { 'user-agent': UA, 'accept-language': 'de-DE,de;q=0.9,en;q=0.8' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const body = await res.text();
  emitRaw(onRaw, log, parts, body);
  if (res.status === 429 || res.status === 999)
    throw new LinkedInBlocked(
      `LinkedIn answered HTTP ${res.status} (rate limited)`,
    );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return body;
}

async function getPatient(url: string, opts: PatientOpts): Promise<string> {
  const {
    sleep,
    deadline = Infinity,
    random = Math.random,
    log = (): void => {},
  } = opts;
  let quickLeft = LINKEDIN_PACE.quickRetries;
  let longAttempt = 0;
  let pendingQuickRetry = 0;
  let hadBlock = false;
  for (;;) {
    if (Date.now() >= deadline) throw new OutOfTimeError('deadline reached');
    liStats.requests++;
    try {
      const result = await rawGet(url, opts);
      if (pendingQuickRetry > 0) {
        liStats.clearsByAttempt[pendingQuickRetry] =
          (liStats.clearsByAttempt[pendingQuickRetry] ?? 0) + 1;
      }
      return result;
    } catch (e) {
      if (e instanceof OutOfTimeError) throw e;
      pendingQuickRetry = 0;
      const blocked = e instanceof LinkedInBlocked;
      const transient =
        blocked ||
        /^HTTP 5\d\d$|fetch failed|timeout|aborted/i.test((e as Error).message);
      if (!transient) {
        log(
          `linkedin: non-transient error for ${url}: ${(e as Error).message}`,
        );
        throw e;
      }
      if (blocked) {
        liStats.blocks++;
        if (!hadBlock) {
          liStats.blockedRequests++;
          hadBlock = true;
        }
      }
      let ms: number;
      if (blocked && quickLeft > 0) {
        const n = LINKEDIN_PACE.quickRetries - quickLeft + 1;
        quickLeft--;
        ms = (5 + random() * 5) * 1000;
        if (Date.now() + ms >= deadline) {
          throw new OutOfTimeError(
            `${(e as Error).message}; no time left for quick retry`,
            { cause: e },
          );
        }
        log(
          `linkedin: ${(e as Error).message}; quick retry ${n}/${LINKEDIN_PACE.quickRetries} in ${Math.round(ms / 1000)}s`,
        );
        await sleep(ms);
        liStats.quickSleepMs += ms;
        pendingQuickRetry = n;
      } else {
        const waitMs = blocked
          ? (LINKEDIN_PACE.waitsMin[longAttempt] ?? null)
          : longAttempt < 1
            ? 0.1
            : null;
        if (waitMs === null) {
          if (blocked) liStats.failed++;
          throw blocked ? e : new Error((e as Error).message);
        }
        ms = waitMs * 60000 * (0.85 + random() * 0.3);
        if (Date.now() + ms >= deadline) {
          throw new OutOfTimeError(
            `${(e as Error).message}; no time left to wait ${Math.round(ms / 60000)} min`,
            { cause: e },
          );
        }
        log(
          `linkedin: ${(e as Error).message}; waiting ${(ms / 60000).toFixed(1)} min before retry ${longAttempt + 1}`,
        );
        liStats.longWaits++;
        longAttempt++;
        await sleep(ms);
        liStats.longSleepMs += ms;
      }
    }
  }
}

// ---- exported request (pace + patience, serialized queue) -------------------

/**
 * All LinkedIn HTTP requests in a process go through this function: search pages, postings,
 * and the closed-posting check. It enforces the pace (delaySeconds ± jitter) shared across all
 * requests, then delegates to the patience logic. All concurrent callers are serialized through
 * an internal queue; each caller's own deadline is respected while it waits.
 */
export async function linkedinRequest(
  url: string,
  opts: {
    fetchImpl?: FetchLike;
    sleep?: (ms: number) => Promise<void>;
    deadline?: number;
    random?: () => number;
    log?: (msg: string) => void;
    onRaw?: (name: string, body: string) => void;
    parts?: string[];
  } = {},
): Promise<string> {
  const {
    fetchImpl = fetch as FetchLike,
    sleep = sleepMs,
    deadline = Infinity,
    random = Math.random,
    log = console.error,
    onRaw,
    parts,
  } = opts;

  // Serialize all calls through the queue so pace and retries don't overlap.
  const prev = queue;
  let releaseQueue!: () => void;
  queue = new Promise<void>((resolve) => {
    releaseQueue = resolve;
  });

  let waitTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (deadline !== Infinity) {
      const timeLeft = deadline - Date.now();
      if (timeLeft <= 0) {
        throw new OutOfTimeError(
          'deadline passed before request could be queued',
        );
      }
      await Promise.race([
        prev,
        new Promise<never>((_, reject) => {
          waitTimer = setTimeout(
            () => reject(new OutOfTimeError('queue wait timed out')),
            timeLeft,
          );
        }),
      ]);
    } else {
      await prev;
    }
    clearTimeout(waitTimer);
  } catch (e) {
    clearTimeout(waitTimer);
    // Wait for the actual previous request before releasing so the next queued
    // caller cannot start while the running request still holds the connection.
    prev.then(releaseQueue, releaseQueue);
    throw e;
  }

  try {
    const gap =
      LINKEDIN_PACE.delaySeconds *
      1000 *
      (1 - LINKEDIN_PACE.jitter + random() * 2 * LINKEDIN_PACE.jitter);
    const wait = lastRequest + gap - Date.now();
    if (wait > 0) {
      if (Date.now() + wait >= deadline) {
        throw new OutOfTimeError('pace wait exceeds deadline');
      }
      await sleep(wait);
    }
    return await getPatient(url, {
      fetchImpl,
      sleep,
      deadline,
      random,
      log,
      onRaw,
      parts,
    });
  } finally {
    lastRequest = Date.now();
    releaseQueue();
  }
}

// ---- search -----------------------------------------------------------------

/**
 * Fetch LinkedIn search results for all (location, query) pairs in `cfg.searches`.
 * `unreached` lists every (location, query) pair that was not started or was cut off
 * because the overall deadline was hit, because it was blocked until the retries or the
 * time ran out, or because the answer was no page of jobs (also an error).
 * A blocked search does not disable description fetching.
 */
export async function fetchLinkedinSearch(
  cfg: {
    searches: { location: string; remote?: boolean; queries: string[] }[];
    max_total_minutes: number;
  },
  opts: {
    fetchImpl?: FetchLike;
    sleep?: (ms: number) => Promise<void>;
    log?: (msg: string) => void;
    random?: () => number;
    onRaw?: (name: string, body: string) => void;
  } = {},
): Promise<SourceResult & { unreached: Unreached[] }> {
  const {
    fetchImpl = fetch as FetchLike,
    sleep = sleepMs,
    log = console.error,
    random = Math.random,
    onRaw,
  } = opts;
  const errors: SourceError[] = [];
  const rows: ScanRow[] = [];
  const seen = new Map<string, ScanRow>();
  const unreached: Unreached[] = [];
  let tries = 0; // for the page being asked
  let incomplete = 0;
  const secs = Math.round(LINKEDIN_PACE.recencyDays * 86400);
  const deadline = Date.now() + cfg.max_total_minutes * 60000;
  const countedFetch: FetchLike = (url, init) => {
    tries++;
    return fetchImpl(url, init);
  };
  const reqOpts = {
    fetchImpl: countedFetch,
    sleep,
    deadline,
    random,
    log,
    onRaw,
  };

  const pushUnreached = (
    s: (typeof cfg.searches)[number],
    q: string,
    why: Unreached['why'],
  ): void => {
    unreached.push({
      location: s.location,
      query: q,
      ...(s.remote !== undefined ? { remote: s.remote } : {}),
      why,
      tries,
    });
  };

  for (const s of cfg.searches) {
    for (const q of s.queries) {
      for (let page = 0; page < LINKEDIN_PACE.pages; page++) {
        tries = 0;
        if (Date.now() >= deadline) {
          pushUnreached(s, q, 'no time');
          break;
        }
        const url = `${SEARCH}?keywords=${encodeURIComponent(q)}&location=${encodeURIComponent(s.location)}&f_TPR=r${secs}&start=${page * 10}${s.remote ? '&f_WT=2' : ''}`;
        let cards: SearchCard[];
        try {
          const html = await linkedinRequest(url, {
            ...reqOpts,
            parts: ['linkedin', 'search', s.location, q, String(page)],
          });
          cards = parseCards(html);
          if (!cards.length && !isEmptyAnswer(html)) {
            pushUnreached(s, q, 'unreadable');
            throw new Error(
              'the answer is no page of jobs (sign-in page or changed markup?)',
            );
          }
          incomplete += html.split(CARD).length - 1 - cards.length;
        } catch (e) {
          if (e instanceof OutOfTimeError || e instanceof LinkedInBlocked) {
            // Cut off by deadline or blocked with no retries left — query is unreached.
            const blocked = [e, e.cause].some(
              (x) => x instanceof LinkedInBlocked,
            );
            pushUnreached(s, q, blocked ? 'blocked' : 'no time');
          } else {
            errors.push({
              company: 'LinkedIn',
              error: `"${q}" @ ${s.location}: ${(e as Error).message}`,
            });
          }
          break;
        }
        if (!cards.length) break;
        for (const c of cards) {
          const known = seen.get(c.id);
          // The search asked for remote work in this place, so its jobs are remote even if their place doesn't say so.
          if (s.remote && known) known.location = markRemote(known.location);
          if (known) continue;
          const row: ScanRow = {
            url: c.url,
            title: c.title,
            company: c.company,
            location: s.remote ? markRemote(c.location) : c.location,
            posted: c.posted,
            source: 'linkedin',
            query: q,
          };
          seen.set(c.id, row);
          rows.push(row);
        }
      }
    }
  }
  if (incomplete > 0)
    log(`linkedin: ${incomplete} cards without an id or title left out`);
  if (unreached.length > 0 && liStats.searchStopped === '') {
    liStats.searchStopped = `${unreached.length} quer${unreached.length === 1 ? 'y' : 'ies'} unreached`;
  }
  return Object.assign(rows, { errors, unreached });
}

// ---- descriptions -----------------------------------------------------------

/**
 * Description text, or null (blocked past the deadline, gone, or no description).
 * A block is retried with growing waits; if still blocked at the deadline, this job's
 * description is null and the next job's description is still tried.
 */
export async function fetchLinkedinJd(
  id: string,
  opts: {
    fetchImpl?: FetchLike;
    sleep?: (ms: number) => Promise<void>;
    /** Epoch ms after which a block is not waited out. */
    deadline?: number;
    random?: () => number;
    log?: (msg: string) => void;
    onRaw?: (name: string, body: string) => void;
  } = {},
): Promise<string | null> {
  const {
    fetchImpl = fetch as FetchLike,
    sleep = sleepMs,
    deadline = Infinity,
    random = Math.random,
    log = console.error,
    onRaw,
  } = opts;
  try {
    const html = await linkedinRequest(POSTING + id, {
      fetchImpl,
      sleep,
      deadline,
      random,
      log,
      onRaw,
      parts: ['linkedin', 'posting', id],
    });
    const text = parseJobPosting(html);
    if (text.length < 200) {
      log(
        `linkedin: posting ${id} has no description or it is too short (${text.length} chars)`,
      );
      return null;
    }
    return text;
  } catch (e) {
    if (e instanceof LinkedInBlocked) {
      liStats.failedDescriptions++;
      log(
        `linkedin: description for ${id} blocked (${(e as Error).message}); skipping`,
      );
    } else if (e instanceof OutOfTimeError) {
      liStats.timedOutDescriptions++;
      log(
        `linkedin: description for ${id} timed out (${(e as Error).message}); skipping`,
      );
    } else {
      log(
        `linkedin: description for ${id} failed (${(e as Error).message}); skipping`,
      );
    }
    return null;
  }
}
