import type { BoardState } from './api.ts';
import { TrelloError } from './client.ts';
import { type Board, GuardError } from './guard.ts';

export const BOARD_UNREADABLE =
  "this account can't read the board. Correct board_id in config/settings.yml, or sign in with the board's account. Run: connect trello";

export function boardProblem(
  board: Pick<BoardState, 'closed' | 'prefs'>,
): string | null {
  if (board.closed) return 'the board is closed. Reopen it in Trello.';
  if (board.prefs.permissionLevel !== 'private')
    return "the board isn't private. Set its visibility to Private in Trello.";
  return null;
}

/** What to do before the board can be used, or null. Throws if Trello doesn't answer. */
export async function checkBoard(board: Board): Promise<string | null> {
  try {
    return boardProblem(await board.state());
  } catch (e) {
    if (e instanceof GuardError) return e.message;
    if (
      e instanceof TrelloError &&
      [400, 401, 403, 404].includes(e.status ?? 0)
    )
      return BOARD_UNREADABLE;
    throw e;
  }
}
