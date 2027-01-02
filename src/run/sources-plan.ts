// Turns sources.yml into one night's search.
import type { Sources } from '../config/schema.ts';
import type { ArbeitsagenturSearch } from '../pipeline/sources/arbeitsagentur.ts';
import type { PageSource } from '../pipeline/sources/pages.ts';
import type { RssSource } from '../pipeline/sources/rss.ts';

/** One LinkedIn search: one place, one search word. */
export type Search = { location: string; query: string; remote?: boolean };

type Entry = { name: string; [field: string]: unknown };

/** career-ops' portals.yml. No title_filter and no location_filter: filters.yml is the only place where jobs are dropped. */
export type Portals = { tracked_companies: Entry[]; job_boards: Entry[] };

export type ScanPlan = {
  portals: Portals;
  rss: RssSource[];
  pages: PageSource[];
  /** In the order they are asked. */
  arbeitsagentur: ArbeitsagenturSearch[];
  /** In the order they are asked. */
  linkedin: Search[];
  /** Names of what the user switched off. */
  off: string[];
};

const lower = (s: string): string => s.trim().toLowerCase();

const searchKey = (s: Search): string =>
  JSON.stringify([lower(s.location), lower(s.query), s.remote === true]);

/** Searches the last night didn't reach come first; one that has left sources.yml is ignored. */
function linkedinSearches(
  linkedin: Sources['linkedin'],
  first: Search[],
): Search[] {
  const wanted = new Map<string, Search>();
  for (const { location, remote, queries } of linkedin) {
    for (const query of queries) {
      const search = { location, query, ...(remote ? { remote } : {}) };
      if (!wanted.has(searchKey(search))) wanted.set(searchKey(search), search);
    }
  }
  const order = new Set([...first.map(searchKey), ...wanted.keys()]);
  return [...order].flatMap((key) => wanted.get(key) ?? []);
}

// `aggregator: true` switches off career-ops' own "same company and title" check, which ignores the place:
// it would hide a job in Berlin behind the same job in Munich.
const SHOW_ALL = { aggregator: true };

/** Jobs, then apprenticeships; a kind without search words is not searched. */
function arbeitsagenturSearches(
  a: Sources['arbeitsagentur'],
): ArbeitsagenturSearch[] {
  if (!a) return [];
  const { keywords, ausbildung = [], ...where } = a;
  const searches: ArbeitsagenturSearch[] = [
    { ...where, offer: 'jobs', keywords },
    { ...where, offer: 'apprenticeships', keywords: ausbildung },
  ];
  return searches.filter((s) => s.keywords.length > 0);
}

export function buildScanPlan(
  sources: Sources,
  first: Search[] = [],
): ScanPlan {
  const offNames = new Set(sources.off.map((o) => lower(o.name)));
  const on = <T extends { name: string }>(entries: T[]): T[] =>
    entries.filter((e) => !offNames.has(lower(e.name)));

  const boards = Object.entries(sources.boards);

  return {
    portals: {
      tracked_companies: on(
        sources.companies.map(({ url, ...fields }) => ({
          ...SHOW_ALL,
          careers_url: url,
          ...fields,
        })),
      ),
      job_boards: on(
        boards
          .filter(([, fields]) => fields !== false)
          .map(([name, fields]) => ({
            ...SHOW_ALL,
            name,
            provider: name,
            ...(fields === true ? {} : (fields as object)),
          })),
      ),
    },
    rss: on(sources.rss),
    pages: on(sources.pages),
    arbeitsagentur: offNames.has('arbeitsagentur')
      ? []
      : arbeitsagenturSearches(sources.arbeitsagentur),
    linkedin: offNames.has('linkedin')
      ? []
      : linkedinSearches(sources.linkedin, first),
    off: [
      ...sources.off.map((o) => o.name),
      ...boards.filter(([, fields]) => fields === false).map(([name]) => name),
    ],
  };
}
