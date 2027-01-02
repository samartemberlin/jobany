// Career pages career-ops has no provider for, read without a browser. Two shapes cover what we found:
//   embedded-json   the page ships its job list inside __NEXT_DATA__ (Vinted: Greenhouse-shaped objects)
//   listing-jsonld  a listing page links to detail pages that carry schema.org JobPosting (WWF / Prescreen)
// Keys are assigned by the pipeline after scan.
import { safeFetchLike } from '../../net/safe-fetch.ts';
import { emitRaw } from '../emit-raw.ts';
import { extractJobPosting, htmlToText, postingPlaces } from '../html.ts';
import type { FetchLike } from '../jd.ts';
import { canonicalUrl } from '../keys.ts';
import type { ScanRow, SourceError, SourceResult } from './types.ts';

const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const sleepMs = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));
const clean = (v: unknown): string =>
  htmlToText(String(v ?? ''))
    .replace(/\s+/g, ' ')
    .trim();

const MAX_FETCH_BYTES = 10_000_000;

async function getText(
  url: string,
  fetchImpl: FetchLike,
  onRaw: ((name: string, body: string) => void) | undefined,
  log: (msg: string) => void,
  parts: string[],
): Promise<{ text: string; url: string }> {
  const res = await fetchImpl(url, {
    headers: { 'user-agent': UA, 'accept-language': 'en-US,en;q=0.9,de;q=0.8' },
    redirect: 'follow',
    signal: AbortSignal.timeout(25000),
  });
  const text = await res.text(); // read body before checking status
  emitRaw(onRaw, log, parts, text); // emit full body, even on error
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return { text, url: (res as { url?: string }).url ?? url };
}

type RawJobLike = {
  title?: unknown;
  name?: unknown;
  absolute_url?: unknown;
  url?: unknown;
  applyUrl?: unknown;
  location?: unknown;
  city?: unknown;
  first_published?: unknown;
  updated_at?: unknown;
  datePosted?: unknown;
  [key: string]: unknown;
};

/** Job-like objects anywhere in a JSON tree: a title/name plus a link and (optionally) a location. */
export function findJobObjects(
  node: unknown,
  out: Array<{
    title: string;
    url: string;
    location: string;
    posted: string;
  }> = [],
  seen = new Set<object>(),
): Array<{ title: string; url: string; location: string; posted: string }> {
  if (!node || typeof node !== 'object' || seen.has(node)) return out;
  seen.add(node);
  if (!Array.isArray(node)) {
    const n = node as RawJobLike;
    const title = n.title ?? n.name;
    const url = n.absolute_url ?? n.url ?? n.applyUrl;
    if (
      typeof title === 'string' &&
      title.length > 3 &&
      typeof url === 'string' &&
      /^https?:\/\//.test(url)
    ) {
      const rawLoc = n.location;
      const locName =
        rawLoc && typeof rawLoc === 'object'
          ? (rawLoc as { name?: unknown }).name
          : undefined;
      const loc: unknown = locName ?? rawLoc ?? n.city ?? '';
      out.push({
        title,
        url,
        location: typeof loc === 'string' ? loc : '',
        posted: String(
          n.first_published ?? n.updated_at ?? n.datePosted ?? '',
        ).slice(0, 10),
      });
    }
  }
  for (const v of Object.values(node as object)) findJobObjects(v, out, seen);
  return out;
}

/** Throws if the page has no readable job list at all, which is not the same as an empty one. */
export function parseEmbeddedJobs(
  html: string,
  source: { name: string },
): ScanRow[] {
  const m = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  if (!m) throw new Error('no job list in the page');
  let data: { props?: unknown } | unknown[];
  try {
    data = JSON.parse(m[1]!) as { props?: unknown } | unknown[];
  } catch {
    throw new Error('the job list in the page is broken');
  }
  const byUrl = new Map<string, ScanRow>();
  const root = Array.isArray(data)
    ? data
    : ((data as { props?: unknown }).props ?? data);
  for (const j of findJobObjects(root)) {
    const url = canonicalUrl(j.url);
    if (!byUrl.has(url))
      byUrl.set(url, {
        url: j.url,
        title: clean(j.title),
        company: source.name,
        location: clean(j.location),
        posted: /^\d{4}-\d{2}-\d{2}$/.test(j.posted) ? j.posted : '',
        source: `page:${source.name}`,
      });
  }
  return [...byUrl.values()];
}

export function listingLinks(
  html: string,
  baseUrl: string,
  linkRe: string,
): string[] {
  const re = new RegExp(linkRe);
  const out = new Set<string>();
  for (const m of html.matchAll(/href="([^"#]+)"/g)) {
    const href = m[1]!.replace(/&amp;/g, '&');
    if (!re.test(href)) continue;
    try {
      out.add(new URL(href, baseUrl).href);
    } catch {
      /* not a URL */
    }
  }
  return [...out];
}

type JsonLdJobPosting = {
  title?: unknown;
  hiringOrganization?: { name?: unknown };
  jobLocation?: unknown;
  jobLocationType?: unknown;
  applicantLocationRequirements?: unknown;
  datePosted?: unknown;
  [key: string]: unknown;
};

export function jobFromJsonLd(
  jp: JsonLdJobPosting,
  source: { name: string; url: string },
): ScanRow {
  return {
    url: source.url,
    title: clean(jp.title),
    company: clean(jp.hiringOrganization?.name) || source.name,
    location: postingPlaces(jp) ?? '',
    posted: String(jp.datePosted ?? '').slice(0, 10),
    source: `page:${source.name}`,
  };
}

export type PageSource = {
  name: string;
  type: string;
  url: string;
  max_pages?: number;
  link?: string;
};

/**
 * sources: [{name, type, url, max_pages?, link?}]. `url` may contain {page} for embedded-json paging.
 * What was read before a failure is kept, and every failure is an error.
 */
export async function fetchPageSources(
  sources: PageSource[] | null | undefined,
  opts: {
    fetchImpl?: FetchLike;
    sleep?: (ms: number) => Promise<void>;
    log?: (msg: string) => void;
    onRaw?: (name: string, body: string) => void;
  } = {},
): Promise<SourceResult> {
  const { sleep = sleepMs, log = console.error, onRaw } = opts;
  const fetchImpl =
    opts.fetchImpl ?? safeFetchLike({ maxBytes: MAX_FETCH_BYTES }, log);
  const errors: SourceError[] = [];
  const jobs: ScanRow[] = [];
  for (const s of sources ?? []) {
    const fail = (error: string): void => {
      log(`page source "${s.name}" failed: ${error}`);
      errors.push({ company: s.name, error });
    };
    const before = { jobs: jobs.length, errors: errors.length };
    try {
      if (s.type === 'embedded-json') {
        const urls = new Set<string>();
        const isPaged = s.url.includes('{page}');
        const last = isPaged ? (s.max_pages ?? 1) : 1;
        // One page more than wanted is looked at, to know whether jobs are left.
        for (let page = 1; page <= (isPaged ? last + 1 : 1); page++) {
          if (page > 1) await sleep(1000);
          const found = await getText(
            s.url.replace('{page}', String(page)),
            fetchImpl,
            onRaw,
            log,
            ['page', s.name, String(page)],
          )
            .then(({ text }) => parseEmbeddedJobs(text, s))
            .catch((e: Error) => {
              if (page <= last) throw new Error(`page ${page}: ${e.message}`);
              log(`${s.name}: can't tell if there are more jobs: ${e.message}`);
              return [];
            });
          const fresh = found.filter((j) => !urls.has(j.url));
          if (!fresh.length) break;
          if (page > last) {
            fail(`stopped at max_pages = ${last}, but there are more jobs`);
            break;
          }
          for (const j of fresh) urls.add(j.url);
          jobs.push(...fresh);
        }
      } else if (s.type === 'listing-jsonld') {
        const { text, url } = await getText(s.url, fetchImpl, onRaw, log, [
          'page',
          s.name,
          'listing',
        ]);
        const links = listingLinks(text, url, s.link ?? '/job');
        let dead = 0;
        let empty = 0;
        for (const link of links) {
          try {
            const detail = (
              await getText(link, fetchImpl, onRaw, log, [
                'page',
                s.name,
                'detail',
              ])
            ).text;
            const jp = extractJobPosting(detail);
            if (jp)
              jobs.push(
                jobFromJsonLd(jp as JsonLdJobPosting, {
                  name: s.name,
                  url: link,
                }),
              );
            else {
              empty++;
              log(`page source "${s.name}": no job posting in ${link}`);
            }
          } catch (e) {
            dead++;
            log(
              `page source "${s.name}": dead detail page ${link}: ${(e as Error).message}`,
            );
          }
          await sleep(500);
        }
        if (dead + empty > 0)
          fail(
            `${dead + empty} of ${links.length} job pages gave no job: ${dead} could not be loaded, ${empty} had no job posting`,
          );
      } else throw new Error(`unknown page source type "${s.type}"`);
      if (jobs.length === before.jobs && errors.length === before.errors)
        throw new Error(
          'no jobs found (markup changed, or the board is empty)',
        );
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    }
  }
  return Object.assign(jobs, { errors });
}
