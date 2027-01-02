import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { judge } from '../../../src/filter/judge.ts';
import { jobKey } from '../../../src/pipeline/keys.ts';
import {
  fetchPageSources,
  findJobObjects,
  jobFromJsonLd,
  listingLinks,
  type PageSource,
  parseEmbeddedJobs,
} from '../../../src/pipeline/sources/pages.ts';
import { filters, job } from '../../filter/helpers.ts';

const next = (data: unknown): string =>
  `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script></html>`;

const gh = (id: number, title: string, loc: string, lang = 'de') => ({
  absolute_url: `https://careers.example.com/${lang}/jobs/${id}?gh_jid=${id}`,
  title,
  location: { name: loc },
  first_published: '2026-10-08T04:00:00-04:00',
});

test('findJobObjects walks nested data and ignores non-jobs', () => {
  const tree = {
    a: {
      dataMap: {
        x: {
          jobs: [
            gh(1, 'Project Coordinator', 'Berlin'),
            { title: 'No link here' },
            { name: 'Dept', url: 'not-a-url' },
          ],
        },
      },
    },
  };
  const jobs = findJobObjects(tree);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0]!.location, 'Berlin');
  assert.equal(jobs[0]!.posted, '2026-10-08');
});

test('parseEmbeddedJobs: Greenhouse-shaped jobs in __NEXT_DATA__, one row per job even across language urls', () => {
  const html = next({
    props: {
      pageProps: {
        jobs: {
          dataMap: {
            de: { jobs: [gh(11, 'Office Assistant', 'Berlin', 'de')] },
            en: {
              jobs: [
                gh(11, 'Office Assistant', 'Berlin', 'en'),
                gh(12, 'Event Manager', 'Hamburg'),
              ],
            },
          },
        },
      },
    },
  });
  const rows = parseEmbeddedJobs(html, { name: 'Acme' });
  assert.equal(rows.length, 3); // three distinct urls
  assert.equal(rows[0]!.company, 'Acme');
  assert.equal(rows[0]!.source, 'page:Acme');
  assert.equal(jobKey(rows[0]!.url), jobKey(rows[1]!.url)); // ...but one job key per Greenhouse id
  const parse = (page: string) => parseEmbeddedJobs(page, { name: 'x' });
  assert.throws(() => parse('<html>no data</html>'), /no job list/);
  assert.throws(() => parse(html.split('{').join('')), /broken/);
  assert.deepEqual(parse(next({})), []);
});

test('gh_jid keys: same job in every language collapses', () => {
  assert.equal(
    jobKey('https://careers.example.com/de/jobs/1001001?gh_jid=1001001'),
    'gh:example.com:1001001',
  );
  assert.equal(
    jobKey('https://careers.example.com/fr/jobs/1001001?gh_jid=1001001'),
    'gh:example.com:1001001',
  );
});

test('listingLinks resolves relative links and filters by pattern', () => {
  const html =
    '<a href="/en/job/abc">A</a><a href="/about">x</a><a href="https://other.org/job/zzz">B</a><a href="/en/job/abc#top">dup</a>';
  assert.deepEqual(listingLinks(html, 'https://jobs.example.org/', '/job/'), [
    'https://jobs.example.org/en/job/abc',
    'https://other.org/job/zzz',
  ]);
});

test('jobFromJsonLd maps place, remote and organisation', () => {
  const j = jobFromJsonLd(
    {
      title: 'Referent &amp; Co',
      datePosted: '2026-10-09T10:00',
      hiringOrganization: { name: 'Acme GmbH' },
      jobLocation: {
        address: { addressLocality: 'Berlin', addressRegion: 'BE' },
      },
    },
    { name: 'Acme', url: 'https://x/1' },
  );
  assert.deepEqual(j, {
    url: 'https://x/1',
    title: 'Referent & Co',
    company: 'Acme GmbH',
    location: 'Berlin, BE',
    posted: '2026-10-09',
    source: 'page:Acme',
  });
  assert.equal(
    jobFromJsonLd(
      { title: 'T', jobLocationType: 'TELECOMMUTE' },
      { name: 'N', url: 'u' },
    ).location,
    'Remote',
  );
});

test('parseEmbeddedJobs: jobs that differ only in the query of their address are not one job', () => {
  const at = (id: number) => ({
    title: 'Cook',
    url: `https://x.example/job?utm_source=${id}&id=${id}`,
  });
  const rows = parseEmbeddedJobs(next([at(1), at(2), at(1)]), { name: 'x' });
  assert.equal(rows.length, 2);
});

test('jobFromJsonLd: every place once, and remote is said', () => {
  const at = (addressLocality: string, addressRegion?: string) => ({
    address: { addressLocality, addressRegion },
  });
  const cases: [unknown, unknown, string][] = [
    [
      [at('Munich'), at('Berlin', 'BE'), at('Munich')],
      '',
      'Munich; Berlin, BE',
    ],
    [[at('Munich'), at('Berlin')], 'TELECOMMUTE', 'Munich; Berlin (Remote)'],
    [[{ address: 'Berlin &amp; more' }, {}, null], [], 'Berlin & more'],
    [undefined, ['TELECOMMUTE'], 'Remote'],
    [at(''), undefined, ''],
  ];
  for (const [jobLocation, jobLocationType, location] of cases)
    assert.equal(
      jobFromJsonLd(
        { title: 'T', jobLocation, jobLocationType },
        { name: 'N', url: 'u' },
      ).location,
      location,
    );
});

test('jobFromJsonLd: a remote job says from which country', () => {
  const where = (job: object) =>
    jobFromJsonLd(
      { title: 'T', jobLocationType: 'TELECOMMUTE', ...job },
      { name: 'N', url: 'u' },
    ).location;
  const at = (addressLocality: string, addressCountry: unknown) => ({
    jobLocation: { address: { addressLocality, addressCountry } },
  });
  assert.equal(where(at('New York', 'US')), 'New York, US (Remote)');
  assert.equal(where(at('Berlin', { name: 'DE' })), 'Berlin, DE (Remote)');
  const applicantLocationRequirements = [{ name: 'USA' }, { name: 'Canada' }];
  assert.equal(
    where({ applicantLocationRequirements }),
    'USA; Canada (Remote)',
  );
  // Not remote: the town is enough.
  assert.equal(
    where({ ...at('Berlin', 'DE'), jobLocationType: undefined }),
    'Berlin',
  );
  const places = { keep: ['Berlin', 'Remote'], drop: ['US', 'USA', 'Canada'] };
  const rule = (location: string) =>
    judge(job({ location }), filters({ places })).rule;
  assert.equal(rule('New York, US (Remote)'), 'PLACE');
  assert.equal(rule('USA; Canada (Remote)'), 'PLACE');
  assert.equal(rule('Berlin, DE (Remote)'), null);
  assert.equal(rule('Germany (Remote)'), null);
});

/** `answers` by address; a number is a failed request. */
async function read(
  source: Partial<PageSource>,
  answers: Record<string, string | number>,
) {
  const logs: string[] = [];
  const asked: string[] = [];
  const url = 'https://x.example/?page={page}';
  const rows = await fetchPageSources(
    [{ name: 'Acme', type: 'embedded-json', url, ...source }],
    {
      fetchImpl: async (u) => {
        asked.push(u);
        const a = answers[u.replace('https://x.example', '')] ?? 404;
        return {
          ok: typeof a === 'string',
          status: typeof a === 'string' ? 200 : a,
          url: u,
          text: async () => String(a),
        };
      },
      sleep: async () => {},
      log: (l) => logs.push(l),
    },
  );
  for (const { error } of rows.errors)
    assert.ok(logs.includes(`page source "Acme" failed: ${error}`));
  return {
    titles: rows.map((r) => r.title),
    errors: rows.errors.map((e) => e.error),
    asked: asked.length,
    logs,
  };
}
const list = (...ids: number[]) =>
  next(ids.map((id) => gh(id, `Job ${id}`, 'Vilnius')));

test('pages: paging stops when nothing is new, and jobs anywhere are kept', async () => {
  const r = await read(
    { max_pages: 5 },
    { '/?page=1': list(1, 2), '/?page=2': list(2, 3), '/?page=3': list(3) },
  );
  assert.deepEqual(r.titles, ['Job 1', 'Job 2', 'Job 3']);
  assert.deepEqual([r.errors, r.asked], [[], 3]);
});

test('pages: a list page that fails or has no list is an error, the pages before it stay', async () => {
  for (const [second, error] of [
    [503, 'page 2: HTTP 503'],
    ['<html>wall</html>', 'page 2: no job list in the page'],
  ] as const) {
    const r = await read(
      { max_pages: 5 },
      { '/?page=1': list(1), '/?page=2': second },
    );
    assert.deepEqual([r.titles, r.errors], [['Job 1'], [error]]);
  }
});

test('pages: if only the look behind max_pages fails, it is no error', async () => {
  const pages = { '/?page=1': list(1), '/?page=2': 404 };
  const { titles, errors, logs } = await read({ max_pages: 1 }, pages);
  assert.deepEqual([titles, errors], [['Job 1'], []]);
  assert.ok(logs.some((l) => /can't tell if there are more/.test(l)));
  // A page that is wanted is one.
  const wanted = await read({ max_pages: 2 }, pages);
  assert.deepEqual(wanted.errors, ['page 2: HTTP 404']);
});

test('pages: more jobs behind max_pages are an error, a list that ends there is none', async () => {
  const pages = {
    '/?page=1': list(1),
    '/?page=2': list(2),
    '/?page=3': list(),
  };
  const all = await read({ max_pages: 2 }, pages);
  assert.deepEqual([all.titles, all.errors], [['Job 1', 'Job 2'], []]);
  for (const max_pages of [1, undefined]) {
    const cut = await read({ max_pages }, pages);
    assert.deepEqual(
      [cut.titles, cut.errors],
      [['Job 1'], ['stopped at max_pages = 1, but there are more jobs']],
    );
  }
  // Without {page} there is only one page.
  const one = await read(
    { url: 'https://x.example/all', max_pages: 3 },
    { '/all': list(1) },
  );
  assert.deepEqual([one.titles, one.errors, one.asked], [['Job 1'], [], 1]);
});

test('pages: job pages that give no job are one error with their count', async () => {
  const posting = `<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', title: 'Cook' })}</script>`;
  const source = {
    type: 'listing-jsonld',
    url: 'https://x.example/list',
  };
  const links = (...n: number[]) =>
    n.map((i) => `<a href="/job/${i}">x</a>`).join('');
  const some = await read(source, {
    '/list': links(1, 2, 3, 4),
    '/job/1': 500,
    '/job/2': posting,
    '/job/3': 'gone',
  });
  assert.deepEqual(some.titles, ['Cook']);
  assert.deepEqual(some.errors, [
    '3 of 4 job pages gave no job: 2 could not be loaded, 1 had no job posting',
  ]);
  const none = await read(source, { '/list': links(1) });
  assert.equal(none.errors.length, 1);
  const empty = await read(source, { '/list': '' });
  assert.match(empty.errors[0] ?? '', /^no jobs found/);
});

test('pages: one source failing leaves the others', async () => {
  const rows = await fetchPageSources(
    ['https://broken.example', 'https://x.example'].map((url, i) => ({
      name: `S${i}`,
      type: 'embedded-json',
      url,
    })),
    {
      fetchImpl: async (u) => ({
        ok: !u.includes('broken'),
        status: 503,
        text: async () => list(1),
      }),
      sleep: async () => {},
      log() {},
    },
  );
  assert.equal(rows.length, 1);
  assert.deepEqual(rows.errors, [{ company: 'S0', error: 'page 1: HTTP 503' }]);
});

test('fetchPageSources calls onRaw with page body and ignores a throwing onRaw', async () => {
  const rawNames: string[] = [];
  const logs: string[] = [];
  const html = next({ jobs: [gh(1, 'Event Manager', 'Berlin')] });
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    text: async () => html,
  });
  await fetchPageSources(
    [
      {
        name: 'Test',
        type: 'embedded-json',
        url: 'https://x/?page={page}',
        max_pages: 1,
      },
    ],
    {
      fetchImpl,
      sleep: async () => {},
      onRaw: (name) => rawNames.push(name),
      log: (m) => logs.push(m),
    },
  );
  assert.ok(rawNames.some((n) => /^\d+-page-Test-\d+$/.test(n)));

  // Throwing onRaw does not stop the fetch
  const rows2 = await fetchPageSources(
    [
      {
        name: 'Boom',
        type: 'embedded-json',
        url: 'https://x/?page={page}',
        max_pages: 1,
      },
    ],
    {
      fetchImpl,
      sleep: async () => {},
      onRaw: () => {
        throw new Error('raw error');
      },
      log: (m) => logs.push(m),
    },
  );
  assert.equal(rows2.length, 1);
  assert.ok(logs.some((l) => l.includes('raw error')));
});

test('listing-jsonld visits detail pages and extracts JSON-LD JobPosting', async () => {
  const listingHtml =
    '<html><a href="/job/dev">Dev</a><a href="/about">x</a></html>';
  const jld = JSON.stringify({
    '@type': 'JobPosting',
    title: 'Developer',
    hiringOrganization: { name: 'Acme' },
    datePosted: '2026-11-01',
  });
  const detailHtml = `<html><script type="application/ld+json">${jld}</script></html>`;
  const pages: Record<string, string> = {
    'https://jobs.example.org/listing': listingHtml,
    'https://jobs.example.org/job/dev': detailHtml,
  };
  const rawNames: string[] = [];
  const logs: string[] = [];
  const fetchImpl = async (u: string) => ({
    ok: true,
    status: 200,
    url: u,
    text: async () => pages[u] ?? '',
  });
  const rows = await fetchPageSources(
    [
      {
        name: 'SampleOrg',
        type: 'listing-jsonld',
        url: 'https://jobs.example.org/listing',
        link: '/job/',
      },
    ],
    {
      fetchImpl,
      sleep: async () => {},
      onRaw: (name) => rawNames.push(name),
      log: (m) => logs.push(m),
    },
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.title, 'Developer');
  assert.equal(rows[0]!.source, 'page:SampleOrg');
  assert.equal(rows[0]!.url, 'https://jobs.example.org/job/dev');
  // onRaw called for listing page and detail page
  assert.ok(rawNames.some((n) => /^\d+-page-SampleOrg-listing$/.test(n)));
  assert.ok(rawNames.some((n) => /^\d+-page-SampleOrg-detail$/.test(n)));
  assert.equal(rows.errors.length, 0);
});

// N3: error page body must be emitted to onRaw even on non-2xx status
test('onRaw receives body of a non-2xx listing page (N3)', async () => {
  const rawBodies: string[] = [];
  const r = await fetchPageSources(
    [
      {
        name: 'T',
        type: 'embedded-json',
        url: 'https://careers.example.com/jobs',
      },
    ],
    {
      fetchImpl: async () => ({
        ok: false,
        status: 503,
        url: 'https://careers.example.com/jobs',
        text: async () => 'service unavailable body',
      }),
      onRaw: (_name, body) => rawBodies.push(body),
      log() {},
    },
  );
  assert.equal(r.errors.length, 1); // source failed
  // Body was emitted despite non-2xx status
  assert.ok(
    rawBodies.some((b) => b === 'service unavailable body'),
    `expected error body in onRaw: ${JSON.stringify(rawBodies)}`,
  );
});

// N5: fetchPageSources refuses loopback by default (uses safeFetchLike)
test('fetchPageSources refuses loopback URL by default (N5)', async () => {
  const logs: string[] = [];
  const r = await fetchPageSources(
    [{ name: 'T', type: 'embedded-json', url: 'http://127.0.0.1/jobs' }],
    { log: (m) => logs.push(m) },
  );
  assert.equal(r.errors.length, 1);
  assert.ok(
    logs.some(
      (m) =>
        m.includes('127.0.0.1') || m.includes('blocked') || m.includes('T'),
    ),
    `expected SSRF block log, got: ${JSON.stringify(logs)}`,
  );
});

// ---- server-based test (plain-fetch) ----------------------------------------

let pagesServerPort = 0;
let pagesServerRequests = 0;
const pagesServer = createServer((_req, res) => {
  pagesServerRequests++;
  res.end('[]');
});

test.before(async () => {
  await new Promise<void>((r) => pagesServer.listen(0, '127.0.0.1', r));
  pagesServerPort = (pagesServer.address() as AddressInfo).port;
});
test.after(() => {
  pagesServer.closeAllConnections();
  pagesServer.close();
});

test('fetchPageSources default fetchImpl blocks 127.0.0.1 before TCP — server gets no requests (N5)', async () => {
  pagesServerRequests = 0;
  await fetchPageSources(
    [
      {
        name: 'T',
        type: 'embedded-json',
        url: `http://127.0.0.1:${pagesServerPort}/jobs`,
      },
    ],
    { log() {} },
  );
  assert.equal(
    pagesServerRequests,
    0,
    `safeFetchLike should block before TCP; got ${pagesServerRequests} request(s)`,
  );
});
