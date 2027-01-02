import { spawn } from 'node:child_process';
import { readHidden, stty } from './hidden-input.ts';

/** Claude OAuth token format: sk-ant-oat<digits>-<word-chars-and-dashes> */
const TOKEN_RE = /^sk-ant-oat\d+-[\w-]+$/;
/** Shorter ones are accepted too, but then Enter must be pressed once more. */
const TOKEN_LENGTH = 108;

/** Without the white space of a wrapped paste. */
const joined = (text: string): string => text.replace(/\s+/g, '');

export type ClaudeOpts = {
  claudeBin?: string;
  validateEndpoint?: string;
  /** Injectable for tests: returns the token without prompting. */
  readToken?: (signal: AbortSignal) => Promise<string>;
  timeoutMs?: number;
};

/**
 * Runs `claude setup-token` (user sees the token on screen), then prompts
 * the user to paste it. The pasted value is never echoed or printed.
 */
export async function signInClaude(o?: ClaudeOpts): Promise<{ token: string }> {
  const bin = o?.claudeBin ?? 'claude';
  const timeoutMs = o?.timeoutMs ?? 10 * 60 * 1000;
  const validateEndpoint =
    o?.validateEndpoint ?? 'https://api.anthropic.com/v1/models';
  const timeoutMsg =
    'Timed out waiting for Claude sign-in (10 minutes). Try again.';

  // Checked first: nobody should sign in and then be unable to paste.
  if (!o?.readToken && !process.stdin.isTTY) {
    throw new Error('it needs an interactive terminal to paste the token.');
  }

  // Single deadline covers both the claude run and the paste prompt.
  const deadline = Date.now() + timeoutMs;

  await new Promise<void>((resolve, reject) => {
    const child = spawn(bin, ['setup-token'], { stdio: 'inherit' });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
      setTimeout(() => child.kill('SIGKILL'), 2_000).unref();
    }, timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`Could not run "${bin} setup-token": ${err.message}`));
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (timedOut) {
        // Claude had no chance to clean up: make Ctrl-C work again.
        if (process.stdin.isTTY) stty('sane');
        reject(new Error(timeoutMsg));
      } else if (code === 130 || signal === 'SIGINT') {
        // Claude keeps Ctrl-C to itself. The person means the whole command.
        process.emit('SIGINT');
        reject(new Error('cancelled.'));
      } else if (code !== 0)
        reject(
          new Error(
            `${bin} setup-token exited with code ${code}. Is the Claude CLI installed?`,
          ),
        );
      else resolve();
    });
  });

  const controller = new AbortController();
  const pasteTimer = setTimeout(
    () => controller.abort(),
    Math.max(0, deadline - Date.now()),
  );
  const { signal } = controller;
  let rawToken: string;
  try {
    rawToken = o?.readToken
      ? await o.readToken(signal)
      : await readHidden(
          'Paste the token here (it stays hidden): ',
          (text) => joined(text).length >= TOKEN_LENGTH,
          signal,
        );
  } catch (err) {
    throw signal.aborted ? new Error(timeoutMsg) : err;
  } finally {
    clearTimeout(pasteTimer);
  }

  const token = joined(rawToken);
  if (!TOKEN_RE.test(token)) {
    throw new Error(
      'Claude sign-in: the token format is not valid. Copy the full token and try again.',
    );
  }

  const v = await fetch(validateEndpoint, {
    headers: {
      Authorization: `Bearer ${token}`,
      'anthropic-version': '2023-06-01',
    },
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);

  if (!v?.ok) {
    await v?.body?.cancel();
    throw new Error('Claude token validation failed. Try signing in again.');
  }

  return { token };
}
