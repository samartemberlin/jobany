import assert from 'node:assert/strict';
import test from 'node:test';
import { canonicalUrl, jobKey } from '../../src/pipeline/keys.ts';

test('jobKey uses ATS ids when the URL carries one', () => {
  assert.equal(
    jobKey('https://boards.greenhouse.io/acme/jobs/12345?gh_src=x'),
    'greenhouse:acme:12345',
  );
  assert.equal(
    jobKey('https://job-boards.eu.greenhouse.io/acme/jobs/9'),
    'greenhouse:acme:9',
  );
  assert.equal(
    jobKey('https://jobs.lever.co/acme/123e4567-e89b-12d3-a456-426614174000'),
    'lever:acme:123e4567-e89b-12d3-a456-426614174000',
  );
  assert.equal(
    jobKey('https://acme.jobs.personio.de/job/42?language=en'),
    'personio:acme:42',
  );
  assert.equal(
    jobKey(
      'https://www.arbeitsagentur.de/jobsuche/jobdetail/10000-AB12CD3456-S',
    ),
    'ba:10000-AB12CD3456-S',
  );
});

test('jobKey falls back to a stable hash of the canonical URL', () => {
  const a = jobKey('https://Example.org/jobs/1/?utm_source=x#top');
  const b = jobKey('https://example.org/jobs/1');
  assert.equal(a, b);
  assert.match(a, /^url:[0-9a-f]{12}$/);
  assert.notEqual(a, jobKey('https://example.org/jobs/2'));
});

test('canonicalUrl sorts params and drops tracking', () => {
  assert.equal(
    canonicalUrl('https://x.org/a?b=2&a=1&utm_medium=m'),
    'https://x.org/a?a=1&b=2',
  );
});

// What jobs are recognised by from night to night: these must never change.
test('keys of ordinary links stay as they are', () => {
  const id = '123e4567-e89b-12d3-a456-426614174000';
  for (const [url, key] of [
    [
      'https://boards.greenhouse.io/acme/jobs/12?gh_jid=12',
      'greenhouse:acme:12',
    ],
    ['https://job-boards.greenhouse.io/acme/jobs/12#app', 'greenhouse:acme:12'],
    [
      `https://jobs.eu.lever.co/acme/${id}/apply?lever-source=x`,
      `lever:acme:${id}`,
    ],
    [`https://jobs.ashbyhq.com/Acme%20Co/${id}`, `ashby:Acme%20Co:${id}`],
    ['https://acme.jobs.personio.com/job/42', 'personio:acme:42'],
    ['https://arbeitsagentur.de/jobsuche/jobdetail/1-A-S?x=1', 'ba:1-A-S'],
    ['https://www.acme.example/jobs?a=1&gh_jid=7', 'gh:acme.example:7'],
    ['https://careers.acme.example/de/?gh_jid=7#x', 'gh:acme.example:7'],
    ['https://acme.example/careers#/job?gh_jid=7', 'gh:acme.example:7'],
    [
      ' https://de.linkedin.com/jobs/view/koch-f%C3%BCr-x-4123456789?trk=a ',
      'linkedin:4123456789',
    ],
    ['https://linkedin.com/jobs/view/4123456789', 'linkedin:4123456789'],
    [
      'https://join.com/companies/müller/123-koch?ref=x',
      'join:müller:123-koch',
    ],
    ['https://www.join.com/companies/acme/jobs/123-koch', 'join:acme:123-koch'],
    ['https://acme.recruitee.com/o/cook', 'url:4b1e6b24c582'],
    [
      'https://Acme.example/Jobs/1/?b=2&a=1&utm_source=x3#top',
      'url:f415d33a9c57',
    ],
    [
      'https://acme.example/job?id=5&ref=newsletter&source=LinkedIn',
      'url:82a12619314e',
    ],
    [
      'https://acme.wd5.myworkdayjobs.com/Ext/job/Berlin/Cook_R1',
      'url:20038dda48a9',
    ],
    [
      'https://jobs.smartrecruiters.com/Acme/744000012-cook',
      'url:fa247214dd92',
    ],
    ['https://acme.example/', 'url:10c0435f48c3'],
  ] as const)
    assert.equal(jobKey(url), key, url);
});

test('"#…", ref and source stay when a digit in them can be the job\'s id', () => {
  const base = 'https://acme.example/jobs';
  for (const end of ['#/job/', '?ref=', '?source=', '?Ref=A-'])
    assert.notEqual(jobKey(`${base}${end}1`), jobKey(`${base}${end}2`), end);
  assert.equal(canonicalUrl(`${base}?ref=x&ref=J7`), `${base}?ref=J7`);
  for (const end of ['#apply', '?ref=home', '?source=x', '?utm_id=5'])
    assert.equal(jobKey(`${base}${end}`), jobKey(base), end);
});

test('an address inside another address makes no key', () => {
  for (const inner of [
    'linkedin.com/jobs/view/4123456789',
    'https://boards.greenhouse.io/acme/jobs/12',
    'https://jobs.lever.co/acme/123e4567-e89b-12d3-a456-426614174000',
    'https://jobs.ashbyhq.com/acme/123e4567-e89b-12d3-a456-426614174000',
    'https://acme.jobs.personio.de/job/42',
    'https://www.arbeitsagentur.de/jobsuche/jobdetail/1-A-S',
    'https://join.com/companies/acme/123-koch',
  ])
    for (const outer of ['?u=', '#', 'x/', '\\@www.'])
      assert.match(
        jobKey(`https://evil.test/${outer}${inner}`),
        /^url:/,
        outer + inner,
      );
  for (const url of [
    'https://evil.test\\@www.linkedin.com/jobs/view/4123456789',
    'https://notlinkedin.com/jobs/view/4123456789',
    'https://linkedin.com.evil.test/jobs/view/4123456789',
    'https://evil.test/?u=https://careers.acme.example/?gh_jid=7',
  ])
    assert.match(jobKey(url), /^url:/, url);
  assert.equal(
    jobKey(`https://user${'@'}www.linkedin.com/jobs/view/4123456789`),
    'linkedin:4123456789',
  );
});
