// The run's log: log.txt and the screen get the same lines.
import { StringDecoder } from 'node:string_decoder';
import type { Redact } from './redact.ts';

export type DecisionKind =
  | 'FILTERED'
  | 'CARD'
  | 'SCORED'
  | 'MOVED'
  | 'SKIPPED'
  | 'RETRY'
  | 'MISSED'
  | 'ERROR'
  | 'KNOWN'
  | 'DUPLICATE'
  | 'OVER_LIMIT';

export type RunLog = {
  line(text: string): void;
  /** One decision about one job (or source, for RETRY and MISSED). `detail` is the last column. */
  decision(
    kind: DecisionKind,
    key: string,
    text: string,
    detail?: string,
  ): void;
  /** For the output of another program: takes it in pieces and logs whole lines. */
  pipe(from: string): { write(chunk: string | Uint8Array): void; end(): void };
};

/** For a line of another program, which could go on for ever. */
const MAX_LINE = 100_000;
/** Longer than any secret in any form. */
const MAX_SECRET = 10_000;

/** A field of a posting as part of a line. */
export const oneLine = (text: string | null): string =>
  (text ?? '')
    .replace(/\p{Cf}/gu, '')
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .trim();

/**
 * GitHub's runner obeys "::command::" at the start of a line, which the time prevents, and the older "##[command]"
 * anywhere in it.
 */
export const defuse = (line: string): string =>
  line
    .replace(/\p{Cf}/gu, '')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ')
    .replaceAll('##[', '## [');

export function createLog(o: {
  write: (line: string) => void;
  redact: Redact;
  now: () => Date;
}): RunLog {
  const line = (text: string): void => {
    const time = o.now().toISOString().slice(11, 19);
    o.write(`${time} ${o.redact(defuse(text)).trimEnd()}`);
  };

  return {
    line,
    decision(kind, key, text, detail) {
      const left = detail ? `${text.padEnd(27)}  ${detail}` : text;
      line(`${kind.padEnd(9)}  ${oneLine(key).padEnd(12)}  ${left}`);
    },
    pipe(from) {
      const decoder = new StringDecoder('utf8');
      let rest = '';
      let left = 0;
      const add = (text: string) => {
        const part = text.slice(0, MAX_LINE - rest.length);
        rest += part;
        left += text.length - part.length;
      };
      const flush = () => {
        // The cut may go through a secret, so the end of what was kept goes too.
        if (left > 0)
          rest = `${o.redact(rest).slice(0, -MAX_SECRET)}… (${left + MAX_SECRET} characters left out)`;
        if (rest.trim()) line(`${from}: ${rest}`);
        rest = '';
        left = 0;
      };
      return {
        write(chunk) {
          const text =
            typeof chunk === 'string'
              ? chunk
              : decoder.write(Buffer.from(chunk));
          const [first = '', ...more] = text.split(/[\r\n]+/);
          add(first);
          for (const next of more) {
            flush();
            add(next);
          }
        },
        end() {
          add(decoder.end());
          flush();
        },
      };
    },
  };
}
