import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  folderName,
  freeName,
  monthFolder,
  propertyValue,
  reviewName,
} from '../../src/drive/names.ts';

test('a folder is named like the card', () => {
  for (const [title, name] of [
    [
      'Example GmbH — Event Assistant [DE]',
      'Example GmbH — Event Assistant [DE]',
    ],
    ['Example — Assistant (m/w/d)', 'Example — Assistant (m-w-d)'],
    ['A\\B', 'A-B'],
    ['A\u0000B\r\nC\u2028D', 'A-B-C-D'],
    [' .hidden. ', '-hidden.'],
    ['..', '-.'],
    ['Veran\u00adstaltung \u202eabc', 'Veranstaltung abc'],
    ['cut \ud83d', 'cut \ufffd'],
    ['', '-'],
  ] as const)
    assert.equal(folderName(title), name);
});

test('equal names get the end of the key, then the whole key', () => {
  const taken = new Set<string>();
  const names = ['x:a/123456', 'x:b/123456', 'x:c/123456'].map((key) => {
    const name = freeName('Example — Assistant', key, taken);
    taken.add(name);
    return name;
  });
  assert.deepEqual(names, [
    'Example — Assistant',
    'Example — Assistant · 123456',
    'Example — Assistant · x:c-123456',
  ]);
  assert.equal(freeName('A', 'x:a/b', new Set(['A'])), 'A · x:a-b');
});

test('the month folder gets the year the column leaves out', () => {
  for (const [column, now, folder] of [
    ['Jan 05 · 03:10', '2027-01-05T02:10:00Z', '2027-01'],
    ['Dec 31 · 23:50', '2027-01-01T00:20:00Z', '2026-12'],
    ['Dec 31 · 23:50', '2026-12-31T22:50:00Z', '2026-12'],
    // Already the next day, month and year in the user's time zone.
    ['Jan 01 · 00:10', '2026-12-31T23:10:00Z', '2027-01'],
    ['Feb 29 · 03:10', '2028-03-01T03:00:00Z', '2028-02'],
    ['Nov 20 · 03:10 · refilter', '2027-01-05T02:10:00Z', '2026-11'],
    ['Jan 05', '2027-01-05T02:10:00Z', null],
    ['Jan 05 · 03:10x', '2027-01-05T02:10:00Z', null],
    ['Jan 05 · 03:10 · other', '2027-01-05T02:10:00Z', null],
    ['Foo 05 · 03:10', '2027-01-05T02:10:00Z', null],
    ['To apply', '2027-01-05T02:10:00Z', null],
    ['', '2027-01-05T02:10:00Z', null],
  ] as const)
    assert.equal(monthFolder(column, new Date(now)), folder, column);
});

test('a review is named by the time of scoring', () => {
  const at = new Date('2027-01-04T23:05:00Z');
  assert.equal(reviewName(at, 'Europe/Berlin'), 'AI review (Jan 05 00:05)');
  assert.equal(reviewName(at, 'Asia/Tokyo'), 'AI review (Jan 05 08:05)');
});

test('a value too long for a property is hashed, counted in bytes', () => {
  assert.equal(propertyValue('k', 'x'.repeat(123)), 'x'.repeat(123));
  assert.match(propertyValue('k', 'x'.repeat(124)), /^sha256:[0-9a-f]{64}$/);
  assert.match(propertyValue('k', 'ü'.repeat(62)), /^sha256:/);
  assert.notEqual(
    propertyValue('k', `${'x'.repeat(200)}1`),
    propertyValue('k', `${'x'.repeat(200)}2`),
  );
});
