import assert from 'node:assert/strict';
import test from 'node:test';
import type { fetchArbeitsagentur } from '../../../src/pipeline/sources/arbeitsagentur.ts';
import { fetchLinkedinSearch } from '../../../src/pipeline/sources/linkedin.ts';
import type {
  fetchPageSources,
  parseEmbeddedJobs,
} from '../../../src/pipeline/sources/pages.ts';
import type {
  fetchRssSources,
  parseRssJobs,
} from '../../../src/pipeline/sources/rss.ts';
import type {
  ScanRow,
  SourceResult,
} from '../../../src/pipeline/sources/types.ts';

// The run handles every source's result the same way; one shared type keeps them from drifting apart.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const sameResult: [
  Same<Awaited<ReturnType<typeof fetchRssSources>>, SourceResult>,
  Same<Awaited<ReturnType<typeof fetchPageSources>>, SourceResult>,
  Same<Awaited<ReturnType<typeof fetchArbeitsagentur>>, SourceResult>,
  Same<ReturnType<typeof parseRssJobs>, ScanRow[]>,
  Same<ReturnType<typeof parseEmbeddedJobs>, ScanRow[]>,
] = [true, true, true, true, true];

test('every source returns the shared SourceResult', () => {
  assert.deepEqual(sameResult, [true, true, true, true, true]);
});

test('fetchLinkedinSearch return type extends SourceResult with unreached', async () => {
  const result = await fetchLinkedinSearch(
    { searches: [{ location: 'Berlin', queries: [] }], max_total_minutes: 1 },
    {
      fetchImpl: async () => {
        throw new Error('no calls expected');
      },
      sleep: async () => {},
    },
  );
  assert.ok(Array.isArray(result));
  assert.ok(Array.isArray(result.errors));
  assert.ok(Array.isArray(result.unreached));
});
