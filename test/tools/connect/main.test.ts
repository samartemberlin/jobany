import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, it, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runConnect } from '../../../tools/connect.ts';
import {
  browse,
  ENV,
  HIDDEN,
  makePrograms,
  type ProgramOptions,
  REPO,
  type Reply,
  run,
  startFakes,
} from './helpers.ts';

// Far from UTC, so a date taken in UTC shows.
process.env.TZ = 'Asia/Tokyo';

const path = (relative: string) =>
  fileURLToPath(new URL(relative, import.meta.url));
const TOOLS = path('../../../tools/');
const ENTRY = path('./run-connect-entry.ts');

const STORED = {
  TRELLO_KEY: ENV.TRELLO_KEY,
  TRELLO_TOKEN: HIDDEN.trello,
  CLAUDE_CODE_OAUTH_TOKEN: HIDDEN.claude,
  GOOGLE_CLIENT_ID: ENV.GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET: ENV.GOOGLE_CLIENT_SECRET,
  GOOGLE_REFRESH_TOKEN: HIDDEN.refresh,
};

function assertHidden(text: string) {
  for (const [name, value] of Object.entries(HIDDEN))
    assert.ok(!text.includes(value), `${name} is visible in: ${text}`);
}

/** Fakes, programs and the deps that lead to them. */
async function setup(
  t: TestContext,
  answers?: Parameters<typeof startFakes>[1],
  o: ProgramOptions = {},
) {
  const fakes = await startFakes(t, answers);
  const programs = makePrograms(t, { googleUrl: fakes.url, ...o });
  const { ghBin, claudeBin } = programs;
  const deps = {
    repo: REPO,
    env: ENV as Record<string, string | undefined>,
    ghBin,
    claudeBin,
    timeoutMs: 10_000,
    ...fakes.endpoints,
  };
  return { fakes, programs, deps };
}

describe('the whole command against the fake services', () => {
  it('stores all three, prints no secret and passes none as an argument', async (t) => {
    const { programs, deps } = await setup(t);
    const config = {
      ...deps,
      services: ['trello', 'claude', 'google'],
      claudeToken: HIDDEN.claude,
    };
    // The browser is a program of its own that talks to our server: one that
    // blocks connect would never get an answer.
    const { code, output } = await run(
      process.execPath,
      [ENTRY, JSON.stringify(config)],
      { PATH: programs.dir },
    );
    assert.equal(code, 0, output);
    for (const name of ['Trello', 'Claude', 'Google'])
      assert.ok(output.includes(`✓ ${name}: `), output);
    assert.ok(output.includes('signed in:\nhttps://trello.com/1/'));
    const { CLAUDE_TOKEN_DATE, ...stored } = programs.stored();
    assert.match(CLAUDE_TOKEN_DATE ?? '', /^\d{4}-\d\d-\d\d$/);
    assert.deepEqual(stored, STORED);
    assertHidden(output);
    assertHidden(JSON.stringify(programs.ghCalls().map((c) => c.args)));
  });

  for (const [signal, expected] of [
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ] as const)
    it(`${signal} while a page is open stops everything and says what was stored`, async (t) => {
      const { programs, deps } = await setup(t, {}, { googleUrl: undefined });
      const config = { ...deps, services: ['claude', 'trello', 'google'] };
      const { code, output } = await run(
        process.execPath,
        [ENTRY, JSON.stringify({ ...config, claudeToken: HIDDEN.claude })],
        { PATH: programs.dir },
        { 'https://trello.com/': signal },
      );
      assert.equal(code, expected, output);
      assert.match(output, /✓ Claude: .*\nStopped\. Nothing else was stored\./);
      assert.doesNotMatch(output, /accounts\.google/);
    });

  it('refuses Claude without a terminal, before its sign-in starts', async (t) => {
    const { programs, deps } = await setup(t);
    const { code, output } = await run(
      process.execPath,
      [ENTRY, JSON.stringify({ ...deps, services: ['claude'] })],
      { PATH: programs.dir },
    );
    assert.equal(code, 1);
    assert.match(output, /✗ Claude: .*needs an interactive terminal/);
    assert.deepEqual(programs.claudeLog(), []);
    assert.deepEqual(programs.ghCalls(), []);
  });
});

// python3 makes the pseudo-terminal: the same on Linux and macOS.
const PTY =
  'import os,pty,sys; sys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:])))';
const noPty =
  spawnSync('python3', ['-c', PTY, 'true']).status === 0
    ? false
    : 'python3 cannot make a pseudo-terminal here';

const onPty = { skip: noPty, concurrency: true };
describe('the hidden prompt on a pseudo-terminal', onPty, () => {
  const PROMPT = 'Paste the token here (it stays hidden): ';

  const onTerminal = async (
    t: TestContext,
    typed: Record<string, Reply>,
    services: string[],
    timeoutMs = 10_000,
    o: ProgramOptions = {},
    // What a terminal shows last can get lost if it closes at once.
    andThen = 'sleep 0.5; exit $code',
  ) => {
    const { programs, deps } = await setup(
      t,
      {},
      { claude: { needsTerminal: true }, ...o },
    );
    const config = JSON.stringify({ ...deps, services, timeoutMs });
    // The shell stays alive on Ctrl-C to show the state of the terminal after.
    const script = `trap : INT; "$@"; export code=$?; echo "== after"; stty -a; ${andThen}`;
    const { code, output } = await run(
      'python3',
      ['-c', PTY, 'sh', '-c', script, 'sh', process.execPath, ENTRY, config],
      { ...process.env, PATH: `${programs.dir}:${process.env.PATH}` },
      typed,
    );
    const [shown = '', after = ''] = output.split('== after');
    for (const on of ['echo', 'icanon', 'isig'])
      assert.match(
        after,
        new RegExp(`(^|[\\s;])${on}($|[\\s;])`),
        `${on} is off, or the output is cut`,
      );
    assertHidden(output);
    return { programs, code, shown, after };
  };

  it('takes a pasted token', async (t) => {
    const r = await onTerminal(t, { [PROMPT]: `${HIDDEN.claude}\r` }, [
      'claude',
    ]);
    assert.equal(r.code, 0, r.shown);
    assert.equal(
      r.programs.stored().CLAUDE_CODE_OAUTH_TOKEN,
      STORED.CLAUDE_CODE_OAUTH_TOKEN,
    );
  });

  // Each way ends in a real shell, where a rest of the token would be shown
  // and run as a command.
  const [first, second] = [HIDDEN.claude.slice(0, 60), HIDDEN.claude.slice(60)];
  const ways: [string, string[], number][] = [
    [
      'a line break inside, Enter a second later',
      [`${first}\r${second}`, '\r'],
      1_000,
    ],
    ['a wide break inside, in one go', [`${first}\r\n${second}\r`], 0],
    [
      'a wide break inside that arrives in pieces',
      [`${first}\r`, '\r', `${second}\r`],
      20,
    ],
    [
      'pieces 300 ms apart',
      [`${first}\r`, second.slice(0, 20), `${second.slice(20)}\r`],
      300,
    ],
    ['paste markers', [`\x1b[200~${first}\r${second}\x1b[201~`, '\r'], 1_000],
    ['a typing error, corrected', [`${first}xy\x7f\x7f${second}\r`], 0],
  ];
  for (const [name, pieces, pauseMs] of ways)
    it(`takes a token with ${name}; nothing reaches the shell`, async (t) => {
      const r = await onTerminal(
        t,
        {
          [PROMPT]: { pieces, pauseMs },
          'AT THE PROMPT> ': { pieces: ['', 'exit $code\r'], pauseMs: 1_500 },
        },
        ['claude'],
        10_000,
        {},
        "PS1='AT THE PROMPT> ' exec sh -i",
      );
      assert.equal(r.code, 0, r.shown + r.after);
      assert.equal(
        r.programs.stored().CLAUDE_CODE_OAUTH_TOKEN,
        STORED.CLAUDE_CODE_OAUTH_TOKEN,
      );
      for (const part of [first, second, second.slice(0, 20), second.slice(20)])
        assert.ok(!(r.shown + r.after).includes(part), r.shown + r.after);
      assert.equal(r.after.split('AT THE PROMPT> ').length, 2, r.after);
    });

  it('leaves nothing for the shell when the time limit cuts off a paste', async (t) => {
    const r = await onTerminal(
      t,
      {
        [PROMPT]: `${first}\r${second}`,
        'AT THE PROMPT> ': { pieces: ['', 'exit $code\r'], pauseMs: 500 },
      },
      ['claude'],
      2_000,
      {},
      "PS1='AT THE PROMPT> ' exec sh -i",
    );
    assert.equal(r.code, 1, r.shown + r.after);
    assert.match(r.shown, /Timed out/);
    assert.ok(!r.after.includes(second), r.after);
  });

  it('says when a token is not complete; Enter ends the wait', async (t) => {
    const r = await onTerminal(
      t,
      { [PROMPT]: `${first}\r`, 'only a part': '\r' },
      ['claude'],
    );
    assert.match(r.shown, /only a part of a token/);
    assert.equal(r.code, 1, r.shown);
    assert.deepEqual(r.programs.stored(), {});
  });

  it('brings back a terminal that Claude left unusable at the time limit', async (t) => {
    const r = await onTerminal(
      t,
      { 'https://accounts.google.com/': '\x03' },
      ['claude', 'google'],
      2_000,
      {
        googleUrl: undefined,
        claude: { needsTerminal: true, lastsMs: 8_000, leavesRaw: true },
      },
    );
    assert.match(r.shown, /✗ Claude: .*Timed out/);
    assert.equal(r.code, 130, r.shown);
  });

  it('Ctrl-C ends the whole command and says what was stored', async (t) => {
    const r = await onTerminal(t, { [PROMPT]: '\x03' }, [
      'trello',
      'claude',
      'google',
    ]);
    assert.equal(r.code, 130, r.shown);
    assert.match(
      r.shown,
      /✓ Trello: TRELLO_KEY and TRELLO_TOKEN stored\.\r\nStopped\. Nothing else/,
    );
    assert.deepEqual(Object.keys(r.programs.stored()), [
      'TRELLO_KEY',
      'TRELLO_TOKEN',
    ]);
    assert.doesNotMatch(r.shown, /accounts\.google/);
  });

  it('Ctrl-C inside Claude, which keeps it to itself, ends the whole command', async (t) => {
    const r = await onTerminal(t, {}, ['trello', 'claude', 'google'], 5_000, {
      claude: { exit: 130 },
    });
    assert.equal(r.code, 130, r.shown);
    assert.match(r.shown, /TRELLO_TOKEN stored\.\r\nStopped\. Nothing else/);
    assert.doesNotMatch(r.shown, /accounts\.google/);
  });

  it('Ctrl-D cancels Claude and goes on with Google, typing visible again', async (t) => {
    const r = await onTerminal(
      t,
      {
        [PROMPT]: '\x04',
        'https://accounts.google.com/': 'typed later\r',
        'typed later': '\x03',
      },
      ['claude', 'google'],
      3_000,
      { googleUrl: undefined },
    );
    assert.match(r.shown, /typed later/);
    assert.match(r.shown, /✗ Claude: .*cancelled/);
    assert.equal(r.code, 130, r.shown);
  });

  it('ends at the time limit', async (t) => {
    const r = await onTerminal(t, {}, ['claude'], 2_000);
    assert.equal(r.code, 1, r.shown);
    assert.match(r.shown, /✗ Claude: .*Timed out/);
  });
});

describe('runConnect', () => {
  const connect = async (
    t: TestContext,
    services: Parameters<typeof runConnect>[0],
    answers?: Parameters<typeof startFakes>[1],
    o?: ProgramOptions,
    env: Record<string, string | undefined> = ENV,
  ) => {
    const { fakes, programs, deps } = await setup(t, answers, o);
    const said: [string, number][] = [];
    const results = await runConnect(services, {
      ...deps,
      env,
      port: 0,
      open: (url) => void browse(url, fakes.url),
      readToken: async () => HIDDEN.claude,
      now: () => new Date('2027-06-14T20:00:00Z'),
      say: (line) => said.push([line, programs.ghCalls().length]),
    });
    return { results, programs, said };
  };

  it('stores nothing when the test of a token fails, and goes on', async (t) => {
    const no = { status: 401, body: '{}' };
    const { results, programs } = await connect(
      t,
      ['trello', 'claude', 'google'],
      { trello: no, claude: no, drive: no },
    );
    assert.deepEqual(
      results.map((r) => [r.name, r.ok]),
      [
        ['Trello', false],
        ['Claude', false],
        ['Google', false],
      ],
    );
    assert.deepEqual(programs.ghCalls(), []);
  });

  it("names what was stored when storing fails halfway, with gh's message", async (t) => {
    const { results } = await connect(
      t,
      ['trello', 'google'],
      {},
      {
        ghFails: {
          'secret set TRELLO_TOKEN': 'no access',
          'secret set GOOGLE_CLIENT_ID': 'no access',
        },
      },
    );
    assert.deepEqual(
      results.map((r) => r.message),
      [
        'Trello sign-in failed: gh secret set TRELLO_TOKEN: no access (already stored: TRELLO_KEY — run again)',
        'Google sign-in failed: gh secret set GOOGLE_CLIENT_ID: no access',
      ],
    );
  });

  it('says whose account it is, in one clean line, before storing', async (t) => {
    const { said } = await connect(t, ['google']);
    assert.deepEqual(said, [['Signed in to Google as jobs@example.com.', 0]]);
    assert.deepEqual((await connect(t, ['trello'])).said, [
      ['Signed in to Trello as jobs[2Kperson.', 0],
    ]);
  });

  it('asks the real addresses when none are given', async (t) => {
    const fakes = await startFakes(t);
    const programs = makePrograms(t);
    const e = fakes.endpoints;
    const real: Record<string, string> = {
      'https://api.trello.com/1/members/me?fields=username':
        e.trelloValidateEndpoint,
      'https://api.anthropic.com/v1/models': e.claudeValidateEndpoint,
      'https://oauth2.googleapis.com/token': e.googleTokenEndpoint,
      'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)':
        e.googleValidateEndpoint,
    };
    const fetchLocal = globalThis.fetch;
    // Nothing but these and our own server is let through.
    t.mock.method(
      globalThis,
      'fetch',
      async (to: string | URL, init?: RequestInit) => {
        const address = String(to);
        const local = address.startsWith('http://127.0.0.1:');
        const target = local ? address : real[address];
        assert.ok(target, `unexpected address ${address}`);
        return fetchLocal(target, init);
      },
    );
    const results = await runConnect(['trello', 'claude', 'google'], {
      repo: REPO,
      env: ENV,
      ghBin: programs.ghBin,
      claudeBin: programs.claudeBin,
      port: 0,
      open: (url) => void browse(url, fakes.url),
      readToken: async () => HIDDEN.claude,
      say: () => {},
    });
    assert.deepEqual(
      results.map((r) => r.ok),
      [true, true, true],
      JSON.stringify(results),
    );
  });

  it('sets CLAUDE_TOKEN_DATE to the local date', async (t) => {
    const { programs } = await connect(t, ['claude']);
    assert.equal(programs.stored().CLAUDE_TOKEN_DATE, '2027-06-15');
  });

  it('names a missing value and where it comes from, and goes on', async (t) => {
    const { results } = await connect(
      t,
      ['trello', 'google', 'claude'],
      {},
      {},
      { GOOGLE_CLIENT_ID: 'id' },
    );
    assert.match(
      results[0]?.message ?? '',
      /TRELLO_KEY is not set.*trello\.com/,
    );
    assert.match(
      results[1]?.message ?? '',
      /GOOGLE_CLIENT_SECRET is not set.*from the owner/,
    );
    assert.equal(results[2]?.ok, true);
  });

  it('reads only its three values from the environment', async (t) => {
    const read = new Set<string>();
    const env = new Proxy(ENV as Record<string, string | undefined>, {
      get: (target, name: string) => {
        read.add(name);
        return target[name];
      },
    });
    await connect(t, ['trello', 'claude', 'google'], {}, {}, env);
    assert.deepEqual([...read].sort(), Object.keys(ENV).sort());

    const files = readdirSync(`${TOOLS}connect`).map((f) => `connect/${f}`);
    const uses = ['connect.ts', ...files].flatMap((f) =>
      readFileSync(TOOLS + f, 'utf8')
        .split('\n')
        .filter((line) => /process\.env|process\[/.test(line))
        .map((line) => line.trim()),
    );
    assert.deepEqual(uses, ['env: process.env,']);
  });
});

describe('tools/connect.ts before any sign-in', () => {
  // Only Trello, without its key and with nothing but fakes on PATH: even if
  // a check were missing, no real page or service could be reached.
  const start = (programs: { dir: string }, args?: string[]) =>
    run(
      process.execPath,
      [`${TOOLS}connect.ts`, ...(args ?? ['trello', '--repo', REPO])],
      { PATH: programs.dir, GH_HOST: 'evil.example' },
    );

  it('prints the usage and exits 2 for wrong arguments', async (t) => {
    const programs = makePrograms(t);
    for (const args of [
      ['trollo', '--repo', REPO],
      ['trello', 'google', '--repo', REPO],
      ['trello'],
      ['trello', '--repo', 'noslash'],
      ['trello', '--repo', 'evil.example/owner/private'],
      ['trello', '--repo', REPO, '--other'],
    ]) {
      const { code, output } = await start(programs, args);
      assert.equal(code, 2, `${args}: ${output}`);
      assert.match(output, /Usage: /);
    }
    assert.deepEqual(programs.ghCalls(), []);
  });

  it('passes the checks with a private repo', async (t) => {
    const { code, output } = await start(makePrograms(t));
    assert.equal(code, 1);
    assert.match(output, /^✗ Trello: .*TRELLO_KEY is not set/);
  });

  it('stops when gh is missing', async () => {
    const { code, output } = await start({ dir: '/nonexistent' });
    assert.equal(code, 1);
    assert.match(output, /^gh is not installed.*\n$/);
  });

  const refusals: [string, ProgramOptions, RegExp][] = [
    [
      'gh is not signed in',
      { ghFails: { 'auth status': 'no' } },
      /^gh is not authenticated.*\n$/,
    ],
    [
      'the repo cannot be reached',
      { ghFails: { 'repo view': 'not found' } },
      /^Cannot reach repo owner\/private.*\n$/,
    ],
    [
      'the repo is public',
      { visibility: 'PUBLIC' },
      /^Repo owner\/private is not private.*\n$/,
    ],
    [
      'the person may only read the repo',
      { viewerPermission: 'READ' },
      /^You cannot write to owner\/private.*\n$/,
    ],
    [
      'the repo is visible to a whole company',
      { visibility: 'INTERNAL' },
      /^Repo owner\/private is not private.*\n$/,
    ],
  ];
  for (const [name, options, message] of refusals)
    it(`stops when ${name}`, async (t) => {
      const { code, output } = await start(makePrograms(t, options));
      assert.equal(code, 1);
      assert.match(output, message);
    });
});
