let counter = 0;

function rawName(parts: string[]): string {
  const n = ++counter;
  const tail = parts.map((p) => p.replace(/[^a-zA-Z0-9._-]/g, '_')).join('-');
  return `${n}-${tail}`.slice(0, 120);
}

/**
 * Calls onRaw with a sanitized unique name derived from `parts`. The name uses
 * only letters, digits, `-`, `_`, `.` and is at most 120 characters; a running
 * counter makes it unique within the process. A throwing onRaw is caught and
 * logged rather than propagated.
 */
export function emitRaw(
  onRaw: ((name: string, body: string) => void) | undefined,
  log: (msg: string) => void,
  parts: string[],
  body: string,
): void {
  if (!onRaw) return;
  try {
    onRaw(rawName(parts), body);
  } catch (e) {
    log(`onRaw error: ${(e as Error).message}`);
  }
}
