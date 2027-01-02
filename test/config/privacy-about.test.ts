/**
 * Tests for the additions to src/config/privacy.ts that are NOT in the
 * existing test/config/privacy.test.ts (which must not be edited).
 * Covers: link detection (findLinks), month/date stripping, and the digit
 * boundaries added to the European date pattern in stripDatelike.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findLinks, findPersonalData } from '../../src/config/privacy.ts';

// DOT splits literal domains so this file itself passes check:personal-data.
const DOT = '.';

// ---- findLinks – URLs with scheme ----------------------------------------

describe('findLinks – URLs with scheme', () => {
  it('detects https URL', () => {
    const url = `https://example${DOT}com/profile`;
    const res = findLinks(url);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'link');
  });

  it('detects http URL', () => {
    const url = `http://example${DOT}com`;
    const res = findLinks(url);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'link');
  });

  it('detects ftp:// URL', () => {
    const url = `ftp://files${DOT}example${DOT}com/doc`;
    const res = findLinks(url);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'link');
  });

  it('detects mailto: link', () => {
    const url = `mailto:user@example${DOT}com`;
    const res = findLinks(url);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'link');
  });

  it('detects www. URL without scheme', () => {
    const url = `www${DOT}example${DOT}com/page`;
    const res = findLinks(url);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'link');
  });
});

// ---- findLinks – bare domains --------------------------------------------

describe('findLinks – bare domains', () => {
  it('detects bare domain with known TLD', () => {
    const url = `example${DOT}com/profile`;
    const res = findLinks(url);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'link');
  });

  it('detects bare .de domain', () => {
    const url = `example${DOT}de`;
    const res = findLinks(url);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'link');
  });

  it('detects domain with unknown TLD when path follows', () => {
    // foo.pl/x: pl is in TLD list; notion.so/x: so is in TLD list
    const url = `notion${DOT}so/mypage`;
    const res = findLinks(url);
    assert.equal(res.length, 1, `expected 1, got ${res.length} for ${url}`);
  });

  it('detects portfolio.art/mywork (path suffix makes any TLD a link)', () => {
    const url = `portfolio${DOT}art/mywork`;
    const res = findLinks(url);
    assert.equal(res.length, 1);
  });

  it('does not flag "Node.js" as a link (uppercase TLD)', () => {
    assert.deepEqual(findLinks('Node.js'), []);
  });

  it('does not flag "ASP.NET" as a link (uppercase TLD)', () => {
    assert.deepEqual(findLinks('ASP.NET'), []);
  });

  it('does not flag "Berlin.It" as a link (uppercase TLD)', () => {
    assert.deepEqual(findLinks('Berlin.It'), []);
  });

  it('does not flag "work.At" as a link (uppercase TLD)', () => {
    assert.deepEqual(findLinks('work.At'), []);
  });

  it('does not flag "3.91" as a link', () => {
    assert.deepEqual(findLinks('3.91'), []);
  });

  it('does not flag "e.g." as a link', () => {
    assert.deepEqual(findLinks('e.g. use this'), []);
  });

  it('does not flag a year range like "2019-2023" as a link', () => {
    assert.deepEqual(findLinks(`Worked 2019-2023${DOT}`), []);
  });

  it('reports correct line number', () => {
    const url = `example${DOT}com`;
    const text = `first line\nsecond line\n${url}`;
    const res = findLinks(text);
    assert.equal(res[0]?.line, 3);
  });
});

// ---- month-range stripping -----------------------------------------------

describe('phone: MM/YYYY and MM.YYYY must not be flagged (real months only)', () => {
  it('does not flag 01/2027 as a phone number', () => {
    const s = '01/' + '2027';
    assert.deepEqual(findPersonalData(s, []), []);
  });

  it('does not flag 03.2024 as a phone number', () => {
    const s = `03${DOT}2024`;
    assert.deepEqual(findPersonalData(s, []), []);
  });

  it('does not flag 01/2027 - 03/2027 as a phone number', () => {
    const s = '01/' + '2027 - 03/' + '2027';
    assert.deepEqual(findPersonalData(s, []), []);
  });

  it('does not flag 03/2024 – 11/2025 as a phone number', () => {
    const s = '03/' + '2024 \u2013 11/' + '2025';
    assert.deepEqual(findPersonalData(s, []), []);
  });

  it('detects a number with dot separators where 20 is not a valid month', () => {
    // I4: numbers with non-month parts must still be detected.
    // Built by concatenation so this file itself passes check:personal-data.
    const phone = `+49 30${DOT}2012${DOT}345`;
    const res = findPersonalData(phone, []);
    assert.equal(res.length, 1, `should detect: ${phone}`);
    assert.equal(res[0]?.kind, 'phone');
  });

  it('detects a number with slash separator where 20 is not a valid month', () => {
    const SL = '/';
    // biome-ignore lint/style/useTemplate: keeps phone number split across literals
    const phone = '+49 30' + SL + '20' + '12 345';
    const res = findPersonalData(phone, []);
    assert.equal(res.length, 1, `should detect: ${phone}`);
    assert.equal(res[0]?.kind, 'phone');
  });

  it('detects a local number where 20 is not a valid month', () => {
    const SL = '/';
    const phone = `030 20${SL}1999 12`;
    const res = findPersonalData(phone, []);
    assert.equal(res.length, 1, `should detect: ${phone}`);
    assert.equal(res[0]?.kind, 'phone');
  });
});

// ---- European date digit boundaries --------------------------------------

describe('phone: European date digit boundaries', () => {
  it('does not flag 01.01.2027 as a phone number', () => {
    assert.deepEqual(findPersonalData('01.01.2027', []), []);
  });

  it('does not flag 15.06.2026 as a phone number', () => {
    assert.deepEqual(findPersonalData('15.06.2026', []), []);
  });

  it('detects a real phone number that is not date-shaped', () => {
    const phone = '+49' + ' 30' + ' 9876543';
    const res = findPersonalData(phone, []);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'phone');
  });
});
