import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { SourcesSchema } from '../../src/config/schema.ts';
import { runCareerOps, TMP_PREFIX } from '../../src/run/career-ops.ts';
import { buildScanPlan, type Portals } from '../../src/run/sources-plan.ts';

const FIXTURES = join(import.meta.dirname, '../fixtures');
const ENV = { PATH: process.env.PATH, HOME: '/home/nobody', LANG: 'C.UTF-8' };

/** Runs the stand-in; `word` picks what it does. */
async function fake(
  word = '',
  o: {
    ms?: number;
    env?: Record<string, string | undefined>;
    portals?: Portals;
  } = {},
) {
  const logs: string[] = [];
  const raw: [string, string][] = [];
  const result = await runCareerOps(
    o.portals ?? { tracked_companies: [{ name: word }], job_boards: [] },
    {
      deadline: Date.now() + (o.ms ?? 30_000),
      log: (s) => logs.push(s),
      onRaw: (name, body) => raw.push([name, body]),
      dir: join(FIXTURES, 'career-ops-fake'),
      env: o.env ?? ENV,
    },
  );
  return { result, logs, raw };
}

const folders = () =>
  readdirSync(tmpdir()).filter((n) => n.startsWith(TMP_PREFIX));

async function isGone(pid: number): Promise<boolean> {
  for (let i = 0; i < 40; i++) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

test('returns the added rows and the errors of the receipt', async () => {
  const { result } = await fake();
  assert.deepEqual(
    [...result],
    [
      {
        url: 'https://boards.greenhouse.io/acme/jobs/111',
        title: 'Data Analyst',
        company: 'Acme Robotics',
        location: 'Berlin',
        posted: '2024-11-08',
        source: 'greenhouse-api',
      },
      {
        url: 'https://boards.greenhouse.io/acme/jobs/112',
        title: '-Analyst',
        company: 'Acme Robotics',
        location: 'Berlin',
        posted: '2024-11-08',
        source: 'greenhouse-api',
      },
    ],
  );
  assert.deepEqual(result.errors, [
    { company: 'Gone GmbH', error: 'HTTP 404' },
  ]);
});

test('history file, receipt and warnings go to onRaw unchanged, also after a crash or a stop', async () => {
  for (const word of ['', 'FAKE_CRASH', 'FAKE_HANG']) {
    const { raw } = await fake(word, {
      ms: word === 'FAKE_HANG' ? 3000 : 30_000,
    });
    const body = (name: string) => raw.find(([n]) => n.endsWith(name))?.[1];
    assert.match(body('scan-history.tsv') ?? '', /^url\tfirst_seen.*\nhttps:/);
    if (word === 'FAKE_CRASH')
      assert.match(
        body('stderr.txt') ?? '',
        /^⚠️ {2}workday: .*\nFatal: boom\n$/u,
      );
    if (word === '') assert.match(body('receipt.json') ?? '', /^\{.*\}\n$/);
    if (word === 'FAKE_HANG') {
      assert.equal(body('receipt.json'), 'half a receipt');
      assert.match(body('scan-history.tsv') ?? '', /half[^\n]*$/);
    }
  }
});

test('a crash is an error entry with its reason; what was written counts', async () => {
  const before = folders();
  const { result } = await fake('FAKE_CRASH');
  assert.deepEqual(
    result.map((r) => r.title),
    ['Data Analyst'],
  );
  assert.deepEqual(
    result.errors.map((e) => e.company),
    ['workday', 'career-ops'],
  );
  assert.match(result.errors[1]!.error, /exit 1.*Fatal: boom.*1 jobs kept/);
  assert.deepEqual(folders(), before);
});

test('at the deadline career-ops and its children are stopped and complete rows are kept', async () => {
  const before = folders();
  const started = Date.now();
  const { result } = await fake('FAKE_HANG', { ms: 3000 });
  assert.ok(Date.now() - started < 9000);
  assert.deepEqual(
    result.map((r) => r.url),
    ['https://jobs.example/parent', 'https://jobs.example/child'],
  );
  for (const row of result) assert.ok(await isGone(Number(row.title)), row.url);
  assert.deepEqual(result.errors, [
    { company: 'career-ops', error: 'stopped at the deadline; 2 jobs kept' },
  ]);
  assert.deepEqual(folders(), before);
  await assert.rejects(fake('', { ms: -1 }), /no time left/);
});

test('gets only its own environment and a data folder that is gone afterwards', async () => {
  const env = { ...ENV, TRELLO_TOKEN: 'made-up', CLAUDE_CODE_OAUTH_TOKEN: 'x' };
  const before = folders();
  const { result } = await fake('FAKE_ENV', { env });
  const seen = JSON.parse(result.errors[0]!.error) as Record<string, string>;
  for (const name of Object.keys(seen))
    assert.match(name, /^(PATH|HOME|LANG|CAREER_OPS_\w+)$/);
  for (const name of ['DATA_DIR', 'PORTALS', 'SCAN_HISTORY', 'PIPELINE'])
    assert.ok(seen[`CAREER_OPS_${name}`]?.includes(TMP_PREFIX), name);
  assert.deepEqual(folders(), before);
});

test('what career-ops leaves out is logged by reason, and what it never asked is an error', async () => {
  const { result, logs } = await fake('', {
    portals: {
      tracked_companies: [
        { name: 'Known' },
        { name: 'FAKE_SILENT' },
        { name: 'Paused', enabled: false },
      ],
      job_boards: [],
    },
  });
  assert.ok(
    logs.includes(
      "career-ops: found 9, handed over 1, left out: 3 same link twice, 2 career-ops' own filters, 3 lost to an error",
    ),
    logs.join('\n'),
  );
  assert.ok(logs.some((l) => l.includes('a hint about workday')));
  assert.ok(logs.some((l) => l.includes('live but empty: Empty')));
  assert.ok(!logs.some((l) => l.includes('a job')));
  assert.deepEqual(result.errors, [
    {
      company: 'workday',
      error: 'Known truncated at max_pages=1 (20 of 90 jobs)',
    },
    { company: 'eightfold', error: 'Known stopped early' },
    {
      company: 'FAKE_SILENT',
      error: 'not searched: career-ops cannot read this address',
    },
    { company: 'Zero', error: 'no jobs, and no request succeeded' },
  ]);
});

test('entries not searched that cannot be named are an error with their number', async () => {
  const { result } = await fake('', {
    portals: {
      tracked_companies: [
        { name: 'Known' },
        { name: 'Known', note: 'FAKE_TWICE' },
        { name: 'FAKE_SILENT' },
      ],
      job_boards: [],
    },
  });
  assert.ok(
    result.errors.some(
      (e) =>
        e.company === 'career-ops' &&
        e.error === '2 more entries not searched, names unknown',
    ),
    JSON.stringify(result.errors),
  );
});

test('the real career-ops hands over every job: any title, place and age, and the same title in two cities', async () => {
  const sources = SourcesSchema.parse({
    companies: [
      { name: 'Example Org', url: 'https://example-org.jobs.personio.de' },
      { name: 'No Provider', url: 'https://unknown.example/jobs' },
    ],
  });
  const logs: string[] = [];
  const result = await runCareerOps(buildScanPlan(sources).portals, {
    deadline: Date.now() + 60_000,
    log: (s) => logs.push(s),
    env: {
      ...ENV,
      NODE_OPTIONS: `--import=${join(FIXTURES, 'career-ops-net.mjs')}`,
    },
  });
  assert.deepEqual(
    result
      .filter((r) => r.company === 'Example Org')
      .map((r) => [r.title, r.location]),
    [
      ['Event Manager', 'Berlin'],
      ['Event Manager', 'Munich'],
      ['Werkstudent Sales', 'Mumbai, India'],
      ['Event Manager', 'Sydney'],
    ],
  );
  assert.deepEqual(result.errors, [
    {
      company: 'No Provider',
      error: 'not searched: career-ops cannot read this address',
    },
  ]);
  assert.ok(
    logs.includes('career-ops: found 4, handed over 4, left out: none'),
    logs.join('\n'),
  );
});
