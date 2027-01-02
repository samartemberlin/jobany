import { parseKey } from './card-text.ts';
import type { Board } from './guard.ts';

export type IndexedCard = {
  id: string;
  /** Null for a run card, or a card the user made. */
  key: string | null;
  idList: string;
  closed: boolean;
};

/** Every card, archived ones too. The texts aren't kept: there can be thousands. */
export function loadJobIndex(board: Board): Promise<IndexedCard[]> {
  return board.allCards(({ id, desc, idList, closed }) => ({
    id,
    key: parseKey(desc),
    idList,
    closed,
  }));
}
