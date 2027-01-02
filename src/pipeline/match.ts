// Case-folding and phrase lookup.

function foldChar(cp: string): string {
  if (cp < '\x80') return cp.toLowerCase();
  if (cp === 'ß' || cp === 'ẞ') return 'ss';
  if (/\p{Pd}/u.test(cp)) return '-';
  return cp
    .normalize('NFKD')
    .replace(/\p{Mn}/gu, '')
    .toLowerCase();
}

/** Lowercase + remove diacritics + ß→ss, and one kind of dash. */
export function fold(s: string): string {
  let out = '';
  for (const cp of s) out += foldChar(cp);
  return out;
}

/** Like foldChar, but ä, ö, ü become ae, oe, ue. Needs composed (NFC) text. */
function foldCharSpelled(cp: string): string {
  const base = foldChar(cp);
  return /[äöü]/i.test(cp) ? `${base}e` : base;
}

type Folded = { folded: string; fStart: number[]; fEnd: number[] };

// The last text per way of folding: many phrases are looked up in the same long posting.
const last = new Map<typeof foldChar, { original: string; result: Folded }>();

/**
 * Build a folded version of `original` and an index map so the original slice
 * can be recovered even when folded length differs (e.g. ß→ss).
 */
function foldedText(original: string, foldOne: typeof foldChar): Folded {
  const known = last.get(foldOne);
  if (known?.original === original) return known.result;
  // fStart[k] = byte start in original of the char that produced folded[k]
  // fEnd[k]   = byte end (exclusive) in original of that char
  const fStart: number[] = [];
  const fEnd: number[] = [];
  let folded = '';
  let off = 0;
  for (const cp of original) {
    const end = off + cp.length;
    const f = foldOne(cp);
    for (let i = 0; i < f.length; i++) {
      fStart.push(off);
      fEnd.push(end);
    }
    folded += f;
    off = end;
  }
  const result = { folded, fStart, fEnd };
  last.set(foldOne, { original, result });
  return result;
}

const WORD_CHAR = /[\p{L}\p{N}]/u;

/**
 * Find `phrase` in `text`.  Returns the matching slice of the ORIGINAL text,
 * or null when the phrase is absent or blank.
 * - `word`: the match must not be immediately preceded or followed by a letter/digit.
 * - `substring`: any occurrence qualifies.
 * With `spelled`, umlauts on either side also match their ae, oe, ue spelling.
 * No RegExp is built from the phrase.
 */
export function findPhrase(
  text: string,
  phrase: string,
  mode: 'word' | 'substring',
  spelled = false,
): string | null {
  const foldOne = spelled ? foldCharSpelled : foldChar;
  const foldedPhrase = Array.from(phrase, foldOne).join('');
  if (!foldedPhrase) return null;

  const { folded, fStart, fEnd } = foldedText(text, foldOne);
  const pLen = foldedPhrase.length;

  let from = 0;
  while (true) {
    const idx = folded.indexOf(foldedPhrase, from);
    if (idx === -1) return null;

    const matchEnd = idx + pLen;

    if (mode === 'word') {
      const leftOk = idx === 0 || !WORD_CHAR.test(folded[idx - 1]!);
      const rightOk =
        matchEnd === folded.length || !WORD_CHAR.test(folded[matchEnd]!);
      if (!leftOk || !rightOk) {
        from = idx + 1;
        continue;
      }
    }

    return text.slice(fStart[idx]!, fEnd[matchEnd - 1]!);
  }
}
