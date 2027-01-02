// Jobs and apprenticeships (Ausbildung, duales Studium) from the public job search of the Bundesagentur für Arbeit.
// career-ops can ask it too, but reads only the first page near the place, and the remote filter it uses is refused.

import { emitRaw } from '../emit-raw.ts';
import type { FetchLike } from '../jd.ts';
import { markRemote } from '../place.ts';
import type { ScanRow, SourceError, SourceResult } from './types.ts';

const API_URL =
  'https://rest.arbeitsagentur.de/jobboerse/jobsuche-service/pc/v6/jobs';
const API_KEY = 'jobboerse-jobsuche'; // the public client key the arbeitsagentur.de UI uses
const DETAIL_BASE = 'https://www.arbeitsagentur.de/jobsuche/jobdetail/';
const PAGE_SIZE = 100;
/** `angebotsart` */
const OFFER_TYPE = { jobs: '1', apprenticeships: '4' };
// The field "home office possible" is no proof, so only the title counts.
const REMOTE_TITLE =
  /remote|home[ -]?office|ortsunabhängig|deutschlandweit|bundesweit/i;
const GERMANY = /^(deutschland|germany)$/i;

export type ArbeitsagenturSearch = {
  offer: keyof typeof OFFER_TYPE;
  place: string;
  radius_km: number;
  days: number;
  keywords: string[];
};

type Posting = {
  referenznummer?: unknown;
  stellenangebotsTitel?: unknown;
  firma?: unknown;
  datumErsteVeroeffentlichung?: unknown;
  stellenlokationen?: { adresse?: { ort?: unknown; land?: unknown } }[];
};

/** Every place once: "Berlin; Wien, Österreich". */
function allPlaces(posting: Posting): string {
  const places = (posting.stellenlokationen ?? []).map((l) => {
    const town = String(l?.adresse?.ort ?? '').trim();
    const country = String(l?.adresse?.land ?? '').trim();
    return [town, GERMANY.test(country) ? '' : country]
      .filter(Boolean)
      .join(', ');
  });
  return [...new Set(places.filter(Boolean))].join('; ');
}

export function parseArbeitsagentur(json: unknown): ScanRow[] {
  const out: ScanRow[] = [];
  for (const j of (json as { ergebnisliste?: Posting[] })?.ergebnisliste ??
    []) {
    const title = String(j?.stellenangebotsTitel ?? '').trim();
    if (!j?.referenznummer || !title) continue;
    const posted = String(j.datumErsteVeroeffentlichung ?? '');
    out.push({
      url: DETAIL_BASE + encodeURIComponent(String(j.referenznummer)),
      title,
      company: String(j.firma ?? '').trim(),
      location: allPlaces(j),
      posted: /^\d{4}-\d{2}-\d{2}$/.test(posted) ? posted : '',
      source: 'arbeitsagentur-api',
    });
  }
  return out;
}

const sleepMs = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

/** One request at a time: for every word the search near the place and, for jobs, two nationwide ones for remote work. */
export async function fetchArbeitsagentur(
  cfg: ArbeitsagenturSearch,
  opts: {
    fetchImpl?: FetchLike;
    sleep?: (ms: number) => Promise<void>;
    log?: (msg: string) => void;
    onRaw?: (name: string, body: string) => void;
  } = {},
): Promise<SourceResult> {
  const {
    fetchImpl = fetch as FetchLike,
    sleep = sleepMs,
    log = console.error,
    onRaw,
  } = opts;
  const rows = new Map<string, ScanRow>(); // by address, over all searches
  const errors: SourceError[] = [];
  let unusable = 0;

  /** All pages of one search. What was read before an error is kept. */
  async function search(
    keyword: string,
    name: string,
    query: Record<string, string>,
    nationwide: boolean,
  ): Promise<void> {
    const seenRefs = new Set<string>(); // of this search only: detects a stuck server
    for (let page = 1; ; page++) {
      const params = new URLSearchParams({
        ...query,
        angebotsart: OFFER_TYPE[cfg.offer],
        veroeffentlichtseit: String(cfg.days),
        size: String(PAGE_SIZE),
        page: String(page),
      });
      try {
        const res = await fetchImpl(`${API_URL}?${params}`, {
          headers: { 'X-API-Key': API_KEY, accept: 'application/json' },
          signal: AbortSignal.timeout(30000),
        });
        const body = await res.text();
        const parts = ['arbeitsagentur', cfg.offer, keyword, name];
        emitRaw(onRaw, log, [...parts, String(page)], body);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        let json: { ergebnisliste?: Posting[]; maxErgebnisse?: number } | null;
        try {
          json = JSON.parse(body);
        } catch {
          throw new Error('invalid JSON response');
        }
        const total = json?.maxErgebnisse;
        // There is no list if nothing is found, and after the last page.
        if (!Array.isArray(json?.ergebnisliste) && total !== 0 && page === 1)
          throw new Error('unexpected answer, no list of jobs');
        const found = parseArbeitsagentur(json);
        for (const row of found) {
          const known = rows.get(row.url) ?? { ...row, query: keyword };
          if (nationwide && REMOTE_TITLE.test(row.title))
            known.location = markRemote(known.location);
          rows.set(row.url, known);
        }
        // The raw list decides about the next page: `found` is shorter when entries lack a title.
        const list = json?.ergebnisliste ?? [];
        unusable += list.length - found.length;
        if (list.length < PAGE_SIZE) {
          const read = (page - 1) * PAGE_SIZE + list.length;
          if (total !== undefined && read < total)
            throw new Error(`the list ends after ${read} of ${total} jobs`);
          return;
        }
        const before = seenRefs.size;
        for (const entry of list) {
          if (entry?.referenznummer) seenRefs.add(String(entry.referenznummer));
        }
        if (seenRefs.size === before)
          throw new Error('full page with no new entries');
      } catch (e) {
        errors.push({
          company: 'Arbeitsagentur',
          error: `${cfg.offer} "${keyword}" ${name} page ${page}: ${(e as Error).message}`,
        });
        return;
      }
      await sleep(1000); // be polite between pages
    }
  }

  for (const keyword of cfg.keywords) {
    const near = { wo: cfg.place, umkreis: String(cfg.radius_km) };
    await search(keyword, 'near', { was: keyword, ...near }, false);
    if (cfg.offer !== 'jobs') continue;
    for (const word of ['remote', 'Homeoffice']) {
      const was = `${keyword} ${word}`;
      await search(keyword, `nationwide ${word}`, { was }, true);
    }
  }
  log(
    `arbeitsagentur ${cfg.offer}: ${rows.size} found with ${cfg.keywords.length} search words, ${unusable} entries without a title or number left out, ${errors.length} errors`,
  );
  return Object.assign([...rows.values()], { errors });
}
