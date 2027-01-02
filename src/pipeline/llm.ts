// The model: the real, unmodified `claude -p` CLI on the user's own Claude subscription, with the token from
// `claude setup-token`. Anthropic permits that for the owner's own use, not as a service for other people
// (https://code.claude.com/docs/en/legal-and-compliance).
// What it reads is untrusted: no tools, no session, nothing of the environment it doesn't need.
import {
  type ChildProcess,
  type SpawnOptions,
  spawn,
} from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Settings } from '../config/schema.ts';

export type Env = Record<string, string | undefined>;
export type Message = { role: 'system' | 'user'; content: string };
export type Usage = {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
};
export type LlmReply = { text: string; usage: Usage };

export type LlmConfig = {
  model: string;
  effort: string;
  /** The whole environment of the child process. */
  env: Record<string, string>;
  /** Spaces the calls of all workers. */
  wait: () => Promise<void>;
  /** After a used-up limit or a refused token: no call before this time (epoch ms). */
  coolUntil: number;
};

const TIMEOUT_MS = 240_000;
const CALLS_PER_MINUTE = 30;
const COOL_MS = 6 * 3600 * 1000;
/** How long a process that has ended may still deliver output. */
const LAST_OUTPUT_MS = 500;
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

/** The model can't be reached now. `transient`: a few minutes may help; otherwise stop for this run. */
export class QuotaExhausted extends Error {
  readonly transient: boolean;
  constructor(message: string, transient = false) {
    super(message);
    this.name = 'QuotaExhausted';
    this.transient = transient;
  }
}

/** Spaces starts at least 60/rpm seconds apart, across concurrent callers. */
function createLimiter(rpm: number): () => Promise<void> {
  let nextSlot = 0;
  return async () => {
    const now = Date.now();
    const at = Math.max(now, nextSlot);
    nextSlot = at + 60_000 / rpm;
    if (at > now) await new Promise((r) => setTimeout(r, at - now));
  };
}

/** `claude` is the only provider the settings accept. */
export function llmConfig(scorer: Settings['scorer'], env: Env): LlmConfig {
  const passed: Record<string, string> = {};
  for (const name of ['PATH', 'HOME', 'CLAUDE_CODE_OAUTH_TOKEN'])
    if (env[name]) passed[name] = env[name];
  return {
    model: scorer.model,
    effort: 'low',
    env: passed,
    wait: createLimiter(CALLS_PER_MINUTE),
    coolUntil: 0,
  };
}

export type SpawnLike = (
  cmd: string,
  args: string[],
  options: SpawnOptions,
) => ChildProcess;

export type ModelProcess = { code: number; stdout: string; stderr: string };

/** Runs `claude`; stdin carries the untrusted input, never argv. Rejects if it can't start or is killed. */
export function runClaude(
  args: string[],
  input: string,
  opts: {
    env: Record<string, string>;
    cwd: string;
    timeoutMs?: number;
    spawnImpl?: SpawnLike;
  },
): Promise<ModelProcess> {
  const { env, cwd, timeoutMs = TIMEOUT_MS, spawnImpl = spawn } = opts;
  return new Promise((resolve, reject) => {
    const child = spawnImpl('claude', args, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.setEncoding('utf8').on('data', (d) => {
      stdout += d;
    });
    child.stderr?.setEncoding('utf8').on('data', (d) => {
      stderr += d;
    });
    const limit = setTimeout(() => {
      child.kill('SIGKILL');
      letGo();
      reject(new Error(`no answer within ${timeoutMs / 1000} s`));
    }, timeoutMs);
    // A process it started may keep the output open: that must not hold us.
    function letGo(): void {
      clearTimeout(limit);
      child.stdout?.destroy();
      child.stderr?.destroy();
    }
    function finish(code: number | null, signal: string | null): void {
      letGo();
      if (code === null) reject(new Error(`killed by ${signal}`));
      else resolve({ code, stdout, stderr });
    }
    child.on('error', (e) => {
      letGo();
      reject(e);
    });
    child.on('close', finish);
    child.on('exit', (code, signal) => {
      setTimeout(finish, LAST_OUTPUT_MS, code, signal).unref();
    });
    child.stdin?.on('error', () => {}); // it may exit before it has read everything
    child.stdin?.end(input);
  });
}

/**
 * Gives one call a folder only this user can enter, with the system prompt in a file, because everyone on the machine
 * can read a process's arguments, and an empty folder to work in, so the CLI picks up no CLAUDE.md or project settings.
 * It is removed afterwards, also when our process ends or is stopped (not by SIGKILL).
 */
async function withFolder<T>(
  system: string,
  use: (file: string, cwd: string) => Promise<T>,
): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'jobany-model-'));
  const remove = () => rmSync(dir, { recursive: true, force: true });
  const onSignal = (signal: NodeJS.Signals) => {
    remove();
    // Goes on to end the process, unless someone else handles the signal.
    if (!process.listenerCount(signal)) process.kill(process.pid, signal);
  };
  process.once('exit', remove);
  for (const signal of SIGNALS) process.once(signal, onSignal);
  try {
    const file = join(dir, 'system.md');
    writeFileSync(file, system, { mode: 0o600 });
    const cwd = join(dir, 'empty');
    mkdirSync(cwd);
    return await use(file, cwd);
  } finally {
    remove();
    process.off('exit', remove);
    for (const signal of SIGNALS) process.off(signal, onSignal);
  }
}

// Checked with Claude Code 2.1.358 (2027-01-02). Check again when it is upgraded: a renamed flag must not
// bring tools back. Even without tools it reads a file named as @path in its input; frame.ts prevents that.
function claudeArgs(cfg: LlmConfig, systemFile: string): string[] {
  return [
    '-p',
    ...['--output-format', 'json'],
    ...['--system-prompt-file', systemFile],
    '--no-session-persistence',
    ...['--setting-sources', ''],
    '--disable-slash-commands',
    ...['--model', cfg.model],
    ...['--effort', cfg.effort],
    ...['--tools', ''], // no built-in tools
    '--strict-mcp-config', // and none from MCP servers
  ];
}

export type CallOpts = {
  runImpl?: typeof runClaude;
  /** Gets everything the CLI printed, also when the call failed. */
  onAnswer?: (stdout: string) => void;
  /** Gets the tokens of every call, also of a failed one. */
  onTokens?: (tokens: number) => void;
};

/**
 * One call. Throws QuotaExhausted if the model can't be reached, and another error if this job is the cause. What the
 * model wrote is for the caller to check.
 */
export async function callLLM(
  cfg: LlmConfig,
  messages: Message[],
  { runImpl = runClaude, onAnswer, onTokens }: CallOpts = {},
): Promise<LlmReply> {
  if (!cfg.env.CLAUDE_CODE_OAUTH_TOKEN)
    throw new QuotaExhausted(
      'CLAUDE_CODE_OAUTH_TOKEN is missing (make one with `claude setup-token`)',
    );
  await cfg.wait();
  if (Date.now() < cfg.coolUntil)
    throw new QuotaExhausted('claude is paused after an earlier limit');

  const textOf = (role: Message['role']) =>
    messages
      .filter((m) => m.role === role)
      .map((m) => m.content)
      .join('\n\n');
  let run: ModelProcess;
  try {
    run = await withFolder(textOf('system'), (file, cwd) =>
      runImpl(claudeArgs(cfg, file), textOf('user'), {
        env: cfg.env,
        cwd,
      }),
    );
  } catch (e) {
    const { message, code } = e as NodeJS.ErrnoException;
    const isMissing = code === 'ENOENT' || code === 'EACCES';
    throw new QuotaExhausted(`claude failed: ${message}`, !isMissing);
  }
  onAnswer?.(run.stdout);

  // biome-ignore lint/suspicious/noExplicitAny: the CLI's own envelope, every field is checked where it is used
  let out: any = null;
  try {
    out = JSON.parse(run.stdout);
  } catch {
    // no envelope: a failure, below
  }
  const usage = claudeUsage(out?.usage);
  onTokens?.(usage.total_tokens);
  if (run.code !== 0 || !out || out.is_error) {
    const error = classifyFailure(run, out?.result, out?.api_error_status);
    if (error instanceof QuotaExhausted && !error.transient)
      cfg.coolUntil = Date.now() + COOL_MS;
    throw error;
  }
  return {
    text: typeof out.result === 'string' ? out.result : '',
    usage,
  };
}

const REFUSED_TOKEN =
  /not logged in|invalid (api key|token)|authentication|oauth/i;
const LIMIT =
  /usage limit|limit reached|hit your .*limit|limit.*resets|out of extra usage|credit balance/i;
const NO_ACCESS =
  /(selected |claude )?model.*(not exist|not found|have access)|organization.*disabled/i;
const ABOUT_THE_JOB =
  /prompt.?is.?too.?long|prompt_too_long|request.?too.?large|usage policy|content filter/i;

/**
 * What a failed run means: final for a refused token, a used-up limit or a wrong setup; an ordinary error if this job
 * is the cause; anything else may pass.
 */
export function classifyFailure(
  run: ModelProcess,
  result?: unknown,
  apiStatus?: unknown,
): Error {
  const text = String(result ?? (run.stderr || run.stdout))
    .replace(/\s+/g, ' ')
    .slice(0, 200);
  const status = Number(apiStatus ?? /API Error: (\d{3})/.exec(text)?.[1]);
  if (status === 401 || REFUSED_TOKEN.test(text))
    return new QuotaExhausted(
      `claude refused the token (renew CLAUDE_CODE_OAUTH_TOKEN): ${text}`,
    );
  if (LIMIT.test(text)) return new QuotaExhausted(`claude limit: ${text}`);
  if (status === 403 || status === 404 || NO_ACCESS.test(text))
    return new QuotaExhausted(`claude can't be used like this: ${text}`);
  if (status === 400 || status === 413 || ABOUT_THE_JOB.test(text))
    return new Error(`claude did not take this job: ${text}`);
  return new QuotaExhausted(`claude error (exit ${run.code}): ${text}`, true);
}

/** Cache writes and reads are prompt tokens too. */
export function claudeUsage(usage: unknown): Usage {
  const n = (name: string): number => {
    const v = (usage as Record<string, unknown> | undefined)?.[name];
    return typeof v === 'number' ? v : 0;
  };
  const prompt_tokens =
    n('input_tokens') +
    n('cache_creation_input_tokens') +
    n('cache_read_input_tokens');
  const completion_tokens = n('output_tokens');
  return {
    prompt_tokens,
    completion_tokens,
    total_tokens: prompt_tokens + completion_tokens,
  };
}
