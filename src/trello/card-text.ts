// A job card's title and text, written once when the card is created, and read back.
import type { Job } from '../pipeline/keys.ts';
import { oneLine } from '../record/log.ts';

/** What fits on a card in the board view. */
const TITLE_MAX = 90;
const COMPANY_MAX = 28;
/** Trello's limit for a card's text. */
export const TEXT_MAX = 16_384;
/** Far more than a real field needs; it only keeps room for the posting. */
export const FIELD_MAX = 1000;

const NONE = '—';
const NO_TEXT = '*(The text of this posting could not be loaded.)*';
const CUT = '\n\n*(Cut here. The full text is attached.)*';

/** The first characters, without half an emoji at the end. */
const start = (s: string, length: number): string =>
  s
    .slice(0, length)
    .replace(/[\uD800-\uDBFF]$/, '')
    .trimEnd();
const clip = (s: string, max: number): string =>
  s.length <= max ? s : `${start(s, max - 1)}…`;

/** Foreign text: always one line, so that it can't add a line such as `**Link:**` to the card. */
const field = (s: string | null | undefined): string =>
  clip(oneLine(s ?? ''), FIELD_MAX) || NONE;
/** For a line that holds several fields: no value can look like the next field. `oneLine` first: it can bring stars together. */
const shared = (s: string | null | undefined): string => field(singleStars(s));
const singleStars = (s: string | null | undefined): string =>
  oneLine(s ?? '').replace(/\*{2,}/g, '*');
const companyField = (s: string): string => field(s.replaceAll('—', '–'));
const urlField = (s: string): string => oneLine(s).replaceAll(' ', '%20');
const read = (s: string): string => (s === NONE ? '' : s);

/** Umlauts as one character; the zero-width space stands between words. `oneLine` does the rest. */
const clean = (s = ''): string => s.normalize('NFC').replaceAll('\u200b', ' ');

/**
 * The job as `parseCard` will read it from its card, so that the filters, the record and every later step see the same.
 * Only a place or posting too long for the card stays whole.
 */
export function asOnCard(job: Job): Job {
  const optional = {
    location: read(singleStars(clean(job.location))),
    employment_type: read(shared(clean(job.employment_type))),
    posted: read(shared(clean(job.posted))),
    deadline: read(shared(clean(job.deadline))),
    source: job.source,
    query: job.query,
    // The posting keeps its lines. A hyphen nobody sees would hide a word from the filters.
    jd: clean(job.jd)
      .replace(/\p{Cf}/gu, '')
      .trim(),
  };
  return {
    key: job.key,
    url: urlField(job.url),
    company: read(companyField(clean(job.company))),
    title: read(field(clean(job.title))),
    ...Object.fromEntries(Object.entries(optional).filter(([, v]) => v)),
  };
}

/** The translated title, or '' if there is none or it says the same. */
function translation(title: string, titleEn?: string | null): string {
  const en = oneLine(titleEn ?? '');
  return en.toLowerCase() === oneLine(title).toLowerCase() ? '' : en;
}

/** "Company — Title [DE]", at most 90 characters. [DE] marks a translated title. */
export function cardTitle(
  job: Pick<Job, 'company' | 'title'>,
  titleEn?: string | null,
): string {
  const en = translation(job.title, titleEn);
  const company = clip(oneLine(job.company), COMPANY_MAX);
  const prefix = company && `${company} — `;
  const mark = en ? ' [DE]' : '';
  const room = TITLE_MAX - prefix.length - mark.length;
  const title = prefix + clip(en || oneLine(job.title), room) + mark;
  // A company can't make its card look like a run card.
  return title.replace(/^(?:[ℹ⚠]\uFE0F?\s*)+/u, '') || NONE;
}

/** The card of a run: `ℹ️ Run · 81 new · …` or `⚠️ Run failed · …`. */
export const isRunCard = (title: string): boolean =>
  /^(?:ℹ\uFE0F? Run|⚠\uFE0F? Run failed)(?: ·|$)/u.test(title);

/** `cut`: the posting didn't fit, so the full text must be attached. Throws if the card couldn't be found or read again. */
export function cardText(
  job: Job,
  o: {
    driveUrl: string | null;
    profile: string | null;
    foundBy: string;
    passed: string[];
    titleEn?: string | null;
  },
): { text: string; cut: boolean } {
  if (!/^\S+$/.test(job.key))
    throw new Error('a job key must be one word, or it is not found again');
  const en = translation(job.title, o.titleEn);
  // The first " — " ends the company.
  const company = companyField(job.company);
  const head = [
    `**${company} — ${field(en || job.title)}**`,
    ...(en ? [`*Original: ${field(job.title)}*`] : []),
    `**Link:** ${urlField(job.url) || NONE}`,
    `**Drive:** ${oneLine(o.driveUrl) || NONE}`,
    [
      `**Location:** ${shared(job.location)}`,
      `**Employment:** ${shared(job.employment_type)}`,
      `**Posted:** ${shared(job.posted)}`,
      `**Deadline:** ${shared(job.deadline)}`,
    ].join(' · '),
    [
      `**Profile:** ${shared(o.profile)}`,
      `**Found by:** ${shared(o.foundBy)}`,
      `**Passed:** ${shared(o.passed.join(' · '))}`,
    ].join('  '),
    // The empty line keeps "---" from making a heading of the line above.
    '\n---\n\n',
  ].join('\n');
  const foot = `\n\n---\njobany-key: ${job.key}`;

  const posting = job.jd?.trim() || NO_TEXT;
  const room = TEXT_MAX - head.length - foot.length;
  const cut = posting.length > room;
  if (cut && room < CUT.length)
    throw new Error('the link or the key is too long for a card');
  const body = cut ? start(posting, room - CUT.length) + CUT : posting;
  return { text: head + body + foot, cut };
}

// Only the last line counts: the posting above it may hold such a line of its own.
const KEY = /(?:^|\n)(?:jobany|career-cards|samjobs)-key:[ \t]*(\S+)\s*$/;

export const parseKey = (text: string): string | null =>
  KEY.exec(text)?.[1] ?? null;

// By position, each line once, so nothing in the posting counts.
const HEAD = new RegExp(
  [
    '^\\*\\*(?<company>.+?) — (?<title>.+)\\*\\*',
    '(?:\\*Original: (?<original>.+)\\*\\n+)?\\*\\*Link:\\*\\* (?<url>\\S+)',
    '\\*\\*Drive:\\*\\* .+',
    ['Location', 'Employment', 'Posted', 'Deadline']
      // No "**" inside, so there is only one way to read the line.
      .map((n) => `\\*\\*${n}:\\*\\* (?<${n.toLowerCase()}>(?:(?!\\*\\*).)+)`)
      .join(' · '),
    '\\*\\*Profile:\\*\\* .+',
    '---\\n',
  ].join('\\n+'),
);

/** The job as its card shows it, or null if this is no job card. `source` and `query` aren't on the card. */
export function parseCard(text: string): Job | null {
  const key = parseKey(text);
  const head = HEAD.exec(text);
  if (!key || !head) return null;
  const f = head.groups as Record<string, string>;
  const body = text
    .slice(head[0].length)
    .replace(KEY, '')
    .replace(/\n---\s*$/, '')
    .trim();
  const jd = body.endsWith(CUT) ? body.slice(0, -CUT.length) : body;
  const optional = {
    location: read(f.location!),
    employment_type: read(f.employment!),
    posted: read(f.posted!),
    deadline: read(f.deadline!),
    jd: jd === NO_TEXT ? '' : jd,
  };
  return {
    key,
    url: read(f.url!),
    company: read(f.company!),
    title: read(f.original ?? f.title!),
    ...Object.fromEntries(Object.entries(optional).filter(([, v]) => v)),
  };
}
