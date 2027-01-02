import type { EMPLOYMENT } from '../config/schema.ts';
import { fold } from '../pipeline/match.ts';

export type Employment = (typeof EMPLOYMENT)[number];

function typesIn(raw: string): Set<Employment> {
  const f = fold(raw)
    .replace(/[\s_-]+/g, ' ')
    .trim();
  const is = (...names: string[]) => names.includes(f);
  const has = (part: string) => f.includes(part);
  const types = new Set<Employment>();
  if (is('full time', 'full') || has('vollzeit')) types.add('full_time');
  if (is('part time', 'part') || has('teilzeit')) types.add('part_time');
  if (is('contract', 'contractor') || has('werkvertrag')) types.add('contract');
  // Not "international" or "internal".
  if (/(?<!\p{L})intern(s|ships?)?(?!\p{L})/u.test(f) || has('praktik'))
    types.add('internship');
  // "befristet" has an end date, "unbefristet" is permanent.
  if (
    is('temporary', 'fixed term') ||
    (has('befristet') && !has('unbefristet'))
  )
    types.add('temporary');
  if (is('freelance') || has('freiberuf')) types.add('freelance');
  return types;
}

// "FULL_TIME, INTERN", "Festanstellung oder Praktikum"
const TYPE_SEPARATOR =
  /[,;/|&+·•]|(?<!\p{L})(?:or|oder|and|und|bzw\.?)(?!\p{L})/iu;

/** The employment type a source's wording names. Null unless every type listed in it is known and the same. */
export function normEmployment(raw: string | undefined): Employment | null {
  const parts = (raw ?? '').split(TYPE_SEPARATOR).filter((p) => p.trim());
  const types = new Set(
    parts.map((part) => {
      const [type, ...others] = typesIn(part);
      return others.length === 0 ? type : undefined;
    }),
  );
  const [type] = types;
  return types.size === 1 && type ? type : null;
}
