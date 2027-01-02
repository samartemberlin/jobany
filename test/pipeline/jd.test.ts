import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { JobPosting } from '../../src/pipeline/html.ts';
import {
  extractJobPosting,
  fromJobPosting,
  htmlToText,
} from '../../src/pipeline/html.ts';
import { fetchJd } from '../../src/pipeline/jd.ts';

const __dir = fileURLToPath(new URL('.', import.meta.url));
const FAKE_CAREER_OPS_DIR = join(__dir, '../fixtures/career-ops-fake');

type FetchResult = { ok: boolean; status: number; text: () => Promise<string> };
const htmlWith = (text: string): string =>
  `<html><script type="application/ld+json">{"@type":"JobPosting","title":"T","hiringOrganization":{"name":"C"},"description":"${text}"}</script></html>`;
const htmlBody = (text: string): string => `<html><body>${text}</body></html>`;
const res = (body: string, status = 200): FetchResult => ({
  ok: status < 400,
  status,
  text: async () => body,
});
const noFetch: () => Promise<never> = () => {
  throw new Error('fetch must not be called');
};

const longText = 'x'.repeat(700);
const longBody = 'y'.repeat(700);

test('linkedin key: calls linkedinFetch, returns its text when long enough', async () => {
  const r = await fetchJd(
    {
      key: 'linkedin:11223344556',
      url: 'https://www.linkedin.com/jobs/view/11223344556/',
    },
    {
      fetchImpl: noFetch as never,
      linkedinFetch: async () => longText,
    },
  );
  assert.ok(r !== null);
  assert.ok(r.jd.startsWith('x'));
  assert.equal(r.meta.source, 'linkedin');
});

test('linkedin key: returns null when linkedinFetch gives null', async () => {
  const r = await fetchJd(
    { key: 'linkedin:1', url: 'https://www.linkedin.com/jobs/view/1/' },
    {
      fetchImpl: noFetch as never,
      linkedinFetch: async () => null,
    },
  );
  assert.equal(r, null);
});

test('linkedin key: returns text as-is (short-text filtering is done inside fetchLinkedinJd, not fetchJd)', async () => {
  const r = await fetchJd(
    { key: 'linkedin:1', url: 'https://www.linkedin.com/jobs/view/1/' },
    {
      fetchImpl: noFetch as never,
      linkedinFetch: async () => 'too short',
    },
  );
  assert.ok(r !== null);
  assert.equal(r.jd, 'too short');
});

test('ATS key: runs career-ops fetch-jd.mjs and returns text (real fake script)', async () => {
  const r = await fetchJd(
    {
      key: 'greenhouse:acme:1',
      url: 'https://boards.greenhouse.io/acme/jobs/1',
    },
    {
      fetchImpl: noFetch as never,
      careerOpsDir: FAKE_CAREER_OPS_DIR,
      env: { PATH: process.env.PATH ?? '' },
    },
  );
  assert.ok(r !== null, 'expected career-ops to return text');
  assert.ok(r.jd.length >= 200);
  assert.equal(r.meta.source, 'ats-api');
});

test('ATS key: falls through to page when career-ops returns null or short', async () => {
  const shortHtml = htmlWith(longText);
  let fetched = '';
  const r = await fetchJd(
    {
      key: 'greenhouse:acme:1',
      url: 'https://boards.greenhouse.io/acme/jobs/1',
    },
    {
      fetchImpl: async (u) => {
        fetched = u;
        return res(shortHtml);
      },
      atsFetch: async () => null,
    },
  );
  assert.ok(r !== null);
  assert.equal(fetched, 'https://boards.greenhouse.io/acme/jobs/1');
});

test('JSON-LD: extracts description from schema.org JobPosting', async () => {
  const r = await fetchJd(
    { key: 'url:aabbcc001122', url: 'https://example.org/jobs/1' },
    { fetchImpl: async () => res(htmlWith(longText)) },
  );
  assert.ok(r !== null);
  assert.ok(r.jd.includes('x'));
  assert.equal(r.meta.source, 'jsonld');
});

test('HTML fallback: htmlToText when no JSON-LD and body long enough', async () => {
  const r = await fetchJd(
    { key: 'url:aabbcc001122', url: 'https://example.org/jobs/1' },
    { fetchImpl: async () => res(htmlBody(longBody.repeat(3))) },
  );
  assert.ok(r !== null);
  assert.equal(r.meta.source, 'html');
});

test('returns null when page is short and has no job data', async () => {
  const r = await fetchJd(
    { key: 'url:aabbcc001122', url: 'https://example.org/jobs/1' },
    { fetchImpl: async () => res('<html><body>Not found</body></html>') },
  );
  assert.equal(r, null);
});

test('returns null when page fetch fails', async () => {
  const r = await fetchJd(
    { key: 'url:aabbcc001122', url: 'https://example.org/jobs/1' },
    { fetchImpl: async () => res('', 500) },
  );
  assert.equal(r, null);
});

test('pageOnly skips LinkedIn and ATS, goes to page', async () => {
  const r = await fetchJd(
    { key: 'linkedin:1', url: 'https://www.linkedin.com/jobs/view/1/' },
    {
      fetchImpl: async () => res(htmlBody(longBody.repeat(3))),
      linkedinFetch: async () => {
        throw new Error('must not be called');
      },
      pageOnly: true,
    },
  );
  assert.ok(r !== null);
  assert.equal(r.meta.source, 'html');
});

test('onRaw called for ATS output and page HTML', async () => {
  const rawNames: string[] = [];
  await fetchJd(
    {
      key: 'greenhouse:acme:1',
      url: 'https://boards.greenhouse.io/acme/jobs/1',
    },
    {
      fetchImpl: async () => res(htmlWith(longText)),
      careerOpsDir: FAKE_CAREER_OPS_DIR,
      env: { PATH: process.env.PATH ?? '' },
      onRaw: (name) => rawNames.push(name),
    },
  );
  assert.ok(rawNames.some((n) => /^\d+-ats-greenhouse_acme_1$/.test(n)));

  // When career-ops returns null, page is fetched and onRaw gets the page HTML
  const rawNames2: string[] = [];
  await fetchJd(
    {
      key: 'greenhouse:acme:1',
      url: 'https://boards.greenhouse.io/acme/jobs/1',
    },
    {
      fetchImpl: async () => res(htmlWith(longText)),
      atsFetch: async () => null,
      onRaw: (name) => rawNames2.push(name),
    },
  );
  assert.ok(rawNames2.some((n) => /^\d+-page-greenhouse_acme_1$/.test(n)));
});

// N3: error bodies must be emitted to onRaw even on non-2xx status
test('onRaw receives body of a non-2xx page response (N3)', async () => {
  const rawBodies: string[] = [];
  const r = await fetchJd(
    { key: 'page:test:1', url: 'https://example.com/jobs/1' },
    {
      fetchImpl: async () => ({
        ok: false,
        status: 404,
        text: async () => 'not found body',
        url: 'https://example.com/jobs/1',
      }),
      onRaw: (_name, body) => rawBodies.push(body),
      log() {},
    },
  );
  // fetchJd returns null (non-2xx page)
  assert.equal(r, null);
  // But the body was still emitted to onRaw
  assert.ok(
    rawBodies.some((b) => b === 'not found body'),
    `expected 'not found body' in onRaw: ${JSON.stringify(rawBodies)}`,
  );
});

// N5: onRaw is passed by fetchJd to LinkedIn
test('fetchJd passes onRaw to LinkedIn (N5)', async () => {
  const rawNames: string[] = [];
  await fetchJd(
    { key: 'linkedin:999', url: 'https://www.linkedin.com/jobs/view/999/' },
    {
      linkedinFetch: async (_id, o) => {
        if (o.onRaw) o.onRaw('li-test', 'body');
        return null;
      },
      onRaw: (name) => rawNames.push(name),
    },
  );
  assert.ok(
    rawNames.includes('li-test'),
    `onRaw not passed to linkedin: ${rawNames}`,
  );
});

// N5: fetchJd refuses loopback by default (uses safeFetchLike)
test('fetchJd refuses loopback URL by default (N5)', async () => {
  const logs: string[] = [];
  const r = await fetchJd(
    { key: 'page:loopback:1', url: 'http://127.0.0.1/jobs' },
    { log: (m) => logs.push(m) },
  );
  assert.equal(r, null);
  // The error should mention the blocked URL or the fetch failure
  assert.ok(
    logs.some((m) => m.includes('127.0.0.1') || m.includes('blocked')),
    `expected SSRF block log, got: ${JSON.stringify(logs)}`,
  );
});

test('fetch-jd gets no secret from env', async () => {
  const envs: Record<string, string>[] = [];
  await fetchJd(
    {
      key: 'greenhouse:acme:1',
      url: 'https://boards.greenhouse.io/acme/jobs/1',
    },
    {
      fetchImpl: noFetch as never,
      atsFetch: async (_dir, _url, env) => {
        envs.push(env);
        return null;
      },
      env: {
        PATH: '/usr/bin',
        ANTHROPIC_API_KEY: 'secret-key',
        LINKEDIN_KEY: 'li-key-xyz',
      },
    },
  );
  const vals = Object.values(envs[0] ?? {});
  assert.ok(
    !vals.includes('secret-key'),
    'ANTHROPIC_API_KEY must not reach atsFetch',
  );
  assert.ok(
    !vals.includes('li-key-xyz'),
    'LINKEDIN_KEY must not reach atsFetch',
  );
});

test('LinkedIn gets run deadline', async () => {
  let received: number | undefined;
  await fetchJd(
    { key: 'linkedin:1', url: 'https://www.linkedin.com/jobs/view/1/' },
    {
      fetchImpl: noFetch as never,
      linkedinFetch: async (_id, o) => {
        received = o.deadline;
        return null;
      },
      deadline: 99999,
    },
  );
  assert.equal(received, 99999);
});

test('htmlToText converts HTML to plain text', () => {
  assert.equal(htmlToText('<p>Hello <b>World</b></p>'), 'Hello World');
  const withScript = '<script>bad</script><p>good</p>';
  assert.ok(htmlToText(withScript).includes('good'));
  assert.ok(!htmlToText(withScript).includes('bad'));
  assert.equal(htmlToText(''), '');
  assert.equal(htmlToText('plain text'), 'plain text');
  assert.ok(htmlToText('<br>line1<br>line2').includes('\n'));
});

test('extractJobPosting finds JobPosting in JSON-LD array', () => {
  const html = `<script type="application/ld+json">[{"@type":"WebSite"},{"@type":"JobPosting","title":"Eng","description":"desc"}]</script>`;
  const jp = extractJobPosting(html);
  assert.ok(jp !== null);
  assert.equal(jp.title, 'Eng');
});

test('extractJobPosting finds JobPosting nested in @graph', () => {
  const html = `<script type="application/ld+json">{"@graph":[{"@type":"Organization"},{"@type":"JobPosting","title":"Dev","description":"desc"}]}</script>`;
  const jp = extractJobPosting(html);
  assert.ok(jp !== null);
  assert.equal(jp.title, 'Dev');
});

test('the employment type stays as the source wrote it', () => {
  const cases: [unknown, string | undefined][] = [
    ['FULL_TIME', 'FULL_TIME'],
    [['FULL_TIME', 'INTERN'], 'FULL_TIME, INTERN'],
    ['Werkstudent', 'Werkstudent'],
    [' International\n Trainee ', 'International Trainee'],
    [[], undefined],
    [null, undefined],
    [[7, {}], undefined],
  ];
  for (const [employmentType, text] of cases)
    assert.equal(
      fromJobPosting(posting({ employmentType })).employment_type,
      text,
    );
});

test('JSON-LD: fromJobPosting extracts title, company, city, deadline, employment_type', () => {
  const jp: JobPosting = {
    '@type': 'JobPosting',
    title: 'Software Engineer',
    hiringOrganization: { name: 'Acme Corp' },
    jobLocation: { address: { addressLocality: 'Berlin' } },
    datePosted: '2026-12-01',
    validThrough: '2027-03-31T00:00:00',
    employmentType: 'FULL_TIME',
    description: 'x'.repeat(300),
  };
  const r = fromJobPosting(jp);
  assert.equal(r.title, 'Software Engineer');
  assert.equal(r.company, 'Acme Corp');
  assert.equal(r.location, 'Berlin');
  assert.equal(r.posted, '2026-12-01');
  assert.equal(r.deadline, '2027-03-31');
  assert.equal(r.employment_type, 'FULL_TIME');
  assert.equal(r.source, 'jsonld');
});

// ---- server-based tests (plain-fetch and env) --------------------------------

let jdServerPort = 0;
let jdServerRequests = 0;
const jdServer = createServer((_req, res) => {
  jdServerRequests++;
  res.end('ok');
});

test.before(async () => {
  await new Promise<void>((r) => jdServer.listen(0, '127.0.0.1', r));
  jdServerPort = (jdServer.address() as AddressInfo).port;
});
test.after(() => {
  jdServer.closeAllConnections();
  jdServer.close();
});

test('fetchJd default fetchImpl blocks 127.0.0.1 before TCP — server gets no requests (N5)', async () => {
  jdServerRequests = 0;
  await fetchJd(
    {
      key: `page:loopback-srv:1`,
      url: `http://127.0.0.1:${jdServerPort}/jobs`,
    },
    { log() {} },
  );
  assert.equal(
    jdServerRequests,
    0,
    `safeFetchLike should block before TCP; got ${jdServerRequests} request(s)`,
  );
});

test('fetchJd uses passed env not process.env for careerOps child (N5)', async () => {
  const savedPath = process.env.PATH;
  process.env.PATH = 'MARKER_SENTINEL_PATH_VALUE';
  const capturedEnvs: Record<string, string>[] = [];
  try {
    await fetchJd(
      {
        key: 'greenhouse:acme:99',
        url: 'https://boards.greenhouse.io/acme/jobs/99',
      },
      {
        fetchImpl: async () =>
          ({ ok: false, status: 0, text: async () => '' }) as never,
        atsFetch: async (_dir, _url, env) => {
          capturedEnvs.push(env);
          return null;
        },
        env: { PATH: '/custom/safe/path' },
      },
    );
  } finally {
    if (savedPath === undefined) delete process.env.PATH;
    else process.env.PATH = savedPath;
  }
  const pathValue = capturedEnvs[0]?.PATH;
  assert.notEqual(
    pathValue,
    'MARKER_SENTINEL_PATH_VALUE',
    'child must use passed env, not process.env',
  );
  assert.equal(
    pathValue,
    '/custom/safe/path',
    'child must use the PATH from the passed env',
  );
});

// ---- Point-1 performance tests (linear-time tag stripping) ------------------

test('htmlToText keeps all text and drops all code', () => {
  const cases: [string, string][] = [
    [
      '<p>less than 5 < 6 years</p><p>after</p>',
      'less than 5 < 6 years\nafter',
    ],
    ['<SCRIPT>no</SCRIPT >yes', 'yes'],
    ['<!-- <p>no</p> -->yes', 'yes'],
    ['<style>a{}</style><noscript>no</noscript>yes', 'yes'],
    ['<p>one</p><script>never closed <p>two</p>', 'one\nnever closed two'],
    ['<p>one</p><!-- never closed <p>two</p>', 'one\ntwo'],
    ['<i title="a <br> b">x</i>', 'b">x'],
    [
      '<link rel="x"><ul><li class="y">one</li><li>two</li></ul>',
      '- one\n- two',
    ],
    ['one<br class="z"/>two<BR>three', 'one\ntwo\nthree'],
    ['<scripture>text</scripture>', 'text'],
    ['<style-guide>text</style-guide>', 'text'],
    ['<style>a</style-x>b</style>yes', 'yes'],
  ];
  for (const [html, text] of cases)
    assert.equal(htmlToText(html), text, `htmlToText(${html})`);
});

const ldJson = (data: unknown) =>
  `<script type="application/ld+json">${JSON.stringify(data)}</script>`;
const posting = (more = {}) => ({
  '@type': 'JobPosting',
  title: 'Cook',
  ...more,
});

test('letters that grow when lowercased do not shift the parsing', () => {
  const employer = { hiringOrganization: 'İstanbul Grill' };
  const page = `<h1>İstanbul Grill</h1><p>Cook</p>${ldJson(posting(employer))}<p>end</p>`;
  assert.equal(extractJobPosting(page)?.title, 'Cook');
  assert.equal(htmlToText(page), 'İstanbul Grill\nCook\nend');
});

test('extractJobPosting is not misled by other scripts', () => {
  for (const before of [
    '<!-- <script src=x> -->',
    '<p data-x="<script>">x</p>',
    '<script>var a;</script>',
    '<SCRIPT src="a.js"></SCRIPT >',
  ])
    assert.equal(
      extractJobPosting(before + ldJson(posting()))?.title,
      'Cook',
      before,
    );
});

test('huge JSON-LD lists are read or skipped, never an error', () => {
  const many = Array.from({ length: 400_000 }, () => 1);
  const start = performance.now();
  assert.equal(extractJobPosting(ldJson([...many, posting()]))?.title, 'Cook');
  assert.equal(
    extractJobPosting(ldJson({ '@graph': [...many, posting()] }))?.title,
    'Cook',
  );
  // Far above what it takes, as the machine may be busy; quadratic time takes longer.
  assert.ok(performance.now() - start < 20_000);
});

test('broken JSON-LD blocks are passed quickly and hide nothing', () => {
  const open = '<script type="application/ld+json">';
  const page = `${open.repeat(30_000)}</script>${ldJson(posting())}`;
  const start = performance.now();
  assert.equal(extractJobPosting(page)?.title, 'Cook');
  // Far above what it takes, as the machine may be busy; quadratic time takes longer.
  assert.ok(performance.now() - start < 20_000);
});

test('no page takes more than linear time', () => {
  for (const piece of [
    '<',
    '<li',
    '<!--',
    '<script>',
    '<style>',
    '< ',
    '<a ',
    '>',
    '&',
  ]) {
    const page = `${piece.repeat(Math.ceil(1_000_000 / piece.length))}€>`;
    const start = performance.now();
    htmlToText(page);
    extractJobPosting(page);
    const ms = performance.now() - start;
    assert.ok(
      ms < 20_000, // as above
      `${ms.toFixed()} ms for a million characters of ${piece}`,
    );
  }
});
