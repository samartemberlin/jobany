import { z } from 'zod';
import { type Ask, isRefusal } from './ask.ts';
import { noAnswer, refused } from './fix.ts';

const API = 'https://api.trello.com/1';
const BOARD_UNREADABLE =
  "this account can't read the board. Correct board_id in config/settings.yml, or sign in with the board's account. Run: connect trello";
const Me = z.object({ id: z.string() });
const Board = z.object({
  closed: z.boolean(),
  prefs: z.object({ permissionLevel: z.string() }),
});

/** Returns what to do, or null if all is well. An empty `boardId` skips the board. */
export async function checkTrello(
  ask: Ask,
  secrets: Record<string, string>,
  boardId: string,
): Promise<string | null> {
  const init = {
    headers: {
      Authorization: `OAuth oauth_consumer_key="${secrets.TRELLO_KEY}", oauth_token="${secrets.TRELLO_TOKEN}"`,
    },
  };

  const me = await ask(`${API}/members/me?fields=id`, init);
  if (isRefusal(me)) return refused('Trello');
  if (me.status !== 200 || !Me.safeParse(me.body).success)
    return noAnswer(me.status);
  if (!boardId) return null;
  // encodeURIComponent would throw on half a character.
  if (!boardId.isWellFormed()) return BOARD_UNREADABLE;

  const answer = await ask(
    `${API}/boards/${encodeURIComponent(boardId)}?fields=closed,prefs`,
    init,
  );
  // The sign-in works, so these are about the board: a wrong id, or the board of another account.
  if (isRefusal(answer) || answer.status === 400 || answer.status === 404)
    return BOARD_UNREADABLE;
  const board = Board.safeParse(answer.body);
  if (answer.status !== 200 || !board.success) return noAnswer(answer.status);
  if (board.data.closed) return 'the board is closed. Reopen it in Trello.';
  if (board.data.prefs.permissionLevel !== 'private')
    return "the board isn't private. Set its visibility to Private in Trello.";
  return null;
}
