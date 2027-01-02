// The documents in a job's folder, as HTML that Drive turns into a Google Doc. Every text in them is foreign.
import type { Job } from '../pipeline/keys.ts';
import type { ScoreResult } from '../pipeline/score.ts';
import { oneLine } from '../record/log.ts';
import { clean } from '../score/frame.ts';
import { reviewName } from './names.ts';

const SIGNS: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
const escaped = (s: string): string =>
  s.toWellFormed().replace(/[&<>"']/g, (sign) => SIGNS[sign]!);

const html = (...body: string[]): string =>
  `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>${body.join('\n')}</body></html>`;

/** An empty line starts a paragraph. */
const paragraphs = (text: string): string =>
  text
    .split(/\n\s*\n/)
    .filter((p) => p.trim())
    .map((p) => `<p>${escaped(p.trim()).replaceAll('\n', '<br>')}</p>`)
    .join('\n');

function link(url: string): string {
  const shown = escaped(oneLine(url));
  return /^https?:\/\//i.test(url) && URL.canParse(url)
    ? `<a href="${escaped(new URL(url).href)}">${shown}</a>`
    : shown;
}

const head = (job: Job, title: string): string =>
  [
    `<p>${link(job.url)}</p>`,
    `<h1>${escaped(title)}</h1>`,
    `<p>${escaped(
      [job.company, job.title, job.location]
        .map((s) => oneLine(s ?? ''))
        .filter(Boolean)
        .join(' · '),
    )}</p>`,
  ].join('\n');

/** The whole posting. `sentUpTo` is `sentJob(job).cutAt`. */
export function postingHtml(job: Job, sentUpTo: number | null): string {
  // As it is sent, or the position wouldn't fit.
  const text = clean(job.jd ?? '').trim();
  const isCut = sentUpTo !== null && sentUpTo < text.length;
  const end = isCut ? sentUpTo : text.length;
  return html(
    head(job, 'Job posting'),
    text
      ? paragraphs(text.slice(0, end))
      : '<p><i>The text of this posting could not be loaded.</i></p>',
    ...(isCut
      ? [
          '<p><b>— The AI read up to here —</b></p>',
          paragraphs(text.slice(end)),
        ]
      : []),
  );
}

/** "What the AI saw": how this job was scored. */
export function reviewHtml(
  job: Job,
  {
    reply,
    sum,
    model,
    version,
  }: Pick<ScoreResult, 'reply' | 'sum' | 'model' | 'version'>,
  at: Date,
  timezone: string,
): string {
  const list = (title: string, entries: string[]): string =>
    `<h2>${title}</h2>\n${
      entries.length
        ? `<ul>${entries.map((e) => `<li>${escaped(oneLine(e))}</li>`).join('')}</ul>`
        : '<p>None</p>'
    }`;
  const counted = new Set(sum.counted.map((p) => p.id));
  return html(
    head(job, reviewName(at, timezone)),
    `<h2>Score ${sum.total}/10</h2>`,
    `<p>Fit ${reply.fit}: ${escaped(oneLine(reply.reason))}</p>`,
    `<p>${sum.lines.map(escaped).join('<br>')}</p>`,
    list('Strengths', reply.strengths),
    list('Gaps', reply.gaps),
    list(
      'Points and where the posting says so',
      reply.points.map(
        ({ id, quote }) =>
          `${id}: "${quote}"${counted.has(id) ? '' : ' (not counted: a stronger point of its group is)'}`,
      ),
    ),
    list('What the AI assumed about you', reply.assumptions),
    list('What the AI was unsure of', reply.unsure),
    `<p>Model ${escaped(model)} · prompts ${escaped(version)}</p>`,
  );
}
