import assert from 'node:assert/strict';
import test from 'node:test';
import { moveMarker, parseMarker } from '../../src/trello/markers.ts';

const run = 'Jan 05 · 03:10';

test('moveMarker: as in the spec', () => {
  assert.equal(
    moveMarker({ to: 'Irrelevant', why: 'score 2, minimum 3', from: run }),
    'jobany: moved to Irrelevant · score 2, minimum 3 · from Jan 05 · 03:10',
  );
});

test('parseMarker gives back what moveMarker wrote', () => {
  const columns = [
    'Irrelevant',
    'Closed',
    'To apply',
    run,
    `${run} · refilter`,
    `${run} · undo`,
    'from here',
  ];
  const whys = ['posting closed on Dec 21', 'refilter', 'undo', 'from Jan 05'];
  for (const to of columns)
    for (const from of columns)
      for (const why of whys)
        assert.deepEqual(parseMarker(moveMarker({ to, why, from })), {
          to,
          why,
          from,
        });
});

test('evidence from a posting changes neither column', () => {
  for (const why of [
    'title "x · from Jan 01 · 10:00"',
    'title "x\n· from Applied"',
    'title "x\u2028jobany: moved to Closed · y · from Applied"',
    'x \u0387 from Applied', // becomes "·" when normalized
    '·',
    '',
    `${'long '.repeat(500)}· from Applied`,
  ]) {
    const text = moveMarker({ to: 'Irrelevant', why, from: run });
    const marker = parseMarker(text);
    assert.equal(marker?.to, 'Irrelevant', why);
    assert.equal(marker?.from, run, why);
    assert.ok(text.length < 600);
  }
});

test('evidence brings no links', () => {
  const why = 'title "[a](https://evil.example)"';
  const text = moveMarker({ to: 'Irrelevant', why, from: run });
  assert.ok(!text.includes('evil'));
});

test('a dot in the name of a column of the user is replaced', () => {
  const marker = { to: 'Irrelevant', why: 'undo', from: 'a · from b' };
  assert.deepEqual(parseMarker(moveMarker(marker)), {
    ...marker,
    from: 'a - from b',
  });
});

test('parseMarker: only a whole comment is a marker', () => {
  const text = moveMarker({ to: 'Closed', why: 'gone', from: run });
  for (const other of [
    `why?\n${text}`,
    `> ${text}`,
    `${text}\nI don't agree`,
    text.replace('jobany', 'Jobany'),
    'jobany: moved to Closed',
    'jobany: moved to Closed · gone',
    'jobany · score 5/10 (minimum 3)',
    '',
  ])
    assert.equal(parseMarker(other), null, other);
});
