// Extra sources career-ops has no provider for: plain RSS job feeds (WP Job Manager style).
// Returns scanned-job rows in the same shape the pipeline builds from career-ops scan history.
// Keys are assigned by the pipeline after scan.
import { safeFetchLike } from '../../net/safe-fetch.ts';
import { emitRaw } from '../emit-raw.ts';
import { decodeEntities, htmlToText } from '../html.ts';
import type { FetchLike } from '../jd.ts';
import type { ScanRow, SourceError, SourceResult } from './types.ts';

export type RssSource = { name: string; url: string; location?: string };

const MAX_FETCH_BYTES = 10_000_000;

const ITEM = /<item>([\s\S]*?)<\/item>/gi;

const tag = (xml: string, name: string): string => {
  const m = new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i').exec(xml);
  return m
    ? decodeEntities(m[1]!.replace(/^\s*<!\[CDATA\[|\]\]>\s*$/g, '')).trim()
    : '';
};

export function parseRssJobs(
  xml: string,
  source: { name: string; location?: string },
): ScanRow[] {
  const items = [...xml.matchAll(ITEM)].map((m) => m[1]!);
  const out: ScanRow[] = [];
  for (const it of items) {
    const title = htmlToText(tag(it, 'title'));
    const url = tag(it, 'link');
    if (!title || !/^https?:\/\//.test(url)) continue;
    const pub = tag(it, 'pubDate');
    const d = pub ? new Date(pub) : null;
    out.push({
      url,
      title,
      company: htmlToText(tag(it, 'job_listing:company')) || source.name,
      location:
        htmlToText(tag(it, 'job_listing:location')) || (source.location ?? ''),
      posted:
        d && !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : '',
      source: `rss:${source.name}`,
    });
  }
  return out;
}

export async function fetchRssSources(
  sources: RssSource[] | null | undefined,
  opts: {
    fetchImpl?: FetchLike;
    log?: (msg: string) => void;
    onRaw?: (name: string, body: string) => void;
  } = {},
): Promise<SourceResult> {
  const { log = console.error, onRaw } = opts;
  const fetchImpl =
    opts.fetchImpl ?? safeFetchLike({ maxBytes: MAX_FETCH_BYTES }, log);
  const errors: SourceError[] = [];
  const jobs: ScanRow[] = [];
  for (const s of sources ?? []) {
    try {
      const res = await fetchImpl(s.url, {
        headers: { 'user-agent': 'Mozilla/5.0 (jobany)' },
        signal: AbortSignal.timeout(30000),
      });
      const body = await res.text();
      emitRaw(onRaw, log, ['rss', s.name], body);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const parsed = parseRssJobs(body, s);
      const items = body.match(ITEM)?.length ?? 0;
      if (parsed.length < items)
        log(
          `rss source "${s.name}": ${items - parsed.length} of ${items} entries without a title or link left out`,
        );
      if (!parsed.length) throw new Error('feed has no job items');
      jobs.push(...parsed);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      log(`rss source "${s.name}" failed: ${msg}`);
      errors.push({ company: s.name, error: msg });
    }
  }
  return Object.assign(jobs, { errors });
}
