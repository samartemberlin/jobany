import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLog } from '../../src/record/log.ts';
import { createRedact } from '../../src/record/redact.ts';
import { logJob, logMove, logScore } from '../../src/record/rows.ts';
import { filtered, job, move, SECRET, score } from './helpers.ts';

function setup() {
  const lines: string[] = [];
  const log = createLog({
    write: (line) => lines.push(line),
    redact: createRedact([SECRET]),
    now: () => new Date('2027-01-02T03:12:04Z'),
  });
  return { log, lines };
}

test('lines have the columns of the spec', () => {
  const { log, lines } = setup();
  const name = { company: 'Acme', title: 'Senior Sales Lead' };
  logJob(log, filtered('linkedin:412', 'SALES', 'sales', name));
  logJob(log, job());
  logScore(log, score());
  logMove(log, move());
  log.decision('RETRY', 'linkedin', '429, attempt 2, waiting 7 s');
  logJob(
    log,
    job({ key: 'personio:12', text: null, error: 'posting text: timeout' }),
  );
  assert.deepEqual(lines, [
    '03:12:04 FILTERED   linkedin:412  Acme — Senior Sales Lead     SALES title "sales"',
    '03:12:04 CARD       ashby:77      Example — Event Assistant    profile Events "event" · drive ok',
    '03:12:04 SCORED     ashby:77      fit 7  german_good −2  = 5   minimum 3 · stays',
    '03:12:04 MOVED      linkedin:398  → Irrelevant                 score 2, minimum 3',
    '03:12:04 RETRY      linkedin      429, attempt 2, waiting 7 s',
    '03:12:04 CARD       personio:12   Example — Event Assistant    profile Events "event" · drive ok · no text',
    '03:12:04 ERROR      personio:12   posting text: timeout · card made without text',
  ]);
});

test('every other outcome has a line too', () => {
  const { log, lines } = setup();
  logJob(log, job({ stage: 'known' }));
  logJob(log, job({ stage: 'duplicate', evidence: ['linkedin:5'] }));
  logJob(log, job({ stage: 'over_limit' }));
  logJob(log, job({ stage: 'card_failed', error: 'Trello: 500' }));
  logScore(log, score({ total: null, fit: null, error: 'no JSON' }));
  logScore(log, score({ error: 'label failed', moved_to: 'Irrelevant' }));
  logMove(log, move({ state: 'planned' }));
  logMove(log, move({ state: 'skipped', why: 'moved by the user' }));
  assert.deepEqual(
    lines.map((l) => l.slice(9).replace(/ {2,}/g, ' | ')),
    [
      'KNOWN | ashby:77 | Example — Event Assistant',
      'DUPLICATE | ashby:77 | Example — Event Assistant | same as linkedin:5',
      'OVER_LIMIT | ashby:77 | Example — Event Assistant | no card, too many in one run',
      'ERROR | ashby:77 | no card: Trello: 500',
      'ERROR | ashby:77 | not scored: no JSON',
      'SCORED | ashby:77 | fit 7 | german_good −2 | = 5 | minimum 3 · to Irrelevant',
      'ERROR | ashby:77 | label failed',
      'SKIPPED | linkedin:398 | → Irrelevant | moved by the user',
    ],
  );
});

test('a posting cannot make a line of its own', () => {
  const { log, lines } = setup();
  for (const end of ['\n', '\r', '\r\n', '\u2028', '\u2029', '\u0085', '\v']) {
    const title = `Nice job${end}03:12:04 CARD       ashby:1  fake`;
    logJob(log, job({ title, key: `a${end}b` }));
    log.line(title);
  }
  assert.equal(lines.length, 14);
  for (const line of lines) {
    assert.match(line, /^03:12:04 /);
    assert.doesNotMatch(line, /[\p{Cc}\p{Zl}\p{Zp}]/u);
  }
});

test('a posting cannot give commands to GitHub', () => {
  const { log, lines } = setup();
  const commands = [
    '::warning::x',
    '\n::set-output name=a::b',
    '##[error]x',
    '#\u200b#[set-env name=a]b',
  ];
  for (const title of commands) {
    logJob(log, job({ title }));
    log.line(title);
    const pipe = log.pipe('career-ops');
    pipe.write(title);
    pipe.end();
  }
  assert.equal(lines.length, 12);
  for (const line of lines) {
    assert.doesNotMatch(line, /^\s*::/);
    assert.ok(!line.includes('##['), line);
  }
});

test('pipe makes whole lines from pieces', () => {
  const { log, lines } = setup();
  const pipe = log.pipe('career-ops');
  pipe.write('one\r');
  pipe.write('\ntw');
  const umlaut = Buffer.from('ü');
  pipe.write(umlaut.subarray(0, 1));
  pipe.write(umlaut.subarray(1));
  pipe.write('o\n\nend');
  pipe.end();
  assert.deepEqual(lines, [
    '03:12:04 career-ops: one',
    '03:12:04 career-ops: twüo',
    '03:12:04 career-ops: end',
  ]);
});

test('a secret in two pieces is removed', () => {
  for (let at = 1; at < SECRET.length; at++) {
    const { log, lines } = setup();
    const pipe = log.pipe('career-ops');
    pipe.write(`key ${SECRET.slice(0, at)}`);
    pipe.write(`${SECRET.slice(at)} ok\n`);
    pipe.end();
    assert.deepEqual(lines, ['03:12:04 career-ops: key *** ok']);
  }
});

test('a line that never ends is cut, says so, and shows no part of a secret', () => {
  for (const at of [89_990, 99_990, 99_999, 100_000]) {
    const { log, lines } = setup();
    const pipe = log.pipe('career-ops');
    pipe.write('x'.repeat(at) + SECRET.slice(0, 5));
    pipe.write(SECRET.slice(5) + 'y'.repeat(500_000));
    pipe.write('\nnext\n');
    pipe.end();
    assert.equal(lines.length, 2);
    assert.ok(lines[0]!.length < 101_000);
    assert.ok(!lines[0]!.includes(SECRET.slice(0, 3)));
    const left = at + SECRET.length + 500_000 - 90_000;
    assert.ok(lines[0]!.endsWith(`… (${left} characters left out)`));
    assert.equal(lines[1], '03:12:04 career-ops: next');
  }
});

test('pipe is fast with many tiny pieces', () => {
  const { log, lines } = setup();
  const pipe = log.pipe('career-ops');
  const start = performance.now();
  for (let i = 0; i < 2_000_000; i++) pipe.write('ten signs ');
  pipe.end();
  assert.equal(lines.length, 1);
  // Far above what it takes, as the machine may be busy; quadratic time takes longer.
  assert.ok(performance.now() - start < 20_000);
});
