/**
 * Fakes as strict as the real services: one local server for Trello, Claude
 * and Google, a browser that runs our page's script, and the programs
 * `connect` starts (gh, claude, the browser opener).
 */
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import vm from 'node:vm';

export const SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const REPO = 'owner/private';
export const ENV = {
  TRELLO_KEY: 'trello-key',
  GOOGLE_CLIENT_ID: 'google-client-id',
  GOOGLE_CLIENT_SECRET: 'fake-client-secret',
};
/** Everything that must never be printed or passed as a process argument. */
export const HIDDEN = {
  trello: 'fake-trello-token',
  // As long as a real one.
  claude: 'sk-ant-oat01-fake_claude-token-'.padEnd(108, 'abcdefghij'),
  clientSecret: ENV.GOOGLE_CLIENT_SECRET,
  code: 'fake-google-code',
  refresh: 'fake-refresh-token',
  firstAccess: 'fake-first-access',
  secondAccess: 'fake-second-access',
};

/** Names with characters that would move the cursor or start a new line. */
export const ACCOUNTS = {
  trello: 'jobs\u001b[2K\r\nperson',
  google: 'jobs@example.com\u202e\n',
};

type Route = 'trello' | 'claude' | 'code' | 'refresh' | 'drive';
type Answer = { status: number; body: string };

export type Fakes = {
  url: string;
  /** The routes called so far, in order. */
  called: Route[];
  endpoints: {
    trelloValidateEndpoint: string;
    claudeValidateEndpoint: string;
    googleTokenEndpoint: string;
    googleValidateEndpoint: string;
  };
};

/** `answers` replaces the answer of a route, whatever was sent to it. */
export async function startFakes(
  t: TestContext,
  answers: Partial<Record<Route, Answer>> = {},
): Promise<Fakes> {
  const called: Route[] = [];
  // What Google's "Allow" page was opened with.
  let asked = new URLSearchParams();

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    let body = '';
    for await (const chunk of req) body += chunk;
    const form = new URLSearchParams(body);
    const { authorization } = req.headers;

    if (url.pathname === '/authorize') {
      asked = url.searchParams;
      const back = new URL(asked.get('redirect_uri') ?? '');
      back.searchParams.set('state', asked.get('state') ?? '');
      back.searchParams.set('code', HIDDEN.code);
      res.writeHead(302, { Location: back.href }).end();
      return;
    }

    const route = (
      url.pathname === '/token'
        ? form.get('grant_type') === 'refresh_token'
          ? 'refresh'
          : 'code'
        : url.pathname.slice(1)
    ) as Route;
    called.push(route);

    const client =
      req.method === 'POST' &&
      form.get('client_id') === ENV.GOOGLE_CLIENT_ID &&
      form.get('client_secret') === ENV.GOOGLE_CLIENT_SECRET;
    const accepted: Record<Route, () => boolean> = {
      trello: () =>
        url.search === '?fields=username' &&
        authorization ===
          `OAuth oauth_consumer_key="${ENV.TRELLO_KEY}", oauth_token="${HIDDEN.trello}"`,
      claude: () =>
        authorization === `Bearer ${HIDDEN.claude}` &&
        req.headers['anthropic-version'] === '2023-06-01',
      code: () =>
        client &&
        form.get('grant_type') === 'authorization_code' &&
        form.get('code') === HIDDEN.code &&
        form.get('redirect_uri') === asked.get('redirect_uri') &&
        createHash('sha256')
          .update(form.get('code_verifier') ?? '')
          .digest('base64url') === asked.get('code_challenge'),
      refresh: () => client && form.get('refresh_token') === HIDDEN.refresh,
      drive: () =>
        url.searchParams.get('fields') === 'user(emailAddress)' &&
        authorization === `Bearer ${HIDDEN.secondAccess}`,
    };
    const normal: Partial<Record<Route, object>> = {
      code: {
        access_token: HIDDEN.firstAccess,
        refresh_token: HIDDEN.refresh,
        scope: SCOPE,
      },
      refresh: { access_token: HIDDEN.secondAccess },
      trello: { username: ACCOUNTS.trello },
      drive: { user: { emailAddress: ACCOUNTS.google } },
    };
    const answer =
      answers[route] ??
      (accepted[route]?.()
        ? { status: 200, body: JSON.stringify(normal[route] ?? {}) }
        : { status: 401, body: '{"error":"not accepted"}' });
    res.writeHead(answer.status).end(answer.body);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });

  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    called,
    endpoints: {
      trelloValidateEndpoint: `${url}/trello?fields=username`,
      claudeValidateEndpoint: `${url}/claude`,
      googleTokenEndpoint: `${url}/token`,
      googleValidateEndpoint: `${url}/drive?fields=user(emailAddress)`,
    },
  };
}

/** Runs the script of our Trello page the way a browser does. */
export async function runPage(html: string, address: string) {
  const location = { href: '', hash: '' };
  const go = (to: string) => {
    const url = new URL(to, location.href || undefined);
    Object.assign(location, { href: url.href, hash: url.hash });
  };
  go(address);
  const { origin } = new URL(address);
  // Only textContent exists: writing HTML into the page would leave it empty.
  const shown = { textContent: '' };
  let addressWhenSent = '';
  let sent: Promise<unknown> | undefined;
  const script = html.split('<script>')[1]?.split('</script>')[0] ?? '';
  vm.runInNewContext(script, {
    location,
    history: { replaceState: (_: unknown, __: unknown, to: string) => go(to) },
    document: { getElementById: () => shown },
    fetch: (to: string, init: { method: string; body: string }) => {
      addressWhenSent = location.href;
      const answer = fetch(to, {
        method: init.method,
        body: init.body,
        headers: { Origin: origin },
      }).then(async (r) => {
        const json = await r.json();
        return { json: async () => json };
      });
      sent = answer;
      return answer;
    },
  });
  await sent?.catch(() => {});
  await new Promise((r) => setTimeout(r)); // lets the page show the answer
  return { text: shown.textContent, address: location.href, addressWhenSent };
}

/** A person who clicks "Allow". `hash` is what Trello adds to our address. */
export async function browse(
  address: string,
  googleUrl: string,
  hash = `#token=${HIDDEN.trello}`,
) {
  const url = new URL(address);
  const signal = AbortSignal.timeout(3_000);
  if (url.origin === 'https://accounts.google.com') {
    const r = await fetch(`${googleUrl}/authorize${url.search}`, { signal });
    return { text: await r.text(), address: '', addressWhenSent: '' };
  }
  const back = url.searchParams.get('return_url') ?? '';
  const page = await fetch(back, { signal });
  return runPage(await page.text(), back + hash);
}

export type Reply = string | { pieces: string[]; pauseMs: number };

export type GhCall = { args: string[]; input: string; ok: boolean };

export type ProgramOptions = {
  /** Start of a gh command → its error message. */
  ghFails?: Record<string, string>;
  visibility?: string;
  viewerPermission?: string;
  claude?: {
    exit?: number;
    lastsMs?: number;
    needsTerminal?: boolean;
    leavesRaw?: boolean;
  };
  /** Without it nobody opens the address. */
  googleUrl?: string;
};

/** A value as JavaScript source. */
const literal = (value: unknown): string =>
  JSON.stringify(value).replace(
    /[<>\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );

/** A folder with a fake gh, claude, and a person who opens an address. */
export function makePrograms(t: TestContext, o: ProgramOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'connect-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ghLog = join(dir, 'gh.log');
  const claudeLog = join(dir, 'claude.log');
  const write = (name: string, code: string) =>
    writeFileSync(
      join(dir, name),
      `#!${process.execPath}\nconst fs = require('node:fs');\nconst args = process.argv.slice(2);\n${code}`,
      { mode: 0o755 },
    );

  write(
    'gh',
    `const line = args.join(' ');
const known = [
  /^auth status --active --hostname github\\.com$/,
  /^repo view github\\.com\\/owner\\/private --json visibility,viewerPermission$/,
  /^secret set [A-Z_]+ --repo github\\.com\\/owner\\/private$/,
  /^variable set [A-Z_]+ --repo github\\.com\\/owner\\/private --body \\S+$/,
].some((k) => k.test(line));
const fails = ${literal(o.ghFails ?? {})};
const failure = known
  ? fails[Object.keys(fails).find((f) => line.startsWith(f))]
  : 'unexpected command';
const input = args[0] === 'secret' ? fs.readFileSync(0, 'utf8') : '';
fs.appendFileSync(${literal(ghLog)}, JSON.stringify({ args, input, ok: !failure }) + '\\n');
if (failure) { console.error(failure); process.exit(1); }
if (args[0] === 'repo') console.log(JSON.stringify(${literal({ visibility: o.visibility ?? 'PRIVATE', viewerPermission: o.viewerPermission ?? 'ADMIN' })}));
`,
  );
  // Like the real one it is useless without a terminal, when asked to be.
  write(
    'claude',
    `const log = (s) => fs.appendFileSync(${literal(claudeLog)}, s + '\\n');
log('started ' + args.join(' '));
if (${o.claude?.needsTerminal ?? false} && !(process.stdin.isTTY && process.stdout.isTTY)) process.exit(3);
if (${o.claude?.leavesRaw ?? false}) {
  require('node:child_process').spawnSync('stty', ['raw', '-echo'], { stdio: 'inherit' });
  process.on('SIGTERM', () => process.kill(process.pid, 'SIGKILL'));
}
setTimeout(() => { log('finished'); process.exit(${o.claude?.exit ?? 0}); }, ${o.claude?.lastsMs ?? 0});
`,
  );
  write(
    'fake-person',
    o.googleUrl
      ? `import(${literal(import.meta.url)}).then((h) => h.browse(args[0], ${literal(o.googleUrl)}));\n`
      : '',
  );

  const lines = (file: string) =>
    existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [];
  const ghCalls = () => lines(ghLog).map((l) => JSON.parse(l) as GhCall);
  return {
    dir,
    ghBin: join(dir, 'gh'),
    claudeBin: join(dir, 'claude'),
    ghCalls,
    /** Names and values GitHub has after the run. */
    stored: () =>
      Object.fromEntries(
        ghCalls()
          .filter((c) => c.ok && c.args[1] === 'set')
          .map((c) => [c.args[2], c.args[6] ?? c.input]),
      ) as Record<string, string>,
    claudeLog: () => lines(claudeLog),
  };
}

/**
 * Starts a program without blocking this process, so the fake server can
 * answer it. `send` maps a text in the output to what is then done, once:
 * a signal, a text to type, or texts to type with a pause before each later one.
 */
export async function run(
  command: string,
  args: string[],
  env: Record<string, string | undefined>,
  send: Record<string, Reply> = {},
): Promise<{ code: number | null; output: string }> {
  const child = spawn(command, args, { env });
  const waiting = new Map(Object.entries(send));
  let output = '';
  const type = async ({ pieces, pauseMs }: Exclude<Reply, string>) => {
    for (const [i, piece] of pieces.entries()) {
      if (i > 0) await new Promise((r) => setTimeout(r, pauseMs));
      if (child.stdin.writable) child.stdin.write(piece);
    }
  };
  const onData = (chunk: string) => {
    output += chunk;
    for (const [text, reply] of waiting) {
      if (!output.includes(text)) continue;
      waiting.delete(text);
      if (typeof reply !== 'string') void type(reply);
      else if (reply.startsWith('SIG')) child.kill(reply as NodeJS.Signals);
      else child.stdin.write(reply);
    }
  };
  child.stdout.setEncoding('utf8').on('data', onData);
  child.stderr.setEncoding('utf8').on('data', onData);
  const timer = setTimeout(() => child.kill('SIGKILL'), 20_000);
  const code = await new Promise<number | null>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });
  clearTimeout(timer);
  return { code, output };
}

/** An address on this machine where nothing listens. */
export async function closedAddress(): Promise<string> {
  const server = createServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  await new Promise((r) => server.close(r));
  return `http://127.0.0.1:${port}/${randomBytes(4).toString('hex')}`;
}
