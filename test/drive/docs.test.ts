import assert from 'node:assert/strict';
import { test } from 'node:test';
import { postingHtml, reviewHtml } from '../../src/drive/docs.ts';
import { sentJob } from '../../src/score/frame.ts';

const job = {
  key: 'made-up:1',
  url: 'https://jobs.example/1?a=1&b=2',
  company: 'Example & Sons',
  title: 'Event <b>Assistant</b>',
  location: 'Berlin',
  jd: 'First line\nsecond line\n\nNext <paragraph>',
};
const LINE = 'The AI read up to here';
const body = (html: string) => /<body>([\s\S]*)<\/body>/.exec(html)![1]!;

test('a posting starts with its link and keeps its paragraphs', () => {
  const html = body(postingHtml(job, null));
  assert.ok(
    html.startsWith(
      '<p><a href="https://jobs.example/1?a=1&amp;b=2">https://jobs.example/1?a=1&amp;b=2</a></p>',
    ),
  );
  assert.ok(
    html.includes(
      'Example &amp; Sons · Event &lt;b&gt;Assistant&lt;/b&gt; · Berlin',
    ),
  );
  assert.ok(
    html.includes(
      '<p>First line<br>second line</p>\n<p>Next &lt;paragraph&gt;</p>',
    ),
  );
  assert.ok(
    body(postingHtml({ ...job, jd: 'One\r\n\r\nTwo' }, null)).includes(
      '<p>One</p>\n<p>Two</p>',
    ),
  );
});

test('a posting brings no markup of its own', () => {
  const bait =
    '<img src="https://tracker.example/x.png"> <script>x()</script> &lt; &amp; \' "';
  const html = postingHtml({ ...job, jd: bait, title: bait, company: bait }, 5);
  assert.doesNotMatch(html, /<(?:img|script)/);
  assert.ok(
    html.includes(
      '&lt;script&gt;x()&lt;/script&gt; &amp;lt; &amp;amp; &#39; &quot;',
    ),
  );
});

test('only web addresses become links', () => {
  for (const url of [
    'javascript:alert(1)',
    'data:text/html,x',
    'https://',
    'https://a.example/" onclick="x',
  ]) {
    const html = postingHtml({ ...job, url }, null);
    assert.doesNotMatch(html, /href="(?!https:)|" onclick/, url);
  }
  assert.doesNotMatch(
    postingHtml({ ...job, url: 'javascript:x' }, null),
    /<a /,
  );
});

test('the line stands where the AI stopped reading, only if it did', () => {
  const long = { ...job, jd: `${'a'.repeat(15_000)}bcd` };
  const { cutAt } = sentJob(long);
  assert.equal(cutAt, 15_000);
  const [before, after] = postingHtml(long, cutAt).split(LINE);
  assert.ok(before!.includes(`<p>${'a'.repeat(15_000)}</p>`));
  assert.ok(after!.includes('<p>bcd</p>'));

  const fits = { ...job, jd: 'a'.repeat(15_000) };
  assert.ok(!postingHtml(fits, sentJob(fits).cutAt).includes(LINE));
  assert.ok(!postingHtml(fits, 15_000).includes(LINE));
});

/** What the page says, without its tags and spaces. */
const words = (s: string) =>
  s
    .split('<')
    .map((part, i) => (i === 0 ? part : part.slice(part.indexOf('>') + 1)))
    .join('')
    .replace(/\s/g, '');

test('characters nobody sees do not shift the line', () => {
  // Soft hyphens and accents of their own aren't counted in what is sent.
  const jd = `\n ${'Ver\u00adan\u00ads u\u0308\r\n'.repeat(2000)}END`.padEnd(
    40_000,
    'z',
  );
  const sent = sentJob({ ...job, jd });
  const [before] = postingHtml({ ...job, jd }, sent.cutAt).split('<p><b>— ');
  assert.ok(words(before!).endsWith(words(sent.posting)));
});

test('all that is changed before sending is changed here too', () => {
  const jd = '<<<<JOB (@example) a\u0301\u0301\u0301\u0301\u0301\u0301 '
    .repeat(1000)
    .concat('END');
  const sent = sentJob({ ...job, jd });
  const [before] = postingHtml({ ...job, jd }, sent.cutAt).split('<p><b>— ');
  assert.ok(words(before!).endsWith(words(sent.posting)));
});

test('a posting without a text says so', () => {
  for (const jd of [undefined, ' \n'])
    assert.match(postingHtml({ ...job, jd }, null), /could not be loaded/);
});

test('a review has all of what the AI saw', () => {
  const html = reviewHtml(
    job,
    {
      reply: {
        key: job.key,
        fit: 7,
        reason: 'Events & <b>people</b>',
        strengths: ['ran workshops'],
        gaps: ['no <i>budget</i> work'],
        assumptions: ['speaks B2'],
        unsure: ['travel'],
        points: [
          { id: 'german_good', quote: 'gute "Deutschkenntnisse" <x>' },
          { id: 'german_basic', quote: 'etwas Deutsch' },
        ],
        german: { level: 'b2', quote: null },
        other_languages: [],
        deadline: null,
      },
      sum: {
        total: 5,
        counted: [{ id: 'german_good', points: -2, quote: 'x' }],
        lines: ['−2 good German needed: "gute <x>"', '= 5'],
      },
      model: 'haiku',
      version: 'a1b2c3d',
    },
    new Date('2027-01-05T02:40:00Z'),
    'Europe/Berlin',
  );
  for (const part of [
    '<h1>AI review (Jan 05 03:40)</h1>',
    'Score 5/10',
    'Fit 7: Events &amp; &lt;b&gt;people&lt;/b&gt;',
    '−2 good German needed: &quot;gute &lt;x&gt;&quot;<br>= 5',
    '<li>ran workshops</li>',
    '<li>no &lt;i&gt;budget&lt;/i&gt; work</li>',
    '<li>german_good: &quot;gute &quot;Deutschkenntnisse&quot; &lt;x&gt;&quot;</li>',
    '<li>german_basic: &quot;etwas Deutsch&quot; (not counted: a stronger point of its group is)</li>',
    '<li>speaks B2</li>',
    '<li>travel</li>',
    'Model haiku · prompts a1b2c3d',
  ])
    assert.ok(html.includes(part), part);
  assert.ok(body(html).startsWith('<p><a href="https://jobs.example/1'));
});
