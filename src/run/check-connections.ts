/**
 * CLI: tests Trello, Claude and Google without changing anything.
 * Usage: node src/run/check-connections.ts <config folder>
 */
import { appendFileSync } from 'node:fs';
import { type Ask, askWith } from './connections/ask.ts';
import { checkClaude } from './connections/claude.ts';
import { readConfig } from './connections/config.ts';
import { missing, refused, type Service } from './connections/fix.ts';
import { checkGoogle } from './connections/google.ts';
import { checkTrello } from './connections/trello.ts';

type Env = Record<string, string | undefined>;
type Connection = {
  name: Service;
  secrets: string[];
  check: (
    ask: Ask,
    secrets: Record<string, string>,
    boardId: string,
  ) => Promise<string | null>;
};

export const CONNECTIONS: Connection[] = [
  {
    name: 'Trello',
    secrets: ['TRELLO_KEY', 'TRELLO_TOKEN'],
    check: checkTrello,
  },
  {
    name: 'Claude',
    secrets: ['CLAUDE_CODE_OAUTH_TOKEN'],
    check: checkClaude,
  },
  {
    name: 'Google',
    secrets: [
      'GOOGLE_CLIENT_ID',
      'GOOGLE_CLIENT_SECRET',
      'GOOGLE_REFRESH_TOKEN',
    ],
    check: checkGoogle,
  },
];

export type Result = { name: Service; ok: boolean; fix: string | null };

export function checkConnections(deps: {
  env: Env;
  boardId: string;
  fetch: typeof fetch;
}): Promise<Result[]> {
  const ask = askWith(deps.fetch);
  return Promise.all(
    CONNECTIONS.map(async ({ name, secrets, check }) => {
      const values = Object.fromEntries(
        secrets.map((s) => [s, deps.env[s] ?? '']),
      );
      const empty = secrets.filter((s) => values[s] === '');
      // A key with a space or line break was saved wrongly. fetch would throw on it, which looks like no answer.
      const damaged = secrets.some((s) => !/^[\x21-\x7e]*$/.test(values[s]));
      const fix =
        empty.length > 0
          ? missing(name, empty)
          : damaged
            ? refused(name)
            : await check(ask, values, deps.boardId);
      return { name, ok: fix === null, fix };
    }),
  );
}

/** Returns what to print, and the exit code. */
export async function run(
  configDir: string,
  env: Env,
  fetchImpl: typeof fetch,
): Promise<{ text: string; code: 0 | 1 }> {
  const config = readConfig(configDir);
  const results = await checkConnections({
    env,
    boardId: config.boardId,
    fetch: fetchImpl,
  });
  const lines = [
    ...results.map((r) => `${r.name}: ${r.fix ?? 'OK'}`),
    ...config.lines.map((line) => `Config: ${line}`),
  ];
  return {
    text: `${lines.join('\n')}\n`,
    code: config.ok && results.every((r) => r.ok) ? 0 : 1,
  };
}

if (import.meta.main) {
  const configDir = process.argv[2];
  if (!configDir) throw new Error('Name the config folder.');
  const { text, code } = await run(configDir, process.env, fetch);
  process.stdout.write(text);
  const page = process.env.GITHUB_STEP_SUMMARY;
  if (page) appendFileSync(page, `\`\`\`text\n${text}\`\`\`\n`);
  process.exitCode = code;
}
