// Trello in memory: every call Jobany's client makes, and what the user does on the board. Anything else is an error.
import assert from 'node:assert/strict';
import type { Attachment, Card, Label, List } from '../../src/trello/api.ts';

export const KEY = 'fake-trello-key';
export const TOKEN = 'fake-trello-token';
export const USER = 'fake-user';
export const JOBANY = 'fake-jobany';
const AUTH = `OAuth oauth_consumer_key="${KEY}", oauth_token="${TOKEN}"`;
const API = 'https://api.trello.com/1';

type Json = Record<string, unknown>;
type Action = {
  id: string;
  type: 'commentCard' | 'updateCard' | 'createCard';
  date: string;
  idMemberCreator: string;
  data: Json;
};
type FakeBoard = {
  id: string;
  name?: string;
  idOrganization?: string;
  closed: boolean;
  permissionLevel: string;
};
type File = Attachment & { text: string };
export type Sent = {
  method: string;
  /** Without the query, and without https://api.trello.com/1. */
  path: string;
  query: Json;
  body: Json;
  authorization: string | null;
};
type Failure = {
  method: string;
  path: RegExp;
  /** A status, or null for a broken connection. */
  status: number | null;
  times: number;
  /** The write happens, only the answer is lost. */
  done: boolean;
  text: string;
};

/** The one in a board's web address. */
export const shortId = (boardId: string): string => boardId.slice(-8);

export class FakeTrello {
  /** Time of the next action. Ids hold it, as Trello's do. */
  now = Date.parse('2026-01-05T03:10:00.000Z');
  /** Ids and names of the account's workspaces. */
  workspaces = new Map<string, string>();
  boards = new Map<string, FakeBoard>();
  lists = new Map<string, List>();
  cards = new Map<string, Card>();
  labels = new Map<string, Label & { idBoard: string }>();
  actions = new Map<string, Action[]>();
  files = new Map<string, File[]>();
  /** Every request, failed ones too. */
  requests: Sent[] = [];
  /** Answers for other addresses, such as the target of a redirect. */
  elsewhere = new Map<string, () => Response>();
  private failures: Failure[] = [];
  private count = 0;

  id(): string {
    const seconds = Math.floor(this.now / 1000).toString(16);
    return seconds + (++this.count).toString(16).padStart(16, '0');
  }

  addBoard(permissionLevel = 'private', more: Partial<FakeBoard> = {}): string {
    const id = this.id();
    this.boards.set(id, {
      id,
      name: 'Board',
      idOrganization: '',
      closed: false,
      permissionLevel,
      ...more,
    });
    return id;
  }

  addList(idBoard: string, name: string, pos: unknown = 'bottom'): List {
    const others = [...this.lists.values()].filter(
      (l) => l.idBoard === idBoard,
    );
    const list = {
      id: this.id(),
      idBoard,
      name,
      closed: false,
      pos: place(pos, others),
    };
    this.lists.set(list.id, list);
    return list;
  }

  addLabel(idBoard: string, name: string, color: string | null = null): Label {
    const label = { id: this.id(), idBoard, name, color };
    this.labels.set(label.id, label);
    return label;
  }

  addCard(idList: string, given: Partial<Card> = {}, by = JOBANY): Card {
    const list = this.lists.get(idList);
    assert.ok(list, 'no such column');
    const id = this.id();
    const card: Card = {
      id,
      idBoard: list.idBoard,
      idList,
      name: 'Example — Assistant',
      desc: '',
      idLabels: [],
      closed: false,
      due: null,
      shortUrl: `https://trello.com/c/${id.slice(-8)}`,
      ...given,
      pos: place(given.pos ?? 'bottom', this.inList(idList)),
    };
    this.cards.set(id, card);
    this.act(id, 'createCard', { list: { id: idList } }, by);
    return card;
  }

  comment(cardId: string, text: string, by = USER): void {
    this.act(cardId, 'commentCard', { text }, by);
  }

  move(cardId: string, idList: string, by = USER): void {
    const card = this.card(cardId);
    const list = this.lists.get(idList);
    assert.ok(list, 'no such column');
    const lists = {
      listBefore: { id: card.idList },
      listAfter: { id: idList },
    };
    if (list.idBoard === card.idBoard)
      this.act(cardId, 'updateCard', lists, by);
    card.idList = idList;
    card.idBoard = list.idBoard;
  }

  attach(cardId: string, given: Partial<File>): File {
    const id = this.id();
    const file: File = {
      id,
      name: 'posting.md',
      isUpload: true,
      url: `https://trello.com/1/cards/${cardId}/attachments/${id}/download/posting.md`,
      text: '',
      ...given,
    };
    this.files.set(cardId, [...(this.files.get(cardId) ?? []), file]);
    return file;
  }

  /** The next `times` requests that fit get `status`, or no answer. */
  fail(method: string, path: RegExp, o: Partial<Failure> = {}): void {
    const rest = { status: 502, times: 1, done: false, text: 'down', ...o };
    this.failures.push({ ...rest, method, path });
  }

  /** All works again. */
  recover(): void {
    this.failures = [];
  }

  fetch: typeof fetch = async (input, init) => {
    const req = new Request(input, init);
    assert.ok(init?.signal, 'a request without a time limit');
    const url = new URL(req.url);
    const sent: Sent = {
      method: req.method,
      path: req.url.startsWith(API)
        ? url.pathname.slice(2)
        : url.origin + url.pathname,
      query: Object.fromEntries(url.searchParams),
      body: await bodyOf(req),
      authorization: req.headers.get('authorization'),
    };
    this.requests.push(sent);
    const failure = this.failures.find(
      (f) => f.times > 0 && f.method === req.method && f.path.test(sent.path),
    );
    if (failure) {
      failure.times--;
      if (failure.done) this.answer(sent);
      if (failure.status === null) throw new TypeError(failure.text);
      return new Response(failure.text, { status: failure.status });
    }
    const other = this.elsewhere.get(req.url);
    if (other) {
      const res = other();
      const to = res.headers.get('location');
      if (!to || req.redirect === 'manual') return res;
      if (req.redirect === 'error') throw new TypeError('unexpected redirect');
      return this.fetch(to, init);
    }
    if (sent.authorization !== AUTH)
      return new Response('invalid token', { status: 401 });
    return this.answer(sent);
  };

  private answer({ method, path, query, body }: Sent): Response {
    const [kind, id = '', part, partId] = path.slice(1).split('/');
    const route = `${method} ${kind}${part ? `/${part}` : ''}`;
    const missing = new Response('not found', { status: 404 });
    if (path.startsWith('https://trello.com/')) {
      const files = [...this.files.values()].flat();
      const file = files.find((f) => f.url === path);
      return file ? new Response(file.text) : missing;
    }
    if (route === 'GET members' && id === 'me') return json({ id: JOBANY });
    if (route === 'GET members/organizations' && id === 'me')
      return json(
        [...this.workspaces].map(([id, displayName]) => ({ id, displayName })),
      );
    if (route === 'GET organizations/boards') {
      if (!this.workspaces.has(id)) return missing;
      return json(
        [...this.boards.values()].filter((b) => b.idOrganization === id),
      );
    }
    if (route === 'POST boards') {
      // As in the address, where everything is a text. What Jobany must say itself is the other way round here.
      const { defaultLists, defaultLabels, prefs_permissionLevel } = query;
      const board = this.addBoard(String(prefs_permissionLevel ?? 'org'), {
        name: String(query.name),
        idOrganization: String(query.idOrganization),
      });
      if (defaultLists !== 'false') this.addList(board, 'To Do');
      if (defaultLabels !== 'false') this.addLabel(board, '', 'green');
      return json({ id: board });
    }
    if (kind === 'boards') {
      // Trello also takes the short id.
      const board = [...this.boards.values()].find(
        (b) => b.id === id || shortId(b.id) === id,
      );
      if (!board) return missing;
      const here = <T extends { idBoard: string }>(all: Map<string, T>) =>
        [...all.values()].filter((x) => x.idBoard === board.id);
      if (route === 'GET boards') {
        const { id, closed, permissionLevel } = board;
        return json({ id, closed, prefs: { permissionLevel } });
      }
      if (route === 'GET boards/lists') return json(here(this.lists));
      if (route === 'GET boards/labels')
        return json(here(this.labels).slice(0, Number(query.limit)));
      if (route === 'GET boards/cards' && partId === 'all')
        return json(page(here(this.cards), query));
    }
    if (kind === 'lists' && id) {
      const list = this.lists.get(id);
      if (!list) return missing;
      if (route === 'GET lists') return json(list);
      if (route === 'GET lists/cards') {
        assert.equal(query.filter, 'open');
        return json(page(this.inList(id), query).sort((a, b) => a.pos - b.pos));
      }
    }
    if (route === 'POST lists')
      return json(
        this.addList(String(body.idBoard), String(body.name), body.pos),
      );
    if (route === 'POST labels')
      return json(
        this.addLabel(
          String(body.idBoard),
          String(body.name),
          String(body.color),
        ),
      );
    if (route === 'POST cards' && !id)
      return json(this.addCard(String(body.idList), body as Partial<Card>));
    const card = this.cards.get(id);
    if (kind !== 'cards' || !card) return missing;
    if (route === 'GET cards') return json(card);
    if (route === 'PUT cards') {
      const { idList, pos, ...rest } = body;
      if (idList) this.move(id, String(idList), JOBANY);
      if (pos !== undefined)
        card.pos = place(
          pos,
          this.inList(card.idList).filter((c) => c !== card),
        );
      Object.assign(card, rest);
      return json(card);
    }
    if (route === 'GET cards/actions')
      return json(page(this.actions.get(id) ?? [], query));
    if (route === 'POST cards/actions' && partId === 'comments') {
      this.comment(id, String(body.text), JOBANY);
      return json({ id: this.actions.get(id)?.at(-1)?.id });
    }
    if (route === 'POST cards/idLabels') {
      if (card.idLabels.includes(String(body.value)))
        return new Response('already on the card', { status: 400 });
      card.idLabels.push(String(body.value));
      return json(card.idLabels);
    }
    if (route === 'DELETE cards/idLabels') {
      card.idLabels = card.idLabels.filter((l) => l !== partId);
      return json({});
    }
    const files = this.files.get(id) ?? [];
    if (route === 'GET cards/attachments') {
      if (!partId) return json(files);
      const file = files.find((f) => f.id === partId);
      return file ? json(file) : missing;
    }
    if (route === 'POST cards/attachments') {
      const { name, url, file } = body as Record<string, string>;
      const given = url ? { url, isUpload: false } : { text: file };
      return json(this.attach(id, { name, ...given }));
    }
    throw new Error(`unexpected request: ${method} ${path}`);
  }

  private card(id: string): Card {
    const card = this.cards.get(id);
    assert.ok(card, 'no such card');
    return card;
  }

  private inList(idList: string): Card[] {
    return [...this.cards.values()].filter(
      (c) => c.idList === idList && !c.closed,
    );
  }

  private act(
    cardId: string,
    type: Action['type'],
    data: Json,
    idMemberCreator: string,
  ): void {
    const date = new Date(this.now).toISOString();
    const action = { id: this.id(), type, date, idMemberCreator, data };
    this.actions.set(cardId, [...(this.actions.get(cardId) ?? []), action]);
  }
}

const json = (value: unknown) => new Response(JSON.stringify(value));

function place(pos: unknown, others: { pos: number }[]): number {
  if (typeof pos === 'number') return pos;
  const all = others.map((o) => o.pos);
  return pos === 'top'
    ? Math.min(32_768, ...all) / 2
    : Math.max(0, ...all) + 16_384;
}

/** The newest `limit` before an id, newest first. */
function page<T extends { id: string }>(all: T[], query: Json): T[] {
  const { before } = query;
  return all
    .filter((x) => before === undefined || x.id < String(before))
    .sort((a, b) => (a.id < b.id ? 1 : -1))
    .slice(0, Number(query.limit));
}

async function bodyOf(req: Request): Promise<Json> {
  const type = req.headers.get('content-type') ?? '';
  if (type.startsWith('application/json')) return (await req.json()) as Json;
  if (!type.startsWith('multipart/form-data')) return {};
  const body: Json = {};
  for (const [name, value] of await req.formData())
    body[name] = typeof value === 'string' ? value : await value.text();
  return body;
}

/** Fails if any request could have changed the title or text of a card that exists, or deleted one. */
export function assertCardsNotEdited(requests: Sent[]): void {
  for (const { method, path, query, body } of requests) {
    if (method === 'GET' || !path.startsWith('/cards/')) continue;
    const call = `${method} ${path}`;
    assert.deepEqual(query, {}, call);
    if (method === 'DELETE')
      assert.match(path, /^\/cards\/\w+\/idLabels\/\w+$/);
    if (method !== 'PUT') continue;
    assert.match(path, /^\/cards\/\w+$/);
    for (const field of Object.keys(body))
      assert.ok(
        ['idList', 'pos', 'due', 'closed'].includes(field),
        `${call} changes ${field}`,
      );
  }
}
