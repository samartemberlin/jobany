import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { load } from 'js-yaml';
import { CONNECTIONS, run } from '../../src/run/check-connections.ts';
import { BOARD, fakeServices, KEYS, type Name } from './fake-services.ts';

const REPO = new URL('../..', import.meta.url).pathname;
const FIXTURE = join(REPO, 'test/fixtures/config');
const SETTINGS = `board_id: ${BOARD}\n`;
const ALL_OK = 'Trello: OK\nClaude: OK\nGoogle: OK\n';

let root: string;
before(() => {
  root = mkdtempSync(join(tmpdir(), 'jobany-'));
});
after(() => rmSync(root, { recursive: true }));

/** The fixture with some files replaced. Its board_id is empty. */
function configWith(files: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(root, 'c-'));
  cpSync(FIXTURE, dir, { recursive: true });
  for (const [file, text] of Object.entries(files))
    writeFileSync(join(dir, file), text);
  return dir;
}

async function runWith(
  dir: string,
  replies: Parameters<typeof fakeServices>[0] = {},
) {
  const services = fakeServices(replies);
  const result = await run(dir, KEYS, services.fetch);
  services.verify();
  const askedBoard = services.asked.includes('board');
  return { ...result, askedBoard };
}

describe('check-connections', () => {
  it('prints OK for each service and ends with 0', async () => {
    assert.deepEqual(await runWith(configWith({ 'settings.yml': SETTINGS })), {
      text: ALL_OK,
      code: 0,
      askedBoard: true,
    });
  });

  for (const [name, line] of [
    ['me', 'Trello'],
    ['claude', 'Claude'],
    ['drive', 'Google'],
  ] as [Name, string][])
    it(`ends with 1 if only ${line} is broken, and shows no key`, async () => {
      const dir = configWith({ 'settings.yml': SETTINGS });
      const { text, code } = await runWith(dir, { [name]: null });
      assert.equal(code, 1);
      assert.equal(
        text,
        ALL_OK.replace(
          `${line}: OK`,
          `${line}: didn't answer. Try again later.`,
        ),
      );
    });

  it('is fine with a fresh config, and says that no board was checked', async () => {
    assert.deepEqual(await runWith(configWith()), {
      text: `${ALL_OK}Config: board_id in config/settings.yml is empty, so no board was checked.\n`,
      code: 0,
      askedBoard: false,
    });
  });

  it('is fine without any config', async () => {
    assert.deepEqual(await runWith(join(root, 'nothing')), {
      text: `${ALL_OK}Config: there is no config/settings.yml yet, so no board was checked.\n`,
      code: 0,
      askedBoard: false,
    });
  });

  it('names a broken line of the settings, and still checks the services', async () => {
    const dir = configWith({ 'settings.yml': `${SETTINGS}bord: x\n` });
    assert.deepEqual(await runWith(dir), {
      text: `${ALL_OK}Config: config/settings.yml:2: unknown key "bord".\nConfig: no board was checked, because config/settings.yml is broken.\n`,
      code: 1,
      askedBoard: false,
    });
  });

  it('names every broken line of another file, and still checks the board', async () => {
    const dir = configWith({
      'settings.yml': SETTINGS,
      'filters.yml': 'a: 1\nb: 2\n',
    });
    assert.deepEqual(await runWith(dir), {
      text: `${ALL_OK}Config: config/filters.yml:1: unknown key "a".\nConfig: config/filters.yml:2: unknown key "b".\n`,
      code: 1,
      askedBoard: true,
    });
  });

  it('keeps each problem on one line, whatever the config says', async () => {
    const dir = configWith({
      'settings.yml': SETTINGS,
      'filters.yml': String.raw`"a\r::error::b": 1
drop: [{ id: "A\r::error::B", why: x, title: [x], unless: ["re:(\n::error::"] }]
`,
    });
    const { text, code } = await runWith(dir);
    assert.equal(code, 1);
    assert.ok(text.includes(String.raw`unknown key "a\r::error::b".`), text);
    assert.doesNotMatch(text, /\r|^::/m);
    for (const line of text.trimEnd().split('\n'))
      assert.match(
        line,
        /^(Trello|Claude|Google): OK$|^Config: config\/filters\.yml:\d+: /,
      );
  });

  it("doesn't quote the text about the person", async () => {
    const dir = configWith({
      'settings.yml': SETTINGS,
      'prompts/about.md': 'Hello\nprofile.example.com/a-name\n',
    });
    assert.deepEqual(await runWith(dir), {
      text: `${ALL_OK}Config: config/prompts/about.md:2: this needs fixing. Details aren't shown here, because they can be personal.\n`,
      code: 1,
      askedBoard: true,
    });
  });
});

describe('check-connections.yml', () => {
  type Step = {
    run?: string;
    env?: Record<string, string>;
    'working-directory'?: string;
  };
  const workflow = load(
    readFileSync(join(REPO, '.github/workflows/check-connections.yml'), 'utf8'),
  ) as {
    on: {
      workflow_call: {
        inputs: { runner: { default: string } };
        secrets: Record<string, unknown>;
      };
    };
    jobs: { check: { 'runs-on': string; steps: Step[] } };
  };
  const { steps, 'runs-on': runsOn } = workflow.jobs.check;
  const last = steps.at(-1)!;

  it('hands over exactly the secrets that are checked', () => {
    const names = CONNECTIONS.flatMap((c) => c.secrets);
    assert.deepEqual(names.toSorted(), Object.keys(KEYS).toSorted());
    assert.deepEqual(Object.keys(workflow.on.workflow_call.secrets), names);
    assert.deepEqual(
      last.env,
      Object.fromEntries(names.map((n) => [n, `\${{ secrets.${n} }}`])),
    );
  });

  it('runs on ubuntu-latest unless the caller names a runner', () => {
    assert.equal(
      workflow.on.workflow_call.inputs.runner.default,
      'ubuntu-latest',
    );
    assert.equal(runsOn, `\${{ inputs.runner || 'ubuntu-latest' }}`);
  });

  it('installs only what runs, and no install scripts', () => {
    assert.ok(
      steps.some((s) => s.run === 'npm ci --omit=dev --ignore-scripts'),
    );
  });

  it('its command finds code and config, and writes log and run page', () => {
    const work = mkdtempSync(join(root, 'w-'));
    mkdirSync(join(work, 'private'));
    cpSync(
      configWith({ 'filters.yml': 'a: 1\n' }),
      join(work, 'private/config'),
      {
        recursive: true,
      },
    );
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
      [
        'Trello: missing secret TRELLO_KEY, TRELLO_TOKEN. Run: connect trello',
        'Claude: missing secret CLAUDE_CODE_OAUTH_TOKEN. Run: connect claude',
        'Google: missing secret GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN. Run: connect google',
        'Config: config/filters.yml:1: unknown key "a".',
        'Config: board_id in config/settings.yml is empty, so no board was checked.',
        '',
      ].join('\n'),
    );
    assert.equal(readFileSync(page, 'utf8'), `\`\`\`text\n${stdout}\`\`\`\n`);
    assert.equal(status, 1);
  });
});
