// The short name of a place: what a card shows, and what tells two jobs with the same title apart.

const REMOTE = /remote|home ?office|work from/i;
const WORLD = /worldwide|anywhere|global|work from/i;
const COUNTRY = /^(germany|deutschland)$/i;

/** "Berlin, Berlin, Germany" → "Berlin"; "Anywhere in the World" → "Worldwide"; "Europe (Remote)" → "Europe / Remote". */
export function shortLocation(
  location: string | null | undefined,
  maxLength = 26,
): string {
  const raw = (location ?? '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  if (WORLD.test(raw)) return 'Worldwide';
  const place = raw
    .split(/[,;·|]| - /)
    .map((part) => part.replace(/\(.*?\)/g, '').trim())
    .find((part) => part && !COUNTRY.test(part) && !REMOTE.test(part));
  let short = place ?? raw;
  if (REMOTE.test(raw)) short = place ? `${place} / Remote` : 'Remote';
  return short.length <= maxLength
    ? short
    : `${short.slice(0, maxLength - 1).trimEnd()}…`;
}

// What a search for remote work adds to a place that doesn't say so itself.
const MARK = ' (Remote)';

export function markRemote(location: string | undefined): string {
  const place = location?.trim();
  if (!place) return 'Remote';
  return REMOTE.test(place) ? place : place + MARK;
}

export const hasRemoteMark = (location: string | undefined): boolean =>
  location === 'Remote' || (location?.endsWith(MARK) ?? false);

/** For comparing: every place in any order, without the remote mark, and uncut, so two long places never become equal. Empty when no place is named. */
export function placeKey(location: string | null | undefined): string {
  const place = location?.endsWith(MARK)
    ? location.slice(0, -MARK.length)
    : location;
  return (place ?? '')
    .split(';')
    .map((p) => shortLocation(p, Infinity).normalize('NFC').toLowerCase())
    .filter(Boolean)
    .sort()
    .join(';');
}
