import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { jobKey } from '../../../src/pipeline/keys.ts';
import {
  fetchPageSources,
  findJobObjects,
  jobFromJsonLd,
  listingLinks,
  parseEmbeddedJobs,
} from '../../../src/pipeline/sources/pages.ts';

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
  assert.deepEqual(
    parseEmbeddedJobs('<html>no data</html>', { name: 'x' }),
    [],
  );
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

test('fetchPageSources: paging stops when nothing new, keep_location trims, failures are isolated and reported', async () => {
  const pages: Record<string, string> = {
    1: next({
      jobs: [gh(1, 'Office Assistant', 'Berlin'), gh(2, 'Driver', 'Vilnius')],
    }),
    2: next({ jobs: [gh(1, 'Office Assistant', 'Berlin')] }),
  };
  const fetchImpl = async (u: string) => {
    if (u.includes('broken'))
      return { ok: false, status: 503, url: u, text: async () => '' };
    const m = /page=(\d)/.exec(u);
    const page = m ? m[1]! : '1';
    return {
      ok: true,
      status: 200,
      url: u,
      text: async () => pages[page] ?? '',
    };
  };
  const logs: string[] = [];
  const rows = await fetchPageSources(
    [
      {
        name: 'Acme',
        type: 'embedded-json',
        url: 'https://careers.example.com/?page={page}',
        max_pages: 3,
        keep_location: 'Berlin',
      },
      {
        name: 'Broken',
        type: 'embedded-json',
        url: 'https://broken',
        max_pages: 1,
      },
    ],
    { fetchImpl, sleep: async () => {}, log: (m) => logs.push(m) },
  );
  assert.equal(rows.length, 1); // Berlin only
  assert.ok(logs.some((l) => l.includes('1 of 2 jobs left out')));
  assert.equal(rows[0]!.location, 'Berlin');
  assert.equal(rows.errors.length, 1);
  assert.ok(logs.some((l) => l.includes('Broken')));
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
