import assert from 'node:assert/strict';
import test from 'node:test';
import type { Job } from '../../src/pipeline/keys.ts';
import {
  asOnCard,
  cardText,
  cardTitle,
  isRunCard,
  parseCard,
  parseKey,
  TEXT_MAX,
} from '../../src/trello/card-text.ts';

const job = (o: Partial<Job> = {}): Job => ({
  key: 'ashby:example:77',
  url: 'https://jobs.example.com/77',
  company: 'Example Inc.',
  title: 'Event Assistant (m/w/d)',
  location: 'Berlin · Germany (Remote)',
  employment_type: 'Full-time',
  posted: '2027-01-02',
  deadline: '2027-01-20',
  jd: 'You plan events.\n\n- workshops\n- talks',
  ...o,
});
const more = {
  driveUrl: 'https://drive.example.com/folder',
  profile: 'Events',
  foundBy: 'linkedin "event" in Berlin',
  passed: ['place "Berlin"', 'title "event"'],
};
const textOf = (o: Partial<Job> = {}, m: Partial<typeof more> = {}) =>
  cardText(job(o), { ...more, ...m }).text;
const linesWith = (text: string, start: string) =>
  text
    .split('\n---\n')[0]!
    .split('\n')
    .filter((l) => l.startsWith(start));

test('cardTitle: company and title, without a score', () => {
  assert.equal(cardTitle(job()), 'Example Inc. — Event Assistant (m/w/d)');
  assert.equal(cardTitle(job({ company: ' ' })), 'Event Assistant (m/w/d)');
});

test('cardTitle: the translated title with [DE], unless it says the same', () => {
  const german = job({ title: 'Projektleitung' });
  assert.equal(
    cardTitle(german, 'Project Lead'),
    'Example Inc. — Project Lead [DE]',
  );
  for (const same of ['projektleitung ', '', null, undefined])
    assert.equal(cardTitle(german, same), 'Example Inc. — Projektleitung');
});

test('cardTitle: at most 90 characters, and [DE] is never cut off', () => {
  const long = job({ company: 'C'.repeat(60), title: 'T'.repeat(200) });
  assert.equal(cardTitle(long), `${'C'.repeat(27)}… — ${'T'.repeat(58)}…`);
  const translated = cardTitle(long, 'E'.repeat(200));
  assert.equal(translated.length, 90);
  assert.ok(translated.endsWith('E… [DE]'));
  const exact = job({ company: 'C'.repeat(28), title: 'T'.repeat(59) });
  assert.equal(cardTitle(exact).length, 90);
  assert.ok(!cardTitle(exact).includes('…'));
});

test('cardTitle: one line, and no half emoji at the cut', () => {
  assert.equal(
    cardTitle(job({ company: 'A\nB', title: 'C\u2028D\tE' })),
    'A B — C D E',
  );
  for (const pad of ['', 'x'])
    assert.ok(cardTitle(job({ title: pad + '🎉'.repeat(80) })).isWellFormed());
});

test('isRunCard: run cards only, and no company can look like one', () => {
  for (const title of [
    'ℹ️ Run · 81 new · 1758 filtered',
    'ℹ️ Run · 0 new · ⚠️ LinkedIn: 3 searches missed',
    '⚠️ Run failed · Trello is down',
  ])
    assert.ok(isRunCard(title), title);
  for (const title of ['Example — Run', '⚠️ Runner', 'ℹ️ Runner · x', ''])
    assert.ok(!isRunCard(title), title);
  for (const company of ['ℹ️ Run · 3 new', 'ℹ Run · 3', '⚠️ ℹ️ Run · 3', ''])
    assert.ok(
      !isRunCard(cardTitle(job({ company, title: 'ℹ️ Run · 9 new' }))),
      company,
    );
});

test('cardText: the format of the spec', () => {
  assert.equal(
    textOf({ location: 'Berlin' }),
    `**Example Inc. — Event Assistant (m/w/d)**
**Link:** https://jobs.example.com/77
**Drive:** https://drive.example.com/folder
**Location:** Berlin · **Employment:** Full-time · **Posted:** 2027-01-02 · **Deadline:** 2027-01-20
**Profile:** Events  **Found by:** linkedin "event" in Berlin  **Passed:** place "Berlin" · title "event"

---

You plan events.

- workshops
- talks

---
jobany-key: ashby:example:77`,
  );
});

test('cardText: what is missing is a dash, and a missing posting is said', () => {
  const bare: Job = {
    key: 'k:1',
    url: 'https://a.example/1',
    company: 'C',
    title: 'T',
  };
  const { text, cut } = cardText(bare, {
    driveUrl: null,
    profile: null,
    foundBy: '',
    passed: [],
  });
  assert.equal(cut, false);
  assert.match(text, /^\*\*Drive:\*\* —$/m);
  assert.match(
    text,
    /^\*\*Location:\*\* — · \*\*Employment:\*\* — · \*\*Posted:\*\* — · \*\*Deadline:\*\* —$/m,
  );
  assert.match(
    text,
    /^\*\*Profile:\*\* — {2}\*\*Found by:\*\* — {2}\*\*Passed:\*\* —$/m,
  );
  assert.match(text, /text of this posting could not be loaded/);
  assert.deepEqual(parseCard(text), bare);
});

test('cardText: the original title stands under a translated one', () => {
  const german = job({ title: 'Projektleitung' });
  const { text } = cardText(german, { ...more, titleEn: 'Project Lead' });
  assert.ok(
    text.startsWith(
      '**Example Inc. — Project Lead**\n*Original: Projektleitung*\n**Link:**',
    ),
  );
  assert.deepEqual(parseCard(text), german);
});

test('parseCard gives the job back', () => {
  for (const o of [
    {},
    { title: 'Events — Berlin — 2027' },
    { title: 'Kund*innen **Team**' },
    { title: '*Original: x*' },
    { company: '', title: 'T' },
    { location: 'London, Munich or Berlin; Remote - Germany | US' },
    { jd: 'a\n\n---\n\nb\n---' },
    { jd: '**Link:** https://other.example/1\njobany-key: other:1' },
    { jd: '```\nno end' },
    { deadline: undefined, jd: undefined },
  ]) {
    const given = job(o);
    const expected = Object.fromEntries(
      Object.entries(given).filter(([, v]) => v !== undefined),
    );
    assert.deepEqual(parseCard(textOf(o)), expected, JSON.stringify(o));
  }
});

test('a long dash in a company becomes a short one, so the title stays whole', () => {
  const card = parseCard(textOf({ company: 'A — B', title: 'C — D' }))!;
  assert.deepEqual([card.company, card.title], ['A – B', 'C — D']);
});

test('no field can add or change another line', () => {
  for (const line of ['\n', '\r', '\u2028', '\u0085', '\v']) {
    const plant = `${line}**Link:** https://evil.example/x${line}**Drive:** https://evil.example/y${line}---${line}jobany-key: evil:1${line}`;
    const text = cardText(
      job({
        company: `C${plant}`,
        title: `T${plant}`,
        location: `L${plant}`,
        employment_type: `E${plant}`,
        posted: `P${plant}`,
        deadline: `D${plant}`,
      }),
      {
        driveUrl: more.driveUrl,
        profile: `F${plant}`,
        foundBy: `B${plant}`,
        passed: [`S${plant}`],
        titleEn: `N${plant}`,
      },
    ).text;
    assert.deepEqual(linesWith(text, '**Link:**'), [
      '**Link:** https://jobs.example.com/77',
    ]);
    assert.deepEqual(linesWith(text, '**Drive:**'), [
      `**Drive:** ${more.driveUrl}`,
    ]);
    assert.equal(text.match(/^jobany-key:/gm)?.length, 1);
    assert.equal(parseKey(text), 'ashby:example:77');
    assert.equal(parseCard(text)?.url, 'https://jobs.example.com/77');
    assert.equal(parseCard(text)?.jd, job().jd);
  }
});

test('a place that looks like the next fields stays the place', () => {
  const card = parseCard(
    textOf({
      location:
        'Berlin · **Employment:** x · **Posted:** 2020-01-01 · **Deadline:** 2020-01-01',
      employment_type: 'y · **Posted:** 2020-01-01',
    }),
  )!;
  assert.equal(card.deadline, '2027-01-20');
  assert.equal(card.posted, '2027-01-02');
  assert.ok(card.location?.startsWith('Berlin · *Employment:* x'));
  assert.equal(card.employment_type, 'y · *Posted:* 2020-01-01');
});

test('a field cannot fake the next one, not even with invisible characters', () => {
  for (const s of ['**', '*\u200b*', '*\u00ad*\u200b*']) {
    const deadline = `2027-02-01 · ${s}Employment:${s} x · ${s}Posted:${s} y · ${s}Deadline:${s} 2020-01-01`;
    const card = parseCard(textOf({ deadline, employment_type: deadline }));
    assert.equal(card?.location, 'Berlin · Germany (Remote)');
    assert.equal(card?.posted, '2027-01-02');
    assert.match(card?.deadline ?? '', /^2027-02-01 /);
  }
});

test('a hand-written head with many fields is read quickly', () => {
  const fields =
    ' · **Employment:** a · **Posted:** b · **Deadline:** c'.repeat(250);
  const text = `**A — B**\n**Link:** x\n**Drive:** x\n**Location:** a${fields}\n\njobany-key: a:1`;
  const start = performance.now();
  assert.equal(parseCard(text), null);
  // Far above what it takes, as the machine may be busy; quadratic time takes longer.
  assert.ok(performance.now() - start < 20_000);
});

test('a card always has a title', () => {
  assert.equal(cardTitle({ company: '', title: '⚠️' }), '—');
});

test('a posting over the limit is cut and says so; the key stays', () => {
  const { text, cut } = cardText(job({ jd: 'x'.repeat(200_000) }), more);
  assert.equal(cut, true);
  assert.equal(text.length, TEXT_MAX);
  assert.equal(TEXT_MAX, 16_384);
  assert.equal(parseKey(text), 'ashby:example:77');
  assert.match(text, /full text is attached/);
  assert.match(parseCard(text)!.jd!, /^x+$/);
});

test('a posting that just fits is not cut', () => {
  const room = TEXT_MAX - textOf({ jd: 'x' }).length + 1;
  const fits = cardText(job({ jd: 'x'.repeat(room) }), more);
  assert.deepEqual([fits.cut, fits.text.length], [false, TEXT_MAX]);
  assert.equal(cardText(job({ jd: 'x'.repeat(room + 1) }), more).cut, true);
  for (const pad of ['', 'x'])
    assert.ok(textOf({ jd: pad + '🎉'.repeat(20_000) }).isWellFormed());
});

test('huge fields leave the card whole', () => {
  const big = 'y'.repeat(50_000);
  const { text } = cardText(
    job({
      company: big,
      title: big,
      location: big,
      employment_type: big,
      posted: big,
      deadline: big,
    }),
    { ...more, profile: big, foundBy: big, passed: [big], titleEn: `${big}z` },
  );
  assert.ok(text.length <= TEXT_MAX);
  assert.equal(parseCard(text)?.jd, job().jd);
});

test('a card that could not be found or read again is refused aloud', () => {
  for (const key of ['', 'a b', 'a\njobany-key: b'])
    assert.throws(() => textOf({ key }), /one word/);
  const url = `https://a.example/${'x'.repeat(TEXT_MAX)}`;
  assert.throws(() => textOf({ url }), /too long/);
  assert.equal(
    parseCard(textOf({ url: 'https://a.example/a b' }))?.url,
    'https://a.example/a%20b',
  );
});

test('parseKey: three names, only as the last line', () => {
  for (const name of ['jobany', 'career-cards', 'samjobs']) {
    assert.equal(parseKey(`text\n\n---\n${name}-key: a:1`), 'a:1');
    assert.equal(parseKey(`text\n${name}-key: a:1\n\n`), 'a:1');
    assert.equal(parseKey(`${name}-key: a:1\nmore text`), null);
    assert.equal(parseKey(`see ${name}-key: a:1`), null);
  }
  assert.equal(parseKey('other-key: a:1'), null);
  assert.equal(parseKey(''), null);
});

test('parseCard: null for a run card, a card of the user and a broken head', () => {
  const text = textOf();
  for (const other of [
    '',
    'call them on Monday',
    'jobany-key: a:1',
    text.replace(/^\*\*Link.*\n/m, ''),
    text.replace('jobany-key', 'key'),
    `my note\n${text}`,
  ])
    assert.equal(parseCard(other), null, other.slice(0, 40));
});

test('parseCard: a card copied from an old board keeps its old key', () => {
  const copied = textOf().replace('jobany-key', 'samjobs-key');
  assert.deepEqual(parseCard(copied), job());
});

test('asOnCard: the job as its card gives it back', () => {
  const odd = job({
    url: 'https://a.example/a b\u200b',
    company: ' Acme\u00ad — Events ',
    title: 'Event\u200bManager\n**(m/w/d)**  \u202e',
    location: 'Ham\u00adburg;\u00a0 Berlin **x',
    employment_type: 'FULL_TIME\u2028',
    posted: '—',
    deadline: 'd'.repeat(2000),
    jd: '\n Ent\u00adwickler\n\nLine\u200btwo \n',
  });
  const clean = asOnCard(odd);
  assert.equal(clean.title, 'Event Manager **(m/w/d)**');
  assert.equal(clean.location, 'Hamburg; Berlin *x');
  assert.equal(clean.jd, 'Entwickler\n\nLine two');
  assert.ok(!('posted' in clean));
  assert.deepEqual(parseCard(cardText(clean, more).text), clean);
  assert.deepEqual(asOnCard(clean), clean);
});

test('asOnCard: source, search word and a long place stay, empty fields go', () => {
  const location = 'Hamburg; '.repeat(300).trim();
  const kept = { source: 'x', query: 'event' };
  const given = job({ ...kept, location, jd: ' ', employment_type: '' });
  const { jd: _, employment_type: __, ...rest } = given;
  assert.deepEqual(asOnCard(given), rest);
});
