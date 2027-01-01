/**
 * Personal-data detection patterns and scanner.
 * Used by tools/check-personal-data.ts and by the about.md validator in Task 2.
 */

export type Finding = {
  line: number;
  kind: 'email' | 'phone' | 'trello' | 'google';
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

// Replace date-like sequences and UUIDs with spaces before phone scanning.
function stripDatelike(line: string): string {
  return (
    line
      // UUIDs: xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
      .replace(
        /[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}/gi,
        (m) => ' '.repeat(m.length),
      )
      // European dates: DD.MM.YYYY with a real calendar year (19xx or 20xx).
      .replace(/\d{1,2}\.\d{1,2}\.(?:19|20)\d{2}/g, (m) => ' '.repeat(m.length))
      // ISO/slash dates with real calendar years (19xx or 20xx), optional time.
      .replace(
        /(?<!\d)(?:19|20)\d{2}[-/]\d{2}[-/]\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})?)?(?!\d)/g,
        (m) => ' '.repeat(m.length),
      )
  );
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
