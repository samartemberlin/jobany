// The example filters.yml of the spec, and what is known about wrong drops.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadConfig } from '../../src/config/load.ts';
import { judge } from '../../src/filter/judge.ts';
import type { Job } from '../../src/pipeline/keys.ts';
import { job } from './helpers.ts';

const dir = new URL('../fixtures/config', import.meta.url).pathname;
const { filters } = loadConfig(dir);
const check = (data: Partial<Job>, config = filters) =>
  judge(job(data), config);
const YEARS = 'Mindestens 5 Jahre einschlägige Berufserfahrung';

describe('the example filters', () => {
  const cases: [Partial<Job>, string | null][] = [
    [{ title: 'Projektassistenz Veranstaltungen' }, null],
    [{ title: 'Event assistant to the engineer' }, null],
    [{ title: 'Event Engineer' }, 'TECHNICAL'],
    [{ title: 'Eventsoftwareentwickler' }, 'TECHNICAL'],
    [{ title: 'Werkstudent Event' }, 'STUDENT_ONLY'],
    [{ title: 'Working Student Engineer' }, 'STUDENT_ONLY'],
    [{ title: 'Senior Sales Lead' }, 'NO_WANTED_WORD'],
    [{ title: 'Event Manager', jd: YEARS }, 'FIVE_YEARS'],
    [{ title: 'Event Manager', jd: 'Degree in engineering' }, null],
    [{ title: 'Event Manager', location: 'Remote, UK only' }, 'PLACE'],
    [{ title: 'Event Manager', location: 'Hamburg' }, 'PLACE'],
    [{ title: 'Event Manager', location: 'Berlin' }, null],
  ];
  for (const [data, rule] of cases)
    it(`${Object.values(data).join(' | ')}: ${rule ?? 'kept'}`, () =>
      assert.equal(check(data).rule, rule));

  it('gives the profile', () => {
    assert.equal(check({ title: 'Books Assistant' }).profile, 'Publishing');
    assert.equal(check({ title: 'Festivalhilfe' }).profile, 'Events');
  });
});

describe('no rule beyond those in the file', () => {
  const open = { ...filters, want: [] };
  for (const title of [
    'Projektassistenz',
    'Senior Sales Lead',
    'assistant to the engineer',
    'Chief of Staff',
    'Leitung Kultur',
    'Marketing Trainee',
  ])
    it(`${title} is kept`, () =>
      assert.equal(check({ title }, open).rule, null));

  it('Senior Sales Lead is dropped once a rule names it', () => {
    const rule = { id: 'SENIOR', title: ['senior'], why: 'too senior' };
    const { rule: id } = check(
      { title: 'Senior Sales Lead' },
      { ...open, drop: [...open.drop, rule] },
    );
    assert.equal(id, 'SENIOR');
  });

  it('languages, degrees and work permits in a posting are left to the score', () => {
    const jd =
      'Deutsch C2. Degree required. 3+ years. You lead a project. Authorized to work in the US.';
    assert.equal(check({ jd }, open).rule, null);
  });
});
