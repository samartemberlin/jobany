import assert from 'node:assert/strict';
import { get } from 'node:http';
import { describe, it } from 'node:test';
import { signInGoogle } from '../../../tools/connect/google.ts';
import {
  ACCOUNTS,
  browse,
  closedAddress,
  ENV,
  type Fakes,
  HIDDEN,
  SCOPE,
  startFakes,
} from './helpers.ts';

type Overrides = Partial<Parameters<typeof signInGoogle>[0]>;

const signIn = (fakes: Fakes, overrides: Overrides = {}) =>
  signInGoogle({
    clientId: ENV.GOOGLE_CLIENT_ID,
    clientSecret: ENV.GOOGLE_CLIENT_SECRET,
    open: (url) => void browse(url, fakes.url),
    port: 0,
    timeoutMs: 5_000,
    tokenEndpoint: fakes.endpoints.googleTokenEndpoint,
    validateEndpoint: fakes.endpoints.googleValidateEndpoint,
    ...overrides,
  });

const EXCHANGE_FAILED = {
  message: 'Google token exchange failed. Try signing in again.',
};
const TEST_FAILED = {
  message: 'Google token validation failed. Try signing in again.',
};

/** The callback address with other parameters than Google would send. */
const callback = (address: string, params: object) => {
  const asked = new URL(address).searchParams;
  const url = new URL(asked.get('redirect_uri') ?? '');
  url.search = new URLSearchParams({
    state: asked.get('state') ?? '',
    ...params,
  }).toString();
  return url;
};

describe('signInGoogle', () => {
  it('tries the refresh token itself before returning it', async (t) => {
    const fakes = await startFakes(t);
    let address = '';
    const { refreshToken, account } = await signIn(fakes, {
      open: (url) => {
        address = url;
        void browse(url, fakes.url);
      },
    });
    assert.equal(refreshToken, HIDDEN.refresh);
    assert.equal(account, ACCOUNTS.google);
    assert.deepEqual(fakes.called, ['code', 'refresh', 'drive']);

    const asked = new URL(address).searchParams;
    assert.equal(asked.get('scope'), SCOPE);
    assert.equal(asked.get('access_type'), 'offline');
    assert.equal(asked.get('response_type'), 'code');
    assert.equal(asked.get('code_challenge_method'), 'S256');
    assert.match(asked.get('prompt') ?? '', /consent/);
  });

  it('ignores a wrong state and keeps waiting', async (t) => {
    const fakes = await startFakes(t);
    const statuses: number[] = [];
    const { refreshToken } = await signIn(fakes, {
      open: async (url) => {
        for (const params of [
          { state: 'wrong', code: 'planted' },
          { state: 'wrong', error: 'access_denied' },
        ])
          statuses.push((await fetch(callback(url, params))).status);
        await browse(url, fakes.url);
      },
    });
    assert.deepEqual(statuses, [400, 400]);
    assert.equal(refreshToken, HIDDEN.refresh);
  });

  it('answers an unreadable address with 400 and keeps waiting', async (t) => {
    const fakes = await startFakes(t);
    let status: number | undefined;
    const { refreshToken } = await signIn(fakes, {
      open: async (url) => {
        const { port } = callback(url, {});
        status = await new Promise((resolve, reject) => {
          get({ host: '127.0.0.1', port, path: '//[' }, (res) => {
            res.resume();
            resolve(res.statusCode);
          }).on('error', reject);
        });
        await browse(url, fakes.url);
      },
    });
    assert.equal(status, 400);
    assert.equal(refreshToken, HIDDEN.refresh);
  });

  it('says when the person refused', async (t) => {
    const open = (url: string) =>
      void fetch(callback(url, { error: 'access_denied' }));
    await assert.rejects(signIn(await startFakes(t), { open }), {
      message: 'Google sign-in refused.',
    });
  });

  it('ends at the time limit', async (t) => {
    await assert.rejects(
      signIn(await startFakes(t), { open: () => {}, timeoutMs: 100 }),
      /^Error: Timed out/,
    );
  });

  // Each answer holds a token that works, so only the named check can fail.
  const tokens = (scope: string, refresh_token?: string) =>
    JSON.stringify({ access_token: HIDDEN.firstAccess, refresh_token, scope });
  const access = JSON.stringify({ access_token: HIDDEN.secondAccess });
  const cases: [string, Parameters<typeof startFakes>[1], object][] = [
    [
      'no refresh token',
      { code: { status: 200, body: tokens(SCOPE) } },
      /no refresh token/,
    ],
    [
      'a missing scope',
      { code: { status: 200, body: tokens('email', HIDDEN.refresh) } },
      /required scope was not granted/,
    ],
    [
      'a scope that only looks like ours',
      { code: { status: 200, body: tokens(`${SCOPE}.x`, HIDDEN.refresh) } },
      /required scope was not granted/,
    ],
    [
      'a refused code',
      { code: { status: 400, body: tokens(SCOPE, HIDDEN.refresh) } },
      EXCHANGE_FAILED,
    ],
    [
      'an unreadable answer to the code',
      { code: { status: 200, body: HIDDEN.refresh } },
      EXCHANGE_FAILED,
    ],
    [
      'a refused refresh token',
      { refresh: { status: 400, body: access } },
      TEST_FAILED,
    ],
    [
      'an unreadable answer to the refresh token',
      { refresh: { status: 200, body: HIDDEN.secondAccess } },
      TEST_FAILED,
    ],
    [
      'a reading call that names no account',
      { drive: { status: 200, body: '{"user":{}}' } },
      TEST_FAILED,
    ],
    [
      'a refused reading call',
      { drive: { status: 403, body: '{"user":{"emailAddress":"someone"}}' } },
      TEST_FAILED,
    ],
  ];
  for (const [name, answers, message] of cases)
    it(`gives a fixed message for ${name}`, async (t) => {
      await assert.rejects(signIn(await startFakes(t, answers)), message);
    });

  it('gives a fixed message when Google cannot be reached', async (t) => {
    const fakes = await startFakes(t);
    const nowhere = await closedAddress();
    await assert.rejects(
      signIn(fakes, { tokenEndpoint: nowhere }),
      EXCHANGE_FAILED,
    );
    await assert.rejects(
      signIn(fakes, { validateEndpoint: nowhere }),
      TEST_FAILED,
    );
  });
});
