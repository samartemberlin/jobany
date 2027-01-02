// The sum, made by code from the model's fit and the points it named, and the comment that shows it.
import type { Point } from '../config/schema.ts';
import { plain } from './plain.ts';
import type { Reply } from './reply.ts';

export type Sum = {
  total: number;
  counted: { id: string; points: number; quote: string }[];
  lines: string[];
};

const QUOTE_MAX = 120;
const TEXT_MAX = 400;

const signed = (n: number): string => (n < 0 ? `−${-n}` : `+${n}`);

/** With equal points the lower max_total is the stronger one. */
const stronger = (a: Point, b: Point): boolean =>
  Math.abs(a.points) > Math.abs(b.points) ||
  (Math.abs(a.points) === Math.abs(b.points) &&
    (a.max_total ?? 10) < (b.max_total ?? 10));

/** Of a group only the strongest point counts. The order is that of points.yml, whatever order the model chose. */
export function addUp(
  fit: number,
  applied: { id: string; quote: string }[],
  points: Point[],
): Sum {
  const quotes = new Map<string, string>();
  for (const { id, quote } of applied)
    if (!quotes.has(id)) quotes.set(id, quote);
  const named = points.filter((p) => quotes.has(p.id));
  const strongest = (group: string): Point =>
    named
      .filter((p) => p.group === group)
      .reduce((best, p) => (stronger(p, best) ? p : best));
  const counted = named.filter((p) => !p.group || p === strongest(p.group));

  const lines = counted.map(
    (p) =>
      `${signed(p.points)} ${plain(p.label)}: "${plain(quotes.get(p.id)!, QUOTE_MAX)}"`,
  );
  const sum = counted.reduce((n, p) => n + p.points, fit);
  let total = Math.min(10, Math.max(0, sum));
  const [lowest] = counted
    .filter((p) => p.max_total !== undefined)
    .sort((a, b) => a.max_total! - b.max_total!);
  if (lowest && lowest.max_total! < total) {
    total = lowest.max_total!;
    lines.push(`At most ${total}: ${plain(lowest.label)}`);
  }
  lines.push(`= ${total}`);
  return {
    total,
    counted: counted.map((p) => ({
      id: p.id,
      points: p.points,
      quote: quotes.get(p.id)!,
    })),
    lines,
  };
}

/** The comment on the card. Everything that comes from the model or the posting stays on its own line. */
export function scoreComment(o: {
  reply: Pick<Reply, 'fit' | 'reason' | 'gaps' | 'deadline'>;
  sum: Pick<Sum, 'total' | 'lines'>;
  minimum: number;
  at: Date;
  timezone: string;
  version: string;
  model: string;
}): string {
  const time = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: o.timezone,
  }).format(o.at);
  const gaps = plain(o.reply.gaps.join('; '), TEXT_MAX);
  return [
    `jobany · score ${o.sum.total}/10 (minimum ${o.minimum})`,
    `Fit ${o.reply.fit}: ${plain(o.reply.reason, TEXT_MAX)}`,
    ...o.sum.lines,
    ...(gaps ? [`Gap: ${gaps}`] : []),
    ...(o.reply.deadline ? [`Deadline: ${o.reply.deadline}`] : []),
    `${time} · prompts ${o.version} · ${o.model}`,
  ].join('\n');
}
