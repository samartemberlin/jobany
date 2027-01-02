import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createTrelloClient, TrelloError } from '../../src/trello/client.ts';
import { guardBoard } from '../../src/trello/guard.ts';
import { loadJobIndex } from '../../src/trello/job-index.ts';
import { KEY, TOKEN } from '../support/fake-trello.ts';
import { setup } from './helpers.ts';

describe('loadJobIndex', () => {
  it('reads 2,500 cards page by page, archived ones too', async () => {
    const { fake, board, list, card } = setup();
    for (let i = 1; i < 2500; i++)
      fake.addCard(list.id, {
        desc: `text\n\njobany-key: test:${i}`,
        closed: i % 2 === 0,
      });
    const index = await loadJobIndex(board);
    assert.equal(index.length, 2500);
    assert.equal(new Set(index.map((c) => c.key)).size, 2500);
    assert.equal(index.filter((c) => c.closed).length, 1249);
    const first = { id: card.id, key: null, idList: list.id, closed: false };
    assert.deepEqual(
      index.find((c) => c.id === card.id),
      first,
    );
    assert.equal(fake.requests.length, 3);
    assert.equal(fake.requests[0]?.query.fields, 'id,idList,desc,closed');
  });

  it('asks once more after a full last page', async () => {
    const { fake, board, list } = setup();
    for (let i = 1; i < 1000; i++) fake.addCard(list.id);
    assert.equal((await loadJobIndex(board)).length, 1000);
    assert.equal(fake.requests.length, 2);
  });

  it('stops with an error when the same page comes again', async () => {
    const page = Array.from({ length: 1000 }, (_, i) => ({
      id: `card${i}`,
      idList: 'l1',
      desc: '',
      closed: false,
    }));
    let calls = 0;
    const api = createTrelloClient({
      key: KEY,
      token: TOKEN,
      fetch: async () => {
        if (++calls > 3) return new Response('looping', { status: 400 });
        return Response.json(page);
      },
    });
    await assert.rejects(
      loadJobIndex(guardBoard(api, 'b1')),
      (e: unknown) => e instanceof TrelloError && /same page/.test(e.message),
    );
    assert.equal(calls, 2);
  });
});
