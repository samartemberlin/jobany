// A night with made-up jobs: the search, the postings and the model are stand-ins.
import type { TestContext } from 'node:test';
import type { Config } from '../../src/config/schema.ts';
import type { FetchJdResult } from '../../src/pipeline/jd.ts';
import type { Job } from '../../src/pipeline/keys.ts';
import { type CollectDeps, collect } from '../../src/run/collect.ts';
import type { ScanOutput, scanAll } from '../../src/run/scan.ts';
import { filters } from '../filter/helpers.ts';
import { setup, summary } from '../record/helpers.ts';
import {
  fakeClaude,
  fakeContext,
  config as fixture,
} from '../support/fake-llm.ts';

export const made = (key: string, o: Partial<Job> = {}): Job => ({
  key,
  url: `https://jobs.example/${key}`,
  company: `Company ${key}`,
  title: 'Event Manager',
  location: 'Berlin',
  source: 'made-up',
  ...o,
});

export const FILTERS = filters({
  places: { keep: ['Berlin'], drop: ['Munich'] },
  employment: { drop: ['internship'] },
  want: [{ profile: 'Events', title: ['event', 'projekt'] }],
  drop: [
    { id: 'SALES', title: ['sales'], why: 'no sales' },
    { id: 'YEARS', text: ['five years'], why: 'new to the job' },
  ],
});

export const scanOf =
  (jobs: Job[], more: Partial<ScanOutput> = {}): typeof scanAll =>
  async () => ({
    jobs,
    repeats: 0,
    bySource: {},
    errors: [],
    unreached: [],
    ...more,
  });

export const posting = (
  jd = 'You plan events.',
  meta: Partial<Job> = {},
): FetchJdResult => ({ jd, meta });

export async function night(
  t: TestContext,
  o: {
    jobs?: Job[];
    known?: string[];
    deps?: Partial<CollectDeps>;
    deadlines?: { search: number; texts: number };
    config?: Pick<Config, 'sources' | 'filters'>;
    first?: Parameters<typeof collect>[0]['first'];
    answer?: Parameters<typeof fakeClaude>[0];
  },
) {
  const files = setup(t);
  const record = files.open();
  const claude = fakeClaude(o.answer ?? (() => '{}'));
  const { passed, outcome } = await collect({
    config: o.config ?? { sources: fixture.sources, filters: FILTERS },
    known: new Set(o.known),
    first: o.first ?? [],
    deadlines: o.deadlines ?? {
      search: Date.now() + 60_000,
      texts: Date.now() + 120_000,
    },
    deps: {
      llm: fakeContext().llm,
      runImpl: claude.runImpl,
      scan: scanOf(o.jobs ?? []),
      fetchJd: async () => posting(),
      ...o.deps,
    },
    record,
  });
  const rows = files.rows('record-ingest/jobs.jsonl');
  return {
    passed,
    outcome,
    record,
    claude,
    rows,
    files,
    keys: passed.map((p) => p.job.key),
    stages: Object.fromEntries(rows.map((r) => [r.key, r.stage])),
    log: () => files.read('record-ingest/log.txt'),
    finish: () => record.finish(summary({ found: outcome.found })),
  };
}
