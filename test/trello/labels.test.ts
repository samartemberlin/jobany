import assert from 'node:assert/strict';
import test from 'node:test';
import type { Reply } from '../../src/score/reply.ts';
import {
  languageLabels,
  placeLabels,
  scoreLabel,
} from '../../src/trello/labels.ts';

const places = (location: string | undefined, ...keep: string[]) =>
  placeLabels({ location }, keep).map((l) => l.name);

test('placeLabels: towns of places.keep, and Remote', () => {
  const keep = ['Berlin', 'Remote'];
  assert.deepEqual(places('Berlin, Berlin, Germany', ...keep), ['Berlin']);
  assert.deepEqual(places('Munich', ...keep), []);
  assert.deepEqual(places('Remote - Germany', ...keep), ['Remote']);
  assert.deepEqual(places('Worldwide', ...keep), ['Remote']);
  assert.deepEqual(places('Berlin (Remote)', ...keep), ['Berlin', 'Remote']);
  assert.deepEqual(places('London; Berlin', ...keep), ['Berlin']);
  assert.deepEqual(places('Home Office', 'Berlin'), ['Remote']);
  for (const not of ['Work from office, Berlin', 'Berlin (no remote)'])
    assert.deepEqual(places(not, ...keep), ['Berlin']);
  assert.deepEqual(places('Global City, Taguig', ...keep), []);
  assert.deepEqual(places(undefined, ...keep), []);
  assert.deepEqual(places('', ...keep), []);
});

test('placeLabels: the name as the user wrote it; whole words only', () => {
  assert.deepEqual(places('KOELN', 'Köln'), ['Köln']);
  assert.deepEqual(places('Essenheim', 'Essen'), []);
});

test('placeLabels: countries, ways of working and patterns are no towns', () => {
  const keep = ['Germany', 'EU', 'Anywhere', 'Remote Germany', 're:berlin'];
  assert.deepEqual(places('Berlin, Germany, EU', ...keep), []);
  assert.deepEqual(places('Remote Germany', ...keep), ['Remote']);
});

test('placeLabels: colours', () => {
  assert.deepEqual(placeLabels({ location: 'Berlin, Remote' }, ['Berlin']), [
    { name: 'Berlin', color: 'sky' },
    { name: 'Remote', color: 'blue' },
  ]);
});

const languages = (level: Reply['german']['level'], ...others: string[]) =>
  languageLabels({
    german: { level, quote: null },
    other_languages: others.map((name) => ({ name, quote: null })),
  });

test('languageLabels: the old names and colours', () => {
  const expected = {
    none: ['English OK', 'lime'],
    a2: ['German A2', 'yellow'],
    b1: ['German B1', 'yellow'],
    b2: ['German B2', 'orange'],
    c1: ['German C1+', 'red'],
    native: ['German C1+', 'red'],
  } as const;
  for (const [level, [name, color]] of Object.entries(expected))
    assert.deepEqual(languages(level as keyof typeof expected), [
      { name, color },
    ]);
  assert.deepEqual(languages(null), []);
});

test('languageLabels: other languages, each once; then English alone is not OK', () => {
  assert.deepEqual(languages('none', 'French', 'french'), [
    { name: 'French needed', color: 'red' },
  ]);
  assert.deepEqual(
    languages('b1', 'French', 'Spanish').map((l) => l.name),
    ['German B1', 'French needed', 'Spanish needed'],
  );
  assert.deepEqual(
    languages(null, 'Polish').map((l) => l.name),
    ['Polish needed'],
  );
  assert.deepEqual(
    languages('none', ' ').map((l) => l.name),
    ['English OK'],
  );
});

test('languageLabels: a name from the model is short and on one line', () => {
  const [label] = languages(null, `Fr\nench ${'x'.repeat(100)}`);
  assert.ok(label!.name.startsWith('Fr ench x'));
  assert.ok(label!.name.length < 40);
});

test('scoreLabel: name and colour', () => {
  const colors = Array.from({ length: 11 }, (_, n) => {
    assert.equal(scoreLabel(n).name, `Score ${n}`);
    return scoreLabel(n).color;
  });
  assert.deepEqual(colors, [
    ...Array(4).fill('red'),
    ...Array(3).fill('yellow'),
    ...Array(4).fill('green'),
  ]);
});
