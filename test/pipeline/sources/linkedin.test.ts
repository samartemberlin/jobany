import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { beforeEach, describe } from 'node:test';
import { jobKey } from '../../../src/pipeline/keys.ts';
import {
  fetchLinkedinJd,
  fetchLinkedinSearch,
  LINKEDIN_PACE,
  LinkedInBlocked,
  linkedinReportLine,
  linkedinRequest,
  linkedinStats,
  OutOfTimeError,
  parseCards,
  parseJobPosting,
  resetLinkedinStats,
} from '../../../src/pipeline/sources/linkedin.ts';

const searchHtml = readFileSync(
  new URL('../../../test/fixtures/linkedin-search.html', import.meta.url),
  'utf8',
);
const jobHtml = readFileSync(
  new URL('../../../test/fixtures/linkedin-job.html', import.meta.url),
  'utf8',
);

type FetchResult = { ok: boolean; status: number; text: () => Promise<string> };
const ok = (body: string) => async (): Promise<FetchResult> => ({
  ok: true,
  status: 200,
  text: async () => body,
});
const res = (status: number, body = ''): FetchResult => ({
  ok: status < 400,
  status,
  text: async () => body,
});
const noSleep = async (_ms: number): Promise<void> => {};

test('parseCards reads the fixture search response', () => {
  const cards = parseCards(searchHtml);
  assert.equal(cards.length, 3);
  assert.match(cards[0]!.id, /^\d{8,}$/);
  assert.ok(cards[0]!.title.length > 3);
  assert.ok(cards[0]!.company.length > 1);
  assert.match(
    cards[0]!.url,
    /^https:\/\/www\.linkedin\.com\/jobs\/view\/\d+\/$/,
  );
  assert.match(cards[0]!.posted, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(
    !/[<>]/.test(cards[0]!.title + cards[0]!.company + cards[0]!.location),
  );
});

test('parseJobPosting extracts the description, not the page chrome', () => {
  const text = parseJobPosting(jobHtml);
  assert.ok(text.length > 500, `len ${text.length}`);
  assert.ok(!/Join now|Sign in|Anmelden/i.test(text.slice(0, 300)));
  assert.equal(parseJobPosting('<html>authwall</html>'), '');
});

test('LinkedIn job urls become linkedin:<id> keys, with or without slug and tracking', () => {
  assert.equal(
    jobKey('https://www.linkedin.com/jobs/view/11223344556/'),
    'linkedin:11223344556',
  );
  assert.equal(
    jobKey(
      'https://de.linkedin.com/jobs/view/projektassistenz-w-m-d-at-nordlicht-11223344556?position=1&pageNum=0',
    ),
    'linkedin:11223344556',
  );
});

test('LINKEDIN_PACE has the expected values', () => {
  assert.equal(LINKEDIN_PACE.recencyDays, 3);
  assert.equal(LINKEDIN_PACE.pages, 2);
  assert.equal(LINKEDIN_PACE.quickRetries, 4);
  assert.deepEqual(LINKEDIN_PACE.waitsMin, [2, 5, 10, 20, 30]);
  assert.equal(LINKEDIN_PACE.delaySeconds, 15);
  assert.equal(LINKEDIN_PACE.jitter, 0.5);
});

test('search: paginates until empty, dedups across queries, marks remote, sleeps between requests', async () => {
  const urls: string[] = [];
  let n = 0;
  const fetchImpl = async (u: string): Promise<FetchResult> => {
    urls.push(u);
    return {
      ok: true,
      status: 200,
      text: async () => (n++ % 2 === 0 ? searchHtml : ''),
    };
  };
  let sleeps = 0;
  const rows = await fetchLinkedinSearch(
    {
      searches: [
        { location: 'Berlin, Germany', queries: ['A', 'B'] },
        { location: 'European Union', remote: true, queries: ['C'] },
      ],
      max_total_minutes: 60,
    },
    {
      fetchImpl,
      sleep: async () => {
        sleeps++;
      },
      log() {},
    },
  );
  assert.equal(rows.length, 3); // same 3 cards every time → deduped
  assert.ok(
    urls.some((u) => u.includes('f_WT=2') && u.includes('European%20Union')),
  );
  assert.ok(
    !urls.filter((u) => u.includes('Berlin')).some((u) => u.includes('f_WT')),
  );
  assert.ok(
    urls[0]!.includes(
      `f_TPR=r${Math.round(LINKEDIN_PACE.recencyDays * 86400)}`,
    ),
  );
  assert.ok(sleeps >= 3);
  assert.equal(rows.errors.length, 0);
  assert.deepEqual(rows.unreached, []);
});

test('a job from a search for remote work says so in its place, also when a normal search finds it too', async () => {
  const normal = { location: 'Berlin', queries: ['A'] };
  const remote = { location: 'Germany', remote: true, queries: ['A'] };
  const onePage = async (url: string) =>
    res(200, url.includes('start=0') ? searchHtml : '');
  const places = async (...searches: (typeof normal)[]) => {
    const rows = await fetchLinkedinSearch(
      { searches, max_total_minutes: 60 },
      { fetchImpl: onePage, sleep: noSleep, log() {} },
    );
    return rows.map((r) => r.location ?? '');
  };
  const berlin = 'Berlin, Germany (Remote)';
  const marked = [berlin, berlin, 'Germany (Remote)']; // the last one says so itself
  assert.equal((await places(normal))[0], 'Berlin, Germany');
  assert.deepEqual(await places(remote), marked);
  assert.deepEqual(await places(normal, remote), marked);
  assert.deepEqual(await places(remote, normal), marked);
});

test('rows carry query', async () => {
  const rows = await fetchLinkedinSearch(
    {
      searches: [{ location: 'Berlin', queries: ['Event Coordinator'] }],
      max_total_minutes: 60,
    },
    {
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        text: async () => searchHtml,
      }),
      sleep: noSleep,
      log() {},
    },
  );
  assert.ok(rows.every((r) => r.query === 'Event Coordinator'));
});

test('a block is waited out with growing waits and the same request is retried', async () => {
  resetLinkedinStats();
  const seq = [429, 429, 200, 200];
  const waits: number[] = [];
  const urls: string[] = [];
  const fetchImpl = async (u: string): Promise<FetchResult> => {
    urls.push(u);
    const st = seq.shift() ?? 200;
    return res(st, st === 200 ? (urls.length === 3 ? searchHtml : '') : '');
  };
  const rows = await fetchLinkedinSearch(
    {
      searches: [{ location: 'Berlin', queries: ['A'] }],
      max_total_minutes: 60,
    },
    {
      fetchImpl,
      sleep: async (ms) => {
        waits.push(ms);
      },
      log() {},
      random: () => 0.5,
    },
  );
  assert.equal(rows.length, 3);
  assert.equal(rows.errors.length, 0);
  // Two 429s become two quick retries (each 7500ms with random=0.5)
  assert.ok(waits.filter((w) => w >= 5000 && w < 60000).length >= 2);
  // First two URLs are the same (retry)
  assert.equal(urls[0], urls[1]);
});

test('the overall time budget is respected: queries past deadline go to unreached', async () => {
  // max_total_minutes: -1 → deadline is 1 min in the past
  const rows = await fetchLinkedinSearch(
    {
      searches: [{ location: 'Berlin', queries: ['A', 'B'] }],
      max_total_minutes: -1,
    },
    {
      fetchImpl: async () => {
        throw new Error('must not be called');
      },
      sleep: noSleep,
      log() {},
    },
  );
  assert.equal(rows.length, 0);
  assert.deepEqual(rows.unreached, [
    { location: 'Berlin', query: 'A', why: 'no time', tries: 0 },
    { location: 'Berlin', query: 'B', why: 'no time', tries: 0 },
  ]);
  assert.equal(rows.errors.length, 0);
});

test('a non-block error on one query is isolated: other queries are tried', async () => {
  resetLinkedinStats();
  let call = 0;
  const rows = await fetchLinkedinSearch(
    {
      searches: [{ location: 'Berlin', queries: ['A', 'B'] }],
      max_total_minutes: 60,
    },
    {
      fetchImpl: async (): Promise<FetchResult> => {
        call++;
        return call === 1 ? res(403) : res(200, searchHtml);
      },
      sleep: noSleep,
      log() {},
    },
  );
  assert.equal(rows.length, 3); // B page 0 succeeds
  assert.equal(rows.errors.length, 1);
  assert.match(rows.errors[0]!.error, /HTTP 403/);
  assert.deepEqual(rows.unreached, []);
});

test('a transient 5xx is retried once; a persistent non-block error only skips that query', async () => {
  resetLinkedinStats();
  let calls = 0;
  const fetchImpl = async (): Promise<FetchResult> => {
    calls++;
    return calls <= 2 ? res(500) : res(200, calls === 3 ? searchHtml : '');
  };
  const rows = await fetchLinkedinSearch(
    {
      searches: [{ location: 'Berlin', queries: ['A', 'B'] }],
      max_total_minutes: 60,
    },
    { fetchImpl, sleep: noSleep, log() {}, random: () => 0.5 },
  );
  assert.equal(rows.length, 3);
  assert.equal(rows.errors.length, 1); // query A: 500 twice → error; query B ok
});

test('a blocked search does NOT disable description fetching', async () => {
  resetLinkedinStats();
  // Force a block on search by using an expired deadline for search
  await fetchLinkedinSearch(
    {
      searches: [{ location: 'Berlin', queries: ['A'] }],
      max_total_minutes: -1,
    },
    { fetchImpl: async () => res(200, searchHtml), sleep: noSleep, log() {} },
  );
  // Now fetch a JD — it should still work (no global disabled state)
  const jdHtml = `<div class="show-more-less-html__markup">${'x'.repeat(250)}</div>`;
  const jd = await fetchLinkedinJd('12345', {
    fetchImpl: async () => res(200, jdHtml),
    sleep: noSleep,
    log() {},
  });
  assert.ok(
    jd !== null,
    'descriptions not disabled after search was blocked/unreached',
  );
});

test('429 twice then 200 → quick retries succeed; all sleeps 5-10 s, none ≥ 60 s', async () => {
  resetLinkedinStats();
  const seq = [429, 429, 200, 200];
  const waits: number[] = [];
  const logs: string[] = [];
  const fetchImpl = async (): Promise<FetchResult> =>
    res(seq.shift() ?? 200, seq.length <= 1 ? searchHtml : '');
  const rows = await fetchLinkedinSearch(
    {
      searches: [{ location: 'Berlin', queries: ['A'] }],
      max_total_minutes: 60,
    },
    {
      fetchImpl,
      sleep: async (ms) => {
        waits.push(ms);
      },
      log: (m) => logs.push(m),
      random: () => 0.5,
    },
  );
  assert.equal(rows.length, 3);
  assert.equal(rows.errors.length, 0);
  const blockWaits = waits.filter((w) => w < 60000 && w >= 5000);
  assert.ok(blockWaits.length >= 2); // at least two quick-retry sleeps
  assert.ok(
    !waits.some((w) => w >= 60000),
    `unexpected long wait: ${waits.join(', ')}`,
  );
  assert.ok(logs.some((l) => /quick retry 1\/4/.test(l)));
  assert.ok(logs.some((l) => /quick retry 2\/4/.test(l)));
});

test('persistent 429 → after 4 quick retries, enters long waits', async () => {
  resetLinkedinStats();
  const waits: number[] = [];
  let calls = 0;
  const fetchImpl = async (): Promise<FetchResult> => {
    calls++;
    return res(429);
  };
  const rows = await fetchLinkedinSearch(
    {
      searches: [{ location: 'Berlin', queries: ['A'] }],
      max_total_minutes: 60,
    },
    {
      fetchImpl,
      sleep: async (ms) => {
        waits.push(ms);
      },
      log() {},
      random: () => 0.5,
    },
  );
  assert.equal(rows.length, 0);
  // 4 quick-retry sleeps + LINKEDIN_PACE.waitsMin.length long-wait sleeps + 1 final throw = many calls
  assert.ok(waits.filter((w) => w < 60000 && w >= 5000).length >= 4); // at least 4 quick
  assert.ok(waits.filter((w) => w >= 60000).length >= 1); // at least 1 long
  // N2: a blocked query (all retries exhausted) goes to unreached, not errors
  assert.equal(rows.errors.length, 0);
  assert.equal(rows.unreached.length, 1);
  assert.ok(calls >= 5, `expected many fetch calls, got ${calls}`);
});

test('search: a 429 mid-search is quick-retried; all pages collected', async () => {
  resetLinkedinStats();
  const seq: Array<() => FetchResult> = [
    () => res(200, searchHtml), // A page 0
    () => res(429), // A page 1 first attempt
    () => res(200, ''), // A page 1 retry → empty (no more pages)
    () => res(200, searchHtml), // B page 0
    () => res(200, ''), // B page 1
  ];
  const waits: number[] = [];
  const fetchImpl = async (): Promise<FetchResult> =>
    (seq.shift() ?? (() => res(200, '')))();
  const rows = await fetchLinkedinSearch(
    {
      searches: [{ location: 'Berlin', queries: ['A', 'B'] }],
      max_total_minutes: 60,
    },
    {
      fetchImpl,
      sleep: async (ms) => {
        waits.push(ms);
      },
      log() {},
      random: () => 0.5,
    },
  );
  assert.equal(rows.length, 3); // deduped across both queries
  assert.equal(rows.errors.length, 0);
  assert.ok(waits.some((w) => w >= 5000 && w < 60000)); // at least one quick sleep
  assert.ok(!waits.some((w) => w >= 60000)); // no long wait
});

test('descriptions: a blocked JD fails that job only; next job is still tried', async () => {
  resetLinkedinStats();
  const jdHtml = `<div class="show-more-less-html__markup">${'x'.repeat(250)}</div>`;
  // Job 1: always 429 (permanent block)
  const jd1 = await fetchLinkedinJd('1', {
    fetchImpl: async () => res(429),
    sleep: noSleep,
    log() {},
    random: () => 0,
  });
  // After all retries exhausted, jd1 is null
  assert.equal(jd1, null);
  // jd2 is still tried and succeeds
  const jd2 = await fetchLinkedinJd('2', {
    fetchImpl: ok(jdHtml),
    sleep: noSleep,
    log() {},
  });
  assert.ok(jd2 !== null, 'next job description still fetched');
});

test('descriptions: a block is not waited out past the run deadline', async () => {
  resetLinkedinStats();
  const waits: number[] = [];
  const r = await fetchLinkedinJd('1', {
    fetchImpl: async () => res(429),
    sleep: async (ms) => {
      waits.push(ms);
    },
    deadline: Date.now() + 1000,
    random: () => 0.5,
    log() {},
  });
  assert.equal(r, null);
  assert.ok(!waits.some((w) => w >= 60000), `waited ${waits.join(', ')} ms`);
});

test('descriptions: null for a thin posting (< 200 chars)', async () => {
  resetLinkedinStats();
  const thinHtml = '<div class="show-more-less-html__markup">Short.</div>';
  const r = await fetchLinkedinJd('1', {
    fetchImpl: ok(thinHtml),
    sleep: noSleep,
    log() {},
  });
  assert.equal(r, null);
});

test('descriptions: null when the posting page has no description block', async () => {
  resetLinkedinStats();
  const r = await fetchLinkedinJd('1', {
    fetchImpl: ok('<html>authwall: sign in to view</html>'),
    sleep: noSleep,
    log() {},
  });
  assert.equal(r, null);
});

test('linkedinRequest is exported and uses shared pace', async () => {
  resetLinkedinStats();
  const sleeps: number[] = [];
  const html1 = await linkedinRequest(
    'https://www.linkedin.com/jobs-guest/test',
    {
      fetchImpl: ok('body1'),
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      random: () => 0.5,
    },
  );
  assert.equal(html1, 'body1');
  // Second request waits for pace
  const html2 = await linkedinRequest(
    'https://www.linkedin.com/jobs-guest/test',
    {
      fetchImpl: ok('body2'),
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      random: () => 0.5,
    },
  );
  assert.equal(html2, 'body2');
  // At least one pace wait happened (for the second call)
  assert.ok(sleeps.length >= 1);
});

test('linkedinRequest serializes concurrent callers: second call waits for first to finish', async () => {
  resetLinkedinStats();
  const order: string[] = [];
  let resolveFirst!: () => void;
  const firstStarted = new Promise<void>((r) => {
    resolveFirst = r;
  });

  // First call: starts, signals it has started, then takes a moment
  const first = linkedinRequest('https://www.linkedin.com/jobs-guest/first', {
    fetchImpl: async () => {
      resolveFirst();
      await new Promise<void>((r) => setTimeout(r, 50));
      order.push('first');
      return { ok: true, status: 200, text: async () => 'r1' };
    },
    sleep: noSleep,
    random: () => 0,
  });

  // Second call starts only after first has begun
  await firstStarted;
  const second = linkedinRequest('https://www.linkedin.com/jobs-guest/second', {
    fetchImpl: async () => {
      order.push('second');
      return { ok: true, status: 200, text: async () => 'r2' };
    },
    sleep: noSleep,
    random: () => 0,
  });

  const [r1, r2] = await Promise.all([first, second]);
  assert.equal(r1, 'r1');
  assert.equal(r2, 'r2');
  // Queue ensures first completes before second runs
  assert.deepEqual(order, ['first', 'second']);
});

test('OutOfTimeError is a distinct error class, not a LinkedInBlocked', () => {
  const e = new OutOfTimeError('time up');
  assert.ok(e instanceof Error);
  assert.ok(e instanceof OutOfTimeError);
  assert.ok(!(e instanceof LinkedInBlocked));
  assert.equal(e.message, 'time up');
});

// N1: timed-out queued caller must not release the next caller before the running request finishes
test('linkedinRequest: queued caller whose deadline passes does not release next caller early (N1)', async () => {
  resetLinkedinStats();
  const order: string[] = [];
  let resolveARequest!: () => void;
  const aRequestStarted = new Promise<void>((r) => {
    resolveARequest = r;
  });

  // A: starts first, runs for 300ms
  const a = linkedinRequest('https://www.linkedin.com/jobs-guest/a', {
    fetchImpl: async () => {
      resolveARequest();
      await new Promise<void>((r) => setTimeout(r, 300));
      order.push('a');
      return { ok: true, status: 200, text: async () => 'rA' };
    },
    sleep: noSleep,
    random: () => 0,
    deadline: Infinity,
  });

  // B: joins queue after A starts, but has a 50ms deadline (times out during queue wait)
  await aRequestStarted;
  const bPromise = linkedinRequest('https://www.linkedin.com/jobs-guest/b', {
    fetchImpl: async () => {
      order.push('b');
      return { ok: true, status: 200, text: async () => 'rB' };
    },
    sleep: noSleep,
    random: () => 0,
    deadline: Date.now() + 50,
  });

  // C: joins queue right after B, so C's "prev" = B's queue promise
  const c = linkedinRequest('https://www.linkedin.com/jobs-guest/c', {
    fetchImpl: async () => {
      order.push('c');
      return { ok: true, status: 200, text: async () => 'rC' };
    },
    sleep: noSleep,
    random: () => 0,
    deadline: Infinity,
  });

  // B should fail with OutOfTimeError
  await assert.rejects(bPromise, OutOfTimeError);
  // A completes, then C — C must not start while A runs
  const [rA, rC] = await Promise.all([a, c]);
  assert.equal(rA, 'rA');
  assert.equal(rC, 'rC');
  // Without the fix, C starts during A (order=['c','a']); with fix order=['a','c']
  assert.deepEqual(order, ['a', 'c']);
});

test('linkedinRequest throws OutOfTimeError immediately when deadline has already passed', async () => {
  resetLinkedinStats();
  const pastDeadline = Date.now() - 1;
  await assert.rejects(
    linkedinRequest('https://www.linkedin.com/jobs-guest/late', {
      fetchImpl: async () => {
        throw new Error('should not be called');
      },
      sleep: noSleep,
      deadline: pastDeadline,
    }),
    OutOfTimeError,
  );
});

// N2: queries cut on any page (not just page 1) go to unreached; blocked queries with time left also go to unreached
test('search cut on page 2 goes to unreached, rows from page 1 are kept (N2)', async () => {
  resetLinkedinStats();
  let page2Calls = 0;
  const rows = await fetchLinkedinSearch(
    {
      searches: [{ location: 'Berlin', queries: ['test'] }],
      max_total_minutes: 60,
    },
    {
      fetchImpl: async (u: string) => {
        if (u.includes('start=10')) {
          page2Calls++;
          // Simulate timeout by throwing OutOfTimeError
          throw new OutOfTimeError('queue wait timed out');
        }
        return res(200, searchHtml);
      },
      sleep: noSleep,
      log() {},
    },
  );
  // Rows from page 1 are kept
  assert.ok(rows.length >= 3);
  // The query is in unreached despite page 1 succeeding
  assert.equal(rows.unreached.length, 1);
  assert.equal(rows.unreached[0]!.query, 'test');
  assert.equal(page2Calls, 1);
});

test('blocked search with time remaining goes to unreached, not errors (N2)', async () => {
  resetLinkedinStats();
  // LinkedInBlocked thrown after all retries exhausted (getPatient's fail path)
  const rows = await fetchLinkedinSearch(
    {
      searches: [{ location: 'Berlin', queries: ['blocked'] }],
      max_total_minutes: 60,
    },
    {
      fetchImpl: async () => res(429, ''),
      sleep: noSleep,
      log() {},
      random: () => 0,
    },
  );
  // After all quick retries + long waits exhausted, LinkedInBlocked is thrown.
  // It should land in unreached, not errors.
  assert.equal(rows.unreached.length, 1);
  assert.equal(rows.unreached[0]!.query, 'blocked');
  assert.equal(rows.errors.length, 0);
});

// N5: pace range tests
test('pace: sleep between two calls is between 7.5 s and 22.5 s (N5)', async () => {
  resetLinkedinStats();
  const sleeps: number[] = [];
  const fakeSleep = async (ms: number): Promise<void> => {
    sleeps.push(ms);
  };
  await linkedinRequest('https://www.linkedin.com/jobs-guest/1', {
    fetchImpl: ok('r1'),
    sleep: fakeSleep,
    random: () => 0.5,
  });
  await linkedinRequest('https://www.linkedin.com/jobs-guest/2', {
    fetchImpl: ok('r2'),
    sleep: fakeSleep,
    random: () => 0.5,
  });
  const paceSleeps = sleeps.filter((ms) => ms >= 1000); // ignore tiny sleeps
  assert.ok(paceSleeps.length >= 1, 'expected at least one pace sleep');
  for (const ms of paceSleeps) {
    assert.ok(
      ms >= 7500 && ms <= 22500,
      `pace sleep ${ms} outside [7500, 22500]`,
    );
  }
});

test('pace: at random=0 sleep is 7500 ms, at random=1 sleep is 22500 ms (N5)', async () => {
  resetLinkedinStats();
  const sleeps: number[] = [];
  const fakeSleep = async (ms: number): Promise<void> => {
    sleeps.push(ms);
  };
  await linkedinRequest('https://www.linkedin.com/jobs-guest/1', {
    fetchImpl: ok('r1'),
    sleep: fakeSleep,
    random: () => 0,
  });
  await linkedinRequest('https://www.linkedin.com/jobs-guest/2', {
    fetchImpl: ok('r2'),
    sleep: fakeSleep,
    random: () => 0,
  });
  const low = sleeps.filter((ms) => ms >= 1000);
  assert.ok(
    low.some((ms) => ms >= 7400 && ms <= 7600),
    `expected ~7500ms sleep, got ${JSON.stringify(low)}`,
  );

  resetLinkedinStats();
  sleeps.length = 0;
  await linkedinRequest('https://www.linkedin.com/jobs-guest/3', {
    fetchImpl: ok('r3'),
    sleep: fakeSleep,
    random: () => 1,
  });
  await linkedinRequest('https://www.linkedin.com/jobs-guest/4', {
    fetchImpl: ok('r4'),
    sleep: fakeSleep,
    random: () => 1,
  });
  const high = sleeps.filter((ms) => ms >= 1000);
  assert.ok(
    high.some((ms) => ms >= 22400 && ms <= 22600),
    `expected ~22500ms sleep, got ${JSON.stringify(high)}`,
  );
});

test('retry backoff uses the full waitsMin sequence (N5)', async () => {
  resetLinkedinStats();
  const sleeps: number[] = [];
  await assert.rejects(
    linkedinRequest('https://www.linkedin.com/jobs-guest/test', {
      fetchImpl: async () => res(429, ''),
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      random: () => 0.5,
      log() {},
    }),
  );
  // 4 quick retries + one long wait per entry in LINKEDIN_PACE.waitsMin
  const longSleeps = sleeps.filter((ms) => ms >= 60000).sort((a, b) => a - b);
  assert.equal(
    longSleeps.length,
    LINKEDIN_PACE.waitsMin.length,
    `expected ${LINKEDIN_PACE.waitsMin.length} long waits, got ${longSleeps.length}`,
  );
  for (let i = 0; i < LINKEDIN_PACE.waitsMin.length; i++) {
    const expected = LINKEDIN_PACE.waitsMin[i]! * 60000;
    const actual = longSleeps[i]!;
    assert.ok(
      actual >= expected * 0.84 && actual <= expected * 1.16,
      `wait ${i}: ${actual} not near ${expected}`,
    );
  }
});

test('linkedinReportLine: out-of-time descriptions reported separately from blocked (N5)', async () => {
  resetLinkedinStats();
  // Blocked description
  await fetchLinkedinJd('blocked-1', {
    fetchImpl: async () => res(429, ''),
    sleep: noSleep,
    log() {},
  });
  // Timed-out description
  await fetchLinkedinJd('timed-1', {
    fetchImpl: async () => {
      throw new OutOfTimeError('deadline reached');
    },
    sleep: noSleep,
    log() {},
    deadline: Date.now() - 1,
  });
  const line = linkedinReportLine();
  assert.ok(line.includes('blocked'), `expected 'blocked' in: ${line}`);
  assert.ok(line.includes('out of time'), `expected 'out of time' in: ${line}`);
  assert.ok(
    !line.match(/\d+ blocked, \d+ blocked/),
    'should not double-report',
  );
});

test('onRaw receives search page and posting bodies; a throwing onRaw is logged and does not stop the fetch', async () => {
  resetLinkedinStats();
  const rawNames: string[] = [];
  const logs: string[] = [];
  const jdHtml = `<div class="show-more-less-html__markup">${'x'.repeat(250)}</div>`;
  const fetchImpl = async (u: string): Promise<FetchResult> =>
    u.includes('search') ? res(200, searchHtml) : res(200, jdHtml);

  await fetchLinkedinSearch(
    {
      searches: [{ location: 'Berlin', queries: ['test'] }],
      max_total_minutes: 60,
    },
    {
      fetchImpl,
      sleep: noSleep,
      log: (m) => logs.push(m),
      onRaw: (name) => rawNames.push(name),
    },
  );
  assert.ok(rawNames.some((n) => n.includes('linkedin-search')));

  await fetchLinkedinJd('42', {
    fetchImpl: ok(jdHtml),
    sleep: noSleep,
    log: (m) => logs.push(m),
    onRaw: (name) => rawNames.push(name),
  });
  assert.ok(rawNames.some((n) => /^\d+-linkedin-posting-42$/.test(n)));

  // Throwing onRaw does not stop the fetch
  const rows = await fetchLinkedinSearch(
    {
      searches: [{ location: 'Berlin', queries: ['test'] }],
      max_total_minutes: 60,
    },
    {
      fetchImpl,
      sleep: noSleep,
      log: (m) => logs.push(m),
      onRaw: () => {
        throw new Error('raw boom');
      },
    },
  );
  assert.ok(rows.length >= 3);
  assert.ok(logs.some((l) => l.includes('raw boom')));
});

describe('stats', () => {
  beforeEach(() => {
    resetLinkedinStats();
  });

  test('counts are exact for a scripted search fetch using LINKEDIN_PACE', async () => {
    // A page 0: 429, 429, 200 (cleared by quick retry attempt 2); A page 1: empty
    // B page 0: 429 ×5, 200 (4 quick retries + 1 long wait); B page 1: empty
    const seqA = [429, 429, 200];
    const seqB = [429, 429, 429, 429, 429, 200];
    const fetchImpl = async (u: string): Promise<FetchResult> => {
      const page = /start=(\d+)/.exec(u)?.[1] === '10' ? 1 : 0;
      const q = /keywords=([^&]+)/.exec(u)?.[1];
      if (page === 1) return res(200, ''); // page 1 always empty → stop paging
      const seq = q === 'A' ? seqA : seqB;
      const st = seq.shift() ?? 200;
      return res(st, st === 200 ? searchHtml : '');
    };
    await fetchLinkedinSearch(
      {
        searches: [{ location: 'Berlin', queries: ['A', 'B'] }],
        max_total_minutes: 60,
      },
      { fetchImpl, sleep: async () => {}, log() {}, random: () => 0.5 },
    );
    const s = linkedinStats();
    // 3 (A page 0) + 1 (A page 1 empty) + 6 (B page 0) + 1 (B page 1 empty) = 11
    assert.equal(s.requests, 11);
    assert.equal(s.blocks, 7); // 2 (A page 0) + 5 (B page 0)
    assert.equal(s.blockedRequests, 2); // 1 URL for A page 0 + 1 URL for B page 0
    assert.deepEqual(s.clearsByAttempt, { 2: 1 }); // A cleared at quick attempt 2; B clears via long wait (not tracked in clearsByAttempt)
    assert.equal(s.longWaits, 1); // B: 1 long sleep
    assert.equal(s.quickSleepMs, 6 * 7500); // 2 (A) + 4 (B) quick sleeps, (5+0.5*5)*1000=7500 each
    // B long wait: LINKEDIN_PACE.waitsMin[0] * 60000 * (0.85+0.5*0.3) = 2 * 60000 * 1.0 = 120000
    assert.equal(s.longSleepMs, 120000);
    assert.equal(s.failed, 0);
  });

  test('formatter output matches expected shape', async () => {
    // A page 0: 429, 200 (cleared by quick retry attempt 1); A page 1: empty (3rd call)
    const seq = [429, 200, 200];
    const fetchImpl = async (u: string): Promise<FetchResult> => {
      const page = /start=(\d+)/.exec(u)?.[1] === '10' ? 1 : 0;
      if (page === 1) return res(200, '');
      const st = seq.shift() ?? 200;
      return res(st, st === 200 ? searchHtml : '');
    };
    await fetchLinkedinSearch(
      {
        searches: [{ location: 'Berlin', queries: ['A'] }],
        max_total_minutes: 60,
      },
      { fetchImpl, sleep: async () => {}, log() {}, random: () => 0.5 },
    );
    const line = linkedinReportLine();
    // 2 HTTP calls for page 0 (429+200) + 1 for page 1 (empty) = 3 requests
    // 1 blocked answer on 1 request, cleared by quick retry at attempt 1
    assert.match(
      line,
      /^linkedin: 3 requests, 1 blocked answers on 1 requests \(1 cleared by quick retry: 1@1\)/,
    );
    assert.ok(line.includes('search: ok'), line);
    assert.ok(line.includes('descriptions: ok'), line);
  });

  test('empty when no LinkedIn requests were made', () => {
    assert.equal(linkedinReportLine(), '');
  });

  test('unreached queries update searchStopped', async () => {
    await fetchLinkedinSearch(
      {
        searches: [{ location: 'Berlin', queries: ['A', 'B'] }],
        max_total_minutes: -1,
      },
      { fetchImpl: async () => res(200, searchHtml), sleep: noSleep, log() {} },
    );
    const line = linkedinReportLine();
    assert.ok(line.includes('search: stopped: 2 queries unreached'), line);
  });

  test('no proxy: network ECONNRESET from LinkedIn gets one transient retry, not a stop', async () => {
    resetLinkedinStats();
    let calls = 0;
    const sleeps: number[] = [];
    const rows = await fetchLinkedinSearch(
      {
        searches: [{ location: 'Berlin', queries: ['A'] }],
        max_total_minutes: 60,
      },
      {
        fetchImpl: () => {
          calls++;
          const inner = Object.assign(new Error('connection reset'), {
            code: 'ECONNRESET',
          });
          throw Object.assign(new TypeError('fetch failed'), { cause: inner });
        },
        sleep: async (ms) => {
          sleeps.push(ms);
        },
        log() {},
      },
    );
    assert.ok(calls >= 2, 'initial attempt + at least one transient retry');
    assert.ok(
      !sleeps.some((ms) => ms >= 60000),
      'no long block waits for network errors',
    );
    assert.equal(rows.length, 0);
  });
});

test('LinkedInBlocked is an Error subclass', () => {
  const e = new LinkedInBlocked('blocked');
  assert.ok(e instanceof Error);
  assert.ok(e instanceof LinkedInBlocked);
  assert.equal(e.message, 'blocked');
});

test('pace: pace wait past a short deadline → OutOfTimeError, no sleep or fetchImpl called (N3)', async () => {
  resetLinkedinStats();
  // First request sets lastRequest = now.
  await linkedinRequest('https://www.linkedin.com/jobs-guest/pace-1', {
    fetchImpl: async () => res(200, 'r1'),
    sleep: noSleep,
    random: () => 0,
  });
  const sleeps: number[] = [];
  let fetchCount = 0;
  // Second request: deadline 5 s < minimum pace gap 7.5 s (random=0) → pace check throws.
  await assert.rejects(
    linkedinRequest('https://www.linkedin.com/jobs-guest/pace-2', {
      fetchImpl: async () => {
        fetchCount++;
        return res(200, 'r2');
      },
      sleep: async (ms: number) => {
        sleeps.push(ms);
      },
      deadline: Date.now() + 5000,
      random: () => 0,
    }),
    OutOfTimeError,
  );
  assert.equal(
    fetchCount,
    0,
    'fetchImpl must not be called when pace deadline check fires',
  );
  assert.equal(
    sleeps.length,
    0,
    'sleep must not be called when pace deadline check fires',
  );
});

test('attempt deadline: sleep advancing clock past deadline stops retries (N3)', async () => {
  resetLinkedinStats();
  const realNow = Date.now;
  let fakeTime = realNow();
  Date.now = () => fakeTime;
  let fetchCount = 0;
  const deadline = fakeTime + 15000;
  try {
    await assert.rejects(
      linkedinRequest('https://www.linkedin.com/jobs-guest/deadline-1', {
        fetchImpl: async () => {
          fetchCount++;
          return res(429, '');
        },
        sleep: async () => {
          fakeTime = deadline + 1;
        },
        deadline,
        random: () => 0,
        log() {},
      }),
      OutOfTimeError,
    );
    // With mutation (if false), the top-of-loop check is off → loop continues → fetchCount > 1.
    assert.equal(
      fetchCount,
      1,
      `expected 1 request before deadline, got ${fetchCount}`,
    );
  } finally {
    Date.now = realNow;
  }
});

test('rawGet: signal timeout shortened to timeLeft when deadline is close (N3)', async () => {
  resetLinkedinStats();
  const timeouts: number[] = [];
  const origTimeout = AbortSignal.timeout.bind(AbortSignal);
  AbortSignal.timeout = (ms: number): AbortSignal => {
    timeouts.push(ms);
    return origTimeout(ms);
  };
  const deadline = Date.now() + 2000;
  try {
    await linkedinRequest('https://www.linkedin.com/jobs-guest/sig-1', {
      fetchImpl: async () => res(200, 'ok'),
      sleep: noSleep,
      deadline,
      random: () => 0,
    });
  } finally {
    AbortSignal.timeout = origTimeout;
  }
  assert.ok(
    timeouts.length >= 1,
    'AbortSignal.timeout should have been called',
  );
  assert.ok(
    timeouts.every((ms) => ms <= 3000),
    `all signal timeouts should be ≤ 3000 ms with 2 s deadline; got: ${JSON.stringify(timeouts)}`,
  );
});

test('rawGet: error body (429) goes to onRaw before the block is re-thrown (N3)', async () => {
  resetLinkedinStats();
  const rawBodies: string[] = [];
  let call = 0;
  await linkedinRequest('https://www.linkedin.com/jobs-guest/raw-1', {
    fetchImpl: async () => {
      call++;
      return call === 1 ? res(429, 'slow down') : res(200, 'ok body');
    },
    sleep: noSleep,
    random: () => 0,
    onRaw: (_name, body) => rawBodies.push(body),
    log() {},
  });
  assert.ok(
    rawBodies.includes('slow down'),
    `expected error body in onRaw; got ${JSON.stringify(rawBodies)}`,
  );
  assert.ok(rawBodies.includes('ok body'), `expected success body in onRaw`);
});

const NOTHING = '<!DOCTYPE html>\n\n<!---->\n';
const search = async (
  fetchImpl: (url: string) => Promise<FetchResult>,
  o: { minutes?: number; remote?: boolean } = {},
) => {
  resetLinkedinStats();
  const logs: string[] = [];
  const { minutes = 600, ...where } = o;
  const rows = await fetchLinkedinSearch(
    {
      searches: [{ location: 'Berlin', ...where, queries: ['A'] }],
      max_total_minutes: minutes,
    },
    { fetchImpl, sleep: noSleep, random: () => 0, log: (l) => logs.push(l) },
  );
  const { errors, unreached } = rows;
  return { found: rows.length, errors, unreached, logs };
};

test('search: an answer that is no page of jobs is an error and its search not reached', async () => {
  for (const body of ['', NOTHING, '<!doctype html><!-- nothing -->']) {
    const r = await search(async () => res(200, body));
    assert.deepEqual([r.errors, r.unreached], [[], []], body);
  }
  const card = '<li><div class="base-card"></div></li>';
  for (const body of [
    '<html>authwall</html>',
    'Sign in',
    '<div></div>',
    card,
  ]) {
    for (const page of [0, 1]) {
      const r = await search(
        async (url) =>
          res(200, url.includes(`start=${page * 10}`) ? body : searchHtml),
        { remote: true },
      );
      assert.equal(r.found, page ? 3 : 0);
      assert.match(
        r.errors[0]?.error ?? '',
        /^"A" @ Berlin: .*no page of jobs/,
      );
      assert.equal(r.errors.length, 1);
      assert.deepEqual(r.unreached, [
        {
          location: 'Berlin',
          query: 'A',
          remote: true,
          why: 'unreadable',
          tries: 1,
        },
      ]);
    }
  }
});

test('search: cards without an id or a title are counted in the log', async () => {
  const broken = searchHtml.replace('data-entity-urn=', 'data-x=');
  const r = await search(async (url) =>
    res(200, url.includes('start=0') ? broken : NOTHING),
  );
  assert.equal(r.found, 2);
  assert.ok(
    r.logs.includes('linkedin: 1 cards without an id or title left out'),
  );
  const whole = await search(async () => res(200, searchHtml));
  assert.ok(!whole.logs.some((l) => l.includes('left out')));
});

test('search: a search not reached says why, and after how many tries of its last page', async () => {
  const why = async (...args: Parameters<typeof search>) => {
    const { unreached } = await search(...args);
    assert.equal(unreached.length, 1);
    return [unreached[0]!.why, unreached[0]!.tries];
  };
  const blocked = async () => res(429);
  const tries = 1 + LINKEDIN_PACE.quickRetries + LINKEDIN_PACE.waitsMin.length;
  assert.deepEqual(await why(blocked), ['blocked', tries]);
  const onPage2 = async (url: string) =>
    url.includes('start=10') ? res(429) : res(200, searchHtml);
  assert.deepEqual(await why(onPage2), ['blocked', tries]);
  // The time ends while it is blocked: before a quick retry, and before a long wait.
  assert.deepEqual(await why(blocked, { minutes: 0.05 }), ['blocked', 1]);
  assert.deepEqual(await why(blocked, { minutes: 1 }), ['blocked', 5]);
  // No block, only no time.
  assert.deepEqual(await why(async () => res(500), { minutes: 0.05 }), [
    'no time',
    1,
  ]);
});
