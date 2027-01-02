import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createTrelloClient, TrelloError } from '../../src/trello/client.ts';
import {
  assertCardsNotEdited,
  JOBANY,
  KEY,
  TOKEN,
  USER,
} from '../support/fake-trello.ts';
import { MARKER, SCORE, setup } from './helpers.ts';

const error =
  (status: number | null, text = /./) =>
  (e: unknown) => {
    assert.ok(e instanceof TrelloError, String(e));
    assert.equal(e.status, status);
    assert.match(e.message, text);
    return true;
  };
const newCard = (idList: string) => ({
  idList,
  name: 'Example — Cook',
  desc: 'text',
  pos: 'bottom' as const,
  idLabels: [],
});

describe('requests', () => {
  it('carry key and token in the header, never in the address', async () => {
    const { fake, api, card } = setup();
    await api.card(card.id);
    const [sent] = fake.requests;
    assert.equal(
      sent?.authorization,
      `OAuth oauth_consumer_key="${KEY}", oauth_token="${TOKEN}"`,
    );
    assert.doesNotMatch(JSON.stringify([sent?.path, sent?.query]), /fake-tre/);
  });

  it('start 125 ms apart, also when started together', async () => {
    const { api, card, paces } = setup();
    await Promise.all(Array.from({ length: 81 }, () => api.card(card.id)));
    assert.equal(paces.length, 80);
    // The calls themselves take a moment.
    for (const [i, ms] of paces.entries())
      assert.ok(ms <= (i + 1) * 125 && ms > i * 125 - 500, `${i}: ${ms}`);
    assert.ok(paces[79]! > 9000);
  });

  it('a write goes out at once, and the next read waits for both', async () => {
    const { api, card, paces } = setup();
    const start = performance.now();
    await Promise.all([
      api.card(card.id),
      api.comment(card.id, 'x'),
      api.card(card.id),
    ]);
    const late = performance.now() - start;
    assert.equal(paces.length, 1);
    assert.ok(paces[0]! <= 250 && paces[0]! > 250 - late, `${paces[0]}`);
  });

  it('never follow a redirect', async () => {
    const modes: unknown[] = [];
    const api = createTrelloClient({
      key: KEY,
      token: TOKEN,
      fetch: async (_url, init) => {
        modes.push(init?.redirect);
        return new Response('{}', { status: 400 });
      },
    });
    await assert.rejects(api.card('c1'), error(400));
    await assert.rejects(api.comment('c1', 'x'), error(400));
    assert.deepEqual(modes, ['error', 'error']);
  });

  it('take only ids: nothing that leads to another address', async () => {
    const { fake, api, card } = setup();
    for (const bad of ['../boards/b1', 'a/b', 'a?b', '', '..'])
      for (const call of [
        api.card(bad),
        api.archiveCard(bad),
        api.comment(bad, 'x'),
        api.removeLabel(card.id, bad),
        api.attachmentText(card.id, bad),
        api.listCards(bad),
        api.board(bad),
      ])
        await assert.rejects(call, error(400, /not an id/));
    assert.equal(fake.requests.length, 0);
  });
});

describe('failures', () => {
  it('429: a read waits 2, 4, 8 and 16 seconds, then gives up', async () => {
    const { fake, api, list, waits } = setup();
    fake.fail('GET', /^\/lists/, { status: 429, times: 4 });
    assert.equal((await api.list(list.id)).id, list.id);
    assert.deepEqual(waits, [2000, 4000, 8000, 16_000]);

    waits.length = 0;
    fake.fail('GET', /^\/lists/, { status: 429, times: 9 });
    await assert.rejects(api.list(list.id), error(429));
    assert.deepEqual(waits, [2000, 4000, 8000, 16_000]);
  });

  it('reads are repeated after an error of the server and a broken connection', async () => {
    const { fake, api, card, waits } = setup();
    fake.fail('GET', /cards/, { status: 503 });
    fake.fail('GET', /cards/, { status: null });
    assert.equal((await api.card(card.id)).id, card.id);
    assert.deepEqual(waits, [2000, 4000]);
  });

  it('a read whose answer breaks off is repeated', async () => {
    const { fake, card } = setup();
    let calls = 0;
    const broken = createTrelloClient({
      key: KEY,
      token: TOKEN,
      sleep: async () => {},
      fetch: async (url, init) => {
        if (++calls > 1) return fake.fetch(url, init);
        const body = new ReadableStream({
          start: (c) => c.error(new Error('terminated')),
        });
        return new Response(body);
      },
    });
    assert.equal((await broken.card(card.id)).id, card.id);
    assert.equal(calls, 2);
  });

  it('a read refused with 404 is not repeated', async () => {
    const { fake, api } = setup();
    await assert.rejects(api.card('unknown'), error(404, /not found/));
    assert.equal(fake.requests.length, 1);
  });

  it('no write is repeated, whatever the failure: that is for the guard', async () => {
    const { fake, api, list, card, waits } = setup();
    const label = fake.addLabel(list.idBoard, 'Score 7');
    const c = card.id;
    const writes = [
      () => api.createCard(newCard(list.id)),
      () => api.comment(c, 'x'),
      () => api.attachText(c, 'a.md', 'x'),
      () => api.attachUrl(c, 'a', 'https://example.com/'),
      () => api.addLabel(c, label.id),
      () => api.removeLabel(c, label.id),
      () => api.moveCard(c, list.id),
      () => api.setPosition(c, 'top'),
      () => api.setDue(c, '2026-02-01T12:00:00.000Z'),
      () => api.archiveCard(c),
      () => api.createList(list.idBoard, 'New', 'top'),
      () => api.createLabel(list.idBoard, 'New', 'red'),
    ];
    for (const write of writes)
      for (const status of [429, 502, null]) {
        fake.requests.length = 0;
        fake.fail('POST', /./, { status, done: true });
        fake.fail('PUT', /./, { status, done: true });
        fake.fail('DELETE', /./, { status, done: true });
        await assert.rejects(write(), error(status));
        assert.equal(fake.requests.length, 1, String(write));
        fake.recover();
      }
    assert.deepEqual(waits, []);
  });

  it('errors show neither key nor token, in any form', async () => {
    const { fake, api, card } = setup();
    const text = `bad header: ${KEY} ${encodeURIComponent(TOKEN)} ${Buffer.from(TOKEN).toString('base64')}`;
    for (const status of [401, null]) {
      fake.fail('POST', /./, { status, text });
      await assert.rejects(api.comment(card.id, 'x'), (e: unknown) => {
        assert.ok(e instanceof TrelloError);
        const all = `${e.stack} ${JSON.stringify(e)} ${e.cause}`;
        assert.match(all, /bad header: \*\*\*/);
        assert.doesNotMatch(all, /fake-trello|ZmFrZS10/);
        return true;
      });
    }
  });

  it('a long answer is cut, on one line', async () => {
    const { fake, api, card } = setup();
    fake.fail('POST', /./, { status: 400, text: 'a\nb '.repeat(5000) });
    await assert.rejects(api.comment(card.id, 'x'), (e: unknown) => {
      assert.ok(e instanceof TrelloError);
      assert.ok(e.message.length < 300);
      assert.doesNotMatch(e.message, /\n/);
      return true;
    });
  });

  it('an answer of another shape is an error that names the field', async () => {
    const { fake, api, card } = setup();
    fake.cards.set(card.id, { ...card, idList: 7 as never });
    await assert.rejects(api.card(card.id), error(200, /"idList"/));
    fake.fail('GET', /./, { status: 200, text: '<html>' });
    await assert.rejects(api.card(card.id), error(200, /not JSON/));
  });
});

describe('cards', () => {
  it('have no call that edits title or text', async () => {
    const { fake, api, list, card } = setup();
    assert.deepEqual(Object.keys(api).sort(), [
      'addLabel',
      'allCards',
      'archiveCard',
      'attachText',
      'attachUrl',
      'attachmentText',
      'attachments',
      'board',
      'card',
      'comment',
      'createCard',
      'createLabel',
      'createList',
      'history',
      'labels',
      'list',
      'listCards',
      'lists',
      'moveCard',
      'removeLabel',
      'setDue',
      'setPosition',
      'sleep',
    ]);
    const label = fake.addLabel(list.idBoard, 'Score 7');
    const column = await api.createList(list.idBoard, 'Closed', 'bottom');
    await api.addLabel(card.id, label.id);
    await api.removeLabel(card.id, label.id);
    await api.moveCard(card.id, column.id);
    await api.setPosition(card.id, 'top');
    await api.setDue(card.id, '2026-02-01T12:00:00.000Z');
    await api.comment(card.id, 'x');
    await api.attachText(card.id, 'posting.md', 'x');
    await api.attachUrl(card.id, 'Drive', 'https://example.com/');
    await api.archiveCard(card.id);
    assertCardsNotEdited(fake.requests);
    const { name, desc, ...now } = await api.card(card.id);
    assert.deepEqual([name, desc], [card.name, card.desc]);
    assert.equal(now.idList, column.id);
    assert.equal(now.due, '2026-02-01T12:00:00.000Z');
    assert.equal(now.closed, true);
  });

  it('that check finds each way to edit a card', () => {
    const put =
      (path: string, body = {}, query = {}, method = 'PUT') =>
      () =>
        assertCardsNotEdited([
          { method, path, body, query, authorization: null },
        ]);
    assert.throws(put('/cards/c1', { idList: 'l1', name: 'x' }));
    assert.throws(put('/cards/c1', { desc: 'x' }));
    assert.throws(put('/cards/c1', {}, { desc: 'x' }));
    assert.throws(put('/cards/c1/name', { value: 'x' }));
    assert.throws(put('/cards/c1', {}, {}, 'DELETE'));
    put('/cards/c1', { idList: 'l1' })();
  });

  it('are created from the known fields only, so none can be a copy', async () => {
    const { fake, api, list } = setup();
    const extra = { ...newCard(list.id), idCardSource: 'c1', closed: true };
    const made = await api.createCard(extra);
    assert.deepEqual(fake.requests[0]?.body, newCard(list.id));
    assert.equal(made.idList, list.id);
  });

  it('of a column come with labels, without archived ones, all pages', async () => {
    const { fake, api, list, card } = setup();
    card.idLabels.push('label1');
    fake.addCard(list.id, { closed: true });
    for (let i = 0; i < 1001; i++) fake.addCard(list.id);
    const cards = await api.listCards(list.id);
    assert.equal(cards.length, 1002);
    assert.equal(new Set(cards.map((c) => c.id)).size, 1002);
    assert.deepEqual(cards.find((c) => c.id === card.id)?.idLabels, ['label1']);
  });
});

describe('labels', () => {
  it('1000 or more are an error: the rest would be missing', async () => {
    const { fake, api, boardId } = setup();
    for (let i = 0; i < 999; i++) fake.addLabel(boardId, `${i}`);
    assert.equal((await api.labels(boardId)).length, 999);
    fake.addLabel(boardId, 'one more');
    await assert.rejects(api.labels(boardId), error(200, /too many labels/));
    fake.addLabel(boardId, 'and another');
    await assert.rejects(api.labels(boardId), error(200, /too many labels/));
  });
});

describe('history', () => {
  const read = (s: ReturnType<typeof setup>) => s.api.history(s.card.id);

  it('gives comments and moves, newest first, and where the card was made, in one call', async () => {
    const s = setup();
    const to = s.fake.addList(s.boardId, 'Irrelevant');
    s.fake.now += 60_000;
    s.fake.move(s.card.id, to.id, JOBANY);
    s.fake.comment(s.card.id, MARKER, JOBANY);
    s.fake.now += 60_000;
    s.fake.comment(s.card.id, 'my note');
    s.fake.move(s.card.id, s.list.id);
    const { comments, moves, createdIn } = await read(s);
    assert.deepEqual(
      comments.map(({ id: _, ...c }) => c),
      [
        { at: '2026-01-05T03:12:00.000Z', by: USER, text: 'my note' },
        {
          at: '2026-01-05T03:11:00.000Z',
          by: JOBANY,
          text: MARKER,
        },
      ],
    );
    assert.deepEqual(
      moves.map(({ id: _, ...m }) => m),
      [
        {
          at: '2026-01-05T03:12:00.000Z',
          by: USER,
          from: to.id,
          to: s.list.id,
        },
        {
          at: '2026-01-05T03:11:00.000Z',
          by: JOBANY,
          from: s.list.id,
          to: to.id,
        },
      ],
    );
    assert.equal(createdIn, s.list.id);
    assert.equal(s.fake.requests.length, 1);
  });

  /** The oldest first; then `notes` comments of the user. */
  function long(...texts: string[]) {
    const s = setup();
    const to = s.fake.addList(s.boardId, 'Irrelevant');
    const notes = (n: number) => {
      for (let i = 0; i < n; i++) s.fake.comment(s.card.id, 'note');
    };
    notes(1500);
    s.fake.move(s.card.id, to.id, JOBANY);
    for (const text of texts) s.fake.comment(s.card.id, text, JOBANY);
    return { ...s, notes };
  }

  it('reads on until marker, score and move are found, and no further', async () => {
    const s = long(MARKER, SCORE);
    s.notes(1100);
    const { comments, moves, createdIn } = await read(s);
    assert.equal(s.fake.requests.length, 2);
    assert.ok(comments.some((c) => c.text === MARKER));
    assert.ok(comments.some((c) => c.text === SCORE));
    assert.equal(moves.length, 1);
    assert.equal(createdIn, null);
  });

  it('reads to the end if the marker or the score is missing', async () => {
    // A comment that only looks like one doesn't count.
    for (const text of [MARKER, SCORE]) {
      const s = long(text, 'jobany: moved to', 'jobany · score 2/10');
      assert.equal((await read(s)).createdIn, s.list.id);
      assert.equal(s.fake.requests.length, 2);
    }
  });

  it('finds the move when a page ends between it and its marker', async () => {
    const s = long(MARKER, SCORE);
    s.notes(998);
    assert.equal((await read(s)).moves.length, 1);
    assert.equal(s.fake.requests.length, 2);
  });
});

describe('attachments', () => {
  it('lists files and links', async () => {
    const { fake, api, card } = setup();
    await api.attachText(card.id, 'posting.md', 'Grüße\n**bold**');
    await api.attachUrl(card.id, 'Drive', 'https://example.com/');
    const [file, link] = await api.attachments(card.id);
    assert.deepEqual([file?.name, file?.isUpload], ['posting.md', true]);
    assert.deepEqual(
      [link?.name, link?.url, link?.isUpload],
      ['Drive', 'https://example.com/', false],
    );
    assert.equal(
      await api.attachmentText(card.id, file!.id),
      'Grüße\n**bold**',
    );
    assert.equal(fake.requests.at(-1)?.authorization?.slice(0, 5), 'OAuth');
  });

  it('sends nothing to a host that is not Trello, or for a link', async () => {
    const { fake, api, card } = setup();
    for (const given of [
      { url: 'https://example.com/a' },
      { url: 'http://trello.com/a' },
      { url: 'https://trello.com:8443/a' },
      { url: 'https://trello.com@example.com/a' },
      { url: 'https://trello.com.example.com/a' },
      { url: 'https://evil.trello.com/a' },
      { url: 'nonsense' },
      { isUpload: false },
    ]) {
      const file = fake.attach(card.id, given);
      fake.requests.length = 0;
      await assert.rejects(
        api.attachmentText(card.id, file.id),
        error(200, /not a file kept by Trello/),
      );
      assert.equal(fake.requests.length, 1, given.url);
    }
  });

  const redirected = (location: string) => {
    const s = setup();
    const file = s.fake.attach(s.card.id, {});
    s.fake.elsewhere.set(
      file.url,
      () => new Response(null, { status: 302, headers: { location } }),
    );
    return { ...s, read: () => s.api.attachmentText(s.card.id, file.id) };
  };

  it('follows one redirect, without the token, also to Trello itself', async () => {
    for (const to of ['https://files.example.com/x', 'https://trello.com/x']) {
      const { fake, read } = redirected(to);
      fake.elsewhere.set(to, () => new Response('the text'));
      assert.equal(await read(), 'the text');
      assert.equal(fake.requests.at(-1)?.path, to);
      assert.equal(fake.requests.at(-1)?.authorization, null);
    }
  });

  it('follows no second redirect, and none without https', async () => {
    const twice = redirected('https://files.example.com/x');
    twice.fake.elsewhere.set(
      'https://files.example.com/x',
      () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://files.example.com/y' },
        }),
    );
    await assert.rejects(twice.read(), error(null, /redirect/));
    assert.ok(!twice.fake.requests.some((r) => r.path.endsWith('/y')));

    const plain = redirected('http://files.example.com/x');
    await assert.rejects(plain.read(), error(200, /bad redirect/));
    assert.equal(plain.fake.requests.length, 2);
  });

  it('stops at 2 MB', async () => {
    const { fake, api, card } = setup();
    const fits = fake.attach(card.id, { text: 'x'.repeat(2_000_000) });
    assert.equal((await api.attachmentText(card.id, fits.id)).length, 2e6);

    const endless = fake.attach(card.id, {});
    let sent = 0;
    let ended = false;
    const body = () =>
      new ReadableStream({
        pull(c) {
          sent += 100_000;
          if (sent > 9_000_000) return c.close();
          c.enqueue(new Uint8Array(100_000));
        },
        cancel() {
          ended = true;
        },
      });
    fake.elsewhere.set(endless.url, () => new Response(body()));
    await assert.rejects(
      api.attachmentText(card.id, endless.id),
      error(200, /larger than 2 MB/),
    );
    assert.ok(sent < 2_500_000, `${sent}`);
    assert.ok(ended);
  });
});
