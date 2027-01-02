import assert from 'node:assert/strict';

/** Made-up keys. None of them may ever appear in the output. */
export const KEYS = {
  TRELLO_KEY: 'fake-trello-key',
  TRELLO_TOKEN: 'fake-trello-token',
  CLAUDE_CODE_OAUTH_TOKEN: 'fake-claude-token',
  GOOGLE_CLIENT_ID: 'fake-google-id',
  GOOGLE_CLIENT_SECRET: 'fake-google-secret',
  GOOGLE_REFRESH_TOKEN: 'fake-google-refresh',
};
export const BOARD = 'fake-board';

const TRELLO_AUTH =
  'OAuth oauth_consumer_key="fake-trello-key", oauth_token="fake-trello-token"';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

/** Every request that is allowed, with the authorization it must carry. */
const REQUESTS = {
  me: ['https://api.trello.com/1/members/me?fields=id', TRELLO_AUTH],
  board: [
    `https://api.trello.com/1/boards/${BOARD}?fields=closed,prefs`,
    TRELLO_AUTH,
  ],
  claude: ['https://api.anthropic.com/v1/models', 'Bearer fake-claude-token'],
  token: [TOKEN_URL, null],
  drive: [
    'https://www.googleapis.com/drive/v3/files?pageSize=1&fields=files(id)',
    'Bearer fake-access',
  ],
} as const;
export type Name = keyof typeof REQUESTS;

/** A status with a body (text is sent as it is), or null for a broken connection. */
export type Reply = [status: number, body: unknown] | null;

const GOOD: Record<Name, Reply> = {
  me: [200, { id: 'fake-member' }],
  board: [200, { closed: false, prefs: { permissionLevel: 'private' } }],
  claude: [200, { data: [{ id: 'some-model' }] }],
  token: [200, { access_token: 'fake-access' }],
  drive: [200, { files: [] }],
};

/** A strict fake of fetch: any request not listed above fails the test. */
export function fakeServices(replies: Partial<Record<Name, Reply>> = {}) {
  const asked: Name[] = [];
  const wrong: unknown[] = [];

  async function check(name: Name | undefined, req: Request) {
    assert.ok(name, `unexpected request: ${req.method} ${req.url}`);
    assert.equal(req.headers.get('authorization'), REQUESTS[name][1]);
    assert.equal(req.redirect, 'error');
    assert.equal(req.method, name === 'token' ? 'POST' : 'GET');
    if (name === 'claude')
      assert.equal(req.headers.get('anthropic-version'), '2023-06-01');
    if (name === 'token')
      assert.deepEqual(
        Object.fromEntries(new URLSearchParams(await req.text())),
        {
          client_id: KEYS.GOOGLE_CLIENT_ID,
          client_secret: KEYS.GOOGLE_CLIENT_SECRET,
          refresh_token: KEYS.GOOGLE_REFRESH_TOKEN,
          grant_type: 'refresh_token',
        },
      );
  }

  const fetchFake: typeof fetch = async (input, init) => {
    const req = new Request(input, init);
    const name = (Object.keys(REQUESTS) as Name[]).find(
      (n) => REQUESTS[n][0] === req.url,
    );
    try {
      assert.ok(init?.signal, 'a request without a time limit');
      await check(name, req);
    } catch (e) {
      // The code under test turns errors into "didn't answer", so they are kept for the test.
      wrong.push(e);
      throw e;
    }
    asked.push(name!);
    const reply = name! in replies ? replies[name!]! : GOOD[name!];
    if (!reply)
      throw new TypeError(`fetch failed: ${Object.values(KEYS).join(' ')}`);
    const [status, body] = reply;
    return new Response(
      typeof body === 'string' ? body : JSON.stringify(body),
      {
        status,
      },
    );
  };

  return {
    fetch: fetchFake,
    asked,
    /** Call at the end of a test. */
    verify: () => assert.deepEqual(wrong, []),
  };
}
