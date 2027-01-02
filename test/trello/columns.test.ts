import assert from 'node:assert/strict';
import test from 'node:test';
import {
  COLUMNS,
  isRunColumn,
  runColumnName,
} from '../../src/trello/columns.ts';

const name = (iso: string, suffix?: 'refilter' | 'undo') =>
  runColumnName(new Date(iso), 'Europe/Berlin', suffix);

test('runColumnName: two digits everywhere, in the zone of the user', () => {
  assert.equal(name('2027-01-05T02:10:00Z'), 'Jan 05 · 03:10');
  assert.equal(name('2027-07-31T22:05:00Z'), 'Aug 01 · 00:05');
  assert.equal(
    runColumnName(new Date('2027-01-05T02:10:00Z'), 'America/New_York'),
    'Jan 04 · 21:10',
  );
});

test('runColumnName: New Year and both changes of the clock', () => {
  const cases = {
    '2026-12-31T22:59:00Z': 'Dec 31 · 23:59',
    '2026-12-31T23:00:00Z': 'Jan 01 · 00:00',
    '2027-03-28T00:59:00Z': 'Mar 28 · 01:59',
    '2027-03-28T01:00:00Z': 'Mar 28 · 03:00',
    '2027-10-31T00:30:00Z': 'Oct 31 · 02:30',
    '2027-10-31T01:30:00Z': 'Oct 31 · 02:30',
  };
  for (const [iso, expected] of Object.entries(cases)) {
    assert.equal(name(iso), expected);
    assert.ok(isRunColumn(expected));
  }
});

test('every month and suffix is recognised as a run column', () => {
  const months = Array.from({ length: 12 }, (_, i) =>
    name(new Date(Date.UTC(2027, i, 15, 12)).toISOString()),
  );
  assert.equal(
    months.map((m) => m.slice(0, 3)).join(' '),
    'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec',
  );
  assert.ok(months.every(isRunColumn));
  assert.equal(
    name('2027-01-05T02:10:00Z', 'refilter'),
    'Jan 05 · 03:10 · refilter',
  );
  assert.ok(isRunColumn('Jan 05 · 03:10 · refilter'));
  assert.ok(isRunColumn(name('2027-01-05T02:10:00Z', 'undo')));
});

test('other columns are no run columns', () => {
  for (const other of [
    ...COLUMNS,
    'Jan 05',
    'Jan 5 · 03:10',
    'Jan 05 · 3:10',
    'Foo 05 · 03:10',
    'Jan 05 · 03:10 · mine',
    'old Jan 05 · 03:10',
    'Jan 05 · 03:10\n',
    '',
  ])
    assert.ok(!isRunColumn(other), other);
});
