// What Trello answers, and the calls Jobany makes. No call changes the title or text of a card, and none deletes one.
import { z } from 'zod';

export const BoardState = z.object({
  id: z.string(),
  closed: z.boolean(),
  prefs: z.object({ permissionLevel: z.string() }),
});
export type BoardState = z.infer<typeof BoardState>;

export const List = z.object({
  id: z.string(),
  idBoard: z.string(),
  name: z.string(),
  closed: z.boolean(),
  pos: z.number(),
});
export type List = z.infer<typeof List>;

export const Label = z.object({
  id: z.string(),
  name: z.string(),
  color: z.string().nullable(),
});
export type Label = z.infer<typeof Label>;

export const Card = z.object({
  id: z.string(),
  idBoard: z.string(),
  idList: z.string(),
  name: z.string(),
  desc: z.string(),
  idLabels: z.array(z.string()),
  closed: z.boolean(),
  pos: z.number(),
  due: z.string().nullable(),
  shortUrl: z.string(),
});
export type Card = z.infer<typeof Card>;

export const SmallCard = Card.pick({
  id: true,
  idList: true,
  desc: true,
  closed: true,
});
export type SmallCard = z.infer<typeof SmallCard>;

/** `isUpload`: a file kept by Trello, not a link. */
export const Attachment = z.object({
  id: z.string(),
  name: z.string(),
  url: z.string(),
  isUpload: z.boolean(),
});
export type Attachment = z.infer<typeof Attachment>;

const ListRef = z.object({ id: z.string() });
const action = {
  id: z.string(),
  date: z.string(),
  idMemberCreator: z.string(),
};
export const Action = z.discriminatedUnion('type', [
  z.object({
    ...action,
    type: z.literal('commentCard'),
    data: z.object({ text: z.string() }),
  }),
  z.object({
    ...action,
    type: z.literal('updateCard'),
    data: z.object({ listBefore: ListRef, listAfter: ListRef }),
  }),
  z.object({
    ...action,
    type: z.literal('createCard'),
    data: z.object({ list: ListRef }),
  }),
]);

/** `at` is an ISO time, `by` a member id. */
export type Comment = { id: string; at: string; by: string; text: string };
/** `from` and `to` are list ids. */
export type Move = {
  id: string;
  at: string;
  by: string;
  from: string;
  to: string;
};
/** Newest first. `createdIn` is null if Trello doesn't say, or if older pages weren't needed. */
export type History = {
  comments: Comment[];
  moves: Move[];
  createdIn: string | null;
};

export type Position = 'top' | 'bottom' | number;
export type NewCard = {
  idList: string;
  name: string;
  desc: string;
  pos: Position;
  idLabels: string[];
};

type Reads = {
  /** The cards of a column that aren't archived; the column itself may be. */
  listCards(listId: string): Promise<Card[]>;
  card(cardId: string): Promise<Card>;
  /** Reads until the newest marker, the newest score comment and a move are found, or to the end. */
  history(cardId: string): Promise<History>;
  attachments(cardId: string): Promise<Attachment[]>;
  /** Only for a file kept by Trello, up to 2 MB; anything else is a TrelloError. */
  attachmentText(cardId: string, attachmentId: string): Promise<string>;
};

type Adds = {
  createCard(card: NewCard): Promise<Card>;
  comment(cardId: string, text: string): Promise<void>;
  addLabel(cardId: string, labelId: string): Promise<void>;
  removeLabel(cardId: string, labelId: string): Promise<void>;
  attachText(cardId: string, name: string, text: string): Promise<void>;
  attachUrl(cardId: string, name: string, url: string): Promise<void>;
};

/** Any board the token can open. Only `guardBoard` may use it: a write here looks at nothing and is never repeated. */
export type TrelloApi = Reads &
  Adds & {
    sleep(ms: number): Promise<void>;
    moveCard(cardId: string, listId: string): Promise<void>;
    setPosition(cardId: string, pos: Position): Promise<void>;
    setDue(cardId: string, due: string): Promise<void>;
    archiveCard(cardId: string): Promise<void>;
    board(boardId: string): Promise<BoardState>;
    list(listId: string): Promise<List>;
    lists(boardId: string): Promise<List[]>;
    allCards<T>(boardId: string, keep: (card: SmallCard) => T): Promise<T[]>;
    labels(boardId: string): Promise<Label[]>;
    createList(boardId: string, name: string, pos: Position): Promise<List>;
    createLabel(boardId: string, name: string, color: string): Promise<Label>;
  };

/**
 * The one configured board. What the user may change at the same moment is looked at right before: false means that the
 * card is archived or no longer in column `from`, so nothing was done. At most 5 calls at a time, or Trello answers 429.
 */
export type Board = Reads &
  Adds & {
    moveCard(cardId: string, from: string, to: string): Promise<boolean>;
    setPosition(cardId: string, from: string, pos: Position): Promise<boolean>;
    archiveCard(cardId: string, from: string): Promise<boolean>;
    /** `due` is an ISO time. False if the card has a due date. */
    setDue(cardId: string, due: string): Promise<boolean>;
    state(): Promise<BoardState>;
    /** Archived columns too. */
    lists(): Promise<List[]>;
    /** Every card, archived ones too. Only what `keep` returns stays in memory. */
    allCards<T>(keep: (card: SmallCard) => T): Promise<T[]>;
    labels(): Promise<Label[]>;
    createList(name: string, pos: Position): Promise<List>;
    createLabel(name: string, color: string): Promise<Label>;
  };
