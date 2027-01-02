// biome-ignore-all lint/suspicious/noTemplateCurlyInString: GitHub's own syntax
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { workflowProblems } from './workflow-rules.ts';

const DIR = new URL('../.github/workflows', import.meta.url).pathname;
const read = (file: string) => readFileSync(join(DIR, file), 'utf8');

describe('workflows follow the rules', () => {
  for (const file of readdirSync(DIR).filter((f) => /\.ya?ml$/.test(f)))
    it(file, () => assert.deepEqual(workflowProblems(read(file)), []));
});

/** Changes one place of a real workflow and expects exactly one problem. */
function refuses(file: string, cases: [string, string, string, RegExp][]) {
  describe(`${file} is refused with`, () => {
    for (const [name, from, to, problem] of cases)
      it(name, () => {
        const content = read(file);
        assert.ok(content.includes(from), `not there: ${from}`);
        const problems = workflowProblems(content.replace(from, () => to));
        assert.equal(problems.length, 1, problems.join('\n'));
        assert.match(problems[0], problem);
      });
  });
}

const JOB = '    timeout-minutes: 10\n';
const ENV = '          TRELLO_KEY: ${{ secrets.TRELLO_KEY }}\n';
const INSTALL = '        run: npm ci --omit=dev --ignore-scripts\n';
const NODE = '          node-version: "24"\n';
const OUTSIDE = /^a secret outside/;
const NOT_NAMED = /^not one secret by its name/;
const PERMISSIONS = /^a job may only have/;
const CHECKOUT = /^a job must check out/;

refuses('check-connections.yml', [
  [
    'a second trigger',
    'on:\n',
    'on:\n  workflow_dispatch:\n',
    /only be called/,
  ],
  ['write at the top', 'contents: read', 'contents: write', /^top-level/],
  [
    'write-all on a job',
    JOB,
    `${JOB}    permissions: write-all\n`,
    PERMISSIONS,
  ],
  ['read-all on a job', JOB, `${JOB}    permissions: read-all\n`, PERMISSIONS],
  [
    'one write on a job',
    JOB,
    `${JOB}    permissions: { contents: read, actions: write }\n`,
    PERMISSIONS,
  ],
  [
    'another permission on a job',
    JOB,
    `${JOB}    permissions: { issues: read }\n`,
    PERMISSIONS,
  ],
  [
    'a secret in the env of the workflow',
    'jobs:\n',
    'env:\n  A: ${{ secrets.TRELLO_KEY }}\njobs:\n',
    OUTSIDE,
  ],
  [
    'a secret in the env of a job',
    JOB,
    `${JOB}    env:\n      A: \${{ secrets.TRELLO_KEY }}\n`,
    OUTSIDE,
  ],
  [
    'a secret in the env of an install',
    INSTALL,
    `${INSTALL}        env:\n          A: \${{ secrets.TRELLO_KEY }}\n`,
    OUTSIDE,
  ],
  [
    'a secret in the env of an action',
    NODE,
    `${NODE}        env:\n          A: \${{ secrets.TRELLO_KEY }}\n`,
    OUTSIDE,
  ],
  [
    'a secret as an input of an action',
    NODE,
    `${NODE}          token: \${{ Secrets.TRELLO_KEY }}\n`,
    OUTSIDE,
  ],
  [
    'secrets: inherit',
    'jobs:\n',
    'jobs:\n  other:\n    uses: ./.github/workflows/x.yml\n    "secrets": inherit\n',
    OUTSIDE,
  ],
  [
    'all secrets',
    ENV,
    `${ENV}          A: \${{ toJSON(secrets) }}\n`,
    NOT_NAMED,
  ],
  [
    'all secrets as the whole env',
    read('check-connections.yml').match(
      / {8}env:\n(?: {10}[A-Z_]+: .*\n)+/,
    )![0],
    '        env: ${{ secrets }}\n',
    OUTSIDE,
  ],
  [
    'joined secrets',
    ENV,
    `${ENV}          A: \${{ join(secrets.*, ',') }}\n`,
    NOT_NAMED,
  ],
  [
    'a secret in brackets, in capitals',
    ENV,
    `${ENV}          A: \${{ SECRETS['TRELLO_KEY'] }}\n`,
    NOT_NAMED,
  ],
  [
    'a secret that is not declared',
    ENV,
    `${ENV}          A: \${{ secrets.OTHER }}\n`,
    /: OTHER$/,
  ],
  ['a required secret', 'required: false', 'required: true', /: TRELLO_KEY$/],
  ['concurrency', 'jobs:\n', 'concurrency: x\njobs:\n', /^concurrency/],
  ['concurrency on a job', JOB, `${JOB}    concurrency: x\n`, /^concurrency/],
  ['no time limit', JOB, '', /no time limit/],
  [
    'an input in a script',
    '../private/config',
    '${{ inputs.runner }}',
    /only through env/,
  ],
  [
    'an action by version, quoted',
    'uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce',
    '"uses": actions/setup-node@v7',
    /^not pinned/,
  ],
  ['code from main', 'ref: ${{ job.workflow_sha }}', 'ref: main', CHECKOUT],
  [
    'code from another repo',
    '${{ job.workflow_repository }}',
    'someone/else',
    CHECKOUT,
  ],
  ['the git login kept', 'credentials: false', 'credentials: true', CHECKOUT],
  ['no config', 'path: private', 'path: other', CHECKOUT],
  [
    'no checkout of its own code',
    read('check-connections.yml').match(
      / {6}- name: Get the code[\s\S]*?(?= {6}- uses: actions\/setup-node)/,
    )![0],
    '',
    CHECKOUT,
  ],
]);

refuses('ci.yml', [
  [
    'pull_request_target',
    '  pull_request:\n',
    '  pull_request_target:\n',
    /^pull_request_target$/,
  ],
  [
    'triggers as a list',
    'on:\n  push:\n    branches: [main]\n  pull_request:\n',
    'on: [push, pull_request_target]\n',
    /^write the triggers/,
  ],
  [
    'a secret',
    '        run: ./gitleaks detect --source .\n',
    '        run: ./gitleaks detect --source .\n        env:\n          A: ${{ secrets.A }}\n',
    /^a secret in our own checks: A$/,
  ],
]);

it('a job may read earlier runs, and hand secrets on by name', () => {
  const content = read('check-connections.yml').replace(
    'jobs:\n',
    () =>
      'jobs:\n  other:\n    uses: ./.github/workflows/x.yml\n    permissions: { contents: read, actions: read }\n    secrets:\n      TRELLO_KEY: ${{ secrets.TRELLO_KEY }}\n',
  );
  assert.deepEqual(workflowProblems(content), []);
});
