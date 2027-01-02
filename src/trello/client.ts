import { z } from 'zod';
import { createRedact } from '../record/redact.ts';
import { oneLine } from '../score/frame.ts';
import {
  Action,
  Attachment,
  BoardState,
  Card,
  type History,
  Label,
  List,
  SmallCard,
  type TrelloApi,
} from './api.ts';
import { parseMarker } from './markers.ts';
import { parseScoreComment } from './score-comment.ts';

export type { Comment, History, Move } from './api.ts';

const API = 'https://api.trello.com/1';
const TOKEN_HOSTS = ['https://trello.com', 'https://api.trello.com'];
/** Before asking again. */
export const WAITS = [2000, 4000, 8000, 16_000];
/** Between two requests. Trello allows 100 in 10 seconds for a token; this makes 80. */
const GAP = 125;
/** The most Trello gives at once. */
const PAGE = 1000;
const MAX_FILE = 2_000_000;

/**
 * `status` is null if Trello gave no whole answer. A write may have happened then, and also with a 5xx, or a 200 whose
 * answer wasn't as expected. With a 4xx it didn't.
 */
export class TrelloError extends Error {
  readonly status: number | null;
  constructor(status: number | null, call: string, reason: string) {
    super(`Trello ${call}: ${status ?? 'no answer'} ${reason}`);
    this.name = 'TrelloError';
    this.status = status;
  }
}

/** An id becomes part of an address, so it may not lead anywhere else. */
export function id(value: string): string {
  if (!/^[\w-]+$/.test(value))
    throw new TrelloError(400, 'call', 'not an id of Trello');
  return value;
}

/** Everything a request can change on a card that exists. Never its title or text. */
type CardChange =
  | { idList: string }
  | { pos: number | string }
  | { due: string }
  | { closed: true };

type Options = {
  query?: Record<string, string | number | undefined>;
  body?: unknown;
};

async function readFile(res: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  // Leaving the loop also ends the download.
  for await (const chunk of res.body ?? []) {
    size += chunk.length;
    if (size > MAX_FILE)
      throw new TrelloError(res.status, 'attachment', 'larger than 2 MB');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export type TrelloOptions = {
  key: string;
  token: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
};

/** Keys, pace and errors. Only for the client below and for board-finder.ts. */
export function trelloRequests(o: TrelloOptions) {
  const {
    fetch: fetchImpl = fetch,
    sleep = (ms) => new Promise((done) => setTimeout(done, ms)),
  } = o;
  const redact = createRedact([o.key, o.token]);
  const auth = {
    authorization: `OAuth oauth_consumer_key="${o.key}", oauth_token="${o.token}"`,
  };

  let last = -GAP;
  /**
   * A write takes its place but doesn't wait: it must follow the look at its card at once, and the reads after it wait
   * for both.
   */
  async function pace(method: string): Promise<void> {
    const now = performance.now();
    last = Math.max(now, last + GAP);
    if (method === 'GET' && last > now) await sleep(last - now);
  }

  /** Only reads are repeated. What a write was based on may have changed after a wait, so the guard looks again. */
  async function send<T>(
    method: string,
    url: URL,
    init: RequestInit,
    read: (res: Response) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      await pace(method);
      let status: number | null = null;
      let reason: string;
      try {
        const res = await fetchImpl(url, {
          redirect: 'error',
          ...init,
          method,
          signal: AbortSignal.timeout(30_000),
        });
        const redirected =
          init.redirect === 'manual' && res.status >= 300 && res.status < 400;
        if (res.ok || redirected) return await read(res);
        status = res.status;
        reason = await res.text();
      } catch (e) {
        if (e instanceof TrelloError) throw e;
        reason = e instanceof Error ? e.message : String(e);
      }
      const again =
        method === 'GET' &&
        (status === null || status === 429 || status >= 500);
      const wait = WAITS[attempt];
      // The error of fetch isn't passed on as the cause: it can quote a header, and so the token.
      if (!again || wait === undefined)
        throw new TrelloError(
          status,
          `${method} ${redact(url.pathname)}`,
          oneLine(redact(reason), 200),
        );
      await sleep(wait);
    }
  }

  function ask(method: string, path: string, { query, body }: Options = {}) {
    const url = new URL(API + path);
    for (const [name, value] of Object.entries(query ?? {}))
      if (value !== undefined) url.searchParams.set(name, String(value));
    const init: RequestInit = { headers: auth };
    if (body instanceof FormData) init.body = body;
    else if (body !== undefined) {
      init.headers = { ...auth, 'content-type': 'application/json' };
      init.body = JSON.stringify(body);
    }
    return send(method, url, init, (res) => res.text());
  }

  async function askJson<T>(
    method: string,
    path: string,
    schema: z.ZodType<T>,
    options?: Options,
  ): Promise<T> {
    const text = await ask(method, path, options);
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new TrelloError(200, `${method} ${path}`, 'answer is not JSON');
    }
    const parsed = schema.safeParse(json);
    if (parsed.success) return parsed.data;
    const where = parsed.error.issues[0]?.path.join('.');
    throw new TrelloError(
      200,
      `${method} ${path}`,
      `unexpected answer at "${where}"`,
    );
  }

  return { sleep, auth, send, ask, askJson };
}

export function createTrelloClient(o: TrelloOptions): TrelloApi {
  const { sleep, auth, send, ask, askJson } = trelloRequests(o);

  /** From the newest to the oldest. */
  async function* pages<T extends { id: string }>(
    path: string,
    schema: z.ZodType<T>,
    query: Options['query'],
  ): AsyncGenerator<T[]> {
    let before: string | undefined;
    for (;;) {
      const page = await askJson('GET', path, z.array(schema), {
        query: { ...query, limit: PAGE, before },
      });
      yield page;
      if (page.length < PAGE) return;
      const oldest = page.reduce((a, b) => (a.id < b.id ? a : b)).id;
      if (before !== undefined && oldest >= before)
        throw new TrelloError(200, `GET ${path}`, 'the same page came again');
      before = oldest;
    }
  }

  const fields = (schema: z.ZodObject): string =>
    Object.keys(schema.shape).join(',');
  const change = async (cardId: string, to: CardChange): Promise<void> => {
    await ask('PUT', `/cards/${id(cardId)}`, { body: to });
  };

  return {
    sleep,
    board: async (boardId) =>
      askJson('GET', `/boards/${id(boardId)}`, BoardState, {
        query: { fields: 'closed,prefs' },
      }),
    list: async (listId) =>
      askJson('GET', `/lists/${id(listId)}`, List, {
        query: { fields: fields(List) },
      }),
    lists: async (boardId) =>
      askJson('GET', `/boards/${id(boardId)}/lists`, z.array(List), {
        query: { filter: 'all', fields: fields(List) },
      }),
    async allCards(boardId, keep) {
      const kept = [];
      const path = `/boards/${id(boardId)}/cards/all`;
      const query = { fields: fields(SmallCard) };
      for await (const page of pages(path, SmallCard, query))
        for (const card of page) kept.push(keep(card));
      return kept;
    },
    async listCards(listId) {
      const cards: Card[] = [];
      const path = `/lists/${id(listId)}/cards`;
      const query = { filter: 'open', fields: fields(Card) };
      for await (const page of pages(path, Card, query)) cards.push(...page);
      return cards;
    },
    card: async (cardId) =>
      askJson('GET', `/cards/${id(cardId)}`, Card, {
        query: { fields: fields(Card) },
      }),

    async history(cardId) {
      const found: History = { comments: [], moves: [], createdIn: null };
      const path = `/cards/${id(cardId)}/actions`;
      const query = { filter: 'commentCard,updateCard:idList,createCard' };
      for await (const page of pages(path, Action, query)) {
        for (const a of page) {
          const base = { id: a.id, at: a.date, by: a.idMemberCreator };
          if (a.type === 'commentCard')
            found.comments.push({ ...base, text: a.data.text });
          else if (a.type === 'createCard') found.createdIn = a.data.list.id;
          else
            found.moves.push({
              ...base,
              from: a.data.listBefore.id,
              to: a.data.listAfter.id,
            });
        }
        // A marker comes after its move, so the move may be on the next page.
        if (
          found.moves.length > 0 &&
          found.comments.some((c) => parseMarker(c.text)) &&
          found.comments.some((c) => parseScoreComment(c.text))
        )
          break;
      }
      return found;
    },

    attachments: async (cardId) =>
      askJson('GET', `/cards/${id(cardId)}/attachments`, z.array(Attachment), {
        query: { fields: fields(Attachment) },
      }),
    async attachmentText(cardId, attachmentId) {
      const path = `/cards/${id(cardId)}/attachments/${id(attachmentId)}`;
      const refuse = (why: string) => new TrelloError(200, `GET ${path}`, why);
      const file = await askJson('GET', path, Attachment, {
        query: { fields: fields(Attachment) },
      });
      const url = URL.parse(file.url);
      if (!file.isUpload || !url || !TOKEN_HOSTS.includes(url.origin))
        throw refuse('not a file kept by Trello');
      const first = await send(
        'GET',
        url,
        { headers: auth, redirect: 'manual' },
        async (res) =>
          res.ok
            ? { text: await readFile(res) }
            : { location: res.headers.get('location') ?? '' },
      );
      if (first.text !== undefined) return first.text;
      // Once, and without the token.
      const next = URL.parse(first.location, url);
      if (next?.protocol !== 'https:') throw refuse('bad redirect');
      return send('GET', next, {}, readFile);
    },

    // Field by field: another one, such as idCardSource, would copy a card.
    createCard: ({ idList, name, desc, pos, idLabels }) =>
      askJson('POST', '/cards', Card, {
        body: { idList, name, desc, pos, idLabels },
      }),
    async comment(cardId, text) {
      await ask('POST', `/cards/${id(cardId)}/actions/comments`, {
        body: { text },
      });
    },
    async addLabel(cardId, labelId) {
      await ask('POST', `/cards/${id(cardId)}/idLabels`, {
        body: { value: labelId },
      });
    },
    async removeLabel(cardId, labelId) {
      await ask('DELETE', `/cards/${id(cardId)}/idLabels/${id(labelId)}`);
    },
    moveCard: (cardId, listId) => change(cardId, { idList: listId }),
    setPosition: (cardId, pos) => change(cardId, { pos }),
    setDue: (cardId, due) => change(cardId, { due }),
    archiveCard: (cardId) => change(cardId, { closed: true }),
    async attachText(cardId, name, text) {
      const type = 'text/markdown';
      const body = new FormData();
      body.set('name', name);
      body.set('mimeType', type);
      body.set('file', new Blob([text], { type }), name);
      await ask('POST', `/cards/${id(cardId)}/attachments`, { body });
    },
    async attachUrl(cardId, name, url) {
      await ask('POST', `/cards/${id(cardId)}/attachments`, {
        body: { name, url },
      });
    },

    async labels(boardId) {
      const path = `/boards/${id(boardId)}/labels`;
      const labels = await askJson('GET', path, z.array(Label), {
        query: { fields: fields(Label), limit: PAGE },
      });
      // There is no next page to ask for.
      if (labels.length >= PAGE)
        throw new TrelloError(200, `GET ${path}`, 'too many labels to read');
      return labels;
    },
    createList: (boardId, name, pos) =>
      askJson('POST', '/lists', List, {
        body: { idBoard: boardId, name, pos },
      }),
    createLabel: (boardId, name, color) =>
      askJson('POST', '/labels', Label, {
        body: { idBoard: boardId, name, color },
      }),
  };
}
