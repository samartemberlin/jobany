import assert from 'node:assert/strict';
import test from 'node:test';
import { QuotaExhausted } from '../../src/pipeline/llm.ts';
import {
  type ScoreAllOpts,
  scoreAll,
  scoreContext,
  scoreJob,
} from '../../src/pipeline/score.ts';
import { buildMessages } from '../../src/score/frame.ts';
import { promptVersion } from '../../src/score/version.ts';
import {
  cliOut,
  config,
  failure,
  fakeClaude,
  fakeContext,
  fakeJob,
  fakeReply,
  fakeSent,
  goodAnswer,
  outage,
  usageLimit,
} from '../support/fake-llm.ts';

const log = () => {};
const today = '2027-01-05';
const jobs = (...keys: string[]) => keys.map((key) => fakeJob({ key }));
const keysOf = (list: { key: string }[]) => list.map((x) => x.key);

test('scoreContext takes prompts, points and model from the config', () => {
  const ctx = scoreContext(config, {});
  assert.equal(ctx.scoring, config.prompts.scoring);
  assert.equal(ctx.about, config.prompts.about);
  assert.equal(ctx.points, config.points);
  assert.equal(ctx.llm.model, config.settings.scorer.model);
});

test('scoreJob returns the checked reply, and the sum, and sends the prompt', async () => {
  const ctx = fakeContext();
  const fake = fakeClaude(goodAnswer);
  const r = await scoreJob(ctx, fakeJob(), { ...fake, today, log });
  assert.equal(r.key, 'ashby:77');
  assert.equal(r.reply.fit, 7);
  assert.equal(r.sum.total, 5);
  assert.equal(r.cutAt, null);
  assert.equal(
    fake.calls[0]?.input,
    buildMessages(ctx, fakeSent())[1]?.content,
  );
  assert.equal(r.tokens, 652);
  assert.equal(r.version, promptVersion(ctx));
  assert.equal(r.model, 'haiku');
});

test('scoreJob gives a deadline without a year the year of the scoring', async () => {
  const job = fakeJob({ jd: 'workshops, apply by 20.1.' });
  const answer = JSON.stringify(
    fakeReply({ points: [], deadline: '2000-01-20' }),
  );
  const fake = fakeClaude((_, call) => (call === 2 ? 'broken' : answer));
  const deadlineOn = async (day: string) =>
    (await scoreJob(fakeContext(), job, { ...fake, today: day, log })).reply
      .deadline;
  assert.equal(await deadlineOn('2027-01-05'), '2027-01-20');
  assert.equal(await deadlineOn('2027-01-21'), '2028-01-20');
});

test('scoreJob leaves dropped points out of the sum and logs them, and a cut, on one line each', async () => {
  const lines: string[] = [];
  const answer = JSON.stringify(
    fakeReply({
      deadline: '2027-01-20',
      points: [
        { id: 'german_good', quote: 'not\nthere' },
        { id: 'made\nup', quote: 'workshops' },
      ],
    }),
  );
  const r = await scoreJob(
    fakeContext(),
    fakeJob({ jd: 'workshops '.repeat(2000), company: 'c'.repeat(301) }),
    { ...fakeClaude(() => answer), today, log: (l) => lines.push(l) },
  );
  assert.equal(r.sum.total, 7);
  assert.equal(r.cutAt, 15_000);
  assert.equal(r.droppedPoints.length, 2);
  assert.deepEqual(lines, [
    'ashby:77: posting cut at 15000 characters',
    'ashby:77: company cut at 300 characters',
    'ashby:77: point german_good dropped, quote not found: "not there"',
    'ashby:77: point made up dropped, unknown id: "workshops"',
    'ashby:77: deadline dropped, 2027-01-20 is not written there',
  ]);
});

test('scoreJob: a quote from behind the cut is no quote', async () => {
  const job = fakeJob({
    jd: `${'x '.repeat(7500)}gute Deutschkenntnisse in Wort und Schrift`,
  });
  const fake = fakeClaude(goodAnswer);
  const r = await scoreJob(fakeContext(), job, { ...fake, today, log });
  assert.equal(r.cutAt, 15_000);
  assert.equal(r.droppedPoints[0]?.why, 'quote not found');
  assert.ok(!fake.calls[0]?.input.includes('Deutschkenntnisse'));
});

test('a broken reply gets exactly one more try', async () => {
  const once = fakeClaude((key, call) => (call === 1 ? 'no' : goodAnswer(key)));
  const r = await scoreJob(fakeContext(), fakeJob(), { ...once, today, log });
  assert.equal(once.calls.length, 2);
  assert.equal(r.reply.fit, 7);
  assert.equal(r.tokens, 2 * 652);

  const always = fakeClaude(() => 'no');
  await assert.rejects(
    scoreJob(fakeContext(), fakeJob(), { ...always, today, log }),
    /not JSON/,
  );
  assert.equal(always.calls.length, 2);
});

test('onRaw gets the prompt as sent and every answer, broken and failed ones too', async () => {
  const raw: [string, string][] = [];
  const onRaw = (name: string, body: string) => void raw.push([name, body]);
  const ctx = fakeContext();
  const fake = fakeClaude((key, call) =>
    call === 1 ? 'broken' : goodAnswer(key),
  );
  await scoreJob(ctx, fakeJob(), { ...fake, today, onRaw, log });
  const [system, user] = buildMessages(ctx, fakeSent());
  assert.deepEqual(
    raw.map(([, body]) => body),
    [
      `[system]\n${system!.content}\n\n[user]\n${user!.content}`,
      cliOut({ result: 'broken' }),
      cliOut({ result: goodAnswer('ashby:77') }),
    ],
  );
  assert.match(raw[0]![0], /^\d+-score-ashby_77-prompt$/);
  assert.match(raw[1]![0], /^\d+-score-ashby_77-answer$/);

  raw.length = 0;
  const down = fakeClaude(() => outage);
  await assert.rejects(
    scoreJob(ctx, fakeJob(), { ...down, today, onRaw, log }),
  );
  assert.equal(raw.at(-1)?.[1], outage.stdout);
});

const all = (
  answer: Parameters<typeof fakeClaude>[0],
  keys: string[],
  opts: Partial<ScoreAllOpts> = {},
) => {
  const fake = fakeClaude(answer);
  const run = scoreAll(fakeContext(), jobs(...keys), {
    ...fake,
    today,
    log,
    outagePauseMs: 5,
    ...opts,
  });
  return { fake, run };
};

test('scoreAll calls onResult once per scored job', async () => {
  const seen: string[] = [];
  const { run } = all(goodAnswer, ['a', 'b', 'c', 'd'], {
    onResult: async (r) => void seen.push(r.key),
  });
  const r = await run;
  assert.deepEqual(seen.sort(), ['a', 'b', 'c', 'd']);
  assert.deepEqual(keysOf(r.results).sort(), ['a', 'b', 'c', 'd']);
  assert.equal(r.tokens, 4 * 652);
  assert.deepEqual([r.errors, r.aborted, r.left], [[], null, 0]);
});

test('scoreAll: a bad reply is an error of that job only', async () => {
  const { run } = all(
    (key) => (key === 'a' ? 'no' : goodAnswer(key)),
    ['a', 'b'],
    { concurrency: 1 },
  );
  const r = await run;
  assert.deepEqual(keysOf(r.results), ['b']);
  assert.deepEqual(r.errors, [{ key: 'a', error: 'the reply is not JSON' }]);
  assert.equal(r.tokens, 3 * 652); // both tries of a, and b
  assert.equal(r.aborted, null);
});

test('scoreAll: a failing onResult ends the run with its error, and no more scores are paid for', async () => {
  const lines: string[] = [];
  const { fake, run } = all(goodAnswer, ['a', 'b', 'c', 'd'], {
    concurrency: 1,
    log: (l) => lines.push(l),
    onResult: async (r) => {
      // Would be a used-up limit or an outage if the model said it.
      if (r.key === 'b') throw new QuotaExhausted('board down', true);
    },
  });
  await assert.rejects(run, (e) => e instanceof QuotaExhausted);
  assert.deepEqual(keysOf(fake.calls), ['a', 'b']);
  assert.deepEqual(lines, [
    'scoring stopped: score of b not stored: board down',
  ]);
});

test('scoreAll stops at a used-up limit and leaves the rest', async () => {
  const keys = Array.from({ length: 20 }, (_, i) => `j${i}`);
  const lines: string[] = [];
  const { fake, run } = all(() => usageLimit, keys, {
    concurrency: 2,
    log: (l) => lines.push(l),
  });
  const r = await run;
  assert.match(r.aborted ?? '', /usage limit reached/);
  assert.ok(fake.calls.length <= 2);
  assert.ok(!lines.some((l) => l.includes('pausing')));
  assert.equal(r.errors.length + r.left, 20);
  assert.ok(r.left >= 18);
});

test('scoreAll honours the time budget', async () => {
  const { fake, run } = all(goodAnswer, ['a'], { deadline: Date.now() - 1 });
  const r = await run;
  assert.equal(r.aborted, 'time budget used up');
  assert.equal(r.left, 1);
  assert.equal(fake.calls.length, 0);
});

test('scoreAll rides out an outage that hits all workers at once', async () => {
  const lines: string[] = [];
  const { run } = all(
    (key, call) => (call <= 3 ? outage : goodAnswer(key)),
    ['a', 'b', 'c', 'd'],
    { log: (l) => lines.push(l) },
  );
  const r = await run;
  assert.equal(r.aborted, null);
  assert.equal(r.results.length, 4);
  assert.equal(lines.filter((l) => l.includes('pausing')).length, 1);
});

test('scoreAll gives up after two pauses without a score', async () => {
  const { fake, run } = all(() => outage, ['a', 'b', 'c', 'd', 'e'], {
    concurrency: 1,
  });
  const r = await run;
  assert.match(r.aborted ?? '', /overloaded/);
  assert.equal(fake.calls.length, 3);
  assert.equal(new Set(keysOf(fake.calls)).size, 3);
  assert.equal(r.errors.length + r.left, 5);
});

test('scoreAll: one job gets at most two attempts and is no outage by itself', async () => {
  const lines: string[] = [];
  const { fake, run } = all(() => outage, ['a'], { log: (l) => lines.push(l) });
  const r = await run;
  assert.equal(fake.calls.length, 2);
  assert.deepEqual(keysOf(r.errors), ['a']);
  assert.equal(r.aborted, null);
  assert.equal(lines.filter((l) => l.includes('pausing')).length, 1);
});

test('scoreAll makes no pause that would end after the deadline', async () => {
  const { fake, run } = all(() => outage, ['a', 'b'], {
    concurrency: 1,
    outagePauseMs: 2000,
    deadline: Date.now() + 1000,
  });
  assert.match((await run).aborted ?? '', /overloaded/);
  assert.equal(fake.calls.length, 1);
});

test('scoreAll: jobs that always fail do not keep the others from a score', async () => {
  const bad = ['a', 'b', 'c'];
  const { run } = all(
    (key) => (bad.includes(key) ? outage : goodAnswer(key)),
    ['a', 'd', 'b', 'e', 'c', 'f'],
    { concurrency: 1 },
  );
  const r = await run;
  assert.deepEqual(keysOf(r.results).sort(), ['d', 'e', 'f']);
  assert.equal(r.errors.length + r.left, 3);
});

test('scoreAll tries a failed job again only after all others', async () => {
  const { fake, run } = all(
    (key) => (key === 'a' ? outage : goodAnswer(key)),
    ['a', 'b', 'c', 'd'],
    { concurrency: 1 },
  );
  await run;
  const order = keysOf(fake.calls);
  assert.deepEqual([order[0], order.at(-1), order.length], ['a', 'a', 5]);
});

test('scoreAll: ten bad jobs in a row at the front cost none of the 30 good ones', async () => {
  const keys = Array.from(
    { length: 40 },
    (_, i) => `${i < 10 ? 'bad' : 'ok'}${i}`,
  );
  for (const [why, pauses] of [
    ['Prompt is too long', 0],
    ['something broke', 20],
  ] as const) {
    const lines: string[] = [];
    const { fake, run } = all(
      (key) => (key.startsWith('bad') ? failure(why) : goodAnswer(key)),
      keys,
      { log: (l) => lines.push(l) },
    );
    const r = await run;
    assert.equal(r.results.length, 30, why);
    assert.equal(r.errors.length + r.left, 10, why);
    assert.ok(lines.filter((l) => l.includes('pausing')).length <= pauses, why);
    const tries = keys.map((k) => fake.calls.filter((c) => c.key === k).length);
    assert.ok(Math.max(...tries) <= 2, why);
  }
});
