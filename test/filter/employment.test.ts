import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normEmployment } from '../../src/filter/employment.ts';
import { judge } from '../../src/filter/judge.ts';
import { filters, job, ruleFor } from './helpers.ts';

describe('normEmployment', () => {
  const cases: Record<string, string[]> = {
    full_time: ['FULL_TIME', 'full-time', 'Full', 'Vollzeit'],
    part_time: ['PART_TIME', 'part time', 'Teilzeit', 'Teilzeit, Teilzeit'],
    contract: ['Werkvertrag', 'contractor', 'CONTRACT'],
    internship: [
      'INTERN',
      'intern',
      'Internship',
      'Praktikum',
      'paid internships',
      'Praktikum / Internship',
      'INTERN,',
      'full-time internship',
    ],
    temporary: ['befristet', 'Befristet', 'fixed-term', 'Fixed term'],
    freelance: ['freelance', 'freiberuflich'],
  };
  for (const [type, all] of Object.entries(cases))
    for (const raw of all)
      it(`${raw} is ${type}`, () => assert.equal(normEmployment(raw), type));

  for (const raw of [
    undefined,
    '',
    'something_else',
    'unbefristet',
    'Vollzeit, Teilzeit',
    'Vollzeit/Teilzeit',
    'Vollzeit Teilzeit',
    'Vollzeit oder Teilzeit',
    'FULL_TIME, INTERN',
    'part-time; internship',
    'Permanent, Internship',
    'Festanstellung, Praktikum',
    'Employee / Intern',
    'OTHER, INTERN',
    'OTHER|INTERN',
    'Full-time or internship',
    'FULL_TIME_OR_INTERN',
    'Festanstellung oder Praktikum',
    'Trainee and intern',
    'Ausbildung und Praktikum',
    'Full-time & Internship',
    'Vollzeit + Praktikum',
    'Festanstellung · Praktikum',
    'Festanstellung • Praktikum',
    'Festanstellung bzw. Praktikum',
    ',',
    'International',
    'internal',
  ])
    it(`${raw} is unknown`, () => assert.equal(normEmployment(raw), null));
});

describe('employment.drop', () => {
  const config = { employment: { drop: ['internship', 'part_time'] } };

  it('drops a type on the list and shows the wording of the source', () => {
    const verdict = judge(
      job({ employment_type: 'Praktikum' }),
      filters(config),
    );
    assert.equal(verdict.rule, 'EMPLOYMENT');
    assert.deepEqual(verdict.evidence, {
      field: 'employment',
      phrase: 'internship',
      matched: 'Praktikum',
    });
  });

  it('keeps other types, a missing one, an unknown one and several at once', () => {
    for (const employment_type of [
      'FULL_TIME',
      undefined,
      ' ',
      'whatever',
      'Vollzeit, Teilzeit',
    ])
      assert.equal(ruleFor({ employment_type }, config), null);
  });

  it('keeps everything if the list is empty', () => {
    assert.equal(ruleFor({ employment_type: 'Praktikum' }, {}), null);
  });
});
