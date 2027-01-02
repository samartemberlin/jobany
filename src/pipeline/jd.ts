// Job-description fetching.
//   1. LinkedIn guest endpoint, paced and retried (see linkedin.ts)
//   2. An address career-ops' fetch-jd.mjs can read → that script
//   3. Schema.org JobPosting JSON-LD in the page
//   4. Visible page text, as a last resort (source: 'html')
// A miss returns null: never a fabricated JD.
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { safeFetchLike } from '../net/safe-fetch.ts';
import type { ParentEnv } from './career-ops-env.ts';
import { careerOpsEnv } from './career-ops-env.ts';
import { emitRaw } from './emit-raw.ts';
import { extractJobPosting, fromJobPosting, htmlToText } from './html.ts';
import type { Job } from './keys.ts';
import { fetchLinkedinJd } from './sources/linkedin.ts';

const MAX_HTML = 3_000_000;
const MAX_FETCH_BYTES = 10_000_000;
const MAX_TEXT = 20_000;
const MIN_TEXT = 200;

// Host and path of the postings fetch-jd.mjs reads from an API (resolveAtsApi in career-ops' liveness-api.mjs).
const ATS_ADDRESS = [
  /^(?:[\w-]+\.)*greenhouse\.io\/[^/]+\/jobs\/\d+\/?$/,
  /^jobs\.(?:eu\.)?lever\.co\/[^/]+\/[^/]+\/?$/,
  /^jobs\.ashbyhq\.com\/[^/]+\/[^/]+(?:\/application)?\/?$/,
  /^[\w-]+\.wd[\w-]*\.myworkdayjobs\.com\/(?:[a-z]{2}-[A-Z]{2}\/)?[^/]+\/job\/./,
  /^jobs\.smartrecruiters\.com\/[^/]+\/[A-Za-z0-9]+(?:-[^/]*)?\/?$/,
];

/** Whether career-ops' fetch-jd.mjs takes this address. */
export function isAtsAddress(url: string): boolean {
  const u = URL.parse(url);
  if (u?.protocol !== 'https:') return false;
  // A company's own page that shows a Greenhouse job.
  const isEmbedded =
    /^\d+$/.test(u.searchParams.get('gh_jid') ?? '') &&
    !/(^|\.)greenhouse\.io$/.test(u.hostname);
  return (
    isEmbedded || ATS_ADDRESS.some((re) => re.test(u.hostname + u.pathname))
  );
}

/** Minimal fetch-compatible interface accepted by fetchJd. */
export type FetchLike = (
  url: string,
  init?: RequestInit,
) => Promise<{
  ok: boolean;
  status: number;
  text: () => Promise<string>;
  url?: string;
}>;

type AtsFetch = (
  dir: string,
  url: string,
  env: Record<string, string>,
  timeoutMs?: number,
) => Promise<string | null>;
type LinkedinFetch = (
  id: string,
  o: {
    deadline?: number;
    onRaw?: (name: string, body: string) => void;
    log?: (msg: string) => void;
  },
) => Promise<string | null>;

const __dir = dirname(fileURLToPath(import.meta.url));
const DEFAULT_CAREER_OPS_DIR = join(__dir, '..', '..', 'career-ops');

function runFetchJdWithRaw(
  careerOpsDir: string,
  url: string,
  env: Record<string, string>,
  timeoutMs: number,
  onRaw: ((name: string, body: string) => void) | undefined,
  log: (msg: string) => void,
  parts: string[],
): Promise<string | null> {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, ['fetch-jd.mjs', url], {
      cwd: careerOpsDir,
      env,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let out = '';
    p.stdout.on('data', (d: Buffer) => {
      out += d;
    });
    const t = setTimeout(() => p.kill(), timeoutMs);
    p.on('close', (code: number | null) => {
      clearTimeout(t);
      if (out) emitRaw(onRaw, log, parts, out); // untrimmed; skip if empty
      resolve(code === 0 && out.trim() ? out.trim() : null);
    });
    p.on('error', () => {
      clearTimeout(t);
      resolve(null);
    });
  });
}

async function getHtml(
  url: string,
  fetchImpl: FetchLike,
  timeoutMs: number,
  onRaw: ((name: string, body: string) => void) | undefined,
  log: (msg: string) => void,
  parts: string[],
): Promise<string> {
  const res = await fetchImpl(url, {
    headers: {
      'user-agent': 'Mozilla/5.0 (jobany)',
      'accept-language': 'de,en;q=0.8',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text(); // read body before checking status
  emitRaw(onRaw, log, parts, text); // emit full body, even on error
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return text.slice(0, MAX_HTML); // truncate only for parsing
}

export type FetchJdResult = { jd: string; meta: Partial<Job> };

export type FetchJdOpts = {
  fetchImpl?: FetchLike;
  atsFetch?: AtsFetch;
  careerOpsDir?: string;
  linkedinFetch?: LinkedinFetch;
  /** Only careerOpsEnv's names of it reach fetch-jd.mjs. */
  env?: ParentEnv;
  /** Epoch ms: no request runs past it. */
  deadline?: number;
  onRaw?: (name: string, body: string) => void;
  log?: (msg: string) => void;
};

export async function fetchJd(
  job: { key: string; url: string },
  opts: FetchJdOpts = {},
): Promise<FetchJdResult | null> {
  const {
    careerOpsDir = DEFAULT_CAREER_OPS_DIR,
    env = process.env,
    deadline = Infinity,
    onRaw,
    log = console.error,
  } = opts;
  const fetchImpl =
    opts.fetchImpl ?? safeFetchLike({ maxBytes: MAX_FETCH_BYTES }, log);
  const timeout = (ms: number): number =>
    Math.max(1, Math.min(ms, deadline - Date.now()));

  /** `least`: the text was cut before, so its full length isn't known. */
  const cut = (text: string, least = ''): string => {
    if (text.length > MAX_TEXT)
      log(
        `${job.key}: text cut from ${least}${text.length} to ${MAX_TEXT} characters`,
      );
    return text.slice(0, MAX_TEXT);
  };

  // LinkedIn guest endpoint, paced and retried; injectable for tests.
  const linkedinFetch: LinkedinFetch =
    opts.linkedinFetch ??
    ((id, o): Promise<string | null> => fetchLinkedinJd(id, { ...o }));

  if (job.key.startsWith('linkedin:')) {
    const id = job.key.slice('linkedin:'.length);
    const text = await linkedinFetch(id, { deadline, onRaw, log });
    return text ? { jd: cut(text), meta: { source: 'linkedin' } } : null;
  }

  if (isAtsAddress(job.url)) {
    let rawOut: string | null;
    if (opts.atsFetch) {
      // Injectable for tests: caller handles raw emission if needed.
      rawOut = await opts.atsFetch(
        careerOpsDir,
        job.url,
        careerOpsEnv(env),
        timeout(30000),
      );
      emitRaw(onRaw, log, ['ats', job.key], rawOut ?? '');
    } else {
      // Default: emit stdout regardless of exit code.
      rawOut = await runFetchJdWithRaw(
        careerOpsDir,
        job.url,
        careerOpsEnv(env),
        timeout(30000),
        onRaw,
        log,
        ['ats', job.key],
      );
    }
    if (rawOut && rawOut.length >= MIN_TEXT) {
      return { jd: cut(rawOut, 'at least '), meta: { source: 'ats-api' } };
    }
  }

  let html: string;
  try {
    // getHtml reads body, emits raw (even on error), then checks status.
    html = await getHtml(job.url, fetchImpl, timeout(25000), onRaw, log, [
      'page',
      job.key,
    ]);
  } catch (e) {
    log(`fetchJd: page fetch failed for ${job.url}: ${(e as Error).message}`);
    return null;
  }

  const jp = extractJobPosting(html);
  if (jp) {
    const r = fromJobPosting(jp);
    if (r.jd && r.jd.length >= MIN_TEXT) {
      const jd = cut(r.jd);
      return { jd, meta: { ...r, jd } };
    }
  }

  const text = htmlToText(html);
  return text.length >= MIN_TEXT * 3
    ? { jd: cut(text), meta: { source: 'html' } }
    : null;
}
