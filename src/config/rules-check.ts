import { RESERVED_IDS } from './schema.ts';
import type { Path } from './yaml-lines.ts';

export type Problem = { path: Path; text: string };

const TARGETS = ['title', 'text', 'company', 'employment'];

export function valueAt(data: unknown, path: Path): unknown {
  return path.reduce<unknown>(
    (v, key) => (v as Record<string, unknown> | null | undefined)?.[key],
    data,
  );
}

function listAt(data: unknown, path: Path): unknown[] {
  const v = valueAt(data, path);
  return Array.isArray(v) ? v : [];
}

const isPlain = (v: unknown) => typeof v === 'string' || typeof v === 'number';

/** What a person would call this place: `"title" of rule TECHNICAL`. */
export function nameOf(data: unknown, path: Path): string {
  const key = path.at(-1);
  if (key === undefined) return 'the file';
  const parent = path.slice(0, -1);
  if (typeof key === 'string')
    return parent.length ? `"${key}" of ${nameOf(data, parent)}` : `"${key}"`;

  const given = valueAt(data, [...path, 'id']);
  const id = isPlain(given) ? given : key + 1;
  if (parent.length === 0) return `point ${id}`;
  if (parent.length === 1 && parent[0] === 'drop') return `rule ${id}`;
  const name = valueAt(data, [...path, 'name']);
  return `entry ${name && isPlain(name) ? `"${name}"` : key + 1} of ${nameOf(data, parent)}`;
}

/** The regular expression of a `re:` phrase. Composed letters, as in the texts it is used on. */
export const toPattern = (phrase: string): RegExp =>
  new RegExp(phrase.slice(3).normalize('NFC'), 'im');

/** What is wrong with a phrase, or null. */
function phraseProblem(phrase: string): string | null {
  if (!phrase.trim()) return 'a phrase must not be empty.';
  if (!/^\s*re\s*:/i.test(phrase)) return null;
  if (!/^re:\S/.test(phrase))
    return `"${phrase}" looks like a pattern. Write it as "re:word": small letters, no spaces around the colon.`;
  try {
    const re = toPattern(phrase);
    const unrelated = ['a', '7', 'Event Assistant\nBerlin'];
    return re.test('') || unrelated.every((s) => re.test(s))
      ? `"${phrase}" would match every job.`
      : null;
  } catch (e) {
    const reason = (e as Error).message.split(': ').at(-1);
    return `"${phrase}" isn't a valid pattern: ${reason}.`;
  }
}

function repeatedIds(data: unknown, list: Path): Problem[] {
  const seen = new Set<unknown>();
  return listAt(data, list).flatMap((_, i) => {
    const path = [...list, i, 'id'];
    const id = valueAt(data, path);
    if (id !== undefined && seen.has(id))
      return [{ path, text: `the id ${id} is there twice.` }];
    seen.add(id);
    return [];
  });
}

/** What the schema can't say about filters.yml. Takes any data, also data the schema refuses. */
export function checkFilters(data: unknown): Problem[] {
  const phraseLists: Path[] = [
    ['places', 'keep'],
    ['places', 'drop'],
    ...listAt(data, ['want']).map((_, i) => ['want', i, 'title']),
  ];
  const problems: Problem[] = [];

  listAt(data, ['drop']).forEach((_, i) => {
    const rule = ['drop', i];
    const id = valueAt(data, [...rule, 'id']);
    if (RESERVED_IDS.some((r) => r === id))
      problems.push({
        path: [...rule, 'id'],
        text: `the id ${id} is reserved for a built-in rule. Choose another.`,
      });

    const used = TARGETS.filter(
      (t) => valueAt(data, [...rule, t]) !== undefined,
    );
    if (used.length !== 1)
      problems.push({
        path: rule,
        text: used.length
          ? `${nameOf(data, rule)} has ${used.join(' and ')}. Keep only one of them.`
          : `${nameOf(data, rule)} needs one of title, text, company or employment.`,
      });
    phraseLists.push(...[...TARGETS, 'unless'].map((t) => [...rule, t]));
  });

  for (const list of phraseLists)
    listAt(data, list).forEach((phrase, i) => {
      const text = typeof phrase === 'string' ? phraseProblem(phrase) : null;
      if (text) problems.push({ path: [...list, i], text });
    });
  return [...problems, ...repeatedIds(data, ['drop'])];
}

/** What the schema can't say about points.yml. */
export function checkPoints(data: unknown): Problem[] {
  return repeatedIds(data, []);
}
