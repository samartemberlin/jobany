import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkConnections } from '../../src/run/check-connections.ts';
import {
  BOARD,
  fakeServices,
  KEYS,
  type Name,
  type Reply,
} from './fake-services.ts';

type Replies = Partial<Record<Name, Reply>>;

/** Returns the fix of each service, null for OK. */
async function fixes(replies: Replies = {}, env = {}, boardId = BOARD) {
  const services = fakeServices(replies);
  const results = await checkConnections({
    env: { ...KEYS, ...env },
    boardId,
    fetch: services.fetch,
  });
  services.verify();
  assert.deepEqual(
    results.map((r) => r.name),
    ['Trello', 'Claude', 'Google'],
  );
  for (const r of results) assert.equal(r.ok, r.fix === null);
  const [Trello, Claude, Google] = results.map((r) => r.fix);
  return { Trello, Claude, Google, asked: services.asked.toSorted() };
}

const ALL = ['board', 'claude', 'drive', 'me', 'token'];
const OK = { Trello: null, Claude: null, Google: null };
const REFUSED = {
  Trello: 'refused the saved sign-in. Run: connect trello',
  Claude: 'refused the saved sign-in. Run: connect claude',
  Google: 'refused the saved sign-in. Run: connect google',
};
const LATER = "didn't answer. Try again later.";
const later = (status: number) =>
  `didn't answer properly (status ${status}). Try again later.`;
const later403 =
  "answered 403. Try again later; if it stays, ask Jobany's owner.";
const BOARD_UNREADABLE =
  "this account can't read the board. Correct board_id in config/settings.yml, or sign in with the board's account. Run: connect trello";

type Service = keyof typeof OK;
/** Expects this fix for one service, and OK for the other two. */
function only(service: Service, fix: string, replies: Replies, env = {}) {
  return async () => {
    const { asked: _, ...got } = await fixes(replies, env);
    assert.deepEqual(got, { ...OK, [service]: fix });
  };
}

const driveError = (reason: string): Reply => [
  403,
  { error: { code: 403, errors: [{ domain: 'global', reason }] } },
];

describe('checkConnections', () => {
  it('says OK, with one look at each service', async () => {
    assert.deepEqual(await fixes(), { ...OK, asked: ALL });
  });

  it('asks for no board without a board id', async () => {
    const { asked } = await fixes({}, {}, '');
    assert.deepEqual(asked, ['claude', 'drive', 'me', 'token']);
  });

  it('reports all three when all are broken', async () => {
    const { asked: _, ...got } = await fixes({
      me: [401, 'invalid key'],
      claude: null,
      token: [400, { error: 'invalid_grant' }],
    });
    assert.deepEqual(got, { ...REFUSED, Claude: LATER });
  });

  describe('a refused sign-in', () => {
    const cases: [string, Service, Replies][] = [
      ['Trello 401', 'Trello', { me: [401, 'invalid token'] }],
      ['Trello 403', 'Trello', { me: [403, { message: 'no' }] }],
      ['Claude 401', 'Claude', { claude: [401, {}] }],
      ['Claude 403', 'Claude', { claude: [403, { type: 'error' }] }],
      ['Drive 401', 'Google', { drive: [401, {}] }],
      [
        'Drive without the permission',
        'Google',
        { drive: driveError('insufficientPermissions') },
      ],
      ...[
        'invalid_grant',
        'invalid_client',
        'deleted_client',
        'unauthorized_client',
      ].map((error): [string, Service, Replies] => [
        `Google ${error}`,
        'Google',
        { token: [error === 'invalid_client' ? 401 : 400, { error }] },
      ]),
    ];
    for (const [name, service, replies] of cases)
      it(name, only(service, REFUSED[service], replies));
  });

  describe('no useful answer is never a reason to renew', () => {
    const services: [Service, Name][] = [
      ['Trello', 'me'],
      ['Trello', 'board'],
      ['Claude', 'claude'],
      ['Google', 'token'],
      ['Google', 'drive'],
    ];
    for (const [service, name] of services) {
      it(`${name}: no connection`, only(service, LATER, { [name]: null }));
      for (const status of [429, 500, 503])
        it(
          `${name}: ${status}`,
          only(service, later(status), { [name]: [status, 'busy'] }),
        );
      it(
        `${name}: 200 with something else`,
        only(service, later(200), { [name]: [200, '<html>Sign in</html>'] }),
      );
      it(
        `${name}: 200 with other JSON`,
        only(service, later(200), { [name]: [200, {}] }),
      );
    }
    it(
      'Drive asked too often',
      only('Google', later403, { drive: driveError('rateLimitExceeded') }),
    );
    for (const [service, name] of services)
      it(
        `${name}: 403 with a page of a firewall`,
        only(service, later403, { [name]: [403, '<html>Blocked</html>'] }),
      );
    it(
      'an unknown error of the Google sign-in',
      only('Google', later(400), { token: [400, { error: 'odd' }] }),
    );
  });

  describe('a block that stays', () => {
    it(
      'the Drive API is off',
      only(
        'Google',
        "the Drive API is switched off in the Google project. Ask Jobany's owner to switch it on.",
        { drive: driveError('accessNotConfigured') },
      ),
    );
    it(
      'the organization of the account forbids it',
      only(
        'Google',
        "the organization of this Google account doesn't allow Jobany. Ask its administrator, or sign in with another account. Run: connect google",
        { drive: driveError('domainPolicy') },
      ),
    );
  });

  describe('a secret', () => {
    const owner = (secret: string): Service =>
      secret.startsWith('TRELLO')
        ? 'Trello'
        : secret.startsWith('CLAUDE')
          ? 'Claude'
          : 'Google';
    for (const secret of Object.keys(KEYS)) {
      const service = owner(secret);
      const command = `Run: connect ${service.toLowerCase()}`;
      for (const value of [undefined, ''])
        it(
          `${secret} is ${value === '' ? 'empty' : 'missing'}`,
          only(
            service,
            `missing secret ${secret}. ${command}`,
            {},
            {
              [secret]: value,
            },
          ),
        );
      it(
        `${secret} was saved with a line break`,
        only(service, REFUSED[service], {}, { [secret]: 'fake\nkey' }),
      );
    }

    it('all are missing: each is named and nobody is asked', async () => {
      const none = Object.fromEntries(
        Object.keys(KEYS).map((k) => [k, undefined]),
      );
      assert.deepEqual(await fixes({}, none), {
        Trello: 'missing secret TRELLO_KEY, TRELLO_TOKEN. Run: connect trello',
        Claude: 'missing secret CLAUDE_CODE_OAUTH_TOKEN. Run: connect claude',
        Google:
          'missing secret GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN. Run: connect google',
        asked: [],
      });
    });
  });

  describe('the board', () => {
    for (const status of [400, 401, 403, 404])
      it(
        `can't be read: ${status}`,
        only('Trello', BOARD_UNREADABLE, {
          board: [status, { message: 'no' }],
        }),
      );
    it('has an id with a broken character', async () => {
      const { asked, ...got } = await fixes({}, {}, 'a\ud800');
      assert.deepEqual(got, { ...OK, Trello: BOARD_UNREADABLE });
      assert.ok(!asked.includes('board'));
    });
    it(
      'is closed',
      only('Trello', 'the board is closed. Reopen it in Trello.', {
        board: [200, { closed: true, prefs: { permissionLevel: 'private' } }],
      }),
    );
    for (const permissionLevel of ['org', 'public'])
      it(
        `is open to others: ${permissionLevel}`,
        only(
          'Trello',
          "the board isn't private. Set its visibility to Private in Trello.",
          { board: [200, { closed: false, prefs: { permissionLevel } }] },
        ),
      );
  });
});
