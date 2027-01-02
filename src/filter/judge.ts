import type { DropRule, Filters } from '../config/schema.ts';
import type { Job } from '../pipeline/keys.ts';
import { normEmployment } from './employment.ts';
import { firstHit, type Hit, type Phrase, prepare } from './phrases.ts';
import { checkPlace, type Places } from './places.ts';

type Field = 'location' | 'employment' | 'title' | 'text' | 'company';

export type Verdict = {
  /** The rule that drops the job, or null if it is kept. */
  rule: string | null;
  /** If a list was searched in vain, `phrase` is empty and `matched` is the whole value. */
  evidence: ({ field: Field } & Hit) | null;
  /** The `why` of a `drop` rule. Built-in rules have none. */
  why: string | null;
  /** The first `want` group that matches. Only for a job that is kept. */
  profile: string | null;
  /** What spoke for a job that is kept. */
  passed: string[];
};

type Rule = {
  id: string;
  why: string;
  field: Exclude<Field, 'location'>;
  phrases: Phrase[];
  unless: Phrase[];
};
type Prepared = {
  places: Places;
  want: { profile: string; title: Phrase[] }[];
  drop: Rule[];
};

function prepareRule(rule: DropRule): Rule {
  const fields = ['title', 'text', 'company', 'employment'] as const;
  const field = fields.find((f) => rule[f] !== undefined);
  if (!field) throw new Error(`rule ${rule.id} has nothing to look at`);
  return {
    id: rule.id,
    why: rule.why,
    field,
    phrases: prepare(rule[field] ?? [], 'word'),
    unless: prepare(rule.unless ?? [], 'inside'),
  };
}

const cache = new WeakMap<Filters, Prepared>();

function preparedOf(filters: Filters): Prepared {
  let prepared = cache.get(filters);
  if (!prepared) {
    prepared = {
      places: {
        keep: prepare(filters.places.keep, 'word'),
        drop: prepare(filters.places.drop, 'word'),
      },
      want: filters.want.map(({ profile, title }) => ({
        profile,
        title: prepare(title, 'inside'),
      })),
      drop: filters.drop.map(prepareRule),
    };
    cache.set(filters, prepared);
  }
  return prepared;
}

/** One line without what would hide a word: umlauts as two characters, invisible characters, extra spaces. */
const clean = (s = '') =>
  s
    .normalize('NFC')
    .replaceAll('\u200b', ' ') // the zero-width space stands between words
    .replace(/\p{Cf}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();

/** Also finds "working student" in "WORKING_STUDENT", and gives it back as the source wrote it. */
function employmentHit(value: string, phrases: Phrase[]): Hit | null {
  const spaced = value.replaceAll('_', ' ');
  const hit = firstHit(value, phrases) ?? firstHit(spaced, phrases);
  if (!hit) return null;
  const start = spaced.indexOf(hit.matched);
  if (start < 0) return hit;
  return { ...hit, matched: value.slice(start, start + hit.matched.length) };
}

/** Decides whether a job is kept. The first rule that drops it wins; what isn't known never drops it. */
export function judge(job: Job, filters: Filters): Verdict {
  const { places, want, drop } = preparedOf(filters);
  const title = clean(job.title);
  // The posting keeps its lines, for ^ and $ in patterns.
  const jd = job.jd?.trim() ? job.jd.normalize('NFC') : '';
  const values = {
    title,
    text: jd && `${title}\n${jd}`,
    company: clean(job.company),
    employment: clean(job.employment_type),
  };
  const passed: string[] = [];
  const dropped = (
    rule: string,
    field: Field,
    hit: Hit,
    why: string | null = null,
  ): Verdict => ({
    rule,
    evidence: { field, ...hit },
    why,
    profile: null,
    passed: [],
  });

  const place = checkPlace(clean(job.location), places);
  if (place.dropped) return dropped('PLACE', 'location', place.dropped);
  if (place.kept) passed.push(`place "${place.kept.phrase}"`);

  const type = normEmployment(values.employment);
  if (type && filters.employment.drop.includes(type))
    return dropped('EMPLOYMENT', 'employment', {
      phrase: type,
      matched: values.employment,
    });

  for (const { id, why, field, phrases, unless } of drop) {
    const value = values[field];
    // Without a title nobody knows whether `unless` would save the job.
    if (!value || (!title && unless.length > 0)) continue;
    const hit =
      field === 'employment'
        ? employmentHit(value, phrases)
        : firstHit(value, phrases);
    if (hit && !firstHit(title, unless)) return dropped(id, field, hit, why);
  }

  if (!title || want.length === 0)
    return { rule: null, evidence: null, why: null, profile: null, passed };
  for (const group of want) {
    const hit = firstHit(title, group.title);
    if (!hit) continue;
    passed.push(`title "${hit.phrase}"`);
    const { profile } = group;
    return { rule: null, evidence: null, why: null, profile, passed };
  }
  return dropped('NO_WANTED_WORD', 'title', { phrase: '', matched: title });
}
