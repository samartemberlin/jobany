import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRedact, redactAll } from '../../src/record/redact.ts';
import { ODD_SECRET, SECRET } from './helpers.ts';

const json = (s: string) => JSON.stringify(s).slice(1, -1);
const base64 = (s: string) => Buffer.from(s).toString('base64');

for (const secret of [SECRET, ODD_SECRET]) {
  const redact = createRedact([secret]);
  const forms: Record<string, string> = {
    plain: secret,
    JSON: json(secret),
    'JSON in JSON': json(json(secret)),
    'JSON with \\/': json(secret).replaceAll('/', '\\/'),
    'JSON with \\u': [...secret]
      .map((c) =>
        /\w/.test(c)
          ? c
          : `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
      )
      .join(''),
    URL: encodeURIComponent(secret),
    'URL, small letters': encodeURIComponent(secret).replace(/%../g, (h) =>
      h.toLowerCase(),
    ),
    'URL in URL': encodeURIComponent(encodeURIComponent(secret)),
    'form field': new URLSearchParams({ k: secret }).toString().slice(2),
    'file name': secret.replace(/[^a-zA-Z0-9._-]/g, '_'),
    base64: base64(secret),
    'base64 for URLs': Buffer.from(secret).toString('base64url'),
    'base64 in a URL': encodeURIComponent(base64(secret)),
  };
  for (const [name, form] of Object.entries(forms))
    test(`removes ${secret.slice(0, 4)}… as ${name}`, () => {
      assert.equal(redact(`<${form}> <${form}>`), '<***> <***>');
    });

  test(`removes ${secret.slice(0, 4)}… from base64 of a longer text`, () => {
    for (const before of ['', 'a', 'ab', 'abc', 'user:']) {
      const out = redact(base64(`${before}${secret} and more`));
      assert.match(out, /\*\*\*/, before);
      const left = Buffer.from(out.split('***').join(''), 'base64').toString();
      assert.ok(!left.includes(secret.slice(1, 6)), before);
    }
  });
}

test('other texts stay as they are', () => {
  const text = 'Event Assistant (m/w/d), 20 % "remote" \\n YWJjZGVmZ2hpams=';
  assert.equal(createRedact([SECRET, ODD_SECRET])(text), text);
  assert.equal(createRedact([])(text), text);
});

test('a secret that holds another one goes as a whole', () => {
  assert.equal(
    createRedact([SECRET, `${SECRET}-long`])(`${SECRET}-long`),
    '***',
  );
});

test('a secret shorter than 8 characters is refused, without showing it', () => {
  for (const short of ['', 'abcdefg', ' abcdefg \n'])
    assert.throws(
      () => createRedact([SECRET, short]),
      (e: Error) =>
        /secret 2 of 2 is shorter than 8/.test(e.message) &&
        !e.message.includes('abcdefg'),
    );
  assert.equal(createRedact(['abcdefgh'])('abcdefgh'), '***');
});

test('a line break at the end of a secret is no part of it, one inside is refused', () => {
  assert.equal(createRedact([`${SECRET}\n`])(SECRET), '***');
  assert.throws(() => createRedact([`${SECRET}\n${SECRET}`]), /several lines/);
});

test('redactAll reaches nested values and names of fields', () => {
  const value = { a: [{ [SECRET]: `x${SECRET}` }], n: 1, no: null, ok: true };
  assert.deepEqual(redactAll(value, createRedact([SECRET])), {
    a: [{ '***': 'x***' }],
    n: 1,
    no: null,
    ok: true,
  });
});
