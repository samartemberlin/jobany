import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { type Sources, SourcesSchema } from '../../src/config/schema.ts';
import { parseYaml } from '../../src/config/yaml-lines.ts';
import { buildScanPlan } from '../../src/run/sources-plan.ts';

const sources = (o: object = {}): Sources => SourcesSchema.parse(o);
const ACME = { name: 'Acme', url: 'https://acme.jobs.personio.de' };
const BA = { place: 'Berlin', radius_km: 25, days: 14, keywords: ['Event'] };

test("career-ops' file has boards and companies only, so no filter of its own", () => {
  const file = new URL('../../config/defaults/sources.yml', import.meta.url);
  const defaults = SourcesSchema.parse(
    parseYaml(readFileSync(file, 'utf8')).data,
  );
  const { portals, rss, pages } = buildScanPlan(defaults);
  assert.deepEqual(Object.keys(portals), ['tracked_companies', 'job_boards']);
  assert.equal(portals.tracked_companies.length, defaults.companies.length);
  assert.deepEqual(
    portals.job_boards.map((b) => b.provider),
    Object.keys(defaults.boards),
  );
  assert.deepEqual(rss, defaults.rss);
  assert.deepEqual(pages, defaults.pages);
});

test('boards: true is on, false is left out, a map passes its fields on', () => {
  const plan = buildScanPlan(
    sources({
      boards: { remotive: true, himalayas: false, arbeitnow: { max_pages: 3 } },
    }),
  );
  assert.deepEqual(plan.portals.job_boards, [
    { name: 'remotive', provider: 'remotive', aggregator: true },
    {
      name: 'arbeitnow',
      provider: 'arbeitnow',
      aggregator: true,
      max_pages: 3,
    },
  ]);
  assert.deepEqual(plan.off, ['himalayas']);
});

test('companies: url becomes careers_url, every other field passes unchanged', () => {
  const plan = buildScanPlan(
    sources({
      companies: [{ ...ACME, why: 'climate', api: 'x', nested: { a: [1] } }],
    }),
  );
  assert.deepEqual(plan.portals.tracked_companies, [
    {
      name: 'Acme',
      careers_url: ACME.url,
      aggregator: true,
      why: 'climate',
      api: 'x',
      nested: { a: [1] },
    },
  ]);
});

test('arbeitsagentur: jobs, then apprenticeships with their own words, and nothing for career-ops', () => {
  const plan = buildScanPlan(
    sources({ arbeitsagentur: { ...BA, ausbildung: ['Buchhändler'] } }),
  );
  assert.deepEqual(plan.portals.job_boards, []);
  assert.deepEqual(plan.arbeitsagentur, [
    { ...BA, offer: 'jobs' },
    { ...BA, offer: 'apprenticeships', keywords: ['Buchhändler'] },
  ]);
});

test('arbeitsagentur without search words asks nothing', () => {
  const plan = buildScanPlan(
    sources({ arbeitsagentur: { ...BA, keywords: [], ausbildung: [] } }),
  );
  assert.deepEqual(plan.portals.job_boards, []);
  assert.deepEqual(plan.arbeitsagentur, []);
  assert.deepEqual(plan.linkedin, []);
});

test('off entries are never searched, whatever list they are still in', () => {
  const page = { name: 'P', url: 'https://p.example', type: 'listing-jsonld' };
  const plan = buildScanPlan(
    sources({
      companies: [ACME, { ...ACME, name: 'Kept' }],
      boards: { remotive: true },
      rss: [{ name: 'R', url: 'https://r.example' }],
      pages: [page],
      arbeitsagentur: { ...BA, ausbildung: ['Koch'] },
      linkedin: [{ location: 'Berlin', queries: ['a'] }],
      off: [
        ' ACME ',
        'Remotive',
        'r',
        'p',
        'Arbeitsagentur',
        'LinkedIn',
        'Gone',
      ].map((name) => ({ name, why: 'x' })),
    }),
  );
  assert.deepEqual(
    plan.portals.tracked_companies.map((c) => c.name),
    ['Kept'],
  );
  assert.deepEqual(plan.portals.job_boards, []);
  assert.deepEqual([plan.rss, plan.pages, plan.linkedin], [[], [], []]);
  assert.deepEqual(plan.arbeitsagentur, []);
  assert.ok(plan.off.includes('Gone'));
});

test('linkedin: searches not reached last time come first in their order, the rest keep theirs', () => {
  const given = sources({
    linkedin: [
      { location: 'Berlin', queries: ['a', 'b', 'A'] },
      { location: 'Germany', remote: true, queries: ['a', 'c'] },
    ],
  });
  const a = { location: 'Berlin', query: 'a' };
  const b = { location: 'Berlin', query: 'b' };
  const remoteA = { location: 'Germany', query: 'a', remote: true };
  const remoteC = { location: 'Germany', query: 'c', remote: true };
  assert.deepEqual(buildScanPlan(given).linkedin, [a, b, remoteA, remoteC]);
  assert.deepEqual(
    buildScanPlan(given, [
      remoteC,
      { location: 'Germany', query: 'a' }, // not the remote search
      { location: 'Berlin', query: 'gone' },
      { ...b, remote: false },
    ]).linkedin,
    [remoteC, b, a, remoteA],
  );
});
