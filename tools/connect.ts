import { spawnSync } from 'node:child_process';
import { constants } from 'node:os';
import { parseArgs } from 'node:util';
import { signInClaude } from './connect/claude.ts';
import { signInGoogle } from './connect/google.ts';
import { ghRepo, setSecret, setVariable } from './connect/secrets.ts';
import { signInTrello } from './connect/trello.ts';

export type ConnectDeps = {
  repo: string;
  env: Record<string, string | undefined>;
  open: (url: string) => void;
  ghBin?: string;
  claudeBin?: string;
  trelloValidateEndpoint?: string;
  googleTokenEndpoint?: string;
  googleValidateEndpoint?: string;
  claudeValidateEndpoint?: string;
  port?: number;
  timeoutMs?: number;
  now?: () => Date;
  readToken?: (signal: AbortSignal) => Promise<string>;
  /** Prints one line. */
  say?: (line: string) => void;
};

type ServiceResult = { name: string; ok: boolean; message: string };

const VALID_SERVICES = ['trello', 'claude', 'google'] as const;
type Service = (typeof VALID_SERVICES)[number];

const USAGE =
  'Usage: node tools/connect.ts [trello|claude|google] --repo <owner/name>\n';

/** Adds to `results` as it goes, so a caller can report after an interruption. */
export async function runConnect(
  services: Service[],
  deps: ConnectDeps,
  results: ServiceResult[] = [],
): Promise<ServiceResult[]> {
  for (const svc of services) {
    const stored: string[] = [];
    const storeSecret = (n: string, v: string) => {
      setSecret(deps.repo, n, v, deps.ghBin);
      stored.push(n);
    };
    const storeVar = (n: string, v: string) => {
      setVariable(deps.repo, n, v, deps.ghBin);
      stored.push(n);
    };
    const name = svc.charAt(0).toUpperCase() + svc.slice(1);
    const done = (message: string) => results.push({ name, ok: true, message });
    // The name comes from outside: control characters could fake other output.
    const sayAccount = (account: string) =>
      (deps.say ?? console.log)(
        `Signed in to ${name} as ${account.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '')}.`,
      );
    const needEnv = (variable: string, source: string): string => {
      const value = deps.env[variable];
      if (!value) throw new Error(`${variable} is not set. ${source}`);
      return value;
    };

    try {
      if (svc === 'trello') {
        const key = needEnv(
          'TRELLO_KEY',
          'The key comes from https://trello.com/power-ups/admin (API Key tab).',
        );
        const { token, account } = await signInTrello({
          key,
          open: deps.open,
          port: deps.port,
          timeoutMs: deps.timeoutMs,
          validateEndpoint: deps.trelloValidateEndpoint,
        });
        sayAccount(account);
        storeSecret('TRELLO_KEY', key);
        storeSecret('TRELLO_TOKEN', token);
        done('TRELLO_KEY and TRELLO_TOKEN stored.');
      } else if (svc === 'claude') {
        const { token } = await signInClaude({
          claudeBin: deps.claudeBin,
          validateEndpoint: deps.claudeValidateEndpoint,
          readToken: deps.readToken,
          timeoutMs: deps.timeoutMs,
        });
        const d = (deps.now ?? (() => new Date()))();
        const pad = (n: number) => String(n).padStart(2, '0');
        const today = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
        storeSecret('CLAUDE_CODE_OAUTH_TOKEN', token);
        storeVar('CLAUDE_TOKEN_DATE', today);
        done(
          `CLAUDE_CODE_OAUTH_TOKEN stored and CLAUDE_TOKEN_DATE set to ${today}.`,
        );
      } else {
        const source =
          'The value comes from the owner (Google Cloud Console, OAuth 2.0 client).';
        const clientId = needEnv('GOOGLE_CLIENT_ID', source);
        const clientSecret = needEnv('GOOGLE_CLIENT_SECRET', source);
        const { refreshToken, account } = await signInGoogle({
          clientId,
          clientSecret,
          open: deps.open,
          port: deps.port,
          timeoutMs: deps.timeoutMs,
          tokenEndpoint: deps.googleTokenEndpoint,
          validateEndpoint: deps.googleValidateEndpoint,
        });
        sayAccount(account);
        storeSecret('GOOGLE_CLIENT_ID', clientId);
        storeSecret('GOOGLE_CLIENT_SECRET', clientSecret);
        storeSecret('GOOGLE_REFRESH_TOKEN', refreshToken);
        done(
          'GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REFRESH_TOKEN stored.',
        );
      }
    } catch (err) {
      const base = `${name} sign-in failed: ${(err as Error).message}`;
      results.push({
        name,
        ok: false,
        message: stored.length
          ? `${base} (already stored: ${stored.join(', ')} — run again)`
          : base,
      });
    }
  }

  return results;
}

/**
 * Runs the sign-ins, prints one line per service and returns the exit code.
 * Ctrl-C stops the whole command, at any point, and still says what was stored.
 */
export async function connectAndReport(
  services: Service[],
  deps: ConnectDeps,
): Promise<number> {
  const results: ServiceResult[] = [];
  const print = () => {
    for (const r of results) {
      process.stdout.write(`${r.ok ? '✓' : '✗'} ${r.name}: ${r.message}\n`);
    }
  };
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      process.stdout.write('\n');
      print();
      process.stdout.write(
        `Stopped. Nothing ${results.length ? 'else ' : ''}was stored.\n`,
      );
      process.exit(128 + constants.signals[signal]);
    });
  }
  await runConnect(services, deps, results);
  print();
  return results.every((r) => r.ok) ? 0 : 1;
}

/** Only shown, not opened: the default browser may be signed in to another account. */
export function showAddress(url: string): void {
  process.stdout.write(
    `Open this address in the browser where the right account is signed in:\n${url}\n`,
  );
}

function stop(code: number, message: string): never {
  process.stderr.write(message);
  process.exit(code);
}

function gh(...args: string[]) {
  return spawnSync('gh', args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
  });
}

if (import.meta.main) {
  let repo: string | undefined;
  let positionals: string[] = [];
  try {
    const parsed = parseArgs({
      options: { repo: { type: 'string' } },
      allowPositionals: true,
    });
    repo = parsed.values.repo;
    positionals = parsed.positionals;
  } catch {
    stop(2, USAGE);
  }
  if (!repo || !/^[^/]+\/[^/]+$/.test(repo)) stop(2, USAGE);
  if (positionals.length > 1) {
    stop(2, USAGE);
  }
  const services = VALID_SERVICES.filter(
    (s) => positionals.length === 0 || s === positionals[0],
  );
  if (services.length === 0)
    stop(2, `Unknown service: ${positionals[0]}\n${USAGE}`);

  const ghCheck = gh('auth', 'status', '--active', '--hostname', 'github.com');
  if (ghCheck.error) {
    stop(
      1,
      'gh is not installed. Install it from https://cli.github.com and authenticate with "gh auth login".\n',
    );
  }
  if (ghCheck.status !== 0) {
    stop(1, 'gh is not authenticated. Run "gh auth login" and try again.\n');
  }
  const repoCheck = gh(
    'repo',
    'view',
    ghRepo(repo),
    '--json',
    'visibility,viewerPermission',
  );
  if (repoCheck.status !== 0) {
    stop(1, `Cannot reach repo ${repo}. Check the name and your access.\n`);
  }
  let repoInfo: { visibility?: string; viewerPermission?: string } = {};
  try {
    repoInfo = JSON.parse(repoCheck.stdout);
  } catch {
    // an unreadable answer counts as not private
  }
  if (repoInfo.visibility !== 'PRIVATE') {
    stop(
      1,
      `Repo ${repo} is not private. Secrets must only be stored in private repos.\n`,
    );
  }

  if (
    !['ADMIN', 'MAINTAIN', 'WRITE'].includes(repoInfo.viewerPermission ?? '')
  ) {
    stop(
      1,
      `You cannot write to ${repo}, so no secrets can be stored there. Ask its owner for write access.\n`,
    );
  }

  process.exit(
    await connectAndReport(services, {
      repo,
      env: process.env,
      open: showAddress,
    }),
  );
}
