import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { setSecret, setVariable } from '../../../tools/connect/secrets.ts';
import { makePrograms, REPO } from './helpers.ts';

describe('setSecret and setVariable', () => {
  it('sends a secret through stdin, never as an argument', (t) => {
    const p = makePrograms(t);
    setSecret(REPO, 'MY_SECRET', 'secret-value', p.ghBin);
    assert.deepEqual(p.ghCalls(), [
      {
        args: ['secret', 'set', 'MY_SECRET', '--repo', `github.com/${REPO}`],
        input: 'secret-value',
        ok: true,
      },
    ]);
  });

  it('sets a variable', (t) => {
    const p = makePrograms(t);
    setVariable(REPO, 'MY_VAR', '2027-01-01', p.ghBin);
    assert.deepEqual(p.stored(), { MY_VAR: '2027-01-01' });
  });

  it("shows gh's own message when it fails", (t) => {
    const p = makePrograms(t, {
      ghFails: { 'secret set': 'no access', 'variable set': 'no rights' },
    });
    assert.throws(() => setSecret(REPO, 'X', 'v', p.ghBin), {
      message: 'gh secret set X: no access',
    });
    assert.throws(() => setVariable(REPO, 'X', 'v', p.ghBin), {
      message: 'gh variable set X: no rights',
    });
  });

  // 1 MB doesn't fit into a pipe, so writing it always fails with EPIPE.
  const big = 'x'.repeat(1_000_000);

  it("shows gh's own message when it stops before reading the value", (t) => {
    const bin = join(makePrograms(t).dir, 'gh-early');
    writeFileSync(bin, '#!/bin/sh\necho "auth error" >&2\nexit 1\n', {
      mode: 0o755,
    });
    assert.throws(() => setSecret(REPO, 'X', big, bin), {
      message: 'gh secret set X: auth error',
    });
  });

  it('does not call a value stored that gh never read', (t) => {
    const bin = join(makePrograms(t).dir, 'gh-deaf');
    writeFileSync(bin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    assert.throws(() => setSecret(REPO, 'X', big, bin), /EPIPE/);
  });

  it('says so when gh cannot be started', () => {
    assert.throws(() => setSecret(REPO, 'X', 'v', '/nonexistent/gh'), /ENOENT/);
  });
});
