import type { Job } from './keys.ts';
import { markRemote } from './place.ts';

/** The fields of a schema.org JobPosting that are read. */
export type JobPosting = {
  '@type'?: string | string[];
  '@graph'?: unknown[];
  description?: unknown;
  validThrough?: unknown;
  datePosted?: unknown;
  employmentType?: unknown;
  jobLocation?: unknown;
  jobLocationType?: unknown;
  applicantLocationRequirements?: unknown;
  [key: string]: unknown;
};

// The names of U+00A0 to U+00FF, in order.
const LATIN_1 = (
  'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr ' +
  'deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest ' +
  'Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ' +
  'ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig ' +
  'agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml ' +
  'eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml'
).split(' ');

const ENTITIES = new Map<string, string>([
  ...LATIN_1.map((name, i): [string, string] => [
    name,
    String.fromCharCode(0xa0 + i),
  ]),
  ...Object.entries({
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    ensp: ' ',
    emsp: ' ',
    thinsp: ' ',
    zwnj: '',
    zwj: '',
    ndash: '–',
    mdash: '—',
    hellip: '…',
    bull: '•',
    euro: '€',
    trade: '™',
    lsquo: '‘',
    rsquo: '’',
    sbquo: '‚',
    ldquo: '“',
    rdquo: '”',
    bdquo: '„',
    lsaquo: '‹',
    rsaquo: '›',
    minus: '−',
    rarr: '→',
    OElig: 'Œ',
    oelig: 'œ',
    Scaron: 'Š',
    scaron: 'š',
  }),
]);

/** Soft hyphens go, however they are written: they only say where a line may break. */
export function decodeEntities(s: string): string {
  return s
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const cp =
          e[1]!.toLowerCase() === 'x'
            ? parseInt(e.slice(2), 16)
            : parseInt(e.slice(1), 10);
        return Number.isFinite(cp) && cp > 0 && cp < 0x110000
          ? String.fromCodePoint(cp)
          : m;
      }
      return ENTITIES.get(e) ?? ENTITIES.get(e.toLowerCase()) ?? m;
    })
    .replaceAll('\u00ad', '');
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

/** Every place once: "Munich; Berlin". Undefined if none is named and it isn't remote. */
export function postingPlaces(
  jp: Pick<
    JobPosting,
    'jobLocation' | 'jobLocationType' | 'applicantLocationRequirements'
  >,
): string | undefined {
  const isRemote = /telecommute/i.test(String(jp.jobLocationType ?? ''));
  const places = [jp.jobLocation].flat().map((place) => {
    const address = field(place, 'address');
    if (typeof address === 'string') return line(address);
    // For remote work the country decides: "New York, US" is not for someone in Germany.
    return [
      'addressLocality',
      'addressRegion',
      ...(isRemote ? ['addressCountry'] : []),
    ]
      .map((name) => field(address, name))
      .map((part) => line(field(part, 'name') ?? part))
      .filter(Boolean)
      .join(', ');
  });
  if (isRemote)
    for (const from of [jp.applicantLocationRequirements].flat())
      places.push(line(field(from, 'name')));
  const all = [...new Set(places.filter(Boolean))].join('; ');
  return (isRemote ? markRemote(all) : all) || undefined;
}

export function fromJobPosting(jp: JobPosting): Partial<Job> {
  const jd = htmlToText(String(jp.description ?? ''));
  // Dates, deadline and employment type feed the filters; title, company and location serve card display.
  return {
    jd,
    title: line(jp.title),
    company: line(
      typeof jp.hiringOrganization === 'string'
        ? jp.hiringOrganization
        : field(jp.hiringOrganization, 'name'),
    ),
    location: postingPlaces(jp),
    deadline: isoDate(jp.validThrough),
    posted: isoDate(jp.datePosted),
    employment_type: employmentText(jp.employmentType),
    source: 'jsonld',
  };
}
