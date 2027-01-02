// Writes the files of a record. A write that fails never stops the run; it is remembered.
import {
  appendFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type { RunLog } from './log.ts';
import type { Redact } from './redact.ts';

export type Writer = {
  /** Runs `action`. If it fails, says so once per name and returns undefined. */
  attempt<T>(name: string, action: () => T): T | undefined;
  /** Adds a line to a file. */
  append(name: string, line: () => string): void;
  /** What could not be saved, or null. */
  failures(): string | null;
};

export function createWriter(
  dir: string,
  onFailure: (name: string, reason: string) => void,
): Writer {
  const failed = new Map<string, { reason: string; times: number }>();
  const broken = new Set<string>();

  const attempt: Writer['attempt'] = (name, action) => {
    try {
      return action();
    } catch (e) {
      const reason = (e as Error).message;
      const before = failed.get(name);
      // Remembered first, as saying it writes to the log, which may fail too.
      failed.set(name, { reason, times: (before?.times ?? 0) + 1 });
      if (!before) onFailure(name, reason);
      return undefined;
    }
  };
  return {
    attempt,
    append(name, line) {
      attempt(name, () => {
        // Half a line may be there after a failure. The next one must not be glued to it.
        const start = broken.has(name) ? '\n' : '';
        broken.add(name);
        appendFileSync(join(dir, name), `${start}${line()}\n`);
        broken.delete(name);
      });
    },
    failures: () =>
      [...failed]
        .map(([name, f]) => `${name} (${f.reason}; failed ${f.times}×)`)
        .join(', ') || null,
  };
}

/** Saves the config as used. Hidden files stay out, so that no .env gets in, and links, which may lead anywhere. */
export function copyConfig(
  from: string,
  recordDir: string,
  redact: Redact,
  log: RunLog,
  { attempt }: Writer,
): void {
  const copy = (source: string, name: string): void => {
    for (const entry of attempt(name, () =>
      readdirSync(source, { withFileTypes: true }),
    ) ?? []) {
      const path = join(source, entry.name);
      const target = `${name}/${redact(entry.name)}`;
      const isPlain = entry.isFile() || entry.isDirectory();
      if (entry.name.startsWith('.') || !isPlain)
        log.line(`${target} is not in the record`);
      else if (entry.isDirectory()) copy(path, target);
      else
        attempt(target, () => {
          const file = join(recordDir, target);
          mkdirSync(dirname(file), { recursive: true });
          const text = redact(readFileSync(path, 'utf8'));
          writeFileSync(file, text, { flag: 'wx' });
        });
    }
  };
  copy(from, 'config');
}

export function folderBytes(dir: string): number {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .reduce((n, e) => n + statSync(join(e.parentPath, e.name)).size, 0);
}

/** Gives each name once. Upper and lower case count as equal, as on a Mac. */
export function uniqueNames(): (name: string) => string {
  const used = new Set<string>();
  return (name) => {
    const safe =
      name
        .replace(/[^\w.-]/g, '_')
        .replace(/^\.+/, '')
        .slice(0, 120) || 'raw';
    let unique = safe;
    for (let n = 2; used.has(unique.toLowerCase()); n++)
      unique = `${safe}-${n}`;
    used.add(unique.toLowerCase());
    return unique;
  };
}
