import assert from 'node:assert/strict';
import test from 'node:test';
import { addUp, scoreComment } from '../../src/score/add-up.ts';
import { plain } from '../../src/score/plain.ts';

test('plain: links and images become their text', () => {
  for (const [from, to] of [
    ['see [our page](https://evil.example/a_(b) "x") now', 'see our page now'],
    ['![logo](https://evil.example/p.png)', 'logo'],
    ['[![logo](https://evil.example/p.png)](https://evil.example)', 'logo'],
    ['[apply][1]', 'apply'],
    ['[apply](evil)', 'apply'],
    ['[https://evil.example](https://evil.example)', '(link)'],
  ] as const)
    assert.equal(plain(from), to);
});

test('plain: bare web addresses become (link)', () => {
  for (const address of [
    'https://evil.example/a?b=c#d',
    'HTTP://EVIL.EXAMPLE',
    'trello://x',
    'www.evil.example',
    'evil.example',
    'EVIL.COM/login',
    'jobs.evil.example:8080/x',
    'bücher.example?q=1',
    'www.Evil.Com',
    'WwW.evil',
    'Evil.Com/login',
    'Evil.Com:8080',
    'Evil.Com?q',
    'https:\\//evil\\.example/login',
    'www\\.evil\\.com',
    'evil``.example',
    'evil.*example*',
    'evil.~~example~~',
    'evil._example_',
    'https:/[/](x)evil',
  ])
    assert.equal(plain(`at ${address} now`), 'at (link) now', address);
  assert.equal(plain('<https://evil.example>'), '< (link)');
});

test('plain: nothing is left that could still form a link or notify anyone', () => {
  for (const s of [
    '[a [b] c](evil)',
    '[a\\](b)](evil)',
    '[x]: //evil',
    '[a](evil',
    '<a href=x>',
    '&#91;a&#93;(evil)',
    '&lt;x',
    '`code` ~~gone~~ **bold** _it_ __x__ *y',
    'a ~*~b~_~ c ~[](x)~ d',
  ]) {
    assert.doesNotMatch(plain(s), /[[\]\\`*]|~~|<\S|&#?\w+;/, s);
    assert.equal(plain(plain(s)), plain(s), 'nothing new arises');
  }
  assert.equal(plain('@board (@card) x@name'), '@ board (@ card) x@ name');
  assert.equal(plain('jobs@example.com'), 'jobs@ (link)');
});

test('plain: no Markdown that could go on in another line', () => {
  assert.equal(
    plain('`a` ~~b~~ **c** _d_ __e__ *f g* h_ _i'),
    'a b c d e f g h i',
  );
  assert.equal(
    plain('Kund*innen und Kolleg*innen, snake_case, ~20 h'),
    'Kund∗innen und Kolleg∗innen, snake_case, ~20 h',
  );
});

test('plain leaves ordinary words alone', () => {
  for (const s of [
    'gute Deutschkenntnisse (B2), z.B. am Telefon, u.a. im Team',
    '3.5 years, Node.js & R&D, > 2 Jahre, 20.01.2027, B.A./M.A.',
    'Berlin.Wir suchen',
  ])
    assert.equal(plain(s), s);
});

test('plain is quick on hostile input', () => {
  const start = Date.now();
  for (const s of ['[', '[](', '![', 'a.', 'a-', '((', 'a', '[a](', '@', 'a:/'])
    plain(s.repeat(100_000 / s.length));
  // Far above what it takes, as the machine may be busy; quadratic time takes longer.
  assert.ok(Date.now() - start < 20_000);
});

test('the comment has no link, picture or mention, whatever the quote, reason, gaps and label say', () => {
  const evil = '![a](https://evil.example/p.png) evil.example/x @board';
  const point = { id: 'p', label: evil, points: -1, when: 'w', max_total: 2 };
  const text = scoreComment({
    reply: { fit: 7, reason: evil, gaps: [evil], deadline: null },
    sum: addUp(7, [{ id: 'p', quote: evil }], [point]),
    minimum: 3,
    at: new Date('2027-01-05T02:40:00Z'),
    timezone: 'Europe/Berlin',
    version: 'a1b2c3d',
    model: 'haiku',
  });
  const safe = 'a (link) @ board';
  assert.deepEqual(text.split('\n').slice(1, 6), [
    `Fit 7: ${safe}`,
    `−1 ${safe}: "${safe}"`,
    `At most 2: ${safe}`,
    '= 2',
    `Gap: ${safe}`,
  ]);
});
