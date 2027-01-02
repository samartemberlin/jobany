import { type Board, GuardError } from './guard.ts';

const READS: readonly string[] = [
  'state',
  'lists',
  'listCards',
  'allCards',
  'card',
  'history',
  'attachments',
  'attachmentText',
  'labels',
] satisfies (keyof Board)[];

/** The same board for a dry run. Whatever isn't known to be a read is refused, so a new method is too. */
export function readOnly(board: Board): Board {
  const refuse = (name: string) => async () => {
    throw new GuardError(`${name} is not allowed in a dry run`);
  };
  return Object.fromEntries(
    Object.entries(board).map(([name, method]) => [
      name,
      READS.includes(name) ? method : refuse(name),
    ]),
  ) as Board;
}
