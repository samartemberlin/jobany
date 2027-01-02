import assert from 'node:assert/strict';
import test from 'node:test';
import type { Job } from '../../src/pipeline/keys.ts';
import type {
  ScanRow,
  SourceError,
  SourceResult,
  Unreached,
} from '../../src/pipeline/sources/types.ts';
import {
  fetchUntil,
  type ScanDeps,
  scanAll,
  splitDuplicates,
} from '../../src/run/scan.ts';
import type { ScanPlan } from '../../src/run/sources-plan.ts';

const AGENCY = { place: 'Berlin', radius_km: 5, days: 3, keywords: ['Koch'] };
const PLAN: ScanPlan = {
  portals: { tracked_companies: [{ name: 'Acme' }], job_boards: [] },
  rss: [{ name: 'Feed', url: 'https://feed.example/rss' }],
  pages: [{ name: 'P', type: 'listing-jsonld', url: 'https://page.example' }],
  arbeitsagentur: [{ ...AGENCY, offer: 'jobs' }],
  linkedin: [
    { location: 'Berlin', query: 'a' },
    { location: 'Germany', query: 'b', remote: true },
  ],
  off: [],
};

const row = (url: string, o: Partial<ScanRow> = {}): ScanRow => ({
  url,
  company: 'Acme',
  title: 'Analyst',
  source: 'x',
  ...o,
});
const result = (
  rows: ScanRow[] = [],
  errors: SourceError[] = [],
): SourceResult => Object.assign([...rows], { errors });
const linkedinResult = (rows: ScanRow[] = [], unreached: Unreached[] = []) =>
  Object.assign(result(rows), { unreached });

const BLOCKED: Unreached = { ...PLAN.linkedin[1]!, why: 'blocked', tries: 9 };

/** Every source returns nothing unless `deps` says otherwise. */
async function scan(deps: Partial<ScanDeps> = {}, plan = PLAN) {
  const logs: string[] = [];
  const out = await scanAll(plan, {
    deadline: Date.now() + 60_000,
    log: (s) => logs.push(s),
    careerOps: async () => result(),
    rss: async () => result(),
    pages: async () => result(),
    arbeitsagentur: async () => result(),
    // Nothing at all would be an error.
    linkedin: async () => linkedinResult([], [BLOCKED]),
    ...deps,
  });
  return { ...out, logs };
}

test('every source is asked, side by side, and bySource counts its jobs', async () => {
  let running = 0;
  const source = (name: string) => async () => {
    running++;
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(running, 5);
    return linkedinResult([row(`https://${name}.example/1`, { source: name })]);
  };
  const out = await scan({
    careerOps: source('ops'),
    rss: source('rss'),
    pages: source('pages'),
    arbeitsagentur: source('agency'),
    linkedin: source('linkedin'),
  });
  assert.deepEqual(out.errors, []);
  assert.deepEqual(out.bySource, {
    ops: 1,
    rss: 1,
    pages: 1,
    agency: 1,
    linkedin: 1,
  });
});

test('a source with nothing to search is not asked', async () => {
  const never = async (): Promise<never> => assert.fail('was asked');
  const out = await scan(
    {
      careerOps: never,
      rss: never,
      pages: never,
      arbeitsagentur: never,
      linkedin: never,
    },
    {
      portals: { tracked_companies: [], job_boards: [] },
      rss: [],
      pages: [],
      arbeitsagentur: [],
      linkedin: [],
      off: ['Gone', 'himalayas'],
    },
  );
  assert.deepEqual(out.errors, []);
  assert.ok(out.logs.includes('switched off: Gone, himalayas'));
});

test('one source throwing, hanging or finding nothing leaves the others', async () => {
  const out = await scan({
    deadline: Date.now() + 50,
    graceMs: 50,
    careerOps: async () => {
      throw new Error('boom');
    },
    rss: () => new Promise(() => {}),
    arbeitsagentur: async () =>
      result([row('https://a.example/1')], [{ company: 'B', error: '500' }]),
    linkedin: () => new Promise(() => {}),
  });
  const late = 'still running after the deadline, given up';
  assert.deepEqual(
    out.jobs.map((j) => j.url),
    ['https://a.example/1'],
  );
  assert.deepEqual(out.errors, [
    { company: 'career-ops', error: 'boom' },
    { company: 'RSS', error: late },
    { company: 'B', error: '500' },
    { company: 'LinkedIn', error: late },
  ]);
  assert.ok(out.logs.includes('ERROR career-ops: boom'));
  const never = { why: 'no time', tries: 0 };
  assert.deepEqual(
    out.unreached,
    PLAN.linkedin.map((s) => ({ ...s, ...never })),
  );
});

test('a source that needs a moment after the deadline to hand over what it has is waited for', async () => {
  const out = await scan({
    deadline: Date.now() + 30,
    graceMs: 2000,
    pages: async () => {
      await new Promise((r) => setTimeout(r, 120));
      return result([row('https://a.example/1')]);
    },
  });
  assert.equal(out.jobs.length, 1);
});

test('linkedin gets the searches in order and the time left; what it did not reach is returned and logged', async () => {
  const missed = [BLOCKED];
  const out = await scan({
    linkedin: async (cfg) => {
      assert.deepEqual(cfg.searches, [
        { location: 'Berlin', queries: ['a'] },
        { location: 'Germany', remote: true, queries: ['b'] },
      ]);
      assert.ok(cfg.max_total_minutes > 0.9 && cfg.max_total_minutes <= 1);
      return linkedinResult([], missed);
    },
  });
  assert.deepEqual(out.unreached, missed);
  assert.ok(
    out.logs.includes(
      'not reached: LinkedIn "b" @ Germany, remote: blocked after 9 tries',
    ),
  );
});

test('linkedin finding nothing at all is an error; with a row, an error or a search not reached it is not', async () => {
  const empty = {
    company: 'LinkedIn',
    error: 'no jobs from any search',
  };
  const failed = { company: 'LinkedIn', error: 'HTTP 500' };
  const cases: [ReturnType<typeof linkedinResult>, SourceError[]][] = [
    [linkedinResult(), [empty]],
    [linkedinResult([row('https://a.example/1')]), []],
    [linkedinResult([], [BLOCKED]), []],
    [Object.assign(result([], [failed]), { unreached: [] }), [failed]],
  ];
  for (const [found, errors] of cases) {
    const out = await scan({ linkedin: async () => found });
    assert.deepEqual(out.errors, errors);
  }
});

test('arbeitsagentur: jobs and apprenticeships one after the other, as one source', async () => {
  const plan: ScanPlan = {
    ...PLAN,
    arbeitsagentur: [
      { ...AGENCY, offer: 'jobs' },
      { ...AGENCY, offer: 'apprenticeships' },
    ],
  };
  const events: string[] = [];
  const out = await scan(
    {
      arbeitsagentur: async ({ offer }) => {
        events.push(`${offer} starts`);
        await new Promise((r) => setTimeout(r, 10));
        events.push(`${offer} ends`);
        return result(
          [row(`https://a.example/${offer}`)],
          [{ company: 'Arbeitsagentur', error: offer }],
        );
      },
    },
    plan,
  );
  assert.deepEqual(events, [
    'jobs starts',
    'jobs ends',
    'apprenticeships starts',
    'apprenticeships ends',
  ]);
  assert.equal(out.jobs.length, 2);
  assert.deepEqual(
    out.errors.map((e) => e.error),
    ['jobs', 'apprenticeships'],
  );
  assert.ok(out.logs.includes('Arbeitsagentur: 2 found, 2 errors'));
});

test('raw data of every source goes to onRaw', async () => {
  const names: string[] = [];
  const source =
    (name: string) => async (_: unknown, o?: { onRaw?: ScanDeps['onRaw'] }) => {
      o?.onRaw?.(name, '');
      return linkedinResult();
    };
  await scan({
    onRaw: (name) => names.push(name),
    careerOps: source('ops'),
    rss: source('rss'),
    pages: source('pages'),
    arbeitsagentur: source('agency'),
    linkedin: source('linkedin'),
  });
  assert.deepEqual(names, ['ops', 'rss', 'pages', 'agency', 'linkedin']);
});

test('the same key twice is one job: the first row stays, gaps are filled, the repeat is counted', async () => {
  const url = 'https://boards.greenhouse.io/acme/jobs/111';
  const out = await scan({
    careerOps: async () => result([row(url, { location: '' })]),
    rss: async () =>
      result([
        row(`${url}?gh_src=abc`, {
          title: 'Other',
          location: 'Berlin',
          posted: '2026-01-02',
          employment_type: 'part_time',
          source: 'rss:Feed',
          query: 'q',
        }),
        row(url, { location: 'Munich' }),
      ]),
  });
  assert.deepEqual(out.jobs, [
    {
      key: 'greenhouse:acme:111',
      url,
      company: 'Acme',
      title: 'Analyst',
      source: 'x',
      location: 'Berlin',
      posted: '2026-01-02',
      employment_type: 'part_time',
    },
  ]);
  assert.equal(out.repeats, 2);
  assert.deepEqual(out.bySource, { x: 1 });
});

test('the remote mark is kept when rows are merged, whichever comes first', async () => {
  const url = 'https://www.linkedin.com/jobs/view/4012345678';
  const plain = row(url, { location: 'Munich, Germany' });
  const marked = row(url, { location: 'Munich, Germany (Remote)' });
  for (const rows of [
    [plain, marked],
    [marked, plain],
    [plain, row(url, { location: 'Remote' })],
  ]) {
    const out = await scan({ linkedin: async () => linkedinResult(rows) });
    assert.equal(out.jobs[0]?.location, 'Munich, Germany (Remote)');
    assert.equal(out.repeats, 1);
  }
});

test('the counts add up: jobs + repeats = rows with an address, the others are errors', async () => {
  const out = await scan({
    careerOps: async () =>
      result([
        row('https://a.example/1'),
        row('https://a.example/1'),
        row('https://a.example/2'), // same company and title: still a job of its own here
        row('', { title: 'Ghost' }),
        row('', { title: 'Ghost 2', company: '' }),
      ]),
  });
  assert.equal(out.jobs.length, 2);
  assert.equal(out.repeats, 1);
  assert.deepEqual(out.errors, [
    { company: 'Acme', error: 'a job without an address: "Ghost"' },
    { company: 'x', error: 'a job without an address: "Ghost 2"' },
  ]);
  assert.ok(
    out.logs.includes(
      'search: 5 found = 2 jobs + 1 repeats + 2 without an address',
    ),
  );
});

test('fetchUntil ends a request at the deadline, keeps the own signal, and starts none afterwards', async () => {
  let calls = 0;
  const hanging = (_: string, init?: RequestInit) => {
    calls++;
    return new Promise<never>((_, reject) => {
      init?.signal?.addEventListener('abort', () =>
        reject(init.signal?.reason as Error),
      );
    });
  };
  const wait = setTimeout(() => {}, 5000); // AbortSignal.timeout alone doesn't keep the process alive
  const own = new AbortController();
  const aborted = fetchUntil(Date.now() + 60_000, hanging)(
    'https://a.example',
    {
      signal: own.signal,
    },
  );
  own.abort(new Error('own'));
  await assert.rejects(aborted, /own/);
  const short = fetchUntil(Date.now() + 50, hanging);
  await assert.rejects(short('https://a.example'), { name: 'TimeoutError' });
  await assert.rejects(short('https://a.example'), /no time left/);
  assert.equal(calls, 2);
  clearTimeout(wait);
});

test('rss, pages and arbeitsagentur start no request and no long pause after the deadline', async () => {
  let pauses = 0;
  const check = async (
    _: unknown,
    o?: {
      fetchImpl?: (url: string) => Promise<unknown>;
      sleep?: (ms: number) => Promise<void>;
    },
  ) => {
    await assert.rejects(o!.fetchImpl!('https://a.example'), /no time left/);
    if (o!.sleep) pauses++;
    await o!.sleep?.(60_000);
    return result();
  };
  const out = await scan({
    deadline: Date.now() - 1,
    graceMs: 2000,
    rss: check,
    pages: check,
    arbeitsagentur: check,
  });
  assert.deepEqual(out.errors, []);
  assert.equal(pauses, 2); // rss makes none
});

const job = (key: string, o: Partial<Job> = {}): Job => ({
  ...row(`https://a.example/${key}`),
  key,
  location: 'Berlin',
  ...o,
});
const duplicates = (...jobs: Job[]) => {
  const split = splitDuplicates(jobs);
  assert.equal(split.unique.length + split.duplicates.length, jobs.length);
  for (const { key } of split.duplicates)
    assert.ok(split.unique.some((j) => j.key === split.sameAs.get(key)));
  return split.duplicates.map((j) => j.key);
};

test('splitDuplicates: same company, title and place is a duplicate, another place is not', () => {
  assert.deepEqual(
    duplicates(
      job('1', { company: 'Acme GmbH', title: 'Analyst (m/w/d)' }),
      job('2', { location: 'Munich' }),
      job('3', { location: 'Berlin, Berlin, Germany' }),
      job('4', { title: 'Engineer' }),
      job('5', { company: 'Other' }),
    ),
    ['3'],
  );
});

test('splitDuplicates: the remote mark makes no other place', () => {
  const at = (key: string, location: string) => job(key, { location });
  assert.deepEqual(
    duplicates(
      at('1', 'Munich, Germany'),
      at('2', 'Munich, Germany (Remote)'),
      at('3', 'Germany (Remote)'),
      at('4', 'Germany'),
    ),
    ['2', '4'],
  );
});

test('splitDuplicates: titles differ by every sign but case, spaces and a gender ending', () => {
  const same = (a: string, b: string) =>
    duplicates(job('1', { title: a }), job('2', { title: b })).length === 1;
  for (const ending of [
    '(m/w/d)',
    '(W/M/D)',
    '( m / f / x )',
    '(m|w|d)',
    '(m/w/*)',
  ])
    assert.ok(same(`Event  Manager ${ending}`, 'event manager'), ending);
  assert.ok(!same('Co-Lead Events', 'Lead Events'));
  assert.ok(!same('C Developer', 'C++ Developer'));
  assert.ok(!same('Developer (C)', 'Developer'));
  assert.ok(!same('Developer (D)', 'Developer'));
  assert.ok(!same('Analyst (m/w/d) Berlin', 'Analyst (w/m/d) Berlin'));
  assert.ok(!same('Analyst (Teilzeit)', 'Analyst'));
});

test('splitDuplicates: all places count, in any order', () => {
  const at = (key: string, location: string) => job(key, { location });
  assert.deepEqual(
    duplicates(
      at('1', 'Berlin; Hamburg'),
      at('2', 'Berlin; Munich'),
      at('3', 'Hamburg; Berlin (Remote)'),
      at('4', 'Berlin'),
    ),
    ['3'],
  );
});

test('splitDuplicates: unknown is not the same', () => {
  // Only one names a place.
  assert.deepEqual(duplicates(job('1'), job('2', { location: '' })), []);
  assert.deepEqual(duplicates(job('1', { location: undefined }), job('2')), []);
  // Neither names a place.
  const nowhere = { location: '' };
  assert.deepEqual(duplicates(job('1', nowhere), job('2', nowhere)), []);
  // No company, no title, or other letters.
  const nameless = { company: '' };
  assert.deepEqual(duplicates(job('1', nameless), job('2', nameless)), []);
  assert.deepEqual(
    duplicates(job('1', { title: '東京' }), job('2', { title: '大阪' })),
    [],
  );
  const untitled = { title: '' };
  assert.deepEqual(duplicates(job('1', untitled), job('2', untitled)), []);
  // Long places that differ only at the end.
  const area = 'Greater Munich Metropolitan ';
  assert.deepEqual(
    duplicates(
      job('1', { location: `${area}Area` }),
      job('2', { location: `${area}Region` }),
    ),
    [],
  );
});
