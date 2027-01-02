import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { ConfigError, loadConfig } from '../../src/config/load.ts';
import type { Config } from '../../src/config/schema.ts';

const FIXTURE = new URL('../fixtures/config', import.meta.url).pathname;

let root: string;
before(() => {
  root = mkdtempSync(join(tmpdir(), 'jobany-'));
});
after(() => rmSync(root, { recursive: true }));

/** Loads the fixture with one file replaced, or deleted if `text` is null. */
function loadWith(file: string, text: string | null): Config {
  const dir = mkdtempSync(join(root, 'c-'));
  cpSync(FIXTURE, dir, { recursive: true });
  if (text === null) rmSync(join(dir, file));
  else writeFileSync(join(dir, file), text);
  return loadConfig(dir);
}

/** Expects exactly these problems: line (null for none) and text, in this order. */
function refuses(
  file: string,
  text: string | null,
  ...problems: [line: number | null, text: string][]
): void {
  assert.throws(
    () => loadWith(file, text),
    (e) => {
      assert.ok(e instanceof ConfigError, String(e));
      const expected = problems.map(
        ([line, t]) => `${file}${line === null ? '' : `:${line}`}: ${t}`,
      );
      assert.equal(e.message, expected.join('\n'));
      assert.equal(e.file, file);
      assert.equal(e.line, problems[0][0]);
      return true;
    },
  );
}

type Case = [name: string, text: string | null, ...[number | null, string][]];
function refusesAll(file: string, cases: Case[]): void {
  describe(`${file} is refused`, () => {
    for (const [name, text, ...problems] of cases)
      it(name, () => refuses(file, text, ...problems));
  });
}

const UNREADABLE =
  "this line can't be read. Check brackets, quotes and indentation here and in the line above.";
const TWICE = 'this key is there twice. Keep one of them.';
const TAB = 'this line is indented with a tab. Use spaces.';
const SCORE = 'must be a whole number from 0 to 10.';
const GROUP = 'must be a group of "key: value" lines.';

describe('a complete config', () => {
  const config = loadConfig(FIXTURE);

  it('loads the settings', () => {
    assert.deepEqual(config.settings, {
      workspace_id: '',
      board_id: '',
      drive_root_id: '',
      timezone: 'Europe/Berlin',
      min_score: 3,
      scorer: { provider: 'claude', model: 'haiku' },
      run_minutes: 240,
      archive_after_days: 30,
    });
  });

  it('gives the same settings if every key is left out', () => {
    for (const text of ['{}', 'scorer: {}', 'scorer: { provider: claude }'])
      assert.deepEqual(
        loadWith('settings.yml', text).settings,
        config.settings,
      );
  });

  it('loads sources, filters and points', () => {
    assert.deepEqual(config.sources.linkedin[1], {
      location: 'Germany',
      remote: true,
      queries: ['Community Manager'],
    });
    assert.equal(config.sources.arbeitsagentur?.place, 'Berlin');
    assert.equal(config.sources.boards.arbeitnow, true);
    assert.deepEqual(config.filters.places.drop, ['United States', 'UK only']);
    assert.equal(config.filters.want[1].title[3], 're:\\bbooks?\\b');
    assert.deepEqual(config.filters.drop[1], {
      id: 'TECHNICAL',
      title: ['engineer', 're:entwickler', 'developer'],
      unless: ['assistant', 'assistenz'],
      why: 'every technical job rated got 1 or 2 of 5',
    });
    assert.deepEqual(config.points[0], {
      id: 'german_fluent',
      label: 'fluent German needed',
      group: 'german',
      points: -4,
      max_total: 4,
      when: 'C1/C2, fluent or native German required',
    });
  });

  it('splits the header off about.md and keeps its dates as text', () => {
    assert.match(config.prompts.about, /^\nBackground in event management/);
    assert.match(config.prompts.scoring, /^# Scoring guide/);
    assert.equal(config.prompts.aboutChecked, '2027-01-05');
    assert.deepEqual(config.prompts.aboutSources, [
      { doc: 'CV - Events', url: 'drive placeholder', modified: '2027-01-04' },
    ]);
    const { prompts } = loadWith(
      'prompts/about.md',
      '---\nchecked: 2027-01-05\n---\nx',
    );
    assert.equal(prompts.aboutChecked, '2027-01-05');
  });

  it('accepts about.md with no header or an empty one', () => {
    for (const text of ['Likes books.\n', '---\n---\nLikes books.\n']) {
      const { prompts } = loadWith('prompts/about.md', text);
      assert.equal(prompts.about, 'Likes books.\n');
      assert.deepEqual(prompts.aboutSources, []);
      assert.equal(prompts.aboutChecked, null);
    }
  });

  it('passes extra fields of sources on unchanged', () => {
    const url = 'https://jobs.example';
    const { sources } = loadWith(
      'sources.yml',
      `boards: { a: { max_pages: 3, a: { x: [1] } }, b: false }
companies: [{ name: A, url: "${url}", provider: p, max_pages: 50 }]
rss: [{ name: B, url: "${url}", location: Europe }]
pages: [{ name: C, url: "${url}", type: listing-jsonld, link: /job/ }]
`,
    );
    assert.deepEqual(sources, {
      linkedin: [],
      boards: { a: { max_pages: 3, a: { x: [1] } }, b: false },
      companies: [{ name: 'A', url, provider: 'p', max_pages: 50 }],
      rss: [{ name: 'B', url, location: 'Europe' }],
      pages: [{ name: 'C', url, type: 'listing-jsonld', link: '/job/' }],
      off: [],
    });
  });

  it('accepts the wording of a source in an employment rule', () => {
    const rule = 'drop: [{ id: A, employment: [working student], why: x }]';
    const { filters } = loadWith('filters.yml', rule);
    assert.deepEqual(filters.drop[0].employment, ['working student']);
  });
});

refusesAll('settings.yml', [
  ['missing', null, [null, 'file not found.']],
  ['empty', '# nothing\n', [1, 'this is empty. Write {} for none.']],
  ['not a group', '- a\n', [1, `the file ${GROUP}`]],
  [
    'several problems, in the order of the lines',
    'zzz: 1\nmin_score: 99\naaa: 1\n',
    [1, 'unknown key "zzz".'],
    [2, `"min_score" ${SCORE}`],
    [3, 'unknown key "aaa".'],
  ],
  [
    'unknown key inside a group',
    'scorer:\n  provider: claude\n  model: haiku\n  extra: bad\n',
    [4, 'unknown key "extra" in "scorer".'],
  ],
  [
    'Windows line endings keep their line numbers',
    'min_score: 3\r\nwrong: 1\r\n',
    [2, 'unknown key "wrong".'],
  ],
  [
    'wrong kinds of value',
    'min_score: x\nscorer: 5\nboard_id: 7\ntimezone:\n',
    [1, '"min_score" must be a number.'],
    [2, `"scorer" ${GROUP}`],
    [3, '"board_id" must be text.'],
    [4, '"timezone" has no value.'],
  ],
  [
    'numbers outside their limits',
    'min_score: -1\nrun_minutes: 1.5\narchive_after_days: 0\n',
    [1, `"min_score" ${SCORE}`],
    [2, '"run_minutes" must be a whole number above 0.'],
    [3, '"archive_after_days" must be a whole number above 0.'],
  ],
  ['min_score above 10', 'min_score: 11\n', [1, `"min_score" ${SCORE}`]],
  ['min_score 3.5', 'min_score: 3.5\n', [1, `"min_score" ${SCORE}`]],
  [
    'another provider, a blank model',
    'scorer:\n  provider: gemini\n  model: " "\n',
    [2, `"provider" of "scorer" can't be "gemini". Possible: claude.`],
    [3, '"model" of "scorer" must not be empty.'],
  ],
  [
    'unknown time zone',
    'timezone: Berlin\n',
    [1, '"timezone" must be a time zone such as Europe/Berlin.'],
  ],
  [
    'same key twice',
    'min_score: 3\nrun_minutes: 60\nmin_score: 4\n',
    [3, TWICE],
  ],
  ['broken YAML', 'min_score: 3\na: b: c\n', [2, UNREADABLE]],
  ['tab', 'scorer:\n\tmodel: haiku\n', [2, TAB]],
  ['tab after spaces', 'scorer:\n  \tmodel: haiku\n', [2, TAB]],
]);

refusesAll('sources.yml', [
  [
    'a missing key, though another entry has one of that name',
    'arbeitsagentur:\n  radius_km: 25\n  days: 14\n  keywords: []\ncompanies:\n  - name: A\n    place: Berlin\n    url: https://a.example\n',
    [1, '"arbeitsagentur" has no "place".'],
  ],
  [
    'boards and linkedin',
    'boards: { arbeitnow: 7 }\nlinkedin:\n  - location: 5\n  - location: Berlin\n    queries: []\n',
    [1, '"arbeitnow" of "boards" must be true, false or a group of settings.'],
    [3, '"location" of entry 1 of "linkedin" must be text.'],
    [3, 'entry 1 of "linkedin" has no "queries".'],
    [5, '"queries" of entry 2 of "linkedin" must not be empty.'],
  ],
  [
    'entries without name, address or reason',
    'companies:\n  - name: A\nrss:\n  - name: B\n  - url: https://b.example\npages:\n  - name: C\n    type: listing-jsonld\noff:\n  - name: D\n',
    [2, 'entry "A" of "companies" has no "url".'],
    [4, 'entry "B" of "rss" has no "url".'],
    [5, 'entry 2 of "rss" has no "name".'],
    [7, 'entry "C" of "pages" has no "url".'],
    [10, 'entry "D" of "off" has no "why".'],
  ],
  [
    'a page of an unknown type, a broken address',
    'pages:\n  - { name: X, type: bogus, url: "https://x.example" }\n  - { name: Y, type: embedded-json, url: y }\n',
    [
      2,
      '"type" of entry "X" of "pages" can\'t be "bogus". Possible: embedded-json, listing-jsonld.',
    ],
    [
      3,
      '"url" of entry "Y" of "pages" must be a web address that starts with https://.',
    ],
  ],
]);

refusesAll('sources.yml', [
  [
    'a key pages no longer have',
    'pages:\n  - name: X\n    type: embedded-json\n    url: https://x.example\n    keep_location: berlin\n',
    [5, 'unknown key "keep_location" in entry "X" of "pages".'],
  ],
  [
    'a name that is a map',
    'rss:\n  - name: { a: b }\n    url: https://x.example\n',
    [2, '"name" of entry 1 of "rss" must be text.'],
  ],
]);

const ONE_TARGET = 'needs one of title, text, company or employment.';
const everyJob = (p: string) => `"${p}" would match every job.`;
const invalid = (p: string, why: string) =>
  `"${p}" isn't a valid pattern: ${why}.`;
const OPEN = invalid('re:(', 'Unterminated group');
const reserved = (id: string) =>
  `the id ${id} is reserved for a built-in rule. Choose another.`;

refusesAll('filters.yml', [
  ['empty', '', [1, 'this is empty. Write {} for none.']],
  ['unclosed bracket', 'places:\n  keep: [a\nwant: []\n', [3, UNREADABLE]],
  [
    'unknown key in the second rule',
    'drop:\n  - id: A\n    why: r\n    title: [x]\n  - id: B\n    why: r\n    wy: typo\n    title: [x]\n',
    [7, 'unknown key "wy" in rule B.'],
  ],
  [
    'a key that also stands in a comment and in a text',
    '# drop: 5\nwant:\n  - profile: |\n      drop: 5\n    title: [x]\nplaces:\n  drop: []\ndrop: 5\n',
    [8, '"drop" must be a list.'],
  ],
  [
    'problems of all kinds together',
    'drop:\n  - id: PLACE\n    title:\n      - "re:("\n',
    [2, 'rule PLACE has no "why".'],
    [2, reserved('PLACE')],
    [4, OPEN],
  ],
  [
    'a rule without a target, with two, and with none of its keys',
    'drop:\n  - id: A\n    why: x\n  - id: B\n    why: x\n    title: [x]\n    text: [y]\n  - why: x\n    text: [x]\n',
    [2, `rule A ${ONE_TARGET}`],
    [4, 'rule B has title and text. Keep only one of them.'],
    [8, 'rule 3 has no "id".'],
  ],
  [
    'an id that is not text',
    'drop:\n  - id: { a: b }\n    title: [x]\n    why: " "\n  - id: [a]\n    title: [x]\n    why: x\n',
    [2, '"id" of rule 1 must be text.'],
    [4, '"why" of rule 1 must not be empty.'],
    [5, '"id" of rule 2 must be text.'],
  ],
  ['one message for one place', 'drop:\n  - 5\n', [2, `rule 1 ${GROUP}`]],
  [
    'ids: reserved, twice, small letters',
    'drop:\n  - { id: EMPLOYMENT, title: [x], why: x }\n  - { id: NO_WANTED_WORD, title: [x], why: x }\n  - { id: A, title: [x], why: x }\n  - { id: A, title: [x], why: x }\n  - { id: low, title: [x], why: x }\n',
    [2, reserved('EMPLOYMENT')],
    [3, reserved('NO_WANTED_WORD')],
    [5, 'the id A is there twice.'],
    [
      6,
      '"id" of rule low must be capital letters, digits and _, such as STUDENT_ONLY.',
    ],
  ],
  [
    'blank why, empty list',
    'drop:\n  - id: A\n    title: []\n    why: "  "\n',
    [3, '"title" of rule A must not be empty.'],
    [4, '"why" of rule A must not be empty.'],
  ],
  [
    'want groups need a title and nothing else',
    'want:\n  - profile: A\n  - profile: B\n    title: []\n  - profile: C\n    title: [x]\n    text: [y]\n',
    [2, 'entry 1 of "want" has no "title".'],
    [4, '"title" of entry 2 of "want" must not be empty.'],
    [7, 'unknown key "text" in entry 3 of "want".'],
  ],
  [
    'unknown employment name',
    'employment:\n  drop: [minijob]\n',
    [
      2,
      'entry 1 of "drop" of "employment" can\'t be "minijob". Possible: full_time, part_time, contract, internship, temporary, freelance.',
    ],
  ],
  [
    'bad phrases, wherever phrases are allowed',
    `places:
  keep: ["re:("]
  drop:
    - "re:("
want:
  - profile: A
    title: [ok, "re:("]
drop:
  - id: A
    title: ["re:("]
    unless: ["re:("]
    why: x
  - id: B
    text: ["re:("]
    why: x
  - id: C
    company: ["re:("]
    why: x
  - id: D
    employment: ["re:(", " "]
    why: x
`,
    ...[2, 4, 7, 10, 11, 14, 17, 20].map((l): [number, string] => [l, OPEN]),
    [20, 'a phrase must not be empty.'],
  ],
  [
    'the line of a phrase, not of a comment or an alias',
    'places: { keep: &a [Berlin], drop: [] }\nwant: [{ profile: P, title: *a }]\n# re:.*\ndrop:\n  - id: A\n    title:\n      - x\n      - "re:.*"\n    why: x\n',
    [8, everyJob('re:.*')],
  ],
  [
    'patterns that match every job',
    `places:\n  drop:\n${['.', '.+', '\\w', '\\b', '[\\s\\S]', 'x*', '^[a-z0-9]', '^.{1,15}$'].map((p) => `    - 're:${p}'\n`).join('')}`,
    [3, everyJob('re:.')],
    [4, everyJob('re:.+')],
    [5, everyJob('re:\\w')],
    [6, everyJob('re:\\b')],
    [7, everyJob('re:[\\s\\S]')],
    [8, everyJob('re:x*')],
    [9, everyJob('re:^[a-z0-9]')], // only with the flag i
    [10, everyJob('re:^.{1,15}$')], // only with the flag m
  ],
  [
    'patterns written slightly wrong',
    'places:\n  drop:\n    - "RE:a"\n    - "re :a"\n    - "re: a"\n    - "re:"\n',
    ...['RE:a', 're :a', 're: a', 're:'].map((p, i): [number, string] => [
      i + 3,
      `"${p}" looks like a pattern. Write it as "re:word": small letters, no spaces around the colon.`,
    ]),
  ],
]);

const WHOLE = 'must be a whole number other than 0.';
const ONE_LINE = 'must be a single line.';
refusesAll('points.yml', [
  ['empty', '', [1, 'this is empty. Write [] for none.']],
  ['not a list', 'a: 1\n', [1, 'the file must be a list.']],
  [
    'points, label and id',
    `- { id: a, label: a, points: 0, when: 7 }
- { id: a, label: a, points: 1.5, when: x }
- { id: b, label: "a\\nb", points: 1, when: x }
- { id: c, label: "a\\rb", points: 1, when: x }
- { id: D, label: a, points: 1, when: x }
- { id: e, points: 1, when: x }
`,
    [1, `"points" of point a ${WHOLE}`],
    [1, '"when" of point a must be text.'],
    [2, `"points" of point a ${WHOLE}`],
    [2, 'the id a is there twice.'],
    [3, `"label" of point b ${ONE_LINE}`],
    [4, `"label" of point c ${ONE_LINE}`],
    [
      5,
      '"id" of point D must be small letters, digits and _, such as german_good.',
    ],
    [6, 'point e has no "label".'],
  ],
  [
    'max_total',
    ['400', '-3', '1.5']
      .map(
        (n, i) =>
          `- { id: p${i}, label: a, points: 1, when: x, max_total: ${n} }\n`,
      )
      .join(''),
    [1, `"max_total" of point p0 ${SCORE}`],
    [2, `"max_total" of point p1 ${SCORE}`],
    [3, `"max_total" of point p2 ${SCORE}`],
  ],
]);

refusesAll('prompts/scoring.md', [
  ['missing', null, [null, 'file not found.']],
  ['blank', ' \n', [null, 'the file is empty.']],
]);

const DATE = 'must be a real date such as 2027-01-31.';
refusesAll('prompts/about.md', [
  [
    'header without an end',
    '---\nsources: []\ntext\n',
    [1, 'the header starts with --- but has no --- at its end.'],
  ],
  [
    'unknown key in the header',
    '---\nsources: []\nwrong: x\n---\ntext\n',
    [3, 'unknown key "wrong".'],
  ],
  [
    'same key twice in the header',
    '---\nsources: []\nchecked: null\nsources: []\n---\n',
    [4, TWICE],
  ],
  [
    'broken YAML in the header',
    '---\nsources: []\nchecked: a: b\n---\n',
    [3, UNREADABLE],
  ],
  [
    'text or an impossible date as a date',
    '---\nchecked: yesterday\nsources:\n  - doc: CV\n    url: x\n    modified: 2027-02-30\n---\n',
    [2, `"checked" ${DATE}`],
    [6, `"modified" of entry 1 of "sources" ${DATE}`],
  ],
]);

// ---- about.md: no contact details may reach the AI ----------------------

// "(at)" and "#" keep these from looking like personal data in this file.
const real = (s: string) => s.replace('(at)', '@').replaceAll('#', '');
const header = '---\nsources: []\nchecked: 2027-01-05\n---\n';
const notAllowed = (what: string, advice = 'take it out') =>
  `this text goes to the AI and must not contain ${what}: ${advice}.`;

describe('about.md stops the run on', () => {
  const stops = (found: string, ...problems: string[]) =>
    it(found, () =>
      refuses(
        'prompts/about.md',
        `${header}Skills\n${real(found)}\n`,
        ...problems.map((p): [number, string] => [6, p]),
      ),
    );

  for (const email of [
    'jane1990(at)gmail.com',
    'max.1995(at)foo.de',
    'jane.doe+2020(at)web.de',
    'born 2019, mail a(at)foo.de',
  ])
    stops(email, notAllowed('an email'));

  for (const phone of [
    '(03#0) 12#34567',
    '(01#51) 234#56789',
    '+4#9 30.12#34.567',
    '01#70-12-#34-567',
    '20#19 - 20#21 (03#0) 12#34567',
    '+4#9 20#19 20#20',
    '20#19/56 20#34/78',
    '20#34/20#56',
    '20#18/20#19 23#45678',
    '20#19/20#20/12#34',
  ])
    stops(phone, notAllowed('a phone number'));

  for (const link of [
    'https://x.de',
    'HTTPS://X.DE',
    'ftp://x.y',
    'mailto:a',
    'tel:030',
    'www.x.studio',
    'notion.so/x',
    'foo.pl/x',
    'foo.studio/x',
    'linkedin.com/in/x',
    'LINKEDIN.COM/IN/X',
    'Linkedin.Com/in/x',
    'trello.com/#b/x',
    'docs.google.#com/document/x',
  ])
    stops(link, notAllowed('a link'));

  stops(
    'Booking.com',
    notAllowed('a link', 'write "Booking" instead of "Booking.com"'),
  );

  it('several, in the order of the lines', () =>
    refuses(
      'prompts/about.md',
      real('tel:1\na(at)foo.de\n'),
      [1, notAllowed('a link')],
      [2, notAllowed('an email')],
    ));
});

describe('about.md accepts', () => {
  for (const text of [
    '9/20#19 - 3/20#21',
    '10/#19 - 03/#21',
    '20#19-10 - 20#21-03',
    '20#19/10 - 20#21/03',
    '20#18 - 20#20 - 20#22',
    '20#19 - 20#21 (2 years)',
    'Seit 20#19 (20#20-20#21)',
    '1/2/20#20 - 3/4/20#21',
    '01.02.20#20 to 20#21-03',
    'School 20#18/20#19 - 20#20/20#21',
    '20#20/#21 - 20#22/#23',
    'WS 20#15/20#16 - SS 20#18',
    '19#99/20#00 - 20#01/#02',
    '20#19 – 20#21 / 20#22 – 20#23',
    'ISBN 97#8-3-16-14#8410-0',
    'ASP.NET, ASP.NET/C#',
    'Berlin.It, work.At',
    'Node.js, grade 1.3, C++, GPA 3.91',
    'Node.js/Express, Vue.js/React, B.Sc/M.Sc',
    '\tindented with a tab',
  ])
    it(text, () => {
      const about = `${real(text)}\n`;
      const { prompts } = loadWith('prompts/about.md', header + about);
      assert.equal(prompts.about, about);
    });
});
