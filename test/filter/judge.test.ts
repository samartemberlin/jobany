import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { judge } from '../../src/filter/judge.ts';
import type { Job } from '../../src/pipeline/keys.ts';
import { filters, job, ruleFor } from './helpers.ts';

const why = 'x';
const NFD = (s: string) => s.normalize('NFD');
/** Is a job with this title dropped by a rule on these title phrases? */
const drops = (title: string, ...phrases: string[]) =>
  ruleFor({ title }, { drop: [{ id: 'A', title: phrases, why }] }) === 'A';
const wants = (title: string, ...phrases: string[]) =>
  ruleFor({ title }, { want: [{ profile: 'P', title: phrases }] }) === null;
const saves = (title: string, ...unless: string[]) =>
  ruleFor({ title }, { drop: [{ id: 'A', title: ['re:.$'], unless, why }] }) ===
  null;

describe('order', () => {
  const all = filters({
    places: { drop: ['London'] },
    employment: { drop: ['internship'] },
    drop: [
      { id: 'FIRST', company: ['Acme'], why: 'first reason' },
      { id: 'SECOND', title: ['manager'], why: 'second reason' },
    ],
    want: [{ profile: 'P', title: ['designer'] }],
  });
  const bad: Job = job({ location: 'London', employment_type: 'Internship' });

  it('is places, employment, drop rules from top to bottom, want', () => {
    const steps: [string, Partial<Job>][] = [
      ['PLACE', {}],
      ['EMPLOYMENT', { location: 'Berlin' }],
      ['FIRST', { employment_type: 'full-time' }],
      ['SECOND', { company: 'Other' }],
      ['NO_WANTED_WORD', { title: 'Cook' }],
    ];
    let current = bad;
    for (const [rule, repair] of steps) {
      current = { ...current, ...repair };
      assert.equal(judge(current, all).rule, rule);
    }
    assert.equal(judge({ ...current, title: 'Designer' }, all).rule, null);
  });

  it('a dropped job tells the rule, the words and why', () => {
    assert.deepEqual(judge(job(), all), {
      rule: 'FIRST',
      evidence: { field: 'company', phrase: 'Acme', matched: 'Acme' },
      why: 'first reason',
      profile: null,
      passed: [],
    });
    assert.deepEqual(judge(job({ company: 'B', title: 'Cook' }), all), {
      rule: 'NO_WANTED_WORD',
      evidence: { field: 'title', phrase: '', matched: 'Cook' },
      why: null,
      profile: null,
      passed: [],
    });
  });

  it('a dropped job does not tell what it passed before', () => {
    const config = filters({
      places: { keep: ['Berlin'] },
      drop: [{ id: 'A', title: ['event'], why }],
    });
    assert.deepEqual(judge(job({ location: 'Berlin' }), config).passed, []);
  });

  it('the first phrase of a rule that matches is the evidence', () => {
    const config = filters({
      drop: [{ id: 'A', title: ['cook', 'MANAGER', 'event'], why }],
    });
    assert.deepEqual(judge(job(), config).evidence, {
      field: 'title',
      phrase: 'MANAGER',
      matched: 'Manager',
    });
  });
});

describe('what a drop rule looks at', () => {
  const rule = (field: string, phrase: string) => ({
    drop: [{ id: 'A', [field]: [phrase], why }],
  });

  it('title: not the posting, company or employment type', () => {
    const other = { company: 'sales', jd: 'sales', employment_type: 'sales' };
    assert.equal(ruleFor(other, rule('title', 'sales')), null);
    assert.equal(ruleFor({ title: 'Sales' }, rule('title', 'sales')), 'A');
  });

  it('company: nothing else', () => {
    const other = { title: 'sales', jd: 'sales', employment_type: 'sales' };
    assert.equal(ruleFor(other, rule('company', 'sales')), null);
    assert.equal(ruleFor({ company: 'Sales AG' }, rule('company', 'ag')), 'A');
  });

  it('employment: the wording of the source, nothing else', () => {
    const config = rule('employment', 'working student');
    const employment_type = 'Working Student, paid';
    assert.equal(ruleFor({ employment_type }, config), 'A');
    assert.equal(ruleFor({ title: 'working student' }, config), null);
    assert.equal(ruleFor({ employment_type: 'FULL_TIME' }, config), null);
  });

  it('employment: "_" counts as a space, the evidence is the original', () => {
    const employment_type = 'Paid WORKING_STUDENT';
    for (const phrase of ['working student', 're:working_student']) {
      const config = filters(rule('employment', phrase));
      assert.deepEqual(judge(job({ employment_type }), config).evidence, {
        field: 'employment',
        phrase,
        matched: 'WORKING_STUDENT',
      });
    }
  });

  it('text: title and posting, but only once there is a posting', () => {
    const config = rule('text', 'unpaid');
    const title = 'Unpaid helper';
    for (const jd of [undefined, '', ' \n'])
      assert.equal(ruleFor({ title, jd }, config), null);
    assert.equal(ruleFor({ title, jd: 'Hello' }, config), 'A');
    assert.equal(ruleFor({ jd: 'An unpaid role' }, config), 'A');
    assert.equal(ruleFor({ jd: 'A paid role' }, config), null);
    assert.equal(ruleFor({ jd: 'x', company: 'unpaid' }, config), null);
  });

  it('text: a phrase does not run from the title into the posting', () => {
    const posting = { title: 'Working', jd: 'student' };
    assert.equal(ruleFor(posting, rule('text', 'working student')), null);
  });

  it('text: skipped rules do not stop later ones', () => {
    const config = {
      drop: [
        { id: 'A', text: ['event'], why },
        { id: 'B', title: ['event'], why },
      ],
    };
    assert.equal(ruleFor({}, config), 'B');
    assert.equal(ruleFor({ jd: 'x' }, config), 'A');
  });
});

describe('matching', () => {
  it('want and unless match inside words', () => {
    for (const matches of [wants, saves]) {
      assert.ok(matches('Projektassistenz', 'assistenz'));
      assert.ok(matches('Artist', 'arti'));
      assert.ok(!matches('Cook', 'assistenz'));
    }
  });

  it('phrases under 4 letters are whole words there', () => {
    for (const matches of [wants, saves]) {
      assert.ok(!matches('Artist', 'art'));
      assert.ok(!matches('Artist', ' art '));
      assert.ok(matches('Art-Director', 'art'));
      assert.ok(matches('Art-Director', ' art '));
      assert.ok(matches('Junior PR (m/w/d)', 'pr'));
    }
  });

  it('drop matches whole words only', () => {
    assert.ok(drops('Sales Engineer', 'engineer'));
    assert.ok(!drops('Engineering Assistant', 'engineer'));
    assert.ok(!drops('Softwareentwickler', 'entwickler'));
    assert.ok(drops('C++ Developer', 'c++'));
  });

  it('a hyphen in the title counts as a space too in want and unless', () => {
    for (const matches of [wants, saves])
      for (const phrase of ['event manager', 'event-manager', 're:event man'])
        assert.ok(matches('Event-Manager', phrase), phrase);
    assert.ok(!drops('Event-Manager', 'event manager'));
  });

  it('every kind of dash is the same', () => {
    assert.ok(drops('Co–Lead Events', 'co-lead'));
    assert.ok(drops('Co-Lead Events', 'co‑lead'));
    const config = filters({ drop: [{ id: 'A', title: ['co-lead'], why }] });
    const { evidence } = judge(job({ title: 'Co–Lead Events' }), config);
    assert.equal(evidence?.matched, 'Co–Lead');
  });

  it('re: matches anywhere and ignores case', () => {
    assert.ok(drops('Softwareentwickler', 're:ENTWICKLER'));
    assert.ok(wants('Bookshop', 're:^book'));
    assert.ok(!wants('Ebook', 're:\\bbooks?\\b'));
    assert.ok(saves('Cook', 're:COO'));
  });

  it('re: has ^ and $ at each line', () => {
    const config = { drop: [{ id: 'A', text: ['re:^unpaid$'], why }] };
    assert.equal(ruleFor({ jd: 'Pay:\nUnpaid\nBerlin' }, config), 'A');
    assert.equal(ruleFor({ jd: 'Not unpaid' }, config), null);
  });

  it('a second job gets the same answer from a pattern', () => {
    const config = filters({ drop: [{ id: 'A', title: ['re:event'], why }] });
    for (let i = 0; i < 3; i++) assert.equal(judge(job(), config).rule, 'A');
  });

  it('unless saves from its own rule only, and looks at the title only', () => {
    const config = {
      drop: [
        { id: 'A', title: ['engineer'], unless: ['assistant'], why },
        { id: 'B', title: ['engineer'], why },
      ],
    };
    assert.equal(ruleFor({ title: 'Assistant engineer' }, config), 'B');
    const jd = 'assistant';
    assert.equal(ruleFor({ title: 'Engineer', jd }, config), 'A');
    const onText = {
      drop: [{ id: 'A', text: ['sql'], unless: ['event'], why }],
    };
    assert.equal(ruleFor({ jd: 'SQL' }, onText), null);
    assert.equal(ruleFor({ title: 'Cook', jd: 'SQL, event' }, onText), 'A');
  });
});

describe('spelling', () => {
  const ways = ['Bürokraft', NFD('Bürokraft'), 'Buerokraft', 'BÜROKRAFT'];

  it('composed, decomposed and ue umlauts are the same, in phrases and jobs', () => {
    for (const phrase of ways)
      for (const word of ways)
        for (const matches of [drops, wants, saves])
          assert.ok(matches(`Nette ${word} gesucht`, phrase), word + phrase);
  });

  it('ß and ss are the same', () => {
    assert.ok(drops('Außendienst', 'aussendienst'));
    assert.ok(drops('Aussendienst', 'außendienst'));
  });

  it('patterns match both forms of an umlaut', () => {
    for (const phrase of ['re:b[üu]ro', NFD('re:büro')])
      for (const title of ['Bürohilfe', NFD('Bürohilfe')])
        assert.ok(drops(title, phrase));
    const config = { drop: [{ id: 'A', text: ['re:für'], why }] };
    assert.equal(ruleFor({ jd: NFD('für') }, config), 'A');
  });

  it('"ue" without an umlaut is not "u"', () => {
    assert.ok(!wants('Neubau', 'neue'));
    assert.ok(!drops('Neu', 'neue'));
  });

  it('the evidence is the whole word as it stands in the job', () => {
    const config = filters({ drop: [{ id: 'A', title: ['Menue'], why }] });
    for (const title of ['Das Menü', NFD('Das Menü')])
      assert.equal(judge(job({ title }), config).evidence?.matched, 'Menü');
  });

  it('invisible characters in a posting do not hide a word', () => {
    const rule = { id: 'R', why: 'x', text: ['eventmanager', 're:^B2$'] };
    for (const jd of [
      'a\nEvent\u00admanager',
      'a Event\u200dmanager b',
      'a\u200bEventmanager',
      'a\nB\u00ad2\nc',
    ])
      assert.equal(judge(job({ jd }), filters({ drop: [rule] })).rule, 'R', jd);
  });

  it('invisible characters and extra spaces do not hide a word', () => {
    assert.ok(wants('Event\u200bManager', 'event manager'));
    const config = (field: string, phrase: string) => ({
      drop: [{ id: 'A', [field]: [phrase], why }],
    });
    const company = 'Ac\u00adme \u00a0 Staff';
    assert.equal(ruleFor({ company }, config('company', 'acme staff')), 'A');
    const employment_type = 'Working\u00a0 stu\u00addent';
    const student = config('employment', 'working student');
    assert.equal(ruleFor({ employment_type }, student), 'A');
    assert.ok(wants('Veran\u00adstaltung', 'veranstaltung'));
    assert.ok(wants('Event \u00a0 Manager', 'event manager'));
  });
});

describe('want', () => {
  const want = [
    { profile: 'Events', title: ['festival', 'event'] },
    { profile: 'Books', title: ['editor', 'event'] },
  ];
  const profileOf = (title: string) =>
    judge(job({ title }), filters({ want })).profile;

  it('the profile is the first group that matches', () => {
    assert.equal(profileOf('Event Editor'), 'Events');
    assert.equal(profileOf('Editor'), 'Books');
  });

  it('a kept job tells what spoke for it', () => {
    const config = filters({ places: { keep: ['Berlin'] }, want });
    assert.deepEqual(judge(job({ location: 'Berlin' }), config), {
      rule: null,
      evidence: null,
      why: null,
      profile: 'Events',
      passed: ['place "Berlin"', 'title "event"'],
    });
  });

  it('a posting does not replace a wanted title', () => {
    const wanted = ruleFor({ title: 'Cook', jd: 'event' }, { want });
    assert.equal(wanted, 'NO_WANTED_WORD');
  });

  it('without groups every title passes, without a profile', () => {
    const verdict = judge(job({ title: 'Anything' }), filters({}));
    assert.deepEqual(verdict, {
      rule: null,
      evidence: null,
      why: null,
      profile: null,
      passed: [],
    });
  });

  it('a blank title is unknown and passes', () => {
    assert.equal(ruleFor({ title: ' ' }, { want }), null);
  });

  it('a blank title could hold an unless word, so such a rule is skipped', () => {
    const rule = { id: 'A', company: ['acme'], why };
    const unless = ['assistant'];
    assert.equal(ruleFor({ title: '' }, { drop: [rule] }), 'A');
    assert.equal(ruleFor({ title: '' }, { drop: [{ ...rule, unless }] }), null);
  });
});

describe('plain code', () => {
  it('changes neither the job nor the filters', () => {
    const data = job({ title: NFD('Büro  Event'), jd: 'x', location: 'A;B' });
    const config = filters({
      places: { keep: ['A'] },
      want: [{ profile: 'P', title: [' event '] }],
    });
    const before = structuredClone([data, config]);
    judge(data, config);
    assert.deepEqual([data, config], before);
  });

  it('different filters do not share their prepared rules', () => {
    assert.ok(drops('Cook', 'cook'));
    assert.ok(!drops('Cook', 'waiter'));
  });

  it('imports only config and the two helpers, so nothing reaches the network', () => {
    const allowed = [
      '../config/rules-check.ts',
      '../config/schema.ts',
      '../pipeline/keys.ts',
      '../pipeline/match.ts',
    ];
    const dir = new URL('../../src/filter/', import.meta.url);
    for (const file of readdirSync(dir)) {
      const source = readFileSync(new URL(file, dir), 'utf8');
      assert.doesNotMatch(source, /\bfetch\(|\bimport\(/, file);
      for (const [, from] of source.matchAll(/(?:from|import) '([^']+)'/g))
        assert.ok(from.startsWith('./') || allowed.includes(from), from);
    }
  });
});
