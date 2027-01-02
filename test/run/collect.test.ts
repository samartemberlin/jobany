import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import test from 'node:test';
import { judge } from '../../src/filter/judge.ts';
import type { Job } from '../../src/pipeline/keys.ts';
import { cardText, parseCard } from '../../src/trello/card-text.ts';
import { summary } from '../record/helpers.ts';
import { config as fixture } from '../support/fake-llm.ts';
import { FILTERS, made, night, posting, scanOf } from './collect-helpers.ts';

test('known, then title and place, then the text, then duplicates among those that passed', async (t) => {
  const asked: string[] = [];
  const same = { company: 'Acme', title: 'Event Manager' };
  const out = await night(t, {
    known: ['known', 'gone'],
    jobs: [
      made('known', { title: 'Sales' }), // known comes before the filters
      made('title', { title: 'Event Sales' }),
      made('place', { ...same, location: 'Munich' }),
      made('text', same), // dropped by its text, so it hides no other
      made('first', same),
      made('second', same),
      made('other'),
    ],
    deps: {
      fetchJd: async ({ key }) => {
        asked.push(key);
        return posting(key === 'text' ? 'Needs five years.' : undefined);
      },
    },
  });
  assert.deepEqual(asked, ['text', 'first', 'second', 'other']);
  assert.deepEqual(out.keys, ['first', 'other']);
  assert.deepEqual(out.stages, {
    known: 'known',
    title: 'filtered',
    place: 'filtered',
    text: 'filtered',
    second: 'duplicate',
  });
  const row = (key: string) => out.rows.find((r) => r.key === key);
  assert.equal(row('text').rule, 'YEARS');
  assert.equal(row('text').text, 'Needs five years.');
  await out.record.finish(summary());
  const dropped = JSON.parse(out.files.read('record-ingest/dropped.json'));
  assert.deepEqual(dropped.map((g: { why: string }) => g.why).sort(), [
    'new to the job',
    'no sales',
    null,
  ]);
  assert.deepEqual(row('second').evidence, ['first']);
  assert.match(out.log(), /DUPLICATE +second .*same as first/);
  const { rules, found, known, filtered, duplicates, passed } = out.outcome;
  assert.deepEqual([known, filtered, duplicates, passed], [1, 3, 1, 2]);
  assert.equal(found.length, 7);
  assert.deepEqual(
    Object.fromEntries([...rules].map(([r, p]) => [r, Object.fromEntries(p)])),
    { SALES: { sales: 1 }, PLACE: { Munich: 1 }, YEARS: { 'five years': 1 } },
  );
});

test('without a text a job passes, says why, and LinkedIn is counted apart', async (t) => {
  const out = await night(t, {
    jobs: ['linkedin:1', 'linkedin:2', 'ba:1', 'ba:2'].map((k) => made(k)),
    deps: {
      fetchJd: async ({ key }, o) => {
        if (key === 'ba:1') throw new Error('broken');
        if (key === 'ba:2') return posting();
        o?.log?.('blocked');
        return null;
      },
    },
  });
  assert.deepEqual(
    out.passed.map((p) => [p.job.key, p.text, p.textError]),
    [
      ['linkedin:1', 'missing', 'posting text: blocked'],
      ['linkedin:2', 'missing', 'posting text: blocked'],
      ['ba:1', 'missing', 'posting text: broken'],
      ['ba:2', 'ok', undefined],
    ],
  );
  assert.deepEqual(out.outcome.withoutText, { linkedin: 2, other: 1 });
  assert.match(out.log(), /without text: 2 from LinkedIn, 1 from other/);
});

test('of two links to one job the one with a text stays', async (t) => {
  const same = { company: 'Acme' };
  const out = await night(t, {
    jobs: [made('linkedin:1', same), made('ba:1', same), made('ba:2')],
    deps: {
      fetchJd: async ({ key }) => (key === 'linkedin:1' ? null : posting()),
    },
  });
  assert.deepEqual(out.keys, ['ba:1', 'ba:2']);
  assert.deepEqual(out.rows[0].evidence, ['ba:1']);
  assert.equal(out.rows[0].error, 'posting text: no readable text on the page');
  assert.deepEqual(out.outcome.withoutText, { linkedin: 0, other: 0 });
});

test('employment, deadline and posted date of the posting count, its other fields do not', async (t) => {
  const old = { posted: '2027-01-01', deadline: '2027-02-01' };
  const out = await night(t, {
    jobs: [made('a', old), made('b', old), made('c')],
    deps: {
      fetchJd: async ({ key }) => {
        if (key === 'c') return posting('x', { employment_type: 'INTERN' });
        if (key === 'b') return posting('x');
        return posting('x', {
          employment_type: 'FULL_TIME',
          deadline: '2027-02-02',
          posted: '2027-01-02',
          title: 'Sales',
          company: 'Else',
          source: 'jsonld',
          location: 'Munich',
        });
      },
    },
  });
  const [a, b] = out.passed.map((p) => p.job) as [Job, Job];
  assert.deepEqual(a, {
    ...made('a'),
    jd: 'x',
    employment_type: 'FULL_TIME',
    deadline: '2027-02-02',
    posted: '2027-01-02',
  });
  assert.deepEqual([b.posted, b.deadline], [old.posted, old.deadline]);
  assert.equal(out.rows[0].rule, 'EMPLOYMENT');
});

test('a search that uses all its time leaves the texts their own', async (t) => {
  const start = Date.now();
  const deadlines = { search: start + 100, texts: start + 20_000 };
  const given: number[] = [];
  const out = await night(t, {
    deadlines,
    deps: {
      scan: async (plan, deps) => {
        given.push(deps.deadline);
        await new Promise((r) => setTimeout(r, 150));
        return scanOf([made('linkedin:1')], {
          unreached: plan.linkedin
            .slice(0, 1)
            .map((s) => ({ ...s, why: 'blocked', tries: 9 })),
        })(plan, deps);
      },
      fetchJd: async (_, o) => {
        given.push(o!.deadline!);
        return posting();
      },
    },
  });
  assert.deepEqual(given, [deadlines.search, deadlines.texts]);
  assert.equal(out.passed[0]?.text, 'ok');
  const { location, queries } = fixture.sources.linkedin[0]!;
  const [missed] = out.outcome.unreached;
  assert.partialDeepStrictEqual(missed, {
    location,
    query: queries[0],
    why: 'blocked',
    tries: 9,
  });
});

test('searches not reached last time go first, and what failed is handed on', async (t) => {
  const sources = {
    ...fixture.sources,
    linkedin: [
      { location: 'Berlin', queries: ['a', 'b'] },
      { location: 'Berlin', queries: ['a', 'b'], remote: true },
    ],
  };
  const errors = [{ company: 'Feed', error: 'HTTP 500' }];
  const out = await night(t, {
    config: { sources, filters: FILTERS },
    first: [{ location: 'Berlin', query: 'b', remote: true }],
    deps: {
      scan: async (plan, deps) => {
        assert.deepEqual(
          plan.linkedin.map((s) => s.query + (s.remote ? ' remote' : '')),
          ['b remote', 'a', 'b', 'a remote'],
        );
        return scanOf([], { errors, repeats: 4 })(plan, deps);
      },
    },
  });
  assert.deepEqual(out.outcome.sourceErrors, errors);
  assert.equal(out.outcome.repeats, 4);
  assert.deepEqual(out.outcome.found, []);
});

test('filter, record and card see one text, and a job read back from its card gets the same verdict', async (t) => {
  const towns = Array.from({ length: 200 }, (_, i) => `Town ${i}`).join('; ');
  const jobs = [
    made('a', {
      title: 'Event\u200bManager\n(m/w/d)',
      company: 'A\u00adcme — X',
    }),
    made('b', { title: 'E\u00advent  Sa\u00adles' }),
    made('c', { location: 'Hamburg;\u00a0Ber\u00adlin' }),
    made('d', { location: `${towns}; Berlin` }),
    made('e', { location: `Munich; ${towns}` }),
    made('f', { location: '—', employment_type: ' **FULL_TIME** ' }),
    made('g'),
  ];
  const out = await night(t, {
    jobs: jobs.map((j) => ({ ...j })),
    deps: {
      fetchJd: async ({ key }) =>
        posting(key === 'g' ? '\nfive ye\u00adars\n' : ' Plan.\n'),
    },
  });
  assert.deepEqual(out.keys, ['a', 'c', 'd', 'f']);
  assert.deepEqual(
    out.rows.map((r) => [r.key, r.rule, r.title]),
    [
      ['b', 'SALES', 'Event Sales'],
      ['e', 'PLACE', 'Event Manager'],
      ['g', 'YEARS', 'Event Manager'],
    ],
  );
  for (const { job, verdict } of out.passed) {
    const card = parseCard(
      cardText(job, {
        driveUrl: null,
        profile: verdict.profile,
        foundBy: '',
        passed: verdict.passed,
      }).text,
    )!;
    assert.deepEqual(judge(card, FILTERS), verdict, job.key);
    if (job.key === 'd') assert.match(card.location!, /^Berlin; Town 0;/);
    else assert.deepEqual({ ...card, source: job.source }, job);
  }
  assert.deepEqual(
    out.passed.map((p) => p.place),
    ['Berlin', 'Berlin', 'Berlin', null],
  );
});

test('German titles of jobs that passed get an English one', async (t) => {
  const out = await night(t, {
    jobs: [
      made('a', { title: 'Projektleitung' }),
      made('b'),
      made('c', { title: 'Projektleitung Sales' }),
      made('d', { title: 'Projektassistenz' }),
    ],
    deps: {
      fetchJd: async ({ key }) =>
        posting(key === 'd' ? 'five years' : undefined),
    },
    answer: () => '{"1": "Project Lead"}',
  });
  assert.deepEqual(
    out.passed.map((p) => [p.job.title, p.titleEn]),
    [
      ['Projektleitung', 'Project Lead'],
      ['Event Manager', undefined],
    ],
  );
  assert.equal(out.claude.calls.length, 1);
  assert.doesNotMatch(out.claude.calls[0]!.input, /Sales|assistenz/);
  assert.match(out.files.read('raw-ingest/1-titles-1'), /Project Lead/);
});

test('3,000 jobs: one row for each that did not pass, and the counts add up', async (t) => {
  const jobs = Array.from({ length: 3000 }, (_, i) =>
    made(`${i % 2 ? 'linkedin' : 'ba'}:${i}`, {
      title: i % 5 ? 'Event Manager' : 'Event Sales',
      company: `Company ${i % 7 ? i : 'Same'}`,
      location: i % 11 ? 'Berlin' : 'Munich',
    }),
  );
  const out = await night(t, {
    jobs,
    known: jobs.filter((_, i) => i % 13 === 0).map((j) => j.key),
    deps: {
      fetchJd: async ({ key }) =>
        key.endsWith('3')
          ? null
          : posting(key.endsWith('1') ? 'five years' : 'x'),
    },
  });
  const { found, known, filtered, duplicates, passed, rules } = out.outcome;
  assert.equal(found.length, 3000);
  assert.ok(Math.min(known, filtered, duplicates, passed) > 50);
  assert.equal(known + filtered + duplicates + passed, 3000);
  const recorded = [...out.rows.map((r) => r.key), ...out.keys];
  assert.equal(recorded.length, 3000);
  assert.deepEqual(new Set(recorded), new Set(found));
  const byRule = [...rules.values()].flatMap((p) => [...p.values()]);
  assert.equal(
    byRule.reduce((a, b) => a + b),
    filtered,
  );
  for (const key of out.keys)
    out.record.job({ ...out.rows[0], key, stage: 'card', evidence: [] });
  await out.finish();
  const saved = JSON.parse(out.files.read('record-ingest/summary.json'));
  assert.deepEqual(saved.problems, []);
});

test('the texts of 3,000 jobs: none kept but those that passed, and no page behind them', () => {
  const script = join(import.meta.dirname, 'collect-memory.ts');
  const args = ['--expose-gc', '--max-old-space-size=400', script];
  const { n, withTexts, without } = JSON.parse(
    execFileSync(process.execPath, args, { encoding: 'utf8' }),
  );
  assert.equal(n, 300);
  assert.ok(withTexts < 60, `${withTexts} MB before the last text`);
  assert.ok(without < 40, `${without} MB without them`);
});

test('a place only the posting names is taken, and filtered', async (t) => {
  const out = await night(t, {
    jobs: [made('a', { location: '' }), made('b', { location: undefined })],
    deps: {
      fetchJd: async ({ key }) =>
        posting('x', { location: key === 'a' ? 'Munich' : 'Berlin' }),
    },
  });
  assert.equal(out.rows[0].rule, 'PLACE');
  assert.equal(out.passed[0]?.job.location, 'Berlin');
});
