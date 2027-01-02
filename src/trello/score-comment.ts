// Reads the comment that `scoreComment` in src/score/add-up.ts writes.
import { z } from 'zod';

const FIRST = /^jobany · score (\d{1,2})\/10 \(minimum (\d{1,2})\)$/;
const LAST = /^[A-Z][a-z]+ \d{1,2}, \d{2}:\d{2} · prompts ([0-9a-f]+) · \S.*$/;

/** Null for anything but a whole score comment. */
export function parseScoreComment(
  comment: string,
): { score: number; minimum: number; promptVersion: string } | null {
  const lines = comment.split('\n');
  const first = FIRST.exec(lines[0]!);
  const last = LAST.exec(lines.at(-1)!);
  if (!first || !last) return null;
  return {
    score: Number(first[1]),
    minimum: Number(first[2]),
    promptVersion: last[1]!,
  };
}

/** The deadline (YYYY-MM-DD) that `score` took from the posting: the line before the last one of a score comment. */
export function parseScoreDeadline(comment: string): string | null {
  if (!parseScoreComment(comment)) return null;
  const line = comment.split('\n').at(-2)!;
  const date = /^Deadline: (\S+)$/.exec(line)?.[1];
  return z.iso.date().safeParse(date).data ?? null;
}
