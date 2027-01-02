// The token may open other boards of the same person. Everything goes through here, so nothing but the one board is touched.
import type { Board, Card, List, TrelloApi } from './api.ts';
import { TrelloError, WAITS } from './client.ts';

export type { Board } from './api.ts';

/** A call that must never happen: a mistake in Jobany, not a problem of Trello. It ends the run. */
export class GuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GuardError';
  }
}

export function guardBoard(api: TrelloApi, boardId: string): Board {
  // Looked up each time, never remembered: the user can move a card to another board at any moment. That is no mistake
  // of Jobany, so only this card fails.
  async function card(cardId: string): Promise<Card> {
    const found = await api.card(cardId);
    if (found.idBoard !== boardId)
      throw new TrelloError(400, `card ${cardId}`, 'is on another board');
    return found;
  }
  async function list(listId: string): Promise<List> {
    const found = await api.list(listId);
    if (found.idBoard !== boardId)
      throw new GuardError(`column ${listId} is on another board`);
    return found;
  }
  /** The user may archive a column during a run. A card put there would be out of sight. */
  async function openList(listId: string): Promise<void> {
    if ((await list(listId)).closed)
      throw new TrelloError(400, `column ${listId}`, 'is archived');
  }
  async function isIn(cardId: string, listId: string): Promise<boolean> {
    const { idBoard, idList, closed } = await api.card(cardId);
    return idBoard === boardId && idList === listId && !closed;
  }

  /**
   * Looks, then writes at once. On 429 nothing was done, so after a wait it does both again: the user may have moved the
   * card in the meantime. Any other failure ends it, as the write may have happened. Null if `look` says no.
   */
  async function write<T>(
    look: () => Promise<unknown>,
    act: () => Promise<T>,
  ): Promise<T | null> {
    for (let attempt = 0; ; attempt++) {
      if ((await look()) === false) return null;
      try {
        return await act();
      } catch (e) {
        const wait = WAITS[attempt];
        if (!(e instanceof TrelloError && e.status === 429) || !wait) throw e;
        await api.sleep(wait);
      }
    }
  }
  const done = async (written: Promise<unknown>): Promise<boolean> =>
    (await written) !== null;
  const nothing = async () => {};

  return {
    async state() {
      const found = await api.board(boardId);
      // Trello also takes the short id from a board's address, but no card names its board that way.
      if (found.id !== boardId)
        throw new GuardError(
          `board_id in config/settings.yml is not the full id of the board. Put this there: board_id: ${JSON.stringify(found.id)}`,
        );
      return found;
    },
    lists: () => api.lists(boardId),
    allCards: (keep) => api.allCards(boardId, keep),
    labels: () => api.labels(boardId),
    createList: async (name, pos) =>
      (await write(nothing, () => api.createList(boardId, name, pos)))!,
    createLabel: async (name, color) =>
      (await write(nothing, () => api.createLabel(boardId, name, color)))!,

    card,
    async listCards(listId) {
      await list(listId);
      return api.listCards(listId);
    },
    async history(cardId) {
      await card(cardId);
      return api.history(cardId);
    },
    async attachments(cardId) {
      await card(cardId);
      return api.attachments(cardId);
    },
    async attachmentText(cardId, attachmentId) {
      await card(cardId);
      return api.attachmentText(cardId, attachmentId);
    },

    createCard: async (newCard) =>
      (await write(
        () => openList(newCard.idList),
        () => api.createCard(newCard),
      ))!,
    async comment(cardId, text) {
      await write(
        () => card(cardId),
        () => api.comment(cardId, text),
      );
    },
    async addLabel(cardId, labelId) {
      await write(
        () => card(cardId),
        () => api.addLabel(cardId, labelId),
      );
    },
    async removeLabel(cardId, labelId) {
      await write(
        () => card(cardId),
        () => api.removeLabel(cardId, labelId),
      );
    },
    async attachText(cardId, name, text) {
      await write(
        () => card(cardId),
        () => api.attachText(cardId, name, text),
      );
    },
    async attachUrl(cardId, name, url) {
      await write(
        () => card(cardId),
        () => api.attachUrl(cardId, name, url),
      );
    },

    moveCard: (cardId, from, to) =>
      done(
        write(
          async () => {
            await openList(to);
            // The card last, so that nothing comes between it and the move.
            return isIn(cardId, from);
          },
          () => api.moveCard(cardId, to),
        ),
      ),
    setPosition: (cardId, from, pos) =>
      done(
        write(
          () => isIn(cardId, from),
          () => api.setPosition(cardId, pos),
        ),
      ),
    archiveCard: (cardId, from) =>
      done(
        write(
          () => isIn(cardId, from),
          () => api.archiveCard(cardId),
        ),
      ),
    setDue: (cardId, due) =>
      done(
        write(
          async () => {
            const { idBoard, due, closed } = await api.card(cardId);
            return idBoard === boardId && due === null && !closed;
          },
          () => api.setDue(cardId, due),
        ),
      ),
  };
}
