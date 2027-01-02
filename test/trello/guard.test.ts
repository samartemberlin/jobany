import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createTrelloClient,
  TrelloError,
  WAITS,
} from '../../src/trello/client.ts';
import { type Board, GuardError, guardBoard } from '../../src/trello/guard.ts';
import { readOnly } from '../../src/trello/read-only.ts';
import { KEY, TOKEN } from '../support/fake-trello.ts';
import { MARKER, setup } from './helpers.ts';

/** Every call for a card. */
const cardCalls = (board: Board, c: string, from: string, to = from) => ({
  card: () => board.card(c),
  history: () => board.history(c),
  attachments: () => board.attachments(c),
  attachmentText: () => board.attachmentText(c, 'a1'),
  comment: () => board.comment(c, 'x'),
  addLabel: () => board.addLabel(c, 'l1'),
  removeLabel: () => board.removeLabel(c, 'l1'),
  moveCard: () => board.moveCard(c, from, to),
  setPosition: () => board.setPosition(c, from, 'top'),
  setDue: () => board.setDue(c, '2026-02-01T12:00:00.000Z'),
  archiveCard: () => board.archiveCard(c, from),
  attachText: () => board.attachText(c, 'a.md', 'x'),
  attachUrl: () => board.attachUrl(c, 'a', 'https://example.com/'),
});
const newCard = (idList: string) => ({
  idList,
  name: 'Example — Cook',
  desc: '',
  pos: 'bottom' as const,
  idLabels: [],
});
const boardCalls = (board: Board, listId: string) => ({
  listCards: () => board.listCards(listId),
  createCard: () => board.createCard(newCard(listId)),
  state: () => board.state(),
  lists: () => board.lists(),
  allCards: () => board.allCards((c) => c.id),
  labels: () => board.labels(),
  createList: () => board.createList('New', 'top'),
  createLabel: () => board.createLabel('New', 'red'),
});

/** Such a card fails alone, or nothing was done with it. A GuardError would end the run for something the user did. */
async function skipped(name: string, call: Promise<unknown>) {
  const result = await call.catch((e: unknown) => {
    assert.ok(e instanceof TrelloError, name);
    assert.match(e.message, /is on another board/);
    return false;
  });
  assert.equal(result, false, name);
}

describe('guardBoard', () => {
  it('refuses a card of another board before anything is done to it', async () => {
    const { fake, board, list, otherCard } = setup();
    const calls = cardCalls(board, otherCard.id, list.id);
    for (const [name, call] of Object.entries(calls)) {
      fake.requests.length = 0;
      await skipped(name, call());
      const sent = fake.requests.map((r) => `${r.method} ${r.path}`);
      assert.equal(sent.pop(), `GET /cards/${otherCard.id}`, name);
      assert.deepEqual(
        sent,
        name === 'moveCard' ? [`GET /lists/${list.id}`] : [],
      );
    }
  });

  it('notices that a card moved to another board a moment ago', async () => {
    const { fake, board, list, card, otherList } = setup();
    await board.card(card.id);
    await board.listCards(list.id);
    await board.comment(card.id, 'still here');
    fake.move(card.id, otherList.id);
    const { card: _, ...calls } = cardCalls(board, card.id, list.id);
    fake.requests.length = 0;
    for (const [name, call] of Object.entries(calls))
      await skipped(name, call());
    assert.ok(fake.requests.every((r) => r.method === 'GET'));
  });

  it('refuses a column of another board', async () => {
    const { fake, board, list, card, otherList } = setup();
    for (const call of [
      board.listCards(otherList.id),
      board.createCard(newCard(otherList.id)),
      board.moveCard(card.id, list.id, otherList.id),
    ])
      await assert.rejects(call, GuardError);
    for (const r of fake.requests)
      assert.equal(`${r.method} ${r.path}`, `GET /lists/${otherList.id}`);
  });

  it('puts no card into an archived column, and that does not end the run', async () => {
    const { fake, board, card, list } = setup();
    list.closed = true;
    await assert.rejects(board.createCard(newCard(list.id)), TrelloError);
    await assert.rejects(
      board.moveCard(card.id, list.id, list.id),
      TrelloError,
    );
    assert.ok(fake.requests.every((r) => r.method === 'GET'));
    assert.equal((await board.listCards(list.id)).length, 1);
  });

  it('passes every call on for its own board', async () => {
    const { fake, board, boardId, list, card } = setup();
    const label = fake.addLabel(boardId, 'Score 7', 'green');
    const made = await board.createList('To apply', 'top');
    assert.deepEqual(
      (await board.lists()).map((l) => [l.name, l.idBoard]),
      [
        [list.name, boardId],
        ['To apply', boardId],
      ],
    );
    assert.ok(made.pos < list.pos);
    await board.createLabel('Score 8', 'green');
    assert.deepEqual(
      (await board.labels()).map((l) => l.name),
      ['Score 7', 'Score 8'],
    );
    await board.addLabel(card.id, label.id);
    assert.equal(await board.moveCard(card.id, list.id, made.id), true);
    await board.comment(card.id, MARKER);
    const due = '2026-02-01T12:00:00.000Z';
    assert.equal(await board.setDue(card.id, due), true);
    assert.equal(await board.setPosition(card.id, made.id, 5), true);
    const now = await board.card(card.id);
    assert.deepEqual(
      [now.idLabels, now.idList, now.due, now.pos],
      [[label.id], made.id, due, 5],
    );
    await board.removeLabel(card.id, label.id);
    await board.attachText(card.id, 'posting.md', 'text');
    await board.attachUrl(card.id, 'Drive', 'https://example.com/');
    const [file] = await board.attachments(card.id);
    assert.equal(await board.attachmentText(card.id, file!.id), 'text');
    const history = await board.history(card.id);
    assert.equal(history.moves[0]?.to, made.id);
    assert.equal(history.comments.length, 1);
    assert.equal(await board.archiveCard(card.id, made.id), true);
    assert.deepEqual(await board.listCards(made.id), []);
    assert.deepEqual(await board.allCards((c) => c.closed), [true]);
  });
});

describe('the user and Jobany at the same moment', () => {
  const MOVES = ['moveCard', 'setPosition', 'archiveCard'] as const;
  const isWrite = (r: { method: string }) => r.method !== 'GET';

  /** The calls that need the card where it was, and what the user can do to it. */
  function scene() {
    const s = setup();
    const to = s.fake.addList(s.boardId, 'Irrelevant');
    const wanted = s.fake.addList(s.boardId, 'To apply');
    const calls = cardCalls(s.board, s.card.id, s.list.id, to.id);
    const user = {
      moves: () => s.fake.move(s.card.id, wanted.id),
      archives: () => {
        s.card.closed = true;
      },
      'moves to another board': () => s.fake.move(s.card.id, s.otherList.id),
    };
    return { ...s, calls, user, wanted };
  }
  const ACTS = Object.keys(scene().user) as (keyof ReturnType<
    typeof scene
  >['user'])[];

  it('does nothing if the card is elsewhere or archived', async () => {
    for (const name of MOVES)
      for (const act of ACTS) {
        const { fake, calls, user } = scene();
        user[act]();
        assert.equal(await calls[name](), false, `${name}, user ${act}`);
        assert.ok(!fake.requests.some(isWrite));
      }
  });

  it('does nothing if the whole column went to another board', async () => {
    for (const name of MOVES) {
      const { fake, calls, card, otherList } = scene();
      card.idBoard = otherList.idBoard;
      assert.equal(await calls[name](), false, name);
      assert.ok(!fake.requests.some(isWrite));
    }
  });

  it('looks again after a 429', async () => {
    for (const name of MOVES)
      for (const act of ACTS) {
        const s = scene();
        s.fake.fail('PUT', /cards/, { status: 429, times: 2 });
        // During the second wait, so one look again isn't enough.
        s.meanwhile.do = () => {
          if (s.waits.length === 2) {
            s.meanwhile.do = () => {};
            s.user[act]();
          }
        };
        const call = s.calls[name]();
        assert.equal(await call, false, `${name}, user ${act}`);
        assert.deepEqual(s.waits, [2000, 4000]);
        assert.equal(s.fake.requests.filter(isWrite).length, 2);
      }
  });

  it('lets no wait for the pace come between the look and the write', async () => {
    // The user acts during the first, second, ... wait, while other calls fill the queue.
    for (const name of MOVES)
      for (const act of ACTS)
        for (let nth = 1; ; nth++) {
          const s = scene();
          let left = nth;
          s.meanwhile.do = () => {
            if (--left === 0) s.user[act]();
          };
          const others = [1, 2, 3].map(() => s.board.labels());
          const result = await s.calls[name]();
          const acted = left <= 0;
          await Promise.all(others);
          const wrote = s.fake.requests.some(isWrite);
          assert.equal(wrote, result, `${name}, user ${act}, wait ${nth}`);
          if (!acted) {
            assert.ok(wrote);
            break;
          }
          assert.ok(!wrote, `${name}, user ${act}, wait ${nth}`);
        }
  });

  it('sets no due date over one that is there, also after a 429', async () => {
    const { fake, board, card, meanwhile } = setup();
    fake.fail('PUT', /cards/, { status: 429 });
    meanwhile.do = () => {
      if (fake.requests.some(isWrite)) card.due = '2026-03-01T12:00:00.000Z';
    };
    assert.equal(await board.setDue(card.id, '2026-02-01T12:00:00Z'), false);
    assert.equal(card.due, '2026-03-01T12:00:00.000Z');
    assert.equal(await board.setDue(card.id, '2026-02-01T12:00:00Z'), false);
    assert.equal(fake.requests.filter(isWrite).length, 1);
  });

  it('sets no due date on an archived card', async () => {
    const { fake, board, card } = setup();
    card.closed = true;
    assert.equal(await board.setDue(card.id, '2026-02-01T12:00:00Z'), false);
    assert.ok(!fake.requests.some(isWrite));
  });

  it('makes no card in a column archived during the wait', async () => {
    const { fake, board, list, meanwhile } = setup();
    fake.fail('POST', /cards/, { status: 429 });
    meanwhile.do = () => {
      if (fake.requests.some(isWrite)) list.closed = true;
    };
    await assert.rejects(board.createCard(newCard(list.id)), /is archived/);
    assert.equal(fake.requests.filter(isWrite).length, 1);
  });

  it('repeats every write after a 429, gives up after four, and repeats none that may have happened', async () => {
    const writes = (s: ReturnType<typeof scene>) => {
      const { createCard, createList, createLabel } = boardCalls(
        s.board,
        s.list.id,
      );
      const {
        card: _c,
        history: _h,
        attachments: _a,
        attachmentText: _t,
        ...rest
      } = s.calls;
      return { ...rest, createCard, createList, createLabel };
    };
    for (const name of Object.keys(writes(scene())) as (keyof ReturnType<
      typeof writes
    >)[])
      for (const [status, times, tries] of [
        [429, 4, 5],
        [429, 9, 5],
        [502, 1, 1],
        [null, 1, 1],
      ] as const) {
        const s = scene();
        const call = writes(s)[name];
        for (const method of ['POST', 'PUT', 'DELETE'])
          s.fake.fail(method, /./, { status, times });
        if (times === 4) assert.notEqual(await call(), false, name);
        else
          await assert.rejects(
            call(),
            (e) => e instanceof TrelloError && e.status === status,
          );
        assert.equal(s.fake.requests.filter(isWrite).length, tries, name);
        assert.deepEqual(s.waits, WAITS.slice(0, tries - 1), name);
      }
  });
});

describe('a 429 whose text breaks off', () => {
  it('is still one, so the write is repeated', async () => {
    const { fake, boardId, list } = setup();
    let writes = 0;
    const api = createTrelloClient({
      key: KEY,
      token: TOKEN,
      sleep: async () => {},
      fetch: async (url, init) => {
        if (init?.method !== 'POST' || ++writes > 1)
          return fake.fetch(url, init);
        const body = new ReadableStream({
          start: (c) => c.error(new Error('terminated')),
        });
        return new Response(body, { status: 429 });
      },
    });
    await guardBoard(api, boardId).createCard(newCard(list.id));
    assert.equal(writes, 2);
  });
});

describe('readOnly', () => {
  it('refuses every write without a request, and lets reads through', async () => {
    const { fake, board, card, list } = setup();
    const file = fake.attach(card.id, { text: 'text' });
    const safe = readOnly(board);
    const calls = {
      ...cardCalls(safe, card.id, list.id),
      ...boardCalls(safe, list.id),
      attachmentText: () => safe.attachmentText(card.id, file.id),
    };
    // A new method must be added above.
    assert.deepEqual(Object.keys(calls).sort(), Object.keys(board).sort());
    const refused: string[] = [];
    for (const [name, call] of Object.entries(calls)) {
      fake.requests.length = 0;
      try {
        await call();
      } catch (e) {
        assert.ok(e instanceof GuardError, name);
        assert.match(e.message, new RegExp(name));
        assert.equal(fake.requests.length, 0, name);
        refused.push(name);
      }
      assert.ok(fake.requests.every((r) => r.method === 'GET'));
    }
    assert.deepEqual(refused.sort(), [
      'addLabel',
      'archiveCard',
      'attachText',
      'attachUrl',
      'comment',
      'createCard',
      'createLabel',
      'createList',
      'moveCard',
      'removeLabel',
      'setDue',
      'setPosition',
    ]);
  });

  it('refuses a method it does not know', async () => {
    const { board } = setup();
    const more = { ...board, renameCard: async () => {} };
    const safe = readOnly(more) as typeof more;
    await assert.rejects(safe.renameCard(), GuardError);
  });
});
