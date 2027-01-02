/**
 * Personal-data detection patterns and scanner.
 * Used by tools/check-personal-data.ts and by the about.md validator in load.ts.
 */

export type Finding = {
  line: number;
  kind: 'email' | 'phone' | 'trello' | 'google' | 'link';
  match: string;
};

// Ported from old privacy.ts. The final domain label must be letters only to exclude
// version strings like @v4.2.0 and action refs like actions/checkout@<sha>.
const EMAIL =
  /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.[\p{L}]{2,}/gu;

// Phone: no letter or digit directly before or after; dot as separator allowed.
const PHONE = /(?<![\p{L}\p{N}])\+?\d[\d\s()/–.-]{5,}\d(?![\p{L}\p{N}])/gu;

const TRELLO =
  /(?:trello\.com\/[bcwu]\/[A-Za-z0-9]+(?:\/[^\s<>"]*)?|api\.trello\.com\/1\/boards\/[A-Za-z0-9]+(?:\/[^\s<>"]*)?)/giu;

// Matches personal Google service links (Docs, Drive, Sheets, Slides, Mail) but not developers.google.com.
const GOOGLE = /(?:docs|drive|sheets|slides|mail)\.google\.com\/[^\s<>"]+/giu;

const digitCount = (s: string): number => s.replace(/\D/g, '').length;

function isNumberRange(s: string): boolean {
  const m = /^(\d+)\s*[–-]\s*(\d+)$/.exec(s);
  if (!m) return false;
  const a = m[1] ?? '';
  const b = m[2] ?? '';
  return (
    !a.startsWith('0') &&
    !b.startsWith('0') &&
    Math.abs(a.length - b.length) <= 1
  );
}

export function isPhone(match: string): boolean {
  const s = match.trim();
  // Pure digit strings: only a phone if start with 0 and have 10+ digits.
  if (/^\d+$/.test(s)) return s.startsWith('0') && s.length >= 10;
  // "0." at the start is a decimal fraction, not a phone.
  if (/^0\./.test(s)) return false;
  // Dot as separator is only valid after a leading + or 0 digit.
  if (s.includes('.') && !/^[+0]/.test(s)) return false;
  // Thousands-separated amounts not starting with 0: "10 000 000".
  if (/^[1-9]\d{0,2}(\s\d{3})+$/.test(s)) return false;
  // Salary ranges not starting with 0: "80 000 - 100 000".
  if (/^[1-9]\d{0,2}(\s\d{3})*\s*[-–]\s*[1-9]\d{0,2}(\s\d{3})*$/.test(s))
    return false;
  return digitCount(s) >= 7 && !isNumberRange(s);
}

// Real months only (01-12). Any two digits would also strip "20" in "+49 30.20/…".
const REAL_MONTH = '(?:0?[1-9]|1[0-2])';

// Replace date-like sequences and UUIDs with spaces before phone scanning.
function stripDatelike(line: string): string {
  return (
    line
      // UUIDs: xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
      .replace(
        /[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}/gi,
        (m) => ' '.repeat(m.length),
      )
      // European dates: DD.MM.YYYY with real months, digit boundaries.
      .replace(
        new RegExp(
          `(?<!\\d)\\d{1,2}\\.${REAL_MONTH}\\.(?:19|20)\\d{2}(?!\\d)`,
          'g',
        ),
        (m) => ' '.repeat(m.length),
      )
      // MM/YYYY or MM.YYYY (real months 1-12, full 4-digit year), digit boundaries.
      .replace(
        new RegExp(`(?<!\\d)${REAL_MONTH}[./](?:19|20)\\d{2}(?!\\d)`, 'g'),
        (m) => ' '.repeat(m.length),
      )
      // ISO/slash dates with real calendar years (19xx or 20xx), optional time.
      .replace(
        /(?<!\d)(?:19|20)\d{2}[-/]\d{2}[-/]\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})?)?(?!\d)/g,
        (m) => ' '.repeat(m.length),
      )
  );
}

// ---- Links, only looked for in about.md ----------------------------------

const ENDINGS =
  'com|de|org|net|io|eu|co|uk|me|app|dev|info|berlin|fm|ly|at|ch|nl|fr|it|es|us|edu|gov|ai|tv|xyz|blog|page|site|online|cc|pl|so|art';

// A bare domain needs a known ending in small letters, so "ASP.NET" and "Berlin.It" pass.
// With a path, any ending counts, except in "Node.js/Express", "ASP.NET/C#" and "B.Sc/M.Sc".
const LINK = new RegExp(
  '[A-Za-z][A-Za-z0-9+.-]*://\\S+' +
    '|(?<![\\p{L}\\p{N}])(?i:www\\.|mailto:|tel:)\\S+' +
    '|(?<![\\p{L}\\p{N}@.-])(?!ASP\\.NET/)(?:[\\p{L}\\p{N}-]+\\.)+' +
    `(?:(?:${ENDINGS})(?![\\p{L}\\p{N}])(?:/\\S*)?` +
    `|(?!(?i:js)/)(?:[a-z]{2,}|[A-Z]{2,}|(?i:${ENDINGS}))/\\S+)`,
  'gu',
);

export function findLinks(text: string): Finding[] {
  return text
    .split('\n')
    .flatMap((line, i) =>
      [...line.matchAll(LINK)].map(
        ([match]): Finding => ({ line: i + 1, kind: 'link', match }),
      ),
    );
}

// ---- about.md: this text goes to the AI ----------------------------------

const DAY = '(?:0?[1-9]|[12]\\d|3[01])';
const YEAR = '(?:19|20)\\d{2}';
// 2019/20, or both years in full: only two years in a row, or any "2034/56" would pass.
const SCHOOL_YEAR = Array.from({ length: 200 }, (_, i) => {
  const next = String(1901 + i);
  return `${1900 + i}/(?:${next}|${next.slice(2)})`;
}).join('|');
const DATE = [
  SCHOOL_YEAR,
  `(?:(?:${DAY}[./])?${REAL_MONTH}[./])?${YEAR}`, // 1/2/2020 or 9/2019 or 2019
  `${YEAR}[-/]${REAL_MONTH}(?:[-/]${DAY})?`, // 2019-10, 2019/10/01
  `${REAL_MONTH}/\\d{2}`, // 10/19
  '97[89](?:[- ]?\\d){10}', // ISBN
].join('|');
// The end allows for "from - to (2 years)", where the match stops after the 2.
const ONLY_DATES = new RegExp(
  `^(?:${DATE})(?:(?:[\\s()–-]|\\s/\\s)+(?:${DATE}))*(?:\\s*\\(\\d{1,2})?$`,
);

/** Emails, phone numbers and links in the text of about.md, in plain words. */
export function findInAbout(text: string): { line: number; text: string }[] {
  const contacts = findPersonalData(text, []).filter(
    (f) =>
      f.kind === 'email' || (f.kind === 'phone' && !ONLY_DATES.test(f.match)),
  );
  // Trello and Google addresses are links too.
  return [...contacts, ...findLinks(text)].map(({ line, kind, match }) => {
    const name = /^([^./:]+)\.[^./:]+$/.exec(match)?.[1];
    const what =
      kind === 'email'
        ? 'an email'
        : kind === 'phone'
          ? 'a phone number'
          : 'a link';
    const advice =
      what === 'a link' && name
        ? `write "${name}" instead of "${match}"`
        : 'take it out';
    return {
      line,
      text: `this text goes to the AI and must not contain ${what}: ${advice}.`,
    };
  });
}

/**
 * Finds personal data in `text`. Returns one finding per match, with the 1-based line number.
 * A finding is suppressed only when an allow regex match covers the finding's own character range.
 */
export function findPersonalData(text: string, allow: RegExp[]): Finding[] {
  const lines = text.split('\n');
  const findings: Finding[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const stripped = stripDatelike(line);
    const lineNum = i + 1;

    const isAllowed = (matchStart: number, matchEnd: number): boolean =>
      allow.some((r) => {
        r.lastIndex = 0;
        for (let am = r.exec(line); am !== null; am = r.exec(line)) {
          if (
            am.index <= matchStart &&
            am.index + (am[0]?.length ?? 0) >= matchEnd
          )
            return true;
        }
        return false;
      });

    const check = (
      kind: Finding['kind'],
      regex: RegExp,
      src: string,
      filter?: (m: string) => boolean,
    ) => {
      regex.lastIndex = 0;
      for (let m = regex.exec(src); m !== null; m = regex.exec(src)) {
        const match = m[0] ?? '';
        if (filter && !filter(match)) continue;
        const matchStart = m.index;
        const matchEnd = matchStart + match.length;
        if (isAllowed(matchStart, matchEnd)) continue;
        findings.push({ line: lineNum, kind, match });
      }
    };

    check('email', EMAIL, line);
    check('phone', PHONE, stripped, isPhone);
    check('trello', TRELLO, line);
    check('google', GOOGLE, line);
  }

  return findings;
}
