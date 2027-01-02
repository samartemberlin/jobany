// The text for GitHub's run page (Markdown). Postings are written by strangers, so nothing of them may act as markup.
import type { Table } from './counts.ts';
import type { DroppedGroup } from './dropped.ts';
import { oneLine } from './log.ts';

const JOBS_PER_RULE = 50;
/** GitHub refuses a page over 1 MiB. */
const MAX_BYTES = 900_000;
const MAX_FIELD = 200;
/** A link can't be shortened. */
const MAX_LINK = 1000;

const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
};

/** Shortened, and every ASCII sign loses its meaning in Markdown and HTML. */
export function plain(text: string | null, max = MAX_FIELD): string {
  const line = oneLine(text);
  const short =
    line.length > max
      ? `${line.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '')}…`
      : line;
  return short.replace(
    /[!-/:-@[-`{-~]/g,
    (sign) => ENTITIES[sign] ?? `\\${sign}`,
  );
}

function link(url: string): string | null {
  if (!/^https?:/i.test(url) || !URL.canParse(url)) return null;
  const href = new URL(url).href.replace(
    /[()<>\\`]/g,
    (c) => `%${c.charCodeAt(0).toString(16)}`,
  );
  if (href.length > MAX_LINK) return 'link too long for this page';
  return `[link](${href})`;
}

const jobs = (n: number): string => `${n} ${n === 1 ? 'job' : 'jobs'}`;

/** At most 50 jobs a rule. What is left out is counted. */
export function droppedPage(groups: DroppedGroup[]): string {
  const shownOf = new Map<string, number>();
  const lines: string[] = [];
  let bytes = 0;
  const put = (line: string) => {
    lines.push(line);
    bytes += Buffer.byteLength(line) + 1;
  };
  for (const [i, group] of groups.entries()) {
    if (bytes >= MAX_BYTES) {
      const rest = groups.slice(i).reduce((n, { count }) => n + count, 0);
      put(
        `\n${jobs(rest)} in ${groups.length - i} more groups not shown, all are in dropped.json`,
      );
      break;
    }
    const { rule, field, matched, why, count } = group;
    const head = [
      `**${plain(rule)}**`,
      matched && `${plain(field)} "${plain(matched)}"`,
      jobs(count),
      why && `why: ${plain(why)}`,
    ];
    put(`\n${head.filter(Boolean).join(' · ')}\n`);
    let shown = 0;
    for (const job of group.jobs) {
      const soFar = shownOf.get(rule) ?? 0;
      if (soFar >= JOBS_PER_RULE || bytes >= MAX_BYTES) break;
      shownOf.set(rule, soFar + 1);
      shown++;
      const parts = [
        `${plain(job.title)} — ${plain(job.company)}`,
        plain(job.location),
        plain(job.source),
        link(job.url),
      ];
      put(`- ${parts.filter(Boolean).join(' · ')}`);
    }
    if (shown < count)
      put(`- ${jobs(count - shown)} not shown, all are in dropped.json`);
  }
  return lines.join('\n').trim();
}

export function tablePage({ title, rows }: Table): string {
  return [
    `| ${title} | |`,
    '|---|---:|',
    ...rows.map(([name, n]) => `| ${plain(name)} | ${n} |`),
  ].join('\n');
}
