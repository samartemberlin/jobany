import { spawnSync } from 'node:child_process';

const QUIET_MS = 200;

export function stty(...args: string[]): boolean {
  return spawnSync('stty', args, { stdio: 'inherit' }).status === 0;
}

/** What was typed, without paste markers and with Backspace applied. */
function typed(raw: string): string {
  let text = '';
  const plain = raw.replaceAll('\x1b[200~', '').replaceAll('\x1b[201~', '');
  for (const c of plain) {
    if (c === '\x7f' || c === '\b') text = text.slice(0, -1);
    else text += c === '\r' ? '\n' : c;
  }
  return text;
}

/**
 * Reads a token from the terminal without showing it. A pasted token may be
 * wrapped, and the terminal would keep the part after the last line break to
 * itself and later hand it to the shell. So characters are read as they
 * arrive, and a line break ends the input only if `isComplete` agrees; Enter
 * on its own always does. Nothing ends before the input has been quiet for a
 * moment, so no rest stays behind.
 * When the program ends here, as on Ctrl-C, Node itself puts the terminal back
 * into the state it started with.
 */
export async function readHidden(
  prompt: string,
  isComplete: (text: string) => boolean,
  signal: AbortSignal,
): Promise<string> {
  const { stdin, stdout } = process;
  let onData = (_: string): void => {};
  try {
    if (!stty('-echo', '-icanon', 'min', '1', 'time', '0'))
      throw new Error('The terminal cannot hide input.');
    return await new Promise<string>((resolve, reject) => {
      let raw = '';
      let seen = 0;
      let hinted = false;
      let timer: NodeJS.Timeout | undefined;
      let cancelled = false;

      const wait = () => {
        clearTimeout(timer);
        timer = setTimeout(onQuiet, QUIET_MS);
      };
      const cancel = () => {
        cancelled = true;
        wait();
      };
      const onQuiet = () => {
        if (cancelled) return reject(new Error('cancelled.'));
        const text = typed(raw);
        const onlyEnter = /^\n+$/.test(typed(raw.slice(seen)));
        seen = raw.length;
        if (onlyEnter || (text.endsWith('\n') && isComplete(text))) {
          resolve(text);
        } else if (text.endsWith('\n') && !hinted) {
          hinted = true;
          stdout.write(
            '\nThat is only a part of a token. Paste the rest, or press Enter to stop: ',
          );
        }
      };
      onData = (chunk) => {
        raw += chunk;
        if (chunk.includes('\x04'))
          cancel(); // Ctrl-D
        else wait();
      };
      stdin.setEncoding('utf8').on('data', onData).once('end', cancel);
      signal.addEventListener('abort', cancel, { once: true });
      stdout.write(prompt);
    });
  } finally {
    stdin.off('data', onData).pause();
    stty('echo', 'icanon');
    stdout.write('\n');
  }
}
