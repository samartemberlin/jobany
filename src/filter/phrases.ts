import { toPattern } from '../config/rules-check.ts';
import { findPhrase } from '../pipeline/match.ts';

/** `phrase` stands in filters.yml, `matched` in the job. */
export type Hit = { phrase: string; matched: string };
export type Phrase = {
  phrase: string;
  find: (text: string) => string | null;
};

function finder(phrase: string, mode: 'word' | 'inside'): Phrase['find'] {
  if (phrase.startsWith('re:')) {
    const re = toPattern(phrase);
    return (text) => re.exec(text)?.[0] ?? null;
  }
  const words = phrase.normalize('NFC').trim();
  const how = mode === 'inside' && words.length >= 4 ? 'substring' : 'word';
  return (text) =>
    findPhrase(text, words, how) ?? findPhrase(text, words, how, true);
}

/**
 * Prepares phrases from filters.yml. Case, accents, ß/ss, ü/ue and the kind of dash never matter.
 * - `word`, for what drops a job and for places: whole words only.
 * - `inside`, for what saves a job: also inside words, except phrases under 4 characters. A hyphen in the text counts as a
 *   space too, so "event manager" finds "Event-Manager".
 * - `re:` phrases are regular expressions in both modes.
 */
export function prepare(phrases: string[], mode: 'word' | 'inside'): Phrase[] {
  return phrases.map((phrase) => {
    const find = finder(phrase, mode);
    if (mode === 'word') return { phrase, find };
    return {
      phrase,
      find: (text) => find(text) ?? find(text.replace(/\p{Pd}/gu, ' ')),
    };
  });
}

/** The first phrase of the list that is in the text. */
export function firstHit(text: string, phrases: Phrase[]): Hit | null {
  for (const { phrase, find } of phrases) {
    const matched = find(text);
    if (matched !== null) return { phrase, matched };
  }
  return null;
}
