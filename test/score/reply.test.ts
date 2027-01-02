import assert from 'node:assert/strict';
import test from 'node:test';
import type { Job } from '../../src/pipeline/keys.ts';
import { parseReply } from '../../src/score/reply.ts';
import { config, fakeJob, fakeReply, fakeSent } from '../support/fake-llm.ts';

const { points } = config;
const today = '2027-01-05';
const parse = (o: object = {}, job: Partial<Job> = {}) =>
  parseReply(JSON.stringify(fakeReply(o)), fakeSent(job), points, today);

test('parseReply accepts the reply of section 4.3', () => {
  assert.deepEqual(parse(), {
    reply: fakeReply(),
    droppedPoints: [],
    droppedDeadline: null,
  });
});

test('parseReply: a fit that is no whole number from 0 to 10 throws', () => {
  for (const fit of [11, -1, 6.5, '7', null, undefined])
    assert.throws(() => parse({ fit }), /bad "fit"/, String(fit));
  for (const fit of [0, 10]) assert.equal(parse({ fit }).reply.fit, fit);
});

test('parseReply: another key, no reason or no list of points throws', () => {
  assert.throws(() => parse({ key: 'ashby:78' }), /another key/);
  for (const reason of [undefined, '', '  ok  '])
    assert.throws(() => parse({ reason }), /bad "reason"/);
  for (const list of [undefined, null, 'none', [{ quote: 'x' }]])
    assert.throws(() => parse({ points: list }), /bad "points/);
  assert.throws(
    () => parse({ german: { level: 'perfect', quote: null } }),
    /bad "german.level"/,
  );
});

test('parseReply: the lists that only explain may be missing', () => {
  const { reply } = parse({
    strengths: undefined,
    gaps: null,
    assumptions: undefined,
    unsure: undefined,
    german: null,
    other_languages: undefined,
    deadline: undefined,
  });
  assert.equal(reply.deadline, null);
  assert.deepEqual(reply.gaps, []);
  assert.deepEqual(reply.other_languages, []);
  assert.deepEqual(reply.german, { level: null, quote: null });
  assert.deepEqual(parse({ german: {} }).reply.german, reply.german);
});

test('parseReply tolerates what the old code did: fence, prose, list dash, bare quotes in the reason', () => {
  const json = JSON.stringify(fakeReply(), null, 1);
  for (const text of [
    `\`\`\`json\n${json}\n\`\`\``,
    `Here it is: ${json} Done.`,
    json.replace('"reason"', '- "reason"'),
  ])
    assert.equal(parseReply(text, fakeSent(), points, today).reply.fit, 7);
  const bare = json.replace('events for', 'asks "sehr sicher" for');
  assert.match(
    parseReply(bare, fakeSent(), points, today).reply.reason,
    /^asks "sehr sicher" for/,
  );
  for (const text of ['', 'not json', '{"key":', `${json} ${json}`])
    assert.throws(
      () => parseReply(text, fakeSent(), points, today),
      /not JSON/,
    );
});

const quoted = (quote: string | null, job: Partial<Job> = {}) => {
  const { reply, droppedPoints } = parse(
    { points: [{ id: 'driving', quote }] },
    job,
  );
  assert.equal(reply.points.length + droppedPoints.length, 1);
  return droppedPoints[0]?.why ?? 'kept';
};

test('parseReply: an unknown id is dropped, the other points stay', () => {
  const driving = { id: 'driving', quote: 'Führerschein Klasse B' };
  const { reply, droppedPoints } = parse({
    points: [{ id: 'made_up', quote: 'workshops' }, driving],
  });
  assert.deepEqual(reply.points, [driving]);
  assert.deepEqual(droppedPoints, [
    { id: 'made_up', quote: 'workshops', why: 'unknown id' },
  ]);
});

test('parseReply: a quote counts from title, company, place and posting, ignoring case and spaces', () => {
  for (const quote of [
    'event assistant',
    'EXAMPLE INC.',
    'new  york',
    'Example Inc., New York',
    'deutschkenntnisse in Wort und\u00a0Schrift',
    'Fu\u0308hrerschein',
  ])
    assert.equal(quoted(quote), 'kept', quote);
  assert.equal(
    quoted('Deutschkenntnisse', { jd: 'Deutsch\u00adkennt\u200bnisse' }),
    'kept',
  );
});

test('parseReply: a quote that is not there is dropped', () => {
  for (const quote of [
    'fließend Deutsch',
    'Event Assistant (m/w/d) Example Inc.', // title and company are no passage
    '',
    ' ',
    null,
    '.',
    'B',
    'in', // whole words, but they are everywhere
    '12',
    'Deutschkenntnis', // not the whole word
    'kenntnisse in Wort',
    'ashby:77',
    'unknown',
  ])
    assert.equal(
      quoted(quote, { jd: `${fakeJob().jd} In 12 Wochen.` }),
      'quote not found',
      String(quote),
    );
});

test('parseReply: a short quote counts as a level or as a whole field, each as a whole word', () => {
  const jd = 'Deutsch B2/C1, Halle B21, AB2';
  for (const quote of ['B2', 'c1', 'SAP', 'Ulm'])
    assert.equal(
      quoted(quote, { jd, company: 'SAP', location: 'Ulm' }),
      'kept',
      quote,
    );
  for (const other of ['Halle B21', 'AB2', 'B 21'])
    assert.equal(quoted('B2', { jd: other }), 'quote not found', other);
  assert.equal(quoted('B2', { jd: 'AB2, then B2' }), 'kept');
});

test('parseReply: marks without end cost no time', () => {
  const start = Date.now();
  const marks = `a${'\u0301\u0323'.repeat(50_000)}`;
  assert.equal(quoted(marks, { jd: `Zone ${marks}bcd` }), 'quote not found');
  // Far above what it takes, as the machine may be busy; quadratic time takes longer.
  assert.ok(Date.now() - start < 20_000);
});

test('parseReply: a quote from past the sent 15,000 characters is dropped', () => {
  const at = (n: number) => `${'x'.repeat(n - 1)} Führerschein`;
  assert.equal(quoted('Führerschein', { jd: at(14_988) }), 'kept');
  assert.equal(quoted('Führerschein', { jd: at(14_989) }), 'quote not found');
});

test('parseReply: a quote for a language that is not there becomes null', () => {
  const { reply } = parse({
    german: { level: 'B2', quote: 'perfektes Deutsch' },
    other_languages: [
      { name: 'French', quote: 'French is a must' },
      { name: 'Latin', quote: 'workshops' },
    ],
  });
  assert.deepEqual(reply.german, { level: 'b2', quote: null });
  assert.deepEqual(reply.other_languages, [
    { name: 'French', quote: null },
    { name: 'Latin', quote: 'workshops' },
  ]);
});

test('parseReply: English and German are no other languages', () => {
  const names = ['English', 'Englisch (C1)', 'german', 'Deutsch', 'French'];
  const { reply } = parse({
    other_languages: names.map((name) => ({ name, quote: null })),
  });
  assert.deepEqual(reply.other_languages, [{ name: 'French', quote: null }]);
});

const deadline = (jd: string, day: unknown = '2027-01-20', posted?: string) =>
  parse({ deadline: day }, { jd, posted }).reply.deadline;

test('parseReply: a deadline written in the sent text is kept', () => {
  for (const day of [
    '20.01.2027',
    '20.1.',
    '20.1.27',
    '20. 1. 2027',
    '20.01.  2027',
    '20.1.\n\t2027',
    '2027-01-20',
    '20. Januar',
    '20. Januar 2027',
    '20 January',
    '20th of January 2027',
    'January 20',
    'January 20th, 2027',
    'Jan 20',
  ])
    assert.equal(deadline(`Apply by ${day}!`), '2027-01-20', day);
  assert.equal(deadline('bis 3. März', '2027-03-03'), '2027-03-03');
  assert.equal(deadline('bis 05.10.', '2027-10-05'), '2027-10-05');
  assert.equal(
    parse({ deadline: '2027-01-20' }, { title: 'Editor, by Jan 20' }).reply
      .deadline,
    '2027-01-20',
  );
});

test('parseReply: a deadline that is not written there becomes null', () => {
  for (const text of [
    'Apply soon.',
    '21.01.2027',
    '20.02.2027',
    '120.1.',
    '20.1.2026',
    '20.1.26',
    '20.01.  2028',
    '20.1. (2028)',
    '20. Januar – 2028',
    '20.1. (2028), so by 20.1.',
    '2026-01-20',
    '20. Januar 2026',
    'January 20, 2026',
    'January 2027',
    'January 200',
    '20 Janitors',
    `${'x'.repeat(15_000)} 20.01.2027`,
  ])
    assert.equal(deadline(text), null, text.slice(-20));
});

test('parseReply: the posting date is no deadline', () => {
  assert.equal(deadline('Apply soon.', '2027-01-20', '2027-01-20'), null);
});

test('parseReply: without a written year, code sets it from the posting date, else from today', () => {
  for (const guess of ['2000-01-20', '2026-01-20', '2031-01-20']) {
    assert.equal(deadline('by 20.1.', guess), '2027-01-20');
    assert.equal(deadline('by January 20', guess, '2025-12-01'), '2026-01-20');
    assert.equal(deadline('by 20.1.', guess, '2027-01-20'), '2027-01-20');
    assert.equal(deadline('by 20.1.', guess, '2027-01-21'), '2028-01-20');
    assert.equal(deadline('by 20.1.', guess, 'last week'), '2027-01-20');
  }
  assert.equal(deadline('by 4.1.', '2000-01-04'), '2028-01-04');
  assert.equal(deadline('bis 29. Februar', '2000-02-29'), '2028-02-29');
});

test('parseReply: a written year counts, before one that code would set', () => {
  const both = 'since 20.1.2026; by 20.1.2028; again on 20.1.';
  assert.equal(deadline(both, '2028-01-20'), '2028-01-20');
  assert.equal(deadline(both, '2000-01-20'), '2027-01-20');
  assert.equal(deadline('by 20.1.2028', '2028-01-20'), '2028-01-20');
});

test('parseReply: a deadline before the posting date, or before today without one, becomes null and is named', () => {
  const dropped = (day: string, jd: string, posted?: string) => {
    const { reply, droppedDeadline } = parse({ deadline: day }, { jd, posted });
    assert.equal(reply.deadline === null, droppedDeadline !== null);
    return droppedDeadline;
  };
  const jd = 'by 20.1.2026';
  assert.equal(dropped('2026-01-20', jd), '2026-01-20 is before 2027-01-05');
  assert.equal(
    dropped('2026-01-20', jd, '2026-01-21'),
    '2026-01-20 is before 2026-01-21',
  );
  assert.equal(dropped('2026-01-20', jd, '2026-01-20'), null);
  assert.equal(dropped('2027-01-05', 'by 5.1.2027'), null);
  assert.equal(
    dropped('2027-01-20', 'soon'),
    '2027-01-20 is not written there',
  );
  assert.equal(dropped('1927-01-20', '20.1.27', '1900-01-01') === null, false);
});

test('parseReply: an impossible deadline becomes null', () => {
  for (const day of ['2027-02-30', '30.02.2027', 'soon', 20270230, undefined])
    assert.equal(deadline('by 30.02.2027, 30.2.', day), null, String(day));
});
