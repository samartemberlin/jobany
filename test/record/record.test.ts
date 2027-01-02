import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  filtered,
  job,
  move,
  ODD_SECRET,
  SECRET,
  score,
  setup,
  summary,
} from './helpers.ts';

const files = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name));

test('makes the folders and files of the spec', async (t) => {
  const { dir, configDir, open } = setup(t);
  mkdirSync(join(configDir, 'prompts'));
  writeFileSync(join(configDir, 'filters.yml'), 'want: []\n');
  writeFileSync(join(configDir, 'prompts/about.md'), 'About.\n');
  const record = open();
  record.job(job());
  record.score(score());
  record.move(move());
  record.raw('1-feed', '<rss/>');
  await record.finish(summary({ found: ['ashby:77'] }));
  assert.deepEqual(
    files(dir)
      .map((f) => f.slice(dir.length + 1))
      .sort(),
    [
      'raw-ingest/1-feed',
      'record-ingest/config/filters.yml',
      'record-ingest/config/prompts/about.md',
      'record-ingest/dropped.json',
      'record-ingest/jobs.jsonl',
      'record-ingest/log.txt',
      'record-ingest/moves.json',
      'record-ingest/scores.jsonl',
      'record-ingest/summary.json',
    ],
  );
});

test('rows can be read at once, with every field', (t) => {
  const { open, rows, read } = setup(t);
  const record = open();
  assert.deepEqual(rows('record-ingest/jobs.jsonl'), []);
  record.job(job());
  assert.deepEqual(rows('record-ingest/jobs.jsonl'), [job()]);
  const second = filtered('b:2', 'SALES', 'sales', { text: 'a\nb' });
  record.job(second);
  assert.deepEqual(rows('record-ingest/jobs.jsonl'), [job(), second]);
  record.score(score());
  assert.deepEqual(rows('record-ingest/scores.jsonl'), [score()]);
  record.move(move({ state: 'planned' }));
  assert.deepEqual(rows('record-ingest/moves.json'), [
    move({ state: 'planned' }),
  ]);
  record.raw('page', 'body');
  assert.equal(read('raw-ingest/page'), 'body');
  assert.match(read('record-ingest/log.txt'), /FILTERED {3}b:2/);
});

test('the log on the screen and log.txt are the same', async (t) => {
  const { open, read, printed } = setup(t);
  const record = open();
  record.start({
    workflow: 'nightly',
    inputs: { search: 'all' },
    config_commit: 'c0c0',
    code_commit: 'd1d1',
    cards: 12,
  });
  record.job(job());
  await record.finish(summary({ found: ['ashby:77'] }));
  assert.equal(read('record-ingest/log.txt'), `${printed.join('\n')}\n`);
  assert.ok(
    printed.includes(
      '03:12:04 start: nightly · inputs: search all · config c0c0 · code d1d1 · 12 cards on the board',
    ),
  );
});

test('dropped.json is grouped by rule, field and phrase, most jobs first', async (t) => {
  const { open, read } = setup(t);
  const record = open();
  const text = { field: 'text', phrase: 'sales', matched: 'Sales' } as const;
  const vain = { field: 'title', phrase: '', matched: 'Gardener' } as const;
  record.job(filtered('a', 'SALES', 'sales'), 'no sales');
  record.job(filtered('b', 'SALES', 'sales', { evidence: text }), 'no sales');
  record.job(filtered('c', 'SALES', 'vertrieb'), 'no sales');
  record.job(filtered('d', 'SALES', 'vertrieb'), 'no sales');
  for (const key of ['e', 'f', 'g'])
    record.job(filtered(key, 'NO_WANTED_WORD', '', { evidence: vain }));
  record.job(job({ key: 'h' }));
  await record.finish(summary({ found: [...'abcdefgh'] }));
  const groups = JSON.parse(read('record-ingest/dropped.json'));
  assert.deepEqual(
    groups.map(({ jobs, ...g }: { jobs: { key: string }[] }) => ({
      ...g,
      keys: jobs.map((j) => j.key).join(''),
    })),
    [
      {
        rule: 'NO_WANTED_WORD',
        field: 'title',
        matched: '',
        why: 'no `want` group matched the title',
        count: 3,
        keys: 'efg',
      },
      ...[
        { field: 'title', matched: 'vertrieb', count: 2, keys: 'cd' },
        { field: 'title', matched: 'sales', count: 1, keys: 'a' },
        { field: 'text', matched: 'sales', count: 1, keys: 'b' },
      ].map((g) => ({ rule: 'SALES', why: 'no sales', ...g })),
    ],
  );
  assert.deepEqual(groups[2].jobs[0], {
    key: 'a',
    title: 'Event Assistant',
    company: 'Example',
    location: 'Berlin',
    source: 'ashby',
    url: 'https://jobs.example.com/77',
  });
});

test('summary.json has the counts, the commits and the missed searches', async (t) => {
  const { open, read, printed } = setup(t);
  const record = open();
  const start = {
    workflow: 'nightly',
    inputs: {},
    config_commit: 'c0c0',
    code_commit: 'd1d1',
    cards: 0,
  };
  record.start(start);
  record.job(job({ key: 'a', source: 'linkedin', query: 'event' }));
  record.job(job({ key: 'b', source: 'linkedin', query: 'event', text: null }));
  record.job(filtered('c', 'SALES', 'sales', { query: '__proto__' }));
  record.score(score({ key: 'a' }));
  record.score(score({ key: 'b', total: null, error: 'limit' }));
  const given = summary({
    found: ['a', 'b', 'c'],
    seconds: { search: 38 },
    retries: { linkedin: 4 },
    blocks: { linkedin: 1 },
    missed: [
      {
        source: 'linkedin',
        query: 'Event Coordinator',
        place: 'Berlin',
        why: 'blocked',
        tries: 9,
        times: 1,
      },
      {
        source: 'linkedin',
        query: 'NGO',
        place: 'Germany',
        remote: true,
        why: 'no time',
        tries: 0,
        times: 3,
      },
    ],
    todo: ['Start ingest again'],
  });
  const { page } = await record.finish(given);
  const saved = JSON.parse(read('record-ingest/summary.json'));
  assert.deepEqual(Object.entries(saved.queries), [
    ['event', { card: 2 }],
    ['__proto__', { filtered: 1 }],
  ]);
  const { queries: _, ...rest } = saved;
  assert.deepEqual(rest, {
    part: 'ingest',
    started: '2027-01-02T03:12:04.000Z',
    finished: '2027-01-02T03:12:04.000Z',
    start,
    stages: {
      known: 0,
      duplicate: 0,
      filtered: 1,
      card: 2,
      card_failed: 0,
      over_limit: 0,
    },
    sources: { linkedin: { card: 2 }, ashby: { filtered: 1 } },
    rules: { SALES: 1 },
    without_text: { linkedin: 1 },
    scores: { '5': 1, unscored: 1 },
    score_errors: 1,
    problems: [],
    ...given,
    found: 3,
  });
  const log = printed.map((l) => l.slice(9));
  for (const line of [
    'MISSED     linkedin      "Event Coordinator" · Berlin · blocked after 9 tries',
    'MISSED     linkedin      "NGO" · Germany, remote · no time · missed 3 times in a row',
    'card                   2',
    'sum                    3',
    'found                  3',
    'cards without text     1',
    'score 5                1',
    'unscored               1',
    'with an error          1',
    'to do: Start ingest again',
    'retries: linkedin 4 · blocks: linkedin 1',
  ])
    assert.ok(log.includes(line), `${line}\n${log.join('\n')}`);
  assert.ok(!log.some((l) => l.startsWith('ERROR      ingest')));
  assert.match(page, /\| card \| 2 \|/);
  assert.match(page, /To do: Start ingest again/);
});

test('a job without a row, with two, or never found is an error with its key', async (t) => {
  const { open, rows, printed } = setup(t);
  const record = open();
  record.job(job({ key: 'twice' }));
  record.job(filtered('twice', 'SALES', 'sales'), 'no sales');
  record.job(job({ key: 'stranger' }));
  record.score(score({ key: 's' }));
  record.score(score({ key: 's' }));
  const { page } = await record.finish(
    summary({ found: ['twice', 'nowhere'] }),
  );
  assert.equal(rows('record-ingest/jobs.jsonl').length, 3);
  assert.deepEqual(
    printed.filter((l) => l.includes('ERROR')).map((l) => l.slice(9)),
    [
      'ERROR      s             score recorded twice',
      'ERROR      nowhere       job without a record',
      'ERROR      twice         job recorded 2 times: card, filtered',
      'ERROR      stranger      job recorded but not among those found',
      "ERROR      ingest        the counts don't add up: 2 jobs found, 3 recorded, difference 1; 1 without a record, 1 recorded more than once, 1 not among those found",
      'ERROR      ingest        scores recorded more than once: 1',
    ],
  );
  assert.match(page, /add up/);
});

test('finish after a crash still writes everything', async (t) => {
  const { open, read, printed } = setup(t);
  const record = open();
  record.job(filtered('a', 'SALES', 'sales'));
  await record.finish(summary({ found: ['a', 'b'], error: 'boom\nline two' }));
  assert.equal(JSON.parse(read('record-ingest/dropped.json')).length, 1);
  const saved = JSON.parse(read('record-ingest/summary.json'));
  assert.equal(saved.error, 'boom\nline two');
  assert.ok(printed.some((l) => l.endsWith('stopped early: boom line two')));
});

test('a secret reaches no file, no file name, not the screen and not the page', async (t) => {
  const { dir, configDir, open, printed, rows } = setup(t);
  const forms = [SECRET, ODD_SECRET].flatMap((s) => [
    s,
    JSON.stringify(s).slice(1, -1),
    encodeURIComponent(s),
    Buffer.from(s).toString('base64'),
    Buffer.from(`user:${s}`).toString('base64').slice(7),
    s.replace(/[^\w.-]/g, '_'),
  ]);
  const all = forms.join(' | ');
  writeFileSync(join(configDir, 'settings.yml'), `board: ${all}\n`);
  const texts = <T extends object>(row: T): T =>
    Object.fromEntries(
      Object.entries(row).map(([k, v]) => [
        k,
        v === null || (typeof v === 'string' && k !== 'stage' && k !== 'state')
          ? all
          : v,
      ]),
    ) as T;
  const record = open();
  record.start({
    workflow: all,
    inputs: { [all]: all },
    config_commit: all,
    code_commit: all,
    cards: 1,
  });
  const evidence = { field: 'title', phrase: all, matched: all } as const;
  record.job(texts(job()));
  record.job({ ...texts(filtered('a', 'A', 'a')), key: 'a', evidence }, all);
  record.score(texts({ ...score(), total: 5 }));
  record.move(texts(move()));
  record.raw(all.slice(0, 100), all);
  for (const form of forms) record.raw(`${form.slice(0, 100)}`, form);
  record.log.line(all);
  record.log.decision('RETRY', all, all, all);
  const { page } = await record.finish(
    summary({
      found: [all, 'a', 'b'],
      seconds: { [all]: 1 },
      missed: [
        {
          source: all,
          query: all,
          place: all,
          why: 'blocked',
          tries: 1,
          times: 1,
        },
      ],
      todo: [all],
      error: all,
    }),
  );
  const saved = files(dir);
  const places = [
    ...saved.map((f) => [f, readFileSync(f, 'utf8')]),
    ['names', saved.join('\n')],
    ['screen', printed.join('\n')],
    ['page', page],
    ['page, signs', page.replaceAll('\\', '')],
  ];
  for (const [place, text] of places)
    for (const form of forms)
      assert.ok(!text!.includes(form), `${place} has ${form}`);
  assert.equal(rows('record-ingest/jobs.jsonl').length, 2);
});

test('a secret after a line break leaves valid JSON', (t) => {
  const { open, rows } = setup(t);
  const secret = ['nnnn', 'fake', 'key'].join('');
  const record = open('ingest', [secret]);
  record.job(job({ text: `a\n${secret} \\${secret}` }));
  assert.equal(rows('record-ingest/jobs.jsonl')[0].text, 'a\n*** \\***');
  record.job(job({ text: `a\n${secret.slice(1)}` }));
  assert.equal(
    rows('record-ingest/jobs.jsonl')[1].text,
    `a\n${secret.slice(1)}`,
  );
});

test('raw names stay in the folder and never overwrite each other', (t) => {
  const { dir, open } = setup(t);
  const record = open();
  const names = [
    '../../escape',
    '/etc/x',
    '..',
    '',
    '.hidden',
    'a\\b',
    'same',
    'same',
    'SAME',
    'same-2',
    'a/b',
    `${'long'.repeat(40)}1`,
    `${'long'.repeat(40)}2`,
    'nul\0',
  ];
  names.forEach((name, i) => {
    record.raw(name, String(i));
  });
  const saved = readdirSync(join(dir, 'raw-ingest'));
  assert.equal(new Set(saved.map((n) => n.toLowerCase())).size, names.length);
  for (const name of saved) assert.match(name, /^[\w-][\w.-]{0,130}$/);
  assert.deepEqual(
    saved
      .map((n) => Number(readFileSync(join(dir, 'raw-ingest', n), 'utf8')))
      .sort((a, b) => a - b),
    names.map((_, i) => i),
  );
  assert.deepEqual(readdirSync(dir).sort(), ['raw-ingest', 'record-ingest']);
});

test('a record is never overwritten, and a part is no path', (t) => {
  const { open } = setup(t);
  open();
  assert.throws(() => open(), /EEXIST/);
  open('ingest-2');
  for (const part of ['../x', '', 'a/b']) assert.throws(() => open(part));
});

test('config: hidden files and links stay out and are named, a missing folder is an error line', (t) => {
  const { dir, configDir, open, printed } = setup(t);
  writeFileSync(join(configDir, '.hidden'), 'x');
  symlinkSync('/etc/hostname', join(configDir, 'link.yml'));
  writeFileSync(join(configDir, 'points.yml'), '[]');
  open();
  assert.deepEqual(readdirSync(join(dir, 'record-ingest/config')), [
    'points.yml',
  ]);
  for (const name of ['.hidden', 'link.yml'])
    assert.ok(
      printed.some((l) => l.endsWith(`${name} is not in the record`)),
      name,
    );

  const other = setup(t);
  rmdirSync(other.configDir);
  other.open();
  assert.match(other.printed[1]!, /ERROR {6}config {8}not saved: ENOENT/);
});

test('the size is that of all files, and too much is a warning', async (t) => {
  const { dir, open, printed } = setup(t);
  const record = open();
  const big = 'ü'.repeat(1_000_000);
  for (let i = 0; i < 15; i++) record.raw('page', big);
  const { bytes } = await record.finish(summary());
  const real = files(dir).reduce((n, f) => n + statSync(f).size, 0);
  const lastLines = printed.slice(-2).join('\n').length + 1;
  assert.ok(Math.abs(real - bytes - lastLines) < 10);
  assert.ok(bytes > 30_000_000);
  assert.ok(printed.some((l) => /size: record 0\.0 MB, raw 30\.0 MB/.test(l)));
  assert.ok(printed.some((l) => l.includes('WARNING: 90 days')));
});

test('one job twice and one never is a problem, although the totals are equal', async (t) => {
  const { open, read, printed } = setup(t);
  const record = open();
  record.job(job({ key: 'a' }));
  record.job(job({ key: 'a' }));
  const { page } = await record.finish(summary({ found: ['a', 'b'] }));
  const { problems } = JSON.parse(read('record-ingest/summary.json'));
  const text =
    "the counts don't add up: 2 jobs found, 2 recorded, difference 0; 1 without a record, 1 recorded more than once, 0 not among those found";
  assert.deepEqual(problems, [text]);
  assert.ok(printed.some((l) => l.endsWith(text)));
  assert.match(page, /1 without a record/);
});

/** A folder in place of a file makes every write fail, for root too. */
function block(path: string) {
  rmSync(path, { force: true });
  mkdirSync(path);
}

test('a write that fails is said once, and the run goes on', async (t) => {
  const { dir, open, read, printed } = setup(t);
  const record = open();
  const jobs = join(dir, 'record-ingest/jobs.jsonl');
  block(jobs);
  record.job(job({ key: 'a' }));
  record.job(job({ key: 'b' }));
  rmSync(join(dir, 'raw-ingest'), { recursive: true });
  record.raw('x', 'x');
  record.raw('y', 'y');
  const failures = printed.filter((l) => l.includes('not saved'));
  assert.equal(failures.length, 2);
  assert.match(failures[0]!, /ERROR {6}jobs\.jsonl {4}not saved: EISDIR/);
  assert.match(failures[1]!, /ERROR {6}raw-ingest {4}not saved: ENOENT/);
  const { page } = await record.finish(summary({ found: ['a', 'b'] }));
  const saved = JSON.parse(read('record-ingest/summary.json'));
  assert.equal(saved.stages.card, 2);
  assert.equal(saved.problems.length, 1);
  assert.match(
    saved.problems[0],
    /^the record is incomplete: jobs\.jsonl \(EISDIR.*failed 2×\), raw-ingest \(ENOENT.*failed 2×\)$/,
  );
  assert.match(page, /the record is incomplete/);
});

test('a row after a half-written one starts on its own line', (t) => {
  const { dir, open, read } = setup(t);
  const record = open();
  const jobs = join(dir, 'record-ingest/jobs.jsonl');
  block(jobs);
  record.job(job({ key: 'a' }));
  rmdirSync(jobs);
  writeFileSync(jobs, '{"key":"a');
  record.job(job({ key: 'b' }));
  record.job(job({ key: 'c' }));
  const [half, b, c, end] = read('record-ingest/jobs.jsonl').split('\n');
  assert.equal(half, '{"key":"a');
  assert.equal(JSON.parse(b!).key, 'b');
  assert.equal(JSON.parse(c!).key, 'c');
  assert.equal(end, '');
});

test('without a log file the lines are still on the screen', async (t) => {
  const { dir, open, read, printed } = setup(t);
  const record = open();
  block(join(dir, 'record-ingest/log.txt'));
  record.job(job());
  assert.match(printed.at(-2)!, /CARD/);
  assert.match(printed.at(-1)!, /ERROR {6}log\.txt {7}not saved/);
  const { page } = await record.finish(summary({ found: ['ashby:77'] }));
  assert.equal(printed.filter((l) => l.includes('not saved')).length, 1);
  assert.match(page, /incomplete\\: log\\\.txt/);
  assert.match(read('record-ingest/summary.json'), /incomplete: log\.txt/);
});

test('each file of finish is tried, and the page always comes', async (t) => {
  for (const [broken, other] of [
    ['dropped.json', 'summary.json'],
    ['summary.json', 'dropped.json'],
  ]) {
    const { dir, open, read } = setup(t);
    const record = open();
    block(join(dir, 'record-ingest', broken!));
    const { page } = await record.finish(summary());
    JSON.parse(read(`record-ingest/${other}`));
    assert.ok(page.replaceAll('\\', '').includes(`incomplete: ${broken}`));
  }
  const { dir, open } = setup(t);
  const record = open();
  rmSync(dir, { recursive: true });
  const { bytes, page } = await record.finish(summary());
  assert.equal(bytes, 0);
  assert.match(page, /incomplete/);
  assert.ok(!existsSync(dir));
});

test('score has a table of scores, and one of jobs only if there are some', async (t) => {
  const { open, printed } = setup(t);
  const record = open('score');
  record.score(score({ key: 'a', total: 10 }));
  record.score(score({ key: 'b', total: 2, error: 'label failed' }));
  record.score(score({ key: 'c', total: null, error: 'no JSON' }));
  const { page } = await record.finish(summary());
  assert.ok(
    page.includes(
      [
        '| Cards by score | |',
        '|---|---:|',
        '| score 10 | 1 |',
        '| score 2 | 1 |',
        '| unscored | 1 |',
        '| sum | 3 |',
        '| with an error | 2 |',
      ].join('\n'),
    ),
    page,
  );
  assert.doesNotMatch(page, /\| Jobs/);
  assert.ok(!printed.some((l) => l.includes('known')));

  const both = open('both');
  both.score(score());
  const second = await both.finish(summary({ found: ['lost'] }));
  assert.match(second.page, /\| Jobs/);

  const { page: none } = await open('ingest').finish(summary());
  assert.match(none, /\| known \| 0 \|/);
  assert.match(none, /\| found \| 0 \|/);
  assert.doesNotMatch(none, /Cards by score/);
});

test('config: a name with a secret is cleaned, and one bad file leaves the others', async (t) => {
  const { dir, configDir, open, printed } = setup(t);
  mkdirSync(join(configDir, 'prompts'));
  // Both get the same name, so the second can't be saved.
  for (const name of [`${SECRET}.md`, '***.md', 'about.md', 'scoring.md'])
    writeFileSync(join(configDir, 'prompts', name), 'x');
  const record = open();
  assert.deepEqual(
    readdirSync(join(dir, 'record-ingest/config/prompts')).sort(),
    ['***.md', 'about.md', 'scoring.md'],
  );
  const errors = printed.filter((l) => l.includes('ERROR'));
  assert.equal(errors.length, 1);
  assert.match(errors[0]!, /config\/prompts\/\*\*\*\.md {2}not saved: EEXIST/);
  const { page } = await record.finish(summary());
  assert.match(page, /incomplete/);
});

test('a rule of filters.yml without its why is an error, a built-in one is not', (t) => {
  const { open, printed } = setup(t);
  const record = open();
  record.job(filtered('a', 'SALES', 'sales'), 'no sales');
  for (const rule of ['PLACE', 'EMPLOYMENT', 'NO_WANTED_WORD'])
    record.job(filtered('b', rule, 'x'));
  assert.ok(!printed.some((l) => l.includes('ERROR')));
  record.job(filtered('c', 'SALES', 'sales'));
  assert.match(printed.at(-1)!, /ERROR {6}c {13}no "why" for the rule SALES$/);
});

test('3,000 jobs with 20,000 characters each stay under 300 MB', () => {
  const script = join(import.meta.dirname, 'memory.ts');
  const out = execFileSync(process.execPath, ['--expose-gc', script], {
    encoding: 'utf8',
  });
  const { peakMB, keptMB, lines } = JSON.parse(out);
  assert.equal(lines, 3000);
  assert.ok(peakMB < 300, `peak ${peakMB} MB`);
  assert.ok(keptMB < 20, `kept ${keptMB} MB`);
});
