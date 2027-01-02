import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { load } from 'js-yaml';
import { run } from '../../src/run/setup.ts';
import { COLUMNS } from '../../src/trello/columns.ts';
import { fakeDrive, KEYS as GOOGLE } from '../support/fake-drive.ts';
import { FakeTrello, KEY, shortId, TOKEN } from '../support/fake-trello.ts';

const REPO = new URL('../..', import.meta.url).pathname;
const SCORES = Array.from({ length: 11 }, (_, n) => `Score ${n}`);
const AGAIN =
  'Then run setup again. It finds what is there and makes only the rest.';
const INVITE =
  "If you can't see the board in Trello, the Trello key belongs to another account. Invite yourself to the board from that account.";
const ENV = {
  TRELLO_KEY: KEY,
  TRELLO_TOKEN: TOKEN,
  GOOGLE_CLIENT_ID: GOOGLE.clientId,
  GOOGLE_CLIENT_SECRET: GOOGLE.clientSecret,
  GOOGLE_REFRESH_TOKEN: GOOGLE.refreshToken,
};

let root: string;
before(() => {
  root = mkdtempSync(join(tmpdir(), 'jobany-'));
});
after(() => rmSync(root, { recursive: true }));

/** An account with one workspace and nothing in it, and an empty Drive. */
function services() {
  const trello = new FakeTrello();
  const workspace = trello.id();
  trello.workspaces.set(workspace, 'Job search');
  const drive = fakeDrive();

  return {
    trello,
    drive,
    workspace,
    /** What was asked of Trello other than reading. */
    writes: () =>
      trello.requests
        .filter((r) => r.method !== 'GET')
        .map((r) => `${r.method} ${r.path}`),
    columns: (boardId: string) =>
      [...trello.lists.values()]
        .filter((l) => l.idBoard === boardId && !l.closed)
        .sort((a, b) => a.pos - b.pos)
        .map((l) => l.name),
    labels: (boardId: string) =>
      [...trello.labels.values()]
        .filter((l) => l.idBoard === boardId)
        .map((l) => `${l.name} ${l.color}`),
    addJobany: (permissionLevel = 'private', closed = false) =>
      trello.addBoard(permissionLevel, {
        name: 'Jobany',
        idOrganization: workspace,
        closed,
      }),
    async run(
      settings: Record<string, string> = { workspace_id: workspace },
      env: Record<string, string> = ENV,
    ) {
      const dir = mkdtempSync(join(root, 'c-'));
      const before = Object.entries(settings)
        .map(([name, value]) => `${name}: ${JSON.stringify(value)}\n`)
        .join('');
      writeFileSync(join(dir, 'settings.yml'), before || '{}\n');
      const printed: string[] = [];
      const { text, code } = await run(dir, env, {
        fetch: (input, init) =>
          String(input).startsWith('https://api.trello.com/')
            ? trello.fetch(input, init)
            : drive.fetch(input, init),
        sleep: async () => {},
        print: (line) => printed.push(line),
      });
      // The config is never written.
      assert.deepEqual(readdirSync(dir), ['settings.yml']);
      assert.equal(
        readFileSync(join(dir, 'settings.yml'), 'utf8'),
        before || '{}\n',
      );
      const all = printed.join('\n') + text;
      for (const key of Object.values(ENV))
        assert.ok(!all.includes(key), 'a key in the output');
      drive.verify();
      const ids = load(text.split('with these names:\n')[1] ?? '{}') as {
        board_id?: string;
        drive_root_id?: string;
      };
      return { text, code, ...ids };
    },
  };
}

describe('setup', () => {
  it('makes a private board with columns and labels, and the folders', async () => {
    const s = services();
    const { text, code, board_id = '', drive_root_id } = await s.run();
    assert.deepEqual(
      [...s.trello.boards.values()],
      [
        {
          id: board_id,
          name: 'Jobany',
          idOrganization: s.workspace,
          closed: false,
          permissionLevel: 'private',
        },
      ],
    );
    assert.deepEqual(s.columns(board_id), [
      'To apply',
      'Applied',
      'Interview',
      'Rejected',
      'Closed',
      'Irrelevant',
    ]);
    assert.deepEqual(s.labels(board_id), [
      ...['Score 0 red', 'Score 1 red', 'Score 2 red', 'Score 3 red'],
      ...['Score 4 yellow', 'Score 5 yellow', 'Score 6 yellow'],
      ...['Score 7 green', 'Score 8 green', 'Score 9 green', 'Score 10 green'],
    ]);
    assert.deepEqual(
      s.drive.files.map((f) => s.drive.path(f.id)),
      [
        'Job search',
        'Job search / Originals',
        'Job search / Base',
        'Job search / Jobs',
      ],
    );
    assert.equal(drive_root_id, s.drive.files[0]?.id);
    assert.equal(
      text,
      `Made: board, ${[...COLUMNS.map((c) => `column ${c}`), ...SCORES.map((l) => `label ${l}`)].join(', ')}
Found: nothing
${INVITE}
Google Drive: all folders are there

Put into config/settings.yml, in place of the lines with these names:
board_id: "${board_id}"
drive_root_id: "${drive_root_id}"
`,
    );
    assert.equal(code, 0);
  });

  it('makes nothing the second time, with or without the ids in the config', async () => {
    const s = services();
    const first = await s.run();
    const files = s.drive.files.length;
    s.trello.requests = [];
    const configs: Record<string, string>[] = [
      { workspace_id: s.workspace },
      { board_id: first.board_id!, drive_root_id: first.drive_root_id! },
    ];
    for (const settings of configs) {
      const again = await s.run(settings);
      assert.equal(again.board_id, first.board_id);
      assert.equal(again.drive_root_id, first.drive_root_id);
      assert.match(
        again.text,
        /^Made: nothing\nFound: board, column To apply,/,
      );
      assert.ok(!again.text.includes(INVITE));
      assert.equal(again.code, 0);
    }
    assert.deepEqual(s.writes(), []);
    assert.equal(s.drive.files.length, files);
  });

  it('finds the board by its id, whatever its name', async () => {
    const s = services();
    s.addJobany();
    const mine = s.trello.addBoard('private', { name: 'Work' });
    const { board_id } = await s.run({
      workspace_id: s.workspace,
      board_id: ` ${mine} `,
    });
    assert.equal(board_id, mine);
  });

  it('takes only an open board of that name in that workspace', async () => {
    const s = services();
    const others = [
      s.addJobany('private', true),
      s.trello.addBoard('private', { name: 'Jobany' }),
      s.trello.addBoard('private', {
        name: 'Jobany old',
        idOrganization: s.workspace,
      }),
    ];
    const { board_id, text } = await s.run();
    assert.ok(board_id && !others.includes(board_id));
    assert.doesNotMatch(text, /Jobany old/);
    assert.equal((await s.run()).board_id, board_id);
  });

  it('stops at two boards of that name', async () => {
    const s = services();
    s.addJobany();
    s.addJobany();
    const { text, code } = await s.run();
    assert.equal(
      text,
      `Made: nothing
Found: nothing

NOT FINISHED
Trello: the workspace has 2 open boards named "Jobany". Rename or close all but one, or put the id of the right one into board_id in config/settings.yml.
Google Drive: not looked at yet, the board comes first.
${AGAIN}
`,
    );
    assert.equal(code, 1);
    assert.deepEqual(s.writes(), []);
  });

  for (const how of ['by name', 'by id'])
    it(`stops at a board that isn't private, found ${how}, and doesn't touch it`, async () => {
      const s = services();
      const id = s.addJobany('org');
      const { text, code, board_id } = await s.run({
        workspace_id: s.workspace,
        ...(how === 'by id' && { board_id: id }),
      });
      assert.match(text, /\nTrello: the board isn't private\. Set its /);
      assert.equal(code, 1);
      assert.equal(board_id, undefined);
      assert.deepEqual(s.writes(), []);
      assert.equal(s.trello.boards.get(id)?.permissionLevel, 'org');
    });

  it('stops at an id that opens no board, and makes none', async () => {
    const s = services();
    for (const board_id of ['abc', '../members/me']) {
      const { text, code } = await s.run({
        workspace_id: s.workspace,
        board_id,
      });
      assert.match(text, /\nTrello: this account can't read the board\./);
      assert.match(text, /^Made: nothing\nFound: nothing\n/);
      assert.equal(code, 1);
    }
    assert.deepEqual(s.writes(), []);
  });

  it('adds only what is missing, in its place', async () => {
    const s = services();
    const id = s.addJobany();
    const add = (name: string) => s.trello.addList(id, name);
    add('My notes');
    add('Interview');
    add('Applied');
    add('Jan 05 · 03:10');
    add('Irrelevant');
    add('Closed').closed = true;
    s.trello.addLabel(id, 'Score 3', 'purple');
    s.trello.addLabel(id, 'Remote', 'blue');
    const { text, code } = await s.run();
    assert.equal(code, 0);
    assert.deepEqual(s.columns(id), [
      'To apply',
      'My notes',
      'Interview',
      'Rejected',
      'Applied',
      'Jan 05 · 03:10',
      'Closed',
      'Irrelevant',
    ]);
    assert.match(
      text,
      /^Made: column To apply, column Rejected, column Closed, label Score 0, label Score 1, label Score 2, label Score 4, /,
    );
    assert.match(
      text,
      /\nFound: board, column Applied, column Interview, column Irrelevant, label Score 3\n/,
    );
    const labels = s.labels(id);
    assert.equal(labels.length, 12);
    assert.deepEqual(labels.slice(0, 2), ['Score 3 purple', 'Remote blue']);
    assert.deepEqual(
      new Set(s.writes()),
      new Set(['POST /lists', 'POST /labels']),
    );
  });

  it('puts Rejected before the run columns, and Closed at the end without Irrelevant', async () => {
    const s = services();
    const id = s.addJobany();
    // Trello doesn't promise an order.
    s.trello.addList(id, 'Jan 05 · 03:10', 400);
    s.trello.addList(id, 'Interview', 300);
    s.trello.addList(id, 'Applied', 200);
    s.trello.addList(id, 'To apply', 100);
    await s.run();
    assert.deepEqual(s.columns(id).slice(3), [
      'Rejected',
      'Jan 05 · 03:10',
      'Closed',
      'Irrelevant',
    ]);
  });

  it('without a workspace_id, lists the workspaces but no boards', async () => {
    const s = services();
    const second = s.trello.id();
    s.trello.workspaces.set(second, 'Club\n::error::x ##[error]y');
    const third = s.trello.id();
    s.trello.workspaces.set(third, 'berlin.jobs');
    s.trello.addBoard('private', { name: 'Secret', idOrganization: second });
    const { text, code } = await s.run({});
    assert.equal(
      text,
      `Made: nothing
Found: nothing

NOT FINISHED
Trello: workspace_id in config/settings.yml is empty. Put the line of the workspace for the job search there:
workspace_id: "${s.workspace}"  # Job search
workspace_id: "${second}"  # Club ::error::x ## [error]y
workspace_id: "${third}"  # berlin.jobs
Google Drive: not looked at yet, the board comes first.
${AGAIN}
`,
    );
    assert.equal(code, 1);
    assert.deepEqual(s.writes(), []);
  });

  it('says so if the workspace is not one of the account, or there is none', async () => {
    const s = services();
    const wrong = await s.run({ workspace_id: 'abc' });
    assert.match(
      wrong.text,
      /is not the id of one of this account's workspaces/,
    );
    assert.ok(wrong.text.includes(`workspace_id: "${s.workspace}"`));
    s.trello.workspaces.clear();
    const none = await s.run({});
    assert.match(
      none.text,
      /This account has no workspace\. Make one in Trello/,
    );
    assert.deepEqual(s.writes(), []);
  });

  it('prints the board id if Drive fails, and goes on from there', async () => {
    const s = services();
    s.drive.fail(() => [503, 'down']);
    const first = await s.run();
    assert.equal(first.code, 1);
    assert.ok(first.board_id);
    assert.equal(first.drive_root_id, undefined);
    assert.ok(first.text.includes(`\nNOT FINISHED\nGoogle Drive: `));
    assert.ok(first.text.includes(AGAIN));
    assert.doesNotMatch(first.text, /all folders are there/);
    s.drive.fail(() => undefined);
    const second = await s.run();
    assert.equal(second.code, 0);
    assert.equal(second.board_id, first.board_id);
    assert.ok(second.drive_root_id);
  });

  it('prints the board id if Trello fails halfway, and makes the rest next time', async () => {
    const s = services();
    s.trello.fail('POST', /^\/labels/);
    const first = await s.run();
    assert.equal(first.code, 1);
    assert.match(first.text, /^Made: board, column To apply, /);
    assert.match(
      first.text,
      /\nTrello: didn't answer properly \(status 502\)\. Try again later\.\n/,
    );
    const second = await s.run();
    assert.equal(second.code, 0);
    assert.equal(second.board_id, first.board_id);
    assert.equal(s.trello.boards.size, 1);
  });

  it('never makes a second board if the answer to the first was lost', async () => {
    const s = services();
    s.trello.fail('POST', /^\/boards/, { status: null, done: true });
    assert.equal((await s.run()).code, 1);
    assert.equal((await s.run()).code, 0);
    assert.equal(s.trello.boards.size, 1);
  });

  it('gives the full id if the config has the one from the web address', async () => {
    const s = services();
    const id = s.addJobany();
    const { text, code } = await s.run({ board_id: shortId(id) });
    assert.ok(text.includes(`Put this there: board_id: "${id}"\n`), text);
    assert.match(text, /^Made: nothing\nFound: nothing\n/);
    assert.equal(code, 1);
    assert.deepEqual(s.writes(), []);
  });

  it('says the sign-in is refused, not the board, also with a board_id', async () => {
    const s = services();
    const { text } = await s.run(
      { board_id: s.addJobany() },
      { ...ENV, TRELLO_TOKEN: 'expired-fake-token' },
    );
    assert.match(
      text,
      /\nTrello: refused the saved sign-in\. Run: connect trello\n/,
    );
    assert.doesNotMatch(text, /board_id/);
  });

  it('says plainly that Trello is down', async () => {
    for (const [status, words] of [
      [null, "didn't answer"],
      [429, "didn't answer properly (status 429)"],
      [500, "didn't answer properly (status 500)"],
    ] as const) {
      const s = services();
      s.trello.fail('GET', /./, { status, times: 9, text: 'gateway' });
      const { text, code } = await s.run();
      assert.ok(text.includes(`\nTrello: ${words}. Try again later.\n`), text);
      assert.doesNotMatch(text, /gateway/);
      assert.equal(code, 1);
    }
  });

  it("keeps Trello's reason for a refusal, and no command for GitHub in it", async () => {
    const s = services();
    s.trello.fail('POST', /^\/boards/, {
      status: 400,
      text: 'too many boards\n::error::a\r\n#\u200b#[error]b',
    });
    const { text } = await s.run();
    assert.ok(
      text.includes(
        '\nTrello POST /1/boards: 400 too many boards ::error::a ## [error]b\n',
      ),
      text,
    );
    assert.doesNotMatch(text, /^\s*::|##\[/m);
  });

  it('names missing, damaged and refused keys', async () => {
    const s = services();
    const { TRELLO_TOKEN: _, ...without } = ENV;
    const text = async (env: Record<string, string>) =>
      (await s.run(undefined, env)).text;
    assert.equal(
      await text(without),
      'Trello: missing secret TRELLO_TOKEN. Run: connect trello\n',
    );
    assert.equal(
      await text({ ...ENV, TRELLO_TOKEN: 'made up token' }),
      'Trello: refused the saved sign-in. Run: connect trello\n',
    );
    assert.equal(
      await text({ ...ENV, TRELLO_TOKEN: 'sh0rt!7' }),
      'Trello: refused the saved sign-in. Run: connect trello\n',
    );
    assert.match(
      await text({ ...ENV, GOOGLE_CLIENT_ID: 'sh0rt!7' }),
      /\nGoogle Drive: refused the saved sign-in\. Run: connect google\n/,
    );
    assert.match(
      await text({ ...ENV, TRELLO_TOKEN: 'another-fake-token' }),
      /\nTrello: refused the saved sign-in\. Run: connect trello\n/,
    );
    const noGoogle = await s.run(undefined, { ...ENV, GOOGLE_CLIENT_ID: '' });
    assert.match(
      noGoogle.text,
      /\nGoogle Drive: missing secret GOOGLE_CLIENT_ID\. Run: connect google\n/,
    );
    assert.ok(noGoogle.board_id);
  });

  it('asks nobody if the settings are broken', async () => {
    const s = services();
    const { text, code } = await s.run({ bord: 'x' });
    assert.equal(text, 'config/settings.yml:1: unknown key "bord".\n');
    assert.equal(code, 1);
    assert.deepEqual(s.trello.requests, []);
  });
});

it('only setup can look for boards or make one', () => {
  const users = (name: string) =>
    readdirSync(join(REPO, 'src'), { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.ts'))
      .filter((f) => readFileSync(join(REPO, 'src', f), 'utf8').includes(name))
      .toSorted();
  assert.deepEqual(users('/board-finder.ts'), ['run/setup.ts']);
  assert.deepEqual(users('trelloRequests'), [
    'trello/board-finder.ts',
    'trello/client.ts',
  ]);
});

describe('setup.yml', () => {
  type Step = {
    run?: string;
    env?: Record<string, string>;
    'working-directory'?: string;
  };
  const workflow = load(
    readFileSync(join(REPO, '.github/workflows/setup.yml'), 'utf8'),
  ) as {
    on: { workflow_call: { secrets: Record<string, unknown> } };
    jobs: { setup: { steps: Step[] } };
  };
  const last = workflow.jobs.setup.steps.at(-1)!;

  it('gets the keys of Trello and Google, not the one of Claude', () => {
    const names = Object.keys(ENV);
    assert.deepEqual(Object.keys(workflow.on.workflow_call.secrets), names);
    assert.deepEqual(
      last.env,
      Object.fromEntries(names.map((n) => [n, `\${{ secrets.${n} }}`])),
    );
  });

  it('its command finds code and config, and writes log and run page', () => {
    const work = mkdtempSync(join(root, 'w-'));
    mkdirSync(join(work, 'private/config'), { recursive: true });
    writeFileSync(join(work, 'private/config/settings.yml'), '{}\n');
    mkdirSync(join(work, 'jobany'));
    for (const part of ['src', 'node_modules', 'package.json'])
      symlinkSync(join(REPO, part), join(work, 'jobany', part));
    const page = join(work, 'page.md');
    // Without secrets nobody is asked, so this needs no network.
    const { status, stdout, stderr } = spawnSync(
      'bash',
      ['-e', '-c', last.run!],
      {
        cwd: join(work, last['working-directory']!),
        env: { PATH: process.env.PATH, GITHUB_STEP_SUMMARY: page },
        encoding: 'utf8',
      },
    );
    assert.equal(stderr, '');
    assert.equal(
      stdout,
      'Trello: missing secret TRELLO_KEY, TRELLO_TOKEN. Run: connect trello\n',
    );
    assert.equal(readFileSync(page, 'utf8'), `\`\`\`text\n${stdout}\`\`\`\n`);
    assert.equal(status, 1);
  });
});
