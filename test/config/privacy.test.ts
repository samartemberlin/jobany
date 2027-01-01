import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findPersonalData, isPhone } from '../../src/config/privacy.ts';

// Strings built by concatenation so this file itself passes check:personal-data.
const AT = '@';
const DOT = '.';

describe('findPersonalData – email', () => {
  it('detects an ordinary address at a real-looking domain', () => {
    const email = `jane${AT}contoso${DOT}de`;
    const res = findPersonalData(`Contact: ${email}`, []);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'email');
    assert.equal(res[0]?.match, email);
  });

  it('does not flag action refs like actions/checkout@<sha>', () => {
    const text = `uses: actions/checkout${AT}3d3c42e5aac5ba805825da76410c181273ba90b1`;
    assert.deepEqual(findPersonalData(text, []), []);
  });

  it('does not flag tool version refs like zizmor@1.34.0', () => {
    const text = `zizmor${AT}1.34.0`;
    assert.deepEqual(findPersonalData(text, []), []);
  });

  it('does not flag address with trailing sentence period', () => {
    // allow list has example.com; tested with matching allow pattern inline.
    const allow = [
      new RegExp(`[\\w.%+-]+${AT}example\\.com(?!\\.?[\\w-])`, 'gu'),
    ];
    const text = `Write to a${AT}example${DOT}com.`;
    assert.deepEqual(findPersonalData(text, allow), []);
  });

  it(`detects x${AT}example${DOT}com${DOT}evil${DOT}org even when example${DOT}com is allowed`, () => {
    const allow = [
      new RegExp(`[\\w.%+-]+${AT}example\\.com(?!\\.?[\\w-])`, 'gu'),
    ];
    const text = `x${AT}example${DOT}com${DOT}evil${DOT}org`;
    const res = findPersonalData(text, allow);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'email');
  });
});

describe('findPersonalData – phone', () => {
  it('detects a German phone number with country code', () => {
    const phone = '+49' + ' 30' + ' 1234567';
    const res = findPersonalData(phone, []);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'phone');
  });

  it('detects a German phone number with slash separator', () => {
    const phone = '030' + ' / 1' + '23 45 67';
    const res = findPersonalData(phone, []);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'phone');
  });

  it('detects a compact mobile number starting with 0', () => {
    const phone = '0170' + '1234567';
    const res = findPersonalData(phone, []);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'phone');
  });

  it('detects an 11-digit number starting with 0', () => {
    const phone = '030' + '12345678';
    const res = findPersonalData(phone, []);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'phone');
  });

  it('detects a number with dot separators starting with 0', () => {
    const phone = `030${DOT}123${DOT}45${DOT}67`;
    const res = findPersonalData(phone, []);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'phone');
  });

  it('detects a number with dot separators starting with +', () => {
    const phone = `+49${DOT}30${DOT}1234567`;
    const res = findPersonalData(phone, []);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'phone');
  });

  it(`detects ${'030' + ' 123' + ' 456'}`, () => {
    const phone = '030' + ' 123' + ' 456';
    const res = findPersonalData(phone, []);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'phone');
  });

  it(`detects ${'040' + ' 123' + ' 456 789'}`, () => {
    const phone = '040' + ' 123' + ' 456 789';
    const res = findPersonalData(phone, []);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'phone');
  });

  it(`detects ${'0170' + '/12/' + '34567'}`, () => {
    const phone = '0170' + '/12/' + '34567';
    const res = findPersonalData(phone, []);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'phone');
  });

  it(`detects ${'0170' + '-12-34-' + '567'}`, () => {
    const phone = '0170' + '-12-34-' + '567';
    const res = findPersonalData(phone, []);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'phone');
  });

  it(`detects ${'0301' + '/23/' + '45678'}`, () => {
    const phone = '0301' + '/23/' + '45678';
    const res = findPersonalData(phone, []);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'phone');
  });
});

describe('findPersonalData – phone false positives suppressed', () => {
  it('ignores a date', () => {
    assert.deepEqual(findPersonalData('2027-01-01', []), []);
  });

  it('ignores a date with time', () => {
    assert.deepEqual(findPersonalData('2027-01-01 12:30', []), []);
  });

  it('ignores a date range', () => {
    assert.deepEqual(findPersonalData('2027-01-01 - 2027-01-08', []), []);
  });

  it('ignores a slash date', () => {
    assert.deepEqual(findPersonalData('2027/01/01', []), []);
  });

  it('ignores a UUID', () => {
    const uuid = '550e8400-e29b-41d4-a716-446655440000';
    assert.deepEqual(findPersonalData(uuid, []), []);
  });

  it('ignores a year range', () => {
    assert.deepEqual(findPersonalData('2026-2027', []), []);
  });

  it('ignores a 40-hex commit SHA', () => {
    const sha = '26384e5348288189358c64bb859543671e19a916';
    assert.deepEqual(findPersonalData(sha, []), []);
  });

  it('ignores a number with a comma', () => {
    assert.deepEqual(findPersonalData('1,758', []), []);
  });

  it('ignores a thousands-separated amount', () => {
    assert.deepEqual(findPersonalData('10 000 000', []), []);
  });

  it('ignores a salary range with space-thousands separators', () => {
    assert.deepEqual(findPersonalData('80 000 - 100 000', []), []);
  });

  it('does not match when a letter immediately follows', () => {
    const s = 'word' + '0170' + '1234567' + 'word';
    assert.deepEqual(findPersonalData(s, []), []);
  });

  it('ignores 0.1234567 (decimal fraction)', () => {
    assert.deepEqual(findPersonalData('0.1234567', []), []);
  });

  it('ignores 0.30000000000000004 (float)', () => {
    assert.deepEqual(findPersonalData('0.30000000000000004', []), []);
  });

  it('ignores 0.12 - 0.3456 (decimal range)', () => {
    assert.deepEqual(findPersonalData('0.12 - 0.3456', []), []);
  });

  it('ignores 01.01.2027 (European date)', () => {
    assert.deepEqual(findPersonalData('01.01.2027', []), []);
  });

  it('ignores 01.01.2027 - 08.01.2027 (European date range)', () => {
    assert.deepEqual(findPersonalData('01.01.2027 - 08.01.2027', []), []);
  });

  it('ignores 31.12.2026 (European date)', () => {
    assert.deepEqual(findPersonalData('31.12.2026', []), []);
  });
});

describe('isPhone', () => {
  it('returns true for a phone starting with 0 with spaces', () => {
    assert.ok(isPhone('030' + ' 123' + ' 456'));
  });

  it('returns false for a thousands amount starting with non-zero', () => {
    assert.ok(!isPhone('10 000 000'));
  });

  it('returns false for a decimal fraction', () => {
    assert.ok(!isPhone('0.1234567'));
  });

  it('returns true for a dot-separated number starting with 0', () => {
    assert.ok(isPhone(`030${DOT}123${DOT}45${DOT}67`));
  });
});

describe('findPersonalData – trello', () => {
  it('detects a trello board link', () => {
    const url = `https://trello${DOT}com/b/AbCdEfGh/my-board`;
    const res = findPersonalData(url, []);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'trello');
  });

  it('detects a trello card link', () => {
    const url = `https://trello${DOT}com/c/AbCdEfGh`;
    const res = findPersonalData(url, []);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'trello');
  });

  it('detects a trello workspace link', () => {
    const url = `https://trello${DOT}com/w/myworkspace`;
    const res = findPersonalData(url, []);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'trello');
  });

  it('detects a trello user link', () => {
    const url = `https://trello${DOT}com/u/myuser`;
    const res = findPersonalData(url, []);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'trello');
  });

  it('detects an api.trello.com boards link', () => {
    const url = `https://api${DOT}trello${DOT}com/1/boards/AbCdEfGh`;
    const res = findPersonalData(url, []);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'trello');
  });
});

describe('findPersonalData – google', () => {
  it('detects a Google Docs link', () => {
    const url =
      'https://docs' +
      DOT +
      'google' +
      DOT +
      'com/document/d/1aBcDeFgHiJkLmNoPqRsTuVwXy/edit';
    const res = findPersonalData(url, []);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'google');
  });

  it('detects a Google Drive folder link', () => {
    const url =
      'https://drive' +
      DOT +
      'google' +
      DOT +
      'com/drive/folders/1aBcDeFgHiJkLmNoPqRsTuVwXy';
    const res = findPersonalData(url, []);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.kind, 'google');
  });

  it('ignores a developers.google.com link', () => {
    const url =
      'https://developers' +
      DOT +
      'google' +
      DOT +
      'com/identity/protocols/oauth2';
    assert.deepEqual(findPersonalData(url, []), []);
  });
});

describe('findPersonalData – line numbers', () => {
  it('reports the correct line number', () => {
    const email = `jane${AT}contoso${DOT}de`;
    const text = `line one\nline two\n${email}\nline four`;
    const res = findPersonalData(text, []);
    assert.equal(res.length, 1);
    assert.equal(res[0]?.line, 3);
  });
});
