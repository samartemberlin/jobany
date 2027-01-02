import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createTrelloClient, TrelloError } from '../../src/trello/client.ts';
import { guardBoard } from '../../src/trello/guard.ts';
import { checkBoard } from '../../src/trello/private.ts';
import { FakeTrello, KEY, TOKEN } from '../support/fake-trello.ts';
import { setup } from './helpers.ts';

describe('checkBoard', () => {
  it('accepts a private, open board', async () => {
    assert.equal(await checkBoard(setup().board), null);
  });

  it('refuses a board others can see, and a closed one', async () => {
    const { fake, board, boardId } = setup();
    for (const permissionLevel of ['org', 'public', 'enterprise']) {
      fake.boards.set(boardId, { id: boardId, closed: false, permissionLevel });
      assert.match((await checkBoard(board)) ?? '', /isn't private/);
    }
    const permissionLevel = 'private';
    fake.boards.set(boardId, { id: boardId, closed: true, permissionLevel });
    assert.match((await checkBoard(board)) ?? '', /is closed/);
  });

  it('says so if the board can not be read', async () => {
    const { fake, board, api } = setup();
    for (const status of [400, 401, 403, 404]) {
      fake.fail('GET', /boards/, { status });
      assert.match((await checkBoard(board)) ?? '', /can't read the board/);
    }
    for (const wrong of ['unknown', '', 'a/b'])
      assert.match(
        (await checkBoard(guardBoard(api, wrong))) ?? '',
        /can't read the board/,
      );
  });

  it('asks for the full id if the config has the short one', async () => {
    const { fake, api, boardId } = setup();
    fake.boards.set('AbCd1234', fake.boards.get(boardId)!);
    assert.match(
      (await checkBoard(guardBoard(api, 'AbCd1234'))) ?? '',
      /not the full id/,
    );
  });

  it('throws if Trello is down: that is no answer about the board', async () => {
    const fake = new FakeTrello();
    fake.fail('GET', /boards/, { status: 503, times: 9 });
    const api = createTrelloClient({
      key: KEY,
      token: TOKEN,
      fetch: fake.fetch,
      sleep: async () => {},
    });
    await assert.rejects(checkBoard(guardBoard(api, 'b1')), TrelloError);
  });
});
