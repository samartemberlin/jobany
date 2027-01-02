/**
 * CLI: makes or finds the board and the Drive folders, and prints their ids. Writes no config.
 * Usage: node src/run/setup.ts <config folder>
 */
import { appendFileSync } from 'node:fs';
import { ConfigError, loadSettings } from '../config/load.ts';
import { type Drive, googleDrive } from '../drive/drive.ts';
import { createLog, defuse } from '../record/log.ts';
import { createRedact } from '../record/redact.ts';
import { oneLine } from '../score/frame.ts';
import type { List, Position } from '../trello/api.ts';
import {
  BOARD_NAME,
  type BoardFinder,
  boardFinder,
} from '../trello/board-finder.ts';
import { createTrelloClient, TrelloError } from '../trello/client.ts';
import { COLUMNS } from '../trello/columns.ts';
import { type Board, guardBoard } from '../trello/guard.ts';
import { scoreLabel } from '../trello/labels.ts';
import { checkBoard } from '../trello/private.ts';
import { describe } from './connections/config.ts';
import { keyProblem, noAnswer, refused } from './connections/fix.ts';

/** An id is empty if that part failed; `problems` then says why, in whole lines. */
export type SetupResult = {
  boardId: string;
  driveRootId: string;
  made: string[];
  found: string[];
  problems: string[];
};

/** Something only the user can put right. */
class Stop extends Error {}

async function findOrMakeBoard(
  finder: BoardFinder,
  workspaceId: string,
): Promise<{ id: string; isNew: boolean }> {
  const workspaces = await finder.workspaces();
  if (!workspaces.some((w) => w.id === workspaceId)) {
    const why = workspaceId
      ? "workspace_id in config/settings.yml is not the id of one of this account's workspaces."
      : 'workspace_id in config/settings.yml is empty.';
    const what =
      workspaces.length > 0
        ? 'Put the line of the workspace for the job search there:'
        : 'This account has no workspace. Make one in Trello, for the job search only, and run setup again to see its id.';
    throw new Stop(
      [
        `Trello: ${why} ${what}`,
        ...workspaces.map(
          (w) =>
            `workspace_id: ${JSON.stringify(w.id)}  # ${oneLine(w.displayName, 100)}`,
        ),
      ].join('\n'),
    );
  }
  const [id, ...others] = await finder.find(workspaceId);
  if (others.length > 0)
    throw new Stop(
      `Trello: the workspace has ${others.length + 1} open boards named "${BOARD_NAME}". Rename or close all but one, or put the id of the right one into board_id in config/settings.yml.`,
    );
  return id
    ? { id, isNew: false }
    : { id: await finder.make(workspaceId), isNew: true };
}

/**
 * Right after the column before it, but Closed right before Irrelevant: the run columns stand between Rejected and
 * Closed.
 */
function placeOf(name: (typeof COLUMNS)[number], open: List[]): Position {
  const sorted = open.toSorted((a, b) => a.pos - b.pos);
  const at = (n: string | undefined) => sorted.findIndex((l) => l.name === n);
  const before = COLUMNS[COLUMNS.indexOf(name) - 1];
  const right = name === 'Closed' ? at('Irrelevant') : at(before) + 1;
  const next = sorted[right];
  if (!next) return 'bottom';
  const previous = sorted[right - 1];
  return previous ? (previous.pos + next.pos) / 2 : 'top';
}

async function addMissing(
  board: Board,
  { made, found }: SetupResult,
): Promise<void> {
  // An archived column is out of sight, so it counts as missing. It stays archived.
  const open = (await board.lists()).filter((l) => !l.closed);
  for (const name of COLUMNS) {
    const isThere = open.some((l) => l.name === name);
    if (!isThere) open.push(await board.createList(name, placeOf(name, open)));
    (isThere ? found : made).push(`column ${name}`);
  }
  const labels = new Set((await board.labels()).map((l) => l.name));
  for (let score = 0; score <= 10; score++) {
    const { name, color } = scoreLabel(score);
    const isThere = labels.has(name);
    if (!isThere) await board.createLabel(name, color);
    (isThere ? found : made).push(`label ${name}`);
  }
}

function trelloProblem({ status, message }: TrelloError): string {
  if (status === 401) return `Trello: ${refused('Trello')}`;
  const isDown = status === null || status === 429 || status >= 500;
  return isDown ? `Trello: ${noAnswer(status)}` : message;
}

/** The board first. If it fails, Drive waits for the next run. */
export async function setup(deps: {
  workspaceId: string;
  boardId: string;
  finder: BoardFinder;
  openBoard: (id: string) => Board;
  drive: Pick<Drive, 'ensureTree'>;
}): Promise<SetupResult> {
  const result: SetupResult = {
    boardId: '',
    driveRootId: '',
    made: [],
    found: [],
    problems: [],
  };
  try {
    await deps.finder.checkSignIn();
    const { id, isNew } = deps.boardId
      ? { id: deps.boardId, isNew: false }
      : await findOrMakeBoard(deps.finder, deps.workspaceId);
    if (isNew) result.made.push('board');
    const board = deps.openBoard(id);
    const problem = await checkBoard(board);
    if (problem) throw new Stop(`Trello: ${problem}`);
    if (!isNew) result.found.push('board');
    result.boardId = id;
    await addMissing(board, result);
  } catch (e) {
    if (e instanceof TrelloError) result.problems.push(trelloProblem(e));
    else if (e instanceof Stop) result.problems.push(...e.message.split('\n'));
    else throw e;
    result.problems.push(
      'Google Drive: not looked at yet, the board comes first.',
    );
    return result;
  }
  const tree = await deps.drive.ensureTree();
  if ('error' in tree) result.problems.push(`Google Drive: ${tree.error}`);
  else result.driveRootId = tree.rootId;
  return result;
}

function describeResult(r: SetupResult): string[] {
  const lines = [
    `Made: ${r.made.join(', ') || 'nothing'}`,
    `Found: ${r.found.join(', ') || 'nothing'}`,
  ];
  if (r.made.includes('board'))
    lines.push(
      "If you can't see the board in Trello, the Trello key belongs to another account. Invite yourself to the board from that account.",
    );
  if (r.driveRootId) lines.push('Google Drive: all folders are there');
  if (r.problems.length > 0)
    lines.push(
      '',
      'NOT FINISHED',
      ...r.problems,
      'Then run setup again. It finds what is there and makes only the rest.',
    );
  const ids = Object.entries({
    board_id: r.boardId,
    drive_root_id: r.driveRootId,
  }).filter(([, id]) => id);
  if (ids.length > 0)
    lines.push(
      '',
      'Put into config/settings.yml, in place of the lines with these names:',
      ...ids.map(([name, id]) => `${name}: ${JSON.stringify(id)}`),
    );
  return lines;
}

/** Returns what to print, and the exit code. */
export async function run(
  configDir: string,
  env: Record<string, string | undefined>,
  o: {
    fetch: typeof fetch;
    print: (line: string) => void;
    sleep?: (ms: number) => Promise<void>;
  },
): Promise<{ text: string; code: 0 | 1 }> {
  const end = (lines: string[], code: 0 | 1) => ({
    // Names and errors of Trello are in here.
    text: `${lines.map(defuse).join('\n')}\n`,
    code,
  });
  const keys = (...names: string[]) =>
    Object.fromEntries(names.map((name) => [name, env[name] ?? '']));

  let settings: ReturnType<typeof loadSettings>;
  try {
    settings = loadSettings(configDir);
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    return end(describe(e), 1);
  }
  const trello = keys('TRELLO_KEY', 'TRELLO_TOKEN');
  const badKeys = keyProblem('Trello', trello);
  if (badKeys) return end([`Trello: ${badKeys}`], 1);
  const google = keys(
    'GOOGLE_CLIENT_ID',
    'GOOGLE_CLIENT_SECRET',
    'GOOGLE_REFRESH_TOKEN',
  );
  const googleProblem = keyProblem('Google', google);

  const access = {
    key: trello.TRELLO_KEY!,
    token: trello.TRELLO_TOKEN!,
    fetch: o.fetch,
    sleep: o.sleep,
  };
  const client = createTrelloClient(access);
  const result = await setup({
    workspaceId: settings.workspace_id.trim(),
    boardId: settings.board_id.trim(),
    finder: boardFinder(access),
    openBoard: (id) => guardBoard(client, id),
    drive: googleProblem
      ? { ensureTree: async () => ({ error: googleProblem }) }
      : googleDrive({
          clientId: google.GOOGLE_CLIENT_ID!,
          clientSecret: google.GOOGLE_CLIENT_SECRET!,
          refreshToken: google.GOOGLE_REFRESH_TOKEN!,
          rootId: settings.drive_root_id.trim(),
          fetch: o.fetch,
          sleep: o.sleep,
          log: createLog({
            write: o.print,
            redact: createRedact(Object.values(google)),
            now: () => new Date(),
          }),
        }),
  });
  return end(describeResult(result), result.problems.length > 0 ? 1 : 0);
}

if (import.meta.main) {
  const configDir = process.argv[2];
  if (!configDir) throw new Error('Name the config folder.');
  const { text, code } = await run(configDir, process.env, {
    fetch,
    print: (line) => process.stdout.write(`${line}\n`),
  });
  process.stdout.write(text);
  const page = process.env.GITHUB_STEP_SUMMARY;
  if (page) appendFileSync(page, `\`\`\`text\n${text}\`\`\`\n`);
  process.exitCode = code;
}
