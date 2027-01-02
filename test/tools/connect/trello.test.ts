import assert from 'node:assert/strict';
import { request } from 'node:http';
import { connect } from 'node:net';
import { describe, it } from 'node:test';
import { FIXED_PORT } from '../../../tools/connect/server.ts';
import { signInTrello } from '../../../tools/connect/trello.ts';
import {
  ACCOUNTS,
  browse,
  closedAddress,
  ENV,
  type Fakes,
  HIDDEN,
  startFakes,
} from './helpers.ts';

type Overrides = Partial<Parameters<typeof signInTrello>[0]>;

const signIn = (fakes: Fakes, overrides: Overrides = {}) =>
  signInTrello({
    key: ENV.TRELLO_KEY,
    open: (url) => void browse(url, fakes.url),
    port: 0,
    timeoutMs: 5_000,
    validateEndpoint: fakes.endpoints.trelloValidateEndpoint,
    ...overrides,
  });

const REFUSED = { message: 'Trello sign-in refused.' };
const returnUrl = (address: string) =>
  new URL(new URL(address).searchParams.get('return_url') ?? '');

/** Sends a request with any Host header, which fetch doesn't allow. */
const status = (
  url: string,
  method: string,
  headers: Record<string, string>,
  body = '',
  path = new URL(url).pathname,
) =>
  new Promise<number | undefined>((resolve, reject) => {
    request(url, { method, headers, path }, (res) => {
      res.resume();
      resolve(res.statusCode);
    })
      .on('error', reject)
      .end(body);
  });

const canConnect = (port: number, host: string) =>
  new Promise<boolean>((resolve) => {
    const socket = connect({ port, host, timeout: 1_000 });
    const end = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.on('connect', () => end(true));
    socket.on('error', () => end(false));
    socket.on('timeout', () => end(false));
  });

describe('signInTrello', () => {
  it('gets the token through the page and tests it', async (t) => {
    const fakes = await startFakes(t);
    let address = '';
    let page: ReturnType<typeof browse> | undefined;
    const { token, account } = await signIn(fakes, {
      open: (url) => {
        address = url;
        page = browse(url, fakes.url);
      },
    });
    assert.equal(token, HIDDEN.trello);
    assert.equal(account, ACCOUNTS.trello);
    assert.deepEqual(fakes.called, ['trello']);

    const asked = new URL(address).searchParams;
    assert.equal(asked.get('expiration'), 'never');
    assert.equal(asked.get('scope'), 'read,write');
    assert.equal(asked.get('callback_method'), 'fragment');
    const back = returnUrl(address);
    assert.match(back.pathname, /^\/trello\/[0-9a-f]{64}$/);
    assert.equal(back.search, '');

    // The token leaves the address bar before anything else happens.
    const shown = await page;
    assert.equal(shown?.addressWhenSent, `${back.origin}/`);
    assert.equal(shown?.address, `${back.origin}/`);
    assert.equal(shown?.text, 'Token received. Return to the terminal.');
  });

  it('turns away every request that is not from its own page, and keeps waiting', async (t) => {
    const fakes = await startFakes(t);
    const seen: Record<string, number | boolean | string | null | undefined> =
      {};
    const { token } = await signIn(fakes, {
      open: async (address) => {
        const { origin, host, port, pathname } = returnUrl(address);
        const planted = JSON.stringify({ token: 'planted' });
        const wrong = `/trello/${'0'.repeat(64)}`;
        const own = { Host: host, Origin: origin };
        const evil = 'http://evil.example';
        const post = (path: string, headers: Record<string, string>) =>
          status(origin + path, 'POST', headers, planted);

        seen.unreadableAddress = await status(origin, 'GET', own, '', '//[');
        seen.unreadablePost = await status(origin, 'POST', own, planted, '//[');
        seen.pageCached = (await fetch(origin + pathname)).headers.get(
          'cache-control',
        );
        seen.pageWithoutNonce = await status(`${origin}/trello`, 'GET', own);
        seen.pageWrongNonce = await status(origin + wrong, 'GET', own);
        seen.postWithoutNonce = await post('/trello/receive', own);
        seen.postWrongNonce = await post(`${wrong}/receive`, own);
        seen.otherOrigin = await post(`${pathname}/receive`, {
          ...own,
          Origin: evil,
        });
        seen.noOrigin = await post(`${pathname}/receive`, { Host: host });
        seen.otherHost = await post(`${pathname}/receive`, {
          ...own,
          Host: `evil.example:${port}`,
        });
        seen.ipv6 = await canConnect(Number(port), '::1');
        seen.otherAddress = await canConnect(Number(port), '127.0.0.2');
        await browse(address, fakes.url);
      },
    });
    assert.deepEqual(seen, {
      unreadableAddress: 400,
      unreadablePost: 400,
      pageCached: 'no-store',
      pageWithoutNonce: 404,
      pageWrongNonce: 404,
      postWithoutNonce: 404,
      postWrongNonce: 404,
      otherOrigin: 403,
      noOrigin: 403,
      otherHost: 400,
      ipv6: false,
      otherAddress: false,
    });
    assert.equal(token, HIDDEN.trello);
  });

  it('ends at once when Trello sends an error or no token', async (t) => {
    const fakes = await startFakes(t);
    for (const [hash, text] of [
      ['#error=%3Cb%3Edenied', 'Trello sign-in refused: <b>denied'],
      ['', 'No token received.'],
    ] as const) {
      let page: ReturnType<typeof browse> | undefined;
      const open = (address: string) => {
        page = browse(address, fakes.url, hash);
      };
      await assert.rejects(signIn(fakes, { open }), REFUSED);
      assert.equal((await page)?.text, text);
    }
    assert.deepEqual(fakes.called, []);
  });

  it('still gets the token when another part of the address is broken', async (t) => {
    const fakes = await startFakes(t);
    const open = (address: string) =>
      void browse(address, fakes.url, `#x=%ZZ&token=${HIDDEN.trello}`);
    assert.equal((await signIn(fakes, { open })).token, HIDDEN.trello);
  });

  it('refuses a body that is too long or not what the page sends', async (t) => {
    // Accepts every token, so only the check of the body can stop these.
    const fakes = await startFakes(t, { trello: { status: 200, body: '{}' } });
    for (const body of [
      JSON.stringify({ token: 'x'.repeat(10_240) }),
      JSON.stringify({ token: 7 }),
      'null',
      '[]',
      'no json',
    ]) {
      const open = (address: string) => {
        const { href, origin } = returnUrl(address);
        void status(`${href}/receive`, 'POST', { Origin: origin }, body);
      };
      await assert.rejects(signIn(fakes, { open }), REFUSED, body.slice(0, 20));
    }
    assert.deepEqual(fakes.called, []);
  });

  it('gives a fixed message when the token test fails', async (t) => {
    const fakes = await startFakes(t, {
      trello: { status: 401, body: '{"username":"someone"}' },
    });
    for (const validateEndpoint of [
      fakes.endpoints.trelloValidateEndpoint,
      await closedAddress(),
    ])
      await assert.rejects(signIn(fakes, { validateEndpoint }), {
        message: 'Trello token validation failed. Try signing in again.',
      });
  });

  it('fails when the answer does not say whose account it is', async (t) => {
    for (const body of ['{}', 'null', 'no json', '{"username":7}']) {
      const fakes = await startFakes(t, { trello: { status: 200, body } });
      await assert.rejects(signIn(fakes), /token validation failed/, body);
    }
  });

  it('ends at the time limit', async (t) => {
    await assert.rejects(
      signIn(await startFakes(t), { open: () => {}, timeoutMs: 100 }),
      /^Error: Timed out/,
    );
  });

  it('says when the port is busy; the fixed port is the one in the docs', async (t) => {
    const fakes = await startFakes(t);
    const port = Number(new URL(fakes.url).port);
    await assert.rejects(signIn(fakes, { port }), /already in use/);
    assert.equal(FIXED_PORT, 43282);
  });
});
