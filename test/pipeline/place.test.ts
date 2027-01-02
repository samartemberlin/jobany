import assert from 'node:assert/strict';
import test from 'node:test';
import {
  markRemote,
  placeKey,
  shortLocation,
} from '../../src/pipeline/place.ts';

test('shortLocation: compact, always says remote or worldwide when the posting does', () => {
  const cases: [string | null | undefined, string][] = [
    ['Berlin, Berlin, Germany', 'Berlin'],
    ['Berlin · Germany', 'Berlin'],
    ['Berlin', 'Berlin'],
    ['Remote', 'Remote'],
    ['Europe (Remote)', 'Europe / Remote'],
    ['Anywhere in the World', 'Worldwide'],
    ['Worldwide', 'Worldwide'],
    ['Global Remote', 'Worldwide'],
    ['global', 'Worldwide'],
    ['Berlin, Remote', 'Berlin / Remote'],
    ['Home Office - Baden-Württemberg', 'Baden-Württemberg / Remote'],
    ['Greater Munich Metropolitan Area', 'Greater Munich Metropolit…'],
    ['Germany', 'Germany'],
    ['Germany, Berlin', 'Berlin'],
    ['', ''],
    [null, ''],
    [undefined, ''],
  ];
  for (const [input, expected] of cases)
    assert.equal(shortLocation(input), expected, String(input));
});

test('placeKey: uncut, ignores case and how an umlaut is typed', () => {
  assert.notEqual(
    placeKey('Greater Munich Metropolitan Area'),
    placeKey('Greater Munich Metropolitan Region'),
  );
  assert.equal(placeKey('KÖLN'), placeKey('Ko\u0308ln, Germany'));
  assert.equal(placeKey(undefined), '');
});

test('markRemote: adds the mark once and leaves the place as written', () => {
  const cases: [string | undefined, string][] = [
    ['Germany', 'Germany (Remote)'],
    ['Munich, Germany', 'Munich, Germany (Remote)'],
    ['Germany (Remote)', 'Germany (Remote)'],
    ['Home Office, Berlin', 'Home Office, Berlin'],
    ['', 'Remote'],
    [undefined, 'Remote'],
  ];
  for (const [place, expected] of cases)
    assert.equal(markRemote(place), expected);
});
