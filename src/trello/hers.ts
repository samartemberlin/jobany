// Whose move it was. Nobody is asked who moved a card, as the key may be the user's own: only markers and times count.
import { isRunColumn } from './columns.ts';
import { nameInMarker, parseMarker } from './markers.ts';

// These three come from client.ts once it is merged. Newest first; `at` is an ISO time, `from` and `to` are list ids.
export type Comment = { id: string; at: string; by: string; text: string };
export type Move = {
  id: string;
  at: string;
  by: string;
  from: string;
  to: string;
};
export type History = {
  comments: Comment[];
  moves: Move[];
  createdIn: string | null;
};

/**
 * True if the user moved the card last. Jobany moves first and then writes its marker, so a move is Jobany's only if the
 * newest marker is not older and names the columns the card came from and went to. A card without a move is Jobany's only if
 * it was made in a run column, where only Jobany makes cards; a copy of a card isn't. Everything unclear makes it the user's.
 * `lists` are all lists of the board, archived ones too.
 */
export function isHers(
  { comments, moves, createdIn }: History,
  lists: { id: string; name: string }[],
): boolean {
  const nameOf = (id: string | null) =>
    nameInMarker(lists.find((l) => l.id === id)?.name ?? '');
  const move = moves[0];
  if (!move) return !isRunColumn(nameOf(createdIn));
  const comment = comments.find((c) => parseMarker(c.text));
  if (!comment || Date.parse(comment.at) < Date.parse(move.at)) return true;
  const marker = parseMarker(comment.text)!;
  return marker.to !== nameOf(move.to) || marker.from !== nameOf(move.from);
}

/** True if Jobany closed the card before, as far as the history was read. If it is elsewhere now, the user opened it again. */
export const wasClosedByJobany = ({
  comments,
}: Pick<History, 'comments'>): boolean =>
  comments.some((c) => parseMarker(c.text)?.to === 'Closed');
