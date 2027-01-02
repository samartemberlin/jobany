import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Dropped } from '../../src/record/dropped.ts';
import { droppedPage } from '../../src/record/page.ts';
import { storageWarning } from '../../src/record/record.ts';
import { filtered } from './helpers.ts';

const count = (text: string, part: string) => text.split(part).length - 1;

test('at most 50 jobs a rule, over all its phrases, and the rest is counted', () => {
  const dropped = new Dropped();
  for (let i = 0; i < 40; i++)
    dropped.add(filtered(`a:${i}`, 'SALES', 'sales'), 'no sales');
  for (let i = 0; i < 30; i++)
    dropped.add(filtered(`b:${i}`, 'SALES', 'vertrieb'), 'no sales');
  for (let i = 0; i < 50; i++)
    dropped.add(filtered(`c:${i}`, 'STUDENT', 'werkstudent'), null);
  const page = droppedPage(dropped.groups());
  const [student, sales, vertrieb] = page.split('\n\n**');
  assert.equal(count(student!, '[link]'), 50);
  assert.doesNotMatch(student!, /not shown/);
  assert.equal(count(sales!, '[link]'), 40);
  assert.equal(count(vertrieb!, '[link]'), 10);
  assert.match(vertrieb!, /^- 20 jobs not shown, all are in dropped\.json$/m);
  assert.match(
    page,
    /^\*\*SALES\*\* · title "vertrieb" · 30 jobs · why: no sales$/m,
  );
});

test('the page stays under the size GitHub takes, and says what is missing', () => {
  const dropped = new Dropped();
  for (let i = 0; i < 1500; i++)
    dropped.add(
      filtered(`a:${i}`, `RULE_${i % 30}`, 'x', { title: '<'.repeat(400) }),
      null,
    );
  const page = droppedPage(dropped.groups());
  assert.ok(Buffer.byteLength(page) < 1_000_000);
  const left = [
    ...page.matchAll(/^(?:- )?(\d+) jobs? (?:in \d+ more groups )?not shown/gm),
  ];
  const missing = left.reduce((n, m) => n + Number(m[1]), 0);
  assert.equal(count(page, '[link]') + missing, 1500);
  assert.ok(missing > 0);
});

test('a posting cannot act as markup on the page', () => {
  const dropped = new Dropped();
  const nasty = [
    '# Heading',
    'x\n# Heading',
    '<img src=x onerror=alert(1)>',
    '&lt;b&gt;',
    '[click](https://bad.example.com)',
    '![pic](https://bad.example.com/p.png)',
    '**bold** `code` | cell | $x$',
  ];
  for (const text of nasty)
    dropped.add(
      filtered(text, 'SALES', 'sales', {
        title: text,
        company: text,
        location: text,
        source: text,
        url: `https://jobs.example.com/a)<b>?q=${text}`,
      }),
      null,
    );
  const page = droppedPage(dropped.groups());
  assert.doesNotMatch(page, /[<>]/);
  for (const line of page.split('\n').slice(2)) {
    assert.match(
      line,
      /^- .* · \[link\]\(https:\/\/jobs\.example\.com\/[^()\s]*\)$/,
    );
    const text = line.slice(2).replace(/ · \[link\]\([^()]*\)$/, '');
    assert.doesNotMatch(text, /(?<!\\)[#*`[\]()!|$_]/);
    assert.doesNotMatch(text, /&(?!(amp|lt|gt);)/);
  }
});

test('only web addresses become links', () => {
  const dropped = new Dropped();
  const script = ['java', 'script:alert(1)'].join('');
  dropped.add(filtered('a', 'SALES', 'sales', { url: script }), null);
  dropped.add(filtered('b', 'SALES', 'sales', { url: 'no address' }), null);
  assert.doesNotMatch(droppedPage(dropped.groups()), /\]\(/);
});

test('warns when 90 days of records and 14 days of raw data pass 400 MB', () => {
  assert.equal(storageWarning(0, 0), null);
  assert.equal(storageWarning(4_000_000, 2_857_142), null);
  assert.match(
    storageWarning(4_000_000, 2_857_143) ?? '',
    /90 days .* 400\.0 MB .*record 4\.0 MB.*raw 2\.9 MB.*more than 400 MB/,
  );
  assert.equal(storageWarning(0, 20_000_000), null);
  assert.notEqual(storageWarning(5_000_000, 0), null);
});

test('a field of a posting is shortened on the page, also one with millions of characters', () => {
  const dropped = new Dropped();
  const long = 'x'.repeat(2_000_000);
  const url = 'https://jobs.example.com/';
  dropped.add(
    filtered('a', long, long, {
      title: long,
      company: 'y'.repeat(200),
      location: `${'z'.repeat(198)}😀z`,
      url: url + long,
    }),
    long,
  );
  const page = droppedPage(dropped.groups());
  assert.ok(Buffer.byteLength(page) < 2000);
  assert.ok(page.includes(`- ${'x'.repeat(199)}… — ${'y'.repeat(200)} · `));
  assert.ok(page.includes(` · ${'z'.repeat(198)}… · `));
  assert.ok(page.endsWith('link too long for this page'));
});

test('headings count towards the size too', () => {
  const dropped = new Dropped();
  for (let i = 0; i < 20_000; i++)
    dropped.add(filtered(`a:${i}`, 'SALES', `${i} ${'x'.repeat(150)}`), null);
  const page = droppedPage(dropped.groups());
  assert.ok(Buffer.byteLength(page) < 1_000_000);
  const heads = count(page, '**SALES**');
  assert.ok(
    page.endsWith(
      `\n${20_000 - heads} jobs in ${20_000 - heads} more groups not shown, all are in dropped.json`,
    ),
  );
});

test('a backtick in a link is encoded', () => {
  const dropped = new Dropped();
  const url = 'https://jobs.example.com/a?q=`b`#`c`';
  dropped.add(filtered('a', 'SALES', 'sales', { url }), null);
  const page = droppedPage(dropped.groups());
  assert.ok(!page.includes('`'));
  assert.ok(page.includes('q=%60b%60#%60c%60)'));
});
