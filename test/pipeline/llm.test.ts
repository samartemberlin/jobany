import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import {
  callLLM,
  classifyFailure,
  claudeUsage,
  llmConfig,
  type Message,
  QuotaExhausted,
  runClaude,
  type SpawnLike,
} from '../../src/pipeline/llm.ts';
import { cliOut, fakeClaude, outage, usageLimit } from '../support/fake-llm.ts';

const scorer = { provider: 'claude', model: 'sonnet' } as const;
const env = {
  PATH: '/bin',
  HOME: '/h',
  CLAUDE_CODE_OAUTH_TOKEN: 'test-token',
};
const cfg = () => ({ ...llmConfig(scorer, env), wait: async () => {} });
const messages: Message[] = [
  { role: 'system', content: 'GUIDE' },
  { role: 'user', content: 'THE-POSTING' },
];

test('claude gets only its token, PATH and HOME', async () => {
  const { env: passed } = llmConfig(scorer, {
    ...env,
    TRELLO_TOKEN: 't',
    GOOGLE_REFRESH_TOKEN: 'g',
    ANTHROPIC_API_KEY: 'a',
    NODE_OPTIONS: '--require ./x.js',
  });
  assert.deepEqual(passed, env);
  const fake = fakeClaude(() => 'ok');
  await callLLM(cfg(), messages, fake);
  assert.deepEqual(fake.calls[0]?.opts.env, env);
});

test('claude runs without tools, session, settings or commands, in an empty directory', async () => {
  const fake = fakeClaude(() => 'ok');
  await callLLM(cfg(), messages, fake);
  const { args, opts } = fake.calls[0]!;
  const file = args[4]!;
  assert.deepEqual(args, [
    '-p',
    '--output-format',
    'json',
    '--system-prompt-file',
    file,
    '--no-session-persistence',
    '--setting-sources',
    '',
    '--disable-slash-commands',
    '--model',
    'sonnet',
    '--effort',
    'low',
    '--tools',
    '',
    '--strict-mcp-config',
  ]);
  assert.notEqual(opts.cwd, process.cwd());
  assert.deepEqual(fake.calls[0]!.inCwd, []);
});

test('the posting goes to stdin, never into the arguments; text and usage come back', async () => {
  const fake = fakeClaude(() => 'the reply');
  const answers: string[] = [];
  const reply = await callLLM(cfg(), messages, {
    ...fake,
    onAnswer: (s) => answers.push(s),
  });
  assert.equal(fake.calls[0]?.input, 'THE-POSTING');
  assert.ok(!fake.calls[0]?.args.some((a) => a.includes('THE-POSTING')));
  assert.equal(reply.text, 'the reply');
  assert.equal(reply.usage.total_tokens, 652);
  assert.deepEqual(answers, [cliOut({ result: 'the reply' })]);
});

test('the system prompt goes through a file only the user can read, gone after every call', async () => {
  for (const answer of ['ok', outage]) {
    const fake = fakeClaude(() => answer);
    await callLLM(cfg(), messages, fake).catch(() => {});
    const { args, system, modes } = fake.calls[0]!;
    assert.equal(system, 'GUIDE');
    assert.deepEqual(modes, [0o600, 0o700]);
    assert.ok(!args.some((a) => a.includes('GUIDE')));
    assert.equal(existsSync(dirname(args[4]!)), false);
  }
  let file = '';
  const broken = callLLM(cfg(), messages, {
    runImpl: async (args) => {
      file = args[4]!;
      assert.ok(existsSync(file));
      throw new Error('killed by SIGKILL (timeout?)');
    },
  });
  await assert.rejects(broken, QuotaExhausted);
  assert.equal(existsSync(dirname(file)), false);
});

test('calls leave no listeners behind', async () => {
  const count = () =>
    ['exit', 'SIGINT', 'SIGTERM', 'SIGHUP'].map((e) =>
      process.listenerCount(e),
    );
  const before = count();
  await callLLM(
    cfg(),
    messages,
    fakeClaude(() => 'ok'),
  );
  assert.deepEqual(count(), before);
});

test('a stopped process leaves no file behind, and still ends by the signal', async () => {
  const llm = new URL('../../src/pipeline/llm.ts', import.meta.url).href;
  const script = `
    const { callLLM } = await import(${JSON.stringify(llm)});
    const cfg = { model: 'm', env: { CLAUDE_CODE_OAUTH_TOKEN: 't' }, wait: async () => {}, coolUntil: 0 };
    setTimeout(() => {}, 20000);
    const files = [];
    for (const last of [false, true]) callLLM(cfg, [{ role: 'system', content: 'GUIDE' }], {
      runImpl: (args, _input, { cwd }) => {
        files.push(args[4], cwd);
        if (!last) return new Promise(() => {});
        console.log(JSON.stringify(files));
        if (process.argv[1] === 'exit') setTimeout(() => process.exit(0), 50);
        return new Promise(() => {});
      },
    });`;
  for (const how of ['SIGTERM', 'SIGINT', 'SIGHUP', 'exit'] as const) {
    const child = spawn(
      process.execPath,
      ['--input-type=module', '-e', script, how],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    const [out] = await once(child.stdout, 'data');
    const files = JSON.parse(String(out)) as string[];
    assert.equal(files.length, 4);
    const ended = once(child, 'exit');
    if (how !== 'exit') {
      assert.ok(files.every(existsSync), how);
      child.kill(how);
    }
    assert.deepEqual(await ended, how === 'exit' ? [0, null] : [null, how]);
    for (const f of files) assert.equal(existsSync(dirname(f)), false, how);
  }
});

test('without a token nothing is started', async () => {
  const fake = fakeClaude(() => 'ok');
  const noToken = llmConfig(scorer, { PATH: '/bin' });
  await assert.rejects(
    callLLM(noToken, messages, fake),
    (e) =>
      e instanceof QuotaExhausted &&
      !e.transient &&
      /CLAUDE_CODE_OAUTH_TOKEN is missing/.test(e.message),
  );
  assert.equal(fake.calls.length, 0);
});

test('calls are spaced 2 seconds apart, across workers', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  const started: number[] = [];
  const { wait } = llmConfig(scorer, env);
  const all = [1, 2, 3].map(async () => {
    await wait();
    started.push(Date.now() - 1_000_000);
  });
  for (let i = 0; i < 5; i++) {
    await new Promise((r) => setImmediate(r)); // lets the workers go on
    t.mock.timers.tick(1000);
  }
  await Promise.all(all);
  assert.deepEqual(started, [0, 2000, 4000]);
});

test('callLLM waits for its turn', async () => {
  let waited = 0;
  const fake = fakeClaude(() => 'ok');
  const wait = async () => {
    waited++;
    assert.equal(fake.calls.length, 0);
  };
  await callLLM({ ...cfg(), wait }, messages, fake);
  assert.equal(waited, 1);
});

test('a used-up limit stops, and nothing is started until it is over', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const one = cfg();
  const fake = fakeClaude((_, call) => (call === 1 ? usageLimit : 'ok'));
  const limit = (e: unknown) => e instanceof QuotaExhausted && !e.transient;
  await assert.rejects(callLLM(one, messages, fake), limit);
  await assert.rejects(callLLM(one, messages, fake), limit);
  assert.equal(fake.calls.length, 1);
  t.mock.timers.tick(6 * 3600 * 1000);
  assert.equal((await callLLM(one, messages, fake)).text, 'ok');
});

test('an outage or a killed process is transient, and the next call is tried', async () => {
  const transient = (e: unknown) => e instanceof QuotaExhausted && e.transient;
  const one = cfg();
  const answers: string[] = [];
  const failing = fakeClaude(() => outage);
  await assert.rejects(
    callLLM(one, messages, {
      ...failing,
      onAnswer: (s) => answers.push(s),
    }),
    transient,
  );
  assert.deepEqual(answers, [outage.stdout]);
  await assert.rejects(
    callLLM(one, messages, {
      runImpl: async () => {
        throw new Error('killed by SIGKILL');
      },
    }),
    (e) => transient(e) && /SIGKILL/.test((e as Error).message),
  );
  assert.equal(
    (
      await callLLM(
        one,
        messages,
        fakeClaude(() => 'ok'),
      )
    ).text,
    'ok',
  );
});

test('a missing CLI is final', async () => {
  for (const code of ['ENOENT', 'EACCES'])
    await assert.rejects(
      callLLM(cfg(), messages, {
        runImpl: async () => {
          throw Object.assign(new Error('spawn claude'), { code });
        },
      }),
      (e) => e instanceof QuotaExhausted && !e.transient,
      code,
    );
});

test('a job the model does not take is an ordinary error and no reason to wait', async () => {
  const one = cfg();
  const tooLong = {
    code: 1,
    stderr: '',
    stdout: cliOut({ is_error: true, result: 'Prompt is too long' }),
  };
  const fake = fakeClaude((_, call) => (call === 1 ? tooLong : 'ok'));
  let tokens = 0;
  const onTokens = (n: number) => {
    tokens += n;
  };
  await assert.rejects(
    callLLM(one, messages, { ...fake, onTokens }),
    (e) => !(e instanceof QuotaExhausted) && /too long/.test(String(e)),
  );
  assert.equal(tokens, 652);
  assert.equal((await callLLM(one, messages, fake)).text, 'ok');
});

test('each sign of failure is enough: exit code, is_error, or no envelope', async () => {
  for (const run of [
    { code: 1, stderr: '', stdout: cliOut({ result: 'text' }) },
    { code: 0, stderr: '', stdout: cliOut({ is_error: true, result: 'text' }) },
    { code: 0, stderr: '', stdout: 'plain words' },
  ])
    await assert.rejects(
      callLLM(
        cfg(),
        messages,
        fakeClaude(() => run),
      ),
      QuotaExhausted,
    );
});

/** 'final', 'job' or 'passing'. */
const kind = (text: string, status?: number): string => {
  const e = classifyFailure({ code: 1, stdout: '', stderr: '' }, text, status);
  if (!(e instanceof QuotaExhausted)) return 'job';
  return e.transient ? 'passing' : 'final';
};

test('classifyFailure: what is final, what is about the job, what may pass', () => {
  const cases: [string, [string, number?][]][] = [
    [
      'final',
      [
        ['x', 401],
        ['x', 403],
        ['x', 404],
        ['API Error: 403 {}'],
        ['Not logged in'],
        ['usage limit'],
        ["You've hit your session limit", 429],
        ['Your limit · resets 5pm'],
        ["You're out of extra usage"],
        ['Credit balance is too low', 400],
        ['There is an issue with the selected model (x). It may not exist'],
        ['This organization has been disabled.', 400],
      ],
    ],
    [
      'job',
      [
        ['x', 400],
        ['x', 413],
        ['API Error: 400 {}'],
        ['Prompt is too long'],
        ['prompt_too_long'],
        ['unable to respond: appears to violate our Usage Policy'],
        ['Output blocked by content filtering policy'],
      ],
    ],
    [
      'passing',
      [
        ['x'],
        ['rate limited', 429],
        ['API Error: 529 overloaded'],
        ['Connection refused'],
        ['the stream resets', 500],
      ],
    ],
  ];
  for (const [expected, list] of cases)
    for (const [text, status] of list)
      assert.equal(kind(text, status), expected, `${text} ${status}`);
});

test('classifyFailure says what happened', () => {
  const run = { code: 1, stdout: '', stderr: '' };
  const auth = classifyFailure(run, 'Something', 401);
  assert.match(auth.message, /refused the token/);
  assert.match(
    classifyFailure({ ...run, stderr: 'Not logged in' }).message,
    /refused the token/,
  );
  assert.equal(
    classifyFailure({ ...run, code: 2, stdout: 'raw\n  out' }).message,
    'claude error (exit 2): raw out',
  );
});

test('claudeUsage counts cache writes and reads as prompt tokens', () => {
  assert.deepEqual(
    claudeUsage({
      input_tokens: 2,
      cache_creation_input_tokens: 600,
      cache_read_input_tokens: 8,
      output_tokens: 50,
    }),
    { prompt_tokens: 610, completion_tokens: 50, total_tokens: 660 },
  );
  assert.equal(claudeUsage(undefined).total_tokens, 0);
});

// runClaude with `node` in place of `claude`.
const nodeInstead =
  (script: string, seen: unknown[] = []): SpawnLike =>
  (cmd, args, options) => {
    seen.push(cmd, args, options.cwd);
    return spawn(process.execPath, ['-e', script], options);
  };

test('runClaude passes only the given environment', async () => {
  process.env.JOBANY_TEST_LEAK = 'leak';
  try {
    const { stdout } = await runClaude([], '', {
      env: { FOO: '1' },
      cwd: '/',
      spawnImpl: nodeInstead('console.log(Object.keys(process.env).join())'),
    });
    const names = stdout.trim().split(',');
    // macOS adds this one to every process.
    assert.deepEqual(
      names.filter((n) => n !== '__CF_USER_TEXT_ENCODING'),
      ['FOO'],
    );
  } finally {
    delete process.env.JOBANY_TEST_LEAK;
  }
});

test('runClaude: command, arguments, directory, stdin and the exit code', async () => {
  const seen: unknown[] = [];
  const run = await runClaude(['-p'], 'Grüße', {
    env: {},
    cwd: '/',
    spawnImpl: nodeInstead(
      'process.stdin.pipe(process.stdout); process.stderr.write("bad"); process.exitCode = 3',
      seen,
    ),
  });
  assert.deepEqual(run, { code: 3, stdout: 'Grüße', stderr: 'bad' });
  assert.deepEqual(seen, ['claude', ['-p'], '/']);
});

test('runClaude kills a process that takes too long, also one that ignores SIGTERM', async () => {
  let ended: Promise<unknown[]> | undefined;
  const spawnImpl: SpawnLike = (...a) => {
    const child = nodeInstead(
      'process.on("SIGTERM", () => {}); setTimeout(() => {}, 3000)',
    )(...a);
    ended = once(child, 'exit');
    return child;
  };
  await assert.rejects(
    runClaude([], '', { env: {}, cwd: '/', timeoutMs: 300, spawnImpl }),
    /no answer within 0.3 s/,
  );
  assert.deepEqual(await ended, [null, 'SIGKILL']);
});

test('runClaude takes output that comes just after the end', async () => {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  setTimeout(() => child.emit('exit', 0, null), 5);
  setTimeout(() => child.stdout.write('late'), 50);
  setTimeout(() => child.emit('close', 0, null), 100);
  const run = await runClaude([], '', {
    env: {},
    cwd: '/',
    spawnImpl: () => child as unknown as ChildProcess,
  });
  assert.equal(run.stdout, 'late');
});

// It ends at once or stays, and leaves a process behind that keeps the output open for 20 seconds.
const withGrandchild = (rest: string) =>
  nodeInstead(`
    require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20_000)'], { stdio: 'inherit' }).unref();
    process.stdout.write('done'); ${rest}`);

test('runClaude does not wait for a process that claude left behind', async () => {
  const start = Date.now();
  const opts = { env: {}, cwd: '/' };
  const run = await runClaude([], '', {
    ...opts,
    spawnImpl: withGrandchild(''),
  });
  assert.deepEqual([run.code, run.stdout], [0, 'done']);
  await assert.rejects(
    runClaude([], '', {
      ...opts,
      timeoutMs: 500,
      spawnImpl: withGrandchild('setTimeout(() => {}, 20_000)'),
    }),
    /no answer/,
  );
  assert.ok(Date.now() - start < 15_000, `${Date.now() - start} ms`);
});

test('runClaude rejects when the command cannot start or is killed', async () => {
  const spawnImpl: SpawnLike = (_c, args, o) =>
    spawn('/no/such/command', args, o);
  await assert.rejects(runClaude([], '', { env: {}, cwd: '/', spawnImpl }), {
    code: 'ENOENT',
  });
  await assert.rejects(
    runClaude([], '', {
      env: {},
      cwd: '/',
      spawnImpl: nodeInstead('process.kill(process.pid, "SIGTERM")'),
    }),
    /killed by SIGTERM/,
  );
});
