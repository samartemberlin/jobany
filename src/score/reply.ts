// The model's reply: read, checked against a schema, and its quotes looked up in what was sent.
import { z } from 'zod';
import type { Point } from '../config/schema.ts';
import { fewMarks, type SentJob } from './frame.ts';

const texts = z
  .array(z.string())
  .nullish()
  .transform((list) => list ?? []);
const quote = z
  .string()
  .nullish()
  .transform((q) => q ?? null);

const ReplySchema = z.object({
  key: z.string(),
  fit: z.int().min(0).max(10),
  reason: z.string().trim().min(5),
  strengths: texts,
  gaps: texts,
  assumptions: texts,
  unsure: texts,
  // Required: a reply without it would look like a job without deductions.
  points: z.array(
    z.object({ id: z.string(), quote: quote.transform((q) => q ?? '') }),
  ),
  german: z
    .object({
      level: z
        .string()
        .toLowerCase()
        .pipe(z.enum(['none', 'a2', 'b1', 'b2', 'c1', 'native']))
        .nullish()
        .transform((level) => level ?? null),
      quote,
    })
    .nullish()
    .transform((g) => g ?? { level: null, quote: null }),
  other_languages: z
    .array(z.object({ name: z.string(), quote }))
    .nullish()
    .transform((list) => list ?? []),
  deadline: z
    .unknown()
    .optional()
    .transform((d) => z.iso.date().safeParse(d).data ?? null),
});

export type Reply = z.infer<typeof ReplySchema>;
export type DroppedPoint = { id: string; quote: string; why: string };

/** Accepts a code fence or prose around the object, a stray list dash before a key, and bare quotes inside "reason". */
function readJson(text: string): unknown {
  const object = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  try {
    return JSON.parse(object);
  } catch {
    const repaired = object
      .replace(/([,{]\s*)-\s*(?=")/g, '$1')
      .replace(
        /("reason"\s*:\s*")([\s\S]*?)("\s*,\s*"(?:strengths|gaps|assumptions|unsure|points)"\s*:)/,
        (_, start: string, reason: string, end: string) =>
          start + reason.replace(/\\?"/g, '\\"') + end,
      );
    try {
      return JSON.parse(repaired);
    } catch {
      throw new Error('the reply is not JSON');
    }
  }
}

const comparable = (s: string): string =>
  fewMarks(s.replace(/\p{Cf}/gu, ''))
    .normalize('NFKC')
    .toLowerCase();

const isWordChar = (c: string | undefined): boolean =>
  c !== undefined && /[\p{L}\p{N}]/u.test(c);

/** Looks quotes up in `text`, ignoring case and spaces. A quote must begin and end with whole words. */
function quoteFinder(text: string): (quote: string) => boolean {
  const spaced = comparable(text);
  const at: number[] = []; // where each character of `dense` stands in `spaced`
  for (let i = 0; i < spaced.length; i++) if (/\S/.test(spaced[i]!)) at.push(i);
  const dense = spaced.replace(/\s/g, '');

  return (quote) => {
    const wanted = comparable(quote).replace(/\s/g, '');
    const size = wanted.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
    // Short words such as "an" or "12" are everywhere; "B2" and a whole title, company or place are not.
    const isLevel = /^\p{L}\p{N}$/u.test(wanted);
    if (!size || (size < 4 && !isLevel && wanted !== dense)) return false;
    for (
      let i = dense.indexOf(wanted);
      i >= 0;
      i = dense.indexOf(wanted, i + 1)
    ) {
      const before = spaced[at[i]! - 1];
      const after = spaced[at[i + wanted.length - 1]! + 1];
      if (
        !(isWordChar(before) && isWordChar(wanted[0])) &&
        !(isWordChar(after) && isWordChar(wanted.at(-1)))
      )
        return true;
    }
    return false;
  };
}

// January to December, in English and German.
const MONTHS = [
  'jan(?:uary?)?',
  'feb(?:ruary?)?',
  'mar(?:ch)?|märz',
  'apr(?:il)?',
  'may|mai',
  'june?|juni',
  'july?|juli',
  'aug(?:ust)?',
  'sept?(?:ember)?',
  'o[ck]t(?:ober)?',
  'nov(?:ember)?',
  'de[cz](?:ember)?',
];

/** The first day with this month and day (MM-DD) on or after `from`. */
function nextDay(monthDay: string, from: string): string | null {
  const first = Number(from.slice(0, 4));
  for (let year = first; year <= first + 8; year++) {
    const date = `${year}-${monthDay}`;
    if (date >= from && z.iso.date().safeParse(date).success) return date;
  }
  return null;
}

/**
 * The deadline as the texts give it, null if its day isn't written there. A written year must be the model's. If none
 * is written, the year comes from `from` and not from the model; if one stands close behind, as in "20.1. (2028)", it
 * isn't clear and the answer is null.
 */
function writtenDay(
  date: string,
  texts: string[],
  from: string,
): string | null {
  const [year, month, day] = date.split('-') as [string, string, string];
  const m = `0?${Number(month)}`;
  const d = `0?${Number(day)}`;
  const name = `(?:${MONTHS[Number(month) - 1]})`;
  const forms = [
    `(?<!\\d)(\\d{4})-${month}-${day}(?!\\d)`,
    `(?<![\\d.])${d}\\.\\s?${m}\\.(?:\\s*(\\d{4})|(\\d\\d))?(?!\\d)`,
    `(?<!\\d)${d}(?:\\.|st|nd|rd|th)?\\s*(?:of\\s)?${name}(?!\\p{L})\\.?,?(?:\\s*(\\d{4}))?(?!\\d)`,
    `(?<!\\p{L})${name}\\.?\\s*${d}(?:st|nd|rd|th)?(?!\\d),?(?:\\s*(\\d{4}))?`,
  ];
  const years: (string | undefined)[] = forms.flatMap((form) =>
    texts.flatMap((text) =>
      [...text.matchAll(new RegExp(form, 'giu'))].map((w) => {
        const rest = text.slice(w.index + w[0].length);
        const isUnclear = /^.{0,5}(?<!\d)\d{4}(?!\d)/s.test(rest);
        return w[1] ?? (w[2] ? `20${w[2]}` : isUnclear ? 'unclear' : undefined);
      }),
    ),
  );
  if (years.includes(year)) return date;
  return years.includes(undefined) && !years.includes('unclear')
    ? nextDay(`${month}-${day}`, from)
    : null;
}

/** `today` is YYYY-MM-DD. Throws on a reply that can't be used. Points the job's own text doesn't support come back in `droppedPoints`. */
export function parseReply(
  text: string,
  sent: SentJob,
  points: Point[],
  today: string,
): {
  reply: Reply;
  droppedPoints: DroppedPoint[];
  /** Why the model's deadline wasn't taken, or null. */
  droppedDeadline: string | null;
} {
  const result = ReplySchema.safeParse(readJson(text));
  if (!result.success) {
    const { path, message } = result.error.issues[0]!;
    throw new Error(`the reply has a bad "${path.join('.')}": ${message}`);
  }
  const reply = result.data;
  if (reply.key !== sent.key) throw new Error('the reply has another key');

  const { title, company, place, posting } = sent;
  // Company and place also count side by side, as in "Example Inc., New York".
  const written = [title, company, place, posting, `${company}, ${place}`];
  const finders = written.map(quoteFinder);
  const isQuote = (q: string): boolean => finders.some((find) => find(q));
  const checked = <T extends { quote: string | null }>(entry: T): T =>
    entry.quote !== null && isQuote(entry.quote)
      ? entry
      : { ...entry, quote: null };

  const kept: Reply['points'] = [];
  const droppedPoints: DroppedPoint[] = [];
  for (const p of reply.points) {
    if (!points.some(({ id }) => id === p.id))
      droppedPoints.push({ ...p, why: 'unknown id' });
    else if (!isQuote(p.quote))
      droppedPoints.push({ ...p, why: 'quote not found' });
    else kept.push(p);
  }
  const from = z.iso.date().safeParse(sent.posted).data ?? today;
  const day = reply.deadline && writtenDay(reply.deadline, written, from);
  let droppedDeadline: string | null = null;
  if (reply.deadline && !day)
    droppedDeadline = `${reply.deadline} is not written there`;
  else if (day && day < from) droppedDeadline = `${day} is before ${from}`;
  return {
    reply: {
      ...reply,
      points: kept,
      german: checked(reply.german),
      other_languages: reply.other_languages
        .filter(
          ({ name }) => !/^\s*(english|englisch|german|deutsch)/i.test(name),
        )
        .map(checked),
      deadline: droppedDeadline ? null : day,
    },
    droppedPoints,
    droppedDeadline,
  };
}
