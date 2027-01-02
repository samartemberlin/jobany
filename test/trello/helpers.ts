import { createTrelloClient } from '../../src/trello/client.ts';
import { guardBoard } from '../../src/trello/guard.ts';
import { moveMarker } from '../../src/trello/markers.ts';
import { FakeTrello, KEY, TOKEN } from '../support/fake-trello.ts';

/** A board with one column and one card, and a second board of the same person. */
export function setup() {
  const fake = new FakeTrello();
  /** After a failure. */
  const waits: number[] = [];
  /** To keep the pace: no whole numbers, as the clock has fractions. */
  const paces: number[] = [];
  /** What happens on the board during a wait of either kind. */
  const meanwhile = { do: () => {} };
  const api = createTrelloClient({
    key: KEY,
    token: TOKEN,
    fetch: fake.fetch,
    sleep: async (ms) => {
      (Number.isInteger(ms) && ms >= 2000 ? waits : paces).push(ms);
      meanwhile.do();
    },
  });
  const boardId = fake.addBoard();
  const list = fake.addList(boardId, 'Jan 05 · 03:10');
  const card = fake.addCard(list.id);
  const otherList = fake.addList(fake.addBoard(), 'Elsewhere');
  const otherCard = fake.addCard(otherList.id);
  const board = guardBoard(api, boardId);
  return {
    fake,
    waits,
    paces,
    meanwhile,
    api,
    board,
    boardId,
    list,
    card,
    otherList,
    otherCard,
  };
}

export const MARKER = moveMarker({
  to: 'Irrelevant',
  why: 'score 2, minimum 3',
  from: 'Jan 05 · 03:10',
});
export const SCORE =
  'jobany · score 2/10 (minimum 3)\nJanuary 5, 03:40 · prompts a1b2c3d · some-model';
