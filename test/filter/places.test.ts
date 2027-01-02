import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { judge } from '../../src/filter/judge.ts';
import { placeFinder } from '../../src/filter/places.ts';
import { filters, job } from './helpers.ts';

type Lists = { keep?: string[]; drop?: string[] };
const place = (location: string | undefined, places: Lists) =>
  judge(job({ location }), filters({ places }));

function kept(name: string, places: Lists, locations: string[]): void {
  for (const location of locations)
    it(`keeps ${JSON.stringify(location)}: ${name}`, () =>
      assert.equal(place(location, places).rule, null));
}

/** `matched` is what the evidence shows; '' as phrase means that nothing of `keep` was found. */
function dropped(
  name: string,
  places: Lists,
  cases: [location: string, phrase: string, matched: string][],
): void {
  for (const [location, phrase, matched] of cases)
    it(`drops ${JSON.stringify(location)}: ${name}`, () => {
      const { rule, evidence } = place(location, places);
      assert.equal(rule, 'PLACE');
      assert.deepEqual(evidence, { field: 'location', phrase, matched });
    });
}

describe('places.keep', () => {
  const keep = ['Germany', 'Deutschland', 'Berlin', 'Remote (EU)'];
  kept('on the list', { keep }, ['Berlin, Germany', 'Remote (EU)', 'BERLIN']);
  dropped('not on the list', { keep }, [
    ['Zürich, Switzerland', '', 'Zürich, Switzerland'],
  ]);
  dropped('whole words only', { keep: ['EU'] }, [['Neubrück', '', 'Neubrück']]);
  kept('an empty list means anywhere', { keep: [] }, ['Tokyo', 'Remote']);
  kept('either spelling', { keep: ['Köln', 'Duesseldorf'] }, [
    'Koeln',
    'Düsseldorf',
    'Du\u0308sseldorf',
  ]);
  kept('a pattern', { keep: ['re:^berlin\\b'] }, [
    'Berlin Mitte',
    'Hamburg | Berlin',
    'Hamburg; Berlin',
  ]);
  kept('a pattern for the end', { keep: ['re:berlin$'] }, ['Berlin | Hamburg']);
  kept('a pattern for a way to work', { keep: ['re:^remote$'] }, [
    'Hamburg / Remote',
  ]);
  kept('a phrase across places', { keep: ['Berlin / Potsdam'] }, [
    'Berlin / Potsdam',
  ]);
  kept('hidden characters', { keep: ['Berlin', 'New York'] }, [
    'Ber\u00adlin',
    'New\u00a0\u00a0York',
    'Hamburg,\u200bBerlin',
  ]);

  it('a missing or blank location passes', () => {
    for (const location of [undefined, '', '  '])
      assert.equal(place(location, { keep, drop: ['US'] }).rule, null);
  });

  kept('only a placeholder', { keep: ['Berlin'], drop: ['re:location'] }, [
    '-',
    '/ ; |',
    'n/a',
    'N.A.',
    'Unknown',
    'unbekannt',
    'Multiple Locations',
    'verschiedene Standorte',
    '3 locations',
    '(TBD)',
  ]);
  dropped('more than a placeholder', { keep: ['Berlin'] }, [
    ['3 locations in France', '', '3 locations in France'],
    ['Unknown City', '', 'Unknown City'],
  ]);

  it('the phrase that keeps the job is the one of the wanted place', () => {
    const lists = { keep: ['Germany', 'Berlin'], drop: ['Munich'] };
    assert.deepEqual(place('Munich, Germany | Berlin', lists).passed, [
      'place "Berlin"',
    ]);
  });

  it('the phrase that keeps the job is told', () => {
    assert.deepEqual(place('Berlin, Germany', { keep }).passed, [
      'place "Germany"',
    ]);
    assert.deepEqual(place(undefined, { keep }).passed, []);
  });
});

describe('places.drop', () => {
  dropped('on the list', { keep: ['Germany'], drop: ['Munich'] }, [
    ['Munich, Germany', 'Munich', 'Munich'],
  ]);
  kept('bare Remote', { keep: ['Remote'], drop: ['United States'] }, [
    'Remote',
  ]);
  dropped('a region of Remote', { keep: ['Remote'], drop: ['united states'] }, [
    ['Remote, United States', 'united states', 'United States'],
  ]);
  kept('whole words only', { drop: ['US'] }, ['Austin', 'Belarus']);
  dropped('either spelling', { drop: ['München'] }, [
    ['Muenchen', 'München', 'Muenchen'],
  ]);
  dropped('a pattern', { drop: ['re:\\bUSA?\\b'] }, [
    ['Remote (us)', 're:\\bUSA?\\b', 'us'],
  ]);
  dropped('a pattern for one place', { drop: ['re:^US$'] }, [
    ['Remote | US', 're:^US$', 'US'],
  ]);
  dropped('a phrase across places', { keep: ['Oslo'], drop: ['Ulm / Bonn'] }, [
    ['Ulm / Bonn', 'Ulm / Bonn', 'Ulm / Bonn'],
  ]);
});

describe('several places in one location', () => {
  const drop = ['London', 'UK', 'US', 'Munich'];
  kept(
    'one of them is wanted',
    { keep: ['Berlin', 'Germany', 'Europe', 'Remote'], drop },
    [
      'Berlin · Germany · Munich · London · UK',
      'London, UK; Berlin, Germany',
      'London / Berlin',
      'London | Berlin',
      'UK • Berlin',
      'Munich, Berlin',
      'London, Munich, Berlin',
      'Munich or Berlin',
      'München und Berlin',
      'Munich & Berlin',
      'Munich - Berlin',
      'London, Munich or Berlin',
      'Remote - Germany, Austria, UK or Turkey',
      'Berlin, Munich, Germany',
      'US · London, Berlin',
    ],
  );
  dropped(
    'none of them is wanted',
    { keep: ['Berlin', 'Remote', 'Home office'], drop },
    [
      ['Remote · US', 'US', 'US'],
      ['US; Home office', 'US', 'US'],
      ['London · Munich', 'London', 'London'],
      ['London, UK', 'London', 'London'],
      ['Remote - US', 'US', 'US'],
      ['London · Lisbon', 'London', 'London'],
      ['Munich, London', 'London', 'London'],
      ['Remote, US', 'US', 'US'],
    ],
  );
  kept('anywhere, and one is not dropped', { drop: ['London'] }, [
    'London · Lisbon',
  ]);
  dropped(
    'neither how one works nor the country of a dropped city counts',
    {
      keep: ['Berlin', 'Germany', 'Deutschland', 'Remote', 'Hybrid'],
      drop: ['Munich', 'München', 'London', 'US'],
    },
    [
      ['Munich · Germany', 'Munich', 'Munich'],
      ['Munich, Germany', 'Munich', 'Munich'],
      ['Munich, Germany, Remote', 'Munich', 'Munich'],
      ['Munich, Germany (Hybrid)', 'Munich', 'Munich'],
      ['Munich, Germany (On-site)', 'Munich', 'Munich'],
      ['Munich - Germany', 'Munich', 'Munich'],
      ['London, UK, Remote possible', 'London', 'London'],
      ['US, Remote-friendly', 'US', 'US'],
      ['US, partially remote', 'US', 'US'],
      ['München · Deutschland', 'München', 'München'],
      ['US · Fully Remote', 'US', 'US'],
      ['100% Remote | US', 'US', 'US'],
      ['US / Remote-first', 'US', 'US'],
      ['Remote job · US', 'US', 'US'],
      ['US · Hybrid', 'US', 'US'],
      ['London · On-site', 'London', 'London'],
    ],
  );
  dropped('the same with an empty keep', { drop: ['London'] }, [
    ['London · United Kingdom', 'London', 'London'],
  ]);
  kept(
    'a country that is a place of its own counts',
    { keep: ['Berlin', 'Germany'], drop: ['Munich'] },
    [
      'Munich · Germany · Berlin',
      'Germany · Munich',
      'Munich · Germany; Berlin · Germany',
      'Munich; Germany',
      'Munich · Hamburg · Germany',
    ],
  );
  kept(
    'a country after a dropped country counts',
    {
      keep: ['Germany', 'Europe', 'Remote'],
      drop: ['US', 'United States', 'UK', 'United Kingdom'],
    },
    [
      'US · Germany',
      'UK / Germany',
      'US | Europe',
      'United Kingdom · Germany',
      'United States · Germany · Remote',
    ],
  );
});

it('names the listed place that keeps the job', () => {
  const find = placeFinder({
    keep: ['Berlin', 'Remote', 'Germany'],
    drop: ['Munich'],
  });
  for (const [location, expected] of [
    ['Hamburg; Berlin', 'Berlin'],
    ['Hamburg, Berlin', 'Berlin'],
    ['London, Munich or Berlin', 'Berlin'],
    ['Hamburg | Berlin Mitte', 'Berlin Mitte'],
    ['Berlin (Remote)', 'Berlin (Remote)'],
    ['France; Germany', 'Germany'],
    ['', null],
    ['Munich', null],
  ] as const)
    assert.equal(find(location), expected, location);
  const anywhere = placeFinder({ keep: [], drop: ['Munich'] });
  assert.equal(anywhere('Munich; Hamburg'), 'Hamburg');
});
