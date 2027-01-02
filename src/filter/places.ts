import type { Filters } from '../config/schema.ts';
import { fold } from '../pipeline/match.ts';
import { firstHit, type Hit, type Phrase, prepare } from './phrases.ts';

/*
 * The rules for places, as in the old code except for 5 and for patterns, which the old code didn't have:
 * 1. A location can list several places. ";" separates groups, and | / · • separate the parts of a group. Commas,
 *    dashes and "or" can stand between towns or before a country ("Munich, Germany"), so see 3.
 * 2. A part is wanted if it has no `drop` phrase and has a `keep` phrase (any part will do if `keep` is empty). Two kinds
 *    of parts never count as wanted:
 *    - those that only say how, not where ("Fully Remote" in "US · Fully Remote");
 *    - a country right after a dropped part of the same group that is no country itself ("Munich · Germany" is one place,
 *      "US · Germany" are two).
 * 3. A job with a wanted part stays, and so does one with a wanted town between commas, dashes or "or" ("London, Munich or Berlin"). A country
 *    or a way of working is no town: "Munich, Germany" and "Remote, US" go on to the next rules. Otherwise the job is dropped
 *    if a `drop` phrase is found in the whole location or in a part.
 * 4. It is also dropped if `keep` is not empty and none of it is found in the whole location or in a part.
 * 5. A location that is only a placeholder ("n/a", "3 locations") is unknown and stays.
 * Phrases are whole words.
 */
const PLACE_SEPARATOR = /[|/·•]/;
const WORK_MODE_WORDS = new Set(
  (
    'remote fully partially 100 first friendly possible role job only hybrid on site onsite ' +
    'home office homeoffice work from anywhere'
  ).split(' '),
);
const COUNTRIES = new Set([
  ...['germany', 'deutschland', 'austria', 'osterreich', 'switzerland'],
  ...['schweiz', 'united kingdom', 'uk', 'england', 'great britain'],
  ...['ireland', 'france', 'netherlands', 'belgium', 'denmark', 'sweden'],
  ...['spain', 'portugal', 'italy', 'poland', 'czechia', 'czech republic'],
  ...['united states', 'usa', 'us', 'canada', 'india', 'singapore'],
  ...['australia', 'europe', 'europa', 'eu', 'emea', 'dach'],
]);

// Compared without accents, case and punctuation.
const PLACEHOLDER =
  /^(|n a|k a|tbd|tba|unknown|unbekannt|not specified|keine angabe|(\d+|multiple|various|several|mehrere|diverse|verschiedene) (locations?|places?|cities|standorte?|orte))$/;

export type Places = { keep: Phrase[]; drop: Phrase[] };

const isPlaceholder = (location: string) =>
  PLACEHOLDER.test(
    fold(location)
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim(),
  );
// Also "Germany (Hybrid)".
export const isCountry = (part: string) =>
  COUNTRIES.has(fold(part).replace(/ ?\((hybrid|remote|on-?site)\)$/, ''));
const isWorkModeOnly = (part: string) =>
  fold(part)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .every((word) => WORK_MODE_WORDS.has(word));

/** The first listed place that is wanted by itself, whatever else the location lists. */
function wantedPart(
  groups: string[][],
  { keep, drop }: Places,
): string | undefined {
  const isDropped = (part: string) => firstHit(part, drop) !== null;
  for (const parts of groups)
    for (const [i, part] of parts.entries()) {
      if (isWorkModeOnly(part) || isDropped(part)) continue;
      if (keep.length > 0 && !firstHit(part, keep)) continue;
      const before = parts[i - 1];
      const isCountryOfDropped =
        before !== undefined &&
        isCountry(part) &&
        !isCountry(before) &&
        isDropped(before);
      if (!isCountryOfDropped) return part;
    }
  return undefined;
}

/** A `keep` town that stands by itself between separators of any kind. */
const wantedTown = (location: string, { keep, drop }: Places) =>
  location
    // "Remote - Germany" stays together: it says from where.
    .split(/[,;|/·•&+]|(?<!remote) \p{Pd} | (?:or|oder|and|und) /iu)
    .map((town) => town.trim())
    .find(
      (town) =>
        !isCountry(town) &&
        !isWorkModeOnly(town) &&
        firstHit(town, keep) &&
        !firstHit(town, drop),
    );

/** `dropped` is why the job goes; `kept` is the `keep` phrase that was found, and `place` the listed place that keeps the job. */
export function checkPlace(
  location: string,
  places: Places,
): { dropped: Hit | null; kept: Hit | null; place: string | null } {
  // True for an empty one too.
  if (isPlaceholder(location))
    return { dropped: null, kept: null, place: null };
  const groups = location.split(';').map((group) =>
    group
      .split(PLACE_SEPARATOR)
      .map((part) => part.trim())
      .filter(Boolean),
  );
  const part = wantedPart(groups, places);
  const town = wantedTown(location, places);
  const wanted = part ?? town;
  if (wanted !== undefined)
    return {
      dropped: null,
      kept: firstHit(wanted, places.keep),
      // "Hamburg, Berlin" is one part, but only one of its towns is wanted.
      place: town ?? wanted,
    };

  const find = (phrases: Phrase[]): Hit | null => {
    for (const text of [location, ...groups.flat()]) {
      const hit = firstHit(text, phrases);
      if (hit) return hit;
    }
    return null;
  };
  const dropped = find(places.drop);
  if (dropped) return { dropped, kept: null, place: null };
  const kept = find(places.keep);
  const notKept = places.keep.length > 0 && !kept;
  // No phrase is to blame here, so the whole location is the evidence.
  return {
    dropped: notKept ? { phrase: '', matched: location } : null,
    kept,
    place: null,
  };
}

/** Finds the listed place that keeps a job: "Berlin" of "Hamburg; Berlin". Null if no single place does. */
export function placeFinder(
  lists: Filters['places'],
): (location: string) => string | null {
  const places = {
    keep: prepare(lists.keep, 'word'),
    drop: prepare(lists.drop, 'word'),
  };
  return (location) => checkPlace(location, places).place;
}
