// Finds or makes Jobany's board, before its id is known and the guard can take over. Only for src/run/setup.ts. Nothing
// here changes a board that exists.
import { z } from 'zod';
import { id, type TrelloOptions, trelloRequests } from './client.ts';

export const BOARD_NAME = 'Jobany';

const Workspace = z.object({ id: z.string(), displayName: z.string() });
const NamedBoard = z.object({
  id: z.string(),
  name: z.string(),
  closed: z.boolean(),
});
const HasId = z.object({ id: z.string() });

export type BoardFinder = ReturnType<typeof boardFinder>;

export function boardFinder(o: TrelloOptions) {
  const { askJson } = trelloRequests(o);
  return {
    /** Fails with 401 if Trello refuses the keys. Asked about a board, it answers the same if only the board is refused. */
    async checkSignIn(): Promise<void> {
      await askJson('GET', '/members/me', HasId, { query: { fields: 'id' } });
    },

    /** All workspaces of the account. */
    workspaces: () =>
      askJson('GET', '/members/me/organizations', z.array(Workspace), {
        query: { fields: 'displayName' },
      }),

    /** The ids of the open boards named Jobany. The other boards stay in here. */
    async find(workspaceId: string): Promise<string[]> {
      const path = `/organizations/${id(workspaceId)}/boards`;
      const boards = await askJson('GET', path, z.array(NamedBoard), {
        query: { filter: 'open', fields: 'name,closed' },
      });
      return boards
        .filter((b) => b.name === BOARD_NAME && !b.closed)
        .map((b) => b.id);
    },

    /** An empty board, private from the start. Returns its id. */
    async make(workspaceId: string): Promise<string> {
      const board = await askJson('POST', '/boards', HasId, {
        query: {
          name: BOARD_NAME,
          idOrganization: workspaceId,
          prefs_permissionLevel: 'private',
          defaultLists: 'false',
          defaultLabels: 'false',
        },
      });
      return board.id;
    },
  };
}
