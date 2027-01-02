import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { signInClaude } from '../../../tools/connect/claude.ts';
import {
  closedAddress,
  HIDDEN,
  makePrograms,
  type ProgramOptions,
  startFakes,
} from './helpers.ts';

const NOT_ACCEPTED = {
  message: 'Claude token validation failed. Try signing in again.',
};

describe('signInClaude', () => {
  it('runs claude setup-token, tests the pasted token and returns it', async (t) => {
    const fakes = await startFakes(t);
    const p = makePrograms(t);
    const { token } = await signInClaude({
      claudeBin: p.claudeBin,
      validateEndpoint: fakes.endpoints.claudeValidateEndpoint,
      readToken: async () => ` ${HIDDEN.claude.replace('_', '_\r\n')}\n`,
    });
    assert.equal(token, HIDDEN.claude);
    assert.deepEqual(p.claudeLog(), ['started setup-token', 'finished']);
    assert.deepEqual(fakes.called, ['claude']);
  });

  it('refuses a text that is not a token, without sending or showing it', async (t) => {
    // Accepts everything, so only the format check can stop these.
    const fakes = await startFakes(t, { claude: { status: 200, body: '{}' } });
    for (const text of ['', 'hello', `x${HIDDEN.claude}`, `${HIDDEN.claude}é`])
      await assert.rejects(
        signInClaude({
          claudeBin: makePrograms(t).claudeBin,
          validateEndpoint: fakes.endpoints.claudeValidateEndpoint,
          readToken: async () => text,
        }),
        {
          message:
            'Claude sign-in: the token format is not valid. Copy the full token and try again.',
        },
      );
    assert.deepEqual(fakes.called, []);
  });

  it('gives a fixed message when the token test fails', async (t) => {
    const fakes = await startFakes(t, {
      claude: { status: 401, body: `{"error":"${HIDDEN.claude}"}` },
    });
    for (const validateEndpoint of [
      fakes.endpoints.claudeValidateEndpoint,
      await closedAddress(),
    ])
      await assert.rejects(
        signInClaude({
          claudeBin: makePrograms(t).claudeBin,
          validateEndpoint,
          readToken: async () => HIDDEN.claude,
        }),
        NOT_ACCEPTED,
      );
  });

  it('says so when claude is missing or fails', async (t) => {
    const readToken = async () => HIDDEN.claude;
    await assert.rejects(
      signInClaude({ claudeBin: '/nonexistent/claude', readToken }),
      /Could not run ".*claude setup-token"/,
    );
    const { claudeBin } = makePrograms(t, { claude: { exit: 1 } });
    await assert.rejects(
      signInClaude({ claudeBin, readToken }),
      /exited with code 1/,
    );
  });

  const limit = (t: Parameters<typeof makePrograms>[0], o: ProgramOptions) => {
    const p = makePrograms(t, o);
    const result = signInClaude({
      claudeBin: p.claudeBin,
      readToken: (signal) =>
        new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(new Error('ended')));
        }),
      timeoutMs: 400,
    });
    return { p, result };
  };

  it('ends claude itself at the time limit', async (t) => {
    const { p, result } = limit(t, { claude: { lastsMs: 3_000 } });
    await assert.rejects(result, /^Error: Timed out/);
    // Without the limit this comes only after claude has finished by itself.
    assert.ok(!p.claudeLog().includes('finished'));
  });

  it('ends the wait for the paste at the time limit', async (t) => {
    await assert.rejects(limit(t, {}).result, /^Error: Timed out/);
  });
});
