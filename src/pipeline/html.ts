import type { Job } from './keys.ts';

const MAX_TEXT = 20_000;

/** Schema.org JobPosting fields that samjobs reads. */
export type JobPosting = {
  '@type'?: string | string[];
  '@graph'?: unknown[];
  description?: unknown;
  validThrough?: unknown;
  datePosted?: unknown;
  employmentType?: unknown;
  [key: string]: unknown;
};

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  auml: 'ä',
  ouml: 'ö',
  uuml: 'ü',
  Auml: 'Ä',
  Ouml: 'Ö',
  Uuml: 'Ü',
  szlig: 'ß',
  ndash: '–',
  mdash: '—',
  hellip: '…',
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const cp =
        e[1]!.toLowerCase() === 'x'
          ? parseInt(e.slice(2), 16)
          : parseInt(e.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp < 0x110000
        ? String.fromCodePoint(cp)
        : m;
    }
    return ENTITIES[e] ?? ENTITIES[e.toLowerCase()] ?? m;
  });
}

const LINE_ENDS = new Set(
  'p div h1 h2 h3 h4 h5 h6 ul ol tr section article'.split(' '),
);

/** Keeps the length, unlike `toLowerCase`, so positions fit both texts ("İ" becomes two characters there). */
const lowerAscii = (s: string): string =>
  s.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());

/**
 * Replaces tags in one pass, so that no page can take more than linear time: job ads come from strangers.
 * Scripts, styles and comments go with their content. One that is never closed counts as a plain tag, which keeps
 * the text after it.
 */
function stripTags(html: string): string {
  const lower = lowerAscii(html);
  const neverClosed = new Set<string>();
  const nameGoesOn = /[a-z0-9-]/;
  /** Position after the closing tag, or -1. Once there is none, there is none further on either. */
  const endOfBlock = (close: string, from: number): number => {
    if (neverClosed.has(close)) return -1;
    let at = lower.indexOf(close, from);
    while (
      at >= 0 &&
      close !== '-->' &&
      nameGoesOn.test(lower[at + close.length] ?? '')
    )
      at = lower.indexOf(close, at + 1);
    const end = at < 0 ? -1 : lower.indexOf('>', at);
    if (end < 0) neverClosed.add(close);
    return end < 0 ? -1 : end + 1;
  };

  let out = '';
  let pos = 0;
  let tagEnd = -1;
  for (;;) {
    const start = html.indexOf('<', pos);
    // The same far ">" is not searched again for every "<" before it.
    if (tagEnd < start) tagEnd = html.indexOf('>', start);
    if (start < 0 || tagEnd < 0) return out + html.slice(pos);
    out += html.slice(pos, start);
    // "a < b" is text, as in a browser.
    if (!/[a-z/!?]/.test(lower[start + 1] ?? '')) {
      out += '<';
      pos = start + 1;
      continue;
    }

    const [, slash = '', name = ''] =
      /^<(\/?)([a-z][a-z0-9-]*|!--)/.exec(lower.slice(start, start + 20)) ?? [];
    let end = -1;
    if (name === '!--') end = endOfBlock('-->', start);
    else if (!slash && /^(script|style|noscript)$/.test(name))
      end = endOfBlock(`</${name}`, tagEnd);

    if (name === 'br' || (slash && LINE_ENDS.has(name))) out += '\n';
    else if (name === 'li' && !slash) out += '\n- ';
    else out += ' ';
    pos = end < 0 ? tagEnd + 1 : end;
  }
}

export function htmlToText(html: string): string {
  if (typeof html !== 'string' || !html) return '';
  // Entity-escaped markup (&lt;p&gt;) is common in JSON-LD: decode once, then strip tags.
  const once =
    /&lt;\/?[a-z]/i.test(html) && !/<[a-z]/i.test(html)
      ? decodeEntities(html)
      : html;
  return decodeEntities(stripTags(once))
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** First schema.org JobPosting in the page, or null. */
export function extractJobPosting(html: string): JobPosting | null {
  const lower = lowerAscii(html);
  let pos = 0;
  for (;;) {
    const start = lower.indexOf('<script', pos);
    const tagEnd = start < 0 ? -1 : lower.indexOf('>', start);
    if (tagEnd < 0) return null;
    pos = tagEnd + 1;
    if (!lower.slice(start, tagEnd).includes('application/ld+json')) continue;
    const end = lower.indexOf('</script', pos);
    if (end < 0) return null;
    let data: unknown;
    try {
      data = JSON.parse(html.slice(pos, end));
    } catch {
      pos = end;
      continue;
    }
    const found = findPosting(data);
    if (found) return found;
  }
}

function findPosting(data: unknown): JobPosting | null {
  const items: unknown[] = [data];
  // The list grows while it is read: arrays and "@graph" add their entries at the end.
  for (const item of items) {
    if (Array.isArray(item)) for (const entry of item) items.push(entry);
    else if (item && typeof item === 'object') {
      const thing = item as Record<string, unknown>;
      if ([thing['@type']].flat().includes('JobPosting'))
        return thing as JobPosting;
      if (thing['@graph']) items.push(thing['@graph']);
    }
  }
  return null;
}

/** The employment types as the source names them; the filters decide what they mean. */
function employmentText(value: unknown): string | undefined {
  const names = [value]
    .flat()
    .filter((v) => typeof v === 'string')
    .map((v) => v.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  return names.join(', ').slice(0, 200) || undefined;
}

const isoDate = (v: unknown): string | undefined => {
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v))
    return v.slice(0, 10);
  return undefined;
};

const line = (v: unknown): string | undefined => {
  const t =
    typeof v === 'string'
      ? htmlToText(v).replace(/\s+/g, ' ').slice(0, 300)
      : '';
  return t || undefined;
};
const field = (v: unknown, k: string): unknown =>
  v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined;

export function fromJobPosting(jp: JobPosting): Partial<Job> {
  const jd = htmlToText(String(jp.description ?? '')).slice(0, MAX_TEXT);
  const place = ([] as unknown[]).concat(jp.jobLocation ?? [])[0];
  // Dates, deadline and employment type feed the filters; title, company and location serve card display.
  return {
    jd,
    title: line(jp.title),
    company: line(
      typeof jp.hiringOrganization === 'string'
        ? jp.hiringOrganization
        : field(jp.hiringOrganization, 'name'),
    ),
    location: line(field(field(place, 'address'), 'addressLocality')),
    deadline: isoDate(jp.validThrough),
    posted: isoDate(jp.datePosted),
    employment_type: employmentText(jp.employmentType),
    source: 'jsonld',
  };
}
